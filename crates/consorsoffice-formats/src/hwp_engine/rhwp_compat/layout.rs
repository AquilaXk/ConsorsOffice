//! Deterministic page layout, v1 `PageLayerTree` JSON generation, caret geometry,
//! and table cell bounding-box extraction for the `rhwp`-backed HWP engine.

use std::collections::HashMap;

use base64::Engine as _;
use serde_json::{json, Value};

use super::model::{
    format_number_by_code, Alignment, ApplyPageTarget, BorderLineStyle, CharShape, ChartKind,
    ChartObject, DocInfo, Document, EquationObject, HeadingKind, InlineControl, LineSpacingKind,
    ParaShape, Paragraph, PictureObject, ShapeKind, ShapeObject, Table, TextBoxObject,
    TextWrapMode, UnderlineKind,
};
use super::paint::{PaintDocument, RenderProfile};
use super::units::{ColorRef, HwpUnit};
use crate::hwp_engine::paint_bridge::paint_document_from_trees;

const PX_TO_MM: f64 = 25.4 / 96.0;
const NOTE_LABEL_FONT_PX: f64 = 10.0;
const NOTE_LABEL_STEP_PX: f64 = 16.0;
const NOTE_LABEL_BASELINE_PX: f64 = 10.0;

#[derive(Debug, Clone)]
pub struct CaretSpot {
    pub page_idx: usize,
    pub x: f64,
    pub y: f64,
    pub height: f64,
}

#[derive(Debug, Clone)]
pub struct TableCellBbox {
    pub page_index: usize,
    pub row: usize,
    pub col: usize,
    pub x_mm: f64,
    pub y_mm: f64,
    pub width_mm: f64,
    pub height_mm: f64,
}

#[derive(Debug, Clone)]
pub struct LaidOutPage {
    pub page_index: usize,
    pub section_index: usize,
    pub width_px: f64,
    pub height_px: f64,
    pub background_ops: Vec<Value>,
    pub behind_ops: Vec<Value>,
    pub body_ops: Vec<Value>,
    pub front_ops: Vec<Value>,
    pub debug_ops: Vec<Value>,
}

impl LaidOutPage {
    pub fn to_v1_tree_value(&self, revision: u64) -> Value {
        json!({
            "schemaVersion": 1,
            "revision": revision,
            "pageIndex": self.page_index,
            "widthPx": self.width_px,
            "heightPx": self.height_px,
            "layers": [
                { "plane": "background", "ops": self.background_ops },
                { "plane": "behindText", "ops": self.behind_ops },
                { "plane": "body", "ops": self.body_ops },
                { "plane": "inFrontOfText", "ops": self.front_ops },
            ],
            "debugOps": self.debug_ops,
        })
    }
}

#[derive(Debug, Clone, Default)]
pub struct DocumentLayout {
    pub pages: Vec<LaidOutPage>,
    pub carets: HashMap<(usize, usize, usize), CaretSpot>,
    pub para_anchors: HashMap<(usize, usize), CaretSpot>,
    pub table_bboxes: HashMap<(usize, usize, usize), Vec<TableCellBbox>>,
}

fn color_val(c: ColorRef) -> Value {
    json!({ "r": c.r, "g": c.g, "b": c.b, "a": 255 })
}

fn color_rgba(r: u8, g: u8, b: u8, a: u8) -> Value {
    json!({ "r": r, "g": g, "b": b, "a": a })
}

fn resolve_char_shape(doc_info: &DocInfo, id: u16) -> CharShape {
    doc_info
        .char_shapes
        .get(usize::from(id))
        .or_else(|| doc_info.char_shapes.first())
        .cloned()
        .unwrap_or_default()
}

fn resolve_para_shape(doc_info: &DocInfo, id: u16) -> ParaShape {
    doc_info
        .para_shapes
        .get(usize::from(id))
        .or_else(|| doc_info.para_shapes.first())
        .cloned()
        .unwrap_or_default()
}

fn resolve_font_name(doc_info: &DocInfo, cs: &CharShape) -> String {
    let fid = usize::from(cs.font_ids[0]);
    doc_info
        .fonts
        .get(fid)
        .or_else(|| doc_info.fonts.first())
        .map(|f| f.name.clone())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "Noto Serif KR".to_string())
}

fn char_width_px(ch: char, font_size_px: f64) -> f64 {
    let em = match ch {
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
    };
    em * font_size_px
}

fn measure_text_px(text: &str, font_size_px: f64) -> f64 {
    text.chars().map(|ch| char_width_px(ch, font_size_px)).sum()
}

fn compute_line_height(font_size_px: f64, ps: &ParaShape) -> f64 {
    let base = font_size_px.max(6.0);
    match ps.line_spacing_kind {
        LineSpacingKind::Percent => base * (f64::from(ps.line_spacing_value.max(50)) / 100.0),
        LineSpacingKind::Fixed => HwpUnit(ps.line_spacing_value).to_px().max(4.0),
        LineSpacingKind::BetweenLines => base + HwpUnit(ps.line_spacing_value).to_px().max(0.0),
        LineSpacingKind::AtLeast => HwpUnit(ps.line_spacing_value).to_px().max(base),
    }
}

fn mime_for_ext(ext: &str, data: &[u8]) -> &'static str {
    if data.starts_with(b"\x89PNG\r\n\x1a\n") {
        return "image/png";
    }
    if data.starts_with(&[0xFF, 0xD8, 0xFF]) {
        return "image/jpeg";
    }
    if data.starts_with(b"GIF8") {
        return "image/gif";
    }
    if data.len() >= 12 && &data[..4] == b"RIFF" && &data[8..12] == b"WEBP" {
        return "image/webp";
    }
    if data.starts_with(b"BM") {
        return "image/bmp";
    }
    match ext.to_ascii_lowercase().as_str() {
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "bmp" => "image/bmp",
        _ => "image/png",
    }
}

fn border_style_name(kind: BorderLineStyle) -> &'static str {
    match kind {
        BorderLineStyle::None => "None",
        BorderLineStyle::Solid => "Solid",
        BorderLineStyle::Dash => "Dash",
        BorderLineStyle::Dot => "Dot",
        BorderLineStyle::DashDot => "DashDot",
        BorderLineStyle::DashDotDot => "DashDotDot",
        BorderLineStyle::LongDash => "LongDash",
        BorderLineStyle::CircleDot => "CircleDot",
        BorderLineStyle::DoubleSlim => "DoubleSlim",
        BorderLineStyle::SlimThick => "SlimThick",
        BorderLineStyle::ThickSlim => "ThickSlim",
        BorderLineStyle::SlimThickSlim => "SlimThickSlim",
        BorderLineStyle::Wave => "Wave",
        BorderLineStyle::DoubleWave => "DoubleWave",
        BorderLineStyle::Thick3D => "Thick3D",
        BorderLineStyle::Thick3DReverse => "Thick3DReverse",
        BorderLineStyle::Slim3D => "Slim3D",
        BorderLineStyle::Slim3DReverse => "Slim3DReverse",
    }
}

fn plane_target_ops(page: &mut LaidOutPage, wrap: TextWrapMode) -> &mut Vec<Value> {
    match wrap {
        TextWrapMode::BehindText => &mut page.behind_ops,
        TextWrapMode::InFrontOfText => &mut page.front_ops,
        _ => &mut page.body_ops,
    }
}

fn rect_stroke_path(
    x: f64,
    y: f64,
    w: f64,
    h: f64,
    width: f64,
    color: Value,
    style: &str,
) -> Value {
    json!({
        "op": "strokePath",
        "cmds": [
            { "c": "moveTo", "x": x, "y": y },
            { "c": "lineTo", "x": x + w, "y": y },
            { "c": "lineTo", "x": x + w, "y": y + h },
            { "c": "lineTo", "x": x, "y": y + h },
            { "c": "close" },
        ],
        "width": width,
        "color": color,
        "style": style,
    })
}

