//! Multi-file office attachment structured summary extractor (`copilot_extract_attachment`),
//! multiplexed inside existing `run_smart_assistant` IPC (preserving `ipc_commands=16`).
//!
//! Enforces strict Fail-Closed bounds:
//! - Allowed extensions only: `.xlsx`, `.docx`, `.hwpx`, `.hwp`, `.pdf`, `.pptx`
//! - Decoded payload <= 8 MiB
//! - Structured UTF-8 summary output <= 12 KiB (`MAX_ATTACHMENT_SUMMARY_BYTES`)

use std::collections::BTreeMap;
use std::fmt::Write as _;

use consorsoffice_formats::{
    base64_codec, ConsorsOfficeError, Hwp5Codec, HwpxCodec, OoxmlCodec, StrictJsonValue,
    UniversalFormatConverter,
};

use super::cache::clamp_utf8_boundary;
use super::types::push_json_str;

pub const MAX_ATTACHMENT_INPUT_BYTES: usize = 8 * 1024 * 1024;
const MAX_ATTACHMENT_BASE64_BYTES: usize = MAX_ATTACHMENT_INPUT_BYTES.div_ceil(3) * 4 + 4_096;
pub const MAX_ATTACHMENT_SUMMARY_BYTES: usize = 12 * 1024;
const MIN_ATTACHMENT_SUMMARY_BYTES: usize = 512;
const MAX_FILENAME_BYTES: usize = 256;
const MAX_SHEETS_SUMMARIZED: usize = 16;
const MAX_SHEET_SAMPLE_ROWS: usize = 5;
const MAX_SHEET_SAMPLE_COLS: usize = 16;
const MAX_DOC_PARAGRAPHS_SUMMARIZED: usize = 64;
const MAX_DOC_TABLES_SUMMARIZED: usize = 12;
const MAX_SLIDES_SUMMARIZED: usize = 32;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum AttachmentExt {
    Xlsx,
    Docx,
    Hwpx,
    Hwp,
    Pdf,
    Pptx,
}

impl AttachmentExt {
    fn from_filename(filename: &str) -> Result<Self, ConsorsOfficeError> {
        let trimmed = filename.trim();
        if trimmed.is_empty()
            || trimmed.len() > MAX_FILENAME_BYTES
            || trimmed.chars().any(char::is_control)
            || trimmed.contains("..")
            || trimmed.contains('/')
            || trimmed.contains('\\')
            || trimmed
                .chars()
                .any(|c| matches!(c, '\u{FFFE}' | '\u{FFFF}'))
        {
            return Err(ConsorsOfficeError::InvalidArgument(
                "유효하지 않은 첨부 파일 이름입니다.".to_string(),
            ));
        }
        let ext = trimmed
            .rsplit_once('.')
            .map(|(_, e)| e.to_ascii_lowercase())
            .unwrap_or_default();
        match ext.as_str() {
            "xlsx" => Ok(Self::Xlsx),
            "docx" => Ok(Self::Docx),
            "hwpx" => Ok(Self::Hwpx),
            "hwp" => Ok(Self::Hwp),
            "pdf" => Ok(Self::Pdf),
            "pptx" => Ok(Self::Pptx),
            _ => Err(ConsorsOfficeError::InvalidArgument(format!(
                "지원하지 않는 첨부 파일 형식입니다: '.{ext}' (허용: .xlsx, .docx, .hwpx, .hwp, .pdf, .pptx)"
            ))),
        }
    }

    fn as_str(self) -> &'static str {
        match self {
            Self::Xlsx => "xlsx",
            Self::Docx => "docx",
            Self::Hwpx => "hwpx",
            Self::Hwp => "hwp",
            Self::Pdf => "pdf",
            Self::Pptx => "pptx",
        }
    }
}

