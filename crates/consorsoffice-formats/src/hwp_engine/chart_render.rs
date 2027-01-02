//! PD-1210: fits legacy chart draw ops inside their rendered outer frame.
//!
//! The upstream `hwp2x` 0.5.8 chart layout clamps the outer frame to at least 120×80 px and
//! places the plot rect with a 30 px minimum height, so small charts push value-axis tick
//! labels over each other, draw the bottom category labels below the outer frame and lift the
//! bottom legend into the bars. This module replaces each chart's inner draw ops (keeping the
//! outer white fill + gray stroke pair so frame detection and selection stay unchanged) with a
//! layout that reserves non-overlapping title, plot, axis-label and legend bands inside the
//! frame and thins value ticks and category labels until every label pair is disjoint.

use std::collections::HashMap;

use crate::hwp_engine::rhwp_compat::model::{
    ChartKind, ChartObject, ColumnDef, DocInfo, Document, InlineControl, Paragraph, Run, Section,
    VerticalTextMode,
};
use crate::hwp_engine::rhwp_compat::{EditorSession, HwpUnit};
use serde_json::{json, Value};

use super::chart::{chart_by_ref, collect_chart_refs};
use super::chart_layout::is_empty_chart;
use super::control_layout::{detect_chart_rect, HwpControlLayoutItem};
use super::render::host_hwp_font_env;

const PAD: f64 = 4.0;
const TEXT_FONT: &str = "'Noto Sans KR', sans-serif";
const COLOR_TEXT: (u8, u8, u8) = (0, 0, 0);
const COLOR_AXIS_TEXT: (u8, u8, u8) = (100, 116, 139);
const COLOR_GRID: (u8, u8, u8) = (140, 140, 140);
const COLOR_CATEGORY_TEXT: (u8, u8, u8) = (51, 65, 85);
const SERIES_PALETTE: [(u8, u8, u8); 6] = [
    (0x61, 0x83, 0xD7),
    (0xFE, 0x81, 0x3B),
    (0xB0, 0xB0, 0xB0),
    (0xFC, 0xD8, 0x01),
    (0x27, 0xA1, 0x72),
    (0xA3, 0x5C, 0xC2),
];

#[derive(Debug, Clone, Copy)]
struct Frame {
    x: f64,
    y: f64,
    w: f64,
    h: f64,
}

type BaselineBlock = Option<(Vec<Value>, Frame)>;
type BaselineMap = HashMap<(usize, i64), BaselineBlock>;

/// Replaces every matched chart op block on `tree` with its fitted content ops.
///
/// `controls` supplies the frame-to-chart address map (body, table cell, text box, note and
/// furniture charts all pass through page control layout); frames without an address are left
/// untouched so unknown ops are never deleted.
pub(crate) fn repair_chart_blocks(
    tree: &mut Value,
    doc: &Document,
    controls: &[HwpControlLayoutItem],
) {
    let refs = collect_chart_refs(doc);
    if refs.is_empty() {
        return;
    }
    let mut by_frame: HashMap<(i64, i64, i64, i64), usize> = HashMap::new();
    for item in controls {
        if item.kind != "ole" || item.object_kind != Some("chart") {
            continue;
        }
        let Some(container) = item.chart_container.as_ref() else {
            continue;
        };
        let (Some(section), Some(paragraph), Some(control)) =
            (item.sec_idx, item.para_idx, item.control_idx)
        else {
            continue;
        };
        let header_footer = container
            .first()
            .is_some_and(|step| matches!(step.kind, "header" | "footer"));
        let Some(index) = refs.iter().position(|reference| {
            reference.section == section
                && reference.control == control
                && &reference.container == container
                && (reference.paragraph == paragraph
                    || (header_footer && reference.paragraph == u32::MAX as usize))
        }) else {
            continue;
        };
        by_frame.insert(frame_key(item.x, item.y, item.w, item.h), index);
    }
    if by_frame.is_empty() {
        return;
    }
    let Some(layers) = tree.get_mut("layers").and_then(Value::as_array_mut) else {
        return;
    };
    let mut baselines: BaselineMap = HashMap::new();
    for layer in layers {
        let plane = match layer.get("plane").and_then(Value::as_str).unwrap_or("body") {
            "behindText" => 1,
            "body" => 2,
            "inFrontOfText" => 3,
            _ => continue,
        };
        let Some(ops) = layer.get_mut("ops").and_then(Value::as_array_mut) else {
            continue;
        };
        let mut hits: Vec<(usize, Frame)> = Vec::new();
        let mut index = 0usize;
        while index + 1 < ops.len() {
            if detect_chart_rect(&ops[index], &ops[index + 1], plane, index).is_some() {
                if let Some(frame) = frame_of(&ops[index]) {
                    hits.push((index, frame));
                }
            }
            index += 1;
        }
        for (start, frame) in hits.into_iter().rev() {
            let Some(&chart_index) = by_frame.get(&frame_key(frame.x, frame.y, frame.w, frame.h))
            else {
                continue;
            };
            let Some(chart) = chart_by_ref(doc, &refs[chart_index]) else {
                continue;
            };
            if is_empty_chart(chart) {
                continue;
            }
            let key = (chart_index, (frame.w * 100.0).round() as i64);
            let baseline = baselines
                .entry(key)
                .or_insert_with(|| baseline_block(doc, chart, frame.w));
            let Some((syn_ops, syn_frame)) = baseline.as_ref() else {
                continue;
            };
            let Some(len) = matched_block_len(
                &ops[start..],
                syn_ops,
                frame.x - syn_frame.x,
                frame.y - syn_frame.y,
            ) else {
                continue;
            };
            let content = render_chart_content(chart, frame);
            let mut replacement = Vec::with_capacity(2 + content.len());
            replacement.push(ops[start].clone());
            replacement.push(ops[start + 1].clone());
            replacement.extend(content);
            ops.splice(start..start + len, replacement);
        }
    }
}

