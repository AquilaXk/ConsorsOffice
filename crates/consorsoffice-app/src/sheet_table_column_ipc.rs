//! `evaluate_sheet` with `sessionAction` `tableColumn`: the formulas that name a table are written anew after an
//! edit of the table, as the spreadsheet program does (PD-225, PD-231). No session is needed: the page sends the
//! formulas that have a bracket (or the table's name) and the tables, and applies what comes back.
//!
//! `{table, from, to, tables:{"Sheet1":[table, ...]}, formulas:[{sheet, cell, text}], names?:[...]}` ->
//! `{rewrites:[{sheet, cell, text}], names:[...]|null}`: the formulas (text with its `=`) whose text changed,
//! and the whole list of defined names when one of them changed. `op` says the edit: absent or `column` (a
//! column of `table` got the name `to`; `from` is the old one), `rename` (the table `table` is named `to`) and
//! `range` (the table `table` becomes a plain range: its references are the cells they stand for). A reference
//! that does not name the table (`[@Q1]` in a cell of the table does, one outside any table does not) stays as written.

use crate::sheet_names_json::{names_field, names_json};
use crate::sheet_table_json::tables_by_sheet;
use crate::ConsorsOfficeIpcRouter;
use consorsoffice_formats::sheet_engine::PackedCellCoordinate;
use consorsoffice_formats::{
    convert_table_refs, may_hold_structured_ref, rename_column_refs, rename_table_refs,
    rename_tables_refs, ConsorsOfficeError, DefinedName, SheetTable, StrictJsonValue, TableLookup,
    MAX_TABLES, MAX_TABLE_TEXT_CHARS,
};
use std::collections::HashMap;

type Entries = [(String, StrictJsonValue)];

/// Formulas one request may carry.
const MAX_FORMULAS: usize = 1_000_000;

fn bad(what: &str) -> ConsorsOfficeError {
    ConsorsOfficeError::InvalidArgument(format!("표 열 이름 요청이 올바르지 않습니다: {what}"))
}

/// Whether `s` is already unchanged by Unicode lower-casing.
fn is_lowercase_text(s: &str) -> bool {
    if s.is_ascii() {
        return !s.bytes().any(|b| b.is_ascii_uppercase());
    }
    s.chars().all(|c| {
        if c.is_ascii() {
            !c.is_ascii_uppercase()
        } else {
            let mut lowered = c.to_lowercase();
            lowered.next() == Some(c) && lowered.next().is_none()
        }
    })
}

/// `haystack.to_lowercase().contains(needle_lower)` without allocating for ASCII or lower-case text.
fn lowercase_contains(haystack: &str, needle_lower: &str) -> bool {
    if needle_lower.is_empty() {
        return true;
    }
    if haystack.is_ascii() {
        if !haystack.bytes().any(|b| b.is_ascii_uppercase()) {
            return haystack.contains(needle_lower);
        }
        if !needle_lower.is_ascii() {
            return false;
        }
        let (haystack, needle) = (haystack.as_bytes(), needle_lower.as_bytes());
        if needle.len() > haystack.len() {
            return false;
        }
        let first = needle[0];
        let last_start = haystack.len() - needle.len();
        let mut i = 0;
        while i <= last_start {
            let mut b = haystack[i];
            if b.is_ascii_uppercase() {
                b += 32;
            }
            if b == first {
                let mut j = 1;
                while j < needle.len() {
                    let mut c = haystack[i + j];
                    if c.is_ascii_uppercase() {
                        c += 32;
                    }
                    if c != needle[j] {
                        break;
                    }
                    j += 1;
                }
                if j == needle.len() {
                    return true;
                }
            }
            i += 1;
        }
        return false;
    }
    if is_lowercase_text(haystack) {
        return haystack.contains(needle_lower);
    }
    haystack.to_lowercase().contains(needle_lower)
}

