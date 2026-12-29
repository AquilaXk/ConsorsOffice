//! 검증에서 버려진 코파일럿 연산의 구체적 사유·좌표·검색어 요약(`droppedReasons`, 최대 8건) 생성기.

use consorsoffice_formats::StrictJsonValue;

use super::cache::clamp_utf8_boundary;
use super::delta::MAX_DELTA_TEXT_BYTES;
use super::types::{
    is_valid_a1_coord, is_valid_range_ref, CopilotModule, CopilotRunRequest, MAX_LLM_OPERATIONS,
    MAX_PROMPT_CONTEXT_BYTES, MAX_SHEET_WRITE_CELLS, MAX_SLIDES,
};

pub const MAX_DROPPED_REASONS: usize = 8;
const MAX_REASON_BYTES: usize = 240;

pub fn push_reason(reasons: &mut Vec<String>, raw: String) {
    if reasons.len() >= MAX_DROPPED_REASONS {
        return;
    }
    let clean = raw.replace(['\r', '\n'], " ");
    let clipped = if clean.len() > MAX_REASON_BYTES {
        let cut = clamp_utf8_boundary(&clean, MAX_REASON_BYTES.saturating_sub(3));
        format!("{}...", &clean[..cut])
    } else {
        clean
    };
    if !clipped.is_empty() && !reasons.iter().any(|existing| existing == &clipped) {
        reasons.push(clipped);
    }
}

fn opt_usize_val(obj: &[(String, StrictJsonValue)], key: &str) -> Option<usize> {
    StrictJsonValue::get_field(obj, key)
        .and_then(StrictJsonValue::as_u64)
        .and_then(|v| usize::try_from(v).ok())
}

pub fn effective_doc_para_count(req: &CopilotRunRequest) -> usize {
    if let Some(delta_total) = req
        .context_delta
        .as_ref()
        .and_then(|d| d.doc_total_paragraphs)
    {
        return delta_total;
    }
    req.context
        .doc
        .as_ref()
        .map(|d| d.paragraphs.len() + d.omitted_paragraphs)
        .unwrap_or(usize::MAX)
}

pub fn effective_doc_para_text(req: &CopilotRunRequest, index: usize) -> Option<&str> {
    if let Some(delta) = &req.context_delta {
        if let Some((_, text)) = delta
            .updated_paragraphs
            .iter()
            .rev()
            .find(|(idx, _)| *idx == index)
        {
            return Some(text.as_str());
        }
    }
    req.context
        .doc
        .as_ref()
        .and_then(|d| d.paragraphs.get(index))
        .and_then(|slot| slot.as_deref())
}

pub fn effective_slide_count(req: &CopilotRunRequest) -> Option<usize> {
    req.context_delta
        .as_ref()
        .and_then(|d| d.slide_count)
        .or_else(|| req.context.slide.as_ref().map(|s| s.slides.len()))
}

fn clip_snippet(text: &str, max_bytes: usize) -> &str {
    if text.len() <= max_bytes {
        text
    } else {
        &text[..clamp_utf8_boundary(text, max_bytes)]
    }
}

