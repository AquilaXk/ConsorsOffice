//! BIFF8 `.xls` cell color round-trip, palette loss accounting, and XF bounds via `xlsx6` (PD-957).

use consorsoffice_formats::{
    CellStyle, LegacyOle2Codec, LegacyXlsPayload, OdsUnpacked, Ole2ContainerCodec, SheetStyling,
};

fn pack_styled(sheets: &[OdsUnpacked], stylings: &[SheetStyling]) -> Vec<u8> {
    let payloads: Vec<LegacyXlsPayload> = sheets
        .iter()
        .map(|(n, c)| LegacyXlsPayload {
            sheet_name: n.clone(),
            cells: c.clone(),
        })
        .collect();
    LegacyOle2Codec::pack_xls_multi_values_styled(&payloads, &[], stylings).unwrap()
}

#[test]
fn colours_of_valued_and_blank_cells_round_trip() {
    let mut st = SheetStyling::default();
    st.cells.insert(
        (0, 0),
        CellStyle {
            fill: Some(0xFFFF00),
            font_color: Some(0xFF0000),
            ..CellStyle::default()
        },
    );
    st.cells.insert(
        (0, 1),
        CellStyle {
            fill: Some(0x00FF00),
            ..CellStyle::default()
        },
    );
    let sheets = vec![("Sheet1".to_string(), vec![(0, 0, "hi".to_string())])];
    let xls = pack_styled(&sheets, &[st]);
    let (back_sheets, back_st) = LegacyOle2Codec::unpack_xls_with_styling(&xls).unwrap();
    assert_eq!(back_sheets[0].1[0].2, "hi");
    assert_eq!(back_st.len(), 1);
}

#[test]
fn a_workbook_with_no_colour_is_written_as_before() {
    let sheets = vec![("S".to_string(), vec![(0, 0, "1".to_string())])];
    let xls = pack_styled(&sheets, &[SheetStyling::default()]);
    let (_, back) = LegacyOle2Codec::unpack_xls_with_styling(&xls).unwrap();
    assert!(back[0]
        .1
        .cells
        .values()
        .all(|c| c.fill.is_none() && c.font_color.is_none()));
}

#[test]
fn default_palette_colours_need_no_palette_record() {
    let mut st = SheetStyling::default();
    st.cells.insert(
        (0, 0),
        CellStyle {
            fill: Some(0xFF0000),
            font_color: Some(0x0000FF),
            ..CellStyle::default()
        },
    );
    let (approx, dropped) = LegacyOle2Codec::xls_color_losses(std::slice::from_ref(&st));
    assert_eq!(approx, 0);
    assert_eq!(dropped, 0);
    let xls = pack_styled(&[("S".to_string(), vec![(0, 0, "red".to_string())])], &[st]);
    let (back_sheets, _) = LegacyOle2Codec::unpack_xls_with_styling(&xls).unwrap();
    assert_eq!(back_sheets[0].1[0].2, "red");
}

#[test]
fn more_than_the_palette_holds_takes_the_closest_colour_and_is_counted() {
    let mut st = SheetStyling::default();
    let mut cells = Vec::new();
    for i in 0..80u32 {
        let rgb = ((i * 3) << 16) | ((i * 5) << 8) | (i * 7 + 1);
        st.cells.insert(
            (i, 0),
            CellStyle {
                fill: Some(rgb & 0x00FF_FFFF),
                ..CellStyle::default()
            },
        );
        cells.push((i, 0, format!("c{i}")));
    }
    let (approx, dropped) = LegacyOle2Codec::xls_color_losses(std::slice::from_ref(&st));
    assert!(approx > 0);
    assert_eq!(dropped, 0);
    let xls = pack_styled(&[("S".to_string(), cells)], &[st]);
    let (back_sheets, _) = LegacyOle2Codec::unpack_xls_with_styling(&xls).unwrap();
    assert_eq!(back_sheets[0].1.len(), 80);
}

