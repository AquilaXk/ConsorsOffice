//! Isolated 4-turn Map-Reduce child-session runner for large document/workbook chunks (`PD-1133 R2-P1-8`).
//!
//! Reuse decision (구현 원칙 3단계):
//! 1. No permissive Rust crate implements ConsorsOffice's Fail-Closed child-session isolation,
//!    `CancelHandle` wiring, and per-shard byte/token/turn budgets.
//! 2. Reuses `consorsoffice_app::copilot::cancel::CancelHandle` and `ConsorsOfficeError`.
//! 3. Clean-room deterministic Map-Reduce orchestration (0 ported third-party lines).
//!
//! Isolation & Fail-Closed guarantees:
//! - Every shard runs in a brand-new [`IsolatedChildSession`] with an independent message history
//!   containing only the task instruction and that single shard's payload (zero cross-shard or
//!   parent conversation leakage).
//! - Hard ceilings: `max_turns` in `1..=MAX_MAP_REDUCE_TURNS` (4), shard count, per-shard input
//!   bytes & estimated tokens, per-shard output bytes, and cumulative total output bytes.
//! - Deterministic Reduce phase merges shard outcomes strictly in ascending `shard_index` order.
//! - Any limit violation, empty/invalid config, or cancellation fails closed immediately.

use std::fmt;

use consorsoffice_app::copilot::cancel::CancelHandle;
use consorsoffice_formats::ConsorsOfficeError;

/// Hard maximum turns allowed per isolated child session (Map or Reduce).
pub const MAX_MAP_REDUCE_TURNS: u8 = 4;
/// Hard maximum number of shards allowed in a single Map-Reduce run.
pub const MAX_MAP_REDUCE_SHARDS: usize = 32;
/// Hard maximum input bytes per shard (64 KiB).
pub const MAX_SHARD_INPUT_BYTES: usize = 64 * 1024;
/// Hard maximum estimated input tokens per shard.
pub const MAX_SHARD_INPUT_TOKENS: usize = 16_384;
/// Hard maximum output bytes produced by a single child session (16 KiB).
pub const MAX_SHARD_OUTPUT_BYTES: usize = 16 * 1024;
/// Hard maximum cumulative output bytes across all Map and Reduce turns (128 KiB).
pub const MAX_TOTAL_OUTPUT_BYTES: usize = 128 * 1024;
/// Hard maximum serialized input bytes fed into the Reduce child session (128 KiB).
pub const MAX_REDUCE_INPUT_BYTES: usize = 128 * 1024;
/// Hard maximum instruction length in bytes (8 KiB).
pub const MAX_INSTRUCTION_BYTES: usize = 8 * 1024;

/// Configuration bounds for one Map-Reduce child-session run (all clamped to hard ceilings).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MapReduceConfig {
    pub max_turns: u8,
    pub max_shards: usize,
    pub max_shard_input_bytes: usize,
    pub max_shard_input_tokens: usize,
    pub max_shard_output_bytes: usize,
    pub max_total_output_bytes: usize,
    pub max_reduce_input_bytes: usize,
}

impl Default for MapReduceConfig {
    fn default() -> Self {
        Self {
            max_turns: MAX_MAP_REDUCE_TURNS,
            max_shards: MAX_MAP_REDUCE_SHARDS,
            max_shard_input_bytes: MAX_SHARD_INPUT_BYTES,
            max_shard_input_tokens: MAX_SHARD_INPUT_TOKENS,
            max_shard_output_bytes: MAX_SHARD_OUTPUT_BYTES,
            max_total_output_bytes: MAX_TOTAL_OUTPUT_BYTES,
            max_reduce_input_bytes: MAX_REDUCE_INPUT_BYTES,
        }
    }
}

