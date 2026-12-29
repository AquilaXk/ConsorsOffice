//! The page color and the page border of a document (design ▸ page background, PD-446), and their DOCX and ODT forms.

use std::fmt::Write;

use crate::rich_image::EMU_PER_POINT;
use crate::rich_page_setup::RichPageMargins;
use crate::rich_word_blocks::{
    RichBorderLine, RichBorderStyle, RichParaBorders, MAX_BORDER_SPACE_PT,
};

/// Foreign attribute of `style:page-layout-properties` naming the edge an ODT page border is measured from (`page` or
/// `text`). It uses the `urn:consorsoffice:odf-extension:1` namespace declared by the ODT `styles.xml` writer, like the
/// `eo:` attributes of ODS. Readers that do not know it ignore it and still see the border; a file without it is read by
/// its geometry (PD-446 · PD-668).
pub(crate) const ODT_PAGE_BORDER_FROM_ATTR: &str = "eo:page-border-from";
/// Foreign attribute storing the page border effect (`none`, `shadow`, or `threeD`) so 3-D (`w:frame`) round-trips
/// through ODT without altering standard `fo:border-*` line properties (PD-1101).
pub(crate) const ODT_PAGE_BORDER_EFFECT_ATTR: &str = "eo:page-border-effect";
/// Foreign attributes storing an art (picture) page border's ECMA-376 `ST_Border` name and point size (`1..=31`) in
/// ODT (PD-1101).
pub(crate) const ODT_PAGE_BORDER_ART_ATTR: &str = "eo:page-border-art";
pub(crate) const ODT_PAGE_BORDER_ART_PT_ATTR: &str = "eo:page-border-art-pt";
/// Foreign attributes storing whether a text-referenced page border surrounds the header / footer in ODT (PD-1101).
pub(crate) const ODT_PAGE_BORDER_SURROUND_HEADER_ATTR: &str = "eo:page-border-surround-header";
pub(crate) const ODT_PAGE_BORDER_SURROUND_FOOTER_ATTR: &str = "eo:page-border-surround-footer";
/// Foreign attributes storing page-border display scope (`allPages`/`firstPage`/`notFirstPage`), z-order
/// (`front`/`back`), and `alignBordersAndEdges` in ODT (PD-1102).
pub(crate) const ODT_PAGE_BORDER_DISPLAY_ATTR: &str = "eo:page-border-display";
pub(crate) const ODT_PAGE_BORDER_Z_ORDER_ATTR: &str = "eo:page-border-z-order";
pub(crate) const ODT_PAGE_BORDER_ALIGN_EDGES_ATTR: &str = "eo:page-border-align-edges";

/// Minimum size of an art (picture) page border in whole points (ECMA-376 `ST_Border` art `w:sz`).
pub const MIN_ART_BORDER_PT: u8 = 1;
/// Maximum size of an art (picture) page border in whole points (ECMA-376 `ST_Border` art `w:sz`).
pub const MAX_ART_BORDER_PT: u8 = 31;
/// Default size of an art (picture) page border in whole points when none is specified.
pub const DEFAULT_ART_BORDER_PT: u8 = 12;

/// Compact vector glyph family used by the PDF renderer for each [`RichPageBorderArt`] motif (PD-1131).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub(crate) enum ArtPdfGlyph {
    Round,
    Ring,
    Star,
    Heart,
    Triangle,
    Diamond,
    Square,
    HollowSquare,
    Dash,
    Band,
    Wave,
}

