//! Synchronous newline-delimited JSON-RPC 2.0 MCP stdio server (PD-540).
//!
//! Reads one JSON-RPC message per line from `BufRead`, validates and dispatches MCP lifecycle
//! and tool methods (`initialize`, `notifications/initialized`, `ping`, `tools/list`, `tools/call`),
//! and writes one JSON-RPC response line per request to `Write`.

use std::io::{BufRead, Write};

use serde_json::{json, Value};

use super::tools::{
    build_mcp_tool_catalog, call_mcp_tool, McpAccessPolicy, McpToolEntry, McpToolError,
};
use super::{MCP_PROTOCOL_VERSION, SUPPORTED_PROTOCOL_VERSIONS};

/// Maximum UTF-8 bytes accepted for a single JSON-RPC message line over stdio (`2 MiB`).
pub const MAX_MCP_LINE_BYTES: usize = 2 * 1024 * 1024;

const ERR_PARSE: i64 = -32700;
const ERR_INVALID_REQUEST: i64 = -32600;
const ERR_METHOD_NOT_FOUND: i64 = -32601;
const ERR_INVALID_PARAMS: i64 = -32602;
const ERR_NOT_INITIALIZED: i64 = -32002;

pub struct McpServer {
    policy: McpAccessPolicy,
    catalog: Vec<McpToolEntry>,
    initialized: bool,
}

impl McpServer {
    pub fn new(policy: McpAccessPolicy) -> Self {
        Self {
            policy,
            catalog: build_mcp_tool_catalog(),
            initialized: false,
        }
    }

