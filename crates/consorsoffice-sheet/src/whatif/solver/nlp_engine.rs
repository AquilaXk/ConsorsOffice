//! 순수 Rust 도함수 없는 제약 비선형 최적화(Powell COBYLA) 클린룸 구현.
//!
//! M. J. D. Powell(1994), *"A Direct Search Optimization Method That Models the Objective and
//! Constraint Functions by Linear Interpolation"* 의 수학적 알고리즘을 직접 구현한다:
//! - `(n + 1)` 꼭짓점 단체(simplex) 위 선형 보간 모델(`V^{-1}` LU 역행렬)
//! - 유클리드 신뢰 영역 `||d||_2 <= rho` 위 2단계 선형 부분 문제([`super::nlp_tr_lp`])
//! - 정확한 `l_infty` 벌점 장점 함수 `f(x) + mu * max(0, max_k(-c_k(x)))`
//! - 단체 기하 품질 유지(꼭짓점 거리·높이 검사 및 기하 복원 보폭)
//! - 모든 함수 평가마다 취소 표지와 평가 횟수 예산을 즉시 점검한다.

use super::nlp_tr_lp::{dist2, dot, invert_square, mat_vec, norm2, solve_trust_region_lp, EPS};

/// 신뢰 영역 최소 반지름(정규화 좌표 기준).
const RHO_END: f64 = 1e-6;
/// 무한 경계 판정 기준.
const BOUND_INF: f64 = 1e20;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum NlpStatus {
    Converged,
    LimitReached,
    Cancelled,
}

#[derive(Debug, Clone)]
pub(super) struct NlpResult<P = ()> {
    pub status: NlpStatus,
    pub x: Vec<f64>,
    pub payload: Option<P>,
}

#[derive(Debug)]
pub(super) enum EvalError<E> {
    Cancelled,
    Limit,
    Other(E),
}

/// `f(x)`를 최소화한다. 제약은 `c_k(x) >= 0` 형태이며 `bounds`는 변수별 `(하한, 상한)`이다.
#[cfg(test)]
pub(super) fn minimize<E>(
    x0: &[f64],
    bounds: &[(f64, f64)],
    rho_scale: &[f64],
    ftol_rel: f64,
    xtol_rel: f64,
    mut eval: impl FnMut(&[f64]) -> Result<(f64, Vec<f64>), EvalError<E>>,
) -> Result<NlpResult<()>, E> {
    minimize_with_payload(x0, bounds, rho_scale, ftol_rel, xtol_rel, |x| {
        eval(x).map(|(f, c)| (f, c, ()))
    })
}

fn box_constraints(bounds: &[(f64, f64)]) -> Vec<(usize, f64, bool)> {
    let mut box_cons: Vec<(usize, f64, bool)> = Vec::new();
    for (j, &(lo, hi)) in bounds.iter().enumerate() {
        if lo.is_finite() && lo > -BOUND_INF {
            box_cons.push((j, lo, true));
        }
        if hi.is_finite() && hi < BOUND_INF {
            box_cons.push((j, hi, false));
        }
    }
    box_cons
}

fn to_world(x0: &[f64], scales: &[f64], bounds: &[(f64, f64)], u: &[f64]) -> Vec<f64> {
    let n = x0.len();
    (0..n)
        .map(|j| {
            let raw = x0[j] + scales[j] * u[j];
            let (lo, hi) = bounds[j];
            raw.clamp(lo, hi)
        })
        .collect()
}

fn eval_scaled_point<E, P>(
    eval: &mut impl FnMut(&[f64]) -> Result<(f64, Vec<f64>, P), EvalError<E>>,
    x0: &[f64],
    scales: &[f64],
    bounds: &[(f64, f64)],
    box_cons: &[(usize, f64, bool)],
    u: &[f64],
) -> Result<PointEval<P>, EvalError<E>> {
    let world = to_world(x0, scales, bounds, u);
    let (f, mut c, payload) = eval(&world)?;
    let f_clean = if f.is_finite() { f } else { 1e30 };
    for v in &mut c {
        if !v.is_finite() {
            *v = -1e30;
        }
    }
    for &(j, bound, is_lower) in box_cons {
        let raw = x0[j] + scales[j] * u[j];
        let slack = if is_lower {
            (raw - bound) / scales[j]
        } else {
            (bound - raw) / scales[j]
        };
        c.push(slack);
    }
    let violation = max_violation(&c);
    Ok(PointEval {
        u: u.to_vec(),
        world,
        f: f_clean,
        c,
        violation,
        payload,
    })
}

