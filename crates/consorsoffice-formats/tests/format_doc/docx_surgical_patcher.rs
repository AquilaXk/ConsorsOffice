//! Phase 1: DOCX Package-Preserving Surgical ZIP/XML Patcher tests.
//!
//! Covers:
//! - Byte-for-byte preservation of auxiliary ZIP parts (`styles.xml`, `numbering.xml`,
//!   `theme1.xml`, `fontTable.xml`, `webSettings.xml`, `settings.xml`, `footnotes.xml`,
//!   `endnotes.xml`, `comments.xml`, `document.xml.rels`, `docProps/app.xml`, `customXml/*`)
//!   and untouched `<w:p>`/`<w:tbl>` blocks (including Korean localized style IDs, `w:numPr`,
//!   `w:hyperlink`, bookmarks, comments, footnotes, SDTs).
//! - Surgical cell-level `<w:tbl>` text patching preserving `<w:tblPr>`, `<w:tblGrid>`,
//!   `<w:trPr>`, `<w:tcPr>`, `<w:pPr>`, `<w:rPr>` and escaping whitespace/XML chars.
//! - Collision-free monotonic ID allocation (`rIdN`, `w:id`) when appending hyperlinks,
//!   comments, bookmarks, and Track Changes (`<w:ins>/<w:del>`).
//! - Fail-Closed adversarial bounds (16 MiB auxiliary package cap, 512 KiB single table cap,
//!   XML injection in cell text, deeply nested/corrupt table XML).

use std::collections::HashSet;

use consorsoffice_formats::{
    DecodedContent, DocumentFormat, RichBlock, RichComment, RichNoteKind, RichRevision,
    RichRevisionKind, RichRun, UniversalFormatConverter, ZipArchiveCodec, ZipSecurityPolicy,
};

fn build_rich_source_docx(body_inner: &str) -> (Vec<u8>, Vec<(&'static str, String)>) {
    let ct = concat!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>",
        "<Types xmlns=\"http://schemas.openxmlformats.org/package/2006/content-types\">",
        "<Default Extension=\"rels\" ContentType=\"application/vnd.openxmlformats-package.relationships+xml\"/>",
        "<Default Extension=\"xml\" ContentType=\"application/xml\"/>",
        "<Override PartName=\"/word/document.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml\"/>",
        "<Override PartName=\"/word/styles.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml\"/>",
        "<Override PartName=\"/word/numbering.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml\"/>",
        "<Override PartName=\"/word/theme/theme1.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.theme+xml\"/>",
        "<Override PartName=\"/word/fontTable.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.wordprocessingml.fontTable+xml\"/>",
        "<Override PartName=\"/word/webSettings.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.wordprocessingml.webSettings+xml\"/>",
        "<Override PartName=\"/word/settings.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml\"/>",
        "<Override PartName=\"/word/footnotes.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.wordprocessingml.footnotes+xml\"/>",
        "<Override PartName=\"/word/endnotes.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.wordprocessingml.endnotes+xml\"/>",
        "<Override PartName=\"/word/comments.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.wordprocessingml.comments+xml\"/>",
        "<Override PartName=\"/docProps/core.xml\" ContentType=\"application/vnd.openxmlformats-package.core-properties+xml\"/>",
        "<Override PartName=\"/docProps/app.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.extended-properties+xml\"/>",
        "</Types>"
    )
    .to_string();

    let root_rels = concat!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>",
        "<Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\">",
        "<Relationship Id=\"rId1\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument\" Target=\"word/document.xml\"/>",
        "<Relationship Id=\"rId2\" Type=\"http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties\" Target=\"docProps/core.xml\"/>",
        "<Relationship Id=\"rId3\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties\" Target=\"docProps/app.xml\"/>",
        "</Relationships>"
    )
    .to_string();

    let doc_rels = concat!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>",
        "<Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\">",
        "<Relationship Id=\"rId1\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles\" Target=\"styles.xml\"/>",
        "<Relationship Id=\"rId2\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering\" Target=\"numbering.xml\"/>",
        "<Relationship Id=\"rId3\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme\" Target=\"theme/theme1.xml\"/>",
        "<Relationship Id=\"rId4\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/fontTable\" Target=\"fontTable.xml\"/>",
        "<Relationship Id=\"rId5\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/webSettings\" Target=\"webSettings.xml\"/>",
        "<Relationship Id=\"rId6\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/settings\" Target=\"settings.xml\"/>",
        "<Relationship Id=\"rId7\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/footnotes\" Target=\"footnotes.xml\"/>",
        "<Relationship Id=\"rId8\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/endnotes\" Target=\"endnotes.xml\"/>",
        "<Relationship Id=\"rId9\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/comments\" Target=\"comments.xml\"/>",
        "<Relationship Id=\"rId10\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink\" Target=\"https://example.com/clause-1\" TargetMode=\"External\"/>",
        "<Relationship Id=\"rId11\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink\" Target=\"https://example.com/clause-2\" TargetMode=\"External\"/>",
        "<Relationship Id=\"rId12\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/customXml\" Target=\"../customXml/item1.xml\"/>",
        "</Relationships>"
    )
    .to_string();

    let styles = concat!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>",
        "<w:styles xmlns:w=\"http://schemas.openxmlformats.org/wordprocessingml/2006/main\">",
        "<w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii=\"Malgun Gothic\" w:eastAsia=\"Malgun Gothic\" w:hAnsi=\"Malgun Gothic\"/>",
        "<w:sz w:val=\"20\"/><w:lang w:val=\"en-US\" w:eastAsia=\"ko-KR\"/></w:rPr></w:rPrDefault></w:docDefaults>",
        "<w:style w:type=\"paragraph\" w:default=\"1\" w:styleId=\"Normal\"><w:name w:val=\"Normal\"/></w:style>",
        "<w:style w:type=\"paragraph\" w:styleId=\"1\"><w:name w:val=\"heading 1\"/><w:pPr><w:outlineLvl w:val=\"0\"/></w:pPr><w:rPr><w:b/><w:sz w:val=\"32\"/></w:rPr></w:style>",
        "<w:style w:type=\"paragraph\" w:styleId=\"a3\"><w:name w:val=\"List Paragraph\"/><w:pPr><w:contextualSpacing/></w:pPr></w:style>",
        "<w:style w:type=\"paragraph\" w:styleId=\"Title\"><w:name w:val=\"Title\"/><w:rPr><w:sz w:val=\"44\"/></w:rPr></w:style>",
        "<w:style w:type=\"paragraph\" w:customStyle=\"1\" w:styleId=\"EoStyle1\"><w:name w:val=\"계약 본문\"/><w:rPr><w:color w:val=\"1F4E79\"/></w:rPr></w:style>",
        "<w:style w:type=\"character\" w:styleId=\"a5\"><w:name w:val=\"Emphasis\"/><w:rPr><w:i/></w:rPr></w:style>",
        "<w:style w:type=\"character\" w:styleId=\"Hyperlink\"><w:name w:val=\"Hyperlink\"/><w:rPr><w:color w:val=\"0563C1\"/><w:u w:val=\"single\"/></w:rPr></w:style>",
        "<w:style w:type=\"table\" w:styleId=\"GridTable4-Accent1\"><w:name w:val=\"Grid Table 4 - Accent 1\"/></w:style>",
        "</w:styles>"
    )
    .to_string();

    let numbering = concat!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>",
        "<w:numbering xmlns:w=\"http://schemas.openxmlformats.org/wordprocessingml/2006/main\">",
        "<w:abstractNum w:abstractNumId=\"7\"><w:multiLevelType w:val=\"hybridMultilevel\"/>",
        "<w:lvl w:ilvl=\"0\"><w:start w:val=\"1\"/><w:numFmt w:val=\"decimal\"/><w:lvlText w:val=\"%1.\"/><w:lvlJc w:val=\"left\"/>",
        "<w:pPr><w:ind w:left=\"720\" w:hanging=\"360\"/></w:pPr></w:lvl></w:abstractNum>",
        "<w:num w:numId=\"12\"><w:abstractNumId w:val=\"7\"/></w:num>",
        "</w:numbering>"
    )
    .to_string();

    let theme = concat!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>",
        "<a:theme xmlns:a=\"http://schemas.openxmlformats.org/drawingml/2006/main\" name=\"CorporateBlue\">",
        "<a:themeElements><a:clrScheme name=\"CorporateBlue\">",
        "<a:dk1><a:sysClr val=\"windowText\" lastClr=\"000000\"/></a:dk1>",
        "<a:lt1><a:sysClr val=\"window\" lastClr=\"FFFFFF\"/></a:lt1>",
        "<a:dk2><a:srgbClr val=\"1F4E79\"/></a:dk2>",
        "<a:lt2><a:srgbClr val=\"E7E6E6\"/></a:lt2>",
        "<a:accent1><a:srgbClr val=\"2E75B6\"/></a:accent1>",
        "<a:accent2><a:srgbClr val=\"ED7D31\"/></a:accent2>",
        "<a:accent3><a:srgbClr val=\"A5A5A5\"/></a:accent3>",
        "<a:accent4><a:srgbClr val=\"FFC000\"/></a:accent4>",
        "<a:accent5><a:srgbClr val=\"4472C4\"/></a:accent5>",
        "<a:accent6><a:srgbClr val=\"70AD47\"/></a:accent6>",
        "<a:hlink><a:srgbClr val=\"0563C1\"/></a:hlink>",
        "<a:folHlink><a:srgbClr val=\"954F72\"/></a:folHlink>",
        "</a:clrScheme>",
        "<a:fontScheme name=\"CorporateFonts\">",
        "<a:majorFont><a:latin typeface=\"Malgun Gothic\"/><a:ea typeface=\"Malgun Gothic\"/><a:cs typeface=\"\"/></a:majorFont>",
        "<a:minorFont><a:latin typeface=\"Malgun Gothic\"/><a:ea typeface=\"Malgun Gothic\"/><a:cs typeface=\"\"/></a:minorFont>",
        "</a:fontScheme>",
        "<a:fmtScheme name=\"Office\"><a:fillStyleLst><a:solidFill><a:schemeClr val=\"phClr\"/></a:solidFill></a:fillStyleLst></a:fmtScheme>",
        "</a:themeElements></a:theme>"
    )
    .to_string();

    let font_table = concat!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>",
        "<w:fonts xmlns:w=\"http://schemas.openxmlformats.org/wordprocessingml/2006/main\">",
        "<w:font w:name=\"Malgun Gothic\"><w:charset w:val=\"81\"/></w:font>",
        "</w:fonts>"
    )
    .to_string();

    let web_settings = concat!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>",
        "<w:webSettings xmlns:w=\"http://schemas.openxmlformats.org/wordprocessingml/2006/main\">",
        "<w:optimizeForBrowser/><w:allowPNG/>",
        "</w:webSettings>"
    )
    .to_string();

    let settings = concat!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>",
        "<w:settings xmlns:w=\"http://schemas.openxmlformats.org/wordprocessingml/2006/main\">",
        "<w:zoom w:percent=\"110\"/><w:defaultTabStop w:val=\"800\"/><w:compat><w:compatSetting w:name=\"compatibilityMode\" w:val=\"15\"/></w:compat>",
        "</w:settings>"
    )
    .to_string();

    let footnotes = concat!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>",
        "<w:footnotes xmlns:w=\"http://schemas.openxmlformats.org/wordprocessingml/2006/main\">",
        "<w:footnote w:type=\"separator\" w:id=\"-1\"><w:p><w:r><w:separator/></w:r></w:p></w:footnote>",
        "<w:footnote w:type=\"continuationSeparator\" w:id=\"0\"><w:p><w:r><w:continuationSeparator/></w:r></w:p></w:footnote>",
        "<w:footnote w:id=\"1\"><w:p w:rsidR=\"00AA0001\"><w:r><w:rPr><w:rStyle w:val=\"FootnoteReference\"/></w:rPr><w:footnoteRef/></w:r><w:r><w:t xml:space=\"preserve\"> 원본 각주 설명</w:t></w:r></w:p></w:footnote>",
        "</w:footnotes>"
    )
    .to_string();

    let endnotes = concat!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>",
        "<w:endnotes xmlns:w=\"http://schemas.openxmlformats.org/wordprocessingml/2006/main\">",
        "<w:endnote w:type=\"separator\" w:id=\"-1\"><w:p><w:r><w:separator/></w:r></w:p></w:endnote>",
        "<w:endnote w:type=\"continuationSeparator\" w:id=\"0\"><w:p><w:r><w:continuationSeparator/></w:r></w:p></w:endnote>",
        "<w:endnote w:id=\"1\"><w:p w:rsidR=\"00BB0001\"><w:r><w:endnoteRef/></w:r><w:r><w:t xml:space=\"preserve\"> 원본 미주 설명</w:t></w:r></w:p></w:endnote>",
        "</w:endnotes>"
    )
    .to_string();

    let mut comments = String::from(concat!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>",
        "<w:comments xmlns:w=\"http://schemas.openxmlformats.org/wordprocessingml/2006/main\">"
    ));
    for id in 1..=9u32 {
        comments.push_str(&format!(
            "<w:comment w:id=\"{id}\" w:author=\"검토자{id}\" w:date=\"2026-12-01T09:00:00Z\"><w:p w:rsidR=\"00CC000{id}\"><w:r><w:t>기존 검토 의견 {id}</w:t></w:r></w:p></w:comment>"
        ));
    }
    comments.push_str("</w:comments>");

    let core = concat!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>",
        "<cp:coreProperties xmlns:cp=\"http://schemas.openxmlformats.org/package/2006/metadata/core-properties\" ",
        "xmlns:dc=\"http://purl.org/dc/elements/1.1/\"><dc:title>계약서</dc:title></cp:coreProperties>"
    )
    .to_string();

    let app = concat!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>",
        "<Properties xmlns=\"http://schemas.openxmlformats.org/officeDocument/2006/extended-properties\">",
        "<Application>Reference Office</Application><Pages>3</Pages></Properties>"
    )
    .to_string();

    let custom_xml = concat!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>",
        "<contractMeta xmlns=\"urn:example:contract\"><docId>CNT-2026-001</docId><tier>gold</tier></contractMeta>"
    )
    .to_string();

    let doc_xml = format!(
        concat!(
            "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>",
            "<w:document xmlns:w=\"http://schemas.openxmlformats.org/wordprocessingml/2006/main\" ",
            "xmlns:r=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships\" ",
            "xmlns:w14=\"http://schemas.microsoft.com/office/word/2010/wordml\" ",
            "xmlns:wp=\"http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing\" ",
            "xmlns:a=\"http://schemas.openxmlformats.org/drawingml/2006/main\" ",
            "xmlns:pic=\"http://schemas.openxmlformats.org/drawingml/2006/picture\" ",
            "xmlns:mc=\"http://schemas.openxmlformats.org/markup-compatibility/2006\" ",
            "mc:Ignorable=\"w14\">",
            "<w:body>{body_inner}<w:sectPr><w:pgSz w:w=\"11906\" w:h=\"16838\"/>",
            "<w:pgMar w:top=\"1440\" w:right=\"1440\" w:bottom=\"1440\" w:left=\"1440\" w:header=\"708\" w:footer=\"708\" w:gutter=\"0\"/>",
            "<w:docGrid w:linePitch=\"360\"/></w:sectPr></w:body></w:document>"
        ),
        body_inner = body_inner
    );

    let aux_parts = vec![
        ("word/styles.xml", styles),
        ("word/numbering.xml", numbering),
        ("word/theme/theme1.xml", theme),
        ("word/fontTable.xml", font_table),
        ("word/webSettings.xml", web_settings),
        ("word/settings.xml", settings),
        ("word/footnotes.xml", footnotes),
        ("word/endnotes.xml", endnotes),
        ("word/comments.xml", comments),
        ("word/_rels/document.xml.rels", doc_rels),
        ("docProps/app.xml", app),
        ("customXml/item1.xml", custom_xml),
    ];

    let mut entries = vec![
        ("[Content_Types].xml".to_string(), ct.into_bytes()),
        ("_rels/.rels".to_string(), root_rels.into_bytes()),
        ("word/document.xml".to_string(), doc_xml.into_bytes()),
        ("docProps/core.xml".to_string(), core.into_bytes()),
    ];
    for (path, content) in &aux_parts {
        entries.push(((*path).to_string(), content.as_bytes().to_vec()));
    }
    let bytes = ZipArchiveCodec::pack_compressed(&entries).expect("pack rich source docx");
    (bytes, aux_parts)
}

