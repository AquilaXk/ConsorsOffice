//! 유클리드 신뢰 영역 `||d||_2 <= rho` 위 2단계 선형 부분 문제 및 소규모 선형대수 보조 함수(`nlp_engine` 내부 전용).
//!
//! 1단계: `max(0, max_k(-c_k - A_k^T d))`를 Frank-Wolfe 최소 노름 볼록껍질 방향으로 최소화한다.
//! 2단계: `A_k^T d + c_k + t* >= 0`, `||d||_2 <= rho` 안에서 QR 활성 집합 + 구 경계 대원 호로 `g^T d`를 최소화한다.

pub(super) const EPS: f64 = 1e-12;
const LP_TOL: f64 = 1e-10;

/// 1단계 최소 위반 탐색 + 2단계 목적 최소화.
pub(super) fn solve_trust_region_lp(
    g: &[f64],
    a_rows: &[Vec<f64>],
    c: &[f64],
    rho: f64,
) -> (Vec<f64>, f64) {
    let n = g.len();
    if a_rows.is_empty() {
        let gn = norm2(g);
        if gn <= EPS {
            return (vec![0.0; n], 0.0);
        }
        let d: Vec<f64> = g.iter().map(|&gi| -rho * gi / gn).collect();
        return (d, 0.0);
    }

    let (d0, t_star) = minimize_violation_on_ball(a_rows, c, rho, n);
    let b_relaxed: Vec<f64> = c.iter().map(|&ck| ck + t_star).collect();
    let d_opt = minimize_linear_on_ball(g, a_rows, &b_relaxed, d0, rho);
    let final_viol = a_rows
        .iter()
        .zip(c)
        .fold(0.0f64, |acc, (ak, &ck)| acc.max(-(ck + dot(ak, &d_opt))));
    (d_opt, final_viol)
}

fn minimize_violation_on_ball(
    a_rows: &[Vec<f64>],
    c: &[f64],
    rho: f64,
    n: usize,
) -> (Vec<f64>, f64) {
    let mut d = vec![0.0; n];
    let eval_v = |d: &[f64]| -> f64 {
        a_rows
            .iter()
            .zip(c)
            .fold(0.0f64, |acc, (ak, &ck)| acc.max(-(ck + dot(ak, d))))
    };
    let mut t = eval_v(&d);
    if t <= LP_TOL {
        return (d, 0.0);
    }

    let max_iters = 8 * (n + a_rows.len()) + 64;
    for _ in 0..max_iters {
        if t <= LP_TOL {
            return (d, 0.0);
        }
        let tol = LP_TOL * (1.0 + t);
        let active: Vec<&Vec<f64>> = a_rows
            .iter()
            .zip(c)
            .filter_map(|(ak, &ck)| (-(ck + dot(ak, &d)) >= t - tol).then_some(ak))
            .collect();
        if active.is_empty() {
            break;
        }
        let mut dir = min_norm_in_hull(&active, n);
        let dn = norm2(&dir);
        if dn <= LP_TOL {
            break;
        }
        let d_norm = norm2(&d);
        if d_norm >= rho - LP_TOL * rho && dot(&dir, &d) > 0.0 {
            let proj = dot(&dir, &d) / (d_norm * d_norm);
            for i in 0..n {
                dir[i] -= proj * d[i];
            }
            if norm2(&dir) <= LP_TOL * dn {
                break;
            }
        }
        let step_dir_norm = norm2(&dir);
        for v in &mut dir {
            *v /= step_dir_norm;
        }
        let slope = active
            .iter()
            .map(|ak| dot(ak, &dir))
            .fold(f64::INFINITY, f64::min);
        if slope <= LP_TOL {
            break;
        }

        let mut alpha_max = ball_step_limit(&d, &dir, rho);
        if alpha_max <= LP_TOL * rho {
            let mut best_theta = 0.0f64;
            let mut best_t = t;
            for step in 1..=8 {
                let theta = (step as f64) * 0.15;
                let cand = arc_point(&d, &dir, rho, theta);
                let ct = eval_v(&cand);
                if ct < best_t - LP_TOL {
                    best_t = ct;
                    best_theta = theta;
                }
            }
            if best_theta > 0.0 {
                d = arc_point(&d, &dir, rho, best_theta);
                t = best_t;
                continue;
            }
            break;
        }
        alpha_max = alpha_max.min(t / slope);
        for (ak, &ck) in a_rows.iter().zip(c) {
            let vk = -(ck + dot(ak, &d));
            if vk >= t - tol {
                continue;
            }
            let rk = dot(ak, &dir);
            if slope > rk + LP_TOL {
                let hit = (t - vk) / (slope - rk);
                if hit > LP_TOL && hit < alpha_max {
                    alpha_max = hit;
                }
            }
        }
        if alpha_max <= LP_TOL * rho {
            break;
        }
        for i in 0..n {
            d[i] += alpha_max * dir[i];
        }
        project_to_ball(&mut d, rho);
        let new_t = eval_v(&d);
        if new_t >= t - LP_TOL * (1.0 + t) {
            break;
        }
        t = new_t;
    }
    (d, t.max(0.0))
}

