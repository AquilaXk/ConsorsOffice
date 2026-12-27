//! ConsorsOffice HWP 5.0 / HWPX engine adapter backed by `hwp2x` (v0.5.2, Apache-2.0).
//!
//! All HWP 5.0 OLE2 / HWPX KS X 6101 parsing, encryption detection, deterministic serialization,
//! page layout, and SVG/PNG/PDF rendering route through `hwp2x` under ConsorsOffice PD-262
//! Fail-Closed resource budgets and isolated host font registration.

pub(crate) mod char_fx;
pub mod eqedit;
mod eqedit_tokens;
pub mod hwp5;
pub mod hwpx;
pub(crate) mod hwpx_parts;
pub(crate) mod hwpx_rich;
mod hwpx_unpack;
pub mod render;

pub use eqedit::{
    convert_eqedit_to_latex, decode_hwp5_eqedit_script, decode_hwp5_para_text_bytes,
    hwp5_symbol_to_plane15, plane15_to_hwp5_symbol, HWP5_PUA_BMP_SYMBOLS, HWPTAG_EQEDIT,
    MAX_EQEDIT_DEPTH,
};
pub use hwp5::{
    DocumentCodecPayload, Hwp5Codec, Hwp5DocumentPayload, Hwp5ParagraphRecord, Hwp5TableGrid,
};
pub use hwpx::{HwpxCodec, HwpxPayload, HWPX_TEMPLATE_META_MARKER};
pub(crate) use hwpx_rich::read_hwpx;
pub use render::{
    font_env_with_ttf, host_hwp_font_env, layout_hwp_bytes, register_host_hwp_font,
    render_hwp_first_page_png, render_hwp_page_svg, render_hwp_to_pdf, render_hwp_to_pdf_default,
    render_hwp_to_pngs, render_hwp_to_svgs,
};

use crate::{ConsorsOfficeError, DocumentFormat, FormatDetector};
use hwp2x::{
    Document, EncryptOptions, Hwp2xError, Hwp5SerializeOptions, HwpxSerializeOptions, ParseLimits,
    SerializeFormat, SerializeOptions,
};

/// PD-262 maximum raw input size accepted by `hwp2x` parser entrypoints (256 MiB).
pub const MAX_HWP_INPUT_BYTES: usize = 256 * 1024 * 1024;
/// PD-262 maximum archive entries or OLE2 streams accepted per document (4,096).
pub const MAX_HWP_ENTRIES: usize = 4_096;
/// PD-262 maximum single decompressed entry or stream size (64 MiB).
pub const MAX_HWP_ENTRY_BYTES: usize = 64 * 1024 * 1024;
/// PD-262 maximum cumulative decompressed package size (256 MiB).
pub const MAX_HWP_TOTAL_UNCOMPRESSED_BYTES: usize = 256 * 1024 * 1024;
/// PD-262 maximum XML element nesting depth (256).
pub const MAX_HWP_XML_DEPTH: usize = 256;
/// Maximum raw input size for desktop/Quick Look page layout & preview rendering (50 MiB).
pub const MAX_HWP_RENDER_INPUT_BYTES: usize = 50 * 1024 * 1024;

/// Embedded preview image (`PrvImage` in HWP 5.0 or `Preview/PrvImage.png` in HWPX).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EmbeddedPreviewImage {
    pub width: u32,
    pub height: u32,
    pub data: Vec<u8>,
}

/// Returns `hwp2x::ParseLimits` clamped to ConsorsOffice PD-262 budgets.
pub const fn pd262_parse_limits() -> ParseLimits {
    ParseLimits::standard()
        .with_max_input_bytes(MAX_HWP_INPUT_BYTES)
        .with_max_entries(MAX_HWP_ENTRIES)
        .with_max_entry_bytes(MAX_HWP_ENTRY_BYTES)
        .with_max_total_uncompressed_bytes(MAX_HWP_TOTAL_UNCOMPRESSED_BYTES)
        .with_max_xml_depth(MAX_HWP_XML_DEPTH)
}

/// Returns `hwp2x::ParseLimits` clamped to the 50 MiB preview/render input budget.
pub const fn render_parse_limits() -> ParseLimits {
    pd262_parse_limits().with_max_input_bytes(MAX_HWP_RENDER_INPUT_BYTES)
}

/// Infers whether `bytes` is an HWP 5.0 or HWPX container for error reporting.
pub fn infer_hwp_format(bytes: &[u8]) -> DocumentFormat {
    if bytes.starts_with(&FormatDetector::ZIP_MAGIC) {
        DocumentFormat::Hwpx
    } else {
        DocumentFormat::Hwp
    }
}

