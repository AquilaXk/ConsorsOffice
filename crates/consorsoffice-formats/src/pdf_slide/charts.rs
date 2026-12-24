//! Table and chart vector PDF drawing helpers for [`crate::pdf_slide`].

use std::f64::consts::FRAC_PI_2;
use std::fmt::Write;

use super::{contrast_rgb, parse_rgb, PdfCanvas, TextRun, PALETTE};
use crate::pdf_laid::{fit_text, width_pt};
use crate::rich_slide::{SlideBox, SlideChartSeries};
use crate::rich_slide_table::{cover_map, CellCover, TableSpan};
use crate::sheet_chart::{ChartKind, ChartLegendPos};

pub(super) fn draw_table(
    cv: &mut PdfCanvas,
    r: SlideBox,
    rows: &[Vec<String>],
    header_row: bool,
    fill: Option<&str>,
    spans: &[TableSpan],
) {
    if r.w <= 0.0 || r.h <= 0.0 {
        return;
    }
    let n_rows = rows.len().max(1);
    let n_cols = rows.iter().map(Vec::len).max().unwrap_or(1).max(1);
    let (cw, rh) = (r.w / n_cols as f64, r.h / n_rows as f64);
    let pt = (rh * 0.44).clamp(7.0, 12.0);
    let hdr_rgb = parse_rgb(fill).unwrap_or(0x1E3A8A);
    let cover = cover_map(spans, rows.len(), n_cols);

    for (ri, row) in rows.iter().enumerate() {
        let cell_top = r.y + ri as f64 * rh;
        let bg = if (header_row && ri == 0) || (!header_row && fill.is_some()) {
            Some(hdr_rgb)
        } else if ri % 2 == 1 {
            Some(0xF8FAFC)
        } else {
            Some(0xFFFFFF)
        };
        let t_rgb = contrast_rgb(bg, None);
        for (ci, &covered) in cover[ri].iter().enumerate() {
            let cx = r.x + ci as f64 * cw;
            // A merged cell is drawn once over the cells it covers.
            let (span_w, span_h) = match covered {
                CellCover::Covered { .. } => continue,
                CellCover::Origin(s) => (cw * f64::from(s.col_span), rh * f64::from(s.row_span)),
                CellCover::Plain => (cw, rh),
            };
            if let Some(rgb) = bg {
                cv.fill_rect(cx, cell_top, span_w, span_h, rgb);
            }
            cv.stroke_rect(cx, cell_top, span_w, span_h, 0xCBD5E1, 0.5);
            let txt = row.get(ci).map_or("", String::as_str);
            let first = txt.split('\n').next().unwrap_or("");
            let fitted = fit_text(first, pt, (span_w - 8.0).max(4.0));
            let base_y = cv.ph - (cell_top + (span_h + pt * 0.72) * 0.5);
            cv.text_line(
                cx + 4.0,
                base_y,
                &fitted,
                TextRun::plain(pt, t_rgb, header_row && ri == 0),
            );
        }
    }
}

fn draw_pie(cv: &mut PdfCanvas, cx: f64, cy: f64, rad: f64, vals: &[f64]) {
    let total: f64 = vals
        .iter()
        .copied()
        .filter(|&v| v.is_finite() && v > 0.0)
        .sum();
    if total <= 0.0 || rad <= 2.0 {
        return;
    }
    let mut ang = FRAC_PI_2;
    for (idx, &v) in vals.iter().enumerate() {
        if !v.is_finite() || v <= 0.0 {
            continue;
        }
        let sweep = (v / total) * std::f64::consts::TAU;
        let segs = ((sweep / FRAC_PI_2).ceil() as usize).max(1);
        let step = sweep / segs as f64;
        let mut path = format!(
            "{cx:.2} {cy:.2} m {:.2} {:.2} l",
            cx + rad * ang.cos(),
            cy + rad * ang.sin()
        );
        for s in 0..segs {
            let (a0, a1) = (ang - s as f64 * step, ang - (s + 1) as f64 * step);
            let k = (4.0 / 3.0) * ((a1 - a0).abs() * 0.25).tan();
            let (c0, s0, c1, s1) = (a0.cos(), a0.sin(), a1.cos(), a1.sin());
            let (x1, y1) = (cx + rad * (c0 + k * s0), cy + rad * (s0 - k * c0));
            let (x2, y2) = (cx + rad * (c1 - k * s1), cy + rad * (s1 + k * c1));
            let (xe, ye) = (cx + rad * c1, cy + rad * s1);
            let _ = write!(path, " {x1:.2} {y1:.2} {x2:.2} {y2:.2} {xe:.2} {ye:.2} c");
        }
        path.push_str(" h");
        cv.paint_path(
            &path,
            Some(PALETTE[idx % PALETTE.len()]),
            Some(0xFFFFFF),
            0.8,
        );
        ang -= sweep;
    }
}

