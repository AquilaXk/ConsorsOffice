//! Selection frames for controls nested in table cells and header/footer paragraphs.
//!
//! `hwp2x` 0.5.8 does not expose per-control rectangles for nested containers, but the v1 page
//! layer tree still paints them (`drawImage` for pictures, `strokePath`/`drawEllipse` for
//! shapes and text boxes). This module pairs those rendered operations with the model objects
//! inside each table cell rectangle or header/footer band in document order, failing closed
//! (no item emitted) when the evidence is missing or does not match the expected footprint.

use std::collections::HashMap;

use crate::hwp_engine::rhwp_compat::model::{
    Document, HeaderFooter, InlineControl, Paragraph, ShapeKind, Table, TextWrapMode,
};
use crate::hwp_engine::rhwp_compat::EditorSession;
use serde_json::Value;

use super::control_layout::RenderedPage;
use super::control_layout::{HwpCellPathEntry, HwpControlLayoutItem, HwpHeaderFooterRef};
use super::object_props::HeaderFooterKind;
use super::session::HwpCellPathStep;

const PX_PER_MM: f64 = 96.0 / 25.4;
const SIZE_TOLERANCE_PX: f64 = 1.0;
const SIZE_TOLERANCE_RATIO: f64 = 0.02;

#[derive(Debug, Clone, Copy)]
struct Rect {
    x: f64,
    y: f64,
    w: f64,
    h: f64,
}

impl Rect {
    fn intersects(self, other: Rect) -> bool {
        let overlap_w = (self.x + self.w).min(other.x + other.w) - self.x.max(other.x);
        let overlap_h = (self.y + self.h).min(other.y + other.h) - self.y.max(other.y);
        overlap_w > 0.5 && overlap_h > 0.5
    }

    fn size_matches(self, other: Rect) -> bool {
        let tol_w = (self.w.max(other.w) * SIZE_TOLERANCE_RATIO).max(SIZE_TOLERANCE_PX);
        let tol_h = (self.h.max(other.h) * SIZE_TOLERANCE_RATIO).max(SIZE_TOLERANCE_PX);
        (self.w - other.w).abs() <= tol_w && (self.h - other.h).abs() <= tol_h
    }
}

fn finite(op: &Value, key: &str) -> Option<f64> {
    op.get(key)
        .and_then(Value::as_f64)
        .filter(|value| value.is_finite())
}

fn path_bounds(cmds: &[Value]) -> Option<Rect> {
    let mut min_x = f64::INFINITY;
    let mut min_y = f64::INFINITY;
    let mut max_x = f64::NEG_INFINITY;
    let mut max_y = f64::NEG_INFINITY;
    let mut seen = false;
    let mut point = |x: f64, y: f64| {
        if x.is_finite() && y.is_finite() {
            min_x = min_x.min(x);
            min_y = min_y.min(y);
            max_x = max_x.max(x);
            max_y = max_y.max(y);
            seen = true;
        }
    };
    for cmd in cmds {
        for (xk, yk) in [("x", "y"), ("x1", "y1"), ("x2", "y2"), ("x3", "y3")] {
            if let (Some(x), Some(y)) = (finite(cmd, xk), finite(cmd, yk)) {
                point(x, y);
            }
        }
    }
    if !seen {
        return None;
    }
    Some(Rect {
        x: min_x,
        y: min_y,
        w: (max_x - min_x).max(0.0),
        h: (max_y - min_y).max(0.0),
    })
}

fn matches_chart(rect: Rect, rendered: &RenderedPage) -> bool {
    rendered.charts.iter().any(|chart| {
        let diff = |a: f64, b: f64| (a - b).abs() <= 1.0;
        diff(rect.x, chart.x)
            && diff(rect.y, chart.y)
            && diff(rect.w, chart.w)
            && diff(rect.h, chart.h)
    })
}

