//! The page setup of a worksheet in XLSX (PD-213): `sheetPr/pageSetUpPr@fitToPage`, `printOptions`,
//! `pageMargins` and `pageSetup` in the worksheet part, and the built-in defined names `_xlnm.Print_Area`
//! and `_xlnm.Print_Titles` in `xl/workbook.xml` (ECMA-376 18.3.1.62 to 18.3.1.70, 18.2.5). The model and its
//! bounds are [`crate::sheet_page`]; a value out of its bounds is left out when a file is read.

use std::fmt::Write;

use crate::rtf_xml_helpers::{
    extract_attr_from_fragment, extract_balanced_elements, format_col_letters,
};
use crate::sheet_page::{
    clean_breaks, HeaderFooter, HfSides, MAX_FIRST_PAGE_NUMBER, MAX_FIT_PAGES, MAX_HF_SIDE_CHARS,
    MAX_MARGIN_MILS, MAX_PAPER_CODE, MAX_PRINT_QUALITY_DPI, MAX_TITLE_COLS, MAX_TITLE_ROWS,
};
use crate::sheet_page::{inches_to_mils, mils_text, PageMargins, PageScale, SheetPage};
use crate::xml_stream::{Attrs, XmlEvent};
use crate::{CellBox, OoxmlCodec, SheetStyling, XmlSanitizer};

const PRINT_AREA: &str = "_xlnm.Print_Area";
const PRINT_TITLES: &str = "_xlnm.Print_Titles";
/// Break entries one list is read up to before it is sorted and cut to the model's bound (bounds the memory of a hostile file).
const MAX_RAW_BREAKS: usize = 65_536;
const LAST_ROW: u32 = OoxmlCodec::MAX_XLSX_ROWS - 1;
const LAST_COL: u32 = OoxmlCodec::MAX_XLSX_COLS - 1;

/// `<pageSetUpPr fitToPage="1"/>` for the end of `sheetPr` when the sheet is fitted to pages.
pub(crate) fn fit_to_page_xml(page: &SheetPage) -> &'static str {
    match page.scale {
        PageScale::Fit { .. } => "<pageSetUpPr fitToPage=\"1\"/>",
        PageScale::Percent(_) => "",
    }
}

/// The page setup tokens the sheet dialog stores as `&[...]` and the file stores as OOXML codes.
const HF_TOKENS: [(&str, &str); 8] = [
    ("&[전체 페이지 수]", "N"),
    ("&[페이지]", "P"),
    ("&[날짜]", "D"),
    ("&[시간]", "T"),
    ("&[경로]", "Z"),
    ("&[파일]", "F"),
    ("&[탭]", "A"),
    ("&[그림]", "G"),
];

fn hf_token_for(code: char) -> Option<&'static str> {
    HF_TOKENS
        .iter()
        .find(|(_, c)| c.starts_with(code))
        .map(|(token, _)| *token)
}

fn hf_text_to_ooxml(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while !rest.is_empty() {
        if let Some((token, code)) = HF_TOKENS.iter().find(|(t, _)| rest.starts_with(*t)) {
            out.push('&');
            out.push_str(code);
            rest = &rest[token.len()..];
            continue;
        }
        if let Some(after) = rest.strip_prefix("&&") {
            out.push_str("&&");
            rest = after;
            continue;
        }
        if let Some(after) = rest.strip_prefix("&\"") {
            out.push_str("&\"");
            rest = after;
            if let Some(close) = rest.find('"') {
                out.push_str(&rest[..=close]);
                rest = &rest[close + 1..];
                if let Some(after_digits) = rest.strip_prefix('&') {
                    let digits = after_digits
                        .chars()
                        .take_while(char::is_ascii_digit)
                        .count();
                    if digits > 0 {
                        out.push('&');
                        out.push_str(&after_digits[..digits]);
                        rest = &after_digits[digits..];
                    }
                }
                continue;
            }
            continue;
        }
        let mut chars = rest.chars();
        let ch = chars.next().unwrap();
        if ch == '&' {
            let after = chars.as_str();
            let known = after
                .chars()
                .next()
                .is_some_and(|c| "PNDTZFAG".contains(c) || c.is_ascii_digit());
            if known {
                out.push('&');
            } else {
                out.push_str("&&");
            }
            rest = after;
        } else {
            out.push(ch);
            rest = chars.as_str();
        }
    }
    out
}

