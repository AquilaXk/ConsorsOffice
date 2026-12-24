//! `GRG 비선형`의 자리: 도함수 없이 제한 조건을 다루는 자체 Powell COBYLA 신뢰 영역 해법([`super::nlp_engine`])을
//! 평가 횟수 예산([`MAX_GRG_POINTS`])과 취소 표지 안에서 실행한다. 정수·이진 제한 조건은 지원하지 않는다(거부).

use super::evolutionary::repair_vector;
use super::model::{Model, Side};
use super::nlp_engine::{minimize_with_payload, EvalError, NlpStatus};
use super::{Goal, Relation, SolveOutcome, SolveStatus, SolverProblem, MAX_GRG_POINTS};
use crate::whatif::WhatIfError;
use std::cmp::Ordering;
use std::collections::BinaryHeap;

/// 제한 조건 만족 허용 오차(COBYLA의 정밀도에 맞춘다).
const FEASIBLE_TOL: f64 = 1e-4;
/// 계산할 수 없는 점에 주는 벌점.
const PENALTY: f64 = 1e30;
/// GRG 비선형 정수·이진·차이값 분기 한정 최대 마디 상한.
const MAX_BB_NODES: usize = 128;

fn goal_value(goal: Goal, objective: f64) -> f64 {
    if !objective.is_finite() {
        return PENALTY;
    }
    match goal {
        Goal::Max => -objective,
        Goal::Min => objective,
        Goal::Value(v) => (objective - v) * (objective - v),
    }
}

/// `row`가 만족될수록 커지는 여유(0 이상이면 만족). `Eq`는 위·아래 두 부등식으로 나눈다.
fn slack(relation: Relation, lhs: f64, rhs: f64, upper: bool) -> f64 {
    if !lhs.is_finite() || !rhs.is_finite() {
        return -PENALTY;
    }
    match (relation, upper) {
        (Relation::Le, _) | (Relation::Eq, true) => rhs - lhs,
        _ => lhs - rhs,
    }
}

