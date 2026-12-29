//! 참조 구현: microsoft/FreeHand (MIT License, Copyright (c) Microsoft Corporation),
//! 커밋 `67a968330f376e5b3791e2778caf27cd908c5781`,
//! `src/freehand/runtime/providers.py:131-143, 765-830, 1057-1058, 1075-1181, 1502-1531, 1585-1600`
//! (`check_json_reply`, `_chat_effort`, OpenRouter `x-session-id`, `Chat.from_json`, Anthropic adaptive thinking & `stop_reason`).
//!
//! OpenAI·Anthropic·Google Gemini 공식 REST API 명세 기반 인증 헤더·채팅 요청 직렬화·응답 해석 및 `/models` 탐색기.

use consorsoffice_formats::{ConsorsOfficeError, StrictJsonValue};
use std::fmt::Write as _;

use super::cache::{
    assemble_ordered_turns_with_volatile_and_images, build_prompt_cache_key,
    is_official_anthropic_host, is_official_openai_host, is_official_openrouter_host,
    is_openrouter_anthropic_cache, supports_openai_stream_usage, uses_native_tools,
    write_anthropic_system_and_messages, write_google_contents, write_openai_messages_with_cache,
};
use super::context::ImageInput;
use super::schema::{
    build_strict_response_format_schema, has_emitted_tools, synthesize_completion_from_tools,
    write_provider_tools_field, NativeToolArguments, NativeToolInvocation,
};
use super::ssrf::EndpointTarget;
use super::types::{
    push_json_str, sanitize_tool_id_value, CopilotRunRequest, HistoryMessage, LoopStep,
    ProviderConfig, ProviderKind, ReasoningEffort, MAX_LLM_REQUEST_BYTES, MAX_OUTPUT_TOKENS,
};
use super::usage::{extract_usage_from_root, TokenUsage};

pub const ANTHROPIC_API_VERSION: &str = "2023-06-01";

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DiscoveredModel {
    pub id: String,
    pub name: String,
    pub context_window: Option<u32>,
    pub supports_reasoning: bool,
}

pub fn validate_api_key_safe(api_key: &str) -> Result<&str, ConsorsOfficeError> {
    let trimmed = api_key.trim();
    if trimmed.bytes().any(|b| !(0x21..=0x7E).contains(&b)) {
        return Err(ConsorsOfficeError::SecurityViolation(
            "API 키에는 공백·제어 문자·비ASCII 문자를 포함할 수 없습니다.".to_string(),
        ));
    }
    Ok(trimmed)
}

fn is_azure_openai_endpoint(base_url: &str) -> bool {
    let trimmed = base_url.trim();
    let after_scheme = trimmed
        .strip_prefix("https://")
        .or_else(|| trimmed.strip_prefix("http://"))
        .unwrap_or(trimmed);
    let (before_query, query) = match after_scheme.split_once('?') {
        Some((head, q)) => (head, Some(q)),
        None => (after_scheme, None),
    };
    let (authority, path) = match before_query.find('/') {
        Some(idx) => (&before_query[..idx], &before_query[idx..]),
        None => (before_query, ""),
    };
    if authority.contains('@') {
        return false;
    }
    let host = authority
        .split(':')
        .next()
        .unwrap_or("")
        .trim_end_matches('.')
        .to_ascii_lowercase();
    if host.ends_with(".openai.azure.com") || host.ends_with(".cognitiveservices.azure.com") {
        return true;
    }
    path.contains("/openai/deployments/") && query.is_some_and(|q| q.starts_with("api-version="))
}

pub fn build_provider_headers(
    provider: &ProviderConfig,
) -> Result<Vec<(String, String)>, ConsorsOfficeError> {
    let key = validate_api_key_safe(&provider.api_key)?;
    if provider.kind.requires_api_key() && key.is_empty() {
        return Err(ConsorsOfficeError::InvalidArgument(format!(
            "{} 제공자 API 키를 입력하세요.",
            provider.kind.display_name()
        )));
    }
    let headers = match provider.kind {
        ProviderKind::Anthropic => vec![
            ("x-api-key".to_string(), key.to_string()),
            (
                "anthropic-version".to_string(),
                ANTHROPIC_API_VERSION.to_string(),
            ),
        ],
        ProviderKind::Google => vec![("x-goog-api-key".to_string(), key.to_string())],
        ProviderKind::AzureOpenAi => vec![("api-key".to_string(), key.to_string())],
        ProviderKind::RemoteHttps
            if !key.is_empty() && is_azure_openai_endpoint(&provider.base_url) =>
        {
            vec![("api-key".to_string(), key.to_string())]
        }
        _ if !key.is_empty() => vec![("Authorization".to_string(), format!("Bearer {key}"))],
        _ => Vec::new(),
    };
    Ok(headers)
}

pub fn chat_endpoint_target(provider: &ProviderConfig, stream: bool) -> EndpointTarget<'_> {
    match (provider.kind, stream) {
        (ProviderKind::Anthropic, _) => EndpointTarget::AnthropicMessages,
        (ProviderKind::Google, true) => EndpointTarget::GoogleStream {
            model: provider.model.trim(),
        },
        (ProviderKind::Google, false) => EndpointTarget::GoogleGenerate {
            model: provider.model.trim(),
        },
        (ProviderKind::AzureOpenAi, _) => EndpointTarget::AzureOpenAiChat {
            deployment: provider.model.trim(),
        },
        (ProviderKind::DeepSeek, _) => EndpointTarget::OpenAiChat { default_prefix: "" },
        _ => EndpointTarget::OpenAiChat {
            default_prefix: "/v1",
        },
    }
}

