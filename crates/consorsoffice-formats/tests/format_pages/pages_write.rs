//! Pages package writer (PD-162 · PD-246 · PD-312 · PD-647): structure rules of the package,
//! read-back through our own reader, limits and the loss counts behind the save warnings.

#[allow(dead_code, reason = "shared fixture also exports JPEG helper")]
use crate::image_fixture;

use consorsoffice_formats::pages_engine::{
    decompress_snappy_block, inspect_iwa_stream, ArchiveObject, FieldValue, RawMessage,
};
use consorsoffice_formats::{
    pages_write_loss, ConsorsOfficeError, DecodedContent, DocumentFormat, PagesWriteLoss,
    RichAlignment, RichBinding, RichBindingKind, RichBlock, RichColumns, RichDocument, RichField,
    RichImage, RichListKind, RichListNumber, RichNumberEnclosure, RichNumberFormat, RichPageFrame,
    RichPageMargins, RichParagraph, RichRun, RichTable, RichToc, UniversalDocumentModel,
    UniversalFormatConverter, ZipArchiveCodec, ZipSecurityPolicy,
};
use image_fixture::make_png;
use std::collections::BTreeSet;

const MAX_BLOCK: usize = 64 * 1024;
/// Body style of the writer: 11 pt (22 half-points), black. A read-back run that sets neither
/// carries these, because the reader resolves the paragraph style into the run.
const BODY_HALF_POINTS: u16 = 22;
const BODY_COLOR: &str = "000000";

fn run(text: &str) -> RichRun {
    RichRun::plain(text)
}

fn para(runs: Vec<RichRun>) -> RichParagraph {
    RichParagraph {
        runs,
        ..RichParagraph::default()
    }
}

fn doc(blocks: Vec<RichBlock>) -> RichDocument {
    RichDocument {
        page_frame: Default::default(),
        title: "쓰기".to_string(),
        blocks,
        official_agency: None,
        ..RichDocument::default()
    }
}

fn write(doc: &RichDocument) -> Vec<u8> {
    UniversalFormatConverter::encode_rich(doc, DocumentFormat::Pages, None).unwrap()
}

fn read_back(bytes: &[u8]) -> (RichDocument, Vec<String>) {
    let decoded = UniversalFormatConverter::decode_rich(bytes, Some("a.pages")).unwrap();
    assert_eq!(decoded.format, DocumentFormat::Pages);
    let DecodedContent::Document(doc) = decoded.content else {
        panic!("expected a document");
    };
    (doc, decoded.warnings)
}

fn formatted_document() -> RichDocument {
    let bold = RichRun {
        bold: true,
        ..run("굵게")
    };
    let styled = RichRun {
        italic: true,
        underline: true,
        size_half_pt: Some(28),
        ..run("기울임·밑줄·14pt")
    };
    let red = RichRun {
        color: Some("FF0000".to_string()),
        ..run("빨강")
    };
    let aligned = |alignment, text: &str| {
        RichBlock::Paragraph(Box::new(RichParagraph {
            alignment: Some(alignment),
            ..para(vec![run(text)])
        }))
    };
    let heading = |level, text: &str| {
        RichBlock::Paragraph(Box::new(RichParagraph {
            heading_level: level,
            ..para(vec![run(text)])
        }))
    };
    doc(vec![
        heading(1, "제목"),
        RichBlock::Paragraph(Box::new(para(vec![
            bold,
            run(" 보통 "),
            styled,
            run(" "),
            red,
        ]))),
        heading(2, "소제목"),
        aligned(RichAlignment::Center, "가운데"),
        aligned(RichAlignment::Right, "오른쪽"),
        aligned(RichAlignment::Justify, "양쪽 맞춤"),
        aligned(RichAlignment::Left, "왼쪽"),
        RichBlock::Paragraph(Box::new(para(Vec::new()))),
        heading(6, "여섯째 제목"),
        RichBlock::Paragraph(Box::new(para(vec![run("끝")]))),
    ])
}

#[test]
fn text_headings_alignment_and_run_formats_come_back() {
    let source = formatted_document();
    let (back, _) = read_back(&write(&source));
    assert_eq!(back.blocks.len(), source.blocks.len());
    for (want, got) in source.blocks.iter().zip(&back.blocks) {
        let (RichBlock::Paragraph(want), RichBlock::Paragraph(got)) = (want, got) else {
            panic!("only paragraphs were written");
        };
        assert_eq!(got.plain_text(), want.plain_text());
        assert_eq!(
            got.heading_level,
            want.heading_level,
            "{}",
            got.plain_text()
        );
        if want.heading_level == 0 {
            assert_eq!(got.alignment, want.alignment, "{}", got.plain_text());
            for (w, g) in want.runs.iter().zip(&got.runs) {
                assert_eq!(g.text, w.text);
                assert_eq!(
                    (g.bold, g.italic, g.underline),
                    (w.bold, w.italic, w.underline)
                );
                assert_eq!(g.size_half_pt, w.size_half_pt.or(Some(BODY_HALF_POINTS)));
                assert_eq!(g.color.as_deref(), w.color.as_deref().or(Some(BODY_COLOR)));
            }
            assert_eq!(got.runs.len(), want.runs.len(), "{}", got.plain_text());
        }
    }
    assert_eq!(back.title, "제목");
}

#[test]
fn text_with_line_breaks_and_control_characters_is_cleaned_like_the_reader_does() {
    let messy = para(vec![run("첫 줄\n둘째 줄\r\u{0}셋째\u{FFFC}줄\u{4}끝")]);
    let (back, _) = read_back(&write(&doc(vec![RichBlock::Paragraph(Box::new(messy))])));
    assert_eq!(back.blocks.len(), 1);
    let RichBlock::Paragraph(got) = &back.blocks[0] else {
        panic!("paragraph");
    };
    assert_eq!(got.plain_text(), "첫 줄 둘째 줄 셋째줄끝");
}

#[test]
fn an_astral_character_keeps_the_formatting_after_it() {
    let bold = RichRun {
        bold: true,
        ..run("굵게")
    };
    let (back, _) = read_back(&write(&doc(vec![RichBlock::Paragraph(Box::new(para(
        vec![run("😀😀"), bold],
    )))])));
    let RichBlock::Paragraph(got) = &back.blocks[0] else {
        panic!("paragraph");
    };
    assert_eq!(got.runs.len(), 2);
    assert!(!got.runs[0].bold && got.runs[1].bold);
    assert_eq!(got.runs[1].text, "굵게");
}

// -- package structure -----------------------------------------------------------------------

/// `(name, method)` of every local file header, in file order.
fn local_entries(zip: &[u8]) -> Vec<(String, u16)> {
    let le16 = |at: usize| usize::from(u16::from_le_bytes([zip[at], zip[at + 1]]));
    let le32 = |at: usize| u32::from_le_bytes([zip[at], zip[at + 1], zip[at + 2], zip[at + 3]]);
    let mut at = 0;
    let mut out = Vec::new();
    while at + 30 <= zip.len() && le32(at) == 0x0403_4B50 {
        let method = le16(at + 8) as u16;
        let compressed = le32(at + 18) as usize;
        let (name_len, extra_len) = (le16(at + 26), le16(at + 28));
        let name = String::from_utf8(zip[at + 30..at + 30 + name_len].to_vec()).unwrap();
        out.push((name, method));
        at += 30 + name_len + extra_len + compressed;
    }
    out
}

