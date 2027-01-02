//! PD-1204: nested table cell bounding boxes from the real v1 layout.
//!
//! `hwp2x` 0.5.8 exposes `get_table_cell_bboxes_json` only for top-level tables. Nested tables
//! inside table cells are laid out by the v1 renderer (`layout_table_rows_inner`) whose grid
//! borders are emitted as `strokeLine` ops in the page layer tree. This module recovers the nested
//! table's rendered grid (origin, column and row boundaries) from those ops inside the parent
//! cell rectangle. When a nested table has no visible borders the grid falls back to the same
//! column solver as the v1 renderer plus model row heights, with a clearly bounded paragraph
//! height estimate (see `fallback_flow_height`).

use std::collections::HashMap;

use crate::hwp_engine::rhwp_compat::model::{
    Document, InlineControl, Paragraph, Table, VerticalAlign,
};
use crate::hwp_engine::rhwp_compat::{EditorSession, HwpUnit};
use serde_json::{json, Value};

use super::session::{paragraph_at_cell_path, HwpCellPathStep};
use crate::ConsorsOfficeError;

const PX_PER_MM: f64 = 96.0 / 25.4;
const HU_PER_PX: f64 = 75.0;
const DEFAULT_CELL_PAD_LR: f64 = 3.5;
const DEFAULT_CELL_PAD_TB: f64 = 2.0;
const LINE_EPS: f64 = 0.05;
const COORD_MERGE_EPS: f64 = 0.75;

fn px_to_mm_2dp(px: f64) -> f64 {
    (px / PX_PER_MM * 100.0).round() / 100.0
}

fn mm_to_px(mm: f64) -> f64 {
    mm * PX_PER_MM
}

fn finite(op: &Value, key: &str) -> Option<f64> {
    op.get(key)
        .and_then(Value::as_f64)
        .filter(|v| v.is_finite())
}

fn resolve_cell_pad(margin: HwpUnit, default_px: f64) -> f64 {
    if margin.raw() >= 0 {
        margin.to_px().clamp(0.0, 48.0)
    } else {
        default_px
    }
}

/// Mirrors `renderer::layout::compute_table_col_widths` for the fallback path.
fn compute_col_widths(table: &Table, cols: usize, total_w: f64) -> Vec<f64> {
    let default_col_w = total_w / (cols.max(1) as f64);
    let mut hints: Vec<Option<f64>> = vec![None; cols];
    for row in &table.rows {
        if row.cells.len() == cols && row.cells.iter().all(|c| c.col_span <= 1) {
            let sum_raw: f64 = row.cells.iter().map(|c| c.width.to_px().max(10.0)).sum();
            if sum_raw > 0.0 {
                let scale = total_w / sum_raw;
                return row
                    .cells
                    .iter()
                    .map(|c| c.width.to_px().max(10.0) * scale)
                    .collect();
            }
        }
    }
    for row in &table.rows {
        for cell in &row.cells {
            if cell.col_span <= 1 {
                let c_idx = (cell.col as usize).min(cols.saturating_sub(1));
                if hints[c_idx].is_none() {
                    let w = cell.width.to_px();
                    if w >= 10.0 {
                        hints[c_idx] = Some(w);
                    }
                }
            }
        }
    }
    let raw: Vec<f64> = hints
        .into_iter()
        .map(|h| h.unwrap_or(default_col_w))
        .collect();
    let sum_raw: f64 = raw.iter().sum();
    if sum_raw > 0.0 {
        let scale = total_w / sum_raw;
        raw.into_iter().map(|w| w * scale).collect()
    } else {
        vec![default_col_w; cols]
    }
}

fn compute_line_height(
    font_size_px: f64,
    ps: &crate::hwp_engine::rhwp_compat::model::ParaShape,
) -> f64 {
    use crate::hwp_engine::rhwp_compat::model::LineSpacingKind;
    match ps.line_spacing_kind {
        LineSpacingKind::Percent => {
            font_size_px * (f64::from(ps.line_spacing_value.max(50)) / 100.0)
        }
        LineSpacingKind::Fixed => (f64::from(ps.line_spacing_value) / HU_PER_PX).max(4.0),
        LineSpacingKind::BetweenLines => {
            font_size_px + (f64::from(ps.line_spacing_value) / HU_PER_PX).max(0.0)
        }
        LineSpacingKind::AtLeast => {
            (f64::from(ps.line_spacing_value) / HU_PER_PX).max(font_size_px)
        }
    }
}

