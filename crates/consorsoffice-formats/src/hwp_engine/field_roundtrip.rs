//! HWP 5.0 metadata round-trip collection/restoration for fields and text boxes.
//!
//! `hwp2x` 0.5.8 `serializer/hwp5/section.rs` encodes `FieldKind::PageNum` as `%clk` and
//! `parser/hwp5` maps `%clk` back to `ClickHere` (there is no HWP 5.0 ctrl id for `PageNum`).
//! The session metadata records the original field at a deterministic path so reopening our
//! HWP 5.0 export restores the kind and descriptor after verifying the reopened field matches.

use std::collections::HashMap;

use crate::hwp_engine::rhwp_compat::model::{Document, FieldKind, InlineControl, Paragraph};

use super::doc_meta::HwpPageNumFieldOverride;

fn visit_paragraphs<'a>(
    paragraphs: &'a [Paragraph],
    prefix: &str,
    visit: &mut impl FnMut(&str, usize, &'a Paragraph),
) {
    for (index, paragraph) in paragraphs.iter().enumerate() {
        visit_paragraph(paragraph, &format!("{prefix}p{index}/"), visit);
    }
}

fn visit_paragraph<'a>(
    paragraph: &'a Paragraph,
    prefix: &str,
    visit: &mut impl FnMut(&str, usize, &'a Paragraph),
) {
    for (run_index, run) in paragraph.runs.iter().enumerate() {
        let Some(control) = run.control.as_ref() else {
            continue;
        };
        let run_prefix = format!("{prefix}r{run_index}/");
        if matches!(control, InlineControl::Field(_)) {
            visit(&run_prefix, run_index, paragraph);
        }
        match control {
            InlineControl::Table(table) => {
                for row in &table.rows {
                    for cell in &row.cells {
                        visit_paragraphs(
                            &cell.paragraphs,
                            &format!("{run_prefix}cell{}:{}/", cell.row, cell.col),
                            visit,
                        );
                    }
                }
            }
            InlineControl::TextBox(text_box) => {
                visit_paragraphs(&text_box.paragraphs, &format!("{run_prefix}tb/"), visit);
            }
            InlineControl::Shape(shape) => {
                visit_paragraphs(&shape.paragraphs, &format!("{run_prefix}sh/"), visit);
            }
            InlineControl::Footnote(note) => {
                visit_paragraphs(&note.paragraphs, &format!("{run_prefix}fn/"), visit);
            }
            _ => {}
        }
    }
}

fn visit_document(doc: &Document, visit: &mut impl FnMut(&str, usize, &Paragraph)) {
    for (section_index, section) in doc.sections.iter().enumerate() {
        for (definition_index, header) in section.headers.iter().enumerate() {
            visit_paragraphs(
                &header.paragraphs,
                &format!("s{section_index}/h{definition_index}/"),
                visit,
            );
        }
        for (definition_index, footer) in section.footers.iter().enumerate() {
            visit_paragraphs(
                &footer.paragraphs,
                &format!("s{section_index}/f{definition_index}/"),
                visit,
            );
        }
        visit_paragraphs(&section.paragraphs, &format!("s{section_index}/"), visit);
    }
}

fn restore_paragraphs(
    paragraphs: &mut [Paragraph],
    prefix: &str,
    overrides: &HashMap<&str, &HwpPageNumFieldOverride>,
    restored: &mut usize,
) {
    for (index, paragraph) in paragraphs.iter_mut().enumerate() {
        restore_paragraph(
            paragraph,
            &format!("{prefix}p{index}/"),
            overrides,
            restored,
        );
    }
}

fn restore_paragraph(
    paragraph: &mut Paragraph,
    prefix: &str,
    overrides: &HashMap<&str, &HwpPageNumFieldOverride>,
    restored: &mut usize,
) {
    for (run_index, run) in paragraph.runs.iter_mut().enumerate() {
        let run_prefix = format!("{prefix}r{run_index}/");
        let Some(control) = run.control.as_mut() else {
            continue;
        };
        match control {
            InlineControl::Field(field) => {
                let Some(override_entry) = overrides.get(run_prefix.as_str()) else {
                    continue;
                };
                if field.kind != FieldKind::ClickHere {
                    continue;
                }
                let expected_name = if override_entry.name.is_empty() {
                    override_entry.command.as_str()
                } else {
                    override_entry.name.trim_end()
                };
                if field.name != expected_name || field.text != override_entry.text {
                    continue;
                }
                field.kind = FieldKind::PageNum;
                field.name = override_entry.name.clone();
                field.command = override_entry.command.clone();
                field.instruction = override_entry.instruction.clone();
                field.text = override_entry.text.clone();
                *restored += 1;
            }
            InlineControl::Table(table) => {
                for row in &mut table.rows {
                    for cell in &mut row.cells {
                        let cell_prefix = format!("{run_prefix}cell{}:{}/", cell.row, cell.col);
                        restore_paragraphs(&mut cell.paragraphs, &cell_prefix, overrides, restored);
                    }
                }
            }
            InlineControl::TextBox(text_box) => {
                restore_paragraphs(
                    &mut text_box.paragraphs,
                    &format!("{run_prefix}tb/"),
                    overrides,
                    restored,
                );
            }
            InlineControl::Shape(shape) => {
                restore_paragraphs(
                    &mut shape.paragraphs,
                    &format!("{run_prefix}sh/"),
                    overrides,
                    restored,
                );
            }
            InlineControl::Footnote(note) => {
                restore_paragraphs(
                    &mut note.paragraphs,
                    &format!("{run_prefix}fn/"),
                    overrides,
                    restored,
                );
            }
            _ => {}
        }
    }
}

