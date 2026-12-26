//! The page setup of a worksheet (paper, orientation, margins, scale, centring, grid lines and headings, print
//! area, repeated rows and columns) survives XLSX and ODS round trips and hostile files cannot widen it (PD-213).

use std::collections::BTreeMap;

use consorsoffice_formats::{
    deflate_zlib, pack_cell_pos, CellBox, HeaderFooter, HeaderFooterPicture, HfPreset, HfSides,
    HfSlot, IeeeCrc32, OdfCodec, OoxmlCodec, PageMargins, PageScale, RichImage, SheetCellNote,
    SheetPage, SheetStyling, ZipArchiveCodec, ZipSecurityPolicy, MAX_PRINT_RANGES, MAX_TITLE_ROWS,
    PAPER_A3,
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
        first_page_number: Some(3),
        print_quality: Some(300),
        header_footer: Some(HeaderFooter {
            header: HfSides {
                left: "왼쪽 &[페이지]".to_string(),
                center: "가운데".to_string(),
                right: "&[날짜]".to_string(),
            },
            footer: HfSides {
                left: String::new(),
                center: "&[페이지] / &[전체 페이지 수]".to_string(),
                right: String::new(),
            },
            even_header: HfSides {
                left: "짝수 왼쪽".to_string(),
                center: String::new(),
                right: "&[시간]".to_string(),
            },
            even_footer: HfSides {
                left: String::new(),
                center: "짝수 바닥글".to_string(),
                right: String::new(),
            },
            first_header: HfSides {
                left: "첫 머리글".to_string(),
                center: String::new(),
                right: String::new(),
            },
            first_footer: HfSides {
                left: String::new(),
                center: String::new(),
                right: "첫 바닥글".to_string(),
            },
            header_preset: None,
            footer_preset: None,
            even_header_preset: None,
            even_footer_preset: None,
            first_header_preset: None,
            first_footer_preset: None,
            first_page_different: true,
            odd_even_different: true,
            scale_with_doc: false,
            align_with_margins: false,
            pictures: BTreeMap::new(),
        }),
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
    assert!(sheet.contains("<printOptions horizontalCentered=\"1\" verticalCentered=\"1\" headings=\"1\" gridLines=\"1\"/>"), "{sheet}");
    assert!(sheet.contains("<pageMargins left=\"0.5\" right=\"0.6\" top=\"0.8\" bottom=\"0.9\" header=\"0.25\" footer=\"0.35\"/>"), "{sheet}");
    assert!(
        sheet.contains("<pageSetup paperSize=\"8\" scale=\"85\" orientation=\"landscape\" firstPageNumber=\"3\" horizontalDpi=\"300\" verticalDpi=\"300\"/>"),
        "{sheet}"
    );
    let book = part(&bytes, "xl/workbook.xml");
    assert!(book.contains("<definedName name=\"_xlnm.Print_Area\" localSheetId=\"0\">Sheet1!$A$1:$D$10,Sheet1!$F$15</definedName>"), "{book}");
    assert!(book.contains("<definedName name=\"_xlnm.Print_Titles\" localSheetId=\"0\">Sheet1!$A:$A,Sheet1!$1:$2</definedName>"), "{book}");
    assert!(
        sheet.contains("<rowBreaks count=\"2\" manualBreakCount=\"2\"><brk id=\"20\" max=\"16383\" man=\"1\"/><brk id=\"45\" max=\"16383\" man=\"1\"/></rowBreaks><colBreaks count=\"1\" manualBreakCount=\"1\"><brk id=\"4\" max=\"1048575\" man=\"1\"/></colBreaks>"),
        "{sheet}"
    );
    assert!(
        sheet.contains("<evenHeader>&amp;L짝수 왼쪽&amp;R&amp;T</evenHeader>"),
        "{sheet}"
    );
    assert!(
        sheet.contains("<firstFooter>&amp;R첫 바닥글</firstFooter>"),
        "{sheet}"
    );
    assert_eq!(read(&bytes), vec![full_page()]);
    assert_eq!(read(&pack(&["Sheet1"], read(&bytes))), vec![full_page()]);
}

