//! 코파일럿 실행 요청 스키마·예산 상수·공급자 메타데이터 표 및 정규 JSON 이스케이프 유틸리티.

use consorsoffice_formats::sheet_engine::{CellRange, PackedCellCoordinate};
use consorsoffice_formats::{ConsorsOfficeError, StrictJsonValue};
use std::net::SocketAddr;

use super::cancel::CancelHandle;
use super::context::{
    parse_context, parse_images, parse_mentions, parse_selection, ContextMention, CopilotContext,
    ImageInput, SelectionContext,
};
pub use super::op_types::{
    BoardGraphEdge, BoardGraphNode, CopilotLocation, CopilotOperation, CopilotRunResponse,
    CopilotToolCall, DocBlock, DocCharFormat, DocParaFormat, DocReplacement, DocTableOperation,
    SheetWriteCell, SlideChartSeries, SlideElementSpec,
};

pub const MAX_PROMPT_BYTES: usize = 16_384;
/// 사용자 지정 지시문 상한(UTF-8 바이트, Tier 1 고정).
pub const MAX_INSTRUCTIONS_BYTES: usize = 4_096;
/// 동적 키워드 트리거 오피스 스킬 상한(UTF-8 바이트, Tier 4 가변 상태에 UTF-8 안전 절단 주입).
pub const MAX_ACTIVE_SKILLS_BYTES: usize = 3_072;
/// `activeOps` 동적 스키마 필터 최대 항목 수.
pub const MAX_ACTIVE_OPS: usize = 64;
/// 공급자 호환 `tool_call_id` 최대 길이(OpenAI 40자 규격 준수).
pub const MAX_TOOL_CALL_ID_BYTES: usize = 40;
pub const MAX_HISTORY_ITEMS: usize = 32;
pub const MAX_HISTORY_ITEM_BYTES: usize = 16_384;
/// 요청 문맥으로 받는 시트 셀 수 상한.
pub const MAX_SHEET_CELLS: usize = 10_000;
/// 모델이 한 번에 쓸 수 있는 셀 수 상한. 화면 쪽 적용 상한(`copilot-actions.js` `MAX_WRITE_CELLS`)과 같다.
/// 화면이 넘는 작업을 통째로 거부하고 되돌리므로 서버가 먼저 같은 기준으로 거른다.
pub const MAX_SHEET_WRITE_CELLS: usize = 1_024;
/// 쓰기·서식·차트 범위의 셀 수 상한(`copilot-actions.js` `MAX_RANGE_CELLS`와 같다).
pub const MAX_SHEET_RANGE_CELLS: usize = 4_096;
/// 차트 한 개의 계열 수 상한(`sheet-layout.js` `MAX_CHART_SERIES`). 범주 열(행) 하나를 더한다.
pub const MAX_CHART_SERIES: usize = 32;
pub const MAX_CHART_TITLE_CHARS: usize = 160;
pub const MIN_CHART_WIDTH: u64 = 180;
pub const MAX_CHART_WIDTH: u64 = 1_600;
pub const MIN_CHART_HEIGHT: u64 = 140;
pub const MAX_CHART_HEIGHT: u64 = 1_200;
pub const MAX_DOC_PARAGRAPHS: usize = 100_000;
/// `read_doc_blocks` 단일 호출당 허용되는 최대 문단 창 크기.
pub const MAX_READ_DOC_BLOCKS_WINDOW: usize = 200;
/// 모델 프롬프트에 싣는 문단 수. 클라이언트가 보내는 문단 수(`MAX_CONTEXT_PARAGRAPHS`)와 같다.
pub const MAX_PROMPT_DOC_PARAGRAPHS: usize = 200;
pub const MAX_PROMPT_SHEET_CELLS: usize = 300;
pub const MAX_PROMPT_SLIDES: usize = 64;
pub const MAX_PROMPT_PDF_CHARS: usize = 12_000;
pub const MAX_PROMPT_CONTEXT_BYTES: usize = 24 * 1024;
pub const MAX_CJK_PROMPT_CONTEXT_BYTES: usize = 36 * 1024;
pub const MAX_BASE_TABLES: usize = 64;
pub const MAX_BASE_FIELDS: usize = 64;
pub const MAX_BASE_RECORDS: usize = 100;
pub const MAX_PROMPT_BASE_RECORDS: usize = 50;
pub const MAX_BASE_TEXT_BYTES: usize = 1_024;
pub const MAX_BOARD_NODES: usize = 256;
pub const MAX_BOARD_CONNECTORS: usize = 1_024;
pub const MAX_BOARD_TEXT_BYTES: usize = 1_024;
pub const MAX_OUTPUT_TOKENS: u32 = 8_192;
pub const LIGHTWEIGHT_MAX_OUTPUT_TOKENS: u32 = 96;
pub const MAX_PROMPT_CACHE_KEY_BYTES: usize = 512;
pub const MAX_SLIDES: usize = 256;
/// `read_slides` 한 번에 읽는 슬라이드 수 상한과 `count`를 생략했을 때의 값(`copilot-slide-read.js` `MAX_READ_SLIDES`와 같다).
pub const MAX_READ_SLIDES: usize = 20;
pub const DEFAULT_READ_SLIDES: usize = 5;
pub const MAX_SLIDE_BULLETS: usize = 64;
pub const MAX_SLIDE_ELEMENTS: usize = 64;
pub const MAX_TEXT_CONTEXT_BYTES: usize = 2 * 1024 * 1024;
pub const MAX_API_KEY_BYTES: usize = 4_096;
pub const MAX_BASE_URL_BYTES: usize = 2_048;
pub const MAX_MODEL_NAME_BYTES: usize = 256;
/// 모델 요청 본문 상한(8 MiB): 텍스트 문맥·이력과 이미지 Base64 입력을 함께 싣는다.
pub const MAX_LLM_REQUEST_BYTES: usize = 8 * 1024 * 1024;
pub const MAX_LLM_RESPONSE_BYTES: usize = 512 * 1024;
/// 스트리밍(`req.stream == true` 및 chunk sink 활성) 원시 본문 누적 상한(4 MiB).
pub const MAX_LLM_STREAM_BYTES: usize = 4 * 1024 * 1024;
/// 개별 코파일럿 연산 JSON 객체 하나의 직렬화 바이트 상한(256 KiB).
pub const MAX_SINGLE_OPERATION_BYTES: usize = 256 * 1024;
pub const MAX_LLM_OPERATIONS: usize = 64;
pub const MAX_LLM_LOCATIONS: usize = 64;
pub const MAX_LLM_TOOL_CALLS: usize = 16;
/// 요청(`mcpTools`)으로 넘기는 로컬 MCP 읽기 도구 상한.
pub const MAX_REQ_MCP_TOOLS: usize = 32;
pub const MAX_REQ_MCP_TOOL_NAME_BYTES: usize = 64;
pub const MAX_REQ_MCP_TOOL_DESC_BYTES: usize = 1_024;
pub const MAX_REQ_MCP_TOOL_SCHEMA_BYTES: usize = 16 * 1024;
pub const MAX_REQ_MCP_TOOL_ARGS_BYTES: usize = 64 * 1024;
pub const MAX_REQ_MCP_TOOL_JSON_DEPTH: usize = 16;
pub const MAX_REQ_MCP_TOOL_JSON_NODES: usize = 4_096;
pub const MAX_DOC_APPEND_BLOCKS: usize = 256;
pub const MAX_DOC_TABLE_ROWS: usize = 128;
pub const MAX_DOC_TABLE_COLS: usize = 32;
/// 결정적 시트 벡터 연산(`sheet.apply_range_formula`·`sheet.normalize_column`·`sheet.merge_by_schema`) 셀 상한.
pub const MAX_VECTOR_OP_CELLS: usize = 250_000;
/// `doc.table_patch_rows` 단일 배치 상한(256행, 4,096셀, 256 KiB).
pub const MAX_TABLE_PATCH_ROWS: usize = 256;
pub const MAX_TABLE_PATCH_CELLS: usize = 4_096;
pub const MAX_TABLE_PATCH_BYTES: usize = 256 * 1024;
/// 대형 시트 스키마·이상치 요약(`context.sheet.schemaSummary`) 바이트 상한.
pub const MAX_SCHEMA_SUMMARY_BYTES: usize = 4_096;
/// 대형 문서·한글 개요 요약(`context.doc.outlineSummary`) 바이트 상한.
pub const MAX_OUTLINE_SUMMARY_BYTES: usize = 32 * 1024;
pub const MAX_DISCOVERED_MODELS: usize = 200;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HttpMethod {
    Get,
    Post,
}

impl HttpMethod {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Get => "GET",
            Self::Post => "POST",
        }
    }
}

/// Validated HTTP(S) model request handed to the desktop host transport or loopback client.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CopilotLlmRequest {
    pub method: HttpMethod,
    pub url: String,
    pub host: String,
    pub port: u16,
    pub path: String,
    pub is_https: bool,
    pub resolved_addrs: Vec<SocketAddr>,
    pub headers: Vec<(String, String)>,
    pub body_json: String,
    /// 요청 취소 신호. 전송 계층이 소켓을 등록하고 취소 때 끊는다.
    pub cancel: CancelHandle,
    /// 응답을 스트림(`text/event-stream` 또는 Google JSON 배열 스트림)으로 받는다.
    pub stream: bool,
}

