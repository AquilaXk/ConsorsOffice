//! Tables in ODS (PD-224): `table:database-ranges` with one `table:database-range` per table.

use std::fmt::Write;

use super::filter as ods_filter;
use super::names::{quote, split_address};
use crate::rtf_xml_helpers::{extract_attr_from_fragment, extract_balanced_elements};
use crate::sheet_filter::{FilterColumn, SheetFilter, MAX_FILTER_ROWS};
use crate::sheet_styling::sheet_layout_runs::{add_run, intersect_runs, subtract_runs};
use crate::sheet_table::{unique_table_names, SheetTable, TableRegistry};
use crate::{CellBox, ConsorsOfficeError, SheetStyling, XmlSanitizer};

const ANONYMOUS_PREFIX: &str = "__Anonymous_";
const SHEET_FILTER_PREFIX: &str = "__Anonymous_Sheet_DB__";
const FLAG_TOKENS: [&str; 4] = [
    "first-column",
    "last-column",
    "row-stripes",
    "column-stripes",
];

fn flags_of(table: &SheetTable) -> String {
    let on = [
        table.first_column,
        table.last_column,
        table.row_stripes,
        table.column_stripes,
    ];
    FLAG_TOKENS
        .iter()
        .zip(on)
        .filter_map(|(token, on)| on.then_some(*token))
        .collect::<Vec<_>>()
        .join(" ")
}

fn apply_flags(table: &mut SheetTable, text: &str) {
    let has = |token: &str| text.split_whitespace().any(|t| t == token);
    table.first_column = has(FLAG_TOKENS[0]);
    table.last_column = has(FLAG_TOKENS[1]);
    table.row_stripes = has(FLAG_TOKENS[2]);
    table.column_stripes = has(FLAG_TOKENS[3]);
}

fn address(sheet: &str, range: &CellBox) -> String {
    let (head, tail) = range
        .to_a1()
        .split_once(':')
        .map(|(a, b)| (a.to_string(), b.to_string()))
        .unwrap_or_else(|| (range.to_a1(), range.to_a1()));
    let sheet = quote(sheet);
    format!("{sheet}.{head}:{sheet}.{tail}")
}

fn parse_address(text: &str) -> Option<(String, CellBox)> {
    let (from, to) = text.split_once(':')?;
    let (sheet, first) = split_address(from)?;
    let (other, last) = split_address(to)?;
    let sheet = sheet?;
    if other.is_some_and(|o| !o.eq_ignore_ascii_case(&sheet)) {
        return None;
    }
    let range = CellBox::parse(&format!("{first}:{last}"))?;
    Some((sheet, range))
}

pub(crate) fn database_ranges_xml(stylings: &[SheetStyling], sheets: &[&str]) -> String {
    if stylings
        .iter()
        .all(|st| st.tables.is_empty() && st.filter.is_none())
    {
        return String::new();
    }
    let taken = stylings
        .first()
        .into_iter()
        .flat_map(|st| st.defined_names.iter().map(|n| n.name.as_str()));
    let named = unique_table_names(stylings.iter().map(|st| &st.tables[..]), taken);
    let mut out = String::from("<table:database-ranges>");
    for (i, (tables, sheet)) in named.iter().zip(sheets).enumerate() {
        if let Some(filter) = stylings.get(i).and_then(|st| st.filter.as_ref()) {
            let _ = write!(
                out,
                "<table:database-range table:name=\"{SHEET_FILTER_PREFIX}{i}\" table:target-range-address=\"{}\" table:display-filter-buttons=\"true\">{}</table:database-range>",
                XmlSanitizer::escape(&address(sheet, &filter.range)),
                ods_filter::filter_xml(&filter.range, &filter.columns)
            );
        }
        for table in tables {
            let _ = write!(
                out,
                "<table:database-range table:name=\"{}\" table:target-range-address=\"{}\" table:contains-header=\"{}\" table:display-filter-buttons=\"{}\"",
                XmlSanitizer::escape(&table.name),
                XmlSanitizer::escape(&address(sheet, &table.range)),
                table.header,
                table.filter.is_some()
            );
            if table.totals {
                out.push_str(" calcext:contains-footer=\"true\"");
            }
            if let Some(style) = &table.style {
                let _ = write!(out, " eo:table-style=\"{}\"", XmlSanitizer::escape(style));
            }
            let flags = flags_of(table);
            if !flags.is_empty() {
                let _ = write!(out, " eo:table-flags=\"{flags}\"");
            }
            let conditions = table
                .filter
                .as_deref()
                .map(|columns| ods_filter::filter_xml(&table.filter_range(), columns))
                .unwrap_or_default();
            if conditions.is_empty() {
                out.push_str("/>");
            } else {
                let _ = write!(out, ">{conditions}</table:database-range>");
            }
        }
    }
    out.push_str("</table:database-ranges>");
    out
}

