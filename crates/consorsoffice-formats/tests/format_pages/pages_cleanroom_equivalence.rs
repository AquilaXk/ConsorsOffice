//! Cleanroom behavioral-equivalence and IWA protobuf wire-parity suite for the Pages codec:
//! real-fixture round-trips and full-feature writer wire type IDs, field numbers, and ownership
//! references.

use crate::pages_fixture;

use std::collections::{BTreeMap, BTreeSet};

use consorsoffice_formats::pages_engine::{
    decode_reference, inspect_iwa_stream, inspect_pages_package as load_package, ArchiveObject,
    RawMessage,
};
use consorsoffice_formats::{
    pages_write_loss, CellFill, CellMerge, ChartKind, ChartLegendPos, ConsorsOfficeError,
    DecodedContent, DocumentFormat, IeeeCrc32, PagesWriteLoss, RichAlignment, RichBinding,
    RichBindingKind, RichBlock, RichColumns, RichComment, RichDocChart, RichDocChartSeries,
    RichDocChartValue, RichDocument, RichField, RichImage, RichImageFormat, RichLineSpacing,
    RichListKind, RichListNumber, RichNote, RichNoteKind, RichNumberEnclosure, RichNumberFormat,
    RichPageFrame, RichPageMargins, RichPagesNoteFormat, RichPagesNoteKind, RichPagesNoteNumbering,
    RichPagesNotes, RichPaper, RichParagraph, RichRun, RichScript, RichTable, TableBorderEdge,
    TableBorderKind, TableCellBorders, TableCellLink, TableCellStyleEntry,
    UniversalFormatConverter, ZipArchiveCodec, ZipSecurityPolicy,
};
use pages_fixture::{
    cat, f_bytes, f_f32, f_ref, f_str, f_varint, iwa_frame, record, varint, DocBuilder,
};

fn f_f64(num: u32, v: f64) -> Vec<u8> {
    let mut out = Vec::new();
    varint((u64::from(num) << 3) | 1, &mut out);
    out.extend_from_slice(&v.to_le_bytes());
    out
}

fn minimal_png(width: u32, height: u32) -> Vec<u8> {
    let chunk = |kind: &[u8; 4], data: &[u8]| -> Vec<u8> {
        let mut c = Vec::with_capacity(12 + data.len());
        c.extend_from_slice(&(data.len() as u32).to_be_bytes());
        c.extend_from_slice(kind);
        c.extend_from_slice(data);
        let crc = IeeeCrc32::update(IeeeCrc32::checksum(kind), data);
        c.extend_from_slice(&crc.to_be_bytes());
        c
    };
    let mut ihdr = Vec::with_capacity(13);
    ihdr.extend_from_slice(&width.to_be_bytes());
    ihdr.extend_from_slice(&height.to_be_bytes());
    ihdr.extend_from_slice(&[8, 2, 0, 0, 0]);
    let idat = [
        0x78, 0x01, 0x01, 0x04, 0x00, 0xFB, 0xFF, 0x00, 0xFF, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00,
    ];
    let mut out = vec![0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A];
    out.extend_from_slice(&chunk(b"IHDR", &ihdr));
    out.extend_from_slice(&chunk(b"IDAT", &idat));
    out.extend_from_slice(&chunk(b"IEND", &[]));
    out
}

fn minimal_jpeg(width: u16, height: u16) -> Vec<u8> {
    let ([wh, wl], [hh, hl]) = (width.to_be_bytes(), height.to_be_bytes());
    vec![
        0xFF, 0xD8, 0xFF, 0xC0, 0x00, 0x0B, 0x08, hh, hl, wh, wl, 0x01, 0x01, 0x11, 0x00, 0xFF,
        0xDA, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3F, 0x00, 0x00, 0xFF, 0xD9,
    ]
}

fn decode_pages(bytes: &[u8], hint: &str) -> RichDocument {
    let decoded = UniversalFormatConverter::decode_rich(bytes, Some(hint))
        .unwrap_or_else(|e| panic!("decode {hint} failed: {e:?}"));
    assert_eq!(decoded.format, DocumentFormat::Pages);
    let DecodedContent::Document(doc) = decoded.content else {
        panic!("expected document for {hint}");
    };
    doc
}

