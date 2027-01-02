//! Slide PDF 1.7 export & PNG rasterization built on `slide_engine::oss_backend`,
//! `paint_ir::PageLayerTree`, workspace `pdf-writer`, and workspace `image`.
//!
//! Exports [`RichSlideDeck`] and raw `.pptx` packages to multi-page vector `%PDF-1.7`, supporting:
//! - Layout modes: full-bleed `Slides`, `NotesPages`, and `Handouts` (1/2/3/4/6/9 per page)
//! - Color modes: `Color`, `Grayscale`, and `BlackAndWhite`
//! - Isolated fonts (zero implicit system disk probes) with searchable Unicode `/F0`
//!   (`HYGoThic-Medium` / `UniKS-UCS2-H` + `ToUnicode` CMap) and Latin `/F1` (Helvetica)
//! - Vector chart rendering (column/bar/line/pie titles, axes, and series geometry) and cropped
//!   picture frame clipping (`<a:srcRect>`)
//! - First-slide PNG rasterization across `.pptx`/`.ppsx`/`.potx`, `.odp`, and `.ppt`

use std::collections::HashMap;
use std::fmt::Write as _;

use ::pdf_writer::types::{CidFontType, FontFlags, SystemInfo};
use ::pdf_writer::{Filter, Finish, Name, Pdf, Rect, Ref, Str, TextStr};
use image::codecs::png::PngEncoder;
use image::{ColorType, DynamicImage, GenericImageView, ImageEncoder, Rgba, RgbaImage};

use super::oss_backend::{
    emu_to_pt, parse_presentation, render_presentation_to_page_layer_tree, OoxmlSlidePackage,
    OssPresentation, OssSlideLimits, SlideElement as OssSlideElement, SlideModel,
    SlideRenderOptions,
};
use super::{legacy_ppt, odp, pptx};
use crate::odf_hwpx_codecs::OdfCodec;
use crate::paint_ir::{
    ColorRgba, PageLayerTree, PageNode, PaintOp, PathCommand, RectPt, TextRunOp,
};
use crate::pdf_stream_parser::encode_utf16be_hex_impl;
use crate::rich_slide::{RichSlide, RichSlideDeck, SlideBox, SlideElement, SlideTextAlign};
use crate::xml_stream::{attr, local_name, XmlEvent, XmlReader};
use crate::{ConsorsOfficeError, DocumentFormat, FormatDetector, MAX_IMAGE_PIXELS};

const KOREAN_CID_FONT: &str = "HYGoThic-Medium";
const KOREAN_CMAP: &str = "UniKS-UCS2-H";
const TO_UNICODE_CMAP: &str = "/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def\n/CMapName /Adobe-Identity-UCS def\n/CMapType 2 def\n1 begincodespacerange\n<0000> <FFFF>\nendcodespacerange\n1 beginbfrange\n<0000> <FFFF> <0000>\nendbfrange\nendcmap\nCMapName currentdict /CMap defineresource pop\nend\nend";

const LETTER_WIDTH_PT: f64 = 612.0;
const LETTER_HEIGHT_PT: f64 = 792.0;
const MAX_RASTER_DIM_PX: u32 = 4_096;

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
}

/// Page layout mode for slide PDF export (full slides, notes pages, or 1–9 slide handouts).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum SlidePdfLayout {
    #[default]
    Slides,
    NotesPages,
    Handouts {
        slides_per_page: u8,
        frame_slides: bool,
    },
}

/// Options controlling slide PDF output (`PD-488`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct SlidePdfOptions {
    pub color_mode: SlideColorMode,
    pub include_comments: bool,
}

/// Prepares a filtered deck for PDF export: omits hidden slides (unless all are hidden), drops
/// elements hidden directly or via a hidden ancestor group, prepends master elements, and injects
/// comment overlay badges when `include_comments` is enabled.
fn prepare_deck_for_pdf(
    deck: &RichSlideDeck,
    title: &str,
    include_comments: bool,
) -> RichSlideDeck {
    let effective_title = if title.trim().is_empty() {
        if deck.title.trim().is_empty() {
            "발표자료"
        } else {
            deck.title.as_str()
        }
    } else {
        title
    };
    let source_slides: Vec<RichSlide> = if deck.slides.is_empty() {
        vec![RichSlide {
            title: effective_title.to_string(),
            ..RichSlide::default()
        }]
    } else {
        deck.slides.clone()
    };

    let any_visible = source_slides.iter().any(|s| !s.ext.hidden);
    let (pw, ph) = deck.stage_dimensions_pt();
    let mut out_slides = Vec::with_capacity(source_slides.len());

    for (orig_idx, mut slide) in source_slides.into_iter().enumerate() {
        if any_visible && slide.ext.hidden {
            continue;
        }
        slide.ext.hidden = false;

        let hidden_ids: std::collections::HashSet<String> = slide
            .elements
            .iter()
            .filter(|el| slide.ext.is_element_hidden(el.id()))
            .map(|el| el.id().to_string())
            .collect();
        if !hidden_ids.is_empty() {
            slide.elements.retain(|el| !hidden_ids.contains(el.id()));
            slide.ext.fx.retain(|f| !hidden_ids.contains(&f.id));
            slide.ext.groups.clear();
            slide.ext.anims.clear();
        }

        if !deck.settings.master_elements.is_empty() {
            let mut combined =
                Vec::with_capacity(deck.settings.master_elements.len() + slide.elements.len());
            for (mi, mel) in deck.settings.master_elements.iter().enumerate() {
                let mut cloned = mel.clone();
                set_element_id(&mut cloned, format!("__master_{orig_idx}_{mi}"));
                combined.push(cloned);
            }
            combined.extend(slide.elements);
            slide.elements = combined;
        }

        if include_comments && !slide.ext.comments.is_empty() {
            for (ci, c) in slide.ext.comments.iter().enumerate() {
                let cx = c.x_eighth_pt.map_or((pw - 180.0).max(8.0), |v| {
                    (f64::from(v) / 8.0).clamp(4.0, (pw - 120.0).max(4.0))
                });
                let cy = c
                    .y_eighth_pt
                    .map_or((16.0 + (ci as f64) * 34.0).min((ph - 36.0).max(4.0)), |v| {
                        (f64::from(v) / 8.0).clamp(4.0, (ph - 36.0).max(4.0))
                    });
                let label = if c.author.is_empty() {
                    c.text.clone()
                } else {
                    format!("{}: {}", c.author, c.text)
                };
                slide.elements.push(SlideElement::TextBox {
                    id: format!("__comment_overlay_{orig_idx}_{ci}"),
                    rect: SlideBox {
                        x: cx,
                        y: cy,
                        w: 168.0_f64.min((pw - cx - 4.0).max(24.0)),
                        h: 28.0,
                    },
                    text: label,
                    font_size_pt: 9.0,
                    bold: false,
                    italic: false,
                    underline: false,
                    align: SlideTextAlign::Left,
                    color: Some("1E293B".to_string()),
                    fill: Some("FEF08A".to_string()),
                    role: None,
                });
            }
        }

        let elem_ids: std::collections::HashSet<&str> =
            slide.elements.iter().map(SlideElement::id).collect();
        slide.ext.prune(&elem_ids);
        out_slides.push(slide);
    }

    RichSlideDeck {
        title: effective_title.to_string(),
        is_slideshow: deck.is_slideshow,
        aspect: deck.aspect,
        orientation: deck.orientation,
        slides: out_slides,
        elements_rejected: 0,
        settings: deck.settings.clone(),
    }
}

