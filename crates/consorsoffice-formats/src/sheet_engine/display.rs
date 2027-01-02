//! Number and date display formatting backed by `ironcalc_base::formatter` with Korean
//! `[DBNum1..4]` numerals, interleaved digit masks (`000000-0000000`), fraction formats,
//! section colors, and fill markers.

use std::borrow::Cow;
use std::rc::Rc;

use ironcalc_base::colors::get_number_format_color;
use ironcalc_base::formatter::format::format_number;
use ironcalc_base::formatter::lexer::is_likely_date_number_format;
use ironcalc_base::formatter::parser::{ParsePart, Parser as IcFmtParser};
use ironcalc_base::locale::{get_locale, Locale};
use ironcalc_base::types::DateSystem as IcDateSystem;

use crate::{is_general, CellValueKind};

use super::formula_ast::{serial_to_ymd_with_system, DateSystem};

const GENERAL_DIGITS: usize = 10;
const MAX_MASK_CODE_BYTES: usize = 1024;
const MAX_MASK_SECTIONS: usize = 4;

/// RGB color (`0xRRGGBB`) emitted by a number format section.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct FormatColor(pub u32);

impl FormatColor {
    pub fn hex(self) -> String {
        format!("#{:06x}", self.0 & 0x00FF_FFFF)
    }
}

/// Formatted cell display result for grid, PDF, and exports.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CellText {
    pub text: String,
    pub color: Option<u32>,
    pub fill: Option<(usize, char)>,
    pub numeric: bool,
}

impl CellText {
    pub fn flat(&self) -> String {
        match self.fill {
            Some((at, ch)) if self.text.is_char_boundary(at) => {
                let mut out = String::with_capacity(self.text.len() + ch.len_utf8());
                out.push_str(&self.text[..at]);
                out.push(ch);
                out.push_str(&self.text[at..]);
                out
            }
            _ => self.text.clone(),
        }
    }
}

/// Formatted value returned by `format_cell_value` / `format_typed_cell_value`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FormattedValue {
    pub text: String,
    pub color: Option<FormatColor>,
    pub fill: Option<(usize, char)>,
}

#[derive(Clone, Copy)]
enum DigitSlot {
    Zero,
    Hash,
    Question,
}

#[derive(Clone)]
enum MaskItem {
    Digit(DigitSlot),
    Literal(String),
}

#[derive(Clone, Copy)]
enum SectionCond {
    Lt(f64),
    Le(f64),
    Gt(f64),
    Ge(f64),
    Eq(f64),
    Ne(f64),
}

impl SectionCond {
    fn matches(self, val: f64) -> bool {
        match self {
            Self::Lt(t) => val < t,
            Self::Le(t) => val <= t,
            Self::Gt(t) => val > t,
            Self::Ge(t) => val >= t,
            Self::Eq(t) => (val - t).abs() <= 1e-12,
            Self::Ne(t) => (val - t).abs() > 1e-12,
        }
    }

    fn suppresses_auto_minus(self) -> bool {
        matches!(self, Self::Lt(_) | Self::Le(_))
    }
}

#[derive(Clone)]
struct InterleavedMask {
    prefix: String,
    suffix: String,
    int_items: Vec<MaskItem>,
    int_digit_count: usize,
    frac_items: Vec<MaskItem>,
    has_decimal_dot: bool,
    frac_digit_count: usize,
    percent_count: usize,
    trailing_commas: usize,
    color: Option<u32>,
}

#[derive(Clone)]
struct RawSectionInfo {
    raw: String,
    dbnum: Option<u8>,
    korean_locale: bool,
    color: Option<u32>,
    condition: Option<SectionCond>,
    is_date: bool,
    is_text: bool,
    is_fraction: bool,
}

/// Pre-compiled number format handle backed by `ironcalc_base::formatter`.
#[derive(Clone)]
pub struct CompiledNumFmt {
    raw_code: Rc<str>,
    sections: Rc<Vec<RawSectionInfo>>,
    interleaved: Option<Rc<Vec<Option<InterleavedMask>>>>,
    is_general: bool,
    has_date: bool,
}

fn current_date_system() -> DateSystem {
    if super::in_date_1904() {
        DateSystem::Excel1904
    } else {
        DateSystem::Excel1900
    }
}

fn current_ic_date_system() -> IcDateSystem {
    if super::in_date_1904() {
        IcDateSystem::Excel1904
    } else {
        IcDateSystem::Excel1900
    }
}

fn default_locale() -> &'static Locale {
    get_locale("en").expect("built-in English locale must exist in ironcalc_base")
}

/// Converts a spreadsheet serial date number to `(year, month, day)` under the active workbook
/// date system (`in_date_1904()`).
pub fn serial_to_ymd_current_system(serial: f64) -> Option<(i32, u32, u32)> {
    serial_to_ymd_with_system(serial, current_date_system()).ok()
}

