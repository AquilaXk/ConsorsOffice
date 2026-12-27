//! Plain-text and fallback PDF serialization of [`RichDocument`] (split from `rich_writers.rs`).
use std::fmt::Write;

use crate::pdf_highlight::HighlightPass;
use crate::pdf_image::pdf_image_object;
use crate::pdf_writer::{
    text_entries, PdfImagePage, PdfPageEntry, PdfWriteOptions, PDF_IMAGE_MARGIN_PT,
    PDF_PAGE_HEIGHT_PT, PDF_PAGE_WIDTH_PT,
};
use crate::rich_document::{RichBlock, RichDocument, RichListKind, RichParagraph};
use crate::rich_image::fit_within;
use crate::rich_image_writers::emu_to_points;
use crate::rich_notes::{collect_note_ordinals, is_deleted_run, RichNoteKind};
use crate::{PdfPageModel, PdfSerializer};

fn paragraph_plain_with_notes(
    p: &RichParagraph,
    ordinals: &std::collections::HashMap<(RichNoteKind, u32), usize>,
) -> String {
    let mut out = String::new();
    for run in &p.runs {
        if is_deleted_run(run) {
            continue;
        }
        if let Some(key) = run.note_ref {
            if let Some(&ord) = ordinals.get(&key) {
                let _ = write!(out, "[{ord}]");
            }
        } else {
            out.push_str(&run.text);
        }
    }
    out
}

/// Plain-text lines of one block: paragraph text, alt text of a picture, table/chart rows joined by `cell_sep`.
fn push_plain_lines(
    block: &RichBlock,
    cell_sep: &str,
    ordinals: &std::collections::HashMap<(RichNoteKind, u32), usize>,
    lines: &mut Vec<String>,
) {
    match block {
        RichBlock::Paragraph(p) => {
            let text = paragraph_plain_with_notes(p, ordinals);
            if p.list == Some(RichListKind::Task) && !(1..=6).contains(&p.heading_level) {
                let indent = "  ".repeat(usize::from(p.list_level.min(8)));
                let mark = if p.task_checked {
                    "\u{2611}"
                } else {
                    "\u{2610}"
                };
                lines.push(format!("{indent}{mark} {text}"));
            } else {
                lines.push(text);
            }
        }
        RichBlock::Image(img) => lines.push(img.fallback_text().to_string()),
        RichBlock::ExternalImage(ext) => lines.push(ext.fallback_text()),
        RichBlock::Table(table) => {
            for row in table.rows.iter().filter(|r| !r.is_empty()) {
                lines.push(row.join(cell_sep));
            }
        }
        RichBlock::Chart(chart) => {
            lines.push(chart.fallback_title().to_string());
            for row in chart.fallback_table().rows.iter().filter(|r| !r.is_empty()) {
                lines.push(row.join(cell_sep));
            }
        }
    }
}

fn push_plain_notes_appendix(ordered: &[(crate::RichNote, usize)], lines: &mut Vec<String>) {
    for (note, ord) in ordered {
        let single_line = note.text.replace('\n', " ");
        lines.push(format!("[{ord}] {single_line}"));
    }
}

/// Ordered plain text: optional title line, paragraph text, table rows joined by `cell_sep`.
pub(crate) fn render_plain_text(doc: &RichDocument, cell_sep: &str, with_title: bool) -> String {
    let (ordered_notes, ordinals) = collect_note_ordinals(doc);
    let mut lines = Vec::with_capacity(doc.blocks.len() + ordered_notes.len() + 1);
    if with_title {
        lines.push(doc.display_title());
    }
    for block in &doc.blocks {
        push_plain_lines(block, cell_sep, &ordinals, &mut lines);
    }
    push_plain_notes_appendix(&ordered_notes, &mut lines);
    lines.join("\n")
}

/// Widest / tallest picture area on a PDF page (A4 minus margins), in points.
const PDF_IMAGE_MAX_WIDTH_PT: u64 = PDF_PAGE_WIDTH_PT - 2 * PDF_IMAGE_MARGIN_PT;
const PDF_IMAGE_MAX_HEIGHT_PT: u64 = PDF_PAGE_HEIGHT_PT - 2 * PDF_IMAGE_MARGIN_PT;

