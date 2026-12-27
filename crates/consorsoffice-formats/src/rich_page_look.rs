//! The page color and the page border of a document (design ▸ page background, PD-446), and their DOCX and ODT forms.
//!
//! DOCX: `w:background@w:color` before the body with `w:displayBackgroundShape` in the settings, and `w:pgBorders` in the
//! section properties (ECMA-376 17.6.10; `w:sz` is eighths of a point, 2 to 96, `w:space` points, 0 to 31). ODT: the page
//! layout's `fo:background-color`, `fo:border-*`, `fo:padding-*` and `style:shadow` (ODF 1.2 16.5). The ODT page layout has
//! no "from the page edge" distance, so the border is placed by the margin and the padding: the text keeps its place and
//! the border its distance from the page edge (see [`odt_page_look`] and [`odt_read_page_look`]). The reference (`page` or
//! `text`) rides in the foreign attribute [`ODT_PAGE_BORDER_FROM_ATTR`] so a small margin does not change it on a round
//! trip (PD-668).

use std::borrow::Cow;
use std::fmt::Write;

use crate::rich_image::EMU_PER_POINT;
use crate::rich_page_setup::RichPageMargins;
use crate::rich_word_blocks::{
    RichBorderLine, RichBorderStyle, RichParaBorders, MAX_BORDER_SPACE_PT,
};
use crate::xml_stream::{attr, Attrs};

/// Foreign attribute of `style:page-layout-properties` naming the edge an ODT page border is measured from (`page` or
/// `text`). It uses the `urn:consorsoffice:odf-extension:1` namespace declared by the ODT `styles.xml` writer, like the
/// `eo:` attributes of ODS. Readers that do not know it ignore it and still see the border; a file without it is read by
/// its geometry (PD-446 · PD-668).
pub(crate) const ODT_PAGE_BORDER_FROM_ATTR: &str = "eo:page-border-from";

/// Which edge an ODT page border's distance is measured from (`eo:page-border-from`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum OdtPageBorderFrom {
    Page,
    Text,
}

impl OdtPageBorderFrom {
    pub(crate) fn parse(raw: &str) -> Option<Self> {
        match raw.trim() {
            "page" => Some(Self::Page),
            "text" => Some(Self::Text),
            _ => None,
        }
    }

    pub(crate) const fn as_str(self) -> &'static str {
        match self {
            Self::Page => "page",
            Self::Text => "text",
        }
    }
}

/// A page border's added look (the page border tab's 그림자 and 3차원): a shadow, or the frame effect that reverses the line
/// from the edge near the text to the edge far from it (`w:frame`). ODT has the shadow only.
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

// ---------------------------------------------------------------- DOCX

/// The XML namespaces of the VML background fill (`v:background`, `v:fill` and `o:` attributes), for the
/// `w:document` root when the page has a picture or a fill effect. `eo` carries the pattern tile index our writer
/// adds to `v:fill` (readers that do not know it ignore it and still see the solid fallback).
pub(crate) const DOCX_BACKGROUND_NAMESPACES: &str = concat!(
    " xmlns:v=\"urn:schemas-mi",
    "crosoft-com:vml\" xmlns:o=\"urn:schemas-mi",
    "crosoft-com:office:office\" xmlns:eo=\"urn:consorsoffice:doc-page-fill:1\""
);

fn vml_fill_xml(
    page_image_rel: Option<&str>,
    page_image_tile: bool,
    fill: Option<&crate::RichPageFill>,
) -> String {
    if let Some(rel) = page_image_rel {
        let kind = if page_image_tile { "tile" } else { "frame" };
        return format!(
            "<v:fill r:id=\"{}\" o:title=\"\" recolor=\"t\" rotate=\"t\" type=\"{kind}\"/>",
            crate::XmlSanitizer::escape(rel)
        );
    }
    match fill {
        Some(crate::RichPageFill::Gradient(g)) => {
            let (kind, focus) = match g.style {
                crate::RichPageGradientStyle::FromCenter => (
                    "gradientRadial",
                    " focus=\"100%\" focusposition=\"0.5,0.5\" focussize=\"0,0\"".to_string(),
                ),
                _ => (
                    "gradient",
                    format!(
                        " focus=\"100%\" focusposition=\"0,0\" angle=\"{}\"",
                        g.style.docx_angle().unwrap_or(90)
                    ),
                ),
            };
            format!(
                "<v:fill type=\"{kind}\" color=\"#{}\" color2=\"#{}\"{focus} method=\"linear\" rotate=\"t\" o:title=\"\"/>",
                hex(g.color1),
                hex(g.color2)
            )
        }
        Some(crate::RichPageFill::Pattern(p)) => format!(
            "<v:fill type=\"pattern\" color=\"#{}\" color2=\"#{}\" eo:pattern=\"{}\" rotate=\"t\" o:title=\"\"/>",
            hex(p.foreground),
            hex(p.background),
            p.pattern
        ),
        None => String::new(),
    }
}