fn encode_pages(doc: &RichDocument) -> Vec<u8> {
    UniversalFormatConverter::encode_rich(doc, DocumentFormat::Pages, None)
        .expect("encode Pages document")
}

fn local_zip_entries(zip: &[u8]) -> Vec<(String, u16)> {
    let le16 = |at: usize| u16::from_le_bytes([zip[at], zip[at + 1]]);
    let le32 = |at: usize| u32::from_le_bytes([zip[at], zip[at + 1], zip[at + 2], zip[at + 3]]);
    let mut at = 0usize;
    let mut out = Vec::new();
    while at + 30 <= zip.len() && le32(at) == 0x0403_4B50 {
        let method = le16(at + 8);
        let compressed = le32(at + 18) as usize;
        let name_len = usize::from(le16(at + 26));
        let extra_len = usize::from(le16(at + 28));
        let name = String::from_utf8(zip[at + 30..at + 30 + name_len].to_vec()).expect("utf8");
        out.push((name, method));
        at += 30 + name_len + extra_len + compressed;
    }
    out
}

fn unpack_all_records(bytes: &[u8]) -> Vec<ArchiveObject> {
    let mut out = Vec::new();
    for entry in ZipArchiveCodec::unpack(bytes, &ZipSecurityPolicy::default()).expect("unpack") {
        if entry.path.starts_with("Index/") && entry.path.ends_with(".iwa") {
            out.extend(inspect_iwa_stream(&entry.data).expect("decode iwa"));
        }
    }
    out
}

fn assert_fields_non_decreasing(msg: &RawMessage, type_id: u32, id: u64) {
    let nums: Vec<u32> = msg.fields.iter().map(|f| f.field_number).collect();
    assert!(
        nums.windows(2).all(|w| w[0] <= w[1]),
        "object {id} ({type_id}) out of order: {nums:?}"
    );
}

fn field_set(msg: &RawMessage) -> BTreeSet<u32> {
    msg.fields.iter().map(|f| f.field_number).collect()
}

fn union_sub_fields(records: &[&ArchiveObject], sub_field: u32) -> BTreeSet<u32> {
    let mut out = BTreeSet::new();
    for rec in records {
        if let Some(msg) = rec.primary_message() {
            if let Some(sub) = msg.get_submessage(sub_field, 1).expect("sub") {
                out.extend(sub.fields.iter().map(|f| f.field_number));
            }
        }
    }
    out
}

fn assert_has_fields(label: &str, present: &BTreeSet<u32>, required: &[u32]) {
    for &f in required {
        assert!(
            present.contains(&f),
            "{label} missing field {f}; present={present:?}"
        );
    }
}

fn body_paragraphs(doc: &RichDocument) -> Vec<&RichParagraph> {
    doc.blocks
        .iter()
        .filter_map(|b| match b {
            RichBlock::Paragraph(p) if p.frame_copy.is_none() => Some(p.as_ref()),
            _ => None,
        })
        .collect()
}

fn all_paragraphs(doc: &RichDocument) -> Vec<&RichParagraph> {
    doc.blocks
        .iter()
        .filter_map(|b| match b {
            RichBlock::Paragraph(p) => Some(p.as_ref()),
            _ => None,
        })
        .collect()
}

fn all_tables(doc: &RichDocument) -> Vec<&RichTable> {
    doc.blocks
        .iter()
        .filter_map(|b| match b {
            RichBlock::Table(t) => Some(t),
            _ => None,
        })
        .collect()
}

fn all_images(doc: &RichDocument) -> Vec<&RichImage> {
    doc.blocks
        .iter()
        .filter_map(|b| match b {
            RichBlock::Image(i) => Some(i),
            _ => None,
        })
        .collect()
}

fn para_plain(text: &str) -> RichParagraph {
    RichParagraph {
        runs: vec![RichRun::plain(text)],
        ..RichParagraph::default()
    }
}

