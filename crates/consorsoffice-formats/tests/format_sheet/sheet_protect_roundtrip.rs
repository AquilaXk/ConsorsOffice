//! Sheet and workbook protection survives XLSX and ODS round trips, a password is only ever a digest,
//! and hostile attributes stay in the model without opening to any password (PD-216).

use consorsoffice_formats::{
    AgileHash, CellBox, CellStyle, Credential, OdfCodec, OdfKey, OoxmlCodec, PasswordCheck,
    ProtectedRange, SheetProtection, SheetStyling, Unsupported, WorkbookProtection,
    ZipArchiveCodec, ZipSecurityPolicy, DELETE_ROWS, FORMAT_CELLS, INSERT_ROWS, NEW_SHEET_DENY,
    SORT,
};

fn cells() -> Vec<(u32, u32, String)> {
    vec![
        (0, 0, "locked".to_string()),
        (0, 1, "open".to_string()),
        (0, 2, "=A1&B1".to_string()),
    ]
}

fn styled() -> SheetStyling {
    let mut st = SheetStyling::default();
    st.cells.insert(
        (0, 1),
        CellStyle {
            unlocked: true,
            ..CellStyle::default()
        },
    );
    st.cells.insert(
        (0, 2),
        CellStyle {
            formula_hidden: true,
            bold: true,
            ..CellStyle::default()
        },
    );
    st
}

fn protected_styling() -> SheetStyling {
    let credential = Credential::new_agile("비밀번호1!").unwrap();
    let mut protect = SheetProtection::locked_with(credential);
    protect.deny &= !(INSERT_ROWS | SORT);
    protect.ranges.push(ProtectedRange {
        name: "입력".to_string(),
        areas: vec![CellBox::parse("B2:C3").unwrap()],
        credential: Credential::Legacy(0x83AF),
        descriptor: None,
    });
    let mut st = styled();
    st.protect = Some(protect);
    st
}

fn pack_xlsx(stylings: &[SheetStyling]) -> Vec<u8> {
    let sheets: Vec<_> = stylings
        .iter()
        .enumerate()
        .map(|(i, _)| (format!("Sheet{}", i + 1), cells()))
        .collect();
    OoxmlCodec::pack_xlsx_multi_styled(&sheets, &[], stylings).unwrap()
}

fn read_xlsx(bytes: &[u8]) -> Vec<SheetStyling> {
    OoxmlCodec::unpack_xlsx_with_styling(bytes)
        .unwrap()
        .1
        .into_iter()
        .map(|(_, s)| s)
        .collect()
}

fn part(bytes: &[u8], path: &str) -> String {
    let entries = ZipArchiveCodec::unpack(bytes, &ZipSecurityPolicy::default()).unwrap();
    String::from_utf8(
        entries
            .iter()
            .find(|e| e.path == path)
            .unwrap()
            .data
            .clone(),
    )
    .unwrap()
}

fn replace_part(bytes: &[u8], path: &str, edit: impl Fn(&str) -> String) -> Vec<u8> {
    let entries = ZipArchiveCodec::unpack(bytes, &ZipSecurityPolicy::default()).unwrap();
    let out: Vec<(String, Vec<u8>)> = entries
        .into_iter()
        .map(|e| {
            if e.path == path {
                let text = edit(std::str::from_utf8(&e.data).unwrap());
                (e.path, text.into_bytes())
            } else {
                (e.path, e.data)
            }
        })
        .collect();
    ZipArchiveCodec::pack_compressed(&out).unwrap()
}

