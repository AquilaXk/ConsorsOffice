//! Core open-source spreadsheet engine (resilient reader ingestion + `ironcalc_base` evaluation +
//! O(viewport) virtual grid windowing; see `THIRD_PARTY_NOTICES.md`).

use std::collections::HashMap;
use std::io::Cursor;

use calamine::{Data, Ods, Range, Reader, Xls, Xlsx};
use ironcalc_base::cell::CellValue;
use ironcalc_base::expressions::types::Area;
use ironcalc_base::types::CellType;
use ironcalc_base::Model;
use serde::{Deserialize, Serialize};

use crate::sheet_engine::{EvaluatedCellValue, FormulaError, PackedCellCoordinate};
use crate::{CellBox, ConsorsOfficeError};

use super::normalizer::shift_formula_relative_rows;
use super::preflight::{
    preflight_and_audit_spreadsheet, OssPreflightLimits, SheetFeatureLossReport,
    SpreadsheetContainerKind,
};

/// Maximum rows allowed in the OSS spreadsheet engine (SpreadsheetML standard ceiling).
pub const MAX_OSS_GRID_ROWS: u32 = 1_048_576;
/// Maximum columns allowed in the OSS spreadsheet engine (SpreadsheetML standard ceiling).
pub const MAX_OSS_GRID_COLS: u32 = 16_384;
/// Maximum worksheets allowed per workbook.
pub const MAX_OSS_SHEETS: usize = 256;
/// Maximum populated cells ingested per workbook under default PD-262 limits.
pub const MAX_OSS_TOTAL_CELLS: usize = 500_000;
/// Maximum cells returned by a single O(viewport) virtual-grid window query.
pub const MAX_OSS_VIEWPORT_CELLS: usize = 4_096;

/// Semantic kind of an evaluated cell in [`OssWorkbookEngine`].
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum OssCellKind {
    Empty,
    Number,
    Text,
    Boolean,
    Error,
}

/// Snapshot of a single evaluated cell returned by [`OssWorkbookEngine::get_cell_snapshot`].
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct OssCellSnapshot {
    pub row: u32,
    pub col: u32,
    pub a1: String,
    pub kind: OssCellKind,
    pub display: String,
    pub raw_formula: Option<String>,
    pub numeric_value: Option<f64>,
    pub is_error: bool,
}

/// Rectangular 0-based virtual-grid viewport query for O(viewport) rendering.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct VirtualGridViewport {
    pub sheet: usize,
    pub row_start: u32,
    pub row_end: u32,
    pub col_start: u32,
    pub col_end: u32,
}

impl VirtualGridViewport {
    /// Creates and validates a bounded viewport window (`<= MAX_OSS_VIEWPORT_CELLS`).
    pub fn new(
        sheet: usize,
        row_start: u32,
        row_end: u32,
        col_start: u32,
        col_end: u32,
    ) -> Result<Self, ConsorsOfficeError> {
        if row_start > row_end || col_start > col_end {
            return Err(ConsorsOfficeError::InvalidArgument(
                "가상 그리드 뷰포트의 시작 좌표가 끝 좌표보다 클 수 없습니다.".to_string(),
            ));
        }
        if row_end >= MAX_OSS_GRID_ROWS || col_end >= MAX_OSS_GRID_COLS {
            return Err(ConsorsOfficeError::InvalidArgument(
                "가상 그리드 뷰포트 좌표가 허용 시트 경계를 벗어났습니다.".to_string(),
            ));
        }
        let rows = usize::try_from(row_end - row_start + 1).unwrap_or(usize::MAX);
        let cols = usize::try_from(col_end - col_start + 1).unwrap_or(usize::MAX);
        let count = rows.saturating_mul(cols);
        if count > MAX_OSS_VIEWPORT_CELLS {
            return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                "가상 그리드 뷰포트 셀 수({count})가 상한({MAX_OSS_VIEWPORT_CELLS})을 초과했습니다."
            )));
        }
        Ok(Self {
            sheet,
            row_start,
            row_end,
            col_start,
            col_end,
        })
    }
}

/// One populated cell inside a [`ViewportWindow`].
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ViewportCell {
    pub row: u32,
    pub col: u32,
    pub a1: String,
    pub kind: OssCellKind,
    pub display: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub raw_formula: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub numeric_value: Option<f64>,
    pub is_error: bool,
    /// `(row_span, col_span)` when this cell is the top-left anchor of a merged range.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub merge_span: Option<(u32, u32)>,
}

/// Serializable 0-based inclusive merged cell box returned inside [`ViewportWindow`].
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct ViewportMergeBox {
    pub row0: u32,
    pub col0: u32,
    pub row1: u32,
    pub col1: u32,
}

impl From<CellBox> for ViewportMergeBox {
    fn from(b: CellBox) -> Self {
        Self {
            row0: b.row0,
            col0: b.col0,
            row1: b.row1,
            col1: b.col1,
        }
    }
}

