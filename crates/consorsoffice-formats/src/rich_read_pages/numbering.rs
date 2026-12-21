//! Document settings (`10012`), note label formatting, and list-style number format mapping
//! for the Pages IWA reader.

use crate::pages_proto::Message;
use crate::pages_schema::settings;
use crate::{
    RichListNumber, RichNumberEnclosure, RichNumberFormat, RichPagesNoteFormat, RichPagesNoteKind,
    RichPagesNoteNumbering, RichPagesNotes,
};

/// Footnote and endnote configuration read from document settings (`10012`).
#[derive(Debug, Clone, Copy, Default)]
pub(super) struct NoteSettings {
    /// Raw kind code (`0` = footnotes, `1` = document endnotes, `2` = section endnotes).
    pub kind: u64,
    pub format: u64,
    pub numbering: u64,
}

impl NoteSettings {
    /// Returns whether notes are collected as endnotes rather than page footnotes.
    pub(super) const fn endnotes(self) -> bool {
        self.kind != 0
    }

    pub(super) const fn to_rich(self) -> Option<RichPagesNotes> {
        let notes = RichPagesNotes {
            kind: RichPagesNoteKind::from_pages_code(self.kind),
            format: RichPagesNoteFormat::from_pages_code(self.format),
            numbering: RichPagesNoteNumbering::from_pages_code(self.numbering),
        };
        if notes.is_default() {
            None
        } else {
            Some(notes)
        }
    }
}

/// Document-level switches read from settings (`10012`).
#[derive(Debug, Clone, Copy, Default)]
pub(super) struct DocumentSettings {
    pub notes: NoteSettings,
    /// Page-layout mode (`BODY == 0`): content lives in floating drawables on pages.
    pub page_layout: bool,
    /// Facing-pages spread mode (`FACING_PAGES != 0`): distinct even/odd page templates.
    pub facing_pages: bool,
}

impl DocumentSettings {
    pub(super) fn read(payload: &Message<'_>) -> Self {
        Self {
            notes: NoteSettings {
                kind: payload.varint(settings::NOTE_KIND).unwrap_or(0),
                format: payload.varint(settings::NOTE_FORMAT).unwrap_or(0),
                numbering: payload.varint(settings::NOTE_NUMBERING).unwrap_or(0),
            },
            page_layout: payload.varint(settings::BODY) == Some(0),
            facing_pages: payload.varint(settings::FACING_PAGES).unwrap_or(0) != 0,
        }
    }
}

const SYMBOLS: [&str; 6] = ["*", "\u{2020}", "\u{2021}", "\u{A7}", "\u{2016}", "\u{B6}"];
const KANJI_DIGITS: [char; 10] = ['〇', '一', '二', '三', '四', '五', '六', '七', '八', '九'];
const KANJI_TEN: char = '十';
const ROMAN_TABLE: [(usize, &str); 13] = [
    (1000, "m"),
    (900, "cm"),
    (500, "d"),
    (400, "cd"),
    (100, "c"),
    (90, "xc"),
    (50, "l"),
    (40, "xl"),
    (10, "x"),
    (9, "ix"),
    (5, "v"),
    (4, "iv"),
    (1, "i"),
];
const MAX_ROMAN: usize = 3999;
const MAX_SYMBOL_REPEAT: usize = 64;
const FULLWIDTH_ZERO: u32 = 0xFF10;
const MAX_USIZE_DIGITS: usize = 20;

const LIST_FORMAT_GROUPS: [RichNumberFormat; 5] = [
    RichNumberFormat::Decimal,
    RichNumberFormat::UpperRoman,
    RichNumberFormat::LowerRoman,
    RichNumberFormat::LowerLatin,
    RichNumberFormat::UpperLatin,
];
const LIST_ENCLOSURES: [RichNumberEnclosure; 3] = [
    RichNumberEnclosure::Dot,
    RichNumberEnclosure::Parentheses,
    RichNumberEnclosure::RightParenthesis,
];
const HANGUL_SYLLABLE_FORMAT: u64 = 45;

fn format_roman(mut n: usize) -> String {
    let mut out = String::with_capacity(16);
    for (value, token) in ROMAN_TABLE {
        while n >= value {
            out.push_str(token);
            n -= value;
        }
    }
    out
}

fn format_fullwidth_decimal(mut n: usize) -> String {
    let mut rev_digits = [0u8; MAX_USIZE_DIGITS];
    let mut len = 0usize;
    loop {
        rev_digits[len] = (n % 10) as u8;
        len += 1;
        n /= 10;
        if n == 0 {
            break;
        }
    }
    let mut out = String::with_capacity(len * 3);
    for &digit in rev_digits[..len].iter().rev() {
        if let Some(ch) = char::from_u32(FULLWIDTH_ZERO + u32::from(digit)) {
            out.push(ch);
        }
    }
    out
}

