//! Spreadsheet and workbook calculation engines backed by `ironcalc_base::Model` (498 built-in
//! functions + dynamic arrays + spills + defined names + tables) plus ConsorsOffice extensions
//! (`GROUPBY`, `PIVOTBY`, `WON`, 3D refs, Korean `DATEVALUE`, `PHONETIC`, `GETPIVOTDATA`, `CELL`,
//! `INFO`, offline-policy functions, iterative calculation, and cooperative deadlines).

use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::{Duration, Instant};

use ironcalc_base::expressions::token::Error as IcError;
use ironcalc_base::types::{
    Cell as IcCell, DateSystem as IcDateSystem, FormulaValue as IcFormulaValue,
    SpillValue as IcSpillValue, Table as IcTable, TableColumn as IcTableColumn,
    TableStyleInfo as IcTableStyleInfo,
};
use ironcalc_base::{DefinedNameEntry, Model};

use crate::{
    fold_name, numeric_cell_value, CellBox, CellValueKind, ConsorsOfficeError, DefinedName,
    SheetRules, SheetTable,
};

use super::axis::{rewrite_formula_refs, rewrite_sheet_names, AxisEdit, SheetChange};
use super::formula_ast::{
    parse_formula, stringify_formula_a1, unquote_sheet_name, BinOp, CalcError, CellAddr, CellRect,
    Expr as AstExpr, SheetId, SheetQual,
};
use super::names_pivots::{
    compute_dynamic_pivot, compute_simple_pivot, validate_names, DynamicPivotSpec,
    DynamicPivotSummary, NameIssue, PivotError, PivotSpec, PivotTableDef, MAX_REGISTERED_PIVOTS,
    MAX_REGISTERED_PIVOT_BYTES,
};
use super::rules::{default_rule_deadline, CellVisual, RuleRuntime};
use super::types::{
    compute_sheet_id, in_date_1904, CellMap, CellRange, EvaluatedCellValue, FormulaError,
    PackedCellCoordinate, PivotAggregation, PivotTableSummary, SheetCellMeta, SheetLock, SpillArea,
    WorkbookBatchEvaluation, WorkbookEvalTarget, WorkbookMeta, MAX_CELL_TEXT_CHARS, MAX_EVAL_STEPS,
};

pub const MAX_WORKBOOK_SHEETS: usize = 1_024;
pub const NAME_VALUE_CELLS: usize = 24;

/// Binary operator compatibility enum for benchmark baselines.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BinaryOp {
    Add,
    Sub,
    Mul,
    Div,
    Pow,
    Concat,
    Eq,
    Ne,
    Lt,
    Le,
    Gt,
    Ge,
}

/// Function call node for scalar benchmark baselines.
#[derive(Debug, Clone, PartialEq)]
pub struct FuncCallExpr {
    pub name: String,
    pub args: Vec<Expr>,
}

/// Formula AST compatibility enum parsed via `formula_ast::parse_formula`.
#[derive(Debug, Clone, PartialEq)]
pub enum Expr {
    Number(f64),
    Text(String),
    Boolean(bool),
    ErrorLiteral(FormulaError),
    Cell(PackedCellCoordinate),
    Range(CellRange),
    UnaryPlus(Box<Expr>),
    UnaryMinus(Box<Expr>),
    PostfixPercent(Box<Expr>),
    Binary {
        op: BinaryOp,
        lhs: Box<Expr>,
        rhs: Box<Expr>,
    },
    FuncCall(FuncCallExpr),
}

fn convert_ast_expr(expr: AstExpr) -> Result<Expr, FormulaError> {
    match expr {
        AstExpr::Number(n) => Ok(Expr::Number(n)),
        AstExpr::Text(s) => Ok(Expr::Text(s)),
        AstExpr::Bool(b) => Ok(Expr::Boolean(b)),
        AstExpr::ErrorLit(e) => Ok(Expr::ErrorLiteral(FormulaError::from_calc_error(e))),
        AstExpr::Cell(_, a) => {
            let c = PackedCellCoordinate::from_cell_addr(a.addr).map_err(|_| FormulaError::Ref)?;
            Ok(Expr::Cell(c))
        }
        AstExpr::Range(_, a1, a2) => {
            let start =
                PackedCellCoordinate::from_cell_addr(a1.addr).map_err(|_| FormulaError::Ref)?;
            let end =
                PackedCellCoordinate::from_cell_addr(a2.addr).map_err(|_| FormulaError::Ref)?;
            Ok(Expr::Range(CellRange { start, end }))
        }
        AstExpr::Paren(inner) | AstExpr::ImplicitIntersect(inner) => convert_ast_expr(*inner),
        AstExpr::UnaryPlus(inner) => Ok(Expr::UnaryPlus(Box::new(convert_ast_expr(*inner)?))),
        AstExpr::UnaryNeg(inner) => Ok(Expr::UnaryMinus(Box::new(convert_ast_expr(*inner)?))),
        AstExpr::Percent(inner) => Ok(Expr::PostfixPercent(Box::new(convert_ast_expr(*inner)?))),
        AstExpr::Binary(op, lhs, rhs) => {
            let mapped = match op {
                BinOp::Add => BinaryOp::Add,
                BinOp::Sub => BinaryOp::Sub,
                BinOp::Mul => BinaryOp::Mul,
                BinOp::Div => BinaryOp::Div,
                BinOp::Pow => BinaryOp::Pow,
                BinOp::Concat => BinaryOp::Concat,
                BinOp::Eq => BinaryOp::Eq,
                BinOp::Ne => BinaryOp::Ne,
                BinOp::Lt => BinaryOp::Lt,
                BinOp::Le => BinaryOp::Le,
                BinOp::Gt => BinaryOp::Gt,
                BinOp::Ge => BinaryOp::Ge,
            };
            Ok(Expr::Binary {
                op: mapped,
                lhs: Box::new(convert_ast_expr(*lhs)?),
                rhs: Box::new(convert_ast_expr(*rhs)?),
            })
        }
        AstExpr::Call(name, args) => {
            let mut out = Vec::with_capacity(args.len());
            for a in args {
                out.push(convert_ast_expr(a)?);
            }
            Ok(Expr::FuncCall(FuncCallExpr { name, args: out }))
        }
        _ => Err(FormulaError::Value),
    }
}

