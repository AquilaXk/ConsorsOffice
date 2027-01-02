//! Basic paragraph text editing wired into [`crate::docx_patcher::DocxPreservedPackage`]
//! for byte-preserving lossless DOCX save (zero `docx4` usage).
//!
//! Captures all auxiliary ZIP parts (`word/styles.xml`, `word/numbering.xml`, `word/header*.xml`,
//! `word/footer*.xml`, `word/footnotes.xml`, `word/comments.xml`, `word/theme/*`, `word/media/*`,
//! `word/charts/*`, `word/_rels/*`, `[Content_Types].xml`, `docProps/*`) verbatim via
//! [`DocxPreservedPackage::from_zip_entries_strict`], surgically patches ONLY the targeted
//! top-level `<w:p>` element(s) inside `word/document.xml` (retaining `<w:pPr>`, first `<w:rPr>`,
//! untouched paragraphs, tables, and trailing `<w:sectPr>` byte-for-byte), and repacks via
//! [`ZipArchiveCodec::pack_compressed`].

use std::collections::{BTreeMap, BTreeSet};

use crate::doc_engine::decode_xml_part_strict;
use crate::docx_patcher::DocxPreservedPackage;
use crate::xml_stream::{local_name, XmlEvent, XmlReader};
use crate::{ConsorsOfficeError, XmlSanitizer, ZipArchiveCodec, ZipSecurityPolicy};

use super::package::{strip_safe_eocd_trailing_newline, DocxOssLimits, DocxOssPackage};

const WORD_DOCUMENT_PART: &str = "word/document.xml";

/// One basic paragraph text replacement targeting a 0-based top-level `<w:p>` inside `<w:body>`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ParagraphTextEdit {
    pub paragraph_index: usize,
    pub new_text: String,
}

/// Applies one basic paragraph text edit to `docx_bytes` and returns a lossless patched `.docx`.
pub fn edit_docx_paragraph_text(
    docx_bytes: &[u8],
    edit: &ParagraphTextEdit,
) -> Result<Vec<u8>, ConsorsOfficeError> {
    apply_docx_paragraph_edits(docx_bytes, std::slice::from_ref(edit))
}

/// Applies one or more top-level paragraph text edits to `docx_bytes` via
/// [`DocxPreservedPackage`], keeping every untouched ZIP part and every untouched XML element in
/// `word/document.xml` byte-for-byte intact.
pub fn apply_docx_paragraph_edits(
    docx_bytes: &[u8],
    edits: &[ParagraphTextEdit],
) -> Result<Vec<u8>, ConsorsOfficeError> {
    apply_docx_paragraph_edits_with_limits(docx_bytes, edits, &DocxOssLimits::default())
}

