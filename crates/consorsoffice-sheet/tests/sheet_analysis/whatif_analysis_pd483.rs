//! Integration tests for Analysis ToolPak full 19-tool parity (7 newly added tools, PD-483):
//! Two-Factor ANOVA (with & without replication), Fourier Analysis (FFT/IFFT), Random Number
//! Generation (7 distributions), Rank and Percentile, Sampling (periodic & random), and
//! z-Test: Two Sample for Means, plus Fail-Closed bounds checks.

use consorsoffice_sheet::whatif::analysis::{
    run_analysis, AnalysisCell, AnalysisRequest, AnalysisTool, SheetRect,
};
use consorsoffice_sheet::whatif::WhatIfError;
use consorsoffice_sheet::WorkbookEngine;
use std::sync::atomic::AtomicBool;

fn rect(sheet: &str, r1: u32, c1: u32, r2: u32, c2: u32) -> SheetRect {
    SheetRect {
        sheet: sheet.to_string(),
        r1,
        c1,
        r2,
        c2,
    }
}

fn req(tool: AnalysisTool, r1: SheetRect, r2: Option<SheetRect>) -> AnalysisRequest {
    AnalysisRequest {
        tool,
        input_range: r1,
        input_range_2: r2,
        ..AnalysisRequest::default()
    }
}

fn num_of(cell: &AnalysisCell) -> f64 {
    match cell {
        AnalysisCell::Number(v) => *v,
        other => panic!("expected Number, got {other:?}"),
    }
}

fn text_of(cell: &AnalysisCell) -> &str {
    match cell {
        AnalysisCell::Text(s) | AnalysisCell::Header(s) => s.as_str(),
        other => panic!("expected Text/Header, got {other:?}"),
    }
}

#[test]
fn anova_two_factor_with_and_without_replication_compute_accurate_f_stats() {
    let cancel = AtomicBool::new(false);
    let mut wb = WorkbookEngine::new();
    {
        let s = wb.add_sheet("ANOVA2");
        for (a1, val) in [
            ("B1", "B1"),
            ("C1", "B2"),
            ("A2", "A1"),
            ("B2", "10"),
            ("C2", "20"),
            ("B3", "12"),
            ("C3", "22"),
            ("A4", "A2"),
            ("B4", "30"),
            ("C4", "40"),
            ("B5", "32"),
            ("C5", "42"),
        ] {
            s.set_cell(a1, val.to_string()).unwrap();
        }
    }

    let mut r = req(
        AnalysisTool::AnovaTwoReplication,
        rect("ANOVA2", 0, 0, 4, 2),
        None,
    );
    r.rows_per_sample = 2;
    let res = run_analysis(&wb, &r, Some(&cancel)).expect("anova two replication");
    let ar = res
        .rows
        .iter()
        .position(|row| matches!(row.first(), Some(AnalysisCell::Header(h)) if h == "분산 분석"))
        .expect("분산 분석 header");
    // Row means A1=16, A2=36 -> SS_sample=800, F=400; Col means B1=21, B2=31 -> SS_col=200, F=100; Interaction=0
    assert!((num_of(&res.rows[ar + 2][1]) - 800.0).abs() < 1e-6);
    assert!((num_of(&res.rows[ar + 2][4]) - 400.0).abs() < 1e-6);
    assert!((num_of(&res.rows[ar + 3][1]) - 200.0).abs() < 1e-6);
    assert!((num_of(&res.rows[ar + 3][4]) - 100.0).abs() < 1e-6);
    assert!((num_of(&res.rows[ar + 4][1]) - 0.0).abs() < 1e-6);

    // Two-Factor without replication: 3 rows x 2 cols, numeric only
    {
        let s2 = wb.add_sheet("ANOVA2NR");
        for (r_idx, (a, b)) in [(10, 14), (20, 26), (30, 38)].iter().enumerate() {
            s2.set_cell(&format!("A{}", r_idx + 1), a.to_string())
                .unwrap();
            s2.set_cell(&format!("B{}", r_idx + 1), b.to_string())
                .unwrap();
        }
    }
    let r2 = req(
        AnalysisTool::AnovaTwoWithoutReplication,
        rect("ANOVA2NR", 0, 0, 2, 1),
        None,
    );
    let res2 = run_analysis(&wb, &r2, Some(&cancel)).expect("anova two without replication");
    let ar2 = res2
        .rows
        .iter()
        .position(|row| matches!(row.first(), Some(AnalysisCell::Header(h)) if h == "분산 분석"))
        .expect("분산 분석 header");
    assert!((num_of(&res2.rows[ar2 + 2][2]) - 2.0).abs() < 1e-9);
    assert!((num_of(&res2.rows[ar2 + 3][2]) - 1.0).abs() < 1e-9);
    assert!((num_of(&res2.rows[ar2 + 4][2]) - 2.0).abs() < 1e-9);
    assert!(num_of(&res2.rows[ar2 + 2][4]) > 10.0);
}

