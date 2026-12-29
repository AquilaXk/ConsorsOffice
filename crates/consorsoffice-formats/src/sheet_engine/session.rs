//! Stateful spreadsheet recalculation sessions (`RecalcSession`) backed by `xlsx6`.

use std::collections::{HashMap, HashSet};
use std::fmt;
use std::time::{Duration, Instant};

use crate::{CellBox, CellValueKind, ConsorsOfficeError, DefinedName, SheetRules, SheetTable};

use super::axis::{AxisBudget, AxisEdit, AxisEditReport, SheetChange};
use super::names_pivots::{NameIssue, PivotTableDef};
use super::rules::{CellVisual, RuleRuntime, Verdict};
use super::types::{
    EvaluatedCellValue, FormulaError, PackedCellCoordinate, SheetCellMeta, SheetLock, SpillArea,
    TypedCellChange, WorkbookMeta, MAX_EVAL_TIME,
};
use super::workbook::WorkbookEngine;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Budget {
    pub max_edges: usize,
    pub max_graph_bytes: usize,
    pub max_bytes: usize,
    pub max_time: Duration,
}

impl Default for Budget {
    fn default() -> Self {
        Self {
            max_edges: 8_000_000,
            max_graph_bytes: 256 << 20,
            max_bytes: 512 << 20,
            max_time: MAX_EVAL_TIME,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Footprint {
    pub cells: usize,
    pub raw_bytes: usize,
    pub edges: usize,
    pub graph_bytes: usize,
    pub ast_bytes: usize,
    pub rule_bytes: usize,
    pub spill_bytes: usize,
    pub memo_bytes: usize,
    pub dynamic_bytes: usize,
}

impl Footprint {
    pub fn total_bytes(&self) -> usize {
        self.raw_bytes
            .saturating_add(self.graph_bytes)
            .saturating_add(self.ast_bytes)
            .saturating_add(self.rule_bytes)
            .saturating_add(self.spill_bytes)
            .saturating_add(self.memo_bytes)
            .saturating_add(self.dynamic_bytes)
    }
}

#[derive(Debug)]
pub enum RecalcError {
    Invalid(ConsorsOfficeError),
    OverBudget,
}

impl fmt::Display for RecalcError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Invalid(err) => err.fmt(f),
            Self::OverBudget => f.write_str("의존 그래프가 허용 크기를 넘었습니다."),
        }
    }
}

impl std::error::Error for RecalcError {}

impl From<ConsorsOfficeError> for RecalcError {
    fn from(err: ConsorsOfficeError) -> Self {
        Self::Invalid(err)
    }
}

