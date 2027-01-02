//! Track P-A consistent Korean accounting number normalizer and formula relative-row shifter
//! shared between `sheet_engine::oss_backend` and `consorsoffice-app` vector operations.

use crate::sheet_engine::format_general_number;

const CURRENCY_PREFIXES: [&str; 8] = ["₩", "$", "€", "£", "¥", "KRW", "USD", "EUR"];
const CURRENCY_SUFFIXES: [&str; 4] = ["₩", "$", "KRW", "USD"];
const KR_UNITS: [(&str, f64); 9] = [
    ("백만원", 1_000_000.0),
    ("억원", 100_000_000.0),
    ("천원", 1_000.0),
    ("만원", 10_000.0),
    ("백만", 1_000_000.0),
    ("억", 100_000_000.0),
    ("천", 1_000.0),
    ("만", 10_000.0),
    ("원", 1.0),
];

fn strip_currency_prefixes(mut s: String) -> String {
    loop {
        let mut changed = false;
        for prefix in CURRENCY_PREFIXES {
            if let Some(rest) = s.strip_prefix(prefix) {
                s = rest.trim().to_string();
                changed = true;
                break;
            }
        }
        if !changed {
            return s;
        }
    }
}

fn strip_currency_suffixes(mut s: String) -> String {
    loop {
        let mut changed = false;
        for suffix in CURRENCY_SUFFIXES {
            if let Some(rest) = s.strip_suffix(suffix) {
                s = rest.trim().to_string();
                changed = true;
                break;
            }
        }
        if !changed {
            return s;
        }
    }
}

fn strip_kr_unit_suffix(s: &str) -> (String, Option<f64>) {
    for (suffix, scale) in KR_UNITS {
        if let Some(rest) = s.strip_suffix(suffix) {
            return (rest.trim().to_string(), Some(scale));
        }
    }
    (s.to_string(), None)
}

/// Normalizes Korean/accounting currency and unit strings (e.g. `"₩(1,200)"`, `"(₩1,200)"`,
/// `"12.5천"`, `"₩(12.5)천"`, `"▲₩50천"`, `"3.5백만원"`, `"12.5%"`) into canonical numeric text.
///
/// Fails closed on empty strings, bare currency/unit tokens (`"₩()"`, `"천"`), or non-finite
/// values. Percentage inputs are converted to decimal ratios and are NOT divided by `target_unit`.
pub fn normalize_number_clean_kr(
    raw: &str,
    target_unit: Option<&str>,
) -> Result<String, &'static str> {
    let mut s = raw.trim().to_string();
    if s.is_empty() {
        return Err("빈 숫자입니다.");
    }

    let mut neg = false;
    let mut unit_scale = 1.0_f64;
    let mut unit_seen = false;

    // Strip leading Korean accounting triangle markers first (`△1,200`, `▲₩50천`).
    if let Some(rest) = s.strip_prefix('△').or_else(|| s.strip_prefix('▲')) {
        neg = true;
        s = rest.trim().to_string();
    }

    // Peel outer currency prefixes/suffixes and trailing Korean unit suffixes BEFORE checking
    // accounting parentheses so `₩(1,200)`, `KRW (1,200)`, `₩(1,200)원`, `(1,200)천`, and
    // `₩(12.5)천` are all normalized identically.
    s = strip_currency_prefixes(s);
    s = strip_currency_suffixes(s);
    if !unit_seen {
        let (stripped, scale_opt) = strip_kr_unit_suffix(&s);
        if let Some(scale) = scale_opt {
            s = stripped;
            unit_scale = scale;
            unit_seen = true;
        }
    }
    s = strip_currency_suffixes(s);

    // Accounting parentheses: `(1,200)`, `(₩1,200)`, `(12.5천)`, `(12.5%)`.
    if s.starts_with('(') && s.ends_with(')') {
        if s.len() < 3 {
            return Err("숫자로 변환할 수 없는 값입니다.");
        }
        neg = true;
        s = s[1..s.len() - 1].trim().to_string();
    }

    // Also allow accounting triangle inside parentheses or after currency (`₩△1,200`).
    if let Some(rest) = s.strip_prefix('△').or_else(|| s.strip_prefix('▲')) {
        neg = true;
        s = rest.trim().to_string();
    }

    let is_pct = s.ends_with('%');
    if is_pct {
        s.pop();
        s = s.trim().to_string();
    }

    // Strip inner currency/unit wrappers (e.g. `(₩1,200)`, `₩(12.5천)`).
    s = strip_currency_prefixes(s);
    s = strip_currency_suffixes(s);
    if !unit_seen {
        let (stripped, scale_opt) = strip_kr_unit_suffix(&s);
        if let Some(scale) = scale_opt {
            s = stripped;
            unit_scale = scale;
            unit_seen = true;
        }
    }
    let _ = unit_seen;
    s = strip_currency_suffixes(s);

    let cleaned: String = s
        .chars()
        .filter(|&c| c != ',' && !c.is_whitespace())
        .collect();
    if cleaned.is_empty() {
        return Err("숫자로 변환할 수 없는 값입니다.");
    }
    let Ok(mut val) = cleaned.parse::<f64>() else {
        return Err("숫자로 변환할 수 없는 값입니다.");
    };
    if !val.is_finite() {
        return Err("유한한 숫자가 아닙니다.");
    }
    val *= unit_scale;
    if !is_pct {
        if let Some(unit) = target_unit {
            let divisor = match unit {
                "thousand" => 1_000.0,
                "million" => 1_000_000.0,
                "hundred_million" => 100_000_000.0,
                _ => 1.0,
            };
            val /= divisor;
        }
    }
    if neg {
        val = -val.abs();
    }
    if is_pct {
        val /= 100.0;
    }
    if !val.is_finite() {
        return Err("유한한 숫자가 아닙니다.");
    }
    if val == 0.0 {
        val = 0.0;
    }
    Ok(format_general_number(val))
}