fn hf_sides_to_ooxml(sides: &HfSides) -> String {
    let mut out = String::new();
    for (prefix, text) in [
        ("&L", &sides.left),
        ("&C", &sides.center),
        ("&R", &sides.right),
    ] {
        if !text.is_empty() {
            out.push_str(prefix);
            out.push_str(&hf_text_to_ooxml(text));
        }
    }
    out
}

fn hf_sides_from_ooxml(text: &str) -> HfSides {
    let mut sides = HfSides::default();
    let mut at = 0usize;
    let mut target = 1usize; // 0 left, 1 center, 2 right; a file without a section code is centered.
    while at < text.len() {
        let rest = &text[at..];
        if let Some(after) = rest.strip_prefix("&&") {
            let slot = match target {
                0 => &mut sides.left,
                1 => &mut sides.center,
                _ => &mut sides.right,
            };
            slot.push('&');
            at = text.len() - after.len();
            continue;
        }
        if let Some(stripped) = rest.strip_prefix("&\"") {
            let end = stripped.find('"').map_or(rest.len(), |i| 2 + i + 1);
            let mut end = end;
            if let Some(after_digits) = rest[end..].strip_prefix('&') {
                let digits = after_digits
                    .chars()
                    .take_while(char::is_ascii_digit)
                    .count();
                end += 1 + digits;
            }
            let slot = match target {
                0 => &mut sides.left,
                1 => &mut sides.center,
                _ => &mut sides.right,
            };
            slot.push_str(&rest[..end.min(rest.len())]);
            at += end.min(rest.len());
            continue;
        }
        if let Some(after) = rest.strip_prefix('&') {
            if let Some(ch) = after.chars().next() {
                match ch {
                    'L' => {
                        target = 0;
                        at += 2;
                        continue;
                    }
                    'C' => {
                        target = 1;
                        at += 2;
                        continue;
                    }
                    'R' => {
                        target = 2;
                        at += 2;
                        continue;
                    }
                    _ => {}
                }
                if let Some(token) = hf_token_for(ch) {
                    let slot = match target {
                        0 => &mut sides.left,
                        1 => &mut sides.center,
                        _ => &mut sides.right,
                    };
                    slot.push_str(token);
                    at += 1 + ch.len_utf8();
                    continue;
                }
                // Unknown code: keep it as written.
                let slot = match target {
                    0 => &mut sides.left,
                    1 => &mut sides.center,
                    _ => &mut sides.right,
                };
                slot.push('&');
                slot.push(ch);
                at += 1 + ch.len_utf8();
                continue;
            }
        }
        let ch = rest.chars().next().unwrap();
        let slot = match target {
            0 => &mut sides.left,
            1 => &mut sides.center,
            _ => &mut sides.right,
        };
        slot.push(ch);
        at += ch.len_utf8();
    }
    for side in [&mut sides.left, &mut sides.center, &mut sides.right] {
        *side = clean_hf_text(side);
    }
    sides
}

fn clean_hf_text(text: &str) -> String {
    text.chars()
        .filter(|c| !c.is_control())
        .take(MAX_HF_SIDE_CHARS)
        .collect()
}

fn hf_space_attr(text: &str) -> &'static str {
    if text.starts_with(char::is_whitespace)
        || text.ends_with(char::is_whitespace)
        || text.contains(['\n', '\r'])
    {
        " xml:space=\"preserve\""
    } else {
        ""
    }
}

