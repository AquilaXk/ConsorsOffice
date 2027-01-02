//! RFC 4180 / CP949 CSV and TSV adapter with streaming Fail-Closed budget enforcement and O(1)
//! table-driven CP949 encoding/decoding via `encoding_rs::EUC_KR`.

use crate::csv_markdown_codecs::{CsvColumnKind, CsvColumnProfile};
use crate::decode_budget::DecodeBudget;
use crate::text_decode::{decode_text_with_encoding, DetectedTextEncoding};
use crate::{CellValueKind, ConsorsOfficeError, CsvCodec, FormatDetector, XmlSanitizer};

use super::{PackedCellCoordinate, WorkbookEngine};

/// Output character encoding for CSV/TSV export.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CsvEncoding {
    Utf8,
    Utf8Bom,
    Cp949,
}

/// Streaming RFC 4180 CSV/TSV parser enforcing byte, row, column, and cell caps *during* parsing
/// (never allocating an unbounded `Vec<Vec<String>>` upfront).
pub fn parse_csv(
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
/// into a [`WorkbookEngine`], enforcing PD-262 byte, NUL, row, column, and cell budgets
/// Fail-Closed before building the workbook.
pub fn import_csv_bytes(
    sheet_name: &str,
    bytes: &[u8],
    delimiter: char,
) -> Result<WorkbookEngine, ConsorsOfficeError> {
    let (wb, _, _) = import_csv_bytes_with_profile(sheet_name, bytes, delimiter)?;
    Ok(wb)
}

/// Imports raw CSV/TSV bytes with deterministic Korean encoding detection and leading-zero-
/// preserving column profiles: cells in [`CsvColumnKind::TextLeadingZero`] columns (phone
/// numbers, 5-digit postal codes, business registration numbers, zero-padded IDs) are stored
/// with explicit [`CellValueKind::Text`] so leading zeros are never stripped by numeric inference.
pub fn import_csv_bytes_with_profile(
    sheet_name: &str,
    bytes: &[u8],
    delimiter: char,
) -> Result<(WorkbookEngine, DetectedTextEncoding, Vec<CsvColumnProfile>), ConsorsOfficeError> {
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
    let rows = parse_csv(
        &text,
        delimiter,
        CsvCodec::MAX_ROWS,
        CsvCodec::MAX_COLS,
        CsvCodec::MAX_GRID_CELLS,
    )?;
    let profiles = CsvCodec::infer_column_profiles(&rows);
    let mut wb = WorkbookEngine::new();
    let sh = wb.add_sheet(sheet_name);

    for (r_idx, row) in rows.iter().enumerate() {
        let Ok(r0) = u32::try_from(r_idx) else {
            break;
        };
        for (c_idx, raw) in row.iter().enumerate() {
            if raw.is_empty() {
                continue;
            }
            let Ok(c0) = u32::try_from(c_idx) else {
                continue;
            };
            let Ok(coord) = PackedCellCoordinate::new(r0, c0) else {
                continue;
            };
            let is_leading_zero = profiles
                .get(c_idx)
                .is_some_and(|p| p.kind == CsvColumnKind::TextLeadingZero);
            let kind = if is_leading_zero {
                Some(CellValueKind::Text)
            } else {
                None
            };
            sh.set_cell_typed_coord(coord, raw.clone(), kind);
        }
    }

    Ok((wb, encoding, profiles))
}

/// Exports a worksheet from a [`WorkbookEngine`] to RFC 4180 CSV/TSV bytes.
pub fn export_csv_bytes(
    eng: &WorkbookEngine,
    sheet_name: &str,
    delimiter: char,
    encoding: CsvEncoding,
) -> Result<Vec<u8>, ConsorsOfficeError> {
    let Some(sh) = eng.sheet(sheet_name) else {
        return Err(ConsorsOfficeError::InvalidArgument(format!(
            "내보낼 시트를 찾을 수 없습니다: {sheet_name}"
        )));
    };
    let vals = eng.recalculate_sheet_values(sheet_name);
    let mut max_r = 0u32;
    let mut max_c = 0u32;
    let mut any = false;
    for &coord in sh.raw_cells().keys().chain(vals.keys()) {
        any = true;
        max_r = max_r.max(coord.row());
        max_c = max_c.max(coord.col());
    }
    let mut out = String::new();
    if any {
        let rows = (max_r as usize).saturating_add(1);
        let cols = (max_c as usize).saturating_add(1);
        if rows > CsvCodec::MAX_ROWS
            || cols > CsvCodec::MAX_COLS
            || rows.saturating_mul(cols) > CsvCodec::MAX_GRID_CELLS
        {
            return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                "CSV 내보내기 격자 크기({rows}행×{cols}열)가 보안 상한(행 {}, 열 {}, 셀 {})을 초과했습니다.",
                CsvCodec::MAX_ROWS,
                CsvCodec::MAX_COLS,
                CsvCodec::MAX_GRID_CELLS
            )));
        }
        for r in 0..=max_r {
            for c in 0..=max_c {
                if c > 0 {
                    out.push(delimiter);
                }
                if let Ok(coord) = PackedCellCoordinate::new(r, c) {
                    let field = vals
                        .get(&coord)
                        .map(|v| v.to_display_string())
                        .unwrap_or_default();
                    if field.contains(delimiter)
                        || field.contains('"')
                        || field.contains('\n')
                        || field.contains('\r')
                    {
                        out.push('"');
                        out.push_str(&field.replace('"', "\"\""));
                        out.push('"');
                    } else {
                        out.push_str(&field);
                    }
                }
                if out.len() > FormatDetector::MAX_PAYLOAD_BYTES {
                    return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                        "CSV 내보내기 출력 크기가 허용 상한을 초과했습니다.".to_string(),
                    ));
                }
            }
            out.push_str("\r\n");
            if out.len() > FormatDetector::MAX_PAYLOAD_BYTES {
                return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                    "CSV 내보내기 출력 크기가 허용 상한을 초과했습니다.".to_string(),
                ));
            }
        }
    }
    match encoding {
        CsvEncoding::Utf8 => Ok(out.into_bytes()),
        CsvEncoding::Utf8Bom => {
            let mut bytes = Vec::with_capacity(3 + out.len());
            bytes.extend_from_slice(&[0xEF, 0xBB, 0xBF]);
            bytes.extend_from_slice(out.as_bytes());
            Ok(bytes)
        }
        CsvEncoding::Cp949 => Ok(encode_cp949_bytes(&out)),
    }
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

/// Encodes UTF-8 text to CP949 (WHATWG EUC-KR superset covering all 11,172 Hangul syllables) via
/// `encoding_rs::EUC_KR`.
pub fn encode_cp949_bytes(text: &str) -> Vec<u8> {
    let (cow, _, _) = encoding_rs::EUC_KR.encode(text);
    cow.into_owned()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::csv_markdown_codecs::LeadingZeroColumnReason;
    use crate::sheet_engine::EvaluatedCellValue;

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

        assert_eq!(
            wb.evaluate_cell("Sheet1", "B2"),
            EvaluatedCellValue::Text("010-1234-5678".to_string())
        );
        assert_eq!(
            wb.evaluate_cell("Sheet1", "C2"),
            EvaluatedCellValue::Text("01234".to_string())
        );
        assert_eq!(
            wb.evaluate_cell("Sheet1", "D2"),
            EvaluatedCellValue::Number(50_000.0)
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
