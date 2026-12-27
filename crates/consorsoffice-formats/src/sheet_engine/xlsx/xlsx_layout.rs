//! Worksheet hidden row/column runs and merged cell ranges (`<cols>`, `<row hidden>`,
//! `<mergeCells>`) formatted per ECMA-376 Part 1 §18.3.1.13 and §18.3.1.55.
//!
//! Uses sorted, disjoint inclusive interval runs and an O(K log K) coordinate sweep to emit
//! `<cols>` without per-column map expansion.

use crate::sheet_styling::sheet_view::Outline;
use crate::sheet_styling::xlsx_styles::{cols_xml, px_to_xlsx_width};
use crate::{CellBox, SheetStyling};
use std::collections::BTreeMap;
use std::fmt::Write;

pub(crate) use crate::sheet_styling::sheet_layout_runs::{
    add_run, dedupe_merges, run_contains, MAX_MERGES,
};

#[derive(Clone, Copy, PartialEq, Eq, Default)]
struct ColAttrs {
    px: Option<u32>,
    hidden: bool,
    level: u8,
    collapsed: bool,
    unlocked: bool,
}

#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
enum ColEventKind {
    HiddenEnd,
    HiddenStart,
    UnlockedEnd,
    UnlockedStart,
    CollapsedEnd,
    CollapsedStart,
    WidthEnd,
    WidthStart(u32),
    OutlineEnd(usize),
    OutlineStart(usize, u8),
}

#[derive(Clone, Copy, PartialEq, Eq)]
struct ColEvent {
    pos: u64,
    kind: ColEventKind,
}

fn push_span_events(
    events: &mut Vec<ColEvent>,
    start: u32,
    end: u32,
    add: ColEventKind,
    rem: ColEventKind,
) {
    if start > end {
        return;
    }
    events.push(ColEvent {
        pos: u64::from(start),
        kind: add,
    });
    events.push(ColEvent {
        pos: u64::from(end) + 1,
        kind: rem,
    });
}

/// Emits `<cols>` including custom widths, hidden columns, outline levels, summary marks, and
/// unlocked column style slots via an O(K log K) half-open interval sweep.
pub(crate) fn layout_cols_xml(styling: &SheetStyling, unlocked_xf: usize) -> String {
    let outline = &styling.outline;
    if styling.hidden_cols.is_empty() && outline.cols.is_empty() && styling.unlocked_cols.is_empty()
    {
        return cols_xml(&styling.columns, styling.digit_px());
    }
    let digit = styling.digit_px();
    let default_width = px_to_xlsx_width(styling.default_col_px(), digit).to_string();
    let marks = Outline::summary_marks(
        &outline.cols,
        &outline.collapsed_cols,
        &outline.open_cols,
        outline.summary_left,
    );

    let event_cap = (styling.columns.len()
        + styling.hidden_cols.len()
        + outline.collapsed_cols.len()
        + outline.cols.len()
        + styling.unlocked_cols.len()
        + marks.len())
        * 2;
    let mut events = Vec::with_capacity(event_cap);

    for (&col, &px) in &styling.columns {
        push_span_events(
            &mut events,
            col,
            col,
            ColEventKind::WidthStart(px),
            ColEventKind::WidthEnd,
        );
    }
    for &(start, end) in styling.hidden_cols.iter().chain(&outline.collapsed_cols) {
        push_span_events(
            &mut events,
            start,
            end,
            ColEventKind::HiddenStart,
            ColEventKind::HiddenEnd,
        );
    }
    for (order, &(start, end, level)) in outline.cols.iter().enumerate() {
        push_span_events(
            &mut events,
            start,
            end,
            ColEventKind::OutlineStart(order, level),
            ColEventKind::OutlineEnd(order),
        );
    }
    for &(start, end) in &styling.unlocked_cols {
        push_span_events(
            &mut events,
            start,
            end,
            ColEventKind::UnlockedStart,
            ColEventKind::UnlockedEnd,
        );
    }
    for col in marks {
        push_span_events(
            &mut events,
            col,
            col,
            ColEventKind::CollapsedStart,
            ColEventKind::CollapsedEnd,
        );
    }

    if events.is_empty() {
        return String::new();
    }
    events.sort_unstable_by_key(|ev| (ev.pos, ev.kind));

    let mut hidden_depth = 0u32;
    let mut unlocked_depth = 0u32;
    let mut collapsed_depth = 0u32;
    let mut active_px: Option<u32> = None;
    let mut active_outlines: BTreeMap<usize, u8> = BTreeMap::new();
    let mut runs: Vec<(u32, u32, ColAttrs)> = Vec::new();

    let mut idx = 0usize;
    while idx < events.len() {
        let pos = events[idx].pos;
        while idx < events.len() && events[idx].pos == pos {
            match events[idx].kind {
                ColEventKind::HiddenStart => hidden_depth += 1,
                ColEventKind::HiddenEnd => hidden_depth -= 1,
                ColEventKind::UnlockedStart => unlocked_depth += 1,
                ColEventKind::UnlockedEnd => unlocked_depth -= 1,
                ColEventKind::CollapsedStart => collapsed_depth += 1,
                ColEventKind::CollapsedEnd => collapsed_depth -= 1,
                ColEventKind::WidthStart(px) => active_px = Some(px),
                ColEventKind::WidthEnd => active_px = None,
                ColEventKind::OutlineStart(order, level) => {
                    active_outlines.insert(order, level);
                }
                ColEventKind::OutlineEnd(order) => {
                    active_outlines.remove(&order);
                }
            }
            idx += 1;
        }
        if idx >= events.len() {
            break;
        }
        let next_pos = events[idx].pos;
        if next_pos <= pos {
            continue;
        }
        let attrs = ColAttrs {
            px: active_px,
            hidden: hidden_depth > 0,
            level: active_outlines.last_key_value().map_or(0, |(_, &lvl)| lvl),
            collapsed: collapsed_depth > 0,
            unlocked: unlocked_depth > 0,
        };
        if attrs != ColAttrs::default() {
            let start = pos as u32;
            let end = (next_pos - 1) as u32;
            match runs.last_mut() {
                Some((_, prev_end, prev_attrs))
                    if *prev_end + 1 == start && *prev_attrs == attrs =>
                {
                    *prev_end = end;
                }
                _ => runs.push((start, end, attrs)),
            }
        }
    }

    let mut xml = String::with_capacity(16 + runs.len() * 64);
    xml.push_str("<cols>");
    for (start, end, attrs) in runs {
        let _ = write!(
            xml,
            "<col min=\"{}\" max=\"{}\" width=\"",
            start + 1,
            end + 1
        );
        match attrs.px {
            Some(px) => {
                let _ = write!(xml, "{}", px_to_xlsx_width(px, digit));
            }
            None => xml.push_str(&default_width),
        }
        xml.push('"');
        if attrs.hidden {
            xml.push_str(" hidden=\"1\"");
        }
        if attrs.px.is_some() {
            xml.push_str(" customWidth=\"1\"");
        }
        if attrs.level > 0 {
            let _ = write!(xml, " outlineLevel=\"{}\"", attrs.level);
        }
        if attrs.collapsed {
            xml.push_str(" collapsed=\"1\"");
        }
        if attrs.unlocked && unlocked_xf > 0 {
            let _ = write!(xml, " style=\"{unlocked_xf}\"");
        }
        xml.push_str("/>");
    }
    xml.push_str("</cols>");
    xml
}

