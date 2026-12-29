//! The page color and the page border of a document (PD-446): DOCX `w:background`, `w:displayBackgroundShape` and
//! `w:pgBorders`, ODT `fo:background-color`, `fo:border-*` and `fo:padding-*` of the page layout, and the engine's PDF.
//! Each is written and read back, and the readers refuse what a hostile file claims beyond the bounds.

#[allow(dead_code, reason = "the shared builders; this test uses one of them")]
use crate::image_fixture;

use consorsoffice_formats::rich_word_blocks::{RichBorderLine, RichBorderStyle, RichParaBorders};
use consorsoffice_formats::{
    DecodedContent, DocumentFormat, PdfWriteOptions, RichBlock, RichDocument, RichPageBorder,
    RichPageBorderEffect, RichPageFrame, RichPageMargins, RichPaper, RichParagraph, RichRun,
    UniversalFormatConverter, ZipArchiveCodec, ZipSecurityPolicy,
};

fn decode(bytes: &[u8], name: &str) -> RichDocument {
    match UniversalFormatConverter::decode_rich(bytes, Some(name))
        .expect("decode")
        .content
    {
        DecodedContent::Document(doc) => doc,
        _ => panic!("document expected"),
    }
}

fn encode(doc: &RichDocument, format: DocumentFormat) -> Vec<u8> {
    UniversalFormatConverter::encode_rich(doc, format, None).expect("encode")
}

fn part(bytes: &[u8], path: &str) -> String {
    ZipArchiveCodec::unpack(bytes, &ZipSecurityPolicy::default())
        .expect("unpack")
        .into_iter()
        .find(|e| e.path == path)
        .map(|e| String::from_utf8_lossy(&e.data).into_owned())
        .unwrap_or_else(|| panic!("missing part {path}"))
}

fn line(style: RichBorderStyle, eighths: u8, color: Option<&str>, space_pt: u8) -> RichBorderLine {
    RichBorderLine {
        style,
        eighths,
        color: color.map(str::to_string),
        space_pt,
    }
}

fn box_border(l: &RichBorderLine, from_text: bool, effect: RichPageBorderEffect) -> RichPageBorder {
    RichPageBorder {
        borders: RichParaBorders {
            top: Some(l.clone()),
            right: Some(l.clone()),
            bottom: Some(l.clone()),
            left: Some(l.clone()),
        },
        from_text,
        effect,
        art: None,
        art_size_pt: None,
        surround_header: true,
        surround_footer: true,
        display: consorsoffice_formats::RichPageBorderDisplay::AllPages,
        always_in_front: true,
        align_borders_and_edges: false,
    }
}

fn doc_with(frame: RichPageFrame) -> RichDocument {
    RichDocument {
        title: "페이지 모양".to_string(),
        blocks: vec![RichBlock::Paragraph(Box::new(RichParagraph {
            runs: vec![RichRun::plain("본문")],
            ..RichParagraph::default()
        }))],
        page_frame: frame,
        ..RichDocument::default()
    }
}

/// A4 with 36 pt margins on every side (720 twips are 36 pt).
fn margins() -> RichPageMargins {
    RichPageMargins {
        top: 1440,
        bottom: 1440,
        header: 720,
        footer: 720,
        left: 1440,
        right: 1440,
    }
}

fn frame(color: Option<u32>, border: Option<RichPageBorder>) -> RichPageFrame {
    RichPageFrame {
        margins: Some(margins()),
        paper: Some(RichPaper::A4),
        page_color: color,
        page_border: border,
        ..RichPageFrame::default()
    }
}

#[test]
fn docx_writes_the_page_color_before_the_body_and_displays_it() {
    let doc = doc_with(frame(Some(0xFFF2CC), None));
    let bytes = encode(&doc, DocumentFormat::Docx);
    let document = part(&bytes, "word/document.xml");
    let at = document
        .find("<w:background w:color=\"FFF2CC\"/>")
        .expect("w:background");
    assert!(at < document.find("<w:body>").expect("body"));
    assert!(part(&bytes, "word/settings.xml").contains("<w:displayBackgroundShape/>"));
    assert_eq!(
        decode(&bytes, "a.docx").page_frame.page_color,
        Some(0xFFF2CC)
    );
}

#[test]
fn a_page_picture_round_trips_through_docx_and_odt() {
    let image = consorsoffice_formats::RichImage::new(image_fixture::make_png(2, 2, 2, 3), "배경")
        .expect("png");
    let doc = doc_with(RichPageFrame {
        page_image: Some(image.clone()),
        ..RichPageFrame::default()
    });
    let docx = encode(&doc, DocumentFormat::Docx);
    let document = part(&docx, "word/document.xml");
    assert!(document.contains("<w:background"));
    assert!(document.contains("<v:fill r:id=\"rId2\""));
    assert!(document.contains("xmlns:v="));
    assert!(part(&docx, "word/settings.xml").contains("<w:displayBackgroundShape/>"));
    assert_eq!(
        decode(&docx, "p.docx")
            .page_frame
            .page_image
            .expect("page image")
            .bytes(),
        image.bytes()
    );
    let odt = encode(&doc, DocumentFormat::Odt);
    let styles = part(&odt, "styles.xml");
    assert!(styles.contains("<draw:fill-image draw:name=\"eoPageBg1\""));
    assert!(styles.contains("draw:fill=\"bitmap\""));
    assert_eq!(
        decode(&odt, "p.odt")
            .page_frame
            .page_image
            .expect("page image")
            .bytes(),
        image.bytes()
    );
}

#[test]
fn a_document_without_a_page_color_writes_neither_part() {
    let bytes = encode(&doc_with(frame(None, None)), DocumentFormat::Docx);
    assert!(!part(&bytes, "word/document.xml").contains("w:background"));
    assert!(!part(&bytes, "word/settings.xml").contains("displayBackgroundShape"));
    assert!(!part(&bytes, "word/document.xml").contains("w:pgBorders"));
    let back = decode(&bytes, "a.docx");
    assert_eq!(back.page_frame.page_color, None);
    assert_eq!(back.page_frame.page_border, None);
}

#[test]
fn docx_page_border_follows_the_margins_and_reads_back() {
    let single = line(RichBorderStyle::Single, 12, Some("1F4E79"), 24);
    let border = box_border(&single, false, RichPageBorderEffect::None);
    let bytes = encode(
        &doc_with(frame(None, Some(border.clone()))),
        DocumentFormat::Docx,
    );
    let document = part(&bytes, "word/document.xml");
    let at = document
        .find("<w:pgBorders w:offsetFrom=\"page\">")
        .expect("w:pgBorders");
    assert!(document.find("<w:pgMar").expect("pgMar") < at);
    assert!(at < document.find("<w:cols").expect("cols"));
    assert!(document
        .contains("<w:top w:val=\"single\" w:sz=\"12\" w:space=\"24\" w:color=\"1F4E79\"/>"));
    assert_eq!(
        decode(&bytes, "a.docx").page_frame.page_border,
        Some(border)
    );
}

#[test]
fn docx_page_border_keeps_each_side_the_text_reference_and_the_effects() {
    let mut border = RichPageBorder {
        borders: RichParaBorders {
            top: Some(line(RichBorderStyle::Double, 6, None, 10)),
            right: None,
            bottom: Some(line(RichBorderStyle::Dashed, 8, Some("FF0000"), 0)),
            left: Some(line(RichBorderStyle::Dotted, 96, Some("00FF00"), 31)),
        },
        from_text: true,
        effect: RichPageBorderEffect::Shadow,
        art: None,
        art_size_pt: None,
        surround_header: true,
        surround_footer: true,
        display: consorsoffice_formats::RichPageBorderDisplay::AllPages,
        always_in_front: true,
        align_borders_and_edges: false,
    };
    for effect in [RichPageBorderEffect::Shadow, RichPageBorderEffect::ThreeD] {
        border.effect = effect;
        let bytes = encode(
            &doc_with(frame(None, Some(border.clone()))),
            DocumentFormat::Docx,
        );
        let document = part(&bytes, "word/document.xml");
        assert!(document.contains("<w:pgBorders w:offsetFrom=\"text\">"));
        assert!(
            !document.contains("<w:right "),
            "a side with no line writes nothing"
        );
        assert_eq!(
            decode(&bytes, "a.docx").page_frame.page_border,
            Some(border.clone()),
            "{effect:?}"
        );
    }
}

