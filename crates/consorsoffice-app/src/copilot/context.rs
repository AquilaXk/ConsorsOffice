//! 코파일럿 요청의 모듈별 문서 문맥(`context`) 및 선택 영역(`selection`) 예산 검증 파서.
//!
//! 코파일럿 요청의 문서 문맥(`context`)과 선택(`selection`) 해석. 모든 배열·문자열은 상한을 두고,
//! 넘으면 잘라 쓰지 않고 요청 전체를 거부한다.

use consorsoffice_formats::{ConsorsOfficeError, StrictJsonValue};

use super::types::{
    opt_scalar_string, opt_str, MAX_BASE_FIELDS, MAX_BASE_RECORDS, MAX_BASE_TABLES,
    MAX_BASE_TEXT_BYTES, MAX_BOARD_CONNECTORS, MAX_BOARD_NODES, MAX_BOARD_TEXT_BYTES,
    MAX_DOC_PARAGRAPHS, MAX_OUTLINE_SUMMARY_BYTES, MAX_SCHEMA_SUMMARY_BYTES, MAX_SHEET_CELLS,
    MAX_SLIDES, MAX_SLIDE_BULLETS, MAX_SLIDE_ELEMENTS, MAX_TEXT_CONTEXT_BYTES,
};

pub const MAX_MENTIONS: usize = 4;
pub const MAX_MENTION_KIND_BYTES: usize = 32;
pub const MAX_MENTION_LABEL_BYTES: usize = 128;
pub const MAX_MENTION_CONTENT_BYTES: usize = 4_096;
pub const MAX_MENTIONS_TOTAL_BYTES: usize = 16_384;
pub const MAX_REQUEST_IMAGES: usize = 4;
pub const MAX_IMAGE_BYTES: usize = 640 * 1024;
pub const MAX_TOTAL_IMAGE_BYTES: usize = 2 * 1024 * 1024;
pub const MAX_IMAGE_BASE64_BYTES: usize = 900 * 1024;
pub const MAX_IMAGE_LABEL_BYTES: usize = 128;
pub const MAX_PAGES_LOSS_ITEMS: usize = 16;
pub const MAX_PAGES_LOSS_ITEM_BYTES: usize = 128;

/// `@` 멘션으로 사용자가 첨부한 추가 문맥 항목(문서·선택·파일·표·개요·시트·슬라이드).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ContextMention {
    pub kind: String,
    pub label: String,
    pub content: String,
}

/// 사용자가 첨부했거나 현재 화면에서 캡처한 이미지 입력(검증된 Base64·MIME).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ImageInput {
    pub media_type: String,
    pub label: String,
    pub data: String,
}

