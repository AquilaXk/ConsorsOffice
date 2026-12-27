//! Multi-column row sorting and post-sort formula row rewriting backed by `xlsx6`.

use std::cmp::Ordering;

use xlsx6::formula::{parse_formula, stringify_formula_a1, Expr, SheetQual};
use xlsx6::grid::canonical_f64_order_bits;
use xlsx6::grid::{AnchorAddr, CellAddr, EXCEL_MAX_ROWS};

pub const MAX_SORT_KEYS: usize = 64;

/// One sort key: a column (0-based) and its direction.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SortKey {
    pub col: u32,
    pub ascending: bool,
}

impl SortKey {
    pub const fn asc(col: u32) -> Self {
        Self {
            col,
            ascending: true,
        }
    }

    pub const fn desc(col: u32) -> Self {
        Self {
            col,
            ascending: false,
        }
    }
}

#[derive(Debug, Clone)]
enum KeyVal {
    Empty,
    Number(f64),
    Text(String),
}

#[derive(Debug, Clone)]
pub struct SortColumn {
    ascending: bool,
    case_sensitive: bool,
    values: Vec<KeyVal>,
}

impl SortColumn {
    pub fn new(ascending: bool, case_sensitive: bool, capacity: usize) -> Self {
        Self {
            ascending,
            case_sensitive,
            values: Vec::with_capacity(capacity),
        }
    }

    pub fn push_empty(&mut self) {
        self.values.push(KeyVal::Empty);
    }

    pub fn push_number(&mut self, value: f64) {
        self.values.push(KeyVal::Number(value));
    }

    pub fn push_text(&mut self, text: &str) {
        if text.is_empty() {
            self.values.push(KeyVal::Empty);
        } else {
            self.values.push(KeyVal::Text(text.to_string()));
        }
    }

    fn cmp_rows(&self, a: usize, b: usize) -> Ordering {
        let va = self.values.get(a).unwrap_or(&KeyVal::Empty);
        let vb = self.values.get(b).unwrap_or(&KeyVal::Empty);
        // Blanks always sort last in both ascending and descending directions.
        match (va, vb) {
            (KeyVal::Empty, KeyVal::Empty) => return Ordering::Equal,
            (KeyVal::Empty, _) => return Ordering::Greater,
            (_, KeyVal::Empty) => return Ordering::Less,
            _ => {}
        }
        let ord = match (va, vb) {
            (KeyVal::Number(x), KeyVal::Number(y)) => {
                canonical_f64_order_bits(*x).cmp(&canonical_f64_order_bits(*y))
            }
            (KeyVal::Number(_), KeyVal::Text(_)) => Ordering::Less,
            (KeyVal::Text(_), KeyVal::Number(_)) => Ordering::Greater,
            (KeyVal::Text(x), KeyVal::Text(y)) => compare_text(x, y, self.case_sensitive),
            _ => Ordering::Equal,
        };
        if self.ascending {
            ord
        } else {
            ord.reverse()
        }
    }
}

fn compare_text(a: &str, b: &str, case_sensitive: bool) -> Ordering {
    let fold = a.to_lowercase().cmp(&b.to_lowercase());
    if !case_sensitive || fold != Ordering::Equal {
        return fold;
    }
    // Lowercase before uppercase on case-sensitive tie (spreadsheet sort order).
    for (ca, cb) in a.chars().zip(b.chars()) {
        if ca == cb {
            continue;
        }
        let a_low = ca.is_lowercase();
        let b_low = cb.is_lowercase();
        if a_low != b_low {
            return if a_low {
                Ordering::Less
            } else {
                Ordering::Greater
            };
        }
        return ca.cmp(&cb);
    }
    a.len().cmp(&b.len())
}

/// Computes the stable 0-based row permutation for multi-key sorting.
pub fn sort_order(columns: &[SortColumn]) -> Vec<u32> {
    let rows = columns.first().map_or(0, |c| c.values.len());
    let mut order: Vec<u32> = (0..rows as u32).collect();
    order.sort_by(|&a, &b| {
        for col in columns {
            let ord = col.cmp_rows(a as usize, b as usize);
            if ord != Ordering::Equal {
                return ord;
            }
        }
        a.cmp(&b)
    });
    order
}

/// Rewrites relative row references inside `range_first..=range_last` (0-based) for a formula whose
/// row moved from `from_row` to `to_row` (0-based), using `xlsx6::formula::parse_formula`.
pub fn sorted_formula(
    formula: &str,
    own_sheet: &str,
    range_first: u32,
    range_last: u32,
    from_row: u32,
    to_row: u32,
) -> String {
    let trimmed = formula.trim();
    if !trimmed.starts_with('=') || from_row == to_row {
        return formula.to_string();
    }
    let Ok(expr) = parse_formula(trimmed) else {
        return formula.to_string();
    };
    let delta = i64::from(to_row) - i64::from(from_row);
    let r1 = range_first + 1;
    let r2 = range_last + 1;
    let next = shift_expr_for_sort(&expr, own_sheet, r1, r2, delta);
    if next == expr {
        formula.to_string()
    } else {
        stringify_formula_a1(&next)
    }
}

