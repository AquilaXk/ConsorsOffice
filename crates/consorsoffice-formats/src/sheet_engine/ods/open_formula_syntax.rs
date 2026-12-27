//! Conversion from standard spreadsheet formulas to OpenFormula syntax (ODF 1.3 Part 4 OpenFormula).

pub(crate) fn to_open_formula_syntax_impl(formula_without_eq: &str) -> String {
    let bytes = formula_without_eq.as_bytes();
    let mut out = String::with_capacity(formula_without_eq.len() + 16);
    let mut i = 0usize;
    let mut in_quotes = false;

    while i < bytes.len() {
        if bytes[i] == b'"' {
            in_quotes = !in_quotes;
            out.push('"');
            i += 1;
            continue;
        }
        if in_quotes {
            let ch = formula_without_eq[i..].chars().next().unwrap();
            out.push(ch);
            i += ch.len_utf8();
            continue;
        }
        if bytes[i] == b'[' {
            if let Some(bracket_end) =
                crate::structured_ref::external_workbook_prefix_end(formula_without_eq, i)
            {
                if formula_without_eq[bracket_end..].starts_with('!') {
                    out.push_str(&formula_without_eq[i..bracket_end]);
                    i = bracket_end;
                    continue;
                }
                if let Some(prefix_len) =
                    crate::structured_ref::sheet_prefix_end(&formula_without_eq[bracket_end..])
                {
                    let tail_start = bracket_end + prefix_len;
                    let tail_len = scan_external_ref_tail(&formula_without_eq[tail_start..]);
                    let end = tail_start + tail_len;
                    out.push_str(&formula_without_eq[i..end]);
                    i = end;
                    continue;
                }
            }
            let mut j = i + 1;
            let mut in_sq = false;
            while j < bytes.len() {
                if bytes[j] == b'\'' {
                    in_sq = !in_sq;
                } else if bytes[j] == b']' && !in_sq {
                    j += 1;
                    break;
                }
                j += formula_without_eq[j..].chars().next().unwrap().len_utf8();
            }
            out.push_str(&formula_without_eq[i..j]);
            i = j;
            continue;
        }

        let prev_is_ident = i > 0 && {
            let ch = formula_without_eq[..i].chars().next_back().unwrap();
            ch.is_alphanumeric() || ch == '_' || ch == '.'
        };
        if !prev_is_ident {
            if let Some((consumed, formatted)) =
                try_convert_a1_or_sheet_ref(&formula_without_eq[i..])
            {
                out.push_str(&formatted);
                i += consumed;
                continue;
            }
        }

        let ch = formula_without_eq[i..].chars().next().unwrap();
        out.push(ch);
        i += ch.len_utf8();
    }
    out
}

fn scan_external_ref_tail(s: &str) -> usize {
    let bytes = s.as_bytes();
    let Some((first_len, _)) = scan_single_a1_coord(bytes) else {
        return 0;
    };
    let mut end = first_len;
    if bytes.get(end) == Some(&b':') {
        let rest = &s[end + 1..];
        let (_, rhs_pos) = scan_optional_sheet_prefix(rest);
        if let Some((second_len, _)) = scan_single_a1_coord(&rest.as_bytes()[rhs_pos..]) {
            let after = rhs_pos + second_len;
            if after >= rest.len()
                || (!rest.as_bytes()[after].is_ascii_alphanumeric()
                    && rest.as_bytes()[after] != b'_')
            {
                end += 1 + after;
            }
        }
    }
    if bytes.get(end) == Some(&b'#') {
        end += 1;
    }
    end
}

