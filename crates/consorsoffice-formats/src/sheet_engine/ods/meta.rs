//! ODS shared font/width/period/validation helpers.

use std::fmt::Write;

use crate::rtf_xml_helpers::format_col_letters;
use crate::sheet_styling::format_centipt;
use crate::sheet_styling::sheet_meta::{
    SheetIgnoredError, WorkbookWatchItem, MAX_IGNORED_ERRORS_PER_SHEET,
    MAX_IGNORED_ERRORS_WORKBOOK, MAX_WATCH_ITEMS,
};
use crate::sheet_styling::sheet_rules::TimePeriod;
use crate::{ConsorsOfficeError, SheetStyling};

const MAX_SQREF_TOKENS: usize = 512;
const MAX_SHEET_NAME_CHARS: usize = 128;

#[inline]
fn invalid(msg: impl Into<String>) -> ConsorsOfficeError {
    ConsorsOfficeError::InvalidArgument(msg.into())
}

#[inline]
fn budget(msg: impl Into<String>) -> ConsorsOfficeError {
    ConsorsOfficeError::ResourceBudgetExceeded(msg.into())
}

/// The name and the size text (points, no trailing zeros) of `font`, falling back to the Korean standard default.
pub(crate) fn written_font_pair(font: Option<&crate::DefaultFont>) -> (String, String) {
    match font {
        Some(f) => {
            let centi = (f.size_pt() * 100.0).round() as u32;
            (f.name().to_string(), format_centipt(centi))
        }
        None => {
            let centi = (crate::STANDARD_FONT_SIZE_PT * 100.0).round() as u32;
            (crate::STANDARD_FONT_NAME.to_string(), format_centipt(centi))
        }
    }
}

/// Converts a column width in CSS pixels to the SpreadsheetML `width` attribute value.
pub(crate) fn px_to_xlsx_width(px: u32, digit_px: u32) -> f64 {
    (f64::from(px) / f64::from(digit_px.clamp(1, crate::MAX_DIGIT_PX)) * 256.0).floor() / 256.0
}

pub(crate) fn period_formula(period: TimePeriod, a: &str) -> String {
    let month = |step: &str| {
        format!(
            "AND(MONTH({a})=MONTH(EDATE(TODAY(),{step})),YEAR({a})=YEAR(EDATE(TODAY(),{step})))"
        )
    };
    match period {
        TimePeriod::Today => format!("FLOOR({a},1)=TODAY()"),
        TimePeriod::Yesterday => format!("FLOOR({a},1)=TODAY()-1"),
        TimePeriod::Tomorrow => format!("FLOOR({a},1)=TODAY()+1"),
        TimePeriod::Last7Days => format!("AND(TODAY()-FLOOR({a},1)<=6,FLOOR({a},1)<=TODAY())"),
        TimePeriod::ThisMonth => format!("AND(MONTH({a})=MONTH(TODAY()),YEAR({a})=YEAR(TODAY()))"),
        TimePeriod::LastMonth => month("0-1"),
        TimePeriod::NextMonth => month("0+1"),
        TimePeriod::ThisWeek => format!(
            "AND(TODAY()-ROUNDDOWN({a},0)<=WEEKDAY(TODAY())-1,ROUNDDOWN({a},0)-TODAY()<=7-WEEKDAY(TODAY()))"
        ),
        TimePeriod::LastWeek => format!(
            "AND(TODAY()-ROUNDDOWN({a},0)>=(WEEKDAY(TODAY())),TODAY()-ROUNDDOWN({a},0)<(WEEKDAY(TODAY())+7))"
        ),
        TimePeriod::NextWeek => format!(
            "AND(ROUNDDOWN({a},0)-TODAY()>(7-WEEKDAY(TODAY())),ROUNDDOWN({a},0)-TODAY()<(15-WEEKDAY(TODAY())))"
        ),
    }
}

pub(crate) fn parse_strict_cell_coord(raw: &str, max_row: u32, max_col: u32) -> Option<(u32, u32)> {
    let clean: String = raw.trim().chars().filter(|&c| c != '$').collect();
    if clean.is_empty() || clean.len() > 16 || clean.contains(':') || clean.contains('!') {
        return None;
    }
    let split = clean.find(|c: char| c.is_ascii_digit())?;
    let (letters, digits) = clean.split_at(split);
    if letters.is_empty() || letters.len() > 3 || !letters.bytes().all(|b| b.is_ascii_alphabetic())
    {
        return None;
    }
    if digits.is_empty()
        || digits.len() > 7
        || digits.starts_with('0')
        || !digits.bytes().all(|b| b.is_ascii_digit())
    {
        return None;
    }
    let col = letters.bytes().fold(0u32, |n, b| {
        n * 26 + u32::from(b.to_ascii_uppercase() - b'A' + 1)
    }) - 1;
    let row_1: u32 = digits.parse().ok()?;
    let row = row_1.checked_sub(1)?;
    (row <= max_row && col <= max_col).then_some((row, col))
}

