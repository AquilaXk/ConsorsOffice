//! Style, numbering, and document-settings resolution over `pgx2_wire::{ArchiveObject, RawMessage}`.

use pgx2_model::{MSG_PARA_STYLE, MSG_TP_SETTINGS};
use pgx2_wire::{ArchiveObject, RawMessage};

use crate::rich_char_spacing::from_permille;
use crate::rich_document::MAX_PARA_SPACING_TWIPS;
use crate::{
    RichAlignment, RichLineSpacing, RichListNumber, RichNumberEnclosure, RichNumberFormat,
    RichPagesNoteFormat, RichPagesNoteKind, RichPagesNoteNumbering, RichPagesNotes, RichRun,
    RichScript,
};

use super::wire_ext::{msg_opt_string, msg_sub};

pub(crate) const TWIPS_PER_POINT: f32 = 20.0;
const MAX_FONT_SIZE_PT: f32 = 1000.0;
const MAX_HEADING_LEVEL: u8 = 6;
const COLOR_CHANNEL_MAX: f32 = 255.0;
const MAX_FONT_NAME_BYTES: usize = 128;
const MAX_INDENT_PT: f32 = 1000.0;
const MAX_LINE_SPACING_MULTIPLE: f32 = 10.0;
const SINGLE_SPACING_PERCENT: u16 = 100;
const DEFAULT_HALF_POINTS: u16 = 24;

const FLAG_BOLD: u8 = 1 << 0;
const FLAG_ITALIC: u8 = 1 << 1;
const FLAG_UNDERLINE: u8 = 1 << 2;
const FLAG_STRIKE: u8 = 1 << 3;
const HEX_UPPER: &[u8; 16] = crate::hex_codec::HEX_UPPER;

struct CharPropFields {
    bold: u32,
    italic: u32,
    underline: u32,
    strike: u32,
    size_pt: u32,
    color: u32,
    highlight: Option<u32>,
    font: Option<u32>,
    script: Option<u32>,
    font_alt: Option<u32>,
    highlight_alt: Option<u32>,
    fill: Option<u32>,
    tracking: Option<u32>,
}

const FULL_CHAR_FIELDS: CharPropFields = CharPropFields {
    bold: 1,
    italic: 2,
    underline: 11,
    strike: 12,
    size_pt: 3,
    color: 7,
    highlight: Some(19),
    font: Some(16),
    script: Some(10),
    font_alt: Some(5),
    highlight_alt: Some(26),
    fill: Some(46),
    tracking: Some(27),
};

const COMPACT_CHAR_FIELDS: CharPropFields = CharPropFields {
    bold: 1,
    italic: 2,
    underline: 3,
    strike: 4,
    size_pt: 6,
    color: 7,
    highlight: Some(19),
    font: Some(5),
    script: Some(10),
    font_alt: None,
    highlight_alt: None,
    fill: None,
    tracking: None,
};

struct ParaPropFields {
    first_line_indent: u32,
    left_indent: u32,
    line_spacing: u32,
    space_before: Option<u32>,
    space_after: Option<u32>,
}

const FULL_PARA_FIELDS: ParaPropFields = ParaPropFields {
    first_line_indent: 13,
    left_indent: 16,
    line_spacing: 19,
    space_before: None,
    space_after: None,
};

const FULL_PARA_FIELDS_ALT: ParaPropFields = ParaPropFields {
    first_line_indent: 7,
    left_indent: 11,
    line_spacing: 13,
    space_before: Some(21),
    space_after: Some(20),
};

const COMPACT_PARA_FIELDS: ParaPropFields = ParaPropFields {
    first_line_indent: 6,
    left_indent: 7,
    line_spacing: 8,
    space_before: None,
    space_after: None,
};

/// Resolved format of a style chain (first definition along the chain wins).
#[derive(Default)]
pub(crate) struct Fmt {
    pub style_bits: u8,
    pub size_half_pt: Option<u16>,
    pub color: Option<String>,
    pub highlight: Option<String>,
    pub align: Option<u64>,
    pub identifier: Option<String>,
    pub font: Option<String>,
    pub script: Option<RichScript>,
    pub left_indent_twips: Option<u32>,
    pub right_indent_twips: Option<u32>,
    pub first_line_indent_twips: Option<i32>,
    pub line_spacing: Option<RichLineSpacing>,
    pub space_before_twips: Option<u32>,
    pub space_after_twips: Option<u32>,
    pub tracking_permille: Option<i64>,
}

