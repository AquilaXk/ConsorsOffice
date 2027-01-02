//! Extension object property rendering for HWP page layer trees, screen SVG/Canvas and exports.
//!
//! `hwp2x` 0.5.8 projects HWP 5.0 / HWPX pictures, shapes and text boxes onto the legacy
//! `PictureObject` / `ShapeObject` / `TextBoxObject` models. Rotation, flip, crop, padding,
//! pattern/gradient fills, picture tone effects, shadow/glow/reflection/soft-edge and border
//! details are stored in [`HwpSessionMeta::object_props`] by the property dialogs and are applied
//! here on the page layer tree right before rendering:
//!
//! - The augmented v1 tree JSON drives the studio Canvas2D renderer (`getPageLayerTree`).
//! - The same tree is converted into a Paint IR v2 [`crate::hwp_engine::rhwp_compat::PaintDocument`] JSON and deserialized
//!   so SVG, PNG, PDF and print preview share one implementation.
//! - Custom `transformPush` / `transformPop` ops wrap rotated or flipped shapes/text boxes. The
//!   Canvas2D renderer and the conversion below understand them; all other consumers ignore
//!   unknown ops.
//!
//! Caption text is stored in the extended property map (`captionText`) and drawn beside the
//! object according to direction, spacing, width and vertical alignment. GIF/WebP bitmap payloads
//! are decoded through the `image` crate before tone/crop/rotation effects are baked; EMF/WMF
//! controls are vector op streams emitted by the `hwp2x` v1 layout (`emf::parse_emf_to_ops`) and
//! the `image` crate has no EMF/WMF decoder, so pixel effects cannot apply to them without a
//! rasterizer (confirmed boundary; border/shadow still render for legacy picture payloads).

#![allow(
    dead_code,
    reason = "alternate paint and SVG helpers retained for the export render contract"
)]
use std::collections::{BTreeMap, HashMap};

use crate::hwp_engine::rhwp_compat::model::{Document, InlineControl, Paragraph, ShapeKind};
use crate::hwp_engine::rhwp_compat::{EditorSession, PaintDocument, RenderProfile};
use base64::Engine as _;
use image::{Rgba, RgbaImage};
use serde_json::{json, Map, Value};

use super::control_layout::{compute_page_control_layout, HwpControlLayoutItem};
use super::object_props::lookup_object_ext;
use crate::ConsorsOfficeError;

const HU_PER_PX: f64 = 75.0;

fn fnum(map: &Map<String, Value>, key: &str) -> Option<f64> {
    map.get(key)
        .and_then(Value::as_f64)
        .filter(|v| v.is_finite())
}

fn inum(map: &Map<String, Value>, key: &str) -> Option<i64> {
    map.get(key).and_then(Value::as_i64)
}

fn bval(map: &Map<String, Value>, key: &str) -> Option<bool> {
    map.get(key).and_then(Value::as_bool)
}

fn sval<'a>(map: &'a Map<String, Value>, key: &str) -> Option<&'a str> {
    map.get(key).and_then(Value::as_str)
}

fn ext_map(value: &Value) -> Option<&Map<String, Value>> {
    value.as_object()
}

fn color_obj(r: u8, g: u8, b: u8, alpha: u8) -> Value {
    if alpha == 255 {
        json!({"r": r, "g": g, "b": b})
    } else {
        json!({"r": r, "g": g, "b": b, "a": alpha})
    }
}

fn color_ref_obj(color: crate::hwp_engine::rhwp_compat::ColorRef, alpha: u8) -> Value {
    color_obj(color.r, color.g, color.b, alpha)
}

fn alpha_from_transparency(percent: i64) -> u8 {
    let pct = percent.clamp(0, 100) as f64;
    ((100.0 - pct) * 2.55).round().clamp(0.0, 255.0) as u8
}

fn hex_bgr(raw: u32) -> crate::hwp_engine::rhwp_compat::ColorRef {
    crate::hwp_engine::rhwp_compat::ColorRef::from_hwp_bgr(raw)
}

// ---------------------------------------------------------------------------
// Object resolution per page
// ---------------------------------------------------------------------------

#[derive(Debug, Clone)]
enum ResolvedObject<'a> {
    Picture {
        pic: &'a crate::hwp_engine::rhwp_compat::model::PictureObject,
    },
    Shape {
        shape: &'a crate::hwp_engine::rhwp_compat::model::ShapeObject,
    },
    TextBox {
        tb: &'a crate::hwp_engine::rhwp_compat::model::TextBoxObject,
    },
}

struct ResolvedItem<'a> {
    item: &'a HwpControlLayoutItem,
    object: ResolvedObject<'a>,
    ext: Option<&'a Value>,
}

fn paragraph_visual_objects(paragraph: &Paragraph) -> Vec<(&'static str, usize, &InlineControl)> {
    let mut out = Vec::new();
    let mut shape_ord = 0usize;
    let mut textbox_ord = 0usize;
    for run in &paragraph.runs {
        let Some(control) = &run.control else {
            continue;
        };
        match control {
            InlineControl::Shape(_) => {
                out.push(("shape", shape_ord, control));
                shape_ord += 1;
            }
            InlineControl::TextBox(_) => {
                out.push(("shape", textbox_ord, control));
                textbox_ord += 1;
            }
            _ => {}
        }
    }
    out
}

fn resolve_page_objects<'a>(
    doc: &'a Document,
    props: &'a BTreeMap<String, Value>,
    items: &'a [HwpControlLayoutItem],
) -> Vec<ResolvedItem<'a>> {
    let mut cursors: HashMap<(usize, usize), usize> = HashMap::new();
    let mut resolved = Vec::new();
    for item in items {
        let (Some(sec), Some(para), Some(control_idx)) =
            (item.sec_idx, item.para_idx, item.control_idx)
        else {
            continue;
        };
        let Some(paragraph) = doc.sections.get(sec).and_then(|s| s.paragraphs.get(para)) else {
            continue;
        };
        match item.kind {
            "image" => {
                let pictures: Vec<&crate::hwp_engine::rhwp_compat::model::PictureObject> =
                    paragraph
                        .runs
                        .iter()
                        .filter_map(|run| match run.control.as_ref() {
                            Some(InlineControl::Picture(pic)) => Some(pic),
                            _ => None,
                        })
                        .collect();
                let Some(pic) = pictures.get(control_idx) else {
                    continue;
                };
                let ext = lookup_object_ext(props, doc, sec, para, "picture", control_idx);
                resolved.push(ResolvedItem {
                    item,
                    object: ResolvedObject::Picture { pic },
                    ext,
                });
            }
            "shape" | "line" => {
                let objects = paragraph_visual_objects(paragraph);
                let cursor = cursors.entry((sec, para)).or_insert(0);
                let Some((_, ordinal, control)) = objects.get(*cursor) else {
                    continue;
                };
                *cursor += 1;
                match control {
                    InlineControl::Shape(shape) => {
                        let ext = lookup_object_ext(props, doc, sec, para, "shape", *ordinal);
                        resolved.push(ResolvedItem {
                            item,
                            object: ResolvedObject::Shape {
                                shape: shape.as_ref(),
                            },
                            ext,
                        });
                    }
                    InlineControl::TextBox(tb) => {
                        let ext = lookup_object_ext(props, doc, sec, para, "textbox", *ordinal);
                        resolved.push(ResolvedItem {
                            item,
                            object: ResolvedObject::TextBox { tb: tb.as_ref() },
                            ext,
                        });
                    }
                    _ => {}
                }
            }
            _ => {}
        }
    }
    resolved
}

// ---------------------------------------------------------------------------
// Matrix helpers for transformPush / transformPop
// ---------------------------------------------------------------------------

/// 2x3 affine matrix `[a, b, c, d, e, f]` mapping `(x, y) -> (a*x + c*y + e, b*x + d*y + f)`.
fn transform_rotation_flip(
    cx: f64,
    cy: f64,
    angle_deg: f64,
    flip_h: bool,
    flip_v: bool,
) -> Option<[f64; 6]> {
    let angle = if angle_deg.is_finite() {
        angle_deg.rem_euclid(360.0)
    } else {
        0.0
    };
    if angle.abs() <= 1e-9 && !flip_h && !flip_v {
        return None;
    }
    let rad = angle.to_radians();
    let (sin_a, cos_a) = rad.sin_cos();
    let sx = if flip_h { -1.0 } else { 1.0 };
    let sy = if flip_v { -1.0 } else { 1.0 };
    // Rotate around (cx, cy) after flipping around the same centre.
    let a = cos_a * sx;
    let b = sin_a * sx;
    let c = -sin_a * sy;
    let d = cos_a * sy;
    let e = cx - a * cx - c * cy;
    let f = cy - b * cx - d * cy;
    Some([a, b, c, d, e, f])
}

fn transform_push_op(matrix: [f64; 6]) -> Value {
    json!({
        "op": "transformPush",
        "a": matrix[0],
        "b": matrix[1],
        "c": matrix[2],
        "d": matrix[3],
        "e": matrix[4],
        "f": matrix[5],
    })
}

fn transform_pop_op() -> Value {
    json!({"op": "transformPop"})
}

// ---------------------------------------------------------------------------
// Geometry helpers on v1 tree ops
// ---------------------------------------------------------------------------

fn op_bbox(op: &Value) -> Option<(f64, f64, f64, f64)> {
    match op.get("op").and_then(Value::as_str)? {
        "fillRect" | "drawImage" => {
            let x = finite_field(op, "x")?;
            let y = finite_field(op, "y")?;
            let w = finite_field(op, "width")?;
            let h = finite_field(op, "height")?;
            Some((x, y, w, h))
        }
        "drawEllipse" => {
            let cx = finite_field(op, "cx")?;
            let cy = finite_field(op, "cy")?;
            let rx = finite_field(op, "rx")?;
            let ry = finite_field(op, "ry")?;
            Some((cx - rx, cy - ry, rx * 2.0, ry * 2.0))
        }
        "strokeLine" => {
            let x1 = finite_field(op, "x1")?;
            let y1 = finite_field(op, "y1")?;
            let x2 = finite_field(op, "x2")?;
            let y2 = finite_field(op, "y2")?;
            let x = x1.min(x2);
            let y = y1.min(y2);
            Some((x, y, (x2 - x1).abs(), (y2 - y1).abs()))
        }
        "fillPath" | "strokePath" => path_bbox(op.get("cmds")?.as_array()?),
        _ => None,
    }
}

fn finite_field(op: &Value, key: &str) -> Option<f64> {
    op.get(key)
        .and_then(Value::as_f64)
        .filter(|v| v.is_finite())
}

fn path_bbox(cmds: &[Value]) -> Option<(f64, f64, f64, f64)> {
    let mut min_x = f64::INFINITY;
    let mut min_y = f64::INFINITY;
    let mut max_x = f64::NEG_INFINITY;
    let mut max_y = f64::NEG_INFINITY;
    for cmd in cmds {
        for key in ["x", "x1", "x2"] {
            if let Some(v) = cmd
                .get(key)
                .and_then(Value::as_f64)
                .filter(|v| v.is_finite())
            {
                min_x = min_x.min(v);
                max_x = max_x.max(v);
            }
        }
        for key in ["y", "y1", "y2"] {
            if let Some(v) = cmd
                .get(key)
                .and_then(Value::as_f64)
                .filter(|v| v.is_finite())
            {
                min_y = min_y.min(v);
                max_y = max_y.max(v);
            }
        }
    }
    if !min_x.is_finite() || !min_y.is_finite() {
        return None;
    }
    Some((min_x, min_y, max_x - min_x, max_y - min_y))
}

