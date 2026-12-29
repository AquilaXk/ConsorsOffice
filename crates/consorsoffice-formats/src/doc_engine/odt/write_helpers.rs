//! ODT-specific automatic style, paragraph, table, and TOC writer helpers.

use std::fmt::Write;

use super::write_notes::{push_odt_paragraph_runs, OdtNotesContext};
use crate::doc_engine::docx_write_helpers::{heading_half_points, slice_cell_links};
use crate::rich_defaults::RichDefaults;
use crate::rich_document::{
    safe_link_target, RichAlignment, RichBlock, RichLineSpacing, RichParagraph, RichRun,
    RichScript, RichToc, RichTocSource, MAX_PARA_SPACING_TWIPS, MAX_TOC_LEVEL, TOC_BOOKMARK_PREFIX,
};
use crate::rich_image_writers::{odt_image_paragraph, MediaParts};
use crate::rich_table::{
    slice_cell_paragraphs, CellSpan, RichCellParagraph, RichTable, TableCellLink,
};
use crate::rich_table_style::{
    next_cell_style, slice_cell_images, CellFill, TableBorderEdge, TableBorderKind,
    TableCellBorders, TableCellImage,
};
use crate::{CharAdvanced, XmlSanitizer};

const TOC_INDENT_TWIPS: u32 = 220;
const ODT_TAB_POS_CM: &str = "17cm";
const ODT_TOC_CLOSE: &str = "</text:index-body></text:table-of-content>";
const ODT_CAPTIONS_CLOSE: &str = "</text:index-body></text:illustration-index>";
const ODT_INDEX_CLOSE: &str = "</text:index-body></text:alphabetical-index>";
const ODT_BIB_CLOSE: &str = "</text:index-body></text:bibliography>";

/// Interned automatic-style keys, in first-use order.
pub(super) struct StyleTable<K: Eq + std::hash::Hash + Clone> {
    pub(super) keys: Vec<K>,
    pub(super) index: std::collections::HashMap<K, usize>,
}

impl<K: Eq + std::hash::Hash + Clone> StyleTable<K> {
    pub(super) fn new() -> Self {
        Self {
            keys: Vec::new(),
            index: std::collections::HashMap::new(),
        }
    }

    pub(super) fn intern(&mut self, key: &K) -> usize {
        if let Some(&pos) = self.index.get(key) {
            return pos;
        }
        self.keys.push(key.clone());
        let pos = self.keys.len();
        self.index.insert(key.clone(), pos);
        pos
    }
}

/// Automatic paragraph style identity.
#[derive(Clone, PartialEq, Eq, Hash, Default)]
pub(super) struct OdtParaKey {
    pub(super) align: Option<RichAlignment>,
    pub(super) level: u8,
    pub(super) left_twips: Option<u32>,
    pub(super) right_twips: Option<u32>,
    pub(super) first_line_twips: Option<i32>,
    pub(super) line_spacing: Option<RichLineSpacing>,
    pub(super) space_before_twips: Option<u32>,
    pub(super) space_after_twips: Option<u32>,
    pub(super) page_break: bool,
    pub(super) keep_next: bool,
    pub(super) keep_lines: bool,
    pub(super) widow_control: bool,
    pub(super) master_page: Option<usize>,
}

/// Automatic text style identity.
pub(super) type OdtTextKey = (
    (bool, bool, bool, bool),
    Option<u16>,
    Option<String>,
    Option<String>,
    Option<String>,
    RichScript,
    Option<i16>,
    CharAdvanced,
    Option<String>,
);

pub(super) fn odt_text_key(run: &RichRun) -> OdtTextKey {
    (
        (run.bold, run.italic, run.underline, run.strike),
        run.size_half_pt,
        run.font.clone(),
        run.color.clone(),
        run.highlight.clone(),
        run.script,
        run.letter_spacing_twips,
        run.advanced,
        run.font_east_asia.clone(),
    )
}

pub(super) fn odt_text_key_is_plain(key: &OdtTextKey) -> bool {
    key.0 == (false, false, false, false)
        && key.1.is_none()
        && key.2.is_none()
        && key.3.is_none()
        && key.4.is_none()
        && key.5 == RichScript::Normal
        && key.6.is_none()
        && key.7.is_none()
        && key.8.is_none()
}