/// The end of the `w:document` start tag and the start of the body: `<w:background>` comes between them. A page picture is
/// the VML fill of the background (`v:fill@r:id`), the relationship id given by the caller; a gradient or pattern is
/// the VML fill of the same background (`type="gradient"` / `"pattern"`).
pub(crate) fn docx_body_open(
    color: Option<u32>,
    page_image_rel: Option<&str>,
    page_image_tile: bool,
    page_fill: Option<&crate::RichPageFill>,
) -> String {
    let fill_xml = vml_fill_xml(page_image_rel, page_image_tile, page_fill);
    let base = color.or_else(|| page_fill.map(crate::RichPageFill::fallback_color));
    let background = if !fill_xml.is_empty() {
        format!(
            "<w:background w:color=\"{}\"><v:background id=\"_x0000_s1025\" o:bwmode=\"white\" o:targetscreensize=\"1024,768\">{fill_xml}</v:background></w:background>",
            hex(base.unwrap_or(0xFF_FFFF))
        )
    } else if let Some(c) = base {
        format!("<w:background w:color=\"{}\"/>", hex(c))
    } else {
        String::new()
    };
    format!(">{background}<w:body>")
}

/// `w:pgMar` and, after it, `w:pgBorders` of a section's properties.
pub(crate) fn docx_section_margins_and_border(
    margins: Option<&RichPageMargins>,
    binding: crate::RichBinding,
    border: Option<&RichPageBorder>,
) -> String {
    crate::rich_page_frame::docx_page_margins(margins, binding) + &docx_page_borders_xml(border)
}