/// Collects every `FieldKind::PageNum` field in the document with its deterministic address path.
pub(crate) fn collect_page_num_fields(doc: &Document) -> Vec<HwpPageNumFieldOverride> {
    let mut out = Vec::new();
    visit_document(doc, &mut |path, run_index, paragraph| {
        let Some(InlineControl::Field(field)) = paragraph.runs[run_index].control.as_ref() else {
            return;
        };
        if field.kind != FieldKind::PageNum {
            return;
        }
        out.push(HwpPageNumFieldOverride {
            path: path.to_string(),
            name: field.name.clone(),
            command: field.command.clone(),
            instruction: field.instruction.clone(),
            text: field.text.clone(),
        });
    });
    out
}

/// Restores `ClickHere` fields that match a recorded `PageNum` override path and descriptor.
pub(crate) fn restore_page_num_fields(
    doc: &mut Document,
    overrides: &[HwpPageNumFieldOverride],
) -> usize {
    if overrides.is_empty() {
        return 0;
    }
    let by_path: HashMap<&str, &HwpPageNumFieldOverride> = overrides
        .iter()
        .map(|entry| (entry.path.as_str(), entry))
        .collect();
    let mut restored = 0usize;
    for (section_index, section) in doc.sections.iter_mut().enumerate() {
        for (definition_index, header) in section.headers.iter_mut().enumerate() {
            restore_paragraphs(
                &mut header.paragraphs,
                &format!("s{section_index}/h{definition_index}/"),
                &by_path,
                &mut restored,
            );
        }
        for (definition_index, footer) in section.footers.iter_mut().enumerate() {
            restore_paragraphs(
                &mut footer.paragraphs,
                &format!("s{section_index}/f{definition_index}/"),
                &by_path,
                &mut restored,
            );
        }
        restore_paragraphs(
            &mut section.paragraphs,
            &format!("s{section_index}/"),
            &by_path,
            &mut restored,
        );
    }
    restored
}

fn visit_textbox_paragraphs<'a>(
    paragraphs: &'a [Paragraph],
    prefix: &str,
    visit: &mut impl FnMut(&str, &'a crate::hwp_engine::rhwp_compat::model::TextBoxObject),
) {
    for (index, paragraph) in paragraphs.iter().enumerate() {
        visit_textbox_paragraph(paragraph, &format!("{prefix}p{index}/"), visit);
    }
}

fn visit_textbox_paragraph<'a>(
    paragraph: &'a Paragraph,
    prefix: &str,
    visit: &mut impl FnMut(&str, &'a crate::hwp_engine::rhwp_compat::model::TextBoxObject),
) {
    for (run_index, run) in paragraph.runs.iter().enumerate() {
        let Some(control) = run.control.as_ref() else {
            continue;
        };
        let run_prefix = format!("{prefix}r{run_index}/");
        match control {
            InlineControl::TextBox(text_box) => {
                visit(&run_prefix, text_box);
                visit_textbox_paragraphs(&text_box.paragraphs, &format!("{run_prefix}tb/"), visit);
            }
            InlineControl::Table(table) => {
                for row in &table.rows {
                    for cell in &row.cells {
                        visit_textbox_paragraphs(
                            &cell.paragraphs,
                            &format!("{run_prefix}cell{}:{}/", cell.row, cell.col),
                            visit,
                        );
                    }
                }
            }
            InlineControl::Shape(shape) => {
                visit_textbox_paragraphs(&shape.paragraphs, &format!("{run_prefix}sh/"), visit);
            }
            InlineControl::Footnote(note) => {
                visit_textbox_paragraphs(&note.paragraphs, &format!("{run_prefix}fn/"), visit);
            }
            _ => {}
        }
    }
}

fn restore_textbox_paragraphs(
    paragraphs: &mut [Paragraph],
    prefix: &str,
    overrides: &HashMap<&str, &super::doc_meta::HwpTextboxBorderFillOverride>,
    border_ids: &std::collections::HashSet<u16>,
    restored: &mut usize,
) {
    for (index, paragraph) in paragraphs.iter_mut().enumerate() {
        restore_textbox_paragraph(
            paragraph,
            &format!("{prefix}p{index}/"),
            overrides,
            border_ids,
            restored,
        );
    }
}

