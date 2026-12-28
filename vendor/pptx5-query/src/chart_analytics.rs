use crate::chart_compile::{
    emit_chart_label, emit_line_segment_primitive, emit_polyline_primitive, emit_rect_primitive,
    series_primary_color, ChartPrimitive,
};
use crate::{ExplainPlan, TextQueryContext};
use pptx5_geom::{ArenaPathRef, PathArena};
use pptx5_layout::GlyphCacheKey;
use pptx5_model::{
    ArrowEndKind, ChartSpaceModel, DashPreset, Emu, FillStyle, NumFmtFormatter, RgbColor,
    StrokeStyle, TextAlign, TextAnchor, TextVerticalMode, TrendlineKind, TrendlineSpec,
};
use std::collections::HashMap;

#[derive(Debug, Clone)]
pub struct EvaluatedTrendline {
    pub samples: Vec<(f64, f64)>,
    pub equation_text: String,
    pub r_squared: f64,
}

pub fn solve_trendline_curve(
    spec: &TrendlineSpec,
    xs: &[f64],
    ys: &[f64],
    sample_count: usize,
) -> Option<EvaluatedTrendline> {
    let n = xs.len().min(ys.len());
    if n < 2 {
        return None;
    }
    let mut pairs: Vec<(f64, f64)> = Vec::with_capacity(n);
    for i in 0..n {
        if xs[i].is_finite() && ys[i].is_finite() {
            pairs.push((xs[i], ys[i]));
        }
    }
    if pairs.len() < 2 {
        return None;
    }
    pairs.sort_by(|a, b| a.0.partial_cmp(&b.0).unwrap_or(std::cmp::Ordering::Equal));

    let min_x = pairs.first().map(|p| p.0).unwrap_or(0.0) - spec.backward.max(0.0);
    let max_x = pairs.last().map(|p| p.0).unwrap_or(1.0) + spec.forward.max(0.0);
    let steps = sample_count.clamp(16, 128);

    match spec.kind {
        TrendlineKind::MovingAverage => {
            let p = (spec.period as usize).clamp(2, pairs.len());
            let mut samples = Vec::with_capacity(pairs.len().saturating_sub(p - 1));
            for i in (p - 1)..pairs.len() {
                let sum: f64 = pairs[i + 1 - p..=i].iter().map(|pt| pt.1).sum();
                samples.push((pairs[i].0, sum / (p as f64)));
            }
            if samples.len() < 2 {
                return None;
            }
            Some(EvaluatedTrendline {
                samples,
                equation_text: format!("{} per. Mov. Avg.", p),
                r_squared: 0.0,
            })
        }
        TrendlineKind::Linear => {
            let coeffs = fit_polynomial_qr(&pairs, 1, spec.intercept)?;
            let c0 = coeffs[0];
            let c1 = coeffs[1];
            let r2 = compute_r_squared(&pairs, |x| c0 + c1 * x);
            let samples = vec![(min_x, c0 + c1 * min_x), (max_x, c0 + c1 * max_x)];
            let eq = if c0 >= 0.0 {
                format!("y = {:.4}x + {:.4}", c1, c0)
            } else {
                format!("y = {:.4}x - {:.4}", c1, c0.abs())
            };
            Some(EvaluatedTrendline {
                samples,
                equation_text: eq,
                r_squared: r2,
            })
        }
        TrendlineKind::Polynomial => {
            let deg = (spec.order as usize)
                .clamp(2, 6)
                .min(pairs.len().saturating_sub(1).max(1));
            let coeffs = fit_polynomial_qr(&pairs, deg, spec.intercept)?;
            let eval_fn = |x: f64| -> f64 {
                let mut acc = 0.0;
                let mut xp = 1.0;
                for &c in &coeffs {
                    acc += c * xp;
                    xp *= x;
                }
                acc
            };
            let r2 = compute_r_squared(&pairs, eval_fn);
            let mut samples = Vec::with_capacity(steps + 1);
            for s in 0..=steps {
                let x = min_x + (max_x - min_x) * ((s as f64) / (steps as f64));
                samples.push((x, eval_fn(x)));
            }
            let mut terms = Vec::new();
            for (pwr, &c) in coeffs.iter().enumerate().rev() {
                if pwr == 0 {
                    terms.push(format!("{:+.3}", c));
                } else if pwr == 1 {
                    terms.push(format!("{:+.3}x", c));
                } else {
                    terms.push(format!("{:+.3}x^{}", c, pwr));
                }
            }
            let eq = format!("y = {}", terms.join(" ").trim_start_matches('+'));
            Some(EvaluatedTrendline {
                samples,
                equation_text: eq,
                r_squared: r2,
            })
        }
        TrendlineKind::Exponential => {
            let pos_pairs: Vec<(f64, f64)> = pairs
                .iter()
                .filter(|&&(_, y)| y > 1e-12)
                .map(|&(x, y)| (x, y.ln()))
                .collect();
            if pos_pairs.len() < 2 {
                return None;
            }
            let ln_icpt = spec.intercept.filter(|&v| v > 1e-12).map(|v| v.ln());
            let coeffs = fit_polynomial_qr(&pos_pairs, 1, ln_icpt)?;
            let a = coeffs[0].exp();
            let b = coeffs[1];
            let eval_fn = |x: f64| a * (b * x).exp();
            let orig_pos: Vec<(f64, f64)> = pairs.into_iter().filter(|&(_, y)| y > 1e-12).collect();
            let r2 = compute_r_squared(&orig_pos, eval_fn);
            let mut samples = Vec::with_capacity(steps + 1);
            for s in 0..=steps {
                let x = min_x + (max_x - min_x) * ((s as f64) / (steps as f64));
                samples.push((x, eval_fn(x)));
            }
            Some(EvaluatedTrendline {
                samples,
                equation_text: format!("y = {:.4}e^({:.4}x)", a, b),
                r_squared: r2,
            })
        }
        TrendlineKind::Logarithmic => {
            let log_pairs: Vec<(f64, f64)> = pairs
                .iter()
                .filter(|&&(x, _)| x > 1e-12)
                .map(|&(x, y)| (x.ln(), y))
                .collect();
            if log_pairs.len() < 2 {
                return None;
            }
            let coeffs = fit_polynomial_qr(&log_pairs, 1, None)?;
            let c0 = coeffs[0];
            let c1 = coeffs[1];
            let eval_fn = |x: f64| c0 + c1 * x.max(1e-12).ln();
            let orig_pos: Vec<(f64, f64)> = pairs.into_iter().filter(|&(x, _)| x > 1e-12).collect();
            let r2 = compute_r_squared(&orig_pos, eval_fn);
            let x_lo = min_x.max(1e-6);
            let x_hi = max_x.max(x_lo + 1e-6);
            let mut samples = Vec::with_capacity(steps + 1);
            for s in 0..=steps {
                let x = x_lo + (x_hi - x_lo) * ((s as f64) / (steps as f64));
                samples.push((x, eval_fn(x)));
            }
            Some(EvaluatedTrendline {
                samples,
                equation_text: format!("y = {:.4}ln(x) {:+.4}", c1, c0),
                r_squared: r2,
            })
        }
        TrendlineKind::Power => {
            let pwr_pairs: Vec<(f64, f64)> = pairs
                .iter()
                .filter(|&&(x, y)| x > 1e-12 && y > 1e-12)
                .map(|&(x, y)| (x.ln(), y.ln()))
                .collect();
            if pwr_pairs.len() < 2 {
                return None;
            }
            let coeffs = fit_polynomial_qr(&pwr_pairs, 1, None)?;
            let a = coeffs[0].exp();
            let b = coeffs[1];
            let eval_fn = |x: f64| a * x.max(1e-12).powf(b);
            let orig_pos: Vec<(f64, f64)> = pairs
                .into_iter()
                .filter(|&(x, y)| x > 1e-12 && y > 1e-12)
                .collect();
            let r2 = compute_r_squared(&orig_pos, eval_fn);
            let x_lo = min_x.max(1e-6);
            let x_hi = max_x.max(x_lo + 1e-6);
            let mut samples = Vec::with_capacity(steps + 1);
            for s in 0..=steps {
                let x = x_lo + (x_hi - x_lo) * ((s as f64) / (steps as f64));
                samples.push((x, eval_fn(x)));
            }
            Some(EvaluatedTrendline {
                samples,
                equation_text: format!("y = {:.4}x^{:.4}", a, b),
                r_squared: r2,
            })
        }
    }
}

