//! Document-to-PDF rendering in the desktop shell:
//!
//! - DOC-family formats (`.docx`, `.odt`, `.rtf`, `.doc`, `.md`, `.txt`) export directly to PDF 1.7
//!   through `docx4-layout` + `docx4-pdf` with the bundled Korean TrueType font injected (PD-956,
//!   replacing the legacy PD-167 DOCX→HWPX→`rhwp` detour).
//! - Pages (`.pages`) exports directly to PDF 1.7 through `pgx2-pdf`.
//! - Native Hangul (`.hwp`/`.hwpx`/`.hwt`/`.hwtx`) lays out pages via `rhwp` and exports searchable
//!   PDF via `pdf_export.rs` (PD-101) with page rotation, watermark, and stamp overlays.

use crate::doc_pdf_marks::mark_page;
use crate::pdf_export::{PdfAssembler, BATCH_PAGES, MAX_PAGES};
use consorsoffice_formats::{hwp_engine, DocumentFormat, PdfWriteOptions};
use rhwp::DocumentCore;
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::sync::mpsc::{sync_channel, Receiver, SyncSender};
use std::sync::Arc;
use std::thread;
use usvg::fontdb::Database;

/// Largest HWPX laid out (bytes), the limit of the start window's render and of the Quick Look
/// extensions. The layout cannot be cancelled and runs over the whole document before the first
/// page is known, so a larger document takes the engine's PDF.
pub const MAX_HWPX_BYTES: usize = 50 * 1024 * 1024;
/// Layout recurses with the document's nesting (same size as the start window's render worker).
const WORKER_STACK_BYTES: usize = 32 * 1024 * 1024;
/// Batches drawn ahead of the conversion. One keeps the drawing thread busy while a batch is
/// converted; a longer queue only holds more SVG text.
const BATCHES_AHEAD: usize = 1;

type Batch = Result<Vec<String>, String>;

/// Exports a DOC-family document (`.docx`/`.odt`/`.rtf`/`.doc`/`.md`/`.txt`) directly to PDF 1.7
/// through `docx4-layout` + `docx4-pdf` with the bundled Korean TrueType font injected (zero
/// HWPX/`rhwp` detour, PD-956).
pub fn doc_to_pdf(
    source_bytes: &[u8],
    source_format: DocumentFormat,
    title: Option<&str>,
    options: &PdfWriteOptions,
) -> Result<Vec<u8>, String> {
    if source_bytes.len() > MAX_HWPX_BYTES {
        return Err("문서가 PDF로 내보낼 수 있는 크기를 넘습니다.".to_string());
    }
    let bundled = crate::pdf_font_face::bytes();
    let bundled_bold = crate::pdf_font_face::bold_bytes();
    let regular = bundled.as_deref().map(Vec::as_slice);
    let bold = bundled_bold.as_deref().map(Vec::as_slice);
    thread::scope(|scope| {
        let worker = thread::Builder::new()
            .name("doc-pdf-docx4".into())
            .stack_size(WORKER_STACK_BYTES)
            .spawn_scoped(scope, move || {
                catch_unwind(AssertUnwindSafe(|| {
                    consorsoffice_formats::doc_engine::export_document_bytes_to_pdf(
                        source_bytes,
                        source_format,
                        title,
                        options,
                        regular,
                        bold,
                    )
                    .map_err(|err| err.to_string())
                }))
                .unwrap_or_else(|_| Err("문서를 PDF로 바꾸는 중 오류가 났습니다.".to_string()))
            })
            .map_err(|err| {
                eprintln!("doc pdf: worker start failed: {err}");
                "PDF 작업을 시작하지 못했습니다.".to_string()
            })?;
        worker
            .join()
            .unwrap_or_else(|_| Err("문서를 PDF로 바꾸는 중 오류가 났습니다.".to_string()))
    })
}

/// Exports a `.pages` document directly to PDF 1.7 through `pgx2-pdf` with the bundled Korean
/// TrueType font injected (no HWPX/rhwp detour).
pub fn pages_to_pdf(pages_bytes: &[u8], title: Option<&str>) -> Result<Vec<u8>, String> {
    if pages_bytes.len() > MAX_HWPX_BYTES {
        return Err("문서가 PDF로 내보낼 수 있는 크기를 넘습니다.".to_string());
    }
    let bundled = crate::pdf_font_face::bytes();
    let regular = bundled.as_deref().map(Vec::as_slice);
    catch_unwind(AssertUnwindSafe(|| {
        consorsoffice_formats::pages_engine::export_pages_to_pdf(pages_bytes, title, regular, None)
            .map_err(|err| err.to_string())
    }))
    .unwrap_or_else(|_| Err("Pages 문서를 PDF로 바꾸는 중 오류가 났습니다.".to_string()))
}

