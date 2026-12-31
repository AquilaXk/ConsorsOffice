//! Defined-name validation and multi-dimensional pivot aggregation backed by `xlsx6`.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::time::{Duration, Instant};

use crate::{
    defined_name_problem, fold_name, DefinedName, MAX_NAMES, MAX_NAME_COMMENT_CHARS,
    MAX_REFERS_TO_CHARS,
};
use xlsx6::formula::parse_formula;

use super::{
    format_general_number, CellRange, EvaluatedCellValue, FormulaError, PivotAggregation,
    PivotTableSummary, WorkbookEngine,
};

pub const MAX_PIVOT_CELLS: usize = 100_000;
pub const MAX_PIVOT_FIELDS: usize = 16;
pub const MAX_REGISTERED_PIVOTS: usize = 128;
pub const MAX_REGISTERED_PIVOT_BYTES: usize = 16 * 1024 * 1024;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum NameIssue {
    BadName,
    Reserved,
    Duplicate,
    UnknownScope,
    BadFormula,
    BadComment,
    Cycle,
    TooLarge,
}

#[derive(Debug, Clone, Default)]
pub struct NameTable {
    defs: Vec<DefinedName>,
}

impl NameTable {
    pub fn defs(&self) -> &[DefinedName] {
        &self.defs
    }

    pub fn is_empty(&self) -> bool {
        self.defs.is_empty()
    }
}

fn collect_named_refs(expr: &xlsx6::formula::Expr, out: &mut Vec<String>) {
    use xlsx6::formula::Expr;
    match expr {
        Expr::NamedRef(n) => {
            let bare = n.rsplit_once('!').map_or(n.as_str(), |(_, r)| r);
            out.push(fold_name(bare));
        }
        Expr::ArrayLit(rows) => {
            for r in rows {
                for e in r {
                    collect_named_refs(e, out);
                }
            }
        }
        Expr::RefUnion(items) => {
            for e in items {
                collect_named_refs(e, out);
            }
        }
        Expr::RefIntersect(a, b) | Expr::DynamicRange(a, b) | Expr::Binary(_, a, b) => {
            collect_named_refs(a, out);
            collect_named_refs(b, out);
        }
        Expr::Paren(a)
        | Expr::ImplicitIntersect(a)
        | Expr::UnaryNeg(a)
        | Expr::UnaryPlus(a)
        | Expr::Percent(a) => collect_named_refs(a, out),
        Expr::Call(_, args) => {
            for a in args {
                collect_named_refs(a, out);
            }
        }
        Expr::Invoke(f, args) => {
            collect_named_refs(f, out);
            for a in args {
                collect_named_refs(a, out);
            }
        }
        _ => {}
    }
}

