//! Integration and adversarial security tests for the pure-Rust DOC engine (`doc_engine`):
//! `.docx`/`.odt`/`.rtf`/`.doc` round-trips, encrypted `.docx` password protection via
//! `ooxml_crypto`, direct PDF 1.7 export with Korean text (zero HWPX/`rhwp` detour), isolated
//! `BundledFontDb`, `b:Sources` bibliography/citation updates, tabular mail-merge, and PD-262
//! Fail-Closed adversarial container tests.

use std::collections::BTreeMap;

use consorsoffice_formats::doc_engine::{
    build_isolated_font_registry, execute_docx_mail_merge, export_document_bytes_to_pdf,
    export_docx_to_pdf, export_rich_to_pdf, open_docx_checked, parse_docx_bibliography,
    unpack_doc_flat, update_docx_bibliography_fields, BundledFontDb, PD262_MAX_ENTRIES,
};
use consorsoffice_formats::embedded_thumbnail::is_password_protected;
use consorsoffice_formats::ooxml_crypto::encrypt_ooxml_agile;
use consorsoffice_formats::rich_bibliography::{RichBibliography, RichPerson, RichSource};
use consorsoffice_formats::{
    ConsorsOfficeError, DecodedContent, DocumentFormat, Ole2ContainerCodec, PdfSerializer,
    PdfWriteOptions, RichBlock, RichDocument, RichParagraph, RichRun, RichToc, RichTocSource,
    UniversalFormatConverter, ZipArchiveCodec,
};

fn sample_korean_doc() -> RichDocument {
    RichDocument {
        title: "분기 보고서".to_string(),
        blocks: vec![
            RichBlock::Paragraph(Box::new(RichParagraph {
                heading_level: 1,
                runs: vec![RichRun::plain("2026년 4분기 보고서")],
                ..RichParagraph::default()
            })),
            RichBlock::Paragraph(Box::new(RichParagraph {
                runs: vec![
                    RichRun {
                        text: "한글 굵은 글씨".to_string(),
                        bold: true,
                        ..RichRun::default()
                    },
                    RichRun::plain("와 영문 English 본문입니다."),
                ],
                ..RichParagraph::default()
            })),
            RichBlock::Table(
                vec![
                    vec!["항목".to_string(), "수치".to_string()],
                    vec!["매출".to_string(), "1,250".to_string()],
                ]
                .into(),
            ),
        ],
        ..RichDocument::default()
    }
}

fn plain_text_of(doc: &RichDocument) -> String {
    let mut out = String::new();
    for blk in &doc.blocks {
        match blk {
            RichBlock::Paragraph(p) => {
                out.push_str(&p.plain_text());
                out.push('\n');
            }
            RichBlock::Table(t) => {
                for row in &t.rows {
                    for cell in row {
                        out.push_str(cell);
                        out.push(' ');
                    }
                    out.push('\n');
                }
            }
            _ => {}
        }
    }
    out
}

fn raw_zip_with_entries(entries: &[(&str, &[u8], bool)]) -> Vec<u8> {
    let mut out = Vec::new();
    let mut cd = Vec::new();
    for &(name, data, deflate) in entries {
        let name_bytes = name.as_bytes();
        let crc = ZipArchiveCodec::crc32(data);
        let (method, payload): (u16, Vec<u8>) = if deflate {
            (8, consorsoffice_formats::deflate_raw(data))
        } else {
            (0, data.to_vec())
        };
        let local_offset = out.len() as u32;
        out.extend_from_slice(&0x0403_4B50u32.to_le_bytes());
        out.extend_from_slice(&20u16.to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes());
        out.extend_from_slice(&method.to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes());
        out.extend_from_slice(&crc.to_le_bytes());
        out.extend_from_slice(&(payload.len() as u32).to_le_bytes());
        out.extend_from_slice(&(data.len() as u32).to_le_bytes());
        out.extend_from_slice(&(name_bytes.len() as u16).to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes());
        out.extend_from_slice(name_bytes);
        out.extend_from_slice(&payload);

        cd.extend_from_slice(&0x0201_4B50u32.to_le_bytes());
        cd.extend_from_slice(&20u16.to_le_bytes());
        cd.extend_from_slice(&20u16.to_le_bytes());
        cd.extend_from_slice(&0u16.to_le_bytes());
        cd.extend_from_slice(&method.to_le_bytes());
        cd.extend_from_slice(&0u16.to_le_bytes());
        cd.extend_from_slice(&0u16.to_le_bytes());
        cd.extend_from_slice(&crc.to_le_bytes());
        cd.extend_from_slice(&(payload.len() as u32).to_le_bytes());
        cd.extend_from_slice(&(data.len() as u32).to_le_bytes());
        cd.extend_from_slice(&(name_bytes.len() as u16).to_le_bytes());
        cd.extend_from_slice(&0u16.to_le_bytes());
        cd.extend_from_slice(&0u16.to_le_bytes());
        cd.extend_from_slice(&0u16.to_le_bytes());
        cd.extend_from_slice(&0u16.to_le_bytes());
        cd.extend_from_slice(&0u32.to_le_bytes());
        cd.extend_from_slice(&local_offset.to_le_bytes());
        cd.extend_from_slice(name_bytes);
    }
    let cd_offset = out.len() as u32;
    let cd_size = cd.len() as u32;
    out.extend_from_slice(&cd);
    out.extend_from_slice(&0x0605_4B50u32.to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes());
    out.extend_from_slice(&(entries.len() as u16).to_le_bytes());
    out.extend_from_slice(&(entries.len() as u16).to_le_bytes());
    out.extend_from_slice(&cd_size.to_le_bytes());
    out.extend_from_slice(&cd_offset.to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes());
    out
}