fn frame_key(x: f64, y: f64, w: f64, h: f64) -> (i64, i64, i64, i64) {
    let q = |v: f64| (v * 100.0).round() as i64;
    (q(x), q(y), q(w), q(h))
}

fn frame_of(op: &Value) -> Option<Frame> {
    Some(Frame {
        x: op.get("x")?.as_f64()?,
        y: op.get("y")?.as_f64()?,
        w: op.get("width")?.as_f64()?,
        h: op.get("height")?.as_f64()?,
    })
}

/// Renders the same chart through a private single-chart page whose column width matches
/// `frame_w`, so the emitted op count and coordinates give the exact extent of the block in the
/// real page tree.
fn baseline_block(
    doc: &Document,
    chart: &ChartObject,
    frame_w: f64,
) -> Option<(Vec<Value>, Frame)> {
    let mut section = doc
        .sections
        .first()
        .cloned()
        .unwrap_or_else(|| Section::new(0));
    section.index = 0;
    section.paragraphs = vec![Paragraph {
        runs: vec![Run::control(
            0,
            InlineControl::Chart(Box::new(chart.clone())),
        )],
        ..Paragraph::default()
    }];
    section.headers.clear();
    section.footers.clear();
    section.master_pages.clear();
    section.vertical_mode = VerticalTextMode::Horizontal;
    section.column_def = ColumnDef {
        count: 1,
        gap: HwpUnit::from_mm(0.0),
        same_width: true,
        separator_line: false,
    };
    section.page_def.width = HwpUnit::from_px(frame_w.max(80.0));
    section.page_def.height = HwpUnit::from_mm(297.0);
    section.page_def.landscape = false;
    section.page_def.margins = crate::hwp_engine::rhwp_compat::Margins {
        left: HwpUnit::ZERO,
        right: HwpUnit::ZERO,
        top: HwpUnit::from_mm(10.0),
        bottom: HwpUnit::from_mm(10.0),
    };
    section.page_def.header_margin = HwpUnit::ZERO;
    section.page_def.footer_margin = HwpUnit::ZERO;
    section.page_def.gutter = HwpUnit::ZERO;
    let info = DocInfo {
        fonts: doc.doc_info.fonts.clone(),
        char_shapes: doc.doc_info.char_shapes.clone(),
        para_shapes: doc.doc_info.para_shapes.clone(),
        tab_defs: doc.doc_info.tab_defs.clone(),
        border_fills: doc.doc_info.border_fills.clone(),
        styles: doc.doc_info.styles.clone(),
        numberings: doc.doc_info.numberings.clone(),
        bullets: doc.doc_info.bullets.clone(),
        bin_data: Vec::new(),
    };
    let temp = Document {
        format: doc.format,
        version: doc.version,
        summary: doc.summary.clone(),
        doc_info: info,
        sections: vec![section],
        is_distribution: false,
        unsupported_elements: Vec::new(),
    };
    let session = EditorSession::from_document(temp, "", false, host_hwp_font_env());
    let raw = session.get_page_layer_tree_json(0).ok()?;
    let tree: Value = serde_json::from_str(&raw).ok()?;
    let ops = tree
        .get("layers")?
        .as_array()?
        .iter()
        .find(|layer| layer.get("plane").and_then(Value::as_str) == Some("body"))?
        .get("ops")?
        .as_array()?;
    let mut start = None;
    for index in 0..ops.len().saturating_sub(1) {
        if detect_chart_rect(&ops[index], &ops[index + 1], 2, index).is_some() {
            start = Some(index);
            break;
        }
    }
    let start = start?;
    let frame = frame_of(&ops[start])?;
    Some((ops[start..].to_vec(), frame))
}

/// Number of leading real ops that match the synthetic chart block signature.
///
/// Frame-relative content can differ by sub-pixel rounding between the real column origin and
/// the private synthetic page, so the match compares op kinds, paint colors, text content and
/// path command counts instead of absolute coordinates.
fn matched_block_len(real: &[Value], synthetic: &[Value], _dx: f64, _dy: f64) -> Option<usize> {
    if real.len() < synthetic.len() || synthetic.len() < 2 {
        return None;
    }
    for (index, syn) in synthetic.iter().enumerate() {
        if !signature_matches(&real[index], syn) {
            return None;
        }
    }
    Some(synthetic.len())
}

