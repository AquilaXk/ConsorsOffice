//! 코파일럿 모델이 반환한 문서·시트·슬라이드·한글·BASE·보드 연산 및 위치 목록 모듈 경계 검증기.
//!
//! 모델이 돌려준 `operations`·`locations`·`toolCalls`를 검사한다. 요청 모듈(`req.module`)과 일치하지 않는
//! 교차 모듈 작업과 형식·범위·개수 위반 작업은 즉시 버리고 `droppedOperations`에 센다.

use consorsoffice_formats::StrictJsonValue;

use super::context::SlideField;
use super::op_reasons::{
    diagnose_dropped_op, effective_doc_para_count, effective_doc_para_text, effective_slide_count,
    push_reason, too_many_ops_reason,
};
pub use super::operations_ext::validate_tool_calls;
use super::operations_ext::{
    opt_clean_str, opt_coord_i32, opt_dim_u32, opt_hex, opt_usize, parse_slide_element,
    parse_slide_elements_opt, parse_slide_layout, parse_slide_transition,
    validate_base_or_board_op, validate_extended_sheet_op, MAX_SLIDE_TEXT_BYTES,
};
use super::types::{
    is_valid_a1_coord, is_valid_hex_color, is_valid_range_ref, parse_bounded_range, ChartLegend,
    ChartType, CopilotCommand, CopilotLocation, CopilotModule, CopilotOperation, CopilotRunRequest,
    DocBlock, DocCharFormat, DocParaFormat, DocReplacement, DocTableOperation, SheetWriteCell,
    MAX_CHART_HEIGHT, MAX_CHART_SERIES, MAX_CHART_TITLE_CHARS, MAX_CHART_WIDTH,
    MAX_DOC_APPEND_BLOCKS, MAX_DOC_TABLE_COLS, MAX_DOC_TABLE_ROWS, MAX_LLM_LOCATIONS,
    MAX_LLM_OPERATIONS, MAX_PROMPT_CONTEXT_BYTES, MAX_SHEET_WRITE_CELLS,
    MAX_SINGLE_OPERATION_BYTES, MAX_SLIDES, MAX_SLIDE_BULLETS, MAX_TABLE_PATCH_BYTES,
    MAX_TABLE_PATCH_CELLS, MAX_TABLE_PATCH_ROWS, MIN_CHART_HEIGHT, MIN_CHART_WIDTH,
};

const MAX_PDF_MARKUP_CHARS: usize = 200;
const MAX_PDF_OVERLAY_CHARS: usize = 100;

fn clean_pdf_text(raw: &str, max_chars: usize) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.chars().count() > max_chars || trimmed.chars().any(char::is_control) {
        return None;
    }
    Some(trimmed.to_string())
}

fn opt_pdf_str<'a>(obj: &'a [(String, StrictJsonValue)], key: &str) -> Option<Option<&'a str>> {
    match StrictJsonValue::get_field(obj, key) {
        None | Some(StrictJsonValue::Null) => Some(None),
        Some(StrictJsonValue::Str(s)) => Some(Some(s.as_str())),
        Some(_) => None,
    }
}

/// 검사를 통과한 작업과 버린 작업 수·사유.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct ValidatedOperations {
    pub operations: Vec<CopilotOperation>,
    pub dropped: usize,
    pub dropped_reasons: Vec<String>,
}

pub fn validate_operations(
    req: &CopilotRunRequest,
    items: &[StrictJsonValue],
) -> ValidatedOperations {
    let mut known_slides = effective_slide_count(req);
    let effective_taint = super::taint::SessionTaint::derive_effective(req);
    let allowed_urls = super::taint::extract_allowed_urls(req);
    let mut accepted: Vec<CopilotOperation> = Vec::new();
    let mut dropped_reasons: Vec<String> = Vec::new();
    for (idx, item) in items.iter().enumerate() {
        if idx >= MAX_LLM_OPERATIONS {
            push_reason(&mut dropped_reasons, too_many_ops_reason(items.len()));
            break;
        }
        let Some(obj) = item.as_object() else {
            push_reason(
                &mut dropped_reasons,
                format!("연산 [{idx}]: JSON 객체가 아닙니다."),
            );
            continue;
        };
        if estimate_json_value_bytes(item, MAX_SINGLE_OPERATION_BYTES) > MAX_SINGLE_OPERATION_BYTES
        {
            push_reason(
                &mut dropped_reasons,
                format!(
                    "연산 [{idx}]: 개별 연산 크기가 허용 상한({} KiB)을 초과했습니다.",
                    MAX_SINGLE_OPERATION_BYTES / 1024
                ),
            );
            continue;
        }
        let mut security_reason: Option<String> = None;
        if let Some(op) = validate_single_operation(
            req,
            obj,
            known_slides,
            &allowed_urls,
            effective_taint,
            &mut security_reason,
        ) {
            match &op {
                CopilotOperation::SlideAdd { .. } => {
                    if let Some(n) = &mut known_slides {
                        *n = (*n + 1).min(MAX_SLIDES);
                    }
                }
                CopilotOperation::SlideDelete { .. } => {
                    if let Some(n) = &mut known_slides {
                        *n = n.saturating_sub(1);
                    }
                }
                _ => {}
            }
            accepted.push(op);
        } else if let Some(sec_msg) = security_reason {
            push_reason(&mut dropped_reasons, sec_msg);
        } else {
            let kind = StrictJsonValue::get_str(obj, "kind")
                .or_else(|| StrictJsonValue::get_str(obj, "op"))
                .map(str::trim)
                .unwrap_or("");
            let op_matches = op_matches_module(kind, req.module);
            let reason = diagnose_dropped_op(req, obj, known_slides, op_matches, |para, search| {
                let plain = strip_simple_inline_tags(para);
                (
                    plain.match_indices(search).count(),
                    para.match_indices(search).count(),
                )
            });
            push_reason(&mut dropped_reasons, reason);
        }
    }
    let operations = if req.command.is_some() {
        let before = accepted.len();
        let kept = restrict_to_command(req, accepted);
        if kept.len() < before {
            push_reason(
                &mut dropped_reasons,
                "선택 영역 명령 범위 밖의 작업이 제외되었습니다.".to_string(),
            );
        }
        kept
    } else {
        accepted
    };
    ValidatedOperations {
        dropped: items.len().saturating_sub(operations.len()),
        dropped_reasons,
        operations,
    }
}

/// Single source of truth for allowed operation kinds per module (shared with `schema.rs`).
pub const SHEET_ALLOWED_OPS: &[&str] = &[
    "sheet.write",
    "sheet.format",
    "sheet.chart",
    "sheet.table",
    "sheet.pivot",
    "sheet.cond_format",
    "sheet.sort_filter",
    "sheet.structure",
    "sheet.note",
    "sheet.apply_range_formula",
    "sheet.normalize_column",
    "sheet.unmerge_fill",
    "sheet.merge_by_schema",
    "sheet.add_sheet",
    "sheet.delete_sheet",
    "sheet.rename_sheet",
    "sheet.define_named_range",
    "sheet.set_validation",
];

pub const DOC_ALLOWED_OPS: &[&str] = &[
    "doc.append",
    "doc.replace_paragraphs",
    "doc.replace_span",
    "doc.suggest_redline",
    "doc.add_comment",
    "doc.format_span",
    "doc.format_paragraph",
    "doc.table_patch_rows",
    "doc.update_header_footer",
    "doc.add_footnote",
    "doc.scrub_pii",
];

pub const HWP_ALLOWED_OPS: &[&str] = &[
    "doc.append",
    "doc.replace_paragraphs",
    "doc.replace_span",
    "doc.suggest_redline",
    "doc.add_comment",
    "doc.format_span",
    "doc.format_paragraph",
    "doc.table",
    "doc.table_patch_rows",
    "doc.update_header_footer",
    "doc.add_footnote",
    "hwp.fill_template_fields",
];

pub const SLIDE_ALLOWED_OPS: &[&str] = &[
    "slide.add",
    "slide.update",
    "slide.delete",
    "slide.reorder",
    "slide.add_element",
    "slide.update_element",
    "slide.delete_element",
    "slide.update_table_cell",
    "slide.set_theme_background",
];

pub const BASE_ALLOWED_OPS: &[&str] = &[
    "base.add_field",
    "base.add_records",
    "base.update_records",
    "base.delete_records",
    "base.set_view",
];

pub const BOARD_ALLOWED_OPS: &[&str] =
    &["board.add_graph", "board.update_node", "board.delete_node"];

pub const PDF_ALLOWED_OPS: &[&str] = &[
    "pdf.markup",
    "pdf.stamp",
    "pdf.watermark",
    "pdf.rotate",
    "pdf.redact_region",
    "pdf.fill_form_field",
];

/// Returns the canonical allowed operation kinds for `module` (SSOT shared by `operations.rs` and `schema.rs`).
pub fn allowed_ops_for_module(module: CopilotModule) -> &'static [&'static str] {
    match module {
        CopilotModule::Sheet => SHEET_ALLOWED_OPS,
        CopilotModule::Doc => DOC_ALLOWED_OPS,
        CopilotModule::Hwp => HWP_ALLOWED_OPS,
        CopilotModule::Slide => SLIDE_ALLOWED_OPS,
        CopilotModule::Base => BASE_ALLOWED_OPS,
        CopilotModule::Board => BOARD_ALLOWED_OPS,
        CopilotModule::Pdf => PDF_ALLOWED_OPS,
    }
}

pub fn op_matches_module(kind: &str, module: CopilotModule) -> bool {
    allowed_ops_for_module(module).contains(&kind)
}

fn decode_html_entities(text: &str) -> String {
    if !text.contains('&') {
        return text.to_owned();
    }
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(idx) = rest.find('&') {
        out.push_str(&rest[..idx]);
        let after = &rest[idx..];
        let (rep, advance) = if after.starts_with("&amp;") {
            ("&", 5)
        } else if after.starts_with("&lt;") {
            ("<", 4)
        } else if after.starts_with("&gt;") {
            (">", 4)
        } else if after.starts_with("&quot;") {
            ("\"", 6)
        } else if after.starts_with("&#39;") {
            ("'", 5)
        } else if after.starts_with("&apos;") {
            ("'", 6)
        } else if after.starts_with("&nbsp;") {
            (" ", 6)
        } else {
            ("&", 1)
        };
        out.push_str(rep);
        rest = &after[advance..];
    }
    out.push_str(rest);
    out
}

