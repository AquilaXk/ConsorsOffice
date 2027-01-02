//! End-to-end integration and adversarial security tests for the `pgx2`-backed Pages engine:
//! `.iwpv2` password decryption, legacy Pages `'09` (`index.xml` / `index.xml.gz`) decode,
//! non-destructive package preservation, page-1 JPEG preview generation, direct PDF 1.7 export,
//! atomic `.pages/` bundle-directory save, and PD-262 malicious-input Fail-Closed bounds.

use std::collections::BTreeMap;
use std::io::Write;

use consorsoffice_formats::pages_engine::{
    export_pages_to_pdf, export_rich_to_pages_pdf, is_encrypted_pages, pack_pages,
    pack_pages_preserving, save_pages_package_dir_atomic,
};
use consorsoffice_formats::{
    ConsorsOfficeError, DecodedContent, DocumentFormat, RichBlock, RichDocument, RichParagraph,
    RichRun, UniversalFormatConverter, ZipArchiveCodec, ZipSecurityPolicy,
};

fn sample_doc(text: &str) -> RichDocument {
    RichDocument {
        title: "엔진 통합 문서".to_string(),
        blocks: vec![RichBlock::Paragraph(Box::new(RichParagraph {
            runs: vec![RichRun::plain(text)],
            ..RichParagraph::default()
        }))],
        ..RichDocument::default()
    }
}

fn build_encrypted_iwpv2_entries(
    plain_zip: &[u8],
    password: &str,
    iterations: u32,
) -> Vec<(String, Vec<u8>)> {
    let entries: Vec<(String, Vec<u8>)> =
        ZipArchiveCodec::unpack(plain_zip, &ZipSecurityPolicy::default())
            .unwrap()
            .into_iter()
            .map(|e| (e.path, e.data))
            .collect();
    let seed = [0x5Au8; 32];
    let budget = pgx2::SecurityBudget::default();
    pgx2_crypto::encrypt_zip_entries_seeded(&entries, password, None, iterations, &seed, &budget)
        .expect("encrypt iwpv2")
}

fn gzip_bytes(data: &[u8]) -> Vec<u8> {
    let deflated = miniz_oxide::deflate::compress_to_vec(data, 6);
    let crc = crc32fast::hash(data);
    let mut out = Vec::with_capacity(10 + deflated.len() + 8);
    out.extend_from_slice(&[0x1F, 0x8B, 0x08, 0x00, 0, 0, 0, 0, 0x00, 0xFF]);
    out.extend_from_slice(&deflated);
    out.extend_from_slice(&crc.to_le_bytes());
    out.extend_from_slice(&(data.len() as u32).to_le_bytes());
    out
}

#[test]
fn iwpv2_encrypted_pages_roundtrip_and_wrong_password_fail_closed() {
    let plain = pack_pages(&sample_doc("암호화된 Pages 본문입니다.")).expect("pack");
    let encrypted_entries = build_encrypted_iwpv2_entries(&plain, "secret-pw-2026", 4_096);
    let enc = ZipArchiveCodec::pack(&encrypted_entries).expect("pack encrypted zip");

    assert!(is_encrypted_pages(&enc));
    assert!(consorsoffice_formats::is_password_protected(
        DocumentFormat::Pages,
        &enc
    ));

    // Without password: fail closed as EncryptedDocumentUnsupported(Pages).
    let no_pw = UniversalFormatConverter::decode_rich(&enc, Some("secret.pages"));
    assert!(
        matches!(
            no_pw,
            Err(ConsorsOfficeError::EncryptedDocumentUnsupported(
                DocumentFormat::Pages
            ))
        ),
        "expected EncryptedDocumentUnsupported(Pages), got {no_pw:?}"
    );

    // Wrong password: fail closed as WrongPassword.
    let bad_pw = UniversalFormatConverter::decode_rich_full_with_password(
        &enc,
        Some("secret.pages"),
        Some("wrong-password"),
    );
    assert!(
        matches!(bad_pw, Err(ConsorsOfficeError::WrongPassword)),
        "expected WrongPassword, got {bad_pw:?}"
    );

    // Correct password: succeeds with was_encrypted == true and exact body text.
    let (decoded, _, _, was_encrypted) = UniversalFormatConverter::decode_rich_full_with_password(
        &enc,
        Some("secret.pages"),
        Some("secret-pw-2026"),
    )
    .expect("decrypt pages");
    assert!(was_encrypted);
    let DecodedContent::Document(doc) = decoded.content else {
        panic!("expected document");
    };
    let body: String = doc
        .blocks
        .iter()
        .filter_map(|b| match b {
            RichBlock::Paragraph(p) => Some(p.plain_text()),
            _ => None,
        })
        .collect::<Vec<_>>()
        .join("\n");
    assert!(body.contains("암호화된 Pages 본문입니다."), "{body}");
}

