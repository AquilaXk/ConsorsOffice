//! PD-1197: footnote/endnote paragraph typesetting and rendering for the native HWP page
//! layer tree.
//!
//! Boundaries confirmed against `hwp2x` 0.5.8 sources:
//! - `renderer/pagination/mod.rs::flush_footnotes` draws only a `N) plain text` label per
//!   footnote (`fn_h = n * 18 + 10`, separator 5px above the first label, 16px per label) and the
//!   dedicated endnote page loop draws `N) plain text` labels 16px apart from `content_y0 + 6`.
//!   Note body paragraphs (and any charts, tables, pictures, equations or shapes inside them)
//!   are never laid out, so they have no rendered frames to select.
//! - The v1 paragraph layout (`renderer/layout.rs::layout_paragraph_for_profile`) is private to
//!   the crate, but `EditorSession::from_document` is public and runs the same v1 layout. This
//!   module lays each object-bearing note's paragraphs out in a private single-section session
//!   (full content width, no columns, headers, footers or master pages) and translates the
//!   rendered ops into the reserved note slot. Empty charts are replaced with a private marker
//!   title during that private layout so the outer frame position is known, then the marker
//!   drawing is dropped leaving only the empty frame.
//! - Plain single-paragraph text notes keep the original v1 label ops untouched
//!   (compatibility). When a page carries a typeset note, the note area grows upward from
//!   `content_y1` using `area = 5 + Σ max(16, height_i) + 2*n + 5`, which is exactly
//!   `18 * n + 10` for legacy 16px labels, and legacy labels are repositioned on that page.

use std::collections::HashMap;

use hwp2x::model::{ColumnDef, Document, InlineControl, Paragraph, Run, Section, VerticalTextMode};
use hwp2x::EditorSession;
use serde_json::{json, Value};

use super::chart::{
    chart_by_ref, chart_by_ref_mut, collect_chart_refs, HwpChartContainerRef, HwpChartRef,
};
use super::chart_layout::{is_empty_chart, CHART_MARKER_PREFIX};
use super::control_layout::{
    compute_page_control_layout, detect_chart_rect, emit_chart_item_for_ref,
    page_section_from_tree, parse_rendered_page, Anchor, ChartRect, HwpControlLayoutItem,
    HwpNoteControlRef,
};
use super::render::host_hwp_font_env;

/// v1 label text run: 10px Noto Serif KR, rgb(51, 65, 85), baseline `slot_top + 10`.
const NOTE_LABEL_FONT_PX: f64 = 10.0;
const NOTE_LABEL_FONT_FAMILY_TOKEN: &str = "Noto Serif KR";
const NOTE_LABEL_COLOR: (u8, u8, u8) = (51, 65, 85);
const NOTE_SLOT_MIN: f64 = 16.0;
const NOTE_SLOT_STEP: f64 = 16.0;
const NOTE_TOP_PAD: f64 = 5.0;
const NOTE_BOTTOM_PAD: f64 = 5.0;
const NOTE_SLOT_RESERVE: f64 = 2.0;
const ENDNOTE_TOP_PAD: f64 = 6.0;
const NOTE_LABEL_BASELINE: f64 = 10.0;

/// Footnote area height for the notes assigned to one page. With all-legacy 16px slots this is
/// exactly the v1 `n * 18 + 10` formula.
pub(crate) fn footnote_area_height(slot_heights: &[f64]) -> f64 {
    NOTE_TOP_PAD
        + slot_heights
            .iter()
            .map(|h| h.max(NOTE_SLOT_MIN))
            .sum::<f64>()
        + NOTE_SLOT_RESERVE * slot_heights.len() as f64
        + NOTE_BOTTOM_PAD
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum NoteKind {
    Footnote,
    Endnote,
}

impl NoteKind {
    fn as_str(self) -> &'static str {
        match self {
            NoteKind::Footnote => "footnote",
            NoteKind::Endnote => "endnote",
        }
    }
}

/// One note control anchored in a body/table/textbox/furniture paragraph in document order.
#[derive(Debug, Clone)]
struct NoteInstance {
    kind: NoteKind,
    section: usize,
    root_paragraph: usize,
    anchor_path: Vec<HwpChartContainerRef>,
    /// Ordinal among all note controls in the anchor paragraph (chart enumeration contract).
    note_ordinal: usize,
    number: u16,
    label: String,
    paragraphs: Vec<Paragraph>,
}

/// Fast fingerprint of every note's address and paragraph content for cache validation.
pub(crate) fn note_signature(doc: &Document) -> u64 {
    fn mix(hash: &mut u64, value: u64) {
        *hash ^= value
            .wrapping_add(0x9e37_79b9_7f4a_7c15)
            .wrapping_add(*hash << 6)
            .wrapping_add(*hash >> 2);
    }
    let mut hash = 0u64;
    for note in enumerate_notes(doc) {
        mix(&mut hash, note.kind as u64);
        mix(&mut hash, note.section as u64);
        mix(&mut hash, note.root_paragraph as u64);
        mix(&mut hash, note.note_ordinal as u64);
        mix(&mut hash, note.paragraphs.len() as u64);
        for byte in note.label.as_bytes() {
            mix(&mut hash, u64::from(*byte));
        }
        for paragraph in &note.paragraphs {
            for run in &paragraph.runs {
                mix(&mut hash, u64::from(run.control.is_some()));
                for byte in run.text.as_bytes() {
                    mix(&mut hash, u64::from(*byte));
                }
            }
        }
    }
    hash
}