fn signature_matches(real: &Value, synthetic: &Value) -> bool {
    if real.get("op") != synthetic.get("op") {
        return false;
    }
    if real.get("color") != synthetic.get("color") {
        return false;
    }
    if let (Some(left), Some(right)) = (
        real.get("text").and_then(Value::as_str),
        synthetic.get("text").and_then(Value::as_str),
    ) {
        if left != right {
            return false;
        }
    }
    let close = |key: &str, tolerance: f64| -> bool {
        let left = real.get(key).and_then(Value::as_f64).unwrap_or(0.0);
        let right = synthetic.get(key).and_then(Value::as_f64).unwrap_or(0.0);
        (left - right).abs() <= tolerance
    };
    match synthetic.get("op").and_then(Value::as_str) {
        Some("textRun" | "rotatedTextRun") => close("font_size_px", 0.05) && close("width_px", 0.2),
        Some("strokePath" | "fillPath") => {
            let count = |op: &Value| op.get("cmds").and_then(Value::as_array).map_or(0, Vec::len);
            count(real) == count(synthetic)
        }
        Some("strokeLine") => close("width", 0.01),
        _ => true,
    }
}

fn color(rgb: (u8, u8, u8)) -> Value {
    json!({ "r": rgb.0, "g": rgb.1, "b": rgb.2 })
}

fn text_units(text: &str) -> f64 {
    text.chars()
        .map(|ch| if ch.is_ascii() { 0.62 } else { 1.0 })
        .sum()
}

fn text_width(text: &str, font_size: f64) -> f64 {
    (text_units(text) * font_size).max(4.0)
}

fn text_op(
    x: f64,
    baseline: f64,
    text: &str,
    font_size: f64,
    bold: bool,
    rgb: (u8, u8, u8),
) -> Value {
    json!({
        "op": "textRun",
        "x": x,
        "y": baseline,
        "text": text,
        "font_family": TEXT_FONT,
        "font_size_px": font_size,
        "bold": bold,
        "italic": false,
        "underline": false,
        "strikeout": false,
        "color": color(rgb),
        "width_px": text_width(text, font_size) + 2.0,
    })
}

fn fill_rect(x: f64, y: f64, width: f64, height: f64, rgb: (u8, u8, u8)) -> Value {
    json!({
        "op": "fillRect",
        "x": x,
        "y": y,
        "width": width.max(0.0),
        "height": height.max(0.0),
        "color": color(rgb),
    })
}

fn stroke_line(x1: f64, y1: f64, x2: f64, y2: f64, width: f64, rgb: (u8, u8, u8)) -> Value {
    json!({
        "op": "strokeLine",
        "x1": x1,
        "y1": y1,
        "x2": x2,
        "y2": y2,
        "width": width,
        "color": color(rgb),
        "style": "Solid",
    })
}

fn fill_path(cmds: Vec<Value>, rgb: (u8, u8, u8)) -> Value {
    json!({ "op": "fillPath", "cmds": cmds, "color": color(rgb) })
}

fn stroke_path(cmds: Vec<Value>, width: f64, rgb: (u8, u8, u8)) -> Value {
    json!({ "op": "strokePath", "cmds": cmds, "width": width, "color": color(rgb) })
}

fn series_color(chart: &ChartObject, index: usize) -> (u8, u8, u8) {
    chart
        .series
        .get(index)
        .and_then(|series| series.color)
        .map(|color| (color.r, color.g, color.b))
        .unwrap_or(SERIES_PALETTE[index % SERIES_PALETTE.len()])
}

#[derive(Debug, Clone)]
struct LegendItem {
    label: String,
    color: (u8, u8, u8),
}

#[derive(Debug, Clone)]
struct LegendRow {
    items: Vec<LegendItem>,
    width: f64,
}

#[derive(Debug, Clone)]
struct LegendPlan {
    rows: Vec<LegendRow>,
    height: f64,
    font_size: f64,
    row_height: f64,
}

fn build_legend(
    items: &[(String, (u8, u8, u8))],
    font_size: f64,
    available_width: f64,
) -> Option<LegendPlan> {
    if items.is_empty() || available_width < 16.0 {
        return None;
    }
    let swatch = 8.0;
    let swatch_gap = 3.0;
    let item_gap = 8.0;
    let available = available_width.max(8.0);
    let widest_units = items
        .iter()
        .map(|(label, _)| text_units(label.trim()))
        .fold(0.0f64, f64::max);
    let mut font = font_size;
    if widest_units > 0.0 {
        let max_label = (available - swatch - swatch_gap).max(1.0);
        font = font.min(max_label / widest_units);
    }
    font = font.clamp(4.5, font_size);
    let row_height = (font * 1.5).max(8.5);

    let mut rows: Vec<LegendRow> = Vec::new();
    let mut current: Vec<LegendItem> = Vec::new();
    let mut current_width = 0.0f64;
    for (label, rgb) in items {
        let text = label.trim().to_string();
        let label_width = if text.is_empty() {
            0.0
        } else {
            text_width(&text, font)
        };
        let width = (swatch
            + if text.is_empty() {
                0.0
            } else {
                swatch_gap + label_width
            })
        .min(available);
        let added = if current.is_empty() {
            width
        } else {
            current_width + item_gap + width
        };
        if !current.is_empty() && added > available + 0.001 {
            rows.push(LegendRow {
                items: std::mem::take(&mut current),
                width: current_width,
            });
            current_width = width;
        } else {
            current_width = added;
        }
        current.push(LegendItem {
            label: text,
            color: *rgb,
        });
    }
    if !current.is_empty() {
        rows.push(LegendRow {
            items: current,
            width: current_width,
        });
    }
    if rows.is_empty() {
        return None;
    }
    let height = rows.len() as f64 * row_height;
    Some(LegendPlan {
        rows,
        height,
        font_size: font,
        row_height,
    })
}

