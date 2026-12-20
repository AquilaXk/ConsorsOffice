use consorsoffice_formats::doc_invariants::check_rich_document_invariants;
use consorsoffice_formats::ingest_gate::{check_upload_compression_gate, IngestGatePolicy};
use consorsoffice_formats::{
    CellMerge, ConsorsOfficeError, DecodedContent, DocumentFormat, RichBlock, RichDocument,
    RichExternalImage, RichParagraph, RichRun, RichTable, UniversalFormatConverter,
    ZipArchiveCodec, ZipSecurityPolicy,
};

fn build_raw_docx(document_xml: &str, extra_rels: &str) -> Vec<u8> {
    let ct = concat!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\"?>",
        "<Types xmlns=\"http://schemas.openxmlformats.org/package/2006/content-types\">",
        "<Default Extension=\"rels\" ContentType=\"application/vnd.openxmlformats-package.relationships+xml\"/>",
        "<Default Extension=\"xml\" ContentType=\"application/xml\"/>",
        "<Override PartName=\"/word/document.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml\"/>",
        "<Override PartName=\"/word/styles.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml\"/>",
        "</Types>"
    );
    let root_rels = concat!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\"?>",
        "<Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\">",
        "<Relationship Id=\"rId1\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument\" Target=\"word/document.xml\"/>",
        "</Relationships>"
    );
    let doc_rels = format!(
        concat!(
            "<?xml version=\"1.0\" encoding=\"UTF-8\"?>",
            "<Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\">",
            "<Relationship Id=\"rId1\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles\" Target=\"styles.xml\"/>",
            "{extra_rels}",
            "</Relationships>"
        ),
        extra_rels = extra_rels
    );
    let styles = concat!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\"?>",
        "<w:styles xmlns:w=\"http://schemas.openxmlformats.org/wordprocessingml/2006/main\">",
        "<w:style w:type=\"paragraph\" w:default=\"1\" w:styleId=\"Normal\"><w:name w:val=\"Normal\"/></w:style>",
        "</w:styles>"
    );
    ZipArchiveCodec::pack_compressed(&[
        ("[Content_Types].xml".to_string(), ct.as_bytes().to_vec()),
        ("_rels/.rels".to_string(), root_rels.as_bytes().to_vec()),
        (
            "word/document.xml".to_string(),
            document_xml.as_bytes().to_vec(),
        ),
        (
            "word/_rels/document.xml.rels".to_string(),
            doc_rels.as_bytes().to_vec(),
        ),
        ("word/styles.xml".to_string(), styles.as_bytes().to_vec()),
    ])
    .expect("pack raw docx")
}

fn entry_utf8(docx: &[u8], path: &str) -> String {
    let entries = ZipArchiveCodec::unpack(docx, &ZipSecurityPolicy::default()).expect("unpack");
    let entry = entries
        .iter()
        .find(|e| e.path == path)
        .unwrap_or_else(|| panic!("missing entry {path}"));
    String::from_utf8(entry.data.clone()).expect("utf8")
}

#[test]
fn docx_lossless_preserves_untouched_paragraph_xml_verbatim_and_regenerates_edited() {
    let para_untouched = concat!(
        "<w:p w14:paraId=\"1A2B3C4D\" w14:textId=\"77777777\" w:rsidR=\"00AA11BB\" w:rsidP=\"00CC22DD\">",
        "<w:pPr><w:contextualSpacing/><w:snapToGrid w:val=\"0\"/></w:pPr>",
        "<w:r w:rsidRPr=\"00EE33FF\"><w:rPr><w:lang w:val=\"en-US\" w:eastAsia=\"ko-KR\"/></w:rPr>",
        "<w:t>바뀌지 않은 원본 문단</w:t></w:r></w:p>"
    );
    let para_edited = concat!(
        "<w:p w14:paraId=\"99887766\" w:rsidR=\"00FF0011\">",
        "<w:r><w:t>수정될 문단</w:t></w:r></w:p>"
    );
    let doc_xml = format!(
        concat!(
            "<?xml version=\"1.0\" encoding=\"UTF-8\"?>",
            "<w:document xmlns:w=\"http://schemas.openxmlformats.org/wordprocessingml/2006/main\" ",
            "xmlns:w14=\"http://schemas.microsoft.com/office/word/2010/wordml\">",
            "<w:body>{para_untouched}{para_edited}<w:sectPr/></w:body></w:document>"
        ),
        para_untouched = para_untouched,
        para_edited = para_edited
    );
    let src = build_raw_docx(&doc_xml, "");
    let decoded = UniversalFormatConverter::decode_rich(&src, Some("lossless.docx")).unwrap();
    let DecodedContent::Document(mut doc) = decoded.content else {
        panic!("expected document");
    };
    assert_eq!(doc.blocks.len(), 2);

    // Edit only the second paragraph; leave the first untouched.
    if let RichBlock::Paragraph(p) = &mut doc.blocks[1] {
        p.runs[0].text = "사용자가 수정한 문단".to_string();
    } else {
        panic!("expected paragraph");
    }

    let saved = UniversalFormatConverter::encode_rich(&doc, DocumentFormat::Docx, None).unwrap();
    let out_xml = entry_utf8(&saved, "word/document.xml");

    assert!(
        out_xml.contains(para_untouched),
        "untouched paragraph XML bytes must be preserved verbatim; got:\n{out_xml}"
    );
    assert!(
        !out_xml.contains("w14:paraId=\"99887766\""),
        "edited paragraph must not reuse stale raw XML"
    );
    assert!(
        out_xml.contains("사용자가 수정한 문단"),
        "edited paragraph must carry updated text"
    );
}