/// Result of an O(viewport) virtual grid window query.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ViewportWindow {
    pub sheet_index: usize,
    pub sheet_name: String,
    pub viewport: VirtualGridViewport,
    pub cells: Vec<ViewportCell>,
    pub merged_ranges_in_view: Vec<ViewportMergeBox>,
    pub total_populated_cells: usize,
}

/// Result returned by [`OssWorkbookEngine::unmerge_and_fill`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct UnmergeFillResult {
    pub unmerged: Vec<CellBox>,
    pub filled: Vec<(u32, u32, String)>,
}

/// Per-sheet structural summary for diagnostics and corpus reporting.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct OssSheetSummary {
    pub index: usize,
    pub name: String,
    pub populated_cells: usize,
    pub formula_cells: usize,
    pub merged_range_count: usize,
    pub max_row: u32,
    pub max_col: u32,
}

/// Open-source spreadsheet workbook engine combining resilient multi-format ingestion and
/// `ironcalc_base` formula calculation with Fail-Closed bounds, loss reporting, and O(viewport) queries.
pub struct OssWorkbookEngine {
    model: Model<'static>,
    container_kind: SpreadsheetContainerKind,
    loss_report: SheetFeatureLossReport,
    merged_ranges: Vec<Vec<CellBox>>,
    number_formats: HashMap<(usize, u32, u32), String>,
    populated_counts: Vec<usize>,
    formula_counts: Vec<usize>,
}