pub fn diagnose_dropped_op(
    req: &CopilotRunRequest,
    obj: &[(String, StrictJsonValue)],
    known_slides: Option<usize>,
    op_matches: bool,
    plain_hits_fn: impl Fn(&str, &str) -> (usize, usize),
) -> String {
    let kind = StrictJsonValue::get_str(obj, "kind")
        .or_else(|| StrictJsonValue::get_str(obj, "op"))
        .map(str::trim)
        .unwrap_or("");
    if kind.is_empty() {
        return "연산 객체에 'kind' 또는 'op' 필드가 없습니다.".to_string();
    }
    if !op_matches {
        return format!(
            "연산 '{kind}'은(는) {} 모듈에서 허용되지 않습니다.",
            req.module.as_str()
        );
    }
    match kind {
        "doc.replace_span" => {
            let max_para = effective_doc_para_count(req);
            let Some(index) = opt_usize_val(obj, "index") else {
                return "doc.replace_span: 'index'(문단 번호)가 빠졌거나 음수입니다.".to_string();
            };
            if index >= max_para {
                return format!(
                    "doc.replace_span: 문단 인덱스 {index}가 문서 범위(0..{max_para})를 벗어났습니다."
                );
            }
            let search = StrictJsonValue::get_str(obj, "search").unwrap_or("");
            let replace = StrictJsonValue::get_str(obj, "replace").unwrap_or("");
            if search.trim().is_empty() || search.len() > MAX_DELTA_TEXT_BYTES {
                return format!(
                    "doc.replace_span(index={index}): 'search'가 비어 있거나 너무 깁니다."
                );
            }
            if replace.len() > MAX_PROMPT_CONTEXT_BYTES {
                return format!(
                    "doc.replace_span(index={index}): 'replace' 길이가 상한을 초과했습니다."
                );
            }
            if let Some(para_text) = effective_doc_para_text(req, index) {
                let (plain_hits, raw_hits) = plain_hits_fn(para_text, search);
                let snippet = clip_snippet(search, 48);
                if plain_hits > 1 || (plain_hits == 0 && raw_hits > 1) {
                    return format!(
                        "doc.replace_span(index={index}): search='{snippet}'가 문단에서 여러 번 일치해 모호합니다."
                    );
                }
                return format!(
                    "doc.replace_span(index={index}): search='{snippet}'가 대상 문단에서 일치하지 않습니다."
                );
            }
            format!("doc.replace_span(index={index}): 형식이 유효하지 않습니다.")
        }
        "doc.suggest_redline" | "doc.add_comment" => {
            let max_para = effective_doc_para_count(req);
            let Some(index) =
                opt_usize_val(obj, "paragraphIndex").or_else(|| opt_usize_val(obj, "index"))
            else {
                return format!("{kind}: 'paragraphIndex'(문단 번호)가 빠졌거나 음수입니다.");
            };
            if index >= max_para {
                return format!(
                    "{kind}: 문단 인덱스 {index}가 문서 범위(0..{max_para})를 벗어났습니다."
                );
            }
            let target_span = StrictJsonValue::get_str(obj, "targetSpan").unwrap_or("");
            if target_span.trim().is_empty() || target_span.len() > MAX_DELTA_TEXT_BYTES {
                return format!(
                    "{kind}(paragraphIndex={index}): 'targetSpan'이 비어 있거나 너무 깁니다."
                );
            }
            if kind == "doc.suggest_redline" {
                let replacement = StrictJsonValue::get_str(obj, "replacement").unwrap_or("");
                if replacement.len() > MAX_PROMPT_CONTEXT_BYTES {
                    return format!(
                        "{kind}(paragraphIndex={index}): 'replacement' 길이가 상한을 초과했습니다."
                    );
                }
            } else {
                let text = StrictJsonValue::get_str(obj, "text").unwrap_or("");
                if text.trim().is_empty() || text.len() > MAX_DELTA_TEXT_BYTES {
                    return format!(
                        "{kind}(paragraphIndex={index}): 'text'가 비어 있거나 너무 깁니다."
                    );
                }
            }
            if let Some(para_text) = effective_doc_para_text(req, index) {
                let (plain_hits, raw_hits) = plain_hits_fn(para_text, target_span);
                let snippet = clip_snippet(target_span, 48);
                if plain_hits > 1 || (plain_hits == 0 && raw_hits > 1) {
                    return format!(
                        "{kind}(paragraphIndex={index}): targetSpan='{snippet}'가 문단에서 여러 번 일치해 모호합니다."
                    );
                }
                if plain_hits == 0 && raw_hits == 0 {
                    return format!(
                        "{kind}(paragraphIndex={index}): targetSpan='{snippet}'가 대상 문단에서 일치하지 않습니다."
                    );
                }
            }
            format!("{kind}(paragraphIndex={index}): 형식이 유효하지 않습니다.")
        }
        "doc.replace_paragraphs" => {
            let max_para = effective_doc_para_count(req);
            if let Some(s) = opt_usize_val(obj, "startIndex") {
                let e = opt_usize_val(obj, "endIndex").unwrap_or(s);
                if s > e || e >= max_para {
                    return format!(
                        "doc.replace_paragraphs: 범위 [{s}..{e}]가 문서 범위(0..{max_para}) 밖입니다."
                    );
                }
            }
            if let Some(arr) =
                StrictJsonValue::get_field(obj, "replacements").and_then(StrictJsonValue::as_array)
            {
                for item in arr {
                    if let Some(r_obj) = item.as_object() {
                        if let Some(idx) = opt_usize_val(r_obj, "index") {
                            if idx >= max_para {
                                return format!(
                                    "doc.replace_paragraphs: 문단 인덱스 {idx}가 범위(0..{max_para})를 벗어났습니다."
                                );
                            }
                        }
                    }
                }
            }
            if req.module == CopilotModule::Hwp {
                return "doc.replace_paragraphs(HWP): 문단 인덱스·범위·표 블록 셀 개수/글자 수·서식 태그를 확인하세요."
                    .to_string();
            }
            "doc.replace_paragraphs: replacements 또는 blocks/startIndex/endIndex 형식이 잘못되었습니다."
                .to_string()
        }
        "hwp.fill_template_fields" => {
            "hwp.fill_template_fields: fields 객체(1..=128개, 키<=128B, 값<=8KiB, 제어문자 불가) 형식을 확인하세요."
                .to_string()
        }
        "sheet.write" => {
            if let Some(range) = StrictJsonValue::get_str(obj, "range") {
                if !is_valid_range_ref(range) {
                    return format!(
                        "sheet.write: 잘못된 범위 '{}'",
                        clip_snippet(range.trim(), 40)
                    );
                }
            }
            if let Some(cells) =
                StrictJsonValue::get_field(obj, "cells").and_then(StrictJsonValue::as_array)
            {
                if cells.is_empty() || cells.len() > MAX_SHEET_WRITE_CELLS {
                    return format!(
                        "sheet.write: cells 개수({})가 허용 범위(1..={MAX_SHEET_WRITE_CELLS}) 밖입니다.",
                        cells.len()
                    );
                }
                for c in cells {
                    if let Some(coord) = c
                        .as_object()
                        .and_then(|co| StrictJsonValue::get_str(co, "coord"))
                    {
                        if !is_valid_a1_coord(coord) {
                            return format!(
                                "sheet.write: 잘못된 셀 좌표 '{}'",
                                clip_snippet(coord.trim(), 32)
                            );
                        }
                    }
                }
            }
            "sheet.write: cells 배열 또는 좌표·서식 필드가 올바르지 않습니다.".to_string()
        }
        "sheet.format" => {
            let range = StrictJsonValue::get_str(obj, "range").unwrap_or("").trim();
            if range.is_empty() || !is_valid_range_ref(range) {
                return format!(
                    "sheet.format: field 'range' is missing or invalid ('{}'); expected A1 range e.g. \"A1:D10\"",
                    clip_snippet(range, 32)
                );
            }
            "sheet.format: check optional fields fill/color (#RRGGBB), bold (bool), numFmt (<=64 chars); e.g. {\"kind\":\"sheet.format\",\"range\":\"A1:D1\",\"bold\":true}".to_string()
        }
        "sheet.chart" => {
            let range = StrictJsonValue::get_str(obj, "dataRange")
                .or_else(|| StrictJsonValue::get_str(obj, "range"))
                .unwrap_or("")
                .trim();
            if range.is_empty() || !is_valid_range_ref(range) {
                return format!(
                    "sheet.chart: field 'dataRange' is missing or invalid ('{}'); expected A1 range with >=2 cells e.g. \"A1:C10\"",
                    clip_snippet(range, 32)
                );
            }
            if let Some(ct) = StrictJsonValue::get_str(obj, "chartType").map(str::trim) {
                if !matches!(ct, "column" | "bar" | "line" | "pie" | "scatter") {
                    return format!(
                        "sheet.chart: invalid enum 'chartType'='{}' (allowed: column|bar|line|pie|scatter)",
                        clip_snippet(ct, 24)
                    );
                }
            }
            if let Some(lg) = StrictJsonValue::get_str(obj, "legend").map(str::trim) {
                if !matches!(lg, "right" | "bottom" | "top" | "left" | "none") {
                    return format!(
                        "sheet.chart: invalid enum 'legend'='{}' (allowed: right|bottom|top|left|none)",
                        clip_snippet(lg, 24)
                    );
                }
            }
            "sheet.chart: check dataRange (>=2 cells, <=33 series), title (<=160 chars), width (180..1600), height (140..1200)".to_string()
        }
        "sheet.table" => {
            let action = StrictJsonValue::get_str(obj, "action").unwrap_or("create").trim();
            if !matches!(action, "create" | "style" | "total_row" | "to_range") {
                return format!(
                    "sheet.table: invalid enum 'action'='{}' (allowed: create|style|total_row|to_range)",
                    clip_snippet(action, 24)
                );
            }
            let range = StrictJsonValue::get_str(obj, "range").unwrap_or("").trim();
            if action == "create" && (range.is_empty() || !is_valid_range_ref(range)) {
                return "sheet.table: action='create' requires valid A1 'range' e.g. {\"kind\":\"sheet.table\",\"action\":\"create\",\"range\":\"A1:D10\"}".to_string();
            }
            format!("sheet.table: invalid field value (range='{}', tableName <=64B, style <=32B)", clip_snippet(range, 32))
        }
        "sheet.pivot" => {
            let src = StrictJsonValue::get_str(obj, "sourceRange")
                .or_else(|| StrictJsonValue::get_str(obj, "range"))
                .unwrap_or("")
                .trim();
            if src.is_empty() || !is_valid_range_ref(src) {
                return format!(
                    "sheet.pivot: field 'sourceRange' is missing or invalid ('{}'); e.g. \"A1:D20\"",
                    clip_snippet(src, 32)
                );
            }
            let dest = StrictJsonValue::get_str(obj, "destCell").unwrap_or("F1").trim();
            if !is_valid_a1_coord(dest) {
                return format!(
                    "sheet.pivot: invalid A1 cell 'destCell'='{}' (expected e.g. \"F1\")",
                    clip_snippet(dest, 24)
                );
            }
            if StrictJsonValue::get_str(obj, "rowField").map(str::trim).unwrap_or("").is_empty() {
                return "sheet.pivot: missing required string field 'rowField' (header column name)".to_string();
            }
            if StrictJsonValue::get_str(obj, "valueField").map(str::trim).unwrap_or("").is_empty() {
                return "sheet.pivot: missing required string field 'valueField' (numeric column name)".to_string();
            }
            let agg = StrictJsonValue::get_str(obj, "agg").unwrap_or("sum").trim().to_ascii_lowercase();
            if !matches!(agg.as_str(), "sum" | "count" | "average" | "min" | "max") {
                return format!(
                    "sheet.pivot: invalid enum 'agg'='{}' (allowed: sum|count|average|min|max)",
                    clip_snippet(&agg, 24)
                );
            }
            "sheet.pivot: check field lengths (rowField/colField/valueField <=128B, destSheet <=64B)".to_string()
        }
        "sheet.cond_format" => {
            let range = StrictJsonValue::get_str(obj, "range").unwrap_or("").trim();
            if range.is_empty() || !is_valid_range_ref(range) {
                return format!(
                    "sheet.cond_format: field 'range' is missing or invalid ('{}')",
                    clip_snippet(range, 32)
                );
            }
            let preset = StrictJsonValue::get_str(obj, "preset").unwrap_or("").trim();
            if preset.is_empty()
                || !matches!(
                    preset,
                    "greaterThan"
                        | "lessThan"
                        | "between"
                        | "equal"
                        | "textContains"
                        | "duplicateValues"
                        | "top10"
                        | "aboveAverage"
                        | "belowAverage"
                        | "dataBar"
                        | "colorScale"
                        | "iconSet"
                )
            {
                return format!(
                    "sheet.cond_format: invalid enum 'preset'='{}' (allowed: greaterThan|lessThan|between|equal|textContains|duplicateValues|top10|aboveAverage|belowAverage|dataBar|colorScale|iconSet)",
                    clip_snippet(preset, 24)
                );
            }
            "sheet.cond_format: check value1/value2 (<=128B) and fill/color (#RRGGBB)".to_string()
        }
        "sheet.sort_filter" => {
            let action = StrictJsonValue::get_str(obj, "action").unwrap_or("").trim();
            if !matches!(action, "sort" | "filter" | "clear_filter") {
                return format!(
                    "sheet.sort_filter: invalid enum 'action'='{}' (allowed: sort|filter|clear_filter)",
                    clip_snippet(action, 24)
                );
            }
            let range = StrictJsonValue::get_str(obj, "range").unwrap_or("").trim();
            if range.is_empty() || !is_valid_range_ref(range) {
                return format!(
                    "sheet.sort_filter: field 'range' is missing or invalid ('{}')",
                    clip_snippet(range, 32)
                );
            }
            "sheet.sort_filter: check colOffset (<64), ascending (bool), query (<=256B)".to_string()
        }
        "sheet.structure" => {
            let action = StrictJsonValue::get_str(obj, "action").unwrap_or("").trim();
            if !matches!(
                action,
                "insert_rows" | "delete_rows" | "insert_cols" | "delete_cols" | "freeze" | "unfreeze"
            ) {
                return format!(
                    "sheet.structure: invalid enum 'action'='{}' (allowed: insert_rows|delete_rows|insert_cols|delete_cols|freeze|unfreeze)",
                    clip_snippet(action, 24)
                );
            }
            "sheet.structure: check 'index' (0..=10000), 'count' (1..=64), 'freezeCols' (0..=64)".to_string()
        }
        "sheet.apply_range_formula" => {
            let range = StrictJsonValue::get_str(obj, "range").unwrap_or("").trim();
            if range.is_empty() || super::types::parse_bounded_vector_range(range).is_none() {
                return format!(
                    "sheet.apply_range_formula: field 'range' is missing, invalid, or exceeds 250,000 cells ('{}')",
                    clip_snippet(range, 32)
                );
            }
            let formula = StrictJsonValue::get_str(obj, "formula").unwrap_or("").trim();
            if !formula.starts_with('=') {
                return "sheet.apply_range_formula: field 'formula' must start with '=' e.g. \"=SUM(B2:F2)\"".to_string();
            }
            format!(
                "sheet.apply_range_formula: formula syntax error in '{}'",
                clip_snippet(formula, 48)
            )
        }
        "sheet.normalize_column" => {
            let normalizer = StrictJsonValue::get_str(obj, "normalizer").unwrap_or("").trim();
            if !matches!(
                normalizer,
                "trim_whitespace"
                    | "collapse_spaces"
                    | "date_iso"
                    | "number_clean"
                    | "uppercase"
                    | "lowercase"
                    | "phone_kr"
            ) {
                return format!(
                    "sheet.normalize_column: invalid enum 'normalizer'='{}' (allowed: trim_whitespace|collapse_spaces|date_iso|number_clean|uppercase|lowercase|phone_kr)",
                    clip_snippet(normalizer, 24)
                );
            }
            "sheet.normalize_column: field 'range' must be valid A1 range (<=250,000 cells)".to_string()
        }
        "sheet.merge_by_schema" => {
            "sheet.merge_by_schema: requires non-empty 'sourceSheets' (1..=32) and valid 'targetSheet' name (no \\ / ? * [ ] :)".to_string()
        }
        "sheet.add_sheet" => {
            let name = StrictJsonValue::get_str(obj, "name").unwrap_or("").trim();
            format!(
                "sheet.add_sheet: invalid or missing 'name'='{}' (non-empty <=31 chars, no \\ / ? * [ ] :)",
                clip_snippet(name, 32)
            )
        }
        "sheet.delete_sheet" => {
            "sheet.delete_sheet: missing required non-empty string field 'sheet'".to_string()
        }
        "sheet.rename_sheet" => {
            "sheet.rename_sheet: requires non-empty 'sheet' and valid distinct 'newName' (<=31 chars, no \\ / ? * [ ] :)".to_string()
        }
        "sheet.define_named_range" => {
            "sheet.define_named_range: requires valid defined 'name' (1..=64 chars, not A1 coord), 'sheet', and bounded A1 'range'".to_string()
        }
        "sheet.set_validation" => {
            "sheet.set_validation: requires bounded A1 'range', 'validationType' (list|whole|decimal|date|textLength|custom), and non-empty 'values' for list".to_string()
        }
        "doc.update_header_footer" => {
            "doc.update_header_footer: requires 'part' (header|footer) and 'text' (<=4096 B, no control chars)".to_string()
        }
        "doc.add_footnote" => {
            "doc.add_footnote: requires valid 'paragraphIndex' within document range and non-empty 'text' (<=4096 B)".to_string()
        }
        "slide.delete_element" => {
            "slide.delete_element: requires valid 'index' and non-empty 'elementId' (<=128 B)".to_string()
        }
        "slide.update_table_cell" => {
            "slide.update_table_cell: requires valid 'index', 'elementId', 'row' (<128), 'col' (<32), and 'text' (<=8192 B)".to_string()
        }
        "slide.set_theme_background" => {
            "slide.set_theme_background: requires optional valid 'index' and #RRGGBB 'backgroundColor'".to_string()
        }
        "pdf.redact_region" => {
            "pdf.redact_region: requires 'page' (1..=10000), 'x'/'y' (0..=10000), and positive 'width'/'height' (1..=10000)".to_string()
        }
        "pdf.fill_form_field" => {
            "pdf.fill_form_field: requires non-empty 'fieldName' (<=256 B) and 'value' (<=4096 B)".to_string()
        }
        "sheet.note" => {
            let coord = StrictJsonValue::get_str(obj, "coord").unwrap_or("");
            if !coord.is_empty() && !is_valid_a1_coord(coord) {
                return format!(
                    "sheet.note: 잘못된 좌표 '{}'",
                    clip_snippet(coord.trim(), 32)
                );
            }
            "sheet.note: coord 또는 text 필드가 유효하지 않습니다.".to_string()
        }
        "doc.format_span" => {
            "doc.format_span: requires 'index' (0..paras), non-empty 'format' object, and EITHER 'search' OR ('start'+'end')".to_string()
        }
        "doc.format_paragraph" => {
            "doc.format_paragraph: requires 'index' (0..paras) and non-empty 'format' object (alignment: left|center|right|justify|distribute|split, lineSpacing: 50..1000)".to_string()
        }
        "doc.table_patch_rows" => {
            "doc.table_patch_rows: requires 'index' (0..paras), 'startRow' (>=0), and non-empty 2D 'rows' (<=256 rows, <=64 cols, <=4096 cells)".to_string()
        }
        "slide.add" if known_slides.is_some_and(|n| n >= MAX_SLIDES) => {
            format!("slide.add: 최대 슬라이드 수({MAX_SLIDES})에 도달했습니다.")
        }
        "slide.delete" => {
            let idx = opt_usize_val(obj, "index");
            if let (Some(i), Some(total)) = (idx, known_slides) {
                if i >= total {
                    return format!("slide.delete: field 'index'={i} out of range (0..{total})");
                }
            }
            "slide.delete: requires integer field 'index' within current slide count".to_string()
        }
        "slide.reorder" => {
            let from = opt_usize_val(obj, "fromIndex");
            let to = opt_usize_val(obj, "toIndex");
            if from.is_some() && from == to {
                return "slide.reorder: 'fromIndex' and 'toIndex' must differ".to_string();
            }
            "slide.reorder: requires distinct integer fields 'fromIndex' and 'toIndex' within current slide count".to_string()
        }
        "slide.update_element" => {
            if StrictJsonValue::get_str(obj, "elementId").map(str::trim).unwrap_or("").is_empty() {
                return "slide.update_element: missing required non-empty string field 'elementId'".to_string();
            }
            "slide.update_element: requires valid 'index', 'elementId', and at least one of text/x/y/w/h (x,y in 0..=1920; w,h in 12..=1920)".to_string()
        }
        "slide.update" | "slide.add_element" => {
            let idx = opt_usize_val(obj, "slideIndex").or_else(|| opt_usize_val(obj, "index"));
            if let (Some(i), Some(total)) = (idx, known_slides) {
                if i >= total {
                    return format!("{kind}: 슬라이드 인덱스 {i}가 범위(0..{total}) 밖입니다.");
                }
            }
            format!("{kind}: 대상 필드 또는 개체 사양(960x540 경계)이 올바르지 않습니다.")
        }
        "base.delete_records" => {
            if let Some(arr) = StrictJsonValue::get_field(obj, "rowIndices").and_then(StrictJsonValue::as_array) {
                if arr.is_empty() || arr.len() > super::operations_ext::MAX_BASE_DELETE_ROWS {
                    return format!(
                        "base.delete_records: 'rowIndices' count {} out of range (1..={})",
                        arr.len(),
                        super::operations_ext::MAX_BASE_DELETE_ROWS
                    );
                }
            }
            "base.delete_records: requires non-empty integer array 'rowIndices' (1..=1000, each <100000)".to_string()
        }
        "board.update_node" => {
            if StrictJsonValue::get_str(obj, "nodeId").map(str::trim).unwrap_or("").is_empty() {
                return "board.update_node: missing required non-empty string field 'nodeId'".to_string();
            }
            "board.update_node: requires 'nodeId' and at least one of text/x/y/w/h (w,h in 12..=10000)".to_string()
        }
        "board.delete_node" => {
            "board.delete_node: missing required non-empty string field 'nodeId'".to_string()
        }
        "pdf.markup" => {
            let text = StrictJsonValue::get_str(obj, "text").unwrap_or("").trim();
            if text.chars().count() > 200 || text.chars().any(char::is_control) {
                return "pdf.markup: 문구는 줄바꿈 없이 200자 이내여야 합니다.".to_string();
            }
            if let Some(style) = StrictJsonValue::get_str(obj, "style").map(str::trim) {
                if !style.is_empty() && !matches!(style, "highlight" | "underline") {
                    return "pdf.markup: style은 highlight 또는 underline이어야 합니다."
                        .to_string();
                }
            }
            if let Some(color) = StrictJsonValue::get_str(obj, "color").map(str::trim) {
                if !color.is_empty() && !super::types::is_valid_hex_color(color) {
                    return "pdf.markup: color는 #RRGGBB 형식이어야 합니다.".to_string();
                }
            }
            "pdf.markup: 문구·주석 종류·색상 형식이 올바르지 않습니다.".to_string()
        }
        "pdf.stamp" | "pdf.watermark" => {
            let text = StrictJsonValue::get_str(obj, "text").unwrap_or("").trim();
            if text.chars().count() > 100 || text.chars().any(char::is_control) {
                format!("{kind}: 문구는 줄바꿈 없이 100자 이내여야 합니다.")
            } else {
                format!("{kind}: text 필드가 올바르지 않습니다.")
            }
        }
        "pdf.rotate" => {
            "pdf.rotate: degrees는 0이 아닌 90의 배수(-360..360)여야 합니다.".to_string()
        }
        _ if kind.starts_with("pdf.") => {
            format!(
                "{kind}: 지원하지 않는 PDF 연산입니다(주석·스탬프·워터마크·회전·영구 먹칠·양식 채우기만 지원)."
            )
        }
        _ => format!("{kind}: 필수 필드, 좌표, 범위 또는 값 상한을 위반했습니다."),
    }
}

pub fn too_many_ops_reason(total: usize) -> String {
    format!("요청된 연산 수({total})가 한 번에 처리할 수 있는 상한({MAX_LLM_OPERATIONS}개)을 초과했습니다.")
}
