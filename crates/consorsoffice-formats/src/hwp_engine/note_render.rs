//! PD-1199: renders stored extended note-object properties onto note slice ops.
//!
//! Notes are laid out in a private `EditorSession`; this module transforms the resulting slice
//! ops and control-layout items for the note-scoped pictures, shapes, text boxes and tables:
//!
//! - Offsets (horizontal/vertical, paragraph-relative or paper/page-relative) shift the object
//!   ops and its selectable box, clamped to the page while `restrictInPage` is not disabled.
//! - Rotation and flips transform shape/text-box geometry (rects and ellipses become polygon
//!   paths, lines rotate around the object center, text becomes a rotated text run).
//! - Pictures are cropped, tone-adjusted, flipped and rotated by decoding the inline image,
//!   transforming pixels and encoding PNG again; only when an image-affecting property is set.
//!
//! Everything is scoped to note slices so root-object extended rendering can evolve separately.

use std::collections::{HashMap, VecDeque};

use hwp2x::model::{InlineControl, Paragraph, ShapeKind};
use hwp2x::HwpUnit;
use serde_json::{json, Map, Value};

use super::control_layout::HwpControlLayoutItem;
use super::note_props::{note_props_for, NoteObjectProps};
use super::note_render_image::transform_picture_op;

pub(crate) struct SliceObjectCtx<'a> {
    pub(crate) note_kind: &'a str,
    pub(crate) section: usize,
    pub(crate) root_para: usize,
    pub(crate) control_idx: usize,
    pub(crate) paragraphs: &'a [Paragraph],
    pub(crate) props: &'a NoteObjectProps,
}

pub(crate) struct RenderFrame {
    pub(crate) page_w: f64,
    pub(crate) page_h: f64,
    /// Final slot translation applied after this module (slot top minus slice origin).
    pub(crate) final_dy: f64,
}

#[derive(Debug, Clone)]
struct Descriptor {
    item_index: usize,
    inner_control_idx: usize,
    note_para_idx: usize,
    rect: (f64, f64, f64, f64),
    props: Map<String, Value>,
    active: bool,
    image_props: bool,
    rotation: f64,
    flip_h: bool,
    flip_v: bool,
    shift_x: f64,
    shift_y: f64,
}

fn fnum(props: &Map<String, Value>, key: &str) -> Option<f64> {
    props
        .get(key)
        .and_then(Value::as_f64)
        .filter(|v| v.is_finite())
}

fn bval(props: &Map<String, Value>, key: &str) -> Option<bool> {
    props.get(key).and_then(Value::as_bool)
}

fn hv(value: Option<&Value>) -> HwpUnit {
    let raw = value
        .and_then(Value::as_i64)
        .unwrap_or(0)
        .clamp(-1_000_000_000, 1_000_000_000);
    HwpUnit::new(raw as i32)
}

fn is_paper_relative(value: Option<&Value>) -> bool {
    value
        .and_then(Value::as_str)
        .is_some_and(|s| matches!(s.to_ascii_lowercase().as_str(), "paper" | "page"))
}

fn align_seat(align: Option<&Value>, extent: f64, vertical: bool) -> f64 {
    match align
        .and_then(Value::as_str)
        .map(str::to_ascii_lowercase)
        .as_deref()
    {
        Some("center") => extent * 0.5,
        Some("right") if !vertical => extent,
        Some("bottom") if vertical => extent,
        _ => 0.0,
    }
}

