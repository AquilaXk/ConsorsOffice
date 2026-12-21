//! Multi-page pure vector PDF exporter for [`RichSlideDeck`].

mod charts;
mod ext;

use std::fmt::Write;

use crate::pdf_image::{pdf_image_object_with_tone, PdfImageObject, PdfImageTone};
use crate::pdf_laid::{rgb_ops, width_pt};
use crate::pdf_text_wrap::wrap_spans;
use crate::pdf_writer::{text_ops, PdfLaidPage, PdfPageEntry};
use crate::rich_document::normalize_hex_color;
use crate::rich_slide::{
    RichSlide, RichSlideDeck, SlideBox, SlideElement, SlideMasterLayout, SlideShapeType,
    SlideTextAlign,
};
use crate::rich_slide_ext::ElementFx;
use crate::{ConsorsOfficeError, PdfSerializer};

pub(super) const PALETTE: [u32; 6] = [0x2563EB, 0xDC2626, 0x16A34A, 0xD97706, 0x7C3AED, 0x0891B2];
const KAPPA: f64 = 0.552_284_75;
/// ECMA-376-1 §21.1.2.2.5 `a:lnSpc`: 100% single spacing is 1.2 times the text size.
const SLIDE_SINGLE_LINE_FACTOR: f64 = 1.2;

pub(super) fn parse_rgb(hex: Option<&str>) -> Option<u32> {
    normalize_hex_color(hex?).and_then(|s| u32::from_str_radix(&s, 16).ok())
}

pub(super) fn contrast_rgb(fill: Option<u32>, explicit: Option<u32>) -> u32 {
    if let Some(c) = explicit {
        return c;
    }
    if let Some(rgb) = fill {
        let (r, g, b) = ((rgb >> 16) & 0xFF, (rgb >> 8) & 0xFF, rgb & 0xFF);
        if (r * 76 + g * 151 + b * 29) / 256 <= 128 {
            return 0xFFFFFF;
        }
    }
    0x111827
}

#[derive(Clone, Copy)]
struct TextRun {
    pt: f64,
    rgb: u32,
    align: SlideTextAlign,
    bold: bool,
    italic: bool,
    underline: bool,
}

impl TextRun {
    const fn plain(pt: f64, rgb: u32, bold: bool) -> Self {
        Self {
            pt,
            rgb,
            align: SlideTextAlign::Left,
            bold,
            italic: false,
            underline: false,
        }
    }
    const fn aligned(pt: f64, rgb: u32, align: SlideTextAlign, bold: bool) -> Self {
        Self {
            pt,
            rgb,
            align,
            bold,
            italic: false,
            underline: false,
        }
    }
}

/// Color rendering mode for slide PDF export (color, grayscale, pure black-and-white).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum SlideColorMode {
    #[default]
    Color,
    Grayscale,
    BlackAndWhite,
}

impl SlideColorMode {
    pub fn parse(raw: &str) -> Option<Self> {
        match raw.trim() {
            "color" | "" => Some(Self::Color),
            "grayscale" => Some(Self::Grayscale),
            "bw" | "black-and-white" => Some(Self::BlackAndWhite),
            _ => None,
        }
    }

    #[inline]
    pub(super) fn map_rgb(self, rgb: u32) -> u32 {
        match self {
            Self::Color => rgb,
            Self::Grayscale => {
                let (r, g, b) = ((rgb >> 16) & 0xFF, (rgb >> 8) & 0xFF, rgb & 0xFF);
                // ITU-R BT.601 integer luma approximation: (77*R + 150*G + 29*B) >> 8.
                let l = (r * 77 + g * 150 + b * 29) >> 8;
                (l << 16) | (l << 8) | l
            }
            Self::BlackAndWhite => {
                let (r, g, b) = ((rgb >> 16) & 0xFF, (rgb >> 8) & 0xFF, rgb & 0xFF);
                let l = (r * 77 + g * 150 + b * 29) >> 8;
                if l >= 160 {
                    0xFFFFFF
                } else {
                    0x000000
                }
            }
        }
    }
}

/// Options controlling slide PDF output (`PD-488`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct SlidePdfOptions {
    pub color_mode: SlideColorMode,
    pub include_comments: bool,
}

struct PdfCanvas {
    pw: f64,
    ph: f64,
    color_mode: SlideColorMode,
    ops: Vec<String>,
    xobjects: Vec<(String, PdfImageObject)>,
}

