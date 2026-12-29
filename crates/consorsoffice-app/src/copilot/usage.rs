//! 참조 구현: microsoft/FreeHand (MIT License, Copyright (c) Microsoft Corporation),
//! 커밋 `67a968330f376e5b3791e2778caf27cd908c5781`,
//! `src/freehand/runtime/providers.py:1106-1107` (OpenRouter `usage.cost` 추출).
//!
//! 공급자별(OpenAI Chat/Responses·DeepSeek·OpenRouter·Anthropic·Google) 공식 응답 사용량 파서.

use consorsoffice_formats::{ConsorsOfficeError, StrictJsonValue};
use std::fmt::Write as _;

use super::types::ProviderKind;

/// Hard budget caps enforced fail-closed before issuing LLM or tool requests.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct UsageLimits {
    pub max_requests: Option<u64>,
    pub max_tool_calls: Option<u64>,
    pub max_input_tokens: Option<u64>,
    pub max_output_tokens: Option<u64>,
    pub max_total_tokens: Option<u64>,
    pub max_cost_nano_usd: Option<u64>,
}

/// Cumulative usage snapshot evaluated against [`UsageLimits`].
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct RunUsage {
    pub requests: u64,
    pub tool_calls: u64,
    pub input_tokens: u64,
    pub output_tokens: u64,
    pub total_tokens: u64,
    pub cost_nano_usd: u64,
}

impl RunUsage {
    pub fn record_token_usage(&mut self, u: TokenUsage) {
        self.input_tokens = self.input_tokens.saturating_add(u.input_tokens);
        self.output_tokens = self.output_tokens.saturating_add(u.output_tokens);
        self.total_tokens = self.input_tokens.saturating_add(self.output_tokens);
        if let Some(cost) = u.cost_nano_usd {
            self.cost_nano_usd = self.cost_nano_usd.saturating_add(cost);
        }
    }
}

/// Fail-Closed error returned when a configured [`UsageLimits`] cap is reached or exceeded.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct UsageLimitExceeded {
    pub limit_kind: &'static str,
    pub current: u64,
    pub limit: u64,
}

impl UsageLimitExceeded {
    pub fn into_error(self) -> ConsorsOfficeError {
        ConsorsOfficeError::ResourceBudgetExceeded(format!(
            "코파일럿 사용량 상한({})에 도달해 요청이 중단되었습니다 (현재={}, 상한={}).",
            self.limit_kind, self.current, self.limit
        ))
    }
}

impl UsageLimits {
    pub const fn is_unbounded(self) -> bool {
        self.max_requests.is_none()
            && self.max_tool_calls.is_none()
            && self.max_input_tokens.is_none()
            && self.max_output_tokens.is_none()
            && self.max_total_tokens.is_none()
            && self.max_cost_nano_usd.is_none()
    }

    /// Checks cumulative usage before issuing a new LLM request (Fail-Closed).
    pub fn check_before_request(&self, usage: &RunUsage) -> Result<(), UsageLimitExceeded> {
        if let Some(limit) = self.max_requests {
            if usage.requests >= limit {
                return Err(UsageLimitExceeded {
                    limit_kind: "maxRequests",
                    current: usage.requests,
                    limit,
                });
            }
        }
        if let Some(limit) = self.max_tool_calls {
            if usage.tool_calls > limit {
                return Err(UsageLimitExceeded {
                    limit_kind: "maxToolCalls",
                    current: usage.tool_calls,
                    limit,
                });
            }
        }
        if let Some(limit) = self.max_input_tokens {
            if usage.input_tokens >= limit {
                return Err(UsageLimitExceeded {
                    limit_kind: "maxInputTokens",
                    current: usage.input_tokens,
                    limit,
                });
            }
        }
        if let Some(limit) = self.max_output_tokens {
            if usage.output_tokens >= limit {
                return Err(UsageLimitExceeded {
                    limit_kind: "maxOutputTokens",
                    current: usage.output_tokens,
                    limit,
                });
            }
        }
        let effective_total = usage
            .total_tokens
            .max(usage.input_tokens.saturating_add(usage.output_tokens));
        if let Some(limit) = self.max_total_tokens {
            if effective_total >= limit {
                return Err(UsageLimitExceeded {
                    limit_kind: "maxTotalTokens",
                    current: effective_total,
                    limit,
                });
            }
        }
        if let Some(limit) = self.max_cost_nano_usd {
            if usage.cost_nano_usd >= limit {
                return Err(UsageLimitExceeded {
                    limit_kind: "maxCostNanoUsd",
                    current: usage.cost_nano_usd,
                    limit,
                });
            }
        }
        Ok(())
    }

