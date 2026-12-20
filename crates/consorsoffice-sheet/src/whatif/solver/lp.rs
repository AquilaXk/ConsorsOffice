//! `단순 LP`: 계수를 한 걸음씩 재서 선형 모델을 만들고 자체 유계 변수 2단계 단체법·분기 한정([`super::lp_engine`])으로 푼다.

use super::lp_engine::{CmpOp, Direction, LpError, LpOutcome, LpProblem};
use super::model::{Model, Side};
use super::{Goal, Relation, SolveOutcome, SolveStatus, SolverProblem, MAX_NODES};
use crate::whatif::WhatIfError;

/// 선형 확인 허용 오차(상대).
const LINEAR_TOL: f64 = 1e-7;
/// 계수 0으로 보는 크기.
const ZERO_COEF: f64 = 1e-12;
/// 제한 조건 만족 허용 오차.
pub(super) const FEASIBLE_TOL: f64 = 1e-6;

/// 읽은 셀들을 `상수 + 계수 · x`로 본 모델. `coef[i][k]`는 변수 `i`가 셀 `k`에 주는 계수다.
pub(super) struct Linear {
    pub(super) constant: Vec<f64>,
    pub(super) coef: Vec<Vec<f64>>,
}

pub(super) fn solve(
    model: &mut Model<'_>,
    problem: &SolverProblem,
) -> Result<SolveOutcome, WhatIfError> {
    match run(model, problem) {
        Err(WhatIfError::Cancelled) => {
            Ok(finish(model, SolveStatus::Cancelled, model.start.clone()))
        }
        other => other,
    }
}

fn finish(model: &Model<'_>, status: SolveStatus, values: Vec<f64>) -> SolveOutcome {
    SolveOutcome {
        status,
        values,
        objective: None,
        points: model.points,
        report: None,
    }
}

fn not_number() -> WhatIfError {
    WhatIfError::Invalid("해 찾기: 목표 셀이나 제한 조건 셀의 값이 숫자가 아닙니다.".to_string())
}