fn bbox_close(a: (f64, f64, f64, f64), b: (f64, f64, f64, f64), tol: f64) -> bool {
    (a.0 - b.0).abs() <= tol
        && (a.1 - b.1).abs() <= tol
        && (a.2 - b.2).abs() <= tol
        && (a.3 - b.3).abs() <= tol
}

fn item_bbox(item: &HwpControlLayoutItem) -> (f64, f64, f64, f64) {
    (item.x, item.y, item.w, item.h)
}

fn plane_name_for_code(plane: i32) -> &'static str {
    match plane {
        0 => "background",
        1 => "behindText",
        2 => "body",
        3 => "inFrontOfText",
        _ => "body",
    }
}

// ---------------------------------------------------------------------------
// Bitmap processing for pictures
// ---------------------------------------------------------------------------

fn decode_image_op(op: &Value) -> Option<RgbaImage> {
    // Decode by payload signature so GIF/WebP payloads (including ones whose legacy mime label
    // says image/png) get the same crop/flip/tone/effect pipeline as PNG/JPEG. SVG and vector
    // metafile payloads (EMF/WMF) fail here and keep the legacy op unchanged.
    let b64 = op.get("data_base64").and_then(Value::as_str)?;
    let bytes = base64::engine::general_purpose::STANDARD.decode(b64).ok()?;
    let img = image::load_from_memory(&bytes).ok()?;
    Some(img.to_rgba8())
}

fn encode_png_base64(image: &RgbaImage) -> Option<String> {
    let mut bytes = Vec::new();
    {
        let mut cursor = std::io::Cursor::new(&mut bytes);
        image.write_to(&mut cursor, image::ImageFormat::Png).ok()?;
    }
    Some(base64::engine::general_purpose::STANDARD.encode(bytes))
}

fn rotate_rgba(image: &RgbaImage, angle_deg: f64) -> RgbaImage {
    let angle = angle_deg.rem_euclid(360.0);
    if angle < 1e-6 {
        return image.clone();
    }
    if (angle - 90.0).abs() < 1e-3 {
        return image::imageops::rotate90(image);
    }
    if (angle - 180.0).abs() < 1e-3 {
        return image::imageops::rotate180(image);
    }
    if (angle - 270.0).abs() < 1e-3 {
        return image::imageops::rotate270(image);
    }
    let (w, h) = image.dimensions();
    let rad = angle.to_radians();
    let (sin_a, cos_a) = rad.sin_cos();
    let new_w = (w as f64 * cos_a.abs() + h as f64 * sin_a.abs())
        .ceil()
        .max(1.0) as u32;
    let new_h = (w as f64 * sin_a.abs() + h as f64 * cos_a.abs())
        .ceil()
        .max(1.0) as u32;
    let mut out = RgbaImage::from_pixel(new_w, new_h, Rgba([0, 0, 0, 0]));
    let cx = (w as f64) * 0.5;
    let cy = (h as f64) * 0.5;
    let ncx = (new_w as f64) * 0.5;
    let ncy = (new_h as f64) * 0.5;
    for oy in 0..new_h {
        for ox in 0..new_w {
            let dx = ox as f64 + 0.5 - ncx;
            let dy = oy as f64 + 0.5 - ncy;
            // Inverse rotation (clockwise forward rotation -> counter-clockwise sampling).
            let sx = dx * cos_a + dy * sin_a + cx - 0.5;
            let sy = -dx * sin_a + dy * cos_a + cy - 0.5;
            let x0 = sx.floor() as i64;
            let y0 = sy.floor() as i64;
            let fx = sx - x0 as f64;
            let fy = sy - y0 as f64;
            let mut acc = [0.0f64; 4];
            for (ddx, ddy, wgt) in [
                (0i64, 0i64, (1.0 - fx) * (1.0 - fy)),
                (1, 0, fx * (1.0 - fy)),
                (0, 1, (1.0 - fx) * fy),
                (1, 1, fx * fy),
            ] {
                let px = x0 + ddx;
                let py = y0 + ddy;
                if px < 0 || py < 0 || px >= i64::from(w) || py >= i64::from(h) {
                    continue;
                }
                let p = image.get_pixel(px as u32, py as u32);
                for c in 0..4 {
                    acc[c] += f64::from(p[c]) * wgt;
                }
            }
            out.put_pixel(
                ox,
                oy,
                Rgba([
                    acc[0].round().clamp(0.0, 255.0) as u8,
                    acc[1].round().clamp(0.0, 255.0) as u8,
                    acc[2].round().clamp(0.0, 255.0) as u8,
                    acc[3].round().clamp(0.0, 255.0) as u8,
                ]),
            );
        }
    }
    out
}

fn apply_tone_effect(
    image: &mut RgbaImage,
    brightness: i64,
    contrast: i64,
    effect: Option<&str>,
    transparency: i64,
) {
    let contrast_c = (contrast.clamp(-100, 100) as f64) * 2.55;
    let contrast_factor = (259.0 * (contrast_c + 255.0)) / (255.0 * (259.0 - contrast_c));
    let brightness_delta = (brightness.clamp(-100, 100) as f64) * 2.55;
    let alpha_scale = if transparency > 0 {
        (100.0 - transparency.clamp(0, 100) as f64) / 100.0
    } else {
        1.0
    };
    for pixel in image.pixels_mut() {
        let mut r = pixel[0] as f64;
        let mut g = pixel[1] as f64;
        let mut b = pixel[2] as f64;
        if matches!(effect, Some("GrayScale")) {
            let luma = 0.299 * r + 0.587 * g + 0.114 * b;
            r = luma;
            g = luma;
            b = luma;
        } else if matches!(effect, Some("BlackWhite")) {
            let luma = 0.299 * r + 0.587 * g + 0.114 * b;
            let v = if luma >= 128.0 { 255.0 } else { 0.0 };
            r = v;
            g = v;
            b = v;
        } else if matches!(effect, Some("Pattern8x8")) {
            // Approximate the 8x8 ordered pattern with an ordered Bayer threshold.
            let luma = 0.299 * r + 0.587 * g + 0.114 * b;
            let v = if luma >= 128.0 { 255.0 } else { 0.0 };
            r = v;
            g = v;
            b = v;
        }
        let apply = |v: f64| -> u8 {
            ((v + brightness_delta - 128.0) * contrast_factor + 128.0)
                .round()
                .clamp(0.0, 255.0) as u8
        };
        pixel[0] = apply(r);
        pixel[1] = apply(g);
        pixel[2] = apply(b);
        if alpha_scale < 1.0 {
            pixel[3] = (f64::from(pixel[3]) * alpha_scale).round() as u8;
        }
    }
}

fn apply_soft_edge(image: &mut RgbaImage, size_percent: i64) {
    if size_percent <= 0 {
        return;
    }
    let (w, h) = image.dimensions();
    let radius = ((w.min(h) as f64) * (size_percent.clamp(0, 100) as f64) / 100.0 * 0.18).max(1.0);
    for y in 0..h {
        for x in 0..w {
            let edge = x.min(y).min(w - 1 - x).min(h - 1 - y) as f64;
            if edge >= radius {
                continue;
            }
            let factor = (edge / radius).clamp(0.0, 1.0);
            let p = image.get_pixel_mut(x, y);
            p[3] = (f64::from(p[3]) * factor).round() as u8;
        }
    }
}

struct PictureBitmap {
    image: RgbaImage,
    /// Cropped bitmap dimensions before rotation/flip.
    pre_width: u32,
    pre_height: u32,
}

fn transform_picture_bitmap(op: &Value, ext: &Map<String, Value>) -> Option<PictureBitmap> {
    let mut image = decode_image_op(op)?;
    // Crop values are HWPUNIT; 75 HU = 1 CSS px at 96 DPI.
    let crop_left = fnum(ext, "cropLeft").unwrap_or(0.0) / HU_PER_PX;
    let crop_top = fnum(ext, "cropTop").unwrap_or(0.0) / HU_PER_PX;
    let crop_right = fnum(ext, "cropRight").unwrap_or(0.0) / HU_PER_PX;
    let crop_bottom = fnum(ext, "cropBottom").unwrap_or(0.0) / HU_PER_PX;
    let (iw, ih) = image.dimensions();
    let x0 = crop_left.max(0.0).round() as u32;
    let y0 = crop_top.max(0.0).round() as u32;
    let x1 = (f64::from(iw) - crop_right.max(0.0)).round().max(0.0) as u32;
    let y1 = (f64::from(ih) - crop_bottom.max(0.0)).round().max(0.0) as u32;
    if x1 > x0 + 1 && y1 > y0 + 1 && (x0 > 0 || y0 > 0 || x1 < iw || y1 < ih) {
        image = image::imageops::crop_imm(&image, x0, y0, x1 - x0, y1 - y0).to_image();
    }
    if bval(ext, "horzFlip").unwrap_or(false) {
        image = image::imageops::flip_horizontal(&image);
    }
    if bval(ext, "vertFlip").unwrap_or(false) {
        image = image::imageops::flip_vertical(&image);
    }
    let brightness = inum(ext, "brightness").unwrap_or(0);
    let contrast = inum(ext, "contrast").unwrap_or(0);
    let effect = sval(ext, "effect");
    let transparency = inum(ext, "transparency").unwrap_or(0);
    apply_tone_effect(&mut image, brightness, contrast, effect, transparency);
    if bval(ext, "softEdgeEnabled").unwrap_or(false) {
        apply_soft_edge(&mut image, inum(ext, "softEdgeSize").unwrap_or(0));
    }
    let pre_width = image.width();
    let pre_height = image.height();
    let rotation = fnum(ext, "rotationAngle").unwrap_or(0.0);
    image = rotate_rgba(&image, rotation);
    Some(PictureBitmap {
        image,
        pre_width: pre_width.max(1),
        pre_height: pre_height.max(1),
    })
}

fn rounded_rect_cmds(x: f64, y: f64, w: f64, h: f64, radius: f64) -> Vec<Value> {
    let r = radius.clamp(0.0, w.min(h) * 0.5);
    if r <= 0.01 {
        return vec![
            json!({"c": "moveTo", "x": x, "y": y}),
            json!({"c": "lineTo", "x": x + w, "y": y}),
            json!({"c": "lineTo", "x": x + w, "y": y + h}),
            json!({"c": "lineTo", "x": x, "y": y + h}),
            json!({"c": "close"}),
        ];
    }
    let k = 0.552_284_749_8 * r;
    vec![
        json!({"c": "moveTo", "x": x + r, "y": y}),
        json!({"c": "lineTo", "x": x + w - r, "y": y}),
        json!({"c": "curveTo", "x1": x + w - r + k, "y1": y, "x2": x + w, "y2": y + r - k, "x": x + w, "y": y + r}),
        json!({"c": "lineTo", "x": x + w, "y": y + h - r}),
        json!({"c": "curveTo", "x1": x + w, "y1": y + h - r + k, "x2": x + w - r + k, "y2": y + h, "x": x + w - r, "y": y + h}),
        json!({"c": "lineTo", "x": x + r, "y": y + h}),
        json!({"c": "curveTo", "x1": x + r - k, "y1": y + h, "x2": x, "y2": y + h - r + k, "x": x, "y": y + h - r}),
        json!({"c": "lineTo", "x": x, "y": y + r}),
        json!({"c": "curveTo", "x1": x, "y1": y + r - k, "x2": x + r - k, "y2": y, "x": x + r, "y": y}),
        json!({"c": "close"}),
    ]
}