#[test]
fn docx_lossless_falls_back_cleanly_for_custom_styled_paragraphs() {
    let custom_styles = concat!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\"?>",
        "<w:styles xmlns:w=\"http://schemas.openxmlformats.org/wordprocessingml/2006/main\">",
        "<w:style w:type=\"paragraph\" w:default=\"1\" w:styleId=\"Normal\"><w:name w:val=\"Normal\"/></w:style>",
        "<w:style w:type=\"paragraph\" w:customStyle=\"1\" w:styleId=\"LegacyCustomStyle\"><w:name w:val=\"회사 본문\"/><w:rPr><w:b/></w:rPr></w:style>",
        "</w:styles>"
    );
    let doc_xml = concat!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\"?>",
        "<w:document xmlns:w=\"http://schemas.openxmlformats.org/wordprocessingml/2006/main\" ",
        "xmlns:w14=\"http://schemas.microsoft.com/office/word/2010/wordml\">",
        "<w:body><w:p w14:paraId=\"AABBCCDD\"><w:pPr><w:pStyle w:val=\"LegacyCustomStyle\"/></w:pPr>",
        "<w:r><w:t>커스텀 스타일 문단</w:t></w:r></w:p><w:sectPr/></w:body></w:document>"
    );
    let ct = concat!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\"?>",
        "<Types xmlns=\"http://schemas.openxmlformats.org/package/2006/content-types\">",
        "<Default Extension=\"rels\" ContentType=\"application/vnd.openxmlformats-package.relationships+xml\"/>",
        "<Default Extension=\"xml\" ContentType=\"application/xml\"/>",
        "<Override PartName=\"/word/document.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml\"/>",
        "<Override PartName=\"/word/styles.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml\"/>",
        "</Types>"
    );
    let root_rels = concat!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\"?>",
        "<Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\">",
        "<Relationship Id=\"rId1\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument\" Target=\"word/document.xml\"/>",
        "</Relationships>"
    );
    let doc_rels = concat!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\"?>",
        "<Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\">",
        "<Relationship Id=\"rId1\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles\" Target=\"styles.xml\"/>",
        "</Relationships>"
    );
    let src = ZipArchiveCodec::pack_compressed(&[
        ("[Content_Types].xml".to_string(), ct.as_bytes().to_vec()),
        ("_rels/.rels".to_string(), root_rels.as_bytes().to_vec()),
        ("word/document.xml".to_string(), doc_xml.as_bytes().to_vec()),
        (
            "word/_rels/document.xml.rels".to_string(),
            doc_rels.as_bytes().to_vec(),
        ),
        (
            "word/styles.xml".to_string(),
            custom_styles.as_bytes().to_vec(),
        ),
    ])
    .unwrap();
    let decoded = UniversalFormatConverter::decode_rich(&src, Some("custom-style.docx")).unwrap();
    let DecodedContent::Document(doc) = decoded.content else {
        panic!("expected document");
    };
    let saved = UniversalFormatConverter::encode_rich(&doc, DocumentFormat::Docx, None).unwrap();
    let out_doc_xml = entry_utf8(&saved, "word/document.xml");
    let out_styles_xml = entry_utf8(&saved, "word/styles.xml");
    assert!(
        !out_doc_xml.contains("LegacyCustomStyle"),
        "must not emit orphaned original custom styleId; got:\n{out_doc_xml}"
    );
    assert!(
        out_doc_xml.contains("EoStyle1") && out_styles_xml.contains("EoStyle1"),
        "custom-styled paragraph must bind to regenerated EoStyle1"
    );
}