#[test]
fn fourier_forward_and_inverse_round_trip_exact_signal() {
    let cancel = AtomicBool::new(false);
    let mut wb = WorkbookEngine::new();
    let signal = [1.0, 2.0, 3.0, 4.0];
    {
        let s = wb.add_sheet("FFT");
        for (i, &v) in signal.iter().enumerate() {
            s.set_cell(&format!("A{}", i + 1), v.to_string()).unwrap();
        }
    }
    let fwd = req(AnalysisTool::Fourier, rect("FFT", 0, 0, 3, 0), None);
    let fwd_res = run_analysis(&wb, &fwd, Some(&cancel)).expect("forward fft");
    assert!((num_of(&fwd_res.rows[1][0]) - 10.0).abs() < 1e-9);
    assert_eq!(text_of(&fwd_res.rows[2][0]), "-2+2i");
    assert!((num_of(&fwd_res.rows[3][0]) - (-2.0)).abs() < 1e-9);
    assert_eq!(text_of(&fwd_res.rows[4][0]), "-2-2i");

    for i in 0..4 {
        let cell_str = match &fwd_res.rows[i + 1][0] {
            AnalysisCell::Number(v) => v.to_string(),
            AnalysisCell::Text(s) => s.clone(),
            other => panic!("unexpected fft output: {other:?}"),
        };
        wb.set_cell("FFT", &format!("B{}", i + 1), cell_str)
            .unwrap();
    }
    let mut inv = req(AnalysisTool::Fourier, rect("FFT", 0, 1, 3, 1), None);
    inv.inverse = true;
    let inv_res = run_analysis(&wb, &inv, Some(&cancel)).expect("inverse fft");
    for (i, &expected) in signal.iter().enumerate() {
        let got = num_of(&inv_res.rows[i + 1][0]);
        assert!(
            (got - expected).abs() < 1e-9,
            "idx {i}: {got} != {expected}"
        );
    }
}