fn note_label(number: u16, paragraphs: &[Paragraph]) -> String {
    let text = paragraphs
        .iter()
        .map(Paragraph::plain_text)
        .collect::<Vec<_>>()
        .join(" ");
    format!("{number}) {text}")
}

fn note_needs_typesetting(note: &NoteInstance) -> bool {
    if note.paragraphs.len() != 1 {
        return true;
    }
    match note.paragraphs.first() {
        Some(paragraph) => paragraph
            .runs
            .iter()
            .any(|run| run.control.is_some() || run.text.contains('\n')),
        None => false,
    }
}

fn enumerate_notes(doc: &Document) -> Vec<NoteInstance> {
    fn walk(
        paragraph: &Paragraph,
        section: usize,
        root_paragraph: usize,
        containers: &[HwpChartContainerRef],
        out: &mut Vec<NoteInstance>,
    ) {
        let mut table_ord = 0usize;
        let mut textbox_ord = 0usize;
        let mut note_ord = 0usize;
        for run in &paragraph.runs {
            let Some(control) = &run.control else {
                continue;
            };
            match control {
                InlineControl::Footnote(note) => {
                    let ord = note_ord;
                    note_ord += 1;
                    let kind = if note.is_endnote {
                        NoteKind::Endnote
                    } else {
                        NoteKind::Footnote
                    };
                    out.push(NoteInstance {
                        kind,
                        section,
                        root_paragraph,
                        anchor_path: containers.to_vec(),
                        note_ordinal: ord,
                        number: note.number,
                        label: note_label(note.number, &note.paragraphs),
                        paragraphs: note.paragraphs.clone(),
                    });
                    for (sub_para, para) in note.paragraphs.iter().enumerate() {
                        let mut path = containers.to_vec();
                        path.push(HwpChartContainerRef {
                            kind: kind.as_str(),
                            control: ord,
                            paragraph: sub_para,
                            cell: None,
                        });
                        walk(para, section, root_paragraph, &path, out);
                    }
                }
                InlineControl::Table(table) => {
                    let ord = table_ord;
                    table_ord += 1;
                    let cols = usize::from(table.col_count.max(1));
                    for row in &table.rows {
                        for cell in &row.cells {
                            let cell_index = usize::from(cell.row) * cols + usize::from(cell.col);
                            for (cell_para, para) in cell.paragraphs.iter().enumerate() {
                                let mut path = containers.to_vec();
                                path.push(HwpChartContainerRef {
                                    kind: "tableCell",
                                    control: ord,
                                    paragraph: cell_para,
                                    cell: Some(cell_index),
                                });
                                walk(para, section, root_paragraph, &path, out);
                            }
                        }
                    }
                }
                InlineControl::TextBox(text_box) => {
                    let ord = textbox_ord;
                    textbox_ord += 1;
                    for (sub_para, para) in text_box.paragraphs.iter().enumerate() {
                        let mut path = containers.to_vec();
                        path.push(HwpChartContainerRef {
                            kind: "textbox",
                            control: ord,
                            paragraph: sub_para,
                            cell: None,
                        });
                        walk(para, section, root_paragraph, &path, out);
                    }
                }
                InlineControl::Shape(shape) => {
                    let ord = textbox_ord;
                    textbox_ord += 1;
                    for (sub_para, para) in shape.paragraphs.iter().enumerate() {
                        let mut path = containers.to_vec();
                        path.push(HwpChartContainerRef {
                            kind: "textbox",
                            control: ord,
                            paragraph: sub_para,
                            cell: None,
                        });
                        walk(para, section, root_paragraph, &path, out);
                    }
                }
                _ => {}
            }
        }
    }

    const HEADER_FOOTER_ROOT: usize = u32::MAX as usize;
    let mut out = Vec::new();
    for (section_idx, section) in doc.sections.iter().enumerate() {
        for (hf_idx, header) in section.headers.iter().enumerate() {
            for (para_idx, para) in header.paragraphs.iter().enumerate() {
                let path = [HwpChartContainerRef {
                    kind: "header",
                    control: hf_idx,
                    paragraph: para_idx,
                    cell: None,
                }];
                walk(para, section_idx, HEADER_FOOTER_ROOT, &path, &mut out);
            }
        }
        for (hf_idx, footer) in section.footers.iter().enumerate() {
            for (para_idx, para) in footer.paragraphs.iter().enumerate() {
                let path = [HwpChartContainerRef {
                    kind: "footer",
                    control: hf_idx,
                    paragraph: para_idx,
                    cell: None,
                }];
                walk(para, section_idx, HEADER_FOOTER_ROOT, &path, &mut out);
            }
        }
        for (para_idx, para) in section.paragraphs.iter().enumerate() {
            walk(para, section_idx, para_idx, &[], &mut out);
        }
    }
    out
}

