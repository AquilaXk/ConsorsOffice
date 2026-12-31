//! PD-1181: workbook custom sort lists (`custom_lists`) round-trip through the workbook
//! `<extLst>` of XLSX and ODS `settings.xml`, standalone or beside the watch list, and fail
//! closed on malformed or over-budget lists.

use consorsoffice_formats::{
    OdfCodec, OdsUnpacked, OoxmlCodec, SheetStyling, WorkbookWatchItem, ZipArchiveCodec,
    ZipSecurityPolicy, MAX_CUSTOM_LISTS, MAX_CUSTOM_LIST_ITEMS,
};

fn sample_sheets() -> Vec<OdsUnpacked> {
    vec![
        ("데이터".to_string(), vec![(0, 0, "등급".to_string())]),
        ("요약".to_string(), vec![(0, 0, "합계".to_string())]),
    ]
}

fn part_text(bytes: &[u8], path: &str) -> String {
    let entries = ZipArchiveCodec::unpack(bytes, &ZipSecurityPolicy::default()).unwrap();
    std::str::from_utf8(
        &entries
            .iter()
            .find(|e| e.path == path)
            .unwrap_or_else(|| panic!("missing part {path}"))
            .data,
    )
    .unwrap()
    .to_string()
}

fn replace_zip_part(bytes: &[u8], target: &str, content: Vec<u8>) -> Vec<u8> {
    let entries = ZipArchiveCodec::unpack(bytes, &ZipSecurityPolicy::default()).unwrap();
    let updated: Vec<(String, Vec<u8>)> = entries
        .into_iter()
        .map(|e| {
            if e.path == target {
                (e.path, content.clone())
            } else {
                (e.path, e.data)
            }
        })
        .collect();
    ZipArchiveCodec::pack_compressed(&updated).unwrap()
}

fn sample_lists() -> Vec<Vec<String>> {
    vec![
        vec!["낮음".to_string(), "보통".to_string(), "높음".to_string()],
        vec!["서울 & 부산".to_string(), "<등급> \"A\"".to_string()],
    ]
}

#[test]
fn workbook_custom_lists_round_trip_xlsx_and_ods_with_watch_list() {
    let watch = vec![WorkbookWatchItem {
        sheet: "데이터".to_string(),
        cell_ref: "A2".to_string(),
    }];
    let first = SheetStyling {
        watch_list: watch.clone(),
        custom_lists: sample_lists(),
        ..Default::default()
    };
    let second = SheetStyling::default();

    // XLSX: one workbook <extLst> carries both the watch list and the custom lists.
    let xlsx =
        OoxmlCodec::pack_xlsx_multi_styled(&sample_sheets(), &[], &[first.clone(), second.clone()])
            .unwrap();
    let wb_xml = part_text(&xlsx, "xl/workbook.xml");
    assert_eq!(wb_xml.matches("<extLst>").count(), 1, "{wb_xml}");
    assert!(wb_xml.contains("watchItems"), "{wb_xml}");
    assert!(wb_xml.contains("<eo:customLists>"), "{wb_xml}");
    assert!(
        wb_xml.contains("<eo:item>서울 &amp; 부산</eo:item>"),
        "{wb_xml}"
    );
    assert!(
        wb_xml.contains("<eo:item>&lt;등급&gt; &quot;A&quot;</eo:item>"),
        "{wb_xml}"
    );
    let (_, back_x) = OoxmlCodec::unpack_xlsx_with_styling(&xlsx).unwrap();
    assert_eq!(back_x[0].1.custom_lists, first.custom_lists);
    assert_eq!(back_x[0].1.watch_list, watch);
    assert!(back_x[1].1.custom_lists.is_empty());

    // ODS: settings.xml carries the same lists and reads them back.
    let ods = OdfCodec::pack_ods_multi_styled(&sample_sheets(), &[first.clone(), second]).unwrap();
    let settings = part_text(&ods, "settings.xml");
    assert!(settings.contains("EoCustomLists"), "{settings}");
    assert!(settings.contains("서울 &amp; 부산"), "{settings}");
    let (_, back_o) = OdfCodec::unpack_ods_with_styling(&ods).unwrap();
    assert_eq!(back_o[0].1.custom_lists, first.custom_lists);
    assert_eq!(back_o[0].1.watch_list, watch);

    // A workbook without the extension keeps an empty list and opens unchanged.
    let plain = OoxmlCodec::pack_xlsx_multi_styled(
        &sample_sheets(),
        &[],
        &[SheetStyling::default(), SheetStyling::default()],
    )
    .unwrap();
    assert!(!part_text(&plain, "xl/workbook.xml").contains("customLists"));
    let (_, plain_back) = OoxmlCodec::unpack_xlsx_with_styling(&plain).unwrap();
    assert!(plain_back[0].1.custom_lists.is_empty());
}

