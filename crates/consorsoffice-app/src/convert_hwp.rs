//! HWP 5.0 targets and host-drawn preview thumbnails of `convert_document_format` (PD-178, PD-239).
//!
//! The engine's own `.hwp` container (`Hwp5Codec`) is not an HWP 5.0 file: it has no DocInfo
//! mappings, shapes or 22-byte paragraph headers, so a conversion never hands it out as `.hwp`.
//! The engine writes the document as HWPX, and the host (the desktop shell, through the Hangul
//! layout core) turns that into HWP, the way the editor saves. A host without that core
//! (`--serve`) refuses the target. When the host also supplies a thumbnail renderer, the first
//! page of the HWPX is drawn to a bounded PNG and embedded into formats that carry one.

use consorsoffice_formats::{
    embed_thumbnail, ConsorsOfficeError, DocumentFormat, OutputCompatibility, PdfWriteOptions,
};

use crate::convert_structured::RichPdfRenderer;
use crate::copilot::{
    CopilotAuditSink, CopilotEnterpriseGuard, CopilotEventSink, CopilotHost, CopilotLlmClient,
    CopilotStreamClient,
};

/// Writes a document the engine wrote as HWPX out as HWP 5.0 bytes (PD-178).
pub type RichHwpWriter<'a> = dyn Fn(&[u8]) -> Result<Vec<u8>, String> + 'a;

/// Exports a `.pages` document directly to PDF 1.7 via `pgx2-pdf` without an HWPX detour.
pub type PagesPdfRenderer<'a> = dyn Fn(&[u8], Option<&str>) -> Result<Vec<u8>, String> + 'a;

/// Exports a DOC-family document (`.docx`/`.odt`/`.rtf`/`.doc`/`.md`/`.txt`) directly to PDF 1.7
/// via `doc_engine::pdf` without an HWPX/`rhwp` detour.
pub type DocPdfRenderer<'a> =
    dyn Fn(&[u8], DocumentFormat, Option<&str>, &PdfWriteOptions) -> Result<Vec<u8>, String> + 'a;

/// Draws the first page of a document written as HWPX into a bounded PNG thumbnail (PD-239).
pub type RichThumbnailRenderer<'a> = dyn Fn(&[u8]) -> Result<Vec<u8>, String> + 'a;

/// Rasterized page output returned by a host-supplied bundled-font SVG rasterizer.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EngineRasterizedPage {
    pub png_bytes: Vec<u8>,
    pub width_px: u32,
    pub height_px: u32,
    pub pixel_sha256: String,
    pub png_sha256: String,
}

/// Rasterizes a deterministic bundled-font page SVG into a bounded PNG and SHA-256 digests.
pub type EngineSvgRasterizer<'a> =
    dyn Fn(&str, f64, f64, f64) -> Result<EngineRasterizedPage, String> + 'a;

/// What a host with the Hangul layout core adds to the engine's writers.
#[derive(Clone, Copy, Default)]
pub struct ShellWriters<'a> {
    /// Draws a Hangul (`.hwp`/`.hwpx`/`.hwt`/`.hwtx`) document as PDF pages via `rhwp`.
    pub pdf: Option<&'a RichPdfRenderer<'a>>,
    /// Exports a DOC-family document directly to PDF 1.7 via `doc_engine::pdf`.
    pub doc_pdf: Option<&'a DocPdfRenderer<'a>>,
    /// Exports a `.pages` document directly to PDF 1.7 via `pgx2-pdf`.
    pub pages_pdf: Option<&'a PagesPdfRenderer<'a>>,
    /// Writes a document as HWP 5.0 (PD-178).
    pub hwp: Option<&'a RichHwpWriter<'a>>,
    /// Draws the first page of an HWPX document as a PNG preview picture (PD-239).
    pub thumbnail: Option<&'a RichThumbnailRenderer<'a>>,
    /// Rasterizes a deterministic bundled-font page SVG for `render_engine_page`.
    pub engine_svg_rasterizer: Option<&'a EngineSvgRasterizer<'a>>,
    /// Executes validated remote HTTPS or local HTTP model requests from the desktop shell.
    pub llm: Option<&'a CopilotLlmClient<'a>>,
    /// Executes the same requests as a stream: the response body goes to the callback as it arrives.
    pub llm_stream: Option<&'a CopilotStreamClient<'a>>,
    /// Receives the pieces of the model's text for the page (PD-268).
    pub copilot_events: Option<&'a CopilotEventSink<'a>>,
    /// Enterprise security guard enforced fail-closed inside Copilot actions.
    pub copilot_enterprise: Option<&'a CopilotEnterpriseGuard>,
    /// Metadata-only audit event sink for Copilot actions.
    pub copilot_audit: Option<&'a CopilotAuditSink<'a>>,
}

impl<'a> ShellWriters<'a> {
    pub(crate) fn copilot_host(&self) -> CopilotHost<'a> {
        CopilotHost {
            llm: self.llm,
            llm_stream: self.llm_stream,
            events: self.copilot_events,
            enterprise: self.copilot_enterprise,
            audit_sink: self.copilot_audit,
        }
    }
}

/// The HWP 5.0 bytes of `hwpx`, or the reason there are none: no writer on this host, or the
/// writer refused the document. Nothing falls back to the engine's container. When `thumbnail`
/// succeeds, the drawn `PrvImage` stream is embedded; a thumbnail failure never fails the write.
pub(crate) fn write_hwp(
    hwpx: &[u8],
    writer: Option<&RichHwpWriter<'_>>,
    thumbnail: Option<&RichThumbnailRenderer<'_>>,
) -> Result<Vec<u8>, ConsorsOfficeError> {
    let writer = writer.ok_or_else(|| {
        ConsorsOfficeError::InvalidArgument(
            "HWP 5.0 저장은 데스크톱 앱에서만 됩니다. HWPX로 저장하거나 데스크톱 앱에서 변환하세요."
                .to_string(),
        )
    })?;
    let hwp = writer(hwpx).map_err(|reason| {
        ConsorsOfficeError::InvalidArgument(format!("HWP 5.0으로 저장하지 못했습니다: {reason}"))
    })?;
    if let Some(render) = thumbnail {
        if let Ok(png) = render(hwpx) {
            if let Ok(with_preview) = embed_thumbnail(DocumentFormat::Hwp, &hwp, &png) {
                return Ok(with_preview);
            }
        }
    }
    Ok(hwp)
}

/// Compatibility and specification label of the bytes a conversion to `format` produced. `.hwp`
/// (and `.hwt` when the host supplies an HWP writer) is written by [`write_hwp`] as real HWP 5.0
/// rather than the engine's private container that [`DocumentFormat::output_compatibility`]
/// describes; headless `.hwt` falls back to the engine container and keeps the limited label.
pub(crate) fn written_compatibility(
    format: DocumentFormat,
    has_shell_hwp: bool,
) -> (OutputCompatibility, &'static str) {
    if format == DocumentFormat::Hwp || (format == DocumentFormat::Hwt && has_shell_hwp) {
        (
            OutputCompatibility::Standard,
            format.standard_specification(),
        )
    } else {
        (format.output_compatibility(), format.output_specification())
    }
}