pub(super) fn solve(
    model: &mut Model<'_>,
    problem: &SolverProblem,
) -> Result<SolveOutcome, WhatIfError> {
    if model.integer.iter().any(|&i| i) || !model.all_different.is_empty() {
        return solve_discrete_bb(model, problem);
    }
    let lower = if problem.assume_non_negative {
        0.0
    } else {
        -PENALTY
    };
    let scales: Vec<f64> = if problem.options.auto_scaling {
        model.start.iter().map(|v| v.abs().max(1.0)).collect()
    } else {
        vec![1.0; model.vars.len()]
    };
    let bounds: Vec<(f64, f64)> = scales.iter().map(|&s| (lower / s, PENALTY / s)).collect();
    let start: Vec<f64> = model
        .start
        .iter()
        .zip(&scales)
        .map(|(&v, &s)| (v.max(lower)) / s)
        .collect();
    let rho: Vec<f64> = start.iter().map(|v| 0.5 * v.abs().max(1.0)).collect();
    let max_points =
        (u64::from(problem.options.max_iterations).saturating_mul(20)).min(MAX_GRG_POINTS);
    let conv_tol = problem.options.convergence.clamp(1e-12, 1.0);
    let feas_tol = problem.options.precision.max(FEASIBLE_TOL);
    let initial_out = if problem.include_report {
        match model.at(&model.start.clone()) {
            Ok(out) => Some(out),
            Err(WhatIfError::Cancelled) => {
                return Ok(outcome(
                    model,
                    SolveStatus::Cancelled,
                    model.start.clone(),
                    None,
                    None,
                ))
            }
            Err(err) => return Err(err),
        }
    } else {
        None
    };
    let rows: Vec<(usize, Relation, Side, bool)> = model
        .rows
        .iter()
        .flat_map(|r| {
            let both = r.relation == Relation::Eq;
            std::iter::once((r.lhs, r.relation, r.rhs, true))
                .chain(both.then_some((r.lhs, r.relation, r.rhs, false)))
        })
        .collect();
    let result = minimize_with_payload(&start, &bounds, &rho, conv_tol, conv_tol, |scaled_x| {
        if model.points >= max_points {
            return Err(EvalError::Limit);
        }
        let unscaled: Vec<f64> = scaled_x.iter().zip(&scales).map(|(&v, &s)| v * s).collect();
        let out = match model.at(&unscaled) {
            Ok(out) => out,
            Err(WhatIfError::Cancelled) => return Err(EvalError::Cancelled),
            Err(WhatIfError::Limit(_)) => return Err(EvalError::Limit),
            Err(err) => return Err(EvalError::Other(err)),
        };
        let obj = goal_value(problem.goal, out[0]);
        let cons: Vec<f64> = rows
            .iter()
            .map(|&(lhs, relation, rhs, upper)| {
                slack(relation, out[lhs], Model::side(&out, rhs), upper)
            })
            .collect();
        Ok((obj, cons, out))
    })?;

    let unscaled_x: Vec<f64> = result.x.iter().zip(&scales).map(|(&v, &s)| v * s).collect();
    let mut status = match result.status {
        NlpStatus::Cancelled => {
            return Ok(outcome(
                model,
                SolveStatus::Cancelled,
                unscaled_x,
                None,
                None,
            ));
        }
        NlpStatus::LimitReached => SolveStatus::LimitReached,
        NlpStatus::Converged => SolveStatus::Converged,
    };

    let Some(out) = result.payload else {
        return Ok(outcome(model, status, unscaled_x, None, None));
    };
    if status == SolveStatus::Converged && !model.feasible(&out, feas_tol) {
        status = SolveStatus::Infeasible;
    }
    let report = if problem.include_report
        && matches!(status, SolveStatus::Converged | SolveStatus::LimitReached)
    {
        let init = initial_out.as_deref().unwrap_or(&out);
        Some(super::report::build_report(
            model,
            problem,
            init,
            &unscaled_x,
            &out,
            None,
        ))
    } else {
        None
    };
    Ok(outcome(
        model,
        status,
        unscaled_x,
        Some(out[0]).filter(|v| v.is_finite()),
        report,
    ))
}

fn outcome(
    model: &Model<'_>,
    status: SolveStatus,
    values: Vec<f64>,
    objective: Option<f64>,
    report: Option<super::SolverReport>,
) -> SolveOutcome {
    SolveOutcome {
        status,
        values,
        objective,
        points: model.points,
        report,
    }
}

struct BbNode {
    score: f64,
    id: usize,
    bounds: Vec<(f64, f64)>,
    warm_x: Vec<f64>,
}

impl PartialEq for BbNode {
    fn eq(&self, other: &Self) -> bool {
        self.id == other.id
    }
}
impl Eq for BbNode {}
impl PartialOrd for BbNode {
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}
impl Ord for BbNode {
    fn cmp(&self, other: &Self) -> Ordering {
        other
            .score
            .partial_cmp(&self.score)
            .unwrap_or(Ordering::Equal)
            .then_with(|| other.id.cmp(&self.id))
    }
}

fn expand_fixed(free_idx: &[usize], sub_x: &[f64], template: &[f64]) -> Vec<f64> {
    let mut full = template.to_vec();
    for (&var_i, &v) in free_idx.iter().zip(sub_x) {
        full[var_i] = v;
    }
    full
}

struct CobylaNodeSpec<'a> {
    problem: &'a SolverProblem,
    rows: &'a [(usize, Relation, Side, bool)],
    bounds: &'a [(f64, f64)],
    start_world: &'a [f64],
    node_point_cap: u64,
    conv_tol: f64,
}

struct CobylaNodeResult {
    status: NlpStatus,
    x: Vec<f64>,
    out: Option<Vec<f64>>,
}

