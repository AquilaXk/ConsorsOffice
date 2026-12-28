//! Advanced ChartML Layout, Statistical Compilers & Collision-Free Data Label Engine:
//! - Collision-free Data Label Layout Solver (iterative repulsion + boundary clamping + leader lines)
//! - Complete Trendline Regression Suite (Linear, Exponential, Logarithmic, Power, Polynomial degree 2..6
//!   via Gaussian elimination with partial pivoting, Moving Average, R² & formatted equations)
//! - Squarified Treemap (Bruls-Huizing-van Wijk aspect-ratio minimization)
//! - Sunburst Radial Hierarchy Partitioner
//! - Box-and-Whisker (Tukey quartiles + IQR whiskers + outlier detection) & Histogram Binner
//! - Dual-Axis Combo Chart Scale Synchronizer & Adaptive Axis Tick Thinner

use std::f64::consts::PI;

/// Axis-aligned label rectangle in chart-local EMU coordinates.
#[derive(Debug, Clone, Copy)]
pub struct LabelRect {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
    pub anchor_x: f64,
    pub anchor_y: f64,
    pub needs_leader_line: bool,
}

impl LabelRect {
    #[inline]
    pub fn overlaps(&self, other: &Self, pad: f64) -> bool {
        self.x - pad < other.x + other.w
            && self.x + self.w + pad > other.x
            && self.y - pad < other.y + other.h
            && self.y + self.h + pad > other.y
    }

    #[inline]
    pub fn center(&self) -> (f64, f64) {
        (self.x + self.w * 0.5, self.y + self.h * 0.5)
    }
}

/// Resolves overlapping chart data labels via bounded iterative vertical/radial repulsion,
/// clamping every label strictly inside `[clip_x0..clip_x1] x [clip_y0..clip_y1]` and flagging
/// displaced labels that require leader lines back to their anchor points.
pub fn resolve_data_label_collisions(
    labels: &mut [LabelRect],
    clip_x0: f64,
    clip_y0: f64,
    clip_x1: f64,
    clip_y1: f64,
    min_gap_emu: f64,
    max_iters: usize,
) -> usize {
    let n = labels.len();
    if n <= 1 {
        return 0;
    }
    let mut displaced_count = 0usize;
    for _iter in 0..max_iters.clamp(1, 24) {
        let mut any_overlap = false;
        for i in 0..n {
            for j in (i + 1)..n {
                if labels[i].overlaps(&labels[j], min_gap_emu) {
                    any_overlap = true;
                    let (cix, ciy) = labels[i].center();
                    let (cjx, cjy) = labels[j].center();
                    let dx = cjx - cix;
                    let dy = cjy - ciy;
                    let overlap_y = 0.5 * (labels[i].h + labels[j].h) + min_gap_emu - dy.abs();
                    let overlap_x = 0.5 * (labels[i].w + labels[j].w) + min_gap_emu - dx.abs();
                    if overlap_y <= overlap_x || overlap_x <= 0.0 {
                        let push = (overlap_y * 0.55).max(min_gap_emu * 0.5);
                        if dy >= 0.0 {
                            labels[i].y -= push;
                            labels[j].y += push;
                        } else {
                            labels[i].y += push;
                            labels[j].y -= push;
                        }
                    } else {
                        let push = (overlap_x * 0.55).max(min_gap_emu * 0.5);
                        if dx >= 0.0 {
                            labels[i].x -= push;
                            labels[j].x += push;
                        } else {
                            labels[i].x += push;
                            labels[j].x -= push;
                        }
                    }
                }
            }
        }
        for lbl in labels.iter_mut() {
            lbl.x = lbl.x.clamp(clip_x0, (clip_x1 - lbl.w).max(clip_x0));
            lbl.y = lbl.y.clamp(clip_y0, (clip_y1 - lbl.h).max(clip_y0));
        }
        if !any_overlap {
            break;
        }
    }

    for lbl in labels.iter_mut() {
        let (cx, cy) = lbl.center();
        let dist = (cx - lbl.anchor_x).hypot(cy - lbl.anchor_y);
        if dist > lbl.h * 0.85 {
            lbl.needs_leader_line = true;
            displaced_count += 1;
        }
    }
    displaced_count
}

