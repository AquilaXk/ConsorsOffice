//! 참조 구현: microsoft/FreeHand (MIT License, Copyright (c) Microsoft Corporation),
//! 커밋 `67a968330f376e5b3791e2778caf27cd908c5781`,
//! `src/freehand/runtime/providers.py:154-167` (`_retry_after`),
//! `src/freehand/runtime/agent.py:80-88, 618-659` (`NON_RETRYABLE_CODES`, `error_detail`, `_innermost`).
//!
//! HTTP/1.1 소켓 전송의 구조화 오류(`WireTransportError`), 3상태 스트림 싱크(`ChunkSinkAction`),
//! `Retry-After`(초/HTTP-date, 상한 클램프), 오류 본문 요약(`error_detail`/`_innermost`, 400자 상한,
//! API 키 마스킹)을 제공한다.

use consorsoffice_formats::{ConsorsOfficeError, StrictJsonValue};
use std::fmt;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use super::cancel::CANCELLED_MESSAGE;
use super::types::CopilotLlmRequest;
use super::wire::{WireStream, CANCEL_POLL, STREAM_STOPPED_MESSAGE};

/// non-2xx 오류 본문을 읽을 때 적용하는 짧은 타임아웃 상한.
const ERROR_BODY_READ_TIMEOUT: Duration = Duration::from_secs(5);
const MIN_ERROR_READ_TIMEOUT: Duration = Duration::from_millis(1);

/// 비정상 응답 본문을 읽을 때 허용하는 최대 바이트 수 (16 KiB).
pub const MAX_ERROR_BODY_BYTES: usize = 16 * 1024;
/// `error_detail()` 출력의 최대 문자 수 (UTF-8 문자 단위).
pub const MAX_ERROR_DETAIL_CHARS: usize = 400;
/// HTML `<title>` 추출 시 최대 문자 수.
const MAX_HTML_TITLE_CHARS: usize = 200;
/// 중첩 게이트웨이 오류 JSON 재귀 깊이 상한 (Fail-Closed).
const MAX_INNERMOST_DEPTH: usize = 4;
/// `Retry-After` 헤더/필드의 최대 대기 상한 (60초).
pub const MAX_RETRY_AFTER: Duration = Duration::from_secs(60);

/// 재시도해도 복구되지 않는 오류 코드 목록 (할당량 소진, 인증·권한, 잘못된 요청, 문맥 초과, 정책 위반).
pub const NON_RETRYABLE_CODES: &[&str] = &[
    "subscription_sharing_usage_limit_exceeded",
    "subscription_sharing_user_not_eligible",
    "subscription_sharing_unsupported_capability",
    "subscription_sharing_route_not_supported",
    "subscription_sharing_invalid_user",
    "chatpass_v2_scope_not_authorized",
    "chatpass_v2_invalid_authorization_context",
    "insufficient_quota",
    "quota_exceeded",
    "usage_limit_reached",
    "billing_hard_limit_reached",
    "invalid_api_key",
    "authentication_error",
    "permission_error",
    "permission_denied",
    "unauthenticated",
    "invalid_request_error",
    "invalid_argument",
    "context_length_exceeded",
    "model_not_found",
    "content_policy_violation",
    "not_found_error",
];

/// 스트림 본문 조각 콜백의 3상태 반환값.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ChunkSinkAction {
    /// 실제 답변·추론·도구·프로토콜 진행 데이터가 도착했다. stall 타이머를 갱신한다.
    Progress,
    /// keep-alive 주석·핑 등 의미 없는 바이트만 도착했다. stall 타이머를 갱신하지 않는다.
    KeepAlive,
    /// 스트림 읽기를 즉시 중단한다(오류 프레임 등).
    Stop,
}

/// 소켓·TLS·HTTP 전송 계층의 구조화 오류. 문자열 손실 없이 `llm_client` 재시도 상태 머신으로 전달한다.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum WireTransportError {
    HttpStatus {
        status: u16,
        detail: String,
        error_code: Option<String>,
        retry_after: Option<Duration>,
    },
    Security(String),
    BudgetExceeded(String),
    Cancelled,
    StreamStopped,
    Tls(String),
    ConnectionRefused {
        message: String,
    },
    Timeout {
        message: String,
        is_total_deadline: bool,
    },
    Network {
        message: String,
    },
    Protocol(String),
}

impl WireTransportError {
    pub fn from_host_message(msg: String) -> Self {
        if msg == CANCELLED_MESSAGE {
            Self::Cancelled
        } else if msg == STREAM_STOPPED_MESSAGE {
            Self::StreamStopped
        } else if msg.contains("리다이렉트") || msg.contains("사설") || msg.contains("보안")
        {
            Self::Security(msg)
        } else if msg.contains("상한") || msg.contains("너무 큽니다") {
            Self::BudgetExceeded(msg)
        } else {
            Self::Protocol(msg)
        }
    }

