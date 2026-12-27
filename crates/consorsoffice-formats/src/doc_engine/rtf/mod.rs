//! RTF 1.9.1 adapter under PD-262 Fail-Closed budgets with full ConsorsOffice `RichDocument`
//! read/write parity (East Asian `\dbch\af`, Windows code pages 874/932/936/949/950/1250–1258,
//! `\ucN` Unicode fallbacks, merged tables, page setup, and header defaults).

mod char_state;
mod code_pages;
mod decode;
mod defaults;
mod escape;
mod read;
mod table;
mod write;

use crate::rtf_xml_helpers::RtfPayload;
use crate::{
    ConsorsOfficeError, ContainerFamily, DocumentFormat, FormatDetector, RichDocument, RtfCodec,
};

use super::PD262_MAX_ENTRY_BYTES;

/// Decodes an `.rtf` byte stream into a [`RichDocument`] under PD-262 Fail-Closed budgets.
pub fn read_rtf(bytes: &[u8]) -> Result<(RichDocument, Vec<String>), ConsorsOfficeError> {
    if bytes.len() > PD262_MAX_ENTRY_BYTES {
        return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
            "RTF 입력 크기가 상한({PD262_MAX_ENTRY_BYTES} bytes)을 초과했습니다."
        )));
    }
    read::read_rtf(bytes)
}

/// Encodes a [`RichDocument`] into `.rtf` bytes.
pub fn encode_rtf_rich(doc: &RichDocument) -> Result<Vec<u8>, ConsorsOfficeError> {
    let encoded = write::encode_rtf_rich(doc).into_bytes();
    if encoded.len() > PD262_MAX_ENTRY_BYTES {
        return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
            "RTF 출력 크기가 상한({PD262_MAX_ENTRY_BYTES} bytes)을 초과했습니다."
        )));
    }
    Ok(encoded)
}

/// Encodes a flat [`RtfPayload`] into `.rtf` bytes, returning an error if output exceeds PD-262 limits.
pub fn encode_rtf_flat(payload: &RtfPayload) -> Result<Vec<u8>, ConsorsOfficeError> {
    let mut lines: Vec<String> = Vec::with_capacity(payload.paragraphs.len() + 8);
    lines.push("{\\rtf1\\ansi\\deff0".to_string());
    lines.push(format!(
        "{{\\info{{\\title {}}}}}",
        RtfCodec::escape_rtf_text(&payload.title)
    ));
    for p in &payload.paragraphs {
        lines.push(format!("\\pard {}\\par", RtfCodec::escape_rtf_text(p)));
    }
    for (t_idx, tbl) in payload.tables.iter().enumerate() {
        for row in tbl {
            let cells_str = row
                .iter()
                .map(|c| format!("\\cellx {}\\cell", RtfCodec::escape_rtf_text(c)))
                .collect::<Vec<_>>()
                .join(" ");
            lines.push(format!(
                "{{\\trowd{{\\*\\tblidx {t_idx}}} {cells_str}\\row}}"
            ));
        }
    }
    lines.push("}".to_string());
    let encoded = lines.join("\n").into_bytes();
    if encoded.len() > PD262_MAX_ENTRY_BYTES {
        return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
            "RTF 출력 크기가 상한({PD262_MAX_ENTRY_BYTES} bytes)을 초과했습니다."
        )));
    }
    Ok(encoded)
}

fn extract_between<'a>(haystack: &'a str, start_marker: &str, end_marker: &str) -> Option<&'a str> {
    let s = haystack.find(start_marker)? + start_marker.len();
    let rest = &haystack[s..];
    let e = rest.find(end_marker)?;
    Some(&rest[..e])
}

/// Decodes `.rtf` bytes into a flat [`RtfPayload`] under PD-262 Fail-Closed budgets.
pub fn decode_rtf_flat(bytes: &[u8]) -> Result<RtfPayload, ConsorsOfficeError> {
    if bytes.len() > PD262_MAX_ENTRY_BYTES {
        return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
            "RTF 입력 크기가 상한({PD262_MAX_ENTRY_BYTES} bytes)을 초과했습니다."
        )));
    }
    let fmt = FormatDetector::detect(bytes, Some("rtf"))?;
    if fmt != DocumentFormat::Rtf {
        return Err(ConsorsOfficeError::SignatureMismatch {
            expected: ContainerFamily::PlainTextUtf8,
            detail: "RTF 시그니처 불일치".to_string(),
        });
    }
    let raw_cow = match std::str::from_utf8(bytes) {
        Ok(s) => std::borrow::Cow::Borrowed(s),
        Err(_) => std::borrow::Cow::Owned(crate::cp949::decode_cp949_or_latin1_bytes(bytes)),
    };
    let raw = raw_cow.as_ref();

    let mut title = "RTF 문서".to_string();
    let mut paragraphs: Vec<String> = Vec::new();
    let mut tables: Vec<(usize, Vec<Vec<String>>)> = Vec::new();
    let mut budget = crate::decode_budget::DecodeBudget::new();

    for raw_line in raw.lines() {
        let line = raw_line.trim();
        if let Some(rest) = line
            .strip_prefix("{\\info{\\title ")
            .and_then(|s| s.strip_suffix("}}"))
        {
            title = unescape_rtf_text(rest);
            budget.charge(title.len(), "RTF 플랫 제목")?;
        } else if let Some(rest) = line
            .strip_prefix("\\pard")
            .and_then(|s| s.strip_suffix("\\par"))
        {
            let text = write::strip_rtf_format_words(rest);
            let unescaped = unescape_rtf_text(&text);
            budget.charge_block(unescaped.len(), "RTF 플랫 단락")?;
            paragraphs.push(unescaped);
        } else if line.starts_with("{\\trowd") && line.ends_with("\\row}") {
            let tbl_idx = extract_between(line, "{\\*\\tblidx ", "}")
                .and_then(|s| s.parse::<usize>().ok())
                .unwrap_or(0);
            let raw_cells = table::flat_row_cells(line);
            let mut row_cells = Vec::with_capacity(raw_cells.len());
            for c in raw_cells {
                let unescaped = unescape_rtf_text(&c);
                budget.charge_cell(unescaped.len(), "RTF 플랫 표 셀")?;
                row_cells.push(unescaped);
            }
            if let Some(last) = tables.last_mut().filter(|(idx, _)| *idx == tbl_idx) {
                last.1.push(row_cells);
            } else {
                tables.push((tbl_idx, vec![row_cells]));
            }
        }
    }

    Ok(RtfPayload {
        title,
        paragraphs,
        tables: tables.into_iter().map(|(_, rows)| rows).collect(),
    })
}

/// Unescapes RTF inline escape sequences (`\\`, `\{`, `\}`, `\'hh`, `\line`, `\tab`, `\ucN`, `\uN`).
pub(crate) fn unescape_rtf_text(input: &str) -> String {
    if !input.contains('\\') && !input.contains('{') && !input.contains('}') {
        return input.trim().to_string();
    }
    let units: Vec<u16> = input.encode_utf16().collect();
    let mut out_units: Vec<u16> = Vec::with_capacity(units.len());
    let mut i = 0usize;
    let mut unicode_skip = escape::DEFAULT_UNICODE_SKIP;

    while i < units.len() {
        if units[i] == escape::RTF_BACKSLASH {
            if let Some((decoded, next_i)) = escape::decode_rtf_escape(&units, i, &mut unicode_skip)
            {
                out_units.extend(decoded);
                i = next_i;
                continue;
            }
        }
        out_units.push(units[i]);
        i += 1;
    }

    String::from_utf16_lossy(&out_units)
}