fn draw_legend(ops: &mut Vec<Value>, plan: &LegendPlan, frame: Frame, inner_left: f64, top: f64) {
    let item_gap = 8.0;
    for (row_index, row) in plan.rows.iter().enumerate() {
        let row_center = top + (row_index as f64 + 0.5) * plan.row_height;
        let mut x = (frame.x + (frame.w - row.width) * 0.5).max(inner_left);
        for item in &row.items {
            ops.push(fill_rect(x, row_center - 4.0, 8.0, 8.0, item.color));
            if !item.label.is_empty() {
                ops.push(text_op(
                    x + 11.0,
                    row_center + plan.font_size * 0.35,
                    &item.label,
                    plan.font_size,
                    false,
                    COLOR_TEXT,
                ));
                x += 11.0 + text_width(&item.label, plan.font_size);
            } else {
                x += 8.0;
            }
            x += item_gap;
        }
    }
}

fn chart_title(chart: &ChartObject) -> &str {
    chart.title.trim()
}

/// Pushes the title op and returns the next free y cursor.
fn push_title(
    ops: &mut Vec<Value>,
    chart: &ChartObject,
    frame: Frame,
    inner_left: f64,
    inner_right: f64,
    inner_top: f64,
) -> f64 {
    let title = chart_title(chart);
    if title.is_empty() {
        return inner_top;
    }
    let units = text_units(title).max(0.5);
    let font = (frame.h * 0.16)
        .clamp(7.0, 14.0)
        .min(((inner_right - inner_left) / units).max(0.0));
    if font < 6.0 {
        return inner_top;
    }
    let width = text_width(title, font);
    let x = frame.x + (frame.w - width) * 0.5;
    let baseline = inner_top + font * 0.85;
    ops.push(text_op(x, baseline, title, font, false, COLOR_TEXT));
    baseline + font * 0.25 + 1.5
}

fn legend_items(chart: &ChartObject) -> Vec<(String, (u8, u8, u8))> {
    if chart.series.is_empty() {
        return Vec::new();
    }
    let items: Vec<(String, (u8, u8, u8))> = chart
        .series
        .iter()
        .enumerate()
        .map(|(index, series)| (series.name.trim().to_string(), series_color(chart, index)))
        .collect();
    if items.iter().all(|(label, _)| label.is_empty()) {
        return Vec::new();
    }
    items
}

fn pie_legend_items(chart: &ChartObject) -> Vec<(String, (u8, u8, u8))> {
    let values = chart
        .series
        .first()
        .map(|series| series.values.len())
        .unwrap_or(0);
    let count = values.max(chart.categories.len());
    if count == 0 {
        return Vec::new();
    }
    (0..count)
        .map(|index| {
            let label = chart
                .categories
                .get(index)
                .map(|value| value.trim().to_string())
                .filter(|value| !value.is_empty())
                .unwrap_or_else(|| format!("{}", index + 1));
            (label, SERIES_PALETTE[index % SERIES_PALETTE.len()])
        })
        .collect()
}

fn render_chart_content(chart: &ChartObject, frame: Frame) -> Vec<Value> {
    if frame.w < 24.0 || frame.h < 24.0 {
        return Vec::new();
    }
    match chart.kind {
        ChartKind::Pie => render_pie(chart, frame),
        ChartKind::Bar => render_horizontal_bar(chart, frame),
        ChartKind::Column | ChartKind::Line => render_vertical_cartesian(chart, frame),
    }
}

fn format_general_value(value: f64) -> String {
    if !value.is_finite() {
        return "0".to_string();
    }
    let value = if value.abs() < 1e-12 { 0.0 } else { value };
    if (value - value.round()).abs() < 1e-7 && value.abs() < 1e12 {
        format!("{:.0}", value.round())
    } else if value.abs() >= 1e11 || (value.abs() > 0.0 && value.abs() < 1e-4) {
        format!("{value:.2E}")
    } else {
        let mut text = format!("{value:.4}");
        while text.ends_with('0') {
            text.pop();
        }
        if text.ends_with('.') {
            text.pop();
        }
        text
    }
}