fn restore_textbox_paragraph(
    paragraph: &mut Paragraph,
    prefix: &str,
    overrides: &HashMap<&str, &super::doc_meta::HwpTextboxBorderFillOverride>,
    border_ids: &std::collections::HashSet<u16>,
    restored: &mut usize,
) {
    for (run_index, run) in paragraph.runs.iter_mut().enumerate() {
        let run_prefix = format!("{prefix}r{run_index}/");
        let Some(control) = run.control.as_mut() else {
            continue;
        };
        match control {
            InlineControl::TextBox(text_box) => {
                if let Some(override_entry) = overrides.get(run_prefix.as_str()) {
                    if text_box.border_fill_id == 1
                        && override_entry.border_fill_id != 1
                        && border_ids.contains(&override_entry.border_fill_id)
                    {
                        text_box.border_fill_id = override_entry.border_fill_id;
                        *restored += 1;
                    }
                }
                restore_textbox_paragraphs(
                    &mut text_box.paragraphs,
                    &format!("{run_prefix}tb/"),
                    overrides,
                    border_ids,
                    restored,
                );
            }
            InlineControl::Table(table) => {
                for row in &mut table.rows {
                    for cell in &mut row.cells {
                        let cell_prefix = format!("{run_prefix}cell{}:{}/", cell.row, cell.col);
                        restore_textbox_paragraphs(
                            &mut cell.paragraphs,
                            &cell_prefix,
                            overrides,
                            border_ids,
                            restored,
                        );
                    }
                }
            }
            InlineControl::Shape(shape) => {
                restore_textbox_paragraphs(
                    &mut shape.paragraphs,
                    &format!("{run_prefix}sh/"),
                    overrides,
                    border_ids,
                    restored,
                );
            }
            InlineControl::Footnote(note) => {
                restore_textbox_paragraphs(
                    &mut note.paragraphs,
                    &format!("{run_prefix}fn/"),
                    overrides,
                    border_ids,
                    restored,
                );
            }
            _ => {}
        }
    }
}

/// Collects text boxes whose `border_fill_id` would be reset to `1` by the HWP 5.0 parser.
pub(crate) fn collect_textbox_border_fills(
    doc: &Document,
) -> Vec<super::doc_meta::HwpTextboxBorderFillOverride> {
    let mut out = Vec::new();
    for (section_index, section) in doc.sections.iter().enumerate() {
        let collect = |prefix: &str, paragraphs: &[Paragraph], out: &mut Vec<_>| {
            visit_textbox_paragraphs(paragraphs, prefix, &mut |path, text_box| {
                if text_box.border_fill_id != 1 {
                    out.push(super::doc_meta::HwpTextboxBorderFillOverride {
                        path: path.to_string(),
                        border_fill_id: text_box.border_fill_id,
                    });
                }
            });
        };
        for (definition_index, header) in section.headers.iter().enumerate() {
            collect(
                &format!("s{section_index}/h{definition_index}/"),
                &header.paragraphs,
                &mut out,
            );
        }
        for (definition_index, footer) in section.footers.iter().enumerate() {
            collect(
                &format!("s{section_index}/f{definition_index}/"),
                &footer.paragraphs,
                &mut out,
            );
        }
        collect(&format!("s{section_index}/"), &section.paragraphs, &mut out);
    }
    out
}

/// Restores text box `border_fill_id` values reset by the HWP 5.0 parser when the definition
/// still exists in the document's border fills.
pub(crate) fn restore_textbox_border_fills(
    doc: &mut Document,
    overrides: &[super::doc_meta::HwpTextboxBorderFillOverride],
) -> usize {
    if overrides.is_empty() {
        return 0;
    }
    let border_ids: std::collections::HashSet<u16> = doc
        .doc_info
        .border_fills
        .iter()
        .map(|fill| fill.id)
        .collect();
    let by_path: HashMap<&str, &super::doc_meta::HwpTextboxBorderFillOverride> = overrides
        .iter()
        .map(|entry| (entry.path.as_str(), entry))
        .collect();
    let mut restored = 0usize;
    for (section_index, section) in doc.sections.iter_mut().enumerate() {
        for (definition_index, header) in section.headers.iter_mut().enumerate() {
            restore_textbox_paragraphs(
                &mut header.paragraphs,
                &format!("s{section_index}/h{definition_index}/"),
                &by_path,
                &border_ids,
                &mut restored,
            );
        }
        for (definition_index, footer) in section.footers.iter_mut().enumerate() {
            restore_textbox_paragraphs(
                &mut footer.paragraphs,
                &format!("s{section_index}/f{definition_index}/"),
                &by_path,
                &border_ids,
                &mut restored,
            );
        }
        restore_textbox_paragraphs(
            &mut section.paragraphs,
            &format!("s{section_index}/"),
            &by_path,
            &border_ids,
            &mut restored,
        );
    }
    restored
}