macro_rules! define_page_border_art {
    ($(($variant:ident, $wire:literal, $glyph:ident)),* $(,)?) => {
        /// Repeating decorative art (picture) border styles covering all 164 standard ECMA-376 `ST_Border`
        /// art values in reference dropdown order (`1..=164`, PD-1101, PD-1131).
        #[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
        #[repr(u8)]
        pub enum RichPageBorderArt {
            $($variant,)*
        }

        impl RichPageBorderArt {
            pub const ALL: [Self; 164] = [
                $(Self::$variant,)*
            ];

            const WIRE_NAMES: [&'static str; 164] = [
                $($wire,)*
            ];

            const PDF_GLYPHS: [ArtPdfGlyph; 164] = [
                $(ArtPdfGlyph::$glyph,)*
            ];

            #[inline]
            pub const fn wire_name(self) -> &'static str {
                Self::WIRE_NAMES[self as usize]
            }

            #[inline]
            pub(crate) const fn pdf_glyph(self) -> ArtPdfGlyph {
                Self::PDF_GLYPHS[self as usize]
            }

            pub fn from_wire_name(name: &str) -> Option<Self> {
                match name.trim() {
                    $($wire => Some(Self::$variant),)*
                    _ => None,
                }
            }
        }
    };
}

define_page_border_art! {
    // 1..=41: colorful pictorial motifs (food, celebration, nature, animals, holiday flowers)
    (Apples, "apples", Round),
    (MapleMuffins, "mapleMuffins", Round),
    (CakeSlice, "cakeSlice", Triangle),
    (CandyCorn, "candyCorn", Triangle),
    (IceCreamCones, "iceCreamCones", Triangle),
    (ChampagneBottle, "champagneBottle", Dash),
    (PartyGlass, "partyGlass", Triangle),
    (ChristmasTree, "christmasTree", Triangle),
    (Trees, "trees", Triangle),
    (PalmsColor, "palmsColor", Triangle),
    (Balloons3Colors, "balloons3Colors", Round),
    (BalloonsHotAir, "balloonsHotAir", Round),
    (PartyFavor, "partyFavor", Triangle),
    (ConfettiStreamers, "confettiStreamers", Wave),
    (Hearts, "hearts", Heart),
    (HeartBalloon, "heartBalloon", Heart),
    (Stars3d, "stars3d", Star),
    (StarsShadowed, "starsShadowed", Star),
    (Stars, "stars", Star),
    (Sun, "sun", Star),
    (Earth2, "earth2", Round),
    (Earth1, "earth1", Round),
    (PeopleHats, "peopleHats", Triangle),
    (Sombrero, "sombrero", Round),
    (Pencils, "pencils", Dash),
    (Packages, "packages", Square),
    (Clocks, "clocks", Ring),
    (Firecrackers, "firecrackers", Dash),
    (Rings, "rings", Ring),
    (MapPins, "mapPins", Round),
    (Confetti, "confetti", Wave),
    (CreaturesButterfly, "creaturesButterfly", Diamond),
    (CreaturesLadyBug, "creaturesLadyBug", Round),
    (CreaturesFish, "creaturesFish", Diamond),
    (BirdsFlight, "birdsFlight", Wave),
    (ScaredCat, "scaredCat", Round),
    (Bats, "bats", Wave),
    (FlowersRoses, "flowersRoses", Star),
    (FlowersRedRose, "flowersRedRose", Star),
    (Poinsettias, "poinsettias", Star),
    (Holly, "holly", Star),
    // 42..=82: floral bands, decorative color bands, monochrome pictorials
    (FlowersTiny, "flowersTiny", Band),
    (FlowersPansy, "flowersPansy", Star),
    (FlowersModern2, "flowersModern2", Band),
    (FlowersModern1, "flowersModern1", HollowSquare),
    (WhiteFlowers, "whiteFlowers", HollowSquare),
    (Vine, "vine", Wave),
    (FlowersDaisies, "flowersDaisies", Star),
    (FlowersBlockPrint, "flowersBlockPrint", HollowSquare),
    (DecoArchColor, "decoArchColor", Band),
    (Fans, "fans", Wave),
    (Film, "film", Square),
    (Lightning1, "lightning1", Wave),
    (Compass, "compass", Star),
    (DoubleD, "doubleD", Wave),
    (ClassicalWave, "classicalWave", Wave),
    (ShadowedSquares, "shadowedSquares", HollowSquare),
    (TwistedLines1, "twistedLines1", Band),
    (Waveline, "waveline", Wave),
    (Quadrants, "quadrants", HollowSquare),
    (CheckedBarColor, "checkedBarColor", Square),
    (Swirligig, "swirligig", Wave),
    (PushPinNote1, "pushPinNote1", Band),
    (PushPinNote2, "pushPinNote2", Band),
    (Pumpkin1, "pumpkin1", Round),
    (EggsBlack, "eggsBlack", Round),
    (Cup, "cup", Heart),
    (HeartGray, "heartGray", Heart),
    (GingerbreadMan, "gingerbreadMan", Star),
    (BabyPacifier, "babyPacifier", Ring),
    (BabyRattle, "babyRattle", Ring),
    (Cabins, "cabins", Square),
    (HouseFunky, "houseFunky", Square),
    (StarsBlack, "starsBlack", Star),
    (Snowflakes, "snowflakes", Star),
    (SnowflakeFancy, "snowflakeFancy", Star),
    (Skyrocket, "skyrocket", Wave),
    (Seattle, "seattle", Round),
    (MusicNotes, "musicNotes", Dash),
    (PalmsBlack, "palmsBlack", Triangle),
    (MapleLeaf, "mapleLeaf", Star),
    (PaperClips, "paperClips", Ring),
    // 83..=123: monochrome tracks, people, geometric deco, knotwork, tribal, mosaic
    (ShorebirdTracks, "shorebirdTracks", Wave),
    (People, "people", Triangle),
    (PeopleWaving, "peopleWaving", Triangle),
    (EclipsingSquares2, "eclipsingSquares2", HollowSquare),
    (Hypnotic, "hypnotic", Ring),
    (DiamondsGray, "diamondsGray", Diamond),
    (DecoArch, "decoArch", Band),
    (DecoBlocks, "decoBlocks", HollowSquare),
    (CirclesLines, "circlesLines", Band),
    (Papyrus, "papyrus", Band),
    (Woodwork, "woodwork", Band),
    (WeavingBraid, "weavingBraid", Wave),
    (WeavingRibbon, "weavingRibbon", Wave),
    (WeavingAngles, "weavingAngles", Diamond),
    (ArchedScallops, "archedScallops", Wave),
    (Safari, "safari", Diamond),
    (CelticKnotwork, "celticKnotwork", Wave),
    (CrazyMaze, "crazyMaze", Wave),
    (EclipsingSquares1, "eclipsingSquares1", HollowSquare),
    (Birds, "birds", Band),
    (FlowersTeacup, "flowersTeacup", HollowSquare),
    (Northwest, "northwest", Square),
    (Southwest, "southwest", Triangle),
    (Tribal6, "tribal6", Diamond),
    (Tribal4, "tribal4", Triangle),
    (Tribal3, "tribal3", Triangle),
    (Tribal2, "tribal2", Triangle),
    (Tribal5, "tribal5", Diamond),
    (XIllusions, "xIllusions", Diamond),
    (ZanyTriangles, "zanyTriangles", Triangle),
    (Pyramids, "pyramids", Triangle),
    (PyramidsAbove, "pyramidsAbove", Square),
    (ConfettiGrays, "confettiGrays", Square),
    (ConfettiOutline, "confettiOutline", HollowSquare),
    (ConfettiWhite, "confettiWhite", HollowSquare),
    (Mosaic, "mosaic", Square),
    (Lightning2, "lightning2", Wave),
    (HeebieJeebies, "heebieJeebies", Wave),
    (LightBulb, "lightBulb", HollowSquare),
    (Gradient, "gradient", Triangle),
    (TriangleParty, "triangleParty", Triangle),
    // 124..=164: moons, teeth, stitching, checkers, basic geometric frames, certificates, coupons
    (TwistedLines2, "twistedLines2", Band),
    (Moons, "moons", Ring),
    (Ovals, "ovals", Ring),
    (DoubleDiamonds, "doubleDiamonds", Diamond),
    (ChainLink, "chainLink", Diamond),
    (Triangles, "triangles", Triangle),
    (Tribal1, "tribal1", Triangle),
    (MarqueeToothed, "marqueeToothed", Triangle),
    (SharksTeeth, "sharksTeeth", Triangle),
    (Sawtooth, "sawtooth", Triangle),
    (SawtoothGray, "sawtoothGray", Triangle),
    (PostageStamp, "postageStamp", Wave),
    (WeavingStrips, "weavingStrips", Wave),
    (ZigZag, "zigZag", Wave),
    (CrossStitch, "crossStitch", Diamond),
    (Gems, "gems", Diamond),
    (CirclesRectangles, "circlesRectangles", Dash),
    (CornerTriangles, "cornerTriangles", Band),
    (CreaturesInsects, "creaturesInsects", Diamond),
    (ZigZagStitch, "zigZagStitch", Wave),
    (Checkered, "checkered", Square),
    (CheckedBarBlack, "checkedBarBlack", Square),
    (Marquee, "marquee", Dash),
    (BasicWhiteDots, "basicWhiteDots", HollowSquare),
    (BasicWideMidline, "basicWideMidline", Band),
    (BasicWideOutline, "basicWideOutline", Band),
    (BasicWideInline, "basicWideInline", Band),
    (BasicThinLines, "basicThinLines", Band),
    (BasicWhiteDashes, "basicWhiteDashes", Dash),
    (BasicWhiteSquares, "basicWhiteSquares", HollowSquare),
    (BasicBlackSquares, "basicBlackSquares", Square),
    (BasicBlackDashes, "basicBlackDashes", Dash),
    (BasicBlackDots, "basicBlackDots", Round),
    (StarsTop, "starsTop", Star),
    (CertificateBanner, "certificateBanner", Band),
    (Handmade1, "handmade1", Band),
    (Handmade2, "handmade2", Band),
    (TornPaper, "tornPaper", Wave),
    (TornPaperBlack, "tornPaperBlack", Wave),
    (CouponCutoutDashes, "couponCutoutDashes", Dash),
    (CouponCutoutDots, "couponCutoutDots", Round),
}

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

