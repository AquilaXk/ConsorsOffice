//! Document engine adapter backed by `docx4` (v0.9.0, pure Rust).
//!
//! Replaces the legacy in-tree `.docx`/`.dotx`/`.odt`/`.ott`/`.rtf`/`.doc` codecs and provides
//! direct `docx4-layout` + `docx4-pdf` PDF 1.7 export with isolated `SharedFontDb` Korean TrueType
//! font injection, `b:Sources` bibliography/citation updates, and tabular mail-merge.
//!
//! All untrusted container and XML entry points clamp `docx4` security limits to ConsorsOffice
//! PD-262 Fail-Closed budgets and map upstream errors into neutral Korean [`ConsorsOfficeError`]
//! messages.

pub mod docbin;
pub mod docx_read;
mod docx_read_helpers;
pub mod docx_write;
pub(crate) mod docx_write_helpers;
pub mod odt;
pub mod pdf;
pub mod rtf;

use std::collections::BTreeMap;

use docx4::formats::{FormatError as Docx4FormatError, OdfError, OdfLimits, RtfError, RtfLimits};
use docx4::{
    BibliographyCatalog, BibliographyLimits, BibliographyStyle, Docx, DocxDiagnostic,
    TabularMailMergeResult,
};
use docx4_docbin::cfb::{CfbError, CfbLimits};
use docx4_docbin::{DocBinError, DocWriteLimits};
use docx4_opc::{OpcError, OpcPackage, PackageLimits};
use docx4_xml::{XmlError, XmlLimits};

use crate::ConsorsOfficeError;

/// PD-262 maximum ZIP/OPC/ODF/CFB entries allowed in a document container.
pub const PD262_MAX_ENTRIES: usize = 4_096;
/// PD-262 maximum uncompressed bytes for a single container part or stream (64 MiB).
pub const PD262_MAX_ENTRY_BYTES: usize = 64 * 1024 * 1024;
/// PD-262 maximum total uncompressed bytes across a container (256 MiB).
pub const PD262_MAX_TOTAL_BYTES: usize = 256 * 1024 * 1024;
/// PD-262 maximum ZIP compression ratio ceiling (100:1).
pub const PD262_MAX_COMPRESSION_RATIO: usize = 100;
/// PD-262 maximum XML nesting depth.
pub const PD262_MAX_XML_DEPTH: usize = 256;
/// PD-262 maximum nested `<w:tbl>` depth.
pub const PD262_MAX_TABLE_DEPTH: usize = 24;
/// PD-262 maximum XML nodes per part.
pub const PD262_MAX_XML_NODES: usize = 4_000_000;
/// PD-262 maximum RTF group nesting depth.
pub const PD262_MAX_RTF_GROUP_DEPTH: usize = 128;
/// PD-262 maximum blocks parsed from RTF/ODT.
pub const PD262_MAX_DOC_BLOCKS: usize = 200_000;
/// PD-262 maximum mail-merge records per call.
pub const PD262_MAX_MAIL_MERGE_RECORDS: usize = 10_000;

/// Returns `docx4-xml` Fail-Closed limits clamped to ConsorsOffice PD-262 caps.
#[must_use]
pub fn consorsoffice_xml_limits() -> XmlLimits {
    XmlLimits {
        max_depth: PD262_MAX_XML_DEPTH,
        max_table_depth: PD262_MAX_TABLE_DEPTH,
        max_attributes_per_element: 1_024,
        max_nodes: PD262_MAX_XML_NODES,
        max_cdata_bytes: 16 * 1024 * 1024,
    }
}

/// Returns strict `docx4-opc` [`PackageLimits`] clamped to ConsorsOffice PD-262 budgets.
#[must_use]
pub fn consorsoffice_opc_limits() -> PackageLimits {
    PackageLimits {
        max_entries: PD262_MAX_ENTRIES,
        max_part_uncompressed_bytes: PD262_MAX_ENTRY_BYTES,
        max_total_uncompressed_bytes: PD262_MAX_TOTAL_BYTES,
        max_compression_ratio: PD262_MAX_COMPRESSION_RATIO,
        block_macros: true,
        validate_media_magic: true,
        eager_validate_all_xml: true,
        allow_dangling_internal_rels: false,
        allow_external_images: true,
        quarantine_external_beacons: true,
        xml_limits: consorsoffice_xml_limits(),
    }
}

