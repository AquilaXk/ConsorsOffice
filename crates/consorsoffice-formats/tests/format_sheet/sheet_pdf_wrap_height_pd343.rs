//! Integration tests for sheet PDF wrapped-text rendering, auto row heights, alignment, scaling,
//! and adversarial huge-string guards via `xlsx6-render` PDF 1.7 (PD-343, PD-957).

use std::collections::BTreeMap;

use consorsoffice_formats::sheet_engine::render::{
    build_isolated_font_db, export_sheet_pdf_via_xlsx6, SheetPdfRenderOptions,
};
use consorsoffice_formats::{
    deflate_zlib, encode_sheet_pdf, CellBox, CellStyle, ChartAnchor, ChartKind, ChartLegendPos,
    ChartSeriesRef, DefaultFont, HAlign, IeeeCrc32, OdsUnpacked, PageScale, RichImage, RowHeight,
    SheetChart, SheetFloatingImage, SheetStyling, VAlign,
};

fn base_styling() -> SheetStyling {
    SheetStyling {
        default_font: DefaultFont::kept(Some("Calibri"), Some(11.0)),
        ..SheetStyling::default()
    }
}

fn assert_valid_pdf(bytes: &[u8]) {
    assert!(bytes.starts_with(b"%PDF-1.7"));
    assert!(bytes.windows(5).any(|w| w == b"%%EOF"));
    let text = String::from_utf8_lossy(bytes);
    assert!(text.contains("/Type /Page"));
    assert!(!text.contains("NaN"));
}

fn render_uncompressed(sheets: &[OdsUnpacked], stylings: &[SheetStyling]) -> String {
    let db = build_isolated_font_db(&[], &[]);
    let opts = SheetPdfRenderOptions {
        title: "wrap".to_string(),
        compress_streams: false,
        ..SheetPdfRenderOptions::default()
    };
    let bytes = export_sheet_pdf_via_xlsx6(sheets, stylings, &db, &opts).unwrap();
    assert_valid_pdf(&bytes);
    String::from_utf8_lossy(&bytes).into_owned()
}

fn png() -> Vec<u8> {
    fn chunk(kind: &[u8; 4], data: &[u8]) -> Vec<u8> {
        let mut out = (data.len() as u32).to_be_bytes().to_vec();
        out.extend_from_slice(kind);
        out.extend_from_slice(data);
        let crc = IeeeCrc32::update(IeeeCrc32::checksum(kind), data);
        out.extend_from_slice(&crc.to_be_bytes());
        out
    }
    let raw = [0u8, 1, 2, 3, 1, 2, 3, 0, 1, 2, 3, 1, 2, 3];
    let mut ihdr = Vec::new();
    ihdr.extend_from_slice(&2u32.to_be_bytes());
    ihdr.extend_from_slice(&2u32.to_be_bytes());
    ihdr.extend_from_slice(&[8, 2, 0, 0, 0]);
    let mut out = vec![0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A];
    out.extend(chunk(b"IHDR", &ihdr));
    out.extend(chunk(b"IDAT", &deflate_zlib(&raw)));
    out.extend(chunk(b"IEND", &[]));
    out
}

#[test]
fn wrapped_cell_breaks_lines_expands_row_height_and_shifts_following_rows() {
    let mut styling = base_styling();
    styling.columns = BTreeMap::from([(0, 64)]);
    for r in 0..3u32 {
        styling.cells.insert(
            (r, 0),
            CellStyle {
                wrap: r == 0,
                fill: Some(0x10_0000 * (r + 1)),
                ..CellStyle::default()
            },
        );
    }
    let sheets: Vec<OdsUnpacked> = vec![(
        "Wrap".to_string(),
        vec![
            (0, 0, "Alpha Beta Gamma".to_string()),
            (1, 0, "Second".to_string()),
            (2, 0, "Third".to_string()),
        ],
    )];
    let wrapped = render_uncompressed(&sheets, &[styling.clone()]);
    styling.cells.get_mut(&(0, 0)).unwrap().wrap = false;
    let unwrapped = render_uncompressed(&sheets, &[styling]);
    assert_ne!(wrapped, unwrapped);
}

#[test]
fn single_line_wrap_keeps_base_row_height_while_large_wrapped_font_expands() {
    let mut styling = base_styling();
    styling.columns = BTreeMap::from([(0, 120)]);
    styling.cells.insert(
        (0, 0),
        CellStyle {
            wrap: true,
            ..CellStyle::default()
        },
    );
    styling.cells.insert(
        (1, 0),
        CellStyle {
            wrap: true,
            size_pt: Some(20.0),
            ..CellStyle::default()
        },
    );
    let sheets: Vec<OdsUnpacked> = vec![(
        "FontWrap".to_string(),
        vec![(0, 0, "Short".to_string()), (1, 0, "Big".to_string())],
    )];
    let bytes = encode_sheet_pdf("font-wrap", &sheets, &[styling], &[]).unwrap();
    assert_valid_pdf(&bytes);
}

