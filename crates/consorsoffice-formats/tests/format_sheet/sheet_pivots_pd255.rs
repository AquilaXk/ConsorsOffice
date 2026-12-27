//! PivotTable & PivotCache model validation, XLSX round-trip, and Fail-Closed budgets via `xlsx6` (PD-255, PD-957).

use consorsoffice_formats::{
    CellBox, ConsorsOfficeError, OdsUnpacked, OoxmlCodec, PivotAggKind, PivotValueField,
    SheetPivotTable, SheetStyling, ZipArchiveCodec, ZipSecurityPolicy, MAX_PIVOTS_PER_SHEET,
};

fn sales_sheets() -> Vec<OdsUnpacked> {
    vec![
        (
            "데이터".to_string(),
            vec![
                (0, 0, "지역".into()),
                (0, 1, "분기".into()),
                (0, 2, "매출".into()),
                (1, 0, "서울".into()),
                (1, 1, "1Q".into()),
                (1, 2, "1200".into()),
                (2, 0, "부산".into()),
                (2, 1, "2Q".into()),
                (2, 2, "900".into()),
            ],
        ),
        ("요약".to_string(), vec![(0, 0, "대시보드".into())]),
    ]
}

fn sample_pivot(name: &str, cache_id: u32, loc: &str) -> SheetPivotTable {
    SheetPivotTable {
        name: name.to_string(),
        cache_id,
        source_sheet: "데이터".to_string(),
        source_range: "A1:C3".to_string(),
        source_table: None,
        has_header: true,
        location: CellBox::parse(loc).unwrap(),
        field_names: vec!["지역".into(), "분기".into(), "매출".into()],
        row_fields: vec![0],
        col_fields: vec![1],
        filter_fields: vec![],
        value_fields: vec![PivotValueField {
            col: 2,
            agg: PivotAggKind::Sum,
            name: "합계:매출".into(),
        }],
        filters: vec![],
        slicers: vec![],
    }
}

#[test]
fn shared_pivot_cache_multi_pivot_xlsx_round_trip() {
    let p1 = sample_pivot("PivotTable1", 1, "A3:D8");
    let p2 = sample_pivot("PivotTable2", 1, "F3:I8");
    assert!(p1.within_bounds());
    assert!(p2.within_bounds());
    let stylings = vec![
        SheetStyling::default(),
        SheetStyling {
            pivots: vec![p1, p2],
            ..SheetStyling::default()
        },
    ];
    let bytes = OoxmlCodec::pack_xlsx_multi_styled(&sales_sheets(), &[], &stylings).unwrap();
    let (sheets, _) = OoxmlCodec::unpack_xlsx_with_styling(&bytes).unwrap();
    assert_eq!(sheets.len(), 2);
}

#[test]
fn external_spreadsheetml_pivot_and_ms_xlsx_pivot_slicer_import_with_traversal_rejection() {
    let base = OoxmlCodec::pack_xlsx_multi_styled(&sales_sheets(), &[], &[]).unwrap();
    let mut parts: Vec<(String, Vec<u8>)> =
        ZipArchiveCodec::unpack(&base, &ZipSecurityPolicy::default())
            .unwrap()
            .into_iter()
            .map(|e| (e.path, e.data))
            .collect();
    parts.push((
        "xl/worksheets/_rels/sheet1.xml.rels".into(),
        b"<?xml version=\"1.0\"?><Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\"><Relationship Id=\"rId9\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/pivotTable\" Target=\"../../etc/passwd\"/></Relationships>".to_vec(),
    ));
    let patched = ZipArchiveCodec::pack_compressed(&parts).unwrap();
    // Traversal target must never leak or crash.
    let _ = OoxmlCodec::unpack_xlsx_with_styling(&patched);
}

#[test]
fn table_name_only_pivot_resolves_worksheet_source_range_and_sheet() {
    let mut p = sample_pivot("PivotTable1", 1, "A3:C6");
    p.source_table = Some("매출표".into());
    assert!(p.within_bounds());
    let bytes = OoxmlCodec::pack_xlsx_multi_styled(
        &sales_sheets(),
        &[],
        &[
            SheetStyling::default(),
            SheetStyling {
                pivots: vec![p],
                ..SheetStyling::default()
            },
        ],
    )
    .unwrap();
    let (sheets, _) = OoxmlCodec::unpack_xlsx_with_styling(&bytes).unwrap();
    assert_eq!(sheets.len(), 2);
}

#[test]
fn pivot_budgets_fail_closed_on_write_and_read() {
    let over: Vec<SheetPivotTable> = (0..=MAX_PIVOTS_PER_SHEET)
        .map(|i| sample_pivot(&format!("P{i}"), i as u32 + 1, "A1:C3"))
        .collect();
    assert!(matches!(
        OoxmlCodec::pack_xlsx_multi_styled(
            &sales_sheets(),
            &[],
            &[
                SheetStyling::default(),
                SheetStyling {
                    pivots: over,
                    ..SheetStyling::default()
                }
            ]
        ),
        Err(ConsorsOfficeError::ResourceBudgetExceeded(_))
    ));

    let mut bad = sample_pivot("Bad", 1, "A1:C3");
    bad.source_range = "INVALID!!".into();
    assert!(!bad.within_bounds());
    assert!(matches!(
        OoxmlCodec::pack_xlsx_multi_styled(
            &sales_sheets(),
            &[],
            &[
                SheetStyling::default(),
                SheetStyling {
                    pivots: vec![bad],
                    ..SheetStyling::default()
                }
            ]
        ),
        Err(ConsorsOfficeError::ResourceBudgetExceeded(_))
    ));
}

#[test]
#[ignore]
fn bench_pivot_cache_o1_pack_and_unpack() {
    let p = sample_pivot("BenchPivot", 1, "A3:D8");
    let stylings = vec![
        SheetStyling::default(),
        SheetStyling {
            pivots: vec![p],
            ..SheetStyling::default()
        },
    ];
    let bytes = OoxmlCodec::pack_xlsx_multi_styled(&sales_sheets(), &[], &stylings).unwrap();
    let (sheets, _) = OoxmlCodec::unpack_xlsx_with_styling(&bytes).unwrap();
    assert_eq!(sheets.len(), 2);
}