/// Returns reader-compatible `docx4-opc` [`PackageLimits`] clamped to ConsorsOffice PD-262 caps.
///
/// Keeps ZIP-bomb (100:1), entry-flood (4,096), size (64 MiB / 256 MiB), Zip-Slip, ASCII
/// case-insensitive duplicate part, DTD/XXE, macro, altChunk script, and active external beacon
/// protections active while tolerating optional unreferenced parts and missing media targets
/// during document open.
#[must_use]
pub fn consorsoffice_opc_reader_limits() -> PackageLimits {
    PackageLimits {
        max_entries: PD262_MAX_ENTRIES,
        max_part_uncompressed_bytes: PD262_MAX_ENTRY_BYTES,
        max_total_uncompressed_bytes: PD262_MAX_TOTAL_BYTES,
        max_compression_ratio: PD262_MAX_COMPRESSION_RATIO,
        block_macros: true,
        validate_media_magic: false,
        eager_validate_all_xml: false,
        allow_dangling_internal_rels: true,
        allow_external_images: true,
        quarantine_external_beacons: true,
        xml_limits: consorsoffice_xml_limits(),
    }
}

/// Returns `docx4-cfb` [`CfbLimits`] clamped to ConsorsOffice PD-262 caps.
#[must_use]
pub const fn consorsoffice_cfb_limits() -> CfbLimits {
    CfbLimits {
        max_container_bytes: PD262_MAX_TOTAL_BYTES,
        max_stream_bytes: PD262_MAX_ENTRY_BYTES,
        max_directory_entries: PD262_MAX_ENTRIES,
        max_chain_steps: 262_144,
    }
}

/// Returns `docx4-formats` [`OdfLimits`] clamped to ConsorsOffice PD-262 caps.
#[must_use]
pub const fn consorsoffice_odf_limits() -> OdfLimits {
    OdfLimits {
        max_zip_bytes: PD262_MAX_TOTAL_BYTES,
        max_xml_bytes: PD262_MAX_ENTRY_BYTES,
        max_xml_depth: PD262_MAX_XML_DEPTH,
        max_xml_elements: PD262_MAX_XML_NODES,
        max_entries: PD262_MAX_ENTRIES,
        max_repeated_cells: 256,
    }
}

/// Returns `docx4-formats` [`RtfLimits`] clamped to ConsorsOffice PD-262 caps.
#[must_use]
pub const fn consorsoffice_rtf_limits() -> RtfLimits {
    RtfLimits {
        max_input_bytes: PD262_MAX_ENTRY_BYTES,
        max_group_depth: PD262_MAX_RTF_GROUP_DEPTH,
        max_blocks: PD262_MAX_DOC_BLOCKS,
        max_bin_bytes: 16 * 1024 * 1024,
        max_images: 1_024,
    }
}

/// Returns `docx4-docbin` [`DocWriteLimits`] clamped to ConsorsOffice PD-262 caps.
#[must_use]
pub fn consorsoffice_doc_write_limits() -> DocWriteLimits {
    DocWriteLimits::default()
        .with_max_paragraphs(PD262_MAX_DOC_BLOCKS)
        .with_max_tables(65_535)
        .with_max_text_units(8_388_608)
        .with_max_output_bytes(PD262_MAX_ENTRY_BYTES)
}

/// Maps `docx4-xml` errors into neutral Korean [`ConsorsOfficeError`] values.
pub fn map_xml_error(err: XmlError) -> ConsorsOfficeError {
    match err {
        XmlError::DtdForbidden => ConsorsOfficeError::XxeOrExternalEntityDetected,
        XmlError::DepthLimitExceeded { .. }
        | XmlError::TableDepthLimitExceeded { .. }
        | XmlError::AttributeLimitExceeded { .. }
        | XmlError::NodeLimitExceeded { .. }
        | XmlError::CdataLimitExceeded { .. } => ConsorsOfficeError::ResourceBudgetExceeded(
            "문서 XML 구조가 허용된 보안 상한을 초과했습니다.".to_string(),
        ),
        _ => ConsorsOfficeError::CorruptedContainer(
            "문서 XML 구문이 손상되었거나 올바르지 않습니다.".to_string(),
        ),
    }
}

