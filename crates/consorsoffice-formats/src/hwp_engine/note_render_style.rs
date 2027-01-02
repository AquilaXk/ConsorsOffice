//! PD-1200: stored-only note object style rendering (fills, effects, borders, arrows, captions).
//!
//! The helpers build v1 layer ops in page CSS pixels from the extended metadata map stored in
//! `note_props.rs`. `note_render.rs` resolves ownership, applies object transforms, and feeds the
//! resulting ops to the screen Canvas2D renderer and the Paint IR v2 converter (SVG/PNG/PDF).

use crate::hwp_engine::rhwp_compat::model::ShapeKind;
use crate::hwp_engine::rhwp_compat::ColorRef;
use serde_json::{json, Map, Value};

pub(crate) const HU_PER_PX: f64 = 75.0;

pub(crate) fn fnum(props: &Map<String, Value>, key: &str) -> Option<f64> {
    props
        .get(key)
        .and_then(Value::as_f64)
        .filter(|v| v.is_finite())
}

pub(crate) fn inum(props: &Map<String, Value>, key: &str) -> Option<i64> {
    props.get(key).and_then(Value::as_i64)
}

pub(crate) fn bval(props: &Map<String, Value>, key: &str) -> Option<bool> {
    props.get(key).and_then(Value::as_bool)
}

pub(crate) fn sval<'a>(props: &'a Map<String, Value>, key: &str) -> Option<&'a str> {
    props.get(key).and_then(Value::as_str)
}

pub(crate) fn has_key(props: &Map<String, Value>, key: &str) -> bool {
    props.contains_key(key)
}

fn color_from_hwp(raw: i64) -> ColorRef {
    ColorRef::from_hwp_bgr(raw as u32)
}

pub(crate) fn color_obj(color: ColorRef, alpha: u8) -> Value {
    if alpha == 255 {
        json!({"r": color.r, "g": color.g, "b": color.b, "a": 255})
    } else {
        json!({"r": color.r, "g": color.g, "b": color.b, "a": alpha})
    }
}

pub(crate) fn alpha_from_transparency(percent: i64) -> u8 {
    let pct = percent.clamp(0, 100) as f64;
    ((100.0 - pct) * 2.55).round().clamp(0.0, 255.0) as u8
}

pub(crate) fn rounded_rect_cmds(x: f64, y: f64, w: f64, h: f64, radius: f64) -> Vec<Value> {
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
        json!({"c": "cubicTo", "x1": x + w - r + k, "y1": y, "x2": x + w, "y2": y + r - k, "x": x + w, "y": y + r}),
        json!({"c": "lineTo", "x": x + w, "y": y + h - r}),
        json!({"c": "cubicTo", "x1": x + w, "y1": y + h - r + k, "x2": x + w - r + k, "y2": y + h, "x": x + w - r, "y": y + h}),
        json!({"c": "lineTo", "x": x + r, "y": y + h}),
        json!({"c": "cubicTo", "x1": x + r - k, "y1": y + h, "x2": x, "y2": y + h - r + k, "x": x, "y": y + h - r}),
        json!({"c": "lineTo", "x": x, "y": y + r}),
        json!({"c": "cubicTo", "x1": x, "y1": y + r - k, "x2": x + r - k, "y2": y, "x": x + r, "y": y}),
        json!({"c": "close"}),
    ]
}

pub(crate) fn ellipse_cmds(cx: f64, cy: f64, rx: f64, ry: f64) -> Vec<Value> {
    let kx = 0.552_284_749_8 * rx;
    let ky = 0.552_284_749_8 * ry;
    vec![
        json!({"c": "moveTo", "x": cx + rx, "y": cy}),
        json!({"c": "cubicTo", "x1": cx + rx, "y1": cy + ky, "x2": cx + kx, "y2": cy + ry, "x": cx, "y": cy + ry}),
        json!({"c": "cubicTo", "x1": cx - kx, "y1": cy + ry, "x2": cx - rx, "y2": cy + ky, "x": cx - rx, "y": cy}),
        json!({"c": "cubicTo", "x1": cx - rx, "y1": cy - ky, "x2": cx - kx, "y2": cy - ry, "x": cx, "y": cy - ry}),
        json!({"c": "cubicTo", "x1": cx + kx, "y1": cy - ry, "x2": cx + rx, "y2": cy - ky, "x": cx + rx, "y": cy}),
        json!({"c": "close"}),
    ]
}