fn build_initial_simplex<E, P: Clone>(
    x0: &[f64],
    bounds: &[(f64, f64)],
    scales: &[f64],
    n: usize,
    rho: f64,
    eval_u: &mut impl FnMut(&[f64]) -> Result<PointEval<P>, EvalError<E>>,
) -> Result<Result<Vec<PointEval<P>>, NlpResult<P>>, E> {
    let mut sim: Vec<PointEval<P>> = Vec::with_capacity(n + 1);
    let p0 = match eval_u(&vec![0.0; n]) {
        Ok(p) => p,
        Err(EvalError::Cancelled) => {
            return Ok(Err(NlpResult {
                status: NlpStatus::Cancelled,
                x: x0.to_vec(),
                payload: None,
            }));
        }
        Err(EvalError::Limit) => {
            return Ok(Err(NlpResult {
                status: NlpStatus::LimitReached,
                x: x0.to_vec(),
                payload: None,
            }));
        }
        Err(EvalError::Other(e)) => return Err(e),
    };
    sim.push(p0);

    for j in 0..n {
        let mut u = vec![0.0; n];
        let step = if bounds[j].1.is_finite() && x0[j] + scales[j] * rho > bounds[j].1 {
            -rho
        } else {
            rho
        };
        u[j] = step;
        match eval_u(&u) {
            Ok(p) => sim.push(p),
            Err(err) => {
                return match finish_eval_err(err, best_vertex(&sim, 10.0)) {
                    Ok(result) => Ok(Err(result)),
                    Err(e) => Err(e),
                };
            }
        }
    }
    Ok(Ok(sim))
}

fn invert_simplex_basis<P>(sim: &[PointEval<P>], n: usize) -> Option<Vec<f64>> {
    let mut v_mat = vec![0.0; n * n];
    for j in 0..n {
        for i in 0..n {
            v_mat[i * n + j] = sim[j].u[i] - sim[n].u[i];
        }
    }
    invert_square(&v_mat, n)
}

fn linear_model_gradient<P>(sim: &[PointEval<P>], b_mat: &[f64], n: usize) -> Vec<f64> {
    let mut g_f = vec![0.0; n];
    for j in 0..n {
        let df = sim[j].f - sim[n].f;
        for i in 0..n {
            g_f[i] += b_mat[j * n + i] * df;
        }
    }
    g_f
}

fn linear_model_constraint_jacobian<P>(
    sim: &[PointEval<P>],
    b_mat: &[f64],
    n: usize,
    m_total: usize,
) -> Vec<Vec<f64>> {
    let mut a_rows: Vec<Vec<f64>> = Vec::with_capacity(m_total);
    for k in 0..m_total {
        let mut ak = vec![0.0; n];
        for j in 0..n {
            let dc = sim[j].c[k] - sim[n].c[k];
            for i in 0..n {
                ak[i] += b_mat[j * n + i] * dc;
            }
        }
        a_rows.push(ak);
    }
    a_rows
}

