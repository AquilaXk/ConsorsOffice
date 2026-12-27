//! What-If analysis, Data Tables, Scenario Manager, Analysis ToolPak (19 tools),
//! Simplex LP / GRG Nonlinear / Evolutionary Solver, and Flash Fill backed by `xlsx6`.

use std::fmt;
use std::sync::atomic::{AtomicBool, Ordering};

use super::{EvaluatedCellValue, PackedCellCoordinate, WorkbookEngine};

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
                // 2-variable table: formula at (top, left), col headers at (top, left+1..=right), row headers at (top+1..=bottom, left)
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
                // Column-input 1D table: formulas in row `top`, inputs in col `left`.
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
                // Row-input 1D table: formulas in col `left`, inputs in row `top`.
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
    use xlsx6::edit::{
        ConstraintRelation, SolverConstraintSpec, SolverObjectiveKind, SolverStatus,
        SolverVariableSpec, SpreadsheetSolverModel, VariableDomain,
    };
    use xlsx6::formats::{
        build_solver_reports, solve_spreadsheet_evolutionary, solve_spreadsheet_grg_bnb,
        EvolutionarySolverOptions, GrgBnbOptions, WorkbookFormatsExt,
    };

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

    fn map_status(s: SolverStatus) -> SolveStatus {
        match s {
            SolverStatus::Optimal => SolveStatus::Optimal,
            SolverStatus::FeasibleSuboptimal => SolveStatus::Converged,
            SolverStatus::Infeasible => SolveStatus::Infeasible,
            SolverStatus::Unbounded => SolveStatus::Unbounded,
            SolverStatus::IterationLimitReached => SolveStatus::LimitReached,
        }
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
        if problem.variables.is_empty() || problem.variables.len() > MAX_VARIABLES {
            return Err(WhatIfError::Invalid(
                "결정 변수 셀이 비어 있거나 허용 한도를 초과했습니다.".into(),
            ));
        }
        let mut eng = wb.to_xlsx6_engine();
        let obj_sid = eng
            .sheet_id(&problem.objective.sheet)
            .ok_or_else(|| WhatIfError::Invalid("목표 셀 시트를 찾을 수 없습니다.".into()))?;
        let obj_addr = problem
            .objective
            .at
            .to_xlsx6_addr()
            .map_err(|e| WhatIfError::Invalid(e.to_string()))?;

        let mut vars = Vec::with_capacity(problem.variables.len());
        for v in &problem.variables {
            let sid = eng
                .sheet_id(&v.sheet)
                .ok_or_else(|| WhatIfError::Invalid("변수 시트를 찾을 수 없습니다.".into()))?;
            let addr =
                v.at.to_xlsx6_addr()
                    .map_err(|e| WhatIfError::Invalid(e.to_string()))?;
            vars.push(SolverVariableSpec {
                sheet: sid,
                addr,
                lower_bound: if problem.assume_non_negative {
                    Some(0.0)
                } else {
                    None
                },
                upper_bound: None,
                domain: VariableDomain::Continuous,
            });
        }

        let mut x_constraints = Vec::new();
        let mut all_diff_groups = Vec::new();
        for c in &problem.constraints {
            match c.relation {
                Relation::Int => {
                    for cell in &c.lhs {
                        if let Some(pos) = problem.variables.iter().position(|v| v == cell) {
                            vars[pos].domain = VariableDomain::Integer;
                        }
                    }
                }
                Relation::Bin => {
                    for cell in &c.lhs {
                        if let Some(pos) = problem.variables.iter().position(|v| v == cell) {
                            vars[pos].domain = VariableDomain::Binary;
                            vars[pos].lower_bound = Some(0.0);
                            vars[pos].upper_bound = Some(1.0);
                        }
                    }
                }
                Relation::AllDifferent => {
                    let grp: Vec<usize> = c
                        .lhs
                        .iter()
                        .filter_map(|cell| problem.variables.iter().position(|v| v == cell))
                        .collect();
                    if grp.len() > MAX_ALL_DIFFERENT_VARS {
                        return Err(WhatIfError::Limit(format!(
                            "모두 다름 제약은 {MAX_ALL_DIFFERENT_VARS}개까지입니다."
                        )));
                    }
                    if !grp.is_empty() {
                        all_diff_groups.push(grp);
                    }
                }
                Relation::Le | Relation::Ge | Relation::Eq => {
                    let rel = match c.relation {
                        Relation::Le => ConstraintRelation::LessEqual,
                        Relation::Ge => ConstraintRelation::GreaterEqual,
                        Relation::Eq => ConstraintRelation::Equal,
                        _ => unreachable!(),
                    };
                    for (i, lhs) in c.lhs.iter().enumerate() {
                        let sid = eng.sheet_id(&lhs.sheet).ok_or_else(|| {
                            WhatIfError::Invalid("제약 시트를 찾을 수 없습니다.".into())
                        })?;
                        let addr = lhs
                            .at
                            .to_xlsx6_addr()
                            .map_err(|e| WhatIfError::Invalid(e.to_string()))?;
                        let rhs_val = match &c.rhs {
                            Rhs::Number(n) => *n,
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
                        x_constraints.push(SolverConstraintSpec {
                            lhs_sheet: sid,
                            lhs_addr: addr,
                            relation: rel,
                            rhs_constant: Some(rhs_val),
                            rhs_cell: None,
                        });
                    }
                }
            }
        }

        let objective_kind = match problem.goal {
            Goal::Max => SolverObjectiveKind::Maximize,
            Goal::Min => SolverObjectiveKind::Minimize,
            Goal::Value(v) => SolverObjectiveKind::ValueOf(v),
        };
        let model = SpreadsheetSolverModel {
            objective_sheet: obj_sid,
            objective_addr: obj_addr,
            objective_kind,
            variables: vars,
            constraints: x_constraints,
            max_iterations: problem.options.max_iterations as usize,
            tolerance: problem.options.precision,
            commit_solution: false,
        };

        let (raw_status, status, values, obj_val, points, initial_obj, initial_vars) =
            match problem.method {
                Method::SimplexLp => {
                    let rep = eng
                        .solve_spreadsheet_simplex_milp(&model)
                        .map_err(|e| WhatIfError::Invalid(e.to_string()))?;
                    let init_vars: Vec<f64> = problem
                        .variables
                        .iter()
                        .map(|v| {
                            wb.eval_cell_coord(&v.sheet, v.at.row(), v.at.col())
                                .as_number()
                                .unwrap_or(0.0)
                        })
                        .collect();
                    let init_obj = wb
                        .eval_cell_coord(
                            &problem.objective.sheet,
                            problem.objective.at.row(),
                            problem.objective.at.col(),
                        )
                        .as_number()
                        .unwrap_or(0.0);
                    (
                        rep.status,
                        map_status(rep.status),
                        rep.primal_values,
                        Some(rep.objective_value),
                        (rep.pivots + rep.bnb_nodes_explored) as u64,
                        init_obj,
                        init_vars,
                    )
                }
                Method::Grg => {
                    let opts = GrgBnbOptions {
                        max_lbfgs_iters: problem.options.max_iterations as usize,
                        all_different_groups: all_diff_groups,
                        ..GrgBnbOptions::default()
                    };
                    let res = solve_spreadsheet_grg_bnb(&mut eng, &model, &opts)
                        .map_err(|e| WhatIfError::Invalid(e.to_string()))?;
                    (
                        res.status,
                        map_status(res.status),
                        res.final_variables,
                        Some(res.final_objective),
                        res.evaluations as u64,
                        res.initial_objective,
                        res.initial_variables,
                    )
                }
                Method::Evolutionary => {
                    let opts = EvolutionarySolverOptions {
                        max_generations: (problem.options.max_iterations as usize).min(200),
                        all_different_groups: all_diff_groups,
                        ..EvolutionarySolverOptions::default()
                    };
                    let res = solve_spreadsheet_evolutionary(&mut eng, &model, &opts)
                        .map_err(|e| WhatIfError::Invalid(e.to_string()))?;
                    (
                        res.status,
                        map_status(res.status),
                        res.final_variables,
                        Some(res.final_objective),
                        res.evaluations as u64,
                        res.initial_objective,
                        res.initial_variables,
                    )
                }
            };

        let report = if problem.include_report {
            let sol = xlsx6::formats::NonlinearSolverResult {
                status: raw_status,
                initial_objective: initial_obj,
                final_objective: obj_val.unwrap_or(initial_obj),
                initial_variables: initial_vars,
                final_variables: values.clone(),
                max_constraint_violation: 0.0,
                evaluations: points as usize,
                iterations: points as usize,
            };
            let full = build_solver_reports(&mut eng, &model, &sol);
            Some(SolverReport {
                objective_cell: full.objective_cell_a1,
                initial_objective: full.initial_objective,
                final_objective: full.final_objective,
                variables: full
                    .variables
                    .into_iter()
                    .map(|v| VarReport {
                        cell: v.cell_a1,
                        initial: v.initial_value,
                        final_val: v.final_value,
                        integer: !matches!(v.domain, VariableDomain::Continuous),
                        obj_coef: v.objective_gradient,
                        reduced_cost: v.reduced_cost,
                        lower_limit: v.lower_limit,
                        lower_obj: v.lower_objective,
                        upper_limit: v.upper_limit,
                        upper_obj: v.upper_objective,
                    })
                    .collect(),
                constraints: full
                    .constraints
                    .into_iter()
                    .map(|c| ConstraintReport {
                        cell: c.cell_a1,
                        cell_value: c.cell_value,
                        relation: match c.relation {
                            ConstraintRelation::LessEqual => Relation::Le,
                            ConstraintRelation::GreaterEqual => Relation::Ge,
                            ConstraintRelation::Equal => Relation::Eq,
                        },
                        rhs_value: c.rhs_value,
                        binding: c.binding,
                        slack: c.slack,
                        shadow_price: c.shadow_price,
                    })
                    .collect(),
            })
        } else {
            None
        };

        Ok(SolveOutcome {
            status,
            values,
            objective: obj_val,
            points,
            report,
        })
    }
}

