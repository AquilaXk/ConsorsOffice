//! PD-1183: the app structured-save encrypted XLSX opens through the xlsx6 engine path and an
//! xlsx6-written encrypted XLSX opens through the app decode path, restoring workbook custom sort
//! lists in both directions with wrong passwords and tampered ciphertext failing closed.

use consorsoffice_app::ConsorsOfficeIpcRouter;
use consorsoffice_formats::sheet_engine::codec_xlsx::{
    pack_encrypted_xlsx_via_xlsx6, unpack_encrypted_xlsx_via_xlsx6,
};
use consorsoffice_formats::{base64_codec, StrictJsonValue};

const PASSWORD: &str = "Cross#2026";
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

fn save_request() -> String {
    format!(
        r#"{{
        "sourceFormat": "xlsx",
        "targetFormat": "xlsx",
        "title": "암호화 교차 호환",
        "savePassword": "{PASSWORD}",
        "sheets": [
            {{"name": "데이터", "cells": [{{"ref": "A1", "raw": "등급"}}, {{"ref": "A2", "raw": "낮음"}}]}},
            {{"name": "요약", "cells": [{{"ref": "A1", "raw": "합계"}}]}}
        ],
        "customLists": [["낮음","보통","높음"]]
    }}"#
    )
}

fn decode_request(bytes: &[u8], open_password: &str) -> String {
    format!(
        r#"{{"action":"decode","fileName":"encrypted.xlsx","sourceBase64":"{}","openPassword":"{open_password}"}}"#,
        base64_codec::encode(bytes)
    )
}

fn app_encrypted_save() -> Vec<u8> {
    let saved =
        ConsorsOfficeIpcRouter::dispatch("convert_document_format", &save_request()).unwrap();
    let b64 = field(&parse_obj(&saved), "convertedBase64")
        .as_str()
        .unwrap()
        .to_string();
    base64_codec::decode(&b64).unwrap()
}

#[test]
fn app_save_and_xlsx6_encrypted_workbooks_open_through_the_opposite_path() {
    let app_bytes = app_encrypted_save();
    assert!(app_bytes.starts_with(&[0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1]));
    assert_eq!(
        u32::from_le_bytes(app_bytes[56..60].try_into().unwrap()),
        0,
        "app encrypted save uses the flat OLE2 container"
    );

    // App structured save (ooxml_crypto) -> xlsx6 engine path.
    let (sheets, styling) = unpack_encrypted_xlsx_via_xlsx6(&app_bytes, PASSWORD, true)
        .expect("xlsx6 path opens the app encrypted save");
    assert_eq!(sheets.len(), 2);
    assert_eq!(
        styling[0].1.custom_lists,
        vec![LISTS.map(str::to_string).to_vec()]
    );

    // xlsx6 path save -> app decode (decrypt_ooxml + XLSX rich decode).
    let sheets_data: Vec<SheetCells> = vec![
        (
            "데이터".to_string(),
            vec![(0, 0, "등급".to_string()), (1, 0, "낮음".to_string())],
        ),
        ("요약".to_string(), vec![(0, 0, "합계".to_string())]),
    ];
    let styling_data = styling.clone();
    let xlsx6_bytes = pack_encrypted_xlsx_via_xlsx6(
        &sheets_data,
        &[],
        std::slice::from_ref(&styling_data[0].1),
        PASSWORD,
    )
    .expect("xlsx6 encrypted save");
    let decoded = ConsorsOfficeIpcRouter::dispatch(
        "convert_document_format",
        &decode_request(&xlsx6_bytes, PASSWORD),
    )
    .expect("app decode opens the xlsx6-written container");
    let obj = parse_obj(&decoded);
    assert_eq!(field(&obj, "encrypted").as_bool(), Some(true));
    assert_eq!(
        lists_json(field(&obj, "customLists")),
        vec![LISTS.map(str::to_string).to_vec()]
    );
}

#[test]
fn cross_path_wrong_password_and_tampered_ciphertext_fail_closed() {
    let app_bytes = app_encrypted_save();
    let sheets_data: Vec<SheetCells> =
        vec![("데이터".to_string(), vec![(0, 0, "등급".to_string())])];
    let xlsx6_styling = consorsoffice_formats::SheetStyling {
        custom_lists: vec![LISTS.map(str::to_string).to_vec()],
        ..Default::default()
    };
    let xlsx6_bytes =
        pack_encrypted_xlsx_via_xlsx6(&sheets_data, &[], &[xlsx6_styling], PASSWORD).unwrap();

    for bytes in [&app_bytes, &xlsx6_bytes] {
        let wrong = ConsorsOfficeIpcRouter::dispatch(
            "convert_document_format",
            &decode_request(bytes, "Wrong#2026"),
        )
        .expect("wrong password returns prompt json");
        assert!(wrong.contains("\"status\":\"WRONG_PASSWORD\""), "{wrong}");
        assert!(!wrong.contains("customLists"), "{wrong}");

        let mut tampered = bytes.clone();
        let at = tampered.len() * 3 / 4;
        tampered[at] ^= 0x5A;
        match ConsorsOfficeIpcRouter::dispatch(
            "convert_document_format",
            &decode_request(&tampered, PASSWORD),
        ) {
            Err(_) => {}
            Ok(resp) => assert!(
                resp.contains("\"status\":\"WRONG_PASSWORD\""),
                "tampered encrypted payload must fail closed, got {resp}"
            ),
        }
    }

    assert!(matches!(
        unpack_encrypted_xlsx_via_xlsx6(&app_bytes, "Wrong#2026", true),
        Err(consorsoffice_formats::ConsorsOfficeError::WrongPassword)
    ));
    let mut tampered_app = app_bytes.clone();
    let at = tampered_app.len() * 3 / 4;
    tampered_app[at] ^= 0x5A;
    assert!(unpack_encrypted_xlsx_via_xlsx6(&tampered_app, PASSWORD, true).is_err());
}