    /// Processes a single JSON-RPC line. Returns `None` for notifications or blank lines.
    pub fn handle_line(&mut self, line: &str) -> Option<Value> {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            return None;
        }
        let msg: Value = match serde_json::from_str(trimmed) {
            Ok(v) => v,
            Err(err) => {
                return Some(error_response(
                    Value::Null,
                    ERR_PARSE,
                    &format!("JSON 파싱 오류: {err}"),
                ));
            }
        };
        self.handle_message(&msg)
    }

    pub fn handle_message(&mut self, msg: &Value) -> Option<Value> {
        let Some(obj) = msg.as_object() else {
            return Some(error_response(
                Value::Null,
                ERR_INVALID_REQUEST,
                "JSON-RPC 메시지는 객체여야 합니다.",
            ));
        };
        let id = obj.get("id").cloned();
        let is_notification = id.is_none();

        if let Some(ref raw_id) = id {
            if !(raw_id.is_string() || raw_id.is_number() || raw_id.is_null()) {
                return Some(error_response(
                    Value::Null,
                    ERR_INVALID_REQUEST,
                    "JSON-RPC id는 문자열, 숫자 또는 null이어야 합니다.",
                ));
            }
        }

        if obj.get("jsonrpc").and_then(Value::as_str) != Some("2.0") {
            if is_notification {
                return None;
            }
            return Some(error_response(
                id.unwrap_or(Value::Null),
                ERR_INVALID_REQUEST,
                "jsonrpc 버전은 '2.0'이어야 합니다.",
            ));
        }

        let Some(method) = obj.get("method").and_then(Value::as_str) else {
            if is_notification {
                return None;
            }
            return Some(error_response(
                id.unwrap_or(Value::Null),
                ERR_INVALID_REQUEST,
                "'method' 문자열 필드가 필요합니다.",
            ));
        };

        let params = obj.get("params").cloned().unwrap_or_else(|| json!({}));

        if is_notification {
            if method == "notifications/initialized" {
                self.initialized = true;
            }
            return None;
        }

        let req_id = id.unwrap_or(Value::Null);
        match method {
            "initialize" => Some(self.handle_initialize(req_id, &params)),
            "ping" => Some(ok_response(req_id, json!({}))),
            "tools/list" => Some(self.handle_tools_list(req_id)),
            "tools/call" => Some(self.handle_tools_call(req_id, &params)),
            other => Some(error_response(
                req_id,
                ERR_METHOD_NOT_FOUND,
                &format!("지원하지 않는 MCP 메서드입니다: {other}"),
            )),
        }
    }

    fn handle_initialize(&mut self, id: Value, params: &Value) -> Value {
        let negotiated = params
            .get("protocolVersion")
            .and_then(Value::as_str)
            .filter(|v| SUPPORTED_PROTOCOL_VERSIONS.contains(v))
            .unwrap_or(MCP_PROTOCOL_VERSION);
        self.initialized = true;
        ok_response(
            id,
            json!({
                "protocolVersion": negotiated,
                "capabilities": {
                    "tools": { "listChanged": false }
                },
                "serverInfo": {
                    "name": "consorsoffice",
                    "version": env!("CARGO_PKG_VERSION")
                }
            }),
        )
    }

    fn handle_tools_list(&self, id: Value) -> Value {
        if !self.initialized {
            return error_response(
                id,
                ERR_NOT_INITIALIZED,
                "MCP 서버가 초기화되지 않았습니다(initialize 먼저 호출).",
            );
        }
        let tools: Vec<Value> = self
            .catalog
            .iter()
            .map(|entry| {
                json!({
                    "name": entry.name,
                    "description": entry.description,
                    "inputSchema": entry.input_schema,
                    "annotations": {
                        "readOnlyHint": entry.annotations.read_only_hint,
                        "destructiveHint": entry.annotations.destructive_hint,
                        "idempotentHint": entry.annotations.idempotent_hint,
                        "openWorldHint": entry.annotations.open_world_hint
                    }
                })
            })
            .collect();
        ok_response(id, json!({ "tools": tools }))
    }

    fn handle_tools_call(&self, id: Value, params: &Value) -> Value {
        if !self.initialized {
            return error_response(
                id,
                ERR_NOT_INITIALIZED,
                "MCP 서버가 초기화되지 않았습니다(initialize 먼저 호출).",
            );
        }
        let Some(obj) = params.as_object() else {
            return error_response(
                id,
                ERR_INVALID_PARAMS,
                "tools/call의 params는 객체여야 합니다.",
            );
        };
        let Some(name) = obj.get("name").and_then(Value::as_str).map(str::trim) else {
            return error_response(
                id,
                ERR_INVALID_PARAMS,
                "tools/call에는 문자열 'name' 필드가 필요합니다.",
            );
        };
        if name.is_empty() {
            return error_response(id, ERR_INVALID_PARAMS, "도구 이름(name)이 비어 있습니다.");
        }
        let arguments = obj.get("arguments").cloned().unwrap_or_else(|| json!({}));

        match call_mcp_tool(&self.catalog, name, &arguments, &self.policy) {
            Ok(text) => ok_response(
                id,
                json!({
                    "content": [{ "type": "text", "text": text }],
                    "isError": false
                }),
            ),
            Err(McpToolError::UnknownTool(msg) | McpToolError::InvalidParams(msg)) => {
                error_response(id, ERR_INVALID_PARAMS, &msg)
            }
            Err(McpToolError::Execution(msg)) => ok_response(
                id,
                json!({
                    "content": [{ "type": "text", "text": msg }],
                    "isError": true
                }),
            ),
        }
    }

    /// Runs the line-delimited stdio loop until EOF.
    pub fn run_stdio<R: BufRead, W: Write>(
        &mut self,
        mut reader: R,
        mut writer: W,
    ) -> std::io::Result<()> {
        let mut buf = Vec::with_capacity(4096);
        loop {
            buf.clear();
            let status = read_bounded_line(&mut reader, &mut buf, MAX_MCP_LINE_BYTES)?;
            match status {
                LineStatus::Eof => break,
                LineStatus::TooLong => {
                    let resp = error_response(
                        Value::Null,
                        ERR_INVALID_REQUEST,
                        "JSON-RPC 메시지 크기가 허용 상한(2 MiB)을 초과했습니다.",
                    );
                    write_json_line(&mut writer, &resp)?;
                    continue;
                }
                LineStatus::Ok => {}
            }
            let Ok(line) = std::str::from_utf8(&buf) else {
                let resp =
                    error_response(Value::Null, ERR_PARSE, "UTF-8로 해석할 수 없는 입력입니다.");
                write_json_line(&mut writer, &resp)?;
                continue;
            };
            if let Some(resp) = self.handle_line(line) {
                write_json_line(&mut writer, &resp)?;
            }
        }
        Ok(())
    }
}

enum LineStatus {
    Ok,
    Eof,
    TooLong,
}