fn render_chart_ops(chart: &ChartObject, x: f64, y: f64, w: f64, h: f64, ops: &mut Vec<Value>) {
    // Match chart_layout.rs contract: charts with neither series nor title emit zero ops.
    if chart.series.is_empty() && chart.title.trim().is_empty() {
        return;
    }
    let w = w.max(24.0);
    let h = h.max(20.0);
    ops.push(json!({
        "op": "fillRect",
        "x": x, "y": y, "width": w, "height": h,
        "color": color_rgba(255, 255, 255, 255),
    }));
    ops.push(rect_stroke_path(
        x,
        y,
        w,
        h,
        1.0,
        color_rgba(134, 134, 134, 255),
        "Solid",
    ));

    let mut plot_top = y + 10.0;
    if !chart.title.trim().is_empty() {
        let title_px = 12.0;
        let tw = measure_text_px(&chart.title, title_px);
        let tx = x + ((w - tw) * 0.5).max(8.0);
        ops.push(json!({
            "op": "textRun",
            "x": tx,
            "y": y + 18.0,
            "text": chart.title,
            "font_family": "Noto Sans KR",
            "font_size_px": title_px,
            "bold": true,
            "italic": false,
            "underline": false,
            "strikeout": false,
            "color": color_rgba(30, 41, 59, 255),
            "width_px": tw,
        }));
        plot_top = y + 28.0;
    }

    if chart.series.is_empty() {
        return;
    }

    let palette: [(u8, u8, u8); 6] = [
        (59, 130, 246),
        (239, 68, 68),
        (16, 185, 129),
        (245, 158, 11),
        (139, 92, 246),
        (236, 72, 153),
    ];

    let plot_left = x + 30.0;
    let plot_right = (x + w - 12.0).max(plot_left + 10.0);
    let plot_bottom = (y + h - 22.0).max(plot_top + 10.0);
    let plot_w = plot_right - plot_left;
    let plot_h = plot_bottom - plot_top;

    let max_val = chart
        .series
        .iter()
        .flat_map(|s| s.values.iter().copied())
        .filter(|v| v.is_finite())
        .fold(0.0_f64, f64::max)
        .max(1.0);

    match chart.kind {
        ChartKind::Pie => {
            let cx = x + w * 0.5;
            let cy = plot_top + plot_h * 0.5;
            let r = (plot_w.min(plot_h) * 0.42).max(6.0);
            let vals = &chart.series[0].values;
            let total: f64 = vals.iter().copied().filter(|v| *v > 0.0).sum();
            if total > 0.0 {
                let mut angle = -std::f64::consts::FRAC_PI_2;
                for (idx, &v) in vals.iter().enumerate() {
                    if v <= 0.0 {
                        continue;
                    }
                    let sweep = (v / total) * std::f64::consts::TAU;
                    let steps = 16usize;
                    let mut cmds = vec![json!({ "c": "moveTo", "x": cx, "y": cy })];
                    for s in 0..=steps {
                        let a = angle + sweep * (s as f64 / steps as f64);
                        cmds.push(json!({
                            "c": "lineTo",
                            "x": cx + r * a.cos(),
                            "y": cy + r * a.sin(),
                        }));
                    }
                    cmds.push(json!({ "c": "close" }));
                    let (cr, cg, cb) = palette[idx % palette.len()];
                    ops.push(json!({
                        "op": "fillPath",
                        "cmds": cmds,
                        "color": color_rgba(cr, cg, cb, 255),
                    }));
                    angle += sweep;
                }
            }
        }
        ChartKind::Line => {
            ops.push(json!({
                "op": "strokeLine",
                "x1": plot_left, "y1": plot_bottom, "x2": plot_right, "y2": plot_bottom,
                "width": 1.0, "color": color_rgba(148, 163, 184, 255), "style": "Solid",
            }));
            for (s_idx, series) in chart.series.iter().enumerate() {
                let (cr, cg, cb) = series
                    .color
                    .map(|c| (c.r, c.g, c.b))
                    .unwrap_or(palette[s_idx % palette.len()]);
                let n = series.values.len();
                if n == 0 {
                    continue;
                }
                let mut prev: Option<(f64, f64)> = None;
                for (i, &val) in series.values.iter().enumerate() {
                    let frac_x = if n <= 1 {
                        0.5
                    } else {
                        i as f64 / (n - 1) as f64
                    };
                    let px = plot_left + frac_x * plot_w;
                    let py = plot_bottom - ((val.max(0.0) / max_val) * plot_h);
                    if let Some((lx, ly)) = prev {
                        ops.push(json!({
                            "op": "strokeLine",
                            "x1": lx, "y1": ly, "x2": px, "y2": py,
                            "width": 2.0, "color": color_rgba(cr, cg, cb, 255), "style": "Solid",
                        }));
                    }
                    prev = Some((px, py));
                }
            }
        }
        ChartKind::Column | ChartKind::Bar => {
            ops.push(json!({
                "op": "strokeLine",
                "x1": plot_left, "y1": plot_bottom, "x2": plot_right, "y2": plot_bottom,
                "width": 1.0, "color": color_rgba(148, 163, 184, 255), "style": "Solid",
            }));
            let cat_count = chart
                .categories
                .len()
                .max(
                    chart
                        .series
                        .iter()
                        .map(|s| s.values.len())
                        .max()
                        .unwrap_or(0),
                )
                .max(1);
            let s_count = chart.series.len().max(1);
            let group_span = if chart.kind == ChartKind::Bar {
                plot_h / cat_count as f64
            } else {
                plot_w / cat_count as f64
            };
            let bar_thick = ((group_span * 0.72) / s_count as f64).max(2.0);
            for (s_idx, series) in chart.series.iter().enumerate() {
                let (cr, cg, cb) = series
                    .color
                    .map(|c| (c.r, c.g, c.b))
                    .unwrap_or(palette[s_idx % palette.len()]);
                for (c_idx, &val) in series.values.iter().enumerate() {
                    let frac = (val.max(0.0) / max_val).min(1.0);
                    if chart.kind == ChartKind::Bar {
                        let by = plot_top
                            + c_idx as f64 * group_span
                            + group_span * 0.14
                            + s_idx as f64 * bar_thick;
                        let bw = (frac * plot_w).max(1.0);
                        ops.push(json!({
                            "op": "fillRect",
                            "x": plot_left, "y": by, "width": bw, "height": bar_thick,
                            "color": color_rgba(cr, cg, cb, 255),
                        }));
                    } else {
                        let bx = plot_left
                            + c_idx as f64 * group_span
                            + group_span * 0.14
                            + s_idx as f64 * bar_thick;
                        let bh = (frac * plot_h).max(1.0);
                        ops.push(json!({
                            "op": "fillRect",
                            "x": bx, "y": plot_bottom - bh, "width": bar_thick, "height": bh,
                            "color": color_rgba(cr, cg, cb, 255),
                        }));
                    }
                }
            }
            for (c_idx, cat) in chart.categories.iter().enumerate() {
                let cx = plot_left + (c_idx as f64 + 0.5) * (plot_w / cat_count as f64);
                let lw = measure_text_px(cat, 9.0);
                ops.push(json!({
                    "op": "textRun",
                    "x": (cx - lw * 0.5).max(plot_left),
                    "y": plot_bottom + 12.0,
                    "text": cat,
                    "font_family": "Noto Sans KR",
                    "font_size_px": 9.0,
                    "bold": false,
                    "italic": false,
                    "underline": false,
                    "strikeout": false,
                    "color": color_rgba(71, 85, 105, 255),
                    "width_px": lw,
                }));
            }
        }
    }
}

fn render_picture_ops(
    doc: &Document,
    pic: &PictureObject,
    x: f64,
    y: f64,
    w: f64,
    h: f64,
    ops: &mut Vec<Value>,
) {
    if let Some(bin) = doc
        .doc_info
        .bin_data
        .iter()
        .find(|b| b.id == pic.bin_item_id)
    {
        let mime = mime_for_ext(&bin.ext, &bin.data);
        let b64 = base64::engine::general_purpose::STANDARD.encode(&bin.data);
        ops.push(json!({
            "op": "drawImage",
            "x": x, "y": y, "width": w, "height": h,
            "mime": mime,
            "data_base64": b64,
        }));
    } else {
        ops.push(json!({
            "op": "fillRect",
            "x": x, "y": y, "width": w, "height": h,
            "color": color_rgba(241, 245, 249, 255),
        }));
        ops.push(rect_stroke_path(
            x,
            y,
            w,
            h,
            1.0,
            color_rgba(148, 163, 184, 255),
            "Solid",
        ));
    }
}

fn render_shape_ops(
    doc: &Document,
    sh: &ShapeObject,
    rect: [f64; 4],
    ops: &mut Vec<Value>,
    depth: usize,
) {
    if depth > 6 {
        return;
    }
    let [x, y, w, h] = rect;
    let sw = sh.stroke_width.to_px().max(0.75);
    match sh.kind {
        ShapeKind::Ellipse => {
            let fill = sh.fill_color.map(color_val).unwrap_or(Value::Null);
            ops.push(json!({
                "op": "drawEllipse",
                "cx": x + w * 0.5,
                "cy": y + h * 0.5,
                "rx": w * 0.5,
                "ry": h * 0.5,
                "fill": fill,
                "stroke": color_val(sh.stroke_color),
                "stroke_width": sw,
                "style": "Solid",
            }));
        }
        ShapeKind::Line => {
            let (x1, y1, x2, y2) = if sh.points.len() >= 2 {
                let mut min_x = f64::INFINITY;
                let mut max_x = f64::NEG_INFINITY;
                let mut min_y = f64::INFINITY;
                let mut max_y = f64::NEG_INFINITY;
                for &(px_u, py_u) in &sh.points {
                    min_x = min_x.min(px_u.to_px());
                    max_x = max_x.max(px_u.to_px());
                    min_y = min_y.min(py_u.to_px());
                    max_y = max_y.max(py_u.to_px());
                }
                let span_x = (max_x - min_x).abs();
                let span_y = (max_y - min_y).abs();
                let sx = if span_x > 1e-3 { w / span_x } else { 0.0 };
                let sy = if span_y > 1e-3 { h / span_y } else { 0.0 };
                let p0 = sh.points[0];
                let p1 = sh.points[sh.points.len() - 1];
                (
                    x + (p0.0.to_px() - min_x) * sx,
                    y + (p0.1.to_px() - min_y) * sy,
                    x + (p1.0.to_px() - min_x) * sx,
                    y + (p1.1.to_px() - min_y) * sy,
                )
            } else {
                (x, y + h * 0.5, x + w, y + h * 0.5)
            };
            ops.push(json!({
                "op": "strokeLine",
                "x1": x1, "y1": y1, "x2": x2, "y2": y2,
                "width": sw,
                "color": color_val(sh.stroke_color),
                "style": "Solid",
            }));
        }
        ShapeKind::Polygon | ShapeKind::Curve if sh.points.len() >= 2 => {
            let mut cmds = Vec::with_capacity(sh.points.len() + 1);
            for (idx, (px, py)) in sh.points.iter().enumerate() {
                cmds.push(json!({
                    "c": if idx == 0 { "moveTo" } else { "lineTo" },
                    "x": x + px.to_px(),
                    "y": y + py.to_px(),
                }));
            }
            if sh.kind == ShapeKind::Polygon {
                cmds.push(json!({ "c": "close" }));
            }
            if let Some(fc) = sh.fill_color {
                ops.push(json!({
                    "op": "fillPath",
                    "cmds": cmds,
                    "color": color_val(fc),
                }));
            }
            ops.push(json!({
                "op": "strokePath",
                "cmds": cmds,
                "width": sw,
                "color": color_val(sh.stroke_color),
                "style": "Solid",
            }));
        }
        _ => {
            if let Some(fc) = sh.fill_color {
                ops.push(json!({
                    "op": "fillRect",
                    "x": x, "y": y, "width": w, "height": h,
                    "color": color_val(fc),
                }));
            }
            ops.push(rect_stroke_path(
                x,
                y,
                w,
                h,
                sw,
                color_val(sh.stroke_color),
                "Solid",
            ));
        }
    }
    if !sh.paragraphs.is_empty() {
        render_sub_paragraphs(
            doc,
            &sh.paragraphs,
            x + 8.0,
            y + 8.0,
            (w - 16.0).max(8.0),
            ops,
            depth + 1,
        );
    }
}