fn trust_region_step<P>(
    sim: &mut [PointEval<P>],
    g_f: &[f64],
    a_rows: &[Vec<f64>],
    rho: f64,
    mu: &mut f64,
) -> (bool, Vec<f64>, f64, f64) {
    let n = sim.len() - 1;
    let (step_d, pred_viol) = solve_trust_region_lp(g_f, a_rows, &sim[n].c, rho);
    let d_norm = norm2(&step_d);

    let pred_df = dot(g_f, &step_d);
    let pred_dr = sim[n].violation - pred_viol;
    if pred_dr > EPS && (*mu == 0.0 || pred_df - *mu * pred_dr >= -0.1 * *mu * pred_dr) {
        let needed = (pred_df / pred_dr).max(0.0);
        if *mu == 0.0 || needed > 0.5 * *mu {
            *mu = (2.0 * needed).max(*mu + 1.0);
            if promote_best(sim, *mu) {
                return (true, step_d, d_norm, 0.0);
            }
        }
    }
    let pred_red = -(pred_df + *mu * (pred_viol - sim[n].violation));
    (false, step_d, d_norm, pred_red)
}

#[expect(
    clippy::too_many_arguments,
    reason = "trust region step needs simplex, model, and penalty state together"
)]
fn attempt_trust_region_step<E, P: Clone>(
    sim: &mut [PointEval<P>],
    b_mat: &[f64],
    step_d: &[f64],
    d_norm: f64,
    pred_red: f64,
    mu: f64,
    rho: f64,
    eval_u: &mut impl FnMut(&[f64]) -> Result<PointEval<P>, EvalError<E>>,
) -> Result<(bool, bool), EvalError<E>> {
    let n = sim.len() - 1;
    if !(d_norm >= 0.25 * rho && pred_red > EPS * (1.0 + sim[n].f.abs())) {
        return Ok((true, false));
    }
    let mut u_new = sim[n].u.clone();
    for i in 0..n {
        u_new[i] += step_d[i];
    }
    let cand = eval_u(&u_new)?;

    let old_merit = merit(&sim[n], mu);
    let new_merit = merit(&cand, mu);
    let actual_red = old_merit - new_merit;
    let ratio = if pred_red > EPS {
        actual_red / pred_red
    } else {
        0.0
    };

    let sigma = mat_vec(b_mat, step_d, n);
    let mut replace_idx = None;
    let mut best_score = 0.0f64;
    for (j, &sj) in sigma.iter().enumerate() {
        let dist = dist2(&sim[j].u, &sim[n].u);
        let score = sj.abs() * (dist / rho).max(1.0);
        if score > best_score {
            best_score = score;
            replace_idx = Some(j);
        }
    }

    if actual_red > 0.0 {
        let idx = replace_idx.unwrap_or(0);
        sim[idx] = sim[n].clone();
        sim[n] = cand;
        return Ok((false, ratio > 0.25));
    }
    if let Some(idx) = replace_idx {
        let dist_old = dist2(&sim[idx].u, &sim[n].u);
        if best_score > 1.0 && dist_old > 1.5 * rho {
            sim[idx] = cand;
            return Ok((false, false));
        }
    }
    Ok((true, false))
}

fn try_geometry_step<E, P: Clone>(
    sim: &mut [PointEval<P>],
    b_mat: &[f64],
    rho: f64,
    mu: f64,
    eval_u: &mut impl FnMut(&[f64]) -> Result<PointEval<P>, EvalError<E>>,
    stall_shrinks: &mut usize,
) -> Result<bool, EvalError<E>> {
    let n = sim.len() - 1;
    let Some((worst_j, geom_dir)) = geometry_step(sim, b_mat, rho) else {
        return Ok(false);
    };
    let mut u_pos = sim[n].u.clone();
    for i in 0..n {
        u_pos[i] += rho * geom_dir[i];
    }
    let cand = eval_u(&u_pos)?;
    if merit(&cand, mu) < merit(&sim[n], mu) {
        sim[worst_j] = sim[n].clone();
        sim[n] = cand;
        *stall_shrinks = 0;
    } else {
        sim[worst_j] = cand;
    }
    Ok(true)
}

fn shrink_converged<P>(
    sim: &[PointEval<P>],
    rho: f64,
    ftol_rel: f64,
    xtol_rel: f64,
    best_prev_f: f64,
    stall_shrinks: usize,
) -> bool {
    let n = sim.len() - 1;
    let f_change = (best_prev_f - sim[n].f).abs();
    let f_tol = ftol_rel * (1.0 + sim[n].f.abs());
    let x_scale = norm2(&sim[n].u).max(1.0);
    rho <= RHO_END
        || (rho <= xtol_rel * x_scale && f_change <= f_tol)
        || (f_change <= f_tol && stall_shrinks >= 6 && rho <= 1e-4)
}