/// Maps `docx4-opc` errors into neutral Korean [`ConsorsOfficeError`] values.
pub fn map_opc_error(err: OpcError) -> ConsorsOfficeError {
    match err {
        OpcError::EntryFlood { .. } => ConsorsOfficeError::ResourceBudgetExceeded(
            "문서 압축 컨테이너의 항목 수가 보안 상한(4,096개)을 초과했습니다.".to_string(),
        ),
        OpcError::PartTooLarge { .. } => ConsorsOfficeError::ResourceBudgetExceeded(
            "문서 컨테이너 내부 항목 크기가 보안 상한(64 MiB)을 초과했습니다.".to_string(),
        ),
        OpcError::TotalSizeLimitExceeded { .. } | OpcError::ArchiveLimitExceeded(_) => {
            ConsorsOfficeError::ResourceBudgetExceeded(
                "문서 컨테이너의 전체 해제 크기가 보안 상한(256 MiB)을 초과했습니다.".to_string(),
            )
        }
        OpcError::CompressionRatioBomb { .. } => ConsorsOfficeError::ResourceBudgetExceeded(
            "문서 압축 비율이 보안 상한(100:1)을 초과했습니다.".to_string(),
        ),
        OpcError::PathTraversalOrInvalidName(_) => ConsorsOfficeError::SecurityViolation(
            "문서 압축 컨테이너에 허용되지 않는 경로가 포함되어 있습니다.".to_string(),
        ),
        OpcError::DuplicatePartName(_) => ConsorsOfficeError::SecurityViolation(
            "문서 압축 컨테이너에 중복된 항목 경로가 포함되어 있습니다.".to_string(),
        ),
        OpcError::MacroContentForbidden(_) => ConsorsOfficeError::SecurityViolation(
            "문서에 허용되지 않는 매크로 데이터가 포함되어 있습니다.".to_string(),
        ),
        OpcError::ActiveScriptInAltChunk(_) => ConsorsOfficeError::SecurityViolation(
            "문서에 허용되지 않는 활성 스크립트가 포함되어 있습니다.".to_string(),
        ),
        OpcError::ForbiddenExternalRelationship { .. } => ConsorsOfficeError::SecurityViolation(
            "문서에 허용되지 않는 외부 참조가 포함되어 있습니다.".to_string(),
        ),
        OpcError::EncryptedZipEntryForbidden(_) => ConsorsOfficeError::SecurityViolation(
            "암호화된 ZIP 항목은 직접 열 수 없습니다.".to_string(),
        ),
        OpcError::Xml(xml_err) => map_xml_error(xml_err),
        _ => ConsorsOfficeError::CorruptedContainer(
            "문서 압축 컨테이너가 손상되었거나 읽을 수 없습니다.".to_string(),
        ),
    }
}

