//! PD-1193: page control layout extraction for HWP object selection.
//!
//! Rebuilds the clickable object rectangles the v1 page renderer draws so the studio
//! `getPageControlLayout` path selects objects through the same coordinates the canvas shows.
//!
//! Boundaries confirmed against `hwp2x` 0.5.8 sources:
//! - The public `EditorSession` layer tree exposes v1 paragraph/table layout items (`debugOps`)
//!   and text caret geometry, not per-control rectangles. Body equations use caret geometry
//!   plus the public equation preview layout size; body pictures, shapes, text boxes, charts
//!   and EMFs mirror the v1 `renderer/layout.rs` placement formulas; tables use the exact
//!   `debugOps` boxes.
//! - `InlineControl` carries no OLE, group, form, video or text-art variant. The HWP 5 parser
//!   projects `DrawingGeometry::Ole` through `project_rich_shape_to_legacy` into a plain
//!   rectangle `ShapeObject` and keeps the OLE record only in the lossless
//!   `DocumentLossless.paragraph_exts` side table, which `EditorSession` does not expose.
//! - Controls inside table cells, footnotes/endnotes, headers/footers and master pages do not
//!   get individual bodies in the v1 layer tree, and `EditCommand` cannot address equations in
//!   cells or notes (`UpdateEquation`/`DeleteEquation` look up `doc.sections[sec].paragraphs[para]`
//!   only). They are omitted and reported as fail-closed boundaries instead of guessing a ref.
//! - PD-1194 refinements: equations above 36pt scale the 48px-clamped preview box by the v1
//!   font-size ratio; auto-height text boxes (<20px) use the rendered border rectangle when the
//!   page tree has one unambiguous match and otherwise mirror v1's pad/line-height formula;
//!   split-paragraph equations emit once on the page fragment that drew their glyphs or caret.

use std::collections::{HashMap, HashSet};

use crate::hwp_engine::rhwp_compat::model::{
    Alignment, ApplyPageTarget, ChartObject, Document, InlineControl, LineSpacingKind, Paragraph,
    ShapeKind, TextBoxObject, TextWrapMode,
};
use crate::hwp_engine::rhwp_compat::EditorSession;
use serde::Serialize;
use serde_json::Value;

use crate::hwp_engine::note_equation::note_equation_boxes;
use crate::hwp_engine::session::render_equation_preview_svg;
use crate::ConsorsOfficeError;

use super::chart::{chart_by_ref, collect_chart_refs, HwpChartContainerRef, HwpChartRef};

/// One selectable object rectangle on a page in page CSS pixels.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HwpControlLayoutItem {
    #[serde(rename = "type")]
    pub kind: &'static str,
    /// Exact model object type for note-scoped objects (`textbox` is exposed as `shape` in `type`).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub object_kind: Option<&'static str>,
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sec_idx: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub para_idx: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub control_idx: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub x1: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub y1: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub x2: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub y2: Option<f64>,
    pub plane: i32,
    pub z_order: i32,
    pub stable_index: Vec<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub wrap: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub missing: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cell_idx: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cell_para_idx: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub outer_table_control_idx: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cell_path: Option<Vec<HwpCellPathEntry>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub note_ref: Option<HwpNoteControlRef>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub header_footer: Option<HwpHeaderFooterRef>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub chart_container: Option<Vec<HwpChartContainerRef>>,
}

/// One enclosing table-cell or text-box step of a nested chart selection address.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HwpCellPathEntry {
    pub control_idx: usize,
    pub cell_idx: usize,
    pub cell_para_idx: usize,
}

/// Selection address of an object inside a footnote or endnote.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HwpNoteControlRef {
    pub kind: &'static str,
    pub section_idx: usize,
    pub para_idx: usize,
    pub control_idx: usize,
    pub note_para_idx: usize,
    pub inner_control_idx: usize,
    /// Exact note object type for the selection (for example `shape` or `textbox`).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub object_type: Option<&'static str>,
}

/// Selection address of an object inside a header or footer sub-list.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HwpHeaderFooterRef {
    pub kind: &'static str,
    pub outer_para_idx: usize,
    pub outer_control_idx: usize,
}

#[derive(Debug, Clone, Copy)]
pub(crate) struct Anchor {
    pub(crate) x: f64,
    pub(crate) y: f64,
    pub(crate) w: f64,
    pub(crate) h: f64,
}

#[derive(Debug, Clone, Copy)]
struct TableAnchor {
    sec: usize,
    para: usize,
    table_index: Option<usize>,
    anchor: Anchor,
}

fn finite(value: Option<&Value>) -> Option<f64> {
    value.and_then(Value::as_f64).filter(|v| v.is_finite())
}

fn parse_debug_label(label: &str) -> Option<(usize, usize, Option<usize>)> {
    let rest = label.strip_prefix('s')?;
    let (sec_raw, rest) = rest.split_once(":pi=")?;
    let sec = sec_raw.parse::<usize>().ok()?;
    let mut tokens = rest.split(' ');
    let para = tokens.next()?.parse::<usize>().ok()?;
    let mut control = None;
    if let Some(next) = tokens.next() {
        if let Some(raw) = next.strip_prefix("ci=") {
            control = Some(raw.parse::<usize>().ok()?);
        }
    }
    Some((sec, para, control))
}

/// Parses v1 layer tree `debugOps` into paragraph anchors and table boxes.
fn parse_debug_ops(tree: &Value) -> (HashMap<(usize, usize), Anchor>, Vec<TableAnchor>) {
    let mut paragraphs: HashMap<(usize, usize), Anchor> = HashMap::new();
    let mut tables: Vec<TableAnchor> = Vec::new();
    let Some(ops) = tree.get("debugOps").and_then(Value::as_array) else {
        return (paragraphs, tables);
    };
    for op in ops {
        if op.get("op").and_then(Value::as_str) != Some("debugBox") {
            continue;
        }
        let Some((sec, para, control)) = op
            .get("label")
            .and_then(Value::as_str)
            .and_then(parse_debug_label)
        else {
            continue;
        };
        let Some(x) = finite(op.get("x")) else {
            continue;
        };
        let Some(y) = finite(op.get("y")) else {
            continue;
        };
        let Some(w) = finite(op.get("width")) else {
            continue;
        };
        let Some(h) = finite(op.get("height")) else {
            continue;
        };
        let anchor = Anchor {
            x,
            y,
            w: w.max(0.0),
            h: h.max(0.0),
        };
        let is_table = op.get("is_table").and_then(Value::as_bool).unwrap_or(false);
        if is_table && control.is_some() {
            tables.push(TableAnchor {
                sec,
                para,
                table_index: control,
                anchor,
            });
        } else if !is_table && control.is_none() {
            // The first item for a paragraph is its flow box; trailing endnote items reuse the
            // last paragraph label, so keep the first anchor only.
            paragraphs.entry((sec, para)).or_insert(anchor);
        }
    }
    (paragraphs, tables)
}

fn wrap_name(mode: TextWrapMode) -> &'static str {
    match mode {
        TextWrapMode::Square => "square",
        TextWrapMode::Tight => "tight",
        TextWrapMode::Through => "through",
        TextWrapMode::TopAndBottom => "topAndBottom",
        TextWrapMode::BehindText => "behindText",
        TextWrapMode::InFrontOfText => "inFrontOfText",
    }
}

fn plane_for_wrap(mode: TextWrapMode) -> i32 {
    match mode {
        TextWrapMode::BehindText => 1,
        TextWrapMode::InFrontOfText => 3,
        _ => 2,
    }
}

fn is_floating_wrap(mode: TextWrapMode) -> bool {
    !matches!(mode, TextWrapMode::TopAndBottom)
}

#[derive(Debug, Clone, Copy)]
pub(crate) struct ChartRect {
    pub(crate) x: f64,
    pub(crate) y: f64,
    pub(crate) w: f64,
    pub(crate) h: f64,
    pub(crate) plane: i32,
    pub(crate) order: usize,
    pub(crate) end_order: usize,
}

#[derive(Debug, Clone)]
pub(crate) struct RenderedText {
    pub(crate) x: f64,
    pub(crate) y: f64,
    pub(crate) order: usize,
    pub(crate) text: String,
}

/// Rendered v1 page evidence used only where the public model cannot give the exact box.
#[derive(Debug, Default)]
pub(crate) struct RenderedPage {
    /// Closed `strokePath` rectangles (text box borders, shapes) in absolute page coordinates.
    rects: Vec<Anchor>,
    /// `textRun` insertion points, used to tell a text box border from an empty shape outline.
    text_points: Vec<(f64, f64)>,
    /// Math glyph runs (`Latin Modern Math`) as `(x, baseline_y, width)`.
    math_glyphs: Vec<(f64, f64, f64)>,
    /// Chart outer rectangles (`white fillRect` + `#868686` 1px `strokePath` pair) in paint order.
    pub(crate) charts: Vec<ChartRect>,
    /// Rendered text runs across all layers, used to match a drawn chart to its model entry.
    pub(crate) texts: Vec<RenderedText>,
}