pub(super) fn draw_chart(
    cv: &mut PdfCanvas,
    r: SlideBox,
    kind: ChartKind,
    title: &str,
    cats: &[String],
    series: &[SlideChartSeries],
    legend: ChartLegendPos,
) {
    if r.w <= 0.0 || r.h <= 0.0 {
        return;
    }
    // A kind the PDF has no drawing of its own for is drawn as its nearest classic chart (PD-402).
    let kind = kind.pdf_base();
    cv.fill_rect(r.x, r.y, r.w, r.h, 0xFFFFFF);
    cv.stroke_rect(r.x, r.y, r.w, r.h, 0xCBD5E1, 0.75);
    let top_pad = draw_chart_title(cv, r, title);
    let leg_r = if legend == ChartLegendPos::Right && r.w > 180.0 {
        78.0
    } else {
        12.0
    };
    let leg_b = if legend == ChartLegendPos::Bottom && r.h > 130.0 {
        32.0
    } else {
        22.0
    };
    let (px_l, px_top, pw, ph_box) = (
        r.x + 36.0,
        r.y + top_pad
            + if legend == ChartLegendPos::Top {
                18.0
            } else {
                4.0
            },
        (r.w - 36.0
            - leg_r
            - if legend == ChartLegendPos::Left {
                72.0
            } else {
                0.0
            })
        .max(32.0),
        (r.h - top_pad
            - leg_b
            - if legend == ChartLegendPos::Top {
                18.0
            } else {
                4.0
            })
        .max(24.0),
    );
    let px = px_l
        + if legend == ChartLegendPos::Left && r.w > 180.0 {
            72.0
        } else {
            0.0
        };
    let py_bot = cv.py(px_top, ph_box);

    if kind == ChartKind::Pie {
        let vals = series.first().map(|s| s.values.as_slice()).unwrap_or(&[]);
        draw_pie(
            cv,
            px + pw * 0.5,
            py_bot + ph_box * 0.5,
            (pw.min(ph_box) * 0.42).max(4.0),
            vals,
        );
    } else {
        let max_v = draw_cartesian_axes(cv, r, kind, series, px, py_bot, pw, ph_box);
        draw_cartesian_plot(
            cv, r, kind, cats, series, max_v, px, py_bot, pw, ph_box, px_top,
        );
    }

    if legend != ChartLegendPos::None {
        draw_chart_legend(cv, r, kind, cats, series, legend, px, pw, px_top);
    }
}

fn draw_chart_title(cv: &mut PdfCanvas, r: SlideBox, title: &str) -> f64 {
    if title.is_empty() {
        10.0
    } else {
        let fitted = fit_text(title, 11.0, (r.w - 16.0).max(10.0));
        let tw = width_pt(&fitted, 11.0);
        let bx = cv.ph - (r.y + 18.0);
        cv.text_line(
            r.x + (r.w - tw) * 0.5,
            bx,
            &fitted,
            TextRun::plain(11.0, 0x0F172A, true),
        );
        28.0
    }
}

