//! KS X 6101 (OWPML) HWPX lossless serialization & untouched XML preservation tests.
//!
//! Covers:
//! - Track changes (`hh:trackChanges`, `hh:trackChangeAuthors`, `hp:trackChangeBegin`/`End`)
//! - Memos (`hh:memoProperties`, `hp:fieldBegin type="MEMO"`/`hp:fieldEnd`)
//! - Click-here fields (`hp:fieldBegin type="CLICK_HERE"` + `Direction` param)
//! - First-page header & footer (`applyPageType="FIRST"` + `hp:pageHiding`)
//! - Paragraph borders & shading (`hh:paraPr > hh:border` -> dynamic `hh:borderFill`)
//! - Custom user styles (`doc.styles` <-> `hh:styles`)
//! - Untouched ZIP/XML part preservation (`HwpxPreservedPackage`)
//! - Accurate `doc_save_loss` accounting and Fail-Closed adversarial bounds.

use crate::image_fixture::make_png;
use consorsoffice_formats::hwpx_patcher::{
    HwpxPreservedBlock, HwpxPreservedPackage, MAX_PRESERVED_HWPX_AUX_BYTES,
    MAX_PRESERVED_HWPX_BODY_BYTES,
};
use consorsoffice_formats::rich_word_blocks::{
    RichBorderLine, RichBorderStyle, RichParaBorders, RichStyleDef, RichTabAlign, RichTabLeader,
    RichTabStop,
};
use consorsoffice_formats::{
    doc_save_loss, ConsorsOfficeError, DecodedContent, DocumentFormat, RichAlignment, RichBlock,
    RichCellParagraph, RichComment, RichDocument, RichImage, RichLineSpacing, RichPageFrame,
    RichParagraph, RichRevision, RichRevisionKind, RichRun, RichTable, TableCellImage,
    TableCellParagraphs, UniversalFormatConverter, XmlSanitizer, ZipArchiveCodec,
    ZipSecurityPolicy, MAX_NOTE_TEXT_BYTES,
};

fn unpack_zip(bytes: &[u8]) -> Vec<(String, Vec<u8>)> {
    ZipArchiveCodec::unpack(bytes, &ZipSecurityPolicy::default())
        .expect("unpack zip")
        .into_iter()
        .map(|e| (e.path, e.data))
        .collect()
}

fn zip_part<'a>(entries: &'a [(String, Vec<u8>)], path: &str) -> &'a [u8] {
    entries
        .iter()
        .find(|(p, _)| p == path)
        .map(|(_, d)| d.as_slice())
        .unwrap_or_else(|| panic!("missing zip entry {path}"))
}

fn zip_text<'a>(entries: &'a [(String, Vec<u8>)], path: &str) -> &'a str {
    std::str::from_utf8(zip_part(entries, path)).unwrap_or_else(|_| panic!("non-utf8 entry {path}"))
}

fn encode_hwpx(doc: &RichDocument) -> Vec<u8> {
    UniversalFormatConverter::encode_rich(doc, DocumentFormat::Hwpx, None).expect("encode hwpx")
}

fn decode_hwpx(bytes: &[u8]) -> (RichDocument, Vec<String>) {
    let decoded =
        UniversalFormatConverter::decode_rich(bytes, Some("test.hwpx")).expect("decode hwpx");
    assert_eq!(decoded.format, DocumentFormat::Hwpx);
    let DecodedContent::Document(doc) = decoded.content else {
        panic!("expected document");
    };
    (doc, decoded.warnings)
}

#[test]
fn hwpx_track_changes_insert_and_delete_roundtrip_and_zero_loss() {
    let rev_ins = RichRevision {
        id: 1,
        kind: RichRevisionKind::Insert,
        author: "김검토".to_string(),
        date: "2026-12-27T08:00:00Z".to_string(),
    };
    let rev_del = RichRevision {
        id: 2,
        kind: RichRevisionKind::Delete,
        author: "이작성".to_string(),
        date: "2026-12-27T08:05:00Z".to_string(),
    };
    let doc = RichDocument {
        title: "변경 추적 문서".to_string(),
        track_changes: true,
        blocks: vec![RichBlock::Paragraph(Box::new(RichParagraph {
            runs: vec![
                RichRun::plain("기준 "),
                RichRun {
                    text: "신규 문구".to_string(),
                    bold: true,
                    revision: Some(rev_ins.clone()),
                    ..RichRun::default()
                },
                RichRun::plain(" 중간 "),
                RichRun {
                    text: "삭제 문구".to_string(),
                    revision: Some(rev_del.clone()),
                    ..RichRun::default()
                },
            ],
            ..RichParagraph::default()
        }))],
        ..RichDocument::default()
    };

    let loss = doc_save_loss(&doc, DocumentFormat::Hwpx);
    assert_eq!(loss.revisions, 0, "HWPX must not report revisions as lost");
    assert!(
        loss.warnings("HWPX").is_empty(),
        "{:?}",
        loss.warnings("HWPX")
    );

    let bytes = encode_hwpx(&doc);
    let entries = unpack_zip(&bytes);
    let header = zip_text(&entries, "Contents/header.xml");
    let section = zip_text(&entries, "Contents/section0.xml");

    assert!(header.contains("<hh:trackChanges "), "{header}");
    assert!(header.contains("type=\"INSERT\""), "{header}");
    assert!(header.contains("type=\"DELETE\""), "{header}");
    assert!(header.contains("<hh:trackChangeAuthors "), "{header}");
    assert!(header.contains("name=\"김검토\""), "{header}");
    assert!(header.contains("name=\"이작성\""), "{header}");
    assert!(section.contains("<hp:trackChangeBegin "), "{section}");
    assert!(section.contains("paraend=\"0\""), "{section}");
    assert!(section.contains("<hp:trackChangeEnd "), "{section}");

    let (back, warnings) = decode_hwpx(&bytes);
    assert!(warnings.is_empty(), "{warnings:?}");
    assert!(
        back.track_changes,
        "decoded doc must mark track_changes=true"
    );
    let RichBlock::Paragraph(p) = &back.blocks[0] else {
        panic!("expected paragraph");
    };
    assert_eq!(p.runs.len(), 4, "{:?}", p.runs);
    assert_eq!(p.runs[0].text, "기준 ");
    assert_eq!(p.runs[0].revision, None);
    assert_eq!(p.runs[1].text, "신규 문구");
    assert!(p.runs[1].bold);
    assert_eq!(p.runs[1].revision.as_ref(), Some(&rev_ins));
    assert_eq!(p.runs[2].text, " 중간 ");
    assert_eq!(p.runs[2].revision, None);
    assert_eq!(p.runs[3].text, "삭제 문구");
    assert_eq!(p.runs[3].revision.as_ref(), Some(&rev_del));
}

#[test]
fn hwpx_memos_roundtrip_and_zero_loss() {
    let comments = vec![
        RichComment {
            id: 1,
            author: "박검토".to_string(),
            date: "2026-12-27T09:00:00Z".to_string(),
            text: "첫째 줄 메모\n둘째 줄 메모".to_string(),
        },
        RichComment {
            id: 2,
            author: "최승인".to_string(),
            date: "2026-12-27T09:15:00Z".to_string(),
            text: "단일 포인트 메모".to_string(),
        },
    ];
    let doc = RichDocument {
        title: "메모 문서".to_string(),
        comments: comments.clone(),
        blocks: vec![RichBlock::Paragraph(Box::new(RichParagraph {
            runs: vec![
                RichRun::plain("일반 "),
                RichRun {
                    text: "검토 대상".to_string(),
                    comment_id: Some(1),
                    ..RichRun::default()
                },
                RichRun::plain(" 끝"),
                RichRun {
                    text: String::new(),
                    comment_id: Some(2),
                    ..RichRun::default()
                },
            ],
            ..RichParagraph::default()
        }))],
        ..RichDocument::default()
    };

    let loss = doc_save_loss(&doc, DocumentFormat::Hwpx);
    assert_eq!(loss.comments, 0, "HWPX must not report memos as lost");
    assert!(
        loss.warnings("HWPX").is_empty(),
        "{:?}",
        loss.warnings("HWPX")
    );

    let bytes = encode_hwpx(&doc);
    let entries = unpack_zip(&bytes);
    let header = zip_text(&entries, "Contents/header.xml");
    let section = zip_text(&entries, "Contents/section0.xml");

    assert!(header.contains("<hh:memoProperties "), "{header}");
    assert!(header.contains("<hh:memoShape "), "{header}");
    assert!(section.contains("type=\"MEMO\""), "{section}");
    assert!(section.contains("<hp:subList "), "{section}");
    assert!(section.contains("<hp:fieldEnd "), "{section}");

    let (back, warnings) = decode_hwpx(&bytes);
    assert!(warnings.is_empty(), "{warnings:?}");
    assert_eq!(back.comments, comments);
    let RichBlock::Paragraph(p) = &back.blocks[0] else {
        panic!("expected paragraph");
    };
    assert!(
        p.runs
            .iter()
            .any(|r| r.text == "검토 대상" && r.comment_id == Some(1)),
        "{:?}",
        p.runs
    );
    assert!(
        p.runs.iter().any(|r| r.comment_id == Some(2)),
        "{:?}",
        p.runs
    );
}