fn set_element_id(el: &mut SlideElement, new_id: String) {
    match el {
        SlideElement::TextBox { id, .. }
        | SlideElement::Shape { id, .. }
        | SlideElement::Image { id, .. }
        | SlideElement::Table { id, .. }
        | SlideElement::Chart { id, .. } => *id = new_id,
    }
}

/// Maps an RGBA color to PDF `(r, g, b)` unit floats respecting [`SlideColorMode`].
fn map_color_rgb(
    color: ColorRgba,
    mode: SlideColorMode,
    is_text_or_stroke: bool,
) -> (f64, f64, f64) {
    let r = f64::from(color.r) / 255.0;
    let g = f64::from(color.g) / 255.0;
    let b = f64::from(color.b) / 255.0;
    match mode {
        SlideColorMode::Color => (r, g, b),
        SlideColorMode::Grayscale => {
            let luma = (0.299 * r + 0.587 * g + 0.114 * b).clamp(0.0, 1.0);
            (luma, luma, luma)
        }
        SlideColorMode::BlackAndWhite => {
            let luma = 0.299 * r + 0.587 * g + 0.114 * b;
            let white = if is_text_or_stroke {
                luma >= 0.85
            } else {
                luma >= 0.55
            };
            if white {
                (1.0, 1.0, 1.0)
            } else {
                (0.0, 0.0, 0.0)
            }
        }
    }
}

fn in_slide_latin_font(c: char) -> bool {
    matches!(c, ' '..='~' | '\u{A0}'..='\u{FF}')
}

fn unicode_text_ops_f0(x: f64, y: f64, size: f64, text: &str) -> String {
    if !text.chars().any(|c| matches!(c, '\u{A0}'..='\u{FF}')) {
        let hex = encode_utf16be_hex_impl(text);
        return format!("BT /F0 {size:.2} Tf {x:.2} {y:.2} Td <{hex}> Tj ET");
    }
    let mut out = String::from("BT");
    let (mut width_before, mut written) = (0.0_f64, 0.0_f64);
    let mut rest = text;
    while let Some(first) = rest.chars().next() {
        let latin = in_slide_latin_font(first);
        let end = rest
            .char_indices()
            .find(|&(_, c)| in_slide_latin_font(c) != latin)
            .map_or(rest.len(), |(i, _)| i);
        let (run, tail) = rest.split_at(end);
        let target = (width_before * 100.0).round() / 100.0;
        let (dx, dy) = if rest.len() == text.len() {
            (x, y)
        } else {
            (target - written, 0.0)
        };
        written = target;
        if latin {
            let literal = run.chars().fold(String::new(), |mut acc, c| {
                match c {
                    '\\' | '(' | ')' => {
                        acc.push('\\');
                        acc.push(c);
                    }
                    ' '..='~' => acc.push(c),
                    _ => {
                        let _ = write!(acc, "\\{:03o}", c as u32);
                    }
                }
                acc
            });
            let _ = write!(out, " /F1 {size:.2} Tf {dx:.2} {dy:.2} Td ({literal}) Tj");
        } else {
            let _ = write!(
                out,
                " /F0 {size:.2} Tf {dx:.2} {dy:.2} Td <{}> Tj",
                encode_utf16be_hex_impl(run)
            );
        }
        width_before += f64::from(crate::pdf_writer::mixed_units(run)) * size / 1000.0;
        rest = tail;
    }
    out.push_str(" ET");
    out
}

struct EncodedPdfImage {
    width: u32,
    height: u32,
    is_gray: bool,
    pixels: Vec<u8>,
    alpha: Option<Vec<u8>>,
}

/// Validates image header dimensions against [`MAX_IMAGE_PIXELS`] BEFORE allocating/decoding
/// any pixel buffer (PD-262 pre-decode bomb guard).
fn decode_bounded_image(raw: &[u8]) -> Option<DynamicImage> {
    let probe = image::ImageReader::new(std::io::Cursor::new(raw))
        .with_guessed_format()
        .ok()?;
    let (w, h) = probe.into_dimensions().ok()?;
    if w == 0 || h == 0 || u64::from(w).saturating_mul(u64::from(h)) > MAX_IMAGE_PIXELS {
        return None;
    }
    let mut limits = image::Limits::default();
    limits.max_image_width = Some(w);
    limits.max_image_height = Some(h);
    let mut reader = image::ImageReader::new(std::io::Cursor::new(raw))
        .with_guessed_format()
        .ok()?;
    reader.limits(limits);
    reader.decode().ok()
}

fn decode_image_for_pdf(raw: &[u8], mode: SlideColorMode) -> Option<EncodedPdfImage> {
    let dyn_img = decode_bounded_image(raw)?;
    let (w, h) = dyn_img.dimensions();
    let has_alpha = matches!(
        dyn_img,
        DynamicImage::ImageLumaA8(_)
            | DynamicImage::ImageLumaA16(_)
            | DynamicImage::ImageRgba8(_)
            | DynamicImage::ImageRgba16(_)
            | DynamicImage::ImageRgba32F(_)
    );
    let rgba = dyn_img.to_rgba8();
    let pixel_count = (w as usize).saturating_mul(h as usize);
    let alpha = if has_alpha {
        let mut a = Vec::with_capacity(pixel_count);
        for p in rgba.pixels() {
            a.push(p[3]);
        }
        Some(a)
    } else {
        None
    };

    match mode {
        SlideColorMode::Color => {
            let mut rgb = Vec::with_capacity(pixel_count.saturating_mul(3));
            for p in rgba.pixels() {
                rgb.push(p[0]);
                rgb.push(p[1]);
                rgb.push(p[2]);
            }
            Some(EncodedPdfImage {
                width: w,
                height: h,
                is_gray: false,
                pixels: rgb,
                alpha,
            })
        }
        SlideColorMode::Grayscale => {
            let mut gray = Vec::with_capacity(pixel_count);
            for p in rgba.pixels() {
                let l =
                    (0.299 * f64::from(p[0]) + 0.587 * f64::from(p[1]) + 0.114 * f64::from(p[2]))
                        .round()
                        .clamp(0.0, 255.0) as u8;
                gray.push(l);
            }
            Some(EncodedPdfImage {
                width: w,
                height: h,
                is_gray: true,
                pixels: gray,
                alpha,
            })
        }
        SlideColorMode::BlackAndWhite => {
            let mut bw = Vec::with_capacity(pixel_count);
            for p in rgba.pixels() {
                let l = 0.299 * f64::from(p[0]) + 0.587 * f64::from(p[1]) + 0.114 * f64::from(p[2]);
                bw.push(if l >= 128.0 { 255 } else { 0 });
            }
            Some(EncodedPdfImage {
                width: w,
                height: h,
                is_gray: true,
                pixels: bw,
                alpha,
            })
        }
    }
}

fn collect_picture_crops(elements: &[OssSlideElement], out: &mut HashMap<String, [i32; 4]>) {
    for el in elements {
        match el {
            OssSlideElement::Picture(pic) => {
                if let Some(sr) = pic.src_rect {
                    out.insert(pic.source_node_id.clone(), sr);
                }
            }
            OssSlideElement::Group(grp) => collect_picture_crops(&grp.children, out),
            OssSlideElement::Shape(_) | OssSlideElement::Table(_) => {}
        }
    }
}

struct ParsedSlideChart {
    bbox_pt: RectPt,
    title: String,
    is_pie: bool,
    values: Vec<f64>,
}

