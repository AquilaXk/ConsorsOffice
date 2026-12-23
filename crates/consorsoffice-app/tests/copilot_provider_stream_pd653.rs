//! PD-653: PD-268이 남긴 확인 항목(OpenAI 호환·Anthropic·Gemini 스트림 호출)을 목 전송 경계에서 고정한다.
//! 실제 외부 API 호출은 하지 않고, 셸이 넘기는 `CopilotLlmRequest`의 주소·헤더·본문과 조각 통로 계약을 검사한다.

use consorsoffice_app::copilot::HttpMethod;
use consorsoffice_app::{
    ChunkSink, ChunkSinkAction, ConsorsOfficeIpcRouter, CopilotLlmRequest, CopilotStreamEvent,
    ShellWriters, WireTransportError,
};
use consorsoffice_formats::{ConsorsOfficeError, StrictJsonValue};
use std::sync::Mutex;

fn obj(raw: &str) -> Vec<(String, StrictJsonValue)> {
    StrictJsonValue::parse(raw)
        .expect("valid JSON")
        .as_object()
        .expect("root object")
        .to_vec()
}

fn payload(id: &str, provider_json: &str) -> String {
    format!(
        r#"{{"action":"copilot_run","mode":"edit","module":"DOC","prompt":"문단을 정리해 주세요","requestId":"{id}","stream":true,"provider":{provider_json}}}"#
    )
}

type SeenEvents = Mutex<Vec<(String, u32, String)>>;

fn run_mock_stream(
    payload: &str,
    pieces: &[String],
    reqs: &Mutex<Vec<CopilotLlmRequest>>,
    seen: &SeenEvents,
) -> Result<String, ConsorsOfficeError> {
    let stream =
        |req: &CopilotLlmRequest, sink: &mut ChunkSink<'_>| -> Result<String, WireTransportError> {
            reqs.lock().unwrap().push(req.clone());
            let mut whole = String::new();
            for piece in pieces {
                whole.push_str(piece);
                if sink(piece.as_bytes()) == ChunkSinkAction::Stop {
                    return Err(WireTransportError::StreamStopped);
                }
            }
            Ok(whole)
        };
    let events = |event: &CopilotStreamEvent<'_>| {
        seen.lock().unwrap().push((
            event.request_id.to_string(),
            event.seq,
            event.text.to_string(),
        ));
    };
    let writers = ShellWriters {
        llm_stream: Some(&stream),
        copilot_events: Some(&events as _),
        ..ShellWriters::default()
    };
    ConsorsOfficeIpcRouter::dispatch_for_owner_with_shell_writers(
        "run_smart_assistant",
        payload,
        "",
        writers,
    )
}

fn assert_events_join(seen: &SeenEvents, request_id: &str, expected: &str) {
    let seen = seen.lock().unwrap();
    assert!(!seen.is_empty(), "streamed text reached the event sink");
    for (index, (id, seq, _)) in seen.iter().enumerate() {
        assert_eq!(id, request_id);
        assert_eq!(*seq as usize, index, "sequence numbers count up without a gap");
    }
    let joined: String = seen.iter().map(|(_, _, text)| text.as_str()).collect();
    assert_eq!(joined, expected);
}

fn usage_field<'a>(response: &'a [(String, StrictJsonValue)], key: &str) -> Option<u64> {
    StrictJsonValue::get_field(response, "usage")
        .and_then(StrictJsonValue::as_object)
        .and_then(|usage| StrictJsonValue::get_field(usage, key))
        .and_then(StrictJsonValue::as_u64)
}

