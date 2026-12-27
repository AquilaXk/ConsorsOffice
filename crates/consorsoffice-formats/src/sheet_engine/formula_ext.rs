//! ConsorsOffice formula extension rewriter bridging `xlsx6` AST evaluation with ConsorsOffice
//! workbook metadata (`GETPIVOTDATA`, `PHONETIC`, `CELL`, `INFO`, and live dynamic-array `#`
//! spill-range resolution).

use std::collections::{HashMap, HashSet};

use xlsx6::edit::WorkbookEngine as Xlsx6Workbook;
use xlsx6::formula::{
    evaluate_cell_in_workbook, parse_formula, Expr as Xlsx6Expr, QueryPlanContext, SheetQual,
};
use xlsx6::grid::{CalcError, CellAddr, CellRect, CellValue, SheetId};

use crate::{fold_name, HAlign};

use super::names_pivots::{pivot_error_of, PivotTableDef};
use super::types::{
    in_manual_calc, EvaluatedCellValue, FormulaError, PackedCellCoordinate, PivotAggregation,
    SheetCellMeta,
};
use super::WorkbookEngine;

const MAX_PIVOT_PAIRS: usize = 126;

pub(crate) type SpillRectMap = HashMap<(SheetId, CellAddr), Result<CellRect, CalcError>>;

#[inline]
const fn host_system_token() -> &'static str {
    if cfg!(target_os = "macos") {
        "mac"
    } else if cfg!(windows) {
        "pcdos"
    } else {
        "unix"
    }
}

fn strip_xlfn_prefix(name: &str) -> &str {
    if name.len() > 6 && name[..6].eq_ignore_ascii_case("_XLFN.") {
        &name[6..]
    } else {
        name
    }
}

fn unavailable_function_error(name: &str) -> Option<(usize, usize, bool, CalcError)> {
    let bare = strip_xlfn_prefix(name);
    if bare.eq_ignore_ascii_case("IMAGE") {
        Some((1, 5, false, CalcError::Blocked))
    } else if bare.eq_ignore_ascii_case("CALL") {
        Some((1, usize::MAX, false, CalcError::Blocked))
    } else if bare.eq_ignore_ascii_case("REGISTER.ID") {
        Some((2, 3, true, CalcError::Blocked))
    } else if bare.eq_ignore_ascii_case("STOCKHISTORY") {
        Some((2, 11, true, CalcError::Connect))
    } else {
        None
    }
}

/// Returns `true` when `expr` contains any ConsorsOffice extension (`SpillRef`, `GETPIVOTDATA`,
/// `PHONETIC`, `CELL`, `INFO`, or offline-unavailable policy functions) that requires AST
/// rewriting before `xlsx6` evaluation.
pub(crate) fn expr_needs_ext_rewrite(expr: &Xlsx6Expr) -> bool {
    match expr {
        Xlsx6Expr::SpillRef(_, _) => true,
        Xlsx6Expr::Call(name, args) => {
            if name.eq_ignore_ascii_case("PHONETIC")
                || name.eq_ignore_ascii_case("GETPIVOTDATA")
                || name.eq_ignore_ascii_case("CELL")
                || name.eq_ignore_ascii_case("INFO")
                || unavailable_function_error(name).is_some()
            {
                return true;
            }
            args.iter().any(expr_needs_ext_rewrite)
        }
        Xlsx6Expr::Invoke(f, args) => {
            expr_needs_ext_rewrite(f) || args.iter().any(expr_needs_ext_rewrite)
        }
        Xlsx6Expr::Binary(_, a, b)
        | Xlsx6Expr::RefIntersect(a, b)
        | Xlsx6Expr::DynamicRange(a, b) => expr_needs_ext_rewrite(a) || expr_needs_ext_rewrite(b),
        Xlsx6Expr::Paren(a)
        | Xlsx6Expr::ImplicitIntersect(a)
        | Xlsx6Expr::UnaryNeg(a)
        | Xlsx6Expr::UnaryPlus(a)
        | Xlsx6Expr::Percent(a) => expr_needs_ext_rewrite(a),
        Xlsx6Expr::ArrayLit(rows) => rows.iter().any(|r| r.iter().any(expr_needs_ext_rewrite)),
        Xlsx6Expr::RefUnion(items) => items.iter().any(expr_needs_ext_rewrite),
        _ => false,
    }
}