fn hf_child_xml(tag: &str, sides: &HfSides) -> String {
    let text = hf_sides_to_ooxml(sides);
    if text.is_empty() {
        return String::new();
    }
    format!(
        "<{tag}{}>{}</{tag}>",
        hf_space_attr(&text),
        XmlSanitizer::escape(&text)
    )
}

fn header_footer_xml(hf: &HeaderFooter) -> String {
    let mut attrs = String::new();
    if !hf.scale_with_doc {
        attrs.push_str(" scaleWithDoc=\"0\"");
    }
    if !hf.align_with_margins {
        attrs.push_str(" alignWithMargins=\"0\"");
    }
    if hf.odd_even_different {
        attrs.push_str(" differentOddEven=\"1\"");
    }
    if hf.first_page_different {
        attrs.push_str(" differentFirst=\"1\"");
    }
    let children = [
        hf_child_xml("oddHeader", &hf.header),
        hf_child_xml("oddFooter", &hf.footer),
        hf_child_xml("evenHeader", &hf.even_header),
        hf_child_xml("evenFooter", &hf.even_footer),
        hf_child_xml("firstHeader", &hf.first_header),
        hf_child_xml("firstFooter", &hf.first_footer),
    ]
    .concat();
    if attrs.is_empty() && children.is_empty() {
        return String::new();
    }
    format!("<headerFooter{attrs}>{children}</headerFooter>")
}

/// `printOptions`, `pageMargins` and `pageSetup` in worksheet order, empty for a default setup.
pub(crate) fn page_tail_xml(page: &SheetPage) -> String {
    let mut xml = String::new();
    let flags = [
        ("horizontalCentered", page.center_horizontal),
        ("verticalCentered", page.center_vertical),
        ("headings", page.headings),
        ("gridLines", page.grid_lines),
    ];
    if flags.iter().any(|(_, on)| *on) {
        xml.push_str("<printOptions");
        for (name, _) in flags.iter().filter(|(_, on)| *on) {
            let _ = write!(xml, " {name}=\"1\"");
        }
        xml.push_str("/>");
    }
    if let Some(m) = page.margins {
        let _ = write!(
            xml,
            "<pageMargins left=\"{}\" right=\"{}\" top=\"{}\" bottom=\"{}\" header=\"{}\" footer=\"{}\"/>",
            mils_text(m.left),
            mils_text(m.right),
            mils_text(m.top),
            mils_text(m.bottom),
            mils_text(m.header),
            mils_text(m.footer)
        );
    }
    let mut setup = String::new();
    if let Some(code) = page.paper {
        let _ = write!(setup, " paperSize=\"{code}\"");
    }
    match page.scale {
        PageScale::Percent(100) => {}
        PageScale::Percent(p) => {
            let _ = write!(setup, " scale=\"{p}\"");
        }
        PageScale::Fit { width, height } => {
            let _ = write!(setup, " fitToWidth=\"{width}\" fitToHeight=\"{height}\"");
        }
    }
    if page.landscape {
        setup.push_str(" orientation=\"landscape\"");
    }
    if let Some(n) = page.first_page_number {
        let _ = write!(setup, " firstPageNumber=\"{n}\"");
    }
    if let Some(dpi) = page.print_quality {
        let _ = write!(setup, " horizontalDpi=\"{dpi}\" verticalDpi=\"{dpi}\"");
    }
    if !setup.is_empty() {
        let _ = write!(xml, "<pageSetup{setup}/>");
    }
    if let Some(hf) = &page.header_footer {
        xml.push_str(&header_footer_xml(hf));
    }
    breaks_xml(&mut xml, "rowBreaks", &page.row_breaks, LAST_COL);
    breaks_xml(&mut xml, "colBreaks", &page.col_breaks, LAST_ROW);
    xml
}