/// Deterministic fallback paragraph height estimate used only when a nested table has no visible
/// border lines to recover the exact rendered origin. Mirrors the v1 line-height formula and wraps
/// characters by an average glyph advance so the fallback stays close to the rendered flow.
fn fallback_paragraph_height(doc: &Document, para: &Paragraph, width: f64) -> f64 {
    let ps = doc.doc_info.para_shape(para.para_shape_id);
    let text = para.plain_text();
    let mut max_fs = doc.doc_info.char_shape(0).base_size.to_px().max(8.0);
    for run in &para.runs {
        if !run.text.is_empty() {
            let cs = doc.doc_info.char_shape(run.char_shape_id);
            max_fs = max_fs.max(cs.base_size.to_px());
        }
    }
    let line_h = compute_line_height(max_fs, ps).max(4.0);
    let usable = (width - ps.margin_left.to_px() - ps.margin_right.to_px()).max(8.0);
    let mut lines = 0usize;
    for segment in text.split('\n') {
        let mut cur = 0.0f64;
        let mut seg_lines = 1usize;
        for ch in segment.chars() {
            let cw = if ch.is_ascii() { max_fs * 0.56 } else { max_fs };
            if cur > 0.0 && cur + cw > usable {
                seg_lines += 1;
                cur = 0.0;
            }
            cur += cw;
        }
        lines += seg_lines;
    }
    let lines = lines.max(1);
    ps.space_before.to_px() + lines as f64 * line_h + ps.space_after.to_px()
}

#[derive(Debug, Clone, Copy)]
struct Rect {
    x: f64,
    y: f64,
    w: f64,
    h: f64,
}

#[derive(Debug, Clone, Copy)]
struct Segment {
    x1: f64,
    y1: f64,
    x2: f64,
    y2: f64,
}

fn collect_lines(
    tree: &Value,
    region: Rect,
    x_min: f64,
    x_max: f64,
) -> (Vec<Segment>, Vec<Segment>) {
    let mut horizontal = Vec::new();
    let mut vertical = Vec::new();
    let Some(layers) = tree.get("layers").and_then(Value::as_array) else {
        return (horizontal, vertical);
    };
    for layer in layers {
        let Some(ops) = layer.get("ops").and_then(Value::as_array) else {
            continue;
        };
        for op in ops {
            if op.get("op").and_then(Value::as_str) != Some("strokeLine") {
                continue;
            }
            let (Some(x1), Some(y1), Some(x2), Some(y2)) = (
                finite(op, "x1"),
                finite(op, "y1"),
                finite(op, "x2"),
                finite(op, "y2"),
            ) else {
                continue;
            };
            let seg = Segment { x1, y1, x2, y2 };
            let min_x = x1.min(x2);
            let max_x = x1.max(x2);
            let min_y = y1.min(y2);
            let max_y = y1.max(y2);
            if (y1 - y2).abs() <= LINE_EPS {
                if min_x >= x_min - 2.0
                    && max_x <= x_max + 2.0
                    && min_y >= region.y - 1.5
                    && min_y <= region.y + region.h + 1.5
                {
                    horizontal.push(seg);
                }
            } else if (x1 - x2).abs() <= LINE_EPS
                && min_x >= x_min - 2.0
                && max_x <= x_max + 2.0
                && min_y >= region.y - 1.5
                && max_y <= region.y + region.h + 1.5
            {
                vertical.push(seg);
            }
        }
    }
    (horizontal, vertical)
}

fn dedup_coords(mut values: Vec<f64>) -> Vec<f64> {
    values.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    let mut out: Vec<f64> = Vec::new();
    for value in values {
        if let Some(last) = out.last_mut() {
            if (value - *last).abs() <= COORD_MERGE_EPS {
                continue;
            }
        }
        out.push(value);
    }
    out
}