#[derive(Debug, Clone)]
struct NoteBlock {
    /// Block height in page pixels from `origin_y`.
    height: f64,
    origin_y: f64,
    /// Rendered ops by layer (`behindText` | `body` | `inFrontOfText`) in temp page coordinates.
    ops: Vec<(String, Value)>,
    /// Temp control-layout items addressing the note paragraphs (`s0:pi=k`).
    items: Vec<HwpControlLayoutItem>,
}

fn shift_op_y(op: &mut Value, dy: f64) {
    if dy == 0.0 {
        return;
    }
    let Some(obj) = op.as_object_mut() else {
        return;
    };
    for key in ["y", "y1", "y2", "cy", "cy1", "cy2"] {
        if let Some(value) = obj.get_mut(key) {
            if let Some(number) = value.as_f64() {
                *value = json!(number + dy);
            }
        }
    }
    if let Some(cmds) = obj.get_mut("cmds").and_then(Value::as_array_mut) {
        for cmd in cmds {
            if let Some(cmd_obj) = cmd.as_object_mut() {
                for key in ["y", "cy", "cy1", "cy2"] {
                    if let Some(value) = cmd_obj.get_mut(key) {
                        if let Some(number) = value.as_f64() {
                            *value = json!(number + dy);
                        }
                    }
                }
            }
        }
    }
}

fn op_inside_rect(op: &Value, rect: &Anchor) -> bool {
    let kind = op.get("op").and_then(Value::as_str).unwrap_or("");
    let number = |key: &str| op.get(key).and_then(Value::as_f64);
    let in_x = |x: f64| x >= rect.x - 4.0 && x <= rect.x + rect.w + 4.0;
    let in_y = |y: f64| y >= rect.y - 4.0 && y <= rect.y + rect.h + 8.0;
    match kind {
        "textRun" | "rotatedTextRun" => {
            let (Some(x), Some(y)) = (number("x"), number("y")) else {
                return false;
            };
            in_x(x) && in_y(y)
        }
        "strokeLine" => {
            let [Some(x1), Some(y1), Some(x2), Some(y2)] =
                [number("x1"), number("y1"), number("x2"), number("y2")]
            else {
                return false;
            };
            in_x(x1) && in_x(x2) && in_y(y1) && in_y(y2)
        }
        "fillRect" | "strokeRect" | "drawImage" | "clipRectPush" => {
            let (Some(x), Some(y)) = (number("x"), number("y")) else {
                return false;
            };
            let w = number("width").unwrap_or(0.0);
            let h = number("height").unwrap_or(0.0);
            in_x(x + w * 0.5) && in_y(y + h * 0.5)
        }
        "strokePath" | "fillPath" => {
            let Some(cmds) = op.get("cmds").and_then(Value::as_array) else {
                return false;
            };
            let (mut min_x, mut min_y) = (f64::INFINITY, f64::INFINITY);
            let (mut max_x, mut max_y) = (f64::NEG_INFINITY, f64::NEG_INFINITY);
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
                return false;
            }
            in_x((min_x + max_x) * 0.5) && in_y((min_y + max_y) * 0.5)
        }
        _ => false,
    }
}

fn same_rect(a: &ChartRect, rect: &Anchor) -> bool {
    (a.x - rect.x).abs() <= 0.01
        && (a.y - rect.y).abs() <= 0.01
        && (a.w - rect.w).abs() <= 0.01
        && (a.h - rect.h).abs() <= 0.01
}

fn layer_plane(plane: &Value) -> i32 {
    match plane.as_str() {
        Some("behindText") => 1,
        Some("inFrontOfText") => 3,
        _ => 2,
    }
}

/// Drops marker chart drawing inside every marker rect, keeping its white fill + gray stroke
/// outer frame pair.
fn strip_marker_chart_content(tree: &mut Value, marker_rects: &[Anchor]) -> Option<()> {
    let layers = tree.get_mut("layers").and_then(Value::as_array_mut)?;
    for layer in layers {
        let plane = layer_plane(&layer["plane"]);
        let ops = layer.get_mut("ops").and_then(Value::as_array_mut)?;
        let mut retained = Vec::with_capacity(ops.len());
        let mut index = 0usize;
        while index < ops.len() {
            let is_marker_frame = index + 1 < ops.len()
                && detect_chart_rect(&ops[index], &ops[index + 1], plane, index)
                    .is_some_and(|rect| marker_rects.iter().any(|marker| same_rect(&rect, marker)));
            if is_marker_frame {
                retained.push(ops[index].clone());
                retained.push(ops[index + 1].clone());
                index += 2;
                continue;
            }
            if !marker_rects
                .iter()
                .any(|marker| op_inside_rect(&ops[index], marker))
            {
                retained.push(ops[index].clone());
            }
            index += 1;
        }
        *ops = retained;
    }
    Some(())
}