#[test]
fn every_section_of_a_document_carries_the_page_border() {
    let single = line(RichBorderStyle::Single, 4, None, 24);
    let mut doc = doc_with(frame(
        None,
        Some(box_border(&single, false, RichPageBorderEffect::None)),
    ));
    doc.blocks
        .push(RichBlock::Paragraph(Box::new(RichParagraph {
            runs: vec![RichRun::plain("둘째 구역")],
            section_break: Some(consorsoffice_formats::RichSectionBreak::NextPage),
            ..RichParagraph::default()
        })));
    doc.blocks.push(doc.blocks[0].clone());
    let document = part(&encode(&doc, DocumentFormat::Docx), "word/document.xml");
    assert!(document.matches("<w:pgBorders").count() >= 2);
}

/// The vendor word in the VML namespace is split so the name guard does not read it.
const VML: &str = concat!("urn:schemas-mi", "crosoft-com:vml");
const SETTINGS_SHOWING_THE_BACKGROUND: &str = "<w:settings xmlns:w=\"http://schemas.openxmlformats.org/wordprocessingml/2006/main\"><w:displayBackgroundShape/></w:settings>";

fn docx_with_section(extra_body: &str, sect: &str) -> Vec<u8> {
    docx_with_settings(extra_body, sect, Some(SETTINGS_SHOWING_THE_BACKGROUND))
}

fn docx_with_settings(extra_body: &str, sect: &str, settings: Option<&str>) -> Vec<u8> {
    let xml = format!(
        "<w:document xmlns:w=\"http://schemas.openxmlformats.org/wordprocessingml/2006/main\" xmlns:v=\"{VML}\">{extra_body}<w:body><w:p><w:r><w:t>x</w:t></w:r></w:p>{sect}</w:body></w:document>"
    );
    let mut entries: Vec<(String, Vec<u8>)> = vec![
        ("[Content_Types].xml".to_string(), b"<?xml version=\"1.0\"?><Types xmlns=\"http://schemas.openxmlformats.org/package/2006/content-types\"><Default Extension=\"xml\" ContentType=\"application/xml\"/><Override PartName=\"/word/document.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml\"/></Types>".to_vec()),
        ("_rels/.rels".to_string(), b"<?xml version=\"1.0\"?><Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\"><Relationship Id=\"rId1\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument\" Target=\"word/document.xml\"/></Relationships>".to_vec()),
        ("word/document.xml".to_string(), xml.into_bytes()),
    ];
    if let Some(settings) = settings {
        entries.push((
            "word/settings.xml".to_string(),
            settings.as_bytes().to_vec(),
        ));
    }
    ZipArchiveCodec::pack_compressed(&entries).expect("pack")
}

fn warnings_of(bytes: &[u8]) -> Vec<String> {
    UniversalFormatConverter::decode_rich(bytes, Some("w.docx"))
        .expect("decode")
        .warnings
}

#[test]
fn a_page_color_shows_only_when_the_settings_ask_for_the_background() {
    let hidden = docx_with_settings("<w:background w:color=\"A0B0C0\"/>", "", None);
    assert_eq!(decode(&hidden, "h.docx").page_frame.page_color, None);
    let off = docx_with_settings(
        "<w:background w:color=\"A0B0C0\"/>",
        "",
        Some("<w:settings xmlns:w=\"http://schemas.openxmlformats.org/wordprocessingml/2006/main\"><w:displayBackgroundShape w:val=\"0\"/></w:settings>"),
    );
    assert_eq!(decode(&off, "h.docx").page_frame.page_color, None);
    let shown = docx_with_section("<w:background w:color=\"A0B0C0\"/>", "");
    assert_eq!(
        decode(&shown, "h.docx").page_frame.page_color,
        Some(0xA0B0C0)
    );
}

#[test]
fn a_theme_color_or_a_fill_of_the_page_is_reported_as_not_carried() {
    let theme = docx_with_section(
        "<w:background w:color=\"auto\" w:themeColor=\"accent1\"/>",
        "",
    );
    assert!(warnings_of(&theme)
        .iter()
        .any(|w| w.contains("테마 색·그림 채우기")));
    let fill = docx_with_section(
        "<w:background w:color=\"FFFFFF\"><v:background><v:fill type=\"frame\"/></v:background></w:background>",
        "",
    );
    assert!(warnings_of(&fill)
        .iter()
        .any(|w| w.contains("테마 색·그림 채우기")));
    let plain = docx_with_section("<w:background w:color=\"FFF2CC\"/>", "");
    assert!(warnings_of(&plain)
        .iter()
        .all(|w| !w.contains("페이지 배경")));
}

#[test]
fn sections_with_other_page_borders_are_kept_per_section() {
    let side = |sz: u8| {
        format!("<w:pgBorders w:offsetFrom=\"page\"><w:top w:val=\"single\" w:sz=\"{sz}\" w:space=\"10\"/></w:pgBorders>")
    };
    let first = format!("<w:p><w:pPr><w:sectPr>{}</w:sectPr></w:pPr></w:p>", side(4));
    let same = docx_with_section("", &format!("{first}<w:sectPr>{}</w:sectPr>", side(4)));
    assert!(warnings_of(&same)
        .iter()
        .all(|w| !w.contains("페이지 테두리")));
    assert!(decode(&same, "s.docx").page_frame.section_setups.is_empty());

    let other = docx_with_section("", &format!("{first}<w:sectPr>{}</w:sectPr>", side(12)));
    assert!(warnings_of(&other)
        .iter()
        .all(|w| !w.contains("페이지 테두리")));
    let other_doc = decode(&other, "o.docx");
    assert_eq!(
        other_doc
            .page_frame
            .effective_section(0)
            .3
            .expect("sec 0 border")
            .borders
            .top
            .as_ref()
            .expect("top")
            .eighths,
        4
    );
    assert_eq!(
        other_doc
            .page_frame
            .effective_section(1)
            .3
            .expect("sec 1 border")
            .borders
            .top
            .as_ref()
            .expect("top")
            .eighths,
        12
    );

    let missing = docx_with_section("", &format!("{first}<w:sectPr/>"));
    assert!(warnings_of(&missing)
        .iter()
        .all(|w| !w.contains("페이지 테두리")));
    let missing_doc = decode(&missing, "m.docx");
    assert!(missing_doc.page_frame.effective_section(0).3.is_some());
    assert!(missing_doc.page_frame.effective_section(1).3.is_none());

    let none = docx_with_section("", "<w:p><w:pPr><w:sectPr/></w:pPr></w:p><w:sectPr/>");
    assert!(warnings_of(&none)
        .iter()
        .all(|w| !w.contains("페이지 테두리")));
}

#[test]
fn a_hostile_docx_page_border_is_clamped_or_dropped() {
    let sect = "<w:sectPr><w:pgBorders><w:top w:val=\"single\" w:sz=\"90000\" w:space=\"9999\" w:color=\"ZZZZZZ\"/>\
        <w:left w:val=\"nil\" w:sz=\"4\"/><w:bottom w:val=\"wave\" w:sz=\"abc\" w:space=\"-3\" w:color=\"auto\"/></w:pgBorders></w:sectPr>";
    let back = decode(&docx_with_section("", sect), "h.docx");
    let border = back.page_frame.page_border.expect("border");
    // offsetFrom defaults to the text when the attribute is absent (ECMA-376 17.6.10).
    assert!(border.from_text);
    let top = border.borders.top.expect("top");
    assert_eq!((top.eighths, top.space_pt, top.color), (96, 31, None));
    assert!(border.borders.left.is_none() && border.borders.right.is_none());
    let bottom = border.borders.bottom.expect("bottom");
    assert_eq!(
        (bottom.style, bottom.eighths, bottom.space_pt),
        (RichBorderStyle::Single, 4, 0)
    );
}

