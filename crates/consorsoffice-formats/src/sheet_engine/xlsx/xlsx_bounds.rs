//! The bounds an XLSX writer checks before it writes (ECMA-376 limits of the grid and the budgets of the
//! styling it carries).

use crate::{ConsorsOfficeError, OdsUnpacked, OoxmlCodec, SheetStyling};

impl OoxmlCodec {
    /// Rejects cell / style coordinates outside the ECMA-376 limits.
    pub(crate) fn validate_xlsx_bounds(
        active_sheets: &[OdsUnpacked],
        stylings: &[SheetStyling],
    ) -> Result<(), ConsorsOfficeError> {
        for (_, cells) in active_sheets {
            for &(row, col, _) in cells {
                if row >= Self::MAX_XLSX_ROWS || col >= Self::MAX_XLSX_COLS {
                    return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                        "XLSX 셀 좌표({row}, {col})가 ECMA-376 허용 범위({}x{})를 초과했습니다.",
                        Self::MAX_XLSX_ROWS,
                        Self::MAX_XLSX_COLS
                    )));
                }
            }
        }
        if !crate::workbook_tables_within_bounds(stylings) {
            return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                "XLSX 표 개수·열 개수·범위가 허용 범위를 초과했습니다.".to_string(),
            ));
        }
        for styling in stylings {
            if !crate::spills_within_bounds(
                &styling.spills,
                Self::MAX_XLSX_ROWS,
                Self::MAX_XLSX_COLS,
            ) {
                return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                    "XLSX 배열 수식 스필 영역이 허용 범위를 초과했거나 겹칩니다.".to_string(),
                ));
            }
            let cell = styling
                .cells
                .keys()
                .copied()
                .find(|&(r, c)| r >= Self::MAX_XLSX_ROWS || c >= Self::MAX_XLSX_COLS);
            let link = styling
                .links
                .keys()
                .copied()
                .find(|&(r, c)| r >= Self::MAX_XLSX_ROWS || c >= Self::MAX_XLSX_COLS);
            let column = styling
                .columns
                .keys()
                .find(|&&c| c >= Self::MAX_XLSX_COLS)
                .map(|&c| (0, c));
            let layout =
                !crate::merges_valid(&styling.merges, Self::MAX_XLSX_ROWS, Self::MAX_XLSX_COLS)
                    || styling
                        .hidden_rows
                        .iter()
                        .any(|r| r.1 >= Self::MAX_XLSX_ROWS)
                    || styling
                        .hidden_cols
                        .iter()
                        .any(|c| c.1 >= Self::MAX_XLSX_COLS)
                    || styling.merges.len() > crate::MAX_MERGES
                    || crate::run_total(&styling.hidden_rows) > crate::MAX_HIDDEN_ROWS
                    || !crate::row_heights_within_bounds(
                        &styling.row_heights,
                        styling.default_row_height,
                        Self::MAX_XLSX_ROWS,
                    )
                    || styling
                        .default_col_width
                        .is_some_and(|w| !w.within_bounds())
                    || !styling.calc_options.within_bounds()
                    || styling.filter.as_ref().is_some_and(|f| {
                        !f.within_bounds()
                            || f.range.row1 >= Self::MAX_XLSX_ROWS
                            || f.range.col1 >= Self::MAX_XLSX_COLS
                    });
            if layout {
                return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                    "XLSX 병합·숨김·행 높이·기본 열 너비 범위가 허용 범위를 초과했습니다."
                        .to_string(),
                ));
            }
            if !styling.view_within_bounds(Self::MAX_XLSX_ROWS, Self::MAX_XLSX_COLS) {
                return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                    "XLSX 틀 고정·탭 색·그룹·페이지 설정 값이 허용 범위를 초과했습니다."
                        .to_string(),
                ));
            }
            if !styling
                .sparklines
                .within_bounds(Self::MAX_XLSX_ROWS, Self::MAX_XLSX_COLS)
            {
                return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                    "XLSX 스파크라인 수·참조·위치가 허용 범위를 초과했습니다.".to_string(),
                ));
            }
            if !styling.what_if.within_bounds() {
                return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                    "XLSX 시나리오·데이터 테이블 수·좌표·참조·글자가 허용 범위를 초과했습니다."
                        .to_string(),
                ));
            }
            if let Some((row, col)) = cell.or(column).or(link) {
                return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                    "XLSX 서식 좌표({row}, {col})가 ECMA-376 허용 범위({}x{})를 초과했습니다.",
                    Self::MAX_XLSX_ROWS,
                    Self::MAX_XLSX_COLS
                )));
            }
        }
        crate::sheet_styling::xlsx_sheet_meta::validate_workbook_ignored_total(
            stylings,
            Self::MAX_XLSX_ROWS - 1,
            Self::MAX_XLSX_COLS - 1,
        )?;
        let sheet_names: Vec<&str> = active_sheets.iter().map(|(n, _)| n.as_str()).collect();
        if let Some(first) = stylings.first() {
            crate::validate_custom_lists(&first.custom_lists)?;
            crate::sheet_styling::xlsx_sheet_meta::validate_watch_items(
                &first.watch_list,
                &sheet_names,
                Self::MAX_XLSX_ROWS - 1,
                Self::MAX_XLSX_COLS - 1,
            )?;
        }
        Ok(())
    }
}
