//! Worksheet hidden row/column interval runs and merged cell range validation.
//!
//! Pure in-memory interval & merge geometry helpers used by [`crate::SheetStyling`] and
//! `sheet_engine` (zero legacy XML serialization).

use crate::CellBox;
use std::collections::HashMap;

/// Maximum merged ranges permitted on one worksheet.
pub const MAX_MERGES: usize = 100_000;
/// Maximum total hidden rows permitted across all runs on one worksheet.
pub const MAX_HIDDEN_ROWS: u64 = 100_000;

/// Returns the total count of indices covered by inclusive `runs`.
#[inline]
pub fn run_total(runs: &[(u32, u32)]) -> u64 {
    runs.iter()
        .map(|&(s, e)| u64::from(e.saturating_sub(s)) + 1)
        .sum()
}

/// Inserts inclusive interval `start..=end` into sorted, disjoint, non-adjacent `runs`.
#[allow(dead_code, reason = "helper shared across sheet layout modules")]
pub(crate) fn add_run(runs: &mut Vec<(u32, u32)>, start: u32, end: u32) {
    if start > end {
        return;
    }
    match runs.last_mut() {
        None => runs.push((start, end)),
        Some(last) if start > last.1.saturating_add(1) => runs.push((start, end)),
        Some(last) if start >= last.0 => {
            last.1 = last.1.max(end);
        }
        Some(_) => {
            runs.push((start, end));
            normalize_runs(runs);
        }
    }
}

/// Sorts `runs` and coalesces overlapping or adjacent inclusive intervals in place.
pub fn normalize_runs(runs: &mut Vec<(u32, u32)>) {
    runs.retain(|&(s, e)| s <= e);
    if runs.len() <= 1 {
        return;
    }
    runs.sort_unstable();
    let mut write = 0usize;
    for read in 1..runs.len() {
        let (s, e) = runs[read];
        if s <= runs[write].1.saturating_add(1) {
            runs[write].1 = runs[write].1.max(e);
        } else {
            write += 1;
            runs[write] = (s, e);
        }
    }
    runs.truncate(write + 1);
}

/// Computes the sorted intersection of two sorted, disjoint inclusive run slices.
pub fn intersect_runs(a: &[(u32, u32)], b: &[(u32, u32)]) -> Vec<(u32, u32)> {
    let (mut i, mut j) = (0usize, 0usize);
    let mut out = Vec::new();
    while i < a.len() && j < b.len() {
        let lo = a[i].0.max(b[j].0);
        let hi = a[i].1.min(b[j].1);
        if lo <= hi {
            out.push((lo, hi));
        }
        if a[i].1 < b[j].1 {
            i += 1;
        } else {
            j += 1;
        }
    }
    out
}

/// Subtracts sorted disjoint runs `b` from sorted disjoint runs `a`.
pub(crate) fn subtract_runs(a: &[(u32, u32)], b: &[(u32, u32)]) -> Vec<(u32, u32)> {
    let mut out = Vec::with_capacity(a.len());
    let mut j = 0usize;
    for &(start, end) in a {
        while j < b.len() && b[j].1 < start {
            j += 1;
        }
        let mut cursor = start;
        let mut k = j;
        while cursor <= end {
            match b.get(k) {
                Some(&(cut_lo, cut_hi)) if cut_lo <= end => {
                    if cut_lo > cursor {
                        out.push((cursor, cut_lo - 1));
                    }
                    if cut_hi >= end {
                        break;
                    }
                    cursor = cut_hi + 1;
                    k += 1;
                }
                _ => {
                    out.push((cursor, end));
                    break;
                }
            }
        }
    }
    out
}

/// Binary-searches sorted disjoint `runs` for `index`.
#[inline]
pub(crate) fn run_contains(runs: &[(u32, u32)], index: u32) -> bool {
    let after = runs.partition_point(|&(s, _)| s <= index);
    after > 0 && runs[after - 1].1 >= index
}

struct MaxSegTree {
    n: usize,
    max: Vec<i32>,
    lazy: Vec<i32>,
}

impl MaxSegTree {
    fn new(n: usize) -> Self {
        let size = n.saturating_mul(4).max(4);
        Self {
            n,
            max: vec![0; size],
            lazy: vec![0; size],
        }
    }

    fn push(&mut self, node: usize) {
        let value = self.lazy[node];
        if value != 0 {
            for child in [node * 2, node * 2 + 1] {
                self.lazy[child] += value;
                self.max[child] += value;
            }
            self.lazy[node] = 0;
        }
    }

    fn add(&mut self, from: usize, to: usize, value: i32) {
        if from <= to && self.n > 0 {
            self.add_rec(1, 0, self.n - 1, from, to, value);
        }
    }