/// Which pages of a section display the page border (`w:pgBorders/@w:display`, PD-1102).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default)]
pub enum RichPageBorderDisplay {
    #[default]
    AllPages,
    FirstPage,
    NotFirstPage,
}

impl RichPageBorderDisplay {
    pub const fn wire_name(self) -> &'static str {
        match self {
            Self::AllPages => "allPages",
            Self::FirstPage => "firstPage",
            Self::NotFirstPage => "notFirstPage",
        }
    }

    pub fn from_wire_name(name: &str) -> Option<Self> {
        match name.trim() {
            "allPages" => Some(Self::AllPages),
            "firstPage" => Some(Self::FirstPage),
            "notFirstPage" => Some(Self::NotFirstPage),
            _ => None,
        }
    }

    pub const fn applies_to_page(self, page_index_in_section: usize) -> bool {
        match self {
            Self::AllPages => true,
            Self::FirstPage => page_index_in_section == 0,
            Self::NotFirstPage => page_index_in_section > 0,
        }
    }
}

/// The border around every page of a document. `from_text` measures the lines' distance from the text edge (DOCX
/// `w:offsetFrom="text"`); otherwise from the page edge.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct RichPageBorder {
    pub borders: RichParaBorders,
    pub from_text: bool,
    pub effect: RichPageBorderEffect,
    /// Optional art (picture) border (ECMA-376 `ST_Border` art value). When set, `art_size_pt` gives the tile size in
    /// whole points (`1..=31`).
    pub art: Option<RichPageBorderArt>,
    pub art_size_pt: Option<u8>,
    /// Whether a text-referenced page border surrounds the header (default `true`; DOCX inverse
    /// `w:bordersDoNotSurroundHeader`).
    pub surround_header: bool,
    /// Whether a text-referenced page border surrounds the footer (default `true`; DOCX inverse
    /// `w:bordersDoNotSurroundFooter`).
    pub surround_footer: bool,
    /// Which pages in the section display this border (`w:pgBorders/@w:display`, default `AllPages`; PD-1102).
    pub display: RichPageBorderDisplay,
    /// Whether the page border renders in front of page text/graphics (`w:pgBorders/@w:zOrder`, default `true` =
    /// `"front"`, `false` = `"back"`; PD-1102).
    pub always_in_front: bool,
    /// Whether paragraph borders and table edges align with a text-referenced page border
    /// (`w:settings/w:alignBordersAndEdges`, default `false`; PD-1102).
    pub align_borders_and_edges: bool,
}

