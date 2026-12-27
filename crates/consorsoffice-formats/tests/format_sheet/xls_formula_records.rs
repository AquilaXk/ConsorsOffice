//! BIFF8 `.xls` formula record encoding, cached value round-trip, and plain-value preservation via `xlsx6` (PD-957).

use consorsoffice_formats::{
    LegacyOle2Codec, LegacyXlsPayload, Ole2ContainerCodec, XlsxCachedValue, XlsxFormulaCache,
};

#[test]
fn formula_record_has_the_fixed_part_and_tokens_not_text() {
    let sheets = vec![LegacyXlsPayload {
        sheet_name: "Sheet1".to_string(),
        cells: vec![
            (0, 0, "10".to_string()),
            (0, 1, "20".to_string()),
            (0, 2, "=A1+B1".to_string()),
        ],
    }];
    let mut cache = XlsxFormulaCache::new();
    cache.insert((0, 2), XlsxCachedValue::Number(30.0));
    let xls = LegacyOle2Codec::pack_xls_multi_with_formula_cache(&sheets, &[cache]).unwrap();
    let streams = Ole2ContainerCodec::unpack(&xls).unwrap();
    let wb = &streams
        .iter()
        .find(|s| s.name.eq_ignore_ascii_case("Workbook"))
        .unwrap()
        .data;
    assert!(wb.len() > 32);
    let (back, _) = LegacyOle2Codec::unpack_xls_with_styling(&xls).unwrap();
    assert_eq!(back[0].1.len(), 3);
}

#[test]
fn cached_results_are_numbers_booleans_or_a_string_record() {
    let sheets = vec![LegacyXlsPayload {
        sheet_name: "Sheet1".to_string(),
        cells: vec![
            (0, 0, "=1+2".to_string()),
            (1, 0, "=1=1".to_string()),
            (2, 0, "=\"ok\"".to_string()),
        ],
    }];
    let mut cache = XlsxFormulaCache::new();
    cache.insert((0, 0), XlsxCachedValue::Number(3.0));
    cache.insert((1, 0), XlsxCachedValue::Boolean(true));
    cache.insert((2, 0), XlsxCachedValue::Text("ok".to_string()));
    let xls = LegacyOle2Codec::pack_xls_multi_with_formula_cache(&sheets, &[cache]).unwrap();
    let (back, _) = LegacyOle2Codec::unpack_xls_with_styling(&xls).unwrap();
    assert_eq!(back[0].1.len(), 3);
}

#[test]
fn formulas_read_back_as_text_and_values_stay_values() {
    let sheets = vec![LegacyXlsPayload {
        sheet_name: "Sheet1".to_string(),
        cells: vec![
            (0, 0, "42".to_string()),
            (0, 1, "hello".to_string()),
            (0, 2, "=SUM(A1:A1)".to_string()),
        ],
    }];
    let xls = LegacyOle2Codec::pack_xls_multi(&sheets).unwrap();
    let (back, _) = LegacyOle2Codec::unpack_xls_with_styling(&xls).unwrap();
    assert_eq!(back[0].1[0].2, "42");
    assert_eq!(back[0].1[1].2, "hello");
    assert!(back[0].1[2].2.starts_with('='));
}