fn minimize_linear_on_ball(
    g: &[f64],
    a_rows: &[Vec<f64>],
    b: &[f64],
    mut d: Vec<f64>,
    rho: f64,
) -> Vec<f64> {
    let n = g.len();
    let gn = norm2(g);
    if gn <= EPS {
        return d;
    }
    let mut active: Vec<usize> = Vec::new();
    let max_iters = 6 * (n + a_rows.len()) + 64;

    for _ in 0..max_iters {
        let (q_basis, active_kept) = orthonormalize_active(a_rows, &active, n);
        active = active_kept;

        let mut p: Vec<f64> = g.iter().map(|&gi| -gi).collect();
        project_out(&mut p, &q_basis);

        let mut d_perp = d.clone();
        project_out(&mut d_perp, &q_basis);
        let d_norm = norm2(&d);
        let on_sphere = d_norm >= rho - 1e-8 * rho;
        let d_perp_norm = norm2(&d_perp);
        let pn_raw = norm2(&p);
        let mut tangent_mode = false;
        if on_sphere && d_perp_norm <= 1e-10 * rho {
            p.fill(0.0);
        } else if on_sphere && dot(&p, &d_perp) >= -1e-9 * rho * pn_raw {
            let coef = dot(&p, &d_perp) / (d_perp_norm * d_perp_norm);
            for i in 0..n {
                p[i] -= coef * d_perp[i];
            }
            tangent_mode = true;
        }

        let pn = norm2(&p);
        if pn <= 1e-9 * gn {
            let drop = if on_sphere && d_perp_norm <= 1e-10 * rho {
                most_negative_multiplier_degenerate_sphere(
                    a_rows,
                    &active,
                    g,
                    &d,
                    pn_raw > 1e-9 * gn,
                )
            } else {
                let mut rhs = g.to_vec();
                if on_sphere {
                    let mu_ball = (-dot(g, &d_perp) / (d_perp_norm * d_perp_norm)).max(0.0);
                    for i in 0..n {
                        rhs[i] += mu_ball * d[i];
                    }
                }
                most_negative_multiplier(a_rows, &active, &rhs)
            };
            if let Some(drop_pos) = drop {
                active.remove(drop_pos);
                continue;
            }
            return d;
        }

        if tangent_mode && d_perp_norm > 1e-10 * rho {
            let mut d_par = vec![0.0; n];
            for i in 0..n {
                d_par[i] = d[i] - d_perp[i];
            }
            let r_perp = d_perp_norm;
            let u_vec: Vec<f64> = d_perp.iter().map(|&x| x / r_perp).collect();
            let v_vec: Vec<f64> = p.iter().map(|&x| x / pn).collect();

            let gu = dot(g, &u_vec);
            let gv = dot(g, &v_vec);
            let mut theta_max = (-gv).atan2(-gu);
            if theta_max <= 0.0 {
                theta_max = std::f64::consts::PI;
            }

            let mut hit_con: Option<usize> = None;
            for (k, ak) in a_rows.iter().enumerate() {
                if active.contains(&k) {
                    continue;
                }
                let c0 = b[k] + dot(ak, &d_par);
                let cu = r_perp * dot(ak, &u_vec);
                let cv = r_perp * dot(ak, &v_vec);
                if let Some(th) = smallest_trig_root(c0, cu, cv, theta_max) {
                    if th < theta_max {
                        theta_max = th;
                        hit_con = Some(k);
                    }
                }
            }

            for i in 0..n {
                d[i] =
                    d_par[i] + r_perp * (theta_max.cos() * u_vec[i] + theta_max.sin() * v_vec[i]);
            }
            project_to_ball(&mut d, rho);
            if let Some(k) = hit_con {
                if !active.contains(&k) && active.len() < n {
                    active.push(k);
                }
            }
        } else {
            let mut p_unit = p;
            for v in &mut p_unit {
                *v /= pn;
            }
            let alpha_ball = ball_step_limit(&d, &p_unit, rho);
            let mut alpha = alpha_ball;
            let mut hit_con: Option<usize> = None;
            for (k, ak) in a_rows.iter().enumerate() {
                if active.contains(&k) {
                    continue;
                }
                let ap = dot(ak, &p_unit);
                if ap < -LP_TOL {
                    let slack = (b[k] + dot(ak, &d)).max(0.0);
                    let step = slack / (-ap);
                    if step < alpha - LP_TOL * rho {
                        alpha = step;
                        hit_con = Some(k);
                    }
                }
            }
            for i in 0..n {
                d[i] += alpha * p_unit[i];
            }
            project_to_ball(&mut d, rho);
            if let Some(k) = hit_con {
                if !active.contains(&k) && active.len() < n {
                    active.push(k);
                }
            } else if alpha <= LP_TOL * rho {
                return d;
            }
        }
    }
    d
}

