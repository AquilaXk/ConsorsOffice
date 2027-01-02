//! Pure-Rust Open-Source Document Engine (`quick-xml` + `zip` + `parley` + `taffy` + `paint_ir`
//! + `font_layer` + `docx_patcher` + `pdf-writer`), with **zero `docx4` dependencies**.
//!
//! Provides `.docx`/`.dotx`/`.odt`/`.ott`/`.rtf`/`.doc` codecs, direct PDF 1.7 export with
//! isolated [`BundledFontDb`], ECMA-376 `b:Sources` bibliography/citation helpers, and tabular
//! mail-merge. All untrusted container and XML entry points enforce ConsorsOffice PD-262
//! Fail-Closed budgets and return neutral Korean [`ConsorsOfficeError`] messages.

pub mod bib_merge;
pub mod docbin;
pub mod docx_read;
mod docx_read_helpers;
pub mod docx_write;
pub(crate) mod docx_write_helpers;
pub mod odt;
pub mod opc;
pub mod oss_backend;
pub mod pdf;
pub mod rtf;
pub mod wml;

use std::borrow::Cow;
use std::collections::BTreeMap;

use crate::ConsorsOfficeError;

use opc::OpcPackage;
use wml::Docx;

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

/// Validates DOCX XML bytes against the active DOC engine's strict PD-262 XML limits using
/// `quick-xml` (zero `docx4` dependencies).
pub fn validate_xml_bytes_strict(bytes: &[u8]) -> Result<(), ConsorsOfficeError> {
    opc::validate_xml_bytes_strict(bytes)
}

/// Strictly decodes an XML/RELS part from UTF-8 (optional BOM) or UTF-16LE/BE (BOM).
/// Non-UTF-8 / invalid surrogate bytes fail closed with [`ConsorsOfficeError::InvalidUtf8`].
pub(crate) fn decode_xml_part_strict<'a>(
    bytes: &'a [u8],
    part_name: &str,
) -> Result<Cow<'a, str>, ConsorsOfficeError> {
    if let Some(rest) = bytes.strip_prefix(&[0xEF, 0xBB, 0xBF]) {
        return std::str::from_utf8(rest).map(Cow::Borrowed).map_err(|_| {
            ConsorsOfficeError::InvalidUtf8(format!("문서 XML 파트 UTF-8 오류: {part_name}"))
        });
    }
    if let Some(rest) = bytes.strip_prefix(&[0xFF, 0xFE]) {
        if !rest.len().is_multiple_of(2) {
            return Err(ConsorsOfficeError::InvalidUtf8(format!(
                "문서 XML 파트 UTF-16LE 길이 오류: {part_name}"
            )));
        }
        return crate::utf16_swar::decode_utf16le_swar(rest)
            .map(Cow::Owned)
            .map_err(|_| {
                ConsorsOfficeError::InvalidUtf8(format!("문서 XML 파트 UTF-16LE 오류: {part_name}"))
            });
    }
    if let Some(rest) = bytes.strip_prefix(&[0xFE, 0xFF]) {
        if !rest.len().is_multiple_of(2) {
            return Err(ConsorsOfficeError::InvalidUtf8(format!(
                "문서 XML 파트 UTF-16BE 길이 오류: {part_name}"
            )));
        }
        return crate::utf16_swar::decode_utf16be_swar(rest)
            .map(Cow::Owned)
            .map_err(|_| {
                ConsorsOfficeError::InvalidUtf8(format!("문서 XML 파트 UTF-16BE 오류: {part_name}"))
            });
    }
    std::str::from_utf8(bytes).map(Cow::Borrowed).map_err(|_| {
        ConsorsOfficeError::InvalidUtf8(format!("문서 XML 파트 UTF-8 오류: {part_name}"))
    })
}