/// The tables of the sheet named `sheet` without case, reusing `key` for names that need lowering.
fn sheet_tables<'a>(
    sheets: &'a HashMap<String, &'a [SheetTable]>,
    exact_keys: &HashMap<&str, String>,
    sheet: &str,
    key: &mut String,
) -> &'a [SheetTable] {
    if let Some(lower) = exact_keys.get(sheet) {
        return sheets.get(lower.as_str()).copied().unwrap_or(&[]);
    }
    if sheet.is_ascii() && !sheet.bytes().any(|b| b.is_ascii_uppercase()) {
        return sheets.get(sheet).copied().unwrap_or(&[]);
    }
    key.clear();
    if sheet.is_ascii() {
        key.reserve(sheet.len());
        for &b in sheet.as_bytes() {
            key.push(char::from(b.to_ascii_lowercase()));
        }
    } else {
        key.extend(sheet.chars().flat_map(char::to_lowercase));
    }
    sheets.get(key.as_str()).copied().unwrap_or(&[])
}

fn text_field<'a>(entries: &'a Entries, key: &str) -> Result<&'a str, ConsorsOfficeError> {
    StrictJsonValue::get_field(entries, key)
        .and_then(StrictJsonValue::as_str)
        .filter(|t| !t.is_empty() && t.chars().count() <= MAX_TABLE_TEXT_CHARS)
        .ok_or_else(|| bad(key))
}

/// The table of `tables` that has the cell, if any.
fn table_of(tables: &[SheetTable], coord: PackedCellCoordinate) -> Option<&SheetTable> {
    tables.iter().find(|t| {
        let r = t.range;
        (r.row0..=r.row1).contains(&coord.row()) && (r.col0..=r.col1).contains(&coord.col())
    })
}

/// What an edit of a table does to a formula's text.
enum Edit<'a> {
    Column {
        table: &'a str,
        from: &'a str,
        to: &'a str,
    },
    Rename {
        from: &'a str,
        to: &'a str,
        from_lower: String,
    },
    RenameBatch {
        pairs: Vec<(&'a str, &'a str)>,
        needles: Vec<String>,
    },
    Range {
        table: &'a SheetTable,
        sheet: &'a str,
        name_lower: String,
    },
}

impl Edit<'_> {
    /// Whether a formula body may need the edit (a cheap test before a scan).
    fn may_apply(&self, body: &str) -> bool {
        match self {
            Self::Column { .. } => may_hold_structured_ref(body),
            Self::Rename { from_lower, .. } => {
                may_hold_structured_ref(body) || lowercase_contains(body, from_lower)
            }
            Self::RenameBatch { needles, .. } => {
                if may_hold_structured_ref(body) {
                    return true;
                }
                needles.iter().any(|n| lowercase_contains(body, n))
            }
            Self::Range { name_lower, .. } => {
                may_hold_structured_ref(body) || lowercase_contains(body, name_lower)
            }
        }
    }

    /// The body written anew for a cell of `sheet` at the zero-based `row` that is in the table `own`, or the
    /// definition of a name (no sheet, no row, no table).
    fn rewrite(
        &self,
        body: &str,
        sheet: &str,
        row: u32,
        own: Option<&SheetTable>,
        own_sheet: &str,
    ) -> Option<String> {
        match self {
            Self::Column { table, from, to } => {
                rename_column_refs(body, own.map(|t| t.name.as_str()), table, from, to)
            }
            Self::Rename { from, to, .. } => rename_table_refs(body, from, to),
            Self::RenameBatch { pairs, .. } => rename_tables_refs(body, pairs),
            Self::Range {
                table,
                sheet: table_sheet,
                ..
            } => {
                let find = |name: &str| {
                    name.eq_ignore_ascii_case(&table.name)
                        .then_some((*table_sheet, *table))
                };
                let own = own
                    .filter(|t| t.name.eq_ignore_ascii_case(&table.name))
                    .map(|t| (own_sheet, t));
                let lookup = TableLookup { find: &find, own };
                convert_table_refs(body, sheet, row, &lookup, table, table_sheet)
            }
        }
    }
}