#[test]
fn docx_external_linked_image_is_blocked_and_relationship_preserved_on_save() {
    let target_url = "https://tracker.invalid/pixel.png?id=42&amp;src=doc";
    let decoded_url = "https://tracker.invalid/pixel.png?id=42&src=doc";
    let ext_rel = format!(
        "<Relationship Id=\"rIdExt1\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/image\" Target=\"{target_url}\" TargetMode=\"External\"/>"
    );
    let doc_xml = concat!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\"?>",
        "<w:document xmlns:w=\"http://schemas.openxmlformats.org/wordprocessingml/2006/main\" ",
        "xmlns:r=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships\" ",
        "xmlns:wp=\"http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing\" ",
        "xmlns:a=\"http://schemas.openxmlformats.org/drawingml/2006/main\" ",
        "xmlns:pic=\"http://schemas.openxmlformats.org/drawingml/2006/picture\">",
        "<w:body>",
        "<w:p><w:r><w:t>본문 앞</w:t></w:r></w:p>",
        "<w:p><w:r><w:drawing><wp:inline><wp:extent cx=\"1905000\" cy=\"952500\"/>",
        "<wp:docPr id=\"7\" name=\"External 1\" descr=\"외부 로고\"/>",
        "<a:graphic><a:graphicData uri=\"http://schemas.openxmlformats.org/drawingml/2006/picture\">",
        "<pic:pic><pic:nvPicPr><pic:cNvPr id=\"7\" name=\"ext\"/><pic:cNvPicPr/></pic:nvPicPr>",
        "<pic:blipFill><a:blip r:link=\"rIdExt1\"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>",
        "<pic:spPr><a:xfrm><a:off x=\"0\" y=\"0\"/><a:ext cx=\"1905000\" cy=\"952500\"/></a:xfrm>",
        "<a:prstGeom prst=\"rect\"><a:avLst/></a:prstGeom></pic:spPr></pic:pic>",
        "</a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>",
        "<w:sectPr/></w:body></w:document>"
    );

    let src = build_raw_docx(doc_xml, &ext_rel);
    let decoded = UniversalFormatConverter::decode_rich(&src, Some("external.docx")).unwrap();
    assert!(
        decoded
            .warnings
            .iter()
            .any(|w| w.contains("외부 연결 그림의 자동 다운로드를 차단")),
        "expected external image block warning, got: {:?}",
        decoded.warnings
    );

    let DecodedContent::Document(doc) = decoded.content else {
        panic!("expected document");
    };
    assert_eq!(doc.blocks.len(), 2);
    let RichBlock::ExternalImage(ext) = &doc.blocks[1] else {
        panic!("expected ExternalImage block, got {:?}", doc.blocks[1]);
    };
    assert_eq!(ext.target(), decoded_url);
    assert_eq!(ext.alt(), "외부 로고");
    assert_eq!(ext.display_emu(), (1_905_000, 952_500));

    // Re-save to DOCX: no embedded media downloaded, external relationship preserved verbatim.
    let saved = UniversalFormatConverter::encode_rich(&doc, DocumentFormat::Docx, None).unwrap();
    let entries = ZipArchiveCodec::unpack(&saved, &ZipSecurityPolicy::default()).unwrap();
    assert!(
        !entries.iter().any(|e| e.path.starts_with("word/media/")),
        "external image must never download or embed media bytes"
    );
    let rels_xml = entry_utf8(&saved, "word/_rels/document.xml.rels");
    assert!(rels_xml.contains("TargetMode=\"External\""));
    assert!(rels_xml.contains(target_url));
    let out_doc_xml = entry_utf8(&saved, "word/document.xml");
    assert!(out_doc_xml.contains("r:link=\"rIdExtImg1\""));

    // Roundtrip re-open preserves the blocked external image cleanly.
    let reopened = UniversalFormatConverter::decode_rich(&saved, Some("external.docx")).unwrap();
    let DecodedContent::Document(doc2) = reopened.content else {
        panic!("expected document");
    };
    let RichBlock::ExternalImage(ext2) = &doc2.blocks[1] else {
        panic!("expected ExternalImage after roundtrip");
    };
    assert_eq!(ext2.target(), decoded_url);
    assert_eq!(ext2.alt(), "외부 로고");

    // Non-DOCX formats emit safe placeholder text without the raw URL.
    let txt = String::from_utf8(
        UniversalFormatConverter::encode_rich(&doc, DocumentFormat::Txt, None).unwrap(),
    )
    .unwrap();
    assert!(txt.contains("[외부 그림 차단됨: 외부 로고]"));
    assert!(!txt.contains("tracker.invalid"));

    let md = String::from_utf8(
        UniversalFormatConverter::encode_rich(&doc, DocumentFormat::Markdown, None).unwrap(),
    )
    .unwrap();
    assert!(md.contains("외부 그림 차단됨: 외부 로고"));
    assert!(!md.contains("tracker.invalid"));
}