fn collect_hits(tree: &Value, rendered: &RenderedPage) -> (Vec<Rect>, Vec<Rect>) {
    let mut images = Vec::new();
    let mut shapes = Vec::new();
    let Some(layers) = tree.get("layers").and_then(Value::as_array) else {
        return (images, shapes);
    };
    for layer in layers {
        if layer.get("plane").and_then(Value::as_str) == Some("background") {
            continue;
        }
        let Some(ops) = layer.get("ops").and_then(Value::as_array) else {
            continue;
        };
        for op in ops {
            match op.get("op").and_then(Value::as_str) {
                Some("drawImage") => {
                    if let (Some(x), Some(y), Some(w), Some(h)) = (
                        finite(op, "x"),
                        finite(op, "y"),
                        finite(op, "width"),
                        finite(op, "height"),
                    ) {
                        images.push(Rect { x, y, w, h });
                    }
                }
                Some("fillRect") => {
                    // Missing pictures on the Screen profile render as a light placeholder rect.
                    let color = op.get("color");
                    let placeholder = color.and_then(|c| {
                        let r = c.get("r")?.as_u64()?;
                        let g = c.get("g")?.as_u64()?;
                        let b = c.get("b")?.as_u64()?;
                        (r == 241 && g == 245 && b == 249).then_some(())
                    });
                    if placeholder.is_some() {
                        if let (Some(x), Some(y), Some(w), Some(h)) = (
                            finite(op, "x"),
                            finite(op, "y"),
                            finite(op, "width"),
                            finite(op, "height"),
                        ) {
                            images.push(Rect { x, y, w, h });
                        }
                    }
                }
                Some("strokePath") => {
                    if let Some(cmds) = op.get("cmds").and_then(Value::as_array) {
                        if let Some(rect) = path_bounds(cmds) {
                            if !matches_chart(rect, rendered) {
                                shapes.push(rect);
                            }
                        }
                    }
                }
                Some("drawEllipse") => {
                    if let (Some(cx), Some(cy), Some(rx), Some(ry)) = (
                        finite(op, "cx"),
                        finite(op, "cy"),
                        finite(op, "rx"),
                        finite(op, "ry"),
                    ) {
                        let rect = Rect {
                            x: cx - rx,
                            y: cy - ry,
                            w: rx * 2.0,
                            h: ry * 2.0,
                        };
                        if !matches_chart(rect, rendered) {
                            shapes.push(rect);
                        }
                    }
                }
                _ => {}
            }
        }
    }
    (images, shapes)
}

#[derive(Debug, Clone)]
struct Instance {
    kind: &'static str,
    object_kind: &'static str,
    expected: Rect,
    root_para: usize,
    control_idx: usize,
    cell_path: Vec<HwpCellPathStep>,
    header_footer: Option<HwpHeaderFooterRef>,
    wrap: Option<&'static str>,
    plane: i32,
    missing: bool,
    stable_index: Vec<usize>,
    use_shape_hit: bool,
    use_image_hit: bool,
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

fn has_bin_item(doc: &Document, bin_item_id: u16) -> bool {
    doc.doc_info
        .bin_data
        .iter()
        .any(|item| item.id == bin_item_id)
}

#[allow(
    clippy::too_many_arguments,
    reason = "instance construction threads address and layout fields"
)]
fn picture_instance(
    doc: &Document,
    pic: &crate::hwp_engine::rhwp_compat::model::PictureObject,
    base_w: f64,
    root_para: usize,
    control_idx: usize,
    cell_path: Vec<HwpCellPathStep>,
    header_footer: Option<HwpHeaderFooterRef>,
    stable_index: Vec<usize>,
) -> Instance {
    let raw_w = pic.width.to_px().max(24.0);
    let raw_h = pic.height.to_px().max(24.0);
    let (w, h) = if raw_w > base_w {
        let scale = base_w / raw_w;
        (base_w, (raw_h * scale).max(16.0))
    } else {
        (raw_w, raw_h)
    };
    Instance {
        kind: "image",
        object_kind: "picture",
        expected: Rect {
            x: 0.0,
            y: 0.0,
            w,
            h,
        },
        root_para,
        control_idx,
        cell_path,
        header_footer,
        wrap: Some(wrap_name(pic.wrap_mode)),
        plane: plane_for_wrap(pic.wrap_mode),
        missing: !has_bin_item(doc, pic.bin_item_id),
        stable_index,
        use_shape_hit: false,
        use_image_hit: true,
    }
}

fn shape_instance(
    shape: &crate::hwp_engine::rhwp_compat::model::ShapeObject,
    base_w: f64,
    root_para: usize,
    control_idx: usize,
    cell_path: Vec<HwpCellPathStep>,
    header_footer: Option<HwpHeaderFooterRef>,
    stable_index: Vec<usize>,
) -> Instance {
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
        (raw_w.max(20.0).min(base_w), raw_h.max(16.0))
    };
    let is_line = matches!(shape.kind, ShapeKind::Line);
    Instance {
        kind: if is_line { "line" } else { "shape" },
        object_kind: if is_line { "line" } else { "shape" },
        expected: Rect {
            x: 0.0,
            y: 0.0,
            w,
            h,
        },
        root_para,
        control_idx,
        cell_path,
        header_footer,
        wrap: Some(wrap_name(shape.wrap_mode)),
        plane: plane_for_wrap(shape.wrap_mode),
        missing: false,
        stable_index,
        use_shape_hit: !is_line,
        use_image_hit: false,
    }
}

