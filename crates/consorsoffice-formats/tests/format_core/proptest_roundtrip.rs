//! Property-based round-trip and edit-sequence invariants across document, workbook, and slide
//! formats (`proptest`, >= 256 cases per property).

use consorsoffice_formats::{
    DecodedContent, DocumentFormat, FormatDetector, LegacyOle2Codec, LegacyXlsPayload, OdfCodec,
    OoxmlCodec, RichAlignment, RichBlock, RichDocument, RichParagraph, RichRun, RichSlide,
    RichSlideDeck, RichTable, SlideBox, SlideElement, SlideMasterLayout, SlideTextAlign,
    SlideTransition, UniversalFormatConverter,
};
use proptest::prelude::*;
use std::collections::BTreeMap;

fn prop_config() -> ProptestConfig {
    let cases = std::env::var("PROPTEST_CASES")
        .ok()
        .and_then(|v| v.parse::<u32>().ok())
        .unwrap_or(256);
    ProptestConfig {
        cases,
        failure_persistence: None,
        ..ProptestConfig::default()
    }
}

/// Safe non-empty printable text spanning ASCII, Korean syllables, digits, punctuation, and
/// XML/RTF special characters (`&`, `<`, `>`, `"`, `'`, `\`, `{`, `}`).
fn arb_text_fragment() -> impl Strategy<Value = String> {
    const ALPHABET: &[char] = &[
        'a', 'b', 'c', 'X', 'Y', 'Z', '0', '1', '9', ' ', '-', '_', '.', ',', '!', '?', '&', '<',
        '>', '"', '\'', '\\', '{', '}', '가', '나', '다', '한', '글', '문', '서', '표',
    ];
    prop::collection::vec(prop::sample::select(ALPHABET), 1..=20).prop_map(|chars| {
        let s: String = chars.into_iter().collect();
        let trimmed = s.trim();
        if trimmed.is_empty() {
            "A".to_string()
        } else {
            trimmed.to_string()
        }
    })
}

/// Safe XML-clean cell text (no leading `=` so plain strings are not misinterpreted as formulas,
/// and no leading/trailing ASCII whitespace that XML parsers normalize).
fn arb_cell_string() -> impl Strategy<Value = String> {
    const CHARS: &[char] = &[
        'a', 'b', 'M', 'Z', '0', '5', '9', '_', '-', '&', '<', '>', '"', '\'', '가', '나', '한',
        '글',
    ];
    prop::collection::vec(prop::sample::select(CHARS), 1..=14).prop_map(|chars| {
        let mut s: String = chars.into_iter().collect();
        // Avoid accidental numeric/boolean/error coercion when verifying literal string cells.
        if s.parse::<f64>().is_ok()
            || s.eq_ignore_ascii_case("true")
            || s.eq_ignore_ascii_case("false")
            || s.starts_with('#')
            || s.starts_with('=')
        {
            s.insert(0, 'T');
        }
        s
    })
}

fn arb_alignment() -> impl Strategy<Value = RichAlignment> {
    prop_oneof![
        Just(RichAlignment::Left),
        Just(RichAlignment::Center),
        Just(RichAlignment::Right),
        Just(RichAlignment::Justify),
        Just(RichAlignment::Distribute),
    ]
}

fn arb_run() -> impl Strategy<Value = RichRun> {
    (
        arb_text_fragment(),
        any::<bool>(),
        any::<bool>(),
        any::<bool>(),
        any::<bool>(),
        prop::option::of(prop_oneof![Just(20u16), Just(24u16), Just(32u16)]),
        prop::option::of(prop_oneof![
            Just("1E40AF".to_string()),
            Just("B91C1C".to_string()),
            Just("047857".to_string()),
        ]),
    )
        .prop_map(
            |(text, bold, italic, underline, strike, size_half_pt, color)| RichRun {
                text,
                bold,
                italic,
                underline,
                strike,
                size_half_pt,
                color,
                ..RichRun::default()
            },
        )
}

