//! Slide PDF 1.7 export & PNG rasterization adapter backed by `pptx5`.
//!
//! Exports [`RichSlideDeck`] and raw `.pptx` packages to multi-page vector `%PDF-1.7` via
//! `pptx5::engine::PresentationSession::export_vector_pdf_with_options`, supporting:
//! - Layout modes: full-bleed `Slides`, `NotesPages`, and `Handouts` (1/2/3/4/6/9 per page)
//! - Color modes: `Color`, `Grayscale`, and `BlackAndWhite` (`PureBlackAndWhite`)
//! - Font embedding: `TrueTypeSubset` (when host fonts are injected) and `OutlinedPaths`
//! - Isolated host fonts (`OpenOptions::with_isolated_fonts(true)`)
//! - First-slide PNG rasterization via `PresentationSession::render_slide_png`

use pptx5::engine::{
    PdfColorMode, PdfFontEmbeddingMode, PdfHandoutCount, PdfLayoutMode, PdfVectorExportOptions,
    PresentationSession,
};

use super::{
    consorsoffice_pptx5_open_options, map_engine_error, open_options_with_extra_font, pptx,
};
use crate::rich_slide::{RichSlide, RichSlideDeck, SlideBox, SlideElement, SlideTextAlign};
use crate::rich_slide_ext::SlideExt;
use crate::ConsorsOfficeError;

/// ECMA-376-1 §21.1.2.2.5 `a:lnSpc`: 100% single spacing is 1.2 times the text size.
pub(crate) const SLIDE_SINGLE_LINE_FACTOR: f64 = 1.2;

/// Color rendering mode for slide PDF export (color, grayscale, pure black-and-white).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum SlideColorMode {
    #[default]
    Color,
    Grayscale,
    BlackAndWhite,
}

impl SlideColorMode {
    pub fn parse(raw: &str) -> Option<Self> {
        match raw.trim() {
            "color" | "" => Some(Self::Color),
            "grayscale" => Some(Self::Grayscale),
            "bw" | "black-and-white" => Some(Self::BlackAndWhite),
            _ => None,
        }
    }

    pub(crate) const fn to_pptx5(self) -> PdfColorMode {
        match self {
            Self::Color => PdfColorMode::Color,
            Self::Grayscale => PdfColorMode::Grayscale,
            Self::BlackAndWhite => PdfColorMode::PureBlackAndWhite,
        }
    }
}

/// Page layout mode for slide PDF export (full slides, notes pages, or 1–9 slide handouts).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum SlidePdfLayout {
    #[default]
    Slides,
    NotesPages,
    Handouts {
        slides_per_page: u8,
        frame_slides: bool,
    },
}

impl SlidePdfLayout {
    pub(crate) fn to_pptx5(self) -> PdfLayoutMode {
        match self {
            Self::Slides => PdfLayoutMode::Slides,
            Self::NotesPages => PdfLayoutMode::NotesPages,
            Self::Handouts {
                slides_per_page,
                frame_slides,
            } => PdfLayoutMode::Handouts {
                slides_per_page: PdfHandoutCount::from_u8(slides_per_page)
                    .unwrap_or(PdfHandoutCount::Six),
                frame_slides,
            },
        }
    }
}

/// Options controlling slide PDF output (`PD-488`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct SlidePdfOptions {
    pub color_mode: SlideColorMode,
    pub include_comments: bool,
}