impl CopilotLlmRequest {
    /// 스트림 요청이라도 Google `:streamGenerateContent`는 SSE가 아니라 JSON 배열 스트림이므로 `application/json`을 요청한다.
    pub fn accept_header(&self) -> &'static str {
        if self.stream && !self.path.contains(":streamGenerateContent") {
            "text/event-stream"
        } else {
            "application/json"
        }
    }
}

use super::wire_error::{ChunkSinkAction, WireTransportError};

/// Host-supplied HTTP(S) completion callback (e.g. desktop OS TLS transport).
pub type CopilotLlmClient<'a> =
    dyn Fn(&CopilotLlmRequest) -> Result<String, WireTransportError> + 'a;

/// 응답 본문 조각을 받는 콜백. 3상태(`Progress`/`KeepAlive`/`Stop`)로 진행·유휴·중단을 알린다.
pub type ChunkSink<'a> = dyn FnMut(&[u8]) -> ChunkSinkAction + 'a;

/// `stream`이 켜진 요청을 실행하는 호스트 전송. 본문이 오는 대로 `sink`에 넘기고, 끝나면 전체 본문을 돌려준다.
pub type CopilotStreamClient<'a> =
    dyn Fn(&CopilotLlmRequest, &mut ChunkSink<'_>) -> Result<String, WireTransportError> + 'a;

/// 스트림 텔레메트리 레이블·대상 문자열 상한과 스트림당 최대 텔레메트리 발행 건수.
pub const MAX_TELEMETRY_LABEL_BYTES: usize = 64;
pub const MAX_TELEMETRY_TARGET_BYTES: usize = 128;
pub const MAX_TELEMETRY_EVENTS_PER_STREAM: u32 = 32;

/// Strips ASCII control characters and truncates `raw` on a UTF-8 char boundary to at most `max_bytes`.
pub fn sanitize_telemetry_field(raw: &str, max_bytes: usize) -> String {
    let mut out = String::with_capacity(raw.len().min(max_bytes));
    for ch in raw.trim().chars() {
        if ch.is_control() {
            continue;
        }
        if out.len().saturating_add(ch.len_utf8()) > max_bytes {
            break;
        }
        out.push(ch);
    }
    out
}

/// 스트림 진행 텔레메트리(커서·단계·영향 범위·경고 셀). Tauri 이벤트 권한 없이 기존 채널·SSE를 재사용한다.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct CopilotStreamTelemetry<'a> {
    pub cursor_target: Option<&'a str>,
    pub phase_label: &'a str,
    pub affected_bounds: Option<&'a str>,
    pub warning_cells: &'a [&'a str],
}

/// 스트림 이벤트 유형: 일반 텍스트 조각 또는 진행 텔레메트리.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CopilotStreamKind<'a> {
    Text,
    Telemetry(CopilotStreamTelemetry<'a>),
}

/// 스트림으로 받은 모델 글 한 조각 또는 진행 텔레메트리. 호스트가 화면으로 보낸다.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct CopilotStreamEvent<'a> {
    pub request_id: &'a str,
    /// 요청 안에서 0부터 늘어나는 번호. 화면은 빠진 번호가 있으면 스트림 글을 버리고 최종 응답을 쓴다.
    pub seq: u32,
    pub text: &'a str,
    pub kind: CopilotStreamKind<'a>,
}

impl<'a> CopilotStreamEvent<'a> {
    pub const fn text(request_id: &'a str, seq: u32, text: &'a str) -> Self {
        Self {
            request_id,
            seq,
            text,
            kind: CopilotStreamKind::Text,
        }
    }

    pub const fn telemetry(
        request_id: &'a str,
        seq: u32,
        telemetry: CopilotStreamTelemetry<'a>,
    ) -> Self {
        Self {
            request_id,
            seq,
            text: "",
            kind: CopilotStreamKind::Telemetry(telemetry),
        }
    }
}

pub type CopilotEventSink<'a> = dyn Fn(&CopilotStreamEvent<'_>) + 'a;

/// Enterprise PII handling mode for non-loopback Copilot egress.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub enum PiiMode {
    #[default]
    Optional,
    Mandatory,
    BlockEgress,
}

impl PiiMode {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Optional => "optional",
            Self::Mandatory => "mandatory",
            Self::BlockEgress => "block_egress",
        }
    }

    pub fn parse(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "" | "optional" => Some(Self::Optional),
            "mandatory" => Some(Self::Mandatory),
            "block_egress" => Some(Self::BlockEgress),
            _ => None,
        }
    }
}

/// Enterprise network separation mode (cloud / on-prem LAN / loopback-only).
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub enum NetworkMode {
    #[default]
    Cloud,
    LanOnly,
    LoopbackOnly,
}

impl NetworkMode {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Cloud => "cloud",
            Self::LanOnly => "lan_only",
            Self::LoopbackOnly => "loopback_only",
        }
    }

    pub fn parse(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "" | "cloud" => Some(Self::Cloud),
            "lan_only" => Some(Self::LanOnly),
            "loopback_only" => Some(Self::LoopbackOnly),
            _ => None,
        }
    }
}

/// Enterprise security guard enforced in-engine (fail-closed) before serialization or socket open.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct CopilotEnterpriseGuard {
    pub policy_load_error: Option<String>,
    pub pii_mode: PiiMode,
    pub network_mode: NetworkMode,
    pub allow_lan_local: bool,
    pub proxy_active: bool,
    pub require_zdr: bool,
    pub zdr_attested_hosts: Vec<String>,
    pub allowed_hosts: Vec<String>,
    pub lock_provider: bool,
    pub locked_provider: Option<String>,
    pub locked_base_url: Option<String>,
    pub locked_model: Option<String>,
}

impl CopilotEnterpriseGuard {
    pub fn from_load_error(err: String) -> Self {
        Self {
            policy_load_error: Some(err),
            ..Self::default()
        }
    }

    pub fn check_policy_loaded(&self) -> Result<(), ConsorsOfficeError> {
        if let Some(err) = &self.policy_load_error {
            return Err(ConsorsOfficeError::SecurityViolation(format!(
                "기업 정책 설정을 적용하지 못했습니다: {err}"
            )));
        }
        Ok(())
    }

    pub fn validate_pii_override(&self, allow_pii_once: bool) -> Result<(), ConsorsOfficeError> {
        if allow_pii_once && self.pii_mode != PiiMode::Optional {
            return Err(ConsorsOfficeError::SecurityViolation(
                "관리자 개인정보 보호 정책에 따라 원문 1회 전송이 차단되었습니다.".to_string(),
            ));
        }
        Ok(())
    }

    pub fn validate_provider_lock(
        &self,
        provider: &ProviderConfig,
        require_model: bool,
    ) -> Result<(), ConsorsOfficeError> {
        self.check_policy_loaded()?;
        if !self.lock_provider {
            return Ok(());
        }
        let (Some(locked_provider), Some(locked_base_url), Some(locked_model)) = (
            self.locked_provider.as_deref(),
            self.locked_base_url.as_deref(),
            self.locked_model.as_deref(),
        ) else {
            return Err(ConsorsOfficeError::SecurityViolation(
                "잠긴 기업 정책에 제공자·엔드포인트·모델이 모두 필요합니다.".to_string(),
            ));
        };
        let expected_kind = ProviderKind::parse(locked_provider).map_err(|_| {
            ConsorsOfficeError::SecurityViolation(
                "잠긴 기업 정책의 제공자 식별자가 올바르지 않습니다.".to_string(),
            )
        })?;
        if provider.kind != expected_kind {
            return Err(ConsorsOfficeError::SecurityViolation(
                "관리자 정책에 의해 모델 제공자가 고정되어 있습니다.".to_string(),
            ));
        }
        if provider.base_url.trim() != locked_base_url.trim() {
            return Err(ConsorsOfficeError::SecurityViolation(
                "관리자 정책에 의해 모델 엔드포인트 URL이 고정되어 있습니다.".to_string(),
            ));
        }
        let req_model = provider.model.trim();
        if (require_model || !req_model.is_empty()) && req_model != locked_model.trim() {
            return Err(ConsorsOfficeError::SecurityViolation(
                "관리자 정책에 의해 모델 ID가 고정되어 있습니다.".to_string(),
            ));
        }
        Ok(())
    }

    pub fn validate_host_allowed(&self, host: &str) -> Result<(), ConsorsOfficeError> {
        if self.allowed_hosts.is_empty() {
            return Ok(());
        }
        let bare = host
            .trim()
            .trim_start_matches('[')
            .trim_end_matches(']')
            .trim_end_matches('.')
            .to_ascii_lowercase();
        if self.allowed_hosts.iter().any(|allowed| allowed == &bare) {
            Ok(())
        } else {
            Err(ConsorsOfficeError::SecurityViolation(
                "관리자 정책에서 허용하지 않는 모델 호스트입니다.".to_string(),
            ))
        }
    }

