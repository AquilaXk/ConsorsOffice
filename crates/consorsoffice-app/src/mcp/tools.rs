//! Shared Copilot <-> MCP tool catalog, JSON Schema enforcement, and local document execution (PD-540).
//!
//! Consumes `crate::copilot::schema::shared_read_tool_registry()` as the single source of truth so
//! external MCP clients see the exact same read tools and parameter contracts as the built-in
//! Copilot, plus `inspect_document` backed by the engine readback module.

use std::fs;
use std::path::{Path, PathBuf};

use consorsoffice_formats::{
    DecodedContent, DocumentFormat, FormatDetector, PdfSerializer, RichBlock,
    UniversalFormatConverter,
};
use serde_json::{json, Map, Value};

use crate::copilot::schema::shared_read_tool_registry;
use crate::inspect_cli::{
    ensure_safe_inspect_target, read_bounded_regular_file, MAX_INSPECT_FILE_BYTES,
};
use crate::readback::{inspect_source_bytes, ReadbackQuery};

use super::schema_validate;

/// Maximum paragraphs returned by a single `read_doc_blocks` MCP call.
const MAX_DOC_BLOCKS_RETURNED: usize = 200;
/// Maximum matched cells returned by `find_sheet_cells`.
const MAX_SHEET_FIND_MATCHES: usize = 200;
/// Maximum PDF page hits returned by `search_pdf_pages`.
const MAX_PDF_MATCHES: usize = 50;
/// Maximum base records returned by `read_base_records`.
const MAX_BASE_LIMIT: usize = 50;
/// Maximum slides returned by `read_slides`.
const MAX_SLIDE_COUNT: usize = 20;
/// Maximum UTF-8 bytes returned by a single tool execution.
pub const MAX_MCP_TOOL_OUTPUT_BYTES: usize = 2 * 1024 * 1024;
/// Default byte budget for `read_range` pagination.
const DEFAULT_READ_RANGE_BYTES: usize = 64 * 1024;
/// Maximum byte budget accepted by `read_range`.
const MAX_READ_RANGE_BYTES: usize = 512 * 1024;
/// Default outline items returned by `list_outline`.
const DEFAULT_OUTLINE_ITEMS: usize = 200;
/// Maximum outline items returned by `list_outline`.
const MAX_OUTLINE_ITEMS: usize = 1_000;
/// Maximum path length accepted in MCP tool arguments.
const MAX_PATH_CHARS: u64 = 4096;

#[derive(Debug, Clone, Default)]
pub struct McpAccessPolicy {
    /// Optional default/pinned document path (`--document`).
    pub pinned_document: Option<PathBuf>,
    /// Optional directory root (`--allowed-root`). When set, all paths must resolve inside it.
    pub allowed_root: Option<PathBuf>,
    /// Explicit opt-in flag (`--allow-write`) enabling write tools after dry-run approval token.
    pub allow_write: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct McpToolAnnotations {
    pub read_only_hint: bool,
    pub destructive_hint: bool,
    pub idempotent_hint: bool,
    pub open_world_hint: bool,
}

impl McpToolAnnotations {
    pub const fn read_only() -> Self {
        Self {
            read_only_hint: true,
            destructive_hint: false,
            idempotent_hint: true,
            open_world_hint: false,
        }
    }