#[test]
fn docx_odt_rtf_and_doc_round_trip_through_doc_engine() {
    let source = sample_korean_doc();
    for (fmt, name) in [
        (DocumentFormat::Docx, "report.docx"),
        (DocumentFormat::Odt, "report.odt"),
        (DocumentFormat::Rtf, "report.rtf"),
        (DocumentFormat::Doc, "report.doc"),
    ] {
        let encoded =
            UniversalFormatConverter::encode_rich(&source, fmt, None).expect("encode format");
        let decoded = UniversalFormatConverter::decode_rich(&encoded, Some(name))
            .unwrap_or_else(|e| panic!("decode {name}: {e}"));
        let DecodedContent::Document(doc) = decoded.content else {
            panic!("{name}: expected document content");
        };
        let text = plain_text_of(&doc);
        assert!(text.contains("2026년 4분기 보고서"), "{name}: {text}");
        assert!(text.contains("한글 굵은 글씨"), "{name}: {text}");
        assert!(text.contains("English 본문"), "{name}: {text}");
        assert!(
            text.contains("매출") && text.contains("1,250"),
            "{name}: {text}"
        );
    }
}

#[test]
fn encrypted_docx_password_protection_uses_ooxml_crypto_outer_wrapper() {
    let source = sample_korean_doc();
    let plain_docx =
        UniversalFormatConverter::encode_rich(&source, DocumentFormat::Docx, None).expect("docx");
    let encrypted = encrypt_ooxml_agile(&plain_docx, "Secret-2026!").expect("encrypt agile");

    assert!(
        is_password_protected(DocumentFormat::Docx, &encrypted),
        "encrypted OOXML container must be detected as password-protected"
    );

    let err_no_pw = UniversalFormatConverter::decode_rich_full_with_password(
        &encrypted,
        Some("secret.docx"),
        None,
    )
    .expect_err("missing password must fail closed");
    assert!(
        matches!(
            err_no_pw,
            ConsorsOfficeError::EncryptedDocumentUnsupported(_)
                | ConsorsOfficeError::EncryptedOoxmlUnknownKind
        ),
        "expected encrypted-document error, got {err_no_pw:?}"
    );

    let err_wrong_pw = UniversalFormatConverter::decode_rich_full_with_password(
        &encrypted,
        Some("secret.docx"),
        Some("wrong-password"),
    )
    .expect_err("wrong password must fail closed");
    assert!(
        matches!(err_wrong_pw, ConsorsOfficeError::WrongPassword),
        "expected WrongPassword, got {err_wrong_pw:?}"
    );

    let decoded = UniversalFormatConverter::decode_rich_full_with_password(
        &encrypted,
        Some("secret.docx"),
        Some("Secret-2026!"),
    )
    .expect("correct password must decrypt and decode via doc_engine");
    let DecodedContent::Document(doc) = decoded.0.content else {
        panic!("expected document content");
    };
    assert!(plain_text_of(&doc).contains("한글 굵은 글씨"));
}

#[test]
fn direct_pdf17_export_from_docx_odt_rtf_doc_with_korean_text_and_isolated_font_db() {
    let source = sample_korean_doc();
    let opts = PdfWriteOptions {
        rotation_degrees: 90,
        watermark: Some("대외비".to_string()),
        approval_stamp: Some("승인".to_string()),
        ..PdfWriteOptions::default()
    };

    // Export directly from RichDocument via doc_engine::oss_backend + pdf-writer (no HWPX/rhwp detour).
    let pdf = export_rich_to_pdf(&source, &opts, None, None).expect("direct pdf 1.7");
    assert!(pdf.starts_with(b"%PDF-1.7"), "expected PDF 1.7 header");
    let lossy = String::from_utf8_lossy(&pdf);
    assert!(lossy.contains("/Rotate 90"), "rotation must be applied");
    assert!(lossy.contains("/Type /Page"), "must contain page objects");

    // Verify isolated BundledFontDb implements Send + Sync and performs zero disk probes.
    fn assert_send_sync<T: Send + Sync>() {}
    assert_send_sync::<BundledFontDb>();
    let docx_bytes =
        UniversalFormatConverter::encode_rich(&source, DocumentFormat::Docx, None).expect("docx");
    let docx = open_docx_checked(&docx_bytes).expect("open docx");
    let isolated_reg = build_isolated_font_registry(&docx, None, None);
    assert!(
        isolated_reg.latin_regular.is_none() && isolated_reg.east_asia_regular.is_none(),
        "empty BundledFontDb must never probe system disk fonts"
    );

    // Direct source-bytes PDF 1.7 export for DOCX, ODT, RTF, and DOC.
    for fmt in [
        DocumentFormat::Docx,
        DocumentFormat::Odt,
        DocumentFormat::Rtf,
        DocumentFormat::Doc,
    ] {
        let encoded = UniversalFormatConverter::encode_rich(&source, fmt, None).expect("encode");
        let exported = export_document_bytes_to_pdf(
            &encoded,
            fmt,
            Some("보고서"),
            &PdfWriteOptions::default(),
            None,
            None,
        )
        .unwrap_or_else(|e| panic!("direct pdf export for {fmt:?}: {e}"));
        assert!(exported.starts_with(b"%PDF-1.7"), "{fmt:?} PDF 1.7 header");
        assert!(exported.len() > 256, "{fmt:?} non-empty PDF");
    }
}

