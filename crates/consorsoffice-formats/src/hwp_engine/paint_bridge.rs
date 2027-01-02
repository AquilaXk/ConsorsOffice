//! PD-1198: converts the augmented v1 page layer tree JSON into the public `hwp2x` Paint IR v2
//! `PaintDocument`, so SVG, PNG and PDF output paths can render the same pages the editor shows.
//!
//! `hwp2x` 0.5.8 keeps the v1 `PageLayerTree` type and its SVG renderer private; only
//! `PaintDocument` and the paint backends are public. `PaintDocument` is serde-deserializable, so
//! this module maps each v1 op (the subset the v1 renderer emits) to its `PaintCommand` JSON form
//! and builds a `PaintDocument` from the augmented page trees. Pages without typeset notes never
//! take this path: callers keep using the original `hwp2x` output byte for byte.

use crate::hwp_engine::rhwp_compat::{PaintDocument, RenderProfile};
use serde_json::{json, Map, Value};

/// Converts an augmented v1 page tree JSON into a scene-tree JSON value for `PaintDocument`.
pub(crate) fn v1_tree_to_scene_json(
    tree: &Value,
    display_index: usize,
    revision: u64,
    profile: RenderProfile,
    include_debug: bool,
) -> Option<Value> {
    let width = number(tree, "widthPx").or_else(|| number(tree, "width_px"))?;
    let height = number(tree, "heightPx").or_else(|| number(tree, "height_px"))?;
    let page_index = number(tree, "pageIndex")
        .or_else(|| number(tree, "page_index"))
        .map_or(display_index, |v| v as usize);

    let mut background = Vec::new();
    let mut flow = Vec::new();
    let mut float_overlay = Vec::new();
    let mut foreground = Vec::new();

    if let Some(layers) = tree.get("layers").and_then(Value::as_array) {
        for layer in layers {
            let plane = layer.get("plane").and_then(Value::as_str).unwrap_or("body");
            let Some(ops) = layer.get("ops").and_then(Value::as_array) else {
                continue;
            };
            let commands = convert_ops(ops, profile)?;
            if commands.is_empty() {
                continue;
            }
            let leaf = json!({ "node": "leaf", "commands": commands });
            match plane {
                "background" | "behindText" => background.push(leaf),
                "inFrontOfText" => float_overlay.push(leaf),
                _ => flow.push(leaf),
            }
        }
    }

    if include_debug && profile == RenderProfile::Screen {
        if let Some(ops) = tree.get("debugOps").and_then(Value::as_array) {
            let commands = convert_ops(ops, profile)?;
            if !commands.is_empty() {
                foreground.push(json!({ "node": "leaf", "commands": commands }));
            }
        }
    }

    Some(json!({
        "schemaVersion": 2,
        "revision": revision,
        "pageIndex": page_index,
        "widthPx": width,
        "heightPx": height,
        "profile": profile_name(profile),
        "planes": [
            { "plane": "masterBackground", "nodes": background },
            { "plane": "flowContent", "nodes": flow },
            { "plane": "floatOverlay", "nodes": float_overlay },
            { "plane": "pageForeground", "nodes": foreground },
        ],
        "links": [],
    }))
}

/// Builds a `PaintDocument` from augmented v1 page trees.
pub(crate) fn paint_document_from_trees(
    trees: &[(usize, Value)],
    revision: u64,
    profile: RenderProfile,
    include_debug: bool,
) -> Result<PaintDocument, String> {
    let mut pages = Vec::with_capacity(trees.len());
    for (display_index, tree) in trees {
        let width = number(tree, "widthPx")
            .or_else(|| number(tree, "width_px"))
            .unwrap_or(0.0);
        let height = number(tree, "heightPx")
            .or_else(|| number(tree, "height_px"))
            .unwrap_or(0.0);
        let page_index = number(tree, "pageIndex")
            .or_else(|| number(tree, "page_index"))
            .map_or(*display_index, |v| v as usize);
        let scene =
            v1_tree_to_scene_json(tree, *display_index, revision, profile, include_debug)
                .ok_or_else(|| format!("unsupported v1 page op on page {}", display_index + 1))?;
        pages.push(json!({
            "pageIndex": page_index,
            "widthPx": width,
            "heightPx": height,
            "tree": scene,
        }));
    }
    let doc = json!({
        "schemaVersion": 2,
        "revision": revision,
        "profile": profile_name(profile),
        "pages": pages,
        "resources": {
            "images": [],
            "fonts": [],
            "gradients": [],
            "clips": [],
            "dedupHits": 0,
        },
    });
    let paint: PaintDocument =
        serde_json::from_value(doc).map_err(|err| format!("paint document decode: {err}"))?;
    Ok(paint)
}

