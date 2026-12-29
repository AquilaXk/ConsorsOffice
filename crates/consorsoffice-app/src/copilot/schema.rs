//! 참조 구현: microsoft/FreeHand (MIT License, Copyright (c) Microsoft Corporation),
//! 커밋 `67a968330f376e5b3791e2778caf27cd908c5781`,
//! `src/freehand/runtime/providers.py:1440-1443` (Anthropic `eager_input_streaming`).
//!
//! 모듈별 코파일럿 연산·읽기 도구의 JSON 스키마 정의 및 OpenAI·Anthropic·Google 네이티브 도구 호출 변환기.

use consorsoffice_formats::{ConsorsOfficeError, StrictJsonValue};
use std::fmt::Write as _;

use super::cache::{is_official_anthropic_host, is_openrouter_anthropic_cache, uses_native_tools};
use super::operations::allowed_ops_for_module;
use super::types::{
    push_json_str, sanitize_tool_id_value, CopilotCommand, CopilotModule, CopilotRunRequest,
    ProviderKind, SchemaMode,
};

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum NativeToolArguments {
    Json(String),
    Parsed(StrictJsonValue),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NativeToolInvocation {
    pub id: Option<String>,
    pub name: String,
    pub arguments: NativeToolArguments,
}

/// 코파일럿과 내장 MCP 서버가 함께 공유하는 읽기 도구 명세 (PD-540).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct CopilotToolSpec {
    pub name: &'static str,
    pub description: &'static str,
    pub parameters_json: &'static str,
    pub module: CopilotModule,
}

const SHARED_READ_TOOLS: &[CopilotToolSpec] = &[
    CopilotToolSpec {
        name: "read_doc_blocks",
        description: "지정 범위의 문단을 추가로 읽는다.",
        parameters_json: READ_DOC_SCHEMA,
        module: CopilotModule::Doc,
    },
    CopilotToolSpec {
        name: "read_sheet_range",
        description: "지정한 셀 범위의 수식과 값을 읽는다.",
        parameters_json: READ_SHEET_SCHEMA,
        module: CopilotModule::Sheet,
    },
    CopilotToolSpec {
        name: "find_sheet_cells",
        description: "시트에서 검색어가 들어 있는 셀을 찾는다.",
        parameters_json: FIND_SHEET_SCHEMA,
        module: CopilotModule::Sheet,
    },
    CopilotToolSpec {
        name: "search_pdf_pages",
        description: "PDF 전체 쪽에서 검색어가 있는 쪽과 발췌문을 찾는다.",
        parameters_json: SEARCH_PDF_SCHEMA,
        module: CopilotModule::Pdf,
    },
    CopilotToolSpec {
        name: "read_base_records",
        description: "현재 베이스 테이블의 레코드를 오프셋과 검색어로 추가 조회한다.",
        parameters_json: READ_BASE_SCHEMA,
        module: CopilotModule::Base,
    },
    CopilotToolSpec {
        name: "read_slides",
        description: "지정한 번호부터 슬라이드의 제목·항목·노트·개체를 모두 읽는다. 문맥에는 활성 슬라이드만 자세히 있다.",
        parameters_json: READ_SLIDES_SCHEMA,
        module: CopilotModule::Slide,
    },
];

/// 로컬 HWP 세션 브리지 전용 확장 읽기 도구(MCP 공용 `SHARED_READ_TOOLS`와 분리해 계약 일치 유지).
const HWP_EXT_READ_TOOLS: &[CopilotToolSpec] = &[
    CopilotToolSpec {
        name: "read_hwp_outline",
        description: "HWP 문서의 제목 계층·표 목록·스타일 요약(1.5KB 이하)을 읽는다.",
        parameters_json: READ_HWP_OUTLINE_SCHEMA,
        module: CopilotModule::Hwp,
    },
    CopilotToolSpec {
        name: "read_hwp_table_rows",
        description: "HWP 표의 지정 행 범위를 커서 기반으로 안전하게 읽는다.",
        parameters_json: READ_HWP_TABLE_ROWS_SCHEMA,
        module: CopilotModule::Hwp,
    },
    CopilotToolSpec {
        name: "read_hwp_fields",
        description: "HWP 문서의 누름틀(CLICK_HERE)과 자리표시자({{key}}) 목록·현재 값을 읽는다.",
        parameters_json: READ_HWP_FIELDS_SCHEMA,
        module: CopilotModule::Hwp,
    },
];

/// 코파일럿 확장 읽기·검증 도구(MCP 공용 `SHARED_READ_TOOLS` 6종 계약을 깨지 않고 네이티브 도구로 노출).
const COPILOT_EXT_READ_TOOLS: &[CopilotToolSpec] = &[
    CopilotToolSpec {
        name: "verify_doc_numbers",
        description: "문서 본문 수치와 표 합계·소계 간 일치 여부를 결정적으로 교차검증한다.",
        parameters_json: VERIFY_DOC_NUMBERS_SCHEMA,
        module: CopilotModule::Doc,
    },
    CopilotToolSpec {
        name: "trace_sheet_precedents",
        description: "지정 셀의 수식 선행 참조·종속 셀·교차 시트 참조를 추적한다.",
        parameters_json: TRACE_SHEET_PRECEDENTS_SCHEMA,
        module: CopilotModule::Sheet,
    },
    CopilotToolSpec {
        name: "detect_sheet_anomalies",
        description: "지정 범위에서 중복 행·키, 공백·서식 불일치, 통계적 수치 이상치(IQR/Z-score)를 탐지한다.",
        parameters_json: DETECT_SHEET_ANOMALIES_SCHEMA,
        module: CopilotModule::Sheet,
    },
];

/// 로컬 SHEET 세션 브리지 전용 확장 읽기 도구(MCP 공용 `SHARED_READ_TOOLS`와 분리해 계약 일치 유지).
const SHEET_EXT_READ_TOOLS: &[CopilotToolSpec] = &[CopilotToolSpec {
    name: "trace_sheet_dependencies",
    description: "지정 셀의 선행 참조(precedents)와 종속 참조(dependents) 수식 계보를 순환 안전하게 추적한다.",
    parameters_json: TRACE_SHEET_DEPS_SCHEMA,
    module: CopilotModule::Sheet,
}];

/// 코파일럿과 MCP 서버가 공유하는 단일 도구 레지스트리.
pub fn shared_read_tool_registry() -> &'static [CopilotToolSpec] {
    SHARED_READ_TOOLS
}

/// HWP 모듈 전용 확장 읽기 도구 목록.
pub fn hwp_ext_read_tools() -> &'static [CopilotToolSpec] {
    HWP_EXT_READ_TOOLS
}

/// SHEET 모듈 전용 확장 읽기 도구 목록.
pub fn sheet_ext_read_tools() -> &'static [CopilotToolSpec] {
    SHEET_EXT_READ_TOOLS
}

