//! 참조 구현: microsoft/FreeHand (MIT License, Copyright (c) Microsoft Corporation),
//! 커밋 `67a968330f376e5b3791e2778caf27cd908c5781`,
//! `src/freehand/runtime/providers.py:1189, 1309-1336` (`CACHE_BREAKPOINTS` 4번째 브레이크포인트).
//!
//! 다중 공급자(OpenAI·Anthropic·Google) 공식 프롬프트 캐싱 규격 기반 캐시 키 생성·메시지 계층 조립·직렬화.

use sha2::{Digest, Sha256};

use super::context::ImageInput;
use super::prompt::sanitize_tool_result_text;
use super::types::{
    push_json_str, CopilotModule, CopilotRunRequest, HistoryMessage, LoopStep, LoopToolCall,
    LoopToolResult, ProviderKind,
};

const MAX_CACHE_SEED_BYTES: usize = 512;
const CACHE_KEY_DOMAIN_TAG: &[u8] = b"consorsoffice.prompt_cache.v1\0";
const HEX_LOWER_LUT: &[u8; 16] = b"0123456789abcdef";

const OFFICIAL_ANTHROPIC_HOSTS: &[&str] = &["api.anthropic.com"];
const OFFICIAL_OPENAI_HOSTS: &[&str] = &["api.openai.com"];
const OFFICIAL_DEEPSEEK_HOSTS: &[&str] = &["api.deepseek.com"];
const OFFICIAL_OPENROUTER_HOSTS: &[&str] = &["openrouter.ai"];
const OFFICIAL_XAI_HOSTS: &[&str] = &["api.x.ai"];
const OFFICIAL_GOOGLE_AI_STUDIO_HOSTS: &[&str] = &["generativelanguage.googleapis.com"];

/// 계층형 대화 조립의 단일 텍스트 세그먼트.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TurnBlock {
    pub text: String,
    pub cache_breakpoint: bool,
}

/// 공급자별 메시지 목록의 한 턴(역할과 연속 블록 배열).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TurnMessage {
    pub role: &'static str,
    pub blocks: Vec<TurnBlock>,
    /// 현재 사용자 턴에 함께 싣는 비전 입력(이미지).
    pub images: Vec<ImageInput>,
    /// 네이티브 도구 호출(`assistant` 턴의 `tool_use` / `tool_calls`).
    pub tool_calls: Vec<LoopToolCall>,
    /// 네이티브 도구 실행 결과(`user`/`tool` 턴의 `tool_result` / `role: "tool"`).
    pub tool_results: Vec<LoopToolResult>,
    /// `blocks`가 비어 있는 네이티브 `tool_result` 턴의 마지막 블록 캐시 브레이크포인트 여부.
    pub tail_cache_breakpoint: bool,
}

/// `end` 바이트 이하에서 가장 큰 유효 UTF-8 문자 경계를 반환한다.
pub(super) fn clamp_utf8_boundary(s: &str, mut end: usize) -> usize {
    if end >= s.len() {
        return s.len();
    }
    while end > 0 && !s.is_char_boundary(end) {
        end -= 1;
    }
    end
}

/// RFC 3986 URI authority에서 호스트명을 소문자 슬라이스로 분리한다.
/// userinfo(`@`), 공백/제어문자, 비정상 포트 또는 비어 있는 호스트는 안전하게 거부한다.
fn parse_authority_host(base_url: &str) -> Option<&str> {
    let trimmed = base_url.trim();
    if trimmed.is_empty() || trimmed.bytes().any(|b| b <= 0x20 || b == 0x7F) {
        return None;
    }
    let after_scheme = match trimmed.split_once("://") {
        Some((scheme, rest)) => {
            if !(scheme.eq_ignore_ascii_case("https") || scheme.eq_ignore_ascii_case("http")) {
                return None;
            }
            rest
        }
        None => trimmed,
    };
    let authority = after_scheme.split(['/', '?', '#']).next()?;
    if authority.is_empty() || authority.contains('@') {
        return None;
    }
    let valid_port = |p: &str| {
        !p.is_empty()
            && p.bytes().all(|b| b.is_ascii_digit())
            && p.parse::<u16>().is_ok_and(|n| n > 0)
    };
    let raw_host = if let Some(rest) = authority.strip_prefix('[') {
        let end_bracket = rest.find(']')?;
        let after_bracket = &rest[end_bracket + 1..];
        if let Some(port_part) = after_bracket.strip_prefix(':') {
            if !valid_port(port_part) {
                return None;
            }
        } else if !after_bracket.is_empty() {
            return None;
        }
        &rest[..end_bracket]
    } else if let Some((host_part, port_part)) = authority.rsplit_once(':') {
        if !valid_port(port_part) {
            return None;
        }
        host_part
    } else {
        authority
    };
    let normalized = raw_host.strip_suffix('.').unwrap_or(raw_host);
    (!normalized.is_empty()).then_some(normalized)
}

