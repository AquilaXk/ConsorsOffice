//! ODT/OTT adapter backed by `doc_engine::opc` and `quick-xml` under PD-262 Fail-Closed budgets
//! with full ConsorsOffice `RichDocument` read/write parity.

pub(crate) mod read;
mod read_defaults;
mod read_frame;
mod read_notes;
mod read_styles;
mod read_table;
pub(crate) mod write;
mod write_helpers;
mod write_notes;

use std::collections::HashSet;

use crate::encrypted_container::check_zip_manifest_encryption;
use crate::odf_hwpx_codecs::OdtUnpacked;
use crate::rich_word_features::MAX_PROPERTY_BYTES;
use crate::xml_stream::{attr, XmlEvent, XmlReader};
use crate::{ConsorsOfficeError, DocumentFormat, RichDocument, ZipArchiveEntry};

use super::opc::OpcPackage;
use super::{decode_xml_part_strict, open_opc_checked, part_bytes_ci, validate_xml_bytes_strict};

#[derive(Default)]
struct OdfMeta {
    title: Option<String>,
    creator: Option<String>,
    subject: Option<String>,
    description: Option<String>,
    keywords: Vec<String>,
}

fn parse_odf_meta_xml(bytes: &[u8]) -> Result<OdfMeta, ConsorsOfficeError> {
    let xml = decode_xml_part_strict(bytes, "meta.xml")?;
    let mut meta = OdfMeta::default();
    let mut active: Option<&'static str> = None;
    let mut buf = String::new();
    for ev in XmlReader::new(&xml) {
        match ev? {
            XmlEvent::Start { name, .. } => {
                buf.clear();
                active = match name {
                    "dc:title" => Some("title"),
                    "dc:creator" | "meta:initial-creator" => Some("creator"),
                    "dc:subject" => Some("subject"),
                    "dc:description" => Some("description"),
                    "meta:keyword" => Some("keyword"),
                    _ => None,
                };
            }
            XmlEvent::Text(t) if active.is_some() => {
                if buf.len().saturating_add(t.len()) <= MAX_PROPERTY_BYTES {
                    buf.push_str(&t);
                }
            }
            XmlEvent::End(_) => {
                if let Some(slot) = active.take() {
                    let trimmed = buf.trim();
                    if !trimmed.is_empty() {
                        match slot {
                            "title" if meta.title.is_none() => {
                                meta.title = Some(trimmed.to_string());
                            }
                            "creator" if meta.creator.is_none() => {
                                meta.creator = Some(trimmed.to_string());
                            }
                            "subject" if meta.subject.is_none() => {
                                meta.subject = Some(trimmed.to_string());
                            }
                            "description" if meta.description.is_none() => {
                                meta.description = Some(trimmed.to_string());
                            }
                            "keyword" if meta.keywords.len() < 128 => {
                                meta.keywords.push(trimmed.to_string());
                            }
                            _ => {}
                        }
                    }
                    buf.clear();
                }
            }
            _ => {}
        }
    }
    Ok(meta)
}

const MAX_ODT_CELL_REPEAT_PER_CELL: u64 = 10_000;
const MAX_ODT_TOTAL_REPEATED_CELLS: u64 = 200_000;
const MAX_ODT_REPEATED_CELL_PARAS: u64 = 1_000_000;
const MAX_ODT_REPEATED_CELL_SPANS: u64 = 1_000_000;

struct CellRepeatFrame {
    repeat: u64,
    effective_repeat: u64,
    imgs: u64,
    paras: u64,
    spans: u64,
}

fn parse_cell_repeat(raw: Option<&str>) -> u64 {
    let Some(v) = raw else {
        return 1;
    };
    let trimmed = v.trim();
    if trimmed.is_empty() {
        return 1;
    }
    match trimmed.parse::<u64>() {
        Ok(n) => n.max(1),
        Err(_) if trimmed.chars().all(|c| c.is_ascii_digit()) => u64::MAX,
        Err(_) => 1,
    }
}

