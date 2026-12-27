//! The page setup of a sheet in an ODS file (PD-213).

use std::collections::HashMap;
use std::fmt::Write;

use super::numfmt::{EO_NS, NUMBER_NS};
use crate::rtf_xml_helpers::{extract_attr_from_fragment, extract_balanced_elements};
use crate::sheet_page::{
    PageMargins, PageScale, SheetPage, MAX_FIT_PAGES, MAX_MARGIN_MILS, MAX_PRINT_RANGES,
    MAX_TITLE_COLS, MAX_TITLE_ROWS, PAPER_CHOICES,
};
use crate::sheet_styling::sheet_cell_styles::NamedCellStyle;
use crate::{CellBox, SheetStyling, XmlSanitizer};

const MM_PER_INCH: f64 = 25.4;
const PAPER_TOLERANCE_MM: f64 = 0.6;
const MAX_LAYOUTS: usize = 4_096;

fn layout_of(page: &SheetPage) -> SheetPage {
    SheetPage {
        print_area: Vec::new(),
        title_rows: None,
        title_cols: None,
        row_breaks: Vec::new(),
        col_breaks: Vec::new(),
        ..page.clone()
    }
}

pub(crate) fn layouts(stylings: &[SheetStyling]) -> Vec<SheetPage> {
    let mut out: Vec<SheetPage> = Vec::new();
    for st in stylings {
        let layout = layout_of(&st.page);
        if !layout.is_default() && !out.contains(&layout) {
            out.push(layout);
        }
    }
    out
}

pub(crate) fn master_of(layouts: &[SheetPage], styling: &SheetStyling) -> u16 {
    let layout = layout_of(&styling.page);
    layouts
        .iter()
        .position(|l| *l == layout)
        .and_then(|i| i.checked_add(1))
        .and_then(|n| u16::try_from(n).ok())
        .unwrap_or(0)
}

fn mm(mils: u32) -> String {
    let text = format!("{:.2}", f64::from(mils) * MM_PER_INCH / 1000.0);
    text.trim_end_matches('0').trim_end_matches('.').to_string()
}

fn mils(text: &str) -> Option<u32> {
    let value = text.trim();
    let (number, unit) = value.split_at(
        value
            .find(|c: char| c.is_ascii_alphabetic())
            .unwrap_or(value.len()),
    );
    let n = number
        .trim()
        .parse::<f64>()
        .ok()
        .filter(|n| n.is_finite() && *n >= 0.0)?;
    let inches = match unit.trim() {
        "mm" => n / MM_PER_INCH,
        "cm" => n * 10.0 / MM_PER_INCH,
        "in" => n,
        "pt" => n / 72.0,
        _ => return None,
    };
    let m = (inches * 1000.0).round();
    (m <= f64::from(MAX_MARGIN_MILS)).then_some(m as u32)
}