/// Validates every XML/RELS part inside `pkg` for strict UTF-8/UTF-16 decoding and DTD/XXE
/// declarations (Fail-Closed).
fn validate_package_xml_parts(pkg: &OpcPackage) -> Result<(), ConsorsOfficeError> {
    for name in pkg.entries.keys() {
        let lower = name.to_ascii_lowercase();
        if lower.ends_with(".xml") || lower.ends_with(".rels") {
            if let Some(bytes) = pkg.part_bytes(name) {
                match validate_xml_bytes_strict(bytes) {
                    Ok(()) => {}
                    Err(ConsorsOfficeError::CorruptedContainer(_)) => {
                        // Malformed syntax in optional parts (e.g. bibliography XML) is handled
                        // by each part's parser (fail-closed for core WML/ODT/rels parts, warning
                        // for optional bibliography parts); all PD-262 security, encoding, and
                        // budget errors fail closed here.
                    }
                    Err(e) => return Err(e),
                }
            }
        }
    }
    Ok(())
}

/// Looks up a part in `pkg` case-insensitively (exact path first, then ASCII case-insensitive).
pub(crate) fn part_bytes_ci<'a>(pkg: &'a OpcPackage, target: &str) -> Option<(&'a str, &'a [u8])> {
    let trimmed = target.trim_start_matches('/');
    if let Some((k, v)) = pkg.entries.get_key_value(trimmed) {
        return Some((k.as_str(), v.bytes()));
    }
    pkg.entries
        .iter()
        .find(|(k, _)| k.trim_start_matches('/').eq_ignore_ascii_case(trimmed))
        .map(|(k, v)| (k.as_str(), v.bytes()))
}

fn resolve_opc_rel_target(base_part: &str, target: &str) -> String {
    let t = target.trim();
    if let Some(abs) = t.strip_prefix('/') {
        return abs.to_string();
    }
    let dir = base_part.rsplit_once('/').map_or("", |(d, _)| d);
    let mut stack: Vec<&str> = if dir.is_empty() {
        Vec::new()
    } else {
        dir.split('/').collect()
    };
    for seg in t.split('/') {
        match seg {
            "" | "." => {}
            ".." => {
                stack.pop();
            }
            other => stack.push(other),
        }
    }
    stack.join("/")
}

fn rels_part_for(part: &str) -> String {
    match part.rsplit_once('/') {
        Some((dir, file)) => format!("{dir}/_rels/{file}.rels"),
        None => format!("_rels/{part}.rels"),
    }
}

fn find_docx_rel_targets(
    pkg: &OpcPackage,
    base_part: &str,
) -> Result<BTreeMap<String, Vec<String>>, ConsorsOfficeError> {
    let mut by_type: BTreeMap<String, Vec<String>> = BTreeMap::new();
    let rels_path = rels_part_for(base_part);
    let Some((actual_name, rels_bytes)) = part_bytes_ci(pkg, &rels_path) else {
        return Ok(by_type);
    };
    let xml = decode_xml_part_strict(rels_bytes, actual_name)?;
    let mut reader = crate::xml_stream::XmlReader::new(&xml);
    while let Some(ev) = reader.next_event()? {
        if let crate::xml_stream::XmlEvent::Start { name, attrs } = ev {
            if name.rsplit(':').next() == Some("Relationship") {
                let is_external = attrs
                    .get("TargetMode")
                    .is_some_and(|m| m.eq_ignore_ascii_case("External"));
                if is_external {
                    continue;
                }
                if let (Some(ty), Some(target)) = (attrs.get("Type"), attrs.get("Target")) {
                    let resolved = resolve_opc_rel_target(base_part, &target);
                    by_type
                        .entry(ty.to_ascii_lowercase())
                        .or_default()
                        .push(resolved);
                }
            }
        }
    }
    Ok(by_type)
}

fn collect_part_paths<'a>(
    pkg: &'a OpcPackage,
    rels: &BTreeMap<String, Vec<String>>,
    rel_suffix: &str,
    default_path: &str,
) -> Vec<&'a str> {
    let mut paths: Vec<&'a str> = Vec::new();
    for (ty, targets) in rels {
        if ty.ends_with(rel_suffix) {
            for target in targets {
                if let Some((actual, _)) = part_bytes_ci(pkg, target) {
                    if !paths.contains(&actual) {
                        paths.push(actual);
                    }
                }
            }
        }
    }
    if let Some((actual, _)) = part_bytes_ci(pkg, default_path) {
        if !paths.contains(&actual) {
            paths.push(actual);
        }
    }
    paths
}

fn xml_local(name: &str) -> &str {
    name.rsplit(':').next().unwrap_or(name)
}