fn entry(bytes: &[u8], path: &str) -> Vec<u8> {
    ZipArchiveCodec::unpack(bytes, &ZipSecurityPolicy::default())
        .unwrap()
        .into_iter()
        .find(|e| e.path == path)
        .unwrap_or_else(|| panic!("missing {path}"))
        .data
}

fn records(bytes: &[u8]) -> Vec<ArchiveObject> {
    let mut all = Vec::new();
    for e in ZipArchiveCodec::unpack(bytes, &ZipSecurityPolicy::default()).unwrap() {
        if e.path.starts_with("Index/") && e.path.ends_with(".iwa") {
            all.extend(inspect_iwa_stream(&e.data).unwrap());
        }
    }
    all
}

fn payload_of(records: &[ArchiveObject], type_id: u32) -> Vec<(u64, &RawMessage)> {
    records
        .iter()
        .filter(|r| r.primary_type() == Some(type_id))
        .filter_map(|r| Some((r.id.0, r.primary_message()?)))
        .collect()
}

#[test]
fn every_zip_entry_is_stored_and_the_expected_parts_exist() {
    let entries = local_entries(&write(&formatted_document()));
    let names: BTreeSet<&str> = entries.iter().map(|(n, _)| n.as_str()).collect();
    for part in [
        "Index/Document.iwa",
        "Index/DocumentMetadata.iwa",
        "Index/DocumentStylesheet.iwa",
        "Index/Metadata.iwa",
        "Metadata/Properties.plist",
        "Metadata/DocumentIdentifier",
    ] {
        assert!(names.contains(part), "missing {part}: {names:?}");
    }
    assert!(
        entries.iter().all(|(_, method)| *method == 0),
        "{entries:?}"
    );
}

#[test]
fn snappy_blocks_stay_within_64_kib_and_a_long_document_needs_several() {
    let paragraphs = (0..3_000)
        .map(|i| {
            RichBlock::Paragraph(Box::new(para(vec![run(
                &format!("{i} 가나다라마바사 ").repeat(8)
            )])))
        })
        .collect();
    let bytes = write(&doc(paragraphs));
    let iwa = entry(&bytes, "Index/Document.iwa");
    let (mut at, mut blocks, mut total) = (0usize, 0usize, 0usize);
    while at < iwa.len() {
        assert_eq!(iwa[at], 0, "chunk type");
        let len = usize::from(iwa[at + 1])
            | usize::from(iwa[at + 2]) << 8
            | usize::from(iwa[at + 3]) << 16;
        let block = decompress_snappy_block(&iwa[at + 4..at + 4 + len], MAX_BLOCK).unwrap();
        assert!(block.len() <= MAX_BLOCK);
        total += block.len();
        blocks += 1;
        at += 4 + len;
    }
    assert!(
        blocks >= 5 && total > 4 * MAX_BLOCK,
        "{blocks} blocks, {total} bytes"
    );
    let (back, _) = read_back(&bytes);
    assert_eq!(back.blocks.len(), 3_000);
}

/// Field numbers of a message in wire order, and whether every nested message that is plainly a
/// message (it holds control bytes, so it is no text) is in order too.
fn fields_ascending(payload: &[u8]) -> bool {
    let Ok(message) = RawMessage::decode(payload) else {
        return true;
    };
    let numbers: Vec<u32> = message.fields.iter().map(|f| f.field_number).collect();
    if numbers.windows(2).any(|w| w[0] > w[1]) {
        return false;
    }
    message.fields.iter().all(|f| match &f.value {
        FieldValue::LengthDelimited(inner) if inner.iter().any(|b| *b < 0x20) => {
            fields_ascending(inner)
        }
        _ => true,
    })
}

#[test]
fn protobuf_fields_are_written_in_ascending_order() {
    let bytes = write(&formatted_document());
    let all = records(&bytes);
    assert!(all.len() > 40, "{} objects", all.len());
    for record in &all {
        for (mi, msg) in &record.messages {
            assert!(
                fields_ascending(&msg.encode()),
                "object {} (type {}) has out-of-order fields",
                record.id.0,
                mi.message_type
            );
        }
    }
}

fn reference_ids(message: &RawMessage, table: u32) -> BTreeSet<u64> {
    let mut ids = BTreeSet::new();
    if let Some(t) = message.get_submessage(table, 1).unwrap() {
        for entry_raw in t.get_all_bytes(1) {
            if let Ok(entry) = RawMessage::decode(entry_raw) {
                if let Some(object) = entry.get_submessage(2, 1).unwrap() {
                    ids.insert(object.get_varint(1).unwrap());
                }
            }
        }
    }
    ids
}

#[test]
fn message_info_lists_the_strong_references_of_each_object() {
    let all = records(&write(&formatted_document()));
    let known: BTreeSet<u64> = all.iter().map(|r| r.id.0).collect();
    for record in &all {
        for id in &record.messages[0].0.object_references {
            assert!(
                known.contains(&id.0),
                "object {} lists unknown {}",
                record.id.0,
                id.0
            );
        }
    }
    let by_type = |t| payload_of(&all, t);
    let (stylesheet_id, _) = by_type(401)[0];
    let (body_id, body) = by_type(2001)[0];
    let body_info = all.iter().find(|r| r.id.0 == body_id).unwrap();
    let listed: BTreeSet<u64> = body_info.messages[0]
        .0
        .object_references
        .iter()
        .map(|o| o.0)
        .collect();
    let mut owned = BTreeSet::new();
    for table in [5, 7, 8, 12] {
        owned.extend(reference_ids(body, table));
    }
    assert!(owned.len() >= 6, "{owned:?}");
    assert_eq!(
        listed, owned,
        "a storage owns its styles, not its stylesheet"
    );
    assert!(!listed.contains(&stylesheet_id));
    let (_, root) = by_type(10000)[0];
    let root_info = all
        .iter()
        .find(|r| r.primary_type() == Some(10000))
        .unwrap();
    assert!(
        root_info.messages[0]
            .0
            .object_references
            .iter()
            .any(|o| o.0 == body_id),
        "{root:?}"
    );
}

fn package_metadata(bytes: &[u8]) -> RawMessage {
    let all = records(bytes);
    payload_of(&all, 11006)[0].1.clone()
}

