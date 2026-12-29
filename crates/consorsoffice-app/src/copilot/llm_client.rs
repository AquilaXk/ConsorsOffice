//! 참조 구현: microsoft/FreeHand (MIT License, Copyright (c) Microsoft Corporation),
//! 커밋 `67a968330f376e5b3791e2778caf27cd908c5781`,
//! `src/freehand/runtime/agent.py:608-615, 662-663, 1163-1195` (단일 재시도 상태 머신, 루프백 빠른 중단, 지터 지수 백오프).
//!
//! 코파일럿 모델 HTTP/HTTPS 전송 클라이언트, 응답·연결 확인 및 멀티턴 도구 호출 실행 오케스트레이터.

use consorsoffice_formats::{ConsorsOfficeError, StrictJsonValue};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use super::cancel::{CancelHandle, CANCELLED_MESSAGE};
use super::operations::{
    validate_locations, validate_operations, validate_tool_calls, ValidatedOperations,
};
use super::pii::{PiiVault, StreamingPiiRestorer};
use super::prompt::build_prompt_bundle_for_llm_with_instructions;
use super::providers::{
    build_provider_chat_body_with_zdr, build_provider_headers, build_provider_ping_body_with_zdr,
    extract_provider_completion_full, parse_discovered_models, serialize_models_response,
};
use super::ssrf::{is_exact_loopback_ip, ValidatedEndpoint};
use super::stream::{StreamAssembler, StreamFinishError, StreamOutcome};
use super::types::{
    push_json_str, sanitize_telemetry_field, CopilotEnterpriseGuard, CopilotEventSink,
    CopilotLlmClient, CopilotLlmRequest, CopilotRunRequest, CopilotRunResponse,
    CopilotStreamClient, CopilotStreamEvent, CopilotStreamTelemetry, HttpMethod, PiiMode,
    ProviderConfig, MAX_TELEMETRY_EVENTS_PER_STREAM, MAX_TELEMETRY_TARGET_BYTES,
};
use super::usage::TokenUsage;
pub use super::wire::{
    send_local_http, send_local_http_streaming, send_local_http_streaming_with_lan,
};
use super::wire_error::{WireTransportError, MAX_RETRY_AFTER};

const MAX_WIRE_HEADER_BYTES: usize = 16 * 1024;
const MAX_REQUEST_RETRIES: u32 = 3;
const RETRY_BASE_MS: u64 = 200;
const RETRY_MAX_MS: u64 = 8_000;
const CANCEL_SLEEP_SLICE: Duration = Duration::from_millis(50);

pub fn validate_wire_headers(headers: &[(String, String)]) -> Result<(), ConsorsOfficeError> {
    if headers.len() > 8 {
        return Err(ConsorsOfficeError::SecurityViolation(
            "모델 요청 헤더 수가 허용 상한을 초과했습니다.".to_string(),
        ));
    }
    let mut total_bytes = 0usize;
    for (name, val) in headers {
        let allowed_name = matches!(
            name.as_str(),
            "Authorization" | "api-key" | "x-api-key" | "anthropic-version" | "x-goog-api-key"
        );
        if !allowed_name {
            return Err(ConsorsOfficeError::SecurityViolation(
                "허용되지 않은 모델 인증 헤더 이름입니다.".to_string(),
            ));
        }
        total_bytes = total_bytes
            .saturating_add(name.len())
            .saturating_add(val.len());
        if total_bytes > MAX_WIRE_HEADER_BYTES {
            return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                "모델 요청 헤더가 허용 상한을 초과했습니다.".to_string(),
            ));
        }
        let check_slice = if name == "Authorization" {
            val.strip_prefix("Bearer ").unwrap_or(val.as_str())
        } else {
            val.as_str()
        };
        if check_slice.is_empty() || check_slice.bytes().any(|b| !(0x21..=0x7E).contains(&b)) {
            return Err(ConsorsOfficeError::SecurityViolation(
                "인증 헤더에는 공백·제어 문자·비ASCII 문자를 포함할 수 없습니다.".to_string(),
            ));
        }
    }
    Ok(())
}

fn is_loopback_host(host: &str) -> bool {
    let bare = host
        .strip_prefix('[')
        .and_then(|s| s.strip_suffix(']'))
        .unwrap_or(host);
    bare.eq_ignore_ascii_case("localhost") || bare == "::1" || bare.starts_with("127.")
}