/// Lays out one note's paragraphs in a private single-section v1 session.
fn layout_note_block(doc: &Document, section: &Section, note: &NoteInstance) -> Option<NoteBlock> {
    if note.paragraphs.is_empty() {
        return None;
    }
    let mut paragraphs = note.paragraphs.clone();
    let prefix = format!("{}) ", note.number);
    let char_shape_id = paragraphs
        .first()
        .and_then(|para| para.runs.first())
        .map(|run| run.char_shape_id)
        .unwrap_or(0);
    if let Some(first) = paragraphs.first_mut() {
        first.runs.insert(0, Run::text(char_shape_id, prefix));
    }

    let mut temp_section = section.clone();
    temp_section.paragraphs = paragraphs;
    temp_section.headers.clear();
    temp_section.footers.clear();
    temp_section.master_pages.clear();
    temp_section.vertical_mode = VerticalTextMode::Horizontal;
    temp_section.column_def = ColumnDef {
        count: 1,
        gap: hwp2x::HwpUnit::from_mm(0.0),
        same_width: true,
        separator_line: false,
    };
    let mut temp_doc = Document {
        format: doc.format,
        version: doc.version,
        summary: doc.summary.clone(),
        doc_info: doc.doc_info.clone(),
        sections: vec![temp_section],
        unsupported_elements: Vec::new(),
    };

    // Empty charts render no ops, so give them a marker title to learn their outer frame.
    let refs = collect_chart_refs(&temp_doc);
    let mut marker_indices: Vec<usize> = Vec::new();
    for reference in &refs {
        let is_empty = chart_by_ref(&temp_doc, reference).is_some_and(is_empty_chart);
        if !is_empty {
            continue;
        }
        marker_indices.push(reference.index);
        if let Some(chart) = chart_by_ref_mut(&mut temp_doc, reference) {
            chart.title = format!("{CHART_MARKER_PREFIX}{}", reference.index);
        }
    }

    let session = EditorSession::from_document(temp_doc, "", false, host_hwp_font_env());
    if session.page_count() != 1 {
        return None;
    }
    let raw = session.get_page_layer_tree_json(0).ok()?;
    let mut tree: Value = serde_json::from_str(&raw).ok()?;

    if !marker_indices.is_empty() {
        let rendered = parse_rendered_page(&tree);
        let mut marker_rects = Vec::with_capacity(marker_indices.len());
        for index in &marker_indices {
            let marker = format!("{CHART_MARKER_PREFIX}{index}");
            let text = rendered.texts.iter().find(|text| text.text == marker)?;
            let rect = rendered
                .charts
                .iter()
                .find(|rect| text.order >= rect.order && text.order < rect.end_order)?;
            marker_rects.push(Anchor {
                x: rect.x,
                y: rect.y,
                w: rect.w,
                h: rect.h,
            });
        }
        strip_marker_chart_content(&mut tree, &marker_rects)?;
    }

    // Block vertical extent from the temp page's debug boxes (paragraphs and tables).
    let mut min_y = f64::INFINITY;
    let mut max_y = f64::NEG_INFINITY;
    if let Some(debug_ops) = tree.get("debugOps").and_then(Value::as_array) {
        for op in debug_ops {
            let (Some(y), Some(h)) = (
                op.get("y").and_then(Value::as_f64),
                op.get("height").and_then(Value::as_f64),
            ) else {
                continue;
            };
            min_y = min_y.min(y);
            max_y = max_y.max(y + h);
        }
    }
    if !min_y.is_finite() || max_y <= min_y {
        return None;
    }
    let origin_y = min_y;
    let height = (max_y - origin_y).max(NOTE_SLOT_MIN);

    let mut rendered_ops: Vec<(String, Value)> = Vec::new();
    if let Some(layers) = tree.get("layers").and_then(Value::as_array) {
        for layer in layers {
            let Some(plane) = layer.get("plane").and_then(Value::as_str) else {
                continue;
            };
            if plane == "background" {
                continue;
            }
            let Some(ops) = layer.get("ops").and_then(Value::as_array) else {
                continue;
            };
            for op in ops {
                rendered_ops.push((plane.to_string(), op.clone()));
            }
        }
    }

    let items = compute_page_control_layout(&session, 0, &tree).ok()?;
    Some(NoteBlock {
        height,
        origin_y,
        ops: rendered_ops,
        items,
    })
}