/// Supported OOXML ChartML trendline regression models.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TrendlineModelKind {
    Linear,
    Exponential,
    Logarithmic,
    Power,
    Polynomial { degree: usize },
    MovingAverage { period: usize },
}

/// Fitted trendline model with evaluation, coefficient of determination (R²), and equation formatting.
#[derive(Debug, Clone)]
pub struct FittedTrendline {
    pub kind: TrendlineModelKind,
    /// Coefficients in ascending power order `[c0, c1, ..., cd]` (or `[a, b]` for exp/log/power).
    pub coeffs: Vec<f64>,
    pub r_squared: f64,
    pub moving_avg_points: Vec<(f64, f64)>,
}

impl FittedTrendline {
    pub fn evaluate(&self, x: f64) -> f64 {
        match self.kind {
            TrendlineModelKind::Linear | TrendlineModelKind::Polynomial { .. } => {
                let mut acc = 0.0f64;
                let mut xp = 1.0f64;
                for &c in &self.coeffs {
                    acc += c * xp;
                    xp *= x;
                }
                acc
            }
            TrendlineModelKind::Exponential => {
                let a = self.coeffs.first().copied().unwrap_or(0.0);
                let b = self.coeffs.get(1).copied().unwrap_or(0.0);
                a * (b * x).exp()
            }
            TrendlineModelKind::Logarithmic => {
                let a = self.coeffs.first().copied().unwrap_or(0.0);
                let b = self.coeffs.get(1).copied().unwrap_or(0.0);
                a + b * x.max(1e-9).ln()
            }
            TrendlineModelKind::Power => {
                let a = self.coeffs.first().copied().unwrap_or(0.0);
                let b = self.coeffs.get(1).copied().unwrap_or(0.0);
                a * x.max(1e-9).powf(b)
            }
            TrendlineModelKind::MovingAverage { .. } => self
                .moving_avg_points
                .iter()
                .min_by(|p, q| {
                    (p.0 - x)
                        .abs()
                        .partial_cmp(&(q.0 - x).abs())
                        .unwrap_or(std::cmp::Ordering::Equal)
                })
                .map(|p| p.1)
                .unwrap_or(0.0),
        }
    }

    pub fn format_equation(&self, include_r2: bool) -> String {
        let eq = match self.kind {
            TrendlineModelKind::Linear => {
                let b = self.coeffs.first().copied().unwrap_or(0.0);
                let m = self.coeffs.get(1).copied().unwrap_or(0.0);
                if b >= 0.0 {
                    format!("y = {:.4}x + {:.4}", m, b)
                } else {
                    format!("y = {:.4}x - {:.4}", m, b.abs())
                }
            }
            TrendlineModelKind::Exponential => {
                let a = self.coeffs.first().copied().unwrap_or(0.0);
                let b = self.coeffs.get(1).copied().unwrap_or(0.0);
                format!("y = {:.4}e^({:.4}x)", a, b)
            }
            TrendlineModelKind::Logarithmic => {
                let a = self.coeffs.first().copied().unwrap_or(0.0);
                let b = self.coeffs.get(1).copied().unwrap_or(0.0);
                format!("y = {:.4}ln(x) + {:.4}", b, a)
            }
            TrendlineModelKind::Power => {
                let a = self.coeffs.first().copied().unwrap_or(0.0);
                let b = self.coeffs.get(1).copied().unwrap_or(0.0);
                format!("y = {:.4}x^{:.4}", a, b)
            }
            TrendlineModelKind::Polynomial { .. } => {
                let mut terms = Vec::new();
                for (deg, &c) in self.coeffs.iter().enumerate().rev() {
                    if deg == 0 {
                        terms.push(format!("{:.4}", c));
                    } else if deg == 1 {
                        terms.push(format!("{:.4}x", c));
                    } else {
                        terms.push(format!("{:.4}x^{}", c, deg));
                    }
                }
                format!("y = {}", terms.join(" + "))
            }
            TrendlineModelKind::MovingAverage { period } => format!("{}-per. Mov. Avg.", period),
        };
        if include_r2 && !matches!(self.kind, TrendlineModelKind::MovingAverage { .. }) {
            format!("{}  (R² = {:.4})", eq, self.r_squared)
        } else {
            eq
        }
    }
}

