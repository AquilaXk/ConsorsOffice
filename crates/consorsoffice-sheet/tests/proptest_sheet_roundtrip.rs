//! Property-based spreadsheet calculation, incremental-cache equivalence, and XLSX/ODS
//! workbook round-trip tests (`proptest`, >= 256 cases per property).

use consorsoffice_formats::{DecodedContent, OdfCodec, OoxmlCodec, UniversalFormatConverter};
use consorsoffice_sheet::{EvaluatedCellValue, PackedCellCoordinate, SheetEngine, WorkbookEngine};
use proptest::prelude::*;
use std::collections::BTreeMap;

fn prop_config() -> ProptestConfig {
    let cases = std::env::var("PROPTEST_CASES")
        .ok()
        .and_then(|v| v.parse::<u32>().ok())
        .unwrap_or(256);
    ProptestConfig {
        cases,
        failure_persistence: None,
        ..ProptestConfig::default()
    }
}

fn eval_approx_eq(a: &EvaluatedCellValue, b: &EvaluatedCellValue) -> bool {
    match (a, b) {
        (EvaluatedCellValue::Number(x), EvaluatedCellValue::Number(y)) => {
            if x.is_nan() && y.is_nan() {
                true
            } else {
                (x - y).abs() <= 1e-9 * x.abs().max(y.abs()).max(1.0)
            }
        }
        _ => a == b,
    }
}

/// Generates a grid of 1..=6 rows of numeric inputs in columns A..=C (including zero divisors to
/// cover `#DIV/0!` error propagation) plus derived formula cells in columns D..=G (`SUM`,
/// `AVERAGE`, `MIN`, `MAX`, `IF`, boolean comparison, division) and text labels in column H.
fn arb_formula_sheet_cells() -> impl Strategy<Value = Vec<(u32, u32, String)>> {
    (
        prop::collection::vec(
            (-5_000i32..=5_000i32, -5_000i32..=5_000i32, 0i32..=1_000i32),
            1..=6,
        ),
        prop_oneof![
            Just("SUM"),
            Just("AVERAGE"),
            Just("MIN"),
            Just("MAX"),
            Just("COUNT"),
        ],
    )
        .prop_map(|(rows, agg_fn)| {
            let mut cells = Vec::new();
            let row_count = rows.len() as u32;
            for (i, (a, b, c)) in rows.into_iter().enumerate() {
                let r = i as u32;
                let row_num = r + 1;
                cells.push((r, 0, a.to_string()));
                cells.push((r, 1, b.to_string()));
                cells.push((r, 2, c.to_string()));
                cells.push((r, 3, format!("=SUM(A{row_num}:C{row_num})")));
                cells.push((
                    r,
                    4,
                    format!(
                        "=IF(A{row_num}>B{row_num},A{row_num}-B{row_num},B{row_num}-A{row_num})"
                    ),
                ));
                cells.push((r, 5, format!("=(A{row_num}+B{row_num})/C{row_num}")));
                cells.push((r, 6, format!("=A{row_num}>B{row_num}")));
                cells.push((r, 7, format!("Row_{row_num}")));
            }
            cells.push((row_count, 0, format!("={agg_fn}(A1:A{row_count})")));
            cells.push((row_count, 3, format!("=SUM(D1:D{row_count})")));
            cells
        })
}

type SheetCells = (String, Vec<(u32, u32, String)>);

fn build_workbook(sheets: &[SheetCells]) -> WorkbookEngine {
    let mut wb = WorkbookEngine::new();
    for (name, cells) in sheets {
        let sheet = wb.add_sheet(name.clone());
        for (r, c, raw) in cells {
            let coord = PackedCellCoordinate::new(*r, *c).expect("valid coord");
            sheet.set_cell_coord(coord, raw.clone());
        }
    }
    wb
}

fn build_engine(name: &str, cells: &[(u32, u32, String)]) -> SheetEngine {
    let mut engine = SheetEngine::new(name);
    for (r, c, raw) in cells {
        let coord = PackedCellCoordinate::new(*r, *c).expect("valid coord");
        engine.set_cell_coord(coord, raw.clone());
    }
    engine
}

#[derive(Debug, Clone)]
enum SheetEdit {
    SetNum { row: u32, col: u32, val: i32 },
    SetFormulaSum { row: u32, target_row: u32 },
    Clear { row: u32, col: u32 },
}