fn run(model: &mut Model<'_>, problem: &SolverProblem) -> Result<SolveOutcome, WhatIfError> {
    let Some(lin) = linearize(model)? else {
        return Ok(finish(model, SolveStatus::NotLinear, model.start.clone()));
    };
    let n = model.vars.len();
    let mut lp = LpProblem::new(match problem.goal {
        Goal::Max => Direction::Maximize,
        _ => Direction::Minimize,
    });
    let objective_coef = |i: usize| match problem.goal {
        Goal::Value(_) => 0.0,
        _ => lin.coef[i][0],
    };
    let lower = if problem.assume_non_negative {
        0.0
    } else {
        f64::NEG_INFINITY
    };
    let vars: Vec<usize> = (0..n)
        .map(|i| {
            if model.binary[i] {
                lp.add_binary_var(objective_coef(i))
            } else if model.integer[i] {
                lp.add_integer_var(objective_coef(i), (lower, f64::INFINITY))
            } else {
                lp.add_var(objective_coef(i), (lower, f64::INFINITY))
            }
        })
        .collect();
    let mut infeasible = false;
    for row in &model.rows {
        let mut terms = Vec::new();
        for (i, &var) in vars.iter().enumerate() {
            let c = lin.coef[i][row.lhs] - rhs_coef(&lin, i, row.rhs);
            if c.abs() > ZERO_COEF {
                terms.push((var, c));
            }
        }
        let bound = rhs_const(&lin, row.rhs) - lin.constant[row.lhs];
        if !terms.is_empty() {
            lp.add_constraint(terms, op_of(row.relation), bound);
        } else {
            infeasible |= !holds(row.relation, 0.0, bound);
        }
    }
    if let Goal::Value(target) = problem.goal {
        if !target.is_finite() {
            return Err(WhatIfError::Invalid(
                "해 찾기: 목표 지정값이 올바른 숫자가 아닙니다.".to_string(),
            ));
        }
        let terms: Vec<(usize, f64)> = vars
            .iter()
            .enumerate()
            .filter_map(|(i, &var)| {
                (lin.coef[i][0].abs() > ZERO_COEF).then_some((var, lin.coef[i][0]))
            })
            .collect();
        let bound = target - lin.constant[0];
        if !terms.is_empty() {
            lp.add_constraint(terms, CmpOp::Eq, bound);
        } else {
            infeasible |= !holds(Relation::Eq, 0.0, bound);
        }
    }
    if infeasible {
        return Ok(finish(model, SolveStatus::Infeasible, model.start.clone()));
    }
    for group in &model.all_different {
        let m = group.len();
        if m == 0 {
            continue;
        }
        if m > 2 && group.iter().any(|&vi| model.binary[vi]) {
            return Ok(finish(model, SolveStatus::Infeasible, model.start.clone()));
        }
        let mut p_vars = Vec::with_capacity(m * m);
        for _ in 0..(m * m) {
            p_vars.push(lp.add_binary_var(0.0));
        }
        for (a, &vi) in group.iter().enumerate() {
            let row_terms: Vec<(usize, f64)> = (0..m).map(|k| (p_vars[a * m + k], 1.0)).collect();
            lp.add_constraint(row_terms, CmpOp::Eq, 1.0);
            let mut link_terms = Vec::with_capacity(m + 1);
            link_terms.push((vars[vi], 1.0));
            for k in 0..m {
                link_terms.push((p_vars[a * m + k], -((k + 1) as f64)));
            }
            lp.add_constraint(link_terms, CmpOp::Eq, 0.0);
        }
        for k in 0..m {
            let col_terms: Vec<(usize, f64)> = (0..m).map(|a| (p_vars[a * m + k], 1.0)).collect();
            lp.add_constraint(col_terms, CmpOp::Eq, 1.0);
        }
    }
    let (status, values) = match drive(&lp, |_| model.cancelled()) {
        Ok((_, true)) => return Ok(finish(model, SolveStatus::Cancelled, model.start.clone())),
        Ok((LpOutcome::Optimal(raw), false)) => {
            let values = raw
                .iter()
                .take(n)
                .enumerate()
                .map(|(i, &v)| settle(model, i, v))
                .collect();
            (SolveStatus::Optimal, values)
        }
        Ok((LpOutcome::Interrupted(Some(raw)), false)) => {
            let values = raw
                .iter()
                .take(n)
                .enumerate()
                .map(|(i, &v)| settle(model, i, v))
                .collect();
            (SolveStatus::LimitReached, values)
        }
        Ok((LpOutcome::Interrupted(None), false)) => {
            (SolveStatus::LimitReached, model.start.clone())
        }
        Err(LpError::Infeasible) => (SolveStatus::Infeasible, model.start.clone()),
        Err(LpError::Unbounded) => (SolveStatus::Unbounded, model.start.clone()),
        Err(err) => return Err(WhatIfError::Invalid(format!("해 찾기: {err}"))),
    };
    let mut outcome = finish(model, status, values);
    let tol = problem.options.precision.max(FEASIBLE_TOL);
    if matches!(status, SolveStatus::Optimal | SolveStatus::LimitReached) {
        let out = model.at(&outcome.values)?;
        outcome.objective = Some(out[0]).filter(|v| v.is_finite());
        outcome.points = model.points;
        if status == SolveStatus::Optimal
            && !model.feasible_all(
                &outcome.values,
                &out,
                problem.options.integer_tolerance,
                tol,
            )
        {
            outcome.status = SolveStatus::Infeasible;
        } else if problem.include_report {
            let init_out: Vec<f64> = (0..lin.constant.len())
                .map(|k| {
                    let mut v = lin.constant[k];
                    for (i, &xi) in model.start.iter().enumerate() {
                        v += lin.coef[i][k] * xi;
                    }
                    v
                })
                .collect();
            outcome.report = Some(super::report::build_report(
                model,
                problem,
                &init_out,
                &outcome.values,
                &out,
                Some(&lin),
            ));
        }
    }
    Ok(outcome)
}

/// 분기 한정 마디를 한 번에 풀 개수. 한 덩어리가 끝날 때마다 중지 요청을 묻는다.
const NODE_CHUNK: u64 = 2_000;

/// 문제를 마디 [`NODE_CHUNK`]개씩 풀고, 덩어리가 끝날 때마다 `should_stop(덩어리 번호)`를 묻는다. 마디 합계는 [`MAX_NODES`]까지다.
/// 돌려주는 참은 중지 요청으로 멈췄다는 뜻이다.
fn drive(
    lp: &LpProblem,
    should_stop: impl FnMut(u32) -> bool,
) -> Result<(LpOutcome, bool), LpError> {
    lp.solve_chunked(NODE_CHUNK, MAX_NODES, should_stop)
}

/// 정수·이진 변수는 가까운 정수로 맞추고 아주 작은 값은 0으로 둔다.
fn settle(model: &Model<'_>, i: usize, value: f64) -> f64 {
    if model.integer[i] {
        value.round()
    } else if value.abs() < ZERO_COEF {
        0.0
    } else {
        value
    }
}

fn op_of(relation: Relation) -> CmpOp {
    match relation {
        Relation::Le => CmpOp::Le,
        Relation::Ge => CmpOp::Ge,
        _ => CmpOp::Eq,
    }
}

pub(super) fn holds(relation: Relation, lhs: f64, rhs: f64) -> bool {
    let slack = FEASIBLE_TOL * (1.0 + rhs.abs());
    match relation {
        Relation::Le => lhs <= rhs + slack,
        Relation::Ge => lhs >= rhs - slack,
        _ => (lhs - rhs).abs() <= slack,
    }
}

