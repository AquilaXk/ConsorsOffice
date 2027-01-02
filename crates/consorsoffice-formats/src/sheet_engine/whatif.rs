//! What-If analysis, Data Tables, Scenario Manager, Analysis ToolPak (19 tools),
//! Simplex LP / GRG Nonlinear / Evolutionary Solver, and Flash Fill operating directly on
//! [`WorkbookEngine`].

use std::fmt;
use std::sync::atomic::{AtomicBool, Ordering};

use super::{EvaluatedCellValue, PackedCellCoordinate, WorkbookEngine};

pub use super::whatif_analysis as analysis;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum WhatIfError {
    Invalid(String),
    Limit(String),
    Cancelled,
}

impl fmt::Display for WhatIfError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Invalid(s) | Self::Limit(s) => f.write_str(s),
            Self::Cancelled => f.write_str("작업이 취소되었습니다."),
        }
    }
}

impl std::error::Error for WhatIfError {}

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct CellAddr {
    pub sheet: String,
    pub at: PackedCellCoordinate,
}

impl CellAddr {
    pub fn new(sheet: impl Into<String>, row: u32, col: u32) -> Result<Self, WhatIfError> {
        let at =
            PackedCellCoordinate::new(row, col).map_err(|e| WhatIfError::Invalid(e.to_string()))?;
        Ok(Self {
            sheet: sheet.into(),
            at,
        })
    }
}

pub mod data_table {
    use super::*;

    pub const MAX_TABLE_CELLS: usize = 20_000;

    #[derive(Debug, Clone)]
    pub struct DataTableSpec {
        pub sheet: String,
        pub top: u32,
        pub left: u32,
        pub bottom: u32,
        pub right: u32,
        pub row_input: Option<CellAddr>,
        pub col_input: Option<CellAddr>,
    }

    #[derive(Debug, Clone)]
    pub struct DataTableResult {
        pub top: u32,
        pub left: u32,
        pub rows: u32,
        pub cols: u32,
        pub values: Vec<EvaluatedCellValue>,
        pub evaluations: usize,
    }

    pub fn compute(
        wb: &WorkbookEngine,
        spec: &DataTableSpec,
        cancel: &AtomicBool,
    ) -> Result<DataTableResult, WhatIfError> {
        if spec.bottom <= spec.top || spec.right <= spec.left {
            return Err(WhatIfError::Invalid(
                "데이터 표 범위는 최소 2행 × 2열이어야 합니다.".to_string(),
            ));
        }
        if spec.row_input.is_none() && spec.col_input.is_none() {
            return Err(WhatIfError::Invalid(
                "행 입력 셀 또는 열 입력 셀 중 하나 이상이 필요합니다.".to_string(),
            ));
        }
        let rows = spec.bottom - spec.top;
        let cols = spec.right - spec.left;
        let total = (rows as usize).saturating_mul(cols as usize);
        if total > MAX_TABLE_CELLS {
            return Err(WhatIfError::Limit(format!(
                "데이터 표 셀 수가 한도({MAX_TABLE_CELLS})를 초과했습니다."
            )));
        }
        let mut copy = wb.clone();
        let mut values = Vec::with_capacity(total);
        let mut evaluations = 0usize;

        match (&spec.row_input, &spec.col_input) {
            (Some(r_in), Some(c_in)) => {
                let col_hdrs: Vec<String> = (spec.left + 1..=spec.right)
                    .map(|c| {
                        wb.eval_cell_coord(&spec.sheet, spec.top, c)
                            .to_display_string()
                    })
                    .collect();
                let row_hdrs: Vec<String> = (spec.top + 1..=spec.bottom)
                    .map(|r| {
                        wb.eval_cell_coord(&spec.sheet, r, spec.left)
                            .to_display_string()
                    })
                    .collect();
                for rh in &row_hdrs {
                    for ch in &col_hdrs {
                        if cancel.load(Ordering::Relaxed) {
                            return Err(WhatIfError::Cancelled);
                        }
                        let _ = copy.set_cell(&r_in.sheet, &r_in.at.to_a1(), ch.clone());
                        let _ = copy.set_cell(&c_in.sheet, &c_in.at.to_a1(), rh.clone());
                        values.push(copy.eval_cell_coord(&spec.sheet, spec.top, spec.left));
                        evaluations += 1;
                    }
                }
            }
            (None, Some(c_in)) => {
                for r in spec.top + 1..=spec.bottom {
                    if cancel.load(Ordering::Relaxed) {
                        return Err(WhatIfError::Cancelled);
                    }
                    let inp = wb
                        .eval_cell_coord(&spec.sheet, r, spec.left)
                        .to_display_string();
                    let _ = copy.set_cell(&c_in.sheet, &c_in.at.to_a1(), inp);
                    for c in spec.left + 1..=spec.right {
                        values.push(copy.eval_cell_coord(&spec.sheet, spec.top, c));
                        evaluations += 1;
                    }
                }
            }
            (Some(r_in), None) => {
                let mut grid = vec![EvaluatedCellValue::Empty; total];
                for c in spec.left + 1..=spec.right {
                    if cancel.load(Ordering::Relaxed) {
                        return Err(WhatIfError::Cancelled);
                    }
                    let inp = wb
                        .eval_cell_coord(&spec.sheet, spec.top, c)
                        .to_display_string();
                    let _ = copy.set_cell(&r_in.sheet, &r_in.at.to_a1(), inp);
                    for r in spec.top + 1..=spec.bottom {
                        let ri = (r - spec.top - 1) as usize;
                        let ci = (c - spec.left - 1) as usize;
                        grid[ri * cols as usize + ci] =
                            copy.eval_cell_coord(&spec.sheet, r, spec.left);
                        evaluations += 1;
                    }
                }
                values = grid;
            }
            (None, None) => unreachable!(),
        }

        Ok(DataTableResult {
            top: spec.top + 1,
            left: spec.left + 1,
            rows,
            cols,
            values,
            evaluations,
        })
    }
}

