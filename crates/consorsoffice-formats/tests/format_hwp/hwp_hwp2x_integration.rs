//! Dedicated Stage 5A integration tests verifying `hwp2x` v0.5.2 integration across
//! HWP 5.0 / HWPX read-write round-trips, encrypted document Fail-Closed handling,
//! PD-262 hostile budget rejection, and SVG/PNG/PDF 1.7 rendering.

use consorsoffice_formats::hwp_engine::render::MAX_HWP_PNG_PIXELS;
use consorsoffice_formats::hwp_engine::{
    extract_embedded_thumbnail, infer_hwp_format, is_hwp_encrypted, layout_hwp_bytes,
    parse_hwp_bytes, parse_hwp_bytes_with_limits, parse_hwp_bytes_with_password,
    pd262_parse_limits, render_hwp_first_page_png, render_hwp_page_svg, render_hwp_to_pdf_default,
    render_hwp_to_pngs, render_hwp_to_svgs, serialize_document_to_hwp5,
    serialize_document_to_hwp5_distribution, serialize_document_to_hwpx,
    serialize_hwp5_encrypted_bytes, serialize_hwpx_encrypted_bytes, verify_hwp_bytes, Hwp5Codec,
    Hwp5DocumentPayload, Hwp5ParagraphRecord, HwpxCodec, HwpxPayload, MAX_HWP_ENTRIES,
    MAX_HWP_ENTRY_BYTES, MAX_HWP_INPUT_BYTES, MAX_HWP_TOTAL_UNCOMPRESSED_BYTES, MAX_HWP_XML_DEPTH,
};
use consorsoffice_formats::hwp_engine::{Document, EncryptOptions, RenderProfile};
use consorsoffice_formats::{
    deflate, ConsorsOfficeError, DocumentFormat, Ole2ContainerCodec, Ole2SecurityGuard,
    ZipArchiveCodec, ZipSecurityPolicy,
};

fn collect_doc_text(doc: &Document) -> String {
    let mut out = String::new();
    for section in &doc.sections {
        for para in &section.paragraphs {
            for run in &para.runs {
                out.push_str(&run.text);
            }
            out.push('\n');
        }
    }
    out
}

#[test]
fn hwp2x_roundtrip_hwp5_and_hwpx_preserves_korean_text_and_structure() {
    let payload = Hwp5DocumentPayload {
        version: (5, 0, 5, 0),
        is_template: false,
        agency_name: "테스트기관".to_string(),
        document_number: "DOC-2026-001".to_string(),
        paragraphs: vec![
            Hwp5ParagraphRecord {
                text: "첫 번째 본문 문단입니다.".to_string(),
                style_name: "바탕글".to_string(),
                is_official_header: false,
            },
            Hwp5ParagraphRecord {
                text: "두 번째 문단: HWP 5.0 및 HWPX 왕복 시험".to_string(),
                style_name: "바탕글".to_string(),
                is_official_header: false,
            },
        ],
        table_cells: vec![
            vec!["항목".to_string(), "값".to_string()],
            vec!["엔진".to_string(), "hwp2x".to_string()],
        ],
    };

    let hwp5_bytes = Hwp5Codec::pack(&payload).expect("pack HWP 5.0 via hwp2x");
    assert_eq!(infer_hwp_format(&hwp5_bytes), DocumentFormat::Hwp);
    assert!(!is_hwp_encrypted(&hwp5_bytes));
    let decoded_hwp5 = Hwp5Codec::unpack(&hwp5_bytes).expect("unpack HWP 5.0 via hwp2x");
    assert!(
        decoded_hwp5
            .paragraphs
            .iter()
            .any(|p| p.text.contains("첫 번째 본문 문단입니다.")),
        "expected first paragraph in HWP 5.0 round-trip: {:?}",
        decoded_hwp5.paragraphs
    );
    assert_eq!(decoded_hwp5.table_cells.len(), 2);
    assert_eq!(decoded_hwp5.table_cells[1][1], "hwp2x");

    let hwpx_bytes = HwpxCodec::pack(&HwpxPayload {
        title: "HWPX 왕복 문서".to_string(),
        paragraphs: vec!["표준 KS X 6101 본문입니다.".to_string()],
        tables: vec![vec![vec!["열1".to_string(), "열2".to_string()]]],
        is_template: false,
        official_agency: None,
        approval_lines: Vec::new(),
    })
    .expect("pack HWPX");
    assert_eq!(infer_hwp_format(&hwpx_bytes), DocumentFormat::Hwpx);
    assert!(!is_hwp_encrypted(&hwpx_bytes));

    let doc_from_hwpx = parse_hwp_bytes(&hwpx_bytes).expect("parse HWPX via hwp2x");
    let reserialized_hwpx =
        serialize_document_to_hwpx(&doc_from_hwpx).expect("serialize HWPX via hwp2x");
    let reserialized_hwp5 =
        serialize_document_to_hwp5(&doc_from_hwpx).expect("serialize HWP5 via hwp2x");
    assert!(
        collect_doc_text(&parse_hwp_bytes(&reserialized_hwpx).expect("re-parse HWPX"))
            .contains("표준 KS X 6101 본문입니다.")
    );
    assert!(
        collect_doc_text(&parse_hwp_bytes(&reserialized_hwp5).expect("re-parse HWP5"))
            .contains("표준 KS X 6101 본문입니다.")
    );
}