fn odt_points(half_pt: u16) -> String {
    if half_pt.is_multiple_of(2) {
        format!("{}pt", half_pt / 2)
    } else {
        format!("{}.5pt", half_pt / 2)
    }
}

pub(super) fn odt_twips_to_pt(twips: i64) -> String {
    let sign = if twips < 0 { "-" } else { "" };
    let abs = twips.unsigned_abs();
    let (whole, tenths_of_twip) = (abs / 20, abs % 20 * 5);
    if tenths_of_twip == 0 {
        format!("{sign}{whole}pt")
    } else {
        format!("{sign}{whole}.{tenths_of_twip:02}pt")
    }
}

pub(super) fn odt_text_style_xml(index: usize, key: &OdtTextKey) -> String {
    let (
        (bold, italic, underline, strike),
        size,
        font,
        color,
        highlight,
        script,
        spacing,
        adv,
        font_east_asia,
    ) = key;
    let mut xml = format!(
        "<style:style style:name=\"T{index}\" style:family=\"text\"><style:text-properties"
    );
    if let Some(size) = size {
        let _ = write!(xml, " fo:font-size=\"{}\"", odt_points(*size));
    }
    if let Some(font) = font {
        let _ = write!(xml, " style:font-name=\"{}\"", XmlSanitizer::escape(font));
    }
    if let Some(font) = font_east_asia {
        let _ = write!(
            xml,
            " style:font-name-asian=\"{}\"",
            XmlSanitizer::escape(font)
        );
    }
    if let Some(color) = color {
        let _ = write!(xml, " fo:color=\"#{color}\"");
    }
    if let Some(highlight) = highlight {
        let _ = write!(xml, " fo:background-color=\"#{highlight}\"");
    }
    if *bold {
        xml.push_str(" fo:font-weight=\"bold\"");
    }
    if *italic {
        xml.push_str(" fo:font-style=\"italic\"");
    }
    if *underline {
        xml.push_str(&adv.fx.odt_underline());
    }
    if *strike && !adv.fx.double_strike {
        xml.push_str(" style:text-line-through-style=\"solid\"");
    }
    if let Some(spacing) = spacing {
        let _ = write!(
            xml,
            " fo:letter-spacing=\"{}\"",
            odt_twips_to_pt(i64::from(*spacing))
        );
    }
    xml.push_str(&adv.odt_attrs(*size, *script == RichScript::Normal));
    match script {
        RichScript::Normal => {}
        RichScript::Superscript => xml.push_str(" style:text-position=\"super 58%\""),
        RichScript::Subscript => xml.push_str(" style:text-position=\"sub 58%\""),
    }
    xml.push_str("/></style:style>");
    xml
}

pub(super) fn odt_font_face_decls(keys: &[OdtTextKey], defaults: &RichDefaults) -> String {
    let mut seen: std::collections::HashSet<&str> = std::collections::HashSet::new();
    let mut fonts: Vec<&str> = Vec::new();
    let default_fonts = [
        defaults.font.as_deref(),
        defaults.east_asian_font.as_deref(),
    ];
    for font in default_fonts.into_iter().flatten().chain(
        keys.iter()
            .flat_map(|k| [k.2.as_deref(), k.8.as_deref()])
            .flatten(),
    ) {
        if seen.insert(font) {
            fonts.push(font);
        }
    }
    let mut xml = String::from("<office:font-face-decls>");
    for font in fonts {
        let f = XmlSanitizer::escape(font);
        let _ = write!(
            xml,
            "<style:font-face style:name=\"{f}\" svg:font-family=\"{f}\"/>"
        );
    }
    xml.push_str("</office:font-face-decls>");
    xml
}

pub(crate) fn push_odt_text(out: &mut String, text: &str) {
    for (l_idx, line) in text.split('\n').enumerate() {
        if l_idx > 0 {
            out.push_str("<text:line-break/>");
        }
        for (t_idx, seg) in line.split('\t').enumerate() {
            if t_idx > 0 {
                out.push_str("<text:tab/>");
            }
            out.push_str(&XmlSanitizer::escape(seg));
        }
    }
}

pub(super) fn is_toc_block(block: &RichBlock) -> bool {
    matches!(block, RichBlock::Paragraph(p) if p.toc.is_some())
}