fn parse_chart_xml_summary(xml: &str) -> (String, bool, Vec<f64>) {
    let mut reader = XmlReader::with_budget(xml, 250_000);
    let mut in_title = false;
    let mut in_title_text = false;
    let mut in_val = false;
    let mut in_v = false;
    let mut is_pie = false;
    let mut title = String::new();
    let mut values: Vec<f64> = Vec::new();

    while let Ok(Some(ev)) = reader.next_event() {
        match ev {
            XmlEvent::Start { name, .. } => match local_name(name) {
                "title" => in_title = true,
                "t" if in_title => in_title_text = true,
                "pieChart" | "doughnutChart" | "pie3DChart" => is_pie = true,
                "val" => in_val = true,
                "v" if in_val => in_v = true,
                _ => {}
            },
            XmlEvent::End(name) => match local_name(name) {
                "title" => {
                    in_title = false;
                    in_title_text = false;
                }
                "t" => in_title_text = false,
                "val" => {
                    in_val = false;
                    in_v = false;
                }
                "v" => in_v = false,
                _ => {}
            },
            XmlEvent::Text(text) => {
                if in_title_text {
                    title.push_str(&text);
                } else if in_v && values.len() < 64 {
                    if let Ok(v) = text.trim().parse::<f64>() {
                        if v.is_finite() {
                            values.push(v);
                        }
                    }
                }
            }
        }
    }

    (title.trim().to_string(), is_pie, values)
}

fn extract_slide_charts(pkg: &OoxmlSlidePackage, slide_part: &str) -> Vec<ParsedSlideChart> {
    let Ok(xml) = pkg.get_xml(slide_part) else {
        return Vec::new();
    };
    let mut reader = XmlReader::with_budget(xml, 500_000);
    let mut in_frame = false;
    let mut in_xfrm = false;
    let mut x = 0i64;
    let mut y = 0i64;
    let mut cx = 0i64;
    let mut cy = 0i64;
    let mut chart_rid: Option<String> = None;
    let mut out = Vec::new();

    while let Ok(Some(ev)) = reader.next_event() {
        match ev {
            XmlEvent::Start { name, attrs } => match local_name(name) {
                "graphicFrame" => {
                    in_frame = true;
                    in_xfrm = false;
                    x = 0;
                    y = 0;
                    cx = 0;
                    cy = 0;
                    chart_rid = None;
                }
                "xfrm" if in_frame => in_xfrm = true,
                "off" if in_frame && in_xfrm => {
                    x = attr(&attrs, "x")
                        .and_then(|v| v.parse::<i64>().ok())
                        .unwrap_or(0);
                    y = attr(&attrs, "y")
                        .and_then(|v| v.parse::<i64>().ok())
                        .unwrap_or(0);
                }
                "ext" if in_frame && in_xfrm => {
                    cx = attr(&attrs, "cx")
                        .and_then(|v| v.parse::<i64>().ok())
                        .unwrap_or(0);
                    cy = attr(&attrs, "cy")
                        .and_then(|v| v.parse::<i64>().ok())
                        .unwrap_or(0);
                }
                "chart" if in_frame => {
                    if let Some(rid) = attr(&attrs, "r:id").or_else(|| attr(&attrs, "id")) {
                        chart_rid = Some(rid.into_owned());
                    }
                }
                _ => {}
            },
            XmlEvent::End(name) => match local_name(name) {
                "xfrm" if in_frame => in_xfrm = false,
                "graphicFrame" if in_frame => {
                    in_frame = false;
                    if let Some(rid) = chart_rid.take() {
                        let w = emu_to_pt(cx);
                        let h = emu_to_pt(cy);
                        if w > 0.0 && h > 0.0 {
                            if let Some(rel) = pkg.resolve_rel(slide_part, &rid) {
                                if !rel.is_external {
                                    if let Ok(chart_xml) = pkg.get_xml(&rel.target) {
                                        let (title, is_pie, values) =
                                            parse_chart_xml_summary(chart_xml);
                                        out.push(ParsedSlideChart {
                                            bbox_pt: RectPt::new(emu_to_pt(x), emu_to_pt(y), w, h),
                                            title,
                                            is_pie,
                                            values,
                                        });
                                    }
                                }
                            }
                        }
                    }
                }
                _ => {}
            },
            XmlEvent::Text(_) => {}
        }
    }

    out
}

fn emit_chart_pdf(
    chart: &ParsedSlideChart,
    page_height_pt: f64,
    mode: SlideColorMode,
    out: &mut String,
) {
    let bx = chart.bbox_pt.x;
    let by = page_height_pt - chart.bbox_pt.bottom();
    let bw = chart.bbox_pt.width;
    let bh = chart.bbox_pt.height;
    if bw <= 0.0 || bh <= 0.0 {
        return;
    }
    let (bg_r, bg_g, bg_b) = map_color_rgb(ColorRgba::rgb(248, 250, 252), mode, false);
    let (br_r, br_g, br_b) = map_color_rgb(ColorRgba::rgb(203, 213, 225), mode, true);
    let _ = writeln!(
        out,
        "q {bg_r:.4} {bg_g:.4} {bg_b:.4} rg {bx:.2} {by:.2} {bw:.2} {bh:.2} re f 0.75 w {br_r:.4} {br_g:.4} {br_b:.4} RG {bx:.2} {by:.2} {bw:.2} {bh:.2} re S Q"
    );

    if !chart.title.is_empty() {
        let (tr, tg, tb) = map_color_rgb(ColorRgba::rgb(15, 23, 42), mode, true);
        let ty = by + bh - 18.0;
        let _ = writeln!(out, "{tr:.4} {tg:.4} {tb:.4} rg");
        out.push_str(&unicode_text_ops_f0(bx + 10.0, ty, 11.0, &chart.title));
        out.push('\n');
    }

    const PALETTE: [ColorRgba; 6] = [
        ColorRgba::rgb(37, 99, 235),
        ColorRgba::rgb(16, 185, 129),
        ColorRgba::rgb(245, 158, 11),
        ColorRgba::rgb(139, 92, 246),
        ColorRgba::rgb(236, 72, 153),
        ColorRgba::rgb(14, 165, 233),
    ];

    let plot_x = bx + 16.0;
    let plot_y = by + 16.0;
    let plot_w = (bw - 32.0).max(8.0);
    let plot_h = (bh - 42.0).max(8.0);

    if chart.is_pie {
        let radius = (plot_w.min(plot_h) * 0.42).max(4.0);
        let cx = plot_x + plot_w * 0.5;
        let cy = plot_y + plot_h * 0.5;
        let k = radius * 0.552_284_749_8;
        let (r, g, b) = map_color_rgb(PALETTE[0], mode, false);
        let _ = writeln!(
            out,
            "q {r:.4} {g:.4} {b:.4} rg {:.2} {:.2} m {:.2} {:.2} {:.2} {:.2} {:.2} {:.2} c {:.2} {:.2} {:.2} {:.2} {:.2} {:.2} c {:.2} {:.2} {:.2} {:.2} {:.2} {:.2} c {:.2} {:.2} {:.2} {:.2} {:.2} {:.2} c h f Q",
            cx + radius, cy,
            cx + radius, cy + k, cx + k, cy + radius, cx, cy + radius,
            cx - k, cy + radius, cx - radius, cy + k, cx - radius, cy,
            cx - radius, cy - k, cx - k, cy - radius, cx, cy - radius,
            cx + k, cy - radius, cx + radius, cy - k, cx + radius, cy
        );
    } else {
        // Axes
        let (ar, ag, ab) = map_color_rgb(ColorRgba::rgb(100, 116, 139), mode, true);
        let _ = writeln!(
            out,
            "q 0.75 w {ar:.4} {ag:.4} {ab:.4} RG {plot_x:.2} {:.2} m {plot_x:.2} {plot_y:.2} l {:.2} {plot_y:.2} l S Q",
            plot_y + plot_h,
            plot_x + plot_w
        );
        let vals: Vec<f64> = if chart.values.is_empty() {
            vec![1.0]
        } else {
            chart.values.iter().copied().take(12).collect()
        };
        let max_v = vals
            .iter()
            .fold(0.0_f64, |acc, &v| acc.max(v.abs()))
            .max(1e-6);
        let step = plot_w / (vals.len() as f64);
        let bar_w = (step * 0.65).max(2.0);
        for (i, &v) in vals.iter().enumerate() {
            let bh_i = ((v.abs() / max_v) * plot_h).max(1.0);
            let bx_i = plot_x + (i as f64) * step + (step - bar_w) * 0.5;
            let (r, g, b) = map_color_rgb(PALETTE[i % PALETTE.len()], mode, false);
            let _ = writeln!(
                out,
                "q {r:.4} {g:.4} {b:.4} rg {bx_i:.2} {plot_y:.2} {bar_w:.2} {bh_i:.2} re f Q"
            );
        }
    }
}

