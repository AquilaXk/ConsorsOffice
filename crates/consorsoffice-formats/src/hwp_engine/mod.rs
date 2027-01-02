//! ConsorsOffice HWP 5.0 / HWPX engine adapter backed by `rhwp` (v0.9.3, MIT).
//!
//! All HWP 5.0 OLE2 / HWPX KS X 6101 parsing, encryption detection, deterministic serialization,
//! page layout, and SVG/PNG/PDF rendering route through `rhwp 0.9.3` under ConsorsOffice PD-262
//! Fail-Closed resource budgets and isolated host font registration.

pub(crate) mod char_fx;
pub(crate) mod chart;
pub(crate) mod chart_layout;
pub(crate) mod chart_render;
pub(crate) mod control_layout;
pub mod copilot_ops;
pub(crate) mod doc_meta;
pub(crate) mod encrypt;
pub mod eqedit;
mod eqedit_tokens;
pub(crate) mod field_roundtrip;
pub mod hwp5;
pub mod hwpx;
pub(crate) mod hwpx_equation_patch;
pub(crate) mod hwpx_parts;
pub(crate) mod hwpx_rich;
mod hwpx_unpack;
pub mod memo;
mod nested_controls;
pub(crate) mod nested_layout;
pub(crate) mod note_edit;
pub(crate) mod note_equation;
pub(crate) mod note_layout;
pub(crate) mod note_output;
pub(crate) mod note_props;
pub(crate) mod note_render;
pub(crate) mod note_render_image;
mod note_render_style;
pub(crate) mod object_props;
pub(crate) mod object_render;
pub(crate) mod paint_bridge;
mod preflight;
pub mod render;
pub mod rhwp_compat;
pub mod session;
#[doc(hidden)]
pub mod session_test_fixtures;
pub mod toc_index;

pub use control_layout::HwpControlLayoutItem;
pub use copilot_ops::{MAX_CELL_PARAGRAPHS, MAX_DOC_SHAPES};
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
pub use memo::{
    parse_hwpx_memos, patch_hwpx_with_memos, rebuild_memo_fields, remove_memo_field,
    validate_memo_shape, wrap_paragraph_range, HwpMemo, HwpMemoPathEntry, HwpMemoShape,
    DEFAULT_MEMO_LINE_WIDTH_MM, MAX_HW_MEMOS, MAX_HW_MEMO_META_BYTES, MAX_HW_MEMO_SHAPE_WIDTH,
    MAX_HW_MEMO_TEXT_BYTES,
};
pub use object_props::HeaderFooterKind;
pub use preflight::MAX_HWP_COMPRESSION_RATIO;
pub use render::{
    font_env_with_ttf, host_hwp_font_env, hwp_bytes_to_page_layer_tree,
    hwp_paint_document_to_page_layer_tree, layout_hwp_bytes, register_host_hwp_font,
    register_host_hwp_font_shared, register_user_host_hwp_font, render_hwp_first_page_png,
    render_hwp_page_svg, render_hwp_to_pdf, render_hwp_to_pdf_default, render_hwp_to_pngs,
    render_hwp_to_svgs, MAX_HOST_HWP_FONTS, MAX_HOST_HWP_FONT_TOTAL_BYTES,
};
pub use session::{
    decode_bounded_base64, encode_standard_base64, map_session_command_error,
    parse_table_page_break_value, register_session_host_font, render_equation_preview_svg,
    session_parse_limits, verify_hwp_bytes, HwpCachedParagraph, HwpCachedSection, HwpCachedTable,
    HwpCaretQuery, HwpCellPathStep, HwpCreateTableRequest, HwpDirectParagraphEntry,
    HwpDirectTableSummary, HwpDocumentImageEntry, HwpDocumentStatistics, HwpEditTurnDelta,
    HwpEditorCache, HwpEditorSession, HwpEnhancedOutline, HwpEnhancedOutlineItem,
    HwpEquationProperties, HwpHeaderFooterRef, HwpNoteRef, HwpOutlineSectionEntry,
    HwpOutlineStyleEntry, HwpPageInfo, HwpParagraphCursorPage, HwpParagraphCursorRequest,
    HwpSaveProtection, HwpSecurityLevel, HwpSessionSnapshot, HwpSetTablePropertiesRequest,
    HwpTablePageBreak, HwpTablePropertiesReport, HwpTableRowPatch, HwpTableRowReadCell,
    HwpTableRowsPage, HwpTableRowsPatchRequest, HwpTableRowsPatchResult, HwpTableRowsReadRequest,
    HwpVerifyReport, ZeroizingSecret, MAX_DIRECT_READ_BYTES, MAX_DIRECT_READ_PARAGRAPHS,
    MAX_DIRECT_READ_PARA_CHARS, MAX_ENHANCED_OUTLINE_BYTES, MAX_ENHANCED_OUTLINE_ITEMS,
    MAX_EQUATION_SCRIPT_LEN, MAX_HWP_SAVE_PASSWORD_CHARS, MAX_HWP_SESSION_BASE64_LEN,
    MAX_HWP_SESSION_BATCH_COMMANDS, MAX_HWP_SESSION_DELTA_TREES, MAX_HWP_SESSION_FONT_BASE64_LEN,
    MAX_HWP_SESSION_FONT_BYTES, MAX_HWP_SESSION_INITIAL_TREES, MAX_HWP_SESSION_INPUT_BYTES,
    MAX_HWP_SESSION_SNAPSHOTS, MAX_HWP_SESSION_SNAPSHOT_BYTES, MAX_TABLE_CELL_SPACING_HU,
    MAX_TABLE_PATCH_BYTES, MAX_TABLE_PATCH_CELLS, MAX_TABLE_PATCH_ROWS, MAX_TABLE_READ_BYTES,
    MAX_TABLE_READ_CELLS, MAX_TABLE_READ_ROWS, MULTI_PAGE_TABLE_ROW_THRESHOLD,
};
pub use toc_index::{
    compare_korean_dict, generate_hwp_index, generate_hwp_index_from_bytes, generate_hwp_toc,
    generate_hwp_toc_from_bytes, index_group_heading, HwpIndexEntry, HwpIndexGroup,
    HwpIndexOptions, HwpIndexResult, HwpTocEntry, HwpTocOptions, HwpTocResult, MAX_INDEX_ENTRIES,
    MAX_INDEX_PAGE_REFS_PER_TERM, MAX_INDEX_TERM_BYTES, MAX_INDEX_TOTAL_TEXT_BYTES, MAX_TOC_DEPTH,
    MAX_TOC_ENTRIES, MAX_TOC_ENTRY_TEXT_BYTES, MAX_TOC_INDEX_NESTING_DEPTH,
    MAX_TOC_INDEX_SCAN_PARAGRAPHS, MAX_TOC_TOTAL_TEXT_BYTES,
};