fn read_bounded_line<R: BufRead>(
    reader: &mut R,
    out: &mut Vec<u8>,
    max_bytes: usize,
) -> std::io::Result<LineStatus> {
    let mut overflowed = false;
    loop {
        let available = match reader.fill_buf() {
            Ok(buf) => buf,
            Err(err) if err.kind() == std::io::ErrorKind::Interrupted => continue,
            Err(err) => return Err(err),
        };
        if available.is_empty() {
            return if out.is_empty() && !overflowed {
                Ok(LineStatus::Eof)
            } else if overflowed {
                Ok(LineStatus::TooLong)
            } else {
                Ok(LineStatus::Ok)
            };
        }
        let newline_pos = available.iter().position(|&b| b == b'\n');
        let chunk_len = newline_pos.map_or(available.len(), |pos| pos + 1);
        if !overflowed {
            if out.len().saturating_add(chunk_len) > max_bytes {
                overflowed = true;
                out.clear();
            } else {
                out.extend_from_slice(&available[..chunk_len]);
            }
        }
        reader.consume(chunk_len);
        if newline_pos.is_some() {
            return Ok(if overflowed {
                LineStatus::TooLong
            } else {
                LineStatus::Ok
            });
        }
    }
}

fn write_json_line<W: Write>(writer: &mut W, value: &Value) -> std::io::Result<()> {
    serde_json::to_writer(&mut *writer, value)
        .map_err(|err| std::io::Error::new(std::io::ErrorKind::InvalidData, err))?;
    writer.write_all(b"\n")?;
    writer.flush()
}

fn ok_response(id: Value, result: Value) -> Value {
    json!({
        "jsonrpc": "2.0",
        "id": id,
        "result": result
    })
}