fn entry_bytes(docx: &[u8], path: &str) -> Vec<u8> {
    let entries = ZipArchiveCodec::unpack(docx, &ZipSecurityPolicy::default()).expect("unpack");
    entries
        .into_iter()
        .find(|e| e.path == path)
        .unwrap_or_else(|| panic!("missing ZIP entry: {path}"))
        .data
}

fn entry_utf8(docx: &[u8], path: &str) -> String {
    String::from_utf8(entry_bytes(docx, path)).expect("utf8")
}

const P_KO_H1: &str = concat!(
    "<w:p w14:paraId=\"10000001\" w:rsidR=\"00A10001\">",
    "<w:pPr><w:pStyle w:val=\"1\"/><w:keepNext/></w:pPr>",
    "<w:r><w:t>제1조 목적</w:t></w:r></w:p>"
);

const P_TITLE_RSTYLE: &str = concat!(
    "<w:p w14:paraId=\"10000002\" w:rsidR=\"00A10002\">",
    "<w:pPr><w:pStyle w:val=\"Title\"/></w:pPr>",
    "<w:r><w:rPr><w:rStyle w:val=\"a5\"/></w:rPr><w:t>표준 용역 계약서</w:t></w:r></w:p>"
);

const P_LIST_NUMPR: &str = concat!(
    "<w:p w14:paraId=\"10000003\" w:rsidR=\"00A10003\">",
    "<w:pPr><w:pStyle w:val=\"a3\"/><w:numPr><w:ilvl w:val=\"0\"/><w:numId w:val=\"12\"/></w:numPr></w:pPr>",
    "<w:r><w:t>첫 번째 계약 항목</w:t></w:r></w:p>"
);

const P_LINK_BOOKMARK: &str = concat!(
    "<w:p w14:paraId=\"10000004\" w:rsidR=\"00A10004\">",
    "<w:bookmarkStart w:id=\"1\" w:name=\"sec_intro\"/>",
    "<w:r><w:t>참조 조항: </w:t></w:r>",
    "<w:hyperlink r:id=\"rId10\" w:history=\"1\"><w:r><w:rPr><w:rStyle w:val=\"Hyperlink\"/></w:rPr><w:t>별표 1</w:t></w:r></w:hyperlink>",
    "<w:bookmarkEnd w:id=\"1\"/></w:p>"
);

const P_COMMENT_FOOTNOTE: &str = concat!(
    "<w:p w14:paraId=\"10000005\" w:rsidR=\"00A10005\">",
    "<w:commentRangeStart w:id=\"2\"/>",
    "<w:r><w:t>대금 지급 기한은 30일 이내로 한다.</w:t></w:r>",
    "<w:commentRangeEnd w:id=\"2\"/>",
    "<w:r><w:rPr><w:vertAlign w:val=\"superscript\"/></w:rPr><w:commentReference w:id=\"2\"/></w:r>",
    "<w:r><w:rPr><w:vertAlign w:val=\"superscript\"/></w:rPr><w:footnoteReference w:id=\"1\"/></w:r></w:p>"
);

const P_SDT: &str = concat!(
    "<w:p w14:paraId=\"10000006\" w:rsidR=\"00A10006\">",
    "<w:sdt><w:sdtPr><w:alias w:val=\"승인상태\"/><w:tag w:val=\"approval\"/></w:sdtPr>",
    "<w:sdtContent><w:r><w:t>승인 완료</w:t></w:r></w:sdtContent></w:sdt></w:p>"
);