fn matches_official_host(base_url: &str, allowed: &[&str]) -> bool {
    let Some(host) = parse_authority_host(base_url) else {
        return false;
    };
    allowed
        .iter()
        .any(|&target| host.eq_ignore_ascii_case(target))
}

pub fn is_official_anthropic_host(base_url: &str) -> bool {
    matches_official_host(base_url, OFFICIAL_ANTHROPIC_HOSTS)
}

pub fn is_official_openai_host(base_url: &str) -> bool {
    matches_official_host(base_url, OFFICIAL_OPENAI_HOSTS)
}

pub fn is_official_deepseek_host(base_url: &str) -> bool {
    matches_official_host(base_url, OFFICIAL_DEEPSEEK_HOSTS)
}

pub fn is_official_openrouter_host(base_url: &str) -> bool {
    matches_official_host(base_url, OFFICIAL_OPENROUTER_HOSTS)
}

pub fn is_official_xai_host(base_url: &str) -> bool {
    matches_official_host(base_url, OFFICIAL_XAI_HOSTS)
}

pub fn is_google_ai_studio_host(base_url_or_host: &str) -> bool {
    matches_official_host(base_url_or_host, OFFICIAL_GOOGLE_AI_STUDIO_HOSTS)
}

/// 공식 API 호스트 및 네이티브 function calling 지원 여부를 판정한다.
pub fn uses_native_tools(req: &CopilotRunRequest) -> bool {
    match req.provider.kind {
        ProviderKind::OpenAi
        | ProviderKind::Anthropic
        | ProviderKind::Google
        | ProviderKind::AzureOpenAi => true,
        ProviderKind::DeepSeek => is_official_deepseek_host(&req.provider.base_url),
        ProviderKind::OpenRouter => is_official_openrouter_host(&req.provider.base_url),
        ProviderKind::Xai => is_official_xai_host(&req.provider.base_url),
        _ => false,
    }
}

/// OpenRouter 경유 Anthropic 모델 일반 대화에서 블록 단위 임시 캐시 브레이크포인트 활성 여부를 판정한다.
pub fn is_openrouter_anthropic_cache(req: &CopilotRunRequest) -> bool {
    !req.lightweight
        && req.command.is_none()
        && req.provider.kind == ProviderKind::OpenRouter
        && is_official_openrouter_host(&req.provider.base_url)
        && req
            .provider
            .model
            .trim()
            .get(..10)
            .is_some_and(|prefix| prefix.eq_ignore_ascii_case("anthropic/"))
}

/// OpenAI 계열 공식 호스트 및 Azure OpenAI에서 `stream_options.include_usage: true` 전송 안전 여부를 판정한다.
pub fn supports_openai_stream_usage(req: &CopilotRunRequest) -> bool {
    match req.provider.kind {
        ProviderKind::OpenAi => is_official_openai_host(&req.provider.base_url),
        ProviderKind::AzureOpenAi => true,
        ProviderKind::DeepSeek => is_official_deepseek_host(&req.provider.base_url),
        ProviderKind::OpenRouter => is_official_openrouter_host(&req.provider.base_url),
        ProviderKind::Xai => is_official_xai_host(&req.provider.base_url),
        _ => false,
    }
}

fn update_len_prefixed(hasher: &mut Sha256, field: &[u8]) {
    let len_le = u32::try_from(field.len()).unwrap_or(u32::MAX).to_le_bytes();
    hasher.update(len_le);
    hasher.update(field);
}

/// 도메인 분리·길이 프레이밍된 SHA-256 `prompt_cache_key`(64자 소문자 16진수)를 산출한다.
pub fn build_prompt_cache_key(req: &CopilotRunRequest) -> String {
    let fallback_seed = match req.module {
        CopilotModule::Sheet => req
            .context
            .sheet
            .as_ref()
            .map(|s| s.name.as_str())
            .unwrap_or("sheet"),
        CopilotModule::Base => req
            .context
            .base
            .as_ref()
            .map(|b| b.table.as_str())
            .unwrap_or("base"),
        CopilotModule::Pdf => "pdf",
        _ => "doc",
    };
    let seed = req
        .prompt_cache_key
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(fallback_seed);
    let clamped_seed = &seed[..clamp_utf8_boundary(seed, MAX_CACHE_SEED_BYTES)];

    let mut hasher = Sha256::new();
    hasher.update(CACHE_KEY_DOMAIN_TAG);
    update_len_prefixed(&mut hasher, req.module.as_str().as_bytes());
    update_len_prefixed(&mut hasher, req.mode.as_str().as_bytes());
    update_len_prefixed(
        &mut hasher,
        req.command
            .map_or("none", super::types::CopilotCommand::as_str)
            .as_bytes(),
    );
    update_len_prefixed(&mut hasher, req.provider.model.trim().as_bytes());
    update_len_prefixed(&mut hasher, clamped_seed.as_bytes());

    let digest = hasher.finalize();
    let mut hex_buf = [0u8; 64];
    for (idx, byte) in digest.iter().enumerate() {
        hex_buf[idx * 2] = HEX_LOWER_LUT[usize::from(byte >> 4)];
        hex_buf[idx * 2 + 1] = HEX_LOWER_LUT[usize::from(byte & 0x0F)];
    }
    String::from_utf8(hex_buf.to_vec()).unwrap_or_default()
}

