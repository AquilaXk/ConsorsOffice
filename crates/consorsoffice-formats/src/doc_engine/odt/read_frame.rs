//! The header and footer of an ODT's first master page and the page margins that place them (`styles.xml`).

use std::borrow::Cow;
use std::collections::HashMap;

use super::read::OdtWalker;
use super::read_defaults::read_odt_defaults_and_hyphenation;
use super::read_styles::{length_twips, merge_span_fmt, StyleProps, MAX_STYLE_INHERIT_DEPTH};
use super::read_table::OdtTableStylesMap;
use crate::rich_document::{
    frame_paragraph, RichColumns, RichListNumber, RichNumberEnclosure, RichNumberFormat,
    RichSectionBreak, RichSectionSetup, MAX_PAGE_FRAME_PARAGRAPHS,
};
use crate::rich_image::safe_package_path;
use crate::rich_list_writers::LIST_LEVELS;
use crate::rich_page_look::{
    odt_read_page_look, parse_odt_bool_default_true, parse_odt_line, parse_rgb,
    OdtPageBorderExtras, OdtPageBorderFrom, OdtSide, RichPageBorderArt, RichPageBorderDisplay,
    RichPageBorderEffect, MAX_ART_BORDER_PT, MIN_ART_BORDER_PT, ODT_PAGE_BORDER_ALIGN_EDGES_ATTR,
    ODT_PAGE_BORDER_ART_ATTR, ODT_PAGE_BORDER_ART_PT_ATTR, ODT_PAGE_BORDER_DISPLAY_ATTR,
    ODT_PAGE_BORDER_EFFECT_ATTR, ODT_PAGE_BORDER_FROM_ATTR, ODT_PAGE_BORDER_SURROUND_FOOTER_ATTR,
    ODT_PAGE_BORDER_SURROUND_HEADER_ATTR, ODT_PAGE_BORDER_Z_ORDER_ATTR,
};
use crate::xml_stream::{attr, Attrs, XmlEvent, XmlReader};
use crate::{
    ConsorsOfficeError, RichBinding, RichBindingKind, RichBlock, RichDocument, RichImage,
    RichListKind, RichPageFrame, RichPageMargins, RichPaper, RichParagraph, XmlSanitizer,
    MAX_PAGE_MARGIN_TWIPS,
};

pub(super) fn resolve_style_parents(styles: &mut HashMap<String, StyleProps>) {
    let snapshot = styles.clone();
    for (name, props) in styles.iter_mut() {
        let mut cur_parent = props.parent.as_deref();
        for _ in 0..MAX_STYLE_INHERIT_DEPTH {
            let Some(p_name) = cur_parent else {
                break;
            };
            if p_name == name {
                break;
            }
            let Some(p) = snapshot.get(p_name) else {
                break;
            };
            if props.align.is_none() {
                props.align = p.align;
            }
            if !props.list_margin {
                props.list_margin = p.list_margin;
            }
            if props.list_kind.is_none() {
                props.list_kind = p.list_kind;
            }
            if props.left_twips.is_none() {
                props.left_twips = p.left_twips;
            }
            if props.right_twips.is_none() {
                props.right_twips = p.right_twips;
            }
            if props.first_line_twips.is_none() {
                props.first_line_twips = p.first_line_twips;
            }
            if props.line_spacing.is_none() {
                props.line_spacing = p.line_spacing;
            }
            if props.space_before_twips.is_none() {
                props.space_before_twips = p.space_before_twips;
            }
            if props.space_after_twips.is_none() {
                props.space_after_twips = p.space_after_twips;
            }
            props.page_break_before |= p.page_break_before;
            props.keep_next |= p.keep_next;
            props.keep_lines |= p.keep_lines;
            props.widow_control |= p.widow_control;
            props.fmt = merge_span_fmt(p.fmt.clone(), props.fmt.clone());
            cur_parent = p.parent.as_deref();
        }
    }
}

#[derive(Clone, Copy)]
pub(super) struct OdtListStyle {
    pub kind: RichListKind,
    pub checked: bool,
    pub levels: [Option<RichListNumber>; LIST_LEVELS],
}

impl OdtListStyle {
    pub const fn new(kind: RichListKind) -> Self {
        Self {
            kind,
            checked: false,
            levels: [None; LIST_LEVELS],
        }
    }

    pub const fn task(checked: bool) -> Self {
        Self {
            kind: RichListKind::Task,
            checked,
            levels: [None; LIST_LEVELS],
        }
    }
}

