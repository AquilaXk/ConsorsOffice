//! Dynamic multi-dimensional filtering pivot engine (PD-255).
//!
//! Single-pass $O(R)$ aggregation over `row_fields`, `col_fields`, `filter_fields`,
//! `value_fields`, and active `filters`, collecting both pre-filter `field_items` and
//! cross-filtered `available_field_items` while enforcing explicit cell budgets and wall-clock deadlines.

use crate::memo::FastMap;
use crate::pivot::{normalize_pivot_key, pivot_input, PivotAccumulator, CLOCK_ROWS};
use crate::{
    CellRange, EvalContext, EvaluatedCellValue, PackedCellCoordinate, PivotAggregation, PivotError,
    WorkbookEngine,
};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::time::{Duration, Instant};

/// Maximum fields allowed per axis (`row_fields`, `col_fields`, `filter_fields`, `value_fields`).
pub const MAX_PIVOT_FIELDS: usize = 16;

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
}

#[derive(Debug, Clone, Default, PartialEq)]
pub struct DynamicPivotSummary {
    pub row_tuples: Vec<Vec<String>>,
    pub col_tuples: Vec<Vec<String>>,
    pub values_matrix: Vec<Vec<Vec<f64>>>,
    pub row_totals: Vec<Vec<f64>>,
    pub col_totals: Vec<Vec<f64>>,
    pub grand_totals: Vec<f64>,
    pub field_items: BTreeMap<usize, Vec<String>>,
    pub available_field_items: BTreeMap<usize, Vec<String>>,
    pub field_blanks: BTreeMap<usize, bool>,
    pub available_field_blanks: BTreeMap<usize, bool>,
}

#[derive(Default)]
struct FieldCollector {
    col_offset: usize,
    slot: usize,
    filter_idx: Option<usize>,
    all_displays: Vec<String>,
    all_canon: FastMap<String, u32>,
    avail_displays: Vec<String>,
    avail_seen_bits: Vec<u64>,
    all_blank: bool,
    avail_blank: bool,
    blank_id: Option<u32>,
}

impl FieldCollector {
    fn new(col_offset: usize, slot: usize, filter_idx: Option<usize>) -> Self {
        Self {
            col_offset,
            slot,
            filter_idx,
            all_displays: Vec::new(),
            all_canon: FastMap::default(),
            avail_displays: Vec::new(),
            avail_seen_bits: Vec::new(),
            all_blank: false,
            avail_blank: false,
            blank_id: None,
        }
    }

    #[inline]
    fn record_all(&mut self, disp: &str, canon: &str) -> u32 {
        if disp.is_empty() {
            self.all_blank = true;
            return *self.blank_id.get_or_insert_with(|| {
                let id = self.all_displays.len() as u32;
                self.all_displays.push("(Blank)".to_string());
                id
            });
        }
        if let Some(&id) = self.all_canon.get(canon) {
            return id;
        }
        let id = self.all_displays.len() as u32;
        self.all_displays.push(disp.to_string());
        self.all_canon.insert(canon.to_string(), id);
        id
    }

    #[inline]
    fn record_avail_id(&mut self, id: u32, is_blank: bool) {
        if is_blank {
            self.avail_blank = true;
            return;
        }
        let word_idx = (id as usize) >> 6;
        let bit = 1u64 << (id & 63);
        if word_idx >= self.avail_seen_bits.len() {
            self.avail_seen_bits.resize(word_idx + 1, 0);
        }
        if (self.avail_seen_bits[word_idx] & bit) == 0 {
            self.avail_seen_bits[word_idx] |= bit;
            self.avail_displays
                .push(self.all_displays[id as usize].clone());
        }
    }

    fn export_all_non_blank(&self) -> Vec<String> {
        match self.blank_id {
            Some(bid) => self
                .all_displays
                .iter()
                .enumerate()
                .filter(|&(i, _)| i != bid as usize)
                .map(|(_, s)| s.clone())
                .collect(),
            None => self.all_displays.clone(),
        }
    }
}

struct CompiledFilter {
    slot: usize,
    allowed: HashSet<String>,
    allow_blank: bool,
}

pub(crate) fn normalize_filter_text(raw: &str) -> String {
    let trimmed = match crate::coercion::parse_strict_number(raw) {
        Some(n) => crate::coercion::format_general_number(n),
        None => raw.to_string(),
    };
    if trimmed.is_ascii() {
        trimmed.to_ascii_lowercase()
    } else {
        trimmed.to_lowercase()
    }
}

#[inline]
fn pack_rc(r: usize, c: usize) -> u64 {
    ((r as u64) << 32) | (c as u64)
}

#[inline]
fn exceeds_cell_budget(rows: usize, cols: usize, vals: usize, max_cells: usize) -> bool {
    let out_rows = rows.saturating_add(2);
    let out_cols = cols.max(1).saturating_mul(vals.max(1)).saturating_add(2);
    out_rows.saturating_mul(out_cols) > max_cells
}

