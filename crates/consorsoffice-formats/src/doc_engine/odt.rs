//! ODT/OTT adapter backed by `docx4::formats::odf_rich` and `docx4-opc` under PD-262 security caps.

use docx4::formats::{
    export_docx_to_odt_rich, import_odt_rich_to_docx, parse_odf_meta_xml, OdfMetadata,
};

use crate::odf_hwpx_codecs::OdtUnpacked;
use crate::rich_word_features::MAX_PROPERTY_BYTES;
use crate::{ConsorsOfficeError, RichDocument};

use super::{
    consorsoffice_odf_limits, map_format_error, map_odf_error, open_opc_checked, pack_docx_rich,
    read_docx,
};

/// Decodes an `.odt` / `.ott` archive into a [`RichDocument`] via `docx4::formats::odf_rich`.
pub fn read_odt(bytes: &[u8]) -> Result<(RichDocument, Vec<String>), ConsorsOfficeError> {
    // Enforce PD-262 ZIP/OPC caps (4,096 entries, 64 MiB part, 256 MiB total, 100:1 ratio,
    // Zip-Slip, ASCII case-insensitive duplicates, DTD/XXE) before ODF conversion.
    let pkg = open_opc_checked(bytes)?;
    check_odt_pd262_budgets(&pkg)?;
    let limits = consorsoffice_odf_limits();
    let meta = pkg
        .part_bytes("meta.xml")
        .map(|mb| parse_odf_meta_xml(mb, limits).map_err(map_odf_error))
        .transpose()?;

    let docx_bytes = import_odt_rich_to_docx(bytes, None, limits).map_err(map_format_error)?;
    let (mut doc, warnings) = read_docx(&docx_bytes)?;

    if let Some(m) = meta {
        let trim_prop = |s: String| -> Option<String> {
            let t = s.trim();
            if t.is_empty() || t.len() > MAX_PROPERTY_BYTES {
                None
            } else {
                Some(t.to_string())
            }
        };
        if doc.title.trim().is_empty() {
            if let Some(t) = m.title.and_then(trim_prop) {
                doc.title = t;
            }
        }
        if doc.properties.author.is_empty() {
            if let Some(v) = m.creator.and_then(trim_prop) {
                doc.properties.author = v;
            }
        }
        if doc.properties.subject.is_empty() {
            if let Some(v) = m.subject.and_then(trim_prop) {
                doc.properties.subject = v;
            }
        }
        if doc.properties.comments.is_empty() {
            if let Some(v) = m.description.and_then(trim_prop) {
                doc.properties.comments = v;
            }
        }
        if doc.properties.keywords.is_empty() && !m.keywords.is_empty() {
            let joined = m.keywords.join(", ");
            if let Some(v) = trim_prop(joined) {
                doc.properties.keywords = v;
            }
        }
    }

    Ok((doc, warnings))
}