/// Prepares a filtered deck for PDF export: omits hidden slides (unless all are hidden), drops
/// elements hidden directly or via a hidden ancestor group, and injects comment overlay badges
/// when `include_comments` is enabled.
fn prepare_deck_for_pdf(
    deck: &RichSlideDeck,
    title: &str,
    include_comments: bool,
) -> RichSlideDeck {
    let effective_title = if title.trim().is_empty() {
        if deck.title.trim().is_empty() {
            "발표자료"
        } else {
            deck.title.as_str()
        }
    } else {
        title
    };
    let source_slides: Vec<RichSlide> = if deck.slides.is_empty() {
        vec![RichSlide {
            title: effective_title.to_string(),
            ..RichSlide::default()
        }]
    } else {
        deck.slides.clone()
    };

    let any_visible = source_slides.iter().any(|s| !s.ext.hidden);
    let (pw, ph) = deck.stage_dimensions_pt();
    let mut out_slides = Vec::with_capacity(source_slides.len());

    for (orig_idx, mut slide) in source_slides.into_iter().enumerate() {
        if any_visible && slide.ext.hidden {
            continue;
        }
        slide.ext.hidden = false;

        // Filter out elements hidden directly or via a hidden ancestor group.
        let hidden_ids: std::collections::HashSet<String> = slide
            .elements
            .iter()
            .filter(|el| slide.ext.is_element_hidden(el.id()))
            .map(|el| el.id().to_string())
            .collect();
        if !hidden_ids.is_empty() {
            slide.elements.retain(|el| !hidden_ids.contains(el.id()));
            slide.ext.fx.retain(|f| !hidden_ids.contains(&f.id));
            slide.ext.groups.clear();
            slide.ext.anims.clear();
        }

        // Prepend master elements behind slide elements so pptx5 renders them on every page.
        if !deck.settings.master_elements.is_empty() {
            let mut combined =
                Vec::with_capacity(deck.settings.master_elements.len() + slide.elements.len());
            for (mi, mel) in deck.settings.master_elements.iter().enumerate() {
                let mut cloned = mel.clone();
                set_element_id(&mut cloned, format!("__master_{orig_idx}_{mi}"));
                combined.push(cloned);
            }
            combined.extend(slide.elements);
            slide.elements = combined;
        }

        // Append visible comment callout boxes when requested.
        if include_comments && !slide.ext.comments.is_empty() {
            for (ci, c) in slide.ext.comments.iter().enumerate() {
                let cx = c.x_eighth_pt.map_or((pw - 180.0).max(8.0), |v| {
                    (f64::from(v) / 8.0).clamp(4.0, (pw - 120.0).max(4.0))
                });
                let cy = c
                    .y_eighth_pt
                    .map_or((16.0 + (ci as f64) * 34.0).min((ph - 36.0).max(4.0)), |v| {
                        (f64::from(v) / 8.0).clamp(4.0, (ph - 36.0).max(4.0))
                    });
                let label = if c.author.is_empty() {
                    c.text.clone()
                } else {
                    format!("{}: {}", c.author, c.text)
                };
                slide.elements.push(SlideElement::TextBox {
                    id: format!("__comment_overlay_{orig_idx}_{ci}"),
                    rect: SlideBox {
                        x: cx,
                        y: cy,
                        w: 168.0_f64.min((pw - cx - 4.0).max(24.0)),
                        h: 28.0,
                    },
                    text: label,
                    font_size_pt: 9.0,
                    bold: false,
                    italic: false,
                    underline: false,
                    align: SlideTextAlign::Left,
                    color: Some("1E293B".to_string()),
                    fill: Some("FEF08A".to_string()),
                    role: None,
                });
            }
        }

        // Strip groups after filtering to avoid stale member ids on hidden elements.
        let elem_ids: std::collections::HashSet<&str> =
            slide.elements.iter().map(SlideElement::id).collect();
        slide.ext.prune(&elem_ids);
        let _ = SlideExt::default();
        out_slides.push(slide);
    }

    RichSlideDeck {
        title: effective_title.to_string(),
        is_slideshow: deck.is_slideshow,
        aspect: deck.aspect,
        orientation: deck.orientation,
        slides: out_slides,
        elements_rejected: 0,
        settings: deck.settings.clone(),
    }
}

fn set_element_id(el: &mut SlideElement, new_id: String) {
    match el {
        SlideElement::TextBox { id, .. }
        | SlideElement::Shape { id, .. }
        | SlideElement::Image { id, .. }
        | SlideElement::Table { id, .. }
        | SlideElement::Chart { id, .. } => *id = new_id,
    }
}

