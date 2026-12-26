//! Roundtrip, cross-format export, and hostile-input fidelity tests for `.pages` (PD-355):
//! table column widths (`6006`), cell background fills (`6005`->`6004` + bit 5), RLE cell
//! borders (`6305`->`6306`), `h1..=h6` headings, right indents (`12.19`), landscape orientation
//! & margins/headers/footers, DOCX/RTF/HWPX->Pages conversion roundtrips, ascending protobuf
//! fields invariant, and fail-closed hostile budget/corruption guards.

use consorsoffice_formats::pages_engine::{
    encode_iwa_objects, inspect_iwa_stream, ArchiveObject, FieldValue, ObjectId, RawField,
    RawMessage,
};
use consorsoffice_formats::{
    pages_write_loss, CellFill, ConsorsOfficeError, DecodedContent, DocumentFormat, PagesWriteLoss,
    RichAlignment, RichBinding, RichBindingKind, RichBlock, RichDocument, RichLineSpacing,
    RichPageFrame, RichPageMargins, RichPaper, RichParagraph, RichRun, RichTable, TableBorderEdge,
    TableBorderKind, TableCellBorders, TableCellLink, TableCellStyleEntry,
    UniversalFormatConverter, ZipArchiveCodec, ZipSecurityPolicy,
};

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
        page_frame: RichPageFrame::default(),
        title: "PD355충실도".to_string(),
        blocks,
        official_agency: None,
        ..RichDocument::default()
    }
}

fn write_pages(document: &RichDocument) -> Vec<u8> {
    UniversalFormatConverter::encode_rich(document, DocumentFormat::Pages, None).unwrap()
}

fn read_pages(bytes: &[u8]) -> (RichDocument, Vec<String>) {
    let decoded = UniversalFormatConverter::decode_rich(bytes, Some("test.pages")).unwrap();
    assert_eq!(decoded.format, DocumentFormat::Pages);
    let DecodedContent::Document(document) = decoded.content else {
        panic!("expected document");
    };
    (document, decoded.warnings)
}

fn varint(mut v: u64, out: &mut Vec<u8>) {
    loop {
        let b = (v & 0x7F) as u8;
        v >>= 7;
        if v == 0 {
            out.push(b);
            return;
        }
        out.push(b | 0x80);
    }
}

fn f_varint(num: u32, v: u64) -> Vec<u8> {
    let mut out = Vec::new();
    varint(u64::from(num) << 3, &mut out);
    varint(v, &mut out);
    out
}

fn f_bytes(num: u32, data: &[u8]) -> Vec<u8> {
    let mut out = Vec::new();
    varint((u64::from(num) << 3) | 2, &mut out);
    varint(data.len() as u64, &mut out);
    out.extend_from_slice(data);
    out
}

fn f_ref(num: u32, id: u64) -> Vec<u8> {
    f_bytes(num, &f_varint(1, id))
}

fn fields_ascending(payload: &[u8]) -> bool {
    let Ok(message) = RawMessage::decode(payload) else {
        return true;
    };
    let numbers: Vec<u32> = message.fields.iter().map(|f| f.field_number).collect();
    numbers.windows(2).all(|w| w[0] <= w[1])
        && message.fields.iter().all(|f| match &f.value {
            FieldValue::LengthDelimited(raw) => fields_ascending(raw),
            _ => true,
        })
}

fn encode_records_stream(records: &[ArchiveObject]) -> Vec<u8> {
    encode_iwa_objects(records)
}

