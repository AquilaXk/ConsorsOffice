//! PD-1184: watch lists restore across the app structured-save and sheet engine codec paths in
//! plain and encrypted XLSX, large Agile containers past the inline DIFAT limit and mini-stream
//! containers open through both encrypted paths, and wrong passwords, tampered ciphertext, and
//! malformed watch extensions fail closed.

use consorsoffice_formats::sheet_engine::codec_xlsx::{
    pack_encrypted_xlsx, pack_xlsx, unpack_encrypted_xlsx, unpack_xlsx,
};
use consorsoffice_formats::{
    decrypt_ooxml, encrypt_ooxml_agile, ConsorsOfficeError, Ole2ContainerCodec, OoxmlCodec,
    SheetStyling, UniversalFormatConverter, WorkbookWatchItem, ZipArchiveCodec, ZipArchiveEntry,
    ZipSecurityPolicy,
};

const PASSWORD: &str = "잔여#2026";
const LIST: [&str; 3] = ["낮음", "보통", "높음"];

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

fn sample_styling() -> SheetStyling {
    SheetStyling {
        watch_list: vec![
            WorkbookWatchItem {
                sheet: "데이터".to_string(),
                cell_ref: "A2".to_string(),
            },
            WorkbookWatchItem {
                sheet: "요약".to_string(),
                cell_ref: "B1".to_string(),
            },
        ],
        custom_lists: vec![LIST.map(str::to_string).to_vec()],
        ..Default::default()
    }
}

fn flips_ciphertext_byte(bytes: &[u8]) -> Vec<u8> {
    let mut tampered = bytes.to_vec();
    let at = tampered.len() * 3 / 4;
    tampered[at] ^= 0x5A;
    tampered
}

fn difat_sector_count(bytes: &[u8]) -> usize {
    u32::from_le_bytes(bytes[72..76].try_into().unwrap()) as usize
}

fn fat_sector_count(bytes: &[u8]) -> usize {
    u32::from_le_bytes(bytes[44..48].try_into().unwrap()) as usize
}

fn part_text(bytes: &[u8], path: &str) -> String {
    let entries = ZipArchiveCodec::unpack(bytes, &ZipSecurityPolicy::default()).unwrap();
    std::str::from_utf8(
        &entries
            .iter()
            .find(|entry| entry.path == path)
            .unwrap_or_else(|| panic!("missing part {path}"))
            .data,
    )
    .unwrap()
    .to_string()
}

fn replace_zip_part(bytes: &[u8], target: &str, content: Vec<u8>) -> Vec<u8> {
    let entries = ZipArchiveCodec::unpack(bytes, &ZipSecurityPolicy::default()).unwrap();
    let updated: Vec<(String, Vec<u8>)> = entries
        .into_iter()
        .map(|entry| {
            if entry.path == target {
                (entry.path, content.clone())
            } else {
                (entry.path, entry.data)
            }
        })
        .collect();
    ZipArchiveCodec::pack_compressed(&updated).unwrap()
}

fn assert_metadata(styling: &SheetStyling) {
    let expected = sample_styling();
    assert_eq!(styling.watch_list, expected.watch_list);
    assert_eq!(styling.custom_lists, expected.custom_lists);
}