fn run_cobyla_node(
    model: &mut Model<'_>,
    spec: CobylaNodeSpec<'_>,
) -> Result<CobylaNodeResult, WhatIfError> {
    let CobylaNodeSpec {
        problem,
        rows,
        bounds,
        start_world,
        node_point_cap,
        conv_tol,
    } = spec;
    let mut template = Vec::with_capacity(bounds.len());
    let mut free_idx = Vec::new();
    for (j, (&(lo, hi), &v)) in bounds.iter().zip(start_world).enumerate() {
        let clamped = if v.is_finite() { v.clamp(lo, hi) } else { lo };
        template.push(clamped);
        if (hi - lo).abs() > 1e-9 {
            free_idx.push(j);
        }
    }
    if free_idx.is_empty() {
        if model.points >= node_point_cap {
            return Ok(CobylaNodeResult {
                status: NlpStatus::LimitReached,
                x: template,
                out: None,
            });
        }
        return match model.at(&template) {
            Ok(out) => Ok(CobylaNodeResult {
                status: NlpStatus::Converged,
                x: template,
                out: Some(out),
            }),
            Err(WhatIfError::Cancelled) => Ok(CobylaNodeResult {
                status: NlpStatus::Cancelled,
                x: template,
                out: None,
            }),
            Err(WhatIfError::Limit(_)) => Ok(CobylaNodeResult {
                status: NlpStatus::LimitReached,
                x: template,
                out: None,
            }),
            Err(err) => Err(err),
        };
    }

    let scales: Vec<f64> = free_idx
        .iter()
        .map(|&j| {
            if problem.options.auto_scaling {
                template[j].abs().max(1.0)
            } else {
                1.0
            }
        })
        .collect();
    let sub_bounds: Vec<(f64, f64)> = free_idx
        .iter()
        .zip(&scales)
        .map(|(&j, &s)| (bounds[j].0 / s, bounds[j].1 / s))
        .collect();
    let sub_start: Vec<f64> = free_idx
        .iter()
        .zip(&scales)
        .map(|(&j, &s)| template[j] / s)
        .collect();
    let rho: Vec<f64> = sub_bounds
        .iter()
        .zip(&sub_start)
        .map(|(&(lo, hi), &u0)| {
            let span = (hi - lo).abs();
            let base = 0.5 * u0.abs().max(1.0);
            if span.is_finite() {
                base.min((span * 0.5).max(1e-3))
            } else {
                base
            }
        })
        .collect();

    let res = minimize_with_payload(&sub_start, &sub_bounds, &rho, conv_tol, conv_tol, |sub_x| {
        if model.points >= node_point_cap {
            return Err(EvalError::Limit);
        }
        let unscaled_sub: Vec<f64> = free_idx
            .iter()
            .zip(sub_x.iter().zip(&scales))
            .map(|(&j, (&v, &s))| {
                let raw = v * s;
                if raw.is_finite() {
                    raw.clamp(bounds[j].0, bounds[j].1)
                } else {
                    bounds[j].1
                }
            })
            .collect();
        let full = expand_fixed(&free_idx, &unscaled_sub, &template);
        let out = match model.at(&full) {
            Ok(out) => out,
            Err(WhatIfError::Cancelled) => return Err(EvalError::Cancelled),
            Err(WhatIfError::Limit(_)) => return Err(EvalError::Limit),
            Err(err) => return Err(EvalError::Other(err)),
        };
        let obj = goal_value(problem.goal, out[0]);
        let cons: Vec<f64> = rows
            .iter()
            .map(|&(lhs, relation, rhs, upper)| {
                slack(relation, out[lhs], Model::side(&out, rhs), upper)
            })
            .collect();
        Ok((obj, cons, out))
    })?;
    let unscaled_sub: Vec<f64> = free_idx
        .iter()
        .zip(res.x.iter().zip(&scales))
        .map(|(&j, (&v, &s))| {
            let raw = v * s;
            if raw.is_finite() {
                raw.clamp(bounds[j].0, bounds[j].1)
            } else {
                bounds[j].1
            }
        })
        .collect();
    let full_x = expand_fixed(&free_idx, &unscaled_sub, &template);
    Ok(CobylaNodeResult {
        status: res.status,
        x: full_x,
        out: res.payload,
    })
}