/// `<rowBreaks>` or `<colBreaks>`: each `brk@id` counts the lines above the break and `max` is the last line of the other axis
/// (ECMA-376 18.3.1.73 `rowBreaks`, 18.3.1.14 `colBreaks`, 18.3.1.1 `brk`).
fn breaks_xml(xml: &mut String, element: &str, breaks: &[u32], other_last: u32) {
    if breaks.is_empty() {
        return;
    }
    let _ = write!(
        xml,
        "<{element} count=\"{n}\" manualBreakCount=\"{n}\">",
        n = breaks.len()
    );
    for id in breaks {
        let _ = write!(xml, "<brk id=\"{id}\" max=\"{other_last}\" man=\"1\"/>");
    }
    let _ = write!(xml, "</{element}>");
}

fn local_name(name: &str) -> &str {
    name.rsplit(':').next().unwrap_or(name)
}

fn flag(attrs: &Attrs<'_>, name: &str) -> bool {
    matches!(attrs.get(name).as_deref(), Some("1" | "true"))
}

fn number(attrs: &Attrs<'_>, name: &str) -> Option<u16> {
    attrs.get(name).as_deref()?.trim().parse().ok()
}

fn number_u32(attrs: &Attrs<'_>, name: &str) -> Option<u32> {
    attrs.get(name).as_deref()?.trim().parse().ok()
}

/// The page setup elements of one worksheet as the scan meets them.
#[derive(Default)]
pub(crate) struct PageScan {
    fit_to_page: bool,
    page: SheetPage,
    scale: Option<u16>,
    fit: (Option<u16>, Option<u16>),
    /// Which list of breaks the scan is inside: `Some(true)` for `rowBreaks`, `Some(false)` for `colBreaks`.
    in_breaks: Option<bool>,
    /// The header/footer child being read and its text.
    hf_capture: Option<&'static str>,
    hf_text: String,
}

impl PageScan {
    pub(crate) fn feed(&mut self, event: &XmlEvent<'_>) {
        let (name, attrs) = match event {
            XmlEvent::Text(text) => {
                if self.hf_capture.is_some() {
                    self.hf_text.push_str(text);
                }
                return;
            }
            XmlEvent::End(name) => {
                match local_name(name) {
                    "rowBreaks" | "colBreaks" => self.in_breaks = None,
                    "oddHeader" | "oddFooter" | "evenHeader" | "evenFooter" | "firstHeader"
                    | "firstFooter" => {
                        if let Some(which) = self.hf_capture.take() {
                            let sides = hf_sides_from_ooxml(&self.hf_text);
                            self.hf_text.clear();
                            let hf = self
                                .page
                                .header_footer
                                .get_or_insert_with(HeaderFooter::default);
                            match which {
                                "oddHeader" => hf.header = sides,
                                "oddFooter" => hf.footer = sides,
                                "evenHeader" => hf.even_header = sides,
                                "evenFooter" => hf.even_footer = sides,
                                "firstHeader" => hf.first_header = sides,
                                _ => hf.first_footer = sides,
                            }
                        }
                    }
                    _ => {}
                }
                return;
            }
            XmlEvent::Start { name, attrs } => (name, attrs),
        };
        match local_name(name) {
            "rowBreaks" => self.in_breaks = Some(true),
            "colBreaks" => self.in_breaks = Some(false),
            // Only the breaks a user set (`man`) count; the ones the program worked out are its own to recompute. Anything
            // past the bound of the model is left out.
            "brk" if flag(attrs, "man") => {
                let id = attrs
                    .get("id")
                    .as_deref()
                    .and_then(|v| v.trim().parse::<u32>().ok());
                // The bound counts what is kept: ids outside the sheet are dropped first, so a run of them cannot crowd out the
                // real ones, and the memory is bounded by `MAX_RAW_BREAKS` (the list is sorted, deduplicated and cut when done).
                match (self.in_breaks, id) {
                    (Some(true), Some(id))
                        if (1..=LAST_ROW).contains(&id)
                            && self.page.row_breaks.len() < MAX_RAW_BREAKS =>
                    {
                        self.page.row_breaks.push(id);
                    }
                    (Some(false), Some(id))
                        if (1..=LAST_COL).contains(&id)
                            && self.page.col_breaks.len() < MAX_RAW_BREAKS =>
                    {
                        self.page.col_breaks.push(id);
                    }
                    _ => {}
                }
            }
            "headerFooter" => {
                let hf = self
                    .page
                    .header_footer
                    .get_or_insert_with(HeaderFooter::default);
                hf.scale_with_doc =
                    !matches!(attrs.get("scaleWithDoc").as_deref(), Some("0" | "false"));
                hf.align_with_margins = !matches!(
                    attrs.get("alignWithMargins").as_deref(),
                    Some("0" | "false")
                );
                hf.odd_even_different = flag(attrs, "differentOddEven");
                hf.first_page_different = flag(attrs, "differentFirst");
            }
            "oddHeader" | "oddFooter" | "evenHeader" | "evenFooter" | "firstHeader"
            | "firstFooter" => {
                self.hf_capture = Some(match local_name(name) {
                    "oddHeader" => "oddHeader",
                    "oddFooter" => "oddFooter",
                    "evenHeader" => "evenHeader",
                    "evenFooter" => "evenFooter",
                    "firstHeader" => "firstHeader",
                    _ => "firstFooter",
                });
                self.hf_text.clear();
            }
            "pageSetUpPr" => self.fit_to_page = flag(attrs, "fitToPage"),
            "printOptions" => {
                self.page.center_horizontal = flag(attrs, "horizontalCentered");
                self.page.center_vertical = flag(attrs, "verticalCentered");
                self.page.headings = flag(attrs, "headings");
                self.page.grid_lines = flag(attrs, "gridLines");
            }
            "pageMargins" => self.page.margins = margins(attrs),
            "pageSetup" => {
                self.page.paper =
                    number(attrs, "paperSize").filter(|c| (1..=MAX_PAPER_CODE).contains(c));
                self.page.landscape = attrs.get("orientation").as_deref() == Some("landscape");
                self.scale = number(attrs, "scale");
                self.fit = (number(attrs, "fitToWidth"), number(attrs, "fitToHeight"));
                self.page.first_page_number = number_u32(attrs, "firstPageNumber")
                    .filter(|n| (1..=MAX_FIRST_PAGE_NUMBER).contains(n));
                self.page.print_quality = number(attrs, "horizontalDpi")
                    .or_else(|| number(attrs, "verticalDpi"))
                    .filter(|q| (1..=MAX_PRINT_QUALITY_DPI).contains(q));
            }
            _ => {}
        }
    }