/// Enforces PD-262 Fail-Closed budgets on ODT `META-INF/manifest.xml` and `content.xml` using
/// structural XML streaming (handles UTF-16 manifests, single/double quotes, nested table cells,
/// and skips XML comments/CDATA; fails closed on non-UTF-8 or malformed XML).
///
/// When `reject_excess_cell_repeat` is `true` (used before direct PDF export), a single cell with
/// `table:number-columns-repeated > 10_000` is rejected immediately. When `false` (used by
/// ConsorsOffice's native `OdtWalker`, which caps column padding per row at `MAX_PADDED_COLUMNS`),
/// per-cell repeat counts are clamped to `MAX_PADDED_COLUMNS` for fan-out accounting while still
/// rejecting image/paragraph/span bombs.
pub(crate) fn check_odt_pd262_budgets(
    pkg: &OpcPackage,
    reject_excess_cell_repeat: bool,
) -> Result<(), ConsorsOfficeError> {
    if let Some((_, manifest)) = part_bytes_ci(pkg, "META-INF/manifest.xml") {
        let mut synthetic = vec![ZipArchiveEntry {
            path: "META-INF/manifest.xml".to_string(),
            data: manifest.to_vec(),
            crc32: 0,
        }];
        if let Some((_, mimetype)) = part_bytes_ci(pkg, "mimetype") {
            synthetic.push(ZipArchiveEntry {
                path: "mimetype".to_string(),
                data: mimetype.to_vec(),
                crc32: 0,
            });
        }
        check_zip_manifest_encryption(&synthetic, Some(DocumentFormat::Odt))?;
    }

    let Some((_, content_bytes)) = part_bytes_ci(pkg, "content.xml") else {
        return Ok(());
    };
    let xml = decode_xml_part_strict(content_bytes, "content.xml")?;

    // Collect office:annotation-end names via streaming XML so only ranged annotations count
    // toward active comment nesting (point annotations close immediately and comments are skipped).
    let mut annotation_end_names: HashSet<String> = HashSet::new();
    if xml.contains("annotation-end") {
        for ev in XmlReader::new(&xml) {
            if let XmlEvent::Start {
                name: "office:annotation-end",
                attrs,
            } = ev?
            {
                if let Some(name) = attr(&attrs, "office:name") {
                    annotation_end_names.insert(name.into_owned());
                }
            }
        }
    }

    let mut note_count = 0usize;
    let mut changed_region_count = 0usize;
    let mut annotation_count = 0usize;
    let mut active_comments: Vec<String> = Vec::new();
    let mut total_repeated_cells = 0u64;
    let mut total_cell_images = 0u64;
    let mut total_cell_paras = 0u64;
    let mut total_cell_spans = 0u64;
    let mut cell_stack: Vec<CellRepeatFrame> = Vec::new();

    for ev in XmlReader::new(&xml) {
        match ev? {
            XmlEvent::Start { name, attrs } => match name {
                "text:note" => {
                    note_count += 1;
                    if note_count > crate::rich_notes::MAX_NOTES_PER_DOCUMENT {
                        return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                            "ODT 각주·미주 개수가 보안 상한을 초과했습니다.".to_string(),
                        ));
                    }
                }
                "text:changed-region" => {
                    changed_region_count += 1;
                    if changed_region_count > crate::rich_notes::MAX_REVISIONS_PER_DOCUMENT {
                        return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                            "ODT 변경 추적 개수가 보안 상한을 초과했습니다.".to_string(),
                        ));
                    }
                }
                "office:annotation" => {
                    annotation_count += 1;
                    if annotation_count > crate::rich_notes::MAX_COMMENTS_PER_DOCUMENT {
                        return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                            "ODT 메모 개수가 보안 상한을 초과했습니다.".to_string(),
                        ));
                    }
                    if let Some(aname) = attr(&attrs, "office:name") {
                        if annotation_end_names.contains(aname.as_ref()) {
                            active_comments.push(aname.into_owned());
                            if active_comments.len() > crate::rich_notes::MAX_ACTIVE_COMMENT_RANGES
                            {
                                return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                                    "ODT 중첩 메모 범위가 보안 상한을 초과했습니다.".to_string(),
                                ));
                            }
                        }
                    }
                }
                "office:annotation-end" => {
                    if let Some(aname) = attr(&attrs, "office:name") {
                        if let Some(pos) = active_comments.iter().rposition(|n| n == aname.as_ref())
                        {
                            active_comments.remove(pos);
                        }
                    }
                }
                "table:table-cell" => {
                    let raw_repeat =
                        parse_cell_repeat(attr(&attrs, "table:number-columns-repeated").as_deref());
                    let repeat = if reject_excess_cell_repeat {
                        if raw_repeat > MAX_ODT_CELL_REPEAT_PER_CELL {
                            return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                                "ODT 반복 셀 수가 보안 상한을 초과했습니다.".to_string(),
                            ));
                        }
                        raw_repeat
                    } else {
                        raw_repeat.min(crate::rich_table::MAX_PADDED_COLUMNS as u64)
                    };
                    let parent_eff = cell_stack.last().map_or(1u64, |f| f.effective_repeat);
                    let effective_repeat = parent_eff.saturating_mul(repeat);
                    if reject_excess_cell_repeat && effective_repeat > MAX_ODT_CELL_REPEAT_PER_CELL
                    {
                        return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                            "ODT 반복 셀 수가 보안 상한을 초과했습니다.".to_string(),
                        ));
                    }
                    total_repeated_cells = total_repeated_cells.saturating_add(effective_repeat);
                    if total_repeated_cells > MAX_ODT_TOTAL_REPEATED_CELLS {
                        return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                            "ODT 표 셀 총수가 보안 상한을 초과했습니다.".to_string(),
                        ));
                    }
                    cell_stack.push(CellRepeatFrame {
                        repeat,
                        effective_repeat,
                        imgs: 0,
                        paras: 0,
                        spans: 0,
                    });
                }
                "draw:image" => {
                    if let Some(frame) = cell_stack.last_mut() {
                        frame.imgs = frame.imgs.saturating_add(1);
                    }
                }
                "text:p" | "text:h" => {
                    if let Some(frame) = cell_stack.last_mut() {
                        frame.paras = frame.paras.saturating_add(1);
                    }
                }
                "text:span" => {
                    if let Some(frame) = cell_stack.last_mut() {
                        frame.spans = frame.spans.saturating_add(1);
                    }
                }
                _ => {}
            },
            XmlEvent::End("table:table-cell") => {
                if let Some(frame) = cell_stack.pop() {
                    if frame.repeat > 1 {
                        total_cell_images = total_cell_images
                            .saturating_add(frame.imgs.saturating_mul(frame.effective_repeat));
                        if total_cell_images > crate::MAX_IMAGES_PER_DOCUMENT as u64 {
                            return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                                "ODT 반복 셀 이미지 수가 보안 상한을 초과했습니다.".to_string(),
                            ));
                        }
                        total_cell_paras = total_cell_paras
                            .saturating_add(frame.paras.saturating_mul(frame.effective_repeat));
                        if total_cell_paras > MAX_ODT_REPEATED_CELL_PARAS {
                            return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                                "ODT 반복 셀 문단 수가 보안 상한을 초과했습니다.".to_string(),
                            ));
                        }
                        total_cell_spans = total_cell_spans
                            .saturating_add(frame.spans.saturating_mul(frame.effective_repeat));
                        if total_cell_spans > MAX_ODT_REPEATED_CELL_SPANS {
                            return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                                "ODT 반복 셀 서식 구간 수가 보안 상한을 초과했습니다.".to_string(),
                            ));
                        }
                    }
                    if let Some(parent) = cell_stack.last_mut() {
                        parent.imgs = parent
                            .imgs
                            .saturating_add(frame.imgs.saturating_mul(frame.repeat));
                        parent.paras = parent
                            .paras
                            .saturating_add(frame.paras.saturating_mul(frame.repeat));
                        parent.spans = parent
                            .spans
                            .saturating_add(frame.spans.saturating_mul(frame.repeat));
                    }
                }
            }
            XmlEvent::End(_) | XmlEvent::Text(_) => {}
        }
    }

    Ok(())
}