impl OssWorkbookEngine {
    /// Creates a new blank workbook with the specified sheet names.
    pub fn new_with_sheets(sheet_names: &[&str]) -> Result<Self, ConsorsOfficeError> {
        if sheet_names.is_empty() {
            return Err(ConsorsOfficeError::InvalidArgument(
                "워크북에는 최소 1개의 시트가 필요합니다.".to_string(),
            ));
        }
        if sheet_names.len() > MAX_OSS_SHEETS {
            return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                "시트 수({})가 허용 상한({MAX_OSS_SHEETS})을 초과했습니다.",
                sheet_names.len()
            )));
        }

        let mut model = Model::new_empty("workbook", "en", "UTC", "en")
            .map_err(|e| ConsorsOfficeError::FormulaError(format!("OSS 엔진 초기화 실패: {e}")))?;
        configure_sheet_names(&mut model, sheet_names)?;
        let count = sheet_names.len();
        Ok(Self {
            model,
            container_kind: SpreadsheetContainerKind::Xlsx,
            loss_report: SheetFeatureLossReport::default(),
            merged_ranges: vec![Vec::new(); count],
            number_formats: HashMap::new(),
            populated_counts: vec![0; count],
            formula_counts: vec![0; count],
        })
    }

    /// Ingests an `.xlsx`, `.xlsm`, `.ods`, or `.xls` byte slice with default PD-262 limits,
    /// performs feature-loss auditing, loads all sheets/cells/formulas/merges into
    /// `ironcalc_base::Model`, and evaluates the workbook.
    pub fn from_bytes(bytes: &[u8]) -> Result<Self, ConsorsOfficeError> {
        Self::from_bytes_with_limits(bytes, &OssPreflightLimits::default())
    }

    /// Ingests spreadsheet bytes enforcing caller-specified [`OssPreflightLimits`] Fail-Closed.
    pub fn from_bytes_with_limits(
        bytes: &[u8],
        limits: &OssPreflightLimits,
    ) -> Result<Self, ConsorsOfficeError> {
        let preflight = preflight_and_audit_spreadsheet(bytes, limits)?;
        let loaded = match preflight.kind {
            SpreadsheetContainerKind::Xlsx | SpreadsheetContainerKind::Xlsm => {
                load_oss_xlsx(bytes, limits)?
            }
            SpreadsheetContainerKind::Ods => load_oss_ods(bytes, limits)?,
            SpreadsheetContainerKind::Xls => load_oss_xls(bytes, limits)?,
        };

        let mut model = Model::new_empty("workbook", "en", "UTC", "en").map_err(|e| {
            ConsorsOfficeError::FormulaError(format!("OSS 수식 모델 초기화 실패: {e}"))
        })?;
        let name_refs: Vec<&str> = loaded.sheets.iter().map(|s| s.name.as_str()).collect();
        configure_sheet_names(&mut model, &name_refs)?;

        let sheet_count = loaded.sheets.len();
        let mut merged_ranges = vec![Vec::new(); sheet_count];
        let mut populated_counts = vec![0usize; sheet_count];
        let mut formula_counts = vec![0usize; sheet_count];

        // Pass 1: load scalar values across all sheets first so cross-sheet references resolve cleanly.
        for (s_idx, sheet) in loaded.sheets.iter().enumerate() {
            let s_u32 = s_idx as u32;
            for &(row0, col0, ref val) in &sheet.values {
                let row1 = (row0 + 1) as i32;
                let col1 = (col0 + 1) as i32;
                match val {
                    CalCellVal::Number(n) => {
                        model
                            .update_cell_with_number(s_u32, row1, col1, *n)
                            .map_err(map_ic_err)?;
                    }
                    CalCellVal::Text(t) => {
                        model
                            .update_cell_with_text(s_u32, row1, col1, t)
                            .map_err(map_ic_err)?;
                    }
                    CalCellVal::Bool(b) => {
                        model
                            .update_cell_with_bool(s_u32, row1, col1, *b)
                            .map_err(map_ic_err)?;
                    }
                    CalCellVal::Error(code) => {
                        let _ = model.set_user_input(s_u32, row1, col1, code.clone());
                    }
                }
            }
            populated_counts[s_idx] = sheet.values.len();
        }

        // Pass 2: load formulas across all sheets (overwriting cached values with live formulas).
        for (s_idx, sheet) in loaded.sheets.iter().enumerate() {
            let s_u32 = s_idx as u32;
            let mut f_count = 0usize;
            for &(row0, col0, ref formula) in &sheet.formulas {
                let row1 = (row0 + 1) as i32;
                let col1 = (col0 + 1) as i32;
                let expr = if formula.starts_with('=') {
                    formula.clone()
                } else {
                    format!("={formula}")
                };
                if model.set_user_input(s_u32, row1, col1, expr).is_ok() {
                    f_count += 1;
                }
            }
            formula_counts[s_idx] = f_count;
            if f_count > populated_counts[s_idx] {
                populated_counts[s_idx] = f_count;
            }
        }

        // Pass 3: register merged ranges (keeping our canonical CellBox table even if an
        // incoming sheet has overlapping legacy merges that strict merge validation rejects).
        for (s_idx, sheet) in loaded.sheets.iter().enumerate() {
            let s_u32 = s_idx as u32;
            for &merge in &sheet.merges {
                merged_ranges[s_idx].push(merge);
                let width = (merge.col1 - merge.col0 + 1) as i32;
                let height = (merge.row1 - merge.row0 + 1) as i32;
                if width > 1 || height > 1 {
                    let area = Area {
                        sheet: s_u32,
                        row: (merge.row0 + 1) as i32,
                        column: (merge.col0 + 1) as i32,
                        width,
                        height,
                    };
                    let _ = model.merge_cells(&area);
                }
            }
        }

        model.evaluate();

        Ok(Self {
            model,
            container_kind: preflight.kind,
            loss_report: preflight.loss_report,
            merged_ranges,
            number_formats: HashMap::new(),
            populated_counts,
            formula_counts,
        })
    }

    /// Returns the detected source container format.
    #[must_use]
    pub fn container_kind(&self) -> SpreadsheetContainerKind {
        self.container_kind
    }

    /// Returns the audited OOXML feature-loss report (charts, pivots, drawings, CF, sparklines, VBA).
    #[must_use]
    pub fn loss_report(&self) -> &SheetFeatureLossReport {
        &self.loss_report
    }

    /// Returns all worksheet names in workbook order.
    #[must_use]
    pub fn sheet_names(&self) -> Vec<String> {
        self.model.workbook.get_worksheet_names()
    }

    /// Number of worksheets in this workbook.
    #[must_use]
    pub fn sheet_count(&self) -> usize {
        self.model.workbook.worksheets.len()
    }

    /// Case-insensitive worksheet index lookup.
    #[must_use]
    pub fn sheet_index(&self, name: &str) -> Option<usize> {
        self.model
            .workbook
            .worksheets
            .iter()
            .position(|ws| ws.name.eq_ignore_ascii_case(name) || ws.name == name)
    }

    /// Returns merged cell boxes (0-based inclusive) for `sheet_idx`.
    #[must_use]
    pub fn merged_ranges(&self, sheet_idx: usize) -> &[CellBox] {
        self.merged_ranges
            .get(sheet_idx)
            .map_or(&[][..], Vec::as_slice)
    }

    /// Sets a user input string (value or `=formula`) at 0-based `(row, col)` on `sheet_idx`.
    pub fn set_cell_input(
        &mut self,
        sheet_idx: usize,
        row: u32,
        col: u32,
        raw: &str,
    ) -> Result<(), ConsorsOfficeError> {
        self.validate_cell_coords(sheet_idx, row, col)?;
        let s_u32 = sheet_idx as u32;
        let row1 = (row + 1) as i32;
        let col1 = (col + 1) as i32;
        if raw.is_empty() {
            let area = Area {
                sheet: s_u32,
                row: row1,
                column: col1,
                width: 1,
                height: 1,
            };
            self.model.range_clear_contents(&area).map_err(map_ic_err)?;
        } else {
            self.model
                .set_user_input(s_u32, row1, col1, raw.to_string())
                .map_err(map_ic_err)?;
            if let Some(cnt) = self.populated_counts.get_mut(sheet_idx) {
                *cnt = cnt.saturating_add(1);
            }
            if raw.starts_with('=') {
                if let Some(cnt) = self.formula_counts.get_mut(sheet_idx) {
                    *cnt = cnt.saturating_add(1);
                }
            }
        }
        Ok(())
    }

    /// Records a number format string (e.g. `#,##0"원"`) for `(sheet_idx, row, col)` used on export.
    pub fn set_cell_number_format(
        &mut self,
        sheet_idx: usize,
        row: u32,
        col: u32,
        num_fmt: impl Into<String>,
    ) -> Result<(), ConsorsOfficeError> {
        self.validate_cell_coords(sheet_idx, row, col)?;
        let fmt = num_fmt.into();
        if fmt.is_empty() {
            self.number_formats.remove(&(sheet_idx, row, col));
        } else {
            self.number_formats.insert((sheet_idx, row, col), fmt);
        }
        Ok(())
    }

    /// Looks up the recorded number format for `(sheet_idx, row, col)`.
    #[must_use]
    pub fn cell_number_format(&self, sheet_idx: usize, row: u32, col: u32) -> Option<&str> {
        self.number_formats
            .get(&(sheet_idx, row, col))
            .map(String::as_str)
    }

    /// Registers a 0-based merged cell range on `sheet_idx`.
    pub fn add_merge_range(
        &mut self,
        sheet_idx: usize,
        merge: CellBox,
    ) -> Result<(), ConsorsOfficeError> {
        self.validate_cell_coords(sheet_idx, merge.row0, merge.col0)?;
        self.validate_cell_coords(sheet_idx, merge.row1, merge.col1)?;
        if merge.row0 > merge.row1 || merge.col0 > merge.col1 {
            return Err(ConsorsOfficeError::InvalidArgument(
                "병합 범위의 시작 좌표가 끝 좌표보다 클 수 없습니다.".to_string(),
            ));
        }
        if let Some(list) = self.merged_ranges.get_mut(sheet_idx) {
            if !list.contains(&merge) {
                list.push(merge);
            }
        }
        let width = (merge.col1 - merge.col0 + 1) as i32;
        let height = (merge.row1 - merge.row0 + 1) as i32;
        if width > 1 || height > 1 {
            let area = Area {
                sheet: sheet_idx as u32,
                row: (merge.row0 + 1) as i32,
                column: (merge.col0 + 1) as i32,
                width,
                height,
            };
            let _ = self.model.merge_cells(&area);
        }
        Ok(())
    }

    /// Unmerges all merged ranges intersecting `target_range` and fills every uncovered cell with
    /// the anchor value — shifting relative row references when the anchor is a formula.
    pub fn unmerge_and_fill(
        &mut self,
        sheet_idx: usize,
        target_range: CellBox,
    ) -> Result<UnmergeFillResult, ConsorsOfficeError> {
        self.validate_cell_coords(sheet_idx, target_range.row0, target_range.col0)?;
        self.validate_cell_coords(sheet_idx, target_range.row1, target_range.col1)?;

        let mut intersecting: Vec<CellBox> = self
            .merged_ranges(sheet_idx)
            .iter()
            .copied()
            .filter(|m| {
                m.row0 <= target_range.row1
                    && m.row1 >= target_range.row0
                    && m.col0 <= target_range.col1
                    && m.col1 >= target_range.col0
            })
            .collect();
        intersecting.sort_by_key(|m| (m.row0, m.col0, m.row1, m.col1));

        let mut filled = Vec::new();
        for bx in &intersecting {
            let anchor_snap = self.get_cell_snapshot(sheet_idx, bx.row0, bx.col0)?;
            let area = Area {
                sheet: sheet_idx as u32,
                row: (bx.row0 + 1) as i32,
                column: (bx.col0 + 1) as i32,
                width: (bx.col1 - bx.col0 + 1) as i32,
                height: (bx.row1 - bx.row0 + 1) as i32,
            };
            let _ = self.model.unmerge_cells(&area);

            for r in bx.row0..=bx.row1 {
                let dr = i64::from(r) - i64::from(bx.row0);
                let next_input = match anchor_snap.raw_formula.as_deref() {
                    Some(formula) => shift_formula_relative_rows(formula, dr),
                    None => anchor_snap.display.clone(),
                };
                for c in bx.col0..=bx.col1 {
                    if r == bx.row0 && c == bx.col0 {
                        continue;
                    }
                    self.set_cell_input(sheet_idx, r, c, &next_input)?;
                    filled.push((r, c, next_input.clone()));
                }
            }
        }

        if let Some(list) = self.merged_ranges.get_mut(sheet_idx) {
            list.retain(|m| !intersecting.contains(m));
        }
        self.evaluate();
        Ok(UnmergeFillResult {
            unmerged: intersecting,
            filled,
        })
    }

    /// Evaluates all formulas in the workbook via `ironcalc_base`.
    pub fn evaluate(&mut self) {
        self.model.evaluate();
    }

    /// Reads an evaluated cell as ConsorsOffice's [`EvaluatedCellValue`].
    pub fn get_evaluated_value(
        &self,
        sheet_idx: usize,
        row: u32,
        col: u32,
    ) -> Result<EvaluatedCellValue, ConsorsOfficeError> {
        self.validate_cell_coords(sheet_idx, row, col)?;
        let s_u32 = sheet_idx as u32;
        let row1 = (row + 1) as i32;
        let col1 = (col + 1) as i32;
        let cell_type = self
            .model
            .get_cell_type(s_u32, row1, col1)
            .map_err(map_ic_err)?;
        let val = self
            .model
            .get_cell_value_by_index(s_u32, row1, col1)
            .map_err(map_ic_err)?;
        Ok(map_ironcalc_value(val, cell_type))
    }

    /// Returns the formatted display string for `(sheet_idx, row, col)`.
    pub fn get_formatted_value(
        &self,
        sheet_idx: usize,
        row: u32,
        col: u32,
    ) -> Result<String, ConsorsOfficeError> {
        self.validate_cell_coords(sheet_idx, row, col)?;
        self.model
            .get_formatted_cell_value(sheet_idx as u32, (row + 1) as i32, (col + 1) as i32)
            .map_err(map_ic_err)
    }

    /// Returns the full [`OssCellSnapshot`] for `(sheet_idx, row, col)`.
    pub fn get_cell_snapshot(
        &self,
        sheet_idx: usize,
        row: u32,
        col: u32,
    ) -> Result<OssCellSnapshot, ConsorsOfficeError> {
        self.validate_cell_coords(sheet_idx, row, col)?;
        let s_u32 = sheet_idx as u32;
        let row1 = (row + 1) as i32;
        let col1 = (col + 1) as i32;
        let cell_type = self
            .model
            .get_cell_type(s_u32, row1, col1)
            .map_err(map_ic_err)?;
        let val = self
            .model
            .get_cell_value_by_index(s_u32, row1, col1)
            .map_err(map_ic_err)?;
        let display = self
            .model
            .get_formatted_cell_value(s_u32, row1, col1)
            .map_err(map_ic_err)?;
        let raw_formula = self
            .model
            .get_cell_formula(s_u32, row1, col1)
            .map_err(map_ic_err)?;
        let a1 = PackedCellCoordinate::new(row, col)?.to_a1();
        let (kind, numeric_value, is_error) = classify_value(&val, cell_type);
        Ok(OssCellSnapshot {
            row,
            col,
            a1,
            kind,
            display,
            raw_formula,
            numeric_value,
            is_error,
        })
    }

    /// Performs a deterministic O(viewport) virtual grid query without cloning or scanning the full
    /// workbook.
    pub fn query_viewport(
        &self,
        viewport: VirtualGridViewport,
    ) -> Result<ViewportWindow, ConsorsOfficeError> {
        if viewport.sheet >= self.sheet_count() {
            return Err(ConsorsOfficeError::InvalidArgument(format!(
                "시트 인덱스({})가 범위를 벗어났습니다.",
                viewport.sheet
            )));
        }
        let s_u32 = viewport.sheet as u32;
        let ws = self.model.workbook.worksheet(s_u32).map_err(map_ic_err)?;
        let sheet_name = ws.name.clone();

        let merges_in_view: Vec<ViewportMergeBox> = self
            .merged_ranges(viewport.sheet)
            .iter()
            .copied()
            .filter(|m| {
                m.row0 <= viewport.row_end
                    && m.row1 >= viewport.row_start
                    && m.col0 <= viewport.col_end
                    && m.col1 >= viewport.col_start
            })
            .map(ViewportMergeBox::from)
            .collect();

        let mut merge_anchors: HashMap<(u32, u32), (u32, u32)> =
            HashMap::with_capacity(merges_in_view.len());
        for m in &merges_in_view {
            merge_anchors.insert((m.row0, m.col0), (m.row1 - m.row0 + 1, m.col1 - m.col0 + 1));
        }

        let mut cells = Vec::new();
        for row in viewport.row_start..=viewport.row_end {
            let row1 = (row + 1) as i32;
            for col in viewport.col_start..=viewport.col_end {
                let col1 = (col + 1) as i32;
                // O(1) sparse cell presence lookup via Worksheet::cell before fetching value/formula.
                if ws.cell(row1, col1).is_none() {
                    continue;
                }
                let cell_type = self
                    .model
                    .get_cell_type(s_u32, row1, col1)
                    .map_err(map_ic_err)?;
                let val = self
                    .model
                    .get_cell_value_by_index(s_u32, row1, col1)
                    .map_err(map_ic_err)?;
                let display = self
                    .model
                    .get_formatted_cell_value(s_u32, row1, col1)
                    .map_err(map_ic_err)?;
                let raw_formula = self
                    .model
                    .get_cell_formula(s_u32, row1, col1)
                    .map_err(map_ic_err)?;
                let (kind, numeric_value, is_error) = classify_value(&val, cell_type);
                if kind == OssCellKind::Empty && raw_formula.is_none() {
                    continue;
                }
                let a1 = PackedCellCoordinate::new(row, col)?.to_a1();
                cells.push(ViewportCell {
                    row,
                    col,
                    a1,
                    kind,
                    display,
                    raw_formula,
                    numeric_value,
                    is_error,
                    merge_span: merge_anchors.get(&(row, col)).copied(),
                });
            }
        }

        let total_populated_cells = self
            .populated_counts
            .get(viewport.sheet)
            .copied()
            .unwrap_or(cells.len());

        Ok(ViewportWindow {
            sheet_index: viewport.sheet,
            sheet_name,
            viewport,
            cells,
            merged_ranges_in_view: merges_in_view,
            total_populated_cells,
        })
    }

    /// Returns per-sheet populated cell, formula, merge, and dimension summaries.
    #[must_use]
    pub fn sheet_summaries(&self) -> Vec<OssSheetSummary> {
        let mut out = Vec::with_capacity(self.sheet_count());
        for (idx, ws) in self.model.workbook.worksheets.iter().enumerate() {
            let dim = ws.dimension();
            let max_row = u32::try_from(dim.max_row).unwrap_or(0);
            let max_col = u32::try_from(dim.max_column).unwrap_or(0);
            out.push(OssSheetSummary {
                index: idx,
                name: ws.name.clone(),
                populated_cells: self.populated_counts.get(idx).copied().unwrap_or(0),
                formula_cells: self.formula_counts.get(idx).copied().unwrap_or(0),
                merged_range_count: self.merged_ranges(idx).len(),
                max_row,
                max_col,
            });
        }
        out
    }

    /// Iterates all populated cells of `sheet_idx` in deterministic `(row, col)` order for
    /// writers and `PageLayerTree` export.
    pub(crate) fn collect_sheet_cells_sorted(
        &self,
        sheet_idx: usize,
    ) -> Result<Vec<OssCellSnapshot>, ConsorsOfficeError> {
        if sheet_idx >= self.sheet_count() {
            return Err(ConsorsOfficeError::InvalidArgument(format!(
                "시트 인덱스({sheet_idx})가 범위를 벗어났습니다."
            )));
        }
        let s_u32 = sheet_idx as u32;
        let mut coords: Vec<(u32, u32)> = self
            .model
            .get_all_cells()
            .into_iter()
            .filter(|c| c.index == s_u32 && c.row >= 1 && c.column >= 1)
            .map(|c| ((c.row - 1) as u32, (c.column - 1) as u32))
            .collect();
        coords.sort_unstable();
        coords.dedup();
        let mut out = Vec::with_capacity(coords.len());
        for (row, col) in coords {
            let snap = self.get_cell_snapshot(sheet_idx, row, col)?;
            if snap.kind != OssCellKind::Empty || snap.raw_formula.is_some() {
                out.push(snap);
            }
        }
        Ok(out)
    }

    /// Returns the used 0-based bounding box `(max_row, max_col)` for `sheet_idx`.
    #[must_use]
    pub fn sheet_used_bounds(&self, sheet_idx: usize) -> Option<(u32, u32)> {
        let ws = self.model.workbook.worksheets.get(sheet_idx)?;
        let dim = ws.dimension();
        if dim.max_row <= 0 || dim.max_column <= 0 {
            return None;
        }
        Some(((dim.max_row - 1) as u32, (dim.max_column - 1) as u32))
    }

    fn validate_cell_coords(
        &self,
        sheet_idx: usize,
        row: u32,
        col: u32,
    ) -> Result<(), ConsorsOfficeError> {
        if sheet_idx >= self.sheet_count() {
            return Err(ConsorsOfficeError::InvalidArgument(format!(
                "시트 인덱스({sheet_idx})가 범위를 벗어났습니다."
            )));
        }
        if row >= MAX_OSS_GRID_ROWS || col >= MAX_OSS_GRID_COLS {
            return Err(ConsorsOfficeError::InvalidArgument(format!(
                "셀 좌표({row}, {col})가 허용 시트 경계를 벗어났습니다."
            )));
        }
        Ok(())
    }
}

