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

use hwp2x::model::{
    Alignment, Document, InlineControl, LineSpacingKind, Paragraph, ShapeKind, TextBoxObject,
    TextWrapMode,
};
use hwp2x::EditorSession;
use serde::Serialize;
use serde_json::Value;

use crate::hwp_engine::session::render_equation_preview_svg;
use crate::ConsorsOfficeError;

/// One selectable object rectangle on a page in page CSS pixels.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HwpControlLayoutItem {
    #[serde(rename = "type")]
    pub kind: &'static str,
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
}

#[derive(Debug, Clone, Copy)]
struct Anchor {
    x: f64,
    y: f64,
    w: f64,
    h: f64,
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

/// Rendered v1 page evidence used only where the public model cannot give the exact box.
#[derive(Debug, Default)]
struct RenderedPage {
    /// Closed `strokePath` rectangles (text box borders, shapes) in absolute page coordinates.
    rects: Vec<Anchor>,
    /// `textRun` insertion points, used to tell a text box border from an empty shape outline.
    text_points: Vec<(f64, f64)>,
    /// Math glyph runs (`Latin Modern Math`) as `(x, baseline_y, width)`.
    math_glyphs: Vec<(f64, f64, f64)>,
}

fn parse_rendered_page(tree: &Value) -> RenderedPage {
    let mut page = RenderedPage::default();
    let Some(layers) = tree.get("layers").and_then(Value::as_array) else {
        return page;
    };
    for layer in layers {
        let Some(ops) = layer.get("ops").and_then(Value::as_array) else {
            continue;
        };
        for op in ops {
            match op.get("op").and_then(Value::as_str) {
                Some("textRun") => {
                    let Some(x) = finite(op.get("x")) else {
                        continue;
                    };
                    let Some(y) = finite(op.get("y")) else {
                        continue;
                    };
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
                Some("strokePath") => {
                    let Some(cmds) = op.get("cmds").and_then(Value::as_array) else {
                        continue;
                    };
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
                    if min_x.is_finite() && min_y.is_finite() && max_x > min_x && max_y > min_y {
                        page.rects.push(Anchor {
                            x: min_x,
                            y: min_y,
                            w: max_x - min_x,
                            h: max_y - min_y,
                        });
                    }
                }
                _ => {}
            }
        }
    }
    page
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

fn compute_line_height_compat(font_size_px: f64, ps: &hwp2x::model::ParaShape) -> f64 {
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
    let line_h = compute_line_height_compat(max_fs, &ps);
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
    control_idx: usize,
    wrap: Option<&'static str>,
    plane: i32,
    placement: Placement,
    line: Option<[(f64, f64); 2]>,
    missing: Option<bool>,
    /// Non-empty block equations only emit on the page fragment whose v1 tree drew their glyphs.
    require_glyph: bool,
}

fn map_line_points(
    points: &[(hwp2x::HwpUnit, hwp2x::HwpUnit)],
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
                        control_idx: idx,
                        wrap: None,
                        plane: 2,
                        placement,
                        line: None,
                        missing: None,
                        require_glyph: false,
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
                    control_idx: idx,
                    wrap: Some(wrap),
                    plane,
                    placement,
                    line: None,
                    missing: Some(!has_bin_item(doc, pic.bin_item_id)),
                    require_glyph: false,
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
                    control_idx: idx,
                    wrap: Some(wrap),
                    plane,
                    placement,
                    line: None,
                    missing: None,
                    require_glyph: false,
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
                    control_idx: idx,
                    wrap: Some(wrap),
                    plane,
                    placement,
                    line,
                    missing: None,
                    require_glyph: false,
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
        let (x1, y1, x2, y2) = match item.line {
            Some([(ax, ay), (bx, by)]) => (Some(x + ax), Some(y + ay), Some(x + bx), Some(y + by)),
            None => (None, None, None, None),
        };
        out.push(HwpControlLayoutItem {
            kind: item.kind,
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
        });
    }
}

/// Builds the selectable control layout for one page from its v1 layer tree.
pub(crate) fn compute_page_control_layout(
    session: &EditorSession,
    page_index: usize,
    tree: &Value,
) -> Result<Vec<HwpControlLayoutItem>, ConsorsOfficeError> {
    let doc = session.document();
    let (paragraph_anchors, table_anchors) = parse_debug_ops(tree);
    let rendered = parse_rendered_page(tree);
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
        });
    }

    // Paragraph controls are emitted in document order; `debugOps` only cover this page, so only
    // paragraphs anchored on this page are processed.
    let mut anchored: Vec<((usize, usize), Anchor)> = paragraph_anchors.into_iter().collect();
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
    Ok(out)
}
