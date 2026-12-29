use super::*;
use crate::copilot::stream_reply::extract_emit_reply_prefix;

fn feed_all(kind: ProviderKind, parts: &[&str]) -> (StreamAssembler, Vec<String>) {
    let mut asm = StreamAssembler::new(kind);
    let shown = parts
        .iter()
        .filter_map(|p| asm.feed(p.as_bytes()))
        .collect();
    (asm, shown)
}

#[test]
fn openai_deltas_arrive_in_order_and_the_reasoning_stays_apart() {
    let (asm, shown) = feed_all(
        ProviderKind::OpenAi,
        &[
            "data: {\"choices\":[{\"delta\":{\"reasoning_content\":\"생각\"}}]}\n\n",
            "data: {\"choices\":[{\"delta\":{\"content\":\"안\"}}]}\n\ndata: {\"choices\":[{\"delta\":{\"content\":\"녕\"}}]}\n\n",
            "data: {\"choices\":[{\"delta\":{},\"finish_reason\":\"stop\"}]}\n\ndata: [DONE]\n\n",
        ],
    );
    assert_eq!(shown, ["안녕"]);
    assert_eq!(
        asm.finish("raw").unwrap(),
        ("안녕".to_string(), "생각".to_string())
    );
}

#[test]
fn an_event_split_across_reads_is_read_once_it_is_whole() {
    let (asm, shown) = feed_all(
        ProviderKind::OpenAi,
        &[
            "data: {\"choices\":[{\"delta\":{\"con",
            "tent\":\"반쪽\"}}]}\n",
            "\ndata: [DONE]\n\n",
        ],
    );
    assert_eq!(shown, ["반쪽"]);
    assert_eq!(asm.finish("").unwrap().0, "반쪽");
}

#[test]
fn anthropic_text_and_thinking_deltas() {
    let (asm, shown) = feed_all(
        ProviderKind::Anthropic,
        &[
            "event: message_start\ndata: {\"type\":\"message_start\"}\n\n",
            "event: content_block_delta\ndata: {\"type\":\"content_block_delta\",\"delta\":{\"type\":\"thinking_delta\",\"thinking\":\"음\"}}\n\n",
            "event: content_block_delta\ndata: {\"type\":\"content_block_delta\",\"delta\":{\"type\":\"text_delta\",\"text\":\"답\"}}\n\n",
            "event: message_stop\ndata: {\"type\":\"message_stop\"}\n\n",
        ],
    );
    assert_eq!(shown, ["답"]);
    assert_eq!(
        asm.finish("").unwrap(),
        ("답".to_string(), "음".to_string())
    );
}

#[test]
fn google_parts_split_thoughts_from_text() {
    let (asm, shown) = feed_all(
        ProviderKind::Google,
        &[
            "[{\"candidates\":[{\"content\":{\"parts\":[{\"text\":\"고민\",\"thought\":true},{\"text\":\"답\"}]}}]}\n",
            ",{\"candidates\":[{\"content\":{\"parts\":[{\"text\":\"변\"}]}}]}\n]",
        ],
    );
    assert_eq!(shown, ["답", "변"]);
    assert_eq!(
        asm.finish("").unwrap(),
        ("답변".to_string(), "고민".to_string())
    );
}

#[test]
fn google_compact_comma_array_without_newlines_is_parsed() {
    let (asm, shown) = feed_all(
        ProviderKind::Google,
        &[
            "[{\"candidates\":[{\"content\":{\"parts\":[{\"text\":\"첫째\"}]}}]},{\"candidates\":[{\"content\":{\"parts\":[{\"text\":\"둘째\"}]}}]}]",
        ],
    );
    assert_eq!(shown, ["첫째둘째"]);
    assert_eq!(asm.finish("").unwrap().0, "첫째둘째");
}

#[test]
fn a_google_object_split_across_reads_waits_for_its_end() {
    let whole = "[{\"candidates\":[{\"content\":{\"parts\":[{\"text\":\"완성\"}]}}]}\n]";
    let bytes = whole.as_bytes();
    let cut = whole.find("완").unwrap() + 1;
    let mut asm = StreamAssembler::new(ProviderKind::Google);
    let mut shown = Vec::new();
    for part in [&bytes[..cut], &bytes[cut..]] {
        shown.extend(asm.feed(part));
    }
    assert_eq!(shown, ["완성"]);
}

fn google_part(text: &str) -> String {
    format!("{{\"candidates\":[{{\"content\":{{\"parts\":[{{\"text\":\"{text}\"}}]}}}}]}}")
}

