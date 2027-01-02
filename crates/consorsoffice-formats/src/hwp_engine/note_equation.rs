//! Footnote/endnote equation typesetting for the v1 page layer tree.
//!
//! `hwp2x` 0.5.8 lays footnotes and endnotes out as one plain-text label per note
//! (`N) text`). Notes that contain an equation are typeset here in a private single-section
//! `EditorSession` and translated into the rendered label slot so the equation glyph runs
//! exist in the page tree for Canvas2D/SVG export and click selection (`noteRef` boxes).

#![allow(
    dead_code,
    reason = "equation note renderer retained as the fallback path and contract reference"
)]
use crate::hwp_engine::rhwp_compat::model::{
    Document, InlineControl, Paragraph, Section, VerticalTextMode,
};
use crate::hwp_engine::rhwp_compat::{EditorSession, HwpUnit, Margins};
use serde_json::{json, Value};

use super::render::host_hwp_font_env;

const NOTE_LABEL_FONT_PX: f64 = 10.0;
const NOTE_LABEL_COLOR: (u8, u8, u8) = (51, 65, 85);

#[derive(Debug, Clone)]
struct DocNote<'a> {
    kind: &'static str,
    section: usize,
    para: usize,
    control_idx: usize,
    number: u16,
    label: String,
    paragraphs: &'a [Paragraph],
}

impl DocNote<'_> {
    fn has_equation(&self) -> bool {
        self.paragraphs.iter().any(|paragraph| {
            paragraph
                .runs
                .iter()
                .any(|run| matches!(run.control, Some(InlineControl::Equation(_))))
        })
    }
}

fn note_label(number: u16, paragraphs: &[Paragraph]) -> String {
    let text = paragraphs
        .iter()
        .map(Paragraph::plain_text)
        .collect::<Vec<_>>()
        .join(" ");
    format!("{number}) {text}")
}

fn enumerate_doc_notes(doc: &Document) -> Vec<DocNote<'_>> {
    let mut notes = Vec::new();
    for (section_idx, section) in doc.sections.iter().enumerate() {
        for (para_idx, paragraph) in section.paragraphs.iter().enumerate() {
            let mut control_idx = 0usize;
            for run in &paragraph.runs {
                let Some(InlineControl::Footnote(note)) = &run.control else {
                    continue;
                };
                notes.push(DocNote {
                    kind: if note.is_endnote {
                        "endnote"
                    } else {
                        "footnote"
                    },
                    section: section_idx,
                    para: para_idx,
                    control_idx,
                    number: note.number,
                    label: note_label(note.number, &note.paragraphs),
                    paragraphs: &note.paragraphs,
                });
                control_idx += 1;
            }
        }
    }
    notes
}

/// Returns whether any footnote or endnote paragraph contains an equation control.
pub(crate) fn has_note_equations(doc: &Document) -> bool {
    enumerate_doc_notes(doc).iter().any(DocNote::has_equation)
}

fn finite(op: &Value, key: &str) -> Option<f64> {
    op.get(key)
        .and_then(Value::as_f64)
        .filter(|v| v.is_finite())
}

fn is_note_label_op(op: &Value) -> bool {
    if op.get("op").and_then(Value::as_str) != Some("textRun") {
        return false;
    }
    let Some(fs) = finite(op, "font_size_px") else {
        return false;
    };
    if (fs - NOTE_LABEL_FONT_PX).abs() > 0.5 {
        return false;
    }
    let Some(text) = op.get("text").and_then(Value::as_str) else {
        return false;
    };
    let digits = text.chars().take_while(|c| c.is_ascii_digit()).count();
    if digits == 0 {
        return false;
    }
    if !text[digits..].starts_with(") ") {
        return false;
    }
    if let Some(color) = op.get("color") {
        let r = color.get("r").and_then(Value::as_u64).unwrap_or(0);
        let g = color.get("g").and_then(Value::as_u64).unwrap_or(0);
        let b = color.get("b").and_then(Value::as_u64).unwrap_or(0);
        let close = |a: u64, b: u8| (a as i64 - i64::from(b)).abs() <= 2;
        if !(close(r, NOTE_LABEL_COLOR.0)
            && close(g, NOTE_LABEL_COLOR.1)
            && close(b, NOTE_LABEL_COLOR.2))
        {
            return false;
        }
    }
    true
}