pub(crate) fn parse_rendered_page(tree: &Value) -> RenderedPage {
    let mut page = RenderedPage::default();
    let Some(layers) = tree.get("layers").and_then(Value::as_array) else {
        return page;
    };
    let mut order = 0usize;
    for layer in layers {
        let plane = match layer.get("plane").and_then(Value::as_str) {
            Some("behindText") => 1,
            Some("body") => 2,
            Some("inFrontOfText") => 3,
            Some("background") => 0,
            _ => 2,
        };
        let Some(ops) = layer.get("ops").and_then(Value::as_array) else {
            continue;
        };
        let layer_start_order = order;
        let mut layer_chart_indices: Vec<usize> = Vec::new();
        for (index, op) in ops.iter().enumerate() {
            if plane != 0 && index + 1 < ops.len() {
                if let Some(rect) = detect_chart_rect(op, &ops[index + 1], plane, order) {
                    layer_chart_indices.push(page.charts.len());
                    page.charts.push(rect);
                }
            }
            let kind = op.get("op").and_then(Value::as_str);
            match kind {
                Some("textRun" | "rotatedTextRun") => {
                    let Some(x) = finite(op.get("x")) else {
                        order += 1;
                        continue;
                    };
                    let Some(y) = finite(op.get("y")) else {
                        order += 1;
                        continue;
                    };
                    if let Some(text) = op.get("text").and_then(Value::as_str) {
                        if !text.trim().is_empty() {
                            page.texts.push(RenderedText {
                                x,
                                y,
                                order,
                                text: text.to_string(),
                            });
                        }
                    }
                    if kind == Some("textRun") {
                        page.text_points.push((x, y));
                        let is_math = op
                            .get("font_family")
                            .and_then(Value::as_str)
                            .is_some_and(|family| family.contains("Latin Modern Math"));
                        if is_math {
                            if let Some(w) = finite(op.get("width_px")) {
                                page.math_glyphs.push((x, y, w));
                            }
                        }
                    }
                }
                Some("strokePath") => {
                    if let Some(anchor) = stroke_path_bounds(op) {
                        page.rects.push(anchor);
                    }
                }
                _ => {}
            }
            order += 1;
        }
        let layer_end_order = layer_start_order + ops.len();
        for (i, &chart_index) in layer_chart_indices.iter().enumerate() {
            let end = layer_chart_indices
                .get(i + 1)
                .map_or(layer_end_order, |&next| page.charts[next].order);
            page.charts[chart_index].end_order = end;
        }
    }
    page
}

fn stroke_path_bounds(op: &Value) -> Option<Anchor> {
    let cmds = op.get("cmds").and_then(Value::as_array)?;
    let (mut min_x, mut min_y) = (f64::INFINITY, f64::INFINITY);
    let (mut max_x, mut max_y) = (f64::NEG_INFINITY, f64::NEG_INFINITY);
    for cmd in cmds {
        if let (Some(x), Some(y)) = (finite(cmd.get("x")), finite(cmd.get("y"))) {
            min_x = min_x.min(x);
            min_y = min_y.min(y);
            max_x = max_x.max(x);
            max_y = max_y.max(y);
        }
    }
    (min_x.is_finite() && min_y.is_finite() && max_x > min_x && max_y > min_y).then_some(Anchor {
        x: min_x,
        y: min_y,
        w: max_x - min_x,
        h: max_y - min_y,
    })
}

fn color_is(op: &Value, r: u8, g: u8, b: u8) -> bool {
    let Some(color) = op.get("color") else {
        return false;
    };
    color.get("r").and_then(Value::as_u64) == Some(u64::from(r))
        && color.get("g").and_then(Value::as_u64) == Some(u64::from(g))
        && color.get("b").and_then(Value::as_u64) == Some(u64::from(b))
}

/// Recognizes the two ops `render_chart_model` emits first for the chart outer frame.
pub(crate) fn detect_chart_rect(
    fill: &Value,
    stroke: &Value,
    plane: i32,
    order: usize,
) -> Option<ChartRect> {
    if fill.get("op").and_then(Value::as_str) != Some("fillRect")
        || stroke.get("op").and_then(Value::as_str) != Some("strokePath")
        || !color_is(fill, 255, 255, 255)
        || !color_is(stroke, 134, 134, 134)
    {
        return None;
    }
    let stroke_width = finite(stroke.get("width"))?;
    if (stroke_width - 1.0).abs() > 0.001 {
        return None;
    }
    let x = finite(fill.get("x"))?;
    let y = finite(fill.get("y"))?;
    let w = finite(fill.get("width"))?;
    let h = finite(fill.get("height"))?;
    if w <= 0.0 || h <= 0.0 {
        return None;
    }
    let bounds = stroke_path_bounds(stroke)?;
    if (bounds.x - x).abs() > 0.01
        || (bounds.y - y).abs() > 0.01
        || (bounds.w - w).abs() > 0.01
        || (bounds.h - h).abs() > 0.01
    {
        return None;
    }
    Some(ChartRect {
        x,
        y,
        w,
        h,
        plane,
        order,
        end_order: order,
    })
}

impl RenderedPage {
    /// Border rectangle a text box drew on this page, when exactly one matches geometry and
    /// contains text glyphs. Returns `None` for borderless boxes and ambiguous matches.
    fn textbox_border(&self, x: f64, w: f64, anchor: &Anchor) -> Option<Anchor> {
        let hits: Vec<Anchor> = self
            .rects
            .iter()
            .copied()
            .filter(|rect| {
                (rect.x - x).abs() <= 0.6
                    && (rect.w - w).abs() <= 0.6
                    && rect.h >= 28.0
                    && rect.y >= anchor.y - 2.0
                    && rect.y <= anchor.y + anchor.h + 2.0
                    && self.text_points.iter().any(|&(px, py)| {
                        px >= rect.x - 1.0
                            && px <= rect.x + rect.w + 1.0
                            && py >= rect.y - 2.0
                            && py <= rect.y + rect.h + 2.0
                    })
            })
            .collect();
        (hits.len() == 1).then(|| hits[0])
    }

    fn has_math_glyph_within(&self, x: f64, y: f64, w: f64, h: f64) -> bool {
        self.math_glyphs.iter().any(|&(gx, gy, _)| {
            gx >= x - 2.0 && gx <= x + w + 2.0 && gy >= y - 2.0 && gy <= y + h + 4.0
        })
    }
}

fn equation_size(
    script: &str,
    font_size_hu: i32,
    color_bgr: u32,
    cache: &mut HashMap<(String, i32, u32), (f64, f64)>,
) -> (f64, f64) {
    if script.trim().is_empty() {
        let fs = (font_size_hu.max(100) as f64 / 75.0).max(10.0);
        return (fs.max(12.0), fs);
    }
    let key = (script.to_string(), font_size_hu, color_bgr);
    if let Some(hit) = cache.get(&key) {
        return *hit;
    }
    let true_fs_px = (font_size_hu.max(100) as f64 / 75.0).max(10.0);
    let clamped_fs_px = true_fs_px.clamp(10.0, 48.0);
    let mut size = (
        (script.chars().count() as f64 * 0.52 * true_fs_px).max(12.0),
        true_fs_px,
    );
    if (100..=12_700).contains(&font_size_hu) && color_bgr <= 0x00ff_ffff {
        if let Ok(svg) = render_equation_preview_svg(script, font_size_hu, color_bgr) {
            if let Some((w, h)) = parse_svg_size(&svg) {
                // The semantic preview clamps the font size to 48px (36pt), while v1 layout uses
                // `base_size.to_px().max(10.0)`. Equation layout is homogeneous in font size for
                // fs >= 10px, so scaling the clamped preview by true/clamped recovers the v1 box
                // for sizes above 36pt instead of under-reporting it.
                let scale = true_fs_px / clamped_fs_px;
                size = (
                    ((w - 4.0).max(0.0) * scale).max(12.0 * scale),
                    ((h - 4.0).max(0.0) * scale).max(true_fs_px),
                );
            }
        }
    }
    cache.insert(key, size);
    size
}

fn compute_line_height_compat(
    font_size_px: f64,
    ps: &crate::hwp_engine::rhwp_compat::model::ParaShape,
) -> f64 {
    match ps.line_spacing_kind {
        LineSpacingKind::Percent => {
            font_size_px * (f64::from(ps.line_spacing_value.max(50)) / 100.0)
        }
        LineSpacingKind::Fixed => (f64::from(ps.line_spacing_value) / 75.0).max(4.0),
        LineSpacingKind::BetweenLines => {
            font_size_px + (f64::from(ps.line_spacing_value) / 75.0).max(0.0)
        }
        LineSpacingKind::AtLeast => (f64::from(ps.line_spacing_value) / 75.0).max(font_size_px),
    }
}

#[inline]
fn approx_char_width_em(ch: char) -> f64 {
    match ch {
        ' ' => 0.30,
        '\t' => 2.00,
        'i' | 'l' | 'j' | 'I' | '!' | '|' | '\'' | '.' | ',' | ':' | ';' => 0.34,
        'f' | 'r' | 't' => 0.40,
        'm' | 'w' => 0.76,
        'M' | 'W' => 0.84,
        '0'..='9' => 0.52,
        'a'..='z' => 0.53,
        'A'..='Z' => 0.65,
        '\u{3000}'..='\u{9FFF}' | '\u{F900}'..='\u{FAFF}' | '\u{AC00}'..='\u{D7AF}' => 1.0,
        _ => 0.60,
    }
}

fn estimate_paragraph_height(doc: &Document, paragraph: &Paragraph, inner_w: f64) -> f64 {
    let ps = doc.doc_info.para_shape(paragraph.para_shape_id);
    let avail = (inner_w - ps.margin_left.to_px() - ps.margin_right.to_px()).max(24.0);
    let first_avail = (avail - ps.indent.to_px().max(0.0)).max(24.0);
    let mut max_fs = doc.doc_info.char_shape(0).base_size.to_px().max(10.0);
    let mut lines = 1usize;
    let mut line_w = 0.0f64;
    let mut has_content = false;
    let push_text = |text: &str,
                     fs: f64,
                     max_fs: &mut f64,
                     lines: &mut usize,
                     line_w: &mut f64,
                     has_content: &mut bool| {
        *max_fs = max_fs.max(fs);
        for ch in text.chars() {
            if ch == '\n' {
                *lines += 1;
                *line_w = 0.0;
                *has_content = false;
                continue;
            }
            let adv = approx_char_width_em(ch) * fs;
            let cap = if *lines == 1 { first_avail } else { avail };
            if *has_content && *line_w + adv > cap {
                *lines += 1;
                *line_w = 0.0;
                *has_content = false;
            }
            *line_w += adv;
            *has_content = true;
        }
    };
    for run in &paragraph.runs {
        let fs = doc
            .doc_info
            .char_shape(run.char_shape_id)
            .base_size
            .to_px()
            .max(6.0);
        if !run.text.is_empty() {
            push_text(
                &run.text,
                fs,
                &mut max_fs,
                &mut lines,
                &mut line_w,
                &mut has_content,
            );
        }
        match &run.control {
            Some(InlineControl::Field(field)) => {
                let text = if !field.text.is_empty() {
                    field.text.as_str()
                } else {
                    field.instruction.as_str()
                };
                push_text(
                    text,
                    fs,
                    &mut max_fs,
                    &mut lines,
                    &mut line_w,
                    &mut has_content,
                );
            }
            Some(InlineControl::LineBreak) => {
                lines += 1;
                line_w = 0.0;
                has_content = false;
            }
            Some(InlineControl::Tab) => {
                let adv = approx_char_width_em('\t') * fs;
                let cap = if lines == 1 { first_avail } else { avail };
                if has_content && line_w + adv > cap {
                    lines += 1;
                    line_w = 0.0;
                }
                line_w += adv;
                has_content = true;
            }
            _ => {}
        }
    }
    let line_h = compute_line_height_compat(max_fs, ps);
    ps.space_before.to_px() + lines as f64 * line_h + ps.space_after.to_px()
}

