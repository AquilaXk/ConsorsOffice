//! 참조 구현: microsoft/FreeHand (MIT License, Copyright (c) Microsoft Corporation),
//! 커밋 `67a968330f376e5b3791e2778caf27cd908c5781`,
//! `src/freehand/runtime/providers.py:131-143, 1110-1181, 1585-1600` (`check_json_reply`, `Chat.read_stream` 및 Anthropic 종료 신호·refusal·length 검사).
//!
//! OpenAI·Anthropic·Google Gemini 공식 스트리밍 명세 기반 SSE/JSON 배열 증분 파서 및 도구 호출 조립기.

use consorsoffice_formats::{ConsorsOfficeError, StrictJsonValue};

use super::providers::{extract_provider_completion_full, CompletionExtract};
use super::schema::{synthesize_completion_from_tools, NativeToolArguments, NativeToolInvocation};
use super::sse::{SseMessage, SseParser};
use super::stream_reply::{PlainJsonGuard, ReplyPrefixScanner};
use super::types::{
    sanitize_tool_id_value, ProviderKind, MAX_LLM_RESPONSE_BYTES, MAX_LLM_STREAM_BYTES,
    MAX_LLM_TOOL_CALLS,
};
use super::usage::TokenUsage;
use super::wire_error::{mask_secrets, ChunkSinkAction};

/// Anthropic `content_block` 인덱스의 프로토콜 안전 상한(thinking/text/tool_use 블록이 섞여도 도구 슬롯이 밀리지 않도록).
const MAX_ANTHROPIC_CONTENT_BLOCKS: usize = 256;

#[derive(Debug)]
pub struct StreamOutcome {
    pub content: String,
    pub reasoning: String,
    pub usage: Option<TokenUsage>,
    pub truncated: bool,
}

impl From<CompletionExtract> for StreamOutcome {
    fn from(ext: CompletionExtract) -> Self {
        Self {
            content: ext.content,
            reasoning: ext.reasoning,
            usage: ext.usage,
            truncated: ext.truncated,
        }
    }
}

#[derive(Debug)]
pub enum StreamFinishError {
    /// 종료 신호 없이 스트림이 끊겼거나 JSON 배열이 닫히지 않았다(`seq == 0`이면 재시도 가능).
    Interrupted(String),
    /// 거부(`refusal`/`content_filter`), 인자 JSON 손상, 프로토콜/상한 위반 등 재시도 불가 오류.
    Fatal(ConsorsOfficeError),
}

impl StreamFinishError {
    pub fn into_consorsoffice_error(self) -> ConsorsOfficeError {
        match self {
            Self::Interrupted(msg) => ConsorsOfficeError::InvalidArgument(msg),
            Self::Fatal(err) => err,
        }
    }
}

#[derive(Debug, PartialEq, Eq)]
enum StreamAtom {
    Usage(TokenUsage),
    Text(String),
    Thinking(String),
    ToolStart {
        slot: usize,
        id: Option<String>,
        name: String,
    },
    ToolArgs {
        slot: usize,
        fragment: String,
    },
    FullToolCall {
        id: Option<String>,
        name: String,
        arguments: StrictJsonValue,
    },
    FinishReason(String),
    Done,
    MessageStop,
    Refusal(String),
    Error(String),
}

struct StreamFrame {
    atoms: Vec<StreamAtom>,
    has_stop: bool,
    is_keepalive: bool,
}

impl StreamFrame {
    fn from_atoms(atoms: Vec<StreamAtom>, is_keepalive: bool) -> Self {
        let has_stop = atoms
            .iter()
            .any(|a| matches!(a, StreamAtom::Error(_) | StreamAtom::Refusal(_)));
        Self {
            atoms,
            has_stop,
            is_keepalive,
        }
    }
}

fn decode_frame(
    kind: ProviderKind,
    event_name: &str,
    root: &[(String, StrictJsonValue)],
) -> StreamFrame {
    let mut atoms = Vec::with_capacity(4);
    let ev_type = StrictJsonValue::get_str(root, "type").unwrap_or(event_name);
    if matches!(ev_type, "ping" | "keepalive") {
        return StreamFrame::from_atoms(atoms, true);
    }
    if let Some(err) = StrictJsonValue::get_field(root, "error") {
        let msg = err
            .as_object()
            .and_then(|o| StrictJsonValue::get_str(o, "message"))
            .or_else(|| err.as_str())
            .unwrap_or("모델 서버가 스트림 오류를 알렸습니다.");
        atoms.push(StreamAtom::Error(mask_secrets(msg)));
        return StreamFrame::from_atoms(atoms, false);
    }
    if let Some(usage) = super::usage::extract_usage_from_root(kind, root) {
        atoms.push(StreamAtom::Usage(usage));
    }
    match kind {
        ProviderKind::Anthropic => parse_anthropic_atoms(root, event_name, &mut atoms),
        ProviderKind::Google => parse_gemini_atoms(root, &mut atoms),
        _ => parse_openai_atoms(root, &mut atoms),
    }
    StreamFrame::from_atoms(atoms, false)
}

