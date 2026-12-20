//! Per-cell style struct [`CellStyle`] and its compact word-packed lookup key [`StyleKey`].

use super::sheet_look::{BorderEdge, CellBorders, HAlign, VAlign};

/// Bounds of per-cell text rotation angle in degrees (`PD-356`), plus ECMA-376 vertical stacked text (`255`, `PD-483`).
pub const MIN_TEXT_ROTATION: i16 = -90;
pub const MAX_TEXT_ROTATION: i16 = 90;
pub const VERTICAL_TEXT_ROTATION: i16 = 255;
/// Maximum per-cell horizontal indent level (`0..=15`, ECMA-376 §18.8.1 `indent`, `PD-483`).
pub const MAX_CELL_INDENT: u8 = 15;
const VERTICAL_TEXT_ROTATION_PACKED: i8 = 127;

#[inline]
pub const fn normalize_text_rotation(deg: i16) -> i16 {
    if deg == VERTICAL_TEXT_ROTATION {
        VERTICAL_TEXT_ROTATION
    } else if deg < MIN_TEXT_ROTATION {
        MIN_TEXT_ROTATION
    } else if deg > MAX_TEXT_ROTATION {
        MAX_TEXT_ROTATION
    } else {
        deg
    }
}

pub const STYLE_BOLD: u8 = 1 << 0;
pub const STYLE_ITALIC: u8 = 1 << 1;
pub const STYLE_UNDERLINE: u8 = 1 << 2;
pub const STYLE_STRIKE: u8 = 1 << 3;
const NUM_FMT_SHIFT: u32 = 8;
const FLAGS_MASK: u64 = 0x0F;
const H_ALIGN_SHIFT: u32 = 4;
const V_ALIGN_SHIFT: u32 = 6;
const WRAP_BIT: u64 = 1 << 24;
const UNLOCKED_BIT: u64 = 1 << 25;
const FORMULA_HIDDEN_BIT: u64 = 1 << 26;
const FORCE_LOCKED_BIT: u64 = 1 << 27;
/// The cell carries a hyperlink: the writers give it the spreadsheet program's hyperlink look (PD-223).
const LINK_BIT: u64 = 1 << 28;
const FONT_SHIFT: u32 = 29;
const FONT_MASK: u64 = 0x7FF;
const SIZE_SHIFT: u32 = 40;
const SIZE_MASK: u64 = 0xFFFF;
const ROT_SHIFT: u32 = 56;
const ROT_MASK: u64 = 0xFF;
/// A colour word of [`StyleKey::colors`]: the colour is set (bit 24) and its RGB (bits 0..=23). The
/// fill takes bits 0..=24 and the font colour bits 25..=49, so each compares as one masked word; the id of the cell style the cell
/// is made from (PD-404) takes the 14 bits above, so a key keeps its two words.
const COLOR_SET: u64 = 1 << 24;
const COLOR_WORD_MASK: u64 = (1 << 25) - 1;
const FONT_COLOR_SHIFT: u32 = 25;
const NAMED_SHIFT: u32 = 50;
const NAMED_MASK: u64 = 0x3FFF;
/// Low 27 bits hold `BorderEdge` (RGB + 3-bit line kind); bits 28..=31 of `borders[0]` pack `indent` (`0..=15`) so `StyleKey` stays 32 bytes.
const BORDER_EDGE_MASK: u32 = 0x07FF_FFFF;
const INDENT_SHIFT: u32 = 28;
const INDENT_MASK: u32 = 0x0F;

const NO_BORDERS: [u32; 4] = [0; 4];

#[inline]
const fn color_word(rgb: Option<u32>) -> u64 {
    match rgb {
        Some(rgb) => COLOR_SET | (rgb as u64 & 0xFF_FFFF),
        None => 0,
    }
}

#[inline]
const fn word_color(word: u64) -> Option<u32> {
    if word & COLOR_SET == 0 {
        None
    } else {
        Some((word & 0xFF_FFFF) as u32)
    }
}

/// Formatting of one cell: the flags, font size, number format, alignment, wrapping and borders
/// the sheet editor can set (PD-084, PD-193, PD-207).
#[derive(Debug, Clone, Copy, PartialEq, Default)]
pub struct CellStyle {
    pub bold: bool,
    pub italic: bool,
    pub underline: bool,
    pub strike: bool,
    /// Font size in points; `None` keeps the workbook default.
    pub size_pt: Option<f64>,
    /// Number format id: `0` General, a built-in id, or `CUSTOM_BASE + n` into the sheet's
    /// `num_fmts` (see [`super::sheet_numfmt`]).
    pub num_fmt: u16,
    pub h_align: HAlign,
    pub v_align: VAlign,
    /// Long text breaks into lines inside the cell.
    pub wrap: bool,
    pub borders: CellBorders,
    /// The cell may be changed on a protected sheet (cells are locked by default, PD-216).
    pub unlocked: bool,
    /// The cell is locked inside an unlocked row or column (a locked cell with no format otherwise carries
    /// none, which would read as the row's or column's lock).
    pub force_locked: bool,
    /// A protected sheet does not show the formula of the cell in the formula bar (PD-216).
    pub formula_hidden: bool,
    /// Solid fill of the cell as `0xRRGGBB`; `None` is no fill (PD-227).
    pub fill: Option<u32>,
    /// Font colour as `0xRRGGBB`; `None` is the automatic colour (PD-227).
    pub font_color: Option<u32>,
    /// Font family id: `0` keeps the workbook default font, `1..=MAX_FONT_FACES` names the 1-based
    /// entry in [`super::SheetStyling::fonts`] (PD-244).
    pub font: u16,
    /// Text rotation angle in degrees (`-90..=90`, `0` horizontal, `255` vertical stacked; PD-356, PD-483).
    pub text_rotation: i16,
    /// Horizontal indent level (`0..=MAX_CELL_INDENT`, ECMA-376 §18.8.1 `indent`; PD-483).
    pub indent: u8,
    /// The named cell style the cell is made from: `0` none, `1..=MAX_CELL_STYLES` the 1-based entry of
    /// [`super::SheetStyling::cell_styles`] (PD-404).
    pub cell_style: u16,
}