#[test]
fn a_google_array_split_at_a_separator_emits_each_object_once() {
    let (a, b, c) = (google_part("가"), google_part("나"), google_part("다"));
    let chunks = [format!("[{a}"), format!("\n,{b}"), format!("\n,{c}\n]")];
    let mut asm = StreamAssembler::new(ProviderKind::Google);
    let shown: Vec<String> = chunks
        .iter()
        .filter_map(|c| asm.feed(c.as_bytes()))
        .collect();
    assert_eq!(shown.concat(), "가나다", "{shown:?}");
    assert!(asm.failure().is_none());
    assert_eq!(asm.finish("").unwrap().0, "가나다");
}

#[test]
fn a_google_array_cut_at_every_byte_gives_the_same_text_once() {
    let whole = format!(
        "[{}\n,{}\n,{}\n]",
        google_part("하나"),
        google_part("둘"),
        google_part("셋")
    );
    let mut asm = StreamAssembler::new(ProviderKind::Google);
    let mut shown = String::new();
    for byte in whole.as_bytes() {
        if let Some(text) = asm.feed(std::slice::from_ref(byte)) {
            shown.push_str(&text);
        }
    }
    assert_eq!(shown, "하나둘셋");
}

#[test]
fn a_google_chunk_that_happens_to_end_in_a_bracket_is_not_cut() {
    let whole = format!("[{}\n]", google_part("끝"));
    let cut = whole.find("}]").unwrap() + 2;
    let (head, tail) = whole.as_bytes().split_at(cut);
    assert_eq!(head.last(), Some(&b']'));
    let mut asm = StreamAssembler::new(ProviderKind::Google);
    let mut shown = String::new();
    for part in [head, tail] {
        shown.extend(asm.feed(part));
    }
    assert_eq!(shown, "끝");
}

#[test]
fn a_google_error_object_fails_the_stream() {
    let mut asm = StreamAssembler::new(ProviderKind::Google);
    assert!(asm
        .feed(b"[{\"error\":{\"message\":\"blocked\"}}\n]")
        .is_none());
    assert_eq!(asm.failure(), Some("blocked"));
}

#[test]
fn a_server_that_ignores_stream_is_read_as_plain_json() {
    let (asm, shown) = feed_all(
        ProviderKind::OpenAi,
        &["{\"choices\":[{\"message\":{\"content\":\"한꺼번에\"}}]}"],
    );
    assert!(shown.is_empty());
    let raw = "{\"choices\":[{\"message\":{\"content\":\"한꺼번에\"}}]}";
    assert_eq!(asm.finish(raw).unwrap().0, "한꺼번에");
}

#[test]
fn an_error_event_fails_the_stream_and_stops_reading() {
    let mut asm = StreamAssembler::new(ProviderKind::OpenAi);
    assert!(asm.feed(b"data: {\"error\":{\"message\":\"quota\"}}\n\ndata: {\"choices\":[{\"delta\":{\"content\":\"x\"}}]}\n\n").is_none());
    assert_eq!(asm.failure(), Some("quota"));
    assert!(asm.finish("").is_err());
}

#[test]
fn a_stream_with_no_text_is_an_error_not_an_empty_answer() {
    let (asm, _) = feed_all(
        ProviderKind::OpenAi,
        &["data: {\"choices\":[{\"delta\":{}}]}\n\ndata: [DONE]\n\n"],
    );
    assert!(asm.finish("").is_err());
}

#[test]
fn a_stream_over_the_response_limit_is_refused() {
    let mut asm = StreamAssembler::new(ProviderKind::OpenAi);
    let line = format!(
        "data: {{\"choices\":[{{\"delta\":{{\"content\":\"{}\"}}}}]}}\n\n",
        "가".repeat(60_000)
    );
    // 540 KiB of text (3 * 180 KiB) passes under the aligned 4 MiB streaming ceiling.
    for _ in 0..3 {
        asm.feed(line.as_bytes());
        assert!(asm.failure().is_none(), "{:?}", asm.failure());
    }
    let mut refused = false;
    for _ in 0..24 {
        asm.feed(line.as_bytes());
        if asm.failure().is_some() {
            refused = true;
            break;
        }
    }
    assert!(
        refused,
        "text exceeding 4 MiB stream ceiling must fail closed"
    );
}

#[test]
fn one_event_over_the_event_limit_fails_the_stream() {
    let mut asm = StreamAssembler::new(ProviderKind::OpenAi);
    asm.feed(format!("data: {}\n\n", "a".repeat(MAX_LLM_STREAM_BYTES + 128)).as_bytes());
    assert!(asm.failure().is_some());
}