    /// Validates Zero Data Retention (ZDR) eligibility for a resolved endpoint.
    ///
    /// Returns `Ok(true)` when ZDR policy is active and satisfied, `Ok(false)` when ZDR is not required.
    pub fn validate_zdr_host_and_addrs(
        &self,
        host: &str,
        resolved_addrs: &[SocketAddr],
    ) -> Result<bool, ConsorsOfficeError> {
        if !self.require_zdr {
            return Ok(false);
        }
        if super::cache::is_google_ai_studio_host(host) {
            return Err(ConsorsOfficeError::SecurityViolation(
                "ZDR 정책에서는 generativelanguage.googleapis.com을 사용할 수 없습니다."
                    .to_string(),
            ));
        }
        if !resolved_addrs.is_empty()
            && resolved_addrs
                .iter()
                .all(|addr| super::ssrf::is_lan_or_loopback_ip(addr.ip()))
        {
            return Ok(true);
        }
        let bare = host
            .trim()
            .trim_start_matches('[')
            .trim_end_matches(']')
            .trim_end_matches('.')
            .to_ascii_lowercase();
        if self
            .zdr_attested_hosts
            .iter()
            .any(|allowed| allowed.eq_ignore_ascii_case(&bare))
        {
            Ok(true)
        } else {
            Err(ConsorsOfficeError::SecurityViolation(
                "ZDR(Zero Data Retention) 정책에 따라 인증되지 않은 외부 호스트로의 전송이 차단되었습니다."
                    .to_string(),
            ))
        }
    }
}

/// Strictly metadata-only audit record emitted by Copilot actions (never contains prompt, reply, path, or secret).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct CopilotAuditEvent<'a> {
    pub event: &'a str,
    pub module: Option<&'a str>,
    pub provider: &'a str,
    pub model: &'a str,
    pub host: &'a str,
    pub network_mode: NetworkMode,
    pub pii_mode: PiiMode,
    pub pii_redacted_count: usize,
    pub zdr_applied: bool,
    pub outcome: &'a str,
    pub error_kind: Option<&'a str>,
    pub in_tokens: Option<u64>,
    pub out_tokens: Option<u64>,
    pub cached_tokens: Option<u64>,
    pub cache_write_tokens: Option<u64>,
    pub ttft_ms: Option<u64>,
    pub cost_nano_usd: Option<u64>,
    pub taint_level: Option<&'a str>,
}

pub type CopilotAuditSink<'a> =
    dyn Fn(&CopilotAuditEvent<'_>) -> Result<(), ConsorsOfficeError> + 'a;

/// 코파일럿이 호스트(데스크톱 셸)에 기대는 것: 일반 전송, 스트림 전송, 스트림 조각 통로, 기업 보안 정책, 감사 로그 싱크.
#[derive(Clone, Copy, Default)]
pub struct CopilotHost<'a> {
    pub llm: Option<&'a CopilotLlmClient<'a>>,
    pub llm_stream: Option<&'a CopilotStreamClient<'a>>,
    pub events: Option<&'a CopilotEventSink<'a>>,
    pub enterprise: Option<&'a CopilotEnterpriseGuard>,
    pub audit_sink: Option<&'a CopilotAuditSink<'a>>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CopilotMode {
    Ask,
    Plan,
    Edit,
}

impl CopilotMode {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Ask => "ask",
            Self::Plan => "plan",
            Self::Edit => "edit",
        }
    }

    pub fn parse(raw: &str) -> Result<Self, ConsorsOfficeError> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "ask" => Ok(Self::Ask),
            "plan" => Ok(Self::Plan),
            "edit" | "act" => Ok(Self::Edit),
            other => Err(ConsorsOfficeError::InvalidArgument(format!(
                "지원하지 않는 코파일럿 모드입니다: {other}"
            ))),
        }
    }
}

/// Dynamic tool schema verbosity selector (`schemaMode`).
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub enum SchemaMode {
    #[default]
    Full,
    Compact,
}

impl SchemaMode {
    pub fn parse_optional(raw: &str) -> Result<Self, ConsorsOfficeError> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "" | "full" => Ok(Self::Full),
            "compact" => Ok(Self::Compact),
            other => Err(ConsorsOfficeError::InvalidArgument(format!(
                "지원하지 않는 schemaMode 값입니다: {other}"
            ))),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CopilotModule {
    Sheet,
    Doc,
    Hwp,
    Slide,
    Pdf,
    Base,
    Board,
}

impl CopilotModule {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Sheet => "SHEET",
            Self::Doc => "DOC",
            Self::Hwp => "HWP",
            Self::Slide => "SLIDE",
            Self::Pdf => "PDF",
            Self::Base => "BASE",
            Self::Board => "BOARD",
        }
    }

    pub fn parse(raw: &str) -> Result<Self, ConsorsOfficeError> {
        match raw.trim().to_ascii_uppercase().as_str() {
            "SHEET" => Ok(Self::Sheet),
            "DOC" => Ok(Self::Doc),
            "HWP" => Ok(Self::Hwp),
            "SLIDE" => Ok(Self::Slide),
            "PDF" => Ok(Self::Pdf),
            "BASE" => Ok(Self::Base),
            "BOARD" => Ok(Self::Board),
            other => Err(ConsorsOfficeError::InvalidArgument(format!(
                "지원하지 않는 코파일럿 문서 모듈입니다: {other}"
            ))),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ReasoningEffort {
    Low,
    Medium,
    High,
}

impl ReasoningEffort {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Low => "low",
            Self::Medium => "medium",
            Self::High => "high",
        }
    }

    pub fn parse_optional(raw: &str) -> Result<Option<Self>, ConsorsOfficeError> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "" => Ok(None),
            "low" => Ok(Some(Self::Low)),
            "medium" => Ok(Some(Self::Medium)),
            "high" => Ok(Some(Self::High)),
            other => Err(ConsorsOfficeError::InvalidArgument(format!(
                "지원하지 않는 추론 수준입니다: {other}"
            ))),
        }
    }

    pub fn budget_tokens(self) -> u32 {
        match self {
            Self::Low => 1024,
            Self::Medium => 4096,
            Self::High => 8192,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ProviderKind {
    OpenAi,
    Anthropic,
    Google,
    DeepSeek,
    OpenRouter,
    Mistral,
    Groq,
    Xai,
    AzureOpenAi,
    Ollama,
    LmStudio,
    RemoteHttps,
    LocalHttp,
}

struct ProviderSpec {
    kind: ProviderKind,
    id: &'static str,
    display_name: &'static str,
    default_base_url: &'static str,
    local_loopback: bool,
    requires_api_key: bool,
}

const PROVIDER_SPECS: [ProviderSpec; 13] = [
    ProviderSpec {
        kind: ProviderKind::OpenAi,
        id: "openai",
        display_name: "OpenAI",
        default_base_url: "https://api.openai.com/v1",
        local_loopback: false,
        requires_api_key: true,
    },
    ProviderSpec {
        kind: ProviderKind::Anthropic,
        id: "anthropic",
        display_name: "Anthropic",
        default_base_url: "https://api.anthropic.com/v1",
        local_loopback: false,
        requires_api_key: true,
    },
    ProviderSpec {
        kind: ProviderKind::Google,
        id: "google",
        display_name: "Google",
        default_base_url: "https://generativelanguage.googleapis.com/v1beta",
        local_loopback: false,
        requires_api_key: true,
    },
    ProviderSpec {
        kind: ProviderKind::DeepSeek,
        id: "deepseek",
        display_name: "DeepSeek",
        default_base_url: "https://api.deepseek.com",
        local_loopback: false,
        requires_api_key: true,
    },
    ProviderSpec {
        kind: ProviderKind::OpenRouter,
        id: "openrouter",
        display_name: "OpenRouter",
        default_base_url: "https://openrouter.ai/api/v1",
        local_loopback: false,
        requires_api_key: true,
    },
    ProviderSpec {
        kind: ProviderKind::Mistral,
        id: "mistral",
        display_name: "Mistral",
        default_base_url: "https://api.mistral.ai/v1",
        local_loopback: false,
        requires_api_key: true,
    },
    ProviderSpec {
        kind: ProviderKind::Groq,
        id: "groq",
        display_name: "Groq",
        default_base_url: "https://api.groq.com/openai/v1",
        local_loopback: false,
        requires_api_key: true,
    },
    ProviderSpec {
        kind: ProviderKind::Xai,
        id: "xai",
        display_name: "xAI",
        default_base_url: "https://api.x.ai/v1",
        local_loopback: false,
        requires_api_key: true,
    },
    ProviderSpec {
        kind: ProviderKind::AzureOpenAi,
        id: "azure_openai",
        display_name: "Azure OpenAI",
        default_base_url: "",
        local_loopback: false,
        requires_api_key: true,
    },
    ProviderSpec {
        kind: ProviderKind::Ollama,
        id: "ollama",
        display_name: "Ollama (로컬)",
        default_base_url: "http://127.0.0.1:11434/v1",
        local_loopback: true,
        requires_api_key: false,
    },
    ProviderSpec {
        kind: ProviderKind::LmStudio,
        id: "lmstudio",
        display_name: "LM Studio (로컬)",
        default_base_url: "http://127.0.0.1:1234/v1",
        local_loopback: true,
        requires_api_key: false,
    },
    ProviderSpec {
        kind: ProviderKind::RemoteHttps,
        id: "custom",
        display_name: "OpenAI 호환 API",
        default_base_url: "",
        local_loopback: false,
        requires_api_key: false,
    },
    ProviderSpec {
        kind: ProviderKind::LocalHttp,
        id: "local_http",
        display_name: "로컬 서버 (127.0.0.1)",
        default_base_url: "",
        local_loopback: true,
        requires_api_key: false,
    },
];

impl ProviderKind {
    fn spec(self) -> &'static ProviderSpec {
        &PROVIDER_SPECS[self as usize]
    }

    pub fn parse(raw: &str) -> Result<Self, ConsorsOfficeError> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "" => Err(ConsorsOfficeError::InvalidArgument(
                "모델 설정에서 제공자와 모델을 먼저 선택해야 합니다.".to_string(),
            )),
            "gemini" => Ok(Self::Google),
            "azure" => Ok(Self::AzureOpenAi),
            "lm_studio" => Ok(Self::LmStudio),
            "remote_https" => Ok(Self::RemoteHttps),
            id => PROVIDER_SPECS
                .iter()
                .find(|s| s.id == id)
                .map(|s| s.kind)
                .ok_or_else(|| {
                    ConsorsOfficeError::InvalidArgument(format!(
                        "지원하지 않는 모델 공급자 유형입니다: {id}"
                    ))
                }),
        }
    }

    pub fn as_id(self) -> &'static str {
        self.spec().id
    }

    pub fn display_name(self) -> &'static str {
        self.spec().display_name
    }

    pub fn default_base_url(self) -> &'static str {
        self.spec().default_base_url
    }

    pub fn is_local_loopback(self) -> bool {
        self.spec().local_loopback
    }

    pub fn requires_api_key(self) -> bool {
        self.spec().requires_api_key
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ProviderConfig {
    pub kind: ProviderKind,
    pub base_url: String,
    pub model: String,
    pub api_key: String,
    pub reasoning_effort: Option<ReasoningEffort>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HistoryMessage {
    pub role: String,
    pub text: String,
}

/// 구조화된 에이전트 루프 단계의 단일 도구 호출 항목.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LoopToolCall {
    pub id: String,
    pub name: String,
    pub arguments_json: String,
}

/// 구조화된 에이전트 루프 단계의 단일 도구 실행 결과 항목.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LoopToolResult {
    pub tool_call_id: String,
    pub name: String,
    pub source: String,
    pub content: String,
    pub is_error: bool,
}