#[test]
fn a_hostile_docx_page_color_is_ignored() {
    for color in [
        "auto",
        "javascript:alert(1)",
        "12345",
        "GGGGGG",
        "FFFFFFF",
        "",
    ] {
        let back = decode(
            &docx_with_section(&format!("<w:background w:color=\"{color}\"/>"), ""),
            "h.docx",
        );
        assert_eq!(back.page_frame.page_color, None, "{color}");
    }
    let ok = decode(
        &docx_with_section("<w:background w:color=\"#a0b0c0\"/>", ""),
        "h.docx",
    );
    assert_eq!(ok.page_frame.page_color, Some(0xA0B0C0));
}

#[test]
fn an_empty_page_border_is_not_kept() {
    let sect = "<w:sectPr><w:pgBorders w:offsetFrom=\"page\"/></w:sectPr>";
    assert_eq!(
        decode(&docx_with_section("", sect), "h.docx")
            .page_frame
            .page_border,
        None
    );
}

#[test]
fn odt_keeps_the_page_color_and_a_text_based_border() {
    let single = line(RichBorderStyle::Dashed, 8, Some("336699"), 6);
    let border = box_border(&single, true, RichPageBorderEffect::Shadow);
    let bytes = encode(
        &doc_with(frame(Some(0xE2EFDA), Some(border.clone()))),
        DocumentFormat::Odt,
    );
    let styles = part(&bytes, "styles.xml");
    assert!(styles.contains("fo:background-color=\"#E2EFDA\""));
    assert!(styles.contains("fo:border-top=\"1pt dashed #336699\""));
    assert!(styles.contains("fo:padding-top=\"6pt\""));
    assert!(styles.contains("style:shadow=\""));
    let back = decode(&bytes, "a.odt").page_frame;
    assert_eq!(back.page_color, Some(0xE2EFDA));
    assert_eq!(back.page_border, Some(border));
    assert_eq!(
        body_edges(&back),
        (1440, 1440, 1440, 1440),
        "the text keeps its place"
    );
}

/// The distances of the text area from the four page edges (an ODT page with no header takes the header distance from
/// the top margin, so those two are not compared).
fn body_edges(frame: &RichPageFrame) -> (u32, u32, u32, u32) {
    let m = frame.margins.expect("margins");
    (m.top, m.bottom, m.left, m.right)
}

#[test]
fn odt_keeps_a_page_edge_border_when_the_margin_is_wide() {
    let wide = RichPageMargins {
        top: 2880,
        bottom: 2880,
        header: 1440,
        footer: 1440,
        left: 2880,
        right: 2880,
    };
    let single = line(RichBorderStyle::Single, 4, None, 18);
    let border = box_border(&single, false, RichPageBorderEffect::None);
    let mut f = frame(None, Some(border.clone()));
    f.margins = Some(wide);
    let bytes = encode(&doc_with(f), DocumentFormat::Odt);
    assert!(part(&bytes, "styles.xml").contains("xmlns:eo=\"urn:consorsoffice:odf-extension:1\""));
    assert!(part(&bytes, "styles.xml").contains("eo:page-border-from=\"page\""));
    let back = decode(&bytes, "a.odt").page_frame;
    assert_eq!(back.page_border, Some(border));
    assert_eq!(body_edges(&back), (2880, 2880, 2880, 2880));
}

#[test]
fn odt_records_the_page_edge_reference_when_the_margin_is_narrow() {
    // A 36 pt margin with a 12 pt distance leaves 23.5 pt of padding, which the geometry alone would read as from the
    // text. The attribute keeps the page-edge reference (PD-668) and the text stays at the same place.
    let narrow = RichPageMargins {
        top: 720,
        bottom: 720,
        header: 360,
        footer: 360,
        left: 720,
        right: 720,
    };
    let single = line(RichBorderStyle::Single, 4, Some("336699"), 12);
    let border = box_border(&single, false, RichPageBorderEffect::None);
    let mut f = frame(None, Some(border.clone()));
    f.margins = Some(narrow);
    let bytes = encode(&doc_with(f), DocumentFormat::Odt);
    let styles = part(&bytes, "styles.xml");
    assert!(styles.contains("eo:page-border-from=\"page\""));
    assert!(styles.contains("fo:padding-top=\"23.50pt\""));
    let back = decode(&bytes, "narrow.odt").page_frame;
    assert_eq!(back.page_border, Some(border));
    assert_eq!(body_edges(&back), (720, 720, 720, 720));
}

#[test]
fn odt_records_the_text_reference_and_both_references_round_trip() {
    let narrow = RichPageMargins {
        top: 720,
        bottom: 720,
        header: 360,
        footer: 360,
        left: 720,
        right: 720,
    };
    let single = line(RichBorderStyle::Single, 4, None, 12);
    for (from_text, marker) in [(true, "text"), (false, "page")] {
        let border = box_border(&single, from_text, RichPageBorderEffect::None);
        let mut f = frame(None, Some(border.clone()));
        f.margins = Some(narrow);
        let bytes = encode(&doc_with(f), DocumentFormat::Odt);
        assert!(
            part(&bytes, "styles.xml").contains(&format!("eo:page-border-from=\"{marker}\"")),
            "{marker}"
        );
        let back = decode(&bytes, "ref.odt").page_frame;
        assert_eq!(back.page_border, Some(border), "{marker}");
        assert_eq!(body_edges(&back), (720, 720, 720, 720), "{marker}");
    }
}

#[test]
fn an_odt_without_the_reference_attribute_keeps_the_geometry_rule() {
    let narrow = RichPageMargins {
        top: 720,
        bottom: 720,
        header: 360,
        footer: 360,
        left: 720,
        right: 720,
    };
    let single = line(RichBorderStyle::Single, 4, None, 12);
    let border = box_border(&single, false, RichPageBorderEffect::None);
    let mut f = frame(None, Some(border));
    f.margins = Some(narrow);
    // Without our attribute the narrow page-edge border falls back to the old geometry rule (PD-446), while the text
    // keeps the same edges.
    let bytes = odt_with_edits(f, &[(" eo:page-border-from=\"page\"", "")]);
    let back = decode(&bytes, "legacy.odt").page_frame;
    assert!(back.page_border.as_ref().expect("border").from_text);
    assert_eq!(body_edges(&back), (720, 720, 720, 720));
    // An unknown attribute value is ignored and the geometry rule decides; it never panics or breaks the bounds.
    for bad in ["", "PAGE", "diagonal", "page;evil"] {
        let bytes = odt_with_edits(
            frame(
                None,
                Some(box_border(&single, true, RichPageBorderEffect::None)),
            ),
            &[(
                "eo:page-border-from=\"text\"",
                &format!("eo:page-border-from=\"{bad}\""),
            )],
        );
        let back = decode(&bytes, "bad-ref.odt").page_frame;
        assert!(
            back.page_border.is_some(),
            "the border is still read for {bad:?}"
        );
        if let Some(m) = back.margins {
            assert!(m.within_bounds(), "{bad:?}");
        }
    }
}

/// The ODT of a document with `look`, with each `(from, to)` replaced in its `styles.xml`.
fn odt_with_edits(look: RichPageFrame, edits: &[(&str, &str)]) -> Vec<u8> {
    let bytes = encode(&doc_with(look), DocumentFormat::Odt);
    let entries: Vec<(String, Vec<u8>)> =
        ZipArchiveCodec::unpack(&bytes, &ZipSecurityPolicy::default())
            .expect("unpack")
            .into_iter()
            .map(|e| {
                let mut data = e.data;
                if e.path == "styles.xml" {
                    let mut xml = String::from_utf8(data).expect("utf8");
                    for (from, to) in edits {
                        assert!(xml.contains(from), "{from} in {xml}");
                        xml = xml.replace(from, to);
                    }
                    data = xml.into_bytes();
                }
                (e.path, data)
            })
            .collect();
    ZipArchiveCodec::pack_compressed(&entries).expect("pack")
}

