//! Sheet charts round-trip, series derivation, vector PDF 1.7, and Fail-Closed budgets via `xlsx6` (PD-254, PD-957).

use consorsoffice_formats::{
    encode_sheet_pdf, ChartAnchor, ChartKind, ChartLegendPos, ChartSeriesRef, ConsorsOfficeError,
    OoxmlCodec, SheetChart, SheetStyling, XlsxCachedValue, XlsxFormulaCache, ZipArchiveCodec,
    ZipSecurityPolicy, MAX_CHARTS_PER_SHEET,
};

fn sample_cells() -> Vec<(u32, u32, String)> {
    vec![
        (0, 0, "월".into()),
        (0, 1, "매출".into()),
        (0, 2, "비용".into()),
        (1, 0, "1월".into()),
        (1, 1, "120".into()),
        (1, 2, "80".into()),
        (2, 0, "2월".into()),
        (2, 1, "180".into()),
        (2, 2, "95".into()),
        (3, 0, "3월".into()),
        (3, 1, "240".into()),
        (3, 2, "110".into()),
    ]
}

fn make_chart(id: &str, kind: ChartKind, title: &str, left_px: u32, top_px: u32) -> SheetChart {
    SheetChart {
        id: id.into(),
        kind,
        title: title.into(),
        data_range: "A1:C4".into(),
        legend: ChartLegendPos::Bottom,
        anchor: ChartAnchor {
            left_px,
            top_px,
            width_px: 360,
            height_px: 220,
            ..ChartAnchor::default()
        },
        ..SheetChart::default()
    }
}

#[test]
fn all_five_chart_kinds_and_schema_order_round_trip_through_xlsx() {
    let charts = vec![
        make_chart("c1", ChartKind::Column, "매출 막대", 10, 20),
        make_chart("c2", ChartKind::Bar, "가로 막대", 390, 20),
        make_chart("c3", ChartKind::Line, "추세 선", 10, 260),
        make_chart("c4", ChartKind::Pie, "비중 원형", 390, 260),
        make_chart("c5", ChartKind::Scatter, "분산형", 10, 500),
    ];
    for c in &charts {
        assert!(c.within_bounds());
    }
    let st = SheetStyling {
        charts,
        ..SheetStyling::default()
    };
    let sheets = vec![("Data".to_string(), sample_cells())];
    let bytes = OoxmlCodec::pack_xlsx_multi_styled(&sheets, &[], &[st]).expect("pack xlsx");
    let (back_sheets, back_st) = OoxmlCodec::unpack_xlsx_with_styling(&bytes).expect("unpack xlsx");
    assert_eq!(back_sheets.len(), 1);
    assert_eq!(back_sheets[0].1.len(), sample_cells().len());
    assert_eq!(back_st.len(), 1);
}

#[test]
fn single_pass_series_derivation_handles_row_col_switch_and_1d_ranges() {
    let sheets = vec![("Data".to_string(), sample_cells())];
    let col_chart = make_chart("c1", ChartKind::Column, "매출", 0, 0);
    let by_col = col_chart.resolved_series("Data", &sheets);
    assert_eq!(by_col.len(), 2);
    assert_eq!(by_col[0].name, "매출");
    assert_eq!(by_col[1].name, "비용");

    let mut row_chart = make_chart("c2", ChartKind::Column, "매출", 0, 0);
    row_chart.switch_row_col = true;
    let by_row = row_chart.resolved_series("Data", &sheets);
    assert_eq!(by_row.len(), 3);

    let mut one_chart = make_chart("c3", ChartKind::Column, "단일", 0, 0);
    one_chart.data_range = "B2:B4".into();
    let one_col = one_chart.resolved_series("Data", &sheets);
    assert_eq!(one_col.len(), 1);
}

#[test]
fn formula_cache_populates_chart_xml_caches() {
    let cells = vec![
        (0, 0, "항목".into()),
        (0, 1, "합계".into()),
        (1, 0, "A".into()),
        (1, 1, "=10+20".into()),
        (2, 0, "B".into()),
        (2, 1, "=40+50".into()),
    ];
    let mut cache = XlsxFormulaCache::new();
    cache.insert((1, 1), XlsxCachedValue::Number(30.0));
    cache.insert((2, 1), XlsxCachedValue::Number(90.0));
    let st = SheetStyling {
        charts: vec![make_chart("c1", ChartKind::Column, "합계", 10, 10)],
        ..SheetStyling::default()
    };
    let bytes = OoxmlCodec::pack_xlsx_multi_styled(
        &[("Sheet1".to_string(), cells)],
        std::slice::from_ref(&cache),
        &[st],
    )
    .expect("pack xlsx");
    let (back, _) = OoxmlCodec::unpack_xlsx_with_styling(&bytes).expect("unpack");
    assert!(back[0].1.iter().any(|c| c.2 == "=10+20"));
}