fn arb_paragraph() -> impl Strategy<Value = RichParagraph> {
    (
        prop::collection::vec(arb_run(), 1..=3),
        arb_alignment(),
        0u8..=3u8,
    )
        .prop_map(|(runs, alignment, heading_level)| RichParagraph {
            runs,
            alignment: Some(alignment),
            heading_level,
            ..RichParagraph::default()
        })
}

fn arb_table() -> impl Strategy<Value = RichTable> {
    (1usize..=3, 1usize..=3).prop_flat_map(|(rows, cols)| {
        prop::collection::vec(
            prop::collection::vec(arb_text_fragment(), cols..=cols),
            rows..=rows,
        )
        .prop_map(RichTable::from)
    })
}

fn arb_rich_document() -> impl Strategy<Value = RichDocument> {
    (
        arb_text_fragment(),
        prop::collection::vec(
            prop_oneof![
                3 => arb_paragraph().prop_map(|p| RichBlock::Paragraph(Box::new(p))),
                1 => arb_table().prop_map(RichBlock::Table),
            ],
            1..=6,
        ),
    )
        .prop_map(|(title, blocks)| RichDocument {
            title,
            blocks,
            ..RichDocument::default()
        })
}

#[derive(Debug, Clone)]
enum DocEditOp {
    AppendParagraph(RichParagraph),
    InsertParagraphAt { index: usize, para: RichParagraph },
    DeleteBlock { index: usize },
    ToggleFirstRunBold { index: usize },
    AppendTable(RichTable),
}

fn arb_edit_op() -> impl Strategy<Value = DocEditOp> {
    prop_oneof![
        arb_paragraph().prop_map(DocEditOp::AppendParagraph),
        (0usize..8, arb_paragraph())
            .prop_map(|(index, para)| DocEditOp::InsertParagraphAt { index, para }),
        (0usize..8).prop_map(|index| DocEditOp::DeleteBlock { index }),
        (0usize..8).prop_map(|index| DocEditOp::ToggleFirstRunBold { index }),
        arb_table().prop_map(DocEditOp::AppendTable),
    ]
}

fn apply_edit_op(doc: &mut RichDocument, op: &DocEditOp) {
    match op {
        DocEditOp::AppendParagraph(p) => doc.blocks.push(RichBlock::Paragraph(Box::new(p.clone()))),
        DocEditOp::InsertParagraphAt { index, para } => {
            let pos = (*index).min(doc.blocks.len());
            doc.blocks
                .insert(pos, RichBlock::Paragraph(Box::new(para.clone())));
        }
        DocEditOp::DeleteBlock { index } => {
            if doc.blocks.len() > 1 {
                let pos = *index % doc.blocks.len();
                doc.blocks.remove(pos);
            }
        }
        DocEditOp::ToggleFirstRunBold { index } => {
            if !doc.blocks.is_empty() {
                let pos = *index % doc.blocks.len();
                if let RichBlock::Paragraph(p) = &mut doc.blocks[pos] {
                    if let Some(first) = p.runs.first_mut() {
                        first.bold = !first.bold;
                    }
                }
            }
        }
        DocEditOp::AppendTable(t) => doc.blocks.push(RichBlock::Table(t.clone())),
    }
}