    pub const fn write_non_destructive() -> Self {
        Self {
            read_only_hint: false,
            destructive_hint: false,
            idempotent_hint: false,
            open_world_hint: false,
        }
    }
}

#[derive(Debug, Clone)]
pub struct McpToolEntry {
    pub name: String,
    pub description: String,
    pub input_schema: Value,
    pub module: String,
    pub annotations: McpToolAnnotations,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum McpToolError {
    UnknownTool(String),
    InvalidParams(String),
    Execution(String),
}

fn inspect_document_schema() -> Value {
    json!({
        "type": "object",
        "properties": {
            "path": { "type": "string", "minLength": 1, "maxLength": MAX_PATH_CHARS },
            "sheet": { "type": "string", "minLength": 1, "maxLength": 256 },
            "range": { "type": "string", "minLength": 1, "maxLength": 128 },
            "maxItems": { "type": "integer", "minimum": 1, "maximum": 10000 }
        },
        "additionalProperties": false
    })
}

/// Extends a shared Copilot tool parameter schema with optional `path` and fail-closed `additionalProperties: false`.
fn build_mcp_schema(copilot_parameters_json: &str) -> Value {
    let mut schema: Value = serde_json::from_str(copilot_parameters_json)
        .unwrap_or_else(|_| json!({ "type": "object" }));
    if let Some(obj) = schema.as_object_mut() {
        let props = obj
            .entry("properties")
            .or_insert_with(|| Value::Object(Map::new()));
        if let Some(prop_map) = props.as_object_mut() {
            prop_map.insert(
                "path".to_string(),
                json!({
                    "type": "string",
                    "minLength": 1,
                    "maxLength": MAX_PATH_CHARS,
                    "description": "조회할 로컬 문서 경로(--document 고정 시 생략 가능)."
                }),
            );
        }
        obj.insert("additionalProperties".to_string(), Value::Bool(false));
    }
    schema
}

fn list_outline_schema() -> Value {
    json!({
        "type": "object",
        "properties": {
            "path": { "type": "string", "minLength": 1, "maxLength": MAX_PATH_CHARS },
            "maxItems": { "type": "integer", "minimum": 1, "maximum": MAX_OUTLINE_ITEMS }
        },
        "additionalProperties": false
    })
}

fn read_range_schema() -> Value {
    json!({
        "type": "object",
        "properties": {
            "path": { "type": "string", "minLength": 1, "maxLength": MAX_PATH_CHARS },
            "start": { "type": "integer", "minimum": 0 },
            "limit": { "type": "integer", "minimum": 1, "maximum": MAX_DOC_BLOCKS_RETURNED },
            "maxBytes": { "type": "integer", "minimum": 256, "maximum": MAX_READ_RANGE_BYTES }
        },
        "additionalProperties": false
    })
}

fn run_layout_lint_schema() -> Value {
    json!({
        "type": "object",
        "properties": {
            "path": { "type": "string", "minLength": 1, "maxLength": MAX_PATH_CHARS },
            "onnara_preflight": { "type": "boolean" }
        },
        "additionalProperties": false
    })
}

fn suggest_redlines_schema() -> Value {
    json!({
        "type": "object",
        "properties": {
            "path": { "type": "string", "minLength": 1, "maxLength": MAX_PATH_CHARS },
            "output_path": { "type": "string", "minLength": 1, "maxLength": MAX_PATH_CHARS },
            "dry_run": { "type": "boolean" },
            "approval_token": { "type": "string", "minLength": 16, "maxLength": 160 },
            "operations": {
                "type": "array",
                "minItems": 1,
                "maxItems": 64,
                "items": {
                    "type": "object",
                    "properties": {
                        "paragraph_index": { "type": "integer", "minimum": 0 },
                        "target_span": { "type": "string", "minLength": 1, "maxLength": 8192 },
                        "replacement": { "type": "string", "maxLength": 24576 },
                        "rationale_comment": { "type": "string", "maxLength": 8192 },
                        "author": { "type": "string", "minLength": 1, "maxLength": 256 }
                    },
                    "required": ["paragraph_index", "target_span", "replacement"],
                    "additionalProperties": false
                }
            }
        },
        "required": ["output_path", "operations"],
        "additionalProperties": false
    })
}

fn fill_template_fields_schema() -> Value {
    json!({
        "type": "object",
        "properties": {
            "path": { "type": "string", "minLength": 1, "maxLength": MAX_PATH_CHARS },
            "output_path": { "type": "string", "minLength": 1, "maxLength": MAX_PATH_CHARS },
            "dry_run": { "type": "boolean" },
            "approval_token": { "type": "string", "minLength": 16, "maxLength": 160 },
            "fields": {
                "type": "object",
                "minProperties": 1,
                "maxProperties": 256,
                "additionalProperties": { "type": "string", "maxLength": 8192 }
            }
        },
        "required": ["output_path", "fields"],
        "additionalProperties": false
    })
}

/// Builds the full MCP tool list from the shared Copilot tool registry plus `inspect_document`
/// and the extended outline/range/lint/redline/template tools.
pub fn build_mcp_tool_catalog() -> Vec<McpToolEntry> {
    let mut tools = Vec::with_capacity(shared_read_tool_registry().len() + 6);
    tools.push(McpToolEntry {
        name: "inspect_document".to_string(),
        description: "문서·시트·슬라이드·HWP·PDF 파일의 구조와 요약 정보를 읽는다.".to_string(),
        input_schema: inspect_document_schema(),
        module: "ALL".to_string(),
        annotations: McpToolAnnotations::read_only(),
    });
    for spec in shared_read_tool_registry() {
        tools.push(McpToolEntry {
            name: spec.name.to_string(),
            description: spec.description.to_string(),
            input_schema: build_mcp_schema(spec.parameters_json),
            module: format!("{:?}", spec.module).to_ascii_uppercase(),
            annotations: McpToolAnnotations::read_only(),
        });
    }
    tools.push(McpToolEntry {
        name: "list_outline".to_string(),
        description:
            "문서(DOCX/HWPX/ODT)의 제목·표 개요 또는 프레젠테이션(PPTX/ODP) 슬라이드 개요를 읽는다."
                .to_string(),
        input_schema: list_outline_schema(),
        module: "DOC".to_string(),
        annotations: McpToolAnnotations::read_only(),
    });
    tools.push(McpToolEntry {
        name: "read_range".to_string(),
        description: "문단 또는 슬라이드를 페이지네이션(start, limit, next_start, has_more)으로 바이트 상한 안에서 읽는다.".to_string(),
        input_schema: read_range_schema(),
        module: "DOC".to_string(),
        annotations: McpToolAnnotations::read_only(),
    });
    tools.push(McpToolEntry {
        name: "run_layout_lint".to_string(),
        description: "문서 또는 프레젠테이션의 레이아웃 린트(넘침·겹침·빈 자리표시자 등)를 실행해 구조화 진단을 반환한다.".to_string(),
        input_schema: run_layout_lint_schema(),
        module: "ALL".to_string(),
        annotations: McpToolAnnotations::read_only(),
    });
    tools.push(McpToolEntry {
        name: "suggest_redlines".to_string(),
        description: "문서에 결정적 변경 추적(DOCX w:del/w:ins, HWPX hp:trackChange)과 검토 메모를 제안·적용한다(기본 dry_run, 쓰기는 --allow-write·승인 토큰·별도 output_path 필요).".to_string(),
        input_schema: suggest_redlines_schema(),
        module: "DOC".to_string(),
        annotations: McpToolAnnotations::write_non_destructive(),
    });
    tools.push(McpToolEntry {
        name: "fill_template_fields".to_string(),
        description: "문서의 {{key}} 자리표시자와 HWPX CLICK_HERE 누름틀 필드를 서식을 유지한 채 채운다(기본 dry_run, 쓰기는 --allow-write·승인 토큰·별도 output_path 필요).".to_string(),
        input_schema: fill_template_fields_schema(),
        module: "DOC".to_string(),
        annotations: McpToolAnnotations::write_non_destructive(),
    });
    tools
}

/// Serializes the MCP server metadata and shared tool catalog for the UI (`copilot_mcp_info`).
pub fn mcp_registry_info_json() -> String {
    let tools: Vec<Value> = build_mcp_tool_catalog()
        .into_iter()
        .map(|t| {
            json!({
                "name": t.name,
                "description": t.description,
                "module": t.module,
                "inputSchema": t.input_schema,
            })
        })
        .collect();
    json!({
        "status": "ok",
        "serverName": "consorsoffice",
        "protocolVersion": super::MCP_PROTOCOL_VERSION,
        "command": "consorsoffice-app",
        "args": ["--mcp"],
        "toolCount": tools.len(),
        "tools": tools,
    })
    .to_string()
}

fn parse_non_neg_usize_value(val: &Value, field: &str) -> Result<usize, McpToolError> {
    let raw_u64 = if let Some(u) = val.as_u64() {
        Some(u)
    } else if let Some(i) = val.as_i64() {
        u64::try_from(i).ok()
    } else if let Some(f) = val.as_f64() {
        if f.is_finite()
            && f >= 0.0
            && f.fract() == 0.0
            && f <= schema_validate::MAX_SAFE_JSON_INT_F64
        {
            Some(f as u64)
        } else {
            None
        }
    } else {
        None
    };
    let Some(u) = raw_u64 else {
        return Err(McpToolError::InvalidParams(format!(
            "'{field}' 필드는 0 이상의 정확한 정수여야 합니다."
        )));
    };
    usize::try_from(u).map_err(|_| {
        McpToolError::InvalidParams(format!("'{field}' 정수 값이 지원 범위를 초과했습니다."))
    })
}

pub(super) fn parse_required_non_neg_usize(
    args: &Map<String, Value>,
    field: &str,
) -> Result<usize, McpToolError> {
    let Some(val) = args.get(field) else {
        return Err(McpToolError::InvalidParams(format!(
            "필수 정수 필드 '{field}'가 누락되었습니다."
        )));
    };
    parse_non_neg_usize_value(val, field)
}

fn parse_optional_non_neg_usize(
    args: &Map<String, Value>,
    field: &str,
) -> Result<Option<usize>, McpToolError> {
    match args.get(field) {
        Some(val) => parse_non_neg_usize_value(val, field).map(Some),
        None => Ok(None),
    }
}

pub(super) fn resolve_target_path(
    args: &Map<String, Value>,
    policy: &McpAccessPolicy,
) -> Result<PathBuf, McpToolError> {
    let requested = match args.get("path") {
        Some(val) => {
            let raw = val.as_str().ok_or_else(|| {
                McpToolError::InvalidParams("'path' 인수는 문자열이어야 합니다.".to_string())
            })?;
            let trimmed = raw.trim();
            if trimmed.is_empty() {
                return Err(McpToolError::InvalidParams(
                    "'path' 인수는 공백일 수 없습니다.".to_string(),
                ));
            }
            if trimmed.contains('\0') {
                return Err(McpToolError::InvalidParams(
                    "파일 경로에 NUL 문자를 포함할 수 없습니다.".to_string(),
                ));
            }
            Some(trimmed)
        }
        None => None,
    };

    let candidate = match (requested, &policy.pinned_document) {
        (Some(raw), Some(pinned)) => {
            #[expect(
                clippy::disallowed_methods,
                reason = "internal access boundary comparison between requested path and --document pin"
            )]
            let req_canon = fs::canonicalize(raw).map_err(|err| {
                McpToolError::Execution(format!("파일 경로를 확인할 수 없습니다: {err}"))
            })?;
            #[expect(
                clippy::disallowed_methods,
                reason = "internal access boundary comparison between requested path and --document pin"
            )]
            let pin_canon = fs::canonicalize(pinned).map_err(|err| {
                McpToolError::Execution(format!("고정 문서 경로를 확인할 수 없습니다: {err}"))
            })?;
            if req_canon != pin_canon {
                return Err(McpToolError::Execution(
                    "고정된 문서(--document) 외의 경로에는 접근할 수 없습니다.".to_string(),
                ));
            }
            pinned.clone()
        }
        (Some(raw), None) => PathBuf::from(raw),
        (None, Some(pinned)) => pinned.clone(),
        (None, None) => {
            return Err(McpToolError::InvalidParams(
                "'path' 인수가 필요합니다(--document 미지정 상태).".to_string(),
            ));
        }
    };

    #[expect(
        clippy::disallowed_methods,
        reason = "internal symlink and allowed-root boundary enforcement before file read"
    )]
    let canonical = fs::canonicalize(&candidate)
        .map_err(|err| McpToolError::Execution(format!("파일 경로를 해석할 수 없습니다: {err}")))?;
    ensure_safe_inspect_target(&canonical).map_err(McpToolError::Execution)?;

    if let Some(root) = &policy.allowed_root {
        #[expect(
            clippy::disallowed_methods,
            reason = "internal allowed-root canonical containment check"
        )]
        let canon_root = fs::canonicalize(root).map_err(|err| {
            McpToolError::Execution(format!("허용 루트 디렉터리를 확인할 수 없습니다: {err}"))
        })?;
        if !canonical.starts_with(&canon_root) {
            return Err(McpToolError::Execution(
                "허용된 루트 디렉터리(--allowed-root) 밖의 파일에는 접근할 수 없습니다."
                    .to_string(),
            ));
        }
    }

    Ok(canonical)
}

