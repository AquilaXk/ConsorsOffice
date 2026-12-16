//! 데이터 분석 확장 도구 5종 (PD-483): 푸리에 분석(Radix-2 FFT/역변환), 난수 생성(7분포·시드 PRNG),
//! 순위 및 백분율, 표본 추출, z-검정.
//!
//! 3단계 재사용 판단:
//! (1) 외부 통계/FFT 크레이트 불필요,
//! (2) 기존 `consorsoffice-sheet::functions_dist::dist_value`(`NORM.DIST`, `NORM.S.INV`) 재사용,
//! (3) 5종 분석 도구 표 조립, Cooley-Tukey Radix-2 FFT, SplitMix64 시드 PRNG 및 Fail-Closed 경계 검증만 작성한다.

use super::{
    check_alpha, check_cancel, extract_aligned_series, extract_series, extract_single_series, mean,
    read_rect_eval, to_number, AnalysisCell, AnalysisOutput, AnalysisRequest, MAX_ANALYSIS_CELLS,
    MAX_ANALYSIS_ROWS_OUT, MAX_ANALYSIS_VARS,
};
use crate::functions_dist::dist_value;
use crate::whatif::WhatIfError;
use crate::{EvaluatedCellValue, WorkbookEngine};
use std::f64::consts::PI;
use std::sync::atomic::AtomicBool;

pub const MAX_FFT_LEN: usize = 4_096;
pub const MAX_BINOMIAL_TRIALS: usize = 10_000;
pub const MAX_POISSON_LAMBDA: f64 = 10_000.0;
pub const MAX_SAMPLE_COUNT: usize = MAX_ANALYSIS_ROWS_OUT - 1;

fn h(s: impl Into<String>) -> AnalysisCell {
    AnalysisCell::Header(s.into())
}

fn t(s: impl Into<String>) -> AnalysisCell {
    AnalysisCell::Text(s.into())
}

fn n(v: f64) -> AnalysisCell {
    if v.is_finite() {
        AnalysisCell::Number(v)
    } else {
        AnalysisCell::Text("#NUM!".into())
    }
}

fn norm_s_cdf(z: f64) -> Result<f64, WhatIfError> {
    dist_value("NORM.DIST", &[z, 0.0, 1.0, 1.0])
        .map_err(|_| WhatIfError::Invalid("정규 분포 계산에 실패했습니다.".into()))
}

fn norm_s_inv(p: f64) -> Result<f64, WhatIfError> {
    dist_value("NORM.S.INV", &[p])
        .map_err(|_| WhatIfError::Invalid("정규 기각치 계산에 실패했습니다.".into()))
}

// ---- Deterministic PRNG (SplitMix64) for seeded reproducible random generation / sampling

struct SplitMix64(u64);

impl SplitMix64 {
    fn new(seed: u64) -> Self {
        Self(seed)
    }

    fn next_u64(&mut self) -> u64 {
        self.0 = self.0.wrapping_add(0x9E37_79B9_7F4A_7C15);
        let mut z = self.0;
        z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
        z ^ (z >> 31)
    }

    /// Uniform in `(0, 1)` (open interval so `ln()` never sees `0.0`).
    fn next_f64_open(&mut self) -> f64 {
        let bits = self.next_u64() >> 11; // 53 bits
        (bits as f64 + 0.5) * (1.0 / ((1u64 << 53) as f64))
    }

    /// Standard normal via Box-Muller transform.
    fn next_normal(&mut self) -> f64 {
        let u1 = self.next_f64_open();
        let u2 = self.next_f64_open();
        (-2.0 * u1.ln()).sqrt() * (2.0 * PI * u2).cos()
    }
}

fn default_seed() -> u64 {
    use std::time::{SystemTime, UNIX_EPOCH};
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0x51A7_E026_1234_5678, |d| {
            d.as_secs().wrapping_mul(1_000_000_007) ^ u64::from(d.subsec_nanos())
        })
}

