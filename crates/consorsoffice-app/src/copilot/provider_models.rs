//! 참조 구현: microsoft/FreeHand (MIT License, Copyright (c) Microsoft Corporation),
//! 커밋 `67a968330f376e5b3791e2778caf27cd908c5781`,
//! `src/freehand/runtime/providers.py:1189-1222` (Claude 5 / `NO_ADAPTIVE_THINKING` 판별).
//!
//! 공급자 모델 목록(`/v1/models`, Gemini `/models`) 파싱, 비대화 모델 필터링 및 추론 지원 판별.

use consorsoffice_formats::{ConsorsOfficeError, StrictJsonValue};
use std::fmt::Write as _;

use super::providers::DiscoveredModel;
use super::types::{push_json_str, ProviderKind, MAX_DISCOVERED_MODELS};

const NON_CHAT_PREFIXES: &[&str] = &[
    "tts-",
    "whisper",
    "dall-e",
    "babbage",
    "davinci-002",
    "imagen",
    "veo-",
];

const NON_CHAT_CONTAINS: &[&str] = &[
    "embedding",
    "-tts",
    "moderation",
    "rerank",
    "-transcribe",
    "-realtime-",
];

fn is_non_chat_model_id(id: &str) -> bool {
    let lower = id.to_ascii_lowercase();
    lower == "aqa"
        || NON_CHAT_PREFIXES.iter().any(|p| lower.starts_with(p))
        || NON_CHAT_CONTAINS.iter().any(|s| lower.contains(s))
}

const REASONING_HEAD_PREFIXES: &[&str] = &["o1", "o3", "o4"];
const REASONING_CONTAINS: &[&str] = &[
    "reason",
    "thinking",
    "r1",
    "qwq",
    "/o1",
    "/o3",
    "/o4",
    "gpt-5",
    "gpt-6",
    "gpt-oss",
    "claude-3-7",
    "claude-sonnet-4",
    "claude-opus-4",
    "claude-haiku-4",
    "claude-sonnet-5",
    "claude-opus-5",
    "claude-haiku-5",
    "claude-fable",
    "claude-mythos",
    "claude-4",
    "claude-5",
    "gemini-2.5",
    "gemini-3",
    "gemini-4",
    "deepseek-v3.2",
    "deepseek-v4",
    "kimi-k2",
    "kimi-k3",
    "glm-4.5",
    "glm-4.6",
    "glm-4.7",
    "glm-5",
    "minimax-m2",
    "minimax-m3",
    "minimax-m4",
    "magistral",
    "mistral-large-4",
    "mistral-medium-26",
    "mistral-medium-3",
    "grok-3-mini",
    "grok-4",
    "qwen3",
    "qwen4",
];
const REASONING_PARAM_KEYS: &[&str] = &["reasoning", "reasoning_effort", "include_reasoning"];

pub fn infer_reasoning_support(id: &str) -> bool {
    let lower = id
        .strip_prefix("models/")
        .unwrap_or(id)
        .to_ascii_lowercase();
    if lower.contains("flash-lite") && lower.contains("gemini-2.5") {
        return false;
    }
    REASONING_HEAD_PREFIXES.iter().any(|p| lower.starts_with(p))
        || REASONING_CONTAINS.iter().any(|s| lower.contains(s))
}

fn has_explicit_reasoning_meta(obj: &[(String, StrictJsonValue)]) -> Option<bool> {
    if StrictJsonValue::get_field(obj, "effort").is_some() {
        return Some(true);
    }
    if let Some(thinking) = StrictJsonValue::get_field(obj, "thinking") {
        if let Some(flag) = thinking.as_bool() {
            return Some(flag);
        }
        if thinking.as_object().is_some() {
            return Some(true);
        }
    }
    if StrictJsonValue::get_field(obj, "supported_parameters")
        .and_then(StrictJsonValue::as_array)
        .is_some_and(|params| {
            params
                .iter()
                .filter_map(StrictJsonValue::as_str)
                .any(|key| REASONING_PARAM_KEYS.contains(&key))
        })
    {
        return Some(true);
    }
    None
}

fn is_safe_discovered_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 150
        && !id.contains("..")
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b':' | b'/'))
}

fn build_discovered_model(
    obj: &[(String, StrictJsonValue)],
    id: &str,
    name_keys: [&str; 2],
    ctx_keys: [&str; 2],
) -> Option<DiscoveredModel> {
    if !is_safe_discovered_id(id) || is_non_chat_model_id(id) {
        return None;
    }
    let name = name_keys
        .into_iter()
        .find_map(|k| StrictJsonValue::get_str(obj, k))
        .filter(|s| !s.trim().is_empty())
        .unwrap_or(id)
        .trim()
        .to_string();
    let context_window = ctx_keys
        .into_iter()
        .find_map(|k| StrictJsonValue::get_field(obj, k))
        .and_then(StrictJsonValue::as_u64)
        .and_then(|v| u32::try_from(v).ok());
    Some(DiscoveredModel {
        id: id.to_string(),
        name,
        context_window,
        supports_reasoning: has_explicit_reasoning_meta(obj)
            .unwrap_or_else(|| infer_reasoning_support(id)),
    })
}

fn parse_data_model_items(items: &[StrictJsonValue]) -> Vec<DiscoveredModel> {
    items
        .iter()
        .take(MAX_DISCOVERED_MODELS)
        .filter_map(StrictJsonValue::as_object)
        .filter_map(|obj| {
            let id = StrictJsonValue::get_str(obj, "id")?.trim();
            build_discovered_model(
                obj,
                id,
                ["display_name", "name"],
                ["context_window", "context_length"],
            )
        })
        .collect()
}