impl PdfCanvas {
    fn new(pw: f64, ph: f64, color_mode: SlideColorMode) -> Self {
        let mut ops = Vec::with_capacity(64);
        ops.push(format!("q 1 1 1 rg 0 0 {pw:.2} {ph:.2} re f Q"));
        Self {
            pw,
            ph,
            color_mode,
            ops,
            xobjects: Vec::new(),
        }
    }

    #[inline]
    pub(super) fn rgb_str(&self, rgb: u32) -> String {
        rgb_ops(self.color_mode.map_rgb(rgb))
    }

    #[inline]
    fn py(&self, top_y: f64, h: f64) -> f64 {
        self.ph - (top_y + h)
    }

    fn fill_rect(&mut self, x: f64, top_y: f64, w: f64, h: f64, rgb: u32) {
        let y = self.py(top_y, h);
        let c = self.rgb_str(rgb);
        self.ops
            .push(format!("q {c} rg {x:.2} {y:.2} {w:.2} {h:.2} re f Q"));
    }

    fn stroke_rect(&mut self, x: f64, top_y: f64, w: f64, h: f64, rgb: u32, lw: f64) {
        let y = self.py(top_y, h);
        let c = self.rgb_str(rgb);
        self.ops.push(format!(
            "q {lw:.2} w {c} RG {x:.2} {y:.2} {w:.2} {h:.2} re S Q"
        ));
    }

    fn paint_path(&mut self, path: &str, fill: Option<u32>, stroke: Option<u32>, lw: f64) {
        let (has_f, has_s) = (fill.is_some(), stroke.is_some() && lw > 0.0);
        if !has_f && !has_s {
            return;
        }
        let mut op = String::from("q ");
        if let Some(f) = fill {
            let _ = write!(op, "{} rg ", self.rgb_str(f));
        }
        if let Some(s) = stroke.filter(|_| has_s) {
            let _ = write!(op, "{lw:.2} w {} RG ", self.rgb_str(s));
        }
        op.push_str(path);
        op.push_str(match (has_f, has_s) {
            (true, true) => " B Q",
            (true, false) => " f Q",
            _ => " S Q",
        });
        self.ops.push(op);
    }

    fn text_line(&mut self, x: f64, base_y: f64, text: &str, st: TextRun) {
        if text.is_empty() {
            return;
        }
        let t = if st.italic {
            format!(
                "1 0 0 1 {x:.2} {base_y:.2} cm 1 0 0.21 1 0 0 cm {}",
                text_ops(0.0, 0.0, st.pt, text)
            )
        } else {
            text_ops(x, base_y, st.pt, text)
        };
        let c = self.rgb_str(st.rgb);
        if st.bold {
            let sw = (st.pt * 0.025).clamp(0.2, 0.8);
            self.ops
                .push(format!("q {sw:.2} w 2 Tr {c} rg {c} RG {t} 0 Tr Q"));
        } else {
            self.ops.push(format!("q {c} rg {t} Q"));
        }
        if st.underline {
            let w = width_pt(text, st.pt);
            let uy = base_y - st.pt * 0.14;
            let uw = (st.pt * 0.06).max(0.5);
            self.ops.push(format!(
                "q {uw:.2} w {c} RG {x:.2} {uy:.2} m {:.2} {uy:.2} l S Q",
                x + w
            ));
        }
    }

    fn draw_text_box(
        &mut self,
        rect: SlideBox,
        text: &str,
        st: TextRun,
        pad_x: f64,
        v_center: bool,
    ) {
        if text.trim().is_empty() {
            return;
        }
        let inner_w = (rect.w - 2.0 * pad_x).max(4.0);
        let max_units = ((inner_w * 1000.0) / st.pt.max(1.0)).floor().max(500.0) as u32;
        let mut lines: Vec<&str> = Vec::new();
        for para in text.split('\n') {
            if para.is_empty() {
                lines.push("");
                continue;
            }
            for span in wrap_spans(para, max_units) {
                lines.push(&para[span]);
            }
        }
        let line_h = st.pt * SLIDE_SINGLE_LINE_FACTOR;
        let max_lines = ((rect.h - 4.0).max(st.pt) / line_h).floor().max(1.0) as usize;
        let shown = lines.len().min(max_lines);
        let py = self.py(rect.y, rect.h);
        self.ops.push(format!(
            "q {:.2} {py:.2} {:.2} {:.2} re W n",
            rect.x, rect.w, rect.h
        ));
        let top_start = if v_center && (shown as f64 * line_h) < rect.h {
            rect.y + (rect.h - shown as f64 * line_h) * 0.5 + st.pt * 0.85
        } else {
            rect.y + 4.0 + st.pt * 0.85
        };
        for (i, line) in lines.iter().take(shown).enumerate() {
            let w = width_pt(line, st.pt);
            let lx = match st.align {
                SlideTextAlign::Left => rect.x + pad_x,
                SlideTextAlign::Center => rect.x + (rect.w - w) * 0.5,
                SlideTextAlign::Right => rect.x + rect.w - pad_x - w,
            };
            let base_y = self.ph - (top_start + i as f64 * line_h);
            self.text_line(lx, base_y, line, st);
        }
        self.ops.push("Q".to_string());
    }
}

