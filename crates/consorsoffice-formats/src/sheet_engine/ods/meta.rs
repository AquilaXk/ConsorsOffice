//! ODS `settings.xml` ignored-error & watch-list serialization + shared font/width/period helpers.

use std::fmt::Write;

use crate::rtf_xml_helpers::format_col_letters;
use crate::sheet_styling::format_centipt;
use crate::sheet_styling::sheet_meta::{
    SheetIgnoredError, WorkbookWatchItem, MAX_IGNORED_ERRORS_PER_SHEET,
    MAX_IGNORED_ERRORS_WORKBOOK, MAX_WATCH_ITEMS,
};
use crate::sheet_styling::sheet_rules::TimePeriod;
use crate::xml_stream::{local_name as loc, XmlEvent, XmlReader};
use crate::{ConsorsOfficeError, SheetStyling, XmlSanitizer};

const MAX_SQREF_TOKENS: usize = 512;
const MAX_SHEET_NAME_CHARS: usize = 128;
const LAST_ROW: u32 = 1_048_575;
const LAST_COL: u32 = 16_383;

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

pub(crate) fn ods_meta_config_xml(sheets: &[&str], stylings: &[SheetStyling]) -> String {
    let mut xml = String::new();
    let has_ignored = stylings.iter().any(|st| !st.ignored_errors.is_empty());
    if has_ignored {
        xml.push_str(
            "<config:config-item-set config:name=\"EoIgnoredErrors\"><config:config-item-map-named config:name=\"IgnoredSheets\">",
        );
        for (&name, st) in sheets.iter().zip(stylings) {
            if st.ignored_errors.is_empty() {
                continue;
            }
            let _ = write!(
                xml,
                "<config:config-item-map-entry config:name=\"{}\"><config:config-item-map-indexed config:name=\"Entries\">",
                XmlSanitizer::escape(name)
            );
            for err in &st.ignored_errors {
                if let Ok(sqref) = validate_sqref(&err.sqref, LAST_ROW, LAST_COL) {
                    let mask = u8::from(err.eval_error)
                        | (u8::from(err.number_stored_as_text) << 1)
                        | (u8::from(err.formula) << 2)
                        | (u8::from(err.formula_range) << 3);
                    let _ = write!(
                        xml,
                        "<config:config-item-map-entry><config:config-item config:name=\"Sqref\" config:type=\"string\">{}</config:config-item><config:config-item config:name=\"Flags\" config:type=\"int\">{mask}</config:config-item></config:config-item-map-entry>",
                        XmlSanitizer::escape(&sqref)
                    );
                }
            }
            xml.push_str("</config:config-item-map-indexed></config:config-item-map-entry>");
        }
        xml.push_str("</config:config-item-map-named></config:config-item-set>");
    }
    let watches = stylings.first().map_or(&[][..], |st| &st.watch_list[..]);
    if !watches.is_empty() {
        xml.push_str(
            "<config:config-item-set config:name=\"EoWatchList\"><config:config-item-map-indexed config:name=\"WatchItems\">",
        );
        for item in watches {
            if let Some((r, c)) = parse_strict_cell_coord(&item.cell_ref, LAST_ROW, LAST_COL) {
                let _ = write!(
                    xml,
                    "<config:config-item-map-entry><config:config-item config:name=\"Sheet\" config:type=\"string\">{}</config:config-item><config:config-item config:name=\"Ref\" config:type=\"string\">{}</config:config-item></config:config-item-map-entry>",
                    XmlSanitizer::escape(item.sheet.trim()),
                    format_cell_coord(r, c)
                );
            }
        }
        xml.push_str("</config:config-item-map-indexed></config:config-item-set>");
    }
    xml
}

