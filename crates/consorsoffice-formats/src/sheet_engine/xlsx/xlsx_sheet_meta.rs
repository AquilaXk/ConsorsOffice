//! Per-sheet `<ignoredErrors>` (ECMA-376 §18.3.1.50), workbook-level watch list
//! (`watch_list` via XLSX `<extLst>` and ODS `settings.xml`, `PD-489`), and workbook custom
//! sort lists (`custom_lists` via workbook `<extLst>` and ODS `settings.xml`, `PD-1181`),
//! validated Fail-Closed.

use std::fmt::Write;

use crate::rtf_xml_helpers::format_col_letters;
use crate::sheet_protect::{
    credential_within_bounds, Credential, OdfKey, ProtectedRange, SheetProtection,
    MAX_PROTECTED_RANGES, MAX_PROTECT_TEXT_CHARS, MAX_RANGE_AREAS,
};
pub use crate::sheet_styling::sheet_meta::{
    validate_custom_lists, SheetIgnoredError, WorkbookWatchItem, MAX_CUSTOM_LISTS,
    MAX_CUSTOM_LIST_ITEMS, MAX_CUSTOM_LIST_ITEM_BYTES, MAX_IGNORED_ERRORS_PER_SHEET,
    MAX_IGNORED_ERRORS_WORKBOOK, MAX_WATCH_ITEMS,
};
use crate::xml_stream::{attr, local_name as loc, XmlEvent, XmlReader};
use crate::{CellBox, ConsorsOfficeError, SheetStyling, XmlSanitizer};

const MAX_SQREF_TOKENS: usize = 512;
const MAX_SHEET_NAME_CHARS: usize = 128;
const LAST_ROW: u32 = 1_048_575;
const LAST_COL: u32 = 16_383;
const WORKBOOK_META_NS: &str = "urn:consorsoffice:sheet:meta";
const WATCH_EXT_URI: &str = "{E0B34890-0001-4B1E-9B01-000000004890}";
const CUSTOM_LISTS_EXT_URI: &str = "{E0B34890-0002-4B1E-9B01-000000004890}";

#[inline]
fn invalid(msg: impl Into<String>) -> ConsorsOfficeError {
    ConsorsOfficeError::InvalidArgument(msg.into())
}

#[inline]
fn budget(msg: impl Into<String>) -> ConsorsOfficeError {
    ConsorsOfficeError::ResourceBudgetExceeded(msg.into())
}

/// Parses a strict single A1 cell coordinate (without sheet prefix) within `max_row`/`max_col` (0-based).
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

/// Validates and normalizes an ECMA-376 `sqref` attribute (space-separated A1 or A1:B2 tokens).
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

pub(crate) fn ignored_errors_xml(items: &[SheetIgnoredError]) -> String {
    if items.is_empty() {
        return String::new();
    }
    let mut xml = String::from("<ignoredErrors>");
    for item in items {
        let Ok(sqref) = validate_sqref(&item.sqref, LAST_ROW, LAST_COL) else {
            continue;
        };
        let _ = write!(
            xml,
            "<ignoredError sqref=\"{}\"",
            XmlSanitizer::escape(&sqref)
        );
        if item.eval_error {
            xml.push_str(" evalError=\"1\"");
        }
        if item.number_stored_as_text {
            xml.push_str(" numberStoredAsText=\"1\"");
        }
        if item.formula {
            xml.push_str(" formula=\"1\"");
        }
        if item.formula_range {
            xml.push_str(" formulaRange=\"1\"");
        }
        xml.push_str("/>");
    }
    xml.push_str("</ignoredErrors>");
    xml
}

#[derive(Debug, Default)]
pub(crate) struct IgnoredErrorScan {
    in_ignored: bool,
    items: Vec<SheetIgnoredError>,
}

fn flag_on(raw: Option<std::borrow::Cow<'_, str>>) -> bool {
    raw.as_deref()
        .is_some_and(|v| matches!(v.trim(), "1" | "true"))
}