fn scan_optional_sheet_prefix(s: &str) -> (Option<&str>, usize) {
    let bytes = s.as_bytes();
    if bytes.first() == Some(&b'\'') {
        let mut idx = 1usize;
        while idx < bytes.len() {
            if bytes[idx] == b'\'' {
                if idx + 1 < bytes.len() && bytes[idx + 1] == b'\'' {
                    idx += 2;
                    continue;
                }
                if idx + 1 < bytes.len() && bytes[idx + 1] == b'!' {
                    return (Some(&s[..=idx]), idx + 2);
                }
                break;
            }
            idx += s[idx..].chars().next().unwrap().len_utf8();
        }
    } else {
        let mut idx = 0usize;
        for (byte_offset, ch) in s.char_indices() {
            if ch.is_alphanumeric() || ch == '_' {
                idx = byte_offset + ch.len_utf8();
            } else if ch == '!' && idx > 0 {
                return (Some(&s[..idx]), idx + 1);
            } else {
                break;
            }
        }
    }
    (None, 0)
}

fn try_convert_a1_or_sheet_ref(s: &str) -> Option<(usize, String)> {
    let bytes = s.as_bytes();
    let (sheet_prefix, pos) = scan_optional_sheet_prefix(s);
    let (c1_len, c1_str) = scan_single_a1_coord(&bytes[pos..])?;
    let mut end_pos = pos + c1_len;
    if end_pos < bytes.len() && bytes[end_pos] == b'(' {
        return None;
    }

    if end_pos < bytes.len() && bytes[end_pos] == b':' {
        let rhs_slice = &s[end_pos + 1..];
        let (rhs_sheet, rhs_pos) = scan_optional_sheet_prefix(rhs_slice);
        if let Some((c2_len, c2_str)) = scan_single_a1_coord(&rhs_slice.as_bytes()[rhs_pos..]) {
            let after_range = end_pos + 1 + rhs_pos + c2_len;
            if after_range >= bytes.len() || !bytes[after_range].is_ascii_alphanumeric() {
                end_pos = after_range;
                let left_part = match sheet_prefix {
                    Some(sh) => format!("{sh}.{c1_str}"),
                    None => format!(".{c1_str}"),
                };
                let right_part = match rhs_sheet {
                    Some(rsh) if Some(rsh) != sheet_prefix => format!("{rsh}.{c2_str}"),
                    _ => format!(".{c2_str}"),
                };
                return Some((end_pos, format!("[{left_part}:{right_part}]")));
            }
        }
    }

    let formatted = if let Some(sh) = sheet_prefix {
        format!("[{sh}.{c1_str}]")
    } else {
        format!("[.{c1_str}]")
    };
    Some((end_pos, formatted))
}

pub(crate) fn scan_single_a1_coord(bytes: &[u8]) -> Option<(usize, String)> {
    let mut idx = 0usize;
    let mut out = String::new();
    if idx < bytes.len() && bytes[idx] == b'$' {
        out.push('$');
        idx += 1;
    }
    let col_start = idx;
    while idx < bytes.len() && bytes[idx].is_ascii_alphabetic() {
        out.push(bytes[idx] as char);
        idx += 1;
    }
    let col_len = idx - col_start;
    if col_len == 0 || col_len > 3 {
        return None;
    }
    if idx < bytes.len() && bytes[idx] == b'$' {
        out.push('$');
        idx += 1;
    }
    let row_start = idx;
    while idx < bytes.len() && bytes[idx].is_ascii_digit() {
        out.push(bytes[idx] as char);
        idx += 1;
    }
    if idx == row_start || idx - row_start > 7 {
        return None;
    }
    if idx < bytes.len() && (bytes[idx].is_ascii_alphanumeric() || bytes[idx] == b'_') {
        return None;
    }
    Some((idx, out))
}

