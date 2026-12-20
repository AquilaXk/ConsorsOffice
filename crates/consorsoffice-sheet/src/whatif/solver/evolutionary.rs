//! `진화` 해법(Evolutionary Solver, PD-489): 결정적 고정 시드 `xorshift64*` 기반
//! 차분 진화/유전 알고리즘 + 제약 위반 벌점(Deb) + `int`/`bin`/`dif` 수리 연산자.

use super::model::Model;
use super::{Goal, Relation, SolveOutcome, SolveStatus, SolverProblem, MAX_GRG_POINTS};
use crate::whatif::WhatIfError;
use std::cmp::Ordering;

const POP_SIZE: usize = 24;
const MAX_EVO_GENS: u32 = 200;
const STALL_GENS_STOP: u32 = 25;
const SEED: u64 = 0x9E37_79B9_7F4A_7C15;
const DEFAULT_HALF_SPAN: f64 = 128.0;
const BIG_PENALTY: f64 = 1e30;

struct Rng(u64);

impl Rng {
    #[inline]
    fn next_u64(&mut self) -> u64 {
        let mut x = self.0;
        x ^= x >> 12;
        x ^= x << 25;
        x ^= x >> 27;
        self.0 = x;
        x.wrapping_mul(0x2545_F491_4F6C_DD1D)
    }

    #[inline]
    fn next_f64(&mut self) -> f64 {
        let top = self.next_u64() >> 11;
        (top as f64) * (1.0 / ((1u64 << 53) as f64))
    }

    #[inline]
    fn next_usize(&mut self, upper: usize) -> usize {
        if upper <= 1 {
            0
        } else {
            (self.next_u64() as usize) % upper
        }
    }
}

#[derive(Clone)]
struct Candidate {
    x: Vec<f64>,
    out: Vec<f64>,
    feasible: bool,
    violation: f64,
    obj_score: f64,
}

impl Candidate {
    fn beats(&self, other: &Self) -> bool {
        match (self.feasible, other.feasible) {
            (true, false) => true,
            (false, true) => false,
            (false, false) => {
                if (self.violation - other.violation).abs() > 1e-12 {
                    self.violation < other.violation
                } else {
                    self.obj_score < other.obj_score
                }
            }
            (true, true) => self.obj_score < other.obj_score,
        }
    }
}

fn goal_score(goal: Goal, raw_obj: f64) -> f64 {
    if !raw_obj.is_finite() {
        return BIG_PENALTY;
    }
    match goal {
        Goal::Max => -raw_obj,
        Goal::Min => raw_obj,
        Goal::Value(target) => (raw_obj - target).abs(),
    }
}

fn compute_violation(model: &Model<'_>, x: &[f64], out: &[f64], feas_tol: f64) -> f64 {
    let mut viol = 0.0f64;
    for row in &model.rows {
        let (l, r) = (out[row.lhs], Model::side(out, row.rhs));
        if !l.is_finite() || !r.is_finite() {
            viol += 1e6;
            continue;
        }
        let scale = 1.0 + r.abs();
        let excess = match row.relation {
            Relation::Le => (l - r) - feas_tol * scale,
            Relation::Ge => (r - l) - feas_tol * scale,
            _ => (l - r).abs() - feas_tol * scale,
        };
        if excess > 0.0 {
            viol += excess / scale;
        }
    }
    for (i, &val) in x.iter().enumerate() {
        if !val.is_finite() {
            viol += 1e6;
            continue;
        }
        if model.binary[i] {
            let d = (val - 0.0).abs().min((val - 1.0).abs());
            if d > 1e-6 {
                viol += d;
            }
        } else if model.integer[i] {
            let d = (val - val.round()).abs();
            if d > 1e-6 {
                viol += d;
            }
        }
    }
    viol
}

fn domain_bounds(model: &Model<'_>, problem: &SolverProblem) -> Vec<(f64, f64)> {
    let n = model.vars.len();
    let mut bounds = Vec::with_capacity(n);
    for (i, &s) in model.start.iter().enumerate() {
        if model.binary[i] {
            bounds.push((0.0, 1.0));
        } else {
            let finite_s = if s.is_finite() { s } else { 0.0 };
            let scaled = finite_s.abs().max(1.0) * 8.0;
            let span = if scaled.is_finite() {
                scaled.max(DEFAULT_HALF_SPAN)
            } else {
                f64::MAX
            };
            let lo = if problem.assume_non_negative {
                0.0
            } else {
                -span
            };
            let plus_one = finite_s + 1.0;
            let hi = span.max(if plus_one.is_finite() {
                plus_one
            } else {
                finite_s
            });
            bounds.push((lo, hi));
        }
    }
    for group in &model.all_different {
        let m = group.len() as f64;
        for &idx in group {
            let (lo, hi) = bounds[idx];
            let new_lo = lo.max(1.0);
            let new_hi = hi.min(m);
            bounds[idx] = if new_lo <= new_hi {
                (new_lo, new_hi)
            } else {
                (1.0, m)
            };
        }
    }
    bounds
}

