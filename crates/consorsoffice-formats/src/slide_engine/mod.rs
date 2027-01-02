//! ConsorsOffice SLIDE engine facade built on pure-Rust workspace crates and `oss_backend`.
//!
//! All PresentationML (`.pptx`/`.ppsx`/`.potx`), OASIS ODF Presentation (`.odp`), legacy MS-PPT
//! (`.ppt` OLE2/CFB), DrawingML theme package (`.thmx`), slide PDF 1.7 export (Slides / Notes /
//! Handouts 1–9 + Color / Grayscale / BlackAndWhite), and slide PNG rasterization run through this
//! facade, enforcing ConsorsOffice PD-262 security budgets, isolated in-memory host fonts, and
//! neutral Korean errors.

pub mod legacy_ppt;
pub mod media_stream;
pub mod odp;
pub mod oss_backend;
pub mod pdf;
pub mod pptx;
pub mod thmx;
pub mod view_props;

use std::sync::{Arc, OnceLock, RwLock};

use quick_xml::events::{BytesStart, Event};
use quick_xml::{Reader, Writer};

use crate::{
    ConsorsOfficeError, DocumentFormat, IeeeCrc32, ZipArchiveCodec, ZipArchiveEntry,
    ZipSecurityPolicy,
};

pub use legacy_ppt::{
    pack_legacy_ppt, ppt_legacy_slides_loss, ppt_save_loss, unpack_legacy_ppt, PptSaveLoss,
};
pub use media_stream::{
    list_streamable_slide_media, validate_media_part_path, MediaStreamChunk, SlideMediaStream,
    SlideMediaStreamMeta, DEFAULT_MEDIA_STREAM_CHUNK_BYTES, MAX_MEDIA_STREAM_CHUNK_BYTES,
    MAX_STREAM_ARCHIVE_BYTES, MAX_STREAM_COMPRESSION_RATIO, MAX_STREAM_MEDIA_BYTES,
};
pub use odp::{pack_odp_rich, unpack_odp, unpack_odp_rich};
pub use oss_backend::{open_pptx_oss, OssPresentation};
pub use pdf::{
    encode_slide_pdf, encode_slide_pdf_with_options, export_pptx_to_pdf,
    export_pptx_to_pdf_with_layout, render_slide_first_png, SlideColorMode, SlidePdfLayout,
    SlidePdfOptions,
};
pub use pptx::{
    is_forbidden_action_uri, pack_pptx, pack_pptx_rich, parse_action_uri_strict, unpack_pptx,
    unpack_pptx_rich, validate_ooxml_package, OoxmlIntegrityCheck, OoxmlIntegrityIssue,
    OoxmlIntegrityReport, OoxmlPackageKind, MAX_INTEGRITY_ISSUES,
};
pub use thmx::{
    apply_thmx_to_pptx, read_thmx_theme, write_thmx_theme, ParsedTheme, MAX_THMX_BYTES,
    MAX_THMX_ENTRIES, MAX_THMX_XML_BYTES,
};
pub use view_props::validate_view_props;

/// PD-262 ZIP entry ceiling enforced on presentation archives.
pub const MAX_SLIDE_ZIP_ENTRIES: usize = 4_096;
/// PD-262 single decompressed entry cap (64 MiB).
pub const MAX_SLIDE_ENTRY_BYTES: usize = 64 * 1024 * 1024;
/// PD-262 cumulative package decompressed cap (256 MiB).
pub const MAX_SLIDE_TOTAL_BYTES: usize = 256 * 1024 * 1024;
/// PD-262 maximum allowed ZIP compression ratio (100:1).
pub const MAX_SLIDE_COMPRESSION_RATIO: usize = 100;

/// Primary category axis DrawingML ID shared by chart writers.
pub(crate) const AX_ID_CAT: &str = "64052224";
/// Primary value axis DrawingML ID shared by chart writers.
pub(crate) const AX_ID_VAL: &str = "64055552";