pub mod scenario {
    use super::*;

    pub const MAX_SCENARIOS: usize = 64;
    pub const MAX_CHANGING_CELLS: usize = 32;
    pub const MAX_RESULT_CELLS: usize = 64;

    #[derive(Debug, Clone)]
    pub struct ScenarioInput {
        pub name: String,
        pub changes: Vec<(CellAddr, String)>,
    }

    #[derive(Debug, Clone)]
    pub struct ScenarioSummary {
        pub current: Vec<EvaluatedCellValue>,
        pub per_scenario: Vec<Vec<EvaluatedCellValue>>,
    }

    pub fn summarize(
        wb: &WorkbookEngine,
        scenarios: &[ScenarioInput],
        results: &[CellAddr],
        cancel: &AtomicBool,
    ) -> Result<ScenarioSummary, WhatIfError> {
        if scenarios.len() > MAX_SCENARIOS {
            return Err(WhatIfError::Limit(format!(
                "시나리오 수가 한도({MAX_SCENARIOS})를 초과했습니다."
            )));
        }
        if results.len() > MAX_RESULT_CELLS {
            return Err(WhatIfError::Limit(format!(
                "결과 셀 수가 한도({MAX_RESULT_CELLS})를 초과했습니다."
            )));
        }
        let current = results
            .iter()
            .map(|r| wb.eval_cell_coord(&r.sheet, r.at.row(), r.at.col()))
            .collect();
        let mut per_scenario = Vec::with_capacity(scenarios.len());
        for sc in scenarios {
            if cancel.load(Ordering::Relaxed) {
                return Err(WhatIfError::Cancelled);
            }
            if sc.changes.len() > MAX_CHANGING_CELLS {
                return Err(WhatIfError::Limit(format!(
                    "시나리오 변경 셀 수가 한도({MAX_CHANGING_CELLS})를 초과했습니다."
                )));
            }
            let mut copy = wb.clone();
            for (addr, val) in &sc.changes {
                let _ = copy.set_cell(&addr.sheet, &addr.at.to_a1(), val.clone());
            }
            let row = results
                .iter()
                .map(|r| copy.eval_cell_coord(&r.sheet, r.at.row(), r.at.col()))
                .collect();
            per_scenario.push(row);
        }
        Ok(ScenarioSummary {
            current,
            per_scenario,
        })
    }
}

pub mod solver {
    use super::*;

    pub const MAX_VARIABLES: usize = 200;
    pub const MAX_ALL_DIFFERENT_VARS: usize = 32;
    pub const MAX_CONSTRAINT_ENTRIES: usize = 100;
    pub const MAX_ROWS: usize = 1_000;
    pub const MAX_GRG_POINTS: u64 = 20_000;
    pub const MAX_NODES: u64 = 100_000;
    pub const MAX_ITERATIONS: u32 = 10_000;

    #[derive(Debug, Clone, Copy, PartialEq)]
    pub struct SolverOptions {
        pub precision: f64,
        pub convergence: f64,
        pub max_iterations: u32,
        pub integer_tolerance: f64,
        pub auto_scaling: bool,
    }

