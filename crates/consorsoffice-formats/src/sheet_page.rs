//! Worksheet print page setup model (PD-213).
//!
//! Directly follows ECMA-376 Part 1 §18.3.1.62 (`pageSetup`: `paperSize`, `scale`,
//! `fitToWidth`, `fitToHeight`, `orientation`), §18.3.1.63 (`pageMargins`), §18.3.1.65
//! (`pageSetUpPr@fitToPage`), §18.3.1.70 (`printOptions`), §18.2.5 (`_xlnm.Print_Area` and
//! `_xlnm.Print_Titles`), and OASIS ODF 1.3 `style:page-layout-properties` / `table:print-ranges`.
//!
//! All dimensions, counts, scales, and margins are explicitly bounded to prevent unbounded
//! pagination from untrusted payloads.

use std::collections::BTreeMap;

use crate::rich_image::RichImage;
use crate::CellBox;

/// Print ranges one sheet may carry.
pub const MAX_PRINT_RANGES: usize = 64;
/// Rows and columns repeated on every page. A page rarely holds more than a few dozen rows.
pub const MAX_TITLE_ROWS: u32 = 256;
pub const MAX_TITLE_COLS: u32 = 64;
/// The scale in percent (ECMA-376 18.3.1.62 `scale`).
pub const MIN_PAGE_SCALE: u16 = 10;
pub const MAX_PAGE_SCALE: u16 = 400;
/// Pages across or down a fitted sheet may cover.
pub const MAX_FIT_PAGES: u16 = 1_000;
/// Manual page breaks one axis of a sheet may carry (the spreadsheet program's own limit).
pub const MAX_PAGE_BREAKS: usize = 1_026;
/// Largest margin, in thousandths of an inch (22 inches, as for a document page).
pub const MAX_MARGIN_MILS: u32 = 22_000;
/// Largest first page number a sheet may start at.
pub const MAX_FIRST_PAGE_NUMBER: u32 = 32_767;
/// Largest print quality, in dots per inch.
pub const MAX_PRINT_QUALITY_DPI: u16 = 4_800;
/// Most characters one side of a header or footer may carry.
pub const MAX_HF_SIDE_CHARS: usize = 255;

/// Paper sizes by the code of `pageSetup@paperSize` (ECMA-376 18.18.52 `ST_PaperSize`).
pub const PAPER_LETTER: u16 = 1;
pub const PAPER_LEGAL: u16 = 5;
pub const PAPER_A3: u16 = 8;
pub const PAPER_A4: u16 = 9;
pub const PAPER_B4: u16 = 12;
pub const PAPER_B5: u16 = 13;
/// The papers the page setup offers, in the order of the list.
pub const PAPER_CHOICES: [u16; 6] = [
    PAPER_A4,
    PAPER_A3,
    PAPER_B4,
    PAPER_B5,
    PAPER_LETTER,
    PAPER_LEGAL,
];
/// Highest `paperSize` code of the standard.
pub const MAX_PAPER_CODE: u16 = 118;

/// How much of the sheet goes on a page: a percentage, or a fit to a number of pages across and down
/// (`0` leaves that direction as long as it needs).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PageScale {
    Percent(u16),
    Fit { width: u16, height: u16 },
}

/// Margins in thousandths of an inch (`pageMargins` counts inches).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PageMargins {
    pub left: u32,
    pub right: u32,
    pub top: u32,
    pub bottom: u32,
    pub header: u32,
    pub footer: u32,
}

impl PageMargins {
    /// What a worksheet without `pageMargins` prints with (ECMA-376 18.3.1.63 gives no default; the usual
    /// spreadsheet value is 0.7 inch at the sides, 0.75 above and below, 0.3 for the header and footer).
    pub const NORMAL: Self = Self {
        left: 700,
        right: 700,
        top: 750,
        bottom: 750,
        header: 300,
        footer: 300,
    };

    pub fn within_bounds(&self) -> bool {
        [
            self.left,
            self.right,
            self.top,
            self.bottom,
            self.header,
            self.footer,
        ]
        .iter()
        .all(|v| *v <= MAX_MARGIN_MILS)
    }
}

/// The left, center and right text of one header or footer.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct HfSides {
    pub left: String,
    pub center: String,
    pub right: String,
}

impl HfSides {
    pub fn is_empty(&self) -> bool {
        self.left.is_empty() && self.center.is_empty() && self.right.is_empty()
    }

    pub fn within_bounds(&self) -> bool {
        [&self.left, &self.center, &self.right]
            .iter()
            .all(|text| text.chars().count() <= MAX_HF_SIDE_CHARS)
    }
}

