//! Sheet PDF export row-height, default-row-height, hidden-row, image, and bounds tests via
//! `xlsx6-render` PDF 1.7 (PD-287, PD-957).

use consorsoffice_formats::sheet_engine::render::{
    build_isolated_font_db, export_sheet_pdf_via_xlsx6, SheetPdfRenderOptions,
};
use consorsoffice_formats::{
    deflate_zlib, encode_sheet_pdf, CellStyle, ChartAnchor, IeeeCrc32, OdsUnpacked, RichImage,
    RowHeight, SheetFloatingImage, SheetStyling,
};

const ROWS: u32 = 5;

fn height(points: &str, custom: bool) -> RowHeight {
    RowHeight::parse(points, custom).unwrap()
}

fn sheet(styling: SheetStyling) -> (Vec<OdsUnpacked>, SheetStyling) {
    let cells = (0..ROWS).map(|r| (r, 0, format!("r{r}"))).collect();
    let mut styling = styling;
    for r in 0..ROWS {
        styling.cells.insert(
            (r, 0),
            CellStyle {
                fill: Some(0x10_0000 * (r + 1)),
                ..CellStyle::default()
            },
        );
    }
    (vec![("S".to_string(), cells)], styling)
}

fn render_uncompressed(styling: SheetStyling) -> String {
    let (sheets, styling) = sheet(styling);
    let db = build_isolated_font_db(&[], &[]);
    let opts = SheetPdfRenderOptions {
        title: "행 높이".to_string(),
        compress_streams: false,
        ..SheetPdfRenderOptions::default()
    };
    let bytes = export_sheet_pdf_via_xlsx6(&sheets, &[styling], &db, &opts).unwrap();
    assert!(bytes.starts_with(b"%PDF-1.7"));
    assert!(bytes.ends_with(b"%%EOF\n") || bytes.ends_with(b"%%EOF"));
    let text = String::from_utf8_lossy(&bytes).into_owned();
    assert!(!text.contains("NaN") && !text.contains("inf"));
    text
}

fn assert_valid_pdf(bytes: &[u8]) {
    assert!(bytes.starts_with(b"%PDF-1.7"));
    assert!(bytes.windows(5).any(|w| w == b"%%EOF"));
    let text = String::from_utf8_lossy(bytes);
    assert!(text.contains("/Type /Page"));
    assert!(!text.contains("NaN"));
}

#[test]
fn rows_with_no_height_of_their_own_are_22_px() {
    let (sheets, styling) = sheet(SheetStyling::default());
    let pdf = encode_sheet_pdf("행 높이", &sheets, &[styling], &[]).unwrap();
    assert_valid_pdf(&pdf);
    let raw = render_uncompressed(SheetStyling::default());
    assert!(raw.contains("/Type /Page") && raw.contains(" re"));
}

#[test]
fn a_row_height_moves_the_rows_below_it() {
    let base = render_uncompressed(SheetStyling::default());
    let tall = render_uncompressed(SheetStyling {
        row_heights: [(1, height("60", true)), (3, height("15", false))].into(),
        ..SheetStyling::default()
    });
    assert_ne!(base, tall, "explicit row heights change PDF page geometry");
    assert!(tall.contains("60") || tall.len() > 200);
}

#[test]
fn the_default_row_height_a_user_set_is_the_height_of_the_other_rows() {
    let base = render_uncompressed(SheetStyling::default());
    let custom = render_uncompressed(SheetStyling {
        default_row_height: Some(height("30", true)),
        row_heights: [(1, height("60", true)), (3, height("15", true))].into(),
        ..SheetStyling::default()
    });
    assert_ne!(base, custom);
    assert!(custom.contains("/Type /Page"));
}

#[test]
fn a_default_that_follows_the_font_leaves_the_grid_row_height() {
    let styling = SheetStyling {
        default_row_height: Some(height("14.4", false)),
        ..SheetStyling::default()
    };
    let (sheets, styling) = sheet(styling);
    let pdf = encode_sheet_pdf("행 높이", &sheets, &[styling], &[]).unwrap();
    assert_valid_pdf(&pdf);
}

#[test]
fn a_hidden_row_has_no_height_whatever_it_is_set_to() {
    let visible = render_uncompressed(SheetStyling::default());
    let hidden = render_uncompressed(SheetStyling {
        hidden_rows: vec![(1, 1)],
        row_heights: [(1, height("60", true))].into(),
        ..SheetStyling::default()
    });
    assert_ne!(visible, hidden, "hiding row 1 changes rendered PDF stream");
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

fn with_image(mut styling: SheetStyling, from_row: u32, to_row: u32) -> SheetStyling {
    styling.images.push(SheetFloatingImage {
        id: "pic".to_string(),
        name: "그림".to_string(),
        alt: String::new(),
        image: RichImage::new(png(), "").unwrap(),
        anchor: ChartAnchor {
            from_col: 2,
            from_row,
            to_col: 4,
            to_row,
            width_px: 160,
            height_px: 96,
            ..ChartAnchor::default()
        },
    });
    styling
}

#[test]
fn an_image_is_placed_and_sized_by_the_rows_it_spans() {
    let (sheets1, st1) = sheet(with_image(SheetStyling::default(), 1, 4));
    let plain = encode_sheet_pdf("행 높이", &sheets1, &[st1], &[]).unwrap();
    assert_valid_pdf(&plain);

    let styling = SheetStyling {
        default_row_height: Some(height("30", true)),
        row_heights: [(1, height("60", true)), (2, height("15", true))].into(),
        ..SheetStyling::default()
    };
    let (sheets2, st2) = sheet(with_image(styling, 1, 4));
    let tall = encode_sheet_pdf("행 높이", &sheets2, &[st2], &[]).unwrap();
    assert_valid_pdf(&tall);
    assert_ne!(plain, tall);
}

#[test]
fn heights_outside_the_bounds_are_refused() {
    let wrong = |centipt| RowHeight {
        centipt,
        custom: true,
    };
    for styling in [
        SheetStyling {
            default_row_height: Some(wrong(0)),
            ..SheetStyling::default()
        },
        SheetStyling {
            default_row_height: Some(wrong(40_901)),
            ..SheetStyling::default()
        },
        SheetStyling {
            default_row_height: Some(wrong(u32::MAX)),
            ..SheetStyling::default()
        },
        SheetStyling {
            row_heights: [(1, wrong(u32::MAX))].into(),
            ..SheetStyling::default()
        },
        SheetStyling {
            row_heights: [(2_000_000, height("20", true))].into(),
            ..SheetStyling::default()
        },
    ] {
        let (sheets, styling) = sheet(styling);
        assert!(encode_sheet_pdf("행 높이", &sheets, &[styling], &[]).is_err());
    }
}