/// Returns `true` when `path` is a pre-compressed binary media part that should be written with
/// ZIP Stored (`method = 0`) instead of re-deflating.
pub(crate) fn should_store_opc_entry(path: &str) -> bool {
    if path == "mimetype" {
        return true;
    }
    let Some((_, ext)) = path.rsplit_once('.') else {
        return false;
    };
    matches!(
        ext.to_ascii_lowercase().as_str(),
        "png"
            | "jpg"
            | "jpeg"
            | "gif"
            | "webp"
            | "mp4"
            | "m4v"
            | "webm"
            | "mp3"
            | "m4a"
            | "ogg"
            | "wav"
            | "flac"
            | "mov"
            | "avi"
            | "wmv"
            | "zip"
            | "jar"
            | "gz"
    )
}

/// Returns `true` when an OPC part should be stored uncompressed (`method = 0`) either because it
/// is already compressed media/archive or because deflating a large repetitive XML part (>64 KiB)
/// would exceed the 90:1 self-save ratio ceiling and risk tripping the 100:1 bomb guard on reopen.
#[allow(
    dead_code,
    reason = "shared ratio-guard helper retained alongside ZipArchiveCodec::pack_compressed"
)]
pub(crate) fn should_store_with_ratio_guard(path: &str, data: &[u8]) -> bool {
    const MIN_RATIO_CHECK_BYTES: usize = 65_536;
    const MAX_PACKED_RATIO: usize = 90;
    if should_store_opc_entry(path) {
        return true;
    }
    if data.len() > MIN_RATIO_CHECK_BYTES {
        let compressed_len = miniz_oxide::deflate::compress_to_vec(data, 6).len();
        if compressed_len == 0 || data.len() > compressed_len.saturating_mul(MAX_PACKED_RATIO) {
            return true;
        }
    }
    false
}

/// Returns the [`ZipSecurityPolicy`] clamped to ConsorsOffice PD-262 presentation archive caps.
pub fn consorsoffice_slide_zip_policy() -> ZipSecurityPolicy {
    ZipSecurityPolicy {
        max_entries: MAX_SLIDE_ZIP_ENTRIES,
        max_single_entry_uncompressed_bytes: MAX_SLIDE_ENTRY_BYTES as u64,
        max_total_uncompressed_bytes: MAX_SLIDE_TOTAL_BYTES as u64,
        max_compression_ratio: MAX_SLIDE_COMPRESSION_RATIO as f64,
        binary_budget: None,
    }
}

/// Record of an external OPC relationship neutralized by the PD-262 quarantine guard.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct QuarantinedExternalRel {
    pub rels_part: String,
    pub id: String,
    pub original_target: String,
}

/// Returns `true` when an external relationship `Target` uses a forbidden local/network scheme
/// (`file:`, `smb:`, UNC `\\server\share`, protocol-relative `//`, or non-web `..` traversal).
pub(crate) fn is_hostile_external_rel_target(target: &str) -> bool {
    let trimmed = target.trim();
    if trimmed.chars().any(char::is_control) {
        return true;
    }
    let lower = trimmed.to_ascii_lowercase();
    if lower.starts_with("http://") || lower.starts_with("https://") || lower.starts_with("mailto:")
    {
        return false;
    }
    lower.starts_with("file:")
        || lower.starts_with("smb:")
        || lower.starts_with("\\\\")
        || lower.starts_with("//")
        || trimmed.contains("..")
}

fn rel_attr_value(e: &BytesStart<'_>, wanted: &str) -> Option<String> {
    for attr in e.attributes().flatten() {
        if attr.key.as_ref() == wanted {
            return Some(crate::xml_stream::unescape_cow(attr.value.as_ref()).into_owned());
        }
    }
    None
}