    pub fn into_consorsoffice_error(self) -> ConsorsOfficeError {
        match self {
            Self::Security(msg) => ConsorsOfficeError::SecurityViolation(msg),
            Self::BudgetExceeded(msg) => ConsorsOfficeError::ResourceBudgetExceeded(msg),
            other => ConsorsOfficeError::InvalidArgument(other.to_string()),
        }
    }

    pub fn retry_after(&self) -> Option<Duration> {
        match self {
            Self::HttpStatus { retry_after, .. } => *retry_after,
            _ => None,
        }
    }

    /// 현재 오류가 재시도 가능한 일시적 전송/서버 오류인지 판정한다.
    ///
    /// 루프백(`127.0.0.1`/`::1`)에 대한 `ConnectionRefused`는 서버가 꺼져 있으므로 즉시 중단한다.
    pub fn is_retryable(&self, is_loopback: bool) -> bool {
        match self {
            Self::HttpStatus {
                status,
                detail,
                error_code,
                ..
            } => {
                if !(*status == 429 || *status == 408 || *status >= 500) {
                    return false;
                }
                if let Some(code) = error_code.as_deref() {
                    if is_non_retryable_code(code) {
                        return false;
                    }
                }
                !is_context_overflow_text(detail)
            }
            Self::ConnectionRefused { .. } => !is_loopback,
            Self::Timeout {
                is_total_deadline, ..
            } => !is_total_deadline,
            Self::Network { .. } => true,
            Self::Security(_)
            | Self::BudgetExceeded(_)
            | Self::Cancelled
            | Self::StreamStopped
            | Self::Tls(_)
            | Self::Protocol(_) => false,
        }
    }
}

impl fmt::Display for WireTransportError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::HttpStatus { status, detail, .. } => {
                if detail.is_empty() {
                    write!(f, "모델 서버가 HTTP {status} 오류를 반환했습니다.")
                } else {
                    write!(f, "모델 서버가 HTTP {status} 오류를 반환했습니다: {detail}")
                }
            }
            Self::Security(msg)
            | Self::BudgetExceeded(msg)
            | Self::Tls(msg)
            | Self::ConnectionRefused { message: msg }
            | Self::Timeout { message: msg, .. }
            | Self::Network { message: msg }
            | Self::Protocol(msg) => f.write_str(msg),
            Self::Cancelled => f.write_str(CANCELLED_MESSAGE),
            Self::StreamStopped => f.write_str(STREAM_STOPPED_MESSAGE),
        }
    }
}

pub fn is_non_retryable_code(code: &str) -> bool {
    let lower = code.trim().to_ascii_lowercase();
    NON_RETRYABLE_CODES.contains(&lower.as_str())
}

/// 오류 본문이 문맥 길이 초과(context overflow)인지 판별한다(5xx로 보고하는 로컬 게이트웨이 포함).
pub fn is_context_overflow_text(text: &str) -> bool {
    let lower = text.to_ascii_lowercase();
    lower.contains("context_length_exceeded")
        || lower.contains("maximum context length")
        || lower.contains("prompt is too long")
        || lower.contains("input is too long")
        || lower.contains("exceeds the context window")
        || lower.contains("context window exceeded")
        || lower.contains("exceeds the maximum number of tokens")
        || lower.contains("too many tokens")
        || lower.contains("token limit")
        || lower.contains("request too large")
        || lower.contains("reduce the length of the messages")
}

/// `Retry-After` 헤더 값(초 또는 IMF-fixdate/RFC 850/asctime HTTP-date)을 상한(`MAX_RETRY_AFTER`) 내 `Duration`으로 파싱한다.
pub fn parse_retry_after(raw: &str) -> Option<Duration> {
    parse_retry_after_at(raw, SystemTime::now())
}

pub(crate) fn parse_retry_after_at(raw: &str, now: SystemTime) -> Option<Duration> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > 128 {
        return None;
    }
    if let Ok(secs) = trimmed.parse::<f64>() {
        if !secs.is_finite() {
            return None;
        }
        let clamped = secs.clamp(0.0, MAX_RETRY_AFTER.as_secs_f64());
        return Some(Duration::from_secs_f64(clamped));
    }
    let target_unix = parse_http_date_unix(trimmed)?;
    let now_unix = now.duration_since(UNIX_EPOCH).ok()?.as_secs();
    let delta = target_unix.saturating_sub(now_unix);
    Some(Duration::from_secs(delta).min(MAX_RETRY_AFTER))
}