    /// Checks cumulative tool calls before executing another tool call (Fail-Closed).
    pub fn check_before_tool_call(&self, usage: &RunUsage) -> Result<(), UsageLimitExceeded> {
        if let Some(limit) = self.max_tool_calls {
            if usage.tool_calls >= limit {
                return Err(UsageLimitExceeded {
                    limit_kind: "maxToolCalls",
                    current: usage.tool_calls,
                    limit,
                });
            }
        }
        Ok(())
    }
}

fn opt_u64_field(
    obj: &[(String, StrictJsonValue)],
    key: &str,
) -> Result<Option<u64>, ConsorsOfficeError> {
    match StrictJsonValue::get_field(obj, key) {
        None | Some(StrictJsonValue::Null) => Ok(None),
        Some(v) => v.as_u64().map(Some).ok_or_else(|| {
            ConsorsOfficeError::InvalidArgument(format!(
                "JSON 필드 '{key}'는 0 이상의 정수여야 합니다."
            ))
        }),
    }
}

/// Parses optional `usageLimits` object from a `copilot_run` request.
pub fn parse_usage_limits(
    entries: &[(String, StrictJsonValue)],
) -> Result<Option<UsageLimits>, ConsorsOfficeError> {
    let Some(val) = StrictJsonValue::get_field(entries, "usageLimits") else {
        return Ok(None);
    };
    if matches!(val, StrictJsonValue::Null) {
        return Ok(None);
    }
    let obj = val.as_object().ok_or_else(|| {
        ConsorsOfficeError::InvalidArgument("'usageLimits' 필드는 객체여야 합니다.".to_string())
    })?;
    let limits = UsageLimits {
        max_requests: opt_u64_field(obj, "maxRequests")?,
        max_tool_calls: opt_u64_field(obj, "maxToolCalls")?,
        max_input_tokens: opt_u64_field(obj, "maxInputTokens")?,
        max_output_tokens: opt_u64_field(obj, "maxOutputTokens")?,
        max_total_tokens: opt_u64_field(obj, "maxTotalTokens")?,
        max_cost_nano_usd: opt_u64_field(obj, "maxCostNanoUsd")?,
    };
    Ok((!limits.is_unbounded()).then_some(limits))
}

/// Parses optional `usageSoFar` cumulative counters supplied by multi-turn callers.
pub fn parse_usage_so_far(
    entries: &[(String, StrictJsonValue)],
) -> Result<Option<RunUsage>, ConsorsOfficeError> {
    let Some(val) = StrictJsonValue::get_field(entries, "usageSoFar") else {
        return Ok(None);
    };
    if matches!(val, StrictJsonValue::Null) {
        return Ok(None);
    }
    let obj = val.as_object().ok_or_else(|| {
        ConsorsOfficeError::InvalidArgument("'usageSoFar' 필드는 객체여야 합니다.".to_string())
    })?;
    let input_tokens = opt_u64_field(obj, "inputTokens")?.unwrap_or(0);
    let output_tokens = opt_u64_field(obj, "outputTokens")?.unwrap_or(0);
    let total_tokens = opt_u64_field(obj, "totalTokens")?
        .unwrap_or_else(|| input_tokens.saturating_add(output_tokens));
    Ok(Some(RunUsage {
        requests: opt_u64_field(obj, "requests")?.unwrap_or(0),
        tool_calls: opt_u64_field(obj, "toolCalls")?.unwrap_or(0),
        input_tokens,
        output_tokens,
        total_tokens,
        cost_nano_usd: opt_u64_field(obj, "costNanoUsd")?.unwrap_or(0),
    }))
}

/// LLM 호출 단위 정규화 토큰 사용량 및 선택적 나노달러 비용.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct TokenUsage {
    pub input_tokens: u64,
    pub output_tokens: u64,
    pub cached_tokens: u64,
    pub cache_write_tokens: u64,
    pub reasoning_tokens: u64,
    /// OpenRouter 등 제공자가 직접 보고한 USD 비용을 10^-9 USD(nano-USD) 정수로 정규화한 값.
    pub cost_nano_usd: Option<u64>,
}

impl TokenUsage {
    pub const fn is_empty(self) -> bool {
        self.input_tokens == 0
            && self.output_tokens == 0
            && self.cached_tokens == 0
            && self.cache_write_tokens == 0
            && self.reasoning_tokens == 0
            && self.cost_nano_usd.is_none()
    }