/// Returns `true` when `expr` calls `INDIRECT`, `OFFSET`, or `GETPIVOTDATA` so it is scheduled
/// after static formulas and dynamic-array spills.
pub(crate) fn expr_has_dynamic_or_pivot_call(expr: &Xlsx6Expr) -> bool {
    match expr {
        Xlsx6Expr::Call(name, args) => {
            if name.eq_ignore_ascii_case("INDIRECT")
                || name.eq_ignore_ascii_case("OFFSET")
                || name.eq_ignore_ascii_case("GETPIVOTDATA")
            {
                return true;
            }
            args.iter().any(expr_has_dynamic_or_pivot_call)
        }
        Xlsx6Expr::Invoke(f, args) => {
            expr_has_dynamic_or_pivot_call(f) || args.iter().any(expr_has_dynamic_or_pivot_call)
        }
        Xlsx6Expr::Binary(_, a, b)
        | Xlsx6Expr::RefIntersect(a, b)
        | Xlsx6Expr::DynamicRange(a, b) => {
            expr_has_dynamic_or_pivot_call(a) || expr_has_dynamic_or_pivot_call(b)
        }
        Xlsx6Expr::Paren(a)
        | Xlsx6Expr::ImplicitIntersect(a)
        | Xlsx6Expr::UnaryNeg(a)
        | Xlsx6Expr::UnaryPlus(a)
        | Xlsx6Expr::Percent(a) => expr_has_dynamic_or_pivot_call(a),
        Xlsx6Expr::ArrayLit(rows) => rows
            .iter()
            .any(|r| r.iter().any(expr_has_dynamic_or_pivot_call)),
        Xlsx6Expr::RefUnion(items) => items.iter().any(expr_has_dynamic_or_pivot_call),
        _ => false,
    }
}

/// Rewrites ConsorsOffice-specific calls (`GETPIVOTDATA`, `PHONETIC`, `CELL`, `INFO`) and live
/// `SpillRef` (`A1#`) nodes inside `expr` before passing it to `xlsx6::formula::evaluate_cell_in_workbook`.
pub(crate) fn rewrite_ext_expr(
    wb: &WorkbookEngine,
    eng: &Xlsx6Workbook,
    spill_rects: &SpillRectMap,
    caller_sid: SheetId,
    caller_addr: CellAddr,
    expr: &Xlsx6Expr,
    plan: &mut QueryPlanContext,
) -> Xlsx6Expr {
    match expr {
        Xlsx6Expr::SpillRef(qual, cref) => {
            let Some(target_sid) = resolve_sheet_qual(wb, caller_sid, qual) else {
                return Xlsx6Expr::ErrorLit(CalcError::Ref);
            };
            match spill_rects.get(&(target_sid, cref.addr)) {
                Some(Ok(rect)) => Xlsx6Expr::Range(
                    qual.clone(),
                    xlsx6::grid::AnchorAddr {
                        addr: CellAddr {
                            row: rect.min_row,
                            col: rect.min_col,
                        },
                        lock_row: true,
                        lock_col: true,
                    },
                    xlsx6::grid::AnchorAddr {
                        addr: CellAddr {
                            row: rect.max_row,
                            col: rect.max_col,
                        },
                        lock_row: true,
                        lock_col: true,
                    },
                ),
                Some(Err(e)) => Xlsx6Expr::ErrorLit(*e),
                None => Xlsx6Expr::Cell(qual.clone(), *cref),
            }
        }
        Xlsx6Expr::ImplicitIntersect(inner) => {
            let rewritten =
                rewrite_ext_expr(wb, eng, spill_rects, caller_sid, caller_addr, inner, plan);
            if let Xlsx6Expr::ArrayLit(rows) = rewritten {
                return rows
                    .into_iter()
                    .next()
                    .and_then(|r| r.into_iter().next())
                    .unwrap_or(Xlsx6Expr::ErrorLit(CalcError::Value));
            }
            Xlsx6Expr::ImplicitIntersect(Box::new(rewritten))
        }
        Xlsx6Expr::Call(name, args) if name.eq_ignore_ascii_case("PHONETIC") => {
            eval_phonetic_expr(wb, eng, spill_rects, caller_sid, args)
        }
        Xlsx6Expr::Call(name, args) if name.eq_ignore_ascii_case("GETPIVOTDATA") => {
            eval_getpivotdata_expr(wb, eng, spill_rects, caller_sid, caller_addr, args, plan)
        }
        Xlsx6Expr::Call(name, args) if name.eq_ignore_ascii_case("CELL") => {
            eval_cell_expr(wb, eng, spill_rects, caller_sid, caller_addr, args, plan)
        }
        Xlsx6Expr::Call(name, args) if name.eq_ignore_ascii_case("INFO") => {
            eval_info_expr(wb, eng, spill_rects, caller_sid, caller_addr, args, plan)
        }
        Xlsx6Expr::Call(name, args) if unavailable_function_error(name).is_some() => {
            let (min_args, max_args, require_second, err) =
                unavailable_function_error(name).unwrap();
            let req = |idx: usize| {
                args.get(idx)
                    .is_some_and(|a| !matches!(a, Xlsx6Expr::Omitted))
            };
            let arity_ok = args.len() >= min_args
                && args.len() <= max_args
                && req(0)
                && (!require_second || req(1));
            if !arity_ok {
                return Xlsx6Expr::ErrorLit(CalcError::Value);
            }
            for arg in args.iter().filter(|a| !matches!(a, Xlsx6Expr::Omitted)) {
                let rw = rewrite_ext_expr(wb, eng, spill_rects, caller_sid, caller_addr, arg, plan);
                if let CellValue::Error(e) =
                    evaluate_cell_in_workbook(&rw, caller_sid, caller_addr, eng, plan).into_scalar()
                {
                    return Xlsx6Expr::ErrorLit(e);
                }
            }
            Xlsx6Expr::ErrorLit(err)
        }
        Xlsx6Expr::Call(name, args) => Xlsx6Expr::Call(
            name.clone(),
            args.iter()
                .map(|a| rewrite_ext_expr(wb, eng, spill_rects, caller_sid, caller_addr, a, plan))
                .collect(),
        ),
        Xlsx6Expr::Invoke(f, args) => Xlsx6Expr::Invoke(
            Box::new(rewrite_ext_expr(
                wb,
                eng,
                spill_rects,
                caller_sid,
                caller_addr,
                f,
                plan,
            )),
            args.iter()
                .map(|a| rewrite_ext_expr(wb, eng, spill_rects, caller_sid, caller_addr, a, plan))
                .collect(),
        ),
        Xlsx6Expr::Binary(op, l, r) => Xlsx6Expr::Binary(
            op.clone(),
            Box::new(rewrite_ext_expr(
                wb,
                eng,
                spill_rects,
                caller_sid,
                caller_addr,
                l,
                plan,
            )),
            Box::new(rewrite_ext_expr(
                wb,
                eng,
                spill_rects,
                caller_sid,
                caller_addr,
                r,
                plan,
            )),
        ),
        Xlsx6Expr::Paren(a) => Xlsx6Expr::Paren(Box::new(rewrite_ext_expr(
            wb,
            eng,
            spill_rects,
            caller_sid,
            caller_addr,
            a,
            plan,
        ))),
        Xlsx6Expr::UnaryNeg(a) => Xlsx6Expr::UnaryNeg(Box::new(rewrite_ext_expr(
            wb,
            eng,
            spill_rects,
            caller_sid,
            caller_addr,
            a,
            plan,
        ))),
        Xlsx6Expr::UnaryPlus(a) => Xlsx6Expr::UnaryPlus(Box::new(rewrite_ext_expr(
            wb,
            eng,
            spill_rects,
            caller_sid,
            caller_addr,
            a,
            plan,
        ))),
        Xlsx6Expr::Percent(a) => Xlsx6Expr::Percent(Box::new(rewrite_ext_expr(
            wb,
            eng,
            spill_rects,
            caller_sid,
            caller_addr,
            a,
            plan,
        ))),
        Xlsx6Expr::ArrayLit(rows) => Xlsx6Expr::ArrayLit(
            rows.iter()
                .map(|r| {
                    r.iter()
                        .map(|e| {
                            rewrite_ext_expr(wb, eng, spill_rects, caller_sid, caller_addr, e, plan)
                        })
                        .collect()
                })
                .collect(),
        ),
        other => other.clone(),
    }
}

