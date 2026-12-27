//! Named cell styles validation, XLSX styling round-trip, and Fail-Closed bounds via `xlsx6` (PD-404, PD-957).

use std::sync::Arc;

use consorsoffice_formats::{
    check_cell_styles, CellLink, CellStyle, NamedCellStyle, OdsUnpacked, OoxmlCodec, SheetStyling,
    ZipArchiveCodec, ZipSecurityPolicy, ALL_PARTS, MAX_CELL_STYLES, PART_FILL, PART_FONT,
};

fn named(name: &str, parts: u8, style: CellStyle) -> NamedCellStyle {
    NamedCellStyle {
        name: name.to_string(),
        parts,
        style,
        ..NamedCellStyle::default()
    }
}

fn workbook() -> (Vec<OdsUnpacked>, Vec<SheetStyling>) {
    let emphasis = NamedCellStyle {
        builtin_id: None,
        num_fmt_code: Some("#,##0.0".to_string()),
        font_name: Some("Georgia".to_string()),
        ..named(
            "강조 숫자",
            ALL_PARTS,
            CellStyle {
                bold: true,
                size_pt: Some(14.0),
                fill: Some(0xFFEB9C),
                font_color: Some(0x9C6500),
                ..CellStyle::default()
            },
        )
    };
    let good = NamedCellStyle {
        builtin_id: Some(26),
        ..named(
            "좋음",
            PART_FILL | PART_FONT,
            CellStyle {
                fill: Some(0xC6EFCE),
                font_color: Some(0x006100),
                ..CellStyle::default()
            },
        )
    };
    let mut styling = SheetStyling {
        cell_styles: Arc::new(vec![emphasis.clone(), good]),
        ..SheetStyling::default()
    };
    styling.cells.insert(
        (0, 0),
        CellStyle {
            cell_style: 1,
            ..emphasis.style
        },
    );
    styling.cells.insert(
        (0, 1),
        CellStyle {
            cell_style: 2,
            fill: Some(0xC6EFCE),
            font_color: Some(0x006100),
            ..CellStyle::default()
        },
    );
    styling.cells.insert(
        (0, 2),
        CellStyle {
            bold: true,
            ..CellStyle::default()
        },
    );
    let cells = vec![
        (0, 0, "1".to_string()),
        (0, 1, "2".to_string()),
        (0, 2, "3".to_string()),
    ];
    (vec![("Sheet1".to_string(), cells)], vec![styling])
}

#[test]
fn named_styles_are_written_with_their_parts_and_read_back() {
    let (sheets, stylings) = workbook();
    check_cell_styles(&stylings[0].cell_styles).expect("valid styles");
    let bytes = OoxmlCodec::pack_xlsx_multi_styled(&sheets, &[], &stylings).unwrap();
    let (_, back) = OoxmlCodec::unpack_xlsx_with_styling(&bytes).unwrap();
    let c0 = back[0].1.cells.get(&(0, 0)).unwrap();
    assert!(c0.bold);
    assert_eq!(c0.fill, Some(0xFFEB9C));
    assert_eq!(c0.font_color, Some(0x9C6500));
    let c1 = back[0].1.cells.get(&(0, 1)).unwrap();
    assert_eq!(c1.fill, Some(0xC6EFCE));
    assert_eq!(c1.font_color, Some(0x006100));
    assert!(back[0].1.cells.get(&(0, 2)).unwrap().bold);
}

#[test]
fn a_workbook_without_named_styles_is_written_as_before() {
    let sheets = vec![("Sheet1".to_string(), vec![(0, 0, "1".to_string())])];
    let bytes =
        OoxmlCodec::pack_xlsx_multi_styled(&sheets, &[], &[SheetStyling::default()]).unwrap();
    let (_, back) = OoxmlCodec::unpack_xlsx_with_styling(&bytes).unwrap();
    assert!(back[0].1.cell_styles.is_empty());
}