#[inline]
pub(crate) fn is_cell_blank(v: &EvaluatedCellValue) -> bool {
    match v {
        EvaluatedCellValue::Empty => true,
        EvaluatedCellValue::Text(s) => s.is_empty(),
        _ => false,
    }
}

fn validate_spec(spec: &DynamicPivotSpec, col_count: usize) -> Result<(), PivotError> {
    if spec.row_fields.len() > MAX_PIVOT_FIELDS
        || spec.col_fields.len() > MAX_PIVOT_FIELDS
        || spec.filter_fields.len() > MAX_PIVOT_FIELDS
        || spec.value_fields.len() > MAX_PIVOT_FIELDS
    {
        return Err(PivotError::InvalidSpec);
    }
    if spec.row_fields.is_empty() && spec.value_fields.is_empty() {
        return Err(PivotError::InvalidSpec);
    }
    let out_of_range = spec
        .row_fields
        .iter()
        .chain(spec.col_fields.iter())
        .chain(spec.filter_fields.iter())
        .chain(spec.value_fields.iter().map(|(c, _)| c))
        .chain(spec.filters.iter().map(|f| &f.col_offset))
        .any(|&c| c >= col_count);
    if out_of_range {
        return Err(PivotError::InvalidSpec);
    }
    Ok(())
}

fn build_compiled_filters(
    filters: &[PivotFieldFilter],
    slot_of: &impl Fn(usize) -> usize,
) -> (Vec<CompiledFilter>, HashMap<usize, usize>) {
    let mut by_col: BTreeMap<usize, (HashSet<String>, bool)> = BTreeMap::new();
    for f in filters {
        let vals: HashSet<String> = f
            .allowed_values
            .iter()
            .filter(|v| !v.is_empty())
            .map(|v| normalize_filter_text(v))
            .collect();
        by_col
            .entry(f.col_offset)
            .and_modify(|(existing, blank)| {
                existing.retain(|k| vals.contains(k));
                *blank &= f.allow_blank;
            })
            .or_insert((vals, f.allow_blank));
    }
    let mut compiled = Vec::with_capacity(by_col.len());
    let mut filter_idx_by_col = HashMap::with_capacity(by_col.len());
    for (col_off, (allowed, allow_blank)) in by_col {
        let idx = compiled.len();
        filter_idx_by_col.insert(col_off, idx);
        compiled.push(CompiledFilter {
            slot: slot_of(col_off),
            allowed,
            allow_blank,
        });
    }
    (compiled, filter_idx_by_col)
}

/// Distinct populated row indices inside `[min_r..=max_r]` across the given column indices,
/// returned in ascending row order.
fn populated_rows_in_cols(
    cell_index: &crate::dag::CellIndex,
    min_r: u32,
    max_r: u32,
    cols: &[u32],
) -> Vec<u32> {
    if min_r > max_r || cols.is_empty() || cell_index.sorted_coords.is_empty() {
        return Vec::new();
    }
    let mut out = Vec::new();
    for &col in cols {
        if let Some(rows) = cell_index.by_col.get(&col) {
            let lo = rows.partition_point(|&r| r < min_r);
            let hi = rows.partition_point(|&r| r <= max_r);
            out.extend_from_slice(&rows[lo..hi]);
        }
    }
    if cols.len() > 1 && out.len() > 1 {
        out.sort_unstable();
        out.dedup();
    }
    out
}

fn dynamic_needed_cols(spec: &DynamicPivotSpec) -> Vec<usize> {
    let mut needed_cols: Vec<usize> = spec
        .row_fields
        .iter()
        .chain(spec.col_fields.iter())
        .chain(spec.filter_fields.iter())
        .chain(spec.value_fields.iter().map(|(c, _)| c))
        .chain(spec.filters.iter().map(|f| &f.col_offset))
        .copied()
        .collect();
    needed_cols.sort_unstable();
    needed_cols.dedup();
    needed_cols
}

fn dynamic_tracked_cols(spec: &DynamicPivotSpec) -> Vec<usize> {
    let mut tracked_cols: Vec<usize> = spec
        .row_fields
        .iter()
        .chain(spec.col_fields.iter())
        .chain(spec.filter_fields.iter())
        .copied()
        .collect();
    tracked_cols.sort_unstable();
    tracked_cols.dedup();
    tracked_cols
}

fn dynamic_populated_rows(
    cell_index: &crate::dag::CellIndex,
    first_row_idx: Option<u32>,
    max_r: u32,
    min_c: u32,
    needed_cols: &[usize],
) -> Vec<u32> {
    let abs_needed_cols: Vec<u32> = needed_cols
        .iter()
        .filter_map(|&off| min_c.checked_add(off as u32))
        .collect();
    match first_row_idx {
        Some(start_r) => populated_rows_in_cols(cell_index, start_r, max_r, &abs_needed_cols),
        None => Vec::new(),
    }
}