/// 선택 영역이 가리키는 슬라이드 칸.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SlideField {
    Title,
    Body,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct SelectionContext {
    pub sheet: Option<String>,
    pub range: Option<String>,
    pub paragraph_index: Option<usize>,
    /// 선택이 걸친 마지막 문단(포함). 없으면 `paragraph_index` 한 문단이다.
    pub paragraph_end: Option<usize>,
    pub slide_index: Option<usize>,
    pub slide_field: Option<SlideField>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SheetCellInput {
    pub coord: String,
    pub raw: String,
    pub value: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SheetContext {
    pub name: String,
    pub cells: Vec<SheetCellInput>,
    pub sheet_tabs: Vec<String>,
    pub used_range: Option<String>,
    pub total_cells: Option<usize>,
    /// 대형 시트용 1.5 KiB 스키마·이상치 요약(원시 셀 덤프 대신 주입).
    pub schema_summary: Option<String>,
}

impl Default for SheetContext {
    fn default() -> Self {
        Self {
            name: "Sheet1".to_string(),
            cells: Vec::new(),
            sheet_tabs: Vec::new(),
            used_range: None,
            total_cells: None,
            schema_summary: None,
        }
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct DocContext {
    /// `Some("")`는 내용이 실제로 빈 문단, `None`은 창/절단으로 아직 싣지 않은 희소 슬롯이다.
    pub paragraphs: Vec<Option<String>>,
    pub selected_text: String,
    /// 문서에는 있지만 이 요청에 싣지 못한 문단 수(클라이언트가 알린다).
    pub omitted_paragraphs: usize,
    /// 문서 모드 변형(`Some("pages")`는 Pages `.pages` 문서 창).
    pub flavor: Option<String>,
    /// Pages 저장 시 제외될 것으로 감지된 현재 문서 항목 목록.
    pub pages_loss_items: Vec<String>,
    /// 대형 문서·한글용 구조·표·스타일 개요 요약(원시 본문 덤프 대체).
    pub outline_summary: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct SlideElementSummary {
    pub id: String,
    pub kind: String,
    pub x: i32,
    pub y: i32,
    pub w: u32,
    pub h: u32,
    pub text: String,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct SlideItem {
    pub title: String,
    pub bullets: Vec<String>,
    pub notes: String,
    pub layout: String,
    pub elements: Vec<SlideElementSummary>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct SlideContext {
    pub active_index: usize,
    pub anchor_index: Option<usize>,
    pub slides: Vec<SlideItem>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct PdfContext {
    pub text: String,
    pub page_count: usize,
    pub active_page: Option<usize>,
    pub anchor_page: Option<usize>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BaseField {
    pub name: String,
    pub kind: String,
}

/// BASE 테이블 하나: 필드 이름·유형과 앞쪽 레코드(필드 순서대로 표시 문자열).
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct BaseContext {
    pub tables: Vec<String>,
    pub table: String,
    pub fields: Vec<BaseField>,
    pub records: Vec<Vec<String>>,
    pub total_records: usize,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BoardNode {
    pub id: String,
    pub kind: String,
    pub text: String,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct BoardContext {
    pub nodes: Vec<BoardNode>,
    /// 연결선의 (시작 요소 ID, 끝 요소 ID).
    pub connectors: Vec<(String, String)>,
    pub total_nodes: usize,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct CopilotContext {
    pub sheet: Option<SheetContext>,
    pub doc: Option<DocContext>,
    pub slide: Option<SlideContext>,
    pub pdf: Option<PdfContext>,
    pub base: Option<BaseContext>,
    pub board: Option<BoardContext>,
}

fn bounded_text<'a>(
    obj: &'a [(String, StrictJsonValue)],
    key: &str,
    limit: usize,
    what: &str,
) -> Result<&'a str, ConsorsOfficeError> {
    let text = opt_str(obj, key)?.unwrap_or("");
    if text.len() > limit {
        return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
            "{what} 길이가 상한({limit} bytes)을 초과했습니다."
        )));
    }
    Ok(text)
}

fn bounded_array<'a>(
    obj: &'a [(String, StrictJsonValue)],
    key: &str,
    limit: usize,
    what: &str,
) -> Result<&'a [StrictJsonValue], ConsorsOfficeError> {
    match StrictJsonValue::get_field(obj, key) {
        None | Some(StrictJsonValue::Null) => Ok(&[]),
        Some(v) => {
            let items = v.as_array().ok_or_else(|| {
                ConsorsOfficeError::InvalidArgument(format!("'{what}'는 배열이어야 합니다."))
            })?;
            if items.len() > limit {
                return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                    "{what} 수({})가 상한({limit}개)을 초과했습니다.",
                    items.len()
                )));
            }
            Ok(items)
        }
    }
}

fn opt_usize_field(obj: &[(String, StrictJsonValue)], key: &str) -> Option<usize> {
    StrictJsonValue::get_field(obj, key)
        .and_then(StrictJsonValue::as_u64)
        .and_then(|v| usize::try_from(v).ok())
}

fn nested_object<'a>(
    obj: &'a [(String, StrictJsonValue)],
    key: &str,
) -> Result<Option<&'a [(String, StrictJsonValue)]>, ConsorsOfficeError> {
    match StrictJsonValue::get_field(obj, key) {
        None | Some(StrictJsonValue::Null) => Ok(None),
        Some(v) => v.as_object().map(Some).ok_or_else(|| {
            ConsorsOfficeError::InvalidArgument(format!("'context.{key}'는 객체여야 합니다."))
        }),
    }
}

fn parse_base_context(
    obj: &[(String, StrictJsonValue)],
) -> Result<BaseContext, ConsorsOfficeError> {
    let mut tables = Vec::new();
    for item in bounded_array(obj, "tables", MAX_BASE_TABLES, "context.base.tables")? {
        let name = item.as_str().ok_or_else(|| {
            ConsorsOfficeError::InvalidArgument("테이블 이름은 문자열이어야 합니다.".to_string())
        })?;
        if name.len() > MAX_BASE_TEXT_BYTES {
            return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                "테이블 이름이 상한을 초과했습니다.".to_string(),
            ));
        }
        tables.push(name.to_string());
    }
    let table = bounded_text(obj, "table", MAX_BASE_TEXT_BYTES, "테이블 이름")?.to_string();
    let mut fields = Vec::new();
    for item in bounded_array(obj, "fields", MAX_BASE_FIELDS, "context.base.fields")? {
        let f_obj = item.as_object().ok_or_else(|| {
            ConsorsOfficeError::InvalidArgument("BASE 필드 항목은 객체여야 합니다.".to_string())
        })?;
        fields.push(BaseField {
            name: bounded_text(f_obj, "name", MAX_BASE_TEXT_BYTES, "필드 이름")?.to_string(),
            kind: bounded_text(f_obj, "type", MAX_BASE_TEXT_BYTES, "필드 유형")?.to_string(),
        });
    }
    let mut records = Vec::new();
    for item in bounded_array(obj, "records", MAX_BASE_RECORDS, "context.base.records")? {
        let cells = item.as_array().ok_or_else(|| {
            ConsorsOfficeError::InvalidArgument("BASE 레코드는 배열이어야 합니다.".to_string())
        })?;
        if cells.len() > MAX_BASE_FIELDS {
            return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                "BASE 레코드의 칸 수가 상한을 초과했습니다.".to_string(),
            ));
        }
        let mut row = Vec::with_capacity(cells.len());
        for cell in cells {
            let text = cell.to_scalar_string().ok_or_else(|| {
                ConsorsOfficeError::InvalidArgument("BASE 칸은 스칼라 값이어야 합니다.".to_string())
            })?;
            if text.len() > MAX_BASE_TEXT_BYTES {
                return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                    "BASE 칸 문자열이 상한을 초과했습니다.".to_string(),
                ));
            }
            row.push(text);
        }
        records.push(row);
    }
    let total_records = opt_usize_field(obj, "totalRecords").unwrap_or(records.len());
    Ok(BaseContext {
        tables,
        table,
        fields,
        records,
        total_records,
    })
}