fn parse_sse_frame(kind: ProviderKind, event: &SseMessage) -> Option<StreamFrame> {
    if event.data.trim() == "[DONE]" {
        return Some(StreamFrame::from_atoms(vec![StreamAtom::Done], false));
    }
    let parsed = StrictJsonValue::parse(&event.data).ok()?;
    let root = parsed.as_object()?;
    Some(decode_frame(kind, event.event.as_str(), root))
}

fn parse_openai_atoms(root: &[(String, StrictJsonValue)], atoms: &mut Vec<StreamAtom>) {
    let Some(first_choice) = StrictJsonValue::get_field(root, "choices")
        .and_then(StrictJsonValue::as_array)
        .and_then(|arr| arr.first())
        .and_then(StrictJsonValue::as_object)
    else {
        return;
    };
    if let Some(fr) =
        StrictJsonValue::get_str(first_choice, "finish_reason").filter(|s| !s.is_empty())
    {
        if fr == "content_filter" {
            atoms.push(StreamAtom::Refusal("content_filter".to_string()));
        }
        atoms.push(StreamAtom::FinishReason(fr.to_string()));
    }
    let Some(payload) = StrictJsonValue::get_field(first_choice, "delta")
        .or_else(|| StrictJsonValue::get_field(first_choice, "message"))
        .and_then(StrictJsonValue::as_object)
    else {
        return;
    };
    if let Some(refusal) = StrictJsonValue::get_str(payload, "refusal").filter(|s| !s.is_empty()) {
        atoms.push(StreamAtom::Refusal(refusal.to_string()));
        return;
    }
    if let Some(text) = StrictJsonValue::get_str(payload, "content").filter(|s| !s.is_empty()) {
        atoms.push(StreamAtom::Text(text.to_string()));
    }
    if let Some(thought) = StrictJsonValue::get_str(payload, "reasoning_content")
        .or_else(|| StrictJsonValue::get_str(payload, "reasoning"))
        .filter(|s| !s.is_empty())
    {
        atoms.push(StreamAtom::Thinking(thought.to_string()));
    }
    if let Some(calls) =
        StrictJsonValue::get_field(payload, "tool_calls").and_then(StrictJsonValue::as_array)
    {
        for entry in calls.iter().filter_map(StrictJsonValue::as_object) {
            let slot = StrictJsonValue::get_field(entry, "index")
                .and_then(StrictJsonValue::as_u64)
                .and_then(|n| usize::try_from(n).ok())
                .unwrap_or(0);
            if slot >= MAX_LLM_TOOL_CALLS {
                continue;
            }
            let id = StrictJsonValue::get_str(entry, "id").and_then(sanitize_tool_id_value);
            let Some(fn_obj) =
                StrictJsonValue::get_field(entry, "function").and_then(StrictJsonValue::as_object)
            else {
                continue;
            };
            if let Some(name) = StrictJsonValue::get_str(fn_obj, "name") {
                atoms.push(StreamAtom::ToolStart {
                    slot,
                    id,
                    name: name.to_string(),
                });
            }
            if let Some(piece) =
                StrictJsonValue::get_str(fn_obj, "arguments").filter(|s| !s.is_empty())
            {
                atoms.push(StreamAtom::ToolArgs {
                    slot,
                    fragment: piece.to_string(),
                });
            }
        }
    }
}