use crate::{ConsorsOfficeError, DocumentFormat, FormatDetector};
pub use rhwp_compat::model;
pub use rhwp_compat::{
    layout_document_to_paint_document, parse_bytes, ColorRef, Document, EditCommand,
    EncryptOptions, Hwp5SerializeOptions, HwpEngineError, HwpUnit, HwpxSerializeOptions, Margins,
    PaintDocument, ParseLimits, RenderProfile, SerializeFormat, SerializeOptions,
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

/// Maps an [`HwpEngineError`] to a neutral Korean [`ConsorsOfficeError`].
pub fn map_hwp2x_error(err: HwpEngineError, fallback_fmt: DocumentFormat) -> ConsorsOfficeError {
    if err.is_password_required() {
        return ConsorsOfficeError::EncryptedDocumentUnsupported(fallback_fmt);
    }
    if err.is_wrong_password() {
        return ConsorsOfficeError::WrongPassword;
    }
    let msg = err.to_string();
    let lower = msg.to_ascii_lowercase();
    if err.is_limit_exceeded() || lower.contains("limit") || lower.contains("exceed") {
        return ConsorsOfficeError::ResourceBudgetExceeded(format!(
            "한글 문서가 보안 상한을 초과했습니다: {msg}"
        ));
    }
    if err.is_security_violation()
        || lower.contains("traversal")
        || lower.contains("zip-slip")
        || lower.contains("dtd")
        || lower.contains("doctype")
        || lower.contains("security violation")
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

fn is_hwp2x_decryption_failure(err: &HwpEngineError) -> bool {
    if err.is_wrong_password() {
        return true;
    }
    match err.root_cause() {
        HwpEngineError::InvalidFormat(msg) => {
            let lower = msg.to_ascii_lowercase();
            lower.contains("wrongpassword")
                || lower.contains("wrong password")
                || lower.contains("checksum mismatch")
                || lower.contains("invalid pkcs#7 padding")
                || lower.contains("failed to inflate hwpx entry")
                || lower.contains("decryption failed")
        }
        _ => false,
    }
}

/// Validates untrusted HWP 5.0 / HWPX input bytes against ConsorsOffice PD-262 Fail-Closed
/// budgets (50 MiB render input cap, ZIP/DEFLATE 100:1 decompression ratio, entry/stream count
/// and byte caps, XML nesting depth 256 and DOCTYPE rejection, and encryption/DRM rejection)
/// before handing bytes to `rhwp::DocumentCore::from_bytes`.
pub fn preflight_hwp_render_bytes(bytes: &[u8]) -> Result<(), ConsorsOfficeError> {
    if bytes.is_empty() {
        return Err(ConsorsOfficeError::EmptyPayload);
    }
    let limits = render_parse_limits();
    if bytes.len() > limits.max_input_bytes {
        return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
            "한글 문서 크기({} 바이트)가 렌더링 보안 상한({} 바이트)을 초과했습니다.",
            bytes.len(),
            limits.max_input_bytes
        )));
    }
    let _ = preflight::preflight_hwpx_limits(bytes, None, &limits)?;
    let _ = preflight::preflight_hwp5_limits(bytes, None, &limits)?;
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
    let hwpx_encrypted = preflight::preflight_hwpx_limits(bytes, password, limits)?;
    let hwp5_encrypted = preflight::preflight_hwp5_limits(bytes, password, limits)?;
    rhwp_compat::io::parse_bytes_preflighted(bytes, password, limits).map_err(|err| {
        if password.is_some()
            && (hwpx_encrypted || hwp5_encrypted)
            && is_hwp2x_decryption_failure(&err)
        {
            ConsorsOfficeError::WrongPassword
        } else {
            map_hwp2x_error(err, fmt)
        }
    })
}

