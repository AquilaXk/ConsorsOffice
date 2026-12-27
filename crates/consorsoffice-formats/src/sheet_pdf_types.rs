//! Shared PDF cell rule & formatted-value DTOs for worksheet PDF export (PD-235, PD-300).

use std::collections::HashMap;

use crate::{CellBorders, CfBar, CfIcon, SheetStyling};

/// The look conditional formats give one cell of a PDF page.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct CellRule {
    /// Fill, `0xRRGGBB`; replaces the fill of the cell itself.
    pub bg: Option<u32>,
    /// Text color, `0xRRGGBB`; replaces the cell's own (a number format's color goes over it).
    pub fg: Option<u32>,
    /// `FLAG_*` bits, added to the cell's own.
    pub flags: u8,
    /// The sides the rules draw (a side with no edge is not drawn).
    pub border: CellBorders,
    pub bar: Option<CfBar>,
    pub icon: Option<CfIcon>,
    /// The bar or icon shows no value: the cell's text is not drawn.
    pub hide_value: bool,
}

/// How a number format or conditional format changes how a page draws one cell.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct CellShown {
    pub numeric: bool,
    pub color: Option<u32>,
    pub fill: Option<(usize, char)>,
    pub rule: Option<CellRule>,
}

/// The cells of one sheet a number format or a conditional format changed, by zero-based row and column.
pub type SheetShown = HashMap<(u32, u32), CellShown>;

/// Whether a cell with no number format sits at the right: its kind when the sheet says it, else whether the text reads as
/// a number.
pub fn plain_cell_numeric(styling: Option<&SheetStyling>, at: (u32, u32), text: &str) -> bool {
    styling
        .and_then(|s| s.explicit_cell_kind(at.0, at.1, text))
        .map_or_else(|| is_number(text), |k| k == crate::CellValueKind::Number)
}

fn is_number(text: &str) -> bool {
    let mut bytes = text.trim().bytes().filter(|&b| b != b',').peekable();
    if matches!(bytes.peek(), Some(b'+' | b'-')) {
        bytes.next();
    }
    match bytes.peek() {
        Some(b'i' | b'I' | b'n' | b'N') => {
            let mut word = [0u8; 8];
            word[0] = bytes.next().expect("peeked").to_ascii_lowercase();
            let mut len = 1usize;
            for byte in bytes {
                if len == word.len() {
                    return false;
                }
                word[len] = byte.to_ascii_lowercase();
                len += 1;
            }
            matches!(&word[..len], b"inf" | b"infinity" | b"nan")
        }
        Some(b'0'..=b'9' | b'.') => {
            let mut digits = false;
            let mut saw_dot = false;
            while let Some(&b) = bytes.peek() {
                match b {
                    b'0'..=b'9' => {
                        digits = true;
                        bytes.next();
                    }
                    b'.' if !saw_dot => {
                        saw_dot = true;
                        bytes.next();
                    }
                    _ => break,
                }
            }
            if !digits {
                return false;
            }
            if matches!(bytes.peek(), Some(b'e' | b'E')) {
                bytes.next();
                if matches!(bytes.peek(), Some(b'+' | b'-')) {
                    bytes.next();
                }
                let mut exp_digits = false;
                while matches!(bytes.peek(), Some(b'0'..=b'9')) {
                    exp_digits = true;
                    bytes.next();
                }
                if !exp_digits {
                    return false;
                }
            }
            bytes.next().is_none()
        }
        _ => false,
    }
}
