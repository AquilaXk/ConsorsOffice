//! `hwp2x` layout, SVG, PNG, and PDF 1.7 rendering helpers with isolated host font injection.

use std::collections::HashMap;
use std::sync::OnceLock;

use hwp2x::model::{HeadingKind, Run};
use hwp2x::{
    layout_document_to_paint_document, render_paint_document_to_pdf_with_fonts,
    render_paint_document_to_pngs, render_paint_document_to_svg,
    render_paint_document_to_svg_with_options, render_paint_page_to_png_with_options, Document,
    FontCategory, FontEnvironment, PaintDocument, PdfRenderOptions, RenderProfile, SharedFontDb,
    SvgRenderOptions,
};

use super::{infer_hwp_format, map_hwp2x_error, parse_hwp_bytes_with_limits, render_parse_limits};
use crate::{ConsorsOfficeError, FormatDetector, ZipArchiveCodec};

/// Maximum rasterized PNG pixel count per page (16 Mpixel = 4096 x 4096).
pub const MAX_HWP_PNG_PIXELS: u64 = 16_777_216;

static HOST_HWP_FONT_DB: OnceLock<SharedFontDb> = OnceLock::new();

fn host_font_db() -> SharedFontDb {
    HOST_HWP_FONT_DB.get_or_init(SharedFontDb::new).clone()
}

/// Registers bundled/host TrueType or OpenType font bytes into the isolated `hwp2x` [`SharedFontDb`]
/// so layout and PDF rendering never probe the system filesystem implicitly.
pub fn register_host_hwp_font(family: &str, bold: bool, italic: bool, sfnt_bytes: &[u8]) {
    if sfnt_bytes.len() < 12 {
        return;
    }
    let db = host_font_db();
    let _ = db.register_font_bytes(family, bold, italic, sfnt_bytes.to_vec());
    for category in [
        FontCategory::CjkSerif,
        FontCategory::CjkSans,
        FontCategory::LatinSerif,
        FontCategory::LatinSans,
        FontCategory::Monospace,
    ] {
        if db.lookup_category(category, bold, italic).is_none() {
            let _ = db.register_category_bytes(category, bold, italic, sfnt_bytes.to_vec(), 0);
        }
    }
}

/// Returns an isolated [`FontEnvironment`] backed by the registered host [`SharedFontDb`].
pub fn host_hwp_font_env() -> FontEnvironment {
    FontEnvironment::isolated().with_shared_font_db(host_font_db())
}

/// Builds an isolated [`FontEnvironment`] populated with `ttf_bytes` across all font categories.
pub fn font_env_with_ttf(ttf_bytes: &[u8]) -> FontEnvironment {
    let db = SharedFontDb::new();
    let _ = db.register_font_bytes("Noto Sans KR", false, false, ttf_bytes.to_vec());
    let _ = db.register_font_bytes("함초롬바탕", false, false, ttf_bytes.to_vec());
    let _ = db.register_font_bytes("맑은 고딕", false, false, ttf_bytes.to_vec());
    for category in [
        FontCategory::CjkSerif,
        FontCategory::CjkSans,
        FontCategory::LatinSerif,
        FontCategory::LatinSans,
        FontCategory::Monospace,
    ] {
        let _ = db.register_category_bytes(category, false, false, ttf_bytes.to_vec(), 0);
    }
    FontEnvironment::isolated().with_shared_font_db(db)
}

/// Replaces `<hp:ctrl><hp:autoNum ... numType="PAGE|TOTAL_PAGE">...</hp:autoNum></hp:ctrl>`
/// inside HWPX section XML with `<hp:t>{PAGE}</hp:t>` / `<hp:t>{NUMPAGES}</hp:t>` tokens so
/// `hwp2x`'s header/footer pagination pass resolves dynamic page numbers on every page.
fn rewrite_hwpx_autonum_tokens(xml: &str) -> Option<String> {
    if !xml.contains("autoNum")
        || (!xml.contains("numType=\"PAGE\"") && !xml.contains("numType=\"TOTAL_PAGE\""))
    {
        return None;
    }
    let mut out = String::with_capacity(xml.len());
    let mut rest = xml;
    let mut changed = false;
    while let Some(ctrl_start) = rest.find("<hp:ctrl><hp:autoNum") {
        out.push_str(&rest[..ctrl_start]);
        let after = &rest[ctrl_start..];
        let Some(ctrl_end_rel) = after.find("</hp:ctrl>") else {
            out.push_str(after);
            return changed.then_some(out);
        };
        let block = &after[..ctrl_end_rel + "</hp:ctrl>".len()];
        if block.contains("numType=\"TOTAL_PAGE\"") {
            out.push_str("<hp:t>{NUMPAGES}</hp:t>");
            changed = true;
        } else if block.contains("numType=\"PAGE\"") {
            out.push_str("<hp:t>{PAGE}</hp:t>");
            changed = true;
        } else {
            out.push_str(block);
        }
        rest = &after[ctrl_end_rel + "</hp:ctrl>".len()..];
    }
    out.push_str(rest);
    changed.then_some(out)
}