impl RichPageBorder {
    /// The border with every line and art size inside its bounds, or `None` when it has no line or a field is out of
    /// bounds.
    pub fn checked(self) -> Option<Self> {
        if self.borders.is_empty() {
            return None;
        }
        let art_size_pt = match (self.art, self.art_size_pt) {
            (Some(_), Some(sz)) if (MIN_ART_BORDER_PT..=MAX_ART_BORDER_PT).contains(&sz) => {
                Some(sz)
            }
            (Some(_), _) => return None,
            (None, _) => None,
        };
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
            art: self.art,
            art_size_pt,
            surround_header: self.surround_header,
            surround_footer: self.surround_footer,
            display: self.display,
            always_in_front: self.always_in_front,
            align_borders_and_edges: self.align_borders_and_edges,
        })
    }
}

/// Optional ODT `eo:` page-border metadata parsed from `style:page-layout-properties`.
#[derive(Debug, Clone, Copy, Default)]
pub(crate) struct OdtPageBorderExtras {
    pub reference: Option<OdtPageBorderFrom>,
    pub effect: Option<RichPageBorderEffect>,
    pub art: Option<RichPageBorderArt>,
    pub art_size_pt: Option<u8>,
    pub surround_header: bool,
    pub surround_footer: bool,
    pub display: RichPageBorderDisplay,
    pub always_in_front: bool,
    pub align_borders_and_edges: bool,
}