const P_EDIT_TARGET: &str = concat!(
    "<w:p w14:paraId=\"10000007\" w:rsidR=\"00A10007\">",
    "<w:pPr><w:pStyle w:val=\"EoStyle1\"/></w:pPr>",
    "<w:r><w:t>본 계약은 갑과 을이 서명한 날부터 효력을 발생한다.</w:t></w:r></w:p>"
);

const COMPLEX_TABLE: &str = concat!(
    "<w:tbl>",
    "<w:tblPr><w:tblStyle w:val=\"GridTable4-Accent1\"/><w:tblW w:w=\"9026\" w:type=\"dxa\"/>",
    "<w:tblBorders><w:top w:val=\"single\" w:sz=\"12\" w:space=\"0\" w:color=\"1F4E79\"/>",
    "<w:bottom w:val=\"double\" w:sz=\"6\" w:space=\"0\" w:color=\"1F4E79\"/></w:tblBorders>",
    "<w:tblCellMar><w:left w:w=\"144\" w:type=\"dxa\"/><w:right w:w=\"144\" w:type=\"dxa\"/></w:tblCellMar>",
    "<w:tblLook w:val=\"04A0\" w:firstRow=\"1\" w:lastRow=\"0\" w:firstColumn=\"1\" w:lastColumn=\"0\" w:noHBand=\"0\" w:noVBand=\"1\"/></w:tblPr>",
    "<w:tblGrid><w:gridCol w:w=\"3026\"/><w:gridCol w:w=\"6000\"/></w:tblGrid>",
    "<w:tr w:rsidR=\"00T10001\"><w:trPr><w:trHeight w:val=\"420\" w:hRule=\"atLeast\"/><w:tblHeader/></w:trPr>",
    "<w:tc><w:tcPr><w:tcW w:w=\"3026\" w:type=\"dxa\"/><w:shd w:val=\"clear\" w:color=\"auto\" w:fill=\"1F4E79\"/><w:vAlign w:val=\"center\"/></w:tcPr>",
    "<w:p w14:paraId=\"20000001\"><w:pPr><w:jc w:val=\"center\"/></w:pPr><w:r><w:rPr><w:b/><w:color w:val=\"FFFFFF\"/></w:rPr><w:t>구분</w:t></w:r></w:p></w:tc>",
    "<w:tc><w:tcPr><w:tcW w:w=\"6000\" w:type=\"dxa\"/><w:shd w:val=\"clear\" w:color=\"auto\" w:fill=\"1F4E79\"/><w:vAlign w:val=\"center\"/></w:tcPr>",
    "<w:p w14:paraId=\"20000002\"><w:pPr><w:jc w:val=\"center\"/></w:pPr><w:r><w:rPr><w:b/><w:color w:val=\"FFFFFF\"/></w:rPr><w:t>금액 및 조건</w:t></w:r></w:p></w:tc>",
    "</w:tr>",
    "<w:tr w:rsidR=\"00T10002\"><w:trPr><w:trHeight w:val=\"360\"/></w:trPr>",
    "<w:tc><w:tcPr><w:tcW w:w=\"3026\" w:type=\"dxa\"/><w:shd w:val=\"clear\" w:color=\"auto\" w:fill=\"F2F2F2\"/></w:tcPr>",
    "<w:p w14:paraId=\"20000003\"><w:pPr><w:spacing w:after=\"0\"/></w:pPr><w:r><w:rPr><w:b/><w:sz w:val=\"22\"/></w:rPr><w:t>계약 금액</w:t></w:r></w:p></w:tc>",
    "<w:tc><w:tcPr><w:tcW w:w=\"6000\" w:type=\"dxa\"/><w:tcBorders><w:right w:val=\"dashed\" w:sz=\"6\" w:space=\"0\" w:color=\"2E75B6\"/></w:tcBorders></w:tcPr>",
    "<w:p w14:paraId=\"20000004\"><w:pPr><w:jc w:val=\"right\"/><w:spacing w:after=\"40\"/></w:pPr>",
    "<w:r w:rsidRPr=\"00RR0001\"><w:rPr><w:rFonts w:eastAsia=\"Malgun Gothic\"/><w:b/><w:color w:val=\"C00000\"/><w:sz w:val=\"24\"/></w:rPr><w:t>금 10,000,000원</w:t></w:r></w:p></w:tc>",
    "</w:tr></w:tbl>"
);

#[test]
fn surgical_save_preserves_auxiliary_parts_and_untouched_blocks_byte_for_byte() {
    let body = [
        P_KO_H1,
        P_TITLE_RSTYLE,
        P_LIST_NUMPR,
        P_LINK_BOOKMARK,
        P_COMMENT_FOOTNOTE,
        P_SDT,
        P_EDIT_TARGET,
        COMPLEX_TABLE,
    ]
    .concat();
    let (src_bytes, aux_parts) = build_rich_source_docx(&body);

    let decoded = UniversalFormatConverter::decode_rich(&src_bytes, Some("contract.docx"))
        .expect("decode rich docx");
    let DecodedContent::Document(mut doc) = decoded.content else {
        panic!("expected document");
    };
    assert_eq!(doc.blocks.len(), 8);

    // Edit 1 word in paragraph 6 only.
    let RichBlock::Paragraph(target_p) = &mut doc.blocks[6] else {
        panic!("expected paragraph at index 6");
    };
    target_p.runs[0].text = "본 계약은 갑과 을이 날인한 날부터 효력을 발생한다.".to_string();

    let saved = UniversalFormatConverter::encode_rich(&doc, DocumentFormat::Docx, None)
        .expect("encode patched docx");

    // 1. Every auxiliary ZIP part must match byte-for-byte.
    for (path, expected) in &aux_parts {
        let actual = entry_bytes(&saved, path);
        assert_eq!(
            actual,
            expected.as_bytes(),
            "auxiliary part {path} must be preserved byte-for-byte"
        );
    }

    // 2. Untouched paragraphs (Korean styles, numbering, hyperlink, bookmark, comment, footnote, SDT)
    //    and untouched complex <w:tbl> must match byte-for-byte (>=99% untouched bytes).
    let out_doc_xml = entry_utf8(&saved, "word/document.xml");
    let untouched_blocks = [
        ("P_KO_H1", P_KO_H1),
        ("P_TITLE_RSTYLE", P_TITLE_RSTYLE),
        ("P_LIST_NUMPR", P_LIST_NUMPR),
        ("P_LINK_BOOKMARK", P_LINK_BOOKMARK),
        ("P_COMMENT_FOOTNOTE", P_COMMENT_FOOTNOTE),
        ("P_SDT", P_SDT),
        ("COMPLEX_TABLE", COMPLEX_TABLE),
    ];
    let mut total_untouched_bytes = 0usize;
    let mut preserved_untouched_bytes = 0usize;
    for (label, slice) in untouched_blocks {
        total_untouched_bytes += slice.len();
        if out_doc_xml.contains(slice) {
            preserved_untouched_bytes += slice.len();
        } else {
            panic!("untouched block {label} was not preserved verbatim in word/document.xml");
        }
    }
    let ratio = (preserved_untouched_bytes as f64) / (total_untouched_bytes as f64);
    assert!(
        ratio >= 0.99,
        "expected >=99% untouched block XML preservation, got {:.2}%",
        ratio * 100.0
    );

    // 3. Edited paragraph updated cleanly without stale paraId.
    assert!(out_doc_xml.contains("날인한 날부터"));
    assert!(!out_doc_xml.contains("서명한 날부터"));

    // 4. Saved DOCX re-opens cleanly without error and retains all semantics.
    let reopened = UniversalFormatConverter::decode_rich(&saved, Some("contract-saved.docx"))
        .expect("reopen saved docx cleanly");
    let DecodedContent::Document(doc2) = reopened.content else {
        panic!("expected document on reopen");
    };
    assert_eq!(doc2.blocks.len(), 8);
    assert_eq!(doc2.comments.len(), 9);
    assert!(doc2
        .notes
        .iter()
        .any(|n| n.kind == RichNoteKind::Footnote && n.id == 1));
    let RichBlock::Paragraph(reopened_p6) = &doc2.blocks[6] else {
        panic!("expected paragraph 6");
    };
    assert_eq!(
        reopened_p6.plain_text(),
        "본 계약은 갑과 을이 날인한 날부터 효력을 발생한다."
    );
}