pub(crate) fn styles_xml(
    layouts: &[SheetPage],
    links: bool,
    default_font: Option<&crate::DefaultFont>,
    default_row_height: Option<crate::RowHeight>,
    named_styles: &[NamedCellStyle],
) -> String {
    let mut automatic = String::new();
    let mut masters = String::new();
    for (i, page) in layouts.iter().enumerate() {
        let n = i + 1;
        let (w, h) = page.paper_mm();
        let (w, h) = if page.landscape { (h, w) } else { (w, h) };
        let m = page.margins.unwrap_or(PageMargins::NORMAL);
        let mut props = format!(
            "fo:page-width=\"{w}mm\" fo:page-height=\"{h}mm\" style:print-orientation=\"{}\" fo:margin-top=\"{}mm\" fo:margin-bottom=\"{}mm\" fo:margin-left=\"{}mm\" fo:margin-right=\"{}mm\" eo:header-distance=\"{}mm\" eo:footer-distance=\"{}mm\"",
            if page.landscape { "landscape" } else { "portrait" },
            mm(m.top),
            mm(m.bottom),
            mm(m.left),
            mm(m.right),
            mm(m.header),
            mm(m.footer)
        );
        let centering = match (page.center_horizontal, page.center_vertical) {
            (true, true) => "both",
            (true, false) => "horizontal",
            (false, true) => "vertical",
            (false, false) => "none",
        };
        let _ = write!(props, " style:table-centering=\"{centering}\"");
        let mut print = Vec::new();
        if page.headings {
            print.push("headers");
        }
        if page.grid_lines {
            print.push("grid");
        }
        if !print.is_empty() {
            let _ = write!(props, " style:print=\"{}\"", print.join(" "));
        }
        match page.scale {
            PageScale::Percent(p) => {
                let _ = write!(props, " style:scale-to=\"{p}%\"");
            }
            PageScale::Fit { width, height } => {
                let _ = write!(
                    props,
                    " style:scale-to-X=\"{width}\" style:scale-to-Y=\"{height}\""
                );
            }
        }
        let _ = write!(
            automatic,
            "<style:page-layout style:name=\"Mpm{n}\"><style:page-layout-properties {props}/></style:page-layout>"
        );
        let _ = write!(
            masters,
            "<style:master-page style:name=\"Mp{n}\" style:page-layout-name=\"Mpm{n}\"></style:master-page>"
        );
    }
    let default_style = super::default_style::default_style_xml(default_font);
    let default_row_style = default_row_height
        .map(super::default_style::default_row_style_xml)
        .unwrap_or_default();
    let link_styles = if links {
        super::links::LINK_STYLES_XML
    } else {
        ""
    };
    let named_cell_styles = super::cell_styles::named_cell_styles_xml(named_styles);
    format!(
        concat!(
            "<?xml version=\"1.0\" encoding=\"UTF-8\"?><office:document-styles ",
            "xmlns:office=\"urn:oasis:names:tc:opendocument:xmlns:office:1.0\" ",
            "xmlns:style=\"urn:oasis:names:tc:opendocument:xmlns:style:1.0\" ",
            "xmlns:fo=\"urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0\" ",
            "xmlns:table=\"urn:oasis:names:tc:opendocument:xmlns:table:1.0\" ",
            "xmlns:number=\"{}\" ",
            "xmlns:eo=\"{}\" office:version=\"1.2\">",
            "<office:styles>{}{}{}{}</office:styles>",
            "<office:automatic-styles>{}</office:automatic-styles>",
            "<office:master-styles>{}</office:master-styles>",
            "</office:document-styles>"
        ),
        NUMBER_NS,
        EO_NS,
        default_style,
        default_row_style,
        link_styles,
        named_cell_styles,
        automatic,
        masters
    )
}

pub(crate) fn range_sheet(name: &str) -> String {
    if !crate::sheet_styling::sheet_chart::sheet_name_needs_quotes(name) {
        name.to_string()
    } else {
        format!("'{}'", name.replace('\'', "''"))
    }
}

pub(crate) fn print_ranges_attr(sheet_name: &str, page: &SheetPage) -> String {
    if page.print_area.is_empty() {
        return String::new();
    }
    let sheet = range_sheet(sheet_name);
    let corner = |r: u32, c: u32| {
        let mut buf = [0u8; 4];
        format!(
            "{sheet}.{}{}",
            crate::rtf_xml_helpers::write_col_letters(&mut buf, c as usize),
            r + 1
        )
    };
    let ranges: Vec<String> = page
        .print_area
        .iter()
        .map(|b| format!("{}:{}", corner(b.row0, b.col0), corner(b.row1, b.col1)))
        .collect();
    format!(
        " table:print-ranges=\"{}\"",
        XmlSanitizer::escape(&ranges.join(" "))
    )
}

fn range_tail(text: &str) -> &str {
    let mut quoted = false;
    let mut at = None;
    for (i, c) in text.char_indices() {
        match c {
            '\'' => quoted = !quoted,
            '.' if !quoted => at = Some(i),
            _ => {}
        }
    }
    at.map_or(text, |i| &text[i + 1..])
}

fn parse_print_range(token: &str) -> Option<CellBox> {
    let token = token.trim();
    if token.is_empty() {
        return None;
    }
    let mut quoted = false;
    let mut colon = None;
    for (i, c) in token.char_indices() {
        match c {
            '\'' => quoted = !quoted,
            ':' if !quoted => {
                if colon.is_some() {
                    return None;
                }
                colon = Some(i);
            }
            _ => {}
        }
    }
    let (a, b) = match colon {
        Some(at) => (&token[..at], &token[at + 1..]),
        None => (token, token),
    };
    let (a, b) = (range_tail(a), range_tail(b));
    CellBox::parse(&format!("{a}:{b}"))
}

fn parse_print_ranges(text: &str) -> Vec<CellBox> {
    let mut out = Vec::new();
    let (mut start, mut quoted) = (0, false);
    for (i, c) in text.char_indices() {
        match c {
            '\'' => quoted = !quoted,
            ' ' if !quoted => {
                if let Some(r) = parse_print_range(&text[start..i]) {
                    out.push(r);
                    if out.len() > MAX_PRINT_RANGES {
                        return out;
                    }
                }
                start = i + 1;
            }
            _ => {}
        }
    }
    if let Some(r) = parse_print_range(&text[start..]) {
        out.push(r);
    }
    out
}