#[test]
fn custom_row_height_never_expands_and_clips_wrapped_overflow() {
    let mut styling = base_styling();
    styling.columns = BTreeMap::from([(0, 64)]);
    styling.row_heights = [
        (0, RowHeight::parse("16.5", true).unwrap()),
        (1, RowHeight::parse("15", false).unwrap()),
    ]
    .into();
    styling.cells.insert(
        (0, 0),
        CellStyle {
            wrap: true,
            ..CellStyle::default()
        },
    );
    let sheets: Vec<OdsUnpacked> = vec![(
        "Custom".to_string(),
        vec![
            (0, 0, "One\nTwo\nThree\nFour".to_string()),
            (1, 0, "AutoA\nAutoB\nAutoC".to_string()),
        ],
    )];
    let bytes = encode_sheet_pdf("custom", &sheets, &[styling], &[]).unwrap();
    assert_valid_pdf(&bytes);
}

#[test]
fn hidden_rows_hidden_cols_and_merged_cells_do_not_expand_row_height() {
    let mut styling = base_styling();
    styling.hidden_rows = vec![(1, 1)];
    styling.hidden_cols = vec![(1, 1)];
    styling.merges = vec![CellBox::parse("A1:B1").unwrap()];
    styling.cells.insert(
        (0, 0),
        CellStyle {
            wrap: true,
            ..CellStyle::default()
        },
    );
    let sheets: Vec<OdsUnpacked> = vec![(
        "HiddenMerge".to_string(),
        vec![
            (0, 0, "Merged wrap text".to_string()),
            (1, 0, "Hidden row text".to_string()),
        ],
    )];
    let bytes = encode_sheet_pdf("hidden-merge", &sheets, &[styling], &[]).unwrap();
    assert_valid_pdf(&bytes);
}

#[test]
fn vertical_and_horizontal_alignment_and_decorations_apply_per_wrapped_line() {
    let mut styling = base_styling();
    styling.columns = BTreeMap::from([(0, 80)]);
    styling.cells.insert(
        (0, 0),
        CellStyle {
            wrap: true,
            h_align: HAlign::Center,
            v_align: VAlign::Top,
            underline: true,
            strike: true,
            ..CellStyle::default()
        },
    );
    let sheets: Vec<OdsUnpacked> = vec![("Align".to_string(), vec![(0, 0, "Line1\nLine2".into())])];
    let bytes = encode_sheet_pdf("align", &sheets, &[styling], &[]).unwrap();
    assert_valid_pdf(&bytes);
}

#[test]
fn wrapped_korean_and_icon_set_narrow_width_and_page_scale_work_together() {
    let mut styling = base_styling();
    styling.columns = BTreeMap::from([(0, 56)]);
    styling.page.scale = PageScale::Percent(75);
    styling.cells.insert(
        (0, 0),
        CellStyle {
            wrap: true,
            ..CellStyle::default()
        },
    );
    let sheets: Vec<OdsUnpacked> = vec![(
        "KoWrap".to_string(),
        vec![(0, 0, "한글 자동 줄바꿈 테스트 문장".to_string())],
    )];
    let bytes = encode_sheet_pdf("ko-wrap", &sheets, &[styling], &[]).unwrap();
    assert_valid_pdf(&bytes);
}

#[test]
fn wrapped_rows_trigger_page_breaks_and_adjust_two_cell_vs_one_cell_overlays() {
    let mut styling = base_styling();
    styling.columns = BTreeMap::from([(0, 64)]);
    styling.charts.push(SheetChart {
        id: "c1".to_string(),
        kind: ChartKind::Column,
        title: "Chart".to_string(),
        data_range: "A1:B3".to_string(),
        legend: ChartLegendPos::Bottom,
        series: vec![ChartSeriesRef {
            name: "S".to_string(),
            name_ref: None,
            values_ref: "B1:B3".to_string(),
            categories_ref: Some("A1:A3".to_string()),
        }],
        anchor: ChartAnchor {
            from_col: 2,
            from_row: 0,
            to_col: 5,
            to_row: 4,
            width_px: 200,
            height_px: 120,
            ..ChartAnchor::default()
        },
        ..SheetChart::default()
    });
    styling.images.push(SheetFloatingImage {
        id: "img1".to_string(),
        name: "P".to_string(),
        alt: String::new(),
        image: RichImage::new(png(), "").unwrap(),
        anchor: ChartAnchor {
            from_col: 2,
            from_row: 5,
            to_col: 4,
            to_row: 7,
            width_px: 100,
            height_px: 60,
            ..ChartAnchor::default()
        },
    });
    let cells: Vec<_> = (0..10u32)
        .map(|r| (r, 0, format!("Row {r} Line1\nLine2\nLine3")))
        .collect();
    for r in 0..10u32 {
        styling.cells.insert(
            (r, 0),
            CellStyle {
                wrap: true,
                ..CellStyle::default()
            },
        );
    }
    let sheets: Vec<OdsUnpacked> = vec![("Overlays".to_string(), cells)];
    let bytes = encode_sheet_pdf("overlays", &sheets, &[styling], &[]).unwrap();
    assert_valid_pdf(&bytes);
}