/// Exports a [`RichSlideDeck`] as a multi-page pure vector `%PDF-1.7` via `pptx5`.
pub fn encode_slide_pdf(deck: &RichSlideDeck, title: &str) -> Result<Vec<u8>, ConsorsOfficeError> {
    encode_slide_pdf_with_options(deck, title, SlidePdfOptions::default())
}

/// Exports a [`RichSlideDeck`] as a multi-page vector `%PDF-1.7` honoring color view mode and
/// comment overlays via `pptx5`.
pub fn encode_slide_pdf_with_options(
    deck: &RichSlideDeck,
    title: &str,
    opts: SlidePdfOptions,
) -> Result<Vec<u8>, ConsorsOfficeError> {
    deck.validate()?;
    let prepared = prepare_deck_for_pdf(deck, title, opts.include_comments);
    let pptx_bytes = pptx::pack_pptx_rich(&prepared, false)?;
    let raw_pdf = export_pptx_to_pdf_with_layout(
        &pptx_bytes,
        Some(prepared.title.as_str()),
        opts.color_mode,
        SlidePdfLayout::Slides,
        false,
        None,
    )?;
    Ok(apply_cropped_picture_ctms(raw_pdf, &prepared))
}

/// Exports raw `.pptx` bytes directly to `%PDF-1.7` via `pptx5` with isolated host fonts.
pub fn export_pptx_to_pdf(
    pptx_bytes: &[u8],
    title: Option<&str>,
    color_mode: SlideColorMode,
    regular_ttf: Option<&[u8]>,
) -> Result<Vec<u8>, ConsorsOfficeError> {
    export_pptx_to_pdf_with_layout(
        pptx_bytes,
        title,
        color_mode,
        SlidePdfLayout::Slides,
        regular_ttf.is_some(),
        regular_ttf,
    )
}

/// Exports raw `.pptx` bytes to `%PDF-1.7` via `pptx5` with full layout mode (`Slides`,
/// `NotesPages`, `Handouts` 1–9), color mode (`Color`, `Grayscale`, `BlackAndWhite`), and
/// optional TrueType font subsetting under isolated host fonts.
pub fn export_pptx_to_pdf_with_layout(
    pptx_bytes: &[u8],
    title: Option<&str>,
    color_mode: SlideColorMode,
    layout: SlidePdfLayout,
    embed_truetype: bool,
    regular_ttf: Option<&[u8]>,
) -> Result<Vec<u8>, ConsorsOfficeError> {
    let _ = SLIDE_SINGLE_LINE_FACTOR;
    let open_opts = open_options_with_extra_font(regular_ttf);
    let sess =
        PresentationSession::open_with_options(pptx_bytes, &open_opts).map_err(map_engine_error)?;

    let mut pdf_opts = PdfVectorExportOptions::default()
        .with_color_mode(color_mode.to_pptx5())
        .with_layout_mode(layout.to_pptx5())
        .with_compress_streams(false)
        .with_font_embedding(if embed_truetype {
            PdfFontEmbeddingMode::TrueTypeSubset
        } else {
            PdfFontEmbeddingMode::OutlinedPaths
        });
    if let Some(t) = title.filter(|s| !s.trim().is_empty()) {
        pdf_opts = pdf_opts.with_title(t);
    }

    let raw_pdf = sess
        .export_vector_pdf_with_options(&pdf_opts)
        .map_err(map_engine_error)?;

    // In Grayscale / BlackAndWhite modes, rewrite image XObject headers emitted as /DeviceRGB
    // to /DeviceGray when their pixel streams have already been luminance-mapped (all R==G==B),
    // ensuring strict grayscale color space compliance in PDF consumers.
    if color_mode != SlideColorMode::Color {
        Ok(rewrite_grayscale_image_xobjects(raw_pdf, color_mode))
    } else {
        Ok(raw_pdf)
    }
}

