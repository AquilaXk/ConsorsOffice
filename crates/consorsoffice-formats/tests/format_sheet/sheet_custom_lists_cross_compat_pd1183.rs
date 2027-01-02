//! PD-1183: encrypted XLSX containers written by the sheet engine encrypted path and by the
//! `ooxml_crypto` structured-save path open through the opposite path and restore the workbook
//! custom sort lists, while wrong passwords, tampered ciphertext, and unsupported OLE2 layouts
//! still fail closed.

use consorsoffice_formats::sheet_engine::codec_xlsx::{pack_encrypted_xlsx, unpack_encrypted_xlsx};
use consorsoffice_formats::{
    decrypt_ooxml, encrypt_ooxml_agile, verify_encrypted_ooxml_container, ConsorsOfficeError,
    OdfCodec, OoxmlCodec, SheetStyling, UniversalFormatConverter, WorkbookWatchItem,
    MAX_CUSTOM_LISTS, MAX_CUSTOM_LIST_ITEMS,
};

const PASSWORD: &str = "교차#2026";

type SheetCells = (String, Vec<(u32, u32, String)>);

fn sample_sheets() -> Vec<SheetCells> {
    vec![
        (
            "데이터".to_string(),
            vec![
                (0, 0, "등급".to_string()),
                (1, 0, "낮음".to_string()),
                (2, 0, "높음".to_string()),
            ],
        ),
        ("요약".to_string(), vec![(0, 0, "합계".to_string())]),
    ]
}

fn sample_lists() -> Vec<Vec<String>> {
    vec![
        vec!["낮음".to_string(), "보통".to_string(), "높음".to_string()],
        vec!["서울 & 부산".to_string(), "<등급> \"A\"".to_string()],
    ]
}

fn sample_styling() -> SheetStyling {
    SheetStyling {
        watch_list: vec![WorkbookWatchItem {
            sheet: "데이터".to_string(),
            cell_ref: "A2".to_string(),
        }],
        custom_lists: sample_lists(),
        ..Default::default()
    }
}

fn assert_flat_ole2_header(bytes: &[u8]) {
    assert!(bytes.starts_with(&[0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1]));
    let cutoff = u32::from_le_bytes(bytes[56..60].try_into().unwrap());
    assert_eq!(cutoff, 0, "encrypted containers use the flat OLE2 layout");
}

fn flips_ciphertext_byte(bytes: &[u8]) -> Vec<u8> {
    let mut tampered = bytes.to_vec();
    let at = tampered.len() * 3 / 4;
    tampered[at] ^= 0x5A;
    tampered
}

#[test]
fn encrypted_xlsx_cross_path_round_trip_restores_custom_lists() {
    let sheets = sample_sheets();
    let styling = sample_styling();

    // Path A: sheet engine encrypted codec writes the encrypted package.
    let engine_encrypted =
        pack_encrypted_xlsx(&sheets, &[], std::slice::from_ref(&styling), PASSWORD).unwrap();
    assert_flat_ole2_header(&engine_encrypted);
    assert!(
        consorsoffice_formats::encrypted_container::is_ole2_offcrypto_encrypted(&engine_encrypted)
    );

    // Path B: the app structured-save path encrypts the ordinary XLSX package with ooxml_crypto.
    let plain_xlsx =
        OoxmlCodec::pack_xlsx_multi_styled(&sheets, &[], std::slice::from_ref(&styling)).unwrap();
    let ooxml_encrypted = encrypt_ooxml_agile(&plain_xlsx, PASSWORD).unwrap();
    assert_flat_ole2_header(&ooxml_encrypted);
    verify_encrypted_ooxml_container(&ooxml_encrypted).expect("standard Agile container");
    assert!(
        consorsoffice_formats::encrypted_container::is_ole2_offcrypto_encrypted(&ooxml_encrypted)
    );

    // Engine path -> ooxml_crypto path: decrypt_ooxml and the rich decode that the app IPC uses.
    let plain_from_engine = decrypt_ooxml(&engine_encrypted, PASSWORD)
        .expect("ooxml_crypto opens the engine-written container");
    let (_, styling_from_engine) =
        OoxmlCodec::unpack_xlsx_with_styling(&plain_from_engine).unwrap();
    assert_eq!(styling_from_engine[0].1.custom_lists, styling.custom_lists);
    let (_, rich_styling, _, was_encrypted) =
        UniversalFormatConverter::decode_rich_full_with_password(
            &engine_encrypted,
            Some("encrypted.xlsx"),
            Some(PASSWORD),
        )
        .expect("app rich decode opens the engine-written container");
    assert!(was_encrypted);
    assert_eq!(rich_styling[0].1.custom_lists, styling.custom_lists);

    // ooxml_crypto path -> sheet engine encrypted unpack path.
    let plain_from_ooxml =
        decrypt_ooxml(&ooxml_encrypted, PASSWORD).expect("decrypts the ooxml_crypto container");
    assert_eq!(plain_from_ooxml, plain_xlsx);
    let (back_sheets, back_styling) = unpack_encrypted_xlsx(&ooxml_encrypted, PASSWORD, true)
        .expect("sheet engine opens the ooxml_crypto-written container");
    assert_eq!(back_sheets, sheets);
    assert_eq!(back_styling[0].1.custom_lists, styling.custom_lists);

    // Ordinary XLSX and ODS round trips are unchanged beside the encrypted paths.
    let (_, plain_back) = OoxmlCodec::unpack_xlsx_with_styling(&plain_xlsx).unwrap();
    assert_eq!(plain_back[0].1.custom_lists, styling.custom_lists);
    let plain_ods =
        OdfCodec::pack_ods_multi_styled(&sheets, std::slice::from_ref(&styling)).unwrap();
    let (_, ods_back) = OdfCodec::unpack_ods_with_styling(&plain_ods).unwrap();
    assert_eq!(ods_back[0].1.custom_lists, styling.custom_lists);
}

