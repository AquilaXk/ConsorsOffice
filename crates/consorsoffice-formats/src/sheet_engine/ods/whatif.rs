//! ODF 1.3 (`§9.3.3 <table:scenario>`, OpenFormula `§6.14.11 MULTIPLE.OPERATIONS`)
//! what-if codec for ODS scenarios and data tables (`PD-476`).

use std::collections::{BTreeMap, BTreeSet};
use std::fmt::Write;

use crate::rtf_xml_helpers::parse_a1_zero_based;
use crate::sheet_styling::sheet_whatif::{
    ScenarioCell, SheetDataTable, SheetScenario, SheetWhatIf, MAX_DATA_TABLES,
    MAX_DATA_TABLE_CELLS, MAX_SCENARIOS, MAX_SCENARIO_CELLS, MAX_SHEET_DATA_TABLE_CELLS,
    MAX_WHATIF_TEXT_CHARS,
};
use crate::sheet_styling::SheetStyling;
use crate::xml_stream::Attrs;
use crate::{OdfCodec, XmlSanitizer};

fn a1_col(col: u32) -> String {
    crate::rtf_xml_helpers::format_col_letters(col)
}

fn a1_cell(row: u32, col: u32) -> String {
    format!("{}{}", a1_col(col), row + 1)
}

fn abs_a1(a1: &str) -> String {
    let clean = a1.trim().replace('$', "");
    let Some((r, c)) = parse_a1_zero_based(&clean) else {
        return clean;
    };
    format!("${}${}", a1_col(c), r + 1)
}

fn quote_ods_sheet(name: &str) -> String {
    let needs_quote = name.is_empty()
        || name
            .chars()
            .any(|ch| !ch.is_alphanumeric() && ch != '_' && ch < '\u{80}');
    if needs_quote {
        format!("'{}'", name.replace('\'', "''"))
    } else {
        name.to_string()
    }
}

fn data_table_formula_at(t: &SheetDataTable, row: u32, col: u32) -> Option<String> {
    if row < t.first_row
        || row > t.last_row
        || col < t.first_col
        || col > t.last_col
        || t.first_row == 0
        || t.first_col == 0
    {
        return None;
    }
    let hdr_row = t.first_row - 1;
    let hdr_col = t.first_col - 1;
    let cur_col_str = a1_col(col);
    let hdr_col_str = a1_col(hdr_col);
    let cur_row_1 = row + 1;
    let hdr_row_1 = hdr_row + 1;
    match (t.row_input.as_deref(), t.col_input.as_deref()) {
        (Some(ri), Some(ci)) => Some(format!(
            "MULTIPLE.OPERATIONS([.${hdr_col_str}${hdr_row_1}];[.{}];[.${hdr_col_str}{cur_row_1}];[.{}];[.{cur_col_str}${hdr_row_1}])",
            abs_a1(ci),
            abs_a1(ri),
        )),
        (None, Some(ci)) => Some(format!(
            "MULTIPLE.OPERATIONS([.{cur_col_str}${hdr_row_1}];[.{}];[.${hdr_col_str}{cur_row_1}])",
            abs_a1(ci),
        )),
        (Some(ri), None) => Some(format!(
            "MULTIPLE.OPERATIONS([.${hdr_col_str}{cur_row_1}];[.{}];[.{cur_col_str}${hdr_row_1}])",
            abs_a1(ri),
        )),
        (None, None) => None,
    }
}

pub(crate) struct OdsDataTableSweep<'a> {
    tables: &'a [SheetDataTable],
    starts: Vec<usize>,
    ends: Vec<usize>,
    next_start: usize,
    next_end: usize,
    active: BTreeSet<usize>,
    segments: Vec<(u32, u32, usize)>,
    current_row: Option<u32>,
    dirty: bool,
}

