//! Structured JSON encoding and strict Fail-Closed parsing for sheet `ignoredErrors`,
//! workbook `watchList` (`PD-489`), and workbook `customLists` (`PD-1181`), plus workbook
//! root tail serialization.

use consorsoffice_formats::sheet_engine::PackedCellCoordinate;
use consorsoffice_formats::{
    validate_custom_lists, SheetIgnoredError, SheetStyling, StrictJsonValue, WorkbookWatchItem,
    MAX_CUSTOM_LISTS, MAX_CUSTOM_LIST_ITEMS, MAX_CUSTOM_LIST_ITEM_CHARS,
    MAX_IGNORED_ERRORS_PER_SHEET, MAX_WATCH_ITEMS,
};
use std::fmt::Write;

use crate::convert_structured::convert_structured_word;
use crate::sheet_cell_styles_json::write_cell_styles;
use crate::ConsorsOfficeIpcRouter;

const LAST_ROW: u32 = 1_048_575;
const LAST_COL: u32 = 16_383;
const MAX_SQREF_TOKENS: usize = 512;

fn bad(what: &str) -> ConsorsOfficeError {
    ConsorsOfficeError::InvalidArgument(format!("시트 메타 JSON이 올바르지 않습니다: {what}"))
}

fn over(what: &str) -> ConsorsOfficeError {
    ConsorsOfficeError::ResourceBudgetExceeded(format!("시트 메타 한도를 초과했습니다: {what}"))
}

use consorsoffice_formats::ConsorsOfficeError;

fn push_json_str(out: &mut String, s: &str) {
    out.push('"');
    ConsorsOfficeIpcRouter::escape_json_into(out, s);
    out.push('"');
}

fn normalize_single_a1(raw: &str) -> Option<String> {
    let clean: String = raw.trim().chars().filter(|&c| c != '$').collect();
    if clean.is_empty() || clean.contains(':') || clean.contains('!') {
        return None;
    }
    let coord = PackedCellCoordinate::parse_a1(&clean).ok()?;
    if coord.row() > LAST_ROW || coord.col() > LAST_COL {
        return None;
    }
    Some(coord.to_a1())
}

fn normalize_sqref(raw: &str) -> Result<String, ConsorsOfficeError> {
    let mut parts = Vec::new();
    for tok in raw.split_ascii_whitespace() {
        if parts.len() >= MAX_SQREF_TOKENS {
            return Err(over("ignoredErrors sqref 토큰 수"));
        }
        let canon = if let Some((head, tail)) = tok.split_once(':') {
            let a = PackedCellCoordinate::parse_a1(
                &head.chars().filter(|&c| c != '$').collect::<String>(),
            )
            .ok()
            .filter(|c| c.row() <= LAST_ROW && c.col() <= LAST_COL)
            .ok_or_else(|| bad("ignoredErrors.sqref"))?;
            let b = PackedCellCoordinate::parse_a1(
                &tail.chars().filter(|&c| c != '$').collect::<String>(),
            )
            .ok()
            .filter(|c| c.row() <= LAST_ROW && c.col() <= LAST_COL)
            .ok_or_else(|| bad("ignoredErrors.sqref"))?;
            let (r0, c0, r1, c1) = (
                a.row().min(b.row()),
                a.col().min(b.col()),
                a.row().max(b.row()),
                a.col().max(b.col()),
            );
            let left = PackedCellCoordinate::new(r0, c0)?.to_a1();
            if r0 == r1 && c0 == c1 {
                left
            } else {
                format!("{left}:{}", PackedCellCoordinate::new(r1, c1)?.to_a1())
            }
        } else {
            normalize_single_a1(tok).ok_or_else(|| bad("ignoredErrors.sqref"))?
        };
        parts.push(canon);
    }
    if parts.is_empty() {
        return Err(bad("ignoredErrors.sqref"));
    }
    Ok(parts.join(" "))
}

