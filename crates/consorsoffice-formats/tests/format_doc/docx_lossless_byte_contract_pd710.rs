//! PD-710: byte-exact contract for unchanged top-level DOCX paragraph XML on save.
//!
//! Decodes a DOCX body with several eligible paragraphs, edits one paragraph, saves again and
//! compares the exact `<w:p>...</w:p>` UTF-8 byte slices of every untouched paragraph with the
//! slices extracted from the input `word/document.xml`.

use consorsoffice_formats::{
    DecodedContent, DocumentFormat, RichBlock, UniversalFormatConverter, ZipArchiveCodec,
    ZipSecurityPolicy,
};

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

/// Extracts top-level `<w:p ...>...</w:p>` slices in document order. The test fixtures have flat
/// runs and formatting properties, so the first `</w:p>` after a start tag closes that paragraph.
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

const PARA_PLAIN: &str = concat!(
    "<w:p w14:paraId=\"1A2B3C4D\" w14:textId=\"77777777\" w:rsidR=\"00AA11BB\" w:rsidP=\"00CC22DD\">",
    "<w:pPr><w:contextualSpacing/><w:snapToGrid w:val=\"0\"/></w:pPr>",
    "<w:r w:rsidRPr=\"00EE33FF\"><w:rPr><w:lang w:val=\"en-US\" w:eastAsia=\"ko-KR\"/></w:rPr>",
    "<w:t>바뀌지 않은 원본 문단</w:t></w:r></w:p>"
);

const PARA_LAYOUT: &str = concat!(
    "<w:p w14:paraId=\"11112222\" w:rsidR=\"00112233\">",
    "<w:pPr><w:spacing w:before=\"120\" w:after=\"240\" w:line=\"360\" w:lineRule=\"auto\"/>",
    "<w:ind w:left=\"720\" w:firstLine=\"360\"/><w:jc w:val=\"center\"/>",
    "<w:tabs><w:tab w:val=\"left\" w:pos=\"720\"/></w:tabs></w:pPr>",
    "<w:r><w:rPr><w:b/><w:color w:val=\"1F4E79\"/><w:sz w:val=\"24\"/>",
    "<w:highlight w:val=\"yellow\"/></w:rPr><w:t>서식이 있는 원본 문단</w:t></w:r></w:p>"
);

const PARA_BORDER_SHADE: &str = concat!(
    "<w:p w14:paraId=\"22223333\">",
    "<w:pPr><w:pBdr><w:top w:val=\"single\" w:sz=\"8\" w:space=\"4\" w:color=\"auto\"/></w:pBdr>",
    "<w:shd w:val=\"clear\" w:color=\"auto\" w:fill=\"FFF2CC\"/></w:pPr>",
    "<w:r><w:rPr><w:rFonts w:ascii=\"Arial\" w:hAnsi=\"Arial\" w:eastAsia=\"Malgun Gothic\"/>",
    "<w:lang w:val=\"ko-KR\"/></w:rPr><w:t>테두리와 음영 문단</w:t></w:r></w:p>"
);

const PARA_EDITED: &str = concat!(
    "<w:p w14:paraId=\"99887766\" w:rsidR=\"00FF0011\">",
    "<w:r><w:t>수정될 문단</w:t></w:r></w:p>"
);

const PARA_RUNS_BREAK: &str = concat!(
    "<w:p w14:paraId=\"33334444\" w:rsidR=\"00445566\">",
    "<w:r><w:t>앞부분</w:t></w:r>",
    "<w:r><w:rPr><w:i/></w:rPr><w:t>이탤릭</w:t></w:r>",
    "<w:r><w:t>줄1</w:t><w:br/><w:t>줄2</w:t></w:r></w:p>"
);

