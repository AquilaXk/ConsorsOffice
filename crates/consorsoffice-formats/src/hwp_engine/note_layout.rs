//! PD-1197/PD-1198: footnote/endnote paragraph typesetting, overflow pagination and rendering
//! for the native HWP page layer tree.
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
//! - PD-1198: the v1 pagination reservation stays `18px * n` regardless of note content, so a
//!   tall note area used to grow into the body flow. The planner now measures the bottom of the
//!   body flow on each page and caps the note area to the space below it: a note that does not
//!   fit is split at line/page boundaries in the private layout (minimum private content height
//!   is 20mm, enforced by `PageDef::content_height`) and its continuation flows onto following
//!   pages; when no following page has room, an overflow page is appended after the last page.
//!   Endnotes flow through the reserved endnote pages and continue on appended pages. Footnotes
//!   anchored inside headers or footers (which v1 never collects) are laid out once on the first
//!   page where their header/footer applies.

use std::collections::{BTreeMap, BTreeSet, HashMap, VecDeque};

use crate::hwp_engine::rhwp_compat::model::{
    ColumnDef, Document, InlineControl, Paragraph, Run, Section, VerticalTextMode,
};
use crate::hwp_engine::rhwp_compat::{EditorSession, HwpUnit};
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
use super::note_props::NoteObjectProps;
use super::note_render::{apply_note_object_props, RenderFrame, SliceObjectCtx};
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
/// Minimum footnote area needed for a single 16px slot (5 + 16 + 2 + 5).
const MIN_FOOTNOTE_AREA: f64 = 28.0;
/// `PageDef::content_height()` clamps to 20mm; private note pagination cannot go below this.
const MIN_PRIVATE_CONTENT_PX: f64 = 75.6;
/// Upper bound on appended overflow pages for one document revision.
const MAX_VIRTUAL_NOTE_PAGES: usize = 64;
/// Upper bound on slices produced for a single note block.
const MAX_NOTE_SLICES: usize = 256;

/// Selectable overflow page appended after the document's last page.
#[derive(Debug, Clone)]
pub(crate) struct VirtualNotePage {
    pub(crate) section: usize,
    pub(crate) width_px: f64,
    pub(crate) height_px: f64,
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
    /// Complete body-plane op list for an appended overflow page.
    virtual_body_ops: Option<Vec<Value>>,
}

impl NotePagePlan {
    fn is_empty(&self) -> bool {
        self.body_edits.is_empty()
            && self.append_ops.is_empty()
            && self.controls.is_empty()
            && self.virtual_body_ops.is_none()
    }
}

/// Note typesetting for every page of one document revision.
#[derive(Debug, Clone, Default)]
pub(crate) struct NoteLayout {
    /// Plans indexed by display page (inner pages first, appended pages after).
    pub(crate) plans: Vec<Option<NotePagePlan>>,
    pub(crate) virtual_pages: Vec<VirtualNotePage>,
}

impl NoteLayout {
    pub(crate) fn display_page_count(&self, inner_pages: usize) -> usize {
        inner_pages + self.virtual_pages.len()
    }

    /// True when the screen page trees carry typeset note content or appended overflow pages.
    pub(crate) fn has_typesetting(&self) -> bool {
        !self.virtual_pages.is_empty() || self.plans.iter().any(Option::is_some)
    }
}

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

fn is_furniture_note(note: &NoteInstance) -> bool {
    note.anchor_path
        .first()
        .is_some_and(|step| step.kind == "header" || step.kind == "footer")
}

/// A furniture note has no v1 `N) text` label op, so even plain text must be laid out.
fn note_requires_layout(note: &NoteInstance) -> bool {
    note_needs_typesetting(note) || is_furniture_note(note)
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
struct NoteSlice {
    /// Height in page pixels from `origin_y`.
    height: f64,
    origin_y: f64,
    /// First note paragraph index represented by this slice.
    para_base: usize,
    /// Rendered ops by layer (`behindText` | `body` | `inFrontOfText`) in temp page coordinates.
    ops: Vec<(String, Value)>,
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
                for key in ["y", "y1", "y2", "cy", "cy1", "cy2"] {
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

/// Lays out one note's paragraphs in a private single-section v1 session, one slice per private
/// page. `content_height` overrides the private page content height (used to split a note into
/// smaller slices that fit the space left above the body flow); `None` keeps the section page.
#[allow(
    clippy::too_many_arguments,
    reason = "paragraph range and page height thread the layout"
)]
fn layout_note_slices_range(
    doc: &Document,
    section: &Section,
    note: &NoteInstance,
    para_start: usize,
    para_len: usize,
    with_prefix: bool,
    content_height: Option<f64>,
) -> Option<Vec<NoteSlice>> {
    let end = para_start.checked_add(para_len)?;
    let source = note.paragraphs.get(para_start..end)?;
    if source.is_empty() {
        return None;
    }
    let mut paragraphs = source.to_vec();
    if with_prefix {
        let prefix = format!("{}) ", note.number);
        let char_shape_id = paragraphs
            .first()
            .and_then(|para| para.runs.first())
            .map(|run| run.char_shape_id)
            .unwrap_or(0);
        if let Some(first) = paragraphs.first_mut() {
            first.runs.insert(0, Run::text(char_shape_id, prefix));
        }
    }

    let mut temp_section = section.clone();
    temp_section.paragraphs = paragraphs;
    temp_section.headers.clear();
    temp_section.footers.clear();
    temp_section.master_pages.clear();
    temp_section.vertical_mode = VerticalTextMode::Horizontal;
    temp_section.column_def = ColumnDef {
        count: 1,
        gap: crate::hwp_engine::rhwp_compat::HwpUnit::from_mm(0.0),
        same_width: true,
        separator_line: false,
    };
    if let Some(height) = content_height {
        let full = temp_section.page_def.content_height().to_px();
        if height.is_finite() && height > 0.0 && height < full {
            let pd = &mut temp_section.page_def;
            let content_top = pd.content_top().to_px();
            let effective_h = pd.effective_height().to_px();
            let footer_margin = pd.footer_margin.to_px();
            let bottom_margin = (effective_h - footer_margin - (content_top + height)).max(0.0);
            pd.margins.bottom = HwpUnit::from_px(bottom_margin);
        }
    }
    let mut temp_doc = Document {
        format: doc.format,
        version: doc.version,
        summary: doc.summary.clone(),
        doc_info: doc.doc_info.clone(),
        sections: vec![temp_section],
        is_distribution: false,
        unsupported_elements: Vec::new(),
    };

    // Empty charts render no ops, so give them a marker title to learn their outer frame.
    let refs = collect_chart_refs(&temp_doc);
    for reference in &refs {
        let is_empty = chart_by_ref(&temp_doc, reference).is_some_and(is_empty_chart);
        if !is_empty {
            continue;
        }
        if let Some(chart) = chart_by_ref_mut(&mut temp_doc, reference) {
            chart.title = format!("{CHART_MARKER_PREFIX}{}", reference.index);
        }
    }

    let session = EditorSession::from_document(temp_doc, "", false, host_hwp_font_env());
    let page_count = session.page_count();
    if page_count == 0 || page_count > MAX_NOTE_SLICES {
        return None;
    }

    let mut slices = Vec::with_capacity(page_count);
    for page_index in 0..page_count {
        let raw = session.get_page_layer_tree_json(page_index).ok()?;
        let mut tree: Value = serde_json::from_str(&raw).ok()?;
        let rendered = parse_rendered_page(&tree);
        let mut marker_rects = Vec::new();
        for text in &rendered.texts {
            if !text.text.starts_with(CHART_MARKER_PREFIX) {
                continue;
            }
            if let Some(rect) = rendered
                .charts
                .iter()
                .find(|rect| text.order >= rect.order && text.order < rect.end_order)
            {
                marker_rects.push(Anchor {
                    x: rect.x,
                    y: rect.y,
                    w: rect.w,
                    h: rect.h,
                });
            }
        }
        if !marker_rects.is_empty() {
            strip_marker_chart_content(&mut tree, &marker_rects)?;
        }

        // Slice vertical extent from this private page's debug boxes (paragraphs and tables).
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
            continue;
        }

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
        let items = compute_page_control_layout(&session, page_index, &tree).ok()?;
        slices.push(NoteSlice {
            height: (max_y - min_y).max(1.0),
            origin_y: min_y,
            para_base: para_start,
            ops: rendered_ops,
            items,
        });
    }
    if slices.is_empty() {
        return None;
    }
    Some(slices)
}