fn render_textbox_ops(
    doc: &Document,
    tb: &TextBoxObject,
    x: f64,
    y: f64,
    max_w: f64,
    ops: &mut Vec<Value>,
    depth: usize,
) -> f64 {
    if depth > 6 {
        return 0.0;
    }
    let w = tb.width.to_px().max(40.0).min(max_w.max(40.0));
    let declared_h = tb.height.to_px();
    let pad = 8.0;
    let inner_w = (w - pad * 2.0).max(20.0);
    let mut text_ops = Vec::new();
    let text_h = render_sub_paragraphs(
        doc,
        &tb.paragraphs,
        x + pad,
        y + pad,
        inner_w,
        &mut text_ops,
        depth + 1,
    );
    let h = if declared_h >= 20.0 {
        declared_h
    } else {
        (text_h + pad * 2.0).max(28.0)
    };
    if let Some(bf) = doc
        .doc_info
        .border_fills
        .iter()
        .find(|b| b.id == tb.border_fill_id)
    {
        if let Some(bg) = bf.background_color {
            ops.push(json!({
                "op": "fillRect",
                "x": x, "y": y, "width": w, "height": h,
                "color": color_val(bg),
            }));
        }
    }
    ops.push(rect_stroke_path(
        x,
        y,
        w,
        h,
        1.0,
        color_rgba(0, 0, 0, 255),
        "Solid",
    ));
    ops.extend(text_ops);
    h
}

fn equation_display_size(eq: &EquationObject) -> (f64, f64, f64) {
    let fs = eq.base_size.to_px().max(10.0);
    let clamped_fs = fs.clamp(10.0, 48.0);
    let chars = eq.script.chars().count().max(2) as f64;
    let preview_w = (chars * clamped_fs * 0.62 + 12.0).clamp(24.0, 640.0);
    let preview_h = (clamped_fs * 1.46).clamp(18.0, 120.0);
    let scale = fs / clamped_fs;
    let w = ((preview_w - 4.0).max(0.0) * scale).max(12.0 * scale);
    let h = ((preview_h - 4.0).max(0.0) * scale).max(fs);
    (w, h, fs)
}

fn render_equation_ops(eq: &EquationObject, x: f64, y: f64, ops: &mut Vec<Value>) -> (f64, f64) {
    let (w, h, fs) = equation_display_size(eq);
    let tokens: Vec<&str> = eq.script.split_whitespace().collect();
    if tokens.len() <= 1 {
        ops.push(json!({
            "op": "textRun",
            "x": x,
            "y": y + fs,
            "text": eq.script,
            "font_family": "Latin Modern Math",
            "font_size_px": fs,
            "bold": false,
            "italic": true,
            "underline": false,
            "strikeout": false,
            "color": color_val(eq.color),
            "width_px": w,
        }));
    } else {
        let total_chars: usize = tokens.iter().map(|t| t.chars().count().max(1)).sum();
        let mut cx = x;
        for (idx, tok) in tokens.iter().enumerate() {
            let frac = tok.chars().count().max(1) as f64 / total_chars.max(1) as f64;
            let tw = if idx + 1 == tokens.len() {
                (x + w - cx).max(1.0)
            } else {
                (w * frac).max(1.0)
            };
            ops.push(json!({
                "op": "textRun",
                "x": cx,
                "y": y + fs,
                "text": tok,
                "font_family": "Latin Modern Math",
                "font_size_px": fs,
                "bold": false,
                "italic": true,
                "underline": false,
                "strikeout": false,
                "color": color_val(eq.color),
                "width_px": tw,
            }));
            cx += tw;
        }
    }
    (w, h)
}

#[expect(
    clippy::too_many_arguments,
    reason = "recursive table renderer carries origin, optional width cap, page index, ops buffer, bbox collector, and depth"
)]
fn render_table_ops(
    doc: &Document,
    tbl: &Table,
    origin_x: f64,
    origin_y: f64,
    max_w: Option<f64>,
    page_index: usize,
    ops: &mut Vec<Value>,
    out_bboxes: Option<&mut Vec<TableCellBbox>>,
    depth: usize,
) -> (f64, f64) {
    if depth > 6 {
        return (tbl.width.to_px().max(10.0), 16.0);
    }
    let cols = usize::from(tbl.col_count.max(1));
    let mut col_widths = vec![0.0_f64; cols];
    for row in &tbl.rows {
        for cell in &row.cells {
            if cell.col_span <= 1 {
                let c = usize::from(cell.col);
                if c < cols && cell.width.0 > 0 {
                    col_widths[c] = col_widths[c].max(cell.width.to_px());
                }
            }
        }
    }
    let fallback_col_w = (tbl.width.to_px().max(60.0)) / cols as f64;
    for w in &mut col_widths {
        if *w <= 1.0 {
            *w = fallback_col_w;
        }
    }
    let spacing = tbl.cell_spacing.to_px().max(0.0);
    let raw_total_w: f64 = col_widths.iter().sum::<f64>() + spacing * cols.saturating_sub(1) as f64;
    if let Some(mw) = max_w {
        if raw_total_w > mw && mw > 8.0 {
            let scale = mw / raw_total_w;
            for w in &mut col_widths {
                *w = (*w * scale).max(4.0);
            }
        }
    }
    let mut col_x = vec![0.0_f64; cols + 1];
    for c in 0..cols {
        col_x[c + 1] = col_x[c] + col_widths[c] + if c + 1 < cols { spacing } else { 0.0 };
    }
    let total_w = if let Some(mw) = max_w {
        col_x[cols].min(mw.max(8.0))
    } else {
        col_x[cols].max(tbl.width.to_px())
    };

    let mut row_heights: Vec<f64> = Vec::with_capacity(tbl.rows.len());
    for row in &tbl.rows {
        let mut h = 24.0_f64;
        for cell in &row.cells {
            h = h.max(cell.height.to_px());
            let c0 = usize::from(cell.col).min(cols.saturating_sub(1));
            let c1 = c0
                .saturating_add(usize::from(cell.col_span.max(1)))
                .min(cols);
            let cell_cw = (col_x[c1] - col_x[c0]).max(16.0);
            let pad_l = cell.margin.left.to_px().max(2.0);
            let pad_r = cell.margin.right.to_px().max(2.0);
            let pad_t = cell.margin.top.to_px().max(2.0);
            let pad_b = cell.margin.bottom.to_px().max(2.0);
            let inner_w = (cell_cw - pad_l - pad_r).max(12.0);
            let mut est = pad_t + pad_b + 4.0;
            for p in &cell.paragraphs {
                est += estimate_sub_para_height(doc, p, inner_w, depth + 1);
            }
            h = h.max(est);
        }
        row_heights.push(h);
    }
    let mut row_y = vec![0.0_f64; row_heights.len() + 1];
    for r in 0..row_heights.len() {
        row_y[r + 1] = row_y[r]
            + row_heights[r]
            + if r + 1 < row_heights.len() {
                spacing
            } else {
                0.0
            };
    }
    let total_h = row_y.last().copied().unwrap_or(24.0).max(16.0);

    let mut bboxes_buf = out_bboxes;
    for (r_idx, row) in tbl.rows.iter().enumerate() {
        for cell in &row.cells {
            let c0 = usize::from(cell.col).min(cols.saturating_sub(1));
            let c1 = c0
                .saturating_add(usize::from(cell.col_span.max(1)))
                .min(cols);
            let r0 = usize::from(cell.row).min(row_heights.len().saturating_sub(1));
            let r1 = r0
                .saturating_add(usize::from(cell.row_span.max(1)))
                .min(row_heights.len());
            let cx = origin_x + col_x[c0];
            let cy = origin_y + row_y[r0];
            let cw = (col_x[c1] - col_x[c0]).max(8.0);
            let ch = (row_y[r1] - row_y[r0]).max(12.0);

            if let Some(ref mut bboxes) = bboxes_buf {
                bboxes.push(TableCellBbox {
                    page_index,
                    row: r_idx,
                    col: usize::from(cell.col),
                    x_mm: cx * PX_TO_MM,
                    y_mm: cy * PX_TO_MM,
                    width_mm: cw * PX_TO_MM,
                    height_mm: ch * PX_TO_MM,
                });
            }

            let bf = doc
                .doc_info
                .border_fills
                .iter()
                .find(|b| b.id == cell.border_fill_id)
                .or_else(|| {
                    doc.doc_info
                        .border_fills
                        .get(usize::from(cell.border_fill_id))
                });
            if let Some(bg) = bf.and_then(|b| b.background_color) {
                ops.push(json!({
                    "op": "fillRect",
                    "x": cx, "y": cy, "width": cw, "height": ch,
                    "color": color_val(bg),
                }));
            }
            let draw_edge = |ops: &mut Vec<Value>,
                             x1: f64,
                             y1: f64,
                             x2: f64,
                             y2: f64,
                             kind: BorderLineStyle,
                             width: HwpUnit,
                             color: ColorRef| {
                if kind == BorderLineStyle::None {
                    return;
                }
                ops.push(json!({
                    "op": "strokeLine",
                    "x1": x1, "y1": y1, "x2": x2, "y2": y2,
                    "width": width.to_px().max(0.5),
                    "color": color_val(color),
                    "style": border_style_name(kind),
                }));
            };
            if let Some(b) = bf {
                draw_edge(
                    ops,
                    cx,
                    cy,
                    cx + cw,
                    cy,
                    b.top.kind,
                    b.top.width,
                    b.top.color,
                );
                draw_edge(
                    ops,
                    cx,
                    cy + ch,
                    cx + cw,
                    cy + ch,
                    b.bottom.kind,
                    b.bottom.width,
                    b.bottom.color,
                );
                draw_edge(
                    ops,
                    cx,
                    cy,
                    cx,
                    cy + ch,
                    b.left.kind,
                    b.left.width,
                    b.left.color,
                );
                draw_edge(
                    ops,
                    cx + cw,
                    cy,
                    cx + cw,
                    cy + ch,
                    b.right.kind,
                    b.right.width,
                    b.right.color,
                );
            } else {
                let c = ColorRef::BLACK;
                let w = HwpUnit::from_mm(0.12);
                draw_edge(ops, cx, cy, cx + cw, cy, BorderLineStyle::Solid, w, c);
                draw_edge(
                    ops,
                    cx,
                    cy + ch,
                    cx + cw,
                    cy + ch,
                    BorderLineStyle::Solid,
                    w,
                    c,
                );
                draw_edge(ops, cx, cy, cx, cy + ch, BorderLineStyle::Solid, w, c);
                draw_edge(
                    ops,
                    cx + cw,
                    cy,
                    cx + cw,
                    cy + ch,
                    BorderLineStyle::Solid,
                    w,
                    c,
                );
            }

            let pad_l = cell.margin.left.to_px().max(2.0);
            let pad_r = cell.margin.right.to_px().max(2.0);
            let pad_t = cell.margin.top.to_px().max(2.0);
            render_sub_paragraphs(
                doc,
                &cell.paragraphs,
                cx + pad_l,
                cy + pad_t,
                (cw - pad_l - pad_r).max(8.0),
                ops,
                depth + 1,
            );
        }
    }

    (total_w, total_h)
}