#[test]
fn watch_lists_restore_across_plain_and_encrypted_paths() {
    let sheets = sample_sheets();
    let styling = sample_styling();

    // App structured save (plain and encrypted) restores through both paths.
    let app_plain =
        OoxmlCodec::pack_xlsx_multi_styled(&sheets, &[], std::slice::from_ref(&styling)).unwrap();
    let (_, app_plain_back) = OoxmlCodec::unpack_xlsx_with_styling(&app_plain).unwrap();
    assert_metadata(&app_plain_back[0].1);
    let (_, codec_plain_back) = unpack_xlsx(&app_plain, true).unwrap();
    assert_metadata(&codec_plain_back[0].1);

    let app_encrypted = encrypt_ooxml_agile(&app_plain, PASSWORD).unwrap();
    let (_, rich_styling, _, was_encrypted) =
        UniversalFormatConverter::decode_rich_full_with_password(
            &app_encrypted,
            Some("app-encrypted.xlsx"),
            Some(PASSWORD),
        )
        .unwrap();
    assert!(was_encrypted);
    assert_metadata(&rich_styling[0].1);
    let (app_sheets, codec_styling) =
        unpack_encrypted_xlsx(&app_encrypted, PASSWORD, true).unwrap();
    assert_eq!(app_sheets, sheets);
    assert_metadata(&codec_styling[0].1);

    // Sheet engine plain save restores both extensions through both paths.
    let codec_plain = pack_xlsx(&sheets, &[], std::slice::from_ref(&styling)).unwrap();
    let (_, app_from_codec_plain) = OoxmlCodec::unpack_xlsx_with_styling(&codec_plain).unwrap();
    assert_metadata(&app_from_codec_plain[0].1);
    let (_, codec_from_codec_plain) = unpack_xlsx(&codec_plain, true).unwrap();
    assert_metadata(&codec_from_codec_plain[0].1);

    // Legacy `<watchWindow>` extension layout reads back alongside `<eo:watchItem>`.
    let base_plain =
        OoxmlCodec::pack_xlsx_multi_styled(&sheets, &[], &[SheetStyling::default()]).unwrap();
    let base_wb_xml = part_text(&base_plain, "xl/workbook.xml");
    let legacy_watch_xml = base_wb_xml.replace(
        "</workbook>",
        "<extLst><ext uri=\"{F0F6A8A0-3D5C-4D37-9B61-1F86F873A2B1}\"><watchWindow>\
         <watch sheet=\"데이터\" r=\"A2\"/><watch sheet=\"요약\" r=\"B1\"/>\
         </watchWindow></ext></extLst></workbook>",
    );
    let legacy_plain = replace_zip_part(
        &base_plain,
        "xl/workbook.xml",
        legacy_watch_xml.into_bytes(),
    );
    let (_, app_from_legacy) = OoxmlCodec::unpack_xlsx_with_styling(&legacy_plain).unwrap();
    assert_eq!(app_from_legacy[0].1.watch_list, styling.watch_list);
    let (_, codec_from_legacy) = unpack_xlsx(&legacy_plain, true).unwrap();
    assert_eq!(codec_from_legacy[0].1.watch_list, styling.watch_list);

    let codec_encrypted =
        pack_encrypted_xlsx(&sheets, &[], std::slice::from_ref(&styling), PASSWORD).unwrap();
    let plain_from_codec = decrypt_ooxml(&codec_encrypted, PASSWORD).unwrap();
    let (_, app_styling_from_codec) =
        OoxmlCodec::unpack_xlsx_with_styling(&plain_from_codec).unwrap();
    assert_metadata(&app_styling_from_codec[0].1);
    let (_, rich_from_codec, _, encrypted_flag) =
        UniversalFormatConverter::decode_rich_full_with_password(
            &codec_encrypted,
            Some("codec-encrypted.xlsx"),
            Some(PASSWORD),
        )
        .unwrap();
    assert!(encrypted_flag);
    assert_metadata(&rich_from_codec[0].1);
    let (codec_sheets, codec_back) =
        unpack_encrypted_xlsx(&codec_encrypted, PASSWORD, true).unwrap();
    assert_eq!(codec_sheets, sheets);
    assert_metadata(&codec_back[0].1);
}

#[test]
fn encrypted_watch_paths_fail_closed_on_wrong_password_tamper_and_bad_ext() {
    let sheets = sample_sheets();
    let styling = sample_styling();
    let app_plain =
        OoxmlCodec::pack_xlsx_multi_styled(&sheets, &[], std::slice::from_ref(&styling)).unwrap();
    let app_encrypted = encrypt_ooxml_agile(&app_plain, PASSWORD).unwrap();
    let codec_encrypted =
        pack_encrypted_xlsx(&sheets, &[], std::slice::from_ref(&styling), PASSWORD).unwrap();

    for encrypted in [&app_encrypted, &codec_encrypted] {
        assert!(matches!(
            decrypt_ooxml(encrypted, "틀린암호"),
            Err(ConsorsOfficeError::WrongPassword)
        ));
        assert!(matches!(
            unpack_encrypted_xlsx(encrypted, "틀린암호", true),
            Err(ConsorsOfficeError::WrongPassword)
        ));
        assert!(UniversalFormatConverter::decode_rich_full_with_password(
            encrypted,
            Some("encrypted.xlsx"),
            Some("틀린암호"),
        )
        .is_err());

        let tampered = flips_ciphertext_byte(encrypted);
        assert!(decrypt_ooxml(&tampered, PASSWORD).is_err());
        assert!(unpack_encrypted_xlsx(&tampered, PASSWORD, true).is_err());
        assert!(UniversalFormatConverter::decode_rich_full_with_password(
            &tampered,
            Some("encrypted.xlsx"),
            Some(PASSWORD),
        )
        .is_err());
    }

    // A malformed watchWindow entry (missing sheet) fails closed instead of dropping data.
    let workbook_xml = part_text(&app_plain, "xl/workbook.xml");
    let poisoned = workbook_xml.replace(
        "</workbook>",
        "<extLst><ext uri=\"{F0F6A8A0-3D5C-4D37-9B61-1F86F873A2B1}\"><watchWindow>\
         <watch sheet=\"없는시트\" r=\"A1\"/></watchWindow></ext></extLst></workbook>",
    );
    let poisoned_plain = replace_zip_part(&app_plain, "xl/workbook.xml", poisoned.into_bytes());
    assert!(OoxmlCodec::unpack_xlsx_with_styling(&poisoned_plain).is_err());
    let poisoned_encrypted = encrypt_ooxml_agile(&poisoned_plain, PASSWORD).unwrap();
    assert!(unpack_encrypted_xlsx(&poisoned_encrypted, PASSWORD, true).is_err());
}