/// `f(x)`를 최소화하고 최선 꼭짓점의 평가 페이로드(`P`)를 재평가 없이 함께 돌려준다.
pub(super) fn minimize_with_payload<E, P: Clone>(
    x0: &[f64],
    bounds: &[(f64, f64)],
    rho_scale: &[f64],
    ftol_rel: f64,
    xtol_rel: f64,
    mut eval: impl FnMut(&[f64]) -> Result<(f64, Vec<f64>, P), EvalError<E>>,
) -> Result<NlpResult<P>, E> {
    let n = x0.len();
    assert_eq!(bounds.len(), n);
    assert_eq!(rho_scale.len(), n);

    let scales: Vec<f64> = rho_scale
        .iter()
        .map(|&s| if s.is_finite() && s > 1e-9 { s } else { 1.0 })
        .collect();

    let box_cons = box_constraints(bounds);

    let mut eval_u = |u: &[f64]| -> Result<PointEval<P>, EvalError<E>> {
        eval_scaled_point(&mut eval, x0, &scales, bounds, &box_cons, u)
    };

    // 1. 초기 단체 구성: n+1 꼭짓점 평가.
    let mut rho = 1.0f64;
    let mut sim = match build_initial_simplex(x0, bounds, &scales, n, rho, &mut eval_u) {
        Ok(Ok(sim)) => sim,
        Ok(Err(result)) => return Ok(result),
        Err(e) => return Err(e),
    };

    let mut mu = 0.0f64;
    promote_best(&mut sim, mu);

    let mut best_prev_f = sim[n].f;
    let mut stall_shrinks = 0usize;

    // 2. 메인 신뢰 영역 반복.
    loop {
        let Some(b_mat) = invert_simplex_basis(&sim, n) else {
            match rebuild_simplex(&mut sim, rho, &mut eval_u, mu) {
                Ok(true) => {
                    promote_best(&mut sim, mu);
                    continue;
                }
                Ok(false) => {
                    return Ok(NlpResult {
                        status: NlpStatus::Converged,
                        x: sim[n].world.clone(),
                        payload: Some(sim[n].payload.clone()),
                    });
                }
                Err(err) => return finish_eval_err(err, &sim[n]),
            }
        };

        let m_total = sim[n].c.len();
        let g_f = linear_model_gradient(&sim, &b_mat, n);
        let a_rows = linear_model_constraint_jacobian(&sim, &b_mat, n, m_total);

        let (continue_loop, step_d, d_norm, pred_red) =
            trust_region_step(&mut sim, &g_f, &a_rows, rho, &mut mu);
        if continue_loop {
            continue;
        }

        let (try_shrink, reset_stall) = match attempt_trust_region_step(
            &mut sim,
            &b_mat,
            &step_d,
            d_norm,
            pred_red,
            mu,
            rho,
            &mut eval_u,
        ) {
            Ok(outcome) => outcome,
            Err(err) => return finish_eval_err(err, &sim[n]),
        };
        if reset_stall {
            stall_shrinks = 0;
        }

        if try_shrink {
            match try_geometry_step(&mut sim, &b_mat, rho, mu, &mut eval_u, &mut stall_shrinks) {
                Ok(true) => continue,
                Ok(false) => {}
                Err(err) => return finish_eval_err(err, &sim[n]),
            }

            if shrink_converged(&sim, rho, ftol_rel, xtol_rel, best_prev_f, stall_shrinks) {
                return Ok(NlpResult {
                    status: NlpStatus::Converged,
                    x: sim[n].world.clone(),
                    payload: Some(sim[n].payload.clone()),
                });
            }
            best_prev_f = sim[n].f;
            stall_shrinks += 1;
            rho = (0.5 * rho).max(RHO_END);
            promote_best(&mut sim, mu);
        }
    }
}