impl<'a> OdsDataTableSweep<'a> {
    pub(crate) fn new(tables: &'a [SheetDataTable]) -> Self {
        let tables = &tables[..tables.len().min(MAX_DATA_TABLES)];
        let usable: Vec<usize> = (0..tables.len())
            .filter(|&i| {
                let t = &tables[i];
                t.first_row != 0
                    && t.first_col != 0
                    && t.first_row <= t.last_row
                    && t.first_col <= t.last_col
                    && (t.row_input.is_some() || t.col_input.is_some())
            })
            .collect();
        let mut starts = usable.clone();
        starts.sort_unstable_by_key(|&i| tables[i].first_row);
        let mut ends = usable;
        ends.sort_unstable_by_key(|&i| tables[i].last_row);
        Self {
            tables,
            starts,
            ends,
            next_start: 0,
            next_end: 0,
            active: BTreeSet::new(),
            segments: Vec::new(),
            current_row: None,
            dirty: false,
        }
    }

    pub(crate) fn enter_row(&mut self, row: u32) {
        if self.current_row == Some(row) {
            return;
        }
        debug_assert!(self.current_row.is_none_or(|current| row >= current));
        self.current_row = Some(row);
        while self
            .starts
            .get(self.next_start)
            .is_some_and(|&i| self.tables[i].first_row <= row)
        {
            let i = self.starts[self.next_start];
            self.dirty |= self.active.insert(i);
            self.next_start += 1;
        }
        while self
            .ends
            .get(self.next_end)
            .is_some_and(|&i| self.tables[i].last_row < row)
        {
            let i = self.ends[self.next_end];
            self.dirty |= self.active.remove(&i);
            self.next_end += 1;
        }
        if self.dirty {
            self.rebuild_segments();
            self.dirty = false;
        }
    }

    fn rebuild_segments(&mut self) {
        self.segments.clear();
        if self.active.is_empty() {
            return;
        }
        let mut events: Vec<(u64, i8, usize)> = Vec::with_capacity(self.active.len() * 2);
        for &i in &self.active {
            let t = &self.tables[i];
            events.push((u64::from(t.first_col), 1, i));
            events.push((u64::from(t.last_col) + 1, -1, i));
        }
        events.sort_unstable_by_key(|&(col, kind, i)| (col, kind, i));
        let mut live: BTreeSet<usize> = BTreeSet::new();
        let mut idx = 0;
        while idx < events.len() {
            let col = events[idx].0;
            while idx < events.len() && events[idx].0 == col {
                let (_, kind, table) = events[idx];
                if kind > 0 {
                    live.insert(table);
                } else {
                    live.remove(&table);
                }
                idx += 1;
            }
            let Some(&first) = live.iter().next() else {
                continue;
            };
            let Some(&(next_col, _, _)) = events.get(idx) else {
                continue;
            };
            let start = u32::try_from(col).unwrap_or(u32::MAX);
            let end = u32::try_from(next_col - 1).unwrap_or(u32::MAX);
            if let Some(last) = self.segments.last_mut() {
                if last.2 == first && last.1.saturating_add(1) == start {
                    last.1 = end;
                    continue;
                }
            }
            self.segments.push((start, end, first));
        }
    }

    pub(crate) fn formula_at(&self, row: u32, col: u32) -> Option<String> {
        debug_assert_eq!(self.current_row, Some(row));
        let at = self.segments.partition_point(|&(start, _, _)| start <= col);
        let &(start, end, table) = self.segments.get(at.checked_sub(1)?)?;
        if col < start || col > end {
            return None;
        }
        data_table_formula_at(&self.tables[table], row, col)
    }
}

