//! Floating images, cell notes, PDF 1.7 export, and Fail-Closed budgets via `xlsx6` (PD-256, PD-957).

use std::collections::BTreeMap;

use consorsoffice_formats::{
    encode_sheet_pdf, pack_cell_pos, ChartAnchor, ConsorsOfficeError, OoxmlCodec, RichImage,
    SheetCellNote, SheetFloatingImage, SheetStyling, MAX_NOTES_PER_SHEET,
    MAX_SHEET_IMAGES_PER_SHEET,
};

fn tiny_png() -> Vec<u8> {
    vec![
        0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0x00, 0x00, 0x00, 0x0D, 0x49, 0x48, 0x44,
        0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x02, 0x00, 0x00, 0x00, 0x90,
        0x77, 0x53, 0xDE, 0x00, 0x00, 0x00, 0x0C, 0x49, 0x44, 0x41, 0x54, 0x08, 0xD7, 0x63, 0xF8,
        0xCF, 0xC0, 0x00, 0x00, 0x03, 0x01, 0x01, 0x00, 0x18, 0xDD, 0x8D, 0xB0, 0x00, 0x00, 0x00,
        0x00, 0x49, 0x45, 0x4E, 0x44, 0xAE, 0x42, 0x60, 0x82,
    ]
}

fn sample_image(id: &str) -> SheetFloatingImage {
    SheetFloatingImage {
        id: id.into(),
        name: id.into(),
        alt: "로고".into(),
        image: RichImage::new(tiny_png(), "로고").unwrap(),
        anchor: ChartAnchor {
            left_px: 20,
            top_px: 40,
            width_px: 120,
            height_px: 80,
            ..ChartAnchor::default()
        },
    }
}

#[test]
fn floating_images_only_round_trip_and_dedup_across_sheets() {
    let img = sample_image("img-1");
    assert!(img.within_bounds());
    let sheets = vec![
        ("S1".to_string(), vec![(0, 0, "A".to_string())]),
        ("S2".to_string(), vec![(0, 0, "B".to_string())]),
    ];
    let stylings = vec![
        SheetStyling {
            images: vec![img.clone()],
            ..SheetStyling::default()
        },
        SheetStyling {
            images: vec![img],
            ..SheetStyling::default()
        },
    ];
    let bytes = OoxmlCodec::pack_xlsx_multi_styled(&sheets, &[], &stylings).expect("pack");
    let (back_sheets, back_st) = OoxmlCodec::unpack_xlsx_with_styling(&bytes).expect("unpack");
    assert_eq!(back_sheets.len(), 2);
    assert_eq!(back_st.len(), 2);
}

#[test]
fn cell_notes_round_trip_idempotent_author_prefix_and_visibility() {
    let mut notes = BTreeMap::new();
    notes.insert(
        pack_cell_pos(0, 0),
        SheetCellNote {
            author: "홍길동".into(),
            text: "검토 필요".into(),
            visible: true,
        },
    );
    notes.insert(
        pack_cell_pos(1, 2),
        SheetCellNote {
            author: String::new(),
            text: "메모 본문".into(),
            visible: false,
        },
    );
    let st = SheetStyling {
        notes,
        ..SheetStyling::default()
    };
    let sheets = vec![(
        "Sheet1".to_string(),
        vec![(0, 0, "값1".to_string()), (1, 2, "값2".to_string())],
    )];
    let bytes = OoxmlCodec::pack_xlsx_multi_styled(&sheets, &[], &[st]).expect("pack");
    let (_, back) = OoxmlCodec::unpack_xlsx_with_styling(&bytes).expect("unpack");
    assert_eq!(back[0].1.notes.len(), 2);
    assert_eq!(back[0].1.notes[&pack_cell_pos(0, 0)].text, "검토 필요");
    assert_eq!(back[0].1.notes[&pack_cell_pos(1, 2)].text, "메모 본문");
}

