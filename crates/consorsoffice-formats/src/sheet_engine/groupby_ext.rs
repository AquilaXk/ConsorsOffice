//! `GROUPBY` and `PIVOTBY` dynamic-array evaluators with Fail-Closed row/cell bounds,
//! multi-column row/column fields, multi-function `HSTACK(SUM,COUNT)` vectors, `PERCENTOF`,
//! subtotals (`total_depth` -2..=2), sort order, and filter arrays.

use std::cmp::Ordering;
use std::collections::BTreeMap;

use super::formula_ast::{canonical_f64_order_bits, CalcError, Expr, SheetId};
use super::types::EvaluatedCellValue;

const MAX_GROUPBY_OUTPUT_CELLS: usize = 100_000;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum AggKind {
    Sum,
    Count,
    CountA,
    Average,
    Min,
    Max,
    PercentOf,
    Product,
    Median,
}

impl AggKind {
    fn parse(name: &str) -> Option<Self> {
        let bare = name
            .trim()
            .strip_prefix("_xleta.")
            .or_else(|| name.trim().strip_prefix("_XLETA."))
            .unwrap_or(name.trim());
        match bare.to_ascii_uppercase().as_str() {
            "SUM" => Some(Self::Sum),
            "COUNT" => Some(Self::Count),
            "COUNTA" => Some(Self::CountA),
            "AVERAGE" => Some(Self::Average),
            "MIN" => Some(Self::Min),
            "MAX" => Some(Self::Max),
            "PERCENTOF" => Some(Self::PercentOf),
            "PRODUCT" => Some(Self::Product),
            "MEDIAN" => Some(Self::Median),
            _ => None,
        }
    }

    fn apply(self, vals: &[EvaluatedCellValue], grand_sum: f64) -> EvaluatedCellValue {
        let mut nums = Vec::new();
        let mut non_empty = 0usize;
        for v in vals {
            match v {
                EvaluatedCellValue::Number(n) if n.is_finite() => {
                    nums.push(*n);
                    non_empty += 1;
                }
                EvaluatedCellValue::Error(e) => return EvaluatedCellValue::Error(*e),
                EvaluatedCellValue::Empty => {}
                _ => non_empty += 1,
            }
        }
        match self {
            Self::Sum => EvaluatedCellValue::Number(nums.iter().sum()),
            Self::Count => EvaluatedCellValue::Number(nums.len() as f64),
            Self::CountA => EvaluatedCellValue::Number(non_empty as f64),
            Self::Average => {
                if nums.is_empty() {
                    EvaluatedCellValue::Error(super::types::FormulaError::DivByZero)
                } else {
                    EvaluatedCellValue::Number(nums.iter().sum::<f64>() / nums.len() as f64)
                }
            }
            Self::Min => {
                let m = nums.iter().copied().fold(f64::INFINITY, f64::min);
                EvaluatedCellValue::Number(if m.is_finite() { m } else { 0.0 })
            }
            Self::Max => {
                let m = nums.iter().copied().fold(f64::NEG_INFINITY, f64::max);
                EvaluatedCellValue::Number(if m.is_finite() { m } else { 0.0 })
            }
            Self::PercentOf => {
                let s: f64 = nums.iter().sum();
                if grand_sum == 0.0 {
                    EvaluatedCellValue::Error(super::types::FormulaError::DivByZero)
                } else {
                    EvaluatedCellValue::Number(s / grand_sum)
                }
            }
            Self::Product => {
                if nums.is_empty() {
                    EvaluatedCellValue::Number(0.0)
                } else {
                    EvaluatedCellValue::Number(nums.iter().product())
                }
            }
            Self::Median => {
                if nums.is_empty() {
                    EvaluatedCellValue::Error(super::types::FormulaError::Num)
                } else {
                    nums.sort_by_key(|&x| canonical_f64_order_bits(x));
                    let mid = nums.len() / 2;
                    let med = if nums.len() % 2 == 1 {
                        nums[mid]
                    } else {
                        (nums[mid - 1] + nums[mid]) / 2.0
                    };
                    EvaluatedCellValue::Number(med)
                }
            }
        }
    }
}