pub(super) fn read_target_bytes(path: &Path) -> Result<(Vec<u8>, Option<String>), McpToolError> {
    let bytes =
        read_bounded_regular_file(path, MAX_INSPECT_FILE_BYTES).map_err(McpToolError::Execution)?;
    let name = path
        .file_name()
        .and_then(|n| n.to_str())
        .map(ToString::to_string);
    Ok((bytes, name))
}

pub(super) fn clamp_output(text: String) -> Result<String, McpToolError> {
    if text.len() > MAX_MCP_TOOL_OUTPUT_BYTES {
        return Err(McpToolError::Execution(format!(
            "도구 응답 크기({} 바이트)가 상한({} MiB)을 넘었습니다.",
            text.len(),
            MAX_MCP_TOOL_OUTPUT_BYTES / (1024 * 1024)
        )));
    }
    Ok(text)
}

fn block_plain_text(block: &RichBlock) -> String {
    match block {
        RichBlock::Paragraph(p) => p.plain_text(),
        RichBlock::Table(t) => t
            .rows
            .iter()
            .map(|row| row.join(" | "))
            .collect::<Vec<_>>()
            .join("\n"),
        RichBlock::Image(img) => {
            if img.alt().trim().is_empty() {
                "[그림]".to_string()
            } else {
                format!("[그림: {}]", img.alt().trim())
            }
        }
        RichBlock::ExternalImage(ext) => ext.fallback_text(),
        RichBlock::Chart(chart) => {
            if chart.title.trim().is_empty() {
                "[차트]".to_string()
            } else {
                format!("[차트: {}]", chart.title.trim())
            }
        }
    }
}