#[test]
fn custom_lists_fail_closed_on_limits_bad_items_and_hostile_parts() {
    let sheets = sample_sheets();

    let too_many_lists = SheetStyling {
        custom_lists: (0..=MAX_CUSTOM_LISTS)
            .map(|i| vec![format!("목록{i}")])
            .collect(),
        ..Default::default()
    };
    assert!(OoxmlCodec::pack_xlsx_multi_styled(
        &sheets,
        &[],
        std::slice::from_ref(&too_many_lists)
    )
    .is_err());
    assert!(OdfCodec::pack_ods_multi_styled(&sheets, &[too_many_lists]).is_err());

    let too_many_items = SheetStyling {
        custom_lists: vec![(0..=MAX_CUSTOM_LIST_ITEMS)
            .map(|i| format!("항목{i}"))
            .collect()],
        ..Default::default()
    };
    assert!(OoxmlCodec::pack_xlsx_multi_styled(
        &sheets,
        &[],
        std::slice::from_ref(&too_many_items)
    )
    .is_err());
    assert!(OdfCodec::pack_ods_multi_styled(&sheets, &[too_many_items]).is_err());

    for bad_list in [
        vec![vec!["가".repeat(256)]],
        vec![vec!["a\u{0001}b".to_string()]],
        vec![vec!["   ".to_string()]],
        vec![vec![]],
    ] {
        let styling = SheetStyling {
            custom_lists: bad_list.clone(),
            ..Default::default()
        };
        assert!(
            OoxmlCodec::pack_xlsx_multi_styled(&sheets, &[], std::slice::from_ref(&styling))
                .is_err(),
            "{bad_list:?}"
        );
        assert!(
            OdfCodec::pack_ods_multi_styled(&sheets, &[styling]).is_err(),
            "{bad_list:?}"
        );
    }

    // Malicious XLSX parts: too many item elements and an over-long item are rejected on read.
    let base =
        OoxmlCodec::pack_xlsx_multi_styled(&sheets, &[], &[SheetStyling::default()]).unwrap();
    let wb_xml = part_text(&base, "xl/workbook.xml");
    let many_items = format!(
        "<eo:customLists><eo:list>{}</eo:list></eo:customLists>",
        "<eo:item>가</eo:item>".repeat(MAX_CUSTOM_LIST_ITEMS + 1)
    );
    let many_entries = format!(
        "<eo:customLists>{}</eo:customLists>",
        "<eo:list><eo:item>가</eo:item></eo:list>".repeat(MAX_CUSTOM_LISTS + 1)
    );
    let long_item = format!(
        "<eo:customLists><eo:list><eo:item>{}</eo:item></eo:list></eo:customLists>",
        "가".repeat(256)
    );
    for payload in [many_items, many_entries, long_item] {
        let poisoned = wb_xml.replace(
            "</workbook>",
            &format!(
                "<extLst><ext uri=\"{{E0B34890-0002-4B1E-9B01-000000004890}}\" xmlns:eo=\"urn:consorsoffice:sheet:meta\">{payload}</ext></extLst></workbook>"
            ),
        );
        let bytes = replace_zip_part(&base, "xl/workbook.xml", poisoned.into_bytes());
        assert!(OoxmlCodec::unpack_xlsx_with_styling(&bytes).is_err());
    }
}