/// Same as [`apply_docx_paragraph_edits`] with explicit Fail-Closed [`DocxOssLimits`].
pub fn apply_docx_paragraph_edits_with_limits(
    docx_bytes: &[u8],
    edits: &[ParagraphTextEdit],
    limits: &DocxOssLimits,
) -> Result<Vec<u8>, ConsorsOfficeError> {
    // 1. Fail-Closed preflight validation before touching any bytes.
    let parsed = DocxOssPackage::parse_with_limits(docx_bytes, limits)?;
    if parsed.main_part_path != WORD_DOCUMENT_PART {
        return Err(ConsorsOfficeError::CorruptedContainer(format!(
            "지원하지 않는 DOCX 주 본문 경로입니다: '{}'",
            parsed.main_part_path
        )));
    }

    for edit in edits {
        if edit.new_text.len() > 65_536 {
            return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                "문단 편집 텍스트 길이({} bytes)가 상한(65,536 bytes)을 초과했습니다.",
                edit.new_text.len()
            )));
        }
        if edit
            .new_text
            .chars()
            .any(|c| c.is_control() && !matches!(c, '\t' | '\n' | '\r'))
        {
            return Err(ConsorsOfficeError::InvalidArgument(
                "문단 텍스트에 허용되지 않는 제어 문자가 포함되어 있습니다.".to_string(),
            ));
        }
    }

    // 2. Unpack ZIP entries and hand all untouched auxiliary parts to `crate::docx_patcher`.
    let policy = ZipSecurityPolicy {
        max_entries: limits.max_zip_entries,
        max_single_entry_uncompressed_bytes: limits.max_single_entry_bytes as u64,
        max_total_uncompressed_bytes: limits.max_total_uncompressed_bytes as u64,
        max_compression_ratio: limits.max_compression_ratio as f64,
        ..ZipSecurityPolicy::default()
    };
    let entries = ZipArchiveCodec::unpack(strip_safe_eocd_trailing_newline(docx_bytes), &policy)?;

    let doc_entry = entries
        .iter()
        .find(|e| e.path == WORD_DOCUMENT_PART)
        .ok_or_else(|| {
            ConsorsOfficeError::CorruptedContainer(
                "DOCX 컨테이너에 'word/document.xml'이 없습니다.".to_string(),
            )
        })?;
    let doc_xml = decode_xml_part_strict(&doc_entry.data, WORD_DOCUMENT_PART)?.into_owned();

    let preserved = DocxPreservedPackage::from_zip_entries_strict(
        &entries,
        &doc_xml,
        BTreeSet::new(),
        &BTreeSet::new(),
    )?;
    preserved.validate()?;

    // 3. Locate exact byte spans of every top-level `<w:p>...</w:p>` inside `<w:body>`.
    let para_spans = find_top_level_body_paragraph_spans(&doc_xml)?;
    let mut edit_map: BTreeMap<usize, &str> = BTreeMap::new();
    for edit in edits {
        if edit.paragraph_index >= para_spans.len() {
            return Err(ConsorsOfficeError::InvalidArgument(format!(
                "문단 인덱스({})가 본문 문단 수({}) 범위를 벗어났습니다.",
                edit.paragraph_index,
                para_spans.len()
            )));
        }
        edit_map.insert(edit.paragraph_index, edit.new_text.as_str());
    }

    // 4. Splice only edited `<w:p>` byte slices, preserving every other byte of `word/document.xml`.
    let mut patched_xml = String::with_capacity(doc_xml.len() + 256);
    let mut cursor = 0usize;
    for (p_idx, new_text) in edit_map {
        let (p_start, p_end) = para_spans[p_idx];
        patched_xml.push_str(&doc_xml[cursor..p_start]);
        let original_p = &doc_xml[p_start..p_end];
        let replacement_p = patch_single_paragraph_xml(original_p, new_text)?;
        patched_xml.push_str(&replacement_p);
        cursor = p_end;
    }
    patched_xml.push_str(&doc_xml[cursor..]);

    XmlSanitizer::validate_safe_xml(&patched_xml)?;

    // 5. Reassemble ZIP keeping original entry order and byte-for-byte preserved auxiliary parts.
    let mut out_entries: Vec<(String, Vec<u8>)> = Vec::with_capacity(preserved.parts.len() + 1);
    let mut emitted_doc = false;
    for entry in &entries {
        if entry.path == WORD_DOCUMENT_PART {
            out_entries.push((
                WORD_DOCUMENT_PART.to_string(),
                patched_xml.clone().into_bytes(),
            ));
            emitted_doc = true;
        } else if let Some(preserved_bytes) = preserved.parts.get(&entry.path) {
            out_entries.push((entry.path.clone(), preserved_bytes.clone()));
        }
    }
    if !emitted_doc {
        out_entries.push((WORD_DOCUMENT_PART.to_string(), patched_xml.into_bytes()));
    }

    ZipArchiveCodec::pack_compressed(&out_entries)
}

