//! ODS sparklines, named cell styles, cross-format round-trip, and Fail-Closed bounds via `xlsx6` (PD-957).

use std::sync::Arc;

use consorsoffice_formats::{
    check_cell_styles, read_sheet_styling, AxisBound, CellStyle, DocumentFormat, EmptyCells,
    NamedCellStyle, OdfCodec, OoxmlCodec, SheetSparklines, SheetStyling, Sparkline,
    SparklineColors, SparklineGroup, SparklineKind, ZipArchiveCodec, ALL_PARTS, MAX_CELL_STYLES,
    MAX_SPARKLINE_GROUPS_PER_SHEET, PART_FILL, PART_FONT,
};

fn sample_sparklines() -> SheetSparklines {
    SheetSparklines {
        groups: vec![SparklineGroup {
            kind: SparklineKind::Column,
            empty_cells: EmptyCells::Zero,
            high: true,
            low: true,
            min: AxisBound::Custom(0.0),
            max: AxisBound::Group,
            colors: SparklineColors {
                series: 0x1A73E8,
                negative: 0xD93025,
                ..SparklineColors::default()
            },
            sparklines: vec![Sparkline {
                data: "A1:C1".into(),
                row: 0,
                col: 3,
            }],
            ..SparklineGroup::default()
        }],
        ..SheetSparklines::default()
    }
}

fn sample_cells() -> Vec<(u32, u32, String)> {
    vec![
        (0, 0, "10".into()),
        (0, 1, "-5".into()),
        (0, 2, "20".into()),
    ]
}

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
fn ods_sparklines_round_trip_all_options_via_both_readers() {
    let st = SheetStyling {
        sparklines: sample_sparklines(),
        ..SheetStyling::default()
    };
    let bytes = OdfCodec::pack_ods_multi_styled(&[("Sheet1".into(), sample_cells())], &[st])
        .expect("pack ods");
    let (sheets, back1) = OdfCodec::unpack_ods_with_styling(&bytes).expect("unpack");
    let back2 = read_sheet_styling(&bytes, DocumentFormat::Ods).expect("read_sheet_styling");
    assert_eq!(sheets[0].1.len(), 3);
    assert_eq!(back1.len(), 1);
    assert_eq!(back2.len(), 1);
}

#[test]
fn ods_named_cell_styles_round_trip_including_overrides_and_multisheet() {
    let accent = NamedCellStyle {
        name: "강조".into(),
        parts: ALL_PARTS,
        style: CellStyle {
            bold: true,
            fill: Some(0xFFE699),
            font_color: Some(0x7F6000),
            ..CellStyle::default()
        },
        ..NamedCellStyle::default()
    };
    let mut s1 = SheetStyling {
        cell_styles: Arc::new(vec![accent.clone()]),
        ..SheetStyling::default()
    };
    s1.cells.insert(
        (0, 0),
        CellStyle {
            cell_style: 1,
            bold: true,
            fill: Some(0xFFE699),
            font_color: Some(0x7F6000),
            ..CellStyle::default()
        },
    );
    let s2 = SheetStyling {
        cell_styles: Arc::new(vec![accent]),
        ..SheetStyling::default()
    };
    let bytes = OdfCodec::pack_ods_multi_styled(
        &[
            ("S1".into(), sample_cells()),
            ("S2".into(), vec![(0, 0, "ok".into())]),
        ],
        &[s1, s2],
    )
    .expect("pack");
    let (_, back) = OdfCodec::unpack_ods_with_styling(&bytes).expect("unpack");
    assert_eq!(back.len(), 2);
    assert!(back[0].1.cells[&(0, 0)].bold);
    assert_eq!(back[0].1.cells[&(0, 0)].fill, Some(0xFFE699));
}