/// Maps an [`Hwp2xError`] to a neutral Korean [`ConsorsOfficeError`].
pub fn map_hwp2x_error(err: Hwp2xError, fallback_fmt: DocumentFormat) -> ConsorsOfficeError {
    if err.is_password_required() {
        return ConsorsOfficeError::EncryptedDocumentUnsupported(fallback_fmt);
    }
    let msg = err.to_string();
    let lower = msg.to_ascii_lowercase();
    if err.is_limit_exceeded() || lower.contains("limit") || lower.contains("exceed") {
        return ConsorsOfficeError::ResourceBudgetExceeded(format!(
            "한글 문서가 보안 상한을 초과했습니다: {msg}"
        ));
    }
    if lower.contains("traversal")
        || lower.contains("zip-slip")
        || lower.contains("dtd")
        || lower.contains("entity")
        || lower.contains("shared")
        || lower.contains("duplicate")
        || lower.contains("ratio")
    {
        return ConsorsOfficeError::SecurityViolation(format!(
            "한글 문서 보안 검사에 실패했습니다: {msg}"
        ));
    }
    if lower.contains("password") || lower.contains("encrypted") || lower.contains("decrypt") {
        return ConsorsOfficeError::EncryptedDocumentUnsupported(fallback_fmt);
    }
    ConsorsOfficeError::CorruptedContainer(format!("한글 문서를 읽지 못했습니다: {msg}"))
}

/// Parses an HWP 5.0 / HWPX document from `bytes` under ConsorsOffice PD-262 limits.
pub fn parse_hwp_bytes(bytes: &[u8]) -> Result<Document, ConsorsOfficeError> {
    parse_hwp_bytes_with_limits(bytes, None, &pd262_parse_limits())
}

/// Parses an HWP 5.0 / HWPX document with an optional password under ConsorsOffice PD-262 limits.
pub fn parse_hwp_bytes_with_password(
    bytes: &[u8],
    password: Option<&str>,
) -> Result<Document, ConsorsOfficeError> {
    parse_hwp_bytes_with_limits(bytes, password, &pd262_parse_limits())
}

fn check_xml_max_depth(xml: &[u8], max_depth: usize) -> Result<(), ConsorsOfficeError> {
    let mut reader = quick_xml::reader::Reader::from_reader(xml);
    reader.config_mut().check_end_names = false;
    let mut depth: usize = 0;
    let mut buf = Vec::new();
    loop {
        buf.clear();
        match reader.read_event_into(&mut buf) {
            Ok(quick_xml::events::Event::Start(_)) => {
                depth = depth.saturating_add(1);
                if depth > max_depth {
                    return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                        "HWPX XML 중첩 깊이({depth})가 보안 상한({max_depth})을 초과했습니다."
                    )));
                }
            }
            Ok(quick_xml::events::Event::End(_)) => {
                depth = depth.saturating_sub(1);
            }
            Ok(quick_xml::events::Event::DocType(_)) => {
                return Err(ConsorsOfficeError::SecurityViolation(
                    "HWPX XML에 허용되지 않는 DOCTYPE 선언이 포함되어 있습니다.".to_string(),
                ));
            }
            Ok(quick_xml::events::Event::Eof) => return Ok(()),
            Ok(_) => {}
            Err(_) => return Ok(()),
        }
    }
}

fn is_xml_entry(path: &str) -> bool {
    let lower = path.to_ascii_lowercase();
    lower.ends_with(".xml") || lower.ends_with(".hpf")
}

fn preflight_hwpx_limits(
    bytes: &[u8],
    password: Option<&str>,
    limits: &ParseLimits,
) -> Result<(), ConsorsOfficeError> {
    if !bytes.starts_with(&FormatDetector::ZIP_MAGIC) {
        return Ok(());
    }
    let policy = crate::ZipSecurityPolicy {
        max_entries: limits.max_entries,
        max_single_entry_uncompressed_bytes: limits.max_entry_bytes as u64,
        max_total_uncompressed_bytes: limits.max_total_uncompressed_bytes as u64,
        max_compression_ratio: f64::INFINITY,
        binary_budget: None,
    };
    let entries = crate::ZipArchiveCodec::unpack_selected(bytes, &policy, is_xml_entry)?;
    let encrypted = match crate::encrypted_container::check_zip_manifest_encryption(
        &entries,
        Some(DocumentFormat::Hwpx),
    ) {
        Ok(()) => false,
        Err(ConsorsOfficeError::EncryptedDocumentUnsupported(_)) => true,
        Err(err) => return Err(err),
    };
    if encrypted && password.is_none() {
        return Err(ConsorsOfficeError::EncryptedDocumentUnsupported(
            DocumentFormat::Hwpx,
        ));
    }
    for entry in &entries {
        if encrypted
            && !entry.path.eq_ignore_ascii_case("META-INF/manifest.xml")
            && !entry.path.eq_ignore_ascii_case("META-INF/container.xml")
            && !entry.path.eq_ignore_ascii_case("version.xml")
        {
            continue;
        }
        check_xml_max_depth(&entry.data, limits.max_xml_depth)?;
    }
    Ok(())
}