fn smallest_trig_root(c0: f64, cu: f64, cv: f64, upper: f64) -> Option<f64> {
    // theta = 0에서 이미 위반/경계 상태이며 +theta로 즉시 감소하거나(1차) 접선 오목(2차)이면 즉시 막는다.
    if (c0 + cu <= 0.0 && cv < -LP_TOL) || (c0 + cu <= LP_TOL && cv.abs() <= LP_TOL && cu > LP_TOL)
    {
        return Some(0.0);
    }
    let amp = cu.hypot(cv);
    if amp <= LP_TOL {
        return None;
    }
    let ratio = -c0 / amp;
    if !(-1.0..=1.0).contains(&ratio) {
        return None;
    }
    let phi = cv.atan2(cu);
    let delta = ratio.acos();
    let tau = std::f64::consts::TAU;
    let mut best: Option<f64> = None;
    for candidate in [phi + delta, phi - delta] {
        let mut th = candidate.rem_euclid(tau);
        if (th <= 1e-11 || th >= tau - 1e-11) && c0 + cu <= LP_TOL && cv < -LP_TOL {
            th = 0.0;
        }
        if th > upper {
            continue;
        }
        let deriv = -cu * th.sin() + cv * th.cos();
        if deriv < -LP_TOL && best.is_none_or(|prev| th < prev) {
            best = Some(th);
        }
    }
    best
}

fn min_norm_in_hull(vecs: &[&Vec<f64>], n: usize) -> Vec<f64> {
    if vecs.len() == 1 {
        return vecs[0].clone();
    }
    let mut x = vecs[0].clone();
    for _ in 0..48 {
        let mut best_v = vecs[0];
        let mut best_dot = dot(&x, best_v);
        for &v in &vecs[1..] {
            let d = dot(&x, v);
            if d < best_dot {
                best_dot = d;
                best_v = v;
            }
        }
        let mut diff = vec![0.0; n];
        for i in 0..n {
            diff[i] = best_v[i] - x[i];
        }
        let denom = dot(&diff, &diff);
        if denom <= EPS {
            break;
        }
        let numer = -dot(&x, &diff);
        if numer <= EPS {
            break;
        }
        let alpha = (numer / denom).clamp(0.0, 1.0);
        for i in 0..n {
            x[i] += alpha * diff[i];
        }
    }
    x
}

fn orthonormalize_active(
    a_rows: &[Vec<f64>],
    active: &[usize],
    n: usize,
) -> (Vec<Vec<f64>>, Vec<usize>) {
    let mut q_basis: Vec<Vec<f64>> = Vec::with_capacity(active.len().min(n));
    let mut kept: Vec<usize> = Vec::with_capacity(active.len().min(n));
    for &idx in active {
        let mut v = a_rows[idx].clone();
        let orig_norm = norm2(&v);
        if orig_norm <= LP_TOL {
            continue;
        }
        project_out(&mut v, &q_basis);
        let vn = norm2(&v);
        if vn > 1e-8 * orig_norm {
            for x in &mut v {
                *x /= vn;
            }
            q_basis.push(v);
            kept.push(idx);
            if kept.len() == n {
                break;
            }
        }
    }
    (q_basis, kept)
}

fn project_out(v: &mut [f64], basis: &[Vec<f64>]) {
    for q in basis {
        let c = dot(v, q);
        for (vi, &qi) in v.iter_mut().zip(q) {
            *vi -= c * qi;
        }
    }
}

