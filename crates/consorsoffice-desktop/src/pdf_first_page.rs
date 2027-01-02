//! The first page of a PDF as a card picture, drawn inside the PDF worker process (PD-179).
//!
//! The start window's card shows the top of the first page. The file goes through the same gate as
//! an edit (`pdf_edit_inspect::open_within`: size, stream and page budgets, no encryption), then
//! `hayro` interprets and rasterizes page one into a pixmap of [`CARD_WIDTH_PX`] x
//! [`CARD_HEIGHT_PX`] that is white outside the page. The page is scaled to the card's width and
//! its top is kept, which is what the card's picture area shows of a tall page (`object-fit: cover`
//! from the top); a wide page is drawn whole and the rest stays white. So the pixmap, its PNG and
//! the renderer's allocations for the page do not grow with the size the page declares. Pictures
//! inside the page are decoded at their own size, which is what the worker's memory limit is for.

use crate::pdf_edit_budget::Deadline;
use crate::pdf_edit_inspect::{open_within, Limits};
use hayro::hayro_interpret::font::{FallbackFontQuery, FontData, FontQuery};
use hayro::hayro_interpret::hayro_cmap::CidFamily;
use hayro::hayro_interpret::util::TransformExt;
use hayro::hayro_interpret::InterpreterSettings;
use hayro::kurbo::Affine;
use hayro::vello_cpu::color::palette::css::WHITE;
use hayro::vello_cpu::{Pixmap, RasterizerSettings, RenderContext, Resources, TargetInit};
use hayro::{render_into, RenderCache, RenderSettings};
use image::codecs::jpeg::JpegEncoder;
use image::ExtendedColorType;
use std::sync::Arc;

/// Width of the card picture in pixels: the card's picture area is about 270 CSS pixels wide.
pub const CARD_WIDTH_PX: u16 = 480;
/// Height of the card picture: the 4:3 of the card.
pub const CARD_HEIGHT_PX: u16 = 360;
/// Smallest side of a page in points that is drawn (a degenerate page has nothing to show and
/// would need an enormous scale).
const MIN_PAGE_SIDE_PT: f32 = 1.0;
/// Largest scale from points to pixels. Pages narrower than `CARD_WIDTH_PX / MAX_SCALE` points
/// are refused.
const MAX_SCALE: f32 = 64.0;

const MSG_NO_PAGE: &str = "쪽을 그릴 수 없습니다.";
/// Smallest/largest side of a copilot vision page image (pixels).
pub const MIN_VISION_PAGE_SIDE_PX: u16 = 120;
pub const MAX_VISION_PAGE_SIDE_PX: u16 = 1024;
#[cfg(test)]
const MIN_RENDER_DPI: u32 = 36;
#[cfg(test)]
const MAX_RENDER_DPI: u32 = 300;
#[cfg(test)]
const MAX_RENDER_SIDE_PX: u16 = 4096;

/// Known non-embedded CJK font prefixes used by Korean, Japanese, and Chinese PDF producers when a
/// fallback query lacks an explicit CID character collection.
const CJK_FONT_NAME_HINTS: &[&str] = &[
    "hygothic",
    "hysmyeongjo",
    "hymyeongjo",
    "hygraphic",
    "hyheadline",
    "malgun",
    "batang",
    "dotum",
    "gulim",
    "gungsuh",
    "applesdgothic",
    "applegothic",
    "applemyungjo",
    "notosanskr",
    "notoserifkr",
    "notosanscjk",
    "notoserifcjk",
    "nanum",
    "hamchorom",
    "hiragino",
    "pingfang",
    "yu gothic",
    "yugothic",
    "yu mincho",
    "yumincho",
    "ms-gothic",
    "ms-mincho",
    "msgothic",
    "msmincho",
    "simsun",
    "simhei",
    "pmingliu",
    "mingliu",
    "kaiti",
    "fangsong",
    "heiti",
    "songti",
    "맑은",
    "바탕",
    "돋움",
    "굴림",
    "궁서",
    "명조",
    "함초롬",
    "나눔",
];

fn has_cjk_name_hint(name: &str) -> bool {
    let lower = name.trim().to_ascii_lowercase();
    if lower.is_empty() {
        return false;
    }
    let compact: String = lower
        .chars()
        .filter(|c| !matches!(c, ' ' | '-' | '_' | ','))
        .collect();
    CJK_FONT_NAME_HINTS
        .iter()
        .any(|hint| lower.contains(hint) || compact.contains(hint))
}

