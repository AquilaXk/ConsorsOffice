use easyoffice_formats::rich_readers::DecodedContent;
use easyoffice_formats::{
    DocumentFormat, RichBlock, RichDocument, RichPageFrame, RichParagraph, RichRun,
    RichSectionBreak, RichSectionSetup, RichTable, UniversalFormatConverter, ZipArchiveCodec,
    ZipSecurityPolicy,
};

#[test]
fn template_extension_maps_to_pages_and_round_trips_rich_document() {
    assert_eq!(
        DocumentFormat::from_extension("template"),
        Some(DocumentFormat::Pages)
    );
    assert_eq!(
        DocumentFormat::from_extension("TEMPLATE"),
        Some(DocumentFormat::Pages)
    );

    let mut bold = RichRun::plain("굵은 제목");
    bold.bold = true;
    let doc = RichDocument {
        blocks: vec![
            RichBlock::Paragraph(RichParagraph {
                runs: vec![bold, RichRun::plain(" 이어지는 글")],
                ..RichParagraph::default()
            }),
            RichBlock::Table(RichTable::from(vec![vec![
                "가".to_string(),
                "나".to_string(),
            ]])),
        ],
        ..RichDocument::default()
    };

    let bytes = UniversalFormatConverter::encode_rich(&doc, DocumentFormat::Pages, None)
        .expect("encode .template bytes");
    assert_eq!(&bytes[0..2], b"PK");

    let decoded =
        UniversalFormatConverter::decode_rich(&bytes, Some("보고서.template")).expect("decode");
    assert_eq!(decoded.format, DocumentFormat::Pages);
    let back = match decoded.content {
        DecodedContent::Document(doc) => doc,
        other => panic!("expected rich document, got {other:?}"),
    };
    let text: String = back
        .blocks
        .iter()
        .map(|b| match b {
            RichBlock::Paragraph(p) => p.plain_text(),
            RichBlock::Table(t) => t
                .rows
                .iter()
                .flat_map(|r| r.iter())
                .cloned()
                .collect::<Vec<_>>()
                .join(" "),
            _ => String::new(),
        })
        .collect::<Vec<_>>()
        .join("\n");
    assert!(text.contains("굵은 제목"));
    assert!(text.contains("이어지는 글"));
    assert!(text.contains("나"));
    let has_bold = back.blocks.iter().any(|b| match b {
        RichBlock::Paragraph(p) => p.runs.iter().any(|r| r.bold && r.text.contains("굵은")),
        _ => false,
    });
    assert!(
        has_bold,
        "bold run formatting must survive .template roundtrip"
    );
}

#[test]
fn hostile_template_bytes_fail_closed() {
    let err = UniversalFormatConverter::decode_rich(b"not a zip archive", Some("bad.template"))
        .expect_err("corrupt .template must fail closed");
    assert!(!err.to_string().is_empty());

    let empty = UniversalFormatConverter::decode_rich(b"", Some("empty.template"))
        .expect_err("empty .template must fail closed");
    assert!(!empty.to_string().is_empty());
}

#[test]
fn section_background_color_validates_bounds_and_round_trips_in_odt() {
    let bad = RichSectionSetup {
        background_color: Some(Some(0x0100_0000)),
        ..RichSectionSetup::default()
    };
    assert!(
        bad.checked().is_none(),
        "RGB above 0x00FF_FFFF must fail closed"
    );

    let frame = RichPageFrame {
        page_color: Some(0xF5F5F0),
        section_setups: vec![
            RichSectionSetup {
                background_color: Some(Some(0xFFF3CD)),
                ..RichSectionSetup::default()
            },
            RichSectionSetup {
                background_color: Some(Some(0xD9EDF7)),
                ..RichSectionSetup::default()
            },
        ],
        ..RichPageFrame::default()
    };
    assert!(frame.has_distinct_section_setups());
    assert_eq!(frame.effective_section_background(0), Some(0xFFF3CD));
    assert_eq!(frame.effective_section_background(1), Some(0xD9EDF7));
    assert_eq!(frame.effective_section_background(2), Some(0xF5F5F0));

    let sec1 = RichParagraph {
        runs: vec![RichRun::plain("첫째 섹션")],
        section_break: Some(RichSectionBreak::NextPage),
        ..RichParagraph::default()
    };
    let doc = RichDocument {
        blocks: vec![
            RichBlock::Paragraph(sec1),
            RichBlock::Paragraph(RichParagraph {
                runs: vec![RichRun::plain("둘째 섹션")],
                ..RichParagraph::default()
            }),
        ],
        page_frame: frame,
        ..RichDocument::default()
    };

    let odt =
        UniversalFormatConverter::encode_rich(&doc, DocumentFormat::Odt, None).expect("encode odt");
    let decoded =
        UniversalFormatConverter::decode_rich(&odt, Some("sections.odt")).expect("decode odt");
    let decoded_frame = match decoded.content {
        DecodedContent::Document(doc) => doc.page_frame,
        other => panic!("expected rich document, got {other:?}"),
    };
    assert_eq!(
        decoded_frame.effective_section_background(0),
        Some(0xFFF3CD)
    );
    assert_eq!(
        decoded_frame.effective_section_background(1),
        Some(0xD9EDF7)
    );
}