pub(crate) fn parse_odt_bool_default_true(raw: &str) -> bool {
    !matches!(raw.trim(), "false" | "0")
}

/// `RRGGBB` (with or without `#`) as a number; `None` for anything else, `auto` included.
pub fn parse_rgb(raw: &str) -> Option<u32> {
    crate::hex_codec::parse_rgb_trimmed_hash(raw)
}

fn hex(rgb: u32) -> String {
    crate::hex_codec::format_rgb_hex(rgb)
}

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
    let mut xml = format!("<w:pgBorders w:offsetFrom=\"{offset}\"");
    if !border.always_in_front {
        xml.push_str(" w:zOrder=\"back\"");
    }
    if border.display != RichPageBorderDisplay::AllPages {
        let _ = write!(xml, " w:display=\"{}\"", border.display.wire_name());
    }
    xml.push('>');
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
            let (val, sz) = match (border.art, border.art_size_pt) {
                (Some(art), Some(pt)) => (art.wire_name(), u32::from(pt)),
                _ => (line.style.wire_name(), u32::from(line.eighths)),
            };
            let _ = write!(
                xml,
                "<{tag} w:val=\"{val}\" w:sz=\"{sz}\" w:space=\"{}\" w:color=\"{}\"{flag}/>",
                line.space_pt,
                line.color.as_deref().unwrap_or("auto")
            );
        }
    }
    xml.push_str("</w:pgBorders>");
    xml
}

// ---------------------------------------------------------------- ODT