/// The preset a page setup list names for a header or footer.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HfPreset {
    Page,
    PageTotal,
    Date,
    Time,
    FileName,
    SheetName,
    Custom,
}

impl HfPreset {
    pub const ALL: [Self; 7] = [
        Self::Page,
        Self::PageTotal,
        Self::Date,
        Self::Time,
        Self::FileName,
        Self::SheetName,
        Self::Custom,
    ];

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Page => "page",
            Self::PageTotal => "pageTotal",
            Self::Date => "date",
            Self::Time => "time",
            Self::FileName => "fileName",
            Self::SheetName => "sheetName",
            Self::Custom => "custom",
        }
    }

    pub fn from_str(text: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|p| p.as_str() == text)
    }
}

/// A picture in a sheet's header or footer, with the brightness the picture format dialog sets.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HeaderFooterPicture {
    pub image: RichImage,
    /// Brightness adjustment, -100 to 100 (0 is the picture as stored).
    pub brightness: i16,
}

impl HeaderFooterPicture {
    pub fn within_bounds(&self) -> bool {
        (-100..=100).contains(&self.brightness)
    }
}

/// One side of one header/footer variant a picture can sit in: the left, center or right
/// section of the odd, even or first-page header or footer (18 slots).
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum HfSlot {
    HeaderLeft,
    HeaderCenter,
    HeaderRight,
    FooterLeft,
    FooterCenter,
    FooterRight,
    EvenHeaderLeft,
    EvenHeaderCenter,
    EvenHeaderRight,
    EvenFooterLeft,
    EvenFooterCenter,
    EvenFooterRight,
    FirstHeaderLeft,
    FirstHeaderCenter,
    FirstHeaderRight,
    FirstFooterLeft,
    FirstFooterCenter,
    FirstFooterRight,
}

impl HfSlot {
    pub const ALL: [Self; 18] = [
        Self::HeaderLeft,
        Self::HeaderCenter,
        Self::HeaderRight,
        Self::FooterLeft,
        Self::FooterCenter,
        Self::FooterRight,
        Self::EvenHeaderLeft,
        Self::EvenHeaderCenter,
        Self::EvenHeaderRight,
        Self::EvenFooterLeft,
        Self::EvenFooterCenter,
        Self::EvenFooterRight,
        Self::FirstHeaderLeft,
        Self::FirstHeaderCenter,
        Self::FirstHeaderRight,
        Self::FirstFooterLeft,
        Self::FirstFooterCenter,
        Self::FirstFooterRight,
    ];

    /// The six variant names of the app JSON and the header/footer model.
    pub const VARIANTS: [&'static str; 6] = [
        "header",
        "footer",
        "evenHeader",
        "evenFooter",
        "firstHeader",
        "firstFooter",
    ];
    pub const SIDES: [&'static str; 3] = ["left", "center", "right"];

    pub fn variant(self) -> &'static str {
        match self {
            Self::HeaderLeft | Self::HeaderCenter | Self::HeaderRight => "header",
            Self::FooterLeft | Self::FooterCenter | Self::FooterRight => "footer",
            Self::EvenHeaderLeft | Self::EvenHeaderCenter | Self::EvenHeaderRight => "evenHeader",
            Self::EvenFooterLeft | Self::EvenFooterCenter | Self::EvenFooterRight => "evenFooter",
            Self::FirstHeaderLeft | Self::FirstHeaderCenter | Self::FirstHeaderRight => {
                "firstHeader"
            }
            Self::FirstFooterLeft | Self::FirstFooterCenter | Self::FirstFooterRight => {
                "firstFooter"
            }
        }
    }