pub(crate) fn normalize_ods_formula_impl(raw: &str) -> String {
    let trimmed = raw.trim();
    let stripped = ["of:", "oooc:", "msoxl:"]
        .into_iter()
        .find_map(|pfx| {
            trimmed
                .get(..pfx.len())
                .filter(|s| s.eq_ignore_ascii_case(pfx))
                .map(|_| trimmed[pfx.len()..].trim_start())
        })
        .unwrap_or(trimmed);
    let body = stripped.strip_prefix('=').unwrap_or(stripped);
    let mut out = String::with_capacity(body.len() + 1);
    out.push('=');
    let mut in_dq = false;
    let mut in_sq = false;
    let mut chars = body.char_indices().peekable();
    while let Some((idx, ch)) = chars.next() {
        if ch == '"' && !in_sq {
            in_dq = !in_dq;
            out.push(ch);
        } else if ch == '\'' && !in_dq {
            if in_sq && chars.peek().is_some_and(|&(_, n)| n == '\'') {
                out.push_str("''");
                chars.next();
            } else {
                in_sq = !in_sq;
                out.push(ch);
            }
        } else if !in_dq && !in_sq && ch == '[' {
            let start = idx + ch.len_utf8();
            let mut close_idx = None;
            let mut b_sq = false;
            while let Some(&(c_idx, c_ch)) = chars.peek() {
                chars.next();
                if c_ch == '\'' {
                    b_sq = !b_sq;
                } else if c_ch == ']' && !b_sq {
                    close_idx = Some(c_idx);
                    break;
                }
            }
            if let Some(end) = close_idx {
                if body[end + 1..].starts_with('!')
                    || crate::structured_ref::sheet_prefix_end(&body[end + 1..]).is_some()
                {
                    out.push('[');
                    out.push_str(&body[start..end]);
                    out.push(']');
                } else {
                    out.push_str(&convert_openformula_bracket_inner(&body[start..end]));
                }
            } else {
                out.push('[');
                out.push_str(&body[start..]);
                break;
            }
        } else {
            out.push(ch);
        }
    }
    out
}

fn convert_openformula_bracket_inner<'a>(inner: &'a str) -> String {
    let is_simple_ident = |s: &str| {
        s.chars()
            .next()
            .is_some_and(|c| c.is_alphabetic() || c == '_')
            && s.chars().all(|c| c.is_alphanumeric() || c == '_')
            && !s.eq_ignore_ascii_case("TRUE")
            && !s.eq_ignore_ascii_case("FALSE")
            && scan_single_a1_coord(s.as_bytes()).is_none()
    };
    let split_ep = |ep: &'a str| -> (Option<String>, &'a str) {
        let ep = ep.trim();
        if let Some(rest) = ep.strip_prefix('.') {
            return (None, rest.trim());
        }
        let (mut in_sq, mut last_dot) = (false, None);
        for (idx, ch) in ep.char_indices() {
            if ch == '\'' {
                in_sq = !in_sq;
            } else if ch == '.' && !in_sq {
                last_dot = Some(idx);
            }
        }
        let Some(dot) = last_dot else {
            return (None, ep);
        };
        let raw_sh = ep[..dot].trim().trim_start_matches('$');
        let cell = ep[dot + 1..].trim();
        if raw_sh.is_empty() {
            return (None, cell);
        }
        let fmt = if raw_sh.len() >= 2 && raw_sh.starts_with('\'') && raw_sh.ends_with('\'') {
            let unq = &raw_sh[1..raw_sh.len() - 1];
            if is_simple_ident(unq) {
                unq.to_string()
            } else {
                raw_sh.to_string()
            }
        } else if is_simple_ident(raw_sh) {
            raw_sh.to_string()
        } else {
            format!("'{}'", raw_sh.replace('\'', "''"))
        };
        (Some(fmt), cell)
    };
    let (mut in_sq, mut colon) = (false, None);
    for (idx, ch) in inner.char_indices() {
        if ch == '\'' {
            in_sq = !in_sq;
        } else if ch == ':' && !in_sq {
            colon = Some(idx);
            break;
        }
    }
    if let Some(c_idx) = colon {
        let (ls, lc) = split_ep(&inner[..c_idx]);
        let (rs, rc) = split_ep(&inner[c_idx + 1..]);
        let lp = ls
            .as_ref()
            .map_or_else(|| lc.to_string(), |s| format!("{s}!{lc}"));
        let rp = match (&ls, &rs) {
            (_, None) => rc.to_string(),
            (Some(l), Some(r)) if l == r => rc.to_string(),
            (_, Some(r)) => format!("{r}!{rc}"),
        };
        format!("{lp}:{rp}")
    } else {
        let (sh, c) = split_ep(inner);
        sh.map_or_else(|| c.to_string(), |s| format!("{s}!{c}"))
    }
}
