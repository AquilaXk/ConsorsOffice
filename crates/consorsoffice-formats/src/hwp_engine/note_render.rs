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

use crate::hwp_engine::rhwp_compat::model::{InlineControl, Paragraph, ShapeKind};
use crate::hwp_engine::rhwp_compat::{ColorRef, HwpUnit};
use serde_json::{json, Map, Value};

use super::control_layout::HwpControlLayoutItem;
#[allow(
    unused_imports,
    reason = "re-exported for the merged note render contract"
)]
pub(crate) use super::note_equation::{has_note_equations, note_equation_boxes};
use super::note_props::{note_props_for, NoteObjectProps};
use super::note_render_image::{picture_reflection_op, transform_picture_op};
use super::note_render_style::{
    alpha_from_transparency, build_border_ops, build_caption_ops, build_effect_ops, build_fill_ops,
    build_line_arrows, build_line_effect_ops, bval as style_bval, color_obj, ellipse_cmds,
    has_border_override, has_fill_override, has_key, inum, line_cap, rounded_rect_cmds, shape_path,
    LegacyBorder, HU_PER_PX,
};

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
    object_type: &'static str,
    rect: (f64, f64, f64, f64),
    props: Map<String, Value>,
    active: bool,
    image_props: bool,
    rotation: f64,
    flip_h: bool,
    flip_v: bool,
    shift_x: f64,
    shift_y: f64,
    shape_kind: Option<ShapeKind>,
    legacy_fill: Option<ColorRef>,
    legacy_stroke: ColorRef,
    legacy_stroke_width: f64,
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
        if let Some(object_kind) = item.object_kind {
            let resolved = match object_kind {
                "picture" => Some(("picture", control_idx)),
                "textbox" => Some(("textbox", control_idx)),
                "shape" => Some(("shape", control_idx)),
                "line" => Some(("line", control_idx)),
                "table" => Some(("table", control_idx)),
                _ => None,
            };
            out.push(resolved.map(|(kind, inner)| (item_index, kind, inner)));
            continue;
        }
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
    if ["paddingLeft", "paddingTop", "paddingRight", "paddingBottom"]
        .iter()
        .any(|key| fnum(props, key).unwrap_or(0.0) > 0.0)
    {
        return true;
    }
    if bval(props, "softEdgeEnabled").unwrap_or(false)
        || bval(props, "reflectionEnabled").unwrap_or(false)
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