#[expect(
    clippy::too_many_arguments,
    reason = "chart axes take geometry and series explicitly"
)]
fn draw_cartesian_axes(
    cv: &mut PdfCanvas,
    r: SlideBox,
    kind: ChartKind,
    series: &[SlideChartSeries],
    px: f64,
    py_bot: f64,
    pw: f64,
    ph_box: f64,
) -> f64 {
    let mut max_v = series
        .iter()
        .flat_map(|s| s.values.iter().copied())
        .filter(|v| v.is_finite())
        .fold(0.0_f64, f64::max);
    if max_v <= 0.0 {
        max_v = 1.0;
    }
    for g in 0..=4 {
        let f = g as f64 / 4.0;
        let gy = py_bot + ph_box * f;
        cv.ops.push(format!(
            "q 0.4 w {} RG {px:.2} {gy:.2} m {:.2} {gy:.2} l S Q",
            cv.rgb_str(0xE2E8F0),
            px + pw
        ));
        if kind != ChartKind::Bar {
            let lbl = format!("{:.0}", max_v * f);
            cv.text_line(
                (px - width_pt(&lbl, 7.0) - 4.0).max(r.x + 2.0),
                gy - 2.5,
                &lbl,
                TextRun::plain(7.0, 0x64748B, false),
            );
        }
    }
    cv.ops.push(format!(
        "q 0.8 w {} RG {px:.2} {:.2} m {px:.2} {py_bot:.2} l {:.2} {py_bot:.2} l S Q",
        cv.rgb_str(0x64748B),
        py_bot + ph_box,
        px + pw
    ));
    max_v
}

#[expect(
    clippy::too_many_arguments,
    reason = "chart plot takes geometry and series explicitly"
)]
fn draw_cartesian_plot(
    cv: &mut PdfCanvas,
    r: SlideBox,
    kind: ChartKind,
    cats: &[String],
    series: &[SlideChartSeries],
    max_v: f64,
    px: f64,
    py_bot: f64,
    pw: f64,
    ph_box: f64,
    px_top: f64,
) {
    let n_cats = cats
        .len()
        .max(series.iter().map(|s| s.values.len()).max().unwrap_or(1))
        .max(1);
    let n_ser = series.len().max(1);

    if kind == ChartKind::Bar {
        draw_bar_chart(
            cv, r, cats, series, max_v, px, pw, ph_box, px_top, n_cats, n_ser,
        );
    } else {
        let grp_w = pw / n_cats as f64;
        draw_category_labels(cv, cats, px, py_bot, n_cats, grp_w);
        if kind == ChartKind::Column {
            draw_column_chart(cv, series, max_v, px, ph_box, px_top, n_cats, n_ser, grp_w);
        } else {
            draw_line_or_point_chart(cv, kind, series, max_v, px, py_bot, pw, ph_box, n_cats);
        }
    }
}

#[expect(
    clippy::too_many_arguments,
    reason = "bar chart takes geometry and series explicitly"
)]
fn draw_bar_chart(
    cv: &mut PdfCanvas,
    r: SlideBox,
    cats: &[String],
    series: &[SlideChartSeries],
    max_v: f64,
    px: f64,
    pw: f64,
    ph_box: f64,
    px_top: f64,
    n_cats: usize,
    n_ser: usize,
) {
    let grp_h = ph_box / n_cats as f64;
    let bar_h = ((grp_h * 0.72) / n_ser as f64).max(2.0);
    for c in 0..n_cats {
        let top_c = px_top + c as f64 * grp_h + grp_h * 0.14;
        if let Some(cat) = cats.get(c) {
            let lbl = fit_text(cat, 7.5, 32.0);
            cv.text_line(
                r.x + 4.0,
                cv.ph - (top_c + grp_h * 0.45),
                &lbl,
                TextRun::plain(7.5, 0x475569, false),
            );
        }
        for (si, ser) in series.iter().enumerate() {
            let v = ser.values.get(c).copied().unwrap_or(0.0).max(0.0);
            let bw = (v / max_v) * pw;
            if bw > 0.3 {
                cv.fill_rect(
                    px,
                    top_c + si as f64 * bar_h,
                    bw,
                    (bar_h - 1.0).max(1.0),
                    PALETTE[si % PALETTE.len()],
                );
            }
        }
    }
}

fn draw_category_labels(
    cv: &mut PdfCanvas,
    cats: &[String],
    px: f64,
    py_bot: f64,
    n_cats: usize,
    grp_w: f64,
) {
    for c in 0..n_cats {
        if let Some(cat) = cats.get(c) {
            let lbl = fit_text(cat, 7.5, (grp_w - 2.0).max(6.0));
            let cx = px + c as f64 * grp_w + (grp_w - width_pt(&lbl, 7.5)) * 0.5;
            cv.text_line(
                cx,
                py_bot - 10.0,
                &lbl,
                TextRun::plain(7.5, 0x475569, false),
            );
        }
    }
}