struct TurnStreamBuilder {
    turns: Vec<TurnMessage>,
    merge_same_role: bool,
}

impl TurnStreamBuilder {
    fn with_capacity(capacity: usize, merge_same_role: bool) -> Self {
        Self {
            turns: Vec::with_capacity(capacity),
            merge_same_role,
        }
    }

    fn append(
        &mut self,
        role: &'static str,
        text: String,
        cache_breakpoint: bool,
    ) -> Option<(usize, usize)> {
        if text.trim().is_empty() {
            return None;
        }
        if self.merge_same_role && self.turns.is_empty() && role != "user" {
            return None;
        }
        let block = TurnBlock {
            text,
            cache_breakpoint,
        };
        if self.merge_same_role {
            let turn_idx = self.turns.len().saturating_sub(1);
            if let Some(tail) = self
                .turns
                .last_mut()
                .filter(|m| m.role == role && m.tool_calls.is_empty() && m.tool_results.is_empty())
            {
                tail.blocks.push(block);
                return Some((turn_idx, tail.blocks.len() - 1));
            }
        }
        self.turns.push(TurnMessage {
            role,
            blocks: vec![block],
            images: Vec::new(),
            tool_calls: Vec::new(),
            tool_results: Vec::new(),
            tail_cache_breakpoint: false,
        });
        Some((self.turns.len() - 1, 0))
    }

    fn push_structured_assistant(&mut self, text: String, tool_calls: Vec<LoopToolCall>) -> usize {
        let mut blocks = Vec::new();
        if !text.trim().is_empty() {
            blocks.push(TurnBlock {
                text,
                cache_breakpoint: false,
            });
        }
        self.turns.push(TurnMessage {
            role: "assistant",
            blocks,
            images: Vec::new(),
            tool_calls,
            tool_results: Vec::new(),
            tail_cache_breakpoint: false,
        });
        self.turns.len() - 1
    }

    fn push_structured_tool_results(&mut self, tool_results: Vec<LoopToolResult>) -> usize {
        self.turns.push(TurnMessage {
            role: "user",
            blocks: Vec::new(),
            images: Vec::new(),
            tool_calls: Vec::new(),
            tool_results,
            tail_cache_breakpoint: false,
        });
        self.turns.len() - 1
    }

    fn mark_breakpoint(&mut self, coord: (usize, usize)) {
        if let Some(turn) = self.turns.get_mut(coord.0) {
            if let Some(block) = turn.blocks.get_mut(coord.1) {
                block.cache_breakpoint = true;
            }
        }
    }

    fn mark_turn_tail_breakpoint(&mut self, turn_idx: usize) {
        if let Some(turn) = self.turns.get_mut(turn_idx) {
            if let Some(last) = turn.blocks.last_mut() {
                last.cache_breakpoint = true;
            } else if !turn.tool_results.is_empty() || !turn.tool_calls.is_empty() {
                turn.tail_cache_breakpoint = true;
            }
        }
    }

    fn finish(self) -> Vec<TurnMessage> {
        self.turns
    }
}

/// Unwraps a single outer `<tool_result ...>...</tool_result>` envelope sent by legacy or WebUI
/// callers so Rust can re-sanitize inner content cleanly and wrap it exactly once without double-
/// wrapping or double-escaping.
fn unwrap_single_tool_result_envelope(raw: &str) -> &str {
    let trimmed = raw.trim();
    if trimmed.starts_with("<tool_result") && trimmed.ends_with("</tool_result>") {
        if let Some(gt) = trimmed.find('>') {
            let body_end = trimmed.len().saturating_sub("</tool_result>".len());
            if gt < body_end {
                return trimmed[gt + 1..body_end].trim();
            }
        }
    }
    raw
}

fn format_wrapped_tool_result(res: &LoopToolResult) -> String {
    let inner = unwrap_single_tool_result_envelope(&res.content);
    let safe_body = sanitize_tool_result_text(inner);
    let source = if res.source == "mcp" { "mcp" } else { "local" };
    let mut out = String::with_capacity(safe_body.len() + res.name.len() + 64);
    out.push_str("<tool_result name=\"");
    out.push_str(&res.name);
    out.push_str("\" source=\"");
    out.push_str(source);
    out.push_str("\" untrusted=\"true\">\n");
    out.push_str(&safe_body);
    out.push_str("\n</tool_result>");
    out
}