/// Returns HWPX bytes with header/footer `autoNum` page tokens normalized for `hwp2x` layout,
/// or `None` when no rewrite is needed.
fn prepare_hwpx_for_layout(bytes: &[u8]) -> Option<Vec<u8>> {
    if !bytes.starts_with(&FormatDetector::ZIP_MAGIC) {
        return None;
    }
    let limits = render_parse_limits();
    let policy = crate::ZipSecurityPolicy {
        max_entries: limits.max_entries,
        max_single_entry_uncompressed_bytes: limits.max_entry_bytes as u64,
        max_total_uncompressed_bytes: limits.max_total_uncompressed_bytes as u64,
        max_compression_ratio: f64::INFINITY,
        binary_budget: None,
    };
    let entries = ZipArchiveCodec::unpack(bytes, &policy).ok()?;
    let mut changed = false;
    let mut rebuilt = Vec::with_capacity(entries.len());
    for entry in entries {
        let lower = entry.path.to_ascii_lowercase();
        if lower.starts_with("contents/section") && lower.ends_with(".xml") {
            if let Ok(xml) = std::str::from_utf8(&entry.data) {
                if let Some(updated) = rewrite_hwpx_autonum_tokens(xml) {
                    changed = true;
                    rebuilt.push((entry.path, updated.into_bytes()));
                    continue;
                }
            }
        }
        rebuilt.push((entry.path, entry.data));
    }
    if !changed {
        return None;
    }
    ZipArchiveCodec::pack(&rebuilt).ok()
}

/// Prepares parsed [`Document`] paragraph list markers for `hwp2x` Paint IR v2 layout
/// (prepends bullet/number list prefixes that `hwp2x`'s Paint IR v2 path otherwise omits).
fn normalize_doc_for_layout(doc: &mut Document) {
    let para_shapes = doc.doc_info.para_shapes.clone();
    let bullets = doc.doc_info.bullets.clone();
    let numberings = doc.doc_info.numberings.clone();
    let mut counters: HashMap<u16, [u32; 8]> = HashMap::new();

    for section in &mut doc.sections {
        for para in &mut section.paragraphs {
            let Some(ps) = para_shapes
                .iter()
                .find(|s| s.id == para.para_shape_id)
                .or_else(|| para_shapes.get(usize::from(para.para_shape_id)))
            else {
                continue;
            };
            let prefix = match ps.heading_kind {
                HeadingKind::Bullet => {
                    let glyph = bullets
                        .iter()
                        .find(|b| b.id == ps.heading_id)
                        .or_else(|| bullets.first())
                        .map(|b| b.glyph)
                        .unwrap_or('•');
                    Some(format!("{glyph} "))
                }
                HeadingKind::Number => {
                    let lvl = usize::from(ps.heading_level).min(7);
                    let entry = counters.entry(ps.heading_id).or_insert([0; 8]);
                    entry[lvl] = entry[lvl].saturating_add(1);
                    for deeper in entry.iter_mut().skip(lvl + 1) {
                        *deeper = 0;
                    }
                    let fmt = numberings
                        .iter()
                        .find(|n| n.id == ps.heading_id)
                        .or_else(|| numberings.first())
                        .and_then(|n| n.formats.get(lvl))
                        .map(String::as_str)
                        .unwrap_or("^1.");
                    let mut rendered = fmt.to_string();
                    for (k, &cnt) in entry.iter().enumerate().take(lvl + 1) {
                        let placeholder = format!("^{}", k + 1);
                        rendered = rendered.replace(&placeholder, &cnt.max(1).to_string());
                    }
                    if !rendered.ends_with(' ') {
                        rendered.push(' ');
                    }
                    Some(rendered)
                }
                HeadingKind::None | HeadingKind::Outline => None,
            };
            if let Some(prefix) = prefix {
                let cs_id = para.runs.first().map(|r| r.char_shape_id).unwrap_or(0);
                para.runs.insert(0, Run::text(cs_id, prefix));
            }
        }
    }
}

fn ensure_white_page_background(svg: &mut String) {
    if svg.contains("fill=\"#ffffff\"") || svg.contains("fill=\"#FFFFFF\"") {
        return;
    }
    let Some(svg_start) = svg.find("<svg") else {
        return;
    };
    let Some(svg_end_rel) = svg[svg_start..].find('>') else {
        return;
    };
    let tag = &svg[svg_start..svg_start + svg_end_rel];
    let extract = |name: &str| -> Option<String> {
        let key = format!(" {name}=\"");
        let from = tag.find(&key)? + key.len();
        let len = tag[from..].find('"')?;
        Some(tag[from..from + len].to_string())
    };
    let (Some(w), Some(h)) = (extract("width"), extract("height")) else {
        return;
    };
    let insert_at = svg
        .find("  <g data-plane=\"master-background\"")
        .or_else(|| svg.find("<g data-plane="))
        .unwrap_or(svg_start + svg_end_rel + 1);
    let rect = format!("  <rect x=\"0\" y=\"0\" width=\"{w}\" height=\"{h}\" fill=\"#ffffff\"/>\n");
    svg.insert_str(insert_at, &rect);
}

