//! Regression and audit tests for `GROUPBY` and `PIVOTBY` header/total wording, option
//! combinations, and XLSX save/reopen round-trip evaluation (backed by `xlsx6 = 0.3.2`).
//!
//! Note: runtime evaluation lives in the external `xlsx6` crate (PD-958). Where `xlsx6 0.3.2`
//! currently diverges from the reference spreadsheet app (for example, coercing `Blank` spill
//! cells such as `PIVOTBY` corners/empty intersections to `Number(0.0)`, leaving `PIVOTBY`
//! `field_headers=2` corner blank, or omitting multi-column values), tests document the exact
//! observed behavior with inline notes so future `xlsx6` upgrades surface every change explicitly.

use consorsoffice_formats::sheet_engine::{
    EvaluatedCellValue, FormulaError, PackedCellCoordinate, WorkbookEngine,
};
use consorsoffice_formats::{
    OoxmlCodec, SheetStyling, SpillRef, XlsxCachedValue, XlsxFormulaCache, ZipArchiveCodec,
    ZipSecurityPolicy,
};

fn part(bytes: &[u8], path: &str) -> Option<String> {
    let entries = ZipArchiveCodec::unpack(bytes, &ZipSecurityPolicy::default()).unwrap();
    entries
        .iter()
        .find(|e| e.path == path)
        .map(|e| String::from_utf8(e.data.clone()).unwrap())
}

fn sales_book() -> WorkbookEngine {
    let mut wb = WorkbookEngine::new();
    wb.add_sheet("Data");
    let rows = [
        ("Region", "Product", "Channel", "Sales", "Qty"),
        ("East", "A", "Online", "10", "1"),
        ("East", "B", "Store", "50", "5"),
        ("West", "A", "Online", "40", "4"),
        ("West", "B", "Store", "20", "2"),
        ("East", "A", "Store", "20", "2"),
    ];
    for (r, row) in rows.iter().enumerate() {
        for (c, val) in [row.0, row.1, row.2, row.3, row.4].iter().enumerate() {
            let a1 = PackedCellCoordinate::new(r as u32, c as u32)
                .unwrap()
                .to_a1();
            wb.set_cell("Data", &a1, *val).unwrap();
        }
    }
    wb
}

fn read_spill_matrix(
    wb: &WorkbookEngine,
    sheet: &str,
    anchor: &str,
    formula: &str,
    max_rows: u32,
    max_cols: u32,
) -> Vec<Vec<EvaluatedCellValue>> {
    let mut clone = WorkbookEngine::new();
    if let Some(src) = wb.sheet(sheet) {
        let target = clone.add_sheet(sheet);
        for (&coord, raw) in src.raw_cells() {
            target.set_cell_coord(coord, raw.clone());
        }
    }
    clone.set_cell(sheet, anchor, formula).unwrap();
    let results = clone.sheet(sheet).unwrap().recalculate_all();
    let base = PackedCellCoordinate::parse_a1(anchor).unwrap();
    let mut rows = Vec::new();
    for dr in 0..max_rows {
        let mut row = Vec::new();
        for dc in 0..max_cols {
            let coord = PackedCellCoordinate::new(base.row() + dr, base.col() + dc).unwrap();
            row.push(
                results
                    .get(&coord)
                    .cloned()
                    .unwrap_or(EvaluatedCellValue::Empty),
            );
        }
        rows.push(row);
    }
    rows
}

fn txt(s: &str) -> EvaluatedCellValue {
    EvaluatedCellValue::Text(s.to_string())
}

fn num(n: f64) -> EvaluatedCellValue {
    EvaluatedCellValue::Number(n)
}

fn trim_empty_rect(matrix: Vec<Vec<EvaluatedCellValue>>) -> Vec<Vec<EvaluatedCellValue>> {
    let mut last_row = 0usize;
    let mut last_col = 0usize;
    let mut any = false;
    for (r, row) in matrix.iter().enumerate() {
        for (c, cell) in row.iter().enumerate() {
            if *cell != EvaluatedCellValue::Empty {
                any = true;
                last_row = last_row.max(r);
                last_col = last_col.max(c);
            }
        }
    }
    if !any {
        return Vec::new();
    }
    matrix[..=last_row]
        .iter()
        .map(|row| row[..=last_col].to_vec())
        .collect()
}