fn most_negative_multiplier(a_rows: &[Vec<f64>], active: &[usize], rhs: &[f64]) -> Option<usize> {
    let k = active.len();
    if k == 0 {
        return None;
    }
    let mut gram = vec![0.0; k * k];
    let mut b = vec![0.0; k];
    for i in 0..k {
        let ai = &a_rows[active[i]];
        b[i] = dot(ai, rhs);
        for j in 0..k {
            gram[i * k + j] = dot(ai, &a_rows[active[j]]);
        }
    }
    let lambda = solve_linear(&gram, &b, k)?;
    let mut worst: Option<(usize, f64)> = None;
    for (pos, &lam) in lambda.iter().enumerate() {
        if lam < -1e-8 && worst.is_none_or(|(_, prev)| lam < prev) {
            worst = Some((pos, lam));
        }
    }
    worst.map(|(pos, _)| pos)
}

/// `d`가 구 경계 위이고 활성 제약 공간 `span(A)` 안에 놓여 `d_perp = 0`인 퇴화 경우의 KKT 승수 검사.
/// `d = A^T alpha`와 `g + mu_ball * d = A^T (lambda_0 + mu_ball * alpha)`에서 모든 `alpha_i > 0`
/// 성분을 비음으로 만드는 최소 `mu_req >= 0`를 택해 구 안쪽(`alpha_j <= 0`)으로 내려가는 제약만 해제한다.
/// 또한 `span(A)` 직교 방향 하강 성분(`has_perp_descent`)이 남아 있으면 `alpha_j < 0`인 구 안쪽 제약을
/// 해제해 직교 대원 호 이동을 연다.
fn most_negative_multiplier_degenerate_sphere(
    a_rows: &[Vec<f64>],
    active: &[usize],
    g: &[f64],
    d: &[f64],
    has_perp_descent: bool,
) -> Option<usize> {
    let k = active.len();
    if k == 0 {
        return None;
    }
    let mut gram = vec![0.0; k * k];
    let mut bg = vec![0.0; k];
    let mut bd = vec![0.0; k];
    for i in 0..k {
        let ai = &a_rows[active[i]];
        bg[i] = dot(ai, g);
        bd[i] = dot(ai, d);
        for j in 0..k {
            gram[i * k + j] = dot(ai, &a_rows[active[j]]);
        }
    }
    let lambda0 = solve_linear(&gram, &bg, k)?;
    let alpha = solve_linear(&gram, &bd, k)?;
    let mut mu_req = 0.0f64;
    for (&l0, &a) in lambda0.iter().zip(&alpha) {
        if a > 1e-10 && l0 < 0.0 {
            mu_req = mu_req.max(-l0 / a);
        }
    }
    let mut worst: Option<(usize, f64)> = None;
    for (pos, (&l0, &a)) in lambda0.iter().zip(&alpha).enumerate() {
        let lam = l0 + mu_req * a;
        if lam < -1e-8 && worst.is_none_or(|(_, prev)| lam < prev) {
            worst = Some((pos, lam));
        }
    }
    if let Some((pos, _)) = worst {
        return Some(pos);
    }
    if has_perp_descent {
        let mut inward: Option<(usize, f64)> = None;
        for (pos, &a) in alpha.iter().enumerate() {
            if a < -1e-10 && inward.is_none_or(|(_, prev)| a < prev) {
                inward = Some((pos, a));
            }
        }
        return inward.map(|(pos, _)| pos);
    }
    None
}

fn ball_step_limit(d: &[f64], unit_dir: &[f64], rho: f64) -> f64 {
    let dp = dot(d, unit_dir);
    let rem = (rho * rho - dot(d, d)).max(0.0);
    let disc = (dp * dp + rem).max(0.0).sqrt();
    (-dp + disc).max(0.0)
}

fn arc_point(d: &[f64], unit_tangent: &[f64], rho: f64, theta: f64) -> Vec<f64> {
    let dn = norm2(d).max(EPS);
    let mut out = vec![0.0; d.len()];
    let c = theta.cos();
    let s = theta.sin();
    for i in 0..d.len() {
        out[i] = rho * (c * (d[i] / dn) + s * unit_tangent[i]);
    }
    project_to_ball(&mut out, rho);
    out
}

fn project_to_ball(d: &mut [f64], rho: f64) {
    let nrm = norm2(d);
    if nrm > rho {
        let s = rho / nrm;
        for v in d {
            *v *= s;
        }
    }
}

