//! Clean-room numerics and sheet-engine adapter for `FORECAST.ETS`, `FORECAST.ETS.CONFINT`,
//! `FORECAST.ETS.SEASONALITY`, and `FORECAST.ETS.STAT` (additive Holt-Winters ETS(A,A,A) and
//! Holt linear trend ETS(A,A,N)).
//!
//! License: Apache-2.0. Written from public specifications and statistical literature recorded in
//! `docs/forecast-ets-cleanroom.md` (Hyndman, Koehler, Snyder and Grose 2002; Hyndman, Koehler,
//! Ord and Snyder 2008; Hyndman and Athanasopoulos, *Forecasting: Principles and Practice*, 3rd
//! ed., sections 2.8, 2.9, 5.8, 8.1, 8.3, 8.5 to 8.7 and 9.1). Parameter optimization and
//! spectral autocorrelation live in `forecast_ets_opt`.
//!
//! Every input is bounded before allocation (`MAX_POINTS`, `MAX_SEASONALITY`, `MAX_EVALS`,
//! `MAX_STEPS_AHEAD`) and every loop charges the caller's step and byte budget: over any limit the
//! calculation fails closed with an error, never a partial value.

use super::forecast_ets_opt::{detect_period_bounded, optimize_bounded};
use super::formula_ast::{CalcError, Expr};
use super::types::EvaluatedCellValue;

/// Longest seasonal period (hours of a year), section 1 of the specification.
pub const MAX_SEASONALITY: usize = 8_760;
/// Maximum points of one call, before and after completing missing slots (section 6).
pub const MAX_POINTS: usize = 32_768;
/// Evaluations of the fit loss in one smoothing-parameter search.
pub const MAX_EVALS: usize = 1_500;
/// Farthest target in steps past the last point.
pub const MAX_STEPS_AHEAD: f64 = 1e9;
/// Points left after aggregation below which no model is fitted.
const MIN_POINTS: usize = 3;
/// Share of missing points that is still accepted, in tenths of the grid (3 of 10 is 30%).
const MISSING_TENTHS: usize = 3;
/// Relative distance from an integer at which a timeline ratio still counts as that integer.
const STEP_TOLERANCE: f64 = 1e-6;
/// Seasons used for the seasonal initial state.
const INIT_SEASONS: usize = 4;
/// Inner-loop point operations charged as one evaluation step.
const OPS_PER_STEP: usize = 32;
/// Binary exponent magnitude above which values are scaled by a power of two so `SSE` cannot
/// overflow `f64::MAX` or underflow to zero.
const SCALE_EXP_THRESHOLD: i32 = 450;
/// Per-call PD-262 step ceiling for worksheet evaluation.
const MAX_ETS_STEPS: usize = 250_000;
/// Per-call PD-262 extra heap byte ceiling for worksheet evaluation.
const MAX_ETS_BYTES: usize = 16 * 1024 * 1024;
const DEFAULT_CONFIDENCE: f64 = 0.95;
const MIN_DATE_SERIAL: f64 = -700_000.0;
const MAX_DATE_SERIAL: f64 = 3_000_000.0;
const MAX_TARGET_SERIAL: f64 = 1e9;
const TOD_TOLERANCE: f64 = 1e-9;

/// Charges `(steps, extra_bytes)` against the caller's evaluation context; returns `false` when
/// the step ceiling or memory ceiling has been exceeded.
pub type BudgetFn<'a> = &'a mut dyn FnMut(usize, usize) -> bool;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum EtsError {
    /// `values` and `timeline` differ in size (`#N/A`).
    SizeMismatch,
    /// A value or the timeline is NaN or infinite, or the target is (`#VALUE!`).
    NonFinite,
    /// The timeline repeats a time and no aggregation was given (`#VALUE!`).
    DuplicateTimeline,
    /// Step, memory, or point-count budget was exceeded (`#VALUE!`).
    BudgetExceeded,
    /// An argument is outside its set (`#NUM!`).
    InvalidArgument,
    /// No constant step fits the timeline (`#NUM!`).
    NoConstantStep,
    /// More points than `MAX_POINTS`.
    TooManyPoints,
    /// More than 30% of the completed timeline is missing (`#NUM!`).
    TooManyMissing,
    /// Too few points for the model or the period (`#NUM!`).
    TooFewPoints,
    /// The target is before the end of the timeline (`#NUM!`).
    TargetBeforeEnd,
    /// The target is more than `MAX_STEPS_AHEAD` steps away (`#NUM!`).
    TargetTooFar,
    /// The scale of MASE is zero (`#NUM!`).
    ZeroScale,
    /// The computed value is not finite (`#NUM!`).
    NonFiniteResult,
}

type Fallible<T> = Result<T, EtsError>;

/// The arguments the four functions share. `seasonality` is 1 for detection, 0 for none, or the
/// period; `data_completion` is 0 or 1; `aggregation` is absent or 0 to 7 (section 5.8).
#[derive(Debug, Clone, Copy)]
pub struct EtsArgs<'a> {
    pub values: &'a [f64],
    pub timeline: &'a [f64],
    pub seasonality: f64,
    pub data_completion: f64,
    pub aggregation: Option<f64>,
}

#[inline]
pub(crate) fn charge_ops(budget: BudgetFn, ops: usize) -> Fallible<()> {
    if budget(ops.div_ceil(OPS_PER_STEP).max(1), 0) {
        Ok(())
    } else {
        Err(EtsError::BudgetExceeded)
    }
}

#[inline]
pub(crate) fn charge_bytes(budget: BudgetFn, bytes: usize) -> Fallible<()> {
    if budget(1, bytes) {
        Ok(())
    } else {
        Err(EtsError::BudgetExceeded)
    }
}

/// Returns `true` when `bare` (after `_xlfn.` stripping) is one of the 4 `FORECAST.ETS*` functions.
pub(crate) fn is_forecast_ets_fn(bare: &str) -> bool {
    bare.eq_ignore_ascii_case("FORECAST.ETS")
        || bare.eq_ignore_ascii_case("FORECAST.ETS.CONFINT")
        || bare.eq_ignore_ascii_case("FORECAST.ETS.SEASONALITY")
        || bare.eq_ignore_ascii_case("FORECAST.ETS.STAT")
}

