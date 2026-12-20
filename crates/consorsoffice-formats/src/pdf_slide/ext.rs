//! Slide extensions in the pure vector PDF: hidden slides are left out, backgrounds and footer fields
//! are painted, rotated and flipped elements are drawn under a transform, and text boxes and pictures
//! get their outline. Shadows, animations and paragraph formats are not drawn.

use std::time::{SystemTime, UNIX_EPOCH};

use super::{parse_rgb, render_element, PdfCanvas, TextRun};
use crate::pptx_master::footer_placeholder_specs;
use crate::rich_slide::{RichSlide, SlideBox, SlideElement, SlideTextAlign, EMU_PER_PT};
use crate::rich_slide_ext::{ElementFx, SlideBackground, SlideDate, SlideElementFill};

const FOOTER_PT: f64 = 12.0;
const FOOTER_RGB: u32 = 0x8B8B8B;
const GRADIENT_BANDS: usize = 48;

/// The slides a PDF carries with their positions in the deck (slide numbers count hidden slides). A deck
/// whose every slide is hidden keeps all of them.
pub(super) fn visible_slides(slides: &[RichSlide]) -> Vec<(usize, &RichSlide)> {
    let shown: Vec<(usize, &RichSlide)> = slides
        .iter()
        .enumerate()
        .filter(|(_, s)| !s.ext.hidden)
        .collect();
    if shown.is_empty() {
        slides.iter().enumerate().collect()
    } else {
        shown
    }
}

fn blend(a: u32, b: u32, t: f64) -> u32 {
    let ch = |shift: u32| {
        let (x, y) = (
            f64::from((a >> shift) & 0xFF),
            f64::from((b >> shift) & 0xFF),
        );
        ((x + (y - x) * t).round() as u32) & 0xFF
    };
    (ch(16) << 16) | (ch(8) << 8) | ch(0)
}

pub(super) fn draw_background(cv: &mut PdfCanvas, slide: &RichSlide) {
    let (pw, ph) = (cv.pw, cv.ph);
    match &slide.ext.background {
        None => {}
        Some(SlideBackground::Solid(c)) => {
            if let Some(rgb) = parse_rgb(Some(c)) {
                cv.fill_rect(0.0, 0.0, pw, ph, rgb);
            }
        }
        Some(SlideBackground::Gradient {
            from,
            to,
            angle_deg,
        }) => {
            let (Some(a), Some(b)) = (parse_rgb(Some(from)), parse_rgb(Some(to))) else {
                return;
            };
            let vertical = (45..135).contains(angle_deg) || (225..315).contains(angle_deg);
            let reversed = (135..315).contains(angle_deg);
            for i in 0..GRADIENT_BANDS {
                let t0 = i as f64 / GRADIENT_BANDS as f64;
                let t = if reversed { 1.0 - t0 } else { t0 };
                let rgb = blend(a, b, t);
                // Bands overlap by a point so no seam shows between them.
                if vertical {
                    cv.fill_rect(0.0, ph * t0, pw, ph / GRADIENT_BANDS as f64 + 1.0, rgb);
                } else {
                    cv.fill_rect(pw * t0, 0.0, pw / GRADIENT_BANDS as f64 + 1.0, ph, rgb);
                }
            }
        }
        Some(SlideBackground::Picture(image)) => {
            let full = SlideElement::Image {
                id: String::new(),
                rect: SlideBox {
                    x: 0.0,
                    y: 0.0,
                    w: pw,
                    h: ph,
                },
                image: image.clone(),
                alt: String::new(),
            };
            render_element(cv, &full, None);
        }
    }
}