#[test]
fn untouched_top_level_paragraphs_keep_exact_original_xml_bytes_when_one_is_edited() {
    let doc_xml = format!(
        concat!(
            "<?xml version=\"1.0\" encoding=\"UTF-8\"?>",
            "<w:document xmlns:w=\"http://schemas.openxmlformats.org/wordprocessingml/2006/main\" ",
            "xmlns:w14=\"http://schemas.microsoft.com/office/word/2010/wordml\">",
            "<w:body>{}<w:sectPr/></w:body></w:document>"
        ),
        [
            PARA_PLAIN,
            PARA_LAYOUT,
            PARA_BORDER_SHADE,
            PARA_EDITED,
            PARA_RUNS_BREAK
        ]
        .concat()
    );
    let original = paragraph_slices(&doc_xml);
    assert_eq!(original.len(), 5);
    assert_eq!(original[0], PARA_PLAIN);
    assert_eq!(original[1], PARA_LAYOUT);
    assert_eq!(original[2], PARA_BORDER_SHADE);
    assert_eq!(original[3], PARA_EDITED);
    assert_eq!(original[4], PARA_RUNS_BREAK);

    let source = build_raw_docx(&doc_xml);
    let decoded =
        UniversalFormatConverter::decode_rich(&source, Some("byte-contract.docx")).unwrap();
    let DecodedContent::Document(mut doc) = decoded.content else {
        panic!("expected document");
    };
    assert_eq!(doc.blocks.len(), 5);
    for (idx, block) in doc.blocks.iter().enumerate() {
        let RichBlock::Paragraph(p) = block else {
            panic!("expected paragraph at {idx}");
        };
        let preserved = p
            .word
            .source_xml
            .as_ref()
            .unwrap_or_else(|| panic!("paragraph {idx} must capture preserved XML"));
        assert_eq!(
            preserved.raw_xml, original[idx],
            "captured XML of paragraph {idx} must equal its source byte slice"
        );
    }

    let RichBlock::Paragraph(edited) = &mut doc.blocks[3] else {
        panic!("expected paragraph");
    };
    edited.runs[0].text = "사용자가 수정한 문단".to_string();

    let saved = UniversalFormatConverter::encode_rich(&doc, DocumentFormat::Docx, None).unwrap();
    let saved_xml = entry_utf8(&saved, "word/document.xml");
    let saved_slices = paragraph_slices(&saved_xml);
    assert_eq!(saved_slices.len(), 5);

    for idx in [0usize, 1, 2, 4] {
        assert_eq!(
            saved_slices[idx].as_bytes(),
            original[idx].as_bytes(),
            "untouched paragraph {idx} must stay byte-identical; saved: {}",
            saved_slices[idx]
        );
    }
    assert_ne!(saved_slices[3], original[3]);
    assert!(
        !saved_slices[3].contains("w14:paraId=\"99887766\""),
        "edited paragraph must not reuse stale raw XML"
    );
    assert!(saved_slices[3].contains("사용자가 수정한 문단"));
    assert!(
        !saved_slices[3].contains("수정될 문단"),
        "edited paragraph must not keep stale original text"
    );
}

#[test]
fn unedited_top_level_paragraphs_all_save_byte_identical() {
    let doc_xml = format!(
        concat!(
            "<?xml version=\"1.0\" encoding=\"UTF-8\"?>",
            "<w:document xmlns:w=\"http://schemas.openxmlformats.org/wordprocessingml/2006/main\" ",
            "xmlns:w14=\"http://schemas.microsoft.com/office/word/2010/wordml\">",
            "<w:body>{}<w:sectPr/></w:body></w:document>"
        ),
        [PARA_PLAIN, PARA_LAYOUT, PARA_BORDER_SHADE, PARA_RUNS_BREAK].concat()
    );
    let original = paragraph_slices(&doc_xml);
    let source = build_raw_docx(&doc_xml);
    let decoded =
        UniversalFormatConverter::decode_rich(&source, Some("unedited-contract.docx")).unwrap();
    let DecodedContent::Document(doc) = decoded.content else {
        panic!("expected document");
    };
    let saved = UniversalFormatConverter::encode_rich(&doc, DocumentFormat::Docx, None).unwrap();
    let saved_xml = entry_utf8(&saved, "word/document.xml");
    let saved_slices = paragraph_slices(&saved_xml);
    assert_eq!(saved_slices.len(), original.len());
    for (idx, (saved_slice, original_slice)) in saved_slices.iter().zip(original.iter()).enumerate()
    {
        assert_eq!(
            saved_slice.as_bytes(),
            original_slice.as_bytes(),
            "paragraph {idx} must stay byte-identical on an unedited save"
        );
    }
}