fn pseudo_random_bytes(len: usize, seed: u64) -> Vec<u8> {
    let mut state = seed | 1;
    let mut out = Vec::with_capacity(len);
    for _ in 0..len {
        state ^= state << 13;
        state ^= state >> 7;
        state ^= state << 17;
        out.push((state >> 24) as u8);
    }
    out
}

fn large_difat_plain() -> Vec<u8> {
    let sheets = sample_sheets();
    let styling = sample_styling();
    let base =
        OoxmlCodec::pack_xlsx_multi_styled(&sheets, &[], std::slice::from_ref(&styling)).unwrap();
    let mut entries = ZipArchiveCodec::unpack(&base, &ZipSecurityPolicy::default()).unwrap();
    // A stored `.png` part skips deflate (already-compressed media) and stays incompressible, so
    // the encrypted package crosses the 109 inline FAT-sector limit without writing a file to disk.
    entries.push(ZipArchiveEntry::new(
        "xl/media/pad.png",
        pseudo_random_bytes(7_600_000, 0x9E37_79B9_7F4A_7C15),
    ));
    let pairs: Vec<(String, Vec<u8>)> = entries
        .into_iter()
        .map(|entry| (entry.path, entry.data))
        .collect();
    ZipArchiveCodec::pack_compressed(&pairs).unwrap()
}

#[test]
fn large_difat_container_opens_through_both_encrypted_paths() {
    let plain = large_difat_plain();
    assert!(plain.len() > 7_500_000);
    let encrypted = encrypt_ooxml_agile(&plain, PASSWORD).unwrap();
    assert!(
        fat_sector_count(&encrypted) > 109,
        "fixture must exceed the inline DIFAT FAT-sector limit"
    );
    assert!(
        difat_sector_count(&encrypted) > 0,
        "container must use DIFAT sectors past the inline limit"
    );

    assert_eq!(decrypt_ooxml(&encrypted, PASSWORD).unwrap(), plain);
    let (_, app_styling) = OoxmlCodec::unpack_xlsx_with_styling(&plain).unwrap();
    assert_metadata(&app_styling[0].1);
    let (sheets, codec_styling) = unpack_encrypted_xlsx(&encrypted, PASSWORD, true).unwrap();
    assert_eq!(sheets.len(), 2);
    assert_metadata(&codec_styling[0].1);

    assert!(matches!(
        unpack_encrypted_xlsx(&encrypted, "틀린암호", true),
        Err(ConsorsOfficeError::WrongPassword)
    ));
    assert!(unpack_encrypted_xlsx(&flips_ciphertext_byte(&encrypted), PASSWORD, true).is_err());
}

fn agile_streams_from_flat(plain: &[u8]) -> (Vec<u8>, Vec<u8>) {
    let flat = encrypt_ooxml_agile(plain, PASSWORD).unwrap();
    let streams = Ole2ContainerCodec::unpack(&flat).unwrap();
    let enc_info = streams
        .iter()
        .find(|s| s.name.eq_ignore_ascii_case("EncryptionInfo"))
        .unwrap()
        .data
        .clone();
    let enc_pkg = streams
        .iter()
        .find(|s| s.name.eq_ignore_ascii_case("EncryptedPackage"))
        .unwrap()
        .data
        .clone();
    (enc_info, enc_pkg)
}