fn estimate_sub_para_height(doc: &Document, p: &Paragraph, avail_w: f64, depth: usize) -> f64 {
    if depth > 6 {
        return 16.0;
    }
    let ps = resolve_para_shape(&doc.doc_info, p.para_shape_id);
    let cs = p
        .runs
        .first()
        .map(|r| resolve_char_shape(&doc.doc_info, r.char_shape_id))
        .unwrap_or_default();
    let fs = cs.base_size.to_px().max(8.0);
    let lh = compute_line_height(fs, &ps);
    let mut total = 0.0_f64;
    let text = p.plain_text();
    if !text.is_empty() {
        let lines = ((measure_text_px(&text, fs) / avail_w.max(20.0)).ceil() as usize).max(1);
        total += lh * lines as f64;
    }
    for run in &p.runs {
        if let Some(ctrl) = &run.control {
            match ctrl {
                InlineControl::Table(t) => {
                    let cols = usize::from(t.col_count.max(1)) as f64;
                    let cell_w = (avail_w / cols).max(16.0);
                    let mut th = 0.0_f64;
                    for row in &t.rows {
                        let mut rh = 24.0_f64;
                        for cell in &row.cells {
                            rh = rh.max(cell.height.to_px());
                            let mut ce = cell.margin.top.to_px().max(2.0)
                                + cell.margin.bottom.to_px().max(2.0)
                                + 4.0;
                            for cp in &cell.paragraphs {
                                ce += estimate_sub_para_height(doc, cp, cell_w, depth + 1);
                            }
                            rh = rh.max(ce);
                        }
                        th += rh;
                    }
                    total += th.max(t.height.to_px()).max(24.0) + 6.0;
                }
                InlineControl::Chart(c) => total += c.height.to_px().max(80.0) + 8.0,
                InlineControl::Picture(pic) => total += pic.height.to_px().max(24.0) + 6.0,
                InlineControl::Shape(sh) => total += sh.height.to_px().max(16.0) + 6.0,
                InlineControl::TextBox(tb) => total += tb.height.to_px().max(28.0) + 6.0,
                InlineControl::Equation(eq) => {
                    let (_, eh, _) = equation_display_size(eq);
                    total += eh.max(lh);
                }
                _ => {}
            }
        }
    }
    total.max(lh)
}

fn render_sub_paragraphs(
    doc: &Document,
    paragraphs: &[Paragraph],
    x: f64,
    y: f64,
    avail_w: f64,
    ops: &mut Vec<Value>,
    depth: usize,
) -> f64 {
    if depth > 6 {
        return 0.0;
    }
    let mut cy = y;
    for p in paragraphs {
        let ps = resolve_para_shape(&doc.doc_info, p.para_shape_id);
        let default_cs = p
            .runs
            .first()
            .map(|r| resolve_char_shape(&doc.doc_info, r.char_shape_id))
            .unwrap_or_default();
        let default_fs = default_cs.base_size.to_px().max(8.0);
        let lh = compute_line_height(default_fs, &ps);
        let mut cx = x;
        let mut drew_text = false;
        for run in &p.runs {
            let cs = resolve_char_shape(&doc.doc_info, run.char_shape_id);
            let fs = cs.base_size.to_px().max(8.0);
            let font = resolve_font_name(&doc.doc_info, &cs);
            if !run.text.is_empty() {
                let wrapped = wrap_text_lines(&run.text, fs, avail_w);
                for (li, (seg, _, _)) in wrapped.iter().enumerate() {
                    if li > 0 {
                        cy += lh;
                        cx = x;
                    }
                    let tw = measure_text_px(seg, fs);
                    if !seg.is_empty() {
                        ops.push(json!({
                            "op": "textRun",
                            "x": cx,
                            "y": cy + fs,
                            "text": seg,
                            "font_family": font,
                            "font_size_px": fs,
                            "bold": cs.bold,
                            "italic": cs.italic,
                            "underline": cs.underline != UnderlineKind::None,
                            "strikeout": cs.strikeout,
                            "color": color_val(cs.text_color),
                            "width_px": tw,
                        }));
                    }
                    cx += tw;
                    drew_text = true;
                }
            }
            if let Some(ctrl) = &run.control {
                match ctrl {
                    InlineControl::Table(t) => {
                        if drew_text {
                            cy += lh;
                            drew_text = false;
                        }
                        let (_, th) =
                            render_table_ops(doc, t, x, cy, Some(avail_w), 0, ops, None, depth + 1);
                        cy += th + 4.0;
                        cx = x;
                    }
                    InlineControl::Chart(ch) => {
                        if drew_text {
                            cy += lh;
                            drew_text = false;
                        }
                        let cw = ch.width.to_px().min(avail_w).max(120.0);
                        let ch_h = ch.height.to_px().max(80.0);
                        render_chart_ops(ch, x, cy + 2.0, cw, ch_h, ops);
                        cy += ch_h + 8.0;
                        cx = x;
                    }
                    InlineControl::Picture(pic) => {
                        let raw_w = pic.width.to_px().max(24.0);
                        let raw_h = pic.height.to_px().max(24.0);
                        let (pw, ph) = if raw_w > avail_w {
                            let scale = avail_w / raw_w;
                            (avail_w, (raw_h * scale).max(16.0))
                        } else {
                            (raw_w, raw_h)
                        };
                        render_picture_ops(doc, pic, x, cy + 2.0, pw, ph, ops);
                        cy += ph + 6.0;
                        cx = x;
                    }
                    InlineControl::Shape(sh) => {
                        let sw = sh.width.to_px().max(20.0).min(avail_w);
                        let sh_h = sh.height.to_px().max(16.0);
                        render_shape_ops(doc, sh, [x, cy + 2.0, sw, sh_h], ops, depth + 1);
                        cy += sh_h + 6.0;
                        cx = x;
                    }
                    InlineControl::TextBox(tb) => {
                        let tbh = render_textbox_ops(doc, tb, x, cy + 2.0, avail_w, ops, depth + 1);
                        cy += tbh + 6.0;
                        cx = x;
                    }
                    InlineControl::LineBreak => {
                        cy += lh;
                        cx = x;
                        drew_text = false;
                    }
                    InlineControl::Equation(eq) => {
                        let (ew, _) = render_equation_ops(eq, cx, cy, ops);
                        cx += ew + 2.0;
                        drew_text = true;
                    }
                    InlineControl::Field(fld) if !fld.text.is_empty() => {
                        let tw = measure_text_px(&fld.text, fs);
                        ops.push(json!({
                            "op": "textRun",
                            "x": cx,
                            "y": cy + fs,
                            "text": fld.text,
                            "font_family": font,
                            "font_size_px": fs,
                            "bold": cs.bold,
                            "italic": cs.italic,
                            "underline": cs.underline != UnderlineKind::None,
                            "strikeout": cs.strikeout,
                            "color": color_val(cs.text_color),
                            "width_px": tw,
                        }));
                        cx += tw;
                        drew_text = true;
                    }
                    _ => {}
                }
            }
        }
        if drew_text || p.runs.is_empty() {
            cy += lh;
        }
    }
    cy - y
}