pub(super) fn parse_odt_list_level_bullet(attrs: &Attrs<'_>) -> OdtListStyle {
    match attr(attrs, "text:bullet-char")
        .and_then(|s| s.chars().next())
        .unwrap_or('\u{2022}')
    {
        '\u{2610}' => OdtListStyle::task(false),
        '\u{2611}' | '\u{2612}' => OdtListStyle::task(true),
        _ => OdtListStyle::new(RichListKind::Bullet),
    }
}

pub(super) fn parse_odt_list_level_number(attrs: &Attrs<'_>) -> (usize, RichListNumber) {
    let level = attr(attrs, "text:level")
        .and_then(|v| v.trim().parse::<usize>().ok())
        .map_or(0, |n| n.saturating_sub(1).min(LIST_LEVELS - 1));
    let format = match attr(attrs, "style:num-format")
        .as_deref()
        .unwrap_or("1")
        .trim()
    {
        "a" => RichNumberFormat::LowerLatin,
        "A" => RichNumberFormat::UpperLatin,
        "i" => RichNumberFormat::LowerRoman,
        "I" => RichNumberFormat::UpperRoman,
        s if s.starts_with('가') => RichNumberFormat::HangulSyllable,
        _ => RichNumberFormat::Decimal,
    };
    let prefix = attr(attrs, "style:num-prefix").unwrap_or_default();
    let suffix = attr(attrs, "style:num-suffix").unwrap_or(Cow::Borrowed("."));
    let enclosure = match (prefix.trim(), suffix.trim()) {
        ("(", ")") => RichNumberEnclosure::Parentheses,
        ("", ")") => RichNumberEnclosure::RightParenthesis,
        _ => RichNumberEnclosure::Dot,
    };
    (level, RichListNumber { format, enclosure })
}

/// Margins, columns and header/footer heights of one `style:page-layout`, in twips.
#[derive(Default, Clone)]
struct OdtLayout {
    margin_top: Option<i32>,
    margin_bottom: Option<i32>,
    margin_left: Option<i32>,
    margin_right: Option<i32>,
    page_width: Option<i32>,
    page_height: Option<i32>,
    mirrored: bool,
    header_height: i32,
    footer_height: i32,
    columns: Option<RichColumns>,
    page_color: Option<Option<u32>>,
    page_image_name: Option<String>,
    /// PD-1049: the picture repeats across the page (`style:repeat="repeat"`).
    page_image_tile: bool,
    /// PD-1049: the fill effect of the page: `"gradient"` or `"hatch"`, and its declared name.
    page_fill: Option<(String, String)>,
    border_sides: [OdtSide; 4],
    border_from: Option<OdtPageBorderFrom>,
    border_effect: Option<RichPageBorderEffect>,
    border_art: Option<RichPageBorderArt>,
    border_art_pt: Option<u8>,
    border_surround_header: bool,
    border_surround_footer: bool,
    border_display: RichPageBorderDisplay,
    border_always_in_front: bool,
    border_align_edges: bool,
    shadow: bool,
}

fn read_border_sides(attrs: &Attrs<'_>, margins: [Option<i32>; 4]) -> [OdtSide; 4] {
    let length = |key: &str| attr(attrs, key).as_deref().and_then(length_twips);
    let shorthand = attr(attrs, "fo:border").as_deref().map(parse_odt_line);
    let all_padding = length("fo:padding");
    let mut sides = [OdtSide::default(); 4];
    for (i, name) in ["top", "right", "bottom", "left"].into_iter().enumerate() {
        let own = attr(attrs, &format!("fo:border-{name}"))
            .as_deref()
            .map(parse_odt_line);
        sides[i] = OdtSide {
            margin: margins[i],
            padding: length(&format!("fo:padding-{name}"))
                .or(all_padding)
                .unwrap_or(0)
                .clamp(0, 2 * MAX_PAGE_MARGIN_TWIPS as i32),
            line: own.or(shorthand).flatten(),
        };
    }
    sides
}

/// Page layouts by style name, the `draw:fill-image` declarations by name, and the `draw:gradient` and
/// `draw:hatch` declarations by name (`(from, to, style)` and `(pattern, foreground, background)`).
type OdtLayouts = (
    HashMap<String, OdtLayout>,
    HashMap<String, String>,
    HashMap<String, (u32, u32, crate::RichPageGradientStyle)>,
    HashMap<String, (u8, u32, u32)>,
);

