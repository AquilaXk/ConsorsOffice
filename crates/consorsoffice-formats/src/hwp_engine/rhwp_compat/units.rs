//! HWP unit, color, margin, and geometry primitives for the `rhwp`-backed HWP engine.

use serde::{Deserialize, Serialize};

/// 1 inch = 7,200 HWPUNIT (`1 pt = 100 HWPUNIT`, `1 mm ≈ 283.4646 HWPUNIT`).
pub const HWPUNIT_PER_INCH: f64 = 7200.0;
pub const HWPUNIT_PER_PT: f64 = 100.0;
pub const HWPUNIT_PER_MM: f64 = 7200.0 / 25.4;
pub const CSS_PX_PER_INCH: f64 = 96.0;

/// Signed HWPUNIT (`1/7200 inch`).
#[derive(
    Debug, Clone, Copy, Default, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize,
)]
#[serde(transparent)]
pub struct HwpUnit(pub i32);

impl HwpUnit {
    pub const ZERO: Self = Self(0);

    pub const fn new(raw: i32) -> Self {
        Self(raw)
    }

    pub const fn from_raw(raw: i32) -> Self {
        Self(raw)
    }

    pub const fn raw(self) -> i32 {
        self.0
    }

    pub fn from_pt(pt: f64) -> Self {
        Self((pt * HWPUNIT_PER_PT).round() as i32)
    }

    pub fn to_pt(self) -> f64 {
        self.0 as f64 / HWPUNIT_PER_PT
    }

    pub fn from_mm(mm: f64) -> Self {
        Self((mm * HWPUNIT_PER_MM).round() as i32)
    }

    pub fn to_mm(self) -> f64 {
        self.0 as f64 / HWPUNIT_PER_MM
    }

    pub fn to_px(self) -> f64 {
        self.0 as f64 * CSS_PX_PER_INCH / HWPUNIT_PER_INCH
    }

    pub fn from_px(px: f64) -> Self {
        Self((px * HWPUNIT_PER_INCH / CSS_PX_PER_INCH).round() as i32)
    }

    pub fn to_inches(self) -> f64 {
        self.0 as f64 / HWPUNIT_PER_INCH
    }
}

impl std::ops::Add for HwpUnit {
    type Output = Self;
    fn add(self, rhs: Self) -> Self::Output {
        Self(self.0.saturating_add(rhs.0))
    }
}

impl std::ops::Sub for HwpUnit {
    type Output = Self;
    fn sub(self, rhs: Self) -> Self::Output {
        Self(self.0.saturating_sub(rhs.0))
    }
}

/// 24-bit sRGB color.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub struct ColorRef {
    pub r: u8,
    pub g: u8,
    pub b: u8,
}

impl ColorRef {
    pub const BLACK: Self = Self { r: 0, g: 0, b: 0 };
    pub const WHITE: Self = Self {
        r: 255,
        g: 255,
        b: 255,
    };

    pub const fn rgb(r: u8, g: u8, b: u8) -> Self {
        Self { r, g, b }
    }

    /// Parses HWP `0x00BBGGRR` little-endian BGR color word.
    pub const fn from_hwp_bgr(bgr: u32) -> Self {
        Self {
            r: (bgr & 0xFF) as u8,
            g: ((bgr >> 8) & 0xFF) as u8,
            b: ((bgr >> 16) & 0xFF) as u8,
        }
    }

    /// Encodes as HWP `0x00BBGGRR` color word.
    pub const fn to_hwp_bgr(self) -> u32 {
        (self.r as u32) | ((self.g as u32) << 8) | ((self.b as u32) << 16)
    }

    pub fn to_hex(self) -> String {
        format!("#{:02X}{:02X}{:02X}", self.r, self.g, self.b)
    }

    pub fn to_css_hex(self) -> String {
        self.to_hex()
    }

    pub fn from_hex(hex: &str) -> Option<Self> {
        let s = hex.trim().trim_start_matches('#');
        if s.len() == 6 {
            let r = u8::from_str_radix(&s[0..2], 16).ok()?;
            let g = u8::from_str_radix(&s[2..4], 16).ok()?;
            let b = u8::from_str_radix(&s[4..6], 16).ok()?;
            Some(Self { r, g, b })
        } else {
            None
        }
    }
}

/// 4-side margins in HWPUNIT.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub struct Margins {
    pub left: HwpUnit,
    pub right: HwpUnit,
    pub top: HwpUnit,
    pub bottom: HwpUnit,
}

impl Margins {
    pub const ZERO: Self = Self {
        left: HwpUnit::ZERO,
        right: HwpUnit::ZERO,
        top: HwpUnit::ZERO,
        bottom: HwpUnit::ZERO,
    };

    pub const fn uniform(value: HwpUnit) -> Self {
        Self {
            left: value,
            right: value,
            top: value,
            bottom: value,
        }
    }

    pub fn default_page() -> Self {
        Self {
            left: HwpUnit::from_mm(30.0),
            right: HwpUnit::from_mm(30.0),
            top: HwpUnit::from_mm(20.0),
            bottom: HwpUnit::from_mm(15.0),
        }
    }
}

/// Rectangle in CSS pixels (96 DPI).
#[derive(Debug, Clone, Copy, Default, PartialEq, Serialize, Deserialize)]
pub struct RectPx {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

impl RectPx {
    pub const fn new(x: f64, y: f64, width: f64, height: f64) -> Self {
        Self {
            x,
            y,
            width,
            height,
        }
    }
}

/// HWP 5.0 `/FileHeader` license flag bit definitions (bytes 40..44).
pub struct LicenseFlags;

impl LicenseFlags {
    pub const KOGL: u32 = 1 << 0;
    pub const COPY_PROTECT: u32 = 1 << 1;
    pub const PRINT_PROTECT: u32 = 1 << 2;
}