fn resolve_sheet_qual(
    wb: &WorkbookEngine,
    caller_sid: SheetId,
    qual: &SheetQual,
) -> Option<SheetId> {
    match qual {
        SheetQual::Local => Some(caller_sid),
        SheetQual::Named(name) => {
            let unq = xlsx6::formula::unquote_sheet_name(name);
            wb.sheet_index(&unq).map(|i| SheetId(i as u16))
        }
    }
}

fn resolve_ref_rect(
    wb: &WorkbookEngine,
    spill_rects: &SpillRectMap,
    caller_sid: SheetId,
    arg: &Xlsx6Expr,
    depth: usize,
) -> Result<(SheetId, CellRect, bool), CalcError> {
    if depth > 8 {
        return Err(CalcError::Ref);
    }
    match arg {
        Xlsx6Expr::Paren(inner) | Xlsx6Expr::ImplicitIntersect(inner) => {
            resolve_ref_rect(wb, spill_rects, caller_sid, inner, depth + 1)
        }
        Xlsx6Expr::Cell(q, r) => {
            let sid = resolve_sheet_qual(wb, caller_sid, q).ok_or(CalcError::Ref)?;
            let explicit_sheet = !matches!(q, SheetQual::Local);
            Ok((
                sid,
                CellRect {
                    min_row: r.addr.row,
                    max_row: r.addr.row,
                    min_col: r.addr.col,
                    max_col: r.addr.col,
                },
                explicit_sheet,
            ))
        }
        Xlsx6Expr::Range(q, a, b) => {
            let sid = resolve_sheet_qual(wb, caller_sid, q).ok_or(CalcError::Ref)?;
            let explicit_sheet = !matches!(q, SheetQual::Local);
            Ok((
                sid,
                CellRect {
                    min_row: a.addr.row.min(b.addr.row),
                    max_row: a.addr.row.max(b.addr.row),
                    min_col: a.addr.col.min(b.addr.col),
                    max_col: a.addr.col.max(b.addr.col),
                },
                explicit_sheet,
            ))
        }
        Xlsx6Expr::SpillRef(q, r) => {
            let sid = resolve_sheet_qual(wb, caller_sid, q).ok_or(CalcError::Ref)?;
            let explicit_sheet = !matches!(q, SheetQual::Local);
            match spill_rects.get(&(sid, r.addr)) {
                Some(Ok(rect)) => Ok((sid, *rect, explicit_sheet)),
                Some(Err(e)) => Err(*e),
                None => Ok((
                    sid,
                    CellRect {
                        min_row: r.addr.row,
                        max_row: r.addr.row,
                        min_col: r.addr.col,
                        max_col: r.addr.col,
                    },
                    explicit_sheet,
                )),
            }
        }
        Xlsx6Expr::NamedRef(name) => {
            let caller_sheet = wb.sheet_name_at(caller_sid.0 as usize).unwrap_or("");
            let folded = fold_name(name);
            let def = wb
                .names()
                .iter()
                .find(|d| {
                    fold_name(&d.name) == folded
                        && d.scope.as_deref().is_some_and(|s| {
                            WorkbookEngine::is_same_sheet_identity(s, caller_sheet)
                        })
                })
                .or_else(|| {
                    wb.names()
                        .iter()
                        .find(|d| fold_name(&d.name) == folded && d.scope.is_none())
                })
                .ok_or(CalcError::Ref)?;
            let raw = def.refers_to.trim();
            let f = if raw.starts_with('=') {
                raw.to_string()
            } else {
                format!("={raw}")
            };
            let parsed = parse_formula(&f).map_err(|_| CalcError::Ref)?;
            resolve_ref_rect(wb, spill_rects, caller_sid, &parsed, depth + 1)
        }
        _ => Err(CalcError::Value),
    }
}