/// Checks Fail-Closed DOCX structural budgets using streaming XML parsing.
fn check_docx_pd262_part_budgets(pkg: &OpcPackage) -> Result<(), ConsorsOfficeError> {
    const MAX_NUMBERING_DEFS: usize = 4_096;
    const MAX_SDT_NESTING: usize = 16;
    const MAX_MC_NESTING: usize = 16;

    let main_part_raw = pkg.main_document_part_name();
    let main_part = part_bytes_ci(pkg, &main_part_raw)
        .map(|(k, _)| k)
        .unwrap_or(main_part_raw.as_str());
    let rels = find_docx_rel_targets(pkg, main_part)?;

    let mut num_defs = 0usize;
    for path in collect_part_paths(pkg, &rels, "/numbering", "word/numbering.xml") {
        if let Some(bytes) = pkg.part_bytes(path) {
            let xml = decode_xml_part_strict(bytes, path)?;
            let mut reader = crate::xml_stream::XmlReader::new(&xml);
            while let Some(ev) = reader.next_event()? {
                if let crate::xml_stream::XmlEvent::Start { name, .. } = ev {
                    if matches!(xml_local(name), "num" | "abstractNum") {
                        num_defs += 1;
                        if num_defs > MAX_NUMBERING_DEFS {
                            return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                                "문서 번호 매기기 정의 수가 허용 상한을 초과했습니다.".to_string(),
                            ));
                        }
                    }
                }
            }
        }
    }

    let mut footnote_count = 0usize;
    for path in collect_part_paths(pkg, &rels, "/footnotes", "word/footnotes.xml") {
        if let Some(bytes) = pkg.part_bytes(path) {
            let xml = decode_xml_part_strict(bytes, path)?;
            let mut reader = crate::xml_stream::XmlReader::new(&xml);
            while let Some(ev) = reader.next_event()? {
                if let crate::xml_stream::XmlEvent::Start { name, .. } = ev {
                    if xml_local(name) == "footnote" {
                        footnote_count += 1;
                        if footnote_count > crate::rich_notes::MAX_NOTES_PER_DOCUMENT {
                            return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                                "문서 각주 개수가 보안 상한을 초과했습니다.".to_string(),
                            ));
                        }
                    }
                }
            }
        }
    }

    let mut endnote_count = 0usize;
    for path in collect_part_paths(pkg, &rels, "/endnotes", "word/endnotes.xml") {
        if let Some(bytes) = pkg.part_bytes(path) {
            let xml = decode_xml_part_strict(bytes, path)?;
            let mut reader = crate::xml_stream::XmlReader::new(&xml);
            while let Some(ev) = reader.next_event()? {
                if let crate::xml_stream::XmlEvent::Start { name, .. } = ev {
                    if xml_local(name) == "endnote" {
                        endnote_count += 1;
                        if endnote_count > crate::rich_notes::MAX_NOTES_PER_DOCUMENT {
                            return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                                "문서 미주 개수가 보안 상한을 초과했습니다.".to_string(),
                            ));
                        }
                    }
                }
            }
        }
    }

    let mut comment_count = 0usize;
    for path in collect_part_paths(pkg, &rels, "/comments", "word/comments.xml") {
        if let Some(bytes) = pkg.part_bytes(path) {
            let xml = decode_xml_part_strict(bytes, path)?;
            let mut reader = crate::xml_stream::XmlReader::new(&xml);
            while let Some(ev) = reader.next_event()? {
                if let crate::xml_stream::XmlEvent::Start { name, .. } = ev {
                    if xml_local(name) == "comment" {
                        comment_count += 1;
                        if comment_count > crate::rich_notes::MAX_COMMENTS_PER_DOCUMENT {
                            return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                                "문서 메모 개수가 보안 상한을 초과했습니다.".to_string(),
                            ));
                        }
                    }
                }
            }
        }
    }

    if let Some((actual_main, doc_bytes)) = part_bytes_ci(pkg, main_part) {
        let xml = decode_xml_part_strict(doc_bytes, actual_main)?;
        let may_have_budgeted_nodes = xml.contains("ins")
            || xml.contains("del")
            || xml.contains("commentRange")
            || xml.contains("sdt")
            || xml.contains("AlternateContent");
        if may_have_budgeted_nodes {
            let mut reader = crate::xml_stream::XmlReader::new(&xml);
            let mut rev_count = 0usize;
            let mut active_cmts = 0usize;
            let mut sdt_depth = 0usize;
            let mut mc_depth = 0usize;
            while let Some(ev) = reader.next_event()? {
                match ev {
                    crate::xml_stream::XmlEvent::Start { name, .. } => match xml_local(name) {
                        "ins" | "del" => {
                            rev_count += 1;
                            if rev_count > crate::rich_notes::MAX_REVISIONS_PER_DOCUMENT {
                                return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                                    "문서 변경 추적 개수가 보안 상한을 초과했습니다.".to_string(),
                                ));
                            }
                        }
                        "commentRangeStart" => {
                            active_cmts += 1;
                            if active_cmts > crate::rich_notes::MAX_ACTIVE_COMMENT_RANGES {
                                return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                                    "중첩된 메모 범위가 보안 상한을 초과했습니다.".to_string(),
                                ));
                            }
                        }
                        "commentRangeEnd" => {
                            active_cmts = active_cmts.saturating_sub(1);
                        }
                        "sdt" => {
                            sdt_depth += 1;
                            if sdt_depth > MAX_SDT_NESTING {
                                return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                                    "문서 콘텐츠 컨트롤(SDT) 중첩 깊이가 보안 상한을 초과했습니다."
                                        .to_string(),
                                ));
                            }
                        }
                        "AlternateContent" => {
                            mc_depth += 1;
                            if mc_depth > MAX_MC_NESTING {
                                return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                                    "문서 AlternateContent 중첩 깊이가 보안 상한을 초과했습니다."
                                        .to_string(),
                                ));
                            }
                        }
                        _ => {}
                    },
                    crate::xml_stream::XmlEvent::End(name) => match xml_local(name) {
                        "sdt" => sdt_depth = sdt_depth.saturating_sub(1),
                        "AlternateContent" => mc_depth = mc_depth.saturating_sub(1),
                        _ => {}
                    },
                    crate::xml_stream::XmlEvent::Text(_) => {}
                }
            }
        }
    }
    Ok(())
}