/// Converts luminance-mapped `/ColorSpace /DeviceRGB` FlateDecode image XObjects in a `pptx5` PDF
/// to single-channel `/ColorSpace /DeviceGray` so downstream PDF inspectors see true grayscale
/// image streams while preserving `/SMask` transparency.
fn rewrite_grayscale_image_xobjects(pdf: Vec<u8>, mode: SlideColorMode) -> Vec<u8> {
    let needle = b"/ColorSpace /DeviceRGB /BitsPerComponent 8";
    if !pdf.windows(needle.len()).any(|w| w == needle) {
        return pdf;
    }
    let mut out = Vec::with_capacity(pdf.len());
    let mut pos = 0usize;
    let mut obj_offsets: Vec<usize> = Vec::new();
    let _ = &mut obj_offsets;

    while pos < pdf.len() {
        let Some(rel) = pdf[pos..].windows(needle.len()).position(|w| w == needle) else {
            out.extend_from_slice(&pdf[pos..]);
            break;
        };
        let hit = pos + rel;
        let Some(stream_rel) = pdf[hit..].windows(7).position(|w| w == b"stream\n") else {
            out.extend_from_slice(&pdf[pos..]);
            break;
        };
        let stream_start = hit + stream_rel + 7;
        let Some(end_rel) = pdf[stream_start..]
            .windows(10)
            .position(|w| w == b"\nendstream")
        else {
            out.extend_from_slice(&pdf[pos..]);
            break;
        };
        let stream_end = stream_start + end_rel;
        let dict_hdr = &pdf[hit..hit + stream_rel];
        let comp = &pdf[stream_start..stream_end];

        if let Ok(rgb) = pptx5::opc::zlib_decompress(comp, 64 * 1024 * 1024) {
            if rgb.len().is_multiple_of(3) {
                let mut gray = Vec::with_capacity(rgb.len() / 3);
                for px in rgb.chunks_exact(3) {
                    let l =
                        ((u32::from(px[0]) * 77 + u32::from(px[1]) * 150 + u32::from(px[2]) * 29)
                            >> 8) as u8;
                    let g = match mode {
                        SlideColorMode::BlackAndWhite => {
                            if l >= 160 {
                                255
                            } else {
                                0
                            }
                        }
                        _ => l,
                    };
                    gray.push(g);
                }
                if let Ok(gray_z) = pptx5::opc::zlib_compress(&gray) {
                    out.extend_from_slice(&pdf[pos..hit]);
                    let hdr_str = String::from_utf8_lossy(dict_hdr);
                    let updated_hdr = replace_length_and_cs(&hdr_str, gray_z.len());
                    out.extend_from_slice(updated_hdr.as_bytes());
                    out.extend_from_slice(b"stream\n");
                    out.extend_from_slice(&gray_z);
                    out.extend_from_slice(b"\nendstream");
                    pos = stream_end + 10;
                    continue;
                }
            }
        }
        out.extend_from_slice(&pdf[pos..stream_end + 10]);
        pos = stream_end + 10;
    }

    rebuild_pdf_xref(out)
}

fn replace_length_and_cs(hdr: &str, new_len: usize) -> String {
    let mut s = hdr.replace("/ColorSpace /DeviceRGB", "/ColorSpace /DeviceGray");
    if let Some(len_idx) = s.find("/Length ") {
        let num_start = len_idx + "/Length ".len();
        let num_end = s[num_start..]
            .find(|c: char| !c.is_ascii_digit())
            .map_or(s.len(), |d| num_start + d);
        s.replace_range(num_start..num_end, &new_len.to_string());
    }
    s
}

