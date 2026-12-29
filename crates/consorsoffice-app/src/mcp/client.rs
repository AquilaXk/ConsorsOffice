//! 로컬 MCP 서버 stdio 클라이언트 (PD-557).
//!
//! - 사용자가 허용된 설정 위치에 등록한 `mcpServers` 항목 중 읽기 전용(`annotations.readOnlyHint=true`,
//!   `destructiveHint!=true`) 도구만 코파일럿 에이전트 루프에 노출한다.
//! - WebView는 실행 명령·인자·파일 경로를 넘기지 않는다. 서버 식별자는 설정 항목의 해시이고 실제 실행은
//!   설정 파일에서 다시 해석한다. 셸을 거치지 않고 `Command`에 명령과 인자를 직접 전달한다.
//! - stdio 메시지는 줄 단위 JSON-RPC 2.0, 응답 줄 크기 2 MiB 상한, 서버별 도구 32개·전체 32개 상한,
//!   초기화·목록·호출 시간 상한을 둔다. 연결 실패·미등록 서버·비읽기 도구는 오류로 끝내고 기존 동작으로
//!   폴백한다.

use std::io::{self, BufRead, BufReader, Write};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, SyncSender};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

use serde::Serialize;
use serde_json::{json, Value};

pub const MCP_CLIENT_PROTOCOL_VERSION: &str = "2025-03-26";
pub const MAX_CLIENT_SERVERS: usize = 8;
pub const MAX_CLIENT_TOOLS_PER_SERVER: usize = 32;
pub const MAX_CLIENT_TOOLS_TOTAL: usize = 32;
pub const MAX_CLIENT_COMMAND_BYTES: usize = 2_048;
pub const MAX_CLIENT_ARGS: usize = 32;
pub const MAX_CLIENT_ARG_BYTES: usize = 2_048;
pub const MAX_CLIENT_ARGS_TOTAL_BYTES: usize = 8_192;
pub const MAX_CLIENT_ENV_ENTRIES: usize = 32;
pub const MAX_CLIENT_ENV_KEY_BYTES: usize = 128;
pub const MAX_CLIENT_ENV_VALUE_BYTES: usize = 4_096;
pub const MAX_CLIENT_ENV_TOTAL_BYTES: usize = 16_384;
pub const MAX_CLIENT_TOOL_NAME_CHARS: usize = 128;
pub const MAX_CLIENT_TOOL_DESCRIPTION_BYTES: usize = 1_024;
pub const MAX_CLIENT_TOOL_SCHEMA_BYTES: usize = 16 * 1024;
pub const MAX_CLIENT_ARGUMENTS_BYTES: usize = 64 * 1024;
pub const MAX_CLIENT_RESULT_BYTES: usize = 64 * 1024;
pub const MAX_CLIENT_RPC_LINE_BYTES: usize = 2 * 1024 * 1024;
pub const MAX_CLIENT_JSON_DEPTH: usize = 16;
pub const MAX_CLIENT_JSON_NODES: usize = 4_096;
const LIST_TIMEOUT: Duration = Duration::from_secs(5);
const CALL_TIMEOUT: Duration = Duration::from_secs(12);
const MAX_ERROR_BYTES: usize = 240;
/// 앱 자체 MCP 서버 등록 항목은 코파일럿 내장 읽기 도구와 중복이므로 로컬 클라이언트 대상에서 뺀다.
pub const SELF_MCP_SERVER_NAME: &str = "consorsoffice";

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LocalMcpServer {
    pub target_id: String,
    pub id: String,
    pub label: String,
    pub command: String,
    pub args: Vec<String>,
    pub env: Vec<(String, String)>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct McpClientServerStatus {
    pub id: String,
    pub label: String,
    pub connected: bool,
    pub tool_count: usize,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct McpClientToolInfo {
    /// 모델 function calling에 노출하는 이름(`mcp__<서버해시>__<도구>`).
    pub name: String,
    pub server_id: String,
    pub server_name: String,
    pub tool_name: String,
    pub title: String,
    pub description: String,
    pub input_schema: Value,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct McpClientSnapshot {
    pub status: &'static str,
    pub servers: Vec<McpClientServerStatus>,
    pub tools: Vec<McpClientToolInfo>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct McpClientCallResult {
    pub text: String,
    pub is_error: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct RawMcpTool {
    name: String,
    title: String,
    description: String,
    input_schema: Value,
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct PreparedTool {
    name: String,
    raw_name: String,
    title: String,
    description: String,
    input_schema: Value,
}

fn fnv1a64(parts: &[&[u8]]) -> u64 {
    let mut hash = 0xcbf2_9ce4_8422_2325u64;
    for part in parts {
        for &byte in *part {
            hash ^= u64::from(byte);
            hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
        }
    }
    hash
}

fn has_control_or_nul(text: &str) -> bool {
    text.chars().any(|c| c == '\0' || c.is_control())
}

fn clip_utf8_bytes(text: &str, max_bytes: usize) -> String {
    if text.len() <= max_bytes {
        return text.to_string();
    }
    let mut used = 0usize;
    let mut out = String::with_capacity(max_bytes);
    for ch in text.chars() {
        let len = ch.len_utf8();
        if used + len > max_bytes {
            break;
        }
        out.push(ch);
        used += len;
    }
    out
}

fn validate_json_bounds(value: &Value, max_depth: usize, max_nodes: usize) -> bool {
    fn walk(
        value: &Value,
        depth: usize,
        nodes: &mut usize,
        max_depth: usize,
        max_nodes: usize,
    ) -> bool {
        if depth > max_depth {
            return false;
        }
        *nodes = nodes.saturating_add(1);
        if *nodes > max_nodes {
            return false;
        }
        match value {
            Value::Array(items) => items
                .iter()
                .all(|item| walk(item, depth + 1, nodes, max_depth, max_nodes)),
            Value::Object(obj) => obj
                .values()
                .all(|item| walk(item, depth + 1, nodes, max_depth, max_nodes)),
            _ => true,
        }
    }
    let mut nodes = 0usize;
    walk(value, 0, &mut nodes, max_depth, max_nodes)
}

/// 설정 문서의 `mcpServers`에서 로컬 stdio 서버 항목을 해석한다. 잘못된 항목은 건너뛰어 기존 동작으로 폴백한다.
pub fn parse_local_servers(target_id: &str, doc: &Value) -> Vec<LocalMcpServer> {
    let Some(servers) = doc.get("mcpServers").and_then(Value::as_object) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for (name, entry) in servers {
        if out.len() >= MAX_CLIENT_SERVERS {
            break;
        }
        let name = name.trim();
        if name.is_empty()
            || name == SELF_MCP_SERVER_NAME
            || name.len() > 128
            || has_control_or_nul(name)
        {
            continue;
        }
        let Some(obj) = entry.as_object() else {
            continue;
        };
        let Some(command) = obj.get("command").and_then(Value::as_str).map(str::trim) else {
            continue;
        };
        if command.is_empty()
            || command.len() > MAX_CLIENT_COMMAND_BYTES
            || has_control_or_nul(command)
        {
            continue;
        }
        let mut args = Vec::new();
        let mut args_total = 0usize;
        let mut args_ok = true;
        match obj.get("args") {
            None | Some(Value::Null) => {}
            Some(Value::Array(items)) if items.len() <= MAX_CLIENT_ARGS => {
                for item in items {
                    let Some(raw) = item.as_str() else {
                        args_ok = false;
                        break;
                    };
                    let value = raw.trim_end_matches('\0');
                    if raw.contains('\0')
                        || raw.len() > MAX_CLIENT_ARG_BYTES
                        || args_total + raw.len() > MAX_CLIENT_ARGS_TOTAL_BYTES
                    {
                        args_ok = false;
                        break;
                    }
                    args_total += raw.len();
                    args.push(value.to_string());
                }
            }
            _ => args_ok = false,
        }
        if !args_ok {
            continue;
        }
        let mut env = Vec::new();
        let mut env_total = 0usize;
        let mut env_ok = true;
        match obj.get("env") {
            None | Some(Value::Null) => {}
            Some(Value::Object(map)) if map.len() <= MAX_CLIENT_ENV_ENTRIES => {
                for (key, val) in map {
                    let Some(value) = val.as_str() else {
                        env_ok = false;
                        break;
                    };
                    if key.is_empty()
                        || key.len() > MAX_CLIENT_ENV_KEY_BYTES
                        || key.contains('=')
                        || has_control_or_nul(key)
                        || value.len() > MAX_CLIENT_ENV_VALUE_BYTES
                        || value.contains('\0')
                        || env_total + key.len() + value.len() > MAX_CLIENT_ENV_TOTAL_BYTES
                    {
                        env_ok = false;
                        break;
                    }
                    env_total += key.len() + value.len();
                    env.push((key.clone(), value.to_string()));
                }
            }
            _ => env_ok = false,
        }
        if !env_ok {
            continue;
        }
        let id = format!(
            "{:012x}",
            fnv1a64(&[target_id.as_bytes(), b"\0", name.as_bytes()]) & 0x0000_ffff_ffff_ffff
        );
        if out.iter().any(|s: &LocalMcpServer| s.id == id) {
            continue;
        }
        out.push(LocalMcpServer {
            target_id: target_id.to_string(),
            id,
            label: name.to_string(),
            command: command.to_string(),
            args,
            env,
        });
    }
    out
}

pub fn collect_local_servers(documents: &[(&str, &Value)]) -> Vec<LocalMcpServer> {
    let mut out = Vec::new();
    for (target_id, doc) in documents {
        for server in parse_local_servers(target_id, doc) {
            if out.len() < MAX_CLIENT_SERVERS {
                out.push(server);
            }
        }
    }
    out
}

fn sanitize_exposed_tool_name(server_id: &str, tool_name: &str) -> String {
    let prefix = format!("mcp__{server_id}__");
    let max_body = 64usize.saturating_sub(prefix.len());
    let mut body: String = tool_name
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '_' || c == '-' {
                c
            } else {
                '_'
            }
        })
        .collect();
    if body.is_empty() {
        body.push_str("tool");
    }
    if body.len() > max_body {
        let hash = format!("{:07x}", fnv1a64(&[tool_name.as_bytes()]) & 0x0fff_ffff);
        let keep = max_body.saturating_sub(hash.len() + 1);
        body.truncate(keep);
        body.push('_');
        body.push_str(&hash);
        if body.len() > max_body {
            body.truncate(max_body);
        }
    }
    format!("{prefix}{body}")
}

fn parse_tools_list_result(result: &Value) -> Result<Vec<RawMcpTool>, String> {
    let Some(tools) = result.get("tools").and_then(Value::as_array) else {
        return Err("MCP 도구 목록 응답에 tools 배열이 없습니다.".to_string());
    };
    let mut out = Vec::new();
    for item in tools {
        if out.len() >= MAX_CLIENT_TOOLS_PER_SERVER {
            break;
        }
        let Some(obj) = item.as_object() else {
            continue;
        };
        let Some(name) = obj.get("name").and_then(Value::as_str).map(str::trim) else {
            continue;
        };
        if name.is_empty()
            || name.chars().count() > MAX_CLIENT_TOOL_NAME_CHARS
            || has_control_or_nul(name)
        {
            continue;
        }
        let annotations = obj.get("annotations").and_then(Value::as_object);
        let Some(annotations) = annotations else {
            continue;
        };
        if annotations.get("readOnlyHint").and_then(Value::as_bool) != Some(true) {
            continue;
        }
        if annotations.get("destructiveHint").and_then(Value::as_bool) == Some(true) {
            continue;
        }
        let description = clip_utf8_bytes(
            obj.get("description").and_then(Value::as_str).unwrap_or(""),
            MAX_CLIENT_TOOL_DESCRIPTION_BYTES,
        );
        let title = clip_utf8_bytes(
            obj.get("title")
                .and_then(Value::as_str)
                .unwrap_or(name)
                .trim(),
            160,
        );
        let schema = obj
            .get("inputSchema")
            .cloned()
            .unwrap_or_else(|| json!({ "type": "object", "properties": {} }));
        if !schema.is_object() || schema.get("type").and_then(Value::as_str) != Some("object") {
            continue;
        }
        if !validate_json_bounds(&schema, MAX_CLIENT_JSON_DEPTH, MAX_CLIENT_JSON_NODES) {
            continue;
        }
        let schema_json = serde_json::to_string(&schema).unwrap_or_default();
        if schema_json.is_empty() || schema_json.len() > MAX_CLIENT_TOOL_SCHEMA_BYTES {
            continue;
        }
        out.push(RawMcpTool {
            name: name.to_string(),
            title: if title.is_empty() {
                name.to_string()
            } else {
                title
            },
            description,
            input_schema: schema,
        });
    }
    Ok(out)
}

fn prepare_tools(server: &LocalMcpServer, raw: Vec<RawMcpTool>) -> Vec<PreparedTool> {
    let mut out: Vec<PreparedTool> = Vec::new();
    let mut used = std::collections::BTreeSet::new();
    for tool in raw {
        let mut name = sanitize_exposed_tool_name(&server.id, &tool.name);
        if !used.insert(name.clone()) {
            let base = format!("{name}_");
            let room = 64usize.saturating_sub(base.len());
            let mut suffix = 2usize;
            loop {
                let tail = suffix.to_string();
                if tail.len() <= room {
                    let candidate = format!("{base}{tail}");
                    if used.insert(candidate.clone()) {
                        name = candidate;
                        break;
                    }
                }
                suffix += 1;
                if suffix > 9_999 {
                    name.clear();
                    break;
                }
            }
        }
        if name.is_empty() {
            continue;
        }
        out.push(PreparedTool {
            name,
            raw_name: tool.name,
            title: tool.title,
            description: tool.description,
            input_schema: tool.input_schema,
        });
        if out.len() >= MAX_CLIENT_TOOLS_PER_SERVER {
            break;
        }
    }
    out
}

enum ChannelMessage {
    Line(String),
    Error,
}

struct StdioClient {
    child: Child,
    stdin: ChildStdin,
    rx: Receiver<ChannelMessage>,
    reader: Option<JoinHandle<()>>,
    deadline: Instant,
    next_id: u64,
}

impl StdioClient {
    fn spawn(server: &LocalMcpServer, deadline: Instant) -> Result<Self, String> {
        let mut command = Command::new(&server.command);
        command
            .args(&server.args)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        for (key, value) in &server.env {
            command.env(key, value);
        }
        let mut child = command
            .spawn()
            .map_err(|_| "로컬 MCP 서버를 실행하지 못했습니다.".to_string())?;
        let Some(stdin) = child.stdin.take() else {
            let _ = child.kill();
            let _ = child.wait();
            return Err("로컬 MCP 서버 입력 통로를 열지 못했습니다.".to_string());
        };
        let Some(stdout) = child.stdout.take() else {
            let _ = child.kill();
            let _ = child.wait();
            return Err("로컬 MCP 서버 출력 통로를 열지 못했습니다.".to_string());
        };
        let (tx, rx): (SyncSender<ChannelMessage>, Receiver<ChannelMessage>) =
            mpsc::sync_channel(4);
        let reader = thread::spawn(move || {
            let mut reader = BufReader::new(stdout);
            let mut buf = Vec::with_capacity(4096);
            loop {
                buf.clear();
                match read_bounded_line(&mut reader, &mut buf, MAX_CLIENT_RPC_LINE_BYTES) {
                    Ok(true) => {
                        let line = String::from_utf8_lossy(&buf)
                            .trim_end_matches(['\r', '\n'])
                            .to_string();
                        if tx.send(ChannelMessage::Line(line)).is_err() {
                            break;
                        }
                    }
                    Ok(false) => break,
                    Err(_) => {
                        let _ = tx.send(ChannelMessage::Error);
                        break;
                    }
                }
            }
        });
        Ok(Self {
            child,
            stdin,
            rx,
            reader: Some(reader),
            deadline,
            next_id: 1,
        })
    }

    fn send_json(&mut self, value: &Value) -> Result<(), String> {
        let mut bytes = serde_json::to_vec(value)
            .map_err(|_| "MCP 요청을 직렬화하지 못했습니다.".to_string())?;
        if bytes.len() + 1 > MAX_CLIENT_RPC_LINE_BYTES {
            return Err("MCP 요청 크기가 허용 상한을 초과했습니다.".to_string());
        }
        bytes.push(b'\n');
        self.stdin
            .write_all(&bytes)
            .and_then(|_| self.stdin.flush())
            .map_err(|_| "로컬 MCP 서버로 요청을 보내지 못했습니다.".to_string())
    }

    fn notify(&mut self, method: &str, params: Value) -> Result<(), String> {
        self.send_json(&json!({
            "jsonrpc": "2.0",
            "method": method,
            "params": params,
        }))
    }

    fn request(&mut self, method: &str, params: Value) -> Result<Value, String> {
        let id = self.next_id;
        self.next_id = self.next_id.wrapping_add(1);
        self.send_json(&json!({
            "jsonrpc": "2.0",
            "id": id,
            "method": method,
            "params": params,
        }))?;
        loop {
            let remaining = self.deadline.saturating_duration_since(Instant::now());
            if remaining.is_zero() {
                return Err("로컬 MCP 서버 응답 시간이 초과되었습니다.".to_string());
            }
            let line = match self.rx.recv_timeout(remaining) {
                Ok(ChannelMessage::Line(line)) => line,
                Ok(ChannelMessage::Error) => {
                    return Err("로컬 MCP 서버 응답을 읽지 못했습니다.".to_string());
                }
                Err(RecvTimeoutError::Timeout) => {
                    return Err("로컬 MCP 서버 응답 시간이 초과되었습니다.".to_string());
                }
                Err(RecvTimeoutError::Disconnected) => {
                    return Err("로컬 MCP 서버 연결이 끊어졌습니다.".to_string());
                }
            };
            if line.trim().is_empty() {
                continue;
            }
            let Ok(msg) = serde_json::from_str::<Value>(&line) else {
                return Err("로컬 MCP 서버 응답 형식이 올바르지 않습니다.".to_string());
            };
            let Some(obj) = msg.as_object() else {
                return Err("로컬 MCP 서버 응답 형식이 올바르지 않습니다.".to_string());
            };
            let same_id = obj.get("id").and_then(Value::as_u64) == Some(id);
            if !same_id {
                continue;
            }
            if let Some(err) = obj.get("error") {
                let message = err
                    .get("message")
                    .and_then(Value::as_str)
                    .map(|m| clip_utf8_bytes(m, MAX_ERROR_BYTES))
                    .filter(|m| !m.is_empty())
                    .unwrap_or_else(|| "알 수 없는 오류".to_string());
                return Err(format!("로컬 MCP 서버 오류: {message}"));
            }
            return obj
                .get("result")
                .cloned()
                .ok_or_else(|| "로컬 MCP 서버 응답에 result가 없습니다.".to_string());
        }
    }

    fn initialize(&mut self) -> Result<(), String> {
        let result = self.request(
            "initialize",
            json!({
                "protocolVersion": MCP_CLIENT_PROTOCOL_VERSION,
                "capabilities": {},
                "clientInfo": {
                    "name": "consorsoffice",
                    "version": env!("CARGO_PKG_VERSION"),
                },
            }),
        )?;
        let version = result
            .get("protocolVersion")
            .and_then(Value::as_str)
            .unwrap_or("");
        if !matches!(version, "2025-03-26" | "2024-11-05") {
            return Err("로컬 MCP 서버 프로토콜 버전을 확인하지 못했습니다.".to_string());
        }
        self.notify("notifications/initialized", json!({}))
    }

    fn list_tools(&mut self) -> Result<Vec<RawMcpTool>, String> {
        let result = self.request("tools/list", json!({}))?;
        parse_tools_list_result(&result)
    }

    fn call_tool(&mut self, tool_name: &str, arguments: &Value) -> Result<Value, String> {
        self.request(
            "tools/call",
            json!({
                "name": tool_name,
                "arguments": arguments,
            }),
        )
    }
}

impl Drop for StdioClient {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
        if let Some(reader) = self.reader.take() {
            let _ = reader.join();
        }
    }
}

fn read_bounded_line<R: BufRead>(
    reader: &mut R,
    out: &mut Vec<u8>,
    max_bytes: usize,
) -> io::Result<bool> {
    let mut overflowed = false;
    loop {
        let available = match reader.fill_buf() {
            Ok(buf) => buf,
            Err(err) if err.kind() == io::ErrorKind::Interrupted => continue,
            Err(err) => return Err(err),
        };
        if available.is_empty() {
            return if overflowed {
                Err(io::Error::new(io::ErrorKind::InvalidData, "line too long"))
            } else {
                Ok(!out.is_empty())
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
            return if overflowed {
                Err(io::Error::new(io::ErrorKind::InvalidData, "line too long"))
            } else {
                Ok(true)
            };
        }
    }
}

fn discover_server_tools(server: &LocalMcpServer) -> Result<Vec<RawMcpTool>, String> {
    let deadline = Instant::now() + LIST_TIMEOUT;
    let mut client = StdioClient::spawn(server, deadline)?;
    client.initialize()?;
    client.list_tools()
}

pub fn discover_local_mcp_tools(documents: &[(&str, &Value)]) -> McpClientSnapshot {
    let servers = collect_local_servers(documents);
    let handles: Vec<_> = servers
        .iter()
        .map(|server| {
            let server = server.clone();
            thread::spawn(move || discover_server_tools(&server))
        })
        .collect();
    let mut server_statuses = Vec::with_capacity(servers.len());
    let mut tools = Vec::new();
    let mut raw_by_index: Vec<(usize, Vec<RawMcpTool>)> = Vec::new();
    for (idx, handle) in handles.into_iter().enumerate() {
        let server = &servers[idx];
        let result = handle
            .join()
            .unwrap_or_else(|_| Err("로컬 MCP 작업이 중단되었습니다.".to_string()));
        match result {
            Ok(raw) => {
                server_statuses.push(McpClientServerStatus {
                    id: server.id.clone(),
                    label: server.label.clone(),
                    connected: true,
                    tool_count: raw.len(),
                });
                raw_by_index.push((idx, raw));
            }
            Err(_) => {
                server_statuses.push(McpClientServerStatus {
                    id: server.id.clone(),
                    label: server.label.clone(),
                    connected: false,
                    tool_count: 0,
                });
            }
        }
    }
    for (idx, raw) in raw_by_index {
        let server = &servers[idx];
        for tool in prepare_tools(server, raw) {
            if tools.len() >= MAX_CLIENT_TOOLS_TOTAL {
                break;
            }
            tools.push(McpClientToolInfo {
                name: tool.name,
                server_id: server.id.clone(),
                server_name: server.label.clone(),
                tool_name: tool.raw_name,
                title: tool.title,
                description: tool.description,
                input_schema: tool.input_schema,
            });
        }
        if tools.len() >= MAX_CLIENT_TOOLS_TOTAL {
            break;
        }
    }
    McpClientSnapshot {
        status: "ok",
        servers: server_statuses,
        tools,
    }
}

pub fn call_local_mcp_tool(
    documents: &[(&str, &Value)],
    server_id: &str,
    tool_name: &str,
    arguments: &Value,
) -> Result<McpClientCallResult, String> {
    let servers = collect_local_servers(documents);
    let Some(server) = servers.iter().find(|s| s.id == server_id) else {
        return Err("등록된 로컬 MCP 서버를 찾을 수 없습니다.".to_string());
    };
    let tool_name = tool_name.trim();
    if tool_name.is_empty()
        || tool_name.chars().count() > MAX_CLIENT_TOOL_NAME_CHARS
        || has_control_or_nul(tool_name)
    {
        return Err("로컬 MCP 도구 이름이 올바르지 않습니다.".to_string());
    }
    if !arguments.is_object() {
        return Err("로컬 MCP 도구 인자는 JSON 객체여야 합니다.".to_string());
    }
    if !validate_json_bounds(arguments, MAX_CLIENT_JSON_DEPTH, MAX_CLIENT_JSON_NODES) {
        return Err("로컬 MCP 도구 인자 구조가 허용 상한을 초과했습니다.".to_string());
    }
    let arg_bytes = serde_json::to_vec(arguments)
        .map_err(|_| "로컬 MCP 도구 인자를 직렬화하지 못했습니다.".to_string())?;
    if arg_bytes.len() > MAX_CLIENT_ARGUMENTS_BYTES {
        return Err("로컬 MCP 도구 인자 크기가 허용 상한을 초과했습니다.".to_string());
    }
    let deadline = Instant::now() + CALL_TIMEOUT;
    let mut client = StdioClient::spawn(server, deadline)?;
    client.initialize()?;
    let raw_tools = client.list_tools()?;
    let Some(raw_tool) = raw_tools.into_iter().find(|t| t.name == tool_name) else {
        return Err("읽기 전용으로 등록된 로컬 MCP 도구를 찾을 수 없습니다.".to_string());
    };
    let _ = raw_tool;
    let result = client.call_tool(tool_name, arguments)?;
    let is_error = result
        .get("isError")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let mut text_parts: Vec<String> = Vec::new();
    if let Some(content) = result.get("content").and_then(Value::as_array) {
        for item in content {
            let Some(obj) = item.as_object() else {
                continue;
            };
            if obj.get("type").and_then(Value::as_str) == Some("text") {
                if let Some(text) = obj.get("text").and_then(Value::as_str) {
                    text_parts.push(text.to_string());
                    if text_parts.iter().map(String::len).sum::<usize>() > MAX_CLIENT_RESULT_BYTES {
                        break;
                    }
                }
            }
        }
    }
    if text_parts.is_empty() {
        if let Some(structured) = result.get("structuredContent") {
            if !structured.is_null() {
                if let Ok(serialized) = serde_json::to_string(structured) {
                    text_parts.push(serialized);
                }
            }
        }
    }
    let joined = text_parts.join("\n");
    let text = if joined.len() > MAX_CLIENT_RESULT_BYTES {
        format!(
            "{}\n[결과가 길어 일부 생략됨]",
            clip_utf8_bytes(&joined, MAX_CLIENT_RESULT_BYTES)
        )
    } else if joined.is_empty() && is_error {
        "로컬 MCP 도구가 오류를 반환했습니다.".to_string()
    } else {
        joined
    };
    Ok(McpClientCallResult { text, is_error })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[cfg(unix)]
    use std::fs;
    #[cfg(unix)]
    use std::path::{Path, PathBuf};
    #[cfg(unix)]
    use std::time::{SystemTime, UNIX_EPOCH};

    #[cfg(unix)]
    fn temp_dir(tag: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!(
            "consorsoffice-mcp-client-{tag}-{}-{nanos}",
            std::process::id()
        ));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn config_doc(servers: Value) -> Value {
        json!({ "mcpServers": servers })
    }

    #[test]
    fn parse_local_servers_skips_self_invalid_and_out_of_bound_entries() {
        let doc = config_doc(json!({
            "consorsoffice": { "command": "self", "args": ["--mcp"] },
            "search": {
                "command": "node",
                "args": ["server.js", "--stdio"],
                "env": { "LOCAL_MODE": "1" },
                "unrelated": true
            },
            "bad-empty": { "command": "  " },
            "bad-args": { "command": "node", "args": [1, 2] },
            "bad-env": { "command": "node", "env": { "BAD": 7 } },
            "remote": { "url": "http://127.0.0.1:9/mcp" }
        }));
        let servers = parse_local_servers("app_mcp_profile", &doc);
        assert_eq!(servers.len(), 1);
        assert_eq!(servers[0].label, "search");
        assert_eq!(servers[0].command, "node");
        assert_eq!(servers[0].args, vec!["server.js", "--stdio"]);
        assert_eq!(
            servers[0].env,
            vec![("LOCAL_MODE".to_string(), "1".to_string())]
        );
        assert_eq!(servers[0].id.len(), 12);

        let mut many = serde_json::Map::new();
        for i in 0..(MAX_CLIENT_SERVERS + 4) {
            many.insert(
                format!("s{i}"),
                json!({ "command": "sh", "args": ["-c", "true"] }),
            );
        }
        let capped = parse_local_servers("user_mcp_config", &json!({ "mcpServers": many }));
        assert_eq!(capped.len(), MAX_CLIENT_SERVERS);
    }

    #[test]
    fn parse_tool_list_only_allows_explicit_read_only_non_destructive_tools() {
        let result = json!({
            "tools": [
                {
                    "name": "search.notes",
                    "title": "노트 검색",
                    "description": "노트에서 찾습니다.",
                    "inputSchema": {
                        "type": "object",
                        "properties": { "query": { "type": "string" } },
                        "required": ["query"],
                        "additionalProperties": false
                    },
                    "annotations": { "readOnlyHint": true }
                },
                {
                    "name": "write.note",
                    "description": "쓰기 도구",
                    "inputSchema": { "type": "object" },
                    "annotations": { "readOnlyHint": false }
                },
                {
                    "name": "delete.note",
                    "description": "파괴 도구",
                    "inputSchema": { "type": "object" },
                    "annotations": { "readOnlyHint": true, "destructiveHint": true }
                },
                {
                    "name": "unannotated",
                    "description": "주석 없음",
                    "inputSchema": { "type": "object" }
                },
                {
                    "name": "bad-schema",
                    "inputSchema": { "type": "string" },
                    "annotations": { "readOnlyHint": true }
                }
            ]
        });
        let tools = parse_tools_list_result(&result).unwrap();
        assert_eq!(tools.len(), 1);
        assert_eq!(tools[0].name, "search.notes");
        assert_eq!(tools[0].title, "노트 검색");

        let server = LocalMcpServer {
            target_id: "app_mcp_profile".to_string(),
            id: "0123456789ab".to_string(),
            label: "notes".to_string(),
            command: "node".to_string(),
            args: vec![],
            env: vec![],
        };
        let prepared = prepare_tools(&server, tools);
        assert_eq!(prepared[0].name, "mcp__0123456789ab__search_notes");
        assert!(prepared[0].name.len() <= 64);
    }

    #[test]
    fn json_bounds_reject_deep_or_large_arguments() {
        let deep = json!({ "a": { "b": { "c": 1 } } });
        assert!(validate_json_bounds(&deep, 3, 100));
        assert!(!validate_json_bounds(&deep, 2, 100));
        let mut arr = json!([]);
        for _ in 0..80 {
            arr = json!([arr]);
        }
        assert!(!validate_json_bounds(
            &arr,
            MAX_CLIENT_JSON_DEPTH,
            MAX_CLIENT_JSON_NODES
        ));
    }

    #[cfg(unix)]
    fn write_fake_server(dir: &Path, mode: &str) -> PathBuf {
        let script = dir.join("fake-mcp-server.sh");
        let body = match mode {
            "readonly" => r#"#!/bin/sh
while IFS= read -r line; do
  case "$line" in
    *'"method":"initialize"'*)
      printf '%s\n' '{"jsonrpc":"2.0","id":1,"result":{"protocolVersion":"2025-03-26","capabilities":{"tools":{}},"serverInfo":{"name":"fake","version":"1"}}}'
      ;;
    *'"method":"tools/list"'*)
      printf '%s\n' '{"jsonrpc":"2.0","id":2,"result":{"tools":[{"name":"lookup","title":"조회","description":"테스트 조회","inputSchema":{"type":"object","properties":{"q":{"type":"string"}},"required":["q"]},"annotations":{"readOnlyHint":true}},{"name":"mutate","description":"쓰기","inputSchema":{"type":"object"},"annotations":{"readOnlyHint":false}}]}}'
      ;;
    *'"method":"tools/call"'*)
      printf '%s\n' '{"jsonrpc":"2.0","id":3,"result":{"content":[{"type":"text","text":"조회 결과 OK"}],"isError":false}}'
      ;;
  esac
done
"#
            .to_string(),
            "error" => r#"#!/bin/sh
while IFS= read -r line; do
  case "$line" in
    *'"method":"initialize"'*)
      printf '%s\n' '{"jsonrpc":"2.0","id":1,"result":{"protocolVersion":"2025-03-26","capabilities":{"tools":{}},"serverInfo":{"name":"fake","version":"1"}}}'
      ;;
    *'"method":"tools/list"'*)
      printf '%s\n' '{"jsonrpc":"2.0","id":2,"result":{"tools":[{"name":"lookup","description":"오류 도구","inputSchema":{"type":"object"},"annotations":{"readOnlyHint":true}}]}}'
      ;;
    *'"method":"tools/call"'*)
      printf '%s\n' '{"jsonrpc":"2.0","id":3,"result":{"content":[{"type":"text","text":"도구 오류 메시지"}],"isError":true}}'
      ;;
  esac
done
"#
            .to_string(),
            "broken" => "#!/bin/sh\nexit 1\n".to_string(),
            _ => "#!/bin/sh\nsleep 30\n".to_string(),
        };
        fs::write(&script, body).unwrap();
        use std::os::unix::fs::PermissionsExt;
        let mut perms = fs::metadata(&script).unwrap().permissions();
        perms.set_mode(0o755);
        fs::set_permissions(&script, perms).unwrap();
        script
    }

    #[cfg(unix)]
    #[test]
    fn local_mcp_client_discovers_and_calls_read_only_tool_and_blocks_other_tools() {
        let dir = temp_dir("fake-server");
        let script = write_fake_server(&dir, "readonly");
        let doc = config_doc(json!({
            "fake": { "command": script.to_str().unwrap(), "args": [] }
        }));
        let docs = [("app_mcp_profile", &doc)];
        let snapshot = discover_local_mcp_tools(&docs);
        assert_eq!(snapshot.status, "ok");
        assert_eq!(snapshot.servers.len(), 1);
        assert!(snapshot.servers[0].connected);
        assert_eq!(snapshot.servers[0].tool_count, 1);
        assert_eq!(snapshot.tools.len(), 1);
        let tool = &snapshot.tools[0];
        assert_eq!(tool.tool_name, "lookup");
        assert!(tool.name.starts_with("mcp__"));
        assert!(tool.name.ends_with("__lookup"));
        let server_id = tool.server_id.clone();

        let ok = call_local_mcp_tool(&docs, &server_id, "lookup", &json!({ "q": "한글" })).unwrap();
        assert_eq!(ok.text, "조회 결과 OK");
        assert!(!ok.is_error);

        let blocked = call_local_mcp_tool(&docs, &server_id, "mutate", &json!({})).unwrap_err();
        assert!(blocked.contains("읽기 전용"));

        let missing = call_local_mcp_tool(&docs, "000000000000", "lookup", &json!({})).unwrap_err();
        assert!(missing.contains("찾을 수 없습니다"));

        let non_object =
            call_local_mcp_tool(&docs, &server_id, "lookup", &json!([1, 2])).unwrap_err();
        assert!(non_object.contains("JSON 객체"));

        let _ = fs::remove_dir_all(&dir);
    }

    #[cfg(unix)]
    #[test]
    fn local_mcp_client_reports_tool_error_and_falls_back_on_broken_server() {
        let dir = temp_dir("fake-error");
        let script = write_fake_server(&dir, "error");
        let doc = config_doc(json!({
            "fake": { "command": script.to_str().unwrap() }
        }));
        let docs = [("app_mcp_profile", &doc)];
        let snapshot = discover_local_mcp_tools(&docs);
        assert_eq!(snapshot.tools.len(), 1);
        let res =
            call_local_mcp_tool(&docs, &snapshot.tools[0].server_id, "lookup", &json!({})).unwrap();
        assert_eq!(res.text, "도구 오류 메시지");
        assert!(res.is_error);

        let broken_script = write_fake_server(&dir, "broken");
        let broken_doc = config_doc(json!({
            "broken": { "command": broken_script.to_str().unwrap() }
        }));
        let broken_docs = [("app_mcp_profile", &broken_doc)];
        let broken = discover_local_mcp_tools(&broken_docs);
        assert_eq!(broken.status, "ok");
        assert_eq!(broken.tools.len(), 0);
        assert_eq!(broken.servers.len(), 1);
        assert!(!broken.servers[0].connected);
        let broken_call =
            call_local_mcp_tool(&broken_docs, &broken.servers[0].id, "lookup", &json!({}));
        assert!(broken_call.is_err() && !broken_call.unwrap_err().is_empty());

        let _ = fs::remove_dir_all(&dir);
    }
}