fn jittered_backoff(attempt: u32, base_ms: u64, retry_after: Option<Duration>) -> Duration {
    if let Some(ra) = retry_after {
        return ra.min(MAX_RETRY_AFTER);
    }
    if base_ms == 0 {
        return Duration::ZERO;
    }
    let exp_ms = base_ms
        .saturating_mul(1u64 << attempt.min(6))
        .min(RETRY_MAX_MS);
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0u64, |d| d.subsec_nanos() as u64);
    let mut x = nanos ^ u64::from(attempt).wrapping_mul(0x9E37_79B9_7F4A_7C15);
    x ^= x >> 30;
    x = x.wrapping_mul(0xBF58_476D_1CE4_E5B9);
    x ^= x >> 27;
    // [0.90, 1.10] 범위 지터
    let factor_milli = 900 + (x % 201);
    Duration::from_millis(exp_ms.saturating_mul(factor_milli) / 1000)
}

fn sleep_cancellable(cancel: &CancelHandle, wait: Duration) -> Result<(), ConsorsOfficeError> {
    if cancel.is_cancelled() {
        return Err(ConsorsOfficeError::InvalidArgument(
            CANCELLED_MESSAGE.to_string(),
        ));
    }
    let mut remaining = wait;
    while !remaining.is_zero() {
        let step = remaining.min(CANCEL_SLEEP_SLICE);
        std::thread::sleep(step);
        if cancel.is_cancelled() {
            return Err(ConsorsOfficeError::InvalidArgument(
                CANCELLED_MESSAGE.to_string(),
            ));
        }
        remaining = remaining.saturating_sub(step);
    }
    Ok(())
}

enum RetryStep<T> {
    Ok(T),
    Retryable {
        err: ConsorsOfficeError,
        retry_after: Option<Duration>,
    },
    Fatal(ConsorsOfficeError),
}

fn run_with_retry<T>(
    cancel: &CancelHandle,
    max_retries: u32,
    base_ms: u64,
    mut attempt_fn: impl FnMut() -> RetryStep<T>,
) -> Result<T, ConsorsOfficeError> {
    for attempt in 0..=max_retries {
        cancel
            .check()
            .map_err(ConsorsOfficeError::InvalidArgument)?;
        match attempt_fn() {
            RetryStep::Ok(val) => return Ok(val),
            RetryStep::Fatal(err) => return Err(err),
            RetryStep::Retryable { err, retry_after } => {
                if attempt == max_retries {
                    return Err(err);
                }
                let wait = jittered_backoff(attempt, base_ms, retry_after);
                sleep_cancellable(cancel, wait)?;
            }
        }
    }
    Err(ConsorsOfficeError::InvalidArgument(
        "모델 요청 재시도 상한을 초과했습니다.".to_string(),
    ))
}

fn precheck(req: &CopilotLlmRequest) -> Result<(), ConsorsOfficeError> {
    validate_wire_headers(&req.headers)?;
    req.cancel
        .check()
        .map_err(ConsorsOfficeError::InvalidArgument)
}

fn dispatch_transport_once(
    req: &CopilotLlmRequest,
    host_llm: Option<&CopilotLlmClient<'_>>,
) -> Result<String, WireTransportError> {
    if let Some(client) = host_llm {
        return client(req);
    }
    if req.is_https {
        return Err(WireTransportError::Protocol(
            "원격 HTTPS 모델 연결은 데스크톱 앱에서 사용할 수 있습니다. 로컬 HTTP(127.0.0.1) 서버를 선택하세요."
                .to_string(),
        ));
    }
    send_local_http(req)
}

pub(super) fn dispatch_transport_no_retry(
    req: &CopilotLlmRequest,
    host_llm: Option<&CopilotLlmClient<'_>>,
) -> Result<String, ConsorsOfficeError> {
    precheck(req)?;
    dispatch_transport_once(req, host_llm).map_err(WireTransportError::into_consorsoffice_error)
}

pub(super) fn dispatch_transport(
    req: &CopilotLlmRequest,
    host_llm: Option<&CopilotLlmClient<'_>>,
) -> Result<String, ConsorsOfficeError> {
    precheck(req)?;
    let is_loopback = is_loopback_host(&req.host);
    run_with_retry(
        &req.cancel,
        MAX_REQUEST_RETRIES,
        RETRY_BASE_MS,
        || match dispatch_transport_once(req, host_llm) {
            Ok(raw) => RetryStep::Ok(raw),
            Err(err) if err.is_retryable(is_loopback) => RetryStep::Retryable {
                retry_after: err.retry_after(),
                err: err.into_consorsoffice_error(),
            },
            Err(err) => RetryStep::Fatal(err.into_consorsoffice_error()),
        },
    )
}