pub fn fit_polynomial_qr(
    pairs: &[(f64, f64)],
    degree: usize,
    fixed_intercept: Option<f64>,
) -> Option<Vec<f64>> {
    let m = pairs.len();
    if let Some(icpt) = fixed_intercept {
        let cols = degree;
        if m < cols || cols == 0 {
            return None;
        }
        let mut a = vec![vec![0.0f64; cols]; m];
        let mut b = vec![0.0f64; m];
        for (r, &(x, y)) in pairs.iter().enumerate() {
            b[r] = y - icpt;
            let mut xp = x;
            for cell in &mut a[r] {
                *cell = xp;
                xp *= x;
            }
        }
        let sol = householder_qr_least_squares(a, b, m, cols)?;
        let mut full = Vec::with_capacity(degree + 1);
        full.push(icpt);
        full.extend(sol);
        return Some(full);
    }

    let cols = degree + 1;
    if m < cols {
        return None;
    }
    let mut a = vec![vec![0.0f64; cols]; m];
    let mut b = vec![0.0f64; m];
    for (r, &(x, y)) in pairs.iter().enumerate() {
        b[r] = y;
        let mut xp = 1.0;
        for cell in &mut a[r] {
            *cell = xp;
            xp *= x;
        }
    }
    householder_qr_least_squares(a, b, m, cols)
}

