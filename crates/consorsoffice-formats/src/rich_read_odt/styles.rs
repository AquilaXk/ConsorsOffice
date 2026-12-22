//! ODT style table parsing (`style:style`, `style:paragraph-properties`, `style:text-properties`)
//! and CSS/ODF length/line-spacing conversions.

use std::borrow::Cow;
use std::collections::HashMap;

use super::frame::{parse_odt_list_level_bullet, parse_odt_list_level_number, OdtListStyle};
use super::table::OdtTableStylesMap;
use crate::letter_spacing;
use crate::rich_char_adv::odt_plain_position;
use crate::rich_document::{normalize_hex_color, MAX_PARA_SPACING_TWIPS};
use crate::rich_xml::CharFmt;
use crate::xml_stream::{attr, Attrs, XmlEvent, XmlReader};
use crate::{
    CharAdvanced, ConsorsOfficeError, RichAlignment, RichColumns, RichLineSpacing, RichListKind,
    RichScript,
};

const EMU_PER_INCH: f64 = 914_400.0;
const EMU_PER_CM: f64 = 360_000.0;
const EMU_PER_MM: f64 = 36_000.0;
pub(super) const EMU_PER_POINT: f64 = 12_700.0;
const EMU_PER_PIXEL: f64 = 9_525.0;
/// EMU per twip (1/20 point).
const EMU_PER_TWIP: f64 = 635.0;
const MAX_LENGTH_EMU: f64 = 182_880_000.0;
const MAX_LINE_PERCENT: f64 = 1_000.0;

/// Left margin the ODT writer gives list paragraphs; the reader treats it as the list marker.
const LIST_MARGIN: &str = "0.5in";

pub(super) const MAX_STYLE_INHERIT_DEPTH: usize = 16;

#[derive(Default, Clone)]
pub(super) struct StyleProps {
    pub(super) parent: Option<String>,
    pub(super) align: Option<RichAlignment>,
    pub(super) fmt: CharFmt,
    pub(super) list_margin: bool,
    pub(super) list_kind: Option<RichListKind>,
    pub(super) left_twips: Option<u32>,
    pub(super) right_twips: Option<u32>,
    pub(super) first_line_twips: Option<i32>,
    pub(super) line_spacing: Option<RichLineSpacing>,
    pub(super) space_before_twips: Option<u32>,
    pub(super) space_after_twips: Option<u32>,
    pub(super) page_break_before: bool,
    pub(super) keep_next: bool,
    pub(super) keep_lines: bool,
    pub(super) widow_control: bool,
    /// Columns of a section style (`style:section-properties`); a count of 1 stands for one column.
    pub(super) columns: Option<RichColumns>,
    /// Master page switch (`style:master-page-name`; PD-474).
    pub(super) master_page_name: Option<String>,
}

/// A CSS/ODF length (`36pt`, `0.5in`, `1.27cm`, `12.7mm`, `48px`) in EMU.
pub(crate) fn length_emu(value: &str) -> Option<f64> {
    let v = value.trim();
    let (number, unit) = v.split_at(v.find(|c: char| c.is_ascii_alphabetic())?);
    let n: f64 = number.trim().parse().ok()?;
    let per_unit = match unit {
        "in" => EMU_PER_INCH,
        "cm" => EMU_PER_CM,
        "mm" => EMU_PER_MM,
        "pt" => EMU_PER_POINT,
        "px" => EMU_PER_PIXEL,
        _ => return None,
    };
    let emu = n * per_unit;
    (emu.is_finite() && emu.abs() <= MAX_LENGTH_EMU).then_some(emu)
}

pub(super) fn length_twips(value: &str) -> Option<i32> {
    length_emu(value).map(|e| (e / EMU_PER_TWIP).round() as i32)
}

