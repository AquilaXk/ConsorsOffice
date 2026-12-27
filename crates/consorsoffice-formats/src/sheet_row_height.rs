//! Worksheet row heights and custom-height flags (PD-278, PD-286, PD-300).
//!
//! Directly follows ECMA-376 Part 1 §18.3.1.73 (`row@ht`, `row@customHeight`), §18.3.1.81
//! (`sheetFormatPr@defaultRowHeight`, `customHeight`), and OASIS ODF 1.3 §17.17
//! (`style:row-height`, `style:use-optimal-row-height`), enforcing the standard `409 pt` ceiling
//! and explicit row-count bounds on untrusted payloads.

use crate::sheet_styling::format_centipt;
use crate::SheetStyling;
use std::collections::BTreeMap;

/// The tallest row, in hundredths of a point (409 pt).
pub const MAX_ROW_HEIGHT_CENTIPT: u32 = 40_900;
/// Rows with a height one sheet may carry.
pub const MAX_ROW_HEIGHTS: usize = 100_000;
/// The height the page draws a row at when a sheet has no default row height of a user, in CSS pixels (`sheet-grid.js`
/// `ROW_H`). Matches `16.5 pt` (`16.5 * 96 / 72 = 22 px`), the standard Korean edition row height.
pub const GRID_ROW_PX: f64 = 22.0;
/// Standard default row height in hundredths of a point (`16.5 pt`, Malgun Gothic 11 pt).
pub const STANDARD_ROW_HEIGHT_CENTIPT: u32 = 1650;
/// Non-standard Latin default row height in hundredths of a point (`15 pt`, Calibri 11 pt).
pub const CALIBRI_ROW_HEIGHT_CENTIPT: u32 = 1500;

const PX_PER_PT: f64 = 4.0 / 3.0;

/// The height of one row. `custom` is true when a user set it; a height that follows the content is kept as the
/// file gave it, so a file that is read and written again keeps it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct RowHeight {
    /// Hundredths of a point, `1..=`[`MAX_ROW_HEIGHT_CENTIPT`].
    pub centipt: u32,
    pub custom: bool,
}

/// Zero-based row to its height.
pub type RowHeights = BTreeMap<u32, RowHeight>;

impl RowHeight {
    /// The height of `points`, rounded to hundredths; none for a value that is not finite, is not above 0 (a row of
    /// height 0 is a hidden row, which has its own flag) or is above 409 pt.
    pub fn from_points(points: f64, custom: bool) -> Option<Self> {
        if !points.is_finite()
            || points <= 0.0
            || points > f64::from(MAX_ROW_HEIGHT_CENTIPT) / 100.0
        {
            return None;
        }
        let centipt = (points * 100.0).round() as u32;
        (centipt > 0).then_some(Self { centipt, custom })
    }

    /// The height from a text (`"15.75"`), none for anything [`Self::from_points`] refuses.
    pub fn parse(text: &str, custom: bool) -> Option<Self> {
        Self::from_points(text.trim().parse().ok()?, custom)
    }

    /// The height in points as text without trailing zeros (`1575` -> `15.75`).
    pub fn points_text(self) -> String {
        format_centipt(self.centipt)
    }

    /// The height in CSS pixels.
    pub fn px(self) -> f64 {
        f64::from(self.centipt) / 100.0 * PX_PER_PT
    }
}

/// Default `defaultRowHeight` in hundredths of a point for a workbook's default font: `1650` (`16.5 pt`) for the
/// Korean standard (None or Malgun Gothic 11 pt), otherwise `1500` (`15 pt`).
pub fn default_row_centipt_for_font(font: Option<&crate::DefaultFont>) -> u32 {
    match font {
        None => STANDARD_ROW_HEIGHT_CENTIPT,
        Some(f)
            if (f.name() == crate::STANDARD_FONT_NAME
                || f.name().eq_ignore_ascii_case("malgun gothic"))
                && (f.size_pt() - crate::STANDARD_FONT_SIZE_PT).abs() < 1e-6 =>
        {
            STANDARD_ROW_HEIGHT_CENTIPT
        }
        Some(_) => CALIBRI_ROW_HEIGHT_CENTIPT,
    }
}