#[test]
fn package_metadata_names_every_component_and_declares_roots_in_the_short_form() {
    let bytes = write(&formatted_document());
    let all = records(&bytes);
    let meta = package_metadata(&bytes);
    for field in [5, 7, 8] {
        assert!(
            meta.get_bytes(field).is_some() || meta.get_varint(field).is_some(),
            "field {field}"
        );
    }
    let highest = meta.get_varint(1).unwrap();
    assert!(
        all.iter().all(|r| r.id.0 <= highest || r.id.0 == 2),
        "new identifiers must start above field 1"
    );
    let max_object = all
        .iter()
        .map(|r| r.id.0)
        .filter(|id| *id != 71)
        .max()
        .unwrap();
    assert!(highest >= max_object);

    let components: Vec<RawMessage> = meta
        .get_all_bytes(3)
        .into_iter()
        .map(|b| RawMessage::decode(b).unwrap())
        .collect();
    assert_eq!(components.len(), 3);
    let mut stylesheet = 0;
    for c in &components {
        for field in [1, 10, 12] {
            assert!(c.get_varint(field).is_some(), "component field {field}");
        }
        assert!(c.get_str(2).unwrap().is_some());
        if c.get_str(2).unwrap() == Some("DocumentStylesheet") {
            stylesheet = c.get_varint(1).unwrap();
        }
    }
    assert_ne!(stylesheet, 0);
    let document = components
        .iter()
        .find(|c| c.get_str(2).unwrap() == Some("Document"))
        .unwrap();
    let declared: Vec<RawMessage> = document
        .get_all_bytes(6)
        .into_iter()
        .map(|b| RawMessage::decode(b).unwrap())
        .collect();
    let root_form = declared
        .iter()
        .find(|d| d.get_varint(1) == Some(stylesheet) && d.get_varint(2).is_none());
    assert!(
        root_form.is_some(),
        "the stylesheet root is declared as `{{component}}`"
    );
    assert!(declared
        .iter()
        .any(|d| d.get_varint(1) == Some(stylesheet) && d.get_varint(2).is_some()));
    for d in &declared {
        assert_ne!(
            d.get_varint(2),
            Some(stylesheet),
            "a root is never declared the long way"
        );
        assert!(d.get_varint(1) != Some(1) && d.get_varint(1) != Some(71));
    }
}

#[test]
fn colors_carry_every_field_and_variations_carry_no_name() {
    let all = records(&write(&formatted_document()));
    let mut colors = 0;
    let mut variations = 0;
    for ty in [2021u32, 2022, 2024] {
        for (id, message) in payload_of(&all, ty) {
            let header = message.get_submessage(1, 1).unwrap().unwrap();
            if header.get_varint(4) == Some(1) {
                variations += 1;
                assert!(
                    header.get_str(1).unwrap().is_none() && header.get_str(2).unwrap().is_none(),
                    "variation {id} is named"
                );
                assert!(
                    header.get_submessage(3, 1).unwrap().is_some(),
                    "variation {id} has no parent"
                );
            } else {
                assert!(
                    header.get_str(1).unwrap().is_some() && header.get_str(2).unwrap().is_some(),
                    "style {id} is unnamed"
                );
            }
            // A column style's field 11.7 is a reference, not a colour.
            if let (true, Some(bag)) = (ty != 2024, message.get_submessage(11, 1).unwrap()) {
                if let Some(color) = bag.get_submessage(7, 1).unwrap() {
                    colors += 1;
                    for field in [1, 3, 4, 5, 6, 12] {
                        assert!(
                            color.fields.iter().any(|f| f.field_number == field),
                            "color of {id} lacks field {field}"
                        );
                    }
                }
            }
        }
    }
    assert!(
        colors >= 3 && variations >= 6,
        "{colors} colors, {variations} variations"
    );
}

#[test]
fn identity_is_new_for_every_package() {
    let source = formatted_document();
    let (a, b) = (write(&source), write(&source));
    let ids = (
        entry(&a, "Metadata/DocumentIdentifier"),
        entry(&b, "Metadata/DocumentIdentifier"),
    );
    assert_eq!(ids.0.len(), 36);
    assert_ne!(ids.0, ids.1);
    let plist = entry(&a, "Metadata/Properties.plist");
    assert!(plist.starts_with(b"bplist00"));
    assert!(plist.windows(36).any(|w| w == ids.0.as_slice()));
}

// -- limits, flat model, loss counts ---------------------------------------------------------

#[test]
fn more_paragraphs_than_the_reader_accepts_are_refused() {
    let blocks = (0..200_001)
        .map(|_| RichBlock::Paragraph(Box::new(para(vec![run("x")]))))
        .collect();
    let result = UniversalFormatConverter::encode_rich(&doc(blocks), DocumentFormat::Pages, None);
    assert!(
        matches!(result, Err(ConsorsOfficeError::ResourceBudgetExceeded(_))),
        "{result:?}"
    );
}

#[test]
fn a_flat_model_is_refused_and_a_document_converts() {
    let model = UniversalDocumentModel {
        title: "t".into(),
        paragraphs: vec!["a".into()],
        ..UniversalDocumentModel::default()
    };
    assert!(UniversalFormatConverter::encode(&model, DocumentFormat::Pages).is_err());
    let docx =
        UniversalFormatConverter::encode_rich(&formatted_document(), DocumentFormat::Docx, None)
            .unwrap();
    let pages =
        UniversalFormatConverter::convert(&docx, Some("docx"), DocumentFormat::Pages).unwrap();
    let (back, _) = read_back(&pages);
    assert!(back
        .blocks
        .iter()
        .any(|b| matches!(b, RichBlock::Paragraph(p) if p.plain_text() == "가운데")));
}

#[test]
fn what_cannot_be_written_is_counted_for_the_warning() {
    let supported = doc(vec![
        RichBlock::Paragraph(Box::new(para(vec![run("본문")]))),
        RichBlock::Table(RichTable::from(vec![vec!["a".to_string()]])),
        RichBlock::Paragraph(Box::new(RichParagraph {
            list: Some(RichListKind::Bullet),
            left_indent_twips: Some(720),
            ..para(vec![RichRun {
                strike: true,
                font: Some("Arial".into()),
                link: Some("https://example.org/docs".into()),
                ..run("서식")
            }])
        })),
    ]);
    assert_eq!(pages_write_loss(&supported), PagesWriteLoss::default());

    let toc_para = RichParagraph {
        toc: Some(RichToc::Title),
        page_break_before: true,
        ..para(vec![RichRun {
            link: Some("#_Toc1".into()),
            ..run("목차 제목")
        }])
    };
    let mut source = doc(vec![
        RichBlock::Paragraph(Box::new(toc_para)),
        RichBlock::Table(RichTable::from(Vec::<Vec<String>>::new())),
    ]);
    source.page_frame.binding = RichBinding {
        kind: RichBindingKind::Top,
        gutter: 200,
    };
    source.page_frame.header = vec![para(vec![RichRun {
        field: Some(RichField::FileName),
        ..RichRun::default()
    }])];
    let loss = pages_write_loss(&source);
    assert_eq!(
        loss.elements, 2,
        "one TOC paragraph and one empty 0x0 table"
    );
    assert_eq!(
        loss.formats, 4,
        "page_break_before, #_Toc1 link, top binding+gutter, and FileName field"
    );
    assert_eq!(
        loss.warnings(),
        vec![
            "Pages 저장에서 빠진 요소 2개".to_string(),
            "Pages 저장에서 빠진 서식 4곳".to_string(),
        ]
    );
    assert_eq!(
        pages_write_loss(&formatted_document()),
        PagesWriteLoss::default()
    );
}