/// `fo:line-height` as a percentage of single spacing (`100%`, `200%`), or an absolute length
/// scaled against a `12pt` (`240` twip) single line.
pub(super) fn line_height_percent(value: &str) -> Option<u16> {
    let trimmed = value.trim();
    if let Some(raw) = trimmed.strip_suffix('%') {
        let n: f64 = raw.trim().parse().ok()?;
        let percent = n.round();
        return (n.is_finite() && (1.0..=MAX_LINE_PERCENT).contains(&percent))
            .then_some(percent as u16);
    }
    let twips = length_twips(trimmed).filter(|t| *t > 0)?;
    Some(((i64::from(twips) * 100 + 120) / 240).clamp(50, 1000) as u16)
}

/// Line spacing of `style:paragraph-properties`: `fo:line-height` as a percentage (a multiple) or a
/// length (exact), `style:line-height-at-least`, or `style:line-spacing` (space between lines).
fn line_spacing_of(attrs: &Attrs<'_>) -> Option<RichLineSpacing> {
    let length = |key: &str| attr(attrs, key).and_then(|v| length_twips(&v));
    if let Some(height) = attr(attrs, "fo:line-height") {
        let height = height.trim();
        if let Some(raw) = height.strip_suffix('%') {
            let percent = raw.trim().parse::<f64>().ok().filter(|n| n.is_finite())?;
            return RichLineSpacing::multiple(percent.round() as i64);
        }
        if let Some(twips) = length_twips(height) {
            return RichLineSpacing::from_twips(RichLineSpacing::Exact, i64::from(twips));
        }
    }
    if let Some(twips) = length("style:line-height-at-least") {
        return RichLineSpacing::from_twips(RichLineSpacing::AtLeast, i64::from(twips));
    }
    length("style:line-spacing").and_then(|t| RichLineSpacing::between(i64::from(t)))
}

fn off(value: Option<&str>) -> bool {
    value.is_none_or(|v| v == "none")
}

/// `14pt`/`9.5pt` to half-points; other units are ignored.
/// `style:text-position` such as `super 58%`, `sub 58%` or `33% 58%` (positive raise = super).
fn script_of(position: Option<&str>) -> RichScript {
    if position.and_then(odt_plain_position).is_some() {
        return RichScript::Normal;
    }
    let first = position
        .and_then(|p| p.split_whitespace().next())
        .unwrap_or("");
    match first {
        "super" => RichScript::Superscript,
        "sub" => RichScript::Subscript,
        other => match other.strip_suffix('%').and_then(|n| n.parse::<i32>().ok()) {
            Some(n) if n > 0 => RichScript::Superscript,
            Some(n) if n < 0 => RichScript::Subscript,
            _ => RichScript::Normal,
        },
    }
}

pub(super) fn parse_points(value: &str) -> Option<u16> {
    let pt: f32 = value.trim().strip_suffix("pt")?.parse().ok()?;
    let half = (pt * 2.0).round();
    (1.0..=f32::from(u16::MAX))
        .contains(&half)
        .then_some(half as u16)
}

/// Character format described by a `style:text-properties` element.
fn char_fmt_from_text_properties(attrs: &Attrs<'_>) -> CharFmt {
    let mut fmt = CharFmt {
        bold: attr(attrs, "fo:font-weight")
            .is_some_and(|w| w == "bold" || w.parse::<u32>().is_ok_and(|n| n >= 600)),
        italic: attr(attrs, "fo:font-style").is_some_and(|s| s == "italic" || s == "oblique"),
        underline: !off(attr(attrs, "style:text-underline-style").as_deref()),
        strike: !off(attr(attrs, "style:text-line-through-style").as_deref()),
        size_half_pt: ["style:font-size-asian", "fo:font-size"]
            .into_iter()
            .find_map(|k| attr(attrs, k).as_deref().and_then(parse_points)),
        font: None,
        font_east_asia: None,
        color: attr(attrs, "fo:color")
            .as_deref()
            .and_then(normalize_hex_color),
        highlight: attr(attrs, "fo:background-color")
            .as_deref()
            .and_then(normalize_hex_color),
        script: script_of(attr(attrs, "style:text-position").as_deref()),
        letter_spacing_twips: attr(attrs, "fo:letter-spacing")
            .as_deref()
            .and_then(length_twips)
            .and_then(|t| letter_spacing(i64::from(t))),
        advanced: CharAdvanced::default(),
    };
    // The Latin face is `style:font-name` (or `fo:font-family`), the East Asian one `style:font-name-asian`.
    let keys: (&[&str], &[&str]) = (
        &["style:font-name", "fo:font-family"],
        &["style:font-name-asian", "style:font-family-asian"],
    );
    fmt.set_fonts_from_attrs(attrs, keys, true);
    fmt.advanced = CharAdvanced::from_odt(attrs, fmt.size_half_pt);
    // A double line is its own effect: the single strikethrough stays off.
    fmt.strike &= !fmt.advanced.fx.double_strike;
    fmt
}

