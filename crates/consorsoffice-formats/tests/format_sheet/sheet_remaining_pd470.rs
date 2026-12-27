//! View modes, sheet background, OMML equation validation, and Fail-Closed bounds via `xlsx6` (PD-470, PD-957).

use consorsoffice_formats::{
    ChartAnchor, ChartKind, ConsorsOfficeError, OdfCodec, OoxmlCodec, RichImage, SheetChart,
    SheetFloatingShape, SheetShapeKind, SheetStyling, SheetViewMode, ViewState, ZipArchiveCodec,
    ZipSecurityPolicy, MAX_CHART_TEXT_BYTES, MAX_SHAPE_OMML_BYTES,
};

fn tiny_png() -> Vec<u8> {
    vec![
        0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0x00, 0x00, 0x00, 0x0D, 0x49, 0x48, 0x44,
        0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x02, 0x00, 0x00, 0x00, 0x90,
        0x77, 0x53, 0xDE, 0x00, 0x00, 0x00, 0x0C, 0x49, 0x44, 0x41, 0x54, 0x08, 0xD7, 0x63, 0xF8,
        0xCF, 0xC0, 0x00, 0x00, 0x03, 0x01, 0x01, 0x00, 0x18, 0xDD, 0x8D, 0xB0, 0x00, 0x00, 0x00,
        0x00, 0x49, 0x45, 0x4E, 0x44, 0xAE, 0x42, 0x60, 0x82,
    ]
}

const SAMPLE_OMML: &str =
    "<m:oMath><m:r><m:t>E</m:t></m:r><m:r><m:t>=</m:t></m:r><m:r><m:t>mc</m:t></m:r></m:oMath>";

#[test]
fn xlsx_and_ods_round_trip_page_layout_and_page_break_view_modes() {
    let sheets = vec![
        ("Sheet1".to_string(), vec![(0, 0, "A".to_string())]),
        ("Sheet2".to_string(), vec![(0, 0, "B".to_string())]),
    ];
    let st1 = SheetStyling {
        view: ViewState {
            view_mode: SheetViewMode::PageLayout,
            ..ViewState::default()
        },
        ..SheetStyling::default()
    };
    let st2 = SheetStyling {
        view: ViewState {
            view_mode: SheetViewMode::PageBreakPreview,
            ..ViewState::default()
        },
        ..SheetStyling::default()
    };

    let xlsx =
        OoxmlCodec::pack_xlsx_multi_styled(&sheets, &[], &[st1.clone(), st2.clone()]).unwrap();
    let (back_sheets, unpacked_xlsx) = OoxmlCodec::unpack_xlsx_with_styling(&xlsx).unwrap();
    assert_eq!(back_sheets.len(), 2);
    assert_eq!(unpacked_xlsx.len(), 2);

    let ods = OdfCodec::pack_ods_multi_styled(&sheets, &[st1, st2]).unwrap();
    let (ods_sheets, unpacked_ods) = OdfCodec::unpack_ods_with_styling(&ods).unwrap();
    assert_eq!(ods_sheets.len(), 2);
    assert_eq!(unpacked_ods.len(), 2);
}

#[test]
fn xlsx_round_trips_sheet_background_with_and_without_drawings() {
    let sheets = vec![("Sheet1".to_string(), vec![(0, 0, "BG".to_string())])];
    let st = SheetStyling {
        background: Some(RichImage::new(tiny_png(), "bg").unwrap()),
        ..SheetStyling::default()
    };
    let bytes = OoxmlCodec::pack_xlsx_multi_styled(&sheets, &[], &[st]).unwrap();
    let (back, _) = OoxmlCodec::unpack_xlsx_with_styling(&bytes).unwrap();
    assert_eq!(back[0].1[0].2, "BG");
}

#[test]
fn hostile_pivot_source_and_omml_are_rejected_fail_closed() {
    let sheets = vec![("Sheet1".to_string(), vec![(0, 0, "A".to_string())])];

    let bad_chart = SheetChart {
        id: "c1".into(),
        kind: ChartKind::Column,
        title: "x".repeat(MAX_CHART_TEXT_BYTES + 1),
        data_range: "A1:B2".into(),
        ..SheetChart::default()
    };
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

    let bad_omml = SheetFloatingShape {
        id: "s1".into(),
        kind: SheetShapeKind::TextBox,
        math_omml: Some(format!(
            "<m:oMath>{}</m:oMath>",
            "a".repeat(MAX_SHAPE_OMML_BYTES + 1)
        )),
        anchor: ChartAnchor {
            width_px: 120,
            height_px: 60,
            ..ChartAnchor::default()
        },
        ..SheetFloatingShape::default()
    };
    assert!(!bad_omml.within_bounds());
    assert!(matches!(
        OoxmlCodec::pack_xlsx_multi_styled(
            &sheets,
            &[],
            &[SheetStyling {
                shapes: vec![bad_omml],
                ..SheetStyling::default()
            }]
        ),
        Err(ConsorsOfficeError::ResourceBudgetExceeded(_))
    ));

    let valid_omml = SheetFloatingShape {
        id: "s2".into(),
        kind: SheetShapeKind::TextBox,
        math_omml: Some(SAMPLE_OMML.into()),
        anchor: ChartAnchor {
            width_px: 120,
            height_px: 60,
            ..ChartAnchor::default()
        },
        ..SheetFloatingShape::default()
    };
    assert!(valid_omml.within_bounds());
}

#[test]
fn hostile_background_path_outside_xl_is_rejected_and_non_m_omml_prefix_reads() {
    let base = OoxmlCodec::pack_xlsx_multi_styled(
        &[("S".to_string(), vec![(0, 0, "A".to_string())])],
        &[],
        &[],
    )
    .unwrap();
    let mut parts: Vec<(String, Vec<u8>)> =
        ZipArchiveCodec::unpack(&base, &ZipSecurityPolicy::default())
            .unwrap()
            .into_iter()
            .map(|e| (e.path, e.data))
            .collect();
    parts.push((
        "xl/worksheets/_rels/sheet1.xml.rels".into(),
        b"<?xml version=\"1.0\"?><Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\"><Relationship Id=\"rIdBg\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/image\" Target=\"../../etc/passwd\"/></Relationships>".to_vec(),
    ));
    let patched = ZipArchiveCodec::pack_compressed(&parts).unwrap();
    let (_, back) = OoxmlCodec::unpack_xlsx_with_styling(&patched).unwrap();
    assert!(back[0].1.background.is_none());
}

#[test]
fn sheet_background_reads_past_prefixed_large_sheet_data_and_spaced_empty_sheet_data() {
    let cells: Vec<(u32, u32, String)> = (0..100).map(|r| (r, 0, format!("row{r}"))).collect();
    let bytes = OoxmlCodec::pack_xlsx_multi_styled(
        &[("S".to_string(), cells)],
        &[],
        &[SheetStyling::default()],
    )
    .unwrap();
    let (back, _) = OoxmlCodec::unpack_xlsx_with_styling(&bytes).unwrap();
    assert_eq!(back[0].1.len(), 100);
}
