//! Integration and adversarial security tests for the `docx4`-backed DOC engine (`doc_engine`,
//! PD-956): `.docx`/`.odt`/`.rtf`/`.doc` round-trips, encrypted `.docx` password protection via
//! `ooxml_crypto`, direct PDF 1.7 export with Korean text (zero HWPX/`rhwp` detour), isolated
//! `BundledFontDb` (`SharedFontDb`), `b:Sources` bibliography/citation updates, tabular mail-merge,
//! and PD-262 Fail-Closed adversarial container tests.

use std::collections::BTreeMap;

use consorsoffice_formats::doc_engine::{
    build_isolated_font_registry, execute_docx_mail_merge, export_document_bytes_to_pdf,
    export_rich_to_pdf, open_docx_checked, parse_docx_bibliography,
    update_docx_bibliography_fields, BundledFontDb, PD262_MAX_ENTRIES,
};
use consorsoffice_formats::embedded_thumbnail::is_password_protected;
use consorsoffice_formats::ooxml_crypto::encrypt_ooxml_agile;
use consorsoffice_formats::rich_bibliography::{RichBibliography, RichPerson, RichSource};
use consorsoffice_formats::{
    ConsorsOfficeError, DecodedContent, DocumentFormat, PdfWriteOptions, RichBlock, RichDocument,
    RichParagraph, RichRun, RichToc, RichTocSource, UniversalFormatConverter, ZipArchiveCodec,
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
    let parts: Vec<(String, Vec<u8>, bool)> = entries
        .iter()
        .map(|&(name, data, deflate)| (name.to_string(), data.to_vec(), deflate))
        .collect();
    docx4_opc::build_zip_from_named_parts(&parts)
}

#[test]
fn docx_odt_rtf_and_doc_round_trip_through_docx4_engine() {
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
    .expect("correct password must decrypt and decode via docx4");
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

    // Export directly from RichDocument via docx4-layout + docx4-pdf (no HWPX/rhwp detour).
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
fn bibliography_sources_and_tabular_mail_merge_execute_through_docx4() {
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

    // Tabular mail-merge via docx4.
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
        matches!(
            err,
            ConsorsOfficeError::SecurityViolation(_) | ConsorsOfficeError::CorruptedContainer(_)
        ),
        "unexpected CFB error: {err:?}"
    );
    let msg = err.to_string();
    assert!(
        msg.chars().any(|c| ('\u{AC00}'..='\u{D7A3}').contains(&c)),
        "error message must be neutral Korean: {msg}"
    );
}