#[test]
fn groupby_header_and_total_option_matrix_documents_xlsx6_0_3_2_behavior() {
    let wb = sales_book();

    // Omitted field_headers and total_depth (header row included in range).
    // xlsx6 0.3.2 treats omitted field_headers as 0 (auto-detects header, hides it).
    let omitted = trim_empty_rect(read_spill_matrix(
        &wb,
        "Data",
        "G1",
        "=GROUPBY(A1:A6,D1:D6,SUM)",
        6,
        3,
    ));
    assert_eq!(
        omitted,
        vec![
            vec![txt("East"), num(80.0)],
            vec![txt("West"), num(60.0)],
            vec![txt("Total"), num(140.0)],
        ]
    );

    // field_headers = 0, total_depth = 0 (data only, no headers, no total).
    let h0_t0 = trim_empty_rect(read_spill_matrix(
        &wb,
        "Data",
        "G1",
        "=GROUPBY(A2:A6,D2:D6,SUM,0,0)",
        6,
        3,
    ));
    assert_eq!(
        h0_t0,
        vec![vec![txt("East"), num(80.0)], vec![txt("West"), num(60.0)]]
    );

    // field_headers = 1 (source has header, hidden), total_depth = 1 (bottom Total).
    let h1_t1 = trim_empty_rect(read_spill_matrix(
        &wb,
        "Data",
        "G1",
        "=GROUPBY(A1:A6,D1:D6,SUM,1,1)",
        6,
        3,
    ));
    assert_eq!(
        h1_t1,
        vec![
            vec![txt("East"), num(80.0)],
            vec![txt("West"), num(60.0)],
            vec![txt("Total"), num(140.0)],
        ]
    );

    // field_headers = 2 (no header in data, generated headers), multi row + multi value.
    // In xlsx6 0.3.2, Total rows pad extra key columns with empty text `""` instead of `Blank`.
    let h2_t1 = trim_empty_rect(read_spill_matrix(
        &wb,
        "Data",
        "G1",
        "=GROUPBY(A2:B6,D2:E6,SUM,2,1)",
        8,
        5,
    ));
    assert_eq!(
        h2_t1,
        vec![
            vec![
                txt("Row Field 1"),
                txt("Row Field 2"),
                txt("Value 1"),
                txt("Value 2"),
            ],
            vec![txt("East"), txt("A"), num(30.0), num(3.0)],
            vec![txt("East"), txt("B"), num(50.0), num(5.0)],
            vec![txt("West"), txt("A"), num(40.0), num(4.0)],
            vec![txt("West"), txt("B"), num(20.0), num(2.0)],
            vec![txt("Total"), txt(""), num(140.0), num(14.0)],
        ]
    );

    // field_headers = 3 (show source headers), total_depth = -1 (top Total).
    let h3_tm1 = trim_empty_rect(read_spill_matrix(
        &wb,
        "Data",
        "G1",
        "=GROUPBY(A1:B6,D1:D6,SUM,3,-1)",
        8,
        4,
    ));
    assert_eq!(
        h3_tm1,
        vec![
            vec![txt("Region"), txt("Product"), txt("Sales")],
            vec![txt("Total"), txt(""), num(140.0)],
            vec![txt("East"), txt("A"), num(30.0)],
            vec![txt("East"), txt("B"), num(50.0)],
            vec![txt("West"), txt("A"), num(40.0)],
            vec![txt("West"), txt("B"), num(20.0)],
        ]
    );

    // total_depth = 2 and -2 on xlsx6 0.3.2 emit group subtotals (extra key column is "")
    // together with the grand Total row.
    let h3_t2 = trim_empty_rect(read_spill_matrix(
        &wb,
        "Data",
        "G1",
        "=GROUPBY(A1:B6,D1:D6,SUM,3,2)",
        10,
        4,
    ));
    assert_eq!(
        h3_t2,
        vec![
            vec![txt("Region"), txt("Product"), txt("Sales")],
            vec![txt("East"), txt("A"), num(30.0)],
            vec![txt("East"), txt("B"), num(50.0)],
            vec![txt("East"), txt(""), num(80.0)],
            vec![txt("West"), txt("A"), num(40.0)],
            vec![txt("West"), txt("B"), num(20.0)],
            vec![txt("West"), txt(""), num(60.0)],
            vec![txt("Total"), txt(""), num(140.0)],
        ]
    );

    let h3_tm2 = trim_empty_rect(read_spill_matrix(
        &wb,
        "Data",
        "G1",
        "=GROUPBY(A1:B6,D1:D6,SUM,3,-2)",
        10,
        4,
    ));
    assert_eq!(
        h3_tm2,
        vec![
            vec![txt("Region"), txt("Product"), txt("Sales")],
            vec![txt("Total"), txt(""), num(140.0)],
            vec![txt("East"), txt(""), num(80.0)],
            vec![txt("East"), txt("A"), num(30.0)],
            vec![txt("East"), txt("B"), num(50.0)],
            vec![txt("West"), txt(""), num(60.0)],
            vec![txt("West"), txt("A"), num(40.0)],
            vec![txt("West"), txt("B"), num(20.0)],
        ]
    );

    // PERCENTOF with descending sort_order.
    let pct = trim_empty_rect(read_spill_matrix(
        &wb,
        "Data",
        "G1",
        "=GROUPBY(A1:A6,D1:D6,PERCENTOF,3,1,-2)",
        6,
        3,
    ));
    assert_eq!(pct[0], vec![txt("Region"), txt("Sales")]);
    assert_eq!(pct[1][0], txt("East"));
    assert_eq!(pct[2][0], txt("West"));
    assert_eq!(pct[3], vec![txt("Total"), num(1.0)]);

    // filter_array excludes non-matching rows from both groups and Total.
    let filtered = trim_empty_rect(read_spill_matrix(
        &wb,
        "Data",
        "G1",
        "=GROUPBY(A2:A6,D2:D6,SUM,0,1,,C2:C6=\"Online\")",
        6,
        3,
    ));
    assert_eq!(
        filtered,
        vec![
            vec![txt("East"), num(10.0)],
            vec![txt("West"), num(40.0)],
            vec![txt("Total"), num(50.0)],
        ]
    );

    // Invalid option values fail closed with #VALUE!.
    let bad_hdr = wb.evaluate_formula_on_sheet("Data", "=GROUPBY(A1:A6,D1:D6,SUM,4,1)");
    assert_eq!(bad_hdr, EvaluatedCellValue::Error(FormulaError::Value));
    let bad_len = wb.evaluate_formula_on_sheet("Data", "=GROUPBY(A1:A5,D1:D6,SUM,3,1)");
    assert_eq!(bad_len, EvaluatedCellValue::Error(FormulaError::Value));
    let bad_sort = wb.evaluate_formula_on_sheet("Data", "=GROUPBY(A1:A6,D1:D6,SUM,3,1,9)");
    assert_eq!(bad_sort, EvaluatedCellValue::Error(FormulaError::Value));
    // Multi-function vector (HSTACK) is supported in xlsx6 0.3.2.
    let multi_fn = trim_empty_rect(read_spill_matrix(
        &wb,
        "Data",
        "G1",
        "=GROUPBY(A2:A6,D2:D6,HSTACK(SUM,COUNT),0,1)",
        6,
        4,
    ));
    assert_eq!(
        multi_fn,
        vec![
            vec![txt("East"), num(80.0), num(3.0)],
            vec![txt("West"), num(60.0), num(2.0)],
            vec![txt("Total"), num(140.0), num(5.0)],
        ]
    );
}

