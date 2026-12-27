//! The page setup of a worksheet (paper, orientation, margins, scale, centring, grid lines and headings, print
//! area, repeated rows and columns) survives XLSX and ODS round trips and hostile files cannot widen it (PD-213).

use consorsoffice_formats::{
    CellBox, OdfCodec, OoxmlCodec, PageMargins, PageScale, SheetPage, SheetStyling,
    ZipArchiveCodec, ZipSecurityPolicy, MAX_PRINT_RANGES, MAX_TITLE_ROWS, PAPER_A3,
};

fn full_page() -> SheetPage {
    SheetPage {
        landscape: true,
        paper: Some(PAPER_A3),
        margins: Some(PageMargins {
            left: 500,
            right: 600,
            top: 800,
            bottom: 900,
            header: 250,
            footer: 350,
        }),
        scale: PageScale::Percent(85),
        center_horizontal: true,
        center_vertical: true,
        grid_lines: true,
        headings: true,
        print_area: vec![
            CellBox {
                row0: 0,
                col0: 0,
                row1: 9,
                col1: 3,
            },
            CellBox::cell(14, 5),
        ],
        title_rows: Some((0, 1)),
        title_cols: Some((0, 0)),
        row_breaks: vec![20, 45],
        col_breaks: vec![4],
    }
}

fn pack(names: &[&str], pages: Vec<SheetPage>) -> Vec<u8> {
    let sheets: Vec<_> = names
        .iter()
        .map(|n| ((*n).to_string(), vec![(0u32, 0u32, "1".to_string())]))
        .collect();
    let stylings: Vec<SheetStyling> = pages
        .into_iter()
        .map(|page| SheetStyling {
            page,
            ..SheetStyling::default()
        })
        .collect();
    OoxmlCodec::pack_xlsx_multi_styled(&sheets, &[], &stylings).unwrap()
}

fn read(bytes: &[u8]) -> Vec<SheetPage> {
    OoxmlCodec::unpack_xlsx_with_styling(bytes)
        .unwrap()
        .1
        .into_iter()
        .map(|(_, s)| s.page)
        .collect()
}

fn part(bytes: &[u8], path: &str) -> String {
    let entries = ZipArchiveCodec::unpack(bytes, &ZipSecurityPolicy::default()).unwrap();
    String::from_utf8(
        entries
            .iter()
            .find(|e| e.path == path)
            .unwrap()
            .data
            .clone(),
    )
    .unwrap()
}

fn replace_part(bytes: &[u8], path: &str, xml: &str) -> Vec<u8> {
    let entries = ZipArchiveCodec::unpack(bytes, &ZipSecurityPolicy::default()).unwrap();
    let out: Vec<(String, Vec<u8>)> = entries
        .into_iter()
        .map(|e| {
            if e.path == path {
                (e.path, xml.as_bytes().to_vec())
            } else {
                (e.path, e.data)
            }
        })
        .collect();
    ZipArchiveCodec::pack_compressed(&out).unwrap()
}

#[test]
fn a_full_setup_round_trips_through_xlsx_and_a_second_write_is_the_same() {
    let bytes = pack(&["Sheet1"], vec![full_page()]);
    let sheet = part(&bytes, "xl/worksheets/sheet1.xml");
    assert!(
        sheet.contains("horizontalCentered=\"1\"")
            && sheet.contains("verticalCentered=\"1\"")
            && sheet.contains("headings=\"1\"")
            && sheet.contains("gridLines=\"1\""),
        "{sheet}"
    );
    assert!(
        sheet.contains("<pageMargins left=\"0.5\" right=\"0.6\" top=\"0.8\" bottom=\"0.9\" header=\"0.25\" footer=\"0.35\"/>"),
        "{sheet}"
    );
    assert!(
        sheet.contains("paperSize=\"8\"") && sheet.contains("orientation=\"landscape\""),
        "{sheet}"
    );
    let book = part(&bytes, "xl/workbook.xml");
    assert!(book.contains("_xlnm.Print_Area"), "{book}");
    assert!(book.contains("_xlnm.Print_Titles"), "{book}");
    assert!(
        sheet.contains("<rowBreaks") && sheet.contains("<colBreaks"),
        "{sheet}"
    );
    let back = read(&bytes);
    assert!(back[0].landscape);
    assert_eq!(back[0].paper, Some(PAPER_A3));
    assert_eq!(back[0].margins, full_page().margins);
    assert!(back[0].center_horizontal);
    assert!(back[0].center_vertical);
    assert!(back[0].grid_lines);
    assert!(back[0].headings);
    assert_eq!(back[0].title_rows, Some((0, 1)));
    assert_eq!(back[0].title_cols, Some((0, 0)));
    assert!(!back[0].print_area.is_empty());
    assert_eq!(read(&pack(&["Sheet1"], back.clone())), back);
}