fn format_plain_tool_calls_summary(text: &str, calls: &[LoopToolCall]) -> String {
    let mut out = String::with_capacity(text.len() + calls.len() * 64);
    if !text.trim().is_empty() {
        out.push_str(text.trim());
    }
    for call in calls {
        if !out.is_empty() {
            out.push('\n');
        }
        out.push_str("[도구 호출: ");
        out.push_str(&call.name);
        out.push(' ');
        out.push_str(&call.arguments_json);
        out.push(']');
    }
    out
}

fn format_plain_tool_results(results: &[LoopToolResult]) -> String {
    let mut out = String::with_capacity(results.len() * 128);
    for (idx, res) in results.iter().enumerate() {
        if idx > 0 {
            out.push('\n');
        }
        out.push_str(&format_wrapped_tool_result(res));
    }
    out
}

fn append_loop_step(
    builder: &mut TurnStreamBuilder,
    step: &LoopStep,
    native_tools: bool,
) -> Option<usize> {
    if !step.tool_calls.is_empty() {
        if native_tools {
            return Some(
                builder.push_structured_assistant(step.text.clone(), step.tool_calls.clone()),
            );
        }
        let summary = format_plain_tool_calls_summary(&step.text, &step.tool_calls);
        return builder.append("assistant", summary, false).map(|(i, _)| i);
    }
    if !step.tool_results.is_empty() {
        if native_tools {
            let sanitized: Vec<LoopToolResult> = step
                .tool_results
                .iter()
                .map(|r| LoopToolResult {
                    tool_call_id: r.tool_call_id.clone(),
                    name: r.name.clone(),
                    source: r.source.clone(),
                    content: format_wrapped_tool_result(r),
                    is_error: r.is_error,
                })
                .collect();
            return Some(builder.push_structured_tool_results(sanitized));
        }
        let plain = format_plain_tool_results(&step.tool_results);
        return builder.append("user", plain, false).map(|(i, _)| i);
    }
    let role = normalized_role(&step.role);
    let text = if role == "user" {
        sanitize_tool_result_text(&step.text).into_owned()
    } else {
        step.text.clone()
    };
    builder.append(role, text, false).map(|(i, _)| i)
}

fn normalized_role(raw: &str) -> &'static str {
    if raw == "assistant" {
        "assistant"
    } else {
        "user"
    }
}

fn join_non_empty(parts: &[&str]) -> String {
    let total_len: usize = parts
        .iter()
        .filter(|s| !s.is_empty())
        .map(|s| s.len() + 2)
        .sum();
    let mut joined = String::with_capacity(total_len);
    for &part in parts {
        if part.is_empty() {
            continue;
        }
        if !joined.is_empty() {
            joined.push_str("\n\n");
        }
        joined.push_str(part);
    }
    joined
}

pub fn assemble_ordered_turns(
    req: &CopilotRunRequest,
    prior_history: &[HistoryMessage],
    context_block: &str,
    user_prompt: &str,
    loop_steps: &[LoopStep],
    merge_same_role: bool,
) -> Vec<TurnMessage> {
    assemble_ordered_turns_with_volatile(
        req,
        prior_history,
        context_block,
        "",
        user_prompt,
        loop_steps,
        merge_same_role,
    )
}

/// 정적 접두 극대화용 5단계 순서로 메시지 열을 조립한다.
/// 일반 대화: `[Tier 2: 불변 문맥] -> [Tier 3: 이전 이력] -> [Tier 4: 가변 상태 + 질문] -> [Tier 5: 도구 루프]`.
/// 단발·경량 요청(`lightweight` 또는 `command`): 이전 이력을 격리하고 단일 사용자 턴으로 묶는다.
pub fn assemble_ordered_turns_with_volatile(
    req: &CopilotRunRequest,
    prior_history: &[HistoryMessage],
    context_block: &str,
    volatile_state: &str,
    user_prompt: &str,
    loop_steps: &[LoopStep],
    merge_same_role: bool,
) -> Vec<TurnMessage> {
    assemble_ordered_turns_with_volatile_and_images(
        req,
        prior_history,
        context_block,
        volatile_state,
        user_prompt,
        loop_steps,
        merge_same_role,
        req.vision_images(),
    )
}