/// Maps `docx4` diagnostics into neutral Korean [`ConsorsOfficeError`] values.
pub fn map_docx_diagnostic(diag: DocxDiagnostic) -> ConsorsOfficeError {
    match diag.code {
        "E_OPC_B1_ZIP_BOMB"
        | "E_OPC_B2_ENTRY_FLOOD"
        | "E_XML_B4_TABLE_DEPTH_BOMB"
        | "E_BIB_LIMIT"
        | "E_MAIL_MERGE_LIMIT" => ConsorsOfficeError::ResourceBudgetExceeded(
            "문서 크기 또는 구조가 허용된 보안 상한을 초과했습니다.".to_string(),
        ),
        "E_XML_B5_DTD_FORBIDDEN" => ConsorsOfficeError::XxeOrExternalEntityDetected,
        "E_OPC_B6_PATH_TRAVERSAL"
        | "E_OPC_B7_EXTERNAL_BEACON"
        | "E_OPC_B8_MACRO_FORBIDDEN"
        | "E_OPC_B8_ALTCHUNK_SCRIPT" => ConsorsOfficeError::SecurityViolation(
            "문서에 보안 정책상 허용되지 않는 요소가 포함되어 있습니다.".to_string(),
        ),
        "E_EXPORT_PDF" => ConsorsOfficeError::CorruptedContainer(
            "문서를 PDF로 내보내는 중 오류가 발생했습니다.".to_string(),
        ),
        _ => {
            let msg = diag.message.to_ascii_lowercase();
            if msg.contains("duplicate") {
                ConsorsOfficeError::SecurityViolation(
                    "문서 압축 컨테이너에 중복된 항목 경로가 포함되어 있습니다.".to_string(),
                )
            } else if msg.contains("doctype") || msg.contains("dtd") {
                ConsorsOfficeError::XxeOrExternalEntityDetected
            } else if msg.contains("limit") || msg.contains("exceed") || msg.contains("ratio") {
                ConsorsOfficeError::ResourceBudgetExceeded(
                    "문서 크기 또는 항목 수가 보안 상한을 초과했습니다.".to_string(),
                )
            } else {
                ConsorsOfficeError::CorruptedContainer(
                    "문서를 해석할 수 없습니다. 파일이 손상되었는지 확인하세요.".to_string(),
                )
            }
        }
    }
}

/// Maps `docx4-cfb` errors into neutral Korean [`ConsorsOfficeError`] values.
pub fn map_cfb_error(err: CfbError) -> ConsorsOfficeError {
    match err {
        CfbError::SectorClaimedTwice { .. } => ConsorsOfficeError::SecurityViolation(
            "OLE2 컨테이너의 섹터가 여러 스트림에 중복 할당되었습니다.".to_string(),
        ),
        CfbError::DirectoryBomb { .. } | CfbError::StreamTooLarge { .. } => {
            ConsorsOfficeError::ResourceBudgetExceeded(
                "OLE2 문서 크기 또는 항목 수가 보안 상한을 초과했습니다.".to_string(),
            )
        }
        CfbError::FatChainCycle { .. } => ConsorsOfficeError::CorruptedContainer(
            "OLE2 컨테이너 섹터 체인에 순환 오류가 있습니다.".to_string(),
        ),
        _ => ConsorsOfficeError::CorruptedContainer(
            "OLE2 문서 컨테이너가 손상되었거나 읽을 수 없습니다.".to_string(),
        ),
    }
}

/// Maps `docx4-docbin` errors into neutral Korean [`ConsorsOfficeError`] values.
pub fn map_docbin_error(err: DocBinError) -> ConsorsOfficeError {
    match err {
        DocBinError::Cfb(cfb_err) => map_cfb_error(cfb_err),
        DocBinError::EncryptedPasswordRequired => {
            ConsorsOfficeError::EncryptedDocumentUnsupported(crate::DocumentFormat::Doc)
        }
        DocBinError::InvalidPasswordVerifier => ConsorsOfficeError::WrongPassword,
        DocBinError::WriteLimitExceeded(_) => ConsorsOfficeError::ResourceBudgetExceeded(
            "DOC 저장 출력이 허용된 보안 상한을 초과했습니다.".to_string(),
        ),
        _ => ConsorsOfficeError::CorruptedContainer(
            "DOC 바이너리 문서를 읽거나 변환할 수 없습니다.".to_string(),
        ),
    }
}

/// Maps `docx4-formats` ODF errors into neutral Korean [`ConsorsOfficeError`] values.
pub fn map_odf_error(err: OdfError) -> ConsorsOfficeError {
    match err {
        OdfError::InputTooLarge { .. } | OdfError::TooManyEntries { .. } => {
            ConsorsOfficeError::ResourceBudgetExceeded(
                "ODT 문서 크기 또는 항목 수가 보안 상한을 초과했습니다.".to_string(),
            )
        }
        OdfError::XmlParse(ref detail)
            if detail.contains("DtdForbidden")
                || detail.to_ascii_lowercase().contains("doctype") =>
        {
            ConsorsOfficeError::XxeOrExternalEntityDetected
        }
        _ => ConsorsOfficeError::CorruptedContainer(
            "ODT 문서가 손상되었거나 읽을 수 없습니다.".to_string(),
        ),
    }
}