fn shape_path(kind: SlideShapeType, x: f64, y: f64, w: f64, h: f64) -> String {
    match kind {
        SlideShapeType::Rect => format!("{x:.2} {y:.2} {w:.2} {h:.2} re"),
        SlideShapeType::RoundRect => {
            let r = (w.min(h) * 0.14).min(18.0);
            let c = r * KAPPA;
            let (xr, yt) = (x + w, y + h);
            format!(
                "{:.2} {y:.2} m {:.2} {y:.2} l {:.2} {y:.2} {xr:.2} {:.2} {xr:.2} {:.2} c {xr:.2} {:.2} l {xr:.2} {:.2} {:.2} {yt:.2} {:.2} {yt:.2} c {:.2} {yt:.2} l {:.2} {yt:.2} {x:.2} {:.2} {x:.2} {:.2} c {x:.2} {:.2} l {x:.2} {:.2} {:.2} {y:.2} {:.2} {y:.2} c h",
                x + r, xr - r, xr - r + c, y + r - c, y + r,
                yt - r, yt - r + c, xr - r + c, xr - r,
                x + r, x + r - c, yt - r + c, yt - r,
                y + r, y + r - c, x + r - c, x + r
            )
        }
        SlideShapeType::Ellipse => {
            let (rx, ry) = (w * 0.5, h * 0.5);
            let (cx, cy, kx, ky) = (x + rx, y + ry, rx * KAPPA, ry * KAPPA);
            let (xr, yt) = (x + w, y + h);
            format!(
                "{cx:.2} {yt:.2} m {:.2} {yt:.2} {xr:.2} {:.2} {xr:.2} {cy:.2} c {xr:.2} {:.2} {:.2} {y:.2} {cx:.2} {y:.2} c {:.2} {y:.2} {x:.2} {:.2} {x:.2} {cy:.2} c {x:.2} {:.2} {:.2} {yt:.2} {cx:.2} {yt:.2} c h",
                cx + kx, cy + ky, cy - ky, cx + kx, cx - kx, cy - ky, cy + ky, cx - kx
            )
        }
        SlideShapeType::RightArrow => {
            let hw = (w * 0.34).min(h * 0.72);
            let sx = x + (w - hw).max(0.0);
            let (cy, sh) = (y + h * 0.5, h * 0.24);
            let (yt, yb) = (y + h, y);
            format!(
                "{x:.2} {:.2} m {sx:.2} {:.2} l {sx:.2} {yt:.2} l {:.2} {cy:.2} l {sx:.2} {yb:.2} l {sx:.2} {:.2} l {x:.2} {:.2} l h",
                cy + sh, cy + sh, x + w, cy - sh, cy - sh
            )
        }
        SlideShapeType::Callout => {
            let tail = (h * 0.18).min(18.0);
            let yb = y + tail;
            let (xr, yt) = (x + w, y + h);
            format!(
                "{x:.2} {yt:.2} m {xr:.2} {yt:.2} l {xr:.2} {yb:.2} l {:.2} {yb:.2} l {:.2} {y:.2} l {:.2} {yb:.2} l {x:.2} {yb:.2} l h",
                x + w * 0.36, x + w * 0.20, x + w * 0.24
            )
        }
        SlideShapeType::Diamond => {
            let (cx, cy) = (x + w * 0.5, y + h * 0.5);
            format!(
                "{cx:.2} {:.2} m {:.2} {cy:.2} l {cx:.2} {y:.2} l {x:.2} {cy:.2} l h",
                y + h,
                x + w
            )
        }
        SlideShapeType::Triangle => {
            let (bx, by) = (x + w * 0.5, y + h);
            format!("{x:.2} {y:.2} m {bx:.2} {by:.2} l {:.2} {y:.2} l h", x + w)
        }
        SlideShapeType::Line => {
            format!("{x:.2} {y:.2} m {:.2} {:.2} l", x + w, y + h)
        }
        SlideShapeType::Star5 => {
            let (cx, cy) = (x + w * 0.5, y + h * 0.5);
            let (rx, ry) = (w * 0.5, h * 0.5);
            let mut path = String::new();
            for i in 0..10 {
                let angle = -std::f64::consts::FRAC_PI_2 + (i as f64 * std::f64::consts::PI) / 5.0;
                let k = if i % 2 == 0 { 1.0 } else { 0.42 };
                let px = cx + angle.cos() * rx * k;
                let py = cy + angle.sin() * ry * k;
                if i == 0 {
                    path.push_str(&format!("{px:.2} {py:.2} m "));
                } else {
                    path.push_str(&format!("{px:.2} {py:.2} l "));
                }
            }
            path.push('h');
            path
        }
    }
}