#[test]
fn hwpx_click_here_field_roundtrip() {
    let doc = RichDocument {
        title: "누름틀 문서".to_string(),
        blocks: vec![RichBlock::Paragraph(Box::new(RichParagraph {
            runs: vec![
                RichRun::plain("신청인: "),
                RichRun {
                    text: "홍길동".to_string(),
                    field_code: Some("CLICK_HERE 성명을 입력하세요".to_string()),
                    ..RichRun::default()
                },
                RichRun::plain(" / 일자: "),
                RichRun {
                    text: String::new(),
                    field_code: Some("CLICK_HERE 날짜 입력".to_string()),
                    ..RichRun::default()
                },
            ],
            ..RichParagraph::default()
        }))],
        ..RichDocument::default()
    };

    let loss = doc_save_loss(&doc, DocumentFormat::Hwpx);
    assert_eq!(loss.word_features, 0);

    let bytes = encode_hwpx(&doc);
    let entries = unpack_zip(&bytes);
    let section = zip_text(&entries, "Contents/section0.xml");

    assert!(section.contains("type=\"CLICK_HERE\""), "{section}");
    assert!(
        section.contains("<hp:stringParam name=\"Direction\">성명을 입력하세요</hp:stringParam>"),
        "{section}"
    );
    assert!(section.contains("<hp:t>홍길동</hp:t>"), "{section}");

    let (back, warnings) = decode_hwpx(&bytes);
    assert!(warnings.is_empty(), "{warnings:?}");
    let RichBlock::Paragraph(p) = &back.blocks[0] else {
        panic!("expected paragraph");
    };
    assert!(
        p.runs.iter().any(|r| {
            r.field_code.as_deref() == Some("CLICK_HERE 성명을 입력하세요") && r.text == "홍길동"
        }),
        "{:?}",
        p.runs
    );
    assert!(
        p.runs
            .iter()
            .any(|r| r.field_code.as_deref() == Some("CLICK_HERE 날짜 입력")),
        "{:?}",
        p.runs
    );
}

#[test]
fn hwpx_first_page_header_and_footer_roundtrip_and_zero_loss() {
    let para = |t: &str| RichParagraph {
        runs: vec![RichRun::plain(t)],
        ..RichParagraph::default()
    };
    let doc = RichDocument {
        title: "첫 쪽 머리글·바닥글".to_string(),
        page_frame: RichPageFrame {
            first_page_different: true,
            even_odd_different: true,
            header: vec![para("홀수 쪽 머리글")],
            footer: vec![para("홀수 쪽 바닥글")],
            even_header: vec![para("짝수 쪽 머리글")],
            even_footer: vec![para("짝수 쪽 바닥글")],
            first_header: vec![para("표지 첫 쪽 머리글")],
            first_footer: vec![para("표지 첫 쪽 바닥글")],
            ..RichPageFrame::default()
        },
        blocks: vec![RichBlock::Paragraph(Box::new(para("본문 내용")))],
        ..RichDocument::default()
    };

    let loss = doc_save_loss(&doc, DocumentFormat::Hwpx);
    assert_eq!(loss.first_page_frames, 0);
    assert!(
        loss.warnings("HWPX").is_empty(),
        "{:?}",
        loss.warnings("HWPX")
    );

    let bytes = encode_hwpx(&doc);
    let entries = unpack_zip(&bytes);
    let section = zip_text(&entries, "Contents/section0.xml");
    assert!(
        section.contains("<hp:header") && section.contains("applyPageType=\"FIRST\""),
        "{section}"
    );
    assert!(
        section.contains("<hp:footer") && section.contains("applyPageType=\"FIRST\""),
        "{section}"
    );

    let (back, warnings) = decode_hwpx(&bytes);
    assert!(warnings.is_empty(), "{warnings:?}");
    assert!(back.page_frame.first_page_different);
    assert!(back.page_frame.even_odd_different);
    assert_eq!(
        back.page_frame.first_header[0].plain_text(),
        "표지 첫 쪽 머리글"
    );
    assert_eq!(
        back.page_frame.first_footer[0].plain_text(),
        "표지 첫 쪽 바닥글"
    );
    assert_eq!(back.page_frame.header[0].plain_text(), "홀수 쪽 머리글");
    assert_eq!(back.page_frame.footer[0].plain_text(), "홀수 쪽 바닥글");
    assert_eq!(
        back.page_frame.even_header[0].plain_text(),
        "짝수 쪽 머리글"
    );
    assert_eq!(
        back.page_frame.even_footer[0].plain_text(),
        "짝수 쪽 바닥글"
    );
}

#[test]
fn hwpx_paragraph_borders_and_shading_roundtrip_and_zero_loss() {
    let mut p_bordered = RichParagraph {
        runs: vec![RichRun::plain("테두리와 음영 문단")],
        ..RichParagraph::default()
    };
    p_bordered.word.borders = Some(RichParaBorders {
        top: Some(RichBorderLine {
            style: RichBorderStyle::Single,
            eighths: 12,
            color: Some("1F4E79".to_string()),
            space_pt: 4,
        }),
        bottom: Some(RichBorderLine {
            style: RichBorderStyle::Double,
            eighths: 12,
            color: Some("C00000".to_string()),
            space_pt: 4,
        }),
        left: Some(RichBorderLine {
            style: RichBorderStyle::Dashed,
            eighths: 4,
            color: Some("008000".to_string()),
            space_pt: 2,
        }),
        right: None,
    });
    p_bordered.word.shading = Some("E8F1FC".to_string());

    let mut p_shaded_only = RichParagraph {
        runs: vec![RichRun::plain("음영만 있는 문단")],
        ..RichParagraph::default()
    };
    p_shaded_only.word.shading = Some("FFF4CC".to_string());

    let mut p_black_box = RichParagraph {
        runs: vec![RichRun::plain("검정 4면 실선 문단")],
        ..RichParagraph::default()
    };
    let thin_black = RichBorderLine {
        style: RichBorderStyle::Single,
        eighths: 4,
        color: None,
        space_pt: 0,
    };
    p_black_box.word.borders = Some(RichParaBorders {
        top: Some(thin_black.clone()),
        right: Some(thin_black.clone()),
        bottom: Some(thin_black.clone()),
        left: Some(thin_black),
    });

    let p_plain = RichParagraph {
        runs: vec![RichRun::plain("일반 문단")],
        ..RichParagraph::default()
    };

    let doc = RichDocument {
        title: "문단 테두리 음영".to_string(),
        blocks: vec![
            RichBlock::Paragraph(Box::new(p_bordered)),
            RichBlock::Paragraph(Box::new(p_shaded_only)),
            RichBlock::Paragraph(Box::new(p_black_box)),
            RichBlock::Paragraph(Box::new(p_plain)),
        ],
        ..RichDocument::default()
    };

    let loss = doc_save_loss(&doc, DocumentFormat::Hwpx);
    assert_eq!(
        loss.word_blocks, 0,
        "para borders/shading must not be lost in HWPX"
    );
    assert!(
        loss.warnings("HWPX").is_empty(),
        "{:?}",
        loss.warnings("HWPX")
    );

    let bytes = encode_hwpx(&doc);
    let entries = unpack_zip(&bytes);
    let header = zip_text(&entries, "Contents/header.xml");
    assert!(header.contains("faceColor=\"#E8F1FC\""), "{header}");
    assert!(header.contains("faceColor=\"#FFF4CC\""), "{header}");
    assert!(
        header.contains("borderFillIDRef=\"3\""),
        "paraPr must reference dynamic borderFill:\n{header}"
    );

    let (back, warnings) = decode_hwpx(&bytes);
    assert!(warnings.is_empty(), "{warnings:?}");
    let RichBlock::Paragraph(b0) = &back.blocks[0] else {
        panic!("b0");
    };
    assert_eq!(b0.word.shading.as_deref(), Some("E8F1FC"));
    let b0_bdr = b0.word.borders.as_ref().expect("b0 borders");
    assert_eq!(
        b0_bdr.top.as_ref().and_then(|l| l.color.as_deref()),
        Some("1F4E79")
    );
    assert_eq!(b0_bdr.top.as_ref().map(|l| l.space_pt), Some(4));
    assert_eq!(
        b0_bdr.bottom.as_ref().map(|l| l.style),
        Some(RichBorderStyle::Double)
    );
    assert_eq!(
        b0_bdr.left.as_ref().map(|l| l.style),
        Some(RichBorderStyle::Dashed)
    );
    assert_eq!(b0_bdr.right, None);

    let RichBlock::Paragraph(b1) = &back.blocks[1] else {
        panic!("b1");
    };
    assert_eq!(b1.word.shading.as_deref(), Some("FFF4CC"));
    assert_eq!(b1.word.borders, None);

    let RichBlock::Paragraph(b2) = &back.blocks[2] else {
        panic!("b2");
    };
    assert_eq!(b2.word.shading, None);
    let b2_bdr = b2.word.borders.as_ref().expect("b2 black 4-side border");
    assert!(
        b2_bdr.top.is_some()
            && b2_bdr.right.is_some()
            && b2_bdr.bottom.is_some()
            && b2_bdr.left.is_some()
    );

    let RichBlock::Paragraph(b3) = &back.blocks[3] else {
        panic!("b3");
    };
    assert_eq!(b3.word.borders, None);
    assert_eq!(b3.word.shading, None);
}

