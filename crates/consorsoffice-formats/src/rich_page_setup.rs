//! The paper, margins and binding of a document's page setup (moved out of `rich_document.rs`, which keeps the
//! re-exports).

/// Page margins in twips, as a word processor's page setup gives them: `top` and `bottom` are the distances
/// from the page edge to the body (a taller header pushes the body down), `header` and `footer` the distances
/// from the page edge to the header and footer, `left` and `right` the distances to the body at the sides.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RichPageMargins {
    pub top: u32,
    pub bottom: u32,
    pub header: u32,
    pub footer: u32,
    pub left: u32,
    pub right: u32,
}

/// The paper as it is shown, in twips: a landscape page is wider than it is high.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RichPaper {
    pub width: u32,
    pub height: u32,
}

/// Where the pages are bound: one-sided (`Single`), facing pages (`Duplex`, the gutter alternates sides), at the
/// top, or as a folded booklet (`BookFold`, two pages on each sheet, DOCX `w:bookFoldPrinting`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum RichBindingKind {
    #[default]
    Single,
    Duplex,
    Top,
    BookFold,
}

/// The binding of the pages: its kind and the gutter in twips, added to the margin on the bound side (the reference
/// editor's page setup `제본`, `rhwp-studio/src/ui/page-setup-dialog.ts`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct RichBinding {
    pub kind: RichBindingKind,
    pub gutter: u32,
}

/// Paper sources of a section (DOCX `w:paperSrc`): the printer tray numbers of the first page and the other
/// pages. `0` is the printer default, so the all-zero value means the section names none.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct RichPaperSource {
    pub first: u16,
    pub other: u16,
}

impl RichPaperSource {
    pub fn is_default(&self) -> bool {
        self.first == 0 && self.other == 0
    }
}

/// Section direction (DOCX `w:bidi`): left-to-right unless the section is right-to-left.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum RichSectionDirection {
    #[default]
    LeftToRight,
    RightToLeft,
}

/// Text flow of a section (DOCX `w:textDirection`): horizontal unless vertical East Asian (`tbRl`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum RichTextDirection {
    #[default]
    Horizontal,
    Vertical,
}

/// Character grid of a section (DOCX `w:docGrid/@w:type`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum RichDocGridKind {
    #[default]
    Default,
    Lines,
    LinesAndChars,
    SnapToChars,
}

impl RichDocGridKind {
    pub fn wire_name(self) -> &'static str {
        match self {
            Self::Default => "default",
            Self::Lines => "lines",
            Self::LinesAndChars => "linesAndChars",
            Self::SnapToChars => "snapToChars",
        }
    }

    pub fn from_wire_name(name: &str) -> Option<Self> {
        match name {
            "default" => Some(Self::Default),
            "lines" => Some(Self::Lines),
            "linesAndChars" => Some(Self::LinesAndChars),
            "snapToChars" => Some(Self::SnapToChars),
            _ => None,
        }
    }
}

/// Character and line grid of a section (DOCX `w:docGrid`). `line_pitch` is the DOCX line pitch in twips and
/// `char_space` its raw character spacing; `chars_per_line` (1..=45) and `lines_per_page` (1..=50) are the page
/// setup dialog's counts.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct RichDocGrid {
    pub kind: RichDocGridKind,
    pub chars_per_line: u8,
    pub lines_per_page: u16,
    pub line_pitch: u16,
    pub char_space: i16,
}

/// Most characters per line and lines per page the character grid accepts.
pub const MAX_GRID_CHARS_PER_LINE: u8 = 45;
pub const MAX_GRID_LINES_PER_PAGE: u16 = 50;

/// Default drawing grid spacing in twips (0.125 in = 180 twips ≈ 3.2 mm).
pub const DEFAULT_DRAWING_GRID_SPACING_TWIPS: u32 = 180;
/// Maximum display frequency step for drawing gridlines (`w:display*DrawingGridEvery`).
pub const MAX_DRAWING_GRID_EVERY: u8 = 30;

/// Drawing grid settings of a document (`word/settings.xml`: `w:drawingGridHorizontalSpacing`,
/// `w:drawingGridVerticalSpacing`, `w:displayHorizontalDrawingGridEvery`,
/// `w:displayVerticalDrawingGridEvery`, `w:doNotUseMarginsForDrawingGridOrigin`,
/// `w:drawingGridHorizontalOrigin`, `w:drawingGridVerticalOrigin`; PD-1091).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RichDrawingGrid {
    pub horizontal_spacing: u32,
    pub vertical_spacing: u32,
    pub use_margins: bool,
    pub horizontal_origin: u32,
    pub vertical_origin: u32,
    pub display: bool,
    pub horizontal_every: u8,
    pub vertical_every: u8,
}

