//! Text effects of the 글꼴 tab beyond bold, italic, single underline and single strikethrough (PD-376): double strikethrough,
//! small capitals, all capitals, hidden text, the underline style and colour, and the emphasis mark.
//!
//! Implemented cleanly from ECMA-376 Part 1 §17.3.2 (`w:caps`, `w:smallCaps`, `w:vanish`,
//! `w:dstrike`, `w:em`, `w:u` with validated 17-entry `ST_Underline` index and `w:color`),
//! ODF 1.2 (`style:text-underline-*`, `style:text-line-through-type`, `style:text-emphasize`,
//! `fo:font-variant`, `fo:text-transform`, `text:display`), and RTF 1.9.1 (`\ul*`, `\striked`,
//! `\caps`, `\scaps`, `\v`, `\accdot`, `\acccomma`).
//!
//! DOCX, ODT and RTF carry them (the RTF underline colour has no word here). HWPX carries the double strikethrough, the
//! underline shape and colour and the emphasis mark (`rich_char_fx_hwpx.rs`, PD-379), not the capitals or hidden text; Pages
//! drops them.

/// The `ST_Underline` names that have a line (`single` first); the index is [`TextFx::underline_style`].
const UNDERLINE_NAMES: [&str; 17] = [
    "single",
    "words",
    "double",
    "thick",
    "dotted",
    "dottedHeavy",
    "dash",
    "dashedHeavy",
    "dashLong",
    "dashLongHeavy",
    "dotDash",
    "dashDotHeavy",
    "dotDotDash",
    "dashDotDotHeavy",
    "wave",
    "wavyHeavy",
    "wavyDouble",
];
/// Emphasis marks: none, dot, comma, circle, dot below (`w:em`).
const EMPHASIS_DOCX: [&str; 5] = ["none", "dot", "comma", "circle", "underDot"];

/// Largest emphasis index and underline style index; a packed value beyond them is refused.
pub const MAX_EMPHASIS: u8 = 4;
pub const MAX_UNDERLINE_STYLE: u8 = 16;
/// Largest packed effects value: 4 flag bits, 3 emphasis bits, 5 underline style bits.
pub const MAX_PACKED_FX: u32 = (1 << 12) - 1;
/// Largest text outline thickness in quarter-points (100 pt = 400 qpt; 1 qpt = 3,175 EMU).
pub const MAX_TEXT_OUTLINE_QPT: u16 = 400;
const EMU_PER_QPT: u64 = 3_175;

const FLAG_DOUBLE_STRIKE: u32 = 1;
const FLAG_SMALL_CAPS: u32 = 2;
const FLAG_ALL_CAPS: u32 = 4;
const FLAG_HIDDEN: u32 = 8;
const EMPHASIS_SHIFT: u32 = 4;
const UNDERLINE_SHIFT: u32 = 7;

/// The effects of one run; everything is off (zero, `None`) when the run inherits.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default)]
pub struct TextFx {
    pub double_strike: bool,
    pub small_caps: bool,
    pub all_caps: bool,
    pub hidden: bool,
    /// 0 none, 1 dot, 2 comma, 3 circle, 4 dot below.
    pub emphasis: u8,
    /// Index of the underline name (0 is a single line); only meaningful while the run is underlined.
    pub underline_style: u8,
    /// Underline colour as 0xRRGGBB; `None` is the text colour (자동).
    pub underline_color: Option<u32>,
    /// Solid text fill override (`w14:textFill`, PD-429) as 0xRRGGBB.
    pub text_fill_color: Option<u32>,
    /// Text outline colour (`w14:textOutline`, PD-429) as 0xRRGGBB.
    pub text_outline_color: Option<u32>,
    /// Text outline thickness in quarter-points (`1..=MAX_TEXT_OUTLINE_QPT`, PD-429).
    pub text_outline_width_qpt: Option<u16>,
    /// Drop shadow (`w14:shadow`, PD-429).
    pub text_shadow: bool,
    /// Glow colour (`w14:glow`, PD-429) as 0xRRGGBB.
    pub text_glow_color: Option<u32>,
    /// Reflection (`w14:reflection`, PD-429).
    pub text_reflection: bool,
}