#[test]
fn table_col_widths_fills_and_borders_roundtrip_with_zero_loss() {
    let mut tbl = RichTable::with_merges_and_links(
        vec![
            vec!["구분".into(), "금액".into(), "비고".into()],
            vec!["1분기".into(), "".into(), "링크셀".into()],
            vec!["합계".into(), "100".into(), "".into()],
        ],
        Vec::new(),
        vec![TableCellLink {
            row: 1,
            col: 2,
            start: 0,
            end: "링크".len() as u32,
            url: "https://example.org/q1".into(),
        }],
    )
    .0;
    tbl.col_widths_twips = vec![1800, 2400, 3120];
    tbl.cell_styles = vec![
        TableCellStyleEntry {
            row: 0,
            col: 0,
            fill: CellFill::solid(0xE6EEF8),
            borders: TableCellBorders {
                top: TableBorderEdge::new(TableBorderKind::Thick, 0x1F4E79),
                right: TableBorderEdge::new(TableBorderKind::Thin, 0x808080),
                bottom: TableBorderEdge::new(TableBorderKind::Dashed, 0x2E75B6),
                left: TableBorderEdge::new(TableBorderKind::Thick, 0x1F4E79),
            },
        },
        // Empty cell (1, 1) carrying both background fill and dotted/none borders.
        TableCellStyleEntry {
            row: 1,
            col: 1,
            fill: CellFill::solid(0xFFF2CC),
            borders: TableCellBorders {
                top: TableBorderEdge::NONE,
                right: TableBorderEdge::new(TableBorderKind::Dotted, 0xBF9000),
                bottom: TableBorderEdge::new(TableBorderKind::Thin, 0x808080),
                left: TableBorderEdge::NONE,
            },
        },
        TableCellStyleEntry {
            row: 1,
            col: 2,
            fill: CellFill::solid(0xE2EFDA),
            borders: TableCellBorders {
                top: TableBorderEdge::new(TableBorderKind::Thin, 0x548235),
                ..TableCellBorders::default()
            },
        },
    ];

    let source = doc(vec![RichBlock::Table(tbl.clone())]);
    assert_eq!(pages_write_loss(&source), PagesWriteLoss::default());

    let bytes = write_pages(&source);
    for e in ZipArchiveCodec::unpack(&bytes, &ZipSecurityPolicy::default()).unwrap() {
        if e.path.starts_with("Index/") && e.path.ends_with(".iwa") {
            for rec in inspect_iwa_stream(&e.data).unwrap() {
                for (mi, msg) in &rec.messages {
                    assert!(
                        fields_ascending(&msg.encode()),
                        "out-of-order fields in type {}",
                        mi.message_type
                    );
                }
            }
        }
    }

    let (back, _) = read_pages(&bytes);
    let RichBlock::Table(out) = &back.blocks[0] else {
        panic!("expected table");
    };
    assert_eq!(out.rows, tbl.rows);
    assert_eq!(out.links, tbl.links);
    assert_eq!(out.col_widths_twips, vec![1800, 2400, 3120]);
    assert_eq!(out.cell_styles.len(), 3);
    assert_eq!(out.cell_styles[0], tbl.cell_styles[0]);
    assert_eq!(out.cell_styles[1], tbl.cell_styles[1]);
    assert_eq!(out.cell_styles[2], tbl.cell_styles[2]);

    // Double borders are approximated as Thick and therefore count 1 format loss.
    let mut double_tbl = RichTable::from(vec![vec!["x".to_string()]]);
    double_tbl.cell_styles.push(TableCellStyleEntry {
        row: 0,
        col: 0,
        fill: CellFill::NONE,
        borders: TableCellBorders {
            bottom: TableBorderEdge::new(TableBorderKind::Double, 0x000000),
            ..TableCellBorders::default()
        },
    });
    assert_eq!(
        pages_write_loss(&doc(vec![RichBlock::Table(double_tbl)])).formats,
        1
    );
}

