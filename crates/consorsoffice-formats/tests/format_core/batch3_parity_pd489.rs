//! PD-489 Batch 3: `.thmx` 테마 파서 + 시트 오류 무시(`ignoredErrors`)·조사식(`watch_list`) XLSX/ODS 왕복 및 Fail-Closed 상한.

use consorsoffice_formats::{
    read_thmx_theme, OdfCodec, OoxmlCodec, ParsedTheme, SheetIgnoredError, SheetStyling,
    WorkbookWatchItem, ZipArchiveCodec, ZipArchiveEntry, MAX_IGNORED_ERRORS_PER_SHEET,
    MAX_THMX_BYTES, MAX_THMX_ENTRIES, MAX_THMX_XML_BYTES, MAX_WATCH_ITEMS,
};

fn build_theme_xml(name: &str, major_ea: &str, minor_ea: &str, colors: [&str; 12]) -> String {
    const SLOTS: [&str; 12] = [
        "dk1", "lt1", "dk2", "lt2", "accent1", "accent2", "accent3", "accent4", "accent5",
        "accent6", "hlink", "folHlink",
    ];
    let mut clr = String::new();
    for (slot, hex) in SLOTS.iter().zip(colors) {
        if *slot == "dk1" {
            clr.push_str(&format!(
                "<a:{slot}><a:sysClr val=\"windowText\" lastClr=\"{hex}\"/></a:{slot}>"
            ));
        } else {
            clr.push_str(&format!("<a:{slot}><a:srgbClr val=\"{hex}\"/></a:{slot}>"));
        }
    }
    format!(
        concat!(
            "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>",
            "<a:theme xmlns:a=\"http://schemas.openxmlformats.org/drawingml/2006/main\" name=\"{name}\">",
            "<a:themeElements>",
            "<a:clrScheme name=\"Custom\">{clr}</a:clrScheme>",
            "<a:fontScheme name=\"CustomFont\">",
            "<a:majorFont><a:latin typeface=\"Calibri Light\"/><a:ea typeface=\"\"/><a:cs typeface=\"\"/><a:font script=\"Hang\" typeface=\"{major_ea}\"/></a:majorFont>",
            "<a:minorFont><a:latin typeface=\"Calibri\"/><a:ea typeface=\"{minor_ea}\"/><a:cs typeface=\"\"/></a:minorFont>",
            "</a:fontScheme>",
            "<a:fmtScheme name=\"Office\"><a:fillStyleLst><a:solidFill><a:schemeClr val=\"phClr\"/></a:solidFill></a:fillStyleLst></a:fmtScheme>",
            "</a:themeElements>",
            "<a:extraClrSchemeLst><a:extraClrScheme><a:clrScheme name=\"Extra\"><a:accent1><a:srgbClr val=\"111111\"/></a:accent1></a:clrScheme></a:extraClrScheme></a:extraClrSchemeLst>",
            "</a:theme>"
        ),
        name = name,
        clr = clr,
        major_ea = major_ea,
        minor_ea = minor_ea
    )
}

const SAMPLE_HEX: [&str; 12] = [
    "112233", "FFFFFF", "223344", "ECEFF4", "3B82F6", "EF4444", "10B981", "F59E0B", "6366F1",
    "14B8A6", "0284C7", "9333EA",
];

fn thmx_with(parts: &[(&str, Vec<u8>)]) -> Vec<u8> {
    ZipArchiveCodec::pack_compressed(
        &parts
            .iter()
            .map(|(p, d)| ((*p).to_string(), d.clone()))
            .collect::<Vec<_>>(),
    )
    .unwrap()
}