fn ellipse_cmds(cx: f64, cy: f64, rx: f64, ry: f64) -> Vec<Value> {
    let kx = 0.552_284_749_8 * rx;
    let ky = 0.552_284_749_8 * ry;
    vec![
        json!({"c": "moveTo", "x": cx + rx, "y": cy}),
        json!({"c": "curveTo", "x1": cx + rx, "y1": cy + ky, "x2": cx + kx, "y2": cy + ry, "x": cx, "y": cy + ry}),
        json!({"c": "curveTo", "x1": cx - kx, "y1": cy + ry, "x2": cx - rx, "y2": cy + ky, "x": cx - rx, "y": cy}),
        json!({"c": "curveTo", "x1": cx - rx, "y1": cy - ky, "x2": cx - kx, "y2": cy - ry, "x": cx, "y": cy - ry}),
        json!({"c": "curveTo", "x1": cx + kx, "y1": cy - ry, "x2": cx + rx, "y2": cy - ky, "x": cx + rx, "y": cy}),
        json!({"c": "close"}),
    ]
}

fn hatch_style_name(pattern_type: i64) -> Option<&'static str> {
    match pattern_type {
        0 => Some("Horizontal"),
        1 => Some("Vertical"),
        2 => Some("BackSlash"),
        3 => Some("Slash"),
        4 => Some("Cross"),
        5 => Some("CrossDiagonal"),
        _ => None,
    }
}

fn border_style_from_line_type(line_type: i64) -> Option<&'static str> {
    match line_type {
        0 | 1 => None,
        2 => Some("Dash"),
        3 => Some("Dot"),
        4 => Some("DashDot"),
        5 => Some("DashDotDot"),
        6 => Some("LongDash"),
        7 => Some("CircleDot"),
        8 => Some("DoubleSlim"),
        9 => Some("SlimThick"),
        10 => Some("ThickSlim"),
        11 => Some("SlimThickSlim"),
        12 => Some("Dash"),
        13 => Some("Dot"),
        14 => Some("DashDot"),
        15 => Some("DashDotDot"),
        16 => Some("LongDash"),
        17 => Some("Dash"),
        _ => None,
    }
}

fn gradient_angle(ext: &Map<String, Value>) -> f64 {
    let angle = fnum(ext, "gradientAngle").unwrap_or(0.0);
    if angle.abs() > 1e-6 {
        return angle;
    }
    match inum(ext, "gradientType").unwrap_or(1) {
        1 => 0.0,
        2 => 90.0,
        3 => 45.0,
        4 => 135.0,
        5 => 90.0,
        6 => 0.0,
        7 => 45.0,
        _ => 0.0,
    }
}

/// HWP shape gradient presets 5..=7 (from center / classic / narcissus) are radial-family
/// fills; 1..=4 are linear presets (conch/horizontal/right diagonal/left diagonal).
fn is_radial_gradient(gradient_type: i64) -> bool {
    matches!(gradient_type, 5..=7)
}

fn radial_gradient_radius(x: f64, y: f64, w: f64, h: f64, cx: f64, cy: f64) -> f64 {
    [(x, y), (x + w, y), (x, y + h), (x + w, y + h)]
        .into_iter()
        .map(|(px, py)| (px - cx).hypot(py - cy))
        .fold(1.0f64, f64::max)
        .max(1.0)
}
fn caption_font(
    doc: &Document,
) -> (
    String,
    f64,
    crate::hwp_engine::rhwp_compat::ColorRef,
    bool,
    bool,
) {
    let cs = doc.doc_info.char_shape(0);
    let family = doc.doc_info.font_name(cs.font_ids[0]).trim();
    let family = if family.is_empty() {
        "Noto Sans KR".to_string()
    } else {
        family.to_string()
    };
    let size_px = cs.base_size.to_px().clamp(6.0, 200.0);
    (family, size_px, cs.text_color, cs.bold, cs.italic)
}

fn caption_char_width(ch: char, font_size: f64) -> f64 {
    if ch == ' ' {
        font_size * 0.32
    } else if ch == '\t' {
        font_size * 1.2
    } else if ch.is_ascii() {
        font_size * 0.56
    } else {
        font_size
    }
}

fn wrap_caption_text(text: &str, max_width: f64, font_size: f64) -> Vec<String> {
    let limit = max_width.max(font_size);
    let mut lines = Vec::new();
    for raw_line in text.split(['\n', '\r']) {
        let mut current = String::new();
        let mut width = 0.0f64;
        for ch in raw_line.chars() {
            let cw = caption_char_width(ch, font_size);
            if !current.is_empty() && width + cw > limit {
                lines.push(std::mem::take(&mut current));
                width = 0.0;
                if ch == ' ' {
                    continue;
                }
            }
            current.push(ch);
            width += cw;
        }
        lines.push(current);
    }
    if lines.is_empty() {
        lines.push(String::new());
    }
    lines
}

fn caption_line_width(line: &str, font_size: f64) -> f64 {
    line.chars()
        .map(|ch| caption_char_width(ch, font_size))
        .sum()
}

/// Emits caption text runs relative to `box_geom` in the page CSS pixel frame.
fn emit_caption_ops(
    out: &mut Vec<Value>,
    doc: &Document,
    ext: &Map<String, Value>,
    box_geom: (f64, f64, f64, f64),
) {
    let Some(text) = sval(ext, "captionText") else {
        return;
    };
    if text.trim().is_empty() || !bval(ext, "hasCaption").unwrap_or(true) {
        return;
    }
    let (x, y, w, h) = box_geom;
    if ![x, y, w, h].iter().all(|v| v.is_finite()) || w <= 0.0 || h <= 0.0 {
        return;
    }
    let direction = sval(ext, "captionDirection").unwrap_or("Bottom");
    let vert = sval(ext, "captionVertAlign").unwrap_or("Top");
    let spacing = fnum(ext, "captionSpacing").unwrap_or(0.0).max(0.0) / HU_PER_PX;
    let mut width = match fnum(ext, "captionWidth") {
        Some(hu) if hu > 0.0 => hu / HU_PER_PX,
        _ => w,
    };
    if let Some(max_hu) = fnum(ext, "captionMaxWidth").filter(|v| *v > 0.0) {
        width = width.min(max_hu / HU_PER_PX);
    }
    let width = width.max(8.0);
    let (family, font_size, color, bold, italic) = caption_font(doc);
    let line_height = (font_size * 1.4).max(font_size + 2.0);
    let lines = wrap_caption_text(text, width, font_size);
    let block_h = lines.len() as f64 * line_height;
    let (origin_x, top) = match direction {
        "Top" => (x, y - spacing - block_h),
        "Left" => (
            x - spacing - width,
            match vert {
                "Center" => y + (h - block_h) * 0.5,
                "Bottom" => y + h - block_h,
                _ => y,
            },
        ),
        "Right" => (
            x + w + spacing,
            match vert {
                "Center" => y + (h - block_h) * 0.5,
                "Bottom" => y + h - block_h,
                _ => y,
            },
        ),
        _ => (x, y + h + spacing),
    };
    for (index, line) in lines.iter().enumerate() {
        if line.is_empty() {
            continue;
        }
        let baseline = top + index as f64 * line_height + font_size * 0.8;
        out.push(json!({
            "op": "textRun",
            "x": origin_x,
            "y": baseline,
            "text": line,
            "font_family": family,
            "font_size_px": font_size,
            "bold": bold,
            "italic": italic,
            "color": color_ref_obj(color, 255),
            "width_px": caption_line_width(line, font_size),
            "underline": false,
            "strikeout": false,
        }));
    }
}

// ---------------------------------------------------------------------------
// Op generation for shapes / text boxes
// ---------------------------------------------------------------------------

struct FillSpec {
    kind: String,
    bg: crate::hwp_engine::rhwp_compat::ColorRef,
    pat: crate::hwp_engine::rhwp_compat::ColorRef,
    pat_type: i64,
    alpha: u8,
    grad_type: i64,
    grad_angle: f64,
    grad_center_x: f64,
    grad_center_y: f64,
    grad_start: crate::hwp_engine::rhwp_compat::ColorRef,
    grad_end: crate::hwp_engine::rhwp_compat::ColorRef,
}

fn fill_spec(
    ext: &Map<String, Value>,
    shape: Option<&crate::hwp_engine::rhwp_compat::model::ShapeObject>,
) -> FillSpec {
    let legacy_fill = shape.and_then(|s| s.fill_color);
    let kind = sval(ext, "fillType")
        .map(str::to_string)
        .unwrap_or_else(|| {
            if legacy_fill.is_some() {
                "solid".to_string()
            } else {
                "none".to_string()
            }
        });
    let bg = inum(ext, "fillBgColor")
        .and_then(|v| u32::try_from(v).ok())
        .map(hex_bgr)
        .or(legacy_fill)
        .unwrap_or(crate::hwp_engine::rhwp_compat::ColorRef::WHITE);
    let pat = inum(ext, "fillPatColor")
        .and_then(|v| u32::try_from(v).ok())
        .map(hex_bgr)
        .unwrap_or(bg);
    FillSpec {
        kind,
        bg,
        pat,
        pat_type: inum(ext, "fillPatType").unwrap_or(-1),
        alpha: inum(ext, "fillAlpha")
            .map(|v| v.clamp(0, 255) as u8)
            .unwrap_or(255),
        grad_type: inum(ext, "gradientType").unwrap_or(1),
        grad_angle: gradient_angle(ext),
        grad_center_x: fnum(ext, "gradientCenterX")
            .unwrap_or(50.0)
            .clamp(0.0, 100.0),
        grad_center_y: fnum(ext, "gradientCenterY")
            .unwrap_or(50.0)
            .clamp(0.0, 100.0),
        grad_start: inum(ext, "gradientStartColor")
            .and_then(|v| u32::try_from(v).ok())
            .map(hex_bgr)
            .unwrap_or(crate::hwp_engine::rhwp_compat::ColorRef::WHITE),
        grad_end: inum(ext, "gradientEndColor")
            .and_then(|v| u32::try_from(v).ok())
            .map(hex_bgr)
            .unwrap_or(crate::hwp_engine::rhwp_compat::ColorRef::BLACK),
    }
}

fn shape_path_cmds(
    shape_kind: ShapeKind,
    rect_box: (f64, f64, f64, f64),
    round_rate: i64,
) -> Vec<Value> {
    let (x, y, w, h) = rect_box;
    match shape_kind {
        ShapeKind::Ellipse | ShapeKind::Arc => {
            ellipse_cmds(x + w * 0.5, y + h * 0.5, w * 0.5, h * 0.5)
        }
        _ => {
            let radius = if round_rate > 0 {
                w.min(h) * (round_rate.clamp(0, 50) as f64) / 100.0
            } else {
                0.0
            };
            rounded_rect_cmds(x, y, w, h, radius)
        }
    }
}