fn parse_anthropic_atoms(
    root: &[(String, StrictJsonValue)],
    event_name: &str,
    atoms: &mut Vec<StreamAtom>,
) {
    let ev_type = StrictJsonValue::get_str(root, "type").unwrap_or(event_name);
    let block_idx = StrictJsonValue::get_field(root, "index")
        .and_then(StrictJsonValue::as_u64)
        .and_then(|n| usize::try_from(n).ok())
        .unwrap_or(0);
    match ev_type {
        "message_stop" => {
            atoms.push(StreamAtom::MessageStop);
        }
        "message_delta" => {
            if let Some(stop_reason) = StrictJsonValue::get_field(root, "delta")
                .and_then(StrictJsonValue::as_object)
                .and_then(|d| StrictJsonValue::get_str(d, "stop_reason"))
                .filter(|s| !s.is_empty())
            {
                if stop_reason == "refusal" {
                    atoms.push(StreamAtom::Refusal("refusal".to_string()));
                }
                atoms.push(StreamAtom::FinishReason(stop_reason.to_string()));
            }
        }
        "content_block_start" if block_idx < MAX_ANTHROPIC_CONTENT_BLOCKS => {
            let Some(block) = StrictJsonValue::get_field(root, "content_block")
                .and_then(StrictJsonValue::as_object)
            else {
                return;
            };
            if StrictJsonValue::get_str(block, "type") == Some("tool_use") {
                if let Some(name) = StrictJsonValue::get_str(block, "name") {
                    let id = StrictJsonValue::get_str(block, "id").and_then(sanitize_tool_id_value);
                    atoms.push(StreamAtom::ToolStart {
                        slot: block_idx,
                        id,
                        name: name.to_string(),
                    });
                }
            }
        }
        "content_block_delta" => {
            let Some(delta) =
                StrictJsonValue::get_field(root, "delta").and_then(StrictJsonValue::as_object)
            else {
                return;
            };
            match StrictJsonValue::get_str(delta, "type").unwrap_or("") {
                "text_delta" => {
                    if let Some(t) =
                        StrictJsonValue::get_str(delta, "text").filter(|s| !s.is_empty())
                    {
                        atoms.push(StreamAtom::Text(t.to_string()));
                    }
                }
                "thinking_delta" => {
                    if let Some(t) =
                        StrictJsonValue::get_str(delta, "thinking").filter(|s| !s.is_empty())
                    {
                        atoms.push(StreamAtom::Thinking(t.to_string()));
                    }
                }
                "input_json_delta" if block_idx < MAX_ANTHROPIC_CONTENT_BLOCKS => {
                    if let Some(piece) =
                        StrictJsonValue::get_str(delta, "partial_json").filter(|s| !s.is_empty())
                    {
                        atoms.push(StreamAtom::ToolArgs {
                            slot: block_idx,
                            fragment: piece.to_string(),
                        });
                    }
                }
                _ => {}
            }
        }
        _ => {}
    }
}

fn parse_gemini_atoms(root: &[(String, StrictJsonValue)], atoms: &mut Vec<StreamAtom>) {
    if let Some(block) = StrictJsonValue::get_field(root, "promptFeedback")
        .and_then(StrictJsonValue::as_object)
        .and_then(|pf| StrictJsonValue::get_str(pf, "blockReason"))
        .filter(|s| !s.is_empty())
    {
        atoms.push(StreamAtom::Refusal(block.to_string()));
        return;
    }
    let Some(cand) = StrictJsonValue::get_field(root, "candidates")
        .and_then(StrictJsonValue::as_array)
        .and_then(|c| c.first())
        .and_then(StrictJsonValue::as_object)
    else {
        return;
    };
    if let Some(fr) = StrictJsonValue::get_str(cand, "finishReason").filter(|s| !s.is_empty()) {
        if matches!(
            fr,
            "SAFETY" | "RECITATION" | "PROHIBITED_CONTENT" | "BLOCKLIST" | "SPII" | "IMAGE_SAFETY"
        ) {
            atoms.push(StreamAtom::Refusal(fr.to_string()));
            return;
        }
        if fr == "MALFORMED_FUNCTION_CALL" {
            atoms.push(StreamAtom::Error(
                "모델이 잘못된 도구 호출을 생성했습니다 (MALFORMED_FUNCTION_CALL).".to_string(),
            ));
            return;
        }
        atoms.push(StreamAtom::FinishReason(fr.to_string()));
    }
    let Some(parts) = StrictJsonValue::get_field(cand, "content")
        .and_then(StrictJsonValue::as_object)
        .and_then(|content| StrictJsonValue::get_field(content, "parts"))
        .and_then(StrictJsonValue::as_array)
    else {
        return;
    };
    let mut call_count = 0usize;
    for part in parts.iter().filter_map(StrictJsonValue::as_object) {
        if let Some(txt) = StrictJsonValue::get_str(part, "text") {
            let thought = StrictJsonValue::get_field(part, "thought")
                .and_then(StrictJsonValue::as_bool)
                .unwrap_or(false);
            atoms.push(if thought {
                StreamAtom::Thinking(txt.to_string())
            } else {
                StreamAtom::Text(txt.to_string())
            });
        }
        if let Some(fc) =
            StrictJsonValue::get_field(part, "functionCall").and_then(StrictJsonValue::as_object)
        {
            if call_count < MAX_LLM_TOOL_CALLS {
                if let Some(name) = StrictJsonValue::get_str(fc, "name") {
                    let id = StrictJsonValue::get_str(fc, "id").and_then(sanitize_tool_id_value);
                    let arguments = StrictJsonValue::get_field(fc, "args")
                        .cloned()
                        .unwrap_or_else(|| StrictJsonValue::Object(Vec::new()));
                    atoms.push(StreamAtom::FullToolCall {
                        id,
                        name: name.to_string(),
                        arguments,
                    });
                    call_count += 1;
                }
            }
        }
    }
}