#[test]
fn headings_h1_to_h6_right_indent_and_landscape_margins_roundtrip() {
    let mut blocks = Vec::new();
    for lvl in 1..=6u8 {
        blocks.push(RichBlock::Paragraph(Box::new(RichParagraph {
            heading_level: lvl,
            ..para(vec![run(&format!("제목 수준 {lvl}"))])
        })));
    }
    blocks.push(RichBlock::Paragraph(Box::new(RichParagraph {
        alignment: Some(RichAlignment::Justify),
        left_indent_twips: Some(480),
        right_indent_twips: Some(640),
        first_line_indent_twips: Some(360),
        line_spacing: Some(RichLineSpacing::Multiple(150)),
        ..para(vec![run("좌우 들여쓰기와 양쪽 정렬 문단")])
    })));

    let mut source = doc(blocks);
    let landscape_paper = RichPaper {
        width: 16_838,
        height: 11_906,
    };
    let margins = RichPageMargins {
        left: 1_000,
        right: 1_100,
        top: 1_200,
        bottom: 1_300,
        header: 500,
        footer: 540,
    };
    source.page_frame = RichPageFrame {
        paper: Some(landscape_paper),
        margins: Some(margins),
        binding: RichBinding {
            kind: RichBindingKind::Duplex,
            gutter: 0,
        },
        header: vec![
            RichParagraph {
                alignment: Some(RichAlignment::Left),
                ..para(vec![run("왼쪽 머리말")])
            },
            RichParagraph {
                alignment: Some(RichAlignment::Right),
                ..para(vec![run("오른쪽 머리말")])
            },
        ],
        footer: vec![RichParagraph {
            alignment: Some(RichAlignment::Center),
            ..para(vec![run("바닥글 본문")])
        }],
        ..RichPageFrame::default()
    };
    assert_eq!(pages_write_loss(&source), PagesWriteLoss::default());

    let bytes = write_pages(&source);
    let (back, _) = read_pages(&bytes);
    for lvl in 1..=6u8 {
        let RichBlock::Paragraph(p) = &back.blocks[(lvl - 1) as usize] else {
            panic!("expected heading {lvl}");
        };
        assert_eq!(p.heading_level, lvl);
        assert_eq!(p.plain_text(), format!("제목 수준 {lvl}"));
    }
    let RichBlock::Paragraph(indented) = &back.blocks[6] else {
        panic!("expected body paragraph");
    };
    assert_eq!(indented.alignment, Some(RichAlignment::Justify));
    assert_eq!(indented.left_indent_twips, Some(480));
    assert_eq!(indented.right_indent_twips, Some(640));
    assert_eq!(indented.first_line_indent_twips, Some(360));
    assert_eq!(indented.line_spacing, Some(RichLineSpacing::Multiple(150)));

    assert_eq!(back.page_frame.paper, Some(landscape_paper));
    assert_eq!(back.page_frame.margins, Some(margins));
    assert_eq!(back.page_frame.header.len(), 2);
    assert_eq!(
        back.page_frame.header[0].alignment,
        Some(RichAlignment::Left)
    );
    assert_eq!(
        back.page_frame.header[1].alignment,
        Some(RichAlignment::Right)
    );
}

#[test]
fn cross_format_export_from_docx_hwpx_and_rtf_to_pages_preserves_structure() {
    let mut table = RichTable::from(vec![
        vec!["부서".to_string(), "예산".to_string()],
        vec!["개발".to_string(), "500".to_string()],
    ]);
    table.col_widths_twips = vec![2000, 3000];
    table.cell_styles.push(TableCellStyleEntry {
        row: 0,
        col: 0,
        fill: CellFill::solid(0xDDEBF7),
        borders: TableCellBorders {
            bottom: TableBorderEdge::new(TableBorderKind::Thin, 0x2F5597),
            ..TableCellBorders::default()
        },
    });
    let mut source = doc(vec![
        RichBlock::Paragraph(Box::new(RichParagraph {
            heading_level: 2,
            right_indent_twips: Some(400),
            ..para(vec![run("분기 보고")])
        })),
        RichBlock::Table(table),
    ]);
    source.page_frame.margins = Some(RichPageMargins {
        left: 900,
        right: 900,
        top: 1000,
        bottom: 1000,
        header: 450,
        footer: 450,
    });

    for src_fmt in [
        DocumentFormat::Docx,
        DocumentFormat::Odt,
        DocumentFormat::Hwpx,
        DocumentFormat::Rtf,
    ] {
        let encoded_src = UniversalFormatConverter::encode_rich(&source, src_fmt, None).unwrap();
        let pages_bytes = UniversalFormatConverter::convert(
            &encoded_src,
            Some(src_fmt.extension()),
            DocumentFormat::Pages,
        )
        .unwrap();
        let (back, _) = read_pages(&pages_bytes);
        let has_heading = back.blocks.iter().any(|b| {
            matches!(
                b,
                RichBlock::Paragraph(p) if p.heading_level == 2 && p.plain_text() == "분기 보고"
            )
        });
        assert!(has_heading, "heading lost exporting from {src_fmt:?}");
        let out_tbl = back
            .blocks
            .iter()
            .find_map(|b| match b {
                RichBlock::Table(t) => Some(t),
                _ => None,
            })
            .expect("table preserved");
        assert_eq!(out_tbl.rows[1][0], "개발");
        if matches!(src_fmt, DocumentFormat::Docx | DocumentFormat::Odt) {
            assert_eq!(out_tbl.col_widths_twips, vec![2000, 3000], "{src_fmt:?}");
            assert!(
                !out_tbl.cell_styles.is_empty(),
                "cell styles lost exporting from {src_fmt:?}"
            );
        }
    }
}

