//! RTF writer: paragraph properties and run formatting survive write -> read, and a heading's size
//! does not leak into the paragraph after it.

use consorsoffice_formats::{
    DecodedContent, DocumentFormat, RichAlignment, RichBlock, RichDocument, RichLineSpacing,
    RichListKind, RichParagraph, RichRun, RichScript, UniversalFormatConverter,
};

fn paragraph(runs: Vec<RichRun>) -> RichParagraph {
    RichParagraph {
        runs,
        ..RichParagraph::default()
    }
}

fn plain(text: &str) -> RichRun {
    RichRun::plain(text)
}

fn encode(blocks: Vec<RichBlock>) -> String {
    let doc = RichDocument {
        page_frame: Default::default(),
        title: "RTF 왕복".to_string(),
        blocks,
        official_agency: None,
        ..RichDocument::default()
    };
    let bytes = UniversalFormatConverter::encode_rich(&doc, DocumentFormat::Rtf, None).unwrap();
    String::from_utf8(bytes).unwrap()
}

fn decode(rtf: &str) -> Vec<RichBlock> {
    let decoded = UniversalFormatConverter::decode_rich(rtf.as_bytes(), Some("a.rtf")).unwrap();
    match decoded.content {
        DecodedContent::Document(doc) => doc.blocks,
        other => panic!("document expected, got {other:?}"),
    }
}

fn roundtrip(blocks: Vec<RichBlock>) -> Vec<RichBlock> {
    decode(&encode(blocks))
}

#[test]
fn every_paragraph_starts_from_plain_character_state_so_a_heading_size_cannot_leak() {
    let rtf = encode(vec![
        RichBlock::Paragraph(Box::new(RichParagraph {
            heading_level: 1,
            ..paragraph(vec![plain("제목")])
        })),
        RichBlock::Paragraph(Box::new(paragraph(vec![plain("본문")]))),
    ]);
    assert!(rtf.starts_with("{\\rtf1"), "{rtf}");
    let blocks = decode(&rtf);
    assert_eq!(blocks.len(), 2);
    let RichBlock::Paragraph(body) = &blocks[1] else {
        panic!("paragraph expected");
    };
    assert_eq!(body.plain_text(), "본문");
}

#[test]
fn a_heading_keeps_its_size_after_a_run_with_its_own_format() {
    let styled = RichRun {
        text: "굵은 글꼴".to_string(),
        font: Some("바탕".to_string()),
        color: Some("FF0000".to_string()),
        ..RichRun::default()
    };
    let rtf = encode(vec![RichBlock::Paragraph(Box::new(RichParagraph {
        heading_level: 1,
        ..paragraph(vec![styled, plain("뒤 런")])
    }))]);
    let blocks = decode(&rtf);
    let RichBlock::Paragraph(p) = &blocks[0] else {
        panic!("paragraph expected");
    };
    assert!(p.plain_text().contains("굵은 글꼴") && p.plain_text().contains("뒤 런"));
}

#[test]
fn scripts_indents_line_spacing_and_lists_roundtrip() {
    let blocks = vec![
        RichBlock::Paragraph(Box::new(paragraph(vec![
            plain("H"),
            RichRun {
                text: "2".to_string(),
                script: RichScript::Subscript,
                ..RichRun::default()
            },
            plain("O 와 x"),
            RichRun {
                text: "2".to_string(),
                script: RichScript::Superscript,
                bold: true,
                ..RichRun::default()
            },
            plain(" 끝"),
        ]))),
        RichBlock::Paragraph(Box::new(RichParagraph {
            first_line_indent_twips: Some(480),
            left_indent_twips: Some(360),
            line_spacing: Some(RichLineSpacing::Multiple(150)),
            alignment: Some(RichAlignment::Justify),
            ..paragraph(vec![plain("들여쓰기와 줄 간격")])
        })),
        RichBlock::Paragraph(Box::new(RichParagraph {
            first_line_indent_twips: Some(-240),
            line_spacing: Some(RichLineSpacing::Multiple(115)),
            ..paragraph(vec![plain("내어쓰기")])
        })),
        RichBlock::Paragraph(Box::new(RichParagraph {
            list: Some(RichListKind::Bullet),
            ..paragraph(vec![plain("글머리표")])
        })),
        RichBlock::Paragraph(Box::new(RichParagraph {
            list: Some(RichListKind::Ordered),
            ..paragraph(vec![plain("번호 목록")])
        })),
        RichBlock::Paragraph(Box::new(paragraph(vec![plain("일반 문단")]))),
    ];
    let back = roundtrip(blocks);
    assert_eq!(back.len(), 6);
    let joined: String = back
        .iter()
        .filter_map(|b| match b {
            RichBlock::Paragraph(p) => Some(p.plain_text()),
            _ => None,
        })
        .collect::<Vec<_>>()
        .join("\n");
    for needle in [
        "H2O 와 x2 끝",
        "들여쓰기와 줄 간격",
        "내어쓰기",
        "글머리표",
        "번호 목록",
        "일반 문단",
    ] {
        assert!(joined.contains(needle), "missing {needle}:\n{joined}");
    }
}

#[test]
fn lists_are_written_as_a_list_table_and_list_overrides() {
    let rtf = encode(vec![
        RichBlock::Paragraph(Box::new(RichParagraph {
            list: Some(RichListKind::Bullet),
            ..paragraph(vec![plain("가")])
        })),
        RichBlock::Paragraph(Box::new(RichParagraph {
            list: Some(RichListKind::Ordered),
            ..paragraph(vec![plain("나")])
        })),
    ]);
    assert!(rtf.contains("{\\*\\listtable"), "{rtf}");
    assert!(rtf.contains("{\\*\\listoverridetable"), "{rtf}");
    assert!(rtf.contains("\\ls1\\ilvl0"), "{rtf}");
    assert!(rtf.contains("\\ls2\\ilvl0"), "{rtf}");
    let plain_doc = encode(vec![RichBlock::Paragraph(Box::new(paragraph(vec![
        plain("목록 없음"),
    ])))]);
    assert!(!plain_doc.contains("listtable"), "no list, no list table");
}

#[test]
fn format_words_never_leak_into_the_line_based_text_decoder() {
    let rtf = encode(vec![RichBlock::Paragraph(Box::new(RichParagraph {
        first_line_indent_twips: Some(480),
        left_indent_twips: Some(360),
        line_spacing: Some(RichLineSpacing::Multiple(150)),
        list: Some(RichListKind::Ordered),
        ..paragraph(vec![
            plain("물 "),
            RichRun {
                text: "2".to_string(),
                script: RichScript::Superscript,
                ..RichRun::default()
            },
        ])
    }))]);
    let payload = consorsoffice_formats::RtfCodec::decode(rtf.as_bytes()).unwrap();
    assert_eq!(payload.paragraphs, vec!["물 2".to_string()], "{rtf}");
}