    pub fn side(self) -> &'static str {
        match self {
            Self::HeaderLeft
            | Self::FooterLeft
            | Self::EvenHeaderLeft
            | Self::EvenFooterLeft
            | Self::FirstHeaderLeft
            | Self::FirstFooterLeft => "left",
            Self::HeaderCenter
            | Self::FooterCenter
            | Self::EvenHeaderCenter
            | Self::EvenFooterCenter
            | Self::FirstHeaderCenter
            | Self::FirstFooterCenter => "center",
            Self::HeaderRight
            | Self::FooterRight
            | Self::EvenHeaderRight
            | Self::EvenFooterRight
            | Self::FirstHeaderRight
            | Self::FirstFooterRight => "right",
        }
    }

    pub fn from_variant_side(variant: &str, side: &str) -> Option<Self> {
        Self::ALL
            .into_iter()
            .find(|slot| slot.variant() == variant && slot.side() == side)
    }

    /// The VML shape id of the section: the odd header/footer ids `LH1`/`CH1`/`RH1`/`LF1`/`CF1`/`RF1`
    /// follow the legacy header/footer picture convention; the even and first-page ids extend the
    /// same pattern (`LEH1`…/`LFH1`…). ECMA-376 §18.3.1.37 defines `drawingHF` with per-slot shape
    /// ids, but MS-OI29500 §2.1.617 states it is ignored, and the VML shape id naming is not defined
    /// by the standard, so the even/first-page ids remain an unverified compatibility extension.
    pub fn shape_id(self) -> &'static str {
        match self {
            Self::HeaderLeft => "LH1",
            Self::HeaderCenter => "CH1",
            Self::HeaderRight => "RH1",
            Self::FooterLeft => "LF1",
            Self::FooterCenter => "CF1",
            Self::FooterRight => "RF1",
            Self::EvenHeaderLeft => "LEH1",
            Self::EvenHeaderCenter => "CEH1",
            Self::EvenHeaderRight => "REH1",
            Self::EvenFooterLeft => "LEF1",
            Self::EvenFooterCenter => "CEF1",
            Self::EvenFooterRight => "REF1",
            Self::FirstHeaderLeft => "LFH1",
            Self::FirstHeaderCenter => "CFH1",
            Self::FirstHeaderRight => "RFH1",
            Self::FirstFooterLeft => "LFF1",
            Self::FirstFooterCenter => "CFF1",
            Self::FirstFooterRight => "RFF1",
        }
    }

    pub fn from_shape_id(id: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|slot| slot.shape_id() == id)
    }
}

/// Whether a header/footer side text carries the picture token (`&[그림]` in the app or `&G` in a file).
pub fn hf_text_has_picture_token(text: &str) -> bool {
    text.contains("&[그림]") || text.contains("&G")
}

/// The header and footer of one worksheet (ECMA-376 18.3.1.46 `headerFooter`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HeaderFooter {
    pub header: HfSides,
    pub footer: HfSides,
    pub even_header: HfSides,
    pub even_footer: HfSides,
    pub first_header: HfSides,
    pub first_footer: HfSides,
    pub header_preset: Option<HfPreset>,
    pub footer_preset: Option<HfPreset>,
    pub even_header_preset: Option<HfPreset>,
    pub even_footer_preset: Option<HfPreset>,
    pub first_header_preset: Option<HfPreset>,
    pub first_footer_preset: Option<HfPreset>,
    pub first_page_different: bool,
    pub odd_even_different: bool,
    /// `headerFooter@scaleWithDoc` (default true).
    pub scale_with_doc: bool,
    /// `headerFooter@alignWithMargins` (default true).
    pub align_with_margins: bool,
    /// The pictures of each section (left/center/right of every variant). A picture is shown where
    /// the side text carries `&[그림]`/`&G`; a legacy single picture is expanded into the slots that
    /// carry the token when read.
    pub pictures: BTreeMap<HfSlot, HeaderFooterPicture>,
}

impl Default for HeaderFooter {
    fn default() -> Self {
        Self {
            header: HfSides::default(),
            footer: HfSides::default(),
            even_header: HfSides::default(),
            even_footer: HfSides::default(),
            first_header: HfSides::default(),
            first_footer: HfSides::default(),
            header_preset: None,
            footer_preset: None,
            even_header_preset: None,
            even_footer_preset: None,
            first_header_preset: None,
            first_footer_preset: None,
            first_page_different: false,
            odd_even_different: false,
            scale_with_doc: true,
            align_with_margins: true,
            pictures: BTreeMap::new(),
        }
    }
}

impl HeaderFooter {
    pub fn is_default(&self) -> bool {
        *self == Self::default()
    }

    pub fn sides(&self, variant: &str) -> Option<&HfSides> {
        match variant {
            "header" => Some(&self.header),
            "footer" => Some(&self.footer),
            "evenHeader" => Some(&self.even_header),
            "evenFooter" => Some(&self.even_footer),
            "firstHeader" => Some(&self.first_header),
            "firstFooter" => Some(&self.first_footer),
            _ => None,
        }
    }

    pub fn slot_text(&self, slot: HfSlot) -> &str {
        let Some(sides) = self.sides(slot.variant()) else {
            return "";
        };
        match slot.side() {
            "left" => &sides.left,
            "center" => &sides.center,
            _ => &sides.right,
        }
    }

    /// The slots whose text carries a picture token, in [`HfSlot::ALL`] order.
    pub fn picture_token_slots(&self) -> Vec<HfSlot> {
        HfSlot::ALL
            .into_iter()
            .filter(|slot| hf_text_has_picture_token(self.slot_text(*slot)))
            .collect()
    }