/// The page layouts of `styles.xml` by name, and the `draw:fill-image`, `draw:gradient` and `draw:hatch`
/// declarations by name.
fn read_odt_layouts(xml: &str) -> Result<OdtLayouts, ConsorsOfficeError> {
    let mut layouts = HashMap::new();
    let mut fill_images = HashMap::new();
    let mut gradients = HashMap::new();
    let mut hatches = HashMap::new();
    let mut open: Option<(String, OdtLayout)> = None;
    let mut part = 0u8;
    for event in XmlReader::new(xml) {
        match event? {
            XmlEvent::Start {
                name: "draw:fill-image",
                attrs,
            } => {
                if let (Some(name), Some(href)) =
                    (attr(&attrs, "draw:name"), attr(&attrs, "xlink:href"))
                {
                    fill_images.insert(name.into_owned(), href.into_owned());
                }
            }
            XmlEvent::Start {
                name: "draw:gradient",
                attrs,
            } => {
                let (Some(name), Some(from), Some(to)) = (
                    attr(&attrs, "draw:name"),
                    attr(&attrs, "draw:start-color"),
                    attr(&attrs, "draw:end-color"),
                ) else {
                    continue;
                };
                let style = attr(&attrs, "eo:style")
                    .and_then(|raw| crate::RichPageGradientStyle::from_wire_name(&raw))
                    .unwrap_or_else(|| {
                        if attr(&attrs, "draw:style").as_deref() == Some("radial") {
                            crate::RichPageGradientStyle::FromCenter
                        } else {
                            match attr(&attrs, "draw:angle")
                                .as_deref()
                                .and_then(|raw| {
                                    raw.trim().trim_end_matches("deg").parse::<i32>().ok()
                                })
                                .unwrap_or(90)
                            {
                                0 => crate::RichPageGradientStyle::Horizontal,
                                45 => crate::RichPageGradientStyle::DiagonalUp,
                                135 => crate::RichPageGradientStyle::DiagonalDown,
                                _ => crate::RichPageGradientStyle::Vertical,
                            }
                        }
                    });
                if let (Some(from), Some(to)) = (
                    parse_rgb(from.trim_start_matches('#')),
                    parse_rgb(to.trim_start_matches('#')),
                ) {
                    gradients.insert(name.into_owned(), (from, to, style));
                }
            }
            XmlEvent::Start {
                name: "draw:hatch",
                attrs,
            } => {
                if let Some(name) = attr(&attrs, "draw:name") {
                    let foreground = attr(&attrs, "draw:color")
                        .and_then(|raw| parse_rgb(raw.trim_start_matches('#')))
                        .unwrap_or(0);
                    let background = attr(&attrs, "eo:background")
                        .and_then(|raw| parse_rgb(raw.trim_start_matches('#')))
                        .unwrap_or(0xFF_FFFF);
                    let pattern = attr(&attrs, "eo:pattern")
                        .and_then(|raw| raw.trim().parse::<u8>().ok())
                        .filter(|n| (1..=crate::MAX_PAGE_PATTERN).contains(n))
                        .unwrap_or(1);
                    hatches.insert(name.into_owned(), (pattern, foreground, background));
                }
            }
            XmlEvent::Start {
                name: "style:drawing-page-properties",
                attrs,
            } => {
                if let Some((_, layout)) = open.as_mut() {
                    match attr(&attrs, "draw:fill").as_deref() {
                        Some("bitmap") => {
                            layout.page_image_name =
                                attr(&attrs, "draw:fill-image-name").map(Cow::into_owned);
                            layout.page_image_tile =
                                attr(&attrs, "style:repeat").as_deref() == Some("repeat");
                        }
                        Some("gradient") => {
                            layout.page_fill = attr(&attrs, "draw:fill-gradient-name")
                                .map(|n| ("gradient".to_string(), n.into_owned()));
                        }
                        Some("hatch") => {
                            layout.page_fill = attr(&attrs, "draw:fill-hatch-name")
                                .map(|n| ("hatch".to_string(), n.into_owned()));
                        }
                        _ => {}
                    }
                }
            }
            XmlEvent::Start {
                name: "style:page-layout",
                attrs,
            } => {
                let mirrored = attr(&attrs, "style:page-usage").as_deref() == Some("mirrored");
                open = attr(&attrs, "style:name").map(|n| {
                    (
                        n.into_owned(),
                        OdtLayout {
                            mirrored,
                            border_surround_header: true,
                            border_surround_footer: true,
                            border_always_in_front: true,
                            ..OdtLayout::default()
                        },
                    )
                });
            }
            XmlEvent::Start {
                name: "style:header-style",
                ..
            } => part = 1,
            XmlEvent::Start {
                name: "style:footer-style",
                ..
            } => part = 2,
            XmlEvent::Start {
                name: "style:page-layout-properties",
                attrs,
            } => {
                if let Some((_, layout)) = open.as_mut() {
                    let length = |key: &str| attr(&attrs, key).as_deref().and_then(length_twips);
                    layout.margin_top = length("fo:margin-top");
                    layout.margin_bottom = length("fo:margin-bottom");
                    layout.margin_left = length("fo:margin-left");
                    layout.margin_right = length("fo:margin-right");
                    layout.page_width = length("fo:page-width");
                    layout.page_height = length("fo:page-height");
                    layout.mirrored |=
                        attr(&attrs, "style:page-usage").as_deref() == Some("mirrored");
                    layout.page_color = match attr(&attrs, "fo:background-color")
                        .as_deref()
                        .map(str::trim)
                    {
                        Some(raw) if raw.eq_ignore_ascii_case("transparent") => Some(None),
                        Some(raw) => parse_rgb(raw).map(Some),
                        None => None,
                    };
                    layout.border_sides = read_border_sides(
                        &attrs,
                        [
                            layout.margin_top,
                            layout.margin_right,
                            layout.margin_bottom,
                            layout.margin_left,
                        ],
                    );
                    layout.border_from = attr(&attrs, ODT_PAGE_BORDER_FROM_ATTR)
                        .and_then(|raw| OdtPageBorderFrom::parse(&raw));
                    layout.border_effect = attr(&attrs, ODT_PAGE_BORDER_EFFECT_ATTR)
                        .and_then(|raw| RichPageBorderEffect::from_wire_name(raw.trim()));
                    layout.border_art = attr(&attrs, ODT_PAGE_BORDER_ART_ATTR)
                        .and_then(|raw| RichPageBorderArt::from_wire_name(&raw));
                    layout.border_art_pt =
                        attr(&attrs, ODT_PAGE_BORDER_ART_PT_ATTR).and_then(|raw| {
                            raw.trim().parse::<u64>().ok().map(|v| {
                                v.clamp(u64::from(MIN_ART_BORDER_PT), u64::from(MAX_ART_BORDER_PT))
                                    as u8
                            })
                        });
                    layout.border_surround_header =
                        attr(&attrs, ODT_PAGE_BORDER_SURROUND_HEADER_ATTR)
                            .is_none_or(|raw| parse_odt_bool_default_true(&raw));
                    layout.border_surround_footer =
                        attr(&attrs, ODT_PAGE_BORDER_SURROUND_FOOTER_ATTR)
                            .is_none_or(|raw| parse_odt_bool_default_true(&raw));
                    layout.border_display = attr(&attrs, ODT_PAGE_BORDER_DISPLAY_ATTR)
                        .and_then(|raw| RichPageBorderDisplay::from_wire_name(&raw))
                        .unwrap_or_default();
                    layout.border_always_in_front = attr(&attrs, ODT_PAGE_BORDER_Z_ORDER_ATTR)
                        .is_none_or(|raw| !raw.trim().eq_ignore_ascii_case("back"));
                    layout.border_align_edges = attr(&attrs, ODT_PAGE_BORDER_ALIGN_EDGES_ATTR)
                        .is_some_and(|raw| matches!(raw.trim(), "true" | "1"));
                    layout.shadow = attr(&attrs, "style:shadow").is_some_and(|s| {
                        !s.trim().eq_ignore_ascii_case("none") && !s.trim().is_empty()
                    });
                    if attr(&attrs, "draw:fill").as_deref() == Some("bitmap") {
                        layout.page_image_name =
                            attr(&attrs, "draw:fill-image-name").map(Cow::into_owned);
                    }
                }
            }
            XmlEvent::Start {
                name: "style:columns",
                attrs,
            } if part == 0 => {
                if let Some((_, layout)) = open.as_mut() {
                    let count = attr(&attrs, "fo:column-count")
                        .and_then(|v| v.trim().parse::<u16>().ok())
                        .map_or(1, |n| n.clamp(1, 16) as u8);
                    if count > 1 {
                        let gap = attr(&attrs, "fo:column-gap")
                            .as_deref()
                            .and_then(length_twips)
                            .map_or(720, |t| t.max(0).min(i32::from(u16::MAX)) as u16);
                        layout.columns = Some(RichColumns {
                            count,
                            equal: true,
                            gap_twips: gap,
                        });
                    }
                }
            }
            XmlEvent::Start {
                name: "style:header-footer-properties",
                attrs,
            } => {
                if let Some((_, layout)) = open.as_mut() {
                    let length = |key: &str| {
                        attr(&attrs, key)
                            .as_deref()
                            .and_then(length_twips)
                            .unwrap_or(0)
                            .max(0)
                    };
                    match part {
                        1 => {
                            layout.header_height =
                                length("fo:min-height") + length("fo:margin-bottom")
                        }
                        2 => {
                            layout.footer_height = length("fo:min-height") + length("fo:margin-top")
                        }
                        _ => {}
                    }
                }
            }
            XmlEvent::End("style:header-style" | "style:footer-style") => part = 0,
            XmlEvent::End("style:page-layout") => {
                if let Some((name, layout)) = open.take() {
                    layouts.insert(name, layout);
                }
            }
            _ => {}
        }
    }
    Ok((layouts, fill_images, gradients, hatches))
}