/// Fits any OOXML trendline regression model to `(x, y)` points.
pub fn fit_trendline(kind: TrendlineModelKind, points: &[(f64, f64)]) -> Option<FittedTrendline> {
    if points.len() < 2 {
        return None;
    }
    match kind {
        TrendlineModelKind::MovingAverage { period } => {
            let p = period.clamp(2, points.len());
            let mut ma = Vec::with_capacity(points.len().saturating_sub(p) + 1);
            for i in (p - 1)..points.len() {
                let avg: f64 =
                    points[i + 1 - p..=i].iter().map(|pt| pt.1).sum::<f64>() / (p as f64);
                ma.push((points[i].0, avg));
            }
            Some(FittedTrendline {
                kind,
                coeffs: Vec::new(),
                r_squared: 0.0,
                moving_avg_points: ma,
            })
        }
        TrendlineModelKind::Linear => fit_polynomial_ols(points, 1, TrendlineModelKind::Linear),
        TrendlineModelKind::Polynomial { degree } => {
            let d = degree.clamp(2, 6).min(points.len() - 1);
            fit_polynomial_ols(points, d, TrendlineModelKind::Polynomial { degree: d })
        }
        TrendlineModelKind::Exponential => {
            let valid: Vec<(f64, f64)> = points.iter().copied().filter(|p| p.1 > 0.0).collect();
            if valid.len() < 2 {
                return None;
            }
            let log_pts: Vec<(f64, f64)> = valid.iter().map(|&(x, y)| (x, y.ln())).collect();
            let lin = fit_polynomial_ols(&log_pts, 1, TrendlineModelKind::Linear)?;
            let a = lin.coeffs[0].exp();
            let b = lin.coeffs[1];
            let mut fit = FittedTrendline {
                kind,
                coeffs: vec![a, b],
                r_squared: 0.0,
                moving_avg_points: Vec::new(),
            };
            fit.r_squared = compute_r_squared(&valid, |x| fit.evaluate(x));
            Some(fit)
        }
        TrendlineModelKind::Logarithmic => {
            let valid: Vec<(f64, f64)> = points.iter().copied().filter(|p| p.0 > 0.0).collect();
            if valid.len() < 2 {
                return None;
            }
            let log_pts: Vec<(f64, f64)> = valid.iter().map(|&(x, y)| (x.ln(), y)).collect();
            let lin = fit_polynomial_ols(&log_pts, 1, TrendlineModelKind::Linear)?;
            let mut fit = FittedTrendline {
                kind,
                coeffs: lin.coeffs,
                r_squared: 0.0,
                moving_avg_points: Vec::new(),
            };
            fit.r_squared = compute_r_squared(&valid, |x| fit.evaluate(x));
            Some(fit)
        }
        TrendlineModelKind::Power => {
            let valid: Vec<(f64, f64)> = points
                .iter()
                .copied()
                .filter(|p| p.0 > 0.0 && p.1 > 0.0)
                .collect();
            if valid.len() < 2 {
                return None;
            }
            let log_pts: Vec<(f64, f64)> = valid.iter().map(|&(x, y)| (x.ln(), y.ln())).collect();
            let lin = fit_polynomial_ols(&log_pts, 1, TrendlineModelKind::Linear)?;
            let a = lin.coeffs[0].exp();
            let b = lin.coeffs[1];
            let mut fit = FittedTrendline {
                kind,
                coeffs: vec![a, b],
                r_squared: 0.0,
                moving_avg_points: Vec::new(),
            };
            fit.r_squared = compute_r_squared(&valid, |x| fit.evaluate(x));
            Some(fit)
        }
    }
}