fn textbox_instance(
    text_box: &crate::hwp_engine::rhwp_compat::model::TextBoxObject,
    base_w: f64,
    root_para: usize,
    control_idx: usize,
    cell_path: Vec<HwpCellPathStep>,
    stable_index: Vec<usize>,
) -> Instance {
    let raw_w = text_box.width.to_px().max(40.0);
    let w = raw_w.min(base_w);
    let explicit_h = text_box.height.to_px();
    let h = if explicit_h >= 20.0 {
        explicit_h
    } else {
        explicit_h.max(28.0)
    };
    Instance {
        kind: "shape",
        object_kind: "textbox",
        expected: Rect {
            x: 0.0,
            y: 0.0,
            w,
            h,
        },
        root_para,
        control_idx,
        cell_path,
        header_footer: None,
        wrap: Some(wrap_name(text_box.wrap_mode)),
        plane: plane_for_wrap(text_box.wrap_mode),
        missing: false,
        stable_index,
        use_shape_hit: true,
        use_image_hit: false,
    }
}

#[allow(
    clippy::too_many_arguments,
    reason = "cell instance collection threads the address path"
)]
fn collect_paragraph_instances(
    doc: &Document,
    paragraph: &Paragraph,
    base_w: f64,
    root_para: usize,
    cell_para: usize,
    table_index: usize,
    cell_index: usize,
    section: usize,
) -> Vec<Instance> {
    let mut out = Vec::new();
    let mut picture_ord = 0usize;
    let mut shape_ord = 0usize;
    let mut textbox_ord = 0usize;
    let shape_count = paragraph
        .runs
        .iter()
        .filter(|run| matches!(run.control, Some(InlineControl::Shape(_))))
        .count();
    let path = vec![HwpCellPathStep {
        control_index: table_index,
        cell_index,
        para_index: cell_para,
    }];
    let stable_base = |control_idx: usize| {
        vec![
            section,
            root_para,
            table_index,
            cell_index,
            cell_para,
            control_idx,
        ]
    };
    for run in &paragraph.runs {
        let Some(control) = run.control.as_ref() else {
            continue;
        };
        match control {
            InlineControl::Picture(pic) => {
                let control_idx = picture_ord;
                picture_ord += 1;
                out.push(picture_instance(
                    doc,
                    pic,
                    base_w,
                    root_para,
                    control_idx,
                    path.clone(),
                    None,
                    stable_base(control_idx),
                ));
            }
            InlineControl::Shape(shape) => {
                let control_idx = shape_ord;
                shape_ord += 1;
                out.push(shape_instance(
                    shape,
                    base_w,
                    root_para,
                    control_idx,
                    path.clone(),
                    None,
                    stable_base(control_idx),
                ));
            }
            InlineControl::TextBox(text_box) => {
                let control_idx = shape_count + textbox_ord;
                textbox_ord += 1;
                out.push(textbox_instance(
                    text_box,
                    base_w,
                    root_para,
                    control_idx,
                    path.clone(),
                    stable_base(control_idx),
                ));
            }
            _ => {}
        }
    }
    out
}

fn bbox_anchor(value: &Value) -> Option<(usize, usize, usize, Rect)> {
    let row = value.get("row")?.as_u64()? as usize;
    let col = value.get("col")?.as_u64()? as usize;
    let page = value.get("page_index")?.as_u64()? as usize;
    let x = value.get("x_mm")?.as_f64()? * PX_PER_MM;
    let y = value.get("y_mm")?.as_f64()? * PX_PER_MM;
    let w = value.get("width_mm")?.as_f64()? * PX_PER_MM;
    let h = value.get("height_mm")?.as_f64()? * PX_PER_MM;
    Some((page, row, col, Rect { x, y, w, h }))
}

