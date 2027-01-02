//! ConsorsOffice formula extension rewriter bridging `formula_ast` and `ironcalc_base::Model`
//! with ConsorsOffice workbook metadata (`GETPIVOTDATA`, `PHONETIC`, `CELL`, `INFO`, `WON`,
//! 3D sheet ranges, Korean `DATEVALUE`, `GROUPBY`/`PIVOTBY`, offline-policy functions, and
//! dynamic-array `#` spill-range resolution).

use std::collections::{HashMap, HashSet};

use crate::{fold_name, HAlign};

use super::formula_ast::{
    parse_formula, stringify_formula_a1, unquote_sheet_name, AnchorAddr, BinOp, CalcError,
    CellAddr, CellRect, Expr, SheetId, SheetQual,
};
use super::names_pivots::{pivot_error_of, PivotTableDef};
use super::types::{
    in_manual_calc, EvaluatedCellValue, FormulaError, PackedCellCoordinate, PivotAggregation,
    SheetCellMeta,
};
use super::workbook::EvaluatedWorkbook;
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
    } else if bare.eq_ignore_ascii_case("TRANSLATE")
        || bare.eq_ignore_ascii_case("DETECTLANGUAGE")
        || bare.eq_ignore_ascii_case("CUBEVALUE")
        || bare.eq_ignore_ascii_case("CUBEMEMBER")
        || bare.eq_ignore_ascii_case("CUBEMEMBERPROPERTY")
        || bare.eq_ignore_ascii_case("CUBERANKEDMEMBER")
        || bare.eq_ignore_ascii_case("CUBESET")
        || bare.eq_ignore_ascii_case("CUBESETCOUNT")
        || bare.eq_ignore_ascii_case("CUBEKPIMEMBER")
    {
        Some((1, usize::MAX, false, CalcError::Blocked))
    } else {
        None
    }
}

fn qual_is_3d(q: &SheetQual) -> bool {
    matches!(q, SheetQual::Named(s) if s.contains(':'))
}

fn xlookup_has_array_lit(args: &[Expr]) -> bool {
    args.len() >= 3
        && (matches!(args[1], Expr::ArrayLit(_)) || matches!(args[2], Expr::ArrayLit(_)))
}

/// Returns `true` when `expr` requires ConsorsOffice AST rewriting before `ironcalc_base`
/// evaluation.
pub(crate) fn expr_needs_ext_rewrite(expr: &Expr) -> bool {
    match expr {
        Expr::SpillRef(_, _) => true,
        Expr::Cell(q, _)
        | Expr::Range(q, _, _)
        | Expr::FullColRange(q, _, _)
        | Expr::FullRowRange(q, _, _) => qual_is_3d(q),
        Expr::Call(name, args) => {
            let bare = strip_xlfn_prefix(name);
            if bare.eq_ignore_ascii_case("PHONETIC")
                || bare.eq_ignore_ascii_case("FILTERXML")
                || bare.eq_ignore_ascii_case("GETPIVOTDATA")
                || bare.eq_ignore_ascii_case("CELL")
                || bare.eq_ignore_ascii_case("INFO")
                || bare.eq_ignore_ascii_case("WON")
                || bare.eq_ignore_ascii_case("DATEVALUE")
                || bare.eq_ignore_ascii_case("GROUPBY")
                || bare.eq_ignore_ascii_case("PIVOTBY")
                || super::forecast_ets::is_forecast_ets_fn(bare)
                || (bare.eq_ignore_ascii_case("XLOOKUP") && xlookup_has_array_lit(args))
                || unavailable_function_error(name).is_some()
            {
                return true;
            }
            args.iter().any(expr_needs_ext_rewrite)
        }
        Expr::Invoke(f, args) => {
            expr_needs_ext_rewrite(f) || args.iter().any(expr_needs_ext_rewrite)
        }
        Expr::Binary(_, a, b) | Expr::RefIntersect(a, b) | Expr::DynamicRange(a, b) => {
            expr_needs_ext_rewrite(a) || expr_needs_ext_rewrite(b)
        }
        Expr::Paren(a)
        | Expr::ImplicitIntersect(a)
        | Expr::UnaryNeg(a)
        | Expr::UnaryPlus(a)
        | Expr::Percent(a) => expr_needs_ext_rewrite(a),
        Expr::ArrayLit(rows) => rows.iter().any(|r| r.iter().any(expr_needs_ext_rewrite)),
        Expr::RefUnion(items) => items.iter().any(expr_needs_ext_rewrite),
        _ => false,
    }
}

/// Returns `true` when `expr` depends on evaluated cell values/metadata (`GETPIVOTDATA`,
/// `PHONETIC`, `CELL`, `INFO`, `GROUPBY`, `PIVOTBY`, `SpillRef`) and should run in Pass 2 after
/// static/standard formulas.
pub(crate) fn expr_needs_post_pass(expr: &Expr) -> bool {
    match expr {
        Expr::SpillRef(_, _) | Expr::ErrorLit(CalcError::Blocked | CalcError::Connect) => true,
        Expr::Call(name, args) => {
            let bare = strip_xlfn_prefix(name);
            if bare.eq_ignore_ascii_case("PHONETIC")
                || bare.eq_ignore_ascii_case("FILTERXML")
                || bare.eq_ignore_ascii_case("GETPIVOTDATA")
                || bare.eq_ignore_ascii_case("CELL")
                || bare.eq_ignore_ascii_case("INFO")
                || bare.eq_ignore_ascii_case("GROUPBY")
                || bare.eq_ignore_ascii_case("PIVOTBY")
                || super::forecast_ets::is_forecast_ets_fn(bare)
                || bare.eq_ignore_ascii_case("INDIRECT")
                || bare.eq_ignore_ascii_case("OFFSET")
                || (bare.eq_ignore_ascii_case("XLOOKUP") && xlookup_has_array_lit(args))
                || unavailable_function_error(name).is_some()
            {
                return true;
            }
            args.iter().any(expr_needs_post_pass)
        }
        Expr::Invoke(f, args) => expr_needs_post_pass(f) || args.iter().any(expr_needs_post_pass),
        Expr::Binary(_, a, b) | Expr::RefIntersect(a, b) | Expr::DynamicRange(a, b) => {
            expr_needs_post_pass(a) || expr_needs_post_pass(b)
        }
        Expr::Paren(a)
        | Expr::ImplicitIntersect(a)
        | Expr::UnaryNeg(a)
        | Expr::UnaryPlus(a)
        | Expr::Percent(a) => expr_needs_post_pass(a),
        Expr::ArrayLit(rows) => rows.iter().any(|r| r.iter().any(expr_needs_post_pass)),
        Expr::RefUnion(items) => items.iter().any(expr_needs_post_pass),
        _ => false,
    }
}

