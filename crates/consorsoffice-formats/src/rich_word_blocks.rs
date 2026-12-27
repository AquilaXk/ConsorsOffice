//! The word processor's paragraph and block features (`ECMA-376-1` §§17.3.1, 17.6.4, 17.7, 22.1;
//! Part 4 §14.1.2 VML, `PD-401` / `PD-405` / `PD-415`): tab stops (`w:tabs`), paragraph borders and
//! shading (`w:pBdr`, `w:shd`), drop cap (`w:framePr w:dropCap`), column look (`w:cols`), column breaks
//! (`w:br w:type="column"`), text boxes (`w:pict`/`v:textbox`, `wps:txbx`), bounded OMML equations,
//! and custom paragraph styles (`w:style w:customStyle`), with fail-closed validation bounds.

use std::fmt::Write;

use crate::rich_image_layout::RichImageWrap;
use crate::{CharAdvanced, RichAlignment, RichLineSpacing, RichParagraph};

/// Most tab stops of one paragraph (Word keeps 64).
pub const MAX_TAB_STOPS: usize = 64;
/// Furthest tab stop, in twips (22 in, the widest page the model keeps).
pub const MAX_TAB_POSITION_TWIPS: u32 = 31_680;
/// Most text boxes a document keeps; one past this reads as absent.
pub const MAX_TEXT_BOXES: usize = 256;
/// Most paragraphs of one text box.
pub const MAX_TEXT_BOX_PARAGRAPHS: usize = 64;
/// Largest side of a text box, in EMU (22 in).
pub const MAX_TEXT_BOX_EMU: u32 = 20_116_800;
/// Smallest side of a text box, in EMU (0.1 cm).
pub const MIN_TEXT_BOX_EMU: u32 = 36_000;
/// Most equations a document keeps.
pub const MAX_MATHS: usize = 2_000;
/// Largest equation, in bytes of its OMML.
pub const MAX_MATH_BYTES: usize = 32_768;
/// Most elements of one equation.
pub const MAX_MATH_NODES: usize = 2_000;
/// Deepest nesting of one equation.
pub const MAX_MATH_DEPTH: usize = 24;
/// Most styles of the user a document keeps.
pub const MAX_CUSTOM_STYLES: usize = 64;
/// Longest style name, in characters.
pub const MAX_STYLE_NAME_CHARS: usize = 64;
/// Most lines a drop cap spans (Word's own range is 1 to 10; one line is no drop).
pub const MAX_DROP_CAP_LINES: u8 = 10;
/// Widest distance of a drop cap from the text, in twips (2 in; Word's own dialog stops well below).
pub const MAX_DROP_CAP_DISTANCE_TWIPS: u16 = 2_880;
/// Most columns of a section.
pub const MAX_COLUMNS: u8 = 16;
/// Widest column, in twips (22 in, the widest page the model keeps).
pub const MAX_COLUMN_TWIPS: u32 = 31_680;
/// Largest border width, in eighths of a point (`w:sz`, ECMA-376 17.18.2: 2 to 96).
pub const MAX_BORDER_EIGHTHS: u8 = 96;
/// Largest distance of a border from the text, in points (`w:space`).
pub const MAX_BORDER_SPACE_PT: u8 = 31;

/// How the text lines up at a tab stop (`Bar` draws a vertical rule at the stop position without advancing text).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default)]
pub enum RichTabAlign {
    #[default]
    Left,
    Center,
    Right,
    Decimal,
    Bar,
}

impl RichTabAlign {
    pub const ALL: [Self; 5] = [
        Self::Left,
        Self::Center,
        Self::Right,
        Self::Decimal,
        Self::Bar,
    ];

    pub const fn wire_name(self) -> &'static str {
        match self {
            Self::Left => "left",
            Self::Center => "center",
            Self::Right => "right",
            Self::Decimal => "decimal",
            Self::Bar => "bar",
        }
    }

    pub fn from_wire_name(name: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|a| a.wire_name() == name)
    }

    /// The tab type of a DOCX `w:tab/@w:val`; clear marks and list tabs are not stops of ours.
    pub fn from_docx(value: &str) -> Option<Self> {
        match value {
            "left" | "start" => Some(Self::Left),
            "center" => Some(Self::Center),
            "right" | "end" => Some(Self::Right),
            "decimal" => Some(Self::Decimal),
            "bar" => Some(Self::Bar),
            _ => None,
        }
    }
}

/// The character that fills the space before a tab stop.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default)]
pub enum RichTabLeader {
    #[default]
    None,
    Dot,
    Hyphen,
    Underscore,
}

impl RichTabLeader {
    pub const ALL: [Self; 4] = [Self::None, Self::Dot, Self::Hyphen, Self::Underscore];

    pub const fn wire_name(self) -> &'static str {
        match self {
            Self::None => "none",
            Self::Dot => "dot",
            Self::Hyphen => "hyphen",
            Self::Underscore => "underscore",
        }
    }

    pub fn from_wire_name(name: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|l| l.wire_name() == name)
    }

    /// The leader of a DOCX `w:tab/@w:leader` (`middleDot` reads as the dot, `heavy` as the underscore).
    pub fn from_docx(value: &str) -> Self {
        match value {
            "dot" | "middleDot" => Self::Dot,
            "hyphen" => Self::Hyphen,
            "underscore" | "heavy" => Self::Underscore,
            _ => Self::None,
        }
    }
}

/// One tab stop of a paragraph.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct RichTabStop {
    pub pos_twips: u32,
    pub align: RichTabAlign,
    pub leader: RichTabLeader,
}

/// The tab stops a paragraph keeps: at most [`MAX_TAB_STOPS`] within [`MAX_TAB_POSITION_TWIPS`], in order of position, one
/// to a position (the later one wins, as a stop set again in the dialog replaces the old one).
pub fn normalize_tab_stops(stops: impl IntoIterator<Item = RichTabStop>) -> Vec<RichTabStop> {
    let mut kept: Vec<RichTabStop> = Vec::new();
    for stop in stops
        .into_iter()
        .filter(|s| s.pos_twips <= MAX_TAB_POSITION_TWIPS)
    {
        if let Some(same) = kept.iter_mut().find(|k| k.pos_twips == stop.pos_twips) {
            *same = stop;
        } else if kept.len() < MAX_TAB_STOPS {
            kept.push(stop);
        }
    }
    kept.sort_by_key(|s| s.pos_twips);
    kept
}