/// Enforces PD-262 Fail-Closed budgets on ODT `content.xml` and `META-INF/manifest.xml` before
/// handing off to `docx4::formats::odf_rich` (encrypted ODF manifest rejection, note/comment/
/// revision counts, active comment nesting depth, and table-cell repeat fan-out).
fn check_odt_pd262_budgets(pkg: &docx4_opc::OpcPackage) -> Result<(), ConsorsOfficeError> {
    if let Some(manifest) = pkg.part_bytes("META-INF/manifest.xml") {
        if let Ok(xml) = std::str::from_utf8(manifest) {
            if xml.contains("encryption-data") {
                return Err(ConsorsOfficeError::EncryptedDocumentUnsupported(
                    crate::DocumentFormat::Odt,
                ));
            }
        }
    }
    if let Some(content) = pkg.part_bytes("content.xml") {
        if let Ok(xml) = std::str::from_utf8(content) {
            if xml.matches("<text:note ").count() > crate::rich_notes::MAX_NOTES_PER_DOCUMENT {
                return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                    "ODT 각주·미주 개수가 보안 상한을 초과했습니다.".to_string(),
                ));
            }
            if xml.matches("<text:changed-region").count()
                > crate::rich_notes::MAX_REVISIONS_PER_DOCUMENT
            {
                return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                    "ODT 변경 추적 개수가 보안 상한을 초과했습니다.".to_string(),
                ));
            }
            let mut active_cmts = 0usize;
            for tok in xml.split('<').skip(1) {
                if tok.starts_with("office:annotation ") || tok.starts_with("office:annotation>") {
                    active_cmts += 1;
                    if active_cmts > crate::rich_notes::MAX_ACTIVE_COMMENT_RANGES {
                        return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                            "ODT 중첩 메모 범위가 보안 상한을 초과했습니다.".to_string(),
                        ));
                    }
                } else if tok.starts_with("office:annotation-end") {
                    active_cmts = active_cmts.saturating_sub(1);
                }
            }
            // Reject hostile table:number-columns-repeated cell / image / paragraph / span fan-out bombs.
            let mut total_repeated_cells = 0u64;
            let mut total_cell_images = 0u64;
            let mut total_cell_paras = 0u64;
            let mut total_cell_spans = 0u64;
            let mut rest = xml;
            while let Some(cell_pos) = rest.find("<table:table-cell") {
                let cell_slice = &rest[cell_pos..];
                let Some(tag_end) = cell_slice.find('>') else {
                    break;
                };
                let open_tag = &cell_slice[..tag_end];
                let self_closing = open_tag.ends_with('/');
                let repeat = open_tag
                    .find("table:number-columns-repeated=\"")
                    .and_then(|p| {
                        let after = &open_tag[p + "table:number-columns-repeated=\"".len()..];
                        after.find('"').and_then(|e| after[..e].parse::<u64>().ok())
                    })
                    .unwrap_or(1);
                if repeat > 10_000 {
                    return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                        "ODT 반복 셀 수가 보안 상한을 초과했습니다.".to_string(),
                    ));
                }
                total_repeated_cells = total_repeated_cells.saturating_add(repeat);
                if total_repeated_cells > 200_000 {
                    return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                        "ODT 표 셀 총수가 보안 상한을 초과했습니다.".to_string(),
                    ));
                }
                if self_closing {
                    rest = &cell_slice[tag_end + 1..];
                    continue;
                }
                let inner_start = tag_end + 1;
                let (inner, next_offset) =
                    match cell_slice[inner_start..].find("</table:table-cell>") {
                        Some(end) => (
                            &cell_slice[inner_start..inner_start + end],
                            inner_start + end + "</table:table-cell>".len(),
                        ),
                        None => (&cell_slice[inner_start..], cell_slice.len()),
                    };
                if repeat > 1 {
                    let imgs = inner.matches("<draw:image").count() as u64;
                    total_cell_images =
                        total_cell_images.saturating_add(imgs.saturating_mul(repeat));
                    if total_cell_images > crate::MAX_IMAGES_PER_DOCUMENT as u64 {
                        return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                            "ODT 반복 셀 이미지 수가 보안 상한을 초과했습니다.".to_string(),
                        ));
                    }
                    let paras = inner.matches("<text:p").count() as u64;
                    total_cell_paras =
                        total_cell_paras.saturating_add(paras.saturating_mul(repeat));
                    if total_cell_paras > 1_000_000 {
                        return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                            "ODT 반복 셀 문단 수가 보안 상한을 초과했습니다.".to_string(),
                        ));
                    }
                    let spans = inner.matches("<text:span").count() as u64;
                    total_cell_spans =
                        total_cell_spans.saturating_add(spans.saturating_mul(repeat));
                    if total_cell_spans > 1_000_000 {
                        return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                            "ODT 반복 셀 서식 구간 수가 보안 상한을 초과했습니다.".to_string(),
                        ));
                    }
                }
                rest = &cell_slice[next_offset..];
            }
        }
    }
    Ok(())
}