pub(super) fn dot(a: &[f64], b: &[f64]) -> f64 {
    a.iter().zip(b).map(|(&x, &y)| x * y).sum()
}

pub(super) fn norm2(a: &[f64]) -> f64 {
    dot(a, a).sqrt()
}

pub(super) fn dist2(a: &[f64], b: &[f64]) -> f64 {
    a.iter()
        .zip(b)
        .map(|(&x, &y)| {
            let d = x - y;
            d * d
        })
        .sum::<f64>()
        .sqrt()
}

pub(super) fn mat_vec(mat: &[f64], v: &[f64], n: usize) -> Vec<f64> {
    (0..n).map(|i| dot(&mat[i * n..(i + 1) * n], v)).collect()
}

/// 부분 피벗 가우스-조르당 소거로 `n x n` 정방행렬의 역행렬을 구한다. 특이하면 `None`.
pub(super) fn invert_square(mat: &[f64], n: usize) -> Option<Vec<f64>> {
    let mut a = mat.to_vec();
    let mut inv = vec![0.0; n * n];
    for i in 0..n {
        inv[i * n + i] = 1.0;
    }
    for col in 0..n {
        let mut piv_row = col;
        let mut max_val = a[col * n + col].abs();
        for row in (col + 1)..n {
            let val = a[row * n + col].abs();
            if val > max_val {
                max_val = val;
                piv_row = row;
            }
        }
        if max_val <= EPS {
            return None;
        }
        if piv_row != col {
            for j in 0..n {
                a.swap(col * n + j, piv_row * n + j);
                inv.swap(col * n + j, piv_row * n + j);
            }
        }
        let inv_piv = 1.0 / a[col * n + col];
        for j in 0..n {
            a[col * n + j] *= inv_piv;
            inv[col * n + j] *= inv_piv;
        }
        for row in 0..n {
            if row == col {
                continue;
            }
            let factor = a[row * n + col];
            if factor == 0.0 {
                continue;
            }
            for j in 0..n {
                a[row * n + j] -= factor * a[col * n + j];
                inv[row * n + j] -= factor * inv[col * n + j];
            }
        }
    }
    Some(inv)
}

