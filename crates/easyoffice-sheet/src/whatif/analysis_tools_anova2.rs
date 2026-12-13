//! 이원 분산 분석 2종 (PD-483): 반복 있는 이원 배치법, 반복 없는 이원 배치법.

use super::{
    check_alpha, check_cancel, f_dist_rt, f_inv_rt, label_text, mean, read_rect_eval,
    sample_variance, to_number, AnalysisCell, AnalysisOutput, AnalysisRequest, MAX_ANALYSIS_VARS,
};
use crate::whatif::WhatIfError;
use crate::WorkbookEngine;
use std::sync::atomic::AtomicBool;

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

pub(super) fn anova_two_replication(
    wb: &WorkbookEngine,
    req: &AnalysisRequest,
    cancel: Option<&AtomicBool>,
) -> Result<AnalysisOutput, WhatIfError> {
    let alpha = check_alpha(req.alpha)?;
    let m = req.rows_per_sample;
    if m < 2 {
        return Err(WhatIfError::Invalid(
            "행당 표본 수는 2 이상의 정수여야 합니다.".into(),
        ));
    }
    let grid = read_rect_eval(wb, &req.input_range, cancel)?;
    let nrows = grid.len();
    let ncols = grid.first().map_or(0, Vec::len);
    if nrows < 1 + 2 * m || ncols < 3 {
        return Err(WhatIfError::Invalid(
            "반복 있는 이원 분산 분석에는 열 이름표, 행 이름표 및 최소 2개 표본 그룹·2개 열이 필요합니다.".into(),
        ));
    }
    let data_rows = nrows - 1;
    if data_rows % m != 0 {
        return Err(WhatIfError::Invalid(format!(
            "데이터 행 수({data_rows})가 행당 표본 수({m})의 정수 배수여야 합니다."
        )));
    }
    let a = data_rows / m;
    let b = ncols - 1;
    if a > MAX_ANALYSIS_VARS || b > MAX_ANALYSIS_VARS {
        return Err(WhatIfError::Limit(format!(
            "요인 수준 수({a}×{b})가 허용 상한({MAX_ANALYSIS_VARS})을 초과했습니다."
        )));
    }

    let col_labels: Vec<String> = (0..b)
        .map(|j| label_text(&grid[0][j + 1], format!("열 {}", j + 1)))
        .collect();
    let mut row_labels = Vec::with_capacity(a);
    let mut cell_vals: Vec<Vec<Vec<f64>>> = vec![vec![Vec::with_capacity(m); b]; a];
    let mut grand_sum = 0.0;
    let total_n = a * b * m;

    for (i, group_cells) in cell_vals.iter_mut().enumerate() {
        check_cancel(cancel)?;
        let base_r = 1 + i * m;
        row_labels.push(label_text(&grid[base_r][0], format!("표본 {}", i + 1)));
        for k in 0..m {
            let row = &grid[base_r + k];
            for (j, slot) in group_cells.iter_mut().enumerate() {
                let Some(val) = to_number(&row[j + 1])? else {
                    return Err(WhatIfError::Invalid(
                        "반복 있는 이원 분산 분석 입력 범위에 빈 셀이 없어야 합니다.".into(),
                    ));
                };
                slot.push(val);
                grand_sum += val;
            }
        }
    }

    let grand_mean = grand_sum / total_n as f64;
    let mut row_means = vec![0.0; a];
    let mut col_means = vec![0.0; b];
    let mut cell_means = vec![vec![0.0; b]; a];
    let mut cell_sums = vec![vec![0.0; b]; a];
    let mut cell_vars = vec![vec![0.0; b]; a];

    for i in 0..a {
        let mut rsum = 0.0;
        for j in 0..b {
            let s: f64 = cell_vals[i][j].iter().sum();
            let mu = s / m as f64;
            cell_sums[i][j] = s;
            cell_means[i][j] = mu;
            cell_vars[i][j] = sample_variance(&cell_vals[i][j], mu);
            rsum += s;
            col_means[j] += s;
        }
        row_means[i] = rsum / (b * m) as f64;
    }
    for cm in &mut col_means {
        *cm /= (a * m) as f64;
    }

    let ss_row: f64 = (b * m) as f64
        * row_means
            .iter()
            .map(|&rm| (rm - grand_mean).powi(2))
            .sum::<f64>();
    let ss_col: f64 = (a * m) as f64
        * col_means
            .iter()
            .map(|&cm| (cm - grand_mean).powi(2))
            .sum::<f64>();
    let mut ss_inter = 0.0;
    let mut ss_within = 0.0;
    for i in 0..a {
        for j in 0..b {
            let dev = cell_means[i][j] - row_means[i] - col_means[j] + grand_mean;
            ss_inter += (m as f64) * dev * dev;
            for &x in &cell_vals[i][j] {
                let d = x - cell_means[i][j];
                ss_within += d * d;
            }
        }
    }
    let ss_total = ss_row + ss_col + ss_inter + ss_within;

    let df_row = (a - 1) as f64;
    let df_col = (b - 1) as f64;
    let df_inter = ((a - 1) * (b - 1)) as f64;
    let df_within = (a * b * (m - 1)) as f64;
    let df_total = (total_n - 1) as f64;

    let ms_row = ss_row / df_row;
    let ms_col = ss_col / df_col;
    let ms_inter = ss_inter / df_inter;
    let ms_within = ss_within / df_within;

    let anova_stats = |ms: f64, df1: f64| -> Result<(f64, f64, f64), WhatIfError> {
        let f_val = if ms_within > 0.0 {
            ms / ms_within
        } else {
            f64::NAN
        };
        let p_val = if f_val.is_finite() {
            f_dist_rt(f_val, df1, df_within)?
        } else {
            f64::NAN
        };
        let f_crit = f_inv_rt(alpha, df1, df_within)?;
        Ok((f_val, p_val, f_crit))
    };
    let (f_row, p_row, fc_row) = anova_stats(ms_row, df_row)?;
    let (f_col, p_col, fc_col) = anova_stats(ms_col, df_col)?;
    let (f_int, p_int, fc_int) = anova_stats(ms_inter, df_inter)?;

    let mut rows = vec![vec![h("분산 분석: 반복 있는 이원 배치법")], vec![]];
    let mut sum_hdr = vec![h("요약")];
    for lbl in &col_labels {
        sum_hdr.push(h(lbl.clone()));
    }
    sum_hdr.push(h("합계"));
    rows.push(sum_hdr);

    for i in 0..a {
        rows.push(vec![h(row_labels[i].clone())]);
        let mut r_cnt = vec![t("개수")];
        let mut r_sum = vec![t("합")];
        let mut r_avg = vec![t("평균")];
        let mut r_var = vec![t("분산")];
        let mut flat = Vec::with_capacity(b * m);
        for j in 0..b {
            r_cnt.push(n(m as f64));
            r_sum.push(n(cell_sums[i][j]));
            r_avg.push(n(cell_means[i][j]));
            r_var.push(n(cell_vars[i][j]));
            flat.extend_from_slice(&cell_vals[i][j]);
        }
        let tot_s: f64 = flat.iter().sum();
        let tot_mu = tot_s / flat.len() as f64;
        r_cnt.push(n(flat.len() as f64));
        r_sum.push(n(tot_s));
        r_avg.push(n(tot_mu));
        r_var.push(n(sample_variance(&flat, tot_mu)));
        rows.push(r_cnt);
        rows.push(r_sum);
        rows.push(r_avg);
        rows.push(r_var);
    }

    rows.push(vec![h("합계")]);
    let mut c_cnt = vec![t("개수")];
    let mut c_sum = vec![t("합")];
    let mut c_avg = vec![t("평균")];
    let mut c_var = vec![t("분산")];
    for j in 0..b {
        let mut col_flat = Vec::with_capacity(a * m);
        for row_cells in &cell_vals {
            col_flat.extend_from_slice(&row_cells[j]);
        }
        let s: f64 = col_flat.iter().sum();
        let mu = s / col_flat.len() as f64;
        c_cnt.push(n(col_flat.len() as f64));
        c_sum.push(n(s));
        c_avg.push(n(mu));
        c_var.push(n(sample_variance(&col_flat, mu)));
    }
    rows.push(c_cnt);
    rows.push(c_sum);
    rows.push(c_avg);
    rows.push(c_var);

    rows.push(vec![]);
    rows.push(vec![h("분산 분석")]);
    rows.push(vec![
        h("변동 요인"),
        h("제곱합"),
        h("자유도"),
        h("제곱 평균"),
        h("F 비"),
        h("P-값"),
        h("F 기각치"),
    ]);
    rows.push(vec![
        t("표본"),
        n(ss_row),
        n(df_row),
        n(ms_row),
        n(f_row),
        n(p_row),
        n(fc_row),
    ]);
    rows.push(vec![
        t("열"),
        n(ss_col),
        n(df_col),
        n(ms_col),
        n(f_col),
        n(p_col),
        n(fc_col),
    ]);
    rows.push(vec![
        t("교호작용"),
        n(ss_inter),
        n(df_inter),
        n(ms_inter),
        n(f_int),
        n(p_int),
        n(fc_int),
    ]);
    rows.push(vec![t("내부"), n(ss_within), n(df_within), n(ms_within)]);
    rows.push(vec![t("계"), n(ss_total), n(df_total)]);

    Ok(AnalysisOutput {
        title: "이원 분산 분석(반복)".into(),
        rows,
        chart_hint: None,
    })
}