#[test]
fn hwpx_custom_user_styles_roundtrip_and_zero_loss() {
    let styles = vec![
        RichStyleDef {
            name: "강조 본문".to_string(),
            font: Some("맑은 고딕".to_string()),
            size_half_pt: Some(24),
            bold: true,
            italic: true,
            underline: false,
            color: Some("1F4E79".to_string()),
            alignment: Some(RichAlignment::Center),
            left_indent_twips: Some(400),
            first_line_indent_twips: Some(200),
            space_before_twips: Some(120),
            space_after_twips: Some(80),
            line_spacing: Some(RichLineSpacing::Multiple(180)),
            ..RichStyleDef::default()
        },
        RichStyleDef {
            name: "인용문".to_string(),
            alignment: Some(RichAlignment::Justify),
            left_indent_twips: Some(720),
            line_spacing: Some(RichLineSpacing::Exact(360)),
            ..RichStyleDef::default()
        },
    ];
    let mut p0 = RichParagraph {
        runs: vec![RichRun::plain("강조 스타일 문단")],
        ..RichParagraph::default()
    };
    p0.word.style_name = Some("강조 본문".to_string());
    let mut p1 = RichParagraph {
        runs: vec![RichRun::plain("인용 스타일 문단")],
        ..RichParagraph::default()
    };
    p1.word.style_name = Some("인용문".to_string());

    let doc = RichDocument {
        title: "사용자 스타일 문서".to_string(),
        styles: styles.clone(),
        blocks: vec![
            RichBlock::Paragraph(Box::new(p0)),
            RichBlock::Paragraph(Box::new(p1)),
        ],
        ..RichDocument::default()
    };

    let loss = doc_save_loss(&doc, DocumentFormat::Hwpx);
    assert_eq!(
        loss.word_blocks, 0,
        "custom styles must not be lost in HWPX"
    );
    assert!(
        loss.warnings("HWPX").is_empty(),
        "{:?}",
        loss.warnings("HWPX")
    );

    let bytes = encode_hwpx(&doc);
    let entries = unpack_zip(&bytes);
    let header = zip_text(&entries, "Contents/header.xml");
    assert!(header.contains("name=\"강조 본문\""), "{header}");
    assert!(header.contains("name=\"인용문\""), "{header}");

    let (back, warnings) = decode_hwpx(&bytes);
    assert!(warnings.is_empty(), "{warnings:?}");
    assert_eq!(back.styles, styles);
    let RichBlock::Paragraph(bp0) = &back.blocks[0] else {
        panic!("bp0");
    };
    let RichBlock::Paragraph(bp1) = &back.blocks[1] else {
        panic!("bp1");
    };
    assert_eq!(bp0.word.style_name.as_deref(), Some("강조 본문"));
    assert_eq!(bp1.word.style_name.as_deref(), Some("인용문"));
}

#[test]
fn hwpx_doc_save_loss_still_reports_truly_unsupported_features() {
    let mut p = RichParagraph {
        runs: vec![RichRun::plain("탭과 워터마크")],
        ..RichParagraph::default()
    };
    p.word.tab_stops = vec![RichTabStop {
        pos_twips: 1440,
        align: RichTabAlign::Right,
        leader: RichTabLeader::Dot,
    }];
    let doc = RichDocument {
        title: "미지원 기능 점검".to_string(),
        page_frame: RichPageFrame {
            watermark: Some("대외비".to_string()),
            ..RichPageFrame::default()
        },
        blocks: vec![RichBlock::Paragraph(Box::new(p))],
        ..RichDocument::default()
    };
    let loss = doc_save_loss(&doc, DocumentFormat::Hwpx);
    assert_eq!(loss.word_blocks, 1);
    assert_eq!(loss.word_features, 1);
    assert_eq!(loss.comments, 0);
    assert_eq!(loss.revisions, 0);
    assert_eq!(loss.first_page_frames, 0);
}