fn clean_inline(text: &str, max_chars: usize) -> String {
    let mut out = String::new();
    let mut count = 0usize;
    let mut prev_ws = true;
    for ch in text.chars() {
        if ch.is_control() && !matches!(ch, '\n' | '\r' | '\t') {
            continue;
        }
        if ch.is_whitespace() {
            if !prev_ws {
                if count >= max_chars {
                    out.push('…');
                    break;
                }
                out.push(' ');
                count += 1;
                prev_ws = true;
            }
            continue;
        }
        if count >= max_chars {
            out.push('…');
            break;
        }
        out.push(ch);
        count += 1;
        prev_ws = false;
    }
    if out.ends_with(' ') {
        out.pop();
    }
    out
}

fn append_bounded_line(out: &mut String, line: &str, budget: usize, truncated: &mut bool) -> bool {
    let needed = line.len().saturating_add(usize::from(!out.is_empty()));
    if out.len().saturating_add(needed) > budget {
        *truncated = true;
        return false;
    }
    if !out.is_empty() {
        out.push('\n');
    }
    out.push_str(line);
    true
}

struct ExtractedSummary {
    summary: String,
    truncated: bool,
    item_count: usize,
    table_count: usize,
}

fn summarize_doc_like(
    title: &str,
    agency: Option<&str>,
    paragraphs: &[String],
    tables: &[Vec<Vec<String>>],
    budget: usize,
) -> ExtractedSummary {
    let mut out = String::with_capacity(budget.min(4_096));
    let mut truncated = false;
    let clean_title = clean_inline(title, 120);
    if !clean_title.is_empty() {
        let _ = append_bounded_line(
            &mut out,
            &format!("[제목] {clean_title}"),
            budget,
            &mut truncated,
        );
    }
    if let Some(org) = agency
        .map(|s| clean_inline(s, 80))
        .filter(|s| !s.is_empty())
    {
        let _ = append_bounded_line(&mut out, &format!("[기관] {org}"), budget, &mut truncated);
    }
    let _ = append_bounded_line(
        &mut out,
        &format!("[구조] 문단 {}개, 표 {}개", paragraphs.len(), tables.len()),
        budget,
        &mut truncated,
    );

    let mut shown_paras = 0usize;
    for (idx, p) in paragraphs.iter().enumerate() {
        let line = clean_inline(p, 240);
        if line.is_empty() {
            continue;
        }
        if shown_paras >= MAX_DOC_PARAGRAPHS_SUMMARIZED {
            truncated = true;
            break;
        }
        if !append_bounded_line(
            &mut out,
            &format!("[문단 {idx}] {line}"),
            budget,
            &mut truncated,
        ) {
            break;
        }
        shown_paras += 1;
    }

    for (t_idx, table) in tables.iter().take(MAX_DOC_TABLES_SUMMARIZED).enumerate() {
        let row_cnt = table.len();
        let col_cnt = table.first().map_or(0, Vec::len);
        let header = table
            .first()
            .map(|r| {
                r.iter()
                    .take(MAX_SHEET_SAMPLE_COLS)
                    .map(|c| clean_inline(c, 32))
                    .collect::<Vec<_>>()
                    .join(" | ")
            })
            .unwrap_or_default();
        let line = if header.is_empty() {
            format!("[표 {}] {}행x{}열", t_idx + 1, row_cnt, col_cnt)
        } else {
            format!(
                "[표 {}] {}행x{}열 | 머리글: {header}",
                t_idx + 1,
                row_cnt,
                col_cnt
            )
        };
        if !append_bounded_line(&mut out, &line, budget, &mut truncated) {
            break;
        }
        for row in table.iter().skip(1).take(3) {
            let row_txt = row
                .iter()
                .take(MAX_SHEET_SAMPLE_COLS)
                .map(|c| clean_inline(c, 32))
                .collect::<Vec<_>>()
                .join(" | ");
            if !row_txt.is_empty()
                && !append_bounded_line(&mut out, &format!("  - {row_txt}"), budget, &mut truncated)
            {
                break;
            }
        }
    }
    if tables.len() > MAX_DOC_TABLES_SUMMARIZED {
        truncated = true;
    }

    if out.len() > budget {
        let cut = clamp_utf8_boundary(&out, budget);
        out.truncate(cut);
        truncated = true;
    }

    ExtractedSummary {
        summary: out,
        truncated,
        item_count: paragraphs.len(),
        table_count: tables.len(),
    }
}

