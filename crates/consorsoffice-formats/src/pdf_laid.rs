//! Pages with their own size and placed text, for the engine's own PDF (document pages and
//! delegation of sheet PDF export to `xlsx6::render`).

use std::sync::OnceLock;

#[path = "pdf_laid_doc.rs"]
mod doc;
pub(crate) use doc::{has_pictures, laid_document_pdf, page_border_stream};

use crate::pdf_fixed::push_numbers;
use crate::pdf_writer::{char_units, mixed_units, text_ops, PdfLaidPage, PdfPageEntry};
use crate::{ConsorsOfficeError, SheetStyling};

pub(crate) fn encode_sheet_pdf(
    title: &str,
    sheets: &[crate::OdsUnpacked],
    stylings: &[SheetStyling],
    shown: &[crate::SheetShown],
) -> Result<Vec<u8>, ConsorsOfficeError> {
    crate::sheet_engine::render::encode_sheet_pdf_compat(title, sheets, stylings, shown)
}

const TWIPS_PER_PT: f64 = 20.0;
/// Points per CSS pixel (72 pt/in / 96 px/in).
#[cfg(test)]
pub(crate) const PDF_PT_PER_PX: f64 = 0.75;

/// The height of `row` on the page in points: none for a hidden row, else its height, the sheet's
/// default row height or the grid's row height, times `scale` (PD-287).
#[cfg(test)]
pub(crate) fn row_height_pt(styling: &SheetStyling, row: u32, scale: f64) -> f64 {
    styling.shown_row_px(row, crate::sheet_styling::GRID_ROW_PX) * PDF_PT_PER_PX * scale
}

/// Text width in points at `size` pt.
pub(crate) fn width_pt(text: &str, size: f64) -> f64 {
    f64::from(mixed_units(text)) * size / 1000.0
}

/// The three operands of `rg` for `0xRRGGBB`.
pub(crate) fn rgb_ops(rgb: u32) -> String {
    static CHANNELS: OnceLock<Vec<String>> = OnceLock::new();
    let texts = CHANNELS.get_or_init(|| {
        (0..=255u32)
            .map(|v| format!("{:.3}", f64::from(v) / 255.0))
            .collect()
    });
    let channel = |shift: u32| texts[((rgb >> shift) & 0xFF) as usize].as_str();
    format!("{} {} {}", channel(16), channel(8), channel(0))
}

const OP_CAPACITY: usize = 96;

/// One page being drawn: the content stream in PDF user space (origin bottom left).
pub(crate) struct Canvas {
    width: f64,
    height: f64,
    ops: Vec<String>,
    gradients: Vec<(String, u32, u32)>,
}

impl Canvas {
    fn new(width: f64, height: f64) -> Self {
        Self {
            width,
            height,
            ops: Vec::new(),
            gradients: Vec::new(),
        }
    }

    pub(crate) fn text(&mut self, x: f64, y: f64, size: f64, text: &str) {
        if text.is_empty() {
            return;
        }
        self.ops.push(text_ops(x, y, size, text));
    }

    /// A filled box with the corner `(x, y)` at the bottom left.
    pub(crate) fn fill_rect(&mut self, x: f64, y: f64, w: f64, h: f64, rgb: u32) {
        let mut op = String::with_capacity(OP_CAPACITY);
        op.push_str("q ");
        op.push_str(&rgb_ops(rgb));
        op.push_str(" rg ");
        push_numbers(&mut op, &[x, y, w, h]);
        op.push_str(" re f Q");
        self.ops.push(op);
    }

    #[cfg(test)]
    pub(crate) fn stroke_rect(&mut self, x: f64, y: f64, w: f64, h: f64, rgb: u32, width: f64) {
        let mut op = String::with_capacity(OP_CAPACITY);
        op.push_str("q ");
        push_numbers(&mut op, &[width]);
        op.push_str(" w ");
        op.push_str(&rgb_ops(rgb));
        op.push_str(" RG ");
        push_numbers(&mut op, &[x, y, w, h]);
        op.push_str(" re S Q");
        self.ops.push(op);
    }

    pub(crate) fn stroke_line(&mut self, x1: f64, y1: f64, x2: f64, y2: f64, rgb: u32, width: f64) {
        let mut op = String::with_capacity(OP_CAPACITY);
        op.push_str("q ");
        push_numbers(&mut op, &[width]);
        op.push_str(" w ");
        op.push_str(&rgb_ops(rgb));
        op.push_str(" RG ");
        push_numbers(&mut op, &[x1, y1]);
        op.push_str(" m ");
        push_numbers(&mut op, &[x2, y2]);
        op.push_str(" l S Q");
        self.ops.push(op);
    }

    pub(crate) fn push_raw_op(&mut self, op: String) {
        self.ops.push(op);
    }