/// JSON 오류 본문 안의 `error.retry_after_ms` 또는 `retry_after_ms` 필드를 상한 클램프해 추출한다.
pub fn extract_retry_after_from_json(body: &str) -> Option<Duration> {
    let parsed = StrictJsonValue::parse(body.trim()).ok()?;
    let root = parsed.as_object()?;
    let err_obj = StrictJsonValue::get_field(root, "error")
        .and_then(StrictJsonValue::as_object)
        .unwrap_or(root);
    let ms = StrictJsonValue::get_field(err_obj, "retry_after_ms")
        .or_else(|| StrictJsonValue::get_field(root, "retry_after_ms"))
        .and_then(StrictJsonValue::as_u64)?;
    Some(Duration::from_millis(ms).min(MAX_RETRY_AFTER))
}

/// JSON 오류 본문에서 공급자 오류 코드(`error.code`/`error.type`/`error.status`/`code`/`type`)를 추출한다.
/// 바깥 JSON에 코드가 없으면 중첩 게이트웨이 오류 문자열 안의 JSON도 상한 깊이(`MAX_INNERMOST_DEPTH`) 내에서 탐색한다.
pub fn extract_error_code(body: &str) -> Option<String> {
    extract_error_code_inner(body, 0)
}

fn extract_error_code_inner(body: &str, depth: usize) -> Option<String> {
    let parsed = StrictJsonValue::parse(body.trim()).ok()?;
    let target = match &parsed {
        StrictJsonValue::Array(items) => items.first()?.as_object()?,
        StrictJsonValue::Object(obj) => obj.as_slice(),
        _ => return None,
    };
    let inner = StrictJsonValue::get_field(target, "error")
        .and_then(StrictJsonValue::as_object)
        .unwrap_or(target);
    for key in ["code", "type", "status"] {
        if let Some(val) = StrictJsonValue::get_str(inner, key) {
            let trimmed = val.trim();
            if !trimmed.is_empty() && trimmed.len() <= 128 {
                return Some(trimmed.to_ascii_lowercase());
            }
        }
    }
    if depth < MAX_INNERMOST_DEPTH {
        for key in ["message", "detail", "error_description"] {
            if let Some(msg) = StrictJsonValue::get_str(inner, key) {
                if let Some(start) = msg.find('{') {
                    if let Some(slice) = extract_balanced_json_object(&msg[start..]) {
                        if let Some(code) = extract_error_code_inner(slice, depth + 1) {
                            return Some(code);
                        }
                    }
                }
            }
        }
    }
    None
}

/// HTTP 오류 응답 본문에서 핵심 오류 문구를 추출하고 API 키를 마스킹하며 400자 상한으로 자른다.
pub fn extract_error_detail(body: &str) -> String {
    let raw = extract_error_detail_inner(body, 0);
    let masked = mask_secrets(&raw);
    truncate_chars(&masked, MAX_ERROR_DETAIL_CHARS)
}

fn extract_error_detail_inner(body: &str, depth: usize) -> String {
    let text = body.trim();
    if text.is_empty() {
        return String::new();
    }
    if let Ok(parsed) = StrictJsonValue::parse(text) {
        let candidate = match &parsed {
            StrictJsonValue::Array(items) => items.first().and_then(StrictJsonValue::as_object),
            StrictJsonValue::Object(obj) => Some(obj.as_slice()),
            _ => None,
        };
        if let Some(obj) = candidate {
            if let Some(err_val) = StrictJsonValue::get_field(obj, "error") {
                if let Some(s) = err_val.as_str().map(str::trim).filter(|s| !s.is_empty()) {
                    return innermost_message(s, depth);
                }
                if let Some(inner) = err_val.as_object() {
                    for key in ["message", "detail", "error_description"] {
                        if let Some(s) = StrictJsonValue::get_str(inner, key)
                            .map(str::trim)
                            .filter(|s| !s.is_empty())
                        {
                            return innermost_message(s, depth);
                        }
                    }
                }
            }
            for key in ["message", "detail", "error_description"] {
                if let Some(s) = StrictJsonValue::get_str(obj, key)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                {
                    return innermost_message(s, depth);
                }
            }
        }
    }
    if let Some(title) = extract_html_title(text) {
        return truncate_chars(&collapse_whitespace(&title), MAX_HTML_TITLE_CHARS);
    }
    let stripped = strip_html_tags(text);
    truncate_chars(&collapse_whitespace(&stripped), MAX_ERROR_DETAIL_CHARS)
}

fn innermost_message(message: &str, depth: usize) -> String {
    if depth < MAX_INNERMOST_DEPTH {
        if let Some(start) = message.find('{') {
            if let Some(json_slice) = extract_balanced_json_object(&message[start..]) {
                let deeper = extract_error_detail_inner(json_slice, depth + 1);
                if !deeper.is_empty() && !deeper.starts_with('{') {
                    return deeper;
                }
            }
        }
    }
    truncate_chars(&collapse_whitespace(message), MAX_ERROR_DETAIL_CHARS)
}