#[test]
fn iwpv2_pbkdf2_iterations_above_pd262_cap_fail_closed() {
    let plain = pack_pages(&sample_doc("상한 초과 반복 횟수 테스트")).expect("pack");
    let mut encrypted = build_encrypted_iwpv2_entries(&plain, "pw", 4_096);
    // Patch the 4-byte LE iteration count inside `.iwpv2` verifier (bytes 4..8) to 2_000_000 (> 1_000_000).
    let (_, verifier) = encrypted
        .iter_mut()
        .find(|(name, _)| name == ".iwpv2")
        .expect("verifier");
    assert!(verifier.len() >= 8);
    verifier[4..8].copy_from_slice(&2_000_000u32.to_le_bytes());

    let packed = ZipArchiveCodec::pack(&encrypted).unwrap();
    let err = UniversalFormatConverter::decode_rich_full_with_password(
        &packed,
        Some("pbkdf2-cap.pages"),
        Some("pw"),
    );
    assert!(
        matches!(err, Err(ConsorsOfficeError::ResourceBudgetExceeded(_))),
        "expected ResourceBudgetExceeded for PBKDF2 > 1_000_000, got {err:?}"
    );
}

#[test]
fn legacy_pages09_index_xml_and_gzip_decode_cleanly() {
    let xml = concat!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\"?>",
        "<sl:document xmlns:sfa=\"http://developer.apple.com/namespaces/sfa\" ",
        "xmlns:sl=\"http://developer.apple.com/namespaces/sl\" ",
        "xmlns:sf=\"http://developer.apple.com/namespaces/sf\">",
        "<sl:publication-info/>",
        "<sf:text-storage sf:kind=\"body\" sfa:ID=\"SFWPStorage-1\">",
        "<sf:text-body><sf:section><sf:layout>",
        "<sf:p>구형 Pages 09 문단 본문입니다.</sf:p>",
        "</sf:layout></sf:section></sf:text-body>",
        "</sf:text-storage>",
        "</sl:document>"
    );

    // Plain index.xml inside ZIP.
    let zip_xml = ZipArchiveCodec::pack(&[("index.xml".to_string(), xml.as_bytes().to_vec())])
        .expect("pack xml");
    let dec_xml =
        UniversalFormatConverter::decode_rich(&zip_xml, Some("legacy.pages")).expect("decode 09");
    let DecodedContent::Document(doc_xml) = dec_xml.content else {
        panic!("expected document");
    };
    let txt_xml: String = doc_xml
        .blocks
        .iter()
        .filter_map(|b| match b {
            RichBlock::Paragraph(p) => Some(p.plain_text()),
            _ => None,
        })
        .collect::<Vec<_>>()
        .join("\n");
    assert!(
        txt_xml.contains("구형 Pages 09 문단 본문입니다."),
        "{txt_xml}"
    );

    // Gzipped index.xml.gz inside ZIP.
    let gz_bytes = gzip_bytes(xml.as_bytes());
    let zip_gz = ZipArchiveCodec::pack(&[("index.xml.gz".to_string(), gz_bytes)]).expect("pack gz");
    let dec_gz =
        UniversalFormatConverter::decode_rich(&zip_gz, Some("legacy-gz.pages")).expect("decode gz");
    let DecodedContent::Document(doc_gz) = dec_gz.content else {
        panic!("expected document");
    };
    let txt_gz: String = doc_gz
        .blocks
        .iter()
        .filter_map(|b| match b {
            RichBlock::Paragraph(p) => Some(p.plain_text()),
            _ => None,
        })
        .collect::<Vec<_>>()
        .join("\n");
    assert!(
        txt_gz.contains("구형 Pages 09 문단 본문입니다."),
        "{txt_gz}"
    );
}