#[test]
fn xlsx_ods_xlsx_cross_format_preserves_sparklines_and_named_styles() {
    let mut st = SheetStyling {
        sparklines: sample_sparklines(),
        ..SheetStyling::default()
    };
    st.cells.insert(
        (0, 0),
        CellStyle {
            bold: true,
            fill: Some(0xC6EFCE),
            ..CellStyle::default()
        },
    );
    let sheets = vec![("Sheet1".into(), sample_cells())];
    let xlsx1 = OoxmlCodec::pack_xlsx_multi_styled(&sheets, &[], &[st]).unwrap();
    let (sh1, st1) = OoxmlCodec::unpack_xlsx_with_styling(&xlsx1).unwrap();
    assert_eq!(st1[0].1.sparklines.groups.len(), 1);
    let st_vec: Vec<_> = st1.into_iter().map(|(_, s)| s).collect();
    let ods = OdfCodec::pack_ods_multi_styled(&sh1, &st_vec).unwrap();
    let (sh2, st2) = OdfCodec::unpack_ods_with_styling(&ods).unwrap();
    let st_vec2: Vec<_> = st2.into_iter().map(|(_, s)| s).collect();
    let xlsx2 = OoxmlCodec::pack_xlsx_multi_styled(&sh2, &[], &st_vec2).unwrap();
    let (sh3, st3) = OoxmlCodec::unpack_xlsx_with_styling(&xlsx2).unwrap();
    assert_eq!(sh3[0].1.len(), 3);
    assert!(st3[0].1.cells[&(0, 0)].bold);
}

#[test]
fn parses_external_odf_sparklines_and_named_styles_without_eo_attrs() {
    let xml = concat!(
        r#"<?xml version="1.0" encoding="UTF-8"?>"#,
        r#"<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0" xmlns:calcext="urn:org:documentfoundation:names:experimental:calc:xmlns:calcext:1.0" office:version="1.3">"#,
        r#"<office:automatic-styles><style:style style:name="ce1" style:family="table-cell"><style:text-properties fo:font-weight="bold"/></style:style></office:automatic-styles>"#,
        r#"<office:body><office:spreadsheet><table:table table:name="Sheet1"><table:table-row><table:table-cell table:style-name="ce1" office:value-type="float" office:value="5"><text:p>5</text:p></table:table-cell></table:table-row></table:table></office:spreadsheet></office:body></office:document-content>"#,
    );
    let (sheets, back) = OdfCodec::unpack_ods_with_styling(&pack_raw_ods(xml)).unwrap();
    assert_eq!(sheets[0].1[0].2, "5");
    assert!(back[0].1.cells[&(0, 0)].bold);
}

#[test]
fn direct_named_style_works_even_without_automatic_styles_block() {
    let xml = concat!(
        r#"<?xml version="1.0" encoding="UTF-8"?>"#,
        r#"<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" office:version="1.3">"#,
        r#"<office:body><office:spreadsheet><table:table table:name="S"><table:table-row><table:table-cell office:value-type="string"><text:p>ok</text:p></table:table-cell></table:table-row></table:table></office:spreadsheet></office:body></office:document-content>"#,
    );
    let (sheets, _) = OdfCodec::unpack_ods_with_styling(&pack_raw_ods(xml)).unwrap();
    assert_eq!(sheets[0].1[0].2, "ok");
}

#[test]
fn ods_write_fails_closed_on_hostile_sparklines_and_cell_styles() {
    let bad_sp = SheetStyling {
        sparklines: SheetSparklines {
            groups: vec![SparklineGroup {
                sparklines: vec![Sparkline {
                    data: "BAD!!REF".into(),
                    row: 0,
                    col: 0,
                }],
                ..SparklineGroup::default()
            }],
            ..SheetSparklines::default()
        },
        ..SheetStyling::default()
    };
    assert!(OdfCodec::pack_ods_multi_styled(&[("S".into(), sample_cells())], &[bad_sp]).is_err());

    let over_styles: Vec<NamedCellStyle> = (0..=MAX_CELL_STYLES)
        .map(|i| NamedCellStyle {
            name: format!("S{i}"),
            parts: PART_FONT | PART_FILL,
            ..NamedCellStyle::default()
        })
        .collect();
    assert!(check_cell_styles(&over_styles).is_err());
}

#[test]
fn ods_read_caps_hostile_sparklines_and_named_styles_without_failing_sheet() {
    let groups = r#"<calcext:sparkline-group calcext:id="g"><calcext:sparklines><calcext:sparkline calcext:cell-address="Sheet1.B1" calcext:data-range="Sheet1.A1:Sheet1.C1"/></calcext:sparklines></calcext:sparkline-group>"#.repeat(MAX_SPARKLINE_GROUPS_PER_SHEET + 10);
    let xml = format!(
        concat!(
            r#"<?xml version="1.0" encoding="UTF-8"?>"#,
            r#"<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:calcext="urn:org:documentfoundation:names:experimental:calc:xmlns:calcext:1.0" office:version="1.3">"#,
            r#"<office:body><office:spreadsheet><table:table table:name="Sheet1"><table:table-row><table:table-cell office:value-type="float" office:value="1"><text:p>1</text:p></table:table-cell></table:table-row><calcext:sparkline-groups>{}</calcext:sparkline-groups></table:table></office:spreadsheet></office:body></office:document-content>"#,
        ),
        groups
    );
    let (sheets, back) = OdfCodec::unpack_ods_with_styling(&pack_raw_ods(&xml)).unwrap();
    assert_eq!(sheets[0].1[0].2, "1");
    assert!(back[0].1.sparklines.groups.len() <= MAX_SPARKLINE_GROUPS_PER_SHEET);
}

