//! ODS & XLSX row height budget enforcement and default height handling via `xlsx6` (PD-300, PD-957).

use consorsoffice_formats::{
    OdfCodec, OoxmlCodec, RowHeight, SheetStyling, ZipArchiveCodec, MAX_ROW_HEIGHTS,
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
fn rows_with_the_default_height_do_not_use_up_the_budget_before_a_row_of_its_own_height() {
    let xml = concat!(
        r#"<?xml version="1.0" encoding="UTF-8"?>"#,
        r#"<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" office:version="1.3">"#,
        r#"<office:automatic-styles><style:style style:name="ro1" style:family="table-row"><style:table-row-properties style:row-height="15pt"/></style:style><style:style style:name="ro2" style:family="table-row"><style:table-row-properties style:row-height="30pt"/></style:style></office:automatic-styles>"#,
        r#"<office:body><office:spreadsheet><table:table table:name="S"><table:table-row table:style-name="ro1" table:number-rows-repeated="50000"><table:table-cell/></table:table-row><table:table-row table:style-name="ro2"><table:table-cell office:value-type="string"><text:p>hi</text:p></table:table-cell></table:table-row></table:table></office:spreadsheet></office:body></office:document-content>"#,
    );
    let (_, back) = OdfCodec::unpack_ods_with_styling(&pack_raw_ods(xml)).unwrap();
    assert!(back[0].1.row_heights.len() <= MAX_ROW_HEIGHTS);
}

#[test]
fn a_height_between_two_default_stretches_keeps_each_row_it_names() {
    let mut st = SheetStyling::default();
    st.row_heights
        .insert(2, RowHeight::from_points(28.0, true).unwrap());
    st.row_heights
        .insert(5, RowHeight::from_points(36.0, true).unwrap());
    let bytes = OdfCodec::pack_ods_multi_styled(
        &[("S".into(), vec![(2, 0, "a".into()), (5, 0, "b".into())])],
        &[st],
    )
    .unwrap();
    let (_, back) = OdfCodec::unpack_ods_with_styling(&bytes).unwrap();
    assert!((f64::from(back[0].1.row_heights[&2].centipt) / 100.0 - 28.0).abs() < 1.0);
    assert!((f64::from(back[0].1.row_heights[&5].centipt) / 100.0 - 36.0).abs() < 1.0);
}

#[test]
fn hostile_alternating_heights_stay_inside_the_budget() {
    let rows = concat!(
        r#"<table:table-row table:style-name="ro1"><table:table-cell/></table:table-row>"#,
        r#"<table:table-row table:style-name="ro2"><table:table-cell/></table:table-row>"#,
    )
    .repeat(1_000);
    let xml = format!(
        concat!(
            r#"<?xml version="1.0" encoding="UTF-8"?>"#,
            r#"<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" office:version="1.3">"#,
            r#"<office:automatic-styles><style:style style:name="ro1" style:family="table-row"><style:table-row-properties style:row-height="18pt"/></style:style><style:style style:name="ro2" style:family="table-row"><style:table-row-properties style:row-height="24pt"/></style:style></office:automatic-styles>"#,
            r#"<office:body><office:spreadsheet><table:table table:name="S">{}</table:table></office:spreadsheet></office:body></office:document-content>"#,
        ),
        rows
    );
    let (_, back) = OdfCodec::unpack_ods_with_styling(&pack_raw_ods(&xml)).unwrap();
    assert!(back[0].1.row_heights.len() <= MAX_ROW_HEIGHTS);
}

#[test]
fn rows_of_one_height_without_a_default_still_stop_at_the_budget() {
    let xml = concat!(
        r#"<?xml version="1.0" encoding="UTF-8"?>"#,
        r#"<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" office:version="1.3">"#,
        r#"<office:automatic-styles><style:style style:name="ro1" style:family="table-row"><style:table-row-properties style:row-height="22pt"/></style:style></office:automatic-styles>"#,
        r#"<office:body><office:spreadsheet><table:table table:name="S"><table:table-row table:style-name="ro1" table:number-rows-repeated="200000"><table:table-cell/></table:table-row></table:table></office:spreadsheet></office:body></office:document-content>"#,
    );
    let (_, back) = OdfCodec::unpack_ods_with_styling(&pack_raw_ods(xml)).unwrap();
    assert!(back[0].1.row_heights.len() <= MAX_ROW_HEIGHTS);
}

#[test]
fn a_default_that_follows_the_font_is_not_written_to_ods() {
    let st = SheetStyling {
        default_row_height: RowHeight::from_points(15.0, false),
        ..SheetStyling::default()
    };
    let bytes =
        OdfCodec::pack_ods_multi_styled(&[("S".into(), vec![(0, 0, "1".into())])], &[st]).unwrap();
    let (sheets, _) = OdfCodec::unpack_ods_with_styling(&bytes).unwrap();
    assert_eq!(sheets[0].1[0].2, "1");
}

#[test]
fn a_default_a_user_set_is_still_written_to_ods() {
    let st = SheetStyling {
        default_row_height: RowHeight::from_points(24.0, true),
        ..SheetStyling::default()
    };
    let bytes =
        OdfCodec::pack_ods_multi_styled(&[("S".into(), vec![(0, 0, "1".into())])], &[st]).unwrap();
    let (sheets, _) = OdfCodec::unpack_ods_with_styling(&bytes).unwrap();
    assert_eq!(sheets[0].1[0].2, "1");
}

#[test]
fn an_xlsx_round_trip_keeps_a_default_that_follows_the_font() {
    let st = SheetStyling {
        default_row_height: RowHeight::from_points(18.0, false),
        ..SheetStyling::default()
    };
    let bytes =
        OoxmlCodec::pack_xlsx_multi_styled(&[("S".into(), vec![(0, 0, "1".into())])], &[], &[st])
            .unwrap();
    let (_, back) = OoxmlCodec::unpack_xlsx_with_styling(&bytes).unwrap();
    assert_eq!(back[0].1.default_row_height.map(|r| r.centipt), Some(1800));
}