/// DOC/HWP/SHEET 확장 읽기·검증 도구 목록.
pub fn copilot_ext_read_tools() -> &'static [CopilotToolSpec] {
    COPILOT_EXT_READ_TOOLS
}

/// Shared read tool definitions serialized for the WebUI action tool registry.
pub fn shared_read_tool_registry_json() -> String {
    let tools: Vec<serde_json::Value> = SHARED_READ_TOOLS
        .iter()
        .map(|spec| {
            let input_schema: serde_json::Value = serde_json::from_str(spec.parameters_json)
                .unwrap_or_else(|_| serde_json::json!({ "type": "object", "properties": {} }));
            serde_json::json!({
                "name": spec.name,
                "description": spec.description,
                "module": format!("{:?}", spec.module).to_ascii_uppercase(),
                "inputSchema": input_schema,
            })
        })
        .collect();
    serde_json::json!({ "status": "ok", "tools": tools }).to_string()
}

struct ToolDef<'a> {
    name: &'a str,
    description: &'a str,
    parameters_json: &'a str,
}

const READ_DOC_SCHEMA: &str = r#"{"type":"object","properties":{"startIndex":{"type":"integer","minimum":0},"endIndex":{"type":"integer","minimum":0}},"required":["startIndex","endIndex"]}"#;
const READ_SHEET_SCHEMA: &str = r#"{"type":"object","properties":{"sheet":{"type":"string"},"range":{"type":"string"}},"required":["range"]}"#;
const FIND_SHEET_SCHEMA: &str = r#"{"type":"object","properties":{"sheet":{"type":"string"},"query":{"type":"string"}},"required":["query"]}"#;
const SEARCH_PDF_SCHEMA: &str =
    r#"{"type":"object","properties":{"query":{"type":"string"}},"required":["query"]}"#;
const READ_BASE_SCHEMA: &str = r#"{"type":"object","properties":{"offset":{"type":"integer","minimum":0},"limit":{"type":"integer","minimum":1,"maximum":50},"query":{"type":"string"}},"required":["offset","limit"]}"#;
const READ_SLIDES_SCHEMA: &str = r#"{"type":"object","properties":{"start":{"type":"integer","minimum":0},"count":{"type":"integer","minimum":1,"maximum":20}},"required":["start","count"]}"#;
const READ_HWP_OUTLINE_SCHEMA: &str = r#"{"type":"object","properties":{"maxItems":{"type":"integer","minimum":1,"maximum":512},"maxBytes":{"type":"integer","minimum":256,"maximum":32768}}}"#;
const READ_HWP_TABLE_ROWS_SCHEMA: &str = r#"{"type":"object","properties":{"index":{"type":"integer","minimum":0},"controlIndex":{"type":"integer","minimum":0},"startRow":{"type":"integer","minimum":0},"rowCount":{"type":"integer","minimum":1,"maximum":256},"cursor":{"type":"string"},"maxBytes":{"type":"integer","minimum":256,"maximum":262144}},"required":["index"]}"#;
const TRACE_SHEET_DEPS_SCHEMA: &str = r#"{"type":"object","properties":{"sheet":{"type":"string"},"cell":{"type":"string"}},"required":["cell"]}"#;
const READ_HWP_FIELDS_SCHEMA: &str =
    r#"{"type":"object","properties":{"maxFields":{"type":"integer","minimum":1,"maximum":256}}}"#;
const VERIFY_DOC_NUMBERS_SCHEMA: &str = r#"{"type":"object","properties":{"startIndex":{"type":"integer","minimum":0},"endIndex":{"type":"integer","minimum":0},"tableIndex":{"type":"integer","minimum":0}}}"#;
const TRACE_SHEET_PRECEDENTS_SCHEMA: &str = r#"{"type":"object","properties":{"sheet":{"type":"string"},"cell":{"type":"string"},"maxDepth":{"type":"integer","minimum":1,"maximum":5}},"required":["cell"]}"#;
const DETECT_SHEET_ANOMALIES_SCHEMA: &str = r#"{"type":"object","properties":{"sheet":{"type":"string"},"range":{"type":"string"},"keyColumn":{"type":"string"},"method":{"type":"string","enum":["all","duplicates","format","outliers"]}},"required":["range"]}"#;

const DOC_BLOCK_ITEM_SCHEMA: &str = r#"{"type":"object","properties":{"heading":{"type":"integer","minimum":1},"text":{"type":"string"},"list":{"type":"string","enum":["bullet","ordered","task"]},"items":{"type":"array","items":{"type":"string"}},"table":{"type":"object","properties":{"headerRow":{"type":"boolean"},"rows":{"type":"array","items":{"type":"array","items":{"type":"string"}}}},"required":["rows"]}}}"#;
const DOC_CHAR_FORMAT_SCHEMA: &str = r#"{"type":"object","properties":{"bold":{"type":"boolean"},"italic":{"type":"boolean"},"underline":{"type":"boolean"},"strikethrough":{"type":"boolean"},"fontSize":{"type":"integer","minimum":100,"maximum":100000},"fontName":{"type":"string"},"textColor":{"type":"string"},"shadeColor":{"type":"string"},"underlineType":{"type":"string","enum":["None","Bottom","Top"]},"underlineColor":{"type":"string"},"strikeColor":{"type":"string"},"superscript":{"type":"boolean"},"subscript":{"type":"boolean"},"kerning":{"type":"boolean"},"emboss":{"type":"boolean"},"engrave":{"type":"boolean"},"outlineType":{"type":"integer","minimum":0,"maximum":255},"shadowType":{"type":"integer","minimum":0,"maximum":255},"shadowColor":{"type":"string"},"shadowOffsetX":{"type":"integer","minimum":-128,"maximum":127},"shadowOffsetY":{"type":"integer","minimum":-128,"maximum":127},"emphasisDot":{"type":"integer","minimum":0,"maximum":255},"underlineShape":{"type":"integer","minimum":0,"maximum":255},"strikeShape":{"type":"integer","minimum":0,"maximum":255}}}"#;
const DOC_PARA_FORMAT_SCHEMA: &str = r#"{"type":"object","properties":{"alignment":{"type":"string","enum":["left","center","right","justify","distribute","split","division"]},"lineSpacing":{"type":"integer","minimum":50,"maximum":1000},"lineSpacingType":{"type":"string","enum":["Percent","Fixed","SpaceOnly","Minimum"]},"indent":{"type":"integer"},"marginLeft":{"type":"integer"},"marginRight":{"type":"integer"},"spacingBefore":{"type":"integer"},"spacingAfter":{"type":"integer"},"headType":{"type":"string","enum":["None","Outline","Number","Bullet"]},"paraLevel":{"type":"integer","minimum":0,"maximum":6},"numberingId":{"type":"integer","minimum":0,"maximum":65535},"widowOrphan":{"type":"boolean"},"keepWithNext":{"type":"boolean"},"keepLines":{"type":"boolean"},"pageBreakBefore":{"type":"boolean"},"verticalAlign":{"type":"integer","minimum":0,"maximum":2}}}"#;
const SLIDE_ELEMENT_SCHEMA: &str = r#"{"type":"object","properties":{"id":{"type":"string"},"kind":{"type":"string","enum":["textbox","shape","table","chart","image"]},"x":{"type":"number"},"y":{"type":"number"},"w":{"type":"number"},"h":{"type":"number"},"text":{"type":"string"},"role":{"type":"string","enum":["title","subtitle","body","none"]},"fontSizePt":{"type":"number"},"bold":{"type":"boolean"},"italic":{"type":"boolean"},"color":{"type":"string"},"fill":{"type":"string"},"align":{"type":"string","enum":["left","center","right","justify"]},"shapeType":{"type":"string"},"stroke":{"type":"string"},"rows":{"type":"array","items":{"type":"array","items":{"type":"string"}}},"headerRow":{"type":"boolean"},"chartType":{"type":"string","enum":["column","bar","line","pie","scatter"]},"title":{"type":"string"},"categories":{"type":"array","items":{"type":"string"}},"series":{"type":"array","items":{"type":"object","properties":{"name":{"type":"string"},"values":{"type":"array","items":{"type":"number"}},"color":{"type":"string"}},"required":["values"]}}},"required":["kind"]}"#;