/// Parses an HWP 5.0 / HWPX document with explicit [`ParseLimits`] and optional password.
pub fn parse_hwp_bytes_with_limits(
    bytes: &[u8],
    password: Option<&str>,
    limits: &ParseLimits,
) -> Result<Document, ConsorsOfficeError> {
    if bytes.is_empty() {
        return Err(ConsorsOfficeError::EmptyPayload);
    }
    if bytes.len() > limits.max_input_bytes {
        return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
            "한글 문서 크기({} 바이트)가 보안 상한({} 바이트)을 초과했습니다.",
            bytes.len(),
            limits.max_input_bytes
        )));
    }
    let fmt = infer_hwp_format(bytes);
    preflight_hwpx_limits(bytes, password, limits)?;
    hwp2x::parse_bytes_with_limits(bytes, password, limits).map_err(|err| map_hwp2x_error(err, fmt))
}

/// Returns `true` when `bytes` is a password-protected or encrypted HWP 5.0 / HWPX container.
pub fn is_hwp_encrypted(bytes: &[u8]) -> bool {
    if bytes.is_empty() || bytes.len() > MAX_HWP_INPUT_BYTES {
        return false;
    }
    let fmt = infer_hwp_format(bytes);
    if crate::embedded_thumbnail::is_password_protected(fmt, bytes) {
        return true;
    }
    match hwp2x::parse_bytes_with_limits(bytes, None, &pd262_parse_limits()) {
        Err(err) => err.is_password_required(),
        Ok(_) => false,
    }
}

/// Serializes an [`hwp2x::Document`] into a deterministic KS X 6101 HWPX package.
pub fn serialize_document_to_hwpx(doc: &Document) -> Result<Vec<u8>, ConsorsOfficeError> {
    let opts = SerializeOptions {
        format: SerializeFormat::Hwpx,
        hwpx: HwpxSerializeOptions {
            emit_manifest: true,
            emit_settings: true,
            emit_preview: false,
            preserve_unknown: true,
        },
        ..SerializeOptions::for_format(SerializeFormat::Hwpx)
    };
    hwp2x::serialize_document(doc, &opts).map_err(|err| map_hwp2x_error(err, DocumentFormat::Hwpx))
}

/// Serializes an [`hwp2x::Document`] into a deterministic compressed HWP 5.0 OLE2 binary.
pub fn serialize_document_to_hwp5(doc: &Document) -> Result<Vec<u8>, ConsorsOfficeError> {
    let opts = SerializeOptions {
        format: SerializeFormat::Hwp5,
        hwp5: Hwp5SerializeOptions {
            compress: true,
            distribution: false,
            emit_summary_info: true,
            emit_preview_text: true,
            emit_contract_streams: true,
            use_seals: false,
            version_override: None,
        },
        ..SerializeOptions::for_format(SerializeFormat::Hwp5)
    };
    hwp2x::serialize_document(doc, &opts).map_err(|err| map_hwp2x_error(err, DocumentFormat::Hwp))
}

/// Converts HWPX bytes into a compliant HWP 5.0 binary via `hwp2x` and verifies it reopens cleanly.
pub fn serialize_hwp5_from_hwpx(hwpx_bytes: &[u8]) -> Result<Vec<u8>, ConsorsOfficeError> {
    let doc = parse_hwp_bytes_with_limits(hwpx_bytes, None, &render_parse_limits())?;
    let hwp = serialize_document_to_hwp5(&doc)?;
    let _reread = parse_hwp_bytes_with_limits(&hwp, None, &render_parse_limits())?;
    Ok(hwp)
}