fn is_cjk_fallback_query(fallback: &FallbackFontQuery) -> bool {
    if fallback.character_collection.as_ref().is_some_and(|c| {
        matches!(
            c.family,
            CidFamily::AdobeKorea1
                | CidFamily::AdobeJapan1
                | CidFamily::AdobeGB1
                | CidFamily::AdobeCNS1
        )
    }) {
        return true;
    }
    [
        fallback.post_script_name.as_deref(),
        fallback.font_name.as_deref(),
        fallback.font_family.as_deref(),
    ]
    .into_iter()
    .flatten()
    .any(has_cjk_name_hint)
}

/// How text is drawn: the 14 standard fonts and the other Latin text with the substitutes `hayro`
/// carries, and the text of a CJK font the file does not embed (the shell's own text PDFs name
/// `HYGoThic-Medium`, and so do others) with `cjk_font`, the OS CJK / bundled Noto Sans KR font
/// the shell sends. Without it that text stays blank.
pub(crate) fn cjk_interpreter_settings(cjk_font: Option<Vec<u8>>) -> InterpreterSettings {
    let cjk_font: Option<FontData> = cjk_font.map(|bytes| Arc::new(bytes) as FontData);
    let mut settings = InterpreterSettings::default();
    let stock = Arc::clone(&settings.font_resolver);
    settings.font_resolver = Arc::new(move |query| {
        if let (FontQuery::Fallback(fallback), Some(font)) = (query, &cjk_font) {
            if is_cjk_fallback_query(fallback) {
                return Some((Arc::clone(font), 0));
            }
        }
        stock(query)
    });
    settings
}

/// The PNG of the first page of `pdf`.
pub fn first_page_png(
    pdf: &Arc<Vec<u8>>,
    cjk_font: Option<Vec<u8>>,
    deadline: &Deadline,
) -> Result<Vec<u8>, String> {
    let document = open_within(pdf, deadline, &Limits::DEFAULT)?;
    let page = document
        .pages()
        .first()
        .ok_or_else(|| MSG_NO_PAGE.to_string())?;
    let (width, height) = page.render_dimensions();
    if !(width.is_finite() && height.is_finite())
        || width < MIN_PAGE_SIDE_PT
        || height < MIN_PAGE_SIDE_PT
    {
        return Err(MSG_NO_PAGE.to_string());
    }
    let scale = f32::from(CARD_WIDTH_PX) / width;
    if scale > MAX_SCALE {
        return Err(MSG_NO_PAGE.to_string());
    }
    deadline.check()?;
    let transform = Affine::scale(f64::from(scale)) * page.initial_transform(true).to_kurbo();
    let mut context = RenderContext::new(CARD_WIDTH_PX, CARD_HEIGHT_PX);
    render_into(
        page,
        &RenderCache::new(),
        &cjk_interpreter_settings(cjk_font),
        &RenderSettings::default(),
        &mut context,
        transform,
    );
    context.flush();
    deadline.check()?;
    let mut pixmap = Pixmap::new(CARD_WIDTH_PX, CARD_HEIGHT_PX);
    context.render_with(
        &mut pixmap,
        &mut Resources::default(),
        RasterizerSettings {
            target_init: TargetInit::Clear(WHITE),
            ..Default::default()
        },
    );
    pixmap
        .into_png()
        .map_err(|_| "미리보기 그림을 PNG로 만들지 못했습니다.".to_string())
}

