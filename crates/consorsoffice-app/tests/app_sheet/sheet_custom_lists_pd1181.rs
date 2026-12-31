//! PD-1181: workbook custom sort lists survive structured save → XLSX/ODS → decode JSON, stay
//! beside the watch list, and malformed or over-budget lists are rejected Fail-Closed.

use consorsoffice_app::ConsorsOfficeIpcRouter;
use consorsoffice_formats::{
    base64_codec, ConsorsOfficeError, StrictJsonValue, ZipArchiveCodec, ZipSecurityPolicy,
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

fn save_request(target: &str, extra: &str) -> String {
    format!(
        r#"{{
        "sourceFormat": "xlsx",
        "targetFormat": "{target}",
        "title": "사용자 지정 목록",
        "sheets": [
            {{"name": "데이터", "cells": [{{"ref": "A1", "raw": "등급"}}, {{"ref": "A2", "raw": "낮음"}}]}},
            {{"name": "요약", "cells": [{{"ref": "A1", "raw": "합계"}}]}}
        ]
        {extra}
    }}"#
    )
}

fn zip_part(bytes: &[u8], path: &str) -> String {
    let entries = ZipArchiveCodec::unpack(bytes, &ZipSecurityPolicy::default()).unwrap();
    let entry = entries
        .into_iter()
        .find(|e| e.path == path)
        .unwrap_or_else(|| panic!("missing part {path}"));
    String::from_utf8(entry.data).unwrap()
}

fn decode_json(bytes: &[u8], file_name: &str) -> Vec<(String, StrictJsonValue)> {
    let b64 = base64_codec::encode(bytes);
    let req = format!(r#"{{"action":"decode","fileName":"{file_name}","sourceBase64":"{b64}"}}"#);
    let decoded = ConsorsOfficeIpcRouter::dispatch("convert_document_format", &req).unwrap();
    parse_obj(&decoded)
}

fn json_lists(value: &StrictJsonValue) -> Vec<Vec<String>> {
    value
        .as_array()
        .expect("customLists array")
        .iter()
        .map(|list| {
            list.as_array()
                .expect("custom list array")
                .iter()
                .map(|item| item.as_str().expect("custom list item").to_string())
                .collect()
        })
        .collect()
}

#[test]
fn custom_lists_round_trip_through_xlsx_and_ods_structured_save_decode() {
    let lists = vec![
        vec!["낮음".to_string(), "보통".to_string(), "높음".to_string()],
        vec!["서울 & 부산".to_string(), "<등급>".to_string()],
    ];
    let extra = r#",
        "watchList": [{"sheet": "데이터", "ref": "A2"}],
        "customLists": [["낮음","보통","높음"],["서울 & 부산","<등급>"]]
    "#;
    let saved =
        ConsorsOfficeIpcRouter::dispatch("convert_document_format", &save_request("xlsx", extra))
            .expect("xlsx save succeeds");
    let b64 = field(&parse_obj(&saved), "convertedBase64")
        .as_str()
        .unwrap()
        .to_string();
    let bytes = base64_codec::decode(&b64).unwrap();
    let wb_xml = zip_part(&bytes, "xl/workbook.xml");
    assert!(wb_xml.contains("watchItems"), "{wb_xml}");
    assert!(wb_xml.contains("<eo:customLists>"), "{wb_xml}");
    assert!(
        wb_xml.contains("<eo:item>서울 &amp; 부산</eo:item>"),
        "{wb_xml}"
    );
    let decoded = decode_json(&bytes, "custom.xlsx");
    assert_eq!(json_lists(field(&decoded, "customLists")), lists);
    assert_eq!(
        field(&decoded, "watchList").as_array().unwrap().len(),
        1,
        "watchList stays beside customLists"
    );

    let saved_ods =
        ConsorsOfficeIpcRouter::dispatch("convert_document_format", &save_request("ods", extra))
            .expect("ods save succeeds");
    let b64_ods = field(&parse_obj(&saved_ods), "convertedBase64")
        .as_str()
        .unwrap()
        .to_string();
    let ods_bytes = base64_codec::decode(&b64_ods).unwrap();
    assert!(
        zip_part(&ods_bytes, "settings.xml").contains("EoCustomLists"),
        "ODS keeps the workbook custom lists"
    );
    let ods_decoded = decode_json(&ods_bytes, "custom.ods");
    assert_eq!(json_lists(field(&ods_decoded, "customLists")), lists);

    // A workbook saved without customLists omits the field on decode.
    let plain =
        ConsorsOfficeIpcRouter::dispatch("convert_document_format", &save_request("xlsx", ""))
            .unwrap();
    let plain_bytes = base64_codec::decode(
        field(&parse_obj(&plain), "convertedBase64")
            .as_str()
            .unwrap(),
    )
    .unwrap();
    let plain_decoded = decode_json(&plain_bytes, "plain.xlsx");
    assert!(StrictJsonValue::get_field(&plain_decoded, "customLists").is_none());
    assert!(!zip_part(&plain_bytes, "xl/workbook.xml").contains("customLists"));
}

#[test]
fn custom_lists_save_payload_fails_closed_on_malformed_and_over_budget_lists() {
    let long_item = "가".repeat(256);
    let too_many_items = (0..=255)
        .map(|i| format!("\"항목{i}\""))
        .collect::<Vec<_>>()
        .join(",");
    let too_many_lists = (0..=20)
        .map(|i| format!("[\"목록{i}\"]"))
        .collect::<Vec<_>>()
        .join(",");
    let cases = [
        r#""customLists": "bad""#.to_string(),
        r#""customLists": [["낮음"], "bad"]"#.to_string(),
        r#""customLists": [[1]]"#.to_string(),
        r#""customLists": [[]]"#.to_string(),
        r#""customLists": [["   "]]"#.to_string(),
        r#""customLists": [["a\u0001b"]]"#.to_string(),
        format!(r#""customLists": [["{long_item}"]]"#),
        format!(r#""customLists": [{too_many_items}]"#),
        format!(r#""customLists": [{too_many_lists}]"#),
    ];
    for case in cases {
        let err = ConsorsOfficeIpcRouter::dispatch(
            "convert_document_format",
            &save_request("xlsx", &format!(",{case}")),
        )
        .expect_err(&case);
        assert!(
            matches!(
                err,
                ConsorsOfficeError::InvalidArgument(_)
                    | ConsorsOfficeError::ResourceBudgetExceeded(_)
            ),
            "{case}: {err:?}"
        );
    }
}