#[test]
fn thmx_parses_primary_path_fallbacks_hangul_fonts_and_cleans_controls() {
    let primary_xml = build_theme_xml("바다\u{0001} 테마", "나눔스퀘어", "맑은 고딕", SAMPLE_HEX);
    let secondary_xml = build_theme_xml("PPT Fallback", "돋움", "굴림", SAMPLE_HEX);
    let bytes = thmx_with(&[
        ("ppt/theme/theme1.xml", secondary_xml.into_bytes()),
        ("theme/theme/theme1.xml", primary_xml.into_bytes()),
    ]);
    let parsed: ParsedTheme = read_thmx_theme(&bytes).expect("parse primary .thmx");
    assert_eq!(parsed.name, "바다 테마");
    assert_eq!(parsed.major_font, "나눔스퀘어");
    assert_eq!(parsed.minor_font, "맑은 고딕");
    assert_eq!(parsed.colors[0], 0x112233);
    assert_eq!(parsed.colors[4], 0x3B82F6);
    assert_eq!(parsed.colors[11], 0x9333EA);

    // Fallback order when theme/theme/theme1.xml is absent.
    for path in [
        "word/theme/theme1.xml",
        "xl/theme/theme1.xml",
        "ppt/theme/theme1.xml",
    ] {
        let fb_xml = build_theme_xml(&"긴".repeat(160), &"한".repeat(160), "바탕", SAMPLE_HEX);
        let fb_bytes = thmx_with(&[(path, fb_xml.into_bytes())]);
        let fb = read_thmx_theme(&fb_bytes).expect(path);
        assert_eq!(fb.name.chars().count(), 128);
        assert_eq!(fb.major_font.chars().count(), 128);
        assert_eq!(fb.minor_font, "바탕");
    }
}

#[test]
fn thmx_rejects_oversized_xxe_traversal_missing_slots_and_too_many_entries() {
    // 1. Over 2 MiB raw container size.
    let huge_raw = vec![b'P'; MAX_THMX_BYTES + 1];
    assert!(read_thmx_theme(&huge_raw).is_err());

    // 2. Over 64 entries.
    let mut entries: Vec<(&str, Vec<u8>)> = Vec::new();
    let names: Vec<String> = (0..MAX_THMX_ENTRIES)
        .map(|i| format!("extra/item{i}.xml"))
        .collect();
    let valid_xml = build_theme_xml("OK", "맑은 고딕", "맑은 고딕", SAMPLE_HEX);
    entries.push(("theme/theme/theme1.xml", valid_xml.as_bytes().to_vec()));
    for n in &names {
        entries.push((n.as_str(), b"<x/>".to_vec()));
    }
    let too_many_bytes = thmx_with(&entries);
    assert!(read_thmx_theme(&too_many_bytes).is_err());

    // 3. XML entry over 1 MiB.
    let bloated_xml = format!(
        "{valid_xml}<!-- {} -->",
        "a".repeat(MAX_THMX_XML_BYTES + 64)
    );
    let bloated_bytes = thmx_with(&[("theme/theme/theme1.xml", bloated_xml.into_bytes())]);
    assert!(read_thmx_theme(&bloated_bytes).is_err());

    // 4. DOCTYPE / XXE blocked.
    let xxe_xml = format!(
        "<!DOCTYPE a:theme [<!ENTITY x SYSTEM \"file:///etc/passwd\">]>{}",
        valid_xml
            .trim_start_matches("<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>")
    );
    let xxe_bytes = thmx_with(&[("theme/theme/theme1.xml", xxe_xml.into_bytes())]);
    assert!(read_thmx_theme(&xxe_bytes).is_err());

    // 5. Missing slot & invalid color rejected.
    let missing_slot =
        valid_xml.replace("<a:folHlink><a:srgbClr val=\"9333EA\"/></a:folHlink>", "");
    assert!(read_thmx_theme(&thmx_with(&[(
        "theme/theme/theme1.xml",
        missing_slot.into_bytes()
    )]))
    .is_err());
    let bad_color = valid_xml.replace("9333EA", "GGGGGG");
    assert!(read_thmx_theme(&thmx_with(&[(
        "theme/theme/theme1.xml",
        bad_color.into_bytes()
    )]))
    .is_err());

    // 6. Path traversal in zip archive rejected.
    let trav = ZipArchiveCodec::pack_compressed(&[(
        "../theme/theme1.xml".to_string(),
        valid_xml.into_bytes(),
    )]);
    if let Ok(trav_bytes) = trav {
        assert!(read_thmx_theme(&trav_bytes).is_err());
    }
}