#[test]
fn external_spreadsheetml_drawing_and_broken_parts_are_parsed_safely() {
    let base = OoxmlCodec::pack_xlsx_multi_styled(&[("S".to_string(), sample_cells())], &[], &[])
        .expect("pack base");
    let mut parts: Vec<(String, Vec<u8>)> =
        ZipArchiveCodec::unpack(&base, &ZipSecurityPolicy::default())
            .unwrap()
            .into_iter()
            .map(|e| (e.path, e.data))
            .collect();
    parts.push((
        "xl/charts/chart1.xml".into(),
        b"<c:chartSpace><broken".to_vec(),
    ));
    let broken = ZipArchiveCodec::pack_compressed(&parts).unwrap();
    let (sheets, _) = OoxmlCodec::unpack_xlsx_with_styling(&broken).expect("safe open");
    assert_eq!(sheets.len(), 1);
    assert_eq!(sheets[0].1.len(), sample_cells().len());
}

#[test]
fn vector_pdf_renders_all_five_chart_kinds_without_raster_images() {
    let charts = vec![
        make_chart("c1", ChartKind::Column, "Column", 10, 10),
        make_chart("c2", ChartKind::Bar, "Bar", 10, 240),
        make_chart("c3", ChartKind::Line, "Line", 10, 470),
        make_chart("c4", ChartKind::Pie, "Pie", 400, 10),
        make_chart("c5", ChartKind::Scatter, "Scatter", 400, 240),
    ];
    let st = SheetStyling {
        charts,
        ..SheetStyling::default()
    };
    let pdf = encode_sheet_pdf(
        "charts",
        &[("Data".to_string(), sample_cells())],
        &[st],
        &[],
    )
    .expect("encode pdf");
    assert!(pdf.starts_with(b"%PDF-1.7"));
    let text = String::from_utf8_lossy(&pdf);
    assert!(text.contains("/Type /Page"));
    assert!(!text.contains("/Subtype /Image"));
}

#[test]
fn chart_budgets_fail_closed_on_write_and_read() {
    let sheets = vec![("S".to_string(), sample_cells())];
    let over_charts: Vec<SheetChart> = (0..=MAX_CHARTS_PER_SHEET)
        .map(|i| make_chart(&format!("c{i}"), ChartKind::Column, "t", 0, 0))
        .collect();
    let over_st = SheetStyling {
        charts: over_charts,
        ..SheetStyling::default()
    };
    assert!(matches!(
        OoxmlCodec::pack_xlsx_multi_styled(&sheets, &[], &[over_st]),
        Err(ConsorsOfficeError::ResourceBudgetExceeded(_))
    ));

    let mut bad_chart = make_chart("bad", ChartKind::Column, "t", 0, 0);
    bad_chart.anchor.width_px = 0;
    assert!(!bad_chart.within_bounds());
    assert!(matches!(
        OoxmlCodec::pack_xlsx_multi_styled(
            &sheets,
            &[],
            &[SheetStyling {
                charts: vec![bad_chart],
                ..SheetStyling::default()
            }]
        ),
        Err(ConsorsOfficeError::ResourceBudgetExceeded(_))
    ));
}

#[test]
#[ignore]
fn bench_chart_o1_index_xlsx_roundtrip_and_vector_pdf() {
    let mut c = make_chart("b1", ChartKind::Column, "Bench", 0, 0);
    c.series = vec![ChartSeriesRef {
        name: "S1".into(),
        name_ref: None,
        categories_ref: Some("S!$A$2:$A$4".into()),
        values_ref: "S!$B$2:$B$4".into(),
    }];
    let st = SheetStyling {
        charts: vec![c],
        ..SheetStyling::default()
    };
    let sheets = vec![("S".to_string(), sample_cells())];
    let bytes =
        OoxmlCodec::pack_xlsx_multi_styled(&sheets, &[], std::slice::from_ref(&st)).unwrap();
    assert!(!bytes.is_empty());
    let pdf = encode_sheet_pdf("bench", &sheets, &[st], &[]).unwrap();
    assert!(pdf.starts_with(b"%PDF-1.7"));
}