#[test]
fn bibliography_sources_and_tabular_mail_merge_execute_through_doc_engine() {
    let mut doc = RichDocument {
        title: "참고문헌".to_string(),
        bibliography: Some(RichBibliography {
            style: "APA".to_string(),
            sources: vec![RichSource {
                tag: "Kim2026".to_string(),
                source_type: "Book".to_string(),
                authors: vec![RichPerson {
                    last: "김".to_string(),
                    first: "철수".to_string(),
                    middle: String::new(),
                }],
                corporate: None,
                fields: vec![
                    ("Title".to_string(), "문서 엔진 설계".to_string()),
                    ("Year".to_string(), "2026".to_string()),
                    ("Publisher".to_string(), "한국출판".to_string()),
                ],
            }],
        }),
        blocks: vec![
            RichBlock::Paragraph(Box::new(RichParagraph {
                runs: vec![
                    RichRun::plain("본문 인용 "),
                    RichRun {
                        text: "(김철수, 2026)".to_string(),
                        field_code: Some("CITATION Kim2026 \\l 1042".to_string()),
                        ..RichRun::default()
                    },
                ],
                ..RichParagraph::default()
            })),
            RichBlock::Paragraph(Box::new(RichParagraph {
                toc: Some(RichToc::Entry(1)),
                toc_source: Some(Box::new(RichTocSource::Bibliography { switches: None })),
                runs: vec![RichRun::plain("김철수. (2026). 문서 엔진 설계.")],
                ..RichParagraph::default()
            })),
        ],
        ..RichDocument::default()
    };
    let docx_bytes =
        UniversalFormatConverter::encode_rich(&doc, DocumentFormat::Docx, None).expect("docx");
    let catalog = parse_docx_bibliography(&docx_bytes)
        .expect("parse bibliography")
        .expect("catalog present");
    assert_eq!(catalog.sources.len(), 1);
    assert_eq!(catalog.sources[0].tag, "Kim2026");

    let (updated_bytes, updated_count) =
        update_docx_bibliography_fields(&docx_bytes, None).expect("update bibliography fields");
    assert!(updated_count >= 1, "expected at least one updated field");
    assert!(updated_bytes.starts_with(b"PK"));

    // Tabular mail-merge via doc_engine.
    doc.blocks = vec![RichBlock::Paragraph(Box::new(RichParagraph {
        runs: vec![
            RichRun::plain("수신: "),
            RichRun {
                text: "«Name»".to_string(),
                field_code: Some("MERGEFIELD Name".to_string()),
                ..RichRun::default()
            },
            RichRun::plain(" 님"),
        ],
        ..RichParagraph::default()
    }))];
    let template_bytes =
        UniversalFormatConverter::encode_rich(&doc, DocumentFormat::Docx, None).expect("template");
    let rows = vec![
        BTreeMap::from([("Name".to_string(), "홍길동".to_string())]),
        BTreeMap::from([("Name".to_string(), "이순신".to_string())]),
    ];
    let merged = execute_docx_mail_merge(&template_bytes, &rows, 100).expect("mail merge");
    assert_eq!(merged.records_emitted, 2);
    assert_eq!(merged.per_record_documents.len(), 2);
    let first_text = merged.per_record_documents[0].plain_text();
    let second_text = merged.per_record_documents[1].plain_text();
    assert!(first_text.contains("홍길동"), "{first_text}");
    assert!(second_text.contains("이순신"), "{second_text}");
}

#[test]
fn adversarial_pd262_zip_entry_flood_bomb_traversal_case_dup_and_xxe_fail_closed() {
    let expect_err = |res: Result<_, ConsorsOfficeError>, ctx: &str| -> ConsorsOfficeError {
        match res {
            Ok(_) => panic!("{ctx}: expected Err, got Ok"),
            Err(e) => e,
        }
    };

    // 1. Entry flood (> 4,096 entries)
    let names: Vec<String> = (0..=PD262_MAX_ENTRIES)
        .map(|i| format!("word/part_{i}.xml"))
        .collect();
    let flood_entries: Vec<(&str, &[u8], bool)> = names
        .iter()
        .map(|n| (n.as_str(), b"<a/>".as_slice(), false))
        .collect();
    let flood_zip = raw_zip_with_entries(&flood_entries);
    let err = expect_err(
        open_docx_checked(&flood_zip),
        "entry flood must fail closed",
    );
    assert!(
        matches!(
            err,
            ConsorsOfficeError::ResourceBudgetExceeded(_)
                | ConsorsOfficeError::SecurityViolation(_)
        ),
        "unexpected flood error: {err:?}"
    );

    // 2. Compression ratio > 100:1 bomb
    let zeros = vec![b'A'; 1024 * 1024];
    let bomb_zip = raw_zip_with_entries(&[
        (
            "[Content_Types].xml",
            br#"<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>"#,
            false,
        ),
        ("word/document.xml", &zeros, true),
    ]);
    let err = expect_err(
        open_docx_checked(&bomb_zip),
        "ratio >100:1 must fail closed",
    );
    assert!(
        matches!(
            err,
            ConsorsOfficeError::DecompressionBombDetected { .. }
                | ConsorsOfficeError::ResourceBudgetExceeded(_)
        ),
        "unexpected bomb error: {err:?}"
    );

    // 3. Zip-Slip path traversal
    let slip_zip = raw_zip_with_entries(&[("../evil.xml", b"<w:document/>", false)]);
    let err = expect_err(
        open_docx_checked(&slip_zip),
        "path traversal must fail closed",
    );
    assert!(
        matches!(err, ConsorsOfficeError::SecurityViolation(_)),
        "unexpected slip error: {err:?}"
    );

    // 4. ASCII case-insensitive duplicate part name
    let dup_zip = raw_zip_with_entries(&[
        (
            "[Content_Types].xml",
            br#"<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>"#,
            false,
        ),
        ("word/document.xml", b"<w:document/>", false),
        ("word/Document.xml", b"<w:document/>", false),
    ]);
    let err = expect_err(
        open_docx_checked(&dup_zip),
        "case-insensitive duplicate must fail closed",
    );
    assert!(
        matches!(
            err,
            ConsorsOfficeError::SecurityViolation(_) | ConsorsOfficeError::CorruptedContainer(_)
        ),
        "unexpected dup error: {err:?}"
    );

    // 5. DTD / XXE rejection
    let xxe_doc = br#"<?xml version="1.0"?><!DOCTYPE foo [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>&xxe;</w:t></w:r></w:p></w:body></w:document>"#;
    let xxe_zip = ZipArchiveCodec::pack_compressed(&[
        (
            "[Content_Types].xml".to_string(),
            br#"<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/></Types>"#.to_vec(),
        ),
        (
            "_rels/.rels".to_string(),
            br#"<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>"#.to_vec(),
        ),
        ("word/document.xml".to_string(), xxe_doc.to_vec()),
    ])
    .expect("pack xxe zip");
    let err = expect_err(open_docx_checked(&xxe_zip), "DTD/XXE must fail closed");
    assert!(
        matches!(err, ConsorsOfficeError::XxeOrExternalEntityDetected),
        "expected XxeOrExternalEntityDetected, got {err:?}"
    );
}