fn next_nice(step: f64) -> f64 {
    let exponent = step.log10().floor();
    let magnitude = 10f64.powf(exponent);
    let normalized = step / magnitude;
    let next = if normalized < 1.5 {
        2.0
    } else if normalized < 2.25 {
        2.5
    } else if normalized < 3.75 {
        5.0
    } else {
        10.0
    };
    next * magnitude
}

fn nice_step_ceil(raw: f64) -> f64 {
    let raw = raw.abs().max(1e-12);
    let exponent = raw.log10().floor();
    let magnitude = 10f64.powf(exponent);
    let normalized = raw / magnitude;
    let nice = if normalized <= 1.0 {
        1.0
    } else if normalized <= 2.0 {
        2.0
    } else if normalized <= 2.5 {
        2.5
    } else if normalized <= 5.0 {
        5.0
    } else {
        10.0
    };
    nice * magnitude
}

fn nice_ticks(min_value: f64, max_value: f64, max_intervals: usize) -> (f64, f64, Vec<f64>) {
    let span = (max_value - min_value).max(1e-9);
    let target = max_intervals.max(1);
    let mut step = nice_step_ceil(span / target as f64);
    loop {
        let nice_min = (min_value / step).floor() * step;
        let nice_max = (max_value / step).ceil() * step;
        let intervals = ((nice_max - nice_min) / step).round() as usize;
        if intervals <= target || step > span * 8.0 {
            let ticks = (0..=intervals)
                .map(|index| {
                    let raw = nice_min + step * index as f64;
                    if raw.abs() < step * 1e-9 {
                        0.0
                    } else {
                        raw
                    }
                })
                .collect();
            return (nice_min, nice_max, ticks);
        }
        step = next_nice(step);
    }
}

fn value_domain(chart: &ChartObject) -> (f64, f64) {
    let mut min_value = 0.0f64;
    let mut max_value = 0.0f64;
    for series in &chart.series {
        for value in &series.values {
            if value.is_finite() {
                min_value = min_value.min(*value);
                max_value = max_value.max(*value);
            }
        }
    }
    if (max_value - min_value).abs() < 1e-9 {
        if max_value == 0.0 {
            max_value = 1.0;
        } else if max_value > 0.0 {
            min_value = 0.0;
        } else {
            max_value = 0.0;
        }
    }
    (min_value, max_value)
}

fn category_labels(categories: &[String]) -> Vec<String> {
    categories
        .iter()
        .map(|label| label.trim().to_string())
        .collect()
}

fn select_column_labels(
    labels: &[String],
    plot_left: f64,
    plot_width: f64,
    font_size: f64,
) -> Vec<(f64, f64, String)> {
    let count = labels.len();
    if count == 0 || plot_width < 8.0 {
        return Vec::new();
    }
    let group_width = plot_width / count as f64;
    let mut skip = 1usize;
    loop {
        let mut boxes = Vec::new();
        let mut previous_right = f64::NEG_INFINITY;
        let mut fits = true;
        for (index, label) in labels.iter().enumerate() {
            if index % skip != 0 || label.is_empty() {
                continue;
            }
            let width = text_width(label, font_size);
            if width > plot_width + 0.001 {
                fits = false;
                break;
            }
            let center = plot_left + (index as f64 + 0.5) * group_width;
            let x = (center - width * 0.5)
                .max(plot_left)
                .min(plot_left + plot_width - width);
            if x < previous_right + 2.0 {
                fits = false;
                break;
            }
            boxes.push((x, width, label.clone()));
            previous_right = x + width;
        }
        if fits {
            return boxes;
        }
        if skip >= count {
            return Vec::new();
        }
        skip += 1;
    }
}

fn select_row_indices(
    labels: &[String],
    plot_top: f64,
    plot_height: f64,
    font_size: f64,
    left_band: f64,
) -> Vec<usize> {
    let count = labels.len();
    if count == 0 || plot_height < 6.0 || left_band <= 0.0 {
        return Vec::new();
    }
    let row_height = plot_height / count as f64;
    let mut skip = 1usize;
    loop {
        let mut rows = Vec::new();
        let mut previous_bottom = f64::NEG_INFINITY;
        let mut fits = true;
        for (index, label) in labels.iter().enumerate() {
            if index % skip != 0 || label.is_empty() {
                continue;
            }
            let center = plot_top + (index as f64 + 0.5) * row_height;
            let top = center - font_size * 0.5;
            let bottom = center + font_size * 0.6;
            if top < plot_top - 0.001
                || bottom > plot_top + plot_height + 0.001
                || top < previous_bottom + 1.0
            {
                fits = false;
                break;
            }
            rows.push(index);
            previous_bottom = bottom;
        }
        if fits {
            return rows;
        }
        if skip >= count {
            return Vec::new();
        }
        skip += 1;
    }
}