fn try_record_incumbent(
    model: &mut Model<'_>,
    problem: &SolverProblem,
    cand_raw: &[f64],
    bounds: &[(f64, f64)],
    feas_tol: f64,
    int_tol: f64,
    best: &mut Option<(f64, Vec<f64>, Vec<f64>)>,
) -> Result<bool, WhatIfError> {
    let mut x = cand_raw.to_vec();
    repair_vector(&mut x, model, bounds, problem.assume_non_negative);
    let out = model.at(&x)?;
    if !model.feasible_all(&x, &out, int_tol, feas_tol) {
        return Ok(false);
    }
    let score = goal_value(problem.goal, out[0]);
    if best.as_ref().is_none_or(|(bs, _, _)| score < *bs) {
        *best = Some((score, x, out));
        return Ok(true);
    }
    Ok(false)
}

fn pick_all_different_conflict(model: &Model<'_>, x: &[f64]) -> Option<(usize, usize, i64)> {
    for group in &model.all_different {
        let mut seen: Vec<(i64, usize)> = Vec::with_capacity(group.len());
        for &idx in group {
            let val = x[idx].round() as i64;
            if let Some(&(_, prev)) = seen.iter().find(|&&(k, _)| k == val) {
                return Some((prev, idx, val));
            }
            seen.push((val, idx));
        }
    }
    None
}

fn compute_root_bounds(model: &Model<'_>, problem: &SolverProblem) -> Option<Vec<(f64, f64)>> {
    let n = model.vars.len();
    let mut root_bounds: Vec<(f64, f64)> = (0..n)
        .map(|i| {
            if model.binary[i] {
                (0.0, 1.0)
            } else {
                let finite_s = if model.start[i].is_finite() {
                    model.start[i]
                } else {
                    0.0
                };
                let lo: f64 = if problem.assume_non_negative {
                    0.0
                } else {
                    (-1e6_f64).min(finite_s)
                };
                let doubled = finite_s.abs() * 2.0;
                let hi: f64 = if doubled.is_finite() {
                    doubled.max(1e6)
                } else {
                    f64::MAX
                };
                (lo.min(finite_s), hi)
            }
        })
        .collect();
    for group in &model.all_different {
        let m = group.len() as f64;
        for &idx in group {
            root_bounds[idx] = (root_bounds[idx].0.max(1.0), root_bounds[idx].1.min(m));
            if root_bounds[idx].0 > root_bounds[idx].1 {
                return None;
            }
        }
    }
    Some(root_bounds)
}

fn bb_constraint_rows(model: &Model<'_>) -> Vec<(usize, Relation, Side, bool)> {
    model
        .rows
        .iter()
        .flat_map(|r| {
            let both = r.relation == Relation::Eq;
            std::iter::once((r.lhs, r.relation, r.rhs, true))
                .chain(both.then_some((r.lhs, r.relation, r.rhs, false)))
        })
        .collect()
}

fn most_fractional_var(
    model: &Model<'_>,
    x: &[f64],
    bounds: &[(f64, f64)],
    int_tol: f64,
) -> Option<(usize, f64)> {
    let mut frac_var: Option<(usize, f64)> = None;
    for (j, &is_int) in model.integer.iter().enumerate() {
        if !is_int {
            continue;
        }
        let (lo, hi) = bounds[j];
        if (hi - lo).abs() <= 1e-9 {
            continue;
        }
        let diff = (x[j] - x[j].round()).abs();
        if diff > int_tol && frac_var.is_none_or(|(_, best_d)| diff > best_d) {
            frac_var = Some((j, diff));
        }
    }
    frac_var
}

fn push_fractional_branches(
    heap: &mut BinaryHeap<BbNode>,
    next_id: &mut usize,
    bounds: &[(f64, f64)],
    rel_x: &[f64],
    rel_score: f64,
    j: usize,
) {
    let fl = rel_x[j].floor();
    let cl = fl + 1.0;
    if bounds[j].0 <= fl {
        let mut left = bounds.to_vec();
        left[j].1 = left[j].1.min(fl);
        heap.push(BbNode {
            score: rel_score,
            id: *next_id,
            bounds: left,
            warm_x: rel_x.to_vec(),
        });
        *next_id += 1;
    }
    if cl <= bounds[j].1 {
        let mut right = bounds.to_vec();
        right[j].0 = right[j].0.max(cl);
        heap.push(BbNode {
            score: rel_score,
            id: *next_id,
            bounds: right,
            warm_x: rel_x.to_vec(),
        });
        *next_id += 1;
    }
}