struct TocShape {
    levels: u8,
    dots: Option<bool>,
}

fn source_at(blocks: &[RichBlock], index: usize) -> RichTocSource {
    match blocks.get(index) {
        Some(RichBlock::Paragraph(p)) => p.block_source().clone(),
        _ => RichTocSource::Headings,
    }
}

fn shape_from(blocks: &[RichBlock], index: usize) -> TocShape {
    let source = source_at(blocks, index);
    let mut shape = TocShape {
        levels: 1,
        dots: None,
    };
    let same_block = |b: &&RichBlock| {
        is_toc_block(b) && matches!(b, RichBlock::Paragraph(p) if *p.block_source() == source)
    };
    for block in blocks[index..].iter().take_while(same_block) {
        if let RichBlock::Paragraph(p) = block {
            if let Some(RichToc::Entry(level)) = p.toc {
                shape.levels = shape.levels.max(level);
                if p.toc_page.is_some() && shape.dots.is_none() {
                    shape.dots = Some(p.toc_dots);
                }
            }
        }
    }
    shape
}

fn odt_toc_style_name(role: RichToc, source: &RichTocSource) -> String {
    match (role, source) {
        (RichToc::Group, _) => "Index_20_Heading".to_string(),
        (RichToc::Title, _) => "Contents_20_Heading".to_string(),
        (RichToc::Entry(_), RichTocSource::Bibliography { .. }) => "Bibliography_20_1".to_string(),
        (RichToc::Entry(_), RichTocSource::Captions { .. }) => {
            "Illustration_20_Index_20_1".to_string()
        }
        (RichToc::Entry(level), RichTocSource::Index { .. }) => format!("Index_20_{level}"),
        (RichToc::Entry(level), RichTocSource::Headings) => format!("Contents_20_{level}"),
    }
}

fn odt_toc_page(p: &RichParagraph) -> String {
    match p.toc_page.filter(|_| p.toc.is_some()) {
        Some(page) => format!("<text:tab/>{page}"),
        None => String::new(),
    }
}

fn odt_toc_paragraph_style(role: RichToc, p: &RichParagraph) -> String {
    let name = odt_toc_style_name(role, p.block_source());
    if matches!(role, RichToc::Entry(_)) && p.toc_page.is_some() && !p.toc_dots {
        format!("{name}_20_Plain")
    } else {
        name
    }
}

fn odt_toc_open(source: &RichTocSource, shape: &TocShape) -> (String, &'static str) {
    match source {
        RichTocSource::Headings => {
            let levels = shape.levels;
            let page = match shape.dots {
                Some(dots) => format!(
                    "<text:index-entry-tab-stop style:type=\"right\" style:leader-char=\"{}\"/><text:index-entry-page-number/>",
                    if dots { "." } else { " " }
                ),
                None => String::new(),
            };
            let mut xml = format!(
                "<text:table-of-content text:name=\"Table of Contents1\"><text:table-of-content-source text:outline-level=\"{levels}\">"
            );
            for level in 1..=levels {
                let _ = write!(
                    xml,
                    "<text:table-of-content-entry-template text:outline-level=\"{level}\" text:style-name=\"{}\"><text:index-entry-link-start/><text:index-entry-text/>{page}<text:index-entry-link-end/></text:table-of-content-entry-template>",
                    odt_toc_style_name(RichToc::Entry(level), &RichTocSource::Headings)
                );
            }
            xml.push_str("</text:table-of-content-source><text:index-body>");
            (xml, ODT_TOC_CLOSE)
        }
        RichTocSource::Captions { label, switches } => {
            let esc_label = XmlSanitizer::escape(label);
            let sw = switches
                .as_deref()
                .map(|s| format!(" eo:toc-switches=\"{}\"", XmlSanitizer::escape(s)))
                .unwrap_or_default();
            let xml = format!(
                "<text:illustration-index text:name=\"Illustration Index1\" eo:toc-source=\"captions\" eo:toc-label=\"{esc_label}\"{sw}><text:illustration-index-source text:caption-sequence-name=\"{esc_label}\"/><text:index-body>"
            );
            (xml, ODT_CAPTIONS_CLOSE)
        }
        RichTocSource::Index {
            columns,
            right_align,
            switches,
        } => {
            let sw = switches
                .as_deref()
                .map(|s| format!(" eo:toc-switches=\"{}\"", XmlSanitizer::escape(s)))
                .unwrap_or_default();
            let xml = format!(
                "<text:alphabetical-index text:name=\"Alphabetical Index1\" eo:toc-source=\"index\" eo:toc-cols=\"{columns}\" eo:toc-right=\"{}\"{sw}><text:alphabetical-index-source/><text:index-body>",
                u8::from(*right_align)
            );
            (xml, ODT_INDEX_CLOSE)
        }
        RichTocSource::Bibliography { switches } => {
            let sw = switches
                .as_deref()
                .map(|s| format!(" eo:toc-switches=\"{}\"", XmlSanitizer::escape(s)))
                .unwrap_or_default();
            let xml = format!(
                "<text:bibliography text:name=\"Bibliography1\" eo:toc-source=\"bibliography\"{sw}><text:bibliography-source/><text:index-body>"
            );
            (xml, ODT_BIB_CLOSE)
        }
    }
}