fn read_sse_frames(
    kind: ProviderKind,
    decoder: &mut SseParser,
    chunk: &[u8],
) -> Result<Vec<StreamFrame>, String> {
    let mut frames = Vec::new();
    decoder
        .push(chunk, |msg| {
            let Some(frame) = parse_sse_frame(kind, &msg) else {
                return true;
            };
            let stop = frame.has_stop;
            frames.push(frame);
            !stop
        })
        .map_err(|_| "SSE 이벤트 하나가 허용 크기를 넘었습니다.".to_string())?;
    Ok(frames)
}

#[derive(Default)]
enum ArrayScanPhase {
    #[default]
    SeekOpeningBracket,
    BetweenElements,
    InsideObject {
        cursor: usize,
        depth: usize,
        in_string: bool,
        escaped: bool,
    },
}

/// RFC 8259 JSON 배열 스트림(`[obj1, obj2]`)을 청크 경계에 걸쳐 재스캔 없이 O(N) 단일 패스로 추출한다.
#[derive(Default)]
struct JsonArrayReader {
    buffer: Vec<u8>,
    read_head: usize,
    phase: ArrayScanPhase,
    closed_bracket: bool,
    had_trailing_garbage: bool,
    #[cfg(test)]
    examined: usize,
}

impl JsonArrayReader {
    fn is_complete(&self) -> bool {
        self.closed_bracket
            && !self.had_trailing_garbage
            && matches!(self.phase, ArrayScanPhase::BetweenElements)
    }

    fn maybe_compact(&mut self) {
        if self.read_head >= 4096 {
            self.buffer.drain(..self.read_head);
            self.read_head = 0;
        }
    }

    fn advance_delimiters(&mut self) {
        let mut idx = self.read_head;
        let len = self.buffer.len();
        if matches!(self.phase, ArrayScanPhase::SeekOpeningBracket) {
            if self.buffer[idx..].starts_with(b"\xEF\xBB\xBF") {
                idx += 3;
            }
            while idx < len && self.buffer[idx].is_ascii_whitespace() {
                idx += 1;
            }
            if idx < len {
                if self.buffer[idx] == b'[' {
                    idx += 1;
                }
                self.phase = ArrayScanPhase::BetweenElements;
            }
        }
        if matches!(self.phase, ArrayScanPhase::BetweenElements) {
            while idx < len {
                let b = self.buffer[idx];
                if self.closed_bracket {
                    if b.is_ascii_whitespace() {
                        idx += 1;
                    } else {
                        self.had_trailing_garbage = true;
                        break;
                    }
                } else if b.is_ascii_whitespace() || b == b',' {
                    idx += 1;
                } else if b == b']' {
                    self.closed_bracket = true;
                    idx += 1;
                } else {
                    break;
                }
            }
        }
        self.read_head = idx;
        if self.read_head == self.buffer.len() {
            self.buffer.clear();
            self.read_head = 0;
        }
    }

    fn scan_current_object(&mut self) -> Option<usize> {
        let slice = &self.buffer[self.read_head..];
        let ArrayScanPhase::InsideObject {
            ref mut cursor,
            ref mut depth,
            ref mut in_string,
            ref mut escaped,
        } = self.phase
        else {
            return None;
        };
        #[cfg(test)]
        {
            self.examined += slice.len().saturating_sub(*cursor);
        }
        for (idx, &byte) in slice.iter().enumerate().skip(*cursor) {
            if *in_string {
                if *escaped {
                    *escaped = false;
                } else if byte == b'\\' {
                    *escaped = true;
                } else if byte == b'"' {
                    *in_string = false;
                }
                continue;
            }
            match byte {
                b'"' => *in_string = true,
                b'{' => *depth += 1,
                b'}' => {
                    *depth = depth.saturating_sub(1);
                    if *depth == 0 {
                        self.phase = ArrayScanPhase::BetweenElements;
                        return Some(idx + 1);
                    }
                }
                _ => {}
            }
        }
        *cursor = slice.len();
        None
    }

