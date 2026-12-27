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

use super::{map_engine_error, open_options_with_extra_font, pptx};
use crate::rich_slide::{RichSlide, RichSlideDeck, SlideBox, SlideElement, SlideTextAlign};
use crate::{ConsorsOfficeError, DocumentFormat};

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
    export_pptx_to_pdf_with_layout(
        &pptx_bytes,
        Some(prepared.title.as_str()),
        opts.color_mode,
        SlidePdfLayout::Slides,
        false,
        None,
    )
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
    if crate::encrypted_container::is_ole2_offcrypto_encrypted(pptx_bytes) {
        return Err(ConsorsOfficeError::EncryptedDocumentUnsupported(
            DocumentFormat::Pptx,
        ));
    }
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

    sess.export_vector_pdf_with_options(&pdf_opts)
        .map_err(map_engine_error)
}

/// Rasterizes the first slide of a `.pptx`/`.ppsx`/`.odp`/`.ppt` file to PNG bytes via `pptx5`
/// with isolated host fonts and PD-262 limits.
pub fn render_slide_first_png(
    bytes: &[u8],
    dpi: f64,
    regular_ttf: Option<&[u8]>,
) -> Result<Vec<u8>, ConsorsOfficeError> {
    if crate::encrypted_container::is_ole2_offcrypto_encrypted(bytes) {
        return Err(ConsorsOfficeError::EncryptedDocumentUnsupported(
            DocumentFormat::Pptx,
        ));
    }
    let open_opts = open_options_with_extra_font(regular_ttf);
    let sess = if pptx5::engine::is_legacy_ppt_bytes(bytes) {
        PresentationSession::open_ppt_with_options(bytes, &open_opts).map_err(map_engine_error)?
    } else if pptx5::engine::is_odp_bytes(bytes) {
        super::odp::check_odp_encryption(bytes)?;
        PresentationSession::open_odp_with_options(bytes, &open_opts).map_err(map_engine_error)?
    } else {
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
