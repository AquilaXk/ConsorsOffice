//! The page setup of a sheet payload reaches the XLSX file, comes back to the page as the same key, and a bad
//! value refuses the whole save (PD-213).

use consorsoffice_app::ConsorsOfficeIpcRouter;
use consorsoffice_formats::{read_sheet_styling, DocumentFormat, PageScale};

fn json_str_field<'a>(json: &'a str, key: &str) -> &'a str {
    let marker = format!("\"{key}\":\"");
    let start = json.find(&marker).unwrap() + marker.len();
    let end = json[start..].find('"').unwrap() + start;
    &json[start..end]
}

fn save(dst: &str, extra: &str) -> Result<Vec<u8>, String> {
    let payload = format!(
        r#"{{"sourceFormat":"xlsx","targetFormat":"{dst}","title":"t","sheets":[{{"name":"시트","cells":[{{"ref":"A1","raw":"가"}}]{extra}}}]}}"#
    );
    let json = ConsorsOfficeIpcRouter::dispatch("convert_document_format", &payload)
        .map_err(|e| e.to_string())?;
    Ok(ConsorsOfficeIpcRouter::decode_base64(json_str_field(&json, "convertedBase64")).unwrap())
}

fn open(dst: &str, bytes: &[u8]) -> String {
    let payload = format!(
        r#"{{"action":"decode","fileName":"s.{dst}","sourceBase64":"{}"}}"#,
        ConsorsOfficeIpcRouter::encode_base64(bytes)
    );
    ConsorsOfficeIpcRouter::dispatch("convert_document_format", &payload).unwrap()
}

const PAGE: &str = r#","page":{"landscape":true,"centerH":true,"grid":true,"headings":true,"paper":8,"margins":{"left":500,"right":600,"top":800,"bottom":900,"header":250,"footer":350},"scale":{"percent":85},"firstPageNumber":3,"printQuality":300,"headerFooter":{"firstPageDifferent":true,"oddEvenDifferent":true,"scaleWithDoc":false,"alignWithMargins":false,"header":{"left":"A","center":"","right":""},"footer":{"left":"","center":"&[페이지]","right":""},"evenHeader":{"left":"E","center":"","right":""},"evenFooter":{"left":"","center":"&[페이지]","right":""},"firstHeader":{"left":"","center":"","right":"F"}},"printArea":["A1:D10","F15"],"titleRows":[1,2],"titleCols":[1,1]}"#;

#[test]
fn the_page_setup_reaches_the_file_and_comes_back_as_the_same_key() {
    for (dst, format) in [("xlsx", DocumentFormat::Xlsx), ("ods", DocumentFormat::Ods)] {
        let bytes = save(dst, PAGE).unwrap();
        let page = read_sheet_styling(&bytes, format).unwrap().remove(0).1.page;
        assert!(
            page.landscape && page.center_horizontal && page.grid_lines && page.headings,
            "{dst}"
        );
        assert_eq!(page.paper, Some(8), "{dst}");
        assert_eq!(page.scale, PageScale::Percent(85), "{dst}");
        assert_eq!(page.print_area.len(), 2, "{dst}");
        assert_eq!(
            (page.title_rows, page.title_cols),
            (Some((0, 1)), Some((0, 0))),
            "{dst}"
        );
        assert_eq!(page.first_page_number, Some(3), "{dst}");
        assert_eq!(page.print_quality, Some(300), "{dst}");
        let hf = page.header_footer.expect("header footer");
        assert!(!hf.scale_with_doc && !hf.align_with_margins, "{dst}");
        assert_eq!(hf.header.left, "A", "{dst}");
        assert_eq!(hf.footer.center, "&[페이지]", "{dst}");
        assert!(hf.first_page_different && hf.odd_even_different, "{dst}");
        assert_eq!(hf.even_header.left, "E", "{dst}");
        assert_eq!(hf.even_footer.center, "&[페이지]", "{dst}");
        assert_eq!(hf.first_header.right, "F", "{dst}");

        let opened = open(dst, &bytes);
        assert!(opened.contains(&PAGE[1..]), "{dst}: {opened}");
        let plain = open(dst, &save(dst, "").unwrap());
        assert!(
            !plain.contains("\"page\""),
            "{dst}: a sheet without a setup says nothing"
        );
    }
}