impl IgnoredErrorScan {
    pub(crate) fn feed(&mut self, event: &XmlEvent<'_>) -> Result<(), ConsorsOfficeError> {
        match event {
            XmlEvent::Start { name, attrs } => {
                let ln = loc(name);
                if ln == "ignoredErrors" {
                    self.in_ignored = true;
                } else if self.in_ignored && ln == "ignoredError" {
                    if self.items.len() >= MAX_IGNORED_ERRORS_PER_SHEET {
                        return Err(budget(format!(
                            "오류 무시 항목 수가 한도({MAX_IGNORED_ERRORS_PER_SHEET})를 초과했습니다."
                        )));
                    }
                    let raw_sqref = attr(attrs, "sqref").ok_or_else(|| {
                        invalid("XLSX ignoredError에 sqref 특성이 누락되었습니다.")
                    })?;
                    let sqref = validate_sqref(&raw_sqref, LAST_ROW, LAST_COL)?;
                    let entry = SheetIgnoredError {
                        sqref,
                        eval_error: flag_on(attr(attrs, "evalError")),
                        number_stored_as_text: flag_on(attr(attrs, "numberStoredAsText")),
                        formula: flag_on(attr(attrs, "formula")),
                        formula_range: flag_on(attr(attrs, "formulaRange")),
                    };
                    if entry.has_any_flag() {
                        self.items.push(entry);
                    }
                }
            }
            XmlEvent::End(name) if loc(name) == "ignoredErrors" => {
                self.in_ignored = false;
            }
            _ => {}
        }
        Ok(())
    }

    pub(crate) fn finish(self) -> Vec<SheetIgnoredError> {
        self.items
    }
}

fn watch_items_ext_xml(items: &[WorkbookWatchItem]) -> String {
    if items.is_empty() {
        return String::new();
    }
    let mut xml =
        format!("<ext uri=\"{WATCH_EXT_URI}\" xmlns:eo=\"{WORKBOOK_META_NS}\"><eo:watchItems>");
    for item in items {
        if let Some((r, c)) = parse_strict_cell_coord(&item.cell_ref, LAST_ROW, LAST_COL) {
            let _ = write!(
                xml,
                "<eo:watchItem sheet=\"{}\" ref=\"{}\"/>",
                XmlSanitizer::escape(item.sheet.trim()),
                format_cell_coord(r, c)
            );
        }
    }
    xml.push_str("</eo:watchItems></ext>");
    xml
}

fn custom_lists_ext_xml(lists: &[Vec<String>]) -> String {
    if lists.is_empty() {
        return String::new();
    }
    let mut xml = format!(
        "<ext uri=\"{CUSTOM_LISTS_EXT_URI}\" xmlns:eo=\"{WORKBOOK_META_NS}\"><eo:customLists>"
    );
    for list in lists {
        xml.push_str("<eo:list>");
        for item in list {
            let _ = write!(xml, "<eo:item>{}</eo:item>", XmlSanitizer::escape(item));
        }
        xml.push_str("</eo:list>");
    }
    xml.push_str("</eo:customLists></ext>");
    xml
}

/// The single workbook `<extLst>` carrying the watch list and the custom sort lists.
pub(crate) fn workbook_meta_ext_xml(items: &[WorkbookWatchItem], lists: &[Vec<String>]) -> String {
    let watch = watch_items_ext_xml(items);
    let custom = custom_lists_ext_xml(lists);
    if watch.is_empty() && custom.is_empty() {
        return String::new();
    }
    format!("<extLst>{watch}{custom}</extLst>")
}