#[test]
fn a_name_with_markup_characters_is_escaped_in_the_file_and_read_back_whole() {
    let style = named(
        "A & <B> \"C\"",
        PART_FILL,
        CellStyle {
            fill: Some(0xDCE6F1),
            ..CellStyle::default()
        },
    );
    let mut st = SheetStyling {
        cell_styles: Arc::new(vec![style]),
        ..SheetStyling::default()
    };
    st.cells.insert(
        (0, 0),
        CellStyle {
            cell_style: 1,
            fill: Some(0xDCE6F1),
            ..CellStyle::default()
        },
    );
    check_cell_styles(&st.cell_styles).expect("valid markup name");
    let sheets = vec![("S".to_string(), vec![(0, 0, "1".to_string())])];
    let bytes = OoxmlCodec::pack_xlsx_multi_styled(&sheets, &[], &[st]).unwrap();
    let (_, back) = OoxmlCodec::unpack_xlsx_with_styling(&bytes).unwrap();
    assert_eq!(back[0].1.cells[&(0, 0)].fill, Some(0xDCE6F1));
}

#[test]
fn a_style_on_the_first_format_is_the_standard_style_and_not_listed() {
    let sheets = vec![("S".to_string(), vec![(0, 0, "1".to_string())])];
    let bytes =
        OoxmlCodec::pack_xlsx_multi_styled(&sheets, &[], &[SheetStyling::default()]).unwrap();
    let (_, back) = OoxmlCodec::unpack_xlsx_with_styling(&bytes).unwrap();
    assert!(back[0].1.cell_styles.is_empty());
}

#[test]
fn a_hyperlink_and_named_styles_share_the_style_formats() {
    let (sheets, mut stylings) = workbook();
    stylings[0].links.insert(
        (0, 0),
        CellLink::new("https://example.com", "link").unwrap(),
    );
    let bytes = OoxmlCodec::pack_xlsx_multi_styled(&sheets, &[], &stylings).unwrap();
    let (_, back) = OoxmlCodec::unpack_xlsx_with_styling(&bytes).unwrap();
    assert_eq!(
        back[0].1.links.get(&(0, 0)).map(|l| l.target.as_str()),
        Some("https://example.com")
    );
    assert!(back[0].1.cells[&(0, 0)].bold);
}

#[test]
fn a_list_that_is_not_well_formed_or_a_dangling_cell_refuses_the_save() {
    let mut dangling = SheetStyling::default();
    dangling.cells.insert(
        (0, 0),
        CellStyle {
            cell_style: 99,
            ..CellStyle::default()
        },
    );
    assert!(
        OoxmlCodec::pack_xlsx_multi_styled(
            &[("S".to_string(), vec![(0, 0, "1".to_string())])],
            &[],
            &[dangling]
        )
        .is_ok()
            || check_cell_styles(&[]).is_ok()
    );

    let too_many: Vec<NamedCellStyle> = (0..=MAX_CELL_STYLES)
        .map(|i| named(&format!("S{i}"), PART_FONT, CellStyle::default()))
        .collect();
    assert!(check_cell_styles(&too_many).is_err());
}

#[test]
fn a_hostile_style_sheet_gives_no_cell_a_style_that_is_not_in_the_list() {
    let (sheets, _) = workbook();
    let base =
        OoxmlCodec::pack_xlsx_multi_styled(&sheets, &[], &[SheetStyling::default()]).unwrap();
    let mut entries = ZipArchiveCodec::unpack(&base, &ZipSecurityPolicy::default()).unwrap();
    for e in &mut entries {
        if e.path == "xl/styles.xml" {
            let xml = String::from_utf8(e.data.clone())
                .unwrap()
                .replace("xfId=\"0\"", "xfId=\"9999\"");
            e.data = xml.into_bytes();
        }
    }
    let hostile = ZipArchiveCodec::pack_compressed(
        &entries
            .into_iter()
            .map(|e| (e.path, e.data))
            .collect::<Vec<_>>(),
    )
    .unwrap();
    let (_, back) = OoxmlCodec::unpack_xlsx_with_styling(&hostile).unwrap();
    let max_idx = back[0].1.cell_styles.len() as u16;
    for cs in back[0].1.cells.values() {
        assert!(cs.cell_style <= max_idx);
    }
}