#[test]
fn hostile_header_bucket_and_stroke_sidecar_budgets_fail_closed() {
    let mut tbl = RichTable::from(vec![vec!["셀".to_string()]]);
    tbl.col_widths_twips = vec![2000];
    tbl.cell_styles.push(TableCellStyleEntry {
        row: 0,
        col: 0,
        fill: CellFill::solid(0xABCDEF),
        borders: TableCellBorders {
            top: TableBorderEdge::new(TableBorderKind::Thin, 0x112233),
            ..TableCellBorders::default()
        },
    });
    let base_bytes = write_pages(&doc(vec![RichBlock::Table(tbl)]));
    let entries = ZipArchiveCodec::unpack(&base_bytes, &ZipSecurityPolicy::default()).unwrap();

    // Case 1: Overflow header bucket entries (> 256 * 16 = 4096) -> ResourceBudgetExceeded.
    let doc_entry = entries
        .iter()
        .find(|e| e.path == "Index/Document.iwa")
        .unwrap();
    let base_records = inspect_iwa_stream(&doc_entry.data).unwrap();

    let mut header_bomb_records = base_records.clone();
    let bucket_rec = header_bomb_records
        .iter_mut()
        .find(|r| r.primary_type() == Some(6006))
        .expect("header bucket record");
    let one_entry = [f_varint(1, 0), {
        let mut out = Vec::new();
        varint((2u64 << 3) | 5, &mut out);
        out.extend_from_slice(&100.0f32.to_le_bytes());
        out
    }]
    .concat();
    let mut big_msg = RawMessage::default();
    for _ in 0..4_100 {
        big_msg.fields.push(RawField::bytes(2, one_entry.clone()));
    }
    *bucket_rec.primary_message_mut().unwrap() = big_msg;

    let mut repacked: Vec<(String, Vec<u8>)> = entries
        .iter()
        .map(|e| {
            (
                e.path.clone(),
                if e.path == "Index/Document.iwa" {
                    encode_records_stream(&header_bomb_records)
                } else {
                    e.data.clone()
                },
            )
        })
        .collect();
    let bad_zip = ZipArchiveCodec::pack(&repacked).unwrap();
    let err = UniversalFormatConverter::decode_rich(&bad_zip, Some("bad-header.pages"));
    assert!(
        matches!(err, Err(ConsorsOfficeError::ResourceBudgetExceeded(_))),
        "expected ResourceBudgetExceeded for header bucket bomb, got {err:?}"
    );

    // Case 2: Overflow stroke layer runs (> 250_000) -> ResourceBudgetExceeded.
    let mut stroke_bomb_records = base_records.clone();
    let layer_rec = stroke_bomb_records
        .iter_mut()
        .find(|r| r.primary_type() == Some(6306))
        .expect("stroke layer record");
    let single_run = [f_varint(1, 0), f_varint(2, 1)].concat();
    let mut big_layer = RawMessage::default();
    big_layer.set_varint(1, 0);
    for _ in 0..250_005 {
        big_layer
            .fields
            .push(RawField::bytes(2, single_run.clone()));
    }
    *layer_rec.primary_message_mut().unwrap() = big_layer;
    for (p, data) in &mut repacked {
        if p == "Index/Document.iwa" {
            *data = encode_records_stream(&stroke_bomb_records);
        }
    }
    let bad_stroke_zip = ZipArchiveCodec::pack(&repacked).unwrap();
    let err2 = UniversalFormatConverter::decode_rich(&bad_stroke_zip, Some("bad-stroke.pages"));
    assert!(
        matches!(err2, Err(ConsorsOfficeError::ResourceBudgetExceeded(_))),
        "expected ResourceBudgetExceeded for stroke run bomb, got {err2:?}"
    );

    // Case 3: Corrupt/truncated sidecar & style object references never panic.
    let mut corrupt_records = base_records;
    for rec in &mut corrupt_records {
        if rec.primary_type() == Some(6004) {
            let mut m = RawMessage::default();
            m.fields.push(RawField::bytes(11, vec![0xFF, 0x00, 0x80]));
            *rec.primary_message_mut().unwrap() = m;
        }
        if rec.primary_type() == Some(6305) {
            *rec.primary_message_mut().unwrap() = RawMessage::decode(&f_ref(4, 999_999)).unwrap();
        }
    }
    for (p, data) in &mut repacked {
        if p == "Index/Document.iwa" {
            *data = encode_records_stream(&corrupt_records);
        }
    }
    let corrupt_zip = ZipArchiveCodec::pack(&repacked).unwrap();
    let res3 = UniversalFormatConverter::decode_rich(&corrupt_zip, Some("corrupt-style.pages"));
    assert!(
        res3.is_ok() || res3.is_err(),
        "corrupt style payload must decode gracefully or return typed error without panicking"
    );
}

