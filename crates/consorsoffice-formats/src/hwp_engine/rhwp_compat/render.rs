//! SVG, PNG, PDF 1.7 (backed by `rhwp::renderer::pdf` + `pdf-writer`), and semantic HTML
//! renderers over Paint IR v2 [`PaintDocument`] and [`Document`].

use std::fmt::Write as _;
use std::io::Cursor;

use base64::Engine as _;
use image::{ImageFormat, Rgba, RgbaImage};
use serde_json::Value;

use super::error::{HwpEngineError, Result};
use super::model::{Document, InlineControl, Paragraph};
use super::paint::{
    FontEnvironment, PaintDocument, PaintPage, PaintResources, PdfRenderOptions, SceneNode,
    SemanticHtmlOptions, SvgRenderOptions,
};

fn xml_escape(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for ch in s.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&apos;"),
            _ => out.push(ch),
        }
    }
    out
}

fn color_css(val: Option<&Value>) -> (String, f64) {
    let ch = |k: &str, d: u64| -> u8 {
        val.and_then(|c| c.get(k))
            .and_then(Value::as_u64)
            .unwrap_or(d)
            .min(255) as u8
    };
    let r = ch("r", 0);
    let g = ch("g", 0);
    let b = ch("b", 0);
    let a = ch("a", 255);
    (format!("#{r:02x}{g:02x}{b:02x}"), a as f64 / 255.0)
}

fn color_rgba(val: Option<&Value>) -> [u8; 4] {
    let ch = |k: &str, d: u64| -> u8 {
        val.and_then(|c| c.get(k))
            .and_then(Value::as_u64)
            .unwrap_or(d)
            .min(255) as u8
    };
    [ch("r", 0), ch("g", 0), ch("b", 0), ch("a", 255)]
}

fn num(v: &Value, k: &str) -> f64 {
    v.get(k)
        .and_then(Value::as_f64)
        .filter(|n| n.is_finite())
        .unwrap_or(0.0)
}

fn path_d(path_val: &Value) -> String {
    let Some(verbs) = path_val.get("verbs").and_then(Value::as_array) else {
        return String::new();
    };
    let mut d = String::new();
    for verb in verbs {
        match verb.get("v").and_then(Value::as_str) {
            Some("moveTo") => {
                let _ = write!(d, "M{:.2} {:.2} ", num(verb, "x"), num(verb, "y"));
            }
            Some("lineTo") => {
                let _ = write!(d, "L{:.2} {:.2} ", num(verb, "x"), num(verb, "y"));
            }
            Some("quadTo") => {
                let _ = write!(
                    d,
                    "Q{:.2} {:.2} {:.2} {:.2} ",
                    num(verb, "x1"),
                    num(verb, "y1"),
                    num(verb, "x"),
                    num(verb, "y")
                );
            }
            Some("cubicTo") => {
                let _ = write!(
                    d,
                    "C{:.2} {:.2} {:.2} {:.2} {:.2} {:.2} ",
                    num(verb, "x1"),
                    num(verb, "y1"),
                    num(verb, "x2"),
                    num(verb, "y2"),
                    num(verb, "x"),
                    num(verb, "y")
                );
            }
            Some("close") => d.push_str("Z "),
            _ => {}
        }
    }
    d.trim_end().to_string()
}

fn render_brush_svg(brush: &Value, defs: &mut String, def_seq: &mut usize) -> (String, f64) {
    match brush.get("brush").and_then(Value::as_str) {
        Some("solid") => color_css(brush.get("data")),
        Some("linearGradient") => {
            let Some(data) = brush.get("data") else {
                return ("none".to_string(), 1.0);
            };
            *def_seq += 1;
            let id = format!("lg{}", *def_seq);
            let _ = writeln!(
                defs,
                "    <linearGradient id=\"{id}\" gradientUnits=\"userSpaceOnUse\" x1=\"{:.2}\" y1=\"{:.2}\" x2=\"{:.2}\" y2=\"{:.2}\">",
                num(data, "x0"),
                num(data, "y0"),
                num(data, "x1"),
                num(data, "y1")
            );
            if let Some(stops) = data.get("stops").and_then(Value::as_array) {
                for st in stops {
                    let off = num(st, "offset").clamp(0.0, 1.0) * 100.0;
                    let (hex, op) = color_css(st.get("color"));
                    let _ = writeln!(
                        defs,
                        "      <stop offset=\"{off:.2}%\" stop-color=\"{hex}\" stop-opacity=\"{op:.3}\"/>"
                    );
                }
            }
            defs.push_str("    </linearGradient>\n");
            (format!("url(#{id})"), 1.0)
        }
        Some("radialGradient") => {
            let Some(data) = brush.get("data") else {
                return ("none".to_string(), 1.0);
            };
            *def_seq += 1;
            let id = format!("rg{}", *def_seq);
            let _ = writeln!(
                defs,
                "    <radialGradient id=\"{id}\" gradientUnits=\"userSpaceOnUse\" cx=\"{:.2}\" cy=\"{:.2}\" r=\"{:.2}\">",
                num(data, "cx"),
                num(data, "cy"),
                num(data, "r").max(1.0)
            );
            if let Some(stops) = data.get("stops").and_then(Value::as_array) {
                for st in stops {
                    let off = num(st, "offset").clamp(0.0, 1.0) * 100.0;
                    let (hex, op) = color_css(st.get("color"));
                    let _ = writeln!(
                        defs,
                        "      <stop offset=\"{off:.2}%\" stop-color=\"{hex}\" stop-opacity=\"{op:.3}\"/>"
                    );
                }
            }
            defs.push_str("    </radialGradient>\n");
            (format!("url(#{id})"), 1.0)
        }
        Some("hatchPattern") => {
            let Some(data) = brush.get("data") else {
                return ("none".to_string(), 1.0);
            };
            *def_seq += 1;
            let id = format!("hp{}", *def_seq);
            let (fg, _) = color_css(data.get("fg"));
            let sp = num(data, "spacing_pt").max(4.0);
            let _ = write!(
                defs,
                "    <pattern id=\"{id}\" width=\"{sp:.2}\" height=\"{sp:.2}\" patternUnits=\"userSpaceOnUse\">"
            );
            if let Some(bg_val) = data.get("bg").filter(|v| !v.is_null()) {
                let (bg, _) = color_css(Some(bg_val));
                let _ = write!(
                    defs,
                    "<rect width=\"{sp:.2}\" height=\"{sp:.2}\" fill=\"{bg}\"/>"
                );
            }
            let _ = writeln!(
                defs,
                "<line x1=\"0\" y1=\"0\" x2=\"{sp:.2}\" y2=\"{sp:.2}\" stroke=\"{fg}\" stroke-width=\"0.75\"/></pattern>"
            );
            (format!("url(#{id})"), 1.0)
        }
        _ => ("none".to_string(), 1.0),
    }
}