fn wrap_text_lines_with_first(
    text: &str,
    font_size_px: f64,
    first_w: f64,
    cont_w: f64,
) -> Vec<(String, usize, usize)> {
    if text.is_empty() {
        return vec![(String::new(), 0, 0)];
    }
    let cont_limit = cont_w.max(font_size_px * 2.0);
    let first_limit = first_w.max(0.0);
    let mut out = Vec::new();
    let mut cur = String::new();
    let mut cur_w = 0.0_f64;
    let mut line_start = 0usize;
    let mut char_idx = 0usize;
    let mut on_first = true;
    for ch in text.chars() {
        if ch == '\n' {
            out.push((std::mem::take(&mut cur), line_start, char_idx));
            char_idx += 1;
            line_start = char_idx;
            cur_w = 0.0;
            on_first = false;
            continue;
        }
        let cw = char_width_px(ch, font_size_px);
        let limit = if on_first { first_limit } else { cont_limit };
        if (!cur.is_empty() || (on_first && first_limit < cont_limit)) && cur_w + cw > limit {
            out.push((std::mem::take(&mut cur), line_start, char_idx));
            line_start = char_idx;
            cur_w = 0.0;
            on_first = false;
        }
        cur.push(ch);
        cur_w += cw;
        char_idx += 1;
    }
    out.push((cur, line_start, char_idx));
    out
}

fn wrap_text_lines(text: &str, font_size_px: f64, max_w: f64) -> Vec<(String, usize, usize)> {
    wrap_text_lines_with_first(text, font_size_px, max_w, max_w)
}

fn flush_footnotes(
    page: &mut LaidOutPage,
    footnotes: &[(u16, String)],
    content_x0: f64,
    content_w: f64,
    content_y1: f64,
) {
    if footnotes.is_empty() {
        return;
    }
    let n = footnotes.len();
    let fn_h = (n as f64) * 18.0 + 10.0;
    let sep_y = (content_y1 - fn_h).max(20.0);
    page.body_ops.push(json!({
        "op": "strokeLine",
        "x1": content_x0,
        "y1": sep_y,
        "x2": content_x0 + content_w * 0.35,
        "y2": sep_y,
        "width": 0.75,
        "color": color_rgba(0, 0, 0, 255),
        "style": "Solid",
    }));
    let mut slot_top = sep_y + 5.0;
    for (num, text) in footnotes {
        let label = format!("{num}) {text}");
        let tw = measure_text_px(&label, NOTE_LABEL_FONT_PX);
        page.body_ops.push(json!({
            "op": "textRun",
            "x": content_x0,
            "y": slot_top + NOTE_LABEL_BASELINE_PX,
            "text": label,
            "font_family": "Noto Serif KR",
            "font_size_px": NOTE_LABEL_FONT_PX,
            "bold": false,
            "italic": false,
            "underline": false,
            "strikeout": false,
            "color": color_rgba(51, 65, 85, 255),
            "width_px": tw,
        }));
        slot_top += NOTE_LABEL_STEP_PX;
    }
}

fn emit_headers_footers(
    doc: &Document,
    sec_idx: usize,
    page_num_1based: usize,
    total_pages: usize,
    page: &mut LaidOutPage,
) {
    let Some(sec) = doc.sections.get(sec_idx) else {
        return;
    };
    let matches_target = |target: ApplyPageTarget| match target {
        ApplyPageTarget::Both => true,
        ApplyPageTarget::Odd => page_num_1based % 2 == 1,
        ApplyPageTarget::Even => page_num_1based.is_multiple_of(2),
    };
    let x0 = sec.page_def.margins.left.to_px();
    let content_w = sec.page_def.content_width().to_px();
    let header_y = sec.page_def.margins.top.to_px();
    let footer_y = (sec.page_def.effective_height().to_px()
        - sec.page_def.margins.bottom.to_px()
        - sec.page_def.footer_margin.to_px())
    .max(header_y + 20.0);

    let replace_tokens = |paras: &[Paragraph]| -> Vec<Paragraph> {
        paras
            .iter()
            .map(|p| {
                let mut cloned = p.clone();
                for run in &mut cloned.runs {
                    if run.text.contains("{PAGE}") || run.text.contains("{NUMPAGES}") {
                        run.text = run
                            .text
                            .replace("{PAGE}", &page_num_1based.to_string())
                            .replace("{NUMPAGES}", &total_pages.to_string());
                    }
                    if let Some(InlineControl::Field(fld)) = &mut run.control {
                        if fld.text.contains("{PAGE}") || fld.text.contains("{NUMPAGES}") {
                            fld.text = fld
                                .text
                                .replace("{PAGE}", &page_num_1based.to_string())
                                .replace("{NUMPAGES}", &total_pages.to_string());
                        }
                    }
                }
                cloned
            })
            .collect()
    };

    for h in &sec.headers {
        if matches_target(h.target) {
            let resolved = replace_tokens(&h.paragraphs);
            render_sub_paragraphs(
                doc,
                &resolved,
                x0,
                header_y,
                content_w,
                &mut page.body_ops,
                0,
            );
        }
    }
    for f in &sec.footers {
        if matches_target(f.target) {
            let resolved = replace_tokens(&f.paragraphs);
            render_sub_paragraphs(
                doc,
                &resolved,
                x0,
                footer_y,
                content_w,
                &mut page.body_ops,
                0,
            );
        }
    }
}

fn emit_page_number(
    doc: &Document,
    sec_idx: usize,
    page_idx_in_section: usize,
    page_num_1based: usize,
    page: &mut LaidOutPage,
) {
    let Some(sec) = doc.sections.get(sec_idx) else {
        return;
    };
    let Some(cfg) = &sec.page_number else {
        return;
    };
    if cfg.position == 0 || cfg.position > 10 {
        return;
    }
    let display_num = cfg
        .start_number
        .max(1)
        .saturating_add(page_idx_in_section as u32);
    let formatted = format_number_by_code(display_num, cfg.format);
    let fs = 10.0_f64;
    let font = doc
        .doc_info
        .fonts
        .first()
        .map(|f| f.name.as_str())
        .filter(|s| !s.is_empty())
        .unwrap_or("Noto Serif KR");
    let x0 = sec.page_def.margins.left.to_px();
    let content_w = sec.page_def.content_width().to_px().max(40.0);
    let page_h = sec.page_def.effective_height().to_px().max(100.0);
    let is_top = matches!(cfg.position, 1 | 2 | 3 | 7 | 9);
    let y = if is_top {
        (sec.page_def.margins.top.to_px().max(14.0) * 0.65).max(12.0) + fs
    } else {
        (page_h - sec.page_def.margins.bottom.to_px().max(14.0) * 0.5).min(page_h - 10.0)
    };
    let is_odd = page_num_1based % 2 == 1;
    let h_align = match cfg.position {
        1 | 4 => 0,                         // Left
        2 | 5 => 1,                         // Center
        3 | 6 => 2,                         // Right
        7 | 8 => usize::from(is_odd) * 2,   // Outside: odd=Right(2), even=Left(0)
        9 | 10 => usize::from(!is_odd) * 2, // Inside: odd=Left(0), even=Right(2)
        _ => 1,
    };
    let side = if cfg.dash {
        cfg.side_char
            .as_deref()
            .filter(|s| !s.is_empty())
            .unwrap_or("-")
    } else {
        ""
    };
    let num_w = measure_text_px(&formatted, fs);
    let gap = fs * 0.35;
    let side_w = if !side.is_empty() {
        measure_text_px(side, fs)
    } else {
        0.0
    };
    let total_w = if !side.is_empty() {
        side_w + gap + num_w + gap + side_w
    } else {
        num_w
    };
    let start_x = match h_align {
        0 => x0,
        2 => x0 + (content_w - total_w).max(0.0),
        _ => x0 + ((content_w - total_w) * 0.5).max(0.0),
    };
    let push_run = |ops: &mut Vec<Value>, x: f64, text: &str, w: f64| {
        ops.push(json!({
            "op": "textRun",
            "x": x,
            "y": y,
            "text": text,
            "font_family": font,
            "font_size_px": fs,
            "bold": false,
            "italic": false,
            "underline": false,
            "strikeout": false,
            "color": color_rgba(0, 0, 0, 255),
            "width_px": w,
        }));
    };
    if !side.is_empty() {
        push_run(&mut page.body_ops, start_x, side, side_w);
        push_run(
            &mut page.body_ops,
            start_x + side_w + gap,
            &formatted,
            num_w,
        );
        push_run(
            &mut page.body_ops,
            start_x + side_w + gap + num_w + gap,
            side,
            side_w,
        );
    } else {
        push_run(&mut page.body_ops, start_x, &formatted, num_w);
    }
}