/// Shifts relative row numbers inside an A1 spreadsheet formula string by `delta_row`, preserving:
/// - string literals (`"A1"`, with `""` escapes),
/// - quoted sheet qualifiers (`'Sheet 2'!E2`, `'매출내역'!E3`),
/// - absolute row references (`$C$2`, `D$5`), and
/// - function identifiers containing digits (`LOG10(...)`, `ATAN2(...)`).
pub fn shift_formula_relative_rows(formula: &str, delta_row: i64) -> String {
    if delta_row == 0 || !formula.starts_with('=') {
        return formula.to_string();
    }

    let bytes = formula.as_bytes();
    let len = bytes.len();
    let mut out = String::with_capacity(len + 16);
    let mut i = 0usize;

    while i < len {
        let b = bytes[i];
        // Preserve double-quoted string literals verbatim (including doubled `""` escapes).
        if b == b'"' {
            let start = i;
            i += 1;
            while i < len {
                if bytes[i] == b'"' {
                    i += 1;
                    if i < len && bytes[i] == b'"' {
                        i += 1;
                        continue;
                    }
                    break;
                }
                i += 1;
            }
            out.push_str(&formula[start..i]);
            continue;
        }

        // Preserve single-quoted sheet names verbatim (`'Sheet 2'!`, `'매출내역'!`).
        if b == b'\'' {
            let start = i;
            i += 1;
            while i < len {
                if bytes[i] == b'\'' {
                    i += 1;
                    if i < len && bytes[i] == b'\'' {
                        i += 1;
                        continue;
                    }
                    break;
                }
                i += 1;
            }
            out.push_str(&formula[start..i]);
            continue;
        }

        // Candidate A1 cell reference: optional `$`, 1..=3 ASCII letters, optional `$`, 1..=7 digits.
        let prev_is_ident = if i == 0 {
            false
        } else {
            let p = bytes[i - 1];
            p.is_ascii_alphanumeric() || p == b'_' || p == b'.'
        };
        if !prev_is_ident && (b == b'$' || b.is_ascii_alphabetic()) {
            if let Some((end_idx, col_part, row_abs, row_num)) = parse_cell_ref_token(formula, i) {
                let next_byte = bytes.get(end_idx).copied();
                // Do not treat function names (e.g. `LOG10(`), unquoted sheet names (`Sheet2!`),
                // or identifiers (`A1_total`, `A1.foo`) as cell references.
                let followed_by_disqualifier = matches!(
                    next_byte,
                    Some(b'(' | b'!' | b'_' | b'.') | Some(b'A'..=b'Z') | Some(b'a'..=b'z')
                );
                if !followed_by_disqualifier {
                    out.push_str(col_part);
                    if row_abs {
                        out.push('$');
                        out.push_str(&row_num.to_string());
                    } else {
                        let shifted = (i64::from(row_num) + delta_row).clamp(1, 1_048_576);
                        out.push_str(&shifted.to_string());
                    }
                    i = end_idx;
                    continue;
                }
            }
        }

        // Advance one full UTF-8 character.
        if let Some(ch) = formula[i..].chars().next() {
            out.push(ch);
            i += ch.len_utf8();
        } else {
            break;
        }
    }

    out
}

