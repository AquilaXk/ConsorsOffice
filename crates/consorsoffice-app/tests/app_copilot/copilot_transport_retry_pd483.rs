//! PD-483 배치 1: 구조화 전송 오류(`WireTransportError`), 단일 재시도 상태 머신,
//! 비스트리밍 단일 JSON `"error"` 검사, 스트림 종료/거부/절단 전파 통합 검증.

use consorsoffice_app::{
    ChunkSink, ChunkSinkAction, ConsorsOfficeIpcRouter, CopilotLlmRequest, CopilotStreamEvent,
    ShellWriters, WireTransportError,
};
use consorsoffice_formats::{ConsorsOfficeError, StrictJsonValue};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::Mutex;
use std::time::Duration;

fn parse_obj(raw: &str) -> Vec<(String, StrictJsonValue)> {
    StrictJsonValue::parse(raw)
        .expect("valid JSON")
        .as_object()
        .expect("root object")
        .to_vec()
}

#[test]
fn non_streaming_single_json_error_object_and_safety_refusal_fail_closed() {
    let err_cb = |_req: &CopilotLlmRequest| -> Result<String, WireTransportError> {
        Ok(r#"{"error":{"message":"Quota exceeded for Bearer sk-secret-1234567890","code":"insufficient_quota"}}"#.to_string())
    };
    let payload = r#"{"action":"copilot_run","mode":"ask","module":"DOC","prompt":"요약","provider":{"kind":"openai","baseUrl":"https://api.openai.com/v1","model":"gpt-4o","apiKey":"sk-test"}}"#;
    let err = ConsorsOfficeIpcRouter::dispatch_for_owner_with_shell_writers(
        "run_smart_assistant",
        payload,
        "",
        ShellWriters {
            llm: Some(&err_cb),
            ..ShellWriters::default()
        },
    )
    .unwrap_err();
    let msg = err.to_string();
    assert!(msg.contains("Quota exceeded"), "{msg}");
    assert!(!msg.contains("sk-secret-1234567890"), "{msg}");

    // Refusal in non-streaming OpenAI response must discard content and fail closed
    let refusal_cb = |_req: &CopilotLlmRequest| -> Result<String, WireTransportError> {
        Ok(r#"{"choices":[{"message":{"content":"부분 내용","refusal":"정책 위반"},"finish_reason":"content_filter"}]}"#.to_string())
    };
    let r_err = ConsorsOfficeIpcRouter::dispatch_for_owner_with_shell_writers(
        "run_smart_assistant",
        payload,
        "",
        ShellWriters {
            llm: Some(&refusal_cb),
            ..ShellWriters::default()
        },
    )
    .unwrap_err();
    assert!(r_err.to_string().contains("거부"), "{r_err}");
}

#[test]
fn retry_machine_retries_stream_at_seq_zero_only_and_fast_aborts_loopback_refused() {
    // 1. Stream fails with transient 503 before seq > 0 -> retries and succeeds with truncated=true
    let attempts = AtomicU32::new(0);
    let stream_cb = |_req: &CopilotLlmRequest,
                     sink: &mut ChunkSink<'_>|
     -> Result<String, WireTransportError> {
        let n = attempts.fetch_add(1, Ordering::SeqCst);
        if n == 0 {
            return Err(WireTransportError::HttpStatus {
                status: 503,
                detail: "temporary overload".to_string(),
                error_code: None,
                retry_after: Some(Duration::ZERO),
            });
        }
        let body = "data: {\"choices\":[{\"delta\":{\"content\":\"복구 완료\"}}]}\n\ndata: {\"choices\":[{\"delta\":{},\"finish_reason\":\"length\"}]}\n\ndata: [DONE]\n\n";
        assert_ne!(sink(body.as_bytes()), ChunkSinkAction::Stop);
        Ok(body.to_string())
    };
    let seen = Mutex::new(Vec::new());
    let events_cb = |ev: &CopilotStreamEvent<'_>| {
        seen.lock().unwrap().push(ev.text.to_string());
    };
    let req = r#"{"action":"copilot_run","requestId":"retry-seq0","stream":true,"mode":"ask","module":"DOC","prompt":"요약","provider":{"kind":"openai","baseUrl":"https://api.openai.com/v1","model":"gpt-4o","apiKey":"sk-test"}}"#;
    let raw = ConsorsOfficeIpcRouter::dispatch_for_owner_with_shell_writers(
        "run_smart_assistant",
        req,
        "",
        ShellWriters {
            llm_stream: Some(&stream_cb),
            copilot_events: Some(&events_cb),
            ..ShellWriters::default()
        },
    )
    .unwrap();
    assert_eq!(attempts.load(Ordering::SeqCst), 2);
    let obj = parse_obj(&raw);
    assert_eq!(StrictJsonValue::get_str(&obj, "reply"), Some("복구 완료"));
    assert_eq!(
        StrictJsonValue::get_field(&obj, "truncated").and_then(StrictJsonValue::as_bool),
        Some(true)
    );
    assert_eq!(seen.into_inner().unwrap().join(""), "복구 완료");

    // 2. Stream emits text (seq > 0) then interrupts -> MUST NOT retry
    let attempts2 = AtomicU32::new(0);
    let mid_fail_cb = |_req: &CopilotLlmRequest,
                       sink: &mut ChunkSink<'_>|
     -> Result<String, WireTransportError> {
        attempts2.fetch_add(1, Ordering::SeqCst);
        let partial = "data: {\"choices\":[{\"delta\":{\"content\":\"이미 출력\"}}]}\n\n";
        let _ = sink(partial.as_bytes());
        Ok(partial.to_string())
    };
    let events2 = |_ev: &CopilotStreamEvent<'_>| {};
    let req2 = r#"{"action":"copilot_run","requestId":"retry-seq1","stream":true,"mode":"ask","module":"DOC","prompt":"요약","provider":{"kind":"openai","baseUrl":"https://api.openai.com/v1","model":"gpt-4o","apiKey":"sk-test"}}"#;
    let err2 = ConsorsOfficeIpcRouter::dispatch_for_owner_with_shell_writers(
        "run_smart_assistant",
        req2,
        "",
        ShellWriters {
            llm_stream: Some(&mid_fail_cb),
            copilot_events: Some(&events2),
            ..ShellWriters::default()
        },
    )
    .unwrap_err();
    assert_eq!(
        attempts2.load(Ordering::SeqCst),
        1,
        "must not retry after seq > 0"
    );
    assert!(matches!(err2, ConsorsOfficeError::InvalidArgument(_)));

    // 3. Loopback ConnectionRefused fast-aborts on attempt 1
    let local_attempts = AtomicU32::new(0);
    let local_refused_cb = |_req: &CopilotLlmRequest| -> Result<String, WireTransportError> {
        local_attempts.fetch_add(1, Ordering::SeqCst);
        Err(WireTransportError::ConnectionRefused {
            message: "로컬 모델 서버에 연결할 수 없습니다.".to_string(),
        })
    };
    let local_req = r#"{"action":"copilot_run","mode":"ask","module":"DOC","prompt":"요약","provider":{"kind":"ollama","baseUrl":"http://127.0.0.1:11434/v1","model":"qwen3"}}"#;
    let local_err = ConsorsOfficeIpcRouter::dispatch_for_owner_with_shell_writers(
        "run_smart_assistant",
        local_req,
        "",
        ShellWriters {
            llm: Some(&local_refused_cb),
            ..ShellWriters::default()
        },
    )
    .unwrap_err();
    assert_eq!(local_attempts.load(Ordering::SeqCst), 1);
    assert!(local_err.to_string().contains("연결"), "{local_err}");

    // 4. NON_RETRYABLE_CODES on HTTP 429 fails on attempt 1 without retry
    let quota_attempts = AtomicU32::new(0);
    let quota_cb = |_req: &CopilotLlmRequest| -> Result<String, WireTransportError> {
        quota_attempts.fetch_add(1, Ordering::SeqCst);
        Err(WireTransportError::HttpStatus {
            status: 429,
            detail: "insufficient quota".to_string(),
            error_code: Some("insufficient_quota".to_string()),
            retry_after: Some(Duration::from_secs(30)),
        })
    };
    let remote_req = r#"{"action":"copilot_run","mode":"ask","module":"DOC","prompt":"요약","provider":{"kind":"openai","baseUrl":"https://api.openai.com/v1","model":"gpt-4o","apiKey":"sk-test"}}"#;
    let q_err = ConsorsOfficeIpcRouter::dispatch_for_owner_with_shell_writers(
        "run_smart_assistant",
        remote_req,
        "",
        ShellWriters {
            llm: Some(&quota_cb),
            ..ShellWriters::default()
        },
    )
    .unwrap_err();
    assert_eq!(quota_attempts.load(Ordering::SeqCst), 1);
    assert!(q_err.to_string().contains("HTTP 429"), "{q_err}");
}