struct GridBounds {
    x_lines: Vec<f64>,
    y_lines: Vec<f64>,
}

/// Recovers the nested table grid from rendered border segments. Returns `None` when the segment
/// counts do not match the model's rows+1 / cols+1 (for example borderless or fully merged rows).
fn grid_from_rendered_lines(
    tree: &Value,
    region: Rect,
    origin_x: f64,
    table_w: f64,
    rows: usize,
    cols: usize,
) -> Option<GridBounds> {
    let (horizontal, vertical) = collect_lines(tree, region, origin_x, origin_x + table_w);
    if horizontal.is_empty() || vertical.is_empty() {
        return None;
    }
    // Keep lines that belong to the table width and build their bounding box.
    let y_values: Vec<f64> = dedup_coords(horizontal.iter().map(|s| (s.y1 + s.y2) * 0.5).collect());
    let x_values: Vec<f64> = dedup_coords(vertical.iter().map(|s| (s.x1 + s.x2) * 0.5).collect());
    if y_values.len() == rows + 1 && x_values.len() == cols + 1 {
        // A nested table may share a cell with a second nested table of the same width. When the
        // combined line spans exceed one table's height we try to isolate the first connected
        // cluster by trimming to the bounds of the vertical segments that span a full table grid.
        let mut bounds = GridBounds {
            x_lines: x_values,
            y_lines: y_values,
        };
        if let Some(trimmed) = trim_connected_grid(tree, region, origin_x, table_w, rows, cols) {
            bounds = trimmed;
        }
        return Some(bounds);
    }
    trim_connected_grid(tree, region, origin_x, table_w, rows, cols)
}

fn trim_connected_grid(
    tree: &Value,
    region: Rect,
    origin_x: f64,
    table_w: f64,
    rows: usize,
    cols: usize,
) -> Option<GridBounds> {
    let (horizontal, vertical) = collect_lines(tree, region, origin_x, origin_x + table_w);
    // Build connected components over segments that touch at endpoints/intersections.
    let mut segs: Vec<Segment> = Vec::with_capacity(horizontal.len() + vertical.len());
    segs.extend(horizontal);
    segs.extend(vertical);
    if segs.is_empty() {
        return None;
    }
    let mut parent: Vec<usize> = (0..segs.len()).collect();
    fn find(parent: &mut [usize], mut i: usize) -> usize {
        while parent[i] != i {
            parent[i] = parent[parent[i]];
            i = parent[i];
        }
        i
    }
    let touches = |a: &Segment, b: &Segment| -> bool {
        let a_h = (a.y1 - a.y2).abs() <= LINE_EPS;
        let b_h = (b.y1 - b.y2).abs() <= LINE_EPS;
        let ax0 = a.x1.min(a.x2);
        let ax1 = a.x1.max(a.x2);
        let ay0 = a.y1.min(a.y2);
        let ay1 = a.y1.max(a.y2);
        let bx0 = b.x1.min(b.x2);
        let bx1 = b.x1.max(b.x2);
        let by0 = b.y1.min(b.y2);
        let by1 = b.y1.max(b.y2);
        if a_h == b_h {
            if a_h {
                (ay0 - by0).abs() <= 1.5 && ax0 <= bx1 + 1.5 && bx0 <= ax1 + 1.5
            } else {
                (ax0 - bx0).abs() <= 1.5 && ay0 <= by1 + 1.5 && by0 <= ay1 + 1.5
            }
        } else if a_h {
            bx0 >= ax0 - 1.5 && bx0 <= ax1 + 1.5 && ay0 >= by0 - 1.5 && ay0 <= by1 + 1.5
        } else {
            ax0 >= bx0 - 1.5 && ax0 <= bx1 + 1.5 && by0 >= ay0 - 1.5 && by0 <= ay1 + 1.5
        }
    };
    for i in 0..segs.len() {
        for j in (i + 1)..segs.len() {
            if touches(&segs[i], &segs[j]) {
                let ri = find(&mut parent, i);
                let rj = find(&mut parent, j);
                if ri != rj {
                    parent[rj] = ri;
                }
            }
        }
    }
    let mut groups: HashMap<usize, Vec<usize>> = HashMap::new();
    for i in 0..segs.len() {
        let root = find(&mut parent, i);
        groups.entry(root).or_default().push(i);
    }
    let mut best: Option<(f64, GridBounds)> = None;
    for indices in groups.values() {
        let mut xs = Vec::new();
        let mut ys = Vec::new();
        let mut min_x = f64::INFINITY;
        let mut max_x = f64::NEG_INFINITY;
        let mut min_y = f64::INFINITY;
        let mut max_y = f64::NEG_INFINITY;
        for &idx in indices {
            let seg = &segs[idx];
            min_x = min_x.min(seg.x1.min(seg.x2));
            max_x = max_x.max(seg.x1.max(seg.x2));
            min_y = min_y.min(seg.y1.min(seg.y2));
            max_y = max_y.max(seg.y1.max(seg.y2));
            if (seg.y1 - seg.y2).abs() <= LINE_EPS {
                ys.push((seg.y1 + seg.y2) * 0.5);
            } else if (seg.x1 - seg.x2).abs() <= LINE_EPS {
                xs.push((seg.x1 + seg.x2) * 0.5);
            }
        }
        let x_lines = dedup_coords(xs);
        let y_lines = dedup_coords(ys);
        if x_lines.len() != cols + 1 || y_lines.len() != rows + 1 {
            continue;
        }
        let score = (min_x - origin_x).abs() + (max_x - (origin_x + table_w)).abs();
        if best.as_ref().is_none_or(|(s, _)| score < *s) {
            best = Some((score, GridBounds { x_lines, y_lines }));
        }
    }
    best.map(|(_, bounds)| bounds)
}