fn odt_margins(layout: &OdtLayout, has_header: bool, has_footer: bool) -> Option<RichPageMargins> {
    let twips = |v: i32| u32::try_from(v).ok();
    let top_margin = twips(layout.margin_top?)?;
    let bottom_margin = twips(layout.margin_bottom?)?;
    let margins = RichPageMargins {
        header: top_margin,
        top: top_margin.checked_add(twips(if has_header { layout.header_height } else { 0 })?)?,
        footer: bottom_margin,
        bottom: bottom_margin.checked_add(twips(if has_footer {
            layout.footer_height
        } else {
            0
        })?)?,
        left: twips(layout.margin_left?)?,
        right: twips(layout.margin_right?)?,
    };
    margins.within_bounds().then_some(margins)
}

fn odt_setup(
    layout: &OdtLayout,
    has_header: bool,
    has_footer: bool,
) -> (Option<RichPageMargins>, Option<RichPaper>) {
    let Some(margins) = odt_margins(layout, has_header, has_footer) else {
        return (None, None);
    };
    let paper = match (layout.page_width, layout.page_height) {
        (Some(w), Some(h)) => match (u32::try_from(w), u32::try_from(h)) {
            (Ok(width), Ok(height)) if width > 0 && height > 0 => Some(RichPaper { width, height }),
            _ => None,
        },
        _ => None,
    };
    match paper {
        Some(p) if !p.holds(&margins) => (None, None),
        _ => (Some(margins), paper),
    }
}