impl TextFx {
    pub fn is_none(&self) -> bool {
        *self == Self::default()
    }

    /// The effects of `self` added to `inherited`: a flag is on when either has it, and a value (emphasis, underline style and
    /// colour) is `self`'s when it names one.
    #[cfg(test)]
    pub(crate) fn or(self, inherited: Self) -> Self {
        Self {
            double_strike: self.double_strike || inherited.double_strike,
            small_caps: self.small_caps || inherited.small_caps,
            all_caps: self.all_caps || inherited.all_caps,
            hidden: self.hidden || inherited.hidden,
            emphasis: if self.emphasis == 0 {
                inherited.emphasis
            } else {
                self.emphasis
            },
            underline_style: if self.underline_style == 0 {
                inherited.underline_style
            } else {
                self.underline_style
            },
            underline_color: self.underline_color.or(inherited.underline_color),
            text_fill_color: self.text_fill_color.or(inherited.text_fill_color),
            text_outline_color: self.text_outline_color.or(inherited.text_outline_color),
            text_outline_width_qpt: self
                .text_outline_width_qpt
                .or(inherited.text_outline_width_qpt),
            text_shadow: self.text_shadow || inherited.text_shadow,
            text_glow_color: self.text_glow_color.or(inherited.text_glow_color),
            text_reflection: self.text_reflection || inherited.text_reflection,
        }
    }

    /// The flags, emphasis and underline style as one integer (`MAX_PACKED_FX` at most); the colour travels on its own.
    pub fn pack(&self) -> u32 {
        let flag = |on: bool, bit: u32| if on { bit } else { 0 };
        flag(self.double_strike, FLAG_DOUBLE_STRIKE)
            | flag(self.small_caps, FLAG_SMALL_CAPS)
            | flag(self.all_caps, FLAG_ALL_CAPS)
            | flag(self.hidden, FLAG_HIDDEN)
            | u32::from(self.emphasis) << EMPHASIS_SHIFT
            | u32::from(self.underline_style) << UNDERLINE_SHIFT
    }

    /// The effects of a packed integer and an optional colour; `None` when the emphasis or underline style is out of range
    /// or the integer has bits beyond [`MAX_PACKED_FX`].
    pub fn unpack(packed: u32, underline_color: Option<u32>) -> Option<Self> {
        let emphasis = (packed >> EMPHASIS_SHIFT & 0b111) as u8;
        let underline_style = (packed >> UNDERLINE_SHIFT & 0b1_1111) as u8;
        (packed <= MAX_PACKED_FX
            && emphasis <= MAX_EMPHASIS
            && underline_style <= MAX_UNDERLINE_STYLE
            && underline_color.is_none_or(|c| c <= 0xFF_FFFF))
        .then_some(Self {
            double_strike: packed & FLAG_DOUBLE_STRIKE != 0,
            small_caps: packed & FLAG_SMALL_CAPS != 0,
            all_caps: packed & FLAG_ALL_CAPS != 0,
            hidden: packed & FLAG_HIDDEN != 0,
            emphasis,
            underline_style,
            underline_color,
            ..Self::default()
        })
    }

    /// The `w:u` of an underlined run: the style name and the colour.
    pub(crate) fn docx_underline(&self) -> String {
        let name = UNDERLINE_NAMES[usize::from(self.underline_style.min(MAX_UNDERLINE_STYLE))];
        match self.underline_color {
            Some(color) => format!("<w:u w:val=\"{name}\" w:color=\"{color:06X}\"/>"),
            None => format!("<w:u w:val=\"{name}\"/>"),
        }
    }

    /// `w:caps` and `w:smallCaps`, which go before `w:strike` in `w:rPr`.
    pub(crate) fn docx_caps(&self) -> String {
        let mut xml = String::new();
        if self.all_caps {
            xml.push_str("<w:caps/>");
        }
        if self.small_caps {
            xml.push_str("<w:smallCaps/>");
        }
        xml
    }