#[expect(
    clippy::too_many_arguments,
    reason = "AllDifferent conflict branching builds up to four child nodes from bounds and conflict indices"
)]
fn push_all_different_branches(
    heap: &mut BinaryHeap<BbNode>,
    next_id: &mut usize,
    bounds: &[(f64, f64)],
    rel_x: &[f64],
    rel_score: f64,
    a: usize,
    b: usize,
    k: i64,
) {
    let kf = k as f64;
    let candidates = [
        Some((a, None, Some(kf - 1.0), None)),
        Some((a, Some(kf + 1.0), None, None)),
        Some((a, Some(kf), Some(kf), Some((b, None, Some(kf - 1.0))))),
        Some((a, Some(kf), Some(kf), Some((b, Some(kf + 1.0), None)))),
    ];
    for item in candidates.into_iter().flatten() {
        let (v1, lo1, hi1, second) = item;
        let mut nb = bounds.to_vec();
        if let Some(l) = lo1 {
            nb[v1].0 = nb[v1].0.max(l);
        }
        if let Some(h) = hi1 {
            nb[v1].1 = nb[v1].1.min(h);
        }
        if nb[v1].0 > nb[v1].1 {
            continue;
        }
        if let Some((v2, lo2, hi2)) = second {
            if let Some(l) = lo2 {
                nb[v2].0 = nb[v2].0.max(l);
            }
            if let Some(h) = hi2 {
                nb[v2].1 = nb[v2].1.min(h);
            }
            if nb[v2].0 > nb[v2].1 {
                continue;
            }
        }
        heap.push(BbNode {
            score: rel_score,
            id: *next_id,
            bounds: nb,
            warm_x: rel_x.to_vec(),
        });
        *next_id += 1;
    }
}

fn finalize_discrete_bb(
    model: &mut Model<'_>,
    problem: &SolverProblem,
    best: Option<(f64, Vec<f64>, Vec<f64>)>,
    hit_limit: bool,
    initial_out: Option<Vec<f64>>,
) -> SolveOutcome {
    let Some((_, best_x, best_out)) = best else {
        let st = if hit_limit {
            SolveStatus::LimitReached
        } else {
            SolveStatus::Infeasible
        };
        return outcome(model, st, model.start.clone(), None, None);
    };
    let status = if hit_limit {
        SolveStatus::LimitReached
    } else {
        SolveStatus::Converged
    };
    let final_obj = Some(best_out[0]).filter(|v| v.is_finite());
    let report = if problem.include_report {
        let init = initial_out.as_deref().unwrap_or(&best_out);
        Some(super::report::build_report(
            model, problem, init, &best_x, &best_out, None,
        ))
    } else {
        None
    };
    outcome(model, status, best_x, final_obj, report)
}