fn split_sections(code: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut cur = String::new();
    let mut in_quotes = false;
    let mut in_bracket = false;
    let mut escaped = false;
    for ch in code.chars() {
        if escaped {
            cur.push(ch);
            escaped = false;
            continue;
        }
        if ch == '\\' && !in_quotes {
            cur.push(ch);
            escaped = true;
            continue;
        }
        if ch == '"' {
            in_quotes = !in_quotes;
            cur.push(ch);
            continue;
        }
        if !in_quotes {
            if ch == '[' {
                in_bracket = true;
            } else if ch == ']' {
                in_bracket = false;
            } else if ch == ';' && !in_bracket {
                out.push(std::mem::take(&mut cur));
                continue;
            }
        }
        cur.push(ch);
    }
    out.push(cur);
    out
}

fn parse_named_color(tag: &str) -> Option<u32> {
    match tag.trim().to_ascii_lowercase().as_str() {
        "black" => Some(0x000000),
        "white" => Some(0xFFFFFF),
        "red" => Some(0xFF0000),
        "green" => Some(0x00FF00),
        "blue" => Some(0x0000FF),
        "yellow" => Some(0xFFFF00),
        "magenta" => Some(0xFF00FF),
        "cyan" => Some(0x00FFFF),
        other => {
            let num_str = other.strip_prefix("color")?.trim();
            let idx = num_str.parse::<i32>().ok()?;
            let hex = get_number_format_color(idx)?;
            u32::from_str_radix(hex.trim_start_matches('#'), 16).ok()
        }
    }
}

fn parse_condition(tag: &str) -> Option<SectionCond> {
    let t = tag.trim();
    if let Some(rest) = t.strip_prefix("<=") {
        rest.trim().parse::<f64>().ok().map(SectionCond::Le)
    } else if let Some(rest) = t.strip_prefix(">=") {
        rest.trim().parse::<f64>().ok().map(SectionCond::Ge)
    } else if let Some(rest) = t.strip_prefix("<>") {
        rest.trim().parse::<f64>().ok().map(SectionCond::Ne)
    } else if let Some(rest) = t.strip_prefix('<') {
        rest.trim().parse::<f64>().ok().map(SectionCond::Lt)
    } else if let Some(rest) = t.strip_prefix('>') {
        rest.trim().parse::<f64>().ok().map(SectionCond::Gt)
    } else if let Some(rest) = t.strip_prefix('=') {
        rest.trim().parse::<f64>().ok().map(SectionCond::Eq)
    } else {
        None
    }
}

fn parse_bracket_meta(sec: &str) -> (Option<u8>, bool, Option<u32>, Option<SectionCond>, String) {
    let mut dbnum = None;
    let mut korean_locale = false;
    let mut color = None;
    let mut cond = None;
    let mut stripped = String::with_capacity(sec.len());
    let mut chars = sec.chars();
    let mut in_quotes = false;
    while let Some(ch) = chars.next() {
        if ch == '\\' && !in_quotes {
            stripped.push(ch);
            if let Some(n) = chars.next() {
                stripped.push(n);
            }
            continue;
        }
        if ch == '"' {
            in_quotes = !in_quotes;
            stripped.push(ch);
            continue;
        }
        if !in_quotes && ch == '[' {
            let mut tag = String::new();
            for b in chars.by_ref() {
                if b == ']' {
                    break;
                }
                tag.push(b);
            }
            let lower = tag.trim().to_ascii_lowercase();
            if let Some(rest) = lower.strip_prefix("dbnum") {
                if let Ok(k) = rest.parse::<u8>() {
                    if (1..=4).contains(&k) {
                        dbnum = Some(k);
                        continue;
                    }
                }
            }
            if lower.contains("-412") || lower.contains("ko-kr") {
                korean_locale = true;
            }
            if let Some(c) = parse_named_color(&tag) {
                color = Some(c);
                // Keep color bracket in stripped; original stays in raw.
            } else if let Some(cnd) = parse_condition(&tag) {
                cond = Some(cnd);
            }
            stripped.push('[');
            stripped.push_str(&tag);
            stripped.push(']');
            continue;
        }
        stripped.push(ch);
    }
    (dbnum, korean_locale, color, cond, stripped)
}

fn section_has_at_placeholder(sec: &str) -> bool {
    let mut in_quotes = false;
    let mut escaped = false;
    for ch in sec.chars() {
        if escaped {
            escaped = false;
            continue;
        }
        if ch == '\\' && !in_quotes {
            escaped = true;
            continue;
        }
        if ch == '"' {
            in_quotes = !in_quotes;
            continue;
        }
        if !in_quotes && ch == '@' {
            return true;
        }
    }
    false
}

fn section_is_fraction(sec: &str) -> bool {
    let mut in_quotes = false;
    let mut in_bracket = false;
    let mut escaped = false;
    let mut saw_q_before = false;
    let mut saw_slash = false;
    for ch in sec.chars() {
        if escaped {
            escaped = false;
            continue;
        }
        if ch == '\\' && !in_quotes {
            escaped = true;
            continue;
        }
        if ch == '"' {
            in_quotes = !in_quotes;
            continue;
        }
        if !in_quotes {
            if ch == '[' {
                in_bracket = true;
            } else if ch == ']' {
                in_bracket = false;
            } else if !in_bracket {
                if ch == '?' || ch == '#' {
                    if saw_slash {
                        return true;
                    }
                    saw_q_before = true;
                } else if ch == '/' && saw_q_before {
                    saw_slash = true;
                }
            }
        }
    }
    false
}