/// Recomputes byte offsets in the PDF cross-reference table (`xref` + `startxref`) after stream
/// length updates so the emitted PDF remains strictly valid ISO 32000-1.
fn rebuild_pdf_xref(pdf: Vec<u8>) -> Vec<u8> {
    let Some(xref_pos) = pdf
        .windows(6)
        .rposition(|w| w == b"\nxref\n")
        .map(|i| i + 1)
    else {
        return pdf;
    };
    let Some(trailer_rel) = pdf[xref_pos..].windows(8).position(|w| w == b"trailer\n") else {
        return pdf;
    };
    let trailer_pos = xref_pos + trailer_rel;
    let Some(startxref_rel) = pdf[trailer_pos..]
        .windows(10)
        .position(|w| w == b"startxref\n")
    else {
        return pdf;
    };
    let trailer_dict = &pdf[trailer_pos..trailer_pos + startxref_rel];

    // Scan `<id> 0 obj\n` positions in the body.
    let body = &pdf[..xref_pos];
    let mut offsets: Vec<(usize, usize)> = Vec::new();
    let mut i = 0usize;
    while i < body.len() {
        let line_start = i;
        let line_end = body[i..]
            .iter()
            .position(|&b| b == b'\n')
            .map_or(body.len(), |d| i + d);
        let line = &body[line_start..line_end];
        if line.ends_with(b" 0 obj") {
            if let Ok(s) = std::str::from_utf8(&line[..line.len() - 6]) {
                if let Ok(id) = s.parse::<usize>() {
                    offsets.push((id, line_start));
                }
            }
        }
        i = line_end + 1;
    }
    if offsets.is_empty() {
        return pdf;
    }
    let max_id = offsets.iter().map(|&(id, _)| id).max().unwrap_or(0);
    let mut table = vec![0usize; max_id + 1];
    for (id, off) in offsets {
        table[id] = off;
    }

    let mut rebuilt = Vec::with_capacity(pdf.len() + 64);
    rebuilt.extend_from_slice(body);
    let new_xref_pos = rebuilt.len();
    rebuilt.extend_from_slice(format!("xref\n0 {}\n0000000000 65535 f \n", max_id + 1).as_bytes());
    for &off in table.iter().skip(1) {
        rebuilt.extend_from_slice(format!("{off:010} 00000 n \n").as_bytes());
    }
    rebuilt.extend_from_slice(trailer_dict);
    rebuilt.extend_from_slice(format!("startxref\n{new_xref_pos}\n%%EOF\n").as_bytes());
    rebuilt
}

/// Rewrites `cm /ImN Do Q` matrices on clipped cropped pictures so `a:srcRect` crops render
/// accurately inside the picture frame in `%PDF-1.7` exports.
fn apply_cropped_picture_ctms(pdf: Vec<u8>, deck: &RichSlideDeck) -> Vec<u8> {
    let (_, page_h) = deck.stage_dimensions_pt();
    let mut replacements: Vec<(String, String)> = Vec::new();
    for slide in &deck.slides {
        for el in &slide.elements {
            let SlideElement::Image { id, rect, .. } = el else {
                continue;
            };
            let Some(crop) = slide.ext.fx_of(id).and_then(|f| f.crop) else {
                continue;
            };
            let l = f64::from(crop.left) / 100_000.0;
            let t = f64::from(crop.top) / 100_000.0;
            let r = f64::from(crop.right) / 100_000.0;
            let b = f64::from(crop.bottom) / 100_000.0;
            let vis_w = (1.0 - l - r).max(0.01);
            let vis_h = (1.0 - t - b).max(0.01);
            let pdf_x = rect.x;
            let pdf_y = page_h - rect.y - rect.h;
            let full_w = rect.w / vis_w;
            let full_h = rect.h / vis_h;
            let draw_x = pdf_x - full_w * l;
            let draw_y = pdf_y - full_h * b;

            let old_prefix = format!(
                "{:.4} 0.0000 0.0000 {:.4} {:.4} {:.4} cm ",
                rect.w, rect.h, pdf_x, pdf_y
            );
            let new_prefix = format!(
                "{:.2} {:.2} {:.2} {:.2} re W n {:.2} 0 0 {:.2} {:.2} {:.2} cm ",
                pdf_x, pdf_y, rect.w, rect.h, full_w, full_h, draw_x, draw_y
            );
            replacements.push((old_prefix, new_prefix));
        }
    }
    if replacements.is_empty() {
        return pdf;
    }

    let mut cur = pdf;
    let mut changed = false;
    for (old_pat, new_pat) in replacements {
        let old_b = old_pat.as_bytes();
        let new_b = new_pat.as_bytes();
        if let Some(pos) = cur.windows(old_b.len()).position(|w| w == old_b) {
            // Update enclosing content stream `/Length <n>` header before splicing.
            let mut next = Vec::with_capacity(cur.len() + new_b.len());
            next.extend_from_slice(&cur[..pos]);
            next.extend_from_slice(new_b);
            next.extend_from_slice(&cur[pos + old_b.len()..]);
            cur = update_stream_lengths(next);
            changed = true;
        }
    }
    if changed {
        rebuild_pdf_xref(cur)
    } else {
        cur
    }
}