    /// 스트리밍 중간·종료 청크(`message_start` -> `message_delta` 등)에서 단조 증가 최신값을 병합한다.
    pub fn merge_latest(&mut self, next: Self) {
        self.input_tokens = self.input_tokens.max(next.input_tokens);
        self.output_tokens = self.output_tokens.max(next.output_tokens);
        self.cached_tokens = self.cached_tokens.max(next.cached_tokens);
        self.cache_write_tokens = self.cache_write_tokens.max(next.cache_write_tokens);
        self.reasoning_tokens = self.reasoning_tokens.max(next.reasoning_tokens);
        self.cost_nano_usd = match (self.cost_nano_usd, next.cost_nano_usd) {
            (Some(a), Some(b)) => Some(a.max(b)),
            (a, b) => a.or(b),
        };
    }
}

fn find_usage_object<'a>(
    entries: &'a [(String, StrictJsonValue)],
    target_key: &str,
) -> Option<&'a [(String, StrictJsonValue)]> {
    for (k, v) in entries {
        if k == target_key {
            return v.as_object();
        }
    }
    None
}

fn scan_openai_input_details(entries: &[(String, StrictJsonValue)]) -> (Option<u64>, Option<u64>) {
    let mut cached = None;
    let mut cache_write = None;
    for (k, v) in entries {
        match k.as_str() {
            "cached_tokens" => cached = v.as_u64(),
            "cache_write_tokens" => cache_write = v.as_u64(),
            _ => {}
        }
    }
    (cached, cache_write)
}

fn scan_openai_output_details(entries: &[(String, StrictJsonValue)]) -> Option<u64> {
    for (k, v) in entries {
        if k == "reasoning_tokens" {
            return v.as_u64();
        }
    }
    None
}

/// OpenAI Chat Completions / Responses 및 호환(DeepSeek·OpenRouter·xAI) usage 스키마를 단일 패스로 해석한다.
fn parse_openai_usage_obj(entries: &[(String, StrictJsonValue)]) -> TokenUsage {
    let mut prompt_in = None;
    let mut responses_in = None;
    let mut completion_out = None;
    let mut responses_out = None;

    let mut prompt_details_cached = None;
    let mut input_details_cached = None;
    let mut flat_cached = None;
    let mut deepseek_cached = None;

    let mut prompt_details_write = None;
    let mut input_details_write = None;
    let mut flat_creation_write = None;
    let mut flat_write = None;

    let mut completion_details_reason = None;
    let mut output_details_reason = None;
    let mut flat_reason = None;
    let mut cost_nano_usd = None;

    for (k, v) in entries {
        match k.as_str() {
            "prompt_tokens" => prompt_in = v.as_u64(),
            "input_tokens" => responses_in = v.as_u64(),
            "completion_tokens" => completion_out = v.as_u64(),
            "output_tokens" => responses_out = v.as_u64(),
            "cached_tokens" => flat_cached = v.as_u64(),
            "prompt_cache_hit_tokens" => deepseek_cached = v.as_u64(),
            "cache_creation_input_tokens" => flat_creation_write = v.as_u64(),
            "cache_write_tokens" => flat_write = v.as_u64(),
            "reasoning_tokens" => flat_reason = v.as_u64(),
            "cost" => cost_nano_usd = v.as_scaled_u64(9),
            "prompt_tokens_details" => {
                if let Some(sub) = v.as_object() {
                    let (c, w) = scan_openai_input_details(sub);
                    prompt_details_cached = c;
                    prompt_details_write = w;
                }
            }
            "input_tokens_details" => {
                if let Some(sub) = v.as_object() {
                    let (c, w) = scan_openai_input_details(sub);
                    input_details_cached = c;
                    input_details_write = w;
                }
            }
            "completion_tokens_details" => {
                if let Some(sub) = v.as_object() {
                    completion_details_reason = scan_openai_output_details(sub);
                }
            }
            "output_tokens_details" => {
                if let Some(sub) = v.as_object() {
                    output_details_reason = scan_openai_output_details(sub);
                }
            }
            _ => {}
        }
    }

    TokenUsage {
        input_tokens: prompt_in.or(responses_in).unwrap_or(0),
        output_tokens: completion_out.or(responses_out).unwrap_or(0),
        cached_tokens: prompt_details_cached
            .or(input_details_cached)
            .or(flat_cached)
            .or(deepseek_cached)
            .unwrap_or(0),
        cache_write_tokens: prompt_details_write
            .or(input_details_write)
            .or(flat_creation_write)
            .or(flat_write)
            .unwrap_or(0),
        reasoning_tokens: completion_details_reason
            .or(output_details_reason)
            .or(flat_reason)
            .unwrap_or(0),
        cost_nano_usd,
    }
}