fn parse_board_context(
    obj: &[(String, StrictJsonValue)],
) -> Result<BoardContext, ConsorsOfficeError> {
    let mut nodes = Vec::new();
    for item in bounded_array(obj, "nodes", MAX_BOARD_NODES, "context.board.nodes")? {
        let n_obj = item.as_object().ok_or_else(|| {
            ConsorsOfficeError::InvalidArgument("BOARD 요소는 객체여야 합니다.".to_string())
        })?;
        nodes.push(BoardNode {
            id: bounded_text(n_obj, "id", MAX_BOARD_TEXT_BYTES, "요소 ID")?.to_string(),
            kind: bounded_text(n_obj, "kind", MAX_BOARD_TEXT_BYTES, "요소 종류")?.to_string(),
            text: bounded_text(n_obj, "text", MAX_BOARD_TEXT_BYTES, "요소 글")?.to_string(),
        });
    }
    let mut connectors = Vec::new();
    for item in bounded_array(
        obj,
        "connectors",
        MAX_BOARD_CONNECTORS,
        "context.board.connectors",
    )? {
        let c_obj = item.as_object().ok_or_else(|| {
            ConsorsOfficeError::InvalidArgument("BOARD 연결선은 객체여야 합니다.".to_string())
        })?;
        connectors.push((
            bounded_text(c_obj, "from", MAX_BOARD_TEXT_BYTES, "연결선 시작")?.to_string(),
            bounded_text(c_obj, "to", MAX_BOARD_TEXT_BYTES, "연결선 끝")?.to_string(),
        ));
    }
    let total_nodes = opt_usize_field(obj, "totalNodes").unwrap_or(nodes.len());
    Ok(BoardContext {
        nodes,
        connectors,
        total_nodes,
    })
}

pub(super) fn parse_selection(
    entries: &[(String, StrictJsonValue)],
) -> Result<SelectionContext, ConsorsOfficeError> {
    let Some(val) = StrictJsonValue::get_field(entries, "selection") else {
        return Ok(SelectionContext::default());
    };
    if matches!(val, StrictJsonValue::Null) {
        return Ok(SelectionContext::default());
    }
    if let Some(raw_str) = val.as_str() {
        let trimmed = raw_str.trim();
        if trimmed.len() > 100 {
            return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                "선택 범위 문자열이 너무 깁니다.".to_string(),
            ));
        }
        return Ok(SelectionContext {
            range: (!trimmed.is_empty()).then(|| trimmed.to_string()),
            ..SelectionContext::default()
        });
    }
    let obj = val.as_object().ok_or_else(|| {
        ConsorsOfficeError::InvalidArgument("'selection' 필드는 객체여야 합니다.".to_string())
    })?;
    let sheet = opt_str(obj, "sheet")?
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string);
    let range = opt_str(obj, "range")?
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string);
    if range.as_ref().is_some_and(|r| r.len() > 100) {
        return Err(ConsorsOfficeError::ResourceBudgetExceeded(
            "선택 범위 문자열이 너무 깁니다.".to_string(),
        ));
    }
    let slide_field = match opt_str(obj, "slideField")?.map(str::trim) {
        None | Some("") => None,
        Some("title") => Some(SlideField::Title),
        Some("body") => Some(SlideField::Body),
        Some(_) => {
            return Err(ConsorsOfficeError::InvalidArgument(
                "'selection.slideField'는 title 또는 body여야 합니다.".to_string(),
            ))
        }
    };
    Ok(SelectionContext {
        sheet,
        range,
        paragraph_index: opt_usize_field(obj, "paragraphIndex"),
        paragraph_end: opt_usize_field(obj, "paragraphEnd"),
        slide_index: opt_usize_field(obj, "slideIndex"),
        slide_field,
    })
}