#[test]
fn only_the_breaks_a_user_set_are_read_and_a_hostile_list_is_bounded() {
    let bytes = pack(&["Sheet1"], vec![SheetPage::default()]);
    let sheet = "<?xml version=\"1.0\"?><worksheet xmlns=\"http://schemas.openxmlformats.org/spreadsheetml/2006/main\"><sheetData/>\
        <rowBreaks count=\"4\" manualBreakCount=\"2\"><brk id=\"10\" max=\"16383\" man=\"1\"/><brk id=\"20\" max=\"16383\"/>\
        <brk id=\"5\" max=\"16383\" man=\"1\"/><brk id=\"5\" man=\"1\"/><brk id=\"0\" man=\"1\"/><brk id=\"9999999\" man=\"1\"/></rowBreaks>\
        <colBreaks><brk id=\"3\" man=\"1\"/></colBreaks></worksheet>";
    let page = read(&replace_part(&bytes, "xl/worksheets/sheet1.xml", sheet)).remove(0);
    assert_eq!(
        page.row_breaks,
        vec![5, 10],
        "sorted, once, without the program's own and the ones outside the sheet"
    );
    assert_eq!(page.col_breaks, vec![3]);
    let many: String = (1..=3000)
        .map(|i| format!("<brk id=\"{i}\" man=\"1\"/>"))
        .collect();
    let hostile = format!("<?xml version=\"1.0\"?><worksheet xmlns=\"http://schemas.openxmlformats.org/spreadsheetml/2006/main\"><sheetData/><rowBreaks>{many}</rowBreaks></worksheet>");
    let page = read(&replace_part(&bytes, "xl/worksheets/sheet1.xml", &hostile)).remove(0);
    assert!(page.row_breaks.len() <= consorsoffice_formats::MAX_PAGE_BREAKS);
    assert!(page.within_bounds(1_048_576, 16_384));
    // ids outside the sheet come first and must not crowd out the valid ones that follow
    let outside: String = (0..3000)
        .map(|i| format!("<brk id=\"{}\" man=\"1\"/>", 2_000_000 + i))
        .collect();
    let crowded = format!("<?xml version=\"1.0\"?><worksheet xmlns=\"http://schemas.openxmlformats.org/spreadsheetml/2006/main\"><sheetData/><rowBreaks>{outside}<brk id=\"7\" man=\"1\"/><brk id=\"0\" man=\"1\"/></rowBreaks></worksheet>");
    let page = read(&replace_part(&bytes, "xl/worksheets/sheet1.xml", &crowded)).remove(0);
    assert_eq!(page.row_breaks, vec![7]);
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
    assert!(
        sheet.contains("<sheetPr><pageSetUpPr fitToPage=\"1\"/></sheetPr>"),
        "{sheet}"
    );
    assert!(
        sheet.contains("<pageSetup fitToWidth=\"1\" fitToHeight=\"0\"/>"),
        "{sheet}"
    );
    assert_eq!(read(&bytes), vec![page]);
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
        book.contains("localSheetId=\"0\">&apos;내 시트&apos;!$B$2:$D$4<"),
        "{book}"
    );
    assert!(
        book.contains("localSheetId=\"1\">&apos;It&apos;&apos;s&apos;!$A$1<"),
        "{book}"
    );
    assert_eq!(read(&bytes), vec![a, b]);
}

#[test]
fn a_default_setup_writes_nothing() {
    let bytes = pack(&["Sheet1"], vec![SheetPage::default()]);
    let sheet = part(&bytes, "xl/worksheets/sheet1.xml");
    assert!(
        !sheet.contains("pageSetup")
            && !sheet.contains("pageMargins")
            && !sheet.contains("printOptions"),
        "{sheet}"
    );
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
    assert_eq!(page.margins, None, "a negative margin drops all of them");
    assert_eq!(page.paper, None);
    assert_eq!(
        page.scale,
        PageScale::Percent(100),
        "a scale out of 10 to 400 is the default"
    );
    assert!(page.landscape);
    let big = "<?xml version=\"1.0\"?><worksheet xmlns=\"http://schemas.openxmlformats.org/spreadsheetml/2006/main\"><sheetPr><pageSetUpPr fitToPage=\"1\"/></sheetPr><sheetData/>\
        <pageSetup fitToWidth=\"60000\" scale=\"30\"/></worksheet>";
    assert_eq!(
        read(&replace_part(&bytes, "xl/worksheets/sheet1.xml", big))
            .remove(0)
            .scale,
        PageScale::Percent(30)
    );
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
    let titles_cols = format!("Sheet1!$A:${}", "BZ");
    for (names, expect_area, expect_rows, expect_cols) in [
        (format!("<definedNames><definedName name=\"_xlnm.Print_Area\" localSheetId=\"0\">{many}</definedName></definedNames>"), 0usize, None, None),
        (format!("<definedNames><definedName name=\"_xlnm.Print_Titles\" localSheetId=\"0\">{titles_rows},{titles_cols}</definedName></definedNames>"), 0, None, None),
        // a range on another sheet, a missing local sheet, a malformed range and a reversed one
        ("<definedNames><definedName name=\"_xlnm.Print_Area\" localSheetId=\"0\">Other!$A$1:$B$2,Sheet1!$ZZZZ$1,Sheet1!$C$5:$A$1</definedName></definedNames>".to_string(), 1, None, None),
        ("<definedNames><definedName name=\"_xlnm.Print_Area\">Sheet1!$A$1</definedName><definedName name=\"_xlnm.Print_Area\" localSheetId=\"7\">Sheet1!$A$1</definedName></definedNames>".to_string(), 0, None, None),
        ("<definedNames><definedName name=\"_xlnm.Print_Titles\" localSheetId=\"0\">Sheet1!$1:$3,Sheet1!$C:$D</definedName></definedNames>".to_string(), 0, Some((0, 2)), Some((2, 3))),
    ] {
        let patched = book.replace("</sheets>", &format!("</sheets>{names}"));
        let page = read(&replace_part(&bytes, "xl/workbook.xml", &patched)).remove(0);
        assert_eq!(page.print_area.len(), expect_area, "{names}");
        assert_eq!(page.title_rows, expect_rows, "{names}");
        assert_eq!(page.title_cols, expect_cols, "{names}");
    }
}