/// Alignment, list marker margin, indents and line spacing of `style:paragraph-properties`.
fn apply_paragraph_properties(p: &mut StyleProps, attrs: &Attrs<'_>) {
    let align = attr(attrs, "fo:text-align")
        .as_deref()
        .and_then(RichAlignment::parse);
    p.align = if align == Some(RichAlignment::Justify)
        && attr(attrs, "style:justify-single-word").is_some_and(|v| v.trim() == "true")
    {
        Some(RichAlignment::Distribute)
    } else {
        align
    };
    p.list_margin = attr(attrs, "fo:margin-left").as_deref() == Some(LIST_MARGIN);
    if !p.list_margin {
        p.left_twips = attr(attrs, "fo:margin-left")
            .as_deref()
            .and_then(length_twips)
            .and_then(|t| u32::try_from(t).ok())
            .filter(|t| *t > 0);
    }
    p.right_twips = attr(attrs, "fo:margin-right")
        .as_deref()
        .and_then(length_twips)
        .and_then(|t| u32::try_from(t).ok())
        .filter(|t| *t > 0);
    p.first_line_twips = attr(attrs, "fo:text-indent")
        .as_deref()
        .and_then(length_twips)
        .filter(|t| *t != 0);
    p.line_spacing = line_spacing_of(attrs);
    p.space_before_twips = attr(attrs, "fo:margin-top")
        .as_deref()
        .and_then(length_twips)
        .and_then(|t| u32::try_from(t).ok())
        .filter(|t| *t > 0)
        .map(|t| t.min(MAX_PARA_SPACING_TWIPS));
    p.space_after_twips = attr(attrs, "fo:margin-bottom")
        .as_deref()
        .and_then(length_twips)
        .and_then(|t| u32::try_from(t).ok())
        .filter(|t| *t > 0)
        .map(|t| t.min(MAX_PARA_SPACING_TWIPS));
    p.page_break_before = attr(attrs, "fo:break-before").as_deref() == Some("page");
    p.keep_next = attr(attrs, "fo:keep-with-next").as_deref() == Some("always");
    p.keep_lines = attr(attrs, "fo:keep-together").as_deref() == Some("always");
    let positive_lines = |k: &str| {
        attr(attrs, k)
            .and_then(|v| v.trim().parse::<u32>().ok())
            .is_some_and(|n| n >= 2)
    };
    p.widow_control = positive_lines("fo:orphans") || positive_lines("fo:widows");
}

/// The columns a `style:columns` element sets: count, equal widths and the gap (720 twips when unreadable).
fn section_columns(attrs: &Attrs<'_>) -> RichColumns {
    let count = attr(attrs, "fo:column-count")
        .and_then(|v| v.trim().parse::<u16>().ok())
        .map_or(1, |n| n.clamp(1, 16) as u8);
    let gap_twips = attr(attrs, "fo:column-gap")
        .as_deref()
        .and_then(length_twips)
        .map_or(720, |t| t.clamp(0, i32::from(u16::MAX)) as u16);
    RichColumns {
        count,
        equal: true,
        gap_twips,
    }
}