// ---- 1. Real 5 fixtures roundtrip + wire invariants ----------------------------------------

#[test]
fn real_five_pages_fixtures_roundtrip_preserve_structure_and_wire_invariants() {
    for name in [
        "eo-pages-text.pages",
        "eo-pages-lists-tables.pages",
        "eo-pages-objects.pages",
        "eo-pages-cellkinds.pages",
        "eo-pages-thousands.pages",
    ] {
        let path = format!("{}/tests/fixtures/pages/{name}", env!("CARGO_MANIFEST_DIR"));
        let raw = std::fs::read(&path).unwrap_or_else(|e| panic!("read {path}: {e}"));
        let orig = decode_pages(&raw, name);
        let written = encode_pages(&orig);

        // Wire invariants: Stored ZIP method 0, bplist00 plist, 11006 metadata, ascending fields.
        let zip_entries = local_zip_entries(&written);
        assert!(
            !zip_entries.is_empty() && zip_entries.iter().all(|(_, m)| *m == 0),
            "{name}: non-stored ZIP entries: {zip_entries:?}"
        );
        let unpacked =
            ZipArchiveCodec::unpack(&written, &ZipSecurityPolicy::default()).expect("unpack");
        let plist = unpacked
            .iter()
            .find(|e| e.path == "Metadata/Properties.plist")
            .expect("plist");
        assert!(
            plist.data.starts_with(b"bplist00"),
            "{name}: bad plist magic"
        );
        let pkg = load_package(&written).expect("load package");
        assert!(
            pkg.objects.iter().any(|o| o.primary_type() == Some(11006)),
            "{name}: missing 11006"
        );
        let recs = unpack_all_records(&written);
        assert!(!recs.is_empty(), "{name}: empty IWA records");
        for rec in &recs {
            for (mi, msg) in &rec.messages {
                assert_fields_non_decreasing(msg, mi.message_type, rec.id.0);
            }
        }

        // Re-decode structural preservation against original decoded document.
        let redecoded = decode_pages(&written, name);
        let orig_p = body_paragraphs(&orig);
        let got_p = body_paragraphs(&redecoded);
        assert_eq!(got_p.len(), orig_p.len(), "{name}: paragraph count");
        for (want, got) in orig_p.iter().zip(&got_p) {
            assert_eq!(
                (
                    got.plain_text(),
                    got.heading_level,
                    got.list,
                    got.list_level,
                    got.list_number
                ),
                (
                    want.plain_text(),
                    want.heading_level,
                    want.list,
                    want.list_level,
                    want.list_number
                ),
                "{name}: paragraph mismatch"
            );
        }
        let orig_t = all_tables(&orig);
        let got_t = all_tables(&redecoded);
        assert_eq!(got_t.len(), orig_t.len(), "{name}: table count");
        for (want, got) in orig_t.iter().zip(&got_t) {
            assert_eq!(
                (&got.rows, &got.merges),
                (&want.rows, &want.merges),
                "{name}: table mismatch"
            );
        }
        let img_meta = |d: &RichDocument| -> Vec<_> {
            all_images(d)
                .into_iter()
                .map(|i| (i.format(), i.width_px(), i.height_px()))
                .collect()
        };
        assert_eq!(img_meta(&redecoded), img_meta(&orig), "{name}: images");
        assert_eq!(
            (
                redecoded.page_frame.header.len(),
                redecoded.page_frame.footer.len()
            ),
            (orig.page_frame.header.len(), orig.page_frame.footer.len()),
            "{name}: header/footer"
        );

        let joined: String = all_paragraphs(&redecoded)
            .iter()
            .map(|p| p.plain_text())
            .collect::<Vec<_>>()
            .join("\n");
        match name {
            "eo-pages-text.pages" => {
                assert_eq!(got_p.iter().filter(|p| p.heading_level > 0).count(), 4);
                assert!(joined.contains("[1] 제목 스타일") && joined.contains("Mixed 문장입니다."));
            }
            "eo-pages-lists-tables.pages" => {
                assert_eq!(got_p.iter().filter(|p| p.list.is_some()).count(), 16);
                let dims: Vec<_> = got_t
                    .iter()
                    .map(|t| (t.rows.len(), t.column_count()))
                    .collect();
                assert_eq!(dims, vec![(4, 3), (2, 6), (3, 3), (2, 3)]);
                assert_eq!(got_t[2].merges.len(), 2);
            }
            "eo-pages-objects.pages" => {
                assert_eq!(img_meta(&redecoded), vec![(RichImageFormat::Png, 240, 160)]);
                assert!(!redecoded.page_frame.header.is_empty());
                assert!(!redecoded.page_frame.footer.is_empty());
                assert!(joined.contains("각주 설명 텍스트입니다."));
                assert!(joined.contains("테스트용 댓글(메모)입니다."));
            }
            "eo-pages-cellkinds.pages" => {
                assert_eq!(
                    (got_t.len(), got_t[0].rows.len(), got_t[0].column_count()),
                    (1, 6, 3)
                );
                assert_eq!(
                    (got_t[0].rows[0][1].as_str(), got_t[0].rows[0][2].as_str()),
                    ("1시간 30분", "÷0!")
                );
                assert_eq!(got_t[0].merges.len(), 2);
            }
            "eo-pages-thousands.pages" => {
                assert_eq!(
                    (got_t.len(), got_t[0].rows.len(), got_t[0].column_count()),
                    (1, 6, 3)
                );
                assert_eq!(
                    (got_t[0].rows[0][0].as_str(), got_t[0].rows[2][0].as_str()),
                    ("1,234.5", "₩10,000")
                );
            }
            _ => unreachable!(),
        }
    }
}