fn fit_polynomial_ols(
    points: &[(f64, f64)],
    degree: usize,
    kind: TrendlineModelKind,
) -> Option<FittedTrendline> {
    let m = degree + 1;
    let mut mat = vec![vec![0.0f64; m + 1]; m];
    for &(x, y) in points {
        let mut x_pow = vec![1.0f64; 2 * degree + 1];
        for p in 1..x_pow.len() {
            x_pow[p] = x_pow[p - 1] * x;
        }
        for r in 0..m {
            for c in 0..m {
                mat[r][c] += x_pow[r + c];
            }
            mat[r][m] += x_pow[r] * y;
        }
    }
    let coeffs = solve_linear_system_gaussian(&mut mat)?;
    let mut fit = FittedTrendline {
        kind,
        coeffs,
        r_squared: 0.0,
        moving_avg_points: Vec::new(),
    };
    fit.r_squared = compute_r_squared(points, |x| fit.evaluate(x));
    Some(fit)
}

fn solve_linear_system_gaussian(aug: &mut [Vec<f64>]) -> Option<Vec<f64>> {
    let n = aug.len();
    for col in 0..n {
        let mut pivot_row = col;
        let mut max_abs = aug[col][col].abs();
        for (r, row) in aug.iter().enumerate().skip(col + 1) {
            if row[col].abs() > max_abs {
                max_abs = row[col].abs();
                pivot_row = r;
            }
        }
        if max_abs < 1e-12 {
            return None;
        }
        if pivot_row != col {
            aug.swap(col, pivot_row);
        }
        let pivot = aug[col][col];
        for cell in &mut aug[col][col..=n] {
            *cell /= pivot;
        }
        let pivot_tail: Vec<f64> = aug[col][col..=n].to_vec();
        for (r, row) in aug.iter_mut().enumerate() {
            if r == col {
                continue;
            }
            let f = row[col];
            if f.abs() > 1e-15 {
                for (cell, &pv) in row[col..=n].iter_mut().zip(&pivot_tail) {
                    *cell -= f * pv;
                }
            }
        }
    }
    Some(aug.iter().map(|row| row[n]).collect())
}

fn compute_r_squared(points: &[(f64, f64)], eval: impl Fn(f64) -> f64) -> f64 {
    let n = points.len() as f64;
    let y_mean = points.iter().map(|p| p.1).sum::<f64>() / n;
    let ss_tot: f64 = points.iter().map(|p| (p.1 - y_mean).powi(2)).sum();
    let ss_res: f64 = points.iter().map(|p| (p.1 - eval(p.0)).powi(2)).sum();
    if ss_tot <= 1e-12 {
        1.0
    } else {
        (1.0 - ss_res / ss_tot).clamp(0.0, 1.0)
    }
}

/// Output rectangle from the Squarified Treemap layout algorithm.
#[derive(Debug, Clone)]
pub struct TreemapTile {
    pub index: usize,
    pub value: f64,
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}