fn compact_default_ops(module: CopilotModule) -> &'static [&'static str] {
    match module {
        CopilotModule::Doc => &[
            "doc.append",
            "doc.replace_paragraphs",
            "doc.replace_span",
            "doc.suggest_redline",
            "doc.add_comment",
        ],
        CopilotModule::Hwp => &[
            "doc.append",
            "doc.replace_paragraphs",
            "doc.replace_span",
            "doc.suggest_redline",
            "doc.add_comment",
            "hwp.fill_template_fields",
        ],
        CopilotModule::Sheet => &[
            "sheet.write",
            "sheet.format",
            "sheet.apply_range_formula",
            "sheet.chart",
            "sheet.sort_filter",
        ],
        CopilotModule::Slide => &[
            "slide.add",
            "slide.update",
            "slide.delete",
            "slide.update_element",
            "slide.delete_element",
        ],
        CopilotModule::Base => &["base.add_records", "base.update_records", "base.set_view"],
        CopilotModule::Board => &["board.add_graph", "board.update_node", "board.delete_node"],
        CopilotModule::Pdf => &["pdf.markup", "pdf.redact_region", "pdf.fill_form_field"],
    }
}

fn resolve_active_ops(req: &CopilotRunRequest) -> Vec<&'static str> {
    let allowed = allowed_ops_for_module(req.module);
    if !req.active_ops.is_empty() {
        let filtered: Vec<&'static str> = allowed
            .iter()
            .copied()
            .filter(|op| req.active_ops.iter().any(|want| want == op))
            .collect();
        if !filtered.is_empty() {
            return filtered;
        }
    }
    if req.schema_mode == SchemaMode::Compact {
        compact_default_ops(req.module).to_vec()
    } else {
        allowed.to_vec()
    }
}

fn required_prop_keys_for_op(op: &str) -> &'static [&'static str] {
    match op {
        "doc.append" => &["blocks"],
        "doc.replace_paragraphs" => &["replacements", "startIndex", "endIndex", "blocks"],
        "doc.replace_span" => &["index", "search", "replace"],
        "doc.suggest_redline" => &[
            "paragraphIndex",
            "targetSpan",
            "replacement",
            "rationaleComment",
            "author",
        ],
        "doc.add_comment" => &["paragraphIndex", "targetSpan", "text", "author"],
        "doc.format_span" => &["index", "search", "occurrence", "start", "end", "format"],
        "doc.format_paragraph" => &["index", "paragraphFormat"],
        "doc.table" => &[
            "index",
            "action",
            "controlIndex",
            "row",
            "col",
            "cellIndex",
            "rowCount",
            "cols",
            "cells",
            "text",
            "paragraphs",
            "headerRow",
            "inline",
            "below",
            "right",
            "startRow",
            "startCol",
            "endRow",
            "endCol",
            "format",
            "paragraphFormat",
        ],
        "doc.table_patch_rows" => &[
            "index",
            "controlIndex",
            "startRow",
            "rows",
            "preserveLayout",
        ],
        "doc.update_header_footer" => &["part", "text"],
        "doc.add_footnote" => &["paragraphIndex", "text"],
        "hwp.fill_template_fields" => &["fields"],
        "doc.scrub_pii" => &[],
        "sheet.write" => &["sheet", "range", "cells"],
        "sheet.format" => &["sheet", "range", "fill", "color", "bold", "numFmt"],
        "sheet.chart" => &[
            "sheet",
            "chartType",
            "dataRange",
            "title",
            "legend",
            "switchRowCol",
        ],
        "sheet.table" => &["sheet", "action", "range", "tableName", "style", "totalRow"],
        "sheet.pivot" => &[
            "sheet",
            "sourceRange",
            "destSheet",
            "destCell",
            "rowField",
            "colField",
            "valueField",
            "agg",
        ],
        "sheet.cond_format" => &[
            "sheet", "range", "preset", "value1", "value2", "fill", "color",
        ],
        "sheet.sort_filter" => &[
            "sheet",
            "action",
            "range",
            "colOffset",
            "ascending",
            "query",
        ],
        "sheet.structure" => &["sheet", "action", "index", "count", "freezeCols"],
        "sheet.note" => &["sheet", "coord", "text"],
        "sheet.apply_range_formula" => &[
            "sheet",
            "range",
            "formula",
            "visibleRowsOnly",
            "compareColumn",
        ],
        "sheet.normalize_column" => &[
            "sheet",
            "range",
            "normalizer",
            "locale",
            "targetUnit",
            "visibleRowsOnly",
            "compareColumn",
        ],
        "sheet.unmerge_fill" => &["sheet", "range"],
        "sheet.merge_by_schema" => &[
            "sourceSheets",
            "targetSheet",
            "headerAliases",
            "deduplicateBy",
            "includeSourceCol",
        ],
        "sheet.add_sheet" => &["name"],
        "sheet.delete_sheet" => &["sheet"],
        "sheet.rename_sheet" => &["sheet", "newName"],
        "sheet.define_named_range" => &["name", "sheet", "range"],
        "sheet.set_validation" => &["sheet", "range", "validationType", "values", "min", "max"],
        "slide.add" => &[
            "title",
            "body",
            "bullets",
            "notes",
            "layout",
            "transition",
            "elements",
        ],
        "slide.update" => &[
            "index",
            "title",
            "body",
            "bullets",
            "notes",
            "layout",
            "transition",
            "elements",
        ],
        "slide.delete" => &["index"],
        "slide.reorder" => &["fromIndex", "toIndex"],
        "slide.add_element" => &["slideIndex", "element"],
        "slide.update_element" => &["index", "elementId", "text", "x", "y", "w", "h"],
        "slide.delete_element" => &["index", "elementId"],
        "slide.update_table_cell" => &["index", "elementId", "row", "col", "text"],
        "slide.set_theme_background" => &["index", "backgroundColor"],
        "base.add_field" => &["name", "fieldType", "options"],
        "base.add_records" => &["records"],
        "base.update_records" => &["updates"],
        "base.delete_records" => &["table", "rowIndices"],
        "base.set_view" => &[
            "view",
            "filterField",
            "filterOp",
            "filterValue",
            "sortField",
            "sortDir",
            "groupField",
        ],
        "board.add_graph" => &["direction", "nodes", "edges"],
        "board.update_node" => &["nodeId", "text", "x", "y", "w", "h"],
        "board.delete_node" => &["nodeId"],
        "pdf.markup" => &["text", "style", "color"],
        "pdf.stamp" | "pdf.watermark" => &["text"],
        "pdf.rotate" => &["degrees"],
        "pdf.redact_region" => &["page", "x", "y", "width", "height", "verifyZeroResidual"],
        "pdf.fill_form_field" => &["fieldName", "value"],
        _ => &[],
    }
}