/// Inserts only the custom sort list extension into an existing workbook root XML, reusing an
/// existing `<extLst>` or adding one when absent. Used by the `xlsx6` encrypted path, whose engine
/// serializer does not know our workbook extension.
pub(crate) fn insert_custom_lists_ext(
    workbook_xml: &str,
    lists: &[Vec<String>],
) -> Result<String, ConsorsOfficeError> {
    let ext = custom_lists_ext_xml(lists);
    if ext.is_empty() {
        return Ok(workbook_xml.to_string());
    }
    if let Some(at) = workbook_xml.rfind("</extLst>") {
        let mut out = String::with_capacity(workbook_xml.len() + ext.len());
        out.push_str(&workbook_xml[..at]);
        out.push_str(&ext);
        out.push_str(&workbook_xml[at..]);
        return Ok(out);
    }
    for empty in ["<extLst/>", "<extLst />"] {
        if let Some(at) = workbook_xml.rfind(empty) {
            let mut out = String::with_capacity(workbook_xml.len() + ext.len() + 9);
            out.push_str(&workbook_xml[..at]);
            out.push_str("<extLst>");
            out.push_str(&ext);
            out.push_str("</extLst>");
            out.push_str(&workbook_xml[at + empty.len()..]);
            return Ok(out);
        }
    }
    if let Some(at) = workbook_xml.rfind("</workbook>") {
        let mut out = String::with_capacity(workbook_xml.len() + ext.len() + 18);
        out.push_str(&workbook_xml[..at]);
        out.push_str("<extLst>");
        out.push_str(&ext);
        out.push_str("</extLst>");
        out.push_str(&workbook_xml[at..]);
        return Ok(out);
    }
    Err(ConsorsOfficeError::CorruptedContainer(
        "XLSX 통합 문서 루트 XML에 </workbook> 끝 태그가 없습니다.".to_string(),
    ))
}

pub(crate) fn read_workbook_custom_lists_ext(
    wb_xml: &str,
) -> Result<Vec<Vec<String>>, ConsorsOfficeError> {
    let mut reader = XmlReader::unbounded(wb_xml);
    let mut lists: Vec<Vec<String>> = Vec::new();
    let mut in_custom = false;
    let mut in_list = false;
    let mut in_item = false;
    let mut cur_list: Vec<String> = Vec::new();
    let mut item_buf = String::new();
    while let Some(ev) = reader.next_event()? {
        match ev {
            XmlEvent::Start { name, .. } => match loc(name) {
                "customLists" => in_custom = true,
                "list" if in_custom => {
                    if lists.len() >= MAX_CUSTOM_LISTS {
                        return Err(budget(format!(
                            "사용자 지정 목록 수가 한도({MAX_CUSTOM_LISTS})를 초과했습니다."
                        )));
                    }
                    in_list = true;
                    cur_list.clear();
                }
                "item" if in_list => {
                    if cur_list.len() >= MAX_CUSTOM_LIST_ITEMS {
                        return Err(budget(format!(
                            "사용자 지정 목록 항목 수가 한도({MAX_CUSTOM_LIST_ITEMS})를 초과했습니다."
                        )));
                    }
                    in_item = true;
                    item_buf.clear();
                }
                _ => {}
            },
            XmlEvent::Text(text) if in_item => {
                if item_buf.len() + text.len() > MAX_CUSTOM_LIST_ITEM_BYTES {
                    return Err(budget(
                        "사용자 지정 목록 항목 길이가 허용 상한을 초과했습니다.",
                    ));
                }
                item_buf.push_str(&text);
            }
            XmlEvent::End(name) => match loc(name) {
                "item" if in_item => {
                    in_item = false;
                    cur_list.push(std::mem::take(&mut item_buf));
                }
                "list" if in_list => {
                    in_list = false;
                    lists.push(std::mem::take(&mut cur_list));
                }
                "customLists" if in_custom => in_custom = false,
                _ => {}
            },
            _ => {}
        }
    }
    validate_custom_lists(&lists)?;
    Ok(lists)
}

