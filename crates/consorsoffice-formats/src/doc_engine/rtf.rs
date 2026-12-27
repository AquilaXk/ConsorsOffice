//! RTF 1.9 adapter backed by `docx4::formats::rtf_enhanced` under PD-262 Fail-Closed budgets.

use docx4::formats::{export_docx_to_rtf_enhanced, import_rtf_with_limits, parse_rtf_document};

use crate::rtf_xml_helpers::RtfPayload;
use crate::{ConsorsOfficeError, ContainerFamily, DocumentFormat, FormatDetector, RichDocument};

use super::{
    consorsoffice_rtf_limits, map_format_error, map_rtf_error, pack_docx_flat, pack_docx_rich,
    read_docx,
};

/// Decodes an `.rtf` byte stream into a [`RichDocument`] via `docx4::formats::rtf_enhanced`.
pub fn read_rtf(bytes: &[u8]) -> Result<(RichDocument, Vec<String>), ConsorsOfficeError> {
    let limits = consorsoffice_rtf_limits();
    // Validate syntax and Fail-Closed depth/size/binary bounds up front.
    let parsed = parse_rtf_document(bytes, limits).map_err(map_rtf_error)?;
    let docx_bytes = import_rtf_with_limits(bytes, limits).map_err(map_format_error)?;
    let (mut doc, warnings) = read_docx(&docx_bytes)?;
    if doc.title.trim().is_empty() {
        if let Some(ref t) = parsed.ir.title {
            if !t.trim().is_empty() {
                doc.title = t.clone();
            }
        }
    }
    if doc.properties.author.is_empty() {
        if let Some(ref a) = parsed.ir.author {
            if !a.trim().is_empty() {
                doc.properties.author = a.clone();
            }
        }
    }
    Ok((doc, warnings))
}

/// Strips the spurious delimiter space that `docx4::formats::export_docx_to_rtf_enhanced`
/// emits inside plain `{ text}` groups when a span carries no control words (preserving escaped
/// `\{` literals and any intentional leading spaces in the span text).
fn strip_plain_group_delimiter_space(rtf: Vec<u8>) -> Vec<u8> {
    let mut out = Vec::with_capacity(rtf.len());
    let mut i = 0;
    let mut backslashes = 0usize;
    while i < rtf.len() {
        let b = rtf[i];
        out.push(b);
        if b == b'\\' {
            backslashes += 1;
            i += 1;
            continue;
        }
        if b == b'{' && backslashes.is_multiple_of(2) && rtf.get(i + 1) == Some(&b' ') {
            i += 2;
        } else {
            i += 1;
        }
        backslashes = 0;
    }
    out
}

/// Escapes `text` as RTF 1.9 plain text (`\uN?` for non-ASCII, `\\`, `\{`, `\}`).
fn rtf_escape(text: &str, out: &mut String) {
    use std::fmt::Write as _;
    for ch in text.chars() {
        match ch {
            '\\' => out.push_str("\\\\"),
            '{' => out.push_str("\\{"),
            '}' => out.push_str("\\}"),
            c if (c as u32) < 0x20 => {}
            c if (c as u32) < 0x80 => out.push(c),
            c => {
                let mut units = [0u16; 2];
                for unit in c.encode_utf16(&mut units) {
                    let _ = write!(out, "\\u{}?", *unit as i16);
                }
            }
        }
    }
}

/// Adds an `{\info{\title ..}}` group after the font and colour tables when the engine output
/// has none, so the document title survives an RTF save and reopen.
fn ensure_rtf_title(mut rtf: Vec<u8>, title: &str) -> Vec<u8> {
    let title = title.trim();
    if title.is_empty() || rtf.windows(6).any(|w| w == b"{\\info") {
        return rtf;
    }
    let Some(tbl) = rtf.windows(10).position(|w| w == b"{\\colortbl") else {
        return rtf;
    };
    let Some(nl) = rtf[tbl..].iter().position(|&b| b == b'\n') else {
        return rtf;
    };
    let mut group = String::from("{\\info{\\title ");
    rtf_escape(title, &mut group);
    group.push_str("}}\n");
    let at = tbl + nl + 1;
    rtf.splice(at..at, group.into_bytes());
    rtf
}

/// Encodes a [`RichDocument`] into `.rtf` bytes via `docx4::formats::rtf_enhanced`.
pub fn encode_rtf_rich(doc: &RichDocument) -> Result<Vec<u8>, ConsorsOfficeError> {
    let docx_bytes = pack_docx_rich(doc)?;
    export_docx_to_rtf_enhanced(&docx_bytes)
        .map(strip_plain_group_delimiter_space)
        .map(|rtf| ensure_rtf_title(rtf, &doc.title))
        .map_err(map_format_error)
}

/// Encodes a flat [`RtfPayload`] into `.rtf` bytes via `docx4::formats::rtf_enhanced`.
pub fn encode_rtf_flat(payload: &RtfPayload) -> Vec<u8> {
    let docx_payload = crate::office_codecs::OoxmlDocxPayload {
        title: payload.title.clone(),
        paragraphs: payload.paragraphs.clone(),
        tables: payload.tables.clone(),
    };
    pack_docx_flat(&docx_payload)
        .and_then(|docx| {
            export_docx_to_rtf_enhanced(&docx)
                .map(strip_plain_group_delimiter_space)
                .map(|rtf| ensure_rtf_title(rtf, &payload.title))
                .map_err(map_format_error)
        })
        .unwrap_or_else(|_| b"{\\rtf1\\ansi\\deff0}".to_vec())
}

/// Decodes `.rtf` bytes into a flat [`RtfPayload`] via `docx4::formats::rtf_enhanced`.
pub fn decode_rtf_flat(bytes: &[u8]) -> Result<RtfPayload, ConsorsOfficeError> {
    let fmt = FormatDetector::detect(bytes, Some("rtf"))?;
    if fmt != DocumentFormat::Rtf {
        return Err(ConsorsOfficeError::SignatureMismatch {
            expected: ContainerFamily::PlainTextUtf8,
            detail: "RTF 시그니처 불일치".to_string(),
        });
    }
    let (doc, _) = read_rtf(bytes)?;
    let model = doc.to_universal_model();
    Ok(RtfPayload {
        title: if model.title.trim().is_empty() {
            "RTF 문서".to_string()
        } else {
            model.title
        },
        paragraphs: model.paragraphs,
        tables: model.tables,
    })
}
