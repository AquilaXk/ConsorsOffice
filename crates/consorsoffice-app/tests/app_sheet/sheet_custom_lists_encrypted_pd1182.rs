//! PD-1182: encrypted structured XLSX save → decode restores workbook custom sort lists through
//! the app IPC path, and wrong passwords or damaged encrypted parts fail closed.

use consorsoffice_app::ConsorsOfficeIpcRouter;
use consorsoffice_formats::{
    base64_codec, decrypt_ooxml, encrypt_ooxml_agile, StrictJsonValue, ZipArchiveCodec,
    ZipSecurityPolicy,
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

fn zip_part(bytes: &[u8], path: &str) -> String {
    let entries = ZipArchiveCodec::unpack(bytes, &ZipSecurityPolicy::default()).unwrap();
    String::from_utf8(
        entries
            .into_iter()
            .find(|e| e.path == path)
            .unwrap_or_else(|| panic!("missing part {path}"))
            .data,
    )
    .unwrap()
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

const LISTS: [[&str; 3]; 1] = [["낮음", "보통", "높음"]];
const PASSWORD: &str = "Enc#2026";

fn save_request() -> String {
    format!(
        r#"{{
        "sourceFormat": "xlsx",
        "targetFormat": "xlsx",
        "title": "암호화 사용자 지정 목록",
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

#[test]
fn encrypted_save_decode_restores_custom_lists_and_fails_closed_on_wrong_password() {
    let saved =
        ConsorsOfficeIpcRouter::dispatch("convert_document_format", &save_request()).unwrap();
    let b64 = field(&parse_obj(&saved), "convertedBase64")
        .as_str()
        .unwrap()
        .to_string();
    let bytes = base64_codec::decode(&b64).unwrap();
    assert!(bytes.starts_with(&[0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1]));

    let plain = decrypt_ooxml(&bytes, PASSWORD).expect("encrypted save decrypts");
    let wb_xml = zip_part(&plain, "xl/workbook.xml");
    assert!(wb_xml.contains("<eo:customLists>"), "{wb_xml}");
    assert!(wb_xml.contains("<eo:item>낮음</eo:item>"), "{wb_xml}");

    let decoded = ConsorsOfficeIpcRouter::dispatch(
        "convert_document_format",
        &decode_request(&bytes, PASSWORD),
    )
    .expect("encrypted decode succeeds");
    let obj = parse_obj(&decoded);
    assert_eq!(field(&obj, "encrypted").as_bool(), Some(true));
    assert_eq!(
        lists_json(field(&obj, "customLists")),
        vec![LISTS[0].map(str::to_string).to_vec()]
    );

    let wrong = ConsorsOfficeIpcRouter::dispatch(
        "convert_document_format",
        &decode_request(&bytes, "Wrong#2026"),
    )
    .expect("wrong password returns prompt json");
    assert!(wrong.contains("\"status\":\"WRONG_PASSWORD\""), "{wrong}");
    assert!(!wrong.contains("customLists"), "{wrong}");

    // Flipping a ciphertext byte must not produce a decoded workbook.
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

    // A valid password over a damaged workbook part (over-budget custom lists) is rejected.
    let poisoned = wb_xml.replace(
        "</workbook>",
        &format!(
            "<extLst><ext uri=\"{{E0B34890-0002-4B1E-9B01-000000004890}}\" xmlns:eo=\"urn:consorsoffice:sheet:meta\"><eo:customLists><eo:list>{}</eo:list></eo:customLists></ext></extLst></workbook>",
            "<eo:item>가</eo:item>".repeat(256)
        ),
    );
    let damaged_plain = replace_zip_part(&plain, "xl/workbook.xml", poisoned.into_bytes());
    let damaged = encrypt_ooxml_agile(&damaged_plain, PASSWORD).unwrap();
    assert!(
        ConsorsOfficeIpcRouter::dispatch(
            "convert_document_format",
            &decode_request(&damaged, PASSWORD)
        )
        .is_err(),
        "damaged encrypted part must fail closed"
    );
}
