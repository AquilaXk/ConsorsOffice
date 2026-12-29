//! ConsorsOffice 내장 코파일럿 런타임(모듈별 문맥 압축, 공급자 어댑터, SSE 스트리밍, 연산 검증 및 PII 마스킹).

use consorsoffice_formats::{ConsorsOfficeError, StrictJsonValue};

pub mod attachment;
pub mod cache;
pub mod cancel;
pub mod compact;
pub mod compact_summary;
pub mod context;
pub mod delta;
pub mod llm_client;
pub mod op_reasons;
pub mod op_serialize;
pub mod op_types;
pub mod operations;
pub mod operations_ext;
pub mod pii;
pub mod prompt;
pub mod provider_models;
pub mod providers;
pub mod recipes;
pub mod redline;
pub mod schema;
pub mod sse;
pub mod ssrf;
pub mod stream;
pub mod stream_reply;
pub mod taint;
pub mod types;
pub mod usage;
pub mod window;
pub mod wire;
pub mod wire_error;
pub mod workspace_index;

pub use op_serialize::serialize_run_response;
pub use types::{
    ChunkSink, CopilotAuditEvent, CopilotAuditSink, CopilotEnterpriseGuard, CopilotEventSink,
    CopilotHost, CopilotLlmClient, CopilotLlmRequest, CopilotStreamClient, CopilotStreamEvent,
    CopilotStreamKind, CopilotStreamTelemetry, HttpMethod, NetworkMode, PiiMode,
};
pub use wire_error::{ChunkSinkAction, WireTransportError};

use providers::{chat_endpoint_target, models_endpoint_target};
use types::{parse_provider_config, parse_run_request};

pub(super) fn audit_outcome_for_error(err: &ConsorsOfficeError) -> (&'static str, &'static str) {
    match err {
        ConsorsOfficeError::SecurityViolation(_) => ("blocked", "security_violation"),
        ConsorsOfficeError::ResourceBudgetExceeded(_)
        | ConsorsOfficeError::PayloadTooLarge { .. } => ("blocked", "budget_exceeded"),
        ConsorsOfficeError::InvalidArgument(_) => ("error", "invalid_argument"),
        _ => ("error", "engine_error"),
    }
}

pub fn handle_copilot_ipc(
    payload: &str,
    llm: Option<&CopilotLlmClient<'_>>,
) -> Result<String, ConsorsOfficeError> {
    let entries = crate::ConsorsOfficeIpcRouter::parse_rpc_json_object(payload)?;
    let action = StrictJsonValue::get_str(&entries, "action").ok_or_else(|| {
        ConsorsOfficeError::InvalidArgument(
            "코파일럿 IPC 요청에 'action' 필드가 필요합니다.".to_string(),
        )
    })?;
    handle_copilot_ipc_entries(
        action,
        &entries,
        CopilotHost {
            llm,
            ..CopilotHost::default()
        },
    )
}

pub(crate) fn handle_copilot_ipc_entries(
    action: &str,
    entries: &[(String, StrictJsonValue)],
    host: CopilotHost<'_>,
) -> Result<String, ConsorsOfficeError> {
    match action {
        "copilot_test_provider" => handle_test_provider(entries, host),
        "copilot_list_models" => handle_list_models(entries, host),
        "copilot_run" => handle_run(entries, host),
        "copilot_compact_summary" => compact_summary::handle_compact_summary(entries, host),
        "copilot_suggest_next" => compact_summary::handle_suggest_next(entries, host),
        "copilot_cancel" => handle_cancel(entries),
        "copilot_scan_pii" => handle_scan_pii(entries),
        "copilot_extract_attachment" => attachment::handle_extract_attachment(entries),
        "copilot_tool_registry" => Ok(schema::shared_read_tool_registry_json()),
        "copilot_mcp_info" => Ok(crate::mcp::mcp_registry_info_json()),
        "copilot_workspace_index" => workspace_index::handle_workspace_index(entries),
        "copilot_workspace_search" => workspace_index::handle_workspace_search(entries),
        "copilot_recipes_list" => recipes::handle_recipes_list(entries),
        other => Err(ConsorsOfficeError::InvalidArgument(format!(
            "지원하지 않는 코파일럿 액션입니다: {other}"
        ))),
    }
}