fn odt_line(line: &RichBorderLine, art_size_pt: Option<u8>) -> String {
    // Standard borders use eighths of a point; art borders store whole points (`1..=31`).
    let w = art_size_pt.map_or_else(|| f64::from(line.eighths) / 8.0, f64::from);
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
fn line_twips(line: &RichBorderLine, art_size_pt: Option<u8>) -> u32 {
    art_size_pt.map_or_else(|| u32::from(line.eighths) * 20 / 8, |pt| u32::from(pt) * 20)
}

/// The page layout properties of the look: `(margins as the page layout holds them, attributes)`.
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
    if border.effect != RichPageBorderEffect::None {
        let _ = write!(
            attrs,
            " {ODT_PAGE_BORDER_EFFECT_ATTR}=\"{}\"",
            border.effect.wire_name()
        );
    }
    let art_size_pt = match (border.art, border.art_size_pt) {
        (Some(art), Some(pt)) => {
            let clamped = pt.clamp(MIN_ART_BORDER_PT, MAX_ART_BORDER_PT);
            let _ = write!(
                attrs,
                " {ODT_PAGE_BORDER_ART_ATTR}=\"{}\" {ODT_PAGE_BORDER_ART_PT_ATTR}=\"{clamped}\"",
                art.wire_name()
            );
            Some(clamped)
        }
        _ => None,
    };
    if !border.surround_header {
        let _ = write!(attrs, " {ODT_PAGE_BORDER_SURROUND_HEADER_ATTR}=\"false\"");
    }
    if !border.surround_footer {
        let _ = write!(attrs, " {ODT_PAGE_BORDER_SURROUND_FOOTER_ATTR}=\"false\"");
    }
    if border.display != RichPageBorderDisplay::AllPages {
        let _ = write!(
            attrs,
            " {ODT_PAGE_BORDER_DISPLAY_ATTR}=\"{}\"",
            border.display.wire_name()
        );
    }
    if !border.always_in_front {
        let _ = write!(attrs, " {ODT_PAGE_BORDER_Z_ORDER_ATTR}=\"back\"");
    }
    if border.align_borders_and_edges {
        let _ = write!(attrs, " {ODT_PAGE_BORDER_ALIGN_EDGES_ATTR}=\"true\"");
    }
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
        let thick = line_twips(line, art_size_pt);
        let (outer, padding) = if border.from_text {
            (whole.saturating_sub(space + thick), space)
        } else {
            (space, whole.saturating_sub(space + thick))
        };
        *margin = outer;
        let _ = write!(
            attrs,
            " fo:border-{side}=\"{}\" fo:padding-{name}=\"{}\"",
            odt_line(line, art_size_pt),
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
                if let Some(c) = t.strip_prefix('#').and_then(parse_rgb) {
                    rgb = Some(c);
                } else if let Some(emu) = crate::doc_engine::odt::read::length_emu(t) {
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

/// The page border of a layout from its four sides, and the text margins it leaves: `(border, margins)`.
pub(crate) fn odt_read_page_look(
    sides: [OdtSide; 4],
    shadow: bool,
    extras: OdtPageBorderExtras,
) -> (Option<RichPageBorder>, [Option<i32>; 4]) {
    let widest = i32::from(MAX_BORDER_SPACE_PT) * 20;
    let any_line = sides.iter().any(|s| s.line.is_some());
    let from_page = any_line
        && match extras.reference {
            Some(OdtPageBorderFrom::Page) => true,
            Some(OdtPageBorderFrom::Text) => false,
            None => sides
                .iter()
                .filter(|s| s.line.is_some())
                .all(|s| s.padding > widest && s.margin.is_some_and(|m| m <= widest)),
        };
    let art = extras.art;
    let art_size_pt = art.map(|_| {
        extras
            .art_size_pt
            .unwrap_or(DEFAULT_ART_BORDER_PT)
            .clamp(MIN_ART_BORDER_PT, MAX_ART_BORDER_PT)
    });
    let mut lines = [None, None, None, None];
    let mut margins = [None; 4];
    for (i, side) in sides.iter().enumerate() {
        let thick = match (art_size_pt, side.line) {
            (Some(pt), Some(_)) => i32::from(pt) * 20,
            (None, Some(l)) => i32::from(l.eighths) * 20 / 8,
            (_, None) => 0,
        };
        margins[i] = match (side.margin, side.line) {
            (Some(m), Some(_)) => Some(m.saturating_add(thick).saturating_add(side.padding)),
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
    let effect = extras.effect.unwrap_or(if shadow {
        RichPageBorderEffect::Shadow
    } else {
        RichPageBorderEffect::None
    });
    let [top, right, bottom, left] = lines;
    let border = RichPageBorder {
        borders: RichParaBorders {
            top,
            right,
            bottom,
            left,
        },
        from_text: !from_page,
        effect,
        art,
        art_size_pt,
        surround_header: extras.surround_header,
        surround_footer: extras.surround_footer,
        display: extras.display,
        always_in_front: extras.always_in_front,
        align_borders_and_edges: extras.align_borders_and_edges,
    }
    .checked();
    (border, margins)
}