fn exec_inspect_document(
    args: &Map<String, Value>,
    policy: &McpAccessPolicy,
) -> Result<String, McpToolError> {
    let path = resolve_target_path(args, policy)?;
    let (bytes, file_name) = read_target_bytes(&path)?;
    let sheet = args.get("sheet").and_then(Value::as_str);
    let range = args.get("range").and_then(Value::as_str);
    let max_items = parse_optional_non_neg_usize(args, "maxItems")?;
    let query = ReadbackQuery::from_cli(sheet, range, max_items)
        .map_err(|err| McpToolError::InvalidParams(err.to_string()))?;
    let json = inspect_source_bytes(&bytes, file_name.as_deref(), None, &query)
        .map_err(|err| McpToolError::Execution(err.to_string()))?;
    clamp_output(json)
}

fn exec_read_doc_blocks(
    args: &Map<String, Value>,
    policy: &McpAccessPolicy,
) -> Result<String, McpToolError> {
    let start = parse_required_non_neg_usize(args, "startIndex")?;
    let end = parse_required_non_neg_usize(args, "endIndex")?;
    if end < start {
        return Err(McpToolError::InvalidParams(
            "endIndex는 startIndex 이상이어야 합니다.".to_string(),
        ));
    }
    let path = resolve_target_path(args, policy)?;
    let (bytes, file_name) = read_target_bytes(&path)?;
    let (decoded, _, _) = UniversalFormatConverter::decode_rich_full(&bytes, file_name.as_deref())
        .map_err(|err| McpToolError::Execution(err.to_string()))?;
    let DecodedContent::Document(doc) = decoded.content else {
        return Err(McpToolError::Execution(
            "문서 형식이 아닙니다(DOCX/HWP/HWPX/ODT/RTF/MD/TXT 필요).".to_string(),
        ));
    };
    let total = doc.blocks.len();
    let capped_end = end.min(start.saturating_add(MAX_DOC_BLOCKS_RETURNED - 1));
    let mut items = Vec::new();
    for idx in start..=capped_end {
        let Some(block) = doc.blocks.get(idx) else {
            break;
        };
        items.push(json!({
            "index": idx,
            "text": block_plain_text(block),
        }));
    }
    let reported_end = if items.is_empty() {
        Value::Null
    } else {
        json!(start + items.len() - 1)
    };
    clamp_output(
        json!({
            "totalBlocks": total,
            "startIndex": start,
            "endIndex": reported_end,
            "blocks": items,
        })
        .to_string(),
    )
}

fn exec_read_sheet_range(
    args: &Map<String, Value>,
    policy: &McpAccessPolicy,
) -> Result<String, McpToolError> {
    let path = resolve_target_path(args, policy)?;
    let (bytes, file_name) = read_target_bytes(&path)?;
    let fmt = FormatDetector::detect(&bytes, file_name.as_deref())
        .map_err(|err| McpToolError::Execution(err.to_string()))?;
    if fmt.editor_module() != "SHEET" {
        return Err(McpToolError::Execution(
            "스프레드시트 형식이 아닙니다(XLSX/XLS/ODS/CSV/TSV 필요).".to_string(),
        ));
    }
    let sheet = args.get("sheet").and_then(Value::as_str);
    let range = args.get("range").and_then(Value::as_str);
    let query = ReadbackQuery::from_cli(sheet, range, Some(1000))
        .map_err(|err| McpToolError::InvalidParams(err.to_string()))?;
    let json = inspect_source_bytes(&bytes, file_name.as_deref(), None, &query)
        .map_err(|err| McpToolError::Execution(err.to_string()))?;
    clamp_output(json)
}