fn find_fill_marker(code: &str, text: &str) -> Option<(usize, char)> {
    let mut in_quotes = false;
    let mut escaped = false;
    let mut skip_next = false;
    let mut prefix_chars = 0usize;
    let mut chars = code.chars();
    while let Some(ch) = chars.next() {
        if skip_next {
            skip_next = false;
            prefix_chars += 1;
            continue;
        }
        if escaped {
            escaped = false;
            prefix_chars += 1;
            continue;
        }
        if ch == '\\' {
            escaped = true;
            continue;
        }
        if ch == '"' {
            in_quotes = !in_quotes;
            continue;
        }
        if !in_quotes {
            if ch == ';' {
                return None;
            }
            if ch == '_' {
                skip_next = true;
                continue;
            }
            if ch == '[' {
                for b in chars.by_ref() {
                    if b == ']' {
                        break;
                    }
                }
                continue;
            }
            if ch == '*' {
                let fill_ch = chars.next()?;
                let byte_off = text
                    .char_indices()
                    .nth(prefix_chars)
                    .map_or(text.len(), |(idx, _)| idx);
                return Some((byte_off, fill_ch));
            }
            if !matches!(ch, '#' | '0' | '?' | ',' | '.' | '%' | 'E' | 'e') {
                prefix_chars += 1;
            }
        } else {
            prefix_chars += 1;
        }
    }
    None
}

fn select_section_idx(val: f64, sections: &[RawSectionInfo]) -> Option<(usize, bool)> {
    let n = sections.len();
    if n == 0 {
        return None;
    }
    let has_any_cond = sections
        .iter()
        .take(n.min(3))
        .any(|s| s.condition.is_some());
    if has_any_cond {
        for (idx, sec) in sections.iter().take(n.min(3)).enumerate() {
            if let Some(cond) = sec.condition {
                if cond.matches(val) {
                    let suppress_minus = idx == 1 || cond.suppresses_auto_minus();
                    return Some((idx, val < 0.0 && !suppress_minus));
                }
            } else {
                let suppress_minus = idx == 1 && n >= 2;
                return Some((idx, val < 0.0 && !suppress_minus));
            }
        }
        return None;
    }
    match n {
        1 => Some((0, val < 0.0)),
        2 => Some((usize::from(val < 0.0), false)),
        _ => {
            let idx = if val > 0.0 {
                0
            } else if val < 0.0 {
                1
            } else {
                2
            };
            Some((idx, false))
        }
    }
}

fn format_text_section(sec_raw: &str, text: &str) -> String {
    let mut out = String::new();
    let mut in_quotes = false;
    let mut in_bracket = false;
    let mut escaped = false;
    let mut skip_next = false;
    for ch in sec_raw.chars() {
        if skip_next {
            skip_next = false;
            out.push(' ');
            continue;
        }
        if escaped {
            escaped = false;
            out.push(ch);
            continue;
        }
        if ch == '\\' && !in_quotes {
            escaped = true;
            continue;
        }
        if ch == '"' {
            in_quotes = !in_quotes;
            continue;
        }
        if in_quotes {
            out.push(ch);
            continue;
        }
        if ch == '[' {
            in_bracket = true;
            continue;
        }
        if ch == ']' {
            in_bracket = false;
            continue;
        }
        if in_bracket {
            continue;
        }
        if ch == '_' {
            skip_next = true;
            continue;
        }
        if ch == '*' {
            continue;
        }
        if ch == '@' {
            out.push_str(text);
        } else {
            out.push(ch);
        }
    }
    out
}

fn format_fraction(val: f64, sec_raw: &str) -> String {
    let neg = val < 0.0;
    let abs_v = val.abs();
    let whole = abs_v.trunc() as i64;
    let frac = abs_v - (whole as f64);

    // Count denominator digits after '/'
    let mut max_denom = 9i64;
    if let Some((_, after)) = sec_raw.split_once('/') {
        let q_count = after
            .chars()
            .take_while(|c| matches!(c, '?' | '0' | '#'))
            .count();
        if q_count >= 3 {
            max_denom = 999;
        } else if q_count == 2 {
            max_denom = 99;
        }
    }

    let mut best_n = 0i64;
    let mut best_d = 1i64;
    let mut best_err = frac;
    for d in 1..=max_denom {
        let n = (frac * d as f64).round() as i64;
        let err = (frac - (n as f64 / d as f64)).abs();
        if err + 1e-12 < best_err {
            best_err = err;
            best_n = n;
            best_d = d;
        }
    }
    let (w, n, d) = if best_n == best_d {
        (whole + 1, 0, 1)
    } else {
        (whole, best_n, best_d)
    };
    let sign = if neg && (w > 0 || n > 0) { "-" } else { "" };
    if n == 0 {
        format!("{sign}{w}")
    } else if w == 0 {
        format!("{sign}{n}/{d}")
    } else {
        format!("{sign}{w} {n}/{d}")
    }
}

fn parse_ic_color(idx: Option<i32>) -> Option<FormatColor> {
    let i = idx?;
    let hex = get_number_format_color(i)?;
    u32::from_str_radix(hex.trim_start_matches('#'), 16)
        .ok()
        .map(FormatColor)
}