/// Decodes a `TSP.Color` protobuf message to sRGB bytes, handling Display P3 (`f12 == 2`)
/// via `pgx2_contracts::display_p3_to_srgb`, CMYK (`model == 2`), and Grayscale (`model == 3`).
pub(crate) fn decode_tsp_color_rgb(color: &RawMessage) -> Option<[u8; 3]> {
    let to_u8 = |v: f32| (v.clamp(0.0, 1.0) * COLOR_CHANNEL_MAX).round() as u8;
    let model = color.get_varint(1).unwrap_or(1);
    if model == 3 {
        let w = color.get_f32(11)?;
        if !w.is_finite() {
            return None;
        }
        let g = to_u8(w);
        return Some([g, g, g]);
    }
    if model == 2 {
        let c = color.get_f32(7)?;
        let m = color.get_f32(8)?;
        let y = color.get_f32(9)?;
        let k = color.get_f32(10)?;
        if !(c.is_finite() && m.is_finite() && y.is_finite() && k.is_finite()) {
            return None;
        }
        let (c, m, y, k) = (
            c.clamp(0.0, 1.0),
            m.clamp(0.0, 1.0),
            y.clamp(0.0, 1.0),
            k.clamp(0.0, 1.0),
        );
        return Some([
            to_u8((1.0 - c) * (1.0 - k)),
            to_u8((1.0 - m) * (1.0 - k)),
            to_u8((1.0 - y) * (1.0 - k)),
        ]);
    }
    let r = color.get_f32(3)?;
    let g = color.get_f32(4)?;
    let b = color.get_f32(5)?;
    if !(r.is_finite() && g.is_finite() && b.is_finite()) {
        return None;
    }
    let (sr, sg, sb) = if color.get_varint(12) == Some(2) {
        pgx2_contracts::display_p3_to_srgb(r, g, b)
    } else {
        (r, g, b)
    };
    Some([to_u8(sr), to_u8(sg), to_u8(sb)])
}

pub(crate) fn color_hex(color: &RawMessage) -> Option<String> {
    let rgb = decode_tsp_color_rgb(color)?;
    let mut hex = [0u8; 6];
    for (i, byte) in rgb.into_iter().enumerate() {
        let b = usize::from(byte);
        hex[i * 2] = HEX_UPPER[b >> 4];
        hex[i * 2 + 1] = HEX_UPPER[b & 0x0F];
    }
    Some(String::from_utf8(hex.to_vec()).unwrap_or_default())
}

fn size_half_pt(props: &RawMessage, field: u32) -> Option<u16> {
    props
        .get_f32(field)
        .filter(|s| s.is_finite() && *s > 0.0 && *s < MAX_FONT_SIZE_PT)
        .map(|s| (s * 2.0).round() as u16)
}

fn script_of(value: u64) -> Option<RichScript> {
    match value {
        1 => Some(RichScript::Superscript),
        2 => Some(RichScript::Subscript),
        _ => None,
    }
}

fn points_to_twips(points: f32) -> Option<i32> {
    (points.is_finite() && points.abs() <= MAX_INDENT_PT)
        .then(|| (points * TWIPS_PER_POINT).round() as i32)
}

fn line_spacing(p: &RawMessage, field: u32) -> Option<RichLineSpacing> {
    let spacing = msg_sub(p, field).ok().flatten()?;
    let mode = spacing.get_varint(1).unwrap_or(0);
    let amount = spacing.get_f32(2)?;
    if !amount.is_finite() || amount < 0.0 {
        return None;
    }
    let twips = (f64::from(amount) * f64::from(TWIPS_PER_POINT)).round() as i64;
    match mode {
        _ if amount == 0.0 && mode != 4 => None,
        0 => {
            if amount > MAX_LINE_SPACING_MULTIPLE {
                return None;
            }
            let percent = (amount * 100.0).round() as i64;
            RichLineSpacing::multiple(percent)
                .filter(|s| *s != RichLineSpacing::Multiple(SINGLE_SPACING_PERCENT))
        }
        1 => RichLineSpacing::from_twips(RichLineSpacing::AtLeast, twips),
        2 => RichLineSpacing::from_twips(RichLineSpacing::Exact, twips),
        4 => RichLineSpacing::between(twips),
        _ => None,
    }
}

pub(crate) fn alignment_of(value: u64) -> Option<RichAlignment> {
    match value {
        0 => Some(RichAlignment::Left),
        1 => Some(RichAlignment::Right),
        2 => Some(RichAlignment::Center),
        3 => Some(RichAlignment::Justify),
        _ => None,
    }
}

impl Fmt {
    fn set_flag_if_unset(&mut self, bit: u8, p: &RawMessage, field: u32) {
        if self.style_bits & bit == 0 {
            if let Some(v) = p.get_varint(field) {
                self.style_bits |= bit | (u8::from(v != 0) * (bit << 4));
            }
        }
    }