#[test]
fn openai_compatible_stream_wire_payload_and_sse_usage_contract() {
    let (reqs, seen) = (Mutex::new(Vec::new()), Mutex::new(Vec::new()));
    let pieces = vec![
        "data: {\"choices\":[{\"delta\":{\"reasoning_content\":\"먼저 생각\"}}]}\n\n".to_string(),
        "data: {\"choices\":[{\"delta\":{\"content\":\"{\\\"reply\\\":\\\"오픈에이\"}}]}\n\n"
            .to_string(),
        "data: {\"choices\":[{\"delta\":{\"content\":\"아이 답\\\",\\\"operations\\\":[]}\"},\"finish_reason\":\"stop\"}]}\n\n"
            .to_string(),
        "data: {\"choices\":[],\"usage\":{\"prompt_tokens\":12,\"completion_tokens\":3,\"prompt_tokens_details\":{\"cached_tokens\":4}}}\n\n"
            .to_string(),
        "data: [DONE]\n\n".to_string(),
    ];
    let provider = r#"{"kind":"openai","baseUrl":"https://93.184.216.34/v1","model":"gpt-5","apiKey":"sk-test"}"#;
    let raw = run_mock_stream(
        &payload("cp-p-openai", provider),
        &pieces,
        &reqs,
        &seen,
    )
    .unwrap();

    let reqs = reqs.into_inner().unwrap();
    assert_eq!(reqs.len(), 1);
    let req = &reqs[0];
    assert_eq!(req.method, HttpMethod::Post);
    assert_eq!(req.url, "https://93.184.216.34/v1/chat/completions");
    assert_eq!(req.host, "93.184.216.34");
    assert_eq!(req.port, 443);
    assert_eq!(req.path, "/v1/chat/completions");
    assert!(req.is_https);
    assert!(req.stream);
    assert_eq!(req.accept_header(), "text/event-stream");
    assert_eq!(
        req.headers,
        vec![("Authorization".to_string(), "Bearer sk-test".to_string())]
    );
    let body = obj(&req.body_json);
    assert_eq!(StrictJsonValue::get_str(&body, "model"), Some("gpt-5"));
    assert_eq!(
        StrictJsonValue::get_field(&body, "stream").and_then(StrictJsonValue::as_bool),
        Some(true)
    );
    assert!(
        StrictJsonValue::get_field(&body, "stream_options").is_none(),
        "a custom host must not receive the official-only stream_options field"
    );
    assert!(
        StrictJsonValue::get_field(&body, "messages")
            .and_then(StrictJsonValue::as_array)
            .is_some_and(|messages| !messages.is_empty()),
        "messages are present"
    );

    let res = obj(&raw);
    assert_eq!(
        StrictJsonValue::get_str(&res, "reply"),
        Some("오픈에이아이 답")
    );
    assert_eq!(
        StrictJsonValue::get_str(&res, "reasoning"),
        Some("먼저 생각")
    );
    assert_eq!(usage_field(&res, "inputTokens"), Some(12));
    assert_eq!(usage_field(&res, "outputTokens"), Some(3));
    assert_eq!(usage_field(&res, "cachedTokens"), Some(4));
    assert_events_join(&seen, "cp-p-openai", "오픈에이아이 답");
}

