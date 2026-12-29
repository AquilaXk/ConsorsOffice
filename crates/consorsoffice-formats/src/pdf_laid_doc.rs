//! Laid-out document pages for the engine's own PDF when a document carries a header, footer, or page setup (PD-213).

use std::fmt::Write;

use super::{rgb_ops, width_pt, Canvas, TWIPS_PER_PT};
use crate::pdf_text_wrap::wrap_spans;
use crate::pdf_writer::{PdfPageEntry, PDF_TEXT_FONT_PT};
use crate::rich_document::{
    RichAlignment, RichBindingKind, RichBlock, RichDocGridKind, RichDocument, RichField,
    RichParagraph, RichSectionDirection, RichTextDirection,
};
use crate::rich_page_look::parse_rgb;
use crate::rich_plain_pdf::render_plain_text;
use crate::rich_word_blocks::{RichBorderLine, RichBorderStyle};
use crate::RichPaper;
use crate::{RichPageBorder, RichPageBorderArt, RichPageBorderEffect, RichPageFrame};

const BODY_LINE_PITCH_PT: f64 = 16.0;
const FRAME_FONT_PT: f64 = 10.0;
const FRAME_LINE_PT: f64 = 12.0;

/// The text of a header or footer paragraph for page `number` of `total`.
fn frame_text(p: &RichParagraph, number: usize, total: usize, title: &str) -> String {
    let mut out = String::new();
    for run in &p.runs {
        if crate::rich_notes::is_deleted_run(run) {
            continue;
        }
        match run.field {
            Some(RichField::PageNumber) => {
                let _ = write!(out, "{number}");
            }
            Some(RichField::TotalPages) => {
                let _ = write!(out, "{total}");
            }
            Some(RichField::FileName) => out.push_str(title),
            None => out.push_str(&run.text),
        }
    }
    out
}

/// Whether the engine's document PDF has to lay the pages out itself: the document has a header, a footer, a page setup,
/// vertical text or character grid or RTL direction (PD-1091), a page color (when the options print it) or a page border.
pub(crate) fn needs_laid_pages(doc: &RichDocument, print_background: bool) -> bool {
    let f = &doc.page_frame;
    !f.is_empty()
        || f.margins.is_some()
        || f.paper.is_some()
        || f.text_direction == RichTextDirection::Vertical
        || !f.doc_grid.is_default()
        || f.direction == RichSectionDirection::RightToLeft
        || (print_background
            && (f.page_color.is_some() || f.page_image.is_some() || f.page_fill.is_some()))
        || f.page_border.is_some()
}

/// Whether the engine's PDF puts a picture of the document on a page of its own, which carries no page color.
pub(crate) fn has_pictures(doc: &RichDocument) -> bool {
    doc.blocks.iter().any(|b| match b {
        RichBlock::Image(_) => true,
        RichBlock::Table(t) => !t.cell_images.is_empty(),
        RichBlock::Paragraph(_) | RichBlock::ExternalImage(_) | RichBlock::Chart(_) => false,
    })
}

/// The shadow of a page border: how far it falls right and down, and its gray.
const BORDER_SHADOW_PT: f64 = 3.0;
const BORDER_SHADOW_RGB: u32 = 0x808080;

/// One side of the page border as the PDF draws it: a solid line, a dashed or dotted one, or two thin lines for a double.
fn border_side(canvas: &mut Canvas, from: (f64, f64), to: (f64, f64), line: &RichBorderLine) {
    let rgb = line.color.as_deref().and_then(parse_rgb).unwrap_or(0);
    let width = f64::from(line.eighths) / 8.0;
    if line.style == RichBorderStyle::Double {
        // Two lines of a third of the width with a third between them, centered on the side.
        let third = width / 3.0;
        let (dx, dy) = (to.0 - from.0, to.1 - from.1);
        let length = dx.hypot(dy).max(f64::EPSILON);
        let (nx, ny) = (-dy / length * third, dx / length * third);
        for k in [-1.0, 1.0] {
            canvas.stroke_line(
                from.0 + nx * k,
                from.1 + ny * k,
                to.0 + nx * k,
                to.1 + ny * k,
                rgb,
                third,
            );
        }
        return;
    }
    let dash = match line.style {
        RichBorderStyle::Dashed => Some((width * 3.0, width * 2.0)),
        RichBorderStyle::Dotted => Some((width, width)),
        _ => None,
    };
    match dash {
        None => canvas.stroke_line(from.0, from.1, to.0, to.1, rgb, width),
        Some((on, off)) => {
            let mut op = String::new();
            let _ = write!(
                op,
                "q [{on:.2} {off:.2}] 0 d {} RG {width:.2} w {:.2} {:.2} m {:.2} {:.2} l S Q",
                rgb_ops(rgb),
                from.0,
                from.1,
                to.0,
                to.1
            );
            canvas.push_raw_op(op);
        }
    }
}