pub(super) fn parse_context(
    entries: &[(String, StrictJsonValue)],
) -> Result<CopilotContext, ConsorsOfficeError> {
    let Some(val) = StrictJsonValue::get_field(entries, "context") else {
        return Ok(CopilotContext::default());
    };
    if matches!(val, StrictJsonValue::Null) {
        return Ok(CopilotContext::default());
    }
    let obj = val.as_object().ok_or_else(|| {
        ConsorsOfficeError::InvalidArgument("'context' 필드는 객체여야 합니다.".to_string())
    })?;

    let sheet = if let Some(s_val) = StrictJsonValue::get_field(obj, "sheet") {
        if matches!(s_val, StrictJsonValue::Null) {
            None
        } else {
            let s_obj = s_val.as_object().ok_or_else(|| {
                ConsorsOfficeError::InvalidArgument(
                    "'context.sheet'는 객체여야 합니다.".to_string(),
                )
            })?;
            let name = opt_str(s_obj, "name")?
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or("Sheet1")
                .to_string();
            let cells = parse_sheet_cells(s_obj)?;
            let mut sheet_tabs = Vec::new();
            for tab_val in bounded_array(
                s_obj,
                if StrictJsonValue::get_field(s_obj, "tabs").is_some() {
                    "tabs"
                } else {
                    "sheets"
                },
                MAX_BASE_TABLES,
                "context.sheet.tabs",
            )? {
                let s = tab_val.as_str().ok_or_else(|| {
                    ConsorsOfficeError::InvalidArgument(
                        "'context.sheet.tabs' 항목은 문자열이어야 합니다.".to_string(),
                    )
                })?;
                if s.len() > 128 {
                    return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                        "시트 탭 이름 길이가 상한(128 bytes)을 초과했습니다.".to_string(),
                    ));
                }
                if !s.trim().is_empty() {
                    sheet_tabs.push(s.trim().to_string());
                }
            }
            let used_range = opt_str(s_obj, "usedRange")?
                .map(str::trim)
                .filter(|s| !s.is_empty() && s.len() <= 64)
                .map(ToString::to_string);
            let total_cells = opt_usize_field(s_obj, "totalCells");
            let schema_summary = parse_optional_summary_field(
                s_obj,
                "schemaSummary",
                MAX_SCHEMA_SUMMARY_BYTES,
                "시트 스키마 요약",
            )?;
            Some(SheetContext {
                name,
                cells,
                sheet_tabs,
                used_range,
                total_cells,
                schema_summary,
            })
        }
    } else {
        None
    };

    let doc = if let Some(d_val) = StrictJsonValue::get_field(obj, "doc") {
        if matches!(d_val, StrictJsonValue::Null) {
            None
        } else {
            let d_obj = d_val.as_object().ok_or_else(|| {
                ConsorsOfficeError::InvalidArgument("'context.doc'는 객체여야 합니다.".to_string())
            })?;
            Some(parse_doc_context(d_obj)?)
        }
    } else {
        None
    };

    let slide = if let Some(sl_val) = StrictJsonValue::get_field(obj, "slide") {
        if matches!(sl_val, StrictJsonValue::Null) {
            None
        } else {
            let sl_obj = sl_val.as_object().ok_or_else(|| {
                ConsorsOfficeError::InvalidArgument(
                    "'context.slide'는 객체여야 합니다.".to_string(),
                )
            })?;
            Some(parse_slide_context(sl_obj)?)
        }
    } else {
        None
    };

    let pdf = if let Some(p_val) = StrictJsonValue::get_field(obj, "pdf") {
        if matches!(p_val, StrictJsonValue::Null) {
            None
        } else {
            let p_obj = p_val.as_object().ok_or_else(|| {
                ConsorsOfficeError::InvalidArgument("'context.pdf'는 객체여야 합니다.".to_string())
            })?;
            let text = opt_str(p_obj, "text")?.unwrap_or("").to_string();
            if text.len() > MAX_TEXT_CONTEXT_BYTES {
                return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                    "PDF 추출 텍스트 크기가 상한을 초과했습니다.".to_string(),
                ));
            }
            let page_count = StrictJsonValue::get_field(p_obj, "pageCount")
                .and_then(StrictJsonValue::as_u64)
                .and_then(|v| usize::try_from(v).ok())
                .unwrap_or(0);
            let active_page = opt_usize_field(p_obj, "activePage").filter(|&p| p >= 1);
            let anchor_page = opt_usize_field(p_obj, "anchorPage").filter(|&p| p >= 1);
            Some(PdfContext {
                text,
                page_count,
                active_page,
                anchor_page,
            })
        }
    } else {
        None
    };

    let base = nested_object(obj, "base")?
        .map(parse_base_context)
        .transpose()?;
    let board = nested_object(obj, "board")?
        .map(parse_board_context)
        .transpose()?;

    Ok(CopilotContext {
        sheet,
        doc,
        slide,
        pdf,
        base,
        board,
    })
}

fn parse_sheet_cells(
    obj: &[(String, StrictJsonValue)],
) -> Result<Vec<SheetCellInput>, ConsorsOfficeError> {
    let Some(cells_val) = StrictJsonValue::get_field(obj, "cells") else {
        return Ok(Vec::new());
    };
    if matches!(cells_val, StrictJsonValue::Null) {
        return Ok(Vec::new());
    }
    let items = cells_val.as_array().ok_or_else(|| {
        ConsorsOfficeError::InvalidArgument("'sheet.cells'는 배열이어야 합니다.".to_string())
    })?;
    if items.len() > MAX_SHEET_CELLS {
        return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
            "시트 셀 수({})가 상한({MAX_SHEET_CELLS}개)을 초과했습니다.",
            items.len()
        )));
    }
    let mut out = Vec::with_capacity(items.len());
    for item in items {
        let cell_obj = item.as_object().ok_or_else(|| {
            ConsorsOfficeError::InvalidArgument("시트 셀 항목은 객체여야 합니다.".to_string())
        })?;
        let coord = match opt_str(cell_obj, "coord")? {
            Some(c) => c,
            None => match opt_str(cell_obj, "cell")? {
                Some(c) => c,
                None => opt_str(cell_obj, "ref")?.unwrap_or(""),
            },
        }
        .trim()
        .to_string();
        if coord.is_empty() {
            continue;
        }
        let raw = opt_scalar_string(cell_obj, "raw")?;
        let value = opt_scalar_string(cell_obj, "value")?;
        out.push(SheetCellInput { coord, raw, value });
    }
    Ok(out)
}