fn exec_find_sheet_cells(
    args: &Map<String, Value>,
    policy: &McpAccessPolicy,
) -> Result<String, McpToolError> {
    let needle = args["query"].as_str().unwrap_or("").trim().to_lowercase();
    if needle.is_empty() {
        return Err(McpToolError::InvalidParams(
            "검색어(query)는 비어 있을 수 없습니다.".to_string(),
        ));
    }
    let sheet_filter = args.get("sheet").and_then(Value::as_str);
    let path = resolve_target_path(args, policy)?;
    let (bytes, file_name) = read_target_bytes(&path)?;
    let (decoded, _, _) = UniversalFormatConverter::decode_rich_full(&bytes, file_name.as_deref())
        .map_err(|err| McpToolError::Execution(err.to_string()))?;
    let DecodedContent::Workbook(sheets) = decoded.content else {
        return Err(McpToolError::Execution(
            "스프레드시트 형식이 아닙니다(XLSX/XLS/ODS/CSV/TSV 필요).".to_string(),
        ));
    };
    let mut matches = Vec::new();
    for (sheet_name, cells) in &sheets {
        if let Some(wanted) = sheet_filter {
            if !sheet_name.eq_ignore_ascii_case(wanted) {
                continue;
            }
        }
        for (r_idx, c_idx, val) in cells {
            if val.to_lowercase().contains(&needle) {
                let col_name = col_index_to_a1(*c_idx as usize);
                matches.push(json!({
                    "sheet": sheet_name,
                    "coord": format!("{col_name}{}", r_idx + 1),
                    "value": val,
                }));
                if matches.len() >= MAX_SHEET_FIND_MATCHES {
                    break;
                }
            }
        }
        if matches.len() >= MAX_SHEET_FIND_MATCHES {
            break;
        }
    }
    clamp_output(
        json!({
            "query": args["query"],
            "matchCount": matches.len(),
            "matches": matches,
        })
        .to_string(),
    )
}

fn col_index_to_a1(mut col: usize) -> String {
    let mut chars = Vec::new();
    loop {
        let rem = col % 26;
        chars.push((b'A' + rem as u8) as char);
        if col < 26 {
            break;
        }
        col = col / 26 - 1;
    }
    chars.into_iter().rev().collect()
}

fn exec_search_pdf_pages(
    args: &Map<String, Value>,
    policy: &McpAccessPolicy,
) -> Result<String, McpToolError> {
    let needle = args["query"].as_str().unwrap_or("").trim().to_lowercase();
    if needle.is_empty() {
        return Err(McpToolError::InvalidParams(
            "검색어(query)는 비어 있을 수 없습니다.".to_string(),
        ));
    }
    let path = resolve_target_path(args, policy)?;
    let (bytes, file_name) = read_target_bytes(&path)?;
    let fmt = FormatDetector::detect(&bytes, file_name.as_deref())
        .map_err(|err| McpToolError::Execution(err.to_string()))?;
    if fmt != DocumentFormat::Pdf {
        return Err(McpToolError::Execution("PDF 파일이 아닙니다.".to_string()));
    }
    let report = PdfSerializer::inspect_readback(&bytes)
        .map_err(|err| McpToolError::Execution(err.to_string()))?;
    let mut hits = Vec::new();
    for (idx, page) in report.pages.iter().enumerate() {
        if page.body_text.to_lowercase().contains(&needle) {
            let excerpt: String = page.body_text.chars().take(240).collect();
            hits.push(json!({
                "page": idx + 1,
                "excerpt": excerpt,
            }));
            if hits.len() >= MAX_PDF_MATCHES {
                break;
            }
        }
    }
    clamp_output(
        json!({
            "pageCount": report.pages.len(),
            "matchCount": hits.len(),
            "matches": hits,
        })
        .to_string(),
    )
}

fn exec_read_slides(
    args: &Map<String, Value>,
    policy: &McpAccessPolicy,
) -> Result<String, McpToolError> {
    let start = parse_required_non_neg_usize(args, "start")?;
    let count = parse_required_non_neg_usize(args, "count")?.min(MAX_SLIDE_COUNT);
    let path = resolve_target_path(args, policy)?;
    let (bytes, file_name) = read_target_bytes(&path)?;
    let (decoded, _, deck_opt) =
        UniversalFormatConverter::decode_rich_full(&bytes, file_name.as_deref())
            .map_err(|err| McpToolError::Execution(err.to_string()))?;
    let DecodedContent::Slides(slides) = decoded.content else {
        return Err(McpToolError::Execution(
            "프레젠테이션 형식이 아닙니다(PPTX/ODP/PPT 필요).".to_string(),
        ));
    };
    let total = slides.len();
    let end = start.saturating_add(count).min(total);
    let mut items = Vec::new();
    for (idx, (title, bullets, fallback_notes)) in slides.iter().enumerate().take(end).skip(start) {
        let notes = deck_opt
            .as_ref()
            .and_then(|d| d.slides.get(idx))
            .map(|rs| rs.notes.as_str())
            .unwrap_or(fallback_notes.as_str());
        items.push(json!({
            "index": idx,
            "title": title,
            "bullets": bullets,
            "notes": notes,
        }));
    }
    clamp_output(
        json!({
            "totalSlides": total,
            "start": start,
            "slides": items,
        })
        .to_string(),
    )
}

fn exec_read_base_records(
    args: &Map<String, Value>,
    policy: &McpAccessPolicy,
) -> Result<String, McpToolError> {
    let offset = parse_required_non_neg_usize(args, "offset")?;
    let limit = parse_required_non_neg_usize(args, "limit")?.min(MAX_BASE_LIMIT);
    let query_lower = args
        .get("query")
        .and_then(Value::as_str)
        .map(|s| s.trim().to_lowercase())
        .filter(|s| !s.is_empty());
    let path = resolve_target_path(args, policy)?;
    let (bytes, _) = read_target_bytes(&path)?;
    let parsed: Value = serde_json::from_slice(&bytes)
        .map_err(|err| McpToolError::Execution(format!("베이스 JSON 파싱 오류: {err}")))?;
    let records = parsed
        .get("records")
        .and_then(Value::as_array)
        .ok_or_else(|| {
            McpToolError::Execution("베이스 문서에 records 배열이 없습니다.".to_string())
        })?;
    let filtered: Vec<&Value> = records
        .iter()
        .filter(|rec| match &query_lower {
            None => true,
            Some(q) => rec.to_string().to_lowercase().contains(q),
        })
        .collect();
    let total = filtered.len();
    let slice: Vec<&Value> = filtered.into_iter().skip(offset).take(limit).collect();
    clamp_output(
        json!({
            "totalRecords": total,
            "offset": offset,
            "records": slice,
        })
        .to_string(),
    )
}

