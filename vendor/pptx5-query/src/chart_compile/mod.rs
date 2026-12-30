//! Phase 5 Pure-Rust DrawingML ChartML (`c:chartSpace`) Vector & Glyph Compiler:
//! Supports Clustered/Stacked/100%-Stacked Column & Horizontal Bar, Line (Straight &
//! Catmull-Rom Cubic Bezier Smooth), Area, Pie (Exploded) & Doughnut, Scatter (with OLS
//! Linear Regression Trendline), Bubble, Radar, Stock (HLC/OHLC), Multi-Plot Combo Charts,
//! Error Bars, Data Labels, Legends, and `O(log N)` Monotonic Series Viewport Culling.

use crate::{ExplainPlan, Projection, SceneQuery, TextQueryContext};
use pptx5_geom::{ArenaPathRef, PathArena, SubpathFlags, SubpathShade};
use pptx5_layout::{compile_shape_text_layout, GlyphCacheKey, LayoutCseStats, TextStyleCascade};
pub use pptx5_layout::{ChartPrimitive, CompiledChart};
use pptx5_model::{
    Affine2D, Angle60k, ArrowEndKind, AxisFlags, AxisPos, BarGrouping, ChartPlotGroup,
    ChartSeriesModel, ChartSpaceModel, DashPreset, Emu, ErrorBarAmount, ErrorBarDir, FillStyle,
    LegendPos, MarkerSymbol, ParaPropMask, ParagraphModel, PlotKind, PropMask, RawShapeStyle,
    RgbColor, RunPropMask, RunStylePatch, SeriesFlags, ShapeFlags, StrokeStyle, TextAlign,
    TextAnchor, TextBodyProps, TextLevelStyle, TextRunModel, TextVerticalMode, ThemePalette,
};
use std::collections::{BTreeMap, HashMap};
use std::f64::consts::PI;

mod cartesian;
mod radial_and_legend;
use cartesian::*;
use radial_and_legend::*;

pub(crate) const MULTI_LVL_CAT_SEP: char = '\x1f';
const MAX_CAT_DEPTH: usize = 8;

#[inline]
pub(crate) fn category_depth(cats: &[String]) -> usize {
    cats.iter()
        .map(|c| c.split(MULTI_LVL_CAT_SEP).count().min(MAX_CAT_DEPTH))
        .max()
        .unwrap_or(1)
        .max(1)
}

#[inline]
pub(crate) fn display_category_label(raw: &str) -> std::borrow::Cow<'_, str> {
    if !raw.contains(MULTI_LVL_CAT_SEP) {
        std::borrow::Cow::Borrowed(raw)
    } else {
        std::borrow::Cow::Owned(
            raw.split(MULTI_LVL_CAT_SEP)
                .filter(|s| !s.is_empty())
                .collect::<Vec<_>>()
                .join(" / "),
        )
    }
}

#[inline]
fn log_with_base(v: f64, base: f64) -> f64 {
    if (base - 10.0).abs() < 1e-9 {
        v.log10()
    } else {
        v.ln() / base.ln()
    }
}

#[derive(Clone, Copy)]
pub(crate) struct NiceScale {
    min: f64,
    max: f64,
    step: f64,
    log_base: f64,
    reverse: bool,
}

impl NiceScale {
    #[inline]
    pub(crate) const fn linear(min: f64, max: f64, step: f64) -> Self {
        Self {
            min,
            max,
            step,
            log_base: 0.0,
            reverse: false,
        }
    }

    #[inline]
    pub(crate) fn norm_unclamped(self, v: f64) -> f64 {
        let raw = if self.log_base > 1.0 && self.log_base.is_finite() {
            if !v.is_finite() || v <= 0.0 || self.min <= 0.0 || self.max <= self.min {
                0.0
            } else {
                let l_min = log_with_base(self.min, self.log_base);
                let l_max = log_with_base(self.max, self.log_base);
                (log_with_base(v, self.log_base) - l_min) / (l_max - l_min).max(1e-9)
            }
        } else {
            let span = (self.max - self.min).max(1e-9);
            (v - self.min) / span
        };
        if self.reverse {
            1.0 - raw
        } else {
            raw
        }
    }

    #[inline]
    pub(crate) fn norm(self, v: f64) -> f64 {
        self.norm_unclamped(v).clamp(0.0, 1.0)
    }

    pub(crate) fn ticks(self) -> Vec<f64> {
        let mut out = Vec::new();
        if self.log_base > 1.0 && self.log_base.is_finite() && self.min > 0.0 && self.max > self.min
        {
            let e_lo = log_with_base(self.min, self.log_base).ceil() as i64;
            let e_hi = log_with_base(self.max, self.log_base).floor() as i64;
            let span = (e_hi - e_lo).max(0) as usize;
            let stride = if span > 12 { span.div_ceil(10) } else { 1 }.max(1);
            let mut e = e_lo;
            while e <= e_hi && out.len() < 32 {
                out.push(self.log_base.powf(e as f64));
                e += stride as i64;
            }
            if out.is_empty() {
                out.push(self.min);
                out.push(self.max);
            }
            return out;
        }
        if self.step <= 1e-12 || self.max < self.min {
            return vec![self.min, self.max];
        }
        let count = (((self.max - self.min) / self.step).round() as usize).min(32);
        for i in 0..=count {
            let v = self.min + (i as f64) * self.step;
            let snapped = if v.abs() < self.step * 1e-6 { 0.0 } else { v };
            if snapped <= self.max + self.step * 1e-4 {
                out.push(snapped);
            }
        }
        out
    }
}

pub(crate) fn compute_axis_scale(
    axis: Option<&pptx5_model::ChartAxisModel>,
    data_min: f64,
    data_max: f64,
    anchor_zero: bool,
    pad_both_ends: bool,
) -> NiceScale {
    let reverse = axis.is_some_and(|a| a.flags.has(AxisFlags::REVERSE_ORDER));
    let log_base = axis
        .filter(|a| a.flags.has(AxisFlags::LOG_SCALE) && a.log_base.is_finite() && a.log_base > 1.0)
        .map(|a| a.log_base)
        .unwrap_or(0.0);
    if log_base > 1.0 {
        let pos_min = axis
            .and_then(|a| a.min)
            .filter(|&v| v.is_finite() && v > 0.0)
            .or_else(|| (data_min.is_finite() && data_min > 0.0).then_some(data_min))
            .or_else(|| (data_max.is_finite() && data_max > 0.0).then_some(1.0));
        let pos_max = axis
            .and_then(|a| a.max)
            .filter(|&v| v.is_finite() && v > 0.0)
            .or_else(|| (data_max.is_finite() && data_max > 0.0).then_some(data_max));
        if let (Some(pmin), Some(pmax)) = (pos_min, pos_max) {
            let lo = axis
                .and_then(|a| a.min)
                .filter(|&v| v.is_finite() && v > 0.0)
                .map(|v| log_with_base(v, log_base))
                .unwrap_or_else(|| log_with_base(pmin.min(pmax), log_base).floor());
            let mut hi = axis
                .and_then(|a| a.max)
                .filter(|&v| v.is_finite() && v > 0.0)
                .map(|v| log_with_base(v, log_base))
                .unwrap_or_else(|| log_with_base(pmax.max(pmin), log_base).ceil());
            if hi <= lo {
                hi = lo + 1.0;
            }
            return NiceScale {
                min: log_base.powf(lo),
                max: log_base.powf(hi),
                step: 1.0,
                log_base,
                reverse,
            };
        }
    }
    let mut sc = compute_nice_scale(
        data_min,
        data_max,
        anchor_zero,
        axis.and_then(|a| a.min),
        axis.and_then(|a| a.max),
        axis.and_then(|a| a.major_unit),
        pad_both_ends,
    );
    sc.reverse = reverse;
    sc
}

pub(crate) fn format_point_dlbl(
    ser: &ChartSeriesModel,
    cat_lbl: Option<&str>,
    raw_v: f64,
    pct_opt: Option<f64>,
    multi_line: bool,
    default_sep: &str,
) -> String {
    let mut parts: Vec<String> = Vec::new();
    if ser.flags.has(SeriesFlags::SHOW_CAT_NAME) {
        if let Some(c) = cat_lbl.filter(|s| !s.is_empty()) {
            parts.push(display_category_label(c).into_owned());
        }
    }
    if ser.flags.has(SeriesFlags::SHOW_SER_NAME) && !ser.name.is_empty() {
        parts.push(ser.name.clone());
    }
    if ser.flags.has(SeriesFlags::SHOW_VAL) {
        let vs = if ser.dlbl_num_fmt.is_some() {
            format_tick_with_numfmt(raw_v, ser.dlbl_num_fmt.as_deref(), false)
        } else {
            format_tick_number(raw_v, false)
        };
        parts.push(vs);
    }
    if ser.flags.has(SeriesFlags::SHOW_PERCENT) {
        if let Some(pct) = pct_opt {
            parts.push(format!("{:.0}%", pct));
        }
    }
    let sep = ser.dlbl_separator.as_deref().unwrap_or(default_sep);
    if multi_line && parts.len() >= 3 {
        format!("{}{}\n{}", parts[0], sep.trim_end(), parts[1..].join(sep))
    } else {
        parts.join(sep)
    }
}