/// Validates workbook defined names against syntax, duplicates, scopes, parseability, and cycles.
pub fn validate_names(defs: &[DefinedName], sheets: &[&str]) -> Vec<(usize, NameIssue)> {
    let mut issues = Vec::new();
    let mut seen: HashSet<(String, Option<String>)> = HashSet::new();
    let sheet_folded: HashSet<String> = sheets.iter().map(|s| fold_name(s)).collect();
    let mut valid_indices: Vec<(usize, String, Option<String>, Vec<String>)> = Vec::new();

    for (idx, def) in defs.iter().enumerate() {
        if idx >= MAX_NAMES {
            issues.push((idx, NameIssue::TooLarge));
            continue;
        }
        if defined_name_problem(&def.name).is_some() {
            issues.push((idx, NameIssue::BadName));
            continue;
        }
        let folded = fold_name(&def.name);
        let scope_folded = def.scope.as_deref().map(fold_name);
        if let Some(ref sc) = scope_folded {
            if !sheet_folded.contains(sc) {
                issues.push((idx, NameIssue::UnknownScope));
                continue;
            }
        }
        if !seen.insert((folded.clone(), scope_folded.clone())) {
            issues.push((idx, NameIssue::Duplicate));
            continue;
        }
        if def.comment.chars().count() > MAX_NAME_COMMENT_CHARS {
            issues.push((idx, NameIssue::BadComment));
            continue;
        }
        let refers = def.refers_to.trim();
        if refers.is_empty() || refers.chars().count() > MAX_REFERS_TO_CHARS {
            issues.push((idx, NameIssue::BadFormula));
            continue;
        }
        let expr_str = if refers.starts_with('=') {
            refers.to_string()
        } else {
            format!("={refers}")
        };
        match parse_formula(&expr_str) {
            Ok(ast) => {
                let mut refs = Vec::new();
                collect_named_refs(&ast, &mut refs);
                valid_indices.push((idx, folded, scope_folded, refs));
            }
            Err(_) => {
                issues.push((idx, NameIssue::BadFormula));
            }
        }
    }

    // Cycle detection across valid defined names.
    let mut name_to_nodes: HashMap<String, Vec<usize>> = HashMap::new();
    for (pos, (_, folded, _, _)) in valid_indices.iter().enumerate() {
        name_to_nodes.entry(folded.clone()).or_default().push(pos);
    }
    let n = valid_indices.len();
    let mut in_cycle = vec![false; n];
    for (start, slot) in in_cycle.iter_mut().enumerate().take(n) {
        let mut stack = vec![start];
        let mut visited = vec![false; n];
        while let Some(u) = stack.pop() {
            for r in &valid_indices[u].3 {
                if let Some(targets) = name_to_nodes.get(r) {
                    for &v in targets {
                        if v == start {
                            *slot = true;
                            break;
                        }
                        if !visited[v] {
                            visited[v] = true;
                            stack.push(v);
                        }
                    }
                }
            }
            if *slot {
                break;
            }
        }
    }
    for (pos, &(idx, _, _, _)) in valid_indices.iter().enumerate() {
        if in_cycle[pos] {
            issues.push((idx, NameIssue::Cycle));
        }
    }
    issues.sort_by_key(|&(idx, _)| idx);
    issues
}