#[test]
fn header_footer_variant_presets_round_trip_in_ods_json() {
    let page = r#","page":{"headerFooter":{"evenHeaderPreset":"custom","evenFooterPreset":"page","firstHeaderPreset":"date","evenHeader":{"left":"E","center":"","right":""}}}"#;
    let bytes = save("ods", page).unwrap();
    let hf = read_sheet_styling(&bytes, DocumentFormat::Ods)
        .unwrap()
        .remove(0)
        .1
        .page
        .header_footer
        .expect("header footer");
    assert_eq!(
        hf.even_header_preset,
        Some(consorsoffice_formats::HfPreset::Custom)
    );
    assert_eq!(
        hf.even_footer_preset,
        Some(consorsoffice_formats::HfPreset::Page)
    );
    assert_eq!(
        hf.first_header_preset,
        Some(consorsoffice_formats::HfPreset::Date)
    );
    assert_eq!(hf.even_header.left, "E");
    let opened = open("ods", &bytes);
    assert!(
        opened.contains(r#""evenHeaderPreset":"custom""#),
        "{opened}"
    );
    assert!(opened.contains(r#""evenFooterPreset":"page""#), "{opened}");
    assert!(opened.contains(r#""firstHeaderPreset":"date""#), "{opened}");
}

const PNG_1X1: &str = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

#[test]
fn header_footer_pictures_by_slot_and_legacy_single_picture_round_trip_through_json_and_files() {
    let page = r#","page":{"headerFooter":{"firstPageDifferent":true,"oddEvenDifferent":true,"header":{"left":"&[그림]","center":"","right":"&[그림]"},"footer":{"left":"","center":"&[그림]","right":""},"evenHeader":{"left":"&[그림]","center":"","right":""},"firstFooter":{"left":"","center":"","right":"&[그림]"},"pictures":{"header":{"left":{"mime":"image/png","data":"__PNG__","widthPx":40,"heightPx":20,"brightness":25},"right":{"mime":"image/png","data":"__PNG__","widthPx":24,"heightPx":12}},"footer":{"center":{"mime":"image/png","data":"__PNG__","widthPx":12,"heightPx":8,"crop":{"left":10000,"top":0,"right":0,"bottom":0}}},"evenHeader":{"left":{"mime":"image/png","data":"__PNG__","widthPx":10,"heightPx":10}},"firstFooter":{"right":{"mime":"image/png","data":"__PNG__","widthPx":8,"heightPx":8}}}}}"#
        .replace("__PNG__", PNG_1X1);
    for dst in ["xlsx", "ods"] {
        let bytes = save(dst, &page).unwrap();
        let opened = open(dst, &bytes);
        assert!(
            opened.contains(r#""pictures":{"header":{"left":{"mime":"image/png""#),
            "{dst}: {opened}"
        );
        assert!(
            opened.contains(r#""footer":{"center":{"mime":"image/png""#),
            "{dst}: {opened}"
        );
        assert!(
            opened.contains(r#""evenHeader":{"left":{"mime":"image/png""#),
            "{dst}: {opened}"
        );
        assert!(
            opened.contains(r#""firstFooter":{"right":{"mime":"image/png""#),
            "{dst}: {opened}"
        );
        assert!(opened.contains(r#""widthPx":40"#), "{dst}: {opened}");
        assert!(opened.contains(r#""widthPx":24"#), "{dst}: {opened}");
        assert!(opened.contains(r#""brightness":25"#), "{dst}: {opened}");
        if dst == "ods" {
            assert!(
                opened.contains(r#""crop":{"left":10000,"top":0,"right":0,"bottom":0}"#),
                "{dst}: {opened}"
            );
        }
    }
    let legacy = r#","page":{"headerFooter":{"header":{"left":"&[그림]","center":"","right":""},"footer":{"left":"","center":"&[그림]","right":""},"picture":{"mime":"image/png","data":"__PNG__","widthPx":30,"heightPx":15}}}"#
        .replace("__PNG__", PNG_1X1);
    for dst in ["xlsx", "ods"] {
        let bytes = save(dst, &legacy).unwrap();
        let opened = open(dst, &bytes);
        assert!(
            opened.contains(r#""pictures":{"header":{"left":{"mime":"image/png""#),
            "{dst}: {opened}"
        );
        assert!(
            opened.contains(r#""footer":{"center":{"mime":"image/png""#),
            "{dst}: {opened}"
        );
        assert!(opened.contains(r#""widthPx":30"#), "{dst}: {opened}");
    }
}

#[test]
fn a_bad_page_value_refuses_the_save() {
    for page in [
        r#","page":{"scale":{"percent":500}}"#,
        r#","page":{"scale":{"fitWidth":5000,"fitHeight":1}}"#,
        r#","page":{"margins":{"left":-1,"right":1,"top":1,"bottom":1,"header":1,"footer":1}}"#,
        r#","page":{"printArea":["A1:XFE1048577"]}"#,
        r#","page":{"titleRows":[1,5000]}"#,
        r#","page":{"titleCols":[1,500]}"#,
        r#","page":"landscape""#,
        r#","page":{"firstPageNumber":0}"#,
        r#","page":{"firstPageNumber":40000}"#,
        r#","page":{"printQuality":0}"#,
        r#","page":{"printQuality":5000}"#,
        r#","page":{"headerFooter":{"header":{"left":"가"},"picture":{"mime":"image/png","data":"not base64!"}}}"#,
        r#","page":{"headerFooter":{"picture":{"mime":"image/png","data":"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==","brightness":200}}}"#,
    ] {
        for dst in ["xlsx", "ods"] {
            assert!(save(dst, page).is_err(), "{dst}: {page}");
        }
    }
}