impl CompiledNumFmt {
    fn format_inner(
        &self,
        raw: &str,
        kind: Option<CellValueKind>,
    ) -> Option<(FormattedValue, bool)> {
        if self.is_general || raw.is_empty() {
            return None;
        }
        let effective_kind = kind.unwrap_or_else(|| CellValueKind::infer(raw));
        match effective_kind {
            CellValueKind::Number => {
                let n = raw.trim().parse::<f64>().ok().filter(|n| n.is_finite())?;
                if self.shows_date(n) && n < 0.0 {
                    return None;
                }
                self.format_numeric(n)
            }
            CellValueKind::Boolean | CellValueKind::Error => None,
            CellValueKind::Text | CellValueKind::Formula => {
                if kind.is_none() {
                    if let Ok(n) = raw.trim().parse::<f64>() {
                        if n.is_finite() {
                            if self.shows_date(n) && n < 0.0 {
                                return None;
                            }
                            return self.format_numeric(n);
                        }
                    }
                }
                let text_sec = if self.sections.len() == 4 {
                    self.sections.get(3)
                } else if self.sections.len() == 1 && self.sections[0].is_text {
                    self.sections.first()
                } else {
                    None
                }?;
                let text = format_text_section(&text_sec.raw, raw);
                let fill = find_fill_marker(&self.raw_code, &text);
                let color = text_sec.color.map(FormatColor);
                Some((FormattedValue { text, color, fill }, false))
            }
        }
    }

    fn format_numeric(&self, raw_n: f64) -> Option<(FormattedValue, bool)> {
        if !raw_n.is_finite() {
            return None;
        }
        let n = if raw_n == 0.0 { 0.0 } else { raw_n };
        let (sec_idx, prepend_minus) = select_section_idx(n, &self.sections)?;
        let sec = self.sections.get(sec_idx)?;

        // 1. Interleaved digit masks (Korean RRN `000000-0000000`, phone `000-0000-0000`, etc.)
        if let Some(masks) = &self.interleaved {
            if let Some(Some(mask)) = masks.get(sec_idx) {
                let text = format_interleaved_numeric(n.abs(), prepend_minus, mask);
                let fill = find_fill_marker(&self.raw_code, &text);
                let color = mask.color.or(sec.color).map(FormatColor);
                return Some((FormattedValue { text, color, fill }, true));
            }
        }

        // 2. Fraction format (`# ?/?`, `# ??/??`, etc.)
        if sec.is_fraction {
            let eff = if prepend_minus { -n.abs() } else { n.abs() };
            let text = format_fraction(eff, &sec.raw);
            let fill = find_fill_marker(&self.raw_code, &text);
            let color = sec.color.map(FormatColor);
            return Some((FormattedValue { text, color, fill }, true));
        }

        // 3. `[DBNum1..4]` Hangul/Hanja/full-width numerals
        if let Some(dbnum_kind) = sec.dbnum {
            let cleaned_sec = strip_dbnum_and_locale_brackets(&sec.raw);
            let base_text = if cleaned_sec.trim().is_empty()
                || cleaned_sec.trim().eq_ignore_ascii_case("general")
            {
                super::types::format_general_number(if prepend_minus { -n.abs() } else { n.abs() })
            } else {
                let fmt =
                    format_number(n, &cleaned_sec, default_locale(), current_ic_date_system());
                fmt.text
            };
            let omit_zero = dbnum_kind == dbnum::HANGUL_KIND || sec.korean_locale;
            let text = dbnum::number_text(&base_text, dbnum_kind, omit_zero);
            let fill = find_fill_marker(&self.raw_code, &text);
            let color = sec.color.map(FormatColor);
            return Some((FormattedValue { text, color, fill }, true));
        }

        // 4. Standard ECMA-376 number/date formatting via `ironcalc_base::formatter`
        let mut formatted = format_number(
            n,
            &self.raw_code,
            default_locale(),
            current_ic_date_system(),
        );
        let fill = find_fill_marker(&sec.raw, &formatted.text);
        // `ironcalc_base` emits a single `' '` for `*X` (`TextToken::Spacer`), whereas
        // `CellText::flat()` and PDF fill expansion insert the fill character at `fill.0`.
        if let Some((at, _)) = fill {
            if formatted.text.as_bytes().get(at) == Some(&b' ') {
                formatted.text.remove(at);
            }
        }
        let color = parse_ic_color(formatted.color).or_else(|| sec.color.map(FormatColor));
        Some((
            FormattedValue {
                text: formatted.text,
                color,
                fill,
            },
            true,
        ))
    }

    pub fn format(&self, raw: &str) -> Option<CellText> {
        let (shown, numeric) = self.format_inner(raw, None)?;
        Some(CellText {
            text: shown.text,
            color: shown.color.map(|c| c.0),
            fill: shown.fill,
            numeric,
        })
    }

    pub fn format_typed(&self, raw: &str, kind: CellValueKind) -> Option<CellText> {
        let (shown, numeric) = self.format_inner(raw, Some(kind))?;
        Some(CellText {
            text: shown.text,
            color: shown.color.map(|c| c.0),
            fill: shown.fill,
            numeric,
        })
    }

    #[inline]
    pub fn shows_date(&self, num: f64) -> bool {
        if !self.has_date || !num.is_finite() {
            return false;
        }
        select_section_idx(num, &self.sections)
            .and_then(|(idx, _)| self.sections.get(idx))
            .is_some_and(|s| s.is_date)
    }
}