/// Maps `docx4-formats` RTF errors into neutral Korean [`ConsorsOfficeError`] values.
pub fn map_rtf_error(err: RtfError) -> ConsorsOfficeError {
    match err {
        RtfError::InputTooLarge { .. }
        | RtfError::MaxGroupDepthExceeded { .. }
        | RtfError::BinaryPayloadExceedsLimit { .. }
        | RtfError::MaxBlocksExceeded { .. } => ConsorsOfficeError::ResourceBudgetExceeded(
            "RTF 문서 크기 또는 중첩 깊이가 보안 상한을 초과했습니다.".to_string(),
        ),
        _ => ConsorsOfficeError::CorruptedContainer(
            "RTF 문서가 손상되었거나 읽을 수 없습니다.".to_string(),
        ),
    }
}

/// Maps `docx4-formats` generic codec errors into neutral Korean [`ConsorsOfficeError`] values.
pub fn map_format_error(err: Docx4FormatError) -> ConsorsOfficeError {
    let raw = err.as_str().to_ascii_lowercase();
    if raw.contains("doctype") || raw.contains("dtd") {
        ConsorsOfficeError::XxeOrExternalEntityDetected
    } else if raw.contains("duplicate") || raw.contains("traversal") {
        ConsorsOfficeError::SecurityViolation(
            "문서에 보안 정책상 허용되지 않는 구조가 포함되어 있습니다.".to_string(),
        )
    } else if raw.contains("exceed") || raw.contains("limit") || raw.contains("ratio") {
        ConsorsOfficeError::ResourceBudgetExceeded(
            "문서 크기 또는 항목 수가 보안 상한을 초과했습니다.".to_string(),
        )
    } else {
        ConsorsOfficeError::CorruptedContainer(
            "문서 형식을 변환하는 중 오류가 발생했습니다.".to_string(),
        )
    }
}

/// Validates every XML/RELS part inside `pkg` against DTD/XXE declarations (Fail-Closed).
fn validate_package_xml_parts(pkg: &OpcPackage) -> Result<(), ConsorsOfficeError> {
    for name in pkg.entries.keys() {
        let lower = name.to_ascii_lowercase();
        if lower.ends_with(".xml") || lower.ends_with(".rels") {
            if let Some(bytes) = pkg.part_bytes(name) {
                if let Ok(text) = std::str::from_utf8(bytes) {
                    crate::XmlSanitizer::validate_safe_xml(text)?;
                }
            }
        }
    }
    Ok(())
}