fn exec_list_outline(
    args: &Map<String, Value>,
    policy: &McpAccessPolicy,
) -> Result<String, McpToolError> {
    let max_items = parse_optional_non_neg_usize(args, "maxItems")?
        .unwrap_or(DEFAULT_OUTLINE_ITEMS)
        .clamp(1, MAX_OUTLINE_ITEMS);
    let path = resolve_target_path(args, policy)?;
    let (bytes, file_name) = read_target_bytes(&path)?;
    let (decoded, _, deck_opt) =
        UniversalFormatConverter::decode_rich_full(&bytes, file_name.as_deref())
            .map_err(|err| McpToolError::Execution(err.to_string()))?;
    let format_name = format!("{:?}", decoded.format).to_ascii_lowercase();
    match decoded.content {
        DecodedContent::Document(doc) => {
            let mut items = Vec::new();
            let mut truncated = false;
            for (idx, block) in doc.blocks.iter().enumerate() {
                let entry = match block {
                    RichBlock::Paragraph(p) if p.heading_level > 0 => {
                        let text: String = p.plain_text().chars().take(160).collect();
                        Some(json!({
                            "kind": "heading",
                            "level": p.heading_level,
                            "blockIndex": idx,
                            "text": text,
                        }))
                    }
                    RichBlock::Paragraph(p) if p.section_break.is_some() => {
                        let text: String = p.plain_text().chars().take(120).collect();
                        Some(json!({
                            "kind": "section",
                            "blockIndex": idx,
                            "text": text,
                        }))
                    }
                    RichBlock::Table(t) => {
                        let rows = t.rows.len();
                        let cols = t.rows.first().map_or(0, Vec::len);
                        let preview: String = t
                            .rows
                            .first()
                            .map(|r| r.join(" | "))
                            .unwrap_or_default()
                            .chars()
                            .take(120)
                            .collect();
                        Some(json!({
                            "kind": "table",
                            "blockIndex": idx,
                            "rows": rows,
                            "cols": cols,
                            "preview": preview,
                        }))
                    }
                    _ => None,
                };
                if let Some(item) = entry {
                    if items.len() >= max_items {
                        truncated = true;
                        break;
                    }
                    items.push(item);
                }
            }
            clamp_output(
                json!({
                    "format": format_name,
                    "title": doc.title,
                    "totalBlocks": doc.blocks.len(),
                    "truncated": truncated,
                    "items": items,
                })
                .to_string(),
            )
        }
        DecodedContent::Slides(slides) => {
            let total = slides.len();
            let truncated = total > max_items;
            let mut items = Vec::new();
            for (idx, (title, bullets, _)) in slides.iter().enumerate().take(max_items) {
                let element_count = deck_opt
                    .as_ref()
                    .and_then(|d| d.slides.get(idx))
                    .map_or(0, |s| s.elements.len());
                items.push(json!({
                    "kind": "slide",
                    "slideIndex": idx,
                    "title": title,
                    "bulletCount": bullets.len(),
                    "elementCount": element_count,
                }));
            }
            clamp_output(
                json!({
                    "format": format_name,
                    "totalSlides": total,
                    "truncated": truncated,
                    "items": items,
                })
                .to_string(),
            )
        }
        _ => Err(McpToolError::Execution(
            "list_outline은 문서(DOCX/HWPX/ODT 등) 또는 프레젠테이션(PPTX/ODP)에서만 실행할 수 있습니다."
                .to_string(),
        )),
    }
}