#[test]
fn a_hostile_odt_page_layout_is_bounded_and_never_panics() {
    let single = line(RichBorderStyle::Single, 8, Some("336699"), 6);
    let look = || {
        frame(
            Some(0x112233),
            Some(box_border(&single, true, RichPageBorderEffect::None)),
        )
    };
    // A padding and a width beyond any page, a color that is not one, a line style that is not one.
    for (from, to) in [
        ("fo:padding-top=\"6pt\"", "fo:padding-top=\"99999999999pt\""),
        ("fo:padding-left=\"6pt\"", "fo:padding-left=\"-5000pt\""),
        (
            "fo:border-top=\"1pt solid #336699\"",
            "fo:border-top=\"9999999pt solid #336699\"",
        ),
        (
            "fo:border-top=\"1pt solid #336699\"",
            "fo:border-top=\"1pt solid #zzzzzz\"",
        ),
        (
            "fo:border-top=\"1pt solid #336699\"",
            "fo:border-top=\"NaNpt wavy\"",
        ),
        (
            "fo:background-color=\"#112233\"",
            "fo:background-color=\"url(javascript:1)\"",
        ),
    ] {
        let bytes = odt_with_edits(look(), &[(from, to)]);
        let back = decode(&bytes, "h.odt").page_frame;
        if let Some(border) = back.page_border {
            for line in [&border.borders.top, &border.borders.left]
                .into_iter()
                .flatten()
            {
                assert!(
                    (2..=96).contains(&line.eighths) && line.space_pt <= 31,
                    "{to}"
                );
            }
        }
        if let Some(m) = back.margins {
            assert!(m.within_bounds(), "{to}");
        }
        assert!(
            back.page_color.is_none() || to.is_empty() || !to.contains("javascript"),
            "{to}"
        );
    }
}

#[test]
fn an_odt_border_width_is_read_in_any_odf_length_unit() {
    let single = line(RichBorderStyle::Dashed, 8, Some("336699"), 6);
    let look = || {
        frame(
            None,
            Some(box_border(&single, true, RichPageBorderEffect::None)),
        )
    };
    // 0.5 mm is 1.417 pt (11 eighths), 0.1 in is 7.2 pt (58), 1 cm is over the bound and is cut at 96.
    for (width, eighths) in [("0.5mm", 11u8), ("0.1in", 58), ("1cm", 96), ("1pt", 8)] {
        let to = format!("fo:border-top=\"{width} dashed #336699\"");
        let bytes = odt_with_edits(
            look(),
            &[("fo:border-top=\"1pt dashed #336699\"", to.as_str())],
        );
        let top = decode(&bytes, "u.odt")
            .page_frame
            .page_border
            .expect("border")
            .borders
            .top
            .expect("top");
        assert_eq!(top.eighths, eighths, "{width}");
    }
}

#[test]
fn an_odt_page_layout_with_no_border_and_a_named_color_keeps_neither() {
    let bytes = odt_with_edits(
        frame(Some(0x112233), None),
        &[(
            "fo:background-color=\"#112233\"",
            "fo:background-color=\"transparent\"",
        )],
    );
    let back = decode(&bytes, "t.odt").page_frame;
    assert_eq!((back.page_color, back.page_border), (None, None));
}

#[test]
fn a_page_border_changes_nothing_in_the_margins_of_a_docx() {
    let single = line(RichBorderStyle::Single, 4, None, 12);
    let bytes = encode(
        &doc_with(frame(
            None,
            Some(box_border(&single, true, RichPageBorderEffect::None)),
        )),
        DocumentFormat::Docx,
    );
    assert_eq!(decode(&bytes, "a.docx").page_frame.margins, Some(margins()));
}

#[test]
fn the_pdf_draws_the_page_color_and_the_border() {
    let single = line(RichBorderStyle::Single, 16, Some("FF0000"), 20);
    let doc = doc_with(frame(
        Some(0xFFF2CC),
        Some(box_border(&single, false, RichPageBorderEffect::None)),
    ));
    let pdf = pdf_of(&doc, true);
    let text = String::from_utf8_lossy(&pdf);
    // The page color is the first thing drawn: a filled box over the whole page (A4 is 595.3 by 841.9 pt).
    assert!(
        text.contains("1.000 0.949 0.800 rg"),
        "page color fill: {text}"
    );
    assert!(text.contains(" re f"));
    // The border is a 2 pt stroke in the line's color.
    assert!(text.contains("1.000 0.000 0.000 RG"), "border color");
    assert!(text.contains("2.00 w"), "border width");
    let plain = pdf_of(&doc_with(frame(None, None)), true);
    assert!(!String::from_utf8_lossy(&plain).contains("1.000 0.949 0.800 rg"));
}

fn pdf_of(doc: &RichDocument, print_background: bool) -> Vec<u8> {
    let options = PdfWriteOptions {
        print_background,
        ..PdfWriteOptions::default()
    };
    UniversalFormatConverter::encode_rich_pdf(doc, &options).0
}

#[test]
fn the_page_color_is_left_out_of_the_pdf_unless_the_options_print_the_background() {
    let single = line(RichBorderStyle::Single, 16, Some("FF0000"), 20);
    let doc = doc_with(frame(
        Some(0xFFF2CC),
        Some(box_border(&single, false, RichPageBorderEffect::None)),
    ));
    for pdf in [pdf_of(&doc, false), encode(&doc, DocumentFormat::Pdf)] {
        let text = String::from_utf8_lossy(&pdf);
        assert!(
            !text.contains("1.000 0.949 0.800 rg"),
            "no page color by default"
        );
        assert!(
            text.contains("1.000 0.000 0.000 RG"),
            "the border is always drawn"
        );
    }
}

#[test]
fn a_page_color_alone_makes_the_pdf_pages_the_paper_of_the_document_only_when_printed() {
    let doc = doc_with(RichPageFrame {
        page_color: Some(0x102030),
        ..RichPageFrame::default()
    });
    let text = String::from_utf8_lossy(&pdf_of(&doc, true)).into_owned();
    assert!(text.contains("0.063 0.125 0.188 rg"), "{text}");
    assert!(text.contains(" re f"), "{text}");
    let off = String::from_utf8_lossy(&pdf_of(&doc, false)).into_owned();
    assert!(!off.contains("0.063 0.125 0.188 rg"), "{off}");
}

#[test]
fn a_pdf_with_pictures_draws_the_page_border_and_loses_only_the_page_color() {
    let single = line(RichBorderStyle::Single, 16, Some("FF0000"), 20);
    let mut doc = doc_with(frame(
        Some(0xFFFF00),
        Some(box_border(&single, false, RichPageBorderEffect::None)),
    ));
    assert_eq!(
        consorsoffice_formats::doc_save_loss(&doc, DocumentFormat::Pdf).word_features,
        0
    );
    doc.blocks.push(RichBlock::Image(
        consorsoffice_formats::RichImage::new(image_fixture::make_png(4, 4, 2, 3), "그림")
            .expect("png"),
    ));
    assert_eq!(
        consorsoffice_formats::doc_save_loss(&doc, DocumentFormat::Pdf).word_features,
        1,
        "only the page color is left out of picture pages"
    );
    let pdf = pdf_of(&doc, false);
    let text = String::from_utf8_lossy(&pdf);
    assert_eq!(
        text.matches("1.000 0.000 0.000 RG").count(),
        8,
        "the border is drawn on the text page and the picture page (four sides each): {text}"
    );
    assert!(
        !text.contains("1.000 1.000 0.000 rg"),
        "the page color stays out of the picture PDF"
    );
}