/// Extended QA sample covering every PD-246 feature the manual app check asks for: table with
/// a merge and a cell link, inline PNG picture, three-level ordered list, external link,
/// two-column paragraph, three-zone header and page-number footer with duplex facing pages.
fn extended_sample_document() -> RichDocument {
    let mut table = RichTable::new(vec![
        vec!["머리1".to_string(), "".to_string()],
        vec!["셀 값".to_string(), "셀 링크".to_string()],
    ]);
    table.merges.push(consorsoffice_formats::CellMerge {
        row: 0,
        col: 0,
        row_span: 1,
        col_span: 2,
    });
    table.links.push(consorsoffice_formats::TableCellLink {
        row: 1,
        col: 1,
        start: 0,
        end: "셀 링크".len() as u32,
        url: "https://example.org".to_string(),
    });
    let mut picture = RichImage::new(make_png(96, 48, 2, 3), "확장 쓰기 확인 그림").unwrap();
    picture.set_display_emu(120 * 12_700, 60 * 12_700).unwrap();
    let mut extended_doc = doc(vec![
        RichBlock::Paragraph(Box::new(RichParagraph {
            heading_level: 1,
            ..para(vec![run("확장 서식 확인 문서")])
        })),
        RichBlock::Paragraph(Box::new(RichParagraph {
            list: Some(RichListKind::Ordered),
            list_level: 0,
            ..para(vec![run("다단계 번호 목록 1단계")])
        })),
        RichBlock::Paragraph(Box::new(RichParagraph {
            list: Some(RichListKind::Ordered),
            list_level: 1,
            list_number: Some(RichListNumber {
                format: RichNumberFormat::LowerLatin,
                enclosure: RichNumberEnclosure::Parentheses,
            }),
            ..para(vec![
                run("다단계 번호 목록 2단계 "),
                RichRun {
                    link: Some("https://example.com".to_string()),
                    ..run("외부 링크")
                },
            ])
        })),
        RichBlock::Paragraph(Box::new(RichParagraph {
            list: Some(RichListKind::Ordered),
            list_level: 2,
            list_number: Some(RichListNumber {
                format: RichNumberFormat::HangulSyllable,
                enclosure: RichNumberEnclosure::Dot,
            }),
            ..para(vec![run("가나다 3단계")])
        })),
        RichBlock::Image(picture),
        RichBlock::Paragraph(Box::new(RichParagraph {
            list: Some(RichListKind::Bullet),
            list_level: 0,
            columns: Some(RichColumns {
                count: 2,
                equal: true,
                gap_twips: 360,
            }),
            ..para(vec![run(
                "글머리 기호 2단 문단입니다. 두 단 사이의 간격과 흐름을 확인하는 긴 문장입니다.",
            )])
        })),
        RichBlock::Table(table),
    ]);
    extended_doc.page_frame = RichPageFrame {
        binding: RichBinding {
            kind: RichBindingKind::Duplex,
            gutter: 0,
        },
        header: vec![
            RichParagraph {
                alignment: Some(RichAlignment::Left),
                ..para(vec![run("왼쪽 머리글")])
            },
            RichParagraph {
                alignment: Some(RichAlignment::Center),
                ..para(vec![run("가운데 머리글")])
            },
            RichParagraph {
                alignment: Some(RichAlignment::Right),
                ..para(vec![run("오른쪽 머리글")])
            },
        ],
        footer: vec![RichParagraph {
            alignment: Some(RichAlignment::Right),
            ..para(vec![RichRun {
                field: Some(RichField::PageNumber),
                ..RichRun::default()
            }])
        }],
        ..RichPageFrame::default()
    };
    extended_doc
}