pub(super) fn build_http_req(
    method: HttpMethod,
    endpoint: &ValidatedEndpoint,
    headers: Vec<(String, String)>,
    body_json: String,
    cancel: CancelHandle,
) -> CopilotLlmRequest {
    CopilotLlmRequest {
        method,
        url: endpoint.url.clone(),
        host: endpoint.host.clone(),
        port: endpoint.port,
        path: endpoint.path.clone(),
        is_https: endpoint.is_https,
        resolved_addrs: endpoint.resolved_addrs.clone(),
        headers,
        body_json,
        cancel,
        stream: false,
    }
}

pub fn test_provider_endpoint(
    provider: &ProviderConfig,
    endpoint: &ValidatedEndpoint,
    host_llm: Option<&CopilotLlmClient<'_>>,
) -> Result<String, ConsorsOfficeError> {
    test_provider_endpoint_with_zdr(provider, endpoint, host_llm, false)
}

pub fn test_provider_endpoint_with_zdr(
    provider: &ProviderConfig,
    endpoint: &ValidatedEndpoint,
    host_llm: Option<&CopilotLlmClient<'_>>,
    require_zdr: bool,
) -> Result<String, ConsorsOfficeError> {
    let model = provider.model.trim();
    if model.is_empty() {
        return Err(ConsorsOfficeError::InvalidArgument(
            "모델 ID를 입력하세요.".to_string(),
        ));
    }
    let headers = build_provider_headers(provider)?;
    let body_json = build_provider_ping_body_with_zdr(provider, require_zdr);
    let req = build_http_req(
        HttpMethod::Post,
        endpoint,
        headers,
        body_json,
        CancelHandle::default(),
    );
    let raw = dispatch_transport(&req, host_llm)?;
    let _parsed = StrictJsonValue::parse(&raw).map_err(|_| {
        ConsorsOfficeError::InvalidArgument(
            "모델 서버 응답이 올바른 JSON 형식이 아닙니다.".to_string(),
        )
    })?;
    let label = format!("{} 연결 확인 완료 ({model})", provider.kind.display_name());
    let mut out = String::with_capacity(128);
    out.push_str("{\"status\":\"ok\",\"message\":");
    push_json_str(&mut out, &label);
    out.push('}');
    Ok(out)
}

pub fn should_fail_closed_on_test_error(err: &ConsorsOfficeError) -> bool {
    match err {
        ConsorsOfficeError::SecurityViolation(_)
        | ConsorsOfficeError::ResourceBudgetExceeded(_) => true,
        ConsorsOfficeError::InvalidArgument(msg) => {
            msg.contains("콘텐츠 인코딩")
                || msg.contains("HTTP 401")
                || msg.contains("상한")
                || msg.contains("데스크톱 앱")
                || msg.contains("API 키")
        }
        _ => false,
    }
}

pub fn test_provider_models_endpoint(
    provider: &ProviderConfig,
    endpoint: &ValidatedEndpoint,
    target_model: Option<&str>,
    host_llm: Option<&CopilotLlmClient<'_>>,
) -> Result<String, ConsorsOfficeError> {
    let headers = build_provider_headers(provider)?;
    let req = build_http_req(
        HttpMethod::Get,
        endpoint,
        headers,
        String::new(),
        CancelHandle::default(),
    );
    let raw = dispatch_transport(&req, host_llm)?;
    let discovered = parse_discovered_models(provider.kind, &raw)?;
    if let Some(expected) = target_model.map(str::trim).filter(|m| !m.is_empty()) {
        let found = discovered.iter().any(|m| {
            m.id == expected
                || m.id.strip_prefix("models/") == Some(expected)
                || expected.strip_prefix("models/") == Some(m.id.as_str())
        });
        if !found {
            return Err(ConsorsOfficeError::InvalidArgument(
                "선택한 모델이 제공자 목록에 없어 최소 ping으로 전환합니다.".to_string(),
            ));
        }
        let label = format!(
            "{} 연결 확인 완료 ({expected})",
            provider.kind.display_name()
        );
        let mut out = String::with_capacity(128);
        out.push_str("{\"status\":\"ok\",\"message\":");
        push_json_str(&mut out, &label);
        out.push('}');
        return Ok(out);
    }
    let label = format!(
        "{} 연결 확인 완료 (사용 가능한 모델 {}개)",
        provider.kind.display_name(),
        discovered.len()
    );
    let mut out = String::with_capacity(128);
    out.push_str("{\"status\":\"ok\",\"message\":");
    push_json_str(&mut out, &label);
    out.push('}');
    Ok(out)
}