fn read_dynamic_row_values(
    needed_cols: &[usize],
    min_c: u32,
    row_idx: u32,
    row_vals: &mut [EvaluatedCellValue],
    value_at: &mut impl FnMut(PackedCellCoordinate) -> Result<EvaluatedCellValue, PivotError>,
) -> Result<bool, PivotError> {
    let mut any_non_empty = false;
    for (slot, &col_off) in needed_cols.iter().enumerate() {
        let Ok(coord) = PackedCellCoordinate::new(row_idx, min_c + col_off as u32) else {
            row_vals[slot] = EvaluatedCellValue::Empty;
            continue;
        };
        let val = value_at(coord)?;
        if !is_cell_blank(&val) {
            any_non_empty = true;
        }
        row_vals[slot] = val;
    }
    Ok(any_non_empty)
}

fn normalize_dynamic_key_slots(
    needs_key_norm: &[bool],
    val_slot_mask: u64,
    val_slot_extra: &[bool],
    row_vals: &mut [EvaluatedCellValue],
    row_keys: &mut [(String, String)],
) {
    for (slot, need) in needs_key_norm.iter().enumerate() {
        if *need {
            let v = std::mem::replace(&mut row_vals[slot], EvaluatedCellValue::Empty);
            let is_val = if slot < 64 {
                (val_slot_mask & (1u64 << slot)) != 0
            } else {
                val_slot_extra.get(slot).copied().unwrap_or(false)
            };
            if is_val {
                row_vals[slot] = v.clone();
            }
            row_keys[slot] = normalize_pivot_key(v);
        }
    }
}

fn evaluate_dynamic_filters(
    compiled_filters: &[CompiledFilter],
    row_keys: &[(String, String)],
) -> (usize, usize) {
    let mut fail_count = 0usize;
    let mut only_failed = 0usize;
    for (f_idx, cf) in compiled_filters.iter().enumerate() {
        let (_, ref canon) = row_keys[cf.slot];
        let pass = if canon.is_empty() {
            cf.allow_blank
        } else {
            cf.allowed.contains(canon)
        };
        if !pass {
            fail_count += 1;
            only_failed = f_idx;
            if fail_count > 1 {
                break;
            }
        }
    }
    (fail_count, only_failed)
}

fn record_dynamic_filter_availability(
    fail_count: usize,
    only_failed: usize,
    collectors: &mut [FieldCollector],
    collector_ids: &[u32],
    row_keys: &[(String, String)],
) {
    if fail_count <= 1 {
        for (ci, fc) in collectors.iter_mut().enumerate() {
            if fail_count == 0 || fc.filter_idx == Some(only_failed) {
                fc.record_avail_id(collector_ids[ci], row_keys[fc.slot].0.is_empty());
            }
        }
    }
}

#[expect(
    clippy::too_many_arguments,
    reason = "dynamic pivot interning updates row tuple table, accumulators, and map together"
)]
fn intern_dynamic_row(
    row_collector_indices: &[usize],
    collector_ids: &[u32],
    collectors: &[FieldCollector],
    row_ids_buf: &mut [u32; MAX_PIVOT_FIELDS],
    row_tuples: &mut Vec<Vec<String>>,
    row_accs: &mut Vec<PivotAccumulator>,
    row_map: &mut FastMap<Vec<u32>, usize>,
    val_count: usize,
    col_tuple_count: usize,
    max_cells: usize,
) -> Result<usize, PivotError> {
    // Intern row tuple (O(1) stack slice lookup on hits, reusing cached collector IDs)
    for (k, &ci) in row_collector_indices.iter().enumerate() {
        row_ids_buf[k] = collector_ids[ci];
    }
    let r_slice = &row_ids_buf[..row_collector_indices.len()];
    let r_idx = if let Some(&existing) = row_map.get(r_slice) {
        existing
    } else {
        let idx = row_tuples.len();
        let tuple: Vec<String> = row_collector_indices
            .iter()
            .zip(r_slice.iter())
            .map(|(&ci, &id)| collectors[ci].all_displays[id as usize].clone())
            .collect();
        row_tuples.push(tuple);
        row_accs.resize(row_accs.len() + val_count, PivotAccumulator::default());
        if exceeds_cell_budget(row_tuples.len(), col_tuple_count, val_count, max_cells) {
            return Err(PivotError::TooLarge);
        }
        row_map.insert(r_slice.to_vec(), idx);
        idx
    };
    Ok(r_idx)
}

#[expect(
    clippy::too_many_arguments,
    reason = "dynamic pivot interning updates column tuple table, accumulators, and map together"
)]
fn intern_dynamic_col(
    col_collector_indices: &[usize],
    collector_ids: &[u32],
    collectors: &[FieldCollector],
    col_ids_buf: &mut [u32; MAX_PIVOT_FIELDS],
    col_tuples: &mut Vec<Vec<String>>,
    col_accs: &mut Vec<PivotAccumulator>,
    col_map: &mut FastMap<Vec<u32>, usize>,
    val_count: usize,
    row_tuple_count: usize,
    max_cells: usize,
) -> Result<usize, PivotError> {
    // Intern column tuple (reusing cached collector IDs)
    for (k, &ci) in col_collector_indices.iter().enumerate() {
        col_ids_buf[k] = collector_ids[ci];
    }
    let c_slice = &col_ids_buf[..col_collector_indices.len()];
    let c_idx = if let Some(&existing) = col_map.get(c_slice) {
        existing
    } else {
        let idx = col_tuples.len();
        let tuple: Vec<String> = col_collector_indices
            .iter()
            .zip(c_slice.iter())
            .map(|(&ci, &id)| collectors[ci].all_displays[id as usize].clone())
            .collect();
        col_tuples.push(tuple);
        col_accs.resize(col_accs.len() + val_count, PivotAccumulator::default());
        if exceeds_cell_budget(row_tuple_count, col_tuples.len(), val_count, max_cells) {
            return Err(PivotError::TooLarge);
        }
        col_map.insert(c_slice.to_vec(), idx);
        idx
    };
    Ok(c_idx)
}