/// Anthropic Messages API `usage` 객체를 단일 패스로 해석한다.
/// 공식 API는 캐시 외 입력(`input_tokens`), 캐시 쓰기(`cache_creation_input_tokens`), 캐시 적중(`cache_read_input_tokens`)을 분리 보고한다.
fn parse_anthropic_usage_obj(entries: &[(String, StrictJsonValue)]) -> TokenUsage {
    let mut base_in = 0u64;
    let mut cache_create = 0u64;
    let mut cache_read = 0u64;
    let mut output_tokens = 0u64;
    let mut reasoning_tokens = 0u64;

    for (k, v) in entries {
        match k.as_str() {
            "input_tokens" => base_in = v.as_u64().unwrap_or(0),
            "cache_creation_input_tokens" => cache_create = v.as_u64().unwrap_or(0),
            "cache_read_input_tokens" => cache_read = v.as_u64().unwrap_or(0),
            "output_tokens" => output_tokens = v.as_u64().unwrap_or(0),
            "reasoning_tokens" => reasoning_tokens = v.as_u64().unwrap_or(0),
            _ => {}
        }
    }

    TokenUsage {
        input_tokens: base_in
            .saturating_add(cache_create)
            .saturating_add(cache_read),
        output_tokens,
        cached_tokens: cache_read,
        cache_write_tokens: cache_create,
        reasoning_tokens,
        cost_nano_usd: None,
    }
}

/// Google Gemini `usageMetadata` 객체를 단일 패스로 해석한다(`candidatesTokenCount + thoughtsTokenCount`).
fn parse_google_usage_obj(entries: &[(String, StrictJsonValue)]) -> TokenUsage {
    let mut prompt = 0u64;
    let mut candidates = 0u64;
    let mut thoughts = 0u64;
    let mut cached = 0u64;

    for (k, v) in entries {
        match k.as_str() {
            "promptTokenCount" => prompt = v.as_u64().unwrap_or(0),
            "candidatesTokenCount" => candidates = v.as_u64().unwrap_or(0),
            "thoughtsTokenCount" => thoughts = v.as_u64().unwrap_or(0),
            "cachedContentTokenCount" => cached = v.as_u64().unwrap_or(0),
            _ => {}
        }
    }

    TokenUsage {
        input_tokens: prompt,
        output_tokens: candidates.saturating_add(thoughts),
        cached_tokens: cached,
        cache_write_tokens: 0,
        reasoning_tokens: thoughts,
        cost_nano_usd: None,
    }
}

/// JSON 응답 루트(일반 응답 또는 SSE 이벤트)에서 공급자별 사용량을 추출한다.
pub fn extract_usage_from_root(
    kind: ProviderKind,
    root: &[(String, StrictJsonValue)],
) -> Option<TokenUsage> {
    match kind {
        ProviderKind::Anthropic => {
            let mut top_usage = None;
            let mut msg_usage = None;
            for (k, v) in root {
                match k.as_str() {
                    "usage" => top_usage = v.as_object(),
                    "message" => {
                        if let Some(m) = v.as_object() {
                            msg_usage = find_usage_object(m, "usage");
                        }
                    }
                    _ => {}
                }
            }
            top_usage.or(msg_usage).map(parse_anthropic_usage_obj)
        }
        ProviderKind::Google => {
            find_usage_object(root, "usageMetadata").map(parse_google_usage_obj)
        }
        _ => find_usage_object(root, "usage").map(parse_openai_usage_obj),
    }
}

/// `CopilotRunResponse` JSON 말미에 정규화 `"usage":{...}` 필드를 덧붙인다.
pub fn write_usage_json_field(out: &mut String, usage: TokenUsage) {
    let _ = write!(
        out,
        ",\"usage\":{{\"inputTokens\":{},\"outputTokens\":{},\"cachedTokens\":{},\"cacheWriteTokens\":{},\"reasoningTokens\":{}",
        usage.input_tokens,
        usage.output_tokens,
        usage.cached_tokens,
        usage.cache_write_tokens,
        usage.reasoning_tokens
    );
    if let Some(nano) = usage.cost_nano_usd {
        let _ = write!(out, ",\"costNanoUsd\":{nano}");
    }
    out.push('}');
}

#[cfg(test)]
mod tests {
    use super::*;

    fn parse_root(json: &str) -> Vec<(String, StrictJsonValue)> {
        match StrictJsonValue::parse(json).expect("valid json") {
            StrictJsonValue::Object(obj) => obj,
            _ => panic!("expected object"),
        }
    }

