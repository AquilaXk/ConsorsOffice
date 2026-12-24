//! 순수 Rust 선형·혼합정수 계획(LP/MILP) 클린룸 해법기.
//!
//! Dantzig 유계 변수 2단계 단체법(Two-Phase Bounded-Variable Simplex, Bland 순환 방지 규칙 + Harris 2단계 비율 검정)과
//! 최선 한계 우선 분기 한정(Best-Bound Branch-and-Bound)을 교과서 알고리즘에서 직접 구현한다.
//!
//! 상한: 단체법 반복 [`MAX_SIMPLEX_ITERS`], 분기 한정 마디 수 `max_nodes`(호출 측 전달).

use super::lp_tableau::{SimplexResult, Tableau, VarState, MAX_SIMPLEX_ITERS};
use std::cmp::Ordering;
use std::collections::BinaryHeap;

/// 축소 비용(reduced cost) 최적성 허용 오차.
pub(super) const OPT_TOL: f64 = 1e-9;
/// 피벗 원소 영(0) 판정 하한.
pub(super) const PIVOT_TOL: f64 = 1e-9;
/// 원시 실행 가능성·Phase 1 잔차 허용 오차.
pub(super) const FEAS_TOL: f64 = 1e-7;
/// 정수 판정 허용 오차.
const INT_TOL: f64 = 1e-6;
/// 고정 변수·등식 영 판정 허용 오차.
pub(super) const ZERO_TOL: f64 = 1e-12;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Direction {
    Maximize,
    Minimize,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum CmpOp {
    Le,
    Eq,
    Ge,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum VarKind {
    Continuous,
    Integer,
    Binary,
}

#[derive(Debug, Clone, PartialEq)]
pub(super) enum LpError {
    Infeasible,
    Unbounded,
    Numerical(String),
}

impl std::fmt::Display for LpError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Infeasible => write!(f, "실행 가능한 해가 없습니다"),
            Self::Unbounded => write!(f, "목표값이 유계되지 않습니다"),
            Self::Numerical(msg) => write!(f, "{msg}"),
        }
    }
}

#[derive(Debug, Clone)]
pub(super) enum LpOutcome {
    Optimal(Vec<f64>),
    Interrupted(Option<Vec<f64>>),
}

impl LpOutcome {
    #[cfg(test)]
    pub(super) fn is_optimal(&self) -> bool {
        matches!(self, Self::Optimal(_))
    }
}

#[derive(Debug, Clone)]
struct ConstraintRow {
    terms: Vec<(usize, f64)>,
    op: CmpOp,
    rhs: f64,
}

#[derive(Debug, Clone)]
pub(super) struct LpProblem {
    direction: Direction,
    obj: Vec<f64>,
    bounds: Vec<(f64, f64)>,
    kinds: Vec<VarKind>,
    constraints: Vec<ConstraintRow>,
}

impl LpProblem {
    pub(super) fn new(direction: Direction) -> Self {
        Self {
            direction,
            obj: Vec::new(),
            bounds: Vec::new(),
            kinds: Vec::new(),
            constraints: Vec::new(),
        }
    }

    pub(super) fn add_var(&mut self, obj_coef: f64, bounds: (f64, f64)) -> usize {
        self.push_var(obj_coef, bounds, VarKind::Continuous)
    }

    pub(super) fn add_integer_var(&mut self, obj_coef: f64, bounds: (f64, f64)) -> usize {
        self.push_var(obj_coef, bounds, VarKind::Integer)
    }

    pub(super) fn add_binary_var(&mut self, obj_coef: f64) -> usize {
        self.push_var(obj_coef, (0.0, 1.0), VarKind::Binary)
    }

    fn push_var(&mut self, obj_coef: f64, bounds: (f64, f64), kind: VarKind) -> usize {
        let idx = self.obj.len();
        self.obj.push(obj_coef);
        self.bounds.push(bounds);
        self.kinds.push(kind);
        idx
    }

    pub(super) fn add_constraint(&mut self, terms: Vec<(usize, f64)>, op: CmpOp, rhs: f64) {
        self.constraints.push(ConstraintRow { terms, op, rhs });
    }