/// Compiles a formula string using `formula_ast::parse_formula`.
pub fn compile_formula_expr(formula: &str) -> Result<Expr, FormulaError> {
    let parsed = parse_formula(formula).map_err(FormulaError::from_calc_error)?;
    convert_ast_expr(parsed)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ChartType {
    Bar,
    Line,
    Pie,
}

#[derive(Debug, Clone, PartialEq)]
pub struct ChartPoint {
    pub label: String,
    pub value: f64,
}

#[derive(Debug, Clone, PartialEq)]
pub struct ChartModel {
    pub title: String,
    pub chart_type: ChartType,
    pub points: Vec<ChartPoint>,
}

pub struct ChartSeriesBuilder;

impl ChartSeriesBuilder {
    pub fn build(
        sheet: &SheetEngine,
        title: impl Into<String>,
        chart_type: ChartType,
        labels: &CellRange,
        values: &CellRange,
    ) -> Result<ChartModel, ConsorsOfficeError> {
        let l_coords = labels.expand()?;
        let v_coords = values.expand()?;
        let mut points = Vec::with_capacity(l_coords.len().min(v_coords.len()));
        for (lc, vc) in l_coords.into_iter().zip(v_coords) {
            let label = sheet.evaluate_cell(&lc.to_a1()).to_display_string();
            let value = sheet.evaluate_cell(&vc.to_a1()).as_number().unwrap_or(0.0);
            points.push(ChartPoint { label, value });
        }
        Ok(ChartModel {
            title: title.into(),
            chart_type,
            points,
        })
    }
}

#[derive(Debug, Clone)]
pub(crate) enum CellInput {
    Clear,
    Value(EvaluatedCellValue),
    Formula,
}

/// Converts raw cell text into a [`CellInput`] for file codecs without stripping leading
/// apostrophes (`'`), preserving `"'abc"` and `"''hello"` losslessly on round-trip.
#[allow(dead_code, reason = "used by codec helpers and tests")]
pub(crate) fn raw_to_cell_input_for_codec(
    raw: &str,
    explicit_kind: Option<CellValueKind>,
) -> CellInput {
    if raw.is_empty() {
        return CellInput::Clear;
    }
    if let Some(kind) = explicit_kind {
        return match kind {
            CellValueKind::Formula => CellInput::Formula,
            CellValueKind::Text => CellInput::Value(EvaluatedCellValue::Text(raw.to_string())),
            CellValueKind::Number => numeric_cell_value(raw)
                .map(|n| CellInput::Value(EvaluatedCellValue::Number(n)))
                .unwrap_or_else(|| CellInput::Value(EvaluatedCellValue::Text(raw.to_string()))),
            CellValueKind::Boolean => {
                if raw.trim().eq_ignore_ascii_case("true") {
                    CellInput::Value(EvaluatedCellValue::Boolean(true))
                } else if raw.trim().eq_ignore_ascii_case("false") {
                    CellInput::Value(EvaluatedCellValue::Boolean(false))
                } else {
                    CellInput::Value(EvaluatedCellValue::Text(raw.to_string()))
                }
            }
            CellValueKind::Error => FormulaError::from_code(raw)
                .map(|e| CellInput::Value(EvaluatedCellValue::Error(e)))
                .unwrap_or_else(|| CellInput::Value(EvaluatedCellValue::Text(raw.to_string()))),
        };
    }
    if raw.starts_with('=') {
        return CellInput::Formula;
    }
    let trimmed = raw.trim();
    if let Some(err) = FormulaError::from_code(trimmed) {
        return CellInput::Value(EvaluatedCellValue::Error(err));
    }
    if trimmed.eq_ignore_ascii_case("TRUE") {
        return CellInput::Value(EvaluatedCellValue::Boolean(true));
    }
    if trimmed.eq_ignore_ascii_case("FALSE") {
        return CellInput::Value(EvaluatedCellValue::Boolean(false));
    }
    if let Some(n) = numeric_cell_value(trimmed) {
        return CellInput::Value(EvaluatedCellValue::Number(n));
    }
    CellInput::Value(EvaluatedCellValue::Text(raw.to_string()))
}

/// Converts raw cell text into a [`CellInput`].
pub(crate) fn raw_to_cell_input(raw: &str, explicit_kind: Option<CellValueKind>) -> CellInput {
    if raw.is_empty() {
        return CellInput::Clear;
    }
    if let Some(kind) = explicit_kind {
        return match kind {
            CellValueKind::Formula => CellInput::Formula,
            CellValueKind::Text => CellInput::Value(EvaluatedCellValue::Text(raw.to_string())),
            CellValueKind::Number => numeric_cell_value(raw)
                .map(|n| CellInput::Value(EvaluatedCellValue::Number(n)))
                .unwrap_or_else(|| CellInput::Value(EvaluatedCellValue::Text(raw.to_string()))),
            CellValueKind::Boolean => {
                if raw.trim().eq_ignore_ascii_case("true") {
                    CellInput::Value(EvaluatedCellValue::Boolean(true))
                } else if raw.trim().eq_ignore_ascii_case("false") {
                    CellInput::Value(EvaluatedCellValue::Boolean(false))
                } else {
                    CellInput::Value(EvaluatedCellValue::Text(raw.to_string()))
                }
            }
            CellValueKind::Error => FormulaError::from_code(raw)
                .map(|e| CellInput::Value(EvaluatedCellValue::Error(e)))
                .unwrap_or_else(|| CellInput::Value(EvaluatedCellValue::Text(raw.to_string()))),
        };
    }
    if raw.starts_with('=') {
        return CellInput::Formula;
    }
    if let Some(lit) = raw.strip_prefix('\'') {
        return CellInput::Value(EvaluatedCellValue::Text(lit.to_string()));
    }
    let trimmed = raw.trim();
    if let Some(err) = FormulaError::from_code(trimmed) {
        return CellInput::Value(EvaluatedCellValue::Error(err));
    }
    if trimmed.eq_ignore_ascii_case("TRUE") {
        return CellInput::Value(EvaluatedCellValue::Boolean(true));
    }
    if trimmed.eq_ignore_ascii_case("FALSE") {
        return CellInput::Value(EvaluatedCellValue::Boolean(false));
    }
    if let Some(n) = numeric_cell_value(trimmed) {
        return CellInput::Value(EvaluatedCellValue::Number(n));
    }
    CellInput::Value(EvaluatedCellValue::Text(raw.to_string()))
}

// ---------------------------------------------------------------------------
// EvaluatedWorkbook (ironcalc_base::Model + O(1) snapshot + adhoc scratch eval)
// ---------------------------------------------------------------------------

fn map_ic_error(e: &IcError) -> FormulaError {
    match e {
        IcError::DIV => FormulaError::DivByZero,
        IcError::VALUE | IcError::NULL | IcError::ERROR => FormulaError::Value,
        IcError::REF => FormulaError::Ref,
        IcError::NAME | IcError::NIMPL => FormulaError::Name,
        IcError::NA => FormulaError::Na,
        IcError::NUM => FormulaError::Num,
        IcError::SPILL => FormulaError::Spill,
        IcError::CALC => FormulaError::Calc,
        IcError::CIRC => FormulaError::Cycle,
    }
}

fn ic_cell_to_evaluated(model: &Model<'static>, cell: &IcCell) -> EvaluatedCellValue {
    match cell {
        IcCell::EmptyCell { .. } => EvaluatedCellValue::Empty,
        IcCell::BooleanCell { v, .. } => EvaluatedCellValue::Boolean(*v),
        IcCell::NumberCell { v, .. } => {
            if v.is_finite() {
                EvaluatedCellValue::Number(if *v == 0.0 { 0.0 } else { *v })
            } else {
                EvaluatedCellValue::Error(FormulaError::Num)
            }
        }
        IcCell::ErrorCell { ei, .. } => EvaluatedCellValue::Error(map_ic_error(ei)),
        IcCell::SharedString { si, .. } => {
            let text = model
                .workbook
                .shared_strings
                .get(*si as usize)
                .cloned()
                .unwrap_or_default();
            EvaluatedCellValue::Text(text)
        }
        IcCell::CellFormula { v, .. } | IcCell::ArrayFormula { v, .. } => match v {
            IcFormulaValue::Unevaluated => EvaluatedCellValue::Empty,
            IcFormulaValue::Boolean(b) => EvaluatedCellValue::Boolean(*b),
            IcFormulaValue::Number(n) => {
                if n.is_finite() {
                    EvaluatedCellValue::Number(if *n == 0.0 { 0.0 } else { *n })
                } else {
                    EvaluatedCellValue::Error(FormulaError::Num)
                }
            }
            IcFormulaValue::Text(s) => EvaluatedCellValue::Text(s.clone()),
            IcFormulaValue::Error { ei, .. } => EvaluatedCellValue::Error(map_ic_error(ei)),
        },
        IcCell::SpillCell { v, .. } => match v {
            IcSpillValue::Boolean(b) => EvaluatedCellValue::Boolean(*b),
            IcSpillValue::Number(n) => {
                if n.is_finite() {
                    EvaluatedCellValue::Number(if *n == 0.0 { 0.0 } else { *n })
                } else {
                    EvaluatedCellValue::Error(FormulaError::Num)
                }
            }
            IcSpillValue::Text(s) => EvaluatedCellValue::Text(s.clone()),
            IcSpillValue::Error(ei) => EvaluatedCellValue::Error(map_ic_error(ei)),
        },
    }
}

fn read_ic_cell(
    model: &Model<'static>,
    sheet_idx: usize,
    row1: i32,
    col1: i32,
) -> EvaluatedCellValue {
    let Some(ws) = model.workbook.worksheets.get(sheet_idx) else {
        return EvaluatedCellValue::Empty;
    };
    let Some(cell) = ws.cell(row1, col1) else {
        return EvaluatedCellValue::Empty;
    };
    ic_cell_to_evaluated(model, cell.as_ref())
}

fn clear_ic_cell(model: &mut Model<'static>, sheet_idx: u32, row1: i32, col1: i32) {
    if let Some(ws) = model.workbook.worksheets.get_mut(sheet_idx as usize) {
        let _ = ws.cell_clear_contents(row1, col1);
    }
}

fn write_value_to_ic_model(
    model: &mut Model<'static>,
    sheet_idx: u32,
    row1: i32,
    col1: i32,
    val: &EvaluatedCellValue,
) {
    match val {
        EvaluatedCellValue::Empty => {
            clear_ic_cell(model, sheet_idx, row1, col1);
        }
        EvaluatedCellValue::Number(n) => {
            if n.is_finite() {
                let _ = model.update_cell_with_number(sheet_idx, row1, col1, *n);
            } else {
                let _ = model.set_user_input(sheet_idx, row1, col1, "#NUM!".to_string());
            }
        }
        EvaluatedCellValue::Text(s) => {
            let _ = model.update_cell_with_text(sheet_idx, row1, col1, s);
        }
        EvaluatedCellValue::Boolean(b) => {
            let _ = model.update_cell_with_bool(sheet_idx, row1, col1, *b);
        }
        EvaluatedCellValue::Error(e) => {
            let _ = model.set_user_input(sheet_idx, row1, col1, e.code().to_string());
        }
    }
}

pub(crate) struct EvaluatedWorkbook {
    model: Mutex<Model<'static>>,
    date_1904: bool,
    sheet_names: Vec<String>,
    values: Vec<HashMap<(u32, u16), EvaluatedCellValue>>,
    pub(crate) spills: Vec<SpillArea>,
    pub(crate) spill_rects: super::formula_ext::SpillRectMap,
}

impl EvaluatedWorkbook {
    pub(crate) fn sheet_index(&self, name: &str) -> Option<usize> {
        self.sheet_names
            .iter()
            .position(|s| WorkbookEngine::is_same_sheet_identity(s, name))
    }

    pub(crate) fn get_value(&self, sheet_idx: usize, row1: u32, col1: u16) -> EvaluatedCellValue {
        self.values
            .get(sheet_idx)
            .and_then(|m| m.get(&(row1, col1)))
            .cloned()
            .unwrap_or(EvaluatedCellValue::Empty)
    }

    pub(crate) fn set_override(
        &mut self,
        sheet_idx: usize,
        row1: u32,
        col1: u16,
        val: EvaluatedCellValue,
    ) {
        if let Some(m) = self.values.get_mut(sheet_idx) {
            if matches!(val, EvaluatedCellValue::Empty) {
                m.remove(&(row1, col1));
            } else {
                m.insert((row1, col1), val.clone());
            }
        }
        if let Ok(mut model) = self.model.lock() {
            write_value_to_ic_model(
                &mut model,
                sheet_idx as u32,
                row1 as i32,
                i32::from(col1),
                &val,
            );
        }
    }

    /// Evaluates an ad-hoc formula string inside `sheet_idx` using a scratch cell and returns its
    /// scalar result without mutating real sheet cells.
    pub(crate) fn eval_adhoc_formula_scalar(
        &self,
        sheet_idx: usize,
        formula: &str,
    ) -> EvaluatedCellValue {
        let mut model = self.model.lock().unwrap_or_else(PoisonError::into_inner);
        if sheet_idx >= model.workbook.worksheets.len() {
            return EvaluatedCellValue::Error(FormulaError::Ref);
        }
        let s_u32 = sheet_idx as u32;
        const SCRATCH_ROW: i32 = 1_048_575;
        const SCRATCH_COL: i32 = 16_383;
        let res = match model.update_cell_with_formula(
            s_u32,
            SCRATCH_ROW,
            SCRATCH_COL,
            formula.to_string(),
        ) {
            Ok(()) => {
                model.evaluate();
                read_ic_cell(&model, sheet_idx, SCRATCH_ROW, SCRATCH_COL)
            }
            Err(_) => EvaluatedCellValue::Error(FormulaError::Value),
        };
        clear_ic_cell(&mut model, s_u32, SCRATCH_ROW, SCRATCH_COL);
        res
    }

    /// Evaluates an ad-hoc formula string inside `sheet_idx` and returns either a scalar or full
    /// spilled 2D matrix.
    pub(crate) fn eval_adhoc_formula_matrix(
        &self,
        sheet_idx: usize,
        formula: &str,
    ) -> Vec<Vec<EvaluatedCellValue>> {
        let mut model = self.model.lock().unwrap_or_else(PoisonError::into_inner);
        if sheet_idx >= model.workbook.worksheets.len() {
            return vec![vec![EvaluatedCellValue::Error(FormulaError::Ref)]];
        }
        let s_u32 = sheet_idx as u32;
        // Leave enough bottom-right margin for moderate spill previews without colliding with user data.
        const SCRATCH_ROW: i32 = 1_040_000;
        const SCRATCH_COL: i32 = 16_000;
        let out = match model.update_cell_with_formula(
            s_u32,
            SCRATCH_ROW,
            SCRATCH_COL,
            formula.to_string(),
        ) {
            Ok(()) => {
                model.evaluate();
                let dims = model
                    .workbook
                    .worksheets
                    .get(sheet_idx)
                    .and_then(|ws| ws.cell(SCRATCH_ROW, SCRATCH_COL))
                    .and_then(|c| match c.as_ref() {
                        IcCell::ArrayFormula { r: (w, h), .. } if *w > 0 && *h > 0 => {
                            Some((*h as usize, *w as usize))
                        }
                        _ => None,
                    });
                if let Some((rows, cols)) = dims {
                    let max_r = rows.min(128);
                    let max_c = cols.min(128);
                    let mut mat = Vec::with_capacity(max_r);
                    for dr in 0..max_r {
                        let mut row = Vec::with_capacity(max_c);
                        for dc in 0..max_c {
                            row.push(read_ic_cell(
                                &model,
                                sheet_idx,
                                SCRATCH_ROW + dr as i32,
                                SCRATCH_COL + dc as i32,
                            ));
                        }
                        mat.push(row);
                    }
                    // Clear any spill cells
                    for dr in 0..rows {
                        for dc in 0..cols {
                            clear_ic_cell(
                                &mut model,
                                s_u32,
                                SCRATCH_ROW + dr as i32,
                                SCRATCH_COL + dc as i32,
                            );
                        }
                    }
                    mat
                } else {
                    vec![vec![read_ic_cell(
                        &model,
                        sheet_idx,
                        SCRATCH_ROW,
                        SCRATCH_COL,
                    )]]
                }
            }
            Err(_) => vec![vec![EvaluatedCellValue::Error(FormulaError::Value)]],
        };
        clear_ic_cell(&mut model, s_u32, SCRATCH_ROW, SCRATCH_COL);
        out
    }
}

// ---------------------------------------------------------------------------
// SheetEngine
// ---------------------------------------------------------------------------

/// Single worksheet container backed by `WorkbookEngine` (`ironcalc_base`).
#[derive(Debug, Clone, Default)]
pub struct SheetEngine {
    pub name: String,
    pub(crate) sheet_id: u16,
    pub(crate) cells: CellMap<String>,
    pub(crate) explicit_kinds: CellMap<CellValueKind>,
    pub(crate) phonetics: CellMap<Box<str>>,
    pub(crate) merges: Vec<CellBox>,
    pub(crate) table_boxes: Vec<CellBox>,
    pub(crate) hidden_rows: Vec<(u32, u32)>,
    pub(crate) filtered_rows: Vec<(u32, u32)>,
    pub(crate) lock: Option<Arc<SheetLock>>,
    pub(crate) cell_meta: Option<Arc<SheetCellMeta>>,
}

impl SheetEngine {
    pub const MAX_RECURSION_DEPTH: usize = 1024;
    pub const MAX_CELL_TEXT_CHARS: usize = MAX_CELL_TEXT_CHARS;
    pub const MAX_EVAL_STEPS: usize = MAX_EVAL_STEPS;

    pub fn new(name: impl Into<String>) -> Self {
        let raw = name.into();
        let name_str = if raw.trim().is_empty() {
            "Sheet1".to_string()
        } else {
            raw
        };
        let sheet_id = compute_sheet_id(&name_str);
        Self {
            name: name_str,
            sheet_id,
            ..Self::default()
        }
    }

    pub fn supported_function_names() -> &'static [&'static str] {
        super::supported_function_names()
    }

    pub fn set_name(&mut self, name: impl Into<String>) {
        let raw = name.into();
        self.name = if raw.trim().is_empty() {
            "Sheet1".to_string()
        } else {
            raw
        };
        self.sheet_id = compute_sheet_id(&self.name);
    }

    #[inline]
    pub fn raw_cells(&self) -> &CellMap<String> {
        &self.cells
    }

    pub fn set_cell(
        &mut self,
        a1: &str,
        raw_value: impl Into<String>,
    ) -> Result<(), ConsorsOfficeError> {
        let coord = PackedCellCoordinate::parse_a1(a1)?;
        self.set_cell_coord(coord, raw_value);
        Ok(())
    }

    pub fn set_cell_coord(&mut self, coord: PackedCellCoordinate, raw_value: impl Into<String>) {
        self.set_cell_typed_coord(coord, raw_value, None);
    }

    pub fn set_cell_typed_coord(
        &mut self,
        coord: PackedCellCoordinate,
        raw_value: impl Into<String>,
        kind: Option<CellValueKind>,
    ) {
        self.set_cell_typed_with_phonetic_coord(coord, raw_value, kind, None);
    }

    pub fn set_cell_typed_with_phonetic_coord(
        &mut self,
        coord: PackedCellCoordinate,
        raw_value: impl Into<String>,
        kind: Option<CellValueKind>,
        phonetic: Option<&str>,
    ) {
        let val = raw_value.into();
        if val.is_empty() {
            self.cells.remove(&coord);
            self.explicit_kinds.remove(&coord);
            self.phonetics.remove(&coord);
        } else {
            self.cells.insert(coord, val);
            match kind {
                Some(k) => {
                    self.explicit_kinds.insert(coord, k);
                }
                None => {
                    self.explicit_kinds.remove(&coord);
                }
            }
            match phonetic.filter(|p| !p.is_empty()) {
                Some(p) => {
                    self.phonetics.insert(coord, Box::from(p));
                }
                None => {
                    self.phonetics.remove(&coord);
                }
            }
        }
    }

    pub fn get_raw_cell(&self, a1: &str) -> Option<&str> {
        let coord = PackedCellCoordinate::parse_a1(a1).ok()?;
        self.cells.get(&coord).map(String::as_str)
    }

    pub fn set_spill_merges(&mut self, merges: Vec<CellBox>) {
        self.merges = merges;
    }

    pub fn set_spill_tables(&mut self, tables: Vec<CellBox>) {
        self.table_boxes = tables;
    }

    pub fn set_hidden_rows(&mut self, hidden: Vec<(u32, u32)>, filtered: Vec<(u32, u32)>) {
        self.hidden_rows = hidden;
        self.filtered_rows = filtered;
    }

    pub fn set_spill_lock(&mut self, lock: Option<SheetLock>) {
        self.lock = lock.map(Arc::new);
    }

    pub fn set_cell_meta(&mut self, meta: Option<SheetCellMeta>) {
        self.cell_meta = meta.map(Arc::new);
    }

    pub fn cell_meta(&self) -> Option<&SheetCellMeta> {
        self.cell_meta.as_deref()
    }

    fn to_standalone_workbook(&self) -> WorkbookEngine {
        let mut wb = WorkbookEngine::new();
        wb.sheets.push(self.clone());
        wb
    }

    pub fn evaluate_cell(&self, a1: &str) -> EvaluatedCellValue {
        self.to_standalone_workbook().evaluate_cell(&self.name, a1)
    }

    pub fn evaluate_formula_str(&self, formula: &str) -> EvaluatedCellValue {
        self.to_standalone_workbook()
            .evaluate_formula_on_sheet(&self.name, formula)
    }

    pub fn explicit_cell_kind(&self, coord: PackedCellCoordinate) -> Option<CellValueKind> {
        self.explicit_kinds.get(&coord).copied()
    }

    pub fn recalculate_all(&self) -> HashMap<PackedCellCoordinate, EvaluatedCellValue> {
        let wb = self.to_standalone_workbook();
        wb.recalculate_sheet_values(&self.name)
    }

    pub fn recalculate_all_within(
        &self,
        limit: Option<Duration>,
    ) -> (HashMap<PackedCellCoordinate, EvaluatedCellValue>, bool) {
        if limit.is_some_and(|d| d.is_zero()) {
            let has_formula = self.cells.values().any(|r| r.starts_with('='));
            if has_formula {
                return (HashMap::new(), true);
            }
        }
        let start = Instant::now();
        let vals = self.recalculate_all();
        let timed_out = limit.is_some_and(|d| start.elapsed() > d);
        (vals, timed_out)
    }

    pub fn compute_pivot(
        &self,
        range: &CellRange,
        has_header: bool,
        row_col: usize,
        value_col: usize,
        agg: PivotAggregation,
    ) -> PivotTableSummary {
        let wb = self.to_standalone_workbook();
        let spec = PivotSpec {
            range: *range,
            header: has_header,
            row: row_col,
            col: None,
            value: value_col,
            agg,
        };
        compute_simple_pivot(&wb, &self.name, &spec, Duration::from_secs(5)).unwrap_or_default()
    }

    pub fn sort_rows(
        &mut self,
        start_row: u32,
        end_row: u32,
        keys: &[super::SortKey],
        case_sensitive: bool,
    ) -> Result<(), ConsorsOfficeError> {
        if start_row > end_row {
            return Err(ConsorsOfficeError::InvalidArgument(
                "정렬 시작 행이 끝 행보다 클 수 없습니다.".to_string(),
            ));
        }
        if keys.is_empty() || keys.len() > super::MAX_SORT_KEYS {
            return Err(ConsorsOfficeError::InvalidArgument(
                "정렬 기준은 1개 이상 64개 이하여야 합니다.".to_string(),
            ));
        }
        if end_row >= PackedCellCoordinate::MAX_ROWS
            || keys.iter().any(|k| k.col >= PackedCellCoordinate::MAX_COLS)
        {
            return Err(ConsorsOfficeError::InvalidArgument(
                "정렬 행 또는 열 인덱스가 허용 범위를 초과했습니다.".to_string(),
            ));
        }
        let in_range: Vec<PackedCellCoordinate> = self
            .cells
            .keys()
            .copied()
            .filter(|c| (start_row..=end_row).contains(&c.row()))
            .collect();
        if in_range.is_empty() {
            return Ok(());
        }
        let effective_end_row = in_range.iter().map(|c| c.row()).max().unwrap_or(start_row);
        let rows = (effective_end_row - start_row + 1) as usize;
        let wb = self.to_standalone_workbook();
        let mut columns = Vec::with_capacity(keys.len());
        for key in keys {
            let mut column = super::SortColumn::new(key.ascending, case_sensitive, rows);
            for r in start_row..=effective_end_row {
                let coord = PackedCellCoordinate::new(r, key.col)?;
                if self.cells.contains_key(&coord) {
                    match wb.eval_cell_coord(&self.name, r, key.col) {
                        EvaluatedCellValue::Empty => column.push_empty(),
                        EvaluatedCellValue::Number(n) => column.push_number(n),
                        EvaluatedCellValue::Text(t) => column.push_text(&t),
                        other => column.push_text(&other.to_display_string()),
                    }
                } else {
                    column.push_empty();
                }
            }
            columns.push(column);
        }
        let order = super::sort_order(&columns);
        let mut target_of = vec![0u32; rows];
        for (dst_idx, &src_offset) in order.iter().enumerate() {
            if let Some(slot) = target_of.get_mut(src_offset as usize) {
                *slot = start_row + dst_idx as u32;
            }
        }
        let mut moved = Vec::with_capacity(in_range.len());
        for coord in &in_range {
            let kind = self.explicit_kinds.remove(coord);
            let phonetic = self.phonetics.remove(coord);
            if let Some(raw) = self.cells.remove(coord) {
                moved.push((coord.row(), coord.col(), raw, kind, phonetic));
            }
        }
        for (orig_row, col, raw, kind, phonetic) in moved {
            let new_row = target_of[(orig_row - start_row) as usize];
            let next_raw = if raw.trim_start().starts_with('=') {
                super::sorted_formula(
                    &raw,
                    &self.name,
                    start_row,
                    effective_end_row,
                    orig_row,
                    new_row,
                )
            } else {
                raw
            };
            let dst = PackedCellCoordinate::new(new_row, col)?;
            self.cells.insert(dst, next_raw);
            if let Some(k) = kind {
                self.explicit_kinds.insert(dst, k);
            }
            if let Some(p) = phonetic {
                self.phonetics.insert(dst, p);
            }
        }
        Ok(())
    }

    pub fn heap_bytes_estimate(&self) -> usize {
        let raw: usize = self.cells.values().map(String::len).sum();
        let meta = self.cell_meta.as_ref().map_or(0, |m| m.heap_bytes());
        raw + self.cells.len() * 32 + meta
    }
}