#[test]
fn non_destructive_save_preserves_untouched_components_and_generates_jpeg_previews() {
    let base = pack_pages(&sample_doc("초기 본문")).expect("pack base");
    let mut entries: Vec<(String, Vec<u8>)> =
        ZipArchiveCodec::unpack(&base, &ZipSecurityPolicy::default())
            .unwrap()
            .into_iter()
            .map(|e| (e.path, e.data))
            .collect();
    // Inject a custom untouched IWA component and custom raw asset.
    let custom_iwa = vec![0x00, 0x05, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x00];
    let custom_asset = b"untouched-custom-asset-payload".to_vec();
    entries.push(("Index/CustomExtras.iwa".to_string(), custom_iwa.clone()));
    entries.push(("Data/custom-asset.bin".to_string(), custom_asset.clone()));
    let enriched_base = ZipArchiveCodec::pack(&entries).expect("pack enriched");

    let updated = pack_pages_preserving(&sample_doc("수정된 본문"), Some(&enriched_base), true)
        .expect("preserving save with preview");

    let out_entries: BTreeMap<String, Vec<u8>> =
        ZipArchiveCodec::unpack(&updated, &ZipSecurityPolicy::default())
            .unwrap()
            .into_iter()
            .map(|e| (e.path, e.data))
            .collect();

    assert_eq!(
        out_entries.get("Index/CustomExtras.iwa"),
        Some(&custom_iwa),
        "untouched IWA component must survive non-destructive save byte-for-byte"
    );
    assert_eq!(
        out_entries.get("Data/custom-asset.bin"),
        Some(&custom_asset),
        "untouched raw asset must survive non-destructive save byte-for-byte"
    );

    let preview = out_entries
        .get("preview.jpg")
        .expect("preview.jpg generated");
    assert!(
        preview.starts_with(&[0xFF, 0xD8, 0xFF]),
        "preview.jpg must be a valid JPEG"
    );
    let thumb = out_entries
        .get("QuickLook/Thumbnail.jpg")
        .expect("QuickLook/Thumbnail.jpg generated");
    assert!(
        thumb.starts_with(&[0xFF, 0xD8, 0xFF]),
        "QuickLook/Thumbnail.jpg must be a valid JPEG"
    );
}