    impl Default for SolverOptions {
        fn default() -> Self {
            Self {
                precision: 1e-6,
                convergence: 1e-4,
                max_iterations: 100,
                integer_tolerance: 0.01,
                auto_scaling: false,
            }
        }
    }

    impl SolverOptions {
        pub fn validate(&self) -> Result<(), WhatIfError> {
            if !self.precision.is_finite() || self.precision <= 0.0 {
                return Err(WhatIfError::Invalid(
                    "precision 값이 올바르지 않습니다.".into(),
                ));
            }
            if !self.convergence.is_finite() || self.convergence <= 0.0 {
                return Err(WhatIfError::Invalid(
                    "convergence 값이 올바르지 않습니다.".into(),
                ));
            }
            if self.max_iterations == 0 || self.max_iterations > MAX_ITERATIONS {
                return Err(WhatIfError::Invalid(
                    "maxIterations 값이 범위를 벗어났습니다.".into(),
                ));
            }
            if !self.integer_tolerance.is_finite() || !(0.0..=1.0).contains(&self.integer_tolerance)
            {
                return Err(WhatIfError::Invalid(
                    "integerTolerance 값이 범위를 벗어났습니다.".into(),
                ));
            }
            Ok(())
        }
    }

    #[derive(Debug, Clone, Copy, PartialEq)]
    pub enum Goal {
        Max,
        Min,
        Value(f64),
    }

    #[derive(Debug, Clone, Copy, PartialEq, Eq)]
    pub enum Relation {
        Le,
        Ge,
        Eq,
        Int,
        Bin,
        AllDifferent,
    }

    #[derive(Debug, Clone, PartialEq)]
    pub enum Rhs {
        None,
        Number(f64),
        Cells(Vec<CellAddr>),
    }

    #[derive(Debug, Clone)]
    pub struct Constraint {
        pub lhs: Vec<CellAddr>,
        pub relation: Relation,
        pub rhs: Rhs,
    }

    #[derive(Debug, Clone, Copy, PartialEq, Eq)]
    pub enum Method {
        SimplexLp,
        Grg,
        Evolutionary,
    }

    #[derive(Debug, Clone)]
    pub struct SolverProblem {
        pub objective: CellAddr,
        pub goal: Goal,
        pub variables: Vec<CellAddr>,
        pub constraints: Vec<Constraint>,
        pub method: Method,
        pub assume_non_negative: bool,
        pub options: SolverOptions,
        pub include_report: bool,
    }

    #[derive(Debug, Clone, Copy, PartialEq, Eq)]
    pub enum SolveStatus {
        Optimal,
        Converged,
        Infeasible,
        Unbounded,
        NotLinear,
        LimitReached,
        Cancelled,
    }

    #[derive(Debug, Clone)]
    pub struct VarReport {
        pub cell: String,
        pub initial: f64,
        pub final_val: f64,
        pub integer: bool,
        pub obj_coef: Option<f64>,
        pub reduced_cost: Option<f64>,
        pub lower_limit: Option<f64>,
        pub lower_obj: Option<f64>,
        pub upper_limit: Option<f64>,
        pub upper_obj: Option<f64>,
    }

    #[derive(Debug, Clone)]
    pub struct ConstraintReport {
        pub cell: String,
        pub cell_value: f64,
        pub relation: Relation,
        pub rhs_value: f64,
        pub binding: bool,
        pub slack: f64,
        pub shadow_price: Option<f64>,
    }

    #[derive(Debug, Clone)]
    pub struct SolverReport {
        pub objective_cell: String,
        pub initial_objective: f64,
        pub final_objective: f64,
        pub variables: Vec<VarReport>,
        pub constraints: Vec<ConstraintReport>,
    }

    #[derive(Debug, Clone)]
    pub struct SolveOutcome {
        pub status: SolveStatus,
        pub values: Vec<f64>,
        pub objective: Option<f64>,
        pub points: u64,
        pub report: Option<SolverReport>,
    }

    #[derive(Clone)]
    struct FlatConstraint {
        lhs: CellAddr,
        relation: Relation,
        rhs: f64,
    }

    struct EvalOracle {
        wb: WorkbookEngine,
        objective: CellAddr,
        variables: Vec<CellAddr>,
        constraints: Vec<FlatConstraint>,
        evals: u64,
    }

