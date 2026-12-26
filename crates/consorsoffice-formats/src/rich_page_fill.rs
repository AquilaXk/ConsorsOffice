//! Page fill effects (PD-1049): a gradient or a pattern filling every page, beside the solid color and the picture
//! fill (`RichPageFrame::page_color` and `page_image`). The page color dialog's 그라데이션 and 패턴 tabs set them; the
//! structured save carries them as `pageFill` (see `page_look_json`). DOCX keeps them in the VML background fill
//! (`v:fill@type="gradient"` / `"pattern"`), ODT in the page layout's `draw:gradient` and `draw:hatch` fills.

/// The number of Word pattern tiles the 패턴 tab offers (`border-styles.js` `FILL_PATTERNS` f1..f48).
pub const MAX_PAGE_PATTERN: u8 = 48;

/// The six shading styles of the 그라데이션 tab, in the reference dialog's order:
/// 모서리에서, 하향 대각선, 가로, 가운데에서, 상향 대각선, 세로.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default)]
pub enum RichPageGradientStyle {
    Corner,
    DiagonalDown,
    Horizontal,
    #[default]
    FromCenter,
    DiagonalUp,
    Vertical,
}

impl RichPageGradientStyle {
    pub const ALL: [Self; 6] = [
        Self::Corner,
        Self::DiagonalDown,
        Self::Horizontal,
        Self::FromCenter,
        Self::DiagonalUp,
        Self::Vertical,
    ];

    pub const fn wire_name(self) -> &'static str {
        match self {
            Self::Corner => "corner",
            Self::DiagonalDown => "diagonalDown",
            Self::Horizontal => "horizontal",
            Self::FromCenter => "fromCenter",
            Self::DiagonalUp => "diagonalUp",
            Self::Vertical => "vertical",
        }
    }

    pub fn from_wire_name(name: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|s| s.wire_name() == name)
    }

    /// The OOXML (VML) gradient angle in degrees, clockwise from left to right; `None` for a radial gradient.
    pub const fn docx_angle(self) -> Option<i32> {
        match self {
            Self::Horizontal => Some(0),
            Self::DiagonalDown => Some(45),
            Self::Vertical => Some(90),
            Self::DiagonalUp => Some(135),
            Self::Corner => Some(45),
            Self::FromCenter => None,
        }
    }

    /// The ODF `draw:angle` in degrees (counterclockwise from left to right); `None` for a radial gradient.
    pub const fn odt_angle(self) -> Option<i32> {
        match self {
            Self::Horizontal => Some(0),
            Self::DiagonalDown => Some(45),
            Self::Vertical => Some(90),
            Self::DiagonalUp => Some(135),
            Self::Corner => Some(45),
            Self::FromCenter => None,
        }
    }
}

/// A two-color page gradient.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct RichPageGradient {
    pub color1: u32,
    pub color2: u32,
    pub style: RichPageGradientStyle,
}

impl RichPageGradient {
    /// The gradient with both colors inside `0xRRGGBB`.
    pub fn checked(self) -> Option<Self> {
        (self.color1 <= 0xFF_FFFF && self.color2 <= 0xFF_FFFF).then_some(self)
    }
}

/// A foreground/background page pattern, `pattern` 1 to 48 (`FILL_PATTERNS` f1..f48).
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct RichPagePattern {
    pub pattern: u8,
    pub foreground: u32,
    pub background: u32,
}

impl RichPagePattern {
    pub fn checked(self) -> Option<Self> {
        (self.pattern >= 1
            && self.pattern <= MAX_PAGE_PATTERN
            && self.foreground <= 0xFF_FFFF
            && self.background <= 0xFF_FFFF)
            .then_some(self)
    }

    /// The ODF hatch style for the tile family of `pattern` (dots: single, diagonals: single, grids: double, weaves
    /// and checks: triple).
    pub const fn odt_hatch_style(&self) -> &'static str {
        match self.pattern {
            1..=12 => "single",
            13..=24 => "single",
            25..=31 => "double",
            32..=36 => "single",
            37..=48 => "triple",
            _ => "single",
        }
    }
}

/// A page fill other than a solid color or a picture: a gradient or a pattern.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub enum RichPageFill {
    Gradient(RichPageGradient),
    Pattern(RichPagePattern),
}

impl RichPageFill {
    pub fn checked(self) -> Option<Self> {
        match self {
            Self::Gradient(g) => g.checked().map(Self::Gradient),
            Self::Pattern(p) => p.checked().map(Self::Pattern),
        }
    }

    pub const fn kind(&self) -> &'static str {
        match self {
            Self::Gradient(_) => "gradient",
            Self::Pattern(_) => "pattern",
        }
    }

    /// The solid color that stands for the fill where a format or a renderer cannot draw the effect (the first
    /// gradient color, the pattern's background).
    pub fn fallback_color(&self) -> u32 {
        match self {
            Self::Gradient(g) => g.color1,
            Self::Pattern(p) => p.background,
        }
    }
}
