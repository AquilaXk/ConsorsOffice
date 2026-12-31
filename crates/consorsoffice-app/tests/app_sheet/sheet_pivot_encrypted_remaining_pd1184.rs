//! PD-1184: app IPC structured save/decode and the `xlsx6` encrypted path restore workbook watch
//! lists and custom sort lists across each other, for plain and encrypted XLSX, while wrong
//! passwords and tampered ciphertext fail closed without leaking metadata.

use consorsoffice_app::ConsorsOfficeIpcRouter;
use consorsoffice_formats::sheet_engine::codec_xlsx::{
    pack_encrypted_xlsx_via_xlsx6, unpack_encrypted_xlsx_via_xlsx6,
};
use consorsoffice_formats::{base64_codec, SheetStyling, StrictJsonValue, WorkbookWatchItem};

const PASSWORD: &str = "Remain#2026";
const LISTS: [&str; 3] = ["낮음", "보통", "높음"];
type SheetCells = (String, Vec<(u32, u32, String)>);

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

fn lists_json(value: &StrictJsonValue) -> Vec<Vec<String>> {
    value
        .as_array()
        .expect("customLists array")
        .iter()
        .map(|list| {
            list.as_array()
                .expect("custom list array")
                .iter()
                .map(|item| item.as_str().expect("item").to_string())
                .collect()
        })
        .collect()
}

fn watch_json(value: &StrictJsonValue) -> Vec<(String, String)> {
    value
        .as_array()
        .expect("watchList array")
        .iter()
        .map(|item| {
            let obj = item.as_object().expect("watch item object");
            (
                StrictJsonValue::get_field(obj, "sheet")
                    .and_then(StrictJsonValue::as_str)
                    .expect("watch sheet")
                    .to_string(),
                StrictJsonValue::get_field(obj, "ref")
                    .and_then(StrictJsonValue::as_str)
                    .expect("watch ref")
                    .to_string(),
            )
        })
        .collect()
}

fn save_request(password: Option<&str>) -> String {
    let password_field = password
        .map(|pw| format!(r#""savePassword": "{pw}","#))
        .unwrap_or_default();
    format!(
        r#"{{
        "sourceFormat": "xlsx",
        "targetFormat": "xlsx",
        "title": "암호화 잔여 경계",
        {password_field}
        "sheets": [
            {{"name": "데이터", "cells": [{{"ref": "A1", "raw": "등급"}}, {{"ref": "A2", "raw": "낮음"}}]}},
            {{"name": "요약", "cells": [{{"ref": "A1", "raw": "합계"}}]}}
        ],
        "watchList": [{{"sheet": "데이터", "ref": "A2"}}],
        "customLists": [["낮음","보통","높음"]]
    }}"#
    )
}