// ---------------------------------------------------------------------------
// WorkbookEngine
// ---------------------------------------------------------------------------

/// Multi-sheet workbook calculation engine powered by `ironcalc_base::Model`.
pub struct WorkbookEngine {
    pub(crate) sheets: Vec<SheetEngine>,
    pub(crate) names: Vec<DefinedName>,
    pub(crate) tables: HashMap<String, Vec<SheetTable>>,
    pub(crate) pivot_tables: Arc<Vec<(String, PivotTableDef)>>,
    pub(crate) meta: WorkbookMeta,
    pub(crate) date_1904: Option<bool>,
    cache: Mutex<Option<EvaluatedWorkbook>>,
}

impl std::fmt::Debug for WorkbookEngine {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("WorkbookEngine")
            .field("sheets", &self.sheets.len())
            .field("names", &self.names.len())
            .field("date_1904", &self.date_1904)
            .finish()
    }
}

impl Default for WorkbookEngine {
    fn default() -> Self {
        Self::new()
    }
}

impl Clone for WorkbookEngine {
    fn clone(&self) -> Self {
        Self {
            sheets: self.sheets.clone(),
            names: self.names.clone(),
            tables: self.tables.clone(),
            pivot_tables: Arc::clone(&self.pivot_tables),
            meta: self.meta.clone(),
            date_1904: self.date_1904,
            cache: Mutex::new(None),
        }
    }
}

impl WorkbookEngine {
    pub fn new() -> Self {
        Self {
            sheets: Vec::new(),
            names: Vec::new(),
            tables: HashMap::new(),
            pivot_tables: Arc::default(),
            meta: WorkbookMeta::default(),
            date_1904: None,
            cache: Mutex::new(None),
        }
    }

    #[inline]
    pub fn is_same_sheet_identity(a: &str, b: &str) -> bool {
        if a.is_ascii() && b.is_ascii() {
            a.eq_ignore_ascii_case(b)
        } else {
            a.to_lowercase() == b.to_lowercase()
        }
    }