/// Decodes an `.odt` / `.ott` archive into a [`RichDocument`] under PD-262 budgets
/// and full ConsorsOffice ODT attribute fidelity.
pub fn read_odt(bytes: &[u8]) -> Result<(RichDocument, Vec<String>), ConsorsOfficeError> {
    let pkg = open_opc_checked(bytes)?;
    check_odt_pd262_budgets(&pkg, false)?;

    let meta = part_bytes_ci(&pkg, "meta.xml")
        .map(|(_, mb)| parse_odf_meta_xml(mb))
        .transpose()?;

    let (mut doc, warnings) = read::read_odt_from_pkg(&pkg)?;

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

/// Encodes a [`RichDocument`] into `.odt` bytes with `quick-xml` well-formedness verification
/// and PD-262 ratio-guarded DEFLATE packaging (`mimetype` stored first).
pub fn pack_odt_rich(doc: &RichDocument) -> Result<Vec<u8>, ConsorsOfficeError> {
    let entries = odt_rich_entries(doc)?;
    crate::ZipArchiveCodec::pack_compressed(&entries)
}

/// Builds ODT ZIP entries (with `mimetype` first) and validates generated XML parts through
/// `validate_xml_bytes_strict` under PD-262 XML limits.
pub fn odt_rich_entries(doc: &RichDocument) -> Result<Vec<(String, Vec<u8>)>, ConsorsOfficeError> {
    let entries = write::odt_rich_entries(doc)?;
    for (name, bytes) in &entries {
        if name.to_ascii_lowercase().ends_with(".xml") {
            validate_xml_bytes_strict(bytes)?;
        }
    }
    Ok(entries)
}

/// Packs flat `(title, paragraphs, tables)` into `.odt` bytes.
pub fn pack_odt_flat(
    title: &str,
    paragraphs: &[String],
    tables: &[Vec<Vec<String>>],
) -> Result<Vec<u8>, ConsorsOfficeError> {
    let mut blocks = Vec::with_capacity(paragraphs.len() + tables.len());
    for text in paragraphs {
        blocks.push(crate::RichBlock::Paragraph(Box::new(
            crate::RichParagraph {
                runs: vec![crate::RichRun::plain(text.clone())],
                ..crate::RichParagraph::default()
            },
        )));
    }
    for rows in tables {
        blocks.push(crate::RichBlock::Table(crate::RichTable::new(rows.clone())));
    }
    let doc = RichDocument {
        title: title.to_string(),
        blocks,
        ..RichDocument::default()
    };
    pack_odt_rich(&doc)
}

/// Unpacks `.odt` bytes into flat `(title, paragraphs, tables)`.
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