#[test]
fn direct_pages_to_pdf_export_and_package_dir_atomic_save_work() {
    let doc = sample_doc("직접 PDF 1.7 내보내기 및 디렉터리 저장 테스트");
    let pdf_from_rich = export_rich_to_pages_pdf(&doc, None, None).expect("rich->pages->pdf");
    assert!(
        pdf_from_rich.starts_with(b"%PDF-1.7"),
        "expected PDF 1.7 header"
    );
    assert!(
        pdf_from_rich.windows(5).any(|w| w == b"%%EOF"),
        "expected %%EOF trailer"
    );

    let pages_bytes = pack_pages(&doc).expect("pack");
    let pdf_direct =
        export_pages_to_pdf(&pages_bytes, Some("직접 내보내기"), None, None).expect("pages->pdf");
    assert!(pdf_direct.starts_with(b"%PDF-1.7"));

    // Atomic `.pages/` package directory save + symlink refusal.
    let tmp = std::env::temp_dir().join(format!("eo-pgx2-dir-save-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&tmp);
    std::fs::create_dir_all(&tmp).unwrap();
    let dst = tmp.join("saved.pages");
    save_pages_package_dir_atomic(&pages_bytes, &dst).expect("save dir atomic");
    assert!(dst.join("Index/Document.iwa").is_file());
    assert!(dst.join("Metadata/Properties.plist").is_file());

    #[cfg(unix)]
    {
        let link_dst = tmp.join("symlink-target.pages");
        std::os::unix::fs::symlink(&dst, &link_dst).unwrap();
        let err = save_pages_package_dir_atomic(&pages_bytes, &link_dst);
        assert!(
            err.is_err(),
            "saving into a symlink destination must fail closed"
        );
    }
    let _ = std::fs::remove_dir_all(&tmp);
}

#[test]
fn malicious_zip_entry_count_traversal_and_compression_ratio_fail_closed() {
    // 1. Entry count > PD-262 limit (4,096) fails closed on read.
    let mut many_zip = Vec::new();
    {
        let mut zw = zip::ZipWriter::new(std::io::Cursor::new(&mut many_zip));
        let opts = zip::write::SimpleFileOptions::default()
            .compression_method(zip::CompressionMethod::Stored);
        for i in 0..4_105 {
            zw.start_file(format!("Data/f{i:05}.bin"), opts).unwrap();
            zw.write_all(&[0u8]).unwrap();
        }
        zw.finish().unwrap();
    }
    let err_many = UniversalFormatConverter::decode_rich(&many_zip, Some("many.pages"));
    assert!(
        matches!(
            err_many,
            Err(ConsorsOfficeError::SecurityViolation(_)
                | ConsorsOfficeError::ResourceBudgetExceeded(_))
        ),
        "expected fail-closed error for >4096 entries, got {err_many:?}"
    );

    // 2. Path traversal entry `../evil.txt` fails closed.
    let mut buf = Vec::new();
    {
        let mut zw = zip::ZipWriter::new(std::io::Cursor::new(&mut buf));
        let opts = zip::write::SimpleFileOptions::default()
            .compression_method(zip::CompressionMethod::Stored);
        zw.start_file("../evil.txt", opts).unwrap();
        zw.write_all(b"escape").unwrap();
        zw.finish().unwrap();
    }
    let err_trav = UniversalFormatConverter::decode_rich(&buf, Some("trav.pages"));
    assert!(
        matches!(err_trav, Err(ConsorsOfficeError::SecurityViolation(_))),
        "expected SecurityViolation for path traversal, got {err_trav:?}"
    );

    // 3. Deflate bomb (> 100:1 ratio) fails closed.
    let raw_zeros = vec![0u8; 2 * 1024 * 1024];
    let compressed = miniz_oxide::deflate::compress_to_vec(&raw_zeros, 9);
    let crc = crc32fast::hash(&raw_zeros);
    let name = b"Index/Document.iwa";
    let uncomp_len = raw_zeros.len() as u32;
    let comp_len = compressed.len() as u32;
    let mut bomb = Vec::with_capacity(128 + compressed.len());
    // Local file header
    bomb.extend_from_slice(&0x0403_4b50u32.to_le_bytes());
    bomb.extend_from_slice(&20u16.to_le_bytes());
    bomb.extend_from_slice(&0u16.to_le_bytes());
    bomb.extend_from_slice(&8u16.to_le_bytes()); // Deflate
    bomb.extend_from_slice(&0u16.to_le_bytes());
    bomb.extend_from_slice(&0u16.to_le_bytes());
    bomb.extend_from_slice(&crc.to_le_bytes());
    bomb.extend_from_slice(&comp_len.to_le_bytes());
    bomb.extend_from_slice(&uncomp_len.to_le_bytes());
    bomb.extend_from_slice(&(name.len() as u16).to_le_bytes());
    bomb.extend_from_slice(&0u16.to_le_bytes());
    bomb.extend_from_slice(name);
    bomb.extend_from_slice(&compressed);
    let cd_offset = bomb.len() as u32;
    // Central directory header
    bomb.extend_from_slice(&0x0201_4b50u32.to_le_bytes());
    bomb.extend_from_slice(&20u16.to_le_bytes());
    bomb.extend_from_slice(&20u16.to_le_bytes());
    bomb.extend_from_slice(&0u16.to_le_bytes());
    bomb.extend_from_slice(&8u16.to_le_bytes());
    bomb.extend_from_slice(&0u16.to_le_bytes());
    bomb.extend_from_slice(&0u16.to_le_bytes());
    bomb.extend_from_slice(&crc.to_le_bytes());
    bomb.extend_from_slice(&comp_len.to_le_bytes());
    bomb.extend_from_slice(&uncomp_len.to_le_bytes());
    bomb.extend_from_slice(&(name.len() as u16).to_le_bytes());
    bomb.extend_from_slice(&0u16.to_le_bytes());
    bomb.extend_from_slice(&0u16.to_le_bytes());
    bomb.extend_from_slice(&0u16.to_le_bytes());
    bomb.extend_from_slice(&0u16.to_le_bytes());
    bomb.extend_from_slice(&0u32.to_le_bytes());
    bomb.extend_from_slice(&0u32.to_le_bytes());
    bomb.extend_from_slice(name);
    let cd_size = (bomb.len() as u32) - cd_offset;
    // EOCD
    bomb.extend_from_slice(&0x0605_4b50u32.to_le_bytes());
    bomb.extend_from_slice(&0u16.to_le_bytes());
    bomb.extend_from_slice(&0u16.to_le_bytes());
    bomb.extend_from_slice(&1u16.to_le_bytes());
    bomb.extend_from_slice(&1u16.to_le_bytes());
    bomb.extend_from_slice(&cd_size.to_le_bytes());
    bomb.extend_from_slice(&cd_offset.to_le_bytes());
    bomb.extend_from_slice(&0u16.to_le_bytes());

    let err_bomb = UniversalFormatConverter::decode_rich(&bomb, Some("bomb.pages"));
    assert!(
        matches!(
            err_bomb,
            Err(ConsorsOfficeError::DecompressionBombDetected { .. }
                | ConsorsOfficeError::SecurityViolation(_)
                | ConsorsOfficeError::ResourceBudgetExceeded(_))
        ),
        "expected fail-closed error for deflate bomb, got {err_bomb:?}"
    );
}

#[test]
fn plist_encryption_detection_ignores_xml_comments_and_other_bplist_true_keys() {
    // 1. XML plist containing `<key>isEncrypted</key><true/>` inside an XML comment must NOT be
    // treated as encrypted.
    let xml_comment_plist = br#"<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0">
<dict>
  <!-- <key>isEncrypted</key><true/> -->
  <key>documentEncrypted</key><false/>
</dict>
</plist>"#;
    let xml_zip = ZipArchiveCodec::pack(&[(
        "Metadata/Properties.plist".to_string(),
        xml_comment_plist.to_vec(),
    )])
    .expect("pack xml plist");
    assert!(
        !is_encrypted_pages(&xml_zip),
        "XML comment must not trigger false positive encryption detection"
    );

    // 2. Binary plist (`bplist00`) with `{ "documentEncrypted": false, "isMultiPage": true }`.
    // Naive substring/marker scan would match `documentEncrypted` and the `0x09` true marker of
    // `isMultiPage`; structural parsing must return false.
    let bplist =
        build_minimal_bplist00_dict(&[("documentEncrypted", false), ("isMultiPage", true)]);
    let bplist_zip = ZipArchiveCodec::pack(&[("Metadata/Properties.plist".to_string(), bplist)])
        .expect("pack bplist");
    assert!(
        !is_encrypted_pages(&bplist_zip),
        "bplist00 with documentEncrypted=false and unrelated true key must not be encrypted"
    );

    // 3. Binary plist (`bplist00`) with `{ "isEncrypted": true }` MUST be detected as encrypted.
    let bplist_enc = build_minimal_bplist00_dict(&[("isEncrypted", true)]);
    let bplist_enc_zip =
        ZipArchiveCodec::pack(&[("Metadata/Properties.plist".to_string(), bplist_enc)])
            .expect("pack encrypted bplist");
    assert!(
        is_encrypted_pages(&bplist_enc_zip),
        "bplist00 with isEncrypted=true must be detected as encrypted"
    );
}

fn build_minimal_bplist00_dict(entries: &[(&str, bool)]) -> Vec<u8> {
    // Object 0: top-level dict with N keys (1..=N) and N bool values (N+1..=2N).
    let n = entries.len();
    assert!(n < 15);
    let mut buf = b"bplist00".to_vec();
    let mut offsets = Vec::with_capacity(1 + 2 * n);

    // Obj 0: dict
    offsets.push(buf.len() as u16);
    buf.push(0xD0 | (n as u8));
    for i in 0..n {
        buf.push((1 + i) as u8);
    }
    for i in 0..n {
        buf.push((1 + n + i) as u8);
    }

    // Keys: ASCII strings (0x50 | len for len < 15, or 0x5F + 0x10 + u8 len).
    for (k, _) in entries {
        offsets.push(buf.len() as u16);
        let kb = k.as_bytes();
        if kb.len() < 15 {
            buf.push(0x50 | (kb.len() as u8));
        } else {
            buf.push(0x5F);
            buf.push(0x10);
            buf.push(kb.len() as u8);
        }
        buf.extend_from_slice(kb);
    }

    // Values: false=0x08, true=0x09.
    for (_, v) in entries {
        offsets.push(buf.len() as u16);
        buf.push(if *v { 0x09 } else { 0x08 });
    }

    let offset_table_offset = buf.len() as u64;
    for off in &offsets {
        buf.extend_from_slice(&off.to_be_bytes());
    }

    // 32-byte trailer: 6 unused + offset_int_size(2) + object_ref_size(1) + num_objects + top(0) + offset_table_offset
    buf.extend_from_slice(&[0u8; 6]);
    buf.push(2); // offset_int_size = 2 bytes
    buf.push(1); // object_ref_size = 1 byte
    buf.extend_from_slice(&(offsets.len() as u64).to_be_bytes());
    buf.extend_from_slice(&0u64.to_be_bytes());
    buf.extend_from_slice(&offset_table_offset.to_be_bytes());
    buf
}

#[test]
fn cumulative_iwa_decompression_above_pd262_budget_fails_closed() {
    // Build a syntactically valid IWA component whose Snappy payload expands to ~12 MiB (well
    // within the 64 MiB per-entry limit and stored uncompressed in ZIP so ZIP ratio is 1:1), then
    // repeat it 25 times across distinct `Index/Part{i}.iwa` entries so cumulative Snappy output
    // (~300 MiB) exceeds the PD-262 256 MiB total archive budget.
    let mut msg = pgx2_wire::RawMessage::default();
    msg.set_bytes(1, vec![0x41u8; 12 * 1024 * 1024]);
    let iwa_frame = pgx2_wire::encode_iwa_objects(&[pgx2_wire::ArchiveObject::new_single(
        pgx2_wire::ObjectId(10_000),
        99_999,
        vec![1],
        msg,
    )]);
    assert!(
        iwa_frame.len() < 1024 * 1024,
        "Snappy frame should be compact"
    );

    let mut entries: Vec<(String, Vec<u8>)> = Vec::with_capacity(27);
    entries.push((
        "Metadata/Properties.plist".to_string(),
        b"<?xml version=\"1.0\"?><plist version=\"1.0\"><dict/></plist>".to_vec(),
    ));
    entries.push(("Index/Document.iwa".to_string(), iwa_frame.clone()));
    for i in 0..24 {
        entries.push((format!("Index/Part{i:02}.iwa"), iwa_frame.clone()));
    }
    let bomb_zip = ZipArchiveCodec::pack(&entries).expect("pack multi-iwa zip");
    let err = UniversalFormatConverter::decode_rich(&bomb_zip, Some("cumulative-iwa.pages"));
    assert!(
        matches!(
            err,
            Err(ConsorsOfficeError::ResourceBudgetExceeded(_)
                | ConsorsOfficeError::DecompressionBombDetected { .. })
        ),
        "expected ResourceBudgetExceeded for cumulative IWA > 256 MiB, got {err:?}"
    );
}

#[test]
fn pgx2_2_1_lzfse_collab_components_skip_and_preserve_while_rendering_iwa_fails_closed() {
    let base = pack_pages(&sample_doc("협업 LZFSE 본문")).expect("pack base");
    let mut entries: Vec<(String, Vec<u8>)> =
        ZipArchiveCodec::unpack(&base, &ZipSecurityPolicy::default())
            .unwrap()
            .into_iter()
            .map(|e| (e.path, e.data))
            .collect();
    let lzfse_ops = b"bvx2\x10\x00\x00\x00collab-ops-payload".to_vec();
    let lzfse_act = b"bvxn\x08\x00\x00\x00activity-stream".to_vec();
    entries.push(("Index/OperationStorage.iwa".to_string(), lzfse_ops.clone()));
    entries.push(("Index/ActivityStream.iwa".to_string(), lzfse_act.clone()));
    let collab_zip = ZipArchiveCodec::pack(&entries).expect("pack collab zip");

    let decoded = UniversalFormatConverter::decode_rich(&collab_zip, Some("collab.pages"))
        .expect("LZFSE collaboration components must be skipped cleanly");
    let DecodedContent::Document(doc) = decoded.content else {
        panic!("expected document");
    };
    let text: String = doc
        .blocks
        .iter()
        .filter_map(|b| match b {
            RichBlock::Paragraph(p) => Some(p.plain_text()),
            _ => None,
        })
        .collect::<Vec<_>>()
        .join("\n");
    assert!(text.contains("협업 LZFSE 본문"), "{text}");

    let preserved = pack_pages_preserving(&sample_doc("보존 본문"), Some(&collab_zip), false)
        .expect("preserving save must keep LZFSE collab components");
    let out_entries: BTreeMap<String, Vec<u8>> =
        ZipArchiveCodec::unpack(&preserved, &ZipSecurityPolicy::default())
            .unwrap()
            .into_iter()
            .map(|e| (e.path, e.data))
            .collect();
    assert_eq!(
        out_entries.get("Index/OperationStorage.iwa"),
        Some(&lzfse_ops)
    );
    assert_eq!(
        out_entries.get("Index/ActivityStream.iwa"),
        Some(&lzfse_act)
    );

    // Corrupt/LZFSE-prefixed rendering IWA (`Index/Document.iwa`) MUST fail closed.
    let bad_doc_entries: Vec<(String, Vec<u8>)> = entries
        .into_iter()
        .map(|(k, v)| {
            if k == "Index/Document.iwa" {
                (k, b"bvx2corrupt-rendering-doc".to_vec())
            } else {
                (k, v)
            }
        })
        .collect();
    let bad_zip = ZipArchiveCodec::pack(&bad_doc_entries).expect("pack corrupt doc zip");
    let err = UniversalFormatConverter::decode_rich(&bad_zip, Some("corrupt-lzfse.pages"));
    assert!(
        err.is_err(),
        "LZFSE-prefixed rendering Index/Document.iwa must fail closed, got {err:?}"
    );
}

#[test]
fn pgx2_2_1_tp_document_canonical_fields_and_orientation_roundtrip() {
    let budget = consorsoffice_formats::pages_engine::consorsoffice_pgx2_budget();

    let portrait_bytes = pack_pages(&sample_doc("세로 문서")).expect("pack portrait");
    let mut portrait_doc =
        pgx2_model::PagesDocument::open_zip_bytes_with_budget(&portrait_bytes, &budget)
            .expect("open portrait");
    let portrait_props = portrait_doc
        .tp_document_properties(&budget)
        .expect("portrait tp_document_properties");
    assert!((portrait_props.page_scale - 1.0).abs() < 1e-4);
    assert!(!portrait_props.lays_out_body_vertically);
    assert_eq!(
        portrait_props.orientation,
        pgx2_model::PageOrientation::Portrait
    );

    let mut landscape = sample_doc("가로 문서");
    landscape.page_frame.paper = Some(consorsoffice_formats::RichPaper {
        width: 16_838,
        height: 11_906,
    });
    let landscape_bytes = pack_pages(&landscape).expect("pack landscape");
    let mut landscape_doc =
        pgx2_model::PagesDocument::open_zip_bytes_with_budget(&landscape_bytes, &budget)
            .expect("open landscape");
    let landscape_props = landscape_doc
        .tp_document_properties(&budget)
        .expect("landscape tp_document_properties");
    assert!((landscape_props.page_scale - 1.0).abs() < 1e-4);
    assert!(!landscape_props.lays_out_body_vertically);
    assert_eq!(
        landscape_props.orientation,
        pgx2_model::PageOrientation::Landscape
    );
}

#[test]
fn pgx2_2_1_section_background_and_display_p3_cmyk_gray_colors_decode_safely() {
    let mut doc = sample_doc("색상 및 구역 배경 테스트");
    if let RichBlock::Paragraph(p) = &mut doc.blocks[0] {
        p.runs = vec![
            RichRun {
                text: "P3".to_string(),
                color: Some("D93326".to_string()),
                ..RichRun::default()
            },
            RichRun {
                text: "CMYK".to_string(),
                color: Some("00FF00".to_string()),
                ..RichRun::default()
            },
            RichRun {
                text: "GRAY".to_string(),
                color: Some("0000FF".to_string()),
                ..RichRun::default()
            },
            RichRun {
                text: "NAN".to_string(),
                color: Some("112233".to_string()),
                ..RichRun::default()
            },
        ];
    }
    let packed = pack_pages(&doc).expect("pack");
    let budget = consorsoffice_formats::pages_engine::consorsoffice_pgx2_budget();
    let mut pkg =
        pgx2_container::PagesPackage::from_zip_bytes_with_budget(&packed, &budget).expect("open");

    // Patch section background color (`f30`) via `pgx2_model::set_section_object_background_color`.
    {
        let doc_slot = pkg
            .iwa_components
            .get_mut("Index/Document.iwa")
            .expect("Document.iwa");
        let objs = doc_slot.decode_mut().expect("decode doc");
        let sec = objs
            .iter_mut()
            .find(|o| o.primary_type() == Some(pgx2_model::MSG_SECTION))
            .expect("section object");
        pgx2_model::set_section_object_background_color(
            sec,
            Some(pgx2_model::RgbaColor {
                r: 0xFF,
                g: 0xF3,
                b: 0xCD,
                a: 0xFF,
            }),
        );
    }

    // Patch the 4 character styles in `Index/DocumentStylesheet.iwa` to test Display P3 (`f12=2`),
    // CMYK (`model=2`), Grayscale (`model=3`), and NaN fail-closed handling.
    {
        let style_slot = pkg
            .iwa_components
            .get_mut("Index/DocumentStylesheet.iwa")
            .expect("DocumentStylesheet.iwa");
        let objs = style_slot.decode_mut().expect("decode stylesheet");
        let mut color_styles: Vec<&mut pgx2_wire::ArchiveObject> = objs
            .iter_mut()
            .filter(|o| {
                o.primary_type() == Some(pgx2_model::MSG_CHAR_STYLE)
                    && o.primary_message()
                        .and_then(|m| m.get_bytes(11))
                        .and_then(|b| pgx2_wire::RawMessage::decode(b).ok())
                        .and_then(|p| p.get_bytes(7).map(|_| ()))
                        .is_some()
            })
            .collect();
        assert_eq!(color_styles.len(), 4, "expected 4 colored char styles");

        // 0: Display P3 (0.85, 0.20, 0.15, f12=2) -> red expands vs raw sRGB
        let mut p3 = pgx2_wire::RawMessage::default();
        p3.set_varint(1, 1);
        p3.set_f32(3, 0.85);
        p3.set_f32(4, 0.20);
        p3.set_f32(5, 0.15);
        p3.set_f32(6, 1.0);
        p3.set_varint(12, 2);

        // 1: CMYK cyan (C=1, M=0, Y=0, K=0) -> sRGB #00FFFF
        let mut cmyk = pgx2_wire::RawMessage::default();
        cmyk.set_varint(1, 2);
        cmyk.set_f32(7, 1.0);
        cmyk.set_f32(8, 0.0);
        cmyk.set_f32(9, 0.0);
        cmyk.set_f32(10, 0.0);
        cmyk.set_f32(6, 1.0);

        // 2: Grayscale 0.5 -> sRGB #808080
        let mut gray = pgx2_wire::RawMessage::default();
        gray.set_varint(1, 3);
        gray.set_f32(11, 0.5);
        gray.set_f32(6, 1.0);

        // 3: NaN RGB -> fail closed to None
        let mut bad = pgx2_wire::RawMessage::default();
        bad.set_varint(1, 1);
        bad.set_f32(3, f32::NAN);
        bad.set_f32(4, 0.5);
        bad.set_f32(5, 0.5);

        for (style_obj, new_color) in color_styles.iter_mut().zip([p3, cmyk, gray, bad]) {
            let msg = style_obj.primary_message_mut().unwrap();
            let mut props = pgx2_wire::RawMessage::decode(msg.get_bytes(11).unwrap()).unwrap();
            props.set_bytes(7, new_color.encode());
            msg.set_bytes(11, props.encode());
        }
    }

    let patched_zip = pkg.to_zip_bytes().expect("repack");
    let decoded =
        UniversalFormatConverter::decode_rich(&patched_zip, Some("p3-bg.pages")).expect("decode");
    let DecodedContent::Document(out_doc) = decoded.content else {
        panic!("expected document");
    };
    assert_eq!(out_doc.page_frame.page_color, Some(0xFFF3CD));

    let RichBlock::Paragraph(p) = &out_doc.blocks[0] else {
        panic!("expected paragraph");
    };
    let color_of = |txt: &str| {
        p.runs
            .iter()
            .find(|r| r.text == txt)
            .and_then(|r| r.color.clone())
    };
    let p3_hex = color_of("P3").expect("Display P3 color");
    let p3_r = u8::from_str_radix(&p3_hex[0..2], 16).unwrap();
    let p3_g = u8::from_str_radix(&p3_hex[2..4], 16).unwrap();
    assert!(
        p3_r > 217 && p3_g < 51,
        "Display P3 red should expand R (>217) and pull down G (<51), got #{p3_hex}"
    );
    assert_eq!(color_of("CMYK").as_deref(), Some("00FFFF"));
    assert_eq!(color_of("GRAY").as_deref(), Some("808080"));
    // NaN character color fails closed to None and inherits the default paragraph color ("000000").
    assert_eq!(color_of("NAN").as_deref(), Some("000000"));
}

#[test]
fn pgx2_2_1_object_graph_node_budget_enforced_fail_closed() {
    let packed = pack_pages(&sample_doc("개체 수 상한 테스트")).expect("pack");
    let tight = consorsoffice_formats::pages_engine::consorsoffice_pgx2_budget()
        .try_with_max_object_graph_nodes(2)
        .expect("valid tight node cap");
    let err = consorsoffice_formats::pages_engine::inspect_iwa_objects_with_budget(&packed, &tight);
    assert!(
        matches!(err, Err(ConsorsOfficeError::ResourceBudgetExceeded(_))),
        "expected ResourceBudgetExceeded when object count exceeds max_object_graph_nodes, got {err:?}"
    );
}