fn summarize_xlsx(bytes: &[u8], budget: usize) -> Result<ExtractedSummary, ConsorsOfficeError> {
    let sheets = OoxmlCodec::unpack_xlsx_multi(bytes)?;
    let mut out = String::with_capacity(budget.min(4_096));
    let mut truncated = false;
    let _ = append_bounded_line(
        &mut out,
        &format!("[통합 문서] 시트 {}개", sheets.len()),
        budget,
        &mut truncated,
    );

    for (name, cells) in sheets.iter().take(MAX_SHEETS_SUMMARIZED) {
        let mut rows_map: BTreeMap<u32, BTreeMap<u32, &str>> = BTreeMap::new();
        let mut max_col = 0u32;
        for (r, c, val) in cells {
            if val.trim().is_empty() {
                continue;
            }
            max_col = max_col.max(*c);
            rows_map.entry(*r).or_default().insert(*c, val.as_str());
        }
        let row_count = rows_map.len();
        let col_count = if cells.is_empty() {
            0
        } else {
            max_col.saturating_add(1)
        };
        let clean_name = clean_inline(name, 64);
        if !append_bounded_line(
            &mut out,
            &format!(
                "[시트: {clean_name}] 데이터 행 {row_count}개, 열 {col_count}개, 셀 {}개",
                cells.len()
            ),
            budget,
            &mut truncated,
        ) {
            break;
        }
        let mut iter = rows_map.iter();
        if let Some((_, header_cols)) = iter.next() {
            let headers: Vec<String> = header_cols
                .values()
                .take(MAX_SHEET_SAMPLE_COLS)
                .map(|v| clean_inline(v, 32))
                .collect();
            if !headers.is_empty()
                && !append_bounded_line(
                    &mut out,
                    &format!("  머리글: {}", headers.join(" | ")),
                    budget,
                    &mut truncated,
                )
            {
                break;
            }
        }
        for (r_idx, cols) in iter.take(MAX_SHEET_SAMPLE_ROWS) {
            let vals: Vec<String> = cols
                .values()
                .take(MAX_SHEET_SAMPLE_COLS)
                .map(|v| clean_inline(v, 32))
                .collect();
            if !vals.is_empty()
                && !append_bounded_line(
                    &mut out,
                    &format!("  행 {}: {}", r_idx.saturating_add(1), vals.join(" | ")),
                    budget,
                    &mut truncated,
                )
            {
                break;
            }
        }
    }
    if sheets.len() > MAX_SHEETS_SUMMARIZED {
        truncated = true;
    }

    if out.len() > budget {
        let cut = clamp_utf8_boundary(&out, budget);
        out.truncate(cut);
        truncated = true;
    }

    Ok(ExtractedSummary {
        summary: out,
        truncated,
        item_count: sheets.len(),
        table_count: sheets.len(),
    })
}