#[expect(
    clippy::too_many_arguments,
    reason = "turn assembly accepts explicit prompt tiers and redacted vision images"
)]
pub fn assemble_ordered_turns_with_volatile_and_images(
    req: &CopilotRunRequest,
    prior_history: &[HistoryMessage],
    context_block: &str,
    volatile_state: &str,
    user_prompt: &str,
    loop_steps: &[LoopStep],
    merge_same_role: bool,
    vision_images: &[ImageInput],
) -> Vec<TurnMessage> {
    let prompt_body = if user_prompt.is_empty() {
        req.prompt.as_str()
    } else {
        user_prompt
    };
    let native_tools = uses_native_tools(req) && !req.lightweight && req.command.is_none();
    let mut builder = TurnStreamBuilder::with_capacity(
        prior_history.len() + loop_steps.len() + 3,
        merge_same_role,
    );

    if req.lightweight || req.command.is_some() {
        let single_turn = join_non_empty(&[context_block, volatile_state, prompt_body]);
        if let Some((turn_idx, _)) = builder.append("user", single_turn, false) {
            if let Some(turn) = builder.turns.get_mut(turn_idx) {
                turn.images = vision_images.to_vec();
            }
        }
        if req.command.is_some() {
            for step in loop_steps {
                append_loop_step(&mut builder, step, false);
            }
        }
        return builder.finish();
    }

    // Tier 2: 세션 동안 고정되는 정적 문서 문맥
    if !context_block.is_empty() {
        builder.append("user", context_block.to_owned(), true);
    }

    // Tier 3: 과거 대화 이력(마지막 이력 블록에 캐시 경계 설정)
    let mut last_history_coord: Option<(usize, usize)> = None;
    let mut has_user_history = false;
    for msg in prior_history {
        let role = normalized_role(&msg.role);
        if !has_user_history && role != "user" {
            continue;
        }
        has_user_history = true;
        if let Some(pos) = builder.append(role, msg.text.clone(), false) {
            last_history_coord = Some(pos);
        }
    }
    if let Some(coord) = last_history_coord {
        builder.mark_breakpoint(coord);
    }

    // Tier 4: 턴마다 바뀌는 선택 범위/변경분 + 현재 사용자 질문
    let current_turn = join_non_empty(&[volatile_state, prompt_body]);
    if let Some((turn_idx, _)) = builder.append("user", current_turn, false) {
        if let Some(turn) = builder.turns.get_mut(turn_idx) {
            turn.images = vision_images.to_vec();
        }
    }

    // Tier 5: 에이전트 루프 중간 단계(2건 이상 누적 시 마지막 단계에 4번째 Anthropic 캐시 브레이크포인트 설정)
    let mut last_loop_turn: Option<usize> = None;
    for step in loop_steps {
        if let Some(turn_idx) = append_loop_step(&mut builder, step, native_tools) {
            last_loop_turn = Some(turn_idx);
        }
    }
    if loop_steps.len() >= 2 {
        if let Some(turn_idx) = last_loop_turn {
            builder.mark_turn_tail_breakpoint(turn_idx);
        }
    }

    builder.finish()
}

fn push_joined_blocks_json(out: &mut String, blocks: &[TurnBlock]) {
    if blocks.len() == 1 {
        push_json_str(out, &blocks[0].text);
        return;
    }
    let total: usize = blocks.iter().map(|b| b.text.len() + 2).sum();
    let mut combined = String::with_capacity(total);
    for (idx, block) in blocks.iter().enumerate() {
        if idx > 0 {
            combined.push_str("\n\n");
        }
        combined.push_str(&block.text);
    }
    push_json_str(out, &combined);
}

fn write_cache_control_blocks(out: &mut String, blocks: &[TurnBlock], allow_breakpoint: bool) {
    out.push('[');
    for (idx, block) in blocks.iter().enumerate() {
        if idx > 0 {
            out.push(',');
        }
        out.push_str("{\"type\":\"text\",\"text\":");
        push_json_str(out, &block.text);
        if allow_breakpoint && block.cache_breakpoint {
            out.push_str(",\"cache_control\":{\"type\":\"ephemeral\"}");
        }
        out.push('}');
    }
    out.push(']');
}

fn write_anthropic_image_blocks(out: &mut String, images: &[ImageInput], has_previous: bool) {
    for image in images {
        if has_previous || !out.ends_with('[') {
            out.push(',');
        }
        out.push_str("{\"type\":\"text\",\"text\":");
        push_json_str(out, &format!("[첨부 이미지: {}]", image.label));
        out.push_str("},{\"type\":\"image\",\"source\":{\"type\":\"base64\",\"media_type\":");
        push_json_str(out, &image.media_type);
        out.push_str(",\"data\":");
        push_json_str(out, &image.data);
        out.push_str("}}");
    }
}

fn write_openai_image_parts(out: &mut String, images: &[ImageInput], openrouter_anthropic: bool) {
    for image in images {
        if !out.ends_with('[') {
            out.push(',');
        }
        out.push_str("{\"type\":\"text\",\"text\":");
        push_json_str(out, &format!("[첨부 이미지: {}]", image.label));
        if openrouter_anthropic {
            // OpenRouter Anthropic 캐시 경로에서는 이미지 앞 텍스트 단계에 캐시 표시를 두지 않는다.
        }
        out.push_str("},{\"type\":\"image_url\",\"image_url\":{\"url\":\"data:");
        out.push_str(&image.media_type);
        out.push_str(";base64,");
        out.push_str(&image.data);
        out.push_str("\"}}");
    }
}