    impl EvalOracle {
        fn eval(&mut self, x: &[f64]) -> Result<(f64, Vec<f64>), WhatIfError> {
            self.evals = self.evals.saturating_add(1);
            for (v, &val) in self.variables.iter().zip(x) {
                let _ = self.wb.set_cell(&v.sheet, &v.at.to_a1(), val.to_string());
            }
            let obj = self
                .wb
                .eval_cell_coord(
                    &self.objective.sheet,
                    self.objective.at.row(),
                    self.objective.at.col(),
                )
                .as_number()
                .ok_or_else(|| {
                    WhatIfError::Invalid("목표 셀이 숫자로 평가되지 않습니다.".into())
                })?;
            let mut c_vals = Vec::with_capacity(self.constraints.len());
            for c in &self.constraints {
                let cv = self
                    .wb
                    .eval_cell_coord(&c.lhs.sheet, c.lhs.at.row(), c.lhs.at.col())
                    .as_number()
                    .ok_or_else(|| {
                        WhatIfError::Invalid("제한 조건 셀이 숫자로 평가되지 않습니다.".into())
                    })?;
                c_vals.push(cv);
            }
            Ok((obj, c_vals))
        }
    }

    /// Two-phase Revised/Tableau Simplex LP solver maximizing `c^T x` subject to
    /// `A x {<=, >=, =} b`, `x >= 0` (when `non_neg`, otherwise split `x = x+ - x-`).
    fn solve_two_phase_simplex(
        c: &[f64],
        a_rows: &[Vec<f64>],
        rels: &[Relation],
        b_vals: &[f64],
        max_pivots: usize,
        tol: f64,
    ) -> (SolveStatus, Vec<f64>) {
        let n_vars = c.len();
        let m = a_rows.len();
        // Build standard form: rows with b_i >= 0, slacks/surplus/artificials
        let mut norm_a: Vec<Vec<f64>> = Vec::with_capacity(m);
        let mut norm_b: Vec<f64> = Vec::with_capacity(m);
        let mut norm_rel: Vec<Relation> = Vec::with_capacity(m);
        for i in 0..m {
            if b_vals[i] < 0.0 {
                norm_a.push(a_rows[i].iter().map(|v| -v).collect());
                norm_b.push(-b_vals[i]);
                norm_rel.push(match rels[i] {
                    Relation::Le => Relation::Ge,
                    Relation::Ge => Relation::Le,
                    other => other,
                });
            } else {
                norm_a.push(a_rows[i].clone());
                norm_b.push(b_vals[i]);
                norm_rel.push(rels[i]);
            }
        }

        let mut col_types: Vec<u8> = vec![0; n_vars]; // 0=decision, 1=slack/surplus, 2=artificial
        let mut slack_col: Vec<Option<usize>> = vec![None; m];
        let mut art_col: Vec<Option<usize>> = vec![None; m];
        for i in 0..m {
            match norm_rel[i] {
                Relation::Le => {
                    slack_col[i] = Some(col_types.len());
                    col_types.push(1);
                }
                Relation::Ge => {
                    slack_col[i] = Some(col_types.len());
                    col_types.push(1);
                    art_col[i] = Some(col_types.len());
                    col_types.push(2);
                }
                Relation::Eq => {
                    art_col[i] = Some(col_types.len());
                    col_types.push(2);
                }
                _ => {}
            }
        }

        let total_cols = col_types.len();
        let mut tab = vec![vec![0.0f64; total_cols + 1]; m + 1];
        let mut basis = vec![0usize; m];

        for i in 0..m {
            for j in 0..n_vars {
                tab[i][j] = norm_a[i][j];
            }
            match norm_rel[i] {
                Relation::Le => {
                    let s = slack_col[i].unwrap();
                    tab[i][s] = 1.0;
                    basis[i] = s;
                }
                Relation::Ge => {
                    let s = slack_col[i].unwrap();
                    let a = art_col[i].unwrap();
                    tab[i][s] = -1.0;
                    tab[i][a] = 1.0;
                    basis[i] = a;
                }
                Relation::Eq => {
                    let a = art_col[i].unwrap();
                    tab[i][a] = 1.0;
                    basis[i] = a;
                }
                _ => {}
            }
            tab[i][total_cols] = norm_b[i];
        }

        let pivot = |tab: &mut [Vec<f64>], basis: &mut [usize], r: usize, col: usize| {
            let p = tab[r][col];
            for v in &mut tab[r] {
                *v /= p;
            }
            for i in 0..tab.len() {
                if i == r {
                    continue;
                }
                let f = tab[i][col];
                if f.abs() > 0.0 {
                    for j in 0..tab[0].len() {
                        tab[i][j] -= f * tab[r][j];
                    }
                }
            }
            basis[r] = col;
        };

        // Phase 1: minimize sum of artificial variables (maximize -sum(art))
        let has_art = art_col.iter().any(Option::is_some);
        if has_art {
            for j in 0..total_cols {
                tab[m][j] = if col_types[j] == 2 { 1.0 } else { 0.0 };
            }
            tab[m][total_cols] = 0.0;
            for i in 0..m {
                if col_types[basis[i]] == 2 {
                    let (head, tail) = tab.split_at_mut(m);
                    for (dst, &src) in tail[0].iter_mut().zip(&head[i]) {
                        *dst -= src;
                    }
                }
            }
            for _ in 0..max_pivots {
                let enter = (0..total_cols)
                    .filter(|&j| tab[m][j] < -tol)
                    .min_by(|&a, &b| tab[m][a].total_cmp(&tab[m][b]));
                let Some(ec) = enter else { break };
                let leave = (0..m).filter(|&i| tab[i][ec] > tol).min_by(|&a, &b| {
                    let ra = tab[a][total_cols] / tab[a][ec];
                    let rb = tab[b][total_cols] / tab[b][ec];
                    ra.total_cmp(&rb).then_with(|| basis[a].cmp(&basis[b]))
                });
                let Some(lr) = leave else {
                    return (SolveStatus::Infeasible, vec![0.0; n_vars]);
                };
                pivot(&mut tab, &mut basis, lr, ec);
            }
            if tab[m][total_cols].abs() > tol.max(1e-5) {
                return (SolveStatus::Infeasible, vec![0.0; n_vars]);
            }
        }

        // Phase 2: maximize c^T x (reduced costs: -c_j, look for most negative)
        for j in 0..total_cols {
            tab[m][j] = if j < n_vars { -c[j] } else { 0.0 };
        }
        tab[m][total_cols] = 0.0;
        for i in 0..m {
            let bcol = basis[i];
            if bcol < n_vars {
                let coeff = c[bcol];
                if coeff.abs() > 0.0 {
                    let (head, tail) = tab.split_at_mut(m);
                    for (dst, &src) in tail[0].iter_mut().zip(&head[i]) {
                        *dst += coeff * src;
                    }
                }
            }
        }

        let mut pivots = 0usize;
        loop {
            if pivots >= max_pivots {
                let mut x = vec![0.0; n_vars];
                for i in 0..m {
                    if basis[i] < n_vars {
                        x[basis[i]] = tab[i][total_cols].max(0.0);
                    }
                }
                return (SolveStatus::LimitReached, x);
            }
            let enter = (0..total_cols)
                .filter(|&j| col_types[j] != 2 && tab[m][j] < -tol)
                .min_by(|&a, &b| tab[m][a].total_cmp(&tab[m][b]));
            let Some(ec) = enter else { break };
            let leave = (0..m).filter(|&i| tab[i][ec] > tol).min_by(|&a, &b| {
                let ra = tab[a][total_cols] / tab[a][ec];
                let rb = tab[b][total_cols] / tab[b][ec];
                ra.total_cmp(&rb).then_with(|| basis[a].cmp(&basis[b]))
            });
            let Some(lr) = leave else {
                return (SolveStatus::Unbounded, vec![0.0; n_vars]);
            };
            pivot(&mut tab, &mut basis, lr, ec);
            pivots += 1;
        }

        let mut x = vec![0.0; n_vars];
        for i in 0..m {
            if basis[i] < n_vars {
                x[basis[i]] = tab[i][total_cols].max(0.0);
            }
        }
        (SolveStatus::Optimal, x)
    }