fn layout_to_section_setup(
    mut layout: OdtLayout,
    has_header: bool,
    has_footer: bool,
) -> (RichSectionSetup, Option<RichColumns>, Option<u32>) {
    let columns = layout.columns;
    let page_color = layout.page_color.flatten();
    let (border, margins) = odt_read_page_look(
        layout.border_sides,
        layout.shadow,
        OdtPageBorderExtras {
            reference: layout.border_from,
            effect: layout.border_effect,
            art: layout.border_art,
            art_size_pt: layout.border_art_pt,
            surround_header: layout.border_surround_header,
            surround_footer: layout.border_surround_footer,
            display: layout.border_display,
            always_in_front: layout.border_always_in_front,
            align_borders_and_edges: layout.border_align_edges,
        },
    );
    if border.is_some() {
        [
            layout.margin_top,
            layout.margin_right,
            layout.margin_bottom,
            layout.margin_left,
        ] = margins;
    }
    let (resolved_margins, paper) = odt_setup(&layout, has_header, has_footer);
    let binding = (resolved_margins.is_some() && layout.mirrored).then_some(RichBinding {
        kind: RichBindingKind::Duplex,
        gutter: 0,
    });
    (
        RichSectionSetup {
            paper,
            margins: resolved_margins,
            binding,
            page_border: Some(border),
            background_color: Some(page_color),
            ..RichSectionSetup::default()
        },
        columns,
        page_color,
    )
}

type OdtPageFrameResult = (
    RichPageFrame,
    Option<RichColumns>,
    HashMap<String, RichSectionSetup>,
);