pub(crate) fn shape_path(
    kind: ShapeKind,
    rect: (f64, f64, f64, f64),
    round_rate: i64,
    fallback: Option<&[Value]>,
) -> Vec<Value> {
    let (x, y, w, h) = rect;
    match kind {
        ShapeKind::Ellipse | ShapeKind::Arc => {
            ellipse_cmds(x + w * 0.5, y + h * 0.5, w * 0.5, h * 0.5)
        }
        ShapeKind::Polygon | ShapeKind::Curve => fallback
            .filter(|cmds| !cmds.is_empty())
            .map(|cmds| cmds.to_vec())
            .unwrap_or_else(|| rounded_rect_cmds(x, y, w, h, 0.0)),
        ShapeKind::Line => vec![
            json!({"c": "moveTo", "x": x, "y": y + h * 0.5}),
            json!({"c": "lineTo", "x": x + w, "y": y + h * 0.5}),
        ],
        ShapeKind::Rectangle => {
            let radius = if round_rate > 0 {
                w.min(h) * (round_rate.clamp(0, 50) as f64) / 100.0
            } else {
                0.0
            };
            rounded_rect_cmds(x, y, w, h, radius)
        }
    }
}

pub(crate) fn shift_path_cmds(cmds: &[Value], dx: f64, dy: f64) -> Vec<Value> {
    cmds.iter()
        .map(|cmd| {
            let mut c = cmd.clone();
            if let Some(obj) = c.as_object_mut() {
                for (key, add) in [
                    ("x", dx),
                    ("x1", dx),
                    ("x2", dx),
                    ("y", dy),
                    ("y1", dy),
                    ("y2", dy),
                ] {
                    if let Some(v) = obj.get(key).and_then(Value::as_f64) {
                        obj.insert(key.to_string(), json!(v + add));
                    }
                }
            }
            c
        })
        .collect()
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

fn line_style_name(line_type: i64) -> Option<&'static str> {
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

fn gradient_angle(props: &Map<String, Value>) -> f64 {
    let angle = fnum(props, "gradientAngle").unwrap_or(0.0);
    if angle.abs() > 1e-6 {
        return angle;
    }
    match inum(props, "gradientType").unwrap_or(1) {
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

pub(crate) fn has_fill_override(props: &Map<String, Value>) -> bool {
    [
        "fillType",
        "fillBgColor",
        "fillPatColor",
        "fillPatType",
        "fillAlpha",
        "gradientType",
        "gradientAngle",
        "gradientCenterX",
        "gradientCenterY",
        "gradientBlur",
        "gradientStartColor",
        "gradientEndColor",
    ]
    .iter()
    .any(|key| has_key(props, key))
}

pub(crate) fn has_border_override(props: &Map<String, Value>) -> bool {
    [
        "borderColor",
        "borderWidth",
        "borderAttr",
        "borderOutlineStyle",
        "lineType",
        "lineEndShape",
        "arrowStart",
        "arrowEnd",
        "arrowStartSize",
        "arrowEndSize",
    ]
    .iter()
    .any(|key| has_key(props, key))
}

/// Builds fill ops for a closed path; fills are clipped to the path so gradient/hatch shapes
/// keep rounded/elliptical boundaries on every renderer.
pub(crate) fn build_fill_ops(
    props: &Map<String, Value>,
    legacy_fill: Option<ColorRef>,
    rect: (f64, f64, f64, f64),
    path: &[Value],
) -> Vec<Value> {
    let kind = sval(props, "fillType")
        .map(str::to_string)
        .unwrap_or_else(|| {
            if legacy_fill.is_some() {
                "solid".to_string()
            } else {
                "none".to_string()
            }
        });
    if kind == "none" {
        return Vec::new();
    }
    let (x, y, w, h) = rect;
    let bg = inum(props, "fillBgColor")
        .map(color_from_hwp)
        .or(legacy_fill)
        .unwrap_or(ColorRef::WHITE);
    let alpha = inum(props, "fillAlpha")
        .map(|v| v.clamp(0, 255) as u8)
        .unwrap_or(255);
    if let Some(style) = (inum(props, "fillPatType").unwrap_or(-1) >= 0)
        .then(|| hatch_style_name(inum(props, "fillPatType").unwrap_or(-1)))
        .flatten()
    {
        let pat = inum(props, "fillPatColor")
            .map(color_from_hwp)
            .unwrap_or(bg);
        return vec![
            json!({"op": "clipPathPush", "cmds": path}),
            json!({
                "op": "fillHatch",
                "x": x,
                "y": y,
                "width": w,
                "height": h,
                "style": style,
                "fg": color_obj(pat, alpha),
                "bg": color_obj(bg, alpha),
            }),
            json!({"op": "clipPathPop"}),
        ];
    }
    if kind == "gradient" {
        let start = inum(props, "gradientStartColor")
            .map(color_from_hwp)
            .unwrap_or(ColorRef::WHITE);
        let end = inum(props, "gradientEndColor")
            .map(color_from_hwp)
            .unwrap_or(ColorRef::BLACK);
        return vec![
            json!({"op": "clipPathPush", "cmds": path}),
            json!({
                "op": "fillGradient",
                "x": x,
                "y": y,
                "width": w,
                "height": h,
                "angle_deg": gradient_angle(props),
                "stops": [
                    [0.0, color_obj(start, alpha)],
                    [1.0, color_obj(end, alpha)],
                ],
            }),
            json!({"op": "clipPathPop"}),
        ];
    }
    vec![json!({
        "op": "fillPath",
        "cmds": path,
        "color": color_obj(bg, alpha),
    })]
}

pub(crate) struct LegacyBorder {
    pub(crate) color: ColorRef,
    pub(crate) width_px: f64,
    pub(crate) default_line_type: i64,
}

pub(crate) fn build_border_ops(
    props: &Map<String, Value>,
    legacy: LegacyBorder,
    path: &[Value],
    cap: Option<&str>,
) -> Vec<Value> {
    let explicit_line = inum(props, "lineType");
    let line_type = match explicit_line {
        Some(value) => value,
        None if has_border_override(props) => 1,
        None => legacy.default_line_type,
    };
    let width_px = inum(props, "borderWidth")
        .map(|hu| (hu as f64 / HU_PER_PX).max(0.0))
        .unwrap_or(legacy.width_px);
    if line_type == 0 || width_px <= 0.0 {
        return Vec::new();
    }
    let color = inum(props, "borderColor")
        .map(color_from_hwp)
        .unwrap_or(legacy.color);
    let style = line_style_name(line_type);
    let mut op = json!({
        "op": "strokePath",
        "cmds": path,
        "width": width_px,
        "color": color_obj(color, 255),
    });
    if let Some(style) = style {
        op["style"] = json!(style);
    }
    if let Some(cap) = cap {
        op["cap"] = json!(cap);
    }
    vec![op]
}

/// Behind/after ops for shadow, glow, soft edge and reflection on a closed path.
pub(crate) fn build_effect_ops(
    props: &Map<String, Value>,
    rect: (f64, f64, f64, f64),
    path: &[Value],
    fill_hint: Option<ColorRef>,
    border_hint: ColorRef,
) -> (Vec<Value>, Vec<Value>) {
    let (_x, y, w, h) = rect;
    let mut behind = Vec::new();
    let mut after = Vec::new();
    if inum(props, "shadowType").unwrap_or(0) != 0 {
        let color = inum(props, "shadowColor")
            .map(color_from_hwp)
            .unwrap_or(ColorRef::BLACK);
        let alpha = alpha_from_transparency(inum(props, "shadowTransparency").unwrap_or(0));
        let dx = fnum(props, "shadowOffsetX").unwrap_or(0.0) / HU_PER_PX;
        let dy = fnum(props, "shadowOffsetY").unwrap_or(0.0) / HU_PER_PX;
        behind.push(json!({
            "op": "fillPath",
            "cmds": shift_path_cmds(path, dx, dy),
            "color": color_obj(color, alpha),
        }));
    }
    if bval(props, "glowEnabled").unwrap_or(false) {
        let color = inum(props, "glowColor")
            .map(color_from_hwp)
            .unwrap_or(ColorRef::WHITE);
        let alpha = alpha_from_transparency(inum(props, "glowTransparency").unwrap_or(0));
        let spread = fnum(props, "glowSize").unwrap_or(0.0) / 100.0 * w.min(h) * 0.25;
        for ring in (1..=3).rev() {
            let width = spread * (ring as f64) / 3.0;
            if width <= 0.2 {
                continue;
            }
            let ring_alpha = (u16::from(alpha) / (ring as u16)).min(255) as u8;
            behind.push(json!({
                "op": "strokePath",
                "cmds": path,
                "width": width * 2.0,
                "color": color_obj(color, ring_alpha),
            }));
        }
    }
    if bval(props, "softEdgeEnabled").unwrap_or(false) {
        let size = fnum(props, "softEdgeSize").unwrap_or(0.0);
        let width = size / 100.0 * w.min(h) * 0.08;
        if width > 0.1 {
            behind.push(json!({
                "op": "strokePath",
                "cmds": path,
                "width": width,
                "color": color_obj(border_hint, 64),
            }));
        }
    }
    if bval(props, "reflectionEnabled").unwrap_or(false) {
        let size = fnum(props, "reflectionSize")
            .unwrap_or(0.0)
            .clamp(0.0, 100.0);
        let distance = fnum(props, "reflectionDistance")
            .unwrap_or(0.0)
            .clamp(0.0, 100.0);
        if size > 0.0 {
            let gap = h * distance / 100.0 * 0.25;
            let base_y = y + h + gap;
            let mirrored: Vec<Value> = path
                .iter()
                .map(|cmd| {
                    let mut c = cmd.clone();
                    if let Some(obj) = c.as_object_mut() {
                        for key in ["y", "y1", "y2"] {
                            if let Some(v) = obj.get(key).and_then(Value::as_f64) {
                                obj.insert(
                                    key.to_string(),
                                    json!(base_y + (y + h - v) * size / 100.0),
                                );
                            }
                        }
                    }
                    c
                })
                .collect();
            after.push(json!({
                "op": "fillPath",
                "cmds": mirrored,
                "color": color_obj(fill_hint.unwrap_or(border_hint), 72),
            }));
        }
    }
    (behind, after)
}

pub(crate) fn line_cap(props: &Map<String, Value>) -> &'static str {
    match inum(props, "lineEndShape") {
        Some(1) => "butt",
        _ => "round",
    }
}

#[allow(
    clippy::too_many_arguments,
    reason = "line effects thread endpoints, rectangle bounds and stroke style"
)]
pub(crate) fn build_line_effect_ops(
    props: &Map<String, Value>,
    x1: f64,
    y1: f64,
    x2: f64,
    y2: f64,
    rect: (f64, f64, f64, f64),
    width: f64,
    style: Option<&str>,
    cap: &str,
) -> (Vec<Value>, Vec<Value>) {
    let (_x, y, w, h) = rect;
    let mut behind = Vec::new();
    let mut after = Vec::new();
    let line = |x1: f64, y1: f64, x2: f64, y2: f64, width: f64, color: Value| -> Value {
        let mut op = json!({
            "op": "strokeLine",
            "x1": x1, "y1": y1, "x2": x2, "y2": y2,
            "width": width,
            "color": color,
            "cap": cap,
        });
        if let Some(style) = style {
            op["style"] = json!(style);
        }
        op
    };
    let stroke_color = inum(props, "borderColor")
        .map(color_from_hwp)
        .unwrap_or(ColorRef::BLACK);
    if inum(props, "shadowType").unwrap_or(0) != 0 {
        let color = inum(props, "shadowColor")
            .map(color_from_hwp)
            .unwrap_or(ColorRef::BLACK);
        let alpha = alpha_from_transparency(inum(props, "shadowTransparency").unwrap_or(0));
        let dx = fnum(props, "shadowOffsetX").unwrap_or(0.0) / HU_PER_PX;
        let dy = fnum(props, "shadowOffsetY").unwrap_or(0.0) / HU_PER_PX;
        behind.push(line(
            x1 + dx,
            y1 + dy,
            x2 + dx,
            y2 + dy,
            width,
            color_obj(color, alpha),
        ));
    }
    if bval(props, "glowEnabled").unwrap_or(false) {
        let color = inum(props, "glowColor")
            .map(color_from_hwp)
            .unwrap_or(ColorRef::WHITE);
        let alpha = alpha_from_transparency(inum(props, "glowTransparency").unwrap_or(0));
        let spread = fnum(props, "glowSize").unwrap_or(0.0) / 100.0 * w.min(h).max(12.0) * 0.25;
        for ring in (1..=3).rev() {
            let extra = spread * (ring as f64) / 3.0;
            if extra <= 0.2 {
                continue;
            }
            let ring_alpha = (u16::from(alpha) / (ring as u16)).min(255) as u8;
            behind.push(line(
                x1,
                y1,
                x2,
                y2,
                width + extra * 2.0,
                color_obj(color, ring_alpha),
            ));
        }
    }
    if bval(props, "softEdgeEnabled").unwrap_or(false) {
        let size = fnum(props, "softEdgeSize").unwrap_or(0.0);
        let extra = size / 100.0 * w.min(h).max(12.0) * 0.08;
        if extra > 0.1 {
            behind.push(line(
                x1,
                y1,
                x2,
                y2,
                width + extra,
                color_obj(stroke_color, 64),
            ));
        }
    }
    if bval(props, "reflectionEnabled").unwrap_or(false) {
        let size = fnum(props, "reflectionSize")
            .unwrap_or(0.0)
            .clamp(0.0, 100.0);
        let distance = fnum(props, "reflectionDistance")
            .unwrap_or(0.0)
            .clamp(0.0, 100.0);
        if size > 0.0 {
            let gap = h * distance / 100.0 * 0.25;
            let base_y = y + h + gap;
            let ry1 = base_y + (y + h - y1) * size / 100.0;
            let ry2 = base_y + (y + h - y2) * size / 100.0;
            after.push(line(x1, ry1, x2, ry2, width, color_obj(stroke_color, 72)));
        }
    }
    (behind, after)
}