#[test]
fn surgical_table_cell_edit_preserves_tblpr_grid_tcpr_ppr_rpr_and_escapes_xml() {
    let body = [P_KO_H1, COMPLEX_TABLE].concat();
    let (src_bytes, _) = build_rich_source_docx(&body);

    let decoded =
        UniversalFormatConverter::decode_rich(&src_bytes, Some("table-edit.docx")).expect("decode");
    let DecodedContent::Document(mut doc) = decoded.content else {
        panic!("expected document");
    };

    // Edit cell (1, 1) with leading/trailing whitespace + XML special chars.
    let new_cell_text = "  금 25,000,000원 & <부가세 별도>  ";
    let RichBlock::Table(tbl) = &mut doc.blocks[1] else {
        panic!("expected table");
    };
    tbl.rows[1][1] = new_cell_text.to_string();

    let saved = UniversalFormatConverter::encode_rich(&doc, DocumentFormat::Docx, None)
        .expect("encode patched table");
    let out_xml = entry_utf8(&saved, "word/document.xml");

    // Table properties, grid, row properties, cell properties, paragraph properties, and run properties must be 100% preserved!
    assert!(
        out_xml.contains("<w:tblStyle w:val=\"GridTable4-Accent1\"/>"),
        "tblPr must be preserved"
    );
    assert!(
        out_xml
            .contains("<w:tblGrid><w:gridCol w:w=\"3026\"/><w:gridCol w:w=\"6000\"/></w:tblGrid>"),
        "tblGrid/gridCol must be preserved"
    );
    assert!(
        out_xml.contains(
            "<w:trPr><w:trHeight w:val=\"420\" w:hRule=\"atLeast\"/><w:tblHeader/></w:trPr>"
        ),
        "header trPr must be preserved"
    );
    assert!(
        out_xml.contains("<w:tcBorders><w:right w:val=\"dashed\" w:sz=\"6\" w:space=\"0\" w:color=\"2E75B6\"/></w:tcBorders>"),
        "edited cell tcPr must be preserved"
    );
    assert!(
        out_xml.contains("<w:pPr><w:jc w:val=\"right\"/><w:spacing w:after=\"40\"/></w:pPr>"),
        "edited cell pPr must be preserved"
    );
    assert!(
        out_xml.contains("<w:rPr><w:rFonts w:eastAsia=\"Malgun Gothic\"/><w:b/><w:color w:val=\"C00000\"/><w:sz w:val=\"24\"/></w:rPr>"),
        "edited cell rPr must be preserved"
    );
    assert!(
        out_xml.contains(
            "<w:t xml:space=\"preserve\">  금 25,000,000원 &amp; &lt;부가세 별도&gt;  </w:t>"
        ),
        "edited cell text must be XML-escaped with xml:space=\"preserve\"; got:\n{out_xml}"
    );
    assert!(
        !out_xml.contains("금 10,000,000원"),
        "old cell text must be replaced"
    );

    // Re-open cleanly and verify updated cell value.
    let reopened =
        UniversalFormatConverter::decode_rich(&saved, Some("table-edit-saved.docx")).unwrap();
    let DecodedContent::Document(doc2) = reopened.content else {
        panic!("expected document");
    };
    let RichBlock::Table(tbl2) = &doc2.blocks[1] else {
        panic!("expected table");
    };
    assert_eq!(tbl2.rows[1][1], new_cell_text);
    assert_eq!(tbl2.rows[1][0], "계약 금액");

    // Structural change (adding a row) falls back cleanly to full serializer without panic/corruption.
    let mut doc_struct = doc.clone();
    let RichBlock::Table(tbl_s) = &mut doc_struct.blocks[1] else {
        panic!("expected table");
    };
    tbl_s
        .rows
        .push(vec!["추가 항목".to_string(), "신규 행".to_string()]);
    let saved_struct =
        UniversalFormatConverter::encode_rich(&doc_struct, DocumentFormat::Docx, None)
            .expect("structural edit must fall back cleanly");
    let reopened_struct =
        UniversalFormatConverter::decode_rich(&saved_struct, Some("struct.docx")).unwrap();
    let DecodedContent::Document(doc3) = reopened_struct.content else {
        panic!("expected document");
    };
    let RichBlock::Table(tbl3) = &doc3.blocks[1] else {
        panic!("expected table");
    };
    assert_eq!(tbl3.rows.len(), 3);
    assert_eq!(tbl3.rows[2][0], "추가 항목");
}

#[test]
fn appending_hyperlink_comment_and_revision_allocates_collision_free_ids() {
    let body = [P_LINK_BOOKMARK, P_COMMENT_FOOTNOTE, P_EDIT_TARGET].concat();
    let (src_bytes, _) = build_rich_source_docx(&body);

    let decoded =
        UniversalFormatConverter::decode_rich(&src_bytes, Some("append-ids.docx")).unwrap();
    let DecodedContent::Document(mut doc) = decoded.content else {
        panic!("expected document");
    };

    // Append new comment (intentionally test collision-free ID >= 10), new hyperlink, and
    // new Track Changes (<w:del> + <w:ins>) with colliding raw id=1 / id=2 to ensure IdPool
    // prevents ANY collision with existing w:id="1".."9" and rId1..rId12!
    let new_comment_id = 10u32;
    doc.comments.push(RichComment {
        id: new_comment_id,
        author: "법무팀".to_string(),
        date: "2026-12-27T10:00:00Z".to_string(),
        text: "신규 검토 의견입니다.".to_string(),
    });
    let RichBlock::Paragraph(p) = &mut doc.blocks[2] else {
        panic!("expected paragraph 2");
    };
    p.runs = vec![
        RichRun {
            text: "기존 문구".to_string(),
            revision: Some(RichRevision {
                id: 1, // deliberately collides with bookmark w:id="1" / comment w:id="1"
                kind: RichRevisionKind::Delete,
                author: "법무팀".to_string(),
                date: "2026-12-27T10:00:00Z".to_string(),
            }),
            ..RichRun::default()
        },
        RichRun {
            text: "수정 문구".to_string(),
            comment_id: Some(new_comment_id),
            link: Some("https://example.org/new-appendix".to_string()),
            revision: Some(RichRevision {
                id: 2, // deliberately collides with comment w:id="2"
                kind: RichRevisionKind::Insert,
                author: "법무팀".to_string(),
                date: "2026-12-27T10:00:00Z".to_string(),
            }),
            ..RichRun::default()
        },
    ];

    let saved = UniversalFormatConverter::encode_rich(&doc, DocumentFormat::Docx, None)
        .expect("encode with appended link/comment/revision");

    // 1. Check word/_rels/document.xml.rels: all Id values strictly unique, rId1..rId12 preserved,
    //    new hyperlink allocated as rId13+.
    let rels_xml = entry_utf8(&saved, "word/_rels/document.xml.rels");
    let mut rel_ids = HashSet::new();
    let mut new_link_rid = None;
    for chunk in rels_xml.split("<Relationship ").skip(1) {
        let id = chunk
            .split("Id=\"")
            .nth(1)
            .and_then(|s| s.split('"').next())
            .expect("Relationship Id");
        assert!(
            rel_ids.insert(id.to_string()),
            "duplicate relationship Id detected: {id}"
        );
        if chunk.contains("https://example.org/new-appendix") {
            new_link_rid = Some(id.to_string());
        }
    }
    for n in 1..=12 {
        assert!(
            rel_ids.contains(&format!("rId{n}")),
            "existing rId{n} must remain preserved"
        );
    }
    let new_rid = new_link_rid.expect("new hyperlink relationship must be present");
    let new_rid_num: u64 = new_rid
        .strip_prefix("rId")
        .and_then(|s| s.parse().ok())
        .expect("new hyperlink must use monotonic rIdN");
    assert!(
        new_rid_num >= 13,
        "new hyperlink rId must be >= rId13, got {new_rid}"
    );

    // 2. Check word/comments.xml: original 1..=9 untouched + comment 10 appended with no duplicates.
    let comments_xml = entry_utf8(&saved, "word/comments.xml");
    let mut comment_ids = HashSet::new();
    for chunk in comments_xml.split("<w:comment ").skip(1) {
        let id = chunk
            .split("w:id=\"")
            .nth(1)
            .and_then(|s| s.split('"').next())
            .expect("comment w:id");
        assert!(
            comment_ids.insert(id.to_string()),
            "duplicate w:comment w:id={id}"
        );
    }
    assert_eq!(comment_ids.len(), 10);
    assert!(comments_xml.contains("신규 검토 의견입니다."));
    assert!(comments_xml.contains("w:rsidR=\"00CC0001\""));

    // 3. Check word/document.xml: new <w:del> and <w:ins> must NOT collide with w:id="1".."9" or "10"!
    let doc_xml = entry_utf8(&saved, "word/document.xml");
    assert!(doc_xml.contains(&format!("r:id=\"{new_rid}\"")));
    let mut rev_ids = Vec::new();
    for tag in ["<w:del ", "<w:ins "] {
        for chunk in doc_xml.split(tag).skip(1) {
            let id: u32 = chunk
                .split("w:id=\"")
                .nth(1)
                .and_then(|s| s.split('"').next())
                .and_then(|s| s.parse().ok())
                .expect("revision w:id");
            assert!(
                id >= 10,
                "newly emitted {tag} must not collide with existing w:id=1..=9, got {id}"
            );
            rev_ids.push(id);
        }
    }
    assert_eq!(rev_ids.len(), 2);
    assert_ne!(
        rev_ids[0], rev_ids[1],
        "del and ins must have distinct w:id"
    );

    // 4. Re-open cleanly and confirm all semantics round-trip.
    let reopened =
        UniversalFormatConverter::decode_rich(&saved, Some("append-ids-saved.docx")).unwrap();
    let DecodedContent::Document(doc2) = reopened.content else {
        panic!("expected document");
    };
    assert_eq!(doc2.comments.len(), 10);
    let RichBlock::Paragraph(p2) = &doc2.blocks[2] else {
        panic!("expected paragraph 2");
    };
    assert!(p2
        .runs
        .iter()
        .any(|r| r.link.as_deref() == Some("https://example.org/new-appendix")));
    assert!(p2.runs.iter().any(|r| r
        .revision
        .as_ref()
        .is_some_and(|rv| rv.kind == RichRevisionKind::Delete)));
    assert!(p2.runs.iter().any(|r| r
        .revision
        .as_ref()
        .is_some_and(|rv| rv.kind == RichRevisionKind::Insert)));
}

#[test]
fn adversarial_xml_injection_in_edited_table_cell_is_escaped_not_injected() {
    let body = [COMPLEX_TABLE].concat();
    let (src_bytes, _) = build_rich_source_docx(&body);
    let decoded =
        UniversalFormatConverter::decode_rich(&src_bytes, Some("injection.docx")).unwrap();
    let DecodedContent::Document(mut doc) = decoded.content else {
        panic!("expected document");
    };

    let payload = "]]></w:t><w:t><w:p><w:r><w:t>PWNED</w:t></w:r></w:p>";
    let RichBlock::Table(tbl) = &mut doc.blocks[0] else {
        panic!("expected table");
    };
    tbl.rows[1][1] = payload.to_string();

    let saved = UniversalFormatConverter::encode_rich(&doc, DocumentFormat::Docx, None)
        .expect("must escape hostile cell text cleanly");
    let doc_xml = entry_utf8(&saved, "word/document.xml");
    assert!(
        !doc_xml.contains("<w:t>PWNED</w:t>"),
        "XML injection must never produce raw XML tags"
    );
    assert!(doc_xml.contains("]]&gt;&lt;/w:t&gt;&lt;w:t&gt;"));

    let reopened =
        UniversalFormatConverter::decode_rich(&saved, Some("injection-saved.docx")).unwrap();
    let DecodedContent::Document(doc2) = reopened.content else {
        panic!("expected document");
    };
    let RichBlock::Table(tbl2) = &doc2.blocks[0] else {
        panic!("expected table");
    };
    assert_eq!(tbl2.rows[1][1], payload);
}