/// The line of a paragraph border.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default)]
pub enum RichBorderStyle {
    #[default]
    Single,
    Double,
    Dotted,
    Dashed,
}

impl RichBorderStyle {
    pub const ALL: [Self; 4] = [Self::Single, Self::Double, Self::Dotted, Self::Dashed];

    pub const fn wire_name(self) -> &'static str {
        match self {
            Self::Single => "single",
            Self::Double => "double",
            Self::Dotted => "dotted",
            Self::Dashed => "dashed",
        }
    }

    pub fn from_wire_name(name: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|s| s.wire_name() == name)
    }

    /// The style of a DOCX `w:val`; `nil` and `none` are no border, any other line reads as a single one.
    pub fn from_docx(value: &str) -> Option<Self> {
        match value {
            "nil" | "none" | "" => None,
            "double" => Some(Self::Double),
            "dotted" => Some(Self::Dotted),
            "dashed" | "dashSmallGap" | "dotDash" | "dotDotDash" => Some(Self::Dashed),
            _ => Some(Self::Single),
        }
    }
}

/// One side of a paragraph border.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct RichBorderLine {
    pub style: RichBorderStyle,
    /// Width in eighths of a point (`w:sz`), 2 to [`MAX_BORDER_EIGHTHS`].
    pub eighths: u8,
    /// Six upper-case hex digits; `None` is the automatic (black) color.
    pub color: Option<String>,
    /// Distance from the text in points.
    pub space_pt: u8,
}

impl RichBorderLine {
    /// The line within the bounds, or `None` for a width or a color a file should not give.
    pub fn checked(self) -> Option<Self> {
        let color_ok = self
            .color
            .as_deref()
            .is_none_or(|c| crate::normalize_hex_color(c).as_deref() == Some(c));
        ((2..=MAX_BORDER_EIGHTHS).contains(&self.eighths)
            && self.space_pt <= MAX_BORDER_SPACE_PT
            && color_ok)
            .then_some(self)
    }
}

/// The four sides of a paragraph border; `None` is no line.
#[derive(Debug, Clone, PartialEq, Eq, Hash, Default)]
pub struct RichParaBorders {
    pub top: Option<RichBorderLine>,
    pub right: Option<RichBorderLine>,
    pub bottom: Option<RichBorderLine>,
    pub left: Option<RichBorderLine>,
}

impl RichParaBorders {
    pub fn is_empty(&self) -> bool {
        self.top.is_none() && self.right.is_none() && self.bottom.is_none() && self.left.is_none()
    }
}

/// A drop cap: the paragraph holds the large first letters and the next paragraph wraps around them. The font of the letter is
/// the font of the run of its paragraph.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct RichDropCap {
    /// Lines the letter is as tall as, 2 to [`MAX_DROP_CAP_LINES`].
    pub lines: u8,
    /// `margin` (the letter is out in the margin) instead of `drop` (inside the text).
    pub in_margin: bool,
    /// Distance between the letter and the text, in twips (`w:framePr w:hSpace`), at most [`MAX_DROP_CAP_DISTANCE_TWIPS`].
    pub distance_twips: u16,
}

impl RichDropCap {
    pub fn checked(self) -> Option<Self> {
        ((2..=MAX_DROP_CAP_LINES).contains(&self.lines)
            && self.distance_twips <= MAX_DROP_CAP_DISTANCE_TWIPS)
            .then_some(self)
    }
}

/// The narrow side of a two-column section (the word processor's 왼쪽 and 오른쪽 column presets).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default)]
pub enum RichNarrowColumn {
    #[default]
    None,
    First,
    Last,
}

impl RichNarrowColumn {
    pub const fn wire_name(self) -> &'static str {
        match self {
            Self::None => "none",
            Self::First => "first",
            Self::Last => "last",
        }
    }

    pub fn from_wire_name(name: &str) -> Option<Self> {
        [Self::None, Self::First, Self::Last]
            .into_iter()
            .find(|n| n.wire_name() == name)
    }
}

/// What a column layout adds to [`crate::RichColumns`]: the line between the columns and the narrow side.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default)]
pub struct RichColumnLook {
    pub separator: bool,
    pub narrow: RichNarrowColumn,
}

/// One column of an unequal column layout (`w:col`): its width and the gap after it, in twips (`PD-558`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct RichColumnSpec {
    /// Width of the column, at most [`MAX_COLUMN_TWIPS`] and greater than zero.
    pub width_twips: u32,
    /// Gap after the column (`w:space`), up to [`u16::MAX`].
    pub gap_twips: u16,
}

impl RichColumnLook {
    pub fn is_default(self) -> bool {
        self == Self::default()
    }
}

/// The direction the text of a box runs (DOCX `v:textbox` `layout-flow`, `a:bodyPr` `vert`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default)]
pub enum RichTextDirection {
    #[default]
    Horizontal,
    /// All text turned 90 degrees to the right (`vert`).
    Rotate90,
    /// All text turned 270 degrees (`vert270`).
    Rotate270,
}

impl RichTextDirection {
    pub const ALL: [Self; 3] = [Self::Horizontal, Self::Rotate90, Self::Rotate270];

    pub const fn wire_name(self) -> &'static str {
        match self {
            Self::Horizontal => "horizontal",
            Self::Rotate90 => "rotate90",
            Self::Rotate270 => "rotate270",
        }
    }

    pub fn from_wire_name(name: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|d| d.wire_name() == name)
    }
}