/// Rewrites static pre-pass extensions that do not depend on evaluated cell values:
/// 3D sheet ranges (`Q1:Q2!A1`), Korean `DATEVALUE`, `WON` literal/expr rewriting, and
/// offline-blocked function errors.
pub(crate) fn rewrite_static_ext_expr(wb: &WorkbookEngine, expr: &Expr) -> Expr {
    match expr {
        Expr::Call(name, args) => {
            let bare = strip_xlfn_prefix(name);
            if bare.eq_ignore_ascii_case("DATEVALUE") && args.len() == 1 {
                if let Expr::Text(s) = &args[0] {
                    if let Some((y, m, d)) = parse_korean_date_str(s) {
                        return Expr::Call(
                            "DATE".to_string(),
                            vec![
                                Expr::Number(f64::from(y)),
                                Expr::Number(f64::from(m)),
                                Expr::Number(f64::from(d)),
                            ],
                        );
                    }
                }
            }
            if bare.eq_ignore_ascii_case("WON") && (args.len() == 1 || args.len() == 2) {
                let n_arg = rewrite_static_ext_expr(wb, &args[0]);
                let d_arg = args.get(1).map(|a| rewrite_static_ext_expr(wb, a));
                if let Some(num) = eval_const_number(&n_arg) {
                    let dec = match d_arg.as_ref() {
                        None | Some(Expr::Omitted) => 2,
                        Some(e) => eval_const_number(e).map_or(2, |v| v.trunc() as i32),
                    };
                    return Expr::Text(format_won_currency(num, dec));
                }
                // Fallback for dynamic numeric argument: SUBSTITUTE(DOLLAR(n, d), "$", "₩")
                let mut d_args = vec![n_arg];
                if let Some(da) = d_arg {
                    if !matches!(da, Expr::Omitted) {
                        d_args.push(da);
                    }
                }
                return Expr::Call(
                    "SUBSTITUTE".to_string(),
                    vec![
                        Expr::Call("DOLLAR".to_string(), d_args),
                        Expr::Text("$".to_string()),
                        Expr::Text("₩".to_string()),
                    ],
                );
            }
            // Expand 3D sheet-range arguments into flat per-sheet arguments
            let mut new_args = Vec::with_capacity(args.len());
            for arg in args {
                if let Some(expanded) = expand_3d_ref_arg(wb, arg) {
                    new_args.extend(expanded);
                } else {
                    new_args.push(rewrite_static_ext_expr(wb, arg));
                }
            }
            Expr::Call(name.clone(), new_args)
        }
        Expr::Invoke(f, args) => Expr::Invoke(
            Box::new(rewrite_static_ext_expr(wb, f)),
            args.iter()
                .map(|a| rewrite_static_ext_expr(wb, a))
                .collect(),
        ),
        Expr::Binary(op, l, r) => Expr::Binary(
            *op,
            Box::new(rewrite_static_ext_expr(wb, l)),
            Box::new(rewrite_static_ext_expr(wb, r)),
        ),
        Expr::Paren(a) => Expr::Paren(Box::new(rewrite_static_ext_expr(wb, a))),
        Expr::ImplicitIntersect(a) => {
            Expr::ImplicitIntersect(Box::new(rewrite_static_ext_expr(wb, a)))
        }
        Expr::UnaryNeg(a) => Expr::UnaryNeg(Box::new(rewrite_static_ext_expr(wb, a))),
        Expr::UnaryPlus(a) => Expr::UnaryPlus(Box::new(rewrite_static_ext_expr(wb, a))),
        Expr::Percent(a) => Expr::Percent(Box::new(rewrite_static_ext_expr(wb, a))),
        Expr::ArrayLit(rows) => Expr::ArrayLit(
            rows.iter()
                .map(|r| r.iter().map(|e| rewrite_static_ext_expr(wb, e)).collect())
                .collect(),
        ),
        Expr::RefUnion(items) => Expr::RefUnion(
            items
                .iter()
                .map(|e| rewrite_static_ext_expr(wb, e))
                .collect(),
        ),
        Expr::RefIntersect(l, r) => Expr::RefIntersect(
            Box::new(rewrite_static_ext_expr(wb, l)),
            Box::new(rewrite_static_ext_expr(wb, r)),
        ),
        Expr::DynamicRange(l, r) => Expr::DynamicRange(
            Box::new(rewrite_static_ext_expr(wb, l)),
            Box::new(rewrite_static_ext_expr(wb, r)),
        ),
        other => other.clone(),
    }
}

fn expand_3d_ref_arg(wb: &WorkbookEngine, expr: &Expr) -> Option<Vec<Expr>> {
    let (qual, make_item): (&SheetQual, Box<dyn Fn(SheetQual) -> Expr>) = match expr {
        Expr::Cell(q, a) if qual_is_3d(q) => {
            let addr = *a;
            (q, Box::new(move |nq| Expr::Cell(nq, addr)))
        }
        Expr::Range(q, a, b) if qual_is_3d(q) => {
            let (aa, bb) = (*a, *b);
            (q, Box::new(move |nq| Expr::Range(nq, aa, bb)))
        }
        Expr::FullColRange(q, a, b) if qual_is_3d(q) => {
            let (aa, bb) = (*a, *b);
            (q, Box::new(move |nq| Expr::FullColRange(nq, aa, bb)))
        }
        Expr::FullRowRange(q, a, b) if qual_is_3d(q) => {
            let (aa, bb) = (*a, *b);
            (q, Box::new(move |nq| Expr::FullRowRange(nq, aa, bb)))
        }
        _ => return None,
    };
    let SheetQual::Named(span) = qual else {
        return None;
    };
    let (s1_raw, s2_raw) = span.split_once(':')?;
    let s1 = unquote_sheet_name(s1_raw);
    let s2 = unquote_sheet_name(s2_raw);
    let i1 = wb.sheet_index(&s1)?;
    let i2 = wb.sheet_index(&s2)?;
    let (lo, hi) = if i1 <= i2 { (i1, i2) } else { (i2, i1) };
    let mut out = Vec::with_capacity(hi - lo + 1);
    for idx in lo..=hi {
        let name = wb.sheets[idx].name.clone();
        out.push(make_item(SheetQual::Named(name)));
    }
    Some(out)
}

fn eval_const_number(expr: &Expr) -> Option<f64> {
    match expr {
        Expr::Number(n) => Some(*n),
        Expr::UnaryNeg(inner) => eval_const_number(inner).map(|n| -n),
        Expr::UnaryPlus(inner) => eval_const_number(inner),
        Expr::Paren(inner) => eval_const_number(inner),
        _ => None,
    }
}