pub fn models_endpoint_target(provider: &ProviderConfig) -> EndpointTarget<'static> {
    if provider.kind == ProviderKind::AzureOpenAi {
        return EndpointTarget::AzureModelsList;
    }
    let default_prefix = match provider.kind {
        ProviderKind::Google => "/v1beta",
        ProviderKind::DeepSeek => "",
        _ => "/v1",
    };
    EndpointTarget::ModelsList { default_prefix }
}

fn openai_token_limit_spec(
    kind: ProviderKind,
    base_cap: u32,
    effort: Option<ReasoningEffort>,
) -> (&'static str, u32) {
    let key = if matches!(kind, ProviderKind::OpenAi | ProviderKind::AzureOpenAi) {
        "max_completion_tokens"
    } else {
        "max_tokens"
    };
    let shares_reasoning_budget = matches!(
        kind,
        ProviderKind::OpenAi
            | ProviderKind::AzureOpenAi
            | ProviderKind::OpenRouter
            | ProviderKind::Xai
    );
    let extra = effort
        .filter(|_| shares_reasoning_budget)
        .map_or(0, ReasoningEffort::budget_tokens);
    (key, base_cap + extra)
}

pub fn build_provider_ping_body(provider: &ProviderConfig) -> String {
    build_provider_ping_body_with_zdr(provider, false)
}

pub fn build_provider_ping_body_with_zdr(provider: &ProviderConfig, require_zdr: bool) -> String {
    let model = provider.model.trim();
    match provider.kind {
        ProviderKind::Anthropic => {
            let mut out = String::with_capacity(model.len() + 96);
            out.push_str("{\"model\":");
            push_json_str(&mut out, model);
            out.push_str(
                ",\"max_tokens\":1,\"messages\":[{\"role\":\"user\",\"content\":\"ping\"}]}",
            );
            out
        }
        ProviderKind::Google => {
            "{\"contents\":[{\"role\":\"user\",\"parts\":[{\"text\":\"ping\"}]}],\"generationConfig\":{\"maxOutputTokens\":1}}"
                .to_string()
        }
        kind => {
            let (cap_key, _) = openai_token_limit_spec(kind, MAX_OUTPUT_TOKENS, None);
            let mut out = String::with_capacity(model.len() + 160);
            out.push_str("{\"model\":");
            push_json_str(&mut out, model);
            let _ = write!(
                out,
                ",\"messages\":[{{\"role\":\"user\",\"content\":\"ping\"}}],\"{cap_key}\":1"
            );
            if require_zdr {
                if matches!(kind, ProviderKind::OpenAi | ProviderKind::AzureOpenAi) {
                    out.push_str(",\"store\":false");
                } else if kind == ProviderKind::OpenRouter {
                    out.push_str(",\"provider\":{\"zdr\":true,\"data_collection\":\"deny\"}");
                }
            }
            out.push('}');
            out
        }
    }
}

fn is_gemini_gen3_or_newer(model: &str) -> bool {
    let bare = model.strip_prefix("models/").unwrap_or(model);
    let tail = bare.rsplit('/').next().unwrap_or(bare);
    let bytes = tail.as_bytes();
    bytes
        .get(..7)
        .is_some_and(|prefix| prefix.eq_ignore_ascii_case(b"gemini-"))
        && matches!(bytes.get(7), Some(b'3' | b'4'))
}

pub fn build_provider_chat_body(
    req: &CopilotRunRequest,
    system_prompt: &str,
    user_content: &str,
    stream: bool,
) -> Result<String, ConsorsOfficeError> {
    build_provider_chat_body_with_history(req, &req.history, system_prompt, user_content, stream)
}

pub fn build_provider_chat_body_with_history(
    req: &CopilotRunRequest,
    history: &[HistoryMessage],
    system_prompt: &str,
    user_content: &str,
    stream: bool,
) -> Result<String, ConsorsOfficeError> {
    build_provider_chat_body_with_parts(
        req,
        history,
        "",
        user_content,
        &req.loop_steps,
        stream,
        system_prompt,
    )
}

/// Structured output `response_format` tier for OpenAI-compatible local/non-native providers.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ResponseFormatMode {
    StrictJsonSchema,
    JsonObject,
    None,
}

/// Returns true when a non-native OpenAI-compatible provider should request structured JSON output
/// (`response_format`: `json_schema` strict -> `json_object` -> fallback) for edit-mode turns.
pub fn wants_openai_json_response_format(req: &CopilotRunRequest) -> bool {
    !req.lightweight
        && !req.is_read_only()
        && !uses_native_tools(req)
        && matches!(
            req.provider.kind,
            ProviderKind::Ollama
                | ProviderKind::LmStudio
                | ProviderKind::LocalHttp
                | ProviderKind::RemoteHttps
                | ProviderKind::Mistral
                | ProviderKind::Groq
        )
}