#[test]
fn hwpx_single_word_edit_preserves_untouched_xml_and_zip_parts() {
    let preview_png = make_png(12, 12, 1, 2);
    let preview_txt = b"Original Preview Text for ConsorsOffice HWPX\n".to_vec();
    let logo_png = make_png(8, 8, 3, 4);
    let custom_settings = concat!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>",
        "<ha:HWPApplicationSetting xmlns:ha=\"http://www.owpml.org/owpml/2011/app\" ",
        "xmlns:config=\"urn:oasis:names:tc:opendocument:xmlns:config:1.0\">",
        "<ha:CaretPosition listIDRef=\"0\" paraIDRef=\"42\" pos=\"7\"/></ha:HWPApplicationSetting>"
    )
    .as_bytes()
    .to_vec();
    let custom_version = concat!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>",
        "<hv:HCFVersion xmlns:hv=\"http://www.owpml.org/owpml/2011/version\" ",
        "tagetApplication=\"WORDPROCESSOR\" major=\"5\" minor=\"1\" micro=\"0\" buildNumber=\"99\" ",
        "os=\"1\" xmlVersion=\"1.4\" application=\"CustomProducer\" appVersion=\"9.9.9\"/>"
    )
    .as_bytes()
    .to_vec();

    // Build a 100-paragraph KS X 6101 HWPX package with extra linesegarray & custom header shapes.
    let header_xml = concat!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>",
        "<hh:head xmlns:hh=\"http://www.owpml.org/owpml/2011/head\" xmlns:hc=\"http://www.owpml.org/owpml/2011/core\" version=\"1.4\" secCnt=\"1\">",
        "<hh:beginNum page=\"1\" footnote=\"1\" endnote=\"1\" pic=\"1\" tbl=\"1\" equation=\"1\"/>",
        "<hh:refList>",
        "<hh:fontfaces itemCnt=\"2\">",
        "<hh:fontface lang=\"HANGUL\" fontCnt=\"2\"><hh:font id=\"0\" face=\"함초롬바탕\" type=\"TTF\" isEmbedded=\"0\"/><hh:font id=\"1\" face=\"함초롬돋움\" type=\"TTF\" isEmbedded=\"0\"/></hh:fontface>",
        "<hh:fontface lang=\"LATIN\" fontCnt=\"2\"><hh:font id=\"0\" face=\"함초롬바탕\" type=\"TTF\" isEmbedded=\"0\"/><hh:font id=\"1\" face=\"함초롬돋움\" type=\"TTF\" isEmbedded=\"0\"/></hh:fontface>",
        "</hh:fontfaces>",
        "<hh:borderFills itemCnt=\"2\">",
        "<hh:borderFill id=\"1\" threeD=\"0\" shadow=\"0\" centerLine=\"NONE\" breakCellSeparateLine=\"0\"><hh:leftBorder type=\"NONE\" width=\"0.12 mm\" color=\"#000000\"/><hh:rightBorder type=\"NONE\" width=\"0.12 mm\" color=\"#000000\"/><hh:topBorder type=\"NONE\" width=\"0.12 mm\" color=\"#000000\"/><hh:bottomBorder type=\"NONE\" width=\"0.12 mm\" color=\"#000000\"/></hh:borderFill>",
        "<hh:borderFill id=\"2\" threeD=\"0\" shadow=\"0\" centerLine=\"NONE\" breakCellSeparateLine=\"0\"><hh:leftBorder type=\"SOLID\" width=\"0.12 mm\" color=\"#000000\"/><hh:rightBorder type=\"SOLID\" width=\"0.12 mm\" color=\"#000000\"/><hh:topBorder type=\"SOLID\" width=\"0.12 mm\" color=\"#000000\"/><hh:bottomBorder type=\"SOLID\" width=\"0.12 mm\" color=\"#000000\"/></hh:borderFill>",
        "</hh:borderFills>",
        "<hh:charProperties itemCnt=\"2\">",
        "<hh:charPr id=\"0\" height=\"1000\" textColor=\"#000000\" shadeColor=\"none\" useFontSpace=\"0\" useKerning=\"0\" symMark=\"NONE\" borderFillIDRef=\"1\"><hh:fontRef hangul=\"0\" latin=\"0\" hanja=\"0\" japanese=\"0\" other=\"0\" symbol=\"0\" user=\"0\"/></hh:charPr>",
        "<hh:charPr id=\"7\" height=\"1100\" textColor=\"#223344\" shadeColor=\"none\" useFontSpace=\"0\" useKerning=\"0\" symMark=\"NONE\" borderFillIDRef=\"1\"><hh:fontRef hangul=\"1\" latin=\"1\" hanja=\"1\" japanese=\"1\" other=\"1\" symbol=\"1\" user=\"1\"/><hh:bold/></hh:charPr>",
        "</hh:charProperties>",
        "<hh:paraProperties itemCnt=\"1\">",
        "<hh:paraPr id=\"0\" tabPrIDRef=\"0\" condense=\"0\" fontLineHeight=\"0\" snapToGrid=\"1\" suppressLineNumbers=\"0\" checked=\"0\"><hh:align horizontal=\"JUSTIFY\" vertical=\"BASELINE\"/><hh:heading type=\"NONE\" idRef=\"0\" level=\"0\"/><hh:margin><hc:intent value=\"0\" unit=\"HWPUNIT\"/><hc:left value=\"0\" unit=\"HWPUNIT\"/><hc:right value=\"0\" unit=\"HWPUNIT\"/><hc:prev value=\"0\" unit=\"HWPUNIT\"/><hc:next value=\"0\" unit=\"HWPUNIT\"/></hh:margin><hh:lineSpacing type=\"PERCENT\" value=\"160\" unit=\"HWPUNIT\"/><hh:border borderFillIDRef=\"1\" offsetLeft=\"0\" offsetRight=\"0\" offsetTop=\"0\" offsetBottom=\"0\" connect=\"0\" ignoreMargin=\"0\"/></hh:paraPr>",
        "</hh:paraProperties>",
        "<hh:styles itemCnt=\"1\"><hh:style id=\"0\" type=\"PARA\" name=\"바탕글\" engName=\"Normal\" paraPrIDRef=\"0\" charPrIDRef=\"0\" nextStyleIDRef=\"0\" langID=\"1042\" lockForm=\"0\"/></hh:styles>",
        "</hh:refList></hh:head>"
    );

    let mut original_para_xmls = Vec::with_capacity(100);
    let mut sec_body = String::new();
    for i in 0..100usize {
        let p_xml = if i == 0 {
            format!(
                concat!(
                    "<hp:p id=\"1000\" paraPrIDRef=\"0\" styleIDRef=\"0\" pageBreak=\"0\" columnBreak=\"0\" merged=\"0\">",
                    "<hp:run charPrIDRef=\"0\"><hp:secPr id=\"\" textDirection=\"HORIZONTAL\" spaceColumns=\"1134\" tabStop=\"8000\" tabStopVal=\"4000\" tabStopUnit=\"HWPUNIT\" outlineShapeIDRef=\"1\" memoShapeIDRef=\"0\" textVerticalWidthHead=\"0\" masterPageCnt=\"0\">",
                    "<hp:pagePr landscape=\"WIDELY\" width=\"59528\" height=\"84188\" gutterType=\"LEFT_ONLY\"><hp:margin header=\"4252\" footer=\"4252\" gutter=\"0\" left=\"8504\" right=\"8504\" top=\"5668\" bottom=\"4252\"/></hp:pagePr>",
                    "</hp:secPr><hp:ctrl><hp:colPr id=\"\" type=\"NEWSPAPER\" layout=\"LEFT\" colCount=\"1\" sameSz=\"1\" sameGap=\"0\"/></hp:ctrl></hp:run>",
                    "<hp:run charPrIDRef=\"7\"><hp:t>문단 {i} 원문 보존 테스트 내용입니다.</hp:t></hp:run>",
                    "<hp:linesegarray><hp:lineseg textpos=\"0\" vertpos=\"0\" vertsize=\"1100\" textheight=\"1100\" baseline=\"935\" spacing=\"660\" horzpos=\"0\" horzsize=\"42520\" flags=\"393216\"/></hp:linesegarray>",
                    "</hp:p>"
                ),
                i = i
            )
        } else {
            format!(
                concat!(
                    "<hp:p id=\"{pid}\" paraPrIDRef=\"0\" styleIDRef=\"0\" pageBreak=\"0\" columnBreak=\"0\" merged=\"0\">",
                    "<hp:run charPrIDRef=\"7\"><hp:t>문단 {i} 원문 보존 테스트 내용입니다.</hp:t></hp:run>",
                    "<hp:linesegarray><hp:lineseg textpos=\"0\" vertpos=\"{vp}\" vertsize=\"1100\" textheight=\"1100\" baseline=\"935\" spacing=\"660\" horzpos=\"0\" horzsize=\"42520\" flags=\"393216\"/></hp:linesegarray>",
                    "</hp:p>"
                ),
                pid = 1000 + i,
                i = i,
                vp = i * 1760
            )
        };
        sec_body.push_str(&p_xml);
        original_para_xmls.push(p_xml);
    }

    let sec_xml = format!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?><hs:sec xmlns:hs=\"http://www.owpml.org/owpml/2011/section\" xmlns:hp=\"http://www.owpml.org/owpml/2011/paragraph\" xmlns:hc=\"http://www.owpml.org/owpml/2011/core\">{sec_body}</hs:sec>"
    );
    let hpf_xml = concat!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>",
        "<opf:package xmlns:opf=\"http://www.idpf.org/2007/opf/\" version=\"\" unique-identifier=\"\" id=\"\">",
        "<opf:metadata><opf:title>무손실 보존 테스트</opf:title><opf:language>ko</opf:language></opf:metadata>",
        "<opf:manifest>",
        "<opf:item id=\"header\" href=\"Contents/header.xml\" media-type=\"application/xml\"/>",
        "<opf:item id=\"section0\" href=\"Contents/section0.xml\" media-type=\"application/xml\"/>",
        "<opf:item id=\"settings\" href=\"settings.xml\" media-type=\"application/xml\"/>",
        "<opf:item id=\"logo1\" href=\"BinData/logo.png\" media-type=\"image/png\" isEmbeded=\"1\"/>",
        "</opf:manifest>",
        "<opf:spine><opf:itemref idref=\"header\" linear=\"yes\"/><opf:itemref idref=\"section0\" linear=\"yes\"/></opf:spine>",
        "</opf:package>"
    );
    let orig_entries = vec![
        ("mimetype".to_string(), b"application/hwp+zip".to_vec()),
        ("version.xml".to_string(), custom_version.clone()),
        ("settings.xml".to_string(), custom_settings.clone()),
        ("Preview/PrvImage.png".to_string(), preview_png.clone()),
        ("Preview/PrvText.txt".to_string(), preview_txt.clone()),
        ("BinData/logo.png".to_string(), logo_png.clone()),
        (
            "Contents/content.hpf".to_string(),
            hpf_xml.as_bytes().to_vec(),
        ),
        (
            "Contents/header.xml".to_string(),
            header_xml.as_bytes().to_vec(),
        ),
        (
            "Contents/section0.xml".to_string(),
            sec_xml.as_bytes().to_vec(),
        ),
    ];
    let orig_bytes = ZipArchiveCodec::pack_compressed(&orig_entries).expect("pack orig");

    let (mut doc, warnings) = decode_hwpx(&orig_bytes);
    assert!(warnings.is_empty(), "{warnings:?}");
    assert!(
        doc.source_hwpx_package.is_some(),
        "decoded HWPX must attach source_hwpx_package"
    );
    assert_eq!(doc.blocks.len(), 100);

    // Edit 1 word in paragraph 50 only.
    let RichBlock::Paragraph(p50) = &mut doc.blocks[50] else {
        panic!("expected paragraph 50");
    };
    p50.runs[0].text = "문단 50 수정된 테스트 내용입니다.".to_string();

    let saved_bytes = encode_hwpx(&doc);
    let saved_entries = unpack_zip(&saved_bytes);

    // Untouched auxiliary ZIP parts must be preserved byte-for-byte.
    assert_eq!(
        zip_part(&saved_entries, "Preview/PrvImage.png"),
        preview_png.as_slice()
    );
    assert_eq!(
        zip_part(&saved_entries, "Preview/PrvText.txt"),
        preview_txt.as_slice()
    );
    assert_eq!(
        zip_part(&saved_entries, "BinData/logo.png"),
        logo_png.as_slice()
    );
    assert_eq!(
        zip_part(&saved_entries, "settings.xml"),
        custom_settings.as_slice()
    );
    assert_eq!(
        zip_part(&saved_entries, "version.xml"),
        custom_version.as_slice()
    );

    // Original header.xml shape definitions (charPr id="7") must remain intact.
    let saved_header = zip_text(&saved_entries, "Contents/header.xml");
    assert!(
        saved_header.contains("<hh:charPr id=\"7\" height=\"1100\" textColor=\"#223344\""),
        "untouched header shape def must be preserved:\n{saved_header}"
    );
    XmlSanitizer::validate_safe_xml(saved_header).expect("valid header xml");

    // Measure untouched block XML byte preservation in Contents/section0.xml.
    let saved_sec = zip_text(&saved_entries, "Contents/section0.xml");
    XmlSanitizer::validate_safe_xml(saved_sec).expect("valid section xml");
    let mut untouched_total_bytes = 0usize;
    let mut untouched_preserved_bytes = 0usize;
    let mut untouched_preserved_count = 0usize;
    for (i, orig_p) in original_para_xmls.iter().enumerate() {
        if i == 50 {
            assert!(
                !saved_sec.contains(orig_p.as_str()),
                "edited paragraph must not emit stale XML"
            );
            continue;
        }
        untouched_total_bytes += orig_p.len();
        if saved_sec.contains(orig_p.as_str()) {
            untouched_preserved_bytes += orig_p.len();
            untouched_preserved_count += 1;
        }
    }
    let ratio = untouched_preserved_bytes as f64 / untouched_total_bytes as f64;
    assert_eq!(
        untouched_preserved_count, 99,
        "all 99 untouched paragraphs must be preserved byte-for-byte (preserved {untouched_preserved_count}/99)"
    );
    assert!(
        ratio >= 0.99,
        "untouched block XML preservation ratio must be >= 99%, got {:.2}%",
        ratio * 100.0
    );

    // Re-open the saved HWPX and confirm valid round-trip.
    let (reopened, rw) = decode_hwpx(&saved_bytes);
    assert!(rw.is_empty(), "{rw:?}");
    assert_eq!(reopened.blocks.len(), 100);
    let RichBlock::Paragraph(rp50) = &reopened.blocks[50] else {
        panic!("reopened p50");
    };
    assert_eq!(rp50.plain_text(), "문단 50 수정된 테스트 내용입니다.");
    let RichBlock::Paragraph(rp49) = &reopened.blocks[49] else {
        panic!("reopened p49");
    };
    assert_eq!(rp49.plain_text(), "문단 49 원문 보존 테스트 내용입니다.");
}