#[test]
fn extended_qa_sample_writes_every_feature_and_roundtrips_through_our_reader() {
    let source = extended_sample_document();
    assert_eq!(pages_write_loss(&source), PagesWriteLoss::default());

    let bytes = write(&source);
    let entries = local_entries(&bytes);
    let names: BTreeSet<&str> = entries.iter().map(|(name, _)| name.as_str()).collect();
    for part in [
        "Index/Document.iwa",
        "Index/DocumentMetadata.iwa",
        "Index/DocumentStylesheet.iwa",
        "Index/Metadata.iwa",
        "Metadata/Properties.plist",
        "Metadata/DocumentIdentifier",
        "Data/image-1.png",
    ] {
        assert!(names.contains(part), "missing {part}: {names:?}");
    }
    assert!(
        entries.iter().all(|(_, method)| *method == 0),
        "every package entry is STORED: {entries:?}"
    );
    assert_eq!(
        entry(&bytes, "Data/image-1.png"),
        make_png(96, 48, 2, 3),
        "inline PNG bytes are stored verbatim"
    );

    let all = records(&bytes);
    for (type_id, minimum, label) in [
        (3005u32, 1usize, "TSD.ImageArchive"),
        (6000, 1, "TST.TableInfoArchive"),
        (6001, 1, "TST.TableModelArchive"),
        (6002, 1, "TST.Tile"),
        (6007, 1, "TST.MergeRegionMap"),
        (6218, 1, "TST.RichTextPayloadArchive"),
        (2023, 1, "TSWP.ListStyleArchive"),
        (2024, 1, "TSWP.ColumnStyleArchive"),
        (2032, 2, "TSWP.HyperlinkFieldArchive"),
        (10011, 1, "TP.SectionArchive"),
        (10143, 1, "TP.HeaderFooterList"),
        (2043, 1, "TSWP.NumberAttachmentArchive"),
    ] {
        let found = payload_of(&all, type_id).len();
        assert!(
            found >= minimum,
            "{label} ({type_id}) count {found} < {minimum}"
        );
    }
    let known: BTreeSet<u64> = all.iter().map(|r| r.id.0).collect();
    for record in &all {
        for id in &record.messages[0].0.object_references {
            assert!(
                known.contains(&id.0),
                "object {} lists unknown {}",
                record.id.0,
                id.0
            );
        }
        for (mi, msg) in &record.messages {
            assert!(
                fields_ascending(&msg.encode()),
                "object {} (type {}) has out-of-order fields",
                record.id.0,
                mi.message_type
            );
        }
    }

    let (back, warnings) = read_back(&bytes);
    assert!(
        !warnings.iter().any(|w| w.starts_with("가져오지 않은 요소")),
        "{warnings:?}"
    );
    let body: Vec<&RichBlock> = back.body_blocks().collect();
    assert_eq!(body.len(), 7, "{body:?}");

    let RichBlock::Paragraph(heading) = body[0] else {
        panic!("heading block");
    };
    assert_eq!(heading.heading_level, 1);
    assert_eq!(heading.plain_text(), "확장 서식 확인 문서");

    let RichBlock::Paragraph(level0) = body[1] else {
        panic!("level 0 list block");
    };
    assert_eq!(
        (level0.list, level0.list_level),
        (Some(RichListKind::Ordered), 0)
    );

    let RichBlock::Paragraph(level1) = body[2] else {
        panic!("level 1 list block");
    };
    assert_eq!(
        (level1.list, level1.list_level, level1.list_number),
        (
            Some(RichListKind::Ordered),
            1,
            Some(RichListNumber {
                format: RichNumberFormat::LowerLatin,
                enclosure: RichNumberEnclosure::Parentheses,
            })
        )
    );
    assert_eq!(
        level1.runs.iter().find_map(|r| r.link.as_deref()),
        Some("https://example.com")
    );

    let RichBlock::Paragraph(level2) = body[3] else {
        panic!("level 2 list block");
    };
    assert_eq!(
        (level2.list, level2.list_level, level2.list_number),
        (
            Some(RichListKind::Ordered),
            2,
            Some(RichListNumber {
                format: RichNumberFormat::HangulSyllable,
                enclosure: RichNumberEnclosure::Dot,
            })
        )
    );

    let RichBlock::Image(image) = body[4] else {
        panic!("image block");
    };
    assert_eq!(image.bytes(), make_png(96, 48, 2, 3).as_slice());
    assert_eq!(image.alt(), "확장 쓰기 확인 그림");
    assert_eq!(image.display_emu(), (120 * 12_700, 60 * 12_700));

    let RichBlock::Paragraph(columns) = body[5] else {
        panic!("two-column block");
    };
    assert_eq!(
        (columns.list, columns.list_level),
        (Some(RichListKind::Bullet), 0)
    );
    assert_eq!(
        columns.columns,
        Some(RichColumns {
            count: 2,
            equal: true,
            gap_twips: 360,
        })
    );

    let RichBlock::Table(table) = body[6] else {
        panic!("table block");
    };
    assert_eq!(table.rows[0], vec!["머리1", ""]);
    assert_eq!(table.rows[1], vec!["셀 값", "셀 링크"]);
    assert_eq!(table.merges.len(), 1);
    assert_eq!((table.merges[0].row, table.merges[0].col), (0, 0));
    assert_eq!((table.merges[0].row_span, table.merges[0].col_span), (1, 2));
    assert_eq!(table.links.len(), 1);
    assert_eq!(
        (
            table.links[0].row,
            table.links[0].col,
            table.links[0].url.as_str()
        ),
        (1, 1, "https://example.org")
    );

    let frame = &back.page_frame;
    assert_eq!(frame.binding.kind, RichBindingKind::Duplex);
    assert_eq!(frame.margins, Some(RichPageMargins::PAGES_DEFAULT));
    assert_eq!(frame.header.len(), 3);
    assert_eq!(
        frame
            .header
            .iter()
            .map(|p| (p.alignment, p.plain_text()))
            .collect::<Vec<_>>(),
        vec![
            (Some(RichAlignment::Left), "왼쪽 머리글".to_string()),
            (Some(RichAlignment::Center), "가운데 머리글".to_string()),
            (Some(RichAlignment::Right), "오른쪽 머리글".to_string()),
        ]
    );
    assert_eq!(frame.footer.len(), 1);
    assert!(frame.footer[0]
        .runs
        .iter()
        .any(|r| r.field == Some(RichField::PageNumber)));
}

/// QA samples for opening in the app (it cannot be done by the tests):
/// `CONSORSOFFICE_PAGES_WRITE_SAMPLES=<dir> cargo test -p consorsoffice-formats --test pages_write -- --ignored`.
#[test]
#[ignore = "writes sample files for a manual check in the app"]
fn write_qa_samples() {
    let dir = std::env::var("CONSORSOFFICE_PAGES_WRITE_SAMPLES").expect("set the sample directory");
    let look = |text: &str, f: fn(&mut RichRun)| {
        let mut r = run(text);
        f(&mut r);
        r
    };
    let formats = doc(vec![
        RichBlock::Paragraph(Box::new(RichParagraph {
            heading_level: 1,
            ..para(vec![run("서식 시험")])
        })),
        RichBlock::Paragraph(Box::new(para(vec![
            look("굵게 ", |r| r.bold = true),
            look("기울임 ", |r| r.italic = true),
            look("밑줄 ", |r| r.underline = true),
            look("굵은 기울임 밑줄 ", |r| {
                r.bold = true;
                r.italic = true;
                r.underline = true;
            }),
            look("20pt ", |r| r.size_half_pt = Some(40)),
            look("빨강 ", |r| r.color = Some("D32F2F".into())),
            look("파랑 14pt 굵게", |r| {
                r.color = Some("1565C0".into());
                r.size_half_pt = Some(28);
                r.bold = true;
            }),
        ]))),
        RichBlock::Paragraph(Box::new(para(vec![
            run("이모지 😀😀 뒤의 "),
            look("굵은 글자", |r| r.bold = true),
            run(" 그리고 일반 글자."),
        ]))),
    ]);
    let long = doc((0..1_200)
        .map(|i| {
            RichBlock::Paragraph(Box::new(para(vec![
                look(&format!("{}. ", i + 1), |r| r.bold = true),
                run("긴 문서의 문단입니다. 여러 개의 압축 블록으로 나뉘어 저장되는지 확인합니다. "),
                run("The quick brown fox jumps over the lazy dog."),
            ])))
        })
        .collect());
    for (name, d) in [
        ("pages-write-1-basic.pages", formatted_document()),
        ("pages-write-2-formats.pages", formats),
        ("pages-write-3-long.pages", long),
        ("pages-write-4-extended.pages", extended_sample_document()),
    ] {
        std::fs::write(format!("{dir}/{name}"), write(&d)).unwrap();
    }
}