fn resolve_heading_prefix(
    doc: &Document,
    sec: &super::model::Section,
    ps: &ParaShape,
    outline_counters: &mut [u32; 10],
    number_counters: &mut HashMap<u16, [u32; 10]>,
) -> Option<String> {
    match ps.heading_kind {
        HeadingKind::None => None,
        HeadingKind::Bullet => {
            let glyph = doc
                .doc_info
                .bullets
                .iter()
                .find(|b| b.id == ps.heading_id)
                .or_else(|| doc.doc_info.bullets.first())
                .map(|b| b.glyph)
                .unwrap_or('●');
            Some(glyph.to_string())
        }
        HeadingKind::Outline | HeadingKind::Number => {
            let lvl = usize::from(ps.heading_level).min(9);
            let num_id = if matches!(ps.heading_kind, HeadingKind::Outline) {
                if sec.outline_numbering_id > 0 {
                    sec.outline_numbering_id
                } else {
                    ps.heading_id.max(1)
                }
            } else {
                ps.heading_id.max(1)
            };
            let num_def = doc
                .doc_info
                .numberings
                .iter()
                .find(|n| n.id == num_id)
                .or_else(|| doc.doc_info.numberings.first());
            let start_num = num_def.map(|n| u32::from(n.start.max(1))).unwrap_or(1);
            let entry = if matches!(ps.heading_kind, HeadingKind::Outline) {
                outline_counters
            } else {
                number_counters.entry(num_id).or_insert([0; 10])
            };
            if entry[lvl] == 0 && lvl == 0 {
                entry[lvl] = start_num;
            } else {
                entry[lvl] = entry[lvl].saturating_add(1);
            }
            for deeper in entry.iter_mut().skip(lvl + 1) {
                *deeper = 0;
            }
            let default_fmt = format!("^{}.", lvl + 1);
            let fmt = num_def
                .and_then(|n| n.formats.get(lvl))
                .map(String::as_str)
                .filter(|s| !s.is_empty())
                .unwrap_or(&default_fmt);
            let mut rendered = fmt.to_string();
            // Replace ^10 before ^1 so ^10 is not partially substituted by ^1.
            for k in (0..=lvl).rev() {
                let placeholder = format!("^{}", k + 1);
                if rendered.contains(&placeholder) {
                    let nf = num_def
                        .and_then(|n| n.number_formats.get(k).copied())
                        .unwrap_or(0);
                    let val = format_number_by_code(entry[k].max(1), nf);
                    rendered = rendered.replace(&placeholder, &val);
                }
            }
            Some(rendered)
        }
    }
}