/// Whether `heights` and the sheet's default row height fit the model of a sheet with `max_row` rows: at most
/// [`MAX_ROW_HEIGHTS`] rows, all inside the sheet, every height in range.
pub fn row_heights_within_bounds(
    heights: &RowHeights,
    default: Option<RowHeight>,
    max_row: u32,
) -> bool {
    let in_range = |h: &RowHeight| (1..=MAX_ROW_HEIGHT_CENTIPT).contains(&h.centipt);
    heights.len() <= MAX_ROW_HEIGHTS
        && heights
            .last_key_value()
            .is_none_or(|(&row, _)| row < max_row)
        && heights.values().all(in_range)
        && default.as_ref().is_none_or(in_range)
}

impl SheetStyling {
    /// The default row height a user set. One that follows the font (`customHeight` off) is the program's own measure of
    /// a row: the page keeps its grid row height for it (PD-286) and an ODS file does not carry it (PD-300).
    pub fn user_default_row_height(&self) -> Option<RowHeight> {
        self.default_row_height.filter(|h| h.custom)
    }

    /// The height in CSS pixels of the visible `row` as the page draws it: the height of the row, else the default row
    /// height a user set, else `grid_px`.
    pub fn row_height_px(&self, row: u32, grid_px: f64) -> f64 {
        self.row_heights
            .get(&row)
            .map_or_else(|| self.base_row_px(grid_px), |h| h.px())
    }

    /// The height in CSS pixels of a row with no height of its own: the default row height a user set, else `grid_px`.
    pub fn base_row_px(&self, grid_px: f64) -> f64 {
        self.user_default_row_height()
            .map_or(grid_px, RowHeight::px)
    }

    /// The height `row` takes on the page and in the PDF (PD-287, PD-299): none for a hidden row, else
    /// [`Self::row_height_px`]. The one rule the page, the PDF and the position of pictures and charts share.
    pub fn shown_row_px(&self, row: u32, grid_px: f64) -> f64 {
        if self.row_hidden(row) {
            0.0
        } else {
            self.row_height_px(row, grid_px)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn heights_are_finite_points_up_to_409() {
        assert_eq!(RowHeight::parse("15.75", true).unwrap().centipt, 1575);
        assert_eq!(RowHeight::parse(" 409 ", false).unwrap().centipt, 40_900);
        for bad in [
            "0", "-1", "409.01", "NaN", "inf", "1e400", "", "abc", "0.004",
        ] {
            assert!(RowHeight::parse(bad, true).is_none(), "{bad}");
        }
        assert_eq!(
            RowHeight::parse("14.4", true).unwrap().points_text(),
            "14.4"
        );
        assert!((RowHeight::parse("30", true).unwrap().px() - 40.0).abs() < 1e-9);
    }

    #[test]
    fn bounds_check_count_rows_and_values() {
        let one = RowHeight::parse("20", true).unwrap();
        let mut heights = RowHeights::from([(5, one)]);
        assert!(row_heights_within_bounds(&heights, None, 6));
        assert!(!row_heights_within_bounds(&heights, None, 5));
        heights.insert(
            1,
            RowHeight {
                centipt: 0,
                custom: true,
            },
        );
        assert!(!row_heights_within_bounds(&heights, None, 6));
        heights.insert(
            1,
            RowHeight {
                centipt: MAX_ROW_HEIGHT_CENTIPT + 1,
                custom: true,
            },
        );
        assert!(!row_heights_within_bounds(&heights, None, 6));
        let many: RowHeights = (0..=MAX_ROW_HEIGHTS as u32).map(|r| (r, one)).collect();
        assert!(!row_heights_within_bounds(&many, None, u32::MAX));
    }

    #[test]
    fn default_row_centipt_follows_font() {
        assert_eq!(default_row_centipt_for_font(None), 1650);
        let malgun_ascii = crate::DefaultFont::new("Malgun Gothic", 11.0);
        assert_eq!(default_row_centipt_for_font(malgun_ascii.as_ref()), 1650);
        let calibri = crate::DefaultFont::new("Calibri", 11.0);
        assert_eq!(default_row_centipt_for_font(calibri.as_ref()), 1500);
    }
}
