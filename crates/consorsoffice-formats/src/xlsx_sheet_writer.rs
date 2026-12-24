//! Serialization of XLSX worksheet XML parts (OOXML ECMA-376 Part 1 §18.3).
//!
//! Cells, rows, styles, outlines, formula results and filters are serialized.
//! Empty tail rows up to 1,048,575 caused by full-column filters or sheet-wide unlocking
//! are clamped to the effective sheet bounds to prevent unbounded empty row allocations.

use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::fmt::Write;

use crate::rtf_xml_helpers::write_col_letters;
use crate::sheet_styling::sheet_rules::xlsx_rules::{rules_ext_inner_xml, rules_xml};
use crate::sheet_styling::sheet_table::xlsx_tables::HeaderCells;
use crate::sheet_styling::sheet_view::{level_at, Outline};
use crate::sheet_styling::xlsx_filter::autofilter_xml;
use crate::sheet_styling::xlsx_layout::{layout_cols_xml, merge_cells_xml};
use crate::sheet_styling::xlsx_phonetic::push_inline_is_xml;
use crate::sheet_styling::xlsx_sparklines::{kept_ext_xml, sparkline_ext_xml};
use crate::sheet_styling::xlsx_styles::XlsxStyleTable;
use crate::sheet_styling::xlsx_view::{sheet_format_pr_xml, sheet_pr_xml, sheet_views_xml};
use crate::sheet_styling::{merges_clear_of_tables, IdMemo, SheetStyling};
use crate::{CellPhonetic, OoxmlCodec, SpillRef, XlsxCachedValue, XmlSanitizer};

pub(crate) type SharedStringMap<'a> = HashMap<(&'a str, Option<&'a CellPhonetic>), usize>;

pub(crate) fn push_cell_xml(
    sheet_xml: &mut String,
    col_ref: &str,
    row_num: u32,
    xf: usize,
    crate::sheet_styling::xlsx_parts::CellContent {
        raw,
        kind,
        cached,
        spill,
        filled,
        text_only,
        phonetic,
    }: crate::sheet_styling::xlsx_parts::CellContent<'_>,
    sst_map: &SharedStringMap<'_>,
) {
    let _ = write!(sheet_xml, "<c r=\"{col_ref}{row_num}\"");
    if xf > 0 {
        let _ = write!(sheet_xml, " s=\"{xf}\"");
    }
    if raw.is_empty() {
        sheet_xml.push_str("/>");
    } else if text_only || filled {
        push_inline_is_xml(sheet_xml, raw, if filled { None } else { phonetic });
    } else {
        match kind {
            crate::CellValueKind::Formula => {
                let Some(formula) = raw.strip_prefix('=') else {
                    push_shared_or_inline_str(sheet_xml, raw, None, sst_map);
                    return;
                };
                let body = XmlSanitizer::escape(&crate::to_file_formula(formula));
                let (cm, f) = match spill {
                    Some(area) => (
                        " cm=\"1\"",
                        format!("<f t=\"array\" ref=\"{}\">{body}</f>", area.a1()),
                    ),
                    None => ("", format!("<f>{body}</f>")),
                };
                match cached {
                    Some(XlsxCachedValue::Number(n)) if n.is_finite() => {
                        let _ = write!(sheet_xml, "{cm}>{f}<v>{n}</v></c>");
                    }
                    Some(XlsxCachedValue::Text(text)) => {
                        let _ = write!(
                            sheet_xml,
                            " t=\"str\"{cm}>{f}<v>{}</v></c>",
                            XmlSanitizer::escape(text)
                        );
                    }
                    Some(XlsxCachedValue::Boolean(b)) => {
                        let _ = write!(sheet_xml, " t=\"b\"{cm}>{f}<v>{}</v></c>", u8::from(*b));
                    }
                    _ => {
                        let _ = write!(sheet_xml, "{cm}>{f}</c>");
                    }
                }
            }
            crate::CellValueKind::Number
                if crate::cell_numbers::numeric_cell_value(raw).is_some()
                    || raw.trim().parse::<f64>().is_ok_and(f64::is_finite) =>
            {
                let _ = write!(
                    sheet_xml,
                    " t=\"n\"><v>{}</v></c>",
                    XmlSanitizer::escape(raw)
                );
            }
            crate::CellValueKind::Boolean => {
                let v = u8::from(!raw.trim().eq_ignore_ascii_case("FALSE") && raw.trim() != "0");
                let _ = write!(sheet_xml, " t=\"b\"><v>{v}</v></c>");
            }
            crate::CellValueKind::Error => {
                let _ = write!(
                    sheet_xml,
                    " t=\"e\"><v>{}</v></c>",
                    XmlSanitizer::escape(raw)
                );
            }
            crate::CellValueKind::Text | crate::CellValueKind::Number => {
                push_shared_or_inline_str(sheet_xml, raw, phonetic, sst_map);
            }
        }
    }
}