#[test]
fn random_number_rank_percentile_sampling_and_z_test_work() {
    let cancel = AtomicBool::new(false);
    let mut wb = WorkbookEngine::new();
    {
        let s = wb.add_sheet("EXT");
        for (i, &v) in [40, 10, 30, 20].iter().enumerate() {
            s.set_cell(&format!("A{}", i + 1), v.to_string()).unwrap();
        }
        for (i, &v) in [10, 20, 30, 40, 50, 60].iter().enumerate() {
            s.set_cell(&format!("B{}", i + 1), v.to_string()).unwrap();
        }
        for (i, (&a, &b)) in [10, 12, 14, 16]
            .iter()
            .zip([20, 22, 24, 26].iter())
            .enumerate()
        {
            s.set_cell(&format!("C{}", i + 1), a.to_string()).unwrap();
            s.set_cell(&format!("D{}", i + 1), b.to_string()).unwrap();
        }
    }

    // 1. Deterministic seeded Normal random generation
    let mut r_norm = req(AnalysisTool::RandomNumber, rect("EXT", 0, 0, 0, 0), None);
    r_norm.rand_vars = 2;
    r_norm.rand_count = 5;
    r_norm.rand_dist = "normal".into();
    r_norm.rand_param1 = 100.0;
    r_norm.rand_param2 = 15.0;
    r_norm.rand_seed = Some(42);
    let res_a = run_analysis(&wb, &r_norm, Some(&cancel)).expect("normal random a");
    let res_b = run_analysis(&wb, &r_norm, Some(&cancel)).expect("normal random b");
    assert_eq!(res_a.rows, res_b.rows);
    assert!(res_a.rows.len() >= 5);

    // Patterned distribution
    let mut r_pat = req(AnalysisTool::RandomNumber, rect("EXT", 0, 0, 0, 0), None);
    r_pat.rand_vars = 1;
    r_pat.rand_count = 6;
    r_pat.rand_dist = "patterned".into();
    r_pat.rand_param1 = 10.0;
    r_pat.rand_param2 = 20.0;
    r_pat.rand_param3 = 5.0;
    let res_pat = run_analysis(&wb, &r_pat, Some(&cancel)).expect("patterned");
    let pat_nums: Vec<f64> = res_pat
        .rows
        .iter()
        .filter_map(|r| match r.first() {
            Some(AnalysisCell::Number(v)) => Some(*v),
            _ => None,
        })
        .collect();
    assert_eq!(pat_nums[0], 10.0);
    assert_eq!(pat_nums[1], 15.0);
    assert_eq!(pat_nums[2], 20.0);

    // 2. Rank and Percentile on [40, 10, 30, 20]
    let rr = req(AnalysisTool::RankPercentile, rect("EXT", 0, 0, 3, 0), None);
    let r_res = run_analysis(&wb, &rr, Some(&cancel)).expect("rank percentile");
    let data_rows: Vec<&Vec<AnalysisCell>> = r_res
        .rows
        .iter()
        .filter(|row| matches!(row.first(), Some(AnalysisCell::Number(_))))
        .collect();
    assert_eq!(data_rows.len(), 4);
    assert_eq!(num_of(&data_rows[0][1]), 40.0);
    assert_eq!(num_of(&data_rows[0][2]), 1.0);
    assert!((num_of(&data_rows[0][3]) - 1.0).abs() < 1e-9);
    assert_eq!(num_of(&data_rows[3][1]), 10.0);
    assert_eq!(num_of(&data_rows[3][2]), 4.0);
    assert!((num_of(&data_rows[3][3]) - 0.0).abs() < 1e-9);

    // 3. Sampling: periodic every 2nd item from [10, 20, 30, 40, 50, 60]
    let mut rs = req(AnalysisTool::Sampling, rect("EXT", 0, 1, 5, 1), None);
    rs.sample_method = "periodic".into();
    rs.interval = 2;
    let s_res = run_analysis(&wb, &rs, Some(&cancel)).expect("periodic sampling");
    let sampled: Vec<f64> = s_res
        .rows
        .iter()
        .filter_map(|r| match r.first() {
            Some(AnalysisCell::Number(v)) => Some(*v),
            _ => None,
        })
        .collect();
    assert_eq!(sampled, vec![20.0, 40.0, 60.0]);

    // 4. z-Test: Two Sample for Means
    let mut rz = req(
        AnalysisTool::ZTest,
        rect("EXT", 0, 2, 3, 2),
        Some(rect("EXT", 0, 3, 3, 3)),
    );
    rz.variance1 = 4.0;
    rz.variance2 = 4.0;
    let z_res = run_analysis(&wb, &rz, Some(&cancel)).expect("z-test");
    let z_row = z_res
        .rows
        .iter()
        .find(|row| matches!(row.first(), Some(AnalysisCell::Text(t)) if t == "z"))
        .expect("z row");
    assert!((num_of(&z_row[1]) - (-10.0 / 2.0_f64.sqrt())).abs() < 1e-6);
}