/// How the outline and the text of a text box look beyond the fill: the line color, width and dash, and the text direction.
/// The default is what a box has when a file says nothing (a black 0.75 pt line when `border` is on).
#[derive(Debug, Clone, PartialEq, Eq, Hash, Default)]
pub struct RichBoxFormat {
    /// Outline color (six upper-case hex digits); `None` is the automatic color.
    pub outline_color: Option<String>,
    /// Outline width in eighths of a point (`2` to [`MAX_BORDER_EIGHTHS`]); `None` is the default width.
    pub outline_eighths: Option<u8>,
    /// The line of the outline: `Single` (solid), `Dashed` or `Dotted`; the double line is not one a box has.
    pub outline_dash: RichBorderStyle,
    pub direction: RichTextDirection,
    /// Text warp of the box (`a:prstTxWarp`, PD-1079); `None` is a straight text.
    pub warp: Option<crate::rich_slide_ext::TextWarp>,
    /// Accessibility alternative text (`v:shape/@alt`, `wp:docPr/@descr`).
    pub alt: Option<String>,
}

impl RichBoxFormat {
    /// Whether the format is within bounds: no width, color or line a file should not give.
    pub fn is_valid(&self) -> bool {
        self.outline_color
            .as_deref()
            .is_none_or(|c| crate::normalize_hex_color(c).as_deref() == Some(c))
            && self
                .outline_eighths
                .is_none_or(|w| (2..=MAX_BORDER_EIGHTHS).contains(&w))
            && self.outline_dash != RichBorderStyle::Double
            && self.warp.as_ref().is_none_or(|w| {
                crate::rich_slide_ext::TextWarp::checked(&w.preset, &w.adj).as_ref() == Some(w)
            })
            && self.alt.as_deref().is_none_or(|a| {
                a.len() <= crate::rich_image::MAX_ALT_TEXT_BYTES && !a.chars().any(char::is_control)
            })
    }
}

pub(crate) fn check_document_text_boxes(
    doc: &crate::RichDocument,
) -> Result<(), crate::ConsorsOfficeError> {
    for block in &doc.blocks {
        if let crate::RichBlock::Paragraph(p) = block {
            for tb in &p.word.text_boxes {
                if !tb.format.is_valid() {
                    return Err(crate::ConsorsOfficeError::InvalidArgument(
                        "텍스트 상자 서식 또는 대체 텍스트가 허용 범위를 초과했습니다.".to_string(),
                    ));
                }
            }
        }
    }
    Ok(())
}

/// A text box anchored to a paragraph: its own paragraphs, its size and how the text goes around it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RichTextBox {
    pub paragraphs: Vec<RichParagraph>,
    pub width_emu: u32,
    pub height_emu: u32,
    pub wrap: RichImageWrap,
    /// Fill color (six upper-case hex digits); `None` is no fill.
    pub fill: Option<String>,
    /// Whether the box has its outline.
    pub border: bool,
    /// The outline's color, width and dash and the direction of the text.
    pub format: RichBoxFormat,
}

impl RichTextBox {
    /// The box when its size and paragraph count are within bounds; the paragraphs hold no text box (no nesting).
    pub fn checked(mut self) -> Option<Self> {
        let side = MIN_TEXT_BOX_EMU..=MAX_TEXT_BOX_EMU;
        if !side.contains(&self.width_emu)
            || !side.contains(&self.height_emu)
            || self.paragraphs.len() > MAX_TEXT_BOX_PARAGRAPHS
            || self.wrap == RichImageWrap::Inline
            || !self.format.is_valid()
        {
            return None;
        }
        for p in &mut self.paragraphs {
            p.word.text_boxes.clear();
        }
        Some(self)
    }
}

/// The namespace of the style attributes the editor keeps beyond ECMA-376 (`eo:scope`).
pub(crate) const EO_STYLE_NS: &str = "urn:consorsoffice:wordprocessingml:1";

/// The kind of a style of the user (`w:style/@w:type`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default)]
pub enum RichStyleType {
    #[default]
    Paragraph,
    Character,
    Linked,
}

impl RichStyleType {
    pub const fn wire_name(self) -> &'static str {
        match self {
            Self::Paragraph => "paragraph",
            Self::Character => "character",
            Self::Linked => "linked",
        }
    }

    pub fn from_wire_name(name: &str) -> Option<Self> {
        match name {
            "paragraph" => Some(Self::Paragraph),
            "character" => Some(Self::Character),
            "linked" => Some(Self::Linked),
            _ => None,
        }
    }
}

/// Largest distance or size of a style frame (`w:framePr`), in twips (22 in).
pub const MAX_STYLE_FRAME_TWIPS: u32 = 31_680;
/// Largest indent of a style numbering definition, in twips.
pub const MAX_STYLE_NUMBERING_INDENT_TWIPS: u32 = 288_000;
/// Longest numbering format of a style, in characters.
pub const MAX_STYLE_FORMAT_CHARS: usize = 32;
pub const STYLE_FRAME_WRAPS: [&str; 6] = [
    "around",
    "none",
    "topBottom",
    "through",
    "behind",
    "inFront",
];
pub const STYLE_FRAME_H_ANCHORS: [&str; 4] = ["margin", "page", "text", "column"];
pub const STYLE_FRAME_V_ANCHORS: [&str; 5] = ["margin", "page", "text", "paragraph", "line"];
pub const STYLE_FRAME_H_ALIGNS: [&str; 5] = ["left", "center", "right", "inside", "outside"];
pub const STYLE_FRAME_V_ALIGNS: [&str; 5] = ["top", "center", "bottom", "inside", "outside"];
pub const STYLE_NUMBERING_KINDS: [&str; 3] = ["bullet", "ordered", "multilevel"];
pub const STYLE_NUMBERING_STYLES: [&str; 9] = [
    "decimal",
    "lower-alpha",
    "upper-alpha",
    "lower-roman",
    "upper-roman",
    "hangul",
    "disc",
    "circle",
    "square",
];

/// The frame of a style (`w:framePr`): text wrapping, distances and size around the paragraph.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct RichStyleFrame {
    pub wrap: String,
    pub top: u32,
    pub bottom: u32,
    pub left: u32,
    pub right: u32,
    pub width: Option<u32>,
    pub height: Option<u32>,
    pub h_anchor: String,
    pub v_anchor: String,
    pub h_align: String,
    pub v_align: String,
}