/// Parses and lays out HWP 5.0 / HWPX bytes into a Paint IR v2 [`PaintDocument`].
pub fn layout_hwp_bytes(
    bytes: &[u8],
    profile: RenderProfile,
) -> Result<PaintDocument, ConsorsOfficeError> {
    let rewritten = prepare_hwpx_for_layout(bytes);
    let effective = rewritten.as_deref().unwrap_or(bytes);
    let mut doc = parse_hwp_bytes_with_limits(effective, None, &render_parse_limits())?;
    normalize_doc_for_layout(&mut doc);
    Ok(layout_document_to_paint_document(&doc, profile))
}

/// Renders all pages of an HWP 5.0 / HWPX document to layered SVG strings.
pub fn render_hwp_to_svgs(
    bytes: &[u8],
    profile: RenderProfile,
) -> Result<Vec<String>, ConsorsOfficeError> {
    let paint = layout_hwp_bytes(bytes, profile)?;
    if paint.pages.is_empty() {
        return Err(ConsorsOfficeError::CorruptedContainer(
            "문서에 그릴 쪽이 없습니다.".to_string(),
        ));
    }
    let mut svgs = render_paint_document_to_svg(&paint);
    for svg in &mut svgs {
        ensure_white_page_background(svg);
    }
    Ok(svgs)
}

/// Renders a single page (`page_index`, 0-based) of a [`PaintDocument`] to SVG.
pub fn render_hwp_page_svg(
    paint: &PaintDocument,
    page_index: usize,
) -> Result<String, ConsorsOfficeError> {
    let page = paint.pages.get(page_index).ok_or_else(|| {
        ConsorsOfficeError::InvalidArgument(format!("유효하지 않은 쪽 번호입니다: {page_index}"))
    })?;
    let mut single = PaintDocument::new(paint.revision, paint.profile);
    single.pages.push(page.clone());
    single.resources = paint.resources.clone();
    let mut svgs = render_paint_document_to_svg_with_options(&single, &SvgRenderOptions::default());
    let mut svg = svgs.pop().ok_or_else(|| {
        ConsorsOfficeError::CorruptedContainer(format!("{}쪽을 그리지 못했습니다.", page_index + 1))
    })?;
    ensure_white_page_background(&mut svg);
    Ok(svg)
}

/// Renders all pages of an HWP 5.0 / HWPX document to anti-aliased RGBA PNG byte buffers at `dpi`.
pub fn render_hwp_to_pngs(bytes: &[u8], dpi: f32) -> Result<Vec<Vec<u8>>, ConsorsOfficeError> {
    let fmt = infer_hwp_format(bytes);
    let paint = layout_hwp_bytes(bytes, RenderProfile::Print)?;
    if paint.pages.is_empty() {
        return Err(ConsorsOfficeError::CorruptedContainer(
            "문서에 그릴 쪽이 없습니다.".to_string(),
        ));
    }
    render_paint_document_to_pngs(&paint, dpi).map_err(|err| map_hwp2x_error(err, fmt))
}

/// Renders the first page of an HWP 5.0 / HWPX document directly to PNG with a pixel budget cap.
pub fn render_hwp_first_page_png(
    bytes: &[u8],
    dpi: f32,
    max_pixels: u64,
) -> Result<Vec<u8>, ConsorsOfficeError> {
    let fmt = infer_hwp_format(bytes);
    let paint = layout_hwp_bytes(bytes, RenderProfile::Print)?;
    let first = paint.pages.first().ok_or_else(|| {
        ConsorsOfficeError::CorruptedContainer("문서에 그릴 쪽이 없습니다.".to_string())
    })?;
    render_paint_page_to_png_with_options(first, &paint.resources, dpi, max_pixels)
        .map_err(|err| map_hwp2x_error(err, fmt))
}

/// Renders an HWP 5.0 / HWPX document directly to PDF 1.7 bytes using `hwp2x` and an explicit
/// [`FontEnvironment`].
pub fn render_hwp_to_pdf(
    bytes: &[u8],
    options: &PdfRenderOptions,
    font_env: &FontEnvironment,
) -> Result<Vec<u8>, ConsorsOfficeError> {
    let fmt = infer_hwp_format(bytes);
    let paint = layout_hwp_bytes(bytes, RenderProfile::Print)?;
    if paint.pages.is_empty() {
        return Err(ConsorsOfficeError::CorruptedContainer(
            "문서에 그릴 쪽이 없습니다.".to_string(),
        ));
    }
    render_paint_document_to_pdf_with_fonts(&paint, options, font_env)
        .map_err(|err| map_hwp2x_error(err, fmt))
}

/// Renders an HWP 5.0 / HWPX document to PDF 1.7 bytes using the registered host [`FontEnvironment`].
pub fn render_hwp_to_pdf_default(bytes: &[u8]) -> Result<Vec<u8>, ConsorsOfficeError> {
    let opts = PdfRenderOptions {
        compress_streams: true,
        ..PdfRenderOptions::default()
    };
    render_hwp_to_pdf(bytes, &opts, &host_hwp_font_env())
}