fn parse_doc_context(obj: &[(String, StrictJsonValue)]) -> Result<DocContext, ConsorsOfficeError> {
    let mut total_bytes = 0usize;
    let paragraphs = match StrictJsonValue::get_field(obj, "paragraphs") {
        None | Some(StrictJsonValue::Null) => Vec::new(),
        Some(v) => {
            let items = v.as_array().ok_or_else(|| {
                ConsorsOfficeError::InvalidArgument(
                    "'doc.paragraphs'는 배열이어야 합니다.".to_string(),
                )
            })?;
            if items.len() > MAX_DOC_PARAGRAPHS {
                return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                    "문서 문단 수({})가 상한({MAX_DOC_PARAGRAPHS}개)을 초과했습니다.",
                    items.len()
                )));
            }
            let mut out = Vec::with_capacity(items.len());
            for item in items {
                match item {
                    StrictJsonValue::Null => out.push(None),
                    StrictJsonValue::Str(s) => {
                        total_bytes = total_bytes.saturating_add(s.len());
                        if total_bytes > MAX_TEXT_CONTEXT_BYTES {
                            return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                                "문서 문단 총 크기가 상한을 초과했습니다.".to_string(),
                            ));
                        }
                        out.push(Some(s.clone()));
                    }
                    _ => {
                        return Err(ConsorsOfficeError::InvalidArgument(
                            "'doc.paragraphs' 항목은 문자열 또는 null이어야 합니다.".to_string(),
                        ));
                    }
                }
            }
            out
        }
    };
    let selected_text = opt_str(obj, "selectedText")?.unwrap_or("").to_string();
    if total_bytes.saturating_add(selected_text.len()) > MAX_TEXT_CONTEXT_BYTES {
        return Err(ConsorsOfficeError::ResourceBudgetExceeded(
            "문서 선택 텍스트 크기가 상한을 초과했습니다.".to_string(),
        ));
    }
    let flavor = match opt_str(obj, "flavor")?.map(str::trim) {
        None | Some("") | Some("word") => None,
        Some("pages") => Some("pages".to_string()),
        Some(other) if other.len() > 32 => {
            return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                "문서 모드 문자열이 상한(32 bytes)을 초과했습니다.".to_string(),
            ));
        }
        Some(other) => {
            return Err(ConsorsOfficeError::InvalidArgument(format!(
                "지원하지 않는 문서 모드입니다: {other}"
            )));
        }
    };
    let mut pages_loss_items = Vec::new();
    for item in bounded_array(
        obj,
        "pagesLossItems",
        MAX_PAGES_LOSS_ITEMS,
        "context.doc.pagesLossItems",
    )? {
        let s = item.as_str().ok_or_else(|| {
            ConsorsOfficeError::InvalidArgument(
                "'context.doc.pagesLossItems' 항목은 문자열이어야 합니다.".to_string(),
            )
        })?;
        let cleaned = sanitize_single_line_label(s);
        if s.trim().len() > MAX_PAGES_LOSS_ITEM_BYTES {
            return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                "Pages 손실 항목 문자열이 상한을 초과했습니다.".to_string(),
            ));
        }
        if !cleaned.is_empty() {
            pages_loss_items.push(cleaned);
        }
    }
    let outline_summary = parse_optional_summary_field(
        obj,
        "outlineSummary",
        MAX_OUTLINE_SUMMARY_BYTES,
        "문서 개요 요약",
    )?;
    Ok(DocContext {
        paragraphs,
        selected_text,
        omitted_paragraphs: opt_usize_field(obj, "omittedParagraphs").unwrap_or(0),
        flavor,
        pages_loss_items,
        outline_summary,
    })
}

fn parse_optional_summary_field(
    obj: &[(String, StrictJsonValue)],
    key: &str,
    max_bytes: usize,
    what: &str,
) -> Result<Option<String>, ConsorsOfficeError> {
    let Some(val) = StrictJsonValue::get_field(obj, key) else {
        return Ok(None);
    };
    if matches!(val, StrictJsonValue::Null) {
        return Ok(None);
    }
    let raw = match val {
        StrictJsonValue::Str(s) => s.trim().to_string(),
        StrictJsonValue::Object(_) => val.to_json_string(),
        _ => {
            return Err(ConsorsOfficeError::InvalidArgument(format!(
                "'{key}'는 문자열 또는 JSON 객체여야 합니다."
            )));
        }
    };
    if raw.len() > max_bytes {
        return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
            "{what} 크기({} bytes)가 상한({max_bytes} bytes)을 초과했습니다.",
            raw.len()
        )));
    }
    Ok((!raw.is_empty()).then_some(raw))
}