    pub(crate) fn finish_content(self) -> String {
        self.ops.join("\n")
    }

    fn into_laid(self, rotation_degrees: u16) -> PdfLaidPage {
        PdfLaidPage {
            page_number: 0,
            rotation_degrees,
            width_pt: self.width,
            height_pt: self.height,
            content: self.ops.join("\n"),
            xobjects: Vec::new(),
            gradients: self.gradients,
            deflate: false,
        }
    }

    fn finish(self, rotation_degrees: u16) -> PdfPageEntry {
        PdfPageEntry::Laid(self.into_laid(rotation_degrees))
    }
}

/// Single-pass prefix of `text` fitting within `width` pt at `size` pt, and its exact width.
fn fit_text_with_width(text: &str, size: f64, width: f64) -> (&str, f64) {
    if !width.is_finite() || width <= 0.0 || !size.is_finite() || size <= 0.0 {
        return ("", 0.0);
    }
    let mut units = 0u32;
    let mut end = 0usize;
    for (idx, c) in text.char_indices() {
        let next = units.saturating_add(char_units(c));
        if f64::from(next) * size / 1000.0 > width {
            break;
        }
        units = next;
        end = idx + c.len_utf8();
    }
    (&text[..end], f64::from(units) * size / 1000.0)
}

/// `text` cut at the end so that it is at most `width` pt wide.
pub(crate) fn fit_text(text: &str, size: f64, width: f64) -> String {
    fit_text_with_width(text, size, width).0.to_string()
}

#[cfg(test)]
#[path = "pdf_laid_ops_tests.rs"]
mod ops_tests;

#[cfg(test)]
mod tests {
    use super::*;
    use crate::sheet_page::{PageMargins, PageScale};
    use crate::{
        CellBox, RichBinding, RichBindingKind, RichDocument, RichPageFrame, RichPageMargins,
    };

    fn one_cell_sheet() -> Vec<crate::OdsUnpacked> {
        vec![("S1".to_string(), vec![(0, 0, "a".to_string())])]
    }

    #[test]
    fn hostile_zero_percent_scale_and_excess_margins_fail_closed() {
        let mut st = SheetStyling::default();
        st.page.scale = PageScale::Percent(0);
        assert!(encode_sheet_pdf("t", &one_cell_sheet(), &[st], &[]).is_err());

        let mut st_margin = SheetStyling::default();
        st_margin.page.margins = Some(PageMargins {
            left: 10_000,
            right: 10_000,
            top: 1_000,
            bottom: 1_000,
            header: 0,
            footer: 0,
        });
        assert!(encode_sheet_pdf("t", &one_cell_sheet(), &[st_margin], &[]).is_err());
    }

    #[test]
    fn hostile_inverted_or_max_print_area_and_title_fail_closed_without_panic() {
        let mut inverted = SheetStyling::default();
        inverted.page.print_area = vec![CellBox {
            row0: 5,
            col0: 0,
            row1: 2,
            col1: 0,
        }];
        assert!(encode_sheet_pdf("t", &one_cell_sheet(), &[inverted], &[]).is_err());

        let mut max_row = SheetStyling::default();
        max_row.page.print_area = vec![CellBox {
            row0: 0,
            col0: 0,
            row1: u32::MAX,
            col1: 0,
        }];
        assert!(encode_sheet_pdf("t", &one_cell_sheet(), &[max_row], &[]).is_err());

        let mut bad_title = SheetStyling::default();
        bad_title.page.print_area = vec![CellBox {
            row0: 5,
            col0: 0,
            row1: 10,
            col1: 2,
        }];
        bad_title.page.title_rows = Some((10, 2));
        let res = encode_sheet_pdf("t", &one_cell_sheet(), &[bad_title], &[]);
        assert!(res.is_err());

        let doc = RichDocument {
            page_frame: RichPageFrame {
                margins: Some(RichPageMargins {
                    top: u32::MAX,
                    bottom: 0,
                    header: 0,
                    footer: 0,
                    left: u32::MAX,
                    right: 0,
                }),
                binding: RichBinding {
                    gutter: 100,
                    kind: RichBindingKind::Single,
                },
                ..Default::default()
            },
            ..Default::default()
        };
        let pdf = crate::doc_engine::export_rich_to_pdf(
            &doc,
            &crate::PdfWriteOptions::default(),
            None,
            None,
        )
        .expect("saturated margins still export a valid PDF");
        assert!(pdf.starts_with(b"%PDF-"));
    }

    #[test]
    fn fit_text_with_width_matches_mixed_units() {
        let sample = "가·나 ABCDEF";
        for width in [0.0, 5.0, 20.0, 45.0, 200.0] {
            let (slice, w) = fit_text_with_width(sample, 14.0, width);
            assert_eq!(w, width_pt(slice, 14.0));
            assert!(w <= width || slice.is_empty());
        }
    }
}
