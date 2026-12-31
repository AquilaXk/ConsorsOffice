//! Per-sheet `<ignoredErrors>`, workbook-level watch list DTOs (PD-489), and workbook custom
//! sort list validation (PD-1181).

use crate::ConsorsOfficeError;

pub const MAX_IGNORED_ERRORS_PER_SHEET: usize = 4_096;
pub const MAX_IGNORED_ERRORS_WORKBOOK: usize = 4_096;
pub const MAX_WATCH_ITEMS: usize = 256;
/// The editor's custom list limits: 20 lists of 255 items of 255 characters each.
pub const MAX_CUSTOM_LISTS: usize = 20;
pub const MAX_CUSTOM_LIST_ITEMS: usize = 255;
pub const MAX_CUSTOM_LIST_ITEM_CHARS: usize = 255;
/// The most UTF-8 bytes 255 characters can take, and the total written text budget.
pub const MAX_CUSTOM_LIST_ITEM_BYTES: usize = MAX_CUSTOM_LIST_ITEM_CHARS * 4;
pub const MAX_CUSTOM_LIST_TOTAL_BYTES: usize = 6 * 1024 * 1024;

/// Rejects malformed or over-budget workbook custom sort lists Fail-Closed (`PD-1181`).
pub fn validate_custom_lists(lists: &[Vec<String>]) -> Result<(), ConsorsOfficeError> {
    if lists.len() > MAX_CUSTOM_LISTS {
        return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
            "사용자 지정 목록 수({})가 허용 상한({MAX_CUSTOM_LISTS})을 초과했습니다.",
            lists.len()
        )));
    }
    let mut total_bytes = 0usize;
    for list in lists {
        if list.is_empty() {
            return Err(ConsorsOfficeError::InvalidArgument(
                "사용자 지정 목록에 항목이 없습니다.".to_string(),
            ));
        }
        if list.len() > MAX_CUSTOM_LIST_ITEMS {
            return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                "사용자 지정 목록 항목 수({})가 허용 상한({MAX_CUSTOM_LIST_ITEMS})을 초과했습니다.",
                list.len()
            )));
        }
        for item in list {
            if item.trim().is_empty() || item.chars().any(char::is_control) {
                return Err(ConsorsOfficeError::InvalidArgument(
                    "사용자 지정 목록 항목이 올바르지 않습니다.".to_string(),
                ));
            }
            if item.chars().count() > MAX_CUSTOM_LIST_ITEM_CHARS {
                return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                    "사용자 지정 목록 항목 길이가 허용 상한({MAX_CUSTOM_LIST_ITEM_CHARS}자)을 초과했습니다."
                )));
            }
            total_bytes = total_bytes.saturating_add(item.len());
            if total_bytes > MAX_CUSTOM_LIST_TOTAL_BYTES {
                return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                    "사용자 지정 목록 전체 길이가 허용 상한을 초과했습니다.".to_string(),
                ));
            }
        }
    }
    Ok(())
}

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