pub(crate) fn compute_group_y_range(
    model: &ChartSpaceModel,
    sec_ax_id: Option<u32>,
    want_secondary: bool,
) -> (f64, f64, bool, bool) {
    let mut min_v = f64::INFINITY;
    let mut max_v = f64::NEG_INFINITY;
    let mut is_pct_stacked = false;
    let mut is_stacked = false;
    let mut max_cats = 0usize;

    for pg in &model.plots {
        let on_sec = sec_ax_id.is_some_and(|sid| pg.axis_ids.contains(&sid));
        if on_sec != want_secondary {
            continue;
        }
        for ser in &pg.series {
            max_cats = max_cats
                .max(ser.y_slice.len as usize)
                .max(ser.cat_slice.len as usize);
        }
        match pg.kind {
            PlotKind::Waterfall => {
                for ser in &pg.series {
                    let yv = model.arena.values_of(ser.y_slice);
                    let mut running = 0.0f64;
                    min_v = min_v.min(0.0);
                    max_v = max_v.max(0.0);
                    for (ci, &v) in yv.iter().enumerate() {
                        if ser.subtotal_indices.contains(&(ci as u32)) {
                            if v.abs() >= 1e-12 {
                                running = v;
                            }
                        } else {
                            running += v;
                        }
                        min_v = min_v.min(running);
                        max_v = max_v.max(running);
                    }
                }
            }
            PlotKind::Bar {
                grouping: BarGrouping::PercentStacked,
                ..
            }
            | PlotKind::Bar3D {
                grouping: BarGrouping::PercentStacked,
                ..
            }
            | PlotKind::Area {
                grouping: BarGrouping::PercentStacked,
            }
            | PlotKind::Area3D {
                grouping: BarGrouping::PercentStacked,
            }
            | PlotKind::Line {
                grouping: BarGrouping::PercentStacked,
            }
            | PlotKind::Line3D {
                grouping: BarGrouping::PercentStacked,
            } => {
                is_pct_stacked = true;
                min_v = min_v.min(0.0);
                max_v = max_v.max(100.0);
            }
            PlotKind::Bar {
                grouping: BarGrouping::Stacked,
                ..
            }
            | PlotKind::Bar3D {
                grouping: BarGrouping::Stacked,
                ..
            }
            | PlotKind::Area {
                grouping: BarGrouping::Stacked,
            }
            | PlotKind::Area3D {
                grouping: BarGrouping::Stacked,
            }
            | PlotKind::Line {
                grouping: BarGrouping::Stacked,
            }
            | PlotKind::Line3D {
                grouping: BarGrouping::Stacked,
            } => {
                is_stacked = true;
                for ci in 0..max_cats {
                    let (mut p_sum, mut n_sum) = (0.0f64, 0.0f64);
                    for ser in &pg.series {
                        let v = model
                            .arena
                            .values_of(ser.y_slice)
                            .get(ci)
                            .copied()
                            .unwrap_or(0.0);
                        if v >= 0.0 {
                            p_sum += v;
                        } else {
                            n_sum += v;
                        }
                    }
                    max_v = max_v.max(p_sum);
                    min_v = min_v.min(n_sum);
                }
            }
            _ => {
                for ser in &pg.series {
                    min_v = min_v.min(ser.y_bounds.0);
                    max_v = max_v.max(ser.y_bounds.1);
                }
            }
        }
    }
    (min_v, max_v, is_pct_stacked, is_stacked)
}

pub(crate) fn compute_nice_scale(
    data_min: f64,
    data_max: f64,
    anchor_zero: bool,
    explicit_min: Option<f64>,
    explicit_max: Option<f64>,
    explicit_step: Option<f64>,
    pad_both_ends: bool,
) -> NiceScale {
    let mut lo = if anchor_zero {
        data_min.min(0.0)
    } else {
        data_min
    };
    let mut hi = if anchor_zero {
        data_max.max(0.0)
    } else {
        data_max
    };
    if !lo.is_finite() || !hi.is_finite() {
        lo = 0.0;
        hi = 1.0;
    }
    if (hi - lo).abs() < 1e-9 {
        if hi == 0.0 {
            hi = 1.0;
        } else if hi > 0.0 {
            lo = if anchor_zero { 0.0 } else { hi * 0.5 };
            hi *= 1.2;
        } else {
            hi = 0.0;
            lo *= 1.2;
        }
    }

    if pad_both_ends {
        let span = (hi - lo).max(1.0);
        if explicit_min.is_none() {
            lo -= span * 0.12;
            if data_min >= 0.0 && lo < 0.0 && data_min > span * 0.25 {
                lo = lo.max(0.0);
            }
        }
        if explicit_max.is_none() {
            hi += span * 0.12;
        }
    } else {
        let span = hi - lo;
        if explicit_max.is_none() && hi > 0.0 {
            hi += span * 0.05;
        }
        if explicit_min.is_none() && lo < 0.0 {
            lo -= span * 0.05;
        }
    }

    if let Some(emn) = explicit_min {
        lo = emn;
    }
    if let Some(emx) = explicit_max {
        hi = emx;
    }

    let raw_range = (hi - lo).abs().max(1e-9);
    let step = match explicit_step {
        Some(s) if s > 1e-9 => s,
        _ => {
            let rough = raw_range / 9.5;
            let exp = rough.log10().floor();
            let base = 10.0f64.powf(exp);
            let frac = rough / base;
            let nice_frac = if frac <= 1.0 {
                1.0
            } else if frac <= 2.0 {
                2.0
            } else if frac <= 5.0 {
                5.0
            } else {
                10.0
            };
            nice_frac * base
        }
    };

    let final_min = explicit_min.unwrap_or_else(|| (lo / step).floor() * step);
    let mut final_max = explicit_max.unwrap_or_else(|| (hi / step).ceil() * step);
    if final_max <= final_min {
        final_max = final_min + step;
    }

    NiceScale::linear(final_min, final_max, step)
}

pub fn format_tick_with_numfmt(val: f64, fmt_code: Option<&str>, is_percent: bool) -> String {
    if fmt_code.is_some() {
        return pptx5_model::NumFmtFormatter::format_value(val, fmt_code, is_percent).text;
    }
    format_tick_number(val, is_percent)
}

pub(crate) fn estimate_chart_text_width_emu(text: &str, font_100pt: u32) -> f64 {
    let em = (font_100pt as f64) * 127.0;
    let units: f64 = text
        .chars()
        .map(|ch| match ch {
            '0'..='9' => 0.52,
            '.' | ',' | ':' | ';' | '\'' | '!' | '|' => 0.26,
            ' ' => 0.25,
            '%' => 0.68,
            '-' | '/' => 0.34,
            'i' | 'l' | 'I' | 'j' | 't' | 'f' | 'r' => 0.30,
            'm' | 'w' | 'M' | 'W' => 0.78,
            'A'..='Z' => 0.62,
            'a'..='z' => 0.48,
            c if (0x0590..=0x05FF).contains(&(c as u32)) => 0.36,
            c if c as u32 >= 0x2E80 => 1.00,
            _ => 0.52,
        })
        .sum();
    units * em
}

pub(crate) fn format_tick_number(val: f64, is_percent: bool) -> String {
    if is_percent {
        return format!("{:.0}%", val);
    }
    if val.abs() < 1e-9 {
        return "0".to_string();
    }
    let rounded = (val * 1000.0).round() / 1000.0;
    if (rounded - rounded.round()).abs() < 1e-6 {
        format!("{:.0}", rounded.round())
    } else if (rounded * 10.0 - (rounded * 10.0).round()).abs() < 1e-5 {
        format!("{:.1}", rounded)
    } else {
        format!("{:.2}", rounded)
    }
}

fn adjust_hsl_color(c: RgbColor, s_mul: f64, l_mul: f64) -> RgbColor {
    let rf = (c.r as f64) / 255.0;
    let gf = (c.g as f64) / 255.0;
    let bf = (c.b as f64) / 255.0;
    let max_c = rf.max(gf).max(bf);
    let min_c = rf.min(gf).min(bf);
    let mut l = 0.5 * (max_c + min_c);
    if (max_c - min_c).abs() < 1e-9 {
        let v = (l * l_mul * 255.0).round().clamp(0.0, 255.0) as u8;
        return RgbColor { r: v, g: v, b: v };
    }
    let d = max_c - min_c;
    let mut s = if l > 0.5 {
        d / (2.0 - max_c - min_c)
    } else {
        d / (max_c + min_c)
    };
    let h = if (max_c - rf).abs() < 1e-9 {
        ((gf - bf) / d + if gf < bf { 6.0 } else { 0.0 }) / 6.0
    } else if (max_c - gf).abs() < 1e-9 {
        ((bf - rf) / d + 2.0) / 6.0
    } else {
        ((rf - gf) / d + 4.0) / 6.0
    };
    s = (s * s_mul).clamp(0.0, 1.0);
    l = (l * l_mul).clamp(0.0, 1.0);
    let q = if l < 0.5 {
        l * (1.0 + s)
    } else {
        l + s - l * s
    };
    let p_val = 2.0 * l - q;
    let hue2rgb = |t_in: f64| -> f64 {
        let mut t = t_in;
        if t < 0.0 {
            t += 1.0;
        }
        if t > 1.0 {
            t -= 1.0;
        }
        if t < 1.0 / 6.0 {
            return p_val + (q - p_val) * 6.0 * t;
        }
        if t < 0.5 {
            return q;
        }
        if t < 2.0 / 3.0 {
            return p_val + (q - p_val) * (2.0 / 3.0 - t) * 6.0;
        }
        p_val
    };
    RgbColor {
        r: (hue2rgb(h + 1.0 / 3.0) * 255.0).round().clamp(0.0, 255.0) as u8,
        g: (hue2rgb(h) * 255.0).round().clamp(0.0, 255.0) as u8,
        b: (hue2rgb(h - 1.0 / 3.0) * 255.0).round().clamp(0.0, 255.0) as u8,
    }
}