fn draw_shape_fx_underlay(cv: &mut PdfCanvas, r: SlideBox, fx: &ElementFx) {
    if r.w < 1.0 || r.h < 1.0 {
        return;
    }
    if let Some(s) = &fx.shadow {
        let rad = s.angle_deg.to_radians();
        let (dx, dy) = (s.dist_pt * rad.cos(), s.dist_pt * rad.sin());
        let base = parse_rgb(Some(&s.color)).unwrap_or(0x000000);
        let t = (f64::from(s.alpha_pct) / 100.0).clamp(0.08, 0.75);
        let col = blend(0xFFFFFF, base, t);
        cv.fill_rect(r.x + dx, r.y + dy, r.w, r.h, col);
    }
    let Some(sfx) = fx.shape_fx.as_ref() else {
        return;
    };
    if let Some(g) = &sfx.glow {
        let base = parse_rgb(Some(&g.color)).unwrap_or(0xFFC000);
        let pad = g.radius_pt.clamp(1.0, 24.0);
        let col = blend(
            0xFFFFFF,
            base,
            (f64::from(g.alpha_pct) / 100.0).clamp(0.15, 0.6),
        );
        cv.stroke_rect(
            r.x - pad * 0.4,
            r.y - pad * 0.4,
            r.w + pad * 0.8,
            r.h + pad * 0.8,
            col,
            pad * 0.5,
        );
    }
    if let Some(ref_fx) = &sfx.reflection {
        let rh = (r.h * f64::from(ref_fx.size_pct) / 100.0).clamp(4.0, r.h);
        let col = blend(
            0xFFFFFF,
            0xCBD5E1,
            (f64::from(ref_fx.alpha_pct) / 100.0).clamp(0.1, 0.45),
        );
        cv.fill_rect(r.x, r.y + r.h + ref_fx.dist_pt, r.w, rh, col);
    }
}

fn draw_shape_fx_overlay(cv: &mut PdfCanvas, r: SlideBox, fx: &ElementFx) {
    if r.w < 2.0 || r.h < 2.0 {
        return;
    }
    let Some(sfx) = fx.shape_fx.as_ref() else {
        return;
    };
    if sfx.bevel_preset.is_some() {
        let bw = sfx.bevel_pt.unwrap_or(6.0).clamp(1.0, 12.0) * 0.35;
        cv.stroke_rect(
            r.x + bw,
            r.y + bw,
            (r.w - bw * 2.0).max(1.0),
            (r.h - bw * 2.0).max(1.0),
            0xE2E8F0,
            bw,
        );
    }
    if let Some(se) = sfx.soft_edge_pt {
        let sw = se.clamp(0.5, 16.0) * 0.4;
        cv.stroke_rect(r.x, r.y, r.w, r.h, 0xF8FAFC, sw);
    }
}

/// Draws one element, turned and flipped about its center when its effects ask for it.
pub(super) fn draw_element(cv: &mut PdfCanvas, slide: &RichSlide, el: &SlideElement) {
    let Some(fx) = slide.ext.fx_of(el.id()) else {
        render_element(cv, el, None);
        return;
    };
    let r = el.rect();
    let (cx, cy) = (r.x + r.w / 2.0, cv.ph - (r.y + r.h / 2.0));
    let (sin, cos) = fx.rotation_deg.to_radians().sin_cos();
    let (sx, sy) = (
        if fx.flip_h { -1.0 } else { 1.0 },
        if fx.flip_v { -1.0 } else { 1.0 },
    );
    // PDF y runs up, so a clockwise turn on the page is a negative angle in the matrix.
    let (a, b, c, d) = (cos * sx, -sin * sx, sin * sy, cos * sy);
    let (e, f) = (cx - a * cx - c * cy, cy - b * cx - d * cy);
    cv.ops
        .push(format!("q {a:.5} {b:.5} {c:.5} {d:.5} {e:.3} {f:.3} cm"));
    draw_shape_fx_underlay(cv, r, fx);
    if let Some(fill_ext) = &fx.fill_ext {
        match fill_ext {
            SlideElementFill::Gradient { from, to, .. } if r.w >= 1.0 && r.h >= 1.0 => {
                let (a_rgb, b_rgb) = (
                    parse_rgb(Some(from)).unwrap_or(0xFFFFFF),
                    parse_rgb(Some(to)).unwrap_or(0xCCCCCC),
                );
                let step = r.h / 16.0;
                for i in 0..16 {
                    let t = i as f64 / 15.0;
                    cv.fill_rect(
                        r.x,
                        r.y + i as f64 * step,
                        r.w,
                        step + 0.3,
                        blend(a_rgb, b_rgb, t),
                    );
                }
            }
            SlideElementFill::Picture(img) if r.w >= 1.0 && r.h >= 1.0 => {
                let fill_pic = SlideElement::Image {
                    id: String::new(),
                    rect: r,
                    image: img.clone(),
                    alt: String::new(),
                };
                render_element(cv, &fill_pic, None);
            }
            _ => {}
        }
    }
    render_element(cv, el, Some(fx));
    if let (Some(o), true) = (&fx.outline, !matches!(el, SlideElement::Shape { .. })) {
        if let Some(rgb) = parse_rgb(Some(&o.color)) {
            cv.stroke_rect(r.x, r.y, r.w, r.h, rgb, o.width_pt.max(0.25));
        }
    }
    draw_shape_fx_overlay(cv, r, fx);
    cv.ops.push("Q".to_string());
}