fn extract_balanced_json_object(s: &str) -> Option<&str> {
    let bytes = s.as_bytes();
    if bytes.first() != Some(&b'{') {
        return None;
    }
    let mut depth = 0usize;
    let mut in_str = false;
    let mut escaped = false;
    for (idx, &b) in bytes.iter().enumerate() {
        if in_str {
            if escaped {
                escaped = false;
            } else if b == b'\\' {
                escaped = true;
            } else if b == b'"' {
                in_str = false;
            }
            continue;
        }
        match b {
            b'"' => in_str = true,
            b'{' => depth += 1,
            b'}' => {
                depth = depth.saturating_sub(1);
                if depth == 0 {
                    return Some(&s[..=idx]);
                }
            }
            _ => {}
        }
    }
    None
}

fn extract_html_title(text: &str) -> Option<String> {
    let lower = text.to_ascii_lowercase();
    let start_tag = lower.find("<title")?;
    let after_open = text.get(start_tag..)?.find('>')?;
    let content_start = start_tag + after_open + 1;
    let end_rel = lower.get(content_start..)?.find("</title>")?;
    let title = text.get(content_start..content_start + end_rel)?.trim();
    if title.is_empty() {
        None
    } else {
        Some(title.to_string())
    }
}

fn strip_html_tags(text: &str) -> String {
    let mut out = String::with_capacity(text.len().min(MAX_ERROR_DETAIL_CHARS * 2));
    let mut in_tag = false;
    for ch in text.chars() {
        match ch {
            '<' => {
                in_tag = true;
                out.push(' ');
            }
            '>' if in_tag => in_tag = false,
            _ if !in_tag => out.push(ch),
            _ => {}
        }
    }
    out
}

fn collapse_whitespace(text: &str) -> String {
    let mut out = String::with_capacity(text.len().min(MAX_ERROR_DETAIL_CHARS * 2));
    let mut prev_space = true;
    for ch in text.chars() {
        if ch.is_whitespace() {
            if !prev_space {
                out.push(' ');
                prev_space = true;
            }
        } else {
            out.push(ch);
            prev_space = false;
        }
    }
    if out.ends_with(' ') {
        out.pop();
    }
    out
}

/// 오류 본문 속 API 키·Bearer 토큰이 UI나 로그로 노출되지 않도록 마스킹한다.
pub fn mask_secrets(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let bytes = text.as_bytes();
    let mut i = 0usize;
    while i < bytes.len() {
        // 1. "Bearer <token>"
        if bytes[i..].len() > 7 && bytes[i..i + 7].eq_ignore_ascii_case(b"bearer ") {
            out.push_str(&text[i..i + 7]);
            i += 7;
            let start = i;
            while i < bytes.len() && is_secret_token_byte(bytes[i]) {
                i += 1;
            }
            if i > start {
                out.push_str("[REDACTED]");
            }
            continue;
        }
        // 2. Known API key prefixes at a non-token boundary
        let at_boundary = i == 0 || !bytes[i - 1].is_ascii_alphanumeric();
        if at_boundary {
            if let Some(prefix_len) = match_secret_prefix(&bytes[i..]) {
                let mut end = i + prefix_len;
                while end < bytes.len() && is_secret_token_byte(bytes[end]) {
                    end += 1;
                }
                if end - i >= prefix_len + 8 {
                    out.push_str("[REDACTED]");
                    i = end;
                    continue;
                }
            }
        }
        // 3. "?key=<value>" or "&key=<value>"
        if bytes[i..].len() > 5
            && (bytes[i] == b'?' || bytes[i] == b'&')
            && bytes[i + 1..i + 5].eq_ignore_ascii_case(b"key=")
        {
            out.push_str(&text[i..i + 5]);
            i += 5;
            let start = i;
            while i < bytes.len() && is_secret_token_byte(bytes[i]) {
                i += 1;
            }
            if i > start {
                out.push_str("[REDACTED]");
            }
            continue;
        }
        // 4. "x-api-key: <token>", "api-key: <token>", quoted JSON `"api-key": "<token>"`,
        //    and "Proxy-Authorization: Basic <token>" / "Authorization: Basic <token>".
        if at_boundary {
            if let Some(auth_len) = match_basic_auth_header(&bytes[i..]) {
                let start = i + auth_len;
                let mut end = start;
                while end < bytes.len() && is_secret_token_byte(bytes[end]) {
                    end += 1;
                }
                if end > start {
                    out.push_str(&text[i..start]);
                    out.push_str("[REDACTED]");
                    i = end;
                    continue;
                }
            }
            if let Some(key_len) = match_api_key_header_name(&bytes[i..]) {
                let mut sep = i + key_len;
                if sep < bytes.len() && matches!(bytes[sep], b'"' | b'\'') {
                    sep += 1;
                }
                while sep < bytes.len() && matches!(bytes[sep], b' ' | b'\t') {
                    sep += 1;
                }
                if sep < bytes.len() && matches!(bytes[sep], b':' | b'=') {
                    sep += 1;
                    while sep < bytes.len() && matches!(bytes[sep], b' ' | b'\t') {
                        sep += 1;
                    }
                    if sep < bytes.len() && matches!(bytes[sep], b'"' | b'\'') {
                        sep += 1;
                    }
                    let mut end = sep;
                    while end < bytes.len() && is_secret_token_byte(bytes[end]) {
                        end += 1;
                    }
                    if end > sep {
                        out.push_str(&text[i..sep]);
                        out.push_str("[REDACTED]");
                        i = end;
                        continue;
                    }
                }
            }
        }
        let ch = text[i..].chars().next().unwrap_or(' ');
        out.push(ch);
        i += ch.len_utf8();
    }
    out
}