/// 멀티턴 에이전트 루프 단계(레거시 평문 `{ role, text }` 및 네이티브 `toolCalls`/`toolResults` 호환).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LoopStep {
    pub role: String,
    pub text: String,
    pub tool_calls: Vec<LoopToolCall>,
    pub tool_results: Vec<LoopToolResult>,
}

impl LoopStep {
    pub fn plain(role: impl Into<String>, text: impl Into<String>) -> Self {
        Self {
            role: role.into(),
            text: text.into(),
            tool_calls: Vec::new(),
            tool_results: Vec::new(),
        }
    }
}

impl From<HistoryMessage> for LoopStep {
    fn from(msg: HistoryMessage) -> Self {
        Self::plain(msg.role, msg.text)
    }
}

/// 선택 영역 명령. 모델에 보내는 지시문은 `prompt.rs`가 명령마다 따로 쓴다.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CopilotCommand {
    Rewrite,
    Summarize,
    Shorten,
    Lengthen,
    FixSpelling,
    Translate,
    VisualizeTable,
}

impl CopilotCommand {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Rewrite => "rewrite",
            Self::Summarize => "summarize",
            Self::Shorten => "shorten",
            Self::Lengthen => "lengthen",
            Self::FixSpelling => "fix_spelling",
            Self::Translate => "translate",
            Self::VisualizeTable => "visualize_table",
        }
    }

    pub fn parse_optional(raw: &str) -> Result<Option<Self>, ConsorsOfficeError> {
        match raw.trim() {
            "" => Ok(None),
            "rewrite" => Ok(Some(Self::Rewrite)),
            "summarize" => Ok(Some(Self::Summarize)),
            "shorten" => Ok(Some(Self::Shorten)),
            "lengthen" => Ok(Some(Self::Lengthen)),
            "fix_spelling" => Ok(Some(Self::FixSpelling)),
            "translate" => Ok(Some(Self::Translate)),
            "visualize_table" => Ok(Some(Self::VisualizeTable)),
            other => Err(ConsorsOfficeError::InvalidArgument(format!(
                "지원하지 않는 선택 영역 명령입니다: {other}"
            ))),
        }
    }
}

/// 화면이 로컬 MCP 클라이언트에서 확인해 넘긴 읽기 전용 도구 한 건.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CopilotMcpTool {
    pub name: String,
    pub description: String,
    pub input_schema_json: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CopilotRunRequest {
    pub mode: CopilotMode,
    pub module: CopilotModule,
    pub command: Option<CopilotCommand>,
    pub style_preset: Option<String>,
    pub prompt: String,
    pub instructions: String,
    /// Dynamic keyword-matched skill prompt routed to Tier 4 volatile state (never Tier 1).
    pub active_skills_prompt: String,
    pub schema_mode: SchemaMode,
    pub active_ops: Vec<String>,
    pub usage_limits: Option<super::usage::UsageLimits>,
    pub usage_so_far: Option<super::usage::RunUsage>,
    pub session_taint: super::taint::SessionTaint,
    pub history: Vec<HistoryMessage>,
    pub loop_steps: Vec<LoopStep>,
    pub prompt_cache_key: Option<String>,
    pub lightweight: bool,
    pub allow_pii_once: bool,
    pub selection: SelectionContext,
    pub context: CopilotContext,
    pub context_delta: Option<super::delta::ContextDelta>,
    pub mentions: Vec<ContextMention>,
    pub mcp_tools: Vec<CopilotMcpTool>,
    pub images: Vec<ImageInput>,
    pub provider: ProviderConfig,
}

impl CopilotRunRequest {
    /// 질문 모드이면 모델이 돌려준 연산은 전부 버린다.
    /// 일반 대화에서만 로컬 MCP 도구를 노출한다(경량 예측·선택 명령에서는 비활성).
    pub fn active_mcp_tools(&self) -> &[CopilotMcpTool] {
        if self.lightweight || self.command.is_some() {
            &[]
        } else {
            &self.mcp_tools
        }
    }

    pub fn vision_images(&self) -> &[ImageInput] {
        if super::providers::supports_vision(self.provider.kind, &self.provider.model) {
            &self.images
        } else {
            &[]
        }
    }

    pub fn images_dropped(&self) -> bool {
        !self.images.is_empty()
            && !super::providers::supports_vision(self.provider.kind, &self.provider.model)
    }
    /// 질문·계획(`ask`/`plan`) 모드이면 모델이 돌려준 쓰기 연산은 전부 버린다.
    pub fn is_read_only(&self) -> bool {
        matches!(self.mode, CopilotMode::Ask | CopilotMode::Plan)
    }

    /// 이력 없는 첫 턴 단순 질문·단순 서식 변경인지 판별한다.
    pub fn is_simple_first_turn(&self) -> bool {
        if !self.history.is_empty() || !self.loop_steps.is_empty() || self.command.is_some() {
            return false;
        }
        let prompt = self.prompt.trim();
        if prompt.len() > 160 {
            return false;
        }
        const COMPLEX_MARKERS: [&str; 12] = [
            "분석",
            "비교",
            "추론",
            "검증",
            "설계",
            "계산",
            "수식",
            "함수",
            "차트",
            "피벗",
            "다이어그램",
            "슬라이드 추가",
        ];
        if COMPLEX_MARKERS.iter().any(|m| prompt.contains(m)) {
            return false;
        }
        const COMPLEX_EN_MARKERS: [&str; 11] = [
            "analyze",
            "analyse",
            "compare",
            "calculate",
            "formula",
            "chart",
            "pivot",
            "diagram",
            "design",
            "evaluate",
            "explain why",
        ];
        let prompt_lower = prompt.to_ascii_lowercase();
        if COMPLEX_EN_MARKERS.iter().any(|m| prompt_lower.contains(m)) {
            return false;
        }
        if self.is_read_only() {
            return true;
        }
        const SIMPLE_FORMAT_MARKERS: [&str; 11] = [
            "서식",
            "굵게",
            "글꼴",
            "배경색",
            "색상",
            "정렬",
            "밑줄",
            "기울임",
            "너비",
            "높이",
            "맞춤법",
        ];
        SIMPLE_FORMAT_MARKERS.iter().any(|m| prompt.contains(m))
    }