/// Repairs continuous/trial coordinates to respect bounds, binary/integer, and `AllDifferent` (`1..=m`).
pub(super) fn repair_vector(
    x: &mut [f64],
    model: &Model<'_>,
    bounds: &[(f64, f64)],
    assume_non_negative: bool,
) {
    for (i, v) in x.iter_mut().enumerate() {
        let (lo, hi) = bounds[i];
        let clamped = if v.is_finite() { v.clamp(lo, hi) } else { lo };
        *v = if model.binary[i] {
            if clamped >= 0.5 {
                1.0
            } else {
                0.0
            }
        } else if model.integer[i] {
            let r = clamped.round().clamp(lo, hi);
            if assume_non_negative {
                r.max(0.0)
            } else {
                r
            }
        } else if assume_non_negative {
            clamped.max(0.0)
        } else {
            clamped
        };
    }
    for group in &model.all_different {
        let m = group.len();
        if m == 0 {
            continue;
        }
        let mut ranked: Vec<(f64, usize)> = group
            .iter()
            .enumerate()
            .map(|(pos, &idx)| (x[idx], pos))
            .collect();
        ranked.sort_by(|a, b| {
            a.0.partial_cmp(&b.0)
                .unwrap_or(Ordering::Equal)
                .then(a.1.cmp(&b.1))
        });
        for (rank, (_, pos)) in ranked.into_iter().enumerate() {
            x[group[pos]] = (rank + 1) as f64;
        }
    }
}

fn evaluate_candidate(
    model: &mut Model<'_>,
    problem: &SolverProblem,
    x: Vec<f64>,
    feas_tol: f64,
    int_tol: f64,
) -> Result<Candidate, WhatIfError> {
    let out = model.at(&x)?;
    let feasible = model.feasible_all(&x, &out, int_tol, feas_tol);
    let violation = if feasible {
        0.0
    } else {
        compute_violation(model, &x, &out, feas_tol).max(1e-9)
    };
    let obj_score = goal_score(problem.goal, out.first().copied().unwrap_or(f64::NAN));
    Ok(Candidate {
        x,
        out,
        feasible,
        violation,
        obj_score,
    })
}