#[expect(
    clippy::too_many_arguments,
    reason = "the fallback flow walk threads parent cell geometry and padding"
)]
fn table_origin_y(
    doc: &Document,
    parent_cell: &crate::hwp_engine::rhwp_compat::model::TableCell,
    parent_para_idx: usize,
    parent_rect: Rect,
    pad_l: f64,
    pad_r: f64,
    pad_t: f64,
    pad_b: f64,
    nested_table: &Table,
    nested_index: usize,
    y_lines: Option<&[f64]>,
) -> f64 {
    if let Some(lines) = y_lines {
        if let Some(first) = lines.first() {
            return *first;
        }
    }
    let inner_w = (parent_rect.w - pad_l - pad_r).max(12.0);
    let mut cy = 0.0f64;
    for (p_idx, para) in parent_cell.paragraphs.iter().enumerate() {
        let has_nested = para.tables().next().is_some();
        let has_non_tbl = !para.plain_text().is_empty()
            || para.runs.iter().any(|run| {
                matches!(
                    run.control,
                    Some(
                        InlineControl::Equation(_)
                            | InlineControl::Picture(_)
                            | InlineControl::Shape(_)
                            | InlineControl::TextBox(_)
                            | InlineControl::Chart(_)
                            | InlineControl::Emf(_)
                    )
                )
            });
        if has_non_tbl || !has_nested {
            let h = if para.plain_text().is_empty() && !has_non_tbl {
                0.0
            } else {
                fallback_paragraph_height(doc, para, inner_w)
            };
            cy += h;
        }
        if p_idx == parent_para_idx {
            break;
        }
        for (ti, nt) in para.tables().enumerate() {
            if nt.rows.is_empty() {
                continue;
            }
            let top_m = nt.outer_margin.top.to_px().max(0.0);
            let bot_m = nt.outer_margin.bottom.to_px().max(0.0);
            let height = model_table_height(doc, nt, inner_w);
            cy += top_m + height + bot_m;
            let _ = (nested_index, ti);
        }
    }
    // Re-add the target table's top margin only when the target paragraph was reached normally.
    let top_m = nested_table.outer_margin.top.to_px().max(0.0);
    // Vertical alignment inside the cell needs the full cell content height.
    let mut total_content = cy;
    for (ti, nt) in parent_cell
        .paragraphs
        .get(parent_para_idx)
        .map(|p| p.tables())
        .into_iter()
        .flatten()
        .enumerate()
    {
        if nt.rows.is_empty() {
            continue;
        }
        if ti == nested_index {
            let target_h = model_table_height(doc, nt, inner_w);
            total_content += nt.outer_margin.top.to_px().max(0.0)
                + target_h
                + nt.outer_margin.bottom.to_px().max(0.0);
            break;
        }
        total_content += nt.outer_margin.top.to_px().max(0.0)
            + model_table_height(doc, nt, inner_w)
            + nt.outer_margin.bottom.to_px().max(0.0);
    }
    let inner_h = (parent_rect.h - pad_t - pad_b).max(0.0);
    let align_shift = match parent_cell.vertical_align {
        VerticalAlign::Center => ((inner_h - total_content) * 0.5).max(0.0),
        VerticalAlign::Bottom => (inner_h - total_content).max(0.0),
        _ => 0.0,
    };
    parent_rect.y + pad_t + align_shift + cy + top_m
}

