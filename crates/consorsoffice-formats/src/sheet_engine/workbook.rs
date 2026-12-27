//! Spreadsheet and workbook calculation engines backed by `xlsx6::WorkbookEngine` (514 functions,
//! dynamic arrays, 3D references, volatile functions, structured references, and incremental DAG).

use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::{Duration, Instant};

use xlsx6::edit::{CellInput, WorkbookEngine as Xlsx6Workbook};
use xlsx6::formula::{parse_formula, Expr as Xlsx6Expr, WorkbookView};
use xlsx6::grid::{CellAddr, CellRect, CellValue, DateSystem, SheetId};

use crate::{
    fold_name, numeric_cell_value, CellBox, CellValueKind, ConsorsOfficeError, DefinedName,
    SheetRules, SheetTable,
};

use super::axis::{rewrite_formula_refs, rewrite_sheet_names, AxisEdit, SheetChange};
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

/// Formula AST compatibility enum parsed via `xlsx6::formula::parse_formula`.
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

fn convert_xlsx6_expr(expr: Xlsx6Expr) -> Result<Expr, FormulaError> {
    use xlsx6::formula::BinOp;
    match expr {
        Xlsx6Expr::Number(n) => Ok(Expr::Number(n)),
        Xlsx6Expr::Text(s) => Ok(Expr::Text(s)),
        Xlsx6Expr::Bool(b) => Ok(Expr::Boolean(b)),
        Xlsx6Expr::ErrorLit(e) => Ok(Expr::ErrorLiteral(FormulaError::from_calc_error(e))),
        Xlsx6Expr::Cell(_, a) => {
            let c = PackedCellCoordinate::from_xlsx6_addr(a.addr).map_err(|_| FormulaError::Ref)?;
            Ok(Expr::Cell(c))
        }
        Xlsx6Expr::Range(_, a1, a2) => {
            let start =
                PackedCellCoordinate::from_xlsx6_addr(a1.addr).map_err(|_| FormulaError::Ref)?;
            let end =
                PackedCellCoordinate::from_xlsx6_addr(a2.addr).map_err(|_| FormulaError::Ref)?;
            Ok(Expr::Range(CellRange { start, end }))
        }
        Xlsx6Expr::Paren(inner) | Xlsx6Expr::ImplicitIntersect(inner) => convert_xlsx6_expr(*inner),
        Xlsx6Expr::UnaryPlus(inner) => Ok(Expr::UnaryPlus(Box::new(convert_xlsx6_expr(*inner)?))),
        Xlsx6Expr::UnaryNeg(inner) => Ok(Expr::UnaryMinus(Box::new(convert_xlsx6_expr(*inner)?))),
        Xlsx6Expr::Percent(inner) => {
            Ok(Expr::PostfixPercent(Box::new(convert_xlsx6_expr(*inner)?)))
        }
        Xlsx6Expr::Binary(op, lhs, rhs) => {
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
                lhs: Box::new(convert_xlsx6_expr(*lhs)?),
                rhs: Box::new(convert_xlsx6_expr(*rhs)?),
            })
        }
        Xlsx6Expr::Call(name, args) => {
            let mut out = Vec::with_capacity(args.len());
            for a in args {
                out.push(convert_xlsx6_expr(a)?);
            }
            Ok(Expr::FuncCall(FuncCallExpr { name, args: out }))
        }
        _ => Err(FormulaError::Value),
    }
}