/// Translates a note block's control items to real page coordinates and note addresses.
fn translate_note_items(
    doc: &Document,
    charts: &[HwpChartRef],
    note: &NoteInstance,
    block: &NoteBlock,
    slot_top: f64,
    out: &mut Vec<HwpControlLayoutItem>,
    chart_rects: &mut Vec<Anchor>,
) {
    let dy = slot_top - block.origin_y;
    for item in &block.items {
        if item.kind == "ole" {
            let temp_container = item.chart_container.clone().unwrap_or_default();
            let temp_para = item.para_idx.unwrap_or(0);
            let temp_control = item.control_idx.unwrap_or(0);
            let mut container = note.anchor_path.clone();
            container.push(HwpChartContainerRef {
                kind: note.kind.as_str(),
                control: note.note_ordinal,
                paragraph: temp_para,
                cell: None,
            });
            container.extend(temp_container);
            let Some(reference) = charts.iter().find(|reference| {
                reference.section == note.section
                    && reference.paragraph == note.root_paragraph
                    && reference.control == temp_control
                    && reference.container == container
            }) else {
                continue;
            };
            let rect = ChartRect {
                x: item.x,
                y: item.y + dy,
                w: item.w,
                h: item.h,
                plane: item.plane,
                order: 0,
                end_order: 0,
            };
            if emit_chart_item_for_ref(doc, reference, rect, out) {
                chart_rects.push(Anchor {
                    x: rect.x,
                    y: rect.y,
                    w: rect.w,
                    h: rect.h,
                });
            }
            continue;
        }
        let mut real = item.clone();
        real.y = item.y + dy;
        if real.plane == 1 {
            // Studio treats plane 1 without a header/footer marker as a master-page decoration.
            real.plane = 2;
        }
        real.sec_idx = Some(note.section);
        real.para_idx = Some(note.root_paragraph);
        real.note_ref = Some(HwpNoteControlRef {
            kind: note.kind.as_str(),
            section_idx: note.section,
            para_idx: note.root_paragraph,
            control_idx: note.note_ordinal,
            note_para_idx: item.para_idx.unwrap_or(0),
            inner_control_idx: item.control_idx.unwrap_or(0),
        });
        real.header_footer = None;
        real.chart_container = None;
        real.stable_index = vec![
            note.section,
            note.root_paragraph,
            note.note_ordinal,
            item.para_idx.unwrap_or(0),
            item.control_idx.unwrap_or(0),
        ];
        out.push(real);
    }
}

#[derive(Debug, Clone)]
struct NoteOpEdit {
    op_index: usize,
    /// `Some(y)` moves the existing op baseline; `None` replaces/removes it with `ops`.
    set_y: Option<f64>,
    ops: Vec<Value>,
}

/// Page-level note typesetting plan produced for the current document revision.
#[derive(Debug, Clone, Default)]
pub(crate) struct NotePagePlan {
    body_edits: Vec<NoteOpEdit>,
    append_ops: Vec<(String, Vec<Value>)>,
    pub(crate) controls: Vec<HwpControlLayoutItem>,
    pub(crate) chart_rects: Vec<Anchor>,
    pub(crate) area_height: Option<f64>,
    pub(crate) area_top: Option<f64>,
}

impl NotePagePlan {
    fn is_empty(&self) -> bool {
        self.body_edits.is_empty() && self.append_ops.is_empty() && self.controls.is_empty()
    }
}

#[derive(Debug, Clone)]
struct LabelCandidate {
    op_index: usize,
    y: f64,
    text: String,
    raw: Value,
}

fn body_layer_ops(tree: &Value) -> Option<&Vec<Value>> {
    tree.get("layers")?
        .as_array()?
        .iter()
        .find(|layer| layer.get("plane").and_then(Value::as_str) == Some("body"))?
        .get("ops")?
        .as_array()
}

fn label_candidates(
    tree: &Value,
    content_x0: f64,
    known_labels: &HashMap<String, usize>,
) -> Vec<LabelCandidate> {
    let Some(ops) = body_layer_ops(tree) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for (index, op) in ops.iter().enumerate() {
        if op.get("op").and_then(Value::as_str) != Some("textRun") {
            continue;
        }
        let Some(text) = op.get("text").and_then(Value::as_str) else {
            continue;
        };
        if !known_labels.contains_key(text) {
            continue;
        }
        let (Some(x), Some(y)) = (
            op.get("x").and_then(Value::as_f64),
            op.get("y").and_then(Value::as_f64),
        ) else {
            continue;
        };
        if (x - content_x0).abs() > 0.75 {
            continue;
        }
        let font_size = op
            .get("font_size_px")
            .and_then(Value::as_f64)
            .unwrap_or(0.0);
        if (font_size - NOTE_LABEL_FONT_PX).abs() > 0.01 {
            continue;
        }
        let family = op.get("font_family").and_then(Value::as_str).unwrap_or("");
        if !family.contains(NOTE_LABEL_FONT_FAMILY_TOKEN) {
            continue;
        }
        let color = op.get("color");
        let color_ok = color
            .and_then(|c| {
                Some((
                    c.get("r")?.as_u64()? as u8,
                    c.get("g")?.as_u64()? as u8,
                    c.get("b")?.as_u64()? as u8,
                ))
            })
            .is_some_and(|rgb| rgb == NOTE_LABEL_COLOR);
        if !color_ok {
            continue;
        }
        out.push(LabelCandidate {
            op_index: index,
            y,
            text: text.to_string(),
            raw: op.clone(),
        });
    }
    out
}

struct SectionGeometry {
    content_x0: f64,
    content_w: f64,
    content_y0: f64,
    content_y1: f64,
}

fn section_geometry(doc: &Document, section_idx: usize) -> Option<SectionGeometry> {
    let section = doc.sections.get(section_idx)?;
    let pd = &section.page_def;
    Some(SectionGeometry {
        content_x0: pd.margins.left.to_px() + pd.gutter.to_px(),
        content_w: pd.content_width().to_px(),
        content_y0: pd.content_top().to_px(),
        content_y1: pd.content_bottom().to_px(),
    })
}

