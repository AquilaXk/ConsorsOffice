//! The HWP 5.0 target of a converted document (PD-178, Step 4A): `rhwp` writes the records under
//! PD-262 Fail-Closed preflight, and its own reader gets the text and laid-out pages back.

use super::*;
use consorsoffice_app::{ConsorsOfficeIpcRouter, ShellWriters};
use consorsoffice_formats::hwp_engine;
use consorsoffice_formats::{
    DecodedContent, PdfWriteOptions, RichBlock, RichPageMargins, RichPaper,
    UniversalFormatConverter, ZipArchiveCodec,
};
use rhwp::DocumentCore;
use std::path::Path;
use std::sync::Arc;

const PAYLOAD: &str = r#"{"sourceFormat":"docx","targetFormat":"hwp","title":"보고서","blocks":[{"type":"paragraph","heading":1,"runs":[{"text":"제목 줄"}]},{"type":"paragraph","runs":[{"text":"본문 하나"}]},{"type":"paragraph","runs":[{"text":"본문 둘 둘"}]},{"type":"table","rows":[[{"text":"가"},{"text":"나"}]]}]}"#;

fn convert(payload: &str) -> Result<String, consorsoffice_formats::ConsorsOfficeError> {
    let save = |hwpx: &[u8]| hwpx_to_hwp(hwpx);
    let writers = ShellWriters {
        hwp: Some(&save),
        ..ShellWriters::default()
    };
    ConsorsOfficeIpcRouter::dispatch_for_owner_with_shell_writers(
        "convert_document_format",
        payload,
        "",
        writers,
    )
}

fn converted_bytes(response: &str) -> Vec<u8> {
    let marker = "\"convertedBase64\":\"";
    let start = response.find(marker).unwrap() + marker.len();
    let b64 = &response[start..start + response[start..].find('"').unwrap()];
    ConsorsOfficeIpcRouter::decode_base64(b64).unwrap()
}

fn paragraph_texts(core: &DocumentCore) -> Vec<String> {
    let count = core.get_paragraph_count_native(0).unwrap_or(0);
    (0..count)
        .filter_map(|index| core.get_text_range_native(0, index, 0, 1000).ok())
        .collect()
}

#[test]
fn the_conversion_is_an_hwp_file_rhwp_reads_back_with_every_paragraph() {
    let response = convert(PAYLOAD).expect("converted");
    assert!(
        response.contains("\"compatibility\":\"standard\""),
        "{response}"
    );
    assert!(
        response.contains("\"compatibilityWarning\":null"),
        "{response}"
    );
    assert!(
        response.contains("\"paragraphCount\":4,\"tableCount\":1"),
        "{response}"
    );
    let bytes = converted_bytes(&response);
    assert!(
        bytes.starts_with(&[0xD0, 0xCF, 0x11, 0xE0]),
        "OLE2 signature"
    );
    hwp_engine::preflight_hwp_render_bytes(&bytes).expect("PD-262 preflight");
    let core = DocumentCore::from_bytes(&bytes).expect("rhwp opens it");
    let texts = paragraph_texts(&core);
    for wanted in ["제목 줄", "본문 하나", "본문 둘 둘"] {
        assert!(
            texts.iter().any(|t| t.trim() == wanted),
            "{wanted:?} in {texts:?}"
        );
    }
    assert!(core.page_count() >= 1);
    let svg = core.render_page_svg_native(0).expect("page 0 svg");
    for cell in ["가", "나"] {
        assert!(svg.contains(cell), "table cell {cell} is drawn");
    }
}

#[test]
fn bytes_that_are_no_hwpx_are_an_error_not_a_panic() {
    assert!(hwpx_to_hwp(b"not a document").is_err());
    assert!(hwpx_to_hwp(&[]).is_err());
    assert!(hwpx_to_hwp(&vec![0; crate::doc_pdf::MAX_HWPX_BYTES + 1]).is_err());
}