fn decode_request(bytes: &[u8], open_password: Option<&str>) -> String {
    let password_field = open_password
        .map(|pw| format!(r#","openPassword":"{pw}""#))
        .unwrap_or_default();
    format!(
        r#"{{"action":"decode","fileName":"remaining.xlsx","sourceBase64":"{}"{password_field}}}"#,
        base64_codec::encode(bytes)
    )
}

fn app_save(password: Option<&str>) -> Vec<u8> {
    let saved =
        ConsorsOfficeIpcRouter::dispatch("convert_document_format", &save_request(password))
            .unwrap();
    let b64 = field(&parse_obj(&saved), "convertedBase64")
        .as_str()
        .unwrap()
        .to_string();
    base64_codec::decode(&b64).unwrap()
}

fn assert_decoded_metadata(response: &str, expect_encrypted: bool) {
    let obj = parse_obj(response);
    if expect_encrypted {
        assert_eq!(field(&obj, "encrypted").as_bool(), Some(true));
    } else {
        assert!(
            StrictJsonValue::get_field(&obj, "encrypted").is_none(),
            "plain decode must not report encrypted"
        );
    }
    assert_eq!(
        watch_json(field(&obj, "watchList")),
        vec![("데이터".to_string(), "A2".to_string())]
    );
    assert_eq!(
        lists_json(field(&obj, "customLists")),
        vec![LISTS.map(str::to_string).to_vec()]
    );
}

#[test]
fn app_ipc_plain_and_encrypted_round_trips_restore_watch_and_custom_lists() {
    // Plain IPC structured save -> IPC decode.
    let plain = app_save(None);
    let decoded_plain =
        ConsorsOfficeIpcRouter::dispatch("convert_document_format", &decode_request(&plain, None))
            .unwrap();
    assert_decoded_metadata(&decoded_plain, false);

    // Encrypted app structured save -> IPC decode and xlsx6 engine path.
    let app_bytes = app_save(Some(PASSWORD));
    let decoded = ConsorsOfficeIpcRouter::dispatch(
        "convert_document_format",
        &decode_request(&app_bytes, Some(PASSWORD)),
    )
    .unwrap();
    assert_decoded_metadata(&decoded, true);
    let (sheets, styling) = unpack_encrypted_xlsx_via_xlsx6(&app_bytes, PASSWORD, true).unwrap();
    assert_eq!(sheets.len(), 2);
    assert_eq!(
        styling[0].1.watch_list,
        vec![WorkbookWatchItem {
            sheet: "데이터".to_string(),
            cell_ref: "A2".to_string(),
        }]
    );
    assert_eq!(
        styling[0].1.custom_lists,
        vec![LISTS.map(str::to_string).to_vec()]
    );

    // xlsx6 encrypted save -> IPC decode restores both metadata fields.
    let sheets_data: Vec<SheetCells> = vec![
        (
            "데이터".to_string(),
            vec![(0, 0, "등급".to_string()), (1, 0, "낮음".to_string())],
        ),
        ("요약".to_string(), vec![(0, 0, "합계".to_string())]),
    ];
    let xlsx6_styling = SheetStyling {
        watch_list: vec![WorkbookWatchItem {
            sheet: "데이터".to_string(),
            cell_ref: "A2".to_string(),
        }],
        custom_lists: vec![LISTS.map(str::to_string).to_vec()],
        ..Default::default()
    };
    let xlsx6_bytes =
        pack_encrypted_xlsx_via_xlsx6(&sheets_data, &[], &[xlsx6_styling], PASSWORD).unwrap();
    let decoded_xlsx6 = ConsorsOfficeIpcRouter::dispatch(
        "convert_document_format",
        &decode_request(&xlsx6_bytes, Some(PASSWORD)),
    )
    .unwrap();
    assert_decoded_metadata(&decoded_xlsx6, true);
}

#[test]
fn ipc_cross_path_encrypted_fail_closed_on_wrong_password_and_tamper() {
    let app_bytes = app_save(Some(PASSWORD));
    let xlsx6_bytes = pack_encrypted_xlsx_via_xlsx6(
        &[("데이터".to_string(), vec![(0, 0, "등급".to_string())])],
        &[],
        &[SheetStyling {
            watch_list: vec![WorkbookWatchItem {
                sheet: "데이터".to_string(),
                cell_ref: "A2".to_string(),
            }],
            custom_lists: vec![LISTS.map(str::to_string).to_vec()],
            ..Default::default()
        }],
        PASSWORD,
    )
    .unwrap();

    for bytes in [&app_bytes, &xlsx6_bytes] {
        let wrong = ConsorsOfficeIpcRouter::dispatch(
            "convert_document_format",
            &decode_request(bytes, Some("Wrong#2026")),
        )
        .expect("wrong password returns prompt json");
        assert!(wrong.contains("\"status\":\"WRONG_PASSWORD\""), "{wrong}");
        assert!(!wrong.contains("watchList"), "{wrong}");
        assert!(!wrong.contains("customLists"), "{wrong}");

        let mut tampered = bytes.clone();
        let at = tampered.len() * 3 / 4;
        tampered[at] ^= 0x5A;
        match ConsorsOfficeIpcRouter::dispatch(
            "convert_document_format",
            &decode_request(&tampered, Some(PASSWORD)),
        ) {
            Err(_) => {}
            Ok(resp) => {
                assert!(
                    resp.contains("\"status\":\"WRONG_PASSWORD\""),
                    "tampered encrypted payload must fail closed, got {resp}"
                );
                assert!(!resp.contains("watchList"), "{resp}");
                assert!(!resp.contains("customLists"), "{resp}");
            }
        }
        assert!(unpack_encrypted_xlsx_via_xlsx6(bytes, "Wrong#2026", true).is_err());
        assert!(unpack_encrypted_xlsx_via_xlsx6(&tampered, PASSWORD, true).is_err());
    }
}