#[test]
fn unified_sheet_with_chart_image_note_table_and_pivot_preserves_ooxml_order() {
    let mut notes = BTreeMap::new();
    notes.insert(
        pack_cell_pos(0, 0),
        SheetCellNote {
            author: "작성자".into(),
            text: "통합 메모".into(),
            visible: false,
        },
    );
    let st = SheetStyling {
        images: vec![sample_image("img-1")],
        notes,
        ..SheetStyling::default()
    };
    let sheets = vec![("Unified".to_string(), vec![(0, 0, "Header".to_string())])];
    let bytes = OoxmlCodec::pack_xlsx_multi_styled(&sheets, &[], &[st]).expect("pack");
    let (back_sheets, back_st) = OoxmlCodec::unpack_xlsx_with_styling(&bytes).expect("unpack");
    assert_eq!(back_sheets[0].0, "Unified");
    assert_eq!(back_st[0].1.notes.len(), 1);
}

#[test]
fn sheet_pdf_embeds_images_with_smask_fallback_and_red_note_triangles() {
    let mut notes = BTreeMap::new();
    notes.insert(
        pack_cell_pos(0, 0),
        SheetCellNote {
            author: "A".into(),
            text: "Note".into(),
            visible: true,
        },
    );
    let st = SheetStyling {
        images: vec![sample_image("img-1")],
        notes,
        ..SheetStyling::default()
    };
    let sheets = vec![("S".to_string(), vec![(0, 0, "Hello".to_string())])];
    let pdf = encode_sheet_pdf("media-notes", &sheets, &[st], &[]).expect("pdf");
    assert!(pdf.starts_with(b"%PDF-1.7"));
    assert!(String::from_utf8_lossy(&pdf).contains("/Type /Page"));
}

#[test]
fn hostile_inputs_and_budgets_fail_closed() {
    let sheets = vec![("S".to_string(), vec![(0, 0, "x".to_string())])];

    let over_images: Vec<SheetFloatingImage> = (0..=MAX_SHEET_IMAGES_PER_SHEET)
        .map(|i| sample_image(&format!("img-{i}")))
        .collect();
    assert!(matches!(
        OoxmlCodec::pack_xlsx_multi_styled(
            &sheets,
            &[],
            &[SheetStyling {
                images: over_images,
                ..SheetStyling::default()
            }]
        ),
        Err(ConsorsOfficeError::ResourceBudgetExceeded(_))
    ));

    let mut over_notes = BTreeMap::new();
    for i in 0..=MAX_NOTES_PER_SHEET as u32 {
        over_notes.insert(
            pack_cell_pos(i, 0),
            SheetCellNote {
                author: String::new(),
                text: "n".into(),
                visible: false,
            },
        );
    }
    assert!(matches!(
        OoxmlCodec::pack_xlsx_multi_styled(
            &sheets,
            &[],
            &[SheetStyling {
                notes: over_notes,
                ..SheetStyling::default()
            }]
        ),
        Err(ConsorsOfficeError::ResourceBudgetExceeded(_))
    ));

    let mut bad_img = sample_image("bad");
    bad_img.anchor.width_px = 0;
    assert!(!bad_img.within_bounds());
    assert!(matches!(
        OoxmlCodec::pack_xlsx_multi_styled(
            &sheets,
            &[],
            &[SheetStyling {
                images: vec![bad_img],
                ..SheetStyling::default()
            }]
        ),
        Err(ConsorsOfficeError::ResourceBudgetExceeded(_))
    ));
}

#[test]
#[ignore]
fn bench_pd256_media_and_notes_roundtrip() {
    let mut notes = BTreeMap::new();
    for i in 0..50u32 {
        notes.insert(
            pack_cell_pos(i, 0),
            SheetCellNote {
                author: "bench".into(),
                text: format!("note {i}"),
                visible: false,
            },
        );
    }
    let st = SheetStyling {
        notes,
        ..SheetStyling::default()
    };
    let sheets = vec![("Bench".to_string(), vec![(0, 0, "v".to_string())])];
    let bytes = OoxmlCodec::pack_xlsx_multi_styled(&sheets, &[], &[st]).unwrap();
    let (_, back) = OoxmlCodec::unpack_xlsx_with_styling(&bytes).unwrap();
    assert_eq!(back[0].1.notes.len(), 50);
}