    /// 문제를 푼다. 정수·이진 변수가 있으면 마디 `node_chunk`개씩 끊어 분기 한정을 돌고,
    /// 덩어리가 끝날 때마다 `should_stop(덩어리 번호)`를 호출한다. 마디 합계는 `max_nodes`까지다.
    pub(super) fn solve_chunked(
        &self,
        node_chunk: u64,
        max_nodes: u64,
        should_stop: impl FnMut(u32) -> bool,
    ) -> Result<(LpOutcome, bool), LpError> {
        self.solve_chunked_with_simplex_limit(node_chunk, max_nodes, MAX_SIMPLEX_ITERS, should_stop)
    }

    pub(super) fn solve_chunked_with_simplex_limit(
        &self,
        node_chunk: u64,
        max_nodes: u64,
        max_simplex_iters: usize,
        mut should_stop: impl FnMut(u32) -> bool,
    ) -> Result<(LpOutcome, bool), LpError> {
        let has_int = self.kinds.iter().any(|k| !matches!(k, VarKind::Continuous));
        let root_bounds = self.normalized_bounds()?;
        if !has_int {
            let sol = self.solve_relaxation(&root_bounds, max_simplex_iters)?;
            return Ok((LpOutcome::Optimal(sol.values), false));
        }

        let root_sol = self.solve_relaxation(&root_bounds, max_simplex_iters)?;
        let Some((branch_var, branch_val)) = self.pick_branch_var(&root_sol.values, &root_bounds)
        else {
            return Ok((LpOutcome::Optimal(root_sol.values), false));
        };

        let mut heap: BinaryHeap<BranchNode> = BinaryHeap::new();
        push_children(
            &mut heap,
            &root_bounds,
            branch_var,
            branch_val,
            root_sol.min_obj,
            0,
        );

        let mut incumbent: Option<(f64, Vec<f64>)> = None;
        let mut total_nodes: u64 = 1;
        let mut chunk: u32 = 0;

        let step_chunk = node_chunk.max(1);
        while !heap.is_empty() && total_nodes < max_nodes {
            chunk += 1;
            let chunk_end = total_nodes.saturating_add(step_chunk).min(max_nodes);
            while total_nodes < chunk_end {
                let Some(node) = heap.pop() else {
                    break;
                };
                if let Some((best_obj, _)) = &incumbent {
                    if node.parent_lb >= *best_obj - prune_tol(*best_obj) {
                        continue;
                    }
                }
                total_nodes += 1;
                let sol = match self.solve_relaxation(&node.bounds, max_simplex_iters) {
                    Ok(s) => s,
                    Err(LpError::Infeasible) => continue,
                    Err(LpError::Unbounded) => return Err(LpError::Unbounded),
                    Err(LpError::Numerical(msg)) => return Err(LpError::Numerical(msg)),
                };
                if let Some((best_obj, _)) = &incumbent {
                    if sol.min_obj >= *best_obj - prune_tol(*best_obj) {
                        continue;
                    }
                }
                match self.pick_branch_var(&sol.values, &node.bounds) {
                    None => {
                        incumbent = Some((sol.min_obj, sol.values));
                    }
                    Some((var, val)) => {
                        push_children(
                            &mut heap,
                            &node.bounds,
                            var,
                            val,
                            sol.min_obj,
                            node.depth + 1,
                        );
                    }
                }
            }
            if heap.is_empty() {
                break;
            }
            if total_nodes < max_nodes && should_stop(chunk) {
                return Ok((LpOutcome::Interrupted(incumbent.map(|(_, v)| v)), true));
            }
        }

        if heap.is_empty() {
            match incumbent {
                Some((_, best_x)) => Ok((LpOutcome::Optimal(best_x), false)),
                None => Err(LpError::Infeasible),
            }
        } else {
            Ok((LpOutcome::Interrupted(incumbent.map(|(_, v)| v)), false))
        }
    }

    fn normalized_bounds(&self) -> Result<Vec<(f64, f64)>, LpError> {
        let mut out = Vec::with_capacity(self.bounds.len());
        for (&(lo, hi), &kind) in self.bounds.iter().zip(&self.kinds) {
            let (mut l, mut u) = (lo, hi);
            if matches!(kind, VarKind::Binary) {
                l = l.max(0.0);
                u = u.min(1.0);
            }
            if !matches!(kind, VarKind::Continuous) {
                if l.is_finite() {
                    l = (l - INT_TOL).ceil();
                }
                if u.is_finite() {
                    u = (u + INT_TOL).floor();
                }
            }
            if l > u + FEAS_TOL {
                return Err(LpError::Infeasible);
            }
            out.push((l, u));
        }
        Ok(out)
    }