    /// 요청 유형별 기본 출력 토큰 상한을 차등 산정한다(추론 모델 예산은 호출 측에서 가산).
    pub fn effective_output_base_cap(&self) -> u32 {
        if self.lightweight {
            return LIGHTWEIGHT_MAX_OUTPUT_TOKENS;
        }
        if let Some(cmd) = self.command {
            return if cmd == CopilotCommand::VisualizeTable {
                4_096
            } else {
                2_048
            };
        }
        if self.is_read_only() {
            return if self.module != CopilotModule::Pdf
                && self.history.is_empty()
                && self.loop_steps.is_empty()
                && self.prompt.len() <= 160
            {
                2_048
            } else {
                4_096
            };
        }
        MAX_OUTPUT_TOKENS
    }

    /// 단순 변환 선택 명령(`Summarize` 포함) 및 이력 없는 첫 턴 단순 질문/서식은 추론 강도를 `low`로 제한한다.
    pub fn effective_reasoning_effort(&self) -> Option<ReasoningEffort> {
        if self.lightweight {
            return None;
        }
        let effort = self.provider.reasoning_effort?;
        if matches!(
            self.command,
            Some(
                CopilotCommand::FixSpelling
                    | CopilotCommand::Shorten
                    | CopilotCommand::Lengthen
                    | CopilotCommand::Rewrite
                    | CopilotCommand::Translate
                    | CopilotCommand::Summarize
            )
        ) || self.is_simple_first_turn()
        {
            return Some(ReasoningEffort::Low);
        }
        Some(effort)
    }

    #[cfg(test)]
    pub fn default_for_test(module: CopilotModule) -> Self {
        Self {
            mode: CopilotMode::Ask,
            module,
            command: None,
            style_preset: None,
            prompt: "확인".to_string(),
            instructions: String::new(),
            active_skills_prompt: String::new(),
            schema_mode: SchemaMode::Full,
            active_ops: Vec::new(),
            usage_limits: None,
            usage_so_far: None,
            session_taint: super::taint::SessionTaint::default(),
            history: Vec::new(),
            loop_steps: Vec::new(),
            prompt_cache_key: None,
            lightweight: false,
            allow_pii_once: false,
            selection: SelectionContext::default(),
            context: CopilotContext::default(),
            context_delta: None,
            mentions: Vec::new(),
            mcp_tools: Vec::new(),
            images: Vec::new(),
            provider: ProviderConfig {
                kind: ProviderKind::OpenAi,
                base_url: "https://api.openai.com/v1".to_string(),
                model: "gpt-4o".to_string(),
                api_key: "sk-test".to_string(),
                reasoning_effort: None,
            },
        }
    }
}

/// 화면 쪽 `CHART_TYPES`(`sheet-layout.js`)와 같은 종류.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ChartType {
    Column,
    Bar,
    Line,
    Pie,
    Scatter,
}

impl ChartType {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Column => "column",
            Self::Bar => "bar",
            Self::Line => "line",
            Self::Pie => "pie",
            Self::Scatter => "scatter",
        }
    }

    pub fn parse(raw: &str) -> Option<Self> {
        match raw {
            "column" => Some(Self::Column),
            "bar" => Some(Self::Bar),
            "line" => Some(Self::Line),
            "pie" => Some(Self::Pie),
            "scatter" => Some(Self::Scatter),
            _ => None,
        }
    }
}

/// 화면 쪽 `CHART_LEGENDS`와 같은 범례 위치.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ChartLegend {
    Right,
    Bottom,
    Top,
    Left,
    None,
}

impl ChartLegend {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Right => "right",
            Self::Bottom => "bottom",
            Self::Top => "top",
            Self::Left => "left",
            Self::None => "none",
        }
    }

    pub fn parse(raw: &str) -> Option<Self> {
        match raw {
            "right" => Some(Self::Right),
            "bottom" => Some(Self::Bottom),
            "top" => Some(Self::Top),
            "left" => Some(Self::Left),
            "none" => Some(Self::None),
            _ => None,
        }
    }
}

pub use consorsoffice_formats::json_out::push_json_string as push_json_str;

pub fn is_valid_hex_color(raw: &str) -> bool {
    let b = raw.as_bytes();
    b.len() == 7 && b[0] == b'#' && b[1..].iter().all(u8::is_ascii_hexdigit)
}

pub fn is_valid_a1_coord(raw: &str) -> bool {
    let t = raw.trim();
    !t.is_empty()
        && t.len() <= 16
        && t.bytes().all(|b| b.is_ascii_alphanumeric())
        && PackedCellCoordinate::parse_a1(t).is_ok()
}

/// 셀 범위 문자열을 해석한다. 문자 집합·길이·셀 수(`MAX_SHEET_RANGE_CELLS`)를 넘으면 `None`.
pub fn parse_bounded_range(raw: &str) -> Option<CellRange> {
    parse_range_with_cap(raw, MAX_SHEET_RANGE_CELLS)
}

/// 벡터 연산용 셀 범위 문자열을 해석한다(최대 `MAX_VECTOR_OP_CELLS` = 250,000셀).
pub fn parse_bounded_vector_range(raw: &str) -> Option<CellRange> {
    parse_range_with_cap(raw, MAX_VECTOR_OP_CELLS)
}

fn parse_range_with_cap(raw: &str, max_cells: usize) -> Option<CellRange> {
    let t = raw.trim();
    if t.is_empty() || t.len() > 40 || !t.bytes().all(|b| b.is_ascii_alphanumeric() || b == b':') {
        return None;
    }
    CellRange::parse(t)
        .ok()
        .filter(|r| r.cell_count() <= max_cells)
}

pub fn is_valid_range_ref(raw: &str) -> bool {
    parse_bounded_range(raw).is_some()
}

pub(super) fn opt_str<'a>(
    entries: &'a [(String, StrictJsonValue)],
    key: &str,
) -> Result<Option<&'a str>, ConsorsOfficeError> {
    match StrictJsonValue::get_field(entries, key) {
        None | Some(StrictJsonValue::Null) => Ok(None),
        Some(StrictJsonValue::Str(s)) => Ok(Some(s.as_str())),
        Some(_) => Err(ConsorsOfficeError::InvalidArgument(format!(
            "JSON 필드 '{key}'는 문자열이어야 합니다."
        ))),
    }
}

pub(super) fn opt_scalar_string(
    entries: &[(String, StrictJsonValue)],
    key: &str,
) -> Result<String, ConsorsOfficeError> {
    match StrictJsonValue::get_field(entries, key) {
        None | Some(StrictJsonValue::Null) => Ok(String::new()),
        Some(v) => v.to_scalar_string().ok_or_else(|| {
            ConsorsOfficeError::InvalidArgument(format!(
                "JSON 필드 '{key}'는 스칼라 값이어야 합니다."
            ))
        }),
    }
}

pub fn parse_provider_config(
    entries: &[(String, StrictJsonValue)],
) -> Result<ProviderConfig, ConsorsOfficeError> {
    let Some(val) = StrictJsonValue::get_field(entries, "provider") else {
        return Err(ConsorsOfficeError::InvalidArgument(
            "모델 설정에서 제공자와 모델을 먼저 선택해야 합니다.".to_string(),
        ));
    };
    if matches!(val, StrictJsonValue::Null) {
        return Err(ConsorsOfficeError::InvalidArgument(
            "모델 설정에서 제공자와 모델을 먼저 선택해야 합니다.".to_string(),
        ));
    }
    let obj = val.as_object().ok_or_else(|| {
        ConsorsOfficeError::InvalidArgument("'provider' 필드는 객체여야 합니다.".to_string())
    })?;
    let raw_api_key = opt_str(obj, "apiKey")?.unwrap_or("");
    if raw_api_key.len() > MAX_API_KEY_BYTES {
        return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
            "apiKey 길이가 상한({MAX_API_KEY_BYTES} bytes)을 초과했습니다."
        )));
    }
    let kind = ProviderKind::parse(opt_str(obj, "kind")?.unwrap_or(""))?;
    let raw_base = opt_str(obj, "baseUrl")?.unwrap_or("").trim();
    if raw_base.len() > MAX_BASE_URL_BYTES {
        return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
            "baseUrl 길이가 상한({MAX_BASE_URL_BYTES} bytes)을 초과했습니다."
        )));
    }
    let base_url = if raw_base.is_empty() {
        kind.default_base_url().to_string()
    } else {
        raw_base.to_string()
    };
    let raw_model = opt_str(obj, "model")?.unwrap_or("").trim();
    if raw_model.len() > MAX_MODEL_NAME_BYTES {
        return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
            "model 길이가 상한({MAX_MODEL_NAME_BYTES} bytes)을 초과했습니다."
        )));
    }
    let model = raw_model.to_string();
    let api_key = raw_api_key.to_string();
    let reasoning_effort =
        ReasoningEffort::parse_optional(opt_str(obj, "reasoningEffort")?.unwrap_or(""))?;
    let _allow_lan_local = parse_optional_bool(obj, "allowLanLocal")?;
    Ok(ProviderConfig {
        kind,
        base_url,
        model,
        api_key,
        reasoning_effort,
    })
}