fn solve_discrete_bb(
    model: &mut Model<'_>,
    problem: &SolverProblem,
) -> Result<SolveOutcome, WhatIfError> {
    let Some(root_bounds) = compute_root_bounds(model, problem) else {
        return Ok(outcome(
            model,
            SolveStatus::Infeasible,
            model.start.clone(),
            None,
            None,
        ));
    };

    let max_points =
        (u64::from(problem.options.max_iterations).saturating_mul(40)).min(MAX_GRG_POINTS);
    let conv_tol = problem.options.convergence.clamp(1e-12, 1.0);
    let feas_tol = problem.options.precision.max(FEASIBLE_TOL);
    let int_tol = problem.options.integer_tolerance.max(1e-5);
    let initial_out = if problem.include_report {
        Some(model.at(&model.start.clone())?)
    } else {
        None
    };
    let rows = bb_constraint_rows(model);

    let mut heap = BinaryHeap::new();
    let mut next_id = 0usize;
    heap.push(BbNode {
        score: f64::NEG_INFINITY,
        id: next_id,
        bounds: root_bounds.clone(),
        warm_x: model.start.clone(),
    });
    next_id += 1;

    let mut visited = 0usize;
    let mut best: Option<(f64, Vec<f64>, Vec<f64>)> = None;
    let mut hit_limit = false;

    while !heap.is_empty() {
        if model.cancelled() {
            let vals = best.map_or_else(|| model.start.clone(), |(_, x, _)| x);
            return Ok(outcome(model, SolveStatus::Cancelled, vals, None, None));
        }
        if visited >= MAX_BB_NODES || model.points >= max_points {
            hit_limit = true;
            break;
        }
        let Some(node) = heap.pop() else {
            break;
        };
        visited += 1;
        let node_cap = (model.points + (max_points - model.points).min(800)).min(max_points);
        let CobylaNodeResult {
            status: nlp_st,
            x: rel_x,
            out: rel_out_opt,
        } = run_cobyla_node(
            model,
            CobylaNodeSpec {
                problem,
                rows: &rows,
                bounds: &node.bounds,
                start_world: &node.warm_x,
                node_point_cap: node_cap,
                conv_tol,
            },
        )?;
        if nlp_st == NlpStatus::Cancelled {
            let vals = best.map_or_else(|| model.start.clone(), |(_, x, _)| x);
            return Ok(outcome(model, SolveStatus::Cancelled, vals, None, None));
        }
        if model.points < max_points {
            let _ = try_record_incumbent(
                model,
                problem,
                &rel_x,
                &node.bounds,
                feas_tol,
                int_tol,
                &mut best,
            )?;
        }
        if nlp_st == NlpStatus::LimitReached {
            hit_limit = true;
        }
        let Some(rel_out) = rel_out_opt else {
            continue;
        };
        if !model.feasible(&rel_out, feas_tol) {
            continue;
        }
        let rel_score = goal_value(problem.goal, rel_out[0]);
        if model.feasible_all(&rel_x, &rel_out, int_tol, feas_tol) {
            if best.as_ref().is_none_or(|(bs, _, _)| rel_score < *bs) {
                best = Some((rel_score, rel_x, rel_out));
            }
            continue;
        }

        // Branch on most fractional integer/binary variable first, else AllDifferent conflict.
        if let Some((j, _)) = most_fractional_var(model, &rel_x, &node.bounds, int_tol) {
            push_fractional_branches(&mut heap, &mut next_id, &node.bounds, &rel_x, rel_score, j);
        } else if let Some((a, b, k)) = pick_all_different_conflict(model, &rel_x) {
            push_all_different_branches(
                &mut heap,
                &mut next_id,
                &node.bounds,
                &rel_x,
                rel_score,
                a,
                b,
                k,
            );
        }
    }

    Ok(finalize_discrete_bb(
        model,
        problem,
        best,
        hit_limit,
        initial_out,
    ))
}

#[cfg(test)]
mod tests {
    use super::super::nlp_engine::{minimize, EvalError, NlpStatus};

    #[test]
    fn cobyla_solves_equality_and_nonlinear_circle_constraints() {
        // min x^2 + y^2 s.t. x + 2y = 5 -> (1, 2).
        let res = minimize::<()>(
            &[0.0, 0.0],
            &[(-1e30, 1e30), (-1e30, 1e30)],
            &[0.5, 0.5],
            1e-9,
            1e-9,
            |x| {
                let g = x[0] + 2.0 * x[1] - 5.0;
                Ok((x[0] * x[0] + x[1] * x[1], vec![g, -g]))
            },
        )
        .unwrap();
        assert_eq!(res.status, NlpStatus::Converged);
        assert!(
            (res.x[0] - 1.0).abs() < 1e-2 && (res.x[1] - 2.0).abs() < 1e-2,
            "equality: {:?}",
            res.x
        );

        // min -(x + y) s.t. x^2 + y^2 <= 2 -> (1, 1).
        let res = minimize::<()>(
            &[0.1, 0.2],
            &[(0.0, 1e30), (0.0, 1e30)],
            &[0.5, 0.5],
            1e-9,
            1e-9,
            |x| Ok((-(x[0] + x[1]), vec![2.0 - x[0] * x[0] - x[1] * x[1]])),
        )
        .unwrap();
        assert_eq!(res.status, NlpStatus::Converged);
        assert!(
            (res.x[0] - 1.0).abs() < 1e-2 && (res.x[1] - 1.0).abs() < 1e-2,
            "circle: {:?}",
            res.x
        );
    }