fn arb_sheet_edit() -> impl Strategy<Value = SheetEdit> {
    prop_oneof![
        (0u32..8, 0u32..4, -2_000i32..=2_000i32).prop_map(|(row, col, val)| SheetEdit::SetNum {
            row,
            col,
            val
        }),
        (0u32..8, 1u32..=8)
            .prop_map(|(row, target_row)| SheetEdit::SetFormulaSum { row, target_row }),
        (0u32..8, 0u32..5).prop_map(|(row, col)| SheetEdit::Clear { row, col }),
    ]
}

proptest! {
    #![proptest_config(prop_config())]

    #[test]
    fn proptest_sheet_xlsx_recalc_roundtrip(cells in arb_formula_sheet_cells()) {
        let before_engine = build_engine("Sheet1", &cells);
        let before_vals = before_engine.recalculate_all();

        let bytes = OoxmlCodec::pack_xlsx_multi_with_formula_cache(
            &[("Sheet1".to_string(), cells.clone())],
            &[],
        )
        .expect("pack xlsx");
        let decoded = UniversalFormatConverter::decode_rich(&bytes, Some("calc.xlsx"))
            .expect("decode xlsx");
        let DecodedContent::Workbook(sheets) = decoded.content else {
            prop_assert!(false, "expected Workbook");
            unreachable!();
        };
        prop_assert_eq!(sheets.len(), 1);
        let after_engine = build_engine(&sheets[0].0, &sheets[0].1);
        let after_vals = after_engine.recalculate_all();

        prop_assert_eq!(after_vals.len(), before_vals.len());
        for (coord, expected) in &before_vals {
            let actual = after_vals.get(coord).expect("cell present after XLSX roundtrip");
            prop_assert!(
                eval_approx_eq(actual, expected),
                "mismatch at {:?}: actual={:?} expected={:?}",
                coord,
                actual,
                expected
            );
        }
    }

    #[test]
    fn proptest_sheet_ods_recalc_roundtrip(cells in arb_formula_sheet_cells()) {
        let before_engine = build_engine("Sheet1", &cells);
        let before_vals = before_engine.recalculate_all();

        let bytes = OdfCodec::pack_ods_multi_styled_with_cache(
            &[("Sheet1".to_string(), cells.clone())],
            &[],
            &[],
        )
        .expect("pack ods");
        let decoded = UniversalFormatConverter::decode_rich(&bytes, Some("calc.ods"))
            .expect("decode ods");
        let DecodedContent::Workbook(sheets) = decoded.content else {
            prop_assert!(false, "expected Workbook");
            unreachable!();
        };
        prop_assert_eq!(sheets.len(), 1);
        let after_engine = build_engine(&sheets[0].0, &sheets[0].1);
        let after_vals = after_engine.recalculate_all();

        prop_assert_eq!(after_vals.len(), before_vals.len());
        for (coord, expected) in &before_vals {
            let actual = after_vals.get(coord).expect("cell present after ODS roundtrip");
            prop_assert!(
                eval_approx_eq(actual, expected),
                "mismatch at {:?}: actual={:?} expected={:?}",
                coord,
                actual,
                expected
            );
        }
    }

    #[test]
    fn proptest_incremental_edits_match_fresh_engine(
        edits in prop::collection::vec(arb_sheet_edit(), 1..=24),
    ) {
        let mut live = SheetEngine::new("Live");
        let mut expected_raw: BTreeMap<(u32, u32), String> = BTreeMap::new();

        for edit in edits {
            match edit {
                SheetEdit::SetNum { row, col, val } => {
                    let coord = PackedCellCoordinate::new(row, col).expect("coord");
                    let raw = val.to_string();
                    live.set_cell_coord(coord, raw.clone());
                    expected_raw.insert((row, col), raw);
                }
                SheetEdit::SetFormulaSum { row, target_row } => {
                    let coord = PackedCellCoordinate::new(row, 4).expect("coord");
                    let raw = format!("=SUM(A{target_row}:D{target_row})");
                    live.set_cell_coord(coord, raw.clone());
                    expected_raw.insert((row, 4), raw);
                }
                SheetEdit::Clear { row, col } => {
                    let coord = PackedCellCoordinate::new(row, col).expect("coord");
                    live.set_cell_coord(coord, String::new());
                    expected_raw.remove(&(row, col));
                }
            }
            // Force intermediate recalculation so cached plans/indexes are exercised across edits.
            let _ = live.recalculate_all();
        }

        let live_vals = live.recalculate_all();
        let fresh_cells: Vec<(u32, u32, String)> = expected_raw
            .into_iter()
            .map(|((r, c), v)| (r, c, v))
            .collect();
        let fresh = build_engine("Live", &fresh_cells);
        let fresh_vals = fresh.recalculate_all();

        prop_assert_eq!(live_vals.len(), fresh_vals.len());
        for (coord, fresh_v) in &fresh_vals {
            let live_v = live_vals.get(coord).expect("live cell exists");
            prop_assert!(
                eval_approx_eq(live_v, fresh_v),
                "incremental vs fresh mismatch at {:?}: live={:?} fresh={:?}",
                coord,
                live_v,
                fresh_v
            );
        }
    }

    #[test]
    fn proptest_multisheet_crossref_xlsx_ods_roundtrip(
        rows in prop::collection::vec((-2_000i32..=2_000i32, -2_000i32..=2_000i32), 1..=5),
        as_ods in any::<bool>(),
    ) {
        let mut data_cells = Vec::new();
        for (i, (a, b)) in rows.iter().enumerate() {
            let r = i as u32;
            data_cells.push((r, 0, a.to_string()));
            data_cells.push((r, 1, b.to_string()));
        }
        let n = rows.len() as u32;
        let summary_cells = vec![
            (0, 0, format!("=SUM(Data!A1:B{n})")),
            (1, 0, format!("=MAX(Data!A1:A{n})-MIN(Data!B1:B{n})")),
            (2, 0, "=Data!A1+Data!B1".to_string()),
        ];
        let orig_sheets = vec![
            ("Data".to_string(), data_cells),
            ("Summary".to_string(), summary_cells),
        ];
        let before_wb = build_workbook(&orig_sheets);
        let expected: Vec<EvaluatedCellValue> = ["A1", "A2", "A3"]
            .iter()
            .map(|a1| before_wb.evaluate_cell("Summary", a1))
            .collect();

        let (bytes, hint) = if as_ods {
            (
                OdfCodec::pack_ods_multi_styled_with_cache(&orig_sheets, &[], &[])
                    .expect("pack multisheet ods"),
                "multi.ods",
            )
        } else {
            (
                OoxmlCodec::pack_xlsx_multi_with_formula_cache(&orig_sheets, &[])
                    .expect("pack multisheet xlsx"),
                "multi.xlsx",
            )
        };
        let decoded = UniversalFormatConverter::decode_rich(&bytes, Some(hint))
            .expect("decode multisheet");
        let DecodedContent::Workbook(re_sheets) = decoded.content else {
            prop_assert!(false, "expected Workbook");
            unreachable!();
        };
        prop_assert_eq!(re_sheets.len(), 2);
        let after_wb = build_workbook(&re_sheets);
        for (a1, exp) in ["A1", "A2", "A3"].iter().zip(&expected) {
            let act = after_wb.evaluate_cell("Summary", a1);
            prop_assert!(
                eval_approx_eq(&act, exp),
                "cross-sheet mismatch ({hint}) at Summary!{a1}: actual={act:?} expected={exp:?}"
            );
        }
    }

    #[test]
    fn proptest_arbitrary_formula_strings_never_panic(
        body in prop::collection::vec(
            prop::sample::select(&[
                'A', 'B', '1', '2', '0', '+', '-', '*', '/', '(', ')', '[', ']', '{', '}', ',',
                ';', ':', '"', '\'', '\\', '=', '<', '>', '!', '$', '&', '@', ' ', '\n', 'S', 'U',
                'M', 'I', 'F', '.', '#', '%', '^', '가', '한', '시', '트', '😀',
            ][..]),
            0..=48
        ),
    ) {
        let mut engine = SheetEngine::new("Fuzz");
        let _ = engine.set_cell("A1", "10");
        let _ = engine.set_cell("B2", "20");
        let mut formula = String::with_capacity(body.len() + 1);
        formula.push('=');
        formula.extend(body);
        let _ = engine.evaluate_formula_str(&formula);
    }
}

#[test]
fn formula_error_literal_with_multibyte_utf8_fails_closed_without_panic() {
    let engine = SheetEngine::new("Utf8");
    for formula in ["=#A가", "=#가", "=#N/가", "=#N/A가", "=#😀"] {
        let val = engine.evaluate_formula_str(formula);
        assert!(
            matches!(val, EvaluatedCellValue::Error(_)),
            "expected error value for malformed error literal {formula:?}, got {val:?}"
        );
    }
}