pub(super) fn odt_toc_styles_xml() -> String {
    let mut xml = String::from(
        "<style:style style:name=\"Contents_20_Heading\" style:family=\"paragraph\"><style:text-properties fo:font-size=\"16pt\" fo:font-weight=\"bold\"/></style:style>",
    );
    xml.push_str("<style:style style:name=\"Index_20_Heading\" style:family=\"paragraph\"><style:text-properties fo:font-weight=\"bold\"/></style:style>");
    xml.push_str("<style:style style:name=\"Bibliography_20_1\" style:family=\"paragraph\"><style:paragraph-properties fo:margin-left=\"24pt\" fo:text-indent=\"-24pt\"/></style:style>");
    for (suffix, leader) in [
        ("", "style:leader-style=\"dotted\" style:leader-text=\".\""),
        ("_20_Plain", "style:leader-style=\"none\""),
    ] {
        let _ = write!(
            xml,
            "<style:style style:name=\"Illustration_20_Index_20_1{suffix}\" style:family=\"paragraph\"><style:paragraph-properties><style:tab-stops><style:tab-stop style:position=\"{ODT_TAB_POS_CM}\" style:type=\"right\" {leader}/></style:tab-stops></style:paragraph-properties></style:style>"
        );
    }
    for level in 1..=MAX_TOC_LEVEL {
        let indent = u32::from(level - 1) * TOC_INDENT_TWIPS / 20;
        for prefix in ["Contents_20_", "Index_20_"] {
            for (suffix, leader) in [
                ("", "style:leader-style=\"dotted\" style:leader-text=\".\""),
                ("_20_Plain", "style:leader-style=\"none\""),
            ] {
                let _ = write!(
                    xml,
                    "<style:style style:name=\"{prefix}{level}{suffix}\" style:family=\"paragraph\"><style:paragraph-properties fo:margin-left=\"{indent}pt\"><style:tab-stops><style:tab-stop style:position=\"{ODT_TAB_POS_CM}\" style:type=\"right\" {leader}/></style:tab-stops></style:paragraph-properties></style:style>"
                );
            }
        }
    }
    xml
}

pub(super) struct TocScope {
    open: Option<(RichTocSource, &'static str)>,
}

impl TocScope {
    pub(super) fn odt() -> Self {
        Self { open: None }
    }