fn parse_optional_bool(
    entries: &[(String, StrictJsonValue)],
    key: &str,
) -> Result<bool, ConsorsOfficeError> {
    match StrictJsonValue::get_field(entries, key) {
        None | Some(StrictJsonValue::Null) => Ok(false),
        Some(StrictJsonValue::Bool(v)) => Ok(*v),
        Some(_) => Err(ConsorsOfficeError::InvalidArgument(format!(
            "JSON 필드 '{key}'는 불리언이어야 합니다."
        ))),
    }
}

pub fn parse_provider_allow_lan_local(
    entries: &[(String, StrictJsonValue)],
) -> Result<bool, ConsorsOfficeError> {
    let Some(obj) =
        StrictJsonValue::get_field(entries, "provider").and_then(StrictJsonValue::as_object)
    else {
        return Ok(false);
    };
    parse_optional_bool(obj, "allowLanLocal")
}

pub fn parse_run_request(
    entries: &[(String, StrictJsonValue)],
) -> Result<CopilotRunRequest, ConsorsOfficeError> {
    let mode = CopilotMode::parse(opt_str(entries, "mode")?.unwrap_or("ask"))?;
    let module = CopilotModule::parse(opt_str(entries, "module")?.unwrap_or("DOC"))?;
    let command = CopilotCommand::parse_optional(opt_str(entries, "command")?.unwrap_or(""))?;
    let style_preset = match opt_str(entries, "stylePreset")? {
        None => None,
        Some(raw) => {
            let trimmed = raw.trim().to_ascii_lowercase();
            if trimmed.is_empty() {
                None
            } else if matches!(
                trimmed.as_str(),
                "default"
                    | "concise"
                    | "formal"
                    | "friendly"
                    | "official_outline"
                    | "draft_doc"
                    | "press_release"
            ) {
                Some(trimmed)
            } else {
                return Err(ConsorsOfficeError::InvalidArgument(format!(
                    "지원하지 않는 문체 프리셋입니다: {trimmed}"
                )));
            }
        }
    };
    let prompt_raw = opt_str(entries, "prompt")?.unwrap_or("");
    if prompt_raw.len() > MAX_PROMPT_BYTES {
        return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
            "프롬프트 크기({} bytes)가 상한({MAX_PROMPT_BYTES} bytes)을 초과했습니다.",
            prompt_raw.len()
        )));
    }
    let prompt = prompt_raw.trim().to_string();
    if prompt.is_empty() {
        return Err(ConsorsOfficeError::InvalidArgument(
            "프롬프트를 입력하세요.".to_string(),
        ));
    }
    let instructions_raw = opt_str(entries, "instructions")?.unwrap_or("");
    if instructions_raw.len() > MAX_INSTRUCTIONS_BYTES {
        return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
            "지시문 크기({} bytes)가 상한({MAX_INSTRUCTIONS_BYTES} bytes)을 초과했습니다.",
            instructions_raw.len()
        )));
    }
    let instructions = instructions_raw.trim().to_string();

    // Dynamic skills prompt is routed to Tier 4 volatile state and clipped safely on UTF-8 boundary
    // so combining instructions + keyword skills never breaks Tier 1 cache or triggers 4096 B overflow.
    let active_skills_raw = opt_str(entries, "activeSkillsPrompt")?.unwrap_or("").trim();
    let active_skills_prompt = if active_skills_raw.len() > MAX_ACTIVE_SKILLS_BYTES {
        let cut = super::cache::clamp_utf8_boundary(active_skills_raw, MAX_ACTIVE_SKILLS_BYTES);
        active_skills_raw[..cut].to_string()
    } else {
        active_skills_raw.to_string()
    };
    let schema_mode = SchemaMode::parse_optional(opt_str(entries, "schemaMode")?.unwrap_or(""))?;
    let active_ops = parse_active_ops(entries)?;
    let usage_limits = super::usage::parse_usage_limits(entries)?;
    let usage_so_far = super::usage::parse_usage_so_far(entries)?;
    let session_taint = super::taint::parse_session_taint(entries)?;

    let history = parse_history_field(entries, "history")?;
    let loop_steps = parse_loop_steps_field(entries, "loopSteps")?;
    if history.len().saturating_add(loop_steps.len()) > MAX_HISTORY_ITEMS * 2 {
        return Err(ConsorsOfficeError::ResourceBudgetExceeded(
            "대화 및 루프 단계 총 개수가 상한을 초과했습니다.".to_string(),
        ));
    }
    let prompt_cache_key = match opt_str(entries, "promptCacheKey")? {
        Some(raw) => {
            let trimmed = raw.trim();
            if trimmed.len() > MAX_PROMPT_CACHE_KEY_BYTES {
                return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                    "promptCacheKey 크기가 상한({MAX_PROMPT_CACHE_KEY_BYTES} bytes)을 초과했습니다."
                )));
            }
            (!trimmed.is_empty()).then(|| trimmed.to_string())
        }
        None => None,
    };
    let lightweight = StrictJsonValue::get_field(entries, "lightweight")
        .and_then(StrictJsonValue::as_bool)
        .unwrap_or(false);
    let allow_pii_once = StrictJsonValue::get_field(entries, "allowPiiOnce")
        .and_then(StrictJsonValue::as_bool)
        .unwrap_or(false);
    let selection = parse_selection(entries)?;
    let context = parse_context(entries)?;
    let context_delta = super::delta::parse_context_delta(entries)?;
    let mentions = parse_mentions(entries)?;
    let mcp_tools = parse_mcp_tools(entries)?;
    let images = parse_images(entries)?;
    let provider = parse_provider_config(entries)?;

    if let Some(cmd) = command {
        validate_command_target(mode, module, cmd, &selection, &context)?;
    }

    Ok(CopilotRunRequest {
        mode,
        module,
        command,
        style_preset,
        prompt,
        instructions,
        active_skills_prompt,
        schema_mode,
        active_ops,
        usage_limits,
        usage_so_far,
        session_taint,
        history,
        loop_steps,
        prompt_cache_key,
        lightweight,
        allow_pii_once,
        selection,
        context,
        context_delta,
        mentions,
        mcp_tools,
        images,
        provider,
    })
}

fn parse_active_ops(
    entries: &[(String, StrictJsonValue)],
) -> Result<Vec<String>, ConsorsOfficeError> {
    let Some(val) = StrictJsonValue::get_field(entries, "activeOps") else {
        return Ok(Vec::new());
    };
    if matches!(val, StrictJsonValue::Null) {
        return Ok(Vec::new());
    }
    let items = val.as_array().ok_or_else(|| {
        ConsorsOfficeError::InvalidArgument("'activeOps' 필드는 배열이어야 합니다.".to_string())
    })?;
    if items.len() > MAX_ACTIVE_OPS {
        return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
            "activeOps 항목 수({})가 상한({MAX_ACTIVE_OPS}개)을 초과했습니다.",
            items.len()
        )));
    }
    let mut out = Vec::with_capacity(items.len());
    for item in items {
        let s = item
            .as_str()
            .map(str::trim)
            .filter(|s| {
                !s.is_empty()
                    && s.len() <= 64
                    && s.bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'.')
            })
            .ok_or_else(|| {
                ConsorsOfficeError::InvalidArgument(
                    "activeOps 항목은 올바른 연산 이름 문자열이어야 합니다.".to_string(),
                )
            })?;
        if !out.iter().any(|existing| existing == s) {
            out.push(s.to_string());
        }
    }
    Ok(out)
}

fn json_bounds_ok(value: &StrictJsonValue, depth: usize, nodes: &mut usize) -> bool {
    if depth > MAX_REQ_MCP_TOOL_JSON_DEPTH {
        return false;
    }
    *nodes = nodes.saturating_add(1);
    if *nodes > MAX_REQ_MCP_TOOL_JSON_NODES {
        return false;
    }
    match value {
        StrictJsonValue::Array(items) => items
            .iter()
            .all(|item| json_bounds_ok(item, depth + 1, nodes)),
        StrictJsonValue::Object(obj) => obj
            .iter()
            .all(|(_, item)| json_bounds_ok(item, depth + 1, nodes)),
        _ => true,
    }
}