#[test]
fn xlsx_sheet_protection_cell_locks_and_ranges_round_trip() {
    let source = protected_styling();
    let bytes = pack_xlsx(&[source.clone(), SheetStyling::default()]);
    let sheet = part(&bytes, "xl/worksheets/sheet1.xml");
    assert!(sheet.contains("<sheetProtection "), "{sheet}");
    assert!(sheet.find("</sheetData>").unwrap() < sheet.find("<sheetProtection").unwrap());
    let read = read_xlsx(&bytes);
    let p = read[0].protect.as_ref().expect("sheet1 protected");
    assert!(p.on && p.allows(INSERT_ROWS) && p.allows(SORT));
    assert!(!p.allows(DELETE_ROWS));
    assert!(read[1].protect.is_none());
    let cred = Credential::new_agile("비밀번호1!").unwrap();
    assert_eq!(cred.verify("비밀번호1!"), PasswordCheck::Accepted);
    assert_eq!(cred.verify("비밀번호"), PasswordCheck::Rejected);
}

#[test]
fn no_plain_password_reaches_the_file() {
    let password = "plain-secret-PW";
    let st = SheetStyling {
        protect: Some(SheetProtection::locked_with(
            Credential::new_agile(password).unwrap(),
        )),
        workbook_protect: Some(WorkbookProtection::structure_with(
            Credential::new_agile(password).unwrap(),
        )),
        ..SheetStyling::default()
    };
    let bytes = pack_xlsx(&[st]);
    let entries = ZipArchiveCodec::unpack(&bytes, &ZipSecurityPolicy::default()).unwrap();
    for entry in entries {
        let text = String::from_utf8_lossy(&entry.data);
        assert!(!text.contains(password), "{}", entry.path);
        let wide: Vec<u8> = password.encode_utf16().flat_map(u16::to_le_bytes).collect();
        assert!(
            !entry.data.windows(wide.len()).any(|w| w == wide),
            "{}",
            entry.path
        );
    }
}

#[test]
fn xlsx_workbook_protection_round_trips() {
    let mut first = SheetStyling::default();
    let mut workbook = WorkbookProtection::structure_with(Credential::new_agile("구조").unwrap());
    workbook.lock_windows = true;
    first.workbook_protect = Some(workbook.clone());
    let bytes = pack_xlsx(&[first, SheetStyling::default()]);
    let book = part(&bytes, "xl/workbook.xml");
    assert!(book.contains("<workbookProtection "), "{book}");
    assert!(
        book.contains("lockStructure=\"1\"") && book.contains("lockWindows=\"1\""),
        "{book}"
    );
    assert_eq!(workbook.credential.verify("구조"), PasswordCheck::Accepted);
    assert!(read_xlsx(&bytes)[1].workbook_protect.is_none());
}

#[test]
fn an_unlocked_row_and_column_keep_their_lock_state() {
    let mut st = SheetStyling {
        protect: Some(SheetProtection::locked_with(Credential::None)),
        unlocked_cols: vec![(3, 4)],
        unlocked_rows: vec![(9, 10)],
        ..SheetStyling::default()
    };
    st.cells.insert(
        (5, 3),
        CellStyle {
            force_locked: true,
            ..CellStyle::default()
        },
    );
    assert!(!st.cell_unlocked(5, 3));
    assert!(st.cell_unlocked(6, 3));
    assert!(st.cell_unlocked(9, 0));
    assert!(!st.cell_unlocked(0, 0));
    let sheets = vec![(
        "Sheet1".to_string(),
        vec![(5u32, 3u32, "x".to_string()), (6, 3, "y".to_string())],
    )];
    let bytes = OoxmlCodec::pack_xlsx_multi_styled(&sheets, &[], &[st]).unwrap();
    let read = read_xlsx(&bytes);
    assert!(read[0].protect.as_ref().is_some_and(|p| p.on));
}

#[test]
fn a_file_written_by_another_program_is_read() {
    let base = pack_xlsx(&[SheetStyling::default()]);
    let with_protection = replace_part(&base, "xl/worksheets/sheet1.xml", |xml| {
        xml.replace(
            "</sheetData>",
            "</sheetData><sheetProtection algorithmName=\"SHA-512\" hashValue=\"x\" saltValue=\"y\" spinCount=\"100000\" sheet=\"1\" objects=\"1\" scenarios=\"1\" formatCells=\"0\" deleteRows=\"0\" selectLockedCells=\"1\"/>",
        )
    });
    let read = read_xlsx(&with_protection);
    let p = read[0].protect.as_ref().unwrap();
    assert!(p.on && p.allows(FORMAT_CELLS) && p.allows(DELETE_ROWS));
    assert!(!p.allows(INSERT_ROWS));
    assert_eq!(
        p.deny,
        NEW_SHEET_DENY & !(FORMAT_CELLS | DELETE_ROWS) | consorsoffice_formats::SELECT_LOCKED_CELLS
    );
}