impl MapReduceConfig {
    /// Validates every budget against the hard Fail-Closed ceilings.
    pub fn validate(&self) -> Result<(), MapReduceError> {
        if self.max_turns == 0 || self.max_turns > MAX_MAP_REDUCE_TURNS {
            return Err(MapReduceError::InvalidConfig(format!(
                "맵리듀스 max_turns({})는 1..={MAX_MAP_REDUCE_TURNS} 범위여야 합니다.",
                self.max_turns
            )));
        }
        if self.max_shards == 0 || self.max_shards > MAX_MAP_REDUCE_SHARDS {
            return Err(MapReduceError::InvalidConfig(format!(
                "맵리듀스 max_shards({})는 1..={MAX_MAP_REDUCE_SHARDS} 범위여야 합니다.",
                self.max_shards
            )));
        }
        if self.max_shard_input_bytes == 0 || self.max_shard_input_bytes > MAX_SHARD_INPUT_BYTES {
            return Err(MapReduceError::InvalidConfig(format!(
                "샤드 입력 바이트 상한({})이 허용 범위(1..={MAX_SHARD_INPUT_BYTES})를 벗어났습니다.",
                self.max_shard_input_bytes
            )));
        }
        if self.max_shard_input_tokens == 0 || self.max_shard_input_tokens > MAX_SHARD_INPUT_TOKENS
        {
            return Err(MapReduceError::InvalidConfig(format!(
                "샤드 입력 토큰 상한({})이 허용 범위(1..={MAX_SHARD_INPUT_TOKENS})를 벗어났습니다.",
                self.max_shard_input_tokens
            )));
        }
        if self.max_shard_output_bytes == 0 || self.max_shard_output_bytes > MAX_SHARD_OUTPUT_BYTES
        {
            return Err(MapReduceError::InvalidConfig(format!(
                "샤드 출력 바이트 상한({})이 허용 범위(1..={MAX_SHARD_OUTPUT_BYTES})를 벗어났습니다.",
                self.max_shard_output_bytes
            )));
        }
        if self.max_total_output_bytes == 0 || self.max_total_output_bytes > MAX_TOTAL_OUTPUT_BYTES
        {
            return Err(MapReduceError::InvalidConfig(format!(
                "총 출력 바이트 상한({})이 허용 범위(1..={MAX_TOTAL_OUTPUT_BYTES})를 벗어났습니다.",
                self.max_total_output_bytes
            )));
        }
        if self.max_reduce_input_bytes == 0 || self.max_reduce_input_bytes > MAX_REDUCE_INPUT_BYTES
        {
            return Err(MapReduceError::InvalidConfig(format!(
                "병합 입력 바이트 상한({})이 허용 범위(1..={MAX_REDUCE_INPUT_BYTES})를 벗어났습니다.",
                self.max_reduce_input_bytes
            )));
        }
        Ok(())
    }
}

/// One document or workbook chunk handed to an isolated Map child session.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MapReduceShard {
    pub shard_id: String,
    pub source_label: String,
    pub payload: String,
}

/// Role of a message inside an isolated child session's private history.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ChildMessageRole {
    System,
    User,
    Assistant,
    Tool,
}

/// One message in a child session's private history.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ChildMessage {
    pub role: ChildMessageRole,
    pub content: String,
}

/// Isolated child session with private message history and independent turn/output accounting.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct IsolatedChildSession {
    pub session_id: String,
    pub shard_id: String,
    pub max_turns: u8,
    pub turns_used: u8,
    pub output_bytes: usize,
    history: Vec<ChildMessage>,
}

impl IsolatedChildSession {
    fn new(
        session_id: String,
        shard_id: String,
        max_turns: u8,
        system: String,
        user: String,
    ) -> Self {
        Self {
            session_id,
            shard_id,
            max_turns,
            turns_used: 0,
            output_bytes: 0,
            history: vec![
                ChildMessage {
                    role: ChildMessageRole::System,
                    content: system,
                },
                ChildMessage {
                    role: ChildMessageRole::User,
                    content: user,
                },
            ],
        }
    }

    /// Read-only view of this child session's private message history.
    pub fn history(&self) -> &[ChildMessage] {
        &self.history
    }

    fn push_turn_exchange(&mut self, assistant_message: String, tool_followup: String) {
        self.history.push(ChildMessage {
            role: ChildMessageRole::Assistant,
            content: assistant_message,
        });
        self.history.push(ChildMessage {
            role: ChildMessageRole::Tool,
            content: tool_followup,
        });
    }

    fn push_final_assistant(&mut self, summary: String) {
        self.history.push(ChildMessage {
            role: ChildMessageRole::Assistant,
            content: summary,
        });
    }
}

/// Action returned by an executor for one turn of a child session.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ChildTurnStep {
    /// Request an additional turn inside the same child session (bounded by `max_turns`).
    Continue {
        assistant_message: String,
        tool_followup: String,
    },
    /// Complete the child session with its final bounded summary output.
    Finish { summary: String },
}

/// Fail-Closed error categories for the isolated Map-Reduce child-session runner.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum MapReduceError {
    InvalidConfig(String),
    InvalidInput(String),
    EmptyShards,
    ShardLimitExceeded {
        actual: usize,
        limit: usize,
    },
    ShardInputBudgetExceeded {
        shard_id: String,
        actual_bytes: usize,
        limit_bytes: usize,
        actual_tokens: usize,
        limit_tokens: usize,
    },
    ReduceInputBudgetExceeded {
        actual_bytes: usize,
        limit_bytes: usize,
    },
    TurnLimitExceeded {
        session_id: String,
        limit: u8,
    },
    OutputBudgetExceeded {
        session_id: String,
        actual_bytes: usize,
        limit_bytes: usize,
    },
    Cancelled {
        stage: &'static str,
    },
    ExecutorFailed {
        session_id: String,
        detail: String,
    },
}

