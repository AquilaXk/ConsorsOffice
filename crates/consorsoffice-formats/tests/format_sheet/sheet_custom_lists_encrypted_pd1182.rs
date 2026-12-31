//! PD-1182: encrypted XLSX save and open keep the workbook custom sort lists extension
//! (`eo:customLists`) through the `xlsx6` engine path, and fail closed on wrong passwords,
//! missing or malformed parts, and over-budget lists while plain XLSX and ODS stay intact.

use consorsoffice_formats::sheet_engine::codec_xlsx::{
    pack_encrypted_xlsx_via_xlsx6, unpack_encrypted_xlsx_via_xlsx6,
};
use consorsoffice_formats::{
    ConsorsOfficeError, OdfCodec, OoxmlCodec, SheetStyling, WorkbookWatchItem, ZipArchiveCodec,
    ZipSecurityPolicy, MAX_CUSTOM_LIST_ITEMS,
};

type SheetCells = (String, Vec<(u32, u32, String)>);

fn sample_sheets() -> Vec<SheetCells> {
    vec![(
        "데이터".to_string(),
        vec![
            (0, 0, "등급".to_string()),
            (1, 0, "낮음".to_string()),
            (2, 0, "높음".to_string()),
        ],
    )]
}

fn sample_lists() -> Vec<Vec<String>> {
    vec![
        vec!["낮음".to_string(), "보통".to_string(), "높음".to_string()],
        vec!["서울 & 부산".to_string(), "<등급> \"A\"".to_string()],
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

fn replace_zip_part(bytes: &[u8], target: &str, content: Option<Vec<u8>>) -> Vec<u8> {
    let entries = ZipArchiveCodec::unpack(bytes, &ZipSecurityPolicy::default()).unwrap();
    let updated: Vec<(String, Vec<u8>)> = entries
        .into_iter()
        .filter(|e| e.path != target || content.is_some())
        .map(|e| {
            if e.path == target {
                (e.path, content.clone().unwrap_or_default())
            } else {
                (e.path, e.data)
            }
        })
        .collect();
    ZipArchiveCodec::pack_compressed(&updated).unwrap()
}

#[test]
fn encrypted_xlsx_round_trip_restores_workbook_custom_lists() {
    let sheets = sample_sheets();
    let styling = SheetStyling {
        watch_list: vec![WorkbookWatchItem {
            sheet: "데이터".to_string(),
            cell_ref: "A2".to_string(),
        }],
        custom_lists: sample_lists(),
        ..Default::default()
    };
    let encrypted =
        pack_encrypted_xlsx_via_xlsx6(&sheets, &[], std::slice::from_ref(&styling), "목록#2026")
            .unwrap();
    assert!(encrypted.starts_with(&[0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1]));

    let plain = xlsx6::decrypt_agile_ooxml_bytes(
        &encrypted,
        "목록#2026",
        consorsoffice_formats::sheet_engine::consorsoffice_agile_crypto_limits(),
    )
    .expect("xlsx6 decrypts our encrypted package");
    let wb_xml = part_text(&plain, "xl/workbook.xml");
    assert!(wb_xml.contains("<eo:customLists>"), "{wb_xml}");
    assert!(wb_xml.contains("<eo:item>낮음</eo:item>"), "{wb_xml}");
    assert!(
        wb_xml.contains("<eo:item>서울 &amp; 부산</eo:item>"),
        "{wb_xml}"
    );
    assert!(
        wb_xml.contains("<eo:item>&lt;등급&gt; &quot;A&quot;</eo:item>"),
        "{wb_xml}"
    );
    assert_eq!(wb_xml.matches("<extLst>").count(), 1, "{wb_xml}");

    let (back_sheets, back_styling) =
        unpack_encrypted_xlsx_via_xlsx6(&encrypted, "목록#2026", true).expect("encrypted open");
    assert_eq!(back_sheets, sheets);
    let first = &back_styling[0].1;
    assert_eq!(first.custom_lists, styling.custom_lists);
    assert_eq!(first.watch_list, styling.watch_list);

    // The encrypted package also stays readable by the xlsx6 engine itself.
    let engine = xlsx6::edit::WorkbookEngine::from_encrypted_xlsx_bytes(
        &encrypted,
        "목록#2026",
        consorsoffice_formats::sheet_engine::consorsoffice_agile_crypto_limits(),
        &consorsoffice_formats::sheet_engine::consorsoffice_ooxml_limits(),
    )
    .expect("xlsx6 engine opens our encrypted workbook");
    assert_eq!(engine.sheet_count(), 1);

    // Wrong password fails closed as a wrong password, not as an empty workbook.
    assert!(matches!(
        unpack_encrypted_xlsx_via_xlsx6(&encrypted, "틀린암호", true),
        Err(ConsorsOfficeError::WrongPassword)
    ));

    // A flipped ciphertext byte fails the integrity check instead of returning damaged content.
    let mut tampered = encrypted.clone();
    let at = tampered.len() * 3 / 4;
    tampered[at] ^= 0x5A;
    assert!(unpack_encrypted_xlsx_via_xlsx6(&tampered, "목록#2026", true).is_err());

    // Plain XLSX and ODS round trips are unchanged beside the encrypted path.
    let plain_xlsx =
        OoxmlCodec::pack_xlsx_multi_styled(&sheets, &[], std::slice::from_ref(&styling)).unwrap();
    let (_, plain_back) = OoxmlCodec::unpack_xlsx_with_styling(&plain_xlsx).unwrap();
    assert_eq!(plain_back[0].1.custom_lists, styling.custom_lists);
    let plain_ods =
        OdfCodec::pack_ods_multi_styled(&sheets, std::slice::from_ref(&styling)).unwrap();
    let (_, ods_back) = OdfCodec::unpack_ods_with_styling(&plain_ods).unwrap();
    assert_eq!(ods_back[0].1.custom_lists, styling.custom_lists);
}

#[test]
fn encrypted_xlsx_custom_lists_fail_closed_on_corrupt_parts_and_bad_lists() {
    let sheets = sample_sheets();
    let too_many_items = SheetStyling {
        custom_lists: vec![(0..=MAX_CUSTOM_LIST_ITEMS)
            .map(|i| format!("항목{i}"))
            .collect()],
        ..Default::default()
    };
    assert!(pack_encrypted_xlsx_via_xlsx6(&sheets, &[], &[too_many_items], "pw").is_err());

    let base =
        OoxmlCodec::pack_xlsx_multi_styled(&sheets, &[], &[SheetStyling::default()]).unwrap();
    let wb_xml = part_text(&base, "xl/workbook.xml");
    let over_budget = format!(
        "<eo:customLists><eo:list>{}</eo:list></eo:customLists>",
        "<eo:item>가</eo:item>".repeat(MAX_CUSTOM_LIST_ITEMS + 1)
    );
    let poisoned_wb = wb_xml.replace(
        "</workbook>",
        &format!(
            "<extLst><ext uri=\"{{E0B34890-0002-4B1E-9B01-000000004890}}\" xmlns:eo=\"urn:consorsoffice:sheet:meta\">{over_budget}</ext></extLst></workbook>"
        ),
    );
    let cases = [
        replace_zip_part(&base, "xl/workbook.xml", Some(poisoned_wb.into_bytes())),
        replace_zip_part(
            &base,
            "xl/workbook.xml",
            Some(b"<workbook><broken".to_vec()),
        ),
        replace_zip_part(&base, "xl/workbook.xml", None),
    ];
    for plain in cases {
        let entropy = xlsx6::ooxml::AgileEntropy {
            key_data_salt: [1u8; 16],
            password_salt: [2u8; 16],
            verifier_input: [3u8; 16],
            secret_key: vec![4u8; 32],
            hmac_key: vec![5u8; 64],
        };
        let encrypted = xlsx6::encrypt_agile_ooxml_bytes(
            &plain,
            "part-pw",
            xlsx6::ooxml::AgileEncryptionProfile::AES256_SHA512,
            &entropy,
        )
        .unwrap();
        assert!(
            unpack_encrypted_xlsx_via_xlsx6(&encrypted, "part-pw", true).is_err(),
            "corrupt encrypted part must fail closed"
        );
    }
}