#[test]
fn section_0_colored_and_section_1_colorless_does_not_leak_in_odt_roundtrip() {
    for (label, frame) in [
        (
            "section 1 inherits None while page_color is None",
            RichPageFrame {
                page_color: None,
                section_setups: vec![
                    RichSectionSetup {
                        background_color: Some(Some(0xFFF3CD)),
                        ..RichSectionSetup::default()
                    },
                    RichSectionSetup::default(),
                ],
                ..RichPageFrame::default()
            },
        ),
        (
            "section 1 explicitly cleared Some(None) while page_color is Some(0xFFF3CD)",
            RichPageFrame {
                page_color: Some(0xFFF3CD),
                section_setups: vec![
                    RichSectionSetup {
                        background_color: Some(Some(0xFFF3CD)),
                        ..RichSectionSetup::default()
                    },
                    RichSectionSetup {
                        background_color: Some(None),
                        ..RichSectionSetup::default()
                    },
                ],
                ..RichPageFrame::default()
            },
        ),
    ] {
        assert!(frame.has_distinct_section_setups(), "{label}");
        assert_eq!(frame.effective_section_background(0), Some(0xFFF3CD));
        assert_eq!(frame.effective_section_background(1), None);

        let doc = RichDocument {
            blocks: vec![
                RichBlock::Paragraph(RichParagraph {
                    runs: vec![RichRun::plain("1구역 유색")],
                    section_break: Some(RichSectionBreak::NextPage),
                    ..RichParagraph::default()
                }),
                RichBlock::Paragraph(RichParagraph {
                    runs: vec![RichRun::plain("2구역 무색")],
                    ..RichParagraph::default()
                }),
            ],
            page_frame: frame,
            ..RichDocument::default()
        };
        let odt = UniversalFormatConverter::encode_rich(&doc, DocumentFormat::Odt, None)
            .expect("encode odt");
        let entries =
            ZipArchiveCodec::unpack(&odt, &ZipSecurityPolicy::default()).expect("extract odt zip");
        let styles_xml = std::str::from_utf8(
            &entries
                .iter()
                .find(|e| e.path == "styles.xml")
                .expect("styles.xml")
                .data,
        )
        .expect("utf8 styles.xml");
        assert!(
            styles_xml.contains("fo:background-color=\"transparent\""),
            "{label}: Section2 layout must emit explicit transparent background"
        );

        let decoded = UniversalFormatConverter::decode_rich(&odt, Some("sec0_only_bg.odt"))
            .expect("decode odt");
        let decoded_frame = match decoded.content {
            DecodedContent::Document(doc) => doc.page_frame,
            other => panic!("expected rich document, got {other:?}"),
        };
        assert_eq!(
            decoded_frame.effective_section_background(0),
            Some(0xFFF3CD),
            "{label}"
        );
        assert_eq!(
            decoded_frame.effective_section_background(1),
            None,
            "{label}: section 1 must stay colorless after ODT roundtrip instead of inheriting section 0"
        );
        assert_eq!(
            decoded_frame
                .section_setups
                .get(1)
                .and_then(|s| s.background_color),
            Some(None),
            "{label}: decoded section 1 must preserve explicit Some(None) background"
        );
    }
}