fn format_kanji(n: usize) -> String {
    match n {
        1..=9 => KANJI_DIGITS[n].to_string(),
        10 => KANJI_TEN.to_string(),
        11..=99 => {
            let mut out = String::with_capacity(9);
            let tens = n / 10;
            if tens > 1 {
                out.push(KANJI_DIGITS[tens]);
            }
            out.push(KANJI_TEN);
            let ones = n % 10;
            if ones != 0 {
                out.push(KANJI_DIGITS[ones]);
            }
            out
        }
        _ => n.to_string(),
    }
}

/// Formats the 1-based `number`-th note mark according to a settings note-format code.
pub(crate) fn note_label(format: u64, number: usize) -> String {
    match format {
        settings::FORMAT_ROMAN if (1..=MAX_ROMAN).contains(&number) => format_roman(number),
        settings::FORMAT_SYMBOLIC if number >= 1 => {
            let zero_based = number - 1;
            let repeat = (zero_based / SYMBOLS.len() + 1).min(MAX_SYMBOL_REPEAT);
            SYMBOLS[zero_based % SYMBOLS.len()].repeat(repeat)
        }
        settings::FORMAT_JAPANESE_NUMERIC => format_fullwidth_decimal(number),
        settings::FORMAT_JAPANESE_IDEOGRAPHIC => format_kanji(number),
        _ => number.to_string(),
    }
}

/// Maps a list-style number-format code (`0..=14` or `45`) to [`RichListNumber`].
pub(super) fn list_number(value: u64) -> Option<RichListNumber> {
    if value == HANGUL_SYLLABLE_FORMAT {
        return Some(RichListNumber {
            format: RichNumberFormat::HangulSyllable,
            enclosure: RichNumberEnclosure::Dot,
        });
    }
    let idx = usize::try_from(value).ok()?;
    let format = *LIST_FORMAT_GROUPS.get(idx / LIST_ENCLOSURES.len())?;
    let enclosure = LIST_ENCLOSURES[idx % LIST_ENCLOSURES.len()];
    Some(RichListNumber { format, enclosure })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn note_labels() {
        assert_eq!(note_label(0, 12), "12");
        assert_eq!(note_label(settings::FORMAT_ROMAN, 14), "xiv");
        assert_eq!(note_label(settings::FORMAT_ROMAN, 4000), "4000");
        assert_eq!(note_label(settings::FORMAT_SYMBOLIC, 1), "*");
        assert_eq!(note_label(settings::FORMAT_SYMBOLIC, 7), "**");
        assert_eq!(note_label(settings::FORMAT_JAPANESE_NUMERIC, 0), "０");
        assert_eq!(note_label(settings::FORMAT_JAPANESE_NUMERIC, 12), "１２");
        assert_eq!(
            note_label(settings::FORMAT_JAPANESE_IDEOGRAPHIC, 12),
            "十二"
        );
        assert_eq!(
            note_label(settings::FORMAT_JAPANESE_IDEOGRAPHIC, 20),
            "二十"
        );
        assert_eq!(
            note_label(settings::FORMAT_JAPANESE_IDEOGRAPHIC, 99),
            "九十九"
        );
        assert_eq!(
            note_label(settings::FORMAT_JAPANESE_IDEOGRAPHIC, 100),
            "100"
        );
        assert_eq!(note_label(99, 3), "3");
    }

    #[test]
    fn note_label_symbolic_caps_repeat_at_64() {
        let huge = note_label(settings::FORMAT_SYMBOLIC, usize::MAX);
        assert_eq!(huge.chars().count(), 64);
        assert_eq!(
            note_label(settings::FORMAT_SYMBOLIC, 6 * 63 + 1)
                .chars()
                .count(),
            64
        );
    }

    #[test]
    fn list_numbers() {
        let n = list_number(10).unwrap();
        assert_eq!(
            (n.format, n.enclosure),
            (
                RichNumberFormat::LowerLatin,
                RichNumberEnclosure::Parentheses
            )
        );
        assert_eq!(list_number(0).unwrap().format, RichNumberFormat::Decimal);
        assert_eq!(
            list_number(45).unwrap(),
            RichListNumber {
                format: RichNumberFormat::HangulSyllable,
                enclosure: RichNumberEnclosure::Dot,
            }
        );
        assert!(
            list_number(7).is_some() && list_number(15).is_none() && list_number(200).is_none()
        );
    }
}
