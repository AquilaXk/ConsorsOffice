//! The bounds an ODS writer checks before it writes (the grid and the budgets of the styling it
//! carries).

use crate::odf_hwpx_codecs::ods_budget_error;
use crate::{ConsorsOfficeError, OdfCodec, OdsUnpacked, SheetStyling};

impl OdfCodec {
    /// Rejects cell / style coordinates and counts above the ODS budgets.
    pub(crate) fn validate_ods_bounds(
        sheets: &[OdsUnpacked],
        stylings: &[SheetStyling],
    ) -> Result<(), ConsorsOfficeError> {
        let mut total_cells = 0usize;
        for (_, cells) in sheets {
            total_cells = total_cells.saturating_add(cells.len());
            if total_cells > Self::MAX_CELLS {
                return Err(ods_budget_error("ODS 셀 개수가 허용 예산을 초과했습니다."));
            }
            if cells
                .iter()
                .any(|(row, col, _)| *row > Self::MAX_ROWS || *col > Self::MAX_COLS)
            {
                return Err(ods_budget_error("ODS 셀 좌표가 허용 범위를 초과했습니다."));
            }
        }
        if !crate::workbook_tables_within_bounds(stylings) {
            return Err(ods_budget_error(
                "ODS 표 개수·열 개수·범위가 허용 범위를 초과했습니다.",
            ));
        }
        crate::sheet_styling::sheet_cell_styles::check_style_refs(stylings)?;
        for styling in stylings {
            if !crate::spills_within_bounds(&styling.spills, Self::MAX_ROWS + 1, Self::MAX_COLS + 1)
            {
                return Err(ods_budget_error(
                    "ODS 배열 수식 스필 영역이 허용 범위를 초과했거나 겹칩니다.",
                ));
            }
            let bad_cell = styling
                .cells
                .keys()
                .any(|&(r, c)| r > Self::MAX_ROWS || c > Self::MAX_COLS);
            if !styling
                .sparklines
                .within_bounds(Self::MAX_ROWS + 1, Self::MAX_COLS + 1)
            {
                return Err(ods_budget_error(
                    "ODS 스파크라인 개수·참조·위치가 허용 범위를 초과했습니다.",
                ));
            }
            if !styling.what_if.within_bounds() {
                return Err(ods_budget_error(
                    "ODS 시나리오·데이터 테이블 수·좌표·참조·글자가 허용 범위를 초과했습니다.",
                ));
            }
            if !crate::sheet_styling::sheet_table::ods_tables::filter_within_bounds(
                styling,
                (Self::MAX_ROWS, Self::MAX_COLS),
            ) {
                return Err(ods_budget_error(
                    "ODS 자동 필터가 허용 범위를 초과했습니다.",
                ));
            }
            if !styling.view_within_bounds(Self::MAX_ROWS + 1, Self::MAX_COLS + 1) {
                return Err(ods_budget_error(
                    "ODS 틀 고정·탭 색·그룹·페이지 설정 값이 허용 범위를 초과했습니다.",
                ));
            }
            if !crate::merges_valid(&styling.merges, Self::MAX_ROWS + 1, Self::MAX_COLS + 1)
                || styling.merges.len() > crate::MAX_MERGES
            {
                return Err(ods_budget_error(
                    "ODS 병합 범위가 허용 범위를 초과했습니다.",
                ));
            }
            if !crate::row_heights_within_bounds(
                &styling.row_heights,
                styling.default_row_height,
                Self::MAX_ROWS + 1,
            ) || styling
                .default_col_width
                .is_some_and(|w| !w.within_bounds())
                || !styling.calc_options.within_bounds()
            {
                return Err(ods_budget_error(
                    "ODS 행 높이·기본 열 너비·계산 옵션이 허용 범위를 초과했습니다.",
                ));
            }
            if bad_cell || styling.columns.keys().any(|&c| c > Self::MAX_COLS) {
                return Err(ods_budget_error(
                    "ODS 서식 좌표가 허용 범위를 초과했습니다.",
                ));
            }
        }
        crate::sheet_styling::xlsx_sheet_meta::validate_workbook_ignored_total(
            stylings,
            Self::MAX_ROWS,
            Self::MAX_COLS,
        )?;
        let sheet_names: Vec<&str> = sheets.iter().map(|(n, _)| n.as_str()).collect();
        if let Some(first) = stylings.first() {
            crate::sheet_styling::xlsx_sheet_meta::validate_watch_items(
                &first.watch_list,
                &sheet_names,
                Self::MAX_ROWS,
                Self::MAX_COLS,
            )?;
        }
        Ok(())
    }
}