fn strip_dbnum_and_locale_brackets(sec: &str) -> String {
    let mut out = String::with_capacity(sec.len());
    let mut chars = sec.chars();
    let mut in_quotes = false;
    while let Some(ch) = chars.next() {
        if ch == '\\' && !in_quotes {
            out.push(ch);
            if let Some(n) = chars.next() {
                out.push(n);
            }
            continue;
        }
        if ch == '"' {
            in_quotes = !in_quotes;
            out.push(ch);
            continue;
        }
        if !in_quotes && ch == '[' {
            let mut tag = String::new();
            for b in chars.by_ref() {
                if b == ']' {
                    break;
                }
                tag.push(b);
            }
            let lower = tag.trim().to_ascii_lowercase();
            if lower.starts_with("dbnum") || lower.starts_with("$-") {
                continue;
            }
            out.push('[');
            out.push_str(&tag);
            out.push(']');
            continue;
        }
        out.push(ch);
    }
    out
}

pub fn compile_for_page(code: &str) -> CompiledNumFmt {
    let trimmed = code.trim();
    let general = trimmed.is_empty() || is_general(trimmed);
    if general {
        return CompiledNumFmt {
            raw_code: Rc::from("General"),
            sections: Rc::new(Vec::new()),
            interleaved: None,
            is_general: true,
            has_date: false,
        };
    }

    let raw_secs = split_sections(trimmed);
    let mut ic_parser = IcFmtParser::new(trimmed);
    ic_parser.parse();
    let ic_parts = ic_parser.parts;

    let mut sections = Vec::with_capacity(raw_secs.len());
    let mut any_date = false;
    for (idx, raw_s) in raw_secs.iter().enumerate() {
        let (dbnum, korean_locale, color, condition, _) = parse_bracket_meta(raw_s);
        let is_date = matches!(ic_parts.get(idx), Some(ParsePart::Date(_)))
            || is_likely_date_number_format(raw_s);
        if is_date {
            any_date = true;
        }
        let is_text = section_has_at_placeholder(raw_s);
        let is_fraction = !is_date && !is_text && section_is_fraction(raw_s);
        sections.push(RawSectionInfo {
            raw: raw_s.clone(),
            dbnum,
            korean_locale,
            color,
            condition,
            is_date,
            is_text,
            is_fraction,
        });
    }

    let interleaved = compile_interleaved_masks(trimmed, &sections);
    CompiledNumFmt {
        raw_code: Rc::from(trimmed),
        sections: Rc::new(sections),
        interleaved: interleaved.map(Rc::new),
        is_general: false,
        has_date: any_date,
    }
}

/// Detects numeric sections whose raw ECMA-376 code places literal characters between digit
/// placeholders (e.g., `000000-0000000`, `000-0000-0000`, `(000) 000-0000`).
fn compile_interleaved_masks(
    code: &str,
    sections: &[RawSectionInfo],
) -> Option<Vec<Option<InterleavedMask>>> {
    if code.len() > MAX_MASK_CODE_BYTES || sections.is_empty() || sections.len() > MAX_MASK_SECTIONS
    {
        return None;
    }
    let mut masks = Vec::with_capacity(sections.len());
    let mut any = false;
    for sec in sections {
        let mask = if sec.dbnum.is_none() && !sec.is_date && !sec.is_text && !sec.is_fraction {
            parse_interleaved_section(sec)
        } else {
            None
        };
        if mask.is_some() {
            any = true;
        }
        masks.push(mask);
    }
    any.then_some(masks)
}

#[derive(Clone)]
enum RawTok {
    Digit(DigitSlot),
    Dot,
    Comma,
    Percent,
    Literal(String),
}