// ---- 3. 푸리에 분석 (Fourier Analysis — Radix-2 Cooley-Tukey FFT)

fn parse_complex_cell(v: &EvaluatedCellValue) -> Result<(f64, f64), WhatIfError> {
    match v {
        EvaluatedCellValue::Number(x) if x.is_finite() => Ok((*x, 0.0)),
        EvaluatedCellValue::Number(_) => Err(WhatIfError::Invalid(
            "푸리에 분석 입력에 유한하지 않은 숫자가 있습니다.".into(),
        )),
        EvaluatedCellValue::Text(raw) => parse_complex_str(raw.trim()),
        EvaluatedCellValue::Empty => Err(WhatIfError::Invalid(
            "푸리에 분석 입력 범위에 빈 셀이 없어야 합니다.".into(),
        )),
        _ => Err(WhatIfError::Invalid(
            "푸리에 분석 입력은 실수 또는 복소수(a+bi)여야 합니다.".into(),
        )),
    }
}

fn parse_complex_str(s: &str) -> Result<(f64, f64), WhatIfError> {
    if s.is_empty() {
        return Err(WhatIfError::Invalid(
            "푸리에 분석 입력 범위에 빈 값이 있습니다.".into(),
        ));
    }
    let clean: String = s.chars().filter(|c| !c.is_whitespace()).collect();
    if let Ok(re) = clean.parse::<f64>() {
        if re.is_finite() {
            return Ok((re, 0.0));
        }
    }
    let Some(body) = clean.strip_suffix('i').or_else(|| clean.strip_suffix('j')) else {
        return Err(WhatIfError::Invalid(format!(
            "복소수 형식이 올바르지 않습니다: '{s}'"
        )));
    };
    if body.is_empty() || body == "+" {
        return Ok((0.0, 1.0));
    }
    if body == "-" {
        return Ok((0.0, -1.0));
    }
    // Find split between real and imaginary part: last '+' or '-' not preceded by 'e'/'E' at index > 0.
    let bytes = body.as_bytes();
    let mut split_at = None;
    for idx in (1..bytes.len()).rev() {
        if (bytes[idx] == b'+' || bytes[idx] == b'-')
            && bytes[idx - 1] != b'e'
            && bytes[idx - 1] != b'E'
        {
            split_at = Some(idx);
            break;
        }
    }
    if let Some(pos) = split_at {
        let re = body[..pos]
            .parse::<f64>()
            .ok()
            .filter(|x| x.is_finite())
            .ok_or_else(|| WhatIfError::Invalid(format!("복소수 실수부 오류: '{s}'")))?;
        let im_str = &body[pos..];
        let im = if im_str == "+" {
            1.0
        } else if im_str == "-" {
            -1.0
        } else {
            im_str
                .parse::<f64>()
                .ok()
                .filter(|x| x.is_finite())
                .ok_or_else(|| WhatIfError::Invalid(format!("복소수 허수부 오류: '{s}'")))?
        };
        Ok((re, im))
    } else {
        let im = body
            .parse::<f64>()
            .ok()
            .filter(|x| x.is_finite())
            .ok_or_else(|| WhatIfError::Invalid(format!("복소수 허수부 오류: '{s}'")))?;
        Ok((0.0, im))
    }
}

fn format_complex(re: f64, im: f64) -> String {
    let clean = |v: f64| {
        let rounded = (v * 1e12).round() / 1e12;
        if rounded.abs() < 1e-12 {
            0.0
        } else {
            rounded
        }
    };
    let r = clean(re);
    let i = clean(im);
    if i == 0.0 {
        format!("{r}")
    } else if r == 0.0 {
        format!("{i}i")
    } else if i > 0.0 {
        format!("{r}+{i}i")
    } else {
        format!("{r}{i}i")
    }
}