/// The color of the page and (when `always_in_front` is false) the border behind text (`w`, `h` is the paper in
/// points, `body` the text area as `(left, bottom, right, top)`). Front borders (`always_in_front == true`) are
/// drawn after page text/headers (PD-1102).
fn draw_page_look(
    canvas: &mut Canvas,
    frame: &RichPageFrame,
    (w, h): (f64, f64),
    body: (f64, f64, f64, f64),
    page_color: Option<u32>,
    page_image: Option<&str>,
    page_index: usize,
) {
    if let Some(rgb) = page_color {
        canvas.fill_rect(0.0, 0.0, w, h, rgb);
    }
    if let Some(name) = page_image {
        let mut op = String::new();
        let _ = write!(op, "q {w:.2} 0 0 {h:.2} 0 0 cm /{name} Do Q");
        canvas.push_raw_op(op);
    }
    if let Some(border) = &frame.page_border {
        if !border.always_in_front && border.display.applies_to_page(page_index) {
            draw_page_border(canvas, border, (w, h), body);
        }
    }
}

/// Draws one repeating vector motif for an art (picture) page border at `(cx, cy)` with tile size `size` pt.
fn art_motif(
    canvas: &mut Canvas,
    art: RichPageBorderArt,
    (cx, cy): (f64, f64),
    size: f64,
    rgb: u32,
) {
    use crate::rich_page_look::ArtPdfGlyph;
    let r = (size * 0.36).max(1.2);
    match art.pdf_glyph() {
        ArtPdfGlyph::Round => {
            let mut op = String::new();
            let d = r * 0.72;
            let _ = write!(
                op,
                "q {} rg {:.2} {:.2} m {:.2} {:.2} l {:.2} {:.2} l {:.2} {:.2} l {:.2} {:.2} l {:.2} {:.2} l {:.2} {:.2} l {:.2} {:.2} l h f Q",
                rgb_ops(rgb),
                cx, cy + r,
                cx + d, cy + d,
                cx + r, cy,
                cx + d, cy - d,
                cx, cy - r,
                cx - d, cy - d,
                cx - r, cy,
                cx - d, cy + d
            );
            canvas.push_raw_op(op);
        }
        ArtPdfGlyph::Ring => {
            let mut op = String::new();
            let d = r * 0.72;
            let stroke_w = (r * 0.32).max(0.6);
            let _ = write!(
                op,
                "q {} RG {stroke_w:.2} w {:.2} {:.2} m {:.2} {:.2} l {:.2} {:.2} l {:.2} {:.2} l {:.2} {:.2} l {:.2} {:.2} l {:.2} {:.2} l {:.2} {:.2} l s Q",
                rgb_ops(rgb),
                cx, cy + r,
                cx + d, cy + d,
                cx + r, cy,
                cx + d, cy - d,
                cx, cy - r,
                cx - d, cy - d,
                cx - r, cy,
                cx - d, cy + d
            );
            canvas.push_raw_op(op);
        }
        ArtPdfGlyph::Square => {
            canvas.fill_rect(cx - r * 0.85, cy - r * 0.85, r * 1.7, r * 1.7, rgb);
        }
        ArtPdfGlyph::HollowSquare => {
            let mut op = String::new();
            let s = r * 1.6;
            let stroke_w = (r * 0.32).max(0.6);
            let _ = write!(
                op,
                "q {} RG {stroke_w:.2} w {:.2} {:.2} {s:.2} {s:.2} re S Q",
                rgb_ops(rgb),
                cx - s * 0.5,
                cy - s * 0.5
            );
            canvas.push_raw_op(op);
        }
        ArtPdfGlyph::Dash => {
            canvas.fill_rect(cx - r, cy - r * 0.35, r * 2.0, r * 0.7, rgb);
        }
        ArtPdfGlyph::Band => {
            canvas.fill_rect(cx - r * 1.15, cy - r * 0.45, r * 2.3, r * 0.9, rgb);
        }
        ArtPdfGlyph::Triangle => {
            let mut op = String::new();
            let _ = write!(
                op,
                "q {} rg {:.2} {:.2} m {:.2} {:.2} l {:.2} {:.2} l h f Q",
                rgb_ops(rgb),
                cx,
                cy + r,
                cx + r,
                cy - r * 0.8,
                cx - r,
                cy - r * 0.8
            );
            canvas.push_raw_op(op);
        }
        ArtPdfGlyph::Heart => {
            let mut op = String::new();
            let _ = write!(
                op,
                "q {} rg {:.2} {:.2} m {:.2} {:.2} l {:.2} {:.2} l {:.2} {:.2} l {:.2} {:.2} l {:.2} {:.2} l h f Q",
                rgb_ops(rgb),
                cx, cy - r,
                cx + r, cy + r * 0.25,
                cx + r * 0.5, cy + r * 0.9,
                cx, cy + r * 0.35,
                cx - r * 0.5, cy + r * 0.9,
                cx - r, cy + r * 0.25
            );
            canvas.push_raw_op(op);
        }
        ArtPdfGlyph::Diamond => {
            let mut op = String::new();
            let _ = write!(
                op,
                "q {} rg {:.2} {:.2} m {:.2} {:.2} l {:.2} {:.2} l {:.2} {:.2} l h f Q",
                rgb_ops(rgb),
                cx,
                cy + r,
                cx + r,
                cy,
                cx,
                cy - r,
                cx - r,
                cy
            );
            canvas.push_raw_op(op);
        }
        ArtPdfGlyph::Wave => {
            let mut op = String::new();
            let stroke_w = (r * 0.36).max(0.7);
            let _ = write!(
                op,
                "q {} RG {stroke_w:.2} w {:.2} {:.2} m {:.2} {:.2} l {:.2} {:.2} l {:.2} {:.2} l S Q",
                rgb_ops(rgb),
                cx - r, cy,
                cx - r * 0.35, cy + r * 0.75,
                cx + r * 0.35, cy - r * 0.75,
                cx + r, cy
            );
            canvas.push_raw_op(op);
        }
        ArtPdfGlyph::Star => {
            let inner = r * 0.45;
            let mut op = String::new();
            let _ = write!(op, "q {} rg", rgb_ops(rgb));
            for k in 0..8 {
                let ang = std::f64::consts::FRAC_PI_2 - (k as f64) * std::f64::consts::FRAC_PI_4;
                let rad = if k % 2 == 0 { r } else { inner };
                let (px, py) = (cx + rad * ang.cos(), cy + rad * ang.sin());
                let cmd = if k == 0 { "m" } else { "l" };
                let _ = write!(op, " {px:.2} {py:.2} {cmd}");
            }
            op.push_str(" h f Q");
            canvas.push_raw_op(op);
        }
    }
}