// ---- 2. Full-feature writer wire type IDs, field numbers, and ownership rules --------------

fn build_full_feature_document() -> RichDocument {
    let png = RichImage::new(minimal_png(16, 12), "PNG diagram").expect("png");
    let jpeg = RichImage::new(minimal_jpeg(24, 18), "JPEG photo").expect("jpeg");
    let mut table = RichTable::new(vec![
        vec!["Merged".to_string(), String::new()],
        vec!["Shaded".to_string(), "CellLink".to_string()],
    ]);
    table.merges.push(CellMerge {
        row: 0,
        col: 0,
        row_span: 1,
        col_span: 2,
    });
    table.col_widths_twips = vec![2880, 3200];
    table.cell_styles.push(TableCellStyleEntry {
        row: 1,
        col: 0,
        fill: CellFill::solid(0xE8F0FE),
        borders: TableCellBorders {
            top: TableBorderEdge::new(TableBorderKind::Thin, 0x112233),
            right: TableBorderEdge::new(TableBorderKind::Thick, 0x445566),
            bottom: TableBorderEdge::new(TableBorderKind::Dashed, 0x778899),
            left: TableBorderEdge::new(TableBorderKind::Dotted, 0xAABBCC),
        },
    });
    table.links.push(TableCellLink {
        row: 1,
        col: 1,
        start: 0,
        end: 8,
        url: "https://example.org/cell".to_string(),
    });
    let chart = RichDocChart {
        kind: ChartKind::Column,
        title: "Quarterly Output".to_string(),
        legend: ChartLegendPos::Bottom,
        categories: vec!["Q1".to_string(), "Q2".to_string()],
        series: vec![RichDocChartSeries {
            name: "Units".to_string(),
            values: vec![
                RichDocChartValue::new(12.5).expect("v1"),
                RichDocChartValue::new(25.0).expect("v2"),
            ],
        }],
        alt: Some("Quarterly bar chart".to_string()),
        width_emu: 4_572_000,
        height_emu: 2_743_200,
    };

    let mut blocks: Vec<RichBlock> = (1..=6u8)
        .map(|lvl| {
            RichBlock::Paragraph(Box::new(RichParagraph {
                heading_level: lvl,
                ..para_plain(&format!("Heading {lvl}"))
            }))
        })
        .collect();
    blocks.extend([
        RichBlock::Paragraph(Box::new(RichParagraph {
            alignment: Some(RichAlignment::Center),
            left_indent_twips: Some(720),
            right_indent_twips: Some(360),
            first_line_indent_twips: Some(240),
            line_spacing: Some(RichLineSpacing::Multiple(150)),
            space_before_twips: Some(200),
            space_after_twips: Some(160),
            runs: vec![
                RichRun {
                    text: "Styled".to_string(),
                    bold: true,
                    italic: true,
                    underline: true,
                    strike: true,
                    size_half_pt: Some(28),
                    font: Some("Georgia".to_string()),
                    color: Some("D32F2F".to_string()),
                    highlight: Some("FFF59D".to_string()),
                    letter_spacing_twips: Some(40),
                    script: RichScript::Superscript,
                    comment_id: Some(1),
                    ..RichRun::default()
                },
                RichRun {
                    text: "Sub".to_string(),
                    script: RichScript::Subscript,
                    ..RichRun::default()
                },
                RichRun {
                    text: "Link".to_string(),
                    link: Some("https://example.org/spec".to_string()),
                    ..RichRun::default()
                },
                RichRun {
                    note_ref: Some((RichNoteKind::Endnote, 1)),
                    ..RichRun::default()
                },
            ],
            ..RichParagraph::default()
        })),
        RichBlock::Paragraph(Box::new(RichParagraph {
            alignment: Some(RichAlignment::Right),
            line_spacing: Some(RichLineSpacing::AtLeast(360)),
            list: Some(RichListKind::Bullet),
            list_level: 1,
            ..para_plain("Bullet nested")
        })),
        RichBlock::Paragraph(Box::new(RichParagraph {
            alignment: Some(RichAlignment::Justify),
            line_spacing: Some(RichLineSpacing::Exact(280)),
            list: Some(RichListKind::Ordered),
            list_level: 0,
            list_number: Some(RichListNumber {
                format: RichNumberFormat::LowerLatin,
                enclosure: RichNumberEnclosure::Parentheses,
            }),
            columns: Some(RichColumns {
                count: 2,
                equal: true,
                gap_twips: 360,
            }),
            ..para_plain("Ordered two-column")
        })),
        RichBlock::Image(png.clone()),
        RichBlock::Image(png),
        RichBlock::Image(jpeg),
        RichBlock::Table(table),
        RichBlock::Chart(Box::new(chart)),
    ]);

    RichDocument {
        title: "Full Feature".to_string(),
        blocks,
        notes: vec![RichNote {
            id: 1,
            kind: RichNoteKind::Endnote,
            text: "Section endnote detail".to_string(),
        }],
        comments: vec![RichComment {
            id: 1,
            author: "Reviewer".to_string(),
            date: "2026-12-20T00:00:00Z".to_string(),
            text: "Review comment".to_string(),
        }],
        page_frame: RichPageFrame {
            header: vec![
                RichParagraph {
                    alignment: Some(RichAlignment::Left),
                    ..para_plain("Left Hdr")
                },
                RichParagraph {
                    alignment: Some(RichAlignment::Center),
                    ..para_plain("Center Hdr")
                },
                RichParagraph {
                    alignment: Some(RichAlignment::Right),
                    ..para_plain("Right Hdr")
                },
            ],
            footer: vec![RichParagraph {
                alignment: Some(RichAlignment::Right),
                runs: vec![
                    RichRun {
                        field: Some(RichField::PageNumber),
                        ..RichRun::default()
                    },
                    RichRun::plain(" / "),
                    RichRun {
                        field: Some(RichField::TotalPages),
                        ..RichRun::default()
                    },
                ],
                ..RichParagraph::default()
            }],
            even_header: vec![RichParagraph {
                alignment: Some(RichAlignment::Left),
                ..para_plain("Even Hdr")
            }],
            first_page_different: true,
            even_odd_different: true,
            paper: Some(RichPaper::A4),
            margins: Some(RichPageMargins::PAGES_DEFAULT),
            binding: RichBinding {
                kind: RichBindingKind::Duplex,
                gutter: 0,
            },
            pages_notes: Some(RichPagesNotes {
                kind: RichPagesNoteKind::SectionEndnote,
                format: RichPagesNoteFormat::Roman,
                numbering: RichPagesNoteNumbering::Section,
            }),
            ..RichPageFrame::default()
        },
        ..RichDocument::default()
    }
}