#[test]
fn adversarial_cfb_cross_stream_fat_sector_sharing_fails_closed_in_korean() {
    // Minimal 512-byte-sector OLE2 CFB container where two streams ("WordDocument" and "1Table")
    // point to the exact same FAT sector 2 (cross-stream sector aliasing bomb).
    const SECTOR: usize = 512;
    const ENDOFCHAIN: u32 = 0xFFFF_FFFE;
    const FREESECT: u32 = 0xFFFF_FFFF;
    const FATSECT: u32 = 0xFFFF_FFFD;

    // Header (512B) + Sector 0 (FAT) + Sector 1 (Directory) + Sector 2 (shared stream payload)
    let mut cfb = vec![0u8; SECTOR * 4];
    cfb[0..8].copy_from_slice(&[0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1]);
    cfb[24..26].copy_from_slice(&0x003Eu16.to_le_bytes()); // minor version
    cfb[26..28].copy_from_slice(&0x0003u16.to_le_bytes()); // major version 3 (512B sectors)
    cfb[28..30].copy_from_slice(&0xFFFEu16.to_le_bytes()); // little-endian BOM
    cfb[30..32].copy_from_slice(&9u16.to_le_bytes()); // sector shift 2^9 = 512
    cfb[32..34].copy_from_slice(&6u16.to_le_bytes()); // mini sector shift 2^6 = 64
    cfb[44..48].copy_from_slice(&1u32.to_le_bytes()); // num FAT sectors = 1
    cfb[48..52].copy_from_slice(&1u32.to_le_bytes()); // first directory sector = 1
    cfb[56..60].copy_from_slice(&0u32.to_le_bytes()); // mini stream cutoff = 0 (use FAT for all)
    cfb[60..64].copy_from_slice(&ENDOFCHAIN.to_le_bytes()); // first MiniFAT sector = none
    cfb[68..72].copy_from_slice(&ENDOFCHAIN.to_le_bytes()); // first DIFAT sector = none
                                                            // DIFAT[0] = sector 0 (FAT), rest FREESECT
    cfb[76..80].copy_from_slice(&0u32.to_le_bytes());
    for i in 1..109 {
        let off = 76 + i * 4;
        cfb[off..off + 4].copy_from_slice(&FREESECT.to_le_bytes());
    }

    // Sector 0 (FAT): [FATSECT, ENDOFCHAIN (dir), ENDOFCHAIN (shared data), FREESECT...]
    let fat_off = SECTOR;
    for i in 0..128 {
        let val = match i {
            0 => FATSECT,
            1 | 2 => ENDOFCHAIN,
            _ => FREESECT,
        };
        cfb[fat_off + i * 4..fat_off + (i + 1) * 4].copy_from_slice(&val.to_le_bytes());
    }

    // Helper to write a 128-byte CFB directory entry at Sector 1
    let write_dir = |buf: &mut [u8],
                     slot: usize,
                     name: &str,
                     obj_type: u8,
                     left: u32,
                     right: u32,
                     child: u32,
                     start_sec: u32,
                     size: u32| {
        let base = SECTOR * 2 + slot * 128;
        let utf16: Vec<u16> = name.encode_utf16().chain(std::iter::once(0)).collect();
        for (idx, u) in utf16.iter().enumerate() {
            buf[base + idx * 2..base + idx * 2 + 2].copy_from_slice(&u.to_le_bytes());
        }
        let name_bytes = (utf16.len() * 2) as u16;
        buf[base + 64..base + 66].copy_from_slice(&name_bytes.to_le_bytes());
        buf[base + 66] = obj_type;
        buf[base + 67] = 1; // black node
        buf[base + 68..base + 72].copy_from_slice(&left.to_le_bytes());
        buf[base + 72..base + 76].copy_from_slice(&right.to_le_bytes());
        buf[base + 76..base + 80].copy_from_slice(&child.to_le_bytes());
        buf[base + 116..base + 120].copy_from_slice(&start_sec.to_le_bytes());
        buf[base + 120..base + 124].copy_from_slice(&size.to_le_bytes());
    };
    write_dir(
        &mut cfb,
        0,
        "Root Entry",
        5,
        FREESECT,
        FREESECT,
        1,
        ENDOFCHAIN,
        0,
    );
    // Both streams claim start_sec = 2, size = 512!
    write_dir(
        &mut cfb,
        1,
        "WordDocument",
        2,
        FREESECT,
        2,
        FREESECT,
        2,
        512,
    );
    write_dir(
        &mut cfb, 2, "1Table", 2, FREESECT, FREESECT, FREESECT, 2, 512,
    );

    let err = UniversalFormatConverter::decode_rich(&cfb, Some("aliased.doc"))
        .expect_err("cross-stream FAT sector sharing must fail closed");
    assert!(
        matches!(err, ConsorsOfficeError::SecurityViolation(_)),
        "expected SecurityViolation for CFB cross-stream sector sharing, got: {err:?}"
    );
    let msg = err.to_string();
    assert!(
        msg.chars().any(|c| ('\u{AC00}'..='\u{D7A3}').contains(&c)),
        "error message must be neutral Korean: {msg}"
    );
}

