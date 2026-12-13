//! Word-processor table formula evaluator (`=SUM(ABOVE)`, `=AVERAGE(LEFT)`, …).

#[derive(Clone, Copy)]
enum TableFormulaFunc {
    Sum,
    Average,
    Count,
    Max,
    Min,
    Product,
}

#[derive(Clone, Copy)]
enum TableFormulaDir {
    Above,
    Below,
    Left,
    Right,
}

fn parse_table_formula(text: &str) -> Option<(TableFormulaFunc, TableFormulaDir)> {
    let body = text.trim().strip_prefix('=')?.trim();
    let open = body.find('(')?;
    let func_raw = body[..open].trim();
    let arg_raw = body[open + 1..].trim().strip_suffix(')')?.trim();
    let func = if func_raw.eq_ignore_ascii_case("SUM") {
        TableFormulaFunc::Sum
    } else if func_raw.eq_ignore_ascii_case("AVERAGE") {
        TableFormulaFunc::Average
    } else if func_raw.eq_ignore_ascii_case("COUNT") {
        TableFormulaFunc::Count
    } else if func_raw.eq_ignore_ascii_case("MAX") {
        TableFormulaFunc::Max
    } else if func_raw.eq_ignore_ascii_case("MIN") {
        TableFormulaFunc::Min
    } else if func_raw.eq_ignore_ascii_case("PRODUCT") {
        TableFormulaFunc::Product
    } else {
        return None;
    };
    let dir = if arg_raw.eq_ignore_ascii_case("ABOVE") {
        TableFormulaDir::Above
    } else if arg_raw.eq_ignore_ascii_case("BELOW") {
        TableFormulaDir::Below
    } else if arg_raw.eq_ignore_ascii_case("LEFT") {
        TableFormulaDir::Left
    } else if arg_raw.eq_ignore_ascii_case("RIGHT") {
        TableFormulaDir::Right
    } else {
        return None;
    };
    Some((func, dir))
}

fn parse_table_number(text: &str) -> Option<f64> {
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return None;
    }
    let bytes = trimmed.as_bytes();
    if !bytes
        .iter()
        .any(|&b| b == b',' || b <= b' ' || !b.is_ascii())
    {
        return trimmed.parse::<f64>().ok().filter(|n| n.is_finite());
    }
    let mut stack = [0u8; 64];
    let mut len = 0usize;
    let mut overflow: Option<String> = None;
    for ch in trimmed.chars() {
        if ch == ',' || ch.is_whitespace() {
            continue;
        }
        if !ch.is_ascii() {
            return None;
        }
        if let Some(ref mut s) = overflow {
            s.push(ch);
        } else if len < stack.len() {
            stack[len] = ch as u8;
            len += 1;
        } else {
            let mut s = String::with_capacity(trimmed.len());
            s.push_str(std::str::from_utf8(&stack).unwrap_or(""));
            s.push(ch);
            overflow = Some(s);
        }
    }
    let slice = match overflow.as_deref() {
        Some(s) => s,
        None => {
            if len == 0 {
                return None;
            }
            std::str::from_utf8(&stack[..len]).ok()?
        }
    };
    slice.parse::<f64>().ok().filter(|n| n.is_finite())
}

/// Formats a computed table value: integers without a fraction, otherwise up to 10 decimals.
pub fn format_table_number(n: f64) -> String {
    if n.fract() == 0.0 && n.abs() < 1e15 {
        return format!("{}", n as i64);
    }
    let s = format!("{n:.10}");
    s.trim_end_matches('0').trim_end_matches('.').to_string()
}

fn fold_table_operands<'a, I: Iterator<Item = &'a str>>(func: TableFormulaFunc, cells: I) -> f64 {
    let mut count = 0usize;
    let mut sum = 0.0f64;
    let mut prod = 1.0f64;
    let mut extremum = match func {
        TableFormulaFunc::Max => f64::MIN,
        TableFormulaFunc::Min => f64::MAX,
        _ => 0.0,
    };
    for cell in cells {
        let Some(n) = parse_table_number(cell) else {
            continue;
        };
        count += 1;
        match func {
            TableFormulaFunc::Sum | TableFormulaFunc::Average => sum += n,
            TableFormulaFunc::Count => {}
            TableFormulaFunc::Max => extremum = extremum.max(n),
            TableFormulaFunc::Min => extremum = extremum.min(n),
            TableFormulaFunc::Product => prod *= n,
        }
    }
    if count == 0 {
        return 0.0;
    }
    match func {
        TableFormulaFunc::Sum => sum,
        TableFormulaFunc::Average => sum / count as f64,
        TableFormulaFunc::Count => count as f64,
        TableFormulaFunc::Max | TableFormulaFunc::Min => extremum,
        TableFormulaFunc::Product => prod,
    }
}

/// Cells one table's formulas may read in total (PD-262). A formula over `ABOVE` or `BELOW` reads a
/// whole column, so a long table of such formulas reads quadratically many cells; real tables stay far
/// below this (a 1,000-row running total reads half a million).
pub const MAX_TABLE_FORMULA_OPERANDS: usize = 4_000_000;

/// Replaces word-processor table formulas (`=SUM(ABOVE)`, `=AVERAGE(LEFT)`, … with SUM, AVERAGE,
/// COUNT, MAX, MIN, PRODUCT over ABOVE, BELOW, LEFT, RIGHT) by their computed values, row by row.
/// Non-numeric cells are skipped; unrecognized formulas are left as text, and so is every formula that
/// would read past the [`MAX_TABLE_FORMULA_OPERANDS`] budget of the table.
pub fn evaluate_table_formulas(rows: &mut [Vec<String>]) {
    let mut budget = MAX_TABLE_FORMULA_OPERANDS;
    for r in 0..rows.len() {
        for c in 0..rows[r].len() {
            let Some((func, dir)) = parse_table_formula(&rows[r][c]) else {
                continue;
            };
            let operands = match dir {
                TableFormulaDir::Above => r,
                TableFormulaDir::Below => rows.len() - r - 1,
                TableFormulaDir::Left => c,
                TableFormulaDir::Right => rows[r].len() - c - 1,
            };
            if operands > budget {
                continue;
            }
            budget -= operands;
            let value = match dir {
                TableFormulaDir::Above => fold_table_operands(
                    func,
                    (0..r).filter_map(|rr| rows[rr].get(c).map(String::as_str)),
                ),
                TableFormulaDir::Below => fold_table_operands(
                    func,
                    (r + 1..rows.len()).filter_map(|rr| rows[rr].get(c).map(String::as_str)),
                ),
                TableFormulaDir::Left => {
                    fold_table_operands(func, rows[r][..c].iter().map(String::as_str))
                }
                TableFormulaDir::Right => {
                    fold_table_operands(func, rows[r][c + 1..].iter().map(String::as_str))
                }
            };
            rows[r][c] = format_table_number(value);
        }
    }
}
