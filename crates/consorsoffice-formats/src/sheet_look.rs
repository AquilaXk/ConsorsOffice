//! Cell alignment, text wrapping and borders (PD-207): the model types and the vocabulary of the
//! two file formats (`alignment` and `border` of `styles.xml`, the cell and paragraph properties
//! of an ODS automatic style).
//!
//! A border edge is one 32-bit word (line kind in bits 24..=26, RGB in the low 24 bits), a cell's
//! four edges are four words, so a whole look compares, hashes and deduplicates as plain words.

/// Horizontal alignment; `General` follows the value (numbers right, text left).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default)]
#[repr(u8)]
pub enum HAlign {
    #[default]
    General = 0,
    Left = 1,
    Center = 2,
    Right = 3,
}

/// Vertical alignment; the spreadsheet default is the bottom.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default)]
#[repr(u8)]
pub enum VAlign {
    #[default]
    Bottom = 0,
    Top = 1,
    Center = 2,
}

/// The line kinds of a border edge the editor can draw.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default)]
#[repr(u8)]
pub enum BorderLine {
    #[default]
    None = 0,
    Thin = 1,
    Thick = 2,
    Dashed = 3,
    Dotted = 4,
    Double = 5,
}

const LINE_SHIFT: u32 = 24;
const RGB_MASK: u32 = 0x00FF_FFFF;
/// The color of an edge written without one (`auto` in a spreadsheet file).
pub const BORDER_DEFAULT_RGB: u32 = 0;

/// One border edge: a line kind and an RGB color.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default)]
pub struct BorderEdge(u32);

impl BorderEdge {
    pub const NONE: Self = Self(0);

    /// An edge of `line` in `rgb` (bits above 24 are dropped); `None` drops the color too, so
    /// every "no edge" is the same word.
    pub const fn new(line: BorderLine, rgb: u32) -> Self {
        match line {
            BorderLine::None => Self(0),
            _ => Self(((line as u32) << LINE_SHIFT) | (rgb & RGB_MASK)),
        }
    }

    pub const fn line(self) -> BorderLine {
        match self.0 >> LINE_SHIFT {
            1 => BorderLine::Thin,
            2 => BorderLine::Thick,
            3 => BorderLine::Dashed,
            4 => BorderLine::Dotted,
            5 => BorderLine::Double,
            _ => BorderLine::None,
        }
    }

    pub const fn rgb(self) -> u32 {
        self.0 & RGB_MASK
    }

    pub const fn is_none(self) -> bool {
        self.0 == 0
    }

    /// The packed word (line kind in bits 24..=26, RGB below), as the page's border table carries it.
    pub const fn bits(self) -> u32 {
        self.0
    }

    /// The edge a packed word names; a word with an unknown line kind or stray high bits is no edge.
    pub const fn from_bits(bits: u32) -> Self {
        let line = bits >> LINE_SHIFT;
        if line == 0 || line > BorderLine::Double as u32 {
            Self::NONE
        } else {
            Self(bits)
        }
    }
}

/// The four edges of a cell, top, right, bottom, left.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default)]
pub struct CellBorders {
    pub top: BorderEdge,
    pub right: BorderEdge,
    pub bottom: BorderEdge,
    pub left: BorderEdge,
}

impl CellBorders {
    pub const NONE: Self = Self {
        top: BorderEdge::NONE,
        right: BorderEdge::NONE,
        bottom: BorderEdge::NONE,
        left: BorderEdge::NONE,
    };

    pub const fn is_none(&self) -> bool {
        self.top.is_none() && self.right.is_none() && self.bottom.is_none() && self.left.is_none()
    }

    /// The edges of `self`, each replaced by the edge of `lower` where `self` has none (a rule of higher
    /// priority keeps its own sides, a lower one fills in the others).
    pub const fn or(self, lower: Self) -> Self {
        Self {
            top: if self.top.is_none() {
                lower.top
            } else {
                self.top
            },
            right: if self.right.is_none() {
                lower.right
            } else {
                self.right
            },
            bottom: if self.bottom.is_none() {
                lower.bottom
            } else {
                self.bottom
            },
            left: if self.left.is_none() {
                lower.left
            } else {
                self.left
            },
        }
    }
}

impl HAlign {
    /// The value of the editor's save payload (`ha`).
    pub fn from_payload(value: &str) -> Option<Self> {
        match value {
            "left" => Some(Self::Left),
            "center" => Some(Self::Center),
            "right" => Some(Self::Right),
            _ => None,
        }
    }

    /// The payload word of an explicit alignment.
    pub const fn payload(self) -> Option<&'static str> {
        match self {
            Self::General => None,
            Self::Left => Some("left"),
            Self::Center => Some("center"),
            Self::Right => Some("right"),
        }
    }
}

impl VAlign {
    /// The value of the editor's save payload (`va`).
    pub fn from_payload(value: &str) -> Option<Self> {
        match value {
            "top" => Some(Self::Top),
            "middle" => Some(Self::Center),
            "bottom" => Some(Self::Bottom),
            _ => None,
        }
    }

    /// The payload word of an explicit alignment (the bottom is the default and has none).
    pub const fn payload(self) -> Option<&'static str> {
        match self {
            Self::Bottom => None,
            Self::Top => Some("top"),
            Self::Center => Some("middle"),
        }
    }
}

impl BorderLine {
    /// The value of the editor's save payload (`bd`).
    pub fn from_payload(value: &str) -> Option<Self> {
        match value {
            "thin" => Some(Self::Thin),
            "thick" => Some(Self::Thick),
            "dashed" => Some(Self::Dashed),
            "dotted" => Some(Self::Dotted),
            "double" => Some(Self::Double),
            _ => None,
        }
    }

    pub const fn payload(self) -> Option<&'static str> {
        match self {
            Self::None => None,
            Self::Thin => Some("thin"),
            Self::Thick => Some("thick"),
            Self::Dashed => Some("dashed"),
            Self::Dotted => Some("dotted"),
            Self::Double => Some("double"),
        }
    }
}

/// `rrggbb` (six hex digits) as an RGB word; `None` for anything else.
pub fn parse_hex_rgb(text: &str) -> Option<u32> {
    crate::hex_codec::parse_rgb_digits(text)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn edge_packs_line_and_color_and_none_has_no_color() {
        let edge = BorderEdge::new(BorderLine::Double, 0xFF12_3456);
        assert_eq!(edge.line(), BorderLine::Double);
        assert_eq!(edge.rgb(), 0x12_3456);
        assert_eq!(
            BorderEdge::new(BorderLine::None, 0xABCDEF),
            BorderEdge::NONE
        );
    }

    #[test]
    fn hex_colors_are_exactly_six_digits() {
        assert_eq!(parse_hex_rgb("00ff7f"), Some(0x00FF7F));
        for bad in ["", "fff", "00ff7", "00ff7f0", "00ff7g", "#00ff7"] {
            assert_eq!(parse_hex_rgb(bad), None, "{bad:?}");
        }
    }
}