fn png_chunk(kind: &[u8; 4], data: &[u8]) -> Vec<u8> {
    let mut out = (data.len() as u32).to_be_bytes().to_vec();
    out.extend_from_slice(kind);
    out.extend_from_slice(data);
    let crc = IeeeCrc32::update(IeeeCrc32::checksum(kind), data);
    out.extend_from_slice(&crc.to_be_bytes());
    out
}

fn tiny_png() -> Vec<u8> {
    let mut out = b"\x89PNG\r\n\x1a\n".to_vec();
    let mut ihdr = Vec::with_capacity(13);
    ihdr.extend_from_slice(&1u32.to_be_bytes());
    ihdr.extend_from_slice(&1u32.to_be_bytes());
    ihdr.extend_from_slice(&[8, 6, 0, 0, 0]);
    out.extend_from_slice(&png_chunk(b"IHDR", &ihdr));
    let idat = deflate_zlib(&[0, 12, 34, 56, 255]);
    out.extend_from_slice(&png_chunk(b"IDAT", &idat));
    out.extend_from_slice(&png_chunk(b"IEND", &[]));
    out
}

#[test]
fn a_header_footer_picture_round_trips_through_xlsx_vml() {
    let mut image = RichImage::new(tiny_png(), "").unwrap();
    image.set_display_emu(914_400, 457_200).unwrap();
    let page = SheetPage {
        header_footer: Some(HeaderFooter {
            header: HfSides {
                center: "&[그림]".to_string(),
                ..HfSides::default()
            },
            pictures: BTreeMap::from([(
                HfSlot::HeaderCenter,
                HeaderFooterPicture {
                    image: image.clone(),
                    brightness: 25,
                },
            )]),
            ..HeaderFooter::default()
        }),
        ..SheetPage::default()
    };
    let bytes = pack(&["Sheet1"], vec![page.clone()]);
    let sheet = part(&bytes, "xl/worksheets/sheet1.xml");
    assert!(sheet.contains("<legacyDrawingHF xmlns:r="), "{sheet}");
    assert!(sheet.contains("r:id=\"rIdHF1\""), "{sheet}");
    let vml = part(&bytes, "xl/drawings/vmlDrawingHF1.vml");
    assert!(vml.contains("id=\"CH1\""), "{vml}");
    assert!(vml.contains("o:idmap v:ext=\"edit\" data=\"2\""), "{vml}");
    assert!(vml.contains("o:spid=\"_x0000_s2049\""), "{vml}");
    assert!(vml.contains("o:relid=\"rId1\""), "{vml}");
    assert!(part(&bytes, "xl/drawings/_rels/vmlDrawingHF1.vml.rels").contains("../media/"));
    assert!(part(&bytes, "[Content_Types].xml").contains("Extension=\"vml\""));
    let got = read(&bytes).remove(0);
    let hf = got.header_footer.expect("header footer");
    assert_eq!(hf.header, page.header_footer.as_ref().unwrap().header);
    let picture = hf.pictures.get(&HfSlot::HeaderCenter).expect("picture");
    assert_eq!(picture.image.display_emu(), (914_400, 457_200));
    assert_eq!(picture.image.bytes(), image.bytes());
    assert_eq!(picture.brightness, 25);
}