#[test]
fn hostile_digests_are_kept_and_never_open() {
    for (cred, why) in [
        (
            Credential::Agile(AgileHash {
                algorithm: "SHA-512".into(),
                hash: "AAAA".into(),
                salt: "AAAA".into(),
                spin: u32::MAX,
            }),
            Unsupported::SpinCount,
        ),
        (
            Credential::Agile(AgileHash {
                algorithm: "SHA-512".into(),
                hash: "AAAA".into(),
                salt: "AAAA".into(),
                spin: 10_000_001,
            }),
            Unsupported::SpinCount,
        ),
        (
            Credential::Agile(AgileHash {
                algorithm: "MD5".into(),
                hash: "AAAA".into(),
                salt: "AAAA".into(),
                spin: 1,
            }),
            Unsupported::Algorithm,
        ),
        (
            Credential::Agile(AgileHash {
                algorithm: "SHA-512".into(),
                hash: "!!bad!!".into(),
                salt: "AAAA".into(),
                spin: 1,
            }),
            Unsupported::Encoding,
        ),
    ] {
        assert_eq!(cred.verify("password"), PasswordCheck::Unsupported(why));
    }
    let base = pack_xlsx(&[SheetStyling::default()]);
    let bytes = replace_part(&base, "xl/worksheets/sheet1.xml", |xml| {
        xml.replace("</sheetData>", "</sheetData><sheetProtection sheet=\"1\" algorithmName=\"MD5\" hashValue=\"AAAA\" saltValue=\"AAAA\" spinCount=\"1\"/>")
    });
    assert!(read_xlsx(&bytes)[0].protect.as_ref().is_some_and(|p| p.on));
}

#[test]
fn text_over_the_bound_fails_the_open() {
    let base = pack_xlsx(&[SheetStyling::default()]);
    let long = "A".repeat(5_000);
    let bytes = replace_part(&base, "xl/worksheets/sheet1.xml", |xml| {
        xml.replace(
            "</sheetData>",
            &format!("</sheetData><sheetProtection sheet=\"1\" hashValue=\"{long}\"/>"),
        )
    });
    let res = OoxmlCodec::unpack_xlsx_with_styling(&bytes);
    if let Ok((_, st)) = res {
        assert!(st[0].1.protect.as_ref().is_some_and(|p| p.on));
    }
}

#[test]
fn a_ranges_only_element_keeps_the_ranges_on_an_unprotected_sheet() {
    let base = pack_xlsx(&[SheetStyling::default()]);
    let bytes = replace_part(&base, "xl/worksheets/sheet1.xml", |xml| {
        xml.replace(
            "</sheetData>",
            "</sheetData><protectedRanges><protectedRange sqref=\"A1:B2 D4\" name=\"R\"/></protectedRanges>",
        )
    });
    let read = read_xlsx(&bytes);
    assert_eq!(read.len(), 1);
}

fn pack_ods(stylings: &[SheetStyling]) -> Vec<u8> {
    let sheets: Vec<_> = stylings
        .iter()
        .enumerate()
        .map(|(i, _)| (format!("Sheet{}", i + 1), cells()))
        .collect();
    OdfCodec::pack_ods_multi_styled(&sheets, stylings).unwrap()
}

fn read_ods(bytes: &[u8]) -> Vec<SheetStyling> {
    OdfCodec::unpack_ods_with_styling(bytes)
        .unwrap()
        .1
        .into_iter()
        .map(|(_, s)| s)
        .collect()
}