/// Initial `response_format` tier selected for `req`.
pub fn initial_response_format_mode(req: &CopilotRunRequest) -> ResponseFormatMode {
    if !wants_openai_json_response_format(req) {
        return ResponseFormatMode::None;
    }
    if matches!(
        req.provider.kind,
        ProviderKind::Ollama
            | ProviderKind::LmStudio
            | ProviderKind::LocalHttp
            | ProviderKind::Mistral
            | ProviderKind::Groq
            | ProviderKind::RemoteHttps
    ) {
        ResponseFormatMode::StrictJsonSchema
    } else {
        ResponseFormatMode::JsonObject
    }
}

pub fn build_provider_chat_body_with_parts(
    req: &CopilotRunRequest,
    prior_history: &[HistoryMessage],
    context_block: &str,
    user_prompt: &str,
    loop_steps: &[LoopStep],
    stream: bool,
    system_prompt: &str,
) -> Result<String, ConsorsOfficeError> {
    build_provider_chat_body_with_all_parts(
        req,
        prior_history,
        context_block,
        "",
        user_prompt,
        loop_steps,
        stream,
        system_prompt,
    )
}

struct ChatEncodeArgs<'a> {
    req: &'a CopilotRunRequest,
    model: &'a str,
    prior_history: &'a [HistoryMessage],
    context_block: &'a str,
    volatile_state: &'a str,
    user_prompt: &'a str,
    loop_steps: &'a [LoopStep],
    images: &'a [ImageInput],
    stream: bool,
    system_prompt: &'a str,
    effort: Option<ReasoningEffort>,
    base_cap: u32,
    is_reasoning: bool,
    require_zdr: bool,
    response_format: ResponseFormatMode,
}

fn preallocate_request_buf(args: &ChatEncodeArgs<'_>) -> String {
    String::with_capacity(
        args.system_prompt.len()
            + args.context_block.len()
            + args.volatile_state.len()
            + args.user_prompt.len()
            + 1024,
    )
}

/// Claude 4.6+ / 5.x 허용목록: 공식 Anthropic 호스트에서 `adaptive` thinking + `output_config.effort`를 사용한다.
fn is_claude_adaptive_thinking_model(model: &str) -> bool {
    const ALLOW_PREFIXES: &[&str] = &[
        "claude-opus-4-6",
        "claude-sonnet-4-6",
        "claude-opus-4-7",
        "claude-opus-4-8",
        "claude-opus-5",
        "claude-sonnet-5",
        "claude-haiku-5",
        "claude-fable",
        "claude-mythos",
    ];
    let lower = model.trim().to_ascii_lowercase();
    let tail = lower
        .find("claude-")
        .map_or(lower.as_str(), |i| &lower[i..]);
    if ALLOW_PREFIXES.iter().any(|p| tail.starts_with(p)) {
        return true;
    }
    for fam in [
        "claude-opus-",
        "claude-sonnet-",
        "claude-haiku-",
        "claude-fable-",
    ] {
        if let Some(rest) = tail.strip_prefix(fam) {
            let major = rest
                .bytes()
                .take_while(u8::is_ascii_digit)
                .fold(0u32, |acc, b| acc.saturating_mul(10) + u32::from(b - b'0'));
            if major >= 5 {
                return true;
            }
        }
    }
    false
}

fn serialize_anthropic_request(args: &ChatEncodeArgs<'_>) -> String {
    let turns = assemble_ordered_turns_with_volatile_and_images(
        args.req,
        args.prior_history,
        args.context_block,
        args.volatile_state,
        args.user_prompt,
        args.loop_steps,
        true,
        args.images,
    );
    let thinking_budget = if args.req.lightweight {
        0
    } else {
        args.effort
            .filter(|_| args.is_reasoning)
            .map_or(0, ReasoningEffort::budget_tokens)
    };
    let max_tokens = args.base_cap + thinking_budget;
    let official = is_official_anthropic_host(&args.req.provider.base_url);
    let allow_cache =
        !args.require_zdr && !args.req.lightweight && args.req.command.is_none() && official;
    let cache_system = !has_emitted_tools(args.req);
    let use_adaptive = official && is_claude_adaptive_thinking_model(args.model);

    let mut out = preallocate_request_buf(args);
    out.push_str("{\"model\":");
    push_json_str(&mut out, args.model);
    let _ = write!(out, ",\"max_tokens\":{max_tokens}");
    write_anthropic_system_and_messages(
        &mut out,
        args.system_prompt,
        &turns,
        official,
        allow_cache,
        cache_system,
    );
    write_provider_tools_field(&mut out, args.req, args.stream, args.require_zdr);
    if !args.req.lightweight {
        if let Some(level) = args.effort.filter(|_| args.is_reasoning) {
            if use_adaptive {
                out.push_str(",\"thinking\":{\"type\":\"adaptive\",\"display\":\"summarized\"},\"output_config\":{\"effort\":");
                push_json_str(&mut out, level.as_str());
                out.push('}');
            } else {
                let _ = write!(
                    out,
                    ",\"thinking\":{{\"type\":\"enabled\",\"budget_tokens\":{thinking_budget}}}"
                );
            }
        } else if !args.is_reasoning {
            out.push_str(",\"temperature\":0.2");
        }
    }
    if args.stream {
        out.push_str(",\"stream\":true");
    }
    out.push('}');
    out
}