fn synthetic_eodc_word_stream(flags: u16) -> Vec<u8> {
    let mut word = vec![0u8; 0x0200];
    // wIdent = 0xA5EC, nFib = 0x00C1
    word[0..2].copy_from_slice(&0xA5ECu16.to_le_bytes());
    word[2..4].copy_from_slice(&0x00C1u16.to_le_bytes());
    word[10..12].copy_from_slice(&flags.to_le_bytes());
    let fc_mac = word.len() as u32;
    word[28..32].copy_from_slice(&fc_mac.to_le_bytes());
    // Valid EODC trailer: magic + 4 empty UTF-16 strings + page_num + 0 paras + 0 tables
    word.extend_from_slice(&0x454F_4443u32.to_le_bytes());
    for _ in 0..4 {
        word.extend_from_slice(&0u32.to_le_bytes());
    }
    word.push(0); // page_num flag
    word.extend_from_slice(&0u32.to_le_bytes()); // para_count
    word.extend_from_slice(&0u32.to_le_bytes()); // table_count
    word
}

#[test]
fn encrypted_doc_with_eodc_trailer_is_rejected_not_bypassed() {
    let word = synthetic_eodc_word_stream(0x0100 | 0x0200);
    let cfb = Ole2ContainerCodec::pack(&[
        ("WordDocument".to_string(), word),
        ("1Table".to_string(), vec![0u8; 64]),
    ])
    .expect("pack encrypted doc");
    let err = unpack_doc_flat(&cfb).expect_err("encrypted .doc with EODC trailer must fail closed");
    assert!(
        matches!(
            err,
            ConsorsOfficeError::EncryptedDocumentUnsupported(DocumentFormat::Doc)
        ),
        "expected EncryptedDocumentUnsupported(Doc), got: {err:?}"
    );
}

#[test]
fn doc_with_f_which_tbl_stm_zero_checks_0table_piece_budget() {
    let mut word = vec![0u8; 0x0200];
    word[0..2].copy_from_slice(&0xA5ECu16.to_le_bytes());
    word[2..4].copy_from_slice(&0x00C1u16.to_le_bytes());
    // flags = 0x0000: fEncrypted = 0, fWhichTblStm = 0 -> selects 0Table (NOT 1Table!)
    word[10..12].copy_from_slice(&0u16.to_le_bytes());
    // Build a CLX PlcPcd with 1 piece spanning 40_000_000 chars (~80 MiB UTF-16 > 64 MiB cap)
    let mut clx = Vec::new();
    clx.push(0x02); // Pcdt
    let lcb_plc = 4u32 * 2 + 8; // 2 CPs + 1 PCD = 16 bytes
    clx.extend_from_slice(&lcb_plc.to_le_bytes());
    clx.extend_from_slice(&0u32.to_le_bytes()); // cp[0] = 0
    clx.extend_from_slice(&40_000_000u32.to_le_bytes()); // cp[1] = 40M chars
    clx.extend_from_slice(&[0u8; 8]); // 1 PCD (fc uncompressed = 0)
    word[0x01A2..0x01A6].copy_from_slice(&0u32.to_le_bytes());
    word[0x01A6..0x01AA].copy_from_slice(&(clx.len() as u32).to_le_bytes());

    let cfb = Ole2ContainerCodec::pack(&[
        ("WordDocument".to_string(), word),
        ("0Table".to_string(), clx),
        // Benign decoy 1Table stream must NOT be chosen when fWhichTblStm == 0.
        ("1Table".to_string(), vec![0u8; 32]),
    ])
    .expect("pack doc with 0Table bomb");

    let err = unpack_doc_flat(&cfb).expect_err("0Table piece fanout bomb must fail closed");
    assert!(
        matches!(err, ConsorsOfficeError::ResourceBudgetExceeded(_)),
        "expected ResourceBudgetExceeded from 0Table, got: {err:?}"
    );
}

#[test]
fn encrypted_docx_is_rejected_by_open_docx_checked_and_export_docx_to_pdf() {
    let docx =
        UniversalFormatConverter::encode_rich(&sample_korean_doc(), DocumentFormat::Docx, None)
            .expect("encode docx");
    let encrypted = encrypt_ooxml_agile(&docx, "secret-pw").expect("encrypt docx");

    let err_open = open_docx_checked(&encrypted)
        .expect_err("open_docx_checked must reject OLE2-encrypted docx");
    assert!(
        matches!(
            err_open,
            ConsorsOfficeError::EncryptedDocumentUnsupported(DocumentFormat::Docx)
        ),
        "unexpected open_docx_checked err: {err_open:?}"
    );

    let err_pdf = export_docx_to_pdf(&encrypted, None, &PdfWriteOptions::default(), None, None)
        .expect_err("export_docx_to_pdf must reject OLE2-encrypted docx");
    assert!(
        matches!(
            err_pdf,
            ConsorsOfficeError::EncryptedDocumentUnsupported(DocumentFormat::Docx)
        ),
        "unexpected export_docx_to_pdf err: {err_pdf:?}"
    );
}