#[test]
fn hwp2x_encrypted_hwp5_and_hwpx_fail_closed_without_password_and_decrypt_with_password() {
    let mut doc = Document::new_blank();
    doc.sections[0].paragraphs[0]
        .runs
        .push(consorsoffice_formats::hwp_engine::model::Run::text(
            0,
            "암호화 문서 본문 확인",
        ));

    let hwp5_enc = serialize_hwp5_encrypted_bytes(
        &doc,
        "secret-hwp5",
        &EncryptOptions::deterministic_test([0x11; 32]),
    )
    .expect("encrypt HWP 5.0");
    assert!(is_hwp_encrypted(&hwp5_enc));
    let err = parse_hwp_bytes(&hwp5_enc).expect_err("encrypted HWP 5.0 must fail closed");
    assert!(
        matches!(
            err,
            ConsorsOfficeError::EncryptedDocumentUnsupported(DocumentFormat::Hwp)
        ),
        "unexpected error for encrypted HWP 5.0: {err:?}"
    );
    assert!(err.to_string().contains("암호화되거나 배포 제한된"));
    assert!(
        parse_hwp_bytes_with_password(&hwp5_enc, Some("wrong-pw")).is_err(),
        "wrong password must fail closed"
    );
    let decrypted_hwp5 =
        parse_hwp_bytes_with_password(&hwp5_enc, Some("secret-hwp5")).expect("decrypt HWP 5.0");
    assert!(collect_doc_text(&decrypted_hwp5).contains("암호화 문서 본문 확인"));

    let hwpx_enc = serialize_hwpx_encrypted_bytes(
        &doc,
        "secret-hwpx",
        &EncryptOptions::deterministic_test([0x22; 32]),
    )
    .expect("encrypt HWPX");
    assert!(is_hwp_encrypted(&hwpx_enc));
    let err = parse_hwp_bytes(&hwpx_enc).expect_err("encrypted HWPX must fail closed");
    assert!(
        matches!(
            err,
            ConsorsOfficeError::EncryptedDocumentUnsupported(DocumentFormat::Hwpx)
        ),
        "unexpected error for encrypted HWPX: {err:?}"
    );
    assert!(err.to_string().contains("암호화되거나 배포 제한된"));
    let decrypted_hwpx =
        parse_hwp_bytes_with_password(&hwpx_enc, Some("secret-hwpx")).expect("decrypt HWPX");
    assert!(collect_doc_text(&decrypted_hwpx).contains("암호화 문서 본문 확인"));
}

