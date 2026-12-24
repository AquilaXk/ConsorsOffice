//! PD-718: AGGREGATE and the static pivot walk `CellIndex` populated cells instead of every
//! coordinate of a large sparse range, while keeping dense results, hidden-row skips, nested
//! SUBTOTAL handling, order statistics, transposed order and error propagation.
#![allow(clippy::unwrap_used, reason = "integration tests assert via unwrap")]

use consorsoffice_sheet::{
    CellRange, EvaluatedCellValue as V, FormulaError as E, PivotAggregation, SheetEngine,
    WorkbookEngine,
};

fn eval(sheet: &SheetEngine, formula: &str) -> V {
    sheet.evaluate_formula_str(formula)
}

fn eval_num(sheet: &SheetEngine, formula: &str) -> f64 {
    match eval(sheet, formula) {
        V::Number(v) => v,
        other => panic!("{formula} expected number, got {other:?}"),
    }
}

#[test]
fn aggregate_over_large_sparse_ranges_keeps_all_aggregator_results() {
    let mut s = SheetEngine::new("S");
    s.set_cell("A1", "1").unwrap();
    s.set_cell("A100", "2").unwrap();
    s.set_cell("A100000", "4").unwrap();
    assert_eq!(eval_num(&s, "=AGGREGATE(9,4,A1:A100000)"), 7.0);
    assert!((eval_num(&s, "=AGGREGATE(1,4,A1:A100000)") - 7.0 / 3.0).abs() < 1e-12);
    assert_eq!(eval_num(&s, "=AGGREGATE(2,4,A1:A100000)"), 3.0);
    assert_eq!(eval_num(&s, "=AGGREGATE(3,4,A1:A100000)"), 3.0);
    assert_eq!(eval_num(&s, "=AGGREGATE(4,4,A1:A100000)"), 4.0);
    assert_eq!(eval_num(&s, "=AGGREGATE(5,4,A1:A100000)"), 1.0);
    assert_eq!(eval_num(&s, "=AGGREGATE(12,4,A1:A100000)"), 2.0);
    assert_eq!(eval(&s, "=AGGREGATE(13,4,A1:A100000)"), V::Error(E::Na));
    assert_eq!(eval_num(&s, "=AGGREGATE(14,4,A1:A100000,2)"), 2.0);
    assert_eq!(eval_num(&s, "=AGGREGATE(15,4,A1:A100000,2)"), 2.0);
    assert!((eval_num(&s, "=AGGREGATE(16,4,A1:A100000,0.5)") - 2.0).abs() < 1e-12);
    assert!((eval_num(&s, "=AGGREGATE(17,4,A1:A100000,2)") - 2.0).abs() < 1e-12);
    assert!((eval_num(&s, "=AGGREGATE(18,4,A1:A100000,0.5)") - 2.0).abs() < 1e-12);
    assert!((eval_num(&s, "=AGGREGATE(19,4,A1:A100000,2)") - 2.0).abs() < 1e-12);
    // Transposed sparse walk keeps column-major read order.
    assert_eq!(eval_num(&s, "=AGGREGATE(9,4,TRANSPOSE(A1:A100000))"), 7.0);
}

#[test]
fn aggregate_sparse_walk_respects_hidden_rows_nested_subtotals_and_errors() {
    let mut s = SheetEngine::new("S");
    s.set_cell("A1", "10").unwrap();
    s.set_cell("A2", "=1/0").unwrap();
    s.set_cell("A50000", "20").unwrap();
    assert_eq!(
        eval(&s, "=AGGREGATE(9,4,A1:A50000)"),
        V::Error(E::DivByZero)
    );
    assert_eq!(eval_num(&s, "=AGGREGATE(9,6,A1:A50000)"), 30.0);
    assert!(s.set_hidden_rows(vec![], vec![(49999, 49999)]));
    assert_eq!(eval_num(&s, "=AGGREGATE(9,7,A1:A50000)"), 10.0);
    assert_eq!(
        eval(&s, "=AGGREGATE(9,5,A1:A50000)"),
        V::Error(E::DivByZero)
    );

    let mut nested = SheetEngine::new("N");
    nested.set_cell("A1", "1").unwrap();
    nested.set_cell("A2", "2").unwrap();
    nested.set_cell("A100000", "=SUBTOTAL(109,A1:A2)").unwrap();
    // Options 0/4 differ only in whether nested SUBTOTAL cells are skipped.
    assert_eq!(eval_num(&nested, "=AGGREGATE(9,0,A1:A100000)"), 3.0);
    assert_eq!(eval_num(&nested, "=AGGREGATE(9,4,A1:A100000)"), 6.0);
}

#[test]
fn sparse_static_pivot_matches_dense_groups_and_reads_only_cell_index_rows() {
    let mut s = SheetEngine::new("S");
    s.set_cell("A1", "Key").unwrap();
    s.set_cell("B1", "Quarter").unwrap();
    s.set_cell("C1", "Value").unwrap();
    for (r, (key, quarter, value)) in [
        ("East", "Q1", "10"),
        ("east", "Q2", "20"),
        ("West", "Q1", "5"),
        ("East", "Q1", "7"),
    ]
    .iter()
    .enumerate()
    {
        let row = r + 2;
        s.set_cell(&format!("A{row}"), *key).unwrap();
        s.set_cell(&format!("B{row}"), *quarter).unwrap();
        s.set_cell(&format!("C{row}"), *value).unwrap();
    }
    s.set_cell("Z200000", "ignored").unwrap();
    let range = CellRange::parse("A1:C200000").unwrap();
    let p = s.compute_pivot_grid(&range, true, 0, Some(1), 2, PivotAggregation::Sum);
    assert_eq!(p.row_keys, vec!["East", "West"]);
    assert_eq!(p.column_keys, vec!["Q1", "Q2"]);
    assert_eq!(p.matrix, vec![vec![17.0, 20.0], vec![5.0, 0.0]]);
    assert_eq!(p.row_totals, vec![37.0, 5.0]);
    assert_eq!(p.column_totals, vec![22.0, 20.0]);
    assert_eq!(p.grand_total, 42.0);
}

#[test]
fn workbook_pivot_over_sparse_range_keeps_groups_and_totals() {
    let mut wb = WorkbookEngine::new();
    wb.add_sheet("S");
    wb.set_cell("S", "A1", "Key").unwrap();
    wb.set_cell("S", "B1", "Value").unwrap();
    wb.set_cell("S", "A2", "A").unwrap();
    wb.set_cell("S", "B2", "1").unwrap();
    wb.set_cell("S", "A200000", "B").unwrap();
    wb.set_cell("S", "B200000", "=2+3").unwrap();
    let spec = consorsoffice_sheet::PivotSpec {
        range: CellRange::parse("A1:B200000").unwrap(),
        header: true,
        row: 0,
        col: None,
        value: 1,
        agg: PivotAggregation::Sum,
    };
    let p = wb
        .compute_pivot_within("S", &spec, 100_000, std::time::Duration::from_secs(5))
        .unwrap();
    assert_eq!(p.row_keys, vec!["A", "B"]);
    assert_eq!(p.row_totals, vec![1.0, 5.0]);
    assert_eq!(p.grand_total, 6.0);
}