#[test]
fn export_document_bytes_to_pdf_rejects_encrypted_and_bomb_odt_and_encrypted_doc() {
    // 1. Encrypted ODT
    let enc_manifest = concat!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\"?>",
        "<manifest:manifest xmlns:manifest=\"urn:oasis:names:tc:opendocument:xmlns:manifest:1.0\">",
        "<manifest:file-entry manifest:full-path=\"content.xml\" manifest:media-type=\"text/xml\">",
        "<manifest:encryption-data manifest:checksum-type=\"SHA256\"/>",
        "</manifest:file-entry></manifest:manifest>"
    );
    let enc_odt = raw_zip_with_entries(&[
        ("mimetype", b"application/vnd.oasis.opendocument.text", false),
        ("META-INF/manifest.xml", enc_manifest.as_bytes(), true),
        (
            "content.xml",
            b"<office:document-content xmlns:office=\"urn:oasis:names:tc:opendocument:xmlns:office:1.0\"/>",
            true,
        ),
    ]);
    let err_enc_odt = export_document_bytes_to_pdf(
        &enc_odt,
        DocumentFormat::Odt,
        None,
        &PdfWriteOptions::default(),
        None,
        None,
    )
    .expect_err("encrypted ODT PDF export must fail closed");
    assert!(
        matches!(
            err_enc_odt,
            ConsorsOfficeError::EncryptedDocumentUnsupported(DocumentFormat::Odt)
        ),
        "unexpected encrypted ODT err: {err_enc_odt:?}"
    );

    // 2. Cell-repeat bomb ODT
    let bomb_content = concat!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\"?>",
        "<office:document-content xmlns:office=\"urn:oasis:names:tc:opendocument:xmlns:office:1.0\" ",
        "xmlns:table=\"urn:oasis:names:tc:opendocument:xmlns:table:1.0\" ",
        "xmlns:text=\"urn:oasis:names:tc:opendocument:xmlns:text:1.0\">",
        "<office:body><office:text><table:table><table:table-row>",
        "<table:table-cell table:number-columns-repeated=\"50000\"><text:p>x</text:p></table:table-cell>",
        "</table:table-row></table:table></office:text></office:body></office:document-content>"
    );
    let bomb_odt = raw_zip_with_entries(&[
        (
            "mimetype",
            b"application/vnd.oasis.opendocument.text",
            false,
        ),
        ("content.xml", bomb_content.as_bytes(), true),
    ]);
    let err_bomb_odt = export_document_bytes_to_pdf(
        &bomb_odt,
        DocumentFormat::Odt,
        None,
        &PdfWriteOptions::default(),
        None,
        None,
    )
    .expect_err("ODT cell-repeat bomb PDF export must fail closed");
    assert!(
        matches!(err_bomb_odt, ConsorsOfficeError::ResourceBudgetExceeded(_)),
        "unexpected bomb ODT err: {err_bomb_odt:?}"
    );

    // 3. Encrypted DOC
    let enc_doc = Ole2ContainerCodec::pack(&[(
        "WordDocument".to_string(),
        synthetic_eodc_word_stream(0x0100 | 0x0200),
    )])
    .expect("pack encrypted doc");
    let err_enc_doc = export_document_bytes_to_pdf(
        &enc_doc,
        DocumentFormat::Doc,
        None,
        &PdfWriteOptions::default(),
        None,
        None,
    )
    .expect_err("encrypted DOC PDF export must fail closed");
    assert!(
        matches!(
            err_enc_doc,
            ConsorsOfficeError::EncryptedDocumentUnsupported(DocumentFormat::Doc)
        ),
        "unexpected encrypted DOC err: {err_enc_doc:?}"
    );
}