fn match_basic_auth_header(slice: &[u8]) -> Option<usize> {
    let header_len = if slice.len() > 19 && slice[..19].eq_ignore_ascii_case(b"proxy-authorization")
    {
        19
    } else if slice.len() > 13 && slice[..13].eq_ignore_ascii_case(b"authorization") {
        13
    } else {
        return None;
    };
    let mut pos = header_len;
    if pos < slice.len() && matches!(slice[pos], b'"' | b'\'') {
        pos += 1;
    }
    while pos < slice.len() && matches!(slice[pos], b' ' | b'\t') {
        pos += 1;
    }
    if pos >= slice.len() || !matches!(slice[pos], b':' | b'=') {
        return None;
    }
    pos += 1;
    while pos < slice.len() && matches!(slice[pos], b' ' | b'\t') {
        pos += 1;
    }
    if pos < slice.len() && matches!(slice[pos], b'"' | b'\'') {
        pos += 1;
    }
    if slice.len() > pos + 6 && slice[pos..pos + 6].eq_ignore_ascii_case(b"basic ") {
        pos += 6;
        while pos < slice.len() && matches!(slice[pos], b' ' | b'\t') {
            pos += 1;
        }
        return Some(pos);
    }
    None
}

fn match_api_key_header_name(slice: &[u8]) -> Option<usize> {
    if slice.len() > 9 && slice[..9].eq_ignore_ascii_case(b"x-api-key") {
        return Some(9);
    }
    if slice.len() > 7 && slice[..7].eq_ignore_ascii_case(b"api-key") {
        return Some(7);
    }
    None
}

fn is_secret_token_byte(b: u8) -> bool {
    b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'+' | b'/' | b'=')
}

fn match_secret_prefix(slice: &[u8]) -> Option<usize> {
    const PREFIXES: &[&[u8]] = &[
        b"sk-ant-",
        b"sk-or-",
        b"sk-proj-",
        b"sk-",
        b"AIza",
        b"gsk_",
        b"xai-",
    ];
    for p in PREFIXES {
        if slice.starts_with(p) {
            return Some(p.len());
        }
    }
    None
}

fn truncate_chars(text: &str, max_chars: usize) -> String {
    match text.char_indices().nth(max_chars) {
        Some((byte_idx, _)) => text[..byte_idx].to_string(),
        None => text.to_string(),
    }
}

/// IMF-fixdate(`Wed, 21 Oct 2015 07:28:00 GMT`), RFC 850, asctime HTTP-date를 Unix epoch 초로 변환한다.
fn parse_http_date_unix(raw: &str) -> Option<u64> {
    let tokens: Vec<&str> = raw.split_whitespace().collect();
    let (day, month, year, hms) = match tokens.as_slice() {
        // IMF-fixdate: "Wed, 21 Oct 2015 07:28:00 GMT"
        [_dow, d, m, y, time, tz] if tz.eq_ignore_ascii_case("GMT") => (
            d.parse::<u32>().ok()?,
            parse_month(m)?,
            y.parse::<i32>().ok()?,
            *time,
        ),
        // RFC 850: "Sunday, 06-Nov-94 08:49:37 GMT"
        [_dow, dmy, time, tz] if tz.eq_ignore_ascii_case("GMT") => {
            let mut parts = dmy.split('-');
            let d = parts.next()?.parse::<u32>().ok()?;
            let m = parse_month(parts.next()?)?;
            let y_short = parts.next()?.parse::<i32>().ok()?;
            if parts.next().is_some() || y_short < 0 {
                return None;
            }
            let y = if y_short < 100 {
                if y_short >= 70 {
                    1900 + y_short
                } else {
                    2000 + y_short
                }
            } else {
                y_short
            };
            (d, m, y, *time)
        }
        // asctime: "Sun Nov  6 08:49:37 1994"
        [_dow, m, d, time, y] => (
            d.parse::<u32>().ok()?,
            parse_month(m)?,
            y.parse::<i32>().ok()?,
            *time,
        ),
        _ => return None,
    };
    if !(1..=31).contains(&day) || !(1970..=9999).contains(&year) {
        return None;
    }
    let mut tparts = hms.split(':');
    let hour = tparts.next()?.parse::<u64>().ok()?;
    let min = tparts.next()?.parse::<u64>().ok()?;
    let sec = tparts.next()?.parse::<u64>().ok()?;
    if tparts.next().is_some() || hour > 23 || min > 59 || sec > 60 {
        return None;
    }
    let days = days_from_civil(year, month, day)?;
    let secs = u64::try_from(days).ok()? * 86_400 + hour * 3600 + min * 60 + sec.min(59);
    Some(secs)
}

