//! PD-1175: Pivot table alternative text options survive structured save/decode JSON
//! (`options.altTitle` / `options.altDescription`) with fail-closed limits and input checks.

use consorsoffice_app::ConsorsOfficeIpcRouter;
use consorsoffice_formats::{
    ConsorsOfficeError, StrictJsonValue, MAX_PIVOT_ALT_DESCRIPTION_BYTES, MAX_PIVOT_ALT_TITLE_BYTES,
};

fn parse_obj(json: &str) -> Vec<(String, StrictJsonValue)> {
    match StrictJsonValue::parse(json).expect("valid JSON response") {
        StrictJsonValue::Object(entries) => entries,
        other => panic!("expected root JSON object, got {other:?}"),
    }
}

fn field<'a>(entries: &'a [(String, StrictJsonValue)], key: &str) -> &'a StrictJsonValue {
    StrictJsonValue::get_field(entries, key)
        .unwrap_or_else(|| panic!("missing JSON field '{key}' in {entries:?}"))
}

fn save_request(options_field: &str) -> String {
    format!(
        r#"{{
        "targetFormat": "xlsx",
        "title": "피벗 대체 텍스트",
        "sheets": [
            {{
                "name": "데이터",
                "cells": [
                    {{"ref": "A1", "raw": "부서"}},
                    {{"ref": "B1", "raw": "매출"}},
                    {{"ref": "A2", "raw": "영업"}},
                    {{"ref": "B2", "raw": "500"}}
                ]
            }},
            {{
                "name": "요약",
                "cells": [{{"ref": "A1", "raw": "요약"}}],
                "pivots": [{{
                    "name": "피벗 테이블1",
                    "cacheId": 1,
                    "sourceSheet": "데이터",
                    "sourceRange": "A1:B2",
                    "sourceTable": null,
                    "hasHeader": true,
                    "location": "B2:C4",
                    "fieldNames": ["부서", "매출"],
                    "rowFields": [0],
                    "colFields": [],
                    "filterFields": [],
                    "valueFields": [{{"col": 1, "agg": "sum", "name": "합계:매출"}}],
                    "filters": [],
                    "slicers": []{options_field}
                }}]
            }}
        ]
    }}"#
    )
}

fn save_err(options_field: &str) -> ConsorsOfficeError {
    ConsorsOfficeIpcRouter::dispatch("convert_document_format", &save_request(options_field))
        .expect_err("hostile pivot options must fail closed")
}

fn decode_pivot(options_field: &str) -> Vec<(String, StrictJsonValue)> {
    let saved =
        ConsorsOfficeIpcRouter::dispatch("convert_document_format", &save_request(options_field))
            .expect("structured save succeeds");
    let b64 = field(&parse_obj(&saved), "convertedBase64")
        .as_str()
        .unwrap()
        .to_string();
    let dec_req =
        format!(r#"{{"action":"decode","fileName":"pivot.xlsx","sourceBase64":"{b64}"}}"#);
    let decoded = ConsorsOfficeIpcRouter::dispatch("convert_document_format", &dec_req).unwrap();
    let dec_obj = parse_obj(&decoded);
    let sheets = field(&dec_obj, "sheets").as_array().unwrap();
    let summary = sheets[1].as_object().unwrap();
    let pivots = field(summary, "pivots").as_array().unwrap();
    assert_eq!(pivots.len(), 1);
    pivots[0].as_object().unwrap().to_vec()
}

#[test]
fn alt_text_options_round_trip_through_structured_save_and_decode() {
    let pivot = decode_pivot(
        r#", "options": {"altTitle": "지역별 매출", "altDescription": "지역별 매출 요약입니다.\n둘째 줄"}"#,
    );
    let options = field(&pivot, "options").as_object().unwrap();
    assert_eq!(field(options, "altTitle").as_str(), Some("지역별 매출"));
    assert_eq!(
        field(options, "altDescription").as_str(),
        Some("지역별 매출 요약입니다.\n둘째 줄")
    );
}

#[test]
fn alt_text_missing_or_null_options_decode_to_defaults_without_breaking_old_files() {
    for suffix in [
        "",
        r#", "options": {}"#,
        r#", "options": {"altTitle": null, "altDescription": null}"#,
    ] {
        let pivot = decode_pivot(suffix);
        assert!(
            StrictJsonValue::get_field(&pivot, "options").is_none(),
            "default options are omitted from JSON: {suffix}"
        );
    }
}

#[test]
fn alt_text_limits_accept_exact_boundaries_and_refuse_over_limit() {
    let title = "a".repeat(MAX_PIVOT_ALT_TITLE_BYTES);
    let description = "b".repeat(MAX_PIVOT_ALT_DESCRIPTION_BYTES);
    let pivot = decode_pivot(&format!(
        r#", "options": {{"altTitle": "{title}", "altDescription": "{description}"}}"#
    ));
    let options = field(&pivot, "options").as_object().unwrap();
    assert_eq!(
        field(options, "altTitle").as_str().unwrap().len(),
        MAX_PIVOT_ALT_TITLE_BYTES
    );
    assert_eq!(
        field(options, "altDescription").as_str().unwrap().len(),
        MAX_PIVOT_ALT_DESCRIPTION_BYTES
    );

    let over_title = "a".repeat(MAX_PIVOT_ALT_TITLE_BYTES + 1);
    assert!(matches!(
        save_err(&format!(r#", "options": {{"altTitle": "{over_title}"}}"#)),
        ConsorsOfficeError::ResourceBudgetExceeded(_)
    ));

    let over_description = "b".repeat(MAX_PIVOT_ALT_DESCRIPTION_BYTES + 1);
    assert!(matches!(
        save_err(&format!(
            r#", "options": {{"altDescription": "{over_description}"}}"#
        )),
        ConsorsOfficeError::ResourceBudgetExceeded(_)
    ));
}

#[test]
fn alt_text_rejects_wrong_types_control_chars_and_malformed_escapes() {
    for suffix in [
        r#", "options": []"#,
        r#", "options": "text""#,
        r#", "options": {"altTitle": 7}"#,
        r#", "options": {"altDescription": false}"#,
        r#", "options": {"altTitle": "a\u0001b"}"#,
        r#", "options": {"altDescription": "a\u0007b"}"#,
    ] {
        assert!(
            matches!(save_err(suffix), ConsorsOfficeError::InvalidArgument(_)),
            "rejects {suffix}"
        );
    }
    for suffix in [
        r#", "options": {"altTitle": "\uD800"}"#,
        r#", "options": {"altDescription": "\uDC00"}"#,
    ] {
        let _ = save_err(suffix);
    }
}
