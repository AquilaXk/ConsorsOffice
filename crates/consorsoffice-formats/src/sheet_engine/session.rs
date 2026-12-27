//! Stateful spreadsheet recalculation sessions (`RecalcSession`) backed by `xlsx6`.

use std::collections::HashMap;
use std::fmt;
use std::time::{Duration, Instant};

use crate::{CellBox, ConsorsOfficeError, DefinedName, SheetRules, SheetTable};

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

/// Stateful recalculation session keeping workbook cells, previous values, and conditional rules.
pub struct RecalcSession {
    wb: WorkbookEngine,
    budget: Budget,
    prev_values: Vec<HashMap<PackedCellCoordinate, EvaluatedCellValue>>,
    rules: HashMap<usize, RuleRuntime>,
}

impl RecalcSession {
    pub fn new(wb: WorkbookEngine) -> Result<Self, RecalcError> {
        Self::with_budget(wb, Budget::default())
    }

    pub fn with_budget(wb: WorkbookEngine, budget: Budget) -> Result<Self, RecalcError> {
        let prev_values = vec![HashMap::new(); wb.sheets.len()];
        let session = Self {
            wb,
            budget,
            prev_values,
            rules: HashMap::new(),
        };
        if session.footprint().total_bytes() > budget.max_bytes {
            return Err(RecalcError::OverBudget);
        }
        Ok(session)
    }

    pub fn workbook(&self) -> &WorkbookEngine {
        &self.wb
    }

    pub fn sheet_names(&self) -> impl Iterator<Item = &str> {
        self.wb.sheets.iter().map(|s| s.name.as_str())
    }

    pub fn sheet_name(&self, idx: usize) -> Option<&str> {
        self.wb.sheets.get(idx).map(|s| s.name.as_str())
    }

    pub fn footprint(&self) -> Footprint {
        let cells = self.wb.raw_cell_count();
        let raw_bytes = self.wb.raw_bytes_total();
        let mut edges = 0usize;
        let mut formula_bytes = 0usize;
        for sh in &self.wb.sheets {
            for raw in sh.cells.values() {
                if raw.starts_with('=') {
                    edges = edges.saturating_add(count_formula_edges(raw));
                    formula_bytes = formula_bytes.saturating_add(raw.len());
                }
            }
        }
        let rule_bytes: usize = self.rules.values().map(RuleRuntime::heap_bytes).sum();
        let graph_bytes = edges.saturating_mul(8);
        let ast_bytes = formula_bytes;
        Footprint {
            cells,
            raw_bytes,
            edges,
            graph_bytes,
            ast_bytes,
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
        for ch in changes {
            let Some(sh) = self.wb.sheet_mut(&ch.sheet) else {
                return Err(RecalcError::Invalid(ConsorsOfficeError::InvalidArgument(
                    format!("시트를 찾을 수 없습니다: {}", ch.sheet),
                )));
            };
            sh.set_cell_typed_with_phonetic_coord(
                ch.coord,
                ch.raw.clone(),
                ch.kind,
                ch.phonetic.as_deref(),
            );
        }
        self.check_budget()?;
        Ok(())
    }

    pub fn recalculate(&mut self) -> RecalcOutcome {
        let mut changed = Vec::new();
        let mut formula_links = Vec::new();
        let mut has_hyperlink_formulas = false;

        if self.prev_values.len() != self.wb.sheets.len() {
            self.prev_values
                .resize_with(self.wb.sheets.len(), HashMap::new);
        }

        let (eng, timed_out, unreached, mut circular, spill_areas, _spill_rects) =
            self.wb.evaluate_cooperative_within(self.budget.max_time);
        let pending = unreached.len();

        for s_idx in 0..self.wb.sheets.len() {
            let sid = xlsx6::grid::SheetId(s_idx as u16);
            let prev = &mut self.prev_values[s_idx];

            for (&coord, raw) in &self.wb.sheets[s_idx].cells {
                if raw
                    .trim_start()
                    .to_ascii_uppercase()
                    .starts_with("=HYPERLINK(")
                {
                    has_hyperlink_formulas = true;
                    formula_links.push((s_idx, coord));
                }
            }

            let mut next_prev = HashMap::with_capacity(self.wb.sheets[s_idx].cells.len());
            for (&coord, raw) in &self.wb.sheets[s_idx].cells {
                if unreached.contains(&(s_idx, coord)) {
                    if let Some(old) = prev.get(&coord) {
                        next_prev.insert(coord, old.clone());
                    }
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
                let is_link = raw
                    .trim_start()
                    .to_ascii_uppercase()
                    .starts_with("=HYPERLINK(");
                if is_formula && prev.get(&coord) != Some(&val) {
                    changed.push(ChangedCell {
                        sheet: s_idx,
                        coord,
                        value: val.clone(),
                        hyperlink: is_link,
                    });
                }
                next_prev.insert(coord, val);
            }
            for spill in &spill_areas {
                if spill.blocked
                    || !WorkbookEngine::is_same_sheet_identity(
                        &spill.sheet,
                        &self.wb.sheets[s_idx].name,
                    )
                {
                    continue;
                }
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
                        if prev.get(&ghost) != Some(&val) {
                            changed.push(ChangedCell {
                                sheet: s_idx,
                                coord: ghost,
                                value: val.clone(),
                                hyperlink: false,
                            });
                        }
                        next_prev.insert(ghost, val);
                    }
                }
            }
            for (&coord, _) in prev.iter() {
                if !next_prev.contains_key(&coord) && !unreached.contains(&(s_idx, coord)) {
                    changed.push(ChangedCell {
                        sheet: s_idx,
                        coord,
                        value: EvaluatedCellValue::Empty,
                        hyperlink: false,
                    });
                }
            }
            *prev = next_prev;
        }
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
        _changes: &[TypedCellChange],
        _outcome: &RecalcOutcome,
    ) -> RuleUpdates {
        let mut changed = Vec::new();
        let deadline = Instant::now() + self.budget.max_time;
        let indices: Vec<usize> = self.rules.keys().copied().collect();
        for idx in indices {
            let Some(name) = self.wb.sheets.get(idx).map(|s| s.name.clone()) else {
                continue;
            };
            if let Some(rt) = self.rules.get_mut(&idx) {
                let (delta, _) = rt.evaluate_all(&self.wb, &name, Some(deadline));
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
