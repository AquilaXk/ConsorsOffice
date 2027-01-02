//! Number and date display formatting backed by `xlsx6::grid::formatter`.

use std::borrow::Cow;
use std::rc::Rc;

use xlsx6::grid::formatter::lexer::{lex_section, split_raw_sections, RawFmtToken};
use xlsx6::grid::formatter::number::{render_decorative, DecimalSig};
use xlsx6::grid::formatter::parser::{DigitSlot, NumericPattern};
use xlsx6::grid::formatter::{
    compile_num_fmt, format_with_compiled, inspect_num_fmt, CompiledNumFmt as Xlsx6CompiledNumFmt,
    CompiledSection, SectionBody,
};
use xlsx6::grid::{CellValue, DateSystem, GridLocaleId};

use crate::{is_general, CellValueKind};

const GENERAL_DIGITS: usize = 10;
const MAX_MASK_CODE_BYTES: usize = 1024;
const MAX_MASK_TOKENS: usize = 256;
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

#[derive(Clone)]
enum MaskItem {
    Digit(DigitSlot),
    Literal(String),
}

#[derive(Clone)]
struct InterleavedMask {
    int_items: Vec<MaskItem>,
    int_digit_count: usize,
    frac_items: Vec<MaskItem>,
}

/// Pre-compiled number format handle backed by `xlsx6::grid::formatter::CompiledNumFmt`.
#[derive(Clone)]
pub struct CompiledNumFmt {
    raw_code: Rc<str>,
    compiled: Rc<Xlsx6CompiledNumFmt>,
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

/// Converts a spreadsheet serial date number to `(year, month, day)` under the active workbook
/// date system (`in_date_1904()`).
pub fn serial_to_ymd_current_system(serial: f64) -> Option<(i32, u32, u32)> {
    xlsx6::grid::serial_to_ymd_with_system(serial, current_date_system()).ok()
}

fn find_fill_marker(code: &str, text: &str) -> Option<(usize, char)> {
    // Only inspect the first (positive) section when computing prefix offset.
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

fn section_is_date(compiled: &Xlsx6CompiledNumFmt, num: f64) -> bool {
    if !num.is_finite() {
        return false;
    }
    let sec = if compiled.sections.len() == 1 {
        Some(&compiled.sections[0])
    } else if num > 0.0 {
        compiled.sections.first()
    } else if num < 0.0 {
        compiled
            .sections
            .get(1)
            .or_else(|| compiled.sections.first())
    } else {
        compiled
            .sections
            .get(2)
            .or_else(|| compiled.sections.first())
    };
    matches!(sec.map(|s| &s.body), Some(SectionBody::DateTime { .. }))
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
        let (cell_val, is_numeric) = match effective_kind {
            CellValueKind::Number => {
                let n = raw.trim().parse::<f64>().ok().filter(|n| n.is_finite())?;
                if self.shows_date(n) && n < 0.0 {
                    return None;
                }
                (CellValue::Number(n), true)
            }
            CellValueKind::Boolean | CellValueKind::Error => return None,
            CellValueKind::Text | CellValueKind::Formula => {
                if kind.is_none() {
                    if let Ok(n) = raw.trim().parse::<f64>() {
                        if n.is_finite() {
                            if self.shows_date(n) && n < 0.0 {
                                return None;
                            }
                            return self.format_with_value(CellValue::Number(n), true);
                        }
                    }
                }
                // Text only formats when a 4th section or `@` text template exists.
                let has_text_section = self.compiled.sections.len() == 4
                    || (self.compiled.sections.len() == 1
                        && matches!(self.compiled.sections[0].body, SectionBody::TextTemplate(_)));
                if !has_text_section {
                    return None;
                }
                (CellValue::Text(raw.to_string()), false)
            }
        };
        self.format_with_value(cell_val, is_numeric)
    }

    fn format_with_value(
        &self,
        cell_val: CellValue,
        is_numeric: bool,
    ) -> Option<(FormattedValue, bool)> {
        if let (CellValue::Number(raw_n), Some(masks)) = (&cell_val, &self.interleaved) {
            if raw_n.is_finite() {
                let n = if *raw_n == 0.0 { 0.0 } else { *raw_n };
                if let Some((sec_idx, prepend_minus)) =
                    select_numeric_section_idx(n, &self.compiled.sections)
                {
                    if let (Some(Some(mask)), Some(sec)) =
                        (masks.get(sec_idx), self.compiled.sections.get(sec_idx))
                    {
                        if let SectionBody::Numeric(pat) = &sec.body {
                            let eff_locale = sec.locale_override.unwrap_or(GridLocaleId::EnUs);
                            let text = format_interleaved_numeric(
                                n.abs(),
                                prepend_minus,
                                pat,
                                mask,
                                eff_locale,
                            );
                            let fill = find_fill_marker(&self.raw_code, &text);
                            let color = sec.color.map(|c| FormatColor(c.argb & 0x00FF_FFFF));
                            return Some((FormattedValue { text, color, fill }, is_numeric));
                        }
                    }
                }
            }
        }
        let formatted = format_with_compiled(
            &cell_val,
            &self.compiled,
            GridLocaleId::EnUs,
            current_date_system(),
            None,
        );
        let fill = find_fill_marker(&self.raw_code, &formatted.text);
        let color = formatted.color.map(|argb| FormatColor(argb & 0x00FF_FFFF));
        Some((
            FormattedValue {
                text: formatted.text,
                color,
                fill,
            },
            is_numeric,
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
        self.has_date && section_is_date(&self.compiled, num)
    }
}

pub fn compile_for_page(code: &str) -> CompiledNumFmt {
    let trimmed = code.trim();
    let general = trimmed.is_empty() || is_general(trimmed);
    let compiled = compile_num_fmt(
        if general { "General" } else { trimmed },
        GridLocaleId::EnUs,
    );
    let interleaved = if general {
        None
    } else {
        compile_interleaved_masks(trimmed, &compiled)
    };
    let has_date = !general
        && matches!(
            inspect_num_fmt(trimmed, GridLocaleId::EnUs).category,
            xlsx6::grid::BuiltinNumFmtCategory::Date
                | xlsx6::grid::BuiltinNumFmtCategory::Time
                | xlsx6::grid::BuiltinNumFmtCategory::DateTime
                | xlsx6::grid::BuiltinNumFmtCategory::ElapsedTime
        );
    CompiledNumFmt {
        raw_code: Rc::from(trimmed),
        compiled: Rc::new(compiled),
        interleaved: interleaved.map(Rc::new),
        is_general: general,
        has_date,
    }
}

fn token_digit_slot(tok: &RawFmtToken) -> Option<DigitSlot> {
    match tok {
        RawFmtToken::DigitZero => Some(DigitSlot::Zero),
        RawFmtToken::DigitHash => Some(DigitSlot::Hash),
        RawFmtToken::DigitQuestion => Some(DigitSlot::Question),
        _ => None,
    }
}

fn token_interleaved_literal(tok: &RawFmtToken) -> Option<String> {
    match tok {
        RawFmtToken::Literal(s) => Some(s.clone()),
        RawFmtToken::Minus => Some("-".to_owned()),
        RawFmtToken::Plus => Some("+".to_owned()),
        RawFmtToken::Slash => Some("/".to_owned()),
        RawFmtToken::SpacerWidth(_) => Some(" ".to_owned()),
        RawFmtToken::Percent => Some("%".to_owned()),
        RawFmtToken::DateLetters(ch, cnt) => Some(std::iter::repeat_n(*ch, *cnt).collect()),
        _ => None,
    }
}

/// Detects numeric sections whose raw ECMA-376 code places literal characters between digit
/// placeholders (e.g., `000000-0000000`, `000-0000-0000`, `(000) 000-0000`) which
/// `xlsx6::grid::formatter::NumericPattern` drops between `first_d` and `last_d`.
fn compile_interleaved_masks(
    code: &str,
    compiled: &Xlsx6CompiledNumFmt,
) -> Option<Vec<Option<InterleavedMask>>> {
    if code.len() > MAX_MASK_CODE_BYTES || compiled.sections.is_empty() {
        return None;
    }
    let raw_sections = split_raw_sections(code);
    if raw_sections.len() != compiled.sections.len() || raw_sections.len() > MAX_MASK_SECTIONS {
        return None;
    }
    let mut masks = Vec::with_capacity(raw_sections.len());
    let mut any = false;
    for (raw_sec, comp_sec) in raw_sections.iter().zip(compiled.sections.iter()) {
        let mask = match &comp_sec.body {
            SectionBody::Numeric(pat) if comp_sec.dbnum.is_none() && !pat.use_grouping => {
                parse_interleaved_section(raw_sec)
            }
            _ => None,
        };
        if mask.is_some() {
            any = true;
        }
        masks.push(mask);
    }
    any.then_some(masks)
}

fn parse_interleaved_section(raw_sec: &str) -> Option<InterleavedMask> {
    let tokens = lex_section(raw_sec);
    if tokens.len() > MAX_MASK_TOKENS {
        return None;
    }
    let mut filtered = Vec::with_capacity(tokens.len());
    for tok in tokens {
        match tok {
            RawFmtToken::Color(_) | RawFmtToken::Condition(_) | RawFmtToken::DbNum(_) => {}
            RawFmtToken::LocaleCurrency { currency, .. } => {
                if let Some(cur) = currency {
                    filtered.push(RawFmtToken::Literal(cur));
                }
            }
            other => filtered.push(other),
        }
    }
    let first_d = filtered
        .iter()
        .position(|t| token_digit_slot(t).is_some() || matches!(t, RawFmtToken::Dot))?;
    let last_d = filtered
        .iter()
        .rposition(|t| token_digit_slot(t).is_some() || matches!(t, RawFmtToken::Dot))?;

    let mut int_items = Vec::new();
    let mut int_digit_count = 0usize;
    let mut frac_items = Vec::new();
    let mut seen_dot = false;
    let mut has_interleaved = false;

    for tok in &filtered[first_d..=last_d] {
        match tok {
            RawFmtToken::Dot => {
                if !seen_dot {
                    seen_dot = true;
                } else {
                    has_interleaved = true;
                    frac_items.push(MaskItem::Literal(".".to_owned()));
                }
            }
            RawFmtToken::Comma => {}
            _ => {
                if let Some(slot) = token_digit_slot(tok) {
                    if !seen_dot {
                        int_items.push(MaskItem::Digit(slot));
                        int_digit_count += 1;
                    } else {
                        frac_items.push(MaskItem::Digit(slot));
                    }
                } else if let Some(lit) = token_interleaved_literal(tok) {
                    has_interleaved = true;
                    if !seen_dot {
                        int_items.push(MaskItem::Literal(lit));
                    } else {
                        frac_items.push(MaskItem::Literal(lit));
                    }
                }
            }
        }
    }

    has_interleaved.then_some(InterleavedMask {
        int_items,
        int_digit_count,
        frac_items,
    })
}

fn select_numeric_section_idx(val: f64, sections: &[CompiledSection]) -> Option<(usize, bool)> {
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

fn format_interleaved_numeric(
    abs_val: f64,
    prepend_minus: bool,
    pat: &NumericPattern,
    mask: &InterleavedMask,
    locale: GridLocaleId,
) -> String {
    let spec = locale.spec();
    let mut dec = DecimalSig::from_abs_f64(abs_val);
    let scale_shift = (pat.percent_count as i32) * 2 - (pat.trailing_comma_divisors as i32) * 3;
    dec.shift_exp10(scale_shift);

    let frac_cap = pat.frac_slots.len();
    let rounded = dec.round_to_frac_places(frac_cap as i32);
    let (int_digits, frac_digits) = rounded.split_int_frac(frac_cap);

    let mut significant: &[u8] = &int_digits;
    while significant.first() == Some(&0) {
        significant = &significant[1..];
    }

    let mut out = String::new();
    let mut fill_slot = None;
    if prepend_minus {
        out.push('-');
    }
    render_decorative(&pat.prefix, None, &mut out, &mut fill_slot);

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

    if pat.has_decimal_dot {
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
        if !frac_out.is_empty() || pat.frac_slots.is_empty() {
            out.push(spec.decimal_sep);
            out.push_str(&frac_out);
        }
    }

    render_decorative(&pat.suffix, None, &mut out, &mut fill_slot);
    out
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