#[test]
fn pivotby_header_and_total_option_matrix_documents_xlsx6_0_3_2_behavior() {
    let wb = sales_book();

    // field_headers = 3, row_total_depth = 1, col_total_depth = 1.
    let h3_r1_c1 = trim_empty_rect(read_spill_matrix(
        &wb,
        "Data",
        "G1",
        "=PIVOTBY(A1:A6,C1:C6,D1:D6,SUM,3,1,,1)",
        6,
        5,
    ));
    assert_eq!(
        h3_r1_c1,
        vec![
            vec![txt("Region"), txt("Online"), txt("Store"), txt("Total")],
            vec![txt("East"), num(10.0), num(70.0), num(80.0)],
            vec![txt("West"), num(40.0), num(20.0), num(60.0)],
            vec![txt("Total"), num(50.0), num(90.0), num(140.0)],
        ]
    );

    // field_headers = 0, row_total_depth = 0, col_total_depth = 0.
    // Note: xlsx6 0.3.2 still coerces Blank top-left corner cell to Number(0.0)
    // (`xlsx6-formula-0.3.2/src/lib.rs:349-354`).
    let h0_r0_c0 = trim_empty_rect(read_spill_matrix(
        &wb,
        "Data",
        "G1",
        "=PIVOTBY(A2:A6,C2:C6,D2:D6,SUM,0,0,,0)",
        6,
        5,
    ));
    assert_eq!(
        h0_r0_c0,
        vec![
            vec![num(0.0), txt("Online"), txt("Store")],
            vec![txt("East"), num(10.0), num(70.0)],
            vec![txt("West"), num(40.0), num(20.0)],
        ]
    );

    // Known xlsx6 0.3.2 gaps and new capabilities:
    // - field_headers = 2 still does not generate "Row Field 1" (corner stays Blank -> 0.0).
    // - negative total depths (-1, -2) now place totals at top/left.
    // - multi-column col_fields (cf.cols > 1) are now supported; multi-column values (vf.cols != 1)
    //   still return #VALUE!.
    let h2 = trim_empty_rect(read_spill_matrix(
        &wb,
        "Data",
        "G1",
        "=PIVOTBY(A2:A6,C2:C6,D2:D6,SUM,2,1,,1)",
        6,
        5,
    ));
    assert_eq!(
        h2[0],
        vec![num(0.0), txt("Online"), txt("Store"), txt("Total")]
    );
    assert_eq!(h2[3], vec![txt("Total"), num(50.0), num(90.0), num(140.0)]);

    let neg_tot = trim_empty_rect(read_spill_matrix(
        &wb,
        "Data",
        "G1",
        "=PIVOTBY(A1:A6,C1:C6,D1:D6,SUM,3,-1,,-1)",
        6,
        5,
    ));
    assert_eq!(
        neg_tot[0],
        vec![txt("Region"), txt("Total"), txt("Online"), txt("Store")]
    );
    assert_eq!(
        neg_tot[1],
        vec![txt("Total"), num(140.0), num(50.0), num(90.0)]
    );

    // Missing bucket intersection cell also becomes 0.0 due to Blank -> 0.0 coercion.
    let mut sparse = WorkbookEngine::new();
    sparse.add_sheet("S");
    let rows = [
        ("R", "C", "V"),
        ("North", "Q1", "10"),
        ("South", "Q2", "20"),
    ];
    for (r, row) in rows.iter().enumerate() {
        for (c, val) in [row.0, row.1, row.2].iter().enumerate() {
            let a1 = PackedCellCoordinate::new(r as u32, c as u32)
                .unwrap()
                .to_a1();
            sparse.set_cell("S", &a1, *val).unwrap();
        }
    }
    let sparse_out = trim_empty_rect(read_spill_matrix(
        &sparse,
        "S",
        "E1",
        "=PIVOTBY(A1:A3,B1:B3,C1:C3,SUM,3,0,,0)",
        5,
        4,
    ));
    assert_eq!(
        sparse_out,
        vec![
            vec![txt("R"), txt("Q1"), txt("Q2")],
            vec![txt("North"), num(10.0), num(0.0)],
            vec![txt("South"), num(0.0), num(20.0)],
        ]
    );

    // Invalid field_headers and multi-column values return #VALUE!;
    // multi-column col_fields (Product + Channel) is supported in xlsx6 0.3.2.
    let bad_hdr = wb.evaluate_formula_on_sheet("Data", "=PIVOTBY(A1:A6,C1:C6,D1:D6,SUM,5)");
    assert_eq!(bad_hdr, EvaluatedCellValue::Error(FormulaError::Value));
    let multi_cf = trim_empty_rect(read_spill_matrix(
        &wb,
        "Data",
        "G1",
        "=PIVOTBY(A2:A6,B2:C6,D2:D6,SUM,0,1,,1)",
        6,
        7,
    ));
    assert_eq!(
        multi_cf[0],
        vec![num(0.0), txt("A"), txt("A"), txt("B"), txt("Total")]
    );
    assert_eq!(
        multi_cf[1],
        vec![
            num(0.0),
            txt("Online"),
            txt("Store"),
            txt("Store"),
            num(0.0)
        ]
    );
    assert_eq!(
        multi_cf[2],
        vec![txt("East"), num(10.0), num(20.0), num(50.0), num(80.0)]
    );
    assert_eq!(
        multi_cf[3],
        vec![txt("West"), num(40.0), num(0.0), num(20.0), num(60.0)]
    );
    assert_eq!(
        multi_cf[4],
        vec![txt("Total"), num(50.0), num(20.0), num(70.0), num(140.0)]
    );
    let multi_vf = wb.evaluate_formula_on_sheet("Data", "=PIVOTBY(A2:A6,C2:C6,D2:E6,SUM,0,1,,1)");
    assert_eq!(multi_vf, EvaluatedCellValue::Error(FormulaError::Value));
}