fn style_active(object_type: &str, props: &Map<String, Value>) -> bool {
    if props.is_empty() {
        return false;
    }
    let keys: &[&str] = match object_type {
        "picture" => &[
            "paddingLeft",
            "paddingTop",
            "paddingRight",
            "paddingBottom",
            "softEdgeEnabled",
            "softEdgeSize",
            "reflectionEnabled",
            "reflectionSize",
            "reflectionDistance",
            "shadowType",
            "shadowColor",
            "shadowOffsetX",
            "shadowOffsetY",
            "shadowTransparency",
            "glowEnabled",
            "glowColor",
            "glowTransparency",
            "glowSize",
            "borderColor",
            "borderWidth",
            "hasCaption",
            "captionText",
            "captionDirection",
            "captionVertAlign",
            "captionWidth",
            "captionSpacing",
            "captionIncludeMargin",
        ],
        "shape" | "line" | "textbox" => &[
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
            "roundRate",
            "tbMarginLeft",
            "tbMarginRight",
            "tbMarginTop",
            "tbMarginBottom",
            "tbVerticalAlign",
            "shadowType",
            "shadowColor",
            "shadowOffsetX",
            "shadowOffsetY",
            "shadowTransparency",
            "glowEnabled",
            "glowColor",
            "glowTransparency",
            "glowSize",
            "softEdgeEnabled",
            "softEdgeSize",
            "reflectionEnabled",
            "reflectionSize",
            "reflectionDistance",
            "hasCaption",
            "captionText",
            "captionDirection",
            "captionVertAlign",
            "captionWidth",
            "captionSpacing",
            "captionIncludeMargin",
        ],
        _ => &[],
    };
    keys.iter().any(|key| props.contains_key(*key))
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
    let mut shape_kind = None;
    let mut legacy_fill = None;
    let mut legacy_stroke = ColorRef::BLACK;
    let mut legacy_stroke_width = 1.0_f64;
    match control {
        Some(InlineControl::Shape(shape)) => {
            shape_kind = Some(shape.kind);
            legacy_fill = shape.fill_color;
            legacy_stroke = shape.stroke_color;
            legacy_stroke_width = shape.stroke_width.to_px().clamp(0.75, 4.0);
        }
        Some(InlineControl::TextBox(_)) => {
            legacy_stroke_width = 1.0;
        }
        Some(InlineControl::Picture(_)) => {
            legacy_stroke_width = 0.0;
        }
        _ => {}
    }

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
    let active = image_props || geometry_active || style_active(object_type, &props);
    Some(Descriptor {
        item_index,
        inner_control_idx,
        note_para_idx,
        object_type,
        rect: base_rect,
        props,
        active,
        image_props,
        rotation,
        flip_h,
        flip_v,
        shift_x,
        shift_y,
        shape_kind,
        legacy_fill,
        legacy_stroke,
        legacy_stroke_width,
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
        let mut out = json!({
            "op":"strokePath",
            "cmds":cmds,
            "width":op.get("stroke_width").cloned().unwrap_or(json!(1.0)),
            "color":color_copy(op),
        });
        if let Some(style) = op.get("style") {
            out["style"] = style.clone();
        }
        if let Some(cap) = op.get("cap") {
            out["cap"] = cap.clone();
        }
        vec![out]
    }
}

fn transform_vector(params: &MapParams, mut dx: f64, mut dy: f64) -> (f64, f64) {
    if params.flip_h {
        dx = -dx;
    }
    if params.flip_v {
        dy = -dy;
    }
    (
        dx * params.cos - dy * params.sin,
        dx * params.sin + dy * params.cos,
    )
}

fn transform_gradient_angle(angle_deg: f64, params: &MapParams) -> f64 {
    let rad = angle_deg.to_radians();
    let (vx, vy) = transform_vector(params, rad.cos(), rad.sin());
    if vx.abs() < 1e-12 && vy.abs() < 1e-12 {
        return 0.0;
    }
    vy.atan2(vx).to_degrees()
}

fn transformed_rect_bbox(
    x: f64,
    y: f64,
    w: f64,
    h: f64,
    params: &MapParams,
) -> (f64, f64, f64, f64) {
    let corners = [
        params.point(x, y),
        params.point(x + w, y),
        params.point(x + w, y + h),
        params.point(x, y + h),
    ];
    let (mut min_x, mut min_y, mut max_x, mut max_y) = (
        f64::INFINITY,
        f64::INFINITY,
        f64::NEG_INFINITY,
        f64::NEG_INFINITY,
    );
    for (cx, cy) in corners {
        min_x = min_x.min(cx);
        min_y = min_y.min(cy);
        max_x = max_x.max(cx);
        max_y = max_y.max(cy);
    }
    (
        min_x,
        min_y,
        (max_x - min_x).max(0.0),
        (max_y - min_y).max(0.0),
    )
}

fn transform_hatch_style(style: &str, params: &MapParams) -> &'static str {
    let rotation = params.sin.atan2(params.cos).to_degrees().rem_euclid(360.0);
    let swapped = (rotation - 90.0).abs() < 45.0 || (rotation - 270.0).abs() < 45.0;
    let mirrored = params.flip_h || params.flip_v;
    match style.to_ascii_lowercase().as_str() {
        "horizontal" => {
            if swapped {
                "Vertical"
            } else {
                "Horizontal"
            }
        }
        "vertical" => {
            if swapped {
                "Horizontal"
            } else {
                "Vertical"
            }
        }
        "slash" => {
            if swapped ^ mirrored {
                "BackSlash"
            } else {
                "Slash"
            }
        }
        "backslash" => {
            if swapped ^ mirrored {
                "Slash"
            } else {
                "BackSlash"
            }
        }
        "cross" | "crossdiagonal" => "Cross",
        _ => "Horizontal",
    }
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
        "fillGradient" => {
            let (Some(x), Some(y), Some(w), Some(h)) = (
                obj.get("x").and_then(Value::as_f64),
                obj.get("y").and_then(Value::as_f64),
                obj.get("width").and_then(Value::as_f64),
                obj.get("height").and_then(Value::as_f64),
            ) else {
                return vec![op.clone()];
            };
            let (bx, by, bw, bh) = transformed_rect_bbox(x, y, w, h, params);
            let mut map = obj.clone();
            map.insert("x".to_string(), json!(bx));
            map.insert("y".to_string(), json!(by));
            map.insert("width".to_string(), json!(bw));
            map.insert("height".to_string(), json!(bh));
            let angle = obj.get("angle_deg").and_then(Value::as_f64).unwrap_or(0.0);
            map.insert(
                "angle_deg".to_string(),
                json!(transform_gradient_angle(angle, params)),
            );
            vec![Value::Object(map)]
        }
        "fillHatch" => {
            let (Some(x), Some(y), Some(w), Some(h)) = (
                obj.get("x").and_then(Value::as_f64),
                obj.get("y").and_then(Value::as_f64),
                obj.get("width").and_then(Value::as_f64),
                obj.get("height").and_then(Value::as_f64),
            ) else {
                return vec![op.clone()];
            };
            let (bx, by, bw, bh) = transformed_rect_bbox(x, y, w, h, params);
            let mut map = obj.clone();
            map.insert("x".to_string(), json!(bx));
            map.insert("y".to_string(), json!(by));
            map.insert("width".to_string(), json!(bw));
            map.insert("height".to_string(), json!(bh));
            let style = obj
                .get("style")
                .and_then(Value::as_str)
                .unwrap_or("Horizontal");
            map.insert(
                "style".to_string(),
                json!(transform_hatch_style(style, params)),
            );
            vec![Value::Object(map)]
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
            let mut cmds = ellipse_cmds(cx, cy, rx, ry);
            map_path_cmds(&mut cmds, params);
            let mut out = Vec::new();
            if let Some(fill) = obj.get("fill").filter(|v| !v.is_null()) {
                out.push(json!({"op":"fillPath","cmds":cmds.clone(),"color":fill}));
            }
            if let Some(stroke) = obj.get("stroke").filter(|v| !v.is_null()) {
                let mut op = json!({
                    "op":"strokePath",
                    "cmds":cmds,
                    "width":obj.get("stroke_width").cloned().unwrap_or(json!(1.0)),
                    "color":stroke,
                });
                if let Some(style) = obj.get("style") {
                    op["style"] = style.clone();
                }
                if let Some(cap) = obj.get("cap") {
                    op["cap"] = cap.clone();
                }
                out.push(op);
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
        "fillPath" | "strokePath" | "clipPathPush" => {
            let mut map = obj.clone();
            if let Some(cmds) = map.get_mut("cmds").and_then(Value::as_array_mut) {
                map_path_cmds(cmds, params);
            }
            vec![Value::Object(map)]
        }
        "clipRectPush" => {
            let (Some(x), Some(y), Some(w), Some(h)) = (
                obj.get("x").and_then(Value::as_f64),
                obj.get("y").and_then(Value::as_f64),
                obj.get("width").and_then(Value::as_f64),
                obj.get("height").and_then(Value::as_f64),
            ) else {
                return vec![op.clone()];
            };
            let mut cmds = vec![
                json!({"c":"moveTo","x":x,"y":y}),
                json!({"c":"lineTo","x":x+w,"y":y}),
                json!({"c":"lineTo","x":x+w,"y":y+h}),
                json!({"c":"lineTo","x":x,"y":y+h}),
                json!({"c":"close"}),
            ];
            map_path_cmds(&mut cmds, params);
            vec![json!({"op":"clipPathPush","cmds":cmds})]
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
            let flipped = params.flip_h || params.flip_v;
            if rotation.abs() > 1e-6 || flipped {
                map.insert("op".to_string(), json!("rotatedTextRun"));
                map.insert("angle_deg".to_string(), json!(rotation));
                if params.flip_h {
                    map.insert("flip_h".to_string(), json!(true));
                } else {
                    map.remove("flip_h");
                }
                if params.flip_v {
                    map.insert("flip_v".to_string(), json!(true));
                } else {
                    map.remove("flip_v");
                }
            } else {
                map.insert("op".to_string(), json!("textRun"));
                map.remove("angle_deg");
                map.remove("flip_h");
                map.remove("flip_v");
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

fn op_kind(op: &Value) -> &str {
    op.get("op").and_then(Value::as_str).unwrap_or("")
}

fn is_fill_op(op: &Value) -> bool {
    matches!(
        op_kind(op),
        "fillRect" | "fillPath" | "fillGradient" | "fillHatch"
    )
}

fn is_border_op(op: &Value) -> bool {
    matches!(op_kind(op), "strokePath" | "strokeRect" | "strokeLine")
}

fn is_keep_text_op(op: &Value) -> bool {
    matches!(
        op_kind(op),
        "textRun" | "rotatedTextRun" | "clipRectPush" | "clipPop" | "clipPathPush" | "clipPathPop"
    )
}

fn extracted_fill_color(ops: &[(String, Value)]) -> Option<ColorRef> {
    for (_, op) in ops {
        if !is_fill_op(op) {
            continue;
        }
        let color = match op_kind(op) {
            "fillGradient" => op
                .get("stops")
                .and_then(Value::as_array)
                .and_then(|stops| stops.first())
                .and_then(|stop| stop.get(1).or_else(|| stop.get("color")))
                .or_else(|| op.get("color")),
            "fillHatch" => op
                .get("bg")
                .filter(|v| !v.is_null())
                .or_else(|| op.get("fg")),
            _ => op.get("color").or_else(|| op.get("fill")),
        };
        if let Some(color) = color.and_then(color_value_to_ref) {
            return Some(color);
        }
    }
    None
}

fn color_value_to_ref(value: &Value) -> Option<ColorRef> {
    Some(ColorRef::rgb(
        value.get("r")?.as_u64()? as u8,
        value.get("g")?.as_u64()? as u8,
        value.get("b")?.as_u64()? as u8,
    ))
}

fn extracted_border(ops: &[(String, Value)]) -> Option<(ColorRef, f64)> {
    for (_, op) in ops {
        if !is_border_op(op) {
            continue;
        }
        let color = op
            .get("color")
            .and_then(color_value_to_ref)
            .unwrap_or(ColorRef::BLACK);
        let width = op.get("width").and_then(Value::as_f64).unwrap_or(1.0);
        return Some((color, width));
    }
    None
}

fn adjust_text_positions(
    ops: &mut [(String, Value)],
    props: &Map<String, Value>,
    rect: (f64, f64, f64, f64),
    default_pad: f64,
) {
    let has_margin = [
        "tbMarginLeft",
        "tbMarginRight",
        "tbMarginTop",
        "tbMarginBottom",
    ]
    .iter()
    .any(|key| has_key(props, key));
    let vertical = props.get("tbVerticalAlign").and_then(Value::as_str);
    if !has_margin && vertical.is_none() {
        return;
    }
    let margin_px = |key: &str| inum(props, key).map(|hu| hu as f64 / HU_PER_PX);
    let ml = margin_px("tbMarginLeft").unwrap_or(default_pad);
    let mr = margin_px("tbMarginRight").unwrap_or(default_pad);
    let mt = margin_px("tbMarginTop").unwrap_or(default_pad);
    let mb = margin_px("tbMarginBottom").unwrap_or(default_pad);
    let dx = if has_key(props, "tbMarginLeft") {
        ml - default_pad
    } else {
        0.0
    };
    if dx.abs() > 1e-9 {
        for (_, op) in ops.iter_mut() {
            if matches!(op_kind(op), "textRun" | "rotatedTextRun") {
                if let Some(x) = op.get("x").and_then(Value::as_f64) {
                    op["x"] = json!(x + dx);
                }
            }
        }
    }
    let mut bbox: Option<(f64, f64)> = None;
    for (_, op) in ops.iter() {
        if !matches!(op_kind(op), "textRun" | "rotatedTextRun") {
            continue;
        }
        let Some(y) = op.get("y").and_then(Value::as_f64) else {
            continue;
        };
        let fs = op
            .get("font_size_px")
            .and_then(Value::as_f64)
            .unwrap_or(12.0);
        let top = y - fs * 0.85;
        let bottom = y + fs * 0.25;
        bbox = Some(match bbox {
            Some((min, max)) => (min.min(top), max.max(bottom)),
            None => (top, bottom),
        });
    }
    let Some((top, bottom)) = bbox else {
        return;
    };
    let inner_top = rect.1 + mt;
    let inner_bottom = rect.1 + rect.3 - mb;
    let inner_height = (inner_bottom - inner_top).max(1.0);
    let text_height = bottom - top;
    let target_top = match vertical.unwrap_or("Top") {
        "Center" | "center" => inner_top + (inner_height - text_height).max(0.0) * 0.5,
        "Bottom" | "bottom" => inner_bottom - text_height,
        _ => inner_top,
    };
    let dy = target_top - top;
    if dy.abs() > 1e-9 {
        for (_, op) in ops.iter_mut() {
            if matches!(op_kind(op), "textRun" | "rotatedTextRun") {
                if let Some(y) = op.get("y").and_then(Value::as_f64) {
                    op["y"] = json!(y + dy);
                }
            }
        }
    }
    let _ = mr;
}

fn picture_behind_ops(props: &Map<String, Value>, rect: (f64, f64, f64, f64)) -> Vec<Value> {
    let (x, y, w, h) = rect;
    let mut out = Vec::new();
    if inum(props, "shadowType").unwrap_or(0) != 0 {
        let color = inum(props, "shadowColor")
            .map(|raw| ColorRef::from_hwp_bgr(raw as u32))
            .unwrap_or(ColorRef::BLACK);
        let alpha = alpha_from_transparency(inum(props, "shadowTransparency").unwrap_or(0));
        let dx = fnum(props, "shadowOffsetX").unwrap_or(0.0) / HU_PER_PX;
        let dy = fnum(props, "shadowOffsetY").unwrap_or(0.0) / HU_PER_PX;
        out.push(json!({
            "op": "fillRect",
            "x": x + dx,
            "y": y + dy,
            "width": w,
            "height": h,
            "color": color_obj(color, alpha),
        }));
    }
    if style_bval(props, "glowEnabled").unwrap_or(false) {
        let color = inum(props, "glowColor")
            .map(|raw| ColorRef::from_hwp_bgr(raw as u32))
            .unwrap_or(ColorRef::WHITE);
        let alpha = alpha_from_transparency(inum(props, "glowTransparency").unwrap_or(0));
        let spread = fnum(props, "glowSize").unwrap_or(0.0) / 100.0 * w.min(h) * 0.25;
        for ring in (1..=3).rev() {
            let s = spread * ring as f64 / 3.0;
            if s <= 0.2 {
                continue;
            }
            let ring_alpha = (u16::from(alpha) / ring as u16).min(255) as u8;
            out.push(json!({
                "op": "fillRect",
                "x": x - s,
                "y": y - s,
                "width": w + s * 2.0,
                "height": h + s * 2.0,
                "color": color_obj(color, ring_alpha),
            }));
        }
    }
    out
}

fn picture_border_ops(props: &Map<String, Value>, rect: (f64, f64, f64, f64)) -> Vec<Value> {
    let width = fnum(props, "borderWidth").unwrap_or(0.0) / HU_PER_PX;
    if width <= 0.0 {
        return Vec::new();
    }
    let color = inum(props, "borderColor")
        .map(|raw| ColorRef::from_hwp_bgr(raw as u32))
        .unwrap_or(ColorRef::BLACK);
    let path = rounded_rect_cmds(rect.0, rect.1, rect.2, rect.3, 0.0);
    vec![json!({
        "op": "strokePath",
        "cmds": path,
        "width": width,
        "color": color_obj(color, 255),
    })]
}

fn rewrite_descriptor_ops(
    desc: &Descriptor,
    owned: Vec<(String, Value)>,
    ctx: &SliceObjectCtx<'_>,
) -> Vec<(String, Value)> {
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
    let primary_plane = owned
        .iter()
        .find(|(_, op)| is_fill_op(op) || is_border_op(op) || is_keep_text_op(op))
        .map(|(plane, _)| plane.clone())
        .or_else(|| owned.first().map(|(plane, _)| plane.clone()))
        .unwrap_or_else(|| "body".to_string());
    match desc.object_type {
        "picture" => rewrite_picture_ops(desc, owned, ctx),
        "shape" | "line" | "textbox" => {
            let mut planned: Vec<(String, Value)> = Vec::new();
            if desc.object_type == "line" {
                rewrite_line_ops(desc, &owned, &primary_plane, &mut planned);
            } else if desc.object_type == "textbox" {
                rewrite_textbox_ops(desc, &owned, &primary_plane, &mut planned);
            } else {
                rewrite_shape_ops(desc, &owned, &primary_plane, &mut planned);
            }
            planned
                .into_iter()
                .flat_map(|(plane, op)| {
                    transform_geometry_op(&op, &params)
                        .into_iter()
                        .map(move |mapped| (plane.clone(), mapped))
                })
                .collect()
        }
        _ => owned
            .into_iter()
            .flat_map(|(plane, op)| {
                transform_geometry_op(&op, &params)
                    .into_iter()
                    .map(move |mapped| (plane.clone(), mapped))
            })
            .collect(),
    }
}

fn rewrite_shape_ops(
    desc: &Descriptor,
    owned: &[(String, Value)],
    primary_plane: &str,
    out: &mut Vec<(String, Value)>,
) {
    let props = &desc.props;
    let rect = desc.rect;
    let fill_plane = owned
        .iter()
        .find(|(_, op)| is_fill_op(op))
        .map(|(plane, _)| plane.clone())
        .unwrap_or_else(|| primary_plane.to_string());
    let border_plane = owned
        .iter()
        .find(|(_, op)| is_border_op(op) && !matches!(op_kind(op), "strokeLine"))
        .map(|(plane, _)| plane.clone())
        .unwrap_or_else(|| primary_plane.to_string());
    let text_plane = owned
        .iter()
        .find(|(_, op)| matches!(op_kind(op), "textRun" | "rotatedTextRun"))
        .map(|(plane, _)| plane.clone())
        .unwrap_or_else(|| primary_plane.to_string());
    let fallback_cmds: Option<Vec<Value>> = owned.iter().find_map(|(_, op)| {
        if matches!(op_kind(op), "fillPath" | "strokePath") {
            op.get("cmds").and_then(Value::as_array).cloned()
        } else {
            None
        }
    });
    let round_rate = inum(props, "roundRate").unwrap_or(0);
    let shape_kind = desc.shape_kind.unwrap_or(ShapeKind::Rectangle);
    let path = shape_path(shape_kind, rect, round_rate, fallback_cmds.as_deref());
    let fill_ops = build_fill_ops(props, desc.legacy_fill, rect, &path);
    let border_ops = build_border_ops(
        props,
        LegacyBorder {
            color: desc.legacy_stroke,
            width_px: desc.legacy_stroke_width,
            default_line_type: if desc.legacy_stroke_width > 0.0 { 1 } else { 0 },
        },
        &path,
        None,
    );
    let (behind, after) =
        build_effect_ops(props, rect, &path, desc.legacy_fill, desc.legacy_stroke);
    let mut kept: Vec<(String, Value)> = owned
        .iter()
        .filter(|(_, op)| is_keep_text_op(op))
        .cloned()
        .collect();
    adjust_text_positions(&mut kept, props, rect, 4.0);
    for op in behind {
        out.push((primary_plane.to_string(), op));
    }
    for op in fill_ops {
        out.push((fill_plane.clone(), op));
    }
    for op in border_ops {
        out.push((border_plane.clone(), op));
    }
    out.extend(kept);
    for op in after {
        out.push((primary_plane.to_string(), op));
    }
    for op in build_caption_ops(props, rect) {
        out.push((text_plane.clone(), op));
    }
}

fn rewrite_textbox_ops(
    desc: &Descriptor,
    owned: &[(String, Value)],
    primary_plane: &str,
    out: &mut Vec<(String, Value)>,
) {
    let props = &desc.props;
    let rect = desc.rect;
    let fill_plane = owned
        .iter()
        .find(|(_, op)| is_fill_op(op))
        .map(|(plane, _)| plane.clone())
        .unwrap_or_else(|| primary_plane.to_string());
    let border_plane = owned
        .iter()
        .find(|(_, op)| is_border_op(op))
        .map(|(plane, _)| plane.clone())
        .unwrap_or_else(|| primary_plane.to_string());
    let text_plane = owned
        .iter()
        .find(|(_, op)| matches!(op_kind(op), "textRun" | "rotatedTextRun"))
        .map(|(plane, _)| plane.clone())
        .unwrap_or_else(|| primary_plane.to_string());
    let round_rate = inum(props, "roundRate").unwrap_or(0);
    let path = rounded_rect_cmds(
        rect.0,
        rect.1,
        rect.2,
        rect.3,
        if round_rate > 0 {
            rect.2.min(rect.3) * (round_rate.clamp(0, 50) as f64) / 100.0
        } else {
            0.0
        },
    );
    let old_fill: Vec<(String, Value)> = owned
        .iter()
        .filter(|(_, op)| is_fill_op(op))
        .cloned()
        .collect();
    let fill_override = has_fill_override(props);
    let legacy_fill = extracted_fill_color(&old_fill);
    let fill_ops: Vec<(String, Value)> =
        if fill_override || (round_rate > 0 && !old_fill.is_empty()) {
            build_fill_ops(props, legacy_fill, rect, &path)
                .into_iter()
                .map(|op| (fill_plane.clone(), op))
                .collect()
        } else {
            old_fill
        };
    let old_border: Vec<(String, Value)> = owned
        .iter()
        .filter(|(_, op)| is_border_op(op))
        .cloned()
        .collect();
    let border_override = has_border_override(props);
    let legacy_border = extracted_border(&old_border);
    let border_ops: Vec<(String, Value)> =
        if border_override || (round_rate > 0 && legacy_border.is_some()) {
            let legacy = match legacy_border {
                Some((color, width)) => LegacyBorder {
                    color,
                    width_px: width,
                    default_line_type: 1,
                },
                None => LegacyBorder {
                    color: ColorRef::BLACK,
                    width_px: 0.0,
                    default_line_type: 0,
                },
            };
            build_border_ops(props, legacy, &path, None)
                .into_iter()
                .map(|op| (border_plane.clone(), op))
                .collect()
        } else {
            old_border
        };
    let fill_hint = inum(props, "fillBgColor")
        .map(|raw| ColorRef::from_hwp_bgr(raw as u32))
        .or(legacy_fill);
    let border_hint = legacy_border
        .map(|(color, _)| color)
        .or_else(|| inum(props, "borderColor").map(|raw| ColorRef::from_hwp_bgr(raw as u32)))
        .unwrap_or(ColorRef::BLACK);
    let (behind, after) = build_effect_ops(props, rect, &path, fill_hint, border_hint);
    let mut kept: Vec<(String, Value)> = owned
        .iter()
        .filter(|(_, op)| is_keep_text_op(op))
        .cloned()
        .collect();
    adjust_text_positions(&mut kept, props, rect, 8.0);
    for op in behind {
        out.push((primary_plane.to_string(), op));
    }
    out.extend(fill_ops);
    out.extend(border_ops);
    out.extend(kept);
    for op in after {
        out.push((primary_plane.to_string(), op));
    }
    for op in build_caption_ops(props, rect) {
        out.push((text_plane.clone(), op));
    }
}

fn rewrite_line_ops(
    desc: &Descriptor,
    owned: &[(String, Value)],
    primary_plane: &str,
    out: &mut Vec<(String, Value)>,
) {
    let props = &desc.props;
    let (x1, y1, x2, y2, legacy_width, legacy_color, legacy_style) = owned
        .iter()
        .find_map(|(_, op)| {
            if op_kind(op) != "strokeLine" {
                return None;
            }
            Some((
                op.get("x1")?.as_f64()?,
                op.get("y1")?.as_f64()?,
                op.get("x2")?.as_f64()?,
                op.get("y2")?.as_f64()?,
                op.get("width").and_then(Value::as_f64).unwrap_or(1.0),
                op.get("color")
                    .and_then(color_value_to_ref)
                    .unwrap_or(desc.legacy_stroke),
                op.get("style")
                    .and_then(Value::as_str)
                    .unwrap_or("Solid")
                    .to_string(),
            ))
        })
        .unwrap_or((
            desc.rect.0,
            desc.rect.1 + desc.rect.3 * 0.5,
            desc.rect.0 + desc.rect.2,
            desc.rect.1 + desc.rect.3 * 0.5,
            desc.legacy_stroke_width.max(0.75),
            desc.legacy_stroke,
            "Solid".to_string(),
        ));
    let width = inum(props, "borderWidth")
        .map(|hu| (hu as f64 / HU_PER_PX).max(0.0))
        .unwrap_or(legacy_width);
    let color = inum(props, "borderColor")
        .map(|raw| ColorRef::from_hwp_bgr(raw as u32))
        .unwrap_or(legacy_color);
    let line_type = inum(props, "lineType");
    let style = match line_type {
        Some(0) => None,
        Some(1) => None,
        Some(other) => Some(match other {
            2 | 12 | 17 => "Dash",
            3 | 13 => "Dot",
            4 | 14 => "DashDot",
            5 | 15 => "DashDotDot",
            6 | 16 => "LongDash",
            7 => "CircleDot",
            8 => "DoubleSlim",
            9 => "SlimThick",
            10 => "ThickSlim",
            11 => "SlimThickSlim",
            _ => "Solid",
        }),
        None => {
            if legacy_style.eq_ignore_ascii_case("solid") {
                None
            } else {
                Some(match legacy_style.as_str() {
                    "Dash" => "Dash",
                    "Dot" => "Dot",
                    "DashDot" => "DashDot",
                    "DashDotDot" => "DashDotDot",
                    _ => "Solid",
                })
            }
        }
    };
    let cap = line_cap(props);
    let (behind, after) =
        build_line_effect_ops(props, x1, y1, x2, y2, desc.rect, width, style, cap);
    for op in behind {
        out.push((primary_plane.to_string(), op));
    }
    if width > 0.0 && line_type != Some(0) {
        let mut line = json!({
            "op": "strokeLine",
            "x1": x1, "y1": y1, "x2": x2, "y2": y2,
            "width": width,
            "color": color_obj(color, 255),
            "cap": cap,
        });
        if let Some(style) = style {
            line["style"] = json!(style);
        }
        out.push((primary_plane.to_string(), line));
        for op in build_line_arrows(props, x1, y1, x2, y2, color) {
            out.push((primary_plane.to_string(), op));
        }
    }
    for op in after {
        out.push((primary_plane.to_string(), op));
    }
    for op in build_caption_ops(props, desc.rect) {
        out.push((primary_plane.to_string(), op));
    }
}

fn rewrite_picture_ops(
    desc: &Descriptor,
    owned: Vec<(String, Value)>,
    ctx: &SliceObjectCtx<'_>,
) -> Vec<(String, Value)> {
    let props = &desc.props;
    let Some((plane, image_op)) = owned
        .iter()
        .find(|(_, op)| op_kind(op) == "drawImage")
        .cloned()
    else {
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
        return owned
            .into_iter()
            .flat_map(|(plane, op)| {
                transform_geometry_op(&op, &params)
                    .into_iter()
                    .map(move |mapped| (plane.clone(), mapped))
            })
            .collect();
    };
    let outer_rect = (
        image_op
            .get("x")
            .and_then(Value::as_f64)
            .unwrap_or(desc.rect.0)
            + desc.shift_x,
        image_op
            .get("y")
            .and_then(Value::as_f64)
            .unwrap_or(desc.rect.1)
            + desc.shift_y,
        image_op
            .get("width")
            .and_then(Value::as_f64)
            .unwrap_or(desc.rect.2),
        image_op
            .get("height")
            .and_then(Value::as_f64)
            .unwrap_or(desc.rect.3),
    );
    let mut map = image_op.as_object().cloned().unwrap_or_default();
    let model_size = ctx
        .paragraphs
        .get(desc.note_para_idx)
        .and_then(|paragraph| find_control(paragraph, "picture", desc.inner_control_idx))
        .and_then(|control| match control {
            InlineControl::Picture(pic) => Some((pic.width.raw(), pic.height.raw())),
            _ => None,
        })
        .unwrap_or((0, 0));
    if desc.image_props {
        transform_picture_op(&mut map, props, desc.shift_x, desc.shift_y, model_size);
    } else {
        if let Some(x) = map.get("x").and_then(Value::as_f64) {
            map.insert("x".to_string(), json!(x + desc.shift_x));
        }
        if let Some(y) = map.get("y").and_then(Value::as_f64) {
            map.insert("y".to_string(), json!(y + desc.shift_y));
        }
    }
    let mut out: Vec<(String, Value)> = Vec::new();
    for op in picture_behind_ops(props, outer_rect) {
        out.push((plane.clone(), op));
    }
    let reflection = picture_reflection_op(&map, props, outer_rect);
    out.push((plane.clone(), Value::Object(map)));
    if let Some(reflection) = reflection {
        out.push((plane.clone(), reflection));
    }
    for op in picture_border_ops(props, outer_rect) {
        out.push((plane.clone(), op));
    }
    // Keep any non-image owned ops (for example clip ops) shifted.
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
    for (other_plane, op) in owned {
        if op_kind(&op) == "drawImage" {
            continue;
        }
        if !params.has_transform() {
            out.push((other_plane, op));
            continue;
        }
        for mapped in transform_geometry_op(&op, &params) {
            out.push((other_plane.clone(), mapped));
        }
    }
    for op in build_caption_ops(props, outer_rect) {
        out.push((plane.clone(), op));
    }
    out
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
    let mut owned_indices: Vec<Vec<usize>> = vec![Vec::new(); descriptors.len()];
    for (index, owner) in owners.iter().enumerate() {
        if let Some(owner) = owner {
            owned_indices[*owner].push(index);
        }
    }
    let mut replacement: HashMap<usize, Vec<(String, Value)>> = HashMap::new();
    let mut skip: std::collections::HashSet<usize> = std::collections::HashSet::new();
    for (desc_idx, desc) in descriptors.iter().enumerate() {
        let indices = &owned_indices[desc_idx];
        if indices.is_empty() {
            continue;
        }
        let owned: Vec<(String, Value)> = indices
            .iter()
            .filter_map(|&index| ops.get(index).cloned())
            .collect();
        let rewritten = rewrite_descriptor_ops(desc, owned, ctx);
        let first_overall = indices[0];
        let mut first_for_plane: HashMap<String, usize> = HashMap::new();
        for &index in indices {
            let plane = ops[index].0.clone();
            first_for_plane.entry(plane).or_insert(index);
        }
        for &index in indices {
            skip.insert(index);
        }
        // Group rewritten ops per plane so each plane's ops stay next to the original block.
        let mut groups: Vec<(String, Vec<Value>)> = Vec::new();
        for (plane, op) in rewritten {
            if let Some((_, list)) = groups.iter_mut().find(|(p, _)| *p == plane) {
                list.push(op);
            } else {
                groups.push((plane, vec![op]));
            }
        }
        for (plane, ops_for_plane) in groups {
            let anchor = first_for_plane
                .get(&plane)
                .copied()
                .unwrap_or(first_overall);
            let entry = replacement.entry(anchor).or_default();
            for op in ops_for_plane {
                entry.push((plane.clone(), op));
            }
        }
    }
    let mut new_ops: Vec<(String, Value)> = Vec::with_capacity(ops.len());
    for (index, (plane, op)) in ops.drain(..).enumerate() {
        if let Some(items) = replacement.remove(&index) {
            new_ops.extend(items);
        }
        if skip.contains(&index) {
            continue;
        }
        new_ops.push((plane, op));
    }
    // Preserve any replacement whose anchor index was not visited (defensive).
    for items in replacement.into_values() {
        new_ops.extend(items);
    }
    *ops = new_ops;

    for desc in &descriptors {
        if let Some(item) = items.get_mut(desc.item_index) {
            item.x = desc.rect.0 + desc.shift_x;
            item.y = desc.rect.1 + desc.shift_y;
        }
    }
}

/// Equation note fallback used by the merged note render contract (`noteEquationBoxes`).
#[allow(dead_code, reason = "retained for the merged note render contract")]
pub(crate) fn augment_note_equations(
    session: &crate::hwp_engine::rhwp_compat::EditorSession,
    tree: &mut serde_json::Value,
    page_index: usize,
) -> bool {
    super::note_equation::augment_note_equations(session, tree, page_index)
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
    fn ellipse_path_has_closed_curve() {
        let cmds = ellipse_cmds(0.0, 0.0, 2.0, 1.0);
        assert_eq!(cmds.first().unwrap()["c"], "moveTo");
        assert_eq!(cmds.last().unwrap()["c"], "close");
        assert!(cmds.iter().any(|cmd| cmd["c"] == "cubicTo"));
    }
}