    /// 가장 분수부가 큰(0.5에 가까운) 정수·이진 변수를 선택한다. 모두 정수면 `None`.
    /// 모든 정수 변수가 `INT_TOL` 안에 들더라도 반올림한 벡터가 제약·경계를 위반하면
    /// `ZERO_TOL`보다 큰 분수부를 가진 변수를 분기 대상으로 반환한다.
    fn pick_branch_var(&self, values: &[f64], bounds: &[(f64, f64)]) -> Option<(usize, f64)> {
        let mut best: Option<(usize, f64, f64)> = None;
        let mut fallback: Option<(usize, f64, f64)> = None;
        for (i, ((&val, &kind), &(lo, hi))) in
            values.iter().zip(&self.kinds).zip(bounds).enumerate()
        {
            if matches!(kind, VarKind::Continuous) {
                continue;
            }
            if lo.is_finite() && hi.is_finite() && (hi - lo) <= ZERO_TOL {
                continue;
            }
            let clamped = val.clamp(lo, hi);
            let frac = (clamped - clamped.round()).abs();
            if frac > INT_TOL {
                if best.is_none_or(|(_, _, prev)| frac > prev + ZERO_TOL) {
                    best = Some((i, clamped, frac));
                }
            } else if frac > ZERO_TOL && fallback.is_none_or(|(_, _, prev)| frac > prev + ZERO_TOL)
            {
                fallback = Some((i, clamped, frac));
            }
        }
        if let Some((i, v, _)) = best {
            return Some((i, v));
        }
        if let Some((i, v, _)) = fallback {
            let rounded: Vec<f64> = values
                .iter()
                .zip(&self.kinds)
                .zip(bounds)
                .map(|((&val, &kind), &(lo, hi))| {
                    if matches!(kind, VarKind::Continuous) {
                        val
                    } else {
                        val.clamp(lo, hi).round()
                    }
                })
                .collect();
            if !self.check_feasible(&rounded, bounds) {
                return Some((i, v));
            }
        }
        None
    }

    fn solve_relaxation(
        &self,
        bounds: &[(f64, f64)],
        max_simplex_iters: usize,
    ) -> Result<RelaxSolution, LpError> {
        let sign = match self.direction {
            Direction::Minimize => 1.0,
            Direction::Maximize => -1.0,
        };
        let min_obj: Vec<f64> = self.obj.iter().map(|&c| sign * c).collect();

        // 1. 변수 치환: 모든 내부 변수를 0 <= y_k <= U_k 형태로 변환한다.
        let (maps, mut col_obj, mut col_upper, obj_const) = build_var_maps(&min_obj, bounds)?;

        let num_struct = col_obj.len();

        // 2. 제한 조건 정규화 및 여유/인공 변수 배치.
        let (rows_a, rows_rhs, rows_op) =
            normalize_constraint_rows(&self.constraints, &maps, num_struct)?;

        // 활성 제약이 없으면 각 변수를 목적 계수 부호에 따라 경계로 보낸다.
        if rows_a.is_empty() {
            return solve_unconstrained_relaxation(&col_obj, &col_upper, &maps, obj_const);
        }

        let (total_cols, slack_for_row) =
            add_slack_variables(&rows_op, num_struct, &mut col_obj, &mut col_upper);

        // RHS >= 0으로 맞추고, 단위 +1 여유 변수가 없는 행에 인공 변수를 붙인다.
        let (mut tab, art_cols, first_art, total_cols) = build_phase_tableau(
            &rows_a,
            rows_rhs,
            &slack_for_row,
            total_cols,
            &mut col_obj,
            col_upper,
        );

        // 3. Phase 1: 인공 변수 합 최소화.
        run_phase_one(
            &mut tab,
            &art_cols,
            first_art,
            total_cols,
            max_simplex_iters,
        )?;

        // 4. Phase 2: 원래 목적 함수 최소화.
        tab.load_objective(&col_obj);
        match tab.iterate_with_limit(first_art, max_simplex_iters)? {
            SimplexResult::Optimal => {}
            SimplexResult::Unbounded => return Err(LpError::Unbounded),
        }

        let mut y = tab.primal_values(num_struct);
        for (slot, &ub) in y.iter_mut().zip(&tab.upper) {
            if slot.is_finite() {
                *slot = slot.clamp(0.0, ub);
            }
        }
        let values = reconstruct(&maps, &y);
        let final_min_obj: f64 = min_obj.iter().zip(&values).map(|(&c, &v)| c * v).sum();

        // 원시 실행 가능성 교차 검증(수치 오차로 인한 거짓 최적 방지).
        if !self.check_feasible(&values, bounds) {
            return Err(LpError::Infeasible);
        }

        Ok(RelaxSolution {
            min_obj: final_min_obj,
            values,
        })
    }

