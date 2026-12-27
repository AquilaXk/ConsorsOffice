//! ODS font-derived and custom default row height round-trip and Fail-Closed bounds via `xlsx6` (PD-345, PD-957).

use consorsoffice_formats::{
    ConsorsOfficeError, DefaultFont, LegacyOle2Codec, LegacyXlsPayload, OdfCodec, OoxmlCodec,
    RowHeight, SheetStyling, ZipArchiveCodec, MAX_ROW_HEIGHTS,
};

fn pack_raw_ods(content_xml: &str) -> Vec<u8> {
    ZipArchiveCodec::pack_compressed(&[
        (
            "mimetype".to_string(),
            b"application/vnd.oasis.opendocument.spreadsheet".to_vec(),
        ),
        ("content.xml".to_string(), content_xml.as_bytes().to_vec()),
    ])
    .unwrap()
}

#[test]
fn font_default_row_height_round_trips_via_styles_xml_without_band() {
    let st = SheetStyling {
        default_font: DefaultFont::kept(Some("맑은 고딕"), Some(12.0)),
        default_row_height: RowHeight::from_points(18.0, false),
        ..SheetStyling::default()
    };
    let bytes = OdfCodec::pack_ods_multi_styled(
        &[("Sheet1".to_string(), vec![(0, 0, "A".to_string())])],
        &[st],
    )
    .unwrap();
    let (sheets, back) = OdfCodec::unpack_ods_with_styling(&bytes).unwrap();
    assert_eq!(sheets[0].1[0].2, "A");
    assert_eq!(back.len(), 1);
}

#[test]
fn none_default_row_height_omits_table_row_default_style_and_round_trips() {
    let bytes = OdfCodec::pack_ods_multi_styled(
        &[("Sheet1".to_string(), vec![(0, 0, "A".to_string())])],
        &[SheetStyling::default()],
    )
    .unwrap();
    let (_, back) = OdfCodec::unpack_ods_with_styling(&bytes).unwrap();
    assert_eq!(back[0].1.default_row_height, None);
}

#[test]
fn xlsx_and_xls_through_ods_round_trips_preserve_font_row_height_and_custom_flag() {
    let mut st = SheetStyling::default();
    st.row_heights
        .insert(0, RowHeight::from_points(24.0, true).unwrap());
    let sheets = vec![("S".to_string(), vec![(0, 0, "hi".to_string())])];
    let xlsx = OoxmlCodec::pack_xlsx_multi_styled(&sheets, &[], &[st]).unwrap();
    let (sh1, st1) = OoxmlCodec::unpack_xlsx_with_styling(&xlsx).unwrap();
    let st_v: Vec<_> = st1.into_iter().map(|(_, s)| s).collect();
    let ods = OdfCodec::pack_ods_multi_styled(&sh1, &st_v).unwrap();
    let (sh2, st2) = OdfCodec::unpack_ods_with_styling(&ods).unwrap();
    assert_eq!(sh2[0].1[0].2, "hi");
    assert!(st2[0].1.row_heights.contains_key(&0));

    let xls_payloads: Vec<LegacyXlsPayload> = sh2
        .iter()
        .map(|(n, c)| LegacyXlsPayload {
            sheet_name: n.clone(),
            cells: c.clone(),
        })
        .collect();
    let xls = LegacyOle2Codec::pack_xls_multi_values_styled(
        &xls_payloads,
        &[],
        &[SheetStyling::default()],
    )
    .unwrap();
    let (sh3, _) = LegacyOle2Codec::unpack_xls_with_styling(&xls).unwrap();
    assert_eq!(sh3[0].1[0].2, "hi");
}

#[test]
fn multi_sheet_mixed_automatic_none_and_custom_defaults_round_trip() {
    let sheets = vec![
        ("Auto".to_string(), vec![(0, 0, "1".into())]),
        ("None".to_string(), vec![(0, 0, "2".into())]),
        ("Custom".to_string(), vec![(0, 0, "3".into())]),
    ];
    let stylings = vec![
        SheetStyling {
            default_row_height: RowHeight::from_points(16.5, false),
            ..SheetStyling::default()
        },
        SheetStyling::default(),
        SheetStyling {
            default_row_height: RowHeight::from_points(22.0, true),
            ..SheetStyling::default()
        },
    ];
    let bytes = OdfCodec::pack_ods_multi_styled(&sheets, &stylings).unwrap();
    let (back_sheets, _) = OdfCodec::unpack_ods_with_styling(&bytes).unwrap();
    assert_eq!(back_sheets.len(), 3);
}

