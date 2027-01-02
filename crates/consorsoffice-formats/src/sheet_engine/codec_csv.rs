//! RFC 4180 / CP949 CSV and TSV adapter backed by `xlsx6::formats::csv_codec` with streaming
//! Fail-Closed budget enforcement and O(1) table-driven CP949 decoding via `encoding_rs::EUC_KR`.

use xlsx6::edit::WorkbookEngine as Xlsx6Workbook;
use xlsx6::formats::{encode_cp949, CsvEncoding, WorkbookFormatsExt};
use xlsx6::grid::{CellAddr, CellValue, StoredCell, StyleId};

use crate::csv_markdown_codecs::{CsvColumnKind, CsvColumnProfile};
use crate::decode_budget::DecodeBudget;
use crate::text_decode::{decode_text_with_encoding, DetectedTextEncoding};
use crate::{ConsorsOfficeError, CsvCodec, FormatDetector, XmlSanitizer};

use super::map_engine_error;

/// Streaming RFC 4180 CSV/TSV parser enforcing byte, row, column, and cell caps *during* parsing
/// (never allocating an unbounded `Vec<Vec<String>>` upfront).
pub fn parse_csv_via_xlsx6(
    input: &str,
    delimiter: char,
    max_rows: usize,
    max_cols: usize,
    max_cells: usize,
) -> Result<Vec<Vec<String>>, ConsorsOfficeError> {
    if input.len() > FormatDetector::MAX_PAYLOAD_BYTES {
        return Err(ConsorsOfficeError::ResourceBudgetExceeded(
            "CSV 입력 크기가 허용 상한을 초과했습니다.".to_string(),
        ));
    }
    if input.is_empty() {
        return Ok(Vec::new());
    }

    let mut rows: Vec<Vec<String>> = Vec::new();
    let mut cur_row: Vec<String> = Vec::new();
    let mut cur_field = String::new();
    let mut total_cells = 0usize;
    let mut budget = DecodeBudget::new();
    let mut in_quotes = false;
    let mut at_field_start = true;
    let mut chars = input.chars().peekable();

    let push_field = |rows: &mut Vec<Vec<String>>,
                      cur_row: &mut Vec<String>,
                      cur_field: &mut String,
                      total_cells: &mut usize,
                      budget: &mut DecodeBudget|
     -> Result<(), ConsorsOfficeError> {
        if rows.len() >= max_rows {
            return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                "CSV 행 개수가 허용 예산을 초과했습니다.".to_string(),
            ));
        }
        if cur_row.len() >= max_cols {
            return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                "CSV 열 개수가 허용 예산을 초과했습니다.".to_string(),
            ));
        }
        *total_cells = total_cells.saturating_add(1);
        if *total_cells > max_cells {
            return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                "CSV 셀 개수가 허용 예산을 초과했습니다.".to_string(),
            ));
        }
        budget.charge_cell(cur_field.len(), "CSV/TSV 셀")?;
        cur_row.push(std::mem::take(cur_field));
        Ok(())
    };

    while let Some(ch) = chars.next() {
        if in_quotes {
            if ch == '"' {
                if chars.peek() == Some(&'"') {
                    let _ = chars.next();
                    cur_field.push('"');
                } else {
                    in_quotes = false;
                }
            } else {
                cur_field.push(ch);
            }
            continue;
        }
        if at_field_start && ch == '"' {
            in_quotes = true;
            at_field_start = false;
            continue;
        }
        if ch == delimiter {
            push_field(
                &mut rows,
                &mut cur_row,
                &mut cur_field,
                &mut total_cells,
                &mut budget,
            )?;
            at_field_start = true;
            continue;
        }
        if ch == '\r' || ch == '\n' {
            if ch == '\r' && chars.peek() == Some(&'\n') {
                let _ = chars.next();
            }
            push_field(
                &mut rows,
                &mut cur_row,
                &mut cur_field,
                &mut total_cells,
                &mut budget,
            )?;
            rows.push(std::mem::take(&mut cur_row));
            at_field_start = true;
            continue;
        }
        cur_field.push(ch);
        at_field_start = false;
    }

    if !cur_row.is_empty() || !cur_field.is_empty() || !at_field_start {
        push_field(
            &mut rows,
            &mut cur_row,
            &mut cur_field,
            &mut total_cells,
            &mut budget,
        )?;
        rows.push(cur_row);
    }

    Ok(rows)
}