fn error_response(id: Value, code: i64, message: &str) -> Value {
    json!({
        "jsonrpc": "2.0",
        "id": id,
        "error": {
            "code": code,
            "message": message
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn temp_dir(tag: &str) -> std::path::PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!(
            "consorsoffice-mcp-{tag}-{}-{nanos}",
            std::process::id()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn mcp_stdio_lifecycle_shared_registry_and_schema_validation() {
        let dir = temp_dir("lifecycle");
        let doc_path = dir.join("sample.md");
        std::fs::write(
            &doc_path,
            "# 제목\n\n첫 번째 문단입니다.\n\n두 번째 문단입니다.\n",
        )
        .unwrap();

        let csv_path = dir.join("sales.csv");
        std::fs::write(&csv_path, "Item,Amount\nWidget,1200\nGadget,3400\n").unwrap();

        let requests = [
            // Uninitialized tools/list must fail closed with -32002
            json!({ "jsonrpc": "2.0", "id": 0, "method": "tools/list" }),
            // Initialize
            json!({
                "jsonrpc": "2.0",
                "id": 1,
                "method": "initialize",
                "params": { "protocolVersion": "2025-03-26", "clientInfo": { "name": "test", "version": "1.0" } }
            }),
            // Notification (produces no response)
            json!({ "jsonrpc": "2.0", "method": "notifications/initialized" }),
            // List tools
            json!({ "jsonrpc": "2.0", "id": 2, "method": "tools/list" }),
            // Valid read_doc_blocks call
            json!({
                "jsonrpc": "2.0",
                "id": 3,
                "method": "tools/call",
                "params": {
                    "name": "read_doc_blocks",
                    "arguments": { "path": doc_path.to_str().unwrap(), "startIndex": 0, "endIndex": 2 }
                }
            }),
            // Schema violation: negative startIndex + unknown property
            json!({
                "jsonrpc": "2.0",
                "id": 4,
                "method": "tools/call",
                "params": {
                    "name": "read_doc_blocks",
                    "arguments": { "path": doc_path.to_str().unwrap(), "startIndex": -1, "endIndex": 2, "unknown": 1 }
                }
            }),
            // Valid find_sheet_cells call
            json!({
                "jsonrpc": "2.0",
                "id": 5,
                "method": "tools/call",
                "params": {
                    "name": "find_sheet_cells",
                    "arguments": { "path": csv_path.to_str().unwrap(), "query": "Gadget" }
                }
            }),
            // Unknown tool rejected with -32602
            json!({
                "jsonrpc": "2.0",
                "id": 6,
                "method": "tools/call",
                "params": { "name": "shell_exec", "arguments": {} }
            }),
        ];

        let mut input = String::new();
        for req in &requests {
            input.push_str(&req.to_string());
            input.push('\n');
        }

        let mut server = McpServer::new(McpAccessPolicy {
            pinned_document: None,
            allowed_root: Some(dir.clone()),
            allow_write: false,
        });
        let mut output = Vec::new();
        server
            .run_stdio(Cursor::new(input.into_bytes()), &mut output)
            .unwrap();

        let out_str = String::from_utf8(output).unwrap();
        let responses: Vec<Value> = out_str
            .lines()
            .map(|l| serde_json::from_str(l).unwrap())
            .collect();

        // 8 messages minus 1 notification = 7 responses
        assert_eq!(responses.len(), 7);
        assert_eq!(responses[0]["error"]["code"], ERR_NOT_INITIALIZED);
        assert_eq!(
            responses[1]["result"]["serverInfo"]["name"],
            "consorsoffice"
        );
        assert_eq!(responses[1]["result"]["protocolVersion"], "2025-03-26");

        let listed_names: Vec<&str> = responses[2]["result"]["tools"]
            .as_array()
            .unwrap()
            .iter()
            .map(|t| t["name"].as_str().unwrap())
            .collect();
        for required_name in [
            "inspect_document",
            "read_doc_blocks",
            "read_sheet_range",
            "find_sheet_cells",
            "search_pdf_pages",
            "read_base_records",
            "read_slides",
        ] {
            assert!(
                listed_names.contains(&required_name),
                "missing shared tool {required_name}"
            );
        }

        // read_doc_blocks succeeded
        assert_eq!(responses[3]["result"]["isError"], false);
        let doc_text = responses[3]["result"]["content"][0]["text"]
            .as_str()
            .unwrap();
        assert!(doc_text.contains("첫 번째 문단입니다."));

        // Schema validation rejected with -32602
        assert_eq!(responses[4]["error"]["code"], ERR_INVALID_PARAMS);
        assert!(responses[4]["error"]["message"]
            .as_str()
            .unwrap()
            .contains("스키마 검증 실패"));

        // find_sheet_cells succeeded
        assert_eq!(responses[5]["result"]["isError"], false);
        let sheet_text = responses[5]["result"]["content"][0]["text"]
            .as_str()
            .unwrap();
        assert!(sheet_text.contains("Gadget"));

        // Unknown tool rejected
        assert_eq!(responses[6]["error"]["code"], ERR_INVALID_PARAMS);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn mcp_enforces_allowed_root_and_rejects_escape_and_oversized_lines() {
        let root = temp_dir("root");
        let outside = temp_dir("outside");
        let secret = outside.join("secret.md");
        std::fs::write(&secret, "top secret").unwrap();

        let mut server = McpServer::new(McpAccessPolicy {
            pinned_document: None,
            allowed_root: Some(root.clone()),
            allow_write: false,
        });
        let init = server
            .handle_line(r#"{"jsonrpc":"2.0","id":1,"method":"initialize","params":{}}"#)
            .unwrap();
        assert!(init.get("result").is_some());

        let escape_req = json!({
            "jsonrpc": "2.0",
            "id": 2,
            "method": "tools/call",
            "params": {
                "name": "inspect_document",
                "arguments": { "path": secret.to_str().unwrap() }
            }
        });
        let escape_res = server.handle_message(&escape_req).unwrap();
        assert_eq!(escape_res["result"]["isError"], true);
        assert!(escape_res["result"]["content"][0]["text"]
            .as_str()
            .unwrap()
            .contains("allowed-root"));

        // Oversized line (> 2 MiB) fails closed without panic or OOM
        let huge_line = format!("{}\n", "a".repeat(MAX_MCP_LINE_BYTES + 128));
        let mut out = Vec::new();
        server
            .run_stdio(Cursor::new(huge_line.into_bytes()), &mut out)
            .unwrap();
        let resp: Value = serde_json::from_slice(&out).unwrap();
        assert_eq!(resp["error"]["code"], ERR_INVALID_REQUEST);

        let _ = std::fs::remove_dir_all(&root);
        let _ = std::fs::remove_dir_all(&outside);
    }

    #[test]
    fn mcp_enforces_pinned_document_even_with_allowed_root_and_handles_integral_floats() {
        let dir = temp_dir("pin-and-float");
        let pinned = dir.join("pinned.md");
        let sibling = dir.join("sibling.md");
        let outside = temp_dir("pin-outside");
        let outside_doc = outside.join("outside.md");
        std::fs::write(&pinned, "# 제목\n\n문단 1\n\n문단 2\n\n문단 3\n").unwrap();
        std::fs::write(&sibling, "비밀 형제 문서").unwrap();
        std::fs::write(&outside_doc, "루트 밖 문서").unwrap();

        let mut server = McpServer::new(McpAccessPolicy {
            pinned_document: Some(pinned.clone()),
            allowed_root: Some(dir.clone()),
            allow_write: false,
        });
        assert!(server
            .handle_line(r#"{"jsonrpc":"2.0","id":1,"method":"initialize","params":{}}"#)
            .unwrap()
            .get("result")
            .is_some());

        // Sibling file inside same allowed_root MUST still be refused when --document pins another file
        let sibling_res = server
            .handle_message(&json!({
                "jsonrpc": "2.0",
                "id": 2,
                "method": "tools/call",
                "params": { "name": "inspect_document", "arguments": { "path": sibling.to_str().unwrap() } }
            }))
            .unwrap();
        assert_eq!(sibling_res["result"]["isError"], true);
        assert!(sibling_res["result"]["content"][0]["text"]
            .as_str()
            .unwrap()
            .contains("--document"));

        // Explicit whitespace path must be rejected as InvalidParams, not silently defaulted
        let ws_res = server
            .handle_message(&json!({
                "jsonrpc": "2.0",
                "id": 3,
                "method": "tools/call",
                "params": { "name": "inspect_document", "arguments": { "path": "   " } }
            }))
            .unwrap();
        assert_eq!(ws_res["error"]["code"], ERR_INVALID_PARAMS);

        // Exact integral float (2.0..=3.0) MUST read blocks 2..=3, NOT silently zero to 0..=0
        let float_res = server
            .handle_message(&json!({
                "jsonrpc": "2.0",
                "id": 4,
                "method": "tools/call",
                "params": {
                    "name": "read_doc_blocks",
                    "arguments": { "startIndex": 2.0, "endIndex": 3.0 }
                }
            }))
            .unwrap();
        assert_eq!(float_res["result"]["isError"], false);
        let payload: Value =
            serde_json::from_str(float_res["result"]["content"][0]["text"].as_str().unwrap())
                .unwrap();
        assert_eq!(payload["startIndex"], json!(2));
        assert_eq!(payload["endIndex"], json!(3));
        assert_eq!(payload["blocks"][0]["index"], json!(2));
        assert!(payload["blocks"][0]["text"]
            .as_str()
            .unwrap()
            .contains("문단 2"));

        // Out-of-range startIndex returns empty blocks and endIndex: null (never endIndex < startIndex)
        let oob_res = server
            .handle_message(&json!({
                "jsonrpc": "2.0",
                "id": 5,
                "method": "tools/call",
                "params": {
                    "name": "read_doc_blocks",
                    "arguments": { "startIndex": 10, "endIndex": 15 }
                }
            }))
            .unwrap();
        assert_eq!(oob_res["result"]["isError"], false);
        let oob_payload: Value =
            serde_json::from_str(oob_res["result"]["content"][0]["text"].as_str().unwrap())
                .unwrap();
        assert_eq!(oob_payload["blocks"], json!([]));
        assert_eq!(oob_payload["endIndex"], Value::Null);

        // read_sheet_range on a Markdown document must fail with isError: true
        let bad_sheet = server
            .handle_message(&json!({
                "jsonrpc": "2.0",
                "id": 6,
                "method": "tools/call",
                "params": {
                    "name": "read_sheet_range",
                    "arguments": { "range": "A1:B2" }
                }
            }))
            .unwrap();
        assert_eq!(bad_sheet["result"]["isError"], true);
        assert!(bad_sheet["result"]["content"][0]["text"]
            .as_str()
            .unwrap()
            .contains("스프레드시트"));

        // Invalid JSON-RPC id type (object/bool) rejected with -32600
        let bad_id = server
            .handle_message(&json!({
                "jsonrpc": "2.0",
                "id": { "bad": true },
                "method": "ping"
            }))
            .unwrap();
        assert_eq!(bad_id["error"]["code"], ERR_INVALID_REQUEST);

        // Pinned document outside allowed_root MUST fail closed
        let mut outside_server = McpServer::new(McpAccessPolicy {
            pinned_document: Some(outside_doc.clone()),
            allowed_root: Some(dir.clone()),
            allow_write: false,
        });
        let _ = outside_server
            .handle_line(r#"{"jsonrpc":"2.0","id":1,"method":"initialize","params":{}}"#);
        let out_res = outside_server
            .handle_message(&json!({
                "jsonrpc": "2.0",
                "id": 2,
                "method": "tools/call",
                "params": { "name": "inspect_document", "arguments": {} }
            }))
            .unwrap();
        assert_eq!(out_res["result"]["isError"], true);
        assert!(out_res["result"]["content"][0]["text"]
            .as_str()
            .unwrap()
            .contains("allowed-root"));

        let _ = std::fs::remove_dir_all(&dir);
        let _ = std::fs::remove_dir_all(&outside);
    }
}