fn paper_code(width_mm: f64, height_mm: f64) -> Option<u16> {
    let (short, long) = (width_mm.min(height_mm), width_mm.max(height_mm));
    PAPER_CHOICES.into_iter().find(|&code| {
        let probe = SheetPage {
            paper: Some(code),
            ..SheetPage::default()
        };
        let (w, h) = probe.paper_mm();
        (w - short).abs() < PAPER_TOLERANCE_MM && (h - long).abs() < PAPER_TOLERANCE_MM
    })
}

fn layout_from(props: &str) -> SheetPage {
    let get = |name: &str| extract_attr_from_fragment(props, name).map(XmlSanitizer::unescape);
    let length_mm = |name: &str| {
        get(name)
            .and_then(|v| mils(&v))
            .map(|m| f64::from(m) * MM_PER_INCH / 1000.0)
    };
    let mut page = SheetPage {
        landscape: get("style:print-orientation").as_deref() == Some("landscape"),
        ..SheetPage::default()
    };
    if let (Some(w), Some(h)) = (length_mm("fo:page-width"), length_mm("fo:page-height")) {
        page.paper = paper_code(w, h);
    }
    let side = |name: &str| get(name).and_then(|v| mils(&v));
    if let (Some(top), Some(bottom), Some(left), Some(right)) = (
        side("fo:margin-top"),
        side("fo:margin-bottom"),
        side("fo:margin-left"),
        side("fo:margin-right"),
    ) {
        page.margins = Some(PageMargins {
            left,
            right,
            top,
            bottom,
            header: side("eo:header-distance").unwrap_or(PageMargins::NORMAL.header),
            footer: side("eo:footer-distance").unwrap_or(PageMargins::NORMAL.footer),
        })
        .filter(|m| *m != PageMargins::NORMAL);
    }
    match get("style:table-centering").as_deref() {
        Some("both") => (page.center_horizontal, page.center_vertical) = (true, true),
        Some("horizontal") => page.center_horizontal = true,
        Some("vertical") => page.center_vertical = true,
        _ => {}
    }
    for word in get("style:print").unwrap_or_default().split_whitespace() {
        match word {
            "headers" => page.headings = true,
            "grid" => page.grid_lines = true,
            _ => {}
        }
    }
    let pages = |name: &str| {
        get(name)
            .and_then(|v| v.trim().parse::<u16>().ok())
            .filter(|n| *n <= MAX_FIT_PAGES)
    };
    page.scale = match (pages("style:scale-to-X"), pages("style:scale-to-Y")) {
        (Some(width), Some(height)) => PageScale::Fit { width, height },
        _ => get("style:scale-to")
            .and_then(|v| v.trim().trim_end_matches('%').parse::<u16>().ok())
            .filter(|p| {
                (crate::sheet_page::MIN_PAGE_SCALE..=crate::sheet_page::MAX_PAGE_SCALE).contains(p)
            })
            .map_or(PageScale::Percent(100), PageScale::Percent),
    };
    page
}

fn layout_properties(inner: &str) -> Option<&str> {
    let at = inner.find("<style:page-layout-properties")?;
    let end = inner[at..].find('>')?;
    Some(&inner[at..at + end + 1])
}

fn count_lines(fragment: &str, tag: &str, repeat: &str) -> u64 {
    let mut total = 0u64;
    let mut rest = fragment;
    while let Some(at) = rest.find(tag) {
        let after = &rest[at + tag.len()..];
        let Some(end) = after.find('>') else { break };
        let head = &after[..end];
        if head.is_empty() || head.starts_with([' ', '/', '\n', '\t']) {
            let add = extract_attr_from_fragment(head, repeat)
                .and_then(|v| v.trim().parse::<u64>().ok())
                .unwrap_or(1)
                .max(1);
            total = total.saturating_add(add);
        }
        rest = &after[end..];
    }
    total
}