fn sanitize_single_line_label(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    let mut prev_space = true;
    for ch in raw.chars() {
        if ch.is_control() || ch.is_whitespace() {
            if !prev_space {
                out.push(' ');
                prev_space = true;
            }
        } else {
            out.push(ch);
            prev_space = false;
        }
    }
    if out.ends_with(' ') {
        out.pop();
    }
    out
}

pub(super) fn parse_mentions(
    entries: &[(String, StrictJsonValue)],
) -> Result<Vec<ContextMention>, ConsorsOfficeError> {
    let items = bounded_array(entries, "mentions", MAX_MENTIONS, "mentions")?;
    let mut out = Vec::with_capacity(items.len());
    let mut total_bytes = 0usize;
    for item in items {
        let obj = item.as_object().ok_or_else(|| {
            ConsorsOfficeError::InvalidArgument("'mentions' 항목은 객체여야 합니다.".to_string())
        })?;
        let kind = bounded_text(obj, "kind", MAX_MENTION_KIND_BYTES, "멘션 종류")?
            .trim()
            .to_ascii_lowercase();
        if !matches!(
            kind.as_str(),
            "doc" | "selection" | "file" | "table" | "heading" | "sheet" | "slide"
        ) {
            return Err(ConsorsOfficeError::InvalidArgument(format!(
                "지원하지 않는 멘션 종류입니다: {kind}"
            )));
        }
        let raw_label = bounded_text(obj, "label", MAX_MENTION_LABEL_BYTES, "멘션 이름")?;
        let label = sanitize_single_line_label(raw_label);
        if label.is_empty() {
            return Err(ConsorsOfficeError::InvalidArgument(
                "멘션 이름은 비어 있을 수 없습니다.".to_string(),
            ));
        }
        let content =
            bounded_text(obj, "content", MAX_MENTION_CONTENT_BYTES, "멘션 내용")?.to_string();
        total_bytes = total_bytes
            .saturating_add(kind.len())
            .saturating_add(label.len())
            .saturating_add(content.len());
        if total_bytes > MAX_MENTIONS_TOTAL_BYTES {
            return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                "멘션 총 크기가 상한({MAX_MENTIONS_TOTAL_BYTES} bytes)을 초과했습니다."
            )));
        }
        out.push(ContextMention {
            kind,
            label,
            content,
        });
    }
    Ok(out)
}

fn parse_slide_context(
    obj: &[(String, StrictJsonValue)],
) -> Result<SlideContext, ConsorsOfficeError> {
    let active_index = StrictJsonValue::get_field(obj, "activeIndex")
        .and_then(StrictJsonValue::as_u64)
        .and_then(|v| usize::try_from(v).ok())
        .unwrap_or(0);
    let anchor_index = opt_usize_field(obj, "anchorIndex");
    let slides = match StrictJsonValue::get_field(obj, "slides") {
        None | Some(StrictJsonValue::Null) => Vec::new(),
        Some(v) => {
            let items = v.as_array().ok_or_else(|| {
                ConsorsOfficeError::InvalidArgument(
                    "'slide.slides'는 배열이어야 합니다.".to_string(),
                )
            })?;
            if items.len() > MAX_SLIDES {
                return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                    "슬라이드 수({})가 상한({MAX_SLIDES}개)을 초과했습니다.",
                    items.len()
                )));
            }
            let mut out = Vec::with_capacity(items.len());
            for item in items {
                let s_obj = item.as_object().ok_or_else(|| {
                    ConsorsOfficeError::InvalidArgument(
                        "슬라이드 항목은 객체여야 합니다.".to_string(),
                    )
                })?;
                let title = opt_str(s_obj, "title")?.unwrap_or("").to_string();
                let notes = opt_str(s_obj, "notes")?.unwrap_or("").to_string();
                let layout = bounded_text(s_obj, "layout", 64, "슬라이드 레이아웃")?.to_string();
                let bullets = match StrictJsonValue::get_field(s_obj, "bullets") {
                    None | Some(StrictJsonValue::Null) => opt_str(s_obj, "body")?
                        .unwrap_or("")
                        .lines()
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .take(MAX_SLIDE_BULLETS)
                        .map(ToString::to_string)
                        .collect(),
                    Some(bv) => {
                        let arr = bv.as_array().ok_or_else(|| {
                            ConsorsOfficeError::InvalidArgument(
                                "'slide.bullets'는 문자열 배열이어야 합니다.".to_string(),
                            )
                        })?;
                        if arr.len() > MAX_SLIDE_BULLETS {
                            return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                                "슬라이드 글머리 기호 수가 상한을 초과했습니다.".to_string(),
                            ));
                        }
                        let mut bs = Vec::with_capacity(arr.len());
                        for b in arr {
                            let s = b.as_str().ok_or_else(|| {
                                ConsorsOfficeError::InvalidArgument(
                                    "'slide.bullets' 항목은 문자열이어야 합니다.".to_string(),
                                )
                            })?;
                            bs.push(s.to_string());
                        }
                        bs
                    }
                };
                let mut elements = Vec::new();
                for el_val in bounded_array(
                    s_obj,
                    "elements",
                    MAX_SLIDE_ELEMENTS,
                    "context.slide.elements",
                )? {
                    let el_obj = el_val.as_object().ok_or_else(|| {
                        ConsorsOfficeError::InvalidArgument(
                            "슬라이드 개체 항목은 객체여야 합니다.".to_string(),
                        )
                    })?;
                    let num_f64 = |key: &str| match StrictJsonValue::get_field(el_obj, key) {
                        Some(StrictJsonValue::Number(s)) => {
                            s.parse::<f64>().ok().filter(|v| v.is_finite())
                        }
                        _ => None,
                    };
                    let x = num_f64("x").map_or(0, |v| v.round().clamp(-10_000.0, 10_000.0) as i32);
                    let y = num_f64("y").map_or(0, |v| v.round().clamp(-10_000.0, 10_000.0) as i32);
                    let w = num_f64("w")
                        .filter(|v| *v >= 0.0)
                        .map_or(0, |v| v.round().clamp(0.0, 10_000.0) as u32);
                    let h = num_f64("h")
                        .filter(|v| *v >= 0.0)
                        .map_or(0, |v| v.round().clamp(0.0, 10_000.0) as u32);
                    elements.push(SlideElementSummary {
                        id: bounded_text(el_obj, "id", 128, "개체 ID")?.to_string(),
                        kind: bounded_text(el_obj, "kind", 64, "개체 종류")?.to_string(),
                        x,
                        y,
                        w,
                        h,
                        text: bounded_text(el_obj, "text", 2_048, "개체 텍스트")?.to_string(),
                    });
                }
                out.push(SlideItem {
                    title,
                    bullets,
                    notes,
                    layout,
                    elements,
                });
            }
            out
        }
    };
    Ok(SlideContext {
        active_index,
        anchor_index,
        slides,
    })
}