#[test]
fn odt_utf16_manifest_encryption_comment_skipping_and_single_quoted_nested_cell_budget() {
    let base_content = concat!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\"?>",
        "<office:document-content xmlns:office=\"urn:oasis:names:tc:opendocument:xmlns:office:1.0\" ",
        "xmlns:text=\"urn:oasis:names:tc:opendocument:xmlns:text:1.0\">",
        "<office:body><office:text><text:p>정상 본문</text:p></office:text></office:body></office:document-content>"
    );

    // (a) UTF-16LE BOM manifest.xml with real <manifest:encryption-data/> must be detected.
    let manifest_xml = concat!(
        "<?xml version=\"1.0\" encoding=\"UTF-16\"?>",
        "<manifest:manifest xmlns:manifest=\"urn:oasis:names:tc:opendocument:xmlns:manifest:1.0\">",
        "<manifest:file-entry manifest:full-path=\"content.xml\" manifest:media-type=\"text/xml\">",
        "<manifest:encryption-data manifest:checksum-type=\"SHA256\"/>",
        "</manifest:file-entry></manifest:manifest>"
    );
    let mut utf16_manifest = vec![0xFFu8, 0xFEu8];
    for u in manifest_xml.encode_utf16() {
        utf16_manifest.extend_from_slice(&u.to_le_bytes());
    }
    let utf16_odt = raw_zip_with_entries(&[
        (
            "mimetype",
            b"application/vnd.oasis.opendocument.text",
            false,
        ),
        ("META-INF/manifest.xml", &utf16_manifest, true),
        ("content.xml", base_content.as_bytes(), true),
    ]);
    let err_utf16 = UniversalFormatConverter::decode_rich(&utf16_odt, Some("utf16.odt"))
        .expect_err("UTF-16LE encrypted manifest must fail closed");
    assert!(
        matches!(
            err_utf16,
            ConsorsOfficeError::EncryptedDocumentUnsupported(DocumentFormat::Odt)
        ),
        "unexpected UTF-16 manifest err: {err_utf16:?}"
    );

    // (b) XML comment containing encryption-data must NOT trigger a false positive.
    let comment_manifest = concat!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\"?>",
        "<manifest:manifest xmlns:manifest=\"urn:oasis:names:tc:opendocument:xmlns:manifest:1.0\">",
        "<!-- <manifest:encryption-data/> -->",
        "<manifest:file-entry manifest:full-path=\"content.xml\" manifest:media-type=\"text/xml\"/>",
        "</manifest:manifest>"
    );
    let benign_odt = raw_zip_with_entries(&[
        (
            "mimetype",
            b"application/vnd.oasis.opendocument.text",
            false,
        ),
        ("META-INF/manifest.xml", comment_manifest.as_bytes(), true),
        ("content.xml", base_content.as_bytes(), true),
    ]);
    let ok = UniversalFormatConverter::decode_rich(&benign_odt, Some("comment.odt"))
        .expect("commented encryption-data must not trigger false positive");
    assert!(matches!(ok.content, DecodedContent::Document(_)));

    // (c) Single-quoted table:number-columns-repeated with nested <table:table-cell> bomb.
    let nested_bomb = concat!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\"?>",
        "<office:document-content xmlns:office=\"urn:oasis:names:tc:opendocument:xmlns:office:1.0\" ",
        "xmlns:table=\"urn:oasis:names:tc:opendocument:xmlns:table:1.0\" ",
        "xmlns:text=\"urn:oasis:names:tc:opendocument:xmlns:text:1.0\">",
        "<office:body><office:text><table:table><table:table-row>",
        "<table:table-cell table:number-columns-repeated='50000'>",
        "<table:table><table:table-row><table:table-cell><text:p>inner</text:p></table:table-cell></table:table-row></table:table>",
        "<text:p>outer</text:p></table:table-cell>",
        "</table:table-row></table:table></office:text></office:body></office:document-content>"
    );
    let nested_odt = raw_zip_with_entries(&[
        (
            "mimetype",
            b"application/vnd.oasis.opendocument.text",
            false,
        ),
        ("content.xml", nested_bomb.as_bytes(), true),
    ]);
    let err_nested = export_document_bytes_to_pdf(
        &nested_odt,
        DocumentFormat::Odt,
        None,
        &PdfWriteOptions::default(),
        None,
        None,
    )
    .expect_err("single-quoted nested cell-repeat bomb must fail closed");
    assert!(
        matches!(err_nested, ConsorsOfficeError::ResourceBudgetExceeded(_)),
        "unexpected single-quoted nested cell err: {err_nested:?}"
    );
}

#[test]
fn docx_structural_xml_budgets_ignore_comments_and_reject_non_utf8_parts() {
    let base =
        UniversalFormatConverter::encode_rich(&sample_korean_doc(), DocumentFormat::Docx, None)
            .expect("encode docx");
    let entries = ZipArchiveCodec::unpack(&base, &Default::default()).expect("unpack docx");

    // (a) Comment containing 100 fake <w:sdt> tags must NOT trigger nesting rejection.
    let fake_sdt = "<w:sdt>".repeat(100);
    let commented_entries: Vec<(String, Vec<u8>)> = entries
        .iter()
        .map(|e| {
            if e.path == "word/document.xml" {
                let xml = String::from_utf8(e.data.clone()).expect("utf8");
                let injected = xml.replace("<w:body>", &format!("<w:body><!-- {fake_sdt} -->"));
                (e.path.clone(), injected.into_bytes())
            } else {
                (e.path.clone(), e.data.clone())
            }
        })
        .collect();
    let commented_docx = ZipArchiveCodec::pack_compressed(&commented_entries).expect("pack");
    assert!(
        open_docx_checked(&commented_docx).is_ok(),
        "XML comment containing <w:sdt> must not falsely trigger nesting cap"
    );

    // (b) 40 real nested <w:sdt> elements must fail closed with ResourceBudgetExceeded.
    let real_sdt = format!(
        "{}<w:p/>{}",
        "<w:sdt><w:sdtContent>".repeat(40),
        "</w:sdtContent></w:sdt>".repeat(40)
    );
    let deep_entries: Vec<(String, Vec<u8>)> = entries
        .iter()
        .map(|e| {
            if e.path == "word/document.xml" {
                let xml = String::from_utf8(e.data.clone()).expect("utf8");
                let injected = xml.replace("<w:body>", &format!("<w:body>{real_sdt}"));
                (e.path.clone(), injected.into_bytes())
            } else {
                (e.path.clone(), e.data.clone())
            }
        })
        .collect();
    let deep_docx = ZipArchiveCodec::pack_compressed(&deep_entries).expect("pack");
    let err_deep =
        open_docx_checked(&deep_docx).expect_err("deep <w:sdt> nesting must fail closed");
    assert!(
        matches!(err_deep, ConsorsOfficeError::ResourceBudgetExceeded(_)),
        "expected ResourceBudgetExceeded for deep <w:sdt>, got: {err_deep:?}"
    );

    // (c) Non-UTF-8 bytes in word/document.xml must fail closed.
    let bad_utf8_entries: Vec<(String, Vec<u8>)> = entries
        .iter()
        .map(|e| {
            if e.path == "word/document.xml" {
                (e.path.clone(), vec![0xFF, 0xFE, 0xFD, 0x80])
            } else {
                (e.path.clone(), e.data.clone())
            }
        })
        .collect();
    let bad_utf8_docx = ZipArchiveCodec::pack_compressed(&bad_utf8_entries).expect("pack");
    assert!(
        open_docx_checked(&bad_utf8_docx).is_err(),
        "non-UTF-8 XML part must fail closed"
    );
}