fn draw_placeholders(cv: &mut PdfCanvas, slide: &RichSlide) {
    let (pw, ph) = (cv.pw, cv.ph);
    let has_t = !slide.title.is_empty();
    let has_b = !slide.bullets.is_empty();
    if !has_t && !has_b {
        return;
    }

    let bullets_text = slide
        .bullets
        .iter()
        .map(|b| format!("• {b}"))
        .collect::<Vec<_>>()
        .join("\n");
    match slide.layout {
        SlideMasterLayout::TitleSlide => {
            if has_t {
                cv.draw_text_box(
                    SlideBox {
                        x: 40.0,
                        y: ph * 0.28,
                        w: pw - 80.0,
                        h: 90.0,
                    },
                    &slide.title,
                    TextRun::aligned(28.0, 0x0F172A, SlideTextAlign::Center, true),
                    6.0,
                    true,
                );
            }
            if has_b {
                cv.draw_text_box(
                    SlideBox {
                        x: 60.0,
                        y: ph * 0.50,
                        w: pw - 120.0,
                        h: ph * 0.36,
                    },
                    &slide.bullets.join("\n"),
                    TextRun::aligned(16.0, 0x475569, SlideTextAlign::Center, false),
                    6.0,
                    false,
                );
            }
        }
        SlideMasterLayout::SectionHeader => {
            if has_t {
                cv.draw_text_box(
                    SlideBox {
                        x: 48.0,
                        y: ph * 0.36,
                        w: pw - 96.0,
                        h: 72.0,
                    },
                    &slide.title,
                    TextRun::plain(26.0, 0x0F172A, true),
                    4.0,
                    true,
                );
                cv.fill_rect(48.0, ph * 0.51, 96.0, 3.0, 0x2563EB);
            }
            if has_b {
                cv.draw_text_box(
                    SlideBox {
                        x: 48.0,
                        y: ph * 0.55,
                        w: pw - 96.0,
                        h: ph * 0.32,
                    },
                    &bullets_text,
                    TextRun::plain(14.0, 0x334155, false),
                    4.0,
                    false,
                );
            }
        }
        SlideMasterLayout::TwoColumn | SlideMasterLayout::Comparison => {
            if has_t {
                cv.draw_text_box(
                    SlideBox {
                        x: 36.0,
                        y: 28.0,
                        w: pw - 72.0,
                        h: 52.0,
                    },
                    &slide.title,
                    TextRun::plain(22.0, 0x0F172A, true),
                    4.0,
                    false,
                );
            }
            if has_b {
                let mid = slide.bullets.len().div_ceil(2);
                let col_w = (pw - 96.0) * 0.5;
                let left = slide.bullets[..mid]
                    .iter()
                    .map(|b| format!("• {b}"))
                    .collect::<Vec<_>>()
                    .join("\n");
                let right = slide.bullets[mid..]
                    .iter()
                    .map(|b| format!("• {b}"))
                    .collect::<Vec<_>>()
                    .join("\n");
                cv.draw_text_box(
                    SlideBox {
                        x: 36.0,
                        y: 94.0,
                        w: col_w,
                        h: ph - 128.0,
                    },
                    &left,
                    TextRun::plain(14.0, 0x1E293B, false),
                    4.0,
                    false,
                );
                cv.draw_text_box(
                    SlideBox {
                        x: 60.0 + col_w,
                        y: 94.0,
                        w: col_w,
                        h: ph - 128.0,
                    },
                    &right,
                    TextRun::plain(14.0, 0x1E293B, false),
                    4.0,
                    false,
                );
            }
        }
        SlideMasterLayout::TitleAndContent
        | SlideMasterLayout::Blank
        | SlideMasterLayout::TitleOnly
        | SlideMasterLayout::ContentWithCaption
        | SlideMasterLayout::PictureWithCaption => {
            if has_t {
                cv.draw_text_box(
                    SlideBox {
                        x: 36.0,
                        y: 28.0,
                        w: pw - 72.0,
                        h: 52.0,
                    },
                    &slide.title,
                    TextRun::plain(22.0, 0x0F172A, true),
                    4.0,
                    false,
                );
            }
            if has_b {
                cv.draw_text_box(
                    SlideBox {
                        x: 40.0,
                        y: 94.0,
                        w: pw - 80.0,
                        h: ph - 128.0,
                    },
                    &bullets_text,
                    TextRun::plain(14.0, 0x1E293B, false),
                    4.0,
                    false,
                );
            }
        }
    }
}