/// Source-based estimate of a text box's auto height (`height < 20px`, or explicit `0`).
/// Mirrors v1 `renderer/layout.rs` (`pad = 8`, `inner_w = w - 16`, `content_h.max(28)`) with
/// text advances approximated from the run font sizes; the rendered border rectangle is used
/// when the page tree exposes an unambiguous match.
fn estimate_textbox_height(doc: &Document, text_box: &TextBoxObject, w: f64) -> f64 {
    const PAD: f64 = 8.0;
    let inner_w = (w - PAD * 2.0).max(20.0);
    let content_h = PAD * 2.0
        + text_box
            .paragraphs
            .iter()
            .map(|paragraph| estimate_paragraph_height(doc, paragraph, inner_w))
            .sum::<f64>();
    content_h.max(28.0)
}

fn paragraph_debug_present_on_other_page(
    session: &EditorSession,
    sec: usize,
    para: usize,
    page_index: usize,
) -> bool {
    let pages = session.page_count();
    if pages <= 1 {
        return false;
    }
    for page in 0..pages {
        if page == page_index {
            continue;
        }
        let Ok(raw) = session.get_page_layer_tree_json(page) else {
            continue;
        };
        let Ok(tree) = serde_json::from_str::<Value>(&raw) else {
            continue;
        };
        let Some(ops) = tree.get("debugOps").and_then(Value::as_array) else {
            continue;
        };
        if ops.iter().any(|op| {
            op.get("label")
                .and_then(Value::as_str)
                .and_then(parse_debug_label)
                .is_some_and(|(s, p, _)| s == sec && p == para)
        }) {
            return true;
        }
    }
    false
}

/// Reads the `width`/`height` attributes the semantic renderer writes for an equation SVG.
fn parse_svg_size(svg: &str) -> Option<(f64, f64)> {
    let head_end = svg.find('>')?;
    let head = &svg[..head_end];
    let attr = |name: &str| -> Option<f64> {
        let needle = format!(" {name}=\"");
        let start = head.find(&needle)? + needle.len();
        let end = head[start..].find('"')? + start;
        head[start..end]
            .parse::<f64>()
            .ok()
            .filter(|v| v.is_finite())
    };
    Some((attr("width")?, attr("height")?))
}

struct EquationCache {
    sizes: HashMap<(String, i32, u32), (f64, f64)>,
}

impl EquationCache {
    fn new() -> Self {
        Self {
            sizes: HashMap::new(),
        }
    }
    fn size(&mut self, script: &str, font_size_hu: i32, color_bgr: u32) -> (f64, f64) {
        equation_size(script, font_size_hu, color_bgr, &mut self.sizes)
    }
}

#[derive(Debug, Clone)]
enum Placement {
    InlineEquation {
        plain_start: usize,
        script_chars: usize,
        w: f64,
        h: f64,
    },
    Deferred {
        block_h: f64,
        box_dx: f64,
        box_dy: f64,
        w: f64,
        h: f64,
    },
    Float {
        dx: f64,
        dy: f64,
        w: f64,
        h: f64,
    },
    Fixed {
        x: f64,
        y: f64,
        w: f64,
        h: f64,
    },
}

#[derive(Debug, Clone)]
struct Prepared {
    kind: &'static str,
    /// Exact model object type used to distinguish a text box from a shape.
    object_kind: &'static str,
    control_idx: usize,
    wrap: Option<&'static str>,
    plane: i32,
    placement: Placement,
    line: Option<[(f64, f64); 2]>,
    missing: Option<bool>,
    /// Non-empty block equations only emit on the page fragment whose v1 tree drew their glyphs.
    require_glyph: bool,
    /// Charts are emitted from the rendered frame match instead of the paragraph flow estimate.
    emit_item: bool,
}

fn map_line_points(
    points: &[(
        crate::hwp_engine::rhwp_compat::HwpUnit,
        crate::hwp_engine::rhwp_compat::HwpUnit,
    )],
    w: f64,
    h: f64,
) -> Option<[(f64, f64); 2]> {
    let mut rel: Vec<(f64, f64)> = Vec::with_capacity(points.len());
    if points.is_empty() {
        return Some([(0.0, h / 2.0), (w, h / 2.0)]);
    }
    let mut min_x = f64::INFINITY;
    let mut max_x = f64::NEG_INFINITY;
    let mut min_y = f64::INFINITY;
    let mut max_y = f64::NEG_INFINITY;
    for &(px_u, py_u) in points {
        let px = px_u.to_px();
        let py = py_u.to_px();
        if !px.is_finite() || !py.is_finite() {
            continue;
        }
        min_x = min_x.min(px);
        max_x = max_x.max(px);
        min_y = min_y.min(py);
        max_y = max_y.max(py);
    }
    if !min_x.is_finite() {
        return Some([(0.0, h / 2.0), (w, h / 2.0)]);
    }
    let span_x = (max_x - min_x).abs();
    let span_y = (max_y - min_y).abs();
    let scale_x = if span_x > 1e-3 { w / span_x } else { 0.0 };
    let scale_y = if span_y > 1e-3 { h / span_y } else { 0.0 };
    for &(px_u, py_u) in points {
        let px = px_u.to_px();
        let py = py_u.to_px();
        if !px.is_finite() || !py.is_finite() {
            continue;
        }
        let lx = if span_x > 1e-3 {
            (px - min_x) * scale_x
        } else {
            0.0
        };
        let ly = if span_y > 1e-3 {
            (py - min_y) * scale_y
        } else {
            0.0
        };
        rel.push((lx, ly));
    }
    if rel.len() < 2 {
        return Some([(0.0, h / 2.0), (w, h / 2.0)]);
    }
    Some([rel[0], rel[rel.len() - 1]])
}

fn plain_paragraphs_len(mut len: usize, paragraphs: &[Paragraph]) -> usize {
    for paragraph in paragraphs {
        let text = paragraph.plain_text();
        if !text.is_empty() {
            if len > 0 {
                len += 1;
            }
            len += text.chars().count();
        }
    }
    len
}

/// Plain-text character offset of every equation control in run order, matching
/// `Paragraph::plain_text()` so caret geometry offsets line up with the rendered paragraph.
fn equation_plain_starts(paragraph: &Paragraph) -> Vec<usize> {
    let mut len = 0usize;
    let mut starts = Vec::new();
    for run in &paragraph.runs {
        if !run.text.is_empty() {
            len += run.text.chars().count();
        }
        let Some(control) = &run.control else {
            continue;
        };
        match control {
            InlineControl::Field(field) => {
                let text = if !field.text.is_empty() {
                    field.text.as_str()
                } else {
                    field.instruction.as_str()
                };
                len += text.chars().count();
            }
            InlineControl::Equation(eq) => {
                starts.push(len);
                len += eq.script.chars().count();
            }
            InlineControl::TextBox(tb) => len = plain_paragraphs_len(len, &tb.paragraphs),
            InlineControl::Shape(shape) => len = plain_paragraphs_len(len, &shape.paragraphs),
            InlineControl::Footnote(note) => len += format!("[{}]", note.number).chars().count(),
            InlineControl::Tab | InlineControl::LineBreak => len += 1,
            _ => {}
        }
    }
    starts
}

#[derive(Debug, Clone, Copy)]
struct CaretPoint {
    x: f64,
    y: f64,
}

fn caret_rect(
    session: &EditorSession,
    sec: usize,
    para: usize,
    offset: usize,
    page_index: usize,
) -> Option<CaretPoint> {
    let raw = session.caret_geometry_json(sec, para, offset)?;
    let value: Value = serde_json::from_str(&raw).ok()?;
    let page = value
        .get("pageIdx")
        .and_then(Value::as_u64)
        .map(|v| v as usize);
    if let Some(found) = page {
        if found != page_index {
            return None;
        }
    }
    let x = finite(value.get("x"))?;
    let y = finite(value.get("y"))?;
    Some(CaretPoint { x, y })
}

fn caret_geometry_any_page(
    session: &EditorSession,
    sec: usize,
    para: usize,
    offset: usize,
) -> Option<(Option<usize>, f64, f64)> {
    let raw = session.caret_geometry_json(sec, para, offset)?;
    let value: Value = serde_json::from_str(&raw).ok()?;
    let page = value
        .get("pageIdx")
        .and_then(Value::as_u64)
        .and_then(|v| usize::try_from(v).ok());
    Some((page, finite(value.get("x"))?, finite(value.get("y"))?))
}

fn equation_caret_box(
    session: &EditorSession,
    sec: usize,
    para: usize,
    page_index: usize,
    plain_start: usize,
    script_chars: usize,
) -> Option<(f64, f64)> {
    let mut min_x = f64::INFINITY;
    let mut min_y = f64::INFINITY;
    let count = script_chars.max(1);
    for offset in plain_start..plain_start + count {
        if let Some(point) = caret_rect(session, sec, para, offset, page_index) {
            min_x = min_x.min(point.x);
            min_y = min_y.min(point.y);
        }
    }
    if min_x.is_finite() && min_y.is_finite() {
        Some((min_x, min_y))
    } else {
        None
    }
}

fn has_bin_item(doc: &Document, bin_item_id: u16) -> bool {
    doc.doc_info
        .bin_data
        .iter()
        .any(|item| item.id == bin_item_id)
}