impl Default for RichStyleFrame {
    fn default() -> Self {
        Self {
            wrap: "around".to_string(),
            top: 0,
            bottom: 0,
            left: 0,
            right: 0,
            width: None,
            height: None,
            h_anchor: "text".to_string(),
            v_anchor: "text".to_string(),
            h_align: "left".to_string(),
            v_align: "top".to_string(),
        }
    }
}

impl RichStyleFrame {
    pub fn checked(&self) -> Option<Self> {
        let distance_ok = [self.top, self.bottom, self.left, self.right]
            .into_iter()
            .all(|v| v <= MAX_STYLE_FRAME_TWIPS);
        let size_ok = [self.width, self.height]
            .into_iter()
            .flatten()
            .all(|v| (1..=MAX_STYLE_FRAME_TWIPS).contains(&v));
        let named = STYLE_FRAME_WRAPS.contains(&self.wrap.as_str())
            && STYLE_FRAME_H_ANCHORS.contains(&self.h_anchor.as_str())
            && STYLE_FRAME_V_ANCHORS.contains(&self.v_anchor.as_str())
            && STYLE_FRAME_H_ALIGNS.contains(&self.h_align.as_str())
            && STYLE_FRAME_V_ALIGNS.contains(&self.v_align.as_str());
        (distance_ok && size_ok && named).then(|| self.clone())
    }
}

/// The numbering a style gives its paragraphs (`번호 매기기`).
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct RichStyleNumbering {
    pub kind: String,
    pub num_style: String,
    pub format: String,
    pub start: u16,
    pub indent_twips: u32,
}

impl RichStyleNumbering {
    pub fn checked(&self) -> Option<Self> {
        let format = self.format.trim();
        let ok = STYLE_NUMBERING_KINDS.contains(&self.kind.as_str())
            && STYLE_NUMBERING_STYLES.contains(&self.num_style.as_str())
            && !format.is_empty()
            && format.chars().count() <= MAX_STYLE_FORMAT_CHARS
            && !format.chars().any(char::is_control)
            && (1..=9999).contains(&self.start)
            && self.indent_twips <= MAX_STYLE_NUMBERING_INDENT_TWIPS;
        ok.then(|| Self {
            format: format.to_string(),
            ..self.clone()
        })
    }
}

/// A style of the user (DOCX `w:style` with `w:customStyle`): a name and the look it gives a paragraph.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RichStyleDef {
    pub name: String,
    pub font: Option<String>,
    pub size_half_pt: Option<u16>,
    pub bold: bool,
    pub italic: bool,
    pub underline: bool,
    pub color: Option<String>,
    pub alignment: Option<RichAlignment>,
    pub left_indent_twips: Option<u32>,
    pub first_line_indent_twips: Option<i32>,
    pub space_before_twips: Option<u32>,
    pub space_after_twips: Option<u32>,
    pub line_spacing: Option<RichLineSpacing>,
    /// The tab stops the style gives its paragraphs (`서식(O) ▸ 탭`).
    pub tab_stops: Vec<RichTabStop>,
    /// The paragraph borders (`서식(O) ▸ 테두리`).
    pub borders: Option<RichParaBorders>,
    /// The paragraph shading fill, six upper-case hex digits.
    pub shading: Option<String>,
    /// The frame of the style (`서식(O) ▸ 프레임`).
    pub frame: Option<RichStyleFrame>,
    /// The numbering of the style (`서식(O) ▸ 번호 매기기`).
    pub numbering: Option<RichStyleNumbering>,
    /// The proofing language of the style (`서식(O) ▸ 언어`).
    pub language: Option<crate::RichDocumentLanguage>,
    /// The keyboard shortcut of the style (`서식(O) ▸ 바로 가기 키`).
    pub shortcut: Option<String>,
    /// The advanced character effects of the style (`서식(O) ▸ 텍스트 효과`).
    pub advanced: CharAdvanced,
    /// Whether the style is offered in the style gallery (`w:qFormat`; absent means hidden).
    pub q_format: bool,
    /// Whether direct formatting updates the style (`w:autoRedefine`).
    pub auto_update: bool,
    /// Whether the style belongs to the template and comes into new documents (`eo:scope="template"`).
    pub template_scope: bool,
    /// The kind of style (`w:type`).
    pub style_type: RichStyleType,
}

impl Default for RichStyleDef {
    fn default() -> Self {
        Self {
            name: String::new(),
            font: None,
            size_half_pt: None,
            bold: false,
            italic: false,
            underline: false,
            color: None,
            alignment: None,
            left_indent_twips: None,
            first_line_indent_twips: None,
            space_before_twips: None,
            space_after_twips: None,
            line_spacing: None,
            tab_stops: Vec::new(),
            borders: None,
            shading: None,
            frame: None,
            numbering: None,
            language: None,
            shortcut: None,
            advanced: CharAdvanced::default(),
            q_format: true,
            auto_update: false,
            template_scope: false,
            style_type: RichStyleType::Paragraph,
        }
    }
}