pub(crate) fn read_ods_meta_config(
    settings_xml: &str,
    stylings: &mut [(String, SheetStyling)],
    max_row: u32,
    max_col: u32,
) -> Result<(), ConsorsOfficeError> {
    let mut reader = XmlReader::unbounded(settings_xml);
    let mut mode = 0u8;
    let mut cur_sheet: Option<String> = None;
    let mut in_entry = false;
    let mut item_name: Option<String> = None;
    let mut buf = String::new();
    let mut sqref_buf = String::new();
    let mut flags_val: Option<u8> = None;
    let mut watch_sheet = String::new();
    let mut watch_ref = String::new();
    let mut total_ignored = 0usize;
    let mut watches: Vec<WorkbookWatchItem> = Vec::new();
    let sheet_names: Vec<String> = stylings.iter().map(|(n, _)| n.clone()).collect();
    let name_refs: Vec<&str> = sheet_names.iter().map(String::as_str).collect();

    #[inline]
    fn config_attr_name(attrs: &crate::xml_stream::Attrs<'_>) -> Option<String> {
        if let Some(v) = attrs.get("config:name") {
            return Some(v.into_owned());
        }
        attrs
            .iter_raw()
            .find(|&(k, _)| loc(k) == "name")
            .map(|(_, v)| crate::xml_stream::unescape_cow(v).into_owned())
    }

    while let Some(ev) = reader.next_event()? {
        match ev {
            XmlEvent::Start { name, attrs } => match loc(name) {
                "config-item-set" => {
                    mode = match config_attr_name(&attrs).as_deref() {
                        Some("EoIgnoredErrors") => 1,
                        Some("EoWatchList") => 2,
                        _ => 0,
                    };
                }
                "config-item-map-entry" if mode == 1 => {
                    if cur_sheet.is_none() {
                        cur_sheet = config_attr_name(&attrs);
                    } else {
                        in_entry = true;
                        sqref_buf.clear();
                        flags_val = None;
                    }
                }
                "config-item-map-entry" if mode == 2 => {
                    in_entry = true;
                    watch_sheet.clear();
                    watch_ref.clear();
                }
                "config-item" if in_entry => {
                    item_name = config_attr_name(&attrs);
                    buf.clear();
                }
                _ => {}
            },
            XmlEvent::Text(text) if in_entry && item_name.is_some() => {
                buf.push_str(&text);
            }
            XmlEvent::End(name) => match loc(name) {
                "config-item" if in_entry => {
                    if let Some(key) = item_name.take() {
                        let v = buf.trim().to_string();
                        if mode == 1 {
                            if key == "Sqref" {
                                sqref_buf = v;
                            } else if key == "Flags" {
                                flags_val = v.parse::<u8>().ok();
                            }
                        } else if mode == 2 {
                            if key == "Sheet" {
                                watch_sheet = v;
                            } else if key == "Ref" {
                                watch_ref = v;
                            }
                        }
                    }
                    buf.clear();
                }
                "config-item-map-entry" if in_entry => {
                    in_entry = false;
                    if mode == 1 {
                        let mask = flags_val.unwrap_or(0);
                        let sqref = validate_sqref(&sqref_buf, max_row, max_col)?;
                        let entry = SheetIgnoredError {
                            sqref,
                            eval_error: (mask & 1) != 0,
                            number_stored_as_text: (mask & 2) != 0,
                            formula: (mask & 4) != 0,
                            formula_range: (mask & 8) != 0,
                        };
                        if entry.has_any_flag() {
                            total_ignored += 1;
                            if total_ignored > MAX_IGNORED_ERRORS_WORKBOOK {
                                return Err(budget(format!(
                                    "ODS 오류 무시 항목이 한도({MAX_IGNORED_ERRORS_WORKBOOK})를 초과했습니다."
                                )));
                            }
                            if let Some(sh) = cur_sheet.as_deref() {
                                if let Some((_, st)) = stylings.iter_mut().find(|(n, _)| n == sh) {
                                    st.ignored_errors.push(entry);
                                }
                            }
                        }
                    } else if mode == 2 {
                        let (r, c) = parse_strict_cell_coord(&watch_ref, max_row, max_col)
                            .ok_or_else(|| {
                                invalid(format!("잘못된 ODS 조사식 셀 참조: {watch_ref}"))
                            })?;
                        let item = WorkbookWatchItem {
                            sheet: watch_sheet.clone(),
                            cell_ref: format_cell_coord(r, c),
                        };
                        validate_watch_items(
                            std::slice::from_ref(&item),
                            &name_refs,
                            max_row,
                            max_col,
                        )?;
                        watches.push(item);
                        if watches.len() > MAX_WATCH_ITEMS {
                            return Err(budget(format!(
                                "ODS 조사식 항목이 한도({MAX_WATCH_ITEMS})를 초과했습니다."
                            )));
                        }
                    }
                }
                "config-item-map-entry" if mode == 1 && !in_entry => {
                    cur_sheet = None;
                }
                "config-item-set" => {
                    mode = 0;
                    cur_sheet = None;
                    in_entry = false;
                }
                _ => {}
            },
            _ => {}
        }
    }
    if let Some((_, first)) = stylings.first_mut() {
        first.watch_list = watches;
    }
    Ok(())
}