fn replace_zip_part(bytes: &[u8], target: &str, content: Vec<u8>) -> Vec<u8> {
    let entries = ZipArchiveCodec::unpack(bytes, &Default::default()).unwrap();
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

#[test]
fn sheet_ignored_errors_and_watch_items_roundtrip_xlsx_and_ods() {
    let s1 = SheetStyling {
        ignored_errors: vec![
            SheetIgnoredError {
                sqref: "E1".to_string(),
                eval_error: true,
                number_stored_as_text: false,
                formula: false,
                formula_range: false,
            },
            SheetIgnoredError {
                sqref: "A2:A4".to_string(),
                eval_error: false,
                number_stored_as_text: true,
                formula: true,
                formula_range: true,
            },
        ],
        watch_list: vec![
            WorkbookWatchItem {
                sheet: "Sheet1".to_string(),
                cell_ref: "B1".to_string(),
            },
            WorkbookWatchItem {
                sheet: "Sheet2".to_string(),
                cell_ref: "C5".to_string(),
            },
        ],
        ..Default::default()
    };
    let s2 = SheetStyling {
        ignored_errors: vec![SheetIgnoredError {
            sqref: "C5".to_string(),
            eval_error: true,
            number_stored_as_text: false,
            formula: false,
            formula_range: false,
        }],
        ..Default::default()
    };
    let sheets = vec![
        (
            "Sheet1".to_string(),
            vec![(0, 1, "42".to_string()), (0, 4, "=1/0".to_string())],
        ),
        ("Sheet2".to_string(), vec![(4, 2, "=A1".to_string())]),
    ];

    // XLSX roundtrip
    let xlsx = OoxmlCodec::pack_xlsx_multi_styled(&sheets, &[], &[s1.clone(), s2.clone()]).unwrap();
    let xlsx_entries = ZipArchiveCodec::unpack(&xlsx, &Default::default()).unwrap();
    let s1_xml = std::str::from_utf8(
        &xlsx_entries
            .iter()
            .find(|e| e.path == "xl/worksheets/sheet1.xml")
            .unwrap()
            .data,
    )
    .unwrap();
    assert!(s1_xml.contains("<ignoredErrors>"));
    assert!(s1_xml.contains("sqref=\"E1\""));
    assert!(s1_xml.contains("numberStoredAsText=\"1\""));
    let (_, back_x) = OoxmlCodec::unpack_xlsx_with_styling(&xlsx).unwrap();
    assert_eq!(back_x[0].1.ignored_errors, s1.ignored_errors);
    assert_eq!(back_x[1].1.ignored_errors, s2.ignored_errors);
    assert_eq!(back_x[0].1.watch_list, s1.watch_list);

    // ODS roundtrip
    let ods = OdfCodec::pack_ods_multi_styled(&sheets, &[s1.clone(), s2.clone()]).unwrap();
    let (_, back_o) = OdfCodec::unpack_ods_with_styling(&ods).unwrap();
    assert_eq!(back_o[0].1.ignored_errors, s1.ignored_errors);
    assert_eq!(back_o[1].1.ignored_errors, s2.ignored_errors);
    assert_eq!(back_o[0].1.watch_list, s1.watch_list);
}

#[test]
fn sheet_ignored_errors_and_watch_items_fail_closed_on_limits_and_bad_refs() {
    let sheets = vec![("Sheet1".to_string(), vec![(0, 0, "1".to_string())])];

    // > 4096 ignored errors rejected on pack
    let too_many_ignored = SheetStyling {
        ignored_errors: (0..=MAX_IGNORED_ERRORS_PER_SHEET)
            .map(|i| SheetIgnoredError {
                sqref: format!("A{}", i + 1),
                eval_error: true,
                ..Default::default()
            })
            .collect(),
        ..Default::default()
    };
    assert!(OoxmlCodec::pack_xlsx_multi_styled(
        &sheets,
        &[],
        std::slice::from_ref(&too_many_ignored)
    )
    .is_err());
    assert!(OdfCodec::pack_ods_multi_styled(&sheets, &[too_many_ignored]).is_err());

    // Invalid sqref rejected on pack & unpack
    let bad_ref = SheetStyling {
        ignored_errors: vec![SheetIgnoredError {
            sqref: "INVALID_REF!".to_string(),
            eval_error: true,
            ..Default::default()
        }],
        ..Default::default()
    };
    assert!(
        OoxmlCodec::pack_xlsx_multi_styled(&sheets, &[], std::slice::from_ref(&bad_ref)).is_err()
    );
    assert!(OdfCodec::pack_ods_multi_styled(&sheets, &[bad_ref]).is_err());

    // > 256 watch items rejected on pack
    let too_many_watch = SheetStyling {
        watch_list: (0..=MAX_WATCH_ITEMS)
            .map(|i| WorkbookWatchItem {
                sheet: "Sheet1".to_string(),
                cell_ref: format!("A{}", i + 1),
            })
            .collect(),
        ..Default::default()
    };
    assert!(OoxmlCodec::pack_xlsx_multi_styled(
        &sheets,
        &[],
        std::slice::from_ref(&too_many_watch)
    )
    .is_err());
    assert!(OdfCodec::pack_ods_multi_styled(&sheets, &[too_many_watch]).is_err());

    // Invalid watch ref rejected on pack
    let bad_watch = SheetStyling {
        watch_list: vec![WorkbookWatchItem {
            sheet: "Sheet1".to_string(),
            cell_ref: "XFE1".to_string(),
        }],
        ..Default::default()
    };
    assert!(
        OoxmlCodec::pack_xlsx_multi_styled(&sheets, &[], std::slice::from_ref(&bad_watch)).is_err()
    );
    assert!(OdfCodec::pack_ods_multi_styled(&sheets, &[bad_watch]).is_err());

    // Malicious XLSX with invalid ignoredError sqref fails closed on unpack
    let base_xlsx =
        OoxmlCodec::pack_xlsx_multi_styled(&sheets, &[], &[SheetStyling::default()]).unwrap();
    let entries = ZipArchiveCodec::unpack(&base_xlsx, &Default::default()).unwrap();
    let sheet1_xml = std::str::from_utf8(
        &entries
            .iter()
            .find(|e: &&ZipArchiveEntry| e.path == "xl/worksheets/sheet1.xml")
            .unwrap()
            .data,
    )
    .unwrap();
    let poisoned_sheet = sheet1_xml.replace(
        "</worksheet>",
        "<ignoredErrors><ignoredError sqref=\"ZZZ9999999\" evalError=\"1\"/></ignoredErrors></worksheet>",
    );
    let poisoned_xlsx = replace_zip_part(
        &base_xlsx,
        "xl/worksheets/sheet1.xml",
        poisoned_sheet.into_bytes(),
    );
    assert!(OoxmlCodec::unpack_xlsx_with_styling(&poisoned_xlsx).is_err());
}

#[test]
fn thmx_control_char_only_hang_typeface_falls_back_to_valid_ea_and_ods_prefix_meta() {
    let xml = build_theme_xml("제어문자폴백", "\u{0001}\u{0002}", "바탕", SAMPLE_HEX).replace(
        "<a:majorFont><a:latin typeface=\"Calibri Light\"/><a:ea typeface=\"\"/>",
        "<a:majorFont><a:latin typeface=\"Calibri Light\"/><a:ea typeface=\"나눔고딕\"/>",
    );
    let bytes = thmx_with(&[("theme/theme/theme1.xml", xml.into_bytes())]);
    let parsed = read_thmx_theme(&bytes).expect("control-only Hang falls back to ea");
    assert_eq!(parsed.major_font, "나눔고딕");
    assert_eq!(parsed.minor_font, "바탕");

    // ODS settings.xml with alternate namespace prefix `c:` for config elements
    let sheets = vec![("Sheet1".to_string(), vec![(0, 0, "1".to_string())])];
    let styled = SheetStyling {
        watch_list: vec![WorkbookWatchItem {
            sheet: "Sheet1".to_string(),
            cell_ref: "B3".to_string(),
        }],
        ..Default::default()
    };
    let base_ods = OdfCodec::pack_ods_multi_styled(&sheets, &[styled]).unwrap();
    let base_entries = ZipArchiveCodec::unpack(&base_ods, &Default::default()).unwrap();
    let settings_xml = std::str::from_utf8(
        &base_entries
            .iter()
            .find(|e: &&ZipArchiveEntry| e.path == "settings.xml")
            .unwrap()
            .data,
    )
    .unwrap();
    let prefixed = settings_xml
        .replace(
            "xmlns:config=\"urn:oasis:names:tc:opendocument:xmlns:config:1.0\"",
            "xmlns:c=\"urn:oasis:names:tc:opendocument:xmlns:config:1.0\"",
        )
        .replace("config:", "c:");
    let patched_ods = replace_zip_part(&base_ods, "settings.xml", prefixed.into_bytes());
    let (_, back) = OdfCodec::unpack_ods_with_styling(&patched_ods).expect("custom prefix ODS");
    assert_eq!(
        back[0].1.watch_list,
        vec![WorkbookWatchItem {
            sheet: "Sheet1".to_string(),
            cell_ref: "B3".to_string(),
        }]
    );
}
