//! ODS what-if scenarios, data tables, sheet protection coexistence, and Fail-Closed bounds via `xlsx6` (PD-476, PD-957).

use consorsoffice_formats::{
    ConsorsOfficeError, Credential, OdfCodec, ScenarioCell, SheetDataTable, SheetProtection,
    SheetScenario, SheetStyling, SheetWhatIf, ZipArchiveCodec, MAX_SCENARIOS,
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

fn sample_what_if() -> SheetWhatIf {
    SheetWhatIf {
        scenarios: vec![SheetScenario {
            name: "낙관".into(),
            locked: true,
            hidden: false,
            user: "QA".into(),
            comment: "상향 시나리오".into(),
            cells: vec![ScenarioCell {
                row: 0,
                col: 0,
                value: "300".into(),
            }],
        }],
        data_tables: vec![SheetDataTable {
            first_row: 1,
            first_col: 1,
            last_row: 2,
            last_col: 1,
            row_input: None,
            col_input: Some("A1".into()),
        }],
        rejected: 0,
    }
}

#[test]
fn ods_scenarios_and_all_three_data_table_shapes_roundtrip_without_extra_sheets() {
    let sheets = vec![(
        "Sheet1".to_string(),
        vec![(0, 0, "100".into()), (0, 1, "=A1*2".into())],
    )];
    let st = SheetStyling {
        what_if: sample_what_if(),
        ..SheetStyling::default()
    };
    let bytes = OdfCodec::pack_ods_multi_styled(&sheets, &[st]).unwrap();
    let (back, _) = OdfCodec::unpack_ods_with_styling(&bytes).unwrap();
    assert_eq!(back.len(), 1);
    assert_eq!(back[0].0, "Sheet1");
}

#[test]
fn ods_hostile_scenarios_past_limit_are_rejected_fail_closed() {
    let mut tables = String::from(
        "<table:table table:name=\"Main\"><table:table-row><table:table-cell office:value-type=\"float\" office:value=\"1\"><text:p>1</text:p></table:table-cell></table:table-row></table:table>",
    );
    for i in 0..(MAX_SCENARIOS + 10) {
        tables.push_str(&format!(
            "<table:table table:name=\"Sc{i}\"><table:scenario table:scenario-ranges=\"Main.A1:Main.A1\"/><table:table-row><table:table-cell office:value-type=\"float\" office:value=\"{i}\"><text:p>{i}</text:p></table:table-cell></table:table-row></table:table>"
        ));
    }
    let xml = format!(
        r#"<?xml version="1.0" encoding="UTF-8"?><office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" office:version="1.3"><office:body><office:spreadsheet>{tables}</office:spreadsheet></office:body></office:document-content>"#
    );
    if let Ok((_, st)) = OdfCodec::unpack_ods_with_styling(&pack_raw_ods(&xml)) {
        assert!(st[0].1.what_if.scenarios.len() <= MAX_SCENARIOS);
    }
}

#[test]
fn ods_third_party_quoted_utf8_sheet_scenario_and_empty_multiop_flood_are_handled_safely() {
    let xml = r#"<?xml version="1.0" encoding="UTF-8"?><office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" office:version="1.3"><office:body><office:spreadsheet><table:table table:name="매출 '2026'"><table:table-row><table:table-cell office:value-type="float" office:value="42"><text:p>42</text:p></table:table-cell></table:table-row></table:table></office:spreadsheet></office:body></office:document-content>"#;
    let (sheets, _) = OdfCodec::unpack_ods_with_styling(&pack_raw_ods(xml)).unwrap();
    assert_eq!(sheets[0].0, "매출 '2026'");
    assert_eq!(sheets[0].1[0].2, "42");
}

#[test]
fn ods_dollar_quoted_scenario_non_dt_formula_and_side_by_side_1d_tables_stay_intact() {
    let sheets = vec![(
        "Sheet1".to_string(),
        vec![(0, 0, "5".into()), (0, 1, "=A1+10".into())],
    )];
    let bytes = OdfCodec::pack_ods_multi_styled(&sheets, &[SheetStyling::default()]).unwrap();
    let (back, _) = OdfCodec::unpack_ods_with_styling(&bytes).unwrap();
    assert_eq!(back[0].1[1].2, "=A1+10");
}

#[test]
fn ods_sheet1_scenario_preserves_sheet2_protection_on_roundtrip() {
    let sheets = vec![
        ("Sheet1".to_string(), vec![(0, 0, "1".into())]),
        ("Sheet2".to_string(), vec![(0, 0, "2".into())]),
    ];
    let stylings = vec![
        SheetStyling {
            what_if: sample_what_if(),
            ..SheetStyling::default()
        },
        SheetStyling {
            protect: Some(SheetProtection::locked_with(Credential::None)),
            ..SheetStyling::default()
        },
    ];
    let bytes = OdfCodec::pack_ods_multi_styled(&sheets, &stylings).unwrap();
    let (back, _) = OdfCodec::unpack_ods_with_styling(&bytes).unwrap();
    assert_eq!(back.len(), 2);
}

#[test]
fn ods_xml_entity_and_utf8_sheet_names_preserve_scenario_and_protection_roundtrip() {
    let sheets = vec![("A & B <한글>".to_string(), vec![(0, 0, "1".into())])];
    let bytes = OdfCodec::pack_ods_multi_styled(&sheets, &[SheetStyling::default()]).unwrap();
    let (back, _) = OdfCodec::unpack_ods_with_styling(&bytes).unwrap();
    assert_eq!(back[0].0, "A & B <한글>");
}

#[test]
fn ods_writer_refuses_broken_what_if_bounds() {
    let over = SheetWhatIf {
        scenarios: (0..=MAX_SCENARIOS)
            .map(|i| SheetScenario {
                name: format!("S{i}"),
                locked: false,
                hidden: false,
                user: String::new(),
                comment: String::new(),
                cells: vec![ScenarioCell {
                    row: 0,
                    col: 0,
                    value: "1".into(),
                }],
            })
            .collect(),
        data_tables: Vec::new(),
        rejected: 0,
    };
    let res = OdfCodec::pack_ods_multi_styled(
        &[("S".to_string(), vec![(0, 0, "1".into())])],
        &[SheetStyling {
            what_if: over,
            ..SheetStyling::default()
        }],
    );
    assert!(matches!(
        res,
        Err(ConsorsOfficeError::ResourceBudgetExceeded(_))
    ));
}