#[expect(
    clippy::too_many_arguments,
    reason = "dynamic pivot cell accumulation updates cell, row, column, and grand accumulators"
)]
fn accumulate_dynamic_cell(
    r_idx: usize,
    c_idx: usize,
    val_count: usize,
    val_slots: &[(usize, PivotAggregation)],
    row_vals: &[EvaluatedCellValue],
    buckets: &mut Vec<PivotAccumulator>,
    cell_slots: &mut FastMap<u64, usize>,
    row_accs: &mut [PivotAccumulator],
    col_accs: &mut [PivotAccumulator],
    grand_accs: &mut [PivotAccumulator],
) {
    if val_count == 0 {
        return;
    }
    let rc_key = pack_rc(r_idx, c_idx);
    let cell_base = if let Some(&slot) = cell_slots.get(&rc_key) {
        slot * val_count
    } else {
        let slot = buckets.len() / val_count;
        buckets.resize(buckets.len() + val_count, PivotAccumulator::default());
        cell_slots.insert(rc_key, slot);
        slot * val_count
    };

    for (v_idx, &(val_slot, agg)) in val_slots.iter().enumerate() {
        if let Some(input) = pivot_input(&row_vals[val_slot], agg) {
            buckets[cell_base + v_idx].add_input(input);
            row_accs[r_idx * val_count + v_idx].add_input(input);
            col_accs[c_idx * val_count + v_idx].add_input(input);
            grand_accs[v_idx].add_input(input);
        }
    }
}

fn ensure_dynamic_axes(
    spec: &DynamicPivotSpec,
    val_count: usize,
    max_cells: usize,
    row_tuples: &mut Vec<Vec<String>>,
    row_accs: &mut Vec<PivotAccumulator>,
    col_tuples: &mut Vec<Vec<String>>,
    col_accs: &mut Vec<PivotAccumulator>,
) -> Result<(), PivotError> {
    if spec.row_fields.is_empty() && row_tuples.is_empty() {
        row_tuples.push(Vec::new());
        row_accs.resize(val_count, PivotAccumulator::default());
    }
    if spec.col_fields.is_empty() && col_tuples.is_empty() {
        col_tuples.push(Vec::new());
        col_accs.resize(val_count, PivotAccumulator::default());
    }
    if exceeds_cell_budget(row_tuples.len(), col_tuples.len(), val_count, max_cells) {
        return Err(PivotError::TooLarge);
    }
    Ok(())
}

fn build_dynamic_values_matrix(
    spec: &DynamicPivotSpec,
    val_count: usize,
    row_tuples: &[Vec<String>],
    col_tuples: &[Vec<String>],
    cell_slots: &FastMap<u64, usize>,
    buckets: &[PivotAccumulator],
) -> Vec<Vec<Vec<f64>>> {
    let mut values_matrix = Vec::with_capacity(row_tuples.len());
    for r in 0..row_tuples.len() {
        let mut row_cells = Vec::with_capacity(col_tuples.len());
        for c in 0..col_tuples.len() {
            let vals = match cell_slots.get(&pack_rc(r, c)) {
                Some(&slot) => {
                    let base = slot * val_count;
                    spec.value_fields
                        .iter()
                        .enumerate()
                        .map(|(v, &(_, agg))| buckets[base + v].result(agg))
                        .collect()
                }
                None => vec![0.0; val_count],
            };
            row_cells.push(vals);
        }
        values_matrix.push(row_cells);
    }
    values_matrix
}

fn build_dynamic_axis_totals(
    spec: &DynamicPivotSpec,
    val_count: usize,
    axis_len: usize,
    accs: &[PivotAccumulator],
) -> Vec<Vec<f64>> {
    (0..axis_len)
        .map(|r| {
            let base = r * val_count;
            spec.value_fields
                .iter()
                .enumerate()
                .map(|(v, &(_, agg))| accs[base + v].result(agg))
                .collect()
        })
        .collect()
}