pub fn discover_provider_models(
    provider: &ProviderConfig,
    endpoint: Option<&ValidatedEndpoint>,
    host_llm: Option<&CopilotLlmClient<'_>>,
) -> Result<String, ConsorsOfficeError> {
    let Some(ep) = endpoint else {
        return Ok(serialize_models_response(provider.kind, &[], false));
    };
    let headers = build_provider_headers(provider)?;
    let req = build_http_req(
        HttpMethod::Get,
        ep,
        headers,
        String::new(),
        CancelHandle::default(),
    );
    let raw = dispatch_transport(&req, host_llm)?;
    let discovered = parse_discovered_models(provider.kind, &raw)?;
    Ok(serialize_models_response(provider.kind, &discovered, true))
}

#[derive(Clone, Copy)]
pub struct StreamPlan<'a> {
    pub request_id: &'a str,
    pub client: &'a CopilotStreamClient<'a>,
    pub events: &'a CopilotEventSink<'a>,
}

pub fn run_remote_or_local(
    req: &CopilotRunRequest,
    endpoint: &ValidatedEndpoint,
    host_llm: Option<&CopilotLlmClient<'_>>,
    stream: Option<StreamPlan<'_>>,
    cancel: CancelHandle,
) -> Result<CopilotRunResponse, ConsorsOfficeError> {
    let default_guard = CopilotEnterpriseGuard::default();
    run_remote_or_local_with_guard(req, endpoint, host_llm, stream, cancel, &default_guard)
}

pub fn run_remote_or_local_with_guard(
    req: &CopilotRunRequest,
    endpoint: &ValidatedEndpoint,
    host_llm: Option<&CopilotLlmClient<'_>>,
    stream: Option<StreamPlan<'_>>,
    cancel: CancelHandle,
    guard: &CopilotEnterpriseGuard,
) -> Result<CopilotRunResponse, ConsorsOfficeError> {
    let mut pii_redacted_out = 0usize;
    run_remote_or_local_with_guard_tracked(
        req,
        endpoint,
        host_llm,
        stream,
        cancel,
        guard,
        &mut pii_redacted_out,
    )
}