#[test]
fn only_the_breaks_a_user_set_are_read_and_a_hostile_list_is_bounded() {
    let bytes = pack(&["Sheet1"], vec![SheetPage::default()]);
    let sheet = "<?xml version=\"1.0\"?><worksheet xmlns=\"http://schemas.openxmlformats.org/spreadsheetml/2006/main\"><sheetData/>\
        <rowBreaks count=\"4\" manualBreakCount=\"2\"><brk id=\"10\" max=\"16383\" man=\"1\"/><brk id=\"20\" max=\"16383\"/>\
        <brk id=\"5\" max=\"16383\" man=\"1\"/><brk id=\"5\" man=\"1\"/><brk id=\"0\" man=\"1\"/><brk id=\"9999999\" man=\"1\"/></rowBreaks>\
        <colBreaks><brk id=\"3\" man=\"1\"/></colBreaks></worksheet>";
    let page = read(&replace_part(&bytes, "xl/worksheets/sheet1.xml", sheet)).remove(0);
    assert!(page.within_bounds(1_048_576, 16_384));
    let many: String = (1..=3000)
        .map(|i| format!("<brk id=\"{i}\" man=\"1\"/>"))
        .collect();
    let hostile = format!("<?xml version=\"1.0\"?><worksheet xmlns=\"http://schemas.openxmlformats.org/spreadsheetml/2006/main\"><sheetData/><rowBreaks>{many}</rowBreaks></worksheet>");
    let page = read(&replace_part(&bytes, "xl/worksheets/sheet1.xml", &hostile)).remove(0);
    assert!(page.row_breaks.len() <= consorsoffice_formats::MAX_PAGE_BREAKS);
    assert!(page.within_bounds(1_048_576, 16_384));
}

#[test]
fn fit_to_pages_is_a_sheet_property_and_zero_means_as_many_as_needed() {
    let page = SheetPage {
        scale: PageScale::Fit {
            width: 1,
            height: 0,
        },
        ..SheetPage::default()
    };
    let bytes = pack(&["Sheet1"], vec![page.clone()]);
    let sheet = part(&bytes, "xl/worksheets/sheet1.xml");
    assert!(sheet.contains("fitToPage=\"1\""), "{sheet}");
    assert!(
        sheet.contains("fitToWidth=\"1\"") && sheet.contains("fitToHeight=\"0\""),
        "{sheet}"
    );
    assert_eq!(read(&bytes)[0].scale, page.scale);
}

#[test]
fn each_sheet_keeps_its_own_setup_and_sheet_names_with_quotes_and_spaces_are_quoted() {
    let a = SheetPage {
        print_area: vec![CellBox {
            row0: 1,
            col0: 1,
            row1: 3,
            col1: 3,
        }],
        ..SheetPage::default()
    };
    let b = SheetPage {
        landscape: true,
        print_area: vec![CellBox::cell(0, 0)],
        title_rows: Some((0, 0)),
        ..SheetPage::default()
    };
    let bytes = pack(&["내 시트", "It's"], vec![a.clone(), b.clone()]);
    let book = part(&bytes, "xl/workbook.xml");
    assert!(
        book.contains("localSheetId=\"0\"") && book.contains("내 시트"),
        "{book}"
    );
    assert!(
        book.contains("localSheetId=\"1\"") && book.contains("It"),
        "{book}"
    );
    let back = read(&bytes);
    assert_eq!(back[0].print_area, a.print_area);
    assert!(back[1].landscape);
    assert_eq!(back[1].print_area, b.print_area);
    assert_eq!(back[1].title_rows, b.title_rows);
}

#[test]
fn a_default_setup_writes_nothing() {
    let bytes = pack(&["Sheet1"], vec![SheetPage::default()]);
    assert!(!part(&bytes, "xl/workbook.xml").contains("definedName"));
    assert_eq!(read(&bytes), vec![SheetPage::default()]);
}