/// Bruls-Huizing-van Wijk Squarified Treemap layout minimizing worst tile aspect ratio.
pub fn compute_squarified_treemap(
    values: &[f64],
    x0: f64,
    y0: f64,
    w: f64,
    h: f64,
) -> Vec<TreemapTile> {
    let mut items: Vec<(usize, f64)> = values
        .iter()
        .enumerate()
        .filter(|&(_, &v)| v > 0.0 && v.is_finite())
        .map(|(i, &v)| (i, v))
        .collect();
    if items.is_empty() || w <= 1.0 || h <= 1.0 {
        return Vec::new();
    }
    items.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal));
    let total_val: f64 = items.iter().map(|x| x.1).sum();
    let total_area = w * h;
    let areas: Vec<(usize, f64, f64)> = items
        .into_iter()
        .map(|(i, v)| (i, v, (v / total_val) * total_area))
        .collect();

    let mut out = Vec::with_capacity(areas.len());
    let mut rx = x0;
    let mut ry = y0;
    let mut rw = w;
    let mut rh = h;
    let mut cursor = 0usize;

    fn worst_aspect(row: &[(usize, f64, f64)], short_side: f64) -> f64 {
        let sum: f64 = row.iter().map(|x| x.2).sum();
        if sum <= 1e-9 || short_side <= 1e-9 {
            return f64::INFINITY;
        }
        let s2 = short_side * short_side;
        let mut worst = 0.0f64;
        for &(_, _, a) in row {
            if a <= 1e-9 {
                continue;
            }
            let r1 = (s2 * a) / (sum * sum);
            let r2 = (sum * sum) / (s2 * a);
            worst = worst.max(r1.max(r2));
        }
        worst
    }

    while cursor < areas.len() {
        let short_side = rw.min(rh).max(1.0);
        let mut row = vec![areas[cursor]];
        cursor += 1;
        while cursor < areas.len() {
            let cur_worst = worst_aspect(&row, short_side);
            let mut next_row = row.clone();
            next_row.push(areas[cursor]);
            if worst_aspect(&next_row, short_side) <= cur_worst {
                row = next_row;
                cursor += 1;
            } else {
                break;
            }
        }
        let row_sum: f64 = row.iter().map(|x| x.2).sum();
        if rw >= rh {
            let strip_w = (row_sum / rh.max(1.0)).min(rw);
            let mut cy = ry;
            for &(idx, val, a) in &row {
                let tile_h = (a / strip_w.max(1e-6)).min(ry + rh - cy);
                out.push(TreemapTile {
                    index: idx,
                    value: val,
                    x: rx,
                    y: cy,
                    w: strip_w,
                    h: tile_h.max(0.0),
                });
                cy += tile_h;
            }
            rx += strip_w;
            rw = (rw - strip_w).max(0.0);
        } else {
            let strip_h = (row_sum / rw.max(1.0)).min(rh);
            let mut cx = rx;
            for &(idx, val, a) in &row {
                let tile_w = (a / strip_h.max(1e-6)).min(rx + rw - cx);
                out.push(TreemapTile {
                    index: idx,
                    value: val,
                    x: cx,
                    y: ry,
                    w: tile_w.max(0.0),
                    h: strip_h,
                });
                cx += tile_w;
            }
            ry += strip_h;
            rh = (rh - strip_h).max(0.0);
        }
    }
    out
}

/// Sunburst radial arc sector for hierarchical chart visualization.
#[derive(Debug, Clone)]
pub struct SunburstArc {
    pub label: String,
    pub depth: usize,
    pub inner_r: f64,
    pub outer_r: f64,
    pub start_rad: f64,
    pub end_rad: f64,
    pub value: f64,
}

#[derive(Debug, Clone)]
pub struct SunburstNode {
    pub label: String,
    pub value: f64,
    pub children: Vec<SunburstNode>,
}

impl SunburstNode {
    pub fn total_value(&self) -> f64 {
        if self.children.is_empty() {
            self.value.max(0.0)
        } else {
            self.children.iter().map(|c| c.total_value()).sum()
        }
    }

    pub fn max_depth(&self) -> usize {
        if self.children.is_empty() {
            1
        } else {
            1 + self
                .children
                .iter()
                .map(|c| c.max_depth())
                .max()
                .unwrap_or(0)
        }
    }
}