fn header_run(
    inner: &str,
    wrapper: &str,
    tag: &str,
    repeat: &str,
    max: u32,
    limit: u32,
) -> Option<(u32, u32)> {
    let open = format!("<{wrapper}>");
    let at = inner.find(&open)?;
    let body_start = at + open.len();
    let body_end = body_start + inner[body_start..].find(&format!("</{wrapper}>"))?;
    let before = count_lines(&inner[..at], tag, repeat);
    let within = count_lines(&inner[body_start..body_end], tag, repeat);
    if within == 0 || within > u64::from(max) || before > u64::from(u32::MAX) / 2 {
        return None;
    }
    let first = u32::try_from(before).ok()?;
    let last = before
        .checked_add(within)?
        .checked_sub(1)
        .and_then(|end| u32::try_from(end).ok())?;
    (last < limit).then_some((first, last))
}

pub(crate) fn title_end(run: Option<(u32, u32)>) -> Option<u32> {
    run.filter(|(first, _)| *first == 0)
        .and_then(|(_, last)| last.checked_add(1))
}

pub(crate) fn read_pages(
    content: &str,
    styles: Option<&str>,
    stylings: &mut [(String, SheetStyling)],
) {
    let masters: HashMap<String, String> = styles
        .map(|xml| {
            extract_balanced_elements(xml, "style:master-page")
                .into_iter()
                .filter_map(|(attrs, _)| {
                    Some((
                        extract_attr_from_fragment(attrs, "style:name")
                            .map(XmlSanitizer::unescape)?,
                        extract_attr_from_fragment(attrs, "style:page-layout-name")
                            .map(XmlSanitizer::unescape)?,
                    ))
                })
                .take(MAX_LAYOUTS)
                .collect()
        })
        .unwrap_or_default();
    let layouts: HashMap<String, SheetPage> = styles
        .map(|xml| {
            extract_balanced_elements(xml, "style:page-layout")
                .into_iter()
                .filter_map(|(attrs, inner)| {
                    let name = extract_attr_from_fragment(attrs, "style:name")
                        .map(XmlSanitizer::unescape)?;
                    Some((name, layout_from(layout_properties(inner)?)))
                })
                .take(MAX_LAYOUTS)
                .collect()
        })
        .unwrap_or_default();
    let table_master: HashMap<String, String> = extract_balanced_elements(content, "style:style")
        .into_iter()
        .filter(|(attrs, _)| extract_attr_from_fragment(attrs, "style:family") == Some("table"))
        .filter_map(|(attrs, _)| {
            Some((
                extract_attr_from_fragment(attrs, "style:name").map(XmlSanitizer::unescape)?,
                extract_attr_from_fragment(attrs, "style:master-page-name")
                    .map(XmlSanitizer::unescape)?,
            ))
        })
        .collect();
    for_each_table_styling(content, stylings, |_name, attrs, inner, styling| {
        let layout = extract_attr_from_fragment(attrs, "table:style-name")
            .and_then(|s| table_master.get(&XmlSanitizer::unescape(s)))
            .and_then(|m| masters.get(m))
            .and_then(|l| layouts.get(l));
        if let Some(layout) = layout {
            let row_breaks = std::mem::take(&mut styling.page.row_breaks);
            let col_breaks = std::mem::take(&mut styling.page.col_breaks);
            styling.page = layout.clone();
            styling.page.row_breaks = row_breaks;
            styling.page.col_breaks = col_breaks;
        }
        styling.page.title_rows = header_run(
            inner,
            "table:table-header-rows",
            "<table:table-row",
            "table:number-rows-repeated",
            MAX_TITLE_ROWS,
            crate::OdfCodec::MAX_ROWS + 1,
        );
        styling.page.title_cols = header_run(
            inner,
            "table:table-header-columns",
            "<table:table-column",
            "table:number-columns-repeated",
            MAX_TITLE_COLS,
            crate::OdfCodec::MAX_COLS + 1,
        );
        if let Some(ranges) = extract_attr_from_fragment(attrs, "table:print-ranges") {
            let boxes = parse_print_ranges(&XmlSanitizer::unescape(ranges));
            if boxes.len() <= MAX_PRINT_RANGES {
                styling.page.print_area = boxes;
            }
        }
    });
}

pub(crate) fn for_each_table_styling<'a>(
    content: &'a str,
    stylings: &mut [(String, SheetStyling)],
    mut f: impl FnMut(&str, &'a str, &'a str, &mut SheetStyling),
) {
    for (attrs, inner) in extract_balanced_elements(content, "table:table") {
        let Some(name) =
            extract_attr_from_fragment(attrs, "table:name").map(XmlSanitizer::unescape)
        else {
            continue;
        };
        let Some((_, styling)) = stylings.iter_mut().find(|(n, _)| *n == name) else {
            continue;
        };
        f(&name, attrs, inner, styling);
    }
}
