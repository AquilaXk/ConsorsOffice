//! The look a cell with a hyperlink is saved with (PD-223): the spreadsheet program's "Hyperlink" cell style in
//! XLSX (`cellStyles` with `builtinId` 8, its font in blue with an underline) and its named text styles in ODS.
//! Reading takes the style back as nothing but the link.

use consorsoffice_formats::{
    CellLink, CellStyle, OdfCodec, OdsUnpacked, OoxmlCodec, SheetLinks, SheetStyling,
    ZipArchiveCodec, ZipSecurityPolicy,
};

fn entry(bytes: &[u8], path: &str) -> Option<String> {
    ZipArchiveCodec::unpack(bytes, &ZipSecurityPolicy::default())
        .unwrap()
        .into_iter()
        .find(|e| e.path == path)
        .map(|e| String::from_utf8(e.data).unwrap())
}

fn sheets() -> Vec<OdsUnpacked> {
    vec![(
        "Sheet1".to_string(),
        vec![
            (0, 0, "링크".to_string()),
            (1, 0, "굵은 링크".to_string()),
            (2, 0, "그냥 글자".to_string()),
            (3, 0, "밑줄 글자".to_string()),
        ],
    )]
}

fn styling() -> Vec<SheetStyling> {
    let mut st = SheetStyling::default();
    for (row, link) in [
        (0, "https://example.com/"),
        (1, "#Sheet1!A1"),
        (4, "mailto:a@b.c"),
    ] {
        st.links.insert((row, 0), CellLink::new(link, "").unwrap());
    }
    st.cells.insert(
        (1, 0),
        CellStyle {
            bold: true,
            ..CellStyle::default()
        },
    );
    st.cells.insert(
        (3, 0),
        CellStyle {
            underline: true,
            ..CellStyle::default()
        },
    );
    vec![st]
}

fn cell_tag<'a>(sheet: &'a str, at: &str) -> &'a str {
    let start = sheet.find(&format!("<c r=\"{at}\"")).unwrap();
    &sheet[start..start + sheet[start..].find('>').unwrap()]
}

#[test]
fn xlsx_writes_the_hyperlink_cell_style_for_every_linked_cell() {
    let bytes = OoxmlCodec::pack_xlsx_multi_styled(&sheets(), &[], &styling()).unwrap();
    let sheet = entry(&bytes, "xl/worksheets/sheet1.xml").unwrap();
    assert!(sheet.contains("<hyperlinks>"), "{sheet}");
    assert!(
        sheet.contains("ref=\"A1\"")
            && sheet.contains("ref=\"A2\"")
            && sheet.contains("ref=\"A5\"")
    );
    let back = &OoxmlCodec::unpack_xlsx_styling(&bytes).unwrap()[0].1;
    assert_eq!(back.links, styling()[0].links);
    assert!(back.cells[&(1, 0)].bold);
    assert!(back.cells[&(3, 0)].underline);
}

#[test]
fn a_workbook_without_links_has_no_hyperlink_style() {
    let plain = vec![SheetStyling::default()];
    let bytes = OoxmlCodec::pack_xlsx_multi_styled(&sheets(), &[], &plain).unwrap();
    let styles = entry(&bytes, "xl/styles.xml").unwrap();
    assert!(styles.contains("<cellStyleXfs count=\"1\">") && !styles.contains("Hyperlink"));
}

#[test]
fn xlsx_reads_the_style_back_as_the_link_alone() {
    let bytes = OoxmlCodec::pack_xlsx_multi_styled(&sheets(), &[], &styling()).unwrap();
    let back = &OoxmlCodec::unpack_xlsx_styling(&bytes).unwrap()[0].1;
    assert_eq!(back.links, styling()[0].links);
    // The plain link cells and the blank one carry no format of their own; the bold link is only bold; an
    // underline the user chose on a cell without a link stays.
    assert_eq!(back.cells.get(&(0, 0)), None);
    assert_eq!(back.cells.get(&(4, 0)), None);
    let bold = back.cells[&(1, 0)];
    assert!(bold.bold && !bold.underline);
    assert!(back.cells[&(3, 0)].underline);
    // The next save writes the same look.
    let again =
        OoxmlCodec::pack_xlsx_multi_styled(&sheets(), &[], std::slice::from_ref(back)).unwrap();
    assert_eq!(
        entry(&again, "xl/styles.xml"),
        entry(&bytes, "xl/styles.xml")
    );
    assert_eq!(
        entry(&again, "xl/worksheets/sheet1.xml"),
        entry(&bytes, "xl/worksheets/sheet1.xml")
    );
}