/// Recomputes `/Length <n>` on uncompressed content streams (`<< /Length N >>\nstream\n...\nendstream`).
fn update_stream_lengths(pdf: Vec<u8>) -> Vec<u8> {
    let mut out = Vec::with_capacity(pdf.len() + 32);
    let mut pos = 0usize;
    let needle = b"<< /Length ";
    while pos < pdf.len() {
        let Some(rel) = pdf[pos..].windows(needle.len()).position(|w| w == needle) else {
            out.extend_from_slice(&pdf[pos..]);
            break;
        };
        let hit = pos + rel;
        let after_len = hit + needle.len();
        let digits_end = pdf[after_len..]
            .iter()
            .position(|b| !b.is_ascii_digit())
            .map_or(pdf.len(), |d| after_len + d);
        if pdf[digits_end..].starts_with(b" >>\nstream\n") {
            let stream_start = digits_end + b" >>\nstream\n".len();
            if let Some(end_rel) = pdf[stream_start..]
                .windows(10)
                .position(|w| w == b"\nendstream")
            {
                let stream_len = end_rel;
                out.extend_from_slice(&pdf[pos..after_len]);
                out.extend_from_slice(stream_len.to_string().as_bytes());
                out.extend_from_slice(&pdf[digits_end..stream_start + end_rel + 10]);
                pos = stream_start + end_rel + 10;
                continue;
            }
        }
        out.extend_from_slice(&pdf[pos..after_len]);
        pos = after_len;
    }
    out
}

/// Rasterizes the first slide of a `.pptx`/`.ppsx`/`.odp`/`.ppt` file to PNG bytes via `pptx5`
/// with isolated host fonts and PD-262 limits.
pub fn render_slide_first_png(
    bytes: &[u8],
    dpi: f64,
    regular_ttf: Option<&[u8]>,
) -> Result<Vec<u8>, ConsorsOfficeError> {
    let open_opts = open_options_with_extra_font(regular_ttf);
    let sess = if pptx5::engine::is_legacy_ppt_bytes(bytes) {
        PresentationSession::open_ppt_with_options(bytes, &open_opts).map_err(map_engine_error)?
    } else if pptx5::engine::is_odp_bytes(bytes) {
        PresentationSession::open_odp_with_options(bytes, &open_opts).map_err(map_engine_error)?
    } else {
        let _ = consorsoffice_pptx5_open_options();
        PresentationSession::open_with_options(bytes, &open_opts).map_err(map_engine_error)?
    };
    if sess.slide_count() == 0 {
        return Err(ConsorsOfficeError::CorruptedContainer(
            "프레젠테이션에 그릴 슬라이드가 없습니다.".to_string(),
        ));
    }
    sess.render_slide_png(0, dpi.clamp(24.0, 300.0))
        .map_err(map_engine_error)
}