    fn add_rec(&mut self, node: usize, lo: usize, hi: usize, from: usize, to: usize, value: i32) {
        if from <= lo && hi <= to {
            self.max[node] += value;
            self.lazy[node] += value;
            return;
        }
        self.push(node);
        let mid = (lo + hi) / 2;
        if from <= mid {
            self.add_rec(node * 2, lo, mid, from, to, value);
        }
        if to > mid {
            self.add_rec(node * 2 + 1, mid + 1, hi, from, to, value);
        }
        self.max[node] = self.max[node * 2].max(self.max[node * 2 + 1]);
    }

    fn query_max(&mut self, from: usize, to: usize) -> i32 {
        if from > to || self.n == 0 {
            0
        } else {
            self.query_rec(1, 0, self.n - 1, from, to)
        }
    }

    fn query_rec(&mut self, node: usize, lo: usize, hi: usize, from: usize, to: usize) -> i32 {
        if from <= lo && hi <= to {
            return self.max[node];
        }
        self.push(node);
        let mid = (lo + hi) / 2;
        let mut best = 0;
        if from <= mid {
            best = best.max(self.query_rec(node * 2, lo, mid, from, to));
        }
        if to > mid {
            best = best.max(self.query_rec(node * 2 + 1, mid + 1, hi, from, to));
        }
        best
    }
}

#[allow(dead_code, reason = "helper for merge deduplication")]
fn boxes_overlap(a: &CellBox, b: &CellBox) -> bool {
    a.row0 <= b.row1 && a.row1 >= b.row0 && a.col0 <= b.col1 && a.col1 >= b.col0
}

/// Whether any two rectangles share a cell, in O(n log n) via sweep line + segment tree.
pub fn merges_overlap(merges: &[CellBox]) -> bool {
    if merges.len() < 2 {
        return false;
    }
    if merges.iter().any(|m| m.row0 > m.row1 || m.col0 > m.col1) {
        return true;
    }
    let mut xs: Vec<u32> = Vec::with_capacity(merges.len() * 2);
    for m in merges {
        xs.push(m.col0);
        xs.push(m.col1.saturating_add(1));
    }
    xs.sort_unstable();
    xs.dedup();
    let segments = xs.len().saturating_sub(1);
    if segments == 0 {
        return false;
    }
    let mut events: Vec<(u32, bool, usize, usize)> = Vec::with_capacity(merges.len() * 2);
    for m in merges {
        let left = xs.binary_search(&m.col0).unwrap_or(0);
        let end_col = m.col1.saturating_add(1);
        let right = xs
            .binary_search(&end_col)
            .unwrap_or(xs.len() - 1)
            .saturating_sub(1);
        if left > right || right >= segments {
            return true;
        }
        events.push((m.row0, true, left, right));
        events.push((m.row1.saturating_add(1), false, left, right));
    }
    events.sort_unstable_by_key(|&(row, add, _, _)| (row, u8::from(add)));
    let mut tree = MaxSegTree::new(segments);
    for (_, add, left, right) in events {
        if add {
            if tree.query_max(left, right) > 0 {
                return true;
            }
            tree.add(left, right, 1);
        } else {
            tree.add(left, right, -1);
        }
    }
    false
}

/// Whether every rectangle is a valid non-single merged range inside `max_rows` by `max_cols` cells
/// and no two share a cell.
pub fn merges_valid(merges: &[CellBox], max_rows: u32, max_cols: u32) -> bool {
    merges.iter().all(|m| {
        m.row0 <= m.row1
            && m.col0 <= m.col1
            && m.row1 < max_rows
            && m.col1 < max_cols
            && m.area() > 1
    }) && !merges_overlap(merges)
}

#[allow(dead_code, reason = "helper for deduplicating imported merge ranges")]
pub(crate) fn dedupe_merges(merges: Vec<CellBox>) -> (Vec<CellBox>, u32) {
    const MERGE_BLOCK_ROWS: u32 = 64;
    const MERGE_TALL_BLOCKS: u32 = 4096;
    let mut kept: Vec<CellBox> = Vec::with_capacity(merges.len());
    let mut buckets: HashMap<u32, Vec<usize>> = HashMap::new();
    let mut tall: Vec<usize> = Vec::new();
    let mut dropped = 0u32;
    for m in merges {
        if m.row0 > m.row1 || m.col0 > m.col1 || m.area() <= 1 {
            dropped += 1;
            continue;
        }
        let first = m.row0 / MERGE_BLOCK_ROWS;
        let last = m.row1 / MERGE_BLOCK_ROWS;
        let is_tall = last - first > MERGE_TALL_BLOCKS;
        let conflict = if is_tall {
            kept.iter().any(|k| boxes_overlap(k, &m))
        } else {
            tall.iter().any(|&i| boxes_overlap(&kept[i], &m))
                || (first..=last).any(|b| {
                    buckets
                        .get(&b)
                        .is_some_and(|ids| ids.iter().any(|&i| boxes_overlap(&kept[i], &m)))
                })
        };
        if conflict {
            dropped += 1;
            continue;
        }
        let id = kept.len();
        kept.push(m);
        if is_tall {
            tall.push(id);
        } else {
            for b in first..=last {
                buckets.entry(b).or_default().push(id);
            }
        }
    }
    (kept, dropped)
}