    pub fn within_bounds(&self) -> bool {
        [
            &self.header,
            &self.footer,
            &self.even_header,
            &self.even_footer,
            &self.first_header,
            &self.first_footer,
        ]
        .iter()
        .all(|sides| sides.within_bounds())
            && self
                .pictures
                .values()
                .all(HeaderFooterPicture::within_bounds)
    }
}

/// The page setup of one worksheet; the default prints the used range on the printer's paper at 100%.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SheetPage {
    pub landscape: bool,
    /// `pageSetup@paperSize`; `None` is the printer's own paper.
    pub paper: Option<u16>,
    /// `None` is [`PageMargins::NORMAL`].
    pub margins: Option<PageMargins>,
    pub scale: PageScale,
    pub center_horizontal: bool,
    pub center_vertical: bool,
    pub grid_lines: bool,
    pub headings: bool,
    /// The print area as zero-based rectangles; empty prints the used range.
    pub print_area: Vec<CellBox>,
    /// Rows and columns repeated on every page: zero-based inclusive runs.
    pub title_rows: Option<(u32, u32)>,
    pub title_cols: Option<(u32, u32)>,
    /// The manual page breaks (PD-391): the zero-based row or column that starts a new page, sorted, each once and past the
    /// first line (`rowBreaks/brk@id` of the file counts the rows above the break, which is the same number).
    pub row_breaks: Vec<u32>,
    pub col_breaks: Vec<u32>,
    /// `pageSetup@firstPageNumber`; `None` starts at 1.
    pub first_page_number: Option<u32>,
    /// `pageSetup@horizontalDpi` and `@verticalDpi` in dots per inch; `None` is the printer's own quality.
    pub print_quality: Option<u16>,
    /// `headerFooter`; `None` has no header or footer.
    pub header_footer: Option<HeaderFooter>,
}

impl Default for SheetPage {
    fn default() -> Self {
        Self {
            landscape: false,
            paper: None,
            margins: None,
            scale: PageScale::Percent(100),
            center_horizontal: false,
            center_vertical: false,
            grid_lines: false,
            headings: false,
            print_area: Vec::new(),
            title_rows: None,
            title_cols: None,
            row_breaks: Vec::new(),
            col_breaks: Vec::new(),
            first_page_number: None,
            print_quality: None,
            header_footer: None,
        }
    }
}

/// Whether `breaks` is a sorted list of distinct lines past the first and inside a sheet of `limit` lines, within the count bound.
fn breaks_within(breaks: &[u32], limit: u32) -> bool {
    breaks.len() <= MAX_PAGE_BREAKS
        && breaks.iter().all(|b| (1..limit).contains(b))
        && breaks.windows(2).all(|pair| pair[0] < pair[1])
}

/// `breaks` made valid: out of the sheet or repeated entries go, the rest is sorted and cut at the bound.
pub(crate) fn clean_breaks(breaks: impl IntoIterator<Item = u32>, limit: u32) -> Vec<u32> {
    let mut out: Vec<u32> = breaks
        .into_iter()
        .filter(|b| (1..limit).contains(b))
        .collect();
    out.sort_unstable();
    out.dedup();
    out.truncate(MAX_PAGE_BREAKS);
    out
}

fn run_within(run: Option<(u32, u32)>, limit: u32, max: u32) -> bool {
    run.is_none_or(|(a, b)| a <= b && b < limit && b - a < max)
}

impl SheetPage {
    pub fn is_default(&self) -> bool {
        *self == Self::default()
    }

    /// Whether the scale, the margins and the paper are in range, and the print area and the repeated runs
    /// lie in a sheet of `max_row` rows and `max_col` columns and under the bounds.
    pub fn within_bounds(&self, max_row: u32, max_col: u32) -> bool {
        let scale_ok = match self.scale {
            PageScale::Percent(p) => (MIN_PAGE_SCALE..=MAX_PAGE_SCALE).contains(&p),
            PageScale::Fit { width, height } => width <= MAX_FIT_PAGES && height <= MAX_FIT_PAGES,
        };
        scale_ok
            && self.paper.is_none_or(|p| (1..=MAX_PAPER_CODE).contains(&p))
            && self.margins.is_none_or(|m| m.within_bounds())
            && self.print_area.len() <= MAX_PRINT_RANGES
            && self.print_area.iter().all(|b| {
                b.row0 <= b.row1 && b.col0 <= b.col1 && b.row1 < max_row && b.col1 < max_col
            })
            && run_within(self.title_rows, max_row, MAX_TITLE_ROWS)
            && run_within(self.title_cols, max_col, MAX_TITLE_COLS)
            && breaks_within(&self.row_breaks, max_row)
            && breaks_within(&self.col_breaks, max_col)
            && self
                .first_page_number
                .is_none_or(|n| (1..=MAX_FIRST_PAGE_NUMBER).contains(&n))
            && self
                .print_quality
                .is_none_or(|q| (1..=MAX_PRINT_QUALITY_DPI).contains(&q))
            && self
                .header_footer
                .as_ref()
                .is_none_or(HeaderFooter::within_bounds)
    }