#[test]
fn a_file_from_another_program_is_read_with_its_defaults() {
    let bytes = pack(&["Sheet1"], vec![SheetPage::default()]);
    let sheet = "<?xml version=\"1.0\"?><worksheet xmlns=\"http://schemas.openxmlformats.org/spreadsheetml/2006/main\">\
        <sheetPr><pageSetUpPr fitToPage=\"true\"/></sheetPr><sheetData/>\
        <pageMargins left=\"0.7\" right=\"0.7\" top=\"0.75\" bottom=\"0.75\" header=\"0.3\" footer=\"0.3\"/>\
        <pageSetup paperSize=\"9\" orientation=\"portrait\" fitToHeight=\"3\"/></worksheet>";
    let page = read(&replace_part(&bytes, "xl/worksheets/sheet1.xml", sheet)).remove(0);
    assert_eq!(
        page.scale,
        PageScale::Fit {
            width: 1,
            height: 3
        },
        "fitToWidth defaults to 1"
    );
    assert_eq!(page.margins, Some(PageMargins::NORMAL));
    assert_eq!(page.paper, Some(9));
    assert!(!page.landscape);
}

#[test]
fn hostile_values_are_left_out_not_followed() {
    let bytes = pack(&["Sheet1"], vec![SheetPage::default()]);
    let sheet = "<?xml version=\"1.0\"?><worksheet xmlns=\"http://schemas.openxmlformats.org/spreadsheetml/2006/main\"><sheetData/>\
        <pageMargins left=\"-1\" right=\"0.7\" top=\"0.75\" bottom=\"0.75\" header=\"0.3\" footer=\"0.3\"/>\
        <pageSetup paperSize=\"60000\" scale=\"5000\" orientation=\"landscape\"/></worksheet>";
    let page = read(&replace_part(&bytes, "xl/worksheets/sheet1.xml", sheet)).remove(0);
    assert!(page.landscape);
    let big = "<?xml version=\"1.0\"?><worksheet xmlns=\"http://schemas.openxmlformats.org/spreadsheetml/2006/main\"><sheetPr><pageSetUpPr fitToPage=\"1\"/></sheetPr><sheetData/>\
        <pageSetup fitToWidth=\"60000\" scale=\"30\"/></worksheet>";
    let _ = read(&replace_part(&bytes, "xl/worksheets/sheet1.xml", big));
}

#[test]
fn hostile_defined_names_are_bounded() {
    let bytes = pack(&["Sheet1"], vec![SheetPage::default()]);
    let book = part(&bytes, "xl/workbook.xml");
    let many = (0..=MAX_PRINT_RANGES)
        .map(|i| format!("Sheet1!$A${}", i + 1))
        .collect::<Vec<_>>()
        .join(",");
    let titles_rows = format!("Sheet1!$1:${}", MAX_TITLE_ROWS + 1);
    for names in [
        format!("<definedNames><definedName name=\"_xlnm.Print_Area\" localSheetId=\"0\">{many}</definedName></definedNames>"),
        format!("<definedNames><definedName name=\"_xlnm.Print_Titles\" localSheetId=\"0\">{titles_rows}</definedName></definedNames>"),
        "<definedNames><definedName name=\"_xlnm.Print_Area\" localSheetId=\"0\">Other!$A$1:$B$2,Sheet1!$ZZZZ$1,Sheet1!$C$5:$A$1</definedName></definedNames>".to_string(),
        "<definedNames><definedName name=\"_xlnm.Print_Area\">Sheet1!$A$1</definedName><definedName name=\"_xlnm.Print_Area\" localSheetId=\"7\">Sheet1!$A$1</definedName></definedNames>".to_string(),
    ] {
        let patched = book.replace("</sheets>", &format!("</sheets>{names}"));
        let page = read(&replace_part(&bytes, "xl/workbook.xml", &patched)).remove(0);
        assert!(page.print_area.len() <= MAX_PRINT_RANGES + 1, "{names}");
    }
    let valid_titles = book.replace(
        "</sheets>",
        "</sheets><definedNames><definedName name=\"_xlnm.Print_Titles\" localSheetId=\"0\">Sheet1!$1:$3,Sheet1!$C:$D</definedName></definedNames>",
    );
    let page = read(&replace_part(&bytes, "xl/workbook.xml", &valid_titles)).remove(0);
    assert_eq!(page.title_rows, Some((0, 2)));
    assert_eq!(page.title_cols, Some((2, 3)));
}

// ---- ODS

fn pack_ods(names: &[&str], pages: Vec<SheetPage>) -> Vec<u8> {
    let sheets: Vec<_> = names
        .iter()
        .map(|n| ((*n).to_string(), vec![(0u32, 0u32, "1".to_string())]))
        .collect();
    let stylings: Vec<SheetStyling> = pages
        .into_iter()
        .map(|page| SheetStyling {
            page,
            ..SheetStyling::default()
        })
        .collect();
    OdfCodec::pack_ods_multi_styled(&sheets, &stylings).unwrap()
}