#[test]
fn adversarial_package_16mib_and_table_512kib_and_depth_caps_fail_closed() {
    use consorsoffice_formats::doc_invariants::check_rich_document_invariants;
    use consorsoffice_formats::docx_patcher::{
        docx_table_cell_fingerprints, docx_table_full_fingerprint,
        docx_table_structure_fingerprint, RichPreservedTableXml, MAX_PRESERVED_PACKAGE_BYTES,
        MAX_PRESERVED_TABLE_DEPTH, MAX_PRESERVED_TABLE_XML_BYTES,
    };
    use consorsoffice_formats::{ConsorsOfficeError, RichDocument, RichTable};

    // 1. Auxiliary package > 16 MiB fails closed in invariants and encode_rich.
    let (src_bytes, _) = build_rich_source_docx(P_KO_H1);
    let decoded = UniversalFormatConverter::decode_rich(&src_bytes, Some("cap.docx")).unwrap();
    let DecodedContent::Document(mut doc) = decoded.content else {
        panic!("expected document");
    };
    if let Some(pkg) = doc.source_docx_package.as_deref_mut() {
        pkg.parts.insert(
            "word/media/oversize.bin".to_string(),
            vec![0x5Au8; MAX_PRESERVED_PACKAGE_BYTES + 1],
        );
        pkg.total_bytes = MAX_PRESERVED_PACKAGE_BYTES + 1;
    }
    assert!(matches!(
        check_rich_document_invariants(&doc),
        Err(ConsorsOfficeError::ResourceBudgetExceeded(_))
    ));
    assert!(matches!(
        UniversalFormatConverter::encode_rich(&doc, DocumentFormat::Docx, None),
        Err(ConsorsOfficeError::ResourceBudgetExceeded(_))
    ));

    // 2. Single <w:tbl> XML > 512 KiB fails closed in invariants and encode_rich.
    let mut tbl = RichTable::new(vec![vec!["x".to_string()]]);
    let big_tbl_xml = format!(
        "<w:tbl><w:tr><w:tc><w:p><w:r><w:t>{}</w:t></w:r></w:p></w:tc></w:tr></w:tbl>",
        "X".repeat(MAX_PRESERVED_TABLE_XML_BYTES + 16)
    );
    tbl.source_xml.set(RichPreservedTableXml {
        raw_xml: big_tbl_xml,
        full_fingerprint: docx_table_full_fingerprint(&tbl),
        structure_fingerprint: docx_table_structure_fingerprint(&tbl),
        cell_fingerprints: docx_table_cell_fingerprints(&tbl),
    });
    let doc_big_tbl = RichDocument {
        blocks: vec![RichBlock::Table(tbl)],
        ..RichDocument::default()
    };
    assert!(matches!(
        check_rich_document_invariants(&doc_big_tbl),
        Err(ConsorsOfficeError::ResourceBudgetExceeded(_))
    ));
    assert!(matches!(
        UniversalFormatConverter::encode_rich(&doc_big_tbl, DocumentFormat::Docx, None),
        Err(ConsorsOfficeError::ResourceBudgetExceeded(_))
    ));

    // 3. Deeply nested / corrupt preserved <w:tbl> XML (> 48 nesting depth) fails closed.
    let mut deep_xml = String::from("<w:tbl>");
    for _ in 0..(MAX_PRESERVED_TABLE_DEPTH + 4) {
        deep_xml.push_str("<w:tr>");
    }
    for _ in 0..(MAX_PRESERVED_TABLE_DEPTH + 4) {
        deep_xml.push_str("</w:tr>");
    }
    deep_xml.push_str("</w:tbl>");
    let mut deep_tbl = RichTable::new(vec![vec!["x".to_string()]]);
    deep_tbl.source_xml.set(RichPreservedTableXml {
        raw_xml: deep_xml,
        full_fingerprint: docx_table_full_fingerprint(&deep_tbl),
        structure_fingerprint: docx_table_structure_fingerprint(&deep_tbl),
        cell_fingerprints: docx_table_cell_fingerprints(&deep_tbl),
    });
    let doc_deep = RichDocument {
        blocks: vec![RichBlock::Table(deep_tbl)],
        ..RichDocument::default()
    };
    assert!(matches!(
        check_rich_document_invariants(&doc_deep),
        Err(ConsorsOfficeError::CorruptedContainer(_))
    ));
}

#[test]
fn editing_existing_comment_or_footnote_persists_without_silent_loss() {
    let body = [P_COMMENT_FOOTNOTE, P_EDIT_TARGET].concat();
    let (src_bytes, _) = build_rich_source_docx(&body);
    let decoded =
        UniversalFormatConverter::decode_rich(&src_bytes, Some("edit-notes.docx")).unwrap();
    let DecodedContent::Document(mut doc) = decoded.content else {
        panic!("expected document");
    };

    // Edit an existing comment (id=1) AND an existing footnote (id=1) WITHOUT changing their IDs.
    let c1 = doc
        .comments
        .iter_mut()
        .find(|c| c.id == 1)
        .expect("comment 1");
    c1.text = "수정된 기존 검토 의견".to_string();
    let fn1 = doc
        .notes
        .iter_mut()
        .find(|n| n.kind == RichNoteKind::Footnote && n.id == 1)
        .expect("footnote 1");
    fn1.text = "수정된 기존 각주 본문".to_string();

    let saved = UniversalFormatConverter::encode_rich(&doc, DocumentFormat::Docx, None)
        .expect("encode edited comment/footnote");
    let reopened =
        UniversalFormatConverter::decode_rich(&saved, Some("edit-notes-saved.docx")).unwrap();
    let DecodedContent::Document(doc2) = reopened.content else {
        panic!("expected document");
    };

    assert_eq!(
        doc2.comments
            .iter()
            .find(|c| c.id == 1)
            .map(|c| c.text.as_str()),
        Some("수정된 기존 검토 의견"),
        "editing an existing comment must persist instead of being silently overwritten"
    );
    assert_eq!(
        doc2.notes
            .iter()
            .find(|n| n.kind == RichNoteKind::Footnote && n.id == 1)
            .map(|n| n.text.as_str()),
        Some("수정된 기존 각주 본문"),
        "editing an existing footnote must persist instead of being silently overwritten"
    );
}

#[test]
fn deleting_all_comments_footnotes_and_theme_prunes_rels_and_content_types() {
    let body = [P_COMMENT_FOOTNOTE, P_EDIT_TARGET].concat();
    let (src_bytes, _) = build_rich_source_docx(&body);
    let decoded =
        UniversalFormatConverter::decode_rich(&src_bytes, Some("prune-parts.docx")).unwrap();
    let DecodedContent::Document(mut doc) = decoded.content else {
        panic!("expected document");
    };

    // Delete all comments, footnotes, note references, and clear theme.
    doc.comments.clear();
    doc.notes.clear();
    doc.theme = None;
    for block in &mut doc.blocks {
        if let RichBlock::Paragraph(p) = block {
            for r in &mut p.runs {
                r.comment_id = None;
                r.note_ref = None;
            }
        }
    }

    let saved = UniversalFormatConverter::encode_rich(&doc, DocumentFormat::Docx, None)
        .expect("encode after deleting notes/comments/theme");
    let entries = ZipArchiveCodec::unpack(&saved, &ZipSecurityPolicy::default()).unwrap();
    let paths: HashSet<&str> = entries.iter().map(|e| e.path.as_str()).collect();
    assert!(!paths.contains("word/comments.xml"));
    assert!(!paths.contains("word/footnotes.xml"));
    assert!(!paths.contains("word/theme/theme1.xml"));

    let rels_xml = entry_utf8(&saved, "word/_rels/document.xml.rels");
    assert!(
        !rels_xml.contains("relationships/comments"),
        "deleted comments.xml relationship must be pruned"
    );
    assert!(
        !rels_xml.contains("relationships/footnotes"),
        "deleted footnotes.xml relationship must be pruned"
    );
    assert!(
        !rels_xml.contains("relationships/theme"),
        "cleared theme1.xml relationship must be pruned"
    );

    let ct_xml = entry_utf8(&saved, "[Content_Types].xml");
    assert!(!ct_xml.contains("/word/comments.xml"));
    assert!(!ct_xml.contains("/word/footnotes.xml"));
    assert!(!ct_xml.contains("/word/theme/theme1.xml"));

    // Must re-open cleanly without errors or theme resurrection.
    let reopened =
        UniversalFormatConverter::decode_rich(&saved, Some("prune-parts-saved.docx")).unwrap();
    let DecodedContent::Document(doc2) = reopened.content else {
        panic!("expected document");
    };
    assert!(doc2.comments.is_empty());
    assert!(doc2.notes.is_empty());
    assert!(doc2.theme.is_none());
}

#[test]
fn editing_doc_defaults_regenerates_styles_and_drops_dangling_localized_pstyle() {
    let body = [P_KO_H1, P_EDIT_TARGET].concat();
    let (src_bytes, _) = build_rich_source_docx(&body);
    let decoded =
        UniversalFormatConverter::decode_rich(&src_bytes, Some("edit-defaults.docx")).unwrap();
    let DecodedContent::Document(mut doc) = decoded.content else {
        panic!("expected document");
    };

    // Change document default font size from 10pt (20 half-pt) to 12pt (24 half-pt).
    let defs = doc.defaults.get_or_insert_with(Default::default);
    defs.size_half_points = 24;

    let saved = UniversalFormatConverter::encode_rich(&doc, DocumentFormat::Docx, None)
        .expect("encode with modified defaults");
    let styles_xml = entry_utf8(&saved, "word/styles.xml");
    let doc_xml = entry_utf8(&saved, "word/document.xml");
    assert!(
        styles_xml.contains("<w:sz w:val=\"24\"/>"),
        "modified doc.defaults must be reflected in word/styles.xml"
    );
    assert!(
        !doc_xml.contains("<w:pStyle w:val=\"1\"/>"),
        "when styles.xml is regenerated, paragraphs with non-builtin styleId=\"1\" must be regenerated as Heading1 so no dangling w:pStyle remains"
    );
    assert!(doc_xml.contains("<w:pStyle w:val=\"Heading1\"/>"));

    let reopened =
        UniversalFormatConverter::decode_rich(&saved, Some("edit-defaults-saved.docx")).unwrap();
    let DecodedContent::Document(doc2) = reopened.content else {
        panic!("expected document");
    };
    assert_eq!(doc2.defaults.as_ref().map(|d| d.size_half_points), Some(24));
}