pub(crate) fn push_ods_scenario_tables(
    content: &mut String,
    sheet_name: &str,
    what_if: &SheetWhatIf,
    used_table_names: &mut std::collections::HashSet<String>,
) {
    if what_if.scenarios.is_empty() {
        return;
    }
    let qsheet = quote_ods_sheet(sheet_name);
    for (idx, s) in what_if.scenarios.iter().take(MAX_SCENARIOS).enumerate() {
        let mut table_name = s.name.clone();
        if table_name.is_empty() || !used_table_names.insert(table_name.to_lowercase()) {
            let mut n = idx + 1;
            loop {
                let candidate = format!("{}_scenario_{n}", sheet_name);
                if used_table_names.insert(candidate.to_lowercase()) {
                    table_name = candidate;
                    break;
                }
                n += 1;
            }
        }
        let mut ranges = String::new();
        for (i, c) in s.cells.iter().take(MAX_SCENARIO_CELLS).enumerate() {
            if i > 0 {
                ranges.push(' ');
            }
            let addr = a1_cell(c.row, c.col);
            let _ = write!(ranges, "{qsheet}.{addr}:{qsheet}.{addr}");
        }
        let _ = write!(
            content,
            "<table:table table:name=\"{}\" eo:scenario-host=\"{}\" eo:scenario-name=\"{}\">",
            XmlSanitizer::escape(&table_name),
            XmlSanitizer::escape(sheet_name),
            XmlSanitizer::escape(&s.name),
        );
        let _ = write!(
            content,
            "<table:scenario table:scenario-ranges=\"{}\" table:is-active=\"false\" table:protected=\"{}\" table:display-border=\"false\"",
            XmlSanitizer::escape(&ranges),
            if s.locked { "true" } else { "false" },
        );
        if !s.comment.is_empty() {
            let _ = write!(
                content,
                " table:comment=\"{}\"",
                XmlSanitizer::escape(&s.comment)
            );
        }
        if s.hidden {
            content.push_str(" eo:hidden=\"true\"");
        }
        if !s.user.is_empty() {
            let _ = write!(content, " eo:user=\"{}\"", XmlSanitizer::escape(&s.user));
        }
        content.push_str("/>");

        let mut rows: BTreeMap<u32, BTreeMap<u32, &str>> = BTreeMap::new();
        for c in s.cells.iter().take(MAX_SCENARIO_CELLS) {
            rows.entry(c.row).or_default().insert(c.col, &c.value);
        }
        let mut expected_row = 0u32;
        for (row, cols) in rows {
            if row > expected_row {
                let gap = row - expected_row;
                if gap == 1 {
                    content.push_str("<table:table-row><table:table-cell/></table:table-row>");
                } else {
                    let _ = write!(
                        content,
                        "<table:table-row table:number-rows-repeated=\"{gap}\"><table:table-cell/></table:table-row>"
                    );
                }
            }
            content.push_str("<table:table-row>");
            let mut expected_col = 0u32;
            for (col, val) in cols {
                if col > expected_col {
                    let gap = col - expected_col;
                    if gap == 1 {
                        content.push_str("<table:table-cell/>");
                    } else {
                        let _ = write!(
                            content,
                            "<table:table-cell table:number-columns-repeated=\"{gap}\"/>"
                        );
                    }
                }
                if let Some(formula) = val.strip_prefix('=') {
                    let of_expr = OdfCodec::to_open_formula_syntax(formula);
                    let _ = write!(
                        content,
                        "<table:table-cell table:formula=\"of:={}\"><text:p>{}</text:p></table:table-cell>",
                        XmlSanitizer::escape(&of_expr),
                        XmlSanitizer::escape(val),
                    );
                } else if let Ok(n) = val.trim().parse::<f64>() {
                    if n.is_finite() && !val.trim().is_empty() {
                        let _ = write!(
                            content,
                            "<table:table-cell office:value-type=\"float\" office:value=\"{n}\"><text:p>{}</text:p></table:table-cell>",
                            XmlSanitizer::escape(val),
                        );
                    } else {
                        let _ = write!(
                            content,
                            "<table:table-cell office:value-type=\"string\"><text:p>{}</text:p></table:table-cell>",
                            XmlSanitizer::escape(val),
                        );
                    }
                } else {
                    let _ = write!(
                        content,
                        "<table:table-cell office:value-type=\"string\"><text:p>{}</text:p></table:table-cell>",
                        XmlSanitizer::escape(val),
                    );
                }
                expected_col = col.saturating_add(1);
            }
            content.push_str("</table:table-row>");
            expected_row = row.saturating_add(1);
        }
        content.push_str("</table:table>");
    }
}