#[test]
fn writer_emits_exact_wire_type_ids_and_field_numbers_for_full_feature_document() {
    let doc = build_full_feature_document();
    assert_eq!(pages_write_loss(&doc), PagesWriteLoss::default());
    let bytes = encode_pages(&doc);
    let pkg = load_package(&bytes).expect("load package");
    assert_eq!(pkg.data_files.len(), 2, "deduplicated PNG + JPEG");

    let recs = unpack_all_records(&bytes);
    let mut by_type: BTreeMap<u32, Vec<&ArchiveObject>> = BTreeMap::new();
    for rec in &recs {
        for (mi, msg) in &rec.messages {
            assert_fields_non_decreasing(msg, mi.message_type, rec.id.0);
        }
        if let Some(ty) = rec.primary_type() {
            by_type.entry(ty).or_default().push(rec);
        }
    }
    let first_msg = |ty_id: u32| -> &RawMessage {
        let rec: &ArchiveObject = by_type
            .get(&ty_id)
            .and_then(|v| v.first())
            .unwrap_or_else(|| panic!("missing type {ty_id}"));
        rec.primary_message().expect("primary message")
    };

    for (ty_id, required) in [
        (
            10000u32,
            &[4u32, 7, 15, 30, 31, 32, 33, 34, 35, 36, 37, 39, 44][..],
        ),
        (10012, &[1, 30, 31, 32, 34]),
        (10011, &[18, 19, 23, 24, 25, 28]),
        (10143, &[1, 2]),
        (2032, &[2]),
        (2008, &[2]),
        (2013, &[1]),
        (3056, &[1]),
        (3005, &[1, 11]),
        (6000, &[1, 2]),
        (6001, &[1, 4, 6, 7, 8, 9, 49]),
        (6002, &[5]),
        (6005, &[3]),
        (6006, &[2]),
        (6007, &[1]),
        (6305, &[1, 2, 3, 4, 5, 6, 7]),
        (6306, &[1, 2]),
        (6218, &[1]),
        (11006, &[1, 2, 3, 4, 5, 7, 8]),
        (11011, &[1]),
    ] {
        assert_has_fields(&ty_id.to_string(), &field_set(first_msg(ty_id)), required);
    }
    assert_eq!(by_type[&3005].len(), 3, "3 inline images");
    let num_kinds: BTreeSet<u64> = by_type[&2043]
        .iter()
        .filter_map(|r| r.primary_message()?.get_varint(2))
        .collect();
    assert_eq!(num_kinds, BTreeSet::from([0, 1]), "2043 page number/count");

    let body_id = decode_reference(first_msg(10000).get_bytes(4).expect("body ref"))
        .expect("id")
        .0;
    let body_rec = recs.iter().find(|r| r.id.0 == body_id).expect("body");
    assert_has_fields(
        "2001 body",
        &field_set(body_rec.primary_message().expect("body")),
        &[1, 3, 5, 6, 7, 8, 9, 11, 12, 16, 17, 23],
    );
    assert_has_fields(
        "2021 char props",
        &union_sub_fields(&by_type[&2021], 11),
        &[1, 2, 3, 5, 7, 10, 11, 12, 26, 27, 46],
    );
    assert_has_fields(
        "2022 para props",
        &union_sub_fields(&by_type[&2022], 12),
        &[1, 7, 11, 13, 19, 20, 21],
    );
    let ls_modes: BTreeSet<u64> = by_type[&2022]
        .iter()
        .filter_map(|r| {
            let m = r.primary_message()?;
            let ls = m
                .get_submessage(12, 1)
                .ok()
                .flatten()?
                .get_submessage(13, 1)
                .ok()
                .flatten()?;
            Some(ls.get_varint(1).unwrap_or(0))
        })
        .collect();
    assert_eq!(ls_modes, BTreeSet::from([0, 1, 2]), "line spacing modes");
    assert!(by_type[&2023].iter().any(|r| {
        let s = field_set(r.primary_message().expect("2023"));
        s.contains(&11) && s.contains(&15)
    }));
    assert!(by_type[&2024]
        .iter()
        .any(|r| field_set(r.primary_message().expect("2024")).contains(&11)));
    assert!(by_type[&6004].iter().any(|r| {
        let s = field_set(r.primary_message().expect("6004"));
        s.contains(&10) && s.contains(&11)
    }));
    let chart_ext = first_msg(5021)
        .get_submessage(10000, 1)
        .expect("ext")
        .expect("some");
    assert_has_fields("5021.10000", &field_set(&chart_ext), &[1, 7]);

    // Weak references must never appear in MessageInfo.object_references (field 5).
    let stylesheet_id = by_type[&401][0].id.0;
    let variation_ids: BTreeSet<u64> = [2021u32, 2022, 2023, 2024, 6004]
        .into_iter()
        .flat_map(|t| by_type[&t].iter().copied())
        .filter(|r| {
            r.primary_message()
                .and_then(|m| m.get_submessage(1, 1).ok().flatten())
                .and_then(|h| h.get_varint(4))
                == Some(1)
        })
        .map(|r| r.id.0)
        .collect();
    assert!(!variation_ids.is_empty());
    let ss_refs: Vec<u64> = by_type[&401][0].messages[0]
        .0
        .object_references
        .iter()
        .map(|o| o.0)
        .collect();
    assert!(variation_ids.iter().all(|vid| !ss_refs.contains(vid)));
    for weak_ty in [2001u32, 2021, 2022, 2023, 2024, 2025, 3016, 6004, 10001] {
        let group = &by_type[&weak_ty];
        assert!(!group.is_empty(), "missing type {weak_ty}");
        for rec in group {
            let refs = &rec.messages[0].0.object_references;
            assert!(
                !refs.iter().any(|o| o.0 == stylesheet_id),
                "type {weak_ty} owns stylesheet"
            );
            if weak_ty == 2024 {
                assert!(!refs.iter().any(|o| o.0 == 1), "2024 owns root 1");
            }
        }
    }
    assert!(by_type[&11006][0].messages[0]
        .0
        .object_references
        .is_empty());
}