    /// `w:vanish`, after `w:snapToGrid`.
    pub(crate) fn docx_vanish(&self) -> &'static str {
        if self.hidden {
            "<w:vanish/>"
        } else {
            ""
        }
    }

    /// `w:em`, after `w:vertAlign`.
    pub(crate) fn docx_emphasis(&self) -> String {
        match self.emphasis.min(MAX_EMPHASIS) {
            0 => String::new(),
            n => format!("<w:em w:val=\"{}\"/>", EMPHASIS_DOCX[usize::from(n)]),
        }
    }

    /// Office 2010 WordprocessingML `w14:` text effects (`w14:textOutline`, `w14:textFill`, `w14:shadow`, `w14:reflection`,
    /// `w14:glow`), appended at the end of `<w:rPr>` (PD-429).
    pub(crate) fn docx_w14_xml(&self) -> String {
        let mut xml = String::new();
        if let Some(color) = self.text_outline_color {
            let qpt = self
                .text_outline_width_qpt
                .unwrap_or(4)
                .clamp(1, MAX_TEXT_OUTLINE_QPT);
            let emu = u64::from(qpt) * EMU_PER_QPT;
            xml.push_str(&format!(
                "<w14:textOutline w14:w=\"{emu}\"><w14:solidFill><w14:srgbClr w14:val=\"{color:06X}\"/></w14:solidFill></w14:textOutline>"
            ));
        }
        if let Some(color) = self.text_fill_color {
            xml.push_str(&format!(
                "<w14:textFill><w14:solidFill><w14:srgbClr w14:val=\"{color:06X}\"/></w14:solidFill></w14:textFill>"
            ));
        }
        if self.text_shadow {
            xml.push_str(
                "<w14:shadow w14:blurRad=\"50800\" w14:dist=\"38100\" w14:dir=\"2700000\" w14:algn=\"tl\"><w14:srgbClr w14:val=\"000000\"><w14:alpha w14:val=\"40000\"/></w14:srgbClr></w14:shadow>",
            );
        }
        if self.text_reflection {
            xml.push_str(
                "<w14:reflection w14:blurRad=\"6350\" w14:stA=\"50000\" w14:endPos=\"50000\" w14:dist=\"0\" w14:dir=\"5400000\" w14:sy=\"-100000\"/>",
            );
        }
        if let Some(color) = self.text_glow_color {
            xml.push_str(&format!(
                "<w14:glow w14:rad=\"63500\"><w14:srgbClr w14:val=\"{color:06X}\"><w14:alpha w14:val=\"60000\"/></w14:srgbClr></w14:glow>"
            ));
        }
        xml
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pack_round_trips_and_refuses_out_of_range_fields() {
        let fx = TextFx {
            double_strike: true,
            small_caps: false,
            all_caps: true,
            hidden: true,
            emphasis: 4,
            underline_style: 16,
            underline_color: Some(0xFF_00FF),
            ..TextFx::default()
        };
        assert_eq!(TextFx::unpack(fx.pack(), fx.underline_color), Some(fx));
        assert_eq!(TextFx::unpack(0, None), Some(TextFx::default()));
        assert_eq!(TextFx::unpack(MAX_PACKED_FX + 1, None), None);
        assert_eq!(TextFx::unpack(5 << EMPHASIS_SHIFT, None), None);
        assert_eq!(TextFx::unpack(17 << UNDERLINE_SHIFT, None), None);
        assert_eq!(TextFx::unpack(0, Some(0x100_0000)), None);
        assert_eq!(TextFx::unpack(u32::MAX, None), None);
    }

    #[test]
    fn the_tables_have_one_row_per_underline_style_and_rows_are_distinct() {
        for (i, name) in UNDERLINE_NAMES.iter().enumerate() {
            assert_eq!(
                UNDERLINE_NAMES.iter().position(|n| n == name),
                Some(i),
                "docx {i}"
            );
        }
        assert_eq!(UNDERLINE_NAMES.len(), usize::from(MAX_UNDERLINE_STYLE) + 1);
    }

    #[test]
    fn docx_underline_and_emphasis_emit_standard_xml() {
        let fx = TextFx {
            underline_style: 2,
            double_strike: true,
            small_caps: true,
            emphasis: 2,
            ..TextFx::default()
        };
        assert_eq!(fx.docx_underline(), "<w:u w:val=\"double\"/>");
        assert_eq!(fx.docx_caps(), "<w:smallCaps/>");
        assert_eq!(fx.docx_emphasis(), "<w:em w:val=\"comma\"/>");
    }
}
