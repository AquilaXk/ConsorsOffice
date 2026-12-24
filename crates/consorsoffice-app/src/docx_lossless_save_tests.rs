//! PD-710: DOCX lossless paragraph bytes through the structured open/save path.
//!
//! Decodes a raw DOCX through the IPC router, saves the decode response's `blocks` back as DOCX
//! (the path the editor uses) and compares untouched top-level `<w:p>` slices with the input
//! `word/document.xml` bytes.

use consorsoffice_formats::{
    DocumentFormat, UniversalFormatConverter, ZipArchiveCodec, ZipSecurityPolicy,
};

use crate::ConsorsOfficeIpcRouter;

fn build_raw_docx(document_xml: &str) -> Vec<u8> {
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

fn paragraph_slices(xml: &str) -> Vec<&str> {
    let bytes = xml.as_bytes();
    let mut out = Vec::new();
    let mut pos = 0usize;
    while let Some(rel) = xml[pos..].find("<w:p") {
        let start = pos + rel;
        let boundary = bytes.get(start + 4).copied();
        if !matches!(
            boundary,
            Some(b'>') | Some(b' ') | Some(b'\t') | Some(b'\r') | Some(b'\n') | Some(b'/')
        ) {
            pos = start + 4;
            continue;
        }
        let gt = xml[start..].find('>').expect("w:p start tag end") + start;
        if bytes[gt - 1] == b'/' {
            out.push(&xml[start..=gt]);
            pos = gt + 1;
            continue;
        }
        let close = xml[gt + 1..].find("</w:p>").expect("w:p closing tag") + gt + 1;
        let end = close + "</w:p>".len();
        out.push(&xml[start..end]);
        pos = end;
    }
    out
}

fn decode_request(file: &str, bytes: &[u8]) -> String {
    format!(
        "{{\"action\":\"decode\",\"fileName\":\"{file}\",\"sourceBase64\":\"{}\"}}",
        ConsorsOfficeIpcRouter::encode_base64(bytes)
    )
}

fn unedited_save_payload(decode_response: &str, target: &str) -> String {
    let blocks = decode_response
        .find("\"blocks\":[")
        .expect("decode response has blocks");
    let body = &decode_response[blocks..decode_response.len() - 1];
    format!("{{\"targetFormat\":\"{target}\",\"title\":\"contract\",{body}}}")
}

fn save(payload: &str) -> String {
    ConsorsOfficeIpcRouter::dispatch("convert_document_format", payload).unwrap()
}

fn converted_bytes(response: &str) -> Vec<u8> {
    let start = response
        .find("\"convertedBase64\":\"")
        .expect("save response has bytes")
        + 19;
    let end = start + response[start..].find('"').expect("base64 end");
    ConsorsOfficeIpcRouter::decode_base64(&response[start..end]).unwrap()
}

const PARA_PLAIN: &str = concat!(
    "<w:p w14:paraId=\"1A2B3C4D\" w:rsidR=\"00AA11BB\">",
    "<w:pPr><w:contextualSpacing/></w:pPr>",
    "<w:r><w:rPr><w:lang w:val=\"en-US\" w:eastAsia=\"ko-KR\"/></w:rPr>",
    "<w:t>바뀌지 않은 원본 문단</w:t></w:r></w:p>"
);

const PARA_FORMATTED: &str = concat!(
    "<w:p w14:paraId=\"11112222\" w:rsidR=\"00112233\">",
    "<w:pPr><w:spacing w:before=\"120\" w:after=\"240\" w:line=\"360\" w:lineRule=\"auto\"/>",
    "<w:ind w:left=\"720\"/><w:jc w:val=\"center\"/></w:pPr>",
    "<w:r><w:rPr><w:b/><w:color w:val=\"1F4E79\"/><w:sz w:val=\"24\"/></w:rPr>",
    "<w:t>서식이 있는 원본 문단</w:t></w:r></w:p>"
);

const PARA_TARGET: &str = concat!(
    "<w:p w14:paraId=\"99887766\" w:rsidR=\"00FF0011\">",
    "<w:r><w:t>수정될 문단</w:t></w:r></w:p>"
);

const PARA_LAST: &str = concat!(
    "<w:p w14:paraId=\"33334444\" w:rsidR=\"00445566\">",
    "<w:r><w:t>마지막 원본 문단</w:t></w:r></w:p>"
);

#[test]
fn structured_roundtrip_saves_untouched_docx_paragraphs_byte_identical() {
    let doc_xml = format!(
        concat!(
            "<?xml version=\"1.0\" encoding=\"UTF-8\"?>",
            "<w:document xmlns:w=\"http://schemas.openxmlformats.org/wordprocessingml/2006/main\" ",
            "xmlns:w14=\"http://schemas.microsoft.com/office/word/2010/wordml\">",
            "<w:body>{}<w:sectPr/></w:body></w:document>"
        ),
        [PARA_PLAIN, PARA_FORMATTED, PARA_TARGET, PARA_LAST].concat()
    );
    let original = paragraph_slices(&doc_xml);
    assert_eq!(original.len(), 4);
    let source = build_raw_docx(&doc_xml);

    // 1. Unedited structured save: every paragraph stays byte-identical.
    let opened = ConsorsOfficeIpcRouter::dispatch(
        "convert_document_format",
        &decode_request("c.docx", &source),
    )
    .unwrap();
    assert!(opened.contains("\"sourceXml\":"));
    assert!(opened.contains("\"sourceFp\":"));
    let saved = save(&unedited_save_payload(
        &opened,
        DocumentFormat::Docx.extension(),
    ));
    let saved_xml = entry_utf8(&converted_bytes(&saved), "word/document.xml");
    let saved_slices = paragraph_slices(&saved_xml);
    assert_eq!(saved_slices.len(), original.len());
    for (idx, (got, want)) in saved_slices.iter().zip(original.iter()).enumerate() {
        assert_eq!(
            got.as_bytes(),
            want.as_bytes(),
            "unedited structured save changed paragraph {idx}: {got}"
        );
    }

    // 2. Edit only the third paragraph's visible text while its cached sourceXml stays stale.
    let edited = opened.replacen("수정될 문단", "사용자가 수정한 문단", 1);
    assert_ne!(edited, opened);
    let saved = save(&unedited_save_payload(
        &edited,
        DocumentFormat::Docx.extension(),
    ));
    let saved_xml = entry_utf8(&converted_bytes(&saved), "word/document.xml");
    let saved_slices = paragraph_slices(&saved_xml);
    assert_eq!(saved_slices.len(), original.len());
    for idx in [0usize, 1, 3] {
        assert_eq!(
            saved_slices[idx].as_bytes(),
            original[idx].as_bytes(),
            "untouched paragraph {idx} must stay byte-identical after editing another; got: {}",
            saved_slices[idx]
        );
    }
    assert_ne!(saved_slices[2], original[2]);
    assert!(!saved_slices[2].contains("w14:paraId=\"99887766\""));
    assert!(saved_slices[2].contains("사용자가 수정한 문단"));
    assert!(!saved_slices[2].contains("수정될 문단"));

    // 3. The reopened saved document still decodes the four paragraphs in order.
    let reopened =
        UniversalFormatConverter::decode_rich(&converted_bytes(&saved), Some("c.docx")).unwrap();
    let consorsoffice_formats::DecodedContent::Document(doc) = reopened.content else {
        panic!("expected document");
    };
    assert_eq!(doc.blocks.len(), 4);
}