fn eval_scalar_arg(
    wb: &WorkbookEngine,
    eng: &Xlsx6Workbook,
    spill_rects: &SpillRectMap,
    caller_sid: SheetId,
    caller_addr: CellAddr,
    arg: &Xlsx6Expr,
    plan: &mut QueryPlanContext,
) -> CellValue {
    let rewritten = rewrite_ext_expr(wb, eng, spill_rects, caller_sid, caller_addr, arg, plan);
    evaluate_cell_in_workbook(&rewritten, caller_sid, caller_addr, eng, plan).into_scalar()
}

fn eval_phonetic_expr(
    wb: &WorkbookEngine,
    eng: &Xlsx6Workbook,
    spill_rects: &SpillRectMap,
    caller_sid: SheetId,
    args: &[Xlsx6Expr],
) -> Xlsx6Expr {
    if args.len() != 1 {
        return Xlsx6Expr::ErrorLit(CalcError::Value);
    }
    let (sid, rect, _) = match resolve_ref_rect(wb, spill_rects, caller_sid, &args[0], 0) {
        Ok(r) => r,
        Err(e) => return Xlsx6Expr::ErrorLit(e),
    };
    let Some(sh) = wb.sheets.get(sid.0 as usize) else {
        return Xlsx6Expr::ErrorLit(CalcError::Ref);
    };
    let rows = rect.max_row.saturating_sub(rect.min_row).saturating_add(1);
    let cols = u32::from(rect.max_col.saturating_sub(rect.min_col)).saturating_add(1);
    if u64::from(rows) * u64::from(cols) > 100_000 {
        return Xlsx6Expr::ErrorLit(CalcError::Num);
    }
    let mut out = String::new();
    for r in rect.min_row..=rect.max_row {
        for c in rect.min_col..=rect.max_col {
            let Ok(coord) = PackedCellCoordinate::new(r - 1, u32::from(c - 1)) else {
                continue;
            };
            if let Some(ph) = sh.phonetics.get(&coord) {
                out.push_str(ph);
            } else {
                let v = eng.get_value(sid, CellAddr { row: r, col: c });
                if let CellValue::Text(s) = v {
                    out.push_str(&s);
                }
            }
        }
    }
    Xlsx6Expr::Text(out)
}

fn pivot_normalize_key(val: &EvaluatedCellValue) -> (String, String) {
    let disp = match val {
        EvaluatedCellValue::Empty => String::new(),
        EvaluatedCellValue::Number(n) => super::format_general_number(*n),
        EvaluatedCellValue::Text(s) => s.clone(),
        EvaluatedCellValue::Boolean(b) => if *b { "TRUE" } else { "FALSE" }.to_string(),
        EvaluatedCellValue::Error(e) => e.code().to_string(),
    };
    let canon = disp.trim().to_lowercase();
    (disp, canon)
}

#[derive(Default)]
struct GpdAccum {
    sum: f64,
    count: usize,
    min: f64,
    max: f64,
    err: Option<FormulaError>,
}

impl GpdAccum {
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

    fn finish(&self, agg: PivotAggregation) -> Result<f64, CalcError> {
        if let Some(e) = self.err {
            return Err(e.to_calc_error());
        }
        let val = match agg {
            PivotAggregation::Sum => self.sum,
            PivotAggregation::Count => self.count as f64,
            PivotAggregation::Average => {
                if self.count == 0 {
                    return Err(CalcError::DivZero);
                }
                self.sum / self.count as f64
            }
            PivotAggregation::Min => {
                if self.count == 0 {
                    0.0
                } else {
                    self.min
                }
            }
            PivotAggregation::Max => {
                if self.count == 0 {
                    0.0
                } else {
                    self.max
                }
            }
        };
        if let Some(e) = pivot_error_of(val) {
            return Err(e.to_calc_error());
        }
        Ok(val)
    }
}