    fn check_feasible(&self, values: &[f64], bounds: &[(f64, f64)]) -> bool {
        for (&v, &(lo, hi)) in values.iter().zip(bounds) {
            if !v.is_finite() {
                return false;
            }
            if lo.is_finite() && v < lo - FEAS_TOL * (1.0 + lo.abs()) {
                return false;
            }
            if hi.is_finite() && v > hi + FEAS_TOL * (1.0 + hi.abs()) {
                return false;
            }
        }
        for c in &self.constraints {
            let lhs: f64 = c.terms.iter().map(|&(idx, coef)| coef * values[idx]).sum();
            let tol = FEAS_TOL * (1.0 + c.rhs.abs().max(lhs.abs()));
            let ok = match c.op {
                CmpOp::Le => lhs <= c.rhs + tol,
                CmpOp::Ge => lhs >= c.rhs - tol,
                CmpOp::Eq => (lhs - c.rhs).abs() <= tol,
            };
            if !ok {
                return false;
            }
        }
        true
    }
}

#[expect(
    clippy::type_complexity,
    reason = "variable maps, column objective, bounds, and constant are built together"
)]
fn build_var_maps(
    min_obj: &[f64],
    bounds: &[(f64, f64)],
) -> Result<(Vec<VarMap>, Vec<f64>, Vec<f64>, f64), LpError> {
    let n = min_obj.len();
    let mut maps: Vec<VarMap> = Vec::with_capacity(n);
    let mut col_obj: Vec<f64> = Vec::new();
    let mut col_upper: Vec<f64> = Vec::new();
    let mut obj_const = 0.0;

    for (j, &(lo, hi)) in bounds.iter().enumerate() {
        if lo > hi + FEAS_TOL {
            return Err(LpError::Infeasible);
        }
        if lo.is_finite() && hi.is_finite() && (hi - lo).abs() <= ZERO_TOL {
            let fixed = 0.5 * (lo + hi);
            obj_const += min_obj[j] * fixed;
            maps.push(VarMap::Fixed(fixed));
        } else if lo.is_finite() {
            let col = col_obj.len();
            let upper = if hi.is_finite() {
                (hi - lo).max(0.0)
            } else {
                f64::INFINITY
            };
            col_obj.push(min_obj[j]);
            col_upper.push(upper);
            obj_const += min_obj[j] * lo;
            maps.push(VarMap::Shifted { base: lo, col });
        } else if hi.is_finite() {
            let col = col_obj.len();
            col_obj.push(-min_obj[j]);
            col_upper.push(f64::INFINITY);
            obj_const += min_obj[j] * hi;
            maps.push(VarMap::Reflected { upper: hi, col });
        } else {
            let pos = col_obj.len();
            let neg = pos + 1;
            col_obj.push(min_obj[j]);
            col_obj.push(-min_obj[j]);
            col_upper.push(f64::INFINITY);
            col_upper.push(f64::INFINITY);
            maps.push(VarMap::Free { pos, neg });
        }
    }
    Ok((maps, col_obj, col_upper, obj_const))
}

