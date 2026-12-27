//! The page color and the page border of a document (design ▸ page background, PD-446), and their DOCX forms.

use std::fmt::Write;

use crate::rich_page_setup::RichPageMargins;
use crate::rich_word_blocks::{RichBorderLine, RichParaBorders};

/// A page border's added look: a shadow, or the frame effect (`w:frame`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default)]
pub enum RichPageBorderEffect {
    #[default]
    None,
    Shadow,
    ThreeD,
}

impl RichPageBorderEffect {
    pub const fn wire_name(self) -> &'static str {
        match self {
            Self::None => "none",
            Self::Shadow => "shadow",
            Self::ThreeD => "threeD",
        }
    }

    pub fn from_wire_name(name: &str) -> Option<Self> {
        [Self::None, Self::Shadow, Self::ThreeD]
            .into_iter()
            .find(|e| e.wire_name() == name)
    }
}

/// The border around every page of a document. `from_text` measures the lines' distance from the text edge (DOCX
/// `w:offsetFrom="text"`); otherwise from the page edge.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct RichPageBorder {
    pub borders: RichParaBorders,
    pub from_text: bool,
    pub effect: RichPageBorderEffect,
}

impl RichPageBorder {
    /// The border with every line inside its bounds, or `None` when it has no line or a line is out of bounds.
    pub fn checked(self) -> Option<Self> {
        if self.borders.is_empty() {
            return None;
        }
        let b = self.borders;
        let each = |side: Option<RichBorderLine>| match side {
            None => Some(None),
            Some(line) => line.checked().map(Some),
        };
        Some(Self {
            borders: RichParaBorders {
                top: each(b.top)?,
                right: each(b.right)?,
                bottom: each(b.bottom)?,
                left: each(b.left)?,
            },
            from_text: self.from_text,
            effect: self.effect,
        })
    }
}

/// `RRGGBB` (with or without `#`) as a number; `None` for anything else, `auto` included.
pub fn parse_rgb(raw: &str) -> Option<u32> {
    crate::hex_codec::parse_rgb_trimmed_hash(raw)
}

fn hex(rgb: u32) -> String {
    crate::hex_codec::format_rgb_hex(rgb)
}

/// The XML namespaces of the VML background fill (`v:background`, `v:fill` and `o:` attributes), for the
/// `w:document` root when the page has a picture.
pub(crate) const DOCX_BACKGROUND_NAMESPACES: &str = concat!(
    " xmlns:v=\"urn:schemas-mi",
    "crosoft-com:vml\" xmlns:o=\"urn:schemas-mi",
    "crosoft-com:office:office\""
);

/// The end of the `w:document` start tag and the start of the body: `<w:background>` comes between them.
pub(crate) fn docx_body_open(color: Option<u32>, page_image_rel: Option<&str>) -> String {
    let background = match (color, page_image_rel) {
        (_, Some(rel)) => format!(
            "<w:background w:color=\"{}\"><v:background id=\"_x0000_s1025\" o:bwmode=\"white\" o:targetscreensize=\"1024,768\"><v:fill r:id=\"{}\" o:title=\"\" recolor=\"t\" rotate=\"t\" type=\"frame\"/></v:background></w:background>",
            hex(color.unwrap_or(0xFF_FFFF)),
            crate::XmlSanitizer::escape(rel)
        ),
        (Some(rgb), None) => format!("<w:background w:color=\"{}\"/>", hex(rgb)),
        (None, None) => String::new(),
    };
    format!(">{background}<w:body>")
}

/// `w:pgMar` followed by `w:pgBorders` (when the document has a border), in the `CT_SectPr` order.
pub(crate) fn docx_section_margins_and_border(
    margins: Option<&RichPageMargins>,
    binding: crate::RichBinding,
    border: Option<&RichPageBorder>,
) -> String {
    format!(
        "{}{}",
        crate::rich_page_frame::docx_page_margins(margins, binding),
        docx_page_borders_xml(border)
    )
}

/// `w:pgBorders` for a DOCX section, or empty when the document has no valid page border.
pub(crate) fn docx_page_borders_xml(border: Option<&RichPageBorder>) -> String {
    let Some(border) = border.cloned().and_then(RichPageBorder::checked) else {
        return String::new();
    };
    let offset = if border.from_text { "text" } else { "page" };
    let mut xml = format!("<w:pgBorders w:offsetFrom=\"{offset}\">");
    let flag = match border.effect {
        RichPageBorderEffect::None => "",
        RichPageBorderEffect::Shadow => " w:shadow=\"1\"",
        RichPageBorderEffect::ThreeD => " w:frame=\"1\"",
    };
    for (tag, side) in [
        ("w:top", &border.borders.top),
        ("w:left", &border.borders.left),
        ("w:bottom", &border.borders.bottom),
        ("w:right", &border.borders.right),
    ] {
        if let Some(line) = side {
            let _ = write!(
                xml,
                "<{tag} w:val=\"{}\" w:sz=\"{}\" w:space=\"{}\" w:color=\"{}\"{flag}/>",
                line.style.wire_name(),
                line.eighths,
                line.space_pt,
                line.color.as_deref().unwrap_or("auto")
            );
        }
    }
    xml.push_str("</w:pgBorders>");
    xml
}
