//! PD-557: 코파일럿 로컬 MCP 클라이언트 도구 스키마 노출·호출 검증·경량/미등록 폴백.

use consorsoffice_app::{
    ConsorsOfficeIpcRouter, CopilotLlmRequest, ShellWriters, WireTransportError,
};
use consorsoffice_formats::{ConsorsOfficeError, StrictJsonValue};
use serde_json::{json, Value};
use std::sync::Mutex;

fn dispatch_raw_llm(
    payload: &str,
    raw_llm_response: &str,
) -> (Result<String, ConsorsOfficeError>, Vec<CopilotLlmRequest>) {
    let seen_reqs = Mutex::new(Vec::new());
    let resp = raw_llm_response.to_string();
    let callback = |req: &CopilotLlmRequest| -> Result<String, WireTransportError> {
        seen_reqs.lock().unwrap().push(req.clone());
        Ok(resp.clone())
    };
    let writers = ShellWriters {
        llm: Some(&callback),
        ..ShellWriters::default()
    };
    let result = ConsorsOfficeIpcRouter::dispatch_for_owner_with_shell_writers(
        "run_smart_assistant",
        payload,
        "",
        writers,
    );
    (result, seen_reqs.into_inner().unwrap())
}

fn parse_json(raw: &str) -> Value {
    serde_json::from_str(raw).expect("valid JSON response")
}

fn tool_calls(out: &Value) -> Vec<Value> {
    out.get("toolCalls")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default()
}

fn mcp_tool() -> Value {
    json!({
        "name": "mcp__0123456789ab__lookup",
        "description": "로컬 노트를 조회한다.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "query": { "type": "string" },
                "limit": { "type": "integer", "minimum": 1, "maximum": 20 }
            },
            "required": ["query"],
            "additionalProperties": false
        }
    })
}

fn payload(mode: &str, extra: Value) -> String {
    let mut base = json!({
        "action": "copilot_run",
        "mode": mode,
        "module": "DOC",
        "prompt": "노트에서 예산 항목을 찾아 정리해 주세요.",
        "provider": {
            "kind": "openai",
            "baseUrl": "https://93.184.216.34/v1",
            "model": "gpt-4o",
            "apiKey": "sk-test"
        }
    });
    for (key, value) in extra.as_object().unwrap() {
        base.as_object_mut()
            .unwrap()
            .insert(key.clone(), value.clone());
    }
    base.to_string()
}

#[test]
fn mcp_tools_are_exposed_to_provider_and_native_calls_survive_validation() {
    let req = payload("ask", json!({ "mcpTools": [mcp_tool()] }));
    let resp = json!({
        "choices": [{
            "message": {
                "tool_calls": [{
                    "id": "call_1",
                    "type": "function",
                    "function": {
                        "name": "mcp__0123456789ab__lookup",
                        "arguments": "{\"query\":\"예산\",\"limit\":5}"
                    }
                }]
            }
        }]
    })
    .to_string();
    let (res, reqs) = dispatch_raw_llm(&req, &resp);
    let raw = res.expect("copilot run ok");
    let out = parse_json(&raw);
    let calls = tool_calls(&out);
    assert_eq!(calls.len(), 1);
    assert_eq!(calls[0]["name"], "mcp__0123456789ab__lookup");
    assert_eq!(calls[0]["arguments"]["query"], "예산");
    assert_eq!(calls[0]["arguments"]["limit"], 5);

    assert_eq!(reqs.len(), 1);
    let body = &reqs[0].body_json;
    assert!(
        body.contains("\"name\":\"mcp__0123456789ab__lookup\""),
        "provider tools must include local MCP function: {body}"
    );
    assert!(body.contains("\"description\":\"로컬 노트를 조회한다.\""));
    assert!(body.contains("\"properties\":{"));
    assert!(body.contains("\"query\":{\"type\":\"string\"}"));
    assert!(
        !body.contains("<local_mcp_tools>"),
        "native provider receives MCP tools through the function schema: {body}"
    );
}