fn prepare_controls(
    doc: &Document,
    paragraph: &Paragraph,
    anchor: &Anchor,
    eq_cache: &mut EquationCache,
    rendered: &RenderedPage,
) -> (Vec<Prepared>, f64, bool) {
    let ps = doc.doc_info.para_shape(paragraph.para_shape_id);
    let left_margin = ps.margin_left.to_px();
    let right_margin = ps.margin_right.to_px();
    let base_avail_w = (anchor.w - left_margin - right_margin).max(24.0);

    let mut starts = equation_plain_starts(paragraph).into_iter();
    let mut prepared = Vec::new();
    let mut deferred_total = 0.0f64;
    let mut has_line_content = false;
    let mut eq_ord = 0usize;
    let mut pic_ord = 0usize;
    let mut shape_ord = 0usize;
    let mut textbox_ord = 0usize;
    let mut chart_ord = 0usize;
    let mut emf_ord = 0usize;

    for run in &paragraph.runs {
        if !run.text.is_empty() {
            has_line_content = true;
        }
        let Some(control) = &run.control else {
            continue;
        };
        match control {
            InlineControl::Table(_) => {
                // Tables get exact boxes from the page `debugOps`; they do not add paragraph flow.
            }
            InlineControl::Field(_) | InlineControl::Footnote(_) | InlineControl::Tab => {
                has_line_content = true;
            }
            InlineControl::LineBreak | InlineControl::PageBreak | InlineControl::ColumnBreak => {}
            InlineControl::Equation(eq) => {
                let plain_start = starts.next().unwrap_or(0);
                let script_chars = eq.script.chars().count();
                let (w, h) = eq_cache.size(&eq.script, eq.base_size.raw(), eq.color.to_hwp_bgr());
                let idx = eq_ord;
                eq_ord += 1;
                if eq.treat_as_char {
                    has_line_content = true;
                    let placement = Placement::InlineEquation {
                        plain_start,
                        script_chars,
                        w,
                        h,
                    };
                    prepared.push(Prepared {
                        kind: "equation",
                        object_kind: "equation",
                        control_idx: idx,
                        wrap: None,
                        plane: 2,
                        placement,
                        line: None,
                        missing: None,
                        require_glyph: false,
                        emit_item: true,
                    });
                } else {
                    let align_extra = match ps.alignment {
                        Alignment::Center => ((base_avail_w - w) * 0.5).max(0.0),
                        Alignment::Right => (base_avail_w - w).max(0.0),
                        _ => 0.0,
                    };
                    let block_h = h + 6.0;
                    deferred_total += block_h;
                    prepared.push(Prepared {
                        kind: "equation",
                        object_kind: "equation",
                        control_idx: idx,
                        wrap: None,
                        plane: 2,
                        placement: Placement::Deferred {
                            block_h,
                            box_dx: left_margin + align_extra,
                            box_dy: 2.0,
                            w,
                            h,
                        },
                        line: None,
                        missing: None,
                        require_glyph: !eq.script.trim().is_empty(),
                        emit_item: true,
                    });
                }
            }
            InlineControl::Picture(pic) => {
                let raw_w = pic.width.to_px().max(24.0);
                let raw_h = pic.height.to_px().max(24.0);
                let (w, h) = if raw_w > base_avail_w {
                    let scale = base_avail_w / raw_w;
                    (base_avail_w, (raw_h * scale).max(16.0))
                } else {
                    (raw_w, raw_h)
                };
                let idx = pic_ord;
                pic_ord += 1;
                let wrap = wrap_name(pic.wrap_mode);
                let plane = plane_for_wrap(pic.wrap_mode);
                let placement = if is_floating_wrap(pic.wrap_mode) {
                    Placement::Float {
                        dx: left_margin,
                        dy: 2.0,
                        w,
                        h,
                    }
                } else {
                    let block_h = h + 6.0;
                    deferred_total += block_h;
                    Placement::Deferred {
                        block_h,
                        box_dx: left_margin,
                        box_dy: 2.0,
                        w,
                        h,
                    }
                };
                prepared.push(Prepared {
                    kind: "image",
                    object_kind: "picture",
                    control_idx: idx,
                    wrap: Some(wrap),
                    plane,
                    placement,
                    line: None,
                    missing: Some(!has_bin_item(doc, pic.bin_item_id)),
                    require_glyph: false,
                    emit_item: true,
                });
            }
            InlineControl::TextBox(tb) => {
                let raw_w = tb.width.to_px().max(40.0);
                let w = raw_w.min(base_avail_w);
                let explicit_h = tb.height.to_px();
                let h = if explicit_h >= 20.0 {
                    explicit_h
                } else {
                    // Auto-height (<20px) boxes: prefer the exact border v1 drew when the page
                    // tree has one unambiguous matching rectangle, else mirror v1's
                    // `content_h.max(28)` layout formula with approximated text advances.
                    let estimated = estimate_textbox_height(doc, tb, w);
                    rendered
                        .textbox_border(anchor.x + left_margin, w, anchor)
                        .map_or(estimated, |rect| rect.h)
                };
                let idx = textbox_ord;
                textbox_ord += 1;
                let wrap = wrap_name(tb.wrap_mode);
                let plane = plane_for_wrap(tb.wrap_mode);
                let placement = if is_floating_wrap(tb.wrap_mode) {
                    Placement::Float {
                        dx: left_margin,
                        dy: 2.0,
                        w,
                        h,
                    }
                } else {
                    let block_h = h + 6.0;
                    deferred_total += block_h;
                    Placement::Deferred {
                        block_h,
                        box_dx: left_margin,
                        box_dy: 2.0,
                        w,
                        h,
                    }
                };
                prepared.push(Prepared {
                    kind: "shape",
                    object_kind: "textbox",
                    control_idx: idx,
                    wrap: Some(wrap),
                    plane,
                    placement,
                    line: None,
                    missing: None,
                    require_glyph: false,
                    emit_item: true,
                });
            }
            InlineControl::Shape(shape) => {
                let is_paper_float = !shape.treat_as_char
                    && matches!(
                        shape.wrap_mode,
                        TextWrapMode::InFrontOfText | TextWrapMode::BehindText
                    )
                    && (shape.x_offset.raw() != 0 || shape.y_offset.raw() != 0);
                let raw_w = shape.width.to_px().max(1.0);
                let raw_h = shape.height.to_px().max(1.0);
                let (w, h) = if is_paper_float {
                    (raw_w, raw_h)
                } else {
                    (raw_w.max(20.0).min(base_avail_w), raw_h.max(16.0))
                };
                let idx = shape_ord;
                shape_ord += 1;
                let wrap = wrap_name(shape.wrap_mode);
                let plane = plane_for_wrap(shape.wrap_mode);
                let placement = if is_paper_float {
                    Placement::Fixed {
                        x: shape.x_offset.to_px(),
                        y: shape.y_offset.to_px(),
                        w,
                        h,
                    }
                } else if is_floating_wrap(shape.wrap_mode) {
                    Placement::Float {
                        dx: left_margin + shape.x_offset.to_px(),
                        dy: 2.0 + shape.y_offset.to_px(),
                        w,
                        h,
                    }
                } else {
                    let y_offset = shape.y_offset.to_px();
                    let block_h = h + y_offset.max(0.0) + 6.0;
                    deferred_total += block_h;
                    Placement::Deferred {
                        block_h,
                        box_dx: left_margin + shape.x_offset.to_px(),
                        box_dy: 2.0 + y_offset,
                        w,
                        h,
                    }
                };
                let is_line = matches!(shape.kind, ShapeKind::Line);
                let line = is_line
                    .then(|| map_line_points(&shape.points, w, h))
                    .flatten();
                prepared.push(Prepared {
                    kind: if is_line { "line" } else { "shape" },
                    object_kind: if is_line { "line" } else { "shape" },
                    control_idx: idx,
                    wrap: Some(wrap),
                    plane,
                    placement,
                    line,
                    missing: None,
                    require_glyph: false,
                    emit_item: true,
                });
            }
            InlineControl::Chart(chart) => {
                let w = chart.width.to_px().min(base_avail_w).max(120.0);
                let h = chart.height.to_px().max(80.0);
                let idx = chart_ord;
                chart_ord += 1;
                let block_h = h + 8.0;
                deferred_total += block_h;
                prepared.push(Prepared {
                    kind: "ole",
                    object_kind: "chart",
                    control_idx: idx,
                    wrap: None,
                    plane: 2,
                    placement: Placement::Deferred {
                        block_h,
                        box_dx: left_margin,
                        box_dy: 2.0,
                        w,
                        h,
                    },
                    line: None,
                    missing: None,
                    require_glyph: false,
                    emit_item: false,
                });
            }
            InlineControl::Emf(emf_obj) => {
                let w = emf_obj.width.to_px().min(base_avail_w).max(40.0);
                let h = emf_obj.height.to_px().max(30.0);
                let idx = emf_ord;
                emf_ord += 1;
                let block_h = h + 6.0;
                deferred_total += block_h;
                prepared.push(Prepared {
                    kind: "image",
                    object_kind: "picture",
                    control_idx: idx,
                    wrap: None,
                    plane: 2,
                    placement: Placement::Deferred {
                        block_h,
                        box_dx: left_margin,
                        box_dy: 2.0,
                        w,
                        h,
                    },
                    line: None,
                    missing: Some(!has_bin_item(doc, emf_obj.bin_item_id)),
                    require_glyph: false,
                    emit_item: true,
                });
            }
        }
    }

    (prepared, deferred_total, has_line_content)
}