/// Enforces `guard.allow_lan_local` as the single host-owned authority for LAN access while
/// still validating any incoming `provider.allowLanLocal` JSON field type fail-closed.
pub(super) fn effective_allow_lan_local(
    entries: &[(String, StrictJsonValue)],
    guard: &CopilotEnterpriseGuard,
) -> Result<bool, ConsorsOfficeError> {
    let _ = types::parse_provider_allow_lan_local(entries)?;
    Ok(guard.allow_lan_local && guard.network_mode != NetworkMode::LoopbackOnly)
}

fn handle_test_provider(
    entries: &[(String, StrictJsonValue)],
    host: CopilotHost<'_>,
) -> Result<String, ConsorsOfficeError> {
    let default_guard = CopilotEnterpriseGuard::default();
    let guard = host.enterprise.unwrap_or(&default_guard);
    let llm = host.llm;
    let provider = parse_provider_config(entries)?;
    let allow_lan_local = effective_allow_lan_local(entries, guard)?;
    let mut host_label = String::new();
    let mut zdr_applied = false;
    let result: Result<String, ConsorsOfficeError> = (|| {
        guard.validate_provider_lock(&provider, !provider.model.trim().is_empty())?;
        if provider.model.trim().is_empty() {
            let target = models_endpoint_target(&provider);
            let endpoint = ssrf::validate_provider_target_with_options(
                provider.kind.is_local_loopback(),
                &provider.base_url,
                target,
                guard.network_mode,
                allow_lan_local,
                guard.proxy_active,
            )?;
            host_label = endpoint.host.clone();
            guard.validate_host_allowed(&endpoint.host)?;
            zdr_applied =
                guard.validate_zdr_host_and_addrs(&endpoint.host, &endpoint.resolved_addrs)?;
            return llm_client::test_provider_models_endpoint(&provider, &endpoint, None, llm);
        }
        // 모델이 지정된 경우에도 엔드포인트 보안 검증 후 무료 GET /models를 우선 확인한다.
        let chat_target = chat_endpoint_target(&provider, false);
        let chat_endpoint = ssrf::validate_provider_target_with_options(
            provider.kind.is_local_loopback(),
            &provider.base_url,
            chat_target,
            guard.network_mode,
            allow_lan_local,
            guard.proxy_active,
        )?;
        host_label = chat_endpoint.host.clone();
        guard.validate_host_allowed(&chat_endpoint.host)?;
        zdr_applied = guard
            .validate_zdr_host_and_addrs(&chat_endpoint.host, &chat_endpoint.resolved_addrs)?;
        let models_target = models_endpoint_target(&provider);
        if let Ok(models_endpoint) = ssrf::validate_provider_target_with_options(
            provider.kind.is_local_loopback(),
            &provider.base_url,
            models_target,
            guard.network_mode,
            allow_lan_local,
            guard.proxy_active,
        ) {
            match llm_client::test_provider_models_endpoint(
                &provider,
                &models_endpoint,
                Some(&provider.model),
                llm,
            ) {
                Ok(json) => return Ok(json),
                Err(
                    err @ (ConsorsOfficeError::SecurityViolation(_)
                    | ConsorsOfficeError::ResourceBudgetExceeded(_)),
                ) => return Err(err),
                Err(err) if llm_client::should_fail_closed_on_test_error(&err) => return Err(err),
                Err(_) => {}
            }
        }
        llm_client::test_provider_endpoint_with_zdr(
            &provider,
            &chat_endpoint,
            llm,
            guard.require_zdr,
        )
    })();
    if let Some(sink) = host.audit_sink {
        let (outcome, error_kind) = match &result {
            Ok(_) => ("ok", None),
            Err(err) => {
                let (o, k) = audit_outcome_for_error(err);
                (o, Some(k))
            }
        };
        let audit_res = sink(&CopilotAuditEvent {
            event: "copilot_test_provider",
            module: None,
            provider: provider.kind.as_id(),
            model: provider.model.trim(),
            host: &host_label,
            network_mode: guard.network_mode,
            pii_mode: guard.pii_mode,
            pii_redacted_count: 0,
            zdr_applied,
            outcome,
            error_kind,
            in_tokens: None,
            out_tokens: None,
            cached_tokens: None,
            cache_write_tokens: None,
            ttft_ms: None,
            cost_nano_usd: None,
            taint_level: None,
        });
        if result.is_ok() {
            audit_res?;
        }
    }
    result
}