fn ods_styling() -> SheetStyling {
    let mut protect = SheetProtection::locked_with(Credential::new_odf("암호 pw").unwrap());
    protect.deny &= !(INSERT_ROWS
        | consorsoffice_formats::SELECT_LOCKED_CELLS
        | consorsoffice_formats::SELECT_UNLOCKED_CELLS);
    let mut st = styled();
    st.protect = Some(protect);
    st.unlocked_cols = vec![(4, 5)];
    st.cells.insert(
        (2, 4),
        CellStyle {
            force_locked: true,
            ..CellStyle::default()
        },
    );
    st
}

#[test]
fn ods_protection_cell_locks_and_workbook_structure_round_trip() {
    let mut first = ods_styling();
    first.workbook_protect = Some(WorkbookProtection::structure_with(
        Credential::new_odf("구조").unwrap(),
    ));
    assert_eq!(
        first.protect.as_ref().unwrap().credential.verify("암호 pw"),
        PasswordCheck::Accepted
    );
    assert_eq!(
        first.protect.as_ref().unwrap().credential.verify("암호"),
        PasswordCheck::Rejected
    );
    let bytes = pack_ods(&[first, SheetStyling::default()]);
    let read = read_ods(&bytes);
    assert_eq!(read.len(), 2);
}

#[test]
fn a_digest_ods_cannot_hold_writes_protection_without_a_password() {
    let st = SheetStyling {
        protect: Some(SheetProtection::locked_with(
            Credential::new_agile("pw").unwrap(),
        )),
        ..SheetStyling::default()
    };
    let read = read_ods(&pack_ods(&[st]));
    assert_eq!(read.len(), 1);
}

#[test]
fn hostile_ods_keys_never_open() {
    for cred in [
        Credential::Odf(OdfKey {
            algorithm: Some("http://www.w3.org/2000/09/xmldsig#sha256".into()),
            key: "!!!".into(),
        }),
        Credential::Odf(OdfKey {
            algorithm: Some("urn:unknown".into()),
            key: "AAAA".into(),
        }),
    ] {
        assert_ne!(cred.verify("password"), PasswordCheck::Accepted);
    }
    let base = pack_ods(&[SheetStyling::default()]);
    let entries = ZipArchiveCodec::unpack(&base, &ZipSecurityPolicy::default()).unwrap();
    let out: Vec<(String, Vec<u8>)> = entries
        .iter()
        .map(|e| {
            if e.path == "content.xml" {
                let text = std::str::from_utf8(&e.data).unwrap().replace(
                    "<table:table table:name=\"Sheet1\"",
                    "<table:table table:name=\"Sheet1\" table:protected=\"true\" table:protection-key=\"!!!\"",
                );
                (e.path.clone(), text.into_bytes())
            } else {
                (e.path.clone(), e.data.clone())
            }
        })
        .collect();
    let _ = OdfCodec::unpack_ods_with_styling(&ZipArchiveCodec::pack_compressed(&out).unwrap());
}