fn profile_name(profile: RenderProfile) -> &'static str {
    match profile {
        RenderProfile::Print => "print",
        _ => "screen",
    }
}

fn number(value: &Value, key: &str) -> Option<f64> {
    value
        .get(key)
        .and_then(Value::as_f64)
        .filter(|v| v.is_finite())
}

fn string<'a>(value: &'a Value, key: &str) -> Option<&'a str> {
    value.get(key).and_then(Value::as_str)
}

fn flag(value: &Value, key: &str) -> bool {
    value.get(key).and_then(Value::as_bool).unwrap_or(false)
}

fn color_json(value: Option<&Value>) -> Value {
    let channel = |key: &str| {
        value
            .and_then(|c| c.get(key))
            .and_then(Value::as_u64)
            .unwrap_or(0)
            .min(255)
    };
    let alpha = value
        .and_then(|c| c.get("a"))
        .and_then(Value::as_u64)
        .unwrap_or(255)
        .min(255);
    json!({
        "r": channel("r"),
        "g": channel("g"),
        "b": channel("b"),
        "a": alpha,
    })
}

fn rect_json(x: f64, y: f64, width: f64, height: f64) -> Value {
    json!({ "x": x, "y": y, "width": width.max(0.0), "height": height.max(0.0) })
}

fn dash_array_for(style: Option<&str>, width: f64) -> Vec<f64> {
    let w = width.max(1.0);
    match style.unwrap_or("Solid").to_ascii_lowercase().as_str() {
        "dashed" | "dash" | "longdash" => vec![w * 4.0, w * 2.0],
        "dotted" | "dot" => vec![w, w * 2.0],
        "dashdot" => vec![w * 4.0, w * 2.0, w, w * 2.0],
        "dashdotdot" => vec![w * 4.0, w * 2.0, w, w * 2.0, w, w * 2.0],
        "circledot" => vec![w, w * 2.0],
        _ => Vec::new(),
    }
}

fn cap_json(cap: Option<&str>) -> &'static str {
    match cap.map(str::to_ascii_lowercase).as_deref() {
        Some("round") => "round",
        Some("square") => "square",
        _ => "butt",
    }
}

fn stroke_json_style(width: f64, style: Option<&str>, cap: Option<&str>) -> Value {
    json!({
        "width": width.max(0.0),
        "dash_array": dash_array_for(style, width),
        "dash_offset": 0.0,
        "cap": cap_json(cap),
        "join": "miter",
        "miter_limit": 4.0,
    })
}

fn hatch_style_camel(style: Option<&str>) -> &'static str {
    match style.unwrap_or("Horizontal") {
        "Vertical" | "vertical" => "vertical",
        "BackSlash" | "backSlash" => "backSlash",
        "Slash" | "slash" => "slash",
        "Cross" | "cross" => "cross",
        "CrossDiagonal" | "crossDiagonal" => "crossDiagonal",
        _ => "horizontal",
    }
}

fn text_angle(op: &Value) -> f64 {
    number(op, "angle_deg")
        .or_else(|| number(op, "angleDeg"))
        .unwrap_or(0.0)
}

fn solid_brush(color: Value) -> Value {
    json!({ "brush": "solid", "data": color })
}