fn householder_qr_least_squares(
    mut a: Vec<Vec<f64>>,
    mut b: Vec<f64>,
    m: usize,
    n: usize,
) -> Option<Vec<f64>> {
    for k in 0..n {
        let norm_sq: f64 = a[k..m].iter().map(|row| row[k] * row[k]).sum();
        let norm = norm_sq.sqrt();
        if norm < 1e-13 {
            return None;
        }
        let alpha = if a[k][k] >= 0.0 { -norm } else { norm };
        let mut v = vec![0.0f64; m - k];
        v[0] = a[k][k] - alpha;
        for (dst, row) in v[1..].iter_mut().zip(&a[(k + 1)..m]) {
            *dst = row[k];
        }
        let v_norm_sq: f64 = v.iter().map(|&val| val * val).sum();
        if v_norm_sq < 1e-24 {
            continue;
        }

        for j in k..n {
            let dot: f64 = v.iter().zip(&a[k..m]).map(|(&vk, row)| vk * row[j]).sum();
            let scale = 2.0 * dot / v_norm_sq;
            for (&vk, row) in v.iter().zip(&mut a[k..m]) {
                row[j] -= scale * vk;
            }
        }
        let mut b_dot = 0.0;
        for i in k..m {
            b_dot += v[i - k] * b[i];
        }
        let b_scale = 2.0 * b_dot / v_norm_sq;
        for i in k..m {
            b[i] -= b_scale * v[i - k];
        }
    }

    let mut x = vec![0.0f64; n];
    for i in (0..n).rev() {
        let mut sum = b[i];
        for j in (i + 1)..n {
            sum -= a[i][j] * x[j];
        }
        if a[i][i].abs() < 1e-13 {
            return None;
        }
        x[i] = sum / a[i][i];
    }
    Some(x)
}