#[allow(
    clippy::too_many_arguments,
    reason = "nested layout threads page evidence and output"
)]
fn emit_cell_instances(
    session: &EditorSession,
    doc: &Document,
    section: usize,
    para: usize,
    table_index: usize,
    table: &Table,
    page_index: usize,
    images: &mut [Rect],
    image_used: &mut [bool],
    shapes: &mut [Rect],
    shape_used: &mut [bool],
    out: &mut Vec<HwpControlLayoutItem>,
) {
    let Ok(raw) = session.get_table_cell_bboxes_json(section, para, table_index) else {
        return;
    };
    let Ok(bbox_value) = serde_json::from_str::<Value>(&raw) else {
        return;
    };
    let mut cell_boxes: HashMap<(usize, usize), Rect> = HashMap::new();
    for entry in bbox_value.as_array().into_iter().flatten() {
        if let Some((page, row, col, rect)) = bbox_anchor(entry) {
            if page == page_index {
                cell_boxes.insert((row, col), rect);
            }
        }
    }
    if cell_boxes.is_empty() {
        return;
    }
    let cols = usize::from(table.col_count.max(1));
    for row in &table.rows {
        for cell in &row.cells {
            let Some(container) = cell_boxes.get(&(usize::from(cell.row), usize::from(cell.col)))
            else {
                continue;
            };
            let cell_index = usize::from(cell.row) * cols + usize::from(cell.col);
            let margins = cell.margin.left.to_px() + cell.margin.right.to_px();
            let base_w = (container.w - margins).max(20.0);
            let mut instances = Vec::new();
            for (cell_para, paragraph) in cell.paragraphs.iter().enumerate() {
                instances.extend(collect_paragraph_instances(
                    doc,
                    paragraph,
                    base_w,
                    para,
                    cell_para,
                    table_index,
                    cell_index,
                    section,
                ));
            }
            for instance in instances {
                let hit = if instance.use_image_hit {
                    images.iter().enumerate().position(|(idx, hit)| {
                        !image_used[idx]
                            && container.intersects(*hit)
                            && hit.size_matches(instance.expected)
                    })
                } else if instance.use_shape_hit {
                    shapes.iter().enumerate().position(|(idx, hit)| {
                        !shape_used[idx]
                            && container.intersects(*hit)
                            && hit.size_matches(instance.expected)
                    })
                } else {
                    None
                };
                let Some(hit_index) = hit else {
                    continue;
                };
                let rect = if instance.use_image_hit {
                    image_used[hit_index] = true;
                    images[hit_index]
                } else {
                    shape_used[hit_index] = true;
                    shapes[hit_index]
                };
                let first = instance
                    .cell_path
                    .first()
                    .copied()
                    .unwrap_or(HwpCellPathStep {
                        control_index: table_index,
                        cell_index,
                        para_index: 0,
                    });
                out.push(HwpControlLayoutItem {
                    kind: instance.kind,
                    object_kind: Some(instance.object_kind),
                    x: rect.x,
                    y: rect.y,
                    w: rect.w,
                    h: rect.h,
                    sec_idx: Some(section),
                    para_idx: Some(instance.root_para),
                    control_idx: Some(instance.control_idx),
                    x1: None,
                    y1: None,
                    x2: None,
                    y2: None,
                    plane: instance.plane,
                    z_order: 0,
                    stable_index: instance.stable_index,
                    wrap: instance.wrap,
                    missing: instance.missing.then_some(true),
                    cell_idx: Some(first.cell_index),
                    cell_para_idx: Some(first.para_index),
                    outer_table_control_idx: Some(first.control_index),
                    cell_path: Some(
                        instance
                            .cell_path
                            .iter()
                            .map(|step| HwpCellPathEntry {
                                control_idx: step.control_index,
                                cell_idx: step.cell_index,
                                cell_para_idx: step.para_index,
                            })
                            .collect(),
                    ),
                    note_ref: None,
                    header_footer: None,
                    chart_container: None,
                });
            }
        }
    }
}

fn header_footer_band(doc: &Document, section: usize, is_footer: bool) -> Option<Rect> {
    let sec = doc.sections.get(section)?;
    let page = &sec.page_def;
    let width = page.effective_width().to_px();
    let height = page.effective_height().to_px();
    if is_footer {
        let top = page.content_bottom().to_px().min(height).max(0.0);
        Some(Rect {
            x: 0.0,
            y: top,
            w: width,
            h: (height - top).max(0.0),
        })
    } else {
        let bottom = page.content_top().to_px().min(height).max(0.0);
        Some(Rect {
            x: 0.0,
            y: 0.0,
            w: width,
            h: bottom,
        })
    }
}

