//! `GRG 비선형`의 자리: 도함수 없이 제한 조건을 다루는 자체 Powell COBYLA 신뢰 영역 해법([`super::nlp_engine`])을
//! 평가 횟수 예산([`MAX_GRG_POINTS`])과 취소 표지 안에서 실행한다. 정수·이진 제한 조건은 지원하지 않는다(거부).

use super::model::{Model, Side};
use super::nlp_engine::{minimize, EvalError, NlpStatus};
use super::{Goal, Relation, SolveOutcome, SolveStatus, SolverProblem, MAX_GRG_POINTS};
use crate::whatif::WhatIfError;

/// 제한 조건 만족 허용 오차(COBYLA의 정밀도에 맞춘다).
const FEASIBLE_TOL: f64 = 1e-4;
/// 계산할 수 없는 점에 주는 벌점.
const PENALTY: f64 = 1e30;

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
    if model.integer.iter().any(|&i| i) {
        return Err(WhatIfError::Invalid(
            "해 찾기: GRG 비선형 해법은 정수·이진 제한 조건을 지원하지 않습니다.".to_string(),
        ));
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
    let result = minimize(&start, &bounds, &rho, conv_tol, conv_tol, |scaled_x| {
        if model.points >= max_points {
            return Err(EvalError::Limit);
        }
        let unscaled: Vec<f64> = scaled_x
            .iter()
            .zip(&scales)
            .map(|(&v, &s)| v * s)
            .collect();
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
        Ok((obj, cons))
    })?;

    let unscaled_x: Vec<f64> = result
        .x
        .iter()
        .zip(&scales)
        .map(|(&v, &s)| v * s)
        .collect();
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
        NlpStatus::LimitReached => {
            return Ok(outcome(
                model,
                SolveStatus::LimitReached,
                unscaled_x,
                None,
                None,
            ));
        }
        NlpStatus::Converged => SolveStatus::Converged,
    };

    let out = match model.at(&unscaled_x) {
        Ok(out) => out,
        Err(WhatIfError::Cancelled) => {
            return Ok(outcome(
                model,
                SolveStatus::Cancelled,
                unscaled_x,
                None,
                None,
            ));
        }
        Err(err) => return Err(err),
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
}