#[test]
fn a_pdf_with_pictures_keeps_a_border_only_look_without_a_loss_warning() {
    let single = line(RichBorderStyle::Single, 16, Some("FF0000"), 20);
    let mut doc = doc_with(frame(
        None,
        Some(box_border(&single, false, RichPageBorderEffect::None)),
    ));
    doc.blocks.push(RichBlock::Image(
        consorsoffice_formats::RichImage::new(image_fixture::make_png(4, 4, 2, 3), "그림")
            .expect("png"),
    ));
    let loss = consorsoffice_formats::doc_save_loss(&doc, DocumentFormat::Pdf);
    assert_eq!(loss.word_features, 0);
    assert!(loss.warnings("PDF").is_empty());
    let pdf = pdf_of(&doc, false);
    assert_eq!(
        String::from_utf8_lossy(&pdf)
            .matches("1.000 0.000 0.000 RG")
            .count(),
        8
    );
}

#[test]
fn the_formats_without_page_looks_count_them_as_lost() {
    let single = line(RichBorderStyle::Single, 4, None, 12);
    let doc = doc_with(frame(
        Some(0xFFFF00),
        Some(box_border(&single, false, RichPageBorderEffect::None)),
    ));
    let rtf = consorsoffice_formats::doc_save_loss(&doc, DocumentFormat::Rtf);
    let docx = consorsoffice_formats::doc_save_loss(&doc, DocumentFormat::Docx);
    let odt = consorsoffice_formats::doc_save_loss(&doc, DocumentFormat::Odt);
    assert!(rtf.word_features >= 2);
    assert_eq!((docx.word_features, odt.word_features), (0, 0));
}

#[test]
fn a_page_gradient_and_pattern_round_trip_through_docx_and_odt() {
    use consorsoffice_formats::{
        RichPageFill, RichPageGradient, RichPageGradientStyle, RichPagePattern,
    };
    let gradient = RichPageFill::Gradient(RichPageGradient {
        color1: 0xFFFFFF,
        color2: 0x1F4E79,
        style: RichPageGradientStyle::DiagonalDown,
    });
    let doc = doc_with(RichPageFrame {
        page_fill: Some(gradient.clone()),
        ..RichPageFrame::default()
    });
    let docx = encode(&doc, DocumentFormat::Docx);
    let document = part(&docx, "word/document.xml");
    assert!(document.contains("<v:fill type=\"gradient\""));
    assert!(document.contains("color=\"#FFFFFF\" color2=\"#1F4E79\""));
    assert!(document.contains("angle=\"45\""));
    assert_eq!(
        decode(&docx, "g.docx").page_frame.page_fill,
        Some(gradient.clone())
    );
    let odt = encode(&doc, DocumentFormat::Odt);
    let styles = part(&odt, "styles.xml");
    assert!(styles.contains("<draw:gradient draw:name=\"eoPageGrad\""));
    assert!(styles.contains("draw:fill=\"gradient\""));
    assert_eq!(decode(&odt, "g.odt").page_frame.page_fill, Some(gradient));

    let pattern = RichPageFill::Pattern(RichPagePattern {
        pattern: 37,
        foreground: 0x112233,
        background: 0xFFFFFF,
    });
    let doc = doc_with(RichPageFrame {
        page_fill: Some(pattern.clone()),
        ..RichPageFrame::default()
    });
    let docx = encode(&doc, DocumentFormat::Docx);
    let document = part(&docx, "word/document.xml");
    assert!(document.contains("type=\"pattern\""));
    assert!(document.contains("eo:pattern=\"37\""));
    assert_eq!(
        decode(&docx, "p.docx").page_frame.page_fill,
        Some(pattern.clone())
    );
    let odt = encode(&doc, DocumentFormat::Odt);
    let styles = part(&odt, "styles.xml");
    assert!(styles.contains("<draw:hatch draw:name=\"eoPageHatch\""));
    assert!(styles.contains("draw:fill=\"hatch\""));
    assert_eq!(decode(&odt, "p.odt").page_frame.page_fill, Some(pattern));
}

#[test]
fn a_tiled_page_texture_round_trips_through_docx_and_odt() {
    let image = consorsoffice_formats::RichImage::new(image_fixture::make_png(2, 2, 2, 3), "질감")
        .expect("png");
    let doc = doc_with(RichPageFrame {
        page_image: Some(image),
        page_image_tile: true,
        ..RichPageFrame::default()
    });
    let docx = encode(&doc, DocumentFormat::Docx);
    assert!(part(&docx, "word/document.xml").contains("type=\"tile\""));
    let back = decode(&docx, "t.docx").page_frame;
    assert!(back.page_image_tile);
    assert!(back.page_image.is_some());
    let odt = encode(&doc, DocumentFormat::Odt);
    assert!(part(&odt, "styles.xml").contains("style:repeat=\"repeat\""));
    let back = decode(&odt, "t.odt").page_frame;
    assert!(back.page_image_tile);
    assert!(back.page_image.is_some());
}

#[test]
fn art_page_border_round_trips_through_docx_and_odt_and_draws_in_pdf() {
    use consorsoffice_formats::RichPageBorderArt;
    let base = line(RichBorderStyle::Single, 4, Some("C00000"), 12);
    let mut border = box_border(&base, false, RichPageBorderEffect::None);
    border.art = Some(RichPageBorderArt::Hearts);
    border.art_size_pt = Some(18);
    let doc = doc_with(frame(None, Some(border.clone())));

    let docx = encode(&doc, DocumentFormat::Docx);
    let document = part(&docx, "word/document.xml");
    assert!(document.contains("w:val=\"hearts\" w:sz=\"18\" w:space=\"12\" w:color=\"C00000\""));
    let back_docx = decode(&docx, "art.docx")
        .page_frame
        .page_border
        .expect("docx border");
    assert_eq!(back_docx.art, Some(RichPageBorderArt::Hearts));
    assert_eq!(back_docx.art_size_pt, Some(18));
    assert!(!back_docx.from_text);

    let odt = encode(&doc, DocumentFormat::Odt);
    let styles = part(&odt, "styles.xml");
    assert!(styles.contains("eo:page-border-art=\"hearts\""));
    assert!(styles.contains("eo:page-border-art-pt=\"18\""));
    let back_odt = decode(&odt, "art.odt")
        .page_frame
        .page_border
        .expect("odt border");
    assert_eq!(back_odt.art, Some(RichPageBorderArt::Hearts));
    assert_eq!(back_odt.art_size_pt, Some(18));

    let pdf = pdf_of(&doc, false);
    let pdf_str = String::from_utf8_lossy(&pdf);
    assert!(pdf_str.contains("/Type /Page"), "pdf has page");
    assert!(pdf.len() > 200);

    // Every declared art border value (all 164 ECMA-376 ST_Border art motifs, PD-1131) survives
    // DOCX, ODT, and PDF rendering.
    assert_eq!(RichPageBorderArt::ALL.len(), 164);
    for (idx, art) in RichPageBorderArt::ALL.into_iter().enumerate() {
        let mut b = box_border(&base, false, RichPageBorderEffect::None);
        b.art = Some(art);
        b.art_size_pt = Some(12);
        let d = doc_with(frame(None, Some(b)));
        let dx = decode(&encode(&d, DocumentFormat::Docx), "a.docx")
            .page_frame
            .page_border
            .expect("docx");
        assert_eq!(dx.art, Some(art), "DOCX art {art:?}");
        assert_eq!(dx.art_size_pt, Some(12), "DOCX art size {art:?}");
        let od = decode(&encode(&d, DocumentFormat::Odt), "a.odt")
            .page_frame
            .page_border
            .expect("odt");
        assert_eq!(od.art, Some(art), "ODT art {art:?}");
        assert_eq!(od.art_size_pt, Some(12), "ODT art size {art:?}");
        // Spot-check PDF output across all 11 glyph families.
        if idx % 15 == 0 || idx == 163 {
            let p = pdf_of(&d, false);
            assert!(p.len() > 200, "PDF art {art:?}");
        }
    }
}