fn strip_simple_inline_tags(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(lt) = rest.find('<') {
        out.push_str(&rest[..lt]);
        let after = &rest[lt..];
        let Some(gt) = after.find('>') else {
            out.push_str(after);
            rest = "";
            break;
        };
        let inner = &after[1..gt];
        let trimmed = inner.trim();
        let is_tag = !inner.contains('<')
            && trimmed
                .strip_prefix('/')
                .unwrap_or(trimmed)
                .as_bytes()
                .first()
                .is_some_and(|b| b.is_ascii_alphabetic());
        if is_tag {
            if trimmed.eq_ignore_ascii_case("br")
                || trimmed.eq_ignore_ascii_case("br/")
                || trimmed.eq_ignore_ascii_case("br /")
            {
                out.push('\n');
            }
            rest = &after[gt + 1..];
        } else {
            out.push('<');
            rest = &after[1..];
        }
    }
    out.push_str(rest);
    decode_html_entities(&out)
}

/// 선택 영역 명령의 결과는 선택한 문단(칸)을 바꾸는 작업 하나만 받는다.
/// 선택 밖을 건드리는 작업은 일부만 살리지 않고 통째로 버린다.
fn restrict_to_command(
    req: &CopilotRunRequest,
    accepted: Vec<CopilotOperation>,
) -> Vec<CopilotOperation> {
    let sel = &req.selection;
    let kept = match req.module {
        CopilotModule::Doc | CopilotModule::Hwp => {
            let start = sel.paragraph_index.unwrap_or(0);
            let end = sel.paragraph_end.unwrap_or(start);
            let allow_range = req.command == Some(CopilotCommand::VisualizeTable)
                && req.module == CopilotModule::Doc;
            accepted.into_iter().find(|op| match op {
                CopilotOperation::DocReplaceParagraphs { replacements } => replacements
                    .iter()
                    .all(|r| (start..=end).contains(&r.index)),
                CopilotOperation::DocReplaceSpan { index, .. }
                    if req.command != Some(CopilotCommand::VisualizeTable) =>
                {
                    (start..=end).contains(index)
                }
                CopilotOperation::DocSuggestRedline {
                    paragraph_index, ..
                }
                | CopilotOperation::DocAddComment {
                    paragraph_index, ..
                } if req.command != Some(CopilotCommand::VisualizeTable) => {
                    (start..=end).contains(paragraph_index)
                }
                CopilotOperation::DocReplaceRange {
                    start_index: Some(s),
                    end_index: Some(e),
                    blocks,
                } if allow_range => *s >= start && *e <= end && *s <= *e && !blocks.is_empty(),
                _ => false,
            })
        }
        CopilotModule::Slide => accepted.into_iter().find_map(|op| match op {
            CopilotOperation::SlideUpdate {
                index,
                title,
                bullets,
                ..
            } if index == sel.slide_index => match sel.slide_field {
                Some(SlideField::Title) => title.map(|title| CopilotOperation::SlideUpdate {
                    index,
                    title: Some(title),
                    bullets: None,
                    notes: None,
                    layout: None,
                    transition: None,
                    elements: None,
                }),
                _ => bullets.map(|bullets| CopilotOperation::SlideUpdate {
                    index,
                    title: None,
                    bullets: Some(bullets),
                    notes: None,
                    layout: None,
                    transition: None,
                    elements: None,
                }),
            },
            _ => None,
        }),
        _ => None,
    };
    kept.into_iter().collect()
}

fn opt_num_fmt(obj: &[(String, StrictJsonValue)]) -> Option<String> {
    StrictJsonValue::get_str(obj, "numFmt")
        .filter(|f| !f.is_empty() && f.len() <= 64 && !f.chars().any(char::is_control))
        .map(ToString::to_string)
}

fn opt_str_list(obj: &[(String, StrictJsonValue)], key: &str) -> Option<Vec<String>> {
    StrictJsonValue::get_field(obj, key)?.as_array().map(|arr| {
        arr.iter()
            .filter_map(StrictJsonValue::as_str)
            .map(ToString::to_string)
            .collect()
    })
}

fn parse_slide_bullets_or_body(obj: &[(String, StrictJsonValue)]) -> Option<Option<Vec<String>>> {
    match StrictJsonValue::get_field(obj, "bullets") {
        Some(StrictJsonValue::Null) => None,
        Some(v) => {
            let arr = v.as_array()?;
            if arr.len() > MAX_SLIDE_BULLETS {
                return None;
            }
            let mut out = Vec::with_capacity(arr.len());
            for item in arr {
                out.push(item.as_str()?.to_string());
            }
            Some(Some(out))
        }
        None => match StrictJsonValue::get_field(obj, "body") {
            None | Some(StrictJsonValue::Null) => Some(None),
            Some(v) => {
                let s = v.as_str()?;
                let lines: Vec<String> = s
                    .lines()
                    .map(str::trim)
                    .filter(|l| !l.is_empty())
                    .take(MAX_SLIDE_BULLETS)
                    .map(ToString::to_string)
                    .collect();
                Some(Some(lines))
            }
        },
    }
}

fn parse_doc_blocks(raw_blocks: &[StrictJsonValue], allow_tables: bool) -> Option<Vec<DocBlock>> {
    if raw_blocks.is_empty() || raw_blocks.len() > MAX_DOC_APPEND_BLOCKS {
        return None;
    }
    let mut blocks = Vec::with_capacity(raw_blocks.len());
    for b_val in raw_blocks {
        if let Some(s) = b_val.as_str() {
            blocks.push(DocBlock::Paragraph {
                text: s.to_string(),
            });
            continue;
        }
        let b_obj = b_val.as_object()?;
        let table_spec = StrictJsonValue::get_field(b_obj, "table")
            .and_then(StrictJsonValue::as_object)
            .or_else(|| {
                (StrictJsonValue::get_str(b_obj, "kind") == Some("table")
                    || StrictJsonValue::get_field(b_obj, "rows").is_some())
                .then_some(b_obj)
            });
        if let Some(t_obj) = table_spec {
            if !allow_tables {
                return None;
            }
            let raw_rows = StrictJsonValue::get_field(t_obj, "rows")?.as_array()?;
            if raw_rows.is_empty() || raw_rows.len() > MAX_DOC_TABLE_ROWS {
                return None;
            }
            let mut rows = Vec::with_capacity(raw_rows.len());
            for r_val in raw_rows {
                let cells = r_val.as_array()?;
                if cells.is_empty() || cells.len() > MAX_DOC_TABLE_COLS {
                    return None;
                }
                let mut row = Vec::with_capacity(cells.len());
                for cell in cells {
                    let s = cell.to_scalar_string()?;
                    if s.len() > 8_192 {
                        return None;
                    }
                    row.push(s);
                }
                rows.push(row);
            }
            let header_row = StrictJsonValue::get_field(t_obj, "headerRow")
                .and_then(StrictJsonValue::as_bool)
                .unwrap_or(true);
            blocks.push(DocBlock::Table { rows, header_row });
        } else if let Some(list_kind) = StrictJsonValue::get_str(b_obj, "list") {
            if !matches!(list_kind, "bullet" | "ordered" | "task") {
                return None;
            }
            blocks.push(DocBlock::List {
                kind: list_kind.to_string(),
                items: opt_str_list(b_obj, "items")?,
            });
        } else if let Some(lvl) =
            StrictJsonValue::get_field(b_obj, "heading").and_then(StrictJsonValue::as_u64)
        {
            let level = u8::try_from(lvl.clamp(1, 6)).ok()?;
            blocks.push(DocBlock::Heading {
                level,
                text: StrictJsonValue::get_str(b_obj, "text")?.to_string(),
            });
        } else {
            blocks.push(DocBlock::Paragraph {
                text: StrictJsonValue::get_str(b_obj, "text")?.to_string(),
            });
        }
    }
    Some(blocks)
}

fn only_allowed_fields(obj: &[(String, StrictJsonValue)], allowed: &[&str]) -> bool {
    obj.iter().all(|(key, _)| allowed.contains(&key.as_str()))
}

fn parse_opt_bool(obj: &[(String, StrictJsonValue)], key: &str) -> Option<Option<bool>> {
    match StrictJsonValue::get_field(obj, key) {
        None => Some(None),
        Some(v) => Some(Some(v.as_bool()?)),
    }
}

fn parse_opt_str(
    obj: &[(String, StrictJsonValue)],
    key: &str,
    max: usize,
) -> Option<Option<String>> {
    match StrictJsonValue::get_field(obj, key) {
        None => Some(None),
        Some(v) => {
            let s = v.as_str()?;
            if s.len() > max || s.chars().any(char::is_control) {
                return None;
            }
            Some(Some(s.to_string()))
        }
    }
}

fn parse_opt_i32(
    obj: &[(String, StrictJsonValue)],
    key: &str,
    min: i32,
    max: i32,
) -> Option<Option<i32>> {
    match StrictJsonValue::get_field(obj, key) {
        None => Some(None),
        Some(v) => {
            let n = v.to_scalar_string()?.parse::<i32>().ok()?;
            if n < min || n > max {
                return None;
            }
            Some(Some(n))
        }
    }
}

fn parse_opt_u8(
    obj: &[(String, StrictJsonValue)],
    key: &str,
    min: u8,
    max: u8,
) -> Option<Option<u8>> {
    match StrictJsonValue::get_field(obj, key) {
        None => Some(None),
        Some(v) => {
            let n = v.as_u64()?;
            let n = u8::try_from(n).ok()?;
            if n < min || n > max {
                return None;
            }
            Some(Some(n))
        }
    }
}

fn parse_hex_color(raw: &str) -> Option<String> {
    let s = raw.trim();
    let rest = s.strip_prefix('#')?;
    let (body, expand) = if rest.len() == 6 {
        (rest, false)
    } else if rest.len() == 3 {
        (rest, true)
    } else {
        return None;
    };
    if !body.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    if expand {
        let mut out = String::with_capacity(7);
        out.push('#');
        for ch in body.chars() {
            out.push(ch.to_ascii_uppercase());
            out.push(ch.to_ascii_uppercase());
        }
        Some(out)
    } else {
        Some(format!("#{}", body.to_ascii_uppercase()))
    }
}

fn parse_opt_color(obj: &[(String, StrictJsonValue)], key: &str) -> Option<Option<String>> {
    match StrictJsonValue::get_field(obj, key) {
        None => Some(None),
        Some(v) => Some(Some(parse_hex_color(v.as_str()?)?)),
    }
}