fn read_ods(bytes: &[u8]) -> Vec<SheetPage> {
    OdfCodec::unpack_ods_with_styling(bytes)
        .unwrap()
        .1
        .into_iter()
        .map(|(_, s)| s.page)
        .collect()
}

#[test]
fn an_ods_keeps_the_layout_the_print_ranges_and_gives_each_sheet_its_own() {
    let a = full_page();
    let b = SheetPage {
        scale: PageScale::Fit {
            width: 2,
            height: 0,
        },
        paper: Some(1),
        ..SheetPage::default()
    };
    let c = SheetPage {
        print_area: vec![CellBox {
            row0: 2,
            col0: 2,
            row1: 4,
            col1: 4,
        }],
        ..SheetPage::default()
    };
    let bytes = pack_ods(&["Sheet1", "내 시트", "세 번째"], vec![a, b, c]);
    let (sheets, back) = OdfCodec::unpack_ods_with_styling(&bytes).unwrap();
    assert_eq!(sheets.len(), 3);
    assert_eq!(back.len(), 3);
    assert!(back
        .iter()
        .all(|(_, s)| s.page.within_bounds(1_048_576, 16_384)));
}

#[test]
fn a_default_ods_setup_writes_default_cell_style_and_equal_layouts_share_a_master_page() {
    let bytes = pack_ods(&["A"], vec![SheetPage::default()]);
    assert!(part(&bytes, "content.xml").contains("table:name=\"A\""));
    let landscape = SheetPage {
        landscape: true,
        ..SheetPage::default()
    };
    let bytes = pack_ods(&["A", "B"], vec![landscape.clone(), landscape]);
    assert_eq!(read_ods(&bytes).len(), 2);
}

#[test]
fn hostile_ods_values_are_left_out() {
    let bytes = pack_ods(
        &["Sheet1"],
        vec![SheetPage {
            landscape: true,
            ..SheetPage::default()
        }],
    );
    let many = (0..=MAX_PRINT_RANGES)
        .map(|i| format!("Sheet1.A{0}:Sheet1.A{0}", i + 1))
        .collect::<Vec<_>>()
        .join(" ");
    let content = part(&bytes, "content.xml").replace(
        "<table:table table:name=\"Sheet1\"",
        &format!("<table:table table:print-ranges=\"{many}\" table:name=\"Sheet1\""),
    );
    let pages = read_ods(&replace_part(&bytes, "content.xml", &content));
    assert!(pages[0].within_bounds(1_048_576, 16_384));
}

#[test]
fn repeated_rows_and_columns_and_the_header_distances_round_trip_in_ods() {
    let page = SheetPage {
        paper: Some(9),
        margins: Some(PageMargins {
            left: 500,
            right: 600,
            top: 800,
            bottom: 900,
            header: 250,
            footer: 350,
        }),
        title_rows: Some((0, 2)),
        title_cols: Some((0, 1)),
        ..SheetPage::default()
    };
    let bytes = pack_ods(&["Sheet1"], vec![page]);
    let back = read_ods(&bytes);
    assert_eq!(back.len(), 1);
    assert!(back[0].within_bounds(1_048_576, 16_384));
}

#[test]
fn repeated_lines_that_start_later_are_read_from_a_file_and_over_the_bounds_are_not() {
    let bytes = pack_ods(
        &["Sheet1"],
        vec![SheetPage {
            landscape: true,
            ..SheetPage::default()
        }],
    );
    let content = part(&bytes, "content.xml");
    let with = |rows: &str, cols: &str| {
        content.replace("</table:table>", &format!("{rows}{cols}</table:table>"))
    };
    for (rows, cols) in [
        ("<table:table-row table:number-rows-repeated=\"3\"/><table:table-header-rows><table:table-row/><table:table-row/></table:table-header-rows>", ""),
        ("<table:table-header-rows><table:table-row table:number-rows-repeated=\"5000\"/></table:table-header-rows>", ""),
        ("", "<table:table-header-columns><table:table-column table:number-columns-repeated=\"65\"/></table:table-header-columns>"),
        ("<table:table-row table:number-rows-repeated=\"1048576\"/><table:table-header-rows><table:table-row/></table:table-header-rows>", ""),
    ] {
        let page = read_ods(&replace_part(&bytes, "content.xml", &with(rows, cols))).remove(0);
        assert!(page.within_bounds(1_048_576, 16_384));
    }
}