/// In-place iterative Radix-2 Cooley-Tukey FFT. `len` must be a power of 2 >= 2.
fn fft_in_place(re: &mut [f64], im: &mut [f64], inverse: bool) {
    let n = re.len();
    // Bit-reversal permutation
    let mut j = 0usize;
    for i in 1..n {
        let mut bit = n >> 1;
        while j & bit != 0 {
            j ^= bit;
            bit >>= 1;
        }
        j ^= bit;
        if i < j {
            re.swap(i, j);
            im.swap(i, j);
        }
    }
    let sign = if inverse { 1.0 } else { -1.0 };
    let mut len = 2usize;
    while len <= n {
        let ang = sign * 2.0 * PI / len as f64;
        let wlen_re = ang.cos();
        let wlen_im = ang.sin();
        let half = len >> 1;
        for start in (0..n).step_by(len) {
            let mut w_re = 1.0;
            let mut w_im = 0.0;
            for k in 0..half {
                let u_re = re[start + k];
                let u_im = im[start + k];
                let v_re = re[start + k + half] * w_re - im[start + k + half] * w_im;
                let v_im = re[start + k + half] * w_im + im[start + k + half] * w_re;
                re[start + k] = u_re + v_re;
                im[start + k] = u_im + v_im;
                re[start + k + half] = u_re - v_re;
                im[start + k + half] = u_im - v_im;
                let next_re = w_re * wlen_re - w_im * wlen_im;
                w_im = w_re * wlen_im + w_im * wlen_re;
                w_re = next_re;
            }
        }
        len <<= 1;
    }
    if inverse {
        let inv_n = 1.0 / n as f64;
        for k in 0..n {
            re[k] *= inv_n;
            im[k] *= inv_n;
        }
    }
}

pub(super) fn fourier(
    wb: &WorkbookEngine,
    req: &AnalysisRequest,
    cancel: Option<&AtomicBool>,
) -> Result<AnalysisOutput, WhatIfError> {
    let grid = read_rect_eval(wb, &req.input_range, cancel)?;
    let nrows = grid.len();
    let ncols = grid.first().map_or(0, Vec::len);
    if nrows > 1 && ncols > 1 {
        return Err(WhatIfError::Invalid(
            "푸리에 분석은 단일 행 또는 단일 열 범위만 지원합니다.".into(),
        ));
    }
    let mut flat: Vec<&EvaluatedCellValue> = Vec::with_capacity(nrows * ncols);
    for row in &grid {
        for cell in row {
            flat.push(cell);
        }
    }
    let start = usize::from(req.labels);
    if flat.len() <= start {
        return Err(WhatIfError::Invalid(
            "푸리에 분석 입력이 비어 있습니다.".into(),
        ));
    }
    let data = &flat[start..];
    let len = data.len();
    if !(2..=MAX_FFT_LEN).contains(&len) || !len.is_power_of_two() {
        return Err(WhatIfError::Invalid(format!(
            "푸리에 분석 데이터 개수({len})는 2~{MAX_FFT_LEN} 사이의 2의 거듭제곱이어야 합니다."
        )));
    }
    let mut re = Vec::with_capacity(len);
    let mut im = Vec::with_capacity(len);
    for cell in data {
        let (r, i) = parse_complex_cell(cell)?;
        re.push(r);
        im.push(i);
    }
    check_cancel(cancel)?;
    fft_in_place(&mut re, &mut im, req.inverse);

    let mut rows = vec![vec![h("푸리에 분석"), h("실수부"), h("허수부"), h("크기")]];
    for k in 0..len {
        let r = if re[k].abs() < 1e-12 { 0.0 } else { re[k] };
        let i = if im[k].abs() < 1e-12 { 0.0 } else { im[k] };
        let mag = r.hypot(i);
        rows.push(vec![
            if i == 0.0 {
                n(r)
            } else {
                t(format_complex(r, i))
            },
            n(r),
            n(i),
            n(mag),
        ]);
    }
    Ok(AnalysisOutput {
        title: if req.inverse {
            "푸리에 역변환".into()
        } else {
            "푸리에 분석".into()
        },
        rows,
        chart_hint: None,
    })
}