#[expect(
    clippy::type_complexity,
    reason = "normalized rows, right-hand sides, and operators are built together"
)]
fn normalize_constraint_rows(
    constraints: &[ConstraintRow],
    maps: &[VarMap],
    num_struct: usize,
) -> Result<(Vec<Vec<(usize, f64)>>, Vec<f64>, Vec<CmpOp>), LpError> {
    let mut rows_a: Vec<Vec<(usize, f64)>> = Vec::new();
    let mut rows_rhs: Vec<f64> = Vec::new();
    let mut rows_op: Vec<CmpOp> = Vec::new();

    for c in constraints {
        let mut rhs = c.rhs;
        let mut dense = vec![0.0; num_struct];
        for &(var_idx, coef) in &c.terms {
            if coef.abs() <= ZERO_TOL {
                continue;
            }
            match maps[var_idx] {
                VarMap::Fixed(v) => rhs -= coef * v,
                VarMap::Shifted { base, col } => {
                    rhs -= coef * base;
                    dense[col] += coef;
                }
                VarMap::Reflected { upper, col } => {
                    rhs -= coef * upper;
                    dense[col] -= coef;
                }
                VarMap::Free { pos, neg } => {
                    dense[pos] += coef;
                    dense[neg] -= coef;
                }
            }
        }
        let sparse: Vec<(usize, f64)> = dense
            .into_iter()
            .enumerate()
            .filter(|&(_, v)| v.abs() > ZERO_TOL)
            .collect();
        if sparse.is_empty() {
            let ok = match c.op {
                CmpOp::Le => 0.0 <= rhs + FEAS_TOL * (1.0 + rhs.abs()),
                CmpOp::Ge => 0.0 >= rhs - FEAS_TOL * (1.0 + rhs.abs()),
                CmpOp::Eq => rhs.abs() <= FEAS_TOL * (1.0 + rhs.abs()),
            };
            if !ok {
                return Err(LpError::Infeasible);
            }
            continue;
        }
        rows_a.push(sparse);
        rows_rhs.push(rhs);
        rows_op.push(c.op);
    }
    Ok((rows_a, rows_rhs, rows_op))
}

fn solve_unconstrained_relaxation(
    col_obj: &[f64],
    col_upper: &[f64],
    maps: &[VarMap],
    obj_const: f64,
) -> Result<RelaxSolution, LpError> {
    let num_struct = col_obj.len();
    let mut y = vec![0.0; num_struct];
    let mut z = obj_const;
    for k in 0..num_struct {
        if col_obj[k] < -OPT_TOL {
            if !col_upper[k].is_finite() {
                return Err(LpError::Unbounded);
            }
            y[k] = col_upper[k];
            z += col_obj[k] * y[k];
        }
    }
    let values = reconstruct(maps, &y);
    Ok(RelaxSolution { min_obj: z, values })
}

fn add_slack_variables(
    rows_op: &[CmpOp],
    num_struct: usize,
    col_obj: &mut Vec<f64>,
    col_upper: &mut Vec<f64>,
) -> (usize, Vec<Option<(usize, f64)>>) {
    let m = rows_op.len();
    let mut total_cols = num_struct;
    let mut slack_for_row: Vec<Option<(usize, f64)>> = vec![None; m];
    for i in 0..m {
        match rows_op[i] {
            CmpOp::Le => {
                slack_for_row[i] = Some((total_cols, 1.0));
                col_obj.push(0.0);
                col_upper.push(f64::INFINITY);
                total_cols += 1;
            }
            CmpOp::Ge => {
                slack_for_row[i] = Some((total_cols, -1.0));
                col_obj.push(0.0);
                col_upper.push(f64::INFINITY);
                total_cols += 1;
            }
            CmpOp::Eq => {}
        }
    }
    (total_cols, slack_for_row)
}

fn build_phase_tableau(
    rows_a: &[Vec<(usize, f64)>],
    mut rows_rhs: Vec<f64>,
    slack_for_row: &[Option<(usize, f64)>],
    mut total_cols: usize,
    col_obj: &mut Vec<f64>,
    mut col_upper: Vec<f64>,
) -> (Tableau, Vec<usize>, usize, usize) {
    let m = rows_a.len();
    let mut basis = vec![0usize; m];
    let mut art_cols: Vec<usize> = Vec::new();
    let mut row_signs = vec![1.0f64; m];
    for i in 0..m {
        if rows_rhs[i] < 0.0 {
            row_signs[i] = -1.0;
            rows_rhs[i] = -rows_rhs[i];
        }
        if let Some((s_col, s_coef)) = slack_for_row[i] {
            if s_coef * row_signs[i] > 0.0 {
                basis[i] = s_col;
                continue;
            }
        }
        let a_col = total_cols;
        total_cols += 1;
        col_obj.push(0.0);
        col_upper.push(f64::INFINITY);
        art_cols.push(a_col);
        basis[i] = a_col;
    }

    let first_art = total_cols - art_cols.len();
    let mut tab = Tableau::new(m, total_cols, col_upper, basis, rows_rhs);
    for i in 0..m {
        let s = row_signs[i];
        for &(col, coef) in &rows_a[i] {
            tab.set(i, col, s * coef);
        }
        if let Some((s_col, s_coef)) = slack_for_row[i] {
            tab.set(i, s_col, s * s_coef);
        }
        if tab.basis[i] >= first_art {
            tab.set(i, tab.basis[i], 1.0);
        }
    }
    (tab, art_cols, first_art, total_cols)
}