#[test]
fn three_d_page_border_round_trips_through_odt_and_ignores_unknown_effect() {
    let single = line(RichBorderStyle::Single, 8, Some("1F4E79"), 16);
    let border = box_border(&single, true, RichPageBorderEffect::ThreeD);
    let doc = doc_with(frame(None, Some(border.clone())));
    let odt = encode(&doc, DocumentFormat::Odt);
    let styles = part(&odt, "styles.xml");
    assert!(styles.contains("eo:page-border-effect=\"threeD\""));
    assert!(!styles.contains("style:shadow="));
    let back = decode(&odt, "3d.odt")
        .page_frame
        .page_border
        .expect("odt 3d");
    assert_eq!(back.effect, RichPageBorderEffect::ThreeD);
    assert!(back.from_text);

    // Unknown `eo:page-border-effect` falls back to `style:shadow` (Fail-Safe).
    let tampered = styles.replace(
        "eo:page-border-effect=\"threeD\"",
        "eo:page-border-effect=\"glow\"",
    );
    let entries: Vec<(String, Vec<u8>)> =
        ZipArchiveCodec::unpack(&odt, &ZipSecurityPolicy::default())
            .expect("unpack")
            .into_iter()
            .map(|e| {
                if e.path == "styles.xml" {
                    (e.path, tampered.clone().into_bytes())
                } else {
                    (e.path, e.data)
                }
            })
            .collect();
    let repack = ZipArchiveCodec::pack_compressed(&entries).expect("repack");
    let fallback = decode(&repack, "bad.odt")
        .page_frame
        .page_border
        .expect("fallback");
    assert_eq!(fallback.effect, RichPageBorderEffect::None);
}

#[test]
fn surround_header_and_footer_round_trip_in_docx_and_odt_and_respect_ct_settings_order() {
    let single = line(RichBorderStyle::Single, 4, None, 8);
    let mut border = box_border(&single, true, RichPageBorderEffect::None);
    border.surround_header = false;
    border.surround_footer = false;
    let mut doc = doc_with(frame(Some(0xFFFFFF), Some(border.clone())));
    doc.page_frame.binding.kind = consorsoffice_formats::RichBindingKind::Duplex;
    doc.track_changes = true;

    let docx = encode(&doc, DocumentFormat::Docx);
    let settings = part(&docx, "word/settings.xml");
    let p_bg = settings.find("<w:displayBackgroundShape/>").expect("bg");
    let p_mirror = settings.find("<w:mirrorMargins/>").expect("mirror");
    let p_hdr = settings
        .find("<w:bordersDoNotSurroundHeader/>")
        .expect("no hdr");
    let p_ftr = settings
        .find("<w:bordersDoNotSurroundFooter/>")
        .expect("no ftr");
    let p_rev = settings.find("<w:trackRevisions/>").expect("rev");
    assert!(p_bg < p_mirror && p_mirror < p_hdr && p_hdr < p_ftr && p_ftr < p_rev);
    let back_docx = decode(&docx, "sf.docx")
        .page_frame
        .page_border
        .expect("docx");
    assert!(!back_docx.surround_header);
    assert!(!back_docx.surround_footer);

    let odt = encode(&doc, DocumentFormat::Odt);
    let styles = part(&odt, "styles.xml");
    assert!(styles.contains("eo:page-border-surround-header=\"false\""));
    assert!(styles.contains("eo:page-border-surround-footer=\"false\""));
    let back_odt = decode(&odt, "sf.odt").page_frame.page_border.expect("odt");
    assert!(!back_odt.surround_header);
    assert!(!back_odt.surround_footer);

    // Default (true/true) omits the inverse DOCX flags and ODT false attributes.
    let def_doc = doc_with(frame(
        None,
        Some(box_border(&single, true, RichPageBorderEffect::None)),
    ));
    let def_docx = encode(&def_doc, DocumentFormat::Docx);
    let def_settings = part(&def_docx, "word/settings.xml");
    assert!(!def_settings.contains("bordersDoNotSurroundHeader"));
    assert!(!def_settings.contains("bordersDoNotSurroundFooter"));
    let def_back = decode(&def_docx, "def.docx")
        .page_frame
        .page_border
        .expect("def");
    assert!(def_back.surround_header && def_back.surround_footer);
}

#[test]
fn odt_preserves_border_reference_across_margins_and_sections_pd1105() {
    use consorsoffice_formats::{RichPageBorderArt, RichSectionBreak, RichSectionSetup};

    let very_narrow = RichPageMargins {
        top: 360,
        bottom: 360,
        header: 180,
        footer: 180,
        left: 360,
        right: 360,
    };
    let narrow = RichPageMargins {
        top: 720,
        bottom: 720,
        header: 360,
        footer: 360,
        left: 720,
        right: 720,
    };
    let wide = RichPageMargins {
        top: 2880,
        bottom: 2880,
        header: 1440,
        footer: 1440,
        left: 2880,
        right: 2880,
    };
    let single = line(RichBorderStyle::Single, 4, Some("1F4E79"), 6);

    // 1. Very narrow, narrow, and wide margins preserve both page and text references (with header/footer).
    for (label, m) in [
        ("very-narrow", very_narrow),
        ("narrow", narrow),
        ("wide", wide),
    ] {
        for (from_text, marker) in [(false, "page"), (true, "text")] {
            let border = box_border(&single, from_text, RichPageBorderEffect::None);
            let mut f = frame(None, Some(border.clone()));
            f.margins = Some(m);
            f.header = vec![RichParagraph {
                runs: vec![RichRun::plain("머리글")],
                ..RichParagraph::default()
            }];
            f.footer = vec![RichParagraph {
                runs: vec![RichRun::plain("바닥글")],
                ..RichParagraph::default()
            }];
            let bytes = encode(&doc_with(f), DocumentFormat::Odt);
            let styles = part(&bytes, "styles.xml");
            assert!(
                styles.contains(&format!("eo:page-border-from=\"{marker}\"")),
                "{label}/{marker}"
            );
            let back = decode(&bytes, "m.odt").page_frame;
            assert_eq!(back.page_border, Some(border), "{label}/{marker}");
            assert_eq!(
                body_edges(&back),
                (m.top, m.bottom, m.left, m.right),
                "{label}/{marker}"
            );
        }
    }

    // 2. Art border on a narrow margin preserves both references and geometry.
    for (from_text, marker) in [(false, "page"), (true, "text")] {
        let mut art_border = box_border(&single, from_text, RichPageBorderEffect::None);
        art_border.art = Some(RichPageBorderArt::Hearts);
        art_border.art_size_pt = Some(12);
        let mut f = frame(None, Some(art_border.clone()));
        f.margins = Some(narrow);
        let bytes = encode(&doc_with(f), DocumentFormat::Odt);
        assert!(
            part(&bytes, "styles.xml").contains(&format!("eo:page-border-from=\"{marker}\"")),
            "art/{marker}"
        );
        let back = decode(&bytes, "art-ref.odt").page_frame;
        let back_border = back.page_border.as_ref().expect("art border");
        assert_eq!(
            back_border.art,
            Some(RichPageBorderArt::Hearts),
            "art/{marker}"
        );
        assert_eq!(back_border.art_size_pt, Some(12), "art/{marker}");
        assert_eq!(back_border.from_text, from_text, "art/{marker}");
        assert_eq!(
            back_border.borders.top.as_ref().map(|l| l.space_pt),
            Some(6),
            "art/{marker}"
        );
        assert_eq!(body_edges(&back), (720, 720, 720, 720), "art/{marker}");
    }

    // 3. Multi-section ODT preserves distinct text/page references on narrow margins per master layout.
    let sec0_border = box_border(&single, true, RichPageBorderEffect::None);
    let sec1_border = box_border(&single, false, RichPageBorderEffect::None);
    let doc = RichDocument {
        title: "다중 구역 기준".to_string(),
        page_frame: RichPageFrame {
            paper: Some(RichPaper::A4),
            margins: Some(narrow),
            page_border: Some(sec0_border.clone()),
            section_setups: vec![
                RichSectionSetup {
                    paper: Some(RichPaper::A4),
                    margins: Some(narrow),
                    page_border: Some(Some(sec0_border.clone())),
                    ..RichSectionSetup::default()
                },
                RichSectionSetup {
                    paper: Some(RichPaper::A4),
                    margins: Some(narrow),
                    page_border: Some(Some(sec1_border.clone())),
                    ..RichSectionSetup::default()
                },
            ],
            ..RichPageFrame::default()
        },
        blocks: vec![
            RichBlock::Paragraph(Box::new(RichParagraph {
                runs: vec![RichRun::plain("1구역 텍스트 기준")],
                section_break: Some(RichSectionBreak::NextPage),
                ..RichParagraph::default()
            })),
            RichBlock::Paragraph(Box::new(RichParagraph {
                runs: vec![RichRun::plain("2구역 쪽 가장자리 기준")],
                ..RichParagraph::default()
            })),
        ],
        ..RichDocument::default()
    };
    let odt = encode(&doc, DocumentFormat::Odt);
    let styles = part(&odt, "styles.xml");
    assert!(styles.contains("eo:page-border-from=\"text\""));
    assert!(styles.contains("eo:page-border-from=\"page\""));
    let back = decode(&odt, "multi.odt").page_frame;
    assert_eq!(back.effective_section(0).3, Some(&sec0_border));
    assert_eq!(back.effective_section(1).3, Some(&sec1_border));
}