    pub fn unquote_formula_sheet_token(raw: &str) -> Option<String> {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            return None;
        }
        Some(unquote_sheet_name(trimmed))
    }

    pub(crate) fn invalidate_cache(&self) {
        if let Ok(mut guard) = self.cache.lock() {
            *guard = None;
        }
    }

    fn effective_date_1904(&self) -> bool {
        self.date_1904.unwrap_or_else(in_date_1904)
    }

    fn lower_structured_refs(
        &self,
        sheet_idx: usize,
        row0: u32,
        col0: u32,
        raw_formula: &str,
    ) -> String {
        let Some(body) = raw_formula.strip_prefix('=') else {
            return raw_formula.to_string();
        };
        if !crate::structured_ref::may_hold_structured_ref(body) {
            return raw_formula.to_string();
        }
        let Some(sheet_name) = self.sheets.get(sheet_idx).map(|s| s.name.as_str()) else {
            return raw_formula.to_string();
        };
        let sheet_key = sheet_name.to_lowercase();
        let own = self.tables.get(&sheet_key).and_then(|tbls| {
            tbls.iter()
                .find(|t| {
                    row0 >= t.range.row0
                        && row0 <= t.range.row1
                        && col0 >= t.range.col0
                        && col0 <= t.range.col1
                })
                .map(|t| (sheet_name, t))
        });
        let find = |name: &str| -> Option<(&str, &SheetTable)> {
            for (k, tbls) in &self.tables {
                if let Some(t) = tbls
                    .iter()
                    .find(|t| crate::structured_ref::same_name(&t.name, name))
                {
                    let real_sheet = self
                        .sheets
                        .iter()
                        .find(|s| s.name.eq_ignore_ascii_case(k))
                        .map_or(k.as_str(), |s| s.name.as_str());
                    return Some((real_sheet, t));
                }
            }
            None
        };
        let lookup = crate::structured_ref::TableLookup { find: &find, own };
        match crate::structured_ref::to_range_refs(body, sheet_name, row0, &lookup) {
            Some(rewritten) => format!("={rewritten}"),
            None => raw_formula.to_string(),
        }
    }

    #[allow(
        clippy::type_complexity,
        reason = "internal helper returning initialized model and per-sheet evaluated value maps"
    )]
    fn build_base_ironcalc_model(
        &self,
    ) -> (Model<'static>, Vec<HashMap<(u32, u16), EvaluatedCellValue>>) {
        let mut model = Model::new_empty("workbook", "en", "UTC", "en")
            .expect("ironcalc_base built-in English model initialization must succeed");
        let sheet_count = self.sheets.len().max(1);
        if let Some(first) = self.sheets.first() {
            if first.name != "Sheet1" {
                let _ = model.rename_sheet_by_index(0, &first.name);
            }
            for sh in &self.sheets[1..] {
                let _ = model.add_sheet(&sh.name);
            }
        }
        if self.effective_date_1904() {
            model.set_date_system(IcDateSystem::Excel1904);
        }

        // Hidden / filtered rows
        for (s_idx, sh) in self.sheets.iter().enumerate() {
            let s_u32 = s_idx as u32;
            for &(r0, r1) in &sh.hidden_rows {
                let cap = r1.min(r0.saturating_add(100_000));
                for r in r0..=cap {
                    let _ = model.set_row_hidden(s_u32, (r + 1) as i32, true);
                }
            }
            for (run_idx, &(r0, r1)) in sh.filtered_rows.iter().enumerate() {
                let cap = r1.min(r0.saturating_add(100_000));
                for r in r0..=cap {
                    let _ = model.set_row_hidden(s_u32, (r + 1) as i32, true);
                }
                let marker_name = format!("__co_flt_{s_idx}_{run_idx}");
                let marker = IcTable {
                    name: marker_name.clone(),
                    display_name: marker_name.clone(),
                    sheet_name: sh.name.clone(),
                    reference: format!("A{}:XFD{}", r0 + 1, cap + 1),
                    totals_row_count: 0,
                    header_row_count: 0,
                    header_row_dxf_id: None,
                    data_dxf_id: None,
                    totals_row_dxf_id: None,
                    columns: Vec::new(),
                    style_info: IcTableStyleInfo {
                        name: None,
                        show_first_column: false,
                        show_last_column: false,
                        show_row_stripes: false,
                        show_column_stripes: false,
                    },
                    has_filters: true,
                };
                model.workbook.tables.insert(marker_name, marker);
            }
        }

        // Tables (for structured references)
        for (sheet_key, tbls) in &self.tables {
            let sheet_name = self
                .sheets
                .iter()
                .find(|s| s.name.eq_ignore_ascii_case(sheet_key))
                .map_or(sheet_key.as_str(), |s| s.name.as_str());
            for tbl in tbls {
                let columns: Vec<IcTableColumn> = tbl
                    .columns
                    .iter()
                    .enumerate()
                    .map(|(i, col_name)| IcTableColumn {
                        id: (i + 1) as u32,
                        name: col_name.clone(),
                        ..IcTableColumn::default()
                    })
                    .collect();
                let ic_table = IcTable {
                    name: tbl.name.clone(),
                    display_name: tbl.name.clone(),
                    sheet_name: sheet_name.to_string(),
                    reference: tbl.range.to_a1(),
                    totals_row_count: u32::from(tbl.totals),
                    header_row_count: u32::from(tbl.header),
                    header_row_dxf_id: None,
                    data_dxf_id: None,
                    totals_row_dxf_id: None,
                    columns,
                    style_info: IcTableStyleInfo {
                        name: None,
                        show_first_column: false,
                        show_last_column: false,
                        show_row_stripes: false,
                        show_column_stripes: false,
                    },
                    has_filters: false,
                };
                model.workbook.tables.insert(tbl.name.clone(), ic_table);
            }
        }

        // Defined names (workbook- and sheet-scoped)
        for def in &self.names {
            let refers = def.refers_to.trim();
            if refers.is_empty() {
                continue;
            }
            let scope = def
                .scope
                .as_deref()
                .and_then(|sc| self.sheet_index(sc).map(|i| i as u32));
            let formula = if refers.starts_with('=') {
                refers.to_string()
            } else {
                format!("={refers}")
            };
            let _ = model.new_defined_name(DefinedNameEntry {
                name: def.name.clone(),
                scope,
                formula,
                hidden: def.hidden,
                comment: def.comment.clone(),
            });
        }

        // Populate scalar cells
        let mut values: Vec<HashMap<(u32, u16), EvaluatedCellValue>> =
            vec![HashMap::new(); sheet_count];
        for (s_idx, sh) in self.sheets.iter().enumerate() {
            let s_u32 = s_idx as u32;
            for (&coord, raw) in &sh.cells {
                let Ok(addr) = coord.to_cell_addr() else {
                    continue;
                };
                let kind = sh.explicit_kinds.get(&coord).copied();
                match raw_to_cell_input(raw, kind) {
                    CellInput::Value(val) => {
                        write_value_to_ic_model(
                            &mut model,
                            s_u32,
                            addr.row as i32,
                            i32::from(addr.col),
                            &val,
                        );
                        values[s_idx].insert((addr.row, addr.col), val);
                    }
                    CellInput::Formula | CellInput::Clear => {}
                }
            }
        }

        (model, values)
    }

    /// Cooperatively evaluates formula cells under a shared `limit` deadline, delegating standard
    /// spreadsheet calculation to `ironcalc_base::Model` and layering ConsorsOffice extensions.
    ///
    /// Returns `(eval_wb, timed_out, unreached_formula_coords, circular, spills, spill_rects)`.
    #[allow(
        clippy::type_complexity,
        reason = "internal cooperative evaluation result"
    )]
    pub(crate) fn evaluate_cooperative_within(
        &self,
        limit: Duration,
    ) -> (
        EvaluatedWorkbook,
        bool,
        HashSet<(usize, PackedCellCoordinate)>,
        bool,
        Vec<SpillArea>,
        super::formula_ext::SpillRectMap,
    ) {
        let start = Instant::now();
        let deadline = start.checked_add(limit).unwrap_or(start);
        let sheet_names: Vec<String> = self.sheets.iter().map(|s| s.name.clone()).collect();
        let date_1904 = self.effective_date_1904();

        let mut formula_nodes: Vec<(usize, SheetId, PackedCellCoordinate, CellAddr, String)> =
            Vec::new();
        for (s_idx, sh) in self.sheets.iter().enumerate() {
            let sid = SheetId(s_idx as u16);
            for (&coord, raw) in &sh.cells {
                let kind = sh.explicit_kinds.get(&coord).copied();
                let is_formula = matches!(kind, Some(CellValueKind::Formula))
                    || (kind.is_none() && raw.starts_with('='));
                if is_formula {
                    if let Ok(addr) = coord.to_cell_addr() {
                        let normalized = super::normalize_open_formula_references(raw);
                        formula_nodes.push((s_idx, sid, coord, addr, normalized));
                    }
                }
            }
        }
        formula_nodes.sort_by_key(|&(s_idx, _, coord, _, _)| (s_idx, coord.row(), coord.col()));

        let (mut model, mut values) = self.build_base_ironcalc_model();
        if formula_nodes.is_empty() {
            let eval_wb = EvaluatedWorkbook {
                model: Mutex::new(model),
                date_1904,
                sheet_names,
                values,
                spills: Vec::new(),
                spill_rects: HashMap::new(),
            };
            return (
                eval_wb,
                false,
                HashSet::new(),
                false,
                Vec::new(),
                HashMap::new(),
            );
        }

        if limit.is_zero() || Instant::now() >= deadline {
            let unreached: HashSet<(usize, PackedCellCoordinate)> = formula_nodes
                .iter()
                .map(|&(s_idx, _, coord, _, _)| (s_idx, coord))
                .collect();
            let eval_wb = EvaluatedWorkbook {
                model: Mutex::new(model),
                date_1904,
                sheet_names,
                values,
                spills: Vec::new(),
                spill_rects: HashMap::new(),
            };
            return (eval_wb, true, unreached, false, Vec::new(), HashMap::new());
        }

        // Static-column prefix sum fast path (`=SUM(X$1:X{r})` over strictly static columns).
        let mut min_formula_col: HashMap<SheetId, u16> = HashMap::new();
        for &(_, sid, _, addr, _) in &formula_nodes {
            min_formula_col
                .entry(sid)
                .and_modify(|c| *c = (*c).min(addr.col))
                .or_insert(addr.col);
        }

        let mut fast_col_sums: Vec<(usize, SheetId, PackedCellCoordinate, CellAddr, u16, u32)> =
            Vec::new();
        let mut pass1_formulas: Vec<(usize, SheetId, PackedCellCoordinate, CellAddr, String)> =
            Vec::new();
        let mut pass2_formulas: Vec<(usize, SheetId, PackedCellCoordinate, CellAddr, AstExpr)> =
            Vec::new();
        let mut unreached: HashSet<(usize, PackedCellCoordinate)> = HashSet::new();

        for (idx, &(s_idx, sid, coord, addr, ref raw_f)) in formula_nodes.iter().enumerate() {
            if (idx & 63) == 0 && Instant::now() >= deadline {
                for &(rs, _, rc, _, _) in &formula_nodes[idx..] {
                    unreached.insert((rs, rc));
                }
                let eval_wb = EvaluatedWorkbook {
                    model: Mutex::new(model),
                    date_1904,
                    sheet_names,
                    values,
                    spills: Vec::new(),
                    spill_rects: HashMap::new(),
                };
                return (eval_wb, true, unreached, false, Vec::new(), HashMap::new());
            }
            let lowered_cow = self.lower_structured_refs(s_idx, coord.row(), coord.col(), raw_f);
            let raw_f = lowered_cow.as_str();
            if contains_external_workbook_ref(raw_f) {
                let err = EvaluatedCellValue::Error(FormulaError::Ref);
                write_value_to_ic_model(
                    &mut model,
                    s_idx as u32,
                    addr.row as i32,
                    i32::from(addr.col),
                    &err,
                );
                values[s_idx].insert((addr.row, addr.col), err);
                continue;
            }
            if let Ok(ast) = parse_formula(raw_f) {
                if let Some((target_col, r2)) = match_static_col_prefix_sum(&ast) {
                    let static_col = min_formula_col
                        .get(&sid)
                        .is_none_or(|&min_c| target_col < min_c);
                    if static_col {
                        fast_col_sums.push((s_idx, sid, coord, addr, target_col, r2));
                        continue;
                    }
                }
                if super::formula_ext::expr_needs_post_pass(&ast) {
                    pass2_formulas.push((s_idx, sid, coord, addr, ast));
                    continue;
                }
                if super::formula_ext::expr_needs_ext_rewrite(&ast) {
                    let rw = super::formula_ext::rewrite_static_ext_expr(self, &ast);
                    pass1_formulas.push((s_idx, sid, coord, addr, stringify_formula_a1(&rw)));
                    continue;
                }
            }
            pass1_formulas.push((s_idx, sid, coord, addr, raw_f.to_string()));
        }

        // Evaluate static-column prefix sums in O(max_row + F)
        if !fast_col_sums.is_empty() {
            let mut prefix_cache: HashMap<(usize, u16), StaticColPrefixSum> = HashMap::new();
            for &(s_idx, _, _, addr, target_col, r2) in &fast_col_sums {
                let table = prefix_cache
                    .entry((s_idx, target_col))
                    .or_insert_with(|| StaticColPrefixSum::build(values.get(s_idx), target_col));
                let val = table.sum_through(r2);
                write_value_to_ic_model(
                    &mut model,
                    s_idx as u32,
                    addr.row as i32,
                    i32::from(addr.col),
                    &val,
                );
                values[s_idx].insert((addr.row, addr.col), val);
            }
        }

        // Load Pass 1 formulas into ironcalc_base::Model and evaluate
        for &(s_idx, _, _, addr, ref f) in &pass1_formulas {
            let _ = model.update_cell_with_formula(
                s_idx as u32,
                addr.row as i32,
                i32::from(addr.col),
                f.clone(),
            );
        }
        if !pass1_formulas.is_empty() {
            model.evaluate();
        }

        // Detect circular cells and run Gauss-Seidel iteration when `in_iteration()` is enabled
        let mut circular = false;
        let mut cyclic_cells: Vec<(usize, CellAddr, String)> = Vec::new();
        for &(s_idx, _, _, addr, ref f) in &pass1_formulas {
            let val = read_ic_cell(&model, s_idx, addr.row as i32, i32::from(addr.col));
            if matches!(val, EvaluatedCellValue::Error(FormulaError::Cycle)) {
                cyclic_cells.push((s_idx, addr, f.clone()));
            }
        }
        if !cyclic_cells.is_empty() {
            if let Some((max_iter, max_delta)) = super::types::iteration_params() {
                // Gauss-Seidel iterative convergence for circular cells
                let mut prev_nums: Vec<f64> = vec![0.0; cyclic_cells.len()];
                for &(s_idx, addr, _) in &cyclic_cells {
                    let _ = model.update_cell_with_number(
                        s_idx as u32,
                        addr.row as i32,
                        i32::from(addr.col),
                        0.0,
                    );
                }
                for _ in 0..max_iter.max(1) {
                    if Instant::now() >= deadline {
                        break;
                    }
                    let mut max_diff = 0.0f64;
                    for (ci, &(s_idx, addr, ref f)) in cyclic_cells.iter().enumerate() {
                        let _ = model.update_cell_with_formula(
                            s_idx as u32,
                            addr.row as i32,
                            i32::from(addr.col),
                            f.clone(),
                        );
                        model.evaluate();
                        let val = read_ic_cell(&model, s_idx, addr.row as i32, i32::from(addr.col));
                        let next_n = val.as_number().unwrap_or(0.0);
                        let diff = (next_n - prev_nums[ci]).abs();
                        if diff.is_finite() {
                            max_diff = max_diff.max(diff);
                        }
                        prev_nums[ci] = next_n;
                        write_value_to_ic_model(
                            &mut model,
                            s_idx as u32,
                            addr.row as i32,
                            i32::from(addr.col),
                            &val,
                        );
                        values[s_idx].insert((addr.row, addr.col), val);
                    }
                    if max_diff <= max_delta {
                        break;
                    }
                }
                // Re-evaluate non-cyclic formulas once so downstream cells observe converged values
                model.evaluate();
            } else {
                circular = true;
            }
        }

        // Snapshot Pass 1 evaluated cells and collect dynamic array spills from ironcalc_base
        let mut spills: Vec<SpillArea> = Vec::new();
        let mut spill_rects: super::formula_ext::SpillRectMap = HashMap::new();
        for (s_idx, sh) in self.sheets.iter().enumerate() {
            let sid = SheetId(s_idx as u16);
            let mut array_anchors: Vec<(u32, u16, usize, usize)> = Vec::new();
            if let Some(ws) = model.workbook.worksheets.get(s_idx) {
                for (r1, c1, cell) in ws.sheet_data.cells() {
                    if r1 < 1 || c1 < 1 || c1 > i32::from(u16::MAX) {
                        continue;
                    }
                    let val = ic_cell_to_evaluated(&model, cell.as_ref());
                    if !matches!(val, EvaluatedCellValue::Empty) {
                        values[s_idx].insert((r1 as u32, c1 as u16), val);
                    }
                    if let IcCell::ArrayFormula { r: (w, h), .. } = cell.as_ref() {
                        if *w > 0 && *h > 0 && (*w > 1 || *h > 1) {
                            array_anchors.push((r1 as u32, c1 as u16, *h as usize, *w as usize));
                        }
                    }
                }
            }
            array_anchors.sort_unstable();
            for (r1, c1, rows, cols) in array_anchors {
                let Ok(anchor) = PackedCellCoordinate::new(r1 - 1, u32::from(c1 - 1)) else {
                    continue;
                };
                let r0 = anchor.row();
                let c0 = anchor.col();
                let r_end = r0.saturating_add((rows - 1) as u32);
                let c_end = c0.saturating_add((cols - 1) as u32);
                let overlaps = |b: &CellBox| {
                    b.row0 <= r_end && b.row1 >= r0 && b.col0 <= c_end && b.col1 >= c0
                };
                let blocked_by_layout =
                    sh.merges.iter().any(overlaps) || sh.table_boxes.iter().any(overlaps);
                let addr = CellAddr { row: r1, col: c1 };
                if blocked_by_layout {
                    spill_rects.insert((sid, addr), Err(CalcError::Spill));
                    let spill_err = EvaluatedCellValue::Error(FormulaError::Spill);
                    values[s_idx].insert((r1, c1), spill_err.clone());
                    write_value_to_ic_model(
                        &mut model,
                        s_idx as u32,
                        r1 as i32,
                        i32::from(c1),
                        &spill_err,
                    );
                    // Clear ghost spill cells written by the calculation model
                    for dr in 0..rows {
                        for dc in 0..cols {
                            if dr == 0 && dc == 0 {
                                continue;
                            }
                            let gr = r1 + dr as u32;
                            let gc = c1 + dc as u16;
                            values[s_idx].remove(&(gr, gc));
                            clear_ic_cell(&mut model, s_idx as u32, gr as i32, i32::from(gc));
                        }
                    }
                    spills.push(SpillArea {
                        sheet: sh.name.clone(),
                        anchor,
                        rows,
                        cols,
                        blocked: true,
                        values: Vec::new(),
                        links: Vec::new(),
                    });
                } else {
                    let rect = CellRect {
                        min_row: r1,
                        max_row: r1.saturating_add((rows - 1) as u32),
                        min_col: c1,
                        max_col: c1.saturating_add((cols - 1) as u16),
                    };
                    spill_rects.insert((sid, addr), Ok(rect));
                    let mut eval_vals = Vec::with_capacity(rows * cols);
                    for dr in 0..rows {
                        for dc in 0..cols {
                            let v = values[s_idx]
                                .get(&(r1 + dr as u32, c1 + dc as u16))
                                .cloned()
                                .unwrap_or(EvaluatedCellValue::Empty);
                            eval_vals.push(v);
                        }
                    }
                    spills.push(SpillArea {
                        sheet: sh.name.clone(),
                        anchor,
                        rows,
                        cols,
                        blocked: false,
                        values: eval_vals,
                        links: Vec::new(),
                    });
                }
            }
        }

        let mut eval_wb = EvaluatedWorkbook {
            model: Mutex::new(model),
            date_1904,
            sheet_names,
            values,
            spills,
            spill_rects,
        };

        // Pass 2: Evaluate ConsorsOffice extensions (`GROUPBY`, `PIVOTBY`, `PHONETIC`,
        // `GETPIVOTDATA`, `CELL`, `INFO`, `SpillRef`, `INDIRECT`, `OFFSET`)
        let mut timed_out = false;
        if !pass2_formulas.is_empty() {
            for (pos, &(s_idx, sid, coord, addr, ref ast)) in pass2_formulas.iter().enumerate() {
                if (pos & 31) == 0 && Instant::now() >= deadline {
                    timed_out = true;
                    for &(rs, _, rc, _, _) in &pass2_formulas[pos..] {
                        unreached.insert((rs, rc));
                    }
                    break;
                }
                let sh_name = self.sheets[s_idx].name.clone();
                if let Some(mat_res) = try_eval_groupby_or_pivotby(
                    self,
                    &eval_wb,
                    &eval_wb.spill_rects,
                    sid,
                    addr,
                    ast,
                ) {
                    match mat_res {
                        Ok(mat) => {
                            apply_matrix_spill(
                                self,
                                &mut eval_wb,
                                s_idx,
                                sid,
                                &sh_name,
                                coord,
                                addr,
                                mat,
                            );
                        }
                        Err(e) => {
                            eval_wb.set_override(
                                s_idx,
                                addr.row,
                                addr.col,
                                EvaluatedCellValue::Error(FormulaError::from_calc_error(e)),
                            );
                        }
                    }
                    continue;
                }

                let rewritten = super::formula_ext::rewrite_ext_expr(
                    self,
                    &eval_wb,
                    &eval_wb.spill_rects,
                    sid,
                    addr,
                    ast,
                );
                match rewritten {
                    AstExpr::Number(n) => {
                        eval_wb.set_override(
                            s_idx,
                            addr.row,
                            addr.col,
                            EvaluatedCellValue::Number(n),
                        );
                    }
                    AstExpr::Text(s) => {
                        eval_wb.set_override(
                            s_idx,
                            addr.row,
                            addr.col,
                            EvaluatedCellValue::Text(s),
                        );
                    }
                    AstExpr::Bool(b) => {
                        eval_wb.set_override(
                            s_idx,
                            addr.row,
                            addr.col,
                            EvaluatedCellValue::Boolean(b),
                        );
                    }
                    AstExpr::ErrorLit(e) => {
                        eval_wb.set_override(
                            s_idx,
                            addr.row,
                            addr.col,
                            EvaluatedCellValue::Error(FormulaError::from_calc_error(e)),
                        );
                    }
                    AstExpr::ArrayLit(rows_ast) => {
                        let mat: Vec<Vec<EvaluatedCellValue>> = rows_ast
                            .iter()
                            .map(|r| {
                                r.iter()
                                    .map(|e| {
                                        super::formula_ext::eval_scalar_arg(
                                            self,
                                            &eval_wb,
                                            &eval_wb.spill_rects,
                                            sid,
                                            addr,
                                            e,
                                        )
                                    })
                                    .collect()
                            })
                            .collect();
                        apply_matrix_spill(
                            self,
                            &mut eval_wb,
                            s_idx,
                            sid,
                            &sh_name,
                            coord,
                            addr,
                            mat,
                        );
                    }
                    other => {
                        let f_str = stringify_formula_a1(&other);
                        let mat = eval_wb.eval_adhoc_formula_matrix(s_idx, &f_str);
                        apply_matrix_spill(
                            self,
                            &mut eval_wb,
                            s_idx,
                            sid,
                            &sh_name,
                            coord,
                            addr,
                            mat,
                        );
                    }
                }
            }
        }

        let spills_out = eval_wb.spills.clone();
        let spill_rects_out = eval_wb.spill_rects.clone();
        (
            eval_wb,
            timed_out,
            unreached,
            circular,
            spills_out,
            spill_rects_out,
        )
    }

    fn with_evaluated<R>(&self, f: impl FnOnce(&EvaluatedWorkbook) -> R) -> R {
        let mut guard = self.cache.lock().unwrap_or_else(PoisonError::into_inner);
        let d1904 = self.effective_date_1904();
        let needs_rebuild = guard.as_ref().is_none_or(|e| e.date_1904 != d1904);
        if needs_rebuild {
            let (eval_wb, _, _, _, _, _) =
                self.evaluate_cooperative_within(Duration::from_secs(30));
            *guard = Some(eval_wb);
        }
        f(guard.as_ref().expect("just populated"))
    }

    pub fn sheet_names(&self) -> Vec<&str> {
        self.sheets.iter().map(|s| s.name.as_str()).collect()
    }

    pub fn sheet_index(&self, name: &str) -> Option<usize> {
        self.sheets
            .iter()
            .position(|s| Self::is_same_sheet_identity(&s.name, name))
    }

    pub fn sheet(&self, name: &str) -> Option<&SheetEngine> {
        self.sheet_index(name).map(|i| &self.sheets[i])
    }

    pub fn sheet_mut(&mut self, name: &str) -> Option<&mut SheetEngine> {
        self.invalidate_cache();
        self.sheet_index(name).map(|i| &mut self.sheets[i])
    }

    pub fn add_sheet(&mut self, name: impl Into<String>) -> &mut SheetEngine {
        self.invalidate_cache();
        let name = name.into();
        if let Some(idx) = self.sheet_index(&name) {
            return &mut self.sheets[idx];
        }
        self.sheets.push(SheetEngine::new(name));
        self.sheets.last_mut().expect("just pushed")
    }

    pub fn try_add_sheet(
        &mut self,
        name: impl Into<String>,
    ) -> Result<&mut SheetEngine, ConsorsOfficeError> {
        self.invalidate_cache();
        let name = name.into();
        if let Some(idx) = self.sheet_index(&name) {
            return Ok(&mut self.sheets[idx]);
        }
        if self.sheets.len() >= MAX_WORKBOOK_SHEETS {
            return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                "통합 문서 시트 수가 허용 상한({MAX_WORKBOOK_SHEETS})을 초과했습니다."
            )));
        }
        self.sheets.push(SheetEngine::new(name));
        Ok(self.sheets.last_mut().expect("just pushed"))
    }

    pub(crate) fn pop_sheet(&mut self) -> Option<SheetEngine> {
        self.invalidate_cache();
        self.sheets.pop()
    }

    pub fn set_cell(
        &mut self,
        sheet: &str,
        a1: &str,
        raw: impl Into<String>,
    ) -> Result<(), ConsorsOfficeError> {
        self.invalidate_cache();
        let sh = self.try_add_sheet(sheet.to_string())?;
        sh.set_cell(a1, raw)
    }

    pub fn meta(&self) -> &WorkbookMeta {
        &self.meta
    }

    pub fn set_meta(&mut self, meta: WorkbookMeta) {
        self.invalidate_cache();
        self.meta = meta;
    }

    pub fn set_sheet_cell_meta(
        &mut self,
        sheet: &str,
        meta: Option<SheetCellMeta>,
    ) -> Result<(), ConsorsOfficeError> {
        let Some(sh) = self.sheet_mut(sheet) else {
            return Err(ConsorsOfficeError::InvalidArgument(format!(
                "셀 메타데이터를 설정할 시트를 찾을 수 없습니다: {sheet}"
            )));
        };
        sh.set_cell_meta(meta);
        Ok(())
    }

    pub fn names(&self) -> &[DefinedName] {
        &self.names
    }

    pub fn set_names_lenient(&mut self, defs: &[DefinedName]) -> Vec<(usize, NameIssue)> {
        self.invalidate_cache();
        let sheet_names: Vec<&str> = self.sheets.iter().map(|s| s.name.as_str()).collect();
        let issues = validate_names(defs, &sheet_names);
        let bad: HashSet<usize> = issues.iter().map(|&(i, _)| i).collect();
        self.names = defs
            .iter()
            .enumerate()
            .filter(|(i, _)| !bad.contains(i))
            .map(|(_, d)| d.clone())
            .collect();
        issues
    }

    pub fn sheet_name_at(&self, idx: usize) -> Option<&str> {
        self.sheets.get(idx).map(|s| s.name.as_str())
    }

    pub fn tables_of(&self, sheet: &str) -> &[SheetTable] {
        self.tables
            .get(&sheet.to_lowercase())
            .map(Vec::as_slice)
            .unwrap_or(&[])
    }

    pub fn check_name(
        &self,
        candidate: &DefinedName,
        replace: Option<(&str, Option<&str>)>,
    ) -> Option<NameIssue> {
        let mut list: Vec<DefinedName> = self
            .names
            .iter()
            .filter(|d| {
                replace.is_none_or(|(rep_name, rep_scope)| {
                    !(fold_name(&d.name) == fold_name(rep_name)
                        && d.scope.as_deref().map(fold_name) == rep_scope.map(fold_name))
                })
            })
            .cloned()
            .collect();
        let idx = list.len();
        list.push(candidate.clone());
        let sheet_names: Vec<&str> = self.sheets.iter().map(|s| s.name.as_str()).collect();
        let issue = validate_names(&list, &sheet_names)
            .into_iter()
            .find(|&(i, _)| i == idx)
            .map(|(_, issue)| issue);
        if issue.is_some() {
            return issue;
        }
        if is_reserved_candidate_name(&candidate.name, &sheet_names) {
            return Some(NameIssue::Reserved);
        }
        None
    }

    pub fn check_names(&self, candidates: &[DefinedName]) -> Vec<Option<NameIssue>> {
        let mut list = self.names.clone();
        let base = list.len();
        list.extend(candidates.iter().cloned());
        let sheet_names: Vec<&str> = self.sheets.iter().map(|s| s.name.as_str()).collect();
        let issues = validate_names(&list, &sheet_names);
        let mut out = vec![None; candidates.len()];
        for (i, issue) in issues {
            if i >= base {
                out[i - base] = Some(issue);
            }
        }
        for (k, cand) in candidates.iter().enumerate() {
            if out[k].is_none() && is_reserved_candidate_name(&cand.name, &sheet_names) {
                out[k] = Some(NameIssue::Reserved);
            }
        }
        out
    }

    pub fn name_value_text(&self, def: &DefinedName) -> String {
        let sheet = def
            .scope
            .as_deref()
            .or_else(|| self.sheets.first().map(|s| s.name.as_str()))
            .unwrap_or("Sheet1");
        let trimmed = def.refers_to.trim();
        let formula = if trimmed.starts_with('=') {
            trimmed.to_string()
        } else {
            format!("={trimmed}")
        };
        let normalized = super::normalize_open_formula_references(&formula);
        let Ok(expr) = parse_formula(&normalized) else {
            return "#VALUE!".to_string();
        };
        self.with_evaluated(|eval_wb| {
            let s_idx = eval_wb.sheet_index(sheet).unwrap_or(0);
            let sid = SheetId(s_idx as u16);
            let rewritten = super::formula_ext::rewrite_ext_expr(
                self,
                eval_wb,
                &eval_wb.spill_rects,
                sid,
                CellAddr { row: 1, col: 1 },
                &expr,
            );
            let f_str = stringify_formula_a1(&rewritten);
            let mat = eval_wb.eval_adhoc_formula_matrix(s_idx, &f_str);
            if mat.len() <= 1 && mat.first().is_none_or(|r| r.len() <= 1) {
                return mat
                    .into_iter()
                    .next()
                    .and_then(|r| r.into_iter().next())
                    .unwrap_or(EvaluatedCellValue::Empty)
                    .to_display_string();
            }
            const MAX_PREVIEW_ELEMS: usize = 16;
            let mut s = String::from("{");
            let mut emitted = 0usize;
            let mut truncated = false;
            'outer: for (r_i, row) in mat.iter().enumerate() {
                if r_i > 0 {
                    s.push(';');
                }
                for (c_i, val) in row.iter().enumerate() {
                    if emitted >= MAX_PREVIEW_ELEMS {
                        truncated = true;
                        break 'outer;
                    }
                    if c_i > 0 {
                        s.push(',');
                    }
                    match val {
                        EvaluatedCellValue::Text(t) => {
                            s.push('"');
                            s.push_str(&t.replace('"', "\"\""));
                            s.push('"');
                        }
                        other => s.push_str(&other.to_display_string()),
                    }
                    emitted += 1;
                }
            }
            if truncated {
                s.push('…');
            }
            s.push('}');
            s
        })
    }

    pub fn set_tables(
        &mut self,
        sheet: &str,
        tables: Vec<SheetTable>,
    ) -> Result<(), ConsorsOfficeError> {
        self.invalidate_cache();
        let Some(idx) = self.sheet_index(sheet) else {
            return Err(ConsorsOfficeError::InvalidArgument(format!(
                "표를 설정할 시트를 찾을 수 없습니다: {sheet}"
            )));
        };
        let key = self.sheets[idx].name.to_lowercase();
        self.sheets[idx].table_boxes = tables.iter().map(|t| t.range).collect();
        self.tables.insert(key, tables);
        Ok(())
    }

    pub fn set_pivot_tables(
        &mut self,
        sheet: &str,
        tables: Vec<PivotTableDef>,
    ) -> Result<(), ConsorsOfficeError> {
        let Some(idx) = self.sheet_index(sheet) else {
            return Err(ConsorsOfficeError::InvalidArgument(format!(
                "피벗 테이블을 둘 시트가 없습니다: {sheet}"
            )));
        };
        let name = self.sheets[idx].name.clone();
        let mut all: Vec<(String, PivotTableDef)> = self
            .pivot_tables
            .iter()
            .filter(|(n, _)| !Self::is_same_sheet_identity(n, &name))
            .cloned()
            .collect();
        all.extend(tables.into_iter().map(|t| (name.clone(), t)));
        if all.len() > MAX_REGISTERED_PIVOTS {
            return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                "피벗 테이블은 통합 문서에 {MAX_REGISTERED_PIVOTS}개까지 둘 수 있습니다."
            )));
        }
        let bytes = all
            .iter()
            .fold(0usize, |sum, (_, t)| sum.saturating_add(t.heap_bytes()));
        if bytes > MAX_REGISTERED_PIVOT_BYTES {
            return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                "피벗 테이블 정의는 통합 문서에 {MAX_REGISTERED_PIVOT_BYTES}B까지 둘 수 있습니다."
            )));
        }
        self.pivot_tables = Arc::new(all);
        self.invalidate_cache();
        Ok(())
    }

    pub(crate) fn sheet_populated_coords(&self, sheet: &str) -> Vec<PackedCellCoordinate> {
        let Some(sh) = self.sheet(sheet) else {
            return Vec::new();
        };
        let mut out: Vec<PackedCellCoordinate> = sh.cells.keys().copied().collect();
        out.sort_by_key(|c| (c.row(), c.col()));
        out
    }

    pub(crate) fn eval_cell_coord(&self, sheet: &str, row: u32, col: u32) -> EvaluatedCellValue {
        let Ok(coord) = PackedCellCoordinate::new(row, col) else {
            return EvaluatedCellValue::Error(FormulaError::Ref);
        };
        let Ok(addr) = coord.to_cell_addr() else {
            return EvaluatedCellValue::Error(FormulaError::Ref);
        };
        self.with_evaluated(|eval_wb| match eval_wb.sheet_index(sheet) {
            Some(s_idx) => eval_wb.get_value(s_idx, addr.row, addr.col),
            None => EvaluatedCellValue::Error(FormulaError::Ref),
        })
    }

    pub fn evaluate_cell(&self, sheet: &str, a1: &str) -> EvaluatedCellValue {
        let Ok(coord) = PackedCellCoordinate::parse_a1(a1) else {
            return EvaluatedCellValue::Error(FormulaError::Ref);
        };
        self.eval_cell_coord(sheet, coord.row(), coord.col())
    }

    pub fn evaluate_formula_on_sheet(&self, sheet: &str, formula: &str) -> EvaluatedCellValue {
        self.evaluate_formula_at(sheet, formula, PackedCellCoordinate(0))
    }

    pub fn evaluate_formula_at(
        &self,
        sheet: &str,
        formula: &str,
        caller: PackedCellCoordinate,
    ) -> EvaluatedCellValue {
        if self.sheet_index(sheet).is_none() {
            return EvaluatedCellValue::Error(FormulaError::Ref);
        }
        let trimmed = formula.trim();
        if trimmed.is_empty() {
            return EvaluatedCellValue::Empty;
        }
        if !trimmed.starts_with('=') {
            if let Ok(coord) = PackedCellCoordinate::parse_a1(trimmed) {
                return self.eval_cell_coord(sheet, coord.row(), coord.col());
            }
            return match raw_to_cell_input(trimmed, None) {
                CellInput::Value(v) => v,
                CellInput::Clear => EvaluatedCellValue::Empty,
                CellInput::Formula => EvaluatedCellValue::Text(trimmed.to_string()),
            };
        }
        let s_idx_for_ref = self.sheet_index(sheet).unwrap_or(0);
        let lowered_formula =
            self.lower_structured_refs(s_idx_for_ref, caller.row(), caller.col(), trimmed);
        let trimmed = lowered_formula.as_str();
        if contains_external_workbook_ref(trimmed) {
            return EvaluatedCellValue::Error(FormulaError::Ref);
        }
        let normalized = super::normalize_open_formula_references(trimmed);
        let Ok(expr) = parse_formula(&normalized) else {
            return EvaluatedCellValue::Error(FormulaError::Value);
        };
        let caller_addr = caller.to_cell_addr().unwrap_or(CellAddr { row: 1, col: 1 });
        self.with_evaluated(|eval_wb| {
            let Some(s_idx) = eval_wb.sheet_index(sheet) else {
                return EvaluatedCellValue::Error(FormulaError::Ref);
            };
            let sid = SheetId(s_idx as u16);
            if let Some(mat_res) = try_eval_groupby_or_pivotby(
                self,
                eval_wb,
                &eval_wb.spill_rects,
                sid,
                caller_addr,
                &expr,
            ) {
                return match mat_res {
                    Ok(mat) => mat
                        .into_iter()
                        .next()
                        .and_then(|r| r.into_iter().next())
                        .unwrap_or(EvaluatedCellValue::Empty),
                    Err(e) => EvaluatedCellValue::Error(FormulaError::from_calc_error(e)),
                };
            }
            super::formula_ext::eval_scalar_arg(
                self,
                eval_wb,
                &eval_wb.spill_rects,
                sid,
                caller_addr,
                &expr,
            )
        })
    }

    pub(crate) fn recalculate_sheet_values(
        &self,
        sheet: &str,
    ) -> HashMap<PackedCellCoordinate, EvaluatedCellValue> {
        let Some(sh) = self.sheet(sheet) else {
            return HashMap::new();
        };
        let coords: Vec<PackedCellCoordinate> = sh.cells.keys().copied().collect();
        self.with_evaluated(|eval_wb| {
            let mut out = HashMap::with_capacity(coords.len());
            let Some(s_idx) = eval_wb.sheet_index(sheet) else {
                return out;
            };
            for coord in coords {
                if let Ok(addr) = coord.to_cell_addr() {
                    let v = eval_wb.get_value(s_idx, addr.row, addr.col);
                    out.insert(coord, v);
                }
            }
            for sp in eval_wb
                .spills
                .iter()
                .filter(|s| !s.blocked && Self::is_same_sheet_identity(&s.sheet, sheet))
            {
                for dr in 0..sp.rows {
                    for dc in 0..sp.cols {
                        if dr == 0 && dc == 0 {
                            continue;
                        }
                        if let Ok(ghost) = PackedCellCoordinate::new(
                            sp.anchor.row().saturating_add(dr as u32),
                            sp.anchor.col().saturating_add(dc as u32),
                        ) {
                            if let Some(val) = sp.values.get(dr * sp.cols + dc) {
                                out.insert(ghost, val.clone());
                            }
                        }
                    }
                }
            }
            out
        })
    }

    pub(crate) fn collect_spill_areas(&self) -> Vec<SpillArea> {
        self.with_evaluated(|eval_wb| eval_wb.spills.clone())
    }

    pub fn evaluate_targets_within(
        &self,
        targets: &[WorkbookEvalTarget<'_>],
        limit: Duration,
    ) -> WorkbookBatchEvaluation {
        let start = Instant::now();
        let deadline = start.checked_add(limit).unwrap_or(start);
        let mut values = Vec::with_capacity(targets.len());
        let mut unreached = Vec::with_capacity(targets.len());
        let mut formula_links = Vec::new();
        let mut has_hyperlink_formulas = false;

        for sh in &self.sheets {
            for (&coord, raw) in &sh.cells {
                if raw
                    .trim_start()
                    .to_ascii_uppercase()
                    .starts_with("=HYPERLINK(")
                {
                    has_hyperlink_formulas = true;
                    formula_links.push((sh.name.clone(), coord));
                }
            }
        }

        let (eval_wb, mut timed_out, unreached_cells, mut circular, spills, spill_rects) =
            self.evaluate_cooperative_within(limit);

        for target in targets {
            let trimmed = target.expr.trim();
            if trimmed.starts_with('=') {
                if limit.is_zero() || Instant::now() >= deadline {
                    timed_out = true;
                    values.push(EvaluatedCellValue::Empty);
                    unreached.push(true);
                    continue;
                }
                if contains_external_workbook_ref(trimmed) {
                    values.push(EvaluatedCellValue::Error(FormulaError::Ref));
                    unreached.push(false);
                    continue;
                }
                let Some(s_idx) = eval_wb.sheet_index(target.sheet) else {
                    values.push(EvaluatedCellValue::Error(FormulaError::Ref));
                    unreached.push(false);
                    continue;
                };
                let normalized = super::normalize_open_formula_references(trimmed);
                let Ok(expr) = parse_formula(&normalized) else {
                    values.push(EvaluatedCellValue::Error(FormulaError::Value));
                    unreached.push(false);
                    continue;
                };
                let caller_addr = target
                    .anchor
                    .unwrap_or(PackedCellCoordinate(0))
                    .to_cell_addr()
                    .unwrap_or(CellAddr { row: 1, col: 1 });
                let sid = SheetId(s_idx as u16);
                let val = if let Some(mat_res) = try_eval_groupby_or_pivotby(
                    self,
                    &eval_wb,
                    &spill_rects,
                    sid,
                    caller_addr,
                    &expr,
                ) {
                    match mat_res {
                        Ok(mat) => mat
                            .into_iter()
                            .next()
                            .and_then(|r| r.into_iter().next())
                            .unwrap_or(EvaluatedCellValue::Empty),
                        Err(e) => EvaluatedCellValue::Error(FormulaError::from_calc_error(e)),
                    }
                } else {
                    super::formula_ext::eval_scalar_arg(
                        self,
                        &eval_wb,
                        &spill_rects,
                        sid,
                        caller_addr,
                        &expr,
                    )
                };
                if Instant::now() >= deadline {
                    timed_out = true;
                    values.push(EvaluatedCellValue::Empty);
                    unreached.push(true);
                    continue;
                }
                if matches!(val, EvaluatedCellValue::Error(FormulaError::Cycle)) {
                    circular = true;
                }
                values.push(val);
                unreached.push(false);
                continue;
            }

            if let Ok(coord) = PackedCellCoordinate::parse_a1(trimmed) {
                let Some(s_idx) = self.sheet_index(target.sheet) else {
                    values.push(EvaluatedCellValue::Error(FormulaError::Ref));
                    unreached.push(false);
                    continue;
                };
                if unreached_cells.contains(&(s_idx, coord)) {
                    timed_out = true;
                    values.push(EvaluatedCellValue::Empty);
                    unreached.push(true);
                    continue;
                }
                let val = match coord.to_cell_addr() {
                    Ok(addr) => eval_wb.get_value(s_idx, addr.row, addr.col),
                    Err(_) => EvaluatedCellValue::Error(FormulaError::Ref),
                };
                if matches!(val, EvaluatedCellValue::Error(FormulaError::Cycle)) {
                    circular = true;
                }
                values.push(val);
                unreached.push(false);
                continue;
            }

            let val = if trimmed.is_empty() {
                EvaluatedCellValue::Empty
            } else {
                match raw_to_cell_input(trimmed, None) {
                    CellInput::Value(v) => v,
                    CellInput::Clear => EvaluatedCellValue::Empty,
                    CellInput::Formula => EvaluatedCellValue::Text(trimmed.to_string()),
                }
            };
            values.push(val);
            unreached.push(false);
        }

        WorkbookBatchEvaluation {
            values,
            unreached,
            circular,
            timed_out,
            spills,
            formula_links,
            has_hyperlink_formulas,
        }
    }

    pub fn hyperlink_address_for_cell(
        &self,
        sheet: &str,
        cell: PackedCellCoordinate,
        anchor: Option<PackedCellCoordinate>,
        formula: &str,
    ) -> Option<Result<String, FormulaError>> {
        let caller = anchor.unwrap_or(cell);
        let effective = if formula.trim().is_empty() {
            self.sheet(sheet)
                .and_then(|sh| sh.cells.get(&caller).or_else(|| sh.cells.get(&cell)))
                .map(String::as_str)
                .unwrap_or("")
        } else {
            formula
        };
        let trimmed = effective.trim();
        if !trimmed.starts_with('=') {
            return None;
        }
        let parsed = parse_formula(trimmed).ok()?;
        let mut found_hl = false;
        let rewritten = rewrite_hyperlink_to_tagged_url(&parsed, &mut found_hl);
        if !found_hl {
            return None;
        }
        let dr = cell.row().saturating_sub(caller.row()) as usize;
        let dc = cell.col().saturating_sub(caller.col()) as usize;
        let evaluated = self.with_evaluated(|eval_wb| {
            let s_idx = eval_wb.sheet_index(sheet).unwrap_or(0);
            let f_str = stringify_formula_a1(&rewritten);
            let mat = eval_wb.eval_adhoc_formula_matrix(s_idx, &f_str);
            mat.get(dr)
                .and_then(|row| row.get(dc))
                .cloned()
                .unwrap_or(EvaluatedCellValue::Empty)
        });
        match evaluated {
            EvaluatedCellValue::Error(e) => Some(Err(e)),
            EvaluatedCellValue::Text(s) => {
                let target = s.strip_prefix(HYPERLINK_URL_TAG)?;
                if is_safe_hyperlink_target(target) {
                    Some(Ok(target.to_string()))
                } else {
                    Some(Err(FormulaError::Value))
                }
            }
            _ => None,
        }
    }

    pub fn evaluate_rules_checked(
        &self,
        sheet: &str,
        rules: SheetRules,
    ) -> (Vec<CellVisual>, bool) {
        let mut rt = RuleRuntime::new(rules);
        rt.evaluate_all(self, sheet, Some(default_rule_deadline()))
    }

    pub fn compute_pivot_within(
        &self,
        sheet: &str,
        spec: &PivotSpec,
        _max_cells: usize,
        limit: Duration,
    ) -> Result<PivotTableSummary, PivotError> {
        compute_simple_pivot(self, sheet, spec, limit)
    }

    pub fn compute_dynamic_pivot_within(
        &self,
        sheet: &str,
        spec: &DynamicPivotSpec,
        _max_cells: usize,
        limit: Duration,
    ) -> Result<DynamicPivotSummary, PivotError> {
        compute_dynamic_pivot(self, sheet, spec, limit)
    }

    /// Rewrites formulas across all sheets for an axis edit and shifts cells on `target_sheet`.
    #[allow(clippy::type_complexity, reason = "internal axis edit return tuple")]
    pub(crate) fn apply_axis_edit_internal(
        &mut self,
        target_sheet: &str,
        edit: &AxisEdit,
    ) -> Result<(Vec<(usize, PackedCellCoordinate)>, usize, bool), ConsorsOfficeError> {
        self.invalidate_cache();
        let Some(target_idx) = self.sheet_index(target_sheet) else {
            return Err(ConsorsOfficeError::InvalidArgument(format!(
                "시트를 찾을 수 없습니다: {target_sheet}"
            )));
        };
        let target_name = self.sheets[target_idx].name.clone();
        let mut removed_cells = 0usize;
        {
            let sh = &mut self.sheets[target_idx];
            let old_cells = std::mem::take(&mut sh.cells);
            let mut old_kinds = std::mem::take(&mut sh.explicit_kinds);
            let mut old_ph = std::mem::take(&mut sh.phonetics);
            for (coord, raw) in old_cells {
                if let Some(next) = edit.map_coord(coord) {
                    sh.cells.insert(next, raw);
                    if let Some(k) = old_kinds.remove(&coord) {
                        sh.explicit_kinds.insert(next, k);
                    }
                    if let Some(p) = old_ph.remove(&coord) {
                        sh.phonetics.insert(next, p);
                    }
                } else {
                    removed_cells += 1;
                }
            }
            if let Some(meta) = &sh.cell_meta {
                sh.cell_meta = Some(Arc::new(meta.shifted(edit)));
            }
            if let Some(lock) = &sh.lock {
                sh.lock = Some(Arc::new(lock.shifted(edit)));
            }
        }
        let mut rewritten = Vec::new();
        for (s_idx, sh) in self.sheets.iter_mut().enumerate() {
            let own = sh.name.clone();
            let updates: Vec<(PackedCellCoordinate, String)> = sh
                .cells
                .iter()
                .filter_map(|(&coord, raw)| {
                    if !raw.starts_with('=') {
                        return None;
                    }
                    rewrite_formula_refs(raw, &own, &target_name, edit, false)
                        .map(|next| (coord, next))
                })
                .collect();
            for (coord, next) in updates {
                sh.cells.insert(coord, next);
                rewritten.push((s_idx, coord));
            }
        }
        let (next_names, names_changed) = super::axis::shift_names(&self.names, &target_name, edit);
        if names_changed {
            self.names = next_names;
        }
        let shift_cell_box = |b: &CellBox| -> Option<CellBox> {
            if !edit.covers_box(b) {
                return Some(*b);
            }
            match edit.axis {
                super::axis::Axis::Row => {
                    let (r0, r1) = edit.shift_span(b.row0, b.row1)?;
                    Some(CellBox {
                        row0: r0,
                        row1: r1,
                        ..*b
                    })
                }
                super::axis::Axis::Col => {
                    let (c0, c1) = edit.shift_span(b.col0, b.col1)?;
                    Some(CellBox {
                        col0: c0,
                        col1: c1,
                        ..*b
                    })
                }
            }
        };
        let table_key = target_name.to_lowercase();
        if let Some(existing_tables) = self.tables.get(&table_key) {
            let shifted = super::axis::shift_tables(existing_tables, edit);
            self.sheets[target_idx].table_boxes = shifted.iter().map(|t| t.range).collect();
            self.tables.insert(table_key, shifted);
        } else if !self.sheets[target_idx].table_boxes.is_empty() {
            self.sheets[target_idx].table_boxes = self.sheets[target_idx]
                .table_boxes
                .iter()
                .filter_map(shift_cell_box)
                .collect();
        }
        if !self.sheets[target_idx].merges.is_empty() {
            self.sheets[target_idx].merges = self.sheets[target_idx]
                .merges
                .iter()
                .filter_map(shift_cell_box)
                .collect();
        }
        Ok((rewritten, removed_cells, names_changed))
    }

    pub(crate) fn plan_sheet_rewrites_internal(
        &self,
        change: SheetChange<'_>,
    ) -> Vec<(usize, PackedCellCoordinate, String)> {
        let mut out = Vec::new();
        for (s_idx, sh) in self.sheets.iter().enumerate() {
            for (&coord, raw) in &sh.cells {
                if !raw.starts_with('=') {
                    continue;
                }
                if let Some(next) = rewrite_sheet_names(raw, change) {
                    out.push((s_idx, coord, next));
                }
            }
        }
        out
    }

    pub(crate) fn raw_cell_count(&self) -> usize {
        self.sheets.iter().map(|s| s.cells.len()).sum()
    }

    pub(crate) fn raw_bytes_total(&self) -> usize {
        self.sheets
            .iter()
            .map(|s| s.cells.values().map(String::len).sum::<usize>())
            .sum()
    }
}