fn parse_month(s: &str) -> Option<u32> {
    let prefix = s.as_bytes().get(..3)?;
    let lower = [
        prefix[0].to_ascii_lowercase(),
        prefix[1].to_ascii_lowercase(),
        prefix[2].to_ascii_lowercase(),
    ];
    match &lower {
        b"jan" => Some(1),
        b"feb" => Some(2),
        b"mar" => Some(3),
        b"apr" => Some(4),
        b"may" => Some(5),
        b"jun" => Some(6),
        b"jul" => Some(7),
        b"aug" => Some(8),
        b"sep" => Some(9),
        b"oct" => Some(10),
        b"nov" => Some(11),
        b"dec" => Some(12),
        _ => None,
    }
}

/// 그레고리력 (year, month 1..=12, day 1..=31) -> 1970-01-01 기준 일수.
fn days_from_civil(year: i32, month: u32, day: u32) -> Option<i64> {
    let max_day = match month {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 => {
            let leap = (year % 4 == 0 && year % 100 != 0) || year % 400 == 0;
            if leap {
                29
            } else {
                28
            }
        }
        _ => return None,
    };
    if day < 1 || day > max_day {
        return None;
    }
    let y = i64::from(year) - i64::from(month <= 2);
    let era = y.div_euclid(400);
    let yoe = y.rem_euclid(400);
    let m = i64::from(month);
    let doy = (153 * (m + if m > 2 { -3 } else { 9 }) + 2) / 5 + i64::from(day) - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    Some(era * 146_097 + doe - 719_468)
}

/// non-2xx 오류 본문을 최대 16 KiB까지 best-effort로 읽는다.
/// 빈 EOF·조기 EOF·과대 `Content-Length`에서도 추가 오류를 내지 않고 읽은 범위까지만 돌려준다.
pub(crate) fn read_non_2xx_error_body<S: WireStream>(
    stream: &mut S,
    chunked: bool,
    content_length: Option<usize>,
    initial: &[u8],
    req: &CopilotLlmRequest,
    deadline: Option<std::time::Instant>,
    retry_on_timeout: bool,
) -> String {
    let cap = content_length.map_or(MAX_ERROR_BODY_BYTES, |cl| cl.min(MAX_ERROR_BODY_BYTES));
    if cap == 0 {
        return String::new();
    }
    let err_deadline = std::time::Instant::now() + ERROR_BODY_READ_TIMEOUT;
    let err_deadline = deadline.map_or(err_deadline, |dl| dl.min(err_deadline));
    if chunked {
        let mut raw = Vec::with_capacity(initial.len().min(MAX_ERROR_BODY_BYTES));
        raw.extend_from_slice(&initial[..initial.len().min(MAX_ERROR_BODY_BYTES)]);
        let mut tmp = [0u8; 2048];
        while raw.len() < MAX_ERROR_BODY_BYTES && !chunked_has_complete_terminator(&raw) {
            if req.cancel.is_cancelled() {
                break;
            }
            let Some(rem) = err_deadline
                .checked_duration_since(std::time::Instant::now())
                .filter(|d| !d.is_zero())
            else {
                break;
            };
            let timeout = if retry_on_timeout {
                rem.min(CANCEL_POLL)
            } else {
                rem
            }
            .max(MIN_ERROR_READ_TIMEOUT);
            stream.clamp_read_timeout(timeout);
            let need = (MAX_ERROR_BODY_BYTES - raw.len()).min(tmp.len());
            match stream.read(&mut tmp[..need]) {
                Ok(0) => break,
                Ok(n) => raw.extend_from_slice(&tmp[..n]),
                Err(e) if e.kind() == std::io::ErrorKind::Interrupted => continue,
                Err(e)
                    if retry_on_timeout
                        && matches!(
                            e.kind(),
                            std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut
                        ) =>
                {
                    continue;
                }
                Err(_) => break,
            }
        }
        let decoded = decode_chunked_best_effort(&raw, MAX_ERROR_BODY_BYTES);
        return String::from_utf8_lossy(&decoded).into_owned();
    }

    let mut body = Vec::with_capacity(cap.min(4096));
    body.extend_from_slice(&initial[..initial.len().min(cap)]);
    let mut tmp = [0u8; 2048];
    while body.len() < cap {
        if req.cancel.is_cancelled() {
            break;
        }
        let Some(rem) = err_deadline
            .checked_duration_since(std::time::Instant::now())
            .filter(|d| !d.is_zero())
        else {
            break;
        };
        let timeout = if retry_on_timeout {
            rem.min(CANCEL_POLL)
        } else {
            rem
        }
        .max(MIN_ERROR_READ_TIMEOUT);
        stream.clamp_read_timeout(timeout);
        let need = (cap - body.len()).min(tmp.len());
        match stream.read(&mut tmp[..need]) {
            Ok(0) => break,
            Ok(n) => body.extend_from_slice(&tmp[..n]),
            Err(e) if e.kind() == std::io::ErrorKind::Interrupted => continue,
            Err(e)
                if retry_on_timeout
                    && matches!(
                        e.kind(),
                        std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut
                    ) =>
            {
                continue;
            }
            Err(_) => break,
        }
    }
    String::from_utf8_lossy(&body).into_owned()
}