    /// The setup read, each part within its bounds (a scale or a page count out of range is the default).
    pub(crate) fn finish(mut self) -> SheetPage {
        self.page.row_breaks =
            clean_breaks(std::mem::take(&mut self.page.row_breaks), LAST_ROW + 1);
        self.page.col_breaks =
            clean_breaks(std::mem::take(&mut self.page.col_breaks), LAST_COL + 1);
        let (width, height) = (self.fit.0.unwrap_or(1), self.fit.1.unwrap_or(1));
        self.page.scale = if self.fit_to_page && width <= MAX_FIT_PAGES && height <= MAX_FIT_PAGES {
            PageScale::Fit { width, height }
        } else {
            match self.scale.unwrap_or(100) {
                p @ crate::sheet_page::MIN_PAGE_SCALE..=crate::sheet_page::MAX_PAGE_SCALE => {
                    PageScale::Percent(p)
                }
                _ => PageScale::Percent(100),
            }
        };
        if self
            .page
            .header_footer
            .as_ref()
            .is_some_and(HeaderFooter::is_default)
        {
            self.page.header_footer = None;
        }
        self.page
    }
}

fn margins(attrs: &Attrs<'_>) -> Option<PageMargins> {
    let side = |name: &str| attrs.get(name).as_deref().and_then(inches_to_mils);
    Some(PageMargins {
        left: side("left")?,
        right: side("right")?,
        top: side("top")?,
        bottom: side("bottom")?,
        header: side("header")?,
        footer: side("footer")?,
    })
    .filter(|m| {
        m.left
            .max(m.right)
            .max(m.top)
            .max(m.bottom)
            .max(m.header)
            .max(m.footer)
            <= MAX_MARGIN_MILS
    })
}

