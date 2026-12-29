//! 참조 구현: microsoft/FreeHand (MIT License, Copyright (c) Microsoft Corporation),
//! 커밋 `67a968330f376e5b3791e2778caf27cd908c5781`,
//! `src/freehand/runtime/agent.py:608-615, 662-663, 1163-1195` (단일 재시도 상태 머신, 루프백 빠른 중단, 지터 지수 백오프).
//!
//! 코파일럿 모델 HTTP/HTTPS 전송 클라이언트, 응답·연결 확인 및 멀티턴 도구 호출 실행 오케스트레이터.

use consorsoffice_formats::{ConsorsOfficeError, StrictJsonValue};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use super::cancel::{CancelHandle, CANCELLED_MESSAGE};
use super::context::ImageInput;
use super::operations::{
    validate_locations, validate_operations, validate_tool_calls, ValidatedOperations,
};
use super::pii::{PiiVault, StreamingPiiRestorer};
use super::prompt::build_prompt_bundle_for_llm_with_instructions;
use super::providers::{
    build_provider_chat_body_with_response_format, build_provider_headers,
    build_provider_ping_body_with_zdr, extract_provider_completion_full,
    initial_response_format_mode, parse_discovered_models, serialize_models_response,
    ResponseFormatMode,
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
    let effective_taint = super::taint::SessionTaint::derive_effective(req);
    if !is_loopback_target && effective_taint.is_confidential() && effective_taint.is_untrusted() {
        return Err(ConsorsOfficeError::SecurityViolation(
            "기밀(C) 등급 및 비신뢰(untrusted) 오염 세션의 외부 클라우드 전송이 차단되었습니다."
                .to_string(),
        ));
    }
    if guard.pii_mode == PiiMode::BlockEgress && !is_loopback_target && !req.images.is_empty() {
        return Err(ConsorsOfficeError::SecurityViolation(
            "관리자 개인정보 차단 정책(block_egress)에 따라 첨부 이미지의 외부 전송이 차단되었습니다."
                .to_string(),
        ));
    }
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
    if let Some(limits) = req.usage_limits {
        let mut current = req.usage_so_far.unwrap_or_default();
        if req.usage_so_far.is_none() {
            let step_requests = req
                .loop_steps
                .iter()
                .filter(|s| s.role == "assistant" || !s.tool_calls.is_empty())
                .count() as u64;
            let step_tools: u64 = req
                .loop_steps
                .iter()
                .map(|s| s.tool_calls.len() as u64)
                .sum();
            current.requests = current.requests.max(step_requests);
            current.tool_calls = current.tool_calls.max(step_tools);
        }
        limits
            .check_before_request(&current)
            .map_err(super::usage::UsageLimitExceeded::into_error)?;
    }
    let (
        history_to_send,
        ctx_to_send,
        volatile_to_send,
        prompt_to_send,
        steps_to_send,
        images_to_send,
    ) = if !pii_protected {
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
            req.vision_images().to_vec(),
        )
    } else {
        // 실제 배치 순서(Tier 1 지시문 -> Tier 2 문서 -> Tier 3 priorHistory -> Tier 4 가변/질문/이미지 -> Tier 5 loopSteps)대로 순차 예약·치환한다.
        let mut redacted_ctx = vault.redact_text_sequential(&raw_context_block);
        if let Some(sheet) = &req.context.sheet {
            redacted_ctx = vault.redact_sheet_split_cells(sheet, &redacted_ctx);
        }
        let redacted_history = if one_shot {
            Vec::new()
        } else {
            vault.redact_history_sequential(&req.history)
        };
        let redacted_volatile = vault.redact_text_sequential(&raw_volatile_state);
        let redacted_prompt = vault.redact_text_sequential(&raw_user_prompt);
        let redacted_images: Vec<ImageInput> = req
            .vision_images()
            .iter()
            .map(|img| ImageInput {
                media_type: img.media_type.clone(),
                label: vault.redact_text_sequential(&img.label),
                data: img.data.clone(),
            })
            .collect();
        let redacted_steps = vault.redact_loop_steps_sequential(&req.loop_steps);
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
            redacted_images,
        )
    };

    let mut rf_mode = initial_response_format_mode(req);
    let body_json = build_provider_chat_body_with_response_format(
        req,
        &history_to_send,
        &ctx_to_send,
        &volatile_to_send,
        &prompt_to_send,
        &steps_to_send,
        &images_to_send,
        stream.is_some(),
        &system_prompt,
        guard.require_zdr,
        rf_mode,
    )?;
    let mut http_req = build_http_req(HttpMethod::Post, endpoint, headers, body_json, cancel);
    let dispatch_started = Instant::now();
    let (content, reasoning, usage, truncated, ttft_ms) = match stream {
        Some(plan) => {
            http_req.stream = true;
            let (outcome, first_chunk_ms) = loop {
                match read_streamed(req, &http_req, plan, &vault, dispatch_started) {
                    Ok(out) => break out,
                    Err(err) if is_response_format_400_error(&err) => {
                        let Some(next_mode) = next_fallback_response_format(rf_mode, &err) else {
                            return Err(err);
                        };
                        rf_mode = next_mode;
                        http_req.body_json = build_provider_chat_body_with_response_format(
                            req,
                            &history_to_send,
                            &ctx_to_send,
                            &volatile_to_send,
                            &prompt_to_send,
                            &steps_to_send,
                            &images_to_send,
                            true,
                            &system_prompt,
                            guard.require_zdr,
                            rf_mode,
                        )?;
                    }
                    Err(err) => return Err(err),
                }
            };
            (
                outcome.content,
                outcome.reasoning,
                outcome.usage,
                outcome.truncated,
                first_chunk_ms,
            )
        }
        None => {
            let raw_response = loop {
                match dispatch_transport(&http_req, host_llm) {
                    Ok(raw) => break raw,
                    Err(err) if is_response_format_400_error(&err) => {
                        let Some(next_mode) = next_fallback_response_format(rf_mode, &err) else {
                            return Err(err);
                        };
                        rf_mode = next_mode;
                        http_req.body_json = build_provider_chat_body_with_response_format(
                            req,
                            &history_to_send,
                            &ctx_to_send,
                            &volatile_to_send,
                            &prompt_to_send,
                            &steps_to_send,
                            &images_to_send,
                            false,
                            &system_prompt,
                            guard.require_zdr,
                            rf_mode,
                        )?;
                    }
                    Err(err) => return Err(err),
                }
            };
            let elapsed_ms =
                u64::try_from(dispatch_started.elapsed().as_millis()).unwrap_or(u64::MAX);
            let ext = extract_provider_completion_full(req.provider.kind, &raw_response)?;
            (
                ext.content,
                ext.reasoning,
                ext.usage,
                ext.truncated,
                elapsed_ms,
            )
        }
    };
    let mut resp =
        parse_and_validate_assistant_output(req, &content, reasoning, usage, truncated, &vault);
    vault.restore_response(&mut resp);
    resp.ttft_ms = Some(ttft_ms);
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
    dispatch_started: Instant,
) -> Result<(StreamOutcome, u64), ConsorsOfficeError> {
    precheck(http_req)?;
    let is_loopback = is_loopback_host(&http_req.host);
    let (default_cursor, default_bounds) = default_stream_telemetry_anchor(req);
    run_with_retry(&http_req.cancel, MAX_REQUEST_RETRIES, RETRY_BASE_MS, || {
        let mut assembler = StreamAssembler::new(req.provider.kind);
        let mut restorer = StreamingPiiRestorer::default();
        let mut seq = 0u32;
        let mut emitted_telemetry = 0u32;
        let mut first_chunk_ms: Option<u64> = None;
        let sent = {
            let mut sink = |chunk: &[u8]| {
                if first_chunk_ms.is_none() && !chunk.is_empty() {
                    first_chunk_ms = Some(
                        u64::try_from(dispatch_started.elapsed().as_millis()).unwrap_or(u64::MAX),
                    );
                }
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
                let ttft_ms = first_chunk_ms.unwrap_or_else(|| {
                    u64::try_from(dispatch_started.elapsed().as_millis()).unwrap_or(u64::MAX)
                });
                RetryStep::Ok((outcome, ttft_ms))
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

const MAX_REPAIR_INPUT_BYTES: usize = 256 * 1024;
const MAX_REPAIR_DEPTH: usize = 32;

fn is_response_format_400_error(err: &ConsorsOfficeError) -> bool {
    let ConsorsOfficeError::InvalidArgument(msg) = err else {
        return false;
    };
    if !msg.contains("HTTP 400") {
        return false;
    }
    let lower = msg.to_ascii_lowercase();
    lower.contains("response_format")
        || lower.contains("json_schema")
        || lower.contains("json_object")
        || lower.contains("strict")
        || lower.contains("unknown field")
        || lower.contains("unsupported")
        || lower.contains("unrecognized")
}

fn next_fallback_response_format(
    current: ResponseFormatMode,
    err: &ConsorsOfficeError,
) -> Option<ResponseFormatMode> {
    let msg_lower = match err {
        ConsorsOfficeError::InvalidArgument(m) => m.to_ascii_lowercase(),
        _ => String::new(),
    };
    match current {
        ResponseFormatMode::StrictJsonSchema => {
            if msg_lower.contains("unknown field response_format")
                || msg_lower.contains("unrecognized field response_format")
            {
                Some(ResponseFormatMode::None)
            } else {
                Some(ResponseFormatMode::JsonObject)
            }
        }
        ResponseFormatMode::JsonObject => Some(ResponseFormatMode::None),
        ResponseFormatMode::None => None,
    }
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

/// Extracts the first inner markdown fenced block (` ```json ... ``` ` or ` ``` ... ``` `) when
/// surrounded by prose preamble or postscript.
fn extract_inner_fenced_block(raw: &str) -> Option<&str> {
    let open = raw.find("```")?;
    let after_open = &raw[open + 3..];
    let nl = after_open.find('\n')?;
    let body = &after_open[nl + 1..];
    let close = body.find("```")?;
    Some(body[..close].trim())
}

/// Finds the first balanced `{ ... }` JSON object slice in `raw`, ignoring braces inside string
/// literals and enforcing a strict `MAX_REPAIR_DEPTH` nesting cap (Fail-Closed).
fn extract_balanced_object_bounded(raw: &str) -> Result<Option<&str>, &'static str> {
    let bytes = raw.as_bytes();
    let mut start_opt: Option<usize> = None;
    let mut depth = 0usize;
    let mut in_str = false;
    let mut escaped = false;
    for (idx, &b) in bytes.iter().enumerate() {
        if start_opt.is_none() {
            if b == b'{' {
                start_opt = Some(idx);
                depth = 1;
            }
            continue;
        }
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
            b'{' => {
                depth += 1;
                if depth > MAX_REPAIR_DEPTH {
                    return Err("JSON 중첩 깊이가 상한(32)을 초과했습니다.");
                }
            }
            b'}' => {
                depth = depth.saturating_sub(1);
                if depth == 0 {
                    if let Some(start) = start_opt {
                        return Ok(Some(&raw[start..=idx]));
                    }
                }
            }
            _ => {}
        }
    }
    if start_opt.is_some() {
        return Err("JSON 객체의 닫는 중괄호('}')가 누락되었습니다.");
    }
    Ok(None)
}

/// Applies bounded, deterministic minimal repairs for common small-model JSON slips:
/// 1. Replaces curly/smart double quotes (`“`, `”`) in structural positions outside strings
///    while preserving typographic curly quotes inside ASCII `"..."` strings.
/// 2. Escapes raw unescaped newlines/tabs/CR inside string literals.
/// 3. Strips trailing commas directly before `}` or `]`.
fn repair_small_model_json(raw: &str) -> String {
    let mut normalized = String::with_capacity(raw.len() + 16);
    let mut in_str = false;
    let mut opened_by_curly = false;
    let mut escaped = false;
    for ch in raw.chars() {
        if in_str {
            if escaped {
                normalized.push(ch);
                escaped = false;
                continue;
            }
            match ch {
                '\\' => {
                    normalized.push('\\');
                    escaped = true;
                }
                '"' if !opened_by_curly => {
                    normalized.push('"');
                    in_str = false;
                }
                '"' => {
                    normalized.push_str("\\\"");
                }
                '\u{201D}' if opened_by_curly => {
                    normalized.push('"');
                    in_str = false;
                    opened_by_curly = false;
                }
                '\n' => normalized.push_str("\\n"),
                '\r' => normalized.push_str("\\r"),
                '\t' => normalized.push_str("\\t"),
                _ => normalized.push(ch),
            }
        } else {
            match ch {
                '"' => {
                    normalized.push('"');
                    in_str = true;
                    opened_by_curly = false;
                }
                '\u{201C}' | '\u{201D}' => {
                    normalized.push('"');
                    in_str = true;
                    opened_by_curly = true;
                }
                _ => normalized.push(ch),
            }
        }
    }

    // Pass 2: remove trailing commas before `}` or `]` outside strings.
    let bytes = normalized.as_bytes();
    let mut out = String::with_capacity(normalized.len());
    let mut i = 0usize;
    in_str = false;
    escaped = false;
    while i < bytes.len() {
        let b = bytes[i];
        if in_str {
            let ch = normalized[i..].chars().next().unwrap_or(' ');
            out.push(ch);
            if escaped {
                escaped = false;
            } else if b == b'\\' {
                escaped = true;
            } else if b == b'"' {
                in_str = false;
            }
            i += ch.len_utf8();
            continue;
        }
        if b == b'"' {
            in_str = true;
            out.push('"');
            i += 1;
            continue;
        }
        if b == b',' {
            let mut look = i + 1;
            while look < bytes.len() && bytes[look].is_ascii_whitespace() {
                look += 1;
            }
            if look < bytes.len() && matches!(bytes[look], b'}' | b']') {
                i += 1;
                continue;
            }
        }
        let ch = normalized[i..].chars().next().unwrap_or(' ');
        out.push(ch);
        i += ch.len_utf8();
    }
    out
}

fn is_copilot_envelope(
    obj: &[(String, StrictJsonValue)],
    extracted_from_prose: bool,
    read_only: bool,
) -> bool {
    let has_reply = StrictJsonValue::get_str(obj, "reply").is_some();
    let has_tools = StrictJsonValue::get_field(obj, "toolCalls").is_some();
    let has_ops = StrictJsonValue::get_field(obj, "operations").is_some();
    if read_only && extracted_from_prose {
        // In ask mode, do not hijack prose explanations that include example JSON snippets.
        has_tools
    } else {
        has_reply || has_tools || has_ops
    }
}

fn looks_like_broken_structured_attempt(content: &str) -> bool {
    let trimmed = content.trim();
    if trimmed.starts_with('{') || trimmed.starts_with("```json") || trimmed.contains("```json") {
        return true;
    }
    trimmed.contains('{')
        && (trimmed.contains("\"operations\"")
            || trimmed.contains("\"toolCalls\"")
            || trimmed.contains("\"reply\"")
            || trimmed.contains("\"kind\""))
}

fn try_extract_and_repair_object(
    content: &str,
    read_only: bool,
) -> (Option<Vec<(String, StrictJsonValue)>>, Option<String>) {
    let direct = strip_code_fence(content);
    if let Ok(StrictJsonValue::Object(obj)) = StrictJsonValue::parse(direct) {
        if is_copilot_envelope(&obj, false, read_only) {
            return (Some(obj), None);
        }
    }
    if content.len() > MAX_REPAIR_INPUT_BYTES {
        return (
            None,
            Some("응답 길이가 구조화 JSON 복구 상한(256 KiB)을 초과했습니다. 간결한 단일 JSON 객체로 다시 출력하십시오.".to_string()),
        );
    }

    let mut candidates: Vec<(&str, bool)> = Vec::with_capacity(3);
    if let Some(fenced) = extract_inner_fenced_block(content) {
        candidates.push((fenced, true));
    }
    let mut balance_err: Option<&'static str> = None;
    match extract_balanced_object_bounded(content) {
        Ok(Some(balanced)) => {
            let from_prose = balanced.len() < content.trim().len();
            candidates.push((balanced, from_prose));
        }
        Ok(None) => {}
        Err(reason) => balance_err = Some(reason),
    }
    if candidates.is_empty() && direct.starts_with('{') {
        candidates.push((direct, false));
    }

    for (cand, from_prose) in candidates {
        if let Ok(StrictJsonValue::Object(obj)) = StrictJsonValue::parse(cand) {
            if is_copilot_envelope(&obj, from_prose, read_only) {
                return (Some(obj), None);
            }
        }
        let repaired = repair_small_model_json(cand);
        if let Ok(StrictJsonValue::Object(obj)) = StrictJsonValue::parse(&repaired) {
            if is_copilot_envelope(&obj, from_prose, read_only) {
                return (Some(obj), None);
            }
        }
    }

    let hint = if let Some(err) = balance_err {
        format!("유효한 단일 JSON 객체({{\"reply\":\"...\",\"operations\":[...]}})만 출력하십시오. 원인: {err}")
    } else {
        "유효한 단일 JSON 객체({\"reply\":\"...\",\"operations\":[...]})만 출력하십시오. 서문·후행 쉼표·이스케이프되지 않은 줄바꿈을 제거하세요.".to_string()
    };
    (None, Some(hint))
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
    let read_only = req.is_read_only();
    let (parsed_obj, repair_diagnostic) = try_extract_and_repair_object(content, read_only);
    let Some(mut obj) = parsed_obj else {
        let needs_repair =
            !read_only && !req.lightweight && looks_like_broken_structured_attempt(content);
        let repair_hint = if needs_repair {
            repair_diagnostic
        } else {
            None
        };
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
            ttft_ms: None,
            truncated,
            pii_protected: false,
            pii_redacted_count: 0,
            pii_categories: super::pii::PiiSummary::default(),
            images_dropped: false,
            needs_structured_repair: needs_repair,
            repair_hint,
        };
    };
    // 검증기 실행 전에 자리표시자를 원문으로 복원해 셀 좌표·시트 이름·길이 상한 검사를 실제 값 기준으로 수행한다.
    vault.restore_json_entries(&mut obj);
    let reply = StrictJsonValue::get_str(&obj, "reply").unwrap_or("");
    let reasoning = StrictJsonValue::get_str(&obj, "reasoning")
        .filter(|s| !s.is_empty())
        .map(ToString::to_string)
        .unwrap_or(default_reasoning);

    let validated = if read_only {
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
        ttft_ms: None,
        truncated,
        pii_protected: false,
        pii_redacted_count: 0,
        pii_categories: super::pii::PiiSummary::default(),
        images_dropped: false,
        needs_structured_repair: false,
        repair_hint: None,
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

    #[test]
    fn repair_small_model_json_closes_curly_quoted_strings_and_preserves_inner_typographic_quotes()
    {
        let curly_json = "{\u{201C}reply\u{201D}: \u{201C}ok\u{201D},}";
        let repaired_curly = repair_small_model_json(curly_json);
        let parsed_curly: serde_json::Value =
            serde_json::from_str(&repaired_curly).expect("curly-quoted JSON must parse");
        assert_eq!(parsed_curly["reply"], "ok");

        let typographic_json = "{\"reply\": \"그는 \u{201C}안녕\u{201D}이라고 말했다\"}";
        let repaired_typo = repair_small_model_json(typographic_json);
        let parsed_typo: serde_json::Value =
            serde_json::from_str(&repaired_typo).expect("ASCII JSON with curly quotes must parse");
        assert_eq!(
            parsed_typo["reply"],
            "그는 \u{201C}안녕\u{201D}이라고 말했다"
        );
    }

    #[test]
    fn vision_image_label_is_redacted_under_optional_and_mandatory_pii_modes() {
        use std::sync::Mutex;

        // Minimal valid 1x1 PNG base64
        const TINY_PNG_B64: &str = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
        let payload = format!(
            r#"{{"action":"copilot_run","requestId":"img-pii-1","stream":false,"mode":"ask","module":"DOC","prompt":"이미지 확인","provider":{{"kind":"openai","baseUrl":"https://api.openai.com/v1","model":"gpt-4o","apiKey":"sk-test"}},"context":{{"doc":{{"paragraphs":["본문"]}}}},"images":[{{"mediaType":"image/png","label":"홍길동 900101-1234567 영수증.png","data":"{TINY_PNG_B64}"}}]}}"#
        );
        for mode in [PiiMode::Optional, PiiMode::Mandatory] {
            let captured_body: Mutex<String> = Mutex::new(String::new());
            let llm_cb = |req: &CopilotLlmRequest| -> Result<String, WireTransportError> {
                *captured_body.lock().unwrap() = req.body_json.clone();
                Ok(r#"{"choices":[{"message":{"content":"확인 완료"}}]}"#.to_string())
            };
            let guard = CopilotEnterpriseGuard {
                pii_mode: mode,
                ..CopilotEnterpriseGuard::default()
            };
            let raw = crate::ConsorsOfficeIpcRouter::dispatch_for_owner_with_shell_writers(
                "run_smart_assistant",
                &payload,
                "",
                crate::ShellWriters {
                    llm: Some(&llm_cb),
                    copilot_enterprise: Some(&guard),
                    ..crate::ShellWriters::default()
                },
            )
            .unwrap();
            let resp: serde_json::Value = serde_json::from_str(&raw).unwrap();
            assert!(
                resp["piiRedactedCount"].as_u64().unwrap_or(0) >= 1,
                "mode={mode:?} must count redacted image label PII: {resp}"
            );
            let sent = captured_body.into_inner().unwrap();
            assert!(
                !sent.contains("900101-1234567"),
                "mode={mode:?} must redact RRN inside image.label: {sent}"
            );
            assert!(
                sent.contains("[첨부 이미지:"),
                "mode={mode:?} must still send image label wrapper: {sent}"
            );
        }
    }
}