fn find_pivot_at<'a>(
    wb: &'a WorkbookEngine,
    sheet_name: &str,
    coord: PackedCellCoordinate,
) -> Option<&'a PivotTableDef> {
    wb.pivot_tables.iter().find_map(|(sn, p)| {
        if !WorkbookEngine::is_same_sheet_identity(sn, sheet_name) {
            return None;
        }
        let r0 = p.location.start.row().min(p.location.end.row());
        let r1 = p.location.start.row().max(p.location.end.row());
        let c0 = p.location.start.col().min(p.location.end.col());
        let c1 = p.location.start.col().max(p.location.end.col());
        (coord.row() >= r0 && coord.row() <= r1 && coord.col() >= c0 && coord.col() <= c1)
            .then_some(p)
    })
}

fn eval_getpivotdata_expr(
    wb: &WorkbookEngine,
    eng: &Xlsx6Workbook,
    spill_rects: &SpillRectMap,
    caller_sid: SheetId,
    caller_addr: CellAddr,
    args: &[Xlsx6Expr],
    plan: &mut QueryPlanContext,
) -> Xlsx6Expr {
    if args.len() < 2 || !args.len().is_multiple_of(2) || args.len() - 2 > 2 * MAX_PIVOT_PAIRS {
        return Xlsx6Expr::ErrorLit(CalcError::Value);
    }
    let data_field = match eval_scalar_arg(
        wb,
        eng,
        spill_rects,
        caller_sid,
        caller_addr,
        &args[0],
        plan,
    ) {
        CellValue::Error(e) => return Xlsx6Expr::ErrorLit(e),
        other => EvaluatedCellValue::from_xlsx6(other).to_display_string(),
    };
    let (pivot_sid, pivot_rect, _) =
        match resolve_ref_rect(wb, spill_rects, caller_sid, &args[1], 0) {
            Ok(r) => r,
            Err(e) => return Xlsx6Expr::ErrorLit(e),
        };
    let Some(pivot_sheet) = wb.sheet_name_at(pivot_sid.0 as usize) else {
        return Xlsx6Expr::ErrorLit(CalcError::Ref);
    };
    let Ok(pivot_coord) = PackedCellCoordinate::new(
        pivot_rect.min_row.saturating_sub(1),
        u32::from(pivot_rect.min_col.saturating_sub(1)),
    ) else {
        return Xlsx6Expr::ErrorLit(CalcError::Ref);
    };
    let Some(table) = find_pivot_at(wb, pivot_sheet, pivot_coord) else {
        return Xlsx6Expr::ErrorLit(CalcError::Ref);
    };
    let src_sheet_name = if table.source_sheet.is_empty() {
        pivot_sheet
    } else {
        table.source_sheet.as_str()
    };
    let Some(src_sid) = wb.sheet_index(src_sheet_name).map(|i| SheetId(i as u16)) else {
        return Xlsx6Expr::ErrorLit(CalcError::Ref);
    };
    let min_r = table.source.start.row().min(table.source.end.row());
    let max_r = table.source.start.row().max(table.source.end.row());
    let min_c = table.source.start.col().min(table.source.end.col());
    let max_c = table.source.start.col().max(table.source.end.col());
    let src_rows = (max_r - min_r + 1) as usize;
    let src_cols = (max_c - min_c + 1) as usize;
    if src_rows.saturating_mul(src_cols) > super::names_pivots::MAX_PIVOT_CELLS {
        return Xlsx6Expr::ErrorLit(CalcError::Ref);
    }

    let read_src = |r_off: usize, c_off: usize| -> EvaluatedCellValue {
        let addr = CellAddr {
            row: min_r + r_off as u32 + 1,
            col: (min_c + c_off as u32 + 1) as u16,
        };
        EvaluatedCellValue::from_xlsx6(eng.get_value(src_sid, addr))
    };

    let header_name = |c_off: usize| pivot_normalize_key(&read_src(0, c_off)).0.to_lowercase();
    let named_col = |text: &str| -> Option<usize> {
        let wanted = text.trim().to_lowercase();
        table
            .has_header
            .then(|| (0..src_cols).find(|&c| header_name(c) == wanted))?
    };

    let wanted = data_field.trim().to_lowercase();
    let Some(val_def) = table
        .values
        .iter()
        .find(|v| v.caption.trim().to_lowercase() == wanted)
        .or_else(|| {
            table.has_header.then(|| {
                table
                    .values
                    .iter()
                    .find(|v| v.column < src_cols && header_name(v.column) == wanted)
            })?
        })
    else {
        return Xlsx6Expr::ErrorLit(CalcError::Ref);
    };
    if val_def.column >= src_cols {
        return Xlsx6Expr::ErrorLit(CalcError::Ref);
    }

    let mut picks: Vec<(usize, String)> = Vec::new();
    for pair in args[2..].chunks(2) {
        let field = match eval_scalar_arg(
            wb,
            eng,
            spill_rects,
            caller_sid,
            caller_addr,
            &pair[0],
            plan,
        ) {
            CellValue::Error(e) => return Xlsx6Expr::ErrorLit(e),
            other => EvaluatedCellValue::from_xlsx6(other).to_display_string(),
        };
        let Some(col) = named_col(&field) else {
            return Xlsx6Expr::ErrorLit(CalcError::Ref);
        };
        if !table.row_fields.contains(&col) && !table.col_fields.contains(&col) {
            return Xlsx6Expr::ErrorLit(CalcError::Ref);
        }
        let item_val = match eval_scalar_arg(
            wb,
            eng,
            spill_rects,
            caller_sid,
            caller_addr,
            &pair[1],
            plan,
        ) {
            CellValue::Error(e) => return Xlsx6Expr::ErrorLit(e),
            other => EvaluatedCellValue::from_xlsx6(other),
        };
        let key = if matches!(item_val, EvaluatedCellValue::Empty)
            || matches!(&item_val, EvaluatedCellValue::Text(s) if s.is_empty())
        {
            String::new()
        } else {
            pivot_normalize_key(&item_val).1
        };
        picks.push((col, key));
    }

    if table.filters.iter().any(|f| f.col_offset >= src_cols) {
        return Xlsx6Expr::ErrorLit(CalcError::Ref);
    }
    let filter_sets: Vec<(usize, HashSet<String>, bool)> = table
        .filters
        .iter()
        .map(|f| {
            let set = f
                .allowed_values
                .iter()
                .map(|v| v.trim().to_lowercase())
                .collect();
            (f.col_offset, set, f.allow_blank)
        })
        .collect();

    let mut accum = GpdAccum::default();
    let mut matched = false;
    for r in usize::from(table.has_header)..src_rows {
        let filter_ok = filter_sets.iter().all(|(col, allowed, allow_blank)| {
            let v = read_src(r, *col);
            let is_blank = matches!(v, EvaluatedCellValue::Empty)
                || matches!(&v, EvaluatedCellValue::Text(s) if s.is_empty());
            if is_blank {
                *allow_blank
            } else {
                allowed.contains(&pivot_normalize_key(&v).1)
            }
        });
        if !filter_ok {
            continue;
        }
        let picked = picks.iter().all(|(col, key)| {
            let v = read_src(r, *col);
            let is_blank = matches!(v, EvaluatedCellValue::Empty)
                || matches!(&v, EvaluatedCellValue::Text(s) if s.is_empty());
            if is_blank {
                key.is_empty()
            } else {
                pivot_normalize_key(&v).1 == *key
            }
        });
        if !picked {
            continue;
        }
        matched = true;
        accum.push(&read_src(r, val_def.column), val_def.aggregation);
    }
    if !matched {
        return Xlsx6Expr::ErrorLit(CalcError::Ref);
    }
    match accum.finish(val_def.aggregation) {
        Ok(n) => Xlsx6Expr::Number(n),
        Err(e) => Xlsx6Expr::ErrorLit(e),
    }
}