    #[test]
    fn cobyla_honours_eval_limit_cancellation_and_non_finite_values() {
        let mut count = 0usize;
        let res = minimize::<()>(
            &[0.0, 0.0],
            &[(-1e30, 1e30), (-1e30, 1e30)],
            &[0.5, 0.5],
            1e-9,
            1e-9,
            |x| {
                count += 1;
                if count > 10 {
                    return Err(EvalError::Limit);
                }
                Ok(((x[0] - 3.0).powi(2) + (x[1] + 2.0).powi(2), vec![]))
            },
        )
        .unwrap();
        assert_eq!(res.status, NlpStatus::LimitReached);

        let mut step = 0usize;
        let res = minimize::<()>(&[0.0], &[(-1e30, 1e30)], &[0.5], 1e-9, 1e-9, |x| {
            step += 1;
            if step == 4 {
                return Err(EvalError::Cancelled);
            }
            // 비유한 값(NaN)도 패닉 없이 벌점으로 처리한다.
            let f = if step == 2 {
                f64::NAN
            } else {
                (x[0] - 2.0).powi(2)
            };
            Ok((f, vec![]))
        })
        .unwrap();
        assert_eq!(res.status, NlpStatus::Cancelled);
    }

    #[test]
    fn cobyla_solves_infeasible_start_after_penalty_promotion() {
        // min 0.1*x + 0.1*y s.t. x + y >= 2, x <= 1, y <= 1, 시작점 (0, 0).
        // 초기 mu=0에서 (0, 0)이 최선이었다가 mu 증가 직후 (1, 0)으로 승격돼도
        // 옛 꼭짓점 기준 step_d를 새 꼭짓점에 적용해 x > 1 영역으로 뛰지 않아야 한다.
        let mut evals = Vec::new();
        let res = minimize::<()>(
            &[0.0, 0.0],
            &[(-1e30, 1e30), (-1e30, 1e30)],
            &[1.0, 1.0],
            1e-9,
            1e-9,
            |x| {
                evals.push(x.to_vec());
                Ok((
                    0.1 * x[0] + 0.1 * x[1],
                    vec![x[0] + x[1] - 2.0, 1.0 - x[0], 1.0 - x[1]],
                ))
            },
        )
        .unwrap();
        assert_eq!(res.status, NlpStatus::Converged);
        // 초기 단체 3점 (0,0), (1,0), (0,1) 직후 첫 신뢰 영역 시험점은 승격된 (1,0) 기준이므로 x <= 1 + 1e-6 이어야 한다.
        assert!(
            evals.len() > 3 && evals[3][0] <= 1.0 + 1e-6 && evals[3][1] <= 1.0 + 1e-6,
            "stale step_d applied after promote_best: eval[3]={:?}",
            evals.get(3)
        );
        assert!(
            (res.x[0] - 1.0).abs() < 1e-2 && (res.x[1] - 1.0).abs() < 1e-2,
            "expected (1, 1), got {:?}",
            res.x
        );
    }