pub(crate) fn is_gradient_chart_style(style_id: u16) -> bool {
    let base = if style_id > 100 {
        style_id - 100
    } else {
        style_id
    };
    (17..=24).contains(&base) || (33..=40).contains(&base)
}

pub(crate) fn chart_style_top_color(clr: RgbColor, style_id: u16) -> RgbColor {
    if is_gradient_chart_style(style_id) {
        adjust_hsl_color(clr, 0.924, 1.055)
    } else {
        clr
    }
}

pub(crate) fn chart_style_vertical_fill(
    clr: RgbColor,
    style_id: u16,
    y_min: f64,
    y_max: f64,
    chart_h: f64,
) -> FillStyle {
    if !is_gradient_chart_style(style_id) {
        return FillStyle::solid_opaque(clr);
    }
    let top = adjust_hsl_color(clr, 0.924, 1.055);
    let bot = RgbColor {
        r: ((top.r as f64) * 0.768).round().clamp(0.0, 255.0) as u8,
        g: ((top.g as f64) * 0.768).round().clamp(0.0, 255.0) as u8,
        b: ((top.b as f64) * 0.768).round().clamp(0.0, 255.0) as u8,
    };
    let ch = chart_h.max(1.0);
    let t0 = (y_min / ch).clamp(0.0, 1.0);
    let t1 = (y_max / ch).clamp((t0 + 0.002).min(1.0), 1.0);
    let t_mid = (t0 + (t1 - t0) * 0.20).clamp(t0, t1);
    let p0 = (t0 * 100_000.0).round() as i32;
    let pm = (t_mid * 100_000.0).round() as i32;
    let p1 = (t1 * 100_000.0).round() as i32;
    let mut stops = Vec::with_capacity(5);
    if p0 > 0 {
        stops.push(pptx5_model::GradientStop {
            pos_100k: 0,
            color: top,
            alpha: 255,
        });
    }
    stops.push(pptx5_model::GradientStop {
        pos_100k: p0,
        color: top,
        alpha: 255,
    });
    if pm > p0 && pm < p1 {
        stops.push(pptx5_model::GradientStop {
            pos_100k: pm,
            color: top,
            alpha: 255,
        });
    }
    stops.push(pptx5_model::GradientStop {
        pos_100k: p1,
        color: bot,
        alpha: 255,
    });
    if p1 < 100_000 {
        stops.push(pptx5_model::GradientStop {
            pos_100k: 100_000,
            color: bot,
            alpha: 255,
        });
    }
    FillStyle::Gradient {
        kind: pptx5_model::GradientKind::Linear {
            angle_60k: 5_400_000,
            scaled: true,
        },
        stops,
    }
}

#[allow(dead_code)]
pub(crate) fn chart_style_bar_fill(clr: RgbColor, style_id: u16, _horizontal: bool) -> FillStyle {
    chart_style_vertical_fill(clr, style_id, 0.0, 1.0, 1.0)
}

pub(crate) fn apply_chart_style_accent_mod(c: RgbColor, style_id: u16) -> RgbColor {
    if !is_gradient_chart_style(style_id) {
        return c;
    }
    adjust_hsl_color(c, 1.32, 0.91)
}

pub(crate) fn resolve_accent_palette(
    theme: &ThemePalette,
    color_map: &BTreeMap<String, String>,
    style_id: u16,
) -> [RgbColor; 6] {
    const SLOTS: [&str; 6] = [
        "accent1", "accent2", "accent3", "accent4", "accent5", "accent6",
    ];
    const DEFAULTS: [RgbColor; 6] = [
        RgbColor {
            r: 68,
            g: 114,
            b: 196,
        },
        RgbColor {
            r: 237,
            g: 125,
            b: 49,
        },
        RgbColor {
            r: 165,
            g: 165,
            b: 165,
        },
        RgbColor {
            r: 255,
            g: 192,
            b: 0,
        },
        RgbColor {
            r: 91,
            g: 155,
            b: 213,
        },
        RgbColor {
            r: 112,
            g: 173,
            b: 71,
        },
    ];
    let mut out = DEFAULTS;
    for i in 0..6 {
        if let Some(c) = theme.resolve_slot(SLOTS[i], color_map) {
            out[i] = apply_chart_style_accent_mod(c, style_id);
        } else {
            out[i] = apply_chart_style_accent_mod(out[i], style_id);
        }
    }
    out
}

pub(crate) fn series_primary_color(
    ser: &ChartSeriesModel,
    palette: &[RgbColor; 6],
    global_idx: usize,
) -> RgbColor {
    if let Some(FillStyle::Solid { color, .. }) = ser.fill {
        return color;
    }
    if let Some(ref st) = ser.stroke {
        return st.color;
    }
    if let Some(FillStyle::Solid { color, .. }) = ser.marker.fill {
        return color;
    }
    palette[global_idx % 6]
}

pub(crate) fn emit_rect_primitive(
    prims: &mut Vec<ChartPrimitive>,
    arena: &mut PathArena,
    rect: [f64; 4],
    fill: FillStyle,
    stroke: Option<StrokeStyle>,
) {
    let [x, y, w, h] = rect;
    if w <= 0.5 || h <= 0.5 {
        return;
    }
    let sub_start = arena.mark_shape_start();
    let flags = match (&fill, &stroke) {
        (FillStyle::None, Some(_)) => SubpathFlags::stroke_only(),
        (_, Some(_)) => SubpathFlags::norm(),
        (_, None) => SubpathFlags::fill_only(SubpathShade::Norm),
    };
    let mut sb = arena.begin_subpath(flags);
    sb.rect_loop(x, y, w, h, true);
    sb.finish();
    let pref = arena.finish_shape(sub_start);
    prims.push(ChartPrimitive::Path {
        path_ref: pref,
        fill,
        stroke,
    });
}

pub(crate) fn emit_line_segment_primitive(
    prims: &mut Vec<ChartPrimitive>,
    arena: &mut PathArena,
    x0: f64,
    y0: f64,
    x1: f64,
    y1: f64,
    stroke: StrokeStyle,
) {
    let sub_start = arena.mark_shape_start();
    let mut sb = arena.begin_subpath(SubpathFlags::stroke_only());
    sb.move_to(x0, y0).line_to(x1, y1);
    sb.finish();
    let pref = arena.finish_shape(sub_start);
    prims.push(ChartPrimitive::Path {
        path_ref: pref,
        fill: FillStyle::None,
        stroke: Some(stroke),
    });
}