enum CalCellVal {
    Number(f64),
    Text(String),
    Bool(bool),
    Error(String),
}

struct LoadedSheet {
    name: String,
    values: Vec<(u32, u32, CalCellVal)>,
    formulas: Vec<(u32, u32, String)>,
    merges: Vec<CellBox>,
}

struct LoadedWorkbook {
    sheets: Vec<LoadedSheet>,
}

fn configure_sheet_names(
    model: &mut Model<'static>,
    sheet_names: &[&str],
) -> Result<(), ConsorsOfficeError> {
    if sheet_names.is_empty() {
        return Err(ConsorsOfficeError::CorruptedContainer(
            "워크북에 시트가 없습니다.".to_string(),
        ));
    }
    let first = sheet_names[0];
    if first != "Sheet1" {
        model.rename_sheet_by_index(0, first).map_err(|e| {
            ConsorsOfficeError::InvalidArgument(format!("시트 이름 오류('{first}'): {e}"))
        })?;
    }
    for &name in &sheet_names[1..] {
        model.add_sheet(name).map_err(|e| {
            ConsorsOfficeError::InvalidArgument(format!("시트 추가 오류('{name}'): {e}"))
        })?;
    }
    Ok(())
}

fn load_oss_xlsx(
    bytes: &[u8],
    limits: &OssPreflightLimits,
) -> Result<LoadedWorkbook, ConsorsOfficeError> {
    let mut wb: Xlsx<Cursor<&[u8]>> = Xlsx::new(Cursor::new(bytes)).map_err(|e| {
        eprintln!("sheet xlsx open error: {e}");
        ConsorsOfficeError::CorruptedContainer("XLSX 파일을 열지 못했습니다.".to_string())
    })?;
    let names = wb.sheet_names();
    check_sheet_count(&names, limits)?;

    let mut total_cells = 0usize;
    let mut sheets = Vec::with_capacity(names.len());
    for name in names {
        let range = wb.worksheet_range(&name).map_err(|e| {
            eprintln!("sheet xlsx worksheet read error: {e}");
            ConsorsOfficeError::CorruptedContainer(format!(
                "XLSX 시트('{name}')를 읽지 못했습니다."
            ))
        })?;
        let values = extract_values(&range, limits, &mut total_cells)?;
        let formulas = match wb.worksheet_formula(&name) {
            Ok(f_range) => extract_formulas(&f_range, limits)?,
            Err(_) => Vec::new(),
        };
        let merges = match wb.merge_cells_by_sheet_name(&name) {
            Ok(dims) => dims
                .into_iter()
                .filter_map(|d| {
                    if d.start.0 <= d.end.0
                        && d.start.1 <= d.end.1
                        && d.end.0 < limits.max_rows
                        && d.end.1 < limits.max_cols
                    {
                        Some(CellBox {
                            row0: d.start.0,
                            col0: d.start.1,
                            row1: d.end.0,
                            col1: d.end.1,
                        })
                    } else {
                        None
                    }
                })
                .collect(),
            Err(_) => Vec::new(),
        };
        sheets.push(LoadedSheet {
            name,
            values,
            formulas,
            merges,
        });
    }
    Ok(LoadedWorkbook { sheets })
}

