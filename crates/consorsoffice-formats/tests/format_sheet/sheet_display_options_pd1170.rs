//! Worksheet display toggles (PD-1170): hidden headings (`sheetView@showRowColHeaders="0"`, ODS
//! `ShowHeadings`) and shown formulas (`sheetView@showFormulas="1"`, ODS `ShowFormulas`) belong to
//! each sheet's view and round-trip through XLSX and ODS.

use consorsoffice_formats::{
    OdfCodec, OoxmlCodec, SheetStyling, ViewState, ZipArchiveCodec, ZipSecurityPolicy,
};

type Cell = (u32, u32, String);
type Sheet = (String, Vec<Cell>);

fn sheets() -> Vec<Sheet> {
    ["Plain", "Display"]
        .iter()
        .map(|name| (name.to_string(), vec![(0, 0, "1".to_string())]))
        .collect()
}

fn stylings() -> Vec<SheetStyling> {
    let display = SheetStyling {
        view: ViewState {
            headings_hidden: true,
            formulas_shown: true,
            ..ViewState::default()
        },
        ..SheetStyling::default()
    };
    vec![SheetStyling::default(), display]
}

fn part(bytes: &[u8], path: &str) -> String {
    let entries = ZipArchiveCodec::unpack(bytes, &ZipSecurityPolicy::default()).unwrap();
    let entry = entries.iter().find(|e| e.path == path).unwrap();
    String::from_utf8(entry.data.clone()).unwrap()
}

fn with_part(bytes: &[u8], path: &str, xml: &str) -> Vec<u8> {
    let entries = ZipArchiveCodec::unpack(bytes, &ZipSecurityPolicy::default()).unwrap();
    let out: Vec<(String, Vec<u8>)> = entries
        .into_iter()
        .map(|e| {
            let data = if e.path == path {
                xml.as_bytes().to_vec()
            } else {
                e.data
            };
            (e.path, data)
        })
        .collect();
    ZipArchiveCodec::pack(&out).unwrap()
}

#[test]
fn xlsx_writes_and_reads_headings_and_formulas_per_sheet() {
    let bytes = OoxmlCodec::pack_xlsx_multi_styled(&sheets(), &[], &stylings()).unwrap();
    let plain = part(&bytes, "xl/worksheets/sheet1.xml");
    let display = part(&bytes, "xl/worksheets/sheet2.xml");
    assert!(!plain.contains("showRowColHeaders"), "{plain}");
    assert!(!plain.contains("showFormulas"), "{plain}");
    assert!(
        display
            .contains("<sheetView showRowColHeaders=\"0\" showFormulas=\"1\" workbookViewId=\"0\""),
        "{display}"
    );
    let read = OoxmlCodec::unpack_xlsx_with_styling(&bytes).unwrap().1;
    assert!(!read[0].1.view.headings_hidden && !read[0].1.view.formulas_shown);
    assert!(read[1].1.view.headings_hidden && read[1].1.view.formulas_shown);
}

#[test]
fn xlsx_reads_each_display_flag_and_only_the_first_sheet_view() {
    let base = OoxmlCodec::pack_xlsx_multi_styled(&sheets(), &[], &stylings()).unwrap();
    for (attrs, headings_hidden, formulas_shown) in [
        (r#"showRowColHeaders="0""#, true, false),
        (r#"showRowColHeaders="false""#, true, false),
        (r#"showFormulas="1""#, false, true),
        (r#"showFormulas="true""#, false, true),
        (r#"showRowColHeaders="1" showFormulas="0""#, false, false),
    ] {
        let xml = format!(
            "<worksheet><sheetViews><sheetView {attrs} workbookViewId=\"0\"/></sheetViews><sheetData/></worksheet>"
        );
        let read = OoxmlCodec::unpack_xlsx_with_styling(&with_part(
            &base,
            "xl/worksheets/sheet1.xml",
            &xml,
        ))
        .unwrap()
        .1;
        assert_eq!(read[0].1.view.headings_hidden, headings_hidden, "{attrs}");
        assert_eq!(read[0].1.view.formulas_shown, formulas_shown, "{attrs}");
    }
    let xml = "<worksheet><sheetViews><sheetView workbookViewId=\"0\"/><sheetView showRowColHeaders=\"0\" showFormulas=\"1\" workbookViewId=\"1\"/></sheetViews><sheetData/></worksheet>";
    let read =
        OoxmlCodec::unpack_xlsx_with_styling(&with_part(&base, "xl/worksheets/sheet1.xml", xml))
            .unwrap()
            .1;
    assert!(!read[0].1.view.headings_hidden && !read[0].1.view.formulas_shown);
}

#[test]
fn ods_writes_and_reads_headings_and_formulas_per_table() {
    let bytes = OdfCodec::pack_ods_multi_styled(&sheets(), &stylings()).unwrap();
    let settings = part(&bytes, "settings.xml");
    assert_eq!(
        settings.matches("config:name=\"ShowHeadings\"").count(),
        1,
        "{settings}"
    );
    assert_eq!(
        settings.matches("config:name=\"ShowFormulas\"").count(),
        1,
        "{settings}"
    );
    assert!(
        settings.contains("<config:config-item config:name=\"ShowHeadings\" config:type=\"boolean\">false</config:config-item>"),
        "{settings}"
    );
    assert!(
        settings.contains("<config:config-item config:name=\"ShowFormulas\" config:type=\"boolean\">true</config:config-item>"),
        "{settings}"
    );
    let read = OdfCodec::unpack_ods_with_styling(&bytes).unwrap().1;
    assert!(!read[0].1.view.headings_hidden && !read[0].1.view.formulas_shown);
    assert!(read[1].1.view.headings_hidden && read[1].1.view.formulas_shown);

    let shown = settings
        .replace(
            "<config:config-item config:name=\"ShowHeadings\" config:type=\"boolean\">false</config:config-item>",
            "<config:config-item config:name=\"ShowHeadings\" config:type=\"boolean\">true</config:config-item>",
        )
        .replace(
            "<config:config-item config:name=\"ShowFormulas\" config:type=\"boolean\">true</config:config-item>",
            "<config:config-item config:name=\"ShowFormulas\" config:type=\"boolean\">false</config:config-item>",
        );
    let read = OdfCodec::unpack_ods_with_styling(&with_part(&bytes, "settings.xml", &shown))
        .unwrap()
        .1;
    assert!(!read[1].1.view.headings_hidden && !read[1].1.view.formulas_shown);
}