fn model_row_heights(doc: &Document, table: &Table, inner_w: f64) -> Vec<f64> {
    let rows = table.rows.len();
    let cols = usize::from(table.col_count.max(1));
    let mut heights = vec![0.0f64; rows];
    for (r_idx, row) in table.rows.iter().enumerate() {
        for cell in &row.cells {
            let pad_t = resolve_cell_pad(cell.margin.top, DEFAULT_CELL_PAD_TB);
            let pad_b = resolve_cell_pad(cell.margin.bottom, DEFAULT_CELL_PAD_TB);
            let pad_l = resolve_cell_pad(cell.margin.left, DEFAULT_CELL_PAD_LR);
            let pad_r = resolve_cell_pad(cell.margin.right, DEFAULT_CELL_PAD_LR);
            let span = usize::from(cell.col_span.max(1)).min(cols);
            let cw = table.width.to_px() * (span as f64 / cols as f64);
            let cell_inner = (cw - pad_l - pad_r).max(12.0).min(inner_w);
            let mut content = 0.0;
            for para in &cell.paragraphs {
                if !para.plain_text().is_empty() || para.tables().next().is_none() {
                    content += fallback_paragraph_height(doc, para, cell_inner);
                }
                for nt in para.tables() {
                    content += nt.outer_margin.top.to_px().max(0.0)
                        + model_table_height(doc, nt, cell_inner)
                        + nt.outer_margin.bottom.to_px().max(0.0);
                }
            }
            let min_h = if cell.height.raw() > 0 {
                cell.height.to_px().max(1.0)
            } else {
                14.0
            };
            let req = (content + pad_t + pad_b).max(min_h);
            let r_span = usize::from(cell.row_span.max(1));
            if r_span <= 1 {
                if r_idx < heights.len() {
                    heights[r_idx] = heights[r_idx].max(req);
                }
            } else {
                // Store the required height on the anchor row; the per-row distribution is applied
                // after single-row passes below.
                heights[r_idx] = heights[r_idx].max(req / r_span as f64);
            }
        }
    }
    for h in &mut heights {
        if *h <= 0.0 {
            *h = 14.0;
        }
    }
    heights
}

fn model_table_height(doc: &Document, table: &Table, inner_w: f64) -> f64 {
    model_row_heights(doc, table, inner_w).iter().sum()
}

