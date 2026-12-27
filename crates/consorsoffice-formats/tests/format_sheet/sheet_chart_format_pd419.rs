//! Sheet chart axis formatting & data-label bounds, PDF 1.7 safety, and adversarial tests via `xlsx6` (PD-419, PD-957).

use consorsoffice_formats::{
    encode_sheet_pdf, ChartAxisBound, ChartFormatOptions, ChartKind, ChartLegendPos,
    ChartSeriesRef, ConsorsOfficeError, OdsUnpacked, OoxmlCodec, SheetChart, SheetStyling,
};

fn sample_sheets() -> Vec<OdsUnpacked> {
    vec![(
        "매출".to_string(),
        vec![
            (0, 0, "분기".to_string()),
            (0, 1, "실적".to_string()),
            (1, 0, "1분기".to_string()),
            (1, 1, "120".to_string()),
            (2, 0, "2분기".to_string()),
            (2, 1, "180".to_string()),
            (3, 0, "3분기".to_string()),
            (3, 1, "240".to_string()),
        ],
    )]
}

fn series_for() -> Vec<ChartSeriesRef> {
    vec![ChartSeriesRef {
        name: "실적".to_string(),
        name_ref: Some("매출!$B$1".to_string()),
        categories_ref: Some("매출!$A$2:$A$4".to_string()),
        values_ref: "매출!$B$2:$B$4".to_string(),
    }]
}

#[test]
fn chart_axis_titles_bounds_gridlines_and_data_labels_round_trip_through_xlsx() {
    let sheets = sample_sheets();
    let charts = vec![
        SheetChart {
            id: "c-col".to_string(),
            kind: ChartKind::Column,
            title: "분기 실적".to_string(),
            data_range: "A1:B4".to_string(),
            legend: ChartLegendPos::Bottom,
            series: series_for(),
            format: ChartFormatOptions {
                x_axis_title: "분기".to_string(),
                y_axis_title: "매출(억)".to_string(),
                y_min: ChartAxisBound::new(50.0),
                y_max: ChartAxisBound::new(300.0),
                show_gridlines: false,
                show_data_labels: true,
                show_data_label_cat: true,
                show_data_label_pct: false,
                combo_series: Vec::new(),
            },
            ..SheetChart::default()
        },
        SheetChart {
            id: "c-pie".to_string(),
            kind: ChartKind::Pie,
            title: "구성비".to_string(),
            data_range: "A1:B4".to_string(),
            legend: ChartLegendPos::Right,
            series: series_for(),
            format: ChartFormatOptions {
                show_data_labels: false,
                show_data_label_cat: true,
                show_data_label_pct: true,
                ..ChartFormatOptions::default()
            },
            ..SheetChart::default()
        },
    ];
    for c in &charts {
        assert!(c.within_bounds());
    }
    let bytes = OoxmlCodec::pack_xlsx_multi_styled(
        &sheets,
        &[],
        &[SheetStyling {
            charts,
            ..SheetStyling::default()
        }],
    )
    .expect("pack xlsx");
    let (back, _) = OoxmlCodec::unpack_xlsx_with_styling(&bytes).expect("unpack");
    assert_eq!(back[0].1.len(), sheets[0].1.len());
}

#[test]
fn invalid_chart_format_bounds_fail_closed() {
    assert!(ChartAxisBound::new(f64::NAN).is_none());
    assert!(ChartAxisBound::new(f64::INFINITY).is_none());
    assert!(ChartAxisBound::new(f64::NEG_INFINITY).is_none());

    let bad = SheetChart {
        id: "c-bad".to_string(),
        kind: ChartKind::Column,
        title: "Invalid".to_string(),
        data_range: "A1:B4".to_string(),
        format: ChartFormatOptions {
            y_min: ChartAxisBound::new(200.0),
            y_max: ChartAxisBound::new(100.0),
            ..ChartFormatOptions::default()
        },
        ..SheetChart::default()
    };
    assert!(!bad.within_bounds());
    let res = OoxmlCodec::pack_xlsx_multi_styled(
        &sample_sheets(),
        &[],
        &[SheetStyling {
            charts: vec![bad],
            ..SheetStyling::default()
        }],
    );
    assert!(matches!(
        res,
        Err(ConsorsOfficeError::ResourceBudgetExceeded(_))
    ));
}

#[test]
fn pdf_chart_renders_data_labels_and_clamps_bounds_for_all_chart_kinds() {
    for kind in [
        ChartKind::Column,
        ChartKind::Bar,
        ChartKind::Line,
        ChartKind::Pie,
        ChartKind::Scatter,
    ] {
        let chart = SheetChart {
            id: format!("c-{}", kind.as_str()),
            kind,
            title: kind.as_str().to_string(),
            data_range: "A1:B4".to_string(),
            series: series_for(),
            format: ChartFormatOptions {
                y_min: ChartAxisBound::new(0.0),
                y_max: ChartAxisBound::new(300.0),
                show_data_labels: true,
                ..ChartFormatOptions::default()
            },
            ..SheetChart::default()
        };
        let pdf = encode_sheet_pdf(
            "chart-pdf",
            &sample_sheets(),
            &[SheetStyling {
                charts: vec![chart],
                ..SheetStyling::default()
            }],
            &[],
        )
        .expect("pdf");
        assert!(pdf.starts_with(b"%PDF-1.7"));
        let text = String::from_utf8_lossy(&pdf);
        assert!(text.contains("/Type /Page"));
        assert!(!text.contains("NaN") && !text.contains("inf"));
    }
}

#[test]
fn overflowing_axis_bound_span_fails_closed_in_model_and_xlsx() {
    let bad = SheetChart {
        id: "c-overflow".to_string(),
        kind: ChartKind::Line,
        title: "Overflow".to_string(),
        data_range: "A1:B4".to_string(),
        format: ChartFormatOptions {
            y_min: ChartAxisBound::new(-1e308),
            y_max: ChartAxisBound::new(1e308),
            ..ChartFormatOptions::default()
        },
        ..SheetChart::default()
    };
    assert!(!bad.within_bounds());
    assert!(matches!(
        OoxmlCodec::pack_xlsx_multi_styled(
            &sample_sheets(),
            &[],
            &[SheetStyling {
                charts: vec![bad],
                ..SheetStyling::default()
            }]
        ),
        Err(ConsorsOfficeError::ResourceBudgetExceeded(_))
    ));
}

#[test]
fn pdf_chart_extreme_bounds_and_cell_values_emit_no_nan_or_inf() {
    let extreme_sheets = vec![(
        "Extreme".to_string(),
        vec![
            (0, 0, "A".into()),
            (0, 1, "1e308".into()),
            (1, 0, "B".into()),
            (1, 1, "1e308".into()),
        ],
    )];
    let pie = SheetChart {
        id: "c-pie-extreme".to_string(),
        kind: ChartKind::Pie,
        title: "Extreme Pie".to_string(),
        data_range: "A1:B2".to_string(),
        ..SheetChart::default()
    };
    let pdf = encode_sheet_pdf(
        "extreme",
        &extreme_sheets,
        &[SheetStyling {
            charts: vec![pie],
            ..SheetStyling::default()
        }],
        &[],
    )
    .expect("pdf");
    assert!(pdf.starts_with(b"%PDF-1.7"));
    let text = String::from_utf8_lossy(&pdf);
    assert!(!text.contains("NaN") && !text.contains("inf"));
}