fn push_shared_or_inline_str(
    sheet_xml: &mut String,
    raw: &str,
    phonetic: Option<&CellPhonetic>,
    sst_map: &SharedStringMap<'_>,
) {
    if let Some(&idx) = sst_map.get(&(raw, phonetic)) {
        let _ = write!(sheet_xml, " t=\"s\"><v>{idx}</v></c>");
    } else {
        push_inline_is_xml(sheet_xml, raw, phonetic);
    }
}

/// Cells grouped by row; styled blank cells are included so their style is preserved.
/// Clamps runs ending at the bottom of the sheet (1_048_575) to avoid generating over
/// a million empty <row> elements when data only spans a few rows.
pub(crate) fn group_cells_by_row<'a>(
    cells: &'a [(u32, u32, String)],
    styling: Option<&SheetStyling>,
    blank: &'a String,
) -> BTreeMap<u32, Vec<(u32, &'a String)>> {
    let mut rows_map: BTreeMap<u32, Vec<(u32, &String)>> = BTreeMap::new();
    for (row, col, raw) in cells {
        rows_map.entry(*row).or_default().push((*col, raw));
    }
    let has_blank_sources = styling.is_some_and(|st| !st.cells.is_empty() || !st.links.is_empty());
    if has_blank_sources {
        for row_cells in rows_map.values_mut() {
            row_cells.sort_by_key(|(col, _)| *col);
        }
    }
    if let Some(st) = styling {
        if has_blank_sources {
            let blank_cells: BTreeSet<(u32, u32)> = st
                .cells
                .iter()
                .filter(|(_, style)| !style.is_plain())
                .map(|(&at, _)| at)
                .chain(st.links.keys().copied())
                .filter(|&(row, col)| {
                    !rows_map.get(&row).is_some_and(|row_cells| {
                        row_cells.binary_search_by_key(&col, |(c, _)| *c).is_ok()
                    })
                })
                .collect();
            let mut changed_rows = BTreeSet::new();
            for (row, col) in blank_cells {
                rows_map.entry(row).or_default().push((col, blank));
                changed_rows.insert(row);
            }
            for row in changed_rows {
                if let Some(row_cells) = rows_map.get_mut(&row) {
                    row_cells.sort_by_key(|(col, _)| *col);
                }
            }
        }

        // Determine effective populated row boundary for unvalidated full-column runs
        let bottom = OoxmlCodec::MAX_XLSX_ROWS.saturating_sub(1);
        let max_data_row = cells.iter().map(|(r, _, _)| *r).max().unwrap_or(0);
        let max_style_row = st.cells.keys().map(|(r, _)| *r).max().unwrap_or(0);
        let max_link_row = st.links.keys().map(|(r, _)| *r).max().unwrap_or(0);
        let filter_max = st
            .filter
            .as_ref()
            .map(|f| f.range.row1)
            .filter(|&r| r < bottom)
            .unwrap_or(0);
        let table_max = st
            .tables
            .iter()
            .map(|t| t.range.row1)
            .filter(|&r| r < bottom)
            .max()
            .unwrap_or(0);
        let outline_max = st
            .outline
            .rows
            .iter()
            .map(|&(_, e, _)| e)
            .filter(|&r| r < bottom)
            .max()
            .unwrap_or(0);
        let effective_max = max_data_row
            .max(max_style_row)
            .max(max_link_row)
            .max(filter_max)
            .max(table_max)
            .max(outline_max);

        let clamp_run = |start: u32, end: u32| -> (u32, u32) {
            if end >= bottom && u64::from(end.saturating_sub(start)) >= crate::MAX_HIDDEN_ROWS {
                (start, end.min(effective_max.max(start)))
            } else {
                (start, end)
            }
        };

        let filtered = st.filter_hidden_runs();
        let hidden = st.hidden_rows.iter().chain(&st.outline.collapsed_rows);
        for &(start, end) in hidden.chain(filtered) {
            let (s, e) = clamp_run(start, end);
            for row in s..=e {
                rows_map.entry(row).or_default();
            }
        }
        for &(start, end, _) in &st.outline.rows {
            let (s, e) = clamp_run(start, end);
            for row in s..=e {
                rows_map.entry(row).or_default();
            }
        }
        for row in summary_rows(st) {
            rows_map.entry(row).or_default();
        }
        for &row in st.row_heights.keys() {
            rows_map.entry(row).or_default();
        }
        for &(start, end) in &st.unlocked_rows {
            let (s, e) = clamp_run(start, end);
            for row in s..=e {
                rows_map.entry(row).or_default();
            }
        }
    }
    if !has_blank_sources {
        for row_cells in rows_map.values_mut() {
            row_cells.sort_by_key(|(col, _)| *col);
        }
    }
    rows_map
}