/// Returns `true` when `bytes` is a password-protected or encrypted HWP 5.0 / HWPX container.
pub fn is_hwp_encrypted(bytes: &[u8]) -> bool {
    preflight::is_hwp_encrypted_preflight(bytes)
}

/// Returns `true` when an HWP 5.0 container carries the distribution (`/ViewText`) flag.
pub(crate) fn is_hwp_distribution(bytes: &[u8]) -> bool {
    if !bytes.starts_with(&FormatDetector::OLE2_MAGIC) {
        return false;
    }
    crate::Ole2ContainerCodec::unpack(bytes)
        .ok()
        .and_then(|streams| {
            streams
                .iter()
                .find(|s| s.name.eq_ignore_ascii_case("FileHeader"))
                .and_then(|header| header.data.get(36..40))
                .map(|flags| {
                    u32::from_le_bytes([flags[0], flags[1], flags[2], flags[3]])
                        & crate::Ole2SecurityGuard::HWP5_FLAG_DISTRIBUTION
                        != 0
                })
        })
        .unwrap_or(false)
}

/// Reads the document encryption strength from container metadata without decrypting:
/// HWP 5.0 `EncryptVersion=4` key bits (or legacy compact AES-128) and HWPX manifest cipher URI.
pub(crate) fn detect_hwp_security_level(bytes: &[u8]) -> Option<HwpSecurityLevel> {
    if bytes.starts_with(&FormatDetector::OLE2_MAGIC) {
        let streams = crate::Ole2ContainerCodec::unpack(bytes).ok()?;
        let header = streams
            .iter()
            .find(|s| s.name.eq_ignore_ascii_case("FileHeader"))?;
        if header.data.len() < 48 {
            return None;
        }
        let flags = u32::from_le_bytes(header.data[36..40].try_into().ok()?);
        if (flags & crate::Ole2SecurityGuard::HWP5_FLAG_ENCRYPTED) == 0 {
            return None;
        }
        let encrypt_version = u32::from_le_bytes(header.data[44..48].try_into().ok()?);
        if encrypt_version != 4 {
            return Some(HwpSecurityLevel::Normal);
        }
        let block = streams
            .iter()
            .find(|s| s.name.eq_ignore_ascii_case("EncryptionInfo"))
            .map(|s| s.data.as_slice())
            .filter(|data| data.len() >= 64)
            .or_else(|| header.data.get(48..).filter(|data| data.len() >= 64))?;
        let key_bits = u32::from_le_bytes(block[4..8].try_into().ok()?);
        match key_bits {
            128 => Some(HwpSecurityLevel::Normal),
            256 => Some(HwpSecurityLevel::High),
            _ => None,
        }
    } else if bytes.starts_with(&FormatDetector::ZIP_MAGIC) {
        let policy = crate::ZipSecurityPolicy {
            max_entries: MAX_HWP_ENTRIES,
            max_single_entry_uncompressed_bytes: MAX_HWP_ENTRY_BYTES as u64,
            max_total_uncompressed_bytes: MAX_HWP_TOTAL_UNCOMPRESSED_BYTES as u64,
            max_compression_ratio: MAX_HWP_COMPRESSION_RATIO,
            binary_budget: None,
        };
        let entries = crate::ZipArchiveCodec::unpack_selected(bytes, &policy, |path| {
            path.trim_start_matches('/')
                .eq_ignore_ascii_case("META-INF/manifest.xml")
        })
        .ok()?;
        let manifest = entries.iter().find(|entry| {
            entry
                .path
                .trim_start_matches('/')
                .eq_ignore_ascii_case("META-INF/manifest.xml")
        })?;
        let text = String::from_utf8_lossy(&manifest.data).to_ascii_lowercase();
        if !text.contains("encryption-data") {
            return None;
        }
        if text.contains("aes256-cbc") {
            Some(HwpSecurityLevel::High)
        } else if text.contains("aes128-cbc") {
            Some(HwpSecurityLevel::Normal)
        } else {
            None
        }
    } else {
        None
    }
}