#[test]
fn new_analysis_tools_reject_malicious_and_out_of_bounds_inputs_fail_closed() {
    let cancel = AtomicBool::new(false);
    let mut wb = WorkbookEngine::new();
    {
        let s = wb.add_sheet("EVIL");
        for i in 1..=3 {
            s.set_cell(&format!("A{i}"), i.to_string()).unwrap();
        }
    }
    // Non-power-of-2 Fourier length = 3
    assert!(matches!(
        run_analysis(
            &wb,
            &req(AnalysisTool::Fourier, rect("EVIL", 0, 0, 2, 0), None),
            Some(&cancel)
        ),
        Err(WhatIfError::Invalid(_) | WhatIfError::Limit(_))
    ));
    // Malformed complex string in Fourier
    wb.set_cell("EVIL", "A4", "not-a-complex".to_string())
        .unwrap();
    assert!(matches!(
        run_analysis(
            &wb,
            &req(AnalysisTool::Fourier, rect("EVIL", 0, 0, 3, 0), None),
            Some(&cancel)
        ),
        Err(WhatIfError::Invalid(_) | WhatIfError::Limit(_))
    ));
    // ANOVA2 replication with rows_per_sample < 2
    let mut bad_a2 = req(
        AnalysisTool::AnovaTwoReplication,
        rect("EVIL", 0, 0, 3, 1),
        None,
    );
    bad_a2.rows_per_sample = 1;
    assert!(matches!(
        run_analysis(&wb, &bad_a2, Some(&cancel)),
        Err(WhatIfError::Invalid(_) | WhatIfError::Limit(_))
    ));
    // Random number out-of-bounds vars (>64) and negative std_dev
    let mut bad_rng = req(AnalysisTool::RandomNumber, rect("EVIL", 0, 0, 0, 0), None);
    bad_rng.rand_vars = 65;
    bad_rng.rand_count = 10;
    assert!(matches!(
        run_analysis(&wb, &bad_rng, Some(&cancel)),
        Err(WhatIfError::Invalid(_) | WhatIfError::Limit(_))
    ));
    bad_rng.rand_vars = 1;
    bad_rng.rand_dist = "normal".into();
    bad_rng.rand_param2 = -1.0;
    assert!(matches!(
        run_analysis(&wb, &bad_rng, Some(&cancel)),
        Err(WhatIfError::Invalid(_) | WhatIfError::Limit(_))
    ));
    // z-Test with non-positive known variance
    let mut bad_z = req(
        AnalysisTool::ZTest,
        rect("EVIL", 0, 0, 2, 0),
        Some(rect("EVIL", 0, 0, 2, 0)),
    );
    bad_z.variance1 = 0.0;
    bad_z.variance2 = 1.0;
    assert!(matches!(
        run_analysis(&wb, &bad_z, Some(&cancel)),
        Err(WhatIfError::Invalid(_) | WhatIfError::Limit(_))
    ));
    // Sampling with interval = 0
    let mut bad_s = req(AnalysisTool::Sampling, rect("EVIL", 0, 0, 2, 0), None);
    bad_s.sample_method = "periodic".into();
    bad_s.interval = 0;
    assert!(matches!(
        run_analysis(&wb, &bad_s, Some(&cancel)),
        Err(WhatIfError::Invalid(_) | WhatIfError::Limit(_))
    ));
    // Sampling max sample count boundary (9,999 + 1 header row == MAX_ANALYSIS_ROWS_OUT = 10,000)
    let mut max_ok = req(AnalysisTool::Sampling, rect("EVIL", 0, 0, 2, 0), None);
    max_ok.sample_method = "random".into();
    max_ok.sample_count = 9_999;
    max_ok.rand_seed = Some(7);
    let out = run_analysis(&wb, &max_ok, Some(&cancel)).expect("9999 random samples should fit");
    assert_eq!(out.rows.len(), 10_000);
    let mut over_cap = max_ok;
    over_cap.sample_count = 10_000;
    assert!(matches!(
        run_analysis(&wb, &over_cap, Some(&cancel)),
        Err(WhatIfError::Invalid(_) | WhatIfError::Limit(_))
    ));
}