    fn merge_props(&mut self, p: &RawMessage, l: &CharPropFields) {
        self.set_flag_if_unset(FLAG_BOLD, p, l.bold);
        self.set_flag_if_unset(FLAG_ITALIC, p, l.italic);
        self.set_flag_if_unset(FLAG_UNDERLINE, p, l.underline);
        self.set_flag_if_unset(FLAG_STRIKE, p, l.strike);
        if self.size_half_pt.is_none() {
            self.size_half_pt = size_half_pt(p, l.size_pt);
        }
        if self.color.is_none() {
            let fill = l
                .fill
                .and_then(|n| msg_sub(p, n).ok().flatten())
                .and_then(|f| msg_sub(&f, 1).ok().flatten())
                .and_then(|c| color_hex(&c));
            self.color = fill.or_else(|| {
                msg_sub(p, l.color)
                    .ok()
                    .flatten()
                    .and_then(|c| color_hex(&c))
            });
        }
        if self.highlight.is_none() {
            self.highlight = [l.highlight, l.highlight_alt]
                .into_iter()
                .flatten()
                .find_map(|n| msg_sub(p, n).ok().flatten().and_then(|c| color_hex(&c)));
        }
        if self.font.is_none() {
            self.font = [l.font, l.font_alt]
                .into_iter()
                .flatten()
                .find_map(|n| msg_opt_string(p, n))
                .filter(|f| !f.is_empty() && f.len() <= MAX_FONT_NAME_BYTES);
        }
        if self.script.is_none() {
            self.script = l.script.and_then(|n| p.get_varint(n)).and_then(script_of);
        }
        if self.tracking_permille.is_none() {
            self.tracking_permille = l
                .tracking
                .and_then(|n| p.get_f32(n))
                .filter(|t| t.is_finite())
                .map(|t| (f64::from(t) * 1000.0).round() as i64);
        }
    }

    fn merge_para_layout(&mut self, p: &RawMessage, l: &ParaPropFields) {
        if self.left_indent_twips.is_none() {
            self.left_indent_twips = p
                .get_f32(l.left_indent)
                .and_then(points_to_twips)
                .and_then(|t| u32::try_from(t).ok())
                .filter(|t| *t > 0);
        }
        if self.first_line_indent_twips.is_none() {
            self.first_line_indent_twips = p
                .get_f32(l.first_line_indent)
                .and_then(points_to_twips)
                .filter(|t| *t != 0);
        }
        if self.line_spacing.is_none() {
            self.line_spacing = line_spacing(p, l.line_spacing);
        }
        let space = |field: Option<u32>| {
            field
                .and_then(|n| p.get_f32(n))
                .and_then(points_to_twips)
                .and_then(|t| u32::try_from(t).ok())
                .filter(|t| *t > 0)
                .map(|t| t.min(MAX_PARA_SPACING_TWIPS))
        };
        if self.space_before_twips.is_none() {
            self.space_before_twips = space(l.space_before);
        }
        if self.space_after_twips.is_none() {
            self.space_after_twips = space(l.space_after);
        }
    }

    pub(crate) fn merge_object(&mut self, obj: &ArchiveObject) {
        let Some(m) = obj.primary_message() else {
            return;
        };
        if self.identifier.is_none() {
            self.identifier = msg_sub(m, 1)
                .ok()
                .flatten()
                .and_then(|h| msg_opt_string(&h, 2))
                .filter(|s| !s.is_empty());
        }
        if let Ok(Some(props)) = msg_sub(m, 11) {
            self.merge_props(&props, &FULL_CHAR_FIELDS);
        } else if let Ok(Some(props)) = msg_sub(m, 2) {
            self.merge_props(&props, &COMPACT_CHAR_FIELDS);
        }
        if obj.primary_type() == Some(MSG_PARA_STYLE) {
            if self.align.is_none() {
                let pp = msg_sub(m, 12)
                    .ok()
                    .flatten()
                    .or_else(|| msg_sub(m, 3).ok().flatten());
                self.align = pp.and_then(|p| p.get_varint(1));
            }
            if let Ok(Some(p)) = msg_sub(m, 3) {
                self.merge_para_layout(&p, &COMPACT_PARA_FIELDS);
            }
            if let Ok(Some(p)) = msg_sub(m, 12) {
                self.merge_para_layout(&p, &FULL_PARA_FIELDS);
                self.merge_para_layout(&p, &FULL_PARA_FIELDS_ALT);
                if self.right_indent_twips.is_none() {
                    self.right_indent_twips = p
                        .get_f32(19)
                        .and_then(points_to_twips)
                        .and_then(|t| u32::try_from(t).ok())
                        .filter(|t| *t > 0);
                }
            }
        }
    }
}