pub(super) fn read_page_frame(
    xml: &str,
    styles: &HashMap<String, StyleProps>,
    list_styles: &HashMap<String, OdtListStyle>,
    warnings: &mut Vec<String>,
    entries: &HashMap<&str, &[u8]>,
) -> Result<OdtPageFrameResult, ConsorsOfficeError> {
    let mut frame = RichPageFrame::default();
    let empty_table_styles = OdtTableStylesMap::default();
    let mut reader = XmlReader::new(xml);
    let (mut masters, mut other_masters) = (0usize, false);
    let mut open: Option<(&'static str, bool, OdtWalker<'_>)> = None;
    let mut region: Option<(usize, crate::RichAlignment)> = None;
    let mut layout_name: Option<String> = None;
    let mut master_layouts: HashMap<String, String> = HashMap::new();
    while let Some(event) = reader.next_event()? {
        match event {
            XmlEvent::Start {
                name: "style:master-page",
                attrs,
            } => {
                masters += 1;
                let mp_name = attr(&attrs, "style:name").map(Cow::into_owned);
                let pl_name = attr(&attrs, "style:page-layout-name").map(Cow::into_owned);
                if masters == 1 {
                    layout_name = pl_name.clone();
                }
                if let (Some(mp), Some(pl)) = (mp_name, pl_name) {
                    if master_layouts.len() <= crate::rich_word_features::MAX_SECTION_BREAKS {
                        master_layouts.insert(mp, pl);
                    }
                }
            }
            XmlEvent::Start {
                name:
                    tag @ ("style:header" | "style:footer" | "style:header-left" | "style:footer-left"
                    | "style:header-first" | "style:footer-first"),
                ref attrs,
            } if open.is_none() => {
                if attr(attrs, "style:display").as_deref() == Some("false") {
                    reader.skip_subtree()?;
                    continue;
                }
                let is_first = masters == 1;
                let slot = match tag {
                    "style:header" => "header",
                    "style:footer" => "footer",
                    "style:header-left" => {
                        if is_first {
                            frame.even_odd_different = true;
                        }
                        "even_header"
                    }
                    "style:footer-left" => {
                        if is_first {
                            frame.even_odd_different = true;
                        }
                        "even_footer"
                    }
                    "style:header-first" => {
                        if is_first {
                            frame.first_page_different = true;
                        }
                        "first_header"
                    }
                    _ => {
                        if is_first {
                            frame.first_page_different = true;
                        }
                        "first_footer"
                    }
                };
                let mut walker = OdtWalker::new(styles, list_styles, &empty_table_styles);
                walker.frame_mode = true;
                region = None;
                open = Some((slot, is_first, walker));
            }
            XmlEvent::Start {
                name: rtag @ ("style:region-left" | "style:region-center" | "style:region-right"),
                ..
            } if open.is_some() => {
                if let Some((_, _, walker)) = open.as_ref() {
                    let align = match rtag {
                        "style:region-center" => crate::RichAlignment::Center,
                        "style:region-right" => crate::RichAlignment::Right,
                        _ => crate::RichAlignment::Left,
                    };
                    region = Some((walker.blocks.len(), align));
                }
            }
            XmlEvent::Start { name, ref attrs } => {
                if let Some((_, _, walker)) = open.as_mut() {
                    if walker.on_start(name, attrs)? {
                        reader.skip_subtree()?;
                    }
                }
            }
            XmlEvent::Text(text) => {
                if let Some((_, _, walker)) = open.as_mut() {
                    walker.push_inline(&text)?;
                }
            }
            XmlEvent::End("style:region-left" | "style:region-center" | "style:region-right")
                if open.is_some() =>
            {
                if let (Some((start, align)), Some((_, _, walker))) = (region.take(), open.as_mut())
                {
                    for block in &mut walker.blocks[start..] {
                        if let RichBlock::Paragraph(p) = block {
                            p.alignment.get_or_insert(align);
                        }
                    }
                }
            }
            XmlEvent::End(
                "style:header" | "style:footer" | "style:header-left" | "style:footer-left"
                | "style:header-first" | "style:footer-first",
            ) if open.is_some() => {
                region = None;
                let Some((slot, is_first, mut walker)) = open.take() else {
                    continue;
                };
                let mut paragraphs: Vec<RichParagraph> = walker
                    .blocks
                    .iter()
                    .filter_map(|b| match b {
                        RichBlock::Paragraph(p) => Some(frame_paragraph(p)),
                        _ => None,
                    })
                    .collect();
                if paragraphs.len() > MAX_PAGE_FRAME_PARAGRAPHS {
                    paragraphs.truncate(MAX_PAGE_FRAME_PARAGRAPHS);
                    if is_first {
                        warnings.push(format!(
                            "머리말·꼬리말은 문단 {MAX_PAGE_FRAME_PARAGRAPHS}개까지만 가져왔습니다."
                        ));
                    }
                }
                if !is_first {
                    let first_slot = match slot {
                        "header" => &frame.header,
                        "footer" => &frame.footer,
                        "even_header" => &frame.even_header,
                        "even_footer" => &frame.even_footer,
                        "first_header" => &frame.first_header,
                        _ => &frame.first_footer,
                    };
                    if &paragraphs != first_slot {
                        other_masters = true;
                    }
                    continue;
                }
                warnings.append(&mut walker.warnings);
                if walker
                    .blocks
                    .iter()
                    .any(|b| !matches!(b, RichBlock::Paragraph(_)))
                {
                    let note = "머리말·꼬리말의 표·그림은 가져오지 않았습니다.".to_string();
                    if !warnings.contains(&note) {
                        warnings.push(note);
                    }
                }
                match slot {
                    "header" => frame.header = paragraphs,
                    "footer" => frame.footer = paragraphs,
                    "even_header" => frame.even_header = paragraphs,
                    "even_footer" => frame.even_footer = paragraphs,
                    "first_header" => frame.first_header = paragraphs,
                    _ => frame.first_footer = paragraphs,
                }
            }
            XmlEvent::End(name) => {
                if let Some((_, _, walker)) = open.as_mut() {
                    walker.on_end(name)?;
                }
            }
        }
    }
    if other_masters {
        warnings.push("구역마다 다른 머리말·꼬리말은 첫 구역의 것만 가져왔습니다.".to_string());
    }
    let (layouts, fill_images, gradients, hatches) = read_odt_layouts(xml)?;
    let has_hdr = frame.has_any_header();
    let has_ftr = frame.has_any_footer();
    let mut columns = None;
    if let Some(layout) = layout_name.and_then(|n| layouts.get(&n).cloned()) {
        let image_name = layout.page_image_name.clone();
        let image_tile = layout.page_image_tile;
        let fill = layout.page_fill.clone();
        let (setup, cols, page_color) = layout_to_section_setup(layout, has_hdr, has_ftr);
        columns = cols;
        frame.page_color = page_color;
        frame.page_image_tile = image_tile;
        if let Some((kind, name)) = fill {
            frame.page_fill = match kind.as_str() {
                "gradient" => gradients.get(&name).and_then(|&(color1, color2, style)| {
                    crate::RichPageFill::Gradient(crate::RichPageGradient {
                        color1,
                        color2,
                        style,
                    })
                    .checked()
                }),
                "hatch" => hatches
                    .get(&name)
                    .and_then(|&(pattern, foreground, background)| {
                        crate::RichPageFill::Pattern(crate::RichPagePattern {
                            pattern,
                            foreground,
                            background,
                        })
                        .checked()
                    }),
                _ => None,
            };
        }
        frame.page_border = setup.page_border.flatten();
        frame.margins = setup.margins;
        frame.paper = setup.paper;
        if let Some(b) = setup.binding {
            frame.binding = b;
        }
        if let Some(name) = image_name.as_deref() {
            let entry = fill_images
                .get(name)
                .and_then(|href| safe_package_path(href))
                .and_then(|path| entries.get(path.as_str()).copied());
            match entry.map(|data| RichImage::new(data.to_vec(), "")) {
                Some(Ok(image)) => frame.page_image = Some(image),
                _ => warnings.push("페이지 배경 그림을 가져오지 않았습니다.".to_string()),
            }
        }
    }
    let mut master_setups = HashMap::new();
    for (mp, pl) in master_layouts {
        if let Some(layout) = layouts.get(&pl).cloned() {
            let (setup, _, _) = layout_to_section_setup(layout, has_hdr, has_ftr);
            master_setups.insert(mp, setup);
        }
    }
    Ok((frame, columns, master_setups))
}