fn image_magic_matches(media_type: &str, bytes: &[u8]) -> bool {
    match media_type {
        "image/png" => bytes.starts_with(&[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A]),
        "image/jpeg" => bytes.starts_with(&[0xFF, 0xD8, 0xFF]),
        "image/gif" => bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a"),
        "image/webp" => bytes.len() >= 12 && bytes.starts_with(b"RIFF") && &bytes[8..12] == b"WEBP",
        _ => false,
    }
}

pub(super) fn parse_images(
    entries: &[(String, StrictJsonValue)],
) -> Result<Vec<ImageInput>, ConsorsOfficeError> {
    let items = bounded_array(entries, "images", MAX_REQUEST_IMAGES, "images")?;
    let mut out = Vec::with_capacity(items.len());
    let mut total_bytes = 0usize;
    for item in items {
        let obj = item.as_object().ok_or_else(|| {
            ConsorsOfficeError::InvalidArgument("'images' 항목은 객체여야 합니다.".to_string())
        })?;
        let media_type = bounded_text(obj, "mediaType", 32, "이미지 형식")?
            .trim()
            .to_ascii_lowercase();
        if !matches!(
            media_type.as_str(),
            "image/png" | "image/jpeg" | "image/webp" | "image/gif"
        ) {
            return Err(ConsorsOfficeError::InvalidArgument(format!(
                "지원하지 않는 이미지 형식입니다: {media_type}"
            )));
        }
        let raw_label = bounded_text(obj, "label", MAX_IMAGE_LABEL_BYTES, "이미지 이름")?;
        let label = sanitize_single_line_label(raw_label);
        let label = if label.is_empty() {
            "이미지".to_string()
        } else {
            label
        };
        let raw_data = bounded_text(obj, "data", MAX_IMAGE_BASE64_BYTES, "이미지 데이터")?;
        let data = raw_data.trim();
        if data.is_empty()
            || !data
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'+' | b'/' | b'='))
        {
            return Err(ConsorsOfficeError::InvalidArgument(
                "이미지 데이터가 올바른 Base64가 아닙니다.".to_string(),
            ));
        }
        let bytes = crate::ConsorsOfficeIpcRouter::decode_base64(data).ok_or_else(|| {
            ConsorsOfficeError::InvalidArgument(
                "이미지 데이터가 올바른 Base64가 아닙니다.".to_string(),
            )
        })?;
        if bytes.is_empty() || bytes.len() > MAX_IMAGE_BYTES {
            return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                "이미지 크기가 상한({MAX_IMAGE_BYTES} bytes)을 초과했습니다."
            )));
        }
        if !image_magic_matches(&media_type, &bytes) {
            return Err(ConsorsOfficeError::InvalidArgument(
                "이미지 형식과 실제 파일 내용이 일치하지 않습니다.".to_string(),
            ));
        }
        total_bytes = total_bytes.saturating_add(bytes.len());
        if total_bytes > MAX_TOTAL_IMAGE_BYTES {
            return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                "첨부 이미지 총 크기가 상한({MAX_TOTAL_IMAGE_BYTES} bytes)을 초과했습니다."
            )));
        }
        out.push(ImageInput {
            media_type,
            label,
            data: data.to_string(),
        });
    }
    Ok(out)
}