/// `w:pgBorders` for a section's properties (after `w:pgMar`). The sides come in the schema's order.
pub(crate) fn docx_page_borders_xml(border: Option<&RichPageBorder>) -> String {
    let Some(border) = border.filter(|b| !b.borders.is_empty()) else {
        return String::new();
    };
    let from = if border.from_text { "text" } else { "page" };
    let mut xml = format!("<w:pgBorders w:offsetFrom=\"{from}\">");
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

/// The page look of a DOCX as it is read: the color (`w:background`) and each section's
/// `w:pgBorders` (bounded by `MAX_SECTION_BREAKS + 1`; PD-474).
#[derive(Default)]
pub(crate) struct DocxPageBorderReader {
    color: Option<u32>,
    /// A `w:background` with no usable color (a theme color): not carried.
    color_lost: bool,
    /// A `v:background` fill was seen, and the relationship id of a `v:fill` picture when it names one.
    fill_seen: bool,
    fill_rel: Option<String>,
    /// The `v:fill` type (`gradient`, `pattern`, `tile`, `frame`, ...) and its colors, angle and pattern tile.
    fill_type: Option<String>,
    fill_color: Option<u32>,
    fill_color2: Option<u32>,
    fill_angle: Option<i32>,
    fill_pattern: Option<u8>,
    in_v_background: bool,
    open: Option<RichPageBorder>,
    section: Option<RichPageBorder>,
    section_borders: Vec<Option<RichPageBorder>>,
    sections_overflowed: bool,
}

impl DocxPageBorderReader {
    /// An element that starts: `w:background`, its `v:background` fill, `w:pgBorders` of a section's properties and the sides
    /// of an open `w:pgBorders` (`parse_side` reads the line of a side's attributes).
    pub(crate) fn on_start(
        &mut self,
        name: &str,
        attrs: &Attrs<'_>,
        in_sect_pr: bool,
        parse_side: fn(&Attrs<'_>) -> Option<RichBorderLine>,
    ) {
        match name {
            "w:background" => self.set_color(attrs),
            "v:background" => {
                self.fill_seen = true;
                self.in_v_background = true;
            }
            "v:fill" if self.in_v_background => {
                if let Some(id) = attr(attrs, "r:id").or_else(|| attr(attrs, "o:relid")) {
                    self.fill_rel = Some(id.into_owned());
                }
                self.fill_type = attr(attrs, "type").map(Cow::into_owned);
                let color = |key: &str| {
                    attr(attrs, key).and_then(|raw| parse_rgb(raw.trim_start_matches('#')))
                };
                self.fill_color = color("color");
                self.fill_color2 = color("color2");
                self.fill_angle =
                    attr(attrs, "angle").and_then(|raw| raw.trim().parse::<i32>().ok());
                self.fill_pattern = attr(attrs, "eo:pattern")
                    .and_then(|raw| raw.trim().parse::<u8>().ok())
                    .filter(|n| (1..=crate::MAX_PAGE_PATTERN).contains(n));
            }
            "w:pgBorders" if in_sect_pr => self.begin(attrs),
            "w:top" | "w:left" | "w:bottom" | "w:right" => self.side(name, attrs, parse_side),
            _ => {}
        }
    }

    /// An element that ends: `w:pgBorders` closes the border of the section, `w:sectPr` the section.
    pub(crate) fn on_end(&mut self, name: &str) {
        match name {
            "v:background" => self.in_v_background = false,
            "w:pgBorders" => self.section = self.open.take().and_then(RichPageBorder::checked),
            "w:sectPr" => self.end_section(),
            _ => {}
        }
    }

    /// Records the closed section's page border (up to `MAX_SECTION_BREAKS + 1` sections).
    fn end_section(&mut self) {
        let section = self.section.take();
        if self.section_borders.len() <= crate::rich_word_features::MAX_SECTION_BREAKS {
            self.section_borders.push(section);
        } else {
            self.sections_overflowed = true;
        }
    }

    /// Returns per-section borders collected across all `w:sectPr` elements.
    pub(crate) fn take_section_borders(&mut self) -> Vec<Option<RichPageBorder>> {
        std::mem::take(&mut self.section_borders)
    }

    /// The page color, page picture and section-0 border at the end of the file, and what was left out. A color or picture
    /// shows only when the settings ask for the background (`w:displayBackgroundShape`), as the reference app does; a file
    /// without it has a hidden background.
    pub(crate) fn finish_look(
        &mut self,
        frame: &mut crate::RichPageFrame,
        display_background: bool,
        media: &crate::rich_read_images::DocxMedia<'_>,
    ) -> Vec<String> {
        let mut notes = Vec::new();
        if self.color_lost {
            notes.push(
                "페이지 배경의 테마 색·그림 채우기 중 테마 색은 가져오지 않았습니다.".to_string(),
            );
        }
        if display_background {
            if let Some(rel) = self.fill_rel.as_deref() {
                match media.page_picture(rel) {
                    Some(Ok(image)) => {
                        frame.page_image = Some(image);
                        frame.page_image_tile = self.fill_type.as_deref() == Some("tile");
                    }
                    _ => notes.push("페이지 배경 그림을 가져오지 않았습니다.".to_string()),
                }
            } else if matches!(
                self.fill_type.as_deref(),
                Some("gradient" | "gradientRadial")
            ) {
                let style = if self.fill_type.as_deref() == Some("gradientRadial") {
                    crate::RichPageGradientStyle::FromCenter
                } else {
                    match self.fill_angle.unwrap_or(90) {
                        0 => crate::RichPageGradientStyle::Horizontal,
                        45 => crate::RichPageGradientStyle::DiagonalDown,
                        90 => crate::RichPageGradientStyle::Vertical,
                        135 => crate::RichPageGradientStyle::DiagonalUp,
                        _ => crate::RichPageGradientStyle::Vertical,
                    }
                };
                match (self.fill_color, self.fill_color2) {
                    (Some(color1), Some(color2)) => {
                        frame.page_fill = crate::RichPageFill::Gradient(crate::RichPageGradient {
                            color1,
                            color2,
                            style,
                        })
                        .checked();
                    }
                    _ => notes.push("페이지 배경 그라데이션을 가져오지 않았습니다.".to_string()),
                }
            } else if self.fill_type.as_deref() == Some("pattern") {
                match (self.fill_pattern, self.fill_color, self.fill_color2) {
                    (Some(pattern), Some(foreground), Some(background)) => {
                        frame.page_fill = crate::RichPageFill::Pattern(crate::RichPagePattern {
                            pattern,
                            foreground,
                            background,
                        })
                        .checked();
                    }
                    _ => notes.push("페이지 배경 무늬를 가져오지 않았습니다.".to_string()),
                }
            } else if self.fill_seen {
                notes.push(
                    "페이지 배경의 테마 색·그림 채우기 중 그림이 아닌 채우기는 가져오지 않았습니다."
                        .to_string(),
                );
            }
        }
        if self.sections_overflowed {
            notes.push(
                "구역 수가 한도를 넘어 일부 구역의 페이지 테두리는 가져오지 않았습니다."
                    .to_string(),
            );
        }
        frame.page_color = self.color.filter(|_| display_background);
        frame.page_border = self.section_borders.first().cloned().flatten();
        notes
    }

    /// `w:pgBorders` starts. The reference defaults to the text when `w:offsetFrom` is absent.
    fn begin(&mut self, attrs: &Attrs<'_>) {
        self.open = Some(RichPageBorder {
            borders: RichParaBorders::default(),
            from_text: attr(attrs, "w:offsetFrom").as_deref() != Some("page"),
            effect: RichPageBorderEffect::None,
        });
    }

    /// `w:background`: a color that is not six hex digits (`auto` included) is no color.
    fn set_color(&mut self, attrs: &Attrs<'_>) {
        self.color = attr(attrs, "w:color").as_deref().and_then(parse_rgb);
        self.color_lost |= self.color.is_none();
    }

    /// One side of the open border (a side element outside `w:pgBorders` is not ours). A side that is not a line (`nil`,
    /// `none`) or is out of bounds is no side. `parse` reads the line of the side's attributes.
    fn side(
        &mut self,
        name: &str,
        attrs: &Attrs<'_>,
        parse: fn(&Attrs<'_>) -> Option<RichBorderLine>,
    ) {
        let Some(open) = self.open.as_mut() else {
            return;
        };
        let line = parse(attrs).and_then(RichBorderLine::checked);
        let on = |key: &str| matches!(attr(attrs, key).as_deref(), Some("1" | "true" | "on"));
        if line.is_some() {
            if on("w:shadow") {
                open.effect = RichPageBorderEffect::Shadow;
            } else if on("w:frame") && open.effect == RichPageBorderEffect::None {
                open.effect = RichPageBorderEffect::ThreeD;
            }
        }
        match name {
            "w:top" => open.borders.top = line,
            "w:left" => open.borders.left = line,
            "w:bottom" => open.borders.bottom = line,
            _ => open.borders.right = line,
        }
    }
}

// ---------------------------------------------------------------- ODT

fn odt_line(line: &RichBorderLine) -> String {
    // The width of a line is eighths of a point: 8 is 1 pt, 12 is 1.5 pt.
    let w = f64::from(line.eighths) / 8.0;
    let style = match line.style {
        RichBorderStyle::Single => "solid",
        RichBorderStyle::Double => "double",
        RichBorderStyle::Dotted => "dotted",
        RichBorderStyle::Dashed => "dashed",
    };
    let width = format!("{w:.3}")
        .trim_end_matches('0')
        .trim_end_matches('.')
        .to_string();
    format!(
        "{width}pt {style} #{}",
        line.color.as_deref().unwrap_or("000000")
    )
}

/// The distance of the line inside the margin, in twips (a line is half a point wide at the narrowest).
fn line_twips(line: &RichBorderLine) -> u32 {
    u32::from(line.eighths) * 20 / 8
}

/// The page layout properties of the look: `(margins as the page layout holds them, attributes)`. With the border from the
/// text, the margin shrinks by the line and the padding (the padding is the line's distance from the text); from the page
/// edge, the margin is that distance and the padding fills the rest of the page margin. The text stays where the page
/// setup put it either way.
pub(crate) fn odt_page_look(
    margins: &RichPageMargins,
    color: Option<Option<u32>>,
    border: Option<&RichPageBorder>,
) -> (RichPageMargins, String) {
    let mut attrs = String::new();
    match color {
        Some(Some(c)) => {
            let _ = write!(attrs, " fo:background-color=\"#{}\"", hex(c));
        }
        Some(None) => {
            attrs.push_str(" fo:background-color=\"transparent\"");
        }
        None => {}
    }
    let Some(border) = border.filter(|b| !b.borders.is_empty()) else {
        return (*margins, attrs);
    };
    let reference = if border.from_text {
        OdtPageBorderFrom::Text
    } else {
        OdtPageBorderFrom::Page
    };
    let _ = write!(
        attrs,
        " {ODT_PAGE_BORDER_FROM_ATTR}=\"{}\"",
        reference.as_str()
    );
    let mut layout = *margins;
    for (side, name, margin, line) in [
        ("top", "top", &mut layout.top, &border.borders.top),
        ("right", "right", &mut layout.right, &border.borders.right),
        (
            "bottom",
            "bottom",
            &mut layout.bottom,
            &border.borders.bottom,
        ),
        ("left", "left", &mut layout.left, &border.borders.left),
    ] {
        let Some(line) = line else { continue };
        let whole = *margin;
        let space = u32::from(line.space_pt) * 20;
        let (outer, padding) = if border.from_text {
            (whole.saturating_sub(space + line_twips(line)), space)
        } else {
            (space, whole.saturating_sub(space + line_twips(line)))
        };
        *margin = outer;
        let _ = write!(
            attrs,
            " fo:border-{side}=\"{}\" fo:padding-{name}=\"{}\"",
            odt_line(line),
            crate::rich_page_frame::odt_pt(padding)
        );
    }
    if border.effect == RichPageBorderEffect::Shadow {
        attrs.push_str(" style:shadow=\"#808080 0.07in 0.07in\"");
    }
    (layout, attrs)
}

/// The page layout's own values of one side: margin and padding in twips, and the line.
#[derive(Default, Clone, Copy)]
pub(crate) struct OdtSide {
    pub margin: Option<i32>,
    pub padding: i32,
    pub line: Option<OdtLine>,
}

#[derive(Clone, Copy, PartialEq)]
pub(crate) struct OdtLine {
    pub eighths: u8,
    pub style: RichBorderStyle,
    pub rgb: Option<u32>,
}

/// `1pt dashed #336699` as a line (a width over the bounds is clamped; `none` and `hidden` are no line).
pub(crate) fn parse_odt_line(raw: &str) -> Option<OdtLine> {
    let mut width_pt: Option<f64> = None;
    let mut style = RichBorderStyle::Single;
    let mut rgb = None;
    for tok in raw.split_whitespace() {
        match tok.to_ascii_lowercase().as_str() {
            "none" | "hidden" => return None,
            "solid" => style = RichBorderStyle::Single,
            "double" => style = RichBorderStyle::Double,
            "dotted" => style = RichBorderStyle::Dotted,
            "dashed" => style = RichBorderStyle::Dashed,
            t => {
                // The width is any ODF length (`pt`, `mm`, `cm`, `in`, `px`), by the reader's own length parser.
                if let Some(c) = t.strip_prefix('#').and_then(parse_rgb) {
                    rgb = Some(c);
                } else if let Some(emu) = crate::rich_read_odt::length_emu(t) {
                    width_pt = Some(emu / EMU_PER_POINT as f64);
                }
            }
        }
    }
    let eighths = (width_pt.unwrap_or(0.75).max(0.0) * 8.0)
        .round()
        .clamp(2.0, 96.0) as u8;
    Some(OdtLine {
        eighths,
        style,
        rgb: rgb.filter(|c| *c != 0),
    })
}

/// The page border of a layout from its four sides, and the text margins it leaves: `(border, margins)`. An explicit
/// `eo:page-border-from` written by [`odt_page_look`] decides the reference. A file without that attribute (or with a
/// value other than `page` or `text`) is read as from the text unless its padding is wider than a page border may be
/// (31 pt) and the margin fits one, the geometry-based rule from PD-446.
pub(crate) fn odt_read_page_look(
    sides: [OdtSide; 4],
    shadow: bool,
    reference: Option<OdtPageBorderFrom>,
) -> (Option<RichPageBorder>, [Option<i32>; 4]) {
    let widest = i32::from(MAX_BORDER_SPACE_PT) * 20;
    let any_line = sides.iter().any(|s| s.line.is_some());
    let from_page = any_line
        && match reference {
            Some(OdtPageBorderFrom::Page) => true,
            Some(OdtPageBorderFrom::Text) => false,
            None => sides
                .iter()
                .filter(|s| s.line.is_some())
                .all(|s| s.padding > widest && s.margin.is_some_and(|m| m <= widest)),
        };
    let mut lines = [None, None, None, None];
    let mut margins = [None; 4];
    for (i, side) in sides.iter().enumerate() {
        margins[i] = match (side.margin, side.line) {
            (Some(m), Some(l)) => Some(
                m.saturating_add(i32::from(l.eighths) * 20 / 8)
                    .saturating_add(side.padding),
            ),
            (m, _) => m,
        };
        lines[i] = side.line.map(|l| {
            let distance = if from_page {
                side.margin.unwrap_or(0)
            } else {
                side.padding
            };
            RichBorderLine {
                style: l.style,
                eighths: l.eighths,
                color: l.rgb.map(hex),
                space_pt: (distance.max(0) / 20).min(i32::from(MAX_BORDER_SPACE_PT)) as u8,
            }
        });
    }
    let [top, right, bottom, left] = lines;
    let border = RichPageBorder {
        borders: RichParaBorders {
            top,
            right,
            bottom,
            left,
        },
        from_text: !from_page,
        effect: if shadow {
            RichPageBorderEffect::Shadow
        } else {
            RichPageBorderEffect::None
        },
    }
    .checked();
    (border, margins)
}
