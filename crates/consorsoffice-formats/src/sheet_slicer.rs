//! Table slicer DTO bound to a zero-based column offset of [`crate::SheetTable`] (PD-242).

use crate::sheet_styling::sheet_table::MAX_TABLE_TEXT_CHARS;

/// Slicers one table may hold.
pub const MAX_SLICERS_PER_TABLE: usize = 64;
/// Slicers all tables of a workbook may hold together.
pub const MAX_SLICERS_TOTAL: usize = 256;
pub const MIN_SLICER_DIM_PX: u32 = 80;
pub const MAX_SLICER_DIM_PX: u32 = 2_000;
pub const MAX_SLICER_POS_PX: u32 = 65_535;

/// One visual filter slicer bound to a zero-based column offset of its parent [`crate::SheetTable`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TableSlicer {
    pub col: u32,
    pub caption: String,
    pub left: u32,
    pub top: u32,
    pub width: u32,
    pub height: u32,
    pub multi_select: bool,
}

impl TableSlicer {
    pub fn within_bounds(&self, table_width: u32) -> bool {
        let len = self.caption.chars().count();
        self.col < table_width
            && (1..=MAX_TABLE_TEXT_CHARS).contains(&len)
            && !self
                .caption
                .chars()
                .any(|c| c.is_control() && !matches!(c, '\t' | '\n' | '\r'))
            && self.left <= MAX_SLICER_POS_PX
            && self.top <= MAX_SLICER_POS_PX
            && (MIN_SLICER_DIM_PX..=MAX_SLICER_DIM_PX).contains(&self.width)
            && (MIN_SLICER_DIM_PX..=MAX_SLICER_DIM_PX).contains(&self.height)
    }
}