fn emit_commands_svg(
    commands: &[Value],
    body: &mut String,
    defs: &mut String,
    def_seq: &mut usize,
    include_debug: bool,
) {
    let mut open_groups: usize = 0;
    let mut open_clips: usize = 0;
    for cmd in commands {
        match cmd.get("cmd").and_then(Value::as_str) {
            Some("save") => {
                body.push_str("    <g>\n");
                open_groups += 1;
            }
            Some("concatTransform") => {
                let a = num(cmd, "a");
                let b = num(cmd, "b");
                let c = num(cmd, "c");
                let d = num(cmd, "d");
                let e = num(cmd, "e");
                let f = num(cmd, "f");
                let _ = writeln!(
                    body,
                    "    <g transform=\"matrix({a:.5} {b:.5} {c:.5} {d:.5} {e:.3} {f:.3})\">"
                );
                open_groups += 1;
            }
            Some("restore") => {
                if open_groups > 0 {
                    body.push_str("    </g>\n");
                    open_groups -= 1;
                }
                if open_groups > 0 {
                    body.push_str("    </g>\n");
                    open_groups -= 1;
                }
            }
            Some("pushClip") => {
                if let Some(shape) = cmd.get("shape") {
                    *def_seq += 1;
                    let cid = format!("clip{}", *def_seq);
                    match shape.get("kind").and_then(Value::as_str) {
                        Some("rect") => {
                            if let Some(r) = shape.get("data") {
                                let _ = writeln!(
                                    defs,
                                    "    <clipPath id=\"{cid}\"><rect x=\"{:.2}\" y=\"{:.2}\" width=\"{:.2}\" height=\"{:.2}\"/></clipPath>",
                                    num(r, "x"), num(r, "y"), num(r, "width"), num(r, "height")
                                );
                            }
                        }
                        Some("vectorPath") => {
                            if let Some(p) = shape.get("data").and_then(|d| d.get("path")) {
                                let d_str = path_d(p);
                                let _ = writeln!(
                                    defs,
                                    "    <clipPath id=\"{cid}\"><path d=\"{d_str}\"/></clipPath>"
                                );
                            }
                        }
                        _ => {}
                    }
                    let _ = writeln!(body, "    <g clip-path=\"url(#{cid})\">");
                    open_clips += 1;
                }
            }
            Some("popClip") => {
                if open_clips > 0 {
                    body.push_str("    </g>\n");
                    open_clips -= 1;
                }
            }
            Some("fillRect") => {
                if let Some(r) = cmd.get("rect") {
                    let (fill, op) = cmd
                        .get("brush")
                        .map(|b| render_brush_svg(b, defs, def_seq))
                        .unwrap_or_else(|| ("none".to_string(), 1.0));
                    let _ = writeln!(
                        body,
                        "    <rect x=\"{:.2}\" y=\"{:.2}\" width=\"{:.2}\" height=\"{:.2}\" fill=\"{fill}\" fill-opacity=\"{op:.3}\"/>",
                        num(r, "x"), num(r, "y"), num(r, "width"), num(r, "height")
                    );
                }
            }
            Some("strokeRect") => {
                if let Some(r) = cmd.get("rect") {
                    let (hex, op) = color_css(cmd.get("color"));
                    let sw = cmd
                        .get("stroke")
                        .map(|s| num(s, "width"))
                        .unwrap_or(1.0)
                        .max(0.25);
                    let dash = stroke_dash_attr(cmd.get("stroke"));
                    let _ = writeln!(
                        body,
                        "    <rect x=\"{:.2}\" y=\"{:.2}\" width=\"{:.2}\" height=\"{:.2}\" fill=\"none\" stroke=\"{hex}\" stroke-opacity=\"{op:.3}\" stroke-width=\"{sw:.2}\"{dash}/>",
                        num(r, "x"), num(r, "y"), num(r, "width"), num(r, "height")
                    );
                }
            }
            Some("strokeLine") => {
                let (hex, op) = color_css(cmd.get("color"));
                let sw = cmd
                    .get("stroke")
                    .map(|s| num(s, "width"))
                    .unwrap_or(1.0)
                    .max(0.25);
                let dash = stroke_dash_attr(cmd.get("stroke"));
                let _ = writeln!(
                    body,
                    "    <line x1=\"{:.2}\" y1=\"{:.2}\" x2=\"{:.2}\" y2=\"{:.2}\" stroke=\"{hex}\" stroke-opacity=\"{op:.3}\" stroke-width=\"{sw:.2}\"{dash}/>",
                    num(cmd, "x1"), num(cmd, "y1"), num(cmd, "x2"), num(cmd, "y2")
                );
            }
            Some("drawEllipse") => {
                let (fill, fop) = cmd
                    .get("fill")
                    .filter(|v| !v.is_null())
                    .map(|b| render_brush_svg(b, defs, def_seq))
                    .unwrap_or_else(|| ("none".to_string(), 1.0));
                let mut stroke_attrs = String::from(" stroke=\"none\"");
                if let Some(arr) = cmd.get("stroke").and_then(Value::as_array) {
                    if arr.len() >= 2 {
                        let sw = num(&arr[0], "width").max(0.25);
                        let (hex, sop) = color_css(Some(&arr[1]));
                        stroke_attrs = format!(
                            " stroke=\"{hex}\" stroke-opacity=\"{sop:.3}\" stroke-width=\"{sw:.2}\""
                        );
                    }
                }
                let _ = writeln!(
                    body,
                    "    <ellipse cx=\"{:.2}\" cy=\"{:.2}\" rx=\"{:.2}\" ry=\"{:.2}\" fill=\"{fill}\" fill-opacity=\"{fop:.3}\"{stroke_attrs}/>",
                    num(cmd, "cx"), num(cmd, "cy"), num(cmd, "rx"), num(cmd, "ry")
                );
            }
            Some("fillPath") => {
                if let Some(p) = cmd.get("path") {
                    let d_str = path_d(p);
                    if !d_str.is_empty() {
                        let (fill, op) = cmd
                            .get("brush")
                            .map(|b| render_brush_svg(b, defs, def_seq))
                            .unwrap_or_else(|| ("none".to_string(), 1.0));
                        let _ = writeln!(
                            body,
                            "    <path d=\"{d_str}\" fill=\"{fill}\" fill-opacity=\"{op:.3}\"/>"
                        );
                    }
                }
            }
            Some("strokePath") => {
                if let Some(p) = cmd.get("path") {
                    let d_str = path_d(p);
                    if !d_str.is_empty() {
                        let (hex, op) = color_css(cmd.get("color"));
                        let sw = cmd
                            .get("stroke")
                            .map(|s| num(s, "width"))
                            .unwrap_or(1.0)
                            .max(0.25);
                        let dash = stroke_dash_attr(cmd.get("stroke"));
                        let _ = writeln!(
                            body,
                            "    <path d=\"{d_str}\" fill=\"none\" stroke=\"{hex}\" stroke-opacity=\"{op:.3}\" stroke-width=\"{sw:.2}\"{dash}/>"
                        );
                    }
                }
            }
            Some("drawInlineImage") => {
                if let Some(r) = cmd.get("rect") {
                    let mime = cmd
                        .get("mime")
                        .and_then(Value::as_str)
                        .unwrap_or("image/png");
                    let b64 = cmd.get("data_base64").and_then(Value::as_str).unwrap_or("");
                    let is_valid_b64 = !b64.is_empty()
                        && b64.bytes().all(|b| {
                            b.is_ascii_alphanumeric()
                                || matches!(
                                    b,
                                    b'+' | b'/' | b'=' | b'-' | b'_' | b' ' | b'\t' | b'\r' | b'\n'
                                )
                        });
                    if is_valid_b64 {
                        *def_seq += 1;
                        let id = format!("inl-img-{def_seq}");
                        let x = num(r, "x");
                        let y = num(r, "y");
                        let w = num(r, "width");
                        let h = num(r, "height");
                        let _ = writeln!(
                            defs,
                            "    <image id=\"{id}\" width=\"{w:.2}\" height=\"{h:.2}\" preserveAspectRatio=\"none\" href=\"data:{};base64,{}\"/>",
                            xml_escape(mime),
                            xml_escape(b64)
                        );
                        let _ = writeln!(
                            body,
                            "    <use href=\"#{id}\" x=\"{x:.2}\" y=\"{y:.2}\" width=\"{w:.2}\" height=\"{h:.2}\"/>"
                        );
                    }
                }
            }
            Some("drawText") => {
                let text = cmd.get("text").and_then(Value::as_str).unwrap_or("");
                if text.is_empty() {
                    continue;
                }
                let x = num(cmd, "x");
                let y = num(cmd, "y");
                let fs = num(cmd, "font_size_px").max(4.0);
                let family = cmd
                    .get("font_family")
                    .and_then(Value::as_str)
                    .unwrap_or("Noto Serif KR");
                let bold = cmd.get("bold").and_then(Value::as_bool).unwrap_or(false);
                let italic = cmd.get("italic").and_then(Value::as_bool).unwrap_or(false);
                let (hex, op) = color_css(cmd.get("color"));
                let weight = if bold { " font-weight=\"bold\"" } else { "" };
                let style = if italic { " font-style=\"italic\"" } else { "" };
                let rot = cmd
                    .get("decorations")
                    .and_then(|d| d.get("rotated"))
                    .map(|r| {
                        format!(
                            " transform=\"rotate({:.2} {:.2} {:.2})\"",
                            num(r, "angleDeg"),
                            num(r, "pivotX"),
                            num(r, "pivotY")
                        )
                    })
                    .unwrap_or_default();
                let mut deco = Vec::new();
                if cmd
                    .get("decorations")
                    .and_then(|d| d.get("underline"))
                    .is_some_and(|v| !v.is_null())
                {
                    deco.push("underline");
                }
                if cmd
                    .get("decorations")
                    .and_then(|d| d.get("strikeout"))
                    .is_some_and(|v| !v.is_null())
                {
                    deco.push("line-through");
                }
                let deco_attr = if deco.is_empty() {
                    String::new()
                } else {
                    format!(" text-decoration=\"{}\"", deco.join(" "))
                };
                let _ = writeln!(
                    body,
                    "    <text x=\"{x:.2}\" y=\"{y:.2}\" font-family=\"{}\" font-size=\"{fs:.2}\"{weight}{style}{deco_attr} fill=\"{hex}\" fill-opacity=\"{op:.3}\"{rot}>{}</text>",
                    xml_escape(family),
                    xml_escape(text)
                );
            }
            Some("debugBox") if include_debug => {
                if let Some(r) = cmd.get("rect") {
                    let _ = writeln!(
                        body,
                        "    <rect x=\"{:.2}\" y=\"{:.2}\" width=\"{:.2}\" height=\"{:.2}\" fill=\"none\" stroke=\"#94a3b8\" stroke-width=\"0.5\" stroke-dasharray=\"2,2\"/>",
                        num(r, "x"), num(r, "y"), num(r, "width"), num(r, "height")
                    );
                }
            }
            _ => {}
        }
    }
    while open_clips > 0 {
        body.push_str("    </g>\n");
        open_clips -= 1;
    }
    while open_groups > 0 {
        body.push_str("    </g>\n");
        open_groups -= 1;
    }
}