fn serialize_gemini_request(args: &ChatEncodeArgs<'_>) -> String {
    let turns = assemble_ordered_turns_with_volatile_and_images(
        args.req,
        args.prior_history,
        args.context_block,
        args.volatile_state,
        args.user_prompt,
        args.loop_steps,
        true,
        args.images,
    );
    let gen34 = is_gemini_gen3_or_newer(args.model);
    let budget = if args.req.lightweight {
        0
    } else {
        args.effort
            .filter(|_| args.is_reasoning || gen34)
            .map_or(0, ReasoningEffort::budget_tokens)
    };
    let max_output_tokens = args.base_cap + budget;

    let mut out = preallocate_request_buf(args);
    out.push_str("{\"systemInstruction\":{\"parts\":[{\"text\":");
    push_json_str(&mut out, args.system_prompt);
    out.push_str("}]}");
    write_google_contents(&mut out, &turns);
    write_provider_tools_field(&mut out, args.req, args.stream, args.require_zdr);
    out.push_str(",\"generationConfig\":{");
    if !gen34 && !args.is_reasoning && budget == 0 {
        out.push_str("\"temperature\":0.2,");
    }
    let _ = write!(out, "\"maxOutputTokens\":{max_output_tokens}");
    if !args.req.lightweight {
        if gen34 {
            if let Some(level) = args.effort {
                out.push_str(",\"thinkingConfig\":{\"includeThoughts\":true,\"thinkingLevel\":");
                push_json_str(&mut out, level.as_str());
                out.push('}');
            }
        } else if budget > 0 {
            let _ = write!(
                out,
                ",\"thinkingConfig\":{{\"includeThoughts\":true,\"thinkingBudget\":{budget}}}"
            );
        }
    }
    out.push_str("}}");
    out
}

fn serialize_openai_request(args: &ChatEncodeArgs<'_>) -> String {
    let kind = args.req.provider.kind;
    let turns = assemble_ordered_turns_with_volatile_and_images(
        args.req,
        args.prior_history,
        args.context_block,
        args.volatile_state,
        args.user_prompt,
        args.loop_steps,
        false,
        args.images,
    );
    let mut out = preallocate_request_buf(args);
    out.push_str("{\"model\":");
    push_json_str(&mut out, args.model);
    write_openai_messages_with_cache(
        &mut out,
        args.system_prompt,
        &turns,
        !args.require_zdr && is_openrouter_anthropic_cache(args.req),
        !args.require_zdr && !has_emitted_tools(args.req),
    );
    let (cap_field, cap) = openai_token_limit_spec(kind, args.base_cap, args.effort);
    let _ = write!(out, ",\"{cap_field}\":{cap}");
    write_provider_tools_field(&mut out, args.req, args.stream, args.require_zdr);
    match args.response_format {
        ResponseFormatMode::StrictJsonSchema => {
            let schema = build_strict_response_format_schema(args.req);
            out.push_str(",\"response_format\":{\"type\":\"json_schema\",\"json_schema\":{\"name\":\"copilot_turn\",\"strict\":true,\"schema\":");
            out.push_str(&schema);
            out.push_str("}}");
        }
        ResponseFormatMode::JsonObject => {
            out.push_str(",\"response_format\":{\"type\":\"json_object\"}");
        }
        ResponseFormatMode::None => {}
    }

    if args.require_zdr {
        if matches!(kind, ProviderKind::OpenAi | ProviderKind::AzureOpenAi) {
            out.push_str(",\"store\":false");
        } else if kind == ProviderKind::OpenRouter {
            out.push_str(",\"provider\":{\"zdr\":true,\"data_collection\":\"deny\"}");
        }
    } else if (kind == ProviderKind::OpenAi && is_official_openai_host(&args.req.provider.base_url))
        || kind == ProviderKind::AzureOpenAi
    {
        let key = build_prompt_cache_key(args.req);
        out.push_str(",\"prompt_cache_key\":");
        push_json_str(&mut out, &key);
    } else if kind == ProviderKind::OpenRouter
        && is_official_openrouter_host(&args.req.provider.base_url)
    {
        let key = build_prompt_cache_key(args.req);
        out.push_str(",\"session_id\":");
        push_json_str(&mut out, &key);
    }

    if !args.req.lightweight && args.is_reasoning {
        if let Some(level) = args.effort {
            if kind == ProviderKind::OpenRouter {
                out.push_str(",\"reasoning\":{\"effort\":");
                push_json_str(&mut out, level.as_str());
                out.push('}');
            } else if kind == ProviderKind::DeepSeek {
                out.push_str(",\"thinking\":{\"type\":\"enabled\"},\"reasoning_effort\":");
                push_json_str(&mut out, level.as_str());
            } else if matches!(
                kind,
                ProviderKind::OpenAi
                    | ProviderKind::AzureOpenAi
                    | ProviderKind::Xai
                    | ProviderKind::Mistral
                    | ProviderKind::Groq
            ) {
                out.push_str(",\"reasoning_effort\":");
                push_json_str(&mut out, level.as_str());
            }
        }
    } else if !args.is_reasoning {
        out.push_str(",\"temperature\":0.2");
    }

    if args.stream {
        out.push_str(",\"stream\":true");
        if supports_openai_stream_usage(args.req) {
            out.push_str(",\"stream_options\":{\"include_usage\":true}");
        }
    }
    out.push('}');
    out
}