fn extract_block_texts(doc: &RichDocument) -> (Vec<String>, Vec<Vec<Vec<String>>>) {
    let mut paras = Vec::new();
    let mut tables = Vec::new();
    for block in &doc.blocks {
        match block {
            RichBlock::Paragraph(p) => paras.push(p.plain_text()),
            RichBlock::Table(t) => tables.push(t.rows.clone()),
            RichBlock::Image(_) | RichBlock::ExternalImage(_) | RichBlock::Chart(_) => {}
        }
    }
    (paras, tables)
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct StyledChar {
    ch: char,
    bold: bool,
    italic: bool,
    underline: bool,
    strike: bool,
    size_half_pt: Option<u16>,
    color: Option<String>,
}

/// Expands every paragraph (or body paragraphs only when `body_only` is true) into per-character
/// formatting tuples, filling in format defaults when `default_size` / `default_color` are
/// supplied, so adjacent runs merged or split by a codec with identical styling compare equal.
fn extract_char_styles(
    doc: &RichDocument,
    body_only: bool,
    default_size: Option<u16>,
    default_color: Option<&str>,
) -> Vec<Vec<StyledChar>> {
    doc.blocks
        .iter()
        .filter_map(|b| match b {
            RichBlock::Paragraph(p) if !body_only || p.heading_level == 0 => {
                let mut out = Vec::new();
                for r in &p.runs {
                    for ch in r.text.chars() {
                        out.push(StyledChar {
                            ch,
                            bold: r.bold,
                            italic: r.italic,
                            underline: r.underline,
                            strike: r.strike,
                            size_half_pt: r.size_half_pt.or(default_size),
                            color: r
                                .color
                                .as_ref()
                                .map(|c| c.to_ascii_uppercase())
                                .or_else(|| default_color.map(str::to_string)),
                        });
                    }
                }
                Some(out)
            }
            _ => None,
        })
        .collect()
}

/// Returns per-body-paragraph per-character bold flags (used to verify `ToggleFirstRunBold`
/// independent of format-specific implicit heading bold).
fn extract_body_paragraph_bold_flags(doc: &RichDocument) -> Vec<Vec<(char, bool)>> {
    doc.blocks
        .iter()
        .filter_map(|b| match b {
            RichBlock::Paragraph(p) if p.heading_level == 0 => Some(
                p.runs
                    .iter()
                    .flat_map(|r| r.text.chars().map(move |ch| (ch, r.bold)))
                    .collect(),
            ),
            _ => None,
        })
        .collect()
}

type WorkbookData = Vec<(String, Vec<(u32, u32, String)>)>;

fn arb_workbook() -> impl Strategy<Value = WorkbookData> {
    (1usize..=3).prop_flat_map(|sheet_count| {
        prop::collection::vec(
            prop::collection::vec(
                (
                    0u32..12,
                    0u32..8,
                    prop_oneof![
                        2 => arb_cell_string(),
                        2 => (-10_000i32..=10_000i32).prop_map(|n| n.to_string()),
                        1 => (1u32..=6, 1u32..=6).prop_map(|(a, b)| format!("=SUM(A{a}:B{b})")),
                    ],
                ),
                1..=15,
            ),
            sheet_count..=sheet_count,
        )
        .prop_map(|raw_sheets| {
            raw_sheets
                .into_iter()
                .enumerate()
                .map(|(idx, cells)| {
                    let mut dedup: BTreeMap<(u32, u32), String> = BTreeMap::new();
                    for (r, c, v) in cells {
                        dedup.insert((r, c), v);
                    }
                    let sorted: Vec<(u32, u32, String)> =
                        dedup.into_iter().map(|((r, c), v)| (r, c, v)).collect();
                    (format!("Sheet{}", idx + 1), sorted)
                })
                .collect()
        })
    })
}

fn arb_slide_deck() -> impl Strategy<Value = RichSlideDeck> {
    (
        arb_text_fragment(),
        prop::collection::vec(
            (
                arb_text_fragment(),
                arb_text_fragment(),
                arb_text_fragment(),
            ),
            1..=4,
        ),
    )
        .prop_map(|(title, slide_specs)| {
            let slides = slide_specs
                .into_iter()
                .enumerate()
                .map(|(i, (s_title, body, notes))| RichSlide {
                    title: s_title.clone(),
                    bullets: vec![body.clone()],
                    layout: SlideMasterLayout::TitleAndContent,
                    transition: SlideTransition::None,
                    notes,
                    elements: vec![
                        SlideElement::TextBox {
                            id: format!("t{}", i + 1),
                            rect: SlideBox {
                                x: 40.0,
                                y: 30.0,
                                w: 600.0,
                                h: 60.0,
                            },
                            text: s_title,
                            font_size_pt: 28.0,
                            bold: true,
                            italic: false,
                            underline: false,
                            color: None,
                            fill: None,
                            align: SlideTextAlign::Left,
                            role: None,
                        },
                        SlideElement::TextBox {
                            id: format!("b{}", i + 1),
                            rect: SlideBox {
                                x: 40.0,
                                y: 120.0,
                                w: 600.0,
                                h: 200.0,
                            },
                            text: body,
                            font_size_pt: 18.0,
                            bold: false,
                            italic: false,
                            underline: false,
                            color: None,
                            fill: None,
                            align: SlideTextAlign::Left,
                            role: None,
                        },
                    ],
                    ext: Default::default(),
                })
                .collect();
            RichSlideDeck {
                title,
                aspect: consorsoffice_formats::SlideAspect::Widescreen16x9,
                slides,
                ..RichSlideDeck::default()
            }
        })
}

proptest! {
    #![proptest_config(prop_config())]

    #[test]
    fn proptest_docx_rich_roundtrip(doc in arb_rich_document()) {
        let bytes = UniversalFormatConverter::encode_rich(&doc, DocumentFormat::Docx, None)
            .expect("DOCX encode_rich");
        let decoded = UniversalFormatConverter::decode_rich(&bytes, Some("prop.docx"))
            .expect("DOCX decode_rich");
        prop_assert_eq!(decoded.format, DocumentFormat::Docx);
        let DecodedContent::Document(out_doc) = decoded.content else {
            prop_assert!(false, "expected Document");
            unreachable!();
        };
        let (orig_p, orig_t) = extract_block_texts(&doc);
        let (out_p, out_t) = extract_block_texts(&out_doc);
        prop_assert_eq!(out_p, orig_p);
        prop_assert_eq!(out_t, orig_t);

        // Paragraph-level alignment, heading levels, and per-run formatting survive DOCX round-trip.
        let orig_meta: Vec<(Option<RichAlignment>, u8)> = doc.blocks.iter().filter_map(|b| match b {
            RichBlock::Paragraph(p) => Some((p.alignment, p.heading_level)),
            _ => None,
        }).collect();
        let out_meta: Vec<(Option<RichAlignment>, u8)> = out_doc.blocks.iter().filter_map(|b| match b {
            RichBlock::Paragraph(p) => Some((p.alignment, p.heading_level)),
            _ => None,
        }).collect();
        prop_assert_eq!(out_meta, orig_meta);
        prop_assert_eq!(
            extract_char_styles(&out_doc, false, None, None),
            extract_char_styles(&doc, false, None, None)
        );
    }

    #[test]
    fn proptest_odt_rich_roundtrip(doc in arb_rich_document()) {
        let bytes = UniversalFormatConverter::encode_rich(&doc, DocumentFormat::Odt, None)
            .expect("ODT encode_rich");
        let decoded = UniversalFormatConverter::decode_rich(&bytes, Some("prop.odt"))
            .expect("ODT decode_rich");
        prop_assert_eq!(decoded.format, DocumentFormat::Odt);
        let DecodedContent::Document(out_doc) = decoded.content else {
            prop_assert!(false, "expected Document");
            unreachable!();
        };
        let (orig_p, orig_t) = extract_block_texts(&doc);
        let (out_p, out_t) = extract_block_texts(&out_doc);
        prop_assert_eq!(out_p, orig_p);
        prop_assert_eq!(out_t, orig_t);
        prop_assert_eq!(
            extract_char_styles(&out_doc, false, None, None),
            extract_char_styles(&doc, false, None, None)
        );
    }

    #[test]
    fn proptest_rtf_rich_roundtrip(doc in arb_rich_document()) {
        let bytes = UniversalFormatConverter::encode_rich(&doc, DocumentFormat::Rtf, None)
            .expect("RTF encode_rich");
        let decoded = UniversalFormatConverter::decode_rich(&bytes, Some("prop.rtf"))
            .expect("RTF decode_rich");
        prop_assert_eq!(decoded.format, DocumentFormat::Rtf);
        let DecodedContent::Document(out_doc) = decoded.content else {
            prop_assert!(false, "expected Document");
            unreachable!();
        };
        let (orig_p, orig_t) = extract_block_texts(&doc);
        let (out_p, out_t) = extract_block_texts(&out_doc);
        prop_assert_eq!(out_p, orig_p);
        // Body paragraphs preserve run formatting verbatim when no heading is lowered to body style.
        let has_heading = doc
            .blocks
            .iter()
            .any(|b| matches!(b, RichBlock::Paragraph(p) if p.heading_level > 0));
        if !has_heading {
            prop_assert_eq!(
                extract_char_styles(&out_doc, true, Some(22), None),
                extract_char_styles(&doc, true, Some(22), None)
            );
        }
        // RTF 1.9.1 has no separate table-wrapper control word, so directly adjacent tables merge
        // into one sequence of `\trowd...\row` rows; separated tables preserve exact boundaries.
        let has_adjacent_tables = doc
            .blocks
            .windows(2)
            .any(|w| matches!((&w[0], &w[1]), (RichBlock::Table(_), RichBlock::Table(_))));
        if has_adjacent_tables {
            let orig_rows: Vec<Vec<String>> = orig_t.into_iter().flatten().collect();
            let out_rows: Vec<Vec<String>> = out_t.into_iter().flatten().collect();
            prop_assert_eq!(out_rows, orig_rows);
        } else {
            prop_assert_eq!(out_t, orig_t);
        }
    }

    #[test]
    fn proptest_hwpx_rich_roundtrip(doc in arb_rich_document()) {
        let bytes = UniversalFormatConverter::encode_rich(&doc, DocumentFormat::Hwpx, None)
            .expect("HWPX encode_rich");
        let decoded = UniversalFormatConverter::decode_rich(&bytes, Some("prop.hwpx"))
            .expect("HWPX decode_rich");
        prop_assert_eq!(decoded.format, DocumentFormat::Hwpx);
        let DecodedContent::Document(out_doc) = decoded.content else {
            prop_assert!(false, "expected Document");
            unreachable!();
        };
        let (orig_p, orig_t) = extract_block_texts(&doc);
        let (out_p, out_t) = extract_block_texts(&out_doc);
        prop_assert_eq!(out_p, orig_p);
        prop_assert_eq!(out_t, orig_t);
        // HWPX normalizes its 10pt (20 half-pt) default body height to None on read.
        prop_assert_eq!(
            extract_char_styles(&out_doc, true, Some(20), None),
            extract_char_styles(&doc, true, Some(20), None)
        );
    }

    #[test]
    fn proptest_pages_rich_roundtrip(doc in arb_rich_document()) {
        let bytes = UniversalFormatConverter::encode_rich(&doc, DocumentFormat::Pages, None)
            .expect("Pages encode_rich");
        let decoded = UniversalFormatConverter::decode_rich(&bytes, Some("prop.pages"))
            .expect("Pages decode_rich");
        prop_assert_eq!(decoded.format, DocumentFormat::Pages);
        let DecodedContent::Document(out_doc) = decoded.content else {
            prop_assert!(false, "expected Document");
            unreachable!();
        };
        let (orig_p, orig_t) = extract_block_texts(&doc);
        let (out_p, out_t) = extract_block_texts(&out_doc);
        prop_assert_eq!(out_p, orig_p);
        prop_assert_eq!(out_t, orig_t);
        // Pages materializes explicit 11pt (22 half-pt) and black (000000) defaults on body runs.
        prop_assert_eq!(
            extract_char_styles(&out_doc, true, Some(22), Some("000000")),
            extract_char_styles(&doc, true, Some(22), Some("000000"))
        );
    }

    #[test]
    fn proptest_xlsx_workbook_roundtrip(sheets in arb_workbook()) {
        let bytes = OoxmlCodec::pack_xlsx_multi_with_formula_cache(&sheets, &[])
            .expect("XLSX pack");
        let decoded = UniversalFormatConverter::decode_rich(&bytes, Some("prop.xlsx"))
            .expect("XLSX decode_rich");
        prop_assert_eq!(decoded.format, DocumentFormat::Xlsx);
        let DecodedContent::Workbook(out_sheets) = decoded.content else {
            prop_assert!(false, "expected Workbook");
            unreachable!();
        };
        prop_assert_eq!(out_sheets, sheets);
    }

    #[test]
    fn proptest_xls_workbook_roundtrip(sheets in arb_workbook()) {
        let payloads: Vec<LegacyXlsPayload> = sheets
            .iter()
            .map(|(name, cells)| LegacyXlsPayload {
                sheet_name: name.clone(),
                cells: cells.clone(),
            })
            .collect();
        let bytes = LegacyOle2Codec::pack_xls_multi_values(&payloads)
            .expect("XLS pack");
        let decoded = UniversalFormatConverter::decode_rich(&bytes, Some("prop.xls"))
            .expect("XLS decode_rich");
        prop_assert_eq!(decoded.format, DocumentFormat::Xls);
        let DecodedContent::Workbook(out_sheets) = decoded.content else {
            prop_assert!(false, "expected Workbook");
            unreachable!();
        };
        prop_assert_eq!(out_sheets, sheets);
    }

    #[test]
    fn proptest_ods_workbook_roundtrip(sheets in arb_workbook()) {
        let bytes = OdfCodec::pack_ods_multi_styled_with_cache(&sheets, &[], &[])
            .expect("ODS pack");
        let decoded = UniversalFormatConverter::decode_rich(&bytes, Some("prop.ods"))
            .expect("ODS decode_rich");
        prop_assert_eq!(decoded.format, DocumentFormat::Ods);
        let DecodedContent::Workbook(out_sheets) = decoded.content else {
            prop_assert!(false, "expected Workbook");
            unreachable!();
        };
        prop_assert_eq!(out_sheets, sheets);
    }

    #[test]
    fn proptest_pptx_rich_slides_roundtrip(deck in arb_slide_deck()) {
        let bytes = UniversalFormatConverter::encode_rich_slides(&deck, DocumentFormat::Pptx)
            .expect("PPTX encode_rich_slides");
        let (decoded, _, out_deck_opt) =
            UniversalFormatConverter::decode_rich_full(&bytes, Some("prop.pptx"))
                .expect("PPTX decode_rich_full");
        prop_assert_eq!(decoded.format, DocumentFormat::Pptx);
        let out_deck = out_deck_opt.expect("PPTX rich deck present");
        prop_assert_eq!(out_deck.slides.len(), deck.slides.len());
        for (orig_s, out_s) in deck.slides.iter().zip(out_deck.slides.iter()) {
            prop_assert_eq!(out_s.notes.trim(), orig_s.notes.trim());
            let orig_texts: Vec<&str> = orig_s.elements.iter().filter_map(|e| match e {
                SlideElement::TextBox { text, .. } => Some(text.as_str()),
                _ => None,
            }).collect();
            let out_texts: Vec<&str> = out_s.elements.iter().filter_map(|e| match e {
                SlideElement::TextBox { text, .. } => Some(text.as_str()),
                _ => None,
            }).collect();
            prop_assert_eq!(out_texts, orig_texts);
        }
    }

    #[test]
    fn proptest_odp_rich_slides_roundtrip(deck in arb_slide_deck()) {
        let bytes = UniversalFormatConverter::encode_rich_slides(&deck, DocumentFormat::Odp)
            .expect("ODP encode_rich_slides");
        let (decoded, _, out_deck_opt) =
            UniversalFormatConverter::decode_rich_full(&bytes, Some("prop.odp"))
                .expect("ODP decode_rich_full");
        prop_assert_eq!(decoded.format, DocumentFormat::Odp);
        let out_deck = out_deck_opt.expect("ODP rich deck present");
        prop_assert_eq!(out_deck.slides.len(), deck.slides.len());
        for (orig_s, out_s) in deck.slides.iter().zip(out_deck.slides.iter()) {
            prop_assert_eq!(out_s.notes.trim(), orig_s.notes.trim());
            let orig_texts: Vec<&str> = orig_s.elements.iter().filter_map(|e| match e {
                SlideElement::TextBox { text, .. } => Some(text.as_str()),
                _ => None,
            }).collect();
            let out_texts: Vec<&str> = out_s.elements.iter().filter_map(|e| match e {
                SlideElement::TextBox { text, .. } => Some(text.as_str()),
                _ => None,
            }).collect();
            prop_assert_eq!(out_texts, orig_texts);
        }
    }

    #[test]
    fn proptest_random_edit_sequence_multi_roundtrip(
        initial in arb_rich_document(),
        edits_phase1 in prop::collection::vec(arb_edit_op(), 1..=5),
        edits_phase2 in prop::collection::vec(arb_edit_op(), 1..=5),
        fmt in prop_oneof![
            Just(DocumentFormat::Docx),
            Just(DocumentFormat::Odt),
            Just(DocumentFormat::Hwpx),
            Just(DocumentFormat::Pages),
        ],
    ) {
        let mut model = initial;
        for op in &edits_phase1 {
            apply_edit_op(&mut model, op);
        }
        let saved1 = UniversalFormatConverter::encode_rich(&model, fmt, None)
            .expect("phase 1 encode_rich");
        let reopened1 = UniversalFormatConverter::decode_rich(&saved1, Some(fmt.extension()))
            .expect("phase 1 decode_rich");
        let DecodedContent::Document(mut reopened_doc) = reopened1.content else {
            prop_assert!(false, "expected Document after phase 1");
            unreachable!();
        };
        prop_assert_eq!(extract_block_texts(&reopened_doc), extract_block_texts(&model));
        prop_assert_eq!(
            extract_body_paragraph_bold_flags(&reopened_doc),
            extract_body_paragraph_bold_flags(&model)
        );

        for op in &edits_phase2 {
            apply_edit_op(&mut reopened_doc, op);
        }
        let saved2 = UniversalFormatConverter::encode_rich(&reopened_doc, fmt, None)
            .expect("phase 2 encode_rich");
        let reopened2 = UniversalFormatConverter::decode_rich(&saved2, Some(fmt.extension()))
            .expect("phase 2 decode_rich");
        let DecodedContent::Document(final_doc) = reopened2.content else {
            prop_assert!(false, "expected Document after phase 2");
            unreachable!();
        };
        prop_assert_eq!(extract_block_texts(&final_doc), extract_block_texts(&reopened_doc));
        prop_assert_eq!(
            extract_body_paragraph_bold_flags(&final_doc),
            extract_body_paragraph_bold_flags(&reopened_doc)
        );
    }

    #[test]
    fn proptest_arbitrary_bytes_fail_closed_without_panic(
        prefix in prop_oneof![
            Just(Vec::<u8>::new()),
            Just(b"PK\x03\x04".to_vec()),
            Just(b"\xD0\xCF\x11\xE0\xA1\xB1\x1A\xE1".to_vec()),
            Just(b"%PDF-1.7\n".to_vec()),
            Just(b"{\\rtf1 ".to_vec()),
        ],
        tail in prop::collection::vec(any::<u8>(), 0..=256),
        hint in prop_oneof![
            Just(None),
            Just(Some("in.docx")),
            Just(Some("in.doc")),
            Just(Some("in.xlsx")),
            Just(Some("in.xls")),
            Just(Some("in.pptx")),
            Just(Some("in.ppt")),
            Just(Some("in.odt")),
            Just(Some("in.ods")),
            Just(Some("in.odp")),
            Just(Some("in.rtf")),
            Just(Some("in.csv")),
            Just(Some("in.pages")),
            Just(Some("in.pdf")),
            Just(Some("in.hwpx")),
            Just(Some("in.hwp")),
        ],
    ) {
        let mut bytes = prefix;
        bytes.extend_from_slice(&tail);
        let _ = FormatDetector::detect(&bytes, hint);
        let _ = UniversalFormatConverter::decode_rich_full(&bytes, hint);
    }
}