/// Reads workbook-level watch entries from both extension layouts: our `<eo:watchItem>`
/// elements and the `xlsx6` engine's `<watchWindow><watch r="…"/>` layout, deduplicated in
/// document order so files round-trip across the two save paths.
pub(crate) fn read_workbook_watch_ext(
    wb_xml: &str,
    sheet_names: &[String],
) -> Result<Vec<WorkbookWatchItem>, ConsorsOfficeError> {
    let mut reader = XmlReader::unbounded(wb_xml);
    let mut items: Vec<WorkbookWatchItem> = Vec::new();
    let name_refs: Vec<&str> = sheet_names.iter().map(String::as_str).collect();
    let mut in_watch_window = false;
    let mut push_item = |raw_sheet: &str, raw_ref: &str| -> Result<(), ConsorsOfficeError> {
        let (r, c) = parse_strict_cell_coord(raw_ref, LAST_ROW, LAST_COL)
            .ok_or_else(|| invalid(format!("잘못된 조사식 셀 참조: {raw_ref}")))?;
        let item = WorkbookWatchItem {
            sheet: raw_sheet.trim().to_string(),
            cell_ref: format_cell_coord(r, c),
        };
        validate_watch_items(std::slice::from_ref(&item), &name_refs, LAST_ROW, LAST_COL)?;
        let duplicate = items.iter().any(|existing| {
            existing.sheet.eq_ignore_ascii_case(&item.sheet) && existing.cell_ref == item.cell_ref
        });
        if duplicate {
            return Ok(());
        }
        if items.len() >= MAX_WATCH_ITEMS {
            return Err(budget(format!(
                "조사식 항목 수가 한도({MAX_WATCH_ITEMS})를 초과했습니다."
            )));
        }
        items.push(item);
        Ok(())
    };
    while let Some(ev) = reader.next_event()? {
        match ev {
            XmlEvent::Start { name, attrs } => match loc(name) {
                "watchWindow" => in_watch_window = true,
                "watchItem" => {
                    let raw_sheet = attr(&attrs, "sheet")
                        .ok_or_else(|| invalid("조사식 항목에 시트 이름이 없습니다."))?;
                    let raw_ref = attr(&attrs, "ref")
                        .ok_or_else(|| invalid("조사식 항목에 셀 참조가 없습니다."))?;
                    push_item(&raw_sheet, &raw_ref)?;
                }
                "watch" if in_watch_window => {
                    let raw_sheet = attr(&attrs, "sheet")
                        .ok_or_else(|| invalid("조사식 항목에 시트 이름이 없습니다."))?;
                    let raw_ref = attr(&attrs, "r")
                        .or_else(|| attr(&attrs, "ref"))
                        .ok_or_else(|| invalid("조사식 항목에 셀 참조가 없습니다."))?;
                    push_item(&raw_sheet, &raw_ref)?;
                }
                _ => {}
            },
            XmlEvent::End(name) if loc(name) == "watchWindow" => {
                in_watch_window = false;
            }
            _ => {}
        }
    }
    Ok(items)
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
    let lists = stylings.first().map_or(&[][..], |st| &st.custom_lists[..]);
    if !lists.is_empty() {
        xml.push_str(
            "<config:config-item-set config:name=\"EoCustomLists\"><config:config-item-map-indexed config:name=\"Lists\">",
        );
        for list in lists {
            xml.push_str(
                "<config:config-item-map-entry><config:config-item-map-indexed config:name=\"Items\">",
            );
            for item in list {
                let _ = write!(
                    xml,
                    "<config:config-item-map-entry><config:config-item config:name=\"Value\" config:type=\"string\">{}</config:config-item></config:config-item-map-entry>",
                    XmlSanitizer::escape(item)
                );
            }
            xml.push_str("</config:config-item-map-indexed></config:config-item-map-entry>");
        }
        xml.push_str("</config:config-item-map-indexed></config:config-item-set>");
    }
    let ranged = stylings
        .iter()
        .any(|st| st.protect.as_ref().is_some_and(|p| !p.ranges.is_empty()));
    if ranged {
        xml.push_str(
            "<config:config-item-set config:name=\"EoProtectedRanges\"><config:config-item-map-named config:name=\"Sheets\">",
        );
        for (&name, st) in sheets.iter().zip(stylings) {
            let Some(protect) = st.protect.as_ref().filter(|p| !p.ranges.is_empty()) else {
                continue;
            };
            let _ = write!(
                xml,
                "<config:config-item-map-entry config:name=\"{}\"><config:config-item-map-indexed config:name=\"Ranges\">",
                XmlSanitizer::escape(name)
            );
            for range in &protect.ranges {
                xml.push_str("<config:config-item-map-entry>");
                let item = |key: &str, value: &str| {
                    format!(
                        "<config:config-item config:name=\"{key}\" config:type=\"string\">{}</config:config-item>",
                        XmlSanitizer::escape(value)
                    )
                };
                xml.push_str(&item("Name", &range.name));
                let sqref: Vec<String> = range.areas.iter().map(format_box).collect();
                xml.push_str(&item("Sqref", &sqref.join(" ")));
                if let Some(odf) = range.credential.odf_part() {
                    xml.push_str(&item("Key", &odf.key));
                    if let Some(algorithm) = &odf.algorithm {
                        xml.push_str(&item("Algorithm", algorithm));
                    }
                }
                if let Some(descriptor) = &range.descriptor {
                    xml.push_str(&item("Descriptor", descriptor));
                }
                xml.push_str("</config:config-item-map-entry>");
            }
            xml.push_str("</config:config-item-map-indexed></config:config-item-map-entry>");
        }
        xml.push_str("</config:config-item-map-named></config:config-item-set>");
    }
    xml
}