fn eval_cell_expr(
    wb: &WorkbookEngine,
    eng: &Xlsx6Workbook,
    spill_rects: &SpillRectMap,
    caller_sid: SheetId,
    caller_addr: CellAddr,
    args: &[Xlsx6Expr],
    plan: &mut QueryPlanContext,
) -> Xlsx6Expr {
    if args.is_empty() || args.len() > 2 {
        return Xlsx6Expr::ErrorLit(CalcError::Value);
    }
    let info = match eval_scalar_arg(
        wb,
        eng,
        spill_rects,
        caller_sid,
        caller_addr,
        &args[0],
        plan,
    ) {
        CellValue::Error(e) => return Xlsx6Expr::ErrorLit(e),
        other => EvaluatedCellValue::from_xlsx6(other)
            .to_display_string()
            .trim()
            .to_ascii_lowercase(),
    };
    let (target_sid, target_addr, explicit_sheet) = if let Some(ref_arg) = args.get(1) {
        match resolve_ref_rect(wb, spill_rects, caller_sid, ref_arg, 0) {
            Ok((sid, rect, exp)) => (
                sid,
                CellAddr {
                    row: rect.min_row,
                    col: rect.min_col,
                },
                exp,
            ),
            Err(e) => return Xlsx6Expr::ErrorLit(e),
        }
    } else {
        (caller_sid, caller_addr, false)
    };
    let Some(target_sh) = wb.sheets.get(target_sid.0 as usize) else {
        return Xlsx6Expr::ErrorLit(CalcError::Ref);
    };
    let Ok(coord) = PackedCellCoordinate::from_xlsx6_addr(target_addr) else {
        return Xlsx6Expr::ErrorLit(CalcError::Ref);
    };

    match info.as_str() {
        "contents" => match eng.get_value(target_sid, target_addr) {
            CellValue::Blank => Xlsx6Expr::Number(0.0),
            CellValue::Number(n) => Xlsx6Expr::Number(n),
            CellValue::Text(s) => Xlsx6Expr::Text(s),
            CellValue::Bool(b) => Xlsx6Expr::Bool(b),
            CellValue::Error(e) => Xlsx6Expr::ErrorLit(e),
        },
        "type" => {
            let tag = match eng.get_value(target_sid, target_addr) {
                CellValue::Blank => "b",
                CellValue::Text(_) => "l",
                CellValue::Number(_) | CellValue::Bool(_) | CellValue::Error(_) => "v",
            };
            Xlsx6Expr::Text(tag.to_string())
        }
        "prefix" => {
            let align = target_sh
                .cell_meta()
                .map_or(HAlign::General, |m| m.h_align(coord));
            let val = eng.get_value(target_sid, target_addr);
            let prefix = if matches!(val, CellValue::Text(_)) {
                match align {
                    HAlign::Center => "^",
                    HAlign::Right => "\"",
                    HAlign::General | HAlign::Left => "'",
                }
            } else {
                ""
            };
            Xlsx6Expr::Text(prefix.to_string())
        }
        "width" => {
            let (width, is_default) = target_sh.cell_meta().map_or_else(
                || SheetCellMeta::default().col_width_info(coord.col()),
                |m| m.col_width_info(coord.col()),
            );
            Xlsx6Expr::ArrayLit(vec![vec![
                Xlsx6Expr::Number(f64::from(width)),
                Xlsx6Expr::Bool(is_default),
            ]])
        }
        "address" => {
            let same_sheet = !explicit_sheet || target_sid == caller_sid;
            let formatted = if same_sheet {
                format!(
                    "${}${}",
                    PackedCellCoordinate::format_col_label(coord.col()),
                    coord.row() + 1
                )
            } else {
                wb.meta().qualified_address(&target_sh.name, coord)
            };
            Xlsx6Expr::Text(formatted)
        }
        "row" => Xlsx6Expr::Number(f64::from(coord.row() + 1)),
        "col" => Xlsx6Expr::Number(f64::from(coord.col() + 1)),
        "filename" => Xlsx6Expr::Text(wb.meta().filename_for_sheet(&target_sh.name)),
        "format" | "color" | "parentheses" => {
            let code = target_sh.cell_meta().and_then(|m| m.format_code_at(coord));
            let (fmt, color, parens) = cell_format_descriptors(code);
            match info.as_str() {
                "format" => Xlsx6Expr::Text(fmt),
                "color" => Xlsx6Expr::Number(if color { 1.0 } else { 0.0 }),
                _ => Xlsx6Expr::Number(if parens { 1.0 } else { 0.0 }),
            }
        }
        "protect" => {
            let locked = target_sh.cell_meta().is_none_or(|m| m.is_locked(coord));
            Xlsx6Expr::Number(if locked { 1.0 } else { 0.0 })
        }
        _ => Xlsx6Expr::ErrorLit(CalcError::Value),
    }
}

