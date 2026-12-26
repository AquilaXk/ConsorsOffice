//! PD-312 Pages defaults (Korean ISO A4 template) and multi-section `frameCopy` snapshot tests.

use crate::pages_fixture;

use consorsoffice_formats::pages_engine::{inspect_iwa_stream, ArchiveObject};
use consorsoffice_formats::{
    pages_write_loss, DecodedContent, DocumentFormat, PagesWriteLoss, RichBlock, RichDocument,
    RichPageMargins, RichParagraph, RichRun, UniversalFormatConverter, ZipArchiveCodec,
    ZipSecurityPolicy,
};
use pages_fixture::{f_bytes, f_ref, f_varint, pages_zip, DocBuilder};

fn plain_st(b: &mut DocBuilder, text: &str) -> u64 {
    b.add(2001, &DocBuilder::storage_payload(text, &[], &[], &[], &[]))
}

fn table_field(field: u32, entries: &[(u64, Option<u64>)]) -> Vec<u8> {
    f_bytes(field, &DocBuilder::attr_table(entries))
}

fn all_iwa_records(bytes: &[u8]) -> Vec<ArchiveObject> {
    let mut all = Vec::new();
    for entry in
        ZipArchiveCodec::unpack(bytes, &ZipSecurityPolicy::default()).expect("unpack pages")
    {
        if entry.path.starts_with("Index/") && entry.path.ends_with(".iwa") {
            all.extend(inspect_iwa_stream(&entry.data).expect("decode iwa"));
        }
    }
    all
}

fn body_texts(doc: &RichDocument) -> Vec<String> {
    doc.body_blocks()
        .filter_map(|b| match b {
            RichBlock::Paragraph(p) => Some(p.plain_text()),
            _ => None,
        })
        .collect()
}

fn assert_approx(actual: Option<f32>, expected: f32, tol: f32, label: &str) {
    let v = actual.unwrap_or_else(|| panic!("missing float for {label}"));
    assert!(
        (v - expected).abs() <= tol,
        "{label}: expected {expected} +/- {tol}, got {v}"
    );
}

#[test]
fn default_pages_package_matches_korean_iso_a4_template() {
    let mut blocks = vec![RichBlock::Paragraph(Box::new(RichParagraph {
        runs: vec![RichRun::plain("본문 가나다")],
        ..RichParagraph::default()
    }))];
    for level in 1..=6u8 {
        blocks.push(RichBlock::Paragraph(Box::new(RichParagraph {
            heading_level: level,
            runs: vec![RichRun::plain(format!("제목 {level}"))],
            ..RichParagraph::default()
        })));
    }
    let mut doc = RichDocument {
        title: "기본 Pages 문서".to_string(),
        blocks,
        ..RichDocument::default()
    };

    assert_eq!(pages_write_loss(&doc), PagesWriteLoss::default());
    doc.page_frame.margins = Some(RichPageMargins::PAGES_DEFAULT);
    assert_eq!(pages_write_loss(&doc), PagesWriteLoss::default());

    let bytes = UniversalFormatConverter::encode_rich(&doc, DocumentFormat::Pages, None)
        .expect("encode pages");
    let records = all_iwa_records(&bytes);

    let root_rec = records
        .iter()
        .find(|r| r.id.0 == 1 && r.primary_type() == Some(10000))
        .expect("root TP.DocumentArchive");
    let root = root_rec.primary_message().expect("root message");
    assert_approx(root.get_f32(30), 595.28, 1e-2, "page width");
    assert_approx(root.get_f32(31), 841.89, 1e-2, "page height");
    for (field, label) in [
        (32, "left margin"),
        (33, "right margin"),
        (34, "top margin"),
        (35, "bottom margin"),
    ] {
        assert_approx(root.get_f32(field), 56.692_913, 1e-3, label);
    }
    assert_approx(root.get_f32(36), 35.433_07, 1e-3, "header margin");
    assert_approx(root.get_f32(37), 42.519_684, 1e-3, "footer margin");
    assert_eq!(root.get_str(44).expect("paper name"), Some("iso-a4"));

    let mut style_map = std::collections::BTreeMap::new();
    for rec in records.iter().filter(|r| r.primary_type() == Some(2022)) {
        if let Some(msg) = rec.primary_message() {
            if let Some(hdr) = msg.get_submessage(1, 1).expect("header sub") {
                if let Some(id) = hdr.get_str(2).expect("style id") {
                    style_map.insert(id.to_string(), msg);
                }
            }
        }
    }

    let check_style = |id: &str, bold: u64, size: f32, font: &str| {
        let msg = *style_map.get(id).unwrap_or_else(|| {
            panic!(
                "missing style {id}: {:?}",
                style_map.keys().collect::<Vec<_>>()
            )
        });
        assert_eq!(msg.get_varint(10), Some(9), "{id} override_count");
        let char_bag = msg
            .get_submessage(11, 1)
            .expect("char bag sub")
            .expect("char bag");
        assert_eq!(char_bag.get_varint(1), Some(bold), "{id} bold");
        assert_approx(char_bag.get_f32(3), size, 1e-3, id);
        assert_eq!(char_bag.get_str(5).expect("font"), Some(font), "{id} font");
        let para_bag = msg
            .get_submessage(12, 1)
            .expect("para bag sub")
            .expect("para bag");
        assert_approx(para_bag.get_f32(4), 36.0, 1e-3, id);
    };

    check_style(
        "text-0-paragraphstyle-Body",
        0,
        11.0,
        "AppleSDGothicNeo-Regular",
    );
    for (idx, pt) in [18.0, 16.0, 14.0, 13.0, 12.0, 11.0].into_iter().enumerate() {
        let id = format!("text-0-paragraphstyle-Heading {}", idx + 1);
        check_style(&id, 1, pt, "AppleSDGothicNeo-Bold");
    }

    let DecodedContent::Document(reopened) =
        UniversalFormatConverter::decode_rich(&bytes, Some("default.pages"))
            .expect("decode pages")
            .content
    else {
        panic!("expected document");
    };
    assert_eq!(
        reopened.page_frame.margins,
        Some(RichPageMargins::PAGES_DEFAULT)
    );
    let RichBlock::Paragraph(first_para) = &reopened.blocks[0] else {
        panic!("first block must be paragraph");
    };
    assert_eq!(first_para.plain_text(), "본문 가나다");
    assert_eq!(first_para.runs[0].size_half_pt, Some(22));
    assert_eq!(first_para.runs[0].font, None);
}