fn find_top_level_body_paragraph_spans(
    doc_xml: &str,
) -> Result<Vec<(usize, usize)>, ConsorsOfficeError> {
    let mut reader = XmlReader::new(doc_xml);
    let mut in_body = false;
    let mut body_depth = 0usize;
    let mut cur_p_start: Option<usize> = None;
    let mut spans = Vec::new();

    while let Some(ev) = reader.next_event()? {
        match ev {
            XmlEvent::Start { name, .. } => {
                let local = local_name(name);
                if !in_body {
                    if local == "body" {
                        in_body = true;
                        body_depth = 0;
                    }
                    continue;
                }
                if body_depth == 0 && local == "p" {
                    cur_p_start = Some(reader.last_event_span().start);
                }
                body_depth += 1;
            }
            XmlEvent::End(name) => {
                if !in_body {
                    continue;
                }
                if body_depth == 0 {
                    if local_name(name) == "body" {
                        break;
                    }
                    continue;
                }
                body_depth -= 1;
                if body_depth == 0 && local_name(name) == "p" {
                    if let Some(start) = cur_p_start.take() {
                        let end = reader.last_event_span().end.max(start);
                        spans.push((start, end));
                    }
                }
            }
            XmlEvent::Text(_) => {}
        }
    }

    Ok(spans)
}

/// Replaces text runs inside a single `<w:p ...>...</w:p>` element while preserving its opening
/// attributes, `<w:pPr>...</w:pPr>`, and first `<w:rPr>...</w:rPr>`.
fn patch_single_paragraph_xml(
    original_p: &str,
    new_text: &str,
) -> Result<String, ConsorsOfficeError> {
    let mut reader = XmlReader::new(original_p);
    let mut depth = 0usize;
    let mut open_tag_end: Option<usize> = None;
    let mut p_pr_span: Option<(usize, usize)> = None;
    let mut cur_p_pr_start: Option<usize> = None;
    let mut first_r_pr_span: Option<(usize, usize)> = None;
    let mut cur_r_pr_start: Option<usize> = None;
    let mut in_run = false;

    while let Some(ev) = reader.next_event()? {
        match ev {
            XmlEvent::Start { name, .. } => {
                let local = local_name(name);
                let span = reader.last_event_span();
                if depth == 0 && local == "p" {
                    open_tag_end = Some(span.end);
                } else if depth == 1 && local == "pPr" && p_pr_span.is_none() {
                    cur_p_pr_start = Some(span.start);
                } else if depth == 1 && local == "r" {
                    in_run = true;
                } else if depth == 2 && in_run && local == "rPr" && first_r_pr_span.is_none() {
                    cur_r_pr_start = Some(span.start);
                }
                depth += 1;
            }
            XmlEvent::End(name) => {
                depth = depth.saturating_sub(1);
                let local = local_name(name);
                let span = reader.last_event_span();
                if depth == 1 && local == "pPr" {
                    if let Some(s) = cur_p_pr_start.take() {
                        p_pr_span = Some((s, span.end));
                    }
                } else if depth == 1 && local == "r" {
                    in_run = false;
                } else if depth == 2 && in_run && local == "rPr" {
                    if let Some(s) = cur_r_pr_start.take() {
                        first_r_pr_span = Some((s, span.end));
                    }
                }
            }
            XmlEvent::Text(_) => {}
        }
    }

    let open_end = open_tag_end.unwrap_or(0);
    let raw_open = &original_p[..open_end];
    let open_tag = if let Some(stripped) = raw_open.strip_suffix("/>") {
        format!("{stripped}>")
    } else if raw_open.starts_with("<w:p") && raw_open.ends_with('>') {
        raw_open.to_string()
    } else {
        "<w:p>".to_string()
    };

    let p_pr_xml = p_pr_span.map_or("", |(s, e)| &original_p[s..e]);
    let r_pr_xml = first_r_pr_span.map_or("", |(s, e)| &original_p[s..e]);
    let escaped = escape_xml_text(new_text);

    Ok(format!(
        "{open_tag}{p_pr_xml}<w:r>{r_pr_xml}<w:t xml:space=\"preserve\">{escaped}</w:t></w:r></w:p>"
    ))
}