/// Imports raw CSV/TSV bytes (auto-detecting UTF-8 BOM / UTF-16 BOM / UTF-8 / EUC-KR / CP949)
/// into an [`Xlsx6Workbook`], enforcing PD-262 byte, NUL, row, column, and cell budgets
/// Fail-Closed before building the workbook.
pub fn import_csv_bytes_via_xlsx6(
    sheet_name: &str,
    bytes: &[u8],
    delimiter: char,
) -> Result<Xlsx6Workbook, ConsorsOfficeError> {
    let (wb, _, _) = import_csv_bytes_with_profile(sheet_name, bytes, delimiter)?;
    Ok(wb)
}

/// Imports raw CSV/TSV bytes with deterministic Korean encoding detection and leading-zero-
/// preserving column profiles: cells in [`CsvColumnKind::TextLeadingZero`] columns (phone
/// numbers, 5-digit postal codes, business registration numbers, zero-padded IDs) are stored as
/// [`CellValue::Text`] so leading zeros are never stripped by numeric inference.
pub fn import_csv_bytes_with_profile(
    sheet_name: &str,
    bytes: &[u8],
    delimiter: char,
) -> Result<(Xlsx6Workbook, DetectedTextEncoding, Vec<CsvColumnProfile>), ConsorsOfficeError> {
    if bytes.len() > FormatDetector::MAX_PAYLOAD_BYTES {
        return Err(ConsorsOfficeError::ResourceBudgetExceeded(
            "CSV 파일 크기가 허용 상한을 초과했습니다.".to_string(),
        ));
    }
    let (text, encoding) = decode_text_with_encoding(bytes, "CSV/TSV")?;
    if XmlSanitizer::find_byte_swar(text.as_bytes(), 0, 0x00).is_some() {
        return Err(ConsorsOfficeError::InvalidUtf8(
            "CSV/TSV 스트림에 NUL(0x00) 바이트가 포함되어 있습니다.".to_string(),
        ));
    }
    let rows = parse_csv_via_xlsx6(
        &text,
        delimiter,
        CsvCodec::MAX_ROWS,
        CsvCodec::MAX_COLS,
        CsvCodec::MAX_GRID_CELLS,
    )?;
    let profiles = CsvCodec::infer_column_profiles(&rows);
    let mut wb = Xlsx6Workbook::from_csv_bytes(sheet_name, text.as_bytes(), delimiter, None)
        .map_err(map_engine_error)?;

    // Re-assert exact string values on leading-zero columns so `01234` never turns into `1234`.
    let text_cols: Vec<usize> = profiles
        .iter()
        .filter(|p| p.kind == CsvColumnKind::TextLeadingZero)
        .map(|p| p.column_index)
        .collect();
    if !text_cols.is_empty() {
        if let Some(sid) = wb.sheet_id(sheet_name) {
            if let Some(sh) = wb.sheet_mut_by_id(sid) {
                for (r_idx, row) in rows.iter().enumerate() {
                    let Ok(r_1) = u32::try_from(r_idx.saturating_add(1)) else {
                        break;
                    };
                    for &c_idx in &text_cols {
                        let Some(raw) = row.get(c_idx) else {
                            continue;
                        };
                        if raw.is_empty() {
                            continue;
                        }
                        let Ok(c_1) = u16::try_from(c_idx.saturating_add(1)) else {
                            continue;
                        };
                        if let Ok(addr) = CellAddr::new(r_1, c_1) {
                            let existing_style =
                                sh.get(addr).map_or(StyleId::default(), |c| c.style);
                            sh.set_cell(
                                addr,
                                StoredCell {
                                    raw_formula: None,
                                    value: CellValue::Text(raw.clone()),
                                    style: existing_style,
                                    is_spill_ghost: false,
                                },
                            );
                        }
                    }
                }
            }
        }
    }

    Ok((wb, encoding, profiles))
}