#[test]
fn blank_data_lines_alone_cannot_grow_an_event_without_bound() {
    let mut asm = StreamAssembler::new(ProviderKind::OpenAi);
    let chunk = "data\n".repeat(16_384);
    let needed = (MAX_LLM_STREAM_BYTES / 16_384) + 2;
    for _ in 0..needed {
        asm.feed(chunk.as_bytes());
        if asm.failure().is_some() {
            break;
        }
    }
    assert!(asm.failure().is_some());
}

#[test]
fn feeding_one_byte_at_a_time_reads_the_same_text_as_feeding_it_whole() {
    let body = "\u{FEFF}: comment\nid: 7\nretry: 42\ndata: {\"choices\":[{\"delta\":{\"content\":\"안녕\"}}]}\r\n\r\ndata: [DONE]\n\n";
    let mut whole = StreamAssembler::new(ProviderKind::OpenAi);
    whole.feed(body.as_bytes());
    let mut bytewise = StreamAssembler::new(ProviderKind::OpenAi);
    for byte in body.as_bytes() {
        bytewise.feed(std::slice::from_ref(byte));
    }
    assert_eq!(whole.finish("").unwrap().0, "안녕");
    assert_eq!(bytewise.finish("").unwrap().0, "안녕");
}

#[test]
fn provider_termination_signals_reject_truncated_eof_streams() {
    // OpenAI SSE without [DONE] or finish_reason
    let (oa, _) = feed_all(
        ProviderKind::OpenAi,
        &["data: {\"choices\":[{\"delta\":{\"content\":\"잘림\"}}]}\n\n"],
    );
    assert!(matches!(
        oa.finish_outcome(""),
        Err(StreamFinishError::Interrupted(_))
    ));

    // Anthropic SSE without message_stop or message_delta.stop_reason
    let (ant, _) = feed_all(
        ProviderKind::Anthropic,
        &["event: content_block_delta\ndata: {\"type\":\"content_block_delta\",\"delta\":{\"type\":\"text_delta\",\"text\":\"잘림\"}}\n\n"],
    );
    assert!(matches!(
        ant.finish_outcome(""),
        Err(StreamFinishError::Interrupted(_))
    ));

    // Gemini JSON array without closing ']'
    let (gem, _) = feed_all(
        ProviderKind::Google,
        &["[{\"candidates\":[{\"content\":{\"parts\":[{\"text\":\"잘림\"}]}}]}"],
    );
    assert!(matches!(
        gem.finish_outcome(""),
        Err(StreamFinishError::Interrupted(_))
    ));
}

#[test]
fn refusal_and_content_filter_discard_partial_output_fail_closed() {
    let (oa, _) = feed_all(
        ProviderKind::OpenAi,
        &[
            "data: {\"choices\":[{\"delta\":{\"content\":\"부분\"}}]}\n\n",
            "data: {\"choices\":[{\"delta\":{},\"finish_reason\":\"content_filter\"}]}\n\ndata: [DONE]\n\n",
        ],
    );
    assert!(matches!(
        oa.finish_outcome(""),
        Err(StreamFinishError::Fatal(_))
    ));

    let (ant, _) = feed_all(
        ProviderKind::Anthropic,
        &[
            "event: content_block_delta\ndata: {\"type\":\"content_block_delta\",\"delta\":{\"type\":\"text_delta\",\"text\":\"부분\"}}\n\n",
            "event: message_delta\ndata: {\"type\":\"message_delta\",\"delta\":{\"stop_reason\":\"refusal\"}}\n\n",
            "event: message_stop\ndata: {\"type\":\"message_stop\"}\n\n",
        ],
    );
    assert!(matches!(
        ant.finish_outcome(""),
        Err(StreamFinishError::Fatal(_))
    ));

    let (gem, _) = feed_all(
        ProviderKind::Google,
        &["[{\"promptFeedback\":{\"blockReason\":\"SAFETY\"}}]"],
    );
    assert!(matches!(
        gem.finish_outcome(""),
        Err(StreamFinishError::Fatal(_))
    ));
}