fn format_box(b: &CellBox) -> String {
    let a = format_cell_coord(b.row0, b.col0);
    let z = format_cell_coord(b.row1, b.col1);
    if a == z {
        a
    } else {
        format!("{a}:{z}")
    }
}

pub(crate) fn read_ods_meta_config(
    settings_xml: &str,
    stylings: &mut [(String, SheetStyling)],
    max_row: u32,
    max_col: u32,
) -> Result<(), ConsorsOfficeError> {
    let mut reader = XmlReader::unbounded(settings_xml);
    let mut mode = 0u8; // 1 = EoIgnoredErrors, 2 = EoWatchList, 3 = EoProtectedRanges, 4 = EoCustomLists
    let mut cur_sheet: Option<String> = None;
    let mut in_entry = false;
    let mut item_name: Option<String> = None;
    let mut buf = String::new();
    let mut sqref_buf = String::new();
    let mut flags_val: Option<u8> = None;
    let mut watch_sheet = String::new();
    let mut watch_ref = String::new();
    let mut custom_lists: Vec<Vec<String>> = Vec::new();
    let mut custom_list: Vec<String> = Vec::new();
    let mut in_custom_list = false;
    let mut custom_item_buf = String::new();
    let mut range_name = String::new();
    let mut range_sqref = String::new();
    let mut range_key: Option<String> = None;
    let mut range_alg: Option<String> = None;
    let mut range_desc: Option<String> = None;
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
                        Some("EoProtectedRanges") => 3,
                        Some("EoCustomLists") => 4,
                        _ => 0,
                    };
                }
                "config-item-map-entry" if mode == 4 => {
                    if !in_custom_list {
                        if custom_lists.len() >= MAX_CUSTOM_LISTS {
                            return Err(budget(format!(
                                "ODS 사용자 지정 목록 수가 한도({MAX_CUSTOM_LISTS})를 초과했습니다."
                            )));
                        }
                        in_custom_list = true;
                        custom_list.clear();
                    } else {
                        if custom_list.len() >= MAX_CUSTOM_LIST_ITEMS {
                            return Err(budget(format!(
                                "ODS 사용자 지정 목록 항목 수가 한도({MAX_CUSTOM_LIST_ITEMS})를 초과했습니다."
                            )));
                        }
                        in_entry = true;
                        custom_item_buf.clear();
                    }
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
                "config-item-map-entry" if mode == 3 => {
                    if cur_sheet.is_none() {
                        cur_sheet = config_attr_name(&attrs);
                    } else {
                        in_entry = true;
                        range_name.clear();
                        range_sqref.clear();
                        range_key = None;
                        range_alg = None;
                        range_desc = None;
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
                if mode == 4 && buf.len() + text.len() > MAX_CUSTOM_LIST_ITEM_BYTES {
                    return Err(budget(
                        "ODS 사용자 지정 목록 항목 길이가 허용 상한을 초과했습니다.",
                    ));
                }
                buf.push_str(&text);
            }
            XmlEvent::End(name) => match loc(name) {
                "config-item" if in_entry => {
                    if let Some(key) = item_name.take() {
                        if mode == 4 {
                            if key == "Value" {
                                custom_item_buf.clear();
                                custom_item_buf.push_str(&buf);
                            }
                        } else {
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
                            } else if mode == 3 {
                                match key.as_str() {
                                    "Name" => range_name = v,
                                    "Sqref" => range_sqref = v,
                                    "Key" => range_key = Some(v),
                                    "Algorithm" => range_alg = Some(v),
                                    "Descriptor" => range_desc = Some(v),
                                    _ => {}
                                }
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
                    } else if mode == 3 {
                        let mut areas = Vec::new();
                        for tok in range_sqref.split_ascii_whitespace() {
                            if areas.len() >= MAX_RANGE_AREAS {
                                return Err(budget(format!(
                                    "ODS 보호 범위 영역 수가 한도({MAX_RANGE_AREAS})를 초과했습니다."
                                )));
                            }
                            let area = CellBox::parse(tok).ok_or_else(|| {
                                invalid(format!("잘못된 ODS 보호 범위 셀 참조: {tok}"))
                            })?;
                            areas.push(area);
                        }
                        if areas.is_empty() {
                            return Err(invalid("ODS 보호 범위 셀 참조가 비어 있습니다."));
                        }
                        let credential = match (range_key.take(), range_alg.take()) {
                            (None, None) => Credential::None,
                            (None, Some(algorithm)) => Credential::Odf(OdfKey {
                                key: String::new(),
                                algorithm: Some(algorithm),
                            }),
                            (Some(key), algorithm) => Credential::Odf(OdfKey { key, algorithm }),
                        };
                        if !credential_within_bounds(&credential)
                            || range_name.chars().count() > MAX_PROTECT_TEXT_CHARS
                            || range_desc
                                .as_deref()
                                .is_some_and(|d| d.chars().count() > MAX_PROTECT_TEXT_CHARS)
                        {
                            return Err(budget(
                                "ODS 보호 범위 정보의 문자열이 허용 길이를 초과했습니다.",
                            ));
                        }
                        let range = ProtectedRange {
                            name: range_name.clone(),
                            areas,
                            credential,
                            descriptor: range_desc.take(),
                        };
                        if let Some(sh) = cur_sheet.as_deref() {
                            if let Some((_, st)) = stylings.iter_mut().find(|(n, _)| n == sh) {
                                let protect =
                                    st.protect.get_or_insert_with(SheetProtection::default);
                                if protect.ranges.len() >= MAX_PROTECTED_RANGES {
                                    return Err(budget(format!(
                                        "ODS 보호 범위 수가 한도({MAX_PROTECTED_RANGES})를 초과했습니다."
                                    )));
                                }
                                protect.ranges.push(range);
                            }
                        }
                    } else if mode == 4 {
                        custom_list.push(std::mem::take(&mut custom_item_buf));
                    }
                }
                "config-item-map-entry" if mode == 4 && !in_entry => {
                    if in_custom_list {
                        in_custom_list = false;
                        custom_lists.push(std::mem::take(&mut custom_list));
                    }
                }
                "config-item-map-entry" if (mode == 1 || mode == 3) && !in_entry => {
                    cur_sheet = None;
                }
                "config-item-set" => {
                    mode = 0;
                    cur_sheet = None;
                    in_entry = false;
                    in_custom_list = false;
                }
                _ => {}
            },
            _ => {}
        }
    }
    validate_custom_lists(&custom_lists)?;
    if let Some((_, first)) = stylings.first_mut() {
        first.watch_list = watches;
        first.custom_lists = custom_lists;
    }
    Ok(())
}