#[test]
fn multi_section_doc_with_unchanged_header_emits_non_dangling_header_part_and_rel() {
    let header_xml = concat!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>",
        "<w:hdr xmlns:w=\"http://schemas.openxmlformats.org/wordprocessingml/2006/main\">",
        "<w:p><w:r><w:t>문서 머리글</w:t></w:r></w:p></w:hdr>"
    );
    let body = concat!(
        "<w:p><w:pPr><w:sectPr>",
        "<w:headerReference w:type=\"default\" r:id=\"rIdHdrOrig\"/>",
        "<w:pgSz w:w=\"11906\" w:h=\"16838\"/></w:sectPr></w:pPr><w:r><w:t>1구역 본문</w:t></w:r></w:p>",
        "<w:p><w:r><w:t>2구역 본문</w:t></w:r></w:p>"
    );
    let ct = concat!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>",
        "<Types xmlns=\"http://schemas.openxmlformats.org/package/2006/content-types\">",
        "<Default Extension=\"rels\" ContentType=\"application/vnd.openxmlformats-package.relationships+xml\"/>",
        "<Default Extension=\"xml\" ContentType=\"application/xml\"/>",
        "<Override PartName=\"/word/document.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml\"/>",
        "<Override PartName=\"/word/styles.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml\"/>",
        "<Override PartName=\"/word/header1.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml\"/>",
        "</Types>"
    );
    let root_rels = concat!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>",
        "<Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\">",
        "<Relationship Id=\"rId1\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument\" Target=\"word/document.xml\"/>",
        "</Relationships>"
    );
    let doc_rels = concat!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>",
        "<Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\">",
        "<Relationship Id=\"rId1\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles\" Target=\"styles.xml\"/>",
        "<Relationship Id=\"rIdHdrOrig\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/header\" Target=\"header1.xml\"/>",
        "</Relationships>"
    );
    let styles = concat!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>",
        "<w:styles xmlns:w=\"http://schemas.openxmlformats.org/wordprocessingml/2006/main\">",
        "<w:style w:type=\"paragraph\" w:default=\"1\" w:styleId=\"Normal\"><w:name w:val=\"Normal\"/></w:style>",
        "</w:styles>"
    );
    let doc_xml = format!(
        concat!(
            "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>",
            "<w:document xmlns:w=\"http://schemas.openxmlformats.org/wordprocessingml/2006/main\" ",
            "xmlns:r=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships\">",
            "<w:body>{body}<w:sectPr><w:pgSz w:w=\"11906\" w:h=\"16838\"/></w:sectPr></w:body></w:document>"
        ),
        body = body
    );
    let src_bytes = ZipArchiveCodec::pack_compressed(&[
        ("[Content_Types].xml".to_string(), ct.as_bytes().to_vec()),
        ("_rels/.rels".to_string(), root_rels.as_bytes().to_vec()),
        ("word/document.xml".to_string(), doc_xml.into_bytes()),
        (
            "word/_rels/document.xml.rels".to_string(),
            doc_rels.as_bytes().to_vec(),
        ),
        ("word/styles.xml".to_string(), styles.as_bytes().to_vec()),
        (
            "word/header1.xml".to_string(),
            header_xml.as_bytes().to_vec(),
        ),
    ])
    .unwrap();

    let decoded =
        UniversalFormatConverter::decode_rich(&src_bytes, Some("multi-sect-hdr.docx")).unwrap();
    let DecodedContent::Document(doc) = decoded.content else {
        panic!("expected document");
    };
    assert!(!doc.page_frame.header.is_empty());

    let saved = UniversalFormatConverter::encode_rich(&doc, DocumentFormat::Docx, None)
        .expect("encode multi-section doc with unchanged header");
    let saved_doc_xml = entry_utf8(&saved, "word/document.xml");
    let saved_rels = entry_utf8(&saved, "word/_rels/document.xml.rels");
    let entries = ZipArchiveCodec::unpack(&saved, &ZipSecurityPolicy::default()).unwrap();
    let paths: HashSet<&str> = entries.iter().map(|e| e.path.as_str()).collect();

    // Every `<w:headerReference r:id="..."/>` in `word/document.xml` MUST resolve to a real rel & ZIP part.
    let mut found_hdr_ref = false;
    for chunk in saved_doc_xml.split("<w:headerReference ").skip(1) {
        let rid = chunk
            .split("r:id=\"")
            .nth(1)
            .and_then(|s| s.split('"').next())
            .expect("headerReference r:id");
        found_hdr_ref = true;
        let rel_marker = format!("Id=\"{rid}\"");
        assert!(
            saved_rels.contains(&rel_marker),
            "headerReference r:id={rid} must exist in document.xml.rels (no dangling ref)"
        );
        let target = saved_rels
            .split(&rel_marker)
            .nth(1)
            .and_then(|s| s.split("Target=\"").nth(1))
            .and_then(|s| s.split('"').next())
            .expect("header relationship Target");
        let full_part = format!("word/{target}");
        assert!(
            paths.contains(full_part.as_str()),
            "header target {full_part} must exist in saved ZIP"
        );
    }
    assert!(
        found_hdr_ref,
        "multi-section document must emit headerReference"
    );
    assert!(
        paths.contains("word/header1.xml"),
        "original header1.xml must not be clobbered by newly allocated header part"
    );
}

#[test]
fn adding_chart_bibliography_and_images_allocates_collision_free_ids_and_doc_pr_ids() {
    use consorsoffice_formats::rich_bibliography::{RichBibliography, RichSource};
    use consorsoffice_formats::{
        ChartKind, ChartLegendPos, RichDocChart, RichDocChartSeries, RichDocChartValue, RichImage,
    };

    // Source DOCX already has customXml/item1.xml and wp:docPr id="1" + id="100001".
    let existing_drawing_p = concat!(
        "<w:p w14:paraId=\"77000001\"><w:r><w:drawing>",
        "<wp:inline><wp:extent cx=\"914400\" cy=\"914400\"/>",
        "<wp:docPr id=\"100001\" name=\"ExistingPic\"/>",
        "<a:graphic><a:graphicData uri=\"http://schemas.openxmlformats.org/drawingml/2006/picture\">",
        "<pic:pic><pic:nvPicPr><pic:cNvPr id=\"100001\" name=\"p1\"/><pic:cNvPicPr/></pic:nvPicPr>",
        "<pic:blipFill><a:blip r:embed=\"rId12\"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>",
        "<pic:spPr><a:xfrm><a:off x=\"0\" y=\"0\"/><a:ext cx=\"914400\" cy=\"914400\"/></a:xfrm>",
        "<a:prstGeom prst=\"rect\"><a:avLst/></a:prstGeom></pic:spPr></pic:pic>",
        "</a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>"
    );
    let body = [P_EDIT_TARGET, existing_drawing_p].concat();
    let (src_bytes, src_parts) = build_rich_source_docx(&body);
    let orig_custom_xml = src_parts
        .iter()
        .find(|(p, _)| *p == "customXml/item1.xml")
        .unwrap()
        .1
        .clone();

    let decoded = UniversalFormatConverter::decode_rich(&src_bytes, Some("ids-pool.docx")).unwrap();
    let DecodedContent::Document(mut doc) = decoded.content else {
        panic!("expected document");
    };

    // Minimal valid 1x1 RGB PNG.
    let png_bytes: Vec<u8> = vec![
        0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0x00, 0x00, 0x00, 0x0D, 0x49, 0x48, 0x44,
        0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x02, 0x00, 0x00, 0x00, 0x90,
        0x77, 0x53, 0xDE, 0x00, 0x00, 0x00, 0x0C, 0x49, 0x44, 0x41, 0x54, 0x08, 0xD7, 0x63, 0xF8,
        0xCF, 0xC0, 0x00, 0x00, 0x03, 0x01, 0x01, 0x00, 0x18, 0xDD, 0x8D, 0xB0, 0x00, 0x00, 0x00,
        0x00, 0x49, 0x45, 0x4E, 0x44, 0xAE, 0x42, 0x60, 0x82,
    ];
    doc.blocks.push(RichBlock::Image(
        RichImage::new(png_bytes, "신규 그림".to_string()).unwrap(),
    ));
    doc.blocks.push(RichBlock::Chart(Box::new(RichDocChart {
        kind: ChartKind::Column,
        title: "매출".to_string(),
        legend: ChartLegendPos::Right,
        categories: vec!["Q1".to_string(), "Q2".to_string()],
        series: vec![RichDocChartSeries {
            name: "실적".to_string(),
            values: vec![
                RichDocChartValue::new(10.0).unwrap(),
                RichDocChartValue::new(20.0).unwrap(),
            ],
        }],
        width_emu: 3_600_000,
        height_emu: 2_400_000,
        alt: None,
    })));
    doc.bibliography = Some(RichBibliography {
        style: "APA".to_string(),
        sources: vec![RichSource {
            tag: "Kim2026".to_string(),
            source_type: "Book".to_string(),
            authors: Vec::new(),
            corporate: Some("한국출판사".to_string()),
            fields: vec![("Title".to_string(), "문서 보존 연구".to_string())],
        }],
    });

    let saved = UniversalFormatConverter::encode_rich(&doc, DocumentFormat::Docx, None)
        .expect("encode with chart + bibliography + image");

    // 1. Existing customXml/item1.xml must remain intact; new bibliography must use item2.xml.
    assert_eq!(entry_utf8(&saved, "customXml/item1.xml"), orig_custom_xml);
    let bib_xml = entry_utf8(&saved, "customXml/item2.xml");
    assert!(bib_xml.contains("Kim2026"));

    // 2. All wp:docPr/@id values in word/document.xml must be strictly unique (no collision with 100001).
    let doc_xml = entry_utf8(&saved, "word/document.xml");
    let mut doc_pr_ids = HashSet::new();
    for chunk in doc_xml.split("<wp:docPr ").skip(1) {
        let id = chunk
            .split("id=\"")
            .nth(1)
            .and_then(|s| s.split('"').next())
            .expect("wp:docPr id");
        assert!(
            doc_pr_ids.insert(id.to_string()),
            "duplicate wp:docPr id={id} detected"
        );
    }
    assert!(
        doc_pr_ids.len() >= 2,
        "must have distinct wp:docPr IDs for added image and chart"
    );

    // 3. All relationship IDs in document.xml.rels must be strictly unique.
    let rels_xml = entry_utf8(&saved, "word/_rels/document.xml.rels");
    let mut rel_ids = HashSet::new();
    for chunk in rels_xml.split("<Relationship ").skip(1) {
        let id = chunk
            .split("Id=\"")
            .nth(1)
            .and_then(|s| s.split('"').next())
            .expect("Relationship Id");
        assert!(
            rel_ids.insert(id.to_string()),
            "duplicate Relationship Id={id}"
        );
    }
}

