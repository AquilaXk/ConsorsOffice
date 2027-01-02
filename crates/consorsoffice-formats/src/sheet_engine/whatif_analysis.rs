//! Pure-Rust Analysis ToolPak (19 statistical and engineering analysis tools) operating
//! directly on [`WorkbookEngine`] with Fail-Closed PD-262 bounds.

use std::sync::atomic::{AtomicBool, Ordering};

use super::whatif::WhatIfError;
use super::WorkbookEngine;

pub const MAX_ANALYSIS_CELLS: usize = 50_000;
pub const MAX_ANALYSIS_VARS: usize = 64;
pub const MAX_REGRESSION_PREDICTORS: usize = 16;
pub const MAX_ANALYSIS_BINS: usize = 1_024;
pub const MAX_ANALYSIS_ROWS_OUT: usize = 10_000;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AnalysisTool {
    Descriptive,
    AnovaSingle,
    AnovaTwoReplication,
    AnovaTwoWithoutReplication,
    Correlation,
    Covariance,
    Regression,
    Histogram,
    MovingAverage,
    ExponentialSmoothing,
    Fourier,
    RandomNumber,
    RankPercentile,
    Sampling,
    TTestEqual,
    TTestUnequal,
    TTestPaired,
    FTest,
    ZTest,
}

impl AnalysisTool {
    pub fn parse(raw: &str) -> Option<Self> {
        match raw.trim() {
            "descriptive" => Some(Self::Descriptive),
            "anovaSingle" => Some(Self::AnovaSingle),
            "anovaTwoReplication" => Some(Self::AnovaTwoReplication),
            "anovaTwoWithoutReplication" => Some(Self::AnovaTwoWithoutReplication),
            "correlation" => Some(Self::Correlation),
            "covariance" => Some(Self::Covariance),
            "regression" => Some(Self::Regression),
            "histogram" => Some(Self::Histogram),
            "movingAverage" => Some(Self::MovingAverage),
            "exponentialSmoothing" => Some(Self::ExponentialSmoothing),
            "fourier" => Some(Self::Fourier),
            "randomNumber" => Some(Self::RandomNumber),
            "rankPercentile" => Some(Self::RankPercentile),
            "sampling" => Some(Self::Sampling),
            "tTestEqual" => Some(Self::TTestEqual),
            "tTestUnequal" => Some(Self::TTestUnequal),
            "tTestPaired" => Some(Self::TTestPaired),
            "fTest" => Some(Self::FTest),
            "zTest" => Some(Self::ZTest),
            _ => None,
        }
    }