fn stroke_dash_attr(stroke: Option<&Value>) -> String {
    let Some(arr) = stroke
        .and_then(|s| s.get("dash_array"))
        .and_then(Value::as_array)
    else {
        return String::new();
    };
    if arr.is_empty() {
        return String::new();
    }
    let parts: Vec<String> = arr
        .iter()
        .filter_map(Value::as_f64)
        .map(|v| format!("{v:.2}"))
        .collect();
    if parts.is_empty() {
        String::new()
    } else {
        format!(" stroke-dasharray=\"{}\"", parts.join(","))
    }
}

const MAX_SCENE_DEPTH: usize = 64;
const MAX_RASTER_LINE_STEPS: i32 = 65_536;
const MAX_RASTER_IMAGE_DIM: u32 = 8_192;
const MAX_RASTER_IMAGE_ALLOC: u64 = 64 * 1024 * 1024;

fn walk_nodes_svg(
    nodes: &[SceneNode],
    body: &mut String,
    defs: &mut String,
    def_seq: &mut usize,
    include_debug: bool,
    depth: usize,
) {
    if depth >= MAX_SCENE_DEPTH {
        return;
    }
    for node in nodes {
        match node {
            SceneNode::Leaf { commands } => {
                emit_commands_svg(commands, body, defs, def_seq, include_debug);
            }
            SceneNode::Group { children } => {
                walk_nodes_svg(children, body, defs, def_seq, include_debug, depth + 1);
            }
        }
    }
}