fn run_phase_one(
    tab: &mut Tableau,
    art_cols: &[usize],
    first_art: usize,
    total_cols: usize,
    max_simplex_iters: usize,
) -> Result<(), LpError> {
    if art_cols.is_empty() {
        return Ok(());
    }
    let m = tab.basis.len();
    let mut p1_obj = vec![0.0; total_cols];
    for &a in art_cols {
        p1_obj[a] = 1.0;
    }
    tab.load_objective(&p1_obj);
    match tab.iterate_with_limit(total_cols, max_simplex_iters)? {
        SimplexResult::Optimal => {}
        SimplexResult::Unbounded => {
            return Err(LpError::Numerical("Phase 1 비유계".to_string()));
        }
    }
    if tab.z > FEAS_TOL * (1.0 + tab.rhs_scale) {
        return Err(LpError::Infeasible);
    }
    // 기저에 남은 인공 변수를 구조/여유 변수로 밀어낸다.
    // 양수 잔차 bar_y[i]가 남아 있으면 진입 변수와 다른 모든 행이 경계 [0, upper] 안에 머무는 열을 우선한다.
    // 그런 열이 없으면 이미 Phase 1 허용 오차 안인 잔차를 0으로 내린 뒤 최대 피벗 열로 교체해
    // Phase 2 원시 실행 가능성(0 <= bar_y <= upper)을 보존한다.
    for i in 0..m {
        if tab.basis[i] >= first_art {
            if let Some((col, preserves_all)) = pick_artificial_pivot(tab, i, first_art) {
                if !preserves_all {
                    tab.bar_y[i] = 0.0;
                }
                tab.degenerate_swap(i, col);
            } else {
                // 종속된 0=0 행: 인공 변수를 0에 잠근다.
                let a = tab.basis[i];
                tab.upper[a] = 0.0;
                tab.bar_y[i] = 0.0;
            }
        }
    }
    for &a in art_cols {
        if !matches!(tab.state[a], VarState::Basic(_)) {
            tab.state[a] = VarState::Locked;
        }
    }
    Ok(())
}

#[derive(Debug, Clone, Copy)]
enum VarMap {
    Fixed(f64),
    Shifted { base: f64, col: usize },
    Reflected { upper: f64, col: usize },
    Free { pos: usize, neg: usize },
}

fn reconstruct(maps: &[VarMap], y: &[f64]) -> Vec<f64> {
    maps.iter()
        .map(|&m| match m {
            VarMap::Fixed(v) => v,
            VarMap::Shifted { base, col } => base + y[col],
            VarMap::Reflected { upper, col } => upper - y[col],
            VarMap::Free { pos, neg } => y[pos] - y[neg],
        })
        .collect()
}

struct RelaxSolution {
    min_obj: f64,
    values: Vec<f64>,
}

#[derive(Debug, Clone)]
struct BranchNode {
    bounds: Vec<(f64, f64)>,
    parent_lb: f64,
    depth: u32,
}

impl PartialEq for BranchNode {
    fn eq(&self, other: &Self) -> bool {
        self.parent_lb.to_bits() == other.parent_lb.to_bits() && self.depth == other.depth
    }
}

impl Eq for BranchNode {}

impl PartialOrd for BranchNode {
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}

impl Ord for BranchNode {
    fn cmp(&self, other: &Self) -> Ordering {
        // BinaryHeap은 최대 힙이므로 parent_lb가 작을수록 우선, 같으면 깊은 마디 우선.
        other
            .parent_lb
            .total_cmp(&self.parent_lb)
            .then_with(|| self.depth.cmp(&other.depth))
    }
}

#[inline]
fn prune_tol(best_obj: f64) -> f64 {
    OPT_TOL * best_obj.abs() + ZERO_TOL
}