/// Maps a paragraph control at the note-scoped ordinal to its inline control.
fn find_control<'a>(
    paragraph: &'a Paragraph,
    object_type: &str,
    inner_control_idx: usize,
) -> Option<&'a InlineControl> {
    let mut ordinal = 0usize;
    for run in &paragraph.runs {
        let Some(control) = &run.control else {
            continue;
        };
        let matches = match (object_type, control) {
            ("picture", InlineControl::Picture(_)) => true,
            ("shape", InlineControl::Shape(shape)) => !matches!(shape.kind, ShapeKind::Line),
            ("line", InlineControl::Shape(shape)) => matches!(shape.kind, ShapeKind::Line),
            ("textbox", InlineControl::TextBox(_)) => true,
            ("table", InlineControl::Table(_)) => true,
            _ => false,
        };
        if matches {
            if ordinal == inner_control_idx {
                return Some(control);
            }
            ordinal += 1;
        }
    }
    None
}

/// Resolves item kinds (which cannot distinguish a shape from a text box on their own) to the
/// note control type and ordinal by pairing items with model controls in run order.
fn resolve_item_objects(
    ctx: &SliceObjectCtx<'_>,
    items: &[HwpControlLayoutItem],
) -> Vec<Option<(usize, &'static str, usize)>> {
    struct ParaQueues {
        shape: VecDeque<(&'static str, usize)>,
        line: VecDeque<(&'static str, usize)>,
        pictures: usize,
        tables: usize,
    }
    let build_queues = |para_idx: usize| -> Option<ParaQueues> {
        let paragraph = ctx.paragraphs.get(para_idx)?;
        let mut shape = VecDeque::new();
        let mut line = VecDeque::new();
        let (mut shape_ord, mut line_ord, mut textbox_ord) = (0usize, 0usize, 0usize);
        let (mut pictures, mut tables) = (0usize, 0usize);
        for run in &paragraph.runs {
            match run.control.as_ref() {
                Some(InlineControl::Picture(_)) => pictures += 1,
                Some(InlineControl::Table(_)) => tables += 1,
                Some(InlineControl::TextBox(_)) => {
                    shape.push_back(("textbox", textbox_ord));
                    textbox_ord += 1;
                }
                Some(InlineControl::Shape(s)) if !matches!(s.kind, ShapeKind::Line) => {
                    shape.push_back(("shape", shape_ord));
                    shape_ord += 1;
                }
                Some(InlineControl::Shape(_)) => {
                    line.push_back(("line", line_ord));
                    line_ord += 1;
                }
                _ => {}
            }
        }
        Some(ParaQueues {
            shape,
            line,
            pictures,
            tables,
        })
    };

    let mut queues: HashMap<usize, ParaQueues> = HashMap::new();
    let mut out = Vec::with_capacity(items.len());
    for (item_index, item) in items.iter().enumerate() {
        let Some(para_idx) = item.para_idx else {
            out.push(None);
            continue;
        };
        let control_idx = item.control_idx.unwrap_or(0);
        let resolved = match item.kind {
            "image" => {
                let q = queues.entry(para_idx).or_insert_with(|| {
                    build_queues(para_idx).unwrap_or(ParaQueues {
                        shape: VecDeque::new(),
                        line: VecDeque::new(),
                        pictures: 0,
                        tables: 0,
                    })
                });
                (control_idx < q.pictures).then_some(("picture", control_idx))
            }
            "table" => {
                let q = queues.entry(para_idx).or_insert_with(|| {
                    build_queues(para_idx).unwrap_or(ParaQueues {
                        shape: VecDeque::new(),
                        line: VecDeque::new(),
                        pictures: 0,
                        tables: 0,
                    })
                });
                (control_idx < q.tables).then_some(("table", control_idx))
            }
            "shape" => {
                let q = queues.entry(para_idx).or_insert_with(|| {
                    build_queues(para_idx).unwrap_or(ParaQueues {
                        shape: VecDeque::new(),
                        line: VecDeque::new(),
                        pictures: 0,
                        tables: 0,
                    })
                });
                q.shape.pop_front().or(Some(("shape", control_idx)))
            }
            "line" => {
                let q = queues.entry(para_idx).or_insert_with(|| {
                    build_queues(para_idx).unwrap_or(ParaQueues {
                        shape: VecDeque::new(),
                        line: VecDeque::new(),
                        pictures: 0,
                        tables: 0,
                    })
                });
                q.line.pop_front()
            }
            _ => None,
        };
        out.push(resolved.map(|(object_type, inner)| (item_index, object_type, inner)));
    }
    out
}

fn point_in_rect(x: f64, y: f64, rect: (f64, f64, f64, f64), pad: f64) -> bool {
    x >= rect.0 - pad
        && x <= rect.0 + rect.2 + pad
        && y >= rect.1 - pad
        && y <= rect.1 + rect.3 + pad
}

fn op_anchor(op: &Value) -> Option<(f64, f64, f64)> {
    let kind = op.get("op").and_then(Value::as_str)?;
    let n = |key: &str| op.get(key).and_then(Value::as_f64);
    match kind {
        "textRun" | "rotatedTextRun" => {
            let fs = n("font_size_px").unwrap_or(12.0);
            Some((n("x")?, n("y")?, fs * 0.4))
        }
        "fillRect" | "strokeRect" | "drawImage" | "fillGradient" | "fillHatch" | "clipRectPush" => {
            let (x, y, w, h) = (n("x")?, n("y")?, n("width")?, n("height")?);
            Some((x + w * 0.5, y + h * 0.5, 0.0))
        }
        "drawEllipse" | "ellipse" => Some((n("cx")?, n("cy")?, 0.0)),
        "strokeLine" => {
            let (x1, y1, x2, y2) = (n("x1")?, n("y1")?, n("x2")?, n("y2")?);
            Some(((x1 + x2) * 0.5, (y1 + y2) * 0.5, 0.0))
        }
        "fillPath" | "strokePath" => {
            let cmds = op.get("cmds").and_then(Value::as_array)?;
            let (mut min_x, mut min_y, mut max_x, mut max_y) = (
                f64::INFINITY,
                f64::INFINITY,
                f64::NEG_INFINITY,
                f64::NEG_INFINITY,
            );
            for cmd in cmds {
                if let (Some(x), Some(y)) = (
                    cmd.get("x").and_then(Value::as_f64),
                    cmd.get("y").and_then(Value::as_f64),
                ) {
                    min_x = min_x.min(x);
                    max_x = max_x.max(x);
                    min_y = min_y.min(y);
                    max_y = max_y.max(y);
                }
            }
            if !min_x.is_finite() {
                return None;
            }
            Some(((min_x + max_x) * 0.5, (min_y + max_y) * 0.5, 0.0))
        }
        _ => None,
    }
}

fn find_owners(ops: &[(String, Value)], descriptors: &[Descriptor]) -> Vec<Option<usize>> {
    let mut owners = vec![None; ops.len()];
    for (op_index, (_, op)) in ops.iter().enumerate() {
        let Some((ax, ay, pad)) = op_anchor(op) else {
            continue;
        };
        let mut best: Option<(usize, f64)> = None;
        for (desc_idx, desc) in descriptors.iter().enumerate() {
            if !desc.active {
                continue;
            }
            if !point_in_rect(ax, ay, desc.rect, 2.0 + pad) {
                continue;
            }
            let area = desc.rect.2 * desc.rect.3;
            if best.is_none_or(|(_, best_area)| area < best_area) {
                best = Some((desc_idx, area));
            }
        }
        owners[op_index] = best.map(|(idx, _)| idx);
    }
    owners
}

fn image_props_requested(props: &Map<String, Value>) -> bool {
    let rotation = fnum(props, "rotationAngle").unwrap_or(0.0);
    if rotation.abs() > 1e-6
        || bval(props, "horzFlip").unwrap_or(false)
        || bval(props, "vertFlip").unwrap_or(false)
    {
        return true;
    }
    if ["cropLeft", "cropTop", "cropRight", "cropBottom"]
        .iter()
        .any(|key| fnum(props, key).unwrap_or(0.0) > 0.0)
    {
        return true;
    }
    if ["brightness", "contrast", "transparency"]
        .iter()
        .any(|key| fnum(props, key).unwrap_or(0.0).abs() > 1e-9)
    {
        return true;
    }
    props
        .get("effect")
        .and_then(Value::as_str)
        .is_some_and(|effect| {
            !matches!(effect.to_ascii_lowercase().as_str(), "realpic" | "original")
        })
}

fn build_descriptor(
    ctx: &SliceObjectCtx<'_>,
    items: &[HwpControlLayoutItem],
    item_index: usize,
    object_type: &'static str,
    inner_control_idx: usize,
    frame: &RenderFrame,
) -> Option<Descriptor> {
    let item = items.get(item_index)?;
    let note_para_idx = item.para_idx.unwrap_or(0);
    let props = note_props_for(
        ctx.props,
        ctx.note_kind,
        ctx.section,
        ctx.root_para,
        ctx.control_idx,
        note_para_idx,
        object_type,
        inner_control_idx,
    )?
    .clone();
    let rotation = fnum(&props, "rotationAngle")
        .unwrap_or(0.0)
        .rem_euclid(360.0);
    let rotation = if rotation > 180.0 {
        rotation - 360.0
    } else {
        rotation
    };
    let flip_h = bval(&props, "horzFlip").unwrap_or(false);
    let flip_v = bval(&props, "vertFlip").unwrap_or(false);
    let base_rect = (item.x, item.y, item.w, item.h);

    let paragraph = ctx.paragraphs.get(note_para_idx);
    let control = paragraph.and_then(|p| find_control(p, object_type, inner_control_idx));

    let mut rel_dx = 0.0;
    let mut rel_dy = 0.0;
    let mut paper_x: Option<f64> = None;
    let mut paper_y: Option<f64> = None;
    match object_type {
        "shape" | "line" => {
            let (ox, oy) = match control {
                Some(InlineControl::Shape(shape)) => {
                    (shape.x_offset.to_px(), shape.y_offset.to_px())
                }
                _ => (0.0, 0.0),
            };
            if is_paper_relative(props.get("horzRelTo")) {
                paper_x = Some(ox - align_seat(props.get("horzAlign"), base_rect.2, false));
            }
            if is_paper_relative(props.get("vertRelTo")) {
                paper_y = Some(oy - align_seat(props.get("vertAlign"), base_rect.3, true));
            }
        }
        "picture" | "textbox" | "table" => {
            let hx = hv(props.get("horzOffset")).to_px();
            let vy = hv(props.get("vertOffset")).to_px();
            if is_paper_relative(props.get("horzRelTo")) {
                paper_x = Some(hx - align_seat(props.get("horzAlign"), base_rect.2, false));
            } else {
                rel_dx = hx;
            }
            if is_paper_relative(props.get("vertRelTo")) {
                paper_y = Some(vy - align_seat(props.get("vertAlign"), base_rect.3, true));
            } else {
                rel_dy = vy;
            }
        }
        _ => {}
    }

    let mut x_private = base_rect.0 + rel_dx;
    let mut y_private = base_rect.1 + rel_dy;
    if let Some(px) = paper_x {
        x_private = px;
    }
    if let Some(py) = paper_y {
        y_private = py - frame.final_dy;
    }
    // Clamp into the page area while restrictInPage is enabled (default true).
    if bval(&props, "restrictInPage").unwrap_or(true) && frame.page_w > 0.0 && frame.page_h > 0.0 {
        let max_x = (frame.page_w - base_rect.2).max(0.0);
        let max_y = (frame.page_h - base_rect.3).max(0.0);
        let final_x = x_private.clamp(0.0, max_x);
        let final_y = (y_private + frame.final_dy).clamp(0.0, max_y);
        x_private = final_x;
        y_private = final_y - frame.final_dy;
    }
    let shift_x = x_private - base_rect.0;
    let shift_y = y_private - base_rect.1;
    let image_props = object_type == "picture" && image_props_requested(&props);
    let geometry_active =
        rotation.abs() > 1e-6 || flip_h || flip_v || shift_x.abs() > 1e-9 || shift_y.abs() > 1e-9;
    let active = image_props || geometry_active;
    Some(Descriptor {
        item_index,
        inner_control_idx,
        note_para_idx,
        rect: base_rect,
        props,
        active,
        image_props,
        rotation,
        flip_h,
        flip_v,
        shift_x,
        shift_y,
    })
}

fn shift_keys(obj: &mut Map<String, Value>, dx: f64, dy: f64) {
    for (key, add) in [
        ("x", dx),
        ("x1", dx),
        ("x2", dx),
        ("cx", dx),
        ("cx1", dx),
        ("cx2", dx),
        ("y", dy),
        ("y1", dy),
        ("y2", dy),
        ("cy", dy),
        ("cy1", dy),
        ("cy2", dy),
    ] {
        if let Some(value) = obj.get_mut(key) {
            if let Some(number) = value.as_f64() {
                *value = json!(number + add);
            }
        }
    }
    if let Some(cmds) = obj.get_mut("cmds").and_then(Value::as_array_mut) {
        for cmd in cmds {
            if let Some(cmd_obj) = cmd.as_object_mut() {
                shift_keys_no_cmds(cmd_obj, dx, dy);
            }
        }
    }
}

fn shift_keys_no_cmds(obj: &mut Map<String, Value>, dx: f64, dy: f64) {
    for (key, add) in [
        ("x", dx),
        ("x1", dx),
        ("x2", dx),
        ("cx", dx),
        ("cx1", dx),
        ("cx2", dx),
        ("y", dy),
        ("y1", dy),
        ("y2", dy),
        ("cy", dy),
        ("cy1", dy),
        ("cy2", dy),
    ] {
        if let Some(value) = obj.get_mut(key) {
            if let Some(number) = value.as_f64() {
                *value = json!(number + add);
            }
        }
    }
}

struct MapParams {
    center: (f64, f64),
    cos: f64,
    sin: f64,
    flip_h: bool,
    flip_v: bool,
    shift: (f64, f64),
}

impl MapParams {
    fn new(
        center: (f64, f64),
        angle_deg: f64,
        flip_h: bool,
        flip_v: bool,
        shift: (f64, f64),
    ) -> Self {
        let rad = angle_deg.to_radians();
        let (sin, cos) = rad.sin_cos();
        Self {
            center,
            cos,
            sin,
            flip_h,
            flip_v,
            shift,
        }
    }

    fn has_transform(&self) -> bool {
        self.flip_h
            || self.flip_v
            || (self.cos - 1.0).abs() > 1e-9
            || self.sin.abs() > 1e-9
            || self.shift.0.abs() > 1e-9
            || self.shift.1.abs() > 1e-9
    }

    fn point(&self, x: f64, y: f64) -> (f64, f64) {
        let mut dx = x - self.center.0;
        let mut dy = y - self.center.1;
        if self.flip_h {
            dx = -dx;
        }
        if self.flip_v {
            dy = -dy;
        }
        let rx = dx * self.cos - dy * self.sin;
        let ry = dx * self.sin + dy * self.cos;
        (
            self.center.0 + rx + self.shift.0,
            self.center.1 + ry + self.shift.1,
        )
    }
}

fn map_attr(obj: &mut Map<String, Value>, params: &MapParams, x_key: &str, y_key: &str) {
    let (Some(x), Some(y)) = (
        obj.get(x_key).and_then(Value::as_f64),
        obj.get(y_key).and_then(Value::as_f64),
    ) else {
        return;
    };
    let (nx, ny) = params.point(x, y);
    obj.insert(x_key.to_string(), json!(nx));
    obj.insert(y_key.to_string(), json!(ny));
}

fn map_path_cmds(cmds: &mut [Value], params: &MapParams) {
    for cmd in cmds {
        let Some(obj) = cmd.as_object_mut() else {
            continue;
        };
        map_attr(obj, params, "x", "y");
        map_attr(obj, params, "x1", "y1");
        map_attr(obj, params, "x2", "y2");
        map_attr(obj, params, "cx", "cy");
        map_attr(obj, params, "cx1", "cy1");
        map_attr(obj, params, "cx2", "cy2");
    }
}

fn color_copy(op: &Map<String, Value>) -> Value {
    op.get("color")
        .cloned()
        .unwrap_or_else(|| json!({"r":0,"g":0,"b":0}))
}

fn rect_path_ops(op: &Map<String, Value>, kind: &str) -> Vec<Value> {
    let (Some(x), Some(y), Some(w), Some(h)) = (
        op.get("x").and_then(Value::as_f64),
        op.get("y").and_then(Value::as_f64),
        op.get("width").and_then(Value::as_f64),
        op.get("height").and_then(Value::as_f64),
    ) else {
        return Vec::new();
    };
    let cmds = vec![
        json!({"c":"moveTo","x":x,"y":y}),
        json!({"c":"lineTo","x":x+w,"y":y}),
        json!({"c":"lineTo","x":x+w,"y":y+h}),
        json!({"c":"lineTo","x":x,"y":y+h}),
        json!({"c":"close"}),
    ];
    if kind == "fillRect" {
        vec![json!({"op":"fillPath","cmds":cmds,"color":color_copy(op)})]
    } else {
        vec![json!({
            "op":"strokePath",
            "cmds":cmds,
            "width":op.get("width").cloned().unwrap_or(json!(1.0)),
            "color":color_copy(op),
            "style":op.get("style").cloned().unwrap_or(json!("Solid")),
        })]
    }
}

fn gradient_first_color(op: &Map<String, Value>) -> Value {
    let stops = op.get("stops").and_then(Value::as_array);
    if let Some(stop) = stops.and_then(|items| items.first()) {
        if let Some(pair) = stop.as_array() {
            if let Some(color) = pair.get(1) {
                return color.clone();
            }
        }
        if let Some(obj) = stop.as_object() {
            if let Some(color) = obj.get("color") {
                return color.clone();
            }
        }
    }
    color_copy(op)
}

fn ellipse_path_cmds(cx: f64, cy: f64, rx: f64, ry: f64) -> Vec<Value> {
    const STEPS: usize = 32;
    let mut cmds = Vec::with_capacity(STEPS + 2);
    for i in 0..=STEPS {
        let angle = std::f64::consts::TAU * i as f64 / STEPS as f64;
        let x = cx + rx * angle.cos();
        let y = cy + ry * angle.sin();
        cmds.push(if i == 0 {
            json!({"c":"moveTo","x":x,"y":y})
        } else {
            json!({"c":"lineTo","x":x,"y":y})
        });
    }
    cmds.push(json!({"c":"close"}));
    cmds
}

fn transform_geometry_op(op: &Value, params: &MapParams) -> Vec<Value> {
    let Some(obj) = op.as_object() else {
        return vec![op.clone()];
    };
    let Some(kind) = obj.get("op").and_then(Value::as_str) else {
        return vec![op.clone()];
    };
    let only_shift = !params.flip_h
        && !params.flip_v
        && (params.cos - 1.0).abs() <= 1e-9
        && params.sin.abs() <= 1e-9;
    if only_shift {
        let mut shifted = obj.clone();
        shift_keys(&mut shifted, params.shift.0, params.shift.1);
        return vec![Value::Object(shifted)];
    }
    match kind {
        "fillRect" | "strokeRect" => {
            let ops = rect_path_ops(obj, kind);
            if ops.is_empty() {
                return vec![op.clone()];
            }
            ops.into_iter()
                .map(|mut value| {
                    if let Some(map) = value.as_object_mut() {
                        if let Some(cmds) = map.get_mut("cmds").and_then(Value::as_array_mut) {
                            map_path_cmds(cmds, params);
                        }
                    }
                    value
                })
                .collect()
        }
        "fillGradient" | "fillHatch" => {
            // Gradients/hatches cannot follow arbitrary rotation; keep the solid base color.
            let (Some(x), Some(y), Some(w), Some(h)) = (
                obj.get("x").and_then(Value::as_f64),
                obj.get("y").and_then(Value::as_f64),
                obj.get("width").and_then(Value::as_f64),
                obj.get("height").and_then(Value::as_f64),
            ) else {
                return vec![op.clone()];
            };
            let color = if kind == "fillGradient" {
                gradient_first_color(obj)
            } else {
                obj.get("fg").cloned().unwrap_or_else(|| color_copy(obj))
            };
            let mut cmds = vec![
                json!({"c":"moveTo","x":x,"y":y}),
                json!({"c":"lineTo","x":x+w,"y":y}),
                json!({"c":"lineTo","x":x+w,"y":y+h}),
                json!({"c":"lineTo","x":x,"y":y+h}),
                json!({"c":"close"}),
            ];
            map_path_cmds(&mut cmds, params);
            vec![json!({"op":"fillPath","cmds":cmds,"color":color})]
        }
        "drawEllipse" => {
            let (Some(cx), Some(cy), Some(rx), Some(ry)) = (
                obj.get("cx").and_then(Value::as_f64),
                obj.get("cy").and_then(Value::as_f64),
                obj.get("rx").and_then(Value::as_f64),
                obj.get("ry").and_then(Value::as_f64),
            ) else {
                return vec![op.clone()];
            };
            let mut cmds = ellipse_path_cmds(cx, cy, rx, ry);
            map_path_cmds(&mut cmds, params);
            let mut out = Vec::new();
            if let Some(fill) = obj.get("fill").filter(|v| !v.is_null()) {
                out.push(json!({"op":"fillPath","cmds":cmds.clone(),"color":fill}));
            }
            if let Some(stroke) = obj.get("stroke").filter(|v| !v.is_null()) {
                out.push(json!({
                    "op":"strokePath",
                    "cmds":cmds,
                    "width":obj.get("stroke_width").cloned().unwrap_or(json!(1.0)),
                    "color":stroke,
                }));
            }
            if out.is_empty() {
                vec![op.clone()]
            } else {
                out
            }
        }
        "strokeLine" => {
            let mut map = obj.clone();
            map_attr(&mut map, params, "x1", "y1");
            map_attr(&mut map, params, "x2", "y2");
            vec![Value::Object(map)]
        }
        "fillPath" | "strokePath" => {
            let mut map = obj.clone();
            if let Some(cmds) = map.get_mut("cmds").and_then(Value::as_array_mut) {
                map_path_cmds(cmds, params);
            }
            vec![Value::Object(map)]
        }
        "textRun" | "rotatedTextRun" => {
            let Some(x) = obj.get("x").and_then(Value::as_f64) else {
                return vec![op.clone()];
            };
            let Some(y) = obj.get("y").and_then(Value::as_f64) else {
                return vec![op.clone()];
            };
            let (nx, ny) = params.point(x, y);
            let mut map = obj.clone();
            map.insert("x".to_string(), json!(nx));
            map.insert("y".to_string(), json!(ny));
            let rotation = (params.sin).atan2(params.cos).to_degrees();
            let flipped = params.flip_h ^ params.flip_v;
            if rotation.abs() > 1e-6 || flipped {
                map.insert("op".to_string(), json!("rotatedTextRun"));
                let angle = if params.flip_h && !params.flip_v {
                    -rotation
                } else {
                    rotation
                };
                map.insert("angle_deg".to_string(), json!(angle));
            }
            vec![Value::Object(map)]
        }
        _ => {
            let mut map = obj.clone();
            shift_keys(&mut map, params.shift.0, params.shift.1);
            vec![Value::Object(map)]
        }
    }
}

/// Applies stored note-object properties to one note slice in place.
///
/// `ops` and `items` stay in the private slice page frame; the caller translates them into the
/// final note slot afterwards (`final_dy` is used only to compute paper-relative positions and
/// page-edge clamps in final page coordinates).
pub(crate) fn apply_note_object_props(
    ops: &mut Vec<(String, Value)>,
    items: &mut [HwpControlLayoutItem],
    ctx: &SliceObjectCtx<'_>,
    frame: &RenderFrame,
) {
    let resolved = resolve_item_objects(ctx, items);
    let mut descriptors: Vec<Descriptor> = Vec::new();
    for resolved_item in resolved.into_iter().flatten() {
        let (item_index, object_type, inner_control_idx) = resolved_item;
        if let Some(desc) = build_descriptor(
            ctx,
            items,
            item_index,
            object_type,
            inner_control_idx,
            frame,
        ) {
            if desc.active {
                descriptors.push(desc);
            }
        }
    }
    if descriptors.is_empty() {
        return;
    }

    let owners = find_owners(ops, &descriptors);
    let mut new_ops: Vec<(String, Value)> = Vec::with_capacity(ops.len());
    for (index, (plane, op)) in ops.drain(..).enumerate() {
        let Some(desc_idx) = owners[index] else {
            new_ops.push((plane, op));
            continue;
        };
        let desc = &descriptors[desc_idx];
        let center = (
            desc.rect.0 + desc.rect.2 * 0.5,
            desc.rect.1 + desc.rect.3 * 0.5,
        );
        let params = MapParams::new(
            center,
            desc.rotation,
            desc.flip_h,
            desc.flip_v,
            (desc.shift_x, desc.shift_y),
        );
        let is_image_op = op.get("op").and_then(Value::as_str) == Some("drawImage");
        if desc.image_props && is_image_op {
            let mut image_op = op.clone();
            if let Some(map) = image_op.as_object_mut() {
                if let Some(paragraph) = ctx.paragraphs.get(desc.note_para_idx) {
                    let model_size = find_control(paragraph, "picture", desc.inner_control_idx)
                        .and_then(|control| match control {
                            InlineControl::Picture(pic) => {
                                Some((pic.width.raw(), pic.height.raw()))
                            }
                            _ => None,
                        })
                        .unwrap_or((0, 0));
                    transform_picture_op(map, &desc.props, desc.shift_x, desc.shift_y, model_size);
                }
            }
            new_ops.push((plane, image_op));
            continue;
        }
        if !params.has_transform() {
            new_ops.push((plane, op));
            continue;
        }
        for transformed in transform_geometry_op(&op, &params) {
            new_ops.push((plane.clone(), transformed));
        }
    }
    *ops = new_ops;

    for desc in &descriptors {
        if let Some(item) = items.get_mut(desc.item_index) {
            item.x = desc.rect.0 + desc.shift_x;
            item.y = desc.rect.1 + desc.shift_y;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn map_point_rotates_and_shifts_around_original_center() {
        let params = MapParams::new((10.0, 10.0), 90.0, false, false, (5.0, 0.0));
        let (x, y) = params.point(10.0, 0.0);
        assert!((x - 25.0).abs() < 1e-9);
        assert!((y - 10.0).abs() < 1e-9);
    }

    #[test]
    fn ellipse_path_has_closed_polygon() {
        let cmds = ellipse_path_cmds(0.0, 0.0, 2.0, 1.0);
        assert_eq!(cmds.first().unwrap()["c"], "moveTo");
        assert_eq!(cmds.last().unwrap()["c"], "close");
        assert!(cmds.len() >= 30);
    }
}