fn load_oss_ods(
    bytes: &[u8],
    limits: &OssPreflightLimits,
) -> Result<LoadedWorkbook, ConsorsOfficeError> {
    let mut wb: Ods<Cursor<&[u8]>> = Ods::new(Cursor::new(bytes)).map_err(|e| {
        eprintln!("sheet ods open error: {e}");
        ConsorsOfficeError::CorruptedContainer("ODS 파일을 열지 못했습니다.".to_string())
    })?;
    let names = wb.sheet_names();
    check_sheet_count(&names, limits)?;

    let mut total_cells = 0usize;
    let mut sheets = Vec::with_capacity(names.len());
    for name in names {
        let range = wb.worksheet_range(&name).map_err(|e| {
            eprintln!("sheet ods worksheet read error: {e}");
            ConsorsOfficeError::CorruptedContainer(format!("ODS 시트('{name}')를 읽지 못했습니다."))
        })?;
        let values = extract_values(&range, limits, &mut total_cells)?;
        let formulas = match wb.worksheet_formula(&name) {
            Ok(f_range) => extract_formulas(&f_range, limits)?,
            Err(_) => Vec::new(),
        };
        sheets.push(LoadedSheet {
            name,
            values,
            formulas,
            merges: Vec::new(),
        });
    }
    Ok(LoadedWorkbook { sheets })
}