fn render_vertical_cartesian(chart: &ChartObject, frame: Frame) -> Vec<Value> {
    let mut ops = Vec::new();
    let inner_left = frame.x + PAD;
    let inner_right = frame.x + frame.w - PAD;
    let inner_top = frame.y + PAD;
    let inner_bottom = frame.y + frame.h - PAD;
    let font = (frame.h * 0.105).clamp(6.0, 8.5);
    let cursor = push_title(&mut ops, chart, frame, inner_left, inner_right, inner_top);
    let inner_width = inner_right - inner_left;

    let legend_items = legend_items(chart);
    let legend = build_legend(&legend_items, font, inner_width);
    let mut content_bottom = inner_bottom;
    if let Some(plan) = &legend {
        let top = inner_bottom - plan.height;
        draw_legend(&mut ops, plan, frame, inner_left, top);
        content_bottom = top - 2.0;
    }

    let labels = category_labels(&chart.categories);
    let category_count = labels.len().max(
        chart
            .series
            .iter()
            .map(|series| series.values.len())
            .max()
            .unwrap_or(0),
    );
    let has_category_text = labels.iter().any(|label| !label.is_empty());
    let category_band = if has_category_text {
        font * 1.8
    } else {
        font * 0.7
    };
    let plot_bottom = content_bottom - category_band;
    let axis_top = cursor + font * 0.55;
    let axis_bottom = plot_bottom;
    let axis_height = axis_bottom - axis_top;
    if axis_height < 6.0 || inner_width < 20.0 {
        return ops;
    }

    let (min_value, max_value) = value_domain(chart);
    let show_value_labels = axis_height >= font * 1.15;
    let max_intervals = if show_value_labels {
        ((axis_height / (font * 1.25)).floor() as usize).max(1)
    } else {
        1
    };
    let (nice_min, nice_max, ticks) = nice_ticks(min_value, max_value, max_intervals);
    let tick_labels: Vec<String> = ticks
        .iter()
        .map(|value| format_general_value(*value))
        .collect();
    let max_tick_width = if show_value_labels {
        tick_labels
            .iter()
            .map(|label| text_width(label, font))
            .fold(0.0f64, f64::max)
    } else {
        0.0
    };
    let left_band = if show_value_labels {
        max_tick_width + 7.0
    } else {
        2.0
    };
    let plot_left = inner_left + left_band;
    let plot_right = inner_right;
    let plot_width = plot_right - plot_left;
    if plot_width < 12.0 {
        return ops;
    }
    let plot_height = axis_height;
    let value_to_y = |value: f64| -> f64 {
        let fraction = (value - nice_min) / (nice_max - nice_min).max(1e-9);
        axis_bottom - fraction.clamp(-0.02, 1.02) * plot_height
    };

    // Gridlines, tick marks and value labels.
    for (tick, label) in ticks.iter().zip(tick_labels.iter()) {
        let y = value_to_y(*tick);
        ops.push(stroke_line(plot_left, y, plot_right, y, 0.6, COLOR_GRID));
        ops.push(stroke_line(
            plot_left,
            y,
            plot_left - 3.0,
            y,
            0.7,
            COLOR_AXIS_TEXT,
        ));
        if show_value_labels {
            let width = text_width(label, font);
            ops.push(text_op(
                plot_left - 4.0 - width,
                y + font * 0.3,
                label,
                font,
                false,
                COLOR_AXIS_TEXT,
            ));
        }
    }
    ops.push(stroke_line(
        plot_left,
        axis_top,
        plot_left,
        axis_bottom,
        0.8,
        COLOR_AXIS_TEXT,
    ));
    let zero_y = value_to_y(0.0);
    if zero_y >= axis_top - 0.01 && zero_y <= axis_bottom + 0.01 {
        ops.push(stroke_line(
            plot_left,
            zero_y,
            plot_right,
            zero_y,
            0.9,
            COLOR_CATEGORY_TEXT,
        ));
    }

    let count = category_count.max(1);
    let group_width = plot_width / count as f64;
    let series_count = chart.series.len().max(1);
    let cluster_width = group_width * 0.68;
    let bar_width = (cluster_width / series_count as f64 * 0.88).max(0.8);
    match chart.kind {
        ChartKind::Line => {
            for (series_index, series) in chart.series.iter().enumerate() {
                let rgb = series_color(chart, series_index);
                let mut previous: Option<(f64, f64)> = None;
                for (index, value) in series.values.iter().enumerate() {
                    if index >= count || !value.is_finite() {
                        previous = None;
                        continue;
                    }
                    let x = plot_left + (index as f64 + 0.5) * group_width;
                    let y = value_to_y(*value);
                    if let Some((px, py)) = previous {
                        ops.push(stroke_line(px, py, x, y, 1.6, rgb));
                    }
                    previous = Some((x, y));
                }
            }
        }
        _ => {
            for (series_index, series) in chart.series.iter().enumerate() {
                let rgb = series_color(chart, series_index);
                for (index, value) in series.values.iter().enumerate() {
                    if index >= count || !value.is_finite() {
                        continue;
                    }
                    let y_value = value_to_y(*value);
                    let top = y_value.min(zero_y);
                    let bottom = y_value.max(zero_y);
                    if bottom - top < 0.3 {
                        continue;
                    }
                    let cluster_left = plot_left
                        + index as f64 * group_width
                        + (group_width - cluster_width) * 0.5;
                    let x =
                        cluster_left + series_index as f64 * (cluster_width / series_count as f64);
                    ops.push(fill_rect(x, top, bar_width, bottom - top, rgb));
                }
            }
        }
    }

    if has_category_text {
        let boxes = select_column_labels(&labels, plot_left, plot_width, font);
        let baseline = axis_bottom + font * 1.5;
        for (x, _, label) in boxes {
            ops.push(text_op(
                x,
                baseline,
                &label,
                font,
                false,
                COLOR_CATEGORY_TEXT,
            ));
        }
    }
    ops
}

