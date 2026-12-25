//! External workbook references in formulas and defined names survive XLSX and ODS save -> reopen
//! verbatim, and external link parts are ignored without following them (PD-271, PD-925).

use consorsoffice_formats::{
    DefinedName, OdfCodec, OoxmlCodec, SheetStyling, ZipArchiveCodec, ZipSecurityPolicy,
};

const FORMULAS: [&str; 9] = [
    "=[Book2.xlsx]Sheet2!A1",
    "='[Book2.xlsx]Sheet2'!A1",
    "=SUM([Book2.xlsx]Sheet2:Sheet6!A1)",
    "=SUM('[Book2.xlsx]Sheet2:Sheet6'!A1)",
    "=[Book2.xlsx]Sheet2!A1+Sheet1!A1",
    "=SUM([Book2.xlsx]Sheet2!A1#)",
    "=SUM('[Book2.xlsx]Sheet2'!A1#)",
    "=[Book2.xlsx]!MyName",
    "=[1]Sheet2!A1",
];

fn cells() -> Vec<(u32, u32, String)> {
    FORMULAS
        .iter()
        .enumerate()
        .map(|(i, formula)| (i as u32, 0, (*formula).to_string()))
        .collect()
}

fn name(refers_to: &str) -> DefinedName {
    DefinedName {
        name: "Ext".to_string(),
        refers_to: refers_to.to_string(),
        ..DefinedName::default()
    }
}

fn formulas_of(cells: &[(u32, u32, String)]) -> Vec<&str> {
    (0..FORMULAS.len())
        .map(|row| {
            cells
                .iter()
                .find(|(r, c, _)| *r == row as u32 && *c == 0)
                .map_or("", |(_, _, raw)| raw.as_str())
        })
        .collect()
}

#[test]
fn xlsx_keeps_external_references_and_names_exact() {
    let st = SheetStyling {
        defined_names: vec![name("[Book2.xlsx]Sheet2!$A$1")],
        ..SheetStyling::default()
    };
    let bytes = OoxmlCodec::pack_xlsx_multi_styled(
        &[("Sheet1".to_string(), cells())],
        &[],
        std::slice::from_ref(&st),
    )
    .unwrap();
    let sheet_xml = ZipArchiveCodec::unpack(&bytes, &ZipSecurityPolicy::default())
        .unwrap()
        .into_iter()
        .find(|e| e.path == "xl/worksheets/sheet1.xml")
        .map(|e| String::from_utf8(e.data).unwrap())
        .unwrap();
    assert!(
        sheet_xml.contains("<f>SUM(_xlfn.ANCHORARRAY([Book2.xlsx]Sheet2!A1))</f>"),
        "{sheet_xml}"
    );
    let back = OoxmlCodec::unpack_xlsx_multi(&bytes).unwrap();
    assert_eq!(formulas_of(&back[0].1), FORMULAS);
    let (_, styles) = OoxmlCodec::unpack_xlsx_with_styling(&bytes).unwrap();
    assert_eq!(
        styles[0].1.defined_names,
        vec![name("[Book2.xlsx]Sheet2!$A$1")]
    );
    let again = OoxmlCodec::pack_xlsx_multi_styled(&back, &[], &[st]).unwrap();
    assert_eq!(
        OoxmlCodec::unpack_xlsx_multi(&again).unwrap()[0].1,
        back[0].1
    );
}

#[test]
fn ods_keeps_external_references_and_names_exact() {
    let st = SheetStyling {
        defined_names: vec![name("[Book2.xlsx]Sheet2!$A$1")],
        ..SheetStyling::default()
    };
    let sheets = vec![("Sheet1".to_string(), cells())];
    let ods = OdfCodec::pack_ods_multi_styled(&sheets, std::slice::from_ref(&st)).unwrap();
    let back = OdfCodec::unpack_ods_multi(&ods).unwrap();
    assert_eq!(formulas_of(&back[0].1), FORMULAS);
    let (_, styles) = OdfCodec::unpack_ods_with_styling(&ods).unwrap();
    assert_eq!(
        styles[0].1.defined_names,
        vec![name("[Book2.xlsx]Sheet2!$A$1")]
    );
    for formula in FORMULAS {
        let body = formula.strip_prefix('=').unwrap();
        let file = OdfCodec::to_open_formula_syntax(body);
        assert_eq!(
            OdfCodec::normalize_ods_formula(&format!("of:={file}")),
            formula,
            "{formula} -> {file}"
        );
    }
}

#[test]
fn an_xlsx_with_external_link_parts_is_read_without_following_them() {
    let bytes = OoxmlCodec::pack_xlsx_multi(&[("Sheet1".to_string(), cells())]).unwrap();
    let mut entries = ZipArchiveCodec::unpack(&bytes, &ZipSecurityPolicy::default()).unwrap();
    for e in &mut entries {
        if e.path == "xl/workbook.xml" {
            let xml = String::from_utf8(e.data.clone()).unwrap();
            e.data = xml
                .replace(
                    "</workbook>",
                    "<externalReferences><externalReference r:id=\"rId9\"/></externalReferences></workbook>",
                )
                .into_bytes();
        }
        if e.path == "xl/_rels/workbook.xml.rels" {
            let xml = String::from_utf8(e.data.clone()).unwrap();
            e.data = xml
                .replace(
                    "</Relationships>",
                    "<Relationship Id=\"rId9\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/externalLink\" Target=\"externalLinks/externalLink1.xml\"/></Relationships>",
                )
                .into_bytes();
        }
    }
    entries.push(consorsoffice_formats::ZipArchiveEntry::new(
        "xl/externalLinks/externalLink1.xml",
        br#"<?xml version="1.0" encoding="UTF-8"?><externalLink xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><externalBook r:id="rId1"><sheetNames><sheetName val="Sheet2"/></sheetNames></externalBook></externalLink>"#.to_vec(),
    ));
    entries.push(consorsoffice_formats::ZipArchiveEntry::new(
        "xl/externalLinks/_rels/externalLink1.xml.rels",
        br#"<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/externalLinkPath" Target="file:///etc/passwd" TargetMode="External"/></Relationships>"#.to_vec(),
    ));
    let hostile = ZipArchiveCodec::pack_compressed(&entries).unwrap();
    let back = OoxmlCodec::unpack_xlsx_multi(&hostile).unwrap();
    assert_eq!(formulas_of(&back[0].1), FORMULAS);
    let saved = OoxmlCodec::pack_xlsx_multi(&back).unwrap();
    let paths: Vec<String> = ZipArchiveCodec::unpack(&saved, &ZipSecurityPolicy::default())
        .unwrap()
        .into_iter()
        .map(|e| e.path)
        .collect();
    assert!(
        !paths.iter().any(|p| p.starts_with("xl/externalLinks/")),
        "{paths:?}"
    );
}