fn odf_metadata_for(doc: &RichDocument) -> OdfMetadata {
    let mut meta = OdfMetadata::default();
    if !doc.title.trim().is_empty() {
        meta.title = Some(doc.title.clone());
    }
    if !doc.properties.author.is_empty() {
        meta.creator = Some(doc.properties.author.clone());
    }
    if !doc.properties.subject.is_empty() {
        meta.subject = Some(doc.properties.subject.clone());
    }
    if !doc.properties.comments.is_empty() {
        meta.description = Some(doc.properties.comments.clone());
    }
    if !doc.properties.keywords.is_empty() {
        meta.keywords = doc
            .properties
            .keywords
            .split(',')
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToString::to_string)
            .collect();
    }
    meta
}

/// Encodes a [`RichDocument`] into `.odt` bytes via `docx4::formats::odf_rich` with PD-262
/// ratio-guarded DEFLATE packaging (`mimetype` stored first).
pub fn pack_odt_rich(doc: &RichDocument) -> Result<Vec<u8>, ConsorsOfficeError> {
    let entries = odt_rich_entries(doc)?;
    crate::ZipArchiveCodec::pack_compressed(&entries)
}

fn repack_generated_odt(odt_bytes: &[u8]) -> Result<Vec<(String, Vec<u8>)>, ConsorsOfficeError> {
    let mut limits = super::consorsoffice_opc_limits();
    limits.max_compression_ratio = usize::MAX;
    let pkg = docx4_opc::OpcPackage::open(odt_bytes, &limits).map_err(super::map_opc_error)?;
    let mut entries = Vec::with_capacity(pkg.entries.len());
    if let Some(mt) = pkg.part_bytes("mimetype") {
        entries.push(("mimetype".to_string(), mt.to_vec()));
    }
    for (name, payload) in &pkg.entries {
        if name != "mimetype" {
            entries.push((name.clone(), payload.bytes().to_vec()));
        }
    }
    Ok(entries)
}

/// Builds ODT ZIP entries (with `mimetype` first) for thumbnail embedding via `docx4`.
pub fn odt_rich_entries(doc: &RichDocument) -> Result<Vec<(String, Vec<u8>)>, ConsorsOfficeError> {
    let docx_bytes = pack_docx_rich(doc)?;
    let meta = odf_metadata_for(doc);
    let odt_bytes =
        export_docx_to_odt_rich(&docx_bytes, None, Some(&meta)).map_err(map_format_error)?;
    repack_generated_odt(&odt_bytes)
}

/// Packs flat `(title, paragraphs, tables)` into `.odt` bytes via `docx4::formats::odf_rich`.
pub fn pack_odt_flat(
    title: &str,
    paragraphs: &[String],
    tables: &[Vec<Vec<String>>],
) -> Result<Vec<u8>, ConsorsOfficeError> {
    let payload = crate::office_codecs::OoxmlDocxPayload {
        title: title.to_string(),
        paragraphs: paragraphs.to_vec(),
        tables: tables.to_vec(),
    };
    let docx_bytes = super::pack_docx_flat(&payload)?;
    let meta = OdfMetadata {
        title: (!title.trim().is_empty()).then(|| title.to_string()),
        ..OdfMetadata::default()
    };
    let odt_bytes =
        export_docx_to_odt_rich(&docx_bytes, None, Some(&meta)).map_err(map_format_error)?;
    let entries = repack_generated_odt(&odt_bytes)?;
    crate::ZipArchiveCodec::pack_compressed(&entries)
}

/// Unpacks `.odt` bytes into flat `(title, paragraphs, tables)` via `docx4::formats::odf_rich`.
pub fn unpack_odt_flat(bytes: &[u8]) -> Result<OdtUnpacked, ConsorsOfficeError> {
    let (doc, _) = read_odt(bytes)?;
    let model = doc.to_universal_model();
    let title = if model.title.trim().is_empty() {
        "ODT 문서".to_string()
    } else {
        model.title
    };
    Ok((title, model.paragraphs, model.tables))
}