#[test]
fn anthropic_stream_wire_payload_and_event_contract() {
    let (reqs, seen) = (Mutex::new(Vec::new()), Mutex::new(Vec::new()));
    let text_event = |text: &str| {
        let json = StrictJsonValue::Str(text.to_string()).to_json_string();
        format!(
            "event: content_block_delta\ndata: {{\"type\":\"content_block_delta\",\"index\":0,\"delta\":{{\"type\":\"text_delta\",\"text\":{json}}}}}\n\n"
        )
    };
    let pieces = vec![
        "event: message_start\ndata: {\"type\":\"message_start\",\"message\":{\"usage\":{\"input_tokens\":20,\"cache_read_input_tokens\":5,\"output_tokens\":1}}}\n\n".to_string(),
        "event: content_block_delta\ndata: {\"type\":\"content_block_delta\",\"index\":0,\"delta\":{\"type\":\"thinking_delta\",\"thinking\":\"대조한다\"}}\n\n".to_string(),
        text_event(r#"{"reply":"클로"#),
        text_event(r#"드 답"}"#),
        "event: message_delta\ndata: {\"type\":\"message_delta\",\"delta\":{\"stop_reason\":\"end_turn\"},\"usage\":{\"output_tokens\":7}}\n\n".to_string(),
        "event: message_stop\ndata: {\"type\":\"message_stop\"}\n\n".to_string(),
    ];
    let provider = r#"{"kind":"anthropic","baseUrl":"https://93.184.216.34","model":"claude-x","apiKey":"anthropic-test-key"}"#;
    let raw = run_mock_stream(
        &payload("cp-p-anthropic", provider),
        &pieces,
        &reqs,
        &seen,
    )
    .unwrap();

    let reqs = reqs.into_inner().unwrap();
    assert_eq!(reqs.len(), 1);
    let req = &reqs[0];
    assert_eq!(req.method, HttpMethod::Post);
    assert_eq!(req.url, "https://93.184.216.34/v1/messages");
    assert_eq!(req.host, "93.184.216.34");
    assert_eq!(req.port, 443);
    assert_eq!(req.path, "/v1/messages");
    assert!(req.is_https);
    assert!(req.stream);
    assert_eq!(req.accept_header(), "text/event-stream");
    assert_eq!(
        req.headers,
        vec![
            (
                "x-api-key".to_string(),
                "anthropic-test-key".to_string()
            ),
            (
                "anthropic-version".to_string(),
                "2023-06-01".to_string()
            ),
        ]
    );
    let body = obj(&req.body_json);
    assert_eq!(StrictJsonValue::get_str(&body, "model"), Some("claude-x"));
    assert_eq!(
        StrictJsonValue::get_field(&body, "stream").and_then(StrictJsonValue::as_bool),
        Some(true)
    );
    assert!(
        StrictJsonValue::get_field(&body, "messages")
            .and_then(StrictJsonValue::as_array)
            .is_some_and(|messages| !messages.is_empty()),
        "messages are present"
    );

    let res = obj(&raw);
    assert_eq!(StrictJsonValue::get_str(&res, "reply"), Some("클로드 답"));
    assert_eq!(
        StrictJsonValue::get_str(&res, "reasoning"),
        Some("대조한다")
    );
    assert_eq!(usage_field(&res, "inputTokens"), Some(25));
    assert_eq!(usage_field(&res, "outputTokens"), Some(7));
    assert_eq!(usage_field(&res, "cachedTokens"), Some(5));
    assert_events_join(&seen, "cp-p-anthropic", "클로드 답");
}

#[test]
fn gemini_stream_wire_payload_and_json_array_contract() {
    let (reqs, seen) = (Mutex::new(Vec::new()), Mutex::new(Vec::new()));
    let pieces = vec![
        r#"[{"candidates":[{"content":{"parts":[{"thought":true,"text":"고민"},{"text":"{\"reply\":\"제미"}]}}]}"#.to_string(),
        r#",{"candidates":[{"content":{"parts":[{"text":"니 답\"}"}]},"finishReason":"STOP"}],"usageMetadata":{"promptTokenCount":11,"candidatesTokenCount":4,"thoughtsTokenCount":2,"cachedContentTokenCount":3}}]"#.to_string(),
    ];
    let provider = r#"{"kind":"google","baseUrl":"https://93.184.216.34/v1beta","model":"gemini-2.5-pro","apiKey":"AIzaTestKey"}"#;
    let raw = run_mock_stream(
        &payload("cp-p-gemini", provider),
        &pieces,
        &reqs,
        &seen,
    )
    .unwrap();

    let reqs = reqs.into_inner().unwrap();
    assert_eq!(reqs.len(), 1);
    let req = &reqs[0];
    assert_eq!(req.method, HttpMethod::Post);
    assert_eq!(
        req.url,
        "https://93.184.216.34/v1beta/models/gemini-2.5-pro:streamGenerateContent"
    );
    assert_eq!(req.host, "93.184.216.34");
    assert_eq!(req.port, 443);
    assert_eq!(
        req.path,
        "/v1beta/models/gemini-2.5-pro:streamGenerateContent"
    );
    assert!(!req.url.contains('?'), "the stream method uses no query string");
    assert!(!req.url.contains("AIzaTestKey"), "the key never appears in the URL");
    assert!(req.is_https);
    assert!(req.stream);
    assert_eq!(req.accept_header(), "application/json");
    assert_eq!(
        req.headers,
        vec![(
            "x-goog-api-key".to_string(),
            "AIzaTestKey".to_string()
        )]
    );
    let body = obj(&req.body_json);
    assert!(
        StrictJsonValue::get_field(&body, "systemInstruction").is_some(),
        "system instruction is present"
    );
    assert!(
        StrictJsonValue::get_field(&body, "contents")
            .and_then(StrictJsonValue::as_array)
            .is_some_and(|contents| !contents.is_empty()),
        "contents are present"
    );
    assert!(
        StrictJsonValue::get_field(&body, "generationConfig").is_some(),
        "generation config is present"
    );
    assert!(
        StrictJsonValue::get_field(&body, "stream").is_none(),
        "Gemini selects streaming through the method path, not a body flag"
    );

    let res = obj(&raw);
    assert_eq!(StrictJsonValue::get_str(&res, "reply"), Some("제미니 답"));
    assert_eq!(StrictJsonValue::get_str(&res, "reasoning"), Some("고민"));
    assert_eq!(usage_field(&res, "inputTokens"), Some(11));
    assert_eq!(usage_field(&res, "outputTokens"), Some(6));
    assert_eq!(usage_field(&res, "cachedTokens"), Some(3));
    assert_eq!(usage_field(&res, "reasoningTokens"), Some(2));
    assert_events_join(&seen, "cp-p-gemini", "제미니 답");
}