/// Opens a ZIP/OPC package enforcing ConsorsOffice PD-262 Fail-Closed budgets.
pub fn open_opc_checked(bytes: &[u8]) -> Result<OpcPackage, ConsorsOfficeError> {
    let pkg = OpcPackage::open(bytes)?;
    validate_package_xml_parts(&pkg)?;
    Ok(pkg)
}

/// Opens a `.docx`/`.dotx` package under ConsorsOffice PD-262 budgets.
pub fn open_docx_checked(bytes: &[u8]) -> Result<Docx, ConsorsOfficeError> {
    if crate::encrypted_container::is_ole2_offcrypto_encrypted(bytes) {
        return Err(ConsorsOfficeError::EncryptedDocumentUnsupported(
            crate::DocumentFormat::Docx,
        ));
    }
    let docx = Docx::open_bytes(bytes)?;
    validate_package_xml_parts(&docx.package)?;
    check_docx_pd262_part_budgets(&docx.package)?;
    Ok(docx)
}

pub use bib_merge::{
    execute_docx_mail_merge, parse_docx_bibliography, set_docx_bibliography,
    update_docx_bibliography_fields, BibliographyCatalog, BibliographyStyle, MergedDocument,
    TabularMailMergeResult,
};
pub use docbin::{pack_doc_flat, pack_doc_rich, read_doc, unpack_doc_flat};
pub(crate) use docx_read::read_math;
pub use docx_read::{checked_omml, read_docx, unpack_docx_flat};
pub use docx_write::{docx_rich_entries, pack_docx_flat, pack_docx_rich};
pub use odt::{odt_rich_entries, pack_odt_flat, pack_odt_rich, read_odt, unpack_odt_flat};
pub use pdf::{
    build_isolated_font_registry, export_document_bytes_to_pdf, export_docx_to_pdf,
    export_rich_to_pdf, BundledFontDb, IsolatedFontRegistry,
};
pub use rtf::{decode_rtf_flat, encode_rtf_flat, encode_rtf_rich, read_rtf};