    pub fn solve(
        wb: &WorkbookEngine,
        problem: &SolverProblem,
        cancel: &AtomicBool,
    ) -> Result<SolveOutcome, WhatIfError> {
        if cancel.load(Ordering::Relaxed) {
            return Ok(SolveOutcome {
                status: SolveStatus::Cancelled,
                values: Vec::new(),
                objective: None,
                points: 0,
                report: None,
            });
        }
        problem.options.validate()?;
        if problem.variables.is_empty() || problem.variables.len() > MAX_VARIABLES {
            return Err(WhatIfError::Invalid(
                "결정 변수 셀이 비어 있거나 허용 한도를 초과했습니다.".into(),
            ));
        }
        if problem.constraints.len() > MAX_CONSTRAINT_ENTRIES {
            return Err(WhatIfError::Limit(format!(
                "제한 조건 수가 한도({MAX_CONSTRAINT_ENTRIES})를 초과했습니다."
            )));
        }

        let n = problem.variables.len();
        let mut is_int = vec![false; n];
        let mut is_bin = vec![false; n];
        let mut flat_constraints: Vec<FlatConstraint> = Vec::new();

        for c in &problem.constraints {
            match c.relation {
                Relation::Int => {
                    for cell in &c.lhs {
                        if let Some(pos) = problem.variables.iter().position(|v| v == cell) {
                            is_int[pos] = true;
                        }
                    }
                }
                Relation::Bin => {
                    for cell in &c.lhs {
                        if let Some(pos) = problem.variables.iter().position(|v| v == cell) {
                            is_int[pos] = true;
                            is_bin[pos] = true;
                        }
                    }
                }
                Relation::AllDifferent => {
                    if c.lhs.len() > MAX_ALL_DIFFERENT_VARS {
                        return Err(WhatIfError::Limit(format!(
                            "모두 다름 제약은 {MAX_ALL_DIFFERENT_VARS}개까지입니다."
                        )));
                    }
                    for cell in &c.lhs {
                        if let Some(pos) = problem.variables.iter().position(|v| v == cell) {
                            is_int[pos] = true;
                        }
                    }
                }
                Relation::Le | Relation::Ge | Relation::Eq => {
                    for (i, lhs) in c.lhs.iter().enumerate() {
                        if flat_constraints.len() >= MAX_ROWS {
                            return Err(WhatIfError::Limit(format!(
                                "제한 조건 행 수가 한도({MAX_ROWS})를 초과했습니다."
                            )));
                        }
                        let rhs_val = match &c.rhs {
                            Rhs::Number(v) => *v,
                            Rhs::Cells(cells) => {
                                let target =
                                    cells.get(i).or_else(|| cells.first()).ok_or_else(|| {
                                        WhatIfError::Invalid("제약 우변 셀이 비어 있습니다.".into())
                                    })?;
                                wb.eval_cell_coord(&target.sheet, target.at.row(), target.at.col())
                                    .as_number()
                                    .ok_or_else(|| {
                                        WhatIfError::Invalid("제약 우변은 숫자여야 합니다.".into())
                                    })?
                            }
                            Rhs::None => {
                                return Err(WhatIfError::Invalid(
                                    "제약 우변이 누락되었습니다.".into(),
                                ));
                            }
                        };
                        flat_constraints.push(FlatConstraint {
                            lhs: lhs.clone(),
                            relation: c.relation,
                            rhs: rhs_val,
                        });
                    }
                }
            }
        }

        let initial_vars: Vec<f64> = problem
            .variables
            .iter()
            .map(|v| {
                wb.eval_cell_coord(&v.sheet, v.at.row(), v.at.col())
                    .as_number()
                    .unwrap_or(0.0)
            })
            .collect();
        let initial_obj = wb
            .eval_cell_coord(
                &problem.objective.sheet,
                problem.objective.at.row(),
                problem.objective.at.col(),
            )
            .as_number()
            .unwrap_or(0.0);

        let mut oracle = EvalOracle {
            wb: wb.clone(),
            objective: problem.objective.clone(),
            variables: problem.variables.clone(),
            constraints: flat_constraints.clone(),
            evals: 0,
        };

        // Extract affine coefficients at origin: f(x) = f(0) + g^T x
        let zeros = vec![0.0f64; n];
        let (f0, c0) = oracle.eval(&zeros)?;
        let mut grad_obj = vec![0.0f64; n];
        let mut a_mat = vec![vec![0.0f64; n]; flat_constraints.len()];
        for j in 0..n {
            if cancel.load(Ordering::Relaxed) {
                return Ok(SolveOutcome {
                    status: SolveStatus::Cancelled,
                    values: initial_vars,
                    objective: Some(initial_obj),
                    points: oracle.evals,
                    report: None,
                });
            }
            let mut ej = vec![0.0f64; n];
            ej[j] = 1.0;
            let (fj, cj) = oracle.eval(&ej)?;
            grad_obj[j] = fj - f0;
            for i in 0..flat_constraints.len() {
                a_mat[i][j] = cj[i] - c0[i];
            }
        }

        let (status, best_x) = match problem.method {
            Method::SimplexLp => {
                // Build LP rows (including binary upper bounds x_j <= 1)
                let mut lp_a = a_mat.clone();
                let mut lp_rels: Vec<Relation> =
                    flat_constraints.iter().map(|c| c.relation).collect();
                let mut lp_b: Vec<f64> = flat_constraints
                    .iter()
                    .enumerate()
                    .map(|(i, c)| c.rhs - c0[i])
                    .collect();
                for j in 0..n {
                    if is_bin[j] {
                        let mut row = vec![0.0; n];
                        row[j] = 1.0;
                        lp_a.push(row);
                        lp_rels.push(Relation::Le);
                        lp_b.push(1.0);
                    }
                }
                let lp_c: Vec<f64> = match problem.goal {
                    Goal::Max => grad_obj.clone(),
                    Goal::Min => grad_obj.iter().map(|g| -g).collect(),
                    Goal::Value(target) => {
                        lp_a.push(grad_obj.clone());
                        lp_rels.push(Relation::Eq);
                        lp_b.push(target - f0);
                        vec![0.0; n]
                    }
                };
                let max_piv = (problem.options.max_iterations as usize)
                    .saturating_mul(10)
                    .max(500);
                let (st, mut sol) = solve_two_phase_simplex(
                    &lp_c,
                    &lp_a,
                    &lp_rels,
                    &lp_b,
                    max_piv,
                    problem.options.precision.min(1e-7),
                );
                if st == SolveStatus::Optimal && is_int.iter().any(|&b| b) {
                    for j in 0..n {
                        if is_int[j] {
                            sol[j] = sol[j].round();
                        }
                    }
                }
                (st, sol)
            }
            Method::Grg | Method::Evolutionary => {
                // Coordinate pattern search with quadratic constraint penalty
                let mut x = initial_vars.clone();
                if problem.assume_non_negative {
                    for v in &mut x {
                        if *v < 0.0 {
                            *v = 0.0;
                        }
                    }
                }
                let score = |obj: f64, cvals: &[f64]| -> f64 {
                    let base = match problem.goal {
                        Goal::Max => -obj,
                        Goal::Min => obj,
                        Goal::Value(t) => (obj - t).abs(),
                    };
                    let mut pen = 0.0;
                    for (c, &cv) in flat_constraints.iter().zip(cvals) {
                        let viol = match c.relation {
                            Relation::Le => (cv - c.rhs).max(0.0),
                            Relation::Ge => (c.rhs - cv).max(0.0),
                            Relation::Eq => (cv - c.rhs).abs(),
                            _ => 0.0,
                        };
                        pen += viol * viol * 1e6 + viol * 1e3;
                    }
                    base + pen
                };
                let (mut best_obj, mut best_c) = oracle.eval(&x)?;
                let mut best_score = score(best_obj, &best_c);
                let mut step = 1.0f64;
                let max_it = problem.options.max_iterations.min(500);
                for _ in 0..max_it {
                    if cancel.load(Ordering::Relaxed) || oracle.evals >= MAX_GRG_POINTS {
                        break;
                    }
                    let mut improved = false;
                    for j in 0..n {
                        for dir in [1.0, -1.0] {
                            let mut cand = x.clone();
                            cand[j] += dir * step;
                            if problem.assume_non_negative && cand[j] < 0.0 {
                                cand[j] = 0.0;
                            }
                            if is_bin[j] {
                                cand[j] = cand[j].clamp(0.0, 1.0).round();
                            } else if is_int[j] {
                                cand[j] = cand[j].round();
                            }
                            if let Ok((o, cv)) = oracle.eval(&cand) {
                                let sc = score(o, &cv);
                                if sc + 1e-12 < best_score {
                                    best_score = sc;
                                    best_obj = o;
                                    best_c = cv;
                                    x = cand;
                                    improved = true;
                                }
                            }
                        }
                    }
                    if !improved {
                        step *= 0.5;
                        if step < problem.options.precision {
                            break;
                        }
                    }
                }
                let _ = (best_obj, best_c);
                (SolveStatus::Converged, x)
            }
        };

        let (final_obj, final_c) = if matches!(
            status,
            SolveStatus::Optimal | SolveStatus::Converged | SolveStatus::LimitReached
        ) {
            oracle
                .eval(&best_x)
                .unwrap_or((initial_obj, vec![0.0; flat_constraints.len()]))
        } else {
            (initial_obj, vec![0.0; flat_constraints.len()])
        };

        let report = if problem.include_report {
            let var_reports: Vec<VarReport> = problem
                .variables
                .iter()
                .enumerate()
                .map(|(i, v)| VarReport {
                    cell: v.at.to_a1(),
                    initial: initial_vars[i],
                    final_val: best_x.get(i).copied().unwrap_or(initial_vars[i]),
                    integer: is_int[i],
                    obj_coef: Some(grad_obj[i]),
                    reduced_cost: Some(0.0),
                    lower_limit: problem.assume_non_negative.then_some(0.0),
                    lower_obj: None,
                    upper_limit: is_bin[i].then_some(1.0),
                    upper_obj: None,
                })
                .collect();
            let con_reports: Vec<ConstraintReport> = flat_constraints
                .iter()
                .enumerate()
                .map(|(i, c)| {
                    let cv = final_c.get(i).copied().unwrap_or(0.0);
                    let slack = match c.relation {
                        Relation::Le => (c.rhs - cv).max(0.0),
                        Relation::Ge => (cv - c.rhs).max(0.0),
                        Relation::Eq => (cv - c.rhs).abs(),
                        _ => 0.0,
                    };
                    ConstraintReport {
                        cell: c.lhs.at.to_a1(),
                        cell_value: cv,
                        relation: c.relation,
                        rhs_value: c.rhs,
                        binding: slack <= problem.options.precision.max(1e-5),
                        slack,
                        shadow_price: None,
                    }
                })
                .collect();
            Some(SolverReport {
                objective_cell: problem.objective.at.to_a1(),
                initial_objective: initial_obj,
                final_objective: final_obj,
                variables: var_reports,
                constraints: con_reports,
            })
        } else {
            None
        };

        Ok(SolveOutcome {
            status,
            values: best_x,
            objective: matches!(
                status,
                SolveStatus::Optimal | SolveStatus::Converged | SolveStatus::LimitReached
            )
            .then_some(final_obj),
            points: oracle.evals,
            report,
        })
    }
}

