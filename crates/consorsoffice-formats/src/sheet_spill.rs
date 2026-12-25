//! The arrays of a sheet that spill (PD-217): where the formula sits and how many rows and columns of
//! values it filled when the file was written. The cells after the first are the formula's results,
//! not cells of their own: a reader drops their cached values, and a writer stores them as values
//! next to the formula.

use std::collections::HashMap;

/// Anchors one sheet may list; further ones read as plain formulas.
pub const MAX_SPILL_REFS: usize = 4_096;
/// Cells the lists of one sheet may cover together (the engine's spill budget, PD-217).
pub const MAX_SPILL_REF_CELLS: usize = 2_097_152;

/// One array: the anchor's cell and the size of the area, rows and columns, at least two cells.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub struct SpillRef {
    pub row: u32,
    pub col: u32,
    pub rows: u32,
    pub cols: u32,
}

impl SpillRef {
    pub fn area(&self) -> u64 {
        u64::from(self.rows) * u64::from(self.cols)
    }

    /// Whether `(row, col)` is a cell of the area after the anchor.
    pub fn covers_after_anchor(&self, row: u32, col: u32) -> bool {
        row >= self.row
            && col >= self.col
            && row - self.row < self.rows
            && col - self.col < self.cols
            && (row, col) != (self.row, self.col)
    }

    /// The area in A1 notation (`B2:D4`).
    pub fn a1(&self) -> String {
        let end = |row: u32, col: u32| {
            let mut text = String::new();
            let mut n = u64::from(col) + 1;
            let mut letters = Vec::new();
            while n > 0 {
                letters.push(b'A' + ((n - 1) % 26) as u8);
                n = (n - 1) / 26;
            }
            letters.reverse();
            text.push_str(std::str::from_utf8(&letters).unwrap_or(""));
            text.push_str(&(u64::from(row) + 1).to_string());
            text
        };
        let last_row = self.row.saturating_add(self.rows.saturating_sub(1));
        let last_col = self.col.saturating_add(self.cols.saturating_sub(1));
        format!("{}:{}", end(self.row, self.col), end(last_row, last_col))
    }
}

/// Column coverage of the spill areas active at one row. Rows are visited in order, so the
/// areas enter and leave once and each formula cell checks its column in O(log columns).
pub(crate) struct SpillCover<'a> {
    spills: &'a [SpillRef],
    starts: Vec<usize>,
    ends: Vec<usize>,
    next_start: usize,
    next_end: usize,
    tree: Vec<i32>,
    anchor_counts: HashMap<(u32, u32), u32>,
}

const SPILL_TREE_COLS: usize = 1 << 14;

impl<'a> SpillCover<'a> {
    pub(crate) fn new(spills: &'a [SpillRef]) -> Self {
        let usable: Vec<usize> = (0..spills.len())
            .filter(|&i| spills[i].rows > 0 && spills[i].cols > 0)
            .collect();
        let mut starts = usable.clone();
        starts.sort_unstable_by_key(|&i| spills[i].row);
        let mut ends = usable.clone();
        ends.sort_unstable_by_key(|&i| u64::from(spills[i].row) + u64::from(spills[i].rows));
        let mut anchor_counts = HashMap::new();
        for &i in &usable {
            let r = &spills[i];
            *anchor_counts.entry((r.row, r.col)).or_insert(0u32) += 1;
        }
        Self {
            spills,
            starts,
            ends,
            next_start: 0,
            next_end: 0,
            tree: vec![0; SPILL_TREE_COLS + 1],
            anchor_counts,
        }
    }

    fn add_point(&mut self, col: u32, delta: i32) {
        let mut i = col as usize + 1;
        while i <= SPILL_TREE_COLS {
            self.tree[i] += delta;
            i += i & i.wrapping_neg();
        }
    }

    fn add_range(&mut self, col0: u32, col1: u32, delta: i32) {
        let col0 = col0 as usize;
        let col1 = (col1 as usize).min(SPILL_TREE_COLS - 1);
        if col0 > col1 || col0 >= SPILL_TREE_COLS {
            return;
        }
        self.add_point(col0 as u32, delta);
        if col1 + 1 < SPILL_TREE_COLS {
            self.add_point((col1 + 1) as u32, -delta);
        }
    }

    fn range_of(&self, i: usize) -> (u32, u32) {
        let r = &self.spills[i];
        (r.col, r.col.saturating_add(r.cols - 1))
    }