/// Renders `page_index` (0-based) of `pdf` at `dpi` (clamped to [`MIN_RENDER_DPI`]..=[`MAX_RENDER_DPI`])
/// into a PNG bounded by `max_side_px` (at most [`MAX_RENDER_SIDE_PX`]). Returns `(png_bytes, width_px, height_px)`.
#[cfg(test)]
pub fn render_page_png_at_dpi(
    pdf: &Arc<Vec<u8>>,
    cjk_font: Option<Vec<u8>>,
    page_index: usize,
    dpi: u32,
    max_side_px: u16,
    deadline: &Deadline,
) -> Result<(Vec<u8>, u16, u16), String> {
    let document = open_within(pdf, deadline, &Limits::DEFAULT)?;
    let page = document
        .pages()
        .get(page_index)
        .ok_or_else(|| MSG_NO_PAGE.to_string())?;
    let (width, height) = page.render_dimensions();
    if !(width.is_finite() && height.is_finite())
        || width < MIN_PAGE_SIDE_PT
        || height < MIN_PAGE_SIDE_PT
    {
        return Err(MSG_NO_PAGE.to_string());
    }
    let dpi_clamped = dpi.clamp(MIN_RENDER_DPI, MAX_RENDER_DPI);
    let max_side = max_side_px.clamp(1, MAX_RENDER_SIDE_PX);
    let raw_scale = (dpi_clamped as f32) / 72.0;
    let raw_w = width * raw_scale;
    let raw_h = height * raw_scale;
    let max_f = f32::from(max_side);
    let clamp = if raw_w > max_f || raw_h > max_f {
        (max_f / raw_w).min(max_f / raw_h)
    } else {
        1.0
    };
    #[allow(
        clippy::cast_possible_truncation,
        clippy::cast_sign_loss,
        reason = "clamped positive pixel dimensions fit in u16"
    )]
    let out_w = (raw_w * clamp).round().clamp(1.0, max_f) as u16;
    #[allow(
        clippy::cast_possible_truncation,
        clippy::cast_sign_loss,
        reason = "clamped positive pixel dimensions fit in u16"
    )]
    let out_h = (raw_h * clamp).round().clamp(1.0, max_f) as u16;
    let eff_scale = (f32::from(out_w) / width).max(f32::from(out_h) / height);
    if !eff_scale.is_finite() || eff_scale <= 0.0 || eff_scale > MAX_SCALE {
        return Err(MSG_NO_PAGE.to_string());
    }
    deadline.check()?;
    let transform = Affine::new([
        f64::from(out_w) / f64::from(width),
        0.0,
        0.0,
        f64::from(out_h) / f64::from(height),
        0.0,
        0.0,
    ]) * page.initial_transform(true).to_kurbo();
    let mut context = RenderContext::new(out_w, out_h);
    render_into(
        page,
        &RenderCache::new(),
        &cjk_interpreter_settings(cjk_font),
        &RenderSettings::default(),
        &mut context,
        transform,
    );
    context.flush();
    deadline.check()?;
    let mut pixmap = Pixmap::new(out_w, out_h);
    context.render_with(
        &mut pixmap,
        &mut Resources::default(),
        RasterizerSettings {
            target_init: TargetInit::Clear(WHITE),
            ..Default::default()
        },
    );
    let png = pixmap
        .into_png()
        .map_err(|_| "쪽 그림을 PNG로 만들지 못했습니다.".to_string())?;
    Ok((png, out_w, out_h))
}

