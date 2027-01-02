//! ConsorsOffice SLIDE engine adapter backed by `pptx5` (v0.9.2).
//!
//! All PresentationML (`.pptx`/`.ppsx`/`.potx`), OASIS ODF Presentation (`.odp`), legacy MS-PPT
//! (`.ppt` OLE2/CFB), DrawingML theme package (`.thmx`), slide PDF 1.7 export (Slides / Notes /
//! Handouts 1–9 + Color / Grayscale / PureBlackAndWhite + TrueType subsetting), and slide PNG
//! rasterization run through this adapter, enforcing ConsorsOffice PD-262 security budgets,
//! isolated host fonts (`OpenOptions::with_isolated_fonts(true)`), and neutral Korean errors.

pub mod legacy_ppt;
pub mod odp;
pub mod oss_backend;
pub mod pdf;
pub mod pptx;
pub mod thmx;
pub mod view_props;

use std::sync::{Arc, OnceLock, RwLock};

use pptx5::engine::{ArchiveLimits, EngineError, OpenOptions, PresentationSession, SharedFontDb};
use pptx5::opc::{ExternalRelationshipPolicy, OpcError, ZipSecurityPolicy};
use pptx5::xml::XmlError;

use crate::{ConsorsOfficeError, DocumentFormat};

pub use legacy_ppt::{
    pack_legacy_ppt, ppt_legacy_slides_loss, ppt_save_loss, unpack_legacy_ppt, PptSaveLoss,
};
pub use odp::{pack_odp_rich, unpack_odp, unpack_odp_rich};
pub use pdf::{
    encode_slide_pdf, encode_slide_pdf_with_options, export_pptx_to_pdf,
    export_pptx_to_pdf_with_layout, render_slide_first_png, SlideColorMode, SlidePdfLayout,
    SlidePdfOptions,
};
pub use pptx::{
    pack_pptx, pack_pptx_rich, unpack_pptx, unpack_pptx_rich, validate_ooxml_package,
    OoxmlIntegrityCheck, OoxmlIntegrityIssue, OoxmlIntegrityReport, OoxmlPackageKind,
    MAX_INTEGRITY_ISSUES,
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

/// Primary category axis DrawingML ID shared by chart writers.
pub(crate) const AX_ID_CAT: &str = "64052224";
/// Primary value axis DrawingML ID shared by chart writers.
pub(crate) const AX_ID_VAL: &str = "64055552";

/// Returns the `pptx5` [`ArchiveLimits`] clamped to ConsorsOffice PD-262 caps.
pub const fn consorsoffice_pptx5_limits() -> ArchiveLimits {
    ArchiveLimits {
        max_entries: MAX_SLIDE_ZIP_ENTRIES,
        max_single_entry_bytes: MAX_SLIDE_ENTRY_BYTES,
        max_total_uncompressed_bytes: MAX_SLIDE_TOTAL_BYTES,
    }
}

/// Returns the `pptx5` [`ZipSecurityPolicy`] clamped to ConsorsOffice PD-262 caps with
/// external relationship quarantine (`file:`, `smb:`, UNC) and ASCII case-insensitive duplicate
/// part rejection.
pub fn consorsoffice_pptx5_zip_policy() -> ZipSecurityPolicy {
    ZipSecurityPolicy {
        max_entries: MAX_SLIDE_ZIP_ENTRIES,
        max_single_entry_bytes: MAX_SLIDE_ENTRY_BYTES,
        max_total_uncompressed_bytes: MAX_SLIDE_TOTAL_BYTES,
        max_compression_ratio: MAX_SLIDE_COMPRESSION_RATIO,
        reject_encrypted: true,
        reject_zip64: true,
        reject_path_traversal: true,
        reject_duplicates: true,
        reject_overlapping_entries: true,
        external_relationships: ExternalRelationshipPolicy::Quarantine,
    }
}

struct RegisteredFontFace {
    family: String,
    bold: bool,
    italic: bool,
    bytes: Arc<[u8]>,
}

/// Host font database holding bundled/injected TrueType faces in memory so `pptx5` sessions run
/// strictly isolated (`isolated_fonts = true`, zero implicit system disk probes).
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
}