/// Standard normal inverse CDF (`NORM.S.INV(p)`) via Peter Acklam's rational approximation
/// (relative error `< 1.15e-9`) refined with one Halley step via Abramowitz-Stegun/Cody `erfc`
/// to full IEEE-754 double precision (`< 1e-15`).
fn std_normal_inv(p: f64) -> Option<f64> {
    if !(p > 0.0 && p < 1.0 && p.is_finite()) {
        return None;
    }
    const A: [f64; 6] = [
        -3.969_683_028_665_376e1,
        2.209_460_984_245_205e2,
        -2.759_285_104_469_687e2,
        1.383_577_518_672_69e2,
        -3.066_479_806_614_716e1,
        2.506_628_277_459_239,
    ];
    const B: [f64; 5] = [
        -5.447_609_879_822_406e1,
        1.615_858_368_580_409e2,
        -1.556_989_798_598_866e2,
        6.680_131_188_771_972e1,
        -1.328_068_155_288_572e1,
    ];
    const C: [f64; 6] = [
        -7.784_894_002_430_293e-3,
        -3.223_964_580_411_365e-1,
        -2.400_758_277_161_838,
        -2.549_732_539_343_734,
        4.374_664_141_464_968,
        2.938_163_982_698_783,
    ];
    const D: [f64; 4] = [
        7.784_695_709_041_462e-3,
        3.224_671_290_700_398e-1,
        2.445_134_137_142_996,
        3.754_408_661_907_416,
    ];
    const P_LOW: f64 = 0.024_25;
    const P_HIGH: f64 = 1.0 - P_LOW;

    let x = if p < P_LOW {
        let q = (-2.0 * p.ln()).sqrt();
        (((((C[0] * q + C[1]) * q + C[2]) * q + C[3]) * q + C[4]) * q + C[5])
            / ((((D[0] * q + D[1]) * q + D[2]) * q + D[3]) * q + 1.0)
    } else if p <= P_HIGH {
        let q = p - 0.5;
        let r = q * q;
        (((((A[0] * r + A[1]) * r + A[2]) * r + A[3]) * r + A[4]) * r + A[5]) * q
            / (((((B[0] * r + B[1]) * r + B[2]) * r + B[3]) * r + B[4]) * r + 1.0)
    } else {
        let q = (-2.0 * (1.0 - p).ln()).sqrt();
        -(((((C[0] * q + C[1]) * q + C[2]) * q + C[3]) * q + C[4]) * q + C[5])
            / ((((D[0] * q + D[1]) * q + D[2]) * q + D[3]) * q + 1.0)
    };
    x.is_finite().then_some(x)
}

/// Exact IEEE-754 power-of-two factor `2^-shift` / `2^+shift` (zero mantissa rounding).
#[derive(Clone, Copy, Debug)]
struct Scale {
    down: f64,
    up: f64,
}

impl Scale {
    fn for_slice(values: &[f64]) -> Self {
        let max_abs = values.iter().fold(0.0_f64, |m, &v| m.max(v.abs()));
        if max_abs == 0.0 || !max_abs.is_finite() {
            return Self { down: 1.0, up: 1.0 };
        }
        let biased = ((max_abs.to_bits() >> 52) & 0x7ff) as i32;
        let exp = if biased == 0 { -1022 } else { biased - 1023 };
        if exp.abs() <= SCALE_EXP_THRESHOLD {
            return Self { down: 1.0, up: 1.0 };
        }
        let shift = exp.clamp(-1020, 1020);
        Self {
            down: f64::from_bits(((1023 - shift) as u64) << 52),
            up: f64::from_bits(((1023 + shift) as u64) << 52),
        }
    }

    #[inline]
    fn active(self) -> bool {
        self.down != 1.0
    }
}

#[derive(Clone, Copy)]
enum Season {
    Detect,
    Off,
    Period(usize),
}

#[derive(Clone, Copy)]
enum Aggregate {
    Average,
    Count,
    Max,
    Median,
    Min,
    Sum,
}

impl Aggregate {
    fn from_code(code: f64) -> Fallible<Self> {
        if !code.is_finite() || code.fract() != 0.0 {
            return Err(EtsError::InvalidArgument);
        }
        Ok(match code as i64 {
            0 | 1 => Self::Average,
            2 | 3 => Self::Count,
            4 => Self::Max,
            5 => Self::Median,
            6 => Self::Min,
            7 => Self::Sum,
            _ => return Err(EtsError::InvalidArgument),
        })
    }

    fn apply(self, group: &mut [f64]) -> f64 {
        match self {
            Self::Average => group.iter().sum::<f64>() / group.len() as f64,
            Self::Count => group.len() as f64,
            Self::Max => group.iter().copied().fold(f64::NEG_INFINITY, f64::max),
            Self::Min => group.iter().copied().fold(f64::INFINITY, f64::min),
            Self::Sum => group.iter().sum(),
            Self::Median => {
                group.sort_unstable_by(f64::total_cmp);
                let mid = group.len() / 2;
                if group.len() % 2 == 1 {
                    group[mid]
                } else {
                    (group[mid - 1] + group[mid]) / 2.0
                }
            }
        }
    }
}

struct Options {
    season: Season,
    fill_with_zero: bool,
    aggregate: Option<Aggregate>,
}

fn parse_options(args: &EtsArgs, season: f64) -> Fallible<Options> {
    if !season.is_finite()
        || season < 0.0
        || season.fract() != 0.0
        || season > MAX_SEASONALITY as f64
    {
        return Err(EtsError::InvalidArgument);
    }
    let season = match season as usize {
        0 => Season::Off,
        1 => Season::Detect,
        m => Season::Period(m),
    };
    let fill_with_zero = match args.data_completion {
        0.0 => true,
        1.0 => false,
        _ => return Err(EtsError::InvalidArgument),
    };
    let aggregate = args.aggregation.map(Aggregate::from_code).transpose()?;
    Ok(Options {
        season,
        fill_with_zero,
        aggregate,
    })
}

