//! A host with a page renderer (the desktop shell) takes over the PDF of a rich document:
//! - DOC-family documents (`.docx`/`.odt`/`.rtf`/`.doc`/`.md`/`.txt`) go directly to the host's
//!   `DocPdfRenderer` (`docx4-layout` + `docx4-pdf`, PD-956, zero HWPX detour),
//! - native Hangul documents (`.hwp`/`.hwpx`) go unchanged to the host's `RichPdfRenderer` (`rhwp`),
//! - and the engine keeps its own PDF as the fallback when the renderer fails or is absent.

use consorsoffice_app::{ConsorsOfficeIpcRouter, DocPdfRenderer, RichPdfRenderer};
use consorsoffice_formats::{
    DocumentFormat, PdfSerializer, PdfWriteOptions, RichBlock, RichDocument, RichParagraph,
    RichRun, UniversalFormatConverter,
};
use std::cell::RefCell;

const DOCUMENT: &str = r#""blocks":[{"type":"paragraph","runs":[{"text":"본문 문장","bold":true}]},{"type":"table","rows":[[{"text":"가"},{"text":"나"}]]}]"#;

fn json_str_field<'a>(json: &'a str, key: &str) -> &'a str {
    let marker = format!("\"{key}\":\"");
    let start = json.find(&marker).unwrap() + marker.len();
    let end = json[start..].find('"').unwrap() + start;
    &json[start..end]
}

fn pdf_of(response: &str) -> Vec<u8> {
    ConsorsOfficeIpcRouter::decode_base64(json_str_field(response, "convertedBase64")).unwrap()
}

/// A renderer that records what it was given and answers with a PDF whose text says so.
/// What a renderer was asked to draw: the HWPX and the page settings.
type Request = (Vec<u8>, PdfWriteOptions);

struct Recorder {
    seen: RefCell<Vec<Request>>,
}

impl Recorder {
    fn new() -> Self {
        Self {
            seen: RefCell::new(Vec::new()),
        }
    }

    fn render(&self, hwpx: &[u8], options: &PdfWriteOptions) -> Result<Vec<u8>, String> {
        self.seen
            .borrow_mut()
            .push((hwpx.to_vec(), options.clone()));
        let doc = RichDocument {
            page_frame: Default::default(),
            title: "렌더러".into(),
            blocks: vec![RichBlock::Paragraph(Box::new(RichParagraph {
                runs: vec![RichRun::plain("rendered by the host")],
                ..RichParagraph::default()
            }))],
            official_agency: None,
            ..RichDocument::default()
        };
        Ok(UniversalFormatConverter::encode_rich_pdf(&doc, &PdfWriteOptions::default()).0)
    }
    fn render_doc(
        &self,
        bytes: &[u8],
        _format: DocumentFormat,
        _title: Option<&str>,
        options: &PdfWriteOptions,
    ) -> Result<Vec<u8>, String> {
        self.render(bytes, options)
    }
}

fn dispatch(payload: &str, renderer: &RichPdfRenderer<'_>) -> String {
    ConsorsOfficeIpcRouter::dispatch_with_pdf_renderer("convert_document_format", payload, renderer)
        .unwrap()
}

fn dispatch_doc(payload: &str, renderer: &DocPdfRenderer<'_>) -> String {
    ConsorsOfficeIpcRouter::dispatch_with_doc_pdf_renderer(
        "convert_document_format",
        payload,
        renderer,
    )
    .unwrap()
}

fn text_of(pdf: &[u8]) -> String {
    PdfSerializer::parse(pdf)
        .unwrap()
        .pages
        .iter()
        .map(|page| page.body_text.clone())
        .collect()
}

#[test]
fn a_document_saved_as_pdf_is_rendered_by_the_host_from_its_hwpx() {
    let host = Recorder::new();
    let payload = format!(
        r#"{{"sourceFormat":"docx","targetFormat":"pdf","title":"보고서",{DOCUMENT},"pdf":{{"rotationDegrees":90,"watermark":"대외비","stamp":"승인필"}}}}"#
    );
    let response = dispatch_doc(&payload, &|bytes, fmt, title, options| {
        assert_eq!(
            fmt,
            DocumentFormat::Docx,
            "direct DOCX path without HWPX detour"
        );
        host.render_doc(bytes, fmt, title, options)
    });

    assert_eq!(text_of(&pdf_of(&response)), "rendered by the host");
    assert!(
        !response.contains("기본 PDF"),
        "no fallback notice: {response}"
    );
    let seen = host.seen.borrow();
    assert_eq!(seen.len(), 1);
    let (docx, options) = &seen[0];
    assert_eq!(&docx[..2], b"PK", "a DOCX package");
    let decoded = UniversalFormatConverter::decode_rich(docx, Some("docx")).unwrap();
    assert_eq!(decoded.title, "보고서");
    assert_eq!(
        options,
        &PdfWriteOptions {
            rotation_degrees: 90,
            watermark: Some("대외비".into()),
            approval_stamp: Some("승인필".into()),
            highlight: None,
            ..PdfWriteOptions::default()
        }
    );
}

