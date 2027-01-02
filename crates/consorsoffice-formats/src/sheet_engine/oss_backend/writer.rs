//! Standards-compliant `.xlsx` writer backed by `rust_xlsxwriter` 0.109 (MIT OR Apache-2.0)
//! with Fail-Closed size, cell, and dimension bounds.

use std::collections::{HashMap, HashSet};

use rust_xlsxwriter::{Format, Formula, Workbook, XlsxError};

use crate::ConsorsOfficeError;

use super::engine::{
    OssCellKind, OssCellSnapshot, OssWorkbookEngine, MAX_OSS_GRID_COLS, MAX_OSS_GRID_ROWS,
    MAX_OSS_SHEETS, MAX_OSS_TOTAL_CELLS,
};

/// Fail-Closed upper bounds enforced during `.xlsx` export.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct OssWriteLimits {
    pub max_sheets: usize,
    pub max_total_cells: usize,
    pub max_rows: u32,
    pub max_cols: u32,
    pub max_cell_text_chars: usize,
    pub max_output_bytes: usize,
}

impl Default for OssWriteLimits {
    fn default() -> Self {
        Self {
            max_sheets: MAX_OSS_SHEETS,
            max_total_cells: MAX_OSS_TOTAL_CELLS,
            max_rows: MAX_OSS_GRID_ROWS,
            max_cols: MAX_OSS_GRID_COLS,
            max_cell_text_chars: 32_767,
            max_output_bytes: 128 * 1024 * 1024,
        }
    }
}

/// Serializes `engine` to `.xlsx` bytes via `rust_xlsxwriter` using [`OssWriteLimits::default`].
pub fn write_workbook_xlsx_bytes(
    engine: &OssWorkbookEngine,
) -> Result<Vec<u8>, ConsorsOfficeError> {
    write_workbook_xlsx_bytes_with_limits(engine, &OssWriteLimits::default())
}

