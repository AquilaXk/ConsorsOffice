//! Direct `pgx2` PDF 1.7 export, page-1 PNG rasterization, and atomic `.pages/` directory save.

use std::path::Path;

use pgx2::pgx2_edit::EditorSession;
use pgx2::pgx2_model::PagesDocument;
use pgx2::{Editor, PdfExportConfig, RenderOptions};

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
    let (pdf_bytes, _stats) = editor
        .export_pdf_bytes_with_fonts(&cfg, bold_ttf, &budget)
        .map_err(|_| {
            ConsorsOfficeError::CorruptedContainer(
                "Pages 문서를 PDF로 내보내지 못했습니다.".to_string(),
            )
        })?;
    Ok(pdf_bytes)
}

/// Renders the first page of a `.pages` document to PNG via `pgx2-raster`.
pub fn render_pages_first_page_png(
    pages_bytes: &[u8],
    dpi: u16,
) -> Result<Vec<u8>, ConsorsOfficeError> {
    let (pkg, _) = open_pages_package(pages_bytes, None)?;
    let doc = PagesDocument::from_package(pkg).map_err(map_model_error)?;
    let session = EditorSession::new(doc);
    let mut editor = Editor::from_session_headless(session);
    let opts = RenderOptions::default()
        .with_dpi(dpi.clamp(36, 300))
        .with_procedural_fallback(true);
    let pngs = editor.render_pages_png(&opts).map_err(|_| {
        ConsorsOfficeError::CorruptedContainer("Pages 첫 쪽을 그리지 못했습니다.".to_string())
    })?;
    pngs.into_iter().next().ok_or_else(|| {
        ConsorsOfficeError::CorruptedContainer("Pages 문서에 그릴 쪽이 없습니다.".to_string())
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
