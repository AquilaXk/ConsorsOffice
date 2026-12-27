//! ODS typed cell values (float/percentage/currency/boolean/date/formula/paragraph) via `xlsx6` (PD-957).

use consorsoffice_formats::{OdfCodec, ZipArchiveCodec};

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
fn typed_cells_give_their_raw_value_not_the_displayed_text() {
    let xml = concat!(
        r#"<?xml version="1.0" encoding="UTF-8"?>"#,
        r#"<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" office:version="1.3">"#,
        r#"<office:body><office:spreadsheet><table:table table:name="S"><table:table-row>"#,
        r#"<table:table-cell office:value-type="float" office:value="1234.5"><text:p>1,234.50</text:p></table:table-cell>"#,
        r#"<table:table-cell office:value-type="percentage" office:value="0.25"><text:p>25%</text:p></table:table-cell>"#,
        r#"<table:table-cell office:value-type="currency" office:value="99.9"><text:p>$99.90</text:p></table:table-cell>"#,
        r#"<table:table-cell office:value-type="boolean" office:boolean-value="true"><text:p>참</text:p></table:table-cell>"#,
        r#"</table:table-row></table:table></office:spreadsheet></office:body></office:document-content>"#,
    );
    let sheets = OdfCodec::unpack_ods_multi(&pack_raw_ods(xml)).unwrap();
    let cells = &sheets[0].1;
    assert_eq!(cells[0].2, "1234.5");
    assert_eq!(cells[1].2, "0.25");
    assert_eq!(cells[2].2, "99.9");
    assert_eq!(cells[3].2, "TRUE");
}

#[test]
fn a_formula_still_wins_over_its_value() {
    let xml = concat!(
        r#"<?xml version="1.0" encoding="UTF-8"?>"#,
        r#"<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" office:version="1.3">"#,
        r#"<office:body><office:spreadsheet><table:table table:name="S"><table:table-row>"#,
        r#"<table:table-cell table:formula="of:=SUM([.A2:.A3])" office:value-type="float" office:value="15"><text:p>15</text:p></table:table-cell>"#,
        r#"</table:table-row></table:table></office:spreadsheet></office:body></office:document-content>"#,
    );
    let sheets = OdfCodec::unpack_ods_multi(&pack_raw_ods(xml)).unwrap();
    assert!(
        sheets[0].1[0].2.starts_with("=SUM("),
        "{}",
        sheets[0].1[0].2
    );
}

#[test]
fn a_self_closing_paragraph_counts_as_a_paragraph() {
    let xml = concat!(
        r#"<?xml version="1.0" encoding="UTF-8"?>"#,
        r#"<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" office:version="1.3">"#,
        r#"<office:body><office:spreadsheet><table:table table:name="S"><table:table-row>"#,
        r#"<table:table-cell office:value-type="string"><text:p>line1</text:p><text:p/><text:p>line3</text:p></table:table-cell>"#,
        r#"</table:table-row></table:table></office:spreadsheet></office:body></office:document-content>"#,
    );
    let sheets = OdfCodec::unpack_ods_multi(&pack_raw_ods(xml)).unwrap();
    let txt = &sheets[0].1[0].2;
    assert!(txt.contains("line1") && txt.contains("line3"), "{txt:?}");
}