#[derive(Clone)]
struct PointEval<P> {
    u: Vec<f64>,
    world: Vec<f64>,
    f: f64,
    c: Vec<f64>,
    violation: f64,
    payload: P,
}

fn finish_eval_err<E, P: Clone>(err: EvalError<E>, best: &PointEval<P>) -> Result<NlpResult<P>, E> {
    match err {
        EvalError::Cancelled => Ok(NlpResult {
            status: NlpStatus::Cancelled,
            x: best.world.clone(),
            payload: Some(best.payload.clone()),
        }),
        EvalError::Limit => Ok(NlpResult {
            status: NlpStatus::LimitReached,
            x: best.world.clone(),
            payload: Some(best.payload.clone()),
        }),
        EvalError::Other(e) => Err(e),
    }
}

fn max_violation(c: &[f64]) -> f64 {
    c.iter().fold(0.0f64, |acc, &v| acc.max(-v))
}

fn merit<P>(p: &PointEval<P>, mu: f64) -> f64 {
    p.f + mu * p.violation
}

fn best_vertex<P>(sim: &[PointEval<P>], mu: f64) -> &PointEval<P> {
    sim.iter()
        .min_by(|a, b| merit(a, mu).total_cmp(&merit(b, mu)))
        .expect("simplex has at least one vertex")
}

fn promote_best<P>(sim: &mut [PointEval<P>], mu: f64) -> bool {
    let last = sim.len() - 1;
    let mut best_i = last;
    let mut best_m = merit(&sim[last], mu);
    for (i, p) in sim.iter().enumerate().take(last) {
        let m = merit(p, mu);
        if m < best_m {
            best_m = m;
            best_i = i;
        }
    }
    if best_i != last {
        sim.swap(best_i, last);
        true
    } else {
        false
    }
}

fn rebuild_simplex<E, P>(
    sim: &mut [PointEval<P>],
    rho: f64,
    eval_u: &mut impl FnMut(&[f64]) -> Result<PointEval<P>, EvalError<E>>,
    mu: f64,
) -> Result<bool, EvalError<E>> {
    let n = sim.len() - 1;
    let base = sim[n].u.clone();
    if rho <= RHO_END {
        return Ok(false);
    }
    for j in 0..n {
        let mut u = base.clone();
        u[j] += rho;
        sim[j] = eval_u(&u)?;
    }
    promote_best(sim, mu);
    Ok(true)
}

fn geometry_step<P>(sim: &[PointEval<P>], b_mat: &[f64], rho: f64) -> Option<(usize, Vec<f64>)> {
    let n = sim.len() - 1;
    let mut worst_dist_j = None;
    let mut worst_dist = 2.1 * rho;
    for j in 0..n {
        let d = dist2(&sim[j].u, &sim[n].u);
        if d > worst_dist {
            worst_dist = d;
            worst_dist_j = Some(j);
        }
    }
    let chosen = worst_dist_j.or_else(|| {
        let mut worst_h_j = None;
        let mut worst_h = 0.25 * rho;
        for j in 0..n {
            let row_norm = norm2(&b_mat[j * n..(j + 1) * n]);
            let height = if row_norm > EPS { 1.0 / row_norm } else { 0.0 };
            if height < worst_h {
                worst_h = height;
                worst_h_j = Some(j);
            }
        }
        worst_h_j
    })?;

    let mut dir = b_mat[chosen * n..(chosen + 1) * n].to_vec();
    let dn = norm2(&dir);
    if dn <= EPS {
        return None;
    }
    for v in &mut dir {
        *v /= dn;
    }
    let diff: Vec<f64> = sim[chosen]
        .u
        .iter()
        .zip(&sim[n].u)
        .map(|(a, b)| a - b)
        .collect();
    if dot(&dir, &diff) < 0.0 {
        for v in &mut dir {
            *v = -*v;
        }
    }
    Some((chosen, dir))
}