impl fmt::Display for MapReduceError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidConfig(msg) | Self::InvalidInput(msg) => write!(f, "{msg}"),
            Self::EmptyShards => write!(f, "맵리듀스 실행 대상 샤드가 비어 있습니다."),
            Self::ShardLimitExceeded { actual, limit } => {
                write!(f, "맵리듀스 샤드 수({actual})가 상한({limit})을 초과했습니다.")
            }
            Self::ShardInputBudgetExceeded {
                shard_id,
                actual_bytes,
                limit_bytes,
                actual_tokens,
                limit_tokens,
            } => write!(
                f,
                "샤드 '{shard_id}' 입력이 예산을 초과했습니다(bytes={actual_bytes}/{limit_bytes}, tokens={actual_tokens}/{limit_tokens})."
            ),
            Self::ReduceInputBudgetExceeded {
                actual_bytes,
                limit_bytes,
            } => write!(
                f,
                "맵리듀스 병합 입력({actual_bytes} B)이 상한({limit_bytes} B)을 초과했습니다."
            ),
            Self::TurnLimitExceeded { session_id, limit } => write!(
                f,
                "자식 세션 '{session_id}'이 최대 턴 상한({limit})을 초과했습니다."
            ),
            Self::OutputBudgetExceeded {
                session_id,
                actual_bytes,
                limit_bytes,
            } => write!(
                f,
                "자식 세션 '{session_id}' 출력({actual_bytes} B)이 예산 상한({limit_bytes} B)을 초과했습니다."
            ),
            Self::Cancelled { stage } => {
                write!(f, "맵리듀스 실행이 취소되었습니다(단계: {stage}).")
            }
            Self::ExecutorFailed { session_id, detail } => {
                write!(f, "자식 세션 '{session_id}' 실행 실패: {detail}")
            }
        }
    }
}

impl From<MapReduceError> for ConsorsOfficeError {
    fn from(err: MapReduceError) -> Self {
        match &err {
            MapReduceError::InvalidConfig(_)
            | MapReduceError::InvalidInput(_)
            | MapReduceError::EmptyShards => ConsorsOfficeError::InvalidArgument(err.to_string()),
            MapReduceError::ShardLimitExceeded { .. }
            | MapReduceError::ShardInputBudgetExceeded { .. }
            | MapReduceError::ReduceInputBudgetExceeded { .. }
            | MapReduceError::TurnLimitExceeded { .. }
            | MapReduceError::OutputBudgetExceeded { .. } => {
                ConsorsOfficeError::ResourceBudgetExceeded(err.to_string())
            }
            MapReduceError::Cancelled { .. } | MapReduceError::ExecutorFailed { .. } => {
                ConsorsOfficeError::InvalidArgument(err.to_string())
            }
        }
    }
}

/// Deterministic Map outcome for a single shard.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ShardMapOutcome {
    pub shard_index: usize,
    pub shard_id: String,
    pub source_label: String,
    pub turns_used: u8,
    pub output: String,
}

/// Deterministic final result of a completed Map-Reduce child-session run.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MapReduceResult {
    pub run_id: String,
    pub merged_output: String,
    pub shard_outcomes: Vec<ShardMapOutcome>,
    pub reduce_turns_used: u8,
    pub total_turns_used: usize,
    pub total_output_bytes: usize,
}

/// Execution backend for isolated Map and Reduce child sessions (real LLM client or mock).
pub trait MapReduceExecutor {
    fn run_map_turn(
        &self,
        session: &IsolatedChildSession,
        turn_index: u8,
    ) -> Result<ChildTurnStep, MapReduceError>;

    fn run_reduce_turn(
        &self,
        reduce_session: &IsolatedChildSession,
        turn_index: u8,
    ) -> Result<ChildTurnStep, MapReduceError>;
}

/// Deterministic conservative token estimator (no external tokenizer dependency).
///
/// Counts non-ASCII characters (Hangul/CJK/symbols) as ~1 token each and ASCII runs as
/// `ceil(len / 4)` tokens, ensuring Korean/mixed payloads never under-count token budgets.
pub fn estimate_tokens(text: &str) -> usize {
    let mut non_ascii = 0usize;
    let mut ascii_bytes = 0usize;
    for ch in text.chars() {
        if ch.is_ascii() {
            ascii_bytes += 1;
        } else {
            non_ascii += 1;
        }
    }
    non_ascii.saturating_add(ascii_bytes.div_ceil(4))
}