impl Default for RichDrawingGrid {
    fn default() -> Self {
        Self {
            horizontal_spacing: DEFAULT_DRAWING_GRID_SPACING_TWIPS,
            vertical_spacing: DEFAULT_DRAWING_GRID_SPACING_TWIPS,
            use_margins: true,
            horizontal_origin: 0,
            vertical_origin: 0,
            display: false,
            horizontal_every: 2,
            vertical_every: 1,
        }
    }
}

impl RichDrawingGrid {
    pub fn is_default(&self) -> bool {
        *self == Self::default()
    }

    pub fn within_bounds(&self) -> bool {
        (1..=MAX_PAGE_MARGIN_TWIPS).contains(&self.horizontal_spacing)
            && (1..=MAX_PAGE_MARGIN_TWIPS).contains(&self.vertical_spacing)
            && self.horizontal_origin <= MAX_PAGE_MARGIN_TWIPS
            && self.vertical_origin <= MAX_PAGE_MARGIN_TWIPS
            && self.horizontal_every <= MAX_DRAWING_GRID_EVERY
            && self.vertical_every <= MAX_DRAWING_GRID_EVERY
    }

    pub fn checked(self) -> Option<Self> {
        self.within_bounds().then_some(self)
    }
}

impl RichDocGrid {
    pub fn is_default(&self) -> bool {
        self.kind == RichDocGridKind::Default
            && self.chars_per_line == 0
            && self.lines_per_page == 0
            && self.line_pitch == 0
            && self.char_space == 0
    }

    pub fn within_bounds(&self) -> bool {
        self.chars_per_line <= MAX_GRID_CHARS_PER_LINE
            && self.lines_per_page <= MAX_GRID_LINES_PER_PAGE
    }
}

/// Largest page margin or paper side a document keeps, in twips (22 inches).
pub const MAX_PAGE_MARGIN_TWIPS: u32 = 31_680;
/// Least room the margins leave for the text on a page, in twips (10 mm, the limit of the reference editor's
/// page setup `rhwp-studio/src/core/page-body-limits.ts`).
pub const MIN_PAGE_BODY_TWIPS: u32 = 567;

impl RichPageMargins {
    /// The new-document page setup of the reference editor (A4: top 20 mm and bottom 15 mm margins, header
    /// and footer areas of 15 mm, side margins of 30 mm; `rhwp` `src/model/page.rs:36-51`, areas at
    /// `:238-269`), in this form: the header starts 20 mm from the top and the body 35 mm; the footer ends
    /// 15 mm from the bottom and the body 30 mm.
    pub const HWP_DEFAULT: Self = Self {
        top: 1984,
        bottom: 1701,
        header: 1134,
        footer: 850,
        left: 1701,
        right: 1701,
    };

    /// New-document page setup of the Korean word processor (A4: top 30 mm, other sides 25.4 mm,
    /// header 15 mm, footer 17.5 mm).
    pub const DOC_DEFAULT: Self = Self {
        top: 1701,
        bottom: 1440,
        header: 851,
        footer: 992,
        left: 1440,
        right: 1440,
    };

    /// ISO A4 blank document margins of the reference Pages app (`20 mm` sides/top/bottom, `12.5 mm` header, `15 mm` footer).
    pub const PAGES_DEFAULT: Self = Self {
        top: 1134,
        bottom: 1134,
        header: 709,
        footer: 850,
        left: 1134,
        right: 1134,
    };

    /// Whether every value is within [`MAX_PAGE_MARGIN_TWIPS`].
    pub fn within_bounds(&self) -> bool {
        [
            self.top,
            self.bottom,
            self.header,
            self.footer,
            self.left,
            self.right,
        ]
        .iter()
        .all(|v| *v <= MAX_PAGE_MARGIN_TWIPS)
    }
}

impl RichPaper {
    pub const A4: Self = Self {
        width: 11_906,
        height: 16_838,
    };

    /// Whether the sides are within [`MAX_PAGE_MARGIN_TWIPS`] and the `margins` leave at least
    /// [`MIN_PAGE_BODY_TWIPS`] of text width and height. The reference editor refuses a setup whose body
    /// would vanish.
    pub fn holds(&self, margins: &RichPageMargins) -> bool {
        self.holds_bound(margins, RichBinding::default())
    }

    /// [`Self::holds`] with the gutter, which takes room from the width (as the reference editor's body-size check
    /// counts it) and from the height of a page bound at the top.
    pub fn holds_bound(&self, margins: &RichPageMargins, binding: RichBinding) -> bool {
        let room = |side: u32, a: u32, b: u32| {
            side <= MAX_PAGE_MARGIN_TWIPS
                && side.saturating_sub(a).saturating_sub(b) >= MIN_PAGE_BODY_TWIPS
        };
        let (side_gutter, top_gutter) = match binding.kind {
            RichBindingKind::Top => (0, binding.gutter),
            _ => (binding.gutter, 0),
        };
        binding.gutter <= MAX_PAGE_MARGIN_TWIPS
            && margins.within_bounds()
            && room(
                self.width,
                margins.left.saturating_add(side_gutter),
                margins.right,
            )
            && room(
                self.height,
                margins.top.saturating_add(top_gutter),
                margins.bottom,
            )
    }
}