#[test]
fn hwpx_adversarial_fail_closed_caps_injection_and_deep_nesting() {
    // 1. >16 MiB auxiliary package cap fails closed on encode.
    let mut over_aux = RichDocument {
        title: "보조 파트 한도 초과".to_string(),
        blocks: vec![RichBlock::Paragraph(Box::new(RichParagraph {
            runs: vec![RichRun::plain("본문")],
            ..RichParagraph::default()
        }))],
        ..RichDocument::default()
    };
    let mut pkg = HwpxPreservedPackage::default();
    pkg.auxiliary_parts.push((
        "Preview/huge.bin".to_string(),
        vec![b'A'; MAX_PRESERVED_HWPX_AUX_BYTES + 1],
    ));
    over_aux.source_hwpx_package = Some(Box::new(pkg));
    assert!(matches!(
        UniversalFormatConverter::encode_rich(&over_aux, DocumentFormat::Hwpx, None),
        Err(ConsorsOfficeError::ResourceBudgetExceeded(_))
    ));

    // 2. >8 MiB preserved body XML cap fails closed on encode.
    let mut over_body = RichDocument {
        title: "본문 XML 한도 초과".to_string(),
        blocks: vec![RichBlock::Paragraph(Box::new(RichParagraph {
            runs: vec![RichRun::plain("본문")],
            ..RichParagraph::default()
        }))],
        ..RichDocument::default()
    };
    let mut body_pkg = HwpxPreservedPackage::default();
    let chunk = format!(
        "<hp:p><hp:run><hp:t>{}</hp:t></hp:run></hp:p>",
        "x".repeat(60_000)
    );
    let count = (MAX_PRESERVED_HWPX_BODY_BYTES / chunk.len()) + 2;
    for i in 0..count {
        body_pkg.preserved_blocks.push(HwpxPreservedBlock {
            block_index: i,
            fingerprint: i as u64,
            raw_xml: chunk.clone(),
            has_sec_pr: false,
        });
    }
    over_body.source_hwpx_package = Some(Box::new(body_pkg));
    assert!(matches!(
        UniversalFormatConverter::encode_rich(&over_body, DocumentFormat::Hwpx, None),
        Err(ConsorsOfficeError::ResourceBudgetExceeded(_))
    ));

    // 3. Malicious XML injection in memo, trackChange, CLICK_HERE attributes.
    let hostile_attr = "\" /><hp:evil attr=\"1\"/><!--";
    let injection_doc = RichDocument {
        title: "주입 방어".to_string(),
        track_changes: true,
        comments: vec![RichComment {
            id: 1,
            author: hostile_attr.to_string(),
            date: hostile_attr.to_string(),
            text: format!("메모 본문 </hp:t><hp:evil/>{hostile_attr}"),
        }],
        blocks: vec![RichBlock::Paragraph(Box::new(RichParagraph {
            runs: vec![
                RichRun {
                    text: "추적 텍스트".to_string(),
                    comment_id: Some(1),
                    revision: Some(RichRevision {
                        id: 1,
                        kind: RichRevisionKind::Insert,
                        author: hostile_attr.to_string(),
                        date: hostile_attr.to_string(),
                    }),
                    ..RichRun::default()
                },
                RichRun {
                    text: "누름틀 값".to_string(),
                    field_code: Some(format!("CLICK_HERE {hostile_attr}")),
                    ..RichRun::default()
                },
            ],
            ..RichParagraph::default()
        }))],
        ..RichDocument::default()
    };
    let inj_bytes = encode_hwpx(&injection_doc);
    let inj_entries = unpack_zip(&inj_entries_or_bytes(&inj_bytes));
    let inj_header = zip_text(&inj_entries, "Contents/header.xml");
    let inj_sec = zip_text(&inj_entries, "Contents/section0.xml");
    assert!(
        !inj_header.contains("<hp:evil"),
        "raw tag injected into header: {inj_header}"
    );
    assert!(
        !inj_sec.contains("<hp:evil"),
        "raw tag injected into section: {inj_sec}"
    );
    let (inj_back, _) = decode_hwpx(&inj_bytes);
    assert_eq!(inj_back.comments[0].author, hostile_attr);
    let RichBlock::Paragraph(ip) = &inj_back.blocks[0] else {
        panic!("expected paragraph");
    };
    assert_eq!(
        ip.runs[0].revision.as_ref().map(|r| r.author.as_str()),
        Some(hostile_attr)
    );

    // 4. Deep nesting rejection in preserved block XML & nested trackChange/memo controls.
    let mut deep_preserved = RichDocument {
        title: "깊은 중첩 보존 거부".to_string(),
        blocks: vec![RichBlock::Paragraph(Box::new(RichParagraph {
            runs: vec![RichRun::plain("본문")],
            ..RichParagraph::default()
        }))],
        ..RichDocument::default()
    };
    let mut deep_pkg = HwpxPreservedPackage::default();
    deep_pkg.preserved_blocks.push(HwpxPreservedBlock {
        block_index: 0,
        fingerprint: 0,
        raw_xml: format!(
            "<hp:p>{}<hp:t>x</hp:t>{}</hp:p>",
            "<hp:run>".repeat(40),
            "</hp:run>".repeat(40)
        ),
        has_sec_pr: false,
    });
    deep_preserved.source_hwpx_package = Some(Box::new(deep_pkg));
    assert!(matches!(
        UniversalFormatConverter::encode_rich(&deep_preserved, DocumentFormat::Hwpx, None),
        Err(ConsorsOfficeError::CorruptedContainer(_))
    ));

    // >64 simultaneously open trackChangeBegin ranges must fail closed on decode.
    let mut deep_tc_body = String::from("<hp:p paraPrIDRef=\"0\">");
    for i in 1..=70u32 {
        deep_tc_body.push_str(&format!(
            "<hp:run charPrIDRef=\"0\"><hp:ctrl><hp:trackChangeBegin id=\"{i}\" TcId=\"1\" paraend=\"0\"/></hp:ctrl></hp:run>"
        ));
    }
    deep_tc_body.push_str("<hp:run charPrIDRef=\"0\"><hp:t>nested</hp:t></hp:run></hp:p>");
    let deep_tc_zip = build_minimal_hwpx(
        concat!(
            "<?xml version=\"1.0\" encoding=\"UTF-8\"?>",
            "<hh:head xmlns:hh=\"http://www.owpml.org/owpml/2011/head\" xmlns:hc=\"http://www.owpml.org/owpml/2011/core\">",
            "<hh:refList>",
            "<hh:trackChanges itemCnt=\"1\"><hh:trackChange id=\"1\" type=\"INSERT\" date=\"2026-12-27T00:00:00Z\" authorID=\"1\" hide=\"0\"/></hh:trackChanges>",
            "<hh:trackChangeAuthors itemCnt=\"1\"><hh:trackChangeAuthor id=\"1\" name=\"tester\" mark=\"1\" color=\"#000000\"/></hh:trackChangeAuthors>",
            "</hh:refList></hh:head>"
        ),
        &deep_tc_body,
    );
    assert!(matches!(
        UniversalFormatConverter::decode_rich(&deep_tc_zip, Some("deep_tc.hwpx")),
        Err(ConsorsOfficeError::ResourceBudgetExceeded(_))
    ));

    // >64 simultaneously open MEMO ranges must fail closed on decode.
    let mut deep_memo_body = String::from("<hp:p paraPrIDRef=\"0\">");
    for i in 1..=70u32 {
        deep_memo_body.push_str(&format!(
            "<hp:run charPrIDRef=\"0\"><hp:ctrl><hp:fieldBegin id=\"{i}\" type=\"MEMO\" fieldid=\"{i}\"><hp:parameters cnt=\"1\" name=\"\"><hp:stringParam name=\"Author\">a</hp:stringParam></hp:parameters><hp:subList><hp:p><hp:run><hp:t>m</hp:t></hp:run></hp:p></hp:subList></hp:fieldBegin></hp:ctrl></hp:run>"
        ));
    }
    deep_memo_body.push_str("<hp:run charPrIDRef=\"0\"><hp:t>nested</hp:t></hp:run></hp:p>");
    let deep_memo_zip = build_minimal_hwpx(
        "<?xml version=\"1.0\" encoding=\"UTF-8\"?><hh:head xmlns:hh=\"http://www.owpml.org/owpml/2011/head\"><hh:refList/></hh:head>",
        &deep_memo_body,
    );
    assert!(matches!(
        UniversalFormatConverter::decode_rich(&deep_memo_zip, Some("deep_memo.hwpx")),
        Err(ConsorsOfficeError::ResourceBudgetExceeded(_))
    ));
}