fn parse_interleaved_section(sec: &RawSectionInfo) -> Option<InterleavedMask> {
    let mut toks: Vec<RawTok> = Vec::new();
    let mut chars = sec.raw.chars();
    let mut in_quotes = false;
    let mut quote_buf = String::new();
    let mut has_grouping_comma = false;
    let mut percent_count = 0usize;

    while let Some(ch) = chars.next() {
        if in_quotes {
            if ch == '"' {
                in_quotes = false;
                if !quote_buf.is_empty() {
                    toks.push(RawTok::Literal(std::mem::take(&mut quote_buf)));
                }
            } else {
                quote_buf.push(ch);
            }
            continue;
        }
        match ch {
            '"' => {
                in_quotes = true;
            }
            '\\' => {
                if let Some(esc) = chars.next() {
                    toks.push(RawTok::Literal(esc.to_string()));
                }
            }
            '_' => {
                let _ = chars.next();
                toks.push(RawTok::Literal(" ".to_string()));
            }
            '*' => {
                let _ = chars.next();
            }
            '[' => {
                let mut tag = String::new();
                for b in chars.by_ref() {
                    if b == ']' {
                        break;
                    }
                    tag.push(b);
                }
                if let Some(cur) = tag.strip_prefix('$') {
                    let sym = cur.split('-').next().unwrap_or("");
                    if !sym.is_empty() {
                        toks.push(RawTok::Literal(sym.to_string()));
                    }
                }
            }
            '0' => toks.push(RawTok::Digit(DigitSlot::Zero)),
            '#' => toks.push(RawTok::Digit(DigitSlot::Hash)),
            '?' => toks.push(RawTok::Digit(DigitSlot::Question)),
            '.' => toks.push(RawTok::Dot),
            ',' => toks.push(RawTok::Comma),
            '%' => {
                percent_count += 1;
                toks.push(RawTok::Percent);
            }
            'E' | 'e' => {
                // Scientific notation is handled by ironcalc_base, not interleaved masks.
                return None;
            }
            other => toks.push(RawTok::Literal(other.to_string())),
        }
    }

    let first_d = toks
        .iter()
        .position(|t| matches!(t, RawTok::Digit(_) | RawTok::Dot))?;
    let last_d = toks
        .iter()
        .rposition(|t| matches!(t, RawTok::Digit(_) | RawTok::Dot))?;

    // Check if comma sits between two digit placeholders (grouping)
    for tok in &toks[first_d..last_d] {
        if matches!(tok, RawTok::Comma) {
            has_grouping_comma = true;
        }
    }
    if has_grouping_comma {
        return None;
    }

    let mut prefix = String::new();
    for tok in &toks[..first_d] {
        match tok {
            RawTok::Literal(s) => prefix.push_str(s),
            RawTok::Percent => prefix.push('%'),
            _ => {}
        }
    }

    let mut suffix = String::new();
    let mut trailing_commas = 0usize;
    let mut after_last_digit = true;
    for tok in &toks[last_d + 1..] {
        match tok {
            RawTok::Comma if after_last_digit => trailing_commas += 1,
            RawTok::Literal(s) => {
                after_last_digit = false;
                suffix.push_str(s);
            }
            RawTok::Percent => {
                after_last_digit = false;
                suffix.push('%');
            }
            _ => {
                after_last_digit = false;
            }
        }
    }

    let mut int_items = Vec::new();
    let mut int_digit_count = 0usize;
    let mut frac_items = Vec::new();
    let mut frac_digit_count = 0usize;
    let mut seen_dot = false;
    let mut has_interleaved = false;

    for tok in &toks[first_d..=last_d] {
        match tok {
            RawTok::Dot => {
                if !seen_dot {
                    seen_dot = true;
                } else {
                    has_interleaved = true;
                    frac_items.push(MaskItem::Literal(".".to_owned()));
                }
            }
            RawTok::Comma => {}
            RawTok::Digit(slot) => {
                if !seen_dot {
                    int_items.push(MaskItem::Digit(*slot));
                    int_digit_count += 1;
                } else {
                    frac_items.push(MaskItem::Digit(*slot));
                    frac_digit_count += 1;
                }
            }
            RawTok::Percent => {
                has_interleaved = true;
                if !seen_dot {
                    int_items.push(MaskItem::Literal("%".to_owned()));
                } else {
                    frac_items.push(MaskItem::Literal("%".to_owned()));
                }
            }
            RawTok::Literal(s) => {
                has_interleaved = true;
                if !seen_dot {
                    int_items.push(MaskItem::Literal(s.clone()));
                } else {
                    frac_items.push(MaskItem::Literal(s.clone()));
                }
            }
        }
    }

    has_interleaved.then_some(InterleavedMask {
        prefix,
        suffix,
        int_items,
        int_digit_count,
        frac_items,
        has_decimal_dot: seen_dot,
        frac_digit_count,
        percent_count,
        trailing_commas,
        color: sec.color,
    })
}

fn format_interleaved_numeric(abs_val: f64, prepend_minus: bool, mask: &InterleavedMask) -> String {
    let scale_shift = (mask.percent_count as i32) * 2 - (mask.trailing_commas as i32) * 3;
    let scaled = abs_val * 10f64.powi(scale_shift);
    let frac_cap = mask.frac_digit_count;
    let formatted = format!("{scaled:.frac_cap$}");
    let (int_str, frac_str) = formatted.split_once('.').unwrap_or((&formatted, ""));

    let int_digits: Vec<u8> = int_str
        .bytes()
        .filter(u8::is_ascii_digit)
        .map(|b| b - b'0')
        .collect();
    let frac_digits: Vec<u8> = frac_str
        .bytes()
        .filter(u8::is_ascii_digit)
        .map(|b| b - b'0')
        .collect();

    let mut significant: &[u8] = &int_digits;
    while significant.first() == Some(&0) {
        significant = &significant[1..];
    }

    let mut out = String::new();
    if prepend_minus {
        out.push('-');
    }
    out.push_str(&mask.prefix);

    let slot_len = mask.int_digit_count;
    let dig_len = significant.len();
    let overflow = &significant[..dig_len.saturating_sub(slot_len)];
    let mut emitted_overflow = false;
    let mut slot_pos = 0usize;

    for item in &mask.int_items {
        match item {
            MaskItem::Literal(s) => out.push_str(s),
            MaskItem::Digit(slot) => {
                if !emitted_overflow {
                    for &d in overflow {
                        out.push((b'0' + d) as char);
                    }
                    emitted_overflow = true;
                }
                let from_right = slot_len - 1 - slot_pos;
                if from_right < dig_len {
                    let d = significant[dig_len - 1 - from_right];
                    out.push((b'0' + d) as char);
                } else {
                    match slot {
                        DigitSlot::Zero => out.push('0'),
                        DigitSlot::Question => out.push(' '),
                        DigitSlot::Hash => {}
                    }
                }
                slot_pos += 1;
            }
        }
    }

    if mask.has_decimal_dot {
        let last_nonzero = frac_digits.iter().rposition(|&d| d != 0);
        let mut frac_out = String::new();
        let mut frac_pos = 0usize;
        for item in &mask.frac_items {
            match item {
                MaskItem::Literal(s) => frac_out.push_str(s),
                MaskItem::Digit(slot) => {
                    let d = frac_digits.get(frac_pos).copied().unwrap_or(0);
                    let within_sig = last_nonzero.is_some_and(|last| frac_pos <= last);
                    if within_sig {
                        frac_out.push((b'0' + d) as char);
                    } else {
                        match slot {
                            DigitSlot::Zero => frac_out.push('0'),
                            DigitSlot::Question => frac_out.push(' '),
                            DigitSlot::Hash => {}
                        }
                    }
                    frac_pos += 1;
                }
            }
        }
        if !frac_out.is_empty() || mask.frac_digit_count == 0 {
            out.push('.');
            out.push_str(&frac_out);
        }
    }

    out.push_str(&mask.suffix);
    out
}