/// Deterministically splits a large UTF-8 text payload into bounded [`MapReduceShard`] chunks.
///
/// Fails closed if `max_shard_bytes == 0`, `max_shards == 0`, or the text requires more than
/// `max_shards` chunks.
pub fn partition_text_into_shards(
    prefix: &str,
    source_label: &str,
    text: &str,
    max_shard_bytes: usize,
    max_shards: usize,
) -> Result<Vec<MapReduceShard>, MapReduceError> {
    if max_shard_bytes == 0 || max_shard_bytes > MAX_SHARD_INPUT_BYTES {
        return Err(MapReduceError::InvalidConfig(format!(
            "분할 샤드 바이트 상한({max_shard_bytes})이 허용 범위(1..={MAX_SHARD_INPUT_BYTES})를 벗어났습니다."
        )));
    }
    if max_shards == 0 || max_shards > MAX_MAP_REDUCE_SHARDS {
        return Err(MapReduceError::InvalidConfig(format!(
            "분할 샤드 개수 상한({max_shards})이 허용 범위(1..={MAX_MAP_REDUCE_SHARDS})를 벗어났습니다."
        )));
    }
    if text.is_empty() {
        return Err(MapReduceError::EmptyShards);
    }

    let mut shards = Vec::new();
    let mut offset = 0usize;
    while offset < text.len() {
        if shards.len() >= max_shards {
            return Err(MapReduceError::ShardLimitExceeded {
                actual: shards.len().saturating_add(1),
                limit: max_shards,
            });
        }
        let mut end = offset.saturating_add(max_shard_bytes).min(text.len());
        while end > offset && !text.is_char_boundary(end) {
            end -= 1;
        }
        if end == offset {
            return Err(MapReduceError::ShardInputBudgetExceeded {
                shard_id: format!("{prefix}-{}", shards.len()),
                actual_bytes: text[offset..].chars().next().map_or(1, char::len_utf8),
                limit_bytes: max_shard_bytes,
                actual_tokens: 1,
                limit_tokens: MAX_SHARD_INPUT_TOKENS,
            });
        }
        // Prefer splitting on a newline boundary within the upper half of the chunk for cleaner
        // document/sheet row breaks without sacrificing determinism (0x0A never appears inside
        // multi-byte UTF-8 continuation bytes, so `half + rel_nl + 1` is always a char boundary).
        if end < text.len() {
            let half = offset + (end - offset) / 2;
            if let Some(rel_nl) = text.as_bytes()[half..end].iter().rposition(|&b| b == b'\n') {
                end = half + rel_nl + 1;
            }
        }
        let idx = shards.len();
        shards.push(MapReduceShard {
            shard_id: format!("{prefix}-{idx}"),
            source_label: format!("{source_label}#chunk{}", idx + 1),
            payload: text[offset..end].to_string(),
        });
        offset = end;
    }

    Ok(shards)
}

/// Runs a Fail-Closed isolated Map-Reduce child-session pipeline.
pub struct MapReduceRunner {
    config: MapReduceConfig,
}

impl MapReduceRunner {
    pub fn new(config: MapReduceConfig) -> Result<Self, MapReduceError> {
        config.validate()?;
        Ok(Self { config })
    }

    pub fn config(&self) -> &MapReduceConfig {
        &self.config
    }