fn render_page_svg(page: &PaintPage, options: &SvgRenderOptions) -> String {
    let w = page.width_px.max(1.0);
    let h = page.height_px.max(1.0);
    let mut defs = String::new();
    let mut body = String::new();
    let mut def_seq = 0usize;

    for plane in &page.tree.planes {
        let _ = writeln!(body, "  <g data-plane=\"{}\">", plane.plane.svg_name());
        walk_nodes_svg(
            &plane.nodes,
            &mut body,
            &mut defs,
            &mut def_seq,
            options.include_debug,
            0,
        );
        body.push_str("  </g>\n");
    }

    let mut svg = String::with_capacity(body.len() + defs.len() + 256);
    let _ = writeln!(
        svg,
        "<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"{w:.2}\" height=\"{h:.2}\" viewBox=\"0 0 {w:.2} {h:.2}\">"
    );
    if !defs.is_empty() {
        svg.push_str("  <defs>\n");
        svg.push_str(&defs);
        svg.push_str("  </defs>\n");
    }
    svg.push_str(&body);
    svg.push_str("</svg>\n");
    svg
}

pub fn render_paint_document_to_svg(paint: &PaintDocument) -> Vec<String> {
    render_paint_document_to_svg_with_options(paint, &SvgRenderOptions::default())
}

pub fn render_paint_document_to_svg_with_options(
    paint: &PaintDocument,
    options: &SvgRenderOptions,
) -> Vec<String> {
    paint
        .pages
        .iter()
        .map(|page| render_page_svg(page, options))
        .collect()
}

// ── Software RGBA PNG rasterizer over Paint IR v2 ──

fn blend_pixel(img: &mut RgbaImage, x: i32, y: i32, src: [u8; 4]) {
    if x < 0 || y < 0 {
        return;
    }
    let (ux, uy) = (x as u32, y as u32);
    if ux >= img.width() || uy >= img.height() || src[3] == 0 {
        return;
    }
    if src[3] == 255 {
        img.put_pixel(ux, uy, Rgba(src));
        return;
    }
    let dst = img.get_pixel(ux, uy).0;
    let a = src[3] as u32;
    let inv = 255 - a;
    let out = [
        ((src[0] as u32 * a + dst[0] as u32 * inv) / 255) as u8,
        ((src[1] as u32 * a + dst[1] as u32 * inv) / 255) as u8,
        ((src[2] as u32 * a + dst[2] as u32 * inv) / 255) as u8,
        255,
    ];
    img.put_pixel(ux, uy, Rgba(out));
}