mod dbnum {
    pub(super) const FULL_WIDTH: u8 = 3;
    pub(super) const HANGUL_KIND: u8 = 4;
    const MAX_UNIT_DIGITS: usize = 20;
    const GROUP_DIGITS: usize = 4;

    struct Glyphs {
        digits: [&'static str; 10],
        small_units: [&'static str; GROUP_DIGITS],
        big_units: [&'static str; 5],
    }

    const HANJA: Glyphs = Glyphs {
        digits: ["零", "一", "二", "三", "四", "五", "六", "七", "八", "九"],
        small_units: ["", "十", "百", "千"],
        big_units: ["", "萬", "億", "兆", "京"],
    };
    const HANJA_FORMAL: Glyphs = Glyphs {
        digits: ["零", "壹", "貳", "參", "四", "伍", "六", "七", "八", "九"],
        small_units: ["", "拾", "百", "阡"],
        big_units: ["", "萬", "億", "兆", "京"],
    };
    const HANGUL: Glyphs = Glyphs {
        digits: ["영", "일", "이", "삼", "사", "오", "육", "칠", "팔", "구"],
        small_units: ["", "십", "백", "천"],
        big_units: ["", "만", "억", "조", "경"],
    };
    const FULL_WIDTH_DIGITS: [&str; 10] =
        ["０", "１", "２", "３", "４", "５", "６", "７", "８", "９"];
    const HANJA_POSITIONAL: [&str; 10] =
        ["〇", "一", "二", "三", "四", "五", "六", "七", "八", "九"];

    fn glyphs(kind: u8) -> &'static Glyphs {
        match kind {
            2 => &HANJA_FORMAL,
            4 => &HANGUL,
            _ => &HANJA,
        }
    }

    fn positional(kind: u8) -> &'static [&'static str; 10] {
        match kind {
            1 => &HANJA_POSITIONAL,
            FULL_WIDTH => &FULL_WIDTH_DIGITS,
            _ => &glyphs(kind).digits,
        }
    }

    pub(super) fn map_digits(s: &str, kind: u8) -> String {
        let table = positional(kind);
        let mut out = String::with_capacity(s.len() * 3);
        for c in s.chars() {
            match c.to_digit(10).filter(|_| c.is_ascii_digit()) {
                Some(d) => out.push_str(table[d as usize]),
                None => out.push(c),
            }
        }
        out
    }

    fn integer(digits: &str, kind: u8, omit_middle_zero: bool) -> String {
        if digits.len() > MAX_UNIT_DIGITS {
            return map_digits(digits, kind);
        }
        let g = glyphs(kind);
        let bytes = digits.as_bytes();
        let mut out = String::new();
        let mut pending_zero = false;
        for (i, &b) in bytes.iter().enumerate() {
            let pos = bytes.len() - 1 - i;
            let d = (b - b'0') as usize;
            let in_group = pos % GROUP_DIGITS;
            if d == 0 {
                if !omit_middle_zero {
                    pending_zero = !out.is_empty();
                }
            } else {
                if pending_zero {
                    out.push_str(g.digits[0]);
                    pending_zero = false;
                }
                out.push_str(g.digits[d]);
                out.push_str(g.small_units[in_group]);
            }
            if in_group == 0 && group_is_nonzero(bytes, pos) {
                out.push_str(g.big_units[pos / GROUP_DIGITS]);
            }
        }
        if out.is_empty() && !digits.is_empty() {
            out.push_str(g.digits[0]);
        }
        out
    }

    fn group_is_nonzero(bytes: &[u8], pos: usize) -> bool {
        let end = bytes.len() - pos;
        let start = end.saturating_sub(GROUP_DIGITS);
        bytes[start..end].iter().any(|&b| b != b'0')
    }

