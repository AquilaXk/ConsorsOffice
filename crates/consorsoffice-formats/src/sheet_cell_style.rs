//! Per-cell style struct [`CellStyle`].

use super::sheet_look::{CellBorders, HAlign, VAlign};

/// Bounds of per-cell text rotation angle in degrees (`PD-356`), plus ECMA-376 vertical stacked text (`255`, `PD-483`).
pub const MIN_TEXT_ROTATION: i16 = -90;
pub const MAX_TEXT_ROTATION: i16 = 90;
pub const VERTICAL_TEXT_ROTATION: i16 = 255;
/// Maximum per-cell horizontal indent level (`0..=15`, ECMA-376 §18.8.1 `indent`, `PD-483`).
pub const MAX_CELL_INDENT: u8 = 15;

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
}