/// The PDF of `hwpx`, a document the engine wrote or a `.hwp`/`.hwpx` source file as it is, with
/// the page settings of `options`.
pub fn hwpx_to_pdf(
    hwpx: &[u8],
    options: &PdfWriteOptions,
    fonts: &Arc<Database>,
) -> Result<Vec<u8>, String> {
    if hwpx.len() > MAX_HWPX_BYTES {
        return Err("문서가 쪽 배치로 그릴 수 있는 크기를 넘습니다.".to_string());
    }
    thread::scope(|scope| {
        let (send, batches) = sync_channel::<Batch>(BATCHES_AHEAD);
        let drawing = thread::Builder::new()
            .name("doc-pdf-layout".into())
            .stack_size(WORKER_STACK_BYTES)
            .spawn_scoped(scope, move || draw_pages(hwpx, options, &send))
            .map_err(|err| {
                eprintln!("doc pdf: worker start failed: {err}");
                "PDF 작업을 시작하지 못했습니다.".to_string()
            })?;
        // A page conversion that panics is an error too: the caller has the engine's PDF to fall
        // back on, a panic would only fail the request.
        let converted = catch_unwind(AssertUnwindSafe(|| {
            convert_batches(&batches, options, fonts)
        }))
        .unwrap_or_else(|_| Err("쪽을 PDF로 바꾸는 중 오류가 났습니다.".to_string()));
        // A failed conversion ends the drawing too: its next send finds nobody receiving.
        drop(batches);
        drawing
            .join()
            .map_err(|_| "문서 배치 중 오류가 났습니다.".to_string())?;
        converted
    })
}

/// Converts the batches as they arrive and finishes the PDF.
fn convert_batches(
    batches: &Receiver<Batch>,
    options: &PdfWriteOptions,
    fonts: &Arc<Database>,
) -> Result<Vec<u8>, String> {
    let mut assembler = PdfAssembler::new(fonts, true);
    assembler.set_rotation(options.rotation_degrees);
    for batch in batches {
        assembler.add_pages(&batch?)?;
    }
    assembler.finish()
}

/// Lays `hwpx` out and sends its pages, [`BATCH_PAGES`] at a time. A failure is sent as the last
/// message; a receiver that is gone (the conversion failed) ends the drawing quietly.
fn draw_pages(hwpx: &[u8], options: &PdfWriteOptions, send: &SyncSender<Batch>) {
    if let Err(reason) = try_draw_pages(hwpx, options, send) {
        let _ = send.send(Err(reason));
    }
}

fn try_draw_pages(
    hwpx: &[u8],
    options: &PdfWriteOptions,
    send: &SyncSender<Batch>,
) -> Result<(), String> {
    hwp_engine::preflight_hwp_render_bytes(hwpx).map_err(|err| {
        eprintln!("doc pdf: layout preflight failed: {err}");
        "문서를 배치하지 못했습니다.".to_string()
    })?;
    let core = DocumentCore::from_bytes(hwpx).map_err(|err| {
        eprintln!("doc pdf: layout read failed: {err}");
        "문서를 배치하지 못했습니다.".to_string()
    })?;
    let pages = core.page_count() as usize;
    if pages == 0 || pages > MAX_PAGES {
        return Err(format!(
            "쪽 수({pages})가 PDF로 내보낼 수 있는 범위가 아닙니다."
        ));
    }
    let mut batch = Vec::with_capacity(BATCH_PAGES);
    for page in 0..pages {
        let mut svg = core.render_page_svg_native(page as u32).map_err(|err| {
            eprintln!("doc pdf: page {} draw failed: {err}", page + 1);
            format!("{}쪽을 그리지 못했습니다.", page + 1)
        })?;
        mark_page(&mut svg, page, options)?;
        batch.push(svg);
        if batch.len() == BATCH_PAGES || page + 1 == pages {
            let full = std::mem::replace(&mut batch, Vec::with_capacity(BATCH_PAGES));
            if send.send(Ok(full)).is_err() {
                return Ok(());
            }
        }
    }
    Ok(())
}

#[cfg(test)]
#[path = "doc_pdf_tests.rs"]
mod tests;