#[expect(
    clippy::type_complexity,
    reason = "field item and blank maps are exported together for both axes"
)]
fn export_dynamic_field_maps(
    collectors: Vec<FieldCollector>,
) -> (
    BTreeMap<usize, Vec<String>>,
    BTreeMap<usize, Vec<String>>,
    BTreeMap<usize, bool>,
    BTreeMap<usize, bool>,
) {
    let mut field_items = BTreeMap::new();
    let mut available_field_items = BTreeMap::new();
    let mut field_blanks = BTreeMap::new();
    let mut available_field_blanks = BTreeMap::new();
    for fc in collectors {
        field_items.insert(fc.col_offset, fc.export_all_non_blank());
        available_field_items.insert(fc.col_offset, fc.avail_displays);
        field_blanks.insert(fc.col_offset, fc.all_blank);
        available_field_blanks.insert(fc.col_offset, fc.avail_blank);
    }
    (
        field_items,
        available_field_items,
        field_blanks,
        available_field_blanks,
    )
}

struct DynamicPivotState {
    val_count: usize,
    collectors: Vec<FieldCollector>,
    needs_key_norm: Vec<bool>,
    row_collector_indices: Vec<usize>,
    col_collector_indices: Vec<usize>,
    val_slots: Vec<(usize, PivotAggregation)>,
    val_slot_mask: u64,
    val_slot_extra: Vec<bool>,
    row_vals: Vec<EvaluatedCellValue>,
    row_keys: Vec<(String, String)>,
    collector_ids: Vec<u32>,
    row_ids_buf: [u32; MAX_PIVOT_FIELDS],
    col_ids_buf: [u32; MAX_PIVOT_FIELDS],
    row_tuples: Vec<Vec<String>>,
    col_tuples: Vec<Vec<String>>,
    row_map: FastMap<Vec<u32>, usize>,
    col_map: FastMap<Vec<u32>, usize>,
    cell_slots: FastMap<u64, usize>,
    buckets: Vec<PivotAccumulator>,
    row_accs: Vec<PivotAccumulator>,
    col_accs: Vec<PivotAccumulator>,
    grand_accs: Vec<PivotAccumulator>,
}

impl DynamicPivotState {
    fn new(
        spec: &DynamicPivotSpec,
        needed_cols: &[usize],
        compiled_filters: &[CompiledFilter],
        slot_of: &impl Fn(usize) -> usize,
        filter_idx_by_col: &HashMap<usize, usize>,
        val_count: usize,
    ) -> Self {
        let tracked_cols = dynamic_tracked_cols(spec);

        let collectors: Vec<FieldCollector> = tracked_cols
            .iter()
            .map(|&col| {
                FieldCollector::new(col, slot_of(col), filter_idx_by_col.get(&col).copied())
            })
            .collect();
        let collector_idx_of = |col: usize| tracked_cols.binary_search(&col).ok();

        let mut needs_key_norm = vec![false; needed_cols.len()];
        for fc in &collectors {
            needs_key_norm[fc.slot] = true;
        }
        for cf in compiled_filters {
            needs_key_norm[cf.slot] = true;
        }

        let row_collector_indices: Vec<usize> = spec
            .row_fields
            .iter()
            .map(|&c| collector_idx_of(c).expect("row field tracked"))
            .collect();
        let col_collector_indices: Vec<usize> = spec
            .col_fields
            .iter()
            .map(|&c| collector_idx_of(c).expect("col field tracked"))
            .collect();
        let val_slots: Vec<(usize, PivotAggregation)> = spec
            .value_fields
            .iter()
            .map(|&(c, agg)| (slot_of(c), agg))
            .collect();

        let mut val_slot_mask = 0u64;
        let mut val_slot_extra: Vec<bool> = Vec::new();
        for &(vs, _) in &val_slots {
            if vs < 64 {
                val_slot_mask |= 1u64 << vs;
            } else {
                if vs >= val_slot_extra.len() {
                    val_slot_extra.resize(vs + 1, false);
                }
                val_slot_extra[vs] = true;
            }
        }

        let row_vals: Vec<EvaluatedCellValue> = vec![EvaluatedCellValue::Empty; needed_cols.len()];
        let row_keys: Vec<(String, String)> =
            vec![(String::new(), String::new()); needed_cols.len()];
        let collector_ids: Vec<u32> = vec![0; collectors.len()];
        let row_ids_buf = [0u32; MAX_PIVOT_FIELDS];
        let col_ids_buf = [0u32; MAX_PIVOT_FIELDS];

        Self {
            val_count,
            collectors,
            needs_key_norm,
            row_collector_indices,
            col_collector_indices,
            val_slots,
            val_slot_mask,
            val_slot_extra,
            row_vals,
            row_keys,
            collector_ids,
            row_ids_buf,
            col_ids_buf,
            row_tuples: Vec::new(),
            col_tuples: Vec::new(),
            row_map: FastMap::default(),
            col_map: FastMap::default(),
            cell_slots: FastMap::default(),
            buckets: Vec::new(),
            row_accs: Vec::new(),
            col_accs: Vec::new(),
            grand_accs: vec![PivotAccumulator::default(); val_count],
        }
    }