pub(crate) fn emit_polyline_primitive(
    prims: &mut Vec<ChartPrimitive>,
    arena: &mut PathArena,
    pts: &[(f64, f64)],
    smooth: bool,
    closed: bool,
    fill: FillStyle,
    stroke: Option<StrokeStyle>,
) {
    if pts.len() < 2 {
        return;
    }
    let sub_start = arena.mark_shape_start();
    let flags = match (&fill, &stroke) {
        (FillStyle::None, Some(_)) => SubpathFlags::stroke_only(),
        (_, Some(_)) => SubpathFlags::norm(),
        (_, None) => SubpathFlags::fill_only(SubpathShade::Norm),
    };
    let mut sb = arena.begin_subpath(flags);
    sb.move_to(pts[0].0, pts[0].1);

    if smooth && pts.len() >= 3 && !closed {
        let n = pts.len();
        // Natural cubic spline (`C^2` continuous, zero second derivatives at endpoints).
        // When `x` is strictly increasing (standard category line charts and monotonic XY series),
        // parameterize directly by `dx` (1D natural cubic spline `y(x)` per ECMA-376 / chart2);
        // otherwise fall back to cumulative 2D chord length for arbitrary parametric curves.
        let strictly_increasing_x = pts.windows(2).all(|w| w[1].0 > w[0].0 + 1e-3);
        let mut h = Vec::with_capacity(n - 1);
        for i in 0..(n - 1) {
            let dx = pts[i + 1].0 - pts[i].0;
            let dy = pts[i + 1].1 - pts[i].1;
            let seg = if strictly_increasing_x {
                dx
            } else {
                dx.hypot(dy)
            };
            h.push(seg.max(1.0));
        }
        let solve_natural_1d = |coords: &[f64]| -> Vec<f64> {
            let mut m = vec![0.0f64; n];
            if n <= 2 {
                return m;
            }
            let k = n - 2;
            let mut a = vec![0.0f64; k];
            let mut b = vec![0.0f64; k];
            let mut c = vec![0.0f64; k];
            let mut d = vec![0.0f64; k];
            for i in 0..k {
                let h0 = h[i];
                let h1 = h[i + 1];
                a[i] = h0;
                b[i] = 2.0 * (h0 + h1);
                c[i] = h1;
                d[i] =
                    6.0 * ((coords[i + 2] - coords[i + 1]) / h1 - (coords[i + 1] - coords[i]) / h0);
            }
            // Thomas tridiagonal elimination
            for i in 1..k {
                let w = a[i] / b[i - 1].max(1e-12);
                b[i] -= w * c[i - 1];
                d[i] -= w * d[i - 1];
            }
            let mut sol = vec![0.0f64; k];
            sol[k - 1] = d[k - 1] / b[k - 1].max(1e-12);
            for i in (0..(k - 1)).rev() {
                sol[i] = (d[i] - c[i] * sol[i + 1]) / b[i].max(1e-12);
            }
            m[1..(k + 1)].copy_from_slice(&sol[..k]);
            m
        };
        let xs: Vec<f64> = pts.iter().map(|p| p.0).collect();
        let ys: Vec<f64> = pts.iter().map(|p| p.1).collect();
        let mx = solve_natural_1d(&xs);
        let my = solve_natural_1d(&ys);
        for i in 0..(n - 1) {
            let hi = h[i];
            let hi2 = hi * hi;
            let c1x = (2.0 * xs[i] + xs[i + 1]) / 3.0 - (hi2 / 18.0) * (2.0 * mx[i] + mx[i + 1]);
            let c1y = (2.0 * ys[i] + ys[i + 1]) / 3.0 - (hi2 / 18.0) * (2.0 * my[i] + my[i + 1]);
            let c2x = (xs[i] + 2.0 * xs[i + 1]) / 3.0 - (hi2 / 18.0) * (mx[i] + 2.0 * mx[i + 1]);
            let c2y = (ys[i] + 2.0 * ys[i + 1]) / 3.0 - (hi2 / 18.0) * (my[i] + 2.0 * my[i + 1]);
            sb.cubic_to(c1x, c1y, c2x, c2y, xs[i + 1], ys[i + 1]);
        }
    } else {
        for &(x, y) in &pts[1..] {
            sb.line_to(x, y);
        }
    }
    if closed {
        sb.close();
    }
    sb.finish();
    let pref = arena.finish_shape(sub_start);
    prims.push(ChartPrimitive::Path {
        path_ref: pref,
        fill,
        stroke,
    });
}

pub(crate) fn emit_marker_primitive(
    prims: &mut Vec<ChartPrimitive>,
    arena: &mut PathArena,
    center: (f64, f64),
    r_emu: f64,
    sym_info: (MarkerSymbol, usize),
    fill: FillStyle,
    stroke: Option<StrokeStyle>,
) {
    let (cx, cy) = center;
    let (sym, auto_idx) = sym_info;
    let eff_sym = match sym {
        MarkerSymbol::None => return,
        MarkerSymbol::Auto => match auto_idx % 4 {
            0 => MarkerSymbol::Circle,
            1 => MarkerSymbol::Square,
            2 => MarkerSymbol::Diamond,
            _ => MarkerSymbol::Triangle,
        },
        other => other,
    };

    let sub_start = arena.mark_shape_start();
    let flags = match (&fill, &stroke) {
        (FillStyle::None, Some(_)) => SubpathFlags::stroke_only(),
        (_, Some(_)) => SubpathFlags::norm(),
        (_, None) => SubpathFlags::fill_only(SubpathShade::Norm),
    };
    let mut sb = arena.begin_subpath(flags);
    match eff_sym {
        MarkerSymbol::Circle => {
            sb.ellipse_loop(cx, cy, r_emu, r_emu, true);
        }
        MarkerSymbol::Square => {
            sb.rect_loop(cx - r_emu, cy - r_emu, r_emu * 2.0, r_emu * 2.0, true);
        }
        MarkerSymbol::Diamond => {
            let dr = r_emu * 1.15;
            sb.move_to(cx, cy - dr)
                .line_to(cx + dr, cy)
                .line_to(cx, cy + dr)
                .line_to(cx - dr, cy)
                .close();
        }
        MarkerSymbol::Triangle => {
            let tr = r_emu * 1.15;
            sb.move_to(cx, cy - tr)
                .line_to(cx + tr, cy + tr)
                .line_to(cx - tr, cy + tr)
                .close();
        }
        MarkerSymbol::Cross => {
            sb.move_to(cx - r_emu, cy)
                .line_to(cx + r_emu, cy)
                .move_to(cx, cy - r_emu)
                .line_to(cx, cy + r_emu);
        }
        MarkerSymbol::None | MarkerSymbol::Auto => {}
    }
    sb.finish();
    let pref = arena.finish_shape(sub_start);
    let eff_stroke = if eff_sym == MarkerSymbol::Cross && stroke.is_none() {
        if let FillStyle::Solid { color, alpha } = fill {
            Some(StrokeStyle {
                color,
                alpha,
                width: Emu(19_050),
                dash: DashPreset::Solid,
                head_end: ArrowEndKind::None,
                tail_end: ArrowEndKind::None,
            })
        } else {
            None
        }
    } else {
        stroke
    };
    prims.push(ChartPrimitive::Path {
        path_ref: pref,
        fill,
        stroke: eff_stroke,
    });
}
pub(crate) fn emit_chart_label(
    prims: &mut Vec<ChartPrimitive>,
    text: &str,
    rect: [i64; 4],
    font: (u32, bool, RgbColor),
    layout_opts: (TextAlign, TextAnchor, TextVerticalMode),
    sink: (
        &mut Option<&mut TextQueryContext<'_>>,
        &mut PathArena,
        &mut HashMap<GlyphCacheKey, ArenaPathRef>,
        &mut ExplainPlan,
    ),
) {
    let [x_emu, y_emu, w_emu, h_emu] = rect;
    let (font_size_100pt, bold, color) = font;
    let (align, anchor, vert) = layout_opts;
    let (text_ctx, arena, glyph_cse, explain) = sink;
    if text.trim().is_empty() || w_emu <= 6_350 || h_emu <= 6_350 {
        return;
    }
    let tctx = match text_ctx.as_deref_mut() {
        Some(tc) => tc,
        None => return,
    };

    let r_patch = RunStylePatch {
        font_size_hundredths_pt: font_size_100pt,
        bold,
        color: Some(color),
        text_fill: Some(FillStyle::solid_opaque(color)),
        latin_font: Some(tctx.theme_minor_font.to_string()),
        mask: RunPropMask(
            RunPropMask::FONT_SIZE
                | RunPropMask::BOLD
                | RunPropMask::COLOR
                | RunPropMask::TEXT_FILL
                | RunPropMask::LATIN_FONT,
        ),
        ..Default::default()
    };

    let p_style = TextLevelStyle {
        align,
        p_mask: ParaPropMask(ParaPropMask::ALIGN),
        ..Default::default()
    };

    let para = ParagraphModel {
        level: 0,
        p_style,
        end_rpr: None,
        runs: vec![TextRunModel {
            text: text.to_string(),
            is_line_break: false,
            field_type: None,
            style: r_patch,
            math_ast: None,
        }],
    };

    let bp = TextBodyProps {
        l_ins: Emu(0),
        r_ins: Emu(0),
        t_ins: Emu(0),
        b_ins: Emu(0),
        anchor,
        wrap: false,
        vert,
        ..Default::default()
    };

    let synth_shape = RawShapeStyle {
        id: 0,
        name: String::new(),
        prop_mask: PropMask(PropMask::TEXT),
        flags: ShapeFlags::default(),
        placeholder: None,
        xfrm: None,
        geom: None,
        fill: None,
        stroke: None,
        shadow: None,
        extra_effects: pptx5_model::ExtraShapeEffects::default(),
        style_font_color: Some(color),
        style_font_family: Some(tctx.theme_minor_font.to_string()),
        body_props: Some(bp),
        lst_style: None,
        paragraphs: Vec::new(),
    };

    let cascade = TextStyleCascade {
        default_text_style: None,
        master_tx_styles: None,
        master_placeholder: None,
        layout_placeholder: None,
        slide_shape: &synth_shape,
        slide_rels: None,
        theme_minor_font: tctx.theme_minor_font,
        theme_major_font: tctx.theme_major_font,
    };

    let mut l_stats = LayoutCseStats::default();
    let tl = compile_shape_text_layout(
        tctx.slide_number,
        (Emu(w_emu), Emu(h_emu)),
        bp,
        &[para],
        &cascade,
        tctx.fonts,
        arena,
        glyph_cse,
        &mut l_stats,
    );
    explain.glyph_cse_compiles += l_stats.glyph_compiles;
    explain.glyph_cse_hits += l_stats.glyph_cache_hits;
    explain.positioned_glyphs += l_stats.total_positioned_glyphs;

    prims.push(ChartPrimitive::Text {
        x_emu,
        y_emu,
        layout: tl,
    });
}