fn parse_cell_ref_token(formula: &str, start: usize) -> Option<(usize, &str, bool, u32)> {
    let bytes = formula.as_bytes();
    let len = bytes.len();
    let mut pos = start;

    if pos < len && bytes[pos] == b'$' {
        pos += 1;
    }
    let col_start = pos;
    let mut col_val: u32 = 0;
    while pos < len && bytes[pos].is_ascii_alphabetic() {
        let d = u32::from(bytes[pos].to_ascii_uppercase() - b'A') + 1;
        col_val = col_val.checked_mul(26)?.checked_add(d)?;
        pos += 1;
        if pos - col_start > 3 {
            return None;
        }
    }
    if pos == col_start || col_val == 0 || col_val > 16_384 {
        return None;
    }
    let col_part = &formula[start..pos];

    let row_abs = if pos < len && bytes[pos] == b'$' {
        pos += 1;
        true
    } else {
        false
    };
    let row_start = pos;
    while pos < len && bytes[pos].is_ascii_digit() {
        pos += 1;
        if pos - row_start > 7 {
            return None;
        }
    }
    if pos == row_start {
        return None;
    }
    let row_num = formula[row_start..pos].parse::<u32>().ok()?;
    if row_num == 0 || row_num > 1_048_576 {
        return None;
    }
    Some((pos, col_part, row_abs, row_num))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalize_number_clean_kr_handles_track_pa_cases_and_fails_closed() {
        let cases = [
            ("₩(1,200)", None, "-1200"),
            ("₩ (1,200)", None, "-1200"),
            ("(₩1,200)", None, "-1200"),
            ("KRW (1,200)", None, "-1200"),
            ("₩(1,200)원", None, "-1200"),
            ("12.5천", None, "12500"),
            ("12.5천원", None, "12500"),
            ("₩(12.5천)", None, "-12500"),
            ("₩(12.5)천", None, "-12500"),
            ("(1,200)천", None, "-1200000"),
            ("△1,200", None, "-1200"),
            ("▲₩50천", None, "-50000"),
            ("3.5백만원", None, "3500000"),
            ("2억", None, "200000000"),
            ("12.5%", None, "0.125"),
            ("(12.5%)", None, "-0.125"),
            ("12.5%", Some("thousand"), "0.125"),
            ("5,000,000원", Some("million"), "5"),
            ("250,000", Some("thousand"), "250"),
            ("1,200 KRW", None, "1200"),
        ];
        for (input, unit, expected) in cases {
            let actual = normalize_number_clean_kr(input, unit)
                .unwrap_or_else(|err| panic!("failed on {input}: {err}"));
            assert_eq!(actual, expected, "input={input} unit={unit:?}");
        }

        for invalid in ["", "   ", "₩()", "천", "원", "abc", "NaN", "Infinity"] {
            assert!(
                normalize_number_clean_kr(invalid, None).is_err(),
                "expected fail-closed error for {invalid:?}"
            );
        }
    }

    #[test]
    fn shift_formula_relative_rows_preserves_abs_functions_strings_and_korean_sheets() {
        let input = r#"=LOG10(B2)+$C$2+"A1"+SUM(D2:D$5)+Sheet2!B2+'Sheet 2'!E2+'매출내역'!F2"#;
        let expected = r#"=LOG10(B4)+$C$2+"A1"+SUM(D4:D$5)+Sheet2!B4+'Sheet 2'!E4+'매출내역'!F4"#;
        assert_eq!(shift_formula_relative_rows(input, 2), expected);
        assert_eq!(shift_formula_relative_rows(input, 0), input);
        assert_eq!(shift_formula_relative_rows("서울본부", 2), "서울본부");
    }
}