#[derive(Debug, Clone)]
pub struct PivotSpec {
    pub range: CellRange,
    pub header: bool,
    pub row: usize,
    pub col: Option<usize>,
    pub value: usize,
    pub agg: PivotAggregation,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PivotError {
    NoSheet,
    TooLarge,
    TimedOut,
    InvalidSpec,
}

const ERROR_NAN: u64 = 0x7FF8_0000_0000_0000;
const ERROR_NAN_MASK: u64 = !0xF;

const PIVOT_ERRORS: [FormulaError; 11] = [
    FormulaError::DivByZero,
    FormulaError::Value,
    FormulaError::Ref,
    FormulaError::Cycle,
    FormulaError::Name,
    FormulaError::Na,
    FormulaError::Num,
    FormulaError::Spill,
    FormulaError::Calc,
    FormulaError::Connect,
    FormulaError::Blocked,
];

pub fn pivot_error_value(err: FormulaError) -> f64 {
    let id = PIVOT_ERRORS.iter().position(|e| *e == err).unwrap_or(1);
    f64::from_bits(ERROR_NAN | (id as u64 + 1))
}

pub fn pivot_error_of(value: f64) -> Option<FormulaError> {
    let bits = value.to_bits();
    if !value.is_nan() || bits & ERROR_NAN_MASK != ERROR_NAN {
        return None;
    }
    PIVOT_ERRORS
        .get((bits & 0xF).checked_sub(1)? as usize)
        .copied()
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PivotFieldFilter {
    pub col_offset: usize,
    pub allowed_values: Vec<String>,
    pub allow_blank: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DynamicPivotSpec {
    pub range: CellRange,
    pub header: bool,
    pub row_fields: Vec<usize>,
    pub col_fields: Vec<usize>,
    pub filter_fields: Vec<usize>,
    pub value_fields: Vec<(usize, PivotAggregation)>,
    pub filters: Vec<PivotFieldFilter>,
    pub include_filtered: bool,
}

#[derive(Debug, Clone, Default, PartialEq)]
pub struct DynamicPivotSubtotal {
    pub tuple: Vec<String>,
    pub matrix: Vec<Vec<f64>>,
    pub matrix_present: Vec<Vec<bool>>,
    pub totals: Vec<f64>,
    pub totals_present: Vec<bool>,
}

#[derive(Debug, Clone, Default, PartialEq)]
pub struct DynamicPivotSummary {
    pub row_tuples: Vec<Vec<String>>,
    pub col_tuples: Vec<Vec<String>>,
    pub values_matrix: Vec<Vec<Vec<f64>>>,
    pub values_present: Vec<Vec<Vec<bool>>>,
    pub row_totals: Vec<Vec<f64>>,
    pub row_totals_present: Vec<Vec<bool>>,
    pub col_totals: Vec<Vec<f64>>,
    pub col_totals_present: Vec<Vec<bool>>,
    pub grand_totals: Vec<f64>,
    pub grand_totals_present: Vec<bool>,
    pub row_subtotals: Vec<Vec<DynamicPivotSubtotal>>,
    pub field_items: BTreeMap<usize, Vec<String>>,
    pub available_field_items: BTreeMap<usize, Vec<String>>,
    pub field_blanks: BTreeMap<usize, bool>,
    pub available_field_blanks: BTreeMap<usize, bool>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PivotValueDef {
    pub column: usize,
    pub aggregation: PivotAggregation,
    pub caption: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PivotTableDef {
    pub location: CellRange,
    pub source_sheet: String,
    pub source: CellRange,
    pub has_header: bool,
    pub row_fields: Vec<usize>,
    pub col_fields: Vec<usize>,
    pub values: Vec<PivotValueDef>,
    pub filters: Vec<PivotFieldFilter>,
}

impl PivotTableDef {
    pub fn heap_bytes(&self) -> usize {
        let text = |s: &String| std::mem::size_of::<String>() + s.len();
        std::mem::size_of::<Self>()
            + self.source_sheet.len()
            + (self.row_fields.len() + self.col_fields.len()) * std::mem::size_of::<usize>()
            + self
                .values
                .iter()
                .map(|v| std::mem::size_of::<PivotValueDef>() + v.caption.len())
                .sum::<usize>()
            + self
                .filters
                .iter()
                .map(|f| {
                    std::mem::size_of::<PivotFieldFilter>()
                        + f.allowed_values.iter().map(text).sum::<usize>()
                })
                .sum::<usize>()
    }
}

#[derive(Debug, Clone, Default)]
struct Accum {
    sum: f64,
    count: usize,
    min: f64,
    max: f64,
    err: Option<FormulaError>,
}

impl Accum {
    fn push(&mut self, val: &EvaluatedCellValue, agg: PivotAggregation) {
        if self.err.is_some() {
            return;
        }
        let is_count = agg == PivotAggregation::Count;
        match val {
            EvaluatedCellValue::Number(n) if n.is_finite() => {
                if self.count == 0 {
                    self.min = *n;
                    self.max = *n;
                } else {
                    self.min = self.min.min(*n);
                    self.max = self.max.max(*n);
                }
                self.sum += *n;
                self.count += 1;
            }
            EvaluatedCellValue::Error(e) if !is_count => {
                self.err = Some(*e);
            }
            EvaluatedCellValue::Empty => {}
            other => {
                if is_count && !other.to_display_string().is_empty() {
                    self.count += 1;
                    self.sum += 1.0;
                }
            }
        }
    }

    fn present(&self) -> bool {
        self.count > 0 || self.err.is_some()
    }

    fn finish(&self, agg: PivotAggregation) -> f64 {
        if let Some(e) = self.err {
            return pivot_error_value(e);
        }
        if self.count == 0 {
            return 0.0;
        }
        match agg {
            PivotAggregation::Sum => self.sum,
            PivotAggregation::Average => self.sum / self.count as f64,
            PivotAggregation::Count => self.count as f64,
            PivotAggregation::Min => self.min,
            PivotAggregation::Max => self.max,
        }
    }
}

fn normalize_key(v: &EvaluatedCellValue) -> (String, String) {
    let disp = match v {
        EvaluatedCellValue::Number(n) => format_general_number(*n),
        EvaluatedCellValue::Empty => "(Blank)".to_string(),
        other => {
            let s = other.to_display_string();
            if s.is_empty() {
                "(Blank)".to_string()
            } else {
                s
            }
        }
    };
    let canon = disp.to_lowercase();
    (disp, canon)
}

fn populated_max_row(
    sheet: &super::workbook::SheetEngine,
    first_data_r: u32,
    max_r: u32,
    min_c: u32,
    max_c: u32,
) -> Option<u32> {
    let mut best: Option<u32> = None;
    for (&coord, raw) in sheet.raw_cells() {
        if raw.is_empty() {
            continue;
        }
        let r = coord.row();
        let c = coord.col();
        if r >= first_data_r && r <= max_r && c >= min_c && c <= max_c {
            best = Some(best.map_or(r, |cur| cur.max(r)));
        }
    }
    best
}

pub(crate) fn compute_simple_pivot(
    wb: &WorkbookEngine,
    sheet_name: &str,
    spec: &PivotSpec,
    limit: Duration,
) -> Result<PivotTableSummary, PivotError> {
    let Some(sheet) = wb.sheet(sheet_name) else {
        return Err(PivotError::NoSheet);
    };
    let start_time = Instant::now();
    let min_r = spec.range.start.row().min(spec.range.end.row());
    let raw_max_r = spec.range.start.row().max(spec.range.end.row());
    let min_c = spec.range.start.col().min(spec.range.end.col());
    let max_c = spec.range.start.col().max(spec.range.end.col());
    let width = (max_c - min_c + 1) as usize;
    if spec.row >= width || spec.value >= width || spec.col.is_some_and(|c| c >= width) {
        return Err(PivotError::InvalidSpec);
    }
    let first_data_r = if spec.header {
        min_r.saturating_add(1)
    } else {
        min_r
    };
    let max_r = if raw_max_r.saturating_sub(first_data_r) > 4096 {
        populated_max_row(sheet, first_data_r, raw_max_r, min_c, max_c)
    } else {
        Some(raw_max_r)
    };
    let mut row_keys: Vec<String> = Vec::new();
    let mut row_idx: HashMap<String, usize> = HashMap::new();
    let mut col_keys: Vec<String> = Vec::new();
    let mut col_idx: HashMap<String, usize> = HashMap::new();
    let mut cells: HashMap<(usize, usize), Accum> = HashMap::new();
    let mut row_acc: Vec<Accum> = Vec::new();
    let mut col_acc: Vec<Accum> = Vec::new();
    let mut grand = Accum::default();

    if spec.col.is_none() {
        col_keys.push("Total".to_string());
        col_idx.insert("total".to_string(), 0);
        col_acc.push(Accum::default());
    }

    if let Some(end_r) = max_r {
        for r in first_data_r..=end_r {
            if ((r - first_data_r) & 1023) == 0 && start_time.elapsed() > limit {
                return Err(PivotError::TimedOut);
            }
            let rv = wb.eval_cell_coord(sheet_name, r, min_c + spec.row as u32);
            let (r_disp, r_canon) = normalize_key(&rv);
            let ri = if let Some(&i) = row_idx.get(&r_canon) {
                i
            } else {
                let i = row_keys.len();
                row_keys.push(r_disp);
                row_idx.insert(r_canon, i);
                row_acc.push(Accum::default());
                i
            };
            let ci = if let Some(c_off) = spec.col {
                let cv = wb.eval_cell_coord(sheet_name, r, min_c + c_off as u32);
                let (c_disp, c_canon) = normalize_key(&cv);
                if let Some(&i) = col_idx.get(&c_canon) {
                    i
                } else {
                    let i = col_keys.len();
                    col_keys.push(c_disp);
                    col_idx.insert(c_canon, i);
                    col_acc.push(Accum::default());
                    i
                }
            } else {
                0
            };
            if row_keys.len().saturating_mul(col_keys.len()) > MAX_PIVOT_CELLS {
                return Err(PivotError::TooLarge);
            }
            let vv = wb.eval_cell_coord(sheet_name, r, min_c + spec.value as u32);
            cells.entry((ri, ci)).or_default().push(&vv, spec.agg);
            row_acc[ri].push(&vv, spec.agg);
            col_acc[ci].push(&vv, spec.agg);
            grand.push(&vv, spec.agg);
        }
    }

    let mut matrix = vec![vec![0.0; col_keys.len()]; row_keys.len()];
    for ((ri, ci), acc) in cells {
        matrix[ri][ci] = acc.finish(spec.agg);
    }
    Ok(PivotTableSummary {
        row_keys,
        column_keys: col_keys,
        matrix,
        row_totals: row_acc.iter().map(|a| a.finish(spec.agg)).collect(),
        column_totals: col_acc.iter().map(|a| a.finish(spec.agg)).collect(),
        grand_total: grand.finish(spec.agg),
    })
}

pub(crate) fn compute_dynamic_pivot(
    wb: &WorkbookEngine,
    sheet_name: &str,
    spec: &DynamicPivotSpec,
    limit: Duration,
) -> Result<DynamicPivotSummary, PivotError> {
    let Some(sheet) = wb.sheet(sheet_name) else {
        return Err(PivotError::NoSheet);
    };
    let start_time = Instant::now();
    let min_r = spec.range.start.row().min(spec.range.end.row());
    let raw_max_r = spec.range.start.row().max(spec.range.end.row());
    let min_c = spec.range.start.col().min(spec.range.end.col());
    let max_c = spec.range.start.col().max(spec.range.end.col());
    let width = (max_c - min_c + 1) as usize;
    if spec.value_fields.is_empty()
        || spec.row_fields.len() > MAX_PIVOT_FIELDS
        || spec.col_fields.len() > MAX_PIVOT_FIELDS
        || spec.filter_fields.len() > MAX_PIVOT_FIELDS
        || spec.value_fields.len() > MAX_PIVOT_FIELDS
    {
        return Err(PivotError::InvalidSpec);
    }
    for &c in spec
        .row_fields
        .iter()
        .chain(&spec.col_fields)
        .chain(&spec.filter_fields)
        .chain(spec.value_fields.iter().map(|(c, _)| c))
        .chain(spec.filters.iter().map(|f| &f.col_offset))
    {
        if c >= width {
            return Err(PivotError::InvalidSpec);
        }
    }

    let mut tracked_cols: Vec<usize> = spec
        .row_fields
        .iter()
        .chain(&spec.col_fields)
        .chain(&spec.filter_fields)
        .chain(spec.filters.iter().map(|f| &f.col_offset))
        .copied()
        .collect();
    tracked_cols.sort_unstable();
    tracked_cols.dedup();

    let mut all_items: BTreeMap<usize, Vec<String>> = BTreeMap::new();
    let mut all_seen: BTreeMap<usize, HashSet<String>> = BTreeMap::new();
    let mut avail_items: BTreeMap<usize, Vec<String>> = BTreeMap::new();
    let mut avail_seen: BTreeMap<usize, HashSet<String>> = BTreeMap::new();
    let mut field_blanks: BTreeMap<usize, bool> = BTreeMap::new();
    let mut avail_blanks: BTreeMap<usize, bool> = BTreeMap::new();
    for &c in &tracked_cols {
        all_items.insert(c, Vec::new());
        all_seen.insert(c, HashSet::new());
        avail_items.insert(c, Vec::new());
        avail_seen.insert(c, HashSet::new());
        field_blanks.insert(c, false);
        avail_blanks.insert(c, false);
    }

    let filter_sets: Vec<(usize, HashSet<String>, bool)> = spec
        .filters
        .iter()
        .map(|f| {
            (
                f.col_offset,
                f.allowed_values
                    .iter()
                    .map(|s| s.trim().to_lowercase())
                    .collect(),
                f.allow_blank,
            )
        })
        .collect();

    #[derive(Clone, Default)]
    struct SubGroup {
        tuple: Vec<String>,
        totals: Vec<Accum>,
        cells: HashMap<Vec<String>, Vec<Accum>>,
    }

    let mut row_tuples: Vec<Vec<String>> = Vec::new();
    let mut row_keys: Vec<Vec<String>> = Vec::new();
    let mut row_idx: HashMap<Vec<String>, usize> = HashMap::new();
    let mut col_tuples: Vec<Vec<String>> = Vec::new();
    let mut col_keys: Vec<Vec<String>> = Vec::new();
    let mut col_idx: HashMap<Vec<String>, usize> = HashMap::new();
    let n_vals = spec.value_fields.len();

    if spec.col_fields.is_empty() {
        col_tuples.push(vec!["Total".to_string()]);
        col_keys.push(vec!["total".to_string()]);
        col_idx.insert(vec!["total".to_string()], 0);
    }

    let mut cells: HashMap<(usize, usize), Vec<Accum>> = HashMap::new();
    let mut row_acc: Vec<Vec<Accum>> = Vec::new();
    let mut col_acc: Vec<Vec<Accum>> = vec![vec![Accum::default(); n_vals]; col_tuples.len()];
    let mut grand: Vec<Accum> = vec![Accum::default(); n_vals];
    let sub_levels = spec.row_fields.len().saturating_sub(1);
    let mut sub_maps: Vec<BTreeMap<Vec<String>, SubGroup>> =
        (0..sub_levels).map(|_| BTreeMap::new()).collect();
    let include_filtered = spec.include_filtered;
    let mut all_row_acc: BTreeMap<Vec<String>, Vec<Accum>> = BTreeMap::new();
    let mut all_col_acc: BTreeMap<Vec<String>, Vec<Accum>> = BTreeMap::new();
    let mut all_grand: Vec<Accum> = vec![Accum::default(); n_vals];
    let mut all_sub_maps: Vec<BTreeMap<Vec<String>, SubGroup>> =
        (0..sub_levels).map(|_| BTreeMap::new()).collect();

    let first_data_r = if spec.header {
        min_r.saturating_add(1)
    } else {
        min_r
    };
    let max_r = if raw_max_r.saturating_sub(first_data_r) > 4096 {
        populated_max_row(sheet, first_data_r, raw_max_r, min_c, max_c)
    } else {
        Some(raw_max_r)
    };

    if let Some(end_r) = max_r {
        for r in first_data_r..=end_r {
            if ((r - first_data_r) & 1023) == 0 && start_time.elapsed() > limit {
                return Err(PivotError::TimedOut);
            }
            let mut row_cache: HashMap<usize, (String, String, bool)> = HashMap::new();
            for &c in &tracked_cols {
                let v = wb.eval_cell_coord(sheet_name, r, min_c + c as u32);
                let is_blank = matches!(v, EvaluatedCellValue::Empty)
                    || matches!(&v, EvaluatedCellValue::Text(s) if s.is_empty());
                let (disp, canon) = normalize_key(&v);
                if is_blank {
                    *field_blanks.entry(c).or_default() = true;
                } else if all_seen
                    .get_mut(&c)
                    .is_some_and(|s| s.insert(canon.clone()))
                {
                    all_items.entry(c).or_default().push(disp.clone());
                }
                row_cache.insert(c, (disp, canon, is_blank));
            }

            let passes_except = |skip_col: Option<usize>| -> bool {
                for (fc, allowed, allow_blank) in &filter_sets {
                    if skip_col == Some(*fc) {
                        continue;
                    }
                    let (_, canon, is_blank) = &row_cache[fc];
                    if *is_blank {
                        if !*allow_blank {
                            return false;
                        }
                    } else if !allowed.contains(canon) {
                        return false;
                    }
                }
                true
            };

            for &c in &tracked_cols {
                if passes_except(Some(c)) {
                    let (disp, canon, is_blank) = &row_cache[&c];
                    if *is_blank {
                        *avail_blanks.entry(c).or_default() = true;
                    } else if avail_seen
                        .get_mut(&c)
                        .is_some_and(|s| s.insert(canon.clone()))
                    {
                        avail_items.entry(c).or_default().push(disp.clone());
                    }
                }
            }

            let passes = passes_except(None);
            if !passes && !include_filtered {
                continue;
            }

            let (r_disp, r_canon): (Vec<String>, Vec<String>) = if spec.row_fields.is_empty() {
                (vec!["Total".to_string()], vec!["total".to_string()])
            } else {
                spec.row_fields
                    .iter()
                    .map(|c| {
                        let (d, k, _) = &row_cache[c];
                        (d.clone(), k.clone())
                    })
                    .unzip()
            };
            let (c_disp, c_canon): (Vec<String>, Vec<String>) = if spec.col_fields.is_empty() {
                (vec!["Total".to_string()], vec!["total".to_string()])
            } else {
                spec.col_fields
                    .iter()
                    .map(|c| {
                        let (d, k, _) = &row_cache[c];
                        (d.clone(), k.clone())
                    })
                    .unzip()
            };

            let mut row_values: Vec<EvaluatedCellValue> = Vec::with_capacity(n_vals);
            for &(v_col, _) in &spec.value_fields {
                row_values.push(wb.eval_cell_coord(sheet_name, r, min_c + v_col as u32));
            }

            if include_filtered {
                let r_all = all_row_acc
                    .entry(r_canon.clone())
                    .or_insert_with(|| vec![Accum::default(); n_vals]);
                for (vi, &(_, agg)) in spec.value_fields.iter().enumerate() {
                    r_all[vi].push(&row_values[vi], agg);
                }
                let c_all = all_col_acc
                    .entry(c_canon.clone())
                    .or_insert_with(|| vec![Accum::default(); n_vals]);
                for (vi, &(_, agg)) in spec.value_fields.iter().enumerate() {
                    c_all[vi].push(&row_values[vi], agg);
                }
                for (vi, &(_, agg)) in spec.value_fields.iter().enumerate() {
                    all_grand[vi].push(&row_values[vi], agg);
                }
                for l in 0..sub_levels {
                    let prefix_disp = r_disp[..=l].to_vec();
                    let prefix_canon = r_canon[..=l].to_vec();
                    let group = all_sub_maps[l]
                        .entry(prefix_canon)
                        .or_insert_with(|| SubGroup {
                            tuple: prefix_disp,
                            totals: vec![Accum::default(); n_vals],
                            cells: HashMap::new(),
                        });
                    let cell = group
                        .cells
                        .entry(c_canon.clone())
                        .or_insert_with(|| vec![Accum::default(); n_vals]);
                    for (vi, &(_, agg)) in spec.value_fields.iter().enumerate() {
                        group.totals[vi].push(&row_values[vi], agg);
                        cell[vi].push(&row_values[vi], agg);
                    }
                }
            }
            if !passes {
                continue;
            }

            let ri = if let Some(&i) = row_idx.get(&r_canon) {
                i
            } else {
                let i = row_tuples.len();
                row_tuples.push(r_disp.clone());
                row_keys.push(r_canon.clone());
                row_idx.insert(r_canon.clone(), i);
                row_acc.push(vec![Accum::default(); n_vals]);
                i
            };

            let ci = if spec.col_fields.is_empty() {
                0
            } else if let Some(&i) = col_idx.get(&c_canon) {
                i
            } else {
                let i = col_tuples.len();
                col_tuples.push(c_disp.clone());
                col_keys.push(c_canon.clone());
                col_idx.insert(c_canon.clone(), i);
                col_acc.push(vec![Accum::default(); n_vals]);
                i
            };

            if row_tuples
                .len()
                .saturating_mul(col_tuples.len())
                .saturating_mul(n_vals)
                > MAX_PIVOT_CELLS
            {
                return Err(PivotError::TooLarge);
            }

            let cell_entry = cells
                .entry((ri, ci))
                .or_insert_with(|| vec![Accum::default(); n_vals]);
            for (vi, &(_, agg)) in spec.value_fields.iter().enumerate() {
                let vv = &row_values[vi];
                cell_entry[vi].push(vv, agg);
                row_acc[ri][vi].push(vv, agg);
                col_acc[ci][vi].push(vv, agg);
                grand[vi].push(vv, agg);
            }
            if !include_filtered {
                for l in 0..sub_levels {
                    let prefix_disp = r_disp[..=l].to_vec();
                    let prefix_canon = r_canon[..=l].to_vec();
                    let group = sub_maps[l].entry(prefix_canon).or_insert_with(|| SubGroup {
                        tuple: prefix_disp,
                        totals: vec![Accum::default(); n_vals],
                        cells: HashMap::new(),
                    });
                    let cell = group
                        .cells
                        .entry(c_canon.clone())
                        .or_insert_with(|| vec![Accum::default(); n_vals]);
                    for (vi, &(_, agg)) in spec.value_fields.iter().enumerate() {
                        group.totals[vi].push(&row_values[vi], agg);
                        cell[vi].push(&row_values[vi], agg);
                    }
                }
            }
        }
    }

    let mut values_matrix = vec![vec![vec![0.0; n_vals]; col_tuples.len()]; row_tuples.len()];
    let mut values_present = vec![vec![vec![false; n_vals]; col_tuples.len()]; row_tuples.len()];
    for ((ri, ci), accs) in cells {
        for (vi, &(_, agg)) in spec.value_fields.iter().enumerate() {
            values_matrix[ri][ci][vi] = accs[vi].finish(agg);
            values_present[ri][ci][vi] = accs[vi].present();
        }
    }
    let finish_accs = |accs: &[Accum]| -> Vec<f64> {
        accs.iter()
            .zip(&spec.value_fields)
            .map(|(a, &(_, agg))| a.finish(agg))
            .collect()
    };
    let present_accs = |accs: &[Accum]| -> Vec<bool> { accs.iter().map(Accum::present).collect() };
    let row_pairs: Vec<(Vec<f64>, Vec<bool>)> = (0..row_tuples.len())
        .map(|ri| {
            if include_filtered {
                all_row_acc
                    .get(&row_keys[ri])
                    .map(|accs| (finish_accs(accs), present_accs(accs)))
                    .unwrap_or_else(|| (vec![0.0; n_vals], vec![false; n_vals]))
            } else {
                (finish_accs(&row_acc[ri]), present_accs(&row_acc[ri]))
            }
        })
        .collect();
    let col_pairs: Vec<(Vec<f64>, Vec<bool>)> = (0..col_tuples.len())
        .map(|ci| {
            if include_filtered {
                all_col_acc
                    .get(&col_keys[ci])
                    .map(|accs| (finish_accs(accs), present_accs(accs)))
                    .unwrap_or_else(|| (vec![0.0; n_vals], vec![false; n_vals]))
            } else {
                (finish_accs(&col_acc[ci]), present_accs(&col_acc[ci]))
            }
        })
        .collect();
    let grand_src: &[Accum] = if include_filtered { &all_grand } else { &grand };
    let grand_totals = finish_accs(grand_src);
    let grand_totals_present = present_accs(grand_src);
    let row_totals: Vec<Vec<f64>> = row_pairs.iter().map(|(v, _)| v.clone()).collect();
    let row_totals_present: Vec<Vec<bool>> = row_pairs.iter().map(|(_, p)| p.clone()).collect();
    let col_totals: Vec<Vec<f64>> = col_pairs.iter().map(|(v, _)| v.clone()).collect();
    let col_totals_present: Vec<Vec<bool>> = col_pairs.iter().map(|(_, p)| p.clone()).collect();

    let mut row_subtotals: Vec<Vec<DynamicPivotSubtotal>> = Vec::with_capacity(sub_levels);
    for l in 0..sub_levels {
        let maps = if include_filtered {
            &all_sub_maps[l]
        } else {
            &sub_maps[l]
        };
        let groups: Vec<DynamicPivotSubtotal> = maps
            .values()
            .map(|group| {
                let cells: Vec<(Vec<f64>, Vec<bool>)> = col_keys
                    .iter()
                    .map(|ck| {
                        group
                            .cells
                            .get(ck)
                            .map(|accs| (finish_accs(accs), present_accs(accs)))
                            .unwrap_or_else(|| (vec![0.0; n_vals], vec![false; n_vals]))
                    })
                    .collect();
                DynamicPivotSubtotal {
                    tuple: group.tuple.clone(),
                    matrix: cells.iter().map(|(v, _)| v.clone()).collect(),
                    matrix_present: cells.iter().map(|(_, p)| p.clone()).collect(),
                    totals: finish_accs(&group.totals),
                    totals_present: present_accs(&group.totals),
                }
            })
            .collect();
        row_subtotals.push(groups);
    }

    Ok(DynamicPivotSummary {
        row_tuples,
        col_tuples,
        values_matrix,
        values_present,
        row_totals,
        row_totals_present,
        col_totals,
        col_totals_present,
        grand_totals,
        grand_totals_present,
        row_subtotals,
        field_items: all_items,
        available_field_items: avail_items,
        field_blanks,
        available_field_blanks: avail_blanks,
    })
}