    #[test]
    fn extracts_openai_responses_deepseek_and_anthropic_stream_usage() {
        let oa = parse_root(
            r#"{"usage":{"prompt_tokens":1200,"completion_tokens":85,"prompt_tokens_details":{"cached_tokens":960},"completion_tokens_details":{"reasoning_tokens":32}}}"#,
        );
        assert_eq!(
            extract_usage_from_root(ProviderKind::OpenAi, &oa),
            Some(TokenUsage {
                input_tokens: 1200,
                output_tokens: 85,
                cached_tokens: 960,
                cache_write_tokens: 0,
                reasoning_tokens: 32,
                cost_nano_usd: None,
            })
        );

        let resp_api = parse_root(
            r#"{"usage":{"input_tokens":500,"output_tokens":40,"input_tokens_details":{"cached_tokens":320},"output_tokens_details":{"reasoning_tokens":10}}}"#,
        );
        assert_eq!(
            extract_usage_from_root(ProviderKind::OpenAi, &resp_api),
            Some(TokenUsage {
                input_tokens: 500,
                output_tokens: 40,
                cached_tokens: 320,
                cache_write_tokens: 0,
                reasoning_tokens: 10,
                cost_nano_usd: None,
            })
        );

        let openrouter = parse_root(
            r#"{"usage":{"prompt_tokens":300,"completion_tokens":50,"cost":0.0012345678}}"#,
        );
        assert_eq!(
            extract_usage_from_root(ProviderKind::OpenRouter, &openrouter)
                .unwrap()
                .cost_nano_usd,
            Some(1_234_568)
        );
        let openrouter_sci =
            parse_root(r#"{"usage":{"prompt_tokens":10,"completion_tokens":5,"cost":1.5e-5}}"#);
        assert_eq!(
            extract_usage_from_root(ProviderKind::OpenRouter, &openrouter_sci)
                .unwrap()
                .cost_nano_usd,
            Some(15_000)
        );

        let deepseek = parse_root(
            r#"{"usage":{"prompt_tokens":200,"completion_tokens":20,"prompt_cache_hit_tokens":128}}"#,
        );
        assert_eq!(
            extract_usage_from_root(ProviderKind::DeepSeek, &deepseek)
                .unwrap()
                .cached_tokens,
            128
        );

        let ant_start = parse_root(
            r#"{"type":"message_start","message":{"usage":{"input_tokens":12,"cache_creation_input_tokens":200,"cache_read_input_tokens":1500,"output_tokens":1}}}"#,
        );
        let ant_delta = parse_root(r#"{"type":"message_delta","usage":{"output_tokens":64}}"#);
        let mut ant = TokenUsage::default();
        if let Some(u) = extract_usage_from_root(ProviderKind::Anthropic, &ant_start) {
            ant.merge_latest(u);
        }
        if let Some(u) = extract_usage_from_root(ProviderKind::Anthropic, &ant_delta) {
            ant.merge_latest(u);
        }
        assert_eq!(
            ant,
            TokenUsage {
                input_tokens: 1712,
                output_tokens: 64,
                cached_tokens: 1500,
                cache_write_tokens: 200,
                reasoning_tokens: 0,
                cost_nano_usd: None,
            }
        );

        let gg = parse_root(
            r#"{"usageMetadata":{"promptTokenCount":900,"candidatesTokenCount":45,"cachedContentTokenCount":600,"thoughtsTokenCount":120}}"#,
        );
        assert_eq!(
            extract_usage_from_root(ProviderKind::Google, &gg),
            Some(TokenUsage {
                input_tokens: 900,
                output_tokens: 165,
                cached_tokens: 600,
                cache_write_tokens: 0,
                reasoning_tokens: 120,
                cost_nano_usd: None,
            })
        );
    }

    #[test]
    fn saturating_overflow_and_null_or_wrong_type_fields_stay_safe() {
        let null_oa = parse_root(r#"{"choices":[],"usage":null}"#);
        assert_eq!(
            extract_usage_from_root(ProviderKind::OpenAi, &null_oa),
            None
        );

        let malformed = parse_root(
            r#"{"usage":{"prompt_tokens":"bad","completion_tokens":-5,"cached_tokens":null}}"#,
        );
        let parsed = extract_usage_from_root(ProviderKind::OpenAi, &malformed).unwrap();
        assert!(parsed.is_empty());

        let max_u = u64::MAX - 5;
        let overflow_anth = parse_root(&format!(
            r#"{{"usage":{{"input_tokens":{max_u},"cache_creation_input_tokens":100,"cache_read_input_tokens":200,"output_tokens":1}}}}"#
        ));
        let u = extract_usage_from_root(ProviderKind::Anthropic, &overflow_anth).unwrap();
        assert_eq!(u.input_tokens, u64::MAX);
    }
}