fn emit_fill_ops(
    out: &mut Vec<Value>,
    fill: &FillSpec,
    rect_box: (f64, f64, f64, f64),
    path: &[Value],
) {
    let (x, y, w, h) = rect_box;
    if fill.kind == "none" {
        return;
    }
    if let Some(style) = (fill.pat_type >= 0)
        .then(|| hatch_style_name(fill.pat_type))
        .flatten()
    {
        out.push(json!({"op": "clipPathPush", "cmds": path}));
        out.push(json!({
            "op": "fillHatch",
            "x": x, "y": y, "width": w, "height": h,
            "style": style,
            "fg": color_ref_obj(fill.pat, fill.alpha),
            "bg": color_ref_obj(fill.bg, fill.alpha),
        }));
        out.push(json!({"op": "clipPathPop"}));
        return;
    }
    if fill.kind == "gradient" {
        out.push(json!({"op": "clipPathPush", "cmds": path}));
        let stops = json!([
            [0.0, color_ref_obj(fill.grad_start, fill.alpha)],
            [1.0, color_ref_obj(fill.grad_end, fill.alpha)],
        ]);
        if is_radial_gradient(fill.grad_type) {
            let cx = x + w * fill.grad_center_x / 100.0;
            let cy = y + h * fill.grad_center_y / 100.0;
            let r = radial_gradient_radius(x, y, w, h, cx, cy);
            out.push(json!({
                "op": "fillRadialGradient",
                "x": x, "y": y, "width": w, "height": h,
                "cx": cx, "cy": cy, "r": r,
                "stops": stops,
            }));
        } else {
            out.push(json!({
                "op": "fillGradient",
                "x": x, "y": y, "width": w, "height": h,
                "angle_deg": fill.grad_angle,
                "stops": stops,
            }));
        }
        out.push(json!({"op": "clipPathPop"}));
        return;
    }
    out.push(json!({
        "op": "fillPath",
        "cmds": path,
        "color": color_ref_obj(fill.bg, fill.alpha),
    }));
}

fn push_shape_effect_ops(
    behind: &mut Vec<Value>,
    after: &mut Vec<Value>,
    ext: &Map<String, Value>,
    path: &[Value],
    rect_box: (f64, f64, f64, f64),
) {
    let (_x, y, w, h) = rect_box;
    let shadow_type = inum(ext, "shadowType").unwrap_or(0);
    if shadow_type != 0 {
        let color = inum(ext, "shadowColor")
            .and_then(|v| u32::try_from(v).ok())
            .map(hex_bgr)
            .unwrap_or(crate::hwp_engine::rhwp_compat::ColorRef::BLACK);
        let alpha = alpha_from_transparency(inum(ext, "shadowTransparency").unwrap_or(0));
        let dx = fnum(ext, "shadowOffsetX").unwrap_or(0.0) / HU_PER_PX;
        let dy = fnum(ext, "shadowOffsetY").unwrap_or(0.0) / HU_PER_PX;
        let shifted: Vec<Value> = path
            .iter()
            .map(|cmd| {
                let mut c = cmd.clone();
                if let Some(v) = c.get("x").and_then(Value::as_f64) {
                    c["x"] = json!(v + dx);
                }
                if let Some(v) = c.get("y").and_then(Value::as_f64) {
                    c["y"] = json!(v + dy);
                }
                for key in ["x1", "x2"] {
                    if let Some(v) = c.get(key).and_then(Value::as_f64) {
                        c[key] = json!(v + dx);
                    }
                }
                for key in ["y1", "y2"] {
                    if let Some(v) = c.get(key).and_then(Value::as_f64) {
                        c[key] = json!(v + dy);
                    }
                }
                c
            })
            .collect();
        behind.push(json!({
            "op": "fillPath",
            "cmds": shifted,
            "color": color_ref_obj(color, alpha),
        }));
    }
    if bval(ext, "glowEnabled").unwrap_or(false) {
        let color = inum(ext, "glowColor")
            .and_then(|v| u32::try_from(v).ok())
            .map(hex_bgr)
            .unwrap_or(crate::hwp_engine::rhwp_compat::ColorRef::WHITE);
        let alpha = alpha_from_transparency(inum(ext, "glowTransparency").unwrap_or(0));
        let spread = fnum(ext, "glowSize").unwrap_or(0.0) / 100.0 * w.min(h) * 0.25;
        for ring in (1..=3).rev() {
            let s = spread * (ring as f64) / 3.0;
            let ring_alpha = (u16::from(alpha) / (ring as u16)).min(255) as u8;
            if s > 0.2 {
                behind.push(json!({
                    "op": "strokePath",
                    "cmds": path,
                    "width": s * 2.0,
                    "color": color_ref_obj(color, ring_alpha),
                }));
            }
        }
    }
    if bval(ext, "softEdgeEnabled").unwrap_or(false) {
        let size = fnum(ext, "softEdgeSize").unwrap_or(0.0);
        let width = size / 100.0 * w.min(h) * 0.08;
        if width > 0.1 {
            behind.push(json!({
                "op": "strokePath",
                "cmds": path,
                "width": width,
                "color": color_ref_obj(crate::hwp_engine::rhwp_compat::ColorRef::BLACK, 64),
            }));
        }
    }
    if bval(ext, "reflectionEnabled").unwrap_or(false) {
        let size = fnum(ext, "reflectionSize").unwrap_or(0.0).clamp(0.0, 100.0);
        let distance = fnum(ext, "reflectionDistance")
            .unwrap_or(0.0)
            .clamp(0.0, 100.0);
        if size > 0.0 {
            let gap = h * distance / 100.0 * 0.25;
            let ry = y + h + gap;
            let refl: Vec<Value> = path
                .iter()
                .rev()
                .map(|cmd| {
                    let mut c = cmd.clone();
                    if c.get("c").and_then(Value::as_str) == Some("close") {
                        return c;
                    }
                    if let Some(v) = c.get("y").and_then(Value::as_f64) {
                        c["y"] = json!(ry + (y + h - v) * size / 100.0);
                    }
                    for key in ["y1", "y2"] {
                        if let Some(v) = c.get(key).and_then(Value::as_f64) {
                            c[key] = json!(ry + (y + h - v) * size / 100.0);
                        }
                    }
                    c
                })
                .collect();
            after.push(json!({
                "op": "fillPath",
                "cmds": refl,
                "color": color_ref_obj(crate::hwp_engine::rhwp_compat::ColorRef::WHITE, 72),
            }));
        }
    }
}

fn emit_shape_border(
    out: &mut Vec<Value>,
    ext: &Map<String, Value>,
    shape: Option<&crate::hwp_engine::rhwp_compat::model::ShapeObject>,
    rect_box: (f64, f64, f64, f64),
    path: &[Value],
) {
    let line_type = inum(ext, "lineType").unwrap_or(-1);
    let (color, width_hu): (crate::hwp_engine::rhwp_compat::ColorRef, i64) = match shape {
        Some(s) => (s.stroke_color, i64::from(s.stroke_width.raw())),
        None => (crate::hwp_engine::rhwp_compat::ColorRef::BLACK, 0),
    };
    let color = inum(ext, "borderColor")
        .and_then(|v| u32::try_from(v).ok())
        .map(hex_bgr)
        .unwrap_or(color);
    let width_hu = inum(ext, "borderWidth").unwrap_or(width_hu);
    let width = (width_hu as f64 / HU_PER_PX).max(0.0);
    if line_type == 0 || width <= 0.0 {
        return;
    }
    let style = border_style_from_line_type(if line_type < 0 { 1 } else { line_type });
    if let Some(style) = style {
        // Dashed/dotted rectangle borders use explicit edge lines so the v1/v2 stroke style survives.
        let (x, y, w, h) = rect_box;
        let edges = [
            (x, y, x + w, y),
            (x + w, y, x + w, y + h),
            (x + w, y + h, x, y + h),
            (x, y + h, x, y),
        ];
        for (x1, y1, x2, y2) in edges {
            out.push(json!({
                "op": "strokeLine",
                "x1": x1, "y1": y1, "x2": x2, "y2": y2,
                "width": width,
                "color": color_ref_obj(color, 255),
                "style": style,
            }));
        }
    } else {
        out.push(json!({
            "op": "strokePath",
            "cmds": path,
            "width": width,
            "color": color_ref_obj(color, 255),
        }));
    }
}

fn emit_line_arrows(
    out: &mut Vec<Value>,
    ext: &Map<String, Value>,
    item: &HwpControlLayoutItem,
    color: crate::hwp_engine::rhwp_compat::ColorRef,
) {
    let (Some(x1), Some(y1), Some(x2), Some(y2)) = (item.x1, item.y1, item.x2, item.y2) else {
        return;
    };
    let len = ((x2 - x1).powi(2) + (y2 - y1).powi(2)).sqrt();
    if len < 1e-3 {
        return;
    }
    let ux = (x2 - x1) / len;
    let uy = (y2 - y1) / len;
    for (key, size_key, (px, py, dir)) in [
        ("arrowStart", "arrowStartSize", (x1, y1, 1.0)),
        ("arrowEnd", "arrowEndSize", (x2, y2, -1.0)),
    ] {
        let arrow = inum(ext, key).unwrap_or(0);
        if arrow <= 0 {
            continue;
        }
        let size = 4.0 + fnum(ext, size_key).unwrap_or(0.0) * 1.5;
        let tip_x = px + ux * dir * size * 0.5;
        let tip_y = py + uy * dir * size * 0.5;
        let base_x = px - ux * dir * size * 0.5;
        let base_y = py - uy * dir * size * 0.5;
        let nx = -uy;
        let ny = ux;
        let half = size * 0.35;
        let cmds = vec![
            json!({"c": "moveTo", "x": tip_x, "y": tip_y}),
            json!({"c": "lineTo", "x": base_x + nx * half, "y": base_y + ny * half}),
            json!({"c": "lineTo", "x": base_x - nx * half, "y": base_y - ny * half}),
            json!({"c": "close"}),
        ];
        out.push(json!({
            "op": "fillPath",
            "cmds": cmds,
            "color": color_ref_obj(color, 255),
        }));
    }
}

// ---------------------------------------------------------------------------
// Tree op replacement
// ---------------------------------------------------------------------------

fn find_picture_op(tree: &Value, item: &HwpControlLayoutItem) -> Option<(usize, usize)> {
    let layers = tree.get("layers")?.as_array()?;
    let target = item_bbox(item);
    let preferred = plane_name_for_code(item.plane);
    let mut best: Option<(usize, usize, f64)> = None;
    for (li, layer) in layers.iter().enumerate() {
        let plane = layer.get("plane").and_then(Value::as_str).unwrap_or("");
        let plane_bonus = if plane == preferred { 0.0 } else { 4.0 };
        let Some(ops) = layer.get("ops").and_then(Value::as_array) else {
            continue;
        };
        for (oi, op) in ops.iter().enumerate() {
            if op.get("op").and_then(Value::as_str) != Some("drawImage") {
                continue;
            }
            let Some(bb) = op_bbox(op) else {
                continue;
            };
            let dist = (bb.0 - target.0).abs()
                + (bb.1 - target.1).abs()
                + (bb.2 - target.2).abs()
                + (bb.3 - target.3).abs();
            if dist <= 24.0 + plane_bonus * 6.0
                && best
                    .as_ref()
                    .is_none_or(|(_, _, bd)| dist + plane_bonus < *bd)
            {
                best = Some((li, oi, dist + plane_bonus));
            }
        }
    }
    best.map(|(li, oi, _)| (li, oi))
}

fn shape_op_matches(op: &Value, target: (f64, f64, f64, f64), line: bool) -> bool {
    let Some(kind) = op.get("op").and_then(Value::as_str) else {
        return false;
    };
    if line {
        return kind == "strokeLine";
    }
    if !matches!(
        kind,
        "fillRect"
            | "fillPath"
            | "strokePath"
            | "drawEllipse"
            | "fillGradient"
            | "fillRadialGradient"
            | "fillHatch"
    ) {
        return false;
    }
    op_bbox(op).is_some_and(|bb| bbox_close(bb, target, 6.0))
}

