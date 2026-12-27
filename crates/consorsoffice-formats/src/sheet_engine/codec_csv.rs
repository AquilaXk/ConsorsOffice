//! RFC 4180 / CP949 CSV and TSV adapter backed by `xlsx6::formats::csv_codec`.

use xlsx6::edit::WorkbookEngine as Xlsx6Workbook;
use xlsx6::formats::{
    decode_cp949, encode_cp949, parse_rfc4180_records, CsvEncoding, WorkbookFormatsExt,
};

use crate::ConsorsOfficeError;

use super::map_engine_error;

/// Parses RFC 4180 CSV/TSV text via `xlsx6::formats::parse_rfc4180_records` with bounded caps.
pub fn parse_csv_via_xlsx6(
    input: &str,
    delimiter: char,
    max_rows: usize,
    max_cols: usize,
    max_cells: usize,
) -> Result<Vec<Vec<String>>, ConsorsOfficeError> {
    let rows = parse_rfc4180_records(input, delimiter);
    if rows.len() > max_rows {
        return Err(ConsorsOfficeError::ResourceBudgetExceeded(
            "CSV 행 개수가 허용 예산을 초과했습니다.".to_string(),
        ));
    }
    let mut total = 0usize;
    for row in &rows {
        if row.len() > max_cols {
            return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                "CSV 열 개수가 허용 예산을 초과했습니다.".to_string(),
            ));
        }
        total = total.saturating_add(row.len());
        if total > max_cells {
            return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                "CSV 셀 개수가 허용 예산을 초과했습니다.".to_string(),
            ));
        }
    }
    Ok(rows)
}

/// Imports raw CSV/TSV bytes (auto-detecting UTF-8 BOM / UTF-8 / CP949) into an [`Xlsx6Workbook`].
pub fn import_csv_bytes_via_xlsx6(
    sheet_name: &str,
    bytes: &[u8],
    delimiter: char,
) -> Result<Xlsx6Workbook, ConsorsOfficeError> {
    Xlsx6Workbook::from_csv_bytes(sheet_name, bytes, delimiter, None).map_err(map_engine_error)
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

/// Decodes CP949 bytes using `xlsx6::formats::decode_cp949`.
pub fn decode_cp949_bytes(bytes: &[u8]) -> Result<String, ConsorsOfficeError> {
    decode_cp949(bytes).map_err(map_engine_error)
}

/// Encodes UTF-8 text to CP949 bytes using `xlsx6::formats::encode_cp949`.
pub fn encode_cp949_bytes(text: &str) -> Vec<u8> {
    encode_cp949(text)
}