/// Style identity for $O(1)$ word comparison and hashing: one packed 64-bit word
/// (`size_centipt << 40 | locked << 27 | hidden << 26 | unlocked << 25 | wrap << 24 | num_fmt << 8 | v_align << 6 | h_align << 4 | flags`, the
/// size compared in hundredths of a point), one word holding the fill, font colour and named style id,
/// and four border words with the 4-bit indent level (`0..=15`) packed into the unused high nibble of `borders[0]`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default)]
pub(crate) struct StyleKey {
    bits: u64,
    colors: u64,
    borders: [u32; 4],
}

impl StyleKey {
    /// The key of a cell with a hyperlink and no look of its own.
    pub(crate) const LINK_ONLY: Self = Self {
        bits: LINK_BIT,
        colors: 0,
        borders: NO_BORDERS,
    };

    #[inline]
    pub(crate) const fn flags(self) -> u8 {
        (self.bits & FLAGS_MASK) as u8
    }

    #[inline]
    pub(crate) const fn h_align(self) -> HAlign {
        match (self.bits >> H_ALIGN_SHIFT) & 3 {
            1 => HAlign::Left,
            2 => HAlign::Center,
            3 => HAlign::Right,
            _ => HAlign::General,
        }
    }

    #[inline]
    pub(crate) const fn v_align(self) -> VAlign {
        match (self.bits >> V_ALIGN_SHIFT) & 3 {
            1 => VAlign::Top,
            2 => VAlign::Center,
            _ => VAlign::Bottom,
        }
    }

    #[inline]
    pub(crate) const fn wrap(self) -> bool {
        self.bits & WRAP_BIT != 0
    }

    #[inline]
    pub(crate) const fn borders(self) -> CellBorders {
        CellBorders {
            top: BorderEdge::from_bits(self.borders[0] & BORDER_EDGE_MASK),
            right: BorderEdge::from_bits(self.borders[1]),
            bottom: BorderEdge::from_bits(self.borders[2]),
            left: BorderEdge::from_bits(self.borders[3]),
        }
    }

    #[inline]
    pub(crate) const fn unlocked(self) -> bool {
        self.bits & UNLOCKED_BIT != 0
    }

    #[inline]
    pub(crate) const fn force_locked(self) -> bool {
        self.bits & FORCE_LOCKED_BIT != 0
    }

    #[inline]
    pub(crate) const fn link(self) -> bool {
        self.bits & LINK_BIT != 0
    }

    /// The key of the same cell with a hyperlink on it.
    #[inline]
    pub(crate) const fn with_link(self) -> Self {
        Self {
            bits: self.bits | LINK_BIT,
            ..self
        }
    }

    #[inline]
    pub(crate) const fn formula_hidden(self) -> bool {
        self.bits & FORMULA_HIDDEN_BIT != 0
    }

    #[inline]
    pub(crate) const fn bold(self) -> bool {
        (self.flags() & STYLE_BOLD) != 0
    }

    #[inline]
    pub(crate) const fn italic(self) -> bool {
        (self.flags() & STYLE_ITALIC) != 0
    }

    #[inline]
    pub(crate) const fn underline(self) -> bool {
        (self.flags() & STYLE_UNDERLINE) != 0
    }

    #[inline]
    pub(crate) const fn strike(self) -> bool {
        (self.flags() & STYLE_STRIKE) != 0
    }

    #[inline]
    pub(crate) const fn num_fmt(self) -> u16 {
        ((self.bits >> NUM_FMT_SHIFT) & 0xFFFF) as u16
    }

    /// The key with the number format id replaced (workbook-wide ids differ from a sheet's).
    #[inline]
    pub(crate) const fn with_num_fmt(self, id: u16) -> Self {
        Self {
            bits: (self.bits & !(0xFFFF << NUM_FMT_SHIFT)) | ((id as u64) << NUM_FMT_SHIFT),
            ..self
        }
    }

    #[inline]
    pub(crate) const fn font(self) -> u16 {
        ((self.bits >> FONT_SHIFT) & FONT_MASK) as u16
    }