fn inj_entries_or_bytes(bytes: &[u8]) -> Vec<u8> {
    bytes.to_vec()
}

fn build_minimal_hwpx(header_xml: &str, section_body: &str) -> Vec<u8> {
    let sec_xml = format!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\"?><hs:sec xmlns:hs=\"http://www.owpml.org/owpml/2011/section\" xmlns:hp=\"http://www.owpml.org/owpml/2011/paragraph\" xmlns:hc=\"http://www.owpml.org/owpml/2011/core\">{section_body}</hs:sec>"
    );
    let hpf = concat!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\"?>",
        "<opf:package xmlns:opf=\"http://www.idpf.org/2007/opf/\">",
        "<opf:metadata><opf:title>test</opf:title></opf:metadata>",
        "<opf:manifest><opf:item id=\"header\" href=\"Contents/header.xml\" media-type=\"application/xml\"/></opf:manifest>",
        "</opf:package>"
    );
    ZipArchiveCodec::pack_compressed(&[
        ("mimetype".to_string(), b"application/hwp+zip".to_vec()),
        ("Contents/content.hpf".to_string(), hpf.as_bytes().to_vec()),
        (
            "Contents/header.xml".to_string(),
            header_xml.as_bytes().to_vec(),
        ),
        (
            "Contents/section0.xml".to_string(),
            sec_xml.as_bytes().to_vec(),
        ),
    ])
    .expect("pack minimal hwpx")
}

#[test]
fn hwpx_patcher_appends_fonts_without_corrupting_fontfaces_parent() {
    let base_doc = RichDocument {
        title: "글꼴 패치".to_string(),
        blocks: vec![
            RichBlock::Paragraph(Box::new(RichParagraph {
                runs: vec![RichRun::plain("첫 문단")],
                ..RichParagraph::default()
            })),
            RichBlock::Paragraph(Box::new(RichParagraph {
                runs: vec![RichRun::plain("둘째 문단")],
                ..RichParagraph::default()
            })),
        ],
        ..RichDocument::default()
    };
    let orig_bytes = encode_hwpx(&base_doc);
    let (mut doc, _) = decode_hwpx(&orig_bytes);
    let RichBlock::Paragraph(p1) = &mut doc.blocks[1] else {
        panic!("expected p1");
    };
    p1.runs[0].font = Some("나눔명조".to_string());

    let saved = encode_hwpx(&doc);
    let entries = unpack_zip(&saved);
    let hdr = zip_text(&entries, "Contents/header.xml");
    assert!(
        hdr.contains("<hh:fontfaces itemCnt=\"7\">"),
        "parent <hh:fontfaces itemCnt=\"7\"> must not be corrupted:\n{hdr}"
    );
    assert_eq!(
        hdr.matches("fontCnt=\"2\"").count(),
        7,
        "all 7 <hh:fontface> children must have fontCnt=2:\n{hdr}"
    );
    assert_eq!(
        hdr.matches("face=\"나눔명조\"").count(),
        7,
        "new font must be appended to every <hh:fontface>:\n{hdr}"
    );
    let (back, warnings) = decode_hwpx(&saved);
    assert!(warnings.is_empty(), "{warnings:?}");
    let RichBlock::Paragraph(bp1) = &back.blocks[1] else {
        panic!("bp1");
    };
    assert_eq!(bp1.runs[0].font.as_deref(), Some("나눔명조"));
}

#[test]
fn hwpx_patcher_expands_self_closing_containers_and_validates_merged_xml() {
    let header_xml = concat!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>",
        "<hh:head xmlns:hh=\"http://www.owpml.org/owpml/2011/head\" xmlns:hc=\"http://www.owpml.org/owpml/2011/core\" version=\"1.4\" secCnt=\"1\">",
        "<hh:refList>",
        "<hh:fontfaces itemCnt=\"1\"><hh:fontface lang=\"HANGUL\" fontCnt=\"1\"><hh:font id=\"0\" face=\"함초롬바탕\" type=\"TTF\" isEmbedded=\"0\"/></hh:fontface></hh:fontfaces>",
        "<hh:borderFills itemCnt=\"2\"><hh:borderFill id=\"1\"/><hh:borderFill id=\"2\"/></hh:borderFills>",
        "<hh:charProperties itemCnt=\"1\"><hh:charPr id=\"0\" height=\"1000\" textColor=\"#000000\"/></hh:charProperties>",
        "<hh:paraProperties itemCnt=\"1\"><hh:paraPr id=\"0\"/></hh:paraProperties>",
        "<hh:styles itemCnt=\"0\"/>",
        "<hh:memoProperties itemCnt=\"0\"/>",
        "<hh:trackChanges itemCnt=\"0\"/>",
        "<hh:trackChangeAuthors itemCnt=\"0\"/>",
        "</hh:refList></hh:head>"
    );
    let sec_body = concat!(
        "<hp:p id=\"0\" paraPrIDRef=\"0\" styleIDRef=\"0\"><hp:run charPrIDRef=\"0\"><hp:t>원본 첫 문단</hp:t></hp:run></hp:p>",
        "<hp:p id=\"1\" paraPrIDRef=\"0\" styleIDRef=\"0\"><hp:run charPrIDRef=\"0\"><hp:t>원본 둘째 문단</hp:t></hp:run></hp:p>"
    );
    let orig = build_minimal_hwpx(header_xml, sec_body);
    let (mut doc, _) = decode_hwpx(&orig);
    doc.styles.push(RichStyleDef {
        name: "새스타일".to_string(),
        bold: true,
        ..RichStyleDef::default()
    });
    doc.comments.push(RichComment {
        id: 1,
        author: "검토자".to_string(),
        date: "2026-12-27T10:00:00Z".to_string(),
        text: "자기닫힘 확장 메모".to_string(),
    });
    doc.track_changes = true;
    let RichBlock::Paragraph(p1) = &mut doc.blocks[1] else {
        panic!("p1");
    };
    p1.word.style_name = Some("새스타일".to_string());
    p1.runs[0].comment_id = Some(1);
    p1.runs[0].revision = Some(RichRevision {
        id: 1,
        kind: RichRevisionKind::Insert,
        author: "작성자".to_string(),
        date: "2026-12-27T10:05:00Z".to_string(),
    });

    let saved = encode_hwpx(&doc);
    let entries = unpack_zip(&saved);
    let hdr = zip_text(&entries, "Contents/header.xml");
    assert_eq!(hdr.matches("<hh:styles").count(), 1, "{hdr}");
    assert_eq!(hdr.matches("<hh:memoProperties").count(), 1, "{hdr}");
    assert_eq!(hdr.matches("<hh:trackChanges").count(), 1, "{hdr}");
    assert_eq!(hdr.matches("<hh:trackChangeAuthors").count(), 1, "{hdr}");
    assert!(!hdr.contains("<hh:styles itemCnt=\"0\"/>"), "{hdr}");
    assert!(!hdr.contains("<hh:trackChanges itemCnt=\"0\"/>"), "{hdr}");

    let (back, warnings) = decode_hwpx(&saved);
    assert!(warnings.is_empty(), "{warnings:?}");
    assert_eq!(back.comments.len(), 1);
    assert_eq!(back.styles.len(), 1);
    assert_eq!(back.styles[0].name, "새스타일");
    assert!(back.track_changes);
}