fn parse_char_format_value(raw: &StrictJsonValue) -> Option<DocCharFormat> {
    let obj = raw.as_object()?;
    if !only_allowed_fields(
        obj,
        &[
            "bold",
            "italic",
            "underline",
            "strikethrough",
            "strike",
            "fontSize",
            "fontSizePt",
            "fontName",
            "fontFamily",
            "textColor",
            "color",
            "shadeColor",
            "highlight",
            "backgroundColor",
            "underlineType",
            "underlineColor",
            "strikeColor",
            "superscript",
            "subscript",
            "kerning",
            "emboss",
            "engrave",
            "outlineType",
            "shadowType",
            "shadowColor",
            "shadowOffsetX",
            "shadowOffsetY",
            "emphasisDot",
            "underlineShape",
            "strikeShape",
        ],
    ) {
        return None;
    }
    let mut out = DocCharFormat {
        bold: parse_opt_bool(obj, "bold")?,
        italic: parse_opt_bool(obj, "italic")?,
        underline: parse_opt_bool(obj, "underline")?,
        strikethrough: parse_opt_bool(obj, "strikethrough")?,
        superscript: parse_opt_bool(obj, "superscript")?,
        subscript: parse_opt_bool(obj, "subscript")?,
        kerning: parse_opt_bool(obj, "kerning")?,
        emboss: parse_opt_bool(obj, "emboss")?,
        engrave: parse_opt_bool(obj, "engrave")?,
        font_size: parse_opt_i32(obj, "fontSize", 100, 100_000)?,
        font_name: parse_opt_str(obj, "fontName", 64)?,
        text_color: parse_opt_color(obj, "textColor")?,
        shade_color: parse_opt_color(obj, "shadeColor")?,
        underline_type: parse_opt_str(obj, "underlineType", 16)?,
        underline_color: parse_opt_color(obj, "underlineColor")?,
        strike_color: parse_opt_color(obj, "strikeColor")?,
        shadow_color: parse_opt_color(obj, "shadowColor")?,
        outline_type: parse_opt_u8(obj, "outlineType", 0, 255)?,
        shadow_type: parse_opt_u8(obj, "shadowType", 0, 255)?,
        shadow_offset_x: parse_opt_i32(obj, "shadowOffsetX", -128, 127)?.map(|v| v as i8),
        shadow_offset_y: parse_opt_i32(obj, "shadowOffsetY", -128, 127)?.map(|v| v as i8),
        emphasis_dot: parse_opt_u8(obj, "emphasisDot", 0, 255)?,
        underline_shape: parse_opt_u8(obj, "underlineShape", 0, 255)?,
        strike_shape: parse_opt_u8(obj, "strikeShape", 0, 255)?,
    };
    if let Some(v) = parse_opt_bool(obj, "strike")? {
        out.strikethrough = Some(v);
    }
    if let Some(v) = parse_opt_i32(obj, "fontSizePt", 1, 1000)? {
        out.font_size = Some(v * 100);
    }
    if let Some(v) = parse_opt_str(obj, "fontFamily", 64)? {
        out.font_name = Some(v);
    }
    if let Some(v) = parse_opt_color(obj, "color")? {
        out.text_color = Some(v);
    }
    if let Some(v) = parse_opt_color(obj, "highlight")? {
        out.shade_color = Some(v);
    }
    if let Some(v) = parse_opt_color(obj, "backgroundColor")? {
        out.shade_color = Some(v);
    }
    if let Some(t) = &out.underline_type {
        if !matches!(t.as_str(), "None" | "Bottom" | "Top") {
            return None;
        }
    }
    Some(out)
}

fn parse_para_format_value(raw: &StrictJsonValue) -> Option<DocParaFormat> {
    let obj = raw.as_object()?;
    if !only_allowed_fields(
        obj,
        &[
            "alignment",
            "lineSpacing",
            "lineSpacingType",
            "indent",
            "marginLeft",
            "marginRight",
            "spacingBefore",
            "spacingAfter",
            "headType",
            "paraLevel",
            "numberingId",
            "widowOrphan",
            "keepWithNext",
            "keepLines",
            "pageBreakBefore",
            "verticalAlign",
        ],
    ) {
        return None;
    }
    let alignment = parse_opt_str(obj, "alignment", 16)?;
    if let Some(a) = &alignment {
        if !matches!(
            a.as_str(),
            "left" | "center" | "right" | "justify" | "distribute" | "split" | "division"
        ) {
            return None;
        }
    }
    let line_spacing_type = parse_opt_str(obj, "lineSpacingType", 16)?;
    if let Some(t) = &line_spacing_type {
        if !matches!(t.as_str(), "Percent" | "Fixed" | "SpaceOnly" | "Minimum") {
            return None;
        }
    }
    let head_type = parse_opt_str(obj, "headType", 16)?;
    if let Some(t) = &head_type {
        if !matches!(t.as_str(), "None" | "Outline" | "Number" | "Bullet") {
            return None;
        }
    }
    let numbering_id = parse_opt_i32(obj, "numberingId", 0, 65_535)?.map(|n| n as u16);
    Some(DocParaFormat {
        alignment,
        line_spacing: parse_opt_i32(obj, "lineSpacing", 50, 1000)?,
        line_spacing_type,
        indent: parse_opt_i32(obj, "indent", -100_000, 100_000)?,
        margin_left: parse_opt_i32(obj, "marginLeft", -100_000, 100_000)?,
        margin_right: parse_opt_i32(obj, "marginRight", -100_000, 100_000)?,
        spacing_before: parse_opt_i32(obj, "spacingBefore", -100_000, 100_000)?,
        spacing_after: parse_opt_i32(obj, "spacingAfter", -100_000, 100_000)?,
        head_type,
        para_level: parse_opt_u8(obj, "paraLevel", 0, 6)?,
        numbering_id,
        widow_orphan: parse_opt_bool(obj, "widowOrphan")?,
        keep_with_next: parse_opt_bool(obj, "keepWithNext")?,
        keep_lines: parse_opt_bool(obj, "keepLines")?,
        page_break_before: parse_opt_bool(obj, "pageBreakBefore")?,
        vertical_align: parse_opt_u8(obj, "verticalAlign", 0, 2)?,
    })
}