#[allow(
    clippy::too_many_arguments,
    reason = "page layout extraction threads the page context"
)]
fn emit_paragraph_controls(
    session: &EditorSession,
    doc: &Document,
    sec: usize,
    para: usize,
    anchor: &Anchor,
    page_index: usize,
    eq_cache: &mut EquationCache,
    rendered: &RenderedPage,
    out: &mut Vec<HwpControlLayoutItem>,
) {
    let Some(paragraph) = doc
        .sections
        .get(sec)
        .and_then(|section| section.paragraphs.get(para))
    else {
        return;
    };
    let ps = doc.doc_info.para_shape(paragraph.para_shape_id);
    let space_before = ps.space_before.to_px();
    let space_after = ps.space_after.to_px();
    let left_margin = ps.margin_left.to_px();
    let (prepared, deferred_total, has_line_content) =
        prepare_controls(doc, paragraph, anchor, eq_cache, rendered);
    if prepared.is_empty() {
        return;
    }
    let lines_h = if has_line_content {
        (anchor.h - space_before - space_after - deferred_total).max(0.0)
    } else {
        0.0
    };
    let mut deferred_cursor = anchor.y + space_before + lines_h;
    for item in prepared {
        let require_glyph = item.require_glyph;
        let (x, y, w, h) = match item.placement {
            Placement::InlineEquation {
                plain_start,
                script_chars,
                w,
                h,
            } => {
                if let Some((cx, cy)) =
                    equation_caret_box(session, sec, para, page_index, plain_start, script_chars)
                {
                    (cx, cy, w, h)
                } else if script_chars == 0 {
                    match caret_geometry_any_page(session, sec, para, plain_start) {
                        Some((Some(other), _, _)) if other != page_index => continue,
                        Some((_, cx, cy)) => (cx, cy, w, h),
                        None => (anchor.x + left_margin, anchor.y + space_before + 2.0, w, h),
                    }
                } else if paragraph_debug_present_on_other_page(session, sec, para, page_index) {
                    // The paragraph fragment on this page does not hold the equation; fail
                    // closed instead of duplicating its box on every page fragment.
                    continue;
                } else {
                    // Caret geometry did not map any offset of a single-page equation; omit
                    // rather than guessing a rectangle from unrelated glyphs.
                    continue;
                }
            }
            Placement::Deferred {
                block_h,
                box_dx,
                box_dy,
                w,
                h,
            } => {
                let top = deferred_cursor;
                deferred_cursor += block_h;
                (anchor.x + box_dx, top + box_dy, w, h)
            }
            Placement::Float { dx, dy, w, h } => {
                (anchor.x + dx, anchor.y + space_before + dy, w, h)
            }
            Placement::Fixed { x, y, w, h } => (x, y, w, h),
        };
        if require_glyph
            && !rendered.has_math_glyph_within(x, y, w, h)
            && paragraph_debug_present_on_other_page(session, sec, para, page_index)
        {
            // A block equation is laid out only on the page fragment that drew its glyphs;
            // skip the other fragments of a paragraph split across pages.
            continue;
        }
        if ![x, y, w, h].iter().all(|v| v.is_finite()) {
            continue;
        }
        if !item.emit_item {
            continue;
        }
        let (x1, y1, x2, y2) = match item.line {
            Some([(ax, ay), (bx, by)]) => (Some(x + ax), Some(y + ay), Some(x + bx), Some(y + by)),
            None => (None, None, None, None),
        };
        out.push(HwpControlLayoutItem {
            kind: item.kind,
            object_kind: Some(item.object_kind),
            x,
            y,
            w: w.max(0.0),
            h: h.max(0.0),
            sec_idx: Some(sec),
            para_idx: Some(para),
            control_idx: Some(item.control_idx),
            x1,
            y1,
            x2,
            y2,
            plane: item.plane,
            z_order: 0,
            stable_index: vec![sec, para, item.control_idx],
            wrap: item.wrap,
            missing: item.missing,
            cell_idx: None,
            cell_para_idx: None,
            outer_table_control_idx: None,
            cell_path: None,
            note_ref: None,
            header_footer: None,
            chart_container: None,
        });
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
enum GroupKey {
    Para(usize, usize),
    Table(usize, usize, usize),
    Textbox(usize, usize),
}

#[derive(Debug, Clone, Copy)]
struct ShapeBox {
    key: GroupKey,
    anchor: Anchor,
}

#[derive(Debug, Clone)]
struct ChartTargetInfo {
    reference: HwpChartRef,
    height_px: f64,
    raw_width_px: f64,
    tokens: Vec<(String, u32)>,
    header_footer: Option<(&'static str, usize)>,
}

fn tokenize_chart(chart: &ChartObject) -> Vec<(String, u32)> {
    let mut tokens = Vec::new();
    let mut seen = HashSet::new();
    let title = chart.title.trim();
    if !title.is_empty() {
        tokens.push((title.to_string(), 1000));
        seen.insert(title.to_string());
    }
    for label in &chart.categories {
        let label = label.trim();
        if !label.is_empty() && seen.insert(label.to_string()) {
            tokens.push((label.to_string(), 1));
        }
    }
    for series in &chart.series {
        let name = series.name.trim();
        if !name.is_empty() && seen.insert(name.to_string()) {
            tokens.push((name.to_string(), 1));
        }
    }
    tokens
}

fn build_chart_targets(doc: &Document) -> Vec<ChartTargetInfo> {
    let refs = collect_chart_refs(doc);
    let mut targets = Vec::with_capacity(refs.len());
    for reference in refs {
        let Some(chart) = chart_by_ref(doc, &reference) else {
            continue;
        };
        // Note containers are laid out by `note_layout` so their charts (and nested objects)
        // get frames and addresses from the note paragraph typesetting pass instead of the
        // generic body/header/footer matcher.
        if reference
            .container
            .iter()
            .any(|step| matches!(step.kind, "footnote" | "endnote"))
        {
            continue;
        }
        let header_footer = reference
            .container
            .first()
            .and_then(|step| match step.kind {
                "header" => Some(("header", step.control)),
                "footer" => Some(("footer", step.control)),
                _ => None,
            });
        targets.push(ChartTargetInfo {
            height_px: chart.height.to_px().max(80.0),
            raw_width_px: chart.width.to_px(),
            tokens: tokenize_chart(chart),
            header_footer,
            reference,
        });
    }
    targets
}

fn hf_applies(
    doc: &Document,
    page_section: usize,
    page_index: usize,
    kind: &str,
    idx: usize,
) -> bool {
    let Some(section) = doc.sections.get(page_section) else {
        return false;
    };
    let list = if kind == "header" {
        &section.headers
    } else {
        &section.footers
    };
    list.get(idx)
        .is_some_and(|hf| hf.target.matches_page(page_index))
}

pub(crate) fn page_section_from_tree(tree: &Value, doc: &Document) -> usize {
    if let Some(ops) = tree.get("debugOps").and_then(Value::as_array) {
        for op in ops {
            if let Some((sec, _, _)) = op
                .get("label")
                .and_then(Value::as_str)
                .and_then(parse_debug_label)
            {
                if sec < doc.sections.len() {
                    return sec;
                }
            }
        }
    }
    0
}

fn compatible_rect(rect: &ChartRect, target: &ChartTargetInfo) -> bool {
    (rect.h - target.height_px).abs() <= 0.05
        && rect.w >= 120.0 - 0.05
        && rect.w <= target.raw_width_px.max(120.0) + 0.05
}

fn signature_score(target: &ChartTargetInfo, rect: &ChartRect, rendered: &RenderedPage) -> u32 {
    let mut score = 0u32;
    for (token, weight) in &target.tokens {
        let hit = rendered.texts.iter().any(|text| {
            text.order >= rect.order
                && text.order < rect.end_order
                && text.text.trim() == token
                && text.x >= rect.x - 2.0
                && text.x <= rect.x + rect.w + 2.0
                && text.y >= rect.y - 2.0
                && text.y <= rect.y + rect.h + 8.0
        });
        if hit {
            score = score.saturating_add(*weight);
        }
    }
    score
}

fn chart_stable_index(reference: &HwpChartRef) -> Vec<usize> {
    let mut out = vec![reference.section, reference.paragraph];
    for step in &reference.container {
        out.push(step.control);
        out.push(step.cell.unwrap_or(0));
        out.push(step.paragraph);
    }
    out.push(reference.control);
    out
}

fn cell_path_entry(
    step: &crate::hwp_engine::chart::HwpChartContainerRef,
) -> Option<HwpCellPathEntry> {
    match step.kind {
        "tableCell" => Some(HwpCellPathEntry {
            control_idx: step.control,
            cell_idx: step.cell.unwrap_or(0),
            cell_para_idx: step.paragraph,
        }),
        "textbox" => Some(HwpCellPathEntry {
            control_idx: step.control,
            cell_idx: 0,
            cell_para_idx: step.paragraph,
        }),
        _ => None,
    }
}

fn push_chart_layout_item(
    out: &mut Vec<HwpControlLayoutItem>,
    target: &ChartTargetInfo,
    rect: ChartRect,
) {
    let reference = &target.reference;
    let mut item = HwpControlLayoutItem {
        kind: "ole",
        object_kind: Some("chart"),
        x: rect.x,
        y: rect.y,
        w: rect.w,
        h: rect.h,
        sec_idx: Some(reference.section),
        para_idx: Some(reference.paragraph),
        control_idx: Some(reference.control),
        x1: None,
        y1: None,
        x2: None,
        y2: None,
        plane: rect.plane,
        z_order: 0,
        stable_index: chart_stable_index(reference),
        wrap: None,
        missing: None,
        cell_idx: None,
        cell_para_idx: None,
        outer_table_control_idx: None,
        cell_path: None,
        note_ref: None,
        header_footer: None,
        chart_container: Some(reference.container.clone()),
    };
    if let Some(note_step) = reference
        .container
        .iter()
        .find(|step| matches!(step.kind, "footnote" | "endnote"))
    {
        // Note-scoped objects may sit inside a header/footer note (container starts with the
        // furniture step); the note step is the address the studio and engine edit through.
        item.note_ref = Some(HwpNoteControlRef {
            kind: note_step.kind,
            section_idx: reference.section,
            para_idx: reference.paragraph,
            control_idx: note_step.control,
            note_para_idx: note_step.paragraph,
            inner_control_idx: reference.control,
            object_type: Some("chart"),
        });
        let entries: Vec<HwpCellPathEntry> = reference
            .container
            .iter()
            .filter_map(cell_path_entry)
            .collect();
        if !entries.is_empty() {
            item.cell_path = Some(entries);
        }
    }
    if let Some(first) = reference.container.first() {
        if matches!(first.kind, "footnote" | "endnote") {
            // already addressed above
        } else if matches!(first.kind, "header" | "footer") {
            item.para_idx = Some(first.paragraph);
            item.header_footer = Some(HwpHeaderFooterRef {
                kind: if first.kind == "header" {
                    "header"
                } else {
                    "footer"
                },
                outer_para_idx: reference.paragraph,
                outer_control_idx: first.control,
            });
            let rest: Vec<HwpCellPathEntry> = reference
                .container
                .iter()
                .skip(1)
                .filter_map(cell_path_entry)
                .collect();
            if !rest.is_empty() {
                item.cell_path = Some(rest);
            }
        } else {
            let entries: Vec<HwpCellPathEntry> = reference
                .container
                .iter()
                .filter_map(cell_path_entry)
                .collect();
            if !entries.is_empty() {
                item.cell_path = Some(entries);
            }
            match first.kind {
                "tableCell" => {
                    item.cell_idx = first.cell;
                    item.cell_para_idx = Some(first.paragraph);
                    item.outer_table_control_idx = Some(first.control);
                }
                "textbox" => {
                    item.cell_idx = Some(0);
                    item.cell_para_idx = Some(first.paragraph);
                    item.outer_table_control_idx = Some(first.control);
                }
                _ => {}
            }
        }
    }
    out.push(item);
}

fn target_group_key(target: &ChartTargetInfo) -> Option<GroupKey> {
    let reference = &target.reference;
    let Some(first) = reference.container.first() else {
        return Some(GroupKey::Para(reference.section, reference.paragraph));
    };
    match first.kind {
        "tableCell" => Some(GroupKey::Table(
            reference.section,
            reference.paragraph,
            first.control,
        )),
        "textbox" => Some(GroupKey::Textbox(reference.section, reference.paragraph)),
        _ => None,
    }
}

fn overlap_area(rect: &ChartRect, anchor: &Anchor) -> f64 {
    let x0 = rect.x.max(anchor.x);
    let y0 = rect.y.max(anchor.y);
    let x1 = (rect.x + rect.w).min(anchor.x + anchor.w);
    let y1 = (rect.y + rect.h).min(anchor.y + anchor.h);
    if x1 > x0 && y1 > y0 {
        (x1 - x0) * (y1 - y0)
    } else {
        0.0
    }
}

fn classify_body_candidate(
    rect: &ChartRect,
    paragraph_anchors: &HashMap<(usize, usize), Anchor>,
    shape_boxes: &[ShapeBox],
    table_boxes: &[(GroupKey, Anchor)],
) -> Option<GroupKey> {
    let mut best_container: Option<(f64, f64, GroupKey)> = None;
    for (key, anchor) in table_boxes
        .iter()
        .map(|(key, anchor)| (*key, *anchor))
        .chain(shape_boxes.iter().map(|shape| (shape.key, shape.anchor)))
    {
        let area = overlap_area(rect, &anchor);
        if area <= 0.0 {
            continue;
        }
        let box_area = anchor.w * anchor.h;
        let better = match best_container {
            None => true,
            Some((best_area, best_box_area, _)) => {
                area > best_area + 0.001
                    || ((area - best_area).abs() <= 0.001 && box_area < best_box_area)
            }
        };
        if better {
            best_container = Some((area, box_area, key));
        }
    }
    if let Some((_, _, key)) = best_container {
        return Some(key);
    }
    let mut best_para: Option<(f64, usize, usize)> = None;
    for (&(sec, para), anchor) in paragraph_anchors {
        let area = overlap_area(rect, anchor);
        if area > 0.0 && best_para.is_none_or(|(best, _, _)| area > best) {
            best_para = Some((area, sec, para));
        }
    }
    best_para.map(|(_, sec, para)| GroupKey::Para(sec, para))
}

/// Emits one chart selection item for a known reference and frame rectangle.
pub(crate) fn emit_chart_item_for_ref(
    doc: &Document,
    reference: &HwpChartRef,
    rect: ChartRect,
    out: &mut Vec<HwpControlLayoutItem>,
) -> bool {
    let Some(chart) = chart_by_ref(doc, reference) else {
        return false;
    };
    let header_footer = reference
        .container
        .first()
        .and_then(|step| match step.kind {
            "header" => Some(("header", step.control)),
            "footer" => Some(("footer", step.control)),
            _ => None,
        });
    let target = ChartTargetInfo {
        reference: reference.clone(),
        height_px: chart.height.to_px().max(80.0),
        raw_width_px: chart.width.to_px(),
        tokens: tokenize_chart(chart),
        header_footer,
    };
    push_chart_layout_item(out, &target, rect);
    true
}

#[allow(
    clippy::too_many_arguments,
    reason = "chart frame matching threads the page anchors and layout boxes"
)]
fn emit_rendered_chart_controls(
    doc: &Document,
    page_index: usize,
    tree: &Value,
    rendered: &RenderedPage,
    paragraph_anchors: &HashMap<(usize, usize), Anchor>,
    shape_boxes: &[ShapeBox],
    table_boxes: &[(GroupKey, Anchor)],
    chart_map: Option<&super::chart_layout::ChartLayoutMap>,
    out: &mut Vec<HwpControlLayoutItem>,
) {
    let targets = build_chart_targets(doc);
    if targets.is_empty() {
        return;
    }
    let page_section = page_section_from_tree(tree, doc);
    let eligible: Vec<usize> = targets
        .iter()
        .enumerate()
        .filter_map(|(ti, target)| {
            if target.reference.section != page_section {
                return None;
            }
            if let Some((kind, idx)) = target.header_footer {
                if !hf_applies(doc, page_section, page_index, kind, idx) {
                    return None;
                }
            }
            Some(ti)
        })
        .collect();
    if eligible.is_empty() {
        return;
    }
    if let Some(map) = chart_map.filter(|map| map.valid) {
        // Exact document-order chart frames: the marker pass renders every chart from the same
        // model so identical, overlapping, split-paragraph and repeated furniture charts pair
        // deterministically by document order instead of signature or band guesses.
        for &ti in &eligible {
            let target = &targets[ti];
            let frames = map.frames_for(page_index, target.reference.index);
            if frames.len() != 1 {
                continue;
            }
            let frame = frames[0];
            push_chart_layout_item(
                out,
                target,
                ChartRect {
                    x: frame.rect.x,
                    y: frame.rect.y,
                    w: frame.rect.w,
                    h: frame.rect.h,
                    plane: frame.plane,
                    order: 0,
                    end_order: 0,
                },
            );
        }
        return;
    }
    if rendered.charts.is_empty() {
        return;
    }

    let mut assignment: Vec<Option<usize>> = vec![None; rendered.charts.len()];
    for (ci, rect) in rendered.charts.iter().enumerate() {
        let mut top_score = 0u32;
        let mut best_target = None;
        let mut tie = false;
        for &ti in &eligible {
            let target = &targets[ti];
            if !compatible_rect(rect, target) {
                continue;
            }
            let score = signature_score(target, rect, rendered);
            if score == 0 {
                continue;
            }
            if score > top_score {
                top_score = score;
                best_target = Some(ti);
                tie = false;
            } else if score == top_score {
                tie = true;
            }
        }
        if !tie {
            assignment[ci] = best_target;
        }
    }

    let used_here: HashSet<usize> = assignment.iter().flatten().copied().collect();
    let eligible_set: HashSet<usize> = eligible.iter().copied().collect();
    let unresolved: Vec<usize> = assignment
        .iter()
        .enumerate()
        .filter_map(|(ci, hit)| hit.is_none().then_some(ci))
        .collect();
    if !unresolved.is_empty() {
        let section = doc.sections.get(page_section);
        let (content_top, footer_start) = section.map_or((0.0, f64::INFINITY), |sec| {
            let pd = &sec.page_def;
            (pd.content_top().to_px(), pd.content_bottom().to_px() + 6.0)
        });
        let mut header_cands = Vec::new();
        let mut footer_cands = Vec::new();
        let mut body_cands = Vec::new();
        for ci in unresolved {
            let rect = &rendered.charts[ci];
            if rect.y < content_top - 0.5 {
                header_cands.push(ci);
            } else if rect.y >= footer_start - 0.5 {
                footer_cands.push(ci);
            } else {
                body_cands.push(ci);
            }
        }
        header_cands.sort_by_key(|&ci| rendered.charts[ci].order);
        footer_cands.sort_by_key(|&ci| rendered.charts[ci].order);
        body_cands.sort_by_key(|&ci| rendered.charts[ci].order);

        let match_hf_band =
            |kind: &'static str, cands: &[usize], assignment: &mut Vec<Option<usize>>| {
                let band_targets: Vec<usize> = eligible
                    .iter()
                    .copied()
                    .filter(|&ti| {
                        !used_here.contains(&ti)
                            && targets[ti]
                                .header_footer
                                .is_some_and(|(target_kind, _)| target_kind == kind)
                    })
                    .collect();
                if cands.len() == band_targets.len() {
                    for (&ci, &ti) in cands.iter().zip(band_targets.iter()) {
                        assignment[ci] = Some(ti);
                    }
                    return;
                }
                let mut taken = HashSet::new();
                for &ci in cands {
                    let rect = &rendered.charts[ci];
                    let hits: Vec<usize> = band_targets
                        .iter()
                        .copied()
                        .filter(|ti| !taken.contains(ti) && compatible_rect(rect, &targets[*ti]))
                        .collect();
                    if hits.len() == 1 {
                        assignment[ci] = Some(hits[0]);
                        taken.insert(hits[0]);
                    }
                }
            };
        match_hf_band("header", &header_cands, &mut assignment);
        match_hf_band("footer", &footer_cands, &mut assignment);

        let body_targets: Vec<usize> = targets
            .iter()
            .enumerate()
            .filter_map(|(ti, target)| {
                (eligible_set.contains(&ti)
                    && !used_here.contains(&ti)
                    && target.header_footer.is_none())
                .then_some(ti)
            })
            .collect();
        let mut body_taken: HashSet<usize> = HashSet::new();
        let mut remaining_body_cands = Vec::new();
        for ci in body_cands {
            if assignment[ci].is_some() {
                continue;
            }
            let rect = &rendered.charts[ci];
            let hits: Vec<usize> = body_targets
                .iter()
                .copied()
                .filter(|ti| !body_taken.contains(ti) && compatible_rect(rect, &targets[*ti]))
                .collect();
            if hits.len() == 1 {
                assignment[ci] = Some(hits[0]);
                body_taken.insert(hits[0]);
            } else {
                remaining_body_cands.push(ci);
            }
        }

        let mut cands_by_key: HashMap<GroupKey, Vec<usize>> = HashMap::new();
        for ci in remaining_body_cands {
            if let Some(key) = classify_body_candidate(
                &rendered.charts[ci],
                paragraph_anchors,
                shape_boxes,
                table_boxes,
            ) {
                cands_by_key.entry(key).or_default().push(ci);
            }
        }
        let mut targets_by_key: HashMap<GroupKey, Vec<usize>> = HashMap::new();
        for &ti in &body_targets {
            if body_taken.contains(&ti) {
                continue;
            }
            if let Some(key) = target_group_key(&targets[ti]) {
                targets_by_key.entry(key).or_default().push(ti);
            }
        }
        for (key, mut cands) in cands_by_key {
            let Some(group_targets) = targets_by_key.get(&key) else {
                continue;
            };
            cands.sort_by_key(|&ci| rendered.charts[ci].order);
            if cands.len() == group_targets.len() {
                for (&ci, &ti) in cands.iter().zip(group_targets.iter()) {
                    assignment[ci] = Some(ti);
                }
                continue;
            }
            let mut taken: HashSet<usize> = HashSet::new();
            for &ci in &cands {
                let rect = &rendered.charts[ci];
                let hits: Vec<usize> = group_targets
                    .iter()
                    .copied()
                    .filter(|ti| !taken.contains(ti) && compatible_rect(rect, &targets[*ti]))
                    .collect();
                if hits.len() == 1 {
                    assignment[ci] = Some(hits[0]);
                    taken.insert(hits[0]);
                }
            }
        }
    }

    for (ci, hit) in assignment.into_iter().enumerate() {
        if let Some(ti) = hit {
            push_chart_layout_item(out, &targets[ti], rendered.charts[ci]);
        }
    }
}