    pub(super) fn number_text(text: &str, kind: u8, omit_middle_zero: bool) -> String {
        let (neg, body) = match text.strip_prefix('-') {
            Some(r) => (true, r),
            None => (false, text),
        };
        let (int_part, frac_part) = body.split_once('.').unwrap_or((body, ""));
        let prefix = if neg { "-" } else { "" };
        if kind == FULL_WIDTH || !int_part.bytes().all(|b| b.is_ascii_digit()) {
            return format!("{prefix}{}", map_digits(body, kind));
        }
        let mut out = String::from(prefix);
        out.push_str(&integer(int_part, kind, omit_middle_zero));
        if !frac_part.is_empty() {
            out.push('.');
            out.push_str(&map_digits(frac_part, kind));
        }
        out
    }
}

pub fn format_for_page(code: &str, raw: &str) -> Option<CellText> {
    compile_for_page(code).format(raw)
}

pub fn format_for_page_typed(code: &str, raw: &str, kind: CellValueKind) -> Option<CellText> {
    compile_for_page(code).format_typed(raw, kind)
}

pub fn format_cell_value(code: &str, raw: &str) -> Option<FormattedValue> {
    compile_for_page(code)
        .format_inner(raw, None)
        .map(|(v, _)| v)
}

pub fn format_typed_cell_value(
    code: &str,
    raw: &str,
    kind: CellValueKind,
) -> Option<FormattedValue> {
    compile_for_page(code)
        .format_inner(raw, Some(kind))
        .map(|(v, _)| v)
}

pub fn code_shows_date(code: &str, num: f64) -> bool {
    compile_for_page(code).shows_date(num)
}

/// General display of a stored value (caps long float noise at 10 significant digits).
pub fn general_display(raw: &str) -> Cow<'_, str> {
    let unsigned = raw.strip_prefix('-').unwrap_or(raw);
    let Some((whole, fraction)) = unsigned.split_once('.') else {
        return Cow::Borrowed(raw);
    };
    let digits_only = |t: &str| t.bytes().all(|b| b.is_ascii_digit());
    if fraction.is_empty() || !digits_only(whole) || !digits_only(fraction) {
        return Cow::Borrowed(raw);
    }
    let significant = whole
        .bytes()
        .chain(fraction.bytes())
        .skip_while(|b| *b == b'0')
        .count();
    if significant <= GENERAL_DIGITS {
        return Cow::Borrowed(raw);
    }
    let Some(rounded) = raw
        .parse::<f64>()
        .ok()
        .filter(|n| n.is_finite())
        .and_then(|n| format!("{:.*e}", GENERAL_DIGITS - 1, n).parse::<f64>().ok())
    else {
        return Cow::Borrowed(raw);
    };
    Cow::Owned(if rounded != 0.0 && rounded.abs() < 1e-6 {
        format!("{rounded:e}")
    } else {
        rounded.to_string()
    })
}

#[cfg(test)]
mod interleaved_numfmt_tests {
    use super::*;

    #[test]
    fn formats_korean_rrn_and_phone_masked_codes() {
        assert_eq!(
            format_for_page("000000-0000000", "1").unwrap().text,
            "000000-0000001"
        );
        assert_eq!(
            format_for_page("000000-0000000", "0").unwrap().text,
            "000000-0000000"
        );
        assert_eq!(
            format_for_page("000000-0000000", "1234567890123")
                .unwrap()
                .text,
            "123456-7890123"
        );
        assert_eq!(
            format_for_page("000000-0000000", "91234567890123")
                .unwrap()
                .text,
            "9123456-7890123"
        );
        assert_eq!(
            format_for_page("000000-0000000", "-1").unwrap().text,
            "-000000-0000001"
        );
        assert_eq!(
            format_for_page("000-0000-0000", "1012345678").unwrap().text,
            "010-1234-5678"
        );
        assert_eq!(
            format_for_page("(000) 000-0000", "5551234").unwrap().text,
            "(000) 555-1234"
        );
        assert_eq!(
            format_for_page(r#"000"-"0000"#, "42").unwrap().text,
            "000-0042"
        );
        assert_eq!(
            format_for_page(r"000\-0000", "42").unwrap().text,
            "000-0042"
        );
    }

    #[test]
    fn preserves_section_colors_non_masked_codes_and_oversized_bounds() {
        let neg = format_for_page("[Blue]000-0000;[Red]000-0000", "-42").unwrap();
        assert_eq!(neg.text, "000-0042");
        assert_eq!(neg.color, Some(0x00FF_0000));

        assert_eq!(format_for_page("00000", "1").unwrap().text, "00001");
        assert_eq!(format_for_page("[DBNum4]General", "1").unwrap().text, "일");
        assert_eq!(format_for_page("# ?/?", "1").unwrap().text.trim(), "1");

        // Hostile oversized pattern falls back safely without panicking or allocating unboundedly.
        let huge = format!("{}0-0", "0".repeat(MAX_MASK_CODE_BYTES + 64));
        let compiled = compile_for_page(&huge);
        assert!(compiled.interleaved.is_none());
        let _ = compiled.format("1");
    }

    #[test]
    fn serial_to_ymd_current_system_respects_date_1904_guard() {
        assert_eq!(serial_to_ymd_current_system(1.0), Some((1900, 1, 1)));
        let _guard = crate::sheet_engine::enter_date_system(true);
        assert_eq!(serial_to_ymd_current_system(1.0), Some((1904, 1, 2)));
        assert_eq!(serial_to_ymd_current_system(f64::NAN), None);
    }
}