    fn process_row(
        &mut self,
        row_idx: u32,
        min_c: u32,
        needed_cols: &[usize],
        compiled_filters: &[CompiledFilter],
        max_cells: usize,
        value_at: &mut impl FnMut(PackedCellCoordinate) -> Result<EvaluatedCellValue, PivotError>,
    ) -> Result<(), PivotError> {
        if !read_dynamic_row_values(needed_cols, min_c, row_idx, &mut self.row_vals, value_at)? {
            return Ok(());
        }

        normalize_dynamic_key_slots(
            &self.needs_key_norm,
            self.val_slot_mask,
            &self.val_slot_extra,
            &mut self.row_vals,
            &mut self.row_keys,
        );

        for (ci, fc) in self.collectors.iter_mut().enumerate() {
            let (ref disp, ref canon) = self.row_keys[fc.slot];
            self.collector_ids[ci] = fc.record_all(disp, canon);
        }

        let (fail_count, only_failed) = evaluate_dynamic_filters(compiled_filters, &self.row_keys);

        record_dynamic_filter_availability(
            fail_count,
            only_failed,
            &mut self.collectors,
            &self.collector_ids,
            &self.row_keys,
        );
        if fail_count > 0 {
            return Ok(());
        }

        let r_idx = intern_dynamic_row(
            &self.row_collector_indices,
            &self.collector_ids,
            &self.collectors,
            &mut self.row_ids_buf,
            &mut self.row_tuples,
            &mut self.row_accs,
            &mut self.row_map,
            self.val_count,
            self.col_tuples.len(),
            max_cells,
        )?;

        let c_idx = intern_dynamic_col(
            &self.col_collector_indices,
            &self.collector_ids,
            &self.collectors,
            &mut self.col_ids_buf,
            &mut self.col_tuples,
            &mut self.col_accs,
            &mut self.col_map,
            self.val_count,
            self.row_tuples.len(),
            max_cells,
        )?;

        accumulate_dynamic_cell(
            r_idx,
            c_idx,
            self.val_count,
            &self.val_slots,
            &self.row_vals,
            &mut self.buckets,
            &mut self.cell_slots,
            &mut self.row_accs,
            &mut self.col_accs,
            &mut self.grand_accs,
        );
        Ok(())
    }

    fn into_summary(
        mut self,
        spec: &DynamicPivotSpec,
        max_cells: usize,
    ) -> Result<DynamicPivotSummary, PivotError> {
        ensure_dynamic_axes(
            spec,
            self.val_count,
            max_cells,
            &mut self.row_tuples,
            &mut self.row_accs,
            &mut self.col_tuples,
            &mut self.col_accs,
        )?;

        let values_matrix = build_dynamic_values_matrix(
            spec,
            self.val_count,
            &self.row_tuples,
            &self.col_tuples,
            &self.cell_slots,
            &self.buckets,
        );

        let row_totals =
            build_dynamic_axis_totals(spec, self.val_count, self.row_tuples.len(), &self.row_accs);
        let col_totals =
            build_dynamic_axis_totals(spec, self.val_count, self.col_tuples.len(), &self.col_accs);

        let grand_totals: Vec<f64> = spec
            .value_fields
            .iter()
            .enumerate()
            .map(|(v, &(_, agg))| self.grand_accs[v].result(agg))
            .collect();

        let (field_items, available_field_items, field_blanks, available_field_blanks) =
            export_dynamic_field_maps(self.collectors);

        Ok(DynamicPivotSummary {
            row_tuples: self.row_tuples,
            col_tuples: self.col_tuples,
            values_matrix,
            row_totals,
            col_totals,
            grand_totals,
            field_items,
            available_field_items,
            field_blanks,
            available_field_blanks,
        })
    }
}

fn tally_dynamic(
    spec: &DynamicPivotSpec,
    max_cells: usize,
    cell_index: &crate::dag::CellIndex,
    deadline: Option<Instant>,
    mut value_at: impl FnMut(PackedCellCoordinate) -> Result<EvaluatedCellValue, PivotError>,
) -> Result<DynamicPivotSummary, PivotError> {
    let (_raw_row_count, col_count) = spec.range.dimensions();
    validate_spec(spec, col_count)?;

    let val_count = spec.value_fields.len();
    if exceeds_cell_budget(0, 1, val_count, max_cells) {
        return Err(PivotError::TooLarge);
    }

    let min_r = spec.range.start.row().min(spec.range.end.row());
    let max_r = spec.range.start.row().max(spec.range.end.row());
    let min_c = spec.range.start.col().min(spec.range.end.col());
    let first_row_idx = min_r.checked_add(u32::from(spec.header));

    // Collect deduplicated columns we actually need to read per row.
    let needed_cols = dynamic_needed_cols(spec);
    let slot_of = |col: usize| needed_cols.binary_search(&col).expect("needed col exists");

    let populated_rows =
        dynamic_populated_rows(cell_index, first_row_idx, max_r, min_c, &needed_cols);

    let (compiled_filters, filter_idx_by_col) = build_compiled_filters(&spec.filters, &slot_of);

    let mut state = DynamicPivotState::new(
        spec,
        &needed_cols,
        &compiled_filters,
        &slot_of,
        &filter_idx_by_col,
        val_count,
    );

    for (iter_idx, &row_idx) in populated_rows.iter().enumerate() {
        if (iter_idx as u32).is_multiple_of(CLOCK_ROWS)
            && deadline.is_some_and(|d| Instant::now() >= d)
        {
            return Err(PivotError::TimedOut);
        }
        state.process_row(
            row_idx,
            min_c,
            &needed_cols,
            &compiled_filters,
            max_cells,
            &mut value_at,
        )?;
    }

    state.into_summary(spec, max_cells)
}