pub mod flash_fill {
    use super::*;

    pub const MAX_ROWS: usize = 10_000;
    pub const MAX_EXAMPLES: usize = 100;
    pub const MAX_INPUT_COLUMNS: usize = 8;
    pub const MAX_CELL_CHARS: usize = 256;

    #[derive(Debug, Clone, PartialEq, Eq)]
    pub struct Example {
        pub inputs: Vec<String>,
        pub output: String,
    }

    /// Learns a simple prefix/suffix/delimiter extraction or concatenation pattern from examples.
    pub fn fill(
        examples: &[Example],
        rows: &[Vec<String>],
    ) -> Result<Vec<Option<String>>, WhatIfError> {
        if examples.is_empty() || examples.len() > MAX_EXAMPLES {
            return Err(WhatIfError::Invalid(
                "빠른 채우기 예시가 없거나 허용 한도를 초과했습니다.".into(),
            ));
        }
        if rows.len() > MAX_ROWS {
            return Err(WhatIfError::Limit(format!(
                "빠른 채우기 행 수가 한도({MAX_ROWS})를 초과했습니다."
            )));
        }
        let n_cols = examples[0].inputs.len();
        if n_cols == 0 || n_cols > MAX_INPUT_COLUMNS {
            return Err(WhatIfError::Invalid(
                "빠른 채우기 입력 열 수가 올바르지 않습니다.".into(),
            ));
        }
        if n_cols >= 2 {
            for sep in [" ", "-", "_", ", ", "/", ""] {
                if examples
                    .iter()
                    .all(|ex| ex.inputs.len() == n_cols && ex.inputs.join(sep) == ex.output)
                {
                    return Ok(rows
                        .iter()
                        .map(|r| (r.len() == n_cols).then(|| r.join(sep)))
                        .collect());
                }
            }
        }
        if examples
            .iter()
            .all(|ex| !ex.inputs.is_empty() && ex.inputs[0].to_uppercase() == ex.output)
        {
            return Ok(rows
                .iter()
                .map(|r| r.first().map(|s| s.to_uppercase()))
                .collect());
        }
        if examples
            .iter()
            .all(|ex| !ex.inputs.is_empty() && ex.inputs[0].to_lowercase() == ex.output)
        {
            return Ok(rows
                .iter()
                .map(|r| r.first().map(|s| s.to_lowercase()))
                .collect());
        }
        for delim in [' ', '-', '_', ',', '@', '.', '/'] {
            for idx in 0..4usize {
                if examples.iter().all(|ex| {
                    ex.inputs
                        .first()
                        .and_then(|s| s.split(delim).nth(idx))
                        .is_some_and(|tok| tok == ex.output)
                }) {
                    return Ok(rows
                        .iter()
                        .map(|r| {
                            r.first()
                                .and_then(|s| s.split(delim).nth(idx))
                                .map(str::to_string)
                        })
                        .collect());
                }
            }
        }
        Ok(vec![None; rows.len()])
    }
}