/// Days since 1970-01-01 as `YYYY-MM-DD` (proleptic Gregorian, Howard Hinnant's civil-from-days).
fn iso_date(days: i64) -> String {
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = yoe + era * 400 + i64::from(month <= 2);
    format!("{year:04}-{month:02}-{day:02}")
}

pub(super) fn draw_footer(cv: &mut PdfCanvas, slide: &RichSlide, number: usize, emu: (u64, u64)) {
    let f = &slide.ext.footer;
    if f.is_default() {
        return;
    }
    let specs = footer_placeholder_specs(emu.0, emu.1);
    let rect = |i: usize| {
        let e = specs[i].emu;
        SlideBox {
            x: e.x as f64 / EMU_PER_PT,
            y: e.y as f64 / EMU_PER_PT,
            w: e.cx as f64 / EMU_PER_PT,
            h: e.cy as f64 / EMU_PER_PT,
        }
    };
    let today = || {
        let secs = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_or(0, |d| d.as_secs());
        iso_date(i64::try_from(secs / 86_400).unwrap_or(0))
    };
    let date = match &f.date {
        SlideDate::None => None,
        SlideDate::Auto => Some(today()),
        SlideDate::Fixed(t) => Some(t.clone()),
    };
    let mut draw = |i: usize, text: &str, align: SlideTextAlign| {
        cv.draw_text_box(
            rect(i),
            text,
            TextRun::aligned(FOOTER_PT, FOOTER_RGB, align, false),
            4.0,
            true,
        );
    };
    if let Some(d) = date {
        draw(0, &d, SlideTextAlign::Left);
    }
    if let Some(t) = &f.text {
        draw(1, t, SlideTextAlign::Center);
    }
    if f.number {
        draw(2, &number.to_string(), SlideTextAlign::Right);
    }
}

/// Draws comment pin markers at each comment's `(x, y)` and a compact comment footer strip on the PDF page.
pub(super) fn draw_comments(cv: &mut PdfCanvas, slide: &RichSlide) {
    let comments = &slide.ext.comments;
    if comments.is_empty() {
        return;
    }
    for (idx, c) in comments.iter().enumerate() {
        let px = c
            .x_eighth_pt
            .map_or(12.0 + (idx as f64 * 18.0).min(cv.pw - 36.0), |v| {
                (f64::from(v) / 8.0).clamp(4.0, (cv.pw - 20.0).max(4.0))
            });
        let py = c.y_eighth_pt.map_or(12.0, |v| {
            (f64::from(v) / 8.0).clamp(4.0, (cv.ph - 80.0).max(4.0))
        });
        cv.fill_rect(px, py, 14.0, 14.0, 0xFEF08A);
        cv.stroke_rect(px, py, 14.0, 14.0, 0xCA8A04, 0.75);
        cv.draw_text_box(
            SlideBox {
                x: px,
                y: py,
                w: 14.0,
                h: 14.0,
            },
            &(idx + 1).to_string(),
            TextRun::aligned(8.0, 0x713F12, SlideTextAlign::Center, true),
            1.0,
            true,
        );
    }
    let lines: Vec<String> = comments
        .iter()
        .enumerate()
        .take(6)
        .map(|(i, c)| format!("[{}] {}: {}", i + 1, c.author, c.text.replace('\n', " ")))
        .collect();
    let strip_h = (12.0 + lines.len() as f64 * 11.0).min(cv.ph * 0.28);
    let strip_y = (cv.ph - strip_h - 6.0).max(0.0);
    cv.fill_rect(18.0, strip_y, (cv.pw - 36.0).max(40.0), strip_h, 0xFFFBEB);
    cv.stroke_rect(
        18.0,
        strip_y,
        (cv.pw - 36.0).max(40.0),
        strip_h,
        0xD97706,
        0.6,
    );
    cv.draw_text_box(
        SlideBox {
            x: 22.0,
            y: strip_y + 2.0,
            w: (cv.pw - 44.0).max(32.0),
            h: strip_h - 4.0,
        },
        &lines.join("\n"),
        TextRun::plain(8.5, 0x451A03, false),
        2.0,
        false,
    );
}