/// Formats `<mergeCells>` for non-empty merge lists.
pub(crate) fn merge_cells_xml(merges: &[CellBox]) -> String {
    if merges.is_empty() {
        return String::new();
    }
    let mut xml = String::with_capacity(32 + merges.len() * 28);
    let _ = write!(xml, "<mergeCells count=\"{}\">", merges.len());
    for merge in merges {
        let _ = write!(xml, "<mergeCell ref=\"{}\"/>", merge.to_a1());
    }
    xml.push_str("</mergeCells>");
    xml
}

/// Parses a merged rectangle `ref` spanning strictly more than one cell (excluding whole rows/cols),
/// refusing reversed corners (`B2:A1`) instead of turning them around.
pub(crate) fn parse_merge(reference: &str) -> Option<CellBox> {
    CellBox::parse_merged_range(reference)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::sheet_styling::sheet_layout_runs::{
        intersect_runs, merges_overlap, merges_valid, run_total, subtract_runs,
    };

    #[test]
    fn runs_stay_sorted_and_merge_when_touching() {
        let mut runs = Vec::new();
        for i in [3, 4, 5, 9, 10, 20] {
            add_run(&mut runs, i, i);
        }
        assert_eq!(runs, vec![(3, 5), (9, 10), (20, 20)]);
        add_run(&mut runs, 6, 8);
        assert_eq!(runs, vec![(3, 10), (20, 20)]);
        add_run(&mut runs, 1, 2);
        assert_eq!(runs, vec![(1, 10), (20, 20)]);
        assert_eq!(run_total(&runs), 11);
        assert!(run_contains(&runs, 10) && run_contains(&runs, 20));
        assert!(!run_contains(&runs, 11) && !run_contains(&runs, 0));
    }

    #[test]
    fn run_lists_intersect_and_subtract() {
        let a = [(1, 5), (8, 9), (12, 20)];
        let b = [(3, 8), (15, 15), (30, 31)];
        assert_eq!(intersect_runs(&a, &b), vec![(3, 5), (8, 8), (15, 15)]);
        assert_eq!(
            subtract_runs(&a, &b),
            vec![(1, 2), (9, 9), (12, 14), (16, 20)]
        );
        assert_eq!(subtract_runs(&a, &[]), a.to_vec());
        assert_eq!(subtract_runs(&a, &[(0, 100)]), vec![]);
        assert_eq!(intersect_runs(&a, &[]), vec![]);
        assert_eq!(
            subtract_runs(&[(0, u32::MAX)], &[(5, u32::MAX)]),
            vec![(0, 4)]
        );
    }

    #[test]
    fn hidden_columns_keep_their_widths_in_the_cols_element() {
        let mut styling = SheetStyling {
            columns: [(0, 120), (2, 80)].into(),
            hidden_cols: vec![(1, 2)],
            ..SheetStyling::default()
        };
        let xml = layout_cols_xml(&styling, 0);
        assert!(xml.contains(r#"<col min="1" max="1""#));
        assert!(
            xml.contains(r#"min="2" max="2" width="9" hidden="1"/>"#),
            "{xml}"
        );
        assert!(
            xml.contains(r#"min="3" max="3""#) && xml.contains(r#"hidden="1" customWidth="1""#)
        );
        styling.hidden_cols.clear();
        assert_eq!(
            layout_cols_xml(&styling, 0),
            cols_xml(&styling.columns, styling.digit_px())
        );
    }

    #[test]
    fn adjacent_custom_width_columns_preserve_every_width_alongside_hidden_cols() {
        let mut columns = BTreeMap::new();
        for c in 0..24u32 {
            columns.insert(c, 70 + (c % 5) * 15);
        }
        let styling = SheetStyling {
            columns,
            hidden_cols: vec![(0, 0), (10, 11)],
            outline: Outline {
                cols: vec![(0, 23, 1)],
                ..Outline::default()
            },
            ..SheetStyling::default()
        };
        let xml = layout_cols_xml(&styling, 0);
        for c in 0..24u32 {
            let expected_w = px_to_xlsx_width(70 + (c % 5) * 15, styling.digit_px());
            assert!(
                xml.contains(&format!(
                    r#"min="{idx}" max="{idx}" width="{expected_w}""#,
                    idx = c + 1
                )),
                "col {} missing expected width {expected_w} in: {xml}",
                c + 1
            );
        }
    }

    #[test]
    fn grouped_and_folded_columns_carry_level_and_summary_mark() {
        let styling = SheetStyling {
            outline: Outline {
                cols: vec![(1, 2, 1), (3, 3, 2)],
                collapsed_cols: vec![(1, 3)],
                ..Outline::default()
            },
            ..SheetStyling::default()
        };
        let xml = layout_cols_xml(&styling, 0);
        assert!(
            xml.contains(r#"<col min="2" max="3" width="9" hidden="1" outlineLevel="1"/>"#),
            "{xml}"
        );
        assert!(
            xml.contains(r#"<col min="4" max="4" width="9" hidden="1" outlineLevel="2"/>"#)
                && xml.contains(r#"<col min="5" max="5" width="9" collapsed="1"/>"#),
            "{xml}"
        );
    }

    #[test]
    fn merges_are_written_as_references() {
        let merges = [
            CellBox::parse("A1:B2").unwrap(),
            CellBox::parse("D4:D6").unwrap(),
        ];
        assert_eq!(
            merge_cells_xml(&merges),
            r#"<mergeCells count="2"><mergeCell ref="A1:B2"/><mergeCell ref="D4:D6"/></mergeCells>"#
        );
        assert_eq!(merge_cells_xml(&[]), "");
        assert!(parse_merge("C3").is_none());
        assert!(parse_merge("C3:C3").is_none());
        assert!(parse_merge("A:C").is_none() && parse_merge("2:5").is_none());
        assert_eq!(parse_merge("C3:D3").unwrap().to_a1(), "C3:D3");
        assert!(
            parse_merge("D3:C3").is_none(),
            "reversed corners are refused"
        );
        assert!(parse_merge("B2:C2").is_some());
        assert!(parse_merge("$C$3:$D$3").is_none());
    }

    #[test]
    fn merged_ranges_refuse_overlaps_and_keep_the_first_of_damaged_lists() {
        let a = CellBox::parse("A1:B2").unwrap();
        let b = CellBox::parse("B2:C3").unwrap();
        let c = CellBox::parse("D4:E5").unwrap();
        assert!(merges_valid(&[a, c], 1_048_576, 16_384));
        assert!(!merges_valid(&[a, b], 1_048_576, 16_384));
        assert!(merges_overlap(&[a, b]));
        assert!(!merges_overlap(&[a, c]));
        assert!(!merges_valid(&[CellBox::cell(1, 1)], 1_048_576, 16_384));
        let reversed = CellBox {
            row0: 3,
            col0: 3,
            row1: 2,
            col1: 2,
        };
        let (kept, dropped) = dedupe_merges(vec![a, b, reversed, c, a]);
        assert_eq!(kept, vec![a, c]);
        assert_eq!(dropped, 3);
    }
}