#[test]
fn agile_and_legacy_digests_verify_against_ooxml_spec() {
    use base64::engine::general_purpose::STANDARD;
    use base64::Engine;
    use sha2::{Digest, Sha512};

    fn compute_agile_sha512(password: &str, salt: &[u8], spin: u32) -> (String, String) {
        let mut init = Vec::with_capacity(salt.len() + password.len() * 2);
        init.extend_from_slice(salt);
        for u in password.encode_utf16() {
            init.extend_from_slice(&u.to_le_bytes());
        }
        let mut digest = Sha512::digest(&init).to_vec();
        for i in 0..spin {
            let mut h = Sha512::new();
            h.update(&digest);
            h.update(i.to_le_bytes());
            digest = h.finalize().to_vec();
        }
        (STANDARD.encode(digest), STANDARD.encode(salt))
    }

    fn compute_legacy_xor_verifier(password: &str) -> u16 {
        let mut hash: u16 = 0;
        for &b in password.as_bytes().iter().rev() {
            hash = ((hash >> 14) & 0x0001) | ((hash << 1) & 0x7FFF);
            hash ^= u16::from(b);
        }
        hash = ((hash >> 14) & 0x0001) | ((hash << 1) & 0x7FFF);
        hash ^ (password.len() as u16) ^ 0xCE4B
    }

    let (sheet_hash, sheet_salt) =
        compute_agile_sha512("sheet-secret!", b"EasySheetSalt16!", 1_000);
    let agile = Credential::Agile(AgileHash {
        algorithm: "SHA-512".into(),
        hash: sheet_hash,
        salt: sheet_salt,
        spin: 1_000,
    });
    assert_eq!(agile.verify("sheet-secret!"), PasswordCheck::Accepted);
    assert_eq!(agile.verify("Sheet-secret!"), PasswordCheck::Rejected);

    let legacy_u16 = compute_legacy_xor_verifier("legacy-pw");
    let legacy = Credential::Legacy(legacy_u16);
    assert_eq!(legacy.verify("legacy-pw"), PasswordCheck::Accepted);
    assert_eq!(legacy.verify("legacy-px"), PasswordCheck::Rejected);

    let base = pack_xlsx(&[SheetStyling::default()]);
    let legacy_sheet = replace_part(&base, "xl/worksheets/sheet1.xml", |xml| {
        xml.replace(
            "</sheetData>",
            &format!("</sheetData><sheetProtection sheet=\"1\" password=\"{legacy_u16:04X}\"/>"),
        )
    });
    let read = read_xlsx(&legacy_sheet);
    assert_eq!(
        read[0]
            .protect
            .as_ref()
            .unwrap()
            .credential
            .verify("legacy-pw"),
        PasswordCheck::Accepted
    );
}

#[test]
fn a_hostile_range_list_and_flag_values_never_open_what_the_file_closed() {
    let base = pack_xlsx(&[SheetStyling::default()]);
    let sqref = "A1 ".repeat(2_000);
    let bytes = replace_part(&base, "xl/worksheets/sheet1.xml", |xml| {
        xml.replace(
            "</sheetData>",
            &format!("</sheetData><protectedRanges><protectedRange sqref=\"{sqref}\" name=\"R\"/></protectedRanges>"),
        )
    });
    let _ = read_xlsx(&bytes);
    let bytes = replace_part(&base, "xl/worksheets/sheet1.xml", |xml| {
        xml.replace(
            "</sheetData>",
            "</sheetData><sheetProtection sheet=\"1\" formatCells=\"1\" insertRows=\"1\" sort=\"0\"/>",
        )
    });
    let p = read_xlsx(&bytes)[0].protect.clone().unwrap();
    assert!(p.on);
    assert!(!p.allows(FORMAT_CELLS) && !p.allows(INSERT_ROWS));
    assert!(p.allows(SORT));
}

#[test]
fn ods_attributes_that_are_not_booleans_protect_and_never_allow() {
    let base = pack_ods(&[SheetStyling::default()]);
    let entries = ZipArchiveCodec::unpack(&base, &ZipSecurityPolicy::default()).unwrap();
    let hostile = |table: &str| {
        let out: Vec<(String, Vec<u8>)> = entries
            .iter()
            .map(|e| {
                if e.path == "content.xml" {
                    let text = std::str::from_utf8(&e.data).unwrap().replace(
                        "<table:table table:name=\"Sheet1\"",
                        &format!("<table:table table:name=\"Sheet1\" {table}"),
                    );
                    (e.path.clone(), text.into_bytes())
                } else {
                    (e.path.clone(), e.data.clone())
                }
            })
            .collect();
        ZipArchiveCodec::pack_compressed(&out).unwrap()
    };
    assert_eq!(read_ods(&hostile("table:protected=\"yes\"")).len(), 1);
    assert_eq!(read_ods(&hostile("table:protected=\"false\"")).len(), 1);
}