// ---- 3. Cross-family Numbers/Keynote IWA wire layer & fail-closed rejection ----------------

#[test]
fn synthetic_cross_family_numbers_and_keynote_iwa_wire_layer_and_fail_closed() {
    let build_meta = |extra: &[Vec<u8>]| -> Vec<u8> {
        let mut fields = vec![
            f_varint(1, 500),
            f_bytes(3, &cat(&[f_varint(1, 1), f_str(2, "Document")])),
        ];
        fields.extend_from_slice(extra);
        iwa_frame(&record(2, 11006, &cat(&fields)), true)
    };

    // Numbers-style package: type 1 workbook root + 6001 table model + 5021 chart.
    let mut nb = DocBuilder::default();
    let str_list = nb.add(
        6005,
        &cat(&[
            f_varint(1, 1),
            f_bytes(3, &cat(&[f_varint(1, 1), f_str(3, "CellA1")])),
        ]),
    );
    let tile = nb.add(6002, &f_bytes(5, &f_varint(1, 0)));
    let tiles = cat(&[
        f_bytes(1, &cat(&[f_varint(1, 0), f_ref(2, tile)])),
        f_varint(2, 256),
    ]);
    let tbl_model = nb.add(
        6001,
        &cat(&[
            f_bytes(4, &cat(&[f_bytes(3, &tiles), f_ref(4, str_list)])),
            f_varint(6, 2),
            f_varint(7, 3),
        ]),
    );
    let cgrid = cat(&[
        f_str(1, "Q1"),
        f_str(2, "Rev"),
        f_bytes(3, &f_bytes(1, &f_f64(1, 55.0))),
    ]);
    let chart_id = nb.add(
        5021,
        &f_bytes(10000, &cat(&[f_varint(1, 1), f_bytes(7, &cgrid)])),
    );
    nb.add_with_id(1, 1, &cat(&[f_ref(2, tbl_model), f_ref(3, chart_id)]));
    let numbers_pkg = ZipArchiveCodec::pack(&[
        (
            "Index/Document.iwa".to_string(),
            iwa_frame(&nb.records, true),
        ),
        ("Index/Metadata.iwa".to_string(), build_meta(&[])),
        (
            "Metadata/Properties.plist".to_string(),
            b"bplist00".to_vec(),
        ),
    ])
    .expect("pack numbers");

    let npkg = load_package(&numbers_pkg).expect("load numbers");
    assert_eq!(
        (
            npkg.iwa_files,
            npkg.object(1).expect("root").primary_type(),
            npkg.object(2).expect("meta").primary_type()
        ),
        (2, Some(1), Some(11006))
    );
    let m6001 = npkg
        .object(tbl_model)
        .expect("6001")
        .primary_message()
        .expect("msg");
    assert_eq!(
        (m6001.get_varint(6), m6001.get_varint(7)),
        (Some(2), Some(3))
    );
    let m5021 = npkg
        .object(chart_id)
        .expect("5021")
        .primary_message()
        .expect("msg");
    assert_eq!(
        m5021
            .get_submessage(10000, 1)
            .expect("ext")
            .expect("some")
            .get_varint(1),
        Some(1)
    );
    assert!(matches!(
        UniversalFormatConverter::decode_rich(&numbers_pkg, Some("sheet.pages")),
        Err(ConsorsOfficeError::CorruptedContainer(_))
    ));

    // Keynote-style package: type 1 presentation root + 2001 text storage + 3005 image.
    let mut kb = DocBuilder::default();
    let slide_st = kb.add(
        2001,
        &DocBuilder::storage_payload("Slide Title", &[], &[], &[], &[]),
    );
    let slide_img = kb.add(
        3005,
        &cat(&[
            f_bytes(
                1,
                &f_bytes(1, &f_bytes(2, &cat(&[f_f32(1, 320.0), f_f32(2, 180.0)]))),
            ),
            f_bytes(11, &f_varint(1, 50)),
        ]),
    );
    kb.add_with_id(1, 1, &cat(&[f_ref(2, slide_st), f_ref(3, slide_img)]));
    let data_info = f_bytes(
        4,
        &cat(&[
            f_varint(1, 50),
            f_str(3, "slide.png"),
            f_str(4, "slide.png"),
        ]),
    );
    let keynote_pkg = ZipArchiveCodec::pack(&[
        (
            "Index/Document.iwa".to_string(),
            iwa_frame(&kb.records, true),
        ),
        ("Index/Metadata.iwa".to_string(), build_meta(&[data_info])),
        ("Data/slide.png".to_string(), minimal_png(8, 8)),
        (
            "Metadata/Properties.plist".to_string(),
            b"bplist00".to_vec(),
        ),
    ])
    .expect("pack keynote");

    let kpkg = load_package(&keynote_pkg).expect("load keynote");
    assert_eq!(
        (
            kpkg.iwa_files,
            kpkg.data_files.contains_key("Data/slide.png")
        ),
        (2, true)
    );
    let m2001 = kpkg
        .object(slide_st)
        .expect("2001")
        .primary_message()
        .expect("p");
    assert_eq!(m2001.get_str(3).expect("t"), Some("Slide Title"));
    let m3005 = kpkg
        .object(slide_img)
        .expect("3005")
        .primary_message()
        .expect("p");
    assert_eq!(
        m3005
            .get_submessage(11, 1)
            .expect("d")
            .expect("s")
            .get_varint(1),
        Some(50)
    );
    assert!(matches!(
        UniversalFormatConverter::decode_rich(&keynote_pkg, Some("deck.pages")),
        Err(ConsorsOfficeError::CorruptedContainer(_))
    ));
}