/// Per-section page setup override (paper, margins, binding, page border, and section background color; PD-474 · PD-477 · PD-478).
///
/// Any field left as `None` inherits the document's section-0 (`RichPageFrame`) value.
/// For `page_border` and `background_color`, `None` inherits the frame default, `Some(None)` explicitly
/// clears it on this section, and `Some(Some(value))` sets a section-specific value.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct RichSectionSetup {
    pub paper: Option<RichPaper>,
    pub margins: Option<RichPageMargins>,
    pub binding: Option<RichBinding>,
    pub page_border: Option<Option<crate::RichPageBorder>>,
    /// Per-section background color (`0x00RRGGBB`, Pages 문서 ▸ 섹션 배경):
    /// `None` inherits `frame.page_color`, `Some(None)` clears background on this section,
    /// `Some(Some(rgb))` sets an explicit section background color.
    pub background_color: Option<Option<u32>>,
    /// Per-section paper source (DOCX `w:paperSrc`).
    pub paper_source: Option<RichPaperSource>,
    /// Per-section direction (DOCX `w:bidi`).
    pub direction: Option<RichSectionDirection>,
    /// Per-section character grid (DOCX `w:docGrid`).
    pub doc_grid: Option<RichDocGrid>,
    /// Per-section text direction (DOCX `w:textDirection`).
    pub text_direction: Option<RichTextDirection>,
}

impl RichSectionSetup {
    pub fn is_empty(&self) -> bool {
        self.paper.is_none()
            && self.margins.is_none()
            && self.binding.is_none()
            && self.page_border.is_none()
            && self.background_color.is_none()
            && self.paper_source.is_none()
            && self.direction.is_none()
            && self.doc_grid.is_none()
            && self.text_direction.is_none()
    }

    /// Returns the setup when all provided fields satisfy the format bounds, or `None` otherwise.
    pub fn checked(self) -> Option<Self> {
        let page_border = match self.page_border {
            None => None,
            Some(None) => Some(None),
            Some(Some(b)) => Some(Some(b.checked()?)),
        };
        if let Some(Some(bg)) = self.background_color {
            if bg > 0x00FF_FFFF {
                return None;
            }
        }
        if let Some(p) = self.paper {
            if p.width == 0
                || p.height == 0
                || p.width > MAX_PAGE_MARGIN_TWIPS
                || p.height > MAX_PAGE_MARGIN_TWIPS
            {
                return None;
            }
        }
        if let Some(m) = self.margins {
            if !m.within_bounds() || m.header > m.top || m.footer > m.bottom {
                return None;
            }
        }
        if let Some(b) = self.binding {
            if b.gutter > MAX_PAGE_MARGIN_TWIPS {
                return None;
            }
        }
        if let Some(grid) = self.doc_grid {
            if !grid.within_bounds() {
                return None;
            }
        }
        if let (Some(p), Some(m)) = (self.paper, self.margins) {
            if !p.holds_bound(&m, self.binding.unwrap_or_default()) {
                return None;
            }
        }
        Some(Self {
            paper: self.paper,
            margins: self.margins,
            binding: self.binding,
            page_border,
            background_color: self.background_color,
            paper_source: self.paper_source,
            direction: self.direction,
            doc_grid: self.doc_grid,
            text_direction: self.text_direction,
        })
    }
}

/// Fills the dialog counts of a grid read from `w:docGrid` or HWPX from the line pitch and char spacing
/// and the body size.
pub(crate) fn derive_doc_grid(
    mut grid: RichDocGrid,
    paper: Option<RichPaper>,
    margins: Option<RichPageMargins>,
) -> RichDocGrid {
    if let (Some(p), Some(m)) = (paper, margins) {
        let body_height = p.height.saturating_sub(m.top).saturating_sub(m.bottom);
        if grid.lines_per_page == 0 && grid.line_pitch > 0 && body_height > 0 {
            let lines = body_height / u32::from(grid.line_pitch);
            grid.lines_per_page = lines.min(u32::from(MAX_GRID_LINES_PER_PAGE)) as u16;
        }
        let body_width = p.width.saturating_sub(m.left).saturating_sub(m.right);
        if grid.chars_per_line == 0 && grid.char_space > 0 && body_width > 0 {
            let chars = body_width / u32::from(grid.char_space as u16);
            grid.chars_per_line = chars.clamp(1, u32::from(MAX_GRID_CHARS_PER_LINE)) as u8;
        }
    }
    grid
}
