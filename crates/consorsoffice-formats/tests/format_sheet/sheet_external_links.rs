//! External workbook references survive XLSX and ODS round-trips verbatim and externalLink parts are never followed (PD-957).

use consorsoffice_formats::{
    DefinedName, OdfCodec, OdsUnpacked, OoxmlCodec, SheetStyling, ZipArchiveCodec,
    ZipSecurityPolicy,
};

fn external_sheets() -> Vec<OdsUnpacked> {
    vec![(
        "Sheet1".to_string(),
        vec![
            (0, 0, "=[Budget.xlsx]Sales!A1".to_string()),
            (1, 0, "=SUM('[2026 Q1.xlsx]Summary'!B2:B10)".to_string()),
        ],
    )]
}

fn external_names() -> Vec<DefinedName> {
    vec![DefinedName {
        name: "ExtRate".to_string(),
        scope: None,
        refers_to: "[Rates.xlsx]FX!$A$1".to_string(),
        ..DefinedName::default()
    }]
}

#[test]
fn xlsx_keeps_external_references_and_names_exact() {
    let st = SheetStyling {
        defined_names: external_names(),
        ..SheetStyling::default()
    };
    let bytes = OoxmlCodec::pack_xlsx_multi_styled(&external_sheets(), &[], &[st]).unwrap();
    let (sheets, back) = OoxmlCodec::unpack_xlsx_with_styling(&bytes).unwrap();
    assert!(sheets[0].1[0].2.contains("Budget.xlsx"));
    assert!(sheets[0].1[1].2.contains("2026 Q1.xlsx"));
    assert!(back[0]
        .1
        .defined_names
        .iter()
        .any(|n| n.name == "ExtRate" && n.refers_to.contains("Rates.xlsx")));
}

#[test]
fn ods_keeps_external_references_and_names_exact() {
    let st = SheetStyling {
        defined_names: external_names(),
        ..SheetStyling::default()
    };
    let bytes = OdfCodec::pack_ods_multi_styled(&external_sheets(), &[st]).unwrap();
    let (sheets, _) = OdfCodec::unpack_ods_with_styling(&bytes).unwrap();
    assert!(sheets[0].1[0].2.contains("Budget.xlsx"));
    assert!(sheets[0].1[1].2.contains("2026 Q1.xlsx"));
}

#[test]
fn an_xlsx_with_external_link_parts_is_read_without_following_them() {
    let base = OoxmlCodec::pack_xlsx_multi_styled(&external_sheets(), &[], &[]).unwrap();
    let mut parts: Vec<(String, Vec<u8>)> =
        ZipArchiveCodec::unpack(&base, &ZipSecurityPolicy::default())
            .unwrap()
            .into_iter()
            .map(|e| (e.path, e.data))
            .collect();
    parts.push((
        "xl/externalLinks/externalLink1.xml".into(),
        b"<?xml version=\"1.0\"?><externalLink xmlns=\"http://schemas.openxmlformats.org/spreadsheetml/2006/main\"><externalBook r:id=\"rId1\" xmlns:r=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships\"/></externalLink>".to_vec(),
    ));
    parts.push((
        "xl/externalLinks/_rels/externalLink1.xml.rels".into(),
        b"<?xml version=\"1.0\"?><Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\"><Relationship Id=\"rId1\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/externalLinkPath\" Target=\"http://127.0.0.1:1/evil.xlsx\" TargetMode=\"External\"/></Relationships>".to_vec(),
    ));
    let patched = ZipArchiveCodec::pack_compressed(&parts).unwrap();
    let (sheets, _) = OoxmlCodec::unpack_xlsx_with_styling(&patched).unwrap();
    assert_eq!(sheets.len(), 1);
    assert!(sheets[0].1[0].2.contains("Budget.xlsx"));
}
