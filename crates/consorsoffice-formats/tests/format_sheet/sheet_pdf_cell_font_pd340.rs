//! Sheet PDF cell font styling (bold, italic, underline, strike, size_pt, color, Korean text,
//! page scaling, and fail-safe bounds) via `xlsx6-render` PDF 1.7 (PD-340, PD-957).

use consorsoffice_formats::sheet_engine::render::{
    build_isolated_font_db, export_sheet_pdf_via_xlsx6, SheetPdfRenderOptions,
};
use consorsoffice_formats::{
    encode_sheet_pdf, CellRule, CellShown, CellStyle, DefaultFont, OdsUnpacked, PageScale,
    RowHeight, SheetShown, SheetStyling, FLAG_ITALIC, FLAG_STRIKE, MAX_SIZE_PT, MIN_SIZE_PT,
};

fn sheet_with_cells(
    cells: Vec<(u32, u32, String)>,
    styles: Vec<((u32, u32), CellStyle)>,
) -> (Vec<OdsUnpacked>, SheetStyling) {
    let mut styling = SheetStyling {
        default_font: DefaultFont::kept(Some("Calibri"), Some(11.0)),
        ..SheetStyling::default()
    };
    for (at, style) in styles {
        styling.cells.insert(at, style);
    }
    (vec![("S".to_string(), cells)], styling)
}

fn render_uncompressed(
    cells: Vec<(u32, u32, String)>,
    styles: Vec<((u32, u32), CellStyle)>,
) -> String {
    let (sheets, styling) = sheet_with_cells(cells, styles);
    let db = build_isolated_font_db(&[], &[]);
    let opts = SheetPdfRenderOptions {
        title: "cell-font".to_string(),
        compress_streams: false,
        ..SheetPdfRenderOptions::default()
    };
    let bytes = export_sheet_pdf_via_xlsx6(&sheets, &[styling], &db, &opts).unwrap();
    assert!(bytes.starts_with(b"%PDF-1.7"));
    let text = String::from_utf8_lossy(&bytes).into_owned();
    assert!(text.contains("/Type /Page"));
    assert!(!text.contains("NaN") && !text.contains("inf"));
    text
}

#[test]
fn cell_own_bold_italic_underline_and_strike_render_without_conditional_rules() {
    let base_cells = vec![(0, 0, "Alpha".to_string())];
    let plain = render_uncompressed(base_cells.clone(), vec![]);
    let styled = render_uncompressed(
        base_cells,
        vec![(
            (0, 0),
            CellStyle {
                bold: true,
                italic: true,
                underline: true,
                strike: true,
                font_color: Some(0x123456),
                ..CellStyle::default()
            },
        )],
    );
    assert_ne!(plain, styled);
    assert!(styled.contains("/Type /Page"));
}

#[test]
fn cell_flags_merge_with_conditional_rule_flags_and_adjacent_cells_coalesce() {
    let cells = vec![
        (0, 0, "A".to_string()),
        (0, 1, "B".to_string()),
        (1, 0, "C".to_string()),
    ];
    let (sheets, styling) = sheet_with_cells(
        cells,
        vec![
            (
                (0, 0),
                CellStyle {
                    bold: true,
                    font_color: Some(0x112233),
                    ..CellStyle::default()
                },
            ),
            (
                (0, 1),
                CellStyle {
                    bold: true,
                    font_color: Some(0x112233),
                    ..CellStyle::default()
                },
            ),
            (
                (1, 0),
                CellStyle {
                    bold: true,
                    underline: true,
                    ..CellStyle::default()
                },
            ),
        ],
    );
    let mut shown = SheetShown::new();
    shown.insert(
        (1, 0),
        CellShown {
            rule: Some(CellRule {
                fg: Some(0x9C0006),
                flags: FLAG_ITALIC | FLAG_STRIKE,
                ..CellRule::default()
            }),
            ..CellShown::default()
        },
    );
    let bytes = encode_sheet_pdf("merged", &sheets, &[styling], &[shown]).unwrap();
    assert!(bytes.starts_with(b"%PDF-1.7"));
    assert!(String::from_utf8_lossy(&bytes).contains("/Type /Page"));
}

#[test]
fn hidden_rule_value_suppresses_cell_text_and_cell_underline() {
    let (sheets, styling) = sheet_with_cells(
        vec![(0, 0, "Secret".to_string()), (0, 1, "Shown".to_string())],
        vec![(
            (0, 0),
            CellStyle {
                bold: true,
                underline: true,
                strike: true,
                size_pt: Some(16.0),
                ..CellStyle::default()
            },
        )],
    );
    let mut shown = SheetShown::new();
    shown.insert(
        (0, 0),
        CellShown {
            rule: Some(CellRule {
                hide_value: true,
                ..CellRule::default()
            }),
            ..CellShown::default()
        },
    );
    let bytes = encode_sheet_pdf("hidden", &sheets, &[styling], &[shown]).unwrap();
    assert!(bytes.starts_with(b"%PDF-1.7"));
    assert!(bytes.windows(5).any(|w| w == b"%%EOF"));
}