#[test]
fn length_and_max_tokens_propagate_truncated_and_broken_tool_json_fails_closed() {
    let (oa, _) = feed_all(
        ProviderKind::OpenAi,
        &[
            "data: {\"choices\":[{\"delta\":{\"content\":\"중간까지\"}}]}\n\n",
            "data: {\"choices\":[{\"delta\":{},\"finish_reason\":\"length\"}]}\n\ndata: [DONE]\n\n",
        ],
    );
    let outcome = oa.finish_outcome("").unwrap();
    assert!(outcome.truncated);
    assert_eq!(outcome.content, "중간까지");

    // Anthropic tool_use at block_idx >= MAX_LLM_TOOL_CALLS (20) must be preserved,
    // and broken JSON arguments must fail closed instead of silently dropping.
    let (ant_ok, _) = feed_all(
        ProviderKind::Anthropic,
        &[
            "event: content_block_start\ndata: {\"type\":\"content_block_start\",\"index\":20,\"content_block\":{\"type\":\"tool_use\",\"name\":\"read_doc_blocks\"}}\n\n",
            "event: content_block_delta\ndata: {\"type\":\"content_block_delta\",\"index\":20,\"delta\":{\"type\":\"input_json_delta\",\"partial_json\":\"{\\\"startIndex\\\":0,\\\"endIndex\\\":5}\"}}\n\n",
            "event: message_delta\ndata: {\"type\":\"message_delta\",\"delta\":{\"stop_reason\":\"tool_use\"}}\n\n",
            "event: message_stop\ndata: {\"type\":\"message_stop\"}\n\n",
        ],
    );
    let ok_out = ant_ok.finish_outcome("").unwrap();
    assert!(
        ok_out.content.contains("read_doc_blocks"),
        "{}",
        ok_out.content
    );

    let (ant_broken, _) = feed_all(
        ProviderKind::Anthropic,
        &[
            "event: content_block_start\ndata: {\"type\":\"content_block_start\",\"index\":20,\"content_block\":{\"type\":\"tool_use\",\"name\":\"emit_copilot_turn\"}}\n\n",
            "event: content_block_delta\ndata: {\"type\":\"content_block_delta\",\"index\":20,\"delta\":{\"type\":\"input_json_delta\",\"partial_json\":\"{\\\"reply\\\":\\\"미완성\"}}\n\n",
            "event: message_delta\ndata: {\"type\":\"message_delta\",\"delta\":{\"stop_reason\":\"max_tokens\"}}\n\n",
            "event: message_stop\ndata: {\"type\":\"message_stop\"}\n\n",
        ],
    );
    let err = ant_broken.finish_outcome("").unwrap_err();
    assert!(matches!(err, StreamFinishError::Fatal(_)), "{err:?}");

    // Ping/keepalive frames must return ChunkSinkAction::KeepAlive
    let mut ping_asm = StreamAssembler::new(ProviderKind::Anthropic);
    let (txt, act) = ping_asm.feed_chunk(b"event: ping\ndata: {\"type\":\"ping\"}\n\n");
    assert!(txt.is_none());
    assert_eq!(act, ChunkSinkAction::KeepAlive);

    // Gemini JSON array starting with UTF-8 BOM must not drop the stream
    let (bom_gem, bom_shown) = feed_all(
        ProviderKind::Google,
        &["\u{FEFF}[{\"candidates\":[{\"content\":{\"parts\":[{\"text\":\"BOM 통과\"}]},\"finishReason\":\"STOP\"}]}]"],
    );
    assert_eq!(bom_shown, ["BOM 통과"]);
    assert_eq!(bom_gem.finish_outcome("").unwrap().content, "BOM 통과");
}