/// Tiles an art border along one edge from `from` to `to`.
fn art_border_side(
    canvas: &mut Canvas,
    art: RichPageBorderArt,
    art_size_pt: u8,
    from: (f64, f64),
    to: (f64, f64),
    line: &RichBorderLine,
) {
    let rgb = line.color.as_deref().and_then(parse_rgb).unwrap_or(0);
    let tile = f64::from(art_size_pt).max(4.0);
    let (dx, dy) = (to.0 - from.0, to.1 - from.1);
    let length = dx.hypot(dy);
    let steps = (length / tile).floor().clamp(1.0, 200.0) as usize;
    for i in 0..=steps {
        let t = (i as f64) / (steps as f64);
        art_motif(canvas, art, (from.0 + dx * t, from.1 + dy * t), tile, rgb);
    }
}

/// The page border around one page (`w`, `h` in points; `body` the text area as `(left, bottom, right, top)`). From the
/// text edge the lines are `space` pt outside the text area, from the page edge `space` pt inside the paper.
fn draw_page_border(
    canvas: &mut Canvas,
    border: &RichPageBorder,
    (w, h): (f64, f64),
    body: (f64, f64, f64, f64),
) {
    if border.borders.is_empty() {
        return;
    }
    let space =
        |line: &Option<RichBorderLine>| line.as_ref().map_or(0.0, |l| f64::from(l.space_pt));
    let b = &border.borders;
    let (left, bottom, right, top) = if border.from_text {
        (
            body.0 - space(&b.left),
            body.1 - space(&b.bottom),
            body.2 + space(&b.right),
            body.3 + space(&b.top),
        )
    } else {
        (
            space(&b.left),
            space(&b.bottom),
            w - space(&b.right),
            h - space(&b.top),
        )
    };
    if border.effect == RichPageBorderEffect::Shadow {
        canvas.fill_rect(
            left + BORDER_SHADOW_PT,
            bottom - BORDER_SHADOW_PT,
            right - left,
            BORDER_SHADOW_PT,
            BORDER_SHADOW_RGB,
        );
        canvas.fill_rect(
            right,
            bottom - BORDER_SHADOW_PT,
            BORDER_SHADOW_PT,
            top - bottom,
            BORDER_SHADOW_RGB,
        );
    } else if border.effect == RichPageBorderEffect::ThreeD {
        // Outer highlight and inner bevel shadow matching the CSS threeD border effect (PD-1101).
        let bevel = 1.5;
        canvas.stroke_line(
            left - bevel,
            top + bevel,
            right + bevel,
            top + bevel,
            0xD0D0D0,
            0.75,
        );
        canvas.stroke_line(
            left - bevel,
            bottom - bevel,
            left - bevel,
            top + bevel,
            0xD0D0D0,
            0.75,
        );
        canvas.stroke_line(
            left - bevel,
            bottom - bevel,
            right + bevel,
            bottom - bevel,
            0x666666,
            0.75,
        );
        canvas.stroke_line(
            right + bevel,
            bottom - bevel,
            right + bevel,
            top + bevel,
            0x666666,
            0.75,
        );
    }
    for (line, from, to) in [
        (&b.top, (left, top), (right, top)),
        (&b.bottom, (left, bottom), (right, bottom)),
        (&b.left, (left, bottom), (left, top)),
        (&b.right, (right, bottom), (right, top)),
    ] {
        if let Some(line) = line {
            if let (Some(art), Some(sz)) = (border.art, border.art_size_pt) {
                art_border_side(canvas, art, sz, from, to, line);
            } else {
                border_side(canvas, from, to, line);
            }
        }
    }
}