    fn push(&mut self, kind: ProviderKind, chunk: &[u8]) -> Result<Vec<StreamFrame>, &'static str> {
        self.maybe_compact();
        let active_len = self.buffer.len().saturating_sub(self.read_head);
        if active_len.saturating_add(chunk.len()) > MAX_LLM_STREAM_BYTES {
            return Err("모델 스트림 응답 크기가 허용 상한(4 MiB)을 초과했습니다.");
        }
        self.buffer.extend_from_slice(chunk);
        let mut frames = Vec::new();
        loop {
            if !matches!(self.phase, ArrayScanPhase::InsideObject { .. }) {
                self.advance_delimiters();
                if self.read_head >= self.buffer.len() {
                    break;
                }
                if self.buffer[self.read_head] != b'{' {
                    break;
                }
                self.phase = ArrayScanPhase::InsideObject {
                    cursor: 0,
                    depth: 0,
                    in_string: false,
                    escaped: false,
                };
            }
            let Some(obj_len) = self.scan_current_object() else {
                break;
            };
            let obj_bytes = &self.buffer[self.read_head..self.read_head + obj_len];
            let frame_opt = std::str::from_utf8(obj_bytes)
                .ok()
                .and_then(|txt| StrictJsonValue::parse(txt).ok())
                .and_then(|val| val.as_object().map(|obj| decode_frame(kind, "", obj)));
            self.read_head += obj_len;
            if let Some(frame) = frame_opt {
                let stop = frame.has_stop;
                frames.push(frame);
                if stop {
                    break;
                }
            }
        }
        Ok(frames)
    }
}

fn sniff_first_payload_byte(buf: &[u8]) -> Option<u8> {
    const UTF8_BOM: &[u8] = b"\xEF\xBB\xBF";
    let rest = if buf.starts_with(UTF8_BOM) {
        &buf[UTF8_BOM.len()..]
    } else if UTF8_BOM.starts_with(buf) {
        return None;
    } else {
        buf
    };
    rest.iter().copied().find(|b| !b.is_ascii_whitespace())
}

enum Wire {
    Auto(Vec<u8>),
    Sse(SseParser),
    JsonArray(JsonArrayReader),
    PlainJson(usize),
}

struct ToolSlot {
    slot: usize,
    id: Option<String>,
    name: String,
    args: String,
    parsed: Option<StrictJsonValue>,
}

/// High-level streaming phase emitted as transient telemetry on real phase transitions.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StreamPhase {
    Idle,
    Thinking,
    Drafting,
    ToolPlanning,
}

impl StreamPhase {
    pub const fn as_label(self) -> &'static str {
        match self {
            Self::Idle => "idle",
            Self::Thinking => "thinking",
            Self::Drafting => "drafting",
            Self::ToolPlanning => "tool_planning",
        }
    }
}

/// Deduplicated phase transition captured during [`StreamAssembler::feed_chunk`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StreamPhaseTransition {
    pub phase: StreamPhase,
    pub tool_name: Option<String>,
}

pub struct StreamAssembler {
    kind: ProviderKind,
    wire: Wire,
    text: String,
    text_non_ws: bool,
    reasoning: String,
    tool_slots: Vec<ToolSlot>,
    emit_reply_scan: ReplyPrefixScanner,
    emit_reply_scanned: usize,
    plain_guard: PlainJsonGuard,
    phase: StreamPhase,
    last_tool_name: Option<String>,
    pending_transitions: Vec<StreamPhaseTransition>,
    emit_ops_announced: bool,
    plain_ops_announced: bool,
    usage: TokenUsage,
    has_usage: bool,
    tool_bytes: usize,
    events: u32,
    saw_done: bool,
    saw_message_stop: bool,
    finish_reason: Option<String>,
    truncated: bool,
    refusal: Option<String>,
    failure: Option<String>,
}

impl StreamAssembler {
    pub fn new(kind: ProviderKind) -> Self {
        Self {
            kind,
            wire: Wire::Auto(Vec::new()),
            text: String::new(),
            text_non_ws: false,
            reasoning: String::new(),
            tool_slots: Vec::new(),
            emit_reply_scan: ReplyPrefixScanner::default(),
            emit_reply_scanned: 0,
            plain_guard: PlainJsonGuard::default(),
            phase: StreamPhase::Idle,
            last_tool_name: None,
            pending_transitions: Vec::new(),
            emit_ops_announced: false,
            plain_ops_announced: false,
            usage: TokenUsage::default(),
            has_usage: false,
            tool_bytes: 0,
            events: 0,
            saw_done: false,
            saw_message_stop: false,
            finish_reason: None,
            truncated: false,
            refusal: None,
            failure: None,
        }
    }