/// Builds the selectable control layout for one page from its raw v1 layer tree.
#[derive(Debug, Clone, Copy)]
struct MathRun {
    x: f64,
    y: f64,
    w: f64,
    fs: f64,
}

fn collect_math_runs(tree: &Value) -> Vec<MathRun> {
    let mut runs = Vec::new();
    let Some(layers) = tree.get("layers").and_then(Value::as_array) else {
        return runs;
    };
    for layer in layers {
        let Some(ops) = layer.get("ops").and_then(Value::as_array) else {
            continue;
        };
        for op in ops {
            if op.get("op").and_then(Value::as_str) != Some("textRun") {
                continue;
            }
            let family = op.get("font_family").and_then(Value::as_str).unwrap_or("");
            if !family.contains("Latin Modern Math") {
                continue;
            }
            let (Some(x), Some(y)) = (finite(op.get("x")), finite(op.get("y"))) else {
                continue;
            };
            let w = finite(op.get("width_px")).unwrap_or(0.0).max(0.0);
            let fs = finite(op.get("font_size_px")).unwrap_or(12.0).max(6.0);
            runs.push(MathRun { x, y, w, fs });
        }
    }
    runs
}

fn take_equation_box(
    runs: &[MathRun],
    cursor: &mut usize,
    expected_w: f64,
) -> Option<(f64, f64, f64, f64)> {
    if *cursor >= runs.len() {
        return None;
    }
    let start = runs[*cursor];
    let mut min_x = start.x;
    let mut max_right = start.x + start.w;
    let mut max_baseline = start.y;
    let mut min_top = start.y - start.fs * 0.8;
    let mut max_fs = start.fs;
    let limit = start.x + expected_w.max(12.0) + 6.0;
    let mut idx = *cursor;
    while idx < runs.len() {
        let run = runs[idx];
        if idx > *cursor {
            if run.x < start.x - 1.0 || run.x > limit {
                break;
            }
            if run.y - max_baseline > max_fs * 0.9 {
                break;
            }
        }
        min_x = min_x.min(run.x);
        max_right = max_right.max(run.x + run.w);
        max_baseline = max_baseline.max(run.y);
        min_top = min_top.min(run.y - run.fs * 0.8);
        max_fs = max_fs.max(run.fs);
        idx += 1;
    }
    *cursor = idx;
    let height = (max_baseline - min_top + max_fs * 0.25).max(8.0);
    let width = (max_right - min_x).max(4.0);
    Some((min_x, min_top, width, height))
}