/// Lays out `doc` into pages, v1 layer trees, caret positions, and table cell bounding boxes.
pub fn layout_document(doc: &Document) -> DocumentLayout {
    let mut result = DocumentLayout::default();
    let mut endnotes: Vec<(u16, String)> = Vec::new();
    let mut fn_counter = 0u16;
    let mut en_counter = 0u16;
    let mut outline_counters = [0u32; 10];
    let mut number_counters: HashMap<u16, [u32; 10]> = HashMap::new();

    for (sec_idx, sec) in doc.sections.iter().enumerate() {
        let page_w = sec.page_def.effective_width().to_px().max(100.0);
        let page_h = sec.page_def.effective_height().to_px().max(100.0);
        let margin_left = sec.page_def.margins.left.to_px() + sec.page_def.gutter.to_px();
        let margin_top = sec.page_def.content_top().to_px();
        let content_w = sec.page_def.content_width().to_px().max(75.6);
        let content_y1 = sec.page_def.content_bottom().to_px().max(margin_top + 75.6);

        let new_page = |idx: usize| -> LaidOutPage {
            let mut p = LaidOutPage {
                page_index: idx,
                section_index: sec_idx,
                width_px: page_w,
                height_px: page_h,
                background_ops: Vec::new(),
                behind_ops: Vec::new(),
                body_ops: Vec::new(),
                front_ops: Vec::new(),
                debug_ops: Vec::new(),
            };
            p.background_ops.push(json!({
                "op": "fillRect",
                "x": 0.0, "y": 0.0, "width": page_w, "height": page_h,
                "color": color_rgba(255, 255, 255, 255),
            }));
            p
        };

        let mut cur_page = new_page(result.pages.len());
        let mut cursor_y = margin_top;
        let mut page_footnotes: Vec<(u16, String)> = Vec::new();

        let push_page = |cur: &mut LaidOutPage,
                         page_fns: &mut Vec<(u16, String)>,
                         pages: &mut Vec<LaidOutPage>,
                         cursor: &mut f64| {
            flush_footnotes(cur, page_fns, margin_left, content_w, content_y1);
            page_fns.clear();
            let finished = std::mem::replace(cur, new_page(pages.len() + 1));
            pages.push(finished);
            *cursor = margin_top;
        };

        for (para_idx, para) in sec.paragraphs.iter().enumerate() {
            if para.page_break && cursor_y > margin_top + 0.5 {
                push_page(
                    &mut cur_page,
                    &mut page_footnotes,
                    &mut result.pages,
                    &mut cursor_y,
                );
            }
            let ps = resolve_para_shape(&doc.doc_info, para.para_shape_id);
            let para_left = margin_left + ps.margin_left.to_px().max(0.0);
            let para_avail_w =
                (content_w - ps.margin_left.to_px().max(0.0) - ps.margin_right.to_px().max(0.0))
                    .max(40.0);
            let space_before = ps.space_before.to_px().max(0.0);
            let space_after = ps.space_after.to_px().max(0.0);

            let default_cs = para
                .runs
                .first()
                .map(|r| resolve_char_shape(&doc.doc_info, r.char_shape_id))
                .unwrap_or_default();
            let default_fs = default_cs.base_size.to_px().max(8.0);
            let default_lh = compute_line_height(default_fs, &ps);

            let reserved_fn_h = (page_footnotes.len() as f64) * 18.0;
            if cursor_y + space_before + default_lh > content_y1 - reserved_fn_h
                && cursor_y > margin_top + 0.5
            {
                push_page(
                    &mut cur_page,
                    &mut page_footnotes,
                    &mut result.pages,
                    &mut cursor_y,
                );
            }

            let para_start_y = cursor_y;
            let para_start_page = cur_page.page_index;
            cursor_y += space_before;
            let mut char_cursor = 0usize;
            let mut line_x = para_left + ps.indent.to_px().max(0.0);
            let mut line_dirty = false;
            let mut has_any_block = false;
            let mut table_ordinal = 0usize;
            let mut deferred_controls: Vec<&InlineControl> = Vec::new();

            if let Some(prefix) =
                resolve_heading_prefix(doc, sec, &ps, &mut outline_counters, &mut number_counters)
            {
                let prefix_font = resolve_font_name(&doc.doc_info, &default_cs);
                let prefix_w = measure_text_px(&prefix, default_fs);
                cur_page.body_ops.push(json!({
                    "op": "textRun",
                    "x": line_x,
                    "y": cursor_y + default_fs,
                    "text": prefix,
                    "font_family": prefix_font,
                    "font_size_px": default_fs,
                    "bold": default_cs.bold,
                    "italic": default_cs.italic,
                    "underline": default_cs.underline != UnderlineKind::None,
                    "strikeout": default_cs.strikeout,
                    "color": color_val(default_cs.text_color),
                    "width_px": prefix_w,
                }));
                line_x += prefix_w + default_fs * 0.35;
                line_dirty = true;
            }

            result.carets.insert(
                (sec_idx, para_idx, 0),
                CaretSpot {
                    page_idx: para_start_page,
                    x: line_x,
                    y: cursor_y,
                    height: default_lh,
                },
            );
            result.para_anchors.insert(
                (sec_idx, para_idx),
                CaretSpot {
                    page_idx: para_start_page,
                    x: para_left,
                    y: para_start_y,
                    height: default_lh,
                },
            );

            for run in &para.runs {
                let cs = resolve_char_shape(&doc.doc_info, run.char_shape_id);
                let fs = cs.base_size.to_px().max(8.0);
                let lh = compute_line_height(fs, &ps);
                let font = resolve_font_name(&doc.doc_info, &cs);

                if !run.text.is_empty() {
                    let first_avail = if line_dirty {
                        (para_left + para_avail_w - line_x).max(0.0)
                    } else {
                        (para_left + para_avail_w - line_x).max(fs * 2.0)
                    };
                    let wrapped =
                        wrap_text_lines_with_first(&run.text, fs, first_avail, para_avail_w);
                    for (line_i, (segment, _s_off, _e_off)) in wrapped.iter().enumerate() {
                        if line_i > 0 {
                            cursor_y += lh;
                            line_x = para_left;
                            let fn_h = (page_footnotes.len() as f64) * 18.0;
                            if cursor_y + lh > content_y1 - fn_h && cursor_y > margin_top + 0.5 {
                                let frag_y = if cur_page.page_index == para_start_page {
                                    para_start_y
                                } else {
                                    margin_top
                                };
                                cur_page.debug_ops.push(json!({
                                    "op": "debugBox",
                                    "x": margin_left,
                                    "y": frag_y,
                                    "width": content_w,
                                    "height": (cursor_y - frag_y).max(lh),
                                    "label": format!("s{sec_idx}:pi={para_idx}"),
                                    "is_table": false,
                                }));
                                push_page(
                                    &mut cur_page,
                                    &mut page_footnotes,
                                    &mut result.pages,
                                    &mut cursor_y,
                                );
                            }
                        }
                        let tw = measure_text_px(segment, fs);
                        let aligned_x = if line_i == 0 && line_dirty {
                            line_x
                        } else {
                            match ps.alignment {
                                Alignment::Center => {
                                    para_left + ((para_avail_w - tw) * 0.5).max(0.0)
                                }
                                Alignment::Right => para_left + (para_avail_w - tw).max(0.0),
                                _ => line_x,
                            }
                        };
                        if !segment.is_empty() {
                            cur_page.body_ops.push(json!({
                                "op": "textRun",
                                "x": aligned_x,
                                "y": cursor_y + fs,
                                "text": segment,
                                "font_family": font,
                                "font_size_px": fs,
                                "bold": cs.bold,
                                "italic": cs.italic,
                                "underline": cs.underline != UnderlineKind::None,
                                "strikeout": cs.strikeout,
                                "color": color_val(cs.text_color),
                                "width_px": tw,
                            }));
                        }
                        let mut cx_caret = aligned_x;
                        for ch in segment.chars() {
                            result.carets.insert(
                                (sec_idx, para_idx, char_cursor),
                                CaretSpot {
                                    page_idx: cur_page.page_index,
                                    x: cx_caret,
                                    y: cursor_y,
                                    height: lh,
                                },
                            );
                            cx_caret += char_width_px(ch, fs);
                            char_cursor += 1;
                        }
                        result.carets.insert(
                            (sec_idx, para_idx, char_cursor),
                            CaretSpot {
                                page_idx: cur_page.page_index,
                                x: cx_caret,
                                y: cursor_y,
                                height: lh,
                            },
                        );
                        line_x = cx_caret;
                        line_dirty = true;
                    }
                }

                if let Some(ctrl) = &run.control {
                    match ctrl {
                        InlineControl::Table(tbl) => {
                            if line_dirty {
                                cursor_y += default_lh;
                                line_x = para_left;
                                line_dirty = false;
                            }
                            let est_h = tbl.height.to_px().max(24.0);
                            let fn_h = (page_footnotes.len() as f64) * 18.0;
                            if cursor_y + est_h > content_y1 - fn_h && cursor_y > margin_top + 0.5 {
                                push_page(
                                    &mut cur_page,
                                    &mut page_footnotes,
                                    &mut result.pages,
                                    &mut cursor_y,
                                );
                            }
                            let tx = para_left + tbl.outer_margin.left.to_px().max(0.0);
                            let ty = cursor_y + tbl.outer_margin.top.to_px().max(0.0);
                            let p_idx = cur_page.page_index;
                            let mut bboxes = Vec::new();
                            let ops = plane_target_ops(&mut cur_page, tbl.wrap_mode);
                            let (tw, th) = render_table_ops(
                                doc,
                                tbl,
                                tx,
                                ty,
                                None,
                                p_idx,
                                ops,
                                Some(&mut bboxes),
                                0,
                            );
                            cur_page.debug_ops.push(json!({
                                "op": "debugBox",
                                "x": tx,
                                "y": ty,
                                "width": tw,
                                "height": th,
                                "label": format!("s{sec_idx}:pi={para_idx} ci={table_ordinal}"),
                                "is_table": true,
                            }));
                            result
                                .table_bboxes
                                .insert((sec_idx, para_idx, table_ordinal), bboxes);
                            table_ordinal += 1;
                            cursor_y = ty + th + tbl.outer_margin.bottom.to_px().max(4.0);
                        }
                        InlineControl::Chart(_) => {
                            deferred_controls.push(ctrl);
                            has_any_block = true;
                        }
                        InlineControl::Picture(pic) => {
                            let is_float = !matches!(pic.wrap_mode, TextWrapMode::TopAndBottom);
                            if is_float {
                                let raw_w = pic.width.to_px().max(24.0);
                                let raw_h = pic.height.to_px().max(24.0);
                                let (pw, ph) = if raw_w > para_avail_w {
                                    let scale = para_avail_w / raw_w;
                                    (para_avail_w, (raw_h * scale).max(16.0))
                                } else {
                                    (raw_w, raw_h)
                                };
                                let ops = plane_target_ops(&mut cur_page, pic.wrap_mode);
                                render_picture_ops(
                                    doc,
                                    pic,
                                    para_left,
                                    para_start_y + space_before + 2.0,
                                    pw,
                                    ph,
                                    ops,
                                );
                                has_any_block = true;
                            } else {
                                deferred_controls.push(ctrl);
                                has_any_block = true;
                            }
                        }
                        InlineControl::Shape(sh) => {
                            let is_paper_float = !sh.treat_as_char
                                && matches!(
                                    sh.wrap_mode,
                                    TextWrapMode::InFrontOfText | TextWrapMode::BehindText
                                )
                                && (sh.x_offset.raw() != 0 || sh.y_offset.raw() != 0);
                            let is_float = !matches!(sh.wrap_mode, TextWrapMode::TopAndBottom);
                            if is_paper_float {
                                let w = sh.width.to_px().max(1.0);
                                let h = sh.height.to_px().max(1.0);
                                let ops = plane_target_ops(&mut cur_page, sh.wrap_mode);
                                render_shape_ops(
                                    doc,
                                    sh,
                                    [sh.x_offset.to_px(), sh.y_offset.to_px(), w, h],
                                    ops,
                                    0,
                                );
                                has_any_block = true;
                            } else if is_float {
                                let w = sh.width.to_px().max(20.0).min(para_avail_w);
                                let h = sh.height.to_px().max(16.0);
                                let ops = plane_target_ops(&mut cur_page, sh.wrap_mode);
                                render_shape_ops(
                                    doc,
                                    sh,
                                    [
                                        para_left + sh.x_offset.to_px(),
                                        para_start_y + space_before + 2.0 + sh.y_offset.to_px(),
                                        w,
                                        h,
                                    ],
                                    ops,
                                    0,
                                );
                                has_any_block = true;
                            } else {
                                deferred_controls.push(ctrl);
                                has_any_block = true;
                            }
                        }
                        InlineControl::TextBox(tb) => {
                            let is_float = !matches!(tb.wrap_mode, TextWrapMode::TopAndBottom);
                            if is_float {
                                let ops = plane_target_ops(&mut cur_page, tb.wrap_mode);
                                render_textbox_ops(
                                    doc,
                                    tb,
                                    para_left,
                                    para_start_y + space_before + 2.0,
                                    para_avail_w,
                                    ops,
                                    0,
                                );
                                has_any_block = true;
                            } else {
                                deferred_controls.push(ctrl);
                                has_any_block = true;
                            }
                        }
                        InlineControl::Equation(eq) => {
                            if eq.treat_as_char {
                                let (ew, eh) = render_equation_ops(
                                    eq,
                                    line_x,
                                    cursor_y,
                                    &mut cur_page.body_ops,
                                );
                                let script_chars = eq.script.chars().count();
                                for off in 0..script_chars.max(1) {
                                    result.carets.insert(
                                        (sec_idx, para_idx, char_cursor + off),
                                        CaretSpot {
                                            page_idx: cur_page.page_index,
                                            x: line_x,
                                            y: cursor_y,
                                            height: eh.max(default_lh),
                                        },
                                    );
                                }
                                char_cursor += script_chars;
                                line_x += ew + 2.0;
                                line_dirty = true;
                            } else {
                                deferred_controls.push(ctrl);
                                has_any_block = true;
                            }
                        }
                        InlineControl::Footnote(fn_obj) => {
                            let marker = format!("[{}]", fn_obj.number);
                            char_cursor += marker.chars().count();
                            let note_text: String = fn_obj
                                .paragraphs
                                .iter()
                                .map(Paragraph::plain_text)
                                .collect::<Vec<_>>()
                                .join(" ");
                            if fn_obj.is_endnote {
                                en_counter = en_counter.saturating_add(1);
                                let num = if fn_obj.number > 0 {
                                    fn_obj.number
                                } else {
                                    en_counter
                                };
                                endnotes.push((num, note_text));
                            } else {
                                fn_counter = fn_counter.saturating_add(1);
                                let num = if fn_obj.number > 0 {
                                    fn_obj.number
                                } else {
                                    fn_counter
                                };
                                page_footnotes.push((num, note_text));
                            }
                        }
                        InlineControl::Field(fld) => {
                            let display = if !fld.text.is_empty() {
                                fld.text.as_str()
                            } else {
                                fld.instruction.as_str()
                            };
                            if !display.is_empty() {
                                let tw = measure_text_px(display, fs);
                                cur_page.body_ops.push(json!({
                                    "op": "textRun",
                                    "x": line_x,
                                    "y": cursor_y + fs,
                                    "text": display,
                                    "font_family": font,
                                    "font_size_px": fs,
                                    "bold": cs.bold,
                                    "italic": cs.italic,
                                    "underline": cs.underline != UnderlineKind::None,
                                    "strikeout": cs.strikeout,
                                    "color": color_val(cs.text_color),
                                    "width_px": tw,
                                }));
                                char_cursor += display.chars().count();
                                line_x += tw;
                                line_dirty = true;
                            }
                        }
                        InlineControl::Emf(_) => {
                            deferred_controls.push(ctrl);
                            has_any_block = true;
                        }
                        InlineControl::PageBreak => {
                            push_page(
                                &mut cur_page,
                                &mut page_footnotes,
                                &mut result.pages,
                                &mut cursor_y,
                            );
                        }
                        InlineControl::LineBreak => {
                            cursor_y += lh;
                            line_x = para_left;
                        }
                        InlineControl::Tab => {
                            line_x += fs * 2.0;
                            line_dirty = true;
                        }
                        _ => {}
                    }
                }
            }

            if line_dirty || (para.runs.is_empty() && !has_any_block) {
                cursor_y += default_lh;
            }
            for dctrl in deferred_controls {
                match dctrl {
                    InlineControl::Chart(ch) => {
                        let cw = ch.width.to_px().min(para_avail_w).max(120.0);
                        let ch_h = ch.height.to_px().max(80.0);
                        let fn_h = (page_footnotes.len() as f64) * 18.0;
                        if cursor_y + ch_h + 8.0 > content_y1 - fn_h && cursor_y > margin_top + 0.5
                        {
                            push_page(
                                &mut cur_page,
                                &mut page_footnotes,
                                &mut result.pages,
                                &mut cursor_y,
                            );
                        }
                        render_chart_ops(
                            ch,
                            para_left,
                            cursor_y + 2.0,
                            cw,
                            ch_h,
                            &mut cur_page.body_ops,
                        );
                        cursor_y += ch_h + 8.0;
                    }
                    InlineControl::Picture(pic) => {
                        let raw_w = pic.width.to_px().max(24.0);
                        let raw_h = pic.height.to_px().max(24.0);
                        let (pw, ph) = if raw_w > para_avail_w {
                            let scale = para_avail_w / raw_w;
                            (para_avail_w, (raw_h * scale).max(16.0))
                        } else {
                            (raw_w, raw_h)
                        };
                        let ops = plane_target_ops(&mut cur_page, pic.wrap_mode);
                        render_picture_ops(doc, pic, para_left, cursor_y + 2.0, pw, ph, ops);
                        cursor_y += ph + 6.0;
                    }
                    InlineControl::Shape(sh) => {
                        let sw = sh.width.to_px().max(20.0).min(para_avail_w);
                        let sh_h = sh.height.to_px().max(16.0);
                        let y_off = sh.y_offset.to_px();
                        let ops = plane_target_ops(&mut cur_page, sh.wrap_mode);
                        render_shape_ops(
                            doc,
                            sh,
                            [
                                para_left + sh.x_offset.to_px(),
                                cursor_y + 2.0 + y_off,
                                sw,
                                sh_h,
                            ],
                            ops,
                            0,
                        );
                        cursor_y += sh_h + y_off.max(0.0) + 6.0;
                    }
                    InlineControl::TextBox(tb) => {
                        let ops = plane_target_ops(&mut cur_page, tb.wrap_mode);
                        let tbh = render_textbox_ops(
                            doc,
                            tb,
                            para_left,
                            cursor_y + 2.0,
                            para_avail_w,
                            ops,
                            0,
                        );
                        cursor_y += tbh + 6.0;
                    }
                    InlineControl::Equation(eq) => {
                        let (ew, eh, _) = equation_display_size(eq);
                        let align_extra = match ps.alignment {
                            Alignment::Center => ((para_avail_w - ew) * 0.5).max(0.0),
                            Alignment::Right => (para_avail_w - ew).max(0.0),
                            _ => 0.0,
                        };
                        render_equation_ops(
                            eq,
                            para_left + align_extra,
                            cursor_y + 2.0,
                            &mut cur_page.body_ops,
                        );
                        cursor_y += eh + 6.0;
                    }
                    InlineControl::Emf(emf) => {
                        let ew = emf.width.to_px().min(para_avail_w).max(40.0);
                        let eh = emf.height.to_px().max(30.0);
                        cur_page.body_ops.push(rect_stroke_path(
                            para_left,
                            cursor_y + 2.0,
                            ew,
                            eh,
                            1.0,
                            color_rgba(148, 163, 184, 255),
                            "Solid",
                        ));
                        cursor_y += eh + 6.0;
                    }
                    _ => {}
                }
            }
            cursor_y += space_after;
            let frag_y = if cur_page.page_index == para_start_page {
                para_start_y
            } else {
                margin_top
            };
            let para_h = (cursor_y - frag_y).max(if has_any_block { 0.0 } else { default_lh });
            cur_page.debug_ops.push(json!({
                "op": "debugBox",
                "x": margin_left,
                "y": frag_y,
                "width": content_w,
                "height": para_h,
                "label": format!("s{sec_idx}:pi={para_idx}"),
                "is_table": false,
            }));
        }

        flush_footnotes(
            &mut cur_page,
            &page_footnotes,
            margin_left,
            content_w,
            content_y1,
        );
        result.pages.push(cur_page);
    }

    if !endnotes.is_empty() {
        let last_sec = doc.sections.last();
        let page_w = last_sec
            .map(|s| s.page_def.effective_width().to_px())
            .unwrap_or(793.7)
            .max(100.0);
        let page_h = last_sec
            .map(|s| s.page_def.effective_height().to_px())
            .unwrap_or(1122.5)
            .max(100.0);
        let x0 = last_sec
            .map(|s| s.page_def.margins.left.to_px() + s.page_def.gutter.to_px())
            .unwrap_or(113.4);
        let y0 = last_sec
            .map(|s| s.page_def.content_top().to_px())
            .unwrap_or(132.3);
        let y1 = last_sec
            .map(|s| s.page_def.content_bottom().to_px())
            .unwrap_or(page_h - 113.4)
            .max(y0 + 75.6);
        let sec_idx = doc.sections.len().saturating_sub(1);
        let mk_en_page = |idx: usize| LaidOutPage {
            page_index: idx,
            section_index: sec_idx,
            width_px: page_w,
            height_px: page_h,
            background_ops: vec![json!({
                "op": "fillRect",
                "x": 0.0, "y": 0.0, "width": page_w, "height": page_h,
                "color": color_rgba(255, 255, 255, 255),
            })],
            behind_ops: Vec::new(),
            body_ops: Vec::new(),
            front_ops: Vec::new(),
            debug_ops: Vec::new(),
        };
        let mut en_page = mk_en_page(result.pages.len());
        let mut slot_top = y0 + 6.0;
        for (num, text) in &endnotes {
            if slot_top + NOTE_LABEL_STEP_PX > y1 && !en_page.body_ops.is_empty() {
                let finished = std::mem::replace(&mut en_page, mk_en_page(result.pages.len() + 1));
                result.pages.push(finished);
                slot_top = y0 + 6.0;
            }
            let label = format!("{num}) {text}");
            let tw = measure_text_px(&label, NOTE_LABEL_FONT_PX);
            en_page.body_ops.push(json!({
                "op": "textRun",
                "x": x0,
                "y": slot_top + NOTE_LABEL_BASELINE_PX,
                "text": label,
                "font_family": "Noto Serif KR",
                "font_size_px": NOTE_LABEL_FONT_PX,
                "bold": false,
                "italic": false,
                "underline": false,
                "strikeout": false,
                "color": color_rgba(51, 65, 85, 255),
                "width_px": tw,
            }));
            slot_top += NOTE_LABEL_STEP_PX;
        }
        result.pages.push(en_page);
    }

    let total_pages = result.pages.len();
    let mut section_page_offsets: HashMap<usize, usize> = HashMap::new();
    for (idx, page) in result.pages.iter_mut().enumerate() {
        let sec_offset = *section_page_offsets.entry(page.section_index).or_insert(0);
        *section_page_offsets.entry(page.section_index).or_insert(0) = sec_offset + 1;
        emit_headers_footers(doc, page.section_index, idx + 1, total_pages, page);
        emit_page_number(doc, page.section_index, sec_offset, idx + 1, page);
    }

    result
}

