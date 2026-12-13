use easyoffice_formats::{
    DecodedContent, DocumentFormat, RichBlock, RichDocument, RichParagraph, RichRun,
    UniversalFormatConverter, ZipArchiveCodec, ZipSecurityPolicy,
};

fn build_docx_with_body(body_xml: &str) -> Vec<u8> {
    let ct = br#"<?xml version="1.0" encoding="UTF-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>"#;
    let rels = br#"<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>"#;
    let doc_xml = format!(
        concat!(
            "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>",
            "<w:document xmlns:w=\"http://schemas.openxmlformats.org/wordprocessingml/2006/main\">",
            "<w:body>{body_xml}</w:body></w:document>"
        ),
        body_xml = body_xml
    );
    ZipArchiveCodec::pack(&[
        ("[Content_Types].xml".to_string(), ct.to_vec()),
        ("_rels/.rels".to_string(), rels.to_vec()),
        ("word/document.xml".to_string(), doc_xml.into_bytes()),
    ])
    .expect("pack docx")
}

#[test]
fn docx_text_wrapping_break_clear_all_roundtrips() {
    let doc = RichDocument {
        blocks: vec![RichBlock::Paragraph(RichParagraph {
            runs: vec![
                RichRun {
                    text: "그림 옆 텍스트".to_string(),
                    ..Default::default()
                },
                RichRun {
                    text: "\n".to_string(),
                    break_clear_all: true,
                    ..Default::default()
                },
                RichRun {
                    text: "그림 아래 첫 줄\n일반 줄 바꿈".to_string(),
                    ..Default::default()
                },
            ],
            ..Default::default()
        })],
        ..Default::default()
    };

    let bytes = UniversalFormatConverter::encode_rich(&doc, DocumentFormat::Docx, None)
        .expect("encode docx");
    let entries = ZipArchiveCodec::unpack(&bytes, &ZipSecurityPolicy::default()).expect("unpack");
    let doc_entry = entries
        .iter()
        .find(|e| e.path == "word/document.xml")
        .expect("document.xml");
    let xml = String::from_utf8_lossy(&doc_entry.data);
    assert!(
        xml.contains(r#"<w:br w:type="textWrapping" w:clear="all"/>"#),
        "expected textWrapping clear=all br in document.xml, got: {xml}"
    );
    assert!(
        xml.contains("<w:br/>"),
        "expected plain line break to remain <w:br/>"
    );

    let decoded =
        UniversalFormatConverter::decode_rich(&bytes, Some("wrap.docx")).expect("decode docx");
    let DecodedContent::Document(out) = decoded.content else {
        panic!("expected document");
    };
    let RichBlock::Paragraph(p) = &out.blocks[0] else {
        panic!("expected paragraph");
    };
    assert_eq!(p.runs.len(), 3);
    assert_eq!(p.runs[0].text, "그림 옆 텍스트");
    assert!(!p.runs[0].break_clear_all);
    assert!(p.runs[1].break_clear_all);
    assert_eq!(p.runs[1].text, "\n");
    assert_eq!(p.runs[2].text, "그림 아래 첫 줄\n일반 줄 바꿈");
    assert!(!p.runs[2].break_clear_all);
}

#[test]
fn docx_unknown_br_clear_attribute_fails_closed_as_plain_line_break() {
    let bytes = build_docx_with_body(
        r#"<w:p><w:r><w:t>앞</w:t><w:br w:type="textWrapping" w:clear="bogus"/><w:t>뒤</w:t></w:r></w:p>
           <w:p><w:r><w:br w:type="page" w:clear="all"/><w:t>다음 쪽</w:t></w:r></w:p>"#,
    );
    let decoded = UniversalFormatConverter::decode_rich(&bytes, Some("hostile.docx"))
        .expect("decode hostile docx");
    let DecodedContent::Document(out) = decoded.content else {
        panic!("expected document");
    };
    let RichBlock::Paragraph(p0) = &out.blocks[0] else {
        panic!("expected first paragraph");
    };
    assert!(p0.runs.iter().all(|r| !r.break_clear_all));
    assert_eq!(
        p0.runs.iter().map(|r| r.text.as_str()).collect::<String>(),
        "앞\n뒤"
    );
    let RichBlock::Paragraph(p1) = &out.blocks[1] else {
        panic!("expected second paragraph");
    };
    assert!(p1.page_break_before);
    assert!(p1.runs.iter().all(|r| !r.break_clear_all));
}