#[test]
fn encrypted_xlsx_cross_path_fails_closed_on_bad_password_tamper_and_layout() {
    let sheets = sample_sheets();
    let styling = sample_styling();
    let engine_encrypted =
        pack_encrypted_xlsx(&sheets, &[], std::slice::from_ref(&styling), PASSWORD).unwrap();
    let plain_xlsx =
        OoxmlCodec::pack_xlsx_multi_styled(&sheets, &[], std::slice::from_ref(&styling)).unwrap();
    let ooxml_encrypted = encrypt_ooxml_agile(&plain_xlsx, PASSWORD).unwrap();

    for encrypted in [&engine_encrypted, &ooxml_encrypted] {
        // Wrong password is rejected as a wrong password by both readers.
        assert!(matches!(
            decrypt_ooxml(encrypted, "틀린암호"),
            Err(ConsorsOfficeError::WrongPassword)
        ));
        assert!(matches!(
            unpack_encrypted_xlsx(encrypted, "틀린암호", true),
            Err(ConsorsOfficeError::WrongPassword)
        ));

        // A flipped ciphertext byte fails integrity checking in both directions.
        let tampered = flips_ciphertext_byte(encrypted);
        assert!(decrypt_ooxml(&tampered, PASSWORD).is_err());
        assert!(unpack_encrypted_xlsx(&tampered, PASSWORD, true).is_err());
    }

    // An unsupported mini-stream cutoff stays rejected instead of being parsed as a flat container.
    let mut bad_cutoff = engine_encrypted.clone();
    bad_cutoff[56..60].copy_from_slice(&123u32.to_le_bytes());
    assert!(!consorsoffice_formats::encrypted_container::is_ole2_offcrypto_encrypted(&bad_cutoff));
    assert!(decrypt_ooxml(&bad_cutoff, PASSWORD).is_err());
    assert!(unpack_encrypted_xlsx(&bad_cutoff, PASSWORD, true).is_err());

    // A flat cutoff 0 container that still claims a mini stream fails closed in our reader.
    let mut mini_claim = ooxml_encrypted.clone();
    mini_claim[60..64].copy_from_slice(&1u32.to_le_bytes());
    assert!(decrypt_ooxml(&mini_claim, PASSWORD).is_err());

    // Over-budget lists are refused on both save paths.
    let too_many_lists = SheetStyling {
        custom_lists: (0..=MAX_CUSTOM_LISTS)
            .map(|i| vec![format!("목록{i}")])
            .collect(),
        ..Default::default()
    };
    assert!(pack_encrypted_xlsx(
        &sheets,
        &[],
        std::slice::from_ref(&too_many_lists),
        PASSWORD
    )
    .is_err());
    assert!(OoxmlCodec::pack_xlsx_multi_styled(
        &sheets,
        &[],
        std::slice::from_ref(&too_many_lists)
    )
    .is_err());
    let too_many_items = SheetStyling {
        custom_lists: vec![(0..=MAX_CUSTOM_LIST_ITEMS)
            .map(|i| format!("항목{i}"))
            .collect()],
        ..Default::default()
    };
    assert!(pack_encrypted_xlsx(
        &sheets,
        &[],
        std::slice::from_ref(&too_many_items),
        PASSWORD
    )
    .is_err());
    assert!(OoxmlCodec::pack_xlsx_multi_styled(
        &sheets,
        &[],
        std::slice::from_ref(&too_many_items)
    )
    .is_err());
}