// ---- the defined names of the workbook ------------------------------------------------------

fn is_cell_address_like(name: &str) -> bool {
    let bytes = name.as_bytes();
    let Some(idx) = bytes.iter().position(|b| b.is_ascii_digit()) else {
        return false;
    };
    let (letters, digits) = bytes.split_at(idx);
    (1..=3).contains(&letters.len())
        && letters.iter().all(u8::is_ascii_alphabetic)
        && (1..=7).contains(&digits.len())
        && digits.iter().all(u8::is_ascii_digit)
}

/// A sheet name as a formula writes it before `!`: quoted, with `'` doubled, unless it is plain.
fn sheet_ref(name: &str) -> String {
    let plain = !name.is_empty()
        && name.chars().all(|c| c.is_alphanumeric() || c == '_')
        && !name.chars().next().is_some_and(|c| c.is_ascii_digit())
        && !is_cell_address_like(name)
        && !crate::sheet_chart::is_r1c1_like(name)
        && !name.eq_ignore_ascii_case("TRUE")
        && !name.eq_ignore_ascii_case("FALSE");
    if plain {
        name.to_string()
    } else {
        format!("'{}'", name.replace('\'', "''"))
    }
}

fn absolute(b: &CellBox) -> String {
    let corner = |r: u32, c: u32| format!("${}${}", format_col_letters(c), r + 1);
    if (b.row0, b.col0) == (b.row1, b.col1) {
        corner(b.row0, b.col0)
    } else {
        format!("{}:{}", corner(b.row0, b.col0), corner(b.row1, b.col1))
    }
}

/// The `<definedName>` elements for the print areas and repeated rows and columns of the sheets (the caller
/// wraps them in `<definedNames>`).
pub(crate) fn print_names_inner(sheet_names: &[String], stylings: &[SheetStyling]) -> String {
    let mut names = String::new();
    for (index, styling) in stylings.iter().enumerate().take(sheet_names.len()) {
        let page = &styling.page;
        let sheet = sheet_ref(&sheet_names[index]);
        if !page.print_area.is_empty() {
            let refs: Vec<String> = page
                .print_area
                .iter()
                .map(|b| format!("{sheet}!{}", absolute(b)))
                .collect();
            push_name(&mut names, PRINT_AREA, index, &refs.join(","));
        }
        let mut titles = Vec::new();
        if let Some((a, b)) = page.title_cols {
            titles.push(format!(
                "{sheet}!${}:${}",
                format_col_letters(a),
                format_col_letters(b)
            ));
        }
        if let Some((a, b)) = page.title_rows {
            titles.push(format!("{sheet}!${}:${}", a + 1, b + 1));
        }
        if !titles.is_empty() {
            push_name(&mut names, PRINT_TITLES, index, &titles.join(","));
        }
    }
    names
}

fn push_name(out: &mut String, name: &str, local_sheet: usize, formula: &str) {
    let _ = write!(
        out,
        "<definedName name=\"{name}\" localSheetId=\"{local_sheet}\">{}</definedName>",
        XmlSanitizer::escape(formula)
    );
}

/// The segments of a defined name's formula, split at commas outside quotes.
fn segments(formula: &str) -> Vec<&str> {
    let (mut out, mut start, mut quoted) = (Vec::new(), 0, false);
    for (i, c) in formula.char_indices() {
        match c {
            '\'' => quoted = !quoted,
            ',' if !quoted => {
                out.push(&formula[start..i]);
                start = i + 1;
            }
            _ => {}
        }
    }
    out.push(&formula[start..]);
    out
}