/// Lays out `doc` directly into a Paint IR v2 [`PaintDocument`].
pub fn layout_document_to_paint_document(doc: &Document, profile: RenderProfile) -> PaintDocument {
    let layout = layout_document(doc);
    let trees: Vec<(usize, Value)> = layout
        .pages
        .iter()
        .enumerate()
        .map(|(idx, p)| (idx, p.to_v1_tree_value(1)))
        .collect();
    paint_document_from_trees(&trees, 1, profile, false)
        .unwrap_or_else(|_| PaintDocument::new(1, profile))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::hwp_engine::rhwp_compat::model::Run;

    #[test]
    fn nested_shape_and_textbox_recursion_is_bounded_by_depth_limit() {
        let mut inner_para = Paragraph::from_text("DEEP_LEAF_MARKER");
        for level in 0..20 {
            let ctrl = if level % 2 == 0 {
                InlineControl::Shape(Box::new(ShapeObject {
                    kind: ShapeKind::Rectangle,
                    width: HwpUnit::from_mm(40.0),
                    height: HwpUnit::from_mm(20.0),
                    paragraphs: vec![inner_para],
                    ..ShapeObject::default()
                }))
            } else {
                InlineControl::TextBox(Box::new(TextBoxObject {
                    width: HwpUnit::from_mm(50.0),
                    height: HwpUnit::from_mm(25.0),
                    paragraphs: vec![inner_para],
                    ..TextBoxObject::default()
                }))
            };
            inner_para = Paragraph {
                runs: vec![Run::control(0, ctrl)],
                ..Paragraph::default()
            };
        }
        let mut doc = Document::new_blank();
        doc.sections[0].paragraphs = vec![inner_para];
        let layout = layout_document(&doc);
        assert!(!layout.pages.is_empty());
        let serialized = serde_json::to_string(&layout.pages[0].body_ops).expect("serialize ops");
        assert!(
            !serialized.contains("DEEP_LEAF_MARKER"),
            "nesting past depth 6 must be truncated instead of resetting depth to 0"
        );
    }
}
