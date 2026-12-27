//! Workbook and sheet defined names (PD-214) conforming to ECMA-376 Part 1 §18.2.5 (`definedName`).
//!
//! Validates defined name syntax in a single pass with strict capacity bounds so malformed
//! or hostile files cannot allocate unbounded name tables or formula strings.

use crate::CellBox;

/// Maximum defined names permitted per workbook.
pub const MAX_NAMES: usize = 10_000;
/// Maximum Unicode scalar characters in a defined name (ECMA-376 §18.2.5).
pub const MAX_NAME_CHARS: usize = 255;
/// Maximum characters in a `refersTo` formula expression.
pub const MAX_REFERS_TO_CHARS: usize = 8_192;
/// Maximum characters in a defined name comment.
pub const MAX_NAME_COMMENT_CHARS: usize = 255;

/// One workbook-scoped or sheet-scoped defined name (`refers_to` omits leading `=`).
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct DefinedName {
    pub name: String,
    pub scope: Option<String>,
    pub refers_to: String,
    pub comment: String,
    pub hidden: bool,
}

/// First lexical rule violated by a candidate defined name.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum NameProblem {
    Empty,
    TooLong,
    /// First character is neither alphabetic, `_`, nor `\`.
    BadStart(char),
    /// Disallowed character inside the name body.
    BadChar(char),
    /// Collides with an A1-style grid coordinate (`A1`..=`XFD1048576`).
    CellAddress,
    /// Collides with an R1C1-style token (`R`, `C`, `RC`, `R1C1`, `R2C`).
    RowColumnAddress,
    /// Collides with boolean literal `TRUE` or `FALSE`.
    Boolean,
    /// Uses SpreadsheetML built-in prefix `_xlnm.`.
    BuiltIn,
}

#[inline]
const fn is_valid_body_ascii(b: u8) -> bool {
    b.is_ascii_alphanumeric() || matches!(b, b'_' | b'.' | b'\\' | b'?')
}

/// Validates `name` in a single pass according to ECMA-376 §18.2.5 and spreadsheet lexical rules.
pub fn defined_name_problem(name: &str) -> Option<NameProblem> {
    let Some(first) = name.chars().next() else {
        return Some(NameProblem::Empty);
    };
    if name
        .as_bytes()
        .get(..6)
        .is_some_and(|prefix| prefix.eq_ignore_ascii_case(b"_xlnm."))
    {
        return Some(NameProblem::BuiltIn);
    }

    let mut char_count = 0usize;
    let mut bad_char = None;
    for ch in name.chars() {
        char_count += 1;
        if char_count > MAX_NAME_CHARS {
            return Some(NameProblem::TooLong);
        }
        if bad_char.is_none()
            && !(if ch.is_ascii() {
                is_valid_body_ascii(ch as u8)
            } else {
                ch.is_alphanumeric()
            })
        {
            bad_char = Some(ch);
        }
    }

    if !(first.is_alphabetic() || first == '_' || first == '\\') {
        return Some(NameProblem::BadStart(first));
    }
    if let Some(ch) = bad_char {
        return Some(NameProblem::BadChar(ch));
    }
    if looks_like_cell(name.as_bytes(), name) {
        return Some(NameProblem::CellAddress);
    }
    if looks_like_row_column(name.as_bytes()) {
        return Some(NameProblem::RowColumnAddress);
    }
    (name.eq_ignore_ascii_case("TRUE") || name.eq_ignore_ascii_case("FALSE"))
        .then_some(NameProblem::Boolean)
}

#[inline]
fn looks_like_cell(bytes: &[u8], raw: &str) -> bool {
    let mut letters = 0usize;
    while letters < bytes.len() && bytes[letters].is_ascii_alphabetic() {
        letters += 1;
        if letters > 3 {
            return false;
        }
    }
    if letters == 0 || letters == bytes.len() {
        return false;
    }
    bytes[letters..].iter().all(u8::is_ascii_digit) && CellBox::parse(raw).is_some()
}

#[inline]
fn looks_like_row_column(bytes: &[u8]) -> bool {
    if bytes.is_empty() {
        return false;
    }
    let mut i = 0usize;
    if matches!(bytes[i], b'R' | b'r') {
        i += 1;
        while i < bytes.len() && bytes[i].is_ascii_digit() {
            i += 1;
        }
    }
    if i < bytes.len() && matches!(bytes[i], b'C' | b'c') {
        i += 1;
        while i < bytes.len() && bytes[i].is_ascii_digit() {
            i += 1;
        }
    }
    i == bytes.len()
}