#[test]
fn mini_stream_container_opens_through_both_encrypted_paths() {
    let sheets = sample_sheets();
    let styling = sample_styling();
    let plain =
        OoxmlCodec::pack_xlsx_multi_styled(&sheets, &[], std::slice::from_ref(&styling)).unwrap();
    let (enc_info, enc_pkg) = agile_streams_from_flat(&plain);
    let packed = Ole2ContainerCodec::pack(&[
        ("EncryptionInfo".to_string(), enc_info),
        ("EncryptedPackage".to_string(), enc_pkg),
    ])
    .unwrap();
    assert_eq!(
        u32::from_le_bytes(packed[56..60].try_into().unwrap()),
        4096,
        "fixture must use the mini-stream cutoff"
    );
    let root_size = u64::from_le_bytes(packed[512 + 120..512 + 128].try_into().unwrap());
    assert!(root_size > 0, "fixture must carry a root mini stream");

    assert_eq!(decrypt_ooxml(&packed, PASSWORD).unwrap(), plain);
    let (_, app_styling) = OoxmlCodec::unpack_xlsx_with_styling(&plain).unwrap();
    assert_metadata(&app_styling[0].1);
    let (back_sheets, codec_styling) = unpack_encrypted_xlsx(&packed, PASSWORD, true).unwrap();
    assert_eq!(back_sheets, sheets);
    assert_metadata(&codec_styling[0].1);

    assert!(matches!(
        decrypt_ooxml(&packed, "틀린암호"),
        Err(ConsorsOfficeError::WrongPassword)
    ));
    assert!(matches!(
        unpack_encrypted_xlsx(&packed, "틀린암호", true),
        Err(ConsorsOfficeError::WrongPassword)
    ));
    assert!(unpack_encrypted_xlsx(&flips_ciphertext_byte(&packed), PASSWORD, true).is_err());
}

const BIG_ROWS: u32 = 400;
const BIG_CELL_CHARS: usize = 30_000;

fn large_cell_sheets() -> Vec<SheetCells> {
    let alphabet = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut state: u64 = 0x1234_5678_9ABC_DEF0;
    let mut cells = Vec::with_capacity(BIG_ROWS as usize);
    for row in 0..BIG_ROWS {
        let mut text = String::with_capacity(BIG_CELL_CHARS);
        for _ in 0..BIG_CELL_CHARS {
            state ^= state << 13;
            state ^= state >> 7;
            state ^= state << 17;
            text.push(alphabet[(state as usize) & 63] as char);
        }
        cells.push((row, 0, text));
    }
    vec![("큰데이터".to_string(), cells)]
}

#[test]
fn sheet_engine_encrypted_save_beyond_inline_difat_limit_round_trips() {
    let sheets = large_cell_sheets();
    let styling = SheetStyling {
        watch_list: vec![WorkbookWatchItem {
            sheet: "큰데이터".to_string(),
            cell_ref: "A1".to_string(),
        }],
        custom_lists: vec![LIST.map(str::to_string).to_vec()],
        ..Default::default()
    };
    let encrypted =
        pack_encrypted_xlsx(&sheets, &[], std::slice::from_ref(&styling), PASSWORD).unwrap();
    assert!(
        fat_sector_count(&encrypted) > 109,
        "large encrypted save must exceed the inline DIFAT limit"
    );
    assert!(difat_sector_count(&encrypted) > 0);

    let (back_sheets, back_styling) = unpack_encrypted_xlsx(&encrypted, PASSWORD, true).unwrap();
    assert_eq!(back_sheets.len(), 1);
    assert_eq!(back_sheets[0].0, "큰데이터");
    assert_eq!(back_sheets[0].1.len(), BIG_ROWS as usize);
    assert_eq!(
        back_sheets[0].1[0].2.len(),
        BIG_CELL_CHARS,
        "cell payload survives the large encrypted round trip"
    );
    assert_eq!(back_styling[0].1.watch_list, styling.watch_list);
    assert_eq!(back_styling[0].1.custom_lists, styling.custom_lists);

    let (_, rich_styling, _, encrypted_flag) =
        UniversalFormatConverter::decode_rich_full_with_password(
            &encrypted,
            Some("large.xlsx"),
            Some(PASSWORD),
        )
        .unwrap();
    assert!(encrypted_flag);
    assert_eq!(rich_styling[0].1.watch_list, styling.watch_list);
    assert_eq!(rich_styling[0].1.custom_lists, styling.custom_lists);
}
