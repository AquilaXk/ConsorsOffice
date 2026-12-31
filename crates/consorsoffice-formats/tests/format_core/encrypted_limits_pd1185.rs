//! PD-1185: the encrypted OOXML limits (512 MiB container, 256 MiB plaintext package) and the
//! ZIP container 512 MiB ceiling report the cause and the ceiling to the user, and the boundary
//! values are pinned without writing large files.

use consorsoffice_formats::ooxml_crypto::{
    MAX_ENCRYPTED_CONTAINER_BYTES, MAX_ENCRYPTED_PLAINTEXT_BYTES,
};
use consorsoffice_formats::sheet_engine::codec_xlsx::unpack_encrypted_xlsx_via_xlsx6;
use consorsoffice_formats::{
    encrypt_ooxml_agile, verify_encrypted_ooxml_container, ConsorsOfficeError, Ole2ContainerCodec,
    OoxmlCodec, ZipEntryDescriptor, ZipSecurityGuard, ZipSecurityPolicy,
};

const MIB: usize = 1024 * 1024;
const PASSWORD: &str = "Boundary#2026";

fn descriptor(path: &str, size: usize) -> ZipEntryDescriptor {
    ZipEntryDescriptor::new(path, size as u64, size as u64, false)
}

#[test]
fn zip_container_512_mib_boundary_reports_the_container_limit() {
    let policy = ZipSecurityPolicy::default();
    let at_limit = vec![
        descriptor("part0.bin", 128 * MIB),
        descriptor("part1.bin", 128 * MIB),
        descriptor("part2.bin", 128 * MIB),
        descriptor("part3.bin", 128 * MIB),
    ];
    ZipSecurityGuard::validate_archive_entries(&at_limit, &policy)
        .expect("512 MiB total at the limit passes");

    let mut over_limit = at_limit.clone();
    over_limit.push(descriptor("part4.bin", 1));
    let err = ZipSecurityGuard::validate_archive_entries(&over_limit, &policy).unwrap_err();
    let text = err.to_string();
    assert!(text.contains("ZIP 컨테이너"), "{text}");
    assert!(text.contains("512 MiB"), "{text}");
    assert!(text.contains(&(512 * MIB + 1).to_string()), "{text}");

    let entry_at_limit = vec![descriptor("part0.bin", 128 * MIB)];
    ZipSecurityGuard::validate_archive_entries(&entry_at_limit, &policy)
        .expect("128 MiB entry at the limit passes");
    let entry_over_limit = vec![descriptor("part0.bin", 128 * MIB + 1)];
    let err = ZipSecurityGuard::validate_archive_entries(&entry_over_limit, &policy).unwrap_err();
    let text = err.to_string();
    assert!(text.contains("part0.bin"), "{text}");
    assert!(text.contains("128 MiB"), "{text}");
    assert!(matches!(err, ConsorsOfficeError::ResourceBudgetExceeded(_)));
}

fn encrypted_xlsx_with_declared_plaintext(declared: u64) -> Vec<u8> {
    let plain =
        OoxmlCodec::pack_xlsx_multi(&[("데이터".to_string(), vec![(0, 0, "값".to_string())])])
            .unwrap();
    let encrypted = encrypt_ooxml_agile(&plain, PASSWORD).unwrap();
    let streams = Ole2ContainerCodec::unpack(&encrypted).unwrap();
    let streams: Vec<(String, Vec<u8>)> = streams
        .into_iter()
        .map(|mut stream| {
            if stream.name == "EncryptedPackage" {
                stream.data[..8].copy_from_slice(&declared.to_le_bytes());
            }
            (stream.name, stream.data)
        })
        .collect();
    Ole2ContainerCodec::pack(&streams).unwrap()
}

#[test]
fn encrypted_plaintext_256_mib_boundary_reports_the_plaintext_limit() {
    assert_eq!(MAX_ENCRYPTED_CONTAINER_BYTES, 512 * MIB);
    assert_eq!(MAX_ENCRYPTED_PLAINTEXT_BYTES, 256 * MIB);

    let over = MAX_ENCRYPTED_PLAINTEXT_BYTES as u64 + 1;
    let over_container = encrypted_xlsx_with_declared_plaintext(over);
    for err in [
        verify_encrypted_ooxml_container(&over_container).unwrap_err(),
        unpack_encrypted_xlsx_via_xlsx6(&over_container, PASSWORD, true).unwrap_err(),
    ] {
        let text = err.to_string();
        assert!(matches!(err, ConsorsOfficeError::ResourceBudgetExceeded(_)));
        assert!(text.contains("암호화된 OOXML 평문 패키지"), "{text}");
        assert!(text.contains("256 MiB"), "{text}");
        assert!(text.contains(&over.to_string()), "{text}");
    }

    // Exactly at the limit clears the size check and is rejected only by the length/alignment
    // check, so the boundary itself is not reported as a size overrun.
    let at = encrypted_xlsx_with_declared_plaintext(MAX_ENCRYPTED_PLAINTEXT_BYTES as u64);
    for err in [
        verify_encrypted_ooxml_container(&at).unwrap_err(),
        unpack_encrypted_xlsx_via_xlsx6(&at, PASSWORD, true).unwrap_err(),
    ] {
        let text = err.to_string();
        assert!(
            matches!(err, ConsorsOfficeError::CorruptedContainer(_)),
            "{err:?}"
        );
        assert!(!text.contains("256 MiB"), "{text}");
    }
}