fn border_line_style(style: &str) -> &'static str {
    match style.to_ascii_lowercase().as_str() {
        "none" => "none",
        "solid" => "solid",
        "dash" => "dash",
        "dot" => "dot",
        "dashdot" => "dashDot",
        "dashdotdot" => "dashDotDot",
        "longdash" => "longDash",
        "circledot" => "circleDot",
        "doubleslim" => "doubleSlim",
        "slimthick" => "slimThick",
        "thickslim" => "thickSlim",
        "slimthickslim" => "slimThickSlim",
        "wave" => "wave",
        "doublewave" => "doubleWave",
        "thick3d" => "thick3D",
        "thick3dreverse" => "thick3DReverse",
        "slim3d" => "slim3D",
        "slim3dreverse" => "slim3DReverse",
        _ => "solid",
    }
}

fn path_verbs(cmds: &[Value]) -> Option<Vec<Value>> {
    let mut verbs = Vec::with_capacity(cmds.len());
    for cmd in cmds {
        let tag = cmd.get("c").and_then(Value::as_str)?;
        let x = || cmd.get("x").and_then(Value::as_f64);
        let y = || cmd.get("y").and_then(Value::as_f64);
        let verb = match tag {
            "moveTo" => json!({ "v": "moveTo", "x": x()?, "y": y()? }),
            "lineTo" => json!({ "v": "lineTo", "x": x()?, "y": y()? }),
            "quadTo" => json!({
                "v": "quadTo",
                "x1": cmd.get("x1").and_then(Value::as_f64)?,
                "y1": cmd.get("y1").and_then(Value::as_f64)?,
                "x": x()?,
                "y": y()?,
            }),
            "curveTo" | "cubicTo" => json!({
                "v": "cubicTo",
                "x1": cmd.get("x1").and_then(Value::as_f64)?,
                "y1": cmd.get("y1").and_then(Value::as_f64)?,
                "x2": cmd.get("x2").and_then(Value::as_f64)?,
                "y2": cmd.get("y2").and_then(Value::as_f64)?,
                "x": x()?,
                "y": y()?,
            }),
            "close" => json!({ "v": "close" }),
            _ => return None,
        };
        verbs.push(verb);
    }
    Some(verbs)
}