impl RichStyleDef {
    /// The style within bounds: a name of 1 to [`MAX_STYLE_NAME_CHARS`] characters without control characters,
    /// a font name of the same limits, and paragraph look values within the model's bounds.
    pub fn checked(self) -> Option<Self> {
        let name = self.name.trim();
        let font_ok = self.font.as_deref().is_none_or(|f| {
            let font = f.trim();
            !font.is_empty()
                && font.chars().count() <= MAX_STYLE_NAME_CHARS
                && !font.chars().any(char::is_control)
        });
        let spacing_ok = self.line_spacing.is_none_or(|spacing| match spacing {
            RichLineSpacing::Multiple(percent) => (1..=1000).contains(&percent),
            RichLineSpacing::AtLeast(twips) | RichLineSpacing::Exact(twips) => {
                (1..=31_680).contains(&twips)
            }
            RichLineSpacing::Between(twips) => twips <= 31_680,
        });
        let ok = !name.is_empty()
            && name.chars().count() <= MAX_STYLE_NAME_CHARS
            && !name.chars().any(char::is_control)
            && name == self.name
            && font_ok
            && self.size_half_pt.is_none_or(|s| (1..=3276).contains(&s))
            && self.left_indent_twips.is_none_or(|v| v <= 288_000)
            && self
                .first_line_indent_twips
                .is_none_or(|v| (-288_000..=288_000).contains(&v))
            && self.space_before_twips.is_none_or(|v| v <= 8000)
            && self.space_after_twips.is_none_or(|v| v <= 8000)
            && spacing_ok
            && self
                .color
                .as_deref()
                .is_none_or(|c| crate::normalize_hex_color(c).as_deref() == Some(c))
            && self
                .shading
                .as_deref()
                .is_none_or(|c| crate::normalize_hex_color(c).as_deref() == Some(c))
            && self.frame.as_ref().is_none_or(|f| f.checked().is_some())
            && self
                .numbering
                .as_ref()
                .is_none_or(|n| n.checked().is_some())
            && self.shortcut.as_deref().is_none_or(|s| {
                !s.is_empty() && s.chars().count() <= 64 && !s.chars().any(char::is_control)
            })
            && self.tab_stops.len() <= MAX_TAB_STOPS
            && self
                .tab_stops
                .iter()
                .all(|t| t.pos_twips <= MAX_TAB_POSITION_TWIPS)
            && self.borders.as_ref().is_none_or(|b| {
                b.is_empty()
                    || [&b.top, &b.bottom, &b.left, &b.right]
                        .into_iter()
                        .flatten()
                        .all(|l| l.clone().checked().is_some())
            });
        ok.then_some(self)
    }
}

/// The names the word processor gives its own styles; a style of the user cannot take one (a file with the same name would
/// be read as that style).
pub fn is_reserved_style_name(name: &str) -> bool {
    const RESERVED: [&str; 12] = [
        "표준",
        "본문",
        "Normal",
        "Caption",
        "caption",
        "Hyperlink",
        "List Bullet",
        "List Number",
        "Table Normal",
        "Header",
        "Footer",
        "Default Paragraph Font",
    ];
    RESERVED.iter().any(|r| r.eq_ignore_ascii_case(name))
        || crate::rich_xml::heading_level_from_name(name) > 0
        || name.get(..3).is_some_and(|p| p.eq_ignore_ascii_case("toc"))
}

/// What a paragraph carries of the features of PD-401 (one field of [`RichParagraph`], so a paragraph without them costs one
/// empty value).
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct RichParagraphWord {
    pub tab_stops: Vec<RichTabStop>,
    pub borders: Option<RichParaBorders>,
    /// Paragraph shading: fill color, six upper-case hex digits.
    pub shading: Option<String>,
    pub drop_cap: Option<RichDropCap>,
    /// The paragraph starts in the next column (a `w:br w:type="column"` before its text).
    pub column_break_before: bool,
    /// The paragraph gets no line number (`w:suppressLineNumbers`), whatever the section's line numbering says.
    pub suppress_line_numbers: bool,
    /// The look of the column layout the paragraph's section has.
    pub column_look: Option<RichColumnLook>,
    /// The individual widths and gaps of the columns when they are not equal (`PD-558`).
    pub column_specs: Option<Box<[RichColumnSpec]>>,
    pub text_boxes: Vec<RichTextBox>,
    /// The name of the style of the user the paragraph has ([`crate::RichDocument::styles`]).
    pub style_name: Option<String>,
    /// Explicit outline level (`개요 수준`, 1-9); 0 is body text or the level of the heading style.
    pub outline_level: u8,
    /// Cached verbatim `<w:p>...</w:p>` bytes and semantic fingerprint from an opened DOCX
    /// package for lossless re-serialization of untouched paragraphs (PD-541).
    pub source_xml: crate::docx_lossless::PreservedParagraphXmlSlot,
}

impl RichParagraphWord {
    pub fn is_default(&self) -> bool {
        *self == Self::default()
    }
}

/// The OMML of an equation of a save request, checked against the list of elements and the bounds the reader holds, and its
/// linear text; `None` when it is not one equation or past a bound.
pub fn checked_omml(omml: &str) -> Option<(String, String)> {
    crate::doc_engine::checked_omml(omml)
}

// ---------------------------------------------------------------- DOCX writers

/// The id of a style of the user in `word/styles.xml` (`EoStyle` and its place in the list), or `None` for a name the
/// document does not list.
pub(crate) fn docx_custom_style_id(styles: &[RichStyleDef], name: &str) -> Option<String> {
    styles
        .iter()
        .position(|s| s.name == name)
        .map(|i| format!("EoStyle{}", i + 1))
}

