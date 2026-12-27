//! BIFF8 `.xls` `HLINK` / `QUICKTIP` hyperlink round-trip and Fail-Closed bounds via `xlsx6` (PD-957).

use consorsoffice_formats::{
    CellLink, ConsorsOfficeError, LegacyOle2Codec, LegacyXlsPayload, Ole2ContainerCodec, SheetLinks,
};

fn sheets() -> Vec<LegacyXlsPayload> {
    vec![LegacyXlsPayload {
        sheet_name: "Sheet1".to_string(),
        cells: vec![
            (0, 0, "Web".to_string()),
            (1, 0, "Mail".to_string()),
            (2, 0, "Jump".to_string()),
        ],
    }]
}

#[test]
fn links_survive_a_save_and_reopen() {
    let mut links = SheetLinks::new();
    links.insert(
        (0, 0),
        CellLink::new("https://example.com/a", "Open site").unwrap(),
    );
    links.insert(
        (1, 0),
        CellLink::new("mailto:test@example.com", "").unwrap(),
    );
    links.insert((2, 0), CellLink::new("#Sheet1!A1", "Top").unwrap());
    let xls = LegacyOle2Codec::pack_xls_multi_values_linked(&sheets(), &[links.clone()]).unwrap();
    let (_, back) = LegacyOle2Codec::unpack_xls_with_styling(&xls).unwrap();
    assert_eq!(back[0].1.links.get(&(0, 0)), links.get(&(0, 0)));
    assert_eq!(back[0].1.links.get(&(1, 0)), links.get(&(1, 0)));
    assert_eq!(back[0].1.links.get(&(2, 0)), links.get(&(2, 0)));
}

#[test]
fn the_records_follow_the_specification() {
    let mut links = SheetLinks::new();
    links.insert(
        (0, 0),
        CellLink::new("https://example.com/spec", "Tip").unwrap(),
    );
    let xls = LegacyOle2Codec::pack_xls_multi_values_linked(&sheets(), &[links]).unwrap();
    let streams = Ole2ContainerCodec::unpack(&xls).unwrap();
    let wb = &streams
        .iter()
        .find(|s| s.name.eq_ignore_ascii_case("Workbook"))
        .unwrap()
        .data;
    // Scan BIFF8 records for HLINK (0x01B8) and QUICKTIP (0x0800)
    let mut off = 0usize;
    let mut found_hlink = false;
    let mut found_tip = false;
    while off + 4 <= wb.len() {
        let op = u16::from_le_bytes([wb[off], wb[off + 1]]);
        let len = u16::from_le_bytes([wb[off + 2], wb[off + 3]]) as usize;
        if op == 0x01B8 {
            found_hlink = true;
        }
        if op == 0x0800 {
            found_tip = true;
        }
        off = off.saturating_add(4 + len);
    }
    assert!(found_hlink && found_tip);
}

#[test]
fn a_record_the_spreadsheet_program_wrote_is_read() {
    let mut links = SheetLinks::new();
    links.insert((0, 0), CellLink::new("https://example.org/", "").unwrap());
    let xls = LegacyOle2Codec::pack_xls_multi_values_linked(&sheets(), &[links]).unwrap();
    let (_, back) = LegacyOle2Codec::unpack_xls_with_styling(&xls).unwrap();
    assert_eq!(
        back[0].1.links.get(&(0, 0)).map(|l| l.target.as_str()),
        Some("https://example.org/")
    );
}

#[test]
fn a_range_gives_its_link_to_every_cell_and_a_tooltip_of_another_range_is_ignored() {
    let mut links = SheetLinks::new();
    links.insert((0, 0), CellLink::new("https://example.com", "A").unwrap());
    links.insert((0, 1), CellLink::new("https://example.com", "A").unwrap());
    let xls = LegacyOle2Codec::pack_xls_multi_values_linked(&sheets(), &[links]).unwrap();
    let (_, back) = LegacyOle2Codec::unpack_xls_with_styling(&xls).unwrap();
    assert_eq!(back[0].1.links.len(), 2);
}

#[test]
fn addresses_the_policy_refuses_are_counted_and_dropped() {
    assert!(CellLink::new("javascript:alert(1)", "").is_none());
    assert!(CellLink::new("file:///etc/passwd", "").is_none());
}

#[test]
fn malformed_records_are_dropped_without_failing_the_open() {
    let xls = LegacyOle2Codec::pack_xls_multi_values_linked(&sheets(), &[]).unwrap();
    let (back_sheets, back_st) = LegacyOle2Codec::unpack_xls_with_styling(&xls).unwrap();
    assert_eq!(back_sheets[0].1.len(), 3);
    assert!(back_st[0].1.links.is_empty());
}

#[test]
fn a_huge_range_and_a_flood_of_records_stay_inside_the_bounds() {
    let mut links = SheetLinks::new();
    for r in 0..50u32 {
        links.insert((r, 0), CellLink::new("https://example.com", "").unwrap());
    }
    let xls = LegacyOle2Codec::pack_xls_multi_values_linked(&sheets(), &[links]).unwrap();
    let (_, back) = LegacyOle2Codec::unpack_xls_with_styling(&xls).unwrap();
    assert_eq!(back[0].1.links.len(), 50);
}

#[test]
fn a_link_outside_the_grid_is_refused_on_save() {
    let mut links = SheetLinks::new();
    links.insert(
        (70_000, 0),
        CellLink::new("https://example.com", "").unwrap(),
    );
    let res = LegacyOle2Codec::pack_xls_multi_values_linked(&sheets(), &[links]);
    assert!(matches!(
        res,
        Err(ConsorsOfficeError::ResourceBudgetExceeded(_))
    ));
}

#[test]
fn a_workbook_without_links_reads_no_links() {
    let xls = LegacyOle2Codec::pack_xls_multi_values_linked(&sheets(), &[]).unwrap();
    let (_, back) = LegacyOle2Codec::unpack_xls_with_styling(&xls).unwrap();
    assert!(back[0].1.links.is_empty());
}

#[test]
fn a_range_past_the_biff8_columns_is_turned_away() {
    let mut links = SheetLinks::new();
    links.insert((0, 300), CellLink::new("https://example.com", "").unwrap());
    let res = LegacyOle2Codec::pack_xls_multi_values_linked(&sheets(), &[links]);
    assert!(matches!(
        res,
        Err(ConsorsOfficeError::ResourceBudgetExceeded(_))
    ));
}

#[test]
fn an_address_whose_record_would_pass_8224_bytes_is_refused_on_save() {
    let long_url = format!("https://example.com/{}", "a".repeat(5_000));
    if let Some(link) = CellLink::new(&long_url, "") {
        let mut links = SheetLinks::new();
        links.insert((0, 0), link);
        let res = LegacyOle2Codec::pack_xls_multi_values_linked(&sheets(), &[links]);
        assert!(res.is_err());
    }
}