fn parse_agg_funcs(expr: &Expr) -> Result<Vec<AggKind>, CalcError> {
    match expr {
        Expr::Paren(inner) => parse_agg_funcs(inner),
        Expr::NamedRef(name) => AggKind::parse(name)
            .map(|k| vec![k])
            .ok_or(CalcError::Value),
        Expr::Call(name, args) if name.eq_ignore_ascii_case("HSTACK") => {
            if args.is_empty() {
                return Err(CalcError::Value);
            }
            let mut out = Vec::with_capacity(args.len());
            for a in args {
                out.extend(parse_agg_funcs(a)?);
            }
            Ok(out)
        }
        _ => Err(CalcError::Value),
    }
}

#[derive(Debug, Clone, PartialEq)]
struct KeyCell(EvaluatedCellValue);

impl Eq for KeyCell {}

impl Ord for KeyCell {
    fn cmp(&self, other: &Self) -> Ordering {
        cmp_eval_val(&self.0, &other.0)
    }
}

impl PartialOrd for KeyCell {
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}

fn cmp_eval_val(a: &EvaluatedCellValue, b: &EvaluatedCellValue) -> Ordering {
    let rank = |v: &EvaluatedCellValue| -> u8 {
        match v {
            EvaluatedCellValue::Number(_) => 0,
            EvaluatedCellValue::Text(_) => 1,
            EvaluatedCellValue::Boolean(_) => 2,
            EvaluatedCellValue::Error(_) => 3,
            EvaluatedCellValue::Empty => 4,
        }
    };
    let ra = rank(a);
    let rb = rank(b);
    if ra != rb {
        return ra.cmp(&rb);
    }
    match (a, b) {
        (EvaluatedCellValue::Number(x), EvaluatedCellValue::Number(y)) => {
            canonical_f64_order_bits(*x).cmp(&canonical_f64_order_bits(*y))
        }
        (EvaluatedCellValue::Text(x), EvaluatedCellValue::Text(y)) => x
            .to_lowercase()
            .cmp(&y.to_lowercase())
            .then_with(|| x.cmp(y)),
        (EvaluatedCellValue::Boolean(x), EvaluatedCellValue::Boolean(y)) => x.cmp(y),
        _ => Ordering::Equal,
    }
}

fn eval_int_opt(val: Option<&EvaluatedCellValue>, default: i32) -> Result<i32, CalcError> {
    match val {
        None | Some(EvaluatedCellValue::Empty) => Ok(default),
        Some(EvaluatedCellValue::Number(n)) if n.is_finite() => Ok(n.trunc() as i32),
        Some(EvaluatedCellValue::Error(e)) => Err(e.to_calc_error()),
        _ => Err(CalcError::Value),
    }
}

fn detect_auto_header(rf: &[Vec<EvaluatedCellValue>], vf: &[Vec<EvaluatedCellValue>]) -> bool {
    if rf.len() < 2 || vf.len() < 2 {
        return false;
    }
    let first_val_is_text = vf[0]
        .iter()
        .all(|v| matches!(v, EvaluatedCellValue::Text(_)));
    let second_val_is_num = vf[1]
        .iter()
        .any(|v| matches!(v, EvaluatedCellValue::Number(_)));
    first_val_is_text && second_val_is_num
}

fn filter_truthy(v: &EvaluatedCellValue) -> bool {
    match v {
        EvaluatedCellValue::Boolean(b) => *b,
        EvaluatedCellValue::Number(n) => *n != 0.0 && n.is_finite(),
        _ => false,
    }
}

fn validate_rect_matrix(m: &[Vec<EvaluatedCellValue>]) -> Result<usize, CalcError> {
    if m.is_empty() {
        return Err(CalcError::Value);
    }
    let cols = m[0].len();
    if cols == 0 || m.iter().any(|row| row.len() != cols) {
        return Err(CalcError::Value);
    }
    Ok(cols)
}