struct PdfSlidePageOut {
    width_pt: f64,
    height_pt: f64,
    content: String,
    image_names: Vec<(String, String)>,
}

fn emit_page_ops_into_stream(
    page: &PageNode,
    slide_model: Option<&SlideModel>,
    mode: SlideColorMode,
    pkg: &OoxmlSlidePackage,
    images_by_res: &mut HashMap<String, EncodedPdfImage>,
    page_images: &mut Vec<(String, String)>,
    out: &mut String,
) {
    let ph = page.height_pt;
    let pdf_y = |top_y: f64| ph - top_y;
    let mut img_name_map: HashMap<String, String> = HashMap::new();
    let mut picture_crops: HashMap<String, [i32; 4]> = HashMap::new();
    if let Some(sm) = slide_model {
        collect_picture_crops(&sm.elements, &mut picture_crops);
        collect_picture_crops(&sm.inherited_elements, &mut picture_crops);
    }

    for layer in &page.layers {
        for op in &layer.ops {
            match op {
                PaintOp::FillRect(fill) => {
                    if fill.color.a == 0 || fill.bbox_pt.width <= 0.0 || fill.bbox_pt.height <= 0.0
                    {
                        continue;
                    }
                    let (r, g, b) = map_color_rgb(fill.color, mode, false);
                    let x = fill.bbox_pt.x;
                    let y = pdf_y(fill.bbox_pt.bottom());
                    let w = fill.bbox_pt.width;
                    let h = fill.bbox_pt.height;
                    if fill.corner_radius_pt > 0.0 {
                        let rad = fill.corner_radius_pt.min(w * 0.5).min(h * 0.5);
                        let k = rad * 0.552_284_749_8;
                        let _ = writeln!(
                            out,
                            "q {r:.4} {g:.4} {b:.4} rg {:.2} {:.2} m {:.2} {:.2} l {:.2} {:.2} {:.2} {:.2} {:.2} {:.2} c {:.2} {:.2} l {:.2} {:.2} {:.2} {:.2} {:.2} {:.2} c {:.2} {:.2} l {:.2} {:.2} {:.2} {:.2} {:.2} {:.2} c {:.2} {:.2} l {:.2} {:.2} {:.2} {:.2} {:.2} {:.2} c h f Q",
                            x + rad, y,
                            x + w - rad, y,
                            x + w - rad + k, y, x + w, y + rad - k, x + w, y + rad,
                            x + w, y + h - rad,
                            x + w, y + h - rad + k, x + w - rad + k, y + h, x + w - rad, y + h,
                            x + rad, y + h,
                            x + rad - k, y + h, x, y + h - rad + k, x, y + h - rad,
                            x, y + rad,
                            x, y + rad - k, x + rad - k, y, x + rad, y
                        );
                    } else {
                        let _ = writeln!(
                            out,
                            "q {r:.4} {g:.4} {b:.4} rg {x:.2} {y:.2} {w:.2} {h:.2} re f Q"
                        );
                    }
                }
                PaintOp::StrokeRect(stroke) => {
                    if stroke.color.a == 0
                        || stroke.stroke_width_pt <= 0.0
                        || stroke.bbox_pt.width <= 0.0
                        || stroke.bbox_pt.height <= 0.0
                    {
                        continue;
                    }
                    let (r, g, b) = map_color_rgb(stroke.color, mode, true);
                    let x = stroke.bbox_pt.x;
                    let y = pdf_y(stroke.bbox_pt.bottom());
                    let w = stroke.bbox_pt.width;
                    let h = stroke.bbox_pt.height;
                    let lw = stroke.stroke_width_pt.max(0.25);
                    let _ = writeln!(
                        out,
                        "q {lw:.2} w {r:.4} {g:.4} {b:.4} RG {x:.2} {y:.2} {w:.2} {h:.2} re S Q"
                    );
                }
                PaintOp::Path(path) => {
                    if path.commands.is_empty() {
                        continue;
                    }
                    let has_fill = path.fill.is_some_and(|c| c.a > 0);
                    let has_stroke = path
                        .stroke
                        .is_some_and(|s| s.color.a > 0 && s.width_pt > 0.0);
                    if !has_fill && !has_stroke {
                        continue;
                    }
                    let mut seg = String::from("q ");
                    if let Some(fc) = path.fill.filter(|c| c.a > 0) {
                        let (r, g, b) = map_color_rgb(fc, mode, false);
                        let _ = write!(seg, "{r:.4} {g:.4} {b:.4} rg ");
                    }
                    if let Some(st) = path.stroke.filter(|s| s.color.a > 0 && s.width_pt > 0.0) {
                        let (r, g, b) = map_color_rgb(st.color, mode, true);
                        let _ = write!(seg, "{:.2} w {r:.4} {g:.4} {b:.4} RG ", st.width_pt);
                    }
                    let mut cur = (0.0_f64, 0.0_f64);
                    for cmd in &path.commands {
                        match *cmd {
                            PathCommand::MoveTo { to } => {
                                let y = pdf_y(to.y);
                                let _ = write!(seg, "{:.2} {y:.2} m ", to.x);
                                cur = (to.x, y);
                            }
                            PathCommand::LineTo { to } => {
                                let y = pdf_y(to.y);
                                let _ = write!(seg, "{:.2} {y:.2} l ", to.x);
                                cur = (to.x, y);
                            }
                            PathCommand::QuadTo { ctrl, to } => {
                                let cy = pdf_y(ctrl.y);
                                let ty = pdf_y(to.y);
                                let c1x = cur.0 + (2.0 / 3.0) * (ctrl.x - cur.0);
                                let c1y = cur.1 + (2.0 / 3.0) * (cy - cur.1);
                                let c2x = to.x + (2.0 / 3.0) * (ctrl.x - to.x);
                                let c2y = ty + (2.0 / 3.0) * (cy - ty);
                                let _ = write!(
                                    seg,
                                    "{c1x:.2} {c1y:.2} {c2x:.2} {c2y:.2} {:.2} {ty:.2} c ",
                                    to.x
                                );
                                cur = (to.x, ty);
                            }
                            PathCommand::CubicTo { ctrl1, ctrl2, to } => {
                                let y1 = pdf_y(ctrl1.y);
                                let y2 = pdf_y(ctrl2.y);
                                let ty = pdf_y(to.y);
                                let _ = write!(
                                    seg,
                                    "{:.2} {y1:.2} {:.2} {y2:.2} {:.2} {ty:.2} c ",
                                    ctrl1.x, ctrl2.x, to.x
                                );
                                cur = (to.x, ty);
                            }
                            PathCommand::Close => {
                                seg.push_str("h ");
                            }
                        }
                    }
                    match (has_fill, has_stroke) {
                        (true, true) => seg.push_str("B Q\n"),
                        (true, false) => seg.push_str("f Q\n"),
                        (false, true) => seg.push_str("S Q\n"),
                        (false, false) => {}
                    }
                    out.push_str(&seg);
                }
                PaintOp::ImageRef(img) => {
                    if img.bbox_pt.width <= 0.0 || img.bbox_pt.height <= 0.0 {
                        continue;
                    }
                    if !images_by_res.contains_key(&img.resource_id) {
                        if let Some(raw) = pkg.get_bytes(&img.resource_id) {
                            if let Some(decoded) = decode_image_for_pdf(raw, mode) {
                                images_by_res.insert(img.resource_id.clone(), decoded);
                            }
                        }
                    }
                    if !images_by_res.contains_key(&img.resource_id) {
                        continue;
                    }
                    let pdf_name = if let Some(existing) = img_name_map.get(&img.resource_id) {
                        existing.clone()
                    } else {
                        let name = format!("Im{}", page_images.len() + 1);
                        img_name_map.insert(img.resource_id.clone(), name.clone());
                        page_images.push((name.clone(), img.resource_id.clone()));
                        name
                    };
                    let fx = img.bbox_pt.x;
                    let fy = pdf_y(img.bbox_pt.bottom());
                    let fw = img.bbox_pt.width;
                    let fh = img.bbox_pt.height;
                    if let Some(&[l, t, r, b]) = picture_crops.get(&img.anchor.source_node_id) {
                        let lf = f64::from(l) / 100_000.0;
                        let tf = f64::from(t) / 100_000.0;
                        let rf = f64::from(r) / 100_000.0;
                        let bf = f64::from(b) / 100_000.0;
                        let vis_w = (1.0 - lf - rf).max(0.01);
                        let vis_h = (1.0 - tf - bf).max(0.01);
                        let full_w = fw / vis_w;
                        let full_h = fh / vis_h;
                        let ix = fx - lf * full_w;
                        let iy = fy - bf * full_h;
                        let _ = writeln!(
                            out,
                            "q\n{fx:.4} {fy:.4} {fw:.4} {fh:.4} re W n\nq {full_w:.4} 0.0000 0.0000 {full_h:.4} {ix:.4} {iy:.4} cm /{pdf_name} Do Q\nQ"
                        );
                    } else {
                        let _ = writeln!(
                            out,
                            "q {fw:.4} 0.0000 0.0000 {fh:.4} {fx:.4} {fy:.4} cm /{pdf_name} Do Q"
                        );
                    }
                }
                PaintOp::TextRun(run) => {
                    emit_text_run_pdf(run, ph, mode, out);
                }
                PaintOp::ClipPush(clip) => {
                    let x = clip.bbox_pt.x;
                    let y = pdf_y(clip.bbox_pt.bottom());
                    let w = clip.bbox_pt.width;
                    let h = clip.bbox_pt.height;
                    let _ = writeln!(out, "q {x:.2} {y:.2} {w:.2} {h:.2} re W n");
                }
                PaintOp::ClipPop => {
                    out.push_str("Q\n");
                }
                PaintOp::GroupPush(_) => {
                    out.push_str("q\n");
                }
                PaintOp::GroupPop => {
                    out.push_str("Q\n");
                }
            }
        }
    }

    if let Some(sm) = slide_model {
        for chart in extract_slide_charts(pkg, &sm.part_path) {
            emit_chart_pdf(&chart, ph, mode, out);
        }
    }
}