/// Checks Fail-Closed DOCX structural budgets that `docx4` permits more generously than PD-262
/// (`word/numbering.xml` definition count, `<w:sdt>` nesting depth, and note/comment counts).
fn check_docx_pd262_part_budgets(pkg: &OpcPackage) -> Result<(), ConsorsOfficeError> {
    const MAX_NUMBERING_DEFS: usize = 4_096;
    const MAX_SDT_NESTING: usize = 16;
    const MAX_MC_NESTING: usize = 16;

    if let Some(num_bytes) = pkg.part_bytes("word/numbering.xml") {
        if let Ok(xml) = std::str::from_utf8(num_bytes) {
            let num_defs = xml.matches("<w:num ").count()
                + xml.matches("<w:num>").count()
                + xml.matches("<w:abstractNum ").count()
                + xml.matches("<w:abstractNum>").count();
            if num_defs > MAX_NUMBERING_DEFS {
                return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                    "문서 번호 매기기 정의 수가 허용 상한을 초과했습니다.".to_string(),
                ));
            }
        }
    }
    if let Some(fn_bytes) = pkg.part_bytes("word/footnotes.xml") {
        if let Ok(xml) = std::str::from_utf8(fn_bytes) {
            if xml.matches("<w:footnote ").count() > crate::rich_notes::MAX_NOTES_PER_DOCUMENT {
                return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                    "문서 각주 개수가 보안 상한을 초과했습니다.".to_string(),
                ));
            }
        }
    }
    if let Some(en_bytes) = pkg.part_bytes("word/endnotes.xml") {
        if let Ok(xml) = std::str::from_utf8(en_bytes) {
            if xml.matches("<w:endnote ").count() > crate::rich_notes::MAX_NOTES_PER_DOCUMENT {
                return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                    "문서 미주 개수가 보안 상한을 초과했습니다.".to_string(),
                ));
            }
        }
    }
    if let Some(cm_bytes) = pkg.part_bytes("word/comments.xml") {
        if let Ok(xml) = std::str::from_utf8(cm_bytes) {
            if xml.matches("<w:comment ").count() > crate::rich_notes::MAX_COMMENTS_PER_DOCUMENT {
                return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                    "문서 메모 개수가 보안 상한을 초과했습니다.".to_string(),
                ));
            }
        }
    }
    let main_part = pkg.main_document_part_name();
    if let Some(doc_bytes) = pkg.part_bytes(&main_part) {
        if let Ok(xml) = std::str::from_utf8(doc_bytes) {
            let rev_count = xml.matches("<w:ins ").count()
                + xml.matches("<w:ins>").count()
                + xml.matches("<w:del ").count()
                + xml.matches("<w:del>").count();
            if rev_count > crate::rich_notes::MAX_REVISIONS_PER_DOCUMENT {
                return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                    "문서 변경 추적 개수가 보안 상한을 초과했습니다.".to_string(),
                ));
            }
            // Active nested comment ranges budget
            let mut active_cmts = 0usize;
            for tok in xml.split('<').skip(1) {
                if tok.starts_with("w:commentRangeStart") {
                    active_cmts += 1;
                    if active_cmts > crate::rich_notes::MAX_ACTIVE_COMMENT_RANGES {
                        return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                            "중첩된 메모 범위가 보안 상한을 초과했습니다.".to_string(),
                        ));
                    }
                } else if tok.starts_with("w:commentRangeEnd") {
                    active_cmts = active_cmts.saturating_sub(1);
                }
            }
            let check_nesting = |needle: &str, max_depth: usize, msg: &str| {
                let mut depth = 0usize;
                let mut rest = xml;
                while let Some(pos) = rest.find(needle) {
                    let prefix = &rest[..pos];
                    let after = &rest[pos + needle.len()..];
                    let next_delim = after
                        .as_bytes()
                        .first()
                        .is_some_and(|&b| matches!(b, b'>' | b' ' | b'\t' | b'\r' | b'\n' | b'/'));
                    if next_delim && (prefix.ends_with(':') || prefix.ends_with('<')) {
                        if prefix.ends_with("</")
                            || prefix
                                .rsplit_once('<')
                                .is_some_and(|(_, tag)| tag.starts_with('/'))
                        {
                            depth = depth.saturating_sub(1);
                        } else {
                            depth += 1;
                            if depth > max_depth {
                                return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                                    msg.to_string(),
                                ));
                            }
                        }
                    }
                    rest = after;
                }
                Ok(())
            };
            check_nesting(
                "sdt",
                MAX_SDT_NESTING,
                "문서 콘텐츠 컨트롤(SDT) 중첩 깊이가 보안 상한을 초과했습니다.",
            )?;
            check_nesting(
                "AlternateContent",
                MAX_MC_NESTING,
                "문서 AlternateContent 중첩 깊이가 보안 상한을 초과했습니다.",
            )?;
        }
    }
    Ok(())
}

/// Opens a ZIP/OPC package through `docx4-opc` enforcing ConsorsOffice PD-262 Fail-Closed budgets.
pub fn open_opc_checked(bytes: &[u8]) -> Result<OpcPackage, ConsorsOfficeError> {
    let pkg = OpcPackage::open(bytes, &consorsoffice_opc_reader_limits()).map_err(map_opc_error)?;
    validate_package_xml_parts(&pkg)?;
    Ok(pkg)
}