#[test]
fn emit_turn_mcp_tool_calls_keep_known_names_and_drop_unknown_invalid_or_disabled_paths() {
    let emit = json!({
        "reply": "조회하겠습니다.",
        "operations": [],
        "toolCalls": [
            { "name": "mcp__0123456789ab__lookup", "arguments": { "query": "분기" } },
            { "name": "mcp__ffffffffffff__hidden", "arguments": { "q": "x" } },
            { "name": "mcp__0123456789ab__lookup", "arguments": "not-object" }
        ]
    });
    let native_emit_resp = json!({
        "choices": [{
            "message": {
                "tool_calls": [{
                    "id": "call_emit",
                    "type": "function",
                    "function": {
                        "name": "emit_copilot_turn",
                        "arguments": emit.to_string()
                    }
                }]
            }
        }]
    })
    .to_string();
    let req = payload("edit", json!({ "mcpTools": [mcp_tool()], "mode": "edit" }));
    let (res, _) = dispatch_raw_llm(&req, &native_emit_resp);
    let out = parse_json(&res.expect("emit tool call ok"));
    let calls = tool_calls(&out);
    assert_eq!(
        calls.len(),
        1,
        "only the registered mcp tool call remains: {calls:?}"
    );
    assert_eq!(calls[0]["name"], "mcp__0123456789ab__lookup");
    assert_eq!(calls[0]["arguments"]["query"], "분기");

    // A request without mcpTools never accepts an MCP-named tool call (fallback to existing tools).
    let no_tools_req = payload("edit", json!({}));
    let (res, _) = dispatch_raw_llm(&no_tools_req, &native_emit_resp);
    let out = parse_json(&res.expect("no mcp tools ok"));
    assert!(tool_calls(&out).is_empty());

    // Lightweight requests omit the tools schema and drop MCP calls.
    let lightweight_req = payload(
        "ask",
        json!({ "mcpTools": [mcp_tool()], "lightweight": true }),
    );
    let lightweight_resp = json!({
        "choices": [{
            "message": {
                "content": "{\"reply\":\"이어지는 문장\",\"operations\":[],\"toolCalls\":[{\"name\":\"mcp__0123456789ab__lookup\",\"arguments\":{\"query\":\"x\"}}]}"
            }
        }]
    })
    .to_string();
    let (res, reqs) = dispatch_raw_llm(&lightweight_req, &lightweight_resp);
    let out = parse_json(&res.expect("lightweight ok"));
    assert!(tool_calls(&out).is_empty());
    assert!(
        !reqs[0].body_json.contains("mcp__0123456789ab__lookup"),
        "lightweight body must not expose mcp tools: {}",
        reqs[0].body_json
    );
}

#[test]
fn non_native_provider_gets_bounded_mcp_tool_catalog_in_prompt() {
    let req = json!({
        "action": "copilot_run",
        "mode": "ask",
        "module": "DOC",
        "prompt": "노트를 찾아 주세요.",
        "mcpTools": [mcp_tool()],
        "provider": {
            "kind": "ollama",
            "baseUrl": "http://127.0.0.1:11434/v1",
            "model": "qwen2.5",
            "apiKey": ""
        }
    })
    .to_string();
    let resp = r#"{"choices":[{"message":{"content":"{\"reply\":\"확인했습니다.\",\"operations\":[]}"}}]}"#;
    let (res, reqs) = dispatch_raw_llm(&req, resp);
    assert!(res.is_ok());
    let body = &reqs[0].body_json;
    assert!(
        body.contains("<local_mcp_tools>"),
        "non-native prompt carries MCP catalog"
    );
    assert!(body.contains("mcp__0123456789ab__lookup"));
    assert!(body.contains("로컬 노트를 조회한다."));
}