fn render_horizontal_bar(chart: &ChartObject, frame: Frame) -> Vec<Value> {
    let mut ops = Vec::new();
    let inner_left = frame.x + PAD;
    let inner_right = frame.x + frame.w - PAD;
    let inner_top = frame.y + PAD;
    let inner_bottom = frame.y + frame.h - PAD;
    let font = (frame.h * 0.105).clamp(6.0, 8.5);
    let cursor = push_title(&mut ops, chart, frame, inner_left, inner_right, inner_top);
    let inner_width = inner_right - inner_left;

    let legend_items = legend_items(chart);
    let legend = build_legend(&legend_items, font, inner_width);
    let mut content_bottom = inner_bottom;
    if let Some(plan) = &legend {
        let top = inner_bottom - plan.height;
        draw_legend(&mut ops, plan, frame, inner_left, top);
        content_bottom = top - 2.0;
    }

    let labels = category_labels(&chart.categories);
    let category_count = labels.len().max(
        chart
            .series
            .iter()
            .map(|series| series.values.len())
            .max()
            .unwrap_or(0),
    );
    let count = category_count.max(1);
    let has_category_text = labels.iter().any(|label| !label.is_empty());
    let widest_category = if has_category_text {
        labels
            .iter()
            .map(|label| text_width(label, font))
            .fold(0.0f64, f64::max)
    } else {
        0.0
    };
    let mut cat_font = font;
    let mut left_band = 2.0;
    if has_category_text {
        let limit = (inner_width * 0.42).max(8.0);
        if widest_category > limit {
            cat_font = (font * limit / widest_category).clamp(4.5, font);
        }
        let widest = labels
            .iter()
            .map(|label| text_width(label, cat_font))
            .fold(0.0f64, f64::max);
        left_band = widest + 6.0;
    }
    let bottom_band = font * 1.45;
    let plot_top = cursor;
    let plot_bottom = content_bottom - bottom_band;
    let plot_height = plot_bottom - plot_top;
    if plot_height < 6.0 || inner_width < 24.0 || left_band > inner_width * 0.5 {
        return ops;
    }

    let (min_value, max_value) = value_domain(chart);
    let provisional_width = (inner_width - left_band).max(8.0);
    let max_intervals = ((provisional_width / (font * 2.8)).floor() as usize).max(1);
    let (nice_min, nice_max, mut ticks) = nice_ticks(min_value, max_value, max_intervals);
    let mut tick_labels: Vec<String> = ticks
        .iter()
        .map(|value| format_general_value(*value))
        .collect();
    let mut max_tick_width = tick_labels
        .iter()
        .map(|label| text_width(label, font))
        .fold(0.0f64, f64::max);
    loop {
        let intervals = (ticks.len().saturating_sub(1)).max(1);
        let candidate_width = provisional_width - max_tick_width * 0.5 - 2.0;
        if candidate_width <= 8.0 {
            break;
        }
        let spacing = candidate_width / intervals as f64;
        if spacing >= max_tick_width + 4.0 || ticks.len() <= 2 {
            break;
        }
        let step = next_nice(((nice_max - nice_min) / intervals as f64).max(1e-9));
        let mut next_min = (min_value / step).floor() * step;
        if next_min.abs() < step * 1e-9 {
            next_min = 0.0;
        }
        let next_max = (max_value / step).ceil() * step;
        let next_intervals = ((next_max - next_min) / step).round() as usize;
        if next_intervals <= 1 && ticks.len() <= 2 {
            break;
        }
        ticks = (0..=next_intervals)
            .map(|index| {
                let raw = next_min + step * index as f64;
                if raw.abs() < step * 1e-9 {
                    0.0
                } else {
                    raw
                }
            })
            .collect();
        tick_labels = ticks
            .iter()
            .map(|value| format_general_value(*value))
            .collect();
        max_tick_width = tick_labels
            .iter()
            .map(|label| text_width(label, font))
            .fold(0.0f64, f64::max);
        let _ = next_min;
    }
    let plot_left = inner_left + left_band;
    let plot_right = (inner_right - max_tick_width * 0.5 - 1.0).max(plot_left + 8.0);
    let plot_width = plot_right - plot_left;
    if plot_width < 8.0 {
        return ops;
    }
    let value_to_x = |value: f64| -> f64 {
        let fraction = (value - nice_min) / (nice_max - nice_min).max(1e-9);
        plot_left + fraction.clamp(-0.02, 1.02) * plot_width
    };

    for (tick, label) in ticks.iter().zip(tick_labels.iter()) {
        let x = value_to_x(*tick);
        ops.push(stroke_line(x, plot_top, x, plot_bottom, 0.6, COLOR_GRID));
        ops.push(stroke_line(
            x,
            plot_bottom,
            x,
            plot_bottom + 3.0,
            0.7,
            COLOR_AXIS_TEXT,
        ));
        let width = text_width(label, font);
        let label_x = (x - width * 0.5).max(inner_left).min(inner_right - width);
        ops.push(text_op(
            label_x,
            plot_bottom + font * 0.95,
            label,
            font,
            false,
            COLOR_AXIS_TEXT,
        ));
    }
    ops.push(stroke_line(
        plot_left,
        plot_bottom,
        plot_right,
        plot_bottom,
        0.8,
        COLOR_AXIS_TEXT,
    ));
    let zero_x = value_to_x(0.0);
    if zero_x >= plot_left - 0.01 && zero_x <= plot_right + 0.01 {
        ops.push(stroke_line(
            zero_x,
            plot_top,
            zero_x,
            plot_bottom,
            0.9,
            COLOR_CATEGORY_TEXT,
        ));
    }

    let row_height = plot_height / count as f64;
    let series_count = chart.series.len().max(1);
    let cluster_height = row_height * 0.68;
    let bar_height = (cluster_height / series_count as f64 * 0.88).max(0.8);
    for (series_index, series) in chart.series.iter().enumerate() {
        let rgb = series_color(chart, series_index);
        for (index, value) in series.values.iter().enumerate() {
            if index >= count || !value.is_finite() {
                continue;
            }
            let x_value = value_to_x(*value);
            let left = x_value.min(zero_x);
            let right = x_value.max(zero_x);
            if right - left < 0.3 {
                continue;
            }
            let cluster_top =
                plot_top + index as f64 * row_height + (row_height - cluster_height) * 0.5;
            let y = cluster_top + series_index as f64 * (cluster_height / series_count as f64);
            ops.push(fill_rect(left, y, right - left, bar_height, rgb));
        }
    }

    if has_category_text {
        let rows = select_row_indices(&labels, plot_top, plot_height, cat_font, left_band);
        for index in rows {
            let label = &labels[index];
            let width = text_width(label, cat_font);
            let center = plot_top + (index as f64 + 0.5) * row_height;
            ops.push(text_op(
                plot_left - 4.0 - width,
                center + cat_font * 0.35,
                label,
                cat_font,
                false,
                COLOR_CATEGORY_TEXT,
            ));
        }
    }
    ops
}