    fn korean_title(self) -> &'static str {
        match self {
            Self::Descriptive => "기술 통계법",
            Self::AnovaSingle => "분산 분석: 일원 배치법",
            Self::AnovaTwoReplication => "분산 분석: 반복이 있는 이원 배치법",
            Self::AnovaTwoWithoutReplication => "분산 분석: 반복이 없는 이원 배치법",
            Self::Correlation => "상관 분석",
            Self::Covariance => "공분산",
            Self::Regression => "회귀 분석",
            Self::Histogram => "히스토그램",
            Self::MovingAverage => "이동 평균",
            Self::ExponentialSmoothing => "지수 평활법",
            Self::Fourier => "푸리에 분석",
            Self::RandomNumber => "난수 생성",
            Self::RankPercentile => "순위와 백분율",
            Self::Sampling => "표본 추출",
            Self::TTestEqual => "t-검정: 등분산 가정 두 집단",
            Self::TTestUnequal => "t-검정: 이분산 가정 두 집단",
            Self::TTestPaired => "t-검정: 쌍체 비교",
            Self::FTest => "F-검정: 분산에 대한 두 집단",
            Self::ZTest => "z-검정: 평균에 대한 두 집단",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SheetRect {
    pub sheet: String,
    pub r1: u32,
    pub c1: u32,
    pub r2: u32,
    pub c2: u32,
}

#[derive(Debug, Clone)]
pub struct AnalysisRequest {
    pub tool: AnalysisTool,
    pub input_range: SheetRect,
    pub input_range_2: Option<SheetRect>,
    pub by_rows: bool,
    pub labels: bool,
    pub alpha: f64,
    pub confidence_pct: f64,
    pub interval: usize,
    pub damping: f64,
    pub hypothesized_mean_diff: f64,
    pub chart_output: bool,
    pub rows_per_sample: usize,
    pub inverse: bool,
    pub variance1: f64,
    pub variance2: f64,
    pub sample_method: String,
    pub sample_count: usize,
    pub rand_vars: usize,
    pub rand_count: usize,
    pub rand_dist: String,
    pub rand_param1: f64,
    pub rand_param2: f64,
    pub rand_param3: f64,
    pub rand_seed: Option<u64>,
}

#[derive(Debug, Clone, PartialEq)]
pub enum AnalysisCell {
    Empty,
    Header(String),
    Text(String),
    Number(f64),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AnalysisChartHint {
    pub chart_type: &'static str,
    pub title: String,
    pub r1: usize,
    pub c1: usize,
    pub r2: usize,
    pub c2: usize,
}

#[derive(Debug, Clone)]
pub struct AnalysisOutput {
    pub title: String,
    pub rows: Vec<Vec<AnalysisCell>>,
    pub chart_hint: Option<AnalysisChartHint>,
}

fn read_rect_series(
    wb: &WorkbookEngine,
    rect: &SheetRect,
    by_rows: bool,
    labels: bool,
) -> Result<Vec<(String, Vec<f64>)>, WhatIfError> {
    if wb.sheet_index(&rect.sheet).is_none() {
        return Err(WhatIfError::Invalid(
            "분석 대상 시트를 찾을 수 없습니다.".into(),
        ));
    }
    let (r0, r1) = (rect.r1.min(rect.r2), rect.r1.max(rect.r2));
    let (c0, c1) = (rect.c1.min(rect.c2), rect.c1.max(rect.c2));
    let nrows = (r1 - r0 + 1) as usize;
    let ncols = (c1 - c0 + 1) as usize;
    if nrows.saturating_mul(ncols) > MAX_ANALYSIS_CELLS {
        return Err(WhatIfError::Limit(format!(
            "분석 입력 셀 수가 한도({MAX_ANALYSIS_CELLS})를 초과했습니다."
        )));
    }
    let var_count = if by_rows { nrows } else { ncols };
    if var_count > MAX_ANALYSIS_VARS {
        return Err(WhatIfError::Limit(format!(
            "분석 변수 수가 한도({MAX_ANALYSIS_VARS})를 초과했습니다."
        )));
    }

    let mut out = Vec::with_capacity(var_count);
    if by_rows {
        for r in r0..=r1 {
            let label = if labels {
                wb.eval_cell_coord(&rect.sheet, r, c0).to_display_string()
            } else {
                format!("행 {}", r - r0 + 1)
            };
            let start_c = c0 + u32::from(labels);
            let mut vals = Vec::new();
            for c in start_c..=c1 {
                if let Some(n) = wb.eval_cell_coord(&rect.sheet, r, c).as_number() {
                    vals.push(n);
                }
            }
            out.push((label, vals));
        }
    } else {
        for c in c0..=c1 {
            let label = if labels {
                wb.eval_cell_coord(&rect.sheet, r0, c).to_display_string()
            } else {
                format!("열 {}", c - c0 + 1)
            };
            let start_r = r0 + u32::from(labels);
            let mut vals = Vec::new();
            for r in start_r..=r1 {
                if let Some(n) = wb.eval_cell_coord(&rect.sheet, r, c).as_number() {
                    vals.push(n);
                }
            }
            out.push((label, vals));
        }
    }
    Ok(out)
}

fn mean(xs: &[f64]) -> f64 {
    if xs.is_empty() {
        0.0
    } else {
        xs.iter().sum::<f64>() / xs.len() as f64
    }
}

fn sample_var(xs: &[f64]) -> f64 {
    if xs.len() < 2 {
        return 0.0;
    }
    let m = mean(xs);
    xs.iter().map(|&x| (x - m) * (x - m)).sum::<f64>() / (xs.len() - 1) as f64
}

fn pop_cov(xs: &[f64], ys: &[f64]) -> f64 {
    let n = xs.len().min(ys.len());
    if n == 0 {
        return 0.0;
    }
    let mx = mean(&xs[..n]);
    let my = mean(&ys[..n]);
    xs[..n]
        .iter()
        .zip(&ys[..n])
        .map(|(&x, &y)| (x - mx) * (y - my))
        .sum::<f64>()
        / n as f64
}

fn pearson_r(xs: &[f64], ys: &[f64]) -> f64 {
    let n = xs.len().min(ys.len());
    if n < 2 {
        return 0.0;
    }
    let mx = mean(&xs[..n]);
    let my = mean(&ys[..n]);
    let mut num = 0.0;
    let mut dx = 0.0;
    let mut dy = 0.0;
    for i in 0..n {
        let a = xs[i] - mx;
        let b = ys[i] - my;
        num += a * b;
        dx += a * a;
        dy += b * b;
    }
    let denom = (dx * dy).sqrt();
    if denom == 0.0 {
        0.0
    } else {
        num / denom
    }
}

fn normal_cdf(x: f64) -> f64 {
    // Abramowitz & Stegun 7.1.26 erf approximation (max err < 1.5e-7)
    let z = x / std::f64::consts::SQRT_2;
    let sign = if z < 0.0 { -1.0 } else { 1.0 };
    let t = 1.0 / (1.0 + 0.3275911 * z.abs());
    let poly = t
        * (0.254829592
            + t * (-0.284496736 + t * (1.421413741 + t * (-1.453152027 + t * 1.061405429))));
    let erf = sign * (1.0 - poly * (-z * z).exp());
    0.5 * (1.0 + erf)
}

fn xorshift64(state: &mut u64) -> u64 {
    let mut x = *state;
    if x == 0 {
        x = 0x9E37_79B9_7F4A_7C15;
    }
    x ^= x << 13;
    x ^= x >> 7;
    x ^= x << 17;
    *state = x;
    x
}

fn next_f64_01(state: &mut u64) -> f64 {
    (xorshift64(state) >> 11) as f64 * (1.0 / ((1u64 << 53) as f64))
}

fn solve_linear_system(mut a: Vec<Vec<f64>>, mut b: Vec<f64>) -> Option<Vec<f64>> {
    let n = b.len();
    for i in 0..n {
        let mut pivot_row = i;
        let mut max_v = a[i][i].abs();
        for (r, row) in a.iter().enumerate().take(n).skip(i + 1) {
            if row[i].abs() > max_v {
                max_v = row[i].abs();
                pivot_row = r;
            }
        }
        if max_v < 1e-12 {
            return None;
        }
        a.swap(i, pivot_row);
        b.swap(i, pivot_row);
        let pv = a[i][i];
        for cell in &mut a[i][i..n] {
            *cell /= pv;
        }
        b[i] /= pv;
        let pivot_slice = a[i][i..n].to_vec();
        for r in 0..n {
            if r == i {
                continue;
            }
            let f = a[r][i];
            for (dst, &src) in a[r][i..n].iter_mut().zip(&pivot_slice) {
                *dst -= f * src;
            }
            b[r] -= f * b[i];
        }
    }
    Some(b)
}

pub fn run_analysis(
    wb: &WorkbookEngine,
    req: &AnalysisRequest,
    cancel: Option<&AtomicBool>,
) -> Result<AnalysisOutput, WhatIfError> {
    if cancel.is_some_and(|c| c.load(Ordering::Relaxed)) {
        return Err(WhatIfError::Cancelled);
    }
    let ko_title = req.tool.korean_title().to_string();
    let rows = match req.tool {
        AnalysisTool::Descriptive => run_descriptive(wb, req)?,
        AnalysisTool::AnovaSingle => run_anova_single(wb, req)?,
        AnalysisTool::AnovaTwoReplication | AnalysisTool::AnovaTwoWithoutReplication => {
            run_anova_two(wb, req)?
        }
        AnalysisTool::Correlation => run_matrix(wb, req, true)?,
        AnalysisTool::Covariance => run_matrix(wb, req, false)?,
        AnalysisTool::Regression => run_regression(wb, req)?,
        AnalysisTool::Histogram => run_histogram(wb, req)?,
        AnalysisTool::MovingAverage => run_moving_avg(wb, req)?,
        AnalysisTool::ExponentialSmoothing => run_exp_smoothing(wb, req)?,
        AnalysisTool::Fourier => run_fourier(wb, req)?,
        AnalysisTool::RandomNumber => run_random(req)?,
        AnalysisTool::RankPercentile => run_rank_percentile(wb, req)?,
        AnalysisTool::Sampling => run_sampling(wb, req)?,
        AnalysisTool::TTestEqual | AnalysisTool::TTestUnequal | AnalysisTool::TTestPaired => {
            run_t_test(wb, req)?
        }
        AnalysisTool::FTest => run_f_test(wb, req)?,
        AnalysisTool::ZTest => run_z_test(wb, req)?,
    };
    let chart_hint = (req.chart_output && rows.len() > 1).then(|| AnalysisChartHint {
        chart_type: match req.tool {
            AnalysisTool::Histogram => "column",
            _ => "line",
        },
        title: ko_title.clone(),
        r1: 1,
        c1: 0,
        r2: rows.len().saturating_sub(1),
        c2: rows.first().map_or(0, |r| r.len().saturating_sub(1)),
    });
    Ok(AnalysisOutput {
        title: ko_title,
        rows,
        chart_hint,
    })
}

fn run_descriptive(
    wb: &WorkbookEngine,
    req: &AnalysisRequest,
) -> Result<Vec<Vec<AnalysisCell>>, WhatIfError> {
    let series = read_rect_series(wb, &req.input_range, req.by_rows, req.labels)?;
    if series.is_empty() {
        return Err(WhatIfError::Invalid("분석할 데이터가 없습니다.".into()));
    }
    let mut rows = Vec::new();
    let mut hdr = vec![AnalysisCell::Header("항목".into())];
    for (name, _) in &series {
        hdr.push(AnalysisCell::Header(name.clone()));
    }
    rows.push(hdr);

    let conf_label = format!("신뢰 수준({:.1}%)", req.confidence_pct);
    let metrics: [&str; 14] = [
        "평균",
        "표준 오차",
        "중앙값",
        "최빈값",
        "표준 편차",
        "표본 분산",
        "첨도",
        "왜도",
        "범위",
        "최솟값",
        "최댓값",
        "합",
        "관측수",
        conf_label.as_str(),
    ];
    let mut computed: Vec<[Option<f64>; 14]> = Vec::with_capacity(series.len());
    for (_, vals) in &series {
        let n = vals.len();
        if n == 0 {
            return Err(WhatIfError::Invalid("숫자 관측값이 없습니다.".into()));
        }
        let nf = n as f64;
        let sum: f64 = vals.iter().sum();
        let avg = sum / nf;
        let var = sample_var(vals);
        let sd = var.sqrt();
        let se = sd / nf.sqrt();
        let mut sorted = vals.clone();
        sorted.sort_by(f64::total_cmp);
        let med = if n % 2 == 1 {
            sorted[n / 2]
        } else {
            (sorted[n / 2 - 1] + sorted[n / 2]) / 2.0
        };
        // Mode: first value with highest frequency >= 2
        let mut mode_val: Option<f64> = None;
        let mut best_freq = 1usize;
        let mut run_idx = 0usize;
        while run_idx < n {
            let v = sorted[run_idx];
            let mut end = run_idx + 1;
            while end < n && (sorted[end] - v).abs() <= 1e-12 {
                end += 1;
            }
            let freq = end - run_idx;
            if freq > best_freq {
                best_freq = freq;
                mode_val = Some(v);
            }
            run_idx = end;
        }
        // Sample kurtosis (n >= 4) and skewness (n >= 3)
        let kurt = if n >= 4 && sd > 0.0 {
            let m4: f64 = vals.iter().map(|&x| ((x - avg) / sd).powi(4)).sum();
            let c1 = (nf * (nf + 1.0)) / ((nf - 1.0) * (nf - 2.0) * (nf - 3.0));
            let c2 = (3.0 * (nf - 1.0) * (nf - 1.0)) / ((nf - 2.0) * (nf - 3.0));
            Some(c1 * m4 - c2)
        } else {
            None
        };
        let skew = if n >= 3 && sd > 0.0 {
            let m3: f64 = vals.iter().map(|&x| ((x - avg) / sd).powi(3)).sum();
            Some((nf / ((nf - 1.0) * (nf - 2.0))) * m3)
        } else {
            None
        };
        let min_v = sorted[0];
        let max_v = sorted[n - 1];
        let z_crit = if (req.confidence_pct - 99.0).abs() < 0.5 {
            2.575_829_3
        } else if (req.confidence_pct - 90.0).abs() < 0.5 {
            1.644_853_6
        } else {
            1.959_963_98
        };
        let conf_half = if n >= 2 { Some(z_crit * se) } else { None };
        computed.push([
            Some(avg),
            Some(se),
            Some(med),
            mode_val,
            Some(sd),
            Some(var),
            kurt,
            skew,
            Some(max_v - min_v),
            Some(min_v),
            Some(max_v),
            Some(sum),
            Some(nf),
            conf_half,
        ]);
    }
    for (mi, &label) in metrics.iter().enumerate() {
        let mut row = vec![AnalysisCell::Text(label.into())];
        for c in &computed {
            match c[mi] {
                Some(v) if v.is_finite() => row.push(AnalysisCell::Number(v)),
                _ => row.push(AnalysisCell::Text("#N/A".into())),
            }
        }
        rows.push(row);
    }
    Ok(rows)
}

fn run_anova_single(
    wb: &WorkbookEngine,
    req: &AnalysisRequest,
) -> Result<Vec<Vec<AnalysisCell>>, WhatIfError> {
    let groups = read_rect_series(wb, &req.input_range, req.by_rows, req.labels)?;
    if groups.len() < 2 {
        return Err(WhatIfError::Invalid(
            "일원 분산 분석에는 최소 2개 집단이 필요합니다.".into(),
        ));
    }
    let total_n: usize = groups.iter().map(|(_, v)| v.len()).sum();
    if total_n <= groups.len() {
        return Err(WhatIfError::Invalid("자유도가 부족합니다.".into()));
    }
    let grand_mean: f64 = groups.iter().flat_map(|(_, v)| v.iter()).sum::<f64>() / total_n as f64;
    let ss_between: f64 = groups
        .iter()
        .map(|(_, v)| {
            let m = mean(v);
            v.len() as f64 * (m - grand_mean).powi(2)
        })
        .sum();
    let ss_within: f64 = groups
        .iter()
        .map(|(_, v)| {
            let m = mean(v);
            v.iter().map(|&x| (x - m).powi(2)).sum::<f64>()
        })
        .sum();
    let df_b = (groups.len() - 1) as f64;
    let df_w = (total_n - groups.len()) as f64;
    let ms_b = ss_between / df_b;
    let ms_w = ss_within / df_w;
    let f_stat = if ms_w > 0.0 { ms_b / ms_w } else { 0.0 };

    Ok(vec![
        vec![
            AnalysisCell::Header("변동 요인".into()),
            AnalysisCell::Header("제곱합".into()),
            AnalysisCell::Header("자유도".into()),
            AnalysisCell::Header("제곱 평균".into()),
            AnalysisCell::Header("F 비".into()),
        ],
        vec![
            AnalysisCell::Text("집단 간".into()),
            AnalysisCell::Number(ss_between),
            AnalysisCell::Number(df_b),
            AnalysisCell::Number(ms_b),
            AnalysisCell::Number(f_stat),
        ],
        vec![
            AnalysisCell::Text("집단 내".into()),
            AnalysisCell::Number(ss_within),
            AnalysisCell::Number(df_w),
            AnalysisCell::Number(ms_w),
            AnalysisCell::Empty,
        ],
        vec![
            AnalysisCell::Text("계".into()),
            AnalysisCell::Number(ss_between + ss_within),
            AnalysisCell::Number(df_b + df_w),
            AnalysisCell::Empty,
            AnalysisCell::Empty,
        ],
    ])
}

fn run_anova_two(
    wb: &WorkbookEngine,
    req: &AnalysisRequest,
) -> Result<Vec<Vec<AnalysisCell>>, WhatIfError> {
    let cols = read_rect_series(wb, &req.input_range, false, req.labels)?;
    if cols.len() < 2 || cols.iter().any(|(_, v)| v.len() < 2) {
        return Err(WhatIfError::Invalid(
            "이원 분산 분석 입력 크기가 부족합니다.".into(),
        ));
    }
    let n_rows = cols[0].1.len();
    if cols.iter().any(|(_, v)| v.len() != n_rows) {
        return Err(WhatIfError::Invalid(
            "이원 분산 분석의 모든 열은 동일한 개수의 숫자 관측값을 가져야 합니다.".into(),
        ));
    }
    let n_cols = cols.len();
    let total_n = n_rows * n_cols;
    let grand = cols
        .iter()
        .flat_map(|(_, v)| v.iter().take(n_rows))
        .sum::<f64>()
        / total_n as f64;
    let ss_cols: f64 = cols
        .iter()
        .map(|(_, v)| n_rows as f64 * (mean(&v[..n_rows]) - grand).powi(2))
        .sum();
    let mut ss_rows = 0.0;
    for r in 0..n_rows {
        let rm = cols.iter().map(|(_, v)| v[r]).sum::<f64>() / n_cols as f64;
        ss_rows += n_cols as f64 * (rm - grand).powi(2);
    }
    let ss_tot: f64 = cols
        .iter()
        .flat_map(|(_, v)| v.iter().take(n_rows))
        .map(|&x| (x - grand).powi(2))
        .sum();
    let ss_err = (ss_tot - ss_rows - ss_cols).max(0.0);
    let df_r = (n_rows - 1) as f64;
    let df_c = (n_cols - 1) as f64;
    let df_e = df_r * df_c;
    let ms_r = ss_rows / df_r;
    let ms_c = ss_cols / df_c;
    let ms_e = if df_e > 0.0 { ss_err / df_e } else { 0.0 };
    Ok(vec![
        vec![
            AnalysisCell::Header("변동 요인".into()),
            AnalysisCell::Header("제곱합".into()),
            AnalysisCell::Header("자유도".into()),
            AnalysisCell::Header("제곱 평균".into()),
            AnalysisCell::Header("F 비".into()),
        ],
        vec![
            AnalysisCell::Text("행".into()),
            AnalysisCell::Number(ss_rows),
            AnalysisCell::Number(df_r),
            AnalysisCell::Number(ms_r),
            AnalysisCell::Number(if ms_e > 0.0 { ms_r / ms_e } else { 0.0 }),
        ],
        vec![
            AnalysisCell::Text("열".into()),
            AnalysisCell::Number(ss_cols),
            AnalysisCell::Number(df_c),
            AnalysisCell::Number(ms_c),
            AnalysisCell::Number(if ms_e > 0.0 { ms_c / ms_e } else { 0.0 }),
        ],
        vec![
            AnalysisCell::Text("오차".into()),
            AnalysisCell::Number(ss_err),
            AnalysisCell::Number(df_e),
            AnalysisCell::Number(ms_e),
            AnalysisCell::Empty,
        ],
    ])
}

fn run_matrix(
    wb: &WorkbookEngine,
    req: &AnalysisRequest,
    is_corr: bool,
) -> Result<Vec<Vec<AnalysisCell>>, WhatIfError> {
    let series = read_rect_series(wb, &req.input_range, req.by_rows, req.labels)?;
    if series.is_empty() {
        return Err(WhatIfError::Invalid("입력 데이터가 비어 있습니다.".into()));
    }
    let mut rows = Vec::with_capacity(series.len() + 1);
    let mut hdr = vec![AnalysisCell::Empty];
    for (name, _) in &series {
        hdr.push(AnalysisCell::Header(name.clone()));
    }
    rows.push(hdr);
    for i in 0..series.len() {
        let mut row = vec![AnalysisCell::Header(series[i].0.clone())];
        for j in 0..series.len() {
            if j > i {
                row.push(AnalysisCell::Empty);
            } else {
                let v = if is_corr {
                    if i == j {
                        1.0
                    } else {
                        pearson_r(&series[i].1, &series[j].1)
                    }
                } else {
                    pop_cov(&series[i].1, &series[j].1)
                };
                row.push(AnalysisCell::Number(v));
            }
        }
        rows.push(row);
    }
    Ok(rows)
}

fn run_regression(
    wb: &WorkbookEngine,
    req: &AnalysisRequest,
) -> Result<Vec<Vec<AnalysisCell>>, WhatIfError> {
    let ys = read_rect_series(wb, &req.input_range, false, req.labels)?;
    let x_rect = req
        .input_range_2
        .as_ref()
        .ok_or_else(|| WhatIfError::Invalid("회귀 분석에는 X 범위가 필요합니다.".into()))?;
    let xs = read_rect_series(wb, x_rect, false, req.labels)?;
    if ys.len() != 1 || xs.is_empty() || xs.len() > MAX_REGRESSION_PREDICTORS {
        return Err(WhatIfError::Invalid(
            "회귀 분석 입력 범위가 올바르지 않습니다.".into(),
        ));
    }
    let y = &ys[0].1;
    let n = y.len();
    let p = xs.len();
    if n <= p + 1 || xs.iter().any(|(_, col)| col.len() != n) {
        return Err(WhatIfError::Invalid(
            "회귀 분석 관측 행 수가 일치하지 않거나 부족합니다.".into(),
        ));
    }
    let k = p + 1;
    let mut xtx = vec![vec![0.0; k]; k];
    let mut xty = vec![0.0; k];
    for (r, &yr) in y.iter().enumerate().take(n) {
        let mut row = Vec::with_capacity(k);
        row.push(1.0);
        for col in &xs {
            row.push(col.1[r]);
        }
        for i in 0..k {
            xty[i] += row[i] * yr;
            for j in 0..k {
                xtx[i][j] += row[i] * row[j];
            }
        }
    }
    let beta = solve_linear_system(xtx, xty).ok_or_else(|| {
        WhatIfError::Invalid("설명 변수가 다중공선성으로 특이 행렬입니다.".into())
    })?;
    let y_mean = mean(y);
    let mut ss_tot = 0.0;
    let mut ss_res = 0.0;
    for (r, &yr) in y.iter().enumerate().take(n) {
        let mut pred = beta[0];
        for j in 0..p {
            pred += beta[j + 1] * xs[j].1[r];
        }
        ss_tot += (yr - y_mean).powi(2);
        ss_res += (yr - pred).powi(2);
    }
    let r2 = if ss_tot > 0.0 {
        1.0 - ss_res / ss_tot
    } else {
        1.0
    };
    let mut rows = vec![
        vec![
            AnalysisCell::Header("회귀 통계량".into()),
            AnalysisCell::Header("값".into()),
        ],
        vec![
            AnalysisCell::Text("결정 계수 (R²)".into()),
            AnalysisCell::Number(r2),
        ],
        vec![
            AnalysisCell::Text("관측수".into()),
            AnalysisCell::Number(n as f64),
        ],
        vec![
            AnalysisCell::Header("변수".into()),
            AnalysisCell::Header("계수".into()),
        ],
        vec![
            AnalysisCell::Text("Y 절편".into()),
            AnalysisCell::Number(beta[0]),
        ],
    ];
    for (j, (name, _)) in xs.iter().enumerate() {
        rows.push(vec![
            AnalysisCell::Text(name.clone()),
            AnalysisCell::Number(beta[j + 1]),
        ]);
    }
    Ok(rows)
}

fn run_histogram(
    wb: &WorkbookEngine,
    req: &AnalysisRequest,
) -> Result<Vec<Vec<AnalysisCell>>, WhatIfError> {
    let data = read_rect_series(wb, &req.input_range, false, req.labels)?;
    let vals: Vec<f64> = data.into_iter().flat_map(|(_, v)| v).collect();
    if vals.is_empty() {
        return Err(WhatIfError::Invalid(
            "히스토그램 입력 데이터가 없습니다.".into(),
        ));
    }
    let mut bins: Vec<f64> = if let Some(ref b_rect) = req.input_range_2 {
        read_rect_series(wb, b_rect, false, req.labels)?
            .into_iter()
            .flat_map(|(_, v)| v)
            .collect()
    } else {
        let min_v = vals.iter().copied().fold(f64::INFINITY, f64::min);
        let max_v = vals.iter().copied().fold(f64::NEG_INFINITY, f64::max);
        let k = ((vals.len() as f64).sqrt().ceil() as usize).clamp(2, 20);
        let step = if (max_v - min_v).abs() < 1e-12 {
            1.0
        } else {
            (max_v - min_v) / k as f64
        };
        (0..=k).map(|i| min_v + step * i as f64).collect()
    };
    if bins.len() > MAX_ANALYSIS_BINS {
        return Err(WhatIfError::Limit(format!(
            "히스토그램 구간 수가 한도({MAX_ANALYSIS_BINS})를 초과했습니다."
        )));
    }
    bins.sort_by(f64::total_cmp);
    let mut counts = vec![0usize; bins.len() + 1];
    for &v in &vals {
        let idx = bins.iter().position(|&b| v <= b).unwrap_or(bins.len());
        counts[idx] += 1;
    }
    let mut rows = vec![vec![
        AnalysisCell::Header("구간".into()),
        AnalysisCell::Header("빈도".into()),
    ]];
    for (i, &b) in bins.iter().enumerate() {
        rows.push(vec![
            AnalysisCell::Number(b),
            AnalysisCell::Number(counts[i] as f64),
        ]);
    }
    rows.push(vec![
        AnalysisCell::Text("기타".into()),
        AnalysisCell::Number(counts[bins.len()] as f64),
    ]);
    Ok(rows)
}

fn run_moving_avg(
    wb: &WorkbookEngine,
    req: &AnalysisRequest,
) -> Result<Vec<Vec<AnalysisCell>>, WhatIfError> {
    let data = read_rect_series(wb, &req.input_range, req.by_rows, req.labels)?;
    let vals = data.into_iter().next().map(|(_, v)| v).unwrap_or_default();
    let k = req.interval.max(1);
    if vals.len() < k {
        return Err(WhatIfError::Invalid(
            "이동 평균 구간이 관측 수보다 큽니다.".into(),
        ));
    }
    let mut rows = vec![vec![
        AnalysisCell::Header("원본".into()),
        AnalysisCell::Header("예측".into()),
    ]];
    for i in 0..vals.len() {
        let pred = if i + 1 < k {
            AnalysisCell::Text("#N/A".into())
        } else {
            AnalysisCell::Number(mean(&vals[i + 1 - k..=i]))
        };
        rows.push(vec![AnalysisCell::Number(vals[i]), pred]);
    }
    Ok(rows)
}

fn run_exp_smoothing(
    wb: &WorkbookEngine,
    req: &AnalysisRequest,
) -> Result<Vec<Vec<AnalysisCell>>, WhatIfError> {
    let data = read_rect_series(wb, &req.input_range, req.by_rows, req.labels)?;
    let vals = data.into_iter().next().map(|(_, v)| v).unwrap_or_default();
    if vals.is_empty() || !(0.0..=1.0).contains(&req.damping) {
        return Err(WhatIfError::Invalid(
            "지수 평활법 입력 또는 감쇠 계수가 올바르지 않습니다.".into(),
        ));
    }
    let alpha = 1.0 - req.damping;
    let mut rows = vec![vec![
        AnalysisCell::Header("원본".into()),
        AnalysisCell::Header("예측".into()),
    ]];
    let mut prev_f = vals[0];
    rows.push(vec![
        AnalysisCell::Number(vals[0]),
        AnalysisCell::Text("#N/A".into()),
    ]);
    for &x in &vals[1..] {
        let next_f = alpha * x + req.damping * prev_f;
        rows.push(vec![AnalysisCell::Number(x), AnalysisCell::Number(prev_f)]);
        prev_f = next_f;
    }
    Ok(rows)
}

fn run_fourier(
    wb: &WorkbookEngine,
    req: &AnalysisRequest,
) -> Result<Vec<Vec<AnalysisCell>>, WhatIfError> {
    let data = read_rect_series(wb, &req.input_range, req.by_rows, req.labels)?;
    let vals = data.into_iter().next().map(|(_, v)| v).unwrap_or_default();
    let n = vals.len();
    if n == 0 || !n.is_power_of_two() || n > 4_096 {
        return Err(WhatIfError::Invalid(
            "푸리에 분석 입력 길이는 2의 거듭제곱(최대 4,096)이어야 합니다.".into(),
        ));
    }
    let sign = if req.inverse { 1.0 } else { -1.0 };
    let scale = if req.inverse { 1.0 / n as f64 } else { 1.0 };
    let mut rows = vec![vec![
        AnalysisCell::Header("실수부".into()),
        AnalysisCell::Header("허수부".into()),
    ]];
    for k in 0..n {
        let mut re = 0.0;
        let mut im = 0.0;
        for (t, &x) in vals.iter().enumerate() {
            let angle = sign * 2.0 * std::f64::consts::PI * (k * t) as f64 / n as f64;
            re += x * angle.cos();
            im += x * angle.sin();
        }
        rows.push(vec![
            AnalysisCell::Number(re * scale),
            AnalysisCell::Number(im * scale),
        ]);
    }
    Ok(rows)
}

fn run_random(req: &AnalysisRequest) -> Result<Vec<Vec<AnalysisCell>>, WhatIfError> {
    let vars = req.rand_vars.max(1);
    let count = req.rand_count.max(1);
    if vars > MAX_ANALYSIS_VARS || count > MAX_ANALYSIS_ROWS_OUT {
        return Err(WhatIfError::Limit(
            "난수 생성 크기가 허용 한도를 초과했습니다.".into(),
        ));
    }
    let mut state = req.rand_seed.unwrap_or(0xCAFE_BABE_1234_5678);
    let mut rows = Vec::with_capacity(count);
    for r in 0..count {
        let mut row = Vec::with_capacity(vars);
        for _ in 0..vars {
            let u = next_f64_01(&mut state);
            let v = match req.rand_dist.as_str() {
                "normal" => {
                    let u1 = u.max(1e-12);
                    let u2 = next_f64_01(&mut state);
                    let z = (-2.0 * u1.ln()).sqrt() * (2.0 * std::f64::consts::PI * u2).cos();
                    req.rand_param1 + req.rand_param2 * z
                }
                "bernoulli" => {
                    if u < req.rand_param1 {
                        1.0
                    } else {
                        0.0
                    }
                }
                "patterned" => req.rand_param1 + (r as f64) * req.rand_param3,
                _ => req.rand_param1 + u * (req.rand_param2 - req.rand_param1),
            };
            row.push(AnalysisCell::Number(v));
        }
        rows.push(row);
    }
    Ok(rows)
}

fn run_rank_percentile(
    wb: &WorkbookEngine,
    req: &AnalysisRequest,
) -> Result<Vec<Vec<AnalysisCell>>, WhatIfError> {
    let data = read_rect_series(wb, &req.input_range, req.by_rows, req.labels)?;
    let vals = data.into_iter().next().map(|(_, v)| v).unwrap_or_default();
    if vals.is_empty() {
        return Err(WhatIfError::Invalid(
            "순위와 백분율 입력 데이터가 없습니다.".into(),
        ));
    }
    let mut indexed: Vec<(usize, f64)> = vals.into_iter().enumerate().collect();
    indexed.sort_by(|a, b| b.1.total_cmp(&a.1));
    let n = indexed.len();
    let mut rows = vec![vec![
        AnalysisCell::Header("위치".into()),
        AnalysisCell::Header("값".into()),
        AnalysisCell::Header("순위".into()),
        AnalysisCell::Header("백분율".into()),
    ]];
    for (i, (orig, val)) in indexed.into_iter().enumerate() {
        let pct = if n <= 1 {
            1.0
        } else {
            (n - 1 - i) as f64 / (n - 1) as f64
        };
        rows.push(vec![
            AnalysisCell::Number((orig + 1) as f64),
            AnalysisCell::Number(val),
            AnalysisCell::Number((i + 1) as f64),
            AnalysisCell::Number(pct),
        ]);
    }
    Ok(rows)
}

fn run_sampling(
    wb: &WorkbookEngine,
    req: &AnalysisRequest,
) -> Result<Vec<Vec<AnalysisCell>>, WhatIfError> {
    let data = read_rect_series(wb, &req.input_range, req.by_rows, req.labels)?;
    let vals: Vec<f64> = data.into_iter().flat_map(|(_, v)| v).collect();
    if vals.is_empty() {
        return Err(WhatIfError::Invalid(
            "표본 추출 입력 데이터가 없습니다.".into(),
        ));
    }
    let mut rows = vec![vec![AnalysisCell::Header("표본".into())]];
    if req.sample_method.eq_ignore_ascii_case("random") {
        let mut state = req.rand_seed.unwrap_or(0x1234_5678_9ABC_DEF0);
        let cnt = req.sample_count.clamp(1, MAX_ANALYSIS_ROWS_OUT);
        for _ in 0..cnt {
            let idx = (xorshift64(&mut state) as usize) % vals.len();
            rows.push(vec![AnalysisCell::Number(vals[idx])]);
        }
    } else {
        let step = req.interval.max(1);
        for i in (step - 1..vals.len()).step_by(step) {
            rows.push(vec![AnalysisCell::Number(vals[i])]);
        }
    }
    Ok(rows)
}

fn two_sample_inputs(
    wb: &WorkbookEngine,
    req: &AnalysisRequest,
) -> Result<(Vec<f64>, Vec<f64>), WhatIfError> {
    let s1 = read_rect_series(wb, &req.input_range, false, req.labels)?;
    let r2 = req
        .input_range_2
        .as_ref()
        .ok_or_else(|| WhatIfError::Invalid("두 번째 변수 범위가 필요합니다.".into()))?;
    let s2 = read_rect_series(wb, r2, false, req.labels)?;
    let v1: Vec<f64> = s1.into_iter().flat_map(|(_, v)| v).collect();
    let v2: Vec<f64> = s2.into_iter().flat_map(|(_, v)| v).collect();
    if v1.len() < 2 || v2.len() < 2 {
        return Err(WhatIfError::Invalid(
            "각 집단에 최소 2개 관측값이 필요합니다.".into(),
        ));
    }
    Ok((v1, v2))
}

fn run_t_test(
    wb: &WorkbookEngine,
    req: &AnalysisRequest,
) -> Result<Vec<Vec<AnalysisCell>>, WhatIfError> {
    let (v1, v2) = two_sample_inputs(wb, req)?;
    let m1 = mean(&v1);
    let m2 = mean(&v2);
    let var1 = sample_var(&v1);
    let var2 = sample_var(&v2);
    let (t_stat, df) = match req.tool {
        AnalysisTool::TTestPaired => {
            if v1.len() != v2.len() {
                return Err(WhatIfError::Invalid(
                    "쌍체 t-검정은 두 범위 크기가 같아야 합니다.".into(),
                ));
            }
            let diffs: Vec<f64> = v1.iter().zip(&v2).map(|(a, b)| a - b).collect();
            let md = mean(&diffs);
            let sd = sample_var(&diffs).sqrt();
            let se = sd / (diffs.len() as f64).sqrt();
            let t = if se > 0.0 {
                (md - req.hypothesized_mean_diff) / se
            } else {
                0.0
            };
            (t, (diffs.len() - 1) as f64)
        }
        AnalysisTool::TTestEqual => {
            let n1 = v1.len() as f64;
            let n2 = v2.len() as f64;
            let df = n1 + n2 - 2.0;
            let sp2 = ((n1 - 1.0) * var1 + (n2 - 1.0) * var2) / df;
            let se = (sp2 * (1.0 / n1 + 1.0 / n2)).sqrt();
            let t = if se > 0.0 {
                (m1 - m2 - req.hypothesized_mean_diff) / se
            } else {
                0.0
            };
            (t, df)
        }
        _ => {
            let n1 = v1.len() as f64;
            let n2 = v2.len() as f64;
            let se2 = var1 / n1 + var2 / n2;
            let t = if se2 > 0.0 {
                (m1 - m2 - req.hypothesized_mean_diff) / se2.sqrt()
            } else {
                0.0
            };
            let num = se2 * se2;
            let den = (var1 / n1).powi(2) / (n1 - 1.0) + (var2 / n2).powi(2) / (n2 - 1.0);
            let df = if den > 0.0 { num / den } else { n1 + n2 - 2.0 };
            (t, df)
        }
    };
    Ok(vec![
        vec![
            AnalysisCell::Header("항목".into()),
            AnalysisCell::Header("변수 1".into()),
            AnalysisCell::Header("변수 2".into()),
        ],
        vec![
            AnalysisCell::Text("평균".into()),
            AnalysisCell::Number(m1),
            AnalysisCell::Number(m2),
        ],
        vec![
            AnalysisCell::Text("분산".into()),
            AnalysisCell::Number(var1),
            AnalysisCell::Number(var2),
        ],
        vec![
            AnalysisCell::Text("관측수".into()),
            AnalysisCell::Number(v1.len() as f64),
            AnalysisCell::Number(v2.len() as f64),
        ],
        vec![
            AnalysisCell::Text("자유도".into()),
            AnalysisCell::Number(df),
            AnalysisCell::Empty,
        ],
        vec![
            AnalysisCell::Text("t 통계량".into()),
            AnalysisCell::Number(t_stat),
            AnalysisCell::Empty,
        ],
    ])
}

fn run_f_test(
    wb: &WorkbookEngine,
    req: &AnalysisRequest,
) -> Result<Vec<Vec<AnalysisCell>>, WhatIfError> {
    let (v1, v2) = two_sample_inputs(wb, req)?;
    let var1 = sample_var(&v1);
    let var2 = sample_var(&v2);
    let f = if var2 > 0.0 { var1 / var2 } else { 0.0 };
    Ok(vec![
        vec![
            AnalysisCell::Header("항목".into()),
            AnalysisCell::Header("변수 1".into()),
            AnalysisCell::Header("변수 2".into()),
        ],
        vec![
            AnalysisCell::Text("평균".into()),
            AnalysisCell::Number(mean(&v1)),
            AnalysisCell::Number(mean(&v2)),
        ],
        vec![
            AnalysisCell::Text("분산".into()),
            AnalysisCell::Number(var1),
            AnalysisCell::Number(var2),
        ],
        vec![
            AnalysisCell::Text("F 비".into()),
            AnalysisCell::Number(f),
            AnalysisCell::Empty,
        ],
    ])
}

fn run_z_test(
    wb: &WorkbookEngine,
    req: &AnalysisRequest,
) -> Result<Vec<Vec<AnalysisCell>>, WhatIfError> {
    let (v1, v2) = two_sample_inputs(wb, req)?;
    if req.variance1 <= 0.0 || req.variance2 <= 0.0 {
        return Err(WhatIfError::Invalid(
            "z-검정의 알려진 분산은 양수여야 합니다.".into(),
        ));
    }
    let m1 = mean(&v1);
    let m2 = mean(&v2);
    let se = (req.variance1 / v1.len() as f64 + req.variance2 / v2.len() as f64).sqrt();
    let z = if se > 0.0 {
        (m1 - m2 - req.hypothesized_mean_diff) / se
    } else {
        0.0
    };
    let p_two = 2.0 * (1.0 - normal_cdf(z.abs()));
    Ok(vec![
        vec![
            AnalysisCell::Header("항목".into()),
            AnalysisCell::Header("변수 1".into()),
            AnalysisCell::Header("변수 2".into()),
        ],
        vec![
            AnalysisCell::Text("평균".into()),
            AnalysisCell::Number(m1),
            AnalysisCell::Number(m2),
        ],
        vec![
            AnalysisCell::Text("z 통계량".into()),
            AnalysisCell::Number(z),
            AnalysisCell::Empty,
        ],
        vec![
            AnalysisCell::Text("P(Z<=z) 양측 검정".into()),
            AnalysisCell::Number(p_two),
            AnalysisCell::Empty,
        ],
    ])
}