impl From<RecalcError> for ConsorsOfficeError {
    fn from(err: RecalcError) -> Self {
        match err {
            RecalcError::Invalid(e) => e,
            RecalcError::OverBudget => ConsorsOfficeError::ResourceBudgetExceeded(
                "의존 그래프가 허용 크기를 넘었습니다.".to_string(),
            ),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CellChange {
    pub sheet: String,
    pub coord: PackedCellCoordinate,
    pub raw: String,
}

#[derive(Debug, Clone, PartialEq)]
pub struct ChangedCell {
    pub sheet: usize,
    pub coord: PackedCellCoordinate,
    pub value: EvaluatedCellValue,
    pub hyperlink: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ChangedSpill {
    pub sheet: usize,
    pub anchor: PackedCellCoordinate,
    pub rows: usize,
    pub cols: usize,
    pub blocked: bool,
}

#[derive(Debug, Clone, Default)]
pub struct RecalcOutcome {
    pub changed: Vec<ChangedCell>,
    pub circular: bool,
    pub timed_out: bool,
    pub pending: usize,
    pub recomputed: usize,
    pub spills: Vec<ChangedSpill>,
    pub formula_links: Vec<(usize, PackedCellCoordinate)>,
    pub has_hyperlink_formulas: bool,
}

/// Conditional formatting visual updates per sheet after a recalculation.
#[derive(Debug, Clone, Default)]
pub struct RuleUpdates {
    pub changed: Vec<(usize, Vec<CellVisual>)>,
    pub dropped: Vec<usize>,
}

/// Counts direct cell/range/name reference edges inside a formula string in O(len).
fn count_formula_edges(raw: &str) -> usize {
    let Some(body) = raw.strip_prefix('=') else {
        return 0;
    };
    let bytes = body.as_bytes();
    let mut i = 0usize;
    let mut edges = 0usize;
    let mut in_dq = false;
    let mut in_sq = false;
    while i < bytes.len() {
        let b = bytes[i];
        if b == b'"' && !in_sq {
            in_dq = !in_dq;
            i += 1;
            continue;
        }
        if b == b'\'' && !in_dq {
            in_sq = !in_sq;
            i += 1;
            continue;
        }
        if !in_dq && !in_sq && (b == b'$' || b.is_ascii_alphabetic()) {
            let start = i;
            if b == b'$' {
                i += 1;
            }
            let alpha_start = i;
            while i < bytes.len() && bytes[i].is_ascii_alphabetic() {
                i += 1;
            }
            let alpha_len = i - alpha_start;
            if (1..=3).contains(&alpha_len) {
                if i < bytes.len() && bytes[i] == b'$' {
                    i += 1;
                }
                let digit_start = i;
                while i < bytes.len() && bytes[i].is_ascii_digit() {
                    i += 1;
                }
                if i > digit_start
                    && (i >= bytes.len() || (!bytes[i].is_ascii_alphanumeric() && bytes[i] != b'('))
                {
                    edges += 1;
                    // Skip `:B2` end of range so one range counts as 1 edge.
                    if i < bytes.len() && bytes[i] == b':' {
                        i += 1;
                        while i < bytes.len()
                            && (bytes[i].is_ascii_alphanumeric() || bytes[i] == b'$')
                        {
                            i += 1;
                        }
                    }
                    continue;
                }
            }
            i = start + 1;
            continue;
        }
        i += 1;
    }
    edges
}

#[inline]
fn is_hyperlink_formula(raw: &str) -> bool {
    let trimmed = raw.trim_start();
    trimmed.len() >= 11 && trimmed.as_bytes()[..11].eq_ignore_ascii_case(b"=HYPERLINK(")
}

#[inline]
fn is_formula_cell(raw: &str, kind: Option<CellValueKind>) -> bool {
    matches!(kind, Some(CellValueKind::Formula)) || (kind.is_none() && raw.starts_with('='))
}

fn eval_static_cell_value(raw: &str, kind: Option<CellValueKind>) -> EvaluatedCellValue {
    match super::workbook::raw_to_cell_input(raw, kind) {
        xlsx6::edit::CellInput::Clear => EvaluatedCellValue::Empty,
        xlsx6::edit::CellInput::Value(v) => EvaluatedCellValue::from_xlsx6(v),
        xlsx6::edit::CellInput::Formula(_) => EvaluatedCellValue::Empty,
    }
}

/// Stateful recalculation session keeping workbook cells, previous values, and conditional rules.
pub struct RecalcSession {
    wb: WorkbookEngine,
    budget: Budget,
    prev_values: Vec<HashMap<PackedCellCoordinate, EvaluatedCellValue>>,
    rules: HashMap<usize, RuleRuntime>,
    /// Incrementally maintained footprint counters avoiding O(N) full-workbook scans on `apply_typed`.
    cell_count: usize,
    raw_bytes: usize,
    formula_edges: usize,
    formula_bytes: usize,
    formula_cells: Vec<HashSet<PackedCellCoordinate>>,
    hyperlink_cells: Vec<HashSet<PackedCellCoordinate>>,
    dirty_cells: Vec<HashSet<PackedCellCoordinate>>,
    prev_spill_ghosts: Vec<HashSet<PackedCellCoordinate>>,
    full_recalc_needed: bool,
    last_recalc_scanned_cells: usize,
}

impl RecalcSession {
    pub fn new(wb: WorkbookEngine) -> Result<Self, RecalcError> {
        Self::with_budget(wb, Budget::default())
    }

    pub fn with_budget(wb: WorkbookEngine, budget: Budget) -> Result<Self, RecalcError> {
        let n_sheets = wb.sheets.len();
        let mut session = Self {
            wb,
            budget,
            prev_values: vec![HashMap::new(); n_sheets],
            rules: HashMap::new(),
            cell_count: 0,
            raw_bytes: 0,
            formula_edges: 0,
            formula_bytes: 0,
            formula_cells: vec![HashSet::new(); n_sheets],
            hyperlink_cells: vec![HashSet::new(); n_sheets],
            dirty_cells: vec![HashSet::new(); n_sheets],
            prev_spill_ghosts: vec![HashSet::new(); n_sheets],
            full_recalc_needed: true,
            last_recalc_scanned_cells: 0,
        };
        session.resync_counters();
        if session.footprint().total_bytes() > budget.max_bytes {
            return Err(RecalcError::OverBudget);
        }
        Ok(session)
    }

    fn resync_counters(&mut self) {
        let n_sheets = self.wb.sheets.len();
        self.prev_values.resize_with(n_sheets, HashMap::new);
        self.formula_cells = vec![HashSet::new(); n_sheets];
        self.hyperlink_cells = vec![HashSet::new(); n_sheets];
        self.dirty_cells.resize_with(n_sheets, HashSet::new);
        self.prev_spill_ghosts.resize_with(n_sheets, HashSet::new);
        self.cell_count = self.wb.raw_cell_count();
        self.raw_bytes = self.wb.raw_bytes_total();
        let (mut edges, mut formula_bytes) = (0usize, 0usize);
        for (s_idx, sh) in self.wb.sheets.iter().enumerate() {
            for (&coord, raw) in &sh.cells {
                let kind = sh.explicit_kinds.get(&coord).copied();
                if raw.starts_with('=') {
                    edges = edges.saturating_add(count_formula_edges(raw));
                    formula_bytes = formula_bytes.saturating_add(raw.len());
                }
                if is_formula_cell(raw, kind) {
                    self.formula_cells[s_idx].insert(coord);
                }
                if is_hyperlink_formula(raw) {
                    self.hyperlink_cells[s_idx].insert(coord);
                }
            }
        }
        self.formula_edges = edges;
        self.formula_bytes = formula_bytes;
    }

    pub fn workbook(&self) -> &WorkbookEngine {
        &self.wb
    }

    /// Forks this session for a non-mutating DAG dry-run under `max_time` so the live session
    /// lock can be dropped before evaluation.
    pub fn fork_for_dry_run(&self, max_time: Duration) -> Self {
        let mut budget = self.budget;
        budget.max_time = max_time;
        Self {
            wb: self.wb.clone(),
            budget,
            prev_values: self.prev_values.clone(),
            rules: HashMap::new(),
            cell_count: self.cell_count,
            raw_bytes: self.raw_bytes,
            formula_edges: self.formula_edges,
            formula_bytes: self.formula_bytes,
            formula_cells: self.formula_cells.clone(),
            hyperlink_cells: self.hyperlink_cells.clone(),
            dirty_cells: self.dirty_cells.clone(),
            prev_spill_ghosts: self.prev_spill_ghosts.clone(),
            full_recalc_needed: self.full_recalc_needed,
            last_recalc_scanned_cells: 0,
        }
    }

    /// Adds a new sheet to the session, synchronizing per-sheet tracking tables.
    pub fn add_sheet(&mut self, name: &str) -> Result<usize, RecalcError> {
        self.wb.try_add_sheet(name)?;
        let idx = self.wb.sheets.len().saturating_sub(1);
        self.prev_values.push(HashMap::new());
        self.formula_cells.push(HashSet::new());
        self.hyperlink_cells.push(HashSet::new());
        self.dirty_cells.push(HashSet::new());
        self.prev_spill_ghosts.push(HashSet::new());
        Ok(idx)
    }

    /// Removes the most recently added sheet if its index matches `expected_idx`,
    /// preserving atomic rollback when a follow-up batch apply fails.
    pub fn pop_added_sheet(&mut self, expected_idx: usize) {
        if self.wb.sheets.len() != expected_idx.saturating_add(1) {
            return;
        }
        let _ = self.wb.pop_sheet();
        let _ = self.prev_values.pop();
        let _ = self.formula_cells.pop();
        let _ = self.hyperlink_cells.pop();
        let _ = self.dirty_cells.pop();
        let _ = self.prev_spill_ghosts.pop();
        let _ = self.rules.remove(&expected_idx);
    }

    /// Pre-validates whether applying `changes` (assumed deduplicated per `(sheet, coord)`)
    /// would stay within the session's footprint budget, without mutating the workbook.
    pub fn check_typed_changes_budget(
        &self,
        changes: &[TypedCellChange],
    ) -> Result<(), RecalcError> {
        let mut cell_count = self.cell_count;
        let mut raw_bytes = self.raw_bytes;
        let mut formula_edges = self.formula_edges;
        let mut formula_bytes = self.formula_bytes;
        for ch in changes {
            if let Some(s_idx) = self.wb.sheet_index(&ch.sheet) {
                if let Some(old_raw) = self.wb.sheets[s_idx].cells.get(&ch.coord) {
                    cell_count = cell_count.saturating_sub(1);
                    raw_bytes = raw_bytes.saturating_sub(old_raw.len());
                    if old_raw.starts_with('=') {
                        formula_edges = formula_edges.saturating_sub(count_formula_edges(old_raw));
                        formula_bytes = formula_bytes.saturating_sub(old_raw.len());
                    }
                }
            }
            if !ch.raw.is_empty() {
                cell_count = cell_count.saturating_add(1);
                raw_bytes = raw_bytes.saturating_add(ch.raw.len());
                if ch.raw.starts_with('=') {
                    formula_edges = formula_edges.saturating_add(count_formula_edges(&ch.raw));
                    formula_bytes = formula_bytes.saturating_add(ch.raw.len());
                }
            }
        }
        let rule_bytes: usize = self.rules.values().map(RuleRuntime::heap_bytes).sum();
        let graph_bytes = formula_edges.saturating_mul(8);
        let projected = Footprint {
            cells: cell_count,
            raw_bytes,
            edges: formula_edges,
            graph_bytes,
            ast_bytes: formula_bytes,
            rule_bytes,
            spill_bytes: 0,
            memo_bytes: 0,
            dynamic_bytes: 0,
        };
        if projected.total_bytes() > self.budget.max_bytes
            || projected.edges > self.budget.max_edges
            || projected.graph_bytes > self.budget.max_graph_bytes
        {
            return Err(RecalcError::OverBudget);
        }
        Ok(())
    }

    /// Last evaluated value of `(sheet_idx, coord)` prior to the next recalculation, if cached.
    pub fn prev_value(
        &self,
        sheet_idx: usize,
        coord: PackedCellCoordinate,
    ) -> Option<&EvaluatedCellValue> {
        self.prev_values.get(sheet_idx)?.get(&coord)
    }

    /// Deterministic count of cell entries inspected during the last `recalculate()` call.
    pub fn last_recalc_scanned_cells(&self) -> usize {
        self.last_recalc_scanned_cells
    }

    /// Deterministic count of `(rule, cell)` evaluations from the last CF update on `sheet`.
    pub fn rule_last_eval_cell_visits(&self, sheet: &str) -> Option<usize> {
        let idx = self.wb.sheet_index(sheet)?;
        Some(self.rules.get(&idx)?.last_eval_cell_visits())
    }

    pub fn sheet_names(&self) -> impl Iterator<Item = &str> {
        self.wb.sheets.iter().map(|s| s.name.as_str())
    }

    pub fn sheet_name(&self, idx: usize) -> Option<&str> {
        self.wb.sheets.get(idx).map(|s| s.name.as_str())
    }

    pub fn sheet_count(&self) -> usize {
        self.wb.sheets.len()
    }

    pub fn sheet_at(&self, idx: usize) -> Option<&super::workbook::SheetEngine> {
        self.wb.sheets.get(idx)
    }

    pub fn footprint(&self) -> Footprint {
        let rule_bytes: usize = self.rules.values().map(RuleRuntime::heap_bytes).sum();
        let graph_bytes = self.formula_edges.saturating_mul(8);
        Footprint {
            cells: self.cell_count,
            raw_bytes: self.raw_bytes,
            edges: self.formula_edges,
            graph_bytes,
            ast_bytes: self.formula_bytes,
            rule_bytes,
            spill_bytes: 0,
            memo_bytes: 0,
            dynamic_bytes: 0,
        }
    }

    fn check_budget(&self) -> Result<(), RecalcError> {
        let fp = self.footprint();
        if fp.total_bytes() > self.budget.max_bytes
            || fp.edges > self.budget.max_edges
            || fp.graph_bytes > self.budget.max_graph_bytes
        {
            return Err(RecalcError::OverBudget);
        }
        Ok(())
    }

    pub fn apply(&mut self, changes: &[CellChange]) -> Result<(), RecalcError> {
        let typed: Vec<TypedCellChange> = changes
            .iter()
            .map(|c| TypedCellChange {
                sheet: c.sheet.clone(),
                coord: c.coord,
                raw: c.raw.clone(),
                kind: None,
                phonetic: None,
            })
            .collect();
        self.apply_typed(&typed)
    }

    pub fn apply_typed(&mut self, changes: &[TypedCellChange]) -> Result<(), RecalcError> {
        let n_sheets = self.wb.sheets.len();
        if self.formula_cells.len() != n_sheets {
            self.resync_counters();
        }
        for ch in changes {
            let Some(s_idx) = self.wb.sheet_index(&ch.sheet) else {
                return Err(RecalcError::Invalid(ConsorsOfficeError::InvalidArgument(
                    format!("시트를 찾을 수 없습니다: {}", ch.sheet),
                )));
            };
            let sh = &mut self.wb.sheets[s_idx];
            if let Some(old_raw) = sh.cells.get(&ch.coord) {
                self.cell_count = self.cell_count.saturating_sub(1);
                self.raw_bytes = self.raw_bytes.saturating_sub(old_raw.len());
                if old_raw.starts_with('=') {
                    self.formula_edges = self
                        .formula_edges
                        .saturating_sub(count_formula_edges(old_raw));
                    self.formula_bytes = self.formula_bytes.saturating_sub(old_raw.len());
                }
                self.formula_cells[s_idx].remove(&ch.coord);
                self.hyperlink_cells[s_idx].remove(&ch.coord);
            }
            sh.set_cell_typed_with_phonetic_coord(
                ch.coord,
                ch.raw.clone(),
                ch.kind,
                ch.phonetic.as_deref(),
            );
            if !ch.raw.is_empty() {
                self.cell_count = self.cell_count.saturating_add(1);
                self.raw_bytes = self.raw_bytes.saturating_add(ch.raw.len());
                if ch.raw.starts_with('=') {
                    self.formula_edges = self
                        .formula_edges
                        .saturating_add(count_formula_edges(&ch.raw));
                    self.formula_bytes = self.formula_bytes.saturating_add(ch.raw.len());
                }
                if is_formula_cell(&ch.raw, ch.kind) {
                    self.formula_cells[s_idx].insert(ch.coord);
                }
                if is_hyperlink_formula(&ch.raw) {
                    self.hyperlink_cells[s_idx].insert(ch.coord);
                }
            }
            self.dirty_cells[s_idx].insert(ch.coord);
        }
        if !changes.is_empty() {
            self.wb.invalidate_cache();
        }
        self.check_budget()?;
        Ok(())
    }

    pub fn recalculate(&mut self) -> RecalcOutcome {
        let mut changed = Vec::new();
        let mut formula_links = Vec::new();
        let mut has_hyperlink_formulas = false;
        self.last_recalc_scanned_cells = 0;

        let n_sheets = self.wb.sheets.len();
        if self.prev_values.len() != n_sheets || self.formula_cells.len() != n_sheets {
            self.resync_counters();
            self.full_recalc_needed = true;
        }

        for (s_idx, links) in self.hyperlink_cells.iter().enumerate() {
            if !links.is_empty() {
                has_hyperlink_formulas = true;
                for &coord in links {
                    formula_links.push((s_idx, coord));
                }
            }
        }

        let has_any_formulas = self.formula_cells.iter().any(|s| !s.is_empty());
        let has_any_prev_spills = self.prev_spill_ghosts.iter().any(|s| !s.is_empty());

        if !has_any_formulas && !has_any_prev_spills {
            // Fast path: static workbook with zero formulas and zero spills -> O(dirty) in-place update.
            for s_idx in 0..n_sheets {
                let prev = &mut self.prev_values[s_idx];
                let sh = &self.wb.sheets[s_idx];
                if self.full_recalc_needed {
                    self.last_recalc_scanned_cells += sh.cells.len();
                    for (&coord, raw) in &sh.cells {
                        let kind = sh.explicit_kinds.get(&coord).copied();
                        prev.insert(coord, eval_static_cell_value(raw, kind));
                    }
                    let stale: Vec<PackedCellCoordinate> = prev
                        .keys()
                        .copied()
                        .filter(|c| !sh.cells.contains_key(c))
                        .collect();
                    for coord in stale {
                        prev.remove(&coord);
                        changed.push(ChangedCell {
                            sheet: s_idx,
                            coord,
                            value: EvaluatedCellValue::Empty,
                            hyperlink: false,
                        });
                    }
                } else {
                    let dirty = std::mem::take(&mut self.dirty_cells[s_idx]);
                    self.last_recalc_scanned_cells += dirty.len();
                    for coord in dirty {
                        if let Some(raw) = sh.cells.get(&coord) {
                            let kind = sh.explicit_kinds.get(&coord).copied();
                            prev.insert(coord, eval_static_cell_value(raw, kind));
                        } else if prev.remove(&coord).is_some() {
                            changed.push(ChangedCell {
                                sheet: s_idx,
                                coord,
                                value: EvaluatedCellValue::Empty,
                                hyperlink: false,
                            });
                        }
                    }
                }
                self.dirty_cells[s_idx].clear();
            }
            self.full_recalc_needed = false;
            changed.sort_by_key(|c| (c.sheet, c.coord.row(), c.coord.col()));
            let recomputed = changed.len();
            return RecalcOutcome {
                changed,
                circular: false,
                timed_out: false,
                pending: 0,
                recomputed,
                spills: Vec::new(),
                formula_links,
                has_hyperlink_formulas,
            };
        }

        let (eng, timed_out, unreached, mut circular, spill_areas, _spill_rects) =
            self.wb.evaluate_cooperative_within(self.budget.max_time);
        let pending = unreached.len();

        // Index new spill ghosts per sheet.
        let mut new_spills_by_sheet: Vec<HashMap<PackedCellCoordinate, EvaluatedCellValue>> =
            vec![HashMap::new(); n_sheets];
        for spill in &spill_areas {
            if spill.blocked {
                continue;
            }
            let Some(s_idx) = self.wb.sheet_index(&spill.sheet) else {
                continue;
            };
            let map = &mut new_spills_by_sheet[s_idx];
            for dr in 0..spill.rows {
                for dc in 0..spill.cols {
                    if dr == 0 && dc == 0 {
                        continue;
                    }
                    let Ok(ghost) = PackedCellCoordinate::new(
                        spill.anchor.row().saturating_add(dr as u32),
                        spill.anchor.col().saturating_add(dc as u32),
                    ) else {
                        continue;
                    };
                    let val = spill
                        .values
                        .get(dr * spill.cols + dc)
                        .cloned()
                        .unwrap_or(EvaluatedCellValue::Empty);
                    map.insert(ghost, val);
                }
            }
        }

        for (s_idx, new_spills) in new_spills_by_sheet.iter().enumerate() {
            let sid = xlsx6::grid::SheetId(s_idx as u16);
            let prev = &mut self.prev_values[s_idx];
            let sh = &self.wb.sheets[s_idx];
            let old_spills = std::mem::take(&mut self.prev_spill_ghosts[s_idx]);
            let dirty = std::mem::take(&mut self.dirty_cells[s_idx]);

            if self.full_recalc_needed {
                self.last_recalc_scanned_cells += sh.cells.len() + new_spills.len();
                for (&coord, raw) in &sh.cells {
                    if unreached.contains(&(s_idx, coord)) {
                        continue;
                    }
                    let val = match coord.to_xlsx6_addr() {
                        Ok(addr) => EvaluatedCellValue::from_xlsx6(eng.get_value(sid, addr)),
                        Err(_) => EvaluatedCellValue::Error(FormulaError::Ref),
                    };
                    if matches!(val, EvaluatedCellValue::Error(FormulaError::Cycle)) {
                        circular = true;
                    }
                    let is_formula = raw.starts_with('=');
                    let is_link = self.hyperlink_cells[s_idx].contains(&coord);
                    if is_formula && prev.get(&coord) != Some(&val) {
                        changed.push(ChangedCell {
                            sheet: s_idx,
                            coord,
                            value: val.clone(),
                            hyperlink: is_link,
                        });
                    }
                    prev.insert(coord, val);
                }
                for (&ghost, val) in new_spills {
                    if prev.get(&ghost) != Some(val) {
                        changed.push(ChangedCell {
                            sheet: s_idx,
                            coord: ghost,
                            value: val.clone(),
                            hyperlink: false,
                        });
                    }
                    prev.insert(ghost, val.clone());
                }
                let stale: Vec<PackedCellCoordinate> = prev
                    .keys()
                    .copied()
                    .filter(|c| {
                        !sh.cells.contains_key(c)
                            && !new_spills.contains_key(c)
                            && !unreached.contains(&(s_idx, *c))
                    })
                    .collect();
                for coord in stale {
                    prev.remove(&coord);
                    changed.push(ChangedCell {
                        sheet: s_idx,
                        coord,
                        value: EvaluatedCellValue::Empty,
                        hyperlink: false,
                    });
                }
            } else {
                // Incremental in-place update: inspect ONLY dirty cells, formula cells, and spill ghosts.
                let mut to_check: HashSet<PackedCellCoordinate> = HashSet::with_capacity(
                    dirty.len() + self.formula_cells[s_idx].len() + old_spills.len(),
                );
                to_check.extend(dirty);
                to_check.extend(self.formula_cells[s_idx].iter().copied());
                to_check.extend(old_spills);
                self.last_recalc_scanned_cells += to_check.len() + new_spills.len();

                for coord in to_check {
                    if unreached.contains(&(s_idx, coord)) {
                        continue;
                    }
                    if let Some(raw) = sh.cells.get(&coord) {
                        let val = match coord.to_xlsx6_addr() {
                            Ok(addr) => EvaluatedCellValue::from_xlsx6(eng.get_value(sid, addr)),
                            Err(_) => EvaluatedCellValue::Error(FormulaError::Ref),
                        };
                        if matches!(val, EvaluatedCellValue::Error(FormulaError::Cycle)) {
                            circular = true;
                        }
                        let is_formula = raw.starts_with('=');
                        let is_link = self.hyperlink_cells[s_idx].contains(&coord);
                        if is_formula && prev.get(&coord) != Some(&val) {
                            changed.push(ChangedCell {
                                sheet: s_idx,
                                coord,
                                value: val.clone(),
                                hyperlink: is_link,
                            });
                        }
                        prev.insert(coord, val);
                    } else if !new_spills.contains_key(&coord) && prev.remove(&coord).is_some() {
                        changed.push(ChangedCell {
                            sheet: s_idx,
                            coord,
                            value: EvaluatedCellValue::Empty,
                            hyperlink: false,
                        });
                    }
                }
                for (&ghost, val) in new_spills {
                    if prev.get(&ghost) != Some(val) {
                        changed.push(ChangedCell {
                            sheet: s_idx,
                            coord: ghost,
                            value: val.clone(),
                            hyperlink: false,
                        });
                    }
                    prev.insert(ghost, val.clone());
                }
            }
            self.prev_spill_ghosts[s_idx] = new_spills.keys().copied().collect();
        }
        self.full_recalc_needed = false;
        changed.sort_by_key(|c| (c.sheet, c.coord.row(), c.coord.col()));
        let recomputed = changed.len();
        let spills: Vec<ChangedSpill> = spill_areas
            .into_iter()
            .filter_map(|s| {
                let sheet_idx = self.wb.sheet_index(&s.sheet)?;
                Some(ChangedSpill {
                    sheet: sheet_idx,
                    anchor: s.anchor,
                    rows: s.rows,
                    cols: s.cols,
                    blocked: s.blocked,
                })
            })
            .collect();
        RecalcOutcome {
            changed,
            circular,
            timed_out,
            pending,
            recomputed,
            spills,
            formula_links,
            has_hyperlink_formulas,
        }
    }

    pub fn sheet_values(&self, sheet: &str) -> HashMap<PackedCellCoordinate, EvaluatedCellValue> {
        self.wb.recalculate_sheet_values(sheet)
    }

    pub fn spill_areas(&self) -> Vec<SpillArea> {
        self.wb.collect_spill_areas()
    }

    pub fn set_rules(
        &mut self,
        sheet: &str,
        rules: SheetRules,
    ) -> Result<Vec<CellVisual>, RecalcError> {
        let Some(idx) = self.wb.sheet_index(sheet) else {
            return Err(RecalcError::Invalid(ConsorsOfficeError::InvalidArgument(
                format!("시트를 찾을 수 없습니다: {sheet}"),
            )));
        };
        let mut rt = RuleRuntime::new(rules);
        let (visuals, _) =
            rt.evaluate_all(&self.wb, sheet, Some(Instant::now() + self.budget.max_time));
        let prev = self.rules.insert(idx, rt);
        if let Err(err) = self.check_budget() {
            match prev {
                Some(old) => {
                    self.rules.insert(idx, old);
                }
                None => {
                    self.rules.remove(&idx);
                }
            }
            return Err(err);
        }
        Ok(visuals)
    }

    pub fn rule_updates_typed(
        &mut self,
        changes: &[TypedCellChange],
        outcome: &RecalcOutcome,
    ) -> RuleUpdates {
        if self.rules.is_empty() {
            return RuleUpdates::default();
        }
        let mut touched_by_sheet: HashMap<usize, Vec<PackedCellCoordinate>> = HashMap::new();
        for ch in changes {
            if let Some(s_idx) = self.wb.sheet_index(&ch.sheet) {
                touched_by_sheet.entry(s_idx).or_default().push(ch.coord);
            }
        }
        for c in &outcome.changed {
            touched_by_sheet.entry(c.sheet).or_default().push(c.coord);
        }
        let any_workbook_change = !changes.is_empty() || !outcome.changed.is_empty();
        let mut changed = Vec::new();
        let deadline = Instant::now() + self.budget.max_time;
        let indices: Vec<usize> = self.rules.keys().copied().collect();
        for idx in indices {
            let Some(name) = self.wb.sheets.get(idx).map(|s| s.name.clone()) else {
                continue;
            };
            let touched = touched_by_sheet.get(&idx).map(Vec::as_slice).unwrap_or(&[]);
            if let Some(rt) = self.rules.get_mut(&idx) {
                let (delta, _) = rt.evaluate_delta(
                    &self.wb,
                    &name,
                    touched,
                    any_workbook_change,
                    Some(deadline),
                );
                if !delta.is_empty() {
                    changed.push((idx, delta));
                }
            }
        }
        changed.sort_by_key(|(idx, _)| *idx);
        RuleUpdates {
            changed,
            dropped: Vec::new(),
        }
    }

    pub fn validate(
        &self,
        sheet: &str,
        coord: PackedCellCoordinate,
        raw: &str,
    ) -> Result<Verdict, ConsorsOfficeError> {
        let Some(idx) = self.wb.sheet_index(sheet) else {
            return Err(ConsorsOfficeError::InvalidArgument(format!(
                "시트를 찾을 수 없습니다: {sheet}"
            )));
        };
        let Some(rt) = self.rules.get(&idx) else {
            return Ok(Verdict::Valid);
        };
        Ok(super::rules::validate_input_on_sheet(
            &self.wb,
            sheet,
            coord,
            raw,
            &rt.validations,
        ))
    }

    pub fn set_names_lenient(
        &mut self,
        defs: &[DefinedName],
    ) -> Result<Vec<(usize, NameIssue)>, RecalcError> {
        let issues = self.wb.set_names_lenient(defs);
        self.full_recalc_needed = true;
        self.check_budget()?;
        Ok(issues)
    }

    pub fn set_sheet_lock(
        &mut self,
        sheet: &str,
        lock: Option<SheetLock>,
    ) -> Result<(), RecalcError> {
        let Some(sh) = self.wb.sheet_mut(sheet) else {
            return Err(RecalcError::Invalid(ConsorsOfficeError::InvalidArgument(
                format!("시트를 찾을 수 없습니다: {sheet}"),
            )));
        };
        sh.set_spill_lock(lock);
        Ok(())
    }

    pub fn set_sheet_merges(
        &mut self,
        sheet: &str,
        merges: Vec<CellBox>,
    ) -> Result<(), RecalcError> {
        let Some(sh) = self.wb.sheet_mut(sheet) else {
            return Err(RecalcError::Invalid(ConsorsOfficeError::InvalidArgument(
                format!("시트를 찾을 수 없습니다: {sheet}"),
            )));
        };
        sh.set_spill_merges(merges);
        Ok(())
    }

    pub fn set_sheet_tables(
        &mut self,
        sheet: &str,
        tables: Vec<CellBox>,
    ) -> Result<(), RecalcError> {
        let Some(sh) = self.wb.sheet_mut(sheet) else {
            return Err(RecalcError::Invalid(ConsorsOfficeError::InvalidArgument(
                format!("시트를 찾을 수 없습니다: {sheet}"),
            )));
        };
        sh.set_spill_tables(tables);
        Ok(())
    }

    pub fn set_sheet_table_defs(
        &mut self,
        sheet: &str,
        tables: Vec<SheetTable>,
    ) -> Result<(), RecalcError> {
        let changed = self.wb.tables_of(sheet) != tables.as_slice();
        self.wb.set_tables(sheet, tables)?;
        if changed {
            for (s_idx, sh) in self.wb.sheets.iter().enumerate() {
                if let Some(prev) = self.prev_values.get_mut(s_idx) {
                    for (&coord, raw) in &sh.cells {
                        if raw.starts_with('=') && raw.contains('[') {
                            prev.remove(&coord);
                        }
                    }
                }
            }
        }
        Ok(())
    }

    pub fn set_sheet_hidden_rows(
        &mut self,
        sheet: &str,
        hidden: Vec<(u32, u32)>,
        filtered: Vec<(u32, u32)>,
    ) -> Result<(), RecalcError> {
        let Some(sh) = self.wb.sheet_mut(sheet) else {
            return Err(RecalcError::Invalid(ConsorsOfficeError::InvalidArgument(
                format!("시트를 찾을 수 없습니다: {sheet}"),
            )));
        };
        sh.set_hidden_rows(hidden, filtered);
        Ok(())
    }

    pub fn set_sheet_pivot_tables(
        &mut self,
        sheet: &str,
        tables: Vec<PivotTableDef>,
    ) -> Result<(), RecalcError> {
        self.wb.set_pivot_tables(sheet, tables)?;
        Ok(())
    }

    pub fn set_workbook_meta(&mut self, meta: WorkbookMeta) {
        self.wb.set_meta(meta);
    }

    pub fn set_sheet_cell_meta(
        &mut self,
        sheet: &str,
        meta: Option<SheetCellMeta>,
    ) -> Result<(), RecalcError> {
        self.wb.set_sheet_cell_meta(sheet, meta)?;
        self.check_budget()?;
        Ok(())
    }

    pub fn hyperlink_address_for_cell(
        &mut self,
        sheet: &str,
        cell: PackedCellCoordinate,
        anchor: Option<PackedCellCoordinate>,
        formula: &str,
    ) -> Option<Result<String, FormulaError>> {
        self.wb
            .hyperlink_address_for_cell(sheet, cell, anchor, formula)
    }

    pub fn apply_axis_edit(
        &mut self,
        sheet: &str,
        edit: AxisEdit,
        axis_budget: AxisBudget,
    ) -> Result<(AxisEditReport, RecalcOutcome), RecalcError> {
        let target_idx = self.wb.sheet_index(sheet);
        let (rewritten, removed_cells, names_changed) =
            self.wb.apply_axis_edit_internal(sheet, &edit)?;
        if rewritten.len() > axis_budget.max_rewrites {
            return Err(RecalcError::OverBudget);
        }
        if let Some(t_idx) = target_idx {
            if let Some(prev) = self.prev_values.get_mut(t_idx) {
                let old = std::mem::take(prev);
                for (coord, val) in old {
                    if let Some(next) = edit.map_coord(coord) {
                        prev.insert(next, val);
                    }
                }
            }
        }
        for rt in self.rules.values_mut() {
            rt.invalidate_stats_cache();
        }
        self.resync_counters();
        self.full_recalc_needed = true;
        let outcome = self.recalculate();
        self.check_budget()?;
        Ok((
            AxisEditReport {
                rewritten,
                removed_cells,
                names_changed,
            },
            outcome,
        ))
    }

    pub fn plan_sheet_rewrites(
        &self,
        change: SheetChange<'_>,
        axis_budget: AxisBudget,
    ) -> Result<Vec<(usize, PackedCellCoordinate, String)>, RecalcError> {
        let rewrites = self.wb.plan_sheet_rewrites_internal(change);
        if rewrites.len() > axis_budget.max_rewrites {
            return Err(RecalcError::OverBudget);
        }
        Ok(rewrites)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{CfKind, CfRule, CfStyle, Cmp};

    #[test]
    fn incremental_footprint_and_recalc_avoid_full_workbook_scans() {
        let mut wb = WorkbookEngine::new();
        wb.add_sheet("S");
        let mut session = RecalcSession::new(wb).unwrap();
        let mut init_changes = Vec::with_capacity(1_002);
        for r in 0..1_000u32 {
            init_changes.push(CellChange {
                sheet: "S".to_string(),
                coord: PackedCellCoordinate::new(r, 0).unwrap(),
                raw: format!("{}", r + 1),
            });
        }
        init_changes.push(CellChange {
            sheet: "S".to_string(),
            coord: PackedCellCoordinate::new(0, 1).unwrap(),
            raw: "=SUM(A1:A1000)".to_string(),
        });
        init_changes.push(CellChange {
            sheet: "S".to_string(),
            coord: PackedCellCoordinate::new(1, 1).unwrap(),
            raw: "=HYPERLINK(\"https://example.com\",\"go\")".to_string(),
        });
        session.apply(&init_changes).unwrap();
        let fp1 = session.footprint();
        assert_eq!(fp1.cells, 1_002);
        assert_eq!(fp1.raw_bytes, session.workbook().raw_bytes_total());
        assert_eq!(fp1.edges, 1);

        let out1 = session.recalculate();
        assert!(out1.has_hyperlink_formulas);
        assert_eq!(out1.formula_links.len(), 1);

        // Single cell edit should keep footprint exact AND avoid scanning all 1,000 static cells
        session
            .apply(&[CellChange {
                sheet: "S".to_string(),
                coord: PackedCellCoordinate::new(0, 0).unwrap(),
                raw: "100".to_string(),
            }])
            .unwrap();
        let fp2 = session.footprint();
        assert_eq!(fp2.cells, 1_002);
        assert_eq!(fp2.raw_bytes, session.workbook().raw_bytes_total());
        assert_eq!(fp2.edges, 1);

        let out2 = session.recalculate();
        assert!(out2.has_hyperlink_formulas);
        assert_eq!(out2.formula_links.len(), 1);
        assert_eq!(out2.changed.len(), 1);
        assert_eq!(
            out2.changed[0].coord,
            PackedCellCoordinate::new(0, 1).unwrap()
        );
        assert_eq!(out2.changed[0].value, EvaluatedCellValue::Number(500_599.0));
        assert!(
            session.last_recalc_scanned_cells() <= 10,
            "expected O(dirty + formulas) recalc scan, got {}",
            session.last_recalc_scanned_cells()
        );
    }

    #[test]
    fn rule_updates_typed_uses_incremental_delta_evaluation() {
        let mut wb = WorkbookEngine::new();
        wb.add_sheet("S");
        for r in 0..500u32 {
            let _ = wb.set_cell("S", &format!("A{}", r + 1), format!("{}", r + 1));
        }
        let mut session = RecalcSession::new(wb).unwrap();
        let rules = SheetRules {
            cf: vec![CfRule {
                ranges: vec![CellBox {
                    row0: 0,
                    col0: 0,
                    row1: 499,
                    col1: 0,
                }],
                priority: 1,
                stop_if_true: false,
                kind: CfKind::CellIs {
                    cmp: Cmp::Greater,
                    a: "250".to_string(),
                    b: String::new(),
                },
                style: CfStyle {
                    bg: Some(0x00_FF_00),
                    ..CfStyle::default()
                },
            }],
            ..SheetRules::default()
        };
        let _ = session.set_rules("S", rules).unwrap();
        let edit = TypedCellChange {
            sheet: "S".to_string(),
            coord: PackedCellCoordinate::new(4, 0).unwrap(),
            raw: "999".to_string(),
            kind: None,
            phonetic: None,
        };
        session.apply_typed(std::slice::from_ref(&edit)).unwrap();
        let outcome = session.recalculate();
        let updates = session.rule_updates_typed(&[edit], &outcome);
        assert_eq!(updates.changed.len(), 1);
        assert_eq!(updates.changed[0].1.len(), 1);
        assert!(
            session
                .rule_last_eval_cell_visits("S")
                .unwrap_or(usize::MAX)
                <= 2,
            "expected O(changed) CF visits, got {:?}",
            session.rule_last_eval_cell_visits("S")
        );
    }
}