/// The rows that carry `collapsed`: the summary of every group folded as a whole.
pub(crate) fn summary_rows(styling: &SheetStyling) -> Vec<u32> {
    let outline = &styling.outline;
    Outline::summary_marks(
        &outline.rows,
        &outline.collapsed_rows,
        &outline.open_rows,
        outline.summary_above,
    )
}

/// Column coverage of the spill areas active at one row. Rows are visited in order, so the
/// areas enter and leave once and each formula cell checks its column in O(log columns).
struct SpillCover<'a> {
    spills: &'a [SpillRef],
    starts: Vec<usize>,
    ends: Vec<usize>,
    next_start: usize,
    next_end: usize,
    tree: Vec<i32>,
    anchor_counts: HashMap<(u32, u32), u32>,
}

const SPILL_TREE_COLS: usize = 1 << 14;

impl<'a> SpillCover<'a> {
    fn new(spills: &'a [SpillRef]) -> Self {
        let usable: Vec<usize> = (0..spills.len())
            .filter(|&i| spills[i].rows > 0 && spills[i].cols > 0)
            .collect();
        let mut starts = usable.clone();
        starts.sort_unstable_by_key(|&i| spills[i].row);
        let mut ends = usable.clone();
        ends.sort_unstable_by_key(|&i| u64::from(spills[i].row) + u64::from(spills[i].rows));
        let mut anchor_counts = HashMap::new();
        for &i in &usable {
            let r = &spills[i];
            *anchor_counts.entry((r.row, r.col)).or_insert(0u32) += 1;
        }
        Self {
            spills,
            starts,
            ends,
            next_start: 0,
            next_end: 0,
            tree: vec![0; SPILL_TREE_COLS + 1],
            anchor_counts,
        }
    }

    fn add_point(&mut self, col: u32, delta: i32) {
        let mut i = col as usize + 1;
        while i <= SPILL_TREE_COLS {
            self.tree[i] += delta;
            i += i & i.wrapping_neg();
        }
    }

    fn add_range(&mut self, col0: u32, col1: u32, delta: i32) {
        let col0 = col0 as usize;
        let col1 = (col1 as usize).min(SPILL_TREE_COLS - 1);
        if col0 > col1 || col0 >= SPILL_TREE_COLS {
            return;
        }
        self.add_point(col0 as u32, delta);
        if col1 + 1 < SPILL_TREE_COLS {
            self.add_point((col1 + 1) as u32, -delta);
        }
    }

    fn range_of(&self, i: usize) -> (u32, u32) {
        let r = &self.spills[i];
        (r.col, r.col.saturating_add(r.cols - 1))
    }

    fn enter_row(&mut self, row: u32) {
        while self
            .starts
            .get(self.next_start)
            .is_some_and(|&i| self.spills[i].row <= row)
        {
            let i = self.starts[self.next_start];
            let (c0, c1) = self.range_of(i);
            self.add_range(c0, c1, 1);
            self.next_start += 1;
        }
        while self.ends.get(self.next_end).is_some_and(|&i| {
            u64::from(self.spills[i].row) + u64::from(self.spills[i].rows) <= u64::from(row)
        }) {
            let i = self.ends[self.next_end];
            let (c0, c1) = self.range_of(i);
            self.add_range(c0, c1, -1);
            self.next_end += 1;
        }
    }

    fn covered_after_anchor(&self, row: u32, col: u32) -> bool {
        if col as usize >= SPILL_TREE_COLS {
            return false;
        }
        let mut count = 0i32;
        let mut i = col as usize + 1;
        while i > 0 {
            count += self.tree[i];
            i &= i - 1;
        }
        let anchors = self.anchor_counts.get(&(row, col)).copied().unwrap_or(0) as i32;
        count > anchors
    }
}