/// Custom paragraph styles as `w:style` elements (`ECMA-376-1` §17.7.4.17: `w:name`, `w:basedOn`, `w:qFormat`, `w:pPr`, `w:rPr`).
pub(crate) fn docx_custom_styles_xml(styles: &[RichStyleDef]) -> String {
    let mut xml = String::new();
    let mut ppr = String::new();
    let mut rpr = String::new();
    for (i, s) in styles.iter().enumerate() {
        let scope = if s.template_scope {
            " eo:scope=\"template\""
        } else {
            ""
        };
        let shortcut = s.shortcut.as_deref().map_or(String::new(), |v| {
            format!(" eo:shortcut=\"{}\"", crate::XmlSanitizer::escape(v))
        });
        let numbering_attrs = s.numbering.as_ref().map_or(String::new(), |n| {
            format!(
                " eo:numKind=\"{}\" eo:numStyle=\"{}\" eo:numFormat=\"{}\" eo:numStart=\"{}\" eo:numIndent=\"{}\"",
                n.kind,
                n.num_style,
                crate::XmlSanitizer::escape(&n.format),
                n.start,
                n.indent_twips
            )
        });
        let _ = write!(
            xml,
            "<w:style w:type=\"{}\" w:customStyle=\"1\" w:styleId=\"EoStyle{}\"{scope}{shortcut}{numbering_attrs}><w:name w:val=\"{}\"/><w:basedOn w:val=\"Normal\"/>",
            s.style_type.wire_name(),
            i + 1,
            crate::XmlSanitizer::escape(&s.name)
        );
        if s.auto_update {
            xml.push_str("<w:autoRedefine/>");
        }
        if s.q_format {
            xml.push_str("<w:qFormat/>");
        }
        ppr.clear();
        if let Some(frame) = s.frame.as_ref().filter(|f| f.checked().is_some()) {
            let _ = write!(
                ppr,
                "<w:framePr w:wrap=\"{}\" w:hAnchor=\"{}\" w:vAnchor=\"{}\" w:xAlign=\"{}\" w:yAlign=\"{}\" w:hSpace=\"{}\" w:vSpace=\"{}\" eo:right=\"{}\" eo:bottom=\"{}\"",
                frame.wrap,
                frame.h_anchor,
                frame.v_anchor,
                frame.h_align,
                frame.v_align,
                frame.left,
                frame.top,
                frame.right,
                frame.bottom
            );
            if let Some(w) = frame.width {
                let _ = write!(ppr, " w:w=\"{w}\"");
            }
            if let Some(h) = frame.height {
                let _ = write!(ppr, " w:h=\"{h}\"");
            }
            ppr.push_str("/>");
        }
        if let Some(borders) = s.borders.as_ref().filter(|b| !b.is_empty()) {
            ppr.push_str("<w:pBdr>");
            for (tag, side) in [
                ("w:top", &borders.top),
                ("w:left", &borders.left),
                ("w:bottom", &borders.bottom),
                ("w:right", &borders.right),
            ] {
                if let Some(line) = side {
                    let _ = write!(
                        ppr,
                        "<{tag} w:val=\"{}\" w:sz=\"{}\" w:space=\"{}\" w:color=\"{}\"/>",
                        line.style.wire_name(),
                        line.eighths,
                        line.space_pt,
                        line.color.as_deref().unwrap_or("auto")
                    );
                }
            }
            ppr.push_str("</w:pBdr>");
        }
        if let Some(fill) = &s.shading {
            let _ = write!(
                ppr,
                "<w:shd w:val=\"clear\" w:color=\"auto\" w:fill=\"{fill}\"/>"
            );
        }
        if !s.tab_stops.is_empty() {
            ppr.push_str(&docx_tab_stops_xml(&s.tab_stops));
        }
        if s.space_before_twips.is_some()
            || s.space_after_twips.is_some()
            || s.line_spacing.is_some()
        {
            ppr.push_str("<w:spacing");
            if let Some(v) = s.space_before_twips {
                let _ = write!(ppr, " w:before=\"{v}\"");
            }
            if let Some(v) = s.space_after_twips {
                let _ = write!(ppr, " w:after=\"{v}\"");
            }
            if let Some(spacing) = s.line_spacing {
                ppr.push_str(&crate::doc_engine::docx_write_helpers::docx_line_attributes(spacing));
            }
            ppr.push_str("/>");
        }
        if s.left_indent_twips.is_some() || s.first_line_indent_twips.is_some() {
            ppr.push_str("<w:ind");
            if let Some(v) = s.left_indent_twips {
                let _ = write!(ppr, " w:left=\"{v}\"");
            }
            match s.first_line_indent_twips {
                Some(v) if v >= 0 => {
                    let _ = write!(ppr, " w:firstLine=\"{v}\"");
                }
                Some(v) => {
                    let _ = write!(ppr, " w:hanging=\"{}\"", v.unsigned_abs());
                }
                None => {}
            }
            ppr.push_str("/>");
        }
        if let Some(a) = s.alignment {
            let jc = match a {
                RichAlignment::Left => "left",
                RichAlignment::Center => "center",
                RichAlignment::Right => "right",
                RichAlignment::Justify => "both",
                RichAlignment::Distribute => "distribute",
            };
            let _ = write!(ppr, "<w:jc w:val=\"{jc}\"/>");
        }
        if !ppr.is_empty() {
            let _ = write!(xml, "<w:pPr>{ppr}</w:pPr>");
        }
        rpr.clear();
        if let Some(font) = &s.font {
            let f = crate::XmlSanitizer::escape(font);
            let _ = write!(
                rpr,
                "<w:rFonts w:ascii=\"{f}\" w:hAnsi=\"{f}\" w:eastAsia=\"{f}\"/>"
            );
        }
        if s.bold {
            rpr.push_str("<w:b/>");
        }
        if s.italic {
            rpr.push_str("<w:i/>");
        }
        rpr.push_str(&s.advanced.fx.docx_caps());
        if s.advanced.fx.double_strike {
            rpr.push_str("<w:dstrike/>");
        }
        rpr.push_str(s.advanced.fx.docx_vanish());
        if let Some(color) = &s.color {
            let _ = write!(rpr, "<w:color w:val=\"{color}\"/>");
        }
        rpr.push_str(&s.advanced.docx_xml());
        if let Some(size) = s.size_half_pt {
            let _ = write!(rpr, "<w:sz w:val=\"{size}\"/><w:szCs w:val=\"{size}\"/>");
        }
        if s.underline {
            rpr.push_str(&s.advanced.fx.docx_underline());
        }
        rpr.push_str(&s.advanced.fx.docx_emphasis());
        rpr.push_str(&s.advanced.open_type.docx_xml());
        rpr.push_str(&s.advanced.fx.docx_w14_xml());
        if let Some(lang) = s.language {
            let tag = lang.wire_name();
            let _ = write!(
                rpr,
                "<w:lang w:val=\"{tag}\" w:eastAsia=\"{tag}\" w:bidi=\"{tag}\"/>"
            );
        }
        if !rpr.is_empty() {
            let _ = write!(xml, "<w:rPr>{rpr}</w:rPr>");
        }
        xml.push_str("</w:style>");
    }
    xml
}

/// `w:framePr` of a drop cap paragraph, as the word processor writes it (the paragraph is a frame that the text wraps around).
pub(crate) fn docx_frame_pr_xml(cap: Option<RichDropCap>) -> String {
    cap.map_or(String::new(), |c| {
        // `w:hSpace` is the horizontal distance between the frame and the text around it (ECMA-376 17.3.1.11).
        let distance = if c.distance_twips > 0 {
            format!(" w:hSpace=\"{}\"", c.distance_twips)
        } else {
            String::new()
        };
        format!(
            "<w:framePr w:dropCap=\"{}\" w:lines=\"{}\"{distance} w:wrap=\"around\" w:vAnchor=\"text\" w:hAnchor=\"text\"/>",
            if c.in_margin { "margin" } else { "drop" },
            c.lines
        )
    })
}