fn handle_list_models(
    entries: &[(String, StrictJsonValue)],
    host: CopilotHost<'_>,
) -> Result<String, ConsorsOfficeError> {
    let default_guard = CopilotEnterpriseGuard::default();
    let guard = host.enterprise.unwrap_or(&default_guard);
    let llm = host.llm;
    let provider = parse_provider_config(entries)?;
    let allow_lan_local = effective_allow_lan_local(entries, guard)?;
    let optional = StrictJsonValue::get_field(entries, "optional")
        .and_then(StrictJsonValue::as_bool)
        .unwrap_or(false);
    let mut host_label = String::new();
    let mut zdr_applied = false;
    let result: Result<String, ConsorsOfficeError> = (|| {
        guard.validate_provider_lock(&provider, false)?;
        if optional && llm.is_none() && !provider.kind.is_local_loopback() {
            return llm_client::discover_provider_models(&provider, None, llm);
        }
        let target = models_endpoint_target(&provider);
        let endpoint = match ssrf::validate_provider_target_with_options(
            provider.kind.is_local_loopback(),
            &provider.base_url,
            target,
            guard.network_mode,
            allow_lan_local,
            guard.proxy_active,
        ) {
            Ok(ep) => ep,
            Err(err @ ConsorsOfficeError::SecurityViolation(_)) => return Err(err),
            Err(_) if optional => {
                return llm_client::discover_provider_models(&provider, None, llm)
            }
            Err(e) => return Err(e),
        };
        host_label = endpoint.host.clone();
        guard.validate_host_allowed(&endpoint.host)?;
        zdr_applied =
            guard.validate_zdr_host_and_addrs(&endpoint.host, &endpoint.resolved_addrs)?;
        match llm_client::discover_provider_models(&provider, Some(&endpoint), llm) {
            Ok(res) => Ok(res),
            Err(err @ ConsorsOfficeError::SecurityViolation(_)) => Err(err),
            Err(_) if optional => llm_client::discover_provider_models(&provider, None, llm),
            Err(e) => Err(e),
        }
    })();
    if let Some(sink) = host.audit_sink {
        let (outcome, error_kind) = match &result {
            Ok(_) => ("ok", None),
            Err(err) => {
                let (o, k) = audit_outcome_for_error(err);
                (o, Some(k))
            }
        };
        let audit_res = sink(&CopilotAuditEvent {
            event: "copilot_list_models",
            module: None,
            provider: provider.kind.as_id(),
            model: provider.model.trim(),
            host: &host_label,
            network_mode: guard.network_mode,
            pii_mode: guard.pii_mode,
            pii_redacted_count: 0,
            zdr_applied,
            outcome,
            error_kind,
            in_tokens: None,
            out_tokens: None,
            cached_tokens: None,
            cache_write_tokens: None,
            ttft_ms: None,
            cost_nano_usd: None,
            taint_level: None,
        });
        if result.is_ok() {
            audit_res?;
        }
    }
    result
}

fn stream_plan<'a>(
    entries: &'a [(String, StrictJsonValue)],
    host: CopilotHost<'a>,
) -> Option<llm_client::StreamPlan<'a>> {
    let wanted = StrictJsonValue::get_field(entries, "stream").and_then(StrictJsonValue::as_bool);
    if wanted != Some(true) {
        return None;
    }
    let request_id = StrictJsonValue::get_str(entries, "requestId")?;
    Some(llm_client::StreamPlan {
        request_id,
        client: host.llm_stream?,
        events: host.events?,
    })
}