fn prop_schema_for(module: CopilotModule, key: &str) -> Option<&'static str> {
    match (module, key) {
        (CopilotModule::Doc | CopilotModule::Hwp, "blocks") => None, // handled dynamically
        (CopilotModule::Doc | CopilotModule::Hwp, "replacements") => Some(
            r#"{"type":"array","items":{"type":"object","properties":{"index":{"type":"integer","minimum":0},"text":{"type":"string"}},"required":["index","text"]}}"#,
        ),
        (
            CopilotModule::Doc | CopilotModule::Hwp,
            "startIndex" | "endIndex" | "index" | "controlIndex" | "startRow" | "paragraphIndex"
            | "occurrence" | "start" | "end" | "row" | "col" | "cellIndex" | "startCol" | "endRow"
            | "endCol",
        ) => Some(r#"{"type":"integer","minimum":0}"#),
        (CopilotModule::Doc | CopilotModule::Hwp, "rowCount" | "cols") => {
            Some(r#"{"type":"integer","minimum":1}"#)
        }
        (CopilotModule::Doc | CopilotModule::Hwp, "rows" | "cells") => {
            Some(r#"{"type":"array","items":{"type":"array","items":{"type":"string"}}}"#)
        }
        (
            CopilotModule::Doc | CopilotModule::Hwp,
            "preserveLayout" | "headerRow" | "inline" | "below" | "right",
        ) => Some(r#"{"type":"boolean"}"#),
        (CopilotModule::Doc | CopilotModule::Hwp, "format") => Some(DOC_CHAR_FORMAT_SCHEMA),
        (CopilotModule::Doc | CopilotModule::Hwp, "paragraphFormat") => {
            Some(DOC_PARA_FORMAT_SCHEMA)
        }
        (CopilotModule::Doc | CopilotModule::Hwp, "part") => {
            Some(r#"{"type":"string","enum":["header","footer"]}"#)
        }
        (CopilotModule::Doc | CopilotModule::Hwp, "action") => Some(
            r#"{"type":"string","enum":["create","replace_cell","format_cell","insert_row","delete_row","insert_column","delete_column","merge_cells","split_cell"]}"#,
        ),
        (CopilotModule::Doc | CopilotModule::Hwp, "fields") => {
            Some(r#"{"type":"object","additionalProperties":{"type":"string"}}"#)
        }
        (CopilotModule::Doc | CopilotModule::Hwp, "paragraphs") => {
            Some(r#"{"type":"array","items":{"type":"string"}}"#)
        }
        (
            CopilotModule::Doc | CopilotModule::Hwp,
            "search" | "replace" | "targetSpan" | "replacement" | "rationaleComment" | "text"
            | "author",
        ) => Some(r#"{"type":"string"}"#),
        (CopilotModule::Sheet, "cells") => Some(
            r#"{"type":"array","items":{"type":"object","properties":{"coord":{"type":"string"},"raw":{"type":"string"},"numFmt":{"type":"string"},"bold":{"type":"boolean"},"fill":{"type":"string"},"color":{"type":"string"}},"required":["coord","raw"]}}"#,
        ),
        (CopilotModule::Sheet, "chartType") => {
            Some(r#"{"type":"string","enum":["column","bar","line","pie","scatter"]}"#)
        }
        (CopilotModule::Sheet, "legend") => {
            Some(r#"{"type":"string","enum":["right","bottom","top","left","none"]}"#)
        }
        (CopilotModule::Sheet, "agg") => {
            Some(r#"{"type":"string","enum":["sum","count","average","min","max"]}"#)
        }
        (CopilotModule::Sheet, "normalizer") => Some(
            r#"{"type":"string","enum":["trim_whitespace","collapse_spaces","date_iso","number_clean","uppercase","lowercase","phone_kr"]}"#,
        ),
        (CopilotModule::Sheet, "targetUnit") => {
            Some(r#"{"type":"string","enum":["won","thousand","million","hundred_million"]}"#)
        }
        (CopilotModule::Sheet, "validationType") => Some(
            r#"{"type":"string","enum":["list","whole","decimal","date","textLength","custom"]}"#,
        ),
        (CopilotModule::Sheet, "values" | "sourceSheets") => {
            Some(r#"{"type":"array","items":{"type":"string"}}"#)
        }
        (CopilotModule::Sheet, "headerAliases") => Some(
            r#"{"type":"object","additionalProperties":{"type":"array","items":{"type":"string"}}}"#,
        ),
        (
            CopilotModule::Sheet,
            "bold" | "switchRowCol" | "totalRow" | "ascending" | "visibleRowsOnly"
            | "includeSourceCol",
        ) => Some(r#"{"type":"boolean"}"#),
        (CopilotModule::Sheet, "colOffset" | "index" | "count" | "freezeCols") => {
            Some(r#"{"type":"integer"}"#)
        }
        (
            CopilotModule::Sheet,
            "sheet" | "name" | "newName" | "range" | "fill" | "color" | "numFmt" | "dataRange"
            | "title" | "action" | "tableName" | "style" | "sourceRange" | "destSheet" | "destCell"
            | "rowField" | "colField" | "valueField" | "preset" | "value1" | "value2" | "query"
            | "coord" | "text" | "formula" | "locale" | "compareColumn" | "targetSheet"
            | "deduplicateBy" | "min" | "max",
        ) => Some(r#"{"type":"string"}"#),
        (
            CopilotModule::Slide,
            "index" | "slideIndex" | "fromIndex" | "toIndex" | "row" | "col",
        ) => Some(r#"{"type":"integer","minimum":0}"#),
        (CopilotModule::Slide, "x" | "y" | "w" | "h") => Some(r#"{"type":"number"}"#),
        (CopilotModule::Slide, "bullets") => Some(r#"{"type":"array","items":{"type":"string"}}"#),
        (CopilotModule::Slide, "layout") => Some(
            r#"{"type":"string","enum":["titleSlide","titleAndContent","sectionHeader","twoColumn","comparison","titleOnly","blank","contentWithCaption","pictureWithCaption"]}"#,
        ),
        (CopilotModule::Slide, "transition") => {
            Some(r#"{"type":"string","enum":["none","fade","push","wipe","split","zoom"]}"#)
        }
        (CopilotModule::Slide, "elements") => {
            Some(r##"{"type":"array","items":{"$ref":"#/$defs/SlideEl"}}"##)
        }
        (CopilotModule::Slide, "element") => Some(r##"{"$ref":"#/$defs/SlideEl"}"##),
        (
            CopilotModule::Slide,
            "elementId" | "text" | "title" | "body" | "notes" | "backgroundColor",
        ) => Some(r#"{"type":"string"}"#),
        (CopilotModule::Base, "fieldType") => {
            Some(r#"{"type":"string","enum":["text","number","checkbox","select","date"]}"#)
        }
        (CopilotModule::Base, "options") => Some(r#"{"type":"array","items":{"type":"string"}}"#),
        (CopilotModule::Base, "records") => Some(r#"{"type":"array","items":{"type":"object"}}"#),
        (CopilotModule::Base, "updates") => Some(
            r#"{"type":"array","items":{"type":"object","properties":{"rowIndex":{"type":"integer","minimum":0},"values":{"type":"object"}},"required":["rowIndex","values"]}}"#,
        ),
        (CopilotModule::Base, "rowIndices") => {
            Some(r#"{"type":"array","items":{"type":"integer","minimum":0}}"#)
        }
        (CopilotModule::Base, "view") => {
            Some(r#"{"type":"string","enum":["grid","kanban","calendar"]}"#)
        }
        (CopilotModule::Base, "filterOp") => Some(
            r#"{"type":"string","enum":["contains","eq","neq","gt","gte","lt","lte","empty","notEmpty"]}"#,
        ),
        (CopilotModule::Base, "sortDir") => Some(r#"{"type":"string","enum":["asc","desc"]}"#),
        (
            CopilotModule::Base,
            "name" | "table" | "filterField" | "filterValue" | "sortField" | "groupField",
        ) => Some(r#"{"type":"string"}"#),
        (CopilotModule::Board, "direction") => Some(r#"{"type":"string","enum":["TB","LR"]}"#),
        (CopilotModule::Board, "x" | "y" | "w" | "h") => Some(r#"{"type":"number"}"#),
        (CopilotModule::Board, "nodes") => Some(
            r#"{"type":"array","items":{"type":"object","properties":{"id":{"type":"string"},"kind":{"type":"string","enum":["shape","text"]},"shape":{"type":"string","enum":["rect","roundRect","diamond","ellipse"]},"text":{"type":"string"},"fill":{"type":"string"}},"required":["id","text"]}}"#,
        ),
        (CopilotModule::Board, "edges") => Some(
            r#"{"type":"array","items":{"type":"object","properties":{"from":{"type":"string"},"to":{"type":"string"},"label":{"type":"string"},"style":{"type":"string","enum":["orthogonal","curved"]}},"required":["from","to"]}}"#,
        ),
        (CopilotModule::Board, "nodeId" | "text") => Some(r#"{"type":"string"}"#),
        (CopilotModule::Pdf, "style") => {
            Some(r#"{"type":"string","enum":["highlight","underline"]}"#)
        }
        (CopilotModule::Pdf, "degrees") => {
            Some(r#"{"type":"integer","enum":[-360,-270,-180,-90,90,180,270,360]}"#)
        }
        (CopilotModule::Pdf, "page" | "width" | "height") => {
            Some(r#"{"type":"integer","minimum":1}"#)
        }
        (CopilotModule::Pdf, "x" | "y") => Some(r#"{"type":"integer","minimum":0}"#),
        (CopilotModule::Pdf, "verifyZeroResidual") => Some(r#"{"type":"boolean"}"#),
        (CopilotModule::Pdf, "text" | "color" | "fieldName" | "value") => {
            Some(r#"{"type":"string"}"#)
        }
        _ => None,
    }
}

fn build_dynamic_op_item_schema(
    module: CopilotModule,
    active_ops: &[&'static str],
) -> (String, Option<&'static str>) {
    let mut keys: Vec<&'static str> = Vec::new();
    for &op in active_ops {
        for &k in required_prop_keys_for_op(op) {
            if !keys.contains(&k) {
                keys.push(k);
            }
        }
    }
    let needs_slide_def =
        module == CopilotModule::Slide && (keys.contains(&"elements") || keys.contains(&"element"));
    let mut out = String::with_capacity(512);
    out.push_str(r#"{"type":"object","properties":{"kind":{"type":"string","enum":["#);
    for (idx, &op) in active_ops.iter().enumerate() {
        if idx > 0 {
            out.push(',');
        }
        push_json_str(&mut out, op);
    }
    out.push_str("]}");
    for key in keys {
        out.push(',');
        push_json_str(&mut out, key);
        out.push(':');
        if matches!(module, CopilotModule::Doc | CopilotModule::Hwp) && key == "blocks" {
            let _ = write!(out, r#"{{"type":"array","items":{DOC_BLOCK_ITEM_SCHEMA}}}"#);
        } else if let Some(schema) = prop_schema_for(module, key) {
            out.push_str(schema);
        } else {
            out.push_str(r#"{"type":"string"}"#);
        }
    }
    out.push_str(r#"},"required":["kind"]}"#);
    (out, needs_slide_def.then_some(SLIDE_ELEMENT_SCHEMA))
}

fn op_item_schema(req: &CopilotRunRequest) -> (String, Option<&'static str>) {
    if req.is_read_only() {
        return (
            r#"{"type":"object","properties":{"kind":{"type":"string"}}}"#.to_string(),
            None,
        );
    }
    if let Some(cmd) = req.command {
        match req.module {
            CopilotModule::Doc | CopilotModule::Hwp => {
                if cmd == CopilotCommand::VisualizeTable && req.module == CopilotModule::Doc {
                    return (
                        format!(
                            r#"{{"type":"object","properties":{{"kind":{{"type":"string","enum":["doc.replace_paragraphs"]}},"startIndex":{{"type":"integer","minimum":0}},"endIndex":{{"type":"integer","minimum":0}},"blocks":{{"type":"array","items":{DOC_BLOCK_ITEM_SCHEMA}}}}},"required":["kind","startIndex","endIndex","blocks"]}}"#
                        ),
                        None,
                    );
                }
                return (
                    r#"{"type":"object","properties":{"kind":{"type":"string","enum":["doc.replace_paragraphs"]},"replacements":{"type":"array","items":{"type":"object","properties":{"index":{"type":"integer","minimum":0},"text":{"type":"string"}},"required":["index","text"]}}},"required":["kind","replacements"]}"#.to_string(),
                    None,
                );
            }
            CopilotModule::Slide => {
                return (
                    r#"{"type":"object","properties":{"kind":{"type":"string","enum":["slide.update"]},"index":{"type":"integer","minimum":0},"title":{"type":"string"},"bullets":{"type":"array","items":{"type":"string"}}},"required":["kind"]}"#.to_string(),
                    None,
                );
            }
            _ => {}
        }
    }
    let active_ops = resolve_active_ops(req);
    build_dynamic_op_item_schema(req.module, &active_ops)
}

/// Builds the JSON Schema for `emit_copilot_turn` (respecting `schemaMode` and `activeOps`).
pub fn build_emit_schema(req: &CopilotRunRequest, include_property_ordering: bool) -> String {
    let (op_schema, slide_def) = op_item_schema(req);
    let defs = match slide_def {
        Some(el_schema) => format!(r#""$defs":{{"SlideEl":{el_schema}}},"#),
        None => String::new(),
    };
    let ordering = if include_property_ordering {
        r#","propertyOrdering":["reply","operations"]"#
    } else {
        ""
    };
    format!(
        r#"{{"type":"object",{defs}"properties":{{"reply":{{"type":"string","description":"사용자에게 먼저 스트리밍될 간결한 답변. 반드시 operations보다 먼저 작성한다."}},"operations":{{"type":"array","items":{op_schema}}}}},"required":["reply","operations"]{ordering}}}"#
    )
}

/// Builds a strict JSON Schema (`additionalProperties: false`) for local/compatible
/// `response_format: {"type":"json_schema","json_schema":{"name":"copilot_turn","strict":true,"schema":...}}`.
pub fn build_strict_response_format_schema(req: &CopilotRunRequest) -> String {
    let (op_schema, slide_def) = op_item_schema(req);
    let defs = match slide_def {
        Some(el_schema) => format!(r#""$defs":{{"SlideEl":{el_schema}}},"#),
        None => String::new(),
    };
    format!(
        r#"{{"type":"object",{defs}"properties":{{"reply":{{"type":"string"}},"operations":{{"type":"array","items":{op_schema}}}}},"required":["reply","operations"],"additionalProperties":false}}"#
    )
}

fn provider_tools_for_module(req: &CopilotRunRequest) -> Vec<ToolDef<'_>> {
    if req.lightweight || req.command.is_some() {
        return Vec::new();
    }
    let target_module = match req.module {
        CopilotModule::Hwp => CopilotModule::Doc,
        other => other,
    };
    let mut out: Vec<ToolDef<'_>> = SHARED_READ_TOOLS
        .iter()
        .filter(|spec| spec.module == target_module)
        .map(|spec| ToolDef {
            name: spec.name,
            description: spec.description,
            parameters_json: spec.parameters_json,
        })
        .collect();
    if req.module == CopilotModule::Hwp {
        for spec in HWP_EXT_READ_TOOLS {
            out.push(ToolDef {
                name: spec.name,
                description: spec.description,
                parameters_json: spec.parameters_json,
            });
        }
    }
    if req.module == CopilotModule::Sheet {
        for spec in SHEET_EXT_READ_TOOLS {
            out.push(ToolDef {
                name: spec.name,
                description: spec.description,
                parameters_json: spec.parameters_json,
            });
        }
    }
    for spec in COPILOT_EXT_READ_TOOLS
        .iter()
        .filter(|spec| spec.module == target_module)
    {
        out.push(ToolDef {
            name: spec.name,
            description: spec.description,
            parameters_json: spec.parameters_json,
        });
    }
    for tool in req.active_mcp_tools() {
        out.push(ToolDef {
            name: &tool.name,
            description: &tool.description,
            parameters_json: &tool.input_schema_json,
        });
    }
    out
}

pub fn has_emitted_tools(req: &CopilotRunRequest) -> bool {
    if req.lightweight {
        return false;
    }
    let read_only = req.is_read_only();
    let read_tools = provider_tools_for_module(req);
    !(read_only && read_tools.is_empty())
}

/// 공식 제공자(`OpenAI`·`Anthropic`·`Google`·공식 `DeepSeek`/`OpenRouter`/`xAI`) 요청 본문에 네이티브 `tools` 스키마를 덧붙인다.
/// `lightweight` 요청은 도구를 생략하고, 읽기 전용(`ask`)은 필요한 읽기 도구만 남기며 0개면 `tools` 자체를 생략한다.
/// `require_zdr == true`일 때는 모든 도구 정의에서 `cache_control`을 생략한다.
/// 공식 Anthropic 스트리밍 요청에서는 `eager_input_streaming: true`를 포함한다.
pub fn write_provider_tools_field(
    out: &mut String,
    req: &CopilotRunRequest,
    stream: bool,
    require_zdr: bool,
) {
    if req.lightweight || !uses_native_tools(req) {
        return;
    }
    let read_only = req.is_read_only();
    let read_tools = provider_tools_for_module(req);
    if read_only && read_tools.is_empty() {
        return;
    }
    let emit_schema =
        (!read_only).then(|| build_emit_schema(req, req.provider.kind == ProviderKind::Google));
    match req.provider.kind {
        ProviderKind::OpenAi
        | ProviderKind::AzureOpenAi
        | ProviderKind::DeepSeek
        | ProviderKind::OpenRouter
        | ProviderKind::Xai => {
            let allow_cache = !require_zdr && is_openrouter_anthropic_cache(req);
            let total_tools = usize::from(emit_schema.is_some()) + read_tools.len();
            let mut emitted = 0usize;
            out.push_str(",\"tools\":[");
            if let Some(schema) = &emit_schema {
                out.push_str("{\"type\":\"function\",\"function\":{\"name\":\"emit_copilot_turn\",\"description\":\"최종 답변과 편집 작업 목록을 구조화해 반환한다.\",\"parameters\":");
                out.push_str(schema);
                out.push('}');
                emitted += 1;
                if allow_cache && emitted == total_tools {
                    out.push_str(",\"cache_control\":{\"type\":\"ephemeral\"}");
                }
                out.push('}');
            }
            for t in &read_tools {
                if emitted > 0 {
                    out.push(',');
                }
                let safe_desc = super::prompt::sanitize_untrusted_text(t.description);
                let _ = write!(
                    out,
                    "{{\"type\":\"function\",\"function\":{{\"name\":\"{}\",\"description\":",
                    t.name
                );
                push_json_str(out, &safe_desc);
                out.push_str(",\"parameters\":");
                out.push_str(t.parameters_json);
                out.push('}');
                emitted += 1;
                if allow_cache && emitted == total_tools {
                    out.push_str(",\"cache_control\":{\"type\":\"ephemeral\"}");
                }
                out.push('}');
            }
            out.push(']');
        }
        ProviderKind::Anthropic => {
            let official = is_official_anthropic_host(&req.provider.base_url);
            let allow_cache = !require_zdr && req.command.is_none() && official;
            let eager_stream = stream && official;
            let total_tools = usize::from(emit_schema.is_some()) + read_tools.len();
            let mut emitted = 0usize;
            out.push_str(",\"tools\":[");
            if let Some(schema) = &emit_schema {
                out.push_str("{\"name\":\"emit_copilot_turn\",\"description\":\"최종 답변과 편집 작업 목록을 구조화해 반환한다.\",\"input_schema\":");
                out.push_str(schema);
                if eager_stream {
                    out.push_str(",\"eager_input_streaming\":true");
                }
                emitted += 1;
                if allow_cache && emitted == total_tools {
                    out.push_str(",\"cache_control\":{\"type\":\"ephemeral\"}");
                }
                out.push('}');
            }
            for t in &read_tools {
                if emitted > 0 {
                    out.push(',');
                }
                let safe_desc = super::prompt::sanitize_untrusted_text(t.description);
                let _ = write!(out, "{{\"name\":\"{}\",\"description\":", t.name);
                push_json_str(out, &safe_desc);
                out.push_str(",\"input_schema\":");
                out.push_str(t.parameters_json);
                if eager_stream {
                    out.push_str(",\"eager_input_streaming\":true");
                }
                emitted += 1;
                if allow_cache && emitted == total_tools {
                    out.push_str(",\"cache_control\":{\"type\":\"ephemeral\"}");
                }
                out.push('}');
            }
            out.push(']');
        }
        ProviderKind::Google => {
            out.push_str(",\"tools\":[{\"functionDeclarations\":[");
            let mut wrote = false;
            if let Some(schema) = &emit_schema {
                out.push_str("{\"name\":\"emit_copilot_turn\",\"description\":\"최종 답변과 편집 작업 목록을 구조화해 반환한다.\",\"parametersJsonSchema\":");
                out.push_str(schema);
                out.push('}');
                wrote = true;
            }
            for t in &read_tools {
                if wrote {
                    out.push(',');
                }
                let safe_desc = super::prompt::sanitize_untrusted_text(t.description);
                let _ = write!(out, "{{\"name\":\"{}\",\"description\":", t.name);
                push_json_str(out, &safe_desc);
                out.push_str(",\"parametersJsonSchema\":");
                out.push_str(t.parameters_json);
                out.push('}');
                wrote = true;
            }
            out.push_str("]}]");
        }
        _ => {}
    }
}

/// 모델이 네이티브 도구 호출(`tool_calls`·`tool_use`·`functionCall`)을 반환했을 때 표준 응답 JSON으로 합친다.
/// 인자 JSON이 손상되었거나 객체가 아니면 침묵 드롭하지 않고 Fail-Closed 오류를 반환한다.
pub fn synthesize_completion_from_tools(
    text_out: String,
    invocations: &[NativeToolInvocation],
) -> Result<String, ConsorsOfficeError> {
    if invocations.is_empty() {
        return Ok(text_out);
    }
    let mut reply = String::new();
    let mut reasoning = String::new();
    let mut ops_raw: Vec<String> = Vec::new();
    let mut locs_raw: Vec<String> = Vec::new();
    let mut read_calls_raw: Vec<String> = Vec::new();

    for inv in invocations {
        let parsed_owned;
        let parsed = match &inv.arguments {
            NativeToolArguments::Parsed(value) => value,
            NativeToolArguments::Json(raw) => {
                parsed_owned = match StrictJsonValue::parse(raw) {
                    Ok(v) => v,
                    Err(_) => {
                        let repaired = sanitize_unpaired_surrogate_escapes(raw);
                        StrictJsonValue::parse(&repaired).map_err(|_| {
                            ConsorsOfficeError::InvalidArgument(format!(
                                "도구 호출('{}')의 인자 JSON이 손상되었거나 불완전합니다.",
                                inv.name
                            ))
                        })?
                    }
                };
                &parsed_owned
            }
        };
        let Some(obj) = parsed.as_object() else {
            return Err(ConsorsOfficeError::InvalidArgument(format!(
                "도구 호출('{}')의 인자는 JSON 객체여야 합니다.",
                inv.name
            )));
        };
        if inv.name == "emit_copilot_turn" {
            if let Some(r) = StrictJsonValue::get_str(obj, "reply") {
                if !r.is_empty() {
                    reply = r.to_string();
                }
            }
            if let Some(th) = StrictJsonValue::get_str(obj, "reasoning") {
                if !th.is_empty() {
                    reasoning = th.to_string();
                }
            }
            if let Some(arr) =
                StrictJsonValue::get_field(obj, "operations").and_then(StrictJsonValue::as_array)
            {
                for item in arr {
                    ops_raw.push(item.to_json_string());
                }
            }
            if let Some(arr) =
                StrictJsonValue::get_field(obj, "locations").and_then(StrictJsonValue::as_array)
            {
                for item in arr {
                    locs_raw.push(item.to_json_string());
                }
            }
            if let Some(arr) =
                StrictJsonValue::get_field(obj, "toolCalls").and_then(StrictJsonValue::as_array)
            {
                for item in arr {
                    read_calls_raw.push(item.to_json_string());
                }
            }
        } else if matches!(
            inv.name.as_str(),
            "read_doc_blocks"
                | "read_hwp_paragraphs"
                | "read_hwp_outline"
                | "read_hwp_table_rows"
                | "read_hwp_fields"
                | "verify_doc_numbers"
                | "read_sheet_range"
                | "find_sheet_cells"
                | "trace_sheet_dependencies"
                | "trace_sheet_precedents"
                | "detect_sheet_anomalies"
                | "search_pdf_pages"
                | "read_base_records"
                | "read_slides"
        ) {
            let mut entries = obj.to_vec();
            entries.push(("name".to_string(), StrictJsonValue::Str(inv.name.clone())));
            if let Some(clean_id) = inv.id.as_deref().and_then(sanitize_tool_id_value) {
                entries.push(("id".to_string(), StrictJsonValue::Str(clean_id)));
            }
            read_calls_raw.push(StrictJsonValue::Object(entries).to_json_string());
        } else if inv.name.starts_with("mcp__") {
            let mut entries = vec![
                ("name".to_string(), StrictJsonValue::Str(inv.name.clone())),
                (
                    "arguments".to_string(),
                    StrictJsonValue::Object(obj.to_vec()),
                ),
            ];
            if let Some(clean_id) = inv.id.as_deref().and_then(sanitize_tool_id_value) {
                entries.push(("id".to_string(), StrictJsonValue::Str(clean_id)));
            }
            read_calls_raw.push(StrictJsonValue::Object(entries).to_json_string());
        } else if inv.name.contains('.') {
            let mut entries = obj.to_vec();
            entries.push(("kind".to_string(), StrictJsonValue::Str(inv.name.clone())));
            ops_raw.push(StrictJsonValue::Object(entries).to_json_string());
        }
    }

    if reply.is_empty() {
        let trimmed = text_out.trim();
        if let Ok(StrictJsonValue::Object(t_obj)) = StrictJsonValue::parse(trimmed) {
            if let Some(r) = StrictJsonValue::get_str(&t_obj, "reply") {
                reply = r.to_string();
            }
        }
        if reply.is_empty() {
            reply = trimmed.to_string();
        }
    }

    let mut out = String::with_capacity(256 + reply.len());
    out.push_str("{\"reply\":");
    push_json_str(&mut out, &reply);
    out.push_str(",\"reasoning\":");
    push_json_str(&mut out, &reasoning);
    out.push_str(",\"operations\":[");
    out.push_str(&ops_raw.join(","));
    out.push_str("],\"locations\":[");
    out.push_str(&locs_raw.join(","));
    out.push_str("],\"toolCalls\":[");
    out.push_str(&read_calls_raw.join(","));
    out.push_str("]}");
    Ok(out)
}

/// JSON 문자열 리터럴 안의 짝 없는 UTF-16 서로게이트 이스케이프(`\uD800`..`\uDFFF`)만 `\uFFFD`로 치환한다.
/// 구문 손상·미완결 JSON은 그대로 남겨 `StrictJsonValue::parse`가 Fail-Closed 거부하게 한다.
fn sanitize_unpaired_surrogate_escapes(raw: &str) -> String {
    let bytes = raw.as_bytes();
    let mut out = String::with_capacity(raw.len());
    let mut i = 0usize;
    let mut in_str = false;
    while i < bytes.len() {
        let b = bytes[i];
        if !in_str {
            if b == b'"' {
                in_str = true;
            }
            let ch = raw[i..].chars().next().unwrap_or(' ');
            out.push(ch);
            i += ch.len_utf8();
            continue;
        }
        if b == b'"' {
            in_str = false;
            out.push('"');
            i += 1;
            continue;
        }
        if b == b'\\' && i + 1 < bytes.len() {
            if bytes[i + 1] == b'u' && i + 6 <= bytes.len() {
                if let Some(code) = parse_hex4(&bytes[i + 2..i + 6]) {
                    if (0xD800..=0xDBFF).contains(&code) {
                        if i + 12 <= bytes.len()
                            && bytes[i + 6] == b'\\'
                            && bytes[i + 7] == b'u'
                            && parse_hex4(&bytes[i + 8..i + 12])
                                .is_some_and(|lo| (0xDC00..=0xDFFF).contains(&lo))
                        {
                            out.push_str(&raw[i..i + 12]);
                            i += 12;
                            continue;
                        }
                        out.push_str("\\uFFFD");
                        i += 6;
                        continue;
                    }
                    if (0xDC00..=0xDFFF).contains(&code) {
                        out.push_str("\\uFFFD");
                        i += 6;
                        continue;
                    }
                }
            }
            out.push('\\');
            let next = raw[i + 1..].chars().next().unwrap_or(' ');
            out.push(next);
            i += 1 + next.len_utf8();
            continue;
        }
        let ch = raw[i..].chars().next().unwrap_or(' ');
        out.push(ch);
        i += ch.len_utf8();
    }
    out
}

fn parse_hex4(slice: &[u8]) -> Option<u16> {
    if slice.len() != 4 {
        return None;
    }
    let mut v = 0u16;
    for &b in slice {
        let d = match b {
            b'0'..=b'9' => u16::from(b - b'0'),
            b'a'..=b'f' => u16::from(b - b'a' + 10),
            b'A'..=b'F' => u16::from(b - b'A' + 10),
            _ => return None,
        };
        v = (v << 4) | d;
    }
    Some(v)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parsed_tool_arguments_skip_json_reparse_and_keep_validation() {
        let parsed = StrictJsonValue::parse(r#"{"kind":"doc.append","text":"한글"}"#).unwrap();
        let out = synthesize_completion_from_tools(
            String::new(),
            &[NativeToolInvocation {
                id: None,
                name: "doc.append".to_string(),
                arguments: NativeToolArguments::Parsed(parsed),
            }],
        )
        .unwrap();
        assert!(out.contains(r#""kind":"doc.append""#), "{out}");
        assert!(out.contains("한글"), "{out}");

        let bad = NativeToolInvocation {
            id: None,
            name: "doc.append".to_string(),
            arguments: NativeToolArguments::Json(r#"{"kind":"#.to_string()),
        };
        let err = synthesize_completion_from_tools(String::new(), &[bad]).unwrap_err();
        assert!(
            format!("{err:?}").contains("인자 JSON이 손상되었거나 불완전합니다"),
            "{err:?}"
        );

        let not_obj = NativeToolInvocation {
            id: None,
            name: "doc.append".to_string(),
            arguments: NativeToolArguments::Parsed(StrictJsonValue::Array(Vec::new())),
        };
        let err = synthesize_completion_from_tools(String::new(), &[not_obj]).unwrap_err();
        assert!(
            format!("{err:?}").contains("JSON 객체여야 합니다"),
            "{err:?}"
        );

        let raw_surrogate = NativeToolInvocation {
            id: None,
            name: "doc.append".to_string(),
            arguments: NativeToolArguments::Json(
                r#"{"kind":"doc.append","text":"\uD800"}"#.to_string(),
            ),
        };
        let out = synthesize_completion_from_tools(String::new(), &[raw_surrogate]).unwrap();
        assert!(out.contains("\\uFFFD") || out.contains('\u{FFFD}'), "{out}");
    }

    #[test]
    fn shared_read_tool_registry_json_exposes_the_same_specs() {
        let parsed: serde_json::Value =
            serde_json::from_str(&shared_read_tool_registry_json()).unwrap();
        assert_eq!(parsed["status"], "ok");
        let tools = parsed["tools"].as_array().unwrap();
        assert_eq!(tools.len(), SHARED_READ_TOOLS.len());
        for (tool, spec) in tools.iter().zip(SHARED_READ_TOOLS) {
            assert_eq!(tool["name"], spec.name);
            assert_eq!(tool["description"], spec.description);
            assert_eq!(
                tool["module"],
                format!("{:?}", spec.module).to_ascii_uppercase()
            );
            let expected: serde_json::Value = serde_json::from_str(spec.parameters_json).unwrap();
            assert_eq!(tool["inputSchema"], expected);
        }
    }
}