fn write_google_image_parts(out: &mut String, images: &[ImageInput]) {
    for image in images {
        out.push_str(",{\"text\":");
        push_json_str(out, &format!("[첨부 이미지: {}]", image.label));
        out.push_str("},{\"inlineData\":{\"mimeType\":");
        push_json_str(out, &image.media_type);
        out.push_str(",\"data\":");
        push_json_str(out, &image.data);
        out.push_str("}}");
    }
}

fn write_raw_json_object_or_empty(out: &mut String, raw_json: &str) {
    if let Ok(consorsoffice_formats::StrictJsonValue::Object(entries)) =
        consorsoffice_formats::StrictJsonValue::parse(raw_json)
    {
        out.push_str(&consorsoffice_formats::StrictJsonValue::Object(entries).to_json_string());
    } else {
        out.push_str("{}");
    }
}

/// Anthropic Messages API `system` 및 `messages` JSON 필드를 직렬화한다.
pub fn write_anthropic_system_and_messages(
    out: &mut String,
    system_prompt: &str,
    turns: &[TurnMessage],
    use_block_array: bool,
    allow_cache_breakpoints: bool,
    cache_system_breakpoint: bool,
) {
    if use_block_array {
        out.push_str(",\"system\":[{\"type\":\"text\",\"text\":");
        push_json_str(out, system_prompt);
        if allow_cache_breakpoints && cache_system_breakpoint {
            out.push_str(",\"cache_control\":{\"type\":\"ephemeral\"}");
        }
        out.push_str("}]");
    } else {
        out.push_str(",\"system\":");
        push_json_str(out, system_prompt);
    }

    out.push_str(",\"messages\":[");
    for (idx, turn) in turns.iter().enumerate() {
        if idx > 0 {
            out.push(',');
        }
        out.push_str("{\"role\":");
        push_json_str(out, turn.role);
        out.push_str(",\"content\":");
        let has_structured = !turn.tool_calls.is_empty() || !turn.tool_results.is_empty();
        if use_block_array || !turn.images.is_empty() || has_structured {
            out.push('[');
            let mut wrote = false;
            for block in &turn.blocks {
                if wrote {
                    out.push(',');
                }
                out.push_str("{\"type\":\"text\",\"text\":");
                push_json_str(out, &block.text);
                if use_block_array && allow_cache_breakpoints && block.cache_breakpoint {
                    out.push_str(",\"cache_control\":{\"type\":\"ephemeral\"}");
                }
                out.push('}');
                wrote = true;
            }
            for (tc_idx, tc) in turn.tool_calls.iter().enumerate() {
                if wrote {
                    out.push(',');
                }
                out.push_str("{\"type\":\"tool_use\",\"id\":");
                push_json_str(out, &tc.id);
                out.push_str(",\"name\":");
                push_json_str(out, &tc.name);
                out.push_str(",\"input\":");
                write_raw_json_object_or_empty(out, &tc.arguments_json);
                if use_block_array
                    && allow_cache_breakpoints
                    && turn.tail_cache_breakpoint
                    && turn.tool_results.is_empty()
                    && tc_idx + 1 == turn.tool_calls.len()
                {
                    out.push_str(",\"cache_control\":{\"type\":\"ephemeral\"}");
                }
                out.push('}');
                wrote = true;
            }
            for (tr_idx, tr) in turn.tool_results.iter().enumerate() {
                if wrote {
                    out.push(',');
                }
                out.push_str("{\"type\":\"tool_result\",\"tool_use_id\":");
                push_json_str(out, &tr.tool_call_id);
                out.push_str(",\"content\":");
                push_json_str(out, &tr.content);
                if tr.is_error {
                    out.push_str(",\"is_error\":true");
                }
                if use_block_array
                    && allow_cache_breakpoints
                    && turn.tail_cache_breakpoint
                    && tr_idx + 1 == turn.tool_results.len()
                {
                    out.push_str(",\"cache_control\":{\"type\":\"ephemeral\"}");
                }
                out.push('}');
                wrote = true;
            }
            write_anthropic_image_blocks(out, &turn.images, false);
            out.push(']');
        } else {
            push_joined_blocks_json(out, &turn.blocks);
        }
        out.push('}');
    }
    out.push(']');
}