#[test]
fn charts_footnotes_endnotes_and_comments_roundtrip_with_honest_loss() {
    use consorsoffice_formats::{
        ChartKind, ChartLegendPos, RichComment, RichDocChart, RichDocChartSeries,
        RichDocChartValue, RichNote, RichNoteKind,
    };

    let chart = RichDocChart {
        kind: ChartKind::Column,
        title: "분기 매출".to_string(),
        legend: ChartLegendPos::Bottom,
        categories: vec!["1분기".to_string(), "2분기".to_string()],
        series: vec![RichDocChartSeries {
            name: "실적".to_string(),
            values: vec![
                RichDocChartValue::new(120.5).unwrap(),
                RichDocChartValue::new(185.0).unwrap(),
            ],
        }],
        width_emu: 4_572_000,
        height_emu: 2_743_200,
        alt: Some("분기 매출 막대 차트".to_string()),
    };
    let mut footnote_doc = doc(vec![
        RichBlock::Paragraph(Box::new(para(vec![
            RichRun {
                text: "본문 항목".to_string(),
                comment_id: Some(1),
                ..RichRun::default()
            },
            RichRun {
                note_ref: Some((RichNoteKind::Footnote, 1)),
                ..RichRun::default()
            },
        ]))),
        RichBlock::Chart(Box::new(chart.clone())),
    ]);
    footnote_doc.notes.push(RichNote {
        id: 1,
        kind: RichNoteKind::Footnote,
        text: "참고 각주 설명".to_string(),
    });
    footnote_doc.comments.push(RichComment {
        id: 1,
        author: "작성자".to_string(),
        date: "2026-12-20T09:00:00Z".to_string(),
        text: "수치 확인 필요".to_string(),
    });
    footnote_doc.comments.push(RichComment {
        id: 2,
        author: "검토자".to_string(),
        date: "2026-12-20T09:05:00Z".to_string(),
        text: "비고정 댓글".to_string(),
    });

    assert_eq!(pages_write_loss(&footnote_doc), PagesWriteLoss::default());
    let bytes = write(&footnote_doc);
    let (back, _) = read_back(&bytes);
    let joined: String = back
        .blocks
        .iter()
        .map(|b| match b {
            RichBlock::Paragraph(p) => p.plain_text(),
            RichBlock::Table(t) => t
                .rows
                .iter()
                .map(|r| r.join("|"))
                .collect::<Vec<_>>()
                .join("\n"),
            _ => String::new(),
        })
        .collect::<Vec<_>>()
        .join("\n");
    assert!(joined.contains("차트: 분기 매출 (세로 막대형)"), "{joined}");
    assert!(joined.contains("1분기|120.5"), "{joined}");
    assert!(joined.contains("2분기|185"), "{joined}");
    assert!(joined.contains("각주"), "{joined}");
    assert!(joined.contains("참고 각주 설명"), "{joined}");
    assert!(joined.contains("댓글"), "{joined}");
    assert!(joined.contains("수치 확인 필요"), "{joined}");
    assert!(joined.contains("비고정 댓글"), "{joined}");

    // Pure endnote document sets NOTE_KIND = 1 and reads back under "미주" with zero loss.
    let mut endnote_doc = doc(vec![RichBlock::Paragraph(Box::new(para(vec![
        run("미주 본문"),
        RichRun {
            note_ref: Some((RichNoteKind::Endnote, 1)),
            ..RichRun::default()
        },
    ])))]);
    endnote_doc.notes.push(RichNote {
        id: 1,
        kind: RichNoteKind::Endnote,
        text: "단독 미주 참고".to_string(),
    });
    assert_eq!(pages_write_loss(&endnote_doc), PagesWriteLoss::default());
    let (endnote_back, _) = read_back(&write(&endnote_doc));
    let endnote_text: String = endnote_back
        .blocks
        .iter()
        .filter_map(|b| match b {
            RichBlock::Paragraph(p) => Some(p.plain_text()),
            _ => None,
        })
        .collect::<Vec<_>>()
        .join("\n");
    assert!(endnote_text.contains("미주"), "{endnote_text}");
    assert!(endnote_text.contains("단독 미주 참고"), "{endnote_text}");

    // Mixed footnotes + endnotes honestly report the converted endnote count as format loss.
    let mut mixed_doc = footnote_doc.clone();
    mixed_doc
        .blocks
        .push(RichBlock::Paragraph(Box::new(para(vec![
            run("혼합 문단"),
            RichRun {
                note_ref: Some((RichNoteKind::Endnote, 2)),
                ..RichRun::default()
            },
        ]))));
    mixed_doc.notes.push(RichNote {
        id: 2,
        kind: RichNoteKind::Endnote,
        text: "혼합 미주".to_string(),
    });
    assert_eq!(
        pages_write_loss(&mixed_doc),
        PagesWriteLoss {
            elements: 0,
            formats: 1
        }
    );
    let (mixed_back, _) = read_back(&write(&mixed_doc));
    let mixed_text: String = mixed_back
        .blocks
        .iter()
        .filter_map(|b| match b {
            RichBlock::Paragraph(p) => Some(p.plain_text()),
            _ => None,
        })
        .collect::<Vec<_>>()
        .join("\n");
    assert!(mixed_text.contains("참고 각주 설명"), "{mixed_text}");
    assert!(mixed_text.contains("혼합 미주"), "{mixed_text}");

    // Unreferenced notes, duplicate note_refs, and multiline comments never fail verify_written.
    let mut edge_doc = doc(vec![
        RichBlock::Paragraph(Box::new(para(vec![
            run("첫 참조"),
            RichRun {
                note_ref: Some((RichNoteKind::Footnote, 1)),
                ..RichRun::default()
            },
        ]))),
        RichBlock::Paragraph(Box::new(para(vec![
            run("중복 참조"),
            RichRun {
                note_ref: Some((RichNoteKind::Footnote, 1)),
                ..RichRun::default()
            },
        ]))),
    ]);
    edge_doc.notes.push(RichNote {
        id: 1,
        kind: RichNoteKind::Footnote,
        text: "공유 각주".to_string(),
    });
    edge_doc.notes.push(RichNote {
        id: 99,
        kind: RichNoteKind::Endnote,
        text: "미참조 미주".to_string(),
    });
    edge_doc.comments.push(RichComment {
        id: 10,
        author: "작성자".to_string(),
        date: String::new(),
        text: "첫 줄\n둘째 줄".to_string(),
    });
    assert_eq!(
        pages_write_loss(&edge_doc),
        PagesWriteLoss {
            elements: 1,
            formats: 0
        }
    );
    let (edge_back, _) = read_back(&write(&edge_doc));
    let edge_text: String = edge_back
        .blocks
        .iter()
        .filter_map(|b| match b {
            RichBlock::Paragraph(p) => Some(p.plain_text()),
            _ => None,
        })
        .collect::<Vec<_>>()
        .join("\n");
    assert!(edge_text.contains("1 공유 각주"), "{edge_text}");
    assert!(edge_text.contains("2 공유 각주"), "{edge_text}");
    assert!(!edge_text.contains("미참조 미주"), "{edge_text}");
    assert!(edge_text.contains("첫 줄 둘째 줄"), "{edge_text}");

    // Invalid chart (no categories/series) falls back to title text and counts 1 lost element.
    let mut invalid_chart = chart;
    invalid_chart.categories.clear();
    let invalid_doc = doc(vec![RichBlock::Chart(Box::new(invalid_chart))]);
    assert_eq!(
        pages_write_loss(&invalid_doc),
        PagesWriteLoss {
            elements: 1,
            formats: 0
        }
    );
    let _ = write(&invalid_doc);
}