fn is_math_run(op: &Value) -> bool {
    if op.get("op").and_then(Value::as_str) != Some("textRun") {
        return false;
    }
    op.get("font_family")
        .and_then(Value::as_str)
        .is_some_and(|family| family.contains("Latin Modern Math"))
}

fn typeset_note_paragraphs(
    doc: &Document,
    section_idx: usize,
    paragraphs: &[Paragraph],
) -> Option<Vec<Value>> {
    let base_section = doc.sections.get(section_idx)?;
    let content_width = base_section.page_def.content_width();
    let mut synth = Document::new_blank();
    synth.doc_info = doc.doc_info.clone();
    synth.doc_info.bin_data.clear();
    let mut section: Section = base_section.clone();
    section.paragraphs = paragraphs.to_vec();
    section.headers.clear();
    section.footers.clear();
    section.master_pages.clear();
    section.page_def.width = content_width;
    section.page_def.height = HwpUnit::from_mm(4000.0);
    section.page_def.landscape = false;
    section.page_def.gutter = HwpUnit::ZERO;
    section.page_def.header_margin = HwpUnit::ZERO;
    section.page_def.footer_margin = HwpUnit::ZERO;
    section.page_def.margins = Margins {
        left: HwpUnit::ZERO,
        right: HwpUnit::ZERO,
        top: HwpUnit::ZERO,
        bottom: HwpUnit::ZERO,
    };
    section.vertical_mode = VerticalTextMode::Horizontal;
    synth.sections = vec![section];
    let session = EditorSession::from_document(synth, "", false, host_hwp_font_env());
    let raw = session.get_page_layer_tree_json(0).ok()?;
    let tree: Value = serde_json::from_str(&raw).ok()?;
    let body = tree
        .get("layers")?
        .as_array()?
        .iter()
        .find(|layer| layer.get("plane").and_then(Value::as_str) == Some("body"))?;
    let mut ops = Vec::new();
    for op in body.get("ops")?.as_array()? {
        match op.get("op").and_then(Value::as_str) {
            Some("fillRect") | Some("debugBox") => continue,
            _ => ops.push(op.clone()),
        }
    }
    Some(ops)
}

fn translate_op(op: &mut Value, dx: f64, dy: f64) {
    let Some(map) = op.as_object_mut() else {
        return;
    };
    for key in ["x", "x1", "x2", "cx"] {
        if let Some(v) = map.get(key).and_then(Value::as_f64) {
            map.insert(key.to_string(), json!(v + dx));
        }
    }
    for key in ["y", "y1", "y2", "cy"] {
        if let Some(v) = map.get(key).and_then(Value::as_f64) {
            map.insert(key.to_string(), json!(v + dy));
        }
    }
    if let Some(cmds) = map.get_mut("cmds").and_then(Value::as_array_mut) {
        for cmd in cmds {
            if let Some(cmd_map) = cmd.as_object_mut() {
                for key in ["x", "x1", "x2"] {
                    if let Some(v) = cmd_map.get(key).and_then(Value::as_f64) {
                        cmd_map.insert(key.to_string(), json!(v + dx));
                    }
                }
                for key in ["y", "y1", "y2"] {
                    if let Some(v) = cmd_map.get(key).and_then(Value::as_f64) {
                        cmd_map.insert(key.to_string(), json!(v + dy));
                    }
                }
            }
        }
    }
}