/// `w:pBdr` and `w:shd` of a paragraph (schema order: before `w:tabs`).
pub(crate) fn docx_borders_xml(w: &RichParagraphWord) -> String {
    let mut xml = String::new();
    if let Some(borders) = w.borders.as_ref().filter(|b| !b.is_empty()) {
        xml.push_str("<w:pBdr>");
        for (tag, side) in [
            ("w:top", &borders.top),
            ("w:left", &borders.left),
            ("w:bottom", &borders.bottom),
            ("w:right", &borders.right),
        ] {
            if let Some(line) = side {
                let _ = write!(
                    xml,
                    "<{tag} w:val=\"{}\" w:sz=\"{}\" w:space=\"{}\" w:color=\"{}\"/>",
                    line.style.wire_name(),
                    line.eighths,
                    line.space_pt,
                    line.color.as_deref().unwrap_or("auto")
                );
            }
        }
        xml.push_str("</w:pBdr>");
    }
    if let Some(fill) = &w.shading {
        let _ = write!(
            xml,
            "<w:shd w:val=\"clear\" w:color=\"auto\" w:fill=\"{fill}\"/>"
        );
    }
    xml
}

/// `w:tabs` of the stops of a paragraph.
pub(crate) fn docx_tab_stops_xml(stops: &[RichTabStop]) -> String {
    if stops.is_empty() {
        return String::new();
    }
    let mut xml = String::from("<w:tabs>");
    for s in stops {
        let _ = write!(xml, "<w:tab w:val=\"{}\"", s.align.wire_name());
        if s.leader != RichTabLeader::None {
            let _ = write!(xml, " w:leader=\"{}\"", s.leader.wire_name());
        }
        let _ = write!(xml, " w:pos=\"{}\"/>", s.pos_twips);
    }
    xml.push_str("</w:tabs>");
    xml
}

const MC_NAMESPACE: &str = "http://schemas.openxmlformats.org/markup-compatibility/2006";
const WPS_NAMESPACE: &str = concat!(
    "http://schemas.mi",
    "crosoft.com/office/word/2010/wordprocessingShape"
);
const VML_NAMESPACE: &str = concat!("urn:schemas-mi", "crosoft-com:vml");
const OFFICE_NAMESPACE: &str = concat!("urn:schemas-mi", "crosoft-com:office:office");
const WORD_VML_NAMESPACE: &str = concat!("urn:schemas-mi", "crosoft-com:office:word");