#[test]
fn pages_note_settings_roundtrip_and_page_start_loss_and_docx_roundtrip() {
    use consorsoffice_formats::{
        doc_save_loss, RichNote, RichNoteKind, RichPagesNoteFormat, RichPagesNoteKind,
        RichPagesNoteNumbering, RichPagesNotes,
    };

    // 1. Footnote document with Roman numerals + section restart roundtrips settings & labels.
    let mut roman_doc = doc(vec![RichBlock::Paragraph(Box::new(para(vec![
        run("본문 첫째"),
        RichRun {
            note_ref: Some((RichNoteKind::Footnote, 1)),
            ..RichRun::default()
        },
        run(" 둘째"),
        RichRun {
            note_ref: Some((RichNoteKind::Footnote, 2)),
            ..RichRun::default()
        },
    ])))]);
    roman_doc.notes.push(RichNote {
        id: 1,
        kind: RichNoteKind::Footnote,
        text: "로마 첫 각주".to_string(),
    });
    roman_doc.notes.push(RichNote {
        id: 2,
        kind: RichNoteKind::Footnote,
        text: "로마 둘째 각주".to_string(),
    });
    let roman_settings = RichPagesNotes {
        kind: RichPagesNoteKind::Footnote,
        format: RichPagesNoteFormat::Roman,
        numbering: RichPagesNoteNumbering::Section,
    };
    roman_doc.page_frame.pages_notes = Some(roman_settings);
    assert_eq!(pages_write_loss(&roman_doc), PagesWriteLoss::default());
    let (roman_back, _) = read_back(&write(&roman_doc));
    assert_eq!(roman_back.page_frame.pages_notes, Some(roman_settings));
    let roman_text: String = roman_back
        .blocks
        .iter()
        .filter_map(|b| match b {
            RichBlock::Paragraph(p) => Some(p.plain_text()),
            _ => None,
        })
        .collect::<Vec<_>>()
        .join("\n");
    assert!(roman_text.contains("i 로마 첫 각주"), "{roman_text}");
    assert!(roman_text.contains("ii 로마 둘째 각주"), "{roman_text}");

    // 2. Section endnotes + symbolic format + per-page restart roundtrips even on note-bearing doc.
    let mut sym_doc = doc(vec![RichBlock::Paragraph(Box::new(para(vec![
        run("기호 본문"),
        RichRun {
            note_ref: Some((RichNoteKind::Endnote, 1)),
            ..RichRun::default()
        },
        run(" 다음"),
        RichRun {
            note_ref: Some((RichNoteKind::Endnote, 2)),
            ..RichRun::default()
        },
    ])))]);
    sym_doc.notes.push(RichNote {
        id: 1,
        kind: RichNoteKind::Endnote,
        text: "별표 미주".to_string(),
    });
    sym_doc.notes.push(RichNote {
        id: 2,
        kind: RichNoteKind::Endnote,
        text: "칼표 미주".to_string(),
    });
    let sym_settings = RichPagesNotes {
        kind: RichPagesNoteKind::SectionEndnote,
        format: RichPagesNoteFormat::Symbol,
        numbering: RichPagesNoteNumbering::Page,
    };
    sym_doc.page_frame.pages_notes = Some(sym_settings);
    assert_eq!(pages_write_loss(&sym_doc), PagesWriteLoss::default());
    let (sym_back, _) = read_back(&write(&sym_doc));
    assert_eq!(sym_back.page_frame.pages_notes, Some(sym_settings));
    let sym_text: String = sym_back
        .blocks
        .iter()
        .filter_map(|b| match b {
            RichBlock::Paragraph(p) => Some(p.plain_text()),
            _ => None,
        })
        .collect::<Vec<_>>()
        .join("\n");
    assert!(sym_text.contains("미주"), "{sym_text}");
    assert!(sym_text.contains("* 별표 미주"), "{sym_text}");
    assert!(sym_text.contains("† 칼표 미주"), "{sym_text}");

    // 3. Note settings persist in TP.SettingsArchive even before any note is inserted.
    let mut meta_only = doc(vec![RichBlock::Paragraph(Box::new(para(vec![run(
        "각주 없는 문서",
    )])))]);
    meta_only.page_frame.pages_notes = Some(sym_settings);
    let (meta_back, _) = read_back(&write(&meta_only));
    assert_eq!(meta_back.page_frame.pages_notes, Some(sym_settings));

    // 4. `page_start` is honestly reported in `pages_write_loss` (TP.SectionArchive field unconfirmed)
    //    and roundtrips natively through DOCX `w:pgNumType/@w:start` with zero loss.
    let mut start_doc = doc(vec![RichBlock::Paragraph(Box::new(para(vec![run(
        "시작 번호 문서",
    )])))]);
    start_doc.page_frame.page_start = Some(5);
    assert_eq!(
        pages_write_loss(&start_doc),
        PagesWriteLoss {
            elements: 0,
            formats: 1
        }
    );
    assert_eq!(
        doc_save_loss(&start_doc, DocumentFormat::Pages).word_features,
        0
    );
    assert_eq!(
        doc_save_loss(&start_doc, DocumentFormat::Docx).word_features,
        0
    );
    assert_eq!(
        doc_save_loss(&start_doc, DocumentFormat::Odt).word_features,
        1
    );
    let docx_bytes =
        UniversalFormatConverter::encode_rich(&start_doc, DocumentFormat::Docx, None).unwrap();
    let DecodedContent::Document(docx_back) =
        UniversalFormatConverter::decode_rich(&docx_bytes, Some("start.docx"))
            .unwrap()
            .content
    else {
        panic!("expected DOCX document");
    };
    assert_eq!(docx_back.page_frame.page_start, Some(5));
}