pub(super) fn read_styles_into(
    xml: &str,
    styles: &mut HashMap<String, StyleProps>,
    lists: &mut HashMap<String, OdtListStyle>,
    table_styles: &mut OdtTableStylesMap,
) -> Result<(), ConsorsOfficeError> {
    let mut cur: Option<(String, StyleProps)> = None;
    let mut cur_list: Option<String> = None;
    for ev in XmlReader::new(xml) {
        match ev? {
            XmlEvent::Start { name, ref attrs } => match name {
                "style:style" => {
                    let list_kind = match attr(attrs, "style:list-style-name").as_deref() {
                        Some("L_Ordered" | "Numbering" | "Ordered") => Some(RichListKind::Ordered),
                        Some("L_Bullet" | "Bullet") => Some(RichListKind::Bullet),
                        _ => None,
                    };
                    let parent = attr(attrs, "style:parent-style-name").map(Cow::into_owned);
                    let master_page_name =
                        attr(attrs, "style:master-page-name").map(Cow::into_owned);
                    let family = attr(attrs, "style:family").unwrap_or_default();
                    cur = attr(attrs, "style:name").map(|n| {
                        table_styles.start_style(n.to_string(), &family);
                        (
                            n.to_string(),
                            StyleProps {
                                parent,
                                list_kind,
                                master_page_name,
                                ..StyleProps::default()
                            },
                        )
                    });
                }
                "style:columns" => {
                    if let Some((_, p)) = cur.as_mut() {
                        p.columns = Some(section_columns(attrs));
                    }
                }
                "style:table-column-properties" => table_styles.on_col_props(attrs),
                "style:table-cell-properties" => table_styles.on_cell_props(attrs),
                "style:paragraph-properties" => {
                    if let Some((_, p)) = cur.as_mut() {
                        apply_paragraph_properties(p, attrs);
                    }
                }
                "style:text-properties" => {
                    if let Some((_, p)) = cur.as_mut() {
                        p.fmt = char_fmt_from_text_properties(attrs);
                    }
                }
                "text:list-style" => cur_list = attr(attrs, "style:name").map(Cow::into_owned),
                "text:list-level-style-number" => {
                    if let Some(n) = cur_list.as_ref() {
                        let (lvl, num) = parse_odt_list_level_number(attrs);
                        let entry = lists
                            .entry(n.clone())
                            .or_insert_with(|| OdtListStyle::new(RichListKind::Ordered));
                        entry.kind = RichListKind::Ordered;
                        entry.levels[lvl] = Some(num);
                    }
                }
                "text:list-level-style-bullet" => {
                    if let Some(n) = cur_list.as_ref() {
                        let parsed = parse_odt_list_level_bullet(attrs);
                        lists.entry(n.clone()).or_insert(parsed);
                    }
                }
                "office:body" => break,
                _ => {}
            },
            XmlEvent::End(name) => match name {
                "style:style" => {
                    table_styles.finish_style();
                    if let Some((n, p)) = cur.take() {
                        styles.insert(n, p);
                    }
                }
                "text:list-style" => cur_list = None,
                _ => {}
            },
            XmlEvent::Text(_) => {}
        }
    }
    Ok(())
}

/// Merges a span's character format into the enclosing format.
pub(super) fn merge_span_fmt(cur: CharFmt, add: CharFmt) -> CharFmt {
    let names_font = add.font.is_some() || add.font_east_asia.is_some();
    CharFmt {
        bold: cur.bold || add.bold,
        italic: cur.italic || add.italic,
        underline: cur.underline || add.underline,
        strike: cur.strike || add.strike,
        size_half_pt: add.size_half_pt.or(cur.size_half_pt),
        // A span that names a font (Latin or East Asian) replaces both of the enclosing format's.
        font: if names_font { add.font } else { cur.font },
        font_east_asia: if names_font {
            add.font_east_asia
        } else {
            cur.font_east_asia
        },
        color: add.color.or(cur.color),
        highlight: add.highlight.or(cur.highlight),
        script: if add.script == RichScript::Normal {
            cur.script
        } else {
            add.script
        },
        letter_spacing_twips: add.letter_spacing_twips.or(cur.letter_spacing_twips),
        advanced: add.advanced.or(cur.advanced),
    }
}