fn emit_text_run_pdf(run: &TextRunOp, page_height_pt: f64, mode: SlideColorMode, out: &mut String) {
    if run.text.is_empty() || run.color.a == 0 {
        return;
    }
    let (r, g, b) = map_color_rgb(run.color, mode, true);
    let size = run.font_size_pt.clamp(4.0, 288.0);
    let x = run.bbox_pt.x;
    let baseline_y = page_height_pt - run.baseline_y_pt;
    let _ = writeln!(out, "{r:.4} {g:.4} {b:.4} rg");
    out.push_str(&unicode_text_ops_f0(x, baseline_y, size, &run.text));
    out.push('\n');
}

fn handout_grid(slides_per_page: u8) -> (usize, usize) {
    match slides_per_page {
        1 => (1, 1),
        2 => (1, 2),
        3 => (1, 3),
        4 => (2, 2),
        6 => (2, 3),
        9 => (3, 3),
        _ => (2, 3),
    }
}

fn build_pdf_pages(
    tree: &PageLayerTree,
    pres: &OssPresentation,
    pkg: &OoxmlSlidePackage,
    color_mode: SlideColorMode,
    layout: SlidePdfLayout,
) -> (Vec<PdfSlidePageOut>, HashMap<String, EncodedPdfImage>) {
    let mut images_by_res: HashMap<String, EncodedPdfImage> = HashMap::new();
    let mut out_pages: Vec<PdfSlidePageOut> = Vec::new();

    match layout {
        SlidePdfLayout::Slides => {
            for (idx, page) in tree.pages.iter().enumerate() {
                let mut content = String::new();
                let mut page_images = Vec::new();
                emit_page_ops_into_stream(
                    page,
                    pres.slides.get(idx),
                    color_mode,
                    pkg,
                    &mut images_by_res,
                    &mut page_images,
                    &mut content,
                );
                out_pages.push(PdfSlidePageOut {
                    width_pt: page.width_pt,
                    height_pt: page.height_pt,
                    content,
                    image_names: page_images,
                });
            }
        }
        SlidePdfLayout::NotesPages => {
            for (idx, page) in tree.pages.iter().enumerate() {
                let mut content = String::new();
                let mut page_images = Vec::new();
                let margin = 48.0;
                let max_w = LETTER_WIDTH_PT - margin * 2.0;
                let max_h = LETTER_HEIGHT_PT * 0.44;
                let scale = (max_w / page.width_pt.max(1.0)).min(max_h / page.height_pt.max(1.0));
                let draw_w = page.width_pt * scale;
                let draw_h = page.height_pt * scale;
                let tx = (LETTER_WIDTH_PT - draw_w) * 0.5;
                let ty = LETTER_HEIGHT_PT - margin - draw_h;

                let _ = writeln!(content, "q {scale:.6} 0 0 {scale:.6} {tx:.2} {ty:.2} cm");
                emit_page_ops_into_stream(
                    page,
                    pres.slides.get(idx),
                    color_mode,
                    pkg,
                    &mut images_by_res,
                    &mut page_images,
                    &mut content,
                );
                content.push_str("Q\n");
                let _ = writeln!(
                    content,
                    "q 0.75 w 0.0000 0.0000 0.0000 RG {tx:.2} {ty:.2} {draw_w:.2} {draw_h:.2} re S Q"
                );

                let notes_top = ty - 28.0;
                let mut cursor_y = notes_top;
                if let Some(slide_model) = pres.slides.get(idx) {
                    let _ = writeln!(content, "0.0000 0.0000 0.0000 rg");
                    for para in &slide_model.notes_text {
                        for line in para.lines() {
                            let trimmed = line.trim();
                            if trimmed.is_empty() || cursor_y < margin {
                                continue;
                            }
                            content.push_str(&unicode_text_ops_f0(margin, cursor_y, 11.0, trimmed));
                            content.push('\n');
                            cursor_y -= 15.0;
                        }
                    }
                }

                out_pages.push(PdfSlidePageOut {
                    width_pt: LETTER_WIDTH_PT,
                    height_pt: LETTER_HEIGHT_PT,
                    content,
                    image_names: page_images,
                });
            }
        }
        SlidePdfLayout::Handouts {
            slides_per_page,
            frame_slides,
        } => {
            let (cols, rows) = handout_grid(slides_per_page);
            let per_page = (cols * rows).max(1);
            let margin = 36.0;
            let gutter = 18.0;
            let avail_w = LETTER_WIDTH_PT - margin * 2.0 - gutter * (cols.saturating_sub(1) as f64);
            let avail_h =
                LETTER_HEIGHT_PT - margin * 2.0 - gutter * (rows.saturating_sub(1) as f64);
            let cell_w = avail_w / (cols as f64);
            let cell_h = avail_h / (rows as f64);

            for (chunk_idx, chunk) in tree.pages.chunks(per_page).enumerate() {
                let mut content = String::new();
                let mut page_images = Vec::new();
                for (slot_idx, page) in chunk.iter().enumerate() {
                    let slide_idx = chunk_idx * per_page + slot_idx;
                    let col = slot_idx % cols;
                    let row = slot_idx / cols;
                    let box_w = if slides_per_page == 3 {
                        cell_w * 0.48
                    } else {
                        cell_w
                    };
                    let scale =
                        (box_w / page.width_pt.max(1.0)).min(cell_h / page.height_pt.max(1.0));
                    let draw_w = page.width_pt * scale;
                    let draw_h = page.height_pt * scale;
                    let cell_x = margin + (col as f64) * (cell_w + gutter);
                    let cell_top = LETTER_HEIGHT_PT - margin - (row as f64) * (cell_h + gutter);
                    let tx = if slides_per_page == 3 {
                        cell_x
                    } else {
                        cell_x + (cell_w - draw_w) * 0.5
                    };
                    let ty = cell_top - draw_h - (cell_h - draw_h) * 0.5;

                    let _ = writeln!(content, "q {scale:.6} 0 0 {scale:.6} {tx:.2} {ty:.2} cm");
                    emit_page_ops_into_stream(
                        page,
                        pres.slides.get(slide_idx),
                        color_mode,
                        pkg,
                        &mut images_by_res,
                        &mut page_images,
                        &mut content,
                    );
                    content.push_str("Q\n");

                    if frame_slides {
                        let _ = writeln!(
                            content,
                            "q 0.75 w 0.0000 0.0000 0.0000 RG {tx:.2} {ty:.2} {draw_w:.2} {draw_h:.2} re S Q"
                        );
                    }
                    if slides_per_page == 3 {
                        let lines_x0 = tx + draw_w + 18.0;
                        let lines_x1 = LETTER_WIDTH_PT - margin;
                        for li in 0..5 {
                            let ly = ty + draw_h - 14.0 - (li as f64) * (draw_h / 5.5);
                            let _ = writeln!(
                                content,
                                "q 0.50 w 0.5000 0.5000 0.5000 RG {lines_x0:.2} {ly:.2} m {lines_x1:.2} {ly:.2} l S Q"
                            );
                        }
                    }
                }
                out_pages.push(PdfSlidePageOut {
                    width_pt: LETTER_WIDTH_PT,
                    height_pt: LETTER_HEIGHT_PT,
                    content,
                    image_names: page_images,
                });
            }
        }
    }

    (out_pages, images_by_res)
}

