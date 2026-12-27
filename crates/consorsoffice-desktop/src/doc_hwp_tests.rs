//! The HWP 5.0 target of a converted document (PD-178, PD-956): `hwp2x` writes the records, and
//! its own reader gets the text and laid-out pages back.

use super::*;
use consorsoffice_app::{ConsorsOfficeIpcRouter, ShellWriters};
use consorsoffice_formats::hwp_engine;
use consorsoffice_formats::{
    DecodedContent, RichBlock, RichPageMargins, RichPaper, UniversalFormatConverter,
};
use hwp2x::{Document, RenderProfile};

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

fn paragraph_texts(doc: &Document) -> Vec<String> {
    doc.sections
        .iter()
        .flat_map(|sec| sec.paragraphs.iter())
        .map(|p| p.plain_text())
        .collect()
}

#[test]
fn the_conversion_is_an_hwp_file_hwp2x_reads_back_with_every_paragraph() {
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
    let doc = hwp_engine::parse_hwp_bytes(&bytes).expect("hwp2x opens it");
    let texts = paragraph_texts(&doc);
    for wanted in ["제목 줄", "본문 하나", "본문 둘 둘"] {
        assert!(
            texts.iter().any(|t| t.trim() == wanted),
            "{wanted:?} in {texts:?}"
        );
    }
    let paint = hwp_engine::layout_hwp_bytes(&bytes, RenderProfile::Print).expect("layout");
    let svg = hwp_engine::render_hwp_page_svg(&paint, 0).expect("page 0 svg");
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
    let blank_hwpx = hwp_engine::serialize_document_to_hwpx(&Document::new_blank())
        .expect("serialize blank hwpx");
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

        let doc = hwp_engine::parse_hwp_bytes(&bytes).expect("reopen converted document");
        let texts = paragraph_texts(&doc);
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
        let paint = hwp_engine::layout_hwp_bytes(&bytes, RenderProfile::Print).expect("layout");
        let svg = hwp_engine::render_hwp_page_svg(&paint, 0).expect("render page 0");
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
fn hwt_conversion_and_save_route_through_hwp2x_and_verify_cleanly() {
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
        let doc = hwp_engine::parse_hwp_bytes(&bytes).expect("hwp2x opens saved hwt");
        let texts = paragraph_texts(&doc);
        for wanted in ["서식 제목", "서식 본문"] {
            assert!(
                texts.iter().any(|t| t.trim() == wanted),
                "{wanted:?} in {texts:?}"
            );
        }
        let paint = hwp_engine::layout_hwp_bytes(&bytes, RenderProfile::Print).expect("layout");
        let svg = hwp_engine::render_hwp_page_svg(&paint, 0).expect("page 0 svg");
        for cell in ["갑", "을"] {
            assert!(svg.contains(cell), "table cell {cell} is drawn");
        }
    }
}
