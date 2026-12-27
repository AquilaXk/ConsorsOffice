//! 가상 분석 모델과 XLSX 읽기·쓰기 (PD-464): 시나리오 관리자의 시나리오와 데이터 테이블.
//!
//! - 시나리오: 워크시트의 `<scenarios current show><scenario name locked hidden count user comment><inputCells r val/></scenario></scenarios>`
//!   (ECMA-376 18.3.1.80·18.3.1.81·18.3.1.46). 값은 글자 그대로다(수식도 글자로 둔다).
//! - 데이터 테이블: 결과 영역 왼쪽 위 셀의 `<f t="dataTable" ref="B2:B6" dt2D dtr r1 r2/>`(18.3.1.40). 나머지 칸은 계산된 값만 가진 보통 셀이다.
//!   1변수는 `dtr`이 1이면 행 입력 셀, 0이면 열 입력 셀이 `r1`이고, 2변수(`dt2D` 1)는 `r1`이 행 입력 셀, `r2`가 열 입력 셀이다.
//!
//! 한도는 먼저 본다. 시나리오 [`MAX_SCENARIOS`]개, 시나리오당 변경 셀 [`MAX_SCENARIO_CELLS`]개(공식 한도), 데이터 테이블 [`MAX_DATA_TABLES`]개,
//! 결과 칸 [`MAX_DATA_TABLE_CELLS`]개. 넘거나 읽을 수 없는 항목은 버리고 `rejected`에 센다. 참조 구현은 없고 명세만 따랐다.

use crate::rtf_xml_helpers::parse_a1_zero_based;

pub const MAX_SCENARIOS: usize = 256;
pub const MAX_SCENARIO_CELLS: usize = 32;
pub const MAX_DATA_TABLES: usize = 256;
pub const MAX_DATA_TABLE_CELLS: u64 = 20_000;
/// Result cells of all the data tables of one sheet (a recalculation with F9 computes them all).
pub const MAX_SHEET_DATA_TABLE_CELLS: u64 = 20_000;
pub const MAX_WHATIF_TEXT_CHARS: usize = 1_024;

/// 시나리오가 바꾸는 셀 하나와 넣을 값(0부터 센 행·열).
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ScenarioCell {
    pub row: u32,
    pub col: u32,
    pub value: String,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct SheetScenario {
    pub name: String,
    pub locked: bool,
    pub hidden: bool,
    pub user: String,
    pub comment: String,
    pub cells: Vec<ScenarioCell>,
}

/// 데이터 테이블 하나. 결과 영역(`ref`)은 0부터 세는 닫힌 구간이고, 입력 셀은 같은 시트의 A1 글자다.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct SheetDataTable {
    pub first_row: u32,
    pub first_col: u32,
    pub last_row: u32,
    pub last_col: u32,
    pub row_input: Option<String>,
    pub col_input: Option<String>,
}

/// 한 시트의 가상 분석 자료.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct SheetWhatIf {
    pub scenarios: Vec<SheetScenario>,
    pub data_tables: Vec<SheetDataTable>,
    /// 읽다가 버린 항목 수(한도 초과·잘못된 참조).
    pub rejected: u32,
}

impl SheetWhatIf {
    pub fn is_empty(&self) -> bool {
        self.scenarios.is_empty() && self.data_tables.is_empty()
    }

    /// 한도와 격자·글자 상한 안인지(저장 전 확인). 손상된 좌표·참조·과대 개수는 거부한다.
    pub fn within_bounds(&self) -> bool {
        self.scenarios.len() <= MAX_SCENARIOS
            && self.scenarios.iter().all(scenario_within_bounds)
            && self.data_tables.len() <= MAX_DATA_TABLES
            && self.data_tables.iter().all(table_within_bounds)
            && self
                .data_tables
                .iter()
                .map(SheetDataTable::cells)
                .sum::<u64>()
                <= MAX_SHEET_DATA_TABLE_CELLS
    }
}

fn scenario_within_bounds(s: &SheetScenario) -> bool {
    !s.name.is_empty()
        && short(&s.name)
        && short(&s.user)
        && short(&s.comment)
        && s.cells.len() <= MAX_SCENARIO_CELLS
        && s.cells.iter().all(|c| {
            c.row < crate::OoxmlCodec::MAX_XLSX_ROWS
                && c.col < crate::OoxmlCodec::MAX_XLSX_COLS
                && short(&c.value)
        })
}

