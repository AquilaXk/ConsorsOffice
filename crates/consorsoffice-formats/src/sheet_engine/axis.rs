//! Structural row/column shift and sheet-rename reference rewriters backed by `xlsx6::formula::rewrite`.

use std::collections::BTreeMap;
use std::time::Duration;

use xlsx6::formula::{
    delete_sheet_in_expr, displace_expr, parse_formula, rename_sheet_in_expr, stringify_expr_a1,
    stringify_formula_a1, StructuralAction,
};
use xlsx6::grid::SheetId;

use super::PackedCellCoordinate;
use crate::{
    normalize_runs, CellBox, ConsorsOfficeError, DefinedName, FilterColumn, LevelRun, Outline,
    RowHeights, SheetFilter, SheetTable, MAX_FILTER_ROWS,
};

pub const MAX_ROWS_PER_EDIT: u32 = 10_000;
pub const MAX_COLS_PER_EDIT: u32 = 256;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Axis {
    Row,
    Col,
}

impl Axis {
    pub const fn other(self) -> Self {
        match self {
            Self::Row => Self::Col,
            Self::Col => Self::Row,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum EditKind {
    Insert,
    Delete,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct AxisEdit {
    pub axis: Axis,
    pub kind: EditKind,
    pub at: u32,
    pub count: u32,
    pub cross: Option<(u32, u32)>,
}

impl AxisEdit {
    pub fn new(
        axis: Axis,
        kind: EditKind,
        at: u32,
        count: u32,
    ) -> Result<Self, ConsorsOfficeError> {
        let (max_extent, max_batch, label) = match axis {
            Axis::Row => (PackedCellCoordinate::MAX_ROWS, MAX_ROWS_PER_EDIT, "행"),
            Axis::Col => (PackedCellCoordinate::MAX_COLS, MAX_COLS_PER_EDIT, "열"),
        };
        if count == 0 || count > max_batch {
            return Err(ConsorsOfficeError::InvalidArgument(format!(
                "한 번에 {label} 1~{max_batch}개까지 삽입하거나 삭제할 수 있습니다."
            )));
        }
        if at >= max_extent || (kind == EditKind::Delete && count > max_extent - at) {
            return Err(ConsorsOfficeError::InvalidArgument(format!(
                "{label} 위치가 시트 범위를 벗어났습니다."
            )));
        }
        Ok(Self {
            axis,
            kind,
            at,
            count,
            cross: None,
        })
    }

    pub fn with_cols(self, first: u32, last: u32) -> Result<Self, ConsorsOfficeError> {
        self.scoped(Axis::Row, first, last, PackedCellCoordinate::MAX_COLS)
    }

    pub fn with_rows(self, first: u32, last: u32) -> Result<Self, ConsorsOfficeError> {
        self.scoped(Axis::Col, first, last, PackedCellCoordinate::MAX_ROWS)
    }

    fn scoped(
        mut self,
        axis: Axis,
        first: u32,
        last: u32,
        cross_extent: u32,
    ) -> Result<Self, ConsorsOfficeError> {
        if self.axis != axis || first > last || last >= cross_extent {
            return Err(ConsorsOfficeError::InvalidArgument(
                "범위를 지정한 행·열 편집이 올바르지 않습니다.".to_string(),
            ));
        }
        self.cross = (!(first == 0 && last + 1 == cross_extent)).then_some((first, last));
        Ok(self)
    }

    #[inline]
    const fn cross_of(&self, b: &CellBox) -> (u32, u32) {
        match self.axis {
            Axis::Row => (b.col0, b.col1),
            Axis::Col => (b.row0, b.row1),
        }
    }

    #[inline]
    pub const fn covers_cross(&self, lo: u32, hi: u32) -> bool {
        match self.cross {
            None => true,
            Some((from, to)) => lo >= from && hi <= to,
        }
    }

    #[inline]
    pub const fn covers_box(&self, b: &CellBox) -> bool {
        let (lo, hi) = self.cross_of(b);
        self.covers_cross(lo, hi)
    }

    #[inline]
    pub const fn straddles_box(&self, b: &CellBox) -> bool {
        let Some((from, to)) = self.cross else {
            return false;
        };
        let (main_lo, main_hi) = match self.axis {
            Axis::Row => (b.row0, b.row1),
            Axis::Col => (b.col0, b.col1),
        };
        if main_hi < self.at {
            return false;
        }
        let (c_lo, c_hi) = self.cross_of(b);
        let overlaps = c_lo <= to && c_hi >= from;
        let inside = c_lo >= from && c_hi <= to;
        overlaps && !inside && (main_lo >= self.at || main_hi >= self.at)
    }

    #[inline]
    pub const fn max_extent(&self) -> u32 {
        match self.axis {
            Axis::Row => PackedCellCoordinate::MAX_ROWS,
            Axis::Col => PackedCellCoordinate::MAX_COLS,
        }
    }

    #[inline]
    pub fn map_index(&self, index: u32) -> Option<u32> {
        match self.kind {
            EditKind::Insert => {
                if index < self.at {
                    Some(index)
                } else {
                    let next = index.checked_add(self.count)?;
                    (next < self.max_extent()).then_some(next)
                }
            }
            EditKind::Delete => {
                let end = self.at.saturating_add(self.count);
                if index < self.at {
                    Some(index)
                } else if index < end {
                    None
                } else {
                    Some(index - self.count)
                }
            }
        }
    }

    #[inline]
    pub fn unmap_index(&self, new_index: u32) -> Option<u32> {
        match self.kind {
            EditKind::Insert => {
                if new_index < self.at {
                    Some(new_index)
                } else if new_index < self.at.saturating_add(self.count) {
                    None
                } else {
                    Some(new_index - self.count)
                }
            }
            EditKind::Delete => {
                if new_index < self.at {
                    Some(new_index)
                } else {
                    let old = new_index.checked_add(self.count)?;
                    (old < self.max_extent()).then_some(old)
                }
            }
        }
    }

    #[inline]
    pub fn map_coord(&self, coord: PackedCellCoordinate) -> Option<PackedCellCoordinate> {
        match self.axis {
            Axis::Row => {
                if !self.covers_cross(coord.col(), coord.col()) {
                    return Some(coord);
                }
                let r = self.map_index(coord.row())?;
                PackedCellCoordinate::new(r, coord.col()).ok()
            }
            Axis::Col => {
                if !self.covers_cross(coord.row(), coord.row()) {
                    return Some(coord);
                }
                let c = self.map_index(coord.col())?;
                PackedCellCoordinate::new(coord.row(), c).ok()
            }
        }
    }

    pub fn shift_span(&self, lo: u32, hi: u32) -> Option<(u32, u32)> {
        let (a, b) = (lo.min(hi), lo.max(hi));
        let max_idx = self.max_extent() - 1;
        match self.kind {
            EditKind::Insert => {
                if b < self.at {
                    Some((a, b))
                } else if a >= self.at {
                    let na = a.checked_add(self.count)?;
                    let nb = b.checked_add(self.count)?;
                    (nb <= max_idx).then_some((na, nb))
                } else {
                    let nb = b.checked_add(self.count)?.min(max_idx);
                    Some((a, nb))
                }
            }
            EditKind::Delete => {
                let del_end = self.at.saturating_add(self.count).saturating_sub(1);
                if b < self.at {
                    Some((a, b))
                } else if a > del_end {
                    Some((a - self.count, b - self.count))
                } else if a >= self.at && b <= del_end {
                    None
                } else if a >= self.at && b > del_end {
                    Some((self.at, b - self.count))
                } else if a < self.at && b <= del_end {
                    Some((a, self.at - 1))
                } else {
                    Some((a, b - self.count))
                }
            }
        }
    }

    pub(crate) fn to_xlsx6_action(self, sheet: SheetId) -> StructuralAction {
        match (self.axis, self.kind) {
            (Axis::Row, EditKind::Insert) => StructuralAction::InsertRows {
                sheet,
                at_row: self.at + 1,
                count: self.count,
            },
            (Axis::Row, EditKind::Delete) => StructuralAction::DeleteRows {
                sheet,
                at_row: self.at + 1,
                count: self.count,
            },
            (Axis::Col, EditKind::Insert) => StructuralAction::InsertCols {
                sheet,
                at_col: (self.at + 1) as u16,
                count: self.count as u16,
            },
            (Axis::Col, EditKind::Delete) => StructuralAction::DeleteCols {
                sheet,
                at_col: (self.at + 1) as u16,
                count: self.count as u16,
            },
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct AxisBudget {
    pub time: Duration,
    pub max_rewrites: usize,
}

impl Default for AxisBudget {
    fn default() -> Self {
        Self {
            time: Duration::from_secs(5),
            max_rewrites: 500_000,
        }
    }
}

impl AxisBudget {
    pub const fn within(time: Duration) -> Self {
        Self {
            time,
            max_rewrites: 500_000,
        }
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct AxisEditReport {
    pub rewritten: Vec<(usize, PackedCellCoordinate)>,
    pub removed_cells: usize,
    pub names_changed: bool,
}

#[derive(Debug, Clone, Copy)]
pub enum SheetChange<'a> {
    Rename {
        from: &'a str,
        to: &'a str,
    },
    Delete {
        name: &'a str,
        tab_order: &'a [&'a str],
    },
    Move {
        moved: &'a [String],
        tab_order: &'a [&'a str],
        new_order: &'a [String],
    },
}

/// Quotes a sheet name for A1 references (quoting non-ASCII, spaces, and special chars).
pub fn quote_sheet_name(name: &str) -> String {
    if name.is_empty() {
        return "''".to_string();
    }
    let needs_quote = !name.is_ascii()
        || (!name.as_bytes()[0].is_ascii_alphabetic() && name.as_bytes()[0] != b'_')
        || name
            .bytes()
            .any(|b| !(b.is_ascii_alphanumeric() || b == b'_' || b == b'.'))
        || name.eq_ignore_ascii_case("TRUE")
        || name.eq_ignore_ascii_case("FALSE")
        || crate::sheet_names::defined_name_problem(name).is_some();
    if needs_quote {
        format!("'{}'", name.replace('\'', "''"))
    } else {
        name.to_string()
    }
}

/// Rewrites formula or range references for `edit` using `xlsx6::formula::displace_expr`.
///
/// Returns `Some(rewritten)` only when the text actually changes.
pub fn rewrite_formula_refs(
    formula: &str,
    own_sheet: &str,
    target_sheet: &str,
    edit: &AxisEdit,
    _strict_full_sheet: bool,
) -> Option<String> {
    let trimmed = formula.trim();
    if trimmed.is_empty() {
        return None;
    }
    let had_eq = trimmed.starts_with('=');
    let parse_input = if had_eq {
        trimmed.to_string()
    } else {
        format!("={trimmed}")
    };
    let expr = parse_formula(&parse_input).ok()?;
    let own_id = SheetId(0);
    let target_id = if own_sheet.eq_ignore_ascii_case(target_sheet) {
        SheetId(0)
    } else {
        SheetId(1)
    };
    let action = edit.to_xlsx6_action(target_id);
    let resolve_sheet = |name: &str| -> Option<SheetId> {
        if name.eq_ignore_ascii_case(target_sheet) {
            Some(target_id)
        } else if name.eq_ignore_ascii_case(own_sheet) {
            Some(own_id)
        } else {
            None
        }
    };
    let displaced = displace_expr(&expr, own_id, &action, &resolve_sheet);
    if displaced == expr {
        return None;
    }
    let mut out = if had_eq {
        stringify_formula_a1(&displaced)
    } else {
        stringify_expr_a1(&displaced)
    };
    if !had_eq {
        if let (Some((orig_prefix, _)), Some((out_prefix, out_rest))) =
            (trimmed.split_once('!'), out.split_once('!'))
        {
            let unquote = |s: &str| {
                let s = s.trim();
                if s.len() >= 2 && s.starts_with('\'') && s.ends_with('\'') {
                    s[1..s.len() - 1].replace("''", "'")
                } else {
                    s.to_string()
                }
            };
            if unquote(orig_prefix).eq_ignore_ascii_case(&unquote(out_prefix)) {
                out = format!("{orig_prefix}!{out_rest}");
            }
        }
    }
    (out != trimmed).then_some(out)
}

/// Rewrites sheet names in a formula or range string using `xlsx6::formula::rewrite`.
///
/// Returns `Some(rewritten)` only when the text changes.
fn rewrite_sheet_qual_3d(qual: &str, change: SheetChange<'_>) -> Option<Option<String>> {
    let trimmed = qual.trim();
    let (a_raw, b_raw) = trimmed.split_once(':')?;
    let a = a_raw.trim().trim_matches('\'').replace("''", "'");
    let b = b_raw.trim().trim_matches('\'').replace("''", "'");
    let same = |x: &str, y: &str| {
        if x.is_ascii() && y.is_ascii() {
            x.eq_ignore_ascii_case(y)
        } else {
            x.to_lowercase() == y.to_lowercase()
        }
    };
    match change {
        SheetChange::Rename { from, to } => {
            let a_hit = same(&a, from);
            let b_hit = same(&b, from);
            if !a_hit && !b_hit {
                return None;
            }
            let na = if a_hit { to.to_string() } else { a };
            let nb = if b_hit { to.to_string() } else { b };
            Some(Some(format!("{na}:{nb}")))
        }
        SheetChange::Delete { name, tab_order } => {
            let ia = tab_order.iter().position(|s| same(s, &a))?;
            let ib = tab_order.iter().position(|s| same(s, &b))?;
            let (lo, hi) = if ia <= ib { (ia, ib) } else { (ib, ia) };
            let hit_lo = same(tab_order[lo], name);
            let hit_hi = same(tab_order[hi], name);
            if !hit_lo && !hit_hi {
                return None;
            }
            if lo == hi {
                return Some(None);
            }
            let new_lo = if hit_lo { lo + 1 } else { lo };
            let new_hi = if hit_hi { hi - 1 } else { hi };
            if new_lo > new_hi {
                Some(None)
            } else if new_lo == new_hi {
                Some(Some(tab_order[new_lo].to_string()))
            } else {
                Some(Some(format!("{}:{}", tab_order[new_lo], tab_order[new_hi])))
            }
        }
        SheetChange::Move {
            moved,
            tab_order,
            new_order,
        } => {
            let old_a = tab_order.iter().position(|s| same(s, &a))?;
            let old_b = tab_order.iter().position(|s| same(s, &b))?;
            let new_a = new_order.iter().position(|s| same(s, &a))?;
            let new_b = new_order.iter().position(|s| same(s, &b))?;
            let crossed = (old_a < old_b && new_a > new_b) || (old_a > old_b && new_a < new_b);
            let (lo, hi) = if old_a <= old_b {
                (old_a, old_b)
            } else {
                (old_b, old_a)
            };
            let a_moved = moved.iter().any(|m| same(m, &a));
            let b_moved = moved.iter().any(|m| same(m, &b));
            if !(crossed || (a_moved && b_moved)) {
                return None;
            }
            let remaining: Vec<&str> = tab_order[lo..=hi]
                .iter()
                .copied()
                .filter(|s| !moved.iter().any(|m| same(m, s)))
                .collect();
            if remaining.is_empty() {
                None
            } else if remaining.len() == 1 {
                Some(Some(remaining[0].to_string()))
            } else {
                Some(Some(format!(
                    "{}:{}",
                    remaining[0],
                    remaining[remaining.len() - 1]
                )))
            }
        }
    }
}

fn rewrite_expr_3d_sheets(
    expr: &xlsx6::formula::Expr,
    change: SheetChange<'_>,
    changed: &mut bool,
) -> xlsx6::formula::Expr {
    use xlsx6::formula::{Expr, SheetQual};
    use xlsx6::grid::CalcError;
    let map_qual = |q: &SheetQual, changed: &mut bool| -> Result<SheetQual, ()> {
        if let SheetQual::Named(s) = q {
            if let Some(res) = rewrite_sheet_qual_3d(s, change) {
                *changed = true;
                return match res {
                    Some(next) => Ok(SheetQual::Named(next)),
                    None => Err(()),
                };
            }
        }
        Ok(q.clone())
    };
    match expr {
        Expr::Cell(q, a) => match map_qual(q, changed) {
            Ok(nq) => Expr::Cell(nq, *a),
            Err(()) => Expr::ErrorLit(CalcError::Ref),
        },
        Expr::SpillRef(q, a) => match map_qual(q, changed) {
            Ok(nq) => Expr::SpillRef(nq, *a),
            Err(()) => Expr::ErrorLit(CalcError::Ref),
        },
        Expr::Range(q, a, b) => match map_qual(q, changed) {
            Ok(nq) => Expr::Range(nq, *a, *b),
            Err(()) => Expr::ErrorLit(CalcError::Ref),
        },
        Expr::FullColRange(q, a, b) => match map_qual(q, changed) {
            Ok(nq) => Expr::FullColRange(nq, *a, *b),
            Err(()) => Expr::ErrorLit(CalcError::Ref),
        },
        Expr::FullRowRange(q, a, b) => match map_qual(q, changed) {
            Ok(nq) => Expr::FullRowRange(nq, *a, *b),
            Err(()) => Expr::ErrorLit(CalcError::Ref),
        },
        Expr::ArrayLit(rows) => Expr::ArrayLit(
            rows.iter()
                .map(|r| {
                    r.iter()
                        .map(|e| rewrite_expr_3d_sheets(e, change, changed))
                        .collect()
                })
                .collect(),
        ),
        Expr::RefUnion(items) => Expr::RefUnion(
            items
                .iter()
                .map(|e| rewrite_expr_3d_sheets(e, change, changed))
                .collect(),
        ),
        Expr::RefIntersect(a, b) => Expr::RefIntersect(
            Box::new(rewrite_expr_3d_sheets(a, change, changed)),
            Box::new(rewrite_expr_3d_sheets(b, change, changed)),
        ),
        Expr::DynamicRange(a, b) => Expr::DynamicRange(
            Box::new(rewrite_expr_3d_sheets(a, change, changed)),
            Box::new(rewrite_expr_3d_sheets(b, change, changed)),
        ),
        Expr::Paren(a) => Expr::Paren(Box::new(rewrite_expr_3d_sheets(a, change, changed))),
        Expr::ImplicitIntersect(a) => {
            Expr::ImplicitIntersect(Box::new(rewrite_expr_3d_sheets(a, change, changed)))
        }
        Expr::UnaryNeg(a) => Expr::UnaryNeg(Box::new(rewrite_expr_3d_sheets(a, change, changed))),
        Expr::UnaryPlus(a) => Expr::UnaryPlus(Box::new(rewrite_expr_3d_sheets(a, change, changed))),
        Expr::Percent(a) => Expr::Percent(Box::new(rewrite_expr_3d_sheets(a, change, changed))),
        Expr::Binary(op, a, b) => Expr::Binary(
            op.clone(),
            Box::new(rewrite_expr_3d_sheets(a, change, changed)),
            Box::new(rewrite_expr_3d_sheets(b, change, changed)),
        ),
        Expr::Call(n, args) => Expr::Call(
            n.clone(),
            args.iter()
                .map(|e| rewrite_expr_3d_sheets(e, change, changed))
                .collect(),
        ),
        Expr::Invoke(f, args) => Expr::Invoke(
            Box::new(rewrite_expr_3d_sheets(f, change, changed)),
            args.iter()
                .map(|e| rewrite_expr_3d_sheets(e, change, changed))
                .collect(),
        ),
        other => other.clone(),
    }
}

fn quote_non_ascii_sheet_tokens(formula: &str) -> String {
    let mut out = String::with_capacity(formula.len() + 8);
    let chars: Vec<(usize, char)> = formula.char_indices().collect();
    let mut i = 0usize;
    let mut in_dq = false;
    let mut in_sq = false;
    while i < chars.len() {
        let (byte_i, ch) = chars[i];
        if ch == '"' && !in_sq {
            in_dq = !in_dq;
            out.push(ch);
            i += 1;
            continue;
        }
        if ch == '\'' && !in_dq {
            in_sq = !in_sq;
            out.push(ch);
            i += 1;
            continue;
        }
        if !in_dq && !in_sq && !ch.is_ascii() {
            let start = byte_i;
            let mut j = i;
            let mut has_non_ascii = false;
            while j < chars.len() {
                let c = chars[j].1;
                if c.is_alphanumeric() || c == '_' || c == '.' || c == ':' {
                    if !c.is_ascii() {
                        has_non_ascii = true;
                    }
                    j += 1;
                } else {
                    break;
                }
            }
            if has_non_ascii && j < chars.len() && chars[j].1 == '!' {
                let end = chars[j].0;
                let token = &formula[start..end];
                out.push('\'');
                out.push_str(&token.replace('\'', "''"));
                out.push('\'');
                i = j;
                continue;
            }
        }
        out.push(ch);
        i += 1;
    }
    out
}

pub fn rewrite_sheet_names(formula: &str, change: SheetChange<'_>) -> Option<String> {
    let trimmed = formula.trim();
    if trimmed.is_empty() {
        return None;
    }
    let had_eq = trimmed.starts_with('=');
    let parse_input = if had_eq {
        trimmed.to_string()
    } else {
        format!("={trimmed}")
    };
    let expr = parse_formula(&parse_input).ok()?;
    let mut changed_3d = false;
    let after_3d = rewrite_expr_3d_sheets(&expr, change, &mut changed_3d);
    let rewritten_expr = match change {
        SheetChange::Rename { from, to } => rename_sheet_in_expr(&after_3d, from, to),
        SheetChange::Delete { name, .. } => delete_sheet_in_expr(&after_3d, name),
        SheetChange::Move { .. } => {
            if !changed_3d {
                return None;
            }
            after_3d
        }
    };
    if !changed_3d && rewritten_expr == expr {
        return None;
    }
    let raw_out = if had_eq {
        stringify_formula_a1(&rewritten_expr)
    } else {
        stringify_expr_a1(&rewritten_expr)
    };
    let unquoted = unquote_simple_3d_spans(&raw_out);
    let out = quote_non_ascii_sheet_tokens(&unquoted);
    (out != trimmed).then_some(out)
}

/// Strips redundant single quotes from `'A:B'!` when neither `A` nor `B` needs quoting.
fn unquote_simple_3d_spans(formula: &str) -> String {
    let bytes = formula.as_bytes();
    let mut out = String::with_capacity(formula.len());
    let mut i = 0usize;
    let mut in_dq = false;
    while i < bytes.len() {
        if bytes[i] == b'"' {
            in_dq = !in_dq;
            out.push('"');
            i += 1;
            continue;
        }
        if !in_dq && bytes[i] == b'\'' {
            if let Some(rel_end) = formula[i + 1..].find("'!") {
                let inner = &formula[i + 1..i + 1 + rel_end];
                if let Some((a, b)) = inner.split_once(':') {
                    if !a.is_empty()
                        && !b.is_empty()
                        && !a.contains('\'')
                        && !b.contains('\'')
                        && quote_sheet_name(a) == a
                        && quote_sheet_name(b) == b
                    {
                        out.push_str(a);
                        out.push(':');
                        out.push_str(b);
                        out.push('!');
                        i += rel_end + 3;
                        continue;
                    }
                }
            }
        }
        let ch = formula[i..].chars().next().unwrap_or('\0');
        out.push(ch);
        i += ch.len_utf8();
    }
    out
}

pub fn shift_boxes(boxes: &[CellBox], edit: &AxisEdit, drop_single_cell: bool) -> Vec<CellBox> {
    let mut out = Vec::with_capacity(boxes.len());
    for &b in boxes {
        if !edit.covers_box(&b) {
            out.push(b);
            continue;
        }
        let shifted = match edit.axis {
            Axis::Row => edit.shift_span(b.row0, b.row1).map(|(r0, r1)| CellBox {
                row0: r0,
                col0: b.col0,
                row1: r1,
                col1: b.col1,
            }),
            Axis::Col => edit.shift_span(b.col0, b.col1).map(|(c0, c1)| CellBox {
                row0: b.row0,
                col0: c0,
                row1: b.row1,
                col1: c1,
            }),
        };
        if let Some(next) = shifted {
            if drop_single_cell && next.row0 == next.row1 && next.col0 == next.col1 {
                continue;
            }
            out.push(next);
        }
    }
    out
}

pub fn shift_runs(runs: &[(u32, u32)], edit: &AxisEdit) -> Vec<(u32, u32)> {
    let mut out = Vec::with_capacity(runs.len());
    for &(lo, hi) in runs {
        if let Some((a, b)) = edit.shift_span(lo, hi) {
            out.push((a, b));
        }
    }
    normalize_runs(&mut out);
    out
}

pub fn shift_widths(widths: &BTreeMap<u32, u32>, edit: &AxisEdit) -> BTreeMap<u32, u32> {
    if edit.axis != Axis::Col || edit.cross.is_some() {
        return widths.clone();
    }
    let mut out = BTreeMap::new();
    for (&col, &px) in widths {
        if let Some(next) = edit.map_index(col) {
            out.insert(next, px);
        }
    }
    out
}

pub fn shift_row_heights(heights: &RowHeights, edit: &AxisEdit) -> RowHeights {
    if edit.axis != Axis::Row || edit.cross.is_some() {
        return heights.clone();
    }
    let mut out = RowHeights::new();
    for (&row, &h) in heights {
        if let Some(next) = edit.map_index(row) {
            out.insert(next, h);
        }
    }
    if edit.kind == EditKind::Insert && edit.at > 0 {
        if let Some(&above) = heights.get(&(edit.at - 1)) {
            for offset in 0..edit.count {
                if let Some(r) = edit.at.checked_add(offset) {
                    if r < edit.max_extent() {
                        out.insert(r, above);
                    }
                }
            }
        }
    }
    out
}

pub fn shift_levels(runs: &[LevelRun], edit: &AxisEdit) -> Vec<LevelRun> {
    let mut out = Vec::with_capacity(runs.len());
    for &(lo, hi, lv) in runs {
        if let Some((a, b)) = edit.shift_span(lo, hi) {
            out.push((a, b, lv));
        }
    }
    out
}

pub fn shift_outline(outline: &Outline, edit: &AxisEdit) -> Outline {
    if edit.cross.is_some() {
        return outline.clone();
    }
    let mut next = outline.clone();
    match edit.axis {
        Axis::Row => {
            next.rows = shift_levels(&outline.rows, edit);
            next.collapsed_rows = shift_runs(&outline.collapsed_rows, edit);
        }
        Axis::Col => {
            next.cols = shift_levels(&outline.cols, edit);
            next.collapsed_cols = shift_runs(&outline.collapsed_cols, edit);
        }
    }
    next
}

#[derive(Debug, Clone, PartialEq)]
pub struct FilterShift {
    pub filter: Option<SheetFilter>,
    pub reapply: bool,
}

pub fn shift_filter(filter: &SheetFilter, edit: &AxisEdit) -> FilterShift {
    let removed = FilterShift {
        filter: None,
        reapply: false,
    };
    let box_ref = filter.range;
    let mut updated = filter.clone();
    let mut reapply = false;

    match edit.axis {
        Axis::Row => {
            if !edit.covers_box(&box_ref) {
                return FilterShift {
                    filter: Some(updated),
                    reapply: false,
                };
            }
            let header_gone = edit.kind == EditKind::Delete
                && (edit.at..edit.at + edit.count).contains(&box_ref.row0);
            if header_gone {
                return removed;
            }
            let Some((new_r0, new_r1)) = edit.shift_span(box_ref.row0, box_ref.row1) else {
                return removed;
            };
            if new_r1 - new_r0 >= MAX_FILTER_ROWS {
                return removed;
            }
            updated.range.row0 = new_r0;
            updated.range.row1 = new_r1;
            updated.hidden = shift_runs(&filter.hidden, edit);
        }
        Axis::Col => {
            if !edit.covers_box(&box_ref) {
                return FilterShift {
                    filter: Some(updated),
                    reapply: false,
                };
            }
            let Some((new_c0, new_c1)) = edit.shift_span(box_ref.col0, box_ref.col1) else {
                return removed;
            };
            updated.range.col0 = new_c0;
            updated.range.col1 = new_c1;

            let mut kept_cols = Vec::with_capacity(filter.columns.len());
            for entry in &filter.columns {
                match edit
                    .map_index(entry.col)
                    .filter(|c| (new_c0..=new_c1).contains(c))
                {
                    Some(mapped_col) => kept_cols.push(FilterColumn {
                        col: mapped_col,
                        criteria: entry.criteria.clone(),
                    }),
                    None => reapply = true,
                }
            }
            updated.columns = kept_cols;
            updated.hidden_buttons = filter
                .hidden_buttons
                .iter()
                .filter_map(|&c| {
                    edit.map_index(c)
                        .filter(|col| (new_c0..=new_c1).contains(col))
                })
                .collect();
        }
    }
    FilterShift {
        filter: Some(updated),
        reapply,
    }
}

pub fn shift_table(table: &SheetTable, edit: &AxisEdit) -> Option<SheetTable> {
    if !edit.covers_box(&table.range) {
        return Some(table.clone());
    }
    let mut next = table.clone();
    match edit.axis {
        Axis::Row => {
            if table.header
                && edit.kind == EditKind::Delete
                && (edit.at..edit.at + edit.count).contains(&table.range.row0)
            {
                return None;
            }
            let (r0, r1) = edit.shift_span(table.range.row0, table.range.row1)?;
            next.range.row0 = r0;
            next.range.row1 = r1;
            next.filter_hidden = shift_runs(&table.filter_hidden, edit);
        }
        Axis::Col => {
            let (c0, c1) = edit.shift_span(table.range.col0, table.range.col1)?;
            let old_width = (table.range.col1 - table.range.col0 + 1) as usize;
            let mut cols = Vec::new();
            let mut calc_cols = Vec::new();
            for offset in 0..old_width {
                let abs_c = table.range.col0 + offset as u32;
                if edit.kind == EditKind::Delete && abs_c >= edit.at && abs_c < edit.at + edit.count
                {
                    continue;
                }
                if let Some(name) = table.columns.get(offset) {
                    cols.push(name.clone());
                }
                if let Some(cc) = table.calculated_columns.get(offset) {
                    calc_cols.push(cc.clone());
                }
            }
            if edit.kind == EditKind::Insert
                && edit.at > table.range.col0
                && edit.at <= table.range.col1
            {
                let insert_at = (edit.at - table.range.col0) as usize;
                let mut next_num = 1usize;
                for i in 0..edit.count {
                    let pos = (insert_at + i as usize).min(cols.len());
                    let col_name = loop {
                        let cand = format!("Column{next_num}");
                        next_num += 1;
                        if !cols.iter().any(|c| c.eq_ignore_ascii_case(&cand)) {
                            break cand;
                        }
                    };
                    cols.insert(pos, col_name);
                    if !calc_cols.is_empty() {
                        calc_cols.insert(pos.min(calc_cols.len()), None);
                    }
                }
            }
            next.range.col0 = c0;
            next.range.col1 = c1;
            next.columns = cols;
            next.calculated_columns = calc_cols;
        }
    }
    Some(next)
}

pub fn shift_tables(tables: &[SheetTable], edit: &AxisEdit) -> Vec<SheetTable> {
    tables.iter().filter_map(|t| shift_table(t, edit)).collect()
}

pub fn shift_names(
    defs: &[DefinedName],
    edited_sheet: &str,
    edit: &AxisEdit,
) -> (Vec<DefinedName>, bool) {
    let mut changed = false;
    let out = defs
        .iter()
        .map(|d| {
            let mut next = d.clone();
            let scope = d.scope.as_deref().unwrap_or(edited_sheet);
            if let Some(rewritten) =
                rewrite_formula_refs(&d.refers_to, scope, edited_sheet, edit, false)
            {
                next.refers_to = rewritten;
                changed = true;
            }
            next
        })
        .collect();
    (out, changed)
}

pub fn follow_sheet_change_names(
    defs: &[DefinedName],
    change: SheetChange<'_>,
) -> Option<Vec<DefinedName>> {
    let mut changed = false;
    let mut out = Vec::with_capacity(defs.len());
    for d in defs {
        let mut next = d.clone();
        match change {
            SheetChange::Rename { from, to } => {
                if next
                    .scope
                    .as_deref()
                    .is_some_and(|s| s.eq_ignore_ascii_case(from))
                {
                    next.scope = Some(to.to_string());
                    changed = true;
                }
            }
            SheetChange::Delete { name, .. } => {
                if next
                    .scope
                    .as_deref()
                    .is_some_and(|s| s.eq_ignore_ascii_case(name))
                {
                    changed = true;
                    continue;
                }
            }
            SheetChange::Move { .. } => {}
        }
        if let Some(rewritten) = rewrite_sheet_names(&next.refers_to, change) {
            next.refers_to = rewritten;
            changed = true;
        }
        out.push(next);
    }
    changed.then_some(out)
}

pub fn shift_link_targets<'a>(
    targets: impl IntoIterator<Item = &'a str>,
    own_sheet: &str,
    target_sheet: &str,
    edit: &AxisEdit,
) -> Vec<(String, String)> {
    let mut pairs = Vec::new();
    for raw in targets {
        let Some(rest) = raw.strip_prefix('#') else {
            continue;
        };
        if let Some(rewritten) = rewrite_formula_refs(rest, own_sheet, target_sheet, edit, false) {
            let new_target = format!("#{rewritten}");
            if new_target != raw {
                pairs.push((raw.to_string(), new_target));
            }
        }
    }
    pairs
}

pub fn follow_sheet_change_links<'a>(
    targets: impl IntoIterator<Item = &'a str>,
    change: SheetChange<'_>,
) -> Vec<(String, String)> {
    let mut pairs = Vec::new();
    for raw in targets {
        let Some(rest) = raw.strip_prefix('#') else {
            continue;
        };
        if let Some(rewritten) = rewrite_sheet_names(rest, change) {
            let new_target = format!("#{rewritten}");
            if new_target != raw {
                pairs.push((raw.to_string(), new_target));
            }
        }
    }
    pairs
}