fn render_element(cv: &mut PdfCanvas, el: &SlideElement, fx: Option<&ElementFx>) {
    match el {
        SlideElement::TextBox {
            rect,
            text,
            font_size_pt,
            bold,
            italic,
            underline,
            align,
            color,
            fill,
            ..
        } => {
            if rect.w < 1.0 || rect.h < 1.0 {
                return;
            }
            let f = parse_rgb(fill.as_deref());
            if let Some(rgb) = f {
                cv.fill_rect(rect.x, rect.y, rect.w, rect.h, rgb);
            }
            let fg = contrast_rgb(f, parse_rgb(color.as_deref()));
            cv.draw_text_box(
                *rect,
                text,
                TextRun {
                    pt: *font_size_pt,
                    rgb: fg,
                    align: *align,
                    bold: *bold,
                    italic: *italic,
                    underline: *underline,
                },
                4.0,
                false,
            );
        }
        SlideElement::Shape {
            rect,
            shape_type,
            text,
            fill,
            stroke,
            stroke_width_pt,
            color,
            font_size_pt,
            bold,
            italic,
            underline,
            align,
            ..
        } => {
            let (f, s) = (parse_rgb(fill.as_deref()), parse_rgb(stroke.as_deref()));
            if rect.w <= 0.0 || rect.h <= 0.0 {
                let y_bot = cv.py(rect.y, rect.h);
                let (x2, y2) = (rect.x + rect.w, y_bot + rect.h);
                let path = format!("{:.2} {y_bot:.2} m {x2:.2} {y2:.2} l", rect.x);
                let col = s.or(f).unwrap_or(0x475569);
                cv.paint_path(&path, None, Some(col), stroke_width_pt.max(0.75));
            } else {
                let path = shape_path(*shape_type, rect.x, cv.py(rect.y, rect.h), rect.w, rect.h);
                cv.paint_path(&path, f, s, *stroke_width_pt);
            }
            if rect.w >= 1.0 && rect.h >= 1.0 {
                let fg = contrast_rgb(f, parse_rgb(color.as_deref()));
                cv.draw_text_box(
                    *rect,
                    text,
                    TextRun {
                        pt: *font_size_pt,
                        rgb: fg,
                        align: *align,
                        bold: *bold,
                        italic: *italic,
                        underline: *underline,
                    },
                    6.0,
                    true,
                );
            }
        }
        SlideElement::Image {
            rect, image, alt, ..
        } => {
            if rect.w <= 0.0 || rect.h <= 0.0 {
                return;
            }
            let py = cv.py(rect.y, rect.h);
            let tone = match cv.color_mode {
                SlideColorMode::Color => PdfImageTone::Color,
                SlideColorMode::Grayscale => PdfImageTone::Grayscale,
                SlideColorMode::BlackAndWhite => PdfImageTone::BlackAndWhite,
            };
            if let Some(obj) = pdf_image_object_with_tone(image, tone) {
                let xname = format!("Im{}", cv.xobjects.len() + 1);
                // A cropped picture is drawn at the size of the whole image, clipped to its frame.
                let crop = fx
                    .and_then(|f| f.crop)
                    .filter(|c| !c.is_none() && c.is_valid());
                let op = if let Some(c) = crop {
                    let side = |v: u32| f64::from(v) / 100_000.0;
                    let full_w = rect.w / (1.0 - side(c.left) - side(c.right));
                    let full_h = rect.h / (1.0 - side(c.top) - side(c.bottom));
                    format!(
                        "q {:.2} {py:.2} {:.2} {:.2} re W n {full_w:.2} 0 0 {full_h:.2} {:.2} {:.2} cm /{xname} Do Q",
                        rect.x,
                        rect.w,
                        rect.h,
                        rect.x - side(c.left) * full_w,
                        py - side(c.bottom) * full_h
                    )
                } else {
                    format!(
                        "q {:.2} 0 0 {:.2} {:.2} {py:.2} cm /{xname} Do Q",
                        rect.w, rect.h, rect.x
                    )
                };
                cv.ops.push(op);
                cv.xobjects.push((xname, obj));
            } else {
                cv.fill_rect(rect.x, rect.y, rect.w, rect.h, 0xF8FAFC);
                cv.stroke_rect(rect.x, rect.y, rect.w, rect.h, 0x94A3B8, 0.8);
                let label = if alt.is_empty() {
                    "[이미지]".to_string()
                } else {
                    format!("[이미지: {alt}]")
                };
                cv.draw_text_box(
                    *rect,
                    &label,
                    TextRun::aligned(10.0, 0x475569, SlideTextAlign::Center, false),
                    4.0,
                    true,
                );
            }
        }
        SlideElement::Table {
            rect,
            rows,
            header_row,
            fill,
            ..
        } => {
            let spans = fx.map_or(&[][..], |f| f.spans.as_slice());
            charts::draw_table(cv, *rect, rows, *header_row, fill.as_deref(), spans);
        }
        SlideElement::Chart {
            rect,
            chart_type,
            title,
            categories,
            series,
            legend,
            ..
        } => {
            charts::draw_chart(cv, *rect, *chart_type, title, categories, series, *legend);
        }
    }
}