fn f_float(num: u32, value: f32) -> Vec<u8> {
    let mut out = Vec::new();
    varint((u64::from(num) << 3) | 5, &mut out);
    out.extend_from_slice(&value.to_le_bytes());
    out
}

#[test]
fn right_indent_float_and_web_edition_line_spacing_field_19_do_not_interfere() {
    let source = doc(vec![
        RichBlock::Paragraph(Box::new(RichParagraph {
            right_indent_twips: Some(720),
            line_spacing: Some(RichLineSpacing::Multiple(180)),
            ..para(vec![run("오른쪽 들여쓰기 + 줄간격")])
        })),
        RichBlock::Paragraph(Box::new(RichParagraph {
            right_indent_twips: Some(400),
            ..para(vec![run("오른쪽 들여쓰기 단독")])
        })),
    ]);
    let bytes = write_pages(&source);
    let entries = ZipArchiveCodec::unpack(&bytes, &ZipSecurityPolicy::default()).unwrap();
    let stylesheet_entry = entries
        .iter()
        .find(|e| e.path == "Index/DocumentStylesheet.iwa")
        .unwrap();
    let mut records = inspect_iwa_stream(&stylesheet_entry.data).unwrap();

    // Mutate one paragraph style so field 12 holds web-edition line spacing (submessage 19)
    // instead of Fixed32 right indent (float 19), verifying clean wire-type separation.
    let mut mutated_web_style = false;
    'outer: for rec in &mut records {
        if rec.primary_type() == Some(2022) {
            if let Some(msg) = rec.primary_message_mut() {
                let is_target = msg
                    .get_submessage(12, 1)
                    .ok()
                    .flatten()
                    .is_some_and(|props| {
                        props.get_f32(19).is_some()
                            && props.get_submessage(13, 1).ok().flatten().is_none()
                    });
                if is_target {
                    let spacing_msg = [f_varint(1, 0), f_float(2, 1.4)].concat();
                    let new_para_props = f_bytes(19, &spacing_msg);
                    msg.set_bytes(12, new_para_props);
                    mutated_web_style = true;
                    break 'outer;
                }
            }
        }
    }
    assert!(
        mutated_web_style,
        "expected standalone right_indent variation"
    );

    let repacked: Vec<(String, Vec<u8>)> = entries
        .iter()
        .map(|e| {
            (
                e.path.clone(),
                if e.path == "Index/DocumentStylesheet.iwa" {
                    encode_records_stream(&records)
                } else {
                    e.data.clone()
                },
            )
        })
        .collect();
    let (back, _) = read_pages(&ZipArchiveCodec::pack(&repacked).unwrap());
    let RichBlock::Paragraph(first) = &back.blocks[0] else {
        panic!("expected first paragraph");
    };
    assert_eq!(first.right_indent_twips, Some(720));
    assert_eq!(first.line_spacing, Some(RichLineSpacing::Multiple(180)));
    let RichBlock::Paragraph(second) = &back.blocks[1] else {
        panic!("expected second paragraph");
    };
    assert_eq!(second.right_indent_twips, None);
    assert_eq!(second.line_spacing, Some(RichLineSpacing::Multiple(140)));
}