fn load_oss_xls(
    bytes: &[u8],
    limits: &OssPreflightLimits,
) -> Result<LoadedWorkbook, ConsorsOfficeError> {
    let mut wb: Xls<Cursor<&[u8]>> = Xls::new(Cursor::new(bytes)).map_err(|e| {
        eprintln!("sheet xls open error: {e}");
        ConsorsOfficeError::CorruptedContainer("XLS 파일을 열지 못했습니다.".to_string())
    })?;
    let names = wb.sheet_names();
    check_sheet_count(&names, limits)?;

    let mut total_cells = 0usize;
    let mut sheets = Vec::with_capacity(names.len());
    for name in names {
        let range = wb.worksheet_range(&name).map_err(|e| {
            eprintln!("sheet xls worksheet read error: {e}");
            ConsorsOfficeError::CorruptedContainer(format!("XLS 시트('{name}')를 읽지 못했습니다."))
        })?;
        let values = extract_values(&range, limits, &mut total_cells)?;
        let formulas = match wb.worksheet_formula(&name) {
            Ok(f_range) => extract_formulas(&f_range, limits)?,
            Err(_) => Vec::new(),
        };
        sheets.push(LoadedSheet {
            name,
            values,
            formulas,
            merges: Vec::new(),
        });
    }
    Ok(LoadedWorkbook { sheets })
}