fn render_pie(chart: &ChartObject, frame: Frame) -> Vec<Value> {
    let mut ops = Vec::new();
    let inner_left = frame.x + PAD;
    let inner_right = frame.x + frame.w - PAD;
    let inner_top = frame.y + PAD;
    let inner_bottom = frame.y + frame.h - PAD;
    let font = (frame.h * 0.105).clamp(6.0, 8.5);
    let cursor = push_title(&mut ops, chart, frame, inner_left, inner_right, inner_top);
    let inner_width = inner_right - inner_left;

    let legend_items = pie_legend_items(chart);
    let legend = build_legend(&legend_items, font, inner_width);
    let mut content_bottom = inner_bottom;
    if let Some(plan) = &legend {
        let top = inner_bottom - plan.height;
        draw_legend(&mut ops, plan, frame, inner_left, top);
        content_bottom = top - 2.0;
    }
    let plot_height = content_bottom - cursor;
    if plot_height < 6.0 || inner_width < 8.0 {
        return ops;
    }
    let diameter = inner_width.min(plot_height);
    let radius = (diameter * 0.5 - 0.5).max(1.0);
    let cx = inner_left + inner_width * 0.5;
    let cy = cursor + plot_height * 0.5;
    let values: Vec<f64> = chart
        .series
        .first()
        .map(|series| {
            series
                .values
                .iter()
                .map(|value| if value.is_finite() { value.abs() } else { 0.0 })
                .collect()
        })
        .unwrap_or_default();
    let total: f64 = values.iter().sum();
    if total <= 1e-12 {
        return ops;
    }
    let mut angle = -std::f64::consts::FRAC_PI_2;
    let non_zero = values.iter().filter(|value| **value > 0.0).count();
    for (index, value) in values.iter().enumerate() {
        if *value <= 0.0 {
            continue;
        }
        let sweep = (*value / total) * std::f64::consts::TAU;
        let steps = ((sweep / 0.25).ceil() as usize).max(4);
        let mut cmds = Vec::with_capacity(steps + 3);
        cmds.push(json!({ "c": "moveTo", "x": cx, "y": cy }));
        for step in 0..=steps {
            let theta = angle + sweep * (step as f64 / steps as f64);
            cmds.push(json!({
                "c": "lineTo",
                "x": cx + radius * theta.cos(),
                "y": cy + radius * theta.sin(),
            }));
        }
        cmds.push(json!({ "c": "close" }));
        let rgb = SERIES_PALETTE[index % SERIES_PALETTE.len()];
        ops.push(fill_path(cmds.clone(), rgb));
        if non_zero > 1 {
            ops.push(stroke_path(cmds, 0.7, (255, 255, 255)));
        }
        angle += sweep;
    }
    ops
}