/// Opens a `.docx`/`.dotx` package through `docx4::Docx` under ConsorsOffice PD-262 budgets.
pub fn open_docx_checked(bytes: &[u8]) -> Result<Docx, ConsorsOfficeError> {
    let docx = Docx::open_bytes_with_limits(bytes, &consorsoffice_opc_reader_limits())
        .map_err(map_docx_diagnostic)?;
    let main_part = docx.package.main_document_part_name();
    if docx.package.part_bytes(&main_part).is_none() {
        return Err(ConsorsOfficeError::CorruptedContainer(
            "DOCX 컨테이너에 본문 파트(word/document.xml)가 없습니다.".to_string(),
        ));
    }
    let root = docx.document.root_qname.as_str();
    if root != "w:document" && !root.ends_with(":document") && root != "document" {
        return Err(ConsorsOfficeError::CorruptedContainer(
            "DOCX 본문 파트가 올바른 WordprocessingML 문서가 아닙니다.".to_string(),
        ));
    }
    validate_package_xml_parts(&docx.package)?;
    check_docx_pd262_part_budgets(&docx.package)?;
    Ok(docx)
}

/// Reads the ECMA-376 `<b:Sources>` bibliography catalog from `.docx` bytes via `docx4`.
pub fn parse_docx_bibliography(
    docx_bytes: &[u8],
) -> Result<Option<BibliographyCatalog>, ConsorsOfficeError> {
    let docx = open_docx_checked(docx_bytes)?;
    let limits = BibliographyLimits::default();
    docx.bibliography_with_limits(&limits)
        .map_err(map_docx_diagnostic)
}

/// Writes an ECMA-376 `<b:Sources>` bibliography catalog into `.docx` bytes via `docx4`.
pub fn set_docx_bibliography(
    docx_bytes: &[u8],
    catalog: &BibliographyCatalog,
) -> Result<Vec<u8>, ConsorsOfficeError> {
    let mut docx = open_docx_checked(docx_bytes)?;
    docx.set_bibliography(catalog)
        .map_err(map_docx_diagnostic)?;
    docx.save_bytes().map_err(map_docx_diagnostic)
}

/// Updates all `CITATION` and `BIBLIOGRAPHY` fields in `.docx` bytes from its `b:Sources` part.
pub fn update_docx_bibliography_fields(
    docx_bytes: &[u8],
    style_override: Option<BibliographyStyle>,
) -> Result<(Vec<u8>, usize), ConsorsOfficeError> {
    let mut docx = open_docx_checked(docx_bytes)?;
    let updated = docx
        .update_citations_and_bibliography(style_override)
        .map_err(map_docx_diagnostic)?;
    let out = docx.save_bytes().map_err(map_docx_diagnostic)?;
    Ok((out, updated))
}

/// Executes a tabular mail-merge (`MERGEFIELD`, `IF`, `NEXT`, `NEXTIF`, `SKIPIF`) over `.docx`
/// bytes via `docx4`, clamping `max_records` to [`PD262_MAX_MAIL_MERGE_RECORDS`].
pub fn execute_docx_mail_merge(
    docx_bytes: &[u8],
    rows: &[BTreeMap<String, String>],
    max_records: usize,
) -> Result<TabularMailMergeResult, ConsorsOfficeError> {
    let docx = open_docx_checked(docx_bytes)?;
    let cap = max_records.min(PD262_MAX_MAIL_MERGE_RECORDS);
    docx.execute_tabular_mail_merge(rows, cap)
        .map_err(map_docx_diagnostic)
}

pub use docbin::{pack_doc_flat, pack_doc_rich, read_doc, unpack_doc_flat};
pub(crate) use docx_read::read_math;
pub use docx_read::{checked_omml, read_docx, unpack_docx_flat};
pub use docx_write::{docx_rich_entries, pack_docx_flat, pack_docx_rich};
pub use odt::{odt_rich_entries, pack_odt_flat, pack_odt_rich, read_odt, unpack_odt_flat};
pub use pdf::{
    build_isolated_font_registry, export_document_bytes_to_pdf, export_docx_to_pdf,
    export_rich_to_pdf, BundledFontDb,
};
pub use rtf::{decode_rtf_flat, encode_rtf_flat, encode_rtf_rich, read_rtf};