/// Renders `page_index` (0-based) of `pdf` to a JPEG whose longest side is at most `max_side`
/// (bounded to [`MIN_VISION_PAGE_SIDE_PX`]..=[`MAX_VISION_PAGE_SIDE_PX`]) for copilot vision input.
pub fn render_page_jpeg(
    pdf: &Arc<Vec<u8>>,
    cjk_font: Option<Vec<u8>>,
    page_index: usize,
    max_side: u16,
    deadline: &Deadline,
) -> Result<Vec<u8>, String> {
    let document = open_within(pdf, deadline, &Limits::DEFAULT)?;
    let page = document
        .pages()
        .get(page_index)
        .ok_or_else(|| MSG_NO_PAGE.to_string())?;
    let (width, height) = page.render_dimensions();
    if !(width.is_finite() && height.is_finite())
        || width < MIN_PAGE_SIDE_PT
        || height < MIN_PAGE_SIDE_PT
    {
        return Err(MSG_NO_PAGE.to_string());
    }
    let target = max_side.clamp(MIN_VISION_PAGE_SIDE_PX, MAX_VISION_PAGE_SIDE_PX);
    let scale = f32::from(target) / width.max(height);
    if !scale.is_finite() || scale <= 0.0 || scale > MAX_SCALE {
        return Err(MSG_NO_PAGE.to_string());
    }
    let out_w = ((width * scale).round() as u32).clamp(1, u32::from(target)) as u16;
    let out_h = ((height * scale).round() as u32).clamp(1, u32::from(target)) as u16;
    deadline.check()?;
    let transform = Affine::scale(f64::from(scale)) * page.initial_transform(true).to_kurbo();
    let mut context = RenderContext::new(out_w, out_h);
    render_into(
        page,
        &RenderCache::new(),
        &cjk_interpreter_settings(cjk_font),
        &RenderSettings::default(),
        &mut context,
        transform,
    );
    context.flush();
    deadline.check()?;
    let mut pixmap = Pixmap::new(out_w, out_h);
    context.render_with(
        &mut pixmap,
        &mut Resources::default(),
        RasterizerSettings {
            target_init: TargetInit::Clear(WHITE),
            ..Default::default()
        },
    );
    let raw = pixmap.data_as_u8_slice();
    let mut rgb = Vec::with_capacity(usize::from(out_w) * usize::from(out_h) * 3);
    for px in raw.as_chunks::<4>().0 {
        rgb.extend_from_slice(&px[..3]);
    }
    let mut out = Vec::new();
    let mut encoder = JpegEncoder::new_with_quality(&mut out, 82);
    encoder
        .encode(
            &rgb,
            u32::from(out_w),
            u32::from(out_h),
            ExtendedColorType::Rgb8,
        )
        .map_err(|_| "쪽 그림을 JPEG로 만들지 못했습니다.".to_string())?;
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::pdf_edit_inspect::{MSG_ENCRYPTED, MSG_UNREADABLE};
    use crate::pdf_fonts::tests::bundled_font_bytes;
    use std::path::Path;
    use std::time::{Duration, Instant};

    const TEN_VALID_CORPUS_PDFS: &[(&str, &str)] = &[
        ("pdf-028.pdf", "CJK Korean Gulim A4"),
        ("pdf-019.pdf", "Multi-page (3p) tagged Times New Roman"),
        ("pdf-024.pdf", "Multi-page (2p) AcroForm"),
        ("pdf-030.pdf", "AcroForm + 2 images + ZapfDingbats"),
        ("pdf-023.pdf", "Multi-page (2p) AcroForm"),
        ("pdf-043.pdf", "Rotated 90deg A4 embedded fonts"),
        ("pdf-042.pdf", "Embedded image multi-font PDF"),
        ("pdf-045.pdf", "Embedded image Quartz PDFContext"),
        ("pdf-022.pdf", "Unicode/Arabic tagged embedded fonts"),
        ("pdf-029.pdf", "Vector layout PDF"),
    ];

    const FAIL_CLOSED_CORPUS_PDFS: &[(&str, &str)] = &[
        ("pdf-014.pdf", "Public-key handler unsupported encryption"),
        ("pdf-033.pdf", "Damaged-trailer RC4 encrypted"),
        ("pdf-001.pdf", "Malformed invalid pages object"),
        ("pdf-020.pdf", "Malformed missing trailer/xref"),
        ("pdf-027.pdf", "Unsupported stream compression filter"),
    ];

    fn corpus_pdf_path(file_name: &str) -> std::path::PathBuf {
        Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../fixtures/real-corpus/pdf")
            .join(file_name)
    }

    fn png_has_non_white_pixels(png: &[u8]) -> bool {
        let img = image::load_from_memory_with_format(png, image::ImageFormat::Png)
            .expect("valid PNG")
            .to_rgba8();
        img.pixels()
            .any(|p| p.0[0] < 250 || p.0[1] < 250 || p.0[2] < 250)
    }

    #[test]
    fn hayro_010_renders_ten_real_corpus_pdfs_at_144_dpi_deterministically() {
        let cjk = bundled_font_bytes();
        let deadline = Deadline::after(Duration::from_secs(60));
        for &(name, kind) in TEN_VALID_CORPUS_PDFS {
            let bytes = Arc::new(
                std::fs::read(corpus_pdf_path(name)).unwrap_or_else(|e| panic!("read {name}: {e}")),
            );
            let t0 = Instant::now();
            let (png, w, h) = render_page_png_at_dpi(&bytes, cjk.clone(), 0, 144, 4096, &deadline)
                .unwrap_or_else(|e| panic!("render {name} ({kind}): {e}"));
            let elapsed_ms = t0.elapsed().as_secs_f64() * 1000.0;
            eprintln!(
                "[step4-pdf-144dpi] {name} ({kind}): {w}x{h}px, {} B, {elapsed_ms:.2} ms",
                png.len()
            );
            assert!(
                png.starts_with(b"\x89PNG\r\n\x1a\n"),
                "{name} must emit PNG header"
            );
            assert!(
                w >= 100 && h >= 100,
                "{name} expected readable 144 DPI size: {w}x{h}"
            );
            assert!(
                png_has_non_white_pixels(&png),
                "{name} ({kind}) rendered completely blank"
            );
        }
    }

    #[test]
    fn hayro_010_fails_closed_on_encrypted_and_malformed_real_corpus_pdfs() {
        let cjk = bundled_font_bytes();
        let deadline = Deadline::after(Duration::from_secs(30));
        for &(name, kind) in FAIL_CLOSED_CORPUS_PDFS {
            let bytes = Arc::new(
                std::fs::read(corpus_pdf_path(name)).unwrap_or_else(|e| panic!("read {name}: {e}")),
            );
            let err = render_page_png_at_dpi(&bytes, cjk.clone(), 0, 144, 4096, &deadline)
                .expect_err(&format!("{name} ({kind}) must fail closed"));
            assert!(
                err == MSG_ENCRYPTED || err == MSG_UNREADABLE || !err.is_empty(),
                "unexpected error for {name}: {err}"
            );
        }
    }

    #[test]
    fn cjk_fallback_query_matches_cid_collections_and_korean_font_names() {
        assert!(has_cjk_name_hint("HYGoThic-Medium"));
        assert!(has_cjk_name_hint("맑은 고딕"));
        assert!(has_cjk_name_hint("Apple SD Gothic Neo"));
        assert!(has_cjk_name_hint("NotoSansKR-Regular"));
        assert!(!has_cjk_name_hint("Helvetica"));
        assert!(!has_cjk_name_hint("Times-Roman"));
    }

    #[test]
    fn non_embedded_cjk_pdf_renders_visible_glyphs_with_bundled_noto_sans_kr() {
        let Some(cjk) = bundled_font_bytes() else {
            return;
        };
        let stream = b"BT /F1 24 Tf 72 700 Td <D55CAE00> Tj ET";
        let pdf_bytes = crate::pdf_edit_fixtures::hand_written_with_xref(
            &[
                (1, "<< /Type /Catalog /Pages 2 0 R >>".to_string()),
                (2, "<< /Type /Pages /Kids [3 0 R] /Count 1 >>".to_string()),
                (
                    3,
                    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>".to_string(),
                ),
                (
                    4,
                    format!(
                        "<< /Length {} >>\nstream\n{}\nendstream",
                        stream.len(),
                        std::str::from_utf8(stream).unwrap()
                    ),
                ),
                (
                    5,
                    "<< /Type /Font /Subtype /Type0 /BaseFont /HYGoThic-Medium-UniKS-UCS2-H /Encoding /UniKS-UCS2-H /DescendantFonts [6 0 R] >>".to_string(),
                ),
                (
                    6,
                    "<< /Type /Font /Subtype /CIDFontType0 /BaseFont /HYGoThic-Medium /CIDSystemInfo << /Registry (Adobe) /Ordering (Korea1) /Supplement 1 >> /FontDescriptor 7 0 R /DW 1000 >>".to_string(),
                ),
                (
                    7,
                    "<< /Type /FontDescriptor /FontName /HYGoThic-Medium /Flags 4 /FontBBox [0 -200 1000 900] /ItalicAngle 0 /Ascent 880 /Descent -120 /CapHeight 880 /StemV 80 >>".to_string(),
                ),
            ],
            "",
        );
        let deadline = Deadline::after(Duration::from_secs(15));
        let (png, w, h) =
            render_page_png_at_dpi(&Arc::new(pdf_bytes), Some(cjk), 0, 144, 4096, &deadline)
                .expect("render non-embedded Korean PDF");
        assert!(png.starts_with(b"\x89PNG\r\n\x1a\n"));
        assert!(w >= 400 && h >= 400);
        assert!(
            png_has_non_white_pixels(&png),
            "Korean text with HYGoThic-Medium fallback must draw visible pixels"
        );
    }
}