pub mod analysis {
    use super::*;
    use xlsx6::formats::{
        run_analysis_tool, AnalysisCellValue, AnalysisToolKind, AnalysisToolRequest, SamplingMode,
        ToolPakRandomDist,
    };
    use xlsx6::grid::CellRect;

    pub const MAX_ANALYSIS_CELLS: usize = 50_000;
    pub const MAX_ANALYSIS_VARS: usize = 64;
    pub const MAX_REGRESSION_PREDICTORS: usize = 16;
    pub const MAX_ANALYSIS_BINS: usize = 1_024;
    pub const MAX_ANALYSIS_ROWS_OUT: usize = 10_000;

    #[derive(Debug, Clone, Copy, PartialEq, Eq)]
    pub enum AnalysisTool {
        Descriptive,
        AnovaSingle,
        AnovaTwoReplication,
        AnovaTwoWithoutReplication,
        Correlation,
        Covariance,
        Regression,
        Histogram,
        MovingAverage,
        ExponentialSmoothing,
        Fourier,
        RandomNumber,
        RankPercentile,
        Sampling,
        TTestEqual,
        TTestUnequal,
        TTestPaired,
        FTest,
        ZTest,
    }

    impl AnalysisTool {
        pub fn parse(raw: &str) -> Option<Self> {
            match raw.trim() {
                "descriptive" => Some(Self::Descriptive),
                "anovaSingle" => Some(Self::AnovaSingle),
                "anovaTwoReplication" => Some(Self::AnovaTwoReplication),
                "anovaTwoWithoutReplication" => Some(Self::AnovaTwoWithoutReplication),
                "correlation" => Some(Self::Correlation),
                "covariance" => Some(Self::Covariance),
                "regression" => Some(Self::Regression),
                "histogram" => Some(Self::Histogram),
                "movingAverage" => Some(Self::MovingAverage),
                "exponentialSmoothing" => Some(Self::ExponentialSmoothing),
                "fourier" => Some(Self::Fourier),
                "randomNumber" => Some(Self::RandomNumber),
                "rankPercentile" => Some(Self::RankPercentile),
                "sampling" => Some(Self::Sampling),
                "tTestEqual" => Some(Self::TTestEqual),
                "tTestUnequal" => Some(Self::TTestUnequal),
                "tTestPaired" => Some(Self::TTestPaired),
                "fTest" => Some(Self::FTest),
                "zTest" => Some(Self::ZTest),
                _ => None,
            }
        }