#[expect(
    clippy::too_many_arguments,
    reason = "column chart takes geometry and series explicitly"
)]
fn draw_column_chart(
    cv: &mut PdfCanvas,
    series: &[SlideChartSeries],
    max_v: f64,
    px: f64,
    ph_box: f64,
    px_top: f64,
    n_cats: usize,
    n_ser: usize,
    grp_w: f64,
) {
    let bw = ((grp_w * 0.72) / n_ser as f64).max(2.0);
    for (si, ser) in series.iter().enumerate() {
        for c in 0..n_cats {
            let v = ser.values.get(c).copied().unwrap_or(0.0).max(0.0);
            let bh = (v / max_v) * ph_box;
            if bh > 0.3 {
                let bx = px + c as f64 * grp_w + grp_w * 0.14 + si as f64 * bw;
                cv.fill_rect(
                    bx,
                    px_top + (ph_box - bh),
                    (bw - 1.0).max(1.0),
                    bh,
                    PALETTE[si % PALETTE.len()],
                );
            }
        }
    }
}

#[expect(
    clippy::too_many_arguments,
    reason = "line and point charts take geometry and series explicitly"
)]
fn draw_line_or_point_chart(
    cv: &mut PdfCanvas,
    kind: ChartKind,
    series: &[SlideChartSeries],
    max_v: f64,
    px: f64,
    py_bot: f64,
    pw: f64,
    ph_box: f64,
    n_cats: usize,
) {
    for (si, ser) in series.iter().enumerate() {
        let col = PALETTE[si % PALETTE.len()];
        let mut pts = Vec::with_capacity(ser.values.len());
        for (c, &v) in ser.values.iter().enumerate() {
            let x = px + (c as f64 + 0.5) * (pw / n_cats as f64);
            let y = py_bot + (v.max(0.0) / max_v) * ph_box;
            pts.push((x, y));
        }
        if kind == ChartKind::Line && pts.len() >= 2 {
            let mut op = format!(
                "q 1.6 w {} RG {:.2} {:.2} m",
                cv.rgb_str(col),
                pts[0].0,
                pts[0].1
            );
            for &(x, y) in &pts[1..] {
                let _ = write!(op, " {x:.2} {y:.2} l");
            }
            op.push_str(" S Q");
            cv.ops.push(op);
        }
        for &(x, y) in &pts {
            cv.ops.push(format!(
                "q {} rg {:.2} {:.2} 4.0 4.0 re f Q",
                cv.rgb_str(col),
                x - 2.0,
                y - 2.0
            ));
        }
    }
}

#[expect(
    clippy::too_many_arguments,
    reason = "chart legend takes geometry and series explicitly"
)]
fn draw_chart_legend(
    cv: &mut PdfCanvas,
    r: SlideBox,
    kind: ChartKind,
    cats: &[String],
    series: &[SlideChartSeries],
    legend: ChartLegendPos,
    px: f64,
    pw: f64,
    px_top: f64,
) {
    let labels: Vec<String> = if kind == ChartKind::Pie && !cats.is_empty() {
        cats.to_vec()
    } else {
        series.iter().map(|s| s.name.clone()).collect()
    };
    let (mut lx, mut ly_top) = match legend {
        ChartLegendPos::Left => (r.x + 6.0, px_top),
        ChartLegendPos::Right => (px + pw + 8.0, px_top),
        _ => (px, r.y + r.h - 15.0),
    };
    for (i, lbl) in labels.iter().take(6).enumerate() {
        let short = fit_text(lbl, 7.5, 58.0);
        cv.fill_rect(lx, ly_top + 1.0, 7.0, 7.0, PALETTE[i % PALETTE.len()]);
        cv.text_line(
            lx + 10.0,
            cv.ph - (ly_top + 7.5),
            &short,
            TextRun::plain(7.5, 0x334155, false),
        );
        if matches!(legend, ChartLegendPos::Top | ChartLegendPos::Bottom) {
            lx += width_pt(&short, 7.5) + 18.0;
            if lx > r.x + r.w - 40.0 {
                break;
            }
        } else {
            ly_top += 13.0;
        }
    }
}