#[test]
fn multi_paragraph_cell_collapse_falls_back_when_trailing_paragraph_has_non_text() {
    use consorsoffice_formats::docx_patcher::{
        docx_table_cell_fingerprints, docx_table_full_fingerprint,
        docx_table_structure_fingerprint, patch_docx_table_xml, RichPreservedTableXml,
    };
    use consorsoffice_formats::RichTable;

    // Cell has 2 paragraphs; second paragraph contains a bookmarkStart/End (non-text object).
    let raw_with_bookmark = concat!(
        "<w:tbl><w:tr><w:tc>",
        "<w:p><w:r><w:t>첫째 줄</w:t></w:r></w:p>",
        "<w:p><w:bookmarkStart w:id=\"7\" w:name=\"KeepMe\"/><w:r><w:t>둘째 줄</w:t></w:r><w:bookmarkEnd w:id=\"7\"/></w:p>",
        "</w:tc></w:tr></w:tbl>"
    );
    let mut tbl = RichTable::new(vec![vec!["첫째 줄\n둘째 줄".to_string()]]);
    let preserved = RichPreservedTableXml {
        raw_xml: raw_with_bookmark.to_string(),
        full_fingerprint: docx_table_full_fingerprint(&tbl),
        structure_fingerprint: docx_table_structure_fingerprint(&tbl),
        cell_fingerprints: docx_table_cell_fingerprints(&tbl),
    };
    // Collapse 2 lines into 1 line: must return None (fall back) instead of dropping paragraph 2's bookmark.
    tbl.rows[0][0] = "합쳐진 한 줄".to_string();
    let mut seen = HashSet::new();
    assert!(
        patch_docx_table_xml(&preserved, &tbl, None, &mut seen).is_none(),
        "collapsing a multi-paragraph cell whose trailing paragraph contains non-text must fall back"
    );

    // Also verify `<w:tab/>` is not mistaken for `<w:t>`, and `\r\n` is normalized to `<w:br/>`.
    let raw_tab_then_text = concat!(
        "<w:tbl><w:tr><w:tc><w:p>",
        "<w:r><w:rPr><w:b/></w:rPr><w:tab/></w:r>",
        "<w:r><w:rPr><w:i/></w:rPr><w:t>기존</w:t></w:r>",
        "</w:p></w:tc></w:tr></w:tbl>"
    );
    let mut tbl2 = RichTable::new(vec![vec!["\t기존".to_string()]]);
    let preserved2 = RichPreservedTableXml {
        raw_xml: raw_tab_then_text.to_string(),
        full_fingerprint: docx_table_full_fingerprint(&tbl2),
        structure_fingerprint: docx_table_structure_fingerprint(&tbl2),
        cell_fingerprints: docx_table_cell_fingerprints(&tbl2),
    };
    tbl2.rows[0][0] = "줄1\r\n줄2".to_string();
    let patched = patch_docx_table_xml(&preserved2, &tbl2, None, &mut seen)
        .expect("tab + text cell must patch cleanly");
    assert!(
        !patched.contains('\r'),
        "carriage returns must be normalized before writing <w:t>"
    );
    assert!(
        patched.contains("<w:rPr><w:i/></w:rPr><w:t>줄1</w:t><w:br/><w:t>줄2</w:t>"),
        "host run must be the <w:t> run (italic), not the <w:tab/> run (bold), got: {patched}"
    );
}

#[test]
fn blocked_vml_external_href_and_dangling_rlink_never_fail_invariants_or_leak() {
    use consorsoffice_formats::doc_invariants::check_rich_document_invariants;
    use consorsoffice_formats::docx_lossless::{
        validate_preserved_docx_paragraph_with_context, DocxPreservationContext,
    };
    use std::collections::BTreeSet;

    // 1. VML `<w:pict><v:shape><v:imagedata o:href="https://evil.example/track.png"/></v:shape></w:pict>`
    //    must be disqualified even when a preserved package is active.
    let mut rels = BTreeSet::new();
    rels.insert("rId1".to_string());
    let extra_ns = vec![
        (
            "xmlns:v".to_string(),
            concat!("urn:schemas-mi", "crosoft-com:vml").to_string(),
        ),
        (
            "xmlns:o".to_string(),
            concat!("urn:schemas-mi", "crosoft-com:office:office").to_string(),
        ),
    ];
    let pctx = DocxPreservationContext {
        extra_namespaces: &extra_ns,
        preserved_rel_ids: Some(&rels),
        ..DocxPreservationContext::default()
    };
    let vml_href_p = concat!(
        "<w:p><w:r><w:pict>",
        "<v:shape id=\"s1\"><v:imagedata o:href=\"https://evil.example/beacon.png\"/></v:shape>",
        "</w:pict></w:r></w:p>"
    );
    assert!(
        validate_preserved_docx_paragraph_with_context(vml_href_p, &pctx).is_none(),
        "VML external o:href must be rejected fail-closed"
    );

    // 2. A DOCX containing a dangling `<a:blip r:link="rIdDangling"/>` in one paragraph must open
    //    and pass `check_rich_document_invariants` + save cleanly without invariant failure!
    let dangling_link_p = concat!(
        "<w:p><w:r><w:t>앞 텍스트</w:t></w:r><w:r><w:drawing>",
        "<wp:inline><wp:extent cx=\"914400\" cy=\"914400\"/><wp:docPr id=\"55\" name=\"Ext\"/>",
        "<a:graphic><a:graphicData uri=\"http://schemas.openxmlformats.org/drawingml/2006/picture\">",
        "<pic:pic><pic:nvPicPr><pic:cNvPr id=\"55\" name=\"e\"/><pic:cNvPicPr/></pic:nvPicPr>",
        "<pic:blipFill><a:blip r:link=\"rIdMissing\"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>",
        "<pic:spPr><a:xfrm><a:off x=\"0\" y=\"0\"/><a:ext cx=\"914400\" cy=\"914400\"/></a:xfrm>",
        "<a:prstGeom prst=\"rect\"><a:avLst/></a:prstGeom></pic:spPr></pic:pic>",
        "</a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>"
    );
    let body = [P_EDIT_TARGET, dangling_link_p].concat();
    let (src_bytes, _) = build_rich_source_docx(&body);
    let decoded =
        UniversalFormatConverter::decode_rich(&src_bytes, Some("dangling-rlink.docx")).unwrap();
    let DecodedContent::Document(doc) = decoded.content else {
        panic!("expected document");
    };
    check_rich_document_invariants(&doc)
        .expect("unmodified DOCX with dangling r:link must pass invariants after exclude_blocked");
    let saved = UniversalFormatConverter::encode_rich(&doc, DocumentFormat::Docx, None)
        .expect("must save cleanly");
    assert!(!entry_utf8(&saved, "word/document.xml").contains("rIdMissing"));
}

#[test]
fn preserved_package_validate_rejects_injected_xxe_in_vml_and_numbering_handles_newline_w_num() {
    use consorsoffice_formats::ConsorsOfficeError;

    // 1. Numbering XML with newline after `<w:num` and comment containing `<w:num ` must preserve
    //    CT_Numbering order (`<w:abstractNum>` before `<w:num>`) when adding a new list paragraph.
    let body = [P_EDIT_TARGET].concat();
    let (src_bytes, _) = build_rich_source_docx(&body);
    let mut entries = ZipArchiveCodec::unpack(&src_bytes, &ZipSecurityPolicy::default()).unwrap();
    for entry in &mut entries {
        if entry.path == "word/numbering.xml" {
            entry.data = concat!(
                "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>",
                "<w:numbering xmlns:w=\"http://schemas.openxmlformats.org/wordprocessingml/2006/main\">",
                "<!-- comment mentioning <w:num w:numId=\"999\"/> -->",
                "<w:abstractNum w:abstractNumId=\"5\"><w:lvl w:ilvl=\"0\"><w:start w:val=\"1\"/>",
                "<w:numFmt w:val=\"decimal\"/><w:lvlText w:val=\"%1.\"/></w:lvl></w:abstractNum>",
                "<w:num\n w:numId=\"7\"><w:abstractNumId w:val=\"5\"/></w:num>",
                "</w:numbering>"
            )
            .as_bytes()
            .to_vec();
        }
    }
    let packed: Vec<(String, Vec<u8>)> = entries.into_iter().map(|e| (e.path, e.data)).collect();
    let custom_num_docx = ZipArchiveCodec::pack_compressed(&packed).unwrap();
    let decoded =
        UniversalFormatConverter::decode_rich(&custom_num_docx, Some("num-newline.docx")).unwrap();
    let DecodedContent::Document(mut doc) = decoded.content else {
        panic!("expected document");
    };
    let new_list_p = consorsoffice_formats::RichParagraph {
        list: Some(consorsoffice_formats::RichListKind::Bullet),
        runs: vec![RichRun::plain("신규 항목")],
        ..Default::default()
    };
    doc.blocks.push(RichBlock::Paragraph(Box::new(new_list_p)));
    let saved = UniversalFormatConverter::encode_rich(&doc, DocumentFormat::Docx, None)
        .expect("encode with newline <w:num");
    let num_xml = entry_utf8(&saved, "word/numbering.xml");
    let last_abstract = num_xml.rfind("<w:abstractNum ").expect("abstractNum");
    let first_num = num_xml.find("<w:num\n").expect("newline w:num");
    assert!(
        last_abstract < first_num,
        "new <w:abstractNum> must be inserted before newline <w:num> (not inside comment)"
    );

    // 2. `DocxPreservedPackage::validate()` must reject DOCTYPE/XXE injected into a `.VML` part.
    let mut pkg = doc.source_docx_package.take().unwrap();
    pkg.parts.insert(
        "word/drawings/evil.VML".to_string(),
        b"<!DOCTYPE x [<!ENTITY e SYSTEM \"file:///etc/passwd\">]><v:shape/>".to_vec(),
    );
    assert!(
        matches!(
            pkg.validate(),
            Err(ConsorsOfficeError::XxeOrExternalEntityDetected)
        ),
        "validate() must fail closed on XXE in auxiliary .VML/.XML parts"
    );
}