#[derive(Debug, Clone)]
pub(crate) struct OdsScenarioMeta {
    pub name: String,
    pub host_sheet: Option<String>,
    pub prev_sheet_idx: Option<usize>,
    pub locked: bool,
    pub hidden: bool,
    pub user: String,
    pub comment: String,
}

fn attr_unescaped(attrs: &Attrs<'_>, key: &str) -> Option<String> {
    attrs
        .iter_raw()
        .find(|(n, _)| *n == key)
        .map(|(_, v)| XmlSanitizer::unescape(v))
}

pub(crate) fn parse_scenario_meta(
    table_name: &str,
    host_attr: Option<&str>,
    name_attr: Option<&str>,
    prev_sheet_idx: Option<usize>,
    attrs: &Attrs<'_>,
) -> OdsScenarioMeta {
    let ranges = attr_unescaped(attrs, "table:scenario-ranges").unwrap_or_default();
    let locked = attr_unescaped(attrs, "table:protected")
        .is_some_and(|v| v.eq_ignore_ascii_case("true") || v == "1");
    let hidden = attr_unescaped(attrs, "eo:hidden")
        .is_some_and(|v| v.eq_ignore_ascii_case("true") || v == "1");
    let comment = attr_unescaped(attrs, "table:comment").unwrap_or_default();
    let user = attr_unescaped(attrs, "eo:user").unwrap_or_default();
    let host_from_ranges = sheet_from_ods_range(&ranges);
    let host_sheet = host_attr
        .filter(|s| !s.is_empty())
        .map(ToString::to_string)
        .or(host_from_ranges);
    let name = name_attr
        .filter(|s| !s.is_empty())
        .unwrap_or(table_name)
        .to_string();
    OdsScenarioMeta {
        name,
        host_sheet,
        prev_sheet_idx,
        locked,
        hidden,
        user,
        comment,
    }
}

fn sheet_from_ods_range(raw: &str) -> Option<String> {
    let trimmed = raw.trim_start().trim_start_matches('$');
    if let Some(rest) = trimmed.strip_prefix('\'') {
        let mut out = String::new();
        let mut chars = rest.chars().peekable();
        while let Some(ch) = chars.next() {
            if ch == '\'' {
                if chars.peek() == Some(&'\'') {
                    chars.next();
                    out.push('\'');
                    continue;
                }
                return (!out.is_empty()).then_some(out);
            }
            out.push(ch);
        }
        return None;
    }
    let token = trimmed.split_whitespace().next()?;
    let first = token.split(':').next()?;
    let (sheet, _) = first.split_once('.')?;
    let sheet = sheet.trim_start_matches('$');
    (!sheet.is_empty()).then(|| sheet.to_string())
}

fn short(value: &str) -> bool {
    value.chars().count() <= MAX_WHATIF_TEXT_CHARS && !value.contains('\0')
}

pub(crate) type OdsScenarioEntry = (OdsScenarioMeta, Vec<(u32, u32, String)>);