/// Serializes `engine` to `.xlsx` bytes enforcing `limits` Fail-Closed.
pub fn write_workbook_xlsx_bytes_with_limits(
    engine: &OssWorkbookEngine,
    limits: &OssWriteLimits,
) -> Result<Vec<u8>, ConsorsOfficeError> {
    let sheet_count = engine.sheet_count();
    if sheet_count == 0 {
        return Err(ConsorsOfficeError::InvalidArgument(
            "저장할 시트가 없습니다.".to_string(),
        ));
    }
    if sheet_count > limits.max_sheets {
        return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
            "저장 시트 수({sheet_count})가 허용 상한({})을 초과했습니다.",
            limits.max_sheets
        )));
    }

    let mut wb = Workbook::new();
    let mut written_cells: usize = 0;

    for (s_idx, sheet_name) in engine.sheet_names().into_iter().enumerate() {
        let ws = wb.add_worksheet();
        ws.set_name(&sheet_name).map_err(map_xlsx_err)?;

        let cells = engine.collect_sheet_cells_sorted(s_idx)?;
        let mut cell_by_pos: HashMap<(u32, u32), &OssCellSnapshot> =
            HashMap::with_capacity(cells.len());
        for snap in &cells {
            if snap.row >= limits.max_rows || snap.col >= limits.max_cols {
                return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                    "저장 셀 좌표({}, {})가 허용 상한({}x{})을 초과했습니다.",
                    snap.row, snap.col, limits.max_rows, limits.max_cols
                )));
            }
            if snap.display.chars().count() > limits.max_cell_text_chars {
                return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                    "셀({}) 문자열 길이가 SpreadsheetML 상한({}자)을 초과했습니다.",
                    snap.a1, limits.max_cell_text_chars
                )));
            }
            written_cells = written_cells.saturating_add(1);
            if written_cells > limits.max_total_cells {
                return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                    "저장 총 셀 수({written_cells})가 허용 상한({})을 초과했습니다.",
                    limits.max_total_cells
                )));
            }
            cell_by_pos.insert((snap.row, snap.col), snap);
        }

        // Apply merged regions first, then write non-covered cells (including anchor numbers/formulas).
        let mut merged_covered: HashSet<(u32, u32)> = HashSet::new();
        for merge in engine.merged_ranges(s_idx) {
            if merge.row0 >= limits.max_rows
                || merge.row1 >= limits.max_rows
                || merge.col0 >= limits.max_cols
                || merge.col1 >= limits.max_cols
            {
                return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                    "병합 범위가 허용 저장 크기를 초과했습니다.".to_string(),
                ));
            }
            if merge.row0 == merge.row1 && merge.col0 == merge.col1 {
                continue;
            }
            let c0 = u16::try_from(merge.col0).map_err(|_| {
                ConsorsOfficeError::InvalidArgument(
                    "병합 시작 열이 범위를 초과했습니다.".to_string(),
                )
            })?;
            let c1 = u16::try_from(merge.col1).map_err(|_| {
                ConsorsOfficeError::InvalidArgument("병합 끝 열이 범위를 초과했습니다.".to_string())
            })?;
            let fmt = build_cell_format(engine.cell_number_format(s_idx, merge.row0, merge.col0));
            let anchor_text = cell_by_pos
                .get(&(merge.row0, merge.col0))
                .filter(|s| s.raw_formula.is_none() && s.kind == OssCellKind::Text)
                .map_or("", |s| s.display.as_str());
            ws.merge_range(merge.row0, c0, merge.row1, c1, anchor_text, &fmt)
                .map_err(map_xlsx_err)?;
            for r in merge.row0..=merge.row1 {
                for c in merge.col0..=merge.col1 {
                    if r != merge.row0 || c != merge.col0 {
                        merged_covered.insert((r, c));
                    }
                }
            }
        }

        for snap in &cells {
            if merged_covered.contains(&(snap.row, snap.col)) {
                continue;
            }
            let col = u16::try_from(snap.col).map_err(|_| {
                ConsorsOfficeError::InvalidArgument(format!(
                    "열 인덱스({})가 SpreadsheetML 상한을 초과했습니다.",
                    snap.col
                ))
            })?;
            let fmt_opt = engine.cell_number_format(s_idx, snap.row, snap.col);
            let fmt = fmt_opt.map(|f| Format::new().set_num_format(f));

            if let Some(ref formula_str) = snap.raw_formula {
                let mut formula = Formula::new(formula_str);
                if !snap.display.is_empty() {
                    formula = formula.set_result(&snap.display);
                }
                match fmt.as_ref() {
                    Some(f) => {
                        ws.write_formula_with_format(snap.row, col, formula, f)
                            .map_err(map_xlsx_err)?;
                    }
                    None => {
                        ws.write_formula(snap.row, col, formula)
                            .map_err(map_xlsx_err)?;
                    }
                }
                continue;
            }

            match snap.kind {
                OssCellKind::Empty => {}
                OssCellKind::Number => {
                    let num = snap.numeric_value.unwrap_or(0.0);
                    if !num.is_finite() {
                        return Err(ConsorsOfficeError::InvalidArgument(format!(
                            "셀({})의 비유한 숫자는 XLSX로 저장할 수 없습니다.",
                            snap.a1
                        )));
                    }
                    match fmt.as_ref() {
                        Some(f) => {
                            ws.write_number_with_format(snap.row, col, num, f)
                                .map_err(map_xlsx_err)?;
                        }
                        None => {
                            ws.write_number(snap.row, col, num).map_err(map_xlsx_err)?;
                        }
                    }
                }
                OssCellKind::Boolean => {
                    let b = snap.display.eq_ignore_ascii_case("TRUE");
                    match fmt.as_ref() {
                        Some(f) => {
                            ws.write_boolean_with_format(snap.row, col, b, f)
                                .map_err(map_xlsx_err)?;
                        }
                        None => {
                            ws.write_boolean(snap.row, col, b).map_err(map_xlsx_err)?;
                        }
                    }
                }
                OssCellKind::Text | OssCellKind::Error => match fmt.as_ref() {
                    Some(f) => {
                        ws.write_string_with_format(snap.row, col, &snap.display, f)
                            .map_err(map_xlsx_err)?;
                    }
                    None => {
                        ws.write_string(snap.row, col, &snap.display)
                            .map_err(map_xlsx_err)?;
                    }
                },
            }
        }
    }

    let bytes = wb.save_to_buffer().map_err(map_xlsx_err)?;
    if bytes.len() > limits.max_output_bytes {
        return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
            "생성된 XLSX 크기({} bytes)가 상한({} bytes)을 초과했습니다.",
            bytes.len(),
            limits.max_output_bytes
        )));
    }
    Ok(bytes)
}

fn build_cell_format(num_fmt: Option<&str>) -> Format {
    match num_fmt {
        Some(code) if !code.is_empty() => Format::new().set_num_format(code),
        _ => Format::new(),
    }
}

fn map_xlsx_err(err: XlsxError) -> ConsorsOfficeError {
    eprintln!("xlsx write error: {err}");
    ConsorsOfficeError::CorruptedContainer("XLSX 파일을 저장하지 못했습니다.".to_string())
}