fn raster_fill_rect(img: &mut RgbaImage, x: f64, y: f64, w: f64, h: f64, rgba: [u8; 4]) {
    let x0 = (x.floor() as i32).max(0);
    let y0 = (y.floor() as i32).max(0);
    let x1 = ((x + w).ceil() as i32).min(img.width() as i32);
    let y1 = ((y + h).ceil() as i32).min(img.height() as i32);
    for py in y0..y1 {
        for px in x0..x1 {
            blend_pixel(img, px, py, rgba);
        }
    }
}

fn raster_line(img: &mut RgbaImage, x1: f64, y1: f64, x2: f64, y2: f64, width: f64, rgba: [u8; 4]) {
    if !x1.is_finite() || !y1.is_finite() || !x2.is_finite() || !y2.is_finite() {
        return;
    }
    let dx = x2 - x1;
    let dy = y2 - y1;
    let steps = (dx
        .abs()
        .max(dy.abs())
        .ceil()
        .clamp(1.0, MAX_RASTER_LINE_STEPS as f64)) as i32;
    let r = ((width * 0.5).floor() as i32).clamp(0, 64);
    for i in 0..=steps {
        let t = i as f64 / steps as f64;
        let px = (x1 + dx * t).round() as i32;
        let py = (y1 + dy * t).round() as i32;
        for oy in -r..=r {
            for ox in -r..=r {
                blend_pixel(img, px + ox, py + oy, rgba);
            }
        }
    }
}

fn brush_primary_rgba(brush: Option<&Value>) -> Option<[u8; 4]> {
    let b = brush?;
    match b.get("brush").and_then(Value::as_str) {
        Some("solid") => Some(color_rgba(b.get("data"))),
        Some("linearGradient") | Some("radialGradient") => b
            .get("data")
            .and_then(|d| d.get("stops"))
            .and_then(Value::as_array)
            .and_then(|s| s.first())
            .map(|st| color_rgba(st.get("color"))),
        Some("hatchPattern") => Some(color_rgba(b.get("data").and_then(|d| d.get("fg")))),
        _ => None,
    }
}