fn check_sheet_count(
    names: &[String],
    limits: &OssPreflightLimits,
) -> Result<(), ConsorsOfficeError> {
    if names.is_empty() {
        return Err(ConsorsOfficeError::CorruptedContainer(
            "워크북에 시트가 없습니다.".to_string(),
        ));
    }
    if names.len() > limits.max_sheets {
        return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
            "시트 수({})가 허용 상한({})을 초과했습니다.",
            names.len(),
            limits.max_sheets
        )));
    }
    Ok(())
}

fn extract_values(
    range: &Range<Data>,
    limits: &OssPreflightLimits,
    total_cells: &mut usize,
) -> Result<Vec<(u32, u32, CalCellVal)>, ConsorsOfficeError> {
    let (start_row, start_col) = range.start().unwrap_or((0, 0));
    let mut out = Vec::new();
    for (r_off, c_off, data) in range.used_cells() {
        let row = start_row.saturating_add(r_off as u32);
        let col = start_col.saturating_add(c_off as u32);
        if row >= limits.max_rows || col >= limits.max_cols {
            return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                "셀 좌표({row}, {col})가 허용 그리드 상한({}x{})을 초과했습니다.",
                limits.max_rows, limits.max_cols
            )));
        }
        let converted = match data {
            Data::Empty => continue,
            Data::Int(i) => CalCellVal::Number(*i as f64),
            Data::Float(f) if f.is_finite() => CalCellVal::Number(*f),
            Data::Float(_) => CalCellVal::Error("#NUM!".to_string()),
            Data::String(s) | Data::DateTimeIso(s) | Data::DurationIso(s) => {
                CalCellVal::Text(s.clone())
            }
            Data::Bool(b) => CalCellVal::Bool(*b),
            Data::DateTime(dt) => {
                let n = dt.as_f64();
                if n.is_finite() {
                    CalCellVal::Number(n)
                } else {
                    CalCellVal::Error("#NUM!".to_string())
                }
            }
            Data::Error(e) => CalCellVal::Error(e.to_string()),
        };
        *total_cells = total_cells.saturating_add(1);
        if *total_cells > limits.max_total_cells {
            return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                "워크북 총 셀 수({})가 허용 상한({})을 초과했습니다.",
                *total_cells, limits.max_total_cells
            )));
        }
        out.push((row, col, converted));
    }
    Ok(out)
}

