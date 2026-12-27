//! RTF 1.9 table rows for [`RichTable`]: `\trowd`, cell right edges (`\cellxN`, twips), merge marks
//! (`\clmgf`/`\clmrg` across, `\clvmgf`/`\clvmrg` down), `\cell` and `\row`; and the reverse
//! mapping from the marks a reader saw to validated [`CellMerge`] regions.

use std::collections::HashMap;
use std::fmt::Write;

use crate::rich_table::{CellMerge, CellSpan, RichTable, SpanMap};
use crate::RtfCodec;

const TABLE_WIDTH_TWIPS: usize = 9_360;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub(super) enum HMark {
    #[default]
    None,
    First,
    Merged,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub(super) enum VMark {
    #[default]
    None,
    First,
    Merged,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub(super) struct CellMarks {
    pub h: HMark,
    pub v: VMark,
}

fn push_marks(out: &mut String, spans: &SpanMap, row: usize, col: usize) {
    let (anchor_row, anchor_col, v) = match spans.at(row, col) {
        CellSpan::Plain => return,
        CellSpan::Anchor { row_span, .. } => (row, col, (row_span > 1).then_some("\\clvmgf")),
        CellSpan::Covered {
            row_offset,
            col_offset,
        } => (
            row - row_offset as usize,
            col - col_offset as usize,
            (row_offset > 0).then_some("\\clvmrg"),
        ),
    };
    if let Some(v) = v {
        out.push_str(v);
    }
    if let CellSpan::Anchor { col_span, .. } = spans.at(anchor_row, anchor_col) {
        if col_span > 1 {
            out.push_str(if col == anchor_col {
                "\\clmgf"
            } else {
                "\\clmrg"
            });
        }
    }
}

pub(super) fn rtf_table_lines(table: &RichTable, table_idx: usize) -> Vec<String> {
    let cols = table.column_count().max(1);
    let spans = table.span_map();
    table
        .rows
        .iter()
        .enumerate()
        .map(|(r, row)| {
            let mut line = format!("{{\\trowd{{\\*\\tblidx {table_idx}}} ");
            for c in 0..row.len() {
                if let Some(spans) = &spans {
                    push_marks(&mut line, spans, r, c);
                }
                let _ = write!(line, "\\cellx{}", TABLE_WIDTH_TWIPS * (c + 1) / cols);
            }
            line.push_str(" \\pard\\intbl\\ql\\sa0\\sl240\\slmult1 ");
            for cell in row {
                line.push_str(&RtfCodec::escape_rtf_text(cell));
                line.push_str("\\cell ");
            }
            line.push_str("\\row}");
            line
        })
        .collect()
}

pub(super) fn flat_row_cells(line: &str) -> Vec<String> {
    let body = line.strip_prefix("{\\trowd").unwrap_or(line);
    let body = match body.strip_prefix("{\\*\\tblidx") {
        Some(rest) => rest.split_once('}').map_or("", |(_, tail)| tail),
        None => body,
    };
    let body = body.strip_prefix(' ').unwrap_or(body);
    let bytes = body.as_bytes();
    let (mut cells, mut cur) = (Vec::new(), String::new());
    let (mut copied, mut i) = (0usize, 0usize);
    while i < bytes.len() {
        if bytes[i] != b'\\' {
            i += 1;
            continue;
        }
        let word_end = bytes[i + 1..]
            .iter()
            .position(|b| !b.is_ascii_lowercase())
            .map_or(bytes.len(), |n| i + 1 + n);
        let word = &body[i + 1..word_end];
        let is_def = matches!(
            word,
            "cellx"
                | "clmgf"
                | "clmrg"
                | "clvmgf"
                | "clvmrg"
                | "pard"
                | "intbl"
                | "ql"
                | "sa"
                | "sl"
                | "slmult"
        );
        if word.is_empty() || !(is_def || word == "cell") {
            i = word_end.max(i + 2);
            continue;
        }
        cur.push_str(&body[copied..i]);
        let mut end = word_end;
        if is_def {
            if bytes.get(end) == Some(&b'-') && bytes.get(end + 1).is_some_and(u8::is_ascii_digit) {
                end += 1;
            }
            while bytes.get(end).is_some_and(u8::is_ascii_digit) {
                end += 1;
            }
        }
        if bytes.get(end) == Some(&b' ') {
            end += 1;
        }
        if word == "cell" {
            cells.push(std::mem::take(&mut cur));
        }
        copied = end;
        i = end;
    }
    cells
}

fn run_width(marks: &[CellMarks], col: usize) -> u32 {
    let merged = marks[col + 1..]
        .iter()
        .take_while(|m| m.h == HMark::Merged)
        .count();
    u32::try_from(merged + 1).unwrap_or(u32::MAX)
}

pub(super) fn merges_from_marks(rows: &[Vec<CellMarks>]) -> Vec<CellMerge> {
    let mut merges: Vec<CellMerge> = Vec::new();
    let mut open: HashMap<usize, (usize, u32)> = HashMap::new();
    for (r, marks) in rows.iter().enumerate() {
        let mut next_open = HashMap::new();
        for c in 0..marks.len() {
            if marks[c].h == HMark::Merged {
                continue;
            }
            let width = run_width(marks, c);
            let continued = (marks[c].v == VMark::Merged)
                .then(|| open.get(&c).copied().filter(|(_, w)| *w == width))
                .flatten();
            if let Some((idx, w)) = continued {
                merges[idx].row_span = merges[idx].row_span.saturating_add(1);
                next_open.insert(c, (idx, w));
            } else if marks[c].v == VMark::First || width > 1 {
                merges.push(CellMerge {
                    row: r as u32,
                    col: c as u32,
                    row_span: 1,
                    col_span: width,
                });
                if marks[c].v == VMark::First {
                    next_open.insert(c, (merges.len() - 1, width));
                }
            }
        }
        open = next_open;
    }
    merges
}