/// A WordprocessingShape text box run (`mc:AlternateContent` with `mc:Choice Requires="wps"` holding
/// `w:drawing`/`wp:anchor`/`wps:wsp` and `mc:Fallback` holding ECMA-376-4 §14.1.2 VML `w:pict`/`v:shape`, PD-474).
/// `paragraphs` is the serialized inner WordprocessingML body.
pub(crate) fn docx_text_box_run(index: usize, b: &RichTextBox, paragraphs: &str) -> String {
    // Points with four decimals, rounded (a 96 dpi pixel is 0.75 pt, so pixel sizes are written exactly).
    let pt = |emu: u32| {
        let tenth_thousandths = (u64::from(emu) * 10_000 + 6_350) / 12_700;
        format!(
            "{}.{:04}pt",
            tenth_thousandths / 10_000,
            tenth_thousandths % 10_000
        )
    };
    let (z, wrap, behind, wp_wrap) = match b.wrap {
        RichImageWrap::Behind => ("-1", "none", "1", "<wp:wrapNone/>"),
        RichImageWrap::InFront => ("1", "none", "0", "<wp:wrapNone/>"),
        RichImageWrap::TopBottom => ("1", "topAndBottom", "0", "<wp:wrapTopAndBottom/>"),
        _ => (
            "1",
            "square",
            "0",
            "<wp:wrapSquare wrapText=\"bothSides\"/>",
        ),
    };
    let fill = b.fill.as_deref().map_or(" filled=\"f\"".to_string(), |c| {
        format!(" fillcolor=\"#{c}\"")
    });
    let wps_fill = b.fill.as_deref().map_or("<a:noFill/>".to_string(), |c| {
        format!("<a:solidFill><a:srgbClr val=\"{c}\"/></a:solidFill>")
    });
    let stroke = if b.border { "t" } else { "f" };
    let f = &b.format;
    let wps_ln = if !b.border {
        "<a:ln><a:noFill/></a:ln>".to_string()
    } else {
        let w_attr = f.outline_eighths.map_or(String::new(), |e| {
            format!(" w=\"{}\"", (u64::from(e) * 12_700 + 4) / 8)
        });
        let ln_fill = f.outline_color.as_deref().map_or(String::new(), |c| {
            format!("<a:solidFill><a:srgbClr val=\"{c}\"/></a:solidFill>")
        });
        let ln_dash = match f.outline_dash {
            RichBorderStyle::Dashed => "<a:prstDash val=\"dash\"/>",
            RichBorderStyle::Dotted => "<a:prstDash val=\"sysDot\"/>",
            _ => "",
        };
        format!("<a:ln{w_attr}>{ln_fill}{ln_dash}</a:ln>")
    };
    let wps_vert = match f.direction {
        RichTextDirection::Horizontal => "",
        RichTextDirection::Rotate90 => " vert=\"vert\"",
        RichTextDirection::Rotate270 => " vert=\"vert270\"",
    };
    // The warp of the text (`a:bodyPr/a:prstTxWarp`, PD-1079): the preset and its adjust values.
    let warp_xml = f.warp.as_ref().map_or_else(String::new, |w| {
        let mut adj = String::new();
        for (name, value) in &w.adj {
            let _ = write!(adj, "<a:gd name=\"{name}\" fmla=\"val {value}\"/>");
        }
        format!(
            "<a:prstTxWarp prst=\"{}\"><a:avLst>{adj}</a:avLst></a:prstTxWarp>",
            w.preset
        )
    });
    let wps_body = if warp_xml.is_empty() {
        format!(
            "<wps:bodyPr{wps_vert} wrap=\"square\" lIns=\"91440\" tIns=\"45720\" rIns=\"91440\" bIns=\"45720\"/>"
        )
    } else {
        format!(
            "<wps:bodyPr{wps_vert} wrap=\"square\" lIns=\"91440\" tIns=\"45720\" rIns=\"91440\" bIns=\"45720\">{warp_xml}</wps:bodyPr>"
        )
    };
    let descr_attr = f
        .alt
        .as_deref()
        .filter(|a| !a.is_empty())
        .map(|a| format!(" descr=\"{}\"", crate::XmlSanitizer::escape(a)))
        .unwrap_or_default();
    // The outline of the VML fallback shape (ECMA-376 Part 4 14.1.2.20, 14.1.2.22).
    let line = f
        .outline_color
        .as_deref()
        .map_or(String::new(), |c| format!(" strokecolor=\"#{c}\""))
        + &f.outline_eighths.map_or(String::new(), |w| {
            format!(" strokeweight=\"{}pt\"", f64::from(w) / 8.0)
        });
    let dash = match f.outline_dash {
        RichBorderStyle::Dashed => "<v:stroke dashstyle=\"dash\"/>",
        RichBorderStyle::Dotted => "<v:stroke dashstyle=\"dot\"/>",
        _ => "",
    };
    let flow = match f.direction {
        RichTextDirection::Horizontal => "",
        RichTextDirection::Rotate90 => " style=\"layout-flow:vertical\"",
        RichTextDirection::Rotate270 => {
            " style=\"layout-flow:vertical;mso-layout-flow-alt:bottom-to-top\""
        }
    };
    let alt_attr = f
        .alt
        .as_deref()
        .filter(|a| !a.is_empty())
        .map(|a| format!(" alt=\"{}\"", crate::XmlSanitizer::escape(a)))
        .unwrap_or_default();
    let doc_pr_id = 10_000usize.saturating_add(index);
    let rel_h = 251_658_240usize.saturating_add(index);
    format!(
        concat!(
            "<w:r><mc:AlternateContent xmlns:mc=\"{mc}\">",
            "<mc:Choice xmlns:wps=\"{wps}\" Requires=\"wps\"><w:drawing>",
            "<wp:anchor distT=\"0\" distB=\"0\" distL=\"114300\" distR=\"114300\" simplePos=\"0\" ",
            "relativeHeight=\"{rel_h}\" behindDoc=\"{behind}\" locked=\"0\" layoutInCell=\"1\" allowOverlap=\"1\">",
            "<wp:simplePos x=\"0\" y=\"0\"/>",
            "<wp:positionH relativeFrom=\"column\"><wp:posOffset>0</wp:posOffset></wp:positionH>",
            "<wp:positionV relativeFrom=\"paragraph\"><wp:posOffset>0</wp:posOffset></wp:positionV>",
            "<wp:extent cx=\"{cx}\" cy=\"{cy}\"/>",
            "<wp:effectExtent l=\"0\" t=\"0\" r=\"0\" b=\"0\"/>",
            "{wp_wrap}",
            "<wp:docPr id=\"{doc_pr_id}\" name=\"Text Box {index}\"{descr_attr}/>",
            "<wp:cNvGraphicFramePr/>",
            "<a:graphic><a:graphicData uri=\"{wps}\">",
            "<wps:wsp><wps:cNvSpPr txBox=\"1\"/><wps:spPr>",
            "<a:xfrm><a:off x=\"0\" y=\"0\"/><a:ext cx=\"{cx}\" cy=\"{cy}\"/></a:xfrm>",
            "<a:prstGeom prst=\"rect\"><a:avLst/></a:prstGeom>{wps_fill}{wps_ln}</wps:spPr>",
            "<wps:txbx><w:txbxContent>{paras}</w:txbxContent></wps:txbx>",
            "{wps_body}",
            "</wps:wsp></a:graphicData></a:graphic></wp:anchor></w:drawing></mc:Choice>",
            "<mc:Fallback><w:pict xmlns:v=\"{vml}\" xmlns:o=\"{office}\" xmlns:w10=\"{w10}\">",
            "<v:shapetype id=\"_x0000_t202\" coordsize=\"21600,21600\" o:spt=\"202\" path=\"m,l,21600r21600,l21600,xe\">",
            "<v:stroke joinstyle=\"miter\"/><v:path gradientshapeok=\"t\" o:connecttype=\"rect\"/></v:shapetype>",
            "<v:shape id=\"eo_textbox_{index}\" type=\"#_x0000_t202\"{alt_attr} ",
            "style=\"position:absolute;margin-left:0;margin-top:0;width:{w};height:{h};z-index:{z};mso-wrap-style:square\"",
            "{fill}{line} stroked=\"{stroke}\">{dash}<v:textbox{flow}><w:txbxContent>{paras}</w:txbxContent></v:textbox>",
            "<w10:wrap type=\"{wrap}\"/></v:shape></w:pict></mc:Fallback></mc:AlternateContent></w:r>"
        ),
        mc = MC_NAMESPACE,
        wps = WPS_NAMESPACE,
        rel_h = rel_h,
        behind = behind,
        cx = b.width_emu,
        cy = b.height_emu,
        wp_wrap = wp_wrap,
        doc_pr_id = doc_pr_id,
        descr_attr = descr_attr,
        wps_fill = wps_fill,
        wps_ln = wps_ln,
        wps_body = wps_body,
        vml = VML_NAMESPACE,
        office = OFFICE_NAMESPACE,
        w10 = WORD_VML_NAMESPACE,
        index = index,
        alt_attr = alt_attr,
        w = pt(b.width_emu),
        h = pt(b.height_emu),
        z = z,
        fill = fill,
        line = line,
        stroke = stroke,
        dash = dash,
        flow = flow,
        paras = paragraphs,
        wrap = wrap,
    )
}