/// Parses Korean localized dates such as `"2026년 12월 27일"`, `"2026. 12. 27."`, `"2026/12/27"`.
pub(crate) fn parse_korean_date_str(raw: &str) -> Option<(i32, u32, u32)> {
    let s = raw.trim();
    if let Some((y_part, rest)) = s.split_once('년') {
        let (m_part, rest2) = rest.split_once('월')?;
        let d_part = rest2.trim().trim_end_matches('일').trim();
        let y = y_part.trim().parse::<i32>().ok()?;
        let m = m_part.trim().parse::<u32>().ok()?;
        let d = d_part.parse::<u32>().ok()?;
        if (1900..=9999).contains(&y) && (1..=12).contains(&m) && (1..=31).contains(&d) {
            return Some((y, m, d));
        }
    }
    // `YYYY. M. D.` Korean dot-delimited date
    let trimmed_dot = s.trim_end_matches('.');
    let dot_parts: Vec<&str> = trimmed_dot.split('.').map(str::trim).collect();
    if dot_parts.len() == 3 {
        if let (Ok(y), Ok(m), Ok(d)) = (
            dot_parts[0].parse::<i32>(),
            dot_parts[1].parse::<u32>(),
            dot_parts[2].parse::<u32>(),
        ) {
            if (1900..=9999).contains(&y) && (1..=12).contains(&m) && (1..=31).contains(&d) {
                return Some((y, m, d));
            }
        }
    }
    None
}

/// Formats a numeric amount using the Korean `WON(number, [decimals])` function (`₩1,234.50`).
pub(crate) fn format_won_currency(num: f64, decimals: i32) -> String {
    if !num.is_finite() {
        return "#NUM!".to_string();
    }
    let neg = num < 0.0;
    let abs_v = num.abs();
    let (rounded, frac_digits) = if decimals >= 0 {
        let d = (decimals as usize).min(15);
        let factor = 10f64.powi(d as i32);
        ((abs_v * factor).round() / factor, d)
    } else {
        let factor = 10f64.powi((-decimals).min(15));
        ((abs_v / factor).round() * factor, 0usize)
    };
    let formatted = format!("{rounded:.frac_digits$}");
    let (int_part, frac_part) = formatted.split_once('.').unwrap_or((&formatted, ""));
    let mut with_commas = String::with_capacity(int_part.len() + int_part.len() / 3);
    for (i, ch) in int_part.chars().rev().enumerate() {
        if i > 0 && i % 3 == 0 {
            with_commas.push(',');
        }
        with_commas.push(ch);
    }
    let int_grouped: String = with_commas.chars().rev().collect();
    let sign = if neg && rounded != 0.0 { "-" } else { "" };
    if frac_part.is_empty() {
        format!("{sign}₩{int_grouped}")
    } else {
        format!("{sign}₩{int_grouped}.{frac_part}")
    }
}