fn apply_odt_section_master_pages(
    blocks: &mut Vec<RichBlock>,
    frame: &mut RichPageFrame,
    switches: Vec<(usize, String)>,
    master_setups: &HashMap<String, RichSectionSetup>,
) {
    let valid: Vec<(usize, RichSectionSetup)> = switches
        .into_iter()
        .filter_map(|(pos, mp)| master_setups.get(&mp).cloned().map(|s| (pos, s)))
        .collect();
    if valid.is_empty() {
        return;
    }
    let mut setups = Vec::with_capacity(valid.len() + 1);
    setups.push(RichSectionSetup {
        paper: frame.paper,
        margins: frame.margins,
        binding: (frame.binding != RichBinding::default()).then_some(frame.binding),
        page_border: Some(frame.page_border.clone()),
        background_color: Some(frame.page_color),
        ..RichSectionSetup::default()
    });
    let mut offset = 0usize;
    for (orig_pos, setup) in valid {
        if orig_pos == 0 {
            frame.paper = setup.paper;
            frame.margins = setup.margins;
            frame.binding = setup.binding.unwrap_or_default();
            frame.page_border = setup.page_border.clone().flatten();
            frame.page_color = setup.background_color.flatten();
            setups[0] = setup;
            continue;
        }
        let idx = orig_pos.saturating_add(offset).min(blocks.len());
        if let Some(RichBlock::Paragraph(p)) = blocks.get_mut(idx - 1) {
            if p.section_break.is_none() {
                p.section_break = Some(RichSectionBreak::NextPage);
            } else {
                blocks.insert(
                    idx,
                    RichBlock::Paragraph(Box::new(RichParagraph {
                        section_break: Some(RichSectionBreak::NextPage),
                        ..RichParagraph::default()
                    })),
                );
                offset += 1;
            }
        } else {
            blocks.insert(
                idx,
                RichBlock::Paragraph(Box::new(RichParagraph {
                    section_break: Some(RichSectionBreak::NextPage),
                    ..RichParagraph::default()
                })),
            );
            offset += 1;
        }
        setups.push(setup);
    }
    if setups.len() <= 1 {
        return;
    }
    let s0 = &setups[0];
    let differs = setups.iter().skip(1).any(|s| {
        s.paper != s0.paper
            || s.margins != s0.margins
            || s.binding != s0.binding
            || s.page_border != s0.page_border
            || s.background_color != s0.background_color
    });
    if differs {
        if frame.binding != RichBinding::default() {
            for sec in &mut setups {
                if sec.binding.is_none() {
                    sec.binding = Some(RichBinding::default());
                }
            }
        }
        if frame.page_color.is_none()
            && setups
                .iter()
                .all(|sec| sec.background_color.flatten().is_none())
        {
            for sec in &mut setups {
                sec.background_color = None;
            }
        }
        frame.section_setups = setups;
    }
}