fn find_footnote_separator(tree: &Value, geom: &SectionGeometry) -> Option<usize> {
    let ops = body_layer_ops(tree)?;
    for (index, op) in ops.iter().enumerate() {
        if op.get("op").and_then(Value::as_str) != Some("strokeLine") {
            continue;
        }
        let width = op.get("width").and_then(Value::as_f64).unwrap_or(0.0);
        let (Some(x1), Some(y1), Some(x2), Some(y2)) = (
            op.get("x1").and_then(Value::as_f64),
            op.get("y1").and_then(Value::as_f64),
            op.get("x2").and_then(Value::as_f64),
            op.get("y2").and_then(Value::as_f64),
        ) else {
            continue;
        };
        if (width - 0.75).abs() > 0.01 || (y1 - y2).abs() > 0.01 {
            continue;
        }
        if (x1 - geom.content_x0).abs() <= 0.6
            && (x2 - (geom.content_x0 + geom.content_w * 0.35)).abs() <= 0.75
        {
            return Some(index);
        }
    }
    None
}

struct EndnotePage {
    page_index: usize,
    geom: SectionGeometry,
    assigned: Vec<(LabelCandidate, usize)>,
}

/// Builds note typesetting plans for every page of the session's current document.
pub(crate) fn build_note_plans(session: &EditorSession) -> Vec<Option<NotePagePlan>> {
    let doc = session.document();
    let page_count = session.page_count();
    let instances = enumerate_notes(doc);
    if instances.is_empty() || !instances.iter().any(note_needs_typesetting) {
        return vec![None; page_count];
    }
    let footnote_indices: Vec<usize> = instances
        .iter()
        .enumerate()
        .filter_map(|(index, note)| (note.kind == NoteKind::Footnote).then_some(index))
        .collect();
    let endnote_indices: Vec<usize> = instances
        .iter()
        .enumerate()
        .filter_map(|(index, note)| (note.kind == NoteKind::Endnote).then_some(index))
        .collect();
    let mut known_labels: HashMap<String, usize> = HashMap::new();
    for (index, note) in instances.iter().enumerate() {
        known_labels.entry(note.label.clone()).or_insert(index);
    }
    let charts = collect_chart_refs(doc);

    let mut plans: Vec<Option<NotePagePlan>> = vec![None; page_count];
    let mut footnote_cursor = 0usize;
    let mut endnote_cursor = 0usize;
    let mut endnote_pages: Vec<EndnotePage> = Vec::new();

    for (page_index, plan_slot) in plans.iter_mut().enumerate().take(page_count) {
        let Ok(raw) = session.get_page_layer_tree_json(page_index) else {
            continue;
        };
        let Ok(tree) = serde_json::from_str::<Value>(&raw) else {
            continue;
        };
        let section = page_section_from_tree(&tree, doc);
        let Some(section_ref) = doc.sections.get(section) else {
            continue;
        };
        let Some(geom) = section_geometry(doc, section) else {
            continue;
        };
        let candidates = label_candidates(&tree, geom.content_x0, &known_labels);
        if candidates.is_empty() {
            continue;
        }
        let count = candidates.len();
        let step_ok = candidates
            .windows(2)
            .all(|pair| ((pair[1].y - pair[0].y) - NOTE_SLOT_STEP).abs() <= 0.6);
        let first_y = candidates[0].y;
        let endnote_first = step_ok
            && (first_y - (geom.content_y0 + ENDNOTE_TOP_PAD + NOTE_LABEL_BASELINE)).abs() <= 0.6;
        let endnote_cont =
            step_ok && (first_y - (geom.content_y0 + NOTE_LABEL_BASELINE)).abs() <= 0.6;
        let footnote_pattern =
            step_ok && (first_y - (geom.content_y1 - 18.0 * count as f64 + 5.0)).abs() <= 0.6;
        let endnote_pattern = endnote_first || endnote_cont;
        let kind = if endnote_pattern && !footnote_pattern {
            NoteKind::Endnote
        } else if footnote_pattern && !endnote_pattern {
            NoteKind::Footnote
        } else if footnote_pattern && endnote_pattern {
            let separator = find_footnote_separator(&tree, &geom);
            let has_body = body_layer_ops(&tree).is_some_and(|ops| {
                ops.iter().enumerate().any(|(index, op)| {
                    if Some(index) == separator || candidates.iter().any(|c| c.op_index == index) {
                        return false;
                    }
                    op.get("op").and_then(Value::as_str) != Some("debugBox")
                })
            });
            if has_body {
                NoteKind::Footnote
            } else {
                NoteKind::Endnote
            }
        } else {
            continue;
        };

        let (list, cursor) = match kind {
            NoteKind::Footnote => (&footnote_indices, &mut footnote_cursor),
            NoteKind::Endnote => (&endnote_indices, &mut endnote_cursor),
        };
        let mut assigned = Vec::new();
        for candidate in candidates {
            if let Some(pos) =
                (*cursor..list.len()).find(|&pos| instances[list[pos]].label == candidate.text)
            {
                assigned.push((candidate, list[pos]));
                *cursor = pos + 1;
            }
        }
        if assigned.is_empty() {
            continue;
        }

        match kind {
            NoteKind::Footnote => {
                let needs = assigned
                    .iter()
                    .any(|(_, index)| note_needs_typesetting(&instances[*index]));
                if !needs {
                    continue;
                }
                let mut slots: Vec<(LabelCandidate, usize, Option<NoteBlock>)> = Vec::new();
                for (candidate, index) in assigned {
                    let note = &instances[index];
                    let block = note_needs_typesetting(note)
                        .then(|| layout_note_block(doc, section_ref, note))
                        .flatten();
                    slots.push((candidate, index, block));
                }
                if slots.iter().all(|(_, _, block)| block.is_none()) {
                    continue;
                }
                let heights: Vec<f64> = slots
                    .iter()
                    .map(|(_, _, block)| block.as_ref().map_or(NOTE_SLOT_MIN, |b| b.height))
                    .collect();
                let area_height = footnote_area_height(&heights);
                let area_top = geom.content_y1 - area_height;
                let Some(separator) = find_footnote_separator(&tree, &geom) else {
                    continue;
                };
                let mut plan = NotePagePlan {
                    area_height: Some(area_height),
                    area_top: Some(area_top),
                    ..NotePagePlan::default()
                };
                plan.body_edits.push(NoteOpEdit {
                    op_index: separator,
                    set_y: Some(area_top),
                    ops: Vec::new(),
                });
                let mut slot_top = area_top + NOTE_TOP_PAD;
                for (candidate, index, block) in slots {
                    let note = &instances[index];
                    let slot_h = block
                        .as_ref()
                        .map_or(NOTE_SLOT_MIN, |b| b.height)
                        .max(NOTE_SLOT_MIN);
                    if let Some(block) = block {
                        let dy = slot_top - block.origin_y;
                        let mut body_ops = Vec::new();
                        for (plane, mut op) in block.ops.clone() {
                            shift_op_y(&mut op, dy);
                            if plane == "body" {
                                body_ops.push(op);
                            } else {
                                plan.append_ops.push((plane, vec![op]));
                            }
                        }
                        plan.body_edits.push(NoteOpEdit {
                            op_index: candidate.op_index,
                            set_y: None,
                            ops: body_ops,
                        });
                        translate_note_items(
                            doc,
                            &charts,
                            note,
                            &block,
                            slot_top,
                            &mut plan.controls,
                            &mut plan.chart_rects,
                        );
                    } else {
                        plan.body_edits.push(NoteOpEdit {
                            op_index: candidate.op_index,
                            set_y: Some(slot_top + NOTE_LABEL_BASELINE),
                            ops: Vec::new(),
                        });
                    }
                    slot_top += slot_h;
                }
                if !plan.is_empty() {
                    *plan_slot = Some(plan);
                }
            }
            NoteKind::Endnote => {
                endnote_pages.push(EndnotePage {
                    page_index,
                    geom,
                    assigned,
                });
            }
        }
    }

    if !endnote_pages.is_empty() {
        build_endnote_plans(doc, &instances, &charts, endnote_pages, &mut plans);
    }
    plans
}