/// Rewrites ConsorsOffice-specific calls (`GETPIVOTDATA`, `PHONETIC`, `CELL`, `INFO`, `WON`,
/// Korean `DATEVALUE`, 3D refs, offline-blocked functions, and `SpillRef`) inside `expr` using
/// evaluated cell values from `eval_wb`.
pub(crate) fn rewrite_ext_expr(
    wb: &WorkbookEngine,
    eval_wb: &EvaluatedWorkbook,
    spill_rects: &SpillRectMap,
    caller_sid: SheetId,
    caller_addr: CellAddr,
    expr: &Expr,
) -> Expr {
    match expr {
        Expr::SpillRef(qual, cref) => {
            let Some(target_sid) = resolve_sheet_qual(wb, caller_sid, qual) else {
                return Expr::ErrorLit(CalcError::Ref);
            };
            match spill_rects.get(&(target_sid, cref.addr)) {
                Some(Ok(rect)) => Expr::Range(
                    qual.clone(),
                    AnchorAddr {
                        addr: CellAddr {
                            row: rect.min_row,
                            col: rect.min_col,
                        },
                        lock_row: true,
                        lock_col: true,
                    },
                    AnchorAddr {
                        addr: CellAddr {
                            row: rect.max_row,
                            col: rect.max_col,
                        },
                        lock_row: true,
                        lock_col: true,
                    },
                ),
                Some(Err(e)) => Expr::ErrorLit(*e),
                None => Expr::Cell(qual.clone(), *cref),
            }
        }
        Expr::ImplicitIntersect(inner) => {
            let rewritten =
                rewrite_ext_expr(wb, eval_wb, spill_rects, caller_sid, caller_addr, inner);
            if let Expr::ArrayLit(rows) = rewritten {
                return rows
                    .into_iter()
                    .next()
                    .and_then(|r| r.into_iter().next())
                    .unwrap_or(Expr::ErrorLit(CalcError::Value));
            }
            Expr::ImplicitIntersect(Box::new(rewritten))
        }
        Expr::Call(name, args) => {
            let bare = strip_xlfn_prefix(name);
            if bare.eq_ignore_ascii_case("ROW") && args.is_empty() {
                return Expr::Number(f64::from(caller_addr.row));
            }
            if bare.eq_ignore_ascii_case("COLUMN") && args.is_empty() {
                return Expr::Number(f64::from(caller_addr.col));
            }
            if bare.eq_ignore_ascii_case("PHONETIC") {
                return eval_phonetic_expr(wb, eval_wb, spill_rects, caller_sid, args);
            }
            if bare.eq_ignore_ascii_case("FILTERXML") {
                return match eval_filterxml_matrix(
                    wb,
                    eval_wb,
                    spill_rects,
                    caller_sid,
                    caller_addr,
                    args,
                ) {
                    Ok(mat) if mat.len() == 1 && mat[0].len() == 1 => evaluated_value_to_expr(
                        mat.into_iter().next().unwrap().into_iter().next().unwrap(),
                    ),
                    Ok(mat) => Expr::ArrayLit(
                        mat.into_iter()
                            .map(|row| row.into_iter().map(evaluated_value_to_expr).collect())
                            .collect(),
                    ),
                    Err(e) => Expr::ErrorLit(e),
                };
            }
            if super::forecast_ets::is_forecast_ets_fn(bare) {
                let mut eval_mat = |e: &Expr| {
                    eval_matrix_arg(wb, eval_wb, spill_rects, caller_sid, caller_addr, e)
                };
                let mut eval_sc = |e: &Expr| {
                    eval_scalar_arg(wb, eval_wb, spill_rects, caller_sid, caller_addr, e)
                };
                return match super::forecast_ets::eval_forecast_ets_matrix(
                    bare,
                    args,
                    &mut eval_mat,
                    &mut eval_sc,
                ) {
                    Ok(mat) if mat.len() == 1 && mat[0].len() == 1 => evaluated_value_to_expr(
                        mat.into_iter().next().unwrap().into_iter().next().unwrap(),
                    ),
                    Ok(mat) => Expr::ArrayLit(
                        mat.into_iter()
                            .map(|row| row.into_iter().map(evaluated_value_to_expr).collect())
                            .collect(),
                    ),
                    Err(e) => Expr::ErrorLit(e),
                };
            }
            if bare.eq_ignore_ascii_case("GETPIVOTDATA") {
                return eval_getpivotdata_expr(
                    wb,
                    eval_wb,
                    spill_rects,
                    caller_sid,
                    caller_addr,
                    args,
                );
            }
            if bare.eq_ignore_ascii_case("CELL") {
                return eval_cell_expr(wb, eval_wb, spill_rects, caller_sid, caller_addr, args);
            }
            if bare.eq_ignore_ascii_case("INFO") {
                return eval_info_expr(wb, eval_wb, spill_rects, caller_sid, caller_addr, args);
            }
            if bare.eq_ignore_ascii_case("WON") {
                return eval_won_expr(wb, eval_wb, spill_rects, caller_sid, caller_addr, args);
            }
            if bare.eq_ignore_ascii_case("DATEVALUE") && args.len() == 1 {
                let s_val =
                    eval_scalar_arg(wb, eval_wb, spill_rects, caller_sid, caller_addr, &args[0]);
                if let EvaluatedCellValue::Text(s) = s_val {
                    if let Some((y, m, d)) = parse_korean_date_str(&s) {
                        return Expr::Call(
                            "DATE".to_string(),
                            vec![
                                Expr::Number(f64::from(y)),
                                Expr::Number(f64::from(m)),
                                Expr::Number(f64::from(d)),
                            ],
                        );
                    }
                }
            }
            if let Some((min_args, max_args, require_second, err)) =
                unavailable_function_error(name)
            {
                let req = |idx: usize| args.get(idx).is_some_and(|a| !matches!(a, Expr::Omitted));
                let arity_ok = args.len() >= min_args
                    && args.len() <= max_args
                    && req(0)
                    && (!require_second || req(1));
                if !arity_ok {
                    return Expr::ErrorLit(CalcError::Value);
                }
                for arg in args.iter().filter(|a| !matches!(a, Expr::Omitted)) {
                    let val =
                        eval_scalar_arg(wb, eval_wb, spill_rects, caller_sid, caller_addr, arg);
                    if let EvaluatedCellValue::Error(e) = val {
                        return Expr::ErrorLit(e.to_calc_error());
                    }
                }
                return Expr::ErrorLit(err);
            }
            if bare.eq_ignore_ascii_case("XLOOKUP") && xlookup_has_array_lit(args) {
                let v =
                    eval_xlookup_array_lit(wb, eval_wb, spill_rects, caller_sid, caller_addr, args);
                return match v {
                    EvaluatedCellValue::Empty => Expr::Number(0.0),
                    EvaluatedCellValue::Number(n) => Expr::Number(n),
                    EvaluatedCellValue::Text(s) => Expr::Text(s),
                    EvaluatedCellValue::Boolean(b) => Expr::Bool(b),
                    EvaluatedCellValue::Error(e) => Expr::ErrorLit(e.to_calc_error()),
                };
            }
            let mut new_args = Vec::with_capacity(args.len());
            for a in args {
                if let Some(expanded) = expand_3d_ref_arg(wb, a) {
                    new_args.extend(expanded);
                } else {
                    new_args.push(rewrite_ext_expr(
                        wb,
                        eval_wb,
                        spill_rects,
                        caller_sid,
                        caller_addr,
                        a,
                    ));
                }
            }
            Expr::Call(name.clone(), new_args)
        }
        Expr::Invoke(f, args) => Expr::Invoke(
            Box::new(rewrite_ext_expr(
                wb,
                eval_wb,
                spill_rects,
                caller_sid,
                caller_addr,
                f,
            )),
            args.iter()
                .map(|a| rewrite_ext_expr(wb, eval_wb, spill_rects, caller_sid, caller_addr, a))
                .collect(),
        ),
        Expr::Binary(op, l, r) => Expr::Binary(
            *op,
            Box::new(rewrite_ext_expr(
                wb,
                eval_wb,
                spill_rects,
                caller_sid,
                caller_addr,
                l,
            )),
            Box::new(rewrite_ext_expr(
                wb,
                eval_wb,
                spill_rects,
                caller_sid,
                caller_addr,
                r,
            )),
        ),
        Expr::Paren(a) => Expr::Paren(Box::new(rewrite_ext_expr(
            wb,
            eval_wb,
            spill_rects,
            caller_sid,
            caller_addr,
            a,
        ))),
        Expr::UnaryNeg(a) => Expr::UnaryNeg(Box::new(rewrite_ext_expr(
            wb,
            eval_wb,
            spill_rects,
            caller_sid,
            caller_addr,
            a,
        ))),
        Expr::UnaryPlus(a) => Expr::UnaryPlus(Box::new(rewrite_ext_expr(
            wb,
            eval_wb,
            spill_rects,
            caller_sid,
            caller_addr,
            a,
        ))),
        Expr::Percent(a) => Expr::Percent(Box::new(rewrite_ext_expr(
            wb,
            eval_wb,
            spill_rects,
            caller_sid,
            caller_addr,
            a,
        ))),
        Expr::ArrayLit(rows) => Expr::ArrayLit(
            rows.iter()
                .map(|r| {
                    r.iter()
                        .map(|e| {
                            rewrite_ext_expr(wb, eval_wb, spill_rects, caller_sid, caller_addr, e)
                        })
                        .collect()
                })
                .collect(),
        ),
        other => other.clone(),
    }
}

pub(crate) fn resolve_sheet_qual(
    wb: &WorkbookEngine,
    caller_sid: SheetId,
    qual: &SheetQual,
) -> Option<SheetId> {
    match qual {
        SheetQual::Local => Some(caller_sid),
        SheetQual::Named(name) => wb
            .sheet_index(name)
            .or_else(|| {
                let unq = unquote_sheet_name(name);
                (unq != *name).then(|| wb.sheet_index(&unq)).flatten()
            })
            .map(|i| SheetId(i as u16)),
    }
}