/// Google Gemini `generateContent` `contents` JSON 배열을 직렬화한다.
pub fn write_google_contents(out: &mut String, turns: &[TurnMessage]) {
    out.push_str(",\"contents\":[");
    for (idx, turn) in turns.iter().enumerate() {
        if idx > 0 {
            out.push(',');
        }
        let gemini_role = if turn.role == "assistant" {
            "model"
        } else {
            "user"
        };
        out.push_str("{\"role\":");
        push_json_str(out, gemini_role);
        out.push_str(",\"parts\":[");
        let mut wrote = false;
        for block in &turn.blocks {
            if wrote {
                out.push(',');
            }
            out.push_str("{\"text\":");
            push_json_str(out, &block.text);
            out.push('}');
            wrote = true;
        }
        for tc in &turn.tool_calls {
            if wrote {
                out.push(',');
            }
            out.push_str("{\"functionCall\":{\"name\":");
            push_json_str(out, &tc.name);
            if !tc.id.is_empty() {
                out.push_str(",\"id\":");
                push_json_str(out, &tc.id);
            }
            out.push_str(",\"args\":");
            write_raw_json_object_or_empty(out, &tc.arguments_json);
            out.push_str("}}");
            wrote = true;
        }
        for tr in &turn.tool_results {
            if wrote {
                out.push(',');
            }
            out.push_str("{\"functionResponse\":{\"name\":");
            push_json_str(out, &tr.name);
            if !tr.tool_call_id.is_empty() {
                out.push_str(",\"id\":");
                push_json_str(out, &tr.tool_call_id);
            }
            out.push_str(",\"response\":{\"content\":");
            push_json_str(out, &tr.content);
            if tr.is_error {
                out.push_str(",\"isError\":true");
            }
            out.push_str("}}}");
            wrote = true;
        }
        write_google_image_parts(out, &turn.images);
        out.push_str("]}");
    }
    out.push(']');
}

/// OpenAI Chat Completions 및 OpenRouter 경유 Anthropic 캐시용 `messages`를 직렬화한다.
pub fn write_openai_messages_with_cache(
    out: &mut String,
    system_prompt: &str,
    turns: &[TurnMessage],
    openrouter_anth_cache: bool,
    cache_system_breakpoint: bool,
) {
    out.push_str(",\"messages\":[{\"role\":\"system\",\"content\":");
    if openrouter_anth_cache {
        out.push_str("[{\"type\":\"text\",\"text\":");
        push_json_str(out, system_prompt);
        if cache_system_breakpoint {
            out.push_str(",\"cache_control\":{\"type\":\"ephemeral\"}");
        }
        out.push_str("}]");
    } else {
        push_json_str(out, system_prompt);
    }
    out.push('}');
    for turn in turns {
        if !turn.tool_results.is_empty() {
            for (tr_idx, tr) in turn.tool_results.iter().enumerate() {
                out.push_str(",{\"role\":\"tool\",\"tool_call_id\":");
                push_json_str(out, &tr.tool_call_id);
                out.push_str(",\"content\":");
                if openrouter_anth_cache
                    && turn.tail_cache_breakpoint
                    && tr_idx + 1 == turn.tool_results.len()
                {
                    out.push_str("[{\"type\":\"text\",\"text\":");
                    push_json_str(out, &tr.content);
                    out.push_str(",\"cache_control\":{\"type\":\"ephemeral\"}}]");
                } else {
                    push_json_str(out, &tr.content);
                }
                out.push('}');
            }
            continue;
        }
        if !turn.tool_calls.is_empty() {
            out.push_str(",{\"role\":\"assistant\",\"content\":");
            if turn.blocks.is_empty() {
                out.push_str("null");
            } else {
                push_joined_blocks_json(out, &turn.blocks);
            }
            out.push_str(",\"tool_calls\":[");
            for (tc_idx, tc) in turn.tool_calls.iter().enumerate() {
                if tc_idx > 0 {
                    out.push(',');
                }
                out.push_str("{\"id\":");
                push_json_str(out, &tc.id);
                out.push_str(",\"type\":\"function\",\"function\":{\"name\":");
                push_json_str(out, &tc.name);
                out.push_str(",\"arguments\":");
                push_json_str(out, &tc.arguments_json);
                out.push_str("}}");
            }
            out.push_str("]}");
            continue;
        }
        out.push_str(",{\"role\":");
        push_json_str(out, turn.role);
        out.push_str(",\"content\":");
        if !turn.images.is_empty() {
            out.push('[');
            for (b_idx, block) in turn.blocks.iter().enumerate() {
                if b_idx > 0 {
                    out.push(',');
                }
                out.push_str("{\"type\":\"text\",\"text\":");
                push_json_str(out, &block.text);
                if openrouter_anth_cache && block.cache_breakpoint {
                    out.push_str(",\"cache_control\":{\"type\":\"ephemeral\"}");
                }
                out.push('}');
            }
            write_openai_image_parts(out, &turn.images, openrouter_anth_cache);
            out.push(']');
        } else if openrouter_anth_cache {
            write_cache_control_blocks(out, &turn.blocks, true);
        } else {
            push_joined_blocks_json(out, &turn.blocks);
        }
        out.push('}');
    }
    out.push(']');
}

