//! Per-sheet `<ignoredErrors>` and workbook-level watch list DTOs (PD-489).

pub const MAX_IGNORED_ERRORS_PER_SHEET: usize = 4_096;
pub const MAX_IGNORED_ERRORS_WORKBOOK: usize = 4_096;
pub const MAX_WATCH_ITEMS: usize = 256;

/// ECMA-376 §18.3.1.50 `<ignoredError>` record on a worksheet.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct SheetIgnoredError {
    pub sqref: String,
    pub eval_error: bool,
    pub number_stored_as_text: bool,
    pub formula: bool,
    pub formula_range: bool,
}

impl SheetIgnoredError {
    #[inline]
    pub fn has_any_flag(&self) -> bool {
        self.eval_error || self.number_stored_as_text || self.formula || self.formula_range
    }
}

/// Workbook watch window target cell (`Sheet1!A1`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WorkbookWatchItem {
    pub sheet: String,
    pub cell_ref: String,
}