#[test]
fn ingest_compression_gate_and_document_invariants_fail_closed() {
    // 1. Deflated ZIP bomb rejected before decoding.
    let bomb =
        ZipArchiveCodec::pack_deflate(&[("word/document.xml".to_string(), vec![0u8; 512 * 1024])])
            .unwrap();
    assert!(bomb.len() < 4096);
    assert!(matches!(
        UniversalFormatConverter::decode_rich(&bomb, Some("bomb.docx")),
        Err(ConsorsOfficeError::DecompressionBombDetected { .. })
    ));

    // 2. Aggregate multi-entry bomb (20 entries of 60 KiB zeros -> each under 64 KiB single check,
    //    total 1.2 MiB > 1 MiB aggregate threshold with ratio > 500:1) fails closed.
    let multi_entries: Vec<(String, Vec<u8>)> = (0..20)
        .map(|i| (format!("word/part{i}.xml"), vec![0u8; 60 * 1024]))
        .collect();
    let multi_bomb = ZipArchiveCodec::pack_deflate(&multi_entries).unwrap();
    assert!(matches!(
        check_upload_compression_gate(&multi_bomb, &IngestGatePolicy::for_open()),
        Err(ConsorsOfficeError::DecompressionBombDetected { .. })
    ));

    // 3. Engine-layer document invariants reject broken structures.
    let bad_link_doc = RichDocument {
        blocks: vec![RichBlock::Paragraph(RichParagraph {
            runs: vec![RichRun {
                text: "xss".to_string(),
                link: Some("javascript:alert(1)".to_string()),
                ..RichRun::default()
            }],
            ..RichParagraph::default()
        })],
        ..RichDocument::default()
    };
    assert!(matches!(
        check_rich_document_invariants(&bad_link_doc),
        Err(ConsorsOfficeError::SecurityViolation(_))
    ));

    let bad_heading_doc = RichDocument {
        blocks: vec![RichBlock::Paragraph(RichParagraph {
            runs: vec![RichRun::plain("invalid heading")],
            heading_level: 9,
            ..RichParagraph::default()
        })],
        ..RichDocument::default()
    };
    assert!(matches!(
        UniversalFormatConverter::encode_rich(&bad_heading_doc, DocumentFormat::Docx, None),
        Err(ConsorsOfficeError::CorruptedContainer(_))
    ));

    let mut bad_table = RichTable::from(vec![vec!["a".to_string()]]);
    bad_table.merges = vec![CellMerge {
        row: 0,
        col: 0,
        row_span: 2,
        col_span: 1,
    }];
    let bad_tbl_doc = RichDocument {
        blocks: vec![RichBlock::Table(bad_table)],
        ..RichDocument::default()
    };
    assert!(check_rich_document_invariants(&bad_tbl_doc).is_err());

    // Valid external image document passes invariants.
    let ok_doc = RichDocument {
        title: "안전".to_string(),
        blocks: vec![RichBlock::ExternalImage(Box::new(
            RichExternalImage::new("https://example.com/a.png", "외부").unwrap(),
        ))],
        ..RichDocument::default()
    };
    let report = check_rich_document_invariants(&ok_doc).unwrap();
    assert_eq!(report.external_images_checked, 1);
}