fn build_endnote_plans(
    doc: &Document,
    instances: &[NoteInstance],
    charts: &[HwpChartRef],
    endnote_pages: Vec<EndnotePage>,
    plans: &mut [Option<NotePagePlan>],
) {
    let any_needs = endnote_pages.iter().any(|page| {
        page.assigned
            .iter()
            .any(|(_, index)| note_needs_typesetting(&instances[*index]))
    });
    if !any_needs {
        return;
    }
    let mut blocks: HashMap<usize, Option<NoteBlock>> = HashMap::new();
    for page in &endnote_pages {
        for &(_, index) in &page.assigned {
            blocks.entry(index).or_insert_with(|| {
                let note = &instances[index];
                if !note_needs_typesetting(note) {
                    return None;
                }
                let section = doc.sections.get(note.section)?;
                layout_note_block(doc, section, note)
            });
        }
    }

    struct Placement {
        target_pos: usize,
        source_page: usize,
        op_index: usize,
        raw: Value,
        index: usize,
        slot_top: f64,
    }
    let mut placements: Vec<Placement> = Vec::new();
    let mut target_pos = 0usize;
    let mut cursor_y = endnote_pages[0].geom.content_y0 + ENDNOTE_TOP_PAD;
    let mut placed_on_page = 0usize;
    for page in &endnote_pages {
        for &(ref candidate, index) in &page.assigned {
            let slot_h = blocks
                .get(&index)
                .and_then(|b| b.as_ref())
                .map_or(NOTE_SLOT_MIN, |b| b.height)
                .max(NOTE_SLOT_MIN);
            let geom = &endnote_pages[target_pos].geom;
            if placed_on_page > 0
                && cursor_y > geom.content_y0 + 10.0
                && cursor_y + slot_h + NOTE_SLOT_RESERVE > geom.content_y1
            {
                if target_pos + 1 >= endnote_pages.len() {
                    // Content no longer fits the reserved endnote pages: leave them untouched.
                    return;
                }
                target_pos += 1;
                cursor_y = endnote_pages[target_pos].geom.content_y0;
                placed_on_page = 0;
            }
            placements.push(Placement {
                target_pos,
                source_page: page.page_index,
                op_index: candidate.op_index,
                raw: candidate.raw.clone(),
                index,
                slot_top: cursor_y,
            });
            cursor_y += slot_h;
            placed_on_page += 1;
        }
    }

    let mut page_plans: HashMap<usize, NotePagePlan> = HashMap::new();
    for placement in placements {
        let note = &instances[placement.index];
        let target_page_index = endnote_pages[placement.target_pos].page_index;
        let target_content_y0 = endnote_pages[placement.target_pos].geom.content_y0;
        let target_content_y1 = endnote_pages[placement.target_pos].geom.content_y1;
        let plan = page_plans.entry(target_page_index).or_default();
        plan.area_top.get_or_insert(target_content_y0);
        let used = (placement.slot_top + NOTE_SLOT_MIN).min(target_content_y1) - target_content_y0;
        plan.area_height = Some(plan.area_height.unwrap_or(0.0).max(used));
        let block = blocks.get(&placement.index).and_then(|b| b.as_ref());
        let same_page = placement.source_page == target_page_index;
        if let Some(block) = block {
            let dy = placement.slot_top - block.origin_y;
            let mut body_ops = Vec::new();
            for (plane, mut op) in block.ops.clone() {
                shift_op_y(&mut op, dy);
                if plane == "body" {
                    body_ops.push(op);
                } else {
                    plan.append_ops.push((plane, vec![op]));
                }
            }
            if same_page {
                plan.body_edits.push(NoteOpEdit {
                    op_index: placement.op_index,
                    set_y: None,
                    ops: body_ops,
                });
            } else if !body_ops.is_empty() {
                plan.append_ops.push(("body".to_string(), body_ops));
            }
            translate_note_items(
                doc,
                charts,
                note,
                block,
                placement.slot_top,
                &mut plan.controls,
                &mut plan.chart_rects,
            );
        } else {
            let baseline = placement.slot_top + NOTE_LABEL_BASELINE;
            if same_page {
                plan.body_edits.push(NoteOpEdit {
                    op_index: placement.op_index,
                    set_y: Some(baseline),
                    ops: Vec::new(),
                });
            } else {
                let mut moved = placement.raw.clone();
                moved["y"] = json!(baseline);
                plan.append_ops.push(("body".to_string(), vec![moved]));
            }
        }
        if !same_page {
            page_plans
                .entry(placement.source_page)
                .or_default()
                .body_edits
                .push(NoteOpEdit {
                    op_index: placement.op_index,
                    set_y: None,
                    ops: Vec::new(),
                });
        }
    }
    for (page_index, plan) in page_plans {
        if !plan.is_empty() {
            plans[page_index] = Some(plan);
        }
    }
}