fn eval_info_expr(
    wb: &WorkbookEngine,
    eng: &Xlsx6Workbook,
    spill_rects: &SpillRectMap,
    caller_sid: SheetId,
    caller_addr: CellAddr,
    args: &[Xlsx6Expr],
    plan: &mut QueryPlanContext,
) -> Xlsx6Expr {
    if args.len() != 1 {
        return Xlsx6Expr::ErrorLit(CalcError::Value);
    }
    let info_type = match eval_scalar_arg(
        wb,
        eng,
        spill_rects,
        caller_sid,
        caller_addr,
        &args[0],
        plan,
    ) {
        CellValue::Error(e) => return Xlsx6Expr::ErrorLit(e),
        other => EvaluatedCellValue::from_xlsx6(other)
            .to_display_string()
            .trim()
            .to_ascii_lowercase(),
    };
    let wb_meta = wb.meta();
    match info_type.as_str() {
        "directory" => Xlsx6Expr::Text(wb_meta.directory_with_sep()),
        "numfile" => Xlsx6Expr::Number(wb.sheets.len().max(1) as f64),
        "origin" => {
            let text = wb
                .sheets
                .get(caller_sid.0 as usize)
                .and_then(|sh| sh.cell_meta())
                .map_or_else(|| "$A:$A$1".to_string(), SheetCellMeta::origin_text);
            Xlsx6Expr::Text(text)
        }
        "osversion" => Xlsx6Expr::Text(wb_meta.effective_osversion().to_string()),
        "recalc" => Xlsx6Expr::Text(
            if in_manual_calc() {
                "Manual"
            } else {
                "Automatic"
            }
            .to_string(),
        ),
        "release" => Xlsx6Expr::Text(wb_meta.effective_release().to_string()),
        "system" => Xlsx6Expr::Text(host_system_token().to_string()),
        "memavail" | "memused" | "totmem" | "timezone" => {
            Xlsx6Expr::ErrorLit(CalcError::NotAvailable)
        }
        _ => Xlsx6Expr::ErrorLit(CalcError::Value),
    }
}

/// Classifies an OOXML number format code into `CELL("format"|"color"|"parentheses")` tuples.
pub(crate) fn cell_format_descriptors(code: Option<&str>) -> (String, bool, bool) {
    let Some(trimmed) = code.map(str::trim).filter(|s| !s.is_empty()) else {
        return ("G".to_string(), false, false);
    };
    if trimmed.eq_ignore_ascii_case("General") || trimmed == "@" {
        return ("G".to_string(), false, false);
    }
    let sections = split_format_sections(trimmed);
    let sec0 = sections.first().copied().unwrap_or("");
    let neg_color = sections.get(1).is_some_and(|s| has_color_tag(s));
    let pos_parens = section_has_parens(sec0);
    let mut base = classify_format_section(sec0);
    if neg_color {
        base.push('-');
    }
    if pos_parens {
        base.push_str("()");
    }
    (base, neg_color, pos_parens)
}