    pub(super) fn enter(&mut self, out: &mut String, blocks: &[RichBlock], index: usize) {
        let wanted = blocks
            .get(index)
            .filter(|b| is_toc_block(b))
            .map(|_| source_at(blocks, index));
        if self.open.as_ref().map(|(s, _)| s) == wanted.as_ref() {
            return;
        }
        if let Some((_, close)) = self.open.take() {
            out.push_str(close);
        }
        if let Some(src) = wanted {
            let (open_xml, close) = odt_toc_open(&src, &shape_from(blocks, index));
            out.push_str(&open_xml);
            self.open = Some((src, close));
        }
    }
}

pub(super) fn push_odt_paragraph(
    body: &mut String,
    p: &RichParagraph,
    para_styles: &mut StyleTable<OdtParaKey>,
    text_styles: &mut StyleTable<OdtTextKey>,
    notes_ctx: &mut OdtNotesContext,
) {
    let mut unused_toc_masters = Vec::new();
    push_odt_paragraph_with_master(
        body,
        p,
        None,
        &mut unused_toc_masters,
        para_styles,
        text_styles,
        notes_ctx,
    );
}

pub(super) fn push_odt_paragraph_with_master(
    body: &mut String,
    p: &RichParagraph,
    master_page: Option<usize>,
    toc_master_styles: &mut Vec<(String, String, usize)>,
    para_styles: &mut StyleTable<OdtParaKey>,
    text_styles: &mut StyleTable<OdtTextKey>,
    notes_ctx: &mut OdtNotesContext,
) {
    let outline_level = if (1..=9).contains(&p.word.outline_level) {
        p.word.outline_level
    } else if (1..=6).contains(&p.heading_level) {
        p.heading_level
    } else {
        0
    };
    let level = if (1..=6).contains(&p.heading_level) {
        p.heading_level
    } else {
        0
    };
    let key = OdtParaKey {
        align: p.alignment,
        level,
        left_twips: p.left_indent_twips,
        right_twips: p.right_indent_twips,
        first_line_twips: p.first_line_indent_twips,
        line_spacing: p.line_spacing,
        space_before_twips: p.space_before_twips.map(|v| v.min(MAX_PARA_SPACING_TWIPS)),
        space_after_twips: p.space_after_twips.map(|v| v.min(MAX_PARA_SPACING_TWIPS)),
        page_break: p.page_break_before,
        keep_next: p.keep_next,
        keep_lines: p.keep_lines,
        widow_control: p.widow_control,
        master_page,
    };
    let style_attr = if let Some(role) = p.toc {
        let base = odt_toc_paragraph_style(role, p);
        if let Some(n) = master_page {
            let derived = format!("{base}_20_Sec{n}");
            if !toc_master_styles
                .iter()
                .any(|(name, _, _)| *name == derived)
            {
                toc_master_styles.push((derived.clone(), base, n));
            }
            format!(" text:style-name=\"{derived}\"")
        } else {
            format!(" text:style-name=\"{base}\"")
        }
    } else if key == OdtParaKey::default() {
        String::new()
    } else {
        format!(" text:style-name=\"P{}\"", para_styles.intern(&key))
    };
    if outline_level > 0 {
        let _ = write!(
            body,
            "<text:h text:outline-level=\"{outline_level}\"{style_attr}>"
        );
    } else {
        let _ = write!(body, "<text:p{style_attr}>");
    }
    if let Some(number) = p.bookmark {
        let _ = write!(
            body,
            "<text:bookmark-start text:name=\"{TOC_BOOKMARK_PREFIX}{number}\"/>"
        );
    }
    push_odt_paragraph_runs(body, p, text_styles, notes_ctx);
    body.push_str(&odt_toc_page(p));
    if let Some(number) = p.bookmark {
        let _ = write!(
            body,
            "<text:bookmark-end text:name=\"{TOC_BOOKMARK_PREFIX}{number}\"/>"
        );
    }
    body.push_str(if outline_level > 0 {
        "</text:h>"
    } else {
        "</text:p>"
    });
}

pub(super) fn odt_para_style_xml(number: usize, key: &OdtParaKey) -> String {
    let OdtParaKey {
        align,
        level,
        left_twips,
        right_twips,
        first_line_twips,
        line_spacing,
        space_before_twips,
        space_after_twips,
        page_break,
        keep_next,
        keep_lines,
        widow_control,
        master_page,
    } = key;
    let master_attr = master_page.map_or_else(String::new, |n| {
        format!(" style:master-page-name=\"Section{n}\"")
    });
    let mut styles = format!(
        "<style:style style:name=\"P{number}\" style:family=\"paragraph\"{master_attr}><style:paragraph-properties"
    );
    if let Some(a) = align {
        let (v, justify_single_word) = match a {
            RichAlignment::Left => ("start", false),
            RichAlignment::Center => ("center", false),
            RichAlignment::Right => ("end", false),
            RichAlignment::Justify => ("justify", false),
            RichAlignment::Distribute => ("justify", true),
        };
        let _ = write!(styles, " fo:text-align=\"{v}\"");
        if justify_single_word {
            styles.push_str(" style:justify-single-word=\"true\"");
        }
    }
    if let Some(before) = space_before_twips {
        let _ = write!(
            styles,
            " fo:margin-top=\"{}\"",
            odt_twips_to_pt(i64::from((*before).min(MAX_PARA_SPACING_TWIPS)))
        );
    }
    if let Some(after) = space_after_twips {
        let _ = write!(
            styles,
            " fo:margin-bottom=\"{}\"",
            odt_twips_to_pt(i64::from((*after).min(MAX_PARA_SPACING_TWIPS)))
        );
    }
    if let Some(left) = left_twips {
        let _ = write!(
            styles,
            " fo:margin-left=\"{}\"",
            odt_twips_to_pt(i64::from(*left))
        );
    }
    if let Some(right) = right_twips {
        let _ = write!(
            styles,
            " fo:margin-right=\"{}\"",
            odt_twips_to_pt(i64::from(*right))
        );
    }
    if let Some(first) = first_line_twips {
        let _ = write!(
            styles,
            " fo:text-indent=\"{}\"",
            odt_twips_to_pt(i64::from(*first))
        );
    }
    match line_spacing {
        Some(RichLineSpacing::Multiple(percent)) => {
            let _ = write!(styles, " fo:line-height=\"{percent}%\"");
        }
        Some(RichLineSpacing::Exact(twips)) => {
            let _ = write!(
                styles,
                " fo:line-height=\"{}\"",
                odt_twips_to_pt(i64::from(*twips))
            );
        }
        Some(RichLineSpacing::AtLeast(twips)) => {
            let _ = write!(
                styles,
                " style:line-height-at-least=\"{}\"",
                odt_twips_to_pt(i64::from(*twips))
            );
        }
        Some(RichLineSpacing::Between(twips)) => {
            let _ = write!(
                styles,
                " style:line-spacing=\"{}\"",
                odt_twips_to_pt(i64::from(*twips))
            );
        }
        None => {}
    }
    if *page_break {
        styles.push_str(" fo:break-before=\"page\"");
    }
    if *keep_next {
        styles.push_str(" fo:keep-with-next=\"always\"");
    }
    if *keep_lines {
        styles.push_str(" fo:keep-together=\"always\"");
    }
    if *widow_control {
        styles.push_str(" fo:orphans=\"2\" fo:widows=\"2\"");
    }
    styles.push_str("/>");
    if *level > 0 {
        let _ = write!(
            styles,
            "<style:text-properties fo:font-size=\"{}pt\" fo:font-weight=\"bold\"/>",
            heading_half_points(*level) / 2
        );
    }
    styles.push_str("</style:style>");
    styles
}

// ---------------------------------------------------------------- ODT tables

pub(super) struct OdtTableStyles {
    pub(super) col_widths: StyleTable<u32>,
    pub(super) cell_styles: StyleTable<(CellFill, TableCellBorders)>,
}

impl OdtTableStyles {
    pub(super) fn new() -> Self {
        Self {
            col_widths: StyleTable::new(),
            cell_styles: StyleTable::new(),
        }
    }

