use consorsoffice_app::ConsorsOfficeIpcRouter;
use consorsoffice_formats::{base64_codec, ConsorsOfficeError, ZipArchiveCodec, ZipSecurityPolicy};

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
fn ipc_decode_and_save_roundtrip_preserves_untouched_paragraph_and_external_image_relationship() {
    let untouched_p = concat!(
        "<w:p w14:paraId=\"55667788\" w:rsidR=\"00AB12CD\">",
        "<w:pPr><w:contextualSpacing/></w:pPr>",
        "<w:r><w:t>원본 그대로 유지</w:t></w:r></w:p>"
    );
    let edited_p = "<w:p w14:paraId=\"11223344\"><w:r><w:t>변경 전</w:t></w:r></w:p>";
    let ext_rel = "<Relationship Id=\"rIdExt9\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/image\" Target=\"https://remote.invalid/banner.png\" TargetMode=\"External\"/>";
    let ext_p = concat!(
        "<w:p><w:r><w:drawing><wp:inline><wp:extent cx=\"1905000\" cy=\"952500\"/>",
        "<wp:docPr id=\"9\" name=\"Ext9\" descr=\"외부 배너\"/>",
        "<a:graphic><a:graphicData uri=\"http://schemas.openxmlformats.org/drawingml/2006/picture\">",
        "<pic:pic><pic:nvPicPr><pic:cNvPr id=\"9\" name=\"ext9\"/><pic:cNvPicPr/></pic:nvPicPr>",
        "<pic:blipFill><a:blip r:link=\"rIdExt9\"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>",
        "<pic:spPr><a:xfrm><a:off x=\"0\" y=\"0\"/><a:ext cx=\"1905000\" cy=\"952500\"/></a:xfrm>",
        "<a:prstGeom prst=\"rect\"><a:avLst/></a:prstGeom></pic:spPr></pic:pic>",
        "</a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>"
    );
    let doc_xml = format!(
        concat!(
            "<?xml version=\"1.0\" encoding=\"UTF-8\"?>",
            "<w:document xmlns:w=\"http://schemas.openxmlformats.org/wordprocessingml/2006/main\" ",
            "xmlns:w14=\"http://schemas.microsoft.com/office/word/2010/wordml\" ",
            "xmlns:r=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships\" ",
            "xmlns:wp=\"http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing\" ",
            "xmlns:a=\"http://schemas.openxmlformats.org/drawingml/2006/main\" ",
            "xmlns:pic=\"http://schemas.openxmlformats.org/drawingml/2006/picture\">",
            "<w:body>{untouched_p}{edited_p}{ext_p}<w:sectPr/></w:body></w:document>"
        ),
        untouched_p = untouched_p,
        edited_p = edited_p,
        ext_p = ext_p
    );
    let docx = build_raw_docx(&doc_xml, ext_rel);

    // 1. Decode via IPC.
    let decode_req = format!(
        "{{\"action\":\"decode\",\"fileName\":\"sample.docx\",\"sourceBase64\":\"{}\"}}",
        base64_codec::encode(&docx)
    );
    let decoded_raw =
        ConsorsOfficeIpcRouter::dispatch("convert_document_format", &decode_req).unwrap();
    let decoded_val: serde_json::Value = serde_json::from_str(&decoded_raw).unwrap();
    let blocks = decoded_val["blocks"].as_array().unwrap();
    assert_eq!(blocks.len(), 3);
    assert_eq!(blocks[0]["sourceXml"], untouched_p);
    assert!(blocks[0]["sourceFp"]
        .as_str()
        .is_some_and(|s| s.len() == 16));
    assert_eq!(blocks[2]["type"], "externalImage");
    assert_eq!(blocks[2]["blocked"], true);
    assert_eq!(blocks[2]["target"], "https://remote.invalid/banner.png");

    // 2. Edit paragraph 1 in JSON, leave paragraph 0 and externalImage untouched, save back to DOCX.
    let mut save_blocks = blocks.clone();
    save_blocks[1]["runs"][0]["text"] = serde_json::Value::String("변경 후".to_string());
    let save_req = serde_json::json!({
        "sourceFormat": "docx",
        "targetFormat": "docx",
        "title": "sample",
        "blocks": save_blocks,
    })
    .to_string();
    let saved_raw = ConsorsOfficeIpcRouter::dispatch("convert_document_format", &save_req).unwrap();
    let saved_val: serde_json::Value = serde_json::from_str(&saved_raw).unwrap();
    let out_bytes = base64_codec::decode(saved_val["convertedBase64"].as_str().unwrap()).unwrap();

    let out_doc_xml = entry_utf8(&out_bytes, "word/document.xml");
    let out_rels_xml = entry_utf8(&out_bytes, "word/_rels/document.xml.rels");
    assert!(
        out_doc_xml.contains(untouched_p),
        "IPC save must preserve untouched paragraph verbatim"
    );
    assert!(
        !out_doc_xml.contains("w14:paraId=\"11223344\""),
        "edited paragraph must drop stale XML"
    );
    assert!(out_doc_xml.contains("변경 후"));
    assert!(out_doc_xml.contains("r:link=\"rIdExtImg1\""));
    assert!(out_rels_xml.contains("TargetMode=\"External\""));
    assert!(out_rels_xml.contains("https://remote.invalid/banner.png"));
}

#[test]
fn ipc_upload_compression_gate_blocks_zip_bomb_on_decode_and_security_audit() {
    let bomb =
        ZipArchiveCodec::pack_deflate(&[("word/document.xml".to_string(), vec![0u8; 512 * 1024])])
            .unwrap();
    let b64 = base64_codec::encode(&bomb);

    let decode_req =
        format!("{{\"action\":\"decode\",\"fileName\":\"bomb.docx\",\"sourceBase64\":\"{b64}\"}}");
    let err = ConsorsOfficeIpcRouter::dispatch("convert_document_format", &decode_req);
    assert!(
        matches!(
            err,
            Err(ConsorsOfficeError::DecompressionBombDetected { .. })
        ),
        "expected compression gate rejection on decode, got {err:?}"
    );

    let audit_req = format!("{{\"fileName\":\"bomb.docx\",\"containerBase64\":\"{b64}\"}}");
    let audit_err = ConsorsOfficeIpcRouter::dispatch("audit_security", &audit_req);
    assert!(
        matches!(
            audit_err,
            Err(ConsorsOfficeError::DecompressionBombDetected { .. })
        ),
        "expected compression gate rejection on audit_security, got {audit_err:?}"
    );
}