pub fn write_openai_messages(out: &mut String, system_prompt: &str, turns: &[TurnMessage]) {
    write_openai_messages_with_cache(out, system_prompt, turns, false, false);
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::copilot::types::CopilotCommand;

    #[test]
    fn official_host_parser_handles_ports_dns_dots_and_rejects_userinfo_or_lookalikes() {
        assert!(is_official_openai_host("https://api.openai.com/v1"));
        assert!(is_official_openai_host("HTTPS://API.OPENAI.COM.:443/v1"));
        assert!(is_official_anthropic_host("https://api.anthropic.com"));
        assert!(is_official_deepseek_host("https://api.deepseek.com/chat"));
        assert!(is_official_openrouter_host("https://openrouter.ai/api/v1"));
        assert!(is_official_xai_host("https://api.x.ai:8443/v1"));

        // Spoofing / credential / non-official / invalid-port hosts must fail closed
        assert!(!is_official_openai_host("https://user@api.openai.com/v1"));
        assert!(!is_official_openai_host("https://evil-api.openai.com/v1"));
        assert!(!is_official_openai_host("https://api.openai.com:abc/v1"));
        assert!(!is_official_openai_host("https://api.openai.com:0/v1"));
        assert!(!is_official_openai_host("https://api.openai.com:65536/v1"));
        assert!(!is_official_openai_host("https://api.openai.com:99999/v1"));
        assert!(!is_official_openai_host("ftp://api.openai.com/v1"));
        assert!(!is_official_openai_host("https://[::1]:443/v1"));
        assert!(!is_official_openai_host("https://[::1]:0/v1"));
        assert!(!is_official_anthropic_host("https://93.184.216.34/v1"));
    }

    #[test]
    fn utf8_clamping_never_splits_multibyte_hangul_or_emoji() {
        let s = "가나다😀xyz";
        assert_eq!(clamp_utf8_boundary(s, 0), 0);
        assert_eq!(clamp_utf8_boundary(s, 2), 0);
        assert_eq!(clamp_utf8_boundary(s, 3), 3);
        assert_eq!(clamp_utf8_boundary(s, 11), 9); // '😀' is bytes 9..13
        assert_eq!(clamp_utf8_boundary(s, 13), 13);
        assert_eq!(clamp_utf8_boundary(s, 100), s.len());
    }

    #[test]
    fn sha256_cache_key_is_collision_resistant_and_64_lowercase_hex() {
        let mut r1 = CopilotRunRequest::default_for_test(CopilotModule::Doc);
        r1.provider.model = "m|a".to_string();
        r1.prompt_cache_key = Some("b".to_string());

        let mut r2 = CopilotRunRequest::default_for_test(CopilotModule::Doc);
        r2.provider.model = "m".to_string();
        r2.prompt_cache_key = Some("a|b".to_string());

        let k1 = build_prompt_cache_key(&r1);
        let k2 = build_prompt_cache_key(&r2);
        assert_eq!(k1.len(), 64);
        assert_eq!(k2.len(), 64);
        assert!(k1.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f')));
        assert_ne!(
            k1, k2,
            "length-prefixed fields must prevent boundary collision"
        );

        r1.prompt_cache_key = Some("한글 세션 이름 ".repeat(40));
        let clipped_key = build_prompt_cache_key(&r1);
        assert_eq!(clipped_key.len(), 64);
    }

    #[test]
    fn tier_assembly_coalesces_google_turns_and_isolates_commands() {
        let mut req = CopilotRunRequest::default_for_test(CopilotModule::Doc);
        let history = vec![
            HistoryMessage {
                role: "assistant".to_string(),
                text: "고아 응답".to_string(),
            },
            HistoryMessage {
                role: "user".to_string(),
                text: "첫 질문".to_string(),
            },
            HistoryMessage {
                role: "assistant".to_string(),
                text: "첫 답변".to_string(),
            },
        ];
        let turns_merged = assemble_ordered_turns_with_volatile(
            &req,
            &history,
            "<document_context>본문</document_context>",
            "선택: A",
            "다음 질문",
            &[LoopStep::plain("user", "도구결과")],
            true,
        );
        // [0]: user (Tier2 + history[user]), [1]: assistant, [2]: user (Tier4 + Tier5)
        assert_eq!(turns_merged.len(), 3);
        assert_eq!(turns_merged[0].role, "user");
        assert_eq!(turns_merged[0].blocks.len(), 2);
        assert!(turns_merged[0].blocks[0].cache_breakpoint);
        assert!(turns_merged[1].blocks[0].cache_breakpoint);
        assert_eq!(turns_merged[2].blocks.len(), 2);

        let mut gemini = String::new();
        write_google_contents(&mut gemini, &turns_merged);
        assert!(gemini.contains(r#""role":"model""#));

        req.command = Some(CopilotCommand::Rewrite);
        let cmd_turns = assemble_ordered_turns_with_volatile(
            &req,
            &history,
            "<document_context>본문</document_context>",
            "선택: A",
            "다듬기",
            &[],
            false,
        );
        assert_eq!(cmd_turns.len(), 1);
        assert!(!cmd_turns[0].blocks[0].text.contains("첫 질문"));
    }
}