    pub(super) fn write_automatic_styles(&self, out: &mut String) {
        for (idx, &twips) in self.col_widths.keys.iter().enumerate() {
            let _ = write!(
                out,
                "<style:style style:name=\"TC{}\" style:family=\"table-column\"><style:table-column-properties style:column-width=\"{:.2}pt\"/></style:style>",
                idx + 1,
                f64::from(twips) / 20.0
            );
        }
        for (idx, (fill, borders)) in self.cell_styles.keys.iter().enumerate() {
            let _ = write!(
                out,
                "<style:style style:name=\"TD{}\" style:family=\"table-cell\"><style:table-cell-properties",
                idx + 1
            );
            if !fill.is_none() {
                out.push_str(" fo:background-color=\"#");
                fill.write_hex(out);
                out.push('"');
            }
            if !borders.is_unspecified() {
                for (attr, edge) in [
                    ("fo:border-top", borders.top),
                    ("fo:border-right", borders.right),
                    ("fo:border-bottom", borders.bottom),
                    ("fo:border-left", borders.left),
                ] {
                    push_odt_border_attr(out, attr, edge);
                }
            }
            out.push_str("/></style:style>");
        }
    }
}

fn push_odt_border_attr(out: &mut String, attr: &str, edge: TableBorderEdge) {
    out.push(' ');
    out.push_str(attr);
    out.push_str("=\"");
    match edge.kind() {
        TableBorderKind::Unspecified => out.push_str("0.5pt solid #000000"),
        TableBorderKind::None => out.push_str("none"),
        kind => {
            let spec = match kind {
                TableBorderKind::Thin => "0.75pt solid #",
                TableBorderKind::Thick => "2.25pt solid #",
                TableBorderKind::Dashed => "0.75pt dashed #",
                TableBorderKind::Dotted => "0.75pt dotted #",
                TableBorderKind::Double => "2.25pt double #",
                TableBorderKind::Unspecified | TableBorderKind::None => unreachable!(),
            };
            out.push_str(spec);
            edge.write_hex(out);
        }
    }
    out.push('"');
}

fn push_odt_cell_content(body: &mut String, cell: &str, cell_links: &[TableCellLink]) {
    if cell_links.is_empty() {
        push_odt_text(body, cell);
        return;
    }
    let mut pos = 0usize;
    for link in cell_links {
        let (s, e) = (link.start as usize, link.end as usize);
        if pos < s {
            push_odt_text(body, &cell[pos..s]);
        }
        let _ = write!(
            body,
            "<text:a xlink:type=\"simple\" xlink:href=\"{}\">",
            XmlSanitizer::escape(&link.url)
        );
        push_odt_text(body, &cell[s..e]);
        body.push_str("</text:a>");
        pos = e;
    }
    if pos < cell.len() {
        push_odt_text(body, &cell[pos..]);
    }
}

pub(super) fn push_odt_table_with_style(
    body: &mut String,
    table: &RichTable,
    table_style: Option<&str>,
    table_styles: &mut OdtTableStyles,
    para_styles: &mut StyleTable<OdtParaKey>,
    text_styles: &mut StyleTable<OdtTextKey>,
    media: &mut MediaParts,
) {
    let spans = table.span_map();
    let links = table.validated_links();
    let styles = table.validated_cell_styles();
    let images = table.validated_cell_images();
    let cell_paras = table.validated_cell_paragraphs();
    let col_widths = table.validated_col_widths();
    let mut link_cursor = 0usize;
    let mut style_cursor = 0usize;
    let mut image_cursor = 0usize;
    let mut para_cursor = 0usize;
    let cols = table.column_count().max(1);
    if let Some(style_name) = table_style {
        let _ = write!(body, "<table:table table:style-name=\"{style_name}\">");
    } else {
        body.push_str("<table:table>");
    }
    if let Some(widths) = col_widths {
        let mut idx = 0usize;
        while idx < widths.len() {
            let w = widths[idx];
            let mut run = 1usize;
            while idx + run < widths.len() && widths[idx + run] == w {
                run += 1;
            }
            let style_id = table_styles.col_widths.intern(&w);
            if run > 1 {
                let _ = write!(
                    body,
                    "<table:table-column table:style-name=\"TC{style_id}\" table:number-columns-repeated=\"{run}\"/>"
                );
            } else {
                let _ = write!(
                    body,
                    "<table:table-column table:style-name=\"TC{style_id}\"/>"
                );
            }
            idx += run;
        }
    } else {
        let _ = write!(
            body,
            "<table:table-column table:number-columns-repeated=\"{cols}\"/>"
        );
    }
    let header_rows = (table.header_rows as usize).min(table.rows.len());
    for (r, row) in table.rows.iter().enumerate() {
        if r == 0 && header_rows > 0 {
            body.push_str("<table:table-header-rows>");
        }
        body.push_str("<table:table-row>");
        for (c, cell) in row.iter().enumerate() {
            match spans.as_ref().map_or(CellSpan::Plain, |m| m.at(r, c)) {
                CellSpan::Covered { .. } => body.push_str("<table:covered-table-cell/>"),
                CellSpan::Anchor { row_span, col_span } => {
                    let cl = slice_cell_links(&links, &mut link_cursor, r, c);
                    let st = next_cell_style(&styles, &mut style_cursor, r, c);
                    let ci = slice_cell_images(&images, &mut image_cursor, r, c);
                    let cp = slice_cell_paragraphs(&cell_paras, &mut para_cursor, r, c);
                    let _ = write!(
                        body,
                        "<table:table-cell table:number-columns-spanned=\"{col_span}\" table:number-rows-spanned=\"{row_span}\""
                    );
                    if let Some(key) = st {
                        let sid = table_styles.cell_styles.intern(&key);
                        let _ = write!(body, " table:style-name=\"TD{sid}\"");
                    }
                    body.push_str(" office:value-type=\"string\">");
                    push_odt_cell_body(body, cell, cl, ci, cp, para_styles, text_styles, media);
                    body.push_str("</table:table-cell>");
                }
                CellSpan::Plain => {
                    let cl = slice_cell_links(&links, &mut link_cursor, r, c);
                    let st = next_cell_style(&styles, &mut style_cursor, r, c);
                    let ci = slice_cell_images(&images, &mut image_cursor, r, c);
                    let cp = slice_cell_paragraphs(&cell_paras, &mut para_cursor, r, c);
                    body.push_str("<table:table-cell");
                    if let Some(key) = st {
                        let sid = table_styles.cell_styles.intern(&key);
                        let _ = write!(body, " table:style-name=\"TD{sid}\"");
                    }
                    body.push_str(" office:value-type=\"string\">");
                    push_odt_cell_body(body, cell, cl, ci, cp, para_styles, text_styles, media);
                    body.push_str("</table:table-cell>");
                }
            }
        }
        body.push_str("</table:table-row>");
        if header_rows > 0 && r + 1 == header_rows {
            body.push_str("</table:table-header-rows>");
        }
    }
    body.push_str("</table:table>");
}

fn push_odt_cell_paragraphs(
    body: &mut String,
    paras: &[RichCellParagraph],
    para_styles: &mut StyleTable<OdtParaKey>,
    text_styles: &mut StyleTable<OdtTextKey>,
) {
    for p in paras {
        let key = OdtParaKey {
            align: p.alignment,
            line_spacing: p.line_spacing,
            ..OdtParaKey::default()
        };
        if key == OdtParaKey::default() {
            body.push_str("<text:p text:style-name=\"TableCellP\">");
        } else {
            let pid = para_styles.intern(&key);
            let _ = write!(body, "<text:p text:style-name=\"P{pid}\">");
        }
        let mut cur_link: Option<&str> = None;
        for run in &p.runs {
            if run.text.is_empty() {
                continue;
            }
            let want_link = run.link.as_deref().and_then(safe_link_target);
            if cur_link.is_some() && cur_link != want_link {
                body.push_str("</text:a>");
                cur_link = None;
            }
            if cur_link != want_link {
                if let Some(url) = want_link {
                    let _ = write!(
                        body,
                        "<text:a xlink:type=\"simple\" xlink:href=\"{}\">",
                        XmlSanitizer::escape(url)
                    );
                    cur_link = Some(url);
                }
            }
            let tkey = odt_text_key(run);
            if odt_text_key_is_plain(&tkey) {
                push_odt_text(body, &run.text);
            } else {
                let tid = text_styles.intern(&tkey);
                let _ = write!(body, "<text:span text:style-name=\"T{tid}\">");
                push_odt_text(body, &run.text);
                body.push_str("</text:span>");
            }
        }
        if cur_link.is_some() {
            body.push_str("</text:a>");
        }
        body.push_str("</text:p>");
    }
}

#[expect(
    clippy::too_many_arguments,
    reason = "table cell writer takes borders and layout explicitly"
)]
fn push_odt_cell_body(
    body: &mut String,
    cell: &str,
    cell_links: &[TableCellLink],
    cell_images: &[&TableCellImage],
    cell_paras: Option<&[RichCellParagraph]>,
    para_styles: &mut StyleTable<OdtParaKey>,
    text_styles: &mut StyleTable<OdtTextKey>,
    media: &mut MediaParts,
) {
    if let Some(paras) = cell_paras.filter(|ps| !ps.is_empty()) {
        push_odt_cell_paragraphs(body, paras, para_styles, text_styles);
    } else if !cell.is_empty() || !cell_links.is_empty() || cell_images.is_empty() {
        body.push_str("<text:p text:style-name=\"TableCellP\">");
        push_odt_cell_content(body, cell, cell_links);
        body.push_str("</text:p>");
    }
    for ci in cell_images {
        let picture = media.add("Pictures", &ci.image);
        body.push_str(&odt_image_paragraph(
            &ci.image,
            picture.ordinal,
            &picture.path,
        ));
    }
}