/// Applies a page's note plan to its layer tree JSON: moves the separator, replaces typeset
/// label runs with translated note ops, repositions legacy labels and appends extra-plane ops.
pub(crate) fn apply_note_plan(tree: &mut Value, plan: &NotePagePlan) {
    let Some(layers) = tree.get_mut("layers").and_then(Value::as_array_mut) else {
        return;
    };
    if let Some(body) = layers
        .iter_mut()
        .find(|layer| layer.get("plane").and_then(Value::as_str) == Some("body"))
    {
        if let Some(ops) = body.get_mut("ops").and_then(Value::as_array_mut) {
            let mut edits = plan.body_edits.clone();
            edits.sort_by(|a, b| b.op_index.cmp(&a.op_index));
            for edit in edits {
                if let Some(y) = edit.set_y {
                    if let Some(op) = ops.get_mut(edit.op_index) {
                        if op.get("y").is_some() {
                            op["y"] = json!(y);
                        }
                        if op.get("y1").is_some() {
                            op["y1"] = json!(y);
                        }
                        if op.get("y2").is_some() {
                            op["y2"] = json!(y);
                        }
                    }
                    continue;
                }
                if edit.op_index < ops.len() {
                    if edit.ops.is_empty() {
                        ops.remove(edit.op_index);
                    } else {
                        ops.splice(edit.op_index..edit.op_index + 1, edit.ops);
                    }
                } else if !edit.ops.is_empty() {
                    ops.extend(edit.ops);
                }
            }
        }
    }
    for (plane, extra) in &plan.append_ops {
        if let Some(layer) = layers
            .iter_mut()
            .find(|layer| layer.get("plane").and_then(Value::as_str) == Some(plane))
        {
            if let Some(ops) = layer.get_mut("ops").and_then(Value::as_array_mut) {
                ops.extend(extra.clone());
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::footnote_area_height;

    #[test]
    fn footnote_area_height_matches_v1_for_legacy_slots() {
        assert_eq!(footnote_area_height(&[16.0]), 28.0);
        assert_eq!(footnote_area_height(&[16.0, 16.0]), 46.0);
        assert_eq!(footnote_area_height(&[16.0, 16.0, 16.0]), 64.0);
    }

    #[test]
    fn footnote_area_height_expands_for_typeset_blocks() {
        // 5 top + (30 + 16) slots + 2*2 reserve + 5 bottom.
        assert_eq!(footnote_area_height(&[30.0, 16.0]), 60.0);
        // Heights below the legacy 16px minimum clamp to 16px.
        assert_eq!(footnote_area_height(&[8.0]), 28.0);
    }
}
