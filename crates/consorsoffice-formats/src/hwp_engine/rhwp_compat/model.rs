//! HWP intermediate representation (IR) model types for the `rhwp`-backed HWP engine.

use serde::{Deserialize, Serialize};

use super::units::{ColorRef, HwpUnit, Margins};

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum DocumentFormat {
    Hwp5,
    Hwp3,
    #[default]
    Hwpx,
    Hml,
    Synthetic,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub struct DocumentVersion {
    pub major: u8,
    pub minor: u8,
    pub build: u8,
    pub revision: u8,
}

impl Default for DocumentVersion {
    fn default() -> Self {
        Self {
            major: 5,
            minor: 1,
            build: 0,
            revision: 1,
        }
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct DocumentSummary {
    pub title: String,
    pub author: String,
    pub subject: String,
    pub keywords: String,
    pub created: String,
    pub modified: String,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum ScriptGroup {
    #[default]
    Hangul = 0,
    Latin = 1,
    Hanja = 2,
    Japanese = 3,
    Other = 4,
    Symbol = 5,
    User = 6,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum FontType {
    #[default]
    Unknown = 0,
    TrueType = 1,
    Hft = 2,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct FontFace {
    pub id: u16,
    pub name: String,
    pub alternate: Option<String>,
    pub default_fallback: String,
    #[serde(default)]
    pub script: ScriptGroup,
    #[serde(default)]
    pub font_type: FontType,
}

impl FontFace {
    pub fn new(id: u16, name: impl Into<String>) -> Self {
        Self {
            id,
            name: name.into(),
            alternate: None,
            default_fallback: "Noto Sans KR".to_string(),
            script: ScriptGroup::Hangul,
            font_type: FontType::TrueType,
        }
    }
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum UnderlineKind {
    #[default]
    None,
    Bottom,
    Center,
    Top,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum OutlineType {
    #[default]
    None = 0,
    Solid = 1,
    Dot = 2,
    Thick = 3,
    Dash = 4,
    DashDot = 5,
    DashDotDot = 6,
}

impl OutlineType {
    pub fn from_hwp5(code: u8) -> Self {
        match code {
            1 => Self::Solid,
            2 => Self::Dot,
            3 => Self::Thick,
            4 => Self::Dash,
            5 => Self::DashDot,
            6 => Self::DashDotDot,
            _ => Self::None,
        }
    }

    pub const fn to_hwp5(self) -> u8 {
        self as u8
    }

    pub fn from_hwpx_str(s: &str) -> Self {
        match s.trim().to_ascii_uppercase().as_str() {
            "SOLID" => Self::Solid,
            "DOT" => Self::Dot,
            "THICK" => Self::Thick,
            "DASH" => Self::Dash,
            "DASH_DOT" | "DASHDOT" => Self::DashDot,
            "DASH_DOT_DOT" | "DASHDOTDOT" => Self::DashDotDot,
            _ => Self::None,
        }
    }
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum ShadowType {
    #[default]
    None = 0,
    Discontinuous = 1,
    Continuous = 2,
}

impl ShadowType {
    pub fn from_hwp5(code: u8) -> Self {
        match code {
            1 => Self::Discontinuous,
            2 => Self::Continuous,
            _ => Self::None,
        }
    }

    pub const fn to_hwp5(self) -> u8 {
        self as u8
    }

    pub fn from_hwpx_str(s: &str) -> Self {
        match s.trim().to_ascii_uppercase().as_str() {
            "DROP" | "DISCONTINUOUS" => Self::Discontinuous,
            "CONTINUOUS" => Self::Continuous,
            _ => Self::None,
        }
    }
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum SymMark {
    #[default]
    None = 0,
    DotAbove = 1,
    RingAbove = 2,
    Caron = 3,
    Tilde = 4,
    DotAbove2 = 5,
    Colon = 6,
    DotMiddle = 7,
    Comma = 8,
    SesameFilled = 9,
    SesameOpen = 10,
}

impl SymMark {
    pub fn from_hwp5(code: u8) -> Self {
        match code {
            1 => Self::DotAbove,
            2 => Self::RingAbove,
            3 => Self::Caron,
            4 => Self::Tilde,
            5 => Self::DotAbove2,
            6 => Self::Colon,
            7 => Self::DotMiddle,
            8 => Self::Comma,
            9 => Self::SesameFilled,
            10 => Self::SesameOpen,
            _ => Self::None,
        }
    }

    pub const fn to_hwp5(self) -> u8 {
        self as u8
    }

    pub fn from_hwpx_str(s: &str) -> Self {
        match s.trim().to_ascii_uppercase().as_str() {
            "DOT_ABOVE" | "DOTABOVE" => Self::DotAbove,
            "RING_ABOVE" | "RINGABOVE" => Self::RingAbove,
            "CARON" => Self::Caron,
            "TILDE" => Self::Tilde,
            "DOT_ABOVE_2" | "DOTABOVE2" | "SIDE" => Self::DotAbove2,
            "COLON" => Self::Colon,
            "DOT_MIDDLE" | "DOTMIDDLE" => Self::DotMiddle,
            "COMMA" => Self::Comma,
            "SESAME_FILLED" | "SESAMEFILLED" => Self::SesameFilled,
            "SESAME_OPEN" | "SESAMEOPEN" => Self::SesameOpen,
            _ => Self::None,
        }
    }
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum BorderLineStyle {
    #[default]
    None = 0,
    Solid = 1,
    Dash = 2,
    Dot = 3,
    DashDot = 4,
    DashDotDot = 5,
    LongDash = 6,
    CircleDot = 7,
    DoubleSlim = 8,
    SlimThick = 9,
    ThickSlim = 10,
    SlimThickSlim = 11,
    Wave = 12,
    DoubleWave = 13,
    Thick3D = 14,
    Thick3DReverse = 15,
    Slim3D = 16,
    Slim3DReverse = 17,
}

impl BorderLineStyle {
    pub fn from_hwp5(code: u8) -> Self {
        match code {
            1 => Self::Solid,
            2 => Self::Dash,
            3 => Self::Dot,
            4 => Self::DashDot,
            5 => Self::DashDotDot,
            6 => Self::LongDash,
            7 => Self::CircleDot,
            8 => Self::DoubleSlim,
            9 => Self::SlimThick,
            10 => Self::ThickSlim,
            11 => Self::SlimThickSlim,
            12 => Self::Wave,
            13 => Self::DoubleWave,
            14 => Self::Thick3D,
            15 => Self::Thick3DReverse,
            16 => Self::Slim3D,
            17 => Self::Slim3DReverse,
            _ => Self::None,
        }
    }

    pub const fn to_hwp5(self) -> u8 {
        self as u8
    }

    pub fn from_hwpx_str(s: &str) -> Self {
        match s.trim().to_ascii_uppercase().as_str() {
            "SOLID" => Self::Solid,
            "DASH" => Self::Dash,
            "DOT" => Self::Dot,
            "DASH_DOT" | "DASHDOT" => Self::DashDot,
            "DASH_DOT_DOT" | "DASHDOTDOT" => Self::DashDotDot,
            "LONG_DASH" | "LONGDASH" => Self::LongDash,
            "CIRCLE" | "CIRCLE_DOT" | "CIRCLEDOT" => Self::CircleDot,
            "DOUBLE_SLIM" | "DOUBLESLIM" => Self::DoubleSlim,
            "SLIM_THICK" | "SLIMTHICK" => Self::SlimThick,
            "THICK_SLIM" | "THICKSLIM" => Self::ThickSlim,
            "SLIM_THICK_SLIM" | "SLIMTHICKSLIM" => Self::SlimThickSlim,
            "WAVE" => Self::Wave,
            "DOUBLE_WAVE" | "DOUBLEWAVE" => Self::DoubleWave,
            "THICK_3D" | "THICK3D" => Self::Thick3D,
            "THICK_3D_REVERSE" | "THICK3DREVERSE" => Self::Thick3DReverse,
            "SLIM_3D" | "SLIM3D" => Self::Slim3D,
            "SLIM_3D_REVERSE" | "SLIM3DREVERSE" => Self::Slim3DReverse,
            _ => Self::None,
        }
    }
}

pub type BorderLineKind = BorderLineStyle;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CharShape {
    pub id: u16,
    pub font_ids: [u16; 7],
    pub base_size: HwpUnit,
    pub bold: bool,
    pub italic: bool,
    pub underline: UnderlineKind,
    pub strikeout: bool,
    pub outline: bool,
    pub shadow: bool,
    pub emboss: bool,
    pub engrave: bool,
    pub superscript: bool,
    pub subscript: bool,
    pub text_color: ColorRef,
    pub shade_color: Option<ColorRef>,
    pub ratio_percent: u16,
    pub spacing_percent: i16,
    pub ratios: [u8; 7],
    pub spacings: [i8; 7],
    pub rel_sizes: [u8; 7],
    pub char_offsets: [i8; 7],
    pub underline_shape: BorderLineStyle,
    pub underline_color: ColorRef,
    pub outline_type: OutlineType,
    pub shadow_type: ShadowType,
    pub shadow_offset_x: i8,
    pub shadow_offset_y: i8,
    pub shadow_color: ColorRef,
    pub strikeout_shape: BorderLineStyle,
    pub strikeout_color: ColorRef,
    pub overline_shape: BorderLineStyle,
    pub overline_color: ColorRef,
    pub sym_mark: SymMark,
    pub use_font_space: bool,
    pub use_kerning: bool,
    pub border_fill_id: Option<u16>,
    pub raw_attr: u32,
    #[serde(default)]
    pub raw_data: Option<Vec<u8>>,
}

impl CharShape {
    pub fn encode_hwp5_attr(&self) -> u32 {
        let mut attr = 0u32;
        if self.italic {
            attr |= 1 << 0;
        }
        if self.bold {
            attr |= 1 << 1;
        }
        let ul_kind = match self.underline {
            UnderlineKind::None => 0u32,
            UnderlineKind::Bottom => 1,
            UnderlineKind::Center => 2,
            UnderlineKind::Top => 3,
        };
        attr |= (ul_kind & 0x03) << 2;
        attr |= (u32::from(self.underline_shape.to_hwp5()) & 0x0F) << 4;
        attr |= (u32::from(self.outline_type as u8) & 0x07) << 8;
        attr |= (u32::from(self.shadow_type as u8) & 0x03) << 11;
        if self.emboss {
            attr |= 1 << 13;
        }
        if self.engrave {
            attr |= 1 << 14;
        }
        if self.superscript {
            attr |= 1 << 15;
        }
        if self.subscript {
            attr |= 1 << 16;
        }
        if self.strikeout {
            attr |= 1 << 18;
        }
        attr |= (u32::from(self.sym_mark as u8) & 0x0F) << 21;
        if self.use_font_space {
            attr |= 1 << 25;
        }
        attr |= (u32::from(self.strikeout_shape.to_hwp5()) & 0x0F) << 26;
        if self.use_kerning {
            attr |= 1 << 30;
        }
        attr
    }
}

impl Default for CharShape {
    fn default() -> Self {
        Self {
            id: 0,
            font_ids: [0; 7],
            base_size: HwpUnit::from_pt(10.0),
            bold: false,
            italic: false,
            underline: UnderlineKind::None,
            strikeout: false,
            outline: false,
            shadow: false,
            emboss: false,
            engrave: false,
            superscript: false,
            subscript: false,
            text_color: ColorRef::BLACK,
            shade_color: None,
            ratio_percent: 100,
            spacing_percent: 0,
            ratios: [100; 7],
            spacings: [0; 7],
            rel_sizes: [100; 7],
            char_offsets: [0; 7],
            underline_shape: BorderLineStyle::Solid,
            underline_color: ColorRef::BLACK,
            outline_type: OutlineType::None,
            shadow_type: ShadowType::None,
            shadow_offset_x: 10,
            shadow_offset_y: 10,
            shadow_color: ColorRef::rgb(178, 178, 178),
            strikeout_shape: BorderLineStyle::None,
            strikeout_color: ColorRef::BLACK,
            overline_shape: BorderLineStyle::None,
            overline_color: ColorRef::BLACK,
            sym_mark: SymMark::None,
            use_font_space: false,
            use_kerning: false,
            border_fill_id: None,
            raw_attr: 0,
            raw_data: None,
        }
    }
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum Alignment {
    #[default]
    Justify,
    Left,
    Right,
    Center,
    Distribute,
    DistributeSpace,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum LineSpacingKind {
    #[default]
    Percent,
    Fixed,
    BetweenLines,
    AtLeast,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum HeadingKind {
    #[default]
    None,
    Outline,
    Number,
    Bullet,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum ParaVerticalAlign {
    #[default]
    Baseline = 0,
    Top = 1,
    Center = 2,
    Bottom = 3,
}

impl ParaVerticalAlign {
    pub fn from_hwp5(code: u8) -> Self {
        match code {
            1 => Self::Top,
            2 => Self::Center,
            3 => Self::Bottom,
            _ => Self::Baseline,
        }
    }

    pub const fn to_hwp5(self) -> u8 {
        self as u8
    }
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum BreakLatinWord {
    #[default]
    KeepWord = 0,
    Hyphenation = 1,
    BreakWord = 2,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum BreakNonLatinWord {
    #[default]
    BreakChar = 0,
    KeepWord = 1,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum TabAlign {
    #[default]
    Left,
    Right,
    Center,
    Decimal,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct TabStop {
    pub position: HwpUnit,
    pub align: TabAlign,
    pub leader: BorderLineStyle,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct TabDef {
    pub id: u16,
    pub auto_tab_left: bool,
    pub auto_tab_right: bool,
    pub stops: Vec<TabStop>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ParaShape {
    pub id: u16,
    pub alignment: Alignment,
    pub margin_left: HwpUnit,
    pub margin_right: HwpUnit,
    pub indent: HwpUnit,
    pub space_before: HwpUnit,
    pub space_after: HwpUnit,
    pub line_spacing_kind: LineSpacingKind,
    pub line_spacing_value: i32,
    pub tab_def_id: u16,
    pub border_fill_id: u16,
    pub heading_kind: HeadingKind,
    pub heading_id: u16,
    pub heading_level: u8,
    pub keep_with_next: bool,
    pub keep_lines_together: bool,
    pub page_break_before: bool,
    pub break_latin_word: BreakLatinWord,
    pub break_non_latin_word: BreakNonLatinWord,
    pub widow_orphan: bool,
    pub auto_space_ea_en: bool,
    pub auto_space_ea_num: bool,
    pub condense: u8,
    pub snap_to_grid: bool,
    pub font_line_height: bool,
    pub single_line: bool,
    pub suppress_line_numbers: bool,
    pub vertical_align: ParaVerticalAlign,
    pub border_spacing: Margins,
    pub border_connect: bool,
    pub border_ignore_margin: bool,
    #[serde(default)]
    pub unit_provenance: Option<u8>,
    #[serde(default)]
    pub raw_attrs: (u32, u32, u32),
    #[serde(default)]
    pub raw_data: Option<Vec<u8>>,
}

impl ParaShape {
    pub fn encode_hwp5_attrs(&self) -> (u32, u32, u32) {
        let mut attr1 = 0u32;
        let align_bits = match self.alignment {
            Alignment::Justify => 0u32,
            Alignment::Left => 1,
            Alignment::Right => 2,
            Alignment::Center => 3,
            Alignment::Distribute => 4,
            Alignment::DistributeSpace => 5,
        };
        attr1 |= (align_bits & 0x07) << 2;
        attr1 |= (u32::from(self.break_latin_word as u8) & 0x03) << 5;
        if self.snap_to_grid {
            attr1 |= 1 << 7;
        }
        attr1 |= (u32::from(self.break_non_latin_word as u8) & 0x01) << 8;
        attr1 |= (u32::from(self.condense) & 0x7F) << 9;
        if self.widow_orphan {
            attr1 |= 1 << 16;
        }
        if self.keep_with_next {
            attr1 |= 1 << 17;
        }
        if self.keep_lines_together {
            attr1 |= 1 << 18;
        }
        if self.page_break_before {
            attr1 |= 1 << 19;
        }
        attr1 |= (u32::from(self.vertical_align as u8) & 0x03) << 20;
        let head_bits = match self.heading_kind {
            HeadingKind::None => 0u32,
            HeadingKind::Outline => 1,
            HeadingKind::Number => 2,
            HeadingKind::Bullet => 3,
        };
        attr1 |= (head_bits & 0x03) << 23;
        attr1 |= (u32::from(self.heading_level) & 0x07) << 25;
        if self.border_connect {
            attr1 |= 1 << 28;
        }
        if self.border_ignore_margin {
            attr1 |= 1 << 29;
        }
        let mut attr2 = 0u32;
        if self.single_line {
            attr2 |= 2;
        }
        if self.auto_space_ea_en {
            attr2 |= 1 << 4;
        }
        if self.auto_space_ea_num {
            attr2 |= 1 << 5;
        }
        let attr3 = match self.line_spacing_kind {
            LineSpacingKind::Percent => 0u32,
            LineSpacingKind::Fixed => 1,
            LineSpacingKind::BetweenLines => 2,
            LineSpacingKind::AtLeast => 3,
        };
        (attr1, attr2, attr3)
    }
}

impl Default for ParaShape {
    fn default() -> Self {
        Self {
            id: 0,
            alignment: Alignment::Justify,
            margin_left: HwpUnit::ZERO,
            margin_right: HwpUnit::ZERO,
            indent: HwpUnit::ZERO,
            space_before: HwpUnit::ZERO,
            space_after: HwpUnit::ZERO,
            line_spacing_kind: LineSpacingKind::Percent,
            line_spacing_value: 160,
            tab_def_id: 0,
            border_fill_id: 0,
            heading_kind: HeadingKind::None,
            heading_id: 0,
            heading_level: 0,
            keep_with_next: false,
            keep_lines_together: false,
            page_break_before: false,
            break_latin_word: BreakLatinWord::KeepWord,
            break_non_latin_word: BreakNonLatinWord::BreakChar,
            widow_orphan: false,
            auto_space_ea_en: false,
            auto_space_ea_num: false,
            condense: 0,
            snap_to_grid: true,
            font_line_height: false,
            single_line: false,
            suppress_line_numbers: false,
            vertical_align: ParaVerticalAlign::Baseline,
            border_spacing: Margins::ZERO,
            border_connect: false,
            border_ignore_margin: false,
            unit_provenance: None,
            raw_attrs: (0, 0, 0),
            raw_data: None,
        }
    }
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct BorderEdge {
    pub kind: BorderLineStyle,
    pub width: HwpUnit,
    pub color: ColorRef,
}

impl BorderEdge {
    pub fn solid(width: HwpUnit, color: ColorRef) -> Self {
        Self {
            kind: BorderLineStyle::Solid,
            width,
            color,
        }
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct BorderFill {
    pub id: u16,
    pub left: BorderEdge,
    pub right: BorderEdge,
    pub top: BorderEdge,
    pub bottom: BorderEdge,
    pub background_color: Option<ColorRef>,
}

impl BorderFill {
    pub fn default_table(id: u16) -> Self {
        let edge = BorderEdge::solid(HwpUnit::from_mm(0.12), ColorRef::BLACK);
        Self {
            id,
            left: edge,
            right: edge,
            top: edge,
            bottom: edge,
            background_color: None,
        }
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct StyleDef {
    pub id: u16,
    pub name: String,
    pub english_name: String,
    pub para_shape_id: u16,
    pub char_shape_id: u16,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct NumberingDef {
    pub id: u16,
    pub start: u16,
    pub formats: Vec<String>,
    #[serde(default)]
    pub number_formats: Vec<u8>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct BulletDef {
    pub id: u16,
    pub glyph: char,
}

impl Default for BulletDef {
    fn default() -> Self {
        Self {
            id: 0, glyph: '●'
        }
    }
}

/// Section-level page numbering configuration (`pgnp` control, HWP Table 134 & 150).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PageNumberConfig {
    /// Position code `0..=10` (0=none, 1..6=every page, 7..10=odd/even outside/inside).
    pub position: u8,
    /// Number format code `0..=16` (HWP Table 134).
    pub format: u8,
    /// Starting page number for the section (`>= 1`).
    pub start_number: u32,
    /// Whether to flank the page number with dashes (`- N -`).
    pub dash: bool,
    /// Optional custom flanking character(s) when `dash` is enabled.
    #[serde(default)]
    pub side_char: Option<String>,
}

impl Default for PageNumberConfig {
    fn default() -> Self {
        Self {
            position: 0,
            format: 0,
            start_number: 1,
            dash: false,
            side_char: None,
        }
    }
}

pub fn parse_page_number_position_code(s: &str) -> Option<u8> {
    let trimmed = s.trim();
    if let Ok(code) = trimmed.parse::<u8>() {
        return (code <= 10).then_some(code);
    }
    match trimmed {
        "none" | "None" | "NONE" => Some(0),
        "top_left" | "topLeft" | "TOP_LEFT" => Some(1),
        "top_center" | "topCenter" | "TOP_CENTER" => Some(2),
        "top_right" | "topRight" | "TOP_RIGHT" => Some(3),
        "bottom_left" | "bottomLeft" | "BOTTOM_LEFT" => Some(4),
        "bottom_center" | "bottomCenter" | "BOTTOM_CENTER" => Some(5),
        "bottom_right" | "bottomRight" | "BOTTOM_RIGHT" => Some(6),
        "outside_top" | "outsideTop" | "OUTSIDE_TOP" => Some(7),
        "outside_bottom" | "outsideBottom" | "OUTSIDE_BOTTOM" => Some(8),
        "inside_top" | "insideTop" | "INSIDE_TOP" => Some(9),
        "inside_bottom" | "insideBottom" | "INSIDE_BOTTOM" => Some(10),
        _ => None,
    }
}

pub const fn page_number_position_name(code: u8) -> &'static str {
    match code {
        1 => "topLeft",
        2 => "topCenter",
        3 => "topRight",
        4 => "bottomLeft",
        5 => "bottomCenter",
        6 => "bottomRight",
        7 => "outsideTop",
        8 => "outsideBottom",
        9 => "insideTop",
        10 => "insideBottom",
        _ => "none",
    }
}

pub fn parse_number_format_code(s: &str) -> Option<u8> {
    let trimmed = s.trim();
    if let Ok(code) = trimmed.parse::<u8>() {
        return (code <= 18).then_some(code);
    }
    match trimmed {
        "digit" | "DIGIT" | "Digit" => Some(0),
        "circled_digit" | "circledDigit" | "CIRCLED_DIGIT" | "CircledDigit" => Some(1),
        "upper_roman" | "upperRoman" | "ROMAN_CAPITAL" | "RomanCapital" => Some(2),
        "lower_roman" | "lowerRoman" | "ROMAN_SMALL" | "RomanSmall" => Some(3),
        "upper_alpha" | "upperAlpha" | "LATIN_CAPITAL" | "LatinCapital" => Some(4),
        "lower_alpha" | "lowerAlpha" | "LATIN_SMALL" | "LatinSmall" => Some(5),
        "circled_upper_alpha"
        | "circledUpperAlpha"
        | "CIRCLED_LATIN_CAPITAL"
        | "CircledLatinCapital" => Some(6),
        "circled_lower_alpha"
        | "circledLowerAlpha"
        | "CIRCLED_LATIN_SMALL"
        | "CircledLatinSmall" => Some(7),
        "hangul_syllable" | "hangulSyllable" | "HANGUL_SYLLABLE" | "HangulSyllable" => Some(8),
        "circled_hangul_syllable"
        | "circledHangulSyllable"
        | "CIRCLED_HANGUL_SYLLABLE"
        | "CircledHangulSyllable" => Some(9),
        "hangul_jamo" | "hangulJamo" | "HANGUL_JAMO" | "HangulJamo" => Some(10),
        "circled_hangul_jamo"
        | "circledHangulJamo"
        | "CIRCLED_HANGUL_JAMO"
        | "CircledHangulJamo" => Some(11),
        "hangul_digit" | "hangulDigit" | "HANGUL_PHONETIC" | "HangulDigit" => Some(12),
        "hanja" | "hanja_digit" | "hanjaDigit" | "IDEOGRAPH" | "HanjaDigit" => Some(13),
        "circled_hanja_digit" | "circledHanjaDigit" | "CIRCLED_IDEOGRAPH" | "CircledHanjaDigit" => {
            Some(14)
        }
        "hanja_gap_eul" | "hanjaGapEul" | "DECAGON_CIRCLE" | "HanjaGapEul" => Some(15),
        "hanja_gap_eul_hanja"
        | "hanjaGapEulHanja"
        | "DECAGON_CIRCLE_HANJA"
        | "HanjaGapEulHanja" => Some(16),
        "four_symbol" | "fourSymbol" | "FourSymbol" => Some(17),
        "user_char" | "userChar" | "UserChar" => Some(18),
        _ => None,
    }
}

pub const fn number_format_name(code: u8) -> &'static str {
    match code {
        0 => "digit",
        1 => "circledDigit",
        2 => "upperRoman",
        3 => "lowerRoman",
        4 => "upperAlpha",
        5 => "lowerAlpha",
        6 => "circledUpperAlpha",
        7 => "circledLowerAlpha",
        8 => "hangulSyllable",
        9 => "circledHangulSyllable",
        10 => "hangulJamo",
        11 => "circledHangulJamo",
        12 => "hangulDigit",
        13 => "hanjaDigit",
        14 => "circledHanjaDigit",
        15 => "hanjaGapEul",
        16 => "hanjaGapEulHanja",
        _ => "digit",
    }
}

fn format_roman(mut n: u32, uppercase: bool) -> String {
    if n == 0 || n >= 4000 {
        return n.to_string();
    }
    const TABLE: &[(u32, &str)] = &[
        (1000, "M"),
        (900, "CM"),
        (500, "D"),
        (400, "CD"),
        (100, "C"),
        (90, "XC"),
        (50, "L"),
        (40, "XL"),
        (10, "X"),
        (9, "IX"),
        (5, "V"),
        (4, "IV"),
        (1, "I"),
    ];
    let mut out = String::new();
    for &(val, sym) in TABLE {
        while n >= val {
            out.push_str(sym);
            n -= val;
        }
    }
    if uppercase {
        out
    } else {
        out.to_ascii_lowercase()
    }
}

fn format_alpha(mut n: u32, base: char) -> String {
    if n == 0 {
        return "0".to_string();
    }
    let mut chars = Vec::new();
    while n > 0 {
        let rem = ((n - 1) % 26) as u8;
        chars.push((base as u8 + rem) as char);
        n = (n - 1) / 26;
    }
    chars.into_iter().rev().collect()
}

/// Formats a positive integer `n` according to HWP 5.0 Table 134 / Table 43 number format code (`0..=16`).
pub fn format_number_by_code(n: u32, format_code: u8) -> String {
    let v = n.max(1);
    let idx = (v - 1) as usize;
    match format_code {
        0 => v.to_string(),
        1 => match v {
            1..=20 => char::from_u32(0x2460 + v - 1)
                .map(|c| c.to_string())
                .unwrap_or_else(|| v.to_string()),
            21..=35 => char::from_u32(0x3251 + v - 21)
                .map(|c| c.to_string())
                .unwrap_or_else(|| v.to_string()),
            36..=50 => char::from_u32(0x32B1 + v - 36)
                .map(|c| c.to_string())
                .unwrap_or_else(|| v.to_string()),
            _ => v.to_string(),
        },
        2 => format_roman(v, true),
        3 => format_roman(v, false),
        4 => format_alpha(v, 'A'),
        5 => format_alpha(v, 'a'),
        6 => {
            if (1..=26).contains(&v) {
                char::from_u32(0x24B6 + v - 1)
                    .map(|c| c.to_string())
                    .unwrap_or_else(|| format_alpha(v, 'A'))
            } else {
                format_alpha(v, 'A')
            }
        }
        7 => {
            if (1..=26).contains(&v) {
                char::from_u32(0x24D0 + v - 1)
                    .map(|c| c.to_string())
                    .unwrap_or_else(|| format_alpha(v, 'a'))
            } else {
                format_alpha(v, 'a')
            }
        }
        8 => {
            const HANGUL: &[char] = &[
                '가', '나', '다', '라', '마', '바', '사', '아', '자', '차', '카', '타', '파', '하',
            ];
            HANGUL[idx % HANGUL.len()].to_string()
        }
        9 => {
            const CIRCLED_HANGUL: &[char] = &[
                '㉮', '㉯', '㉰', '㉱', '㉲', '㉳', '㉴', '㉵', '㉶', '㉷', '㉸', '㉹', '㉺', '㉻',
            ];
            CIRCLED_HANGUL[idx % CIRCLED_HANGUL.len()].to_string()
        }
        10 => {
            const JAMO: &[char] = &[
                'ㄱ', 'ㄴ', 'ㄷ', 'ㄹ', 'ㅁ', 'ㅂ', 'ㅅ', 'ㅇ', 'ㅈ', 'ㅊ', 'ㅋ', 'ㅌ', 'ㅍ', 'ㅎ',
            ];
            JAMO[idx % JAMO.len()].to_string()
        }
        11 => {
            const CIRCLED_JAMO: &[char] = &[
                '㉠', '㉡', '㉢', '㉣', '㉤', '㉥', '㉦', '㉧', '㉨', '㉩', '㉪', '㉫', '㉬', '㉭',
            ];
            CIRCLED_JAMO[idx % CIRCLED_JAMO.len()].to_string()
        }
        12 => {
            const KO_DIGITS: &[&str] =
                &["일", "이", "삼", "사", "오", "육", "칠", "팔", "구", "십"];
            if v <= 10 {
                KO_DIGITS[idx].to_string()
            } else {
                v.to_string()
            }
        }
        13 => {
            const HANJA: &[&str] = &["一", "二", "三", "四", "五", "六", "七", "八", "九", "十"];
            if v <= 10 {
                HANJA[idx].to_string()
            } else {
                v.to_string()
            }
        }
        14 => {
            const CIRCLED_HANJA: &[char] =
                &['㊀', '㊁', '㊂', '㊃', '㊄', '㊅', '㊆', '㊇', '㊈', '㊉'];
            if v <= 10 {
                CIRCLED_HANJA[idx].to_string()
            } else {
                v.to_string()
            }
        }
        15 => {
            const GAP_EUL: &[&str] = &["갑", "을", "병", "정", "무", "기", "경", "신", "임", "계"];
            GAP_EUL[idx % GAP_EUL.len()].to_string()
        }
        16 => {
            const GAP_EUL_HANJA: &[&str] =
                &["甲", "乙", "丙", "丁", "戊", "己", "庚", "辛", "壬", "癸"];
            GAP_EUL_HANJA[idx % GAP_EUL_HANJA.len()].to_string()
        }
        _ => v.to_string(),
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct BinDataItem {
    pub id: u16,
    pub name: String,
    pub ext: String,
    pub data: Vec<u8>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct DocInfo {
    pub fonts: Vec<FontFace>,
    pub char_shapes: Vec<CharShape>,
    pub para_shapes: Vec<ParaShape>,
    pub tab_defs: Vec<TabDef>,
    pub border_fills: Vec<BorderFill>,
    pub styles: Vec<StyleDef>,
    pub numberings: Vec<NumberingDef>,
    pub bullets: Vec<BulletDef>,
    pub bin_data: Vec<BinDataItem>,
}

impl DocInfo {
    pub fn para_shape(&self, id: u16) -> &ParaShape {
        static DEFAULT: std::sync::LazyLock<ParaShape> =
            std::sync::LazyLock::new(ParaShape::default);
        self.para_shapes
            .iter()
            .find(|p| p.id == id)
            .or_else(|| self.para_shapes.get(usize::from(id)))
            .or_else(|| self.para_shapes.first())
            .unwrap_or(&DEFAULT)
    }

    pub fn char_shape(&self, id: u16) -> &CharShape {
        static DEFAULT: std::sync::LazyLock<CharShape> =
            std::sync::LazyLock::new(CharShape::default);
        self.char_shapes
            .iter()
            .find(|c| c.id == id)
            .or_else(|| self.char_shapes.get(usize::from(id)))
            .or_else(|| self.char_shapes.first())
            .unwrap_or(&DEFAULT)
    }

    pub fn font_name(&self, id: u16) -> &str {
        self.fonts
            .iter()
            .find(|f| f.id == id)
            .or_else(|| self.fonts.get(usize::from(id)))
            .map(|f| f.name.as_str())
            .unwrap_or("")
    }

    pub fn default_minimal() -> Self {
        let mut para_shapes = vec![
            ParaShape::default(),
            ParaShape {
                id: 1,
                margin_left: HwpUnit::from_pt(15.0),
                ..ParaShape::default()
            },
        ];
        let mut styles = vec![
            StyleDef {
                id: 0,
                name: "바탕글".to_string(),
                english_name: "Normal".to_string(),
                para_shape_id: 0,
                char_shape_id: 0,
            },
            StyleDef {
                id: 1,
                name: "본문".to_string(),
                english_name: "Body".to_string(),
                para_shape_id: 1,
                char_shape_id: 0,
            },
        ];
        for level in 0u8..7 {
            let ps_id = 2 + u16::from(level);
            para_shapes.push(ParaShape {
                id: ps_id,
                margin_left: HwpUnit::from_pt(f64::from(level + 1) * 10.0),
                heading_kind: HeadingKind::Outline,
                heading_id: 1,
                heading_level: level,
                ..ParaShape::default()
            });
            styles.push(StyleDef {
                id: ps_id,
                name: format!("개요 {}", level + 1),
                english_name: format!("Outline {}", level + 1),
                para_shape_id: ps_id,
                char_shape_id: 0,
            });
        }
        Self {
            fonts: vec![
                FontFace::new(0, "함초롬바탕"),
                FontFace::new(1, "함초롬돋움"),
                FontFace::new(2, "Noto Sans KR"),
            ],
            char_shapes: vec![CharShape::default()],
            para_shapes,
            tab_defs: vec![TabDef::default()],
            border_fills: vec![BorderFill::default(), BorderFill::default_table(1)],
            styles,
            numberings: vec![NumberingDef {
                id: 1,
                start: 1,
                formats: vec![
                    "^1.".to_string(),
                    "^2.".to_string(),
                    "^3)".to_string(),
                    "^4)".to_string(),
                    "(^5)".to_string(),
                    "(^6)".to_string(),
                    "^7".to_string(),
                ],
                number_formats: vec![0, 8, 0, 8, 0, 8, 1],
            }],
            bullets: vec![BulletDef {
                id: 1, glyph: '●'
            }],
            bin_data: Vec::new(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PageDef {
    pub width: HwpUnit,
    pub height: HwpUnit,
    pub landscape: bool,
    pub margins: Margins,
    pub header_margin: HwpUnit,
    pub footer_margin: HwpUnit,
    pub gutter: HwpUnit,
}

impl Default for PageDef {
    fn default() -> Self {
        Self {
            width: HwpUnit::from_mm(210.0),
            height: HwpUnit::from_mm(297.0),
            landscape: false,
            margins: Margins::default_page(),
            header_margin: HwpUnit::from_mm(15.0),
            footer_margin: HwpUnit::from_mm(15.0),
            gutter: HwpUnit::ZERO,
        }
    }
}

impl PageDef {
    pub fn effective_width(&self) -> HwpUnit {
        if self.landscape {
            HwpUnit(self.width.0.max(self.height.0))
        } else {
            self.width
        }
    }

    pub fn effective_height(&self) -> HwpUnit {
        if self.landscape {
            HwpUnit(self.width.0.min(self.height.0))
        } else {
            self.height
        }
    }

    /// Printable body width clamped to at least 20mm.
    pub fn content_width(&self) -> HwpUnit {
        let w =
            self.effective_width().0 - self.margins.left.0 - self.margins.right.0 - self.gutter.0;
        HwpUnit(w.max(HwpUnit::from_mm(20.0).0))
    }

    /// Printable body height clamped to at least 20mm (matches note_layout contract).
    pub fn content_height(&self) -> HwpUnit {
        let h = self.effective_height().0
            - self.margins.top.0
            - self.margins.bottom.0
            - self.header_margin.0
            - self.footer_margin.0;
        HwpUnit(h.max(HwpUnit::from_mm(20.0).0))
    }

    /// Top Y coordinate of the printable body area (top margin + header margin).
    pub fn content_top(&self) -> HwpUnit {
        self.margins.top + self.header_margin
    }

    /// Bottom Y coordinate of the printable body area (`effective_height - bottom - footer`).
    pub fn content_bottom(&self) -> HwpUnit {
        self.effective_height() - self.margins.bottom - self.footer_margin
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ColumnDef {
    pub count: u16,
    pub gap: HwpUnit,
    pub same_width: bool,
    pub separator_line: bool,
}

impl Default for ColumnDef {
    fn default() -> Self {
        Self {
            count: 1,
            gap: HwpUnit::from_mm(8.0),
            same_width: true,
            separator_line: false,
        }
    }
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum ApplyPageTarget {
    #[default]
    Both,
    Even,
    Odd,
}

impl ApplyPageTarget {
    /// Returns whether this target applies to a 0-based `page_index` (0 = 1st/odd page).
    pub const fn matches_page(self, page_index: usize) -> bool {
        match self {
            Self::Both => true,
            Self::Odd => page_index.is_multiple_of(2),
            Self::Even => page_index % 2 == 1,
        }
    }
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct HeaderFooter {
    pub is_footer: bool,
    pub target: ApplyPageTarget,
    pub paragraphs: Vec<Paragraph>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct MasterPage {
    pub target: ApplyPageTarget,
    pub paragraphs: Vec<Paragraph>,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum VerticalTextMode {
    #[default]
    Horizontal,
    VerticalRotateLatin,
    VerticalUprightLatin,
}

const fn default_one_u32() -> u32 {
    1
}

const fn default_one_u16() -> u16 {
    1
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct Section {
    pub index: usize,
    pub page_def: PageDef,
    pub column_def: ColumnDef,
    #[serde(default)]
    pub column_def_breaks: std::collections::BTreeMap<usize, (ColumnDef, u8)>,
    pub vertical_mode: VerticalTextMode,
    pub headers: Vec<HeaderFooter>,
    pub footers: Vec<HeaderFooter>,
    pub master_pages: Vec<MasterPage>,
    pub paragraphs: Vec<Paragraph>,
    #[serde(default)]
    pub page_number: Option<PageNumberConfig>,
    #[serde(default = "default_one_u32")]
    pub page_start_number: u32,
    #[serde(default = "default_one_u16")]
    pub outline_numbering_id: u16,
}

impl Section {
    pub fn new(index: usize) -> Self {
        Self {
            index,
            page_def: PageDef::default(),
            column_def: ColumnDef::default(),
            column_def_breaks: std::collections::BTreeMap::new(),
            vertical_mode: VerticalTextMode::Horizontal,
            headers: Vec::new(),
            footers: Vec::new(),
            master_pages: Vec::new(),
            paragraphs: vec![Paragraph::default()],
            page_number: None,
            page_start_number: 1,
            outline_numbering_id: 1,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum FieldKind {
    ClickHere,
    Hyperlink,
    Bookmark,
    Formula,
    Date,
    PageNum,
    Unknown(String),
}

impl Default for FieldKind {
    fn default() -> Self {
        Self::Unknown(String::new())
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct FieldControl {
    pub kind: FieldKind,
    pub name: String,
    pub command: String,
    pub instruction: String,
    pub text: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct EquationObject {
    pub script: String,
    pub base_size: HwpUnit,
    pub color: ColorRef,
    pub width: HwpUnit,
    pub height: HwpUnit,
    pub treat_as_char: bool,
}

impl EquationObject {
    pub fn new(script: impl Into<String>) -> Self {
        let s = script.into();
        let est_w = ((s.chars().count().max(4) as f64) * 2.5).clamp(12.0, 120.0);
        Self {
            script: s,
            base_size: HwpUnit::from_pt(11.0),
            color: ColorRef::BLACK,
            width: HwpUnit::from_mm(est_w),
            height: HwpUnit::from_mm(6.0),
            treat_as_char: true,
        }
    }
}

impl Default for EquationObject {
    fn default() -> Self {
        Self::new("")
    }
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum TextWrapMode {
    Square,
    Tight,
    Through,
    #[default]
    TopAndBottom,
    BehindText,
    InFrontOfText,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum VerticalAlign {
    Top,
    #[default]
    Center,
    Bottom,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum TablePageBreak {
    None,
    #[default]
    Cell,
    Table,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct PictureObject {
    pub bin_item_id: u16,
    pub width: HwpUnit,
    pub height: HwpUnit,
    pub treat_as_char: bool,
    pub wrap_mode: TextWrapMode,
    pub alt_text: String,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum ShapeKind {
    #[default]
    Rectangle,
    Ellipse,
    Line,
    Polygon,
    Arc,
    Curve,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ShapeObject {
    pub kind: ShapeKind,
    pub width: HwpUnit,
    pub height: HwpUnit,
    pub x_offset: HwpUnit,
    pub y_offset: HwpUnit,
    pub stroke_color: ColorRef,
    pub stroke_width: HwpUnit,
    pub fill_color: Option<ColorRef>,
    pub points: Vec<(HwpUnit, HwpUnit)>,
    pub treat_as_char: bool,
    pub wrap_mode: TextWrapMode,
    pub paragraphs: Vec<Paragraph>,
}

impl Default for ShapeObject {
    fn default() -> Self {
        Self {
            kind: ShapeKind::Rectangle,
            width: HwpUnit::from_mm(40.0),
            height: HwpUnit::from_mm(25.0),
            x_offset: HwpUnit::ZERO,
            y_offset: HwpUnit::ZERO,
            stroke_color: ColorRef::BLACK,
            stroke_width: HwpUnit::from_pt(0.75),
            fill_color: None,
            points: Vec::new(),
            treat_as_char: false,
            wrap_mode: TextWrapMode::TopAndBottom,
            paragraphs: Vec::new(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct TextBoxObject {
    pub width: HwpUnit,
    pub height: HwpUnit,
    pub border_fill_id: u16,
    pub treat_as_char: bool,
    pub wrap_mode: TextWrapMode,
    pub paragraphs: Vec<Paragraph>,
}

impl Default for TextBoxObject {
    fn default() -> Self {
        Self {
            width: HwpUnit::from_mm(60.0),
            height: HwpUnit::from_mm(20.0),
            border_fill_id: 1,
            treat_as_char: false,
            wrap_mode: TextWrapMode::TopAndBottom,
            paragraphs: vec![Paragraph::default()],
        }
    }
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct FootnoteObject {
    pub number: u16,
    pub is_endnote: bool,
    pub paragraphs: Vec<Paragraph>,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum ChartKind {
    #[default]
    Column,
    Bar,
    Line,
    Pie,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct ChartSeries {
    pub name: String,
    pub values: Vec<f64>,
    pub color: Option<ColorRef>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ChartObject {
    pub title: String,
    pub kind: ChartKind,
    pub categories: Vec<String>,
    pub series: Vec<ChartSeries>,
    pub width: HwpUnit,
    pub height: HwpUnit,
}

impl Default for ChartObject {
    fn default() -> Self {
        Self {
            title: String::new(),
            kind: ChartKind::Column,
            categories: Vec::new(),
            series: Vec::new(),
            width: HwpUnit::from_mm(120.0),
            height: HwpUnit::from_mm(70.0),
        }
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct EmfObject {
    pub bin_item_id: u16,
    pub width: HwpUnit,
    pub height: HwpUnit,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct TableCell {
    pub col: u16,
    pub row: u16,
    pub col_span: u16,
    pub row_span: u16,
    pub width: HwpUnit,
    pub height: HwpUnit,
    pub border_fill_id: u16,
    pub margin: Margins,
    pub vertical_align: VerticalAlign,
    pub is_header: bool,
    pub formula: Option<String>,
    pub paragraphs: Vec<Paragraph>,
}

impl TableCell {
    pub fn simple(col: u16, row: u16, width: HwpUnit, text: &str) -> Self {
        Self {
            col,
            row,
            col_span: 1,
            row_span: 1,
            width,
            height: HwpUnit::from_mm(8.0),
            border_fill_id: 1,
            margin: Margins {
                left: HwpUnit::from_mm(1.8),
                right: HwpUnit::from_mm(1.8),
                top: HwpUnit::from_mm(0.5),
                bottom: HwpUnit::from_mm(0.5),
            },
            vertical_align: VerticalAlign::Center,
            is_header: false,
            formula: None,
            paragraphs: vec![Paragraph::from_text(text)],
        }
    }

    pub fn plain_text(&self) -> String {
        self.paragraphs
            .iter()
            .map(Paragraph::plain_text)
            .collect::<Vec<_>>()
            .join("\n")
    }
}

impl Default for TableCell {
    fn default() -> Self {
        Self::simple(0, 0, HwpUnit::from_mm(30.0), "")
    }
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct TableRow {
    pub cells: Vec<TableCell>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Table {
    pub id: u32,
    pub row_count: u16,
    pub col_count: u16,
    pub width: HwpUnit,
    pub height: HwpUnit,
    pub cell_spacing: HwpUnit,
    pub page_break: TablePageBreak,
    pub repeat_header: bool,
    pub treat_as_char: bool,
    pub wrap_mode: TextWrapMode,
    pub outer_margin: Margins,
    pub border_fill_id: u16,
    pub rows: Vec<TableRow>,
}

impl Table {
    pub fn new_grid(id: u32, row_count: u16, col_count: u16, total_width: HwpUnit) -> Self {
        let cols = col_count.max(1);
        let rows = row_count.max(1);
        let cell_w = HwpUnit((total_width.0 / i32::from(cols)).max(HwpUnit::from_mm(5.0).0));
        let row_h = HwpUnit::from_mm(8.0);
        let mut out_rows = Vec::with_capacity(usize::from(rows));
        for r in 0..rows {
            let mut cells = Vec::with_capacity(usize::from(cols));
            for c in 0..cols {
                let mut cell = TableCell::simple(c, r, cell_w, "");
                cell.height = row_h;
                cell.is_header = r == 0;
                cells.push(cell);
            }
            out_rows.push(TableRow { cells });
        }
        Self {
            id,
            row_count: rows,
            col_count: cols,
            width: total_width,
            height: HwpUnit(row_h.0.saturating_mul(i32::from(rows))),
            cell_spacing: HwpUnit::ZERO,
            page_break: TablePageBreak::Cell,
            repeat_header: true,
            treat_as_char: false,
            wrap_mode: TextWrapMode::TopAndBottom,
            outer_margin: Margins::ZERO,
            border_fill_id: 1,
            rows: out_rows,
        }
    }

    pub fn cell(&self, row: usize, col: usize) -> Option<&TableCell> {
        self.rows.get(row)?.cells.iter().find(|c| {
            let c_start = usize::from(c.col);
            let c_end = c_start.saturating_add(usize::from(c.col_span.max(1)));
            col >= c_start && col < c_end
        })
    }

    pub fn cell_mut(&mut self, row: usize, col: usize) -> Option<&mut TableCell> {
        self.rows.get_mut(row)?.cells.iter_mut().find(|c| {
            let c_start = usize::from(c.col);
            let c_end = c_start.saturating_add(usize::from(c.col_span.max(1)));
            col >= c_start && col < c_end
        })
    }
}

impl Default for Table {
    fn default() -> Self {
        Self::new_grid(1, 1, 1, HwpUnit::from_mm(150.0))
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub enum InlineControl {
    Table(Box<Table>),
    Equation(EquationObject),
    Picture(PictureObject),
    Shape(Box<ShapeObject>),
    TextBox(Box<TextBoxObject>),
    Field(FieldControl),
    Footnote(Box<FootnoteObject>),
    Chart(Box<ChartObject>),
    Emf(EmfObject),
    Tab,
    LineBreak,
    PageBreak,
    ColumnBreak,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct Run {
    pub char_shape_id: u16,
    pub text: String,
    pub control: Option<InlineControl>,
}

impl Run {
    pub fn text(char_shape_id: u16, text: impl Into<String>) -> Self {
        Self {
            char_shape_id,
            text: text.into(),
            control: None,
        }
    }

    pub fn control(char_shape_id: u16, control: InlineControl) -> Self {
        Self {
            char_shape_id,
            text: String::new(),
            control: Some(control),
        }
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct LineSeg {
    pub text_start: u32,
    pub vertical_pos: i32,
    pub line_height: i32,
    pub text_height: i32,
    pub baseline_distance: i32,
    pub line_spacing: i32,
    pub column_start: i32,
    pub segment_width: i32,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct Paragraph {
    pub id: u32,
    pub para_shape_id: u16,
    pub style_id: u16,
    pub page_break: bool,
    pub column_break: bool,
    pub runs: Vec<Run>,
    pub line_segs: Vec<LineSeg>,
}

impl Paragraph {
    pub fn from_text(text: impl Into<String>) -> Self {
        let s = text.into();
        let runs = if s.is_empty() {
            Vec::new()
        } else {
            vec![Run::text(0, s)]
        };
        Self {
            runs,
            ..Self::default()
        }
    }

    pub fn with_table(table: Table) -> Self {
        Self {
            runs: vec![Run::control(0, InlineControl::Table(Box::new(table)))],
            ..Self::default()
        }
    }

    pub fn with_equation(eq: EquationObject) -> Self {
        Self {
            runs: vec![Run::control(0, InlineControl::Equation(eq))],
            ..Self::default()
        }
    }

    pub fn plain_text(&self) -> String {
        let mut out = String::new();
        for run in &self.runs {
            if !run.text.is_empty() {
                out.push_str(&run.text);
            } else if let Some(InlineControl::Field(f)) = &run.control {
                out.push_str(&f.text);
            } else if let Some(InlineControl::Tab) = &run.control {
                out.push('\t');
            } else if let Some(InlineControl::LineBreak) = &run.control {
                out.push('\n');
            }
        }
        out
    }

    pub fn tables(&self) -> impl Iterator<Item = &Table> {
        self.runs.iter().filter_map(|run| match &run.control {
            Some(InlineControl::Table(tbl)) => Some(tbl.as_ref()),
            _ => None,
        })
    }

    pub fn tables_mut(&mut self) -> impl Iterator<Item = &mut Table> {
        self.runs
            .iter_mut()
            .filter_map(|run| match &mut run.control {
                Some(InlineControl::Table(tbl)) => Some(tbl.as_mut()),
                _ => None,
            })
    }
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct Document {
    pub format: DocumentFormat,
    pub version: DocumentVersion,
    pub summary: DocumentSummary,
    pub doc_info: DocInfo,
    pub sections: Vec<Section>,
    #[serde(default)]
    pub is_distribution: bool,
    #[serde(default)]
    pub unsupported_elements: Vec<String>,
}

impl Document {
    pub fn new_blank() -> Self {
        Self {
            format: DocumentFormat::Hwpx,
            version: DocumentVersion::default(),
            summary: DocumentSummary::default(),
            doc_info: DocInfo::default_minimal(),
            sections: vec![Section::new(0)],
            is_distribution: false,
            unsupported_elements: Vec::new(),
        }
    }

    pub fn sample_demo() -> Self {
        let mut doc = Self::new_blank();
        doc.summary.title = "샘플 한글 문서".to_string();
        doc.summary.author = "ConsorsOffice".to_string();
        let mut tbl = Table::new_grid(1, 2, 2, HwpUnit::from_mm(120.0));
        tbl.rows[0].cells[0].paragraphs = vec![Paragraph::from_text("항목")];
        tbl.rows[0].cells[1].paragraphs = vec![Paragraph::from_text("내용")];
        tbl.rows[1].cells[0].paragraphs = vec![Paragraph::from_text("엔진")];
        tbl.rows[1].cells[1].paragraphs = vec![Paragraph::from_text("rhwp")];
        doc.sections[0].paragraphs = vec![
            Paragraph::from_text("한글 문서 샘플 제목"),
            Paragraph::from_text("ConsorsOffice 네이티브 한글 편집기 본문 문단입니다."),
            Paragraph::with_table(tbl),
        ];
        doc
    }
}