#[allow(
    clippy::too_many_arguments,
    reason = "equation layout emission threads the page context"
)]
struct CellEquationEntry<'a> {
    path: Vec<HwpCellPathEntry>,
    eq_ord: usize,
    eq: &'a crate::hwp_engine::rhwp_compat::model::EquationObject,
}

fn walk_cell_equations<'a>(
    paragraph: &'a Paragraph,
    base_path: &mut Vec<HwpCellPathEntry>,
    out: &mut Vec<CellEquationEntry<'a>>,
) {
    let mut eq_ord = 0usize;
    let mut table_ord = 0usize;
    for run in &paragraph.runs {
        match &run.control {
            Some(InlineControl::Equation(eq)) => {
                out.push(CellEquationEntry {
                    path: base_path.clone(),
                    eq_ord,
                    eq,
                });
                eq_ord += 1;
            }
            Some(InlineControl::Table(tbl)) => {
                let ci = table_ord;
                table_ord += 1;
                let cols = usize::from(tbl.col_count.max(1));
                for (row_index, row) in tbl.rows.iter().enumerate() {
                    for cell in &row.cells {
                        let cell_index = row_index * cols + usize::from(cell.col);
                        for (cp_index, cp) in cell.paragraphs.iter().enumerate() {
                            base_path.push(HwpCellPathEntry {
                                control_idx: ci,
                                cell_idx: cell_index,
                                cell_para_idx: cp_index,
                            });
                            walk_cell_equations(cp, base_path, out);
                            base_path.pop();
                        }
                    }
                }
            }
            _ => {}
        }
    }
}

#[allow(
    clippy::too_many_arguments,
    reason = "cell equation layout emission threads the page context"
)]
fn append_cell_equation_items(
    session: &EditorSession,
    table: &crate::hwp_engine::rhwp_compat::model::Table,
    table_index: usize,
    sec: usize,
    para: usize,
    page_index: usize,
    math_runs: &[MathRun],
    eq_cache: &mut EquationCache,
    out: &mut Vec<HwpControlLayoutItem>,
) {
    let Ok(raw) = session.get_table_cell_bboxes_json(sec, para, table_index) else {
        return;
    };
    let Ok(Value::Array(boxes)) = serde_json::from_str::<Value>(&raw) else {
        return;
    };
    let cols = usize::from(table.col_count.max(1));
    let mm_to_px = 96.0 / 25.4;
    for bbox in boxes {
        let Some(box_page) = bbox.get("page_index").and_then(Value::as_u64) else {
            continue;
        };
        if box_page as usize != page_index {
            continue;
        }
        let (Some(row), Some(col)) = (
            bbox.get("row").and_then(Value::as_u64).map(|v| v as usize),
            bbox.get("col").and_then(Value::as_u64).map(|v| v as usize),
        ) else {
            continue;
        };
        let (Some(x_mm), Some(y_mm), Some(w_mm), Some(h_mm)) = (
            finite(bbox.get("x_mm")),
            finite(bbox.get("y_mm")),
            finite(bbox.get("width_mm")),
            finite(bbox.get("height_mm")),
        ) else {
            continue;
        };
        let rect = Anchor {
            x: x_mm * mm_to_px,
            y: y_mm * mm_to_px,
            w: w_mm * mm_to_px,
            h: h_mm * mm_to_px,
        };
        let Some(cell) = table.cell(row, col) else {
            continue;
        };
        let outer_cell_index = row.saturating_mul(cols).saturating_add(col);
        let mut equations = Vec::new();
        for (cell_para_index, cell_para) in cell.paragraphs.iter().enumerate() {
            let mut path = vec![HwpCellPathEntry {
                control_idx: table_index,
                cell_idx: outer_cell_index,
                cell_para_idx: cell_para_index,
            }];
            walk_cell_equations(cell_para, &mut path, &mut equations);
        }
        if equations.is_empty() {
            continue;
        }
        let cell_runs: Vec<MathRun> = math_runs
            .iter()
            .copied()
            .filter(|run| {
                run.x >= rect.x - 2.0
                    && run.x <= rect.x + rect.w + 2.0
                    && run.y >= rect.y - 2.0
                    && run.y <= rect.y + rect.h + 2.0
            })
            .collect();
        if cell_runs.is_empty() {
            continue;
        }
        let mut cursor = 0usize;
        for entry in equations {
            let (expected_w, _) = eq_cache.size(
                &entry.eq.script,
                entry.eq.base_size.raw(),
                entry.eq.color.to_hwp_bgr(),
            );
            let Some((x, y, w, h)) = take_equation_box(&cell_runs, &mut cursor, expected_w) else {
                continue;
            };
            let last = entry.path.last();
            let mut stable_index = vec![sec, para, table_index];
            for step in &entry.path {
                stable_index.push(step.control_idx);
                stable_index.push(step.cell_idx);
                stable_index.push(step.cell_para_idx);
            }
            stable_index.push(entry.eq_ord);
            out.push(HwpControlLayoutItem {
                kind: "equation",
                object_kind: Some("equation"),
                x,
                y,
                w,
                h,
                sec_idx: Some(sec),
                para_idx: Some(para),
                control_idx: Some(entry.eq_ord),
                x1: None,
                y1: None,
                x2: None,
                y2: None,
                plane: 2,
                z_order: 0,
                stable_index,
                wrap: None,
                missing: None,
                cell_idx: last.map(|s| s.cell_idx),
                cell_para_idx: last.map(|s| s.cell_para_idx),
                outer_table_control_idx: Some(table_index),
                cell_path: Some(entry.path),
                note_ref: None,
                header_footer: None,
                chart_container: None,
            });
        }
    }
}

