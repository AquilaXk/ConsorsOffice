//! The page setup of a sheet in an ODS file (PD-213): the page layout and master page (`styles.xml`) that a
//! table style names with `style:master-page-name`, and the print ranges (`table:print-ranges` of the table).
//!
//! The format side follows OASIS ODF 1.2: 16.5 `style:page-layout`, 17.2 `style:page-layout-properties`
//! (`fo:page-width`, `fo:page-height`, `style:print-orientation`, `fo:margin-*`, `style:table-centering`,
//! `style:print`, `style:scale-to`, `style:scale-to-X`, `style:scale-to-Y`) and 9.1.1 `table:print-ranges`. The
//! model is `sheet_page.rs`.
//!
//! Modifications: the distances of the header and footer (which an ODF page layout holds only for a header that
//! exists) are kept as the foreign attributes `eo:header-distance` and `eo:footer-distance` of the layout. The
//! rows and columns repeated on every page (`table:table-header-rows`, `table:table-header-columns`) are read
//! wherever they are and written when they start at the first row or column.

use std::collections::{BTreeMap, HashMap};
use std::fmt::Write;

use crate::rich_image::RichImage;
use crate::rich_image_layout::{RichImageCrop, RichImageLayout};
use crate::rich_image_writers::MediaParts;
use crate::rtf_xml_helpers::{extract_attr_from_fragment, extract_balanced_elements};
use crate::sheet_page::{
    hf_text_has_picture_token, HeaderFooter, HeaderFooterPicture, HfPreset, HfSides, HfSlot,
    PageMargins, PageScale, SheetPage, MAX_FIRST_PAGE_NUMBER, MAX_FIT_PAGES, MAX_HF_SIDE_CHARS,
    MAX_MARGIN_MILS, MAX_PRINT_QUALITY_DPI, MAX_PRINT_RANGES, MAX_TITLE_COLS, MAX_TITLE_ROWS,
    PAPER_CHOICES,
};
use crate::sheet_styling::ods_numfmt::{EO_NS, NUMBER_NS};
use crate::sheet_styling::sheet_cell_styles::NamedCellStyle;
use crate::{CellBox, SheetStyling, XmlSanitizer};

const MM_PER_INCH: f64 = 25.4;
/// Two papers are the same when each side differs by less than this, in millimetres.
const PAPER_TOLERANCE_MM: f64 = 0.6;
/// Most master pages a file may name (one per distinct layout); more are not read.
const MAX_LAYOUTS: usize = 4_096;

/// The page of a sheet without the print area and the repeated lines: what a page layout holds.
fn layout_of(page: &SheetPage) -> SheetPage {
    SheetPage {
        print_area: Vec::new(),
        title_rows: None,
        title_cols: None,
        // ODS keeps no manual breaks in this model (an ODF row break is a style of the row).
        row_breaks: Vec::new(),
        col_breaks: Vec::new(),
        ..page.clone()
    }
}

/// The distinct page layouts of a workbook in first-use order; a sheet with the default layout names none.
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

/// The number (1-based) of the master page a sheet uses, 0 for none.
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