fn parse_doc_table_op(
    obj: &[(String, StrictJsonValue)],
    max_para: usize,
) -> Option<CopilotOperation> {
    if !only_allowed_fields(
        obj,
        &[
            "kind",
            "action",
            "index",
            "controlIndex",
            "row",
            "col",
            "cellIndex",
            "rows",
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
    ) {
        return None;
    }
    let action = StrictJsonValue::get_str(obj, "action")?.trim().to_string();
    let index = opt_usize(obj, "index")?;
    if index >= max_para {
        return None;
    }
    let control_index = opt_usize(obj, "controlIndex");
    let row = opt_usize(obj, "row");
    let col = opt_usize(obj, "col");
    let cell_index = opt_usize(obj, "cellIndex");
    let rows = opt_usize(obj, "rows").or_else(|| opt_usize(obj, "rowCount"));
    let cols = opt_usize(obj, "cols");
    let header_row = parse_opt_bool(obj, "headerRow")?;
    let inline = parse_opt_bool(obj, "inline")?;
    let below = parse_opt_bool(obj, "below")?;
    let right = parse_opt_bool(obj, "right")?;
    let start_row = opt_usize(obj, "startRow");
    let start_col = opt_usize(obj, "startCol");
    let end_row = opt_usize(obj, "endRow");
    let end_col = opt_usize(obj, "endCol");
    let format = match StrictJsonValue::get_field(obj, "format") {
        None => None,
        Some(v) => Some(parse_char_format_value(v)?),
    };
    let paragraph_format = match StrictJsonValue::get_field(obj, "paragraphFormat") {
        None => None,
        Some(v) => Some(parse_para_format_value(v)?),
    };
    let text = parse_opt_str(obj, "text", MAX_PROMPT_CONTEXT_BYTES)?;
    let paragraphs = match StrictJsonValue::get_field(obj, "paragraphs") {
        None => None,
        Some(v) => {
            let arr = v.as_array()?;
            if arr.is_empty() || arr.len() > 128 {
                return None;
            }
            let mut list = Vec::with_capacity(arr.len());
            for item in arr {
                let s = item.as_str()?;
                if s.len() > 8_192 {
                    return None;
                }
                list.push(s.to_string());
            }
            Some(list)
        }
    };
    let cells = match StrictJsonValue::get_field(obj, "cells") {
        None => None,
        Some(v) => {
            let raw_rows = v.as_array()?;
            let row_count = rows?;
            let col_count = cols?;
            if raw_rows.len() != row_count {
                return None;
            }
            let mut out_rows = Vec::with_capacity(row_count);
            for row_val in raw_rows {
                let cells_row = row_val.as_array()?;
                if cells_row.len() != col_count {
                    return None;
                }
                let mut out_row = Vec::with_capacity(col_count);
                for cell in cells_row {
                    let s = cell.as_str()?;
                    if s.len() > 8_192 {
                        return None;
                    }
                    out_row.push(s.to_string());
                }
                out_rows.push(out_row);
            }
            Some(out_rows)
        }
    };
    match action.as_str() {
        "create" => {
            let r = rows?;
            let c = cols?;
            if !(1..=MAX_DOC_TABLE_ROWS).contains(&r) || !(1..=MAX_DOC_TABLE_COLS).contains(&c) {
                return None;
            }
        }
        "replace_cell" => {
            if text.is_some() == paragraphs.is_some() {
                return None;
            }
            if cell_index.is_none() && (row.is_none() || col.is_none()) {
                return None;
            }
        }
        "format_cell" => {
            if format.as_ref().is_none_or(DocCharFormat::is_empty)
                && paragraph_format
                    .as_ref()
                    .is_none_or(DocParaFormat::is_empty)
            {
                return None;
            }
            if cell_index.is_none() && (row.is_none() || col.is_none()) {
                return None;
            }
        }
        "insert_row" | "delete_row" => {
            row?;
        }
        "insert_column" | "delete_column" => {
            col?;
        }
        "merge_cells" => {
            let sr = start_row?;
            let sc = start_col?;
            let er = end_row?;
            let ec = end_col?;
            if sr > er || sc > ec || er >= MAX_DOC_TABLE_ROWS || ec >= MAX_DOC_TABLE_COLS {
                return None;
            }
        }
        "split_cell" => {
            if row.is_none() || col.is_none() {
                return None;
            }
        }
        _ => return None,
    }
    Some(CopilotOperation::DocTable(Box::new(DocTableOperation {
        action,
        index,
        control_index,
        row,
        col,
        cell_index,
        rows,
        cols,
        cells,
        text,
        paragraphs,
        header_row,
        inline,
        below,
        right,
        start_row,
        start_col,
        end_row,
        end_col,
        format,
        paragraph_format,
    })))
}

fn validate_sheet_write_op(
    obj: &[(String, StrictJsonValue)],
    default_sheet: &str,
    allowed_urls: &[String],
    taint: super::taint::SessionTaint,
    security_reason: &mut Option<String>,
) -> Option<CopilotOperation> {
    let sheet = StrictJsonValue::get_str(obj, "sheet")
        .unwrap_or(default_sheet)
        .to_string();
    let raw_cells = StrictJsonValue::get_field(obj, "cells")?.as_array()?;
    if raw_cells.is_empty() || raw_cells.len() > MAX_SHEET_WRITE_CELLS {
        return None;
    }
    let mut cells = Vec::with_capacity(raw_cells.len());
    for c_val in raw_cells {
        let c_obj = c_val.as_object()?;
        let coord = StrictJsonValue::get_str(c_obj, "coord")?.trim();
        if !is_valid_a1_coord(coord) {
            return None;
        }
        let raw = StrictJsonValue::get_field(c_obj, "raw")
            .and_then(StrictJsonValue::to_scalar_string)
            .unwrap_or_default();
        if let Err(msg) = super::taint::check_formula_exfiltration(&raw, allowed_urls, taint) {
            *security_reason = Some(format!("sheet.write({coord}): {msg}"));
            return None;
        }
        cells.push(SheetWriteCell {
            coord: coord.to_string(),
            raw,
            num_fmt: opt_num_fmt(c_obj),
            bold: StrictJsonValue::get_field(c_obj, "bold").and_then(StrictJsonValue::as_bool),
            fill: opt_hex(c_obj, "fill"),
            color: opt_hex(c_obj, "color"),
        });
    }
    let range = match StrictJsonValue::get_str(obj, "range") {
        Some(r) => {
            let t = r.trim();
            if !is_valid_range_ref(t) {
                return None;
            }
            t.to_string()
        }
        None => cells[0].coord.clone(),
    };
    Some(CopilotOperation::SheetWrite {
        sheet,
        range,
        cells,
    })
}

fn validate_sheet_format_op(
    obj: &[(String, StrictJsonValue)],
    default_sheet: &str,
) -> Option<CopilotOperation> {
    let range = StrictJsonValue::get_str(obj, "range")?.trim();
    if !is_valid_range_ref(range) {
        return None;
    }
    let sheet = StrictJsonValue::get_str(obj, "sheet")
        .unwrap_or(default_sheet)
        .to_string();
    Some(CopilotOperation::SheetFormat {
        sheet,
        range: range.to_string(),
        fill: opt_hex(obj, "fill"),
        color: opt_hex(obj, "color"),
        bold: StrictJsonValue::get_field(obj, "bold").and_then(StrictJsonValue::as_bool),
        num_fmt: opt_num_fmt(obj),
    })
}

fn validate_doc_append_op(
    req: &CopilotRunRequest,
    obj: &[(String, StrictJsonValue)],
) -> Option<CopilotOperation> {
    let allow_tables = matches!(req.module, CopilotModule::Doc | CopilotModule::Hwp);
    if let Some(raw_blocks) =
        StrictJsonValue::get_field(obj, "blocks").and_then(StrictJsonValue::as_array)
    {
        let blocks = parse_doc_blocks(raw_blocks, allow_tables)?;
        return Some(CopilotOperation::DocAppend { blocks });
    }
    let text = StrictJsonValue::get_str(obj, "text")?;
    Some(CopilotOperation::DocAppend {
        blocks: vec![DocBlock::Paragraph {
            text: text.to_string(),
        }],
    })
}

fn validate_doc_replace_paragraphs_op(
    req: &CopilotRunRequest,
    obj: &[(String, StrictJsonValue)],
) -> Option<CopilotOperation> {
    let max_para = effective_doc_para_count(req);
    if let Some(raw_blocks) =
        StrictJsonValue::get_field(obj, "blocks").and_then(StrictJsonValue::as_array)
    {
        let blocks = parse_doc_blocks(
            raw_blocks,
            matches!(req.module, CopilotModule::Doc | CopilotModule::Hwp),
        )?;
        let start_index = opt_usize(obj, "startIndex");
        let end_index = opt_usize(obj, "endIndex");
        match (start_index, end_index) {
            (Some(s), Some(e)) => {
                if s > e || e >= max_para {
                    return None;
                }
                return Some(CopilotOperation::DocReplaceRange {
                    start_index: Some(s),
                    end_index: Some(e),
                    blocks,
                });
            }
            (Some(s), None) => {
                if s >= max_para {
                    return None;
                }
                return Some(CopilotOperation::DocReplaceRange {
                    start_index: Some(s),
                    end_index: Some(s),
                    blocks,
                });
            }
            (None, None) => {
                return Some(CopilotOperation::DocReplaceRange {
                    start_index: None,
                    end_index: None,
                    blocks,
                });
            }
            (None, Some(_)) => return None,
        }
    }
    let arr = StrictJsonValue::get_field(obj, "replacements")?.as_array()?;
    let mut replacements = Vec::new();
    for item in arr {
        let r_obj = item.as_object()?;
        let index = opt_usize(r_obj, "index")?;
        if index >= max_para {
            return None;
        }
        replacements.push(DocReplacement {
            index,
            text: StrictJsonValue::get_str(r_obj, "text")?.to_string(),
        });
    }
    (!replacements.is_empty()).then_some(CopilotOperation::DocReplaceParagraphs { replacements })
}

fn validate_doc_replace_span_op(
    req: &CopilotRunRequest,
    obj: &[(String, StrictJsonValue)],
) -> Option<CopilotOperation> {
    let max_para = effective_doc_para_count(req);
    let index = opt_usize(obj, "index")?;
    if index >= max_para {
        return None;
    }
    let search = StrictJsonValue::get_str(obj, "search")?;
    let replace = StrictJsonValue::get_str(obj, "replace")?;
    if search.trim().is_empty() || search.len() > 8_192 || replace.len() > MAX_PROMPT_CONTEXT_BYTES
    {
        return None;
    }
    if let Some(para_text) = effective_doc_para_text(req, index) {
        if !has_unique_span_match(para_text, search) {
            return None;
        }
    }
    Some(CopilotOperation::DocReplaceSpan {
        index,
        search: search.to_string(),
        replace: replace.to_string(),
    })
}

fn estimate_json_value_bytes(val: &StrictJsonValue, limit: usize) -> usize {
    let mut total = 0usize;
    let mut stack = vec![val];
    while let Some(node) = stack.pop() {
        let delta = match node {
            StrictJsonValue::Null => 4,
            StrictJsonValue::Bool(b) => {
                if *b {
                    4
                } else {
                    5
                }
            }
            StrictJsonValue::Number(n) => n.len(),
            StrictJsonValue::Str(s) => s.len().saturating_add(2),
            StrictJsonValue::Array(items) => {
                for child in items {
                    stack.push(child);
                }
                items.len().saturating_add(2)
            }
            StrictJsonValue::Object(entries) => {
                let mut overhead = 2usize;
                for (k, v) in entries {
                    overhead = overhead.saturating_add(k.len().saturating_add(4));
                    stack.push(v);
                }
                overhead
            }
        };
        total = total.saturating_add(delta);
        if total > limit {
            return total;
        }
    }
    total
}

fn has_disallowed_xml_control(s: &str) -> bool {
    s.chars().any(|c| {
        (c.is_control() && !matches!(c, '\n' | '\r' | '\t')) || matches!(c, '\u{FFFE}' | '\u{FFFF}')
    })
}

fn has_single_non_overlapping_or_overlapping_match(haystack: &str, needle: &str) -> bool {
    let Some(first) = haystack.find(needle) else {
        return false;
    };
    let step = haystack[first..].chars().next().map_or(1, char::len_utf8);
    !haystack[first + step..].contains(needle)
}

fn has_unique_span_match(para_text: &str, needle: &str) -> bool {
    let plain = strip_simple_inline_tags(para_text);
    if plain.contains(needle) {
        return has_single_non_overlapping_or_overlapping_match(&plain, needle);
    }
    has_single_non_overlapping_or_overlapping_match(para_text, needle)
}

fn parse_opt_comment_text(
    obj: &[(String, StrictJsonValue)],
    key: &str,
    max_bytes: usize,
) -> Option<Option<String>> {
    match StrictJsonValue::get_field(obj, key) {
        None | Some(StrictJsonValue::Null) => Some(None),
        Some(StrictJsonValue::Str(raw)) => {
            let trimmed = raw.trim();
            if trimmed.is_empty() {
                return Some(None);
            }
            if trimmed.len() > max_bytes || has_disallowed_xml_control(trimmed) {
                return None;
            }
            Some(Some(trimmed.to_string()))
        }
        Some(_) => None,
    }
}

fn parse_opt_author(obj: &[(String, StrictJsonValue)]) -> Option<Option<String>> {
    match StrictJsonValue::get_field(obj, "author") {
        None | Some(StrictJsonValue::Null) => Some(None),
        Some(StrictJsonValue::Str(raw)) => {
            let trimmed = raw.trim();
            if trimmed.is_empty() {
                return Some(None);
            }
            if trimmed.len() > 256
                || trimmed.chars().any(char::is_control)
                || has_disallowed_xml_control(trimmed)
            {
                return None;
            }
            Some(Some(trimmed.to_string()))
        }
        Some(_) => None,
    }
}

fn validate_doc_suggest_redline_op(
    req: &CopilotRunRequest,
    obj: &[(String, StrictJsonValue)],
) -> Option<CopilotOperation> {
    let max_para = effective_doc_para_count(req);
    let paragraph_index = opt_usize(obj, "paragraphIndex").or_else(|| opt_usize(obj, "index"))?;
    if paragraph_index >= max_para {
        return None;
    }
    let target_span = StrictJsonValue::get_str(obj, "targetSpan")?;
    let replacement = StrictJsonValue::get_str(obj, "replacement")?;
    if target_span.trim().is_empty()
        || target_span.len() > 8_192
        || replacement.len() > MAX_PROMPT_CONTEXT_BYTES
        || has_disallowed_xml_control(replacement)
    {
        return None;
    }
    let rationale_comment = parse_opt_comment_text(obj, "rationaleComment", 8_192)?;
    let author = parse_opt_author(obj)?;
    if let Some(para_text) = effective_doc_para_text(req, paragraph_index) {
        if !has_unique_span_match(para_text, target_span) {
            return None;
        }
    }
    Some(CopilotOperation::DocSuggestRedline {
        paragraph_index,
        target_span: target_span.to_string(),
        replacement: replacement.to_string(),
        rationale_comment,
        author,
    })
}

fn validate_doc_add_comment_op(
    req: &CopilotRunRequest,
    obj: &[(String, StrictJsonValue)],
) -> Option<CopilotOperation> {
    let max_para = effective_doc_para_count(req);
    let paragraph_index = opt_usize(obj, "paragraphIndex").or_else(|| opt_usize(obj, "index"))?;
    if paragraph_index >= max_para {
        return None;
    }
    let target_span = StrictJsonValue::get_str(obj, "targetSpan")?;
    let text = StrictJsonValue::get_str(obj, "text")?.trim();
    if target_span.trim().is_empty()
        || target_span.len() > 8_192
        || text.is_empty()
        || text.len() > 8_192
        || has_disallowed_xml_control(text)
    {
        return None;
    }
    let author = parse_opt_author(obj)?;
    if let Some(para_text) = effective_doc_para_text(req, paragraph_index) {
        if !has_unique_span_match(para_text, target_span) {
            return None;
        }
    }
    Some(CopilotOperation::DocAddComment {
        paragraph_index,
        target_span: target_span.to_string(),
        text: text.to_string(),
        author,
    })
}

fn validate_doc_format_span_op(
    req: &CopilotRunRequest,
    obj: &[(String, StrictJsonValue)],
) -> Option<CopilotOperation> {
    if !only_allowed_fields(
        obj,
        &[
            "kind",
            "op",
            "index",
            "search",
            "occurrence",
            "start",
            "end",
            "format",
        ],
    ) {
        return None;
    }
    let max_para = effective_doc_para_count(req);
    let index = opt_usize(obj, "index")?;
    if index >= max_para {
        return None;
    }
    let format = parse_char_format_value(StrictJsonValue::get_field(obj, "format")?)?;
    if format.is_empty() {
        return None;
    }
    let has_search = StrictJsonValue::get_field(obj, "search").is_some();
    let has_range = StrictJsonValue::get_field(obj, "start").is_some()
        || StrictJsonValue::get_field(obj, "end").is_some();
    if has_search == has_range {
        return None;
    }
    if has_search {
        let search = StrictJsonValue::get_str(obj, "search")?;
        if search.trim().is_empty() || search.len() > 8_192 {
            return None;
        }
        let occurrence = match StrictJsonValue::get_field(obj, "occurrence") {
            None => None,
            Some(v) => Some(usize::try_from(v.as_u64()?).ok()?),
        };
        return Some(CopilotOperation::DocFormatSpan {
            index,
            search: Some(search.to_string()),
            occurrence,
            start: None,
            end: None,
            format,
        });
    }
    let start = opt_usize(obj, "start")?;
    let end = opt_usize(obj, "end")?;
    if end <= start || end > 8_000 {
        return None;
    }
    Some(CopilotOperation::DocFormatSpan {
        index,
        search: None,
        occurrence: None,
        start: Some(start),
        end: Some(end),
        format,
    })
}

fn validate_doc_format_paragraph_op(
    req: &CopilotRunRequest,
    obj: &[(String, StrictJsonValue)],
) -> Option<CopilotOperation> {
    if !only_allowed_fields(obj, &["kind", "op", "index", "format", "paragraphFormat"]) {
        return None;
    }
    let max_para = effective_doc_para_count(req);
    let index = opt_usize(obj, "index")?;
    if index >= max_para {
        return None;
    }
    let format_value = match (
        StrictJsonValue::get_field(obj, "format"),
        StrictJsonValue::get_field(obj, "paragraphFormat"),
    ) {
        (Some(_), Some(_)) | (None, None) => return None,
        (Some(v), None) | (None, Some(v)) => v,
    };
    let format = parse_para_format_value(format_value)?;
    if format.is_empty() {
        return None;
    }
    Some(CopilotOperation::DocFormatParagraph { index, format })
}

fn validate_slide_index_value(
    value: Option<&StrictJsonValue>,
    known_slides: Option<usize>,
) -> Option<Option<usize>> {
    match value {
        None | Some(StrictJsonValue::Null) => Some(None),
        Some(v) => {
            let idx = v.as_u64().and_then(|n| usize::try_from(n).ok())?;
            if known_slides.is_some_and(|slides| idx >= slides) {
                return None;
            }
            Some(Some(idx))
        }
    }
}

fn validate_slide_add_op(
    obj: &[(String, StrictJsonValue)],
    known_slides: Option<usize>,
) -> Option<CopilotOperation> {
    if known_slides.is_some_and(|n| n >= MAX_SLIDES) {
        return None;
    }
    let layout = parse_slide_layout(obj)?;
    let transition = parse_slide_transition(obj)?;
    let elements = parse_slide_elements_opt(obj)?;
    let bullets = parse_slide_bullets_or_body(obj)?.unwrap_or_default();
    let title = match StrictJsonValue::get_str(obj, "title") {
        Some(t) => t.to_string(),
        None if layout.is_some() || elements.is_some() || !bullets.is_empty() => String::new(),
        None => return None,
    };
    let notes = StrictJsonValue::get_str(obj, "notes")
        .unwrap_or("")
        .to_string();
    Some(CopilotOperation::SlideAdd {
        title,
        bullets,
        notes,
        layout,
        transition,
        elements,
    })
}

fn validate_slide_update_op(
    obj: &[(String, StrictJsonValue)],
    known_slides: Option<usize>,
) -> Option<CopilotOperation> {
    let index = validate_slide_index_value(StrictJsonValue::get_field(obj, "index"), known_slides)?;
    let title = StrictJsonValue::get_str(obj, "title").map(ToString::to_string);
    let bullets = parse_slide_bullets_or_body(obj)?;
    let notes = StrictJsonValue::get_str(obj, "notes").map(ToString::to_string);
    let layout = parse_slide_layout(obj)?;
    let transition = parse_slide_transition(obj)?;
    let elements = parse_slide_elements_opt(obj)?;
    if title.is_none()
        && bullets.is_none()
        && notes.is_none()
        && layout.is_none()
        && transition.is_none()
        && elements.is_none()
    {
        return None;
    }
    Some(CopilotOperation::SlideUpdate {
        index,
        title,
        bullets,
        notes,
        layout,
        transition,
        elements,
    })
}

fn validate_slide_add_element_op(
    obj: &[(String, StrictJsonValue)],
    known_slides: Option<usize>,
) -> Option<CopilotOperation> {
    let slide_index = validate_slide_index_value(
        StrictJsonValue::get_field(obj, "slideIndex")
            .or_else(|| StrictJsonValue::get_field(obj, "index")),
        known_slides,
    )?;
    let el_obj = StrictJsonValue::get_field(obj, "element")?.as_object()?;
    let element = Box::new(parse_slide_element(el_obj)?);
    Some(CopilotOperation::SlideAddElement {
        slide_index,
        element,
    })
}

fn validate_slide_delete_op(
    obj: &[(String, StrictJsonValue)],
    known_slides: Option<usize>,
) -> Option<CopilotOperation> {
    let index = opt_usize(obj, "index")?;
    if index >= MAX_SLIDES || known_slides.is_some_and(|n| index >= n) {
        return None;
    }
    Some(CopilotOperation::SlideDelete { index })
}

fn validate_slide_reorder_op(
    obj: &[(String, StrictJsonValue)],
    known_slides: Option<usize>,
) -> Option<CopilotOperation> {
    let from_index = opt_usize(obj, "fromIndex")?;
    let to_index = opt_usize(obj, "toIndex")?;
    if from_index == to_index
        || from_index >= MAX_SLIDES
        || to_index >= MAX_SLIDES
        || known_slides.is_some_and(|n| from_index >= n || to_index >= n)
    {
        return None;
    }
    Some(CopilotOperation::SlideReorder {
        from_index,
        to_index,
    })
}

fn validate_slide_update_element_op(
    obj: &[(String, StrictJsonValue)],
    known_slides: Option<usize>,
) -> Option<CopilotOperation> {
    let index = opt_usize(obj, "index").or_else(|| opt_usize(obj, "slideIndex"))?;
    if index >= MAX_SLIDES || known_slides.is_some_and(|n| index >= n) {
        return None;
    }
    let element_id = opt_clean_str(obj, "elementId", 128)??;
    if element_id.is_empty() {
        return None;
    }
    let text = opt_clean_str(obj, "text", MAX_SLIDE_TEXT_BYTES)?;
    let x = opt_coord_i32(obj, "x", 0.0, 1_920.0)?;
    let y = opt_coord_i32(obj, "y", 0.0, 1_920.0)?;
    let w = opt_dim_u32(obj, "w", 12.0, 1_920.0)?;
    let h = opt_dim_u32(obj, "h", 12.0, 1_920.0)?;
    if text.is_none() && x.is_none() && y.is_none() && w.is_none() && h.is_none() {
        return None;
    }
    Some(CopilotOperation::SlideUpdateElement {
        index,
        element_id,
        text,
        x,
        y,
        w,
        h,
    })
}

fn validate_pdf_markup_op(obj: &[(String, StrictJsonValue)]) -> Option<CopilotOperation> {
    let text = clean_pdf_text(StrictJsonValue::get_str(obj, "text")?, MAX_PDF_MARKUP_CHARS)?;
    let style = match opt_pdf_str(obj, "style")? {
        None => None,
        Some(raw) => {
            let t = raw.trim();
            if t.is_empty() {
                None
            } else if matches!(t, "highlight" | "underline") {
                Some(t.to_string())
            } else {
                return None;
            }
        }
    };
    let color = match opt_pdf_str(obj, "color")? {
        None => None,
        Some(raw) => {
            let t = raw.trim();
            if t.is_empty() {
                None
            } else if is_valid_hex_color(t) {
                Some(t.to_string())
            } else {
                return None;
            }
        }
    };
    Some(CopilotOperation::PdfMarkup { text, style, color })
}

fn validate_pdf_rotate_op(obj: &[(String, StrictJsonValue)]) -> Option<CopilotOperation> {
    let degrees = match StrictJsonValue::get_field(obj, "degrees")? {
        StrictJsonValue::Number(raw) => raw.parse::<i32>().ok()?,
        _ => return None,
    };
    if degrees == 0 || degrees % 90 != 0 || !(-360..=360).contains(&degrees) {
        return None;
    }
    Some(CopilotOperation::PdfRotate { degrees })
}

fn validate_doc_table_patch_rows_op(
    req: &CopilotRunRequest,
    obj: &[(String, StrictJsonValue)],
) -> Option<CopilotOperation> {
    if !only_allowed_fields(
        obj,
        &[
            "kind",
            "op",
            "index",
            "controlIndex",
            "startRow",
            "rows",
            "preserveLayout",
        ],
    ) {
        return None;
    }
    let max_para = effective_doc_para_count(req);
    let index = opt_usize(obj, "index")?;
    if index >= max_para {
        return None;
    }
    let control_index = match StrictJsonValue::get_field(obj, "controlIndex") {
        None | Some(StrictJsonValue::Null) => None,
        Some(_) => Some(opt_usize(obj, "controlIndex")?),
    };
    let start_row = opt_usize(obj, "startRow")?;
    if start_row > 100_000 {
        return None;
    }
    let preserve_layout = parse_opt_bool(obj, "preserveLayout")?.unwrap_or(true);
    let raw_rows = StrictJsonValue::get_field(obj, "rows")?.as_array()?;
    if raw_rows.is_empty() || raw_rows.len() > MAX_TABLE_PATCH_ROWS {
        return None;
    }
    let mut rows = Vec::with_capacity(raw_rows.len());
    let mut total_cells = 0usize;
    let mut total_bytes = 0usize;
    for r_val in raw_rows {
        let cells = r_val.as_array()?;
        if cells.is_empty() || cells.len() > 64 {
            return None;
        }
        total_cells = total_cells.saturating_add(cells.len());
        if total_cells > MAX_TABLE_PATCH_CELLS {
            return None;
        }
        let mut out_row = Vec::with_capacity(cells.len());
        for cell in cells {
            let s = cell.to_scalar_string()?;
            if has_disallowed_xml_control(&s) {
                return None;
            }
            total_bytes = total_bytes.saturating_add(s.len());
            if total_bytes > MAX_TABLE_PATCH_BYTES {
                return None;
            }
            out_row.push(s);
        }
        rows.push(out_row);
    }
    Some(CopilotOperation::DocTablePatchRows {
        index,
        control_index,
        start_row,
        rows,
        preserve_layout,
    })
}

fn validate_hwp_fill_template_fields_op(
    obj: &[(String, StrictJsonValue)],
) -> Option<CopilotOperation> {
    if !only_allowed_fields(obj, &["kind", "op", "fields"]) {
        return None;
    }
    let raw_fields = StrictJsonValue::get_field(obj, "fields")?.as_object()?;
    if raw_fields.is_empty() || raw_fields.len() > super::redline::MAX_TEMPLATE_FIELDS {
        return None;
    }
    let mut pairs = Vec::with_capacity(raw_fields.len());
    for (k, v) in raw_fields {
        let val = v.as_str()?.to_string();
        pairs.push((k.trim().to_string(), val));
    }
    super::redline::validate_template_field_pairs(&pairs).ok()?;
    Some(CopilotOperation::HwpFillTemplateFields { fields: pairs })
}

fn validate_slide_delete_element_op(
    obj: &[(String, StrictJsonValue)],
    known_slides: Option<usize>,
) -> Option<CopilotOperation> {
    let index = opt_usize(obj, "index").or_else(|| opt_usize(obj, "slideIndex"))?;
    if index >= MAX_SLIDES || known_slides.is_some_and(|n| index >= n) {
        return None;
    }
    let element_id = opt_clean_str(obj, "elementId", 128)??;
    if element_id.is_empty() {
        return None;
    }
    Some(CopilotOperation::SlideDeleteElement { index, element_id })
}

fn validate_slide_update_table_cell_op(
    obj: &[(String, StrictJsonValue)],
    known_slides: Option<usize>,
) -> Option<CopilotOperation> {
    let index = opt_usize(obj, "index").or_else(|| opt_usize(obj, "slideIndex"))?;
    if index >= MAX_SLIDES || known_slides.is_some_and(|n| index >= n) {
        return None;
    }
    let element_id = opt_clean_str(obj, "elementId", 128)??;
    if element_id.is_empty() {
        return None;
    }
    let row = opt_usize(obj, "row")?;
    let col = opt_usize(obj, "col")?;
    if row >= MAX_DOC_TABLE_ROWS || col >= MAX_DOC_TABLE_COLS {
        return None;
    }
    let text = StrictJsonValue::get_str(obj, "text")?;
    if text.len() > 8_192 || has_disallowed_xml_control(text) {
        return None;
    }
    Some(CopilotOperation::SlideUpdateTableCell {
        index,
        element_id,
        row,
        col,
        text: text.to_string(),
    })
}

fn validate_slide_set_theme_background_op(
    obj: &[(String, StrictJsonValue)],
    known_slides: Option<usize>,
) -> Option<CopilotOperation> {
    let index = validate_slide_index_value(StrictJsonValue::get_field(obj, "index"), known_slides)?;
    let bg = StrictJsonValue::get_str(obj, "backgroundColor")?.trim();
    if !is_valid_hex_color(bg) {
        return None;
    }
    Some(CopilotOperation::SlideSetThemeBackground {
        index,
        background_color: bg.to_ascii_uppercase(),
    })
}

fn validate_doc_update_header_footer_op(
    obj: &[(String, StrictJsonValue)],
) -> Option<CopilotOperation> {
    let part = StrictJsonValue::get_str(obj, "part")
        .or_else(|| StrictJsonValue::get_str(obj, "target"))?
        .trim()
        .to_ascii_lowercase();
    if !matches!(part.as_str(), "header" | "footer") {
        return None;
    }
    let text = StrictJsonValue::get_str(obj, "text")?;
    if text.len() > 4_096 || has_disallowed_xml_control(text) {
        return None;
    }
    Some(CopilotOperation::DocUpdateHeaderFooter {
        part,
        text: text.to_string(),
    })
}

fn validate_doc_add_footnote_op(
    req: &CopilotRunRequest,
    obj: &[(String, StrictJsonValue)],
) -> Option<CopilotOperation> {
    let max_para = effective_doc_para_count(req);
    let paragraph_index = opt_usize(obj, "paragraphIndex").or_else(|| opt_usize(obj, "index"))?;
    if paragraph_index >= max_para {
        return None;
    }
    let text = StrictJsonValue::get_str(obj, "text")?.trim();
    if text.is_empty() || text.len() > 4_096 || has_disallowed_xml_control(text) {
        return None;
    }
    Some(CopilotOperation::DocAddFootnote {
        paragraph_index,
        text: text.to_string(),
    })
}

fn validate_pdf_redact_region_op(obj: &[(String, StrictJsonValue)]) -> Option<CopilotOperation> {
    let page = opt_usize(obj, "page")?;
    if page == 0 || page > 10_000 {
        return None;
    }
    let x = opt_coord_i32(obj, "x", 0.0, 10_000.0)??;
    let y = opt_coord_i32(obj, "y", 0.0, 10_000.0)??;
    let width = match StrictJsonValue::get_field(obj, "width") {
        Some(_) => opt_dim_u32(obj, "width", 1.0, 10_000.0)??,
        None => opt_dim_u32(obj, "w", 1.0, 10_000.0)??,
    };
    let height = match StrictJsonValue::get_field(obj, "height") {
        Some(_) => opt_dim_u32(obj, "height", 1.0, 10_000.0)??,
        None => opt_dim_u32(obj, "h", 1.0, 10_000.0)??,
    };
    let verify_zero_residual = match StrictJsonValue::get_field(obj, "verifyZeroResidual") {
        None | Some(StrictJsonValue::Null) => true,
        Some(v) => v.as_bool()?,
    };
    Some(CopilotOperation::PdfRedactRegion {
        page,
        x,
        y,
        width,
        height,
        verify_zero_residual,
    })
}

fn validate_pdf_fill_form_field_op(obj: &[(String, StrictJsonValue)]) -> Option<CopilotOperation> {
    let field_name = opt_clean_str(obj, "fieldName", 256)??;
    if field_name.is_empty() {
        return None;
    }
    let value = StrictJsonValue::get_str(obj, "value")?;
    if value.len() > 4_096 || has_disallowed_xml_control(value) {
        return None;
    }
    Some(CopilotOperation::PdfFillFormField {
        field_name,
        value: value.to_string(),
    })
}

fn check_doc_blocks_href(
    blocks: &[DocBlock],
    allowed_urls: &[String],
    taint: super::taint::SessionTaint,
) -> Result<(), String> {
    for b in blocks {
        match b {
            DocBlock::Heading { text, .. } | DocBlock::Paragraph { text } => {
                super::taint::check_doc_external_href(text, allowed_urls, taint)?;
            }
            DocBlock::List { items, .. } => {
                for item in items {
                    super::taint::check_doc_external_href(item, allowed_urls, taint)?;
                }
            }
            DocBlock::Table { rows, .. } => {
                for row in rows {
                    for cell in row {
                        super::taint::check_doc_external_href(cell, allowed_urls, taint)?;
                    }
                }
            }
        }
    }
    Ok(())
}

fn check_doc_op_external_hrefs(
    op: &CopilotOperation,
    allowed_urls: &[String],
    taint: super::taint::SessionTaint,
) -> Result<(), String> {
    match op {
        CopilotOperation::DocAppend { blocks }
        | CopilotOperation::DocReplaceRange { blocks, .. } => {
            check_doc_blocks_href(blocks, allowed_urls, taint)
        }
        CopilotOperation::DocReplaceParagraphs { replacements } => {
            for r in replacements {
                super::taint::check_doc_external_href(&r.text, allowed_urls, taint)?;
            }
            Ok(())
        }
        CopilotOperation::DocReplaceSpan { replace, .. } => {
            super::taint::check_doc_external_href(replace, allowed_urls, taint)
        }
        CopilotOperation::DocSuggestRedline {
            replacement,
            rationale_comment,
            ..
        } => {
            super::taint::check_doc_external_href(replacement, allowed_urls, taint)?;
            if let Some(c) = rationale_comment {
                super::taint::check_doc_external_href(c, allowed_urls, taint)?;
            }
            Ok(())
        }
        CopilotOperation::DocAddComment { text, .. }
        | CopilotOperation::DocUpdateHeaderFooter { text, .. }
        | CopilotOperation::DocAddFootnote { text, .. } => {
            super::taint::check_doc_external_href(text, allowed_urls, taint)
        }
        CopilotOperation::DocTable(t) => {
            if let Some(text) = &t.text {
                super::taint::check_doc_external_href(text, allowed_urls, taint)?;
            }
            if let Some(paras) = &t.paragraphs {
                for p in paras {
                    super::taint::check_doc_external_href(p, allowed_urls, taint)?;
                }
            }
            if let Some(cells) = &t.cells {
                for row in cells {
                    for cell in row {
                        super::taint::check_doc_external_href(cell, allowed_urls, taint)?;
                    }
                }
            }
            Ok(())
        }
        CopilotOperation::DocTablePatchRows { rows, .. } => {
            for row in rows {
                for cell in row {
                    super::taint::check_doc_external_href(cell, allowed_urls, taint)?;
                }
            }
            Ok(())
        }
        CopilotOperation::HwpFillTemplateFields { fields } => {
            for (_, val) in fields {
                super::taint::check_doc_external_href(val, allowed_urls, taint)?;
            }
            Ok(())
        }
        _ => Ok(()),
    }
}

fn validate_single_operation(
    req: &CopilotRunRequest,
    obj: &[(String, StrictJsonValue)],
    known_slides: Option<usize>,
    allowed_urls: &[String],
    taint: super::taint::SessionTaint,
    security_reason: &mut Option<String>,
) -> Option<CopilotOperation> {
    let kind = StrictJsonValue::get_str(obj, "kind")
        .or_else(|| StrictJsonValue::get_str(obj, "op"))?
        .trim();
    if !op_matches_module(kind, req.module) {
        return None;
    }
    let default_sheet = req
        .context
        .sheet
        .as_ref()
        .map(|s| s.name.as_str())
        .unwrap_or("Sheet1");
    let op = match kind {
        "sheet.write" => {
            validate_sheet_write_op(obj, default_sheet, allowed_urls, taint, security_reason)
        }
        "sheet.format" => validate_sheet_format_op(obj, default_sheet),
        "sheet.chart" => validate_sheet_chart(obj, default_sheet),
        "sheet.table"
        | "sheet.pivot"
        | "sheet.cond_format"
        | "sheet.sort_filter"
        | "sheet.structure"
        | "sheet.note"
        | "sheet.apply_range_formula"
        | "sheet.normalize_column"
        | "sheet.unmerge_fill"
        | "sheet.merge_by_schema"
        | "sheet.add_sheet"
        | "sheet.delete_sheet"
        | "sheet.rename_sheet"
        | "sheet.define_named_range"
        | "sheet.set_validation" => validate_extended_sheet_op(
            kind,
            obj,
            default_sheet,
            allowed_urls,
            taint,
            security_reason,
        ),
        "doc.append" => validate_doc_append_op(req, obj),
        "doc.replace_paragraphs" => validate_doc_replace_paragraphs_op(req, obj),
        "doc.replace_span" => validate_doc_replace_span_op(req, obj),
        "doc.suggest_redline" => validate_doc_suggest_redline_op(req, obj),
        "doc.add_comment" => validate_doc_add_comment_op(req, obj),
        "doc.format_span" => validate_doc_format_span_op(req, obj),
        "doc.format_paragraph" => validate_doc_format_paragraph_op(req, obj),
        "doc.table" => {
            let max_para = effective_doc_para_count(req);
            parse_doc_table_op(obj, max_para)
        }
        "doc.table_patch_rows" => validate_doc_table_patch_rows_op(req, obj),
        "doc.update_header_footer" => validate_doc_update_header_footer_op(obj),
        "doc.add_footnote" => validate_doc_add_footnote_op(req, obj),
        "hwp.fill_template_fields" => validate_hwp_fill_template_fields_op(obj),
        "doc.scrub_pii" => Some(CopilotOperation::DocScrubPii),
        "slide.add" => validate_slide_add_op(obj, known_slides),
        "slide.update" => validate_slide_update_op(obj, known_slides),
        "slide.add_element" => validate_slide_add_element_op(obj, known_slides),
        "slide.delete" => validate_slide_delete_op(obj, known_slides),
        "slide.reorder" => validate_slide_reorder_op(obj, known_slides),
        "slide.update_element" => validate_slide_update_element_op(obj, known_slides),
        "slide.delete_element" => validate_slide_delete_element_op(obj, known_slides),
        "slide.update_table_cell" => validate_slide_update_table_cell_op(obj, known_slides),
        "slide.set_theme_background" => validate_slide_set_theme_background_op(obj, known_slides),
        "base.add_field"
        | "base.add_records"
        | "base.update_records"
        | "base.delete_records"
        | "base.set_view"
        | "board.add_graph"
        | "board.update_node"
        | "board.delete_node" => validate_base_or_board_op(kind, obj),
        "pdf.markup" => validate_pdf_markup_op(obj),
        "pdf.stamp" => Some(CopilotOperation::PdfStamp {
            text: clean_pdf_text(
                StrictJsonValue::get_str(obj, "text")?,
                MAX_PDF_OVERLAY_CHARS,
            )?,
        }),
        "pdf.watermark" => Some(CopilotOperation::PdfWatermark {
            text: clean_pdf_text(
                StrictJsonValue::get_str(obj, "text")?,
                MAX_PDF_OVERLAY_CHARS,
            )?,
        }),
        "pdf.rotate" => validate_pdf_rotate_op(obj),
        "pdf.redact_region" => validate_pdf_redact_region_op(obj),
        "pdf.fill_form_field" => validate_pdf_fill_form_field_op(obj),
        _ => None,
    }?;
    if let Err(msg) = check_doc_op_external_hrefs(&op, allowed_urls, taint) {
        *security_reason = Some(format!("{kind}: {msg}"));
        return None;
    }
    Some(op)
}

pub fn validate_locations(items: &[StrictJsonValue]) -> Vec<CopilotLocation> {
    let mut out = Vec::new();
    for item in items.iter().take(MAX_LLM_LOCATIONS) {
        let Some(obj) = item.as_object() else {
            continue;
        };
        let Some(module) = StrictJsonValue::get_str(obj, "module").filter(|m| {
            matches!(
                *m,
                "SHEET" | "DOC" | "HWP" | "SLIDE" | "PDF" | "BASE" | "BOARD"
            )
        }) else {
            continue;
        };
        let Some(label) = StrictJsonValue::get_str(obj, "label").filter(|l| !l.trim().is_empty())
        else {
            continue;
        };
        out.push(CopilotLocation {
            module: module.to_string(),
            label: label.to_string(),
            sheet: StrictJsonValue::get_str(obj, "sheet").map(ToString::to_string),
            range: StrictJsonValue::get_str(obj, "range")
                .filter(|r| is_valid_range_ref(r))
                .map(ToString::to_string),
            paragraph_index: opt_usize(obj, "paragraphIndex"),
            slide_index: opt_usize(obj, "slideIndex"),
            page: opt_usize(obj, "page").filter(|p| *p >= 1 && *p <= 10_000),
        });
    }
    out
}

/// `Some(None)`: 없음, `Some(Some(n))`: 범위 안의 값, `None`: 있지만 범위 밖이거나 정수가 아님.
fn opt_dimension(
    obj: &[(String, StrictJsonValue)],
    key: &str,
    min: u64,
    max: u64,
) -> Option<Option<u32>> {
    match StrictJsonValue::get_field(obj, key) {
        None | Some(StrictJsonValue::Null) => Some(None),
        Some(v) => v
            .as_u64()
            .filter(|n| (min..=max).contains(n))
            .and_then(|n| u32::try_from(n).ok())
            .map(Some),
    }
}

fn validate_sheet_chart(
    obj: &[(String, StrictJsonValue)],
    default_sheet: &str,
) -> Option<CopilotOperation> {
    let data_range = StrictJsonValue::get_str(obj, "dataRange")
        .or_else(|| StrictJsonValue::get_str(obj, "range"))?
        .trim();
    let range = parse_bounded_range(data_range)?;
    if range.cell_count() < 2 {
        return None;
    }
    let chart_type =
        ChartType::parse(StrictJsonValue::get_str(obj, "chartType").unwrap_or("column"))?;
    let legend = match StrictJsonValue::get_str(obj, "legend") {
        None => ChartLegend::Right,
        Some(raw) => ChartLegend::parse(raw)?,
    };
    let switch_row_col = StrictJsonValue::get_field(obj, "switchRowCol")
        .and_then(StrictJsonValue::as_bool)
        == Some(true);
    let (rows, cols) = range.dimensions();
    if (if switch_row_col { rows } else { cols }) > MAX_CHART_SERIES + 1 {
        return None;
    }
    let title = StrictJsonValue::get_str(obj, "title").unwrap_or("").trim();
    if title.chars().count() > MAX_CHART_TITLE_CHARS || title.chars().any(char::is_control) {
        return None;
    }
    Some(CopilotOperation::SheetChart {
        sheet: StrictJsonValue::get_str(obj, "sheet")
            .unwrap_or(default_sheet)
            .to_string(),
        chart_type,
        data_range: data_range.to_string(),
        title: title.to_string(),
        legend,
        switch_row_col,
        width: opt_dimension(obj, "width", MIN_CHART_WIDTH, MAX_CHART_WIDTH)?,
        height: opt_dimension(obj, "height", MIN_CHART_HEIGHT, MAX_CHART_HEIGHT)?,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::copilot::op_serialize::write_operation_json;

    fn hwp_request() -> CopilotRunRequest {
        let raw = r#"{"action":"copilot_run","mode":"edit","module":"HWP","prompt":"점검","selection":{"paragraphIndex":0},"provider":{"kind":"openai","baseUrl":"https://93.184.216.34/v1","model":"gpt-4o"},"context":{"doc":{"paragraphs":["첫째 문단","둘째 문단","셋째 문단"]}}}"#;
        let obj = StrictJsonValue::parse(raw).unwrap();
        crate::copilot::types::parse_run_request(obj.as_object().unwrap()).unwrap()
    }

    fn accepted(raw: &str) -> ValidatedOperations {
        let items = StrictJsonValue::parse(raw).unwrap();
        validate_operations(&hwp_request(), items.as_array().unwrap())
    }

    fn serialized(raw: &str) -> String {
        let res = accepted(raw);
        assert_eq!(res.dropped, 0, "{:?}", res.dropped_reasons);
        let mut out = String::new();
        write_operation_json(&mut out, &res.operations[0]);
        out
    }

    #[test]
    fn hwp_rich_and_table_operations_validate_and_serialize() {
        let res = accepted(
            r##"[
              {"kind":"doc.replace_span","index":0,"search":"문단","replace":"<strong>강조</strong>"},
              {"kind":"doc.replace_paragraphs","startIndex":2,"endIndex":2,"blocks":[{"table":{"rows":[["a","b"]]}},{"heading":2,"text":"<em>제목</em>"}]},
              {"kind":"doc.append","blocks":[{"list":"ordered","items":["하나","둘"]}]},
              {"kind":"doc.format_span","index":0,"search":"강조","occurrence":0,"format":{"bold":true,"color":"#abc"}},
              {"kind":"doc.format_span","index":0,"start":0,"end":2,"format":{"italic":true}},
              {"kind":"doc.format_paragraph","index":1,"format":{"alignment":"center","lineSpacing":180}},
              {"kind":"doc.table","index":2,"action":"create","rows":2,"cols":2,"cells":[["a","b"],["c","d"]],"headerRow":true},
              {"kind":"doc.table","index":1,"action":"replace_cell","controlIndex":1,"row":0,"col":1,"paragraphs":["<em>x</em>"]},
              {"kind":"doc.table","index":1,"action":"format_cell","controlIndex":1,"cellIndex":2,"format":{"underline":true},"paragraphFormat":{"alignment":"right"}},
              {"kind":"doc.table","index":1,"action":"insert_row","controlIndex":1,"row":0,"below":false},
              {"kind":"doc.table","index":1,"action":"delete_column","controlIndex":1,"col":1},
              {"kind":"doc.table","index":1,"action":"merge_cells","startRow":0,"startCol":0,"endRow":0,"endCol":1},
              {"kind":"doc.table","index":1,"action":"split_cell","row":1,"col":1}
            ]"##,
        );
        assert_eq!(res.dropped, 0, "{:?}", res.dropped_reasons);
        assert_eq!(res.operations.len(), 13);
        let fmt = serialized(
            r##"[{"kind":"doc.format_span","index":0,"search":"강조","format":{"bold":true,"color":"#abc"}}]"##,
        );
        assert!(fmt.contains(r#""kind":"doc.format_span""#));
        assert!(fmt.contains(r##""textColor":"#AABBCC""##));
        let table = serialized(
            r#"[{"kind":"doc.table","index":1,"action":"split_cell","controlIndex":2,"row":1,"col":1}]"#,
        );
        assert!(table.contains(r#""controlIndex":2"#));
        assert!(table.contains(r#""row":1,"col":1"#));
    }

    #[test]
    fn malformed_hwp_rich_and_table_operations_are_dropped() {
        for bad in [
            r#"{"kind":"doc.format_span","index":0,"search":"x","format":{}}"#,
            r#"{"kind":"doc.format_span","index":0,"search":"x","start":0,"end":1,"format":{"bold":true}}"#,
            r#"{"kind":"doc.format_span","index":0,"search":"x","format":{"unknown":true}}"#,
            r#"{"kind":"doc.format_paragraph","index":0,"format":{"alignment":"diagonal"}}"#,
            r#"{"kind":"doc.table","index":1,"action":"create","rows":2,"cols":2,"cells":[["only"]]}"#,
            r#"{"kind":"doc.table","index":1,"action":"insert_column"}"#,
            r#"{"kind":"doc.table","index":1,"action":"split_cell","row":1}"#,
            r#"{"kind":"doc.table","index":1,"action":"replace_cell","row":0,"col":1,"text":"x","paragraphs":["y"]}"#,
            r#"{"kind":"doc.table","index":1,"action":"bogus"}"#,
            r#"{"kind":"doc.table","index":1,"action":"delete_row","row":1,"extra":true}"#,
        ] {
            let res = accepted(&format!("[{bad}]"));
            assert_eq!(res.operations.len(), 0, "accepted {bad}");
            assert_eq!(res.dropped, 1, "did not count dropped {bad}");
        }
    }

    #[test]
    fn vector_ops_and_doc_table_patch_rows_validate_serialize_and_fail_closed() {
        let sheet_raw = r#"{"action":"copilot_run","mode":"edit","module":"SHEET","prompt":"정리","provider":{"kind":"openai","baseUrl":"https://93.184.216.34/v1","model":"gpt-4o"},"context":{"sheet":{"name":"Data","cells":[]}}}"#;
        let sheet_obj = StrictJsonValue::parse(sheet_raw).unwrap();
        let sheet_req =
            crate::copilot::types::parse_run_request(sheet_obj.as_object().unwrap()).unwrap();

        let valid_sheet_ops = StrictJsonValue::parse(
            r#"[
              {"kind":"sheet.apply_range_formula","sheet":"Data","range":"G2:G50000","formula":"=SUM(B2:F2)"},
              {"kind":"sheet.normalize_column","sheet":"Data","range":"B2:B50000","normalizer":"date_iso","locale":"ko-KR"},
              {"kind":"sheet.merge_by_schema","sourceSheets":["Q1","Q2"],"targetSheet":"All","headerAliases":{"이름":["Name","성명"]},"deduplicateBy":"이름","includeSourceCol":true}
            ]"#,
        )
        .unwrap();
        let res = validate_operations(&sheet_req, valid_sheet_ops.as_array().unwrap());
        assert_eq!(res.dropped, 0, "{:?}", res.dropped_reasons);
        assert_eq!(res.operations.len(), 3);
        let mut s_out = String::new();
        write_operation_json(&mut s_out, &res.operations[0]);
        assert!(s_out.contains(r#""kind":"sheet.apply_range_formula""#));
        assert!(s_out.contains(r#""range":"G2:G50000""#));

        // Fail-Closed oversized / invalid sheet vector ops
        for bad in [
            r#"{"kind":"sheet.apply_range_formula","range":"A1:Z10000","formula":"=1+1"}"#,
            r#"{"kind":"sheet.apply_range_formula","range":"A1:A10","formula":"=SUM("}"#,
            r#"{"kind":"sheet.normalize_column","range":"A1:A10","normalizer":"exec_shell"}"#,
            r#"{"kind":"sheet.merge_by_schema","sourceSheets":[],"targetSheet":"All"}"#,
            r#"{"kind":"sheet.merge_by_schema","sourceSheets":["Q1"],"targetSheet":"Bad/Name"}"#,
        ] {
            let items = StrictJsonValue::parse(&format!("[{bad}]")).unwrap();
            let r = validate_operations(&sheet_req, items.as_array().unwrap());
            assert_eq!(r.operations.len(), 0, "should reject {bad}");
            assert_eq!(r.dropped, 1);
        }

        // doc.table_patch_rows accepted on HWP and DOC
        let patch_ok = accepted(
            r#"[{"kind":"doc.table_patch_rows","index":1,"controlIndex":0,"startRow":2,"rows":[["항목","값"],["매출","100"]],"preserveLayout":true}]"#,
        );
        assert_eq!(patch_ok.dropped, 0, "{:?}", patch_ok.dropped_reasons);
        assert_eq!(patch_ok.operations.len(), 1);
        let mut d_out = String::new();
        write_operation_json(&mut d_out, &patch_ok.operations[0]);
        assert!(d_out.contains(r#""kind":"doc.table_patch_rows""#));
        assert!(d_out.contains(r#""preserveLayout":true"#));

        // Fail-Closed oversized (>256 rows) or unknown field or out-of-range index on doc.table_patch_rows
        let too_many_rows = format!(
            r#"[{{"kind":"doc.table_patch_rows","index":0,"startRow":0,"rows":[{}]}}]"#,
            vec![r#"["a"]"#; 257].join(",")
        );
        let r_rows = accepted(&too_many_rows);
        assert_eq!(r_rows.operations.len(), 0);
        assert_eq!(r_rows.dropped, 1);

        let extra_field = accepted(
            r#"[{"kind":"doc.table_patch_rows","index":0,"startRow":0,"rows":[["a"]],"extra":1}]"#,
        );
        assert_eq!(extra_field.operations.len(), 0);
    }

    #[test]
    fn hwp_fill_template_fields_validates_serializes_and_fails_closed() {
        let ok = accepted(
            r#"[{"kind":"hwp.fill_template_fields","fields":{"기관명":"서울특별시","작성일":"2026-12-29"}}]"#,
        );
        assert_eq!(ok.dropped, 0, "{:?}", ok.dropped_reasons);
        assert_eq!(ok.operations.len(), 1);
        let mut out = String::new();
        write_operation_json(&mut out, &ok.operations[0]);
        assert!(
            out.contains(r#""kind":"hwp.fill_template_fields""#),
            "{out}"
        );
        assert!(out.contains(r#""기관명":"서울특별시""#), "{out}");

        // Rejected on non-HWP module (SHEET)
        let sheet_raw = r#"{"action":"copilot_run","mode":"edit","module":"SHEET","prompt":"채우기","provider":{"kind":"openai","baseUrl":"https://93.184.216.34/v1","model":"gpt-4o"},"context":{"sheet":{"name":"S1","cells":[]}}}"#;
        let sheet_obj = StrictJsonValue::parse(sheet_raw).unwrap();
        let sheet_req =
            crate::copilot::types::parse_run_request(sheet_obj.as_object().unwrap()).unwrap();
        let on_sheet = validate_operations(
            &sheet_req,
            StrictJsonValue::parse(r#"[{"kind":"hwp.fill_template_fields","fields":{"a":"b"}}]"#)
                .unwrap()
                .as_array()
                .unwrap(),
        );
        assert_eq!(on_sheet.operations.len(), 0);
        assert_eq!(on_sheet.dropped, 1);

        // Fail-Closed cases: empty fields, empty key, control char, oversized value, >128 keys, extra field
        let too_many_keys: String = (0..129)
            .map(|i| format!(r#""k{i}":"v""#))
            .collect::<Vec<_>>()
            .join(",");
        let big_val = "x".repeat(8_193);
        for bad in [
            r#"{"kind":"hwp.fill_template_fields","fields":{}}"#.to_string(),
            r#"{"kind":"hwp.fill_template_fields","fields":{"   ":"v"}}"#.to_string(),
            r#"{"kind":"hwp.fill_template_fields","fields":{"k":"bad\u0007"}}"#.to_string(),
            format!(r#"{{"kind":"hwp.fill_template_fields","fields":{{"k":"{big_val}"}}}}"#),
            format!(r#"{{"kind":"hwp.fill_template_fields","fields":{{{too_many_keys}}}}}"#),
            r#"{"kind":"hwp.fill_template_fields","fields":{"k":"v"},"extra":true}"#.to_string(),
        ] {
            let res = accepted(&format!("[{bad}]"));
            assert_eq!(res.operations.len(), 0, "should reject {bad}");
            assert_eq!(res.dropped, 1);
        }
    }

    #[test]
    fn doc_format_paragraph_accepts_paragraph_format_alias_and_rejects_both() {
        let with_alias = accepted(
            r#"[{"kind":"doc.format_paragraph","index":0,"paragraphFormat":{"alignment":"center","lineSpacing":160}}]"#,
        );
        assert_eq!(with_alias.dropped, 0, "{:?}", with_alias.dropped_reasons);
        assert_eq!(with_alias.operations.len(), 1);

        let with_format = accepted(
            r#"[{"kind":"doc.format_paragraph","index":0,"format":{"alignment":"right"}}]"#,
        );
        assert_eq!(with_format.dropped, 0, "{:?}", with_format.dropped_reasons);
        assert_eq!(with_format.operations.len(), 1);

        let with_both = accepted(
            r#"[{"kind":"doc.format_paragraph","index":0,"format":{"alignment":"left"},"paragraphFormat":{"alignment":"right"}}]"#,
        );
        assert_eq!(with_both.operations.len(), 0);
        assert_eq!(with_both.dropped, 1);
    }
}