#[test]
fn pdf_export_respects_print_background_false_and_rotation_preserves_streams() {
    let mut doc = sample_korean_doc();
    doc.page_frame.page_color = Some(0xFF0000);

    let opts_no_bg = PdfWriteOptions {
        print_background: false,
        ..PdfWriteOptions::default()
    };
    let pdf_no_bg = export_rich_to_pdf(&doc, &opts_no_bg, None, None).expect("pdf no bg");
    let text_no_bg = String::from_utf8_lossy(&pdf_no_bg);
    assert!(
        !text_no_bg.contains("1 0 0 rg") && !text_no_bg.contains("1.0000 0.0000 0.0000 rg"),
        "print_background=false must not paint red page background"
    );

    let opts_bg_rot = PdfWriteOptions {
        print_background: true,
        rotation_degrees: 90,
        ..PdfWriteOptions::default()
    };
    let pdf_bg_rot = export_rich_to_pdf(&doc, &opts_bg_rot, None, None).expect("pdf bg+rot");
    let text_bg_rot = String::from_utf8_lossy(&pdf_bg_rot);
    assert!(
        text_bg_rot.contains("/Rotate 90"),
        "page_rotation_degrees=90 must inject /Rotate 90"
    );
    let parsed = PdfSerializer::parse(&pdf_bg_rot).expect("rotated PDF must remain valid PDF");
    assert!(!parsed.pages.is_empty(), "rotated PDF must have pages");
}

#[test]
fn auxiliary_xml_parts_enforce_pd262_depth_and_table_nesting_budgets() {
    let base_docx =
        UniversalFormatConverter::encode_rich(&sample_korean_doc(), DocumentFormat::Docx, None)
            .expect("encode docx");
    let entries = ZipArchiveCodec::unpack(&base_docx, &Default::default()).expect("unpack");

    // (a) 25-deep nested <w:tbl> inside an auxiliary header part (word/header1.xml) must fail
    // closed with ResourceBudgetExceeded instead of being silently swallowed.
    let mut nested_tbl = String::from(
        r#"<?xml version="1.0" encoding="UTF-8"?><w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">"#,
    );
    for _ in 0..25 {
        nested_tbl.push_str("<w:tbl><w:tr><w:tc>");
    }
    nested_tbl.push_str("<w:p><w:r><w:t>deep</w:t></w:r></w:p>");
    for _ in 0..25 {
        nested_tbl.push_str("</w:tc></w:tr></w:tbl>");
    }
    nested_tbl.push_str("</w:hdr>");

    let mut hdr_entries: Vec<(String, Vec<u8>)> = entries
        .iter()
        .map(|e| {
            if e.path == "word/_rels/document.xml.rels" {
                let xml = String::from_utf8(e.data.clone()).expect("utf8");
                let rel = r#"<Relationship Id="rIdHdrBomb" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="header1.xml"/>"#;
                let injected = xml.replace("</Relationships>", &format!("{rel}</Relationships>"));
                (e.path.clone(), injected.into_bytes())
            } else {
                (e.path.clone(), e.data.clone())
            }
        })
        .collect();
    hdr_entries.push(("word/header1.xml".to_string(), nested_tbl.into_bytes()));
    let hdr_bomb_docx = ZipArchiveCodec::pack_compressed(&hdr_entries).expect("pack");
    let err_hdr = open_docx_checked(&hdr_bomb_docx)
        .expect_err("25-deep nested <w:tbl> in word/header1.xml must fail closed");
    assert!(
        matches!(err_hdr, ConsorsOfficeError::ResourceBudgetExceeded(_)),
        "expected ResourceBudgetExceeded for header nested tables, got: {err_hdr:?}"
    );

    // (b) >256-deep nested XML inside word/styles.xml must fail closed with ResourceBudgetExceeded.
    let mut deep_styles = String::from(
        r#"<?xml version="1.0" encoding="UTF-8"?><w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">"#,
    );
    for _ in 0..270 {
        deep_styles.push_str("<w:x>");
    }
    for _ in 0..270 {
        deep_styles.push_str("</w:x>");
    }
    deep_styles.push_str("</w:styles>");

    let mut style_replaced = false;
    let mut style_entries: Vec<(String, Vec<u8>)> = entries
        .iter()
        .map(|e| {
            if e.path == "word/styles.xml" {
                style_replaced = true;
                (e.path.clone(), deep_styles.clone().into_bytes())
            } else {
                (e.path.clone(), e.data.clone())
            }
        })
        .collect();
    if !style_replaced {
        style_entries.push(("word/styles.xml".to_string(), deep_styles.into_bytes()));
    }
    let style_bomb_docx = ZipArchiveCodec::pack_compressed(&style_entries).expect("pack");
    let err_styles = open_docx_checked(&style_bomb_docx)
        .expect_err("deep XML nesting in word/styles.xml must fail closed");
    assert!(
        matches!(err_styles, ConsorsOfficeError::ResourceBudgetExceeded(_)),
        "expected ResourceBudgetExceeded for styles deep XML, got: {err_styles:?}"
    );
}