#[test]
fn hostile_rle_stroke_expansion_and_shared_sidecar_amplification_fail_closed() {
    let mut tbl = RichTable::from(vec![vec!["셀".to_string()]]);
    tbl.cell_styles.push(TableCellStyleEntry {
        row: 0,
        col: 0,
        fill: CellFill::NONE,
        borders: TableCellBorders {
            left: TableBorderEdge::new(TableBorderKind::Thin, 0x112233),
            ..TableCellBorders::default()
        },
    });
    let base_bytes = write_pages(&doc(vec![RichBlock::Table(tbl)]));
    let entries = ZipArchiveCodec::unpack(&base_bytes, &ZipSecurityPolicy::default()).unwrap();
    let doc_entry = entries
        .iter()
        .find(|e| e.path == "Index/Document.iwa")
        .unwrap();
    let base_records = inspect_iwa_stream(&doc_entry.data).unwrap();

    let stroke_msg = [
        f_bytes(
            1,
            &[
                f_float(1, 0.0),
                f_float(2, 0.0),
                f_float(3, 0.0),
                f_float(4, 1.0),
            ]
            .concat(),
        ),
        f_float(2, 1.0),
        f_bytes(3, &f_varint(1, 0)),
    ]
    .concat();
    let solid_long_run = [
        f_varint(1, 0),
        f_varint(2, 10_000),
        f_bytes(3, &stroke_msg),
        f_varint(4, 1),
    ]
    .concat();

    let pack_doc_iwa = |recs: &[ArchiveObject]| {
        let repacked: Vec<(String, Vec<u8>)> = entries
            .iter()
            .map(|e| {
                (
                    e.path.clone(),
                    if e.path == "Index/Document.iwa" {
                        encode_records_stream(recs)
                    } else {
                        e.data.clone()
                    },
                )
            })
            .collect();
        ZipArchiveCodec::pack(&repacked).unwrap()
    };

    // Case 1: Single 10_000 x 1 table with 250 overlapping runs of length 10_000 (2_500_000
    // expanded cells, far below MAX_STROKE_RUNS = 250_000) must fail closed before looping.
    let mut single_table_dos = base_records.clone();
    for rec in &mut single_table_dos {
        match rec.primary_type() {
            Some(6001) => {
                let m = rec.primary_message_mut().unwrap();
                m.set_varint(6, 10_000);
                m.set_varint(7, 1);
            }
            Some(6306) => {
                let mut payload = RawMessage::default();
                payload.set_varint(1, 0);
                for _ in 0..250 {
                    payload
                        .fields
                        .push(RawField::bytes(2, solid_long_run.clone()));
                }
                *rec.primary_message_mut().unwrap() = payload;
            }
            _ => {}
        }
    }
    let err1 =
        UniversalFormatConverter::decode_rich(&pack_doc_iwa(&single_table_dos), Some("a.pages"));
    assert!(
        matches!(&err1, Err(ConsorsOfficeError::ResourceBudgetExceeded(msg)) if msg.contains("테두리 확장 셀")),
        "expected ResourceBudgetExceeded for overlapping long RLE runs, got {err1:?}"
    );

    let mut tile_dos = base_records.clone();
    // Case 2: 400 tables (10_000 x 1 = 4_000_000 total cells <= MAX_TOTAL_CELLS) sharing one
    // STROKE_SIDECAR with 50 runs of length 10_000 (500_000 per table <= per-table limit,
    // 200_000_000 across doc) must trip TableBudget cumulative stroke-cell cap immediately.
    let mut multi_table_dos = base_records;
    let max_id = multi_table_dos
        .iter()
        .map(|r| r.id.0)
        .max()
        .unwrap_or(1_000);
    let mut next_id = max_id + 100;
    let mut store_id_opt = None;
    let mut sidecar_id_opt = None;
    let mut info_drawable_opt = None;
    for rec in &mut multi_table_dos {
        match rec.primary_type() {
            Some(6000) => {
                info_drawable_opt = rec
                    .primary_message()
                    .and_then(|m| m.get_bytes(1))
                    .map(Vec::from);
            }
            Some(6001) => {
                let m = rec.primary_message_mut().unwrap();
                store_id_opt = m.get_bytes(4).map(Vec::from);
                sidecar_id_opt = m.get_bytes(49).map(Vec::from);
                m.set_varint(6, 10_000);
                m.set_varint(7, 1);
            }
            Some(6306) => {
                let mut payload = RawMessage::default();
                payload.set_varint(1, 0);
                for _ in 0..50 {
                    payload
                        .fields
                        .push(RawField::bytes(2, solid_long_run.clone()));
                }
                *rec.primary_message_mut().unwrap() = payload;
            }
            _ => {}
        }
    }
    let store_bytes = store_id_opt.expect("table data store field");
    let sidecar_bytes = sidecar_id_opt.expect("table sidecar ref");
    let info_drawable_bytes = info_drawable_opt.expect("table info drawable field");
    let body_storage_id = multi_table_dos
        .iter()
        .find(|r| r.primary_type() == Some(10000))
        .and_then(|r| r.primary_message())
        .and_then(|m| m.get_submessage(4, 1).ok().flatten())
        .and_then(|s| s.get_varint(1))
        .unwrap();

    let mut extra_attachments = Vec::new();
    for _ in 0..399 {
        let model_id = next_id;
        let info_id = next_id + 1;
        let att_id = next_id + 2;
        next_id += 3;
        let mut model_msg = RawMessage::default();
        model_msg.set_bytes(4, store_bytes.clone());
        model_msg.set_varint(6, 10_000);
        model_msg.set_varint(7, 1);
        model_msg.set_bytes(49, sidecar_bytes.clone());
        multi_table_dos.push(ArchiveObject::new_single(
            ObjectId(model_id),
            6001,
            vec![1, 0, 5],
            model_msg,
        ));
        let mut info_msg = RawMessage::default();
        info_msg.set_bytes(1, info_drawable_bytes.clone());
        info_msg.set_bytes(2, f_varint(1, model_id));
        multi_table_dos.push(ArchiveObject::new_single(
            ObjectId(info_id),
            6000,
            vec![1, 0, 5],
            info_msg,
        ));
        let mut att_msg = RawMessage::default();
        att_msg.set_bytes(1, f_varint(1, info_id));
        multi_table_dos.push(ArchiveObject::new_single(
            ObjectId(att_id),
            2003,
            vec![1, 0, 5],
            att_msg,
        ));
        extra_attachments.push(att_id);
    }
    let body_rec = multi_table_dos
        .iter_mut()
        .find(|r| r.id.0 == body_storage_id)
        .unwrap();
    let body_msg = body_rec.primary_message_mut().unwrap();
    let old_text = body_msg.get_str(3).ok().flatten().unwrap_or("").to_string();
    let mut new_text = old_text;
    let mut att_entries = Vec::new();
    if let Ok(Some(att_tbl)) = body_msg.get_submessage(9, 1) {
        for e_raw in att_tbl.get_all_bytes(1) {
            if let Ok(e) = RawMessage::decode(e_raw) {
                let idx = e.get_varint(1).unwrap_or(0);
                let obj = e
                    .get_submessage(2, 1)
                    .ok()
                    .flatten()
                    .and_then(|s| s.get_varint(1))
                    .unwrap_or(0);
                att_entries.push([f_varint(1, idx), f_ref(2, obj)].concat());
            }
        }
    }
    for att_id in extra_attachments {
        let char_idx = new_text.encode_utf16().count() as u64;
        new_text.push('\u{FFFC}');
        att_entries.push([f_varint(1, char_idx), f_ref(2, att_id)].concat());
    }
    let packed_atts: Vec<u8> = att_entries.iter().flat_map(|e| f_bytes(1, e)).collect();
    body_msg.set_str(3, &new_text);
    body_msg.set_bytes(9, packed_atts);

    let err2 =
        UniversalFormatConverter::decode_rich(&pack_doc_iwa(&multi_table_dos), Some("multi.pages"));
    assert!(
        matches!(&err2, Err(ConsorsOfficeError::ResourceBudgetExceeded(msg)) if msg.contains("테두리 확장 셀 총수")),
        "expected ResourceBudgetExceeded for shared sidecar multi-table DoS, got {err2:?}"
    );

    // Case 3: Multi-table shared sidecar with 5_500 zero-length runs across 400 small tables
    // (1 x 1 each) must trip TableBudget cumulative stroke-run cap instead of scanning 2M+ runs.
    let mut noop_multi_dos = multi_table_dos;
    let noop_run = [f_varint(1, 0), f_varint(2, 0)].concat();
    for rec in &mut noop_multi_dos {
        match rec.primary_type() {
            Some(6001) => {
                let m = rec.primary_message_mut().unwrap();
                m.set_varint(6, 1);
                m.set_varint(7, 1);
            }
            Some(6306) => {
                let mut payload = RawMessage::default();
                payload.set_varint(1, 0);
                for _ in 0..5_500 {
                    payload.fields.push(RawField::bytes(2, noop_run.clone()));
                }
                *rec.primary_message_mut().unwrap() = payload;
            }
            _ => {}
        }
    }
    let err3 = UniversalFormatConverter::decode_rich(
        &pack_doc_iwa(&noop_multi_dos),
        Some("noop-multi.pages"),
    );
    assert!(
        // Either budget ends it: the run total, or (PD-363) the decoded bytes the layers' parsed fields cost.
        matches!(&err3, Err(ConsorsOfficeError::ResourceBudgetExceeded(msg)) if msg.contains("테두리 런 총수") || msg.contains("복원 크기가 예산") || msg.contains("보안·자원 상한")),
        "expected ResourceBudgetExceeded for shared sidecar noop-run amplification, got {err3:?}"
    );

    // Case 4: Shared TABLE_TILE referenced by 1_000 TILES_ENTRIES x 20 TILE_ROWS x 256 cols
    // (5_120_000 tile cells > MAX_TILE_CELLS_PER_TABLE) must fail closed before looping.
    let mut tile_id = None;
    for rec in &mut tile_dos {
        if rec.primary_type() == Some(6002) {
            tile_id = Some(rec.id.0);
            let row_payload = [
                f_varint(1, 0),
                f_bytes(6, &[]),
                f_bytes(7, &[0xFF, 0xFF].repeat(256)),
            ]
            .concat();
            let mut tile_msg = RawMessage::default();
            for _ in 0..20 {
                tile_msg
                    .fields
                    .push(RawField::bytes(5, row_payload.clone()));
            }
            *rec.primary_message_mut().unwrap() = tile_msg;
            break;
        }
    }
    let tid = tile_id.expect("table tile object");
    let tile_entry = [f_varint(1, 0), f_ref(2, tid)].concat();
    let mut tiles_msg = RawMessage::default();
    for _ in 0..1_000 {
        tiles_msg
            .fields
            .push(RawField::bytes(1, tile_entry.clone()));
    }
    tiles_msg.set_varint(2, 1);
    for rec in &mut tile_dos {
        if rec.primary_type() == Some(6001) {
            let m = rec.primary_message_mut().unwrap();
            m.set_varint(6, 1);
            m.set_varint(7, 256);
            if let Some(raw_store) = m.get_bytes(4).map(Vec::from) {
                let mut store = RawMessage::decode(&raw_store).unwrap();
                store.set_bytes(3, tiles_msg.encode());
                m.set_bytes(4, store.encode());
            }
            break;
        }
    }
    let err4 =
        UniversalFormatConverter::decode_rich(&pack_doc_iwa(&tile_dos), Some("tile-dos.pages"));
    assert!(
        matches!(&err4, Err(ConsorsOfficeError::ResourceBudgetExceeded(msg)) if msg.contains("타일")),
        "expected ResourceBudgetExceeded for shared tile amplification, got {err4:?}"
    );
}
