//! RFC 4180 / CP949 CSV and TSV adapter backed by `xlsx6::formats::csv_codec` with streaming
//! Fail-Closed budget enforcement and O(1) table-driven CP949 decoding via `encoding_rs::EUC_KR`.

use xlsx6::edit::WorkbookEngine as Xlsx6Workbook;
use xlsx6::formats::{encode_cp949, CsvEncoding, WorkbookFormatsExt};

use crate::decode_budget::DecodeBudget;
use crate::{ConsorsOfficeError, CsvCodec, FormatDetector};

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

/// Imports raw CSV/TSV bytes (auto-detecting UTF-8 BOM / UTF-8 / CP949) into an [`Xlsx6Workbook`],
/// enforcing PD-262 byte, row, column, and cell budgets Fail-Closed before building the workbook.
pub fn import_csv_bytes_via_xlsx6(
    sheet_name: &str,
    bytes: &[u8],
    delimiter: char,
) -> Result<Xlsx6Workbook, ConsorsOfficeError> {
    if bytes.len() > FormatDetector::MAX_PAYLOAD_BYTES {
        return Err(ConsorsOfficeError::ResourceBudgetExceeded(
            "CSV 파일 크기가 허용 상한을 초과했습니다.".to_string(),
        ));
    }
    let decoded_owned;
    let text: &str = if let Some(stripped) = bytes.strip_prefix(&[0xEF, 0xBB, 0xBF]) {
        std::str::from_utf8(stripped)
            .map_err(|_| ConsorsOfficeError::InvalidUtf8("CSV UTF-8 BOM 텍스트 오류".to_string()))?
    } else if let Ok(s) = std::str::from_utf8(bytes) {
        s
    } else {
        decoded_owned = decode_cp949_bytes(bytes)?;
        &decoded_owned
    };
    let _ = parse_csv_via_xlsx6(
        text,
        delimiter,
        CsvCodec::MAX_ROWS,
        CsvCodec::MAX_COLS,
        CsvCodec::MAX_GRID_CELLS,
    )?;
    Xlsx6Workbook::from_csv_bytes(sheet_name, text.as_bytes(), delimiter, None)
        .map_err(map_engine_error)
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