#[test]
fn several_header_footer_pictures_round_trip_through_xlsx_vml_by_slot() {
    let mut image = RichImage::new(tiny_png(), "").unwrap();
    image.set_display_emu(914_400, 457_200).unwrap();
    let mut second = RichImage::new(tiny_png(), "").unwrap();
    second.set_display_emu(457_200, 914_400).unwrap();
    let page = SheetPage {
        header_footer: Some(HeaderFooter {
            header: HfSides {
                left: "&[그림]".to_string(),
                center: String::new(),
                right: "&[그림]".to_string(),
            },
            footer: HfSides {
                left: String::new(),
                center: "&[그림]".to_string(),
                right: String::new(),
            },
            even_header: HfSides {
                left: "&[그림]".to_string(),
                ..HfSides::default()
            },
            first_footer: HfSides {
                right: "&[그림]".to_string(),
                ..HfSides::default()
            },
            pictures: BTreeMap::from([
                (
                    HfSlot::HeaderLeft,
                    HeaderFooterPicture {
                        image: image.clone(),
                        brightness: 0,
                    },
                ),
                (
                    HfSlot::HeaderRight,
                    HeaderFooterPicture {
                        image: second.clone(),
                        brightness: -40,
                    },
                ),
                (
                    HfSlot::FooterCenter,
                    HeaderFooterPicture {
                        image: image.clone(),
                        brightness: 25,
                    },
                ),
                (
                    HfSlot::EvenHeaderLeft,
                    HeaderFooterPicture {
                        image: second.clone(),
                        brightness: 0,
                    },
                ),
                (
                    HfSlot::FirstFooterRight,
                    HeaderFooterPicture {
                        image: image.clone(),
                        brightness: 10,
                    },
                ),
            ]),
            ..HeaderFooter::default()
        }),
        ..SheetPage::default()
    };
    let bytes = pack(&["Sheet1"], vec![page.clone()]);
    let vml = part(&bytes, "xl/drawings/vmlDrawingHF1.vml");
    for id in ["LH1", "RH1", "CF1", "LEH1", "RFF1"] {
        assert!(vml.contains(&format!("id=\"{id}\"")), "{id}: {vml}");
    }
    let rels = part(&bytes, "xl/drawings/_rels/vmlDrawingHF1.vml.rels");
    assert!(
        rels.contains("Id=\"rId1\"") && rels.contains("Id=\"rId5\""),
        "{rels}"
    );
    let got = read(&bytes).remove(0);
    let hf = got.header_footer.expect("header footer");
    assert_eq!(hf.pictures.len(), 5);
    assert_eq!(hf.pictures[&HfSlot::HeaderRight].brightness, -40);
    assert_eq!(
        hf.pictures[&HfSlot::FooterCenter].image.display_emu(),
        (914_400, 457_200)
    );
    assert_eq!(
        hf.pictures[&HfSlot::EvenHeaderLeft].image.display_emu(),
        (457_200, 914_400)
    );
    assert!(hf.pictures.contains_key(&HfSlot::FirstFooterRight));
}

#[test]
fn header_footer_vml_shape_maps_avoid_notes_and_other_sheets() {
    let mut image = RichImage::new(tiny_png(), "").unwrap();
    image.set_display_emu(914_400, 457_200).unwrap();
    let page = SheetPage {
        header_footer: Some(HeaderFooter {
            header: HfSides {
                center: "&[그림]".to_string(),
                ..HfSides::default()
            },
            pictures: BTreeMap::from([(
                HfSlot::HeaderCenter,
                HeaderFooterPicture {
                    image: image.clone(),
                    brightness: 0,
                },
            )]),
            ..HeaderFooter::default()
        }),
        ..SheetPage::default()
    };
    let note = |text: &str| {
        BTreeMap::from([(
            pack_cell_pos(0, 0),
            SheetCellNote {
                author: String::new(),
                text: text.to_string(),
                visible: false,
            },
        )])
    };
    let sheets = vec![
        ("Sheet1".to_string(), vec![(0u32, 0u32, "1".to_string())]),
        ("Sheet2".to_string(), vec![(0u32, 0u32, "2".to_string())]),
    ];
    let stylings = vec![
        SheetStyling {
            page: page.clone(),
            notes: note("first"),
            ..SheetStyling::default()
        },
        SheetStyling {
            page: page.clone(),
            notes: note("second"),
            ..SheetStyling::default()
        },
    ];
    let bytes = OoxmlCodec::pack_xlsx_multi_styled(&sheets, &[], &stylings).unwrap();
    let entries = ZipArchiveCodec::unpack(&bytes, &ZipSecurityPolicy::default()).unwrap();
    let vmls: Vec<_> = entries
        .iter()
        .filter(|e| e.path.ends_with(".vml"))
        .map(|e| (e.path.as_str(), std::str::from_utf8(&e.data).unwrap()))
        .collect();
    assert_eq!(vmls.len(), 4, "{vmls:?}");
    let mut maps = std::collections::BTreeSet::new();
    let mut spids = std::collections::BTreeSet::new();
    for (path, xml) in &vmls {
        let map_id: u32 = xml
            .split("<o:idmap")
            .nth(1)
            .and_then(|s| s.split("data=\"").nth(1))
            .and_then(|s| s.split('"').next())
            .unwrap_or_else(|| panic!("idmap in {path}: {xml}"))
            .parse()
            .unwrap();
        assert!(
            maps.insert(map_id),
            "duplicate VML shape map {map_id} ({path})"
        );
        let mut shapes = 0usize;
        for chunk in xml.split("_x0000_s").skip(1) {
            let digits: String = chunk.chars().take_while(char::is_ascii_digit).collect();
            let spid: u32 = digits.parse().unwrap();
            assert_eq!(
                spid / 1024,
                map_id,
                "shape {spid} does not belong to idmap {map_id} in {path}"
            );
            assert!(
                spids.insert(spid),
                "duplicate VML shape id {spid} in {path}"
            );
            shapes += 1;
        }
        assert!(shapes >= 1, "no shapes in {path}: {xml}");
    }
    assert_eq!(maps, [1, 2, 3, 4].into_iter().collect());
    assert_eq!(spids, [1025, 2049, 3073, 4097].into_iter().collect());
    let (_, out) = OoxmlCodec::unpack_xlsx_with_styling(&bytes).unwrap();
    for (i, (_, styling)) in out.iter().enumerate() {
        let hf = styling.page.header_footer.as_ref().expect("header footer");
        assert_eq!(
            hf.pictures[&HfSlot::HeaderCenter].image.bytes(),
            image.bytes()
        );
        assert_eq!(styling.notes.len(), 1, "sheet {}", i + 1);
    }
}