/// Phase 1 후 기저에 남은 인공 변수 행 `row`를 대체할 비인공 피벗 열과 전 행 경계 보존 여부를 고른다.
/// 우선순위: (1) 진입 변수와 다른 모든 행의 `bar_y[k]`가 `[0, upper]` 안에 남는 열 중 최대 `|piv|` (`true`),
/// (2) 그런 열이 없으면 최대 `|piv|` (`false`, 호출 측이 잔차를 0으로 내린 뒤 교체).
fn pick_artificial_pivot(tab: &Tableau, row: usize, first_art: usize) -> Option<(usize, bool)> {
    let m = tab.basis.len();
    let mut best_all: Option<(usize, f64)> = None;
    let mut best_any: Option<(usize, f64)> = None;
    for j in 0..first_art {
        if matches!(tab.state[j], VarState::Basic(_) | VarState::Locked) {
            continue;
        }
        let piv = tab.get(row, j);
        let mag = piv.abs();
        if mag <= PIVOT_TOL {
            continue;
        }
        if best_any.is_none_or(|(_, prev)| mag > prev) {
            best_any = Some((j, mag));
        }
        let enter_start = match tab.state[j] {
            VarState::AtUpper => tab.upper[j],
            _ => 0.0,
        };
        let signed_delta = tab.bar_y[row] / piv;
        let next_val = enter_start + signed_delta;
        if next_val < -FEAS_TOL || next_val > tab.upper[j] + FEAS_TOL {
            continue;
        }
        let all_rows_ok = (0..m).all(|k| {
            if k == row {
                return true;
            }
            let v = tab.bar_y[k] - tab.get(k, j) * signed_delta;
            v >= -FEAS_TOL && v <= tab.upper[tab.basis[k]] + FEAS_TOL
        });
        if all_rows_ok && best_all.is_none_or(|(_, prev)| mag > prev) {
            best_all = Some((j, mag));
        }
    }
    if let Some((col, _)) = best_all {
        Some((col, true))
    } else {
        best_any.map(|(col, _)| (col, false))
    }
}