impl WorkbookEngine {
    /// Computes a multi-dimensional filtered pivot over the workbook's evaluated cells in a single pass.
    pub fn compute_dynamic_pivot_within(
        &self,
        sheet: &str,
        spec: &DynamicPivotSpec,
        max_cells: usize,
        limit: Duration,
    ) -> Result<DynamicPivotSummary, PivotError> {
        let engine = self.sheet(sheet).ok_or(PivotError::NoSheet)?;
        let deadline = Instant::now().checked_add(limit);
        if self.has_array_formulas() {
            if let Some(settled) = self.settle(limit) {
                if settled.outcome.timed_out {
                    return Err(PivotError::TimedOut);
                }
                if let Some(result) =
                    settled
                        .session
                        .with_sheet_reader(sheet, deadline, |eng, read| {
                            tally_dynamic(spec, max_cells, eng.cell_index(), deadline, |coord| {
                                let (val, expired) = read(coord);
                                if expired {
                                    return Err(PivotError::TimedOut);
                                }
                                Ok(val)
                            })
                        })
                {
                    return result;
                }
            }
        }
        let mut ctx =
            EvalContext::with_workbook(self, engine.resolved_sheet_id()).with_time_limit(limit);
        tally_dynamic(spec, max_cells, engine.cell_index(), deadline, |coord| {
            ctx.reset_steps();
            let value = engine.eval_coord_ctx(coord, &mut ctx, 0);
            if ctx.expired() {
                return Err(PivotError::TimedOut);
            }
            Ok(value)
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_wb() -> WorkbookEngine {
        let mut wb = WorkbookEngine::new();
        let s = wb.add_sheet("S");
        let rows = [
            ("A1", "Region"),
            ("B1", "Category"),
            ("C1", "Quarter"),
            ("D1", "Channel"),
            ("E1", "Sales"),
            ("A2", "East"),
            ("B2", "Tech"),
            ("C2", "Q1"),
            ("D2", "Web"),
            ("E2", "100"),
            ("A3", "east"),
            ("B3", "Tech"),
            ("C3", "Q1"),
            ("D3", "Store"),
            ("E3", "50"),
            ("A4", "West"),
            ("B4", "Home"),
            ("C4", "Q2"),
            ("D4", ""),
            ("E4", "200"),
            ("A5", "North"),
            ("B5", "Tech"),
            ("C5", "Q2"),
            ("D5", "Web"),
            ("E5", "300"),
        ];
        for (c, v) in rows {
            s.set_cell(c, v).unwrap();
        }
        wb
    }

    #[test]
    fn multi_dim_pivot_filters_case_folding_and_cross_availability() {
        let wb = sample_wb();
        let spec = DynamicPivotSpec {
            range: CellRange::parse("A1:E5").unwrap(),
            header: true,
            row_fields: vec![0, 1],
            col_fields: vec![2],
            filter_fields: vec![3],
            value_fields: vec![
                (4, PivotAggregation::Sum),
                (4, PivotAggregation::Average),
                (4, PivotAggregation::Count),
            ],
            filters: vec![
                PivotFieldFilter {
                    col_offset: 0,
                    allowed_values: vec!["EAST".to_string(), "West".to_string()],
                    allow_blank: false,
                },
                PivotFieldFilter {
                    col_offset: 3,
                    allowed_values: vec!["web".to_string()],
                    allow_blank: true,
                },
            ],
        };
        let out = wb
            .compute_dynamic_pivot_within("S", &spec, 100_000, Duration::from_secs(5))
            .unwrap();
        assert_eq!(
            out.row_tuples,
            vec![
                vec!["East".to_string(), "Tech".to_string()],
                vec!["West".to_string(), "Home".to_string()],
            ]
        );
        assert_eq!(
            out.col_tuples,
            vec![vec!["Q1".to_string()], vec!["Q2".to_string()]]
        );
        // East+Tech @ Q1 (Web=100), West+Home @ Q2 (blank=200)
        assert_eq!(out.values_matrix[0][0], vec![100.0, 100.0, 1.0]);
        assert_eq!(out.values_matrix[1][1], vec![200.0, 200.0, 1.0]);
        assert_eq!(out.grand_totals, vec![300.0, 150.0, 2.0]);
        // Pre-filter Region has East, West, North
        assert_eq!(out.field_items[&0], vec!["East", "West", "North"]);
        // Cross-filtered Region (ignoring Region filter, honoring Channel in {web, blank}) includes North!
        assert_eq!(out.available_field_items[&0], vec!["East", "West", "North"]);
        // Cross-filtered Channel (ignoring Channel filter, honoring Region in {East, West}) includes Web, Store, and blank!
        assert_eq!(out.available_field_items[&3], vec!["Web", "Store"]);
        assert!(out.available_field_blanks[&3]);
    }

    #[test]
    fn enforces_max_cells_deadline_and_invalid_spec() {
        let mut wb = WorkbookEngine::new();
        let s = wb.add_sheet("S");
        for r in 1..=200u32 {
            s.set_cell(&format!("A{r}"), format!("R{r}")).unwrap();
            s.set_cell(&format!("B{r}"), format!("C{r}")).unwrap();
            s.set_cell(&format!("C{r}"), "1").unwrap();
        }
        let spec = DynamicPivotSpec {
            range: CellRange::parse("A1:C200").unwrap(),
            header: false,
            row_fields: vec![0],
            col_fields: vec![1],
            filter_fields: vec![],
            value_fields: vec![(2, PivotAggregation::Sum)],
            filters: vec![],
        };
        assert_eq!(
            wb.compute_dynamic_pivot_within("S", &spec, 500, Duration::from_secs(5))
                .unwrap_err(),
            PivotError::TooLarge
        );
        assert_eq!(
            wb.compute_dynamic_pivot_within("S", &spec, 100_000, Duration::ZERO)
                .unwrap_err(),
            PivotError::TimedOut
        );
        let row_only = DynamicPivotSpec {
            col_fields: vec![],
            value_fields: vec![],
            ..spec.clone()
        };
        let row_only_out = wb
            .compute_dynamic_pivot_within("S", &row_only, 100_000, Duration::from_secs(5))
            .unwrap();
        assert_eq!(row_only_out.row_tuples.len(), 200);
        assert!(row_only_out.grand_totals.is_empty());

        let bad = DynamicPivotSpec {
            row_fields: vec![],
            value_fields: vec![],
            ..spec
        };
        assert_eq!(
            wb.compute_dynamic_pivot_within("S", &bad, 100_000, Duration::from_secs(5))
                .unwrap_err(),
            PivotError::InvalidSpec
        );
    }

    #[test]
    fn sparse_sheet_scans_only_populated_rows_and_handles_array_spills() {
        let mut wb = sample_wb();
        // Distant sentinel cell at Z500000 must not cause dense scanning of 500,000 empty rows.
        wb.sheet_mut("S").unwrap().set_cell("Z500000", "1").unwrap();
        let spec = DynamicPivotSpec {
            range: CellRange::parse("A1:E500000").unwrap(),
            header: true,
            row_fields: vec![0],
            col_fields: vec![1],
            filter_fields: vec![],
            value_fields: vec![(4, PivotAggregation::Sum)],
            filters: vec![],
        };
        let eng = wb.sheet("S").unwrap();
        let mut ctx = EvalContext::with_workbook(&wb, eng.resolved_sheet_id());
        let mut eval_calls = 0usize;
        let summary = tally_dynamic(&spec, 100_000, eng.cell_index(), None, |coord| {
            eval_calls += 1;
            ctx.reset_steps();
            Ok(eng.eval_coord_ctx(coord, &mut ctx, 0))
        })
        .unwrap();
        // 4 data rows * 3 needed cols = 12 cell lookups (not 500,000 * 3 = 1,500,000).
        assert_eq!(eval_calls, 12);
        assert_eq!(summary.grand_totals, vec![650.0]);

        // Array formula spill cells inside pivot range are included via settled CellIndex without cloning.
        let mut awb = WorkbookEngine::new();
        let s = awb.add_sheet("S");
        s.set_cell("A1", "Grp").unwrap();
        s.set_cell("B1", "Val").unwrap();
        s.set_cell("A2", "A").unwrap();
        s.set_cell("A3", "A").unwrap();
        s.set_cell("A4", "B").unwrap();
        s.set_cell("B2", "=SEQUENCE(3,1,10,10)").unwrap();
        s.set_cell("Z200000", "far").unwrap();
        let aspec = DynamicPivotSpec {
            range: CellRange::parse("A1:B200000").unwrap(),
            header: true,
            row_fields: vec![0],
            col_fields: vec![],
            filter_fields: vec![],
            value_fields: vec![(1, PivotAggregation::Sum)],
            filters: vec![],
        };
        let out = awb
            .compute_dynamic_pivot_within("S", &aspec, 100_000, Duration::from_secs(5))
            .unwrap();
        assert_eq!(
            out.row_tuples,
            vec![vec!["A".to_string()], vec!["B".to_string()]]
        );
        assert_eq!(out.row_totals, vec![vec![30.0], vec![30.0]]);
        assert_eq!(out.grand_totals, vec![60.0]);

        // Single-row range with header=true produces an empty pivot (never treats header as data).
        let header_only = DynamicPivotSpec {
            range: CellRange::parse("A1:B1").unwrap(),
            header: true,
            row_fields: vec![0],
            col_fields: vec![],
            filter_fields: vec![],
            value_fields: vec![(1, PivotAggregation::Sum)],
            filters: vec![],
        };
        let empty_out = awb
            .compute_dynamic_pivot_within("S", &header_only, 100_000, Duration::from_secs(5))
            .unwrap();
        assert!(empty_out.row_tuples.is_empty());
        assert_eq!(empty_out.grand_totals, vec![0.0]);
    }
}