fn handle_run(
    entries: &[(String, StrictJsonValue)],
    host: CopilotHost<'_>,
) -> Result<String, ConsorsOfficeError> {
    let default_guard = CopilotEnterpriseGuard::default();
    let guard = host.enterprise.unwrap_or(&default_guard);
    let req = parse_run_request(entries)?;
    let allow_lan_local = effective_allow_lan_local(entries, guard)?;
    let mut host_label = String::new();
    let mut zdr_applied = false;
    let mut pii_detected_count = 0usize;
    let effective_taint = taint::SessionTaint::derive_effective(&req);
    let taint_label = effective_taint.audit_level_label();
    let outcome: Result<types::CopilotRunResponse, ConsorsOfficeError> = (|| {
        guard.validate_provider_lock(&req.provider, true)?;
        guard.validate_pii_override(req.allow_pii_once)?;
        let (cancel_handle, _registration) = match StrictJsonValue::get_str(entries, "requestId") {
            Some(id) => {
                let (handle, guard_reg) = cancel::register(id)?;
                (handle, Some(guard_reg))
            }
            None => (cancel::CancelHandle::default(), None),
        };
        let stream = stream_plan(entries, host);
        let target = chat_endpoint_target(&req.provider, stream.is_some());
        let endpoint = ssrf::validate_provider_target_with_options(
            req.provider.kind.is_local_loopback(),
            &req.provider.base_url,
            target,
            guard.network_mode,
            allow_lan_local,
            guard.proxy_active,
        )?;
        host_label = endpoint.host.clone();
        guard.validate_host_allowed(&endpoint.host)?;
        zdr_applied =
            guard.validate_zdr_host_and_addrs(&endpoint.host, &endpoint.resolved_addrs)?;
        let mut response = llm_client::run_remote_or_local_with_guard_tracked(
            &req,
            &endpoint,
            host.llm,
            stream,
            cancel_handle,
            guard,
            &mut pii_detected_count,
        )?;

        // Fail-closed read-only invariant across all providers.
        if req.is_read_only() {
            response.operations.clear();
            response.dropped_operations = 0;
            response.updated_in_place = false;
        } else {
            response.updated_in_place = !response.operations.is_empty();
        }
        Ok(response)
    })();

    if let Some(sink) = host.audit_sink {
        match &outcome {
            Ok(resp) => sink(&CopilotAuditEvent {
                event: "copilot_run",
                module: Some(req.module.as_str()),
                provider: req.provider.kind.as_id(),
                model: req.provider.model.trim(),
                host: &host_label,
                network_mode: guard.network_mode,
                pii_mode: guard.pii_mode,
                pii_redacted_count: resp.pii_redacted_count,
                zdr_applied,
                outcome: "ok",
                error_kind: None,
                in_tokens: resp.usage.map(|u| u.input_tokens),
                out_tokens: resp.usage.map(|u| u.output_tokens),
                cached_tokens: resp.usage.map(|u| u.cached_tokens),
                cache_write_tokens: resp.usage.map(|u| u.cache_write_tokens),
                ttft_ms: resp.ttft_ms,
                cost_nano_usd: resp.usage.and_then(|u| u.cost_nano_usd),
                taint_level: Some(taint_label),
            })?,
            Err(err) => {
                let (out, base_kind) = audit_outcome_for_error(err);
                let kind = if matches!(err, ConsorsOfficeError::SecurityViolation(_))
                    && effective_taint.is_confidential()
                    && effective_taint.is_untrusted()
                {
                    "taint_sink_blocked"
                } else {
                    base_kind
                };
                let _ = sink(&CopilotAuditEvent {
                    event: "copilot_run",
                    module: Some(req.module.as_str()),
                    provider: req.provider.kind.as_id(),
                    model: req.provider.model.trim(),
                    host: &host_label,
                    network_mode: guard.network_mode,
                    pii_mode: guard.pii_mode,
                    pii_redacted_count: pii_detected_count,
                    zdr_applied,
                    outcome: out,
                    error_kind: Some(kind),
                    in_tokens: None,
                    out_tokens: None,
                    cached_tokens: None,
                    cache_write_tokens: None,
                    ttft_ms: None,
                    cost_nano_usd: None,
                    taint_level: Some(taint_label),
                });
            }
        }
    }

    outcome.map(|resp| serialize_run_response(&resp))
}