#[inline]
pub(crate) fn format_cell_coord(row: u32, col: u32) -> String {
    let mut out = format_col_letters(col);
    let _ = write!(out, "{}", row + 1);
    out
}

pub(crate) fn validate_sqref(
    raw: &str,
    max_row: u32,
    max_col: u32,
) -> Result<String, ConsorsOfficeError> {
    let mut normalized = Vec::new();
    for tok in raw.split_ascii_whitespace() {
        if normalized.len() >= MAX_SQREF_TOKENS {
            return Err(budget(
                "ignoredError sqref 토큰 수가 허용 한도를 초과했습니다.",
            ));
        }
        let canon = if let Some((head, tail)) = tok.split_once(':') {
            let (r0, c0) = parse_strict_cell_coord(head, max_row, max_col)
                .ok_or_else(|| invalid(format!("잘못된 ignoredError 셀 참조: {tok}")))?;
            let (r1, c1) = parse_strict_cell_coord(tail, max_row, max_col)
                .ok_or_else(|| invalid(format!("잘못된 ignoredError 셀 참조: {tok}")))?;
            let (rl, cl, rh, ch) = (r0.min(r1), c0.min(c1), r0.max(r1), c0.max(c1));
            if rl == rh && cl == ch {
                format_cell_coord(rl, cl)
            } else {
                format!(
                    "{}:{}",
                    format_cell_coord(rl, cl),
                    format_cell_coord(rh, ch)
                )
            }
        } else {
            let (r, c) = parse_strict_cell_coord(tok, max_row, max_col)
                .ok_or_else(|| invalid(format!("잘못된 ignoredError 셀 참조: {tok}")))?;
            format_cell_coord(r, c)
        };
        normalized.push(canon);
    }
    if normalized.is_empty() {
        return Err(invalid("ignoredError sqref가 비어 있습니다."));
    }
    Ok(normalized.join(" "))
}

pub(crate) fn validate_ignored_errors(
    items: &[SheetIgnoredError],
    max_row: u32,
    max_col: u32,
) -> Result<(), ConsorsOfficeError> {
    if items.len() > MAX_IGNORED_ERRORS_PER_SHEET {
        return Err(budget(format!(
            "오류 무시 항목 수({})가 시트 한도({MAX_IGNORED_ERRORS_PER_SHEET})를 초과했습니다.",
            items.len()
        )));
    }
    for item in items {
        let _ = validate_sqref(&item.sqref, max_row, max_col)?;
        if !item.has_any_flag() {
            return Err(invalid(
                "ignoredError 항목에 유효한 규칙 플래그가 없습니다.",
            ));
        }
    }
    Ok(())
}

pub(crate) fn validate_workbook_ignored_total(
    stylings: &[SheetStyling],
    max_row: u32,
    max_col: u32,
) -> Result<(), ConsorsOfficeError> {
    let mut total = 0usize;
    for st in stylings {
        validate_ignored_errors(&st.ignored_errors, max_row, max_col)?;
        total = total.saturating_add(st.ignored_errors.len());
        if total > MAX_IGNORED_ERRORS_WORKBOOK {
            return Err(budget(format!(
                "통합 문서 전체 오류 무시 항목이 한도({MAX_IGNORED_ERRORS_WORKBOOK})를 초과했습니다."
            )));
        }
    }
    Ok(())
}

pub(crate) fn validate_watch_items(
    items: &[WorkbookWatchItem],
    sheet_names: &[&str],
    max_row: u32,
    max_col: u32,
) -> Result<(), ConsorsOfficeError> {
    if items.len() > MAX_WATCH_ITEMS {
        return Err(budget(format!(
            "조사식 항목 수({})가 한도({MAX_WATCH_ITEMS})를 초과했습니다.",
            items.len()
        )));
    }
    for item in items {
        let sh = item.sheet.trim();
        if sh.is_empty()
            || sh.chars().count() > MAX_SHEET_NAME_CHARS
            || sh.chars().any(char::is_control)
        {
            return Err(invalid("조사식 시트 이름이 올바르지 않습니다."));
        }
        if !sheet_names.is_empty() && !sheet_names.iter().any(|s| s.eq_ignore_ascii_case(sh)) {
            return Err(invalid(format!("조사식 시트를 찾을 수 없습니다: {sh}")));
        }
        if parse_strict_cell_coord(&item.cell_ref, max_row, max_col).is_none() {
            return Err(invalid(format!("잘못된 조사식 셀 참조: {}", item.cell_ref)));
        }
    }
    Ok(())
}