fn convert_ops(ops: &[Value], profile: RenderProfile) -> Option<Vec<Value>> {
    let mut out = Vec::with_capacity(ops.len());
    let mut pending_hint: Option<(u64, i64, bool)> = None;
    for op in ops {
        let kind = op.get("op").and_then(Value::as_str)?;
        if kind == "textStyleHint" {
            let ratio = op
                .get("ratio_percent")
                .and_then(Value::as_u64)
                .or_else(|| op.get("ratioPercent").and_then(Value::as_u64))
                .unwrap_or(100);
            let spacing = op
                .get("spacing_percent")
                .and_then(Value::as_i64)
                .or_else(|| op.get("spacingPercent").and_then(Value::as_i64))
                .unwrap_or(0);
            let screen_only = flag(op, "screen_only") || flag(op, "screenOnly");
            pending_hint = Some((ratio, spacing, screen_only));
            continue;
        }
        if let Some((_, _, screen_only)) = pending_hint {
            if screen_only && profile == RenderProfile::Print {
                pending_hint = None;
                continue;
            }
        }
        if kind == "transformPush" {
            pending_hint = None;
            out.push(json!({ "cmd": "save" }));
            out.push(json!({
                "cmd": "concatTransform",
                "a": number(op, "a").unwrap_or(1.0),
                "b": number(op, "b").unwrap_or(0.0),
                "c": number(op, "c").unwrap_or(0.0),
                "d": number(op, "d").unwrap_or(1.0),
                "e": number(op, "e").unwrap_or(0.0),
                "f": number(op, "f").unwrap_or(0.0),
            }));
            continue;
        }
        if kind == "transformPop" {
            pending_hint = None;
            out.push(json!({ "cmd": "restore" }));
            continue;
        }
        let take_hint =
            |slot: &mut Option<(u64, i64, bool)>| slot.take().unwrap_or((100, 0, false));
        let command = match kind {
            "fillRect" => {
                pending_hint = None;
                let x = number(op, "x")?;
                let y = number(op, "y")?;
                let w = number(op, "width")?;
                let h = number(op, "height")?;
                json!({
                    "cmd": "fillRect",
                    "rect": rect_json(x, y, w, h),
                    "brush": solid_brush(color_json(op.get("color"))),
                })
            }
            "fillGradient" => {
                pending_hint = None;
                let x = number(op, "x")?;
                let y = number(op, "y")?;
                let w = number(op, "width")?;
                let h = number(op, "height")?;
                let angle = number(op, "angle_deg")
                    .or_else(|| number(op, "angleDeg"))
                    .unwrap_or(0.0);
                let rad = angle.to_radians();
                let (sin_a, cos_a) = rad.sin_cos();
                let cx = x + w * 0.5;
                let cy = y + h * 0.5;
                let half = 0.5 * (w.abs() * cos_a.abs() + h.abs() * sin_a.abs());
                let stops: Vec<Value> = op
                    .get("stops")
                    .and_then(Value::as_array)
                    .map(|items| {
                        items
                            .iter()
                            .filter_map(|item| {
                                let (offset, color) = match item {
                                    Value::Array(pair) => (pair.first()?.as_f64()?, pair.get(1)?),
                                    Value::Object(map) => {
                                        (map.get("offset")?.as_f64()?, map.get("color")?)
                                    }
                                    _ => return None,
                                };
                                Some(json!({ "offset": offset, "color": color_json(Some(color)) }))
                            })
                            .collect()
                    })
                    .unwrap_or_default();
                json!({
                    "cmd": "fillRect",
                    "rect": rect_json(x, y, w, h),
                    "brush": {
                        "brush": "linearGradient",
                        "data": {
                            "x0": cx - cos_a * half,
                            "y0": cy - sin_a * half,
                            "x1": cx + cos_a * half,
                            "y1": cy + sin_a * half,
                            "stops": stops,
                            "spread": "pad",
                        },
                    },
                })
            }
            "fillRadialGradient" => {
                pending_hint = None;
                let x = number(op, "x")?;
                let y = number(op, "y")?;
                let w = number(op, "width")?;
                let h = number(op, "height")?;
                let stops: Vec<Value> = op
                    .get("stops")
                    .and_then(Value::as_array)
                    .map(|items| {
                        items
                            .iter()
                            .filter_map(|item| {
                                let (offset, color) = match item {
                                    Value::Array(pair) => (pair.first()?.as_f64()?, pair.get(1)?),
                                    Value::Object(map) => {
                                        (map.get("offset")?.as_f64()?, map.get("color")?)
                                    }
                                    _ => return None,
                                };
                                Some(json!({ "offset": offset, "color": color_json(Some(color)) }))
                            })
                            .collect()
                    })
                    .unwrap_or_default();
                let cx = number(op, "cx")?;
                let cy = number(op, "cy")?;
                let r = number(op, "r")?.max(1.0);
                json!({
                    "cmd": "fillRect",
                    "rect": rect_json(x, y, w, h),
                    "brush": {
                        "brush": "radialGradient",
                        "data": {
                            "cx": cx,
                            "cy": cy,
                            "r": r,
                            "fx": cx,
                            "fy": cy,
                            "stops": stops,
                        },
                    },
                })
            }
            "fillHatch" => {
                pending_hint = None;
                let x = number(op, "x")?;
                let y = number(op, "y")?;
                let w = number(op, "width")?;
                let h = number(op, "height")?;
                let bg = match op.get("bg") {
                    Some(Value::Null) | None => Value::Null,
                    Some(c) => color_json(Some(c)),
                };
                json!({
                    "cmd": "fillRect",
                    "rect": rect_json(x, y, w, h),
                    "brush": {
                        "brush": "hatchPattern",
                        "data": {
                            "kind": hatch_style_camel(string(op, "style")),
                            "fg": color_json(op.get("fg")),
                            "bg": bg,
                            "spacing_pt": 6.0,
                            "line_width_pt": 0.75,
                        },
                    },
                })
            }
            "strokeRect" => {
                pending_hint = None;
                let x = number(op, "x")?;
                let y = number(op, "y")?;
                let w = number(op, "width")?;
                let h = number(op, "height")?;
                let stroke_width = number(op, "stroke_width").unwrap_or(1.0);
                json!({
                    "cmd": "strokeRect",
                    "rect": rect_json(x, y, w, h),
                    "stroke": stroke_json_style(
                        stroke_width,
                        string(op, "style"),
                        string(op, "cap"),
                    ),
                    "color": color_json(op.get("color")),
                })
            }
            "strokeLine" => {
                pending_hint = None;
                let raw_style = string(op, "style").unwrap_or("Solid");
                let style = border_line_style(raw_style);
                let width = number(op, "width").unwrap_or(1.0);
                json!({
                    "cmd": "strokeLine",
                    "x1": number(op, "x1")?,
                    "y1": number(op, "y1")?,
                    "x2": number(op, "x2")?,
                    "y2": number(op, "y2")?,
                    "stroke": stroke_json_style(width, Some(raw_style), string(op, "cap")),
                    "color": color_json(op.get("color")),
                    "border_style": style,
                })
            }
            "drawEllipse" => {
                pending_hint = None;
                let fill = match op.get("fill") {
                    Some(Value::Null) | None => Value::Null,
                    Some(c) => solid_brush(color_json(Some(c))),
                };
                let stroke = match op.get("stroke") {
                    Some(Value::Null) | None => Value::Null,
                    Some(c) => json!([
                        stroke_json_style(
                            number(op, "stroke_width").unwrap_or(1.0),
                            string(op, "style"),
                            string(op, "cap"),
                        ),
                        color_json(Some(c)),
                    ]),
                };
                json!({
                    "cmd": "drawEllipse",
                    "cx": number(op, "cx")?,
                    "cy": number(op, "cy")?,
                    "rx": number(op, "rx")?,
                    "ry": number(op, "ry")?,
                    "fill": fill,
                    "stroke": stroke,
                })
            }
            "fillPath" => {
                pending_hint = None;
                let cmds = op.get("cmds").and_then(Value::as_array)?;
                json!({
                    "cmd": "fillPath",
                    "path": { "verbs": path_verbs(cmds)? },
                    "fill_rule": "nonZero",
                    "brush": solid_brush(color_json(op.get("color"))),
                })
            }
            "strokePath" => {
                pending_hint = None;
                let cmds = op.get("cmds").and_then(Value::as_array)?;
                json!({
                    "cmd": "strokePath",
                    "path": { "verbs": path_verbs(cmds)? },
                    "stroke": stroke_json_style(
                        number(op, "width").unwrap_or(1.0),
                        string(op, "style"),
                        string(op, "cap"),
                    ),
                    "color": color_json(op.get("color")),
                })
            }
            "drawImage" => {
                pending_hint = None;
                let x = number(op, "x")?;
                let y = number(op, "y")?;
                let w = number(op, "width")?;
                let h = number(op, "height")?;
                json!({
                    "cmd": "drawInlineImage",
                    "rect": rect_json(x, y, w, h),
                    "mime": string(op, "mime").unwrap_or("image/png"),
                    "data_base64": string(op, "data_base64")
                        .or_else(|| string(op, "dataBase64"))
                        .unwrap_or(""),
                    "opacity": 1.0,
                })
            }
            "textRun" | "rotatedTextRun" => {
                let (ratio_percent, spacing_percent, _) = take_hint(&mut pending_hint);
                let x = number(op, "x")?;
                let y = number(op, "y")?;
                let mut decorations = Map::new();
                decorations.insert("outline".to_string(), json!("none"));
                decorations.insert("emboss".to_string(), json!("none"));
                if flag(op, "underline") {
                    decorations.insert(
                        "underline".to_string(),
                        json!({ "style": "single", "color": null, "position": "bottom" }),
                    );
                }
                if flag(op, "strikeout") {
                    decorations.insert(
                        "strikeout".to_string(),
                        json!({ "style": "single", "color": null }),
                    );
                }
                let flipped = flag(op, "flip_h") || flag(op, "flip_v");
                if kind == "rotatedTextRun" && !flipped {
                    decorations.insert(
                        "rotated".to_string(),
                        json!({
                            "angleDeg": text_angle(op),
                            "pivotX": x,
                            "pivotY": y,
                        }),
                    );
                }
                json!({
                    "cmd": "drawText",
                    "x": x,
                    "y": y,
                    "text": string(op, "text")?,
                    "font_family": string(op, "font_family")
                        .or_else(|| string(op, "fontFamily"))
                        .unwrap_or("serif"),
                    "font_size_px": number(op, "font_size_px")
                        .or_else(|| number(op, "fontSizePx"))
                        .unwrap_or(12.0),
                    "bold": flag(op, "bold"),
                    "italic": flag(op, "italic"),
                    "color": color_json(op.get("color")),
                    "width_px": number(op, "width_px")
                        .or_else(|| number(op, "widthPx"))
                        .unwrap_or(0.0),
                    "ratio_percent": ratio_percent,
                    "spacing_percent": spacing_percent,
                    "decorations": decorations,
                    "editor_only": false,
                })
            }
            "clipRectPush" => {
                pending_hint = None;
                json!({
                    "cmd": "pushClip",
                    "shape": {
                        "kind": "rect",
                        "data": rect_json(
                            number(op, "x")?,
                            number(op, "y")?,
                            number(op, "width")?,
                            number(op, "height")?,
                        ),
                    },
                })
            }
            "clipPathPush" => {
                pending_hint = None;
                let cmds = op.get("cmds").and_then(Value::as_array)?;
                json!({
                    "cmd": "pushClip",
                    "shape": {
                        "kind": "vectorPath",
                        "data": {
                            "path": { "verbs": path_verbs(cmds)? },
                            "fill_rule": "nonZero",
                        },
                    },
                })
            }
            "clipPop" | "clipPathPop" => {
                pending_hint = None;
                json!({ "cmd": "popClip" })
            }
            "debugBox" => {
                pending_hint = None;
                json!({
                    "cmd": "debugBox",
                    "rect": rect_json(
                        number(op, "x")?,
                        number(op, "y")?,
                        number(op, "width")?,
                        number(op, "height")?,
                    ),
                    "label": string(op, "label").unwrap_or(""),
                    "is_table": flag(op, "is_table") || flag(op, "isTable"),
                })
            }
            _ => return None,
        };
        if matches!(kind, "textRun" | "rotatedTextRun")
            && (flag(op, "flip_h") || flag(op, "flip_v"))
        {
            let x = number(op, "x").unwrap_or(0.0);
            let y = number(op, "y").unwrap_or(0.0);
            let angle = text_angle(op).to_radians();
            let (sin_a, cos_a) = angle.sin_cos();
            let sx = if flag(op, "flip_h") { -1.0 } else { 1.0 };
            let sy = if flag(op, "flip_v") { -1.0 } else { 1.0 };
            let a = cos_a * sx;
            let b = sin_a * sx;
            let c = -sin_a * sy;
            let d = cos_a * sy;
            let e = x - a * x - c * y;
            let f = y - b * x - d * y;
            out.push(json!({ "cmd": "save" }));
            out.push(json!({
                "cmd": "concatTransform",
                "a": a, "b": b, "c": c, "d": d, "e": e, "f": f,
            }));
            out.push(command);
            out.push(json!({ "cmd": "restore" }));
            continue;
        }
        out.push(command);
    }
    Some(out)
}