fn serialize_slide_pdf_1_7(
    title: &str,
    pages: &[PdfSlidePageOut],
    images_by_res: &HashMap<String, EncodedPdfImage>,
) -> Vec<u8> {
    let mut pdf = Pdf::with_capacity(8192);
    pdf.set_version(1, 7);

    let catalog_ref = Ref::new(1);
    let pages_ref = Ref::new(2);
    let mut next_id = 3i32;
    let mut alloc = || {
        let r = Ref::new(next_id);
        next_id += 1;
        r
    };

    let latin_font = alloc();
    let korean_font = alloc();
    let cid_font_ref = alloc();
    let descriptor_ref = alloc();
    let cmap_ref = alloc();
    let info_ref = alloc();

    let mut image_refs: HashMap<String, (Ref, Option<Ref>)> = HashMap::new();
    let mut ordered_res_ids: Vec<String> = images_by_res.keys().cloned().collect();
    ordered_res_ids.sort();
    for res_id in &ordered_res_ids {
        let img = &images_by_res[res_id];
        let img_ref = alloc();
        let mask_ref = img.alpha.as_ref().map(|_| alloc());
        image_refs.insert(res_id.clone(), (img_ref, mask_ref));
    }

    let mut page_refs: Vec<(Ref, Ref)> = Vec::with_capacity(pages.len());
    for _ in pages {
        page_refs.push((alloc(), alloc()));
    }

    pdf.catalog(catalog_ref).pages(pages_ref);
    pdf.pages(pages_ref)
        .count(i32::try_from(pages.len()).unwrap_or(i32::MAX))
        .kids(page_refs.iter().map(|&(p, _)| p));

    pdf.type1_font(latin_font)
        .base_font(Name(b"Helvetica"))
        .encoding_predefined(Name(b"WinAnsiEncoding"));
    let korean_name = format!("{KOREAN_CID_FONT}-{KOREAN_CMAP}");
    pdf.type0_font(korean_font)
        .base_font(Name(korean_name.as_bytes()))
        .encoding_predefined(Name(KOREAN_CMAP.as_bytes()))
        .descendant_font(cid_font_ref)
        .to_unicode(cmap_ref);
    let mut cid_font = pdf.cid_font(cid_font_ref);
    cid_font
        .subtype(CidFontType::Type0)
        .base_font(Name(KOREAN_CID_FONT.as_bytes()))
        .system_info(SystemInfo {
            registry: Str(b"Adobe"),
            ordering: Str(b"Korea1"),
            supplement: 1,
        })
        .font_descriptor(descriptor_ref)
        .default_width(1000.0);
    cid_font
        .widths()
        .consecutive(1, crate::pdf_text_wrap::cid_ascii_widths());
    cid_font.finish();
    pdf.font_descriptor(descriptor_ref)
        .name(Name(KOREAN_CID_FONT.as_bytes()))
        .flags(FontFlags::SYMBOLIC)
        .bbox(Rect::new(-6.0, -145.0, 1003.0, 880.0))
        .italic_angle(0.0)
        .ascent(880.0)
        .descent(-120.0)
        .cap_height(880.0)
        .stem_v(93.0);
    pdf.cmap(cmap_ref, TO_UNICODE_CMAP.as_bytes())
        .name(Name(b"Adobe-Identity-UCS"));

    for res_id in &ordered_res_ids {
        let img = &images_by_res[res_id];
        let (img_ref, mask_ref) = image_refs[res_id];
        let compressed = miniz_oxide::deflate::compress_to_vec_zlib(&img.pixels, 6);
        let mut xobj = pdf.image_xobject(img_ref, &compressed);
        xobj.filter(Filter::FlateDecode);
        xobj.width(img.width as i32);
        xobj.height(img.height as i32);
        xobj.bits_per_component(8);
        if img.is_gray {
            xobj.color_space().device_gray();
        } else {
            xobj.color_space().device_rgb();
        }
        if let Some(mref) = mask_ref {
            xobj.s_mask(mref);
        }
        xobj.finish();

        if let (Some(alpha_bytes), Some(mref)) = (&img.alpha, mask_ref) {
            let compressed_alpha = miniz_oxide::deflate::compress_to_vec_zlib(alpha_bytes, 6);
            let mut smask = pdf.image_xobject(mref, &compressed_alpha);
            smask.filter(Filter::FlateDecode);
            smask.width(img.width as i32);
            smask.height(img.height as i32);
            smask.bits_per_component(8);
            smask.color_space().device_gray();
            smask.finish();
        }
    }

    for (idx, (page, &(p_ref, c_ref))) in pages.iter().zip(&page_refs).enumerate() {
        let mut pdf_page = pdf.page(p_ref);
        pdf_page.parent(pages_ref);
        pdf_page.media_box(Rect::new(
            0.0,
            0.0,
            page.width_pt as f32,
            page.height_pt as f32,
        ));
        pdf_page.contents(c_ref);
        pdf_page.pair(Name(b"PageNumber"), (idx + 1) as i32);
        let mut res = pdf_page.resources();
        {
            let mut fonts = res.fonts();
            fonts.pair(Name(b"F0"), korean_font);
            fonts.pair(Name(b"F1"), latin_font);
        }
        if !page.image_names.is_empty() {
            let mut xobjs = res.x_objects();
            for (pdf_name, res_id) in &page.image_names {
                if let Some(&(img_ref, _)) = image_refs.get(res_id) {
                    xobjs.pair(Name(pdf_name.as_bytes()), img_ref);
                }
            }
        }
        res.finish();
        pdf_page.finish();
        pdf.stream(c_ref, page.content.as_bytes());
    }

    pdf.document_info(info_ref)
        .title(TextStr(title))
        .producer(TextStr("ConsorsOffice"));

    let mut bytes = pdf.finish();
    bytes.push(b'\n');
    bytes
}

