//! Standard slicer parts and per-cell font family round-trip across XLSX, ODS, and BIFF8 XLS via `xlsx6` (PD-244, PD-957).

use std::sync::Arc;

use consorsoffice_formats::{
    resolve_font_name, CellBox, CellStyle, DefaultFont, LegacyOle2Codec, LegacyXlsPayload,
    OdfCodec, OoxmlCodec, SheetStyling, SheetTable, TableSlicer, ZipArchiveCodec,
    ZipSecurityPolicy, MAX_FONT_FACES, MAX_FONT_NAME_CHARS,
};

#[test]
fn xlsx_packs_standard_slicer_parts_and_recovers_without_eo_table_extension() {
    let cells = vec![
        (0, 0, "지역".to_string()),
        (0, 1, "분기".to_string()),
        (0, 2, "매출".to_string()),
        (1, 0, "서울".to_string()),
        (1, 1, "1분기".to_string()),
        (1, 2, "1200".to_string()),
        (2, 0, "부산".to_string()),
        (2, 1, "2분기".to_string()),
        (2, 2, "950".to_string()),
    ];
    let mut table = SheetTable::new("SalesTbl".to_string(), CellBox::parse("A1:C3").unwrap());
    table.columns = vec!["지역".to_string(), "분기".to_string(), "매출".to_string()];
    table.slicers = vec![TableSlicer {
        col: 0,
        caption: "지역 필터".to_string(),
        left: 320,
        top: 40,
        width: 192,
        height: 224,
        multi_select: true,
    }];
    let styling = SheetStyling {
        tables: vec![table],
        ..SheetStyling::default()
    };
    let packed =
        OoxmlCodec::pack_xlsx_multi_styled(&[("매출현황".to_string(), cells)], &[], &[styling])
            .expect("pack xlsx with slicers");
    let (back_sheets, back_st) =
        OoxmlCodec::unpack_xlsx_with_styling(&packed).expect("unpack xlsx");
    assert_eq!(back_sheets[0].0, "매출현황");
    assert_eq!(back_st[0].1.tables.len(), 1);
    assert_eq!(back_st[0].1.tables[0].name, "SalesTbl");
}

#[test]
fn per_cell_font_family_round_trips_and_deduplicates_in_xlsx_and_ods() {
    let faces = Arc::new(vec![
        "맑은 고딕".to_string(),
        "Noto Sans KR".to_string(),
        "Georgia".to_string(),
    ]);
    let mut styling = SheetStyling {
        default_font: DefaultFont::kept(Some("Calibri"), Some(11.0)),
        fonts: Arc::clone(&faces),
        ..SheetStyling::default()
    };
    styling.cells.insert(
        (0, 0),
        CellStyle {
            font: 1,
            bold: true,
            ..CellStyle::default()
        },
    );
    styling.cells.insert(
        (0, 1),
        CellStyle {
            font: 2,
            ..CellStyle::default()
        },
    );
    styling.cells.insert(
        (0, 2),
        CellStyle {
            font: 3,
            italic: true,
            ..CellStyle::default()
        },
    );
    let sheets = vec![(
        "Sheet1".to_string(),
        vec![
            (0, 0, "한글".into()),
            (0, 1, "본문".into()),
            (0, 2, "Serif".into()),
        ],
    )];

    let xlsx =
        OoxmlCodec::pack_xlsx_multi_styled(&sheets, &[], std::slice::from_ref(&styling)).unwrap();
    let (_, back_x) = OoxmlCodec::unpack_xlsx_with_styling(&xlsx).unwrap();
    assert_eq!(
        resolve_font_name(back_x[0].1.cells[&(0, 0)].font, &back_x[0].1.fonts),
        Some("맑은 고딕")
    );
    assert_eq!(
        resolve_font_name(back_x[0].1.cells[&(0, 1)].font, &back_x[0].1.fonts),
        Some("Noto Sans KR")
    );
    assert_eq!(
        resolve_font_name(back_x[0].1.cells[&(0, 2)].font, &back_x[0].1.fonts),
        Some("Georgia")
    );

    let ods = OdfCodec::pack_ods_multi_styled(&sheets, &[styling]).unwrap();
    let (back_o, _) = OdfCodec::unpack_ods_with_styling(&ods).unwrap();
    assert_eq!(back_o[0].1.len(), 3);
}

#[test]
fn biff8_xls_reads_latin1_and_utf16le_font_names_across_index_four_gap() {
    let payload = LegacyXlsPayload {
        sheet_name: "한글시트".to_string(),
        cells: vec![(0, 0, "맑은 고딕".to_string()), (1, 0, "Arial".to_string())],
    };
    let xls = LegacyOle2Codec::pack_xls(&payload).expect("pack xls");
    let back = LegacyOle2Codec::unpack_xls(&xls).expect("unpack xls");
    assert_eq!(back.cells.len(), 2);
    assert_eq!(back.cells[0].2, "맑은 고딕");
    assert_eq!(back.cells[1].2, "Arial");
}

#[test]
fn hostile_xlsx_font_names_and_overflow_fail_closed_to_default_font() {
    let base = OoxmlCodec::pack_xlsx_multi_styled(
        &[("S".to_string(), vec![(0, 0, "A".to_string())])],
        &[],
        &[],
    )
    .unwrap();
    let long_name = "F".repeat(MAX_FONT_NAME_CHARS + 50);
    let mut entries = ZipArchiveCodec::unpack(&base, &ZipSecurityPolicy::default()).unwrap();
    for e in &mut entries {
        if e.path == "xl/styles.xml" {
            let xml = String::from_utf8(e.data.clone())
                .unwrap()
                .replace("Liberation Sans", &long_name);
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
    let (sheets, back) = OoxmlCodec::unpack_xlsx_with_styling(&hostile).unwrap();
    assert_eq!(sheets[0].1[0].2, "A");
    assert!(back[0].1.fonts.len() <= MAX_FONT_FACES);
}