fn chunked_has_complete_terminator(raw: &[u8]) -> bool {
    let mut pos = 0usize;
    while pos < raw.len() {
        let Some(rel) = raw[pos..].windows(2).position(|w| w == b"\r\n") else {
            return false;
        };
        let Ok(s) = std::str::from_utf8(&raw[pos..pos + rel]) else {
            return true;
        };
        let hex = s.split(';').next().unwrap_or("").trim();
        let Ok(size) = usize::from_str_radix(hex, 16) else {
            return true;
        };
        pos += rel + 2;
        if size == 0 {
            let rest = &raw[pos..];
            return rest.starts_with(b"\r\n") || rest.windows(4).any(|w| w == b"\r\n\r\n");
        }
        let Some(next) = pos.checked_add(size).and_then(|p| p.checked_add(2)) else {
            return true;
        };
        if next > raw.len() {
            return false;
        }
        pos = next;
    }
    false
}

fn decode_chunked_best_effort(raw: &[u8], cap: usize) -> Vec<u8> {
    let mut out = Vec::with_capacity(raw.len().min(cap));
    let mut pos = 0usize;
    while pos < raw.len() && out.len() < cap {
        let Some(rel) = raw[pos..].windows(2).position(|w| w == b"\r\n") else {
            break;
        };
        let line = &raw[pos..pos + rel];
        let Ok(s) = std::str::from_utf8(line) else {
            break;
        };
        let hex = s.split(';').next().unwrap_or("").trim();
        let Ok(size) = usize::from_str_radix(hex, 16) else {
            break;
        };
        pos += rel + 2;
        if size == 0 {
            break;
        }
        let avail = raw.len().saturating_sub(pos);
        let take = size.min(avail).min(cap - out.len());
        out.extend_from_slice(&raw[pos..pos + take]);
        let Some(step) = size.checked_add(2) else {
            break;
        };
        if avail < step {
            break;
        }
        let Some(next_pos) = pos.checked_add(step) else {
            break;
        };
        pos = next_pos;
    }
    if out.is_empty() && !raw.is_empty() {
        out.extend_from_slice(&raw[..raw.len().min(cap)]);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn retry_after_parses_seconds_http_dates_and_clamps_to_upper_bound() {
        let base = UNIX_EPOCH + Duration::from_secs(1_700_000_000);
        assert_eq!(
            parse_retry_after_at("5", base),
            Some(Duration::from_secs(5))
        );
        assert_eq!(
            parse_retry_after_at("1.5", base),
            Some(Duration::from_millis(1500))
        );
        assert_eq!(parse_retry_after_at("-3", base), Some(Duration::ZERO));
        assert_eq!(parse_retry_after_at("999999", base), Some(MAX_RETRY_AFTER));
        assert_eq!(parse_retry_after_at("NaN", base), None);
        assert_eq!(parse_retry_after_at("inf", base), None);
        // 2023-11-14 22:13:20 GMT == 1_700_000_000; +12s => 22:13:32 GMT
        assert_eq!(
            parse_retry_after_at("Tue, 14 Nov 2023 22:13:32 GMT", base),
            Some(Duration::from_secs(12))
        );
        // Past date clamps to 0s
        assert_eq!(
            parse_retry_after_at("Wed, 21 Oct 2015 07:28:00 GMT", base),
            Some(Duration::ZERO)
        );
        // Far future date clamps to MAX_RETRY_AFTER
        assert_eq!(
            parse_retry_after_at("Wed, 21 Oct 2099 07:28:00 GMT", base),
            Some(MAX_RETRY_AFTER)
        );
    }

    #[test]
    fn error_detail_extracts_nested_gateway_json_html_title_and_masks_keys() {
        let nested = r#"{"error":{"message":"gateway.APIError: upstream failed {\"error\":{\"message\":\"Quota exceeded for key sk-ant-secret1234567890\"}} tail","code":"insufficient_quota"}}"#;
        let detail = extract_error_detail(nested);
        assert!(detail.contains("Quota exceeded"), "{detail}");
        assert!(detail.contains("[REDACTED]"), "{detail}");
        assert!(!detail.contains("sk-ant-secret"), "{detail}");
        assert_eq!(
            extract_error_code(nested).as_deref(),
            Some("insufficient_quota")
        );

        let html = "<html><head><title>502 Bad Gateway</title></head><body>oops</body></html>";
        assert_eq!(extract_error_detail(html), "502 Bad Gateway");

        let long_utf8 = format!("{{\"error\":{{\"message\":\"{}\"}}}}", "가".repeat(600));
        let clipped = extract_error_detail(&long_utf8);
        assert_eq!(clipped.chars().count(), MAX_ERROR_DETAIL_CHARS);

        let bearer = "Unauthorized: Bearer secret.jwt.token12345 failed with AIzaSyAbcDef1234567890 and ?key=secret99999999";
        let masked = mask_secrets(bearer);
        assert!(!masked.contains("secret.jwt"), "{masked}");
        assert!(!masked.contains("AIzaSy"), "{masked}");
        assert!(!masked.contains("secret99999999"), "{masked}");
    }

    #[test]
    fn retryable_classification_respects_non_retryable_codes_and_loopback_refused() {
        let quota_429 = WireTransportError::HttpStatus {
            status: 429,
            detail: "insufficient quota".to_string(),
            error_code: Some("insufficient_quota".to_string()),
            retry_after: Some(Duration::from_secs(1)),
        };
        assert!(!quota_429.is_retryable(false));

        let rate_429 = WireTransportError::HttpStatus {
            status: 429,
            detail: "rate limited".to_string(),
            error_code: Some("rate_limit_exceeded".to_string()),
            retry_after: Some(Duration::from_secs(2)),
        };
        assert!(rate_429.is_retryable(false));

        let overflow_500 = WireTransportError::HttpStatus {
            status: 500,
            detail: "prompt is too long for context window".to_string(),
            error_code: None,
            retry_after: None,
        };
        assert!(!overflow_500.is_retryable(false));

        let refused = WireTransportError::ConnectionRefused {
            message: "refused".to_string(),
        };
        assert!(!refused.is_retryable(true));
        assert!(refused.is_retryable(false));

        let deadline = WireTransportError::Timeout {
            message: "10m".to_string(),
            is_total_deadline: true,
        };
        assert!(!deadline.is_retryable(false));

        let stall = WireTransportError::Timeout {
            message: "stall".to_string(),
            is_total_deadline: false,
        };
        assert!(stall.is_retryable(false));
    }

    #[test]
    fn non_ascii_retry_after_and_negative_rfc850_year_never_panic_and_nested_code_extracts() {
        let base = UNIX_EPOCH + Duration::from_secs(1_700_000_000);
        // Byte index 3 falls inside multi-byte '가' (bytes 2..5) — must fail closed without panicking.
        assert_eq!(
            parse_retry_after_at("Wed, 21 ab가 2025 07:28:00 GMT", base),
            None
        );
        assert_eq!(
            parse_retry_after_at("Sunday, 06-Nov--5 08:49:37 GMT", base),
            None
        );
        let nested_quota = r#"{"error":{"message":"gateway failed: {\"error\":{\"code\":\"insufficient_quota\",\"message\":\"no credits\"}}"}}"#;
        assert_eq!(
            extract_error_code(nested_quota).as_deref(),
            Some("insufficient_quota")
        );
    }

    #[test]
    fn non_2xx_chunked_usize_max_and_max_minus_one_fail_closed_without_overflow() {
        let max_minus_one = format!("{:x}\r\nX", usize::MAX - 1);
        assert!(chunked_has_complete_terminator(max_minus_one.as_bytes()));
        assert_eq!(
            decode_chunked_best_effort(max_minus_one.as_bytes(), MAX_ERROR_BODY_BYTES),
            b"X"
        );

        let max_val = format!("{:x}\r\nY", usize::MAX);
        assert!(chunked_has_complete_terminator(max_val.as_bytes()));
        assert_eq!(
            decode_chunked_best_effort(max_val.as_bytes(), MAX_ERROR_BODY_BYTES),
            b"Y"
        );
    }
}