fn rhs_coef(lin: &Linear, var: usize, side: Side) -> f64 {
    match side {
        Side::Const(_) => 0.0,
        Side::Out(k) => lin.coef[var][k],
    }
}

fn rhs_const(lin: &Linear, side: Side) -> f64 {
    match side {
        Side::Const(c) => c,
        Side::Out(k) => lin.constant[k],
    }
}

/// 변수마다 한 걸음 옮겨 계수를 재고, 다른 두 점에서 예측과 맞는지 본다. 선형이 아니면 `None`.
fn linearize(model: &mut Model<'_>) -> Result<Option<Linear>, WhatIfError> {
    let n = model.vars.len();
    let base_x = model.start.clone();
    let base = model.at(&base_x)?;
    if base.iter().any(|v| !v.is_finite()) {
        return Err(not_number());
    }
    let mut coef = Vec::with_capacity(n);
    for i in 0..n {
        let mut x = base_x.clone();
        x[i] += 1.0;
        let out = model.at(&x)?;
        if out.iter().any(|v| !v.is_finite()) {
            return Err(not_number());
        }
        coef.push(
            out.iter()
                .zip(&base)
                .map(|(a, b)| a - b)
                .collect::<Vec<_>>(),
        );
    }
    let constant = (0..base.len())
        .map(|k| base[k] - (0..n).map(|i| coef[i][k] * base_x[i]).sum::<f64>())
        .collect();
    let lin = Linear { constant, coef };
    for probe in 0..2 {
        let x: Vec<f64> = (0..n)
            .map(|i| {
                base_x[i]
                    + if probe == 0 {
                        0.5 + 0.37 * i as f64
                    } else {
                        -1.25 - 0.11 * i as f64
                    }
            })
            .collect();
        let out = model.at(&x)?;
        for (k, actual) in out.iter().enumerate() {
            let predicted = lin.constant[k] + (0..n).map(|i| lin.coef[i][k] * x[i]).sum::<f64>();
            let scale = 1.0 + predicted.abs().max(actual.abs());
            if !actual.is_finite()
                || !predicted.is_finite()
                || !scale.is_finite()
                || (actual - predicted).abs() > LINEAR_TOL * scale
            {
                return Ok(None);
            }
        }
    }
    Ok(Some(lin))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A subset-sum with no solution that the branch and bound can only prove by trying a great many nodes.
    fn hard_problem() -> LpProblem {
        let mut p = LpProblem::new(Direction::Maximize);
        let weights = [
            1_131.0, 2_347.0, 3_571.0, 4_793.0, 5_927.0, 7_177.0, 8_233.0, 9_461.0, 10_657.0,
            11_867.0, 13_037.0, 14_243.0, 15_427.0, 16_661.0, 17_839.0, 19_031.0, 20_233.0,
            21_419.0, 22_651.0, 23_857.0,
        ];
        let vars: Vec<usize> = weights.iter().map(|&w| p.add_binary_var(w)).collect();
        let terms: Vec<(usize, f64)> = vars
            .iter()
            .zip(&weights)
            .map(|(&v, &w)| (v, 2.0 * w))
            .collect();
        p.add_constraint(terms, CmpOp::Eq, 123_457.0);
        p
    }

    #[test]
    fn the_branch_and_bound_runs_in_chunks_and_stops_between_them_when_asked() {
        let mut seen = Vec::new();
        let (outcome, stopped) = drive(&hard_problem(), |chunk| {
            seen.push(chunk);
            chunk >= 3
        })
        .unwrap();
        assert!(
            stopped,
            "the stop request is honoured after the third chunk"
        );
        assert_eq!(seen, [1, 2, 3], "one question per finished chunk, no more");
        assert!(!outcome.is_optimal());
    }

    #[test]
    fn without_a_stop_request_the_search_ends_at_the_node_budget() {
        let mut chunks = 0;
        let result = drive(&hard_problem(), |chunk| {
            chunks = chunk;
            false
        });
        assert!(chunks <= (MAX_NODES / NODE_CHUNK) as u32, "{chunks}");
        // Either the problem is proved infeasible inside the budget or the budget ends it: never a hang.
        assert!(result.is_err() || matches!(result, Ok((_, false))));
    }

    #[test]
    fn beale_cycling_lp_terminates_optimally_under_bland_rule() {
        // Beale(1955) 고전 순환 LP: min -0.75 x1 + 20 x2 - 0.5 x3 + 6 x4
        // s.t. 0.25 x1 - 8 x2 - x3 + 9 x4 <= 0, 0.5 x1 - 12 x2 - 0.5 x3 + 3 x4 <= 0, x3 <= 1, x >= 0.
        // 최적해: x1=1, x2=0, x3=1, x4=0 -> 목적값 -1.25.
        let mut p = LpProblem::new(Direction::Minimize);
        let x1 = p.add_var(-0.75, (0.0, f64::INFINITY));
        let x2 = p.add_var(20.0, (0.0, f64::INFINITY));
        let x3 = p.add_var(-0.5, (0.0, f64::INFINITY));
        let x4 = p.add_var(6.0, (0.0, f64::INFINITY));
        p.add_constraint(
            vec![(x1, 0.25), (x2, -8.0), (x3, -1.0), (x4, 9.0)],
            CmpOp::Le,
            0.0,
        );
        p.add_constraint(
            vec![(x1, 0.5), (x2, -12.0), (x3, -0.5), (x4, 3.0)],
            CmpOp::Le,
            0.0,
        );
        p.add_constraint(vec![(x3, 1.0)], CmpOp::Le, 1.0);
        let (outcome, stopped) = drive(&p, |_| false).unwrap();
        assert!(!stopped);
        let LpOutcome::Optimal(vals) = outcome else {
            panic!("expected optimal solution");
        };
        let obj = -0.75 * vals[0] + 20.0 * vals[1] - 0.5 * vals[2] + 6.0 * vals[3];
        assert!((obj - (-1.25)).abs() < 1e-6, "obj={obj}, vals={vals:?}");
    }

    #[test]
    fn free_variables_and_mixed_integer_knapsack_solve_accurately() {
        // 부호 제한 없는 변수: min x + y s.t. x >= -3, y >= -2 -> (-3, -2).
        let mut p = LpProblem::new(Direction::Minimize);
        let x = p.add_var(1.0, (f64::NEG_INFINITY, f64::INFINITY));
        let y = p.add_var(1.0, (f64::NEG_INFINITY, f64::INFINITY));
        p.add_constraint(vec![(x, 1.0)], CmpOp::Ge, -3.0);
        p.add_constraint(vec![(y, 1.0)], CmpOp::Ge, -2.0);
        let (LpOutcome::Optimal(vals), false) = drive(&p, |_| false).unwrap() else {
            panic!("expected optimal free-variable LP");
        };
        assert!((vals[0] + 3.0).abs() < 1e-6 && (vals[1] + 2.0).abs() < 1e-6);

        // 0-1 배낭 문제: max 10x0 + 13x1 + 18x2 + 31x3 + 7x4 s.t. 2x0 + 3x1 + 4x2 + 7x3 + 2x4 <= 10.
        // 최적: x0=1, x2=1, x3=0 -> 28 vs x1=1, x3=1 -> 44 (무게 10).
        let mut kp = LpProblem::new(Direction::Maximize);
        let v = [10.0, 13.0, 18.0, 31.0, 7.0];
        let w = [2.0, 3.0, 4.0, 7.0, 2.0];
        let vars: Vec<usize> = v.iter().map(|&val| kp.add_binary_var(val)).collect();
        kp.add_constraint(vars.into_iter().zip(w).collect(), CmpOp::Le, 10.0);
        let (LpOutcome::Optimal(sol), false) = drive(&kp, |_| false).unwrap() else {
            panic!("expected optimal knapsack");
        };
        let total_v: f64 = sol.iter().zip(v).map(|(&xi, vi)| xi * vi).sum();
        assert!((total_v - 44.0).abs() < 1e-6, "sol={sol:?} total={total_v}");
    }

    #[test]
    fn milp_does_not_prune_tiny_objective_improvement() {
        // 이진 A1, A2: min 1e-8*A1 + 2e-8*A2 s.t. 2*A1 + A2 >= 1 -> 최적 (1, 0), 목적값 1e-8.
        let mut p = LpProblem::new(Direction::Minimize);
        let a1 = p.add_binary_var(1e-8);
        let a2 = p.add_binary_var(2e-8);
        p.add_constraint(vec![(a1, 2.0), (a2, 1.0)], CmpOp::Ge, 1.0);
        let (LpOutcome::Optimal(sol), false) = drive(&p, |_| false).unwrap() else {
            panic!("expected optimal solution");
        };
        assert!(
            (sol[0] - 1.0).abs() < 1e-6 && sol[1].abs() < 1e-6,
            "expected (1, 0), got {sol:?}"
        );
    }

    #[test]
    fn large_lower_bound_integer_variable_does_not_loop() {
        let mut p = LpProblem::new(Direction::Minimize);
        let x = p.add_integer_var(1.0, (1e8, 1e8 + 10.0));
        p.add_constraint(vec![(x, 1.0)], CmpOp::Ge, 1e8 + 0.5);
        let (LpOutcome::Optimal(sol), false) = p.solve_chunked(100, 1_000, |_| false).unwrap()
        else {
            panic!("expected optimal solution");
        };
        assert!((sol[0] - (1e8 + 1.0)).abs() < 1e-6, "sol={sol:?}");
    }
}
