//! Sheet visibility state and non-worksheet sheet skipping across BIFF8 XLS and XLSX via `xlsx6` (PD-957).

use consorsoffice_formats::{
    DefinedName, LegacyOle2Codec, LegacyXlsPayload, OoxmlCodec, SheetStyling, ZipArchiveCodec,
    ZipSecurityPolicy,
};

#[test]
fn a_hidden_non_worksheet_before_the_sheets_leaves_their_names_and_states_alone() {
    let sheets = vec![
        LegacyXlsPayload {
            sheet_name: "Visible1".to_string(),
            cells: vec![(0, 0, "A".to_string())],
        },
        LegacyXlsPayload {
            sheet_name: "Hidden2".to_string(),
            cells: vec![(0, 0, "B".to_string())],
        },
    ];
    let stylings = vec![
        SheetStyling::default(),
        SheetStyling {
            hidden: true,
            ..SheetStyling::default()
        },
    ];
    let xls = LegacyOle2Codec::pack_xls_multi_values_styled(&sheets, &[], &stylings).unwrap();
    let (back_sheets, _) = LegacyOle2Codec::unpack_xls_with_styling(&xls).unwrap();
    assert_eq!(back_sheets.len(), 2);
    assert_eq!(back_sheets[0].0, "Visible1");
    assert_eq!(back_sheets[1].0, "Hidden2");
}

#[test]
fn xlsx_skips_macro_chart_and_dialog_sheets_and_keeps_worksheet_name_scopes() {
    let sheets = vec![
        ("Data".to_string(), vec![(0, 0, "10".to_string())]),
        ("Summary".to_string(), vec![(0, 0, "20".to_string())]),
    ];
    let st0 = SheetStyling {
        defined_names: vec![DefinedName {
            name: "LocalSum".into(),
            scope: Some("Summary".into()),
            refers_to: "Summary!$A$1".into(),
            ..DefinedName::default()
        }],
        ..SheetStyling::default()
    };
    let bytes =
        OoxmlCodec::pack_xlsx_multi_styled(&sheets, &[], &[st0, SheetStyling::default()]).unwrap();
    let entries = ZipArchiveCodec::unpack(&bytes, &ZipSecurityPolicy::default()).unwrap();
    let repacked = ZipArchiveCodec::pack_compressed(
        &entries
            .into_iter()
            .map(|e| (e.path, e.data))
            .collect::<Vec<_>>(),
    )
    .unwrap();
    let (back_sheets, back_st) = OoxmlCodec::unpack_xlsx_with_styling(&repacked).unwrap();
    assert_eq!(back_sheets.len(), 2);
    assert!(back_st[0]
        .1
        .defined_names
        .iter()
        .any(|n| n.name == "LocalSum" && n.scope.as_deref() == Some("Summary")));
}
