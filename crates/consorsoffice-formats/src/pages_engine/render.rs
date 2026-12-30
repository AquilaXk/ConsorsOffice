//! Direct `pgx2` PDF 1.7 export, page-1 PNG rasterization, and atomic `.pages/` directory save.

use std::path::Path;

use pgx2::{Editor, PdfExportConfig};
use pgx2_edit::EditorSession;
use pgx2_image::{encode_png_rgba, PhysicalDpi};
use pgx2_layout::Dpi;
use pgx2_model::PagesDocument;
use pgx2_raster::{render_page_scene_rgba, RasterConfig};

use crate::{ConsorsOfficeError, RichDocument};

use super::{
    consorsoffice_pgx2_budget, map_container_error, map_model_error, open_pages_package, pack_pages,
};

/// Exports raw `.pages` archive bytes (IWA or migrated Pages `'09`) directly to PDF 1.7 via
/// `pgx2-pdf`, injecting bundled Korean TrueType font bytes when provided.
pub fn export_pages_to_pdf(
    pages_bytes: &[u8],
    title: Option<&str>,
    regular_ttf: Option<&[u8]>,
    bold_ttf: Option<&[u8]>,
) -> Result<Vec<u8>, ConsorsOfficeError> {
    let (pkg, _) = open_pages_package(pages_bytes, None)?;
    let doc = PagesDocument::from_package(pkg).map_err(map_model_error)?;
    export_pages_doc_to_pdf(doc, title, regular_ttf, bold_ttf)
}

/// Encodes a [`RichDocument`] as a `.pages` document and exports it directly to PDF 1.7 via
/// `pgx2-pdf` without any HWPX detour.
pub fn export_rich_to_pages_pdf(
    doc: &RichDocument,
    regular_ttf: Option<&[u8]>,
    bold_ttf: Option<&[u8]>,
) -> Result<Vec<u8>, ConsorsOfficeError> {
    let bytes = pack_pages(doc)?;
    let title = (!doc.title.trim().is_empty()).then_some(doc.title.as_str());
    export_pages_to_pdf(&bytes, title, regular_ttf, bold_ttf)
}

fn export_pages_doc_to_pdf(
    doc: PagesDocument,
    title: Option<&str>,
    regular_ttf: Option<&[u8]>,
    bold_ttf: Option<&[u8]>,
) -> Result<Vec<u8>, ConsorsOfficeError> {
    let budget = consorsoffice_pgx2_budget();
    let session = EditorSession::new(doc);
    let mut editor = Editor::from_session_headless(session);
    let mut cfg = PdfExportConfig::default();
    if let Some(t) = title.filter(|s| !s.trim().is_empty()) {
        cfg.title = t.to_string();
    }
    if let Some(reg) = regular_ttf {
        cfg.embedded_truetype_font = Some(reg.to_vec());
    }
    if let Some(bold) = bold_ttf {
        cfg.embedded_bold_truetype_font = Some(bold.to_vec());
    }
    let (pdf_bytes, _stats) = editor
        .export_pdf_bytes_with_config(&cfg, &budget)
        .map_err(|_| {
            ConsorsOfficeError::CorruptedContainer(
                "Pages 문서를 PDF로 내보내지 못했습니다.".to_string(),
            )
        })?;
    Ok(pdf_bytes)
}

/// Renders the first page of a `.pages` document to PNG via `pgx2-raster` under the PD-262 budget.
pub fn render_pages_first_page_png(
    pages_bytes: &[u8],
    dpi: u16,
) -> Result<Vec<u8>, ConsorsOfficeError> {
    let budget = consorsoffice_pgx2_budget();
    let (pkg, _) = open_pages_package(pages_bytes, None)?;
    let doc = PagesDocument::from_package(pkg).map_err(map_model_error)?;
    let session = EditorSession::new(doc);
    let mut editor = Editor::from_session_headless(session);
    let dpi_clamped = dpi.clamp(36, 300);
    let dpi_enum = match dpi_clamped {
        0..=83 => Dpi::Points72,
        84..=119 => Dpi::Css96,
        120..=215 => Dpi::Retina144,
        _ => Dpi::Print300,
    };
    let scene = editor.paginate(dpi_enum).map_err(|_| {
        ConsorsOfficeError::CorruptedContainer("Pages 첫 쪽을 배치하지 못했습니다.".to_string())
    })?;
    let first_page = scene.pages.first().ok_or_else(|| {
        ConsorsOfficeError::CorruptedContainer("Pages 문서에 그릴 쪽이 없습니다.".to_string())
    })?;
    let raster_cfg =
        RasterConfig::with_dpi(u32::from(dpi_clamped)).with_force_procedural_glyphs(true);
    let (img, _) = render_page_scene_rgba(first_page, &raster_cfg, &budget).map_err(|_| {
        ConsorsOfficeError::CorruptedContainer("Pages 첫 쪽을 그리지 못했습니다.".to_string())
    })?;
    let ppi = f32::from(dpi_clamped);
    encode_png_rgba(
        img.width,
        img.height,
        &img.rgba,
        Some(PhysicalDpi::sanitized(ppi, ppi)),
    )
    .map_err(|_| {
        ConsorsOfficeError::CorruptedContainer("Pages PNG 인코딩에 실패했습니다.".to_string())
    })
}

/// Writes `.pages` archive bytes atomically to a `.pages/` package directory via `pgx2-container`.
pub fn save_pages_package_dir_atomic(
    pages_bytes: &[u8],
    dst: &Path,
) -> Result<(), ConsorsOfficeError> {
    let budget = consorsoffice_pgx2_budget();
    let (pkg, _) = open_pages_package(pages_bytes, None)?;
    pkg.save_package_dir_atomic_with_budget(dst, &budget)
        .map_err(map_container_error)
}
