//! PD-483 배치 2: Claude 5 추론 판별, Anthropic adaptive thinking + eager_input_streaming,
//! OpenRouter reasoning/session_id/costNanoUsd, Mistral·Groq 추론 파라미터, Tier 5 4번째 캐시 브레이크포인트,
//! 네이티브 도구 편집 프롬프트 중복 정리, `copilot_compact_summary` PII 경유 요약 경로 검증.

use consorsoffice_app::copilot::providers::infer_reasoning_support;
use consorsoffice_app::{
    ChunkSink, ChunkSinkAction, ConsorsOfficeIpcRouter, CopilotLlmRequest, CopilotStreamEvent,
    ShellWriters, WireTransportError,
};
use consorsoffice_formats::{ConsorsOfficeError, StrictJsonValue};
use std::sync::Mutex;

fn parse_obj(raw: &str) -> Vec<(String, StrictJsonValue)> {
    StrictJsonValue::parse(raw)
        .expect("valid JSON")
        .as_object()
        .expect("root object")
        .to_vec()
}

#[test]
fn claude5_and_modern_reasoning_models_and_strict_json_scaled_u64() {
    for id in [
        "claude-opus-5",
        "claude-opus-5-5",
        "claude-sonnet-5",
        "claude-haiku-5-5",
        "claude-fable-5-2",
        "claude-mythos",
        "mistral-large-4",
        "mistral-medium-26",
        "gpt-oss-120b",
        "deepseek-v4-pro",
        "kimi-k3",
        "glm-5",
        "minimax-m3",
    ] {
        assert!(infer_reasoning_support(id), "expected reasoning: {id}");
    }
    assert!(!infer_reasoning_support("gpt-4o"));
    assert!(!infer_reasoning_support("gemini-2.5-flash-lite"));

    assert_eq!(
        StrictJsonValue::parse("0.0012345678")
            .unwrap()
            .as_scaled_u64(9),
        Some(1_234_568)
    );
    assert_eq!(
        StrictJsonValue::parse("1.5e-5").unwrap().as_scaled_u64(9),
        Some(15_000)
    );
    assert_eq!(
        StrictJsonValue::parse("-0.01").unwrap().as_scaled_u64(9),
        None
    );
    assert_eq!(
        StrictJsonValue::parse("1e100").unwrap().as_scaled_u64(9),
        None
    );
}