fn try_eval_groupby_or_pivotby(
    wb: &WorkbookEngine,
    eval_wb: &EvaluatedWorkbook,
    spill_rects: &super::formula_ext::SpillRectMap,
    caller_sid: SheetId,
    caller_addr: CellAddr,
    expr: &AstExpr,
) -> Option<Result<Vec<Vec<EvaluatedCellValue>>, CalcError>> {
    match expr {
        AstExpr::Paren(inner) => {
            try_eval_groupby_or_pivotby(wb, eval_wb, spill_rects, caller_sid, caller_addr, inner)
        }
        AstExpr::Call(name, args) => {
            let bare = if name.len() > 6 && name[..6].eq_ignore_ascii_case("_XLFN.") {
                &name[6..]
            } else {
                name.as_str()
            };
            let mut eval_mat = |e: &AstExpr, sid: SheetId| {
                super::formula_ext::eval_matrix_arg(wb, eval_wb, spill_rects, sid, caller_addr, e)
            };
            let mut eval_sc = |e: &AstExpr, sid: SheetId| {
                super::formula_ext::eval_scalar_arg(wb, eval_wb, spill_rects, sid, caller_addr, e)
            };
            if bare.eq_ignore_ascii_case("GROUPBY") {
                Some(super::groupby_ext::evaluate_groupby(
                    args,
                    caller_sid,
                    &mut eval_mat,
                    &mut eval_sc,
                ))
            } else if bare.eq_ignore_ascii_case("PIVOTBY") {
                Some(super::groupby_ext::evaluate_pivotby(
                    args,
                    caller_sid,
                    &mut eval_mat,
                    &mut eval_sc,
                ))
            } else if bare.eq_ignore_ascii_case("FILTERXML") {
                Some(super::formula_ext::eval_filterxml_matrix(
                    wb,
                    eval_wb,
                    spill_rects,
                    caller_sid,
                    caller_addr,
                    args,
                ))
            } else if super::forecast_ets::is_forecast_ets_fn(bare) {
                let mut eval_mat_local = |e: &AstExpr| eval_mat(e, caller_sid);
                let mut eval_sc_local = |e: &AstExpr| eval_sc(e, caller_sid);
                Some(super::forecast_ets::eval_forecast_ets_matrix(
                    bare,
                    args,
                    &mut eval_mat_local,
                    &mut eval_sc_local,
                ))
            } else {
                None
            }
        }
        _ => None,
    }
}