#[test]
fn groupby_and_pivotby_roundtrip_formulas_and_evaluated_results_through_xlsx() {
    let mut wb = WorkbookEngine::new();
    wb.add_sheet("Sales");
    let source = [
        ("지역", "채널", "매출"),
        ("서울", "온라인", "100"),
        ("서울", "매장", "50"),
        ("부산", "온라인", "40"),
        ("부산", "매장", "60"),
    ];
    for (r, row) in source.iter().enumerate() {
        for (c, val) in [row.0, row.1, row.2].iter().enumerate() {
            let a1 = PackedCellCoordinate::new(r as u32, c as u32)
                .unwrap()
                .to_a1();
            wb.set_cell("Sales", &a1, *val).unwrap();
        }
    }
    let gb_formula = "=GROUPBY(A1:A5,C1:C5,SUM,3,1)";
    let gb_gen_formula = "=GROUPBY(A2:A5,C2:C5,PERCENTOF,2,-1)";
    let pb_formula = "=PIVOTBY(A1:A5,B1:B5,C1:C5,SUM,3,1,,1)";
    wb.set_cell("Sales", "E1", gb_formula).unwrap();
    wb.set_cell("Sales", "H1", gb_gen_formula).unwrap();
    wb.set_cell("Sales", "E8", pb_formula).unwrap();

    let eval_before = wb.sheet("Sales").unwrap().recalculate_all();
    let e1 = PackedCellCoordinate::parse_a1("E1").unwrap();
    let h1 = PackedCellCoordinate::parse_a1("H1").unwrap();
    let e8 = PackedCellCoordinate::parse_a1("E8").unwrap();
    assert_eq!(eval_before.get(&e1), Some(&txt("지역")));
    assert_eq!(eval_before.get(&h1), Some(&txt("Row Field 1")));
    assert_eq!(eval_before.get(&e8), Some(&txt("지역")));

    let mut raw_cells = Vec::new();
    for (&coord, raw) in wb.sheet("Sales").unwrap().raw_cells() {
        raw_cells.push((coord.row(), coord.col(), raw.clone()));
    }
    let mut cache = XlsxFormulaCache::new();
    cache.insert((0, 4), XlsxCachedValue::Text("지역".to_string()));
    cache.insert((0, 7), XlsxCachedValue::Text("Row Field 1".to_string()));
    cache.insert((7, 4), XlsxCachedValue::Text("지역".to_string()));
    let spill_boxes = [
        (0u32, 4u32, 4u32, 2u32),
        (0u32, 7u32, 4u32, 2u32),
        (7u32, 4u32, 4u32, 4u32),
    ];
    for (r0, c0, nrows, ncols) in spill_boxes {
        for dr in 0..nrows {
            for dc in 0..ncols {
                if dr == 0 && dc == 0 {
                    continue;
                }
                let coord = PackedCellCoordinate::new(r0 + dr, c0 + dc).unwrap();
                let val_str = match eval_before.get(&coord) {
                    Some(EvaluatedCellValue::Text(s)) => s.clone(),
                    Some(EvaluatedCellValue::Number(n)) => n.to_string(),
                    _ => continue,
                };
                raw_cells.push((r0 + dr, c0 + dc, val_str));
            }
        }
    }
    raw_cells.sort_by_key(|(r, c, _)| (*r, *c));

    let styling = SheetStyling {
        spills: vec![
            SpillRef {
                row: 0,
                col: 4,
                rows: 4,
                cols: 2,
            },
            SpillRef {
                row: 0,
                col: 7,
                rows: 4,
                cols: 2,
            },
            SpillRef {
                row: 7,
                col: 4,
                rows: 4,
                cols: 4,
            },
        ],
        ..Default::default()
    };

    let bytes = OoxmlCodec::pack_xlsx_multi_styled(
        &[("Sales".to_string(), raw_cells)],
        &[cache],
        &[styling],
    )
    .unwrap();
    let xml = part(&bytes, "xl/worksheets/sheet1.xml").unwrap();
    assert!(
        xml.contains("_xlfn.GROUPBY(A1:A5,C1:C5,_xleta.SUM,3,1)"),
        "expected prefixed GROUPBY formula in {xml}"
    );
    assert!(
        xml.contains("_xlfn.GROUPBY(A2:A5,C2:C5,_xleta.PERCENTOF,2,-1)"),
        "expected prefixed GROUPBY PERCENTOF formula in {xml}"
    );
    assert!(
        xml.contains("_xlfn.PIVOTBY(A1:A5,B1:B5,C1:C5,_xleta.SUM,3,1,,1)"),
        "expected prefixed PIVOTBY formula in {xml}"
    );
    assert!(xml.contains("ref=\"E1:F4\""), "missing GROUPBY spill ref");
    assert!(
        xml.contains("ref=\"H1:I4\""),
        "missing GROUPBY PERCENTOF spill ref"
    );
    assert!(xml.contains("ref=\"E8:H11\""), "missing PIVOTBY spill ref");

    let (unpacked, stylings) = OoxmlCodec::unpack_xlsx_with_styling(&bytes).unwrap();
    assert_eq!(unpacked.len(), 1);
    let cells = &unpacked[0].1;
    assert!(cells.contains(&(0, 4, gb_formula.to_string())));
    assert!(cells.contains(&(0, 7, gb_gen_formula.to_string())));
    assert!(cells.contains(&(7, 4, pb_formula.to_string())));
    assert!(!cells.iter().any(|(r, c, _)| (*r, *c) == (3, 4)));
    assert!(!cells.iter().any(|(r, c, _)| (*r, *c) == (3, 7)));
    assert!(!cells.iter().any(|(r, c, _)| (*r, *c) == (10, 7)));
    assert_eq!(stylings[0].1.spills.len(), 3);

    let mut reopened = WorkbookEngine::new();
    reopened.add_sheet(&unpacked[0].0);
    for (r, c, raw) in cells {
        let a1 = PackedCellCoordinate::new(*r, *c).unwrap().to_a1();
        reopened.set_cell(&unpacked[0].0, &a1, raw.clone()).unwrap();
    }
    let eval_after = reopened.sheet(&unpacked[0].0).unwrap().recalculate_all();

    for (r0, c0, nrows, ncols) in spill_boxes {
        let mut before = Vec::new();
        let mut after = Vec::new();
        for dr in 0..nrows {
            for dc in 0..ncols {
                let coord = PackedCellCoordinate::new(r0 + dr, c0 + dc).unwrap();
                before.push(eval_before.get(&coord).cloned());
                after.push(eval_after.get(&coord).cloned());
            }
        }
        assert_eq!(before, after, "mismatch at spill ({r0}, {c0})");
    }

    assert_eq!(
        eval_after.get(&PackedCellCoordinate::parse_a1("E4").unwrap()),
        Some(&txt("Total"))
    );
    assert_eq!(
        eval_after.get(&PackedCellCoordinate::parse_a1("F4").unwrap()),
        Some(&num(250.0))
    );
    assert_eq!(
        eval_after.get(&PackedCellCoordinate::parse_a1("H2").unwrap()),
        Some(&txt("Total"))
    );
    assert_eq!(
        eval_after.get(&PackedCellCoordinate::parse_a1("I1").unwrap()),
        Some(&txt("Value 1"))
    );
    assert_eq!(
        eval_after.get(&PackedCellCoordinate::parse_a1("I2").unwrap()),
        Some(&num(1.0))
    );
    assert_eq!(
        eval_after.get(&PackedCellCoordinate::parse_a1("H8").unwrap()),
        Some(&txt("Total"))
    );
    assert_eq!(
        eval_after.get(&PackedCellCoordinate::parse_a1("H11").unwrap()),
        Some(&num(250.0))
    );
}