pub(crate) fn resolve_ref_rect(
    wb: &WorkbookEngine,
    spill_rects: &SpillRectMap,
    caller_sid: SheetId,
    arg: &Expr,
    depth: usize,
) -> Result<(SheetId, CellRect, bool), CalcError> {
    if depth > 8 {
        return Err(CalcError::Ref);
    }
    match arg {
        Expr::Paren(inner) | Expr::ImplicitIntersect(inner) => {
            resolve_ref_rect(wb, spill_rects, caller_sid, inner, depth + 1)
        }
        Expr::Cell(q, r) => {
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
        Expr::Range(q, a, b) => {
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
        Expr::SpillRef(q, r) => {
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
        Expr::NamedRef(name) => {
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

pub(crate) fn eval_scalar_arg(
    wb: &WorkbookEngine,
    eval_wb: &EvaluatedWorkbook,
    spill_rects: &SpillRectMap,
    caller_sid: SheetId,
    caller_addr: CellAddr,
    arg: &Expr,
) -> EvaluatedCellValue {
    let rewritten = rewrite_ext_expr(wb, eval_wb, spill_rects, caller_sid, caller_addr, arg);
    match &rewritten {
        Expr::Number(n) => EvaluatedCellValue::Number(*n),
        Expr::Text(s) => EvaluatedCellValue::Text(s.clone()),
        Expr::Bool(b) => EvaluatedCellValue::Boolean(*b),
        Expr::ErrorLit(e) => EvaluatedCellValue::Error(FormulaError::from_calc_error(*e)),
        Expr::Omitted => EvaluatedCellValue::Empty,
        Expr::UnaryNeg(inner) => {
            match eval_scalar_arg(wb, eval_wb, spill_rects, caller_sid, caller_addr, inner) {
                EvaluatedCellValue::Number(n) => EvaluatedCellValue::Number(-n),
                EvaluatedCellValue::Error(e) => EvaluatedCellValue::Error(e),
                _ => EvaluatedCellValue::Error(FormulaError::Value),
            }
        }
        Expr::Cell(q, a) => {
            if let Some(sid) = resolve_sheet_qual(wb, caller_sid, q) {
                eval_wb.get_value(sid.0 as usize, a.addr.row, a.addr.col)
            } else {
                EvaluatedCellValue::Error(FormulaError::Ref)
            }
        }
        _ => {
            let f = stringify_formula_a1(&rewritten);
            eval_wb.eval_adhoc_formula_scalar(caller_sid.0 as usize, &f)
        }
    }
}

const MAX_MATRIX_CELLS: usize = 200_000;

fn matrix_rect_dims(m: &[Vec<EvaluatedCellValue>]) -> Option<(usize, usize)> {
    let rows = m.len();
    let cols = m.first().map_or(0, Vec::len);
    if rows == 0 || cols == 0 || m.iter().any(|r| r.len() != cols) {
        return None;
    }
    Some((rows, cols))
}

/// Evaluates an expression to a 2D matrix of [`EvaluatedCellValue`] (for `GROUPBY`/`PIVOTBY` inputs
/// including range references and element-wise binary comparisons like `C2:C6="Online"`).
pub(crate) fn eval_matrix_arg(
    wb: &WorkbookEngine,
    eval_wb: &EvaluatedWorkbook,
    spill_rects: &SpillRectMap,
    caller_sid: SheetId,
    caller_addr: CellAddr,
    arg: &Expr,
) -> Result<Vec<Vec<EvaluatedCellValue>>, CalcError> {
    match arg {
        Expr::Paren(inner) => {
            eval_matrix_arg(wb, eval_wb, spill_rects, caller_sid, caller_addr, inner)
        }
        Expr::Binary(op, l, r) => {
            let lm = eval_matrix_arg(wb, eval_wb, spill_rects, caller_sid, caller_addr, l)?;
            let rm = eval_matrix_arg(wb, eval_wb, spill_rects, caller_sid, caller_addr, r)?;
            let Some((lr, lc)) = matrix_rect_dims(&lm) else {
                return Err(CalcError::Value);
            };
            let Some((rr, rc)) = matrix_rect_dims(&rm) else {
                return Err(CalcError::Value);
            };
            let rows = lr.max(rr);
            let cols = lc.max(rc);
            if rows.saturating_mul(cols) > MAX_MATRIX_CELLS {
                return Err(CalcError::Num);
            }
            let mut out = Vec::with_capacity(rows);
            for ri in 0..rows {
                let mut row = Vec::with_capacity(cols);
                for ci in 0..cols {
                    let lv = &lm[ri.min(lr - 1)][ci.min(lc - 1)];
                    let rv = &rm[ri.min(rr - 1)][ci.min(rc - 1)];
                    row.push(eval_binary_scalar(*op, lv, rv));
                }
                out.push(row);
            }
            Ok(out)
        }
        Expr::ArrayLit(rows) => {
            let n_rows = rows.len();
            let n_cols = rows.first().map_or(0, Vec::len);
            if n_rows == 0 || n_cols == 0 || rows.iter().any(|r| r.len() != n_cols) {
                return Err(CalcError::Value);
            }
            if n_rows.saturating_mul(n_cols) > MAX_MATRIX_CELLS {
                return Err(CalcError::Num);
            }
            let mut out = Vec::with_capacity(n_rows);
            for r in rows {
                let mut row = Vec::with_capacity(n_cols);
                for e in r {
                    row.push(eval_scalar_arg(
                        wb,
                        eval_wb,
                        spill_rects,
                        caller_sid,
                        caller_addr,
                        e,
                    ));
                }
                out.push(row);
            }
            Ok(out)
        }
        _ => {
            if let Ok((sid, rect, _)) = resolve_ref_rect(wb, spill_rects, caller_sid, arg, 0) {
                let n_rows = (rect.max_row - rect.min_row + 1) as usize;
                let n_cols = (rect.max_col - rect.min_col + 1) as usize;
                if n_rows.saturating_mul(n_cols) > MAX_MATRIX_CELLS {
                    return Err(CalcError::Num);
                }
                let mut out = Vec::with_capacity(n_rows);
                for r in rect.min_row..=rect.max_row {
                    let mut row = Vec::with_capacity(n_cols);
                    for c in rect.min_col..=rect.max_col {
                        row.push(eval_wb.get_value(sid.0 as usize, r, c));
                    }
                    out.push(row);
                }
                return Ok(out);
            }
            let v = eval_scalar_arg(wb, eval_wb, spill_rects, caller_sid, caller_addr, arg);
            Ok(vec![vec![v]])
        }
    }
}

fn eval_binary_scalar(
    op: BinOp,
    l: &EvaluatedCellValue,
    r: &EvaluatedCellValue,
) -> EvaluatedCellValue {
    if let EvaluatedCellValue::Error(e) = l {
        return EvaluatedCellValue::Error(*e);
    }
    if let EvaluatedCellValue::Error(e) = r {
        return EvaluatedCellValue::Error(*e);
    }
    match op {
        BinOp::Eq | BinOp::Ne | BinOp::Lt | BinOp::Le | BinOp::Gt | BinOp::Ge => {
            let ord = match (l, r) {
                (EvaluatedCellValue::Number(a), EvaluatedCellValue::Number(b)) => a.total_cmp(b),
                (EvaluatedCellValue::Text(a), EvaluatedCellValue::Text(b)) => {
                    a.to_lowercase().cmp(&b.to_lowercase())
                }
                (EvaluatedCellValue::Boolean(a), EvaluatedCellValue::Boolean(b)) => a.cmp(b),
                (EvaluatedCellValue::Empty, EvaluatedCellValue::Empty) => std::cmp::Ordering::Equal,
                (EvaluatedCellValue::Empty, EvaluatedCellValue::Number(b)) => 0.0f64.total_cmp(b),
                (EvaluatedCellValue::Number(a), EvaluatedCellValue::Empty) => a.total_cmp(&0.0),
                (EvaluatedCellValue::Empty, EvaluatedCellValue::Text(b)) => "".cmp(b.as_str()),
                (EvaluatedCellValue::Text(a), EvaluatedCellValue::Empty) => a.as_str().cmp(""),
                _ => {
                    let rank = |v: &EvaluatedCellValue| match v {
                        EvaluatedCellValue::Number(_) | EvaluatedCellValue::Empty => 0u8,
                        EvaluatedCellValue::Text(_) => 1,
                        EvaluatedCellValue::Boolean(_) => 2,
                        EvaluatedCellValue::Error(_) => 3,
                    };
                    rank(l).cmp(&rank(r))
                }
            };
            let res = match op {
                BinOp::Eq => ord.is_eq(),
                BinOp::Ne => ord.is_ne(),
                BinOp::Lt => ord.is_lt(),
                BinOp::Le => ord.is_le(),
                BinOp::Gt => ord.is_gt(),
                BinOp::Ge => ord.is_ge(),
                _ => false,
            };
            EvaluatedCellValue::Boolean(res)
        }
        BinOp::Concat => EvaluatedCellValue::Text(format!(
            "{}{}",
            l.to_display_string(),
            r.to_display_string()
        )),
        _ => {
            let Some(a) = l
                .as_number()
                .or(matches!(l, EvaluatedCellValue::Empty).then_some(0.0))
            else {
                return EvaluatedCellValue::Error(FormulaError::Value);
            };
            let Some(b) = r
                .as_number()
                .or(matches!(r, EvaluatedCellValue::Empty).then_some(0.0))
            else {
                return EvaluatedCellValue::Error(FormulaError::Value);
            };
            let finite_num = |v: f64| {
                if v.is_finite() {
                    EvaluatedCellValue::Number(if v == 0.0 { 0.0 } else { v })
                } else {
                    EvaluatedCellValue::Error(FormulaError::Num)
                }
            };
            match op {
                BinOp::Add => finite_num(a + b),
                BinOp::Sub => finite_num(a - b),
                BinOp::Mul => finite_num(a * b),
                BinOp::Div => {
                    if b == 0.0 {
                        EvaluatedCellValue::Error(FormulaError::DivByZero)
                    } else {
                        finite_num(a / b)
                    }
                }
                BinOp::Pow => finite_num(a.powf(b)),
                _ => EvaluatedCellValue::Error(FormulaError::Value),
            }
        }
    }
}

fn eval_won_expr(
    wb: &WorkbookEngine,
    eval_wb: &EvaluatedWorkbook,
    spill_rects: &SpillRectMap,
    caller_sid: SheetId,
    caller_addr: CellAddr,
    args: &[Expr],
) -> Expr {
    if args.is_empty() || args.len() > 2 {
        return Expr::ErrorLit(CalcError::Value);
    }
    let val = eval_scalar_arg(wb, eval_wb, spill_rects, caller_sid, caller_addr, &args[0]);
    let num = match val {
        EvaluatedCellValue::Error(e) => return Expr::ErrorLit(e.to_calc_error()),
        EvaluatedCellValue::Empty => 0.0,
        other => match other.as_number() {
            Some(n) => n,
            None => return Expr::ErrorLit(CalcError::Value),
        },
    };
    let decimals = match args.get(1) {
        None | Some(Expr::Omitted) => 2,
        Some(d_expr) => {
            let dv = eval_scalar_arg(wb, eval_wb, spill_rects, caller_sid, caller_addr, d_expr);
            match dv {
                EvaluatedCellValue::Error(e) => return Expr::ErrorLit(e.to_calc_error()),
                EvaluatedCellValue::Empty => 2,
                other => match other.as_number() {
                    Some(n) => n.trunc() as i32,
                    None => return Expr::ErrorLit(CalcError::Value),
                },
            }
        }
    };
    Expr::Text(format_won_currency(num, decimals))
}

fn eval_phonetic_expr(
    wb: &WorkbookEngine,
    eval_wb: &EvaluatedWorkbook,
    spill_rects: &SpillRectMap,
    caller_sid: SheetId,
    args: &[Expr],
) -> Expr {
    if args.len() != 1 {
        return Expr::ErrorLit(CalcError::Value);
    }
    let (sid, rect, _) = match resolve_ref_rect(wb, spill_rects, caller_sid, &args[0], 0) {
        Ok(r) => r,
        Err(e) => return Expr::ErrorLit(e),
    };
    let Some(sh) = wb.sheets.get(sid.0 as usize) else {
        return Expr::ErrorLit(CalcError::Ref);
    };
    let rows = rect.max_row.saturating_sub(rect.min_row).saturating_add(1);
    let cols = u32::from(rect.max_col.saturating_sub(rect.min_col)).saturating_add(1);
    if u64::from(rows) * u64::from(cols) > 100_000 {
        return Expr::ErrorLit(CalcError::Num);
    }
    let mut out = String::new();
    for r in rect.min_row..=rect.max_row {
        for c in rect.min_col..=rect.max_col {
            let Ok(coord) = PackedCellCoordinate::new(r - 1, u32::from(c - 1)) else {
                continue;
            };
            if let Some(ph) = sh.phonetics.get(&coord) {
                out.push_str(ph);
            } else if let EvaluatedCellValue::Text(s) = eval_wb.get_value(sid.0 as usize, r, c) {
                out.push_str(&s);
            }
        }
    }
    Expr::Text(out)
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
                    return Err(CalcError::Div0);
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
    eval_wb: &EvaluatedWorkbook,
    spill_rects: &SpillRectMap,
    caller_sid: SheetId,
    caller_addr: CellAddr,
    args: &[Expr],
) -> Expr {
    if args.len() < 2 || !args.len().is_multiple_of(2) || args.len() - 2 > 2 * MAX_PIVOT_PAIRS {
        return Expr::ErrorLit(CalcError::Value);
    }
    let data_field =
        match eval_scalar_arg(wb, eval_wb, spill_rects, caller_sid, caller_addr, &args[0]) {
            EvaluatedCellValue::Error(e) => return Expr::ErrorLit(e.to_calc_error()),
            other => other.to_display_string(),
        };
    let (pivot_sid, pivot_rect, _) =
        match resolve_ref_rect(wb, spill_rects, caller_sid, &args[1], 0) {
            Ok(r) => r,
            Err(e) => return Expr::ErrorLit(e),
        };
    let Some(pivot_sheet) = wb.sheet_name_at(pivot_sid.0 as usize) else {
        return Expr::ErrorLit(CalcError::Ref);
    };
    let Ok(pivot_coord) = PackedCellCoordinate::new(
        pivot_rect.min_row.saturating_sub(1),
        u32::from(pivot_rect.min_col.saturating_sub(1)),
    ) else {
        return Expr::ErrorLit(CalcError::Ref);
    };
    let Some(table) = find_pivot_at(wb, pivot_sheet, pivot_coord) else {
        return Expr::ErrorLit(CalcError::Ref);
    };
    let src_sheet_name = if table.source_sheet.is_empty() {
        pivot_sheet
    } else {
        table.source_sheet.as_str()
    };
    let Some(src_sid) = wb.sheet_index(src_sheet_name) else {
        return Expr::ErrorLit(CalcError::Ref);
    };
    let min_r = table.source.start.row().min(table.source.end.row());
    let max_r = table.source.start.row().max(table.source.end.row());
    let min_c = table.source.start.col().min(table.source.end.col());
    let max_c = table.source.start.col().max(table.source.end.col());
    let src_rows = (max_r - min_r + 1) as usize;
    let src_cols = (max_c - min_c + 1) as usize;
    if src_rows.saturating_mul(src_cols) > super::names_pivots::MAX_PIVOT_CELLS {
        return Expr::ErrorLit(CalcError::Ref);
    }

    let read_src = |r_off: usize, c_off: usize| -> EvaluatedCellValue {
        eval_wb.get_value(
            src_sid,
            min_r + r_off as u32 + 1,
            (min_c + c_off as u32 + 1) as u16,
        )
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
        return Expr::ErrorLit(CalcError::Ref);
    };
    if val_def.column >= src_cols {
        return Expr::ErrorLit(CalcError::Ref);
    }

    let mut picks: Vec<(usize, String)> = Vec::new();
    for pair in args[2..].chunks(2) {
        let field =
            match eval_scalar_arg(wb, eval_wb, spill_rects, caller_sid, caller_addr, &pair[0]) {
                EvaluatedCellValue::Error(e) => return Expr::ErrorLit(e.to_calc_error()),
                other => other.to_display_string(),
            };
        let Some(col) = named_col(&field) else {
            return Expr::ErrorLit(CalcError::Ref);
        };
        if !table.row_fields.contains(&col) && !table.col_fields.contains(&col) {
            return Expr::ErrorLit(CalcError::Ref);
        }
        let item_val =
            match eval_scalar_arg(wb, eval_wb, spill_rects, caller_sid, caller_addr, &pair[1]) {
                EvaluatedCellValue::Error(e) => return Expr::ErrorLit(e.to_calc_error()),
                other => other,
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
        return Expr::ErrorLit(CalcError::Ref);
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
        return Expr::ErrorLit(CalcError::Ref);
    }
    match accum.finish(val_def.aggregation) {
        Ok(n) => Expr::Number(n),
        Err(e) => Expr::ErrorLit(e),
    }
}

fn eval_cell_expr(
    wb: &WorkbookEngine,
    eval_wb: &EvaluatedWorkbook,
    spill_rects: &SpillRectMap,
    caller_sid: SheetId,
    caller_addr: CellAddr,
    args: &[Expr],
) -> Expr {
    if args.is_empty() || args.len() > 2 {
        return Expr::ErrorLit(CalcError::Value);
    }
    let info = match eval_scalar_arg(wb, eval_wb, spill_rects, caller_sid, caller_addr, &args[0]) {
        EvaluatedCellValue::Error(e) => return Expr::ErrorLit(e.to_calc_error()),
        other => other.to_display_string().trim().to_ascii_lowercase(),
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
            Err(e) => return Expr::ErrorLit(e),
        }
    } else {
        (caller_sid, caller_addr, false)
    };
    let Some(target_sh) = wb.sheets.get(target_sid.0 as usize) else {
        return Expr::ErrorLit(CalcError::Ref);
    };
    let Ok(coord) = PackedCellCoordinate::from_cell_addr(target_addr) else {
        return Expr::ErrorLit(CalcError::Ref);
    };

    match info.as_str() {
        "contents" => {
            match eval_wb.get_value(target_sid.0 as usize, target_addr.row, target_addr.col) {
                EvaluatedCellValue::Empty => Expr::Number(0.0),
                EvaluatedCellValue::Number(n) => Expr::Number(n),
                EvaluatedCellValue::Text(s) => Expr::Text(s),
                EvaluatedCellValue::Boolean(b) => Expr::Bool(b),
                EvaluatedCellValue::Error(e) => Expr::ErrorLit(e.to_calc_error()),
            }
        }
        "type" => {
            let tag =
                match eval_wb.get_value(target_sid.0 as usize, target_addr.row, target_addr.col) {
                    EvaluatedCellValue::Empty => "b",
                    EvaluatedCellValue::Text(_) => "l",
                    EvaluatedCellValue::Number(_)
                    | EvaluatedCellValue::Boolean(_)
                    | EvaluatedCellValue::Error(_) => "v",
                };
            Expr::Text(tag.to_string())
        }
        "prefix" => {
            let align = target_sh
                .cell_meta()
                .map_or(HAlign::General, |m| m.h_align(coord));
            let val = eval_wb.get_value(target_sid.0 as usize, target_addr.row, target_addr.col);
            let prefix = if matches!(val, EvaluatedCellValue::Text(_)) {
                match align {
                    HAlign::Center => "^",
                    HAlign::Right => "\"",
                    HAlign::General | HAlign::Left => "'",
                }
            } else {
                ""
            };
            Expr::Text(prefix.to_string())
        }
        "width" => {
            let (width, is_default) = target_sh.cell_meta().map_or_else(
                || SheetCellMeta::default().col_width_info(coord.col()),
                |m| m.col_width_info(coord.col()),
            );
            Expr::ArrayLit(vec![vec![
                Expr::Number(f64::from(width)),
                Expr::Bool(is_default),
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
            Expr::Text(formatted)
        }
        "row" => Expr::Number(f64::from(coord.row() + 1)),
        "col" => Expr::Number(f64::from(coord.col() + 1)),
        "filename" => Expr::Text(wb.meta().filename_for_sheet(&target_sh.name)),
        "format" | "color" | "parentheses" => {
            let code = target_sh.cell_meta().and_then(|m| m.format_code_at(coord));
            let (fmt, color, parens) = cell_format_descriptors(code);
            match info.as_str() {
                "format" => Expr::Text(fmt),
                "color" => Expr::Number(if color { 1.0 } else { 0.0 }),
                _ => Expr::Number(if parens { 1.0 } else { 0.0 }),
            }
        }
        "protect" => {
            let locked = target_sh.cell_meta().is_none_or(|m| m.is_locked(coord));
            Expr::Number(if locked { 1.0 } else { 0.0 })
        }
        _ => Expr::ErrorLit(CalcError::Value),
    }
}

fn eval_info_expr(
    wb: &WorkbookEngine,
    eval_wb: &EvaluatedWorkbook,
    spill_rects: &SpillRectMap,
    caller_sid: SheetId,
    caller_addr: CellAddr,
    args: &[Expr],
) -> Expr {
    if args.len() != 1 {
        return Expr::ErrorLit(CalcError::Value);
    }
    let info_type =
        match eval_scalar_arg(wb, eval_wb, spill_rects, caller_sid, caller_addr, &args[0]) {
            EvaluatedCellValue::Error(e) => return Expr::ErrorLit(e.to_calc_error()),
            other => other.to_display_string().trim().to_ascii_lowercase(),
        };
    let wb_meta = wb.meta();
    match info_type.as_str() {
        "directory" => Expr::Text(wb_meta.directory_with_sep()),
        "numfile" => Expr::Number(wb.sheets.len().max(1) as f64),
        "origin" => {
            let text = wb
                .sheets
                .get(caller_sid.0 as usize)
                .and_then(|sh| sh.cell_meta())
                .map_or_else(|| "$A:$A$1".to_string(), SheetCellMeta::origin_text);
            Expr::Text(text)
        }
        "osversion" => Expr::Text(wb_meta.effective_osversion().to_string()),
        "recalc" => Expr::Text(
            if in_manual_calc() {
                "Manual"
            } else {
                "Automatic"
            }
            .to_string(),
        ),
        "release" => Expr::Text(wb_meta.effective_release().to_string()),
        "system" => Expr::Text(host_system_token().to_string()),
        "memavail" | "memused" | "totmem" | "timezone" => Expr::ErrorLit(CalcError::Na),
        _ => Expr::ErrorLit(CalcError::Value),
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

fn xlookup_values_match(
    needle: &EvaluatedCellValue,
    cand: &EvaluatedCellValue,
    wildcard: bool,
) -> bool {
    match (needle, cand) {
        (EvaluatedCellValue::Number(a), EvaluatedCellValue::Number(b)) => {
            (a - b).abs() <= 1e-12 * a.abs().max(b.abs()).max(1.0)
        }
        (EvaluatedCellValue::Boolean(a), EvaluatedCellValue::Boolean(b)) => a == b,
        (EvaluatedCellValue::Text(a), EvaluatedCellValue::Text(b)) => {
            if wildcard {
                super::formula_ast::wildcard_match_case_insensitive(a, b)
            } else {
                a.to_lowercase() == b.to_lowercase()
            }
        }
        (EvaluatedCellValue::Empty, EvaluatedCellValue::Empty) => true,
        _ => false,
    }
}

fn eval_xlookup_array_lit(
    wb: &WorkbookEngine,
    eval_wb: &EvaluatedWorkbook,
    spill_rects: &SpillRectMap,
    caller_sid: SheetId,
    caller_addr: CellAddr,
    args: &[Expr],
) -> EvaluatedCellValue {
    if args.len() < 3 || args.len() > 6 {
        return EvaluatedCellValue::Error(FormulaError::Value);
    }
    let needle = eval_scalar_arg(wb, eval_wb, spill_rects, caller_sid, caller_addr, &args[0]);
    if matches!(needle, EvaluatedCellValue::Error(_)) {
        return needle;
    }
    let lookup_mat =
        match eval_matrix_arg(wb, eval_wb, spill_rects, caller_sid, caller_addr, &args[1]) {
            Ok(m) => m,
            Err(e) => return EvaluatedCellValue::Error(FormulaError::from_calc_error(e)),
        };
    let return_mat =
        match eval_matrix_arg(wb, eval_wb, spill_rects, caller_sid, caller_addr, &args[2]) {
            Ok(m) => m,
            Err(e) => return EvaluatedCellValue::Error(FormulaError::from_calc_error(e)),
        };
    let lookup_vec: Vec<&EvaluatedCellValue> = lookup_mat.iter().flat_map(|r| r.iter()).collect();
    let return_vec: Vec<&EvaluatedCellValue> = return_mat.iter().flat_map(|r| r.iter()).collect();
    if lookup_vec.is_empty() || lookup_vec.len() != return_vec.len() {
        return EvaluatedCellValue::Error(FormulaError::Value);
    }
    let match_mode = args
        .get(4)
        .filter(|a| !matches!(a, Expr::Omitted))
        .and_then(|a| {
            eval_scalar_arg(wb, eval_wb, spill_rects, caller_sid, caller_addr, a).as_number()
        })
        .map_or(0i32, |n| n.trunc() as i32);
    let search_mode = args
        .get(5)
        .filter(|a| !matches!(a, Expr::Omitted))
        .and_then(|a| {
            eval_scalar_arg(wb, eval_wb, spill_rects, caller_sid, caller_addr, a).as_number()
        })
        .map_or(1i32, |n| n.trunc() as i32);

    let wildcard = match_mode == 2;
    let indices: Vec<usize> = if search_mode == -1 || search_mode == -2 {
        (0..lookup_vec.len()).rev().collect()
    } else {
        (0..lookup_vec.len()).collect()
    };
    for idx in indices {
        if xlookup_values_match(&needle, lookup_vec[idx], wildcard) {
            return return_vec[idx].clone();
        }
    }
    if let Some(fallback_expr) = args.get(3).filter(|a| !matches!(a, Expr::Omitted)) {
        eval_scalar_arg(
            wb,
            eval_wb,
            spill_rects,
            caller_sid,
            caller_addr,
            fallback_expr,
        )
    } else {
        EvaluatedCellValue::Error(FormulaError::Na)
    }
}

fn evaluated_value_to_expr(val: EvaluatedCellValue) -> Expr {
    match val {
        EvaluatedCellValue::Empty => Expr::Text(String::new()),
        EvaluatedCellValue::Number(n) => Expr::Number(n),
        EvaluatedCellValue::Text(s) => Expr::Text(s),
        EvaluatedCellValue::Boolean(b) => Expr::Bool(b),
        EvaluatedCellValue::Error(e) => Expr::ErrorLit(e.to_calc_error()),
    }
}

/// Evaluates `FILTERXML(xml, xpath)` arguments and returns a 1-column result matrix (`PD-271`).
pub(crate) fn eval_filterxml_matrix(
    wb: &WorkbookEngine,
    eval_wb: &EvaluatedWorkbook,
    spill_rects: &SpillRectMap,
    caller_sid: SheetId,
    caller_addr: CellAddr,
    args: &[Expr],
) -> Result<Vec<Vec<EvaluatedCellValue>>, CalcError> {
    if args.len() != 2 || matches!(args[0], Expr::Omitted) || matches!(args[1], Expr::Omitted) {
        return Err(CalcError::Value);
    }
    let xml_val = eval_scalar_arg(wb, eval_wb, spill_rects, caller_sid, caller_addr, &args[0]);
    let xml = match xml_val {
        EvaluatedCellValue::Error(e) => return Err(e.to_calc_error()),
        EvaluatedCellValue::Text(s) => s,
        _ => return Err(CalcError::Value),
    };
    let xpath_val = eval_scalar_arg(wb, eval_wb, spill_rects, caller_sid, caller_addr, &args[1]);
    let xpath = match xpath_val {
        EvaluatedCellValue::Error(e) => return Err(e.to_calc_error()),
        EvaluatedCellValue::Text(s) => s,
        _ => return Err(CalcError::Value),
    };
    super::filterxml::evaluate_filterxml(&xml, &xpath)
}