    /// Executes isolated Map child sessions for every shard, then deterministically Reduces their
    /// outputs in ascending shard order inside a fresh Reduce child session.
    pub fn execute<E: MapReduceExecutor>(
        &self,
        run_id: &str,
        map_instruction: &str,
        reduce_instruction: &str,
        shards: &[MapReduceShard],
        executor: &E,
        cancel: Option<&CancelHandle>,
    ) -> Result<MapReduceResult, MapReduceError> {
        self.config.validate()?;
        check_cancel(cancel, "preflight")?;

        let run_id_trimmed = run_id.trim();
        if run_id_trimmed.is_empty() || run_id_trimmed.len() > 64 {
            return Err(MapReduceError::InvalidInput(
                "맵리듀스 run_id는 1~64바이트 비공백 문자열이어야 합니다.".to_string(),
            ));
        }
        if map_instruction.trim().is_empty()
            || map_instruction.len() > MAX_INSTRUCTION_BYTES
            || reduce_instruction.trim().is_empty()
            || reduce_instruction.len() > MAX_INSTRUCTION_BYTES
        {
            return Err(MapReduceError::InvalidInput(format!(
                "맵/리듀스 지시문은 1~{MAX_INSTRUCTION_BYTES}바이트 비공백 문자열이어야 합니다."
            )));
        }
        if shards.is_empty() {
            return Err(MapReduceError::EmptyShards);
        }
        if shards.len() > self.config.max_shards {
            return Err(MapReduceError::ShardLimitExceeded {
                actual: shards.len(),
                limit: self.config.max_shards,
            });
        }

        // Pre-validate every shard's byte and token budgets before running any child turn.
        for shard in shards {
            if shard.shard_id.trim().is_empty() || shard.payload.is_empty() {
                return Err(MapReduceError::InvalidInput(format!(
                    "샤드 '{}'의 ID 또는 본문이 비어 있습니다.",
                    shard.shard_id
                )));
            }
            let bytes = shard.payload.len();
            let tokens = estimate_tokens(&shard.payload);
            if bytes > self.config.max_shard_input_bytes
                || tokens > self.config.max_shard_input_tokens
            {
                return Err(MapReduceError::ShardInputBudgetExceeded {
                    shard_id: shard.shard_id.clone(),
                    actual_bytes: bytes,
                    limit_bytes: self.config.max_shard_input_bytes,
                    actual_tokens: tokens,
                    limit_tokens: self.config.max_shard_input_tokens,
                });
            }
        }

        let mut total_output_bytes = 0usize;
        let mut total_turns_used = 0usize;
        let mut shard_outcomes = Vec::with_capacity(shards.len());

        // Map phase: strictly isolated per-shard child sessions.
        for (idx, shard) in shards.iter().enumerate() {
            check_cancel(cancel, "map_start")?;
            let session_id = format!("{run_id_trimmed}::map-{idx}");
            let user_msg = format!(
                "[shard_index={idx}][shard_id={}][source={}]\n{}",
                shard.shard_id, shard.source_label, shard.payload
            );
            let mut session = IsolatedChildSession::new(
                session_id,
                shard.shard_id.clone(),
                self.config.max_turns,
                map_instruction.to_string(),
                user_msg,
            );

            let summary = self.drive_child_session(
                &mut session,
                "map_turn",
                &mut total_output_bytes,
                cancel,
                |s, t| executor.run_map_turn(s, t),
            )?;

            total_turns_used = total_turns_used.saturating_add(usize::from(session.turns_used));
            shard_outcomes.push(ShardMapOutcome {
                shard_index: idx,
                shard_id: shard.shard_id.clone(),
                source_label: shard.source_label.clone(),
                turns_used: session.turns_used,
                output: summary,
            });
        }

        // Deterministic Reduce phase: fresh isolated session fed strictly ordered Map summaries.
        check_cancel(cancel, "reduce_start")?;
        let reduce_payload = build_deterministic_reduce_payload(&shard_outcomes);
        if reduce_payload.len() > self.config.max_reduce_input_bytes {
            return Err(MapReduceError::ReduceInputBudgetExceeded {
                actual_bytes: reduce_payload.len(),
                limit_bytes: self.config.max_reduce_input_bytes,
            });
        }

        let reduce_session_id = format!("{run_id_trimmed}::reduce");
        let mut reduce_session = IsolatedChildSession::new(
            reduce_session_id,
            "reduce".to_string(),
            self.config.max_turns,
            reduce_instruction.to_string(),
            reduce_payload,
        );

        let merged_output = self.drive_child_session(
            &mut reduce_session,
            "reduce_turn",
            &mut total_output_bytes,
            cancel,
            |s, t| executor.run_reduce_turn(s, t),
        )?;

        let reduce_turns_used = reduce_session.turns_used;
        total_turns_used = total_turns_used.saturating_add(usize::from(reduce_turns_used));

        Ok(MapReduceResult {
            run_id: run_id_trimmed.to_string(),
            merged_output,
            shard_outcomes,
            reduce_turns_used,
            total_turns_used,
            total_output_bytes,
        })
    }

    fn drive_child_session<F>(
        &self,
        session: &mut IsolatedChildSession,
        stage: &'static str,
        total_output_bytes: &mut usize,
        cancel: Option<&CancelHandle>,
        mut step_fn: F,
    ) -> Result<String, MapReduceError>
    where
        F: FnMut(&IsolatedChildSession, u8) -> Result<ChildTurnStep, MapReduceError>,
    {
        for turn in 1..=self.config.max_turns {
            check_cancel(cancel, stage)?;
            let step = step_fn(session, turn)?;
            check_cancel(cancel, stage)?;
            session.turns_used = turn;

            match step {
                ChildTurnStep::Finish { summary } => {
                    charge_output_budget(
                        session,
                        summary.len(),
                        self.config.max_shard_output_bytes,
                        total_output_bytes,
                        self.config.max_total_output_bytes,
                    )?;
                    session.push_final_assistant(summary.clone());
                    return Ok(summary);
                }
                ChildTurnStep::Continue {
                    assistant_message,
                    tool_followup,
                } => {
                    let turn_bytes = assistant_message.len().saturating_add(tool_followup.len());
                    charge_output_budget(
                        session,
                        turn_bytes,
                        self.config.max_shard_output_bytes,
                        total_output_bytes,
                        self.config.max_total_output_bytes,
                    )?;
                    if turn == self.config.max_turns {
                        return Err(MapReduceError::TurnLimitExceeded {
                            session_id: session.session_id.clone(),
                            limit: self.config.max_turns,
                        });
                    }
                    session.push_turn_exchange(assistant_message, tool_followup);
                }
            }
        }

        Err(MapReduceError::TurnLimitExceeded {
            session_id: session.session_id.clone(),
            limit: self.config.max_turns,
        })
    }
}