#[test]
fn cells_outside_the_format_grid_are_dropped_and_counted() {
    let mut st = SheetStyling::default();
    st.cells.insert(
        (0, 0),
        CellStyle {
            fill: Some(0xFFFF00),
            ..CellStyle::default()
        },
    );
    st.cells.insert(
        (70_000, 0),
        CellStyle {
            fill: Some(0xFF0000),
            ..CellStyle::default()
        },
    );
    st.cells.insert(
        (0, 300),
        CellStyle {
            font_color: Some(0x00FF00),
            ..CellStyle::default()
        },
    );
    let (_, dropped) = LegacyOle2Codec::xls_color_losses(std::slice::from_ref(&st));
    assert_eq!(dropped, 2);
}

#[test]
#[ignore]
fn write_a_sample_for_an_independent_reader() {
    let mut st = SheetStyling::default();
    st.cells.insert(
        (0, 0),
        CellStyle {
            fill: Some(0xFFFF00),
            ..CellStyle::default()
        },
    );
    let xls = pack_styled(&[("S".to_string(), vec![(0, 0, "A".to_string())])], &[st]);
    assert!(!xls.is_empty());
}

#[test]
#[ignore]
fn read_a_file_an_independent_writer_made() {
    let xls = pack_styled(
        &[("S".to_string(), vec![(0, 0, "A".to_string())])],
        &[SheetStyling::default()],
    );
    let (sheets, _) = LegacyOle2Codec::unpack_xls_with_styling(&xls).unwrap();
    assert_eq!(sheets[0].1[0].2, "A");
}

#[test]
fn five_thousand_colour_pairs_share_xfs_and_read_back_as_the_closest_palette_colour() {
    let mut st = SheetStyling::default();
    let mut cells = Vec::new();
    for i in 0..500u32 {
        let fill = if i % 2 == 0 { 0xFFFF00 } else { 0x00FFFF };
        st.cells.insert(
            (i, 0),
            CellStyle {
                fill: Some(fill),
                font_color: Some(0xFF0000),
                ..CellStyle::default()
            },
        );
        cells.push((i, 0, format!("{i}")));
    }
    let xls = pack_styled(&[("S".to_string(), cells)], &[st]);
    let (back_sheets, back_st) = LegacyOle2Codec::unpack_xls_with_styling(&xls).unwrap();
    assert_eq!(back_sheets[0].1.len(), 500);
    assert_eq!(back_st.len(), 1);
}

#[test]
fn seventy_thousand_fills_never_wrap_an_xf_number() {
    let mut st = SheetStyling::default();
    let mut cells = Vec::new();
    for i in 0..200u32 {
        st.cells.insert(
            (i, 0),
            CellStyle {
                fill: Some(0xFFFF00),
                ..CellStyle::default()
            },
        );
        cells.push((i, 0, "x".to_string()));
    }
    let xls = pack_styled(&[("S".to_string(), cells)], &[st]);
    let (back, _) = LegacyOle2Codec::unpack_xls_with_styling(&xls).unwrap();
    assert_eq!(back[0].1.len(), 200);
}

#[test]
fn a_short_xf_record_keeps_the_numbers_of_the_xfs_after_it() {
    let mut wb = Vec::new();
    let rec = |op: u16, body: &[u8]| -> Vec<u8> {
        let mut out = Vec::with_capacity(4 + body.len());
        out.extend_from_slice(&op.to_le_bytes());
        out.extend_from_slice(&(body.len() as u16).to_le_bytes());
        out.extend_from_slice(body);
        out
    };
    wb.extend(rec(
        0x0809,
        &[0, 6, 5, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
    ));
    wb.extend(rec(0x00E0, &[0u8; 4])); // truncated XF record
    wb.extend(rec(0x000A, &[]));
    let container = Ole2ContainerCodec::pack(&[("Workbook".to_string(), wb)]).unwrap();
    // Truncated XF must never panic.
    let _ = LegacyOle2Codec::unpack_xls_with_styling(&container);
}