fn exec_read_range(
    args: &Map<String, Value>,
    policy: &McpAccessPolicy,
) -> Result<String, McpToolError> {
    let start = parse_optional_non_neg_usize(args, "start")?.unwrap_or(0);
    let limit = parse_optional_non_neg_usize(args, "limit")?
        .unwrap_or(50)
        .clamp(1, MAX_DOC_BLOCKS_RETURNED);
    let max_bytes = parse_optional_non_neg_usize(args, "maxBytes")?
        .unwrap_or(DEFAULT_READ_RANGE_BYTES)
        .clamp(256, MAX_READ_RANGE_BYTES);
    let path = resolve_target_path(args, policy)?;
    let (bytes, file_name) = read_target_bytes(&path)?;
    let (decoded, _, deck_opt) =
        UniversalFormatConverter::decode_rich_full(&bytes, file_name.as_deref())
            .map_err(|err| McpToolError::Execution(err.to_string()))?;
    let format_name = format!("{:?}", decoded.format).to_ascii_lowercase();

    match decoded.content {
        DecodedContent::Document(doc) => {
            let total = doc.blocks.len();
            let mut items = Vec::new();
            let mut used_bytes = 0usize;
            for (offset, block) in doc.blocks.iter().enumerate().skip(start).take(limit) {
                let text = block_plain_text(block);
                let next_bytes = used_bytes.saturating_add(text.len());
                if !items.is_empty() && next_bytes > max_bytes {
                    break;
                }
                used_bytes = next_bytes;
                let (kind, heading_level) = match block {
                    RichBlock::Paragraph(p) if p.heading_level > 0 => {
                        ("heading", Some(p.heading_level))
                    }
                    RichBlock::Paragraph(_) => ("paragraph", None),
                    RichBlock::Table(_) => ("table", None),
                    RichBlock::Image(_) | RichBlock::ExternalImage(_) => ("image", None),
                    RichBlock::Chart(_) => ("chart", None),
                };
                items.push(json!({
                    "index": offset,
                    "kind": kind,
                    "headingLevel": heading_level,
                    "text": text,
                }));
            }
            let returned = items.len();
            let end_exclusive = start.saturating_add(returned);
            let has_more = end_exclusive < total;
            let next_start = if has_more {
                json!(end_exclusive)
            } else {
                Value::Null
            };
            clamp_output(
                json!({
                    "format": format_name,
                    "total": total,
                    "start": start,
                    "limit": limit,
                    "returned": returned,
                    "next_start": next_start,
                    "has_more": has_more,
                    "byte_length": used_bytes,
                    "items": items,
                })
                .to_string(),
            )
        }
        DecodedContent::Slides(slides) => {
            let total = slides.len();
            let mut items = Vec::new();
            let mut used_bytes = 0usize;
            for (offset, (title, bullets, fallback_notes)) in
                slides.iter().enumerate().skip(start).take(limit)
            {
                let notes = deck_opt
                    .as_ref()
                    .and_then(|d| d.slides.get(offset))
                    .map(|rs| rs.notes.as_str())
                    .unwrap_or(fallback_notes.as_str());
                let item_bytes = title.len()
                    + notes.len()
                    + bullets.iter().map(String::len).sum::<usize>();
                let next_bytes = used_bytes.saturating_add(item_bytes);
                if !items.is_empty() && next_bytes > max_bytes {
                    break;
                }
                used_bytes = next_bytes;
                items.push(json!({
                    "index": offset,
                    "title": title,
                    "bullets": bullets,
                    "notes": notes,
                }));
            }
            let returned = items.len();
            let end_exclusive = start.saturating_add(returned);
            let has_more = end_exclusive < total;
            let next_start = if has_more {
                json!(end_exclusive)
            } else {
                Value::Null
            };
            clamp_output(
                json!({
                    "format": format_name,
                    "total": total,
                    "start": start,
                    "limit": limit,
                    "returned": returned,
                    "next_start": next_start,
                    "has_more": has_more,
                    "byte_length": used_bytes,
                    "items": items,
                })
                .to_string(),
            )
        }
        _ => Err(McpToolError::Execution(
            "read_range는 문서(DOCX/HWPX/ODT 등) 또는 프레젠테이션(PPTX/ODP)에서만 실행할 수 있습니다."
                .to_string(),
        )),
    }
}

fn exec_run_layout_lint(
    args: &Map<String, Value>,
    policy: &McpAccessPolicy,
) -> Result<String, McpToolError> {
    let path = resolve_target_path(args, policy)?;
    let (bytes, file_name) = read_target_bytes(&path)?;
    let run_onnara = args
        .get("onnara_preflight")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let (decoded, _, deck_opt) =
        UniversalFormatConverter::decode_rich_full(&bytes, file_name.as_deref())
            .map_err(|err| McpToolError::Execution(err.to_string()))?;
    let format_name = format!("{:?}", decoded.format).to_ascii_lowercase();
    let (report, onnara_opt) = match decoded.content {
        DecodedContent::Document(doc) => {
            let layout_report = consorsoffice_formats::lint_document(&doc);
            let onnara = if run_onnara {
                let embedded_fonts =
                    consorsoffice_formats::extract_embedded_font_names_from_archive(&bytes);
                let cfg = consorsoffice_formats::OnnaraPreflightConfig {
                    embedded_fonts,
                    ..consorsoffice_formats::OnnaraPreflightConfig::default()
                };
                Some(consorsoffice_formats::preflight_onnara_document(
                    &doc,
                    bytes.len(),
                    &cfg,
                ))
            } else {
                None
            };
            (layout_report, onnara)
        }
        DecodedContent::Slides(slides) => {
            let layout_report = match deck_opt.as_ref() {
                Some(deck) => consorsoffice_formats::lint_slide_deck(deck),
                None => consorsoffice_formats::lint_legacy_slides(&slides),
            };
            (layout_report, None)
        }
        _ => {
            return Err(McpToolError::Execution(
                "run_layout_lint는 문서(DOCX/HWPX/ODT 등) 또는 프레젠테이션(PPTX/ODP)에서만 실행할 수 있습니다."
                    .to_string(),
            ));
        }
    };
    let mut wrapped = String::with_capacity(256);
    wrapped.push('{');
    crate::layout_lint_json::write_layout_lint_property(&mut wrapped, &report);
    wrapped.push('}');
    let mut obj: Value = serde_json::from_str(&wrapped)
        .map_err(|err| McpToolError::Execution(format!("레이아웃 린트 직렬화 오류: {err}")))?;
    let mut lint_obj = obj
        .get_mut("layoutLint")
        .and_then(Value::as_object_mut)
        .cloned()
        .unwrap_or_default();
    lint_obj.insert("format".to_string(), Value::String(format_name));
    if let Some(onnara) = onnara_opt {
        let onnara_issues: Vec<Value> = onnara
            .issues
            .iter()
            .map(|issue| {
                json!({
                    "kind": issue.kind.as_str(),
                    "blockIndex": issue.block_index,
                    "targetId": issue.target_id,
                    "message": issue.message,
                })
            })
            .collect();
        lint_obj.insert(
            "onnaraPreflight".to_string(),
            json!({
                "ok": onnara.ok,
                "documentBytes": onnara.document_bytes,
                "maxAttachmentBytes": onnara.max_attachment_bytes,
                "attachmentBudgetExceeded": onnara.attachment_budget_exceeded,
                "nonEmbeddedFonts": onnara.non_embedded_fonts,
                "missingRepeatHeaderTables": onnara.missing_repeat_header_tables,
                "truncated": onnara.truncated,
                "issues": onnara_issues,
            }),
        );
    }
    clamp_output(Value::Object(lint_obj).to_string())
}