fn split_format_sections(code: &str) -> Vec<&str> {
    let bytes = code.as_bytes();
    let mut out = Vec::new();
    let mut start = 0usize;
    let mut in_quotes = false;
    let mut i = 0usize;
    while i < bytes.len() {
        let b = bytes[i];
        if b == b'\\' && !in_quotes {
            i += 2;
            continue;
        }
        if b == b'"' {
            in_quotes = !in_quotes;
        } else if b == b';' && !in_quotes {
            out.push(&code[start..i]);
            start = i + 1;
        }
        i += 1;
    }
    out.push(&code[start..]);
    out
}

fn has_color_tag(sec: &str) -> bool {
    let bytes = sec.as_bytes();
    let mut i = 0usize;
    let mut in_quotes = false;
    while i < bytes.len() {
        if bytes[i] == b'"' {
            in_quotes = !in_quotes;
            i += 1;
            continue;
        }
        if !in_quotes && bytes[i] == b'[' {
            if let Some(rel_end) = sec[i + 1..].find(']') {
                let tag = sec[i + 1..i + 1 + rel_end].trim().to_ascii_lowercase();
                if matches!(
                    tag.as_str(),
                    "red" | "blue" | "green" | "cyan" | "magenta" | "yellow" | "white" | "black"
                ) || tag.starts_with("color")
                {
                    return true;
                }
                i += rel_end + 2;
                continue;
            }
        }
        i += 1;
    }
    false
}

fn section_has_parens(sec: &str) -> bool {
    let mut saw_open = false;
    let mut in_bracket = false;
    for ch in sec.chars() {
        match ch {
            '[' => in_bracket = true,
            ']' => in_bracket = false,
            '(' if !in_bracket => saw_open = true,
            ')' if !in_bracket && saw_open => return true,
            _ => {}
        }
    }
    false
}

fn classify_format_section(sec: &str) -> String {
    let mut clean = String::with_capacity(sec.len());
    let mut chars = sec.chars().peekable();
    let mut has_currency = false;
    let mut has_percent = false;
    let mut has_comma = false;
    let mut has_sci = false;
    while let Some(ch) = chars.next() {
        match ch {
            '"' => {
                for q in chars.by_ref() {
                    if q == '"' {
                        break;
                    }
                    if matches!(q, '$' | '₩' | '€' | '£' | '¥') {
                        has_currency = true;
                    }
                }
            }
            '\\' | '_' | '*' => {
                if let Some(esc) = chars.next() {
                    if ch == '\\' && matches!(esc, '$' | '₩' | '€' | '£' | '¥') {
                        has_currency = true;
                    }
                }
            }
            '[' => {
                let mut inner = String::new();
                for b in chars.by_ref() {
                    if b == ']' {
                        break;
                    }
                    inner.push(b);
                }
                if inner.starts_with('$') && inner.len() > 1 {
                    has_currency = true;
                }
            }
            '$' | '₩' | '€' | '£' | '¥' => has_currency = true,
            '%' => has_percent = true,
            ',' => has_comma = true,
            'E' | 'e' => {
                if matches!(chars.peek(), Some('+' | '-')) {
                    has_sci = true;
                }
            }
            other => clean.push(other),
        }
    }

    let lower = clean.to_ascii_lowercase();
    let has_date_tok = lower.contains('y') || lower.contains('d') || lower.contains('m');
    let has_time_tok = lower.contains('h') || lower.contains('s');
    let has_num_tok = clean.contains('0') || clean.contains('#') || clean.contains('?');
    if (has_date_tok || has_time_tok) && !has_num_tok && !has_currency && !has_percent {
        return if has_time_tok && !has_date_tok {
            if lower.contains("am/pm") || lower.contains("a/p") {
                if lower.contains('s') {
                    "D6".to_string()
                } else {
                    "D7".to_string()
                }
            } else if lower.contains('s') {
                "D8".to_string()
            } else {
                "D9".to_string()
            }
        } else if lower.contains('y') && lower.contains('d') && lower.contains("mmm") {
            "D1".to_string()
        } else if lower.contains('d') && lower.contains("mmm") {
            "D2".to_string()
        } else if lower.contains('y') && lower.contains("mmm") {
            "D3".to_string()
        } else {
            "D4".to_string()
        };
    }

    if !has_num_tok {
        return "G".to_string();
    }

    let decimals = clean
        .split_once('.')
        .map_or(0usize, |(_, frac)| {
            frac.chars()
                .take_while(|c| matches!(c, '0' | '#' | '?'))
                .count()
        })
        .min(15);

    if has_sci {
        format!("S{decimals}")
    } else if has_percent {
        format!("P{decimals}")
    } else if has_currency {
        format!("C{decimals}")
    } else if has_comma {
        format!(",{decimals}")
    } else {
        format!("F{decimals}")
    }
}