#[test]
fn per_page_notes_collision_mixed_loss_and_section1_page_start_edge_cases() {
    use consorsoffice_formats::{
        doc_save_loss, RichNote, RichNoteKind, RichPagesNoteFormat, RichPagesNoteKind,
        RichPagesNoteNumbering, RichPagesNotes, ZipArchiveCodec, ZipSecurityPolicy,
    };

    // 1. Multi-page document with `numbering = Page` and Roman format where restarted label `"i"`
    //    precedes `"version"` (forming `"iversion"` which collides with label `"iv"`).
    let mut blocks = Vec::new();
    let mut notes = Vec::new();
    for idx in 1..=3u32 {
        blocks.push(RichBlock::Paragraph(Box::new(para(vec![
            run(&format!("첫 페이지 항목 {idx}")),
            RichRun {
                note_ref: Some((RichNoteKind::Footnote, idx)),
                ..RichRun::default()
            },
        ]))));
        notes.push(RichNote {
            id: idx,
            kind: RichNoteKind::Footnote,
            text: format!("각주 {idx}"),
        });
    }
    for idx in 0..65usize {
        blocks.push(RichBlock::Paragraph(Box::new(para(vec![run(&format!(
            "긴 본문 채움 문단 {idx}"
        ))]))));
    }
    // Page 2 paragraph: restarted note #4 (`i`) right before `"version"` -> `"alphaiversion"`.
    blocks.push(RichBlock::Paragraph(Box::new(para(vec![
        run("alpha"),
        RichRun {
            note_ref: Some((RichNoteKind::Footnote, 4)),
            ..RichRun::default()
        },
        run("version"),
    ]))));
    notes.push(RichNote {
        id: 4,
        kind: RichNoteKind::Footnote,
        text: "둘째 페이지 첫 각주".to_string(),
    });
    let mut roman_per_page = doc(blocks);
    roman_per_page.notes = notes;
    roman_per_page.page_frame.pages_notes = Some(RichPagesNotes {
        kind: RichPagesNoteKind::Footnote,
        format: RichPagesNoteFormat::Roman,
        numbering: RichPagesNoteNumbering::Page,
    });
    let (roman_back, _) = read_back(&write(&roman_per_page));
    let roman_paras: Vec<String> = roman_back
        .blocks
        .iter()
        .filter_map(|b| match b {
            RichBlock::Paragraph(p) => Some(p.plain_text()),
            _ => None,
        })
        .collect();
    assert!(
        roman_paras.iter().any(|p| p == "alphaiversion"),
        "restarted page-2 Roman note before 'version' must roundtrip cleanly: {roman_paras:?}"
    );
    assert!(
        roman_paras.iter().any(|p| p == "i 둘째 페이지 첫 각주"),
        "page-2 note appendix must restart at i: {roman_paras:?}"
    );

    // 2. Multi-page document with `numbering = Page` and Decimal format where 10th note restarts to
    //    `"1"` right before `"0원"` (`"가격10원"` vs expected `"가격100원"`).
    let mut dec_blocks = Vec::new();
    let mut dec_notes = Vec::new();
    for idx in 1..=9u32 {
        dec_blocks.push(RichBlock::Paragraph(Box::new(para(vec![
            run(&format!("선행 각주 {idx}")),
            RichRun {
                note_ref: Some((RichNoteKind::Footnote, idx)),
                ..RichRun::default()
            },
        ]))));
        dec_notes.push(RichNote {
            id: idx,
            kind: RichNoteKind::Footnote,
            text: format!("설명 {idx}"),
        });
    }
    for idx in 0..65usize {
        dec_blocks.push(RichBlock::Paragraph(Box::new(para(vec![run(&format!(
            "페이지 넘김용 본문 줄 {idx}"
        ))]))));
    }
    dec_blocks.push(RichBlock::Paragraph(Box::new(para(vec![
        run("가격"),
        RichRun {
            note_ref: Some((RichNoteKind::Footnote, 10)),
            ..RichRun::default()
        },
        run("0원"),
    ]))));
    dec_notes.push(RichNote {
        id: 10,
        kind: RichNoteKind::Footnote,
        text: "둘째 페이지 열 번째 각주".to_string(),
    });
    let mut dec_per_page = doc(dec_blocks);
    dec_per_page.notes = dec_notes;
    dec_per_page.page_frame.pages_notes = Some(RichPagesNotes {
        kind: RichPagesNoteKind::Footnote,
        format: RichPagesNoteFormat::Decimal,
        numbering: RichPagesNoteNumbering::Page,
    });
    let (dec_back, _) = read_back(&write(&dec_per_page));
    assert!(dec_back.blocks.iter().any(|b| matches!(
        b,
        RichBlock::Paragraph(p) if p.plain_text() == "가격10원"
    )));

    // 3. Mixed footnotes + endnotes with explicit `pages_notes.kind = Endnote` converts the
    //    footnotes (3), not the endnote (1), so `pages_write_loss` must report 3.
    let mut mixed_endnote = doc(vec![RichBlock::Paragraph(Box::new(para(vec![
        RichRun {
            note_ref: Some((RichNoteKind::Footnote, 1)),
            ..RichRun::default()
        },
        RichRun {
            note_ref: Some((RichNoteKind::Footnote, 2)),
            ..RichRun::default()
        },
        RichRun {
            note_ref: Some((RichNoteKind::Footnote, 3)),
            ..RichRun::default()
        },
        RichRun {
            note_ref: Some((RichNoteKind::Endnote, 1)),
            ..RichRun::default()
        },
    ])))]);
    for id in 1..=3 {
        mixed_endnote.notes.push(RichNote {
            id,
            kind: RichNoteKind::Footnote,
            text: format!("각주 {id}"),
        });
    }
    mixed_endnote.notes.push(RichNote {
        id: 1,
        kind: RichNoteKind::Endnote,
        text: "미주 1".to_string(),
    });
    mixed_endnote.page_frame.pages_notes = Some(RichPagesNotes {
        kind: RichPagesNoteKind::Endnote,
        format: RichPagesNoteFormat::Decimal,
        numbering: RichPagesNoteNumbering::Continuous,
    });
    assert_eq!(
        pages_write_loss(&mixed_endnote),
        PagesWriteLoss {
            elements: 0,
            formats: 3
        }
    );

    // 4. `page_start = Some(1)` is the universal default for section 0 and must not report false loss.
    let mut default_start = doc(vec![RichBlock::Paragraph(Box::new(para(vec![run(
        "기본 시작",
    )])))]);
    default_start.page_frame.page_start = Some(1);
    assert_eq!(pages_write_loss(&default_start), PagesWriteLoss::default());
    assert_eq!(
        doc_save_loss(&default_start, DocumentFormat::Odt).word_features,
        0
    );

    // 5. Multi-section DOCX where section 0 has no `w:pgNumType` and section 1 has `w:start="10"`
    //    must NOT leak section 1's start number onto section 0's `page_frame.page_start`.
    let mut two_sec = doc(vec![
        RichBlock::Paragraph(Box::new(RichParagraph {
            runs: vec![run("표지 구역")],
            section_break: Some(consorsoffice_formats::RichSectionBreak::NextPage),
            ..RichParagraph::default()
        })),
        RichBlock::Paragraph(Box::new(para(vec![run("본문 구역")]))),
    ]);
    two_sec.page_frame.page_start = None;
    let base_docx =
        UniversalFormatConverter::encode_rich(&two_sec, DocumentFormat::Docx, None).unwrap();
    let mut entries: Vec<(String, Vec<u8>)> =
        ZipArchiveCodec::unpack(&base_docx, &ZipSecurityPolicy::default())
            .unwrap()
            .into_iter()
            .map(|e| (e.path, e.data))
            .collect();
    let doc_xml = entries
        .iter_mut()
        .find(|(p, _)| p == "word/document.xml")
        .unwrap();
    let xml = String::from_utf8(doc_xml.1.clone()).unwrap();
    let replaced = xml.replacen(
        "</w:sectPr></w:body>",
        "<w:pgNumType w:start=\"10\"/></w:sectPr></w:body>",
        1,
    );
    assert_ne!(
        xml, replaced,
        "expected final section sectPr in document.xml"
    );
    doc_xml.1 = replaced.into_bytes();
    let patched_docx = ZipArchiveCodec::pack(&entries).unwrap();
    let DecodedContent::Document(decoded_two_sec) =
        UniversalFormatConverter::decode_rich(&patched_docx, Some("two-sec.docx"))
            .unwrap()
            .content
    else {
        panic!("expected DOCX document");
    };
    assert_eq!(
        decoded_two_sec.page_frame.page_start, None,
        "section 1's w:pgNumType/@w:start must not overwrite section 0's page_start"
    );
}