fn two_section_distinct_headers_zip() -> Vec<u8> {
    let mut b = DocBuilder::default();
    let hdr0 = plain_st(&mut b, "1구역 머리글");
    let hdr1 = plain_st(&mut b, "2구역 머리글");
    let sec0_tpl = b.add(
        10143,
        &pages_fixture::cat(&[f_ref(1, hdr0), f_ref(1, 0), f_ref(1, 0)]),
    );
    let sec1_tpl = b.add(
        10143,
        &pages_fixture::cat(&[f_ref(1, hdr1), f_ref(1, 0), f_ref(1, 0)]),
    );
    let sec0 = b.add(10011, &f_ref(25, sec0_tpl));
    let sec1 = b.add(
        10011,
        &pages_fixture::cat(&[f_varint(17, 0), f_ref(25, sec1_tpl)]),
    );
    let body = b.add(
        2001,
        &pages_fixture::cat(&[
            DocBuilder::storage_payload("일장\u{4}이장", &[], &[], &[], &[]),
            table_field(17, &[(0, Some(sec0)), (3, Some(sec1))]),
        ]),
    );
    pages_zip(b.finish(body))
}

#[test]
fn multi_section_distinct_headers_carry_snapshot_and_do_not_accumulate() {
    let zip = two_section_distinct_headers_zip();
    let DecodedContent::Document(mut doc) =
        UniversalFormatConverter::decode_rich(&zip, Some("two.pages"))
            .expect("decode 2-section pages")
            .content
    else {
        panic!("expected document");
    };
    assert_eq!(doc.page_frame.header.len(), 1);
    assert_eq!(doc.page_frame.header[0].plain_text(), "1구역 머리글");

    let copies: Vec<&str> = doc
        .blocks
        .iter()
        .filter_map(|b| match b {
            RichBlock::Paragraph(p) => p.frame_copy.as_deref(),
            _ => None,
        })
        .collect();
    assert!(copies.contains(&"머리말"), "{copies:?}");
    assert!(copies.contains(&"1구역 머리글"), "{copies:?}");
    assert!(copies.contains(&"2구역 머리글"), "{copies:?}");
    assert_eq!(body_texts(&doc), vec!["일장", "이장"]);

    for generation in 1..=2 {
        let saved = UniversalFormatConverter::encode_rich(&doc, DocumentFormat::Pages, None)
            .expect("encode pages");
        let DecodedContent::Document(next) =
            UniversalFormatConverter::decode_rich(&saved, Some("next.pages"))
                .expect("decode next pages")
                .content
        else {
            panic!("expected next document");
        };
        assert_eq!(
            body_texts(&next),
            vec!["일장", "이장"],
            "generation {generation} accumulated header copy into body"
        );
        doc = next;
    }
}

#[test]
fn edited_second_section_frame_copy_is_saved_as_body_paragraph() {
    let zip = two_section_distinct_headers_zip();
    let DecodedContent::Document(mut doc) =
        UniversalFormatConverter::decode_rich(&zip, Some("two.pages"))
            .expect("decode 2-section pages")
            .content
    else {
        panic!("expected document");
    };

    let target = doc
        .blocks
        .iter_mut()
        .find_map(|b| match b {
            RichBlock::Paragraph(p) if p.frame_copy.as_deref() == Some("2구역 머리글") => {
                Some(p)
            }
            _ => None,
        })
        .expect("missing 2구역 머리글 appendix paragraph");
    target.runs = vec![RichRun::plain("2구역 본문으로 편집")];

    let saved = UniversalFormatConverter::encode_rich(&doc, DocumentFormat::Pages, None)
        .expect("encode edited pages");
    let DecodedContent::Document(reopened) =
        UniversalFormatConverter::decode_rich(&saved, Some("edited.pages"))
            .expect("decode edited pages")
            .content
    else {
        panic!("expected reopened document");
    };
    assert_eq!(
        body_texts(&reopened),
        vec!["일장", "이장", "2구역 본문으로 편집"]
    );
}