#[allow(
    clippy::too_many_arguments,
    reason = "internal helper writing a spilled matrix into EvaluatedWorkbook"
)]
fn apply_matrix_spill(
    wb: &WorkbookEngine,
    eval_wb: &mut EvaluatedWorkbook,
    s_idx: usize,
    sid: SheetId,
    sheet_name: &str,
    coord: PackedCellCoordinate,
    addr: CellAddr,
    mat: Vec<Vec<EvaluatedCellValue>>,
) {
    let rows = mat.len();
    let cols = mat.first().map_or(0, Vec::len);
    if rows == 0 || cols == 0 {
        eval_wb.set_override(s_idx, addr.row, addr.col, EvaluatedCellValue::Empty);
        return;
    }
    if rows <= 1 && cols <= 1 {
        let v = mat
            .into_iter()
            .next()
            .and_then(|r| r.into_iter().next())
            .unwrap_or(EvaluatedCellValue::Empty);
        eval_wb.set_override(s_idx, addr.row, addr.col, v);
        return;
    }

    let r0 = coord.row();
    let c0 = coord.col();
    let r1_opt = r0.checked_add((rows - 1) as u32);
    let c1_opt = c0.checked_add((cols - 1) as u32);
    let mut blocked = r1_opt.is_none_or(|r1| r1 >= PackedCellCoordinate::MAX_ROWS)
        || c1_opt.is_none_or(|c1| c1 >= PackedCellCoordinate::MAX_COLS);

    if !blocked {
        let r1 = r1_opt.unwrap();
        let c1 = c1_opt.unwrap();
        let sh = &wb.sheets[s_idx];
        let overlaps = |b: &CellBox| b.row0 <= r1 && b.row1 >= r0 && b.col0 <= c1 && b.col1 >= c0;
        if sh.merges.iter().any(overlaps) || sh.table_boxes.iter().any(overlaps) {
            blocked = true;
        }
        if !blocked {
            'blk: for dr in 0..rows {
                for dc in 0..cols {
                    if dr == 0 && dc == 0 {
                        continue;
                    }
                    if let Ok(tc) = PackedCellCoordinate::new(r0 + dr as u32, c0 + dc as u32) {
                        if sh.cells.contains_key(&tc) {
                            blocked = true;
                            break 'blk;
                        }
                    }
                }
            }
        }
    }

    if blocked {
        eval_wb
            .spill_rects
            .insert((sid, addr), Err(CalcError::Spill));
        eval_wb.set_override(
            s_idx,
            addr.row,
            addr.col,
            EvaluatedCellValue::Error(FormulaError::Spill),
        );
        eval_wb.spills.push(SpillArea {
            sheet: sheet_name.to_string(),
            anchor: coord,
            rows,
            cols,
            blocked: true,
            values: Vec::new(),
            links: Vec::new(),
        });
    } else {
        let rect = CellRect {
            min_row: addr.row,
            max_row: addr.row.saturating_add((rows - 1) as u32),
            min_col: addr.col,
            max_col: addr.col.saturating_add((cols - 1) as u16),
        };
        eval_wb.spill_rects.insert((sid, addr), Ok(rect));
        let mut flat = Vec::with_capacity(rows * cols);
        for (dr, row) in mat.into_iter().enumerate() {
            for (dc, val) in row.into_iter().enumerate() {
                flat.push(val.clone());
                eval_wb.set_override(
                    s_idx,
                    addr.row.saturating_add(dr as u32),
                    addr.col.saturating_add(dc as u16),
                    val,
                );
            }
        }
        eval_wb.spills.push(SpillArea {
            sheet: sheet_name.to_string(),
            anchor: coord,
            rows,
            cols,
            blocked: false,
            values: flat,
            links: Vec::new(),
        });
    }
}