fn parse_mcp_tools(
    entries: &[(String, StrictJsonValue)],
) -> Result<Vec<CopilotMcpTool>, ConsorsOfficeError> {
    let Some(val) = StrictJsonValue::get_field(entries, "mcpTools") else {
        return Ok(Vec::new());
    };
    if matches!(val, StrictJsonValue::Null) {
        return Ok(Vec::new());
    }
    let items = val.as_array().ok_or_else(|| {
        ConsorsOfficeError::InvalidArgument("'mcpTools' 필드는 배열이어야 합니다.".to_string())
    })?;
    if items.len() > MAX_REQ_MCP_TOOLS {
        return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
            "mcpTools 항목 수({})가 상한({MAX_REQ_MCP_TOOLS}개)을 초과했습니다.",
            items.len()
        )));
    }
    let mut out = Vec::with_capacity(items.len());
    for item in items {
        let obj = item.as_object().ok_or_else(|| {
            ConsorsOfficeError::InvalidArgument("mcpTools 항목은 객체여야 합니다.".to_string())
        })?;
        let name = opt_str(obj, "name")?.unwrap_or("").trim();
        if name.len() > MAX_REQ_MCP_TOOL_NAME_BYTES
            || !name.starts_with("mcp__")
            || !name
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
            || out.iter().any(|t: &CopilotMcpTool| t.name == name)
        {
            return Err(ConsorsOfficeError::InvalidArgument(
                "mcpTools 항목의 name 형식이 올바르지 않거나 중복되었습니다.".to_string(),
            ));
        }
        let raw_desc = opt_str(obj, "description")?.unwrap_or("");
        if raw_desc.len() > MAX_REQ_MCP_TOOL_DESC_BYTES {
            return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                "mcpTools 설명이 허용 상한을 초과했습니다.".to_string(),
            ));
        }
        let description: String = raw_desc
            .chars()
            .map(|c| {
                if c.is_control() && c != '\n' && c != '\t' {
                    ' '
                } else {
                    c
                }
            })
            .collect();
        let Some(schema_val) = StrictJsonValue::get_field(obj, "inputSchema") else {
            return Err(ConsorsOfficeError::InvalidArgument(
                "mcpTools 항목에는 inputSchema가 필요합니다.".to_string(),
            ));
        };
        let Some(schema_obj) = schema_val.as_object() else {
            return Err(ConsorsOfficeError::InvalidArgument(
                "mcpTools inputSchema는 객체여야 합니다.".to_string(),
            ));
        };
        if StrictJsonValue::get_str(schema_obj, "type") != Some("object") {
            return Err(ConsorsOfficeError::InvalidArgument(
                "mcpTools inputSchema는 type이 object인 JSON Schema여야 합니다.".to_string(),
            ));
        }
        let mut nodes = 0usize;
        if !json_bounds_ok(schema_val, 0, &mut nodes) {
            return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                "mcpTools inputSchema 구조가 허용 상한을 초과했습니다.".to_string(),
            ));
        }
        let input_schema_json = schema_val.to_json_string();
        if input_schema_json.len() > MAX_REQ_MCP_TOOL_SCHEMA_BYTES {
            return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                "mcpTools inputSchema 크기가 허용 상한을 초과했습니다.".to_string(),
            ));
        }
        out.push(CopilotMcpTool {
            name: name.to_string(),
            description,
            input_schema_json,
        });
    }
    Ok(out)
}

fn parse_history_field(
    entries: &[(String, StrictJsonValue)],
    field_name: &str,
) -> Result<Vec<HistoryMessage>, ConsorsOfficeError> {
    let Some(val) = StrictJsonValue::get_field(entries, field_name) else {
        return Ok(Vec::new());
    };
    if matches!(val, StrictJsonValue::Null) {
        return Ok(Vec::new());
    }
    let items = val.as_array().ok_or_else(|| {
        ConsorsOfficeError::InvalidArgument(format!("'{field_name}' 필드는 배열이어야 합니다."))
    })?;
    if items.len() > MAX_HISTORY_ITEMS {
        return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
            "{field_name} 항목 수({})가 상한({MAX_HISTORY_ITEMS}개)을 초과했습니다.",
            items.len()
        )));
    }
    let mut out = Vec::with_capacity(items.len());
    for item in items {
        let obj = item.as_object().ok_or_else(|| {
            ConsorsOfficeError::InvalidArgument(format!("{field_name} 항목은 객체여야 합니다."))
        })?;
        let role = match opt_str(obj, "role")?.unwrap_or("user") {
            "assistant" => "assistant".to_string(),
            _ => "user".to_string(),
        };
        let text_raw = match opt_str(obj, "text")? {
            Some(s) => s,
            None => opt_str(obj, "content")?.unwrap_or(""),
        };
        let text = text_raw.trim().to_string();
        if text.len() > MAX_HISTORY_ITEM_BYTES {
            return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                "{field_name} 항목 크기가 상한({MAX_HISTORY_ITEM_BYTES} bytes)을 초과했습니다."
            )));
        }
        if !text.is_empty() {
            out.push(HistoryMessage { role, text });
        }
    }
    Ok(out)
}

/// Sanitizes a provider-issued tool call ID to `<= MAX_TOOL_CALL_ID_BYTES` (40 chars, OpenAI cap).
/// If longer than 40 chars but valid ASCII identifier characters, deterministically hash-shortens to
/// preserve uniqueness across paired `tool_use`/`tool_result` blocks without exceeding 40 chars.
pub(crate) fn sanitize_tool_id_value(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty()
        || !trimmed
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
    {
        return None;
    }
    if trimmed.len() <= MAX_TOOL_CALL_ID_BYTES {
        return Some(trimmed.to_string());
    }
    use sha2::{Digest, Sha256};
    let digest = Sha256::digest(trimmed.as_bytes());
    let mut out = String::with_capacity(28);
    out.push_str("call_");
    for byte in &digest[..11] {
        use std::fmt::Write as _;
        let _ = write!(out, "{byte:02x}");
    }
    Some(out)
}

fn sanitize_tool_id(raw: &str, fallback: String) -> String {
    sanitize_tool_id_value(raw).unwrap_or(fallback)
}

fn sanitize_tool_name(raw: &str) -> Result<String, ConsorsOfficeError> {
    let trimmed = raw.trim();
    if trimmed.is_empty()
        || trimmed.len() > MAX_REQ_MCP_TOOL_NAME_BYTES
        || !trimmed
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-' || b == b'.')
    {
        return Err(ConsorsOfficeError::InvalidArgument(
            "loopSteps 도구 이름이 올바르지 않습니다.".to_string(),
        ));
    }
    Ok(trimmed.to_string())
}

fn parse_loop_tool_calls(
    obj: &[(String, StrictJsonValue)],
    step_idx: usize,
) -> Result<Vec<LoopToolCall>, ConsorsOfficeError> {
    let Some(val) = StrictJsonValue::get_field(obj, "toolCalls") else {
        return Ok(Vec::new());
    };
    if matches!(val, StrictJsonValue::Null) {
        return Ok(Vec::new());
    }
    let items = val.as_array().ok_or_else(|| {
        ConsorsOfficeError::InvalidArgument(
            "'loopSteps[].toolCalls'는 배열이어야 합니다.".to_string(),
        )
    })?;
    if items.len() > MAX_LLM_TOOL_CALLS {
        return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
            "loopSteps toolCalls 수({})가 상한({MAX_LLM_TOOL_CALLS}개)을 초과했습니다.",
            items.len()
        )));
    }
    let mut out = Vec::with_capacity(items.len());
    for (tc_idx, item) in items.iter().enumerate() {
        let tc_obj = item.as_object().ok_or_else(|| {
            ConsorsOfficeError::InvalidArgument(
                "loopSteps toolCalls 항목은 객체여야 합니다.".to_string(),
            )
        })?;
        let name = sanitize_tool_name(
            opt_str(tc_obj, "name")?
                .or(opt_str(tc_obj, "tool")?)
                .unwrap_or(""),
        )?;
        let id = sanitize_tool_id(
            opt_str(tc_obj, "id")?.unwrap_or(""),
            format!("call_step_{step_idx}_{tc_idx}"),
        );
        let arguments_json = match StrictJsonValue::get_field(tc_obj, "arguments")
            .or_else(|| StrictJsonValue::get_field(tc_obj, "args"))
        {
            None | Some(StrictJsonValue::Null) => {
                // Collect remaining non-metadata fields when flattened (`{ name, startIndex, endIndex }`).
                let mut rest = Vec::new();
                for (k, v) in tc_obj {
                    if !matches!(k.as_str(), "id" | "name" | "tool" | "arguments" | "args") {
                        rest.push((k.clone(), v.clone()));
                    }
                }
                StrictJsonValue::Object(rest).to_json_string()
            }
            Some(StrictJsonValue::Str(s)) => {
                let trimmed = s.trim();
                if trimmed.is_empty() {
                    "{}".to_string()
                } else {
                    trimmed.to_string()
                }
            }
            Some(v @ StrictJsonValue::Object(_)) => v.to_json_string(),
            Some(_) => {
                return Err(ConsorsOfficeError::InvalidArgument(
                    "loopSteps toolCalls arguments는 JSON 객체 또는 문자열이어야 합니다."
                        .to_string(),
                ));
            }
        };
        if arguments_json.len() > MAX_REQ_MCP_TOOL_ARGS_BYTES {
            return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                "loopSteps toolCalls 인자 크기가 허용 상한을 초과했습니다.".to_string(),
            ));
        }
        out.push(LoopToolCall {
            id,
            name,
            arguments_json,
        });
    }
    Ok(out)
}