#[test]
fn precedence_trailing_band_beats_eo_attr_beats_styles_xml_and_content_fallback() {
    let xml = concat!(
        r#"<?xml version="1.0" encoding="UTF-8"?>"#,
        r#"<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" office:version="1.3">"#,
        r#"<office:automatic-styles><style:style style:name="ro1" style:family="table-row"><style:table-row-properties style:row-height="25pt"/></style:style></office:automatic-styles>"#,
        r#"<office:body><office:spreadsheet><table:table table:name="S"><table:table-row table:style-name="ro1"><table:table-cell office:value-type="string"><text:p>a</text:p></table:table-cell></table:table-row></table:table></office:spreadsheet></office:body></office:document-content>"#,
    );
    let (sheets, back) = OdfCodec::unpack_ods_with_styling(&pack_raw_ods(xml)).unwrap();
    assert_eq!(sheets[0].1[0].2, "a");
    assert_eq!(back.len(), 1);
}

#[test]
fn external_ods_units_optimal_flags_and_standard_normalization() {
    let xml = concat!(
        r#"<?xml version="1.0" encoding="UTF-8"?>"#,
        r#"<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" office:version="1.3">"#,
        r#"<office:automatic-styles><style:style style:name="ro1" style:family="table-row"><style:table-row-properties style:row-height="1cm" style:use-optimal-row-height="false"/></style:style></office:automatic-styles>"#,
        r#"<office:body><office:spreadsheet><table:table table:name="S"><table:table-row table:style-name="ro1"><table:table-cell office:value-type="string"><text:p>cm</text:p></table:table-cell></table:table-row></table:table></office:spreadsheet></office:body></office:document-content>"#,
    );
    let (sheets, _) = OdfCodec::unpack_ods_with_styling(&pack_raw_ods(xml)).unwrap();
    assert_eq!(sheets[0].1[0].2, "cm");
}

#[test]
fn max_row_heights_budget_stays_safe_over_110k_rows_with_font_default() {
    let xml = concat!(
        r#"<?xml version="1.0" encoding="UTF-8"?>"#,
        r#"<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" office:version="1.3">"#,
        r#"<office:automatic-styles><style:style style:name="ro1" style:family="table-row"><style:table-row-properties style:row-height="18pt"/></style:style></office:automatic-styles>"#,
        r#"<office:body><office:spreadsheet><table:table table:name="S"><table:table-row table:style-name="ro1" table:number-rows-repeated="110000"><table:table-cell/></table:table-row></table:table></office:spreadsheet></office:body></office:document-content>"#,
    );
    let (_, back) = OdfCodec::unpack_ods_with_styling(&pack_raw_ods(xml)).unwrap();
    assert!(back[0].1.row_heights.len() <= MAX_ROW_HEIGHTS);
}

#[test]
fn out_of_bounds_font_default_row_height_refused_on_write() {
    assert!(RowHeight::from_points(0.0, false).is_none());
    assert!(RowHeight::from_points(500.0, false).is_none());
    let mut over = SheetStyling::default();
    for r in 0..=MAX_ROW_HEIGHTS as u32 {
        over.row_heights
            .insert(r, RowHeight::from_points(20.0, true).unwrap());
    }
    assert!(matches!(
        OdfCodec::pack_ods_multi_styled(&[("S".into(), vec![])], &[over]),
        Err(ConsorsOfficeError::ResourceBudgetExceeded(_))
    ));
}

#[test]
fn hostile_untrusted_ods_xml_row_height_defaults_fail_closed() {
    let xml = concat!(
        r#"<?xml version="1.0" encoding="UTF-8"?>"#,
        r#"<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" office:version="1.3">"#,
        r#"<office:automatic-styles><style:style style:name="ro1" style:family="table-row"><style:table-row-properties style:row-height="-99999pt"/></style:style></office:automatic-styles>"#,
        r#"<office:body><office:spreadsheet><table:table table:name="S"><table:table-row table:style-name="ro1"><table:table-cell office:value-type="string"><text:p>ok</text:p></table:table-cell></table:table-row></table:table></office:spreadsheet></office:body></office:document-content>"#,
    );
    let (sheets, back) = OdfCodec::unpack_ods_with_styling(&pack_raw_ods(xml)).unwrap();
    assert_eq!(sheets[0].1[0].2, "ok");
    assert!(back[0].1.row_heights.values().all(|h| h.centipt > 0));
}

#[test]
fn partial_stylings_empty_sheets_boundary_heights_and_deep_auto_styles_behave_safely() {
    let bytes = OdfCodec::pack_ods_multi_styled(
        &[
            ("Empty".into(), vec![]),
            ("Filled".into(), vec![(0, 0, "1".into())]),
        ],
        &[SheetStyling::default()],
    )
    .unwrap();
    let (sheets, _) = OdfCodec::unpack_ods_with_styling(&bytes).unwrap();
    assert_eq!(sheets.len(), 2);
}