pub(super) fn run_remote_or_local_with_guard_tracked(
    req: &CopilotRunRequest,
    endpoint: &ValidatedEndpoint,
    host_llm: Option<&CopilotLlmClient<'_>>,
    stream: Option<StreamPlan<'_>>,
    cancel: CancelHandle,
    guard: &CopilotEnterpriseGuard,
    pii_redacted_out: &mut usize,
) -> Result<CopilotRunResponse, ConsorsOfficeError> {
    guard.check_policy_loaded()?;
    if req.provider.model.trim().is_empty() {
        return Err(ConsorsOfficeError::InvalidArgument(
            "모델 ID를 입력하세요.".to_string(),
        ));
    }
    guard.validate_pii_override(req.allow_pii_once)?;
    let headers = build_provider_headers(&req.provider)?;
    let one_shot = req.lightweight || req.command.is_some();

    let is_loopback_target = !endpoint.resolved_addrs.is_empty()
        && endpoint
            .resolved_addrs
            .iter()
            .all(|addr| is_exact_loopback_ip(addr.ip()));
    let mut vault = PiiVault::new();
    let pii_protected = match guard.pii_mode {
        PiiMode::Optional => !is_loopback_target && !req.allow_pii_once,
        PiiMode::Mandatory | PiiMode::BlockEgress => !is_loopback_target,
    };
    let instructions_to_send = if pii_protected && !req.instructions.is_empty() {
        vault.redact_text_sequential(&req.instructions)
    } else {
        req.instructions.clone()
    };
    let (system_prompt, raw_context_block, raw_volatile_state, raw_user_prompt) =
        build_prompt_bundle_for_llm_with_instructions(req, &instructions_to_send)?;
    let (history_to_send, ctx_to_send, volatile_to_send, prompt_to_send, steps_to_send) =
        if !pii_protected {
            (
                if one_shot {
                    Vec::new()
                } else {
                    req.history.clone()
                },
                raw_context_block,
                raw_volatile_state,
                raw_user_prompt,
                req.loop_steps.clone(),
            )
        } else {
            // 실제 배치 순서(Tier 1 지시문 -> Tier 2 문서 -> Tier 3 priorHistory -> Tier 4 가변/질문 -> Tier 5 loopSteps)대로 순차 예약·치환한다.
            let redacted_ctx = vault.redact_text_sequential(&raw_context_block);
            let redacted_history = if one_shot {
                Vec::new()
            } else {
                vault.redact_history_sequential(&req.history)
            };
            let redacted_volatile = vault.redact_text_sequential(&raw_volatile_state);
            let redacted_prompt = vault.redact_text_sequential(&raw_user_prompt);
            let redacted_steps = vault.redact_history_sequential(&req.loop_steps);
            let detected = vault.redacted_count();
            *pii_redacted_out = detected;
            if guard.pii_mode == PiiMode::BlockEgress && detected > 0 {
                return Err(ConsorsOfficeError::SecurityViolation(
                    "관리자 개인정보 차단 정책(block_egress)에 따라 개인정보가 포함된 외부 전송이 차단되었습니다."
                        .to_string(),
                ));
            }
            (
                redacted_history,
                redacted_ctx,
                redacted_volatile,
                redacted_prompt,
                redacted_steps,
            )
        };

    let body_json = build_provider_chat_body_with_zdr(
        req,
        &history_to_send,
        &ctx_to_send,
        &volatile_to_send,
        &prompt_to_send,
        &steps_to_send,
        stream.is_some(),
        &system_prompt,
        guard.require_zdr,
    )?;
    let mut http_req = build_http_req(HttpMethod::Post, endpoint, headers, body_json, cancel);
    let (content, reasoning, usage, truncated) = match stream {
        Some(plan) => {
            http_req.stream = true;
            let outcome = read_streamed(req, &http_req, plan, &vault)?;
            (
                outcome.content,
                outcome.reasoning,
                outcome.usage,
                outcome.truncated,
            )
        }
        None => {
            let raw_response = dispatch_transport(&http_req, host_llm)?;
            let ext = extract_provider_completion_full(req.provider.kind, &raw_response)?;
            (ext.content, ext.reasoning, ext.usage, ext.truncated)
        }
    };
    let mut resp =
        parse_and_validate_assistant_output(req, &content, reasoning, usage, truncated, &vault);
    vault.restore_response(&mut resp);
    resp.pii_protected = pii_protected;
    resp.pii_redacted_count = vault.redacted_count();
    resp.pii_categories = vault.redacted_summary();
    resp.images_dropped = req.images_dropped();
    Ok(resp)
}

fn default_stream_telemetry_anchor(req: &CopilotRunRequest) -> (Option<String>, Option<String>) {
    let bounds = req
        .selection
        .range
        .as_deref()
        .map(|r| sanitize_telemetry_field(r, MAX_TELEMETRY_TARGET_BYTES))
        .filter(|s| !s.is_empty());
    let cursor = if let Some(b) = bounds.clone() {
        Some(b)
    } else if let Some(idx) = req.selection.paragraph_index {
        Some(format!("paragraph:{idx}"))
    } else {
        req.selection.slide_index.map(|idx| format!("slide:{idx}"))
    };
    (cursor, bounds)
}