/// Exports a worksheet from an [`Xlsx6Workbook`] to CSV/TSV bytes.
pub fn export_csv_bytes_via_xlsx6(
    eng: &Xlsx6Workbook,
    sheet_name: &str,
    delimiter: char,
    encoding: CsvEncoding,
) -> Result<Vec<u8>, ConsorsOfficeError> {
    eng.export_sheet_csv_bytes(sheet_name, delimiter, encoding)
        .map_err(map_engine_error)
}

/// Decodes CP949 (Windows-949 / WHATWG EUC-KR) bytes in O(N) time with O(1) table lookup via
/// `encoding_rs::EUC_KR`, failing closed on invalid or truncated multi-byte sequences.
pub fn decode_cp949_bytes(bytes: &[u8]) -> Result<String, ConsorsOfficeError> {
    if bytes.len() > FormatDetector::MAX_PAYLOAD_BYTES {
        return Err(ConsorsOfficeError::ResourceBudgetExceeded(
            "CP949 입력 크기가 허용 상한을 초과했습니다.".to_string(),
        ));
    }
    let (cow, had_errors) = encoding_rs::EUC_KR.decode_without_bom_handling(bytes);
    if had_errors {
        return Err(ConsorsOfficeError::InvalidUtf8(
            "CP949 인코딩 문자열이 손상되었거나 잘렸습니다.".to_string(),
        ));
    }
    Ok(cow.into_owned())
}

/// Encodes UTF-8 text to CP949 bytes using `xlsx6::formats::encode_cp949`.
pub fn encode_cp949_bytes(text: &str) -> Vec<u8> {
    encode_cp949(text)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::csv_markdown_codecs::LeadingZeroColumnReason;

    #[test]
    fn import_csv_bytes_with_profile_preserves_leading_zeros_across_cp949_and_utf8_bom() {
        let csv_text = "이름,전화번호,우편번호,금액\r\n홍길동,010-1234-5678,01234,50000\r\n";
        let cp949 = encode_cp949_bytes(csv_text);
        let (wb, enc, profiles) = import_csv_bytes_with_profile("Sheet1", &cp949, ',').unwrap();
        assert!(matches!(
            enc,
            DetectedTextEncoding::EucKr | DetectedTextEncoding::Cp949
        ));
        assert_eq!(profiles[1].kind, CsvColumnKind::TextLeadingZero);
        assert_eq!(profiles[1].reason, Some(LeadingZeroColumnReason::PhoneKr));
        assert_eq!(profiles[2].kind, CsvColumnKind::TextLeadingZero);
        assert_eq!(
            profiles[2].reason,
            Some(LeadingZeroColumnReason::PostalCodeKr)
        );
        assert_eq!(profiles[3].kind, CsvColumnKind::General);

        let sid = wb.sheet_id("Sheet1").unwrap();
        let sh = wb.sheets_slice().get(sid.0 as usize).unwrap();
        assert_eq!(
            sh.get(CellAddr::new(2, 2).unwrap()).map(|c| &c.value),
            Some(&CellValue::Text("010-1234-5678".to_string()))
        );
        assert_eq!(
            sh.get(CellAddr::new(2, 3).unwrap()).map(|c| &c.value),
            Some(&CellValue::Text("01234".to_string()))
        );
        assert_eq!(
            sh.get(CellAddr::new(2, 4).unwrap()).map(|c| &c.value),
            Some(&CellValue::Number(50_000.0))
        );
    }

    #[test]
    fn import_csv_bytes_with_profile_rejects_nul_and_truncated_cp949() {
        assert!(matches!(
            import_csv_bytes_with_profile("Sheet1", b"a,b\n1,\x002\n", ','),
            Err(ConsorsOfficeError::InvalidUtf8(_))
        ));
        assert!(matches!(
            import_csv_bytes_with_profile("Sheet1", &[b'a', b',', 0xB0], ','),
            Err(ConsorsOfficeError::InvalidUtf8(_))
        ));
    }
}