pub(crate) fn heading_level(identifier: &str) -> u8 {
    let lower = identifier.to_ascii_lowercase();
    for prefix in ["paragraphstyle-heading", "paragraph-style-heading"] {
        if let Some(pos) = lower.find(prefix) {
            let rest = lower[pos + prefix.len()..].trim_start_matches([' ', '-', '_']);
            if let Some(d) = rest.chars().next().and_then(|c| c.to_digit(10)) {
                if (1..=u32::from(MAX_HEADING_LEVEL)).contains(&d) {
                    return d as u8;
                }
            }
        }
    }
    if lower.contains("paragraphstyle-subtitle") || lower.contains("paragraph-style-subtitle") {
        return 2;
    }
    u8::from(lower.contains("paragraphstyle-title") || lower.contains("paragraph-style-title"))
}

pub(crate) fn push_clean(cur: &mut String, ch: char) {
    match ch {
        '\u{2028}' => cur.push(' '),
        c if c.is_control() && c != '\t' => {}
        c => cur.push(c),
    }
}

fn pick<T>(c: Option<&Fmt>, p: Option<&Fmt>, field: impl Fn(&Fmt) -> Option<T>) -> Option<T> {
    c.and_then(&field).or_else(|| p.and_then(&field))
}

pub(crate) fn styled_run(text: String, c: Option<&Fmt>, p: Option<&Fmt>) -> RichRun {
    let c_bits = c.map_or(0, |f| f.style_bits);
    let p_bits = p.map_or(0, |f| f.style_bits);
    let c_known = c_bits & 0x0F;
    let resolved = ((c_bits >> 4) & c_known) | ((p_bits >> 4) & !c_known & (p_bits & 0x0F));
    let size_half_pt = pick(c, p, |f| f.size_half_pt);
    RichRun {
        field: None,
        link: None,
        text,
        letter_spacing_twips: pick(c, p, |f| f.tracking_permille).and_then(|permille| {
            from_permille(permille, size_half_pt.or(Some(DEFAULT_HALF_POINTS)))
        }),
        bold: (resolved & FLAG_BOLD) != 0,
        italic: (resolved & FLAG_ITALIC) != 0,
        underline: (resolved & FLAG_UNDERLINE) != 0,
        strike: (resolved & FLAG_STRIKE) != 0,
        size_half_pt,
        color: pick(c, p, |f| f.color.clone()),
        highlight: pick(c, p, |f| f.highlight.clone()),
        font: c.and_then(|f| f.font.clone()),
        script: pick(c, p, |f| f.script).unwrap_or_default(),
        ..RichRun::default()
    }
}

/// Footnote/endnote settings read from `TP.SettingsArchive` (10012).
#[derive(Debug, Clone, Copy, Default)]
pub(crate) struct NoteSettings {
    pub kind: u64,
    pub format: u64,
    pub numbering: u64,
}

impl NoteSettings {
    pub(crate) const fn endnotes(self) -> bool {
        self.kind != 0
    }

    pub(crate) const fn to_rich(self) -> Option<RichPagesNotes> {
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

/// Document-level switches read from `TP.SettingsArchive` (10012).
#[derive(Debug, Clone, Copy, Default)]
pub(crate) struct DocumentSettings {
    pub notes: NoteSettings,
    pub page_layout: bool,
    pub facing_pages: bool,
}

impl DocumentSettings {
    pub(crate) fn read(obj: &ArchiveObject) -> Self {
        if obj.primary_type() != Some(MSG_TP_SETTINGS) {
            return Self::default();
        }
        let Some(payload) = obj.primary_message() else {
            return Self::default();
        };
        Self {
            notes: NoteSettings {
                kind: payload.get_varint(30).unwrap_or(0),
                format: payload.get_varint(31).unwrap_or(0),
                numbering: payload.get_varint(32).unwrap_or(0),
            },
            page_layout: payload.get_varint(1) == Some(0),
            facing_pages: payload.get_varint(34).unwrap_or(0) != 0,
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

pub(crate) fn note_label(format: u64, number: usize) -> String {
    match format {
        1 if (1..=MAX_ROMAN).contains(&number) => format_roman(number),
        2 if number >= 1 => {
            let zero_based = number - 1;
            let repeat = (zero_based / SYMBOLS.len() + 1).min(MAX_SYMBOL_REPEAT);
            SYMBOLS[zero_based % SYMBOLS.len()].repeat(repeat)
        }
        3 => format_fullwidth_decimal(number),
        4 => format_kanji(number),
        _ => number.to_string(),
    }
}

pub(crate) fn list_number(value: u64) -> Option<RichListNumber> {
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