fn handle_cancel(entries: &[(String, StrictJsonValue)]) -> Result<String, ConsorsOfficeError> {
    let id = StrictJsonValue::get_str(entries, "requestId").ok_or_else(|| {
        ConsorsOfficeError::InvalidArgument(
            "copilot_cancel에는 'requestId'가 필요합니다.".to_string(),
        )
    })?;
    let found = cancel::cancel_request(id)?;
    Ok(format!("{{\"status\":\"ok\",\"cancelled\":{found}}}"))
}

fn handle_scan_pii(entries: &[(String, StrictJsonValue)]) -> Result<String, ConsorsOfficeError> {
    const MAX_SCAN_TEXTS: usize = 64;
    let mut total_bytes = 0usize;
    let mut combined = pii::PiiSummary::default();
    let mut had_input = false;

    if let Some(val) =
        StrictJsonValue::get_field(entries, "text").filter(|v| !matches!(v, StrictJsonValue::Null))
    {
        let s = val.as_str().ok_or_else(|| {
            ConsorsOfficeError::InvalidArgument(
                "copilot_scan_pii의 'text' 필드는 문자열이어야 합니다.".to_string(),
            )
        })?;
        total_bytes = total_bytes.saturating_add(s.len());
        if total_bytes > pii::MAX_PII_SUMMARY_INPUT_BYTES {
            return Err(ConsorsOfficeError::PayloadTooLarge {
                actual: total_bytes,
                max: pii::MAX_PII_SUMMARY_INPUT_BYTES,
            });
        }
        combined.merge(pii::scan_pii_summary(s));
        had_input = true;
    }

    if let Some(val) =
        StrictJsonValue::get_field(entries, "texts").filter(|v| !matches!(v, StrictJsonValue::Null))
    {
        let arr = val.as_array().ok_or_else(|| {
            ConsorsOfficeError::InvalidArgument(
                "copilot_scan_pii의 'texts' 필드는 문자열 배열이어야 합니다.".to_string(),
            )
        })?;
        if arr.len() > MAX_SCAN_TEXTS {
            return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                "copilot_scan_pii의 'texts' 항목 수({})가 상한({MAX_SCAN_TEXTS}개)을 초과했습니다.",
                arr.len()
            )));
        }
        for item in arr {
            let s = item.as_str().ok_or_else(|| {
                ConsorsOfficeError::InvalidArgument(
                    "copilot_scan_pii의 'texts' 항목은 문자열이어야 합니다.".to_string(),
                )
            })?;
            total_bytes = total_bytes.saturating_add(s.len());
            if total_bytes > pii::MAX_PII_SUMMARY_INPUT_BYTES {
                return Err(ConsorsOfficeError::PayloadTooLarge {
                    actual: total_bytes,
                    max: pii::MAX_PII_SUMMARY_INPUT_BYTES,
                });
            }
            combined.merge(pii::scan_pii_summary(s));
        }
        had_input = true;
    }

    if !had_input {
        return Err(ConsorsOfficeError::InvalidArgument(
            "copilot_scan_pii에는 'text' 또는 'texts' 필드가 필요합니다.".to_string(),
        ));
    }

    let mut out = String::with_capacity(144);
    out.push_str("{\"status\":\"ok\",\"summary\":");
    combined.write_json_object(&mut out);
    out.push('}');
    Ok(out)
}