    fn record_phase(&mut self, next: StreamPhase, tool_name: Option<&str>) {
        let same_phase = self.phase == next;
        let same_tool = match (self.last_tool_name.as_deref(), tool_name) {
            (Some(a), Some(b)) => a == b,
            (None, None) => true,
            _ => false,
        };
        if same_phase && same_tool {
            return;
        }
        self.phase = next;
        self.last_tool_name = tool_name.map(ToString::to_string);
        if self.pending_transitions.len() < 16 {
            self.pending_transitions.push(StreamPhaseTransition {
                phase: next,
                tool_name: tool_name.map(ToString::to_string),
            });
        }
    }

    /// Drains any real phase transitions observed during the latest `feed_chunk` call(s).
    pub fn take_phase_transitions(&mut self) -> Vec<StreamPhaseTransition> {
        std::mem::take(&mut self.pending_transitions)
    }

    fn apply_tool_start(&mut self, slot: usize, id: Option<String>, name: String) -> bool {
        let is_emit = name == "emit_copilot_turn";
        if let Some(existing) = self.tool_slots.iter_mut().find(|s| s.slot == slot) {
            if existing.name.is_empty() {
                existing.name = name;
            }
            if existing.id.is_none() {
                existing.id = id;
            }
            return existing.name == "emit_copilot_turn";
        }
        if self.tool_slots.len() < MAX_LLM_TOOL_CALLS * 2 {
            self.tool_slots.push(ToolSlot {
                slot,
                id,
                name,
                args: String::new(),
                parsed: None,
            });
            return is_emit;
        }
        false
    }

    fn apply_tool_args(&mut self, slot: usize, fragment: String) -> bool {
        self.tool_bytes = self.tool_bytes.saturating_add(fragment.len());
        if let Some(existing) = self.tool_slots.iter_mut().find(|s| s.slot == slot) {
            existing.args.push_str(&fragment);
            return existing.name == "emit_copilot_turn";
        }
        if self.tool_slots.len() < MAX_LLM_TOOL_CALLS * 2 {
            self.tool_slots.push(ToolSlot {
                slot,
                id: None,
                name: String::new(),
                args: fragment,
                parsed: None,
            });
        }
        false
    }

    pub fn feed(&mut self, chunk: &[u8]) -> Option<String> {
        self.feed_chunk(chunk).0
    }