pub(crate) fn build_line_arrows(
    props: &Map<String, Value>,
    x1: f64,
    y1: f64,
    x2: f64,
    y2: f64,
    color: ColorRef,
) -> Vec<Value> {
    let len = ((x2 - x1).powi(2) + (y2 - y1).powi(2)).sqrt();
    if len < 1e-3 {
        return Vec::new();
    }
    let ux = (x2 - x1) / len;
    let uy = (y2 - y1) / len;
    let nx = -uy;
    let ny = ux;
    let mut out = Vec::new();
    for (key, size_key, (px, py, dir)) in [
        ("arrowStart", "arrowStartSize", (x1, y1, -1.0)),
        ("arrowEnd", "arrowEndSize", (x2, y2, 1.0)),
    ] {
        let arrow = inum(props, key).unwrap_or(0);
        if arrow <= 0 {
            continue;
        }
        let size = (4.0 + fnum(props, size_key).unwrap_or(0.0) * 1.5).clamp(4.0, 24.0);
        let half = size * 0.35;
        let tip = (px + ux * dir * size * 0.25, py + uy * dir * size * 0.25);
        let base = (px - ux * dir * size * 0.75, py - uy * dir * size * 0.75);
        match arrow {
            2 => {
                let cmds = vec![
                    json!({"c": "moveTo", "x": base.0 + nx * half, "y": base.1 + ny * half}),
                    json!({"c": "lineTo", "x": tip.0, "y": tip.1}),
                    json!({"c": "lineTo", "x": base.0 - nx * half, "y": base.1 - ny * half}),
                ];
                out.push(json!({
                    "op": "strokePath",
                    "cmds": cmds,
                    "width": (size * 0.18).max(1.0),
                    "color": color_obj(color, 255),
                    "cap": "round",
                }));
            }
            3 => {
                let center = (px, py);
                let cmds = ellipse_cmds(center.0, center.1, size * 0.35, size * 0.35);
                out.push(json!({
                    "op": "fillPath",
                    "cmds": cmds,
                    "color": color_obj(color, 255),
                }));
            }
            4 => {
                let cmds = vec![
                    json!({"c": "moveTo", "x": px + ux * dir * size * 0.5, "y": py + uy * dir * size * 0.5}),
                    json!({"c": "lineTo", "x": px + nx * half, "y": py + ny * half}),
                    json!({"c": "lineTo", "x": px - ux * dir * size * 0.5, "y": py - uy * dir * size * 0.5}),
                    json!({"c": "lineTo", "x": px - nx * half, "y": py - ny * half}),
                    json!({"c": "close"}),
                ];
                out.push(json!({"op": "fillPath", "cmds": cmds, "color": color_obj(color, 255)}));
            }
            5 => {
                let s = size * 0.4;
                let cmds = vec![
                    json!({"c": "moveTo", "x": px - ux * s - nx * s, "y": py - uy * s - ny * s}),
                    json!({"c": "lineTo", "x": px + ux * s - nx * s, "y": py + uy * s - ny * s}),
                    json!({"c": "lineTo", "x": px + ux * s + nx * s, "y": py + uy * s + ny * s}),
                    json!({"c": "lineTo", "x": px - ux * s + nx * s, "y": py - uy * s + ny * s}),
                    json!({"c": "close"}),
                ];
                out.push(json!({"op": "fillPath", "cmds": cmds, "color": color_obj(color, 255)}));
            }
            6 => {
                let cmds = vec![
                    json!({"c": "moveTo", "x": base.0 + nx * half * 0.6, "y": base.1 + ny * half * 0.6}),
                    json!({"c": "lineTo", "x": tip.0, "y": tip.1}),
                    json!({"c": "lineTo", "x": base.0 - nx * half * 0.6, "y": base.1 - ny * half * 0.6}),
                ];
                out.push(json!({
                    "op": "strokePath",
                    "cmds": cmds,
                    "width": (size * 0.28).max(1.2),
                    "color": color_obj(color, 255),
                    "cap": "round",
                }));
            }
            _ => {
                let cmds = vec![
                    json!({"c": "moveTo", "x": tip.0, "y": tip.1}),
                    json!({"c": "lineTo", "x": base.0 + nx * half, "y": base.1 + ny * half}),
                    json!({"c": "lineTo", "x": base.0 - nx * half, "y": base.1 - ny * half}),
                    json!({"c": "close"}),
                ];
                out.push(json!({"op": "fillPath", "cmds": cmds, "color": color_obj(color, 255)}));
            }
        }
    }
    out
}