    #[test]
    fn limit_reached_does_not_evaluate_one_extra_point() {
        use super::super::model::Model;
        use super::super::{
            Goal, Method, SolveStatus, SolverOptions, SolverProblem, MAX_GRG_POINTS,
        };
        use crate::whatif::CellAddr;
        use crate::WorkbookEngine;
        use std::sync::atomic::AtomicBool;

        let mut wb = WorkbookEngine::new();
        wb.add_sheet("S");
        wb.set_cell("S", "A1", "0").unwrap();
        wb.set_cell("S", "B1", "=(A1-5)^2").unwrap();
        let problem = SolverProblem {
            objective: CellAddr::new("S", 0, 1).unwrap(),
            goal: Goal::Min,
            variables: vec![CellAddr::new("S", 0, 0).unwrap()],
            constraints: vec![],
            method: Method::Grg,
            assume_non_negative: false,
            options: SolverOptions {
                max_iterations: 1_000,
                ..SolverOptions::default()
            },
            include_report: false,
        };
        let cancel = AtomicBool::new(false);
        let mut model = Model::build(&wb, &problem, &cancel).unwrap();
        model.points = MAX_GRG_POINTS - 2;
        let out = super::solve(&mut model, &problem).unwrap();
        assert_eq!(out.status, SolveStatus::LimitReached);
        assert_eq!(
            out.points, MAX_GRG_POINTS,
            "LimitReached must stop at MAX_GRG_POINTS ({MAX_GRG_POINTS}) without evaluating one extra point, got {}",
            out.points
        );
        assert!(
            out.objective.is_some(),
            "LimitReached should retain cached objective of the best evaluated vertex"
        );
    }

    #[test]
    fn cobyla_activates_penalty_when_infeasible_start_has_zero_objective_change() {
        // min x s.t. y >= 2, x >= 0, y >= 0, 시작점 (0, 0).
        // 초기 mu=0에서 step_d가 +y 방향이면 pred_df=0, pred_dr>0 이다.
        // mu가 0에 머물면 pred_red=0으로 단계가 거부돼 실행 불가 점 (0, 0)에서 멈춘다.
        let res = minimize::<()>(
            &[0.0, 0.0],
            &[(0.0, 1e30), (0.0, 1e30)],
            &[1.0, 1.0],
            1e-9,
            1e-9,
            |x| Ok((x[0], vec![x[1] - 2.0])),
        )
        .unwrap();
        assert_eq!(res.status, NlpStatus::Converged);
        assert!(
            res.x[0].abs() < 1e-2 && (res.x[1] - 2.0).abs() < 1e-2,
            "expected (0, 2), got {:?}",
            res.x
        );
    }

    #[test]
    fn limit_reached_with_include_report_caps_points_and_keeps_consistent_report() {
        use super::super::model::Model;
        use super::super::{Goal, Method, SolveStatus, SolverOptions, SolverProblem};
        use crate::whatif::CellAddr;
        use crate::WorkbookEngine;
        use std::sync::atomic::AtomicBool;

        let mut wb = WorkbookEngine::new();
        wb.add_sheet("S");
        wb.set_cell("S", "A1", "500").unwrap();
        wb.set_cell("S", "A2", "0.005").unwrap();
        wb.set_cell("S", "B1", "=(A1-1000)^2+(1000*A2-1)^2")
            .unwrap();
        let problem = SolverProblem {
            objective: CellAddr::new("S", 0, 1).unwrap(),
            goal: Goal::Min,
            variables: vec![
                CellAddr::new("S", 0, 0).unwrap(),
                CellAddr::new("S", 1, 0).unwrap(),
            ],
            constraints: vec![],
            method: Method::Grg,
            assume_non_negative: true,
            options: SolverOptions {
                max_iterations: 1,
                auto_scaling: true,
                ..SolverOptions::default()
            },
            include_report: true,
        };
        let cancel = AtomicBool::new(false);
        let mut model = Model::build(&wb, &problem, &cancel).unwrap();
        let out = super::solve(&mut model, &problem).unwrap();
        assert_eq!(out.status, SolveStatus::LimitReached);
        assert!(
            out.points <= 20,
            "max_iterations=1 with include_report must not exceed max_points=20, got {}",
            out.points
        );
        let rep = out
            .report
            .expect("LimitReached with include_report builds report");
        let expected_init = (500.0 - 1000.0_f64).powi(2) + (1000.0 * 0.005 - 1.0_f64).powi(2);
        assert!(
            (rep.initial_objective - expected_init).abs() < 1e-6,
            "initial_objective mismatch: {}",
            rep.initial_objective
        );
        assert_eq!(Some(rep.final_objective), out.objective);
    }
}
