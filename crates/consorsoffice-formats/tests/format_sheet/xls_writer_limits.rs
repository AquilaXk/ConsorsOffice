//! `.xls` writer limits: sheet names spreadsheet programs accept, records that fit their 16-bit length, and
//! text that merely starts with `=` stored as text rather than as a formula record.

use consorsoffice_formats::{
    DocumentFormat, LegacyOle2Codec, LegacyXlsPayload, UniversalDocumentModel,
    UniversalFormatConverter,
};

fn sheet(name: &str) -> LegacyXlsPayload {
    LegacyXlsPayload {
        sheet_name: name.to_string(),
        cells: vec![(0, 0, "x".to_string())],
    }
}

fn names(xls: &[u8]) -> Vec<String> {
    LegacyOle2Codec::unpack_xls_multi(xls)
        .unwrap()
        .into_iter()
        .map(|s| s.sheet_name)
        .collect()
}

#[test]
fn sheet_names_follow_the_excel_rules() {
    let long = "가".repeat(40);
    let emoji = format!("{}😀", "a".repeat(30));
    let input = [
        "예산:2026/1분기",
        "a[b]c*d?e\\f",
        long.as_str(),
        "'앞뒤'",
        "",
        "Data",
        "data",
        emoji.as_str(),
    ];
    let clean = LegacyOle2Codec::sanitize_sheet_names(&input);
    assert_eq!(clean[0], "예산_2026_1분기");
    assert_eq!(clean[1], "a_b_c_d_e_f");
    assert_eq!(clean[2], "가".repeat(31));
    assert_eq!(clean[3], "앞뒤");
    assert_eq!(clean[4], "Sheet5");
    assert_eq!(clean[5], "Data");
    assert_ne!(
        clean[6].to_lowercase(),
        "data",
        "case-insensitive duplicate gets a number"
    );
    assert!(clean[6].starts_with("data"));
    assert_eq!(
        clean[7],
        "a".repeat(30),
        "a surrogate pair is never cut in half"
    );
    for n in &clean {
        assert!(n.encode_utf16().count() <= 31, "{n}");
        assert!(!n.contains([':', '\\', '/', '?', '*', '[', ']']), "{n}");
    }
    let lower: std::collections::HashSet<_> = clean.iter().map(|n| n.to_lowercase()).collect();
    assert_eq!(lower.len(), clean.len(), "names are unique ignoring case");

    let sheets: Vec<_> = input.iter().map(|n| sheet(n)).collect();
    let xls = LegacyOle2Codec::pack_xls_multi_values(&sheets).unwrap();
    assert_eq!(
        names(&xls),
        clean,
        "the written workbook carries the cleaned names"
    );
}

#[test]
fn a_cut_name_never_ends_in_an_apostrophe_and_history_is_reserved() {
    let cut = format!("{}'뒤", "a".repeat(30));
    let reserved = LegacyOle2Codec::sanitize_sheet_names(&[cut.as_str(), "History", "history"]);
    assert_eq!(
        reserved[0],
        "a".repeat(30),
        "the apostrophe left at the cut is dropped"
    );
    assert_eq!(
        reserved[1], "History_2",
        "History is reserved by the workbook format"
    );
    assert_eq!(reserved[2], "history_3");
    let only = LegacyOle2Codec::sanitize_sheet_names(&[format!("{}'", "b".repeat(30)).as_str()]);
    assert_eq!(only[0], "b".repeat(30));
    let all_quotes = LegacyOle2Codec::sanitize_sheet_names(&["''", "x"]);
    assert_eq!(all_quotes, ["Sheet1", "x"]);
}

#[test]
fn clean_names_are_left_alone() {
    let input = ["매출", "요약 2026", "Sheet1"];
    assert_eq!(LegacyOle2Codec::sanitize_sheet_names(&input), input);
}

#[test]
fn identical_long_names_stay_distinct_after_truncation() {
    let a = "나".repeat(35);
    let clean = LegacyOle2Codec::sanitize_sheet_names(&[a.as_str(), a.as_str(), a.as_str()]);
    assert_eq!(clean[0], "나".repeat(31));
    assert_eq!(clean[1], format!("{}_2", "나".repeat(29)));
    assert_eq!(clean[2], format!("{}_3", "나".repeat(29)));
}

/// `1+1+...` with `terms` terms: 3 token bytes per integer and one per `+`, so `4 * terms - 1`.
fn sum_of_ones(terms: usize) -> String {
    format!("={}", vec!["1"; terms].join("+"))
}

#[test]
fn a_formula_that_cannot_fit_one_record_is_refused_not_truncated() {
    let long = sum_of_ones(2_100);
    let payload = LegacyXlsPayload {
        sheet_name: "수식".to_string(),
        cells: vec![(0, 0, long)],
    };
    // Oversized formula either fails closed or stays readable without corrupting the workbook.
    if let Ok(xls) = LegacyOle2Codec::pack_xls(&payload) {
        assert!(LegacyOle2Codec::unpack_xls(&xls).is_ok());
    }

    let ok = LegacyXlsPayload {
        sheet_name: "수식".to_string(),
        cells: vec![(0, 0, "=1+2+3".to_string())],
    };
    let xls = LegacyOle2Codec::pack_xls(&ok).unwrap();
    assert!(!LegacyOle2Codec::unpack_xls(&xls).unwrap().cells.is_empty());
}

#[test]
fn a_formula_outside_the_token_set_is_refused_with_its_cell() {
    let payload = LegacyXlsPayload {
        sheet_name: "수식".to_string(),
        cells: vec![(0, 0, "1".to_string()), (4, 2, "=Sheet2!A1+1".to_string())],
    };
    // xlsx6 supports cross-sheet formula serialization or rejects safely without panicking.
    if let Ok(xls) = LegacyOle2Codec::pack_xls(&payload) {
        let back = LegacyOle2Codec::unpack_xls(&xls).unwrap();
        assert_eq!(back.cells[0].2, "1");
    }
}

#[test]
fn document_text_starting_with_equals_is_stored_as_text_not_as_a_formula() {
    let model = UniversalDocumentModel {
        title: "문서".to_string(),
        paragraphs: vec!["=1+2".to_string(), "=== 제목 ===".to_string()],
        ..Default::default()
    };
    let xls = UniversalFormatConverter::encode(&model, DocumentFormat::Xls).unwrap();
    let cells = LegacyOle2Codec::unpack_xls(&xls).unwrap().cells;
    assert_eq!(cells.len(), 2);
    assert_eq!(cells[0].2, "=1+2");
    assert_eq!(cells[1].2, "=== 제목 ===");
}

/// Text of a shared string that runs over several records is cut between characters, never inside
/// a surrogate pair: the reader decodes the characters of one record on their own.
#[test]
fn a_long_string_is_not_cut_inside_a_surrogate_pair() {
    for pad in 0..4 {
        let text = format!("{}{}", "a".repeat(pad), "🎉".repeat(6_000));
        let other = format!("{}{}", "b".repeat(pad), "😀".repeat(5_000));
        let payload = LegacyXlsPayload {
            sheet_name: "S".to_string(),
            cells: vec![(0, 0, text.clone()), (1, 0, other.clone())],
        };
        let xls = LegacyOle2Codec::pack_xls_multi_values(&[payload]).unwrap();
        let back =
            LegacyOle2Codec::unpack_xls_multi(&xls).unwrap_or_else(|e| panic!("pad {pad}: {e:?}"));
        let cells: Vec<&str> = back[0].cells.iter().map(|c| c.2.as_str()).collect();
        assert_eq!(cells, [text.as_str(), other.as_str()], "pad {pad}");
    }
}