// ---- 4. 난수 생성 (Random Number Generation)

fn sample_poisson(rng: &mut SplitMix64, lambda: f64) -> f64 {
    if lambda <= 30.0 {
        let limit = (-lambda).exp();
        let mut k = 0u64;
        let mut prod = 1.0;
        loop {
            k += 1;
            prod *= rng.next_f64_open();
            if prod <= limit {
                return (k - 1) as f64;
            }
        }
    }
    // PTRS rejection / normal approximation for larger lambda (exact nonnegative integer).
    let z = (lambda + lambda.sqrt() * rng.next_normal()).round();
    z.max(0.0)
}

pub(super) fn random_number(
    wb: &WorkbookEngine,
    req: &AnalysisRequest,
    cancel: Option<&AtomicBool>,
) -> Result<AnalysisOutput, WhatIfError> {
    let vars = req.rand_vars;
    let count = req.rand_count;
    if !(1..=MAX_ANALYSIS_VARS).contains(&vars) {
        return Err(WhatIfError::Invalid(format!(
            "변수 개수는 1~{MAX_ANALYSIS_VARS} 사이의 정수여야 합니다."
        )));
    }
    if !(1..=MAX_ANALYSIS_ROWS_OUT - 1).contains(&count) {
        return Err(WhatIfError::Invalid(format!(
            "난수 개수는 1~{} 사이의 정수여야 합니다.",
            MAX_ANALYSIS_ROWS_OUT - 1
        )));
    }
    if vars.saturating_mul(count) > MAX_ANALYSIS_CELLS {
        return Err(WhatIfError::Limit(format!(
            "생성 셀 수({})가 허용 상한({MAX_ANALYSIS_CELLS})을 초과했습니다.",
            vars.saturating_mul(count)
        )));
    }

    let seed = req.rand_seed.unwrap_or_else(default_seed);
    let mut rng = SplitMix64::new(seed);
    let dist = req.rand_dist.trim();

    let mut discrete_table: Vec<(f64, f64)> = Vec::new();
    if dist == "discrete" {
        let grid = read_rect_eval(wb, &req.input_range, cancel)?;
        let ncols = grid.first().map_or(0, Vec::len);
        if ncols != 2 || grid.is_empty() {
            return Err(WhatIfError::Invalid(
                "불연속 분포의 값 및 확률 입력 범위는 2열(값, 확률)이어야 합니다.".into(),
            ));
        }
        let mut cum = 0.0;
        for row in &grid {
            let (Some(val), Some(prob)) = (to_number(&row[0])?, to_number(&row[1])?) else {
                return Err(WhatIfError::Invalid(
                    "불연속 분포 표에 빈 셀이 없어야 합니다.".into(),
                ));
            };
            if !prob.is_finite() || prob < 0.0 {
                return Err(WhatIfError::Invalid(
                    "불연속 분포 확률은 0 이상의 수여야 합니다.".into(),
                ));
            }
            cum += prob;
            discrete_table.push((val, cum));
        }
        if (cum - 1.0).abs() > 1e-5 {
            return Err(WhatIfError::Invalid(format!(
                "불연속 분포 확률의 합({cum:.6})이 1이어야 합니다."
            )));
        }
        if let Some(last) = discrete_table.last_mut() {
            last.1 = 1.0;
        }
    }

    // Validate distribution parameters fail-closed before generating.
    let (p1, p2, p3) = (req.rand_param1, req.rand_param2, req.rand_param3);
    match dist {
        "uniform" => {
            if !p1.is_finite() || !p2.is_finite() || p1 >= p2 {
                return Err(WhatIfError::Invalid(
                    "균등 분포의 시작 값은 끝 값보다 작아야 합니다.".into(),
                ));
            }
        }
        "normal" => {
            if !p1.is_finite() || !p2.is_finite() || p2 <= 0.0 {
                return Err(WhatIfError::Invalid(
                    "정규 분포의 표준 편차는 0보다 커야 합니다.".into(),
                ));
            }
        }
        "bernoulli" => {
            if !p1.is_finite() || !(0.0..=1.0).contains(&p1) {
                return Err(WhatIfError::Invalid(
                    "베르누이 확률 p는 0에서 1 사이여야 합니다.".into(),
                ));
            }
        }
        "binomial" => {
            if !p1.is_finite() || !(0.0..=1.0).contains(&p1) {
                return Err(WhatIfError::Invalid(
                    "이항 분포 확률 p는 0에서 1 사이여야 합니다.".into(),
                ));
            }
            if !p2.is_finite() || p2 < 1.0 || p2.fract() != 0.0 || p2 > MAX_BINOMIAL_TRIALS as f64 {
                return Err(WhatIfError::Invalid(format!(
                    "이항 분포 시행 횟수는 1~{MAX_BINOMIAL_TRIALS} 정수여야 합니다."
                )));
            }
        }
        "poisson" => {
            if !p1.is_finite() || p1 <= 0.0 || p1 > MAX_POISSON_LAMBDA {
                return Err(WhatIfError::Invalid(format!(
                    "푸아송 람다는 0보다 크고 {MAX_POISSON_LAMBDA} 이하여야 합니다."
                )));
            }
        }
        "patterned" => {
            if !p1.is_finite() || !p2.is_finite() || !p3.is_finite() || p3 == 0.0 {
                return Err(WhatIfError::Invalid(
                    "패턴 분포의 시작·끝·단계 값을 올바르게 입력하세요.".into(),
                ));
            }
            if (p2 - p1) * p3 < 0.0 {
                return Err(WhatIfError::Invalid(
                    "패턴 분포의 단계 부호가 시작-끝 방향과 일치해야 합니다.".into(),
                ));
            }
        }
        "discrete" => {}
        _ => {
            return Err(WhatIfError::Invalid(format!(
                "지원하지 않는 난수 분포입니다: '{dist}'"
            )));
        }
    }

    let mut cols: Vec<Vec<f64>> = vec![Vec::with_capacity(count); vars];
    for col in &mut cols {
        check_cancel(cancel)?;
        if dist == "patterned" {
            let mut cur = p1;
            let mut produced = 0usize;
            while produced < count {
                col.push(cur);
                produced += 1;
                cur += p3;
                if (p3 > 0.0 && cur > p2 + 1e-12) || (p3 < 0.0 && cur < p2 - 1e-12) {
                    cur = p1;
                }
            }
            continue;
        }
        for _ in 0..count {
            let v = match dist {
                "uniform" => p1 + (p2 - p1) * rng.next_f64_open(),
                "normal" => p1 + p2 * rng.next_normal(),
                "bernoulli" => f64::from(rng.next_f64_open() < p1),
                "binomial" => {
                    let trials = p2 as usize;
                    let mut succ = 0usize;
                    for _ in 0..trials {
                        if rng.next_f64_open() < p1 {
                            succ += 1;
                        }
                    }
                    succ as f64
                }
                "poisson" => sample_poisson(&mut rng, p1),
                "discrete" => {
                    let u = rng.next_f64_open();
                    discrete_table
                        .iter()
                        .find(|&&(_, cum)| u <= cum)
                        .map_or(discrete_table[discrete_table.len() - 1].0, |&(val, _)| val)
                }
                _ => 0.0,
            };
            col.push(v);
        }
    }

    let mut rows = Vec::with_capacity(count + 1);
    rows.push((1..=vars).map(|i| h(format!("변수 {i}"))).collect());
    for r in 0..count {
        rows.push(cols.iter().map(|col| n(col[r])).collect());
    }
    Ok(AnalysisOutput {
        title: "난수 생성".into(),
        rows,
        chart_hint: None,
    })
}