pub(super) fn anova_two_without_replication(
    wb: &WorkbookEngine,
    req: &AnalysisRequest,
    cancel: Option<&AtomicBool>,
) -> Result<AnalysisOutput, WhatIfError> {
    let alpha = check_alpha(req.alpha)?;
    let grid = read_rect_eval(wb, &req.input_range, cancel)?;
    let nrows = grid.len();
    let ncols = grid.first().map_or(0, Vec::len);
    let offset = usize::from(req.labels);
    if nrows < offset + 2 || ncols < offset + 2 {
        return Err(WhatIfError::Invalid(
            "반복 없는 이원 분산 분석에는 최소 2개 행과 2개 열의 숫자가 필요합니다.".into(),
        ));
    }
    let a = nrows - offset;
    let b = ncols - offset;
    if a > MAX_ANALYSIS_VARS || b > MAX_ANALYSIS_VARS {
        return Err(WhatIfError::Limit(format!(
            "요인 수준 수({a}×{b})가 허용 상한({MAX_ANALYSIS_VARS})을 초과했습니다."
        )));
    }

    let row_labels: Vec<String> = (0..a)
        .map(|i| {
            if req.labels {
                label_text(&grid[i + offset][0], format!("행 {}", i + 1))
            } else {
                format!("행 {}", i + 1)
            }
        })
        .collect();
    let col_labels: Vec<String> = (0..b)
        .map(|j| {
            if req.labels {
                label_text(&grid[0][j + offset], format!("열 {}", j + 1))
            } else {
                format!("열 {}", j + 1)
            }
        })
        .collect();

    let mut mat = vec![vec![0.0; b]; a];
    let mut grand_sum = 0.0;
    for i in 0..a {
        check_cancel(cancel)?;
        for j in 0..b {
            let Some(v) = to_number(&grid[i + offset][j + offset])? else {
                return Err(WhatIfError::Invalid(
                    "반복 없는 이원 분산 분석 입력 범위에 빈 셀이 없어야 합니다.".into(),
                ));
            };
            mat[i][j] = v;
            grand_sum += v;
        }
    }

    let total_n = a * b;
    let grand_mean = grand_sum / total_n as f64;
    let row_means: Vec<f64> = mat.iter().map(|r| mean(r)).collect();
    let mut col_means = vec![0.0; b];
    for j in 0..b {
        let s: f64 = (0..a).map(|i| mat[i][j]).sum();
        col_means[j] = s / a as f64;
    }

    let ss_row: f64 = (b as f64)
        * row_means
            .iter()
            .map(|&rm| (rm - grand_mean).powi(2))
            .sum::<f64>();
    let ss_col: f64 = (a as f64)
        * col_means
            .iter()
            .map(|&cm| (cm - grand_mean).powi(2))
            .sum::<f64>();
    let mut ss_err = 0.0;
    for i in 0..a {
        for j in 0..b {
            let d = mat[i][j] - row_means[i] - col_means[j] + grand_mean;
            ss_err += d * d;
        }
    }
    let ss_total = ss_row + ss_col + ss_err;

    let df_row = (a - 1) as f64;
    let df_col = (b - 1) as f64;
    let df_err = ((a - 1) * (b - 1)) as f64;
    let df_total = (total_n - 1) as f64;

    let ms_row = ss_row / df_row;
    let ms_col = ss_col / df_col;
    let ms_err = ss_err / df_err;

    let f_row = if ms_err > 0.0 {
        ms_row / ms_err
    } else {
        f64::NAN
    };
    let f_col = if ms_err > 0.0 {
        ms_col / ms_err
    } else {
        f64::NAN
    };
    let p_row = if f_row.is_finite() {
        f_dist_rt(f_row, df_row, df_err)?
    } else {
        f64::NAN
    };
    let p_col = if f_col.is_finite() {
        f_dist_rt(f_col, df_col, df_err)?
    } else {
        f64::NAN
    };
    let fc_row = f_inv_rt(alpha, df_row, df_err)?;
    let fc_col = f_inv_rt(alpha, df_col, df_err)?;

    let mut rows = vec![
        vec![h("분산 분석: 반복 없는 이원 배치법")],
        vec![],
        vec![h("요약"), h("개수"), h("합"), h("평균"), h("분산")],
    ];
    for i in 0..a {
        let s: f64 = mat[i].iter().sum();
        rows.push(vec![
            t(row_labels[i].clone()),
            n(b as f64),
            n(s),
            n(row_means[i]),
            n(sample_variance(&mat[i], row_means[i])),
        ]);
    }
    rows.push(vec![]);
    for j in 0..b {
        let col_v: Vec<f64> = (0..a).map(|i| mat[i][j]).collect();
        let s: f64 = col_v.iter().sum();
        rows.push(vec![
            t(col_labels[j].clone()),
            n(a as f64),
            n(s),
            n(col_means[j]),
            n(sample_variance(&col_v, col_means[j])),
        ]);
    }
    rows.push(vec![]);
    rows.push(vec![h("분산 분석")]);
    rows.push(vec![
        h("변동 요인"),
        h("제곱합"),
        h("자유도"),
        h("제곱 평균"),
        h("F 비"),
        h("P-값"),
        h("F 기각치"),
    ]);
    rows.push(vec![
        t("행"),
        n(ss_row),
        n(df_row),
        n(ms_row),
        n(f_row),
        n(p_row),
        n(fc_row),
    ]);
    rows.push(vec![
        t("열"),
        n(ss_col),
        n(df_col),
        n(ms_col),
        n(f_col),
        n(p_col),
        n(fc_col),
    ]);
    rows.push(vec![t("오차"), n(ss_err), n(df_err), n(ms_err)]);
    rows.push(vec![t("계"), n(ss_total), n(df_total)]);

    Ok(AnalysisOutput {
        title: "이원 분산 분석".into(),
        rows,
        chart_hint: None,
    })
}