/// Evaluates `GROUPBY(row_fields, values, function, [field_headers], [total_depth], [sort_order], [filter_array])`.
pub(crate) fn evaluate_groupby<FMat, FScalar>(
    args: &[Expr],
    caller_sid: SheetId,
    eval_matrix: &mut FMat,
    eval_scalar: &mut FScalar,
) -> Result<Vec<Vec<EvaluatedCellValue>>, CalcError>
where
    FMat: FnMut(&Expr, SheetId) -> Result<Vec<Vec<EvaluatedCellValue>>, CalcError>,
    FScalar: FnMut(&Expr, SheetId) -> EvaluatedCellValue,
{
    if args.len() < 3 || args.len() > 8 {
        return Err(CalcError::Value);
    }
    let rf = eval_matrix(&args[0], caller_sid)?;
    let vf = eval_matrix(&args[1], caller_sid)?;
    let rf_cols = validate_rect_matrix(&rf)?;
    let vf_cols = validate_rect_matrix(&vf)?;
    if rf.len() != vf.len() {
        return Err(CalcError::Value);
    }
    let funcs = parse_agg_funcs(&args[2])?;

    let hdr_opt = args.get(3).filter(|a| !matches!(a, Expr::Omitted));
    let field_headers = match hdr_opt {
        None => None,
        Some(e) => {
            let v = eval_int_opt(Some(&eval_scalar(e, caller_sid)), 0)?;
            if !(0..=3).contains(&v) {
                return Err(CalcError::Value);
            }
            Some(v)
        }
    };
    let tot_opt = args.get(4).filter(|a| !matches!(a, Expr::Omitted));
    let total_depth = match tot_opt {
        None => 1,
        Some(e) => {
            let v = eval_int_opt(Some(&eval_scalar(e, caller_sid)), 1)?;
            if !(-2..=2).contains(&v) {
                return Err(CalcError::Value);
            }
            v
        }
    };

    let out_val_cols = vf_cols.checked_mul(funcs.len()).ok_or(CalcError::Num)?;
    let total_out_cols = rf_cols.checked_add(out_val_cols).ok_or(CalcError::Num)?;
    if total_out_cols == 0 || total_out_cols > MAX_GROUPBY_OUTPUT_CELLS {
        return Err(CalcError::Num);
    }

    let sort_opt = args.get(5).filter(|a| !matches!(a, Expr::Omitted));
    let sort_col: Option<i32> = match sort_opt {
        None => None,
        Some(e) => {
            let v = eval_int_opt(Some(&eval_scalar(e, caller_sid)), 0)?;
            if v == 0 || v.unsigned_abs() as usize > total_out_cols {
                return Err(CalcError::Value);
            }
            Some(v)
        }
    };

    let filter_mat: Option<Vec<Vec<EvaluatedCellValue>>> =
        match args.get(6).filter(|a| !matches!(a, Expr::Omitted)) {
            None => None,
            Some(e) => {
                let m = eval_matrix(e, caller_sid)?;
                let _ = validate_rect_matrix(&m)?;
                if m.len() != rf.len() {
                    return Err(CalcError::Value);
                }
                Some(m)
            }
        };

    let (source_has_header, show_headers, generate_headers) = match field_headers {
        None => (detect_auto_header(&rf, &vf), false, false),
        Some(0) => (false, false, false),
        Some(1) => (true, false, false),
        Some(2) => (false, true, true),
        Some(3) => (true, true, false),
        _ => return Err(CalcError::Value),
    };

    let data_start = usize::from(source_has_header);
    let mut header_row: Option<Vec<EvaluatedCellValue>> = None;
    if show_headers {
        let mut h = Vec::with_capacity(total_out_cols);
        if generate_headers {
            for i in 0..rf_cols {
                h.push(EvaluatedCellValue::Text(format!("Row Field {}", i + 1)));
            }
            for i in 0..out_val_cols {
                h.push(EvaluatedCellValue::Text(format!("Value {}", i + 1)));
            }
        } else {
            for cell in rf[0].iter().take(rf_cols) {
                h.push(cell.clone());
            }
            for cell in vf[0].iter().take(vf_cols) {
                for _ in &funcs {
                    h.push(cell.clone());
                }
            }
        }
        header_row = Some(h);
    }

    // Group rows by full key
    let mut groups: BTreeMap<Vec<KeyCell>, Vec<Vec<EvaluatedCellValue>>> = BTreeMap::new();
    let mut all_vals_per_col: Vec<Vec<EvaluatedCellValue>> = vec![Vec::new(); vf_cols];

    for r in data_start..rf.len() {
        if let Some(ref fm) = filter_mat {
            if !fm[r].first().is_some_and(filter_truthy) {
                continue;
            }
        }
        let key: Vec<KeyCell> = rf[r].iter().cloned().map(KeyCell).collect();
        let entry = groups
            .entry(key)
            .or_insert_with(|| vec![Vec::new(); vf_cols]);
        for c in 0..vf_cols {
            let v = vf[r][c].clone();
            entry[c].push(v.clone());
            all_vals_per_col[c].push(v);
        }
    }

    let grand_sums: Vec<f64> = all_vals_per_col
        .iter()
        .map(|col| {
            col.iter()
                .filter_map(|v| match v {
                    EvaluatedCellValue::Number(n) if n.is_finite() => Some(*n),
                    _ => None,
                })
                .sum()
        })
        .collect();

    let eval_agg_row = |per_col: &[Vec<EvaluatedCellValue>]| -> Vec<EvaluatedCellValue> {
        let mut res = Vec::with_capacity(out_val_cols);
        for c in 0..vf_cols {
            for &func in &funcs {
                res.push(func.apply(&per_col[c], grand_sums[c]));
            }
        }
        res
    };

    // Enforce output cell budget BEFORE materializing data/subtotal/output rows.
    let max_subtotals = if total_depth.abs() == 2 && rf_cols >= 2 {
        groups.len()
    } else {
        0
    };
    let est_out_rows = usize::from(show_headers)
        .saturating_add(groups.len())
        .saturating_add(max_subtotals)
        .saturating_add(usize::from(total_depth != 0));
    if est_out_rows
        .checked_mul(total_out_cols)
        .is_none_or(|cells| cells > MAX_GROUPBY_OUTPUT_CELLS)
    {
        return Err(CalcError::Num);
    }

    // Materialize data rows
    let mut data_rows: Vec<(Vec<KeyCell>, Vec<EvaluatedCellValue>)> = groups
        .into_iter()
        .map(|(k, cols)| {
            let mut row = Vec::with_capacity(total_out_cols);
            for kc in &k {
                row.push(kc.0.clone());
            }
            row.extend(eval_agg_row(&cols));
            (k, row)
        })
        .collect();

    // Sort data rows if sort_col specified
    if let Some(sc) = sort_col {
        let idx = (sc.unsigned_abs() as usize) - 1;
        let desc = sc < 0;
        data_rows.sort_by(|a, b| {
            let ord = cmp_eval_val(&a.1[idx], &b.1[idx]);
            if desc {
                ord.reverse()
            } else {
                ord
            }
        });
    }

    // Build grand total row
    let mut total_row = Vec::with_capacity(total_out_cols);
    total_row.push(EvaluatedCellValue::Text("Total".to_string()));
    for _ in 1..rf_cols {
        total_row.push(EvaluatedCellValue::Text(String::new()));
    }
    total_row.extend(eval_agg_row(&all_vals_per_col));

    // Helper for subtotals when |total_depth| == 2 and rf_cols >= 2
    let make_subtotal = |prefix_key: &KeyCell| -> Vec<EvaluatedCellValue> {
        let mut sub_cols: Vec<Vec<EvaluatedCellValue>> = vec![Vec::new(); vf_cols];
        for r in data_start..rf.len() {
            if let Some(ref fm) = filter_mat {
                if !fm[r].first().is_some_and(filter_truthy) {
                    continue;
                }
            }
            if KeyCell(rf[r][0].clone()) == *prefix_key {
                for c in 0..vf_cols {
                    sub_cols[c].push(vf[r][c].clone());
                }
            }
        }
        let mut row = Vec::with_capacity(total_out_cols);
        row.push(prefix_key.0.clone());
        for _ in 1..rf_cols {
            row.push(EvaluatedCellValue::Text(String::new()));
        }
        row.extend(eval_agg_row(&sub_cols));
        row
    };

    let mut out: Vec<Vec<EvaluatedCellValue>> = Vec::new();
    if let Some(h) = header_row {
        out.push(h);
    }

    if total_depth < 0 {
        out.push(total_row.clone());
    }

    if total_depth.abs() == 2 && rf_cols >= 2 {
        // Group consecutive rows by first key column
        let mut idx = 0usize;
        while idx < data_rows.len() {
            let pkey = data_rows[idx].0[0].clone();
            let start = idx;
            while idx < data_rows.len() && data_rows[idx].0[0] == pkey {
                idx += 1;
            }
            if total_depth == -2 {
                out.push(make_subtotal(&pkey));
            }
            for item in &data_rows[start..idx] {
                out.push(item.1.clone());
            }
            if total_depth == 2 {
                out.push(make_subtotal(&pkey));
            }
        }
    } else {
        for (_, row) in data_rows {
            out.push(row);
        }
    }

    if total_depth > 0 {
        out.push(total_row);
    }

    if out.len().saturating_mul(total_out_cols) > MAX_GROUPBY_OUTPUT_CELLS {
        return Err(CalcError::Num);
    }
    Ok(out)
}