fn apply_picture_augmentation(
    tree: &mut Value,
    doc: &Document,
    item: &HwpControlLayoutItem,
    ext: &Map<String, Value>,
    _pic: &crate::hwp_engine::rhwp_compat::model::PictureObject,
) -> bool {
    let Some((li, oi)) = find_picture_op(tree, item) else {
        return false;
    };
    let op_value = tree["layers"][li]["ops"][oi].clone();
    let Some(op) = op_value.as_object() else {
        return false;
    };
    let op = op.clone();
    let box_x = fnum(&op, "x").unwrap_or(item.x);
    let box_y = fnum(&op, "y").unwrap_or(item.y);
    let box_w = fnum(&op, "width").unwrap_or(item.w);
    let box_h = fnum(&op, "height").unwrap_or(item.h);
    if ![box_x, box_y, box_w, box_h].iter().all(|v| v.is_finite()) || box_w <= 0.0 || box_h <= 0.0 {
        return false;
    }

    let padding_l = fnum(ext, "paddingLeft").unwrap_or(0.0) / HU_PER_PX;
    let padding_t = fnum(ext, "paddingTop").unwrap_or(0.0) / HU_PER_PX;
    let padding_r = fnum(ext, "paddingRight").unwrap_or(0.0) / HU_PER_PX;
    let padding_b = fnum(ext, "paddingBottom").unwrap_or(0.0) / HU_PER_PX;
    let inner_x = box_x + padding_l;
    let inner_y = box_y + padding_t;
    let inner_w = (box_w - padding_l - padding_r).max(1.0);
    let inner_h = (box_h - padding_t - padding_b).max(1.0);

    let mut replacement: Vec<Value> = Vec::new();
    // Shadow / glow behind the picture.
    let shadow_type = inum(ext, "shadowType").unwrap_or(0);
    if shadow_type != 0 {
        let color = inum(ext, "shadowColor")
            .and_then(|v| u32::try_from(v).ok())
            .map(hex_bgr)
            .unwrap_or(crate::hwp_engine::rhwp_compat::ColorRef::BLACK);
        let alpha = alpha_from_transparency(inum(ext, "shadowTransparency").unwrap_or(0));
        let dx = fnum(ext, "shadowOffsetX").unwrap_or(0.0) / HU_PER_PX;
        let dy = fnum(ext, "shadowOffsetY").unwrap_or(0.0) / HU_PER_PX;
        replacement.push(json!({
            "op": "fillRect",
            "x": inner_x + dx,
            "y": inner_y + dy,
            "width": inner_w,
            "height": inner_h,
            "color": color_ref_obj(color, alpha),
        }));
    }
    if bval(ext, "glowEnabled").unwrap_or(false) {
        let color = inum(ext, "glowColor")
            .and_then(|v| u32::try_from(v).ok())
            .map(hex_bgr)
            .unwrap_or(crate::hwp_engine::rhwp_compat::ColorRef::WHITE);
        let alpha = alpha_from_transparency(inum(ext, "glowTransparency").unwrap_or(0));
        let spread = fnum(ext, "glowSize").unwrap_or(0.0) / 100.0 * box_w.min(box_h) * 0.25;
        for ring in (1..=3).rev() {
            let s = spread * (ring as f64) / 3.0;
            if s <= 0.2 {
                continue;
            }
            let ring_alpha = (u16::from(alpha) / (ring as u16)).min(255) as u8;
            replacement.push(json!({
                "op": "fillRect",
                "x": box_x - s,
                "y": box_y - s,
                "width": box_w + s * 2.0,
                "height": box_h + s * 2.0,
                "color": color_ref_obj(color, ring_alpha),
            }));
        }
    }

    if let Some(bitmap) = transform_picture_bitmap(&Value::Object(op.clone()), ext) {
        let rotation = fnum(ext, "rotationAngle").unwrap_or(0.0).rem_euclid(360.0);
        let scale_x = inner_w / f64::from(bitmap.pre_width);
        let scale_y = inner_h / f64::from(bitmap.pre_height);
        let rotated_quarter = (rotation - 90.0).abs() < 1e-3 || (rotation - 270.0).abs() < 1e-3;
        let (draw_w, draw_h) = if rotation.abs() < 1e-6 && !rotated_quarter {
            (inner_w, inner_h)
        } else {
            let uniform = (scale_x + scale_y) * 0.5;
            (
                f64::from(bitmap.image.width()) * uniform,
                f64::from(bitmap.image.height()) * uniform,
            )
        };
        if let Some(encoded) = encode_png_base64(&bitmap.image) {
            let cx = box_x + box_w * 0.5;
            let cy = box_y + box_h * 0.5;
            replacement.push(json!({
                "op": "drawImage",
                "x": cx - draw_w * 0.5,
                "y": cy - draw_h * 0.5,
                "width": draw_w.max(1.0),
                "height": draw_h.max(1.0),
                "mime": "image/png",
                "data_base64": encoded,
            }));
        } else {
            replacement.push(Value::Object(op.clone()));
        }
    } else {
        // Unsupported bitmap payload: keep the legacy image as-is.
        replacement.push(Value::Object(op.clone()));
    }

    // Reflection: mirrored, faded copy placed below the picture rect_box.
    let reflection_bitmap = if bval(ext, "reflectionEnabled").unwrap_or(false) {
        transform_picture_bitmap(&Value::Object(op.clone()), ext)
    } else {
        None
    };
    if let Some(bitmap) = reflection_bitmap {
        let size = fnum(ext, "reflectionSize").unwrap_or(0.0).clamp(0.0, 100.0);
        if size > 0.0 {
            let flipped = image::imageops::flip_vertical(&bitmap.image);
            let cropped_h = ((flipped.height() as f64) * size / 100.0).round().max(1.0) as u32;
            let mut reflection = image::imageops::crop_imm(
                &flipped,
                0,
                0,
                flipped.width(),
                cropped_h.min(flipped.height()),
            )
            .to_image();
            for p in reflection.pixels_mut() {
                p[3] = (f64::from(p[3]) * 0.35).round() as u8;
            }
            if let Some(encoded) = encode_png_base64(&reflection) {
                let gap = fnum(ext, "reflectionDistance")
                    .unwrap_or(0.0)
                    .clamp(0.0, 100.0)
                    / 100.0
                    * inner_h
                    * 0.25;
                let draw_w = inner_w;
                let draw_h = (draw_w
                    * (reflection.height() as f64 / reflection.width().max(1) as f64))
                    .max(1.0);
                replacement.push(json!({
                    "op": "drawImage",
                    "x": inner_x,
                    "y": inner_y + inner_h + gap,
                    "width": draw_w,
                    "height": draw_h,
                    "mime": "image/png",
                    "data_base64": encoded,
                }));
            }
        }
    }

    // Picture border frames the full object rect_box.
    let border_width = fnum(ext, "borderWidth").unwrap_or(0.0) / HU_PER_PX;
    if border_width > 0.0 {
        let color = inum(ext, "borderColor")
            .and_then(|v| u32::try_from(v).ok())
            .map(hex_bgr)
            .unwrap_or(crate::hwp_engine::rhwp_compat::ColorRef::BLACK);
        replacement.push(json!({
            "op": "strokePath",
            "cmds": rounded_rect_cmds(box_x, box_y, box_w, box_h, 0.0),
            "width": border_width,
            "color": color_ref_obj(color, 255),
        }));
    }
    emit_caption_ops(&mut replacement, doc, ext, (box_x, box_y, box_w, box_h));

    if replacement.is_empty() {
        return false;
    }
    if let Some(ops) = tree["layers"][li]["ops"].as_array_mut() {
        ops.splice(oi..=oi, replacement);
        true
    } else {
        false
    }
}

fn apply_shape_augmentation(
    tree: &mut Value,
    doc: &Document,
    item: &HwpControlLayoutItem,
    ext: &Map<String, Value>,
    shape: &crate::hwp_engine::rhwp_compat::model::ShapeObject,
) -> bool {
    let is_line = matches!(shape.kind, ShapeKind::Line) || item.kind == "line";
    let preferred = plane_name_for_code(item.plane);
    let target = item_bbox(item);
    let layers = tree["layers"].as_array().cloned().unwrap_or_default();
    let mut chosen: Option<(usize, Vec<usize>)> = None;
    for (li, layer) in layers.iter().enumerate() {
        let plane = layer.get("plane").and_then(Value::as_str).unwrap_or("");
        if plane != preferred {
            continue;
        }
        let Some(ops) = layer.get("ops").and_then(Value::as_array) else {
            continue;
        };
        let mut hits = Vec::new();
        for (oi, op) in ops.iter().enumerate() {
            if shape_op_matches(op, target, is_line) {
                hits.push(oi);
            }
        }
        if !hits.is_empty() {
            chosen = Some((li, hits));
            break;
        }
    }
    let Some((li, hits)) = chosen else {
        // Lines use the item's x1..y2 coordinates; fall back to the preferred plane.
        if is_line {
            let Some(li) = layers
                .iter()
                .position(|l| l.get("plane").and_then(Value::as_str) == Some(preferred))
            else {
                return false;
            };
            let Some(ops) = layers[li].get("ops").and_then(Value::as_array) else {
                return false;
            };
            let mut best: Option<(usize, f64)> = None;
            for (oi, op) in ops.iter().enumerate() {
                if op.get("op").and_then(Value::as_str) != Some("strokeLine") {
                    continue;
                }
                let Some(bb) = op_bbox(op) else {
                    continue;
                };
                let dist = (bb.0 - target.0).abs()
                    + (bb.1 - target.1).abs()
                    + (bb.2 - target.2).abs()
                    + (bb.3 - target.3).abs();
                if best.as_ref().is_none_or(|(_, bd)| dist < *bd) {
                    best = Some((oi, dist));
                }
            }
            let Some((oi, dist)) = best else {
                return false;
            };
            if dist > 40.0 {
                return false;
            }
            let _ = apply_line_augmentation(tree, li, oi, item, ext, shape);
            return true;
        }
        return false;
    };

    let box_geom = if is_line {
        (
            item.x1
                .unwrap_or(item.x)
                .min(item.x2.unwrap_or(item.x + item.w)),
            item.y1
                .unwrap_or(item.y)
                .min(item.y2.unwrap_or(item.y + item.h)),
            (item.x2.unwrap_or(item.x + item.w) - item.x1.unwrap_or(item.x))
                .abs()
                .max(1.0),
            (item.y2.unwrap_or(item.y + item.h) - item.y1.unwrap_or(item.y))
                .abs()
                .max(1.0),
        )
    } else {
        target
    };
    let round_rate = inum(ext, "roundRate").unwrap_or(0);
    let path = shape_path_cmds(shape.kind, box_geom, round_rate);
    let fill = fill_spec(ext, Some(shape));
    let mut behind = Vec::new();
    let mut body = Vec::new();
    let mut after = Vec::new();
    push_shape_effect_ops(&mut behind, &mut after, ext, &path, box_geom);
    emit_fill_ops(&mut body, &fill, box_geom, &path);
    emit_shape_border(&mut body, ext, Some(shape), box_geom, &path);
    if is_line {
        emit_line_arrows(&mut body, ext, item, shape.stroke_color);
    }
    let transform = transform_rotation_flip(
        box_geom.0 + box_geom.2 * 0.5,
        box_geom.1 + box_geom.3 * 0.5,
        fnum(ext, "rotationAngle").unwrap_or(0.0),
        bval(ext, "horzFlip").unwrap_or(false),
        bval(ext, "vertFlip").unwrap_or(false),
    );
    let mut replacement = Vec::new();
    replacement.extend(behind);
    if let Some(matrix) = transform {
        replacement.push(transform_push_op(matrix));
        replacement.extend(body);
        replacement.push(transform_pop_op());
    } else {
        replacement.extend(body);
    }
    replacement.extend(after);
    emit_caption_ops(&mut replacement, doc, ext, box_geom);
    if replacement.is_empty() {
        replacement.push(json!({"op": "fillPath", "cmds": path, "color": color_ref_obj(crate::hwp_engine::rhwp_compat::ColorRef::BLACK, 0)}));
    }
    if let Some(ops) = tree["layers"][li]["ops"].as_array_mut() {
        let first = hits[0];
        for idx in hits.iter().rev() {
            ops.remove(*idx);
        }
        ops.splice(first..first, replacement);
        true
    } else {
        false
    }
}