fn read_streamed(
    req: &CopilotRunRequest,
    http_req: &CopilotLlmRequest,
    plan: StreamPlan<'_>,
    vault: &PiiVault,
) -> Result<StreamOutcome, ConsorsOfficeError> {
    precheck(http_req)?;
    let is_loopback = is_loopback_host(&http_req.host);
    let (default_cursor, default_bounds) = default_stream_telemetry_anchor(req);
    run_with_retry(&http_req.cancel, MAX_REQUEST_RETRIES, RETRY_BASE_MS, || {
        let mut assembler = StreamAssembler::new(req.provider.kind);
        let mut restorer = StreamingPiiRestorer::default();
        let mut seq = 0u32;
        let mut emitted_telemetry = 0u32;
        let sent = {
            let mut sink = |chunk: &[u8]| {
                let (maybe_text, action) = assembler.feed_chunk(chunk);
                for transition in assembler.take_phase_transitions() {
                    if emitted_telemetry >= MAX_TELEMETRY_EVENTS_PER_STREAM {
                        break;
                    }
                    let tool_target = transition.tool_name.as_deref().map(|name| {
                        sanitize_telemetry_field(
                            &format!("tool:{name}"),
                            MAX_TELEMETRY_TARGET_BYTES,
                        )
                    });
                    let cursor_target = tool_target
                        .as_deref()
                        .filter(|s| !s.is_empty())
                        .or(default_cursor.as_deref());
                    (plan.events)(&CopilotStreamEvent::telemetry(
                        plan.request_id,
                        seq,
                        CopilotStreamTelemetry {
                            cursor_target,
                            phase_label: transition.phase.as_label(),
                            affected_bounds: default_bounds.as_deref(),
                            warning_cells: &[],
                        },
                    ));
                    seq = seq.saturating_add(1);
                    emitted_telemetry += 1;
                }
                if let Some(text) = maybe_text {
                    let restored = restorer.push(vault, &text);
                    if !restored.is_empty() {
                        (plan.events)(&CopilotStreamEvent::text(plan.request_id, seq, &restored));
                        seq = seq.saturating_add(1);
                    }
                }
                action
            };
            (plan.client)(http_req, &mut sink)
        };
        let raw = match sent {
            Ok(raw) => raw,
            Err(wire_err) => {
                if let Some(reason) = assembler.refusal() {
                    return RetryStep::Fatal(ConsorsOfficeError::InvalidArgument(format!(
                        "안전 정책으로 모델 응답이 거부되었습니다 ({reason})."
                    )));
                }
                if let Some(failure) = assembler.failure() {
                    return RetryStep::Fatal(ConsorsOfficeError::InvalidArgument(
                        failure.to_string(),
                    ));
                }
                if seq == 0 && wire_err.is_retryable(is_loopback) {
                    return RetryStep::Retryable {
                        retry_after: wire_err.retry_after(),
                        err: wire_err.into_consorsoffice_error(),
                    };
                }
                return RetryStep::Fatal(wire_err.into_consorsoffice_error());
            }
        };
        match assembler.finish_outcome(&raw) {
            Ok(outcome) => {
                let flushed = restorer.flush(vault);
                if !flushed.is_empty() {
                    (plan.events)(&CopilotStreamEvent::text(plan.request_id, seq, &flushed));
                }
                RetryStep::Ok(outcome)
            }
            Err(StreamFinishError::Interrupted(msg)) => {
                let err = ConsorsOfficeError::InvalidArgument(msg);
                if seq == 0 {
                    RetryStep::Retryable {
                        err,
                        retry_after: None,
                    }
                } else {
                    RetryStep::Fatal(err)
                }
            }
            Err(StreamFinishError::Fatal(err)) => RetryStep::Fatal(err),
        }
    })
}

fn strip_code_fence(raw: &str) -> &str {
    let trimmed = raw.trim();
    if let Some(after_open) = trimmed.strip_prefix("```") {
        let after_lang = match after_open.find('\n') {
            Some(idx) => &after_open[idx + 1..],
            None => after_open,
        };
        if let Some(inner) = after_lang.strip_suffix("```") {
            return inner.trim();
        }
    }
    trimmed
}