/// Serializes an [`hwp2x::Document`] into a password-encrypted HWP 5.0 container.
pub fn serialize_hwp5_encrypted_bytes(
    doc: &Document,
    password: &str,
    opts: &EncryptOptions,
) -> Result<Vec<u8>, ConsorsOfficeError> {
    hwp2x::serialize_hwp5_encrypted(doc, password, opts)
        .map_err(|err| map_hwp2x_error(err, DocumentFormat::Hwp))
}

/// Serializes an [`hwp2x::Document`] into a password-encrypted HWPX package.
pub fn serialize_hwpx_encrypted_bytes(
    doc: &Document,
    password: &str,
    opts: &EncryptOptions,
) -> Result<Vec<u8>, ConsorsOfficeError> {
    hwp2x::serialize_hwpx_encrypted(doc, password, opts)
        .map_err(|err| map_hwp2x_error(err, DocumentFormat::Hwpx))
}

/// Parses `(width, height)` from a PNG, GIF, BMP, or JPEG header without full decoding.
fn probe_preview_dimensions(data: &[u8]) -> Option<(u32, u32)> {
    // PNG IHDR
    if data.len() >= 24
        && data[..8] == [0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A]
        && &data[12..16] == b"IHDR"
    {
        let w = u32::from_be_bytes([data[16], data[17], data[18], data[19]]);
        let h = u32::from_be_bytes([data[20], data[21], data[22], data[23]]);
        if w > 0 && h > 0 {
            return Some((w, h));
        }
    }
    // GIF87a / GIF89a logical screen descriptor
    if data.len() >= 10 && (&data[..6] == b"GIF87a" || &data[..6] == b"GIF89a") {
        let w = u32::from(u16::from_le_bytes([data[6], data[7]]));
        let h = u32::from(u16::from_le_bytes([data[8], data[9]]));
        if w > 0 && h > 0 {
            return Some((w, h));
        }
    }
    // BMP DIB header (BITMAPINFOHEADER / BITMAPV4HEADER / BITMAPV5HEADER).
    if data.len() >= 26 && &data[0..2] == b"BM" {
        let w = i32::from_le_bytes([data[18], data[19], data[20], data[21]]).unsigned_abs();
        let h = i32::from_le_bytes([data[22], data[23], data[24], data[25]]).unsigned_abs();
        if w > 0 && h > 0 {
            return Some((w, h));
        }
    }
    if let Ok(img) = crate::RichImage::new(data.to_vec(), "") {
        return Some((img.width_px(), img.height_px()));
    }
    None
}

/// Extracts the embedded preview picture (`PrvImage` in HWP 5.0 or `Preview/PrvImage.*` in HWPX)
/// without laying out the document, enforcing Fail-Closed container and size bounds.
pub fn extract_embedded_thumbnail(bytes: &[u8]) -> Option<EmbeddedPreviewImage> {
    if bytes.is_empty() || bytes.len() > MAX_HWP_RENDER_INPUT_BYTES {
        return None;
    }
    let data = if bytes.starts_with(&FormatDetector::ZIP_MAGIC) {
        let policy = crate::ZipSecurityPolicy {
            max_single_entry_uncompressed_bytes: MAX_HWP_ENTRY_BYTES as u64,
            max_total_uncompressed_bytes: MAX_HWP_ENTRY_BYTES as u64,
            ..crate::ZipSecurityPolicy::default()
        };
        let entries = crate::ZipArchiveCodec::unpack_selected(bytes, &policy, |path| {
            path.eq_ignore_ascii_case("Preview/PrvImage.png")
                || path.eq_ignore_ascii_case("Preview/PrvImage.gif")
                || path.eq_ignore_ascii_case("Preview/PrvImage.bmp")
                || path.eq_ignore_ascii_case("Preview/PrvImage.jpg")
                || path.eq_ignore_ascii_case("Preview/PrvImage.jpeg")
        })
        .ok()?;
        entries.into_iter().next()?.data
    } else if bytes.starts_with(&FormatDetector::OLE2_MAGIC) {
        let streams = crate::Ole2ContainerCodec::unpack(bytes).ok()?;
        streams
            .into_iter()
            .find(|s| s.name.eq_ignore_ascii_case("PrvImage"))?
            .data
    } else {
        return None;
    };
    if data.is_empty() || data.len() > MAX_HWP_ENTRY_BYTES {
        return None;
    }
    let (width, height) = probe_preview_dimensions(&data).unwrap_or((0, 0));
    Some(EmbeddedPreviewImage {
        width,
        height,
        data,
    })
}