fn finish(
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

pub(super) fn solve(
    model: &mut Model<'_>,
    problem: &SolverProblem,
) -> Result<SolveOutcome, WhatIfError> {
    let n = model.vars.len();
    let bounds = domain_bounds(model, problem);
    let feas_tol = problem.options.precision.max(1e-6);
    let int_tol = problem.options.integer_tolerance.max(1e-6);
    let conv_tol = problem.options.convergence.clamp(1e-12, 1.0);
    let max_gens = problem.options.max_iterations.min(MAX_EVO_GENS);

    let initial_out = model.at(&model.start.clone())?;
    let mut rng = Rng(SEED ^ (n as u64).wrapping_mul(0x517C_C1B7_2722_0A95));
    let mut pop: Vec<Candidate> = Vec::with_capacity(POP_SIZE);

    for slot in 0..POP_SIZE {
        if model.points >= MAX_GRG_POINTS {
            break;
        }
        let mut x = Vec::with_capacity(n);
        if slot == 0 {
            x.extend_from_slice(&model.start);
        } else if slot < POP_SIZE / 2 {
            for (j, &(lo, hi)) in bounds.iter().enumerate() {
                let s = if model.start[j].is_finite() {
                    model.start[j].clamp(lo, hi)
                } else {
                    lo
                };
                let half_diff = hi * 0.5 - lo * 0.5;
                let width = if half_diff.is_finite() {
                    (half_diff * 2.0).min(32.0)
                } else {
                    32.0
                };
                let step = width * 0.25 * (rng.next_f64() * 2.0 - 1.0);
                let cand = s + step;
                x.push(if cand.is_finite() {
                    cand.clamp(lo, hi)
                } else {
                    s
                });
            }
        } else {
            for &(lo, hi) in &bounds {
                let r = rng.next_f64();
                let cand = lo * (1.0 - r) + hi * r;
                x.push(if cand.is_finite() {
                    cand.clamp(lo, hi)
                } else {
                    lo
                });
            }
        }
        repair_vector(&mut x, model, &bounds, problem.assume_non_negative);
        match evaluate_candidate(model, problem, x, feas_tol, int_tol) {
            Ok(c) => pop.push(c),
            Err(WhatIfError::Cancelled) => {
                let best = pop.iter().min_by(|a, b| {
                    if a.beats(b) {
                        Ordering::Less
                    } else {
                        Ordering::Greater
                    }
                });
                let vals = best.map_or_else(|| model.start.clone(), |c| c.x.clone());
                return Ok(finish(model, SolveStatus::Cancelled, vals, None, None));
            }
            Err(err) => return Err(err),
        }
    }

    if pop.is_empty() {
        return Ok(finish(
            model,
            SolveStatus::LimitReached,
            model.start.clone(),
            Some(initial_out[0]).filter(|v| v.is_finite()),
            None,
        ));
    }

    let mut best_idx = 0usize;
    for i in 1..pop.len() {
        if pop[i].beats(&pop[best_idx]) {
            best_idx = i;
        }
    }
    let mut best = pop[best_idx].clone();
    let mut stall_gens: u32 = 0;
    let mut hit_limit = false;

    for gen in 0..max_gens {
        if model.cancelled() {
            return Ok(finish(model, SolveStatus::Cancelled, best.x, None, None));
        }
        if model.points >= MAX_GRG_POINTS {
            hit_limit = true;
            break;
        }
        let mut improved_gen = false;
        let snapshot = pop.clone();
        for i in 0..pop.len() {
            if model.points >= MAX_GRG_POINTS {
                hit_limit = true;
                break;
            }
            let a = rng.next_usize(snapshot.len());
            let mut b = rng.next_usize(snapshot.len());
            if b == a {
                b = (a + 1) % snapshot.len();
            }
            let mut c = rng.next_usize(snapshot.len());
            if c == a || c == b {
                c = (b + 1) % snapshot.len();
            }
            let f_scale = 0.55 + 0.35 * rng.next_f64();
            let cr = 0.85;
            let j_rand = rng.next_usize(n);
            let mut trial = Vec::with_capacity(n);
            for (j, &(lo, hi)) in bounds.iter().enumerate().take(n) {
                if j == j_rand || rng.next_f64() < cr {
                    let base = if gen % 3 == 0 {
                        best.x[j]
                    } else {
                        snapshot[a].x[j]
                    };
                    let diff = snapshot[b].x[j] - snapshot[c].x[j];
                    let mut val = if diff.is_finite() {
                        let moved = base + f_scale * diff;
                        if moved.is_finite() {
                            moved
                        } else {
                            base
                        }
                    } else {
                        base
                    };
                    if !model.all_different.is_empty() && rng.next_f64() < 0.25 {
                        let q_diff = hi * 0.25 - lo * 0.25;
                        if q_diff.is_finite() {
                            let jolt = val + q_diff * 1.6 * (rng.next_f64() - 0.5);
                            if jolt.is_finite() {
                                val = jolt;
                            }
                        }
                    }
                    trial.push(if val.is_finite() {
                        val.clamp(lo, hi)
                    } else {
                        lo
                    });
                } else {
                    trial.push(snapshot[i].x[j]);
                }
            }
            // Permutation swap exploration on late iterations when AllDifferent is present.
            if !model.all_different.is_empty() && rng.next_f64() < 0.5 {
                let g_idx = rng.next_usize(model.all_different.len());
                let group = &model.all_different[g_idx];
                if group.len() >= 2 {
                    let u = group[rng.next_usize(group.len())];
                    let v = group[rng.next_usize(group.len())];
                    trial.swap(u, v);
                }
            }
            repair_vector(&mut trial, model, &bounds, problem.assume_non_negative);
            let cand = match evaluate_candidate(model, problem, trial, feas_tol, int_tol) {
                Ok(cand) => cand,
                Err(WhatIfError::Cancelled) => {
                    return Ok(finish(model, SolveStatus::Cancelled, best.x, None, None));
                }
                Err(err) => return Err(err),
            };
            if cand.beats(&pop[i]) {
                if cand.beats(&best) {
                    if !best.feasible
                        || (cand.feasible && (best.obj_score - cand.obj_score).abs() > conv_tol)
                    {
                        improved_gen = true;
                    }
                    best = cand.clone();
                }
                pop[i] = cand;
            }
        }
        if hit_limit {
            break;
        }
        if improved_gen {
            stall_gens = 0;
        } else {
            stall_gens += 1;
            if best.feasible && stall_gens >= STALL_GENS_STOP && gen >= 15 {
                break;
            }
        }
    }

    let status = if hit_limit && !best.feasible {
        SolveStatus::LimitReached
    } else if best.feasible {
        SolveStatus::Converged
    } else {
        SolveStatus::Infeasible
    };
    let final_obj = best.out.first().copied().filter(|v| v.is_finite());
    let report = if problem.include_report
        && matches!(status, SolveStatus::Converged | SolveStatus::LimitReached)
    {
        Some(super::report::build_report(
            model,
            problem,
            &initial_out,
            &best.x,
            &best.out,
            None,
        ))
    } else {
        None
    };
    Ok(finish(model, status, best.x, final_obj, report))
}