#[test]
fn drawing_hf_alongside_legacy_vml_is_ignored_and_does_not_survive_round_trip() {
    let mut image = RichImage::new(tiny_png(), "").unwrap();
    image.set_display_emu(914_400, 457_200).unwrap();
    let page = SheetPage {
        header_footer: Some(HeaderFooter {
            header: HfSides {
                center: "&[그림]".to_string(),
                ..HfSides::default()
            },
            pictures: BTreeMap::from([(
                HfSlot::HeaderCenter,
                HeaderFooterPicture {
                    image: image.clone(),
                    brightness: 0,
                },
            )]),
            ..HeaderFooter::default()
        }),
        ..SheetPage::default()
    };
    let bytes = pack(&["Sheet1"], vec![page]);
    let sheet = part(&bytes, "xl/worksheets/sheet1.xml");
    assert!(sheet.contains("<legacyDrawingHF xmlns:r="), "{sheet}");
    let drawing_hf = "<drawingHF xmlns:r=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships\" r:id=\"rIdDrawHF\" cho=\"7\"/>";
    let parallel = sheet.replacen(
        "<legacyDrawingHF ",
        &format!("{drawing_hf}<legacyDrawingHF "),
        1,
    );
    let got = read(&replace_part(&bytes, "xl/worksheets/sheet1.xml", &parallel)).remove(0);
    let hf = got.header_footer.as_ref().expect("header footer");
    assert_eq!(
        hf.pictures.len(),
        1,
        "legacyDrawingHF remains the only picture source"
    );
    assert_eq!(
        hf.pictures[&HfSlot::HeaderCenter].image.display_emu(),
        (914_400, 457_200)
    );
    let rewritten = pack(&["Sheet1"], vec![got]);
    let rewritten_sheet = part(&rewritten, "xl/worksheets/sheet1.xml");
    assert!(
        rewritten_sheet.contains("<legacyDrawingHF xmlns:r="),
        "{rewritten_sheet}"
    );
    assert!(
        !rewritten_sheet.contains("<drawingHF"),
        "parallel drawingHF is dropped on round trip: {rewritten_sheet}"
    );

    let start = sheet
        .find("<legacyDrawingHF ")
        .expect("legacyDrawingHF tag");
    let end = start + sheet[start..].find("/>").expect("closed tag") + 2;
    let only_drawing_hf = format!("{}{drawing_hf}{}", &sheet[..start], &sheet[end..]);
    let got = read(&replace_part(
        &bytes,
        "xl/worksheets/sheet1.xml",
        &only_drawing_hf,
    ))
    .remove(0);
    assert!(
        got.header_footer
            .expect("header footer")
            .pictures
            .is_empty(),
        "drawingHF alone is not a picture source"
    );
}