fn parse_loop_tool_results(
    obj: &[(String, StrictJsonValue)],
    step_idx: usize,
    paired_calls: &[LoopToolCall],
) -> Result<Vec<LoopToolResult>, ConsorsOfficeError> {
    let Some(val) = StrictJsonValue::get_field(obj, "toolResults") else {
        return Ok(Vec::new());
    };
    if matches!(val, StrictJsonValue::Null) {
        return Ok(Vec::new());
    }
    let items = val.as_array().ok_or_else(|| {
        ConsorsOfficeError::InvalidArgument(
            "'loopSteps[].toolResults'는 배열이어야 합니다.".to_string(),
        )
    })?;
    if items.len() > MAX_LLM_TOOL_CALLS {
        return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
            "loopSteps toolResults 수({})가 상한({MAX_LLM_TOOL_CALLS}개)을 초과했습니다.",
            items.len()
        )));
    }
    let mut out = Vec::with_capacity(items.len());
    for (tr_idx, item) in items.iter().enumerate() {
        let tr_obj = item.as_object().ok_or_else(|| {
            ConsorsOfficeError::InvalidArgument(
                "loopSteps toolResults 항목은 객체여야 합니다.".to_string(),
            )
        })?;
        let fallback_id = paired_calls
            .get(tr_idx)
            .map(|c| c.id.clone())
            .unwrap_or_else(|| format!("call_step_{step_idx}_{tr_idx}"));
        let tool_call_id = sanitize_tool_id(
            opt_str(tr_obj, "toolCallId")?
                .or(opt_str(tr_obj, "id")?)
                .unwrap_or(""),
            fallback_id,
        );
        let name = match opt_str(tr_obj, "name")? {
            Some(n) if !n.trim().is_empty() => sanitize_tool_name(n)?,
            _ => "tool".to_string(),
        };
        let source = match opt_str(tr_obj, "source")?.map(str::trim) {
            Some("mcp") => "mcp".to_string(),
            _ => "local".to_string(),
        };
        let content_raw = match StrictJsonValue::get_field(tr_obj, "content")
            .or_else(|| StrictJsonValue::get_field(tr_obj, "output"))
        {
            None | Some(StrictJsonValue::Null) => String::new(),
            Some(StrictJsonValue::Str(s)) => s.clone(),
            Some(v) => v.to_json_string(),
        };
        if content_raw.len() > MAX_HISTORY_ITEM_BYTES {
            return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                "loopSteps toolResults 항목 크기가 상한({MAX_HISTORY_ITEM_BYTES} bytes)을 초과했습니다."
            )));
        }
        let is_error = StrictJsonValue::get_field(tr_obj, "isError")
            .and_then(StrictJsonValue::as_bool)
            .unwrap_or(false);
        out.push(LoopToolResult {
            tool_call_id,
            name,
            source,
            content: content_raw,
            is_error,
        });
    }
    Ok(out)
}

fn parse_loop_steps_field(
    entries: &[(String, StrictJsonValue)],
    field_name: &str,
) -> Result<Vec<LoopStep>, ConsorsOfficeError> {
    let Some(val) = StrictJsonValue::get_field(entries, field_name) else {
        return Ok(Vec::new());
    };
    if matches!(val, StrictJsonValue::Null) {
        return Ok(Vec::new());
    }
    let items = val.as_array().ok_or_else(|| {
        ConsorsOfficeError::InvalidArgument(format!("'{field_name}' 필드는 배열이어야 합니다."))
    })?;
    if items.len() > MAX_HISTORY_ITEMS {
        return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
            "{field_name} 항목 수({})가 상한({MAX_HISTORY_ITEMS}개)을 초과했습니다.",
            items.len()
        )));
    }
    let mut out: Vec<LoopStep> = Vec::with_capacity(items.len());
    for (step_idx, item) in items.iter().enumerate() {
        let obj = item.as_object().ok_or_else(|| {
            ConsorsOfficeError::InvalidArgument(format!("{field_name} 항목은 객체여야 합니다."))
        })?;
        let tool_calls = parse_loop_tool_calls(obj, step_idx)?;
        let paired_calls: &[LoopToolCall] = if !tool_calls.is_empty() {
            &tool_calls
        } else {
            out.last()
                .filter(|prev| prev.role == "assistant" && !prev.tool_calls.is_empty())
                .map(|prev| prev.tool_calls.as_slice())
                .unwrap_or(&[])
        };
        let tool_results = parse_loop_tool_results(obj, step_idx, paired_calls)?;
        let assistant_text = opt_str(obj, "assistantText")?.map(|s| s.trim().to_string());
        let tool_output = opt_str(obj, "toolOutput")?.map(|s| s.trim().to_string());
        if let Some(ref s) = assistant_text {
            if s.len() > MAX_HISTORY_ITEM_BYTES {
                return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                    "{field_name} assistantText 크기가 상한({MAX_HISTORY_ITEM_BYTES} bytes)을 초과했습니다."
                )));
            }
        }
        if let Some(ref s) = tool_output {
            if s.len() > MAX_HISTORY_ITEM_BYTES {
                return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                    "{field_name} toolOutput 크기가 상한({MAX_HISTORY_ITEM_BYTES} bytes)을 초과했습니다."
                )));
            }
        }

        // Combined paired step shape: `{ assistantText?, toolCalls?, toolResults?, toolOutput? }`
        let is_paired_shape = assistant_text.is_some()
            || tool_output.is_some()
            || (!tool_calls.is_empty() && !tool_results.is_empty());
        if is_paired_shape {
            let a_text = assistant_text.unwrap_or_default();
            if !a_text.is_empty() || !tool_calls.is_empty() {
                out.push(LoopStep {
                    role: "assistant".to_string(),
                    text: a_text,
                    tool_calls,
                    tool_results: Vec::new(),
                });
            }
            if !tool_results.is_empty() {
                out.push(LoopStep {
                    role: "tool".to_string(),
                    text: String::new(),
                    tool_calls: Vec::new(),
                    tool_results,
                });
            } else if let Some(t_out) = tool_output.filter(|s| !s.is_empty()) {
                out.push(LoopStep::plain("user", t_out));
            }
            continue;
        }

        let role = match opt_str(obj, "role")?.unwrap_or("user") {
            "assistant" => "assistant".to_string(),
            "tool" => "tool".to_string(),
            _ => "user".to_string(),
        };
        let text_raw = match opt_str(obj, "text")? {
            Some(s) => s,
            None => opt_str(obj, "content")?.unwrap_or(""),
        };
        let text = text_raw.trim().to_string();
        if text.len() > MAX_HISTORY_ITEM_BYTES {
            return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                "{field_name} 항목 크기가 상한({MAX_HISTORY_ITEM_BYTES} bytes)을 초과했습니다."
            )));
        }
        if !text.is_empty() || !tool_calls.is_empty() || !tool_results.is_empty() {
            out.push(LoopStep {
                role,
                text,
                tool_calls,
                tool_results,
            });
        }
    }
    if out.len() > MAX_HISTORY_ITEMS * 2 {
        return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
            "{field_name} 전개 단계 수가 상한을 초과했습니다."
        )));
    }
    Ok(out)
}

/// 선택 영역 명령은 편집 모드의 문서·한글·슬라이드 텍스트에서만 받고, 대상 위치가 있어야 한다.
fn validate_command_target(
    mode: CopilotMode,
    module: CopilotModule,
    command: CopilotCommand,
    selection: &SelectionContext,
    context: &CopilotContext,
) -> Result<(), ConsorsOfficeError> {
    let invalid = |msg: &str| Err(ConsorsOfficeError::InvalidArgument(msg.to_string()));
    if mode != CopilotMode::Edit {
        return invalid("선택 영역 명령은 편집 모드에서만 쓸 수 있습니다.");
    }
    match module {
        CopilotModule::Doc | CopilotModule::Hwp => {
            if module == CopilotModule::Hwp && command == CopilotCommand::VisualizeTable {
                return invalid("표로 시각화 명령은 문서 편집기에서만 쓸 수 있습니다.");
            }
            let (Some(start), end) = (selection.paragraph_index, selection.paragraph_end) else {
                return invalid("선택 영역 명령에는 선택한 문단 위치가 필요합니다.");
            };
            let last = end.unwrap_or(start);
            let valid = context.doc.as_ref().is_some_and(|doc| {
                last >= start
                    && last < doc.paragraphs.len()
                    && (start..=last).all(|i| doc.paragraphs[i].is_some())
            });
            if !valid {
                return invalid("선택한 문단 범위가 올바르지 않습니다.");
            }
            Ok(())
        }
        CopilotModule::Slide => {
            if command == CopilotCommand::VisualizeTable {
                return invalid("표로 시각화 명령은 문서 편집기에서만 쓸 수 있습니다.");
            }
            let known = context.slide.as_ref().map_or(0, |slide| slide.slides.len());
            match (selection.slide_index, selection.slide_field) {
                (Some(index), Some(_)) if index < known => Ok(()),
                _ => invalid("선택 영역 명령에는 선택한 슬라이드 칸이 필요합니다."),
            }
        }
        _ => invalid("선택 영역 명령은 문서와 슬라이드 텍스트에서만 쓸 수 있습니다."),
    }
}