/// Caption text placement and wrapping from stored caption layout fields and `captionText`.
pub(crate) fn build_caption_ops(
    props: &Map<String, Value>,
    rect: (f64, f64, f64, f64),
) -> Vec<Value> {
    if !bval(props, "hasCaption").unwrap_or(false) {
        return Vec::new();
    }
    let Some(text) = sval(props, "captionText") else {
        return Vec::new();
    };
    let text = text.trim();
    if text.is_empty() {
        return Vec::new();
    }
    let (x, y, w, h) = rect;
    let direction = sval(props, "captionDirection").unwrap_or("Bottom");
    let vert_align = sval(props, "captionVertAlign").unwrap_or("Center");
    let gap = inum(props, "captionSpacing")
        .map(|v| v as f64 / HU_PER_PX)
        .unwrap_or(3.0);
    let cap_w_hu = inum(props, "captionWidth").unwrap_or(0);
    let font = 9.5_f64;
    let line_h = font * 1.35;
    let char_w = font * 0.95;
    let max_w = if cap_w_hu > 0 {
        (cap_w_hu as f64 / HU_PER_PX).max(16.0)
    } else if matches!(direction, "Left" | "Right") {
        140.0
    } else {
        w.max(24.0)
    };
    let per_line = ((max_w / char_w).floor() as usize).max(1);
    let mut lines: Vec<String> = Vec::new();
    let mut current = String::new();
    let mut current_len = 0usize;
    for word in text.split_whitespace() {
        let word_len = word.chars().count();
        let needs_space = !current.is_empty();
        if needs_space && current_len + 1 + word_len <= per_line {
            current.push(' ');
            current.push_str(word);
            current_len += 1 + word_len;
            continue;
        }
        if needs_space {
            lines.push(std::mem::take(&mut current));
            current_len = 0;
        }
        if word_len <= per_line {
            current.push_str(word);
            current_len = word_len;
        } else {
            for ch in word.chars() {
                if current_len >= per_line {
                    lines.push(std::mem::take(&mut current));
                    current_len = 0;
                }
                current.push(ch);
                current_len += 1;
            }
        }
    }
    if !current.is_empty() {
        lines.push(current);
    }
    let total_h = lines.len() as f64 * line_h;
    let (origin_x, origin_y, centered) = match direction {
        "Top" => (x, y - gap - total_h, true),
        "Left" => (
            x - gap - max_w,
            y + match vert_align {
                "Top" => 0.0,
                "Bottom" => (h - total_h).max(0.0),
                _ => ((h - total_h) * 0.5).max(0.0),
            },
            false,
        ),
        "Right" => (
            x + w + gap,
            y + match vert_align {
                "Top" => 0.0,
                "Bottom" => (h - total_h).max(0.0),
                _ => ((h - total_h) * 0.5).max(0.0),
            },
            false,
        ),
        _ => (x, y + h + gap, true),
    };
    let mut ops = Vec::with_capacity(lines.len());
    for (index, line) in lines.iter().enumerate() {
        let line_w = line.chars().count() as f64 * char_w;
        let line_x = if centered {
            origin_x + (w - line_w).max(0.0) * 0.5
        } else {
            origin_x
        };
        ops.push(json!({
            "op": "textRun",
            "x": line_x,
            "y": origin_y + index as f64 * line_h + font * 0.85,
            "text": line,
            "font_family": "Noto Sans KR",
            "font_size_px": font,
            "bold": false,
            "italic": false,
            "color": {"r": 0, "g": 0, "b": 0, "a": 255},
            "width_px": line_w,
        }));
    }
    ops
}
