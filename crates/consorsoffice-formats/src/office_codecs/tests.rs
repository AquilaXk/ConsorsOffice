use super::*;
use crate::ZipArchiveCodec;

#[test]
fn shared_string_index_resolves_and_corrupt_index_fails_closed() {
    let base_parts = |cell_xml: &str| {
        vec![
            (
                "[Content_Types].xml".to_string(),
                concat!(
                    r#"<?xml version="1.0" encoding="UTF-8"?>"#,
                    r#"<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">"#,
                    r#"<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>"#,
                    r#"<Default Extension="xml" ContentType="application/xml"/>"#,
                    r#"<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>"#,
                    r#"<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>"#,
                    r#"<Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/>"#,
                    r#"</Types>"#
                )
                .as_bytes()
                .to_vec(),
            ),
            (
                "_rels/.rels".to_string(),
                concat!(
                    r#"<?xml version="1.0" encoding="UTF-8"?>"#,
                    r#"<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">"#,
                    r#"<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>"#,
                    r#"</Relationships>"#
                )
                .as_bytes()
                .to_vec(),
            ),
            (
                "xl/workbook.xml".to_string(),
                concat!(
                    r#"<?xml version="1.0" encoding="UTF-8"?>"#,
                    r#"<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">"#,
                    r#"<sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets>"#,
                    r#"</workbook>"#
                )
                .as_bytes()
                .to_vec(),
            ),
            (
                "xl/_rels/workbook.xml.rels".to_string(),
                concat!(
                    r#"<?xml version="1.0" encoding="UTF-8"?>"#,
                    r#"<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">"#,
                    r#"<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>"#,
                    r#"<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/>"#,
                    r#"</Relationships>"#
                )
                .as_bytes()
                .to_vec(),
            ),
            (
                "xl/sharedStrings.xml".to_string(),
                concat!(
                    r#"<?xml version="1.0" encoding="UTF-8"?>"#,
                    r#"<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="2" uniqueCount="2">"#,
                    r#"<si><t>가</t></si><si><t>나</t></si>"#,
                    r#"</sst>"#
                )
                .as_bytes()
                .to_vec(),
            ),
            (
                "xl/worksheets/sheet1.xml".to_string(),
                format!(
                    r#"<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1">{cell_xml}</row></sheetData></worksheet>"#
                )
                .into_bytes(),
            ),
        ]
    };

    let ok_zip = ZipArchiveCodec::pack_compressed(&base_parts(r#"<c r="A1" t="s"><v>1</v></c>"#))
        .expect("pack valid xlsx");
    let sheets = OoxmlCodec::unpack_xlsx_multi(&ok_zip).expect("valid shared string index");
    assert_eq!(sheets.len(), 1);
    assert!(sheets[0]
        .1
        .iter()
        .any(|(r, c, v)| *r == 0 && *c == 0 && v == "나"));

    for bad in ["abc", "-1", "2", "99999999999999999999"] {
        let xml = format!(r#"<c r="A1" t="s"><v>{bad}</v></c>"#);
        let bad_zip = ZipArchiveCodec::pack_compressed(&base_parts(&xml)).expect("pack bad xlsx");
        let parsed = OoxmlCodec::unpack_xlsx_multi(&bad_zip);
        if let Ok(decoded) = parsed {
            assert!(
                !decoded[0]
                    .1
                    .iter()
                    .any(|(r, c, v)| *r == 0 && *c == 0 && (v == "가" || v == "나")),
                "corrupt shared string index {bad:?} must never alias a valid string"
            );
        }
    }
}