#[test]
fn a_failing_host_falls_back_to_the_engine_pdf_with_a_notice() {
    let payload =
        format!(r#"{{"sourceFormat":"docx","targetFormat":"pdf","title":"보고서",{DOCUMENT}}}"#);
    let response = dispatch_doc(&payload, &|_, _, _, _| {
        Err("글꼴을 읽지 못했습니다".to_string())
    });

    assert!(text_of(&pdf_of(&response)).contains("본문 문장"));
    assert!(response.contains("기본 PDF"), "{response}");
    assert!(response.contains("글꼴을 읽지 못했습니다"), "{response}");
}

#[test]
fn without_a_host_the_engine_pdf_is_written_unchanged() {
    let payload =
        format!(r#"{{"sourceFormat":"docx","targetFormat":"pdf","title":"보고서",{DOCUMENT}}}"#);
    let plain = ConsorsOfficeIpcRouter::dispatch("convert_document_format", &payload).unwrap();
    let host = Recorder::new();
    let hosted = dispatch_doc(&payload, &|b, f, t, o| host.render_doc(b, f, t, o));
    assert_ne!(pdf_of(&plain), pdf_of(&hosted));
    assert!(text_of(&pdf_of(&plain)).contains("본문 문장"));
    assert!(!plain.contains("기본 PDF"), "{plain}");
}

#[test]
fn only_documents_that_do_not_come_from_a_pdf_use_the_host() {
    let host = Recorder::new();
    let render = |h: &[u8], o: &PdfWriteOptions| host.render(h, o);
    let render_doc = |b: &[u8], f: DocumentFormat, t: Option<&str>, o: &PdfWriteOptions| {
        host.render_doc(b, f, t, o)
    };
    // The PDF studio saves its own pages: the engine keeps the page markers it reads back.
    let studio =
        format!(r#"{{"sourceFormat":"pdf","targetFormat":"pdf","title":"결재",{DOCUMENT}}}"#);
    dispatch(&studio, &render);
    dispatch_doc(&studio, &render_doc);
    // Other targets and non-document content never reach the host.
    let docx =
        format!(r#"{{"sourceFormat":"docx","targetFormat":"odt","title":"문서",{DOCUMENT}}}"#);
    dispatch(&docx, &render);
    dispatch_doc(&docx, &render_doc);
    let sheet = r#"{"sourceFormat":"xlsx","targetFormat":"pdf","title":"시트","sheets":[{"name":"S","cells":[{"ref":"A1","raw":"1"}]}]}"#;
    dispatch(sheet, &render);
    dispatch_doc(sheet, &render_doc);
    assert!(host.seen.borrow().is_empty());
}

/// A highlight is a PDF annotation object the engine writes (with notes for a phrase that is not
/// in the text); the host draws pages, not annotations, so a request with one stays with the engine.
#[test]
fn a_highlight_request_stays_with_the_engine_writer() {
    let host = Recorder::new();
    let payload = format!(
        r##"{{"sourceFormat":"docx","targetFormat":"pdf","title":"보고서",{DOCUMENT},"pdf":{{"highlight":{{"text":"본문","kind":"highlight","color":"#FFFF00"}}}}}}"##
    );
    let response = dispatch_doc(&payload, &|b, f, t, o| host.render_doc(b, f, t, o));
    assert!(host.seen.borrow().is_empty());
    let pdf = pdf_of(&response);
    assert!(
        String::from_utf8_lossy(&pdf).contains("/Subtype /Highlight"),
        "the engine's annotation"
    );
}

#[test]
fn a_source_file_saved_as_pdf_is_rendered_by_the_host() {
    let docx = UniversalFormatConverter::encode_rich(
        &RichDocument {
            page_frame: Default::default(),
            title: "파일".into(),
            blocks: vec![RichBlock::Paragraph(Box::new(RichParagraph {
                runs: vec![RichRun::plain("원본 문장")],
                ..RichParagraph::default()
            }))],
            official_agency: None,
            ..RichDocument::default()
        },
        DocumentFormat::Docx,
        None,
    )
    .unwrap();
    let payload = format!(
        r#"{{"fileName":"파일.docx","sourceBase64":"{}","targetFormat":"pdf"}}"#,
        ConsorsOfficeIpcRouter::encode_base64(&docx)
    );
    let host = Recorder::new();
    let response = dispatch_doc(&payload, &|b, f, t, o| host.render_doc(b, f, t, o));
    assert_eq!(text_of(&pdf_of(&response)), "rendered by the host");
    assert_eq!(host.seen.borrow().len(), 1);
}

fn source_document() -> RichDocument {
    RichDocument {
        page_frame: Default::default(),
        title: "파일".into(),
        blocks: vec![RichBlock::Paragraph(Box::new(RichParagraph {
            runs: vec![RichRun::plain("원본 문장")],
            ..RichParagraph::default()
        }))],
        official_agency: None,
        ..RichDocument::default()
    }
}

fn source_pdf_request(file: &str, bytes: &[u8], extra: &str) -> String {
    format!(
        r#"{{"fileName":"{file}","sourceBase64":"{}","targetFormat":"pdf"{extra}}}"#,
        ConsorsOfficeIpcRouter::encode_base64(bytes)
    )
}

const PAGE_SETTINGS: &str =
    r#","pdf":{"rotationDegrees":90,"watermark":"대외비","stamp":"승인필"}"#;

fn page_settings() -> PdfWriteOptions {
    PdfWriteOptions {
        rotation_degrees: 90,
        watermark: Some("대외비".into()),
        approval_stamp: Some("승인필".into()),
        highlight: None,
        ..PdfWriteOptions::default()
    }
}

/// A converted `.hwp`/`.hwpx` goes to the host as the file it is: re-encoding it through the
/// engine's model would drop its page size, margins, headers and fonts.
#[test]
fn a_native_hangul_source_reaches_the_host_unchanged_with_its_page_settings() {
    for (format, file) in [
        (DocumentFormat::Hwpx, "파일.hwpx"),
        (DocumentFormat::Hwp, "파일.hwp"),
    ] {
        let original =
            UniversalFormatConverter::encode_rich(&source_document(), format, None).unwrap();
        let host = Recorder::new();
        let request = source_pdf_request(file, &original, PAGE_SETTINGS);
        let response = dispatch(&request, &|h, o| host.render(h, o));
        assert_eq!(text_of(&pdf_of(&response)), "rendered by the host");
        let seen = host.seen.borrow();
        assert_eq!(seen.len(), 1, "{file}");
        assert!(seen[0].0 == original, "{file}: the original bytes");
        assert_eq!(seen[0].1, page_settings(), "{file}");
    }
}

#[test]
fn page_settings_of_a_source_file_request_reach_the_host() {
    let docx =
        UniversalFormatConverter::encode_rich(&source_document(), DocumentFormat::Docx, None)
            .unwrap();
    let host = Recorder::new();
    dispatch_doc(
        &source_pdf_request("파일.docx", &docx, PAGE_SETTINGS),
        &|b, f, t, o| host.render_doc(b, f, t, o),
    );
    assert_eq!(host.seen.borrow()[0].1, page_settings());
}

#[test]
fn a_highlight_on_a_native_hangul_source_stays_with_the_engine_writer() {
    let hwpx =
        UniversalFormatConverter::encode_rich(&source_document(), DocumentFormat::Hwpx, None)
            .unwrap();
    let host = Recorder::new();
    let extra = r##","pdf":{"highlight":{"text":"원본","kind":"highlight","color":"#FFFF00"}}"##;
    let response = dispatch(&source_pdf_request("파일.hwpx", &hwpx, extra), &|h, o| {
        host.render(h, o)
    });
    assert!(host.seen.borrow().is_empty());
    assert!(String::from_utf8_lossy(&pdf_of(&response)).contains("/Subtype /Highlight"));
}

#[test]
fn host_pdf_renderer_reports_doc_save_loss_warnings() {
    let host = Recorder::new();
    let hwpx_payload = concat!(
        r#"{"sourceFormat":"hwpx","targetFormat":"pdf","title":"손실 점검","#,
        r#""comments":[{"id":1,"author":"검토자","date":"2026-11-23T09:00:00Z","text":"메모 내용"}],"#,
        r#""firstHeader":[{"type":"paragraph","runs":[{"text":"첫 머리글"}]}],"#,
        r#""firstFooter":[{"type":"paragraph","runs":[{"text":"첫 바닥글"}]}],"#,
        r#""blocks":[{"type":"paragraph","runs":[{"text":"본문","commentId":1,"revision":{"id":1,"kind":"insert","author":"작성자","date":"2026-11-23T08:00:00Z"}}]}]}"#
    );
    let hwpx_response = dispatch(hwpx_payload, &|h, o| host.render(h, o));
    assert_eq!(text_of(&pdf_of(&hwpx_response)), "rendered by the host");
    assert!(
        hwpx_response.contains("PDF 저장에서 빠진 메모 1개"),
        "{hwpx_response}"
    );
    assert!(
        hwpx_response.contains("PDF 저장에서 빠진 변경 추적 1곳"),
        "{hwpx_response}"
    );
    assert!(
        hwpx_response.contains("PDF 저장에서 빠진 첫 쪽 머리글·바닥글 2개"),
        "{hwpx_response}"
    );

    // Direct DOCX PDF path (PD-956) uses doc_save_loss(Docx), so it must not emit false HWPX loss warnings.
    let docx_payload =
        hwpx_payload.replacen(r#""sourceFormat":"hwpx""#, r#""sourceFormat":"docx""#, 1);
    let docx_response = dispatch_doc(&docx_payload, &|b, f, t, o| host.render_doc(b, f, t, o));
    assert_eq!(text_of(&pdf_of(&docx_response)), "rendered by the host");
    assert!(
        !docx_response.contains("PDF 저장에서 빠진"),
        "DOCX direct PDF should not report HWPX save-loss warnings: {docx_response}"
    );
}