fn ops_bounds(ops: &[Value]) -> Option<(f64, f64, f64, f64)> {
    let mut min_x = f64::INFINITY;
    let mut min_y = f64::INFINITY;
    let mut max_x = f64::NEG_INFINITY;
    let mut max_y = f64::NEG_INFINITY;
    for op in ops {
        let kind = op.get("op").and_then(Value::as_str).unwrap_or("");
        match kind {
            "textRun" | "fillRect" | "drawImage" => {
                let x = finite(op, "x")?;
                let y = finite(op, "y")?;
                let w = finite(op, "width_px")
                    .or_else(|| finite(op, "width"))
                    .unwrap_or(0.0);
                let fs = finite(op, "font_size_px").unwrap_or(0.0);
                let h = finite(op, "height").unwrap_or(fs.max(1.0));
                let top = if kind == "textRun" { y - fs * 0.8 } else { y };
                min_x = min_x.min(x);
                min_y = min_y.min(top);
                max_x = max_x.max(x + w);
                max_y = max_y.max(if kind == "textRun" {
                    y + fs * 0.25
                } else {
                    y + h
                });
            }
            _ => {}
        }
    }
    if !min_x.is_finite() || !min_y.is_finite() {
        return None;
    }
    Some((min_x, min_y, max_x - min_x, max_y - min_y))
}

struct NoteEquationBox {
    note_ref: Value,
    x: f64,
    y: f64,
    w: f64,
    h: f64,
}

fn equation_boxes_from_ops(ops: &[Value], note: &DocNote<'_>) -> Vec<NoteEquationBox> {
    let mut equations: Vec<(usize, usize)> = Vec::new();
    for (para_idx, paragraph) in note.paragraphs.iter().enumerate() {
        let mut eq_ord = 0usize;
        for run in &paragraph.runs {
            if matches!(run.control, Some(InlineControl::Equation(_))) {
                equations.push((para_idx, eq_ord));
                eq_ord += 1;
            }
        }
    }
    if equations.is_empty() {
        return Vec::new();
    }
    let mut groups: Vec<(f64, f64, f64, f64)> = Vec::new();
    let mut idx = 0usize;
    while idx < ops.len() {
        if !is_math_run(&ops[idx]) {
            idx += 1;
            continue;
        }
        let start = idx;
        let mut right =
            finite(&ops[idx], "x").unwrap_or(0.0) + finite(&ops[idx], "width_px").unwrap_or(0.0);
        idx += 1;
        while idx < ops.len()
            && is_math_run(&ops[idx])
            && finite(&ops[idx], "x").is_some_and(|x| x <= right + 4.0)
        {
            right = right.max(
                finite(&ops[idx], "x").unwrap_or(0.0)
                    + finite(&ops[idx], "width_px").unwrap_or(0.0),
            );
            idx += 1;
        }
        if let Some(bounds) = ops_bounds(&ops[start..idx]) {
            groups.push(bounds);
        }
    }
    equations
        .into_iter()
        .zip(groups)
        .map(
            |((note_para_idx, inner_control_idx), (x, y, w, h))| NoteEquationBox {
                note_ref: json!({
                    "kind": note.kind,
                    "sectionIdx": note.section,
                    "paraIdx": note.para,
                    "controlIdx": note.control_idx,
                    "noteParaIdx": note_para_idx,
                    "innerControlIdx": inner_control_idx,
                }),
                x,
                y,
                w,
                h,
            },
        )
        .collect()
}