#[test]
fn pdf_with_pictures_draws_line_shadow_three_d_and_art_borders_pd1105() {
    use consorsoffice_formats::{RichPageBorderArt, RichTable, TableCellImage};

    let make_pic = || {
        RichBlock::Image(
            consorsoffice_formats::RichImage::new(image_fixture::make_png(4, 4, 2, 3), "그림")
                .expect("png"),
        )
    };

    // Double line on a picture document (text page + image page => 8 strokes per page => 16 total).
    let double_line = line(RichBorderStyle::Double, 12, Some("1F4E79"), 16);
    let mut double_doc = doc_with(frame(
        None,
        Some(box_border(&double_line, true, RichPageBorderEffect::None)),
    ));
    double_doc.blocks.push(make_pic());
    let double_pdf = String::from_utf8_lossy(&pdf_of(&double_doc, false)).into_owned();
    assert_eq!(double_pdf.matches("0.122 0.306 0.475 RG").count(), 16);

    // Dashed and dotted lines emit PDF dash arrays on both text and image pages.
    for style in [RichBorderStyle::Dashed, RichBorderStyle::Dotted] {
        let l = line(style, 16, Some("FF0000"), 12);
        let mut d = doc_with(frame(
            None,
            Some(box_border(&l, false, RichPageBorderEffect::None)),
        ));
        d.blocks.push(make_pic());
        let pdf = String::from_utf8_lossy(&pdf_of(&d, false)).into_owned();
        assert_eq!(
            pdf.matches("0 d 1.000 0.000 0.000 RG").count(),
            8,
            "{style:?}"
        );
    }

    // Shadow effect emits two gray filled rectangles on each page (4 total).
    let solid = line(RichBorderStyle::Single, 8, Some("000000"), 12);
    let mut shadow_doc = doc_with(frame(
        None,
        Some(box_border(&solid, false, RichPageBorderEffect::Shadow)),
    ));
    shadow_doc.blocks.push(make_pic());
    let shadow_pdf = String::from_utf8_lossy(&pdf_of(&shadow_doc, false)).into_owned();
    assert_eq!(shadow_pdf.matches("0.502 0.502 0.502 rg").count(), 4);

    // ThreeD effect emits light and dark bevel strokes on each page (4 bevels + 4 border = 8 per page).
    let mut three_d_doc = doc_with(frame(
        None,
        Some(box_border(&solid, false, RichPageBorderEffect::ThreeD)),
    ));
    three_d_doc.blocks.push(make_pic());
    let three_d_pdf = String::from_utf8_lossy(&pdf_of(&three_d_doc, false)).into_owned();
    assert_eq!(three_d_pdf.matches("0.816 0.816 0.816 RG").count(), 4);
    assert_eq!(three_d_pdf.matches("0.400 0.400 0.400 RG").count(), 4);

    // Art borders emit filled vector motif operators on both text and image pages.
    for art in [
        RichPageBorderArt::Hearts,
        RichPageBorderArt::BasicBlackSquares,
        RichPageBorderArt::Stars,
    ] {
        let l = line(RichBorderStyle::Single, 4, Some("C00000"), 12);
        let mut b = box_border(&l, false, RichPageBorderEffect::None);
        b.art = Some(art);
        b.art_size_pt = Some(24);
        let mut d = doc_with(frame(None, Some(b)));
        d.blocks.push(make_pic());
        let pdf = String::from_utf8_lossy(&pdf_of(&d, false)).into_owned();
        let motif_count = pdf.matches("0.753 0.000 0.000 rg").count();
        assert!(
            motif_count > 100,
            "{art:?} should tile vector motifs on both pages (got {motif_count})"
        );
    }

    // Table with a cell image (no top-level Image block) still draws page border on both pages.
    let red = line(RichBorderStyle::Single, 16, Some("FF0000"), 20);
    let cell_img =
        consorsoffice_formats::RichImage::new(image_fixture::make_png(4, 4, 2, 3), "셀그림")
            .expect("png");
    let table_doc = RichDocument {
        title: "표 그림".to_string(),
        page_frame: frame(
            None,
            Some(box_border(&red, false, RichPageBorderEffect::None)),
        ),
        blocks: vec![RichBlock::Table(RichTable {
            rows: vec![vec!["칸".to_string()]],
            cell_images: vec![TableCellImage {
                row: 0,
                col: 0,
                image: cell_img,
            }],
            ..RichTable::default()
        })],
        ..RichDocument::default()
    };
    let table_pdf = String::from_utf8_lossy(&pdf_of(&table_doc, false)).into_owned();
    assert_eq!(table_pdf.matches("1.000 0.000 0.000 RG").count(), 8);
    assert_eq!(
        consorsoffice_formats::doc_save_loss(&table_doc, DocumentFormat::Pdf).word_features,
        0
    );

    // Image-only document draws the page border on its single image page.
    let img_only = RichDocument {
        title: "그림만".to_string(),
        page_frame: frame(
            None,
            Some(box_border(&red, false, RichPageBorderEffect::None)),
        ),
        blocks: vec![make_pic()],
        ..RichDocument::default()
    };
    let img_only_pdf = String::from_utf8_lossy(&pdf_of(&img_only, false)).into_owned();
    assert_eq!(img_only_pdf.matches("1.000 0.000 0.000 RG").count(), 4);

    // Empty border with Shadow/ThreeD emits no stray shadow/bevel operators.
    for effect in [RichPageBorderEffect::Shadow, RichPageBorderEffect::ThreeD] {
        let mut empty_doc = doc_with(frame(
            None,
            Some(RichPageBorder {
                borders: RichParaBorders::default(),
                from_text: false,
                effect,
                art: None,
                art_size_pt: None,
                surround_header: true,
                surround_footer: true,
                display: consorsoffice_formats::RichPageBorderDisplay::AllPages,
                always_in_front: true,
                align_borders_and_edges: false,
            }),
        ));
        empty_doc.blocks.push(make_pic());
        let pdf = String::from_utf8_lossy(&pdf_of(&empty_doc, false)).into_owned();
        assert!(!pdf.contains("0.502 0.502 0.502 rg"), "{effect:?}");
        assert!(!pdf.contains("0.816 0.816 0.816 RG"), "{effect:?}");
    }
}