/// The page border as content stream operators for the plain text and picture pages the engine's own PDF writes
/// (`pdf_writer.rs`, PD-620): `w`, `h` in points and `body` the text area as `(left, bottom, right, top)`.
pub(crate) fn page_border_stream(
    border: &RichPageBorder,
    (w, h): (f64, f64),
    body: (f64, f64, f64, f64),
) -> String {
    let mut canvas = Canvas::new(w, h);
    draw_page_border(&mut canvas, border, (w, h), body);
    canvas.finish_content()
}

/// The document's PDF laid out on its own paper when it has a header, a footer or a page setup (the caller has ruled out a
/// highlight and a stamp, which the plain text pages carry).
pub(crate) fn laid_document_pdf(
    doc: &RichDocument,
    options: &crate::PdfWriteOptions,
) -> Option<Vec<u8>> {
    needs_laid_pages(doc, options.print_background).then(|| {
        let entries = laid_document_pages(doc, options.rotation_degrees, options.print_background);
        crate::PdfSerializer::serialize_entries(
            &doc.display_title(),
            options.watermark.as_deref(),
            &entries,
        )
    })
}

/// Line pitch in points for a document page: uses `doc_grid` when active (explicit `line_pitch` twips
/// or `span_pt / lines_per_page`), falling back to `BODY_LINE_PITCH_PT` (PD-1091).
fn doc_line_pitch_pt(frame: &RichPageFrame, span_pt: f64) -> f64 {
    if frame.doc_grid.kind != RichDocGridKind::Default {
        if frame.doc_grid.line_pitch > 0 {
            return (f64::from(frame.doc_grid.line_pitch) / TWIPS_PER_PT)
                .max(PDF_TEXT_FONT_PT as f64);
        }
        if frame.doc_grid.lines_per_page > 0 && span_pt > 0.0 {
            return (span_pt / f64::from(frame.doc_grid.lines_per_page))
                .max(PDF_TEXT_FONT_PT as f64);
        }
    }
    BODY_LINE_PITCH_PT
}

/// Character advance in points for vertical East Asian columns (PD-1091).
fn vertical_char_step_pt(frame: &RichPageFrame) -> f64 {
    if frame.doc_grid.kind != RichDocGridKind::Default && frame.doc_grid.char_space > 0 {
        return (f64::from(frame.doc_grid.char_space as u16) / TWIPS_PER_PT)
            .max(PDF_TEXT_FONT_PT as f64);
    }
    PDF_TEXT_FONT_PT as f64 + 1.5
}