pub fn parse_discovered_models(
    kind: ProviderKind,
    raw_json: &str,
) -> Result<Vec<DiscoveredModel>, ConsorsOfficeError> {
    let parsed = StrictJsonValue::parse(raw_json).map_err(|_| {
        ConsorsOfficeError::InvalidArgument("모델 목록 응답이 유효한 JSON이 아닙니다.".to_string())
    })?;
    if let Some(arr) = parsed.as_array() {
        return Ok(parse_data_model_items(arr));
    }
    let root = parsed.as_object().ok_or_else(|| {
        ConsorsOfficeError::InvalidArgument(
            "모델 목록 루트는 JSON 객체 또는 배열이어야 합니다.".to_string(),
        )
    })?;
    if let Some(data_arr) =
        StrictJsonValue::get_field(root, "data").and_then(StrictJsonValue::as_array)
    {
        return Ok(parse_data_model_items(data_arr));
    }
    let Some(models_arr) =
        StrictJsonValue::get_field(root, "models").and_then(StrictJsonValue::as_array)
    else {
        return Ok(Vec::new());
    };
    Ok(models_arr
        .iter()
        .take(MAX_DISCOVERED_MODELS)
        .filter_map(StrictJsonValue::as_object)
        .filter(|obj| {
            kind != ProviderKind::Google
                || StrictJsonValue::get_field(obj, "supportedGenerationMethods")
                    .and_then(StrictJsonValue::as_array)
                    .is_none_or(|methods| {
                        methods
                            .iter()
                            .any(|m| m.as_str() == Some("generateContent"))
                    })
        })
        .filter_map(|obj| {
            let raw_name = StrictJsonValue::get_str(obj, "name")
                .or_else(|| StrictJsonValue::get_str(obj, "model"))?
                .trim();
            let clean_id = if kind == ProviderKind::Google {
                raw_name.strip_prefix("models/").unwrap_or(raw_name)
            } else {
                raw_name
            };
            build_discovered_model(
                obj,
                clean_id,
                ["displayName", "name"],
                ["inputTokenLimit", "context_window"],
            )
        })
        .collect())
}

pub fn serialize_models_response(
    kind: ProviderKind,
    models: &[DiscoveredModel],
    live: bool,
) -> String {
    let mut out = String::with_capacity(256 + models.len() * 96);
    out.push_str("{\"status\":\"ok\",\"provider\":");
    push_json_str(&mut out, kind.as_id());
    let _ = write!(out, ",\"live\":{live},\"models\":[");
    for (idx, m) in models.iter().enumerate() {
        if idx > 0 {
            out.push(',');
        }
        out.push_str("{\"id\":");
        push_json_str(&mut out, &m.id);
        out.push_str(",\"name\":");
        push_json_str(&mut out, &m.name);
        if let Some(ctx) = m.context_window {
            let _ = write!(out, ",\"contextWindow\":{ctx}");
        }
        let _ = write!(out, ",\"supportsReasoning\":{}}}", m.supports_reasoning);
    }
    out.push_str("]}");
    out
}

/// 모델 ID로 비전(이미지 입력) 지원 여부를 판별한다. 알 수 없는 모델은 텍스트 경로로 폴백하도록 false.
pub fn infer_vision_support(id: &str) -> bool {
    let lower = id
        .strip_prefix("models/")
        .unwrap_or(id)
        .trim()
        .to_ascii_lowercase();
    if lower.is_empty() {
        return false;
    }
    // 공급자 접두(`openai/gpt-4o`, `anthropic/claude-...`)를 떼고 모델 이름으로 판정한다.
    let tail = lower.rsplit('/').next().unwrap_or(lower.as_str());
    let has = |needle: &str| tail.contains(needle);
    if has("vision")
        || has("llava")
        || has("pixtral")
        || has("moondream")
        || has("internvl")
        || has("cogvlm")
        || has("minicpm-v")
        || tail.starts_with("vl-")
        || has("-vl-")
        || has("-vl")
        || has("gemma-3")
        || has("gemma3")
    {
        return true;
    }
    // DeepSeek 공개 모델은 텍스트 전용이다.
    if has("deepseek") {
        return false;
    }
    if has("gpt-3.5") || has("davinci") || has("babbage") || has("ada") {
        return false;
    }
    if has("gpt-4o")
        || has("gpt-4.1")
        || has("gpt-4.5")
        || has("gpt-4-turbo")
        || has("gpt-5")
        || has("gpt-6")
        || has("chatgpt-4o")
    {
        return true;
    }
    if tail.starts_with("o1") || tail.starts_with("o3") || tail.starts_with("o4") {
        return !(has("o1-mini") || has("o3-mini") || has("o1-preview"));
    }
    if has("claude-3")
        || has("claude-4")
        || has("claude-5")
        || has("claude-sonnet-4")
        || has("claude-opus-4")
        || has("claude-haiku-4")
        || has("claude-sonnet-5")
        || has("claude-opus-5")
        || has("claude-haiku-5")
        || has("claude-fable")
        || has("claude-mythos")
    {
        return true;
    }
    if has("gemini-") {
        return !(tail == "gemini-pro" || has("gemini-1.0-pro") && !has("vision"));
    }
    if has("grok-4") || has("grok-2-vision") {
        return true;
    }
    if has("llama-4") || has("mistral-small-3") || has("mistral-medium-3") {
        return true;
    }
    false
}