fn active_header_footer_index(
    list: &[crate::hwp_engine::rhwp_compat::model::HeaderFooter],
    page_index_0_based: usize,
) -> Option<usize> {
    let page_num = page_index_0_based + 1;
    let specific = if page_num.is_multiple_of(2) {
        ApplyPageTarget::Even
    } else {
        ApplyPageTarget::Odd
    };
    list.iter()
        .enumerate()
        .rev()
        .find(|(_, hf)| hf.target == specific)
        .or_else(|| {
            list.iter()
                .enumerate()
                .rev()
                .find(|(_, hf)| hf.target == ApplyPageTarget::Both)
        })
        .map(|(idx, _)| idx)
}

#[allow(
    clippy::too_many_arguments,
    reason = "header/footer layout emission threads the page context"
)]
fn append_header_footer_equation_items(
    doc: &Document,
    sec: usize,
    page_index: usize,
    math_runs: &[MathRun],
    eq_cache: &mut EquationCache,
    out: &mut Vec<HwpControlLayoutItem>,
) {
    let Some(section) = doc.sections.get(sec) else {
        return;
    };
    let page_def = &section.page_def;
    let content_x0 = page_def.margins.left.to_px();
    let content_w = page_def.content_width().to_px();
    let page_h = page_def.effective_height().to_px();
    let header_band = (page_def.margins.top.to_px(), page_def.content_top().to_px());
    let footer_band = (
        page_def.content_bottom().to_px(),
        page_h - page_def.margins.bottom.to_px(),
    );
    for (is_footer, (list, band)) in [
        (false, (&section.headers, header_band)),
        (true, (&section.footers, footer_band)),
    ] {
        let Some(def_index) = active_header_footer_index(list, page_index) else {
            continue;
        };
        let hf = &list[def_index];
        let mut equations = Vec::new();
        for (inner_para_index, paragraph) in hf.paragraphs.iter().enumerate() {
            let mut eq_ord = 0usize;
            for run in &paragraph.runs {
                if let Some(InlineControl::Equation(eq)) = &run.control {
                    equations.push((inner_para_index, eq_ord, eq));
                    eq_ord += 1;
                }
            }
        }
        if equations.is_empty() {
            continue;
        }
        let band_runs: Vec<MathRun> = math_runs
            .iter()
            .copied()
            .filter(|run| {
                run.x >= content_x0 - 2.0
                    && run.x <= content_x0 + content_w + 2.0
                    && run.y >= band.0 - 4.0
                    && run.y <= band.1 + 4.0
            })
            .collect();
        if band_runs.is_empty() {
            continue;
        }
        let mut cursor = 0usize;
        for (inner_para_index, eq_ord, eq) in equations {
            let (expected_w, _) =
                eq_cache.size(&eq.script, eq.base_size.raw(), eq.color.to_hwp_bgr());
            let Some((x, y, w, h)) = take_equation_box(&band_runs, &mut cursor, expected_w) else {
                continue;
            };
            out.push(HwpControlLayoutItem {
                kind: "equation",
                object_kind: Some("equation"),
                x,
                y,
                w,
                h,
                sec_idx: Some(sec),
                para_idx: Some(inner_para_index),
                control_idx: Some(eq_ord),
                x1: None,
                y1: None,
                x2: None,
                y2: None,
                plane: 2,
                z_order: 0,
                stable_index: vec![
                    sec,
                    1_000_000 + def_index,
                    inner_para_index,
                    eq_ord,
                    usize::from(is_footer),
                ],
                wrap: None,
                missing: None,
                cell_idx: None,
                cell_para_idx: None,
                outer_table_control_idx: None,
                cell_path: None,
                note_ref: None,
                header_footer: Some(HwpHeaderFooterRef {
                    kind: if is_footer { "footer" } else { "header" },
                    outer_para_idx: def_index,
                    outer_control_idx: 0,
                }),
                chart_container: None,
            });
        }
    }
}

pub(crate) fn compute_page_control_layout(
    session: &EditorSession,
    page_index: usize,
    tree: &Value,
) -> Result<Vec<HwpControlLayoutItem>, ConsorsOfficeError> {
    compute_page_control_layout_with(session, page_index, tree, None, None)
}

/// Builds the selectable control layout for one page, using the cached chart frame map and
/// note paragraph plan computed for the current document revision.
pub(crate) fn compute_page_control_layout_with(
    session: &EditorSession,
    page_index: usize,
    tree: &Value,
    chart_map: Option<&super::chart_layout::ChartLayoutMap>,
    note_plan: Option<&super::note_layout::NotePagePlan>,
) -> Result<Vec<HwpControlLayoutItem>, ConsorsOfficeError> {
    let doc = session.document();
    let (paragraph_anchors, table_anchors) = parse_debug_ops(tree);
    let rendered = parse_rendered_page(tree);
    let math_runs = collect_math_runs(tree);
    let page_section = paragraph_anchors
        .keys()
        .map(|(sec, _)| *sec)
        .min()
        .or_else(|| table_anchors.first().map(|table| table.sec))
        .unwrap_or(0);
    let mut out = Vec::new();
    let mut eq_cache = EquationCache::new();

    // Tables: exact v1 rendered boxes from the page layout items.
    for table in &table_anchors {
        let Some(table_index) = table.table_index else {
            continue;
        };
        let Some(model) = doc
            .sections
            .get(table.sec)
            .and_then(|section| section.paragraphs.get(table.para))
            .and_then(|para| para.tables().nth(table_index))
        else {
            continue;
        };
        out.push(HwpControlLayoutItem {
            kind: "table",
            object_kind: Some("table"),
            x: table.anchor.x,
            y: table.anchor.y,
            w: table.anchor.w,
            h: table.anchor.h,
            sec_idx: Some(table.sec),
            para_idx: Some(table.para),
            control_idx: Some(table_index),
            x1: None,
            y1: None,
            x2: None,
            y2: None,
            plane: plane_for_wrap(model.wrap_mode),
            z_order: 0,
            stable_index: vec![table.sec, table.para, table_index],
            wrap: Some(wrap_name(model.wrap_mode)),
            missing: None,
            cell_idx: None,
            cell_para_idx: None,
            outer_table_control_idx: None,
            cell_path: None,
            note_ref: None,
            header_footer: None,
            chart_container: None,
        });
        append_cell_equation_items(
            session,
            model,
            table_index,
            table.sec,
            table.para,
            page_index,
            &math_runs,
            &mut eq_cache,
            &mut out,
        );
    }

    // Paragraph controls are emitted in document order; `debugOps` only cover this page, so only
    // paragraphs anchored on this page are processed.
    let mut anchored: Vec<((usize, usize), Anchor)> = paragraph_anchors
        .iter()
        .map(|(&position, &anchor)| (position, anchor))
        .collect();
    anchored.sort_by_key(|((sec, para), _)| (*sec, *para));
    let mut visited: HashSet<(usize, usize)> = HashSet::new();
    for ((sec, para), anchor) in anchored {
        if !visited.insert((sec, para)) {
            continue;
        }
        emit_paragraph_controls(
            session,
            doc,
            sec,
            para,
            &anchor,
            page_index,
            &mut eq_cache,
            &rendered,
            &mut out,
        );
    }
    append_header_footer_equation_items(
        doc,
        page_section,
        page_index,
        &math_runs,
        &mut eq_cache,
        &mut out,
    );
    let shape_boxes: Vec<ShapeBox> = out
        .iter()
        .filter_map(|item| {
            if item.kind != "shape" || item.cell_path.is_some() || item.header_footer.is_some() {
                return None;
            }
            let sec = item.sec_idx?;
            let para = item.para_idx?;
            Some(ShapeBox {
                key: GroupKey::Textbox(sec, para),
                anchor: Anchor {
                    x: item.x,
                    y: item.y,
                    w: item.w,
                    h: item.h,
                },
            })
        })
        .collect();
    let table_boxes: Vec<(GroupKey, Anchor)> = table_anchors
        .iter()
        .filter_map(|table| {
            let table_index = table.table_index?;
            Some((
                GroupKey::Table(table.sec, table.para, table_index),
                table.anchor,
            ))
        })
        .collect();
    emit_rendered_chart_controls(
        doc,
        page_index,
        tree,
        &rendered,
        &paragraph_anchors,
        &shape_boxes,
        &table_boxes,
        chart_map,
        &mut out,
    );
    super::nested_controls::emit_nested_control_items(
        session, doc, page_index, tree, &rendered, &mut out,
    );
    if let Some(plan) = note_plan {
        out.extend(plan.controls.iter().cloned());
    } else {
        for entry in note_equation_boxes(tree) {
            let Some(note) = entry.get("noteRef").cloned().and_then(|value| {
                serde_json::from_value::<crate::hwp_engine::session::HwpNoteRef>(value).ok()
            }) else {
                continue;
            };
            let (Some(x), Some(y), Some(w), Some(h)) = (
                finite(entry.get("x")),
                finite(entry.get("y")),
                finite(entry.get("w")),
                finite(entry.get("h")),
            ) else {
                continue;
            };
            let kind = if note.kind == "endnote" {
                "endnote"
            } else {
                "footnote"
            };
            out.push(HwpControlLayoutItem {
                kind: "equation",
                object_kind: Some("equation"),
                x,
                y,
                w: w.max(4.0),
                h: h.max(4.0),
                sec_idx: Some(note.section_idx),
                para_idx: Some(note.para_idx),
                control_idx: Some(note.control_idx),
                x1: None,
                y1: None,
                x2: None,
                y2: None,
                plane: 2,
                z_order: 0,
                stable_index: vec![
                    note.section_idx,
                    1_000_001 + note.control_idx,
                    note.note_para_idx,
                    note.inner_control_idx,
                ],
                wrap: None,
                missing: None,
                cell_idx: None,
                cell_para_idx: None,
                outer_table_control_idx: None,
                cell_path: None,
                note_ref: Some(HwpNoteControlRef {
                    kind,
                    section_idx: note.section_idx,
                    para_idx: note.para_idx,
                    control_idx: note.control_idx,
                    note_para_idx: note.note_para_idx,
                    inner_control_idx: note.inner_control_idx,
                    object_type: None,
                }),
                header_footer: None,
                chart_container: None,
            });
        }
    }
    Ok(out)
}