/// `styles.xml` carrying workbook default styles (`table-cell` font and optional `table-row` height)
/// inside `<office:styles>`, optional hyperlink and named cell styles, and any page layouts (`Mpm<N>`) / master pages (`Mp<N>`).
pub(crate) fn styles_xml(
    layouts: &[SheetPage],
    links: bool,
    default_font: Option<&crate::DefaultFont>,
    default_row_height: Option<crate::RowHeight>,
    named_styles: &[NamedCellStyle],
    media: &mut MediaParts,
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
        if let Some(n) = page.first_page_number {
            let _ = write!(props, " eo:first-page-number=\"{n}\"");
        }
        if let Some(dpi) = page.print_quality {
            let _ = write!(props, " eo:print-quality=\"{dpi}\"");
        }
        let _ = write!(
            automatic,
            "<style:page-layout style:name=\"Mpm{n}\"><style:page-layout-properties {props}/></style:page-layout>"
        );
        let (hf_attrs, hf_children) = header_footer_ods(page.header_footer.as_ref(), media);
        let _ = write!(
            masters,
            "<style:master-page style:name=\"Mp{n}\" style:page-layout-name=\"Mpm{n}\"{hf_attrs}>{hf_children}</style:master-page>"
        );
    }
    let default_style = crate::sheet_styling::ods_default_style::default_style_xml(default_font);
    let default_row_style = default_row_height
        .map(crate::sheet_styling::ods_default_style::default_row_style_xml)
        .unwrap_or_default();
    let link_styles = if links {
        crate::sheet_styling::ods_links::LINK_STYLES_XML
    } else {
        ""
    };
    let named_cell_styles =
        crate::sheet_styling::ods_cell_styles::named_cell_styles_xml(named_styles);
    format!(
        concat!(
            "<?xml version=\"1.0\" encoding=\"UTF-8\"?><office:document-styles ",
            "xmlns:office=\"urn:oasis:names:tc:opendocument:xmlns:office:1.0\" ",
            "xmlns:style=\"urn:oasis:names:tc:opendocument:xmlns:style:1.0\" ",
            "xmlns:fo=\"urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0\" ",
            "xmlns:table=\"urn:oasis:names:tc:opendocument:xmlns:table:1.0\" ",
            "xmlns:text=\"urn:oasis:names:tc:opendocument:xmlns:text:1.0\" ",
            "xmlns:draw=\"urn:oasis:names:tc:opendocument:xmlns:drawing:1.0\" ",
            "xmlns:xlink=\"http://www.w3.org/1999/xlink\" ",
            "xmlns:svg=\"urn:oasis:names:tc:opendocument:xmlns:svg-compatible:1.0\" ",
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

fn hf_ods_attrs(hf: &HeaderFooter) -> String {
    let mut out = String::new();
    if hf.first_page_different {
        out.push_str(" eo:first-page-different=\"true\"");
    }
    if hf.odd_even_different {
        out.push_str(" eo:odd-even-different=\"true\"");
    }
    if !hf.scale_with_doc {
        out.push_str(" eo:scale-with-doc=\"false\"");
    }
    if !hf.align_with_margins {
        out.push_str(" eo:align-with-margins=\"false\"");
    }
    for (name, preset) in [
        ("eo:header-preset", hf.header_preset),
        ("eo:footer-preset", hf.footer_preset),
        ("eo:even-header-preset", hf.even_header_preset),
        ("eo:even-footer-preset", hf.even_footer_preset),
        ("eo:first-header-preset", hf.first_header_preset),
        ("eo:first-footer-preset", hf.first_footer_preset),
    ] {
        if let Some(p) = preset {
            let _ = write!(out, " {name}=\"{}\"", p.as_str());
        }
    }
    out
}

fn hf_ods_frame(picture: &HeaderFooterPicture, href: &str) -> String {
    let (w_emu, h_emu) = picture.image.display_emu();
    let w_px = ((w_emu + 4_762) / 9_525).max(1);
    let h_px = ((h_emu + 4_762) / 9_525).max(1);
    let w_pt = w_emu as f64 / 12_700.0;
    let h_pt = h_emu as f64 / 12_700.0;
    let crop = picture.image.layout().crop;
    format!(
        "<draw:frame draw:name=\"HeaderFooterPicture\" text:anchor-type=\"as-char\" svg:width=\"{w_pt:.2}pt\" svg:height=\"{h_pt:.2}pt\" eo:width-px=\"{w_px}\" eo:height-px=\"{h_px}\" eo:crop-left=\"{}\" eo:crop-top=\"{}\" eo:crop-right=\"{}\" eo:crop-bottom=\"{}\" eo:brightness=\"{}\"><draw:image xlink:href=\"{}\" xlink:type=\"simple\" xlink:show=\"embed\" xlink:actuate=\"onLoad\"/></draw:frame>",
        crop.left,
        crop.top,
        crop.right,
        crop.bottom,
        picture.brightness,
        XmlSanitizer::escape(href)
    )
}

fn hf_ods_paragraph(
    text: &str,
    picture: Option<&HeaderFooterPicture>,
    href: Option<&str>,
) -> String {
    let mut out = String::from("<text:p>");
    let mut pending = String::new();
    let mut rest = text;
    while !rest.is_empty() {
        if let Some(after) = rest.strip_prefix("&&") {
            pending.push_str("&&");
            rest = after;
            continue;
        }
        let token = if rest.starts_with("&[그림]") {
            Some("&[그림]".len())
        } else if rest.starts_with("&G") {
            Some(2)
        } else {
            None
        };
        if let Some(len) = token {
            if let (Some(picture), Some(href)) = (picture, href) {
                out.push_str(&XmlSanitizer::escape(&pending));
                pending.clear();
                out.push_str(&hf_ods_frame(picture, href));
                rest = &rest[len..];
                continue;
            }
        }
        let ch = rest.chars().next().unwrap();
        pending.push(ch);
        rest = &rest[ch.len_utf8()..];
    }
    out.push_str(&XmlSanitizer::escape(&pending));
    out.push_str("</text:p>");
    out
}

fn header_footer_ods(hf: Option<&HeaderFooter>, media: &mut MediaParts) -> (String, String) {
    let Some(hf) = hf.filter(|hf| !hf.is_default()) else {
        return (String::new(), String::new());
    };
    let mut children = String::new();
    let mut hrefs: HashMap<HfSlot, String> = HashMap::new();
    for (tag, variant) in [
        ("header", "header"),
        ("footer", "footer"),
        ("header-left", "evenHeader"),
        ("footer-left", "evenFooter"),
        ("header-first", "firstHeader"),
        ("footer-first", "firstFooter"),
    ] {
        let Some(sides) = hf.sides(variant) else {
            continue;
        };
        if sides.is_empty() {
            continue;
        }
        let mut paragraphs = String::new();
        for side in HfSlot::SIDES {
            let Some(slot) = HfSlot::from_variant_side(variant, side) else {
                continue;
            };
            let text = match side {
                "left" => &sides.left,
                "center" => &sides.center,
                _ => &sides.right,
            };
            let picture = hf
                .pictures
                .get(&slot)
                .filter(|_| hf_text_has_picture_token(text));
            let href = picture.map(|picture| {
                hrefs
                    .entry(slot)
                    .or_insert_with(|| media.add("Pictures", &picture.image).path)
                    .clone()
            });
            paragraphs.push_str(&hf_ods_paragraph(text, picture, href.as_deref()));
        }
        let _ = write!(children, "<style:{tag}>{paragraphs}</style:{tag}>");
    }
    (hf_ods_attrs(hf), children)
}

fn ods_length_pt(text: &str) -> Option<f64> {
    let value = text.trim();
    let (number, unit) = value.split_at(
        value
            .find(|c: char| c.is_ascii_alphabetic())
            .unwrap_or(value.len()),
    );
    let n: f64 = number.trim().parse().ok()?;
    if !n.is_finite() || n <= 0.0 {
        return None;
    }
    match unit.trim() {
        "pt" => Some(n),
        "px" => Some(n * 0.75),
        "in" => Some(n * 72.0),
        "cm" => Some(n * 72.0 / 2.54),
        "mm" => Some(n * 72.0 / 25.4),
        _ => None,
    }
}

fn hf_picture_from_ods_frame(
    open_tag: &str,
    frame: &str,
    pictures: &HashMap<String, Vec<u8>>,
) -> Option<HeaderFooterPicture> {
    let attr = |name: &str| extract_attr_from_fragment(open_tag, name).map(XmlSanitizer::unescape);
    let image_at = frame.find("<draw:image")?;
    let image_tag = &frame[image_at..];
    let href = extract_attr_from_fragment(image_tag, "xlink:href").map(XmlSanitizer::unescape)?;
    let href = href.trim();
    let href = href
        .strip_prefix("./")
        .unwrap_or(href)
        .trim_start_matches('/');
    let bytes = pictures.get(href)?;
    let mut image = RichImage::new(bytes.clone(), "").ok()?;
    let px = |name: &str| {
        attr(name)
            .and_then(|v| v.trim().parse::<u32>().ok())
            .filter(|n| *n > 0)
    };
    let emu = |w: u32, h: u32| (u64::from(w) * 9_525, u64::from(h) * 9_525);
    if let (Some(w), Some(h)) = (px("eo:width-px"), px("eo:height-px")) {
        let _ = image.set_display_emu(emu(w, h).0, emu(w, h).1);
    } else if let (Some(w), Some(h)) = (
        attr("svg:width").and_then(|v| ods_length_pt(&v)),
        attr("svg:height").and_then(|v| ods_length_pt(&v)),
    ) {
        let _ = image.set_display_emu(
            (w * 12_700.0).round().max(1.0) as u64,
            (h * 12_700.0).round().max(1.0) as u64,
        );
    }
    let crop_number = |name: &str| {
        attr(name)
            .and_then(|v| v.trim().parse::<u32>().ok())
            .unwrap_or(0)
    };
    let crop = RichImageCrop {
        left: crop_number("eo:crop-left"),
        top: crop_number("eo:crop-top"),
        right: crop_number("eo:crop-right"),
        bottom: crop_number("eo:crop-bottom"),
    };
    if crop.is_valid() && !crop.is_none() {
        let _ = image.set_layout(RichImageLayout {
            crop,
            ..RichImageLayout::default()
        });
    }
    let brightness = attr("eo:brightness")
        .and_then(|v| v.trim().parse::<i16>().ok())
        .unwrap_or(0)
        .clamp(-100, 100);
    Some(HeaderFooterPicture { image, brightness })
}

fn hf_ods_paragraph_from(
    body: &str,
    pictures: &HashMap<String, Vec<u8>>,
) -> (String, Option<HeaderFooterPicture>) {
    let mut out = String::new();
    let mut picture = None;
    let mut rest = body;
    while !rest.is_empty() {
        let Some(lt) = rest.find('<') else {
            out.push_str(&XmlSanitizer::unescape(rest));
            break;
        };
        if lt > 0 {
            out.push_str(&XmlSanitizer::unescape(&rest[..lt]));
            rest = &rest[lt..];
        }
        if rest.starts_with("<draw:frame") {
            let Some(gt) = rest.find('>') else { break };
            let open_tag = &rest[..=gt];
            let Some(end) = rest.find("</draw:frame>") else {
                break;
            };
            let close_len = "</draw:frame>".len();
            let frame = &rest[..end + close_len];
            if picture.is_none() {
                picture = hf_picture_from_ods_frame(open_tag, frame, pictures);
            }
            out.push_str("&[그림]");
            rest = &rest[end + close_len..];
            continue;
        }
        let Some(gt) = rest.find('>') else { break };
        rest = &rest[gt + 1..];
    }
    (out, picture)
}

fn hf_ods_side_from(
    inner: &str,
    pictures: &HashMap<String, Vec<u8>>,
) -> (HfSides, [Option<HeaderFooterPicture>; 3]) {
    let paras = extract_balanced_elements(inner, "text:p");
    let mut slots = [String::new(), String::new(), String::new()];
    let mut side_pictures: [Option<HeaderFooterPicture>; 3] = [None, None, None];
    for (i, (_, body)) in paras.into_iter().take(3).enumerate() {
        let (text, pic) = hf_ods_paragraph_from(body, pictures);
        side_pictures[i] = pic;
        slots[i] = crate::text_limits::truncate_utf8(&text, MAX_HF_SIDE_CHARS).to_string();
    }
    let [left, center, right] = slots;
    (
        HfSides {
            left,
            center,
            right,
        },
        side_pictures,
    )
}

fn hf_ods_variant_from(
    inner: &str,
    tag: &str,
    variant: &str,
    pictures: &HashMap<String, Vec<u8>>,
    out: &mut BTreeMap<HfSlot, HeaderFooterPicture>,
) -> HfSides {
    let (sides, side_pictures) = extract_balanced_elements(inner, tag)
        .first()
        .map(|(_, body)| hf_ods_side_from(body, pictures))
        .unwrap_or_else(|| (HfSides::default(), [None, None, None]));
    for (i, picture) in side_pictures.into_iter().enumerate() {
        if let Some(picture) = picture {
            if let Some(slot) = HfSlot::from_variant_side(variant, HfSlot::SIDES[i]) {
                out.entry(slot).or_insert(picture);
            }
        }
    }
    sides
}

fn header_footer_from_ods(
    attrs: &str,
    inner: &str,
    pictures: &HashMap<String, Vec<u8>>,
) -> Option<HeaderFooter> {
    let get = |name: &str| extract_attr_from_fragment(attrs, name).map(XmlSanitizer::unescape);
    let mut pictures_map = BTreeMap::new();
    let header = hf_ods_variant_from(inner, "style:header", "header", pictures, &mut pictures_map);
    let footer = hf_ods_variant_from(inner, "style:footer", "footer", pictures, &mut pictures_map);
    let even_header = hf_ods_variant_from(
        inner,
        "style:header-left",
        "evenHeader",
        pictures,
        &mut pictures_map,
    );
    let even_footer = hf_ods_variant_from(
        inner,
        "style:footer-left",
        "evenFooter",
        pictures,
        &mut pictures_map,
    );
    let first_header = hf_ods_variant_from(
        inner,
        "style:header-first",
        "firstHeader",
        pictures,
        &mut pictures_map,
    );
    let first_footer = hf_ods_variant_from(
        inner,
        "style:footer-first",
        "firstFooter",
        pictures,
        &mut pictures_map,
    );
    let preset = |name: &str| get(name).and_then(|v| HfPreset::from_str(&v));
    let hf = HeaderFooter {
        header,
        footer,
        even_header,
        even_footer,
        first_header,
        first_footer,
        header_preset: preset("eo:header-preset"),
        footer_preset: preset("eo:footer-preset"),
        even_header_preset: preset("eo:even-header-preset"),
        even_footer_preset: preset("eo:even-footer-preset"),
        first_header_preset: preset("eo:first-header-preset"),
        first_footer_preset: preset("eo:first-footer-preset"),
        first_page_different: get("eo:first-page-different").as_deref() == Some("true"),
        odd_even_different: get("eo:odd-even-different").as_deref() == Some("true"),
        scale_with_doc: get("eo:scale-with-doc").as_deref() != Some("false"),
        align_with_margins: get("eo:align-with-margins").as_deref() != Some("false"),
        pictures: pictures_map,
    };
    (!hf.is_default()).then_some(hf)
}

/// A sheet name as a range prefix in `table:print-ranges` or ODF cell addresses: quoted whenever
/// it contains spaces/punctuation/non-ASCII or could collide with a number or cell address (`2026`, `Q1`),
/// with `'` doubled.
pub(crate) fn range_sheet(name: &str) -> String {
    if !crate::sheet_styling::sheet_chart::sheet_name_needs_quotes(name) {
        name.to_string()
    } else {
        format!("'{}'", name.replace('\'', "''"))
    }
}

/// ` table:print-ranges="…"` for a sheet with a print area, empty without one.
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

/// The part of `text` after the sheet prefix (the last `.` outside quotes), as the range text.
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

/// One range token `Sheet1.A1:Sheet1.B2` (exactly one colon outside quotes) as its box.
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

/// A page layout's properties as the layout of a sheet (the margins when all four are given, the paper when it is
/// one the page setup lists).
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
        // The usual margins are what a sheet without margins prints with.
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
    page.first_page_number = get("eo:first-page-number")
        .and_then(|v| v.trim().parse::<u32>().ok())
        .filter(|n| (1..=MAX_FIRST_PAGE_NUMBER).contains(n));
    page.print_quality = get("eo:print-quality")
        .and_then(|v| v.trim().parse::<u16>().ok())
        .filter(|q| (1..=MAX_PRINT_QUALITY_DPI).contains(q));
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

/// The opening tag of `style:page-layout-properties` inside a page layout.
fn layout_properties(inner: &str) -> Option<&str> {
    let at = inner.find("<style:page-layout-properties")?;
    let end = inner[at..].find('>')?;
    Some(&inner[at..at + end + 1])
}

/// Rows (`table:table-row`) or columns (`table:table-column`) in `fragment`, counting each element's repeat.
fn count_lines(fragment: &str, tag: &str, repeat: &str) -> u64 {
    let mut total = 0u64;
    let mut rest = fragment;
    while let Some(at) = rest.find(tag) {
        let after = &rest[at + tag.len()..];
        let Some(end) = after.find('>') else { break };
        let head = &after[..end];
        // `table:table-row-group` and `table:table-rows` are not rows.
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

/// The rows or columns a table repeats on every page (`table:table-header-rows` or `table:table-header-columns`) as a
/// zero-based inclusive run inside a sheet of `limit` lines; `None` without one, over `max` lines or past the sheet.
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

/// The wrappers that write `title` lines at the start of a table (`None` for a run that starts later).
pub(crate) fn title_end(run: Option<(u32, u32)>) -> Option<u32> {
    run.filter(|(first, _)| *first == 0)
        .and_then(|(_, last)| last.checked_add(1))
}

/// Gives each sheet its page layout (through its table style's master page) and its print ranges. `styles` is
/// `styles.xml` when the file has one; the table styles are in `content`.
pub(crate) fn read_pages(
    content: &str,
    styles: Option<&str>,
    pictures: &HashMap<String, Vec<u8>>,
    stylings: &mut [(String, SheetStyling)],
) {
    let masters: HashMap<String, (String, Option<HeaderFooter>)> = styles
        .map(|xml| {
            extract_balanced_elements(xml, "style:master-page")
                .into_iter()
                .filter_map(|(attrs, inner)| {
                    Some((
                        extract_attr_from_fragment(attrs, "style:name")
                            .map(XmlSanitizer::unescape)?,
                        (
                            extract_attr_from_fragment(attrs, "style:page-layout-name")
                                .map(XmlSanitizer::unescape)?,
                            header_footer_from_ods(attrs, inner, pictures),
                        ),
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
        let master = extract_attr_from_fragment(attrs, "table:style-name")
            .and_then(|s| table_master.get(&XmlSanitizer::unescape(s)))
            .and_then(|m| masters.get(m));
        if let Some((layout_name, hf)) = master {
            if let Some(layout) = layouts.get(layout_name) {
                let row_breaks = std::mem::take(&mut styling.page.row_breaks);
                let col_breaks = std::mem::take(&mut styling.page.col_breaks);
                styling.page = layout.clone();
                styling.page.row_breaks = row_breaks;
                styling.page.col_breaks = col_breaks;
                styling.page.header_footer = hf.clone();
            }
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

/// Iterates `<table:table>` elements in `content` whose `table:name` matches an entry in `stylings`.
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn print_ranges_round_trip_with_quoted_sheet_names() {
        let page = SheetPage {
            print_area: vec![
                CellBox {
                    row0: 0,
                    col0: 0,
                    row1: 9,
                    col1: 3,
                },
                CellBox::cell(14, 27),
            ],
            ..SheetPage::default()
        };
        for name in ["Sheet1", "내 시트", "It's"] {
            let attr = print_ranges_attr(name, &page);
            let value = attr
                .trim_start_matches(" table:print-ranges=\"")
                .trim_end_matches('"');
            assert_eq!(
                parse_print_ranges(&XmlSanitizer::unescape(value)),
                page.print_area,
                "{name}: {attr}"
            );
        }
        assert_eq!(print_ranges_attr("A", &SheetPage::default()), "");
    }

    #[test]
    fn a_layout_reads_back_what_it_wrote() {
        let page = SheetPage {
            landscape: true,
            paper: Some(crate::sheet_page::PAPER_A3),
            margins: Some(PageMargins {
                left: 500,
                right: 600,
                top: 800,
                bottom: 900,
                ..PageMargins::NORMAL
            }),
            scale: PageScale::Fit {
                width: 2,
                height: 0,
            },
            center_horizontal: true,
            headings: true,
            grid_lines: true,
            ..SheetPage::default()
        };
        let mut media = MediaParts::new();
        let xml = styles_xml(
            std::slice::from_ref(&page),
            false,
            None,
            None,
            &[],
            &mut media,
        );
        let (_, inner) = extract_balanced_elements(&xml, "style:page-layout").remove(0);
        assert_eq!(layout_from(layout_properties(inner).unwrap()), page);
        assert_eq!(mils("297mm"), Some(11_693));
        assert_eq!(mils("1cm"), Some(394));
        assert_eq!(mils("bad"), None);
        assert_eq!(mils("-1cm"), None);
        assert_eq!(mils("99999in"), None);
    }

    #[test]
    fn hostile_repeat_overflow_and_max_title_end_do_not_panic() {
        let huge = format!(
            r#"<table:table-row table:number-rows-repeated="{max}"/><table:table-row table:number-rows-repeated="{max}"/>"#,
            max = u64::MAX
        );
        assert_eq!(
            count_lines(&huge, "<table:table-row", "table:number-rows-repeated"),
            u64::MAX
        );
        assert_eq!(title_end(Some((0, u32::MAX))), None);

        let before = u64::from(u32::MAX) / 2;
        let xml = format!(
            r#"<table:table-row table:number-rows-repeated="{before}"/><table:table-header-rows><table:table-row table:number-rows-repeated="{within}"/></table:table-header-rows>"#,
            within = u64::from(u32::MAX)
        );
        assert_eq!(
            header_run(
                &xml,
                "table:table-header-rows",
                "<table:table-row",
                "table:number-rows-repeated",
                u32::MAX,
                u32::MAX
            ),
            None
        );
    }
}