fn parse_and_validate_assistant_output(
    req: &CopilotRunRequest,
    content: &str,
    default_reasoning: String,
    usage: Option<TokenUsage>,
    truncated: bool,
    vault: &PiiVault,
) -> CopilotRunResponse {
    let default_reasoning = vault.restore_text(&default_reasoning);
    let candidate = strip_code_fence(content);
    let parsed_obj = StrictJsonValue::parse(candidate)
        .ok()
        .and_then(|v| match v {
            StrictJsonValue::Object(o) => Some(o),
            _ => None,
        });
    let Some(mut obj) = parsed_obj.filter(|o| {
        StrictJsonValue::get_str(o, "reply").is_some()
            || StrictJsonValue::get_field(o, "toolCalls").is_some()
            || StrictJsonValue::get_field(o, "operations").is_some()
    }) else {
        return CopilotRunResponse {
            mode: req.mode,
            reply: vault.restore_text(content.trim()),
            reasoning: default_reasoning,
            updated_in_place: false,
            operations: Vec::new(),
            dropped_operations: 0,
            dropped_reasons: Vec::new(),
            locations: Vec::new(),
            tool_calls: Vec::new(),
            usage,
            truncated,
            pii_protected: false,
            pii_redacted_count: 0,
            pii_categories: super::pii::PiiSummary::default(),
            images_dropped: false,
        };
    };
    // 검증기 실행 전에 자리표시자를 원문으로 복원해 셀 좌표·시트 이름·길이 상한 검사를 실제 값 기준으로 수행한다.
    vault.restore_json_entries(&mut obj);
    let reply = StrictJsonValue::get_str(&obj, "reply").unwrap_or("");
    let reasoning = StrictJsonValue::get_str(&obj, "reasoning")
        .filter(|s| !s.is_empty())
        .map(ToString::to_string)
        .unwrap_or(default_reasoning);

    let validated = if req.is_read_only() {
        ValidatedOperations::default()
    } else {
        match StrictJsonValue::get_field(&obj, "operations") {
            Some(StrictJsonValue::Array(items)) => validate_operations(req, items),
            Some(StrictJsonValue::Null) | None => ValidatedOperations::default(),
            Some(_) => ValidatedOperations {
                operations: Vec::new(),
                dropped: 1,
                dropped_reasons: vec!["operations 필드는 배열이어야 합니다.".to_string()],
            },
        }
    };
    let ValidatedOperations {
        operations,
        dropped,
        dropped_reasons,
    } = validated;
    let locations = StrictJsonValue::get_field(&obj, "locations")
        .and_then(StrictJsonValue::as_array)
        .map(validate_locations)
        .unwrap_or_default();
    let tool_calls = StrictJsonValue::get_field(&obj, "toolCalls")
        .and_then(StrictJsonValue::as_array)
        .map(|items| validate_tool_calls(req, items))
        .unwrap_or_default();

    CopilotRunResponse {
        mode: req.mode,
        reply: reply.to_string(),
        reasoning,
        updated_in_place: !operations.is_empty(),
        operations,
        dropped_operations: dropped,
        dropped_reasons,
        locations,
        tool_calls,
        usage,
        truncated,
        pii_protected: false,
        pii_redacted_count: 0,
        pii_categories: super::pii::PiiSummary::default(),
        images_dropped: false,
    }
}

#[cfg(test)]
mod retry_tests {
    use super::*;
    use std::sync::atomic::{AtomicU32, Ordering};
    use std::sync::Arc;

    #[test]
    fn retry_state_machine_retries_transient_503_and_stops_on_non_retryable() {
        let cancel = CancelHandle::default();
        let calls = AtomicU32::new(0);
        let res = run_with_retry(&cancel, 3, 0, || {
            let n = calls.fetch_add(1, Ordering::SeqCst);
            if n < 2 {
                let err = WireTransportError::HttpStatus {
                    status: 503,
                    detail: "overloaded".to_string(),
                    error_code: None,
                    retry_after: None,
                };
                assert!(err.is_retryable(false));
                RetryStep::Retryable {
                    err: err.into_consorsoffice_error(),
                    retry_after: None,
                }
            } else {
                RetryStep::Ok("recovered")
            }
        });
        assert_eq!(res.unwrap(), "recovered");
        assert_eq!(calls.load(Ordering::SeqCst), 3);

        // Non-retryable error code fails on attempt 1.
        let calls2 = AtomicU32::new(0);
        let res2: Result<(), ConsorsOfficeError> = run_with_retry(&cancel, 3, 0, || {
            calls2.fetch_add(1, Ordering::SeqCst);
            let err = WireTransportError::HttpStatus {
                status: 429,
                detail: "quota".to_string(),
                error_code: Some("insufficient_quota".to_string()),
                retry_after: None,
            };
            if err.is_retryable(false) {
                RetryStep::Retryable {
                    err: err.into_consorsoffice_error(),
                    retry_after: None,
                }
            } else {
                RetryStep::Fatal(err.into_consorsoffice_error())
            }
        });
        assert!(res2.is_err());
        assert_eq!(calls2.load(Ordering::SeqCst), 1);
    }