fn check_cancel(cancel: Option<&CancelHandle>, stage: &'static str) -> Result<(), MapReduceError> {
    if cancel.is_some_and(CancelHandle::is_cancelled) {
        Err(MapReduceError::Cancelled { stage })
    } else {
        Ok(())
    }
}

fn charge_output_budget(
    session: &mut IsolatedChildSession,
    delta_bytes: usize,
    shard_limit: usize,
    total_output_bytes: &mut usize,
    total_limit: usize,
) -> Result<(), MapReduceError> {
    let next_shard = session.output_bytes.saturating_add(delta_bytes);
    if next_shard > shard_limit {
        return Err(MapReduceError::OutputBudgetExceeded {
            session_id: session.session_id.clone(),
            actual_bytes: next_shard,
            limit_bytes: shard_limit,
        });
    }
    let next_total = total_output_bytes.saturating_add(delta_bytes);
    if next_total > total_limit {
        return Err(MapReduceError::OutputBudgetExceeded {
            session_id: session.session_id.clone(),
            actual_bytes: next_total,
            limit_bytes: total_limit,
        });
    }
    session.output_bytes = next_shard;
    *total_output_bytes = next_total;
    Ok(())
}

fn build_deterministic_reduce_payload(outcomes: &[ShardMapOutcome]) -> String {
    let mut out = String::new();
    for item in outcomes {
        out.push_str(&format!(
            "## [shard_index={}|shard_id={}|source={}]\n{}\n",
            item.shard_index, item.shard_id, item.source_label, item.output
        ));
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Mutex;

    struct RecordingMockExecutor {
        turns_before_finish_map: u8,
        turns_before_finish_reduce: u8,
        seen_map_histories: Mutex<Vec<(String, Vec<ChildMessage>)>>,
        cancel_after_shard: Option<(usize, CancelHandle)>,
        inflate_output_bytes: Option<usize>,
    }

    impl RecordingMockExecutor {
        fn simple() -> Self {
            Self {
                turns_before_finish_map: 1,
                turns_before_finish_reduce: 1,
                seen_map_histories: Mutex::new(Vec::new()),
                cancel_after_shard: None,
                inflate_output_bytes: None,
            }
        }
    }

    impl MapReduceExecutor for RecordingMockExecutor {
        fn run_map_turn(
            &self,
            session: &IsolatedChildSession,
            turn_index: u8,
        ) -> Result<ChildTurnStep, MapReduceError> {
            self.seen_map_histories
                .lock()
                .expect("lock")
                .push((session.shard_id.clone(), session.history().to_vec()));

            if let Some((target_shard_idx, ref handle)) = self.cancel_after_shard {
                if session
                    .session_id
                    .ends_with(&format!("::map-{target_shard_idx}"))
                {
                    handle.cancel();
                }
            }

            if turn_index < self.turns_before_finish_map {
                return Ok(ChildTurnStep::Continue {
                    assistant_message: format!("draft-{}-{turn_index}", session.shard_id),
                    tool_followup: format!("verified-{}-{turn_index}", session.shard_id),
                });
            }

            let summary = if let Some(n) = self.inflate_output_bytes {
                "X".repeat(n)
            } else {
                let user_payload = session
                    .history()
                    .iter()
                    .find(|m| m.role == ChildMessageRole::User)
                    .map_or("", |m| m.content.as_str());
                let body = user_payload
                    .split_once('\n')
                    .map_or(user_payload, |(_, b)| b);
                format!("summary({}:len={})", session.shard_id, body.len())
            };
            Ok(ChildTurnStep::Finish { summary })
        }

        fn run_reduce_turn(
            &self,
            reduce_session: &IsolatedChildSession,
            turn_index: u8,
        ) -> Result<ChildTurnStep, MapReduceError> {
            if turn_index < self.turns_before_finish_reduce {
                return Ok(ChildTurnStep::Continue {
                    assistant_message: format!("reduce-step-{turn_index}"),
                    tool_followup: "ok".to_string(),
                });
            }
            let input = reduce_session
                .history()
                .iter()
                .find(|m| m.role == ChildMessageRole::User)
                .map_or("", |m| m.content.as_str());
            let lines: Vec<&str> = input
                .lines()
                .filter(|line| line.starts_with("summary("))
                .collect();
            Ok(ChildTurnStep::Finish {
                summary: format!("MERGED[{}]", lines.join(" + ")),
            })
        }
    }

    fn sample_shards() -> Vec<MapReduceShard> {
        vec![
            MapReduceShard {
                shard_id: "s0".to_string(),
                source_label: "Sheet1!A1:D100".to_string(),
                payload: "SECRET_ALPHA revenue=100".to_string(),
            },
            MapReduceShard {
                shard_id: "s1".to_string(),
                source_label: "Sheet2!A1:D100".to_string(),
                payload: "SECRET_BETA revenue=250".to_string(),
            },
            MapReduceShard {
                shard_id: "s2".to_string(),
                source_label: "Sheet3!A1:D100".to_string(),
                payload: "SECRET_GAMMA revenue=400".to_string(),
            },
        ]
    }

    #[test]
    fn multi_shard_map_reduce_merges_deterministically_within_4_turns() {
        let runner = MapReduceRunner::new(MapReduceConfig::default()).expect("valid config");
        let mut exec = RecordingMockExecutor::simple();
        exec.turns_before_finish_map = 4; // exactly MAX_MAP_REDUCE_TURNS
        exec.turns_before_finish_reduce = 2;

        let shards = sample_shards();
        let res1 = runner
            .execute(
                "run-1",
                "Summarize shard",
                "Merge summaries",
                &shards,
                &exec,
                None,
            )
            .expect("first run succeeds");
        let res2 = runner
            .execute(
                "run-1",
                "Summarize shard",
                "Merge summaries",
                &shards,
                &exec,
                None,
            )
            .expect("second run succeeds");

        assert_eq!(res1, res2, "map-reduce output must be deterministic");
        assert_eq!(
            res1.merged_output,
            "MERGED[summary(s0:len=24) + summary(s1:len=23) + summary(s2:len=24)]"
        );
        assert_eq!(res1.shard_outcomes.len(), 3);
        assert!(res1.shard_outcomes.iter().all(|o| o.turns_used == 4));
        assert_eq!(res1.reduce_turns_used, 2);
        assert_eq!(res1.total_turns_used, 3 * 4 + 2);
    }

    #[test]
    fn child_sessions_are_strictly_isolated_with_zero_cross_shard_leakage() {
        let runner = MapReduceRunner::new(MapReduceConfig::default()).expect("valid config");
        let exec = RecordingMockExecutor::simple();
        let shards = sample_shards();

        runner
            .execute("iso-1", "Extract facts", "Combine", &shards, &exec, None)
            .expect("isolation run succeeds");

        let recorded = exec.seen_map_histories.lock().expect("lock");
        assert_eq!(recorded.len(), 3);
        for (shard_id, history) in recorded.iter() {
            let joined: String = history.iter().map(|m| m.content.as_str()).collect();
            match shard_id.as_str() {
                "s0" => {
                    assert!(joined.contains("SECRET_ALPHA"));
                    assert!(!joined.contains("SECRET_BETA"));
                    assert!(!joined.contains("SECRET_GAMMA"));
                }
                "s1" => {
                    assert!(joined.contains("SECRET_BETA"));
                    assert!(!joined.contains("SECRET_ALPHA"));
                    assert!(!joined.contains("SECRET_GAMMA"));
                }
                "s2" => {
                    assert!(joined.contains("SECRET_GAMMA"));
                    assert!(!joined.contains("SECRET_ALPHA"));
                    assert!(!joined.contains("SECRET_BETA"));
                }
                other => panic!("unexpected shard_id {other}"),
            }
            assert_eq!(
                history.len(),
                2,
                "each fresh child session starts with only [System, User]"
            );
        }
    }

    #[test]
    fn rejects_max_turns_over_4_or_zero_and_enforces_turn_ceiling() {
        let bad_over = MapReduceConfig {
            max_turns: 5,
            ..MapReduceConfig::default()
        };
        assert!(matches!(
            MapReduceRunner::new(bad_over),
            Err(MapReduceError::InvalidConfig(_))
        ));

        let bad_zero = MapReduceConfig {
            max_turns: 0,
            ..MapReduceConfig::default()
        };
        assert!(matches!(
            MapReduceRunner::new(bad_zero),
            Err(MapReduceError::InvalidConfig(_))
        ));

        // Child attempting a 5th turn when max_turns == 4 fails closed.
        let runner = MapReduceRunner::new(MapReduceConfig::default()).expect("valid config");
        let mut exec = RecordingMockExecutor::simple();
        exec.turns_before_finish_map = 5;
        let err = runner
            .execute("turn-cap", "Map", "Reduce", &sample_shards(), &exec, None)
            .expect_err("5th turn must fail closed");
        assert_eq!(
            err,
            MapReduceError::TurnLimitExceeded {
                session_id: "turn-cap::map-0".to_string(),
                limit: MAX_MAP_REDUCE_TURNS,
            }
        );
    }

    #[test]
    fn enforces_shard_count_input_byte_token_and_output_budgets_fail_closed() {
        // Shard count overflow
        let runner_small_shards = MapReduceRunner::new(MapReduceConfig {
            max_shards: 2,
            ..MapReduceConfig::default()
        })
        .expect("config");
        let err = runner_small_shards
            .execute(
                "shards-cap",
                "Map",
                "Reduce",
                &sample_shards(),
                &RecordingMockExecutor::simple(),
                None,
            )
            .expect_err("3 shards > 2 must fail");
        assert_eq!(
            err,
            MapReduceError::ShardLimitExceeded {
                actual: 3,
                limit: 2
            }
        );

        // Per-shard byte budget overflow
        let runner_small_bytes = MapReduceRunner::new(MapReduceConfig {
            max_shard_input_bytes: 10,
            ..MapReduceConfig::default()
        })
        .expect("config");
        let err = runner_small_bytes
            .execute(
                "bytes-cap",
                "Map",
                "Reduce",
                &sample_shards(),
                &RecordingMockExecutor::simple(),
                None,
            )
            .expect_err("input bytes > 10 must fail");
        assert!(matches!(
            err,
            MapReduceError::ShardInputBudgetExceeded { .. }
        ));

        // Per-shard token budget overflow (Korean CJK characters count 1 token each)
        let runner_small_tokens = MapReduceRunner::new(MapReduceConfig {
            max_shard_input_tokens: 4,
            ..MapReduceConfig::default()
        })
        .expect("config");
        let ko_shard = vec![MapReduceShard {
            shard_id: "ko0".to_string(),
            source_label: "Doc#p1".to_string(),
            payload: "가나다라마바사".to_string(), // 7 tokens > 4
        }];
        let err = runner_small_tokens
            .execute(
                "tok-cap",
                "Map",
                "Reduce",
                &ko_shard,
                &RecordingMockExecutor::simple(),
                None,
            )
            .expect_err("korean token count > 4 must fail");
        assert!(matches!(
            err,
            MapReduceError::ShardInputBudgetExceeded { .. }
        ));

        // Total output budget overflow across shards
        let runner_small_out = MapReduceRunner::new(MapReduceConfig {
            max_shard_output_bytes: 128,
            max_total_output_bytes: 200,
            ..MapReduceConfig::default()
        })
        .expect("config");
        let mut exec = RecordingMockExecutor::simple();
        exec.inflate_output_bytes = Some(100); // shard 0=100, shard 1=200, shard 2=300 > 200
        let err = runner_small_out
            .execute("out-cap", "Map", "Reduce", &sample_shards(), &exec, None)
            .expect_err("total output > 200 must fail");
        assert_eq!(
            err,
            MapReduceError::OutputBudgetExceeded {
                session_id: "out-cap::map-2".to_string(),
                actual_bytes: 300,
                limit_bytes: 200,
            }
        );
    }

    #[test]
    fn cancellation_aborts_fail_closed_before_and_during_map() {
        let runner = MapReduceRunner::new(MapReduceConfig::default()).expect("config");

        // Pre-cancelled handle aborts at preflight without running any shard.
        let pre_cancel = CancelHandle::default();
        pre_cancel.cancel();
        let exec_pre = RecordingMockExecutor::simple();
        let err = runner
            .execute(
                "cancel-pre",
                "Map",
                "Reduce",
                &sample_shards(),
                &exec_pre,
                Some(&pre_cancel),
            )
            .expect_err("pre-cancelled run must fail");
        assert_eq!(err, MapReduceError::Cancelled { stage: "preflight" });
        assert!(exec_pre.seen_map_histories.lock().expect("lock").is_empty());

        // Mid-run cancellation triggered on shard 1 aborts immediately before shard 2 / reduce.
        let mid_cancel = CancelHandle::default();
        let mut exec_mid = RecordingMockExecutor::simple();
        exec_mid.cancel_after_shard = Some((1, mid_cancel.clone()));
        let err = runner
            .execute(
                "cancel-mid",
                "Map",
                "Reduce",
                &sample_shards(),
                &exec_mid,
                Some(&mid_cancel),
            )
            .expect_err("mid-run cancellation must fail");
        assert_eq!(err, MapReduceError::Cancelled { stage: "map_turn" });
        assert_eq!(exec_mid.seen_map_histories.lock().expect("lock").len(), 2);
    }

    #[test]
    fn partition_text_into_shards_splits_utf8_safely_and_enforces_shard_cap() {
        let text = "첫번째 줄입니다.\n두번째 줄입니다.\n세번째 줄입니다.\n";
        let shards =
            partition_text_into_shards("doc", "report.docx", text, 32, 8).expect("splits cleanly");
        assert!(shards.len() >= 2);
        let reassembled: String = shards.iter().map(|s| s.payload.as_str()).collect();
        assert_eq!(reassembled, text);

        // Exceeding max_shards fails closed.
        let err = partition_text_into_shards("doc", "report.docx", text, 16, 2)
            .expect_err("must reject when shard count exceeds cap");
        assert!(matches!(err, MapReduceError::ShardLimitExceeded { .. }));
    }
}