/// Re-packs HWPX bytes through [`crate::ZipArchiveCodec::pack_compressed`] (90:1 ratio guard,
/// `mimetype` Stored first per OCF/KS X 6101) so repetitive benign documents always reload cleanly
/// under the 100:1 PD-262 decompression ratio limit.
pub(crate) fn repack_hwpx_with_ratio_guard(bytes: &[u8]) -> Result<Vec<u8>, ConsorsOfficeError> {
    let policy = crate::ZipSecurityPolicy {
        max_entries: MAX_HWP_ENTRIES,
        max_single_entry_uncompressed_bytes: MAX_HWP_ENTRY_BYTES as u64,
        max_total_uncompressed_bytes: MAX_HWP_TOTAL_UNCOMPRESSED_BYTES as u64,
        max_compression_ratio: f64::INFINITY,
        binary_budget: None,
    };
    let entries = crate::ZipArchiveCodec::unpack(bytes, &policy)?;
    let mut ordered: Vec<(String, Vec<u8>)> = Vec::with_capacity(entries.len());
    let mut rest: Vec<(String, Vec<u8>)> = Vec::with_capacity(entries.len());
    for entry in entries {
        if entry.path == "mimetype" {
            ordered.push((entry.path, entry.data));
        } else {
            rest.push((entry.path, entry.data));
        }
    }
    ordered.extend(rest);
    crate::ZipArchiveCodec::pack_compressed(&ordered)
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
    let raw = rhwp_compat::serialize_document(doc, &opts)
        .map_err(|err| map_hwp2x_error(err, DocumentFormat::Hwpx))?;
    repack_hwpx_with_ratio_guard(&raw)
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
    rhwp_compat::serialize_document(doc, &opts)
        .map_err(|err| map_hwp2x_error(err, DocumentFormat::Hwp))
}

/// HWP 5.0 `/FileHeader` license flag bits (bytes `40..44`) matching `hwp2x::LicenseFlags`.
pub const HWP5_LICENSE_COPY_PROTECT: u32 = 1 << 1;
pub const HWP5_LICENSE_PRINT_PROTECT: u32 = 1 << 2;

/// Options for distribution (view-only) HWP 5.0 serialization (PD-1117).
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct HwpDistributionOptions {
    pub print_protect: bool,
    pub copy_protect: bool,
}

impl HwpDistributionOptions {
    pub const fn license_flags(self) -> u32 {
        let mut bits = 0u32;
        if self.copy_protect {
            bits |= HWP5_LICENSE_COPY_PROTECT;
        }
        if self.print_protect {
            bits |= HWP5_LICENSE_PRINT_PROTECT;
        }
        bits
    }
}

/// Serializes an [`hwp2x::Document`] into a distribution (view-only) HWP 5.0 binary.
/// The body sections are written under `/ViewText` with the distribution flag and the
/// per-section distribution stream encryption; no password is involved (PD-1117).
pub fn serialize_document_to_hwp5_distribution(
    doc: &Document,
) -> Result<Vec<u8>, ConsorsOfficeError> {
    serialize_document_to_hwp5_distribution_with_options(doc, HwpDistributionOptions::default())
}