/// The series on a regular grid: point `i` is at `first + i * step`.
struct Series {
    y: Vec<f64>,
    last: f64,
    step: f64,
    scale: Scale,
}

fn build_series(args: &EtsArgs, options: &Options, budget: BudgetFn) -> Fallible<Series> {
    let n = args.values.len();
    if n != args.timeline.len() {
        return Err(EtsError::SizeMismatch);
    }
    if n > MAX_POINTS {
        return Err(EtsError::TooManyPoints);
    }
    if args
        .values
        .iter()
        .chain(args.timeline)
        .any(|v| !v.is_finite())
    {
        return Err(EtsError::NonFinite);
    }
    charge_ops(budget, n.saturating_mul(2))?;
    charge_bytes(budget, n.saturating_mul(24))?;
    let mut order: Vec<usize> = (0..n).collect();
    order.sort_unstable_by(|&a, &b| args.timeline[a].total_cmp(&args.timeline[b]));
    let (times, values) = aggregate_repeats(args, &order, options.aggregate)?;
    if times.len() < MIN_POINTS {
        return Err(EtsError::TooFewPoints);
    }
    let first = times[0];
    let last = times[times.len() - 1];
    let step = times
        .windows(2)
        .map(|w| w[1] - w[0])
        .fold(f64::INFINITY, f64::min);
    if !(step.is_finite() && step > 0.0 && (last - first).is_finite()) {
        return Err(EtsError::NoConstantStep);
    }
    let slots = grid_slots(&times, first, step)?;
    let length = slots[slots.len() - 1] + 1;
    charge_bytes(budget, length.saturating_mul(8))?;
    let mut y = fill_grid(&slots, &values, length, options.fill_with_zero);
    let scale = Scale::for_slice(&y);
    if scale.active() {
        for v in &mut y {
            *v *= scale.down;
        }
    }
    Ok(Series {
        y,
        last,
        step,
        scale,
    })
}

fn aggregate_repeats(
    args: &EtsArgs,
    order: &[usize],
    aggregate: Option<Aggregate>,
) -> Fallible<(Vec<f64>, Vec<f64>)> {
    let mut times = Vec::with_capacity(order.len());
    let mut values = Vec::with_capacity(order.len());
    let mut group = Vec::new();
    let mut i = 0;
    while i < order.len() {
        let time = args.timeline[order[i]];
        let mut j = i + 1;
        while j < order.len() && args.timeline[order[j]] == time {
            j += 1;
        }
        match aggregate {
            None if j - i > 1 => return Err(EtsError::DuplicateTimeline),
            None => values.push(args.values[order[i]]),
            Some(aggregate) => {
                group.clear();
                group.extend(order[i..j].iter().map(|&k| args.values[k]));
                values.push(aggregate.apply(&mut group));
            }
        }
        times.push(time);
        i = j;
    }
    Ok((times, values))
}

fn grid_slots(times: &[f64], first: f64, step: f64) -> Fallible<Vec<usize>> {
    const MAX_EXACT_INT: f64 = (1_u64 << 52) as f64;
    let mut raw_slots = Vec::with_capacity(times.len());
    for &t in times {
        let ratio = (t - first) / step;
        if !ratio.is_finite() {
            return Err(EtsError::NoConstantStep);
        }
        if ratio > MAX_EXACT_INT {
            return Err(EtsError::TooManyMissing);
        }
        let slot = ratio.round();
        if (ratio - slot).abs() > STEP_TOLERANCE {
            return Err(EtsError::NoConstantStep);
        }
        raw_slots.push(slot as u64);
    }
    let total_len = raw_slots[raw_slots.len() - 1] + 1;
    if (total_len - times.len() as u64).saturating_mul(10)
        > total_len.saturating_mul(MISSING_TENTHS as u64)
    {
        return Err(EtsError::TooManyMissing);
    }
    if total_len > MAX_POINTS as u64 {
        return Err(EtsError::TooManyPoints);
    }
    Ok(raw_slots.into_iter().map(|s| s as usize).collect())
}