#[test]
fn official_anthropic_adaptive_thinking_eager_streaming_and_fourth_tier5_breakpoint() {
    let seen = Mutex::new(Vec::<CopilotLlmRequest>::new());
    let stream_cb = |req: &CopilotLlmRequest,
                     sink: &mut ChunkSink<'_>|
     -> Result<String, WireTransportError> {
        seen.lock().unwrap().push(req.clone());
        let body = "event: content_block_delta\ndata: {\"type\":\"content_block_delta\",\"delta\":{\"type\":\"text_delta\",\"text\":\"{\\\"reply\\\":\\\"완료\\\",\\\"operations\\\":[]}\"}}\n\nevent: message_stop\ndata: {\"type\":\"message_stop\"}\n\n";
        assert_ne!(sink(body.as_bytes()), ChunkSinkAction::Stop);
        Ok(body.to_string())
    };
    let events = |_ev: &CopilotStreamEvent<'_>| {};

    let payload = r#"{
        "action":"copilot_run","requestId":"ant-adapt-1","stream":true,"mode":"edit","module":"DOC",
        "prompt":"전체 문서를 다듬어 주세요.",
        "history":[{"role":"user","text":"이전 질문"},{"role":"assistant","text":"이전 답변"}],
        "loopSteps":[{"role":"assistant","text":"[조회 호출] read_doc_blocks"},{"role":"user","text":"[도구 실행 결과] 추가 문단"}],
        "context":{"doc":{"paragraphs":["첫 문단"]}},
        "provider":{"kind":"anthropic","baseUrl":"https://api.anthropic.com/v1","model":"claude-opus-5","apiKey":"sk-ant-1","reasoningEffort":"high"}
    }"#;
    let res = ConsorsOfficeIpcRouter::dispatch_for_owner_with_shell_writers(
        "run_smart_assistant",
        payload,
        "",
        ShellWriters {
            llm_stream: Some(&stream_cb),
            copilot_events: Some(&events),
            ..ShellWriters::default()
        },
    )
    .unwrap();
    assert!(res.contains("완료"), "{res}");

    let reqs = seen.into_inner().unwrap();
    let req = &reqs[0];
    assert!(req
        .headers
        .contains(&("anthropic-version".to_string(), "2023-06-01".to_string())));
    let body = parse_obj(&req.body_json);
    let thinking = StrictJsonValue::get_field(&body, "thinking")
        .and_then(StrictJsonValue::as_object)
        .expect("thinking");
    assert_eq!(StrictJsonValue::get_str(thinking, "type"), Some("adaptive"));
    assert_eq!(
        StrictJsonValue::get_str(thinking, "display"),
        Some("summarized")
    );
    let out_cfg = StrictJsonValue::get_field(&body, "output_config")
        .and_then(StrictJsonValue::as_object)
        .expect("output_config");
    assert_eq!(StrictJsonValue::get_str(out_cfg, "effort"), Some("high"));
    // max_tokens = base_cap (8192) + high.budget_tokens() (8192) = 16384
    assert_eq!(
        StrictJsonValue::get_field(&body, "max_tokens").and_then(StrictJsonValue::as_u64),
        Some(16384)
    );
    assert!(
        req.body_json.contains(r#""eager_input_streaming":true"#),
        "official Anthropic streaming must enable eager_input_streaming: {}",
        req.body_json
    );
    // 4 breakpoints: tools + Tier 2 + Tier 3 + Tier 5 loopSteps
    let bp_count = req
        .body_json
        .matches(r#""cache_control":{"type":"ephemeral"}"#)
        .count();
    assert_eq!(bp_count, 4, "expected 4 breakpoints including Tier 5");
    // Native edit prompt deduplicates raw schema signatures while preserving domain constraints
    assert!(req.body_json.contains("strong/em/u/s/a"));
    assert!(!req.body_json.contains("doc.append(blocks:["));
}

#[test]
fn openrouter_reasoning_session_id_cost_nano_usd_and_mistral_groq_reasoning() {
    let seen = Mutex::new(Vec::<CopilotLlmRequest>::new());
    let cb = |req: &CopilotLlmRequest| -> Result<String, WireTransportError> {
        seen.lock().unwrap().push(req.clone());
        Ok(r#"{"choices":[{"message":{"content":"{\"reply\":\"ok\",\"operations\":[]}"}}],"usage":{"prompt_tokens":100,"completion_tokens":20,"cost":0.0025}}"#.to_string())
    };
    let or_req = r#"{
        "action":"copilot_run","mode":"ask","module":"DOC","prompt":"깊게 분석해 주세요.",
        "promptCacheKey":"sess-or-1",
        "context":{"doc":{"paragraphs":["본문"]}},
        "provider":{"kind":"openrouter","baseUrl":"https://openrouter.ai/api/v1","model":"anthropic/claude-opus-5","apiKey":"sk-or-1","reasoningEffort":"medium"}
    }"#;
    let raw = ConsorsOfficeIpcRouter::dispatch_for_owner_with_shell_writers(
        "run_smart_assistant",
        or_req,
        "",
        ShellWriters {
            llm: Some(&cb),
            ..ShellWriters::default()
        },
    )
    .unwrap();
    let out = parse_obj(&raw);
    let usage = StrictJsonValue::get_field(&out, "usage")
        .and_then(StrictJsonValue::as_object)
        .unwrap();
    assert_eq!(
        StrictJsonValue::get_field(usage, "costNanoUsd").and_then(StrictJsonValue::as_u64),
        Some(2_500_000)
    );

    let reqs = seen.lock().unwrap();
    let or_body = &reqs[0].body_json;
    assert!(
        or_body.contains(r#""reasoning":{"effort":"medium"}"#),
        "{or_body}"
    );
    assert!(!or_body.contains(r#""reasoning_effort""#), "{or_body}");
    assert!(or_body.contains(r#""session_id":""#), "{or_body}");
    drop(reqs);

    // Mistral & Groq reasoning_effort
    for (kind, url, model) in [
        ("mistral", "https://api.mistral.ai/v1", "mistral-large-4"),
        ("groq", "https://api.groq.com/openai/v1", "gpt-oss-120b"),
    ] {
        let req = format!(
            r#"{{"action":"copilot_run","mode":"ask","module":"DOC","prompt":"분석","context":{{"doc":{{"paragraphs":["가"]}}}},"provider":{{"kind":"{kind}","baseUrl":"{url}","model":"{model}","apiKey":"sk-1","reasoningEffort":"low"}}}}"#
        );
        ConsorsOfficeIpcRouter::dispatch_for_owner_with_shell_writers(
            "run_smart_assistant",
            &req,
            "",
            ShellWriters {
                llm: Some(&cb),
                ..ShellWriters::default()
            },
        )
        .unwrap();
        let last = seen.lock().unwrap().last().unwrap().body_json.clone();
        assert!(
            last.contains(r#""reasoning_effort":"low""#),
            "{kind}: {last}"
        );
    }
}

#[test]
fn compact_summary_action_redacts_pii_omits_tools_and_enforces_bounds() {
    let seen = Mutex::new(Vec::<CopilotLlmRequest>::new());
    let cb = |req: &CopilotLlmRequest| -> Result<String, WireTransportError> {
        seen.lock().unwrap().push(req.clone());
        // Echo back redacted placeholder so we can verify restoration
        let has_placeholder = req.body_json.contains("[PII_EMAIL_1]");
        assert!(
            has_placeholder,
            "PII must be redacted outbound: {}",
            req.body_json
        );
        assert!(!req.body_json.contains("alice@example.com"));
        assert!(!req.body_json.contains(r#""tools""#));
        assert!(req.body_json.contains("## Goal"));
        Ok(r###"{"choices":[{"message":{"content":"## Goal\n- [PII_EMAIL_1] 요청 처리"}}],"usage":{"prompt_tokens":50,"completion_tokens":20}}"###.to_string())
    };
    let req = r#"{
        "action":"copilot_compact_summary",
        "history":[
            {"role":"user","text":"담당자 alice@example.com 에게 보낼 보고서를 다듬어 주세요."},
            {"role":"assistant","text":"초안을 작성했습니다."}
        ],
        "provider":{"kind":"openai","baseUrl":"https://api.openai.com/v1","model":"gpt-4o","apiKey":"sk-1"}
    }"#;
    let raw = ConsorsOfficeIpcRouter::dispatch_for_owner_with_shell_writers(
        "run_smart_assistant",
        req,
        "",
        ShellWriters {
            llm: Some(&cb),
            ..ShellWriters::default()
        },
    )
    .unwrap();
    let obj = parse_obj(&raw);
    let summary = StrictJsonValue::get_str(&obj, "summary").unwrap();
    assert!(
        summary.contains("alice@example.com"),
        "PII restored: {summary}"
    );
    assert!(!summary.contains("[[EMAIL_1]]"), "{summary}");

    // Exceeding 64 history items fails closed
    let too_many: Vec<String> = (0..65)
        .map(|i| format!(r#"{{"role":"user","text":"item {i}"}}"#))
        .collect();
    let over_req = format!(
        r#"{{"action":"copilot_compact_summary","history":[{}],"provider":{{"kind":"openai","baseUrl":"https://api.openai.com/v1","model":"gpt-4o","apiKey":"sk-1"}}}}"#,
        too_many.join(",")
    );
    let err = ConsorsOfficeIpcRouter::dispatch_for_owner_with_shell_writers(
        "run_smart_assistant",
        &over_req,
        "",
        ShellWriters {
            llm: Some(&cb),
            ..ShellWriters::default()
        },
    )
    .unwrap_err();
    assert!(
        matches!(err, ConsorsOfficeError::ResourceBudgetExceeded(_)),
        "{err:?}"
    );
}

#[test]
fn suggest_next_action_redacts_pii_strips_quotes_and_enforces_bounds() {
    let cb = |req: &CopilotLlmRequest| -> Result<String, WireTransportError> {
        assert!(req.body_json.contains("[PII_EMAIL_1]"), "{}", req.body_json);
        assert!(!req.body_json.contains("bob@example.com"));
        assert!(!req.body_json.contains(r#""tools""#));
        Ok(r#"{"choices":[{"message":{"content":"\"[PII_EMAIL_1] 일정도 정리할까요?\"\n둘째 줄 무시"}}]}"#.to_string())
    };
    let req = r#"{
        "action":"copilot_suggest_next",
        "history":[
            {"role":"user","text":"bob@example.com 보고서 검토해 주세요"},
            {"role":"assistant","text":"검토 완료했습니다."}
        ],
        "provider":{"kind":"openai","baseUrl":"https://api.openai.com/v1","model":"gpt-4o","apiKey":"sk-1"}
    }"#;
    let raw = ConsorsOfficeIpcRouter::dispatch_for_owner_with_shell_writers(
        "run_smart_assistant",
        req,
        "",
        ShellWriters {
            llm: Some(&cb),
            ..ShellWriters::default()
        },
    )
    .unwrap();
    let obj = parse_obj(&raw);
    assert_eq!(
        StrictJsonValue::get_str(&obj, "suggestion"),
        Some("bob@example.com 일정도 정리할까요?")
    );

    // Exceeding 6 history items fails closed
    let too_many: Vec<String> = (0..7)
        .map(|i| format!(r#"{{"role":"user","text":"q {i}"}}"#))
        .collect();
    let over_req = format!(
        r#"{{"action":"copilot_suggest_next","history":[{}],"provider":{{"kind":"openai","baseUrl":"https://api.openai.com/v1","model":"gpt-4o","apiKey":"sk-1"}}}}"#,
        too_many.join(",")
    );
    let err = ConsorsOfficeIpcRouter::dispatch_for_owner_with_shell_writers(
        "run_smart_assistant",
        &over_req,
        "",
        ShellWriters {
            llm: Some(&cb),
            ..ShellWriters::default()
        },
    )
    .unwrap_err();
    assert!(matches!(err, ConsorsOfficeError::ResourceBudgetExceeded(_)));
}

#[test]
fn suggest_next_never_retries_transient_503_and_gemini_non_stream_edge_cases_are_safe() {
    use std::sync::atomic::{AtomicU32, Ordering};
    let attempts = AtomicU32::new(0);
    let fail_cb = |_req: &CopilotLlmRequest| -> Result<String, WireTransportError> {
        attempts.fetch_add(1, Ordering::SeqCst);
        Err(WireTransportError::HttpStatus {
            status: 503,
            detail: "overloaded".to_string(),
            error_code: None,
            retry_after: Some(std::time::Duration::ZERO),
        })
    };
    let req = r#"{
        "action":"copilot_suggest_next",
        "history":[{"role":"user","text":"요약"},{"role":"assistant","text":"완료"}],
        "provider":{"kind":"openai","baseUrl":"https://api.openai.com/v1","model":"gpt-4o","apiKey":"sk-1"}
    }"#;
    let err = ConsorsOfficeIpcRouter::dispatch_for_owner_with_shell_writers(
        "run_smart_assistant",
        req,
        "",
        ShellWriters {
            llm: Some(&fail_cb),
            ..ShellWriters::default()
        },
    )
    .unwrap_err();
    assert!(err.to_string().contains("HTTP 503"), "{err}");
    assert_eq!(
        attempts.load(Ordering::SeqCst),
        1,
        "copilot_suggest_next must never retry transient failures"
    );

    // Non-streaming Gemini MALFORMED_FUNCTION_CALL must fail closed with explicit error,
    // and non-ASCII Google model name must never panic during serialization.
    let parsed_non_ascii = parse_obj(
        r#"{"action":"copilot_run","mode":"ask","module":"DOC","prompt":"hi","provider":{"kind":"google","baseUrl":"https://generativelanguage.googleapis.com/v1beta","model":"로컬모델","apiKey":"AIza-test"}}"#,
    );
    let non_ascii_req = consorsoffice_app::copilot::types::parse_run_request(&parsed_non_ascii)
        .expect("parse_run_request");
    assert!(
        consorsoffice_app::copilot::providers::build_provider_chat_body(
            &non_ascii_req,
            "sys",
            "hi",
            false,
        )
        .is_ok()
    );

    let malformed_cb = |_req: &CopilotLlmRequest| -> Result<String, WireTransportError> {
        Ok(r#"{"candidates":[{"content":{"parts":[{"text":"부분"}]},"finishReason":"MALFORMED_FUNCTION_CALL"}]}"#.to_string())
    };
    let gem_req = r#"{
        "action":"copilot_run","mode":"ask","module":"DOC","prompt":"요약",
        "provider":{"kind":"google","baseUrl":"https://generativelanguage.googleapis.com/v1beta","model":"gemini-2.5-flash","apiKey":"AIza-test"}
    }"#;
    let gem_err = ConsorsOfficeIpcRouter::dispatch_for_owner_with_shell_writers(
        "run_smart_assistant",
        gem_req,
        "",
        ShellWriters {
            llm: Some(&malformed_cb),
            ..ShellWriters::default()
        },
    )
    .unwrap_err();
    assert!(
        gem_err.to_string().contains("MALFORMED_FUNCTION_CALL"),
        "{gem_err}"
    );
}