/// Evaluates `PIVOTBY(row_fields, col_fields, values, function, [field_headers], [row_total_depth], [row_sort_order], [col_total_depth], [col_sort_order], [filter_array])`.
pub(crate) fn evaluate_pivotby<FMat, FScalar>(
    args: &[Expr],
    caller_sid: SheetId,
    eval_matrix: &mut FMat,
    eval_scalar: &mut FScalar,
) -> Result<Vec<Vec<EvaluatedCellValue>>, CalcError>
where
    FMat: FnMut(&Expr, SheetId) -> Result<Vec<Vec<EvaluatedCellValue>>, CalcError>,
    FScalar: FnMut(&Expr, SheetId) -> EvaluatedCellValue,
{
    if args.len() < 4 || args.len() > 11 {
        return Err(CalcError::Value);
    }
    let rf = eval_matrix(&args[0], caller_sid)?;
    let cf = eval_matrix(&args[1], caller_sid)?;
    let vf = eval_matrix(&args[2], caller_sid)?;
    let rf_cols = validate_rect_matrix(&rf)?;
    let cf_cols = validate_rect_matrix(&cf)?;
    let vf_cols = validate_rect_matrix(&vf)?;
    if rf.len() != cf.len() || rf.len() != vf.len() {
        return Err(CalcError::Value);
    }
    let funcs = parse_agg_funcs(&args[3])?;
    if funcs.len() != 1 || vf_cols != 1 {
        return Err(CalcError::Value);
    }
    let func = funcs[0];

    let hdr_opt = args.get(4).filter(|a| !matches!(a, Expr::Omitted));
    let field_headers = match hdr_opt {
        None => None,
        Some(e) => {
            let v = eval_int_opt(Some(&eval_scalar(e, caller_sid)), 0)?;
            if !(0..=3).contains(&v) {
                return Err(CalcError::Value);
            }
            Some(v)
        }
    };
    let row_total_depth = match args.get(5).filter(|a| !matches!(a, Expr::Omitted)) {
        None => 1,
        Some(e) => {
            let v = eval_int_opt(Some(&eval_scalar(e, caller_sid)), 1)?;
            if !(-2..=2).contains(&v) {
                return Err(CalcError::Value);
            }
            v
        }
    };
    let _row_sort = args.get(6).filter(|a| !matches!(a, Expr::Omitted));
    let col_total_depth = match args.get(7).filter(|a| !matches!(a, Expr::Omitted)) {
        None => 1,
        Some(e) => {
            let v = eval_int_opt(Some(&eval_scalar(e, caller_sid)), 1)?;
            if !(-2..=2).contains(&v) {
                return Err(CalcError::Value);
            }
            v
        }
    };
    let _col_sort = args.get(8).filter(|a| !matches!(a, Expr::Omitted));
    let filter_mat: Option<Vec<Vec<EvaluatedCellValue>>> =
        match args.get(9).filter(|a| !matches!(a, Expr::Omitted)) {
            None => None,
            Some(e) => {
                let m = eval_matrix(e, caller_sid)?;
                let _ = validate_rect_matrix(&m)?;
                if m.len() != rf.len() {
                    return Err(CalcError::Value);
                }
                Some(m)
            }
        };

    let (source_has_header, show_row_headers) = match field_headers {
        None => (detect_auto_header(&rf, &vf), false),
        Some(0) => (false, false),
        Some(1) => (true, false),
        Some(2) => (false, false),
        Some(3) => (true, true),
        _ => return Err(CalcError::Value),
    };
    let data_start = usize::from(source_has_header);

    let mut row_keys_set: BTreeMap<Vec<KeyCell>, ()> = BTreeMap::new();
    let mut col_keys_set: BTreeMap<Vec<KeyCell>, ()> = BTreeMap::new();
    let mut buckets: BTreeMap<(Vec<KeyCell>, Vec<KeyCell>), Vec<EvaluatedCellValue>> =
        BTreeMap::new();
    let mut row_buckets: BTreeMap<Vec<KeyCell>, Vec<EvaluatedCellValue>> = BTreeMap::new();
    let mut col_buckets: BTreeMap<Vec<KeyCell>, Vec<EvaluatedCellValue>> = BTreeMap::new();
    let mut all_vals: Vec<EvaluatedCellValue> = Vec::new();

    for r in data_start..rf.len() {
        if let Some(ref fm) = filter_mat {
            if !fm[r].first().is_some_and(filter_truthy) {
                continue;
            }
        }
        let rk: Vec<KeyCell> = rf[r].iter().cloned().map(KeyCell).collect();
        let ck: Vec<KeyCell> = cf[r].iter().cloned().map(KeyCell).collect();
        let v = vf[r][0].clone();
        row_keys_set.insert(rk.clone(), ());
        col_keys_set.insert(ck.clone(), ());
        buckets
            .entry((rk.clone(), ck.clone()))
            .or_default()
            .push(v.clone());
        row_buckets.entry(rk).or_default().push(v.clone());
        col_buckets.entry(ck).or_default().push(v.clone());
        all_vals.push(v);
    }

    let grand_sum: f64 = all_vals
        .iter()
        .filter_map(|v| match v {
            EvaluatedCellValue::Number(n) if n.is_finite() => Some(*n),
            _ => None,
        })
        .sum();

    let row_keys: Vec<Vec<KeyCell>> = row_keys_set.into_keys().collect();
    let col_keys: Vec<Vec<KeyCell>> = col_keys_set.into_keys().collect();

    let has_col_total = col_total_depth != 0;
    let col_total_left = col_total_depth < 0;
    let total_out_cols = rf_cols
        .checked_add(col_keys.len())
        .and_then(|v| v.checked_add(usize::from(has_col_total)))
        .ok_or(CalcError::Num)?;
    let total_out_rows = cf_cols
        .checked_add(row_keys.len())
        .and_then(|v| v.checked_add(usize::from(row_total_depth != 0)))
        .ok_or(CalcError::Num)?;
    if total_out_rows
        .checked_mul(total_out_cols)
        .is_none_or(|cells| cells > MAX_GROUPBY_OUTPUT_CELLS)
    {
        return Err(CalcError::Num);
    }

    let mut out: Vec<Vec<EvaluatedCellValue>> = Vec::with_capacity(total_out_rows);

    // Header rows (one per col_field level)
    for level in 0..cf_cols {
        let mut hrow = Vec::with_capacity(total_out_cols);
        for cell in rf[0].iter().take(rf_cols) {
            if level + 1 == cf_cols && show_row_headers {
                hrow.push(cell.clone());
            } else {
                hrow.push(EvaluatedCellValue::Number(0.0));
            }
        }
        if has_col_total && col_total_left {
            hrow.push(if level == 0 {
                EvaluatedCellValue::Text("Total".to_string())
            } else {
                EvaluatedCellValue::Number(0.0)
            });
        }
        for ck in &col_keys {
            hrow.push(ck[level].0.clone());
        }
        if has_col_total && !col_total_left {
            hrow.push(if level == 0 {
                EvaluatedCellValue::Text("Total".to_string())
            } else {
                EvaluatedCellValue::Number(0.0)
            });
        }
        out.push(hrow);
    }

    let build_grand_row = || -> Vec<EvaluatedCellValue> {
        let mut row = Vec::with_capacity(total_out_cols);
        row.push(EvaluatedCellValue::Text("Total".to_string()));
        for _ in 1..rf_cols {
            row.push(EvaluatedCellValue::Text(String::new()));
        }
        let grand_val = func.apply(&all_vals, grand_sum);
        if has_col_total && col_total_left {
            row.push(grand_val.clone());
        }
        for ck in &col_keys {
            let vals = col_buckets.get(ck).map_or(&[][..], Vec::as_slice);
            row.push(func.apply(vals, grand_sum));
        }
        if has_col_total && !col_total_left {
            row.push(grand_val);
        }
        row
    };

    if row_total_depth < 0 {
        out.push(build_grand_row());
    }

    for rk in &row_keys {
        let mut row = Vec::with_capacity(total_out_cols);
        for kc in rk {
            row.push(kc.0.clone());
        }
        let r_tot = func.apply(
            row_buckets.get(rk).map_or(&[][..], Vec::as_slice),
            grand_sum,
        );
        if has_col_total && col_total_left {
            row.push(r_tot.clone());
        }
        for ck in &col_keys {
            if let Some(vals) = buckets.get(&(rk.clone(), ck.clone())) {
                row.push(func.apply(vals, grand_sum));
            } else {
                row.push(EvaluatedCellValue::Number(0.0));
            }
        }
        if has_col_total && !col_total_left {
            row.push(r_tot);
        }
        out.push(row);
    }

    if row_total_depth > 0 {
        out.push(build_grand_row());
    }

    Ok(out)
}