fn flush_pdf_text(
    entries: &mut Vec<PdfPageEntry>,
    lines: &mut Vec<String>,
    stamp: &mut Option<String>,
    pass: &mut Option<HighlightPass<'_>>,
) {
    if lines.is_empty() {
        return;
    }
    let page = PdfPageModel {
        page_number: 0,
        rotation_degrees: 0,
        body_text: lines.join("\n"),
        approval_stamp: stamp.take(),
    };
    lines.clear();
    entries.extend(text_entries(&page, 1, pass.as_mut()));
}

fn push_pdf_image_page(
    entries: &mut Vec<PdfPageEntry>,
    img: &crate::RichImage,
    image: crate::pdf_image::PdfImageObject,
) {
    let (cx, cy) = img.display_emu();
    let (width_pt, height_pt) = fit_within(
        emu_to_points(cx),
        emu_to_points(cy),
        PDF_IMAGE_MAX_WIDTH_PT,
        PDF_IMAGE_MAX_HEIGHT_PT,
    );
    entries.push(PdfPageEntry::Image(PdfImagePage {
        page_number: 0,
        rotation_degrees: 0,
        image,
        width_pt,
        height_pt,
    }));
}

/// Text pages with every embeddable picture on a page of its own, in document order; pictures
/// the PDF writer cannot embed are printed as alternative text.
fn pdf_entries(
    doc: &RichDocument,
    mut stamp: Option<String>,
    pass: &mut Option<HighlightPass<'_>>,
) -> Vec<PdfPageEntry> {
    let (ordered_notes, ordinals) = collect_note_ordinals(doc);
    let mut entries = Vec::new();
    let mut lines = Vec::new();
    for block in &doc.blocks {
        match block {
            RichBlock::Image(img) => {
                if let Some(image) = pdf_image_object(img) {
                    flush_pdf_text(&mut entries, &mut lines, &mut stamp, pass);
                    push_pdf_image_page(&mut entries, img, image);
                } else {
                    push_plain_lines(block, " | ", &ordinals, &mut lines);
                }
            }
            RichBlock::Table(table) => {
                push_plain_lines(block, " | ", &ordinals, &mut lines);
                for ci in table.validated_cell_images() {
                    if let Some(image) = pdf_image_object(&ci.image) {
                        flush_pdf_text(&mut entries, &mut lines, &mut stamp, pass);
                        push_pdf_image_page(&mut entries, &ci.image, image);
                    } else {
                        lines.push(ci.image.fallback_text().to_string());
                    }
                }
            }
            RichBlock::Paragraph(_) | RichBlock::ExternalImage(_) | RichBlock::Chart(_) => {
                push_plain_lines(block, " | ", &ordinals, &mut lines);
            }
        }
    }
    push_plain_notes_appendix(&ordered_notes, &mut lines);
    flush_pdf_text(&mut entries, &mut lines, &mut stamp, pass);
    for (idx, entry) in entries.iter_mut().enumerate() {
        match entry {
            PdfPageEntry::Text(page, _) => page.page_number = idx + 1,
            PdfPageEntry::Image(page) => page.page_number = idx + 1,
            PdfPageEntry::Laid(page) => page.page_number = idx + 1,
        }
    }
    entries
}

/// Whether the document contains embedded pictures on pages of their own.
pub(crate) fn has_pictures(doc: &RichDocument) -> bool {
    doc.blocks.iter().any(|b| match b {
        RichBlock::Image(_) => true,
        RichBlock::Table(t) => !t.cell_images.is_empty(),
        RichBlock::Paragraph(_) | RichBlock::ExternalImage(_) | RichBlock::Chart(_) => false,
    })
}