impl ConsorsOfficeIpcRouter {
    /// See the module header.
    pub(crate) fn table_column_rewrites(entries: &Entries) -> Result<String, ConsorsOfficeError> {
        // The tables of each sheet by its name without case: one lookup per formula.
        let by_sheet: Vec<(String, Vec<SheetTable>)> = tables_by_sheet(entries)?
            .into_iter()
            .map(|(name, field)| (name, field.tables.unwrap_or_default()))
            .collect();
        let exact_keys: HashMap<&str, String> = by_sheet
            .iter()
            .map(|(name, _)| (name.as_str(), name.to_lowercase()))
            .collect();
        let sheets: HashMap<String, &[SheetTable]> = by_sheet
            .iter()
            .map(|(name, tables)| (name.to_lowercase(), tables.as_slice()))
            .collect();
        let op = StrictJsonValue::get_str(entries, "op").unwrap_or("column");
        let edit = match op {
            "column" => Edit::Column {
                table: text_field(entries, "table")?,
                from: text_field(entries, "from")?,
                to: text_field(entries, "to")?,
            },
            "rename" => {
                let from = text_field(entries, "table")?;
                let to = text_field(entries, "to")?;
                Edit::Rename {
                    from,
                    to,
                    from_lower: from.to_lowercase(),
                }
            }
            "renameBatch" => {
                let items = StrictJsonValue::get_field(entries, "renames")
                    .and_then(StrictJsonValue::as_array)
                    .filter(|a| !a.is_empty() && a.len() <= MAX_TABLES)
                    .ok_or_else(|| bad("renames"))?;
                let mut pairs = Vec::with_capacity(items.len());
                let mut needles = Vec::with_capacity(items.len());
                for item in items {
                    let pair = item
                        .as_array()
                        .filter(|p| p.len() == 2)
                        .ok_or_else(|| bad("renames"))?;
                    fn valid(v: &StrictJsonValue) -> Option<&str> {
                        v.as_str()
                            .filter(|s| !s.is_empty() && s.chars().count() <= MAX_TABLE_TEXT_CHARS)
                    }
                    let (Some(from), Some(to)) = (valid(&pair[0]), valid(&pair[1])) else {
                        return Err(bad("renames"));
                    };
                    needles.push(from.to_lowercase());
                    pairs.push((from, to));
                }
                Edit::RenameBatch { pairs, needles }
            }
            "range" => {
                let table = text_field(entries, "table")?;
                let (sheet, found) = by_sheet
                    .iter()
                    .find_map(|(sheet, tables)| {
                        tables
                            .iter()
                            .find(|t| t.name.eq_ignore_ascii_case(table))
                            .map(|t| (sheet.as_str(), t))
                    })
                    .ok_or_else(|| bad("table"))?;
                Edit::Range {
                    table: found,
                    sheet,
                    name_lower: found.name.to_lowercase(),
                }
            }
            _ => return Err(bad("op")),
        };
        let formulas = StrictJsonValue::get_field(entries, "formulas")
            .and_then(StrictJsonValue::as_array)
            .ok_or_else(|| bad("formulas"))?;
        if formulas.len() > MAX_FORMULAS {
            return Err(bad("formulas"));
        }
        let mut out = String::from("{\"rewrites\":[");
        let mut first = true;
        let mut sheet_key = String::new();
        for item in formulas {
            let fields = item.as_object().ok_or_else(|| bad("formulas"))?;
            let field = |key: &str| {
                StrictJsonValue::get_field(fields, key)
                    .and_then(StrictJsonValue::as_str)
                    .ok_or_else(|| bad(key))
            };
            let (sheet, cell, formula) = (field("sheet")?, field("cell")?, field("text")?);
            let Some(body) = formula.strip_prefix('=').filter(|b| edit.may_apply(b)) else {
                continue;
            };
            let coord = PackedCellCoordinate::parse_a1(cell)?;
            let own = table_of(
                sheet_tables(&sheets, &exact_keys, sheet, &mut sheet_key),
                coord,
            );
            let Some(new) = edit.rewrite(body, sheet, coord.row(), own, sheet) else {
                continue;
            };
            if !first {
                out.push(',');
            }
            first = false;
            out.push_str("{\"sheet\":\"");
            ConsorsOfficeIpcRouter::escape_json_into(&mut out, sheet);
            out.push_str("\",\"cell\":\"");
            ConsorsOfficeIpcRouter::escape_json_into(&mut out, cell);
            out.push_str("\",\"text\":\"=");
            ConsorsOfficeIpcRouter::escape_json_into(&mut out, &new);
            out.push_str("\"}");
        }
        out.push_str("],\"names\":");
        let mut names = names_field(entries)?;
        let renamed = rewrite_names(&mut names, &edit);
        out.push_str(&if renamed {
            names_json(&names)
        } else {
            "null".to_string()
        });
        if let Some(texts) = StrictJsonValue::get_field(entries, "texts")
            .filter(|v| !matches!(v, StrictJsonValue::Null))
        {
            let items = texts.as_array().ok_or_else(|| bad("texts"))?;
            if items.len() > MAX_FORMULAS {
                return Err(bad("texts"));
            }
            out.push_str(",\"textRewrites\":[");
            let mut first_t = true;
            for (idx, item) in items.iter().enumerate() {
                let text = item.as_str().ok_or_else(|| bad("texts"))?;
                let body = text.strip_prefix('=').unwrap_or(text);
                if !edit.may_apply(body) {
                    continue;
                }
                let Some(new) = edit.rewrite(body, "", u32::MAX, None, "") else {
                    continue;
                };
                if !first_t {
                    out.push(',');
                }
                first_t = false;
                let prefix = if text.starts_with('=') { "=" } else { "" };
                out.push_str(&format!("[{idx},\"{prefix}"));
                ConsorsOfficeIpcRouter::escape_json_into(&mut out, &new);
                out.push_str("\"]");
            }
            out.push(']');
        }
        out.push('}');
        Ok(out)
    }
}

