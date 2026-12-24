//! Cleanroom synthetic IWA parity and fail-closed security suite for the Pages codec:
//! merge-owner formula ASTs, line-spacing modes `0..=4`, equations, charts, tracked changes,
//! multi-section templates, columns, note numbering, page-layout mode, and adversarial budget
//! ceilings.

use crate::pages_fixture;

use consorsoffice_formats::{
    CellMerge, ConsorsOfficeError, DecodedContent, DocumentFormat, IeeeCrc32, RichAlignment,
    RichBlock, RichDocument, RichField, RichImage, RichLineSpacing, RichParagraph, RichTable,
    TableCellLink, UniversalFormatConverter,
};
use pages_fixture::{
    cat, f_bytes, f_f32, f_ref, f_str, f_varint, iwa_frame, pages_zip, pages_zip_with_data, record,
    utf16_len, varint, DocBuilder,
};

fn f_f64(num: u32, v: f64) -> Vec<u8> {
    let mut out = Vec::new();
    varint((u64::from(num) << 3) | 1, &mut out);
    out.extend_from_slice(&v.to_le_bytes());
    out
}

fn zigzag_encode(v: i64) -> u64 {
    ((v << 1) ^ (v >> 63)) as u64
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

fn decode_pages(bytes: &[u8], hint: &str) -> (RichDocument, Vec<String>) {
    let decoded = UniversalFormatConverter::decode_rich(bytes, Some(hint))
        .unwrap_or_else(|e| panic!("decode {hint} failed: {e:?}"));
    assert_eq!(decoded.format, DocumentFormat::Pages);
    let DecodedContent::Document(doc) = decoded.content else {
        panic!("expected document for {hint}");
    };
    (doc, decoded.warnings)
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

fn plain_storage(b: &mut DocBuilder, text: &str) -> u64 {
    b.add(2001, &DocBuilder::storage_payload(text, &[], &[], &[], &[]))
}

fn attach_single(b: &mut DocBuilder, drawable: u64) -> u64 {
    let att = b.attachment(drawable);
    b.add(
        2001,
        &DocBuilder::storage_payload("\u{FFFC}", &[], &[], &[], &[(0, Some(att))]),
    )
}

fn sgrid(rows: &[&[&str]]) -> Vec<Vec<String>> {
    rows.iter()
        .map(|r| r.iter().map(|c| (*c).to_string()).collect())
        .collect()
}

/// Builds a version-5 rich-text table from cell storage IDs, with optional `store.13` (`6007`)
/// merge region map and `model.47` merge-owner formula node lists (one list per formula pair).
fn build_rt_table(
    b: &mut DocBuilder,
    cell_rows: &[Vec<u64>],
    region_merges: &[(u32, u32, u32, u32)],
    owner_pair_node_lists: &[Vec<Vec<u8>>],
) -> u64 {
    let (rows, cols) = (cell_rows.len(), cell_rows[0].len());
    let (mut list_entries, mut row_infos, mut key) = (Vec::new(), Vec::new(), 1u32);
    for (r, row) in cell_rows.iter().enumerate() {
        let (mut buf, mut offs) = (Vec::new(), vec![0xFFu8; cols * 2]);
        for (c, &st_id) in row.iter().enumerate() {
            let payload = b.add(6218, &f_ref(1, st_id));
            list_entries.push(f_bytes(
                3,
                &cat(&[f_varint(1, u64::from(key)), f_ref(9, payload)]),
            ));
            offs[c * 2..c * 2 + 2].copy_from_slice(&(buf.len() as u16).to_le_bytes());
            let mut cell = vec![5u8, 9, 0, 0, 0, 0, 0, 0];
            cell.extend_from_slice(&0x10u32.to_le_bytes());
            cell.extend_from_slice(&key.to_le_bytes());
            buf.extend(cell);
            key += 1;
        }
        row_infos.push(f_bytes(
            5,
            &cat(&[f_varint(1, r as u64), f_bytes(6, &buf), f_bytes(7, &offs)]),
        ));
    }
    let tile = b.add(6002, &cat(&row_infos));
    let list = b.add(6005, &cat(&[f_varint(1, 9), cat(&list_entries)]));
    let tiles = cat(&[
        f_bytes(1, &cat(&[f_varint(1, 0), f_ref(2, tile)])),
        f_varint(2, 256),
    ]);
    let mut store = vec![f_bytes(3, &tiles)];
    if !region_merges.is_empty() {
        let ranges: Vec<Vec<u8>> = region_merges
            .iter()
            .map(|&(r, c, nr, nc)| {
                f_bytes(
                    1,
                    &cat(&[
                        f_varint(1, u64::from((r << 16) | c)),
                        f_varint(2, u64::from((nr << 16) | nc)),
                    ]),
                )
            })
            .collect();
        let map = b.add(6007, &cat(&ranges));
        store.push(f_ref(13, map));
    }
    store.push(f_ref(17, list));
    let mut model = vec![
        f_bytes(4, &cat(&store)),
        f_varint(6, rows as u64),
        f_varint(7, cols as u64),
    ];
    if !owner_pair_node_lists.is_empty() {
        let pairs: Vec<Vec<u8>> = owner_pair_node_lists
            .iter()
            .enumerate()
            .map(|(idx, nodes)| {
                let encoded_nodes: Vec<Vec<u8>> = nodes.iter().map(|n| f_bytes(1, n)).collect();
                let formula = f_bytes(1, &cat(&encoded_nodes));
                f_bytes(3, &cat(&[f_varint(1, idx as u64), f_bytes(2, &formula)]))
            })
            .collect();
        model.push(f_bytes(47, &f_bytes(2, &cat(&pairs))));
    }
    let model_id = b.add(6001, &cat(&model));
    b.add(6000, &f_ref(2, model_id))
}

fn plain_grid(b: &mut DocBuilder, rows: usize, cols: usize) -> Vec<Vec<u64>> {
    (0..rows)
        .map(|r| {
            (0..cols)
                .map(|c| plain_storage(b, &format!("R{r}C{c}")))
                .collect()
        })
        .collect()
}

// ---- 3. Merge-owner formula AST parity & precedence ----------------------------------------

#[test]
fn synthetic_merge_owner_formula_ast_colon_tract_and_single_cell_parity() {
    let colon_tract = cat(&[
        f_varint(1, 67),
        f_bytes(
            40,
            &cat(&[
                f_bytes(3, &cat(&[f_varint(1, 1), f_varint(2, 2)])),
                f_bytes(4, &cat(&[f_varint(1, 1), f_varint(2, 2)])),
            ]),
        ),
    ]);
    let single_pos = cat(&[
        f_varint(1, 36),
        f_bytes(26, &f_varint(1, zigzag_encode(2))),
        f_bytes(27, &f_varint(1, zigzag_encode(0))),
    ]);
    let single_neg = cat(&[
        f_varint(1, 36),
        f_bytes(26, &f_varint(1, zigzag_encode(-1))),
        f_bytes(27, &f_varint(1, zigzag_encode(0))),
    ]);

    // 1. Negative single-cell zigzag returns None so the following colon tract (1,1,2,2) decodes;
    //    positive single-cell zigzag (col=2, row=0) returns Some(1x1) first and shadows its tail.
    let mut b = DocBuilder::default();
    let cells = plain_grid(&mut b, 4, 4);
    let tbl = build_rt_table(
        &mut b,
        &cells,
        &[],
        &[
            vec![single_neg, colon_tract.clone()],
            vec![single_pos.clone(), colon_tract.clone()],
        ],
    );
    let st = attach_single(&mut b, tbl);
    let (doc, _) = decode_pages(&pages_zip(b.finish(st)), "owner-ast.pages");
    assert_eq!(
        all_tables(&doc)[0].merges,
        vec![CellMerge {
            row: 1,
            col: 1,
            row_span: 2,
            col_span: 2,
        }]
    );

    // Confirm positive single-cell zigzag truly shadowed the colon tract in a single formula pair.
    let mut b_pos = DocBuilder::default();
    let cells_pos = plain_grid(&mut b_pos, 4, 4);
    let tbl_pos = build_rt_table(
        &mut b_pos,
        &cells_pos,
        &[],
        &[vec![single_pos, colon_tract.clone()]],
    );
    let st_pos = attach_single(&mut b_pos, tbl_pos);
    let (doc_pos, _) = decode_pages(&pages_zip(b_pos.finish(st_pos)), "single-cell.pages");
    assert!(all_tables(&doc_pos)[0].merges.is_empty());

    // 2. Priority: store.13 (6007) wins over model.47 when valid merges exist.
    let mut b2 = DocBuilder::default();
    let cells2 = plain_grid(&mut b2, 4, 4);
    let tbl2 = build_rt_table(&mut b2, &cells2, &[(0, 0, 1, 2)], &[vec![colon_tract]]);
    let st2 = attach_single(&mut b2, tbl2);
    let (doc2, _) = decode_pages(&pages_zip(b2.finish(st2)), "merge-priority.pages");
    assert_eq!(
        all_tables(&doc2)[0].merges,
        vec![CellMerge {
            row: 0,
            col: 0,
            row_span: 1,
            col_span: 2,
        }]
    );
}

// ---- 4. Line-spacing modes 0..=4 and extended typography parity ----------------------------

#[test]
fn synthetic_line_spacing_modes_0_to_4_and_extended_typography_parity() {
    let mut b = DocBuilder::default();
    let ps = |b: &mut DocBuilder, mode: u64, amount: f32, extras: &[Vec<u8>]| -> u64 {
        let mut pbag = vec![f_bytes(13, &cat(&[f_varint(1, mode), f_f32(2, amount)]))];
        pbag.extend_from_slice(extras);
        b.add(
            2022,
            &cat(&[f_bytes(1, &f_str(2, "")), f_bytes(12, &cat(&pbag))]),
        )
    };
    let s0 = ps(
        &mut b,
        0,
        1.5,
        &[
            f_f32(7, 18.0),
            f_f32(11, 36.0),
            f_f32(19, 24.0),
            f_f32(20, 8.5),
            f_f32(21, 12.0),
        ],
    );
    let s0_one = ps(&mut b, 0, 1.0, &[]);
    let s1 = ps(&mut b, 1, 18.0, &[]);
    let s2 = ps(&mut b, 2, 14.5, &[]);
    let s3 = ps(&mut b, 3, 20.0, &[]);
    let s4 = ps(&mut b, 4, 6.0, &[]);
    let s4_zero = ps(&mut b, 4, 0.0, &[]);
    let c_pos = b.add(2021, &f_bytes(11, &cat(&[f_f32(3, 12.0), f_f32(27, 0.25)])));
    let c_neg = b.add(
        2021,
        &f_bytes(11, &cat(&[f_f32(3, 10.0), f_f32(27, -0.10)])),
    );

    let lines = ["M0", "M0Single", "M1", "M2", "M3", "M4", "M4Zero"];
    let (mut starts, mut pos) = (Vec::new(), 0u64);
    for l in lines {
        starts.push(pos);
        pos += utf16_len(l) + 1;
    }
    let st = b.add(
        2001,
        &DocBuilder::storage_payload(
            &lines.join("\n"),
            &[
                (starts[0], Some(s0)),
                (starts[1], Some(s0_one)),
                (starts[2], Some(s1)),
                (starts[3], Some(s2)),
                (starts[4], Some(s3)),
                (starts[5], Some(s4)),
                (starts[6], Some(s4_zero)),
            ],
            &[
                (starts[0], Some(c_pos)),
                (starts[1], Some(c_neg)),
                (starts[2], None),
            ],
            &[],
            &[],
        ),
    );
    let (doc, _) = decode_pages(&pages_zip(b.finish(st)), "typography.pages");
    let p = body_paragraphs(&doc);
    assert_eq!(p.len(), 7);
    assert_eq!(
        (
            p[0].line_spacing,
            p[0].first_line_indent_twips,
            p[0].left_indent_twips,
            p[0].right_indent_twips,
            p[0].space_before_twips,
            p[0].space_after_twips,
        ),
        (
            Some(RichLineSpacing::Multiple(150)),
            Some(360),
            Some(720),
            Some(480),
            Some(240),
            Some(170),
        )
    );
    assert_eq!(
        (p[0].runs[0].size_half_pt, p[0].runs[0].letter_spacing_twips),
        (Some(24), Some(60))
    );
    assert_eq!(
        (p[1].line_spacing, p[1].runs[0].letter_spacing_twips),
        (None, Some(-20))
    );
    assert_eq!(p[2].line_spacing, Some(RichLineSpacing::AtLeast(360)));
    assert_eq!(p[3].line_spacing, Some(RichLineSpacing::Exact(290)));
    assert_eq!(p[4].line_spacing, None);
    assert_eq!(p[5].line_spacing, Some(RichLineSpacing::Between(120)));
    assert_eq!(p[6].line_spacing, Some(RichLineSpacing::Between(0)));
}

#[test]
fn observed_pages_line_spacing_amounts_use_multiple_and_points() {
    // PD-649: local Pages templates store mode 2 with amount 16.0 on 9, 10, 12 and 14 pt
    // styles, and mode 0 with fractional multiples such as 1.1458334. Character properties
    // in those files carry baseline shift (14) and kerning (15) as float 0.0.
    let mut b = DocBuilder::default();
    let style = |b: &mut DocBuilder, mode: u64, amount: f32| {
        let spacing = cat(&[f_varint(1, mode), f_f32(2, amount)]);
        let char_props = cat(&[f_f32(3, 12.0), f_f32(14, 0.0), f_f32(15, 0.0)]);
        b.add(
            2022,
            &cat(&[
                f_bytes(1, &f_str(2, "")),
                f_bytes(11, &char_props),
                f_bytes(12, &cat(&[f_bytes(13, &spacing)])),
            ]),
        )
    };
    let body = style(&mut b, 0, 1.1458334);
    let info = style(&mut b, 2, 16.0);
    let st = b.add(
        2001,
        &DocBuilder::storage_payload(
            "Body\nInfo",
            &[(0, Some(body)), (5, Some(info))],
            &[],
            &[],
            &[],
        ),
    );
    let (doc, _) = decode_pages(&pages_zip(b.finish(st)), "observed.pages");
    let p = body_paragraphs(&doc);
    assert_eq!(p.len(), 2);
    assert_eq!(p[0].line_spacing, Some(RichLineSpacing::Multiple(115)));
    assert_eq!(p[1].line_spacing, Some(RichLineSpacing::Exact(320)));
    assert!(p[0].runs[0].advanced.is_none());
}

// ---- 5. Equations, charts, tracked changes, sections, columns, notes, page-layout ----------

#[test]
fn synthetic_equations_charts_changes_sections_and_numbering_parity() {
    let mut b = DocBuilder::default();
    let png_bytes = minimal_png(12, 10);
    let data_id = 777u64;
    b.add_with_id(
        2,
        11006,
        &f_bytes(
            4,
            &cat(&[
                f_varint(1, data_id),
                f_str(3, "cell.png"),
                f_str(4, "cell.png"),
            ]),
        ),
    );

    // Equations: 3005 ext 100 (mixed-case MathML + ANNOTATION), ext 102 (nested proto), 2015.
    let eq_m = b.add(
        3005,
        &f_str(
            100,
            "<MATH><mi>a</mi><mo>+</mo><mi>b</mi><ANNOTATION>ignored</ANNOTATION></MATH>",
        ),
    );
    let att_eq_m = b.attachment(eq_m);
    let eq_n = b.add(3005, &f_bytes(102, &f_str(1, r"\frac{1}{2}")));
    let att_eq_n = b.attachment(eq_n);
    let eq_2015 = b.add(2015, &f_str(2, "E = mc^2"));

    // Table with inline cell equation, cell image, and cell hyperlink.
    let cell_eq_obj = b.add(2015, &f_str(3, "x^2 + y^2"));
    let cell_eq_st = attach_single(&mut b, cell_eq_obj);
    let cell_img_obj = b.add(3005, &f_bytes(11, &f_varint(1, data_id)));
    let cell_img_st = attach_single(&mut b, cell_img_obj);
    let cell_hl = b.add(2032, &f_str(2, "https://example.org/docs"));
    let cell_hl_st = b.add(
        2001,
        &cat(&[
            f_varint(1, 5),
            f_str(3, "Visit Docs"),
            f_bytes(11, &DocBuilder::attr_table(&[(0, Some(cell_hl))])),
        ]),
    );
    let rich_tbl = build_rt_table(
        &mut b,
        &[vec![cell_eq_st, cell_img_st, cell_hl_st]],
        &[],
        &[],
    );
    let att_tbl = b.attachment(rich_tbl);

    // Charts: 5021 (type 3, 0-byte blank cell, num/date/legacy-date/duration) + legacy 5000/5002.
    let title_st = plain_storage(&mut b, "추이");
    let row0 = cat(&[
        f_bytes(1, &f_f64(1, 42.5)),
        f_bytes(1, &[]),
        f_bytes(1, &f_f64(4, 0.0)),
        f_bytes(1, &f_f64(3, 90.0)),
    ]);
    let row1 = cat(&[
        f_bytes(1, &f_f64(1, 100.0)),
        f_bytes(1, &[]),
        f_bytes(1, &f_f64(2, 86_400.0)),
        f_bytes(1, &f_f64(3, 12.5)),
    ]);
    let grid_5021 = cat(&[
        f_str(1, "R1"),
        f_str(1, "R2"),
        f_str(2, "Num"),
        f_str(2, "Blank"),
        f_str(2, "Date"),
        f_str(2, "Dur"),
        f_bytes(3, &row0),
        f_bytes(3, &row1),
    ]);
    let c5021 = b.add(
        5021,
        &cat(&[
            f_ref(10, title_st),
            f_bytes(10000, &cat(&[f_varint(1, 3), f_bytes(7, &grid_5021)])),
        ]),
    );
    let att_c5021 = b.attachment(c5021);
    let grid_5002 = b.add(
        5002,
        &cat(&[
            f_str(1, "CatA"),
            f_str(2, "Val"),
            f_bytes(3, &f_bytes(1, &f_f64(1, 7.0))),
        ]),
    );
    let c5000 = b.add(5000, &cat(&[f_varint(1, 2), f_ref(7, grid_5002)]));
    let att_c5000 = b.attachment(c5000);

    // Tracked changes: 212 author (insertion) and 2061 deprecated author (deletion).
    let auth_ins = b.add(212, &f_str(1, "김작성"));
    let sess_ins = b.add(2062, &f_ref(2, auth_ins));
    let chg_ins = b.add(2060, &cat(&[f_varint(1, 1), f_ref(2, sess_ins)]));
    let auth_del = b.add(2061, &f_str(1, "이검토"));
    let sess_del = b.add(2062, &f_ref(2, auth_del));
    let chg_del = b.add(2060, &cat(&[f_varint(1, 2), f_ref(2, sess_del)]));

    // Multi-section 10011 + 10143 3-zone strips + 2043 page number/count.
    let (hl, hc, hr) = (
        plain_storage(&mut b, "L-Hdr"),
        plain_storage(&mut b, "C-Hdr"),
        plain_storage(&mut b, "R-Hdr"),
    );
    let pnum = b.add(2043, &f_bytes(1, &f_varint(2, 0)));
    let pcnt = b.add(2043, &f_bytes(1, &f_varint(2, 1)));
    let ftr = b.add(
        2001,
        &DocBuilder::storage_payload(
            "P \u{FFFC}/\u{FFFC}",
            &[],
            &[],
            &[],
            &[(2, Some(pnum)), (4, Some(pcnt))],
        ),
    );
    let odd_tpl = b.add(
        10143,
        &cat(&[
            f_ref(1, hl),
            f_ref(1, hc),
            f_ref(1, hr),
            f_ref(2, 0),
            f_ref(2, 0),
            f_ref(2, ftr),
        ]),
    );
    let mut hdr_tpl = |text: &str| {
        let s = plain_storage(&mut b, text);
        b.add(10143, &f_ref(1, s))
    };
    let first_tpl = hdr_tpl("First-Hdr");
    let even_tpl = hdr_tpl("Even-Hdr");
    let skip_tpl = hdr_tpl("ShouldNotAppear");
    let sec2_tpl = hdr_tpl("Sec2-Hdr");
    let sec0 = b.add(
        10011,
        &cat(&[
            f_varint(18, 1),
            f_varint(19, 1),
            f_ref(23, first_tpl),
            f_ref(24, even_tpl),
            f_ref(25, odd_tpl),
        ]),
    );
    let sec1 = b.add(10011, &cat(&[f_varint(17, 1), f_ref(25, skip_tpl)]));
    let sec2 = b.add(10011, &cat(&[f_varint(17, 0), f_ref(25, sec2_tpl)]));

    // Column styles (2024): equal 2-col, unequal 3-col, and child with columns_null = 1.
    let col_eq = b.add(
        2024,
        &f_bytes(
            11,
            &f_bytes(7, &f_bytes(1, &cat(&[f_varint(1, 2), f_f32(2, 0.05)]))),
        ),
    );
    let col_uneq = b.add(
        2024,
        &f_bytes(
            11,
            &f_bytes(
                7,
                &f_bytes(
                    2,
                    &cat(&[
                        f_f32(1, 0.30),
                        f_bytes(2, &cat(&[f_f32(1, 0.04), f_f32(2, 0.30)])),
                        f_bytes(2, &cat(&[f_f32(1, 0.04), f_f32(2, 0.32)])),
                    ]),
                ),
            ),
        ),
    );
    let col_null = b.add(
        2024,
        &cat(&[f_bytes(1, &f_ref(3, col_eq)), f_bytes(11, &f_varint(6, 1))]),
    );

    let paras = [
        "Eq: \u{FFFC} | \u{FFFC} | \u{FFFC}",
        "Keep INSERTED REMOVED end",
        "SingleCol",
        "\u{FFFC}",
        "\u{FFFC}",
        "\u{FFFC}",
    ];
    let (mut starts, mut off) = (Vec::new(), 0u64);
    for p in paras {
        starts.push(off);
        off += utf16_len(p) + 1;
    }
    let body_st = b.add(
        2001,
        &cat(&[
            f_varint(1, 0),
            f_str(3, &paras.join("\n")),
            f_bytes(
                9,
                &DocBuilder::attr_table(&[
                    (starts[0] + 4, Some(att_eq_m)),
                    (starts[0] + 8, Some(att_eq_n)),
                    (starts[0] + 12, Some(eq_2015)),
                    (starts[3], Some(att_tbl)),
                    (starts[4], Some(att_c5021)),
                    (starts[5], Some(att_c5000)),
                ]),
            ),
            f_bytes(
                12,
                &DocBuilder::attr_table(&[
                    (starts[0], Some(col_eq)),
                    (starts[1], Some(col_uneq)),
                    (starts[2], Some(col_null)),
                ]),
            ),
            f_bytes(
                17,
                &DocBuilder::attr_table(&[
                    (0, Some(sec0)),
                    (starts[1], Some(sec1)),
                    (starts[2], Some(sec2)),
                ]),
            ),
            f_bytes(
                21,
                &DocBuilder::attr_table(&[(starts[1] + 5, Some(chg_ins)), (starts[1] + 13, None)]),
            ),
            f_bytes(
                22,
                &DocBuilder::attr_table(&[(starts[1] + 14, Some(chg_del)), (starts[1] + 22, None)]),
            ),
        ]),
    );
    let pkg = pages_zip_with_data(
        b.finish(body_st),
        vec![("Data/cell.png".to_string(), png_bytes)],
    );
    let (doc, _) = decode_pages(&pkg, "rich.pages");

    let bp = body_paragraphs(&doc);
    assert_eq!(bp[0].plain_text(), r"Eq: a+b | \frac{1}{2} | E = mc^2");
    assert!(!bp[0].plain_text().contains("ignored"));
    assert_eq!(bp[1].plain_text(), "Keep INSERTED end");
    assert!(bp[0]
        .columns
        .is_some_and(|c| c.count == 2 && c.equal && c.gap_twips > 0));
    assert!(bp[1]
        .columns
        .is_some_and(|c| c.count == 3 && !c.equal && c.gap_twips > 0));
    assert_eq!(bp[2].columns, None);

    let tables = all_tables(&doc);
    assert_eq!(tables.len(), 3);
    assert_eq!(
        (tables[0].rows[0][0].as_str(), tables[0].rows[0][2].as_str()),
        ("x^2 + y^2", "Visit Docs")
    );
    assert_eq!(
        tables[0].links,
        vec![TableCellLink {
            row: 0,
            col: 2,
            start: 0,
            end: 10,
            url: "https://example.org/docs".to_string(),
        }]
    );
    assert_eq!(
        (all_images(&doc).len(), all_images(&doc)[0].width_px()),
        (1, 12)
    );
    assert_eq!(
        tables[1].rows,
        sgrid(&[
            &["", "Num", "Blank", "Date", "Dur"],
            &["R1", "42.5", "", "2001-01-01", "90s"],
            &["R2", "100", "", "2001-01-02", "12.5s"],
        ])
    );
    assert_eq!(tables[2].rows, sgrid(&[&["", "Val"], &["CatA", "7"]]));

    let all_text: Vec<String> = all_paragraphs(&doc)
        .iter()
        .map(|p| p.plain_text())
        .collect();
    for expected in [
        "차트: 추이 (꺾은선형)",
        "차트 (가로 막대형)",
        "[삽입 · 김작성] INSERTED",
        "[삭제 · 이검토] REMOVED",
        "[첫 쪽] First-Hdr",
        "[짝수 쪽] Even-Hdr",
        "Sec2-Hdr",
    ] {
        assert!(
            all_text.iter().any(|t| t == expected),
            "missing {expected:?}"
        );
    }
    assert!(!all_text.iter().any(|t| t.contains("ShouldNotAppear")));
    assert!(doc.page_frame.first_page_different && doc.page_frame.even_odd_different);
    assert_eq!(
        doc.page_frame
            .header
            .iter()
            .map(|p| (p.alignment, p.plain_text()))
            .collect::<Vec<_>>(),
        vec![
            (Some(RichAlignment::Left), "L-Hdr".to_string()),
            (Some(RichAlignment::Center), "C-Hdr".to_string()),
            (Some(RichAlignment::Right), "R-Hdr".to_string()),
        ]
    );
    assert_eq!(
        doc.page_frame.footer[0]
            .runs
            .iter()
            .filter_map(|r| r.field)
            .collect::<Vec<_>>(),
        vec![RichField::PageNumber, RichField::TotalPages]
    );

    // 10012 note formats (0..=4), endnote heading, per-section/per-page restarts, BODY=0 mode.
    for (fmt_code, (l1, l2)) in [
        (0u64, ("1", "2")),
        (1, ("i", "ii")),
        (2, ("*", "†")),
        (3, ("１", "２")),
        (4, ("一", "二")),
    ] {
        let mut nb = DocBuilder::default();
        let (s1, s2) = (
            plain_storage(&mut nb, "First"),
            plain_storage(&mut nb, "Second"),
        );
        let (fn1, fn2) = (nb.add(2008, &f_ref(2, s1)), nb.add(2008, &f_ref(2, s2)));
        let st = nb.add(
            2001,
            &cat(&[
                f_varint(1, 0),
                f_str(3, "A\u{E} B\u{E}"),
                f_bytes(
                    16,
                    &DocBuilder::attr_table(&[(1, Some(fn1)), (4, Some(fn2))]),
                ),
            ]),
        );
        let settings = nb.add(
            10012,
            &cat(&[f_varint(1, 1), f_varint(30, 1), f_varint(31, fmt_code)]),
        );
        nb.add_with_id(1, 10000, &cat(&[f_ref(4, st), f_ref(7, settings)]));
        let (ndoc, _) = decode_pages(&pages_zip(iwa_frame(&nb.records, false)), "notes.pages");
        let lines: Vec<String> = all_paragraphs(&ndoc)
            .iter()
            .map(|p| p.plain_text())
            .collect();
        assert_eq!(lines[0], format!("A{l1} B{l2}"));
        assert!(
            lines.contains(&"미주".to_string())
                && lines.contains(&format!("{l1} First"))
                && lines.contains(&format!("{l2} Second"))
        );
    }
    for (mode, body_text, sec_offs) in [
        (2u64, "S0\u{E}\u{0004}S1\u{E}", Some((0u64, 4u64))),
        (1u64, "P1\u{E}\u{000C}P2\u{E}", None),
    ] {
        let mut rb = DocBuilder::default();
        let (st1, st2) = (plain_storage(&mut rb, "N1"), plain_storage(&mut rb, "N2"));
        let (n1, n2) = (rb.add(2008, &f_ref(2, st1)), rb.add(2008, &f_ref(2, st2)));
        let mut parts = vec![
            f_varint(1, 0),
            f_str(3, body_text),
            f_bytes(16, &DocBuilder::attr_table(&[(2, Some(n1)), (6, Some(n2))])),
        ];
        if let Some((a, c)) = sec_offs {
            let (s0, s1) = (rb.add(10011, &[]), rb.add(10011, &[]));
            parts.push(f_bytes(
                17,
                &DocBuilder::attr_table(&[(a, Some(s0)), (c, Some(s1))]),
            ));
        }
        let st = rb.add(2001, &cat(&parts));
        let settings = rb.add(10012, &cat(&[f_varint(1, 1), f_varint(32, mode)]));
        rb.add_with_id(1, 10000, &cat(&[f_ref(4, st), f_ref(7, settings)]));
        let (rdoc, _) = decode_pages(&pages_zip(iwa_frame(&rb.records, false)), "restart.pages");
        let lines: Vec<String> = all_paragraphs(&rdoc)
            .iter()
            .map(|p| p.plain_text())
            .collect();
        assert!(lines.contains(&"1 N1".to_string()) && lines.contains(&"1 N2".to_string()));
    }

    // BODY = 0 page-layout mode: floating drawables (`10010` -> page group -> field 4 wrapper).
    let mut pb = DocBuilder::default();
    let empty_body = plain_storage(&mut pb, "");
    let shape_at = |pb: &mut DocBuilder, x: f32, y: f32, label: &str| -> u64 {
        let st = plain_storage(pb, label);
        let geom = f_bytes(1, &f_bytes(1, &cat(&[f_f32(1, x), f_f32(2, y)])));
        pb.add(2011, &cat(&[geom, f_ref(2, st)]))
    };
    let lower = shape_at(&mut pb, 200.0, 120.0, "SecondBox");
    let upper = shape_at(&mut pb, 40.0, 20.0, "FirstBox");
    pb.add(
        10010,
        &f_bytes(
            1,
            &cat(&[
                f_varint(1, 0),
                f_bytes(4, &f_ref(1, lower)),
                f_bytes(4, &f_ref(1, upper)),
            ]),
        ),
    );
    let settings = pb.add(10012, &f_varint(1, 0));
    pb.add_with_id(1, 10000, &cat(&[f_ref(4, empty_body), f_ref(7, settings)]));
    let (pdoc, pwarn) = decode_pages(&pages_zip(iwa_frame(&pb.records, false)), "layout.pages");
    assert!(pwarn.iter().any(|w| w.contains("쪽 배치 문서입니다.")));
    assert_eq!(
        body_paragraphs(&pdoc)
            .iter()
            .map(|p| p.plain_text())
            .collect::<Vec<_>>(),
        ["FirstBox", "SecondBox"]
    );
}

// ---- 6. Fail-closed malicious input ceilings -----------------------------------------------

#[test]
fn cleanroom_malicious_inputs_fail_closed() {
    let finish_raw = |b: DocBuilder, st: u64| {
        pages_zip(iwa_frame(
            &cat(&[b.records, record(1, 10000, &f_ref(4, st))]),
            false,
        ))
    };

    // 1. Oversized equation payload (> 64 KiB) on 3005 ext 100 and standalone 2015.
    let huge_eq = vec![b'x'; 64 * 1024 + 1];
    for standalone in [false, true] {
        let mut b = DocBuilder::default();
        let st = if standalone {
            let eq = b.add(2015, &f_bytes(2, &huge_eq));
            b.add(
                2001,
                &DocBuilder::storage_payload("\u{FFFC}", &[], &[], &[], &[(0, Some(eq))]),
            )
        } else {
            let img = b.add(3005, &f_bytes(100, &huge_eq));
            attach_single(&mut b, img)
        };
        assert!(matches!(
            UniversalFormatConverter::decode_rich(&finish_raw(b, st), Some("huge-eq.pages")),
            Err(ConsorsOfficeError::ResourceBudgetExceeded(_))
        ));
    }

    // 2. Unsafe cell hyperlink URLs are excluded and never leaked into RichTable::links.
    let long_url = format!("https://example.org/{}", "a".repeat(4096));
    let urls = [
        "javascript:alert(1)",
        "file:///etc/passwd",
        "https:///empty-host",
        "https://example.org/\x07bad",
        long_url.as_str(),
        "https://example.org/safe",
    ];
    let mut b = DocBuilder::default();
    let cell_sts: Vec<u64> = urls
        .iter()
        .map(|url| {
            let hl = b.add(2032, &f_str(2, url));
            b.add(
                2001,
                &cat(&[
                    f_varint(1, 5),
                    f_str(3, "click"),
                    f_bytes(11, &DocBuilder::attr_table(&[(0, Some(hl))])),
                ]),
            )
        })
        .collect();
    let tbl = build_rt_table(&mut b, &[cell_sts], &[], &[]);
    let st = attach_single(&mut b, tbl);
    let (doc, warnings) = decode_pages(&pages_zip(b.finish(st)), "unsafe-cell-links.pages");
    assert_eq!(
        all_tables(&doc)[0].links,
        vec![TableCellLink {
            row: 0,
            col: 5,
            start: 0,
            end: 5,
            url: "https://example.org/safe".to_string(),
        }]
    );
    assert!(warnings
        .iter()
        .any(|w| w.contains("허용되지 않는 형식의 하이퍼링크 주소") && w.contains("5개")));

    // 3. Cell mark table > 50,000 entries and 4. INSERTION_TABLE > 50,000 with empty DELETION_TABLE.
    let over_cap_table = || {
        let entry = f_bytes(1, &f_varint(1, 0));
        let mut buf = Vec::with_capacity(entry.len() * 50_001);
        for _ in 0..50_001 {
            buf.extend_from_slice(&entry);
        }
        buf
    };
    {
        let mut b = DocBuilder::default();
        let cell_st = b.add(
            2001,
            &cat(&[
                f_varint(1, 5),
                f_str(3, "cell"),
                f_bytes(11, &over_cap_table()),
            ]),
        );
        let tbl = build_rt_table(&mut b, &[vec![cell_st]], &[], &[]);
        let st = attach_single(&mut b, tbl);
        assert!(matches!(
            UniversalFormatConverter::decode_rich(&finish_raw(b, st), Some("cell-marks-cap.pages")),
            Err(ConsorsOfficeError::ResourceBudgetExceeded(_))
        ));
    }
    {
        let mut b = DocBuilder::default();
        let st = b.add(
            2001,
            &cat(&[
                f_varint(1, 0),
                f_str(3, "body"),
                f_bytes(21, &over_cap_table()),
            ]),
        );
        assert!(matches!(
            UniversalFormatConverter::decode_rich(&finish_raw(b, st), Some("ins-cap.pages")),
            Err(ConsorsOfficeError::ResourceBudgetExceeded(_))
        ));
    }
}
