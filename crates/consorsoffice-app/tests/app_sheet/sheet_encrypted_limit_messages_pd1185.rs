//! PD-1185: IPC decode of encrypted XLSX fixtures built from headers/small synthetic parts tells
//! the user which PD-262 limit was crossed (512 MiB ZIP container and 256 MiB plaintext restore).

use consorsoffice_app::ConsorsOfficeIpcRouter;
use consorsoffice_formats::{
    base64_codec, encrypt_ooxml_agile, ConsorsOfficeError, ZipArchiveCodec,
};

const PASSWORD: &str = "Limit#2026";
const MIB: usize = 1024 * 1024;

fn decode_request(bytes: &[u8]) -> String {
    format!(
        r#"{{"action":"decode","fileName":"limit.xlsx","sourceBase64":"{}","openPassword":"{PASSWORD}"}}"#,
        base64_codec::encode(bytes)
    )
}

fn encrypted_xlsx_fixture() -> Vec<u8> {
    let shared = format!("<sst><si><t>{}</t></si></sst>", "A".repeat(MIB));
    let cells: String = (0..300)
        .map(|i| format!("<c r=\"A{}\" t=\"s\"><v>0</v></c>", i + 1))
        .collect();
    let plain = ZipArchiveCodec::pack(&[
        (
            "xl/workbook.xml".to_string(),
            br#"<workbook><sheets><sheet name="S" sheetId="1"/></sheets></workbook>"#.to_vec(),
        ),
        ("xl/sharedStrings.xml".to_string(), shared.into_bytes()),
        (
            "xl/worksheets/sheet1.xml".to_string(),
            format!("<worksheet><sheetData><row r=\"1\">{cells}</row></sheetData></worksheet>")
                .into_bytes(),
        ),
    ])
    .unwrap();
    encrypt_ooxml_agile(&plain, PASSWORD).unwrap()
}

fn central_offsets(archive: &[u8]) -> Vec<usize> {
    let eocd = archive
        .windows(4)
        .rposition(|w| w == [0x50, 0x4B, 0x05, 0x06])
        .expect("EOCD");
    let count = u16::from_le_bytes([archive[eocd + 10], archive[eocd + 11]]) as usize;
    let mut at = u32::from_le_bytes(archive[eocd + 16..eocd + 20].try_into().unwrap()) as usize;
    let mut offsets = Vec::with_capacity(count);
    for _ in 0..count {
        offsets.push(at);
        let name_len = u16::from_le_bytes([archive[at + 28], archive[at + 29]]) as usize;
        let extra_len = u16::from_le_bytes([archive[at + 30], archive[at + 31]]) as usize;
        let comment_len = u16::from_le_bytes([archive[at + 32], archive[at + 33]]) as usize;
        at += 46 + name_len + extra_len + comment_len;
    }
    offsets
}

/// A ZIP whose central and local headers declare large sizes while the file stays tiny.
fn header_inflated_zip(uncompressed: u32, compressed: u32, entries: usize) -> Vec<u8> {
    let parts: Vec<(String, Vec<u8>)> = (0..entries)
        .map(|i| (format!("part{i}.bin"), vec![b'a'; 16]))
        .collect();
    let mut archive = ZipArchiveCodec::pack(&parts).unwrap();
    for central in central_offsets(&archive) {
        let local =
            u32::from_le_bytes(archive[central + 42..central + 46].try_into().unwrap()) as usize;
        archive[central + 20..central + 24].copy_from_slice(&compressed.to_le_bytes());
        archive[central + 24..central + 28].copy_from_slice(&uncompressed.to_le_bytes());
        archive[local + 18..local + 22].copy_from_slice(&compressed.to_le_bytes());
        archive[local + 22..local + 26].copy_from_slice(&uncompressed.to_le_bytes());
    }
    archive
}

#[test]
fn ipc_decode_of_encrypted_plaintext_over_256_mib_names_the_limit() {
    let encrypted = encrypted_xlsx_fixture();
    let err =
        ConsorsOfficeIpcRouter::dispatch("convert_document_format", &decode_request(&encrypted))
            .unwrap_err();
    let text = err.to_string();
    assert!(
        matches!(err, ConsorsOfficeError::ResourceBudgetExceeded(_)),
        "{err:?}"
    );
    assert!(text.contains("XLSX 셀 텍스트"), "{text}");
    assert!(text.contains("256 MiB"), "{text}");
    assert!(text.contains("허용 한도"), "{text}");
}

#[test]
fn ipc_decode_of_encrypted_container_over_512_mib_names_the_limit() {
    // Five 120 MiB entries (compressed 2 MiB each, ratio 60 <= 100) total 600 MiB: only the
    // 512 MiB container ceiling is crossed. Headers keep the fixture below 2 KB on disk.
    let plain = header_inflated_zip(120 * 1024 * 1024, 2 * MIB as u32, 5);
    let encrypted = encrypt_ooxml_agile(&plain, PASSWORD).unwrap();
    assert!(encrypted.len() < 16 * 1024);
    let err =
        ConsorsOfficeIpcRouter::dispatch("convert_document_format", &decode_request(&encrypted))
            .unwrap_err();
    let text = err.to_string();
    assert!(
        matches!(err, ConsorsOfficeError::ResourceBudgetExceeded(_)),
        "{err:?}"
    );
    assert!(text.contains("ZIP 컨테이너"), "{text}");
    assert!(text.contains("512 MiB"), "{text}");

    // Exactly 512 MiB clears the size ceiling and fails later for the mismatched payload.
    let at_limit = header_inflated_zip(128 * 1024 * 1024, 2 * MIB as u32, 4);
    let encrypted_at = encrypt_ooxml_agile(&at_limit, PASSWORD).unwrap();
    let err =
        ConsorsOfficeIpcRouter::dispatch("convert_document_format", &decode_request(&encrypted_at))
            .unwrap_err();
    let text = err.to_string();
    assert!(!text.contains("512 MiB"), "{text}");
}