/// Translates a note slice's control items to real page coordinates and note addresses.
#[allow(
    clippy::too_many_arguments,
    reason = "translation threads note, slice and chart state"
)]
fn translate_note_items(
    doc: &Document,
    charts: &[HwpChartRef],
    note: &NoteInstance,
    para_base: usize,
    items: &[HwpControlLayoutItem],
    dy: f64,
    out: &mut Vec<HwpControlLayoutItem>,
    chart_rects: &mut Vec<Anchor>,
) {
    for item in items {
        if item.kind == "ole" {
            let temp_container = item.chart_container.clone().unwrap_or_default();
            let temp_para = item.para_idx.unwrap_or(0) + para_base;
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
        let note_para_idx = item.para_idx.unwrap_or(0) + para_base;
        real.note_ref = Some(HwpNoteControlRef {
            kind: note.kind.as_str(),
            section_idx: note.section,
            para_idx: note.root_paragraph,
            control_idx: note.note_ordinal,
            note_para_idx,
            inner_control_idx: item.control_idx.unwrap_or(0),
            object_type: item.object_kind.or(Some(item.kind)),
        });
        real.object_kind = item.object_kind.or(real.object_kind);
        real.header_footer = None;
        real.chart_container = None;
        real.stable_index = vec![
            note.section,
            note.root_paragraph,
            note.note_ordinal,
            note_para_idx,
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

#[derive(Debug, Clone, Copy)]
struct SectionGeometry {
    content_x0: f64,
    content_w: f64,
    content_y0: f64,
    content_y1: f64,
    page_w: f64,
    page_h: f64,
}

impl SectionGeometry {
    fn full_content_height(&self) -> f64 {
        (self.content_y1 - self.content_y0).max(40.0)
    }
}

fn section_geometry(doc: &Document, section_idx: usize) -> Option<SectionGeometry> {
    let section = doc.sections.get(section_idx)?;
    let pd = &section.page_def;
    Some(SectionGeometry {
        content_x0: pd.margins.left.to_px() + pd.gutter.to_px(),
        content_w: pd.content_width().to_px(),
        content_y0: pd.content_top().to_px(),
        content_y1: pd.content_bottom().to_px(),
        page_w: pd.effective_width().to_px(),
        page_h: pd.effective_height().to_px(),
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

fn separator_op(geom: &SectionGeometry, y: f64) -> Value {
    json!({
        "op": "strokeLine",
        "x1": geom.content_x0,
        "y1": y,
        "x2": geom.content_x0 + geom.content_w * 0.35,
        "y2": y,
        "width": 0.75,
        "color": { "r": 0, "g": 0, "b": 0 },
        "style": "Solid",
    })
}

/// Bottom of the body flow on a page. Excludes the footnote separator and note label ops, header
/// and footer furniture outside the content band, and background-sized rectangles.
fn body_content_bottom(tree: &Value, geom: &SectionGeometry, excluded: &BTreeSet<usize>) -> f64 {
    let mut bottom = geom.content_y0;
    let page_area = geom.page_w * geom.page_h;

    if let Some(debug_ops) = tree.get("debugOps").and_then(Value::as_array) {
        for op in debug_ops {
            let (Some(y), Some(h)) = (
                op.get("y").and_then(Value::as_f64),
                op.get("height").and_then(Value::as_f64),
            ) else {
                continue;
            };
            if !y.is_finite() || !h.is_finite() || h <= 0.0 {
                continue;
            }
            if y >= geom.content_y1 - 0.5 || y + h <= geom.content_y0 + 0.5 {
                continue;
            }
            bottom = bottom.max((y + h).min(geom.content_y1));
        }
    }

    let Some(ops) = body_layer_ops(tree) else {
        return bottom;
    };
    for (index, op) in ops.iter().enumerate() {
        if excluded.contains(&index) {
            continue;
        }
        let kind = op.get("op").and_then(Value::as_str).unwrap_or("");
        let number = |key: &str| op.get(key).and_then(Value::as_f64);
        match kind {
            "textRun" | "rotatedTextRun" => {
                let (Some(y), Some(fs)) = (number("y"), number("font_size_px")) else {
                    continue;
                };
                let top = y - fs * 0.85;
                if top < geom.content_y0 - 0.5 || y > geom.content_y1 + 2.0 {
                    continue;
                }
                bottom = bottom.max((y + fs * 0.25).min(geom.content_y1));
            }
            "strokeLine" => {
                let [Some(x1), Some(y1), Some(x2), Some(y2)] =
                    [number("x1"), number("y1"), number("x2"), number("y2")]
                else {
                    continue;
                };
                let _ = (x1, x2);
                let lo = y1.min(y2);
                let hi = y1.max(y2);
                if hi < geom.content_y0 || lo > geom.content_y1 {
                    continue;
                }
                bottom = bottom.max(hi.min(geom.content_y1));
            }
            "fillRect" | "strokeRect" | "drawImage" | "drawEllipse" => {
                let (Some(x), Some(y), Some(w), Some(h)) = (
                    number("x").or_else(|| number("cx").map(|cx| cx - number("rx").unwrap_or(0.0))),
                    number("y").or_else(|| number("cy").map(|cy| cy - number("ry").unwrap_or(0.0))),
                    number("width").or_else(|| number("rx").map(|rx| rx * 2.0)),
                    number("height").or_else(|| number("ry").map(|ry| ry * 2.0)),
                ) else {
                    continue;
                };
                let _ = x;
                if w * h >= page_area * 0.9 {
                    continue;
                }
                if y + h <= geom.content_y0 || y >= geom.content_y1 {
                    continue;
                }
                bottom = bottom.max((y + h).min(geom.content_y1));
            }
            "fillPath" | "strokePath" => {
                let Some(cmds) = op.get("cmds").and_then(Value::as_array) else {
                    continue;
                };
                let (mut min_y, mut max_y) = (f64::INFINITY, f64::NEG_INFINITY);
                for cmd in cmds {
                    if let Some(y) = cmd.get("y").and_then(Value::as_f64) {
                        min_y = min_y.min(y);
                        max_y = max_y.max(y);
                    }
                }
                if !min_y.is_finite() || max_y <= geom.content_y0 || min_y >= geom.content_y1 {
                    continue;
                }
                bottom = bottom.max(max_y.min(geom.content_y1));
            }
            _ => {}
        }
    }
    bottom
}

fn detect_page_kind(
    tree: &Value,
    geom: &SectionGeometry,
    candidates: &[LabelCandidate],
) -> Option<NoteKind> {
    if candidates.is_empty() {
        return None;
    }
    let count = candidates.len();
    let step_ok = candidates
        .windows(2)
        .all(|pair| ((pair[1].y - pair[0].y) - NOTE_SLOT_STEP).abs() <= 0.6);
    let first_y = candidates[0].y;
    let endnote_first = step_ok
        && (first_y - (geom.content_y0 + ENDNOTE_TOP_PAD + NOTE_LABEL_BASELINE)).abs() <= 0.6;
    let endnote_cont = step_ok && (first_y - (geom.content_y0 + NOTE_LABEL_BASELINE)).abs() <= 0.6;
    let footnote_pattern =
        step_ok && (first_y - (geom.content_y1 - 18.0 * count as f64 + 5.0)).abs() <= 0.6;
    let endnote_pattern = endnote_first || endnote_cont;
    if endnote_pattern && !footnote_pattern {
        Some(NoteKind::Endnote)
    } else if footnote_pattern && !endnote_pattern {
        Some(NoteKind::Footnote)
    } else if footnote_pattern && endnote_pattern {
        let separator = find_footnote_separator(tree, geom);
        let has_body = body_layer_ops(tree).is_some_and(|ops| {
            ops.iter().enumerate().any(|(index, op)| {
                if Some(index) == separator || candidates.iter().any(|c| c.op_index == index) {
                    return false;
                }
                op.get("op").and_then(Value::as_str) != Some("debugBox")
            })
        });
        Some(if has_body {
            NoteKind::Footnote
        } else {
            NoteKind::Endnote
        })
    } else {
        None
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum NoteAreaMode {
    Footnote,
    Endnote,
}

impl NoteAreaMode {
    fn top_pad(self) -> f64 {
        match self {
            NoteAreaMode::Footnote => NOTE_TOP_PAD,
            NoteAreaMode::Endnote => ENDNOTE_TOP_PAD,
        }
    }

    fn bottom_pad(self) -> f64 {
        match self {
            NoteAreaMode::Footnote => NOTE_BOTTOM_PAD,
            NoteAreaMode::Endnote => 0.0,
        }
    }

    fn area_height(self, slots: &[PlacedSlot]) -> f64 {
        let heights: Vec<f64> = slots.iter().map(|slot| slot.height).collect();
        match self {
            NoteAreaMode::Footnote => footnote_area_height(&heights),
            NoteAreaMode::Endnote => {
                self.top_pad()
                    + heights.iter().map(|h| h.max(NOTE_SLOT_MIN)).sum::<f64>()
                    + NOTE_SLOT_RESERVE * heights.len() as f64
                    + self.bottom_pad()
            }
        }
    }

    fn max_new_slot_height(self, budget: f64, slots: &[PlacedSlot]) -> f64 {
        let used: f64 = slots
            .iter()
            .map(|slot| slot.height.max(NOTE_SLOT_MIN))
            .sum();
        budget
            - self.top_pad()
            - self.bottom_pad()
            - used
            - NOTE_SLOT_RESERVE * (slots.len() + 1) as f64
    }

    /// Private layout content height whose slices always fit a fresh full-height page.
    fn slice_limit(self, full_content_h: f64) -> f64 {
        (full_content_h - self.top_pad() - self.bottom_pad() - NOTE_SLOT_RESERVE)
            .max(MIN_PRIVATE_CONTENT_PX)
    }
}

#[derive(Debug, Clone)]
enum SlotContent {
    Typeset {
        note_idx: usize,
        slice: NoteSlice,
        first: bool,
        source_page: Option<usize>,
        op_index: Option<usize>,
    },
    Plain {
        source_page: Option<usize>,
        op_index: Option<usize>,
        raw: Value,
    },
}

#[derive(Debug, Clone)]
struct PlacedSlot {
    content: SlotContent,
    height: f64,
}

struct PageData {
    page_index: usize,
    section: usize,
    geom: SectionGeometry,
    kind: Option<NoteKind>,
    candidates: Vec<LabelCandidate>,
    separator: Option<usize>,
    budget: f64,
    assigned: Vec<(LabelCandidate, usize)>,
}

#[derive(Debug, Clone, Copy)]
struct HostPage {
    page_index: usize,
    inner_index: Option<usize>,
    budget: f64,
}

struct LayoutBuilder<'a> {
    doc: &'a Document,
    instances: &'a [NoteInstance],
    charts: &'a [HwpChartRef],
    note_props: &'a NoteObjectProps,
    inner_count: usize,
    inner_pages: &'a [PageData],
    virtual_pages: Vec<VirtualNotePage>,
    slots: BTreeMap<usize, (NoteAreaMode, Vec<PlacedSlot>)>,
    slice_cache: HashMap<(usize, usize, usize, bool, u64), Vec<NoteSlice>>,
}

impl<'a> LayoutBuilder<'a> {
    fn tick_bits(height: f64) -> u64 {
        height.to_bits()
    }

    #[allow(
        clippy::too_many_arguments,
        reason = "paragraph range and page height thread the cache"
    )]
    fn cached_slices(
        &mut self,
        note_idx: usize,
        para_start: usize,
        para_len: usize,
        with_prefix: bool,
        content_height: f64,
    ) -> Option<Vec<NoteSlice>> {
        let key = (
            note_idx,
            para_start,
            para_len,
            with_prefix,
            Self::tick_bits(content_height),
        );
        if let Some(hit) = self.slice_cache.get(&key) {
            return Some(hit.clone());
        }
        let note = &self.instances[note_idx];
        let section = self.doc.sections.get(note.section)?;
        let slices = layout_note_slices_range(
            self.doc,
            section,
            note,
            para_start,
            para_len,
            with_prefix,
            Some(content_height),
        )?;
        self.slice_cache.insert(key, slices.clone());
        Some(slices)
    }

    fn create_virtual_host(&mut self, section: usize) -> Option<HostPage> {
        if self.virtual_pages.len() >= MAX_VIRTUAL_NOTE_PAGES {
            return None;
        }
        let geom = section_geometry(self.doc, section)?;
        let page_index = self.inner_count + self.virtual_pages.len();
        self.virtual_pages.push(VirtualNotePage {
            section,
            width_px: geom.page_w,
            height_px: geom.page_h,
        });
        Some(HostPage {
            page_index,
            inner_index: None,
            budget: geom.full_content_height(),
        })
    }

    fn page_slots(&self, page_index: usize) -> &[PlacedSlot] {
        self.slots
            .get(&page_index)
            .map(|(_, slots)| slots.as_slice())
            .unwrap_or(&[])
    }

    fn ensure_slot(&mut self, mode: NoteAreaMode, page_index: usize, slot: PlacedSlot) {
        let entry = self
            .slots
            .entry(page_index)
            .or_insert_with(|| (mode, Vec::new()));
        entry.1.push(slot);
    }

    /// Places a typeset note's slices across host pages, splitting to fit available space.
    /// Returns false when the note must fall back to its legacy label.
    #[allow(clippy::too_many_arguments, reason = "placement threads host state")]
    fn place_typeset_note(
        &mut self,
        mode: NoteAreaMode,
        hosts: &mut Vec<HostPage>,
        note_idx: usize,
        source_page: Option<usize>,
        candidate: Option<&LabelCandidate>,
        start_pos: usize,
    ) -> bool {
        let section_idx = self.instances[note_idx].section;
        let para_count = self.instances[note_idx].paragraphs.len();
        let Some(geom) = section_geometry(self.doc, section_idx) else {
            return false;
        };
        let full_h = geom.full_content_height();
        let natural_limit = mode.slice_limit(full_h);
        let Some(mut slices) = self.cached_slices(note_idx, 0, para_count, true, natural_limit)
        else {
            return false;
        };
        if slices.is_empty() {
            return false;
        }
        let mut chosen_h = natural_limit;
        for _ in 0..6 {
            let m = slices.len();
            let mut cap = f64::INFINITY;
            for offset in 0..m {
                let host_slot = start_pos + offset;
                let host_cap = if let Some(host) = hosts.get(host_slot) {
                    mode.max_new_slot_height(host.budget, self.page_slots(host.page_index))
                } else {
                    natural_limit
                };
                cap = cap.min(host_cap);
            }
            if !cap.is_finite() {
                break;
            }
            let max_slice = slices
                .iter()
                .map(|slice| slice.height.max(NOTE_SLOT_MIN))
                .fold(0.0f64, f64::max);
            if max_slice <= cap + 0.01 || cap < MIN_PRIVATE_CONTENT_PX {
                break;
            }
            let next_h = cap.min(chosen_h).max(MIN_PRIVATE_CONTENT_PX);
            if next_h >= chosen_h - 0.01 {
                break;
            }
            let Some(next_slices) = self.cached_slices(note_idx, 0, para_count, true, next_h)
            else {
                break;
            };
            if next_slices.is_empty() || next_slices.len() > MAX_NOTE_SLICES {
                break;
            }
            chosen_h = next_h;
            slices = next_slices;
        }

        let first_need = slices
            .first()
            .map(|slice| slice.height.max(NOTE_SLOT_MIN))
            .unwrap_or(0.0);
        if let Some(host) = hosts.get(start_pos) {
            let cap = mode.max_new_slot_height(host.budget, self.page_slots(host.page_index));
            if first_need > cap + 0.01 && cap + 0.01 >= NOTE_SLOT_MIN && para_count > 1 {
                return self.place_typeset_note_chunked(
                    mode,
                    hosts,
                    note_idx,
                    source_page,
                    candidate,
                    start_pos,
                );
            }
        }

        let mut pos = start_pos;
        for (slice_index, slice) in slices.iter().enumerate() {
            let need = slice.height.max(NOTE_SLOT_MIN);
            let mut placed = false;
            for _ in 0..(hosts.len().saturating_add(MAX_VIRTUAL_NOTE_PAGES + 1)) {
                if pos >= hosts.len() {
                    let Some(virtual_host) = self.create_virtual_host(section_idx) else {
                        return false;
                    };
                    hosts.push(virtual_host);
                }
                let host = hosts[pos];
                let cap = mode.max_new_slot_height(host.budget, self.page_slots(host.page_index));
                if cap + 0.01 >= need {
                    let first = slice_index == 0;
                    self.ensure_slot(
                        mode,
                        host.page_index,
                        PlacedSlot {
                            height: need,
                            content: SlotContent::Typeset {
                                note_idx,
                                slice: slice.clone(),
                                first,
                                source_page: if first { source_page } else { None },
                                op_index: if first {
                                    candidate.map(|c| c.op_index)
                                } else {
                                    None
                                },
                            },
                        },
                    );
                    placed = true;
                    break;
                }
                pos += 1;
            }
            if !placed {
                return false;
            }
        }
        true
    }

    /// Splits a multi-paragraph note at paragraph boundaries so the leading paragraphs stay on
    /// the anchor page when the private layout minimum page height (20mm) would push the whole
    /// note to the next page. Only paragraph-boundary splits are attempted; a single paragraph
    /// taller than the remaining space still moves whole.
    #[allow(clippy::too_many_arguments, reason = "placement threads host state")]
    fn place_typeset_note_chunked(
        &mut self,
        mode: NoteAreaMode,
        hosts: &mut Vec<HostPage>,
        note_idx: usize,
        source_page: Option<usize>,
        candidate: Option<&LabelCandidate>,
        start_pos: usize,
    ) -> bool {
        let section_idx = self.instances[note_idx].section;
        let para_count = self.instances[note_idx].paragraphs.len();
        let Some(geom) = section_geometry(self.doc, section_idx) else {
            return false;
        };
        let content_h = mode.slice_limit(geom.full_content_height());
        let mut queue: VecDeque<(usize, usize, bool)> = VecDeque::new();
        queue.push_back((0, para_count, true));
        let mut pos = start_pos;
        let mut first_placed = false;
        while let Some((para_start, para_len, piece_first)) = queue.pop_front() {
            let Some(slices) =
                self.cached_slices(note_idx, para_start, para_len, piece_first, content_h)
            else {
                return first_placed;
            };
            if slices.is_empty() || slices.len() > MAX_NOTE_SLICES {
                return first_placed;
            }
            let mut restarted = false;
            for (slice_index, slice) in slices.iter().enumerate() {
                let need = slice.height.max(NOTE_SLOT_MIN);
                let mut placed = false;
                for _ in 0..(hosts.len().saturating_add(MAX_VIRTUAL_NOTE_PAGES + 2)) {
                    if pos >= hosts.len() {
                        let Some(virtual_host) = self.create_virtual_host(section_idx) else {
                            return first_placed;
                        };
                        hosts.push(virtual_host);
                    }
                    let host = hosts[pos];
                    let cap =
                        mode.max_new_slot_height(host.budget, self.page_slots(host.page_index));
                    if cap + 0.01 >= need {
                        let first = piece_first && slice_index == 0;
                        self.ensure_slot(
                            mode,
                            host.page_index,
                            PlacedSlot {
                                height: need,
                                content: SlotContent::Typeset {
                                    note_idx,
                                    slice: slice.clone(),
                                    first,
                                    source_page: if first { source_page } else { None },
                                    op_index: if first {
                                        candidate.map(|c| c.op_index)
                                    } else {
                                        None
                                    },
                                },
                            },
                        );
                        placed = true;
                        first_placed = first_placed || first;
                        break;
                    }
                    if slice_index == 0 && para_len > 1 && cap + 0.01 >= NOTE_SLOT_MIN {
                        let mut split_k = 0usize;
                        for k in 1..para_len {
                            let Some(prefix) =
                                self.cached_slices(note_idx, para_start, k, piece_first, content_h)
                            else {
                                break;
                            };
                            if prefix.len() != 1 {
                                break;
                            }
                            let height = prefix[0].height.max(NOTE_SLOT_MIN);
                            if height <= cap + 0.01 {
                                split_k = k;
                            } else {
                                break;
                            }
                        }
                        if split_k > 0 {
                            queue.push_front((para_start + split_k, para_len - split_k, false));
                            queue.push_front((para_start, split_k, piece_first));
                            restarted = true;
                            break;
                        }
                    }
                    pos += 1;
                }
                if restarted {
                    break;
                }
                if !placed {
                    return first_placed;
                }
            }
            if restarted {
                continue;
            }
        }
        first_placed
    }

    #[allow(clippy::too_many_arguments, reason = "placement threads host state")]
    fn place_plain_note(
        &mut self,
        mode: NoteAreaMode,
        hosts: &mut Vec<HostPage>,
        note_idx: usize,
        source_page: usize,
        candidate: &LabelCandidate,
        start_pos: usize,
    ) -> bool {
        let section = self.instances[note_idx].section;
        for pos in (start_pos..).take(hosts.len().saturating_add(MAX_VIRTUAL_NOTE_PAGES + 1)) {
            if pos >= hosts.len() {
                let Some(virtual_host) = self.create_virtual_host(section) else {
                    return false;
                };
                hosts.push(virtual_host);
            }
            let host = hosts[pos];
            let cap = mode.max_new_slot_height(host.budget, self.page_slots(host.page_index));
            if cap + 0.01 >= NOTE_SLOT_MIN {
                self.ensure_slot(
                    mode,
                    host.page_index,
                    PlacedSlot {
                        height: NOTE_SLOT_MIN,
                        content: SlotContent::Plain {
                            source_page: Some(source_page),
                            op_index: Some(candidate.op_index),
                            raw: candidate.raw.clone(),
                        },
                    },
                );
                return true;
            }
        }
        false
    }
}

fn host_start(hosts: &[HostPage], anchor_page: usize) -> usize {
    hosts
        .iter()
        .position(|host| host.inner_index.is_some_and(|inner| inner >= anchor_page))
        .unwrap_or(hosts.len())
}

/// Builds note typesetting plans for every page of the session's current document.
pub(crate) fn build_note_layout(
    session: &EditorSession,
    note_props: &NoteObjectProps,
) -> NoteLayout {
    let doc = session.document();
    let inner_count = session.page_count();
    let instances = enumerate_notes(doc);
    if instances.is_empty() || !instances.iter().any(note_requires_layout) {
        return NoteLayout {
            plans: vec![None; inner_count],
            virtual_pages: Vec::new(),
        };
    }
    let charts = collect_chart_refs(doc);

    let mut known_labels: HashMap<String, usize> = HashMap::new();
    for (index, note) in instances.iter().enumerate() {
        known_labels.entry(note.label.clone()).or_insert(index);
    }

    // Pass 1: parse every page, detect its note kind and measure the body flow bottom.
    let mut pages: Vec<PageData> = Vec::with_capacity(inner_count);
    for page_index in 0..inner_count {
        let Ok(raw) = session.get_page_layer_tree_json(page_index) else {
            continue;
        };
        let Ok(tree) = serde_json::from_str::<Value>(&raw) else {
            continue;
        };
        let section_idx = page_section_from_tree(&tree, doc);
        if section_idx >= doc.sections.len() {
            continue;
        }
        let Some(geom) = section_geometry(doc, section_idx) else {
            continue;
        };
        let candidates = label_candidates(&tree, geom.content_x0, &known_labels);
        let kind = detect_page_kind(&tree, &geom, &candidates);
        let separator = find_footnote_separator(&tree, &geom);
        let mut excluded: BTreeSet<usize> = candidates.iter().map(|c| c.op_index).collect();
        if let Some(sep) = separator {
            excluded.insert(sep);
        }
        let body_bottom = body_content_bottom(&tree, &geom, &excluded);
        let budget = (geom.content_y1 - body_bottom).max(0.0);
        pages.push(PageData {
            page_index,
            section: section_idx,
            geom,
            kind,
            candidates,
            separator,
            budget,
            assigned: Vec::new(),
        });
    }
    if pages.is_empty() {
        return NoteLayout {
            plans: vec![None; inner_count],
            virtual_pages: Vec::new(),
        };
    }

    // Pass 2: assign labels to note instances in document order (per kind).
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
    let mut footnote_cursor = 0usize;
    let mut endnote_cursor = 0usize;
    for page in &mut pages {
        let Some(kind) = page.kind else {
            continue;
        };
        let list = match kind {
            NoteKind::Footnote => &footnote_indices,
            NoteKind::Endnote => &endnote_indices,
        };
        let cursor = match kind {
            NoteKind::Footnote => &mut footnote_cursor,
            NoteKind::Endnote => &mut endnote_cursor,
        };
        let candidates = std::mem::take(&mut page.candidates);
        for candidate in candidates {
            if let Some(pos) =
                (*cursor..list.len()).find(|&pos| instances[list[pos]].label == candidate.text)
            {
                page.assigned.push((candidate, list[pos]));
                *cursor = pos + 1;
            } else {
                // Unknown label: keep the raw candidate untouched for later passes.
                page.candidates.push(candidate);
            }
        }
    }

    // Header/footer notes have no label op; find the first page each furniture item applies to.
    let mut furniture_footnotes: BTreeMap<usize, Vec<usize>> = BTreeMap::new();
    let mut furniture_endnotes: Vec<(usize, usize)> = Vec::new();
    for (idx, note) in instances.iter().enumerate() {
        let Some(first) = note.anchor_path.first() else {
            continue;
        };
        if first.kind != "header" && first.kind != "footer" {
            continue;
        }
        let Some(section) = doc.sections.get(note.section) else {
            continue;
        };
        let target = if first.kind == "header" {
            section.headers.get(first.control).map(|hf| hf.target)
        } else {
            section.footers.get(first.control).map(|hf| hf.target)
        };
        let Some(target) = target else {
            continue;
        };
        let first_page = pages
            .iter()
            .find(|page| page.section == note.section && target.matches_page(page.page_index))
            .map(|page| page.page_index);
        let Some(first_page) = first_page else {
            continue;
        };
        match note.kind {
            NoteKind::Footnote => furniture_footnotes.entry(first_page).or_default().push(idx),
            NoteKind::Endnote => furniture_endnotes.push((idx, first_page)),
        }
    }

    let mut builder = LayoutBuilder {
        doc,
        instances: &instances,
        charts: &charts,
        note_props,
        inner_count,
        inner_pages: &pages,
        virtual_pages: Vec::new(),
        slots: BTreeMap::new(),
        slice_cache: HashMap::new(),
    };

    // Footnote hosts: every non-endnote page with room for at least one note slot.
    let mut footnote_hosts: Vec<HostPage> = pages
        .iter()
        .filter(|page| {
            page.kind != Some(NoteKind::Endnote) && page.budget + 0.01 >= MIN_FOOTNOTE_AREA
        })
        .map(|page| HostPage {
            page_index: page.page_index,
            inner_index: Some(page.page_index),
            budget: page.budget,
        })
        .collect();

    // Anchored body footnotes and furniture footnotes in page/document order.
    for page in &pages {
        let anchor_page = page.page_index;
        if page.kind == Some(NoteKind::Footnote) {
            for (candidate, note_idx) in &page.assigned {
                let note = &instances[*note_idx];
                let start = host_start(&footnote_hosts, anchor_page);
                if note_requires_layout(note) {
                    let placed = builder.place_typeset_note(
                        NoteAreaMode::Footnote,
                        &mut footnote_hosts,
                        *note_idx,
                        Some(anchor_page),
                        Some(candidate),
                        start,
                    );
                    if !placed {
                        let start = host_start(&footnote_hosts, anchor_page);
                        builder.place_plain_note(
                            NoteAreaMode::Footnote,
                            &mut footnote_hosts,
                            *note_idx,
                            anchor_page,
                            candidate,
                            start,
                        );
                    }
                } else {
                    builder.place_plain_note(
                        NoteAreaMode::Footnote,
                        &mut footnote_hosts,
                        *note_idx,
                        anchor_page,
                        candidate,
                        start,
                    );
                }
            }
        }
        if let Some(extras) = furniture_footnotes.get(&anchor_page) {
            for note_idx in extras {
                let start = host_start(&footnote_hosts, anchor_page);
                let _ = builder.place_typeset_note(
                    NoteAreaMode::Footnote,
                    &mut footnote_hosts,
                    *note_idx,
                    None,
                    None,
                    start,
                );
            }
        }
    }

    // Endnote hosts: reserved endnote pages of any section, then appended overflow pages.
    let mut endnote_hosts: Vec<HostPage> = pages
        .iter()
        .filter(|page| page.kind == Some(NoteKind::Endnote))
        .map(|page| HostPage {
            page_index: page.page_index,
            inner_index: Some(page.page_index),
            budget: page.geom.full_content_height(),
        })
        .collect();

    for page in &pages {
        if page.kind != Some(NoteKind::Endnote) {
            continue;
        }
        let anchor_page = page.page_index;
        for (candidate, note_idx) in &page.assigned {
            let note = &instances[*note_idx];
            let start = endnote_hosts
                .iter()
                .position(|host| host.inner_index == Some(anchor_page))
                .unwrap_or_else(|| host_start(&endnote_hosts, anchor_page));
            if note_requires_layout(note) {
                let placed = builder.place_typeset_note(
                    NoteAreaMode::Endnote,
                    &mut endnote_hosts,
                    *note_idx,
                    Some(anchor_page),
                    Some(candidate),
                    start,
                );
                if !placed {
                    builder.place_plain_note(
                        NoteAreaMode::Endnote,
                        &mut endnote_hosts,
                        *note_idx,
                        anchor_page,
                        candidate,
                        start,
                    );
                }
            } else {
                builder.place_plain_note(
                    NoteAreaMode::Endnote,
                    &mut endnote_hosts,
                    *note_idx,
                    anchor_page,
                    candidate,
                    start,
                );
            }
        }
    }
    for (note_idx, _first_page) in &furniture_endnotes {
        let start = 0usize;
        let _ = builder.place_typeset_note(
            NoteAreaMode::Endnote,
            &mut endnote_hosts,
            *note_idx,
            None,
            None,
            start,
        );
    }

    finalize_layout(&mut builder, inner_count)
}

fn finalize_layout(builder: &mut LayoutBuilder<'_>, inner_count: usize) -> NoteLayout {
    let display_count = inner_count + builder.virtual_pages.len();
    let mut plans: Vec<Option<NotePagePlan>> = vec![None; display_count];
    let mut removals: BTreeMap<usize, Vec<usize>> = BTreeMap::new();
    let inner_pages = builder.inner_pages;

    for (&display_index, (mode, slots)) in &builder.slots {
        if display_index >= display_count || slots.is_empty() {
            continue;
        }
        let is_virtual = display_index >= inner_count;
        let (geom, inner_page) = if is_virtual {
            let virtual_page = &builder.virtual_pages[display_index - inner_count];
            let Some(geom) = section_geometry(builder.doc, virtual_page.section) else {
                continue;
            };
            (geom, None)
        } else {
            let Some(page) = inner_pages.iter().find(|p| p.page_index == display_index) else {
                continue;
            };
            (page.geom, Some(page))
        };

        let mut plan = NotePagePlan::default();
        let area_height = mode.area_height(slots);
        let area_top = match mode {
            NoteAreaMode::Footnote => geom.content_y1 - area_height,
            NoteAreaMode::Endnote => geom.content_y0,
        };
        plan.area_height = Some(area_height);
        plan.area_top = Some(area_top);

        let mut virtual_body: Vec<Value> = Vec::new();
        if is_virtual {
            virtual_body.push(separator_op(&geom, area_top));
        } else if let Some(page) = inner_page {
            match mode {
                NoteAreaMode::Footnote => match page.separator {
                    Some(separator) => plan.body_edits.push(NoteOpEdit {
                        op_index: separator,
                        set_y: Some(area_top),
                        ops: Vec::new(),
                    }),
                    None => plan
                        .append_ops
                        .push(("body".to_string(), vec![separator_op(&geom, area_top)])),
                },
                NoteAreaMode::Endnote => {
                    if page.separator.is_none() {
                        plan.append_ops
                            .push(("body".to_string(), vec![separator_op(&geom, area_top)]));
                    }
                }
            }
        }

        let mut slot_top = area_top + mode.top_pad();
        for slot in slots {
            let slot_height = slot.height.max(NOTE_SLOT_MIN);
            match &slot.content {
                SlotContent::Typeset {
                    note_idx,
                    slice,
                    first,
                    source_page,
                    op_index,
                } => {
                    let note = &builder.instances[*note_idx];
                    let dy = slot_top - slice.origin_y;
                    let mut slice_ops = slice.ops.clone();
                    let mut slice_items = slice.items.clone();
                    let ctx = SliceObjectCtx {
                        note_kind: note.kind.as_str(),
                        section: note.section,
                        root_para: note.root_paragraph,
                        control_idx: note.note_ordinal,
                        paragraphs: &note.paragraphs,
                        props: builder.note_props,
                    };
                    let frame = RenderFrame {
                        page_w: geom.page_w,
                        page_h: geom.page_h,
                        final_dy: dy,
                    };
                    apply_note_object_props(&mut slice_ops, &mut slice_items, &ctx, &frame);
                    let mut body_ops = Vec::new();
                    let mut other_ops = Vec::new();
                    for (plane, mut op) in slice_ops {
                        shift_op_y(&mut op, dy);
                        if plane == "body" {
                            body_ops.push(op);
                        } else {
                            other_ops.push((plane, op));
                        }
                    }
                    if let (Some(op_idx), Some(src)) = (op_index, source_page) {
                        if *src == display_index && *first {
                            plan.body_edits.push(NoteOpEdit {
                                op_index: *op_idx,
                                set_y: None,
                                ops: body_ops.clone(),
                            });
                            body_ops.clear();
                        } else if *src != display_index {
                            removals.entry(*src).or_default().push(*op_idx);
                        }
                    }
                    if !body_ops.is_empty() {
                        if is_virtual {
                            virtual_body.extend(body_ops);
                        } else {
                            plan.append_ops.push(("body".to_string(), body_ops));
                        }
                    }
                    for (plane, op) in other_ops {
                        plan.append_ops.push((plane, vec![op]));
                    }
                    translate_note_items(
                        builder.doc,
                        builder.charts,
                        note,
                        slice.para_base,
                        &slice_items,
                        dy,
                        &mut plan.controls,
                        &mut plan.chart_rects,
                    );
                }
                SlotContent::Plain {
                    source_page,
                    op_index,
                    raw,
                } => {
                    let baseline = slot_top + NOTE_LABEL_BASELINE;
                    let mut moved = raw.clone();
                    moved["y"] = json!(baseline);
                    if let (Some(op_idx), Some(src)) = (op_index, source_page) {
                        if *src == display_index {
                            plan.body_edits.push(NoteOpEdit {
                                op_index: *op_idx,
                                set_y: Some(baseline),
                                ops: Vec::new(),
                            });
                        } else {
                            removals.entry(*src).or_default().push(*op_idx);
                            if is_virtual {
                                virtual_body.push(moved);
                            } else {
                                plan.append_ops.push(("body".to_string(), vec![moved]));
                            }
                        }
                    } else if is_virtual {
                        virtual_body.push(moved);
                    } else {
                        plan.append_ops.push(("body".to_string(), vec![moved]));
                    }
                }
            }
            slot_top += slot_height;
        }
        if is_virtual {
            plan.virtual_body_ops = Some(virtual_body);
        }
        if !plan.is_empty() {
            plans[display_index] = Some(plan);
        }
    }

    // Remove labels (and empty separators) from pages whose notes moved elsewhere.
    for (&source_page, op_indices) in &removals {
        if source_page >= inner_count {
            continue;
        }
        let Some(page) = inner_pages.iter().find(|p| p.page_index == source_page) else {
            continue;
        };
        let plan = plans[source_page].get_or_insert_with(NotePagePlan::default);
        for op_index in op_indices {
            plan.body_edits.push(NoteOpEdit {
                op_index: *op_index,
                set_y: None,
                ops: Vec::new(),
            });
        }
        let has_slots = builder
            .slots
            .get(&source_page)
            .is_some_and(|(_, slots)| !slots.is_empty());
        if !has_slots {
            if let Some(separator) = page.separator {
                plan.body_edits.push(NoteOpEdit {
                    op_index: separator,
                    set_y: None,
                    ops: Vec::new(),
                });
            }
        }
        if plan.body_edits.is_empty() && plan.append_ops.is_empty() && plan.controls.is_empty() {
            plans[source_page] = None;
        }
    }

    NoteLayout {
        plans,
        virtual_pages: builder.virtual_pages.clone(),
    }
}

/// Blank layer tree for an appended note overflow page (white background, empty planes).
pub(crate) fn virtual_page_tree(
    _doc: &Document,
    page: &VirtualNotePage,
    revision: u64,
    display_index: usize,
) -> Option<Value> {
    if !page.width_px.is_finite()
        || !page.height_px.is_finite()
        || page.width_px <= 0.0
        || page.height_px <= 0.0
    {
        return None;
    }
    Some(json!({
        "schemaVersion": 1,
        "revision": revision,
        "pageIndex": display_index,
        "widthPx": page.width_px,
        "heightPx": page.height_px,
        "layers": [
            {
                "plane": "background",
                "ops": [{
                    "op": "fillRect",
                    "x": 0.0,
                    "y": 0.0,
                    "width": page.width_px,
                    "height": page.height_px,
                    "color": { "r": 255, "g": 255, "b": 255 },
                }],
            },
            { "plane": "behindText", "ops": [] },
            { "plane": "body", "ops": [] },
            { "plane": "inFrontOfText", "ops": [] },
        ],
        "debugOps": [],
    }))
}

/// Applies a page's note plan to its layer tree JSON: moves the separator, replaces typeset
/// label runs with translated note ops, repositions legacy labels and appends extra-plane ops.
pub(crate) fn apply_note_plan(tree: &mut Value, plan: &NotePagePlan) {
    let Some(layers) = tree.get_mut("layers").and_then(Value::as_array_mut) else {
        return;
    };
    if let Some(virtual_body_ops) = &plan.virtual_body_ops {
        if let Some(body) = layers
            .iter_mut()
            .find(|layer| layer.get("plane").and_then(Value::as_str) == Some("body"))
        {
            if let Some(ops) = body.get_mut("ops").and_then(Value::as_array_mut) {
                *ops = virtual_body_ops.clone();
            }
        }
    } else if let Some(body) = layers
        .iter_mut()
        .find(|layer| layer.get("plane").and_then(Value::as_str) == Some("body"))
    {
        if let Some(ops) = body.get_mut("ops").and_then(Value::as_array_mut) {
            let mut edits = plan.body_edits.clone();
            edits.sort_by_key(|a| std::cmp::Reverse(a.op_index));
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
