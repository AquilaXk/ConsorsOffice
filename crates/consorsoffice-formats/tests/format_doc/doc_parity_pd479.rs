use consorsoffice_formats::{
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
        blocks: vec![RichBlock::Paragraph(Box::new(RichParagraph {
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
        }))],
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

#[test]
fn docx_text_wrapping_break_preserves_comment_and_revision_on_preceding_text() {
    let comments_xml = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:comments xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:comment w:id="1" w:author="검토자" w:date="2026-12-13T00:00:00Z"><w:p><w:r><w:t>메모1</w:t></w:r></w:p></w:comment>
  <w:comment w:id="3" w:author="검토자" w:date="2026-12-13T00:00:00Z"><w:p><w:r><w:t>메모3</w:t></w:r></w:p></w:comment>
</w:comments>"#.as_bytes();
    let ct = br#"<?xml version="1.0" encoding="UTF-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
  <Override PartName="/word/comments.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.comments+xml"/>
</Types>"#;
    let rels = br#"<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>"#;
    let doc_rels = br#"<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rIdC" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/comments" Target="comments.xml"/>
</Relationships>"#;
    let doc_xml = concat!(
        r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>"#,
        r#"<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>"#,
        r#"<w:p><w:commentRangeStart w:id="1"/><w:r><w:t>앞</w:t><w:br w:type="textWrapping" w:clear="all"/><w:t>뒤</w:t></w:r><w:commentRangeEnd w:id="1"/><w:r><w:commentReference w:id="1"/></w:r></w:p>"#,
        r#"<w:p><w:ins w:id="2" w:author="테스터" w:date="2026-12-13T00:00:00Z"><w:r><w:t>추가앞</w:t><w:br w:type="textWrapping" w:clear="all"/><w:t>추가뒤</w:t></w:r></w:ins></w:p>"#,
        r#"<w:p><w:commentRangeStart w:id="3"/><w:r><w:br w:type="textWrapping" w:clear="all"/></w:r><w:commentRangeEnd w:id="3"/><w:r><w:commentReference w:id="3"/></w:r></w:p>"#,
        r#"</w:body></w:document>"#
    );
    let bytes = ZipArchiveCodec::pack(&[
        ("[Content_Types].xml".to_string(), ct.to_vec()),
        ("_rels/.rels".to_string(), rels.to_vec()),
        (
            "word/_rels/document.xml.rels".to_string(),
            doc_rels.to_vec(),
        ),
        ("word/comments.xml".to_string(), comments_xml.to_vec()),
        ("word/document.xml".to_string(), doc_xml.as_bytes().to_vec()),
    ])
    .expect("pack docx with comments/revisions");

    let decoded = UniversalFormatConverter::decode_rich(&bytes, Some("review-wrap.docx"))
        .expect("decode review wrap docx");
    let DecodedContent::Document(out) = decoded.content else {
        panic!("expected document");
    };
    let RichBlock::Paragraph(p0) = &out.blocks[0] else {
        panic!("expected paragraph 0");
    };
    assert_eq!(p0.runs.len(), 3, "runs: {:?}", p0.runs);
    assert_eq!(p0.runs[0].text, "앞");
    assert_eq!(
        p0.runs[0].comment_id,
        Some(1),
        "text before w:br clear=all must preserve comment_id"
    );
    assert!(p0.runs[1].break_clear_all);
    assert_eq!(p0.runs[1].comment_id, Some(1));
    assert_eq!(p0.runs[2].text, "뒤");
    assert_eq!(p0.runs[2].comment_id, Some(1));

    let RichBlock::Paragraph(p1) = &out.blocks[1] else {
        panic!("expected paragraph 1");
    };
    assert_eq!(p1.runs.len(), 3, "runs: {:?}", p1.runs);
    assert_eq!(p1.runs[0].text, "추가앞");
    assert_eq!(
        p1.runs[0].revision.as_ref().map(|r| r.id),
        Some(2),
        "text before w:br clear=all must preserve revision"
    );
    assert!(p1.runs[1].break_clear_all);
    assert_eq!(p1.runs[1].revision.as_ref().map(|r| r.id), Some(2));
    assert_eq!(p1.runs[2].text, "추가뒤");
    assert_eq!(p1.runs[2].revision.as_ref().map(|r| r.id), Some(2));

    let RichBlock::Paragraph(p2) = &out.blocks[2] else {
        panic!("expected paragraph 2");
    };
    assert_eq!(p2.runs.len(), 1);
    assert!(p2.runs[0].break_clear_all);
    assert_eq!(p2.runs[0].comment_id, Some(3));
    assert!(
        out.comments.iter().any(|c| c.id == 3),
        "comment spanning only a clear-all break must be retained"
    );
}

#[test]
fn text_wrapping_break_exports_cleanly_across_odt_rtf_hwpx_pdf() {
    let doc = RichDocument {
        blocks: vec![RichBlock::Paragraph(Box::new(RichParagraph {
            runs: vec![
                RichRun {
                    text: "첫줄".to_string(),
                    ..Default::default()
                },
                RichRun {
                    text: "\n".to_string(),
                    break_clear_all: true,
                    ..Default::default()
                },
                RichRun {
                    text: "둘째줄".to_string(),
                    ..Default::default()
                },
            ],
            ..Default::default()
        }))],
        ..Default::default()
    };
    for fmt in [
        DocumentFormat::Odt,
        DocumentFormat::Rtf,
        DocumentFormat::Hwpx,
        DocumentFormat::Pdf,
    ] {
        let bytes = UniversalFormatConverter::encode_rich(&doc, fmt, None)
            .unwrap_or_else(|e| panic!("encode {fmt:?} failed: {e}"));
        assert!(!bytes.is_empty(), "empty bytes for {fmt:?}");
        let decoded = UniversalFormatConverter::decode_rich(&bytes, None)
            .unwrap_or_else(|e| panic!("decode {fmt:?} failed: {e}"));
        let text = match &decoded.content {
            DecodedContent::Document(d) => d
                .blocks
                .iter()
                .filter_map(|b| match b {
                    RichBlock::Paragraph(p) => {
                        Some(p.runs.iter().map(|r| r.text.as_str()).collect::<String>())
                    }
                    _ => None,
                })
                .collect::<Vec<_>>()
                .join("\n"),
            other => panic!("unexpected decoded content for {fmt:?}: {other:?}"),
        };
        assert!(
            text.contains("첫줄") && text.contains("둘째줄"),
            "cross-format {fmt:?} lost text around clear-all break: {text:?}"
        );
    }
}

#[test]
fn docx_text_wrapping_break_preserves_hyperlink_and_non_newline_run_text() {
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
    let doc_rels = br#"<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rIdH1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="https://example.com/docs" TargetMode="External"/>
</Relationships>"#;
    let doc_xml = concat!(
        r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>"#,
        r#"<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body>"#,
        r#"<w:p><w:hyperlink r:id="rIdH1"><w:r><w:t>링크앞</w:t><w:br w:type="textWrapping" w:clear="all"/><w:t>링크뒤</w:t></w:r></w:hyperlink></w:p>"#,
        r#"</w:body></w:document>"#
    );
    let bytes = ZipArchiveCodec::pack(&[
        ("[Content_Types].xml".to_string(), ct.to_vec()),
        ("_rels/.rels".to_string(), rels.to_vec()),
        (
            "word/_rels/document.xml.rels".to_string(),
            doc_rels.to_vec(),
        ),
        ("word/document.xml".to_string(), doc_xml.as_bytes().to_vec()),
    ])
    .expect("pack docx with hyperlink clear-all break");

    let decoded = UniversalFormatConverter::decode_rich(&bytes, Some("link-wrap.docx"))
        .expect("decode link wrap docx");
    let DecodedContent::Document(out) = decoded.content else {
        panic!("expected document");
    };
    let RichBlock::Paragraph(p0) = &out.blocks[0] else {
        panic!("expected paragraph 0");
    };
    assert_eq!(p0.runs.len(), 3, "runs: {:?}", p0.runs);
    assert!(p0.runs[1].break_clear_all);
    for (idx, run) in p0.runs.iter().enumerate() {
        assert_eq!(
            run.link.as_deref(),
            Some("https://example.com/docs"),
            "run {idx} must preserve hyperlink"
        );
    }

    // Re-encoding must keep one continuous hyperlink around the break.
    let reencoded = UniversalFormatConverter::encode_rich(&out, DocumentFormat::Docx, None)
        .expect("reencode docx");
    let entries =
        ZipArchiveCodec::unpack(&reencoded, &ZipSecurityPolicy::default()).expect("unpack");
    let xml = String::from_utf8_lossy(
        &entries
            .iter()
            .find(|e| e.path == "word/document.xml")
            .expect("document.xml")
            .data,
    );
    assert_eq!(
        xml.matches("<w:hyperlink ").count(),
        1,
        "hyperlink must stay continuous across clear-all break, got: {xml}"
    );

    // A RichRun carrying break_clear_all alongside text other than "\n" must not drop its text.
    let mixed = RichDocument {
        blocks: vec![RichBlock::Paragraph(Box::new(RichParagraph {
            runs: vec![
                RichRun {
                    text: "앞줄\n뒷줄".to_string(),
                    break_clear_all: true,
                    ..Default::default()
                },
                RichRun {
                    text: "텍스트만".to_string(),
                    break_clear_all: true,
                    ..Default::default()
                },
            ],
            ..Default::default()
        }))],
        ..Default::default()
    };
    let mixed_bytes =
        UniversalFormatConverter::encode_rich(&mixed, DocumentFormat::Docx, None).expect("encode");
    let mixed_decoded = UniversalFormatConverter::decode_rich(&mixed_bytes, Some("mixed.docx"))
        .expect("decode mixed");
    let DecodedContent::Document(mixed_out) = mixed_decoded.content else {
        panic!("expected document");
    };
    let RichBlock::Paragraph(mp) = &mixed_out.blocks[0] else {
        panic!("expected paragraph");
    };
    let joined: String = mp.runs.iter().map(|r| r.text.as_str()).collect();
    assert!(
        joined.contains("앞줄") && joined.contains("뒷줄") && joined.contains("텍스트만"),
        "break_clear_all run text must not be swallowed, got: {joined:?} (runs: {:?})",
        mp.runs
    );
    assert_eq!(
        mp.runs.iter().filter(|r| r.break_clear_all).count(),
        2,
        "both clear-all breaks must survive roundtrip, got: {:?}",
        mp.runs
    );
}