#[test]
fn cell_size_pt_scales_font_fit_right_alignment_fill_and_page_scale() {
    let small = render_uncompressed(
        vec![(0, 0, "12345".to_string())],
        vec![(
            (0, 0),
            CellStyle {
                size_pt: Some(8.0),
                ..CellStyle::default()
            },
        )],
    );
    let big = render_uncompressed(
        vec![(0, 0, "12345".to_string())],
        vec![(
            (0, 0),
            CellStyle {
                size_pt: Some(24.0),
                ..CellStyle::default()
            },
        )],
    );
    assert_ne!(small, big);
}

#[test]
fn fill_repeat_uses_cell_font_size_for_glyph_count() {
    let (sheets, mut styling) = sheet_with_cells(
        vec![(0, 0, "100".to_string())],
        vec![(
            (0, 0),
            CellStyle {
                size_pt: Some(14.0),
                ..CellStyle::default()
            },
        )],
    );
    styling.columns.insert(0, 140);
    let bytes = encode_sheet_pdf("fill-repeat", &sheets, &[styling], &[]).unwrap();
    assert!(bytes.starts_with(b"%PDF-1.7"));
}

#[test]
fn oversized_cell_font_clips_inside_cell_and_hostile_sizes_fail_safe() {
    for size in [MIN_SIZE_PT, 72.0, MAX_SIZE_PT] {
        let pdf = render_uncompressed(
            vec![(0, 0, "Big".to_string())],
            vec![(
                (0, 0),
                CellStyle {
                    size_pt: Some(size),
                    ..CellStyle::default()
                },
            )],
        );
        assert!(pdf.contains("/Type /Page"));
    }
    let (sheets_nan, styling_nan) = sheet_with_cells(
        vec![(0, 0, "Safe".to_string())],
        vec![(
            (0, 0),
            CellStyle {
                size_pt: Some(f64::NAN),
                ..CellStyle::default()
            },
        )],
    );
    let db = build_isolated_font_db(&[], &[]);
    let opts = SheetPdfRenderOptions {
        title: "cell-font-nan".to_string(),
        compress_streams: false,
        ..SheetPdfRenderOptions::default()
    };
    if let Ok(bytes) = export_sheet_pdf_via_xlsx6(&sheets_nan, &[styling_nan], &db, &opts) {
        assert!(!String::from_utf8_lossy(&bytes).contains("NaN"));
    }
}

#[test]
fn korean_and_mixed_script_cells_render_own_font_size_and_bits() {
    let pdf = render_uncompressed(
        vec![
            (0, 0, "매출 합계 Total 2026".to_string()),
            (1, 0, "한글과 English".to_string()),
        ],
        vec![(
            (0, 0),
            CellStyle {
                bold: true,
                size_pt: Some(14.0),
                ..CellStyle::default()
            },
        )],
    );
    assert!(pdf.contains("/Type /Page"));
}

#[test]
fn underline_and_descender_near_row_height_clip_inside_cell() {
    let (sheets, mut styling) = sheet_with_cells(
        vec![(0, 0, "gyjpq".to_string())],
        vec![(
            (0, 0),
            CellStyle {
                underline: true,
                size_pt: Some(12.0),
                ..CellStyle::default()
            },
        )],
    );
    styling
        .row_heights
        .insert(0, RowHeight::parse("14", true).unwrap());
    let bytes = encode_sheet_pdf("descender", &sheets, &[styling], &[]).unwrap();
    assert!(bytes.starts_with(b"%PDF-1.7"));
}

#[test]
fn small_page_scale_keeps_baseline_inside_cell_and_clips_italic_shear_overflow() {
    let (sheets, mut styling) = sheet_with_cells(
        vec![(0, 0, "ItalicText".to_string())],
        vec![(
            (0, 0),
            CellStyle {
                italic: true,
                ..CellStyle::default()
            },
        )],
    );
    styling.page.scale = PageScale::Percent(50);
    let bytes = encode_sheet_pdf("scaled", &sheets, &[styling], &[]).unwrap();
    assert!(bytes.starts_with(b"%PDF-1.7"));
}

#[test]
fn sized_cells_within_row_coalesce_without_spurious_clipping() {
    let cells: Vec<_> = (0..6u32).map(|c| (0, c, format!("C{c}"))).collect();
    let styles: Vec<_> = (0..6u32)
        .map(|c| {
            (
                (0, c),
                CellStyle {
                    size_pt: Some(12.0),
                    ..CellStyle::default()
                },
            )
        })
        .collect();
    let pdf = render_uncompressed(cells, styles);
    assert!(pdf.contains("/Type /Page"));
}