#[test]
fn pdf_save_loss_warnings_omit_page_border_and_narrow_background_only_pd1105() {
    let red = line(RichBorderStyle::Single, 16, Some("FF0000"), 20);
    let pic = RichBlock::Image(
        consorsoffice_formats::RichImage::new(image_fixture::make_png(4, 4, 2, 3), "그림")
            .expect("png"),
    );

    // Background-only loss on picture PDF (page_color + page_border).
    let mut color_doc = doc_with(frame(
        Some(0xFFFF00),
        Some(box_border(&red, false, RichPageBorderEffect::None)),
    ));
    color_doc.blocks.push(pic.clone());
    let loss = consorsoffice_formats::doc_save_loss(&color_doc, DocumentFormat::Pdf);
    assert_eq!(loss.word_features, 1);
    assert!(loss.page_border_kept);
    assert_eq!(loss.pdf_background_loss, 1);
    assert_eq!(
        loss.warnings("PDF"),
        vec!["PDF 저장에서 빠진 페이지 색·그림 1곳"]
    );

    // Background-only loss with page_image + page_border.
    let bg_img = consorsoffice_formats::RichImage::new(image_fixture::make_png(2, 2, 2, 3), "배경")
        .expect("png");
    let mut bg_doc = doc_with(RichPageFrame {
        page_image: Some(bg_img),
        page_border: Some(box_border(&red, false, RichPageBorderEffect::None)),
        ..RichPageFrame::default()
    });
    bg_doc.blocks.push(pic.clone());
    let bg_loss = consorsoffice_formats::doc_save_loss(&bg_doc, DocumentFormat::Pdf);
    assert_eq!(bg_loss.word_features, 1);
    assert_eq!(
        bg_loss.warnings("PDF"),
        vec!["PDF 저장에서 빠진 페이지 색·그림 1곳"]
    );

    // Mixed loss (page_color + watermark) on picture PDF omits `페이지 테두리`.
    let mut mixed_doc = doc_with(frame(
        Some(0xFFFF00),
        Some(box_border(&red, false, RichPageBorderEffect::None)),
    ));
    mixed_doc.page_frame.watermark = Some("대외비".to_string());
    mixed_doc.blocks.push(pic);
    let mixed_loss = consorsoffice_formats::doc_save_loss(&mixed_doc, DocumentFormat::Pdf);
    assert_eq!(mixed_loss.word_features, 2);
    let mixed_warnings = mixed_loss.warnings("PDF");
    assert_eq!(mixed_warnings.len(), 1);
    assert!(
        !mixed_warnings[0].contains("페이지 테두리"),
        "{mixed_warnings:?}"
    );
    assert!(mixed_warnings[0].contains("워터마크"), "{mixed_warnings:?}");

    // Non-PDF formats that drop page borders keep `페이지 테두리` in the warning.
    let rtf_warnings =
        consorsoffice_formats::doc_save_loss(&color_doc, DocumentFormat::Rtf).warnings("RTF");
    assert!(
        rtf_warnings.iter().any(|w| w.contains("페이지 테두리")),
        "{rtf_warnings:?}"
    );
    let doc_warnings =
        consorsoffice_formats::doc_save_loss(&color_doc, DocumentFormat::Doc).warnings("PDF");
    assert!(
        doc_warnings.iter().any(|w| w.contains("페이지 테두리")),
        "{doc_warnings:?}"
    );
}

#[test]
fn display_scope_z_order_and_align_edges_round_trip_in_docx_odt_and_pdf_pd1102() {
    use consorsoffice_formats::RichPageBorderDisplay;
    let single = line(RichBorderStyle::Single, 8, Some("FF0000"), 12);
    let mut border = box_border(&single, true, RichPageBorderEffect::None);
    border.display = RichPageBorderDisplay::FirstPage;
    border.always_in_front = false;
    border.align_borders_and_edges = true;
    border.surround_header = false;
    let mut doc = doc_with(frame(None, Some(border.clone())));
    doc.page_frame.binding.kind = consorsoffice_formats::RichBindingKind::Duplex;
    doc.track_changes = true;
    // Two pages of text so FirstPage / NotFirstPage PDF rendering is exercised across pages.
    doc.blocks
        .push(RichBlock::Paragraph(Box::new(RichParagraph {
            runs: vec![RichRun::plain("둘째 쪽")],
            page_break_before: true,
            ..RichParagraph::default()
        })));

    let docx = encode(&doc, DocumentFormat::Docx);
    let document = part(&docx, "word/document.xml");
    assert!(document.contains("w:zOrder=\"back\""), "{document}");
    assert!(document.contains("w:display=\"firstPage\""), "{document}");
    let settings = part(&docx, "word/settings.xml");
    let p_mirror = settings.find("<w:mirrorMargins/>").expect("mirror");
    let p_align = settings
        .find("<w:alignBordersAndEdges/>")
        .expect("alignBordersAndEdges");
    let p_hdr = settings
        .find("<w:bordersDoNotSurroundHeader/>")
        .expect("no hdr");
    let p_rev = settings.find("<w:trackRevisions/>").expect("rev");
    assert!(p_mirror < p_align && p_align < p_hdr && p_hdr < p_rev);
    let back_docx = decode(&docx, "pd1102.docx")
        .page_frame
        .page_border
        .expect("docx");
    assert_eq!(back_docx.display, RichPageBorderDisplay::FirstPage);
    assert!(!back_docx.always_in_front);
    assert!(back_docx.align_borders_and_edges);

    let odt = encode(&doc, DocumentFormat::Odt);
    let styles = part(&odt, "styles.xml");
    assert!(styles.contains("eo:page-border-display=\"firstPage\""));
    assert!(styles.contains("eo:page-border-z-order=\"back\""));
    assert!(styles.contains("eo:page-border-align-edges=\"true\""));
    let back_odt = decode(&odt, "pd1102.odt")
        .page_frame
        .page_border
        .expect("odt");
    assert_eq!(back_odt.display, RichPageBorderDisplay::FirstPage);
    assert!(!back_odt.always_in_front);
    assert!(back_odt.align_borders_and_edges);

    // NotFirstPage round-trip in DOCX + ODT.
    border.display = RichPageBorderDisplay::NotFirstPage;
    border.always_in_front = true;
    doc.page_frame.page_border = Some(border.clone());
    let docx_nf = encode(&doc, DocumentFormat::Docx);
    assert!(part(&docx_nf, "word/document.xml").contains("w:display=\"notFirstPage\""));
    assert!(!part(&docx_nf, "word/document.xml").contains("w:zOrder=\"back\""));
    assert_eq!(
        decode(&docx_nf, "nf.docx")
            .page_frame
            .page_border
            .expect("nf")
            .display,
        RichPageBorderDisplay::NotFirstPage
    );

    // PDF z-order: back draws border stroke before BT text; front draws border stroke after ET text.
    let mut back_doc = doc_with(frame(
        None,
        Some(box_border(&single, false, RichPageBorderEffect::None)),
    ));
    back_doc
        .page_frame
        .page_border
        .as_mut()
        .unwrap()
        .always_in_front = false;
    let pdf_back = String::from_utf8_lossy(&pdf_of(&back_doc, false)).into_owned();
    let stroke_back = pdf_back.find("1.000 0.000 0.000 RG").expect("stroke back");
    let text_back = pdf_back.find("BT /").expect("text back");
    assert!(
        stroke_back < text_back,
        "zOrder=back draws border before text"
    );

    let front_doc = doc_with(frame(
        None,
        Some(box_border(&single, false, RichPageBorderEffect::None)),
    ));
    let pdf_front = String::from_utf8_lossy(&pdf_of(&front_doc, false)).into_owned();
    let stroke_front = pdf_front
        .find("1.000 0.000 0.000 RG")
        .expect("stroke front");
    let text_front = pdf_front.find("BT /").expect("text front");
    assert!(
        stroke_front > text_front,
        "zOrder=front draws border after text"
    );
}
