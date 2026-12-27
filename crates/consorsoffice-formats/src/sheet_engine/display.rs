//! Number and date display formatting backed by `xlsx6::grid::formatter`.

use std::borrow::Cow;
use std::rc::Rc;

use xlsx6::grid::formatter::{
    compile_num_fmt, format_with_compiled, inspect_num_fmt, CompiledNumFmt as Xlsx6CompiledNumFmt,
    SectionBody,
};
use xlsx6::grid::{CellValue, DateSystem, GridLocaleId};

use crate::{is_general, CellValueKind};

const GENERAL_DIGITS: usize = 10;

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

/// Pre-compiled number format handle backed by `xlsx6::grid::formatter::CompiledNumFmt`.
#[derive(Clone)]
pub struct CompiledNumFmt {
    raw_code: Rc<str>,
    compiled: Rc<Xlsx6CompiledNumFmt>,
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
        is_general: general,
        has_date,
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