/// Parses `ignoredErrors` array from a sheet JSON object into `styling.ignored_errors`.
pub(crate) fn parse_ignored_errors(
    obj: &[(String, StrictJsonValue)],
    styling: &mut SheetStyling,
) -> Result<(), ConsorsOfficeError> {
    let Some(v) = StrictJsonValue::get_field(obj, "ignoredErrors")
        .filter(|v| !matches!(v, StrictJsonValue::Null))
    else {
        return Ok(());
    };
    let arr = v.as_array().ok_or_else(|| bad("ignoredErrors"))?;
    if arr.len() > MAX_IGNORED_ERRORS_PER_SHEET {
        return Err(over("ignoredErrors"));
    }
    let mut out = Vec::with_capacity(arr.len());
    for item in arr {
        let entry = item.as_object().ok_or_else(|| bad("ignoredErrors"))?;
        let raw_sqref = StrictJsonValue::get_field(entry, "sqref")
            .or_else(|| StrictJsonValue::get_field(entry, "ref"))
            .and_then(StrictJsonValue::as_str)
            .ok_or_else(|| bad("ignoredErrors.sqref"))?;
        let flag = |k: &str| -> Result<bool, ConsorsOfficeError> {
            match StrictJsonValue::get_field(entry, k) {
                None | Some(StrictJsonValue::Null) => Ok(false),
                Some(StrictJsonValue::Bool(b)) => Ok(*b),
                Some(_) => Err(bad(k)),
            }
        };
        let row = SheetIgnoredError {
            sqref: normalize_sqref(raw_sqref)?,
            eval_error: flag("evalError")?,
            number_stored_as_text: flag("numberStoredAsText")?,
            formula: flag("formula")?,
            formula_range: flag("formulaRange")?,
        };
        if !row.has_any_flag() {
            return Err(bad("ignoredErrors"));
        }
        out.push(row);
    }
    styling.ignored_errors = out;
    Ok(())
}

/// Appends `,"ignoredErrors":[...]` to sheet layout JSON when non-empty.
pub(crate) fn write_ignored_errors(out: &mut String, styling: &SheetStyling) {
    if styling.ignored_errors.is_empty() {
        return;
    }
    out.push_str(",\"ignoredErrors\":[");
    for (idx, item) in styling.ignored_errors.iter().enumerate() {
        if idx > 0 {
            out.push(',');
        }
        out.push_str("{\"sqref\":");
        push_json_str(out, &item.sqref);
        if item.eval_error {
            out.push_str(",\"evalError\":true");
        }
        if item.number_stored_as_text {
            out.push_str(",\"numberStoredAsText\":true");
        }
        if item.formula {
            out.push_str(",\"formula\":true");
        }
        if item.formula_range {
            out.push_str(",\"formulaRange\":true");
        }
        out.push('}');
    }
    out.push(']');
}

/// Parses root-level `watchList` array for workbook save requests (`MAX_WATCH_ITEMS = 256`).
pub(crate) fn parse_watch_list(
    entries: &[(String, StrictJsonValue)],
    sheet_names: &[&str],
) -> Result<Vec<WorkbookWatchItem>, ConsorsOfficeError> {
    let Some(v) = StrictJsonValue::get_field(entries, "watchList")
        .filter(|v| !matches!(v, StrictJsonValue::Null))
    else {
        return Ok(Vec::new());
    };
    let arr = v.as_array().ok_or_else(|| bad("watchList"))?;
    if arr.len() > MAX_WATCH_ITEMS {
        return Err(over("watchList"));
    }
    let mut out = Vec::with_capacity(arr.len());
    for item in arr {
        let obj = item.as_object().ok_or_else(|| bad("watchList"))?;
        let raw_sheet = StrictJsonValue::get_field(obj, "sheet")
            .and_then(StrictJsonValue::as_str)
            .map(str::trim)
            .filter(|s| {
                !s.is_empty() && s.chars().count() <= 128 && !s.chars().any(char::is_control)
            })
            .ok_or_else(|| bad("watchList.sheet"))?;
        if !sheet_names
            .iter()
            .any(|s| s.eq_ignore_ascii_case(raw_sheet))
        {
            return Err(bad("watchList.sheet"));
        }
        let raw_ref = StrictJsonValue::get_field(obj, "ref")
            .and_then(StrictJsonValue::as_str)
            .ok_or_else(|| bad("watchList.ref"))?;
        let cell_ref = normalize_single_a1(raw_ref).ok_or_else(|| bad("watchList.ref"))?;
        out.push(WorkbookWatchItem {
            sheet: raw_sheet.to_string(),
            cell_ref,
        });
    }
    Ok(out)
}