pub(super) fn finalize_odt_document(
    walker: OdtWalker<'_>,
    styles_xml: Option<&str>,
    meta_xml: Option<&[u8]>,
    entries: &HashMap<&str, &[u8]>,
) -> Result<(RichDocument, Vec<String>), ConsorsOfficeError> {
    let styles = walker.styles;
    let list_styles = walker.list_styles;
    let mut title = walker.title;
    let mut warnings = walker.warnings;
    let mut blocks = walker.blocks;
    let dropped_merges = walker.dropped_merges;
    let odt_notes = walker.notes;
    let section_master_pages = walker.section_master_pages;

    let (mut page_frame, odt_cols, master_setups) = match styles_xml {
        Some(s_xml) => read_page_frame(s_xml, styles, list_styles, &mut warnings, entries)?,
        None => (RichPageFrame::default(), None, HashMap::new()),
    };
    apply_odt_section_master_pages(
        &mut blocks,
        &mut page_frame,
        section_master_pages,
        &master_setups,
    );
    let (defaults, hyphenation) = read_odt_defaults_and_hyphenation(styles_xml)?;
    page_frame.hyphenation = hyphenation;
    if let Some(cols) = odt_cols {
        for block in &mut blocks {
            if let RichBlock::Paragraph(p) = block {
                p.columns = p.columns.or(Some(cols));
            }
        }
    }
    if dropped_merges > 0 {
        warnings.push(format!(
            "표의 병합 {dropped_merges}곳은 범위를 벗어나거나 겹쳐 가져오지 않았습니다."
        ));
    }
    if title.is_empty() {
        if let Some(m_bytes) = meta_xml {
            if let Ok(m) = std::str::from_utf8(m_bytes) {
                title = crate::rtf_xml_helpers::extract_tag_bodies(m, "dc:title")
                    .into_iter()
                    .next()
                    .map(XmlSanitizer::unescape)
                    .unwrap_or_default();
            }
        }
    }
    let bibliography = entries.get("eo/bibliography.xml").and_then(|bytes| {
        let (bib, bib_warning) = crate::rich_bibliography::read_bibliography_bytes(bytes);
        if let Some(w) = bib_warning {
            warnings.push(w);
        }
        bib
    });
    Ok((
        RichDocument {
            page_frame,
            title,
            blocks,
            official_agency: None,
            notes: odt_notes.notes,
            comments: odt_notes.comments,
            track_changes: odt_notes.track_changes,
            defaults: Some(defaults),
            properties: Default::default(),
            styles: Vec::new(),
            bibliography,
            theme: None,
            protection: None,
            language: None,
            source_hwpx_package: None,
            source_docx_package: None,
        },
        warnings,
    ))
}