#[expect(
    clippy::too_many_arguments,
    reason = "provider payload builder passes prompt segments explicitly"
)]
pub fn build_provider_chat_body_with_all_parts(
    req: &CopilotRunRequest,
    prior_history: &[HistoryMessage],
    context_block: &str,
    volatile_state: &str,
    user_prompt: &str,
    loop_steps: &[LoopStep],
    stream: bool,
    system_prompt: &str,
) -> Result<String, ConsorsOfficeError> {
    build_provider_chat_body_with_zdr(
        req,
        prior_history,
        context_block,
        volatile_state,
        user_prompt,
        loop_steps,
        stream,
        system_prompt,
        false,
    )
}

#[expect(
    clippy::too_many_arguments,
    reason = "provider payload builder passes prompt segments and ZDR toggle explicitly"
)]
pub fn build_provider_chat_body_with_zdr(
    req: &CopilotRunRequest,
    prior_history: &[HistoryMessage],
    context_block: &str,
    volatile_state: &str,
    user_prompt: &str,
    loop_steps: &[LoopStep],
    stream: bool,
    system_prompt: &str,
    require_zdr: bool,
) -> Result<String, ConsorsOfficeError> {
    build_provider_chat_body_with_options(
        req,
        prior_history,
        context_block,
        volatile_state,
        user_prompt,
        loop_steps,
        stream,
        system_prompt,
        require_zdr,
        false,
    )
}

#[expect(
    clippy::too_many_arguments,
    reason = "provider payload builder passes prompt segments, ZDR toggle, and response_format fallback explicitly"
)]
pub fn build_provider_chat_body_with_options(
    req: &CopilotRunRequest,
    prior_history: &[HistoryMessage],
    context_block: &str,
    volatile_state: &str,
    user_prompt: &str,
    loop_steps: &[LoopStep],
    stream: bool,
    system_prompt: &str,
    require_zdr: bool,
    disable_response_format: bool,
) -> Result<String, ConsorsOfficeError> {
    build_provider_chat_body_with_images(
        req,
        prior_history,
        context_block,
        volatile_state,
        user_prompt,
        loop_steps,
        req.vision_images(),
        stream,
        system_prompt,
        require_zdr,
        disable_response_format,
    )
}

#[expect(
    clippy::too_many_arguments,
    reason = "provider payload builder passes prompt segments, redacted images, ZDR toggle, and response_format fallback explicitly"
)]
pub fn build_provider_chat_body_with_images(
    req: &CopilotRunRequest,
    prior_history: &[HistoryMessage],
    context_block: &str,
    volatile_state: &str,
    user_prompt: &str,
    loop_steps: &[LoopStep],
    images: &[ImageInput],
    stream: bool,
    system_prompt: &str,
    require_zdr: bool,
    disable_response_format: bool,
) -> Result<String, ConsorsOfficeError> {
    let rf_mode = if disable_response_format {
        ResponseFormatMode::None
    } else {
        initial_response_format_mode(req)
    };
    build_provider_chat_body_with_response_format(
        req,
        prior_history,
        context_block,
        volatile_state,
        user_prompt,
        loop_steps,
        images,
        stream,
        system_prompt,
        require_zdr,
        rf_mode,
    )
}

#[expect(
    clippy::too_many_arguments,
    reason = "provider payload builder passes prompt segments, redacted images, ZDR toggle, and response_format tier explicitly"
)]
pub fn build_provider_chat_body_with_response_format(
    req: &CopilotRunRequest,
    prior_history: &[HistoryMessage],
    context_block: &str,
    volatile_state: &str,
    user_prompt: &str,
    loop_steps: &[LoopStep],
    images: &[ImageInput],
    stream: bool,
    system_prompt: &str,
    require_zdr: bool,
    response_format: ResponseFormatMode,
) -> Result<String, ConsorsOfficeError> {
    let model = req.provider.model.trim();
    if model.is_empty() {
        return Err(ConsorsOfficeError::InvalidArgument(
            "모델 설정에서 사용할 모델을 먼저 선택하세요.".to_string(),
        ));
    }
    let args = ChatEncodeArgs {
        req,
        model,
        prior_history,
        context_block,
        volatile_state,
        user_prompt,
        loop_steps,
        images,
        stream,
        system_prompt,
        effort: req.effective_reasoning_effort(),
        base_cap: req.effective_output_base_cap(),
        is_reasoning: infer_reasoning_support(model),
        require_zdr,
        response_format,
    };
    let body = match req.provider.kind {
        ProviderKind::Anthropic => serialize_anthropic_request(&args),
        ProviderKind::Google => serialize_gemini_request(&args),
        _ => serialize_openai_request(&args),
    };
    if body.len() > MAX_LLM_REQUEST_BYTES {
        return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
            "모델 요청 본문 크기({} bytes)가 상한({MAX_LLM_REQUEST_BYTES} bytes)을 초과했습니다.",
            body.len()
        )));
    }
    Ok(body)
}