/// Normalizes a defined name for case-insensitive comparison.
#[inline]
pub fn fold_name(name: &str) -> String {
    if name.is_ascii() {
        name.to_ascii_lowercase()
    } else {
        name.to_lowercase()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_the_names_a_sheet_can_hold() {
        for name in [
            "Rate",
            "세율",
            "_hidden",
            "a.b",
            "Total_2024",
            "\\path",
            "Q1_Sales",
            "ABCD1",
            "XFE1",
            "Rx",
            "Cc1x",
            "RCX",
        ] {
            assert_eq!(defined_name_problem(name), None, "{name:?}");
        }
    }

    #[test]
    fn rejects_what_reads_as_an_address_or_breaks_the_syntax() {
        let cases = [
            ("", NameProblem::Empty),
            ("1abc", NameProblem::BadStart('1')),
            ("a b", NameProblem::BadChar(' ')),
            ("a-b", NameProblem::BadChar('-')),
            ("a$1", NameProblem::BadChar('$')),
            ("A1", NameProblem::CellAddress),
            ("a1", NameProblem::CellAddress),
            ("XFD1048576", NameProblem::CellAddress),
            ("R1C1", NameProblem::RowColumnAddress),
            ("r", NameProblem::RowColumnAddress),
            ("C", NameProblem::RowColumnAddress),
            ("rc", NameProblem::RowColumnAddress),
            ("R12", NameProblem::CellAddress),
            ("R2C", NameProblem::RowColumnAddress),
            ("true", NameProblem::Boolean),
            ("False", NameProblem::Boolean),
            ("_xlnm.Print_Area", NameProblem::BuiltIn),
            ("_XLNM._FilterDatabase", NameProblem::BuiltIn),
        ];
        for (name, problem) in cases {
            assert_eq!(defined_name_problem(name), Some(problem), "{name:?}");
        }
        let long = "a".repeat(MAX_NAME_CHARS + 1);
        assert_eq!(defined_name_problem(&long), Some(NameProblem::TooLong));
        assert_eq!(defined_name_problem(&long[1..]), None);
    }

    #[test]
    fn folding_ignores_case_in_any_script() {
        assert_eq!(fold_name("Rate"), fold_name("RATE"));
        assert_eq!(fold_name("Über"), fold_name("üBER"));
    }
}

/// Most UTF-16 units a worksheet tab name may have (ECMA-376 / BIFF8).
pub const MAX_SHEET_NAME_UNITS: usize = 31;
const FORBIDDEN_SHEET_NAME_CHARS: [char; 7] = [':', '\\', '/', '?', '*', '[', ']'];
const RESERVED_SHEET_NAME: &str = "history";

fn truncate_utf16_units(text: &str, max_units: usize) -> String {
    let mut units = 0;
    text.chars()
        .take_while(|c| {
            units += c.len_utf16();
            units <= max_units
        })
        .collect()
}

fn fit_sheet_name(text: &str, max_units: usize) -> String {
    truncate_utf16_units(text, max_units)
        .trim_end_matches('\'')
        .to_string()
}

/// Sanitizes tab names to satisfy ECMA-376 / BIFF8 worksheet naming constraints.
pub(crate) fn sanitize_sheet_names<S: AsRef<str>>(names: &[S]) -> Vec<String> {
    let mut used = std::collections::HashSet::with_capacity(names.len() + 1);
    used.insert(RESERVED_SHEET_NAME.to_string());
    names
        .iter()
        .enumerate()
        .map(|(i, name)| {
            let replaced: String = name
                .as_ref()
                .chars()
                .map(|c| {
                    if FORBIDDEN_SHEET_NAME_CHARS.contains(&c) {
                        '_'
                    } else {
                        c
                    }
                })
                .collect();
            let trimmed = replaced.trim_matches('\'');
            let base = if trimmed.trim().is_empty() {
                format!("Sheet{}", i + 1)
            } else {
                trimmed.to_string()
            };
            let mut candidate = fit_sheet_name(&base, MAX_SHEET_NAME_UNITS);
            let mut n = 1u32;
            while !used.insert(candidate.to_lowercase()) {
                n += 1;
                let suffix = format!("_{n}");
                candidate = fit_sheet_name(&base, MAX_SHEET_NAME_UNITS - suffix.len()) + &suffix;
            }
            candidate
        })
        .collect()
}

/// Why a name cannot be a worksheet's tab name.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SheetNameProblem {
    Empty,
    TooLong,
    /// One of `: \ / ? * [ ]` or a control character.
    ForbiddenChar(char),
    /// Starts or ends with an apostrophe.
    EdgeApostrophe,
    /// Reserved workbook history sheet name (`History`).
    Reserved,
}

/// Returns the first worksheet tab naming rule violated by `name`, if any.
pub fn sheet_name_problem(name: &str) -> Option<SheetNameProblem> {
    if name.trim().is_empty() {
        return Some(SheetNameProblem::Empty);
    }
    if name.encode_utf16().count() > MAX_SHEET_NAME_UNITS {
        return Some(SheetNameProblem::TooLong);
    }
    if let Some(c) = name
        .chars()
        .find(|c| FORBIDDEN_SHEET_NAME_CHARS.contains(c) || c.is_control())
    {
        return Some(SheetNameProblem::ForbiddenChar(c));
    }
    if name.starts_with('\'') || name.ends_with('\'') {
        return Some(SheetNameProblem::EdgeApostrophe);
    }
    name.eq_ignore_ascii_case(RESERVED_SHEET_NAME)
        .then_some(SheetNameProblem::Reserved)
}