fn summarize_pptx(bytes: &[u8], budget: usize) -> Result<ExtractedSummary, ConsorsOfficeError> {
    let p = OoxmlCodec::unpack_pptx(bytes)?;
    let mut out = String::with_capacity(budget.min(4_096));
    let mut truncated = false;
    let clean_title = clean_inline(&p.title, 120);
    if !clean_title.is_empty() {
        let _ = append_bounded_line(
            &mut out,
            &format!("[프레젠테이션] {clean_title}"),
            budget,
            &mut truncated,
        );
    }
    let _ = append_bounded_line(
        &mut out,
        &format!("[구조] 슬라이드 {}장", p.slides.len()),
        budget,
        &mut truncated,
    );
    for (idx, (s_title, bullets, notes)) in p.slides.iter().take(MAX_SLIDES_SUMMARIZED).enumerate()
    {
        let t = clean_inline(s_title, 100);
        let head = if t.is_empty() {
            format!("[슬라이드 {}]", idx + 1)
        } else {
            format!("[슬라이드 {}] {t}", idx + 1)
        };
        if !append_bounded_line(&mut out, &head, budget, &mut truncated) {
            break;
        }
        for b in bullets.iter().take(8) {
            let line = clean_inline(b, 140);
            if !line.is_empty()
                && !append_bounded_line(&mut out, &format!("  - {line}"), budget, &mut truncated)
            {
                break;
            }
        }
        let n = clean_inline(notes, 120);
        if !n.is_empty() {
            let _ =
                append_bounded_line(&mut out, &format!("  (노트: {n})"), budget, &mut truncated);
        }
    }
    if p.slides.len() > MAX_SLIDES_SUMMARIZED {
        truncated = true;
    }
    if out.len() > budget {
        let cut = clamp_utf8_boundary(&out, budget);
        out.truncate(cut);
        truncated = true;
    }
    Ok(ExtractedSummary {
        summary: out,
        truncated,
        item_count: p.slides.len(),
        table_count: 0,
    })
}