    /// The key with the font family id replaced (workbook-wide ids differ from a sheet's).
    #[inline]
    pub(crate) const fn with_font(self, id: u16) -> Self {
        Self {
            bits: (self.bits & !(FONT_MASK << FONT_SHIFT))
                | (((id as u64) & FONT_MASK) << FONT_SHIFT),
            ..self
        }
    }

    #[inline]
    pub(crate) const fn fill(self) -> Option<u32> {
        word_color(self.colors)
    }

    #[inline]
    pub(crate) const fn font_color(self) -> Option<u32> {
        word_color(self.colors >> FONT_COLOR_SHIFT)
    }

    /// The key reduced to what the font element of a style depends on: the flags, the family, the size and the colour.
    #[inline]
    pub(crate) const fn font_part(self) -> Self {
        Self {
            bits: self.bits
                & (FLAGS_MASK | LINK_BIT | (FONT_MASK << FONT_SHIFT) | (SIZE_MASK << SIZE_SHIFT)),
            colors: self.colors & (COLOR_WORD_MASK << FONT_COLOR_SHIFT),
            borders: NO_BORDERS,
        }
    }

    #[inline]
    pub(crate) const fn size_centipt(self) -> Option<u32> {
        let centi = ((self.bits >> SIZE_SHIFT) & SIZE_MASK) as u32;
        if centi == 0 {
            None
        } else {
            Some(centi)
        }
    }

    #[inline]
    pub(crate) const fn text_rotation(self) -> i16 {
        let raw = ((self.bits >> ROT_SHIFT) & ROT_MASK) as u8 as i8;
        if raw == VERTICAL_TEXT_ROTATION_PACKED {
            VERTICAL_TEXT_ROTATION
        } else {
            raw as i16
        }
    }

    #[inline]
    pub(crate) const fn indent(self) -> u8 {
        ((self.borders[0] >> INDENT_SHIFT) & INDENT_MASK) as u8
    }

    /// The cell style the cell is made from (`0` none).
    #[inline]
    pub(crate) const fn cell_style(self) -> u16 {
        ((self.colors >> NAMED_SHIFT) & NAMED_MASK) as u16
    }
}

impl CellStyle {
    #[inline]
    pub const fn flags(&self) -> u8 {
        (if self.bold { STYLE_BOLD } else { 0 })
            | (if self.italic { STYLE_ITALIC } else { 0 })
            | (if self.underline { STYLE_UNDERLINE } else { 0 })
            | (if self.strike { STYLE_STRIKE } else { 0 })
    }

    /// A style that changes nothing relative to the default cell.
    #[inline]
    pub fn is_plain(&self) -> bool {
        self.flags() == 0
            && self.size_pt.is_none()
            && self.num_fmt == 0
            && self.h_align == HAlign::General
            && self.v_align == VAlign::Bottom
            && !self.wrap
            && self.borders.is_none()
            && !self.unlocked
            && !self.force_locked
            && !self.formula_hidden
            && self.fill.is_none()
            && self.font_color.is_none()
            && self.font == 0
            && self.text_rotation == 0
            && self.indent == 0
            && self.cell_style == 0
    }

    #[inline]
    pub(crate) fn key(&self) -> StyleKey {
        let centi = self
            .size_pt
            .map_or(0u64, |s| ((s * 100.0).round() as u32) as u64);
        let rot_i8 = if self.text_rotation == VERTICAL_TEXT_ROTATION {
            VERTICAL_TEXT_ROTATION_PACKED
        } else {
            self.text_rotation
                .clamp(MIN_TEXT_ROTATION, MAX_TEXT_ROTATION) as i8
        };
        let rot = (rot_i8 as u8) as u64;
        StyleKey {
            bits: ((rot & ROT_MASK) << ROT_SHIFT)
                | ((centi & SIZE_MASK) << SIZE_SHIFT)
                | ((u64::from(self.font) & FONT_MASK) << FONT_SHIFT)
                | (u64::from(self.force_locked) * FORCE_LOCKED_BIT)
                | (u64::from(self.formula_hidden) * FORMULA_HIDDEN_BIT)
                | (u64::from(self.unlocked) * UNLOCKED_BIT)
                | (u64::from(self.wrap) * WRAP_BIT)
                | (u64::from(self.num_fmt) << NUM_FMT_SHIFT)
                | ((self.v_align as u64) << V_ALIGN_SHIFT)
                | ((self.h_align as u64) << H_ALIGN_SHIFT)
                | u64::from(self.flags()),
            colors: color_word(self.fill)
                | (color_word(self.font_color) << FONT_COLOR_SHIFT)
                | ((u64::from(self.cell_style) & NAMED_MASK) << NAMED_SHIFT),
            borders: [
                (self.borders.top.bits() & BORDER_EDGE_MASK)
                    | (u32::from(self.indent.min(MAX_CELL_INDENT)) << INDENT_SHIFT),
                self.borders.right.bits(),
                self.borders.bottom.bits(),
                self.borders.left.bits(),
            ],
        }
    }
}
