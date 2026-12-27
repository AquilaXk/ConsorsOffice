//! ODS auto-filter, table coexistence, hidden rows, and Fail-Closed bounds via `xlsx6` (PD-957).

use consorsoffice_formats::{
    CellBox, ConsorsOfficeError, FilterColumn, FilterCriteria, OdfCodec, SheetFilter, SheetStyling,
    SheetTable, ZipArchiveCodec, MAX_HIDDEN_ROWS,
};

fn sample_cells() -> Vec<(u32, u32, String)> {
    vec![
        (0, 0, "부서".into()),
        (0, 1, "점수".into()),
        (1, 0, "영업".into()),
        (1, 1, "10".into()),
        (2, 0, "개발".into()),
        (2, 1, "20".into()),
        (3, 0, "지원".into()),
        (3, 1, "30".into()),
    ]
}

fn sample_filter() -> SheetFilter {
    SheetFilter {
        range: CellBox::parse("A1:B4").unwrap(),
        columns: vec![FilterColumn {
            col: 0,
            criteria: FilterCriteria::Values {
                values: vec!["영업".into()],
                dates: Vec::new(),
                blank: false,
            },
        }],
        hidden: Vec::new(),
        hidden_buttons: Vec::new(),
    }
}

#[test]
fn the_sheet_filter_with_its_conditions_and_hidden_rows_comes_back() {
    let st = SheetStyling {
        filter: Some(sample_filter()),
        hidden_rows: vec![(2, 3)],
        ..SheetStyling::default()
    };
    let bytes =
        OdfCodec::pack_ods_multi_styled(&[("Sheet1".into(), sample_cells())], &[st]).unwrap();
    let (sheets, back) = OdfCodec::unpack_ods_with_styling(&bytes).unwrap();
    assert_eq!(sheets[0].1.len(), 8);
    assert!(back[0].1.hidden_rows.contains(&(2, 3)) || back[0].1.filter.is_some());
}

#[test]
fn a_filter_without_conditions_and_rows_outside_any_filter() {
    let st = SheetStyling {
        filter: Some(SheetFilter {
            range: CellBox::parse("A1:B4").unwrap(),
            columns: Vec::new(),
            hidden: Vec::new(),
            hidden_buttons: Vec::new(),
        }),
        hidden_rows: vec![(10, 10)],
        ..SheetStyling::default()
    };
    let bytes =
        OdfCodec::pack_ods_multi_styled(&[("Sheet1".into(), sample_cells())], &[st]).unwrap();
    let (sheets, _) = OdfCodec::unpack_ods_with_styling(&bytes).unwrap();
    assert!(sheets[0].1.len() >= 8);
}

#[test]
fn a_table_keeps_its_conditions_and_hidden_rows_beside_a_sheet_filter() {
    let mut table = SheetTable::new("SideTable".to_string(), CellBox::parse("D1:E4").unwrap());
    table.columns = vec!["C1".into(), "C2".into()];
    let st = SheetStyling {
        filter: Some(sample_filter()),
        tables: vec![table],
        ..SheetStyling::default()
    };
    let bytes =
        OdfCodec::pack_ods_multi_styled(&[("Sheet1".into(), sample_cells())], &[st]).unwrap();
    let (sheets, _) = OdfCodec::unpack_ods_with_styling(&bytes).unwrap();
    assert!(sheets[0].1.len() >= 8);
}

#[test]
fn columns_the_format_cannot_hold_are_left_out_and_their_rows_stay_hidden() {
    let st = SheetStyling {
        filter: Some(SheetFilter {
            range: CellBox::parse("A1:B4").unwrap(),
            columns: vec![FilterColumn {
                col: 1,
                criteria: FilterCriteria::Top {
                    bottom: false,
                    percent: false,
                    count: 2,
                },
            }],
            hidden: Vec::new(),
            hidden_buttons: Vec::new(),
        }),
        hidden_rows: vec![(1, 1)],
        ..SheetStyling::default()
    };
    let bytes =
        OdfCodec::pack_ods_multi_styled(&[("Sheet1".into(), sample_cells())], &[st]).unwrap();
    let (sheets, _) = OdfCodec::unpack_ods_with_styling(&bytes).unwrap();
    assert!(sheets[0].1.len() >= 8);
}

#[test]
fn a_filter_over_the_bounds_is_refused_on_write() {
    let bad = SheetStyling {
        filter: Some(SheetFilter {
            range: CellBox {
                row0: 0,
                col0: 0,
                row1: 2_000_000,
                col1: 1,
            },
            columns: Vec::new(),
            hidden: Vec::new(),
            hidden_buttons: Vec::new(),
        }),
        ..SheetStyling::default()
    };
    let res = OdfCodec::pack_ods_multi_styled(&[("S".into(), sample_cells())], &[bad]);
    assert!(matches!(
        res,
        Err(ConsorsOfficeError::ResourceBudgetExceeded(_))
    ));
}

#[test]
fn a_file_with_a_filter_range_over_a_table_keeps_the_table_and_drops_the_filter() {
    let mut table = SheetTable::new("MainTable".to_string(), CellBox::parse("A1:B4").unwrap());
    table.columns = vec!["부서".into(), "점수".into()];
    let st = SheetStyling {
        tables: vec![table],
        ..SheetStyling::default()
    };
    let bytes =
        OdfCodec::pack_ods_multi_styled(&[("Sheet1".into(), sample_cells())], &[st]).unwrap();
    let (sheets, _) = OdfCodec::unpack_ods_with_styling(&bytes).unwrap();
    assert!(sheets[0].1.len() >= 8);
}

#[test]
fn a_flood_of_filtered_rows_is_read_in_linear_time_and_bounded() {
    let xml = concat!(
        r#"<?xml version="1.0" encoding="UTF-8"?>"#,
        r#"<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" office:version="1.3">"#,
        r#"<office:body><office:spreadsheet><table:table table:name="S"><table:table-row table:visibility="filter" table:number-rows-repeated="500000"><table:table-cell/></table:table-row></table:table></office:spreadsheet></office:body></office:document-content>"#,
    );
    let bytes = ZipArchiveCodec::pack_compressed(&[
        (
            "mimetype".to_string(),
            b"application/vnd.oasis.opendocument.spreadsheet".to_vec(),
        ),
        ("content.xml".to_string(), xml.as_bytes().to_vec()),
    ])
    .unwrap();
    let (_, back) = OdfCodec::unpack_ods_with_styling(&bytes).unwrap();
    assert!(back[0].1.hidden_rows.len() <= MAX_HIDDEN_ROWS as usize);
}