#[test]
fn hwpx_patcher_allocates_collision_free_media_ids_for_body_and_table_images() {
    let orig_img = make_png(8, 8, 2, 3);
    let new_body_img = make_png(10, 10, 2, 3);
    let new_cell_img = make_png(12, 12, 2, 3);
    let meta_bin = b"non-embedded-aux-data".to_vec();

    let header_xml = concat!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\"?>",
        "<hh:head xmlns:hh=\"http://www.owpml.org/owpml/2011/head\" xmlns:hc=\"http://www.owpml.org/owpml/2011/core\">",
        "<hh:refList>",
        "<hh:fontfaces itemCnt=\"1\"><hh:fontface lang=\"HANGUL\" fontCnt=\"1\"><hh:font id=\"0\" face=\"함초롬바탕\" type=\"TTF\" isEmbedded=\"0\"/></hh:fontface></hh:fontfaces>",
        "<hh:borderFills itemCnt=\"2\"><hh:borderFill id=\"1\"/><hh:borderFill id=\"2\"/></hh:borderFills>",
        "<hh:charProperties itemCnt=\"1\"><hh:charPr id=\"0\" height=\"1000\" textColor=\"#000000\"/></hh:charProperties>",
        "<hh:paraProperties itemCnt=\"1\"><hh:paraPr id=\"0\"/></hh:paraProperties>",
        "<hh:styles itemCnt=\"1\"><hh:style id=\"0\" type=\"PARA\" name=\"바탕글\" engName=\"Normal\" paraPrIDRef=\"0\" charPrIDRef=\"0\"/></hh:styles>",
        "</hh:refList></hh:head>"
    );
    let sec_xml = concat!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\"?>",
        "<hs:sec xmlns:hs=\"http://www.owpml.org/owpml/2011/section\" xmlns:hp=\"http://www.owpml.org/owpml/2011/paragraph\" xmlns:hc=\"http://www.owpml.org/owpml/2011/core\">",
        "<hp:p id=\"0\" paraPrIDRef=\"0\" styleIDRef=\"0\"><hp:run charPrIDRef=\"0\"><hp:t>기존 그림 문서</hp:t></hp:run></hp:p>",
        "</hs:sec>"
    );
    let hpf_xml = concat!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\"?>",
        "<opf:package xmlns:opf=\"http://www.idpf.org/2007/opf/\">",
        "<opf:metadata><opf:title>이미지 충돌 방지</opf:title></opf:metadata>",
        "<opf:manifest>",
        "<opf:item id=\"header\" href=\"Contents/header.xml\" media-type=\"application/xml\"/>",
        "<opf:item id=\"section0\" href=\"Contents/section0.xml\" media-type=\"application/xml\"/>",
        "<opf:item id=\"image1\" href=\"BinData/image1.png\" media-type=\"image/png\" isEmbeded=\"1\"/>",
        "<opf:item id=\"custom_meta\" href=\"BinData/meta.bin\" media-type=\"application/octet-stream\"/>",
        "</opf:manifest></opf:package>"
    );
    let orig_bytes = ZipArchiveCodec::pack_compressed(&[
        ("mimetype".to_string(), b"application/hwp+zip".to_vec()),
        (
            "Contents/content.hpf".to_string(),
            hpf_xml.as_bytes().to_vec(),
        ),
        (
            "Contents/header.xml".to_string(),
            header_xml.as_bytes().to_vec(),
        ),
        (
            "Contents/section0.xml".to_string(),
            sec_xml.as_bytes().to_vec(),
        ),
        ("BinData/image1.png".to_string(), orig_img.clone()),
        ("BinData/meta.bin".to_string(), meta_bin.clone()),
    ])
    .expect("pack orig");

    let (mut doc, _) = decode_hwpx(&orig_bytes);
    doc.blocks.push(RichBlock::Image(
        RichImage::new(new_body_img.clone(), "신규 본문 그림").expect("valid png"),
    ));
    let mut tbl = RichTable::new(vec![vec!["셀".to_string()]]);
    tbl.cell_images.push(TableCellImage {
        row: 0,
        col: 0,
        image: RichImage::new(new_cell_img.clone(), "신규 셀 그림").expect("valid png"),
    });
    doc.blocks.push(RichBlock::Table(tbl));

    let saved = encode_hwpx(&doc);
    let entries = unpack_zip(&saved);
    assert_eq!(
        zip_part(&entries, "BinData/image1.png"),
        orig_img.as_slice()
    );
    assert_eq!(zip_part(&entries, "BinData/meta.bin"), meta_bin.as_slice());

    let saved_hpf = zip_text(&entries, "Contents/content.hpf");
    assert_eq!(
        saved_hpf.matches("id=\"image1\"").count(),
        1,
        "must not emit duplicate id=image1:\n{saved_hpf}"
    );
    assert!(
        saved_hpf.contains("id=\"custom_meta\" href=\"BinData/meta.bin\" media-type=\"application/octet-stream\"/>"),
        "non-embedded opf:item must preserve absent isEmbeded:\n{saved_hpf}"
    );

    let (back, warnings) = decode_hwpx(&saved);
    assert!(warnings.is_empty(), "{warnings:?}");
    let body_img_ok = back
        .blocks
        .iter()
        .any(|b| matches!(b, RichBlock::Image(i) if i.bytes() == new_body_img.as_slice()));
    assert!(
        body_img_ok,
        "newly added body image must survive without collision"
    );
    let cell_img_ok = back.blocks.iter().any(|b| {
        matches!(b, RichBlock::Table(t) if t.cell_images.iter().any(|ci| ci.image.bytes() == new_cell_img.as_slice()))
    });
    assert!(
        cell_img_ok,
        "newly added table cell image must survive without collision"
    );
}

#[test]
fn hwpx_patcher_preserves_and_updates_custom_styles_on_surgical_edit() {
    let style_def = RichStyleDef {
        name: "인용강조".to_string(),
        color: Some("112233".to_string()),
        bold: false,
        alignment: Some(RichAlignment::Center),
        ..RichStyleDef::default()
    };
    let mut p0 = RichParagraph {
        runs: vec![RichRun::plain("유지 문단")],
        ..RichParagraph::default()
    };
    p0.word.style_name = Some("인용강조".to_string());
    let mut p1 = RichParagraph {
        runs: vec![RichRun::plain("편집할 문단")],
        ..RichParagraph::default()
    };
    p1.word.style_name = Some("인용강조".to_string());

    let orig_doc = RichDocument {
        title: "스타일 보존".to_string(),
        styles: vec![style_def],
        blocks: vec![
            RichBlock::Paragraph(Box::new(p0)),
            RichBlock::Paragraph(Box::new(p1)),
        ],
        ..RichDocument::default()
    };
    let orig_bytes = encode_hwpx(&orig_doc);

    // (a) Edit paragraph 1 text only: styleIDRef must remain "1", not drop to "0".
    let (mut doc_a, _) = decode_hwpx(&orig_bytes);
    if let RichBlock::Paragraph(p) = &mut doc_a.blocks[1] {
        p.runs[0].text = "편집된 문단".to_string();
    }
    let saved_a = encode_hwpx(&doc_a);
    let entries_a = unpack_zip(&saved_a);
    let hdr_a = zip_text(&entries_a, "Contents/header.xml");
    assert_eq!(
        hdr_a.matches("name=\"인용강조\"").count(),
        1,
        "must not duplicate existing style:\n{hdr_a}"
    );
    let (back_a, _) = decode_hwpx(&saved_a);
    let RichBlock::Paragraph(bp1) = &back_a.blocks[1] else {
        panic!("bp1");
    };
    assert_eq!(
        bp1.word.style_name.as_deref(),
        Some("인용강조"),
        "edited paragraph must keep existing custom styleIDRef"
    );

    // (b) Modify existing custom style definition + add a second custom style.
    let (mut doc_b, _) = decode_hwpx(&orig_bytes);
    doc_b.styles[0].bold = true;
    doc_b.styles[0].color = Some("AA1122".to_string());
    doc_b.styles.push(RichStyleDef {
        name: "보조주석".to_string(),
        italic: true,
        ..RichStyleDef::default()
    });
    let saved_b = encode_hwpx(&doc_b);
    let (back_b, _) = decode_hwpx(&saved_b);
    assert_eq!(back_b.styles.len(), 2, "{:?}", back_b.styles);
    assert!(back_b.styles[0].bold);
    assert_eq!(back_b.styles[0].color.as_deref(), Some("AA1122"));
    assert_eq!(back_b.styles[1].name, "보조주석");
    assert!(back_b.styles[1].italic);
}