/// Computes the rendered cell bounding boxes of the table at `(context_path, table_index)`.
pub(crate) fn table_cell_bboxes_for(
    session: &EditorSession,
    section: usize,
    outer_para: usize,
    context_path: &[HwpCellPathStep],
    table_index: usize,
) -> Result<Vec<Value>, ConsorsOfficeError> {
    if context_path.is_empty() {
        let raw = session
            .get_table_cell_bboxes_json(section, outer_para, table_index)
            .map_err(super::session::map_session_command_error)?;
        let value: Value = serde_json::from_str(&raw).map_err(|err| {
            ConsorsOfficeError::CorruptedContainer(format!("표 셀 상자 JSON 오류: {err}"))
        })?;
        return Ok(value.as_array().cloned().unwrap_or_default());
    }
    let doc = session.document();
    let parent_step = context_path.last().ok_or_else(|| {
        ConsorsOfficeError::InvalidArgument("표 컨텍스트가 비어 있습니다.".into())
    })?;
    let parent_table_index = parent_step.control_index;
    let parent_bboxes = table_cell_bboxes_for(
        session,
        section,
        outer_para,
        &context_path[..context_path.len() - 1],
        parent_table_index,
    )?;
    let grand_context = &context_path[..context_path.len() - 1];
    let parent_para = paragraph_at_cell_path(doc, section, outer_para, grand_context)?;
    let parent_table = parent_para
        .tables()
        .nth(parent_table_index)
        .ok_or_else(|| {
            ConsorsOfficeError::InvalidArgument(format!(
                "표 컨텍스트의 표({parent_table_index})를 찾을 수 없습니다."
            ))
        })?;
    let parent_cols = usize::from(parent_table.col_count.max(1));
    let parent_row = parent_step.cell_index / parent_cols;
    let parent_col = parent_step.cell_index % parent_cols;
    let parent_cell = parent_table.cell(parent_row, parent_col).ok_or_else(|| {
        ConsorsOfficeError::InvalidArgument(format!(
            "표 컨텍스트의 셀({parent_row},{parent_col})을 찾을 수 없습니다."
        ))
    })?;
    let parent_bbox = parent_bboxes
        .iter()
        .find(|bbox| {
            bbox.get("row").and_then(Value::as_u64) == Some(parent_row as u64)
                && bbox.get("col").and_then(Value::as_u64) == Some(parent_col as u64)
        })
        .or_else(|| {
            parent_bboxes.iter().find(|bbox| {
                let r = bbox.get("row").and_then(Value::as_u64).unwrap_or(u64::MAX) as usize;
                let c = bbox.get("col").and_then(Value::as_u64).unwrap_or(u64::MAX) as usize;
                let rs = bbox.get("row_span").and_then(Value::as_u64).unwrap_or(1) as usize;
                let cs = bbox.get("col_span").and_then(Value::as_u64).unwrap_or(1) as usize;
                parent_row >= r && parent_row < r + rs && parent_col >= c && parent_col < c + cs
            })
        })
        .ok_or_else(|| {
            ConsorsOfficeError::InvalidArgument(format!(
                "부모 셀({parent_row},{parent_col})의 상자를 찾을 수 없습니다."
            ))
        })?;
    let parent_page = parent_bbox
        .get("page_index")
        .and_then(Value::as_u64)
        .map(|v| v as usize)
        .unwrap_or(0);
    let parent_rect = Rect {
        x: mm_to_px(
            parent_bbox
                .get("x_mm")
                .and_then(Value::as_f64)
                .unwrap_or(0.0),
        ),
        y: mm_to_px(
            parent_bbox
                .get("y_mm")
                .and_then(Value::as_f64)
                .unwrap_or(0.0),
        ),
        w: mm_to_px(
            parent_bbox
                .get("width_mm")
                .and_then(Value::as_f64)
                .unwrap_or(0.0),
        ),
        h: mm_to_px(
            parent_bbox
                .get("height_mm")
                .and_then(Value::as_f64)
                .unwrap_or(0.0),
        ),
    };
    let table_para = paragraph_at_cell_path(doc, section, outer_para, context_path)?;
    let table = table_para.tables().nth(table_index).ok_or_else(|| {
        ConsorsOfficeError::InvalidArgument(format!(
            "표({table_index})를 셀 문단에서 찾을 수 없습니다."
        ))
    })?;
    let rows = table.rows.len();
    let cols = usize::from(table.col_count.max(1));
    if rows == 0 || cols == 0 {
        return Ok(Vec::new());
    }
    let pad_l = resolve_cell_pad(parent_cell.margin.left, DEFAULT_CELL_PAD_LR);
    let pad_r = resolve_cell_pad(parent_cell.margin.right, DEFAULT_CELL_PAD_LR);
    let pad_t = resolve_cell_pad(parent_cell.margin.top, DEFAULT_CELL_PAD_TB);
    let pad_b = resolve_cell_pad(parent_cell.margin.bottom, DEFAULT_CELL_PAD_TB);
    let inner_w = (parent_rect.w - pad_l - pad_r).max(12.0);
    let table_w = table.width.to_px().min(inner_w).max(40.0);
    let origin_x = parent_rect.x + pad_l;

    let tree: Option<Value> = session
        .get_page_layer_tree_json(parent_page)
        .ok()
        .and_then(|raw| serde_json::from_str(&raw).ok());
    let rendered_grid = tree.as_ref().and_then(|tree| {
        grid_from_rendered_lines(tree, parent_rect, origin_x, table_w, rows, cols)
    });

    let x_lines: Vec<f64> = if let Some(grid) = rendered_grid.as_ref() {
        grid.x_lines.clone()
    } else {
        let widths = compute_col_widths(table, cols, table_w);
        let mut lines = Vec::with_capacity(cols + 1);
        let mut cur = origin_x;
        lines.push(cur);
        for width in widths {
            cur += width;
            lines.push(cur);
        }
        lines
    };
    let y_lines: Vec<f64> = if let Some(grid) = rendered_grid.as_ref() {
        grid.y_lines.clone()
    } else {
        let heights = model_row_heights(doc, table, inner_w);
        let mut lines = Vec::with_capacity(rows + 1);
        let mut cur = 0.0;
        lines.push(0.0);
        for height in heights {
            cur += height;
            lines.push(cur);
        }
        lines
    };
    let origin_y = if rendered_grid.is_some() {
        y_lines.first().copied().unwrap_or(parent_rect.y)
    } else {
        table_origin_y(
            doc,
            parent_cell,
            parent_step.para_index,
            parent_rect,
            pad_l,
            pad_r,
            pad_t,
            pad_b,
            table,
            table_index,
            None,
        )
    };
    let row_bounds: Vec<f64> = y_lines
        .iter()
        .enumerate()
        .map(|(idx, value)| if idx == 0 { origin_y } else { *value })
        .collect();
    let mut out = Vec::new();
    for row in &table.rows {
        for cell in &row.cells {
            let col = (cell.col as usize).min(cols.saturating_sub(1));
            let row_idx = (cell.row as usize).min(rows.saturating_sub(1));
            let cs = usize::from(cell.col_span.max(1)).min(cols - col);
            let rs = usize::from(cell.row_span.max(1)).min(rows - row_idx);
            let x0 = x_lines[col];
            let x1 = x_lines[(col + cs).min(x_lines.len() - 1)];
            let y0 = row_bounds[row_idx];
            let y1 = row_bounds[(row_idx + rs).min(row_bounds.len() - 1)];
            out.push(json!({
                "row": cell.row,
                "col": cell.col,
                "row_span": cell.row_span.max(1),
                "col_span": cell.col_span.max(1),
                "page_index": parent_page,
                "x_mm": px_to_mm_2dp(x0),
                "y_mm": px_to_mm_2dp(y0),
                "width_mm": px_to_mm_2dp((x1 - x0).max(0.0)),
                "height_mm": px_to_mm_2dp((y1 - y0).max(0.0)),
                "para_count": cell.paragraphs.len(),
            }));
        }
    }
    Ok(out)
}

/// Returns the rendered cell bboxes for a cell-addressed path (last step addresses the target
/// table/cell). Empty path returns `Ok(None)`.
pub(crate) fn table_cell_bboxes_at_path(
    session: &EditorSession,
    section: usize,
    outer_para: usize,
    cell_path: &[HwpCellPathStep],
) -> Result<Option<Vec<Value>>, ConsorsOfficeError> {
    let Some(last) = cell_path.last() else {
        return Ok(None);
    };
    let context = &cell_path[..cell_path.len() - 1];
    let bboxes = table_cell_bboxes_for(session, section, outer_para, context, last.control_index)?;
    Ok(Some(bboxes))
}

/// Normalizes a memo/equation cell path to the nearest table context for cache building.
pub(crate) fn cell_path_bboxes_for_cache(
    session: &EditorSession,
    section: usize,
    outer_para: usize,
    paragraph_path: &[HwpCellPathStep],
    table_index: usize,
) -> Vec<Value> {
    table_cell_bboxes_for(session, section, outer_para, paragraph_path, table_index)
        .unwrap_or_default()
}