fn raster_commands(img: &mut RgbaImage, commands: &[Value], scale: f64) {
    for cmd in commands {
        match cmd.get("cmd").and_then(Value::as_str) {
            Some("fillRect") => {
                if let (Some(r), Some(rgba)) =
                    (cmd.get("rect"), brush_primary_rgba(cmd.get("brush")))
                {
                    raster_fill_rect(
                        img,
                        num(r, "x") * scale,
                        num(r, "y") * scale,
                        num(r, "width") * scale,
                        num(r, "height") * scale,
                        rgba,
                    );
                }
            }
            Some("strokeRect") => {
                if let Some(r) = cmd.get("rect") {
                    let x = num(r, "x") * scale;
                    let y = num(r, "y") * scale;
                    let w = num(r, "width") * scale;
                    let h = num(r, "height") * scale;
                    let sw = (cmd.get("stroke").map(|s| num(s, "width")).unwrap_or(1.0) * scale)
                        .max(1.0);
                    let rgba = color_rgba(cmd.get("color"));
                    raster_line(img, x, y, x + w, y, sw, rgba);
                    raster_line(img, x, y + h, x + w, y + h, sw, rgba);
                    raster_line(img, x, y, x, y + h, sw, rgba);
                    raster_line(img, x + w, y, x + w, y + h, sw, rgba);
                }
            }
            Some("strokeLine") => {
                let sw =
                    (cmd.get("stroke").map(|s| num(s, "width")).unwrap_or(1.0) * scale).max(1.0);
                let rgba = color_rgba(cmd.get("color"));
                raster_line(
                    img,
                    num(cmd, "x1") * scale,
                    num(cmd, "y1") * scale,
                    num(cmd, "x2") * scale,
                    num(cmd, "y2") * scale,
                    sw,
                    rgba,
                );
            }
            Some("drawEllipse") => {
                let cx = num(cmd, "cx") * scale;
                let cy = num(cmd, "cy") * scale;
                let rx = (num(cmd, "rx") * scale).max(1.0);
                let ry = (num(cmd, "ry") * scale).max(1.0);
                if let Some(rgba) = brush_primary_rgba(cmd.get("fill").filter(|v| !v.is_null())) {
                    let x0 = ((cx - rx).floor() as i32).max(0);
                    let y0 = ((cy - ry).floor() as i32).max(0);
                    let x1 = ((cx + rx).ceil() as i32).min(img.width() as i32);
                    let y1 = ((cy + ry).ceil() as i32).min(img.height() as i32);
                    for py in y0..y1 {
                        for px in x0..x1 {
                            let nx = (px as f64 - cx) / rx;
                            let ny = (py as f64 - cy) / ry;
                            if nx * nx + ny * ny <= 1.0 {
                                blend_pixel(img, px, py, rgba);
                            }
                        }
                    }
                }
            }
            Some("drawInlineImage") => {
                if let Some(r) = cmd.get("rect") {
                    let b64 = cmd.get("data_base64").and_then(Value::as_str).unwrap_or("");
                    if b64.len() <= crate::hwp_engine::MAX_HWP_ENTRY_BYTES.saturating_mul(2) {
                        if let Ok(raw) = base64::engine::general_purpose::STANDARD.decode(b64) {
                            if raw.len() <= crate::hwp_engine::MAX_HWP_ENTRY_BYTES {
                                let mut limits = image::Limits::default();
                                limits.max_image_width = Some(MAX_RASTER_IMAGE_DIM);
                                limits.max_image_height = Some(MAX_RASTER_IMAGE_DIM);
                                limits.max_alloc = Some(MAX_RASTER_IMAGE_ALLOC);
                                let decoded = image::ImageReader::new(Cursor::new(&raw))
                                    .with_guessed_format()
                                    .ok()
                                    .and_then(|mut rdr| {
                                        rdr.limits(limits);
                                        rdr.decode().ok()
                                    });
                                if let Some(decoded) = decoded {
                                    let dst_w = (num(r, "width") * scale).round().max(1.0) as u32;
                                    let dst_h = (num(r, "height") * scale).round().max(1.0) as u32;
                                    let resized = decoded.resize_exact(
                                        dst_w.min(img.width()),
                                        dst_h.min(img.height()),
                                        image::imageops::FilterType::Triangle,
                                    );
                                    let rgba_img = resized.to_rgba8();
                                    let ox = (num(r, "x") * scale).round() as i32;
                                    let oy = (num(r, "y") * scale).round() as i32;
                                    for (sy, row) in rgba_img.rows().enumerate() {
                                        for (sx, px) in row.enumerate() {
                                            blend_pixel(img, ox + sx as i32, oy + sy as i32, px.0);
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
            Some("drawText") => {
                let text = cmd.get("text").and_then(Value::as_str).unwrap_or("");
                if !text.is_empty() {
                    let x = num(cmd, "x") * scale;
                    let y = num(cmd, "y") * scale;
                    let fs = (num(cmd, "font_size_px") * scale).max(4.0);
                    let w =
                        (num(cmd, "width_px") * scale).max(text.chars().count() as f64 * fs * 0.55);
                    let rgba = color_rgba(cmd.get("color"));
                    // Render crisp ink strokes representing the text glyphs on the baseline band.
                    let glyph_h = (fs * 0.65).max(2.0);
                    let top = (y - glyph_h).max(0.0);
                    let step = (fs * 0.6).max(3.0);
                    let mut gx = x;
                    let end_x = x + w;
                    for ch in text.chars() {
                        if gx >= end_x {
                            break;
                        }
                        if !ch.is_whitespace() {
                            let gw = (if ch.is_ascii() { fs * 0.45 } else { fs * 0.75 }).max(2.0);
                            raster_fill_rect(img, gx, top, gw, (glyph_h * 0.25).max(1.0), rgba);
                            raster_fill_rect(
                                img,
                                gx,
                                top + glyph_h * 0.45,
                                gw,
                                (glyph_h * 0.25).max(1.0),
                                rgba,
                            );
                            raster_fill_rect(img, gx, top, (gw * 0.25).max(1.0), glyph_h, rgba);
                        }
                        gx += step;
                    }
                }
            }
            _ => {}
        }
    }
}

fn raster_nodes(img: &mut RgbaImage, nodes: &[SceneNode], scale: f64, depth: usize) {
    if depth >= MAX_SCENE_DEPTH {
        return;
    }
    for node in nodes {
        match node {
            SceneNode::Leaf { commands } => raster_commands(img, commands, scale),
            SceneNode::Group { children } => raster_nodes(img, children, scale, depth + 1),
        }
    }
}

pub fn render_paint_page_to_png_with_options(
    page: &PaintPage,
    _resources: &PaintResources,
    dpi: f32,
    max_pixels: u64,
) -> Result<Vec<u8>> {
    if !dpi.is_finite() || dpi <= 0.0 || dpi > 2400.0 {
        return Err(HwpEngineError::RenderError(format!("invalid DPI: {dpi}")));
    }
    if !page.width_px.is_finite()
        || !page.height_px.is_finite()
        || page.width_px <= 0.0
        || page.height_px <= 0.0
    {
        return Err(HwpEngineError::RenderError(
            "invalid page dimensions".to_string(),
        ));
    }
    let scale = f64::from(dpi) / 96.0;
    let w = (page.width_px * scale).round().max(1.0) as u64;
    let h = (page.height_px * scale).round().max(1.0) as u64;
    let total_pixels = w.saturating_mul(h);
    if w > u64::from(u32::MAX) || h > u64::from(u32::MAX) || total_pixels > max_pixels {
        return Err(HwpEngineError::LimitExceeded(format!(
            "PNG pixel count {total_pixels} ({w}x{h}) exceeds max_pixels limit {max_pixels}"
        )));
    }
    let mut img = RgbaImage::from_pixel(w as u32, h as u32, Rgba([255, 255, 255, 255]));
    for plane in &page.tree.planes {
        raster_nodes(&mut img, &plane.nodes, scale, 0);
    }
    let mut out = Vec::new();
    img.write_to(&mut Cursor::new(&mut out), ImageFormat::Png)
        .map_err(|err| HwpEngineError::RenderError(format!("PNG encode failed: {err}")))?;
    Ok(out)
}

pub fn render_paint_document_to_pngs(paint: &PaintDocument, dpi: f32) -> Result<Vec<Vec<u8>>> {
    let mut out = Vec::with_capacity(paint.pages.len());
    for page in &paint.pages {
        out.push(render_paint_page_to_png_with_options(
            page,
            &paint.resources,
            dpi,
            16_777_216,
        )?);
    }
    Ok(out)
}

/// Renders a [`PaintDocument`] to PDF 1.7 bytes via `rhwp::renderer::pdf::svgs_to_pdf_with_options`
/// (with a deterministic `pdf-writer` fallback if the environment has no registered fonts).
pub fn render_paint_document_to_pdf_with_fonts(
    paint: &PaintDocument,
    options: &PdfRenderOptions,
    _font_env: &FontEnvironment,
) -> Result<Vec<u8>> {
    if paint.pages.is_empty() {
        return Err(HwpEngineError::RenderError(
            "cannot export PDF with zero pages".to_string(),
        ));
    }
    let svgs = render_paint_document_to_svg(paint);
    let rhwp_opts = rhwp::renderer::pdf::PdfExportOptions {
        embed_text: !options.text_as_paths,
        ..rhwp::renderer::pdf::PdfExportOptions::default()
    };
    if let Ok(pdf) = rhwp::renderer::pdf::svgs_to_pdf_with_options(&svgs, &rhwp_opts) {
        if pdf.starts_with(b"%PDF-1.") {
            return Ok(pdf);
        }
    }
    Ok(write_fallback_pdf(paint, options))
}

fn write_fallback_pdf(paint: &PaintDocument, options: &PdfRenderOptions) -> Vec<u8> {
    use pdf_writer::{Content, Finish, Name, Pdf, Rect, Ref};

    let mut pdf = Pdf::new();
    let catalog_id = Ref::new(1);
    let pages_id = Ref::new(2);
    let font_id = Ref::new(3);
    let mut next_id = 4i32;

    let mut page_ids = Vec::with_capacity(paint.pages.len());
    for _ in &paint.pages {
        page_ids.push(Ref::new(next_id));
        next_id += 2;
    }

    pdf.catalog(catalog_id).pages(pages_id);
    pdf.pages(pages_id)
        .kids(page_ids.iter().copied())
        .count(page_ids.len() as i32);
    pdf.type1_font(font_id).base_font(Name(b"Helvetica"));

    let px_to_pt = 72.0 / 96.0;
    for (idx, page) in paint.pages.iter().enumerate() {
        let pid = page_ids[idx];
        let cid = Ref::new(pid.get() + 1);
        let pw = (page.width_px * px_to_pt) as f32;
        let ph = (page.height_px * px_to_pt) as f32;
        let mut pg = pdf.page(pid);
        pg.media_box(Rect::new(0.0, 0.0, pw, ph));
        pg.parent(pages_id);
        pg.contents(cid);
        pg.resources().fonts().pair(Name(b"F1"), font_id);
        pg.finish();

        let mut content = Content::new();
        content.set_fill_rgb(1.0, 1.0, 1.0);
        content.rect(0.0, 0.0, pw, ph).fill_nonzero();
        for plane in &page.tree.planes {
            emit_pdf_nodes(&plane.nodes, &mut content, ph, px_to_pt as f32, 0);
        }
        let raw = content.finish();
        if options.compress_streams {
            let compressed = crate::deflate::deflate_zlib(&raw);
            let mut stream = pdf.stream(cid, &compressed);
            stream.filter(pdf_writer::Filter::FlateDecode);
            stream.finish();
        } else {
            pdf.stream(cid, &raw).finish();
        }
    }

    pdf.finish()
}

fn emit_pdf_nodes(
    nodes: &[SceneNode],
    content: &mut pdf_writer::Content,
    page_h_pt: f32,
    px_to_pt: f32,
    depth: usize,
) {
    if depth >= MAX_SCENE_DEPTH {
        return;
    }
    for node in nodes {
        match node {
            SceneNode::Group { children } => {
                emit_pdf_nodes(children, content, page_h_pt, px_to_pt, depth + 1)
            }
            SceneNode::Leaf { commands } => {
                for cmd in commands {
                    match cmd.get("cmd").and_then(Value::as_str) {
                        Some("fillRect") => {
                            if let (Some(r), Some(rgba)) =
                                (cmd.get("rect"), brush_primary_rgba(cmd.get("brush")))
                            {
                                let x = num(r, "x") as f32 * px_to_pt;
                                let w = num(r, "width") as f32 * px_to_pt;
                                let h = num(r, "height") as f32 * px_to_pt;
                                let y = page_h_pt - (num(r, "y") as f32 * px_to_pt) - h;
                                content.set_fill_rgb(
                                    rgba[0] as f32 / 255.0,
                                    rgba[1] as f32 / 255.0,
                                    rgba[2] as f32 / 255.0,
                                );
                                content.rect(x, y, w, h).fill_nonzero();
                            }
                        }
                        Some("strokeLine") => {
                            let rgba = color_rgba(cmd.get("color"));
                            let sw = (cmd.get("stroke").map(|s| num(s, "width")).unwrap_or(1.0)
                                as f32
                                * px_to_pt)
                                .max(0.25);
                            content.set_stroke_rgb(
                                rgba[0] as f32 / 255.0,
                                rgba[1] as f32 / 255.0,
                                rgba[2] as f32 / 255.0,
                            );
                            content.set_line_width(sw);
                            content
                                .move_to(
                                    num(cmd, "x1") as f32 * px_to_pt,
                                    page_h_pt - num(cmd, "y1") as f32 * px_to_pt,
                                )
                                .line_to(
                                    num(cmd, "x2") as f32 * px_to_pt,
                                    page_h_pt - num(cmd, "y2") as f32 * px_to_pt,
                                )
                                .stroke();
                        }
                        Some("drawText") => {
                            let text = cmd.get("text").and_then(Value::as_str).unwrap_or("");
                            if text.is_empty() {
                                continue;
                            }
                            let rgba = color_rgba(cmd.get("color"));
                            let fs = (num(cmd, "font_size_px") as f32 * px_to_pt).max(4.0);
                            let x = num(cmd, "x") as f32 * px_to_pt;
                            let y = page_h_pt - num(cmd, "y") as f32 * px_to_pt;
                            let ascii_safe: Vec<u8> = text
                                .bytes()
                                .map(|b| if (0x20..=0x7E).contains(&b) { b } else { b' ' })
                                .collect();
                            content.set_fill_rgb(
                                rgba[0] as f32 / 255.0,
                                rgba[1] as f32 / 255.0,
                                rgba[2] as f32 / 255.0,
                            );
                            content.begin_text();
                            content.set_font(pdf_writer::Name(b"F1"), fs);
                            content.next_line(x, y);
                            content.show(pdf_writer::Str(&ascii_safe));
                            content.end_text();
                        }
                        _ => {}
                    }
                }
            }
        }
    }
}

fn emit_para_html(p: &Paragraph, options: &SemanticHtmlOptions, out: &mut String, depth: usize) {
    if depth >= MAX_SCENE_DEPTH {
        return;
    }
    out.push_str("<p>");
    for run in &p.runs {
        if !run.text.is_empty() {
            out.push_str(&xml_escape(&run.text));
        }
        if let Some(ctrl) = &run.control {
            match ctrl {
                InlineControl::Table(tbl) => {
                    out.push_str("<table>");
                    for row in &tbl.rows {
                        out.push_str("<tr>");
                        for cell in &row.cells {
                            let tag = if cell.is_header { "th" } else { "td" };
                            let _ = write!(out, "<{tag}>");
                            for cp in &cell.paragraphs {
                                emit_para_html(cp, options, out, depth + 1);
                            }
                            let _ = write!(out, "</{tag}>");
                        }
                        out.push_str("</tr>");
                    }
                    out.push_str("</table>");
                }
                InlineControl::Equation(eq) => {
                    if options.render_equations_svg {
                        let fs = eq.base_size.to_px().clamp(10.0, 48.0);
                        let est_w = ((eq.script.chars().count().max(2) as f64) * fs * 0.62 + 12.0)
                            .clamp(24.0, 640.0);
                        let est_h = (fs * 1.46).clamp(18.0, 120.0);
                        let color_hex = eq.color.to_css_hex();
                        let _ = write!(
                            out,
                            "<svg class=\"hwp-eq-svg\" xmlns=\"http://www.w3.org/2000/svg\" width=\"{est_w:.2}\" height=\"{est_h:.2}\" viewBox=\"0 0 {est_w:.2} {est_h:.2}\"><text x=\"4\" y=\"{:.2}\" font-family=\"serif\" font-size=\"{fs:.2}\" fill=\"{color_hex}\">{}</text></svg>",
                            fs * 1.15,
                            xml_escape(&eq.script)
                        );
                    } else {
                        let _ = write!(
                            out,
                            "<span class=\"hwp-eq\">{}</span>",
                            xml_escape(&eq.script)
                        );
                    }
                }
                InlineControl::Field(fld) if !fld.text.is_empty() => {
                    out.push_str(&xml_escape(&fld.text));
                }
                InlineControl::Footnote(fn_obj) => {
                    let kind = if fn_obj.is_endnote {
                        "endnote"
                    } else {
                        "footnote"
                    };
                    let _ = write!(out, "<sup data-note=\"{kind}\">{}</sup>", fn_obj.number);
                }
                _ => {}
            }
        }
    }
    out.push_str("</p>\n");
}

pub fn render_document_to_semantic_html(
    doc: &Document,
    options: &SemanticHtmlOptions,
) -> Result<String> {
    let mut out = String::new();
    let lang = if options.lang.trim().is_empty() {
        "ko"
    } else {
        options.lang.trim()
    };
    let _ = write!(
        out,
        "<!DOCTYPE html><html lang=\"{}\"><head><meta charset=\"utf-8\">",
        xml_escape(lang)
    );
    if options.include_metadata && !doc.summary.title.is_empty() {
        let _ = write!(out, "<title>{}</title>", xml_escape(&doc.summary.title));
    }
    if options.embed_styles {
        out.push_str("<style>body{font-family:sans-serif;line-height:1.6;}table{border-collapse:collapse;}td,th{border:1px solid #cbd5e1;padding:4px 8px;}</style>");
    }
    out.push_str("</head><body>\n");
    for sec in &doc.sections {
        out.push_str("<section>\n");
        for p in &sec.paragraphs {
            emit_para_html(p, options, &mut out, 0);
        }
        out.push_str("</section>\n");
    }
    out.push_str("</body></html>\n");
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::hwp_engine::rhwp_compat::paint::{
        PaintPage, PaintPlane, RenderProfile, SceneLayerTree, ScenePlane,
    };
    use serde_json::json;

    #[test]
    fn draw_inline_image_rejects_svg_attribute_injection_in_base64() {
        let mut paint_doc = PaintDocument::new(1, RenderProfile::Print);
        paint_doc.pages.push(PaintPage {
            page_index: 0,
            width_px: 595.0,
            height_px: 842.0,
            tree: SceneLayerTree {
                schema_version: 2,
                revision: 1,
                page_index: 0,
                width_px: 595.0,
                height_px: 842.0,
                profile: RenderProfile::Print,
                planes: vec![ScenePlane {
                    plane: PaintPlane::FlowContent,
                    nodes: vec![SceneNode::Leaf {
                        commands: vec![json!({
                            "cmd": "drawInlineImage",
                            "rect": { "x": 10.0, "y": 10.0, "width": 100.0, "height": 50.0 },
                            "mime": "image/png",
                            "data_base64": "AAAA\"/><script>alert(1)</script><image href=\""
                        })],
                    }],
                }],
                links: Vec::new(),
            },
        });
        let svgs = render_paint_document_to_svg(&paint_doc);
        assert_eq!(svgs.len(), 1);
        assert!(
            !svgs[0].contains("<script>"),
            "SVG output must never allow attribute breakout from data_base64"
        );
        assert!(
            !svgs[0].contains("alert(1)"),
            "malformed non-base64 payload must not be embedded in SVG"
        );
    }
}