pub(crate) fn build_sheet_xml(
    cells: &[(u32, u32, String)],
    cache: Option<&crate::XlsxFormulaCache>,
    styling: Option<&SheetStyling>,
    style_table: &XlsxStyleTable,
    sst_map: &SharedStringMap<'_>,
    (links_xml, drawing_xml, legacy_drawing_xml, picture_xml, table_parts, slicer_ext_xml): (
        &str,
        &str,
        &str,
        &str,
        &str,
        &str,
    ),
    headers: &HeaderCells,
) -> String {
    let blank = String::new();
    let rows_map = group_cells_by_row(cells, styling, &blank);
    let mut sheet_xml = String::with_capacity(
        cells
            .len()
            .saturating_mul(64)
            .saturating_add(rows_map.len().saturating_mul(32))
            .saturating_add(256),
    );
    sheet_xml.push_str(
        "<?xml version=\"1.0\" encoding=\"UTF-8\"?><worksheet xmlns=\"http://schemas.openxmlformats.org/spreadsheetml/2006/main\">",
    );
    if let Some(st) = styling {
        sheet_xml.push_str(&sheet_pr_xml(st));
        sheet_xml.push_str(&sheet_views_xml(st.freeze, &st.view));
        sheet_xml.push_str(&sheet_format_pr_xml(st));
        sheet_xml.push_str(&layout_cols_xml(st, style_table.unlocked_xf()));
    } else {
        sheet_xml.push_str(&sheet_format_pr_xml(&SheetStyling::default()));
    }
    let marks = styling.map(summary_rows).unwrap_or_default();
    sheet_xml.push_str("<sheetData>");
    let mut col_buf = [0u8; 4];
    let mut ids = IdMemo::new();
    let spill_areas: &[SpillRef] = styling.map_or(&[], |st| &st.spills);
    let spill_anchors: HashMap<(u32, u32), SpillRef> = styling
        .map(|st| st.spills.iter().map(|r| ((r.row, r.col), *r)).collect())
        .unwrap_or_default();
    let mut spill_cover = (!spill_areas.is_empty()).then(|| SpillCover::new(spill_areas));
    let data_tables = styling
        .map(|st| crate::sheet_styling::sheet_whatif::data_table_masters(&st.what_if))
        .unwrap_or_default();
    for (row, row_cells) in rows_map {
        if let Some(cover) = spill_cover.as_mut() {
            cover.enter_row(row);
        }
        let row_num = row.saturating_add(1);
        let hidden = styling.is_some_and(|st| st.row_hidden(row));
        let _ = write!(
            sheet_xml,
            "<row r=\"{row_num}\"{}",
            if hidden { " hidden=\"1\"" } else { "" }
        );
        if let Some(st) = styling {
            crate::sheet_styling::sheet_row_height::xlsx_row_attrs(
                &st.row_heights,
                row,
                &mut sheet_xml,
            );
            let level = level_at(&st.outline.rows, row);
            if level > 0 {
                let _ = write!(sheet_xml, " outlineLevel=\"{level}\"");
            }
            if marks.binary_search(&row).is_ok() {
                sheet_xml.push_str(" collapsed=\"1\"");
            }
            if crate::sheet_styling::xlsx_layout::run_contains(&st.unlocked_rows, row) {
                let _ = write!(
                    sheet_xml,
                    " s=\"{}\" customFormat=\"1\"",
                    style_table.unlocked_xf()
                );
            }
        }
        sheet_xml.push('>');
        for (col, raw) in row_cells {
            let col_ref = write_col_letters(&mut col_buf, col as usize);
            let xf = styling.map_or(0, |st| style_table.cell_xf(st, row, col, &mut ids));
            let cached = cache.and_then(|c| c.get(&(row, col)));
            let kind = styling.map_or_else(
                || crate::CellValueKind::infer(raw),
                |st| st.cell_kind(row, col, raw),
            );
            push_cell_xml(
                &mut sheet_xml,
                col_ref,
                row_num,
                xf,
                crate::sheet_styling::xlsx_parts::CellContent {
                    raw,
                    kind,
                    cached,
                    spill: spill_anchors.get(&(row, col)),
                    filled: kind == crate::CellValueKind::Formula
                        && spill_cover
                            .as_ref()
                            .is_some_and(|cover| cover.covered_after_anchor(row, col)),
                    text_only: headers.contains(row, col),
                    phonetic: styling.and_then(|st| st.cell_phonetic(row, col, raw)),
                },
                sst_map,
            );
            // A cell the person turned into a formula keeps its own `<f>`: a second one would drop it.
            if let Some(f) = data_tables
                .get(&(row, col))
                .filter(|_| kind != crate::CellValueKind::Formula)
            {
                crate::sheet_styling::sheet_whatif::insert_into_last_cell(&mut sheet_xml, f);
            }
        }
        sheet_xml.push_str("</row>");
    }
    sheet_xml.push_str("</sheetData>");
    let mut dv_ext = String::new();
    let mut sparkline_ext = String::new();
    let mut kept_ext = String::new();
    if let Some(st) = styling {
        sparkline_ext = sparkline_ext_xml(&st.sparklines);
        kept_ext = kept_ext_xml(&st.sparklines);
        if let Some(protect) = &st.protect {
            sheet_xml.push_str(&crate::sheet_styling::xlsx_protect::sheet_protection_xml(
                protect,
            ));
        }
        sheet_xml.push_str(&crate::sheet_styling::sheet_whatif::scenarios_xml(
            &st.what_if,
        ));
        if let Some(filter) = &st.filter {
            sheet_xml.push_str(&autofilter_xml(filter, &style_table.dxf));
        }
        sheet_xml.push_str(&merge_cells_xml(&merges_clear_of_tables(
            &st.merges, &st.tables,
        )));
        sheet_xml.push_str(&rules_xml(&st.rules, &style_table.dxf));
        sheet_xml.push_str(links_xml);
        sheet_xml.push_str(&crate::sheet_styling::xlsx_page::page_tail_xml(&st.page));
        sheet_xml.push_str(&crate::sheet_styling::xlsx_sheet_meta::ignored_errors_xml(
            &st.ignored_errors,
        ));
        dv_ext = rules_ext_inner_xml(&st.rules);
    }
    sheet_xml.push_str(drawing_xml);
    sheet_xml.push_str(legacy_drawing_xml);
    sheet_xml.push_str(picture_xml);
    sheet_xml.push_str(table_parts);
    if !dv_ext.is_empty()
        || !slicer_ext_xml.is_empty()
        || !sparkline_ext.is_empty()
        || !kept_ext.is_empty()
    {
        sheet_xml.push_str("<extLst>");
        sheet_xml.push_str(&dv_ext);
        sheet_xml.push_str(&sparkline_ext);
        sheet_xml.push_str(slicer_ext_xml);
        sheet_xml.push_str(&kept_ext);
        sheet_xml.push_str("</extLst>");
    }
    sheet_xml.push_str("</worksheet>");
    sheet_xml
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn spill_cover_matches_the_direct_area_check_row_by_row() {
        let spills = vec![
            SpillRef {
                row: 0,
                col: 1,
                rows: 2,
                cols: 3,
            },
            SpillRef {
                row: 1,
                col: 3,
                rows: 1,
                cols: 2,
            },
            SpillRef {
                row: 0,
                col: 1,
                rows: 2,
                cols: 3,
            },
            SpillRef {
                row: 3,
                col: 0,
                rows: 0,
                cols: 4,
            },
            SpillRef {
                row: 4,
                col: 2,
                rows: 2,
                cols: 2,
            },
        ];
        let mut cover = SpillCover::new(&spills);
        for row in 0..7 {
            cover.enter_row(row);
            for col in 0..7 {
                assert_eq!(
                    cover.covered_after_anchor(row, col),
                    spills.iter().any(|r| r.covers_after_anchor(row, col)),
                    "({row}, {col})"
                );
            }
        }
    }

    #[test]
    fn blank_styled_cells_are_added_once_and_rows_stay_sorted() {
        let cells = vec![
            (2, 4, "d".to_string()),
            (0, 3, "c".to_string()),
            (0, 1, "a".to_string()),
        ];
        let mut styles = BTreeMap::new();
        styles.insert(
            (0, 2),
            crate::CellStyle {
                bold: true,
                ..crate::CellStyle::default()
            },
        );
        styles.insert(
            (0, 1),
            crate::CellStyle {
                italic: true,
                ..crate::CellStyle::default()
            },
        );
        let styling = SheetStyling {
            cells: styles,
            ..SheetStyling::default()
        };
        let blank = String::new();
        let rows = group_cells_by_row(&cells, Some(&styling), &blank);
        assert_eq!(
            rows[&0]
                .iter()
                .map(|(col, text)| (*col, text.as_str()))
                .collect::<Vec<_>>(),
            vec![(1, "a"), (2, ""), (3, "c")]
        );
        assert_eq!(
            rows[&2]
                .iter()
                .map(|(col, text)| (*col, text.as_str()))
                .collect::<Vec<_>>(),
            vec![(4, "d")]
        );
    }
}