pub(crate) fn read_tables(
    content: &str,
    stylings: &mut [(String, SheetStyling)],
) -> Result<(), ConsorsOfficeError> {
    if !content.contains("table:database-range") {
        stylings
            .iter_mut()
            .for_each(|(_, st)| assign_filtered_rows(st));
        return Ok(());
    }
    let taken: Vec<String> = stylings
        .first()
        .into_iter()
        .flat_map(|(_, st)| st.defined_names.iter().map(|n| n.name.clone()))
        .collect();
    let mut registry = TableRegistry::new(taken.iter().map(String::as_str));
    let mut lost = 0u32;
    for (_, block) in extract_balanced_elements(content, "table:database-ranges") {
        for (attrs, inner) in extract_balanced_elements(block, "table:database-range") {
            let attr =
                |name: &str| extract_attr_from_fragment(attrs, name).map(XmlSanitizer::unescape);
            let name = attr("table:name").unwrap_or_default();
            if attr("table:is-selection").as_deref() == Some("true") {
                continue;
            }
            let found = attr("table:target-range-address").and_then(|a| parse_address(&a));
            if name.starts_with(ANONYMOUS_PREFIX) {
                if name.starts_with(SHEET_FILTER_PREFIX)
                    && attr("table:display-filter-buttons").as_deref() == Some("true")
                    && attr("table:contains-header").as_deref() != Some("false")
                {
                    read_sheet_filter(found, inner, stylings);
                }
                continue;
            }
            let styling = found
                .as_ref()
                .and_then(|(sheet, _)| stylings.iter_mut().find(|(n, _)| n == sheet));
            let (Some((_, range)), Some((_, styling))) = (found, styling) else {
                registry.note_turned_away()?;
                lost += 1;
                continue;
            };
            let mut table = SheetTable::new(name, range);
            table.header = attr("table:contains-header").as_deref() != Some("false");
            table.totals = attr("calcext:contains-footer").as_deref() == Some("true");
            table.style = attr("eo:table-style");
            table.row_stripes = false;
            if let Some(flags) = attr("eo:table-flags") {
                apply_flags(&mut table, &flags);
            }
            if table.header && attr("table:display-filter-buttons").as_deref() == Some("true") {
                table.filter = Some(filter_columns(inner, &table.filter_range()));
            }
            if !registry.admit(&mut styling.tables, table)? {
                styling.tables_rejected = styling.tables_rejected.saturating_add(1);
            }
        }
    }
    if let Some((_, first)) = stylings.first_mut() {
        first.tables_rejected = first.tables_rejected.saturating_add(lost);
    }
    for (_, styling) in stylings.iter_mut() {
        drop_filter_over_tables(styling);
        assign_filtered_rows(styling);
    }
    Ok(())
}

fn drop_filter_over_tables(styling: &mut SheetStyling) {
    if let Some(range) = styling.filter.as_ref().map(|f| f.range) {
        if styling.tables.iter().any(|t| t.overlaps(&range)) {
            styling.filter = None;
        }
    }
}

pub(crate) fn filter_within_bounds(styling: &SheetStyling, limits: (u32, u32)) -> bool {
    styling
        .filter
        .as_ref()
        .is_none_or(|f| f.within_bounds() && f.range.row1 <= limits.0 && f.range.col1 <= limits.1)
}

fn filter_columns(inner: &str, range: &CellBox) -> Vec<FilterColumn> {
    extract_balanced_elements(inner, "table:filter")
        .into_iter()
        .next()
        .map(|(_, body)| ods_filter::parse_filter(body, range))
        .unwrap_or_default()
}

fn read_sheet_filter(
    found: Option<(String, CellBox)>,
    inner: &str,
    stylings: &mut [(String, SheetStyling)],
) {
    let Some((sheet, range)) = found else {
        return;
    };
    let Some((_, styling)) = stylings.iter_mut().find(|(n, _)| *n == sheet) else {
        return;
    };
    if styling.filter.is_some() {
        return;
    }
    let mut filter = SheetFilter::new(range);
    filter.columns = filter_columns(inner, &range);
    if filter.within_bounds() {
        styling.filter = Some(filter);
    }
}

fn assign_filtered_rows(styling: &mut SheetStyling) {
    let mut rest = std::mem::take(&mut styling.filtered_rows);
    if rest.is_empty() {
        return;
    }
    let mut claim = |first: u32, last: u32| {
        let mine = intersect_runs(&rest, &[(first, last)]);
        rest = subtract_runs(&rest, &mine);
        mine
    };
    if let Some(filter) = styling.filter.as_mut() {
        filter.hidden = claim(filter.range.row0 + 1, filter.range.row1);
    }
    for table in &mut styling.tables {
        let range = table.filter_range();
        if table.filter.is_some() && range.row1 - range.row0 < MAX_FILTER_ROWS {
            table.filter_hidden = claim(range.row0 + 1, range.row1);
        }
    }
    for &(first, last) in &rest {
        add_run(&mut styling.hidden_rows, first, last);
    }
}