/// Validates tool arguments against the tool's JSON Schema and executes the tool.
pub fn call_mcp_tool(
    catalog: &[McpToolEntry],
    name: &str,
    arguments: &Value,
    policy: &McpAccessPolicy,
) -> Result<String, McpToolError> {
    let tool = catalog
        .iter()
        .find(|entry| entry.name == name)
        .ok_or_else(|| McpToolError::UnknownTool(format!("알 수 없는 MCP 도구입니다: {name}")))?;

    if let Err(errors) = schema_validate::validate(&tool.input_schema, arguments) {
        let details = errors
            .iter()
            .map(ToString::to_string)
            .collect::<Vec<_>>()
            .join("; ");
        return Err(McpToolError::InvalidParams(format!(
            "도구 '{name}' 입력 스키마 검증 실패: {details}"
        )));
    }

    let args_obj = arguments.as_object().ok_or_else(|| {
        McpToolError::InvalidParams("도구 입력(arguments)은 JSON 객체여야 합니다.".to_string())
    })?;

    match name {
        "inspect_document" => exec_inspect_document(args_obj, policy),
        "read_doc_blocks" => exec_read_doc_blocks(args_obj, policy),
        "read_sheet_range" => exec_read_sheet_range(args_obj, policy),
        "find_sheet_cells" => exec_find_sheet_cells(args_obj, policy),
        "search_pdf_pages" => exec_search_pdf_pages(args_obj, policy),
        "read_slides" => exec_read_slides(args_obj, policy),
        "read_base_records" => exec_read_base_records(args_obj, policy),
        "list_outline" => exec_list_outline(args_obj, policy),
        "read_range" => exec_read_range(args_obj, policy),
        "run_layout_lint" => exec_run_layout_lint(args_obj, policy),
        "suggest_redlines" => super::write_tools::exec_suggest_redlines(args_obj, policy),
        "fill_template_fields" => super::write_tools::exec_fill_template_fields(args_obj, policy),
        other => Err(McpToolError::UnknownTool(format!(
            "알 수 없는 MCP 도구입니다: {other}"
        ))),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn catalog_mirrors_shared_copilot_registry_with_strict_path_schema() {
        let catalog = build_mcp_tool_catalog();
        let shared = shared_read_tool_registry();
        assert_eq!(catalog.len(), shared.len() + 6);
        assert_eq!(catalog[0].name, "inspect_document");
        assert_eq!(catalog[0].module, "ALL");
        assert!(catalog[0].annotations.read_only_hint);
        for (entry, spec) in catalog[1..1 + shared.len()].iter().zip(shared) {
            assert_eq!(entry.name, spec.name);
            assert_eq!(entry.description, spec.description);
            assert_eq!(
                entry.module,
                format!("{:?}", spec.module).to_ascii_uppercase()
            );
            assert!(entry.annotations.read_only_hint);
            let expected: Value = serde_json::from_str(spec.parameters_json).unwrap();
            let mut expected_props = expected
                .get("properties")
                .cloned()
                .unwrap_or_else(|| json!({}));
            expected_props.as_object_mut().unwrap().insert(
                "path".to_string(),
                entry.input_schema["properties"]["path"].clone(),
            );
            assert_eq!(entry.input_schema["properties"], expected_props);
            assert_eq!(entry.input_schema["additionalProperties"], json!(false));
            for key in ["type", "required"] {
                if let Some(value) = expected.get(key) {
                    assert_eq!(&entry.input_schema[key], value);
                }
            }
        }
        let extra = &catalog[1 + shared.len()..];
        let extra_names: Vec<&str> = extra.iter().map(|e| e.name.as_str()).collect();
        assert_eq!(
            extra_names,
            vec![
                "list_outline",
                "read_range",
                "run_layout_lint",
                "suggest_redlines",
                "fill_template_fields",
            ]
        );
        assert!(extra[0].annotations.read_only_hint);
        assert!(extra[1].annotations.read_only_hint);
        assert!(extra[2].annotations.read_only_hint);
        assert!(!extra[3].annotations.read_only_hint);
        assert!(!extra[4].annotations.read_only_hint);
    }

    #[test]
    fn registry_info_json_exposes_exact_catalog_for_one_click_config() {
        let info: Value = serde_json::from_str(&mcp_registry_info_json()).unwrap();
        let catalog = build_mcp_tool_catalog();
        assert_eq!(info["status"], "ok");
        assert_eq!(info["serverName"], "consorsoffice");
        assert_eq!(info["protocolVersion"], crate::mcp::MCP_PROTOCOL_VERSION);
        assert_eq!(info["command"], "consorsoffice-app");
        assert_eq!(info["args"], json!(["--mcp"]));
        assert_eq!(info["toolCount"], json!(catalog.len()));
        let tools = info["tools"].as_array().unwrap();
        assert_eq!(tools.len(), catalog.len());
        for (tool, entry) in tools.iter().zip(&catalog) {
            assert_eq!(tool["name"], entry.name);
            assert_eq!(tool["description"], entry.description);
            assert_eq!(tool["module"], entry.module);
            assert_eq!(tool["inputSchema"], entry.input_schema);
        }
    }
}