fn apply_line_augmentation(
    tree: &mut Value,
    li: usize,
    oi: usize,
    item: &HwpControlLayoutItem,
    ext: &Map<String, Value>,
    shape: &crate::hwp_engine::rhwp_compat::model::ShapeObject,
) -> bool {
    let cs = vec![
        json!({"c": "moveTo", "x": item.x1.unwrap_or(item.x), "y": item.y1.unwrap_or(item.y)}),
        json!({"c": "lineTo", "x": item.x2.unwrap_or(item.x + item.w), "y": item.y2.unwrap_or(item.y + item.h)}),
    ];
    let path = cs;
    let mut body = Vec::new();
    emit_shape_border(&mut body, ext, Some(shape), item_bbox(item), &path);
    if body.is_empty() {
        // Preserve default stroke when extended style is absent.
        return false;
    }
    emit_line_arrows(&mut body, ext, item, shape.stroke_color);
    let transform = transform_rotation_flip(
        item.x + item.w * 0.5,
        item.y + item.h * 0.5,
        fnum(ext, "rotationAngle").unwrap_or(0.0),
        bval(ext, "horzFlip").unwrap_or(false),
        bval(ext, "vertFlip").unwrap_or(false),
    );
    let mut replacement = Vec::new();
    if let Some(matrix) = transform {
        replacement.push(transform_push_op(matrix));
        replacement.extend(std::mem::take(&mut body));
        replacement.push(transform_pop_op());
    } else {
        replacement.extend(body);
    }
    if let Some(ops) = tree["layers"][li]["ops"].as_array_mut() {
        ops.splice(oi..=oi, replacement);
        true
    } else {
        false
    }
}

fn apply_textbox_augmentation(
    tree: &mut Value,
    doc: &Document,
    item: &HwpControlLayoutItem,
    ext: &Map<String, Value>,
    _tb: &crate::hwp_engine::rhwp_compat::model::TextBoxObject,
) -> bool {
    let Some(layers) = tree["layers"].as_array() else {
        return false;
    };
    let target = item_bbox(item);
    let preferred = plane_name_for_code(item.plane);
    let mut range: Option<(usize, usize, usize)> = None;
    for (li, layer) in layers.iter().enumerate() {
        let plane = layer.get("plane").and_then(Value::as_str).unwrap_or("");
        if plane != preferred {
            continue;
        }
        let Some(ops) = layer.get("ops").and_then(Value::as_array) else {
            continue;
        };
        // Prefer a clip block when the renderer emitted one.
        for (oi, op) in ops.iter().enumerate() {
            if op.get("op").and_then(Value::as_str) != Some("clipRectPush") {
                continue;
            }
            let Some(bb) = op_bbox(op) else {
                continue;
            };
            if !bbox_close(bb, target, 8.0) {
                continue;
            }
            let mut depth = 1usize;
            let mut end = ops.len();
            for (j, inner) in ops.iter().enumerate().skip(oi + 1) {
                match inner.get("op").and_then(Value::as_str) {
                    Some("clipRectPush") => depth += 1,
                    Some("clipPop") => {
                        depth -= 1;
                        if depth == 0 {
                            end = j;
                            break;
                        }
                    }
                    _ => {}
                }
            }
            range = Some((li, oi, end));
            break;
        }
        if range.is_some() {
            break;
        }
        // Legacy v1 text boxes are emitted as loose border/text ops without a clip block.
        let mut hits: Vec<usize> = Vec::new();
        for (oi, op) in ops.iter().enumerate() {
            let kind = op.get("op").and_then(Value::as_str).unwrap_or("");
            let matches = if matches!(kind, "textRun" | "rotatedTextRun") {
                let x = finite_field(op, "x").unwrap_or(f64::INFINITY);
                let y = finite_field(op, "y").unwrap_or(f64::INFINITY);
                x >= target.0 - 4.0
                    && x <= target.0 + target.2 + 4.0
                    && y >= target.1 - 4.0
                    && y <= target.1 + target.3 + 12.0
            } else {
                op_bbox(op).is_some_and(|bb| bbox_close(bb, target, 8.0))
                    && matches!(
                        kind,
                        "fillRect"
                            | "fillPath"
                            | "strokePath"
                            | "strokeRect"
                            | "fillGradient"
                            | "fillRadialGradient"
                            | "fillHatch"
                    )
            };
            if matches {
                hits.push(oi);
            }
        }
        if !hits.is_empty() {
            range = Some((li, hits[0], hits[hits.len() - 1]));
            break;
        }
    }
    let Some((li, start, end)) = range else {
        return false;
    };
    let round_rate = inum(ext, "roundRate").unwrap_or(0);
    let path = shape_path_cmds(ShapeKind::Rectangle, target, round_rate);
    let fill = fill_spec(ext, None);
    let border_line_type = inum(ext, "lineType").unwrap_or(-1);
    let border_width = fnum(ext, "borderWidth").unwrap_or(0.0) / HU_PER_PX;
    let has_fill_override = sval(ext, "fillType").is_some()
        || inum(ext, "fillBgColor").is_some()
        || inum(ext, "fillPatType").is_some();
    let has_border_override =
        border_line_type >= 0 || border_width > 0.0 || inum(ext, "borderColor").is_some();

    let transform = transform_rotation_flip(
        target.0 + target.2 * 0.5,
        target.1 + target.3 * 0.5,
        fnum(ext, "rotationAngle").unwrap_or(0.0),
        bval(ext, "horzFlip").unwrap_or(false),
        bval(ext, "vertFlip").unwrap_or(false),
    );
    let Some(ops) = tree["layers"][li]["ops"].as_array_mut() else {
        return false;
    };
    let last = end.min(ops.len().saturating_sub(1));
    let mut original: Vec<Value> = ops[start..=last].to_vec();
    let has_text_layout_override = [
        "tbMarginLeft",
        "tbMarginRight",
        "tbMarginTop",
        "tbMarginBottom",
        "tbVerticalAlign",
    ]
    .iter()
    .any(|key| ext.contains_key(*key));
    let mut inner_clip: Option<(f64, f64, f64, f64)> = None;
    let text_shift = if has_text_layout_override {
        let mut min_x = f64::INFINITY;
        let mut min_top = f64::INFINITY;
        let mut max_bottom = f64::NEG_INFINITY;
        let mut any_text = false;
        for op in &original {
            let kind = op.get("op").and_then(Value::as_str).unwrap_or("");
            if !matches!(kind, "textRun" | "rotatedTextRun") {
                continue;
            }
            let (Some(x), Some(y)) = (finite_field(op, "x"), finite_field(op, "y")) else {
                continue;
            };
            let font_size = finite_field(op, "font_size_px").unwrap_or(13.33).max(1.0);
            min_x = min_x.min(x);
            min_top = min_top.min(y - font_size * 0.8);
            max_bottom = max_bottom.max(y + font_size * 0.25);
            any_text = true;
        }
        if any_text {
            let margin = |key: &str| -> f64 {
                fnum(ext, key)
                    .map(|hu| hu / HU_PER_PX)
                    .unwrap_or(8.0)
                    .max(0.0)
            };
            let ml = margin("tbMarginLeft");
            let mr = margin("tbMarginRight");
            let mt = margin("tbMarginTop");
            let mb = margin("tbMarginBottom");
            let inner_h = (target.3 - mt - mb).max(1.0);
            let inner_w = (target.2 - ml - mr).max(1.0);
            inner_clip = Some((target.0 + ml, target.1 + mt, inner_w, inner_h));
            let block_h = (max_bottom - min_top).max(0.0);
            let vshift = match sval(ext, "tbVerticalAlign").unwrap_or("Top") {
                "Center" => ((inner_h - block_h) * 0.5).max(0.0),
                "Bottom" => (inner_h - block_h).max(0.0),
                _ => 0.0,
            };
            Some((target.0 + ml - min_x, target.1 + mt + vshift - min_top))
        } else {
            None
        }
    } else {
        None
    };
    let mut shifted_text_count = 0usize;
    if let Some((dx, dy)) = text_shift {
        for op in &mut original {
            let kind = op.get("op").and_then(Value::as_str).unwrap_or("");
            if !matches!(kind, "textRun" | "rotatedTextRun") {
                continue;
            }
            if let Some(map) = op.as_object_mut() {
                if let Some(x) = map.get("x").and_then(Value::as_f64) {
                    map.insert("x".to_string(), json!(x + dx));
                }
                if let Some(y) = map.get("y").and_then(Value::as_f64) {
                    map.insert("y".to_string(), json!(y + dy));
                }
            }
            shifted_text_count += 1;
        }
    }
    let mut rewritten: Vec<Value> = Vec::with_capacity(original.len() + 4);
    let mut fill_inserted = false;
    let mut border_inserted = !(has_border_override && border_line_type > 0 && border_width > 0.0);
    let insert_border = |ops: &mut Vec<Value>, local: &Map<String, Value>| {
        let mut border_ops = Vec::new();
        emit_shape_border(&mut border_ops, local, None, target, &path);
        ops.extend(border_ops);
    };
    for op in original {
        let name = op.get("op").and_then(Value::as_str).unwrap_or("");
        let matches_box = op_bbox(&op).is_some_and(|bb| bbox_close(bb, target, 8.0));
        if matches_box
            && matches!(
                name,
                "fillRect" | "fillPath" | "fillGradient" | "fillRadialGradient" | "fillHatch"
            )
        {
            if has_fill_override {
                if !fill_inserted {
                    emit_fill_ops(&mut rewritten, &fill, target, &path);
                    fill_inserted = true;
                }
                continue;
            }
            rewritten.push(op);
            continue;
        }
        if matches_box && matches!(name, "strokePath" | "strokeLine" | "strokeRect") {
            if has_border_override {
                if has_fill_override && !fill_inserted {
                    emit_fill_ops(&mut rewritten, &fill, target, &path);
                    fill_inserted = true;
                }
                if border_line_type > 0 && border_width > 0.0 && !border_inserted {
                    let mut local = ext.clone();
                    local.entry("lineType").or_insert_with(|| json!(1));
                    insert_border(&mut rewritten, &local);
                    border_inserted = true;
                }
                continue;
            }
            rewritten.push(op);
            continue;
        }
        if has_fill_override && !fill_inserted && !matches!(name, "clipRectPush" | "clipPop") {
            emit_fill_ops(&mut rewritten, &fill, target, &path);
            fill_inserted = true;
        }
        rewritten.push(op);
    }
    if has_fill_override && !fill_inserted {
        emit_fill_ops(&mut rewritten, &fill, target, &path);
    }
    if !border_inserted {
        let mut local = ext.clone();
        local.entry("lineType").or_insert_with(|| json!(1));
        insert_border(&mut rewritten, &local);
    }
    if shifted_text_count > 0 {
        // Clip only the text runs to the margin box so the textbox fill/border stay visible.
        let (cx, cy, cw, ch) = inner_clip.unwrap_or(target);
        let is_text = |op: &Value| {
            matches!(
                op.get("op").and_then(Value::as_str),
                Some("textRun") | Some("rotatedTextRun")
            )
        };
        let first_text = rewritten.iter().position(is_text);
        let last_text = rewritten.iter().rposition(is_text);
        if let (Some(first), Some(last)) = (first_text, last_text) {
            rewritten.insert(last + 1, json!({"op": "clipPop"}));
            rewritten.insert(
                first,
                json!({
                    "op": "clipRectPush",
                    "x": cx,
                    "y": cy,
                    "width": cw,
                    "height": ch,
                }),
            );
        }
    }
    if let Some(matrix) = transform {
        rewritten.insert(0, transform_push_op(matrix));
        rewritten.push(transform_pop_op());
    }
    emit_caption_ops(&mut rewritten, doc, ext, target);
    ops.splice(start..=last, rewritten);
    true
}