fn append_thinking_line(buf: &mut String, segment: &str) {
    if !segment.is_empty() {
        if !buf.is_empty() {
            buf.push('\n');
        }
        buf.push_str(segment);
    }
}

fn decode_anthropic_content(
    root: &[(String, StrictJsonValue)],
    text_out: &mut String,
    thinking_out: &mut String,
    tools_out: &mut Vec<NativeToolInvocation>,
) -> bool {
    let Some(blocks) =
        StrictJsonValue::get_field(root, "content").and_then(StrictJsonValue::as_array)
    else {
        return false;
    };
    let mut matched = false;
    for block in blocks.iter().filter_map(StrictJsonValue::as_object) {
        match StrictJsonValue::get_str(block, "type").unwrap_or("") {
            "thinking" => {
                if let Some(t) = StrictJsonValue::get_str(block, "thinking") {
                    append_thinking_line(thinking_out, t);
                }
            }
            "text" => {
                if let Some(t) = StrictJsonValue::get_str(block, "text") {
                    text_out.push_str(t);
                    matched = true;
                }
            }
            "tool_use" => {
                if let Some(name) = StrictJsonValue::get_str(block, "name") {
                    let id = StrictJsonValue::get_str(block, "id").and_then(sanitize_tool_id_value);
                    let input = StrictJsonValue::get_field(block, "input")
                        .cloned()
                        .unwrap_or_else(|| StrictJsonValue::Object(Vec::new()));
                    tools_out.push(NativeToolInvocation {
                        id,
                        name: name.to_string(),
                        arguments: NativeToolArguments::Parsed(input),
                    });
                    matched = true;
                }
            }
            _ => {}
        }
    }
    matched
}

fn decode_gemini_candidates(
    root: &[(String, StrictJsonValue)],
    text_out: &mut String,
    thinking_out: &mut String,
    tools_out: &mut Vec<NativeToolInvocation>,
) -> bool {
    let Some(parts) = StrictJsonValue::get_field(root, "candidates")
        .and_then(StrictJsonValue::as_array)
        .and_then(|arr| arr.first())
        .and_then(StrictJsonValue::as_object)
        .and_then(|cand| StrictJsonValue::get_field(cand, "content"))
        .and_then(StrictJsonValue::as_object)
        .and_then(|content| StrictJsonValue::get_field(content, "parts"))
        .and_then(StrictJsonValue::as_array)
    else {
        return false;
    };
    let mut matched = false;
    for part in parts.iter().filter_map(StrictJsonValue::as_object) {
        if let Some(t) = StrictJsonValue::get_str(part, "text") {
            let is_thought = StrictJsonValue::get_field(part, "thought")
                .and_then(StrictJsonValue::as_bool)
                .unwrap_or(false);
            if is_thought {
                append_thinking_line(thinking_out, t);
            } else {
                text_out.push_str(t);
                matched = true;
            }
        }
        if let Some(fc) =
            StrictJsonValue::get_field(part, "functionCall").and_then(StrictJsonValue::as_object)
        {
            if let Some(name) = StrictJsonValue::get_str(fc, "name") {
                let id = StrictJsonValue::get_str(fc, "id").and_then(sanitize_tool_id_value);
                let args = StrictJsonValue::get_field(fc, "args")
                    .cloned()
                    .unwrap_or_else(|| StrictJsonValue::Object(Vec::new()));
                tools_out.push(NativeToolInvocation {
                    id,
                    name: name.to_string(),
                    arguments: NativeToolArguments::Parsed(args),
                });
                matched = true;
            }
        }
    }
    matched
}

fn decode_openai_choices(
    root: &[(String, StrictJsonValue)],
    text_out: &mut String,
    thinking_out: &mut String,
    tools_out: &mut Vec<NativeToolInvocation>,
) -> bool {
    let Some(choice) = StrictJsonValue::get_field(root, "choices")
        .and_then(StrictJsonValue::as_array)
        .and_then(|arr| arr.first())
        .and_then(StrictJsonValue::as_object)
    else {
        return false;
    };
    let mut matched = false;
    if let Some(msg) = StrictJsonValue::get_field(choice, "message")
        .or_else(|| StrictJsonValue::get_field(choice, "delta"))
        .and_then(StrictJsonValue::as_object)
    {
        if let Some(c) = StrictJsonValue::get_str(msg, "content").filter(|s| !s.is_empty()) {
            text_out.push_str(c);
            matched = true;
        }
        if let Some(r) = StrictJsonValue::get_str(msg, "reasoning")
            .or_else(|| StrictJsonValue::get_str(msg, "reasoning_content"))
            .filter(|s| !s.is_empty())
        {
            thinking_out.push_str(r);
        }
        if let Some(tcs) =
            StrictJsonValue::get_field(msg, "tool_calls").and_then(StrictJsonValue::as_array)
        {
            for tc in tcs.iter().filter_map(StrictJsonValue::as_object) {
                let Some(fn_obj) =
                    StrictJsonValue::get_field(tc, "function").and_then(StrictJsonValue::as_object)
                else {
                    continue;
                };
                if let Some(name) = StrictJsonValue::get_str(fn_obj, "name") {
                    let id = StrictJsonValue::get_str(tc, "id").and_then(sanitize_tool_id_value);
                    let arguments = StrictJsonValue::get_str(fn_obj, "arguments")
                        .unwrap_or("{}")
                        .to_string();
                    tools_out.push(NativeToolInvocation {
                        id,
                        name: name.to_string(),
                        arguments: NativeToolArguments::Json(arguments),
                    });
                    matched = true;
                }
            }
        }
        if matched {
            return true;
        }
    }
    if let Some(text) = StrictJsonValue::get_str(choice, "text") {
        text_out.push_str(text);
        return true;
    }
    false
}