fn extract_formulas(
    range: &Range<String>,
    limits: &OssPreflightLimits,
) -> Result<Vec<(u32, u32, String)>, ConsorsOfficeError> {
    let (start_row, start_col) = range.start().unwrap_or((0, 0));
    let mut out = Vec::new();
    for (r_off, c_off, f) in range.used_cells() {
        let trimmed = f.trim();
        if trimmed.is_empty() {
            continue;
        }
        let row = start_row.saturating_add(r_off as u32);
        let col = start_col.saturating_add(c_off as u32);
        if row >= limits.max_rows || col >= limits.max_cols {
            return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                "수식 셀 좌표({row}, {col})가 허용 그리드 상한({}x{})을 초과했습니다.",
                limits.max_rows, limits.max_cols
            )));
        }
        out.push((row, col, trimmed.to_string()));
    }
    Ok(out)
}

fn classify_value(val: &CellValue, cell_type: CellType) -> (OssCellKind, Option<f64>, bool) {
    if cell_type == CellType::ErrorValue {
        return (OssCellKind::Error, None, true);
    }
    match val {
        CellValue::None => (OssCellKind::Empty, None, false),
        CellValue::Number(n) => (OssCellKind::Number, Some(*n), false),
        CellValue::Boolean(b) => {
            let _ = b;
            (OssCellKind::Boolean, None, false)
        }
        CellValue::String(_) => (OssCellKind::Text, None, false),
    }
}

fn map_ironcalc_value(val: CellValue, cell_type: CellType) -> EvaluatedCellValue {
    if cell_type == CellType::ErrorValue {
        let code = match val {
            CellValue::String(s) => s,
            _ => "#VALUE!".to_string(),
        };
        return EvaluatedCellValue::Error(parse_formula_error(&code));
    }
    match val {
        CellValue::None => EvaluatedCellValue::Empty,
        CellValue::Number(n) => EvaluatedCellValue::Number(n),
        CellValue::Boolean(b) => EvaluatedCellValue::Boolean(b),
        CellValue::String(s) => EvaluatedCellValue::Text(s),
    }
}

fn parse_formula_error(code: &str) -> FormulaError {
    FormulaError::from_code(code).unwrap_or(FormulaError::Value)
}

fn map_ic_err(err: String) -> ConsorsOfficeError {
    ConsorsOfficeError::FormulaError(format!("OSS 수식 엔진 오류: {err}"))
}