fn build_docx_with_existing_bibliography_and_unrelated_custom_xml() -> (Vec<u8>, String) {
    let unrelated_custom_xml = concat!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>",
        "<contractMeta xmlns=\"urn:example:contract\"><docId>KEEP-ME-99</docId></contractMeta>"
    )
    .to_string();
    let orig_bib_xml = concat!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"no\"?>",
        "<b:Sources SelectedStyle=\"\\APA.XSL\" StyleName=\"APA\" Version=\"6\" ",
        "xmlns:b=\"http://schemas.openxmlformats.org/officeDocument/2006/bibliography\" ",
        "xmlns=\"http://schemas.openxmlformats.org/officeDocument/2006/bibliography\">",
        "<b:Source><b:Tag>Orig2025</b:Tag><b:SourceType>Book</b:SourceType>",
        "<b:Author><b:Author><b:Corporate>원본출판사</b:Corporate></b:Author></b:Author>",
        "<b:Title>원본 참고문헌</b:Title></b:Source></b:Sources>"
    );
    let bib_props = concat!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"no\"?>",
        "<ds:datastoreItem ds:itemID=\"{B061717A-7F12-4F8C-9C2F-2B26B8A3D501}\" ",
        "xmlns:ds=\"http://schemas.openxmlformats.org/officeDocument/2006/customXml\">",
        "<ds:schemaRefs><ds:schemaRef ds:uri=\"http://schemas.openxmlformats.org/officeDocument/2006/bibliography\"/></ds:schemaRefs>",
        "</ds:datastoreItem>"
    );
    let bib_item_rels = concat!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\"?>",
        "<Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\">",
        "<Relationship Id=\"rId1\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/customXmlProps\" Target=\"itemProps1.xml\"/>",
        "</Relationships>"
    );

    let (base_bytes, _) = build_rich_source_docx(P_EDIT_TARGET);
    let mut entries = ZipArchiveCodec::unpack(&base_bytes, &ZipSecurityPolicy::default()).unwrap();
    for e in &mut entries {
        if e.path == "customXml/item1.xml" {
            e.data = orig_bib_xml.as_bytes().to_vec();
        } else if e.path == "word/_rels/document.xml.rels" {
            let s = String::from_utf8(e.data.clone()).unwrap();
            let patched = s.replace(
                "</Relationships>",
                "<Relationship Id=\"rId99\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/customXml\" Target=\"../customXml/item2.xml\"/></Relationships>",
            );
            e.data = patched.into_bytes();
        } else if e.path == "[Content_Types].xml" {
            let s = String::from_utf8(e.data.clone()).unwrap();
            let patched = s.replace(
                "</Types>",
                "<Override PartName=\"/customXml/itemProps1.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.customXmlProperties+xml\"/></Types>",
            );
            e.data = patched.into_bytes();
        }
    }
    let mut packed: Vec<(String, Vec<u8>)> =
        entries.into_iter().map(|e| (e.path, e.data)).collect();
    packed.push((
        "customXml/itemProps1.xml".to_string(),
        bib_props.as_bytes().to_vec(),
    ));
    packed.push((
        "customXml/_rels/item1.xml.rels".to_string(),
        bib_item_rels.as_bytes().to_vec(),
    ));
    packed.push((
        "customXml/item2.xml".to_string(),
        unrelated_custom_xml.as_bytes().to_vec(),
    ));
    (
        ZipArchiveCodec::pack_compressed(&packed).unwrap(),
        unrelated_custom_xml,
    )
}

#[test]
fn editing_existing_bibliography_replaces_stale_sources_part_and_keeps_unrelated_custom_xml() {
    use consorsoffice_formats::rich_bibliography::RichSource;

    let (src_bytes, unrelated_custom_xml) =
        build_docx_with_existing_bibliography_and_unrelated_custom_xml();
    let decoded = UniversalFormatConverter::decode_rich(&src_bytes, Some("edit-bib.docx")).unwrap();
    let DecodedContent::Document(mut doc) = decoded.content else {
        panic!("expected document");
    };
    assert_eq!(
        doc.bibliography
            .as_ref()
            .expect("source bibliography")
            .sources[0]
            .tag,
        "Orig2025"
    );

    // Edit existing bibliography in place.
    let bib = doc.bibliography.as_mut().unwrap();
    bib.sources = vec![RichSource {
        tag: "Edited2026".to_string(),
        source_type: "Book".to_string(),
        authors: Vec::new(),
        corporate: Some("개정출판사".to_string()),
        fields: vec![("Title".to_string(), "개정 참고문헌".to_string())],
    }];

    let saved = UniversalFormatConverter::encode_rich(&doc, DocumentFormat::Docx, None)
        .expect("encode edited bibliography");

    // Stale item1.xml / itemProps1.xml / _rels/item1.xml.rels must be pruned; unrelated item2.xml intact!
    let entries = ZipArchiveCodec::unpack(&saved, &ZipSecurityPolicy::default()).unwrap();
    let paths: HashSet<&str> = entries.iter().map(|e| e.path.as_str()).collect();
    assert!(
        !paths.contains("customXml/item1.xml"),
        "stale bibliography customXml/item1.xml must be removed so it cannot mask the edit"
    );
    assert!(!paths.contains("customXml/itemProps1.xml"));
    assert!(!paths.contains("customXml/_rels/item1.xml.rels"));
    assert_eq!(
        entry_utf8(&saved, "customXml/item2.xml"),
        unrelated_custom_xml
    );
    assert!(paths.contains("customXml/item3.xml"));

    let rels_xml = entry_utf8(&saved, "word/_rels/document.xml.rels");
    assert!(
        !rels_xml.contains("../customXml/item1.xml"),
        "stale bibliography relationship must be pruned"
    );
    assert!(rels_xml.contains("../customXml/item2.xml"));
    assert!(rels_xml.contains("../customXml/item3.xml"));

    let ct_xml = entry_utf8(&saved, "[Content_Types].xml");
    assert!(!ct_xml.contains("/customXml/itemProps1.xml"));
    assert!(ct_xml.contains("/customXml/itemProps3.xml"));

    // Reopen must return the edited bibliography, never the stale original!
    let reopened =
        UniversalFormatConverter::decode_rich(&saved, Some("edit-bib-saved.docx")).unwrap();
    let DecodedContent::Document(doc2) = reopened.content else {
        panic!("expected document");
    };
    let bib2 = doc2.bibliography.expect("edited bibliography must persist");
    assert_eq!(bib2.sources.len(), 1);
    assert_eq!(bib2.sources[0].tag, "Edited2026");
    assert_eq!(bib2.sources[0].corporate.as_deref(), Some("개정출판사"));
}

#[test]
fn deleting_existing_bibliography_prunes_sources_part_rels_and_overrides_without_resurrection() {
    let (src_bytes, unrelated_custom_xml) =
        build_docx_with_existing_bibliography_and_unrelated_custom_xml();
    let decoded =
        UniversalFormatConverter::decode_rich(&src_bytes, Some("delete-bib.docx")).unwrap();
    let DecodedContent::Document(mut doc) = decoded.content else {
        panic!("expected document");
    };
    assert!(doc.bibliography.is_some());

    // Delete bibliography completely.
    doc.bibliography = None;

    let saved = UniversalFormatConverter::encode_rich(&doc, DocumentFormat::Docx, None)
        .expect("encode deleted bibliography");
    let entries = ZipArchiveCodec::unpack(&saved, &ZipSecurityPolicy::default()).unwrap();
    let paths: HashSet<&str> = entries.iter().map(|e| e.path.as_str()).collect();
    assert!(!paths.contains("customXml/item1.xml"));
    assert!(!paths.contains("customXml/itemProps1.xml"));
    assert!(!paths.contains("customXml/_rels/item1.xml.rels"));
    assert_eq!(
        entry_utf8(&saved, "customXml/item2.xml"),
        unrelated_custom_xml,
        "unrelated customXml part must remain untouched byte-for-byte"
    );

    let rels_xml = entry_utf8(&saved, "word/_rels/document.xml.rels");
    assert!(!rels_xml.contains("../customXml/item1.xml"));
    assert!(rels_xml.contains("../customXml/item2.xml"));

    let ct_xml = entry_utf8(&saved, "[Content_Types].xml");
    assert!(!ct_xml.contains("/customXml/itemProps1.xml"));

    // Reopen must NOT resurrect the deleted bibliography.
    let reopened =
        UniversalFormatConverter::decode_rich(&saved, Some("delete-bib-saved.docx")).unwrap();
    let DecodedContent::Document(doc2) = reopened.content else {
        panic!("expected document");
    };
    assert!(
        doc2.bibliography.is_none(),
        "deleted bibliography must not resurrect on reopen"
    );
}