    #[test]
    fn cancel_handle_aborts_backoff_sleep_promptly() {
        let cancel = CancelHandle::default();
        let cancel_bg = cancel.clone();
        let cancelled_after = Arc::new(AtomicU32::new(0));
        let flag = Arc::clone(&cancelled_after);
        let t = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(40));
            flag.store(1, Ordering::SeqCst);
            cancel_bg.cancel();
        });
        let err = sleep_cancellable(&cancel, Duration::from_secs(30)).unwrap_err();
        t.join().unwrap();
        assert_eq!(cancelled_after.load(Ordering::SeqCst), 1);
        assert!(err.to_string().contains("취소"), "{err}");
    }

    #[test]
    fn streaming_emits_monotonic_phase_transition_telemetry_events() {
        use super::super::types::{ChunkSink, CopilotStreamKind};
        use std::sync::Mutex;

        let payload = r#"{"action":"copilot_run","requestId":"tel-phase-1","stream":true,"mode":"edit","module":"SHEET","prompt":"정리","selection":{"range":"B2:B20"},"provider":{"kind":"openai","baseUrl":"https://api.openai.com/v1","model":"gpt-4o","apiKey":"sk-test"},"context":{"sheet":{"name":"S1","cells":[]}}}"#;
        let chunks = [
            "data: {\"choices\":[{\"delta\":{\"reasoning_content\":\"먼저 분석\"}}]}\n\n",
            "data: {\"choices\":[{\"delta\":{\"reasoning_content\":\" 계속 분석\"}}]}\n\n",
            "data: {\"choices\":[{\"delta\":{\"tool_calls\":[{\"index\":0,\"function\":{\"name\":\"emit_copilot_turn\",\"arguments\":\"{\\\"reply\\\":\\\"초안\"}}]}}]}\n\n",
            "data: {\"choices\":[{\"delta\":{\"tool_calls\":[{\"index\":0,\"function\":{\"arguments\":\" 작성\\\",\\\"operations\\\":[{\\\"kind\\\":\\\"sheet.write\\\",\\\"sheet\\\":\\\"S1\\\",\\\"cells\\\":[{\\\"coord\\\":\\\"B2\\\",\\\"raw\\\":\\\"1\\\"}]}]}\"}}],\"finish_reason\":\"tool_calls\"}}]}\n\n",
            "data: [DONE]\n\n",
        ];
        let stream_cb = |_req: &CopilotLlmRequest,
                         sink: &mut ChunkSink<'_>|
         -> Result<String, WireTransportError> {
            let mut full = String::new();
            for chunk in chunks {
                full.push_str(chunk);
                let _ = sink(chunk.as_bytes());
            }
            Ok(full)
        };
        type RecordedStreamEvent = (u32, String, Option<String>, Option<String>);
        let recorded: Mutex<Vec<RecordedStreamEvent>> = Mutex::new(Vec::new());
        let events_cb = |ev: &CopilotStreamEvent<'_>| {
            let mut lock = recorded.lock().unwrap();
            match ev.kind {
                CopilotStreamKind::Text => {
                    lock.push((ev.seq, format!("text:{}", ev.text), None, None));
                }
                CopilotStreamKind::Telemetry(t) => {
                    lock.push((
                        ev.seq,
                        format!("telemetry:{}", t.phase_label),
                        t.cursor_target.map(ToString::to_string),
                        t.affected_bounds.map(ToString::to_string),
                    ));
                }
            }
        };
        let raw = crate::ConsorsOfficeIpcRouter::dispatch_for_owner_with_shell_writers(
            "run_smart_assistant",
            payload,
            "",
            crate::ShellWriters {
                llm_stream: Some(&stream_cb),
                copilot_events: Some(&events_cb),
                ..crate::ShellWriters::default()
            },
        )
        .unwrap();
        let resp: serde_json::Value = serde_json::from_str(&raw).unwrap();
        assert_eq!(resp["reply"], "초안 작성");
        assert!(resp["piiCategories"].is_object(), "{resp}");

        let events = recorded.into_inner().unwrap();
        for (idx, (seq, _, _, _)) in events.iter().enumerate() {
            assert_eq!(*seq as usize, idx, "monotonic gap-free seq: {events:?}");
        }
        let phases: Vec<&str> = events
            .iter()
            .filter_map(|(_, label, _, _)| label.strip_prefix("telemetry:"))
            .collect();
        assert_eq!(
            phases,
            vec!["thinking", "drafting", "tool_planning"],
            "expected deduplicated phase transitions: {events:?}"
        );
    }
}