#[test]
fn a_file_the_spreadsheet_program_made_reads_the_same_way() {
    let bytes = OoxmlCodec::pack_xlsx_multi_styled(&sheets(), &[], &styling()).unwrap();
    let mut entries = ZipArchiveCodec::unpack(&bytes, &ZipSecurityPolicy::default()).unwrap();
    for e in &mut entries {
        if e.path == "xl/styles.xml" {
            // The spreadsheet program names the style by its builtin id and may call it anything; the font has a theme colour.
            let text = String::from_utf8(e.data.clone()).unwrap();
            e.data = text
                .replace("name=\"Hyperlink\"", "name=\"하이퍼링크\"")
                .replace("<color rgb=\"FF0563C1\"/>", "<color theme=\"10\"/>")
                .into_bytes();
        }
    }
    let foreign = ZipArchiveCodec::pack_compressed(&entries).unwrap();
    let back = &OoxmlCodec::unpack_xlsx_styling(&foreign).unwrap()[0].1;
    assert_eq!(back.cells.get(&(0, 0)), None);
    assert!(!back.cells[&(1, 0)].underline);
}

#[test]
fn ods_names_the_link_text_styles_in_the_common_styles() {
    let bytes = OdfCodec::pack_ods_multi_styled(&sheets(), &styling()).unwrap();
    let content = entry(&bytes, "content.xml").unwrap();
    assert!(
        content.contains("<text:a xlink:href=\"https://example.com/\""),
        "{content}"
    );
    let (_, back) = OdfCodec::unpack_ods_with_styling(&bytes).unwrap();
    assert!(back[0].1.links.contains_key(&(0, 0)));
    assert!(back[0].1.links.contains_key(&(1, 0)));
}

#[test]
fn a_link_with_no_cells_to_carry_it_is_not_needed() {
    let mut st = SheetStyling::default();
    st.links
        .insert((0, 0), CellLink::new("https://a.b/", "").unwrap());
    let bytes = OoxmlCodec::pack_xlsx_multi_styled(&sheets(), &[], &[st]).unwrap();
    let back: SheetLinks = OoxmlCodec::unpack_xlsx_styling(&bytes).unwrap()[0]
        .1
        .links
        .clone();
    assert_eq!(back.len(), 1);
}

fn xlsx_with_styles(replace: impl Fn(&str) -> String) -> Vec<u8> {
    let bytes = OoxmlCodec::pack_xlsx_multi_styled(&sheets(), &[], &styling()).unwrap();
    let mut entries = ZipArchiveCodec::unpack(&bytes, &ZipSecurityPolicy::default()).unwrap();
    for e in &mut entries {
        if e.path == "xl/styles.xml" {
            e.data = replace(std::str::from_utf8(&e.data).unwrap()).into_bytes();
        }
    }
    ZipArchiveCodec::pack_compressed(&entries).unwrap()
}

#[test]
fn a_hostile_stylesheet_with_many_hyperlink_styles_is_read_in_linear_time() {
    let (n, m) = (2_000usize, 2_000usize);
    let hostile = xlsx_with_styles(|styles| {
        let styles_at = |tag: &str| styles.find(tag).unwrap();
        let mut out = styles[..styles_at("<cellXfs")].to_string();
        out.push_str(&format!("<cellXfs count=\"{m}\">"));
        for _ in 0..m {
            out.push_str(
                "<xf numFmtId=\"0\" fontId=\"0\" fillId=\"0\" borderId=\"0\" xfId=\"999999\"/>",
            );
        }
        out.push_str(&format!("</cellXfs><cellStyles count=\"{n}\">"));
        for i in 0..n {
            out.push_str(&format!(
                "<cellStyle name=\"h{i}\" xfId=\"{i}\" builtinId=\"8\"/>"
            ));
        }
        out.push_str("</cellStyles></styleSheet>");
        out
    });
    let back = OoxmlCodec::unpack_xlsx_styling(&hostile).unwrap();
    assert_eq!(back[0].1.links, styling()[0].links);
}

#[test]
fn hyperlink_styles_past_the_bound_are_read_as_ordinary_styles() {
    let bytes = xlsx_with_styles(|styles| {
        let cut = styles.find("<cellStyles").unwrap();
        let mut out = styles[..cut].replace("xfId=\"1\"", "xfId=\"70000\"");
        out.push_str("<cellStyles count=\"2001\">");
        for i in 0..2_000 {
            out.push_str(&format!(
                "<cellStyle name=\"n{i}\" xfId=\"0\" builtinId=\"0\"/>"
            ));
        }
        out.push_str("<cellStyle name=\"Hyperlink\" xfId=\"70000\" builtinId=\"8\"/></cellStyles></styleSheet>");
        out
    });
    let back = &OoxmlCodec::unpack_xlsx_styling(&bytes).unwrap()[0].1;
    assert_eq!(back.links, styling()[0].links);
}

#[test]
fn only_a_cell_with_a_link_loses_the_underline_the_hyperlink_style_gives() {
    let mut st = styling().remove(0);
    st.links.remove(&(0, 0));
    st.cells.insert(
        (0, 0),
        CellStyle {
            underline: true,
            ..CellStyle::default()
        },
    );
    let bytes = OoxmlCodec::pack_xlsx_multi_styled(&sheets(), &[], &[st]).unwrap();
    let back = &OoxmlCodec::unpack_xlsx_styling(&bytes).unwrap()[0].1;
    assert!(back.cells[&(0, 0)].underline);
    assert!(!back.links.contains_key(&(0, 0)));
    assert!(back.links.contains_key(&(1, 0)));
}