/// Exports a [`RichSlideDeck`] as a multi-page pure vector PDF (one page per slide).
pub fn encode_slide_pdf(deck: &RichSlideDeck, title: &str) -> Result<Vec<u8>, ConsorsOfficeError> {
    encode_slide_pdf_with_options(deck, title, SlidePdfOptions::default())
}

/// Exports a [`RichSlideDeck`] as a multi-page PDF honoring color view mode and comment overlays.
pub fn encode_slide_pdf_with_options(
    deck: &RichSlideDeck,
    title: &str,
    opts: SlidePdfOptions,
) -> Result<Vec<u8>, ConsorsOfficeError> {
    deck.validate()?;
    let (pw, ph) = deck.stage_dimensions_pt();
    let effective_title = if title.trim().is_empty() {
        if deck.title.trim().is_empty() {
            "발표자료"
        } else {
            deck.title.as_str()
        }
    } else {
        title
    };
    let blank = [RichSlide {
        title: effective_title.to_string(),
        ..RichSlide::default()
    }];
    let slides_ref = ext::visible_slides(if deck.slides.is_empty() {
        &blank
    } else {
        &deck.slides
    });
    let emu = deck.stage_dimensions_emu();
    let mut pages = Vec::with_capacity(slides_ref.len());
    for (page_idx, &(slide_idx, slide)) in slides_ref.iter().enumerate() {
        let mut cv = PdfCanvas::new(pw, ph, opts.color_mode);
        ext::draw_background(&mut cv, slide);
        for mel in &deck.settings.master_elements {
            render_element(&mut cv, mel, None);
        }
        draw_placeholders(&mut cv, slide);
        // Objects hidden directly or through an ancestor group in the selection pane are omitted.
        for el in slide
            .elements
            .iter()
            .filter(|el| !slide.ext.is_element_hidden(el.id()))
        {
            ext::draw_element(&mut cv, slide, el);
        }
        ext::draw_footer(&mut cv, slide, slide_idx + 1, emu);
        if opts.include_comments && !slide.ext.comments.is_empty() {
            ext::draw_comments(&mut cv, slide);
        }
        pages.push(PdfPageEntry::Laid(PdfLaidPage {
            page_number: page_idx + 1,
            rotation_degrees: 0,
            width_pt: pw,
            height_pt: ph,
            content: cv.ops.join("\n"),
            xobjects: cv.xobjects,
            gradients: Vec::new(),
            icons: Vec::new(),
            deflate: false,
        }));
    }
    Ok(PdfSerializer::serialize_entries(
        effective_title,
        None,
        &pages,
    ))
}