fn extract_from_root_object(
    kind: ProviderKind,
    root: &[(String, StrictJsonValue)],
    raw_fallback: Option<&str>,
    text_out: &mut String,
    thinking_out: &mut String,
    tools_out: &mut Vec<NativeToolInvocation>,
) -> bool {
    if kind == ProviderKind::Anthropic
        && decode_anthropic_content(root, text_out, thinking_out, tools_out)
    {
        return true;
    }
    if decode_gemini_candidates(root, text_out, thinking_out, tools_out) {
        return true;
    }
    if decode_openai_choices(root, text_out, thinking_out, tools_out) {
        return true;
    }
    if let Some(raw) = raw_fallback {
        if StrictJsonValue::get_str(root, "reply").is_some() {
            text_out.push_str(raw);
            return true;
        }
    }
    false
}

pub struct CompletionExtract {
    pub content: String,
    pub reasoning: String,
    pub usage: Option<TokenUsage>,
    pub truncated: bool,
}

fn check_root_error_and_safety(
    root: &[(String, StrictJsonValue)],
) -> Result<bool, ConsorsOfficeError> {
    if let Some(err) = StrictJsonValue::get_field(root, "error") {
        let msg = err
            .as_object()
            .and_then(|o| StrictJsonValue::get_str(o, "message"))
            .or_else(|| err.as_str())
            .unwrap_or("모델 서버가 오류를 반환했습니다.");
        let sanitized = super::wire_error::mask_secrets(msg);
        return Err(ConsorsOfficeError::InvalidArgument(sanitized));
    }
    if StrictJsonValue::get_str(root, "stop_reason") == Some("refusal") {
        return Err(ConsorsOfficeError::InvalidArgument(
            "안전 정책으로 모델 응답이 거부되었습니다 (refusal).".to_string(),
        ));
    }
    if let Some(block) = StrictJsonValue::get_field(root, "promptFeedback")
        .and_then(StrictJsonValue::as_object)
        .and_then(|pf| StrictJsonValue::get_str(pf, "blockReason"))
        .filter(|s| !s.is_empty())
    {
        return Err(ConsorsOfficeError::InvalidArgument(format!(
            "안전 정책으로 모델 응답이 차단되었습니다 ({block})."
        )));
    }
    let mut truncated = StrictJsonValue::get_str(root, "stop_reason") == Some("max_tokens");
    if let Some(choice) = StrictJsonValue::get_field(root, "choices")
        .and_then(StrictJsonValue::as_array)
        .and_then(|a| a.first())
        .and_then(StrictJsonValue::as_object)
    {
        let fr = StrictJsonValue::get_str(choice, "finish_reason");
        let refusal = StrictJsonValue::get_field(choice, "message")
            .and_then(StrictJsonValue::as_object)
            .and_then(|m| StrictJsonValue::get_str(m, "refusal"))
            .filter(|s| !s.is_empty());
        if fr == Some("content_filter") || refusal.is_some() {
            return Err(ConsorsOfficeError::InvalidArgument(
                "안전 정책으로 모델 응답이 거부되었습니다 (content_filter).".to_string(),
            ));
        }
        truncated |= fr == Some("length");
    }
    if let Some(cand) = StrictJsonValue::get_field(root, "candidates")
        .and_then(StrictJsonValue::as_array)
        .and_then(|a| a.first())
        .and_then(StrictJsonValue::as_object)
    {
        if let Some(fr) = StrictJsonValue::get_str(cand, "finishReason") {
            if matches!(
                fr,
                "SAFETY"
                    | "RECITATION"
                    | "PROHIBITED_CONTENT"
                    | "BLOCKLIST"
                    | "SPII"
                    | "IMAGE_SAFETY"
            ) {
                return Err(ConsorsOfficeError::InvalidArgument(format!(
                    "안전 정책으로 모델 응답이 차단되었습니다 ({fr})."
                )));
            }
            if fr == "MALFORMED_FUNCTION_CALL" {
                return Err(ConsorsOfficeError::InvalidArgument(
                    "모델이 잘못된 도구 호출을 생성했습니다 (MALFORMED_FUNCTION_CALL).".to_string(),
                ));
            }
            truncated |= fr == "MAX_TOKENS";
        }
    }
    Ok(truncated)
}

pub fn extract_provider_completion(
    kind: ProviderKind,
    raw_json: &str,
) -> Result<(String, String), ConsorsOfficeError> {
    let out = extract_provider_completion_full(kind, raw_json)?;
    Ok((out.content, out.reasoning))
}