    /// 스트림 바이트 조각을 소비하고 `(화면에 보낼 증분 텍스트, 3상태 싱크 신호)`를 돌려준다.
    pub fn feed_chunk(&mut self, chunk: &[u8]) -> (Option<String>, ChunkSinkAction) {
        let mut plain_progressed = false;
        let frames = match &mut self.wire {
            Wire::Auto(pre) => {
                pre.extend_from_slice(chunk);
                if pre.len() > MAX_LLM_STREAM_BYTES {
                    Err("모델 스트림 응답 크기가 허용 상한(4 MiB)을 초과했습니다.".to_string())
                } else if let Some(first) = sniff_first_payload_byte(pre) {
                    let initial = std::mem::take(pre);
                    match first {
                        b'[' => {
                            let mut reader = JsonArrayReader::default();
                            let res = reader.push(self.kind, &initial).map_err(str::to_string);
                            self.wire = Wire::JsonArray(reader);
                            res
                        }
                        b'{' => {
                            self.wire = Wire::PlainJson(initial.len());
                            plain_progressed = true;
                            Ok(Vec::new())
                        }
                        _ => {
                            let mut decoder = SseParser::new();
                            let res = read_sse_frames(self.kind, &mut decoder, &initial);
                            self.wire = Wire::Sse(decoder);
                            res
                        }
                    }
                } else {
                    Ok(Vec::new())
                }
            }
            Wire::Sse(decoder) => read_sse_frames(self.kind, decoder, chunk),
            Wire::JsonArray(reader) => reader.push(self.kind, chunk).map_err(str::to_string),
            Wire::PlainJson(seen) => {
                *seen = seen.saturating_add(chunk.len());
                plain_progressed = chunk.iter().any(|b| !b.is_ascii_whitespace());
                if *seen > MAX_LLM_RESPONSE_BYTES {
                    Err("모델 응답 크기가 허용 상한(512 KiB)을 초과했습니다.".to_string())
                } else {
                    Ok(Vec::new())
                }
            }
        };
        let mut added = String::new();
        let mut touched_emit = false;
        let mut meaningful = plain_progressed;
        match frames {
            Ok(frames) => {
                'outer: for frame in frames {
                    if frame.is_keepalive {
                        continue;
                    }
                    meaningful = true;
                    self.events += 1;
                    for atom in frame.atoms {
                        match atom {
                            StreamAtom::Usage(u) => {
                                self.usage.merge_latest(u);
                                self.has_usage = true;
                            }
                            StreamAtom::Error(err) => {
                                self.failure = Some(err);
                                break 'outer;
                            }
                            StreamAtom::Refusal(reason) => {
                                self.refusal = Some(reason);
                                break 'outer;
                            }
                            StreamAtom::Done => {
                                self.saw_done = true;
                            }
                            StreamAtom::MessageStop => {
                                self.saw_message_stop = true;
                            }
                            StreamAtom::FinishReason(fr) => {
                                self.truncated |=
                                    matches!(fr.as_str(), "length" | "max_tokens" | "MAX_TOKENS");
                                self.finish_reason = Some(fr);
                            }
                            StreamAtom::Thinking(t) => {
                                if !t.is_empty() && self.phase == StreamPhase::Idle {
                                    self.record_phase(StreamPhase::Thinking, None);
                                }
                                self.reasoning.push_str(&t);
                            }
                            StreamAtom::Text(t) => {
                                if !self.text_non_ws && t.chars().any(|c| !c.is_whitespace()) {
                                    self.text_non_ws = true;
                                }
                                self.text.push_str(&t);
                                self.plain_guard.advance(&self.text, &t, &mut added);
                            }
                            StreamAtom::ToolStart { slot, id, name } => {
                                let is_emit = name == "emit_copilot_turn";
                                let non_emit_name =
                                    (!is_emit && !name.is_empty()).then(|| name.clone());
                                touched_emit |= self.apply_tool_start(slot, id, name);
                                if let Some(tool) = non_emit_name {
                                    self.record_phase(StreamPhase::ToolPlanning, Some(&tool));
                                }
                            }
                            StreamAtom::ToolArgs { slot, fragment } => {
                                touched_emit |= self.apply_tool_args(slot, fragment);
                            }
                            StreamAtom::FullToolCall {
                                id,
                                name,
                                arguments,
                            } => {
                                self.tool_bytes = self
                                    .tool_bytes
                                    .saturating_add(arguments.to_json_string().len());
                                if self.tool_slots.len() < MAX_LLM_TOOL_CALLS * 2 {
                                    let is_emit = name == "emit_copilot_turn";
                                    if !is_emit && !name.is_empty() {
                                        self.record_phase(StreamPhase::ToolPlanning, Some(&name));
                                    }
                                    touched_emit |= is_emit;
                                    self.tool_slots.push(ToolSlot {
                                        slot: usize::MAX,
                                        id,
                                        name,
                                        args: String::new(),
                                        parsed: Some(arguments),
                                    });
                                }
                            }
                        }
                    }
                }
            }
            Err(message) => self.failure = Some(message),
        }
        if touched_emit && !self.text_non_ws && self.refusal.is_none() {
            if let Some(emit) = self
                .tool_slots
                .iter()
                .find(|s| s.name == "emit_copilot_turn")
            {
                if emit.args.len() > self.emit_reply_scanned {
                    let start = self.emit_reply_scanned;
                    self.emit_reply_scan.feed(&emit.args[start..], &mut added);
                    self.emit_reply_scanned = emit.args.len();
                }
            }
        }
        if !added.is_empty() && !matches!(self.phase, StreamPhase::Drafting) {
            self.record_phase(StreamPhase::Drafting, None);
        }
        if touched_emit && !self.emit_ops_announced && self.refusal.is_none() {
            let emit_tool_section = self
                .tool_slots
                .iter()
                .find(|s| s.name == "emit_copilot_turn")
                .and_then(|emit| {
                    if emit.args.contains("\"operations\"") {
                        Some("operations")
                    } else if emit.args.contains("\"toolCalls\"") {
                        Some("toolCalls")
                    } else {
                        None
                    }
                });
            if let Some(section) = emit_tool_section {
                self.emit_ops_announced = true;
                self.record_phase(StreamPhase::ToolPlanning, Some(section));
            }
        }
        if self.text_non_ws && !self.plain_ops_announced && self.refusal.is_none() {
            if self.text.contains("\"operations\"") {
                self.plain_ops_announced = true;
                self.record_phase(StreamPhase::ToolPlanning, Some("operations"));
            } else if self.text.contains("\"toolCalls\"") {
                self.plain_ops_announced = true;
                self.record_phase(StreamPhase::ToolPlanning, Some("toolCalls"));
            }
        }
        if self
            .text
            .len()
            .saturating_add(self.reasoning.len())
            .saturating_add(self.tool_bytes)
            > MAX_LLM_STREAM_BYTES
        {
            self.failure =
                Some("모델 스트림 응답 크기가 허용 상한(4 MiB)을 초과했습니다.".to_string());
        }
        if self.failure.is_some() || self.refusal.is_some() {
            return (None, ChunkSinkAction::Stop);
        }
        let action = if meaningful {
            ChunkSinkAction::Progress
        } else {
            ChunkSinkAction::KeepAlive
        };
        ((!added.is_empty()).then_some(added), action)
    }

    pub fn failure(&self) -> Option<&str> {
        self.failure.as_deref()
    }

    pub fn refusal(&self) -> Option<&str> {
        self.refusal.as_deref()
    }

    pub fn finish(self, raw_body: &str) -> Result<(String, String), ConsorsOfficeError> {
        let out = self
            .finish_outcome(raw_body)
            .map_err(StreamFinishError::into_consorsoffice_error)?;
        Ok((out.content, out.reasoning))
    }

    pub fn finish_with_usage(
        self,
        raw_body: &str,
    ) -> Result<(String, String, Option<TokenUsage>), ConsorsOfficeError> {
        let out = self
            .finish_outcome(raw_body)
            .map_err(StreamFinishError::into_consorsoffice_error)?;
        Ok((out.content, out.reasoning, out.usage))
    }

    pub fn finish_outcome(self, raw_body: &str) -> Result<StreamOutcome, StreamFinishError> {
        if let Some(reason) = self.refusal {
            return Err(StreamFinishError::Fatal(
                ConsorsOfficeError::InvalidArgument(format!(
                    "안전 정책으로 모델 응답이 거부되었습니다 ({reason})."
                )),
            ));
        }
        if let Some(message) = self.failure {
            return Err(StreamFinishError::Fatal(
                ConsorsOfficeError::InvalidArgument(message),
            ));
        }
        match &self.wire {
            Wire::PlainJson(_) => {
                return extract_provider_completion_full(self.kind, raw_body)
                    .map(StreamOutcome::from)
                    .map_err(StreamFinishError::Fatal);
            }
            Wire::Auto(_) if self.events == 0 => {
                return extract_provider_completion_full(self.kind, raw_body)
                    .map(StreamOutcome::from)
                    .map_err(StreamFinishError::Fatal);
            }
            Wire::JsonArray(reader) => {
                if !reader.is_complete() {
                    return Err(StreamFinishError::Interrupted(
                        "모델 응답 JSON 배열 스트림이 완료되기 전에 중단되었습니다.".to_string(),
                    ));
                }
            }
            Wire::Sse(_) => {
                let terminated = match self.kind {
                    ProviderKind::Anthropic => {
                        self.saw_message_stop || self.finish_reason.is_some()
                    }
                    ProviderKind::Google => self.finish_reason.is_some(),
                    _ => self.saw_done || self.finish_reason.is_some(),
                };
                if !terminated {
                    return Err(StreamFinishError::Interrupted(
                        "모델 응답 스트림이 완료 신호 없이 중단되었습니다.".to_string(),
                    ));
                }
            }
            Wire::Auto(_) => {}
        }
        let invocations: Vec<NativeToolInvocation> = self
            .tool_slots
            .into_iter()
            .filter(|slot| !slot.name.is_empty())
            .map(|slot| NativeToolInvocation {
                id: slot.id,
                name: slot.name,
                arguments: match slot.parsed {
                    Some(value) => NativeToolArguments::Parsed(value),
                    None if slot.args.trim().is_empty() => {
                        NativeToolArguments::Json("{}".to_string())
                    }
                    None => NativeToolArguments::Json(slot.args),
                },
            })
            .collect();
        if self.text.is_empty() && invocations.is_empty() {
            return Err(StreamFinishError::Fatal(
                ConsorsOfficeError::InvalidArgument(
                    "모델 응답에서 메시지 본문을 찾을 수 없습니다.".to_string(),
                ),
            ));
        }
        let content = synthesize_completion_from_tools(self.text, &invocations)
            .map_err(StreamFinishError::Fatal)?;
        Ok(StreamOutcome {
            content,
            reasoning: self.reasoning,
            usage: self.has_usage.then_some(self.usage),
            truncated: self.truncated,
        })
    }
}

#[cfg(test)]
#[path = "stream_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "stream_array_tests.rs"]
mod array_tests;