    /// The paper's size in millimetres, upright (width, height); A4 for a code the page setup does not know.
    pub fn paper_mm(&self) -> (f64, f64) {
        match self.paper {
            Some(PAPER_LETTER) => (215.9, 279.4),
            Some(PAPER_LEGAL) => (215.9, 355.6),
            Some(PAPER_A3) => (297.0, 420.0),
            Some(PAPER_B4) => (257.0, 364.0),
            Some(PAPER_B5) => (182.0, 257.0),
            _ => (210.0, 297.0),
        }
    }
}

/// `mils` thousandths of an inch as the inches a file keeps: `0.7`, `0.75`, `1`.
pub(crate) fn mils_text(mils: u32) -> String {
    let text = format!("{}.{:03}", mils / 1000, mils % 1000);
    text.trim_end_matches('0').trim_end_matches('.').to_string()
}

/// Inches as thousandths of an inch (`0.7` is 700); `None` for a negative, a non-number or one over the bound.
pub(crate) fn inches_to_mils(text: &str) -> Option<u32> {
    let value = text.trim().parse::<f64>().ok()?;
    if !value.is_finite() || value < 0.0 {
        return None;
    }
    let mils = (value * 1000.0).round();
    (mils <= f64::from(MAX_MARGIN_MILS)).then_some(mils as u32)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn margins_are_exact_in_thousandths_of_an_inch() {
        for mils in [0, 1, 300, 700, 750, 1000, 1250, 22_000] {
            assert_eq!(inches_to_mils(&mils_text(mils)), Some(mils), "{mils}");
        }
        assert_eq!(mils_text(700), "0.7");
        assert_eq!(mils_text(1000), "1");
        assert_eq!(inches_to_mils("-0.1"), None);
        assert_eq!(inches_to_mils("23"), None);
        assert_eq!(inches_to_mils("NaN"), None);
    }

    #[test]
    fn bounds_cover_scale_pages_ranges_and_repeated_runs() {
        let ok = SheetPage::default();
        assert!(ok.within_bounds(100, 10));
        let mut bad = ok.clone();
        bad.scale = PageScale::Percent(9);
        assert!(!bad.within_bounds(100, 10));
        bad.scale = PageScale::Percent(401);
        assert!(!bad.within_bounds(100, 10));
        bad.scale = PageScale::Fit {
            width: 1,
            height: MAX_FIT_PAGES + 1,
        };
        assert!(!bad.within_bounds(100, 10));
        let mut bad = ok.clone();
        bad.title_rows = Some((0, MAX_TITLE_ROWS));
        assert!(!bad.within_bounds(1_000_000, 10));
        bad.title_rows = Some((5, 4));
        assert!(!bad.within_bounds(100, 10));
        let mut bad = ok.clone();
        bad.print_area = vec![CellBox::cell(0, 0); MAX_PRINT_RANGES + 1];
        assert!(!bad.within_bounds(100, 10));
        bad.print_area = vec![CellBox::cell(100, 0)];
        assert!(!bad.within_bounds(100, 10));
        let mut bad = ok.clone();
        bad.row_breaks = vec![5, 5];
        assert!(!bad.within_bounds(100, 10), "a break is listed once");
        bad.row_breaks = vec![0];
        assert!(!bad.within_bounds(100, 10), "no break before the first row");
        bad.row_breaks = vec![100];
        assert!(!bad.within_bounds(100, 10), "a break inside the sheet");
        bad.row_breaks = vec![3, 99];
        assert!(bad.within_bounds(100, 10));
        bad.col_breaks = vec![10];
        assert!(!bad.within_bounds(100, 10));
        assert_eq!(clean_breaks([9, 3, 3, 0, 500], 100), vec![3, 9]);
        let mut bad = ok;
        bad.margins = Some(PageMargins {
            left: MAX_MARGIN_MILS + 1,
            ..PageMargins::NORMAL
        });
        assert!(!bad.within_bounds(100, 10));
    }
}