/// Breaks `text` into vertical columns of at most `chars_per_col` characters each (one paragraph per
/// column start, wrapping long paragraphs across subsequent columns; PD-1091).
fn vertical_columns(text: &str, chars_per_col: usize) -> Vec<Vec<char>> {
    let cap = chars_per_col.max(1);
    let mut cols: Vec<Vec<char>> = Vec::new();
    for para in text.split('\n') {
        let chars: Vec<char> = para.chars().collect();
        if chars.is_empty() {
            cols.push(Vec::new());
            continue;
        }
        for slice in chars.chunks(cap) {
            cols.push(slice.to_vec());
        }
    }
    if cols.is_empty() {
        cols.push(Vec::new());
    }
    cols
}

/// The pages of a document on its own paper and margins with its header, footer and page numbers; the page color only with
/// `print_background`, the page border always. Respects `doc_grid`, `text_direction` (vertical right-to-left columns)
/// and `direction` (RTL horizontal alignment) (PD-1091).
pub(crate) fn laid_document_pages(
    doc: &RichDocument,
    rotation_degrees: u16,
    print_background: bool,
) -> Vec<PdfPageEntry> {
    let frame = &doc.page_frame;
    let paper = frame.paper.unwrap_or(RichPaper::A4);
    let (w, h) = (
        f64::from(paper.width) / TWIPS_PER_PT,
        f64::from(paper.height) / TWIPS_PER_PT,
    );
    let (top, bottom, header, footer, left, right) = frame
        .margins
        .map_or((1701, 1440, 851, 992, 1440, 1440), |m| {
            (m.top, m.bottom, m.header, m.footer, m.left, m.right)
        });
    let gutter = frame.binding.gutter;
    let (side_gutter, top_gutter) = match frame.binding.kind {
        RichBindingKind::Top => (0, gutter),
        _ => (gutter, 0),
    };
    let to_pt = |twips: u32| f64::from(twips) / TWIPS_PER_PT;
    let (body_left, body_right) = (to_pt(left.saturating_add(side_gutter)), w - to_pt(right));
    let (body_top, body_bottom) = (h - to_pt(top.saturating_add(top_gutter)), to_pt(bottom));
    let text_width = (body_right - body_left).max(1.0);
    let body_height = (body_top - body_bottom).max(1.0);
    let text = render_plain_text(doc, " | ", false);
    let is_vertical = frame.text_direction == RichTextDirection::Vertical;

    let (vert_cols, vert_pages, col_pitch, char_step) = if is_vertical {
        let cp = doc_line_pitch_pt(frame, text_width);
        let cs = vertical_char_step_pt(frame);
        let chars_per_col = (body_height / cs).floor().clamp(1.0, usize::MAX as f64) as usize;
        let cols_per_page = (text_width / cp).floor().clamp(1.0, usize::MAX as f64) as usize;
        let cols = vertical_columns(&text, chars_per_col);
        let total_pages = cols.len().div_ceil(cols_per_page).max(1);
        (cols, (cols_per_page, total_pages), cp, cs)
    } else {
        (
            Vec::new(),
            (1, 1),
            BODY_LINE_PITCH_PT,
            PDF_TEXT_FONT_PT as f64,
        )
    };

    let (horiz_lines, line_pitch, per_page) = if is_vertical {
        (Vec::new(), BODY_LINE_PITCH_PT, 1usize)
    } else {
        let units =
            ((text_width / PDF_TEXT_FONT_PT as f64) * 1000.0).clamp(1.0, u32::MAX as f64) as u32;
        let mut lines: Vec<&str> = Vec::new();
        for line in text.split('\n') {
            let spans = wrap_spans(line, units.max(1));
            lines.extend(spans.into_iter().map(|r| &line[r]));
        }
        let lp = doc_line_pitch_pt(frame, body_height);
        let pp = (body_height / lp).floor().clamp(1.0, usize::MAX as f64) as usize;
        (lines, lp, pp)
    };

    let horiz_chunks: Vec<&[&str]> = if is_vertical {
        Vec::new()
    } else if horiz_lines.is_empty() {
        vec![&[][..]]
    } else {
        horiz_lines.chunks(per_page).collect()
    };
    let total = if is_vertical {
        vert_pages.1
    } else {
        horiz_chunks.len()
    };
    let title = doc.display_title();
    let mut pages = Vec::with_capacity(total);
    for i in 0..total {
        let mut canvas = Canvas::new(w, h);
        let page_image = print_background
            .then_some(frame.page_image.as_ref())
            .flatten()
            .and_then(crate::pdf_image::pdf_image_object);
        let (border_bottom, border_top) = match frame.page_border.as_ref() {
            Some(b) if b.from_text => {
                let top_y = if b.surround_header {
                    body_top.max(h - to_pt(header))
                } else {
                    body_top
                };
                let bot_y = if b.surround_footer {
                    body_bottom.min(to_pt(footer))
                } else {
                    body_bottom
                };
                (bot_y, top_y)
            }
            _ => (body_bottom, body_top),
        };
        let border_body = (body_left, border_bottom, body_right, border_top);
        draw_page_look(
            &mut canvas,
            frame,
            (w, h),
            border_body,
            frame
                .page_color
                .or_else(|| {
                    frame
                        .page_fill
                        .as_ref()
                        .map(crate::RichPageFill::fallback_color)
                })
                .filter(|_| print_background),
            page_image.as_ref().map(|_| "ImBg"),
            i,
        );
        if is_vertical {
            let cols_per_page = vert_pages.0;
            let start = i * cols_per_page;
            let end = (start + cols_per_page).min(vert_cols.len());
            let mut buf = [0u8; 4];
            for (c_idx, col) in vert_cols[start..end].iter().enumerate() {
                let x = (body_right - PDF_TEXT_FONT_PT as f64 - c_idx as f64 * col_pitch)
                    .max(body_left);
                for (r_idx, &ch) in col.iter().enumerate() {
                    let y = body_top - PDF_TEXT_FONT_PT as f64 - r_idx as f64 * char_step;
                    canvas.text(x, y, PDF_TEXT_FONT_PT as f64, ch.encode_utf8(&mut buf));
                }
            }
        } else if let Some(chunk) = horiz_chunks.get(i) {
            let rtl = frame.direction == RichSectionDirection::RightToLeft;
            for (n, line) in chunk.iter().enumerate() {
                let x = if rtl {
                    (body_right - width_pt(line, PDF_TEXT_FONT_PT as f64)).max(body_left)
                } else {
                    body_left
                };
                canvas.text(
                    x,
                    body_top - PDF_TEXT_FONT_PT as f64 - n as f64 * line_pitch,
                    PDF_TEXT_FONT_PT as f64,
                    line,
                );
            }
        }
        let place = |canvas: &mut Canvas, p: &RichParagraph, y: f64| {
            let t = frame_text(p, i + 1, total, &title);
            let tw = width_pt(&t, FRAME_FONT_PT);
            let x = match p.alignment {
                Some(RichAlignment::Center) => body_left + (text_width - tw) / 2.0,
                Some(RichAlignment::Right) => body_right - tw,
                _ => body_left,
            };
            canvas.text(x, y, FRAME_FONT_PT, &t);
        };
        let (hdr, ftr) = if i == 0 && frame.first_page_different {
            (&frame.first_header, &frame.first_footer)
        } else if (i + 1) % 2 == 0 && frame.even_odd_different {
            (&frame.even_header, &frame.even_footer)
        } else {
            (&frame.header, &frame.footer)
        };
        for (n, p) in hdr.iter().enumerate() {
            place(
                &mut canvas,
                p,
                h - to_pt(header) - FRAME_FONT_PT - n as f64 * FRAME_LINE_PT,
            );
        }
        let last = ftr.len().saturating_sub(1);
        for (n, p) in ftr.iter().enumerate() {
            place(
                &mut canvas,
                p,
                to_pt(footer) + (last - n) as f64 * FRAME_LINE_PT,
            );
        }
        if let Some(border) = &frame.page_border {
            if border.always_in_front && border.display.applies_to_page(i) {
                draw_page_border(&mut canvas, border, (w, h), border_body);
            }
        }
        let mut entry = canvas.finish(rotation_degrees);
        if let (Some(image), PdfPageEntry::Laid(page)) = (page_image, &mut entry) {
            page.xobjects.push(("ImBg".to_string(), image));
        }
        pages.push(entry);
    }
    for (i, page) in pages.iter_mut().enumerate() {
        if let PdfPageEntry::Laid(p) = page {
            p.page_number = i + 1;
        }
    }
    pages
}