/// Exports a [`RichSlideDeck`] as a multi-page pure vector `%PDF-1.7`.
pub fn encode_slide_pdf(deck: &RichSlideDeck, title: &str) -> Result<Vec<u8>, ConsorsOfficeError> {
    encode_slide_pdf_with_options(deck, title, SlidePdfOptions::default())
}

/// Exports a [`RichSlideDeck`] as a multi-page vector `%PDF-1.7` honoring color view mode and
/// comment overlays.
pub fn encode_slide_pdf_with_options(
    deck: &RichSlideDeck,
    title: &str,
    opts: SlidePdfOptions,
) -> Result<Vec<u8>, ConsorsOfficeError> {
    deck.validate()?;
    let prepared = prepare_deck_for_pdf(deck, title, opts.include_comments);
    let pptx_bytes = pptx::pack_pptx_rich(&prepared, false)?;
    export_pptx_to_pdf_with_layout(
        &pptx_bytes,
        Some(prepared.title.as_str()),
        opts.color_mode,
        SlidePdfLayout::Slides,
        false,
        None,
    )
}

/// Exports raw `.pptx` bytes directly to `%PDF-1.7` with isolated fonts.
pub fn export_pptx_to_pdf(
    pptx_bytes: &[u8],
    title: Option<&str>,
    color_mode: SlideColorMode,
    regular_ttf: Option<&[u8]>,
) -> Result<Vec<u8>, ConsorsOfficeError> {
    export_pptx_to_pdf_with_layout(
        pptx_bytes,
        title,
        color_mode,
        SlidePdfLayout::Slides,
        regular_ttf.is_some(),
        regular_ttf,
    )
}

/// Exports raw `.pptx` bytes to `%PDF-1.7` with full layout mode (`Slides`, `NotesPages`,
/// `Handouts` 1–9) and color mode (`Color`, `Grayscale`, `BlackAndWhite`) under isolated fonts.
pub fn export_pptx_to_pdf_with_layout(
    pptx_bytes: &[u8],
    title: Option<&str>,
    color_mode: SlideColorMode,
    layout: SlidePdfLayout,
    _embed_truetype: bool,
    _regular_ttf: Option<&[u8]>,
) -> Result<Vec<u8>, ConsorsOfficeError> {
    if crate::encrypted_container::is_ole2_offcrypto_encrypted(pptx_bytes) {
        return Err(ConsorsOfficeError::EncryptedDocumentUnsupported(
            DocumentFormat::Pptx,
        ));
    }
    let limits = OssSlideLimits::default();
    let pkg = OoxmlSlidePackage::open_with_limits(pptx_bytes, &limits)?;
    let pres = parse_presentation(&pkg, &limits, title.map(str::to_string))?;
    let tree = render_presentation_to_page_layer_tree(&pres, &SlideRenderOptions::default())?;
    let (pages, images_by_res) = build_pdf_pages(&tree, &pres, &pkg, color_mode, layout);
    let doc_title = title.filter(|s| !s.trim().is_empty()).unwrap_or("발표자료");
    Ok(serialize_slide_pdf_1_7(doc_title, &pages, &images_by_res))
}

fn is_odp_zip_bytes(bytes: &[u8]) -> bool {
    if !bytes.starts_with(&FormatDetector::ZIP_MAGIC) {
        return false;
    }
    let needle = OdfCodec::MIMETYPE_ODP.as_bytes();
    if bytes.len() <= 256 && bytes.windows(needle.len()).any(|w| w == needle) {
        return true;
    }
    let prefix = &bytes[..bytes.len().min(256)];
    if prefix.windows(needle.len()).any(|w| w == needle) {
        return true;
    }
    crate::ZipArchiveCodec::any_selected_entry(
        bytes,
        &super::consorsoffice_slide_zip_policy(),
        |p| p == "mimetype",
        |e| std::str::from_utf8(&e.data).is_ok_and(|s| s.trim() == OdfCodec::MIMETYPE_ODP),
    )
}

fn blend_pixel(img: &mut RgbaImage, x: u32, y: u32, src: ColorRgba) {
    if src.a == 0 || x >= img.width() || y >= img.height() {
        return;
    }
    let dst = img.get_pixel(x, y);
    if src.a == 255 {
        img.put_pixel(x, y, Rgba([src.r, src.g, src.b, 255]));
        return;
    }
    let sa = u32::from(src.a);
    let inv = 255 - sa;
    let r = ((u32::from(src.r) * sa + u32::from(dst[0]) * inv) / 255) as u8;
    let g = ((u32::from(src.g) * sa + u32::from(dst[1]) * inv) / 255) as u8;
    let b = ((u32::from(src.b) * sa + u32::from(dst[2]) * inv) / 255) as u8;
    img.put_pixel(x, y, Rgba([r, g, b, 255]));
}

fn fill_rect_px(img: &mut RgbaImage, rect: RectPt, scale: f64, color: ColorRgba) {
    if color.a == 0 || rect.width <= 0.0 || rect.height <= 0.0 {
        return;
    }
    let w = img.width() as i64;
    let h = img.height() as i64;
    let x0 = (rect.x * scale).floor().max(0.0) as i64;
    let y0 = (rect.y * scale).floor().max(0.0) as i64;
    let x1 = (rect.right() * scale).ceil().min(w as f64) as i64;
    let y1 = (rect.bottom() * scale).ceil().min(h as f64) as i64;
    for py in y0.max(0)..y1.min(h) {
        for px in x0.max(0)..x1.min(w) {
            blend_pixel(img, px as u32, py as u32, color);
        }
    }
}

fn stroke_rect_px(img: &mut RgbaImage, rect: RectPt, scale: f64, lw_pt: f64, color: ColorRgba) {
    let t = (lw_pt * scale).round().max(1.0) / scale;
    fill_rect_px(
        img,
        RectPt::new(rect.x, rect.y, rect.width, t),
        scale,
        color,
    );
    fill_rect_px(
        img,
        RectPt::new(rect.x, (rect.bottom() - t).max(rect.y), rect.width, t),
        scale,
        color,
    );
    fill_rect_px(
        img,
        RectPt::new(rect.x, rect.y, t, rect.height),
        scale,
        color,
    );
    fill_rect_px(
        img,
        RectPt::new((rect.right() - t).max(rect.x), rect.y, t, rect.height),
        scale,
        color,
    );
}