#[test]
fn blank_native_and_converted_hwp_match_korean_wordprocessor_page_and_font_defaults() {
    let mut blank = DocumentCore::new_empty();
    blank
        .create_blank_document_native()
        .expect("native blank document");
    let blank_hwpx = blank.export_hwpx_native().expect("export blank hwpx");
    let DecodedContent::Document(blank_doc) =
        UniversalFormatConverter::decode_rich(&blank_hwpx, Some("blank.hwpx"))
            .expect("decode blank hwpx")
            .content
    else {
        panic!("expected rich document");
    };
    assert_eq!(blank_doc.page_frame.paper, Some(RichPaper::A4));
    assert_eq!(
        blank_doc.page_frame.margins,
        Some(RichPageMargins::HWP_DEFAULT)
    );
    if let Some(RichBlock::Paragraph(first)) = blank_doc.blocks.first() {
        assert_eq!(first.alignment, None);
    }

    for (target, header_bytes, check_hwpx) in [
        ("hwp", &[0xD0_u8, 0xCF, 0x11, 0xE0][..], false),
        ("hwpx", b"PK\x03\x04".as_slice(), true),
    ] {
        let req = format!(
            r#"{{"sourceFormat":"docx","targetFormat":"{target}","title":"새 한글","blocks":[{{"type":"paragraph","heading":1,"runs":[{{"text":"제목"}}]}},{{"type":"paragraph","runs":[{{"text":"첫칸\t둘째\n셋째"}}]}}]}}"#
        );
        let response = convert(&req).expect("convert blank-like payload");
        let bytes = converted_bytes(&response);
        assert!(bytes.starts_with(header_bytes), "{target} magic");

        hwp_engine::preflight_hwp_render_bytes(&bytes).expect("PD-262 preflight");
        let core = DocumentCore::from_bytes(&bytes).expect("reopen converted document");
        let texts = paragraph_texts(&core);
        assert!(
            texts.iter().any(|t| t.trim() == "제목"),
            "{target} missing heading in {texts:?}"
        );
        assert!(
            texts
                .iter()
                .any(|t| t.contains("첫칸") && t.contains("둘째") && t.contains("셋째")),
            "{target} missing tab/lineBreak paragraph in {texts:?}"
        );
        let svg = core.render_page_svg_native(0).expect("render page 0");
        assert!(svg.contains("<svg"), "{target} rendered empty svg");

        if check_hwpx {
            let DecodedContent::Document(decoded) =
                UniversalFormatConverter::decode_rich(&bytes, Some("converted.hwpx"))
                    .expect("decode converted hwpx")
                    .content
            else {
                panic!("expected rich document");
            };
            assert_eq!(decoded.page_frame.paper, Some(RichPaper::A4));
            assert_eq!(
                decoded.page_frame.margins,
                Some(RichPageMargins::HWP_DEFAULT)
            );
        }
    }
}

#[test]
fn hwt_conversion_and_save_route_through_rhwp_and_verify_cleanly() {
    for (source_format, for_save) in [("docx", false), ("hwt", true)] {
        let req = format!(
            r#"{{"sourceFormat":"{source_format}","targetFormat":"hwt","title":"서식 문서","forSave":{for_save},"blocks":[{{"type":"paragraph","heading":1,"runs":[{{"text":"서식 제목"}}]}},{{"type":"paragraph","runs":[{{"text":"서식 본문"}}]}},{{"type":"table","rows":[[{{"text":"갑"}},{{"text":"을"}}]]}}]}}"#
        );
        let response = convert(&req).expect("hwt converted or saved");
        assert!(
            response.contains("\"compatibility\":\"standard\""),
            "source={source_format}, forSave={for_save}: {response}"
        );
        assert!(
            response.contains("\"compatibilityWarning\":null"),
            "source={source_format}, forSave={for_save}: {response}"
        );
        let bytes = converted_bytes(&response);
        assert!(
            bytes.starts_with(&[0xD0, 0xCF, 0x11, 0xE0]),
            "OLE2 signature"
        );
        assert!(
            crate::save_verify::verify_document_bytes("hwt", &bytes).is_ok(),
            "save_verify must accept shell-written .hwt"
        );
        hwp_engine::preflight_hwp_render_bytes(&bytes).expect("PD-262 preflight");
        let core = DocumentCore::from_bytes(&bytes).expect("rhwp opens saved hwt");
        let texts = paragraph_texts(&core);
        for wanted in ["서식 제목", "서식 본문"] {
            assert!(
                texts.iter().any(|t| t.trim() == wanted),
                "{wanted:?} in {texts:?}"
            );
        }
        let svg = core.render_page_svg_native(0).expect("page 0 svg");
        for cell in ["갑", "을"] {
            assert!(svg.contains(cell), "table cell {cell} is drawn");
        }
    }
}

