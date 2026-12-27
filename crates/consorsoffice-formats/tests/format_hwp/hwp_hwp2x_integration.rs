//! Dedicated Stage 5A integration tests verifying `hwp2x` v0.5.2 integration across
//! HWP 5.0 / HWPX read-write round-trips, encrypted document Fail-Closed handling,
//! PD-262 hostile budget rejection, and SVG/PNG/PDF 1.7 rendering.

use consorsoffice_formats::hwp_engine::render::MAX_HWP_PNG_PIXELS;
use consorsoffice_formats::hwp_engine::{
    extract_embedded_thumbnail, infer_hwp_format, is_hwp_encrypted, layout_hwp_bytes,
    parse_hwp_bytes, parse_hwp_bytes_with_limits, parse_hwp_bytes_with_password,
    pd262_parse_limits, render_hwp_first_page_png, render_hwp_page_svg, render_hwp_to_pdf_default,
    render_hwp_to_pngs, render_hwp_to_svgs, serialize_document_to_hwp5, serialize_document_to_hwpx,
    serialize_hwp5_encrypted_bytes, serialize_hwpx_encrypted_bytes, Hwp5Codec, Hwp5DocumentPayload,
    Hwp5ParagraphRecord, HwpxCodec, HwpxPayload, MAX_HWP_ENTRIES, MAX_HWP_ENTRY_BYTES,
    MAX_HWP_INPUT_BYTES, MAX_HWP_TOTAL_UNCOMPRESSED_BYTES, MAX_HWP_XML_DEPTH,
};
use consorsoffice_formats::{ConsorsOfficeError, DocumentFormat, ZipArchiveCodec};
use hwp2x::{Document, EncryptOptions, RenderProfile};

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
        .push(hwp2x::model::Run::text(0, "암호화 문서 본문 확인"));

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