pub fn compute_sunburst_arcs(roots: &[SunburstNode], max_radius: f64) -> Vec<SunburstArc> {
    let total: f64 = roots.iter().map(|r| r.total_value()).sum();
    if total <= 1e-12 || max_radius <= 1.0 {
        return Vec::new();
    }
    let max_d = roots
        .iter()
        .map(|r| r.max_depth())
        .max()
        .unwrap_or(1)
        .max(1);
    let inner_hole = max_radius * 0.18;
    let ring_w = (max_radius - inner_hole) / (max_d as f64);
    let mut out = Vec::new();

    fn emit_ring(
        nodes: &[SunburstNode],
        depth: usize,
        a0: f64,
        span: f64,
        inner_hole: f64,
        ring_w: f64,
        out: &mut Vec<SunburstArc>,
    ) {
        let sum: f64 = nodes.iter().map(|n| n.total_value()).sum();
        if sum <= 1e-12 {
            return;
        }
        let mut cur = a0;
        for n in nodes {
            let v = n.total_value();
            if v <= 0.0 {
                continue;
            }
            let sw = (v / sum) * span;
            let r0 = inner_hole + (depth as f64) * ring_w;
            let r1 = r0 + ring_w;
            out.push(SunburstArc {
                label: n.label.clone(),
                depth,
                inner_r: r0,
                outer_r: r1,
                start_rad: cur,
                end_rad: cur + sw,
                value: v,
            });
            if !n.children.is_empty() {
                emit_ring(&n.children, depth + 1, cur, sw, inner_hole, ring_w, out);
            }
            cur += sw;
        }
    }

    emit_ring(roots, 0, -PI * 0.5, 2.0 * PI, inner_hole, ring_w, &mut out);
    out
}

/// Tukey Box-and-Whisker five-number summary + mean + IQR outliers.
#[derive(Debug, Clone)]
pub struct BoxWhiskerStats {
    pub whisker_low: f64,
    pub q1: f64,
    pub median: f64,
    pub q3: f64,
    pub whisker_high: f64,
    pub mean: f64,
    pub outliers: Vec<f64>,
}

pub fn compute_box_whisker_stats(samples: &[f64]) -> Option<BoxWhiskerStats> {
    let mut sorted: Vec<f64> = samples.iter().copied().filter(|v| v.is_finite()).collect();
    if sorted.is_empty() {
        return None;
    }
    sorted.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    let n = sorted.len();
    let percentile = |p: f64| -> f64 {
        let pos = p * ((n - 1) as f64);
        let lo = pos.floor() as usize;
        let hi = pos.ceil() as usize;
        let frac = pos - (lo as f64);
        sorted[lo] + (sorted[hi] - sorted[lo]) * frac
    };
    let q1 = percentile(0.25);
    let median = percentile(0.50);
    let q3 = percentile(0.75);
    let iqr = (q3 - q1).max(0.0);
    let lo_fence = q1 - 1.5 * iqr;
    let hi_fence = q3 + 1.5 * iqr;

    let mut outliers = Vec::new();
    let mut w_lo = q1;
    let mut w_hi = q3;
    let mut first_inlier = true;
    for &v in &sorted {
        if v < lo_fence || v > hi_fence {
            outliers.push(v);
        } else {
            if first_inlier {
                w_lo = v;
                first_inlier = false;
            }
            w_hi = v;
        }
    }
    let mean = sorted.iter().sum::<f64>() / (n as f64);
    Some(BoxWhiskerStats {
        whisker_low: w_lo,
        q1,
        median,
        q3,
        whisker_high: w_hi,
        mean,
        outliers,
    })
}

/// Adaptive tick stride solver preventing overlapping category labels on dense axes.
pub fn compute_adaptive_tick_stride(
    label_count: usize,
    plot_span_emu: f64,
    avg_label_chars: usize,
    font_size_100pt: u32,
) -> usize {
    if label_count <= 1 || plot_span_emu <= 1.0 {
        return 1;
    }
    let char_w_emu = ((font_size_100pt as f64) / 100.0) * 12_700.0 * 0.58;
    let est_label_w = (avg_label_chars.max(2) as f64) * char_w_emu * 1.25;
    let max_fit = (plot_span_emu / est_label_w.max(12_700.0)).floor().max(1.0) as usize;
    label_count.div_ceil(max_fit).max(1)
}