fn push_children(
    heap: &mut BinaryHeap<BranchNode>,
    parent_bounds: &[(f64, f64)],
    var: usize,
    val: f64,
    parent_lb: f64,
    depth: u32,
) {
    let (lo, hi) = parent_bounds[var];
    let floor = val.floor();
    let ceil = val.ceil();
    if lo <= floor + ZERO_TOL && floor < hi - ZERO_TOL {
        let mut down = parent_bounds.to_vec();
        down[var].1 = down[var].1.min(floor);
        heap.push(BranchNode {
            bounds: down,
            parent_lb,
            depth,
        });
    }
    if ceil <= hi + ZERO_TOL && ceil > lo + ZERO_TOL {
        let mut up = parent_bounds.to_vec();
        up[var].0 = up[var].0.max(ceil);
        heap.push(BranchNode {
            bounds: up,
            parent_lb,
            depth,
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn child_numerical_error_fails_closed_instead_of_skipping_subtree() {
        // 루트: 2*x0 + x1 + x2 + x3 <= 1 에서 x0=0.5 가 1피벗 만에 최적(분수)이 된다.
        // 자식 x0=1 은 실행 불가, 자식 x0=0 은 x1,x2,x3 를 3피벗 걸쳐 채워야 한다.
        // 따라서 max_simplex_iters=2 에서 루트는 성공하고 자식 x0=0 이 Numerical 에 걸린다.
        let mut p = LpProblem::new(Direction::Maximize);
        let x0 = p.add_binary_var(100.0);
        let x1 = p.add_var(3.0, (0.0, f64::INFINITY));
        let x2 = p.add_var(2.0, (0.0, f64::INFINITY));
        let x3 = p.add_var(1.0, (0.0, f64::INFINITY));
        p.add_constraint(
            vec![(x0, 2.0), (x1, 1.0), (x2, 1.0), (x3, 1.0)],
            CmpOp::Le,
            1.0,
        );
        p.add_constraint(vec![(x1, 1.0)], CmpOp::Le, 0.4);
        p.add_constraint(vec![(x1, 1.0), (x2, 1.0)], CmpOp::Le, 0.7);

        let root_bounds = p.normalized_bounds().unwrap();
        let root_sol = p.solve_relaxation(&root_bounds, 2).unwrap();
        assert!((root_sol.values[0] - 0.5).abs() < 1e-9);

        let res = p.solve_chunked_with_simplex_limit(100, 1_000, 2, |_| false);
        assert!(
            matches!(res, Err(LpError::Numerical(_))),
            "child numerical error must fail closed, got {res:?}"
        );
    }

    #[test]
    fn push_children_never_emits_identical_parent_bounds_for_large_lo() {
        let mut heap = BinaryHeap::new();
        let parent = vec![(1e8, 1e8 + 10.0)];
        // 수치 잔차로 val이 lo보다 2e-6 작아졌더라도 부모와 동일한 경계 (1e8, 1e8 + 10) 자식을 만들면 안 된다.
        push_children(&mut heap, &parent, 0, 1e8 - 2e-6, 0.0, 1);
        while let Some(child) = heap.pop() {
            assert_ne!(
                child.bounds, parent,
                "child must strictly tighten bounds, never repeat parent"
            );
        }
        // 반대로 hi보다 2e-6 큰 경우에도 동일한 상한 자식을 만들면 안 된다.
        push_children(&mut heap, &parent, 0, 1e8 + 10.0 + 2e-6, 0.0, 1);
        while let Some(child) = heap.pop() {
            assert_ne!(
                child.bounds, parent,
                "child must strictly tighten bounds, never repeat parent"
            );
        }
    }

    #[test]
    fn pick_artificial_pivot_preserves_other_rows_feasibility() {
        // 2행 4열(x0, x1, x2, art):
        // 행 0: art + 2*x0 + 1*x1 = 5e-4  (기저=art, 잔차 bar_y[0]=5e-4)
        // 행 1: x2  + 1000*x0 + 0*x1 = 0.0 (기저=x2, bar_y[1]=0.0)
        // x0는 |piv|=2.0으로 더 크지만 x0=2.5e-4가 되면 bar_y[1]=-0.25로 깨진다.
        // x1은 |piv|=1.0이지만 모든 행의 경계를 보존하므로 x1(열 1)을 골라야 한다.
        let mut tab = Tableau::new(2, 4, vec![f64::INFINITY; 4], vec![3, 2], vec![5e-4, 0.0]);
        tab.set(0, 0, 2.0);
        tab.set(0, 1, 1.0);
        tab.set(0, 3, 1.0);
        tab.set(1, 0, 1000.0);
        tab.set(1, 2, 1.0);

        assert_eq!(pick_artificial_pivot(&tab, 0, 3), Some((1, true)));
        tab.degenerate_swap(0, 1);
        assert!(tab.bar_y[0] >= -FEAS_TOL && tab.bar_y[1] >= -FEAS_TOL);

        // 모든 비인공 열이 음수 피벗뿐이어서 잔차를 그대로 넘기면 y0 < -FEAS_TOL 이 되는 경우:
        // preserves_all == false 를 반환해 호출 측이 잔차를 0으로 내린 뒤 안전하게 교체한다.
        let mut neg_tab = Tableau::new(1, 2, vec![f64::INFINITY; 2], vec![1], vec![5e-4]);
        neg_tab.set(0, 0, -1.0);
        neg_tab.set(0, 1, 1.0);
        let Some((col, preserves_all)) = pick_artificial_pivot(&neg_tab, 0, 1) else {
            panic!("expected fallback pivot column");
        };
        assert_eq!(col, 0);
        assert!(!preserves_all);
        neg_tab.bar_y[0] = 0.0;
        neg_tab.degenerate_swap(0, col);
        assert!(
            neg_tab.bar_y[0] >= -FEAS_TOL,
            "fallback swap must preserve primal feasibility: {}",
            neg_tab.bar_y[0]
        );
    }

    #[test]
    fn milp_branches_when_rounded_near_integer_violates_scaled_constraint() {
        // max x + 0.01*y s.t. 10000*x - 10000*y <= 0, y <= 0.9999995, x>=0 정수, y>=0 연속.
        // 루트 완화는 x = 0.9999995(frac = 5e-7 <= INT_TOL)이지만, x=1로 반올림하면 제약이 0.005 위반된다.
        // 따라서 x를 분기해 실행 가능한 최적 정수해 (0, 0.9999995)를 반환해야 한다.
        let mut p = LpProblem::new(Direction::Maximize);
        let x = p.add_integer_var(1.0, (0.0, f64::INFINITY));
        let y = p.add_var(0.01, (0.0, f64::INFINITY));
        p.add_constraint(vec![(x, 10_000.0), (y, -10_000.0)], CmpOp::Le, 0.0);
        p.add_constraint(vec![(y, 1.0)], CmpOp::Le, 0.999_999_5);

        let (LpOutcome::Optimal(sol), false) = p.solve_chunked(100, 1_000, |_| false).unwrap()
        else {
            panic!("expected optimal MILP solution");
        };
        assert!(
            sol[0].abs() < 1e-6 && (sol[1] - 0.999_999_5).abs() < 1e-6,
            "expected (0, 0.9999995), got {sol:?}"
        );
    }
}