#[test]
fn hwpx_patcher_invalidates_table_preservation_on_cell_paragraph_formatting_edit() {
    let orig_doc = RichDocument {
        title: "표 셀 서식 지문".to_string(),
        blocks: vec![RichBlock::Table(RichTable::new(vec![vec![
            "셀 텍스트".to_string()
        ]]))],
        ..RichDocument::default()
    };
    let orig_bytes = encode_hwpx(&orig_doc);
    let (mut doc, _) = decode_hwpx(&orig_bytes);
    assert!(doc.source_hwpx_package.is_some());

    // Attach a harmless custom marker to preserved table XML to verify whether it was reused verbatim.
    if let Some(pkg) = doc.source_hwpx_package.as_deref_mut() {
        for pb in &mut pkg.preserved_blocks {
            if pb.raw_xml.contains("<hp:tbl") {
                pb.raw_xml = pb.raw_xml.replace("<hp:tbl ", "<hp:tbl eoProbe=\"stale\" ");
            }
        }
    }

    // Mutate ONLY table.cell_paragraphs without touching table.rows.
    let RichBlock::Table(tbl) = &mut doc.blocks[0] else {
        panic!("expected table");
    };
    tbl.cell_paragraphs.push(TableCellParagraphs {
        row: 0,
        col: 0,
        paragraphs: vec![RichCellParagraph {
            runs: vec![RichRun {
                text: "셀 텍스트".to_string(),
                bold: true,
                ..RichRun::default()
            }],
            alignment: Some(RichAlignment::Center),
            line_spacing: None,
        }],
    });

    let saved = encode_hwpx(&doc);
    let entries = unpack_zip(&saved);
    let saved_sec = zip_text(&entries, "Contents/section0.xml");
    assert!(
        !saved_sec.contains("eoProbe=\"stale\""),
        "edited table.cell_paragraphs must invalidate preserved table XML"
    );
    assert!(saved_sec.contains("<hp:tbl "));
}

#[test]
fn hwpx_adversarial_safety_hardening_memo_dos_xml_aux_click_here_and_insert_ids() {
    // 1. Malicious XML in auxiliary .xml part fails closed on encode.
    let mut bad_aux = RichDocument {
        title: "악의 보조 XML".to_string(),
        blocks: vec![RichBlock::Paragraph(Box::new(RichParagraph {
            runs: vec![RichRun::plain("본문")],
            ..RichParagraph::default()
        }))],
        ..RichDocument::default()
    };
    let mut bad_pkg = HwpxPreservedPackage::default();
    bad_pkg.auxiliary_parts.push((
        "Preview/evil.xml".to_string(),
        b"<?xml version=\"1.0\"?><!DOCTYPE foo><root/>".to_vec(),
    ));
    bad_aux.source_hwpx_package = Some(Box::new(bad_pkg));
    assert!(UniversalFormatConverter::encode_rich(&bad_aux, DocumentFormat::Hwpx, None).is_err());

    // 2. CLICK_HERE with both Direction and Command must NOT concatenate Command into Direction.
    let click_sec = concat!(
        "<hp:p id=\"0\" paraPrIDRef=\"0\"><hp:run charPrIDRef=\"0\"><hp:ctrl>",
        "<hp:fieldBegin id=\"10\" type=\"CLICK_HERE\" name=\"\" editable=\"1\">",
        "<hp:parameters cnt=\"2\" name=\"\">",
        "<hp:stringParam name=\"Direction\">성명 입력</hp:stringParam>",
        "<hp:stringParam name=\"Command\">IGNORED_CMD</hp:stringParam>",
        "</hp:parameters></hp:fieldBegin></hp:ctrl></hp:run>",
        "<hp:run charPrIDRef=\"0\"><hp:t>홍길동</hp:t></hp:run>",
        "<hp:run charPrIDRef=\"0\"><hp:ctrl><hp:fieldEnd beginIDRef=\"10\"/></hp:ctrl></hp:run></hp:p>"
    );
    let click_zip = build_minimal_hwpx(
        "<?xml version=\"1.0\" encoding=\"UTF-8\"?><hh:head xmlns:hh=\"http://www.owpml.org/owpml/2011/head\"><hh:refList/></hh:head>",
        click_sec,
    );
    let (click_doc, _) = decode_hwpx(&click_zip);
    let RichBlock::Paragraph(cp) = &click_doc.blocks[0] else {
        panic!("cp");
    };
    assert_eq!(
        cp.runs[0].field_code.as_deref(),
        Some("CLICK_HERE 성명 입력"),
        "CLICK_HERE must not concatenate Command param"
    );

    // 3. Memo text with control characters is sanitized before XML escaping.
    let ctrl_doc = RichDocument {
        title: "제어문자 메모".to_string(),
        comments: vec![RichComment {
            id: 1,
            author: "a\u{7}b".to_string(),
            date: "2026-12-27".to_string(),
            text: "첫줄\u{0}안전\n둘째\u{7}줄".to_string(),
        }],
        blocks: vec![RichBlock::Paragraph(Box::new(RichParagraph {
            runs: vec![RichRun {
                text: "본문".to_string(),
                comment_id: Some(1),
                ..RichRun::default()
            }],
            ..RichParagraph::default()
        }))],
        ..RichDocument::default()
    };
    let ctrl_bytes = encode_hwpx(&ctrl_doc);
    let ctrl_sec = zip_text(&unpack_zip(&ctrl_bytes), "Contents/section0.xml").to_string();
    XmlSanitizer::validate_safe_xml(&ctrl_sec).expect("sanitized memo XML must be safe");
    let (ctrl_back, _) = decode_hwpx(&ctrl_bytes);
    assert_eq!(ctrl_back.comments[0].text, "첫줄안전\n둘째줄");

    // 4. Huge MEMO with 2,500 lines stays strictly bounded <= MAX_NOTE_TEXT_BYTES.
    let mut huge_memo_paras = String::new();
    for _ in 0..2_500 {
        huge_memo_paras.push_str(
            "<hp:p><hp:run><hp:t>0123456789012345678901234567890123456789</hp:t></hp:run></hp:p>",
        );
    }
    let huge_memo_sec = format!(
        "<hp:p id=\"0\"><hp:run><hp:ctrl><hp:fieldBegin id=\"1\" type=\"MEMO\" fieldid=\"1\"><hp:parameters cnt=\"1\"><hp:stringParam name=\"Author\">a</hp:stringParam></hp:parameters><hp:subList>{huge_memo_paras}</hp:subList></hp:fieldBegin></hp:ctrl></hp:run><hp:run><hp:t>x</hp:t></hp:run><hp:run><hp:ctrl><hp:fieldEnd beginIDRef=\"1\"/></hp:ctrl></hp:run></hp:p>"
    );
    let huge_memo_zip = build_minimal_hwpx(
        "<?xml version=\"1.0\" encoding=\"UTF-8\"?><hh:head xmlns:hh=\"http://www.owpml.org/owpml/2011/head\"><hh:refList/></hh:head>",
        &huge_memo_sec,
    );
    let (huge_doc, _) = decode_hwpx(&huge_memo_zip);
    assert!(huge_doc.comments[0].text.len() <= MAX_NOTE_TEXT_BYTES);

    // 5. hp:insertBegin Id="500" must advance max_field_id so new controls never collide.
    let ins_sec = "<hp:p id=\"0\"><hp:run><hp:insertBegin Id=\"500\" TcId=\"1\" paraend=\"0\"/><hp:t>기존</hp:t><hp:insertEnd Id=\"500\" TcId=\"1\"/></hp:run></hp:p>";
    let ins_zip = build_minimal_hwpx(
        concat!(
            "<?xml version=\"1.0\" encoding=\"UTF-8\"?>",
            "<hh:head xmlns:hh=\"http://www.owpml.org/owpml/2011/head\">",
            "<hh:refList><hh:trackChanges itemCnt=\"1\"><hh:trackChange id=\"1\" type=\"Insert\" date=\"2026-12-27\" authorID=\"1\" hide=\"0\"/></hh:trackChanges>",
            "<hh:trackChangeAuthors itemCnt=\"1\"><hh:trackChangeAuthor id=\"1\" name=\"u\" mark=\"1\" color=\"#000000\"/></hh:trackChangeAuthors></hh:refList></hh:head>"
        ),
        ins_sec,
    );
    let (ins_doc, _) = decode_hwpx(&ins_zip);
    assert!(
        ins_doc
            .source_hwpx_package
            .as_deref()
            .is_some_and(|pkg| pkg.max_field_id >= 500),
        "hp:insertBegin Id=500 must be recorded in max_field_id"
    );
}