pub(crate) fn eval_error_delta(amount: ErrorBarAmount, val: f64, series_vals: &[f64]) -> f64 {
    match amount {
        ErrorBarAmount::Fixed(v) => v.abs(),
        ErrorBarAmount::Percentage(pct) => (val * (pct / 100.0)).abs(),
        ErrorBarAmount::StdDev(mult) => {
            if series_vals.len() <= 1 {
                return 0.0;
            }
            let mean = series_vals.iter().sum::<f64>() / (series_vals.len() as f64);
            let var = series_vals
                .iter()
                .map(|&x| (x - mean) * (x - mean))
                .sum::<f64>()
                / ((series_vals.len() - 1) as f64);
            var.sqrt() * mult.abs()
        }
    }
}

pub(crate) fn emit_vertical_error_bar(
    prims: &mut Vec<ChartPrimitive>,
    arena: &mut PathArena,
    bar: (f64, f64, f64),
    dir_cap: (ErrorBarDir, bool),
    stroke: Option<StrokeStyle>,
    plot_y: (NiceScale, f64, f64),
) {
    let (cx, val, delta) = bar;
    let (dir, end_cap) = dir_cap;
    let (y_scale, py0, ph) = plot_y;
    let hi_v = match dir {
        ErrorBarDir::Both | ErrorBarDir::Plus => val + delta,
        ErrorBarDir::Minus => val,
    };
    let lo_v = match dir {
        ErrorBarDir::Both | ErrorBarDir::Minus => val - delta,
        ErrorBarDir::Plus => val,
    };
    let y_hi_raw = py0 + ph * (1.0 - y_scale.norm_unclamped(hi_v));
    let y_lo_raw = py0 + ph * (1.0 - y_scale.norm_unclamped(lo_v));
    let hi_unclipped = y_hi_raw >= py0 - 1_000.0;
    let lo_unclipped = y_lo_raw <= py0 + ph + 1_000.0;
    let y_hi = y_hi_raw.clamp(py0, py0 + ph);
    let y_lo = y_lo_raw.clamp(py0, py0 + ph);
    let st = stroke.unwrap_or(StrokeStyle {
        color: RgbColor::BLACK,
        alpha: 255,
        width: Emu(9_525),
        dash: DashPreset::Solid,
        head_end: ArrowEndKind::None,
        tail_end: ArrowEndKind::None,
    });
    emit_line_segment_primitive(prims, arena, cx, y_hi, cx, y_lo, st);
    if end_cap {
        let cap_half = 28_575.0;
        if hi_unclipped && matches!(dir, ErrorBarDir::Both | ErrorBarDir::Plus) {
            emit_line_segment_primitive(prims, arena, cx - cap_half, y_hi, cx + cap_half, y_hi, st);
        }
        if lo_unclipped && matches!(dir, ErrorBarDir::Both | ErrorBarDir::Minus) {
            emit_line_segment_primitive(prims, arena, cx - cap_half, y_lo, cx + cap_half, y_lo, st);
        }
    }
}