/// Compiles a formula string using `xlsx6::formula::parse_formula`.
pub fn compile_formula_expr(formula: &str) -> Result<Expr, FormulaError> {
    let parsed = parse_formula(formula).map_err(FormulaError::from_calc_error)?;
    convert_xlsx6_expr(parsed)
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

/// Converts raw cell text into an `xlsx6::edit::CellInput`.
pub(crate) fn raw_to_cell_input(raw: &str, explicit_kind: Option<CellValueKind>) -> CellInput {
    if raw.is_empty() {
        return CellInput::Clear;
    }
    if let Some(kind) = explicit_kind {
        return match kind {
            CellValueKind::Formula => CellInput::Formula(raw.to_string()),
            CellValueKind::Text => CellInput::Value(CellValue::Text(raw.to_string())),
            CellValueKind::Number => numeric_cell_value(raw)
                .map(|n| CellInput::Value(CellValue::Number(n)))
                .unwrap_or_else(|| CellInput::Value(CellValue::Text(raw.to_string()))),
            CellValueKind::Boolean => {
                if raw.trim().eq_ignore_ascii_case("true") {
                    CellInput::Value(CellValue::Bool(true))
                } else if raw.trim().eq_ignore_ascii_case("false") {
                    CellInput::Value(CellValue::Bool(false))
                } else {
                    CellInput::Value(CellValue::Text(raw.to_string()))
                }
            }
            CellValueKind::Error => FormulaError::from_code(raw)
                .map(|e| CellInput::Value(CellValue::Error(e.to_calc_error())))
                .unwrap_or_else(|| CellInput::Value(CellValue::Text(raw.to_string()))),
        };
    }
    if raw.starts_with('=') {
        return CellInput::Formula(raw.to_string());
    }
    if let Some(lit) = raw.strip_prefix('\'') {
        return CellInput::Value(CellValue::Text(lit.to_string()));
    }
    let trimmed = raw.trim();
    if let Some(err) = FormulaError::from_code(trimmed) {
        return CellInput::Value(CellValue::Error(err.to_calc_error()));
    }
    if trimmed.eq_ignore_ascii_case("TRUE") {
        return CellInput::Value(CellValue::Bool(true));
    }
    if trimmed.eq_ignore_ascii_case("FALSE") {
        return CellInput::Value(CellValue::Bool(false));
    }
    if let Some(n) = numeric_cell_value(trimmed) {
        return CellInput::Value(CellValue::Number(n));
    }
    CellInput::Value(CellValue::Text(raw.to_string()))
}

/// Single worksheet container backed by `xlsx6` for calculation.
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

/// Multi-sheet workbook calculation engine powered by `xlsx6::WorkbookEngine`.
pub struct WorkbookEngine {
    pub(crate) sheets: Vec<SheetEngine>,
    pub(crate) names: Vec<DefinedName>,
    pub(crate) tables: HashMap<String, Vec<SheetTable>>,
    pub(crate) pivot_tables: Arc<Vec<(String, PivotTableDef)>>,
    pub(crate) meta: WorkbookMeta,
    pub(crate) date_1904: Option<bool>,
    cache: Mutex<Option<Xlsx6Workbook>>,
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
        Some(xlsx6::formula::unquote_sheet_name(trimmed))
    }

    pub(crate) fn invalidate_cache(&self) {
        if let Ok(mut guard) = self.cache.lock() {
            *guard = None;
        }
    }

    fn effective_date_1904(&self) -> bool {
        self.date_1904.unwrap_or_else(in_date_1904)
    }

    /// Builds a fresh `xlsx6::WorkbookEngine` populated with all sheets, cells, names, and tables.
    pub fn to_xlsx6_engine(&self) -> Xlsx6Workbook {
        let first_name = self.sheets.first().map_or("Sheet1", |s| s.name.as_str());
        let mut eng = Xlsx6Workbook::new(first_name);
        if self.effective_date_1904() {
            eng.set_date_system(DateSystem::Excel1904);
        }
        for (idx, sh) in self.sheets.iter().enumerate() {
            let sid = if idx == 0 {
                SheetId(0)
            } else {
                eng.add_sheet(sh.name.as_str())
            };
            if let Some(sp) = eng.sheet_mut_by_id(sid) {
                for b in &sh.merges {
                    let rect = CellRect {
                        min_row: b.row0 + 1,
                        max_row: b.row1 + 1,
                        min_col: (b.col0 + 1) as u16,
                        max_col: (b.col1 + 1) as u16,
                    };
                    sp.add_merge(rect);
                }
                for &(r0, r1) in &sh.hidden_rows {
                    let cap = r1.min(r0.saturating_add(100_000));
                    for r in r0..=cap {
                        sp.row_props.entry(r + 1).or_default().hidden = true;
                    }
                }
                for &(r0, r1) in &sh.filtered_rows {
                    let cap = r1.min(r0.saturating_add(100_000));
                    for r in r0..=cap {
                        sp.set_row_filter_hidden(r + 1, true);
                    }
                }
                if !sh.hidden_rows.is_empty() && sh.filtered_rows.is_empty() {
                    sp.sync_hidden_bitboards_from_row_props();
                }
            }
        }
        // Register tables before formulas so structured refs bind.
        for (sheet_name, tbls) in &self.tables {
            if let Some(sid) = eng.sheet_id(sheet_name) {
                for tbl in tbls {
                    let rect_a1 = tbl.range.to_a1();
                    let cols: Vec<&str> = tbl.columns.iter().map(String::as_str).collect();
                    let _ =
                        eng.define_table(sid, &tbl.name, &rect_a1, &cols, tbl.header, tbl.totals);
                }
            }
        }
        // Register defined names before formulas (supporting both workbook- and sheet-scoped names).
        for def in &self.names {
            let refers = def.refers_to.trim();
            if refers.is_empty() {
                continue;
            }
            let local_sheet_id = def
                .scope
                .as_deref()
                .and_then(|sc| eng.sheet_id(sc).map(|s| s.0));
            let rec = xlsx6::grid::DefinedNameRecord {
                name: def.name.clone(),
                local_sheet_id,
                formula: refers.strip_prefix('=').unwrap_or(refers).to_string(),
                comment: (!def.comment.is_empty()).then(|| def.comment.clone()),
                hidden: def.hidden,
            };
            if eng.upsert_defined_name_record(rec).is_err() {
                eng.define_formula(&def.name, refers);
            }
        }
        // Populate all cells directly into SparseSheet (O(N), zero per-cell recalc/undo overhead),
        // then build the DAG and recalculate once in topological order.
        for (idx, sh) in self.sheets.iter().enumerate() {
            let sid = SheetId(idx as u16);
            if let Some(sp) = eng.sheet_mut_by_id(sid) {
                for (&coord, raw) in &sh.cells {
                    let Ok(addr) = coord.to_xlsx6_addr() else {
                        continue;
                    };
                    let kind = sh.explicit_kinds.get(&coord).copied();
                    let input = raw_to_cell_input(raw, kind);
                    match input {
                        CellInput::Formula(f) => {
                            let normalized = super::normalize_open_formula_references(&f);
                            sp.set_cell(
                                addr,
                                xlsx6::grid::StoredCell {
                                    raw_formula: Some(normalized),
                                    value: CellValue::Blank,
                                    style: xlsx6::grid::StyleId(0),
                                    is_spill_ghost: false,
                                },
                            );
                        }
                        CellInput::Value(val) => {
                            sp.set_cell(
                                addr,
                                xlsx6::grid::StoredCell {
                                    raw_formula: None,
                                    value: val,
                                    style: xlsx6::grid::StyleId(0),
                                    is_spill_ghost: false,
                                },
                            );
                        }
                        CellInput::Clear => {}
                    }
                }
            }
        }
        eng.recalculate_all();
        eng
    }

    fn with_xlsx6<R>(&self, f: impl FnOnce(&mut Xlsx6Workbook) -> R) -> R {
        let mut guard = self.cache.lock().unwrap_or_else(PoisonError::into_inner);
        let d1904 = self.effective_date_1904();
        let eng = guard.get_or_insert_with(|| self.to_xlsx6_engine());
        if eng.is_date_1904() != d1904 {
            eng.set_date_1904(d1904);
        }
        f(eng)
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
        self.with_xlsx6(|eng| {
            let sid = eng.sheet_id(sheet).unwrap_or(SheetId(0));
            let mut plan = xlsx6::formula::QueryPlanContext::new();
            let out = xlsx6::formula::evaluate_cell_in_workbook(
                &expr,
                sid,
                CellAddr { row: 1, col: 1 },
                eng,
                &mut plan,
            );
            match out {
                xlsx6::formula::EvalOutput::Scalar(v) => {
                    EvaluatedCellValue::from_xlsx6(v).to_display_string()
                }
                xlsx6::formula::EvalOutput::Array(grid) => {
                    if grid.rows == 1 && grid.cols == 1 {
                        return grid
                            .data
                            .first()
                            .cloned()
                            .map(EvaluatedCellValue::from_xlsx6)
                            .unwrap_or(EvaluatedCellValue::Empty)
                            .to_display_string();
                    }
                    const MAX_PREVIEW_ELEMS: usize = 16;
                    let mut s = String::from("{");
                    let mut emitted = 0usize;
                    let mut truncated = false;
                    'outer: for r in 0..grid.rows as usize {
                        if r > 0 {
                            s.push(';');
                        }
                        for c in 0..grid.cols as usize {
                            if emitted >= MAX_PREVIEW_ELEMS {
                                truncated = true;
                                break 'outer;
                            }
                            if c > 0 {
                                s.push(',');
                            }
                            let idx = r * grid.cols as usize + c;
                            match grid.data.get(idx) {
                                Some(CellValue::Text(t)) => {
                                    s.push('"');
                                    s.push_str(&t.replace('"', "\"\""));
                                    s.push('"');
                                }
                                Some(other) => {
                                    s.push_str(
                                        &EvaluatedCellValue::from_xlsx6(other.clone())
                                            .to_display_string(),
                                    );
                                }
                                None => {}
                            }
                            emitted += 1;
                        }
                    }
                    if truncated {
                        s.push('…');
                    }
                    s.push('}');
                    s
                }
                other => EvaluatedCellValue::from_xlsx6(other.into_scalar()).to_display_string(),
            }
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
        let Ok(addr) = coord.to_xlsx6_addr() else {
            return EvaluatedCellValue::Error(FormulaError::Ref);
        };
        self.with_xlsx6(|eng| match eng.get(sheet, addr) {
            Ok(v) => EvaluatedCellValue::from_xlsx6(v),
            Err(_) => EvaluatedCellValue::Error(FormulaError::Ref),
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
                CellInput::Value(v) => EvaluatedCellValue::from_xlsx6(v),
                CellInput::Clear => EvaluatedCellValue::Empty,
                CellInput::Formula(_) => EvaluatedCellValue::Text(trimmed.to_string()),
            };
        }
        if contains_external_workbook_ref(trimmed) {
            return EvaluatedCellValue::Error(FormulaError::Ref);
        }
        let normalized = super::normalize_open_formula_references(trimmed);
        let Ok(expr) = parse_formula(&normalized) else {
            return EvaluatedCellValue::Error(FormulaError::Value);
        };
        let caller_addr = caller
            .to_xlsx6_addr()
            .unwrap_or(CellAddr { row: 1, col: 1 });
        self.with_xlsx6(|eng| {
            let Some(sid) = eng.sheet_id(sheet) else {
                return EvaluatedCellValue::Error(FormulaError::Ref);
            };
            let mut plan = xlsx6::formula::QueryPlanContext::new();
            let out =
                xlsx6::formula::evaluate_cell_in_workbook(&expr, sid, caller_addr, eng, &mut plan);
            EvaluatedCellValue::from_xlsx6(out.into_scalar())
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
        self.with_xlsx6(|eng| {
            let mut out = HashMap::with_capacity(coords.len());
            let Some(sid) = eng.sheet_id(sheet) else {
                return out;
            };
            for coord in coords {
                if let Ok(addr) = coord.to_xlsx6_addr() {
                    let v = eng.get_value(sid, addr);
                    out.insert(coord, EvaluatedCellValue::from_xlsx6(v));
                }
            }
            out
        })
    }

    pub(crate) fn collect_spill_areas(&self) -> Vec<SpillArea> {
        self.with_xlsx6(|eng| {
            let mut out = Vec::new();
            for (idx, sh) in self.sheets.iter().enumerate() {
                let sid = SheetId(idx as u16);
                for &coord in sh.cells.keys() {
                    let Ok(addr) = coord.to_xlsx6_addr() else {
                        continue;
                    };
                    if let Some(rect) = eng.spill_rect_of(sid, addr) {
                        let rows = (rect.max_row - rect.min_row + 1) as usize;
                        let cols = (rect.max_col - rect.min_col + 1) as usize;
                        if rows <= 1 && cols <= 1 {
                            continue;
                        }
                        let mut values = Vec::with_capacity(rows * cols);
                        for r in rect.min_row..=rect.max_row {
                            for c in rect.min_col..=rect.max_col {
                                let v = eng.get_value(sid, CellAddr { row: r, col: c });
                                values.push(EvaluatedCellValue::from_xlsx6(v));
                            }
                        }
                        out.push(SpillArea {
                            sheet: sh.name.clone(),
                            anchor: coord,
                            rows,
                            cols,
                            blocked: false,
                            values,
                            links: Vec::new(),
                        });
                    }
                }
            }
            out
        })
    }

    pub fn evaluate_targets_within(
        &self,
        targets: &[WorkbookEvalTarget<'_>],
        limit: Duration,
    ) -> WorkbookBatchEvaluation {
        let start = Instant::now();
        let mut values = Vec::with_capacity(targets.len());
        let mut unreached = Vec::with_capacity(targets.len());
        let mut circular = false;
        let mut timed_out = false;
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

        for (idx, target) in targets.iter().enumerate() {
            if (idx & 63) == 0 && start.elapsed() > limit {
                timed_out = true;
                values.push(EvaluatedCellValue::Empty);
                unreached.push(true);
                continue;
            }
            let val = if let Some(anchor) = target.anchor {
                self.evaluate_formula_at(target.sheet, target.expr, anchor)
            } else if target.expr.trim().starts_with('=') {
                self.evaluate_formula_on_sheet(target.sheet, target.expr)
            } else {
                self.evaluate_cell(target.sheet, target.expr)
            };
            if matches!(val, EvaluatedCellValue::Error(FormulaError::Cycle)) {
                circular = true;
            }
            values.push(val);
            unreached.push(false);
        }
        let spills = self.collect_spill_areas();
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
        let caller_addr = caller
            .to_xlsx6_addr()
            .unwrap_or(CellAddr { row: 1, col: 1 });
        let dr = cell.row().saturating_sub(caller.row()) as usize;
        let dc = cell.col().saturating_sub(caller.col()) as usize;
        let evaluated = self.with_xlsx6(|eng| {
            let sid = eng.sheet_id(sheet).unwrap_or(SheetId(0));
            let mut plan = xlsx6::formula::QueryPlanContext::new();
            let out = xlsx6::formula::evaluate_cell_in_workbook(
                &rewritten,
                sid,
                caller_addr,
                eng,
                &mut plan,
            );
            let cell_val = match out {
                xlsx6::formula::EvalOutput::Scalar(v) => {
                    if dr == 0 && dc == 0 {
                        v
                    } else {
                        CellValue::Blank
                    }
                }
                xlsx6::formula::EvalOutput::Array(grid) => {
                    if dr < grid.rows as usize && dc < grid.cols as usize {
                        grid.data[dr * grid.cols as usize + dc].clone()
                    } else {
                        CellValue::Blank
                    }
                }
                other => {
                    if dr == 0 && dc == 0 {
                        other.into_scalar()
                    } else {
                        CellValue::Blank
                    }
                }
            };
            EvaluatedCellValue::from_xlsx6(cell_val)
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

const HYPERLINK_URL_TAG: &str = "\u{E000}HL:";

fn is_reserved_candidate_name(name: &str, sheets: &[&str]) -> bool {
    let folded = fold_name(name);
    let upper = name.to_ascii_uppercase();
    upper == "SINGLE"
        || xlsx6::formula::fn_registry::lookup_fn_meta(&upper).is_some()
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
            // Check for `[book]Sheet!Ref` outside quoted string literals and structured table refs `Table[Col]`.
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

fn rewrite_hyperlink_to_tagged_url(expr: &Xlsx6Expr, found: &mut bool) -> Xlsx6Expr {
    match expr {
        Xlsx6Expr::Call(name, args) if name.eq_ignore_ascii_case("HYPERLINK") => {
            *found = true;
            let url_arg = args
                .first()
                .map(|a| rewrite_hyperlink_to_tagged_url(a, found))
                .unwrap_or_else(|| Xlsx6Expr::Text(String::new()));
            Xlsx6Expr::Binary(
                xlsx6::formula::BinOp::Concat,
                Box::new(Xlsx6Expr::Text(HYPERLINK_URL_TAG.to_string())),
                Box::new(url_arg),
            )
        }
        Xlsx6Expr::Call(name, args) => Xlsx6Expr::Call(
            name.clone(),
            args.iter()
                .map(|a| rewrite_hyperlink_to_tagged_url(a, found))
                .collect(),
        ),
        Xlsx6Expr::Invoke(f, args) => Xlsx6Expr::Invoke(
            Box::new(rewrite_hyperlink_to_tagged_url(f, found)),
            args.iter()
                .map(|a| rewrite_hyperlink_to_tagged_url(a, found))
                .collect(),
        ),
        Xlsx6Expr::Binary(op, a, b) => Xlsx6Expr::Binary(
            op.clone(),
            Box::new(rewrite_hyperlink_to_tagged_url(a, found)),
            Box::new(rewrite_hyperlink_to_tagged_url(b, found)),
        ),
        Xlsx6Expr::Paren(a) => {
            Xlsx6Expr::Paren(Box::new(rewrite_hyperlink_to_tagged_url(a, found)))
        }
        Xlsx6Expr::ImplicitIntersect(a) => {
            Xlsx6Expr::ImplicitIntersect(Box::new(rewrite_hyperlink_to_tagged_url(a, found)))
        }
        Xlsx6Expr::UnaryNeg(a) => {
            Xlsx6Expr::UnaryNeg(Box::new(rewrite_hyperlink_to_tagged_url(a, found)))
        }
        Xlsx6Expr::UnaryPlus(a) => {
            Xlsx6Expr::UnaryPlus(Box::new(rewrite_hyperlink_to_tagged_url(a, found)))
        }
        Xlsx6Expr::Percent(a) => {
            Xlsx6Expr::Percent(Box::new(rewrite_hyperlink_to_tagged_url(a, found)))
        }
        Xlsx6Expr::ArrayLit(rows) => Xlsx6Expr::ArrayLit(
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