/// Typesets notes that contain equations on `page_index` and stores their equation boxes
/// under `noteEquationBoxes` for `compute_page_control_layout`.
pub(crate) fn augment_note_equations(
    session: &EditorSession,
    tree: &mut Value,
    _page_index: usize,
) -> bool {
    let doc = session.document();
    let notes = enumerate_doc_notes(doc);
    if notes.is_empty() {
        return false;
    }
    let Some(layers) = tree.get_mut("layers").and_then(Value::as_array_mut) else {
        return false;
    };
    let Some(body) = layers
        .iter_mut()
        .find(|layer| layer.get("plane").and_then(Value::as_str) == Some("body"))
    else {
        return false;
    };
    let Some(ops) = body.get_mut("ops").and_then(Value::as_array_mut) else {
        return false;
    };
    let label_indices: Vec<usize> = ops
        .iter()
        .enumerate()
        .filter(|(_, op)| is_note_label_op(op))
        .map(|(idx, _)| idx)
        .collect();
    if label_indices.is_empty() {
        return false;
    }
    let mut used = vec![false; notes.len()];
    let mut changes: Vec<(usize, Vec<Value>, Vec<NoteEquationBox>)> = Vec::new();
    for idx in label_indices {
        let label_op = ops[idx].clone();
        let Some(label_text) = label_op.get("text").and_then(Value::as_str) else {
            continue;
        };
        let Some(note_pos) = notes
            .iter()
            .enumerate()
            .position(|(ni, note)| !used[ni] && note.label == label_text && note.has_equation())
        else {
            continue;
        };
        used[note_pos] = true;
        let note = &notes[note_pos];
        let Some(synth_ops) = typeset_note_paragraphs(doc, note.section, note.paragraphs) else {
            continue;
        };
        if synth_ops.is_empty() {
            continue;
        }
        let Some(first_baseline) = synth_ops.iter().find_map(|op| {
            (op.get("op").and_then(Value::as_str) == Some("textRun"))
                .then(|| finite(op, "y"))
                .flatten()
        }) else {
            continue;
        };
        let Some((min_x, _, _, _)) = ops_bounds(&synth_ops) else {
            continue;
        };
        let label_x = finite(&label_op, "x").unwrap_or(0.0);
        let label_y = finite(&label_op, "y").unwrap_or(0.0);
        let label_width = finite(&label_op, "width_px").unwrap_or(0.0);
        let prefix = format!("{}) ", note.number);
        let prefix_chars = prefix.chars().count() as f64;
        let full_chars = label_text.chars().count().max(1) as f64;
        let prefix_width = (label_width * prefix_chars / full_chars).max(prefix_chars * 4.5);
        let dx = label_x + prefix_width - min_x;
        let dy = label_y - first_baseline;
        let mut translated = synth_ops;
        for op in &mut translated {
            translate_op(op, dx, dy);
        }
        let boxes = equation_boxes_from_ops(&translated, note);
        let mut replacement = Vec::with_capacity(translated.len() + 1);
        let mut prefix_op = label_op.clone();
        if let Some(map) = prefix_op.as_object_mut() {
            map.insert("text".to_string(), json!(prefix));
            map.insert("width_px".to_string(), json!(prefix_width));
        }
        replacement.push(prefix_op);
        replacement.extend(translated);
        changes.push((idx, replacement, boxes));
    }
    if changes.is_empty() {
        return false;
    }
    for (idx, replacement, _) in changes.iter().rev() {
        ops.splice(*idx..=*idx, replacement.clone());
    }
    let boxes: Vec<Value> = changes
        .into_iter()
        .flat_map(|(_, _, boxes)| boxes)
        .map(|b| {
            json!({
                "noteRef": b.note_ref,
                "x": b.x,
                "y": b.y,
                "w": b.w,
                "h": b.h,
            })
        })
        .collect();
    if let Some(map) = tree.as_object_mut() {
        let existing = map
            .remove("noteEquationBoxes")
            .and_then(|v| v.as_array().cloned())
            .unwrap_or_default();
        let mut merged = existing;
        merged.extend(boxes);
        map.insert("noteEquationBoxes".to_string(), Value::Array(merged));
    }
    true
}

/// Converts stored note equation boxes into error-free layout values.
pub(crate) fn note_equation_boxes(tree: &Value) -> Vec<Value> {
    tree.get("noteEquationBoxes")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default()
}