fn table_input_in_bounds(t: &SheetDataTable, input: &Option<String>) -> bool {
    let Some(text) = input.as_deref() else {
        return true;
    };
    let Some((row, col)) = parse_a1_zero_based(text) else {
        return false;
    };
    row < crate::OoxmlCodec::MAX_XLSX_ROWS
        && col < crate::OoxmlCodec::MAX_XLSX_COLS
        && !(row >= t.first_row && row <= t.last_row && col >= t.first_col && col <= t.last_col)
}

fn table_within_bounds(t: &SheetDataTable) -> bool {
    t.first_row >= 1
        && t.first_col >= 1
        && t.first_row <= t.last_row
        && t.first_col <= t.last_col
        && t.last_row < crate::OoxmlCodec::MAX_XLSX_ROWS
        && t.last_col < crate::OoxmlCodec::MAX_XLSX_COLS
        && t.cells() <= MAX_DATA_TABLE_CELLS
        && (t.row_input.is_some() || t.col_input.is_some())
        && table_input_in_bounds(t, &t.row_input)
        && table_input_in_bounds(t, &t.col_input)
}

impl SheetDataTable {
    pub fn cells(&self) -> u64 {
        let rows = u64::from(self.last_row)
            .saturating_add(1)
            .saturating_sub(u64::from(self.first_row));
        let cols = u64::from(self.last_col)
            .saturating_add(1)
            .saturating_sub(u64::from(self.first_col));
        rows.saturating_mul(cols)
    }
}

fn short(value: &str) -> bool {
    value.chars().count() <= MAX_WHATIF_TEXT_CHARS && !value.contains('\0')
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bounds_reject_broken_coordinates_text_and_counts_and_cells_saturates() {
        let good = SheetWhatIf {
            scenarios: vec![SheetScenario {
                name: "ok".into(),
                cells: vec![ScenarioCell {
                    row: 0,
                    col: 0,
                    value: "1".into(),
                }],
                ..SheetScenario::default()
            }],
            data_tables: vec![SheetDataTable {
                first_row: 1,
                first_col: 1,
                last_row: 2,
                last_col: 2,
                row_input: Some("A1".into()),
                col_input: None,
            }],
            rejected: 0,
        };
        assert!(good.within_bounds());
        let mut nameless = good.clone();
        nameless.scenarios[0].name.clear();
        assert!(!nameless.within_bounds());
        let mut nul = good.clone();
        nul.scenarios[0].comment = "a\0b".into();
        assert!(!nul.within_bounds());
        let mut long = good.clone();
        long.scenarios[0].cells[0].value = "x".repeat(MAX_WHATIF_TEXT_CHARS + 1);
        assert!(!long.within_bounds());
        let mut out_of_grid = good.clone();
        out_of_grid.scenarios[0].cells[0].col = crate::OoxmlCodec::MAX_XLSX_COLS;
        assert!(!out_of_grid.within_bounds());
        let mut reversed = good.clone();
        reversed.data_tables[0].first_row = 3;
        assert!(!reversed.within_bounds());
        assert_eq!(
            reversed.data_tables[0].cells(),
            0,
            "inverted box does not overflow"
        );
        let mut no_input = good.clone();
        no_input.data_tables[0].row_input = None;
        assert!(!no_input.within_bounds());
        let mut inside = good.clone();
        inside.data_tables[0].row_input = Some("B2".into());
        assert!(!inside.within_bounds());
        let mut bad_ref = good.clone();
        bad_ref.data_tables[0].row_input = Some("??".into());
        assert!(!bad_ref.within_bounds());
        let mut over_sheet = good.clone();
        over_sheet.data_tables = (0..2)
            .map(|i| SheetDataTable {
                first_row: 1 + i * 100,
                first_col: 1,
                last_row: 10 + i * 100,
                last_col: 1500,
                row_input: Some("A1".into()),
                col_input: None,
            })
            .collect();
        assert!(over_sheet.data_tables.iter().all(table_within_bounds));
        assert!(
            !over_sheet.within_bounds(),
            "two tables pass one table's limit but not the sheet's"
        );
    }
}