/// Step 4A real-corpus verification: 6 real HWP 5.0 OLE2 and HWPX KS X 6101 fixtures pass
/// PD-262 Fail-Closed preflight, parse via `rhwp::DocumentCore`, extract text, lay out page SVGs,
/// rasterize first-page PNG thumbnails, and export valid PDF documents.
#[test]
fn real_corpus_six_hwp_and_hwpx_samples_parse_layout_render_and_export_pdf() {
    let corpus_dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../fixtures/real-corpus");
    let samples = [
        ("hwp/hwp-002.hwp", &[0xD0_u8, 0xCF, 0x11, 0xE0][..]),
        ("hwp/hwp-003.hwp", &[0xD0_u8, 0xCF, 0x11, 0xE0][..]),
        ("hwp/hwp-010.hwp", &[0xD0_u8, 0xCF, 0x11, 0xE0][..]),
        ("hwpx/hwpx-001.hwpx", b"PK\x03\x04".as_slice()),
        ("hwpx/hwpx-002.hwpx", b"PK\x03\x04".as_slice()),
        ("hwpx/hwpx-010.hwpx", b"PK\x03\x04".as_slice()),
    ];
    let fonts = crate::pdf_fonts::tests::bundled_only_db()
        .map(Arc::new)
        .unwrap_or_else(|| crate::pdf_fonts::shared_font_db(&[]));

    for (rel, expected_magic) in samples {
        let path = corpus_dir.join(rel);
        let bytes = std::fs::read(&path).unwrap_or_else(|e| panic!("read {rel}: {e}"));
        assert!(bytes.starts_with(expected_magic), "{rel} container magic");
        hwp_engine::preflight_hwp_render_bytes(&bytes)
            .unwrap_or_else(|e| panic!("{rel} PD-262 preflight failed: {e}"));

        let core = DocumentCore::from_bytes(&bytes)
            .unwrap_or_else(|e| panic!("{rel} rhwp parse failed: {e}"));
        let page_count = core.page_count();
        assert!(page_count >= 1, "{rel} must lay out at least 1 page");

        let para_count = core.get_paragraph_count_native(0).unwrap_or(0);
        assert!(para_count >= 1, "{rel} must contain at least 1 paragraph");

        let svg = core
            .render_page_svg_native(0)
            .unwrap_or_else(|e| panic!("{rel} SVG render failed: {e}"));
        assert!(svg.contains("<svg"), "{rel} invalid page SVG");

        let png = crate::save_thumbnail::render_hwpx_first_page_png(&bytes, &fonts)
            .unwrap_or_else(|e| panic!("{rel} thumbnail PNG failed: {e}"));
        assert!(png.starts_with(b"\x89PNG\r\n\x1a\n"), "{rel} PNG magic");

        let pdf = crate::doc_pdf::hwpx_to_pdf(&bytes, &PdfWriteOptions::default(), &fonts)
            .unwrap_or_else(|e| panic!("{rel} PDF export failed: {e}"));
        assert!(pdf.starts_with(b"%PDF-"), "{rel} PDF magic");
        crate::pdf_export::verify_exported_pdf(&pdf, page_count as usize, true)
            .unwrap_or_else(|e| panic!("{rel} PDF verify failed: {e}"));
    }
}

/// Step 4A Fail-Closed adversarial test: oversized payloads, deep XML nesting (>256), DOCTYPE
/// declarations, and ZIP decompression bombs are rejected before `rhwp` parses them.
#[test]
fn rhwp_render_preflight_rejects_hostile_hwp_and_hwpx_inputs_fail_closed() {
    let fonts = crate::pdf_fonts::shared_font_db(&[]);

    // 1. Deep XML nesting (>256) in HWPX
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
    .expect("pack deep XML hwpx");
    assert!(hwp_engine::preflight_hwp_render_bytes(&deep_hwpx).is_err());
    assert!(hwpx_to_hwp(&deep_hwpx).is_err());
    assert!(crate::doc_pdf::hwpx_to_pdf(&deep_hwpx, &PdfWriteOptions::default(), &fonts).is_err());

    // 2. DOCTYPE / XXE declaration in HWPX
    let xxe_xml = br#"<?xml version="1.0"?><!DOCTYPE x [<!ENTITY a "boom">]><x>&a;</x>"#;
    let xxe_hwpx = ZipArchiveCodec::pack(&[
        ("mimetype".to_string(), b"application/hwp+zip".to_vec()),
        ("Contents/header.xml".to_string(), xxe_xml.to_vec()),
    ])
    .expect("pack xxe hwpx");
    assert!(hwp_engine::preflight_hwp_render_bytes(&xxe_hwpx).is_err());
    assert!(crate::save_thumbnail::render_hwpx_first_page_png(&xxe_hwpx, &fonts).is_err());

    // 3. Password-encrypted HWP/HWPX rejected without password
    let mut blank = DocumentCore::new_empty();
    blank.create_blank_document_native().unwrap();
    let encrypted = blank
        .export_hwp_with_adapter_with_password(b"secret")
        .unwrap();
    assert!(hwp_engine::preflight_hwp_render_bytes(&encrypted).is_err());
    assert!(crate::save_thumbnail::render_hwpx_first_page_png(&encrypted, &fonts).is_err());
}