const HYPERLINK_URL_TAG: &str = "\u{E000}HL:";

fn is_reserved_candidate_name(name: &str, sheets: &[&str]) -> bool {
    let folded = fold_name(name);
    let upper = name.to_ascii_uppercase();
    upper == "SINGLE"
        || super::fn_catalog::is_known_function(&upper)
        || sheets.iter().any(|s| fold_name(s) == folded)
}

fn is_safe_hyperlink_target(target: &str) -> bool {
    let t = target.trim();
    if t.is_empty() || t.chars().any(|c| c.is_control()) {
        return false;
    }
    if t.starts_with('#') {
        return true;
    }
    let lower = t.to_ascii_lowercase();
    lower.starts_with("http://") || lower.starts_with("https://") || lower.starts_with("mailto:")
}

fn contains_external_workbook_ref(formula: &str) -> bool {
    let bytes = formula.as_bytes();
    let mut i = 0usize;
    let mut in_dq = false;
    while i < bytes.len() {
        let b = bytes[i];
        if b == b'"' {
            in_dq = !in_dq;
            i += 1;
            continue;
        }
        if !in_dq && b == b'[' {
            let prev = if i > 0 { bytes[i - 1] } else { b'=' };
            let after_table_ident = prev.is_ascii_alphanumeric() || prev == b'_' || prev == b']';
            if !after_table_ident {
                if let Some(close_rel) = bytes[i + 1..].iter().position(|&c| c == b']') {
                    let after_close = &bytes[i + 1 + close_rel + 1..];
                    if after_close.contains(&b'!') {
                        return true;
                    }
                }
            }
        }
        i += 1;
    }
    false
}