#[test]
fn hwp2x_pd262_limits_reject_hostile_inputs_fail_closed() {
    let limits = pd262_parse_limits();
    assert_eq!(limits.max_input_bytes, MAX_HWP_INPUT_BYTES);
    assert_eq!(limits.max_entries, MAX_HWP_ENTRIES);
    assert_eq!(limits.max_entry_bytes, MAX_HWP_ENTRY_BYTES);
    assert_eq!(
        limits.max_total_uncompressed_bytes,
        MAX_HWP_TOTAL_UNCOMPRESSED_BYTES
    );
    assert_eq!(limits.max_xml_depth, MAX_HWP_XML_DEPTH);

    // 1. Oversized input rejected by input-byte cap.
    let doc = Document::sample_demo();
    let sample_hwpx = serialize_document_to_hwpx(&doc).expect("serialize sample HWPX");
    let tight_input = limits.clone().with_max_input_bytes(sample_hwpx.len() - 1);
    let err = parse_hwp_bytes_with_limits(&sample_hwpx, None, &tight_input)
        .expect_err("input exceeding max_input_bytes must fail closed");
    assert!(
        matches!(err, ConsorsOfficeError::ResourceBudgetExceeded(_)),
        "expected ResourceBudgetExceeded, got {err:?}"
    );

    // 2. Hostile XML nesting depth exceeding PD-262 max_xml_depth (256).
    let mut deep_xml = String::from(r#"<?xml version="1.0" encoding="UTF-8"?>"#);
    for _ in 0..300 {
        deep_xml.push_str("<a>");
    }
    deep_xml.push_str("payload");
    for _ in 0..300 {
        deep_xml.push_str("</a>");
    }
    let deep_hwpx = ZipArchiveCodec::pack(&[
        ("mimetype".to_string(), b"application/hwp+zip".to_vec()),
        ("Contents/section0.xml".to_string(), deep_xml.into_bytes()),
    ])
    .expect("pack deep XML HWPX");
    assert!(
        parse_hwp_bytes(&deep_hwpx).is_err(),
        "XML nesting > 256 must be rejected fail-closed"
    );

    // 3. Entry count exceeding tight limit.
    let tight_entries = limits.clone().with_max_entries(2);
    let err = parse_hwp_bytes_with_limits(&sample_hwpx, None, &tight_entries)
        .expect_err("archive exceeding max_entries must fail closed");
    assert!(
        matches!(
            err,
            ConsorsOfficeError::ResourceBudgetExceeded(_)
                | ConsorsOfficeError::SecurityViolation(_)
        ),
        "expected ResourceBudgetExceeded or SecurityViolation for entry limit, got {err:?}"
    );

    // 4. Path traversal entry rejected.
    let mut traversal_hwpx = ZipArchiveCodec::pack(&[
        ("mimetype".to_string(), b"application/hwp+zip".to_vec()),
        ("aa/escape.xml".to_string(), b"<evil/>".to_vec()),
    ])
    .expect("pack template zip");
    for window_idx in 0..traversal_hwpx.len().saturating_sub(12) {
        if &traversal_hwpx[window_idx..window_idx + 13] == b"aa/escape.xml" {
            traversal_hwpx[window_idx] = b'.';
            traversal_hwpx[window_idx + 1] = b'.';
        }
    }
    let err =
        parse_hwp_bytes(&traversal_hwpx).expect_err("path traversal ZIP entry must fail closed");
    assert!(
        matches!(err, ConsorsOfficeError::SecurityViolation(_)),
        "expected SecurityViolation for traversal entry, got {err:?}"
    );
}

#[test]
fn hwp2x_renders_svg_png_and_pdf_for_hwp5_and_hwpx() {
    let doc = Document::sample_demo();
    let hwp5_bytes = serialize_document_to_hwp5(&doc).expect("serialize sample HWP5");
    let hwpx_bytes = serialize_document_to_hwpx(&doc).expect("serialize sample HWPX");

    for bytes in [&hwp5_bytes, &hwpx_bytes] {
        let paint = layout_hwp_bytes(bytes, RenderProfile::Print).expect("layout via hwp2x");
        assert!(
            !paint.pages.is_empty(),
            "expected at least one laid-out page"
        );

        let svgs = render_hwp_to_svgs(bytes, RenderProfile::Print).expect("render SVGs");
        assert_eq!(svgs.len(), paint.pages.len());
        assert!(svgs[0].contains("<svg"), "expected SVG root element");

        let single_svg = render_hwp_page_svg(&paint, 0).expect("render single SVG page");
        assert!(single_svg.contains("<svg"));
        assert!(render_hwp_page_svg(&paint, paint.pages.len()).is_err());

        let pngs = render_hwp_to_pngs(bytes, 72.0).expect("render PNGs");
        assert_eq!(pngs.len(), paint.pages.len());
        assert!(pngs[0].starts_with(b"\x89PNG\r\n\x1a\n"));

        let first_png =
            render_hwp_first_page_png(bytes, 72.0, MAX_HWP_PNG_PIXELS).expect("render first PNG");
        assert!(first_png.starts_with(b"\x89PNG\r\n\x1a\n"));

        let pdf = render_hwp_to_pdf_default(bytes).expect("render PDF 1.7");
        assert!(pdf.starts_with(b"%PDF-1."), "expected PDF header");
        assert!(pdf.len() > 256, "expected non-empty PDF payload");
    }

    // Embedded preview extraction returns None cleanly on documents without PrvImage.
    assert!(extract_embedded_thumbnail(&hwpx_bytes).is_none());
}

#[test]
fn hwp2x_hwpx_zip_bomb_over_100x_ratio_rejected_before_inflate_on_layout_and_parse() {
    let payload = " ".repeat(2 * 1024 * 1024);
    let xml = format!(r#"<?xml version="1.0" encoding="UTF-8"?><hs:sec>{payload}</hs:sec>"#);
    let bomb = ZipArchiveCodec::pack_deflate(&[
        ("mimetype".to_string(), b"application/hwp+zip".to_vec()),
        ("Contents/section0.xml".to_string(), xml.into_bytes()),
    ])
    .expect("pack deflated zip bomb");
    assert!(
        bomb.len() < 16 * 1024,
        "bomb must compress > 100:1, actual packed size = {}",
        bomb.len()
    );

    let layout_err = layout_hwp_bytes(&bomb, RenderProfile::Print)
        .expect_err("layout_hwp_bytes must reject >100:1 ZIP bomb before inflate");
    assert!(
        matches!(
            layout_err,
            ConsorsOfficeError::DecompressionBombDetected { .. }
        ),
        "expected DecompressionBombDetected on layout_hwp_bytes, got {layout_err:?}"
    );

    let parse_err =
        parse_hwp_bytes(&bomb).expect_err("parse_hwp_bytes must reject >100:1 ZIP bomb");
    assert!(
        matches!(
            parse_err,
            ConsorsOfficeError::DecompressionBombDetected { .. }
        ),
        "expected DecompressionBombDetected on parse_hwp_bytes, got {parse_err:?}"
    );

    assert!(
        !is_hwp_encrypted(&bomb),
        "is_hwp_encrypted must fail closed without inflating >100:1 ZIP bomb"
    );
}

#[test]
fn hwp2x_hwp5_deflate_bomb_over_100x_ratio_rejected_fail_closed() {
    let mut header = vec![0u8; Ole2SecurityGuard::HWP5_FILE_HEADER_LEN];
    header[..Ole2SecurityGuard::HWP5_SIGNATURE.len()]
        .copy_from_slice(Ole2SecurityGuard::HWP5_SIGNATURE);
    header[32..36].copy_from_slice(&0x0500_0500u32.to_le_bytes());
    header[36..40].copy_from_slice(&Ole2SecurityGuard::HWP5_FLAG_COMPRESSED.to_le_bytes());

    let benign_doc_info = deflate::deflate_raw(&Hwp5Codec::encode_record_header(17, 0, 0));
    let zeros = vec![0u8; 1024 * 1024];
    let section_bomb = deflate::deflate_raw(&zeros);
    assert!(
        zeros.len() > section_bomb.len() * 100,
        "HWP 5.0 DEFLATE stream must exceed 100:1 ratio"
    );

    let hwp_bomb = Ole2ContainerCodec::pack(&[
        ("FileHeader".to_string(), header),
        ("DocInfo".to_string(), benign_doc_info),
        ("BodyText/Section0".to_string(), section_bomb),
    ])
    .expect("pack HWP 5.0 DEFLATE bomb");

    let parse_err =
        parse_hwp_bytes(&hwp_bomb).expect_err("parse_hwp_bytes must reject >100:1 DEFLATE bomb");
    assert!(
        matches!(parse_err, ConsorsOfficeError::ResourceBudgetExceeded(_)),
        "expected ResourceBudgetExceeded on parse_hwp_bytes, got {parse_err:?}"
    );

    let layout_err = layout_hwp_bytes(&hwp_bomb, RenderProfile::Print)
        .expect_err("layout_hwp_bytes must reject >100:1 DEFLATE bomb");
    assert!(
        matches!(layout_err, ConsorsOfficeError::ResourceBudgetExceeded(_)),
        "expected ResourceBudgetExceeded on layout_hwp_bytes, got {layout_err:?}"
    );
}

#[test]
fn hwp5_codec_unpack_does_not_swallow_hwp2x_errors_and_patches_template_file_header() {
    // 1. Encrypted standard HWP 5.0 must return EncryptedDocumentUnsupported, never fall back.
    let mut doc = Document::new_blank();
    doc.sections[0].paragraphs[0]
        .runs
        .push(consorsoffice_formats::hwp_engine::model::Run::text(
            0,
            "비밀 문서",
        ));
    let enc = serialize_hwp5_encrypted_bytes(
        &doc,
        "pw-1234",
        &EncryptOptions::deterministic_test([0x33; 32]),
    )
    .expect("encrypt HWP 5.0");
    let err = Hwp5Codec::unpack(&enc).expect_err("Hwp5Codec::unpack must fail closed on encrypted");
    assert!(
        matches!(
            err,
            ConsorsOfficeError::EncryptedDocumentUnsupported(DocumentFormat::Hwp)
        ),
        "expected EncryptedDocumentUnsupported(Hwp), got {err:?}"
    );

    // 2. Standard HWP 5.0 with valid DocInfo ID_MAPPINGS + BodyText/Section1 (missing Section0,
    //    rejected by hwp2x) must fail closed via hwp2x without falling back to unpack_legacy_records.
    let mut header = vec![0u8; Ole2SecurityGuard::HWP5_FILE_HEADER_LEN];
    header[..Ole2SecurityGuard::HWP5_SIGNATURE.len()]
        .copy_from_slice(Ole2SecurityGuard::HWP5_SIGNATURE);
    header[32..36].copy_from_slice(&0x0500_0500u32.to_le_bytes());
    let doc_info = Hwp5Codec::encode_record_header(17, 0, 0);
    let mut sec1 = Hwp5Codec::encode_record_header(66, 0, 2);
    sec1.extend_from_slice(&[0x01, 0x02]);
    let missing_sec0_std = Ole2ContainerCodec::pack(&[
        ("FileHeader".to_string(), header),
        ("DocInfo".to_string(), doc_info),
        ("BodyText/Section1".to_string(), sec1),
    ])
    .expect("pack standard HWP 5.0 missing Section0");
    let err = Hwp5Codec::unpack(&missing_sec0_std)
        .expect_err("standard HWP 5.0 rejected by hwp2x must not fall back to legacy records");
    assert!(
        matches!(err, ConsorsOfficeError::CorruptedContainer(_)),
        "expected CorruptedContainer from hwp2x error propagation, got {err:?}"
    );

    // 3. Template packing updates the actual FileHeader stream inside OLE2 cleanly.
    let tpl = Hwp5Codec::pack(&Hwp5DocumentPayload {
        version: (5, 0, 5, 0),
        is_template: true,
        agency_name: "서식기관".to_string(),
        document_number: "HWT-001".to_string(),
        paragraphs: vec![Hwp5ParagraphRecord {
            text: "HWP Document File 본문에 시그니처 문자열 포함".to_string(),
            style_name: "바탕글".to_string(),
            is_official_header: false,
        }],
        table_cells: Vec::new(),
    })
    .expect("pack HWT template");
    let streams = Ole2ContainerCodec::unpack(&tpl).expect("unpack HWT OLE2");
    let fh = streams
        .iter()
        .find(|s| s.name == "FileHeader")
        .expect("FileHeader stream");
    assert_eq!(&fh.data[40..52], Hwp5Codec::HWT_TEMPLATE_MARKER);
    let unpacked_tpl = Hwp5Codec::unpack(&tpl).expect("unpack HWT template");
    assert!(unpacked_tpl.is_template);
    assert!(unpacked_tpl
        .paragraphs
        .iter()
        .any(|p| p.text.contains("HWP Document File")));
}

#[test]
fn hwp2x_malformed_xml_in_hwpx_rejected_fail_closed() {
    let malformed = ZipArchiveCodec::pack(&[
        ("mimetype".to_string(), b"application/hwp+zip".to_vec()),
        (
            "Contents/section0.xml".to_string(),
            b"<hs:sec><hp:p attr=unquoted><unclosed".to_vec(),
        ),
    ])
    .expect("pack malformed XML HWPX");
    let err = parse_hwp_bytes(&malformed).expect_err("malformed XML must fail closed");
    assert!(
        matches!(err, ConsorsOfficeError::CorruptedContainer(_)),
        "expected CorruptedContainer for malformed XML, got {err:?}"
    );

    let doctype_hwpx = ZipArchiveCodec::pack(&[
        ("mimetype".to_string(), b"application/hwp+zip".to_vec()),
        (
            "Contents/section0.xml".to_string(),
            br#"<?xml version="1.0"?><!DOCTYPE evil [<!ENTITY x "a">]><hs:sec/>"#.to_vec(),
        ),
    ])
    .expect("pack DOCTYPE HWPX");
    let err = parse_hwp_bytes(&doctype_hwpx).expect_err("DOCTYPE XML must fail closed");
    assert!(
        matches!(err, ConsorsOfficeError::SecurityViolation(_)),
        "expected SecurityViolation for DOCTYPE XML, got {err:?}"
    );
}

#[test]
fn hwp2x_repetitive_benign_hwpx_self_save_passes_90x_ratio_guard_and_reloads() {
    let mut doc = Document::new_blank();
    doc.sections[0].paragraphs.clear();
    let repeated = "가나다라마바사아자차카타파하 반복 문장입니다. ".repeat(40);
    for _ in 0..160 {
        doc.sections[0]
            .paragraphs
            .push(consorsoffice_formats::hwp_engine::model::Paragraph::from_text(&repeated));
    }

    let hwpx = serialize_document_to_hwpx(&doc).expect("serialize repetitive HWPX");
    let entries = ZipArchiveCodec::unpack(&hwpx, &ZipSecurityPolicy::default())
        .expect("self-saved HWPX must pass default 100:1 ZIP ratio guard");
    assert_eq!(
        entries.first().map(|e| e.path.as_str()),
        Some("mimetype"),
        "mimetype must remain the first entry per OCF/HWPX rules"
    );

    let reloaded = parse_hwp_bytes(&hwpx).expect("re-parse self-saved repetitive HWPX");
    assert!(collect_doc_text(&reloaded).contains("가나다라마바사아자차카타파하"));
}

#[test]
fn hwp2x_hwp5_drm_and_cert_encrypted_flags_rejected_fail_closed() {
    let base = serialize_document_to_hwp5(&Document::sample_demo()).expect("serialize base HWP5");
    let base_streams: Vec<(String, Vec<u8>)> = Ole2ContainerCodec::unpack(&base)
        .expect("unpack base OLE2")
        .into_iter()
        .map(|s| (s.name, s.data))
        .collect();

    for (label, flag) in [
        ("FLAG_DRM", Ole2SecurityGuard::HWP5_FLAG_DRM),
        (
            "FLAG_CERT_ENCRYPTED",
            Ole2SecurityGuard::HWP5_FLAG_CERT_ENCRYPTED,
        ),
        ("FLAG_CERT_DRM", Ole2SecurityGuard::HWP5_FLAG_CERT_DRM),
    ] {
        let mut streams = base_streams.clone();
        for (name, data) in &mut streams {
            if name == "FileHeader" {
                let prev = u32::from_le_bytes(data[36..40].try_into().unwrap());
                data[36..40].copy_from_slice(&(prev | flag).to_le_bytes());
            }
        }
        let flagged = Ole2ContainerCodec::pack(&streams).expect("pack flagged HWP5");

        assert!(
            is_hwp_encrypted(&flagged),
            "{label} must be reported as encrypted/protected"
        );
        let err =
            parse_hwp_bytes(&flagged).expect_err(&format!("{label} must be rejected fail-closed"));
        assert!(
            matches!(
                err,
                ConsorsOfficeError::EncryptedDocumentUnsupported(DocumentFormat::Hwp)
            ),
            "{label}: expected EncryptedDocumentUnsupported(Hwp), got {err:?}"
        );
        let codec_err = Hwp5Codec::unpack(&flagged)
            .expect_err(&format!("{label} must be rejected by Hwp5Codec::unpack"));
        assert!(
            matches!(
                codec_err,
                ConsorsOfficeError::EncryptedDocumentUnsupported(DocumentFormat::Hwp)
            ),
            "{label}: expected EncryptedDocumentUnsupported(Hwp) in Hwp5Codec, got {codec_err:?}"
        );

        let pw_err = parse_hwp_bytes_with_password(&flagged, Some("any-password"))
            .expect_err(&format!("{label} must fail closed even with a password"));
        assert!(
            matches!(
                pw_err,
                ConsorsOfficeError::EncryptedDocumentUnsupported(DocumentFormat::Hwp)
            ),
            "{label} with password: expected EncryptedDocumentUnsupported(Hwp), got {pw_err:?}"
        );
    }
}

#[test]
fn hwp2x_distribution_saves_and_opens_without_a_password_pd1117() {
    let bytes = serialize_document_to_hwp5_distribution(&Document::sample_demo())
        .expect("serialize distribution HWP5");
    assert!(
        !is_hwp_encrypted(&bytes),
        "a distribution document is not a password document"
    );
    let parsed = parse_hwp_bytes(&bytes).expect("open distribution document");
    assert_eq!(
        parsed.sections.len(),
        Document::sample_demo().sections.len()
    );
    let report = verify_hwp_bytes(&bytes, None).expect("verify distribution document");
    assert!(!report.is_password_protected);
    assert!(report.page_count > 0);
}

#[test]
fn hwp2x_distribution_with_print_and_copy_protect_writes_file_header_flags_pd1117() {
    use consorsoffice_formats::hwp_engine::{
        serialize_document_to_hwp5_distribution_with_options, HwpDistributionOptions,
        HWP5_LICENSE_COPY_PROTECT, HWP5_LICENSE_PRINT_PROTECT,
    };
    let bytes = serialize_document_to_hwp5_distribution_with_options(
        &Document::sample_demo(),
        HwpDistributionOptions {
            print_protect: true,
            copy_protect: true,
        },
    )
    .expect("serialize distribution HWP5 with license flags");
    let streams = Ole2ContainerCodec::unpack(&bytes).expect("unpack distribution OLE2");
    let fh = streams
        .iter()
        .find(|s| s.name.eq_ignore_ascii_case("FileHeader"))
        .expect("FileHeader stream");
    let flags = u32::from_le_bytes(fh.data[36..40].try_into().unwrap());
    let license = u32::from_le_bytes(fh.data[40..44].try_into().unwrap());
    assert_ne!(flags & Ole2SecurityGuard::HWP5_FLAG_DISTRIBUTION, 0);
    assert_ne!(license & HWP5_LICENSE_PRINT_PROTECT, 0);
    assert_ne!(license & HWP5_LICENSE_COPY_PROTECT, 0);
    let report = verify_hwp_bytes(&bytes, None).expect("verify distribution with flags");
    assert!(!report.is_password_protected);
    assert!(report.page_count > 0);
}

#[test]
fn hwp_toc_and_index_backend_roundtrip_and_pd262_bounds_pd396() {
    use consorsoffice_formats::hwp_engine::model::{
        FieldControl, FieldKind, HeadingKind, InlineControl, ParaShape, Paragraph, Run,
    };
    use consorsoffice_formats::hwp_engine::{
        generate_hwp_index, generate_hwp_toc, HwpEditorSession, HwpIndexOptions, HwpTocOptions,
    };

    let mut doc = Document::new_blank();
    let ps1 = doc.doc_info.para_shapes.len() as u16;
    doc.doc_info.para_shapes.push(ParaShape {
        id: ps1,
        heading_kind: HeadingKind::Outline,
        heading_level: 0,
        ..ParaShape::default()
    });
    let ps2 = doc.doc_info.para_shapes.len() as u16;
    doc.doc_info.para_shapes.push(ParaShape {
        id: ps2,
        heading_kind: HeadingKind::Outline,
        heading_level: 1,
        ..ParaShape::default()
    });

    let mut h1 = Paragraph::from_text("제1장 연구 개요");
    h1.para_shape_id = ps1;
    let body1 = Paragraph {
        runs: vec![
            Run::text(0, "색인 표식 테스트 "),
            Run::control(
                0,
                InlineControl::Field(FieldControl {
                    kind: FieldKind::Unknown("INDEXMARK".to_string()),
                    name: "표준".to_string(),
                    command: String::new(),
                    instruction: "KS X 6101".to_string(),
                    text: String::new(),
                }),
            ),
            Run::control(
                0,
                InlineControl::Field(FieldControl {
                    kind: FieldKind::Unknown("INDEXMARK".to_string()),
                    name: "가나다".to_string(),
                    command: String::new(),
                    instruction: String::new(),
                    text: String::new(),
                }),
            ),
        ],
        ..Paragraph::default()
    };
    let mut h2 = Paragraph::from_text("세부 추진 계획");
    h2.para_shape_id = ps2;
    h2.page_break = true;
    doc.sections[0].paragraphs = vec![h1, body1, h2];

    let toc = generate_hwp_toc(&doc, &HwpTocOptions::default()).expect("generate TOC");
    assert_eq!(toc.entries.len(), 2);
    assert_eq!(toc.entries[0].number, "1.");
    assert_eq!(toc.entries[0].title, "제1장 연구 개요");
    assert_eq!(toc.entries[1].number, "1.1.");
    assert!(toc.entries[1].page_number >= 2);

    let index = generate_hwp_index(&doc, &HwpIndexOptions::default()).expect("generate index");
    assert_eq!(index.entries.len(), 2);
    assert_eq!(index.entries[0].term, "가나다");
    assert_eq!(index.entries[0].group, "ㄱ");
    assert_eq!(index.entries[1].term, "표준");
    assert_eq!(index.entries[1].sub_term.as_deref(), Some("KS X 6101"));
    assert_eq!(index.entries[1].group, "ㅍ");

    // Verify HwpEditorSession integration on serialized HWPX bytes.
    let hwpx = serialize_document_to_hwpx(&doc).expect("serialize hwpx");
    let session = HwpEditorSession::open_bytes(&hwpx, None, None).expect("open HwpEditorSession");
    let session_toc = session
        .generate_toc(&HwpTocOptions::default())
        .expect("session TOC");
    assert!(!session_toc.entries.is_empty());

    // Fail-Closed budget overflow on tight entry cap.
    assert!(matches!(
        generate_hwp_toc(
            &doc,
            &HwpTocOptions {
                max_entries: 1,
                ..HwpTocOptions::default()
            }
        ),
        Err(ConsorsOfficeError::ResourceBudgetExceeded(_))
    ));
}