/// Serializes an [`hwp2x::Document`] into a distribution HWP 5.0 binary and writes optional
/// `print_protect` / `copy_protect` bits into `/FileHeader` `license_flags` (bytes `40..44`).
pub fn serialize_document_to_hwp5_distribution_with_options(
    doc: &Document,
    dist_opts: HwpDistributionOptions,
) -> Result<Vec<u8>, ConsorsOfficeError> {
    let opts = SerializeOptions {
        format: SerializeFormat::Hwp5Distribution,
        hwp5: Hwp5SerializeOptions {
            compress: true,
            distribution: true,
            emit_summary_info: true,
            emit_preview_text: true,
            emit_contract_streams: true,
            use_seals: false,
            version_override: None,
        },
        ..SerializeOptions::for_format(SerializeFormat::Hwp5)
    };
    let mut bytes = rhwp_compat::serialize_document(doc, &opts)
        .map_err(|err| map_hwp2x_error(err, DocumentFormat::Hwp))?;
    if !chart::collect_charts_in_render_order(doc).is_empty() {
        bytes = chart::patch_hwp5_chart_records(&bytes)?;
    }
    let license_flags = dist_opts.license_flags();
    if license_flags != 0 {
        patch_hwp5_file_header_license_flags(&mut bytes, license_flags)?;
    }
    Ok(bytes)
}

/// Applies `license_flags` to `/FileHeader[40..44]` inside a freshly-serialized HWP 5.0 CFB buffer,
/// failing closed if the exact 256-byte `/FileHeader` stream is not unambiguously located.
fn patch_hwp5_file_header_license_flags(
    bytes: &mut [u8],
    license_flags: u32,
) -> Result<(), ConsorsOfficeError> {
    let streams = crate::Ole2ContainerCodec::unpack(bytes)?;
    let header_stream = streams
        .iter()
        .find(|s| s.name.eq_ignore_ascii_case("FileHeader"))
        .ok_or_else(|| {
            ConsorsOfficeError::CorruptedContainer(
                "배포용 HWP 파일에 FileHeader 스트림이 없습니다.".to_string(),
            )
        })?;
    if header_stream.data.len() != 256 {
        return Err(ConsorsOfficeError::CorruptedContainer(
            "배포용 HWP FileHeader 크기가 256바이트가 아닙니다.".to_string(),
        ));
    }
    let needle = header_stream.data.as_slice();
    let mut found: Option<usize> = None;
    for (idx, window) in bytes.windows(256).enumerate() {
        if window == needle {
            if found.is_some() {
                return Err(ConsorsOfficeError::CorruptedContainer(
                    "배포용 HWP FileHeader 위치를 유일하게 특정할 수 없습니다.".to_string(),
                ));
            }
            found = Some(idx);
        }
    }
    let offset = found.ok_or_else(|| {
        ConsorsOfficeError::CorruptedContainer(
            "배포용 HWP FileHeader 오프셋을 찾지 못했습니다.".to_string(),
        )
    })?;
    let existing = u32::from_le_bytes([
        bytes[offset + 40],
        bytes[offset + 41],
        bytes[offset + 42],
        bytes[offset + 43],
    ]);
    let merged = existing | license_flags;
    bytes[offset + 40..offset + 44].copy_from_slice(&merged.to_le_bytes());
    let verified_streams = crate::Ole2ContainerCodec::unpack(bytes)?;
    let verified = verified_streams
        .iter()
        .find(|s| s.name.eq_ignore_ascii_case("FileHeader"))
        .and_then(|s| s.data.get(40..44))
        .map(|b| u32::from_le_bytes([b[0], b[1], b[2], b[3]]))
        .unwrap_or(0);
    if (verified & license_flags) != license_flags {
        return Err(ConsorsOfficeError::CorruptedContainer(
            "배포용 HWP 제한 플래그 기록 검증에 실패했습니다.".to_string(),
        ));
    }
    Ok(())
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
    rhwp_compat::serialize_hwp5_encrypted(doc, password, opts)
        .map_err(|err| map_hwp2x_error(err, DocumentFormat::Hwp))
}

/// Serializes an [`hwp2x::Document`] into a password-encrypted HWPX package.
pub fn serialize_hwpx_encrypted_bytes(
    doc: &Document,
    password: &str,
    opts: &EncryptOptions,
) -> Result<Vec<u8>, ConsorsOfficeError> {
    rhwp_compat::serialize_hwpx_encrypted(doc, password, opts)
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