#[test]
fn malformed_or_oversized_mcp_tools_fail_closed() {
    let bad_names = [
        json!([{ "name": "read_doc_blocks", "inputSchema": { "type": "object" } }]),
        json!([
            { "name": "mcp__0123456789ab__dup", "inputSchema": { "type": "object" } },
            { "name": "mcp__0123456789ab__dup", "inputSchema": { "type": "object" } }
        ]),
        json!([{ "name": "mcp__0123456789ab__bad.name", "inputSchema": { "type": "object" } }]),
        json!([{ "name": "mcp__0123456789ab__noschema" }]),
        json!([{ "name": "mcp__0123456789ab__badtype", "inputSchema": { "type": "string" } }]),
    ];
    for mcp_tools in bad_names {
        let req = payload("ask", json!({ "mcpTools": mcp_tools }));
        let (res, reqs) = dispatch_raw_llm(&req, "{}");
        assert!(res.is_err(), "invalid mcpTools must fail closed");
        assert!(reqs.is_empty(), "invalid request must not reach provider");
    }

    let mut properties = serde_json::Map::new();
    properties.insert(
        "blob".to_string(),
        json!({ "type": "string", "description": "가".repeat(8_000) }),
    );
    let huge = json!([{
        "name": "mcp__0123456789ab__huge",
        "inputSchema": { "type": "object", "properties": properties }
    }]);
    let req = payload("ask", json!({ "mcpTools": huge }));
    let (res, reqs) = dispatch_raw_llm(&req, "{}");
    assert!(res.is_err());
    assert!(reqs.is_empty());

    let too_many: Vec<Value> = (0..33)
        .map(|i| {
            json!({
                "name": format!("mcp__000000000000__t{i}"),
                "inputSchema": { "type": "object" }
            })
        })
        .collect();
    let req = payload("ask", json!({ "mcpTools": too_many }));
    let (res, reqs) = dispatch_raw_llm(&req, "{}");
    assert!(res.is_err());
    assert!(reqs.is_empty());
}

#[test]
fn anthropic_and_google_tool_payloads_include_local_mcp_tools() {
    let anthropic_req = json!({
        "action": "copilot_run",
        "mode": "ask",
        "module": "DOC",
        "prompt": "노트 조회",
        "mcpTools": [mcp_tool()],
        "provider": {
            "kind": "anthropic",
            "baseUrl": "https://93.184.216.34/v1",
            "model": "claude-sonnet-4-5",
            "apiKey": "sk-ant-test"
        }
    })
    .to_string();
    let anthropic_resp =
        r#"{"content":[{"type":"text","text":"{\"reply\":\"확인\",\"operations\":[]}"}]}"#;
    let (res, reqs) = dispatch_raw_llm(&anthropic_req, anthropic_resp);
    assert!(res.is_ok());
    let body = &reqs[0].body_json;
    assert!(body.contains("\"name\":\"mcp__0123456789ab__lookup\""));
    assert!(body.contains("\"input_schema\":{\"type\":\"object\""));

    let google_req = json!({
        "action": "copilot_run",
        "mode": "ask",
        "module": "DOC",
        "prompt": "노트 조회",
        "mcpTools": [mcp_tool()],
        "provider": {
            "kind": "gemini",
            "baseUrl": "https://93.184.216.34/v1beta",
            "model": "gemini-3-flash-preview",
            "apiKey": "AIza-test"
        }
    })
    .to_string();
    let google_resp = r#"{"candidates":[{"content":{"parts":[{"text":"{\"reply\":\"확인\",\"operations\":[]}"}]}}]}"#;
    let (res, reqs) = dispatch_raw_llm(&google_req, google_resp);
    assert!(res.is_ok());
    let body = &reqs[0].body_json;
    assert!(body.contains("\"name\":\"mcp__0123456789ab__lookup\""));
    assert!(body.contains("\"parametersJsonSchema\":{\"type\":\"object\""));
}

#[test]
fn existing_non_mcp_tool_registry_behaviour_is_unchanged_without_mcp_tools() {
    let req = payload("ask", json!({}));
    let resp = json!({
        "choices": [{
            "message": {
                "tool_calls": [{
                    "id": "call_doc",
                    "type": "function",
                    "function": {
                        "name": "read_doc_blocks",
                        "arguments": "{\"startIndex\":0,\"endIndex\":2}"
                    }
                }]
            }
        }]
    })
    .to_string();
    let (res, reqs) = dispatch_raw_llm(&req, &resp);
    let out = parse_json(&res.expect("built-in read tool ok"));
    let calls = tool_calls(&out);
    assert_eq!(calls.len(), 1);
    assert_eq!(calls[0]["name"], "read_doc_blocks");
    assert!(!reqs[0].body_json.contains("mcp__"));

    let parsed = StrictJsonValue::parse(&req).unwrap();
    assert!(parsed.as_object().is_some());
}