fn compute_r_squared(pairs: &[(f64, f64)], pred: impl Fn(f64) -> f64) -> f64 {
    if pairs.is_empty() {
        return 0.0;
    }
    let mean_y = pairs.iter().map(|p| p.1).sum::<f64>() / (pairs.len() as f64);
    let mut ss_tot = 0.0;
    let mut ss_res = 0.0;
    for &(x, y) in pairs {
        let dy = y - mean_y;
        ss_tot += dy * dy;
        let err = y - pred(x);
        ss_res += err * err;
    }
    if ss_tot <= 1e-15 {
        1.0
    } else {
        (1.0 - ss_res / ss_tot).clamp(0.0, 1.0)
    }
}

#[allow(clippy::too_many_arguments)]
pub fn render_chart_data_table(
    model: &ChartSpaceModel,
    px0: f64,
    table_top_y: f64,
    pw: f64,
    table_h: f64,
    label_font_100pt: u32,
    palette: &[RgbColor; 6],
    dk1: RgbColor,
    need_fill_stroke: bool,
    need_text: bool,
    text_ctx: &mut Option<&mut TextQueryContext<'_>>,
    arena: &mut PathArena,
    glyph_cse: &mut HashMap<GlyphCacheKey, ArenaPathRef>,
    prims: &mut Vec<ChartPrimitive>,
    explain: &mut ExplainPlan,
) {
    let mut all_series = Vec::new();
    for pg in &model.plots {
        for ser in &pg.series {
            all_series.push(ser);
        }
    }
    if all_series.is_empty() || table_h < 95_250.0 {
        return;
    }

    let cats = model.arena.categories_of(all_series[0].cat_slice);
    let col_cnt = cats
        .len()
        .max(model.arena.values_of(all_series[0].y_slice).len())
        .max(1);
    let row_cnt = all_series.len() + 1;
    let row_h = table_h / (row_cnt as f64);
    let col_w = pw / (col_cnt as f64);
    let key_col_w = (px0 * 0.86).clamp(180_000.0, 820_000.0);
    let key_x = (px0 - key_col_w).max(12_700.0);

    let explicit_dt_flags = model.flags.0
        & (pptx5_model::ChartFlags::DATA_TABLE_HORZ_BORDER
            | pptx5_model::ChartFlags::DATA_TABLE_VERT_BORDER
            | pptx5_model::ChartFlags::DATA_TABLE_OUTLINE
            | pptx5_model::ChartFlags::DATA_TABLE_KEYS);
    let default_all_on = !model
        .flags
        .has(pptx5_model::ChartFlags::DATA_TABLE_FLAGS_SET)
        && explicit_dt_flags == 0;
    let show_horz = default_all_on
        || model
            .flags
            .has(pptx5_model::ChartFlags::DATA_TABLE_HORZ_BORDER);
    let show_vert = default_all_on
        || model
            .flags
            .has(pptx5_model::ChartFlags::DATA_TABLE_VERT_BORDER);
    let show_outline =
        default_all_on || model.flags.has(pptx5_model::ChartFlags::DATA_TABLE_OUTLINE);
    let show_keys = default_all_on || model.flags.has(pptx5_model::ChartFlags::DATA_TABLE_KEYS);

    let grid_st = StrokeStyle {
        color: RgbColor {
            r: 205,
            g: 205,
            b: 205,
        },
        alpha: 235,
        width: Emu(9_525),
        dash: DashPreset::Solid,
        head_end: ArrowEndKind::None,
        tail_end: ArrowEndKind::None,
    };
    let tbl_font = ((label_font_100pt * 85) / 100).clamp(650, 1100);

    if need_fill_stroke {
        for r in 0..=row_cnt {
            let is_outer = r == 0 || r == row_cnt;
            if (is_outer && !show_outline) || (!is_outer && !show_horz) {
                continue;
            }
            let y = table_top_y + (r as f64) * row_h;
            let x_left = if r == 0 { px0 } else { key_x };
            emit_line_segment_primitive(prims, arena, x_left, y, px0 + pw, y, grid_st);
        }
        if show_outline {
            emit_line_segment_primitive(
                prims,
                arena,
                key_x,
                table_top_y + row_h,
                key_x,
                table_top_y + table_h,
                grid_st,
            );
        }
        for c in 0..=col_cnt {
            let is_outer = c == col_cnt || (c == 0 && !show_outline);
            if (c == col_cnt && !show_outline)
                || (c < col_cnt && !show_vert && !(c == 0 && show_outline))
            {
                continue;
            }
            let _ = is_outer;
            let x = px0 + (c as f64) * col_w;
            emit_line_segment_primitive(
                prims,
                arena,
                x,
                table_top_y,
                x,
                table_top_y + table_h,
                grid_st,
            );
        }
    }

    if need_text {
        for c in 0..col_cnt {
            let cat_lbl = cats
                .get(c)
                .filter(|s| !s.is_empty())
                .cloned()
                .unwrap_or_else(|| format!("{}", c + 1));
            emit_chart_label(
                prims,
                &cat_lbl,
                [
                    (px0 + (c as f64) * col_w) as i64,
                    table_top_y as i64,
                    col_w as i64,
                    row_h as i64,
                ],
                (tbl_font, false, dk1),
                (
                    TextAlign::Center,
                    TextAnchor::Middle,
                    TextVerticalMode::Horz,
                ),
                (text_ctx, arena, glyph_cse, explain),
            );
        }
    }

    for (si, ser) in all_series.iter().enumerate() {
        let ry = table_top_y + ((si + 1) as f64) * row_h;
        let clr = series_primary_color(ser, palette, si);
        let sw_sz = if show_keys {
            (row_h * 0.42).clamp(45_720.0, 95_250.0)
        } else {
            0.0
        };
        if need_fill_stroke && show_keys {
            emit_rect_primitive(
                prims,
                arena,
                [key_x + 25_400.0, ry + (row_h - sw_sz) * 0.5, sw_sz, sw_sz],
                FillStyle::solid_opaque(clr),
                None,
            );
        }
        if need_text {
            emit_chart_label(
                prims,
                &ser.name,
                [
                    (key_x + sw_sz + 45_720.0) as i64,
                    ry as i64,
                    (key_col_w - sw_sz - 57_150.0).max(63_500.0) as i64,
                    row_h as i64,
                ],
                (tbl_font, false, dk1),
                (TextAlign::Left, TextAnchor::Middle, TextVerticalMode::Horz),
                (text_ctx, arena, glyph_cse, explain),
            );

            let yvals = model.arena.values_of(ser.y_slice);
            for c in 0..col_cnt {
                if let Some(&v) = yvals.get(c) {
                    let v_txt =
                        NumFmtFormatter::format_value(v, ser.dlbl_num_fmt.as_deref(), false).text;
                    emit_chart_label(
                        prims,
                        &v_txt,
                        [
                            (px0 + (c as f64) * col_w) as i64,
                            ry as i64,
                            col_w as i64,
                            row_h as i64,
                        ],
                        (tbl_font, false, dk1),
                        (
                            TextAlign::Center,
                            TextAnchor::Middle,
                            TextVerticalMode::Horz,
                        ),
                        (text_ctx, arena, glyph_cse, explain),
                    );
                }
            }
        }
    }
    let _ = emit_polyline_primitive;
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn polynomial_qr_regression_recovers_exact_quadratic_with_unit_r2() {
        let xs = [0.0, 1.0, 2.0, 3.0, 4.0];
        let ys = [2.0, 3.0, 6.0, 11.0, 18.0];
        let spec = TrendlineSpec {
            kind: TrendlineKind::Polynomial,
            order: 2,
            period: 2,
            forward: 0.0,
            backward: 0.0,
            intercept: None,
            disp_eq: true,
            disp_r_sq: true,
            name: None,
            stroke: None,
        };
        let ev = solve_trendline_curve(&spec, &xs, &ys, 32).expect("quadratic QR");
        assert!((ev.r_squared - 1.0).abs() < 1e-9);
        assert!(ev.equation_text.contains("x^2"));
    }
}