fn rasterize_page_to_png(
    page: &PageNode,
    pkg: &OoxmlSlidePackage,
    dpi: f64,
) -> Result<Vec<u8>, ConsorsOfficeError> {
    let clamped_dpi = dpi.clamp(24.0, 300.0);
    let scale = clamped_dpi / 72.0;
    let width_px = ((page.width_pt * scale).round() as u32).clamp(1, MAX_RASTER_DIM_PX);
    let height_px = ((page.height_pt * scale).round() as u32).clamp(1, MAX_RASTER_DIM_PX);
    let eff_scale = f64::from(width_px) / page.width_pt.max(1.0);

    let mut canvas = RgbaImage::from_pixel(width_px, height_px, Rgba([255, 255, 255, 255]));

    for layer in &page.layers {
        for op in &layer.ops {
            match op {
                PaintOp::FillRect(fill) => {
                    fill_rect_px(&mut canvas, fill.bbox_pt, eff_scale, fill.color);
                }
                PaintOp::StrokeRect(stroke) => {
                    stroke_rect_px(
                        &mut canvas,
                        stroke.bbox_pt,
                        eff_scale,
                        stroke.stroke_width_pt,
                        stroke.color,
                    );
                }
                PaintOp::Path(path) => {
                    if let Some(fill) = path.fill {
                        fill_rect_px(&mut canvas, path.bbox_pt, eff_scale, fill);
                    }
                    if let Some(stroke) = path.stroke {
                        stroke_rect_px(
                            &mut canvas,
                            path.bbox_pt,
                            eff_scale,
                            stroke.width_pt,
                            stroke.color,
                        );
                    }
                }
                PaintOp::ImageRef(img_op) => {
                    let Some(raw) = pkg.get_bytes(&img_op.resource_id) else {
                        continue;
                    };
                    let Some(decoded) = decode_bounded_image(raw) else {
                        continue;
                    };
                    let (sw, sh) = decoded.dimensions();
                    let src_rgba = decoded.to_rgba8();
                    let dx0 = (img_op.bbox_pt.x * eff_scale).floor().max(0.0) as u32;
                    let dy0 = (img_op.bbox_pt.y * eff_scale).floor().max(0.0) as u32;
                    let dx1 = (img_op.bbox_pt.right() * eff_scale)
                        .ceil()
                        .min(f64::from(width_px)) as u32;
                    let dy1 = (img_op.bbox_pt.bottom() * eff_scale)
                        .ceil()
                        .min(f64::from(height_px)) as u32;
                    let dw = dx1.saturating_sub(dx0).max(1);
                    let dh = dy1.saturating_sub(dy0).max(1);
                    for py in dy0..dy1 {
                        let sy = (((py - dy0) as u64 * u64::from(sh)) / u64::from(dh))
                            .min(u64::from(sh - 1)) as u32;
                        for px in dx0..dx1 {
                            let sx = (((px - dx0) as u64 * u64::from(sw)) / u64::from(dw))
                                .min(u64::from(sw - 1)) as u32;
                            let p = src_rgba.get_pixel(sx, sy);
                            blend_pixel(
                                &mut canvas,
                                px,
                                py,
                                ColorRgba::rgba(p[0], p[1], p[2], p[3]),
                            );
                        }
                    }
                }
                PaintOp::TextRun(run) => {
                    if run.text.trim().is_empty() {
                        continue;
                    }
                    let bar_h = (run.font_size_pt * 0.55).clamp(2.0, run.bbox_pt.height.max(2.0));
                    let bar_y = (run.baseline_y_pt - bar_h).max(run.bbox_pt.y);
                    let bar = RectPt::new(run.bbox_pt.x, bar_y, run.bbox_pt.width, bar_h);
                    fill_rect_px(&mut canvas, bar, eff_scale, run.color);
                }
                PaintOp::ClipPush(_)
                | PaintOp::ClipPop
                | PaintOp::GroupPush(_)
                | PaintOp::GroupPop => {}
            }
        }
    }

    let mut png_bytes = Vec::new();
    let encoder = PngEncoder::new(&mut png_bytes);
    encoder
        .write_image(
            canvas.as_raw(),
            width_px,
            height_px,
            ColorType::Rgba8.into(),
        )
        .map_err(|e| {
            ConsorsOfficeError::CorruptedContainer(format!("슬라이드 PNG 인코딩 실패: {e}"))
        })?;
    Ok(png_bytes)
}

/// Rasterizes the first slide of a `.pptx`/`.ppsx`/`.potx`/`.odp`/`.ppt` file to PNG bytes under
/// PD-262 security limits and isolated fonts.
pub fn render_slide_first_png(
    bytes: &[u8],
    dpi: f64,
    _regular_ttf: Option<&[u8]>,
) -> Result<Vec<u8>, ConsorsOfficeError> {
    if crate::encrypted_container::is_ole2_offcrypto_encrypted(bytes) {
        return Err(ConsorsOfficeError::EncryptedDocumentUnsupported(
            DocumentFormat::Pptx,
        ));
    }

    let pptx_owned: Vec<u8>;
    let pptx_slice: &[u8] = if bytes.starts_with(&FormatDetector::OLE2_MAGIC) {
        let legacy = legacy_ppt::unpack_legacy_ppt(bytes)?;
        let triples: Vec<(String, Vec<String>, String)> = legacy
            .slides
            .into_iter()
            .map(|s| (s.title, s.bullets, s.notes))
            .collect();
        let deck = RichSlideDeck::from_legacy_slides(&legacy.title, false, triples);
        pptx_owned = pptx::pack_pptx_rich(&deck, false)?;
        &pptx_owned
    } else if is_odp_zip_bytes(bytes) {
        odp::check_odp_encryption(bytes)?;
        let deck = odp::unpack_odp_rich(bytes)?;
        pptx_owned = pptx::pack_pptx_rich(&deck, false)?;
        &pptx_owned
    } else {
        bytes
    };

    let limits = OssSlideLimits::default();
    let pkg = OoxmlSlidePackage::open_with_limits(pptx_slice, &limits)?;
    let pres = parse_presentation(&pkg, &limits, None)?;
    let tree = render_presentation_to_page_layer_tree(&pres, &SlideRenderOptions::default())?;
    let Some(first_page) = tree.pages.first() else {
        return Err(ConsorsOfficeError::CorruptedContainer(
            "프레젠테이션에 그릴 슬라이드가 없습니다.".to_string(),
        ));
    };
    rasterize_page_to_png(first_page, &pkg, dpi)
}

#[cfg(test)]
mod tests {
    use super::unicode_text_ops_f0;

    #[test]
    fn unicode_text_ops_f0_splits_latin1_middle_dot_to_f1_winansi() {
        let ops = unicode_text_ops_f0(10.0, 20.0, 12.0, "픽셀 회귀 0% · 텍스트 100%");
        assert!(ops.contains("/F0 12.00 Tf"), "{ops}");
        assert!(ops.contains("/F1 12.00 Tf"), "{ops}");
        assert!(
            ops.contains("\\267"),
            "middle dot U+00B7 must use WinAnsi octal \\267: {ops}"
        );
        assert!(
            !ops.contains("00B7"),
            "middle dot must not be sent through HYGoThic /F0: {ops}"
        );

        let plain = unicode_text_ops_f0(10.0, 20.0, 12.0, "한글 슬라이드");
        assert!(
            plain.starts_with("BT /F0 12.00 Tf 10.00 20.00 Td <"),
            "{plain}"
        );
        assert!(!plain.contains("/F1"), "{plain}");
    }
}