// ---------------------------------------------------------------------------
// Public tree augmentation
// ---------------------------------------------------------------------------

/// Applies extended picture/shape/text rect_box properties to one v1 page layer tree.
///
/// Returns `true` when at least one op was rewritten.
pub(crate) fn augment_page_tree(
    session: &EditorSession,
    tree: &mut Value,
    props: &BTreeMap<String, Value>,
    page_index: usize,
    _profile: RenderProfile,
) -> bool {
    if props.is_empty() {
        return false;
    }
    let Ok(items) = compute_page_control_layout(session, page_index, tree) else {
        return false;
    };
    let doc = session.document();
    let resolved = resolve_page_objects(doc, props, &items);
    let mut changed = false;
    for entry in resolved {
        let Some(ext) = entry.ext.and_then(ext_map) else {
            continue;
        };
        let applied = match &entry.object {
            ResolvedObject::Picture { pic, .. } => {
                apply_picture_augmentation(tree, doc, entry.item, ext, pic)
            }
            ResolvedObject::Shape { shape, .. } => {
                apply_shape_augmentation(tree, doc, entry.item, ext, shape)
            }
            ResolvedObject::TextBox { tb, .. } => {
                apply_textbox_augmentation(tree, doc, entry.item, ext, tb)
            }
        };
        changed |= applied;
    }
    changed
}

/// Returns whether the stored extended properties contain any visual key worth rendering.
pub(crate) fn has_visual_object_props(props: &BTreeMap<String, Value>) -> bool {
    props
        .values()
        .any(|value| value.as_object().is_some_and(|map| !map.is_empty()))
}

// ---------------------------------------------------------------------------
// v1 tree -> Paint IR v2 PaintDocument JSON -> hwp2x PaintDocument
// ---------------------------------------------------------------------------

fn paint_color_from_value(v: &Value) -> Value {
    let r = v.get("r").and_then(Value::as_u64).unwrap_or(0).min(255);
    let g = v.get("g").and_then(Value::as_u64).unwrap_or(0).min(255);
    let b = v.get("b").and_then(Value::as_u64).unwrap_or(0).min(255);
    let a = v.get("a").and_then(Value::as_u64).unwrap_or(255).min(255);
    json!({"r": r, "g": g, "b": b, "a": a})
}

fn stroke_style_json(width: f64) -> Value {
    json!({
        "width": width.max(0.0),
        "cap": "butt",
        "join": "miter",
        "miter_limit": 4.0,
    })
}

fn border_line_style_camel(style: &str) -> &'static str {
    match style {
        "None" => "none",
        "Solid" => "solid",
        "Dash" => "dash",
        "Dot" => "dot",
        "DashDot" => "dashDot",
        "DashDotDot" => "dashDotDot",
        "LongDash" => "longDash",
        "CircleDot" => "circleDot",
        "DoubleSlim" => "doubleSlim",
        "SlimThick" => "slimThick",
        "ThickSlim" => "thickSlim",
        "SlimThickSlim" => "slimThickSlim",
        _ => "solid",
    }
}

fn hatch_style_camel(style: &str) -> &'static str {
    match style {
        "Horizontal" => "horizontal",
        "Vertical" => "vertical",
        "BackSlash" => "backSlash",
        "Slash" => "slash",
        "Cross" => "cross",
        "CrossDiagonal" => "crossDiagonal",
        _ => "horizontal",
    }
}

fn map_path_cmds(cmds: &[Value]) -> Vec<Value> {
    cmds.iter()
        .filter_map(|cmd| {
            let kind = cmd.get("c").and_then(Value::as_str)?;
            match kind {
                "moveTo" => Some(json!({"v": "moveTo", "x": cmd.get("x")?, "y": cmd.get("y")?})),
                "lineTo" => Some(json!({"v": "lineTo", "x": cmd.get("x")?, "y": cmd.get("y")?})),
                "quadTo" => Some(json!({
                    "v": "quadTo",
                    "x1": cmd.get("x1")?,
                    "y1": cmd.get("y1")?,
                    "x": cmd.get("x")?,
                    "y": cmd.get("y")?,
                })),
                "curveTo" | "cubicTo" => Some(json!({
                    "v": "cubicTo",
                    "x1": cmd.get("x1")?,
                    "y1": cmd.get("y1")?,
                    "x2": cmd.get("x2")?,
                    "y2": cmd.get("y2")?,
                    "x": cmd.get("x")?,
                    "y": cmd.get("y")?,
                })),
                "close" => Some(json!({"v": "close"})),
                _ => None,
            }
        })
        .collect()
}

fn paint_stops(stops: &Value) -> Vec<Value> {
    stops
        .as_array()
        .map(|list| {
            list.iter()
                .filter_map(|stop| {
                    let arr = stop.as_array()?;
                    let offset = arr.first()?.as_f64()?;
                    let color = paint_color_from_value(arr.get(1)?);
                    Some(json!({"offset": offset, "color": color}))
                })
                .collect()
        })
        .unwrap_or_default()
}

fn linear_gradient_brush(x: f64, y: f64, w: f64, h: f64, angle_deg: f64, stops: &Value) -> Value {
    let rad = angle_deg.to_radians();
    let (sin_a, cos_a) = rad.sin_cos();
    let cx = x + w * 0.5;
    let cy = y + h * 0.5;
    let half = 0.5 * (w * cos_a.abs() + h * sin_a.abs());
    json!({
        "brush": "linearGradient",
        "data": {
            "x0": cx - cos_a * half,
            "y0": cy - sin_a * half,
            "x1": cx + cos_a * half,
            "y1": cy + sin_a * half,
            "stops": paint_stops(stops),
        }
    })
}

fn v1_op_to_paint_command(
    op: &Value,
    _profile: RenderProfile,
    ratio_percent: u16,
    spacing_percent: i16,
) -> Option<Value> {
    let kind = op.get("op").and_then(Value::as_str)?;
    match kind {
        "fillRect" => {
            let rect = rect_json(op)?;
            let brush = json!({
                "brush": "solid",
                "data": paint_color_from_value(op.get("color")?),
            });
            Some(json!({"cmd": "fillRect", "rect": rect, "brush": brush}))
        }
        "fillGradient" => {
            let rect = rect_json(op)?;
            let x = finite_field(op, "x")?;
            let y = finite_field(op, "y")?;
            let w = finite_field(op, "width")?;
            let h = finite_field(op, "height")?;
            let angle = fnum_from(op, "angle_deg").unwrap_or(0.0);
            let stops = op.get("stops")?;
            let brush = linear_gradient_brush(x, y, w, h, angle, stops);
            Some(json!({"cmd": "fillRect", "rect": rect, "brush": brush}))
        }
        "fillRadialGradient" => {
            let rect = rect_json(op)?;
            let cx = finite_field(op, "cx")?;
            let cy = finite_field(op, "cy")?;
            let r = finite_field(op, "r")?.max(1.0);
            let stops = paint_stops(op.get("stops")?);
            let brush = json!({
                "brush": "radialGradient",
                "data": {
                    "cx": cx,
                    "cy": cy,
                    "r": r,
                    "fx": cx,
                    "fy": cy,
                    "stops": stops,
                }
            });
            Some(json!({"cmd": "fillRect", "rect": rect, "brush": brush}))
        }
        "fillHatch" => {
            let rect = rect_json(op)?;
            let style = op
                .get("style")
                .and_then(Value::as_str)
                .unwrap_or("Horizontal");
            let fg = paint_color_from_value(op.get("fg")?);
            let bg = op
                .get("bg")
                .filter(|v| !v.is_null())
                .map(paint_color_from_value);
            let brush = json!({
                "brush": "hatchPattern",
                "data": {
                    "kind": hatch_style_camel(style),
                    "fg": fg,
                    "bg": bg,
                    "spacing_pt": 4.5,
                    "line_width_pt": 0.8,
                }
            });
            Some(json!({"cmd": "fillRect", "rect": rect, "brush": brush}))
        }
        "strokeRect" => {
            let rect = rect_json(op)?;
            let width = fnum_from(op, "width").unwrap_or(1.0);
            Some(json!({
                "cmd": "strokeRect",
                "rect": rect,
                "stroke": stroke_style_json(width),
                "color": paint_color_from_value(op.get("color")?),
            }))
        }
        "strokeLine" => {
            let style = op.get("style").and_then(Value::as_str).unwrap_or("Solid");
            Some(json!({
                "cmd": "strokeLine",
                "x1": op.get("x1")?,
                "y1": op.get("y1")?,
                "x2": op.get("x2")?,
                "y2": op.get("y2")?,
                "stroke": stroke_style_json(fnum_from(op, "width").unwrap_or(1.0)),
                "color": paint_color_from_value(op.get("color")?),
                "border_style": border_line_style_camel(style),
            }))
        }
        "drawEllipse" => {
            let fill = op
                .get("fill")
                .filter(|v| !v.is_null())
                .map(|c| json!({"brush": "solid", "data": paint_color_from_value(c)}));
            let stroke = op.get("stroke").filter(|v| !v.is_null()).map(|c| {
                json!([
                    stroke_style_json(fnum_from(op, "stroke_width").unwrap_or(1.0)),
                    paint_color_from_value(c)
                ])
            });
            Some(json!({
                "cmd": "drawEllipse",
                "cx": op.get("cx")?,
                "cy": op.get("cy")?,
                "rx": op.get("rx")?,
                "ry": op.get("ry")?,
                "fill": fill,
                "stroke": stroke,
            }))
        }
        "fillPath" => {
            let verbs = map_path_cmds(op.get("cmds")?.as_array()?);
            Some(json!({
                "cmd": "fillPath",
                "path": {"verbs": verbs},
                "fill_rule": "nonZero",
                "brush": {"brush": "solid", "data": paint_color_from_value(op.get("color")?)},
            }))
        }
        "strokePath" => {
            let verbs = map_path_cmds(op.get("cmds")?.as_array()?);
            Some(json!({
                "cmd": "strokePath",
                "path": {"verbs": verbs},
                "stroke": stroke_style_json(fnum_from(op, "width").unwrap_or(1.0)),
                "color": paint_color_from_value(op.get("color")?),
            }))
        }
        "drawImage" => Some(json!({
            "cmd": "drawInlineImage",
            "rect": rect_json(op)?,
            "mime": op.get("mime")?,
            "data_base64": op.get("data_base64")?,
            "opacity": 1.0,
        })),
        "textRun" | "rotatedTextRun" => {
            let color = paint_color_from_value(op.get("color")?);
            let underline = op
                .get("underline")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            let strikeout = op
                .get("strikeout")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            let mut decorations = Map::new();
            if underline {
                decorations.insert(
                    "underline".to_string(),
                    json!({"style": "single", "color": color}),
                );
            }
            if strikeout {
                decorations.insert(
                    "strikeout".to_string(),
                    json!({"style": "single", "color": color}),
                );
            }
            if kind == "rotatedTextRun" {
                decorations.insert(
                    "rotated".to_string(),
                    json!({
                        "angleDeg": fnum_from(op, "angle_deg").unwrap_or(0.0),
                        "pivotX": op.get("x")?,
                        "pivotY": op.get("y")?,
                    }),
                );
            }
            Some(json!({
                "cmd": "drawText",
                "x": op.get("x")?,
                "y": op.get("y")?,
                "text": op.get("text")?,
                "font_family": op.get("font_family").cloned().unwrap_or(json!("")),
                "font_size_px": op.get("font_size_px")?,
                "bold": op.get("bold").cloned().unwrap_or(json!(false)),
                "italic": op.get("italic").cloned().unwrap_or(json!(false)),
                "color": color,
                "width_px": op.get("width_px").cloned().unwrap_or(json!(0.0)),
                "ratio_percent": ratio_percent,
                "spacing_percent": spacing_percent,
                "decorations": Value::Object(decorations),
                "editor_only": false,
            }))
        }
        "clipRectPush" => Some(json!({
            "cmd": "pushClip",
            "shape": {
                "kind": "rect",
                "data": rect_json(op)?,
            },
        })),
        "clipPop" | "clipPathPop" => Some(json!({"cmd": "popClip"})),
        "clipPathPush" => {
            let verbs = map_path_cmds(op.get("cmds")?.as_array()?);
            Some(json!({
                "cmd": "pushClip",
                "shape": {
                    "kind": "vectorPath",
                    "data": {
                        "path": {"verbs": verbs},
                        "fill_rule": "nonZero",
                    },
                },
            }))
        }
        "debugBox" => Some(json!({
            "cmd": "debugBox",
            "rect": rect_json(op)?,
            "label": op.get("label").cloned().unwrap_or(json!("")),
            "is_table": op.get("is_table").cloned().unwrap_or(json!(false)),
        })),
        _ => None,
    }
}