/// Maximum recursion depth for [`trace_sheet_dependencies`] (Fail-Closed cycle/depth guard).
pub const MAX_DEPENDENCY_TRACE_DEPTH: usize = 16;

/// Result of tracing formula precedents and dependents for a target cell.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SheetDependencyTrace {
    pub cell: String,
    pub precedents: Vec<String>,
    pub dependents: Vec<String>,
    pub cycle_detected: bool,
    pub max_depth_reached: bool,
}

fn extract_a1_refs_from_formula(formula: &str) -> Vec<String> {
    let trimmed = formula.trim();
    if !trimmed.starts_with('=') {
        return Vec::new();
    }
    let expr = &trimmed[1..];
    let bytes = expr.as_bytes();
    let mut refs = Vec::new();
    let mut in_dq = false;
    let mut i = 0usize;
    while i < bytes.len() {
        let b = bytes[i];
        if b == b'"' {
            in_dq = !in_dq;
            i += 1;
            continue;
        }
        if !in_dq && (b.is_ascii_alphabetic() || b == b'$') {
            let start = i;
            if bytes[i] == b'$' {
                i += 1;
            }
            let col_start = i;
            while i < bytes.len() && bytes[i].is_ascii_alphabetic() && i - col_start < 3 {
                i += 1;
            }
            let col_end = i;
            if i < bytes.len() && bytes[i] == b'$' {
                i += 1;
            }
            let row_start = i;
            while i < bytes.len() && bytes[i].is_ascii_digit() && i - row_start < 7 {
                i += 1;
            }
            let row_end = i;
            let next_is_paren = i < bytes.len() && bytes[i] == b'(';
            let next_is_ident =
                i < bytes.len() && (bytes[i].is_ascii_alphanumeric() || bytes[i] == b'_');
            let prev_ok = start == 0
                || !(bytes[start - 1].is_ascii_alphanumeric() || bytes[start - 1] == b'_');
            if prev_ok
                && !next_is_paren
                && !next_is_ident
                && col_end > col_start
                && row_end > row_start
            {
                let mut coord =
                    String::with_capacity((col_end - col_start) + (row_end - row_start));
                for &ch in &bytes[col_start..col_end] {
                    coord.push(char::from(ch.to_ascii_uppercase()));
                }
                for &ch in &bytes[row_start..row_end] {
                    coord.push(char::from(ch));
                }
                if consorsoffice_formats::sheet_engine::PackedCellCoordinate::parse_a1(&coord)
                    .is_ok()
                    && !refs.iter().any(|r| r == &coord)
                {
                    refs.push(coord);
                }
            }
            continue;
        }
        i += 1;
    }
    refs
}

/// Traces formula precedents and dependents for `target_cell` from `(coord, raw)` cell pairs,
/// guarding against circular references (`A1=B1`, `B1=A1`) and enforcing `MAX_DEPENDENCY_TRACE_DEPTH`.
pub fn trace_sheet_dependencies(
    cells: &[(String, String)],
    target_cell: &str,
    max_depth: usize,
) -> SheetDependencyTrace {
    let target = target_cell.trim().to_ascii_uppercase();
    let cap_depth = max_depth.clamp(1, MAX_DEPENDENCY_TRACE_DEPTH);

    let mut direct_prec: std::collections::HashMap<String, Vec<String>> =
        std::collections::HashMap::new();
    let mut direct_dep: std::collections::HashMap<String, Vec<String>> =
        std::collections::HashMap::new();
    for (coord, raw) in cells {
        let key = coord.trim().to_ascii_uppercase();
        let refs = extract_a1_refs_from_formula(raw);
        for r in &refs {
            direct_dep.entry(r.clone()).or_default().push(key.clone());
        }
        if !refs.is_empty() {
            direct_prec.insert(key, refs);
        }
    }

    let walk = |adj: &std::collections::HashMap<String, Vec<String>>| -> (Vec<String>, bool, bool) {
        let mut visited: std::collections::BTreeSet<String> = std::collections::BTreeSet::new();
        let mut out: Vec<String> = Vec::new();
        let mut queue: std::collections::VecDeque<(String, usize)> =
            std::collections::VecDeque::new();
        let mut cycle = false;
        let mut depth_hit = false;
        queue.push_back((target.clone(), 0));
        while let Some((cur, depth)) = queue.pop_front() {
            if let Some(neighbors) = adj.get(&cur) {
                for next in neighbors {
                    if next == &target {
                        cycle = true;
                        continue;
                    }
                    if !visited.insert(next.clone()) {
                        cycle = true;
                        continue;
                    }
                    out.push(next.clone());
                    if depth + 1 >= cap_depth {
                        depth_hit = true;
                    } else {
                        queue.push_back((next.clone(), depth + 1));
                    }
                }
            }
        }
        (out, cycle, depth_hit)
    };

    let (precedents, c1, d1) = walk(&direct_prec);
    let (dependents, c2, d2) = walk(&direct_dep);
    SheetDependencyTrace {
        cell: target,
        precedents,
        dependents,
        cycle_detected: c1 || c2,
        max_depth_reached: d1 || d2,
    }
}