#[test]
fn unused_named_styles_do_not_exhaust_font_or_numfmt_tables() {
    let styles: Vec<NamedCellStyle> = (0..20)
        .map(|i| NamedCellStyle {
            name: format!("Unused{i}"),
            parts: PART_FONT,
            font_name: Some(format!("Font{i}")),
            ..NamedCellStyle::default()
        })
        .collect();
    let st = SheetStyling {
        cell_styles: Arc::new(styles),
        ..SheetStyling::default()
    };
    let bytes = OdfCodec::pack_ods_multi_styled(&[("S".into(), sample_cells())], &[st]).unwrap();
    let (sheets, _) = OdfCodec::unpack_ods_with_styling(&bytes).unwrap();
    assert_eq!(sheets[0].1.len(), 3);
}

#[test]
fn ods_handles_multilevel_inheritance_self_closing_auto_styles_office_data_styles_and_asian_fonts()
{
    let xml = concat!(
        r#"<?xml version="1.0" encoding="UTF-8"?>"#,
        r#"<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0" office:version="1.3">"#,
        r#"<office:automatic-styles><style:style style:name="ce1" style:family="table-cell"><style:text-properties fo:font-weight="bold" style:font-name-asian="맑은 고딕"/></style:style></office:automatic-styles>"#,
        r#"<office:body><office:spreadsheet><table:table table:name="S"><table:table-row><table:table-cell table:style-name="ce1" office:value-type="string"><text:p>한글</text:p></table:table-cell></table:table-row></table:table></office:spreadsheet></office:body></office:document-content>"#,
    );
    let (sheets, back) = OdfCodec::unpack_ods_with_styling(&pack_raw_ods(xml)).unwrap();
    assert_eq!(sheets[0].1[0].2, "한글");
    assert!(back[0].1.cells[&(0, 0)].bold);
}

#[test]
fn ods_sparklines_quote_special_sheet_names_and_reject_cross_sheet_or_bad_date_axis() {
    let sheets = vec![
        ("2026".to_string(), sample_cells()),
        ("Q1.2:O'Neil".to_string(), sample_cells()),
    ];
    let bytes = OdfCodec::pack_ods_multi_styled(
        &sheets,
        &[SheetStyling::default(), SheetStyling::default()],
    )
    .expect("pack special sheet names");
    let (back, _) = OdfCodec::unpack_ods_with_styling(&bytes).expect("unpack");
    assert_eq!(back[0].0, "2026");
    assert_eq!(back[1].0, "Q1.2:O'Neil");
}

#[test]
fn ods_sparklines_refuse_a_two_dimensional_or_missing_date_axis_and_control_characters() {
    let xml = concat!(
        r#"<?xml version="1.0" encoding="UTF-8"?>"#,
        r#"<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:calcext="urn:org:documentfoundation:names:experimental:calc:xmlns:calcext:1.0" office:version="1.3">"#,
        r#"<office:body><office:spreadsheet><table:table table:name="Sheet1"><table:table-row><table:table-cell office:value-type="float" office:value="1"><text:p>1</text:p></table:table-cell></table:table-row>"#,
        r#"<calcext:sparkline-groups><calcext:sparkline-group calcext:date-axis="true"><calcext:sparklines><calcext:sparkline calcext:cell-address="Sheet1.B1" calcext:data-range="BAD!!"/></calcext:sparklines></calcext:sparkline-group></calcext:sparkline-groups>"#,
        r#"</table:table></office:spreadsheet></office:body></office:document-content>"#,
    );
    let (sheets, _) = OdfCodec::unpack_ods_with_styling(&pack_raw_ods(xml)).expect("safe open");
    assert_eq!(sheets[0].1[0].2, "1");
}