pub(crate) fn attach_ods_scenarios(
    scenarios: Vec<OdsScenarioEntry>,
    stylings: &mut [(String, SheetStyling)],
) {
    if stylings.is_empty() {
        return;
    }
    for (meta, raw_cells) in scenarios {
        let host_idx = match meta.host_sheet.as_deref() {
            Some(h) => stylings
                .iter()
                .position(|(name, _)| name.eq_ignore_ascii_case(h)),
            None => meta.prev_sheet_idx,
        }
        .filter(|&i| i < stylings.len());
        let Some(idx) = host_idx else {
            continue;
        };
        let what_if = &mut stylings[idx].1.what_if;
        if meta.name.is_empty()
            || !short(&meta.name)
            || !short(&meta.user)
            || !short(&meta.comment)
            || raw_cells.len() > MAX_SCENARIO_CELLS
            || what_if.scenarios.len() >= MAX_SCENARIOS
        {
            what_if.rejected = what_if.rejected.saturating_add(1);
            continue;
        }
        let mut cells = Vec::with_capacity(raw_cells.len());
        let mut ok = true;
        for (row, col, value) in raw_cells {
            if !short(&value) {
                ok = false;
                break;
            }
            cells.push(ScenarioCell { row, col, value });
        }
        if !ok {
            what_if.rejected = what_if.rejected.saturating_add(1);
            continue;
        }
        what_if.scenarios.push(SheetScenario {
            name: meta.name,
            locked: meta.locked,
            hidden: meta.hidden,
            user: meta.user,
            comment: meta.comment,
            cells,
        });
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct ParsedMultiOp {
    pub hdr_row: u32,
    pub hdr_col: u32,
    pub col_input: Option<String>,
    pub row_input: Option<String>,
}

fn parse_ods_sheet_prefix(prefix: &str) -> Option<String> {
    let text = prefix.trim();
    if text.is_empty() {
        return None;
    }
    let text = text.strip_prefix('$').unwrap_or(text);
    if text.is_empty() {
        return None;
    }
    if let Some(rest) = text.strip_prefix('\'') {
        let mut out = String::new();
        let mut chars = rest.chars().peekable();
        while let Some(ch) = chars.next() {
            if ch == '\'' {
                if chars.peek() == Some(&'\'') {
                    chars.next();
                    out.push('\'');
                    continue;
                }
                return chars.peek().is_none().then_some(out);
            }
            out.push(ch);
        }
        return None;
    }
    Some(text.to_string())
}

fn parse_ods_cell_arg_checked(
    raw: &str,
    expected_sheet: Option<&str>,
) -> Option<(u32, u32, String)> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.chars().any(char::is_control) {
        return None;
    }
    let inner = if let Some(rest) = trimmed.strip_prefix('[') {
        rest.strip_suffix(']')?
    } else {
        if trimmed.contains('[') || trimmed.contains(']') {
            return None;
        }
        trimmed
    };
    if inner.contains('[') || inner.contains(']') {
        return None;
    }
    let (prefix, addr) = match inner.rfind('.') {
        Some(dot) => (&inner[..dot], &inner[dot + 1..]),
        None => ("", inner),
    };
    if let Some(expected) = expected_sheet {
        if !prefix.is_empty() {
            let named = parse_ods_sheet_prefix(prefix)?;
            if !named.eq_ignore_ascii_case(expected) {
                return None;
            }
        }
    } else if !prefix.is_empty() {
        parse_ods_sheet_prefix(prefix)?;
    }
    let clean = addr.replace('$', "");
    let (r, c) = parse_a1_zero_based(&clean)?;
    Some((r, c, clean.to_ascii_uppercase()))
}

fn parse_ods_cell_arg(raw: &str) -> Option<(u32, u32, String)> {
    parse_ods_cell_arg_checked(raw, None)
}

fn split_multiple_operations_args(raw_formula: &str) -> Option<Vec<&str>> {
    let trimmed = raw_formula.trim();
    let stripped = trimmed
        .strip_prefix("of:=")
        .or_else(|| trimmed.strip_prefix("oooc:="))
        .or_else(|| trimmed.strip_prefix('='))
        .unwrap_or(trimmed)
        .trim();
    let open = stripped.find('(')?;
    let fn_name = stripped[..open].trim();
    if !fn_name.eq_ignore_ascii_case("MULTIPLE.OPERATIONS") || !stripped.ends_with(')') {
        return None;
    }
    let body = &stripped[open + 1..stripped.len() - 1];
    let sep = if body.contains(';') { ';' } else { ',' };
    let parts: Vec<&str> = body.split(sep).map(str::trim).collect();
    if parts.len() == 3 || parts.len() == 5 {
        Some(parts)
    } else {
        None
    }
}

pub(crate) fn is_multiple_operations_formula(raw_formula: &str) -> bool {
    let Some(parts) = split_multiple_operations_args(raw_formula) else {
        return false;
    };
    parts.iter().all(|p| parse_ods_cell_arg(p).is_some())
}

pub(crate) fn parse_multiple_operations(
    raw_formula: &str,
    sheet_name: &str,
    cell_row: u32,
    cell_col: u32,
) -> Option<ParsedMultiOp> {
    let parts = split_multiple_operations_args(raw_formula)?;
    let cell = |raw: &str| parse_ods_cell_arg_checked(raw, Some(sheet_name));
    match parts.as_slice() {
        [f_ref, in1, rep1] => {
            let (fr, fc, _) = cell(f_ref)?;
            let (_, _, in1_a1) = cell(in1)?;
            let (rr, rc, _) = cell(rep1)?;
            let is_col_input = rr == cell_row && rc < cell_col;
            let is_row_input = rc == cell_col && rr < cell_row;
            if is_col_input {
                Some(ParsedMultiOp {
                    hdr_row: fr,
                    hdr_col: rc,
                    col_input: Some(in1_a1),
                    row_input: None,
                })
            } else if is_row_input {
                Some(ParsedMultiOp {
                    hdr_row: rr,
                    hdr_col: fc,
                    col_input: None,
                    row_input: Some(in1_a1),
                })
            } else {
                None
            }
        }
        [f_ref, in1, rep1, in2, rep2] => {
            let (fr, fc, _) = cell(f_ref)?;
            let (_, _, in1_a1) = cell(in1)?;
            let (r1, c1, _) = cell(rep1)?;
            let (_, _, in2_a1) = cell(in2)?;
            let (r2, c2, _) = cell(rep2)?;
            let (row_input, col_input) =
                if r1 == cell_row && c1 < cell_col && c2 == cell_col && r2 < cell_row {
                    (in2_a1, in1_a1)
                } else if c1 == cell_col && r1 < cell_row && r2 == cell_row && c2 < cell_col {
                    (in1_a1, in2_a1)
                } else {
                    return None;
                };
            Some(ParsedMultiOp {
                hdr_row: fr,
                hdr_col: fc,
                col_input: Some(col_input),
                row_input: Some(row_input),
            })
        }
        _ => None,
    }
}

pub(crate) fn build_ods_data_tables(ops: &[(u32, u32, ParsedMultiOp)], what_if: &mut SheetWhatIf) {
    if ops.is_empty() {
        return;
    }
    type GroupKey = (Option<String>, Option<String>, u32, u32);
    let mut groups: BTreeMap<GroupKey, (u32, u32, u32, u32, usize)> = BTreeMap::new();
    for (row, col, op) in ops {
        if op.row_input.is_none() && op.col_input.is_none() {
            continue;
        }
        let key: GroupKey = (
            op.row_input.clone(),
            op.col_input.clone(),
            op.hdr_row,
            op.hdr_col,
        );
        groups
            .entry(key)
            .and_modify(|(r1, c1, r2, c2, cnt)| {
                *r1 = (*r1).min(*row);
                *c1 = (*c1).min(*col);
                *r2 = (*r2).max(*row);
                *c2 = (*c2).max(*col);
                *cnt += 1;
            })
            .or_insert((*row, *col, *row, *col, 1));
    }
    let mut sheet_cells = what_if
        .data_tables
        .iter()
        .map(SheetDataTable::cells)
        .sum::<u64>();
    for ((row_input, col_input, _, _), (first_row, first_col, last_row, last_col, _)) in groups {
        if what_if.data_tables.len() >= MAX_DATA_TABLES || first_row == 0 || first_col == 0 {
            what_if.rejected = what_if.rejected.saturating_add(1);
            continue;
        }
        let table = SheetDataTable {
            first_row,
            first_col,
            last_row,
            last_col,
            row_input,
            col_input,
        };
        let n = table.cells();
        if n > MAX_DATA_TABLE_CELLS || sheet_cells + n > MAX_SHEET_DATA_TABLE_CELLS {
            what_if.rejected = what_if.rejected.saturating_add(1);
            continue;
        }
        sheet_cells += n;
        what_if.data_tables.push(table);
    }
}