impl SharedFontDb for InMemoryHostFontDb {
    fn query_font(&self, family: &str, bold: bool, italic: bool) -> Option<(Arc<[u8]>, usize)> {
        let guard = self.faces.read().ok()?;
        if guard.is_empty() {
            return None;
        }
        let target = family.trim().to_ascii_lowercase();
        if let Some(entry) = guard
            .iter()
            .find(|e| e.family == target && e.bold == bold && e.italic == italic)
        {
            return Some((Arc::clone(&entry.bytes), 0));
        }
        if let Some(entry) = guard.iter().find(|e| e.family == target) {
            return Some((Arc::clone(&entry.bytes), 0));
        }
        guard
            .iter()
            .find(|e| e.bold == bold && e.italic == italic)
            .or_else(|| guard.first())
            .map(|e| (Arc::clone(&e.bytes), 0))
    }
}

static HOST_FONT_DB: OnceLock<Arc<InMemoryHostFontDb>> = OnceLock::new();

fn host_font_db() -> Arc<InMemoryHostFontDb> {
    Arc::clone(HOST_FONT_DB.get_or_init(|| Arc::new(InMemoryHostFontDb::default())))
}

/// Registers a bundled/host TrueType or OpenType font face into the isolated `pptx5` font DB.
pub fn register_host_slide_font(family: &str, bold: bool, italic: bool, sfnt_bytes: Arc<[u8]>) {
    host_font_db().register(family, bold, italic, sfnt_bytes);
}

/// Returns [`OpenOptions`] enforcing PD-262 ZIP budgets, `isolated_fonts = true`, and the
/// ConsorsOffice in-memory [`SharedFontDb`].
pub fn consorsoffice_pptx5_open_options() -> OpenOptions {
    let db: Arc<dyn SharedFontDb> = host_font_db();
    OpenOptions::default()
        .with_zip_policy(consorsoffice_pptx5_zip_policy())
        .with_isolated_fonts(true)
        .with_shared_font_db(db)
}

/// Builds [`OpenOptions`] with an additional caller-provided TrueType face while keeping
/// `isolated_fonts = true` and PD-262 ZIP caps.
pub(crate) fn open_options_with_extra_font(ttf: Option<&[u8]>) -> OpenOptions {
    let Some(bytes) = ttf else {
        return consorsoffice_pptx5_open_options();
    };
    let local = Arc::new(InMemoryHostFontDb::default());
    if let Ok(guard) = host_font_db().faces.read() {
        for entry in guard.iter() {
            local.register(
                &entry.family,
                entry.bold,
                entry.italic,
                Arc::clone(&entry.bytes),
            );
        }
    }
    let shared: Arc<[u8]> = Arc::from(bytes.to_vec().into_boxed_slice());
    local.register("맑은 고딕", false, false, Arc::clone(&shared));
    local.register("Noto Sans KR", false, false, shared);
    let db: Arc<dyn SharedFontDb> = local;
    OpenOptions::default()
        .with_zip_policy(consorsoffice_pptx5_zip_policy())
        .with_isolated_fonts(true)
        .with_shared_font_db(db)
}

/// Opens a decrypted `.pptx`/`.ppsx`/`.potx` buffer in a `pptx5` [`PresentationSession`] with
/// PD-262 caps and isolated host fonts.
pub fn open_pptx5_session(bytes: &[u8]) -> Result<PresentationSession, ConsorsOfficeError> {
    if crate::encrypted_container::is_ole2_offcrypto_encrypted(bytes) {
        return Err(ConsorsOfficeError::EncryptedDocumentUnsupported(
            DocumentFormat::Pptx,
        ));
    }
    PresentationSession::open_with_options(bytes, &consorsoffice_pptx5_open_options())
        .map_err(map_engine_error)
}