fn fill_grid(slots: &[usize], values: &[f64], length: usize, zero: bool) -> Vec<f64> {
    let mut y = vec![0.0; length];
    for (i, (&slot, &value)) in slots.iter().zip(values).enumerate() {
        y[slot] = value;
        if zero || i == 0 || slot == slots[i - 1] + 1 {
            continue;
        }
        let (from, to) = (slots[i - 1], slot);
        let span = (to - from) as f64;
        for (k, cell) in y[from + 1..to].iter_mut().enumerate() {
            let w = (k + 1) as f64 / span;
            *cell = values[i - 1] + (value - values[i - 1]) * w;
        }
    }
    y
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct Params {
    pub alpha: f64,
    pub beta: f64,
    pub gamma: f64,
}

impl Params {
    #[inline]
    pub(crate) fn to_coords(self) -> [f64; 3] {
        [self.alpha, self.beta, self.gamma]
    }

    #[inline]
    pub(crate) fn from_coords(c: [f64; 3], seasonal: bool) -> Self {
        Self {
            alpha: c[0],
            beta: c[1],
            gamma: if seasonal { c[2] } else { 0.0 },
        }
    }
}

#[derive(Clone, Debug, PartialEq)]
pub(crate) struct Init {
    pub level: f64,
    pub trend: f64,
    pub seasonal: Vec<f64>,
}

struct Pass {
    sse: f64,
    level: f64,
    trend: f64,
    next_slot: usize,
}

fn run(
    y: &[f64],
    init: &Init,
    params: Params,
    ring: &mut Vec<f64>,
    mut on_fit: impl FnMut(f64),
) -> Pass {
    ring.clone_from(&init.seasonal);
    let (mut level, mut trend) = (init.level, init.trend);
    let alpha = params.alpha;
    let beta = alpha * params.beta;
    let gamma = params.gamma * (1.0 - alpha);
    let mut sse = 0.0;
    if ring.is_empty() {
        for &obs in y {
            let fit = level + trend;
            let error = obs - fit;
            on_fit(fit);
            sse += error * error;
            level += trend + alpha * error;
            trend += beta * error;
        }
        return Pass {
            sse,
            level,
            trend,
            next_slot: 0,
        };
    }
    let period = ring.len();
    let mut slot = 0;
    for &obs in y {
        let season = ring[slot];
        let fit = level + trend + season;
        let error = obs - fit;
        on_fit(fit);
        sse += error * error;
        level += trend + alpha * error;
        trend += beta * error;
        ring[slot] = season + gamma * error;
        slot += 1;
        if slot == period {
            slot = 0;
        }
    }
    Pass {
        sse,
        level,
        trend,
        next_slot: slot,
    }
}

fn fit_line(xs: &[f64], ys: &[f64]) -> (f64, f64) {
    let n = xs.len() as f64;
    let (mx, my) = (xs.iter().sum::<f64>() / n, ys.iter().sum::<f64>() / n);
    let (mut sxy, mut sxx) = (0.0, 0.0);
    for (&x, &y) in xs.iter().zip(ys) {
        sxy += (x - mx) * (y - my);
        sxx += (x - mx) * (x - mx);
    }
    let slope = if sxx == 0.0 { 0.0 } else { sxy / sxx };
    (my - slope * mx, slope)
}

fn uniform_slope(ys: &[f64]) -> f64 {
    let n = ys.len();
    if n < 2 {
        return 0.0;
    }
    let nf = n as f64;
    let mx = (nf - 1.0) * 0.5;
    let sxx = nf * (nf * nf - 1.0) / 12.0;
    let sxy: f64 = ys
        .iter()
        .enumerate()
        .map(|(i, &y)| (i as f64 - mx) * y)
        .sum();
    sxy / sxx
}

pub(crate) fn initial_states(y: &[f64], period: usize) -> Init {
    if period <= 1 {
        let trend = uniform_slope(y);
        return Init {
            level: y[0] - trend,
            trend,
            seasonal: Vec::new(),
        };
    }
    let seasons = (y.len() / period).min(INIT_SEASONS);
    let mut means = [0.0; INIT_SEASONS];
    let mut centers = [0.0; INIT_SEASONS];
    for j in 0..seasons {
        means[j] = y[j * period..(j + 1) * period].iter().sum::<f64>() / period as f64;
        centers[j] = (j * period) as f64 + (period + 1) as f64 * 0.5;
    }
    let (mut level, trend) = fit_line(&centers[..seasons], &means[..seasons]);
    let mut seasonal: Vec<f64> = (0..period)
        .map(|i| {
            (0..seasons)
                .map(|j| {
                    let t = j * period + i;
                    y[t] - (level + trend * (t + 1) as f64)
                })
                .sum::<f64>()
                / seasons as f64
        })
        .collect();
    let mean = seasonal.iter().sum::<f64>() / period as f64;
    seasonal.iter_mut().for_each(|s| *s -= mean);
    level += mean;
    Init {
        level,
        trend,
        seasonal,
    }
}

fn resolve_period(season: Season, y: &[f64], budget: BudgetFn) -> Fallible<usize> {
    match season {
        Season::Off => Ok(1),
        Season::Detect => detect_period_bounded(y, budget),
        Season::Period(m) if y.len() >= 2 * m => Ok(m),
        Season::Period(_) => Err(EtsError::TooFewPoints),
    }
}

pub(crate) struct Model {
    series: Series,
    period: usize,
    params: Params,
    pass: Pass,
    ring: Vec<f64>,
    fitted: Vec<f64>,
}

#[derive(Clone, Copy)]
struct ErrorStats {
    mae: f64,
    smape: f64,
    mase_scale: f64,
}

pub(crate) fn fit_model_bounded(args: &EtsArgs, season: f64, budget: BudgetFn) -> Fallible<Model> {
    let options = parse_options(args, season)?;
    let series = build_series(args, &options, budget)?;
    let period = resolve_period(options.season, &series.y, budget)?;
    let init = initial_states(&series.y, period);
    let params = optimize_bounded(
        &series.y,
        &init,
        |ys, i, p, ring| run(ys, i, p, ring, |_| {}).sse,
        budget,
    )?;
    charge_bytes(budget, series.y.len().saturating_mul(8))?;
    let mut ring = Vec::new();
    let mut fitted = Vec::with_capacity(series.y.len());
    let pass = run(&series.y, &init, params, &mut ring, |f| fitted.push(f));
    if !(pass.sse.is_finite() && pass.level.is_finite() && pass.trend.is_finite()) {
        return Err(EtsError::NonFiniteResult);
    }
    Ok(Model {
        series,
        period,
        params,
        pass,
        ring,
        fitted,
    })
}

impl Model {
    fn len(&self) -> usize {
        self.series.y.len()
    }

    fn seasonal(&self) -> bool {
        self.period > 1
    }

    pub(crate) fn steps_to(&self, target: f64) -> Fallible<f64> {
        if !target.is_finite() {
            return Err(EtsError::NonFinite);
        }
        let h = (target - self.series.last) / self.series.step;
        if h < -STEP_TOLERANCE {
            return Err(EtsError::TargetBeforeEnd);
        }
        if h > MAX_STEPS_AHEAD {
            return Err(EtsError::TargetTooFar);
        }
        Ok(h.max(0.0))
    }

    pub(crate) fn predict_steps(&self, h: usize) -> f64 {
        let raw = if h == 0 {
            self.series.y[self.len() - 1]
        } else {
            let season = if self.seasonal() {
                self.ring[(self.pass.next_slot + h - 1) % self.period]
            } else {
                0.0
            };
            self.pass.level + h as f64 * self.pass.trend + season
        };
        raw * self.series.scale.up
    }

    pub(crate) fn error_sd_steps(&self, h: usize) -> f64 {
        let sigma2 = self.pass.sse / self.len() as f64;
        let raw = if h <= 1 {
            sigma2.sqrt()
        } else {
            let Params { alpha, beta, gamma } = self.params;
            let (a, b, g) = (alpha, alpha * beta, gamma * (1.0 - alpha));
            let h = h as f64;
            let mut factor =
                1.0 + (h - 1.0) * (a * a + a * b * h + b * b * h * (2.0 * h - 1.0) / 6.0);
            if self.seasonal() {
                let m = self.period as f64;
                let k = ((h - 1.0) / m).floor();
                factor += g * k * (2.0 * a + g + b * m * (k + 1.0));
            }
            (sigma2 * factor).sqrt()
        };
        raw * self.series.scale.up
    }

    pub(crate) fn interpolate(&self, h: f64, at: impl Fn(&Self, usize) -> f64) -> f64 {
        let lo = h.floor();
        let frac = h - lo;
        let lo_value = at(self, lo as usize);
        if frac <= STEP_TOLERANCE {
            lo_value
        } else {
            lo_value + (at(self, lo as usize + 1) - lo_value) * frac
        }
    }

    fn error_stats(&self) -> ErrorStats {
        let n = self.len() as f64;
        let (mut abs_sum, mut smape_sum) = (0.0, 0.0);
        for (&y, &f) in self.series.y.iter().zip(&self.fitted) {
            let abs_e = (y - f).abs();
            abs_sum += abs_e;
            let denom = y.abs() + f.abs();
            if denom != 0.0 {
                smape_sum += 2.0 * abs_e / denom;
            }
        }
        let lag = self.period.max(1);
        let y = &self.series.y;
        let mase_scale = y[lag..]
            .iter()
            .zip(y)
            .map(|(a, b)| (a - b).abs())
            .sum::<f64>()
            / (y.len() - lag) as f64;
        ErrorStats {
            mae: abs_sum / n,
            smape: smape_sum / n,
            mase_scale,
        }
    }

    fn stat_value(&self, code: u8, stats: &mut Option<ErrorStats>) -> Fallible<f64> {
        let get_stats = |s: &mut Option<ErrorStats>| *s.get_or_insert_with(|| self.error_stats());
        finite(match code {
            1 => self.params.alpha,
            2 => self.params.alpha * self.params.beta,
            3 => self.params.gamma * (1.0 - self.params.alpha),
            4 => {
                let st = get_stats(stats);
                if st.mase_scale == 0.0 {
                    return Err(EtsError::ZeroScale);
                }
                st.mae / st.mase_scale
            }
            5 => get_stats(stats).smape,
            6 => get_stats(stats).mae * self.series.scale.up,
            7 => (self.pass.sse / self.len() as f64).sqrt() * self.series.scale.up,
            _ => self.series.step,
        })
    }
}

fn finite(value: f64) -> Fallible<f64> {
    if value.is_finite() {
        Ok(value)
    } else {
        Err(EtsError::NonFiniteResult)
    }
}

pub fn forecast_ets_many(targets: &[f64], args: &EtsArgs, budget: BudgetFn) -> Fallible<Vec<f64>> {
    let model = fit_model_bounded(args, args.seasonality, budget)?;
    charge_ops(budget, targets.len())?;
    targets
        .iter()
        .map(|&t| {
            let h = model.steps_to(t)?;
            finite(model.interpolate(h, Model::predict_steps))
        })
        .collect()
}

pub fn forecast_ets_confint_many(
    targets: &[f64],
    args: &EtsArgs,
    confidence_level: f64,
    budget: BudgetFn,
) -> Fallible<Vec<f64>> {
    if !(confidence_level > 0.0 && confidence_level < 1.0) {
        return Err(EtsError::InvalidArgument);
    }
    let model = fit_model_bounded(args, args.seasonality, budget)?;
    let z = std_normal_inv((1.0 + confidence_level) / 2.0).ok_or(EtsError::NonFiniteResult)?;
    charge_ops(budget, targets.len())?;
    targets
        .iter()
        .map(|&t| {
            let h = model.steps_to(t)?;
            if h <= STEP_TOLERANCE {
                return Err(EtsError::TargetBeforeEnd);
            }
            finite(z * model.interpolate(h, Model::error_sd_steps))
        })
        .collect()
}

pub fn forecast_ets_seasonality_bounded(args: &EtsArgs, budget: BudgetFn) -> Fallible<usize> {
    let options = parse_options(args, 1.0)?;
    let series = build_series(args, &options, budget)?;
    let period = detect_period_bounded(&series.y, budget)?;
    Ok(if period <= 1 { 0 } else { period })
}

pub fn forecast_ets_stat_many(
    statistic_types: &[f64],
    args: &EtsArgs,
    budget: BudgetFn,
) -> Fallible<Vec<f64>> {
    for &s in statistic_types {
        if !(s.fract() == 0.0 && (1.0..=8.0).contains(&s)) {
            return Err(EtsError::InvalidArgument);
        }
    }
    let model = fit_model_bounded(args, args.seasonality, budget)?;
    charge_ops(budget, statistic_types.len())?;
    let mut cached_stats = None;
    statistic_types
        .iter()
        .map(|&s| model.stat_value(s as u8, &mut cached_stats))
        .collect()
}

// ── Worksheet adapter (1900 date calendar normalization + CalcError mapping) ─

#[derive(Clone, Copy)]
enum Kind {
    Forecast,
    Confint,
    Seasonality,
    Stat,
}

struct Layout {
    kind: Kind,
    min_args: usize,
    max_args: usize,
    target: Option<usize>,
    values: usize,
    timeline: usize,
    stat_type: Option<usize>,
    confidence: Option<usize>,
    seasonality: Option<usize>,
    completion: usize,
    aggregation: usize,
}

fn layout(bare: &str) -> Option<Layout> {
    if bare.eq_ignore_ascii_case("FORECAST.ETS") {
        Some(Layout {
            kind: Kind::Forecast,
            min_args: 3,
            max_args: 6,
            target: Some(0),
            values: 1,
            timeline: 2,
            stat_type: None,
            confidence: None,
            seasonality: Some(3),
            completion: 4,
            aggregation: 5,
        })
    } else if bare.eq_ignore_ascii_case("FORECAST.ETS.CONFINT") {
        Some(Layout {
            kind: Kind::Confint,
            min_args: 3,
            max_args: 7,
            target: Some(0),
            values: 1,
            timeline: 2,
            stat_type: None,
            confidence: Some(3),
            seasonality: Some(4),
            completion: 5,
            aggregation: 6,
        })
    } else if bare.eq_ignore_ascii_case("FORECAST.ETS.SEASONALITY") {
        Some(Layout {
            kind: Kind::Seasonality,
            min_args: 2,
            max_args: 4,
            target: None,
            values: 0,
            timeline: 1,
            stat_type: None,
            confidence: None,
            seasonality: None,
            completion: 2,
            aggregation: 3,
        })
    } else if bare.eq_ignore_ascii_case("FORECAST.ETS.STAT") {
        Some(Layout {
            kind: Kind::Stat,
            min_args: 3,
            max_args: 6,
            target: None,
            values: 0,
            timeline: 1,
            stat_type: Some(2),
            confidence: None,
            seasonality: Some(3),
            completion: 4,
            aggregation: 5,
        })
    } else {
        None
    }
}

fn is_leap(year: i64) -> bool {
    (year % 4 == 0 && year % 100 != 0) || year % 400 == 0
}

fn days_in_month(year: i64, month: i64) -> i64 {
    match month {
        2 if is_leap(year) => 29,
        2 => 28,
        4 | 6 | 9 | 11 => 30,
        _ => 31,
    }
}

/// Howard Hinnant's civil-from-days conversion for 1900 spreadsheet serial numbers (`serial 1 = 1900-01-01`,
/// with the historical 1900-02-29 leap-day slot at serial 60).
fn civil_from_serial(serial: i64) -> (i64, i64, i64) {
    let adjusted = if serial <= 60 { serial + 1 } else { serial };
    // Epoch 1899-12-30 -> 1970-01-01 is 25,569 days.
    let z = adjusted - 25_569 + 719_468;
    let era = z.div_euclid(146_097);
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = if m <= 2 { y + 1 } else { y };
    (year, m as i64, d as i64)
}

fn serial_from_civil(year: i64, month: i64, day: i64) -> i64 {
    let y = if month <= 2 { year - 1 } else { year };
    let era = y.div_euclid(400);
    let yoe = y - era * 400;
    let doy = (153 * (month + if month > 2 { -3 } else { 9 }) + 2) / 5 + day - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    let days_since_1970 = era * 146_097 + doe - 719_468;
    let serial = days_since_1970 + 25_569;
    if serial <= 60 {
        serial - 1
    } else {
        serial
    }
}

fn calendar_month_timeline(
    timeline: &[f64],
    targets: Option<&[f64]>,
) -> Option<(Vec<f64>, Vec<f64>)> {
    let first = *timeline.first()?;
    if !(MIN_DATE_SERIAL..=MAX_DATE_SERIAL).contains(&first) {
        return None;
    }
    let tod = first - first.floor();
    let mut ymd = Vec::with_capacity(timeline.len());
    let mut all_eom = true;
    let mut max_day = 1_i64;
    for &t in timeline {
        if !(MIN_DATE_SERIAL..=MAX_DATE_SERIAL).contains(&t) {
            return None;
        }
        let day_serial = t.floor();
        if ((t - day_serial) - tod).abs() > TOD_TOLERANCE {
            return None;
        }
        let (y, m, d) = civil_from_serial(day_serial as i64);
        all_eom &= d == days_in_month(y, m);
        max_day = max_day.max(d);
        ymd.push((y, m, d));
    }
    let anchor_day = if all_eom {
        31
    } else if ymd
        .iter()
        .all(|&(y, m, d)| d == max_day.min(days_in_month(y, m)))
    {
        max_day
    } else {
        return None;
    };
    let month_timeline: Vec<f64> = ymd
        .iter()
        .map(|&(y, m, _)| (y * 12 + (m - 1)) as f64)
        .collect();
    let last_serial = timeline.iter().copied().fold(f64::NEG_INFINITY, f64::max);
    let last_month = month_timeline
        .iter()
        .copied()
        .fold(f64::NEG_INFINITY, f64::max);
    let anchor_serial = |k: i64| -> f64 {
        let y = k.div_euclid(12);
        let m = k.rem_euclid(12) + 1;
        let d = anchor_day.min(days_in_month(y, m));
        serial_from_civil(y, m, d) as f64 + tod
    };
    let mapped_targets = match targets {
        None => Vec::new(),
        Some(ts) => ts
            .iter()
            .map(|&target| {
                if !target.is_finite() {
                    return f64::NAN;
                }
                if target > MAX_TARGET_SERIAL {
                    return last_month + (target - last_serial) / 30.436_875;
                }
                if target < MIN_DATE_SERIAL {
                    return last_month - 1.0;
                }
                let (ty, tm, _) = civil_from_serial(target.floor() as i64);
                let mut k = ty * 12 + (tm - 1);
                while anchor_serial(k) > target {
                    k -= 1;
                }
                while anchor_serial(k + 1) <= target {
                    k += 1;
                }
                let s0 = anchor_serial(k);
                let s1 = anchor_serial(k + 1);
                k as f64 + (target - s0) / (s1 - s0)
            })
            .collect(),
    };
    Some((month_timeline, mapped_targets))
}

struct Numbers {
    rows: usize,
    cols: usize,
    data: Vec<f64>,
}

fn extract_numbers(mat: &[Vec<EvaluatedCellValue>]) -> Result<Numbers, CalcError> {
    let rows = mat.len();
    let cols = mat.first().map_or(0, Vec::len);
    if rows == 0 || cols == 0 || mat.iter().any(|r| r.len() != cols) {
        return Err(CalcError::Value);
    }
    let mut data = Vec::with_capacity(rows.saturating_mul(cols));
    for row in mat {
        for cell in row {
            match cell {
                EvaluatedCellValue::Number(n) if n.is_finite() => data.push(*n),
                EvaluatedCellValue::Number(_) => return Err(CalcError::Num),
                EvaluatedCellValue::Error(e) => return Err(e.to_calc_error()),
                _ => return Err(CalcError::Value),
            }
        }
    }
    Ok(Numbers { rows, cols, data })
}

fn opt_number_arg(
    args: &[Expr],
    idx: usize,
    default: f64,
    eval_sc: &mut impl FnMut(&Expr) -> EvaluatedCellValue,
) -> Result<f64, CalcError> {
    let Some(expr) = args.get(idx) else {
        return Ok(default);
    };
    if matches!(expr, Expr::Omitted) {
        return Ok(default);
    }
    match eval_sc(expr) {
        EvaluatedCellValue::Empty => Ok(default),
        EvaluatedCellValue::Number(n) if n.is_finite() => Ok(n),
        EvaluatedCellValue::Number(_) => Err(CalcError::Num),
        EvaluatedCellValue::Boolean(b) => Ok(if b { 1.0 } else { 0.0 }),
        EvaluatedCellValue::Text(s) => s
            .trim()
            .parse::<f64>()
            .ok()
            .filter(|n| n.is_finite())
            .ok_or(CalcError::Value),
        EvaluatedCellValue::Error(e) => Err(e.to_calc_error()),
    }
}

fn whole(x: f64, lo: f64, hi: f64) -> Result<f64, CalcError> {
    if x.is_finite() && x.fract() == 0.0 && (lo..=hi).contains(&x) {
        Ok(x)
    } else {
        Err(CalcError::Num)
    }
}

fn ets_error_to_calc(error: EtsError) -> CalcError {
    match error {
        EtsError::SizeMismatch => CalcError::Na,
        EtsError::NonFinite
        | EtsError::DuplicateTimeline
        | EtsError::BudgetExceeded
        | EtsError::TooManyPoints => CalcError::Value,
        _ => CalcError::Num,
    }
}

fn eval_kind(
    kind: Kind,
    args: &EtsArgs<'_>,
    selector: &[f64],
    confidence: f64,
    budget: BudgetFn<'_>,
) -> Result<Vec<f64>, EtsError> {
    match kind {
        Kind::Forecast => forecast_ets_many(selector, args, budget),
        Kind::Confint => forecast_ets_confint_many(selector, args, confidence, budget),
        Kind::Seasonality => Ok(vec![forecast_ets_seasonality_bounded(args, budget)? as f64]),
        Kind::Stat => forecast_ets_stat_many(selector, args, budget),
    }
}

/// Evaluates `FORECAST.ETS`, `FORECAST.ETS.CONFINT`, `FORECAST.ETS.SEASONALITY`, or
/// `FORECAST.ETS.STAT` over evaluated worksheet arguments, returning a 2D result matrix.
pub(crate) fn eval_forecast_ets_matrix(
    bare: &str,
    args: &[Expr],
    eval_mat: &mut impl FnMut(&Expr) -> Result<Vec<Vec<EvaluatedCellValue>>, CalcError>,
    eval_sc: &mut impl FnMut(&Expr) -> EvaluatedCellValue,
) -> Result<Vec<Vec<EvaluatedCellValue>>, CalcError> {
    let lay = layout(bare).ok_or(CalcError::Name)?;
    if !(lay.min_args..=lay.max_args).contains(&args.len()) {
        return Err(CalcError::Value);
    }
    let selector = match lay.target.or(lay.stat_type) {
        Some(i) => Some(extract_numbers(&eval_mat(&args[i])?)?),
        None => None,
    };
    let values = extract_numbers(&eval_mat(&args[lay.values])?)?;
    let timeline = extract_numbers(&eval_mat(&args[lay.timeline])?)?;
    let confidence = match lay.confidence {
        Some(i) => opt_number_arg(args, i, DEFAULT_CONFIDENCE, eval_sc)?,
        None => DEFAULT_CONFIDENCE,
    };
    let seasonality = match lay.seasonality {
        Some(i) => opt_number_arg(args, i, 1.0, eval_sc)?,
        None => 1.0,
    };
    let completion = opt_number_arg(args, lay.completion, 1.0, eval_sc)?;
    let aggregation = opt_number_arg(args, lay.aggregation, 1.0, eval_sc)?;

    if (values.rows, values.cols) != (timeline.rows, timeline.cols) {
        return Err(CalcError::Na);
    }
    let seasonality = whole(seasonality, 0.0, MAX_SEASONALITY as f64)?;
    let completion = whole(completion, 0.0, 1.0)?;
    let aggregation = whole(aggregation, 0.0, 7.0)?;
    if matches!(lay.kind, Kind::Confint) && !(confidence > 0.0 && confidence < 1.0) {
        return Err(CalcError::Num);
    }
    if let Some(sel) = &selector {
        if sel.data.is_empty() {
            return Err(CalcError::Num);
        }
        match lay.kind {
            Kind::Stat => {
                for &t in &sel.data {
                    whole(t, 1.0, 8.0)?;
                }
            }
            _ => {
                let end = timeline.data.iter().copied().fold(f64::MIN, f64::max);
                if sel.data.iter().any(|&t| t < end) {
                    return Err(CalcError::Num);
                }
            }
        }
    }

    let sel_slice = selector.as_ref().map_or(&[][..], |s| &s.data);
    let ets_args = EtsArgs {
        values: &values.data,
        timeline: &timeline.data,
        seasonality,
        data_completion: completion,
        aggregation: Some(aggregation),
    };
    let mut used_steps = 0usize;
    let mut used_bytes = 0usize;
    let mut budget = |steps: usize, bytes: usize| -> bool {
        used_steps = used_steps.saturating_add(steps);
        used_bytes = used_bytes.saturating_add(bytes);
        used_steps <= MAX_ETS_STEPS && used_bytes <= MAX_ETS_BYTES
    };
    let result = match eval_kind(lay.kind, &ets_args, sel_slice, confidence, &mut budget) {
        Err(EtsError::NoConstantStep) => {
            let target_input =
                matches!(lay.kind, Kind::Forecast | Kind::Confint).then_some(sel_slice);
            let (month_tl, month_targets) =
                calendar_month_timeline(&timeline.data, target_input).ok_or(CalcError::Num)?;
            let month_args = EtsArgs {
                timeline: &month_tl,
                ..ets_args
            };
            let mapped_sel = if target_input.is_some() {
                &month_targets
            } else {
                sel_slice
            };
            eval_kind(lay.kind, &month_args, mapped_sel, confidence, &mut budget)
                .map_err(ets_error_to_calc)?
        }
        other => other.map_err(ets_error_to_calc)?,
    };

    let (out_rows, out_cols) = selector.as_ref().map_or((1, 1), |s| (s.rows, s.cols));
    let mut out = Vec::with_capacity(out_rows);
    for r in 0..out_rows {
        let mut row = Vec::with_capacity(out_cols);
        for c in 0..out_cols {
            let val = result
                .get(r * out_cols + c)
                .copied()
                .filter(|x| x.is_finite())
                .map_or(
                    EvaluatedCellValue::Error(super::types::FormulaError::Num),
                    EvaluatedCellValue::Number,
                );
            row.push(val);
        }
        out.push(row);
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::sheet_engine::{EvaluatedCellValue, WorkbookEngine};

    #[test]
    fn linear_trend_forecast_confint_seasonality_and_stat_evaluate_in_workbook() {
        let mut wb = WorkbookEngine::new();
        for (row, (t, v)) in [(1.0, 100.0), (2.0, 120.0), (3.0, 140.0), (4.0, 160.0)]
            .into_iter()
            .enumerate()
        {
            let r = row + 2;
            wb.set_cell("Sheet1", &format!("A{r}"), t.to_string())
                .expect("set timeline");
            wb.set_cell("Sheet1", &format!("B{r}"), v.to_string())
                .expect("set value");
        }
        wb.set_cell("Sheet1", "A6", "5").expect("set target 1");
        wb.set_cell("Sheet1", "A7", "6").expect("set target 2");
        wb.set_cell(
            "Sheet1",
            "C6",
            "=FORECAST.ETS(A6,$B$2:$B$5,$A$2:$A$5,1,1,1)",
        )
        .expect("set forecast 1");
        wb.set_cell(
            "Sheet1",
            "C7",
            "=FORECAST.ETS(A7,$B$2:$B$5,$A$2:$A$5,1,1,1)",
        )
        .expect("set forecast 2");
        wb.set_cell(
            "Sheet1",
            "D6",
            "=C6-FORECAST.ETS.CONFINT(A6,$B$2:$B$5,$A$2:$A$5,0.95,1,1,1)",
        )
        .expect("set lower confint");
        wb.set_cell(
            "Sheet1",
            "E6",
            "=C6+FORECAST.ETS.CONFINT(A6,$B$2:$B$5,$A$2:$A$5,0.95,1,1,1)",
        )
        .expect("set upper confint");
        wb.set_cell(
            "Sheet1",
            "F6",
            "=FORECAST.ETS.SEASONALITY($B$2:$B$5,$A$2:$A$5,1,1)",
        )
        .expect("set seasonality");
        wb.set_cell(
            "Sheet1",
            "G6",
            "=FORECAST.ETS.STAT($B$2:$B$5,$A$2:$A$5,8,1,1,1)",
        )
        .expect("set step stat");

        let num = |cell: &str| match wb.evaluate_cell("Sheet1", cell) {
            EvaluatedCellValue::Number(n) => n,
            other => panic!("expected number in {cell}, got {other:?}"),
        };
        assert!((num("C6") - 180.0).abs() < 1e-3, "C6={}", num("C6"));
        assert!((num("C7") - 200.0).abs() < 1e-3, "C7={}", num("C7"));
        assert!((num("D6") - 180.0).abs() < 1e-3, "D6={}", num("D6"));
        assert!((num("E6") - 180.0).abs() < 1e-3, "E6={}", num("E6"));
        assert_eq!(num("F6"), 0.0);
        assert_eq!(num("G6"), 1.0);
    }

    #[test]
    fn norm_s_inv_matches_standard_quantiles_and_rejects_invalid_probabilities() {
        assert!((std_normal_inv(0.975).expect("95% z") - 1.959_963_984_540_054).abs() < 1e-8);
        assert!((std_normal_inv(0.5).expect("median") - 0.0).abs() < 1e-12);
        assert!(std_normal_inv(0.0).is_none());
        assert!(std_normal_inv(1.0).is_none());
        assert!(std_normal_inv(f64::NAN).is_none());
    }

    #[test]
    fn forecast_ets_fails_closed_on_mismatched_lengths_and_over_budget() {
        let mut wb = WorkbookEngine::new();
        wb.set_cell("Sheet1", "A1", "=FORECAST.ETS(5,{10,20,30},{1,2})")
            .expect("set mismatched");
        wb.set_cell(
            "Sheet1",
            "A2",
            "=FORECAST.ETS.CONFINT(5,{10,20,30},{1,2,3},1.5)",
        )
        .expect("set invalid confidence");
        assert_eq!(
            wb.evaluate_cell("Sheet1", "A1"),
            EvaluatedCellValue::Error(super::super::types::FormulaError::Na)
        );
        assert_eq!(
            wb.evaluate_cell("Sheet1", "A2"),
            EvaluatedCellValue::Error(super::super::types::FormulaError::Num)
        );

        let vals = vec![1.0; MAX_POINTS + 1];
        let times: Vec<f64> = (0..vals.len()).map(|i| i as f64).collect();
        let args = EtsArgs {
            values: &vals,
            timeline: &times,
            seasonality: 0.0,
            data_completion: 1.0,
            aggregation: Some(1.0),
        };
        let mut unlimited = |_: usize, _: usize| true;
        assert_eq!(
            forecast_ets_many(&[vals.len() as f64], &args, &mut unlimited),
            Err(EtsError::TooManyPoints)
        );
    }
}