pub fn extract_provider_completion_with_usage(
    kind: ProviderKind,
    raw_json: &str,
) -> Result<(String, String, Option<TokenUsage>), ConsorsOfficeError> {
    let out = extract_provider_completion_full(kind, raw_json)?;
    Ok((out.content, out.reasoning, out.usage))
}

pub fn extract_provider_completion_full(
    kind: ProviderKind,
    raw_json: &str,
) -> Result<CompletionExtract, ConsorsOfficeError> {
    let parsed = StrictJsonValue::parse(raw_json).map_err(|_| {
        ConsorsOfficeError::InvalidArgument("모델 응답이 유효한 JSON이 아닙니다.".to_string())
    })?;
    let mut text_out = String::new();
    let mut thinking_out = String::new();
    let mut tools_out = Vec::new();
    let mut usage = TokenUsage::default();
    let mut has_usage = false;
    let mut truncated = false;

    if let Some(arr) = parsed.as_array() {
        let mut any_matched = false;
        for obj in arr.iter().filter_map(StrictJsonValue::as_object) {
            truncated |= check_root_error_and_safety(obj)?;
            if let Some(u) = extract_usage_from_root(kind, obj) {
                usage.merge_latest(u);
                has_usage = true;
            }
            any_matched |= extract_from_root_object(
                kind,
                obj,
                None,
                &mut text_out,
                &mut thinking_out,
                &mut tools_out,
            );
        }
        if any_matched && (!text_out.is_empty() || !tools_out.is_empty()) {
            let content = synthesize_completion_from_tools(text_out, &tools_out)?;
            return Ok(CompletionExtract {
                content,
                reasoning: thinking_out,
                usage: has_usage.then_some(usage),
                truncated,
            });
        }
        return Err(ConsorsOfficeError::InvalidArgument(
            "모델 응답 배열에서 메시지 본문을 찾을 수 없습니다.".to_string(),
        ));
    }

    let root = parsed.as_object().ok_or_else(|| {
        ConsorsOfficeError::InvalidArgument(
            "모델 응답 루트는 JSON 객체 또는 배열이어야 합니다.".to_string(),
        )
    })?;
    truncated |= check_root_error_and_safety(root)?;
    if let Some(u) = extract_usage_from_root(kind, root) {
        usage.merge_latest(u);
        has_usage = true;
    }
    if extract_from_root_object(
        kind,
        root,
        Some(raw_json),
        &mut text_out,
        &mut thinking_out,
        &mut tools_out,
    ) && (!text_out.is_empty() || !tools_out.is_empty())
    {
        let content = synthesize_completion_from_tools(text_out, &tools_out)?;
        return Ok(CompletionExtract {
            content,
            reasoning: thinking_out,
            usage: has_usage.then_some(usage),
            truncated,
        });
    }
    Err(ConsorsOfficeError::InvalidArgument(
        "모델 응답에서 메시지 본문을 찾을 수 없습니다.".to_string(),
    ))
}

pub use super::provider_models::{
    infer_reasoning_support, infer_vision_support, parse_discovered_models,
    serialize_models_response,
};

/// 요청 모델이 이미지 입력을 받을 수 있는지 판별한다(미지원이면 텍스트 경로로 폴백).
pub fn supports_vision(kind: ProviderKind, model: &str) -> bool {
    match kind {
        ProviderKind::DeepSeek => {
            let lower = model.to_ascii_lowercase();
            lower.contains("vision")
                || lower.contains("llava")
                || lower.contains("-vl")
                || lower.contains("vl-")
        }
        _ => infer_vision_support(model),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn inline_provider_tool_arguments_arrive_parsed_and_openai_strings_stay_raw() {
        let anthropic = r#"{"content":[{"type":"tool_use","name":"doc.append","input":{"kind":"doc.append","text":"가"}}]}"#;
        let parsed = StrictJsonValue::parse(anthropic).unwrap();
        let mut text = String::new();
        let mut thinking = String::new();
        let mut tools = Vec::new();
        assert!(decode_anthropic_content(
            parsed.as_object().unwrap(),
            &mut text,
            &mut thinking,
            &mut tools
        ));
        assert!(matches!(tools[0].arguments, NativeToolArguments::Parsed(_)));

        let gemini = r#"{"candidates":[{"content":{"parts":[{"functionCall":{"name":"doc.append","args":{"kind":"doc.append","text":"가"}}}]}}]}"#;
        let parsed = StrictJsonValue::parse(gemini).unwrap();
        text.clear();
        tools.clear();
        assert!(decode_gemini_candidates(
            parsed.as_object().unwrap(),
            &mut text,
            &mut thinking,
            &mut tools
        ));
        assert!(matches!(tools[0].arguments, NativeToolArguments::Parsed(_)));

        let openai = r#"{"choices":[{"message":{"tool_calls":[{"function":{"name":"doc.append","arguments":"{\"kind\":\"doc.append\",\"text\":\"가\"}"}}]}}]}"#;
        let parsed = StrictJsonValue::parse(openai).unwrap();
        text.clear();
        tools.clear();
        assert!(decode_openai_choices(
            parsed.as_object().unwrap(),
            &mut text,
            &mut thinking,
            &mut tools
        ));
        assert!(matches!(tools[0].arguments, NativeToolArguments::Json(_)));
    }
}