/// Strips hostile external `<Relationship>` entries from an OPC `.rels` XML part, returning the
/// sanitized XML and every quarantined target.
///
/// Fails closed with [`ConsorsOfficeError::SecurityViolation`] when malformed XML co-occurs with
/// any hostile external relationship so unsanitized XML is never returned fail-open.
pub(crate) fn quarantine_rels_xml(
    rels_part: &str,
    xml: &str,
) -> Result<(String, Vec<QuarantinedExternalRel>), ConsorsOfficeError> {
    let mut reader = Reader::from_str(xml);
    let mut writer = Writer::new(Vec::with_capacity(xml.len()));
    let mut quarantined = Vec::new();
    let mut skip_depth: usize = 0;

    let fail_closed = || {
        ConsorsOfficeError::SecurityViolation(format!(
            "관계 파트('{rels_part}')에 손상된 XML과 허용되지 않는 외부 관계가 함께 포함되어 있습니다."
        ))
    };

    loop {
        match reader.read_event() {
            Ok(Event::Start(e)) => {
                if skip_depth > 0 {
                    skip_depth += 1;
                    continue;
                }
                if is_hostile_relationship_tag(&e, rels_part, &mut quarantined) {
                    skip_depth = 1;
                    continue;
                }
                if writer.write_event(Event::Start(e)).is_err() {
                    return Err(fail_closed());
                }
            }
            Ok(Event::Empty(e)) => {
                if skip_depth > 0 {
                    continue;
                }
                if is_hostile_relationship_tag(&e, rels_part, &mut quarantined) {
                    continue;
                }
                if writer.write_event(Event::Empty(e)).is_err() {
                    return Err(fail_closed());
                }
            }
            Ok(Event::End(e)) => {
                if skip_depth > 0 {
                    skip_depth -= 1;
                    continue;
                }
                if writer.write_event(Event::End(e)).is_err() {
                    return Err(fail_closed());
                }
            }
            Ok(Event::Eof) => break,
            Ok(ev) => {
                if skip_depth == 0 && writer.write_event(ev).is_err() {
                    return Err(fail_closed());
                }
            }
            Err(_) => {
                if !quarantined.is_empty() || raw_rels_contains_hostile_external(xml) {
                    return Err(fail_closed());
                }
                // Ordinary malformed XML with no hostile external target: leave intact so
                // downstream strict XML validation reports `malformed_xml` cleanly.
                return Ok((xml.to_string(), Vec::new()));
            }
        }
    }

    if quarantined.is_empty() {
        return Ok((xml.to_string(), quarantined));
    }
    let out = String::from_utf8(writer.into_inner()).map_err(|_| fail_closed())?;
    Ok((out, quarantined))
}

fn raw_rels_contains_hostile_external(xml: &str) -> bool {
    let lower = xml.to_ascii_lowercase();
    if !lower.contains("external") {
        return false;
    }
    lower.contains("file:")
        || lower.contains("smb:")
        || lower.contains("\\\\")
        || lower.contains("target=\"//")
        || lower.contains("target='//")
}

fn is_hostile_relationship_tag(
    e: &BytesStart<'_>,
    rels_part: &str,
    quarantined: &mut Vec<QuarantinedExternalRel>,
) -> bool {
    let raw_name = e.name();
    let local = crate::xml_stream::local_name(raw_name.as_ref());
    if local != "Relationship" {
        return false;
    }
    let is_external = rel_attr_value(e, "TargetMode")
        .is_some_and(|mode| mode.trim().eq_ignore_ascii_case("External"));
    if !is_external {
        return false;
    }
    let target = rel_attr_value(e, "Target").unwrap_or_default();
    if !is_hostile_external_rel_target(&target) {
        return false;
    }
    let id = rel_attr_value(e, "Id").unwrap_or_default();
    quarantined.push(QuarantinedExternalRel {
        rels_part: rels_part.to_string(),
        id,
        original_target: target,
    });
    true
}

/// Normalizes [`ZipArchiveCodec`] errors to ConsorsOffice SLIDE neutral Korean error variants.
pub(crate) fn map_slide_zip_error(err: ConsorsOfficeError) -> ConsorsOfficeError {
    match err {
        ConsorsOfficeError::DecompressionBombDetected { .. } => {
            ConsorsOfficeError::SecurityViolation(
                "프레젠테이션 압축 파일이 허용된 압축비 상한(100:1)을 초과했습니다.".to_string(),
            )
        }
        ConsorsOfficeError::SecurityViolation(msg) if msg.contains("엔트리 개수") => {
            ConsorsOfficeError::ResourceBudgetExceeded(msg)
        }
        ConsorsOfficeError::EncryptedDocumentUnsupported(DocumentFormat::Docx) => {
            ConsorsOfficeError::EncryptedDocumentUnsupported(DocumentFormat::Pptx)
        }
        other => other,
    }
}