/// Handles `run_smart_assistant` action `"copilot_extract_attachment"`.
pub(crate) fn handle_extract_attachment(
    entries: &[(String, StrictJsonValue)],
) -> Result<String, ConsorsOfficeError> {
    let filename = StrictJsonValue::get_str(entries, "filename")
        .or_else(|| StrictJsonValue::get_str(entries, "fileName"))
        .ok_or_else(|| {
            ConsorsOfficeError::InvalidArgument(
                "copilot_extract_attachment에는 'filename' 필드가 필요합니다.".to_string(),
            )
        })?
        .trim();
    let ext = AttachmentExt::from_filename(filename)?;

    let b64 = StrictJsonValue::get_str(entries, "base64").ok_or_else(|| {
        ConsorsOfficeError::InvalidArgument(
            "copilot_extract_attachment에는 'base64' 필드가 필요합니다.".to_string(),
        )
    })?;
    if b64.trim().is_empty() {
        return Err(ConsorsOfficeError::InvalidArgument(
            "첨부 파일 데이터가 비어 있습니다.".to_string(),
        ));
    }
    if b64.len() > MAX_ATTACHMENT_BASE64_BYTES {
        return Err(ConsorsOfficeError::PayloadTooLarge {
            actual: b64.len(),
            max: MAX_ATTACHMENT_BASE64_BYTES,
        });
    }
    let bytes = base64_codec::decode(b64).ok_or_else(|| {
        ConsorsOfficeError::InvalidArgument(
            "첨부 파일 Base64 데이터를 디코딩할 수 없습니다.".to_string(),
        )
    })?;
    if bytes.is_empty() {
        return Err(ConsorsOfficeError::InvalidArgument(
            "첨부 파일 데이터가 비어 있습니다.".to_string(),
        ));
    }
    if bytes.len() > MAX_ATTACHMENT_INPUT_BYTES {
        return Err(ConsorsOfficeError::PayloadTooLarge {
            actual: bytes.len(),
            max: MAX_ATTACHMENT_INPUT_BYTES,
        });
    }

    let budget = match StrictJsonValue::get_field(entries, "maxSummaryBytes") {
        None | Some(StrictJsonValue::Null) => MAX_ATTACHMENT_SUMMARY_BYTES,
        Some(v) => {
            let n = v
                .as_u64()
                .and_then(|u| usize::try_from(u).ok())
                .ok_or_else(|| {
                    ConsorsOfficeError::InvalidArgument(
                        "'maxSummaryBytes'는 양의 정수여야 합니다.".to_string(),
                    )
                })?;
            if n == 0 {
                return Err(ConsorsOfficeError::InvalidArgument(
                    "'maxSummaryBytes'는 1 이상이어야 합니다.".to_string(),
                ));
            }
            n.clamp(MIN_ATTACHMENT_SUMMARY_BYTES, MAX_ATTACHMENT_SUMMARY_BYTES)
        }
    };

    let extracted = match ext {
        AttachmentExt::Xlsx => summarize_xlsx(&bytes, budget)?,
        AttachmentExt::Docx => {
            let p = OoxmlCodec::unpack_docx(&bytes)?;
            summarize_doc_like(&p.title, None, &p.paragraphs, &p.tables, budget)
        }
        AttachmentExt::Hwpx => {
            let p = HwpxCodec::unpack(&bytes)?;
            summarize_doc_like(
                &p.title,
                p.official_agency.as_deref(),
                &p.paragraphs,
                &p.tables,
                budget,
            )
        }
        AttachmentExt::Hwp => {
            let (p, tables) = Hwp5Codec::unpack_multi_tables(&bytes)?;
            let paragraphs: Vec<String> = p.paragraphs.into_iter().map(|r| r.text).collect();
            let agency = (!p.agency_name.is_empty()).then_some(p.agency_name.as_str());
            summarize_doc_like(&p.document_number, agency, &paragraphs, &tables, budget)
        }
        AttachmentExt::Pdf => {
            let (_, model) = UniversalFormatConverter::decode(&bytes, Some("pdf"))?;
            summarize_doc_like(&model.title, None, &model.paragraphs, &model.tables, budget)
        }
        AttachmentExt::Pptx => summarize_pptx(&bytes, budget)?,
    };

    let mut out = String::with_capacity(256 + extracted.summary.len());
    out.push_str("{\"status\":\"ok\",\"filename\":");
    push_json_str(&mut out, filename);
    out.push_str(",\"format\":");
    push_json_str(&mut out, ext.as_str());
    let _ = write!(
        out,
        ",\"byteSize\":{},\"itemCount\":{},\"tableCount\":{},\"truncated\":{},\"summary\":",
        bytes.len(),
        extracted.item_count,
        extracted.table_count,
        extracted.truncated
    );
    push_json_str(&mut out, &extracted.summary);
    out.push('}');
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ConsorsOfficeIpcRouter;
    use consorsoffice_formats::{DocumentFormat, UniversalDocumentModel};

    fn encode_b64(bytes: &[u8]) -> String {
        consorsoffice_formats::base64_codec::encode(bytes)
    }

    #[test]
    fn extract_attachment_summarizes_xlsx_docx_hwpx_pptx_pdf_and_enforces_fail_closed_limits() {
        // 1. XLSX attachment via run_smart_assistant IPC
        let xlsx_model = UniversalDocumentModel {
            title: "매출".to_string(),
            sheet_cells: vec![
                (0, 0, "부서".to_string()),
                (0, 1, "매출".to_string()),
                (1, 0, "서울".to_string()),
                (1, 1, "1200".to_string()),
                (2, 0, "부산".to_string()),
                (2, 1, "800".to_string()),
            ],
            ..Default::default()
        };
        let xlsx_bytes =
            UniversalFormatConverter::encode(&xlsx_model, DocumentFormat::Xlsx).unwrap();
        let xlsx_payload = format!(
            r#"{{"action":"copilot_extract_attachment","filename":"q4_sales.xlsx","base64":"{}"}}"#,
            encode_b64(&xlsx_bytes)
        );
        let xlsx_res =
            ConsorsOfficeIpcRouter::dispatch("run_smart_assistant", &xlsx_payload).unwrap();
        let xv: serde_json::Value = serde_json::from_str(&xlsx_res).unwrap();
        assert_eq!(xv["status"], "ok", "{xlsx_res}");
        assert_eq!(xv["format"], "xlsx");
        let summary = xv["summary"].as_str().unwrap();
        assert!(summary.len() <= MAX_ATTACHMENT_SUMMARY_BYTES);
        assert!(
            summary.contains("부서") && summary.contains("서울"),
            "{summary}"
        );

        // 2. DOCX attachment with paragraphs & table
        let docx_model = UniversalDocumentModel {
            title: "2026년 업무계획".to_string(),
            paragraphs: vec![
                "제1장 추진 배경".to_string(),
                "예산 총액은 500백만원입니다.".to_string(),
            ],
            tables: vec![vec![
                vec!["항목".to_string(), "예산".to_string()],
                vec!["인건비".to_string(), "300".to_string()],
            ]],
            ..Default::default()
        };
        let docx_bytes =
            UniversalFormatConverter::encode(&docx_model, DocumentFormat::Docx).unwrap();
        let docx_payload = format!(
            r#"{{"action":"copilot_extract_attachment","filename":"plan.docx","base64":"{}"}}"#,
            encode_b64(&docx_bytes)
        );
        let docx_res =
            ConsorsOfficeIpcRouter::dispatch("run_smart_assistant", &docx_payload).unwrap();
        let dv: serde_json::Value = serde_json::from_str(&docx_res).unwrap();
        assert_eq!(dv["status"], "ok", "{docx_res}");
        assert_eq!(dv["format"], "docx");
        assert!(dv["summary"].as_str().unwrap().contains("제1장 추진 배경"));
        assert!(dv["summary"].as_str().unwrap().contains("[표 1]"));

        // 3. HWPX attachment
        let hwpx_bytes =
            UniversalFormatConverter::encode(&docx_model, DocumentFormat::Hwpx).unwrap();
        let hwpx_payload = format!(
            r#"{{"action":"copilot_extract_attachment","filename":"plan.hwpx","base64":"{}"}}"#,
            encode_b64(&hwpx_bytes)
        );
        let hwpx_res =
            ConsorsOfficeIpcRouter::dispatch("run_smart_assistant", &hwpx_payload).unwrap();
        let hv: serde_json::Value = serde_json::from_str(&hwpx_res).unwrap();
        assert_eq!(hv["status"], "ok", "{hwpx_res}");
        assert_eq!(hv["format"], "hwpx");
        assert!(hv["summary"].as_str().unwrap().contains("제1장 추진 배경"));

        // 4. Fail-Closed: disallowed extension, path traversal, >8 MiB base64, invalid base64
        for bad in [
            r#"{"action":"copilot_extract_attachment","filename":"malware.exe","base64":"SGVsbG8="}"#.to_string(),
            r#"{"action":"copilot_extract_attachment","filename":"../secret.xlsx","base64":"SGVsbG8="}"#.to_string(),
            r#"{"action":"copilot_extract_attachment","filename":"bad.docx","base64":"!!!not-base64!!!"}"#.to_string(),
            r#"{"action":"copilot_extract_attachment","filename":"empty.pdf","base64":""}"#.to_string(),
        ] {
            assert!(
                ConsorsOfficeIpcRouter::dispatch("run_smart_assistant", &bad).is_err(),
                "must fail closed for {bad}"
            );
        }

        // Oversized base64 (>8 MiB decoded equivalent) rejected before decode
        let huge_b64 = "A".repeat(MAX_ATTACHMENT_BASE64_BYTES + 16);
        let huge_entries = vec![
            (
                "filename".to_string(),
                StrictJsonValue::Str("huge.xlsx".to_string()),
            ),
            ("base64".to_string(), StrictJsonValue::Str(huge_b64)),
        ];
        assert!(matches!(
            handle_extract_attachment(&huge_entries),
            Err(ConsorsOfficeError::PayloadTooLarge { .. })
        ));
    }
}