/// Maps a `pptx5` [`OpcError`] to a neutral Korean [`ConsorsOfficeError`].
pub(crate) fn map_opc_error(err: OpcError) -> ConsorsOfficeError {
    match err {
        OpcError::LimitExceeded(msg) => {
            if msg.contains("ratio") || msg.contains("compression") {
                ConsorsOfficeError::SecurityViolation(
                    "프레젠테이션 압축 파일이 허용된 압축비 상한(100:1)을 초과했습니다."
                        .to_string(),
                )
            } else {
                ConsorsOfficeError::ResourceBudgetExceeded(
                    "프레젠테이션 컨테이너가 허용 한도(엔트리 4,096개, 항목당 64 MiB, 합계 256 MiB)를 초과했습니다."
                        .to_string(),
                )
            }
        }
        OpcError::MalformedZip(msg) => {
            if msg.contains("traversal")
                || msg.contains("path")
                || msg.contains("duplicate")
                || msg.contains("overlapping")
                || msg.contains("absolute")
            {
                ConsorsOfficeError::SecurityViolation(
                    "프레젠테이션 압축 파일에 허용되지 않는 경로 또는 중복 항목이 포함되어 있습니다."
                        .to_string(),
                )
            } else if msg.contains("encrypted") {
                ConsorsOfficeError::EncryptedDocumentUnsupported(DocumentFormat::Pptx)
            } else {
                ConsorsOfficeError::CorruptedContainer(
                    "프레젠테이션 컨테이너가 손상되었습니다.".to_string(),
                )
            }
        }
        OpcError::UnsafeExternalRelationship(_) => ConsorsOfficeError::SecurityViolation(
            "프레젠테이션에 허용되지 않는 외부 관계 경로가 포함되어 있습니다.".to_string(),
        ),
        OpcError::UnsupportedCompression(_) => ConsorsOfficeError::CorruptedContainer(
            "지원하지 않는 프레젠테이션 압축 방식입니다.".to_string(),
        ),
        OpcError::PartNotFound(_) | OpcError::CodecFailure(_) | _ => {
            ConsorsOfficeError::CorruptedContainer(
                "프레젠테이션 필수 구성 요소를 읽지 못했습니다.".to_string(),
            )
        }
    }
}

/// Maps a `pptx5` [`XmlError`] to a neutral Korean [`ConsorsOfficeError`].
pub(crate) fn map_xml_error(err: XmlError) -> ConsorsOfficeError {
    match err {
        XmlError::ForbiddenConstruct(_) | XmlError::ForbiddenControlChar(_) => {
            ConsorsOfficeError::SecurityViolation(
                "프레젠테이션 XML에 허용되지 않는 DTD·개체 선언 또는 제어 문자가 포함되어 있습니다."
                    .to_string(),
            )
        }
        XmlError::LimitExceeded(_) => ConsorsOfficeError::ResourceBudgetExceeded(
            "프레젠테이션 XML 구조가 허용된 깊이 또는 크기 상한을 초과했습니다.".to_string(),
        ),
        _ => ConsorsOfficeError::CorruptedContainer(
            "프레젠테이션 XML 구문이 손상되었습니다.".to_string(),
        ),
    }
}

/// Maps any `pptx5` [`EngineError`] to a neutral Korean [`ConsorsOfficeError`].
pub(crate) fn map_engine_error(err: EngineError) -> ConsorsOfficeError {
    match err {
        EngineError::Opc(e) => map_opc_error(e),
        EngineError::Xml(e) => map_xml_error(e),
        EngineError::InvalidSlideIndex(_) | EngineError::ShapeNotFound(_) => {
            ConsorsOfficeError::InvalidArgument(
                "유효하지 않은 슬라이드 또는 도형 참조입니다.".to_string(),
            )
        }
        EngineError::MissingStructure(msg) => {
            if msg.contains("encrypted") || msg.contains("Encrypted") {
                ConsorsOfficeError::EncryptedDocumentUnsupported(DocumentFormat::Ppt)
            } else {
                ConsorsOfficeError::CorruptedContainer(
                    "프레젠테이션 필수 구조가 누락되었거나 손상되었습니다.".to_string(),
                )
            }
        }
        _ => ConsorsOfficeError::CorruptedContainer(
            "프레젠테이션을 처리하지 못했습니다.".to_string(),
        ),
    }
}