/// Unpacks a presentation ZIP archive under `policy` and optionally quarantines hostile external
/// relationships (`file:`, `smb:`, UNC `\\server\share`) inside `.rels` parts.
pub fn unpack_slide_zip_with_quarantine(
    bytes: &[u8],
    policy: &ZipSecurityPolicy,
    quarantine_external_rels: bool,
) -> Result<(Vec<ZipArchiveEntry>, Vec<QuarantinedExternalRel>), ConsorsOfficeError> {
    let mut entries = ZipArchiveCodec::unpack(bytes, policy).map_err(map_slide_zip_error)?;
    let mut quarantined = Vec::new();
    if quarantine_external_rels {
        for entry in &mut entries {
            if !entry.path.to_ascii_lowercase().ends_with(".rels") {
                continue;
            }
            let Ok(xml) = std::str::from_utf8(&entry.data) else {
                continue;
            };
            let (sanitized, found) = quarantine_rels_xml(&entry.path, xml)?;
            if !found.is_empty() {
                let updated = sanitized.into_bytes();
                entry.crc32 = IeeeCrc32::checksum(&updated);
                entry.data = updated;
                quarantined.extend(found);
            }
        }
    }
    Ok((entries, quarantined))
}

/// Packs `(path, bytes)` entries into a deterministic OPC/ODF ZIP archive with PD-079 media
/// storage and 90:1 self-save ratio protection.
pub(crate) fn pack_slide_zip_entries(
    entries: &[(String, Vec<u8>)],
) -> Result<Vec<u8>, ConsorsOfficeError> {
    ZipArchiveCodec::pack_compressed(entries)
}

struct RegisteredFontFace {
    family: String,
    bold: bool,
    italic: bool,
    bytes: Arc<[u8]>,
}

/// Host font database holding bundled/injected TrueType faces in memory so slide sessions stay
/// strictly isolated (zero implicit system disk probes).
#[derive(Default)]
struct InMemoryHostFontDb {
    faces: RwLock<Vec<RegisteredFontFace>>,
}

impl InMemoryHostFontDb {
    fn register(&self, family: &str, bold: bool, italic: bool, bytes: Arc<[u8]>) {
        if bytes.len() < 12 {
            return;
        }
        if let Ok(mut guard) = self.faces.write() {
            let key = family.trim().to_ascii_lowercase();
            if let Some(slot) = guard
                .iter_mut()
                .find(|e| e.family == key && e.bold == bold && e.italic == italic)
            {
                slot.bytes = bytes;
            } else {
                guard.push(RegisteredFontFace {
                    family: key,
                    bold,
                    italic,
                    bytes,
                });
            }
        }
    }

    #[allow(
        dead_code,
        reason = "available for future embedded TrueType subsetting in slide PDF/PNG export"
    )]
    fn query_font(&self, family: &str, bold: bool, italic: bool) -> Option<Arc<[u8]>> {
        let guard = self.faces.read().ok()?;
        if guard.is_empty() {
            return None;
        }
        let target = family.trim().to_ascii_lowercase();
        if let Some(entry) = guard
            .iter()
            .find(|e| e.family == target && e.bold == bold && e.italic == italic)
        {
            return Some(Arc::clone(&entry.bytes));
        }
        if let Some(entry) = guard.iter().find(|e| e.family == target) {
            return Some(Arc::clone(&entry.bytes));
        }
        guard
            .iter()
            .find(|e| e.bold == bold && e.italic == italic)
            .or_else(|| guard.first())
            .map(|e| Arc::clone(&e.bytes))
    }
}

static HOST_FONT_DB: OnceLock<Arc<InMemoryHostFontDb>> = OnceLock::new();

fn host_font_db() -> Arc<InMemoryHostFontDb> {
    Arc::clone(HOST_FONT_DB.get_or_init(|| Arc::new(InMemoryHostFontDb::default())))
}

/// Registers a bundled/host TrueType or OpenType font face into the isolated in-memory slide font
/// registry.
pub fn register_host_slide_font(family: &str, bold: bool, italic: bool, sfnt_bytes: Arc<[u8]>) {
    host_font_db().register(family, bold, italic, sfnt_bytes);
}