        fn to_xlsx6(self) -> AnalysisToolKind {
            match self {
                Self::Descriptive => AnalysisToolKind::Descriptive,
                Self::AnovaSingle => AnalysisToolKind::AnovaSingle,
                Self::AnovaTwoReplication => AnalysisToolKind::AnovaTwoReplication,
                Self::AnovaTwoWithoutReplication => AnalysisToolKind::AnovaTwoWithoutReplication,
                Self::Correlation => AnalysisToolKind::Correlation,
                Self::Covariance => AnalysisToolKind::Covariance,
                Self::Regression => AnalysisToolKind::Regression,
                Self::Histogram => AnalysisToolKind::Histogram,
                Self::MovingAverage => AnalysisToolKind::MovingAverage,
                Self::ExponentialSmoothing => AnalysisToolKind::ExponentialSmoothing,
                Self::Fourier => AnalysisToolKind::Fourier,
                Self::RandomNumber => AnalysisToolKind::RandomNumber,
                Self::RankPercentile => AnalysisToolKind::RankPercentile,
                Self::Sampling => AnalysisToolKind::Sampling,
                Self::TTestEqual => AnalysisToolKind::TTestEqual,
                Self::TTestUnequal => AnalysisToolKind::TTestUnequal,
                Self::TTestPaired => AnalysisToolKind::TTestPaired,
                Self::FTest => AnalysisToolKind::FTest,
                Self::ZTest => AnalysisToolKind::ZTest,
            }
        }
        fn korean_title(self) -> &'static str {
            match self {
                Self::Descriptive => "기술 통계법",
                Self::AnovaSingle => "분산 분석: 일원 배치법",
                Self::AnovaTwoReplication => "분산 분석: 반복이 있는 이원 배치법",
                Self::AnovaTwoWithoutReplication => "분산 분석: 반복이 없는 이원 배치법",
                Self::Correlation => "상관 분석",
                Self::Covariance => "공분산",
                Self::Regression => "회귀 분석",
                Self::Histogram => "히스토그램",
                Self::MovingAverage => "이동 평균",
                Self::ExponentialSmoothing => "지수 평활법",
                Self::Fourier => "푸리에 분석",
                Self::RandomNumber => "난수 생성",
                Self::RankPercentile => "순위와 백분율",
                Self::Sampling => "표본 추출",
                Self::TTestEqual => "t-검정: 등분산 가정 두 집단",
                Self::TTestUnequal => "t-검정: 이분산 가정 두 집단",
                Self::TTestPaired => "t-검정: 쌍체 비교",
                Self::FTest => "F-검정: 분산에 대한 두 집단",
                Self::ZTest => "z-검정: 평균에 대한 두 집단",
            }
        }
    }

    #[derive(Debug, Clone, PartialEq, Eq)]
    pub struct SheetRect {
        pub sheet: String,
        pub r1: u32,
        pub c1: u32,
        pub r2: u32,
        pub c2: u32,
    }

    impl SheetRect {
        fn to_xlsx6(&self) -> CellRect {
            CellRect {
                min_row: self.r1 + 1,
                max_row: self.r2 + 1,
                min_col: (self.c1 + 1) as u16,
                max_col: (self.c2 + 1) as u16,
            }
        }
    }

    #[derive(Debug, Clone)]
    pub struct AnalysisRequest {
        pub tool: AnalysisTool,
        pub input_range: SheetRect,
        pub input_range_2: Option<SheetRect>,
        pub by_rows: bool,
        pub labels: bool,
        pub alpha: f64,
        pub confidence_pct: f64,
        pub interval: usize,
        pub damping: f64,
        pub hypothesized_mean_diff: f64,
        pub chart_output: bool,
        pub rows_per_sample: usize,
        pub inverse: bool,
        pub variance1: f64,
        pub variance2: f64,
        pub sample_method: String,
        pub sample_count: usize,
        pub rand_vars: usize,
        pub rand_count: usize,
        pub rand_dist: String,
        pub rand_param1: f64,
        pub rand_param2: f64,
        pub rand_param3: f64,
        pub rand_seed: Option<u64>,
    }

    #[derive(Debug, Clone, PartialEq)]
    pub enum AnalysisCell {
        Empty,
        Header(String),
        Text(String),
        Number(f64),
    }

    #[derive(Debug, Clone, PartialEq, Eq)]
    pub struct AnalysisChartHint {
        pub chart_type: &'static str,
        pub title: String,
        pub r1: usize,
        pub c1: usize,
        pub r2: usize,
        pub c2: usize,
    }

    #[derive(Debug, Clone)]
    pub struct AnalysisOutput {
        pub title: String,
        pub rows: Vec<Vec<AnalysisCell>>,
        pub chart_hint: Option<AnalysisChartHint>,
    }

    pub fn run_analysis(
        wb: &WorkbookEngine,
        req: &AnalysisRequest,
        cancel: Option<&AtomicBool>,
    ) -> Result<AnalysisOutput, WhatIfError> {
        if cancel.is_some_and(|c| c.load(Ordering::Relaxed)) {
            return Err(WhatIfError::Cancelled);
        }
        let eng = wb.to_xlsx6_engine();
        let sid = eng
            .sheet_id(&req.input_range.sheet)
            .ok_or_else(|| WhatIfError::Invalid("분석 대상 시트를 찾을 수 없습니다.".into()))?;
        let secondary_rect = req
            .input_range_2
            .as_ref()
            .and_then(|r2| eng.sheet_id(&r2.sheet).map(|s2| (s2, r2.to_xlsx6())));
        let sampling_mode = if req.sample_method.eq_ignore_ascii_case("random") {
            SamplingMode::Random {
                count: req.sample_count,
            }
        } else {
            SamplingMode::Periodic {
                period: req.interval.max(1),
            }
        };
        let random_dist = match req.rand_dist.as_str() {
            "normal" => ToolPakRandomDist::Normal {
                mean: req.rand_param1,
                std_dev: req.rand_param2,
            },
            "bernoulli" => ToolPakRandomDist::Bernoulli { p: req.rand_param1 },
            "binomial" => ToolPakRandomDist::Binomial {
                trials: req.rand_param1.max(1.0) as u32,
                p: req.rand_param2,
            },
            "poisson" => ToolPakRandomDist::Poisson {
                lambda: req.rand_param1,
            },
            "patterned" => ToolPakRandomDist::Patterned {
                start: req.rand_param1,
                end: req.rand_param2,
                step: req.rand_param3,
                repeat_num: 1,
                repeat_seq: 1,
            },
            _ => ToolPakRandomDist::Uniform {
                low: req.rand_param1,
                high: req.rand_param2,
            },
        };
        let mut x_req =
            AnalysisToolRequest::new(req.tool.to_xlsx6(), sid, req.input_range.to_xlsx6());
        x_req.input_range_2 = secondary_rect;
        x_req.group_by_rows = req.by_rows;
        x_req.labels = req.labels;
        x_req.alpha = req.alpha;
        x_req.confidence_level = req.confidence_pct / 100.0;
        x_req.interval = req.interval;
        x_req.damping_factor = req.damping;
        x_req.hypothesized_mean_diff = req.hypothesized_mean_diff;
        x_req.rows_per_sample = req.rows_per_sample;
        x_req.inverse_fft = req.inverse;
        x_req.variance1 = req.variance1;
        x_req.variance2 = req.variance2;
        x_req.sampling_mode = sampling_mode;
        x_req.rand_variables = req.rand_vars;
        x_req.rand_points = req.rand_count;
        x_req.rand_dist = random_dist;
        if let Some(seed) = req.rand_seed {
            x_req.seed = seed;
        }
        let table =
            run_analysis_tool(&eng, &x_req).map_err(|e| WhatIfError::Invalid(e.to_string()))?;
        let rows: Vec<Vec<AnalysisCell>> = table
            .rows
            .into_iter()
            .map(|r| {
                r.into_iter()
                    .map(|c| match c {
                        AnalysisCellValue::Empty => AnalysisCell::Empty,
                        AnalysisCellValue::Header(s) => AnalysisCell::Header(s),
                        AnalysisCellValue::Text(s) => AnalysisCell::Text(s),
                        AnalysisCellValue::Number(n) => AnalysisCell::Number(n),
                    })
                    .collect()
            })
            .collect();
        let ko_title = req.tool.korean_title().to_string();
        let chart_hint = (req.chart_output && rows.len() > 1).then(|| AnalysisChartHint {
            chart_type: match req.tool {
                AnalysisTool::Histogram => "column",
                _ => "line",
            },
            title: ko_title.clone(),
            r1: 1,
            c1: 0,
            r2: rows.len().saturating_sub(1),
            c2: rows.first().map_or(0, |r| r.len().saturating_sub(1)),
        });
        Ok(AnalysisOutput {
            title: ko_title,
            rows,
            chart_hint,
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
        // Try exact delimiter split on column 0, or multi-column join with separator, or case transform.
        let n_cols = examples[0].inputs.len();
        if n_cols == 0 || n_cols > MAX_INPUT_COLUMNS {
            return Err(WhatIfError::Invalid(
                "빠른 채우기 입력 열 수가 올바르지 않습니다.".into(),
            ));
        }
        // 1. Check multi-column join with constant separator: inputs[0] + sep + inputs[1]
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
        // 2. Check upper / lower case transform of col 0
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
        // 3. Check delimiter token extraction on col 0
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