fn escape_xml_text(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for ch in input.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '\t' | '\n' | '\r' => out.push(ch),
            c if c.is_control() => {}
            c => out.push(c),
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn minimal_docx(body_xml: &str) -> Vec<u8> {
        let doc_xml = format!(
            concat!(
                r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>"#,
                r#"<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">"#,
                r#"<w:body>{body}<w:sectPr/></w:body></w:document>"#
            ),
            body = body_xml
        );
        ZipArchiveCodec::pack(&[
            (
                "[Content_Types].xml".to_string(),
                br#"<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>"#.to_vec(),
            ),
            (
                "_rels/.rels".to_string(),
                br#"<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>"#.to_vec(),
            ),
            ("word/document.xml".to_string(), doc_xml.into_bytes()),
            (
                "customXml/item1.xml".to_string(),
                b"<custom>untouched-payload</custom>".to_vec(),
            ),
        ])
        .expect("pack minimal docx")
    }

    #[test]
    fn edit_docx_paragraph_text_escapes_xml_and_preserves_auxiliary_parts() {
        let docx = minimal_docx(
            r#"<w:p><w:pPr><w:jc w:val="center"/></w:pPr><w:r><w:rPr><w:b/></w:rPr><w:t>원본</w:t></w:r></w:p><w:p><w:r><w:t>유지</w:t></w:r></w:p>"#,
        );
        let patched = edit_docx_paragraph_text(
            &docx,
            &ParagraphTextEdit {
                paragraph_index: 0,
                new_text: "수정 <A & B>".to_string(),
            },
        )
        .expect("patch paragraph 0");

        let entries = ZipArchiveCodec::unpack(&patched, &ZipSecurityPolicy::default())
            .expect("unpack patched docx");
        let custom = entries
            .iter()
            .find(|e| e.path == "customXml/item1.xml")
            .expect("auxiliary part preserved");
        assert_eq!(custom.data, b"<custom>untouched-payload</custom>");

        let parsed = DocxOssPackage::parse(&patched).expect("re-parse patched docx");
        let texts: Vec<String> = parsed
            .body
            .iter()
            .filter_map(|b| match b {
                super::super::package::DocBlock::Paragraph(p) => {
                    let mut s = String::new();
                    for run in &p.runs {
                        for item in &run.items {
                            if let super::super::package::DocRunItem::Text { text, .. } = item {
                                s.push_str(text);
                            }
                        }
                    }
                    Some(s)
                }
                _ => None,
            })
            .collect();
        assert_eq!(texts, vec!["수정 <A & B>".to_string(), "유지".to_string()]);
    }

    #[test]
    fn apply_docx_paragraph_edits_rejects_oversize_control_chars_and_oob_index() {
        let docx = minimal_docx("<w:p><w:r><w:t>only</w:t></w:r></w:p>");

        let oversize = edit_docx_paragraph_text(
            &docx,
            &ParagraphTextEdit {
                paragraph_index: 0,
                new_text: "a".repeat(65_537),
            },
        );
        assert!(matches!(
            oversize,
            Err(ConsorsOfficeError::ResourceBudgetExceeded(_))
        ));

        let ctrl = edit_docx_paragraph_text(
            &docx,
            &ParagraphTextEdit {
                paragraph_index: 0,
                new_text: "bad\u{0000}nul".to_string(),
            },
        );
        assert!(matches!(ctrl, Err(ConsorsOfficeError::InvalidArgument(_))));

        let oob = edit_docx_paragraph_text(
            &docx,
            &ParagraphTextEdit {
                paragraph_index: 5,
                new_text: "ok".to_string(),
            },
        );
        assert!(matches!(oob, Err(ConsorsOfficeError::InvalidArgument(_))));
    }
}