/// Writes the edit into the definitions of `names` (they sit in no table and have no row); whether one changed.
fn rewrite_names(names: &mut [DefinedName], edit: &Edit<'_>) -> bool {
    let mut changed = false;
    for def in names {
        let body = def.refers_to.trim_start_matches('=');
        if !edit.may_apply(body) {
            continue;
        }
        if let Some(new) = edit.rewrite(body, "", u32::MAX, None, "") {
            def.refers_to = new;
            changed = true;
        }
    }
    changed
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lowercase_contains_matches_the_reference_lowering() {
        let haystacks = [
            "",
            "=SUM(B1:C1)+A1",
            "=sum(sales[q1])",
            "=SALES[Q1]",
            "=표1[열]",
            "=ÉTÉ+İ",
            "=ΑΣ",
            "plain text",
        ];
        let needles = [
            "",
            "sum",
            "sales",
            "sales[q1]",
            "표1",
            "été",
            "i",
            "i\u{307}",
            "ασ",
            "ς",
            "a1",
            "zzz",
        ];
        for haystack in haystacks {
            for needle in needles {
                let lowered = needle.to_lowercase();
                assert_eq!(
                    lowercase_contains(haystack, &lowered),
                    haystack.to_lowercase().contains(&lowered),
                    "{haystack:?} / {needle:?}"
                );
            }
        }
    }

    #[test]
    fn lowercase_text_detection_keeps_unicode_lowercase_mapping() {
        for lower in ["", "abc", "표1", "été", "a1"] {
            assert!(is_lowercase_text(lower), "{lower:?}");
        }
        for upper in ["A", "Sales", "ÉTÉ", "İ"] {
            assert!(!is_lowercase_text(upper), "{upper:?}");
            assert_eq!(
                upper.to_lowercase(),
                upper
                    .chars()
                    .flat_map(char::to_lowercase)
                    .collect::<String>()
            );
        }
    }
}