#[test]
fn a_legacy_single_xlsx_picture_follows_the_token_slot() {
    let mut image = RichImage::new(tiny_png(), "").unwrap();
    image.set_display_emu(914_400, 457_200).unwrap();
    let page = SheetPage {
        header_footer: Some(HeaderFooter {
            header: HfSides {
                left: String::new(),
                center: "&[그림]".to_string(),
                right: String::new(),
            },
            pictures: BTreeMap::from([(
                HfSlot::HeaderLeft,
                HeaderFooterPicture {
                    image: image.clone(),
                    brightness: 0,
                },
            )]),
            ..HeaderFooter::default()
        }),
        ..SheetPage::default()
    };
    let bytes = pack(&["Sheet1"], vec![page]);
    assert!(part(&bytes, "xl/drawings/vmlDrawingHF1.vml").contains("id=\"LH1\""));
    let hf = read(&bytes).remove(0).header_footer.expect("header footer");
    assert!(!hf.pictures.contains_key(&HfSlot::HeaderLeft));
    let picture = hf
        .pictures
        .get(&HfSlot::HeaderCenter)
        .expect("the legacy picture follows the token slot");
    assert_eq!(picture.image.bytes(), image.bytes());
}

#[test]
fn hostile_header_footer_text_and_picture_are_bounded() {
    let bytes = pack(&["Sheet1"], vec![SheetPage::default()]);
    let long = "가".repeat(5000);
    let sheet = format!("<?xml version=\"1.0\"?><worksheet xmlns=\"http://schemas.openxmlformats.org/spreadsheetml/2006/main\"><sheetData/><headerFooter><oddHeader>&amp;C{esc}</oddHeader></headerFooter></worksheet>", esc=long);
    let page = read(&replace_part(&bytes, "xl/worksheets/sheet1.xml", &sheet)).remove(0);
    let hf = page.header_footer.expect("header footer");
    assert!(hf.header.center.chars().count() <= 255);
    let broken = "<?xml version=\"1.0\"?><worksheet xmlns=\"http://schemas.openxmlformats.org/spreadsheetml/2006/main\"><sheetData/><headerFooter><oddHeader>&amp;C&amp;X&amp;G</oddHeader></headerFooter></worksheet>";
    let page = read(&replace_part(&bytes, "xl/worksheets/sheet1.xml", broken)).remove(0);
    assert_eq!(page.header_footer.unwrap().header.center, "&X&[그림]");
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
    let mut a = full_page();
    if let Some(hf) = a.header_footer.as_mut() {
        hf.header_preset = Some(HfPreset::Page);
        hf.footer_preset = Some(HfPreset::PageTotal);
    }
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
    let bytes = pack_ods(
        &["Sheet1", "내 시트", "세 번째"],
        vec![a.clone(), b.clone(), c.clone()],
    );
    assert_eq!(read_ods(&bytes), vec![a.clone(), b, c]);
    let content = part(&bytes, "content.xml");
    assert!(
        content.contains("table:print-ranges=\"Sheet1.A1:Sheet1.D10 Sheet1.F15:Sheet1.F15\""),
        "{content}"
    );
    assert!(part(&bytes, "styles.xml").contains("style:print-orientation=\"landscape\""));
    // The second write of what was read is the same file content.
    let again = pack_ods(
        &["Sheet1"],
        read_ods(&pack_ods(&["Sheet1"], vec![a.clone()])),
    );
    assert_eq!(read_ods(&again), vec![a]);
}