/// Parses root-level `customLists` (lists of trimmed item strings) for workbook save requests and
/// rejects malformed or over-budget lists Fail-Closed (`PD-1181`).
pub(crate) fn parse_custom_lists(
    entries: &[(String, StrictJsonValue)],
) -> Result<Vec<Vec<String>>, ConsorsOfficeError> {
    let Some(v) = StrictJsonValue::get_field(entries, "customLists")
        .filter(|v| !matches!(v, StrictJsonValue::Null))
    else {
        return Ok(Vec::new());
    };
    let lists = v.as_array().ok_or_else(|| bad("customLists"))?;
    if lists.len() > MAX_CUSTOM_LISTS {
        return Err(over("customLists"));
    }
    let mut out = Vec::with_capacity(lists.len());
    for list in lists {
        let items = list.as_array().ok_or_else(|| bad("customLists"))?;
        if items.len() > MAX_CUSTOM_LIST_ITEMS {
            return Err(over("customLists"));
        }
        let mut row = Vec::with_capacity(items.len());
        for item in items {
            let text = item.as_str().ok_or_else(|| bad("customLists"))?;
            if text.chars().count() > MAX_CUSTOM_LIST_ITEM_CHARS {
                return Err(over("customLists"));
            }
            row.push(text.to_string());
        }
        out.push(row);
    }
    validate_custom_lists(&out)?;
    Ok(out)
}

/// Emits workbook root-level metadata fields for decoded/open XLSX & ODS responses.
pub(crate) fn write_workbook_meta_tail(out: &mut String, styling: &[(String, SheetStyling)]) {
    let names = styling
        .first()
        .map_or(&[][..], |(_, st)| &st.defined_names[..]);
    if !names.is_empty() {
        out.push_str(",\"names\":");
        out.push_str(&crate::sheet_names_json::names_json(names));
    }
    if let Some(book) = styling
        .first()
        .and_then(|(_, st)| st.workbook_protect.as_ref())
    {
        out.push_str(",\"workbookProtect\":");
        out.push_str(&crate::sheet_protect_json::workbook_protect_json(book));
    }
    if let Some(theme) = styling
        .first()
        .and_then(|(_, st)| st.workbook_theme.as_ref())
    {
        out.push_str(",\"workbookTheme\":");
        crate::sheet_table_json::write_workbook_theme(out, theme);
    }
    if styling.first().is_some_and(|(_, st)| st.date1904) {
        out.push_str(",\"date1904\":true");
    }
    write_cell_styles(out, styling.first().map(|(_, st)| st), push_json_str);
    if let Some((_, first)) = styling.first() {
        crate::sheet_default_font_json::write_default_font(out, first);
        crate::sheet_calc_options_json::write_calc_options(out, first);
        convert_structured_word::write_properties_json(out, &first.properties, true);
        if !first.watch_list.is_empty() {
            out.push_str(",\"watchList\":[");
            for (idx, item) in first.watch_list.iter().enumerate() {
                if idx > 0 {
                    out.push(',');
                }
                out.push_str("{\"sheet\":");
                push_json_str(out, &item.sheet);
                let _ = write!(out, ",\"ref\":");
                push_json_str(out, &item.cell_ref);
                out.push('}');
            }
            out.push(']');
        }
        if !first.custom_lists.is_empty() {
            out.push_str(",\"customLists\":[");
            for (li, list) in first.custom_lists.iter().enumerate() {
                if li > 0 {
                    out.push(',');
                }
                out.push('[');
                for (ii, item) in list.iter().enumerate() {
                    if ii > 0 {
                        out.push(',');
                    }
                    push_json_str(out, item);
                }
                out.push(']');
            }
            out.push(']');
        }
    }
}