#[test]
fn edit_mode_schema_and_prompt_prioritize_reply_before_operations_for_early_streaming() {
    use super::super::prompt::build_prompts_for_llm;
    use super::super::schema::write_provider_tools_field;
    use super::super::types::{CopilotMode, CopilotModule, CopilotRunRequest, ProviderConfig};

    let make_req = |kind: ProviderKind, base_url: &str| CopilotRunRequest {
        mode: CopilotMode::Edit,
        module: CopilotModule::Doc,
        prompt: "보고서 수정".to_string(),
        instructions: String::new(),
        active_skills_prompt: String::new(),
        schema_mode: super::super::types::SchemaMode::Full,
        active_ops: Vec::new(),
        usage_limits: None,
        usage_so_far: None,
        session_taint: super::super::taint::SessionTaint::default(),
        command: None,
        style_preset: None,
        lightweight: false,
        allow_pii_once: false,
        prompt_cache_key: None,
        history: Vec::new(),
        loop_steps: Vec::new(),
        selection: Default::default(),
        context: Default::default(),
        context_delta: None,
        mentions: Vec::new(),
        mcp_tools: Vec::new(),
        images: Vec::new(),
        provider: ProviderConfig {
            kind,
            base_url: base_url.to_string(),
            model: "gemini-3-flash-preview".to_string(),
            api_key: "sk-test".to_string(),
            reasoning_effort: None,
        },
    };

    // Google schema emits explicit propertyOrdering: ["reply", "operations"] and reply precedes operations.
    let google_req = make_req(
        ProviderKind::Google,
        "https://generativelanguage.googleapis.com/v1beta",
    );
    let mut google_tools = String::new();
    write_provider_tools_field(&mut google_tools, &google_req, true, false);
    assert!(
        google_tools.contains(r#""propertyOrdering":["reply","operations"]"#),
        "{google_tools}"
    );
    let reply_pos = google_tools.find(r#""reply""#).unwrap();
    let ops_pos = google_tools.find(r#""operations""#).unwrap();
    assert!(reply_pos < ops_pos);

    let (sys_prompt, _) = build_prompts_for_llm(&google_req).unwrap();
    assert!(sys_prompt.contains("reply 키를 operations보다 먼저 작성하세요"));

    // Plain JSON edit stream (e.g. local_http / OpenAI-compat response_format) streams reply deltas BEFORE operations finish.
    let mut asm = StreamAssembler::new(ProviderKind::LocalHttp);
    let first = asm.feed(
        "data: {\"choices\":[{\"delta\":{\"content\":\"{\\\"reply\\\":\\\"2분기 \"}}]}\n\n"
            .as_bytes(),
    );
    assert_eq!(first.as_deref(), Some("2분기 "));
    let second = asm.feed(
        "data: {\"choices\":[{\"delta\":{\"content\":\"수정 완료\\\",\\\"operations\\\":[{\\\"kind\\\":\\\"doc.append\\\"\"}}]}\n\n".as_bytes(),
    );
    assert_eq!(second.as_deref(), Some("수정 완료"));
    let third = asm.feed(
        "data: {\"choices\":[{\"delta\":{\"content\":\",\\\"blocks\\\":[{\\\"text\\\":\\\"내용\\\"}]}]}\"},\"finish_reason\":\"stop\"}]}\n\ndata: [DONE]\n\n".as_bytes(),
    );
    assert!(
        third.is_none(),
        "operations JSON must not leak into streamed reply"
    );
}

#[test]
fn plain_json_guard_streams_a_long_reply_without_rescanning_the_prefix() {
    let text = "가나다".repeat(8_000);
    let json = StrictJsonValue::Object(vec![
        ("reply".to_string(), StrictJsonValue::Str(text.clone())),
        ("operations".to_string(), StrictJsonValue::Array(Vec::new())),
    ])
    .to_json_string();
    let mut guard = PlainJsonGuard::default();
    let mut full = String::new();
    let mut joined = String::new();
    for ch in json.chars() {
        let mut one = [0u8; 4];
        let delta = ch.encode_utf8(&mut one);
        full.push_str(delta);
        let mut added = String::new();
        guard.advance(&full, delta, &mut added);
        joined.push_str(&added);
    }
    assert_eq!(joined, text);
    match guard {
        PlainJsonGuard::JsonReply(scanner) => assert!(
            scanner.examined() <= json.len() * 2,
            "{} bytes examined for a reply body of {}",
            scanner.examined(),
            json.len()
        ),
        other => panic!("unexpected guard state: {other:?}"),
    }
}

#[test]
fn incremental_reply_scanner_handles_split_escapes_fences_and_prose() {
    let escaped = r#"{"reply":"a\uD83D\uDE00b\"c\nd"}"#;
    let mut scanner = ReplyPrefixScanner::default();
    let mut out = String::new();
    for byte in escaped.as_bytes().chunks(1) {
        scanner.feed(std::str::from_utf8(byte).unwrap(), &mut out);
    }
    assert_eq!(out, "a😀b\"c\nd");
    assert_eq!(extract_emit_reply_prefix(escaped), out);
    assert!(scanner.examined() <= escaped.len() * 4);

    let fenced = "```json\n{\"reply\":\"ok\",\"operations\":[]}\n```";
    let mut guard = PlainJsonGuard::default();
    let mut full = String::new();
    let mut shown = String::new();
    for ch in fenced.chars() {
        let mut one = [0u8; 4];
        let delta = ch.encode_utf8(&mut one);
        full.push_str(delta);
        let mut added = String::new();
        guard.advance(&full, delta, &mut added);
        shown.push_str(&added);
    }
    assert_eq!(shown, "ok");

    for prose in ["hello world", "```json\nnot json"] {
        let mut guard = PlainJsonGuard::default();
        let mut full = String::new();
        let mut shown = String::new();
        for ch in prose.chars() {
            let mut one = [0u8; 4];
            let delta = ch.encode_utf8(&mut one);
            full.push_str(delta);
            let mut added = String::new();
            guard.advance(&full, delta, &mut added);
            shown.push_str(&added);
        }
        assert_eq!(shown, prose);
    }
}

#[test]
fn emit_tool_args_stream_reply_without_rescanning_the_prefix() {
    let reply = "가나다".repeat(4_000);
    let args = StrictJsonValue::Object(vec![
        ("reply".to_string(), StrictJsonValue::Str(reply.clone())),
        ("operations".to_string(), StrictJsonValue::Array(Vec::new())),
    ])
    .to_json_string();
    let mut asm = StreamAssembler::new(ProviderKind::Anthropic);
    asm.feed(b"event: content_block_start\ndata: {\"type\":\"content_block_start\",\"index\":0,\"content_block\":{\"type\":\"tool_use\",\"name\":\"emit_copilot_turn\"}}\n\n");
    let mut shown = String::new();
    let chars: Vec<char> = args.chars().collect();
    for group in chars.chunks(7) {
        let fragment: String = group.iter().collect();
        let event = format!(
            "event: content_block_delta\ndata: {{\"type\":\"content_block_delta\",\"index\":0,\"delta\":{{\"type\":\"input_json_delta\",\"partial_json\":{}}}}}\n\n",
            StrictJsonValue::Str(fragment).to_json_string()
        );
        if let Some(text) = asm.feed(event.as_bytes()) {
            shown.push_str(&text);
        }
    }
    asm.feed(b"event: message_delta\ndata: {\"type\":\"message_delta\",\"delta\":{\"stop_reason\":\"tool_use\"}}\n\nevent: message_stop\ndata: {\"type\":\"message_stop\"}\n\n");
    assert_eq!(shown, reply);
    assert!(asm.emit_reply_scan.examined() <= args.len() * 2 + 64);
    let out = asm.finish_outcome("").unwrap();
    let parsed = StrictJsonValue::parse(&out.content).unwrap();
    assert_eq!(
        StrictJsonValue::get_str(parsed.as_object().unwrap(), "reply"),
        Some(reply.as_str())
    );
}

#[test]
fn inline_function_call_arguments_stay_parsed_until_synthesis() {
    let body = r#"[{"candidates":[{"content":{"parts":[{"functionCall":{"name":"doc.append","args":{"kind":"doc.append","text":"가"}}}]}}]}]"#;
    let (asm, _) = feed_all(ProviderKind::Google, &[body]);
    assert!(
        asm.tool_slots
            .iter()
            .any(|slot| slot.parsed.is_some() && slot.name == "doc.append"),
        "inline functionCall arguments must stay parsed"
    );
    let out = asm.finish_outcome("").unwrap();
    assert!(
        out.content.contains(r#""kind":"doc.append""#),
        "{}",
        out.content
    );
    assert!(out.content.contains("가"), "{}", out.content);
}

#[test]
fn raw_sse_reasoning_stream_over_512_kib_passes_while_assembled_stays_capped() {
    let mut asm = StreamAssembler::new(ProviderKind::OpenAi);
    let reason_frame =
        "data: {\"id\":\"chatcmpl-1234567890\",\"object\":\"chat.completion.chunk\",\"choices\":[{\"index\":0,\"delta\":{\"reasoning_content\":\"a\"}}]}\n\n";
    let mut raw_bytes = 0usize;
    for _ in 0..4_200 {
        raw_bytes += reason_frame.len();
        let (_, action) = asm.feed_chunk(reason_frame.as_bytes());
        assert_eq!(action, ChunkSinkAction::Progress);
    }
    assert!(
        raw_bytes > 512 * 1024,
        "raw SSE stream should exceed 512 KiB"
    );
    let text_frame =
        "data: {\"choices\":[{\"delta\":{\"content\":\"완료\"},\"finish_reason\":\"stop\"}]}\n\ndata: [DONE]\n\n";
    let (added, _) = asm.feed_chunk(text_frame.as_bytes());
    assert_eq!(added.as_deref(), Some("완료"));
    let out = asm.finish_outcome("").unwrap();
    assert_eq!(out.content, "완료");
    assert_eq!(out.reasoning.len(), 4_200);
}