    pub(crate) fn enter_row(&mut self, row: u32) {
        while self
            .starts
            .get(self.next_start)
            .is_some_and(|&i| self.spills[i].row <= row)
        {
            let i = self.starts[self.next_start];
            let (c0, c1) = self.range_of(i);
            self.add_range(c0, c1, 1);
            self.next_start += 1;
        }
        while self.ends.get(self.next_end).is_some_and(|&i| {
            u64::from(self.spills[i].row) + u64::from(self.spills[i].rows) <= u64::from(row)
        }) {
            let i = self.ends[self.next_end];
            let (c0, c1) = self.range_of(i);
            self.add_range(c0, c1, -1);
            self.next_end += 1;
        }
    }

    pub(crate) fn covered_after_anchor(&self, row: u32, col: u32) -> bool {
        if col as usize >= SPILL_TREE_COLS {
            return false;
        }
        let mut count = 0i32;
        let mut i = col as usize + 1;
        while i > 0 {
            count += self.tree[i];
            i &= i - 1;
        }
        let anchors = self.anchor_counts.get(&(row, col)).copied().unwrap_or(0) as i32;
        count > anchors
    }
}

/// Whether `(row, col)` lies strictly after the anchor inside any of `spills`.
pub fn is_covered_by_spills(spills: &[SpillRef], row: u32, col: u32) -> bool {
    spills.iter().any(|r| r.covers_after_anchor(row, col))
}

/// Whether two spill areas share any cell (including their anchor cells).
pub fn spills_overlap(a: SpillRef, b: SpillRef) -> bool {
    if a.rows == 0 || a.cols == 0 || b.rows == 0 || b.cols == 0 {
        return true;
    }
    let a_r1 = a.row.saturating_add(a.rows - 1);
    let a_c1 = a.col.saturating_add(a.cols - 1);
    let b_r1 = b.row.saturating_add(b.rows - 1);
    let b_c1 = b.col.saturating_add(b.cols - 1);
    a.row <= b_r1 && b.row <= a_r1 && a.col <= b_c1 && b.col <= a_c1
}

/// Whether a sheet's spill list is a valid, bounded, non-overlapping list of areas.
pub fn spills_within_bounds(refs: &[SpillRef], max_rows: u32, max_cols: u32) -> bool {
    if refs.len() > MAX_SPILL_REFS {
        return false;
    }
    let mut covered = 0u64;
    let max_cells = MAX_SPILL_REF_CELLS as u64;
    for (i, r) in refs.iter().enumerate() {
        let area = r.area();
        let fits = r.rows >= 1
            && r.cols >= 1
            && area > 1
            && r.row.checked_add(r.rows).is_some_and(|end| end <= max_rows)
            && r.col.checked_add(r.cols).is_some_and(|end| end <= max_cols);
        if !fits || covered.saturating_add(area) > max_cells {
            return false;
        }
        covered += area;
        if refs[..i].iter().any(|&other| spills_overlap(other, *r)) {
            return false;
        }
    }
    true
}

/// The refs that fit the bounds of a sheet and the budget, one per anchor, by position.
pub fn normalize_spills(refs: &[SpillRef], max_rows: u32, max_cols: u32) -> Vec<SpillRef> {
    let mut kept: Vec<SpillRef> = Vec::new();
    let mut covered = 0u64;
    let max_cells = MAX_SPILL_REF_CELLS as u64;
    for r in refs {
        let area = r.area();
        let fits = r.rows >= 1
            && r.cols >= 1
            && area > 1
            && r.row.checked_add(r.rows).is_some_and(|end| end <= max_rows)
            && r.col.checked_add(r.cols).is_some_and(|end| end <= max_cols);
        if !fits || kept.len() >= MAX_SPILL_REFS || covered.saturating_add(area) > max_cells {
            continue;
        }
        covered += area;
        kept.push(*r);
    }
    kept.sort_unstable();
    kept.dedup_by_key(|r| (r.row, r.col));
    kept
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn huge_spill_area_uses_u64_and_covered_check_works_without_expansion() {
        let giant = SpillRef {
            row: 0,
            col: 0,
            rows: 1_048_576,
            cols: 16_384,
        };
        assert_eq!(giant.area(), 17_179_869_184u64);
        assert!(normalize_spills(&[giant], 1_048_576, 16_384).is_empty());

        let valid = SpillRef {
            row: 2,
            col: 3,
            rows: 3,
            cols: 4,
        };
        assert!(!is_covered_by_spills(&[valid], 2, 3));
        assert!(is_covered_by_spills(&[valid], 2, 4));
        assert!(is_covered_by_spills(&[valid], 4, 6));
        assert!(!is_covered_by_spills(&[valid], 5, 6));
    }
}