#[derive(Clone)]
pub(crate) struct LegendEntry {
    label: String,
    color: RgbColor,
    is_line: bool,
    marker_only: bool,
    marker: MarkerSymbol,
    auto_idx: usize,
    is_trendline: bool,
}
pub fn compile_chart_node(
    model: &ChartSpaceModel,
    placement: ((i64, i64), &Affine2D),
    query: &SceneQuery,
    text_ctx: &mut Option<&mut TextQueryContext<'_>>,
    arena: &mut PathArena,
    glyph_cse: &mut HashMap<GlyphCacheKey, ArenaPathRef>,
    explain: &mut ExplainPlan,
) -> CompiledChart {
    let (box_size_emu, world_affine) = placement;
    let total_w = box_size_emu.0.max(381_000);
    let total_h = box_size_emu.1.max(285_750);
    let wf = total_w as f64;
    let hf = total_h as f64;

    let need_text = query.projection.has(Projection::TEXT);
    let need_fill_stroke = query.projection.has(Projection::FILL_STROKE);

    let fallback_theme = ThemePalette::default();
    let fallback_cmap = BTreeMap::new();
    let (palette, dk1, lt1) = {
        let (tr, cm) = match text_ctx.as_deref() {
            Some(tc) => (
                tc.theme.unwrap_or(&fallback_theme),
                tc.color_map.unwrap_or(&fallback_cmap),
            ),
            None => (&fallback_theme, &fallback_cmap),
        };
        (
            resolve_accent_palette(tr, cm, model.style_id),
            tr.resolve_slot("dk1", cm).unwrap_or(RgbColor::BLACK),
            tr.resolve_slot("lt1", cm).unwrap_or(RgbColor::WHITE),
        )
    };

    let base_font_100pt: u32 = model
        .default_font_size_100pt
        .or_else(|| {
            let base_st = if model.style_id > 100 {
                model.style_id - 100
            } else {
                model.style_id
            };
            if base_st >= 17 {
                text_ctx
                    .as_deref()
                    .and_then(|tc| tc.default_text_style)
                    .and_then(|dts| {
                        if dts.levels[0].def_rpr.mask.has(RunPropMask::FONT_SIZE) {
                            Some(dts.levels[0].def_rpr.font_size_hundredths_pt)
                        } else {
                            None
                        }
                    })
            } else {
                Some(1000)
            }
        })
        .unwrap_or(1000)
        .clamp(700, 1800);
    let label_font_100pt: u32 = base_font_100pt.clamp(750, 1800);

    let mut prims: Vec<ChartPrimitive> = Vec::new();
    let mut series_total = 0usize;
    let mut points_compiled = 0usize;
    let mut points_pruned = 0usize;

    if need_fill_stroke {
        if let Some(ref bg) = model.chart_bg {
            emit_rect_primitive(&mut prims, arena, [0.0, 0.0, wf, hf], bg.clone(), None);
        }
        if let Some(st) = model.chart_border {
            let hw = if model.chart_bg.is_some() {
                (st.width.0 as f64) * 0.5
            } else {
                0.0
            };
            emit_rect_primitive(
                &mut prims,
                arena,
                [hw, hw, (wf - 2.0 * hw).max(1.0), (hf - 2.0 * hw).max(1.0)],
                FillStyle::None,
                Some(st),
            );
        }
    }

    let has_title =
        model.title.is_some() && !model.flags.has(pptx5_model::ChartFlags::AUTO_TITLE_DELETED);
    if has_title && need_text {
        if let Some(ref tm) = model.title {
            let th = (hf * 0.125).clamp(180_000.0, 440_000.0);
            emit_chart_label(
                &mut prims,
                &tm.text,
                [
                    (wf * 0.03) as i64,
                    (hf * 0.015) as i64,
                    (wf * 0.94) as i64,
                    th as i64,
                ],
                (tm.font_size_hundredths_pt, tm.bold, tm.color.unwrap_or(dk1)),
                (
                    TextAlign::Center,
                    TextAnchor::Middle,
                    TextVerticalMode::Horz,
                ),
                (text_ctx, arena, glyph_cse, explain),
            );
        }
    }

    let has_legend = model.flags.has(pptx5_model::ChartFlags::HAS_LEGEND);
    let first_kind = model.plots[0].kind;
    let is_pie = matches!(
        first_kind,
        PlotKind::Pie { .. } | PlotKind::Pie3D { .. } | PlotKind::OfPie { .. }
    );
    let is_surface = matches!(first_kind, PlotKind::Surface { .. });
    let is_radar = matches!(first_kind, PlotKind::Radar { .. });
    let is_treemap_or_funnel = matches!(
        first_kind,
        PlotKind::Treemap
            | PlotKind::Funnel
            | PlotKind::Sunburst
            | PlotKind::BoxWhisker
            | PlotKind::Histogram { .. }
    );
    let is_horiz_bar = matches!(
        first_kind,
        PlotKind::Bar {
            horizontal: true,
            ..
        } | PlotKind::Bar3D {
            horizontal: true,
            ..
        }
    );
    let has_data_table = model.flags.has(pptx5_model::ChartFlags::SHOW_DATA_TABLE)
        && !is_pie
        && !is_radar
        && !is_treemap_or_funnel;
    let sec_val_ax_right = if !is_pie && !is_radar && !is_treemap_or_funnel {
        model.axes.iter().find(|a| {
            a.flags.has(AxisFlags::IS_VALUE_AXIS)
                && !a.flags.has(AxisFlags::DELETED)
                && matches!(a.pos, AxisPos::Right)
        })
    } else {
        None
    };
    let has_right_val_axis = sec_val_ax_right.is_some();

    let y_axis_title = model
        .axes
        .iter()
        .find(|a| {
            a.flags.has(AxisFlags::IS_VALUE_AXIS)
                && !a.flags.has(AxisFlags::DELETED)
                && matches!(a.pos, AxisPos::Left)
        })
        .and_then(|a| a.title.clone());

    let mut right_axis_reserve_outer = 0.0f64;
    let (px0, py0, pw, ph) = if let Some(ml) = model.manual_plot_rect {
        (ml.x * wf, ml.y * hf, ml.w * wf, ml.h * hf)
    } else {
        let is_area_3d = model.plots.len() == 1 && matches!(first_kind, PlotKind::Area3D { .. });
        let is_area_2d = matches!(first_kind, PlotKind::Area { .. });
        let is_bubble = matches!(first_kind, PlotKind::Bubble { .. });
        let cat_ax_deleted = !is_pie
            && !is_radar
            && !is_treemap_or_funnel
            && !is_surface
            && model
                .axes
                .iter()
                .any(|a| !a.flags.has(AxisFlags::IS_VALUE_AXIS) && a.flags.has(AxisFlags::DELETED));
        let y_val_ax_left = model.axes.iter().find(|a| {
            a.flags.has(AxisFlags::IS_VALUE_AXIS)
                && !a.flags.has(AxisFlags::DELETED)
                && matches!(a.pos, AxisPos::Left)
        });
        let area_mid_cat = is_area_2d
            && !cat_ax_deleted
            && !y_val_ax_left.is_some_and(|a| a.flags.has(AxisFlags::CROSS_BETWEEN_BETWEEN));
        let em_emu = (label_font_100pt as f64) * 127.0;
        let sec_ax_id = sec_val_ax_right.map(|a| a.id);
        let right_axis_reserve = if let Some(sa) = sec_val_ax_right {
            let (smin, smax, s_pct_stacked, _) = compute_group_y_range(model, sec_ax_id, true);
            let s_pct = s_pct_stacked || sa.flags.has(AxisFlags::PERCENT_FORMAT);
            let est_sec_scale = if s_pct_stacked {
                NiceScale::linear(0.0, 100.0, 10.0)
            } else {
                compute_axis_scale(
                    Some(sa),
                    if smin.is_finite() { smin } else { 0.0 },
                    if smax.is_finite() { smax } else { 1.0 },
                    true,
                    false,
                )
            };
            let max_sec_tick_w = est_sec_scale
                .ticks()
                .iter()
                .map(|&tv| {
                    estimate_chart_text_width_emu(
                        &format_tick_with_numfmt(tv, sa.num_fmt.as_deref(), s_pct),
                        label_font_100pt,
                    )
                })
                .fold(0.52 * em_emu, f64::max);
            (0.45 * em_emu
                + max_sec_tick_w
                + wf * 0.02
                + if sa.title.is_some() { 340_000.0 } else { 0.0 })
            .clamp(220_000.0, (wf * 0.28).max(220_000.0))
        } else {
            0.0
        };
        right_axis_reserve_outer = right_axis_reserve;
        let cat_depth =
            if !is_pie && !is_radar && !is_treemap_or_funnel && !is_horiz_bar && !cat_ax_deleted {
                model
                    .plots
                    .first()
                    .and_then(|pg| pg.series.first())
                    .map(|s| category_depth(model.arena.categories_of(s.cat_slice)))
                    .unwrap_or(1)
            } else {
                1
            };
        let mut left = if is_pie || is_radar || is_treemap_or_funnel {
            wf * 0.025
        } else if is_horiz_bar {
            let max_cat_w = model
                .plots
                .first()
                .and_then(|pg| pg.series.first())
                .map(|s| {
                    model
                        .arena
                        .categories_of(s.cat_slice)
                        .iter()
                        .map(|c| {
                            estimate_chart_text_width_emu(
                                &display_category_label(c),
                                label_font_100pt,
                            )
                        })
                        .fold(0.0f64, f64::max)
                })
                .unwrap_or(4.0 * 0.50 * em_emu);
            if max_cat_w < 260_000.0 {
                (35_000.0 + 1.18 * em_emu + max_cat_w * 0.88)
                    .clamp(165_000.0, (wf * 0.25).max(165_000.0))
            } else {
                (35_000.0 + 1.42 * em_emu + max_cat_w * 0.84)
                    .clamp(165_000.0, (wf * 0.25).max(165_000.0))
            }
        } else {
            let (min_y_val, max_y_val, is_pct_stacked, _) =
                compute_group_y_range(model, sec_ax_id, false);
            let is_pct_fmt = is_pct_stacked
                || y_val_ax_left.is_some_and(|a| a.flags.has(AxisFlags::PERCENT_FORMAT));
            let est_scale = if is_pct_stacked {
                NiceScale::linear(0.0, 100.0, 10.0)
            } else {
                let lo = if min_y_val.is_finite() {
                    min_y_val
                } else {
                    0.0
                };
                let hi = if max_y_val.is_finite() {
                    max_y_val.max(1.0)
                } else {
                    1.0
                };
                compute_axis_scale(y_val_ax_left, lo, hi, true, false)
            };
            let max_tick_w = est_scale
                .ticks()
                .iter()
                .map(|&tv| {
                    let s = if is_pct_stacked {
                        format_tick_number(tv, true)
                    } else {
                        format_tick_with_numfmt(
                            tv,
                            y_val_ax_left.and_then(|a| a.num_fmt.as_deref()),
                            is_pct_fmt,
                        )
                    };
                    estimate_chart_text_width_emu(&s, label_font_100pt)
                })
                .fold(0.52 * em_emu, f64::max);
            let wide_cap = 138_000.0 + (wf - 7_200_000.0).max(0.0) * 0.022;
            let left_pad = (wf * 0.030).min(wide_cap) + 0.28 * em_emu;
            let mut y_margin = (left_pad + max_tick_w).clamp(228_000.0, (wf * 0.28).max(228_000.0));
            if area_mid_cat {
                let first_cat_w = model
                    .plots
                    .first()
                    .and_then(|pg| pg.series.first())
                    .and_then(|s| model.arena.categories_of(s.cat_slice).first())
                    .map(|c| {
                        estimate_chart_text_width_emu(&display_category_label(c), label_font_100pt)
                    })
                    .unwrap_or(0.0);
                if first_cat_w > 220_000.0 {
                    y_margin = y_margin.max(first_cat_w * 0.78);
                }
            }
            let area3d_extra = if is_area_3d {
                let unstacked_multi = matches!(
                    first_kind,
                    PlotKind::Area3D {
                        grouping: BarGrouping::Standard | BarGrouping::Clustered
                    }
                );
                if unstacked_multi {
                    wf * 0.018
                } else {
                    wf * 0.028
                }
            } else {
                0.0
            };
            y_margin
                + area3d_extra
                + if y_axis_title.is_some() {
                    375_000.0
                } else {
                    0.0
                }
        };
        let is_pie_2d = matches!(first_kind, PlotKind::Pie { .. });
        let pie_has_dlbls = is_pie_2d
            && model.plots[0].series.first().is_some_and(|s| {
                s.flags.has(SeriesFlags::SHOW_VAL)
                    || s.flags.has(SeriesFlags::SHOW_PERCENT)
                    || s.flags.has(SeriesFlags::SHOW_CAT_NAME)
                    || !s.point_explosions.is_empty()
            });
        let pie_cat_count = if is_pie_2d {
            model.plots[0]
                .series
                .first()
                .map(|s| {
                    model
                        .arena
                        .values_of(s.y_slice)
                        .len()
                        .max(model.arena.categories_of(s.cat_slice).len())
                })
                .unwrap_or(0)
        } else {
            0
        };
        let mut right = if has_right_val_axis {
            wf - right_axis_reserve
        } else if is_area_3d {
            wf * 0.960
        } else if is_bubble {
            wf * 0.958
        } else if area_mid_cat {
            let last_cat_w = model
                .plots
                .first()
                .and_then(|pg| pg.series.first())
                .and_then(|s| model.arena.categories_of(s.cat_slice).last())
                .map(|c| {
                    estimate_chart_text_width_emu(&display_category_label(c), label_font_100pt)
                })
                .unwrap_or(0.0);
            let r_pad = if last_cat_w > 220_000.0 {
                (wf * 0.025).max(last_cat_w * 0.78)
            } else {
                wf * 0.025
            };
            wf - r_pad
        } else if is_horiz_bar {
            wf * 0.970
        } else {
            wf * 0.979
        };
        let title_font_100pt = model
            .title
            .as_ref()
            .map(|t| t.font_size_hundredths_pt)
            .unwrap_or(1400);
        let title_em_emu = (title_font_100pt as f64) * 127.0;
        let bottom_legend_wraps = has_legend
            && !model.flags.has(pptx5_model::ChartFlags::LEGEND_OVERLAY)
            && model.legend_pos == LegendPos::Bottom
            && {
                let char_w = ((label_font_100pt as f64) * 78.0).max(72_000.0);
                let (cnt, sum_w) = if is_pie {
                    model
                        .plots
                        .first()
                        .and_then(|pg| pg.series.first())
                        .map(|s| {
                            let cats = model.arena.categories_of(s.cat_slice);
                            let n = model.arena.values_of(s.y_slice).len().max(cats.len());
                            let w: f64 = (0..n)
                                .map(|i| {
                                    let l = cats.get(i).map(|s| s.chars().count()).unwrap_or(1);
                                    95_000.0 + (l as f64) * char_w + 135_000.0
                                })
                                .sum();
                            (n, w)
                        })
                        .unwrap_or((0, 0.0))
                } else {
                    let mut n = 0usize;
                    let mut w = 0.0f64;
                    for pg in &model.plots {
                        for s in &pg.series {
                            n += 1;
                            w += 95_000.0 + (s.name.chars().count() as f64) * char_w + 135_000.0;
                        }
                    }
                    (n, w)
                };
                cnt >= 3 && sum_w > wf * 0.88
            };
        let mut top = if has_title {
            if is_horiz_bar {
                (380_000.0 + hf * 0.052).min(hf * 0.152)
            } else if is_pie_2d && !pie_has_dlbls && model.legend_pos != LegendPos::Bottom {
                (380_000.0 + hf * 0.058).min(hf * 0.158)
            } else if matches!(first_kind, PlotKind::Pie3D { .. }) {
                (hf * 0.135).max(title_em_emu * 2.47)
            } else {
                hf * 0.1695
            }
        } else if is_horiz_bar {
            hf * 0.021
        } else if is_area_3d {
            hf * 0.034
        } else if has_legend && (1150..=1400).contains(&label_font_100pt) && hf < 3_800_000.0 {
            hf * 0.042
        } else {
            (hf * 0.048).max((label_font_100pt as f64) * 90.0)
        };
        let mut bottom = if is_pie || is_radar || is_treemap_or_funnel || is_surface {
            if is_pie_2d && !pie_has_dlbls {
                hf * 0.955
            } else {
                hf * 0.95
            }
        } else if has_data_table {
            hf * 0.68
        } else if cat_ax_deleted {
            if is_area_3d {
                hf * 0.982
            } else {
                (hf * 0.96).min(hf - (label_font_100pt as f64) * 97.0)
            }
        } else {
            hf * 0.9006
        };

        let is_doughnut = matches!(
            first_kind,
            PlotKind::Pie {
                hole_size_pct,
                ..
            } if hole_size_pct > 0
        );
        if has_legend && !model.flags.has(pptx5_model::ChartFlags::LEGEND_OVERLAY) {
            match model.legend_pos {
                LegendPos::Bottom => {
                    if has_data_table {
                        bottom = hf * 0.62;
                    } else if is_pie_2d {
                        if pie_cat_count >= 6 || bottom_legend_wraps {
                            // Two-row bottom legend needs extra vertical clearance
                            bottom = hf * 0.805;
                        } else if pie_has_dlbls {
                            bottom = hf - 410_000.0f64.min(hf * 0.145);
                        } else if is_doughnut {
                            bottom = hf * 0.875;
                        } else {
                            bottom = hf * 0.855;
                        }
                    } else if matches!(first_kind, PlotKind::Pie3D { .. }) {
                        if bottom_legend_wraps {
                            bottom = hf
                                - ((label_font_100pt as f64) * 605.0)
                                    .clamp(620_000.0, (hf * 0.36).max(620_000.0));
                        } else {
                            bottom = hf * 0.900;
                        }
                    } else if is_pie || is_radar || is_treemap_or_funnel {
                        bottom = hf * 0.855;
                    } else {
                        if label_font_100pt >= 1150 && hf < 3_800_000.0 {
                            let reserve = if is_area_2d {
                                let extra_tick = if model
                                    .flags
                                    .has(pptx5_model::ChartFlags::CAT_AXIS_NO_MAJOR_TICK)
                                {
                                    0.0
                                } else {
                                    74_000.0
                                };
                                ((label_font_100pt as f64) * 535.0 + extra_tick).min(hf * 0.25)
                            } else {
                                ((label_font_100pt as f64) * 555.0).min(hf * 0.24)
                            };
                            bottom = hf - reserve;
                        } else {
                            bottom = hf - 608_000.0f64.min(hf * 0.184);
                        }
                        if has_title && !is_horiz_bar {
                            if title_font_100pt >= 2050 {
                                top = ((368_000.0 + hf * 0.058).min(hf * 0.1675))
                                    .max(title_em_emu * 2.57);
                            } else if hf >= 4_000_000.0 {
                                top = (hf * 0.1425).min(680_000.0);
                            } else if hf < 3_200_000.0 {
                                top = (368_000.0 + hf * 0.058).min(hf * 0.1688);
                            } else {
                                top = (368_000.0 + hf * 0.058).min(hf * 0.1675);
                            }
                        }
                    }
                }
                LegendPos::Top => {
                    top += hf * 0.10;
                }
                LegendPos::Right | LegendPos::TopRight => {
                    let max_leg_w = if is_pie {
                        model
                            .plots
                            .first()
                            .and_then(|pg| pg.series.first())
                            .map(|s| {
                                model
                                    .arena
                                    .categories_of(s.cat_slice)
                                    .iter()
                                    .map(|c| estimate_chart_text_width_emu(c, label_font_100pt))
                                    .fold(0.0f64, f64::max)
                            })
                            .unwrap_or(4.0 * 0.50 * em_emu)
                    } else {
                        model
                            .plots
                            .iter()
                            .flat_map(|pg| pg.series.iter())
                            .map(|s| estimate_chart_text_width_emu(&s.name, label_font_100pt))
                            .fold(0.0f64, f64::max)
                    };
                    let is_line_legend = model.plots.iter().any(|pg| {
                        matches!(
                            pg.kind,
                            PlotKind::Line { .. }
                                | PlotKind::Scatter {
                                    has_lines: true,
                                    ..
                                }
                        )
                    });
                    let sw_w = if is_line_legend {
                        1.20 * em_emu
                    } else {
                        0.62 * em_emu
                    };
                    let extra_x_tick = if is_horiz_bar {
                        if has_title {
                            45_000.0
                        } else {
                            64_000.0
                        }
                    } else {
                        0.0
                    };
                    let leg_zone_w = (sw_w + max_leg_w + 96_000.0 + 1.05 * em_emu + extra_x_tick)
                        .clamp(wf * 0.145, wf * 0.30)
                        + right_axis_reserve;
                    right = wf - leg_zone_w.min(wf * 0.45);
                }
                LegendPos::Left => {
                    left += wf * 0.19;
                }
            }
        }
        if cat_depth > 1 {
            let extra_h =
                ((cat_depth - 1) as f64) * ((label_font_100pt as f64) * 185.0).max(170_000.0);
            bottom = (bottom - extra_h).max(top + 150_000.0);
        }
        let pw_c = (right - left).max(150_000.0);
        let ph_c = (bottom - top).max(150_000.0);
        (left, top, pw_c, ph_c)
    };

    if need_fill_stroke && (model.plot_bg.is_some() || model.plot_border.is_some()) {
        emit_rect_primitive(
            &mut prims,
            arena,
            [px0, py0, pw, ph],
            model.plot_bg.clone().unwrap_or(FillStyle::None),
            model.plot_border,
        );
    }

    let mut legend_entries: Vec<LegendEntry> = Vec::new();
    for pg in &model.plots {
        for (si, ser) in pg.series.iter().enumerate() {
            let g_idx = series_total + si;
            if is_pie || (pg.vary_colors && pg.series.len() == 1) {
                let cats = model.arena.categories_of(ser.cat_slice);
                let yv = model.arena.values_of(ser.y_slice);
                let cnt = yv.len().max(cats.len());
                for pi in 0..cnt {
                    let lbl = cats
                        .get(pi)
                        .filter(|s| !s.is_empty())
                        .map(|s| display_category_label(s).into_owned())
                        .unwrap_or_else(|| format!("{}", pi + 1));
                    let clr = ser
                        .point_fills
                        .iter()
                        .find(|&&(idx, _)| idx as usize == pi)
                        .and_then(|(_, f)| match f {
                            FillStyle::Solid { color, .. } => Some(*color),
                            FillStyle::Gradient { stops, .. } if !stops.is_empty() => {
                                let first = stops[0].color;
                                let last = stops[stops.len() - 1].color;
                                Some(RgbColor {
                                    r: (((first.r as u16) + (last.r as u16)) / 2) as u8,
                                    g: (((first.g as u16) + (last.g as u16)) / 2) as u8,
                                    b: (((first.b as u16) + (last.b as u16)) / 2) as u8,
                                })
                            }
                            _ => None,
                        })
                        .unwrap_or(palette[pi % 6]);
                    legend_entries.push(LegendEntry {
                        label: lbl,
                        color: clr,
                        is_line: false,
                        marker_only: false,
                        marker: MarkerSymbol::None,
                        auto_idx: pi,
                        is_trendline: false,
                    });
                }
            } else if matches!(pg.kind, PlotKind::Stock) {
                if pg.series.len() >= 3 && si + 1 == pg.series.len() {
                    legend_entries.push(LegendEntry {
                        label: ser.name.clone(),
                        color: RgbColor::BLACK,
                        is_line: true,
                        marker_only: false,
                        marker: MarkerSymbol::None,
                        auto_idx: g_idx,
                        is_trendline: false,
                    });
                }
            } else {
                let clr = series_primary_color(ser, &palette, g_idx);
                let is_line_kind = matches!(
                    pg.kind,
                    PlotKind::Line { .. }
                        | PlotKind::Scatter {
                            has_lines: true,
                            ..
                        }
                        | PlotKind::Radar { filled: false, .. }
                ) && !ser.flags.has(SeriesFlags::EXPLICIT_NO_LINE);
                let is_bubble_kind = matches!(pg.kind, PlotKind::Bubble { .. });
                let is_scatter_kind = matches!(pg.kind, PlotKind::Scatter { .. });
                let is_scatter_mk = is_scatter_kind && !is_line_kind;
                let mk_sym = if is_bubble_kind {
                    MarkerSymbol::Circle
                } else if (is_scatter_mk && ser.marker.symbol == MarkerSymbol::None)
                    || (is_scatter_kind && ser.marker.symbol == MarkerSymbol::Auto)
                {
                    MarkerSymbol::Diamond
                } else {
                    ser.marker.symbol
                };
                let legend_clr = if is_scatter_mk {
                    if let Some(FillStyle::Solid { color, .. }) = ser.marker.fill {
                        color
                    } else if ser.flags.has(SeriesFlags::EXPLICIT_NO_LINE) && ser.fill.is_none() {
                        clr.apply_tint(50_000)
                    } else {
                        clr
                    }
                } else if let Some(FillStyle::Solid { color, .. }) = ser.marker.fill {
                    if is_line_kind && ser.stroke.is_none() && ser.fill.is_none() {
                        color
                    } else {
                        clr
                    }
                } else {
                    clr
                };
                legend_entries.push(LegendEntry {
                    label: ser.name.clone(),
                    color: legend_clr,
                    is_line: is_line_kind,
                    marker_only: is_bubble_kind || is_scatter_mk,
                    marker: mk_sym,
                    auto_idx: g_idx,
                    is_trendline: false,
                });
                if ser.flags.has(SeriesFlags::HAS_LINEAR_TRENDLINE) {
                    let tl_clr = ser
                        .trendline_stroke
                        .map(|s| s.color)
                        .unwrap_or(RgbColor::BLACK);
                    legend_entries.push(LegendEntry {
                        label: ser
                            .trendline_name
                            .clone()
                            .unwrap_or_else(|| format!("Linear ({})", ser.name)),
                        color: tl_clr,
                        is_line: true,
                        marker_only: false,
                        marker: MarkerSymbol::None,
                        auto_idx: g_idx,
                        is_trendline: true,
                    });
                }
            }
        }
        series_total += pg.series.len();
    }

    if let PlotKind::Pie3D { first_slice_deg } = first_kind {
        crate::chart_3d::render_pie_3d(
            model,
            &model.plots[0],
            model.view3d.unwrap_or_default(),
            first_slice_deg,
            px0,
            py0,
            pw,
            ph,
            &palette,
            dk1,
            lt1,
            need_fill_stroke,
            need_text,
            text_ctx,
            arena,
            glyph_cse,
            &mut prims,
            &mut points_compiled,
            explain,
        );
    } else if let PlotKind::OfPie {
        sub_kind,
        split_type,
        split_pos,
        second_pie_scale_pct,
    } = first_kind
    {
        crate::chart_3d::render_of_pie_chart(
            model,
            &model.plots[0],
            sub_kind,
            split_type,
            split_pos,
            second_pie_scale_pct,
            px0,
            py0,
            pw,
            ph,
            &palette,
            dk1,
            lt1,
            need_fill_stroke,
            need_text,
            text_ctx,
            arena,
            glyph_cse,
            &mut prims,
            &mut points_compiled,
            explain,
        );
    } else if let PlotKind::Surface { wireframe } = first_kind {
        crate::chart_3d::render_surface_3d_chart(
            model,
            &model.plots[0],
            model.view3d.unwrap_or_default(),
            wireframe,
            px0,
            py0,
            pw,
            ph,
            &palette,
            need_fill_stroke,
            arena,
            &mut prims,
            &mut points_compiled,
        );
    } else if is_pie {
        render_pie_or_doughnut(
            model,
            &model.plots[0],
            [px0, py0, pw, ph],
            [wf, hf],
            (&palette, dk1, lt1),
            (need_fill_stroke, need_text),
            (
                text_ctx,
                arena,
                glyph_cse,
                &mut prims,
                &mut points_compiled,
                explain,
            ),
        );
    } else if matches!(first_kind, PlotKind::Sunburst) {
        render_sunburst_chart(
            model,
            &model.plots[0],
            px0,
            py0,
            pw,
            ph,
            &palette,
            dk1,
            lt1,
            need_fill_stroke,
            need_text,
            text_ctx,
            arena,
            glyph_cse,
            &mut prims,
            &mut points_compiled,
            explain,
        );
    } else if matches!(first_kind, PlotKind::BoxWhisker) {
        render_box_whisker_chart(
            model,
            &model.plots[0],
            px0,
            py0,
            pw,
            ph,
            label_font_100pt,
            &palette,
            dk1,
            need_fill_stroke,
            need_text,
            text_ctx,
            arena,
            glyph_cse,
            &mut prims,
            &mut points_compiled,
            explain,
        );
    } else if let PlotKind::Histogram { bin_count } = first_kind {
        render_histogram_chart(
            model,
            &model.plots[0],
            bin_count,
            px0,
            py0,
            pw,
            ph,
            label_font_100pt,
            &palette,
            dk1,
            need_fill_stroke,
            need_text,
            text_ctx,
            arena,
            glyph_cse,
            &mut prims,
            &mut points_compiled,
            explain,
        );
    } else if is_treemap_or_funnel {
        render_treemap_or_funnel(
            model,
            &model.plots[0],
            px0,
            py0,
            pw,
            ph,
            &palette,
            dk1,
            lt1,
            need_fill_stroke,
            need_text,
            text_ctx,
            arena,
            glyph_cse,
            &mut prims,
            &mut points_compiled,
            explain,
        );
    } else if is_radar {
        render_radar_plot(
            model,
            &model.plots[0],
            px0,
            py0,
            pw,
            ph,
            &palette,
            dk1,
            need_fill_stroke,
            need_text,
            text_ctx,
            arena,
            glyph_cse,
            &mut prims,
            &mut points_compiled,
            explain,
        );
    } else {
        let axis_label_color = if model.flags.has(pptx5_model::ChartFlags::MUTED_LABEL_TEXT) {
            RgbColor {
                r: 89,
                g: 89,
                b: 89,
            }
        } else {
            dk1
        };
        render_cartesian_plots(
            model,
            [px0, py0, pw, ph],
            [wf, hf],
            (
                label_font_100pt,
                y_axis_title.as_deref(),
                &palette,
                axis_label_color,
            ),
            (world_affine, query, need_fill_stroke, need_text),
            (
                text_ctx,
                arena,
                glyph_cse,
                &mut prims,
                &mut points_compiled,
                &mut points_pruned,
                explain,
            ),
        );
    }

    if has_data_table {
        let dt_top = py0 + ph + 38_100.0;
        let dt_bottom = if has_legend
            && !model.flags.has(pptx5_model::ChartFlags::LEGEND_OVERLAY)
            && model.legend_pos == LegendPos::Bottom
        {
            hf * 0.84
        } else {
            hf * 0.94
        };
        crate::chart_analytics::render_chart_data_table(
            model,
            px0,
            dt_top,
            pw,
            (dt_bottom - dt_top).max(152_400.0),
            label_font_100pt,
            &palette,
            dk1,
            need_fill_stroke,
            need_text,
            text_ctx,
            arena,
            glyph_cse,
            &mut prims,
            explain,
        );
    }

    if has_legend && !legend_entries.is_empty() {
        let leg_color = if model.flags.has(pptx5_model::ChartFlags::LEGEND_LIGHT_TEXT) {
            RgbColor {
                r: ((lt1.r as u32) * 85 / 100) as u8,
                g: ((lt1.g as u32) * 85 / 100) as u8,
                b: ((lt1.b as u32) * 85 / 100) as u8,
            }
        } else if model.flags.has(pptx5_model::ChartFlags::MUTED_LABEL_TEXT) {
            RgbColor {
                r: 89,
                g: 89,
                b: 89,
            }
        } else {
            dk1
        };
        let is_rtl = model.flags.has(pptx5_model::ChartFlags::RTL_CHART);
        let is_pie_2d_leg = matches!(first_kind, PlotKind::Pie { .. });
        let is_right_pie_no_dlbl = is_pie_2d_leg
            && !model.plots[0].series.first().is_some_and(|s| {
                s.flags.has(SeriesFlags::SHOW_VAL)
                    || s.flags.has(SeriesFlags::SHOW_PERCENT)
                    || s.flags.has(SeriesFlags::SHOW_CAT_NAME)
                    || !s.point_explosions.is_empty()
            });
        let leg_right_anchor = if is_right_pie_no_dlbl {
            px0 + pw - 105_000.0
        } else if is_pie_2d_leg {
            px0 + pw - 140_000.0
        } else {
            px0 + pw + right_axis_reserve_outer
        };
        render_chart_legend(
            &legend_entries,
            model.legend_pos,
            label_font_100pt,
            wf,
            hf,
            leg_right_anchor,
            has_title,
            is_horiz_bar,
            is_rtl,
            leg_color,
            need_fill_stroke,
            need_text,
            text_ctx,
            arena,
            glyph_cse,
            &mut prims,
            explain,
        );
    }

    explain.chart_points_compiled += points_compiled;
    explain.chart_points_pruned_by_viewport += points_pruned;

    CompiledChart {
        total_w_emu: total_w,
        total_h_emu: total_h,
        primitives: prims,
        series_count: series_total,
        points_compiled,
        points_pruned_by_viewport: points_pruned,
    }
}