/// A segment `Sheet!$A$1:$B$2` as its sheet (unquoted) and the range text.
fn split_segment(segment: &str) -> Option<(String, &str)> {
    let segment = segment.trim();
    let at = if let Some(rest) = segment.strip_prefix('\'') {
        let mut i = 0;
        let bytes = rest.as_bytes();
        loop {
            let q = rest[i..].find('\'')? + i;
            if bytes.get(q + 1) == Some(&b'\'') {
                i = q + 2;
            } else {
                break q + 2;
            }
        }
    } else {
        segment.find('!')?
    };
    let (sheet, range) = segment.split_at(at);
    let range = range.strip_prefix('!')?;
    let sheet = sheet
        .strip_prefix('\'')
        .map_or(sheet, |s| s.strip_suffix('\'').unwrap_or(s));
    Some((sheet.replace("''", "'"), range))
}

/// Reads the print areas and repeated rows and columns from `<definedNames>` of the workbook part into the
/// stylings of their sheets (`localSheetId` is the sheet's position). Anything out of the bounds of the model
/// (too many ranges or repeated lines, a range past the sheet) is left out.
pub(crate) fn apply_print_names(
    workbook_xml: &str,
    sheet_names: &[String],
    stylings: &mut [(String, SheetStyling)],
) {
    for (attrs, inner) in extract_balanced_elements(workbook_xml, "definedName") {
        let Some(name) = extract_attr_from_fragment(attrs, "name") else {
            continue;
        };
        if name != PRINT_AREA && name != PRINT_TITLES {
            continue;
        }
        let Some(local) =
            extract_attr_from_fragment(attrs, "localSheetId").and_then(|v| v.parse::<usize>().ok())
        else {
            continue;
        };
        let Some(owner) = sheet_names.get(local) else {
            continue;
        };
        let Some((_, styling)) = stylings.iter_mut().find(|(n, _)| n == owner) else {
            continue;
        };
        let formula = XmlSanitizer::unescape(inner);
        let boxes: Vec<CellBox> = segments(&formula)
            .into_iter()
            .filter_map(|s| split_segment(s))
            .filter(|(sheet, _)| sheet.eq_ignore_ascii_case(owner))
            .filter_map(|(_, range)| CellBox::parse(range))
            .collect();
        let page = &mut styling.page;
        if name == PRINT_AREA {
            if boxes.len() <= crate::sheet_page::MAX_PRINT_RANGES {
                page.print_area = boxes;
            }
            continue;
        }
        for b in boxes {
            let all_cols = (b.col0, b.col1) == (0, LAST_COL);
            let all_rows = (b.row0, b.row1) == (0, LAST_ROW);
            if all_cols && !all_rows && b.row1 - b.row0 < MAX_TITLE_ROWS {
                page.title_rows = Some((b.row0, b.row1));
            } else if all_rows && !all_cols && b.col1 - b.col0 < MAX_TITLE_COLS {
                page.title_cols = Some((b.col0, b.col1));
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sheet_names_are_quoted_and_split_back() {
        assert_eq!(sheet_ref("Sheet1"), "Sheet1");
        assert_eq!(sheet_ref("내 시트"), "'내 시트'");
        assert_eq!(sheet_ref("It's"), "'It''s'");
        assert_eq!(sheet_ref("2024"), "'2024'");
        assert_eq!(
            split_segment("Sheet1!$A$1:$B$2"),
            Some(("Sheet1".to_string(), "$A$1:$B$2"))
        );
        assert_eq!(
            split_segment("'It''s a, sheet'!$1:$2"),
            Some(("It's a, sheet".to_string(), "$1:$2"))
        );
        assert_eq!(
            segments("'a,b'!$A$1,Sheet1!$C$1"),
            vec!["'a,b'!$A$1", "Sheet1!$C$1"]
        );
        assert_eq!(split_segment("no sheet"), None);
    }

    #[test]
    fn absolute_ranges_and_cells() {
        assert_eq!(
            absolute(&CellBox {
                row0: 0,
                col0: 0,
                row1: 9,
                col1: 2
            }),
            "$A$1:$C$10"
        );
        assert_eq!(absolute(&CellBox::cell(4, 27)), "$AB$5");
    }
}