/// The PDF of a document, and notes for the caller (a highlight phrase that was not found, or
/// occurrences left out over the annotation limit).
pub(crate) fn serialize_pdf_rich(
    doc: &RichDocument,
    options: &PdfWriteOptions,
) -> (Vec<u8>, Vec<String>) {
    let stamp = options
        .approval_stamp
        .clone()
        .or_else(|| doc.official_agency.clone());
    let highlight = options.highlight.as_ref().filter(|h| !h.text.is_empty());
    let mut pass = highlight.map(HighlightPass::new);
    let page_border_ops = build_plain_pdf_page_border_ops(doc.page_frame.page_border.as_ref());
    let page_border = page_border_ops.as_deref();
    if has_pictures(doc) {
        let mut entries = pdf_entries(doc, stamp.clone(), &mut pass);
        if entries.iter().any(|e| matches!(e, PdfPageEntry::Image(_))) {
            options.rotate(&mut entries);
            let bytes = PdfSerializer::serialize_entries_with_page_border(
                &doc.display_title(),
                options.watermark.as_deref(),
                &entries,
                page_border,
            );
            return (bytes, pass.map(|p| p.warnings()).unwrap_or_default());
        }
        pass = highlight.map(HighlightPass::new);
    }
    let page = PdfPageModel {
        page_number: 1,
        rotation_degrees: i32::from(options.rotation_degrees),
        body_text: render_plain_text(doc, " | ", false),
        approval_stamp: stamp,
    };
    let bg_fill = options
        .print_background
        .then_some(doc.page_frame.page_color)
        .flatten()
        .or_else(|| {
            options
                .print_background
                .then_some(options.page_color)
                .flatten()
        });
    let bg_and_border = combine_page_bg_and_border(bg_fill, page_border);
    let overlay = bg_and_border.as_deref();
    if let Some(pass) = pass.as_mut() {
        let entries = text_entries(&page, 1, Some(pass));
        let bytes = PdfSerializer::serialize_entries_with_page_border(
            &doc.display_title(),
            options.watermark.as_deref(),
            &entries,
            overlay,
        );
        return (bytes, pass.warnings());
    }
    let entries = text_entries(&page, 1, None);
    let bytes = PdfSerializer::serialize_entries_with_page_border(
        &doc.display_title(),
        options.watermark.as_deref(),
        &entries,
        overlay,
    );
    (bytes, Vec::new())
}

fn build_plain_pdf_page_border_ops(border: Option<&crate::RichPageBorder>) -> Option<String> {
    let border = border?;
    let mut ops = String::new();
    let w = PDF_PAGE_WIDTH_PT as f64;
    let h = PDF_PAGE_HEIGHT_PT as f64;
    let sides = [
        (&border.borders.top, 0.0, h, w, h),
        (&border.borders.bottom, 0.0, 0.0, w, 0.0),
        (&border.borders.left, 0.0, 0.0, 0.0, h),
        (&border.borders.right, w, 0.0, w, h),
    ];
    for (line, x1, y1, _x2, y2) in sides {
        let Some(line) = line else { continue };
        let rgb = line
            .color
            .as_deref()
            .and_then(crate::rich_page_look::parse_rgb)
            .unwrap_or(0);
        let r = f64::from((rgb >> 16) & 0xFF) / 255.0;
        let g = f64::from((rgb >> 8) & 0xFF) / 255.0;
        let b = f64::from(rgb & 0xFF) / 255.0;
        let width_pt = f64::from(line.eighths) / 8.0;
        let inset = f64::from(line.space_pt);
        let (ax1, ay1, ax2, ay2) = if (y1 - y2).abs() < 0.01 {
            let y = if y1 > 0.0 { y1 - inset } else { inset };
            (inset, y, w - inset, y)
        } else {
            let x = if x1 > 0.0 { x1 - inset } else { inset };
            (x, inset, x, h - inset)
        };
        let _ = writeln!(
            ops,
            "q {r:.3} {g:.3} {b:.3} RG {width_pt:.2} w {ax1:.2} {ay1:.2} m {ax2:.2} {ay2:.2} l S Q"
        );
    }
    (!ops.is_empty()).then_some(ops)
}

fn combine_page_bg_and_border(bg_rgb: Option<u32>, border: Option<&str>) -> Option<String> {
    if bg_rgb.is_none() && border.is_none() {
        return None;
    }
    let mut ops = String::new();
    if let Some(rgb) = bg_rgb {
        let r = f64::from((rgb >> 16) & 0xFF) / 255.0;
        let g = f64::from((rgb >> 8) & 0xFF) / 255.0;
        let b = f64::from(rgb & 0xFF) / 255.0;
        let _ = writeln!(
            ops,
            "q {r:.3} {g:.3} {b:.3} rg 0 0 {PDF_PAGE_WIDTH_PT} {PDF_PAGE_HEIGHT_PT} re f Q"
        );
    }
    if let Some(b) = border {
        ops.push_str(b);
    }
    Some(ops)
}