fn qual_is_own(qual: &SheetQual, own_sheet: &str) -> bool {
    match qual {
        SheetQual::Local => true,
        SheetQual::Named(s) => s.eq_ignore_ascii_case(own_sheet),
    }
}

fn shift_anchor_row(a: AnchorAddr, r1: u32, r2: u32, delta: i64) -> Option<AnchorAddr> {
    if a.lock_row || a.addr.row < r1 || a.addr.row > r2 {
        return Some(a);
    }
    let next = i64::from(a.addr.row) + delta;
    if next < 1 || next > i64::from(EXCEL_MAX_ROWS) {
        return None;
    }
    Some(AnchorAddr {
        addr: CellAddr {
            row: next as u32,
            col: a.addr.col,
        },
        lock_row: a.lock_row,
        lock_col: a.lock_col,
    })
}

fn shift_expr_for_sort(expr: &Expr, own_sheet: &str, r1: u32, r2: u32, delta: i64) -> Expr {
    match expr {
        Expr::Cell(q, a) if qual_is_own(q, own_sheet) => {
            match shift_anchor_row(*a, r1, r2, delta) {
                Some(na) => Expr::Cell(q.clone(), na),
                None => Expr::ErrorLit(xlsx6::grid::CalcError::Ref),
            }
        }
        Expr::Range(q, a1, a2) if qual_is_own(q, own_sheet) => {
            match (
                shift_anchor_row(*a1, r1, r2, delta),
                shift_anchor_row(*a2, r1, r2, delta),
            ) {
                (Some(na1), Some(na2)) => Expr::Range(q.clone(), na1, na2),
                _ => Expr::ErrorLit(xlsx6::grid::CalcError::Ref),
            }
        }
        Expr::SpillRef(q, a) if qual_is_own(q, own_sheet) => {
            match shift_anchor_row(*a, r1, r2, delta) {
                Some(na) => Expr::SpillRef(q.clone(), na),
                None => Expr::ErrorLit(xlsx6::grid::CalcError::Ref),
            }
        }
        Expr::UnaryPlus(x) => {
            Expr::UnaryPlus(Box::new(shift_expr_for_sort(x, own_sheet, r1, r2, delta)))
        }
        Expr::UnaryNeg(x) => {
            Expr::UnaryNeg(Box::new(shift_expr_for_sort(x, own_sheet, r1, r2, delta)))
        }
        Expr::Percent(x) => {
            Expr::Percent(Box::new(shift_expr_for_sort(x, own_sheet, r1, r2, delta)))
        }
        Expr::Paren(x) => Expr::Paren(Box::new(shift_expr_for_sort(x, own_sheet, r1, r2, delta))),
        Expr::ImplicitIntersect(x) => {
            Expr::ImplicitIntersect(Box::new(shift_expr_for_sort(x, own_sheet, r1, r2, delta)))
        }
        Expr::Binary(op, l, r) => Expr::Binary(
            op.clone(),
            Box::new(shift_expr_for_sort(l, own_sheet, r1, r2, delta)),
            Box::new(shift_expr_for_sort(r, own_sheet, r1, r2, delta)),
        ),
        Expr::Call(name, args) => Expr::Call(
            name.clone(),
            args.iter()
                .map(|a| shift_expr_for_sort(a, own_sheet, r1, r2, delta))
                .collect(),
        ),
        Expr::Invoke(callee, args) => Expr::Invoke(
            Box::new(shift_expr_for_sort(callee, own_sheet, r1, r2, delta)),
            args.iter()
                .map(|a| shift_expr_for_sort(a, own_sheet, r1, r2, delta))
                .collect(),
        ),
        Expr::ArrayLit(rows) => Expr::ArrayLit(
            rows.iter()
                .map(|row| {
                    row.iter()
                        .map(|e| shift_expr_for_sort(e, own_sheet, r1, r2, delta))
                        .collect()
                })
                .collect(),
        ),
        Expr::RefUnion(items) => Expr::RefUnion(
            items
                .iter()
                .map(|e| shift_expr_for_sort(e, own_sheet, r1, r2, delta))
                .collect(),
        ),
        Expr::RefIntersect(l, r) => Expr::RefIntersect(
            Box::new(shift_expr_for_sort(l, own_sheet, r1, r2, delta)),
            Box::new(shift_expr_for_sort(r, own_sheet, r1, r2, delta)),
        ),
        Expr::DynamicRange(l, r) => Expr::DynamicRange(
            Box::new(shift_expr_for_sort(l, own_sheet, r1, r2, delta)),
            Box::new(shift_expr_for_sort(r, own_sheet, r1, r2, delta)),
        ),
        other => other.clone(),
    }
}