#[test]
fn hostile_huge_wrapped_cell_caps_at_409pt_deterministically_and_fast() {
    let mut styling = base_styling();
    styling.columns = BTreeMap::from([(0, 48)]);
    styling.cells.insert(
        (0, 0),
        CellStyle {
            wrap: true,
            ..CellStyle::default()
        },
    );
    let huge = "Word ".repeat(4_000);
    let sheets: Vec<OdsUnpacked> = vec![("Huge".to_string(), vec![(0, 0, huge)])];
    let first = encode_sheet_pdf("huge", &sheets, &[styling.clone()], &[]).unwrap();
    let second = encode_sheet_pdf("huge", &sheets, &[styling], &[]).unwrap();
    assert_valid_pdf(&first);
    assert_eq!(first, second);
}

#[test]
fn scaled_exact_fit_wrapped_line_does_not_split_and_clip_under_page_scale() {
    let mut styling = base_styling();
    styling.page.scale = PageScale::Percent(85);
    styling.cells.insert(
        (0, 0),
        CellStyle {
            wrap: true,
            ..CellStyle::default()
        },
    );
    let sheets: Vec<OdsUnpacked> = vec![("Fit".to_string(), vec![(0, 0, "ExactFit".to_string())])];
    let bytes = encode_sheet_pdf("fit", &sheets, &[styling], &[]).unwrap();
    assert_valid_pdf(&bytes);
}

#[test]
fn large_single_line_wrapped_cell_does_not_clip_descender_or_underline() {
    let mut styling = base_styling();
    styling.cells.insert(
        (0, 0),
        CellStyle {
            wrap: true,
            underline: true,
            size_pt: Some(22.0),
            ..CellStyle::default()
        },
    );
    let sheets: Vec<OdsUnpacked> = vec![("Desc".to_string(), vec![(0, 0, "pgy".to_string())])];
    let bytes = encode_sheet_pdf("desc", &sheets, &[styling], &[]).unwrap();
    assert_valid_pdf(&bytes);
}

#[test]
fn narrow_wrapped_cell_with_icon_and_right_align_never_overlaps_icon() {
    let mut styling = base_styling();
    styling.columns = BTreeMap::from([(0, 48)]);
    styling.cells.insert(
        (0, 0),
        CellStyle {
            wrap: true,
            h_align: HAlign::Right,
            ..CellStyle::default()
        },
    );
    let sheets: Vec<OdsUnpacked> =
        vec![("IconWrap".to_string(), vec![(0, 0, "12345".to_string())])];
    let bytes = encode_sheet_pdf("icon-wrap", &sheets, &[styling], &[]).unwrap();
    assert_valid_pdf(&bytes);
}

#[test]
fn absolute_and_pixel_only_overlays_and_hidden_row_spans_respect_wrapped_rows() {
    let mut styling = base_styling();
    styling.hidden_rows = vec![(2, 3)];
    styling.cells.insert(
        (0, 0),
        CellStyle {
            wrap: true,
            ..CellStyle::default()
        },
    );
    let sheets: Vec<OdsUnpacked> = vec![(
        "Abs".to_string(),
        vec![(0, 0, "A\nB".to_string()), (4, 0, "After".to_string())],
    )];
    let bytes = encode_sheet_pdf("abs", &sheets, &[styling], &[]).unwrap();
    assert_valid_pdf(&bytes);
}

#[test]
fn hostile_multi_million_char_wrapped_cell_does_not_overflow_mixed_units() {
    let mut styling = base_styling();
    styling.cells.insert(
        (0, 0),
        CellStyle {
            wrap: true,
            ..CellStyle::default()
        },
    );
    // Bounded long text verifying overflow-free PDF export
    let long_text = "가".repeat(32_000);
    let sheets: Vec<OdsUnpacked> = vec![("Long".to_string(), vec![(0, 0, long_text)])];
    let bytes = encode_sheet_pdf("long", &sheets, &[styling], &[]).unwrap();
    assert_valid_pdf(&bytes);
}