fn rewrite_hyperlink_to_tagged_url(expr: &AstExpr, found: &mut bool) -> AstExpr {
    match expr {
        AstExpr::Call(name, args) if name.eq_ignore_ascii_case("HYPERLINK") => {
            *found = true;
            let url_arg = args
                .first()
                .map(|a| rewrite_hyperlink_to_tagged_url(a, found))
                .unwrap_or_else(|| AstExpr::Text(String::new()));
            AstExpr::Binary(
                BinOp::Concat,
                Box::new(AstExpr::Text(HYPERLINK_URL_TAG.to_string())),
                Box::new(url_arg),
            )
        }
        AstExpr::Call(name, args) => AstExpr::Call(
            name.clone(),
            args.iter()
                .map(|a| rewrite_hyperlink_to_tagged_url(a, found))
                .collect(),
        ),
        AstExpr::Invoke(f, args) => AstExpr::Invoke(
            Box::new(rewrite_hyperlink_to_tagged_url(f, found)),
            args.iter()
                .map(|a| rewrite_hyperlink_to_tagged_url(a, found))
                .collect(),
        ),
        AstExpr::Binary(op, a, b) => AstExpr::Binary(
            *op,
            Box::new(rewrite_hyperlink_to_tagged_url(a, found)),
            Box::new(rewrite_hyperlink_to_tagged_url(b, found)),
        ),
        AstExpr::Paren(a) => AstExpr::Paren(Box::new(rewrite_hyperlink_to_tagged_url(a, found))),
        AstExpr::ImplicitIntersect(a) => {
            AstExpr::ImplicitIntersect(Box::new(rewrite_hyperlink_to_tagged_url(a, found)))
        }
        AstExpr::UnaryNeg(a) => {
            AstExpr::UnaryNeg(Box::new(rewrite_hyperlink_to_tagged_url(a, found)))
        }
        AstExpr::UnaryPlus(a) => {
            AstExpr::UnaryPlus(Box::new(rewrite_hyperlink_to_tagged_url(a, found)))
        }
        AstExpr::Percent(a) => {
            AstExpr::Percent(Box::new(rewrite_hyperlink_to_tagged_url(a, found)))
        }
        AstExpr::ArrayLit(rows) => AstExpr::ArrayLit(
            rows.iter()
                .map(|r| {
                    r.iter()
                        .map(|e| rewrite_hyperlink_to_tagged_url(e, found))
                        .collect()
                })
                .collect(),
        ),
        other => other.clone(),
    }
}

fn match_static_col_prefix_sum(ast: &AstExpr) -> Option<(u16, u32)> {
    if let AstExpr::Call(name, args) = ast {
        if name.eq_ignore_ascii_case("SUM") && args.len() == 1 {
            if let AstExpr::Range(SheetQual::Local, a1, a2) = &args[0] {
                if a1.addr.col == a2.addr.col {
                    let r1 = a1.addr.row.min(a2.addr.row);
                    let r2 = a1.addr.row.max(a2.addr.row);
                    if r1 == 1 {
                        return Some((a1.addr.col, r2));
                    }
                }
            }
        }
    }
    None
}

struct StaticColPrefixSum {
    entries: Vec<(u32, f64)>,
    first_error: Option<(u32, FormulaError)>,
}

impl StaticColPrefixSum {
    fn build(sheet: Option<&HashMap<(u32, u16), EvaluatedCellValue>>, col: u16) -> Self {
        let Some(sh) = sheet else {
            return Self {
                entries: Vec::new(),
                first_error: None,
            };
        };
        let mut nums: Vec<(u32, f64)> = Vec::new();
        let mut first_error: Option<(u32, FormulaError)> = None;
        for (&(r1, c1), val) in sh {
            if c1 != col {
                continue;
            }
            match val {
                EvaluatedCellValue::Number(n) => nums.push((r1, *n)),
                EvaluatedCellValue::Error(e) if first_error.is_none_or(|(er, _)| r1 < er) => {
                    first_error = Some((r1, *e));
                }
                _ => {}
            }
        }
        nums.sort_unstable_by_key(|&(r, _)| r);
        let mut acc = 0.0f64;
        for (_, val) in &mut nums {
            acc += *val;
            *val = acc;
        }
        Self {
            entries: nums,
            first_error,
        }
    }

    fn sum_through(&self, r2: u32) -> EvaluatedCellValue {
        if let Some((err_row, err)) = self.first_error {
            if err_row <= r2 {
                return EvaluatedCellValue::Error(err);
            }
        }
        let idx = self.entries.partition_point(|&(r, _)| r <= r2);
        let sum = if idx == 0 {
            0.0
        } else {
            self.entries[idx - 1].1
        };
        EvaluatedCellValue::Number(sum)
    }
}