// ---- 5. 순위 및 백분율 (Rank and Percentile)

pub(super) fn rank_percentile(
    wb: &WorkbookEngine,
    req: &AnalysisRequest,
    cancel: Option<&AtomicBool>,
) -> Result<AnalysisOutput, WhatIfError> {
    let series = extract_series(wb, &req.input_range, req.by_rows, req.labels, cancel)?;
    if series.is_empty() {
        return Err(WhatIfError::Invalid("입력 데이터가 비어 있습니다.".into()));
    }
    let mut rows: Vec<Vec<AnalysisCell>> = Vec::new();
    for (idx, s) in series.iter().enumerate() {
        check_cancel(cancel)?;
        if s.values.is_empty() {
            return Err(WhatIfError::Invalid(format!(
                "'{}'에 숫자가 없습니다.",
                s.label
            )));
        }
        if idx > 0 {
            rows.push(vec![]);
        }
        rows.push(vec![h("위치"), h(s.label.clone()), h("순위"), h("백분율")]);
        let mut items: Vec<(usize, f64)> = s
            .values
            .iter()
            .enumerate()
            .map(|(i, &v)| (i + 1, v))
            .collect();
        items.sort_by(|a, b| b.1.total_cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
        let total = items.len();
        let mut current_rank = 1usize;
        for (pos, &(orig_idx, val)) in items.iter().enumerate() {
            if pos > 0 && (val - items[pos - 1].1).abs() > 0.0 {
                current_rank = pos + 1;
            }
            let pct = if total <= 1 {
                1.0
            } else {
                (total - current_rank) as f64 / (total - 1) as f64
            };
            rows.push(vec![
                n(orig_idx as f64),
                n(val),
                n(current_rank as f64),
                n((pct * 10_000.0).round() / 10_000.0),
            ]);
        }
    }
    Ok(AnalysisOutput {
        title: "순위 및 백분율".into(),
        rows,
        chart_hint: None,
    })
}

// ---- 6. 표본 추출 (Sampling — Periodic & Random)

pub(super) fn sampling(
    wb: &WorkbookEngine,
    req: &AnalysisRequest,
    cancel: Option<&AtomicBool>,
) -> Result<AnalysisOutput, WhatIfError> {
    let aligned = extract_aligned_series(wb, &req.input_range, false, req.labels, cancel)?;
    let mut population: Vec<f64> = Vec::new();
    for s in aligned {
        for v in s.values.into_iter().flatten() {
            population.push(v);
        }
    }
    if population.is_empty() {
        return Err(WhatIfError::Invalid(
            "표본 추출 입력 범위에 숫자가 없습니다.".into(),
        ));
    }
    let method = req.sample_method.trim();
    let mut out_vals: Vec<f64> = Vec::new();
    match method {
        "periodic" => {
            let period = req.interval;
            if period == 0 || period > population.len() {
                return Err(WhatIfError::Invalid(format!(
                    "주기({period})는 1에서 데이터 개수({}) 사이여야 합니다.",
                    population.len()
                )));
            }
            let expected = population.len() / period;
            if expected > MAX_SAMPLE_COUNT {
                return Err(WhatIfError::Limit(format!(
                    "표본 수({expected})가 허용 상한({MAX_SAMPLE_COUNT})을 초과했습니다."
                )));
            }
            let mut idx = period - 1;
            while idx < population.len() {
                out_vals.push(population[idx]);
                idx += period;
            }
        }
        "random" => {
            let count = req.sample_count;
            if !(1..=MAX_SAMPLE_COUNT).contains(&count) {
                return Err(WhatIfError::Invalid(format!(
                    "표본 수는 1~{MAX_SAMPLE_COUNT} 사이의 정수여야 합니다."
                )));
            }
            let mut rng = SplitMix64::new(req.rand_seed.unwrap_or_else(default_seed));
            let len = population.len();
            out_vals.reserve(count);
            for _ in 0..count {
                let pick = (rng.next_u64() as usize) % len;
                out_vals.push(population[pick]);
            }
        }
        _ => {
            return Err(WhatIfError::Invalid(format!(
                "지원하지 않는 표본 추출 방법입니다: '{method}'"
            )));
        }
    }
    let mut rows = Vec::with_capacity(out_vals.len() + 1);
    rows.push(vec![h("표본 추출")]);
    for v in out_vals {
        rows.push(vec![n(v)]);
    }
    Ok(AnalysisOutput {
        title: "표본 추출".into(),
        rows,
        chart_hint: None,
    })
}

// ---- 7. z-검정: 평균에 대한 두 집단 (z-Test: Two Sample for Means)

pub(super) fn z_test(
    wb: &WorkbookEngine,
    req: &AnalysisRequest,
    cancel: Option<&AtomicBool>,
) -> Result<AnalysisOutput, WhatIfError> {
    let alpha = check_alpha(req.alpha)?;
    let var1 = req.variance1;
    let var2 = req.variance2;
    if !var1.is_finite() || var1 <= 0.0 || !var2.is_finite() || var2 <= 0.0 {
        return Err(WhatIfError::Invalid(
            "변수 1·변수 2의 기지 분산은 0보다 큰 유한한 수여야 합니다.".into(),
        ));
    }
    if !req.hypothesized_mean_diff.is_finite() {
        return Err(WhatIfError::Invalid(
            "가설 평균차는 유한한 수여야 합니다.".into(),
        ));
    }
    let rect2 = req
        .input_range_2
        .as_ref()
        .ok_or_else(|| WhatIfError::Invalid("변수 2 입력 범위를 지정하세요.".into()))?;
    let s1 = extract_single_series(wb, &req.input_range, req.labels, "변수 1", cancel)?;
    let s2 = extract_single_series(wb, rect2, req.labels, "변수 2", cancel)?;
    if s1.values.is_empty() || s2.values.is_empty() {
        return Err(WhatIfError::Invalid(
            "z-검정에는 각 변수에 최소 1개의 숫자가 필요합니다.".into(),
        ));
    }
    let n1 = s1.values.len() as f64;
    let n2 = s2.values.len() as f64;
    let m1 = mean(&s1.values);
    let m2 = mean(&s2.values);
    let se = (var1 / n1 + var2 / n2).sqrt();
    if se <= 0.0 || !se.is_finite() {
        return Err(WhatIfError::Invalid(
            "표준 오차를 계산할 수 없습니다.".into(),
        ));
    }
    let z = ((m1 - m2) - req.hypothesized_mean_diff) / se;
    let p_one = (1.0 - norm_s_cdf(z.abs())?).max(0.0);
    let p_two = (2.0 * p_one).min(1.0);
    let z_crit_one = norm_s_inv(1.0 - alpha)?;
    let z_crit_two = norm_s_inv(1.0 - alpha / 2.0)?;

    let rows = vec![
        vec![h("z-검정: 평균에 대한 두 집단"), h(s1.label), h(s2.label)],
        vec![t("평균"), n(m1), n(m2)],
        vec![t("기지 분산"), n(var1), n(var2)],
        vec![t("관측 수"), n(n1), n(n2)],
        vec![t("가설 평균차"), n(req.hypothesized_mean_diff)],
        vec![t("z"), n(z)],
        vec![t("P(Z<=z) 단측"), n(p_one)],
        vec![t("z 기각치 단측"), n(z_crit_one)],
        vec![t("P(Z<=z) 양측"), n(p_two)],
        vec![t("z 기각치 양측"), n(z_crit_two)],
    ];
    Ok(AnalysisOutput {
        title: "z-검정".into(),
        rows,
        chart_hint: None,
    })
}