#[allow(
    clippy::too_many_arguments,
    reason = "header/footer layout threads page evidence and output"
)]
fn emit_header_footer_instances(
    doc: &Document,
    section: usize,
    kind: HeaderFooterKind,
    definition_index: usize,
    header_footer: &HeaderFooter,
    page_index: usize,
    images: &[Rect],
    image_used: &mut [bool],
    out: &mut Vec<HwpControlLayoutItem>,
) {
    if !header_footer.target.matches_page(page_index) {
        return;
    }
    let is_footer = kind == HeaderFooterKind::Footer;
    let Some(band) = header_footer_band(doc, section, is_footer) else {
        return;
    };
    let mut picture_ord = 0usize;
    let mut instances = Vec::new();
    for (para_index, paragraph) in header_footer.paragraphs.iter().enumerate() {
        for run in &paragraph.runs {
            let Some(control) = run.control.as_ref() else {
                continue;
            };
            if let InlineControl::Picture(pic) = control {
                let control_idx = picture_ord;
                picture_ord += 1;
                let raw_w = pic.width.to_px().max(24.0);
                let raw_h = pic.height.to_px().max(24.0);
                let mut inst = picture_instance(
                    doc,
                    pic,
                    band.w.max(24.0),
                    para_index,
                    control_idx,
                    Vec::new(),
                    Some(HwpHeaderFooterRef {
                        kind: if is_footer { "footer" } else { "header" },
                        outer_para_idx: u32::MAX as usize,
                        outer_control_idx: definition_index,
                    }),
                    vec![
                        section,
                        u32::MAX as usize,
                        definition_index,
                        0,
                        para_index,
                        control_idx,
                    ],
                );
                inst.expected.w = raw_w;
                inst.expected.h = raw_h;
                inst.root_para = para_index;
                instances.push(inst);
            }
        }
    }
    for instance in instances {
        let hit = images.iter().enumerate().position(|(idx, hit)| {
            !image_used[idx] && band.intersects(*hit) && hit.size_matches(instance.expected)
        });
        let Some(hit_index) = hit else {
            continue;
        };
        image_used[hit_index] = true;
        let rect = images[hit_index];
        out.push(HwpControlLayoutItem {
            kind: instance.kind,
            object_kind: Some(instance.object_kind),
            x: rect.x,
            y: rect.y,
            w: rect.w,
            h: rect.h,
            sec_idx: Some(section),
            para_idx: Some(instance.root_para),
            control_idx: Some(instance.control_idx),
            x1: None,
            y1: None,
            x2: None,
            y2: None,
            plane: instance.plane,
            z_order: 0,
            stable_index: instance.stable_index,
            wrap: instance.wrap,
            missing: instance.missing.then_some(true),
            cell_idx: None,
            cell_para_idx: None,
            outer_table_control_idx: None,
            cell_path: None,
            note_ref: None,
            header_footer: instance.header_footer,
            chart_container: None,
        });
    }
}

/// Appends nested cell and header/footer picture/shape selection items for one page.
pub(crate) fn emit_nested_control_items(
    session: &EditorSession,
    doc: &Document,
    page_index: usize,
    tree: &Value,
    rendered: &RenderedPage,
    out: &mut Vec<HwpControlLayoutItem>,
) {
    let (mut images, mut shapes) = collect_hits(tree, rendered);
    if images.is_empty() && shapes.is_empty() {
        return;
    }
    let mut image_used = vec![false; images.len()];
    let mut shape_used = vec![false; shapes.len()];
    // Controls already emitted for the body own their rendered rectangle.
    for item in out.iter() {
        if item.cell_path.is_some() || item.header_footer.is_some() {
            continue;
        }
        let rect = Rect {
            x: item.x,
            y: item.y,
            w: item.w,
            h: item.h,
        };
        for (index, hit) in images.iter().enumerate() {
            if !image_used[index] && hit.size_matches(rect) {
                image_used[index] = true;
            }
        }
    }

    for (section, sec) in doc.sections.iter().enumerate() {
        for (para_index, paragraph) in sec.paragraphs.iter().enumerate() {
            for (table_index, table) in paragraph.tables().enumerate() {
                emit_cell_instances(
                    session,
                    doc,
                    section,
                    para_index,
                    table_index,
                    table,
                    page_index,
                    &mut images,
                    &mut image_used,
                    &mut shapes,
                    &mut shape_used,
                    out,
                );
            }
        }
        for (definition_index, header) in sec.headers.iter().enumerate() {
            emit_header_footer_instances(
                doc,
                section,
                HeaderFooterKind::Header,
                definition_index,
                header,
                page_index,
                &images,
                &mut image_used,
                out,
            );
        }
        for (definition_index, footer) in sec.footers.iter().enumerate() {
            emit_header_footer_instances(
                doc,
                section,
                HeaderFooterKind::Footer,
                definition_index,
                footer,
                page_index,
                &images,
                &mut image_used,
                out,
            );
        }
    }
}