fn rect_json(op: &Value) -> Option<Value> {
    Some(json!({
        "x": finite_field(op, "x")?,
        "y": finite_field(op, "y")?,
        "width": finite_field(op, "width")?,
        "height": finite_field(op, "height")?,
    }))
}

fn fnum_from(op: &Value, key: &str) -> Option<f64> {
    op.get(key)
        .and_then(Value::as_f64)
        .filter(|v| v.is_finite())
}

fn convert_op_list(ops: &[Value], profile: RenderProfile, debug: bool) -> Vec<Value> {
    let mut nodes: Vec<Value> = Vec::new();
    let mut commands: Vec<Value> = Vec::new();
    let mut pending_hint: Option<(u16, i16, bool)> = None;
    let flush = |nodes: &mut Vec<Value>, commands: &mut Vec<Value>| {
        if !commands.is_empty() {
            nodes.push(json!({"node": "leaf", "commands": std::mem::take(commands)}));
        }
    };
    let mut i = 0usize;
    while i < ops.len() {
        let op = &ops[i];
        let kind = op.get("op").and_then(Value::as_str).unwrap_or("");
        if kind == "textStyleHint" {
            let ratio = op
                .get("ratio_percent")
                .and_then(Value::as_u64)
                .unwrap_or(100) as u16;
            let spacing = op
                .get("spacing_percent")
                .and_then(Value::as_i64)
                .unwrap_or(0) as i16;
            let screen_only = op
                .get("screen_only")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            pending_hint = Some((ratio, spacing, screen_only));
            i += 1;
            continue;
        }
        if kind == "transformPush" {
            flush(&mut nodes, &mut commands);
            let matrix = json!({
                "a": fnum_from(op, "a").unwrap_or(1.0),
                "b": fnum_from(op, "b").unwrap_or(0.0),
                "c": fnum_from(op, "c").unwrap_or(0.0),
                "d": fnum_from(op, "d").unwrap_or(1.0),
                "e": fnum_from(op, "e").unwrap_or(0.0),
                "f": fnum_from(op, "f").unwrap_or(0.0),
            });
            let mut depth = 1usize;
            let mut j = i + 1;
            while j < ops.len() {
                match ops[j].get("op").and_then(Value::as_str) {
                    Some("transformPush") => depth += 1,
                    Some("transformPop") => {
                        depth -= 1;
                        if depth == 0 {
                            break;
                        }
                    }
                    _ => {}
                }
                j += 1;
            }
            let children = convert_op_list(&ops[i + 1..j.min(ops.len())], profile, debug);
            nodes.push(json!({
                "node": "group",
                "transform": matrix,
                "opacity": 1.0,
                "blend_mode": "normal",
                "isolation": false,
                "children": children,
            }));
            i = j.saturating_add(1);
            continue;
        }
        if kind == "transformPop" {
            i += 1;
            continue;
        }
        let (ratio, spacing, screen_only) = pending_hint.take().unwrap_or((100, 0, false));
        if screen_only && profile == RenderProfile::Print {
            i += 1;
            continue;
        }
        if let Some(cmd) = v1_op_to_paint_command(op, profile, ratio, spacing) {
            if kind == "debugBox" && !debug {
                i += 1;
                continue;
            }
            commands.push(cmd);
        }
        i += 1;
    }
    flush(&mut nodes, &mut commands);
    nodes
}

fn scene_tree_from_v1(tree: &Value, profile: RenderProfile, debug: bool) -> Value {
    let width_px = tree.get("widthPx").and_then(Value::as_f64).unwrap_or(595.0);
    let height_px = tree
        .get("heightPx")
        .and_then(Value::as_f64)
        .unwrap_or(842.0);
    let page_index = tree.get("pageIndex").and_then(Value::as_u64).unwrap_or(0);
    let revision = tree.get("revision").and_then(Value::as_u64).unwrap_or(0);
    let mut planes: BTreeMap<&'static str, Vec<Value>> = BTreeMap::new();
    planes.insert("masterBackground", Vec::new());
    planes.insert("flowContent", Vec::new());
    planes.insert("floatOverlay", Vec::new());
    planes.insert("pageForeground", Vec::new());
    if let Some(layers) = tree.get("layers").and_then(Value::as_array) {
        for layer in layers {
            let plane = layer.get("plane").and_then(Value::as_str).unwrap_or("body");
            let target = match plane {
                "background" | "behindText" => "masterBackground",
                "infrontoftext" | "inFrontOfText" => "floatOverlay",
                _ => "flowContent",
            };
            if let Some(ops) = layer.get("ops").and_then(Value::as_array) {
                let nodes = convert_op_list(ops, profile, debug);
                planes.entry(target).or_default().extend(nodes);
            }
        }
    }
    if debug {
        if let Some(ops) = tree.get("debugOps").and_then(Value::as_array) {
            let nodes = convert_op_list(ops, profile, true);
            planes.entry("pageForeground").or_default().extend(nodes);
        }
    }
    let plane_values: Vec<Value> = [
        "masterBackground",
        "flowContent",
        "floatOverlay",
        "pageForeground",
    ]
    .into_iter()
    .map(|plane| {
        json!({
            "plane": plane,
            "nodes": planes.remove(plane).unwrap_or_default(),
        })
    })
    .collect();
    let profile_str = match profile {
        RenderProfile::Print => "print",
        _ => "screen",
    };
    json!({
        "schemaVersion": 2,
        "revision": revision,
        "pageIndex": page_index,
        "widthPx": width_px,
        "heightPx": height_px,
        "profile": profile_str,
        "planes": plane_values,
        "links": [],
    })
}

/// Converts one or more augmented v1 page trees into a deserializable [`PaintDocument`].
pub(crate) fn trees_to_paint_document(
    trees: &[Value],
    profile: RenderProfile,
) -> Result<PaintDocument, ConsorsOfficeError> {
    let pages: Vec<Value> = trees
        .iter()
        .enumerate()
        .map(|(idx, tree)| {
            let scene = scene_tree_from_v1(tree, profile, false);
            let width_px = tree.get("widthPx").and_then(Value::as_f64).unwrap_or(595.0);
            let height_px = tree
                .get("heightPx")
                .and_then(Value::as_f64)
                .unwrap_or(842.0);
            json!({
                "pageIndex": tree.get("pageIndex").and_then(Value::as_u64).unwrap_or(idx as u64),
                "widthPx": width_px,
                "heightPx": height_px,
                "tree": scene,
            })
        })
        .collect();
    let profile_str = match profile {
        RenderProfile::Print => "print",
        _ => "screen",
    };
    let doc_json = json!({
        "schemaVersion": 2,
        "revision": 0,
        "profile": profile_str,
        "pages": pages,
    });
    serde_json::from_value::<PaintDocument>(doc_json).map_err(|err| {
        ConsorsOfficeError::CorruptedContainer(format!(
            "확장 개체 속성 렌더링 문서를 만들지 못했습니다: {err}"
        ))
    })
}

/// Renders a single augmented v1 page tree to SVG through the Paint IR v2 SVG backend.
pub(crate) fn render_tree_to_svg(
    tree: &Value,
    profile: RenderProfile,
    debug_overlay: bool,
) -> Result<String, ConsorsOfficeError> {
    let scene = scene_tree_from_v1(tree, profile, debug_overlay);
    let width_px = tree.get("widthPx").and_then(Value::as_f64).unwrap_or(595.0);
    let height_px = tree
        .get("heightPx")
        .and_then(Value::as_f64)
        .unwrap_or(842.0);
    let profile_str = match profile {
        RenderProfile::Print => "print",
        _ => "screen",
    };
    let doc_json = json!({
        "schemaVersion": 2,
        "revision": 0,
        "profile": profile_str,
        "pages": [{
            "pageIndex": tree.get("pageIndex").and_then(Value::as_u64).unwrap_or(0),
            "widthPx": width_px,
            "heightPx": height_px,
            "tree": scene,
        }],
    });
    let doc = serde_json::from_value::<PaintDocument>(doc_json).map_err(|err| {
        ConsorsOfficeError::CorruptedContainer(format!(
            "확장 개체 속성 SVG 문서를 만들지 못했습니다: {err}"
        ))
    })?;
    let options = crate::hwp_engine::rhwp_compat::SvgRenderOptions {
        include_debug: debug_overlay,
        ..crate::hwp_engine::rhwp_compat::SvgRenderOptions::default()
    };
    let mut svgs =
        crate::hwp_engine::rhwp_compat::render_paint_document_to_svg_with_options(&doc, &options);
    let svg = svgs.pop().ok_or_else(|| {
        ConsorsOfficeError::CorruptedContainer("쪽을 그리지 못했습니다.".to_string())
    })?;
    Ok(svg)
}