#[test]
fn a_default_ods_setup_writes_default_cell_style_and_equal_layouts_share_a_master_page() {
    let bytes = pack_ods(&["A"], vec![SheetPage::default()]);
    let default_styles = part(&bytes, "styles.xml");
    assert!(
        default_styles.contains(r#"<style:default-style style:family="table-cell">"#),
        "{default_styles}"
    );
    assert_eq!(default_styles.matches("<style:master-page ").count(), 0);
    let landscape = SheetPage {
        landscape: true,
        ..SheetPage::default()
    };
    let bytes = pack_ods(&["A", "B"], vec![landscape.clone(), landscape]);
    assert_eq!(
        part(&bytes, "styles.xml")
            .matches("<style:master-page ")
            .count(),
        1
    );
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
    let styles = part(&bytes, "styles.xml")
        .replace("style:scale-to=\"100%\"", "style:scale-to=\"9000%\"")
        .replace("fo:margin-top=\"19.05mm\"", "fo:margin-top=\"99999in\"");
    let patched = replace_part(&bytes, "styles.xml", &styles);
    let page = read_ods(&patched).remove(0);
    assert_eq!(page.scale, PageScale::Percent(100));
    assert_eq!(page.margins, None, "a margin out of bounds drops them all");
    assert!(page.landscape);
    let many = (0..=MAX_PRINT_RANGES)
        .map(|i| format!("Sheet1.A{0}:Sheet1.A{0}", i + 1))
        .collect::<Vec<_>>()
        .join(" ");
    let content = part(&bytes, "content.xml").replace(
        "<table:table table:name=\"Sheet1\"",
        &format!("<table:table table:print-ranges=\"{many}\" table:name=\"Sheet1\""),
    );
    assert!(
        read_ods(&replace_part(&bytes, "content.xml", &content))[0]
            .print_area
            .is_empty(),
        "too many ranges are not read"
    );
    let odd = part(&bytes, "content.xml").replace("<table:table table:name=\"Sheet1\"", "<table:table table:print-ranges=\"Other.A1:Other.B2 junk Sheet1.ZZZZ9:Sheet1.A1\" table:name=\"Sheet1\"");
    assert_eq!(
        read_ods(&replace_part(&bytes, "content.xml", &odd))[0]
            .print_area
            .len(),
        1,
        "a range of another sheet reads by its cells, junk is dropped"
    );
    // more than one colon outside quotes is not a range and must not swallow the middle sheet prefix
    let chained = part(&bytes, "content.xml").replace("<table:table table:name=\"Sheet1\"", "<table:table table:print-ranges=\"Sheet1.A1:Sheet1.B2:Sheet1.C3 Sheet1.D4:Sheet1.D5\" table:name=\"Sheet1\"");
    assert_eq!(
        read_ods(&replace_part(&bytes, "content.xml", &chained))[0].print_area,
        vec![CellBox::parse("D4:D5").unwrap()],
        "a double-colon token is dropped and the valid token is kept"
    );
}

#[test]
fn header_footer_text_variants_picture_and_brightness_round_trip_in_ods() {
    let mut image = RichImage::new(tiny_png(), "").unwrap();
    image.set_display_emu(914_400, 457_200).unwrap();
    let page = SheetPage {
        paper: Some(9),
        header_footer: Some(HeaderFooter {
            header: HfSides {
                left: "왼쪽 &[페이지]".to_string(),
                center: "가운데".to_string(),
                right: "&[그림]".to_string(),
            },
            footer: HfSides {
                left: String::new(),
                center: "&[페이지] / &[전체 페이지 수]".to_string(),
                right: String::new(),
            },
            even_header: HfSides {
                left: "짝수".to_string(),
                ..HfSides::default()
            },
            even_footer: HfSides {
                right: "짝수 바닥글".to_string(),
                ..HfSides::default()
            },
            first_header: HfSides {
                center: "첫 머리글".to_string(),
                ..HfSides::default()
            },
            first_footer: HfSides {
                left: "첫 바닥글".to_string(),
                ..HfSides::default()
            },
            header_preset: Some(HfPreset::Page),
            footer_preset: Some(HfPreset::PageTotal),
            even_header_preset: Some(HfPreset::Custom),
            even_footer_preset: Some(HfPreset::Custom),
            first_header_preset: Some(HfPreset::Custom),
            first_footer_preset: Some(HfPreset::Custom),
            first_page_different: true,
            odd_even_different: true,
            scale_with_doc: false,
            align_with_margins: false,
            pictures: BTreeMap::from([(
                HfSlot::HeaderRight,
                HeaderFooterPicture {
                    image: image.clone(),
                    brightness: -40,
                },
            )]),
        }),
        ..SheetPage::default()
    };
    let bytes = pack_ods(&["Sheet1"], vec![page.clone()]);
    let styles = part(&bytes, "styles.xml");
    assert!(
        styles.contains("eo:odd-even-different=\"true\""),
        "{styles}"
    );
    assert!(
        styles.contains("eo:first-page-different=\"true\""),
        "{styles}"
    );
    assert!(styles.contains("<style:header-first>"), "{styles}");
    assert!(styles.contains("eo:brightness=\"-40\""), "{styles}");
    assert!(part(&bytes, "META-INF/manifest.xml").contains("Pictures/"));
    let got = read_ods(&bytes).remove(0);
    let hf = got.header_footer.expect("header footer");
    assert_eq!(hf.header, page.header_footer.as_ref().unwrap().header);
    assert_eq!(hf.even_header.left, "짝수");
    assert_eq!(hf.first_footer.left, "첫 바닥글");
    assert_eq!(hf.even_header_preset, Some(HfPreset::Custom));
    assert!(!hf.scale_with_doc);
    let picture = hf.pictures.get(&HfSlot::HeaderRight).expect("picture");
    assert_eq!(picture.brightness, -40);
    assert_eq!(picture.image.bytes(), image.bytes());
    assert_eq!(picture.image.display_emu(), (914_400, 457_200));
    assert_eq!(
        read_ods(&pack_ods(&["Sheet1"], read_ods(&bytes))),
        vec![page]
    );
}

#[test]
fn several_header_footer_pictures_round_trip_in_ods_by_slot() {
    let mut image = RichImage::new(tiny_png(), "").unwrap();
    image.set_display_emu(914_400, 457_200).unwrap();
    let mut other = RichImage::new(tiny_png(), "").unwrap();
    other.set_display_emu(457_200, 914_400).unwrap();
    let page = SheetPage {
        paper: Some(9),
        header_footer: Some(HeaderFooter {
            header: HfSides {
                left: "&[그림]".to_string(),
                center: String::new(),
                right: "&[그림]".to_string(),
            },
            footer: HfSides {
                left: String::new(),
                center: "&[그림]".to_string(),
                right: String::new(),
            },
            first_header: HfSides {
                center: "&[그림]".to_string(),
                ..HfSides::default()
            },
            pictures: BTreeMap::from([
                (
                    HfSlot::HeaderLeft,
                    HeaderFooterPicture {
                        image: image.clone(),
                        brightness: 10,
                    },
                ),
                (
                    HfSlot::HeaderRight,
                    HeaderFooterPicture {
                        image: other.clone(),
                        brightness: -20,
                    },
                ),
                (
                    HfSlot::FooterCenter,
                    HeaderFooterPicture {
                        image: image.clone(),
                        brightness: 0,
                    },
                ),
                (
                    HfSlot::FirstHeaderCenter,
                    HeaderFooterPicture {
                        image: other.clone(),
                        brightness: 30,
                    },
                ),
            ]),
            ..HeaderFooter::default()
        }),
        ..SheetPage::default()
    };
    let bytes = pack_ods(&["Sheet1"], vec![page.clone()]);
    let styles = part(&bytes, "styles.xml");
    assert_eq!(styles.matches("<draw:frame").count(), 4, "{styles}");
    assert!(part(&bytes, "META-INF/manifest.xml").contains("Pictures/"));
    assert_eq!(read_ods(&bytes), vec![page]);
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
    let bytes = pack_ods(&["Sheet1"], vec![page.clone()]);
    let content = part(&bytes, "content.xml");
    assert!(
        content.contains("<table:table-header-rows>")
            && content.contains("<table:table-header-columns>"),
        "{content}"
    );
    assert!(part(&bytes, "styles.xml").contains("eo:header-distance=\"6.35mm\""));
    assert_eq!(read_ods(&bytes), vec![page.clone()]);
    assert_eq!(
        read_ods(&pack_ods(&["Sheet1"], read_ods(&bytes))),
        vec![page]
    );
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
    // rows 4-5 (after three plain rows with a repeat count), columns 3-4
    let foreign = with(
        "<table:table-row table:number-rows-repeated=\"3\"/><table:table-header-rows><table:table-row/><table:table-row/></table:table-header-rows>",
        "",
    );
    let page = read_ods(&replace_part(&bytes, "content.xml", &foreign)).remove(0);
    assert_eq!(
        page.title_rows,
        Some((4, 5)),
        "after the sheet's first row and three more"
    );
    let huge = with("<table:table-header-rows><table:table-row table:number-rows-repeated=\"5000\"/></table:table-header-rows>", "");
    assert_eq!(
        read_ods(&replace_part(&bytes, "content.xml", &huge))
            .remove(0)
            .title_rows,
        None,
        "5000 repeated rows are refused"
    );
    let wide = with("", "<table:table-header-columns><table:table-column table:number-columns-repeated=\"65\"/></table:table-header-columns>");
    assert_eq!(
        read_ods(&replace_part(&bytes, "content.xml", &wide))
            .remove(0)
            .title_cols,
        None
    );
    let groups = with(
        "<table:table-row-group><table:table-row/></table:table-row-group>",
        "",
    );
    assert_eq!(
        read_ods(&replace_part(&bytes, "content.xml", &groups))
            .remove(0)
            .title_rows,
        None,
        "a row group is not a header"
    );
    // header lines placed after a repeated run that already reaches the last row or column are outside the sheet
    let past_rows = with(
        "<table:table-row table:number-rows-repeated=\"1048576\"/><table:table-header-rows><table:table-row/></table:table-header-rows>",
        "",
    );
    assert_eq!(
        read_ods(&replace_part(&bytes, "content.xml", &past_rows))
            .remove(0)
            .title_rows,
        None,
        "repeated rows cannot start past the last row"
    );
    let past_cols = with(
        "",
        "<table:table-column table:number-columns-repeated=\"16384\"/><table:table-header-columns><table:table-column/></table:table-header-columns>",
    );
    assert_eq!(
        read_ods(&replace_part(&bytes, "content.xml", &past_cols))
            .remove(0)
            .title_cols,
        None,
        "repeated columns cannot start past the last column"
    );
}