fn solve_linear(mat: &[f64], rhs: &[f64], n: usize) -> Option<Vec<f64>> {
    let mut a = mat.to_vec();
    let mut b = rhs.to_vec();
    for col in 0..n {
        let mut piv_row = col;
        let mut max_val = a[col * n + col].abs();
        for row in (col + 1)..n {
            let val = a[row * n + col].abs();
            if val > max_val {
                max_val = val;
                piv_row = row;
            }
        }
        if max_val <= EPS {
            return None;
        }
        if piv_row != col {
            for j in col..n {
                a.swap(col * n + j, piv_row * n + j);
            }
            b.swap(col, piv_row);
        }
        let piv = a[col * n + col];
        for row in (col + 1)..n {
            let factor = a[row * n + col] / piv;
            if factor == 0.0 {
                continue;
            }
            for j in (col + 1)..n {
                a[row * n + j] -= factor * a[col * n + j];
            }
            b[row] -= factor * b[col];
        }
    }
    let mut x = vec![0.0; n];
    for i in (0..n).rev() {
        let mut sum = b[i];
        for j in (i + 1)..n {
            sum -= a[i * n + j] * x[j];
        }
        x[i] = sum / a[i * n + i];
    }
    Some(x)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn kkt_multiplier_on_sphere_uses_full_d_not_only_d_perp() {
        // rho=1, g=(-0.7, -1.0), a_0=(1, 0), b_0=-0.6 (즉 d_x >= 0.6), d=(0.6, 0.8).
        // 구 경계 위에서 a_0가 활성이며 lambda_0 = g_x + mu_ball * d_x = -0.7 + 1.25 * 0.6 = +0.05 > 0.
        let g = [-0.7, -1.0];
        let a_rows = vec![vec![1.0, 0.0]];
        let c = [-0.6];
        let (d, viol) = solve_trust_region_lp(&g, &a_rows, &c, 1.0);
        assert!(viol <= 1e-8, "viol={viol}, d={d:?}");
        assert!(
            (d[0] - 0.6).abs() < 1e-6 && (d[1] - 0.8).abs() < 1e-6,
            "expected (0.6, 0.8), got {d:?}"
        );
    }

    #[test]
    fn smallest_trig_root_handles_negative_epsilon_boundary_root() {
        // c0 = -1e-15, cu = 0, cv = -1 -> phi = -pi/2, delta = pi/2 - 1e-15 -> phi + delta = -1e-15.
        // rem_euclid(TAU)로 6.283...이 되더라도 0.0 경계근으로 잡혀야 한다.
        let root = smallest_trig_root(-1e-15, 0.0, -1.0, std::f64::consts::PI);
        assert_eq!(
            root,
            Some(0.0),
            "boundary root at -1e-15 must not be dropped"
        );
    }

    #[test]
    fn smallest_trig_root_blocks_slightly_violated_or_tangent_concave_constraint() {
        // 1) 이미 LP_TOL(1e-10)만큼 위반돼 있고 cv < 0으로 더 감소하는 제약은 즉시 0.0에서 막아야 한다.
        assert_eq!(
            smallest_trig_root(-1e-10, 0.0, -1.0, std::f64::consts::PI),
            Some(0.0),
            "violated boundary constraint at -1e-10 must block immediately"
        );
        // 2) c0 + cu = 0, cv = 0, cu > 0 (f(0)=0, f'(0)=0, f''(0)=-cu<0):
        // rho=1, g=(-1,-1), d_x >= 1 에서 유일한 실행 가능점 d=(1,0)을 이탈하면 안 된다.
        let g = [-1.0, -1.0];
        let a_rows = vec![vec![1.0, 0.0]];
        let c = [-1.0];
        let (d, viol) = solve_trust_region_lp(&g, &a_rows, &c, 1.0);
        assert!(
            viol <= 1e-8,
            "tangent concave constraint must not be violated: viol={viol}, d={d:?}"
        );
        assert!(
            (d[0] - 1.0).abs() < 1e-6 && d[1].abs() < 1e-6,
            "expected (1, 0), got {d:?}"
        );
    }

    #[test]
    fn degenerate_sphere_kkt_drops_inward_constraint_without_cycling_outward_one() {
        // 1) a_0=(1,0), d=(1,0), g=(-1,-1): 구 바깥 방향 제약만 활성이므로 해제 금지(None).
        let a1 = vec![vec![1.0, 0.0]];
        assert_eq!(
            most_negative_multiplier_degenerate_sphere(&a1, &[0], &[-1.0, -1.0], &[1.0, 0.0], true,),
            None
        );
        // 2) a_0=(1,0,0), a_1=(0,1,0), d=(0.6,-0.8,0), g=(-1,-1,0):
        // a_0는 구 바깥(alpha_0=+0.6), a_1은 구 안쪽(alpha_1=-0.8)이므로 a_1(pos=1)만 해제해야 한다.
        let a2 = vec![vec![1.0, 0.0, 0.0], vec![0.0, 1.0, 0.0]];
        assert_eq!(
            most_negative_multiplier_degenerate_sphere(
                &a2,
                &[0, 1],
                &[-1.0, -1.0, 0.0],
                &[0.6, -0.8, 0.0],
                false,
            ),
            Some(1)
        );
        // 3) a_0=(1,0,0), a_1=(0,-1,0), d=(0.6,0.8,0), g=(0,0,-1):
        // lambda0=[0,0]이지만 직교 하강 방향 g_perp=(0,0,-1)이 존재하고 a_1이 구 안쪽(alpha_1=-0.8)이므로
        // a_1(pos=1)을 해제해 구 경계 호 이동을 열어야 한다.
        let a3 = vec![vec![1.0, 0.0, 0.0], vec![0.0, -1.0, 0.0]];
        assert_eq!(
            most_negative_multiplier_degenerate_sphere(
                &a3,
                &[0, 1],
                &[0.0, 0.0, -1.0],
                &[0.6, 0.8, 0.0],
                true,
            ),
            Some(1)
        );
    }

    #[test]
    fn tangent_step_on_sphere_moves_when_gradient_is_orthogonal_to_d() {
        // rho=1, d=(1, 0) 구 경계, 제약 d_x <= 1, g=(0, -1): dot(p, d_perp) = 0 이어도
        // 대원 호를 따라 (0, 1)로 이동해 g^T d = -1 을 달성해야 한다.
        let d = minimize_linear_on_ball(
            &[0.0, -1.0],
            &[vec![-1.0, 0.0]],
            &[1.0],
            vec![1.0, 0.0],
            1.0,
        );
        assert!(
            d[0].abs() < 1e-6 && (d[1] - 1.0).abs() < 1e-6,
            "expected (0, 1), got {d:?}"
        );
    }
}
