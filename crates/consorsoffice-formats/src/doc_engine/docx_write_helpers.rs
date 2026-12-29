//! Helper serializers for `doc_engine::docx_write`: run properties, notes/comments/revisions,
//! tables, and TOC/Index/Captions/Bibliography containers.

use std::collections::HashSet;
use std::fmt::Write as _;

use crate::rich_defaults::RichDefaults;
use crate::rich_document::{
    hex_to_highlight_name, safe_link_target, toc_bookmark_number, RichAlignment, RichBlock,
    RichDocument, RichLineSpacing, RichParagraph, RichRun, RichScript, RichToc, RichTocSource,
    MAX_PARA_SPACING_TWIPS, MAX_TOC_LEVEL,
};
use crate::rich_image_writers::{docx_image_paragraph, docx_image_relationship, MediaParts};
use crate::rich_link_writers::{docx_linked_run_properties, DocxLinks};
use crate::rich_notes::{
    is_deleted_run, RichNoteKind, RichRevision, RichRevisionKind, MAX_AUTHOR_BYTES, MAX_DATE_BYTES,
    MAX_NOTES_PER_DOCUMENT,
};
use crate::rich_page_frame::docx_field_run;
use crate::rich_table::{
    slice_cell_paragraphs, CellSpan, RichCellParagraph, RichTable, TableCellLink,
};
use crate::rich_table_style::{
    next_cell_style, slice_cell_images, CellFill, TableBorderKind, TableCellBorders, TableCellImage,
};
use crate::text_limits::truncate_utf8;
use crate::{ConsorsOfficeError, XmlSanitizer};

use super::consorsoffice_xml_limits;

/// Heading font sizes in half-points for levels 1..=6.
const HEADING_HALF_POINTS: [u32; 6] = [32, 28, 26, 24, 22, 22];

/// Heading font size in half-points for `level` (clamped to `1..=6`).
pub(crate) fn heading_half_points(level: u8) -> u32 {
    HEADING_HALF_POINTS[usize::from(level.clamp(1, 6)) - 1]
}

/// Converts line-spacing multiple percent (100 = single) to 240ths of a line.
#[inline]
pub(crate) fn line_spacing_240ths(percent: u16) -> u32 {
    (u32::from(percent) * 240 + 50) / 100
}

/// `w:line` and `w:lineRule` attributes for a paragraph's line spacing.
pub(crate) fn docx_line_attributes(spacing: RichLineSpacing) -> String {
    let (line, rule) = match spacing {
        RichLineSpacing::AtLeast(twips) => (u32::from(twips), "atLeast"),
        RichLineSpacing::Exact(twips) => (u32::from(twips), "exact"),
        other => (line_spacing_240ths(other.multiple_percent()), "auto"),
    };
    format!(" w:line=\"{line}\" w:lineRule=\"{rule}\"")
}

/// WordprocessingML `<w:spacing>` and `<w:ind>` for a paragraph.
pub(crate) fn docx_paragraph_layout(p: &RichParagraph) -> String {
    let mut xml = String::new();
    if p.space_before_twips.is_some() || p.space_after_twips.is_some() || p.line_spacing.is_some() {
        xml.push_str("<w:spacing");
        if let Some(before) = p.space_before_twips {
            let _ = write!(xml, " w:before=\"{}\"", before.min(MAX_PARA_SPACING_TWIPS));
        }
        if let Some(after) = p.space_after_twips {
            let _ = write!(xml, " w:after=\"{}\"", after.min(MAX_PARA_SPACING_TWIPS));
        }
        if let Some(spacing) = p.line_spacing {
            xml.push_str(&docx_line_attributes(spacing));
        }
        xml.push_str("/>");
    }
    if p.left_indent_twips.is_some()
        || p.right_indent_twips.is_some()
        || p.first_line_indent_twips.is_some()
    {
        xml.push_str("<w:ind");
        if let Some(left) = p.left_indent_twips {
            let _ = write!(xml, " w:left=\"{left}\"");
        }
        if let Some(right) = p.right_indent_twips {
            let _ = write!(xml, " w:right=\"{right}\"");
        }
        match p.first_line_indent_twips {
            Some(first) if first >= 0 => {
                let _ = write!(xml, " w:firstLine=\"{first}\"");
            }
            Some(hanging) => {
                let _ = write!(xml, " w:hanging=\"{}\"", hanging.unsigned_abs());
            }
            None => {}
        }
        xml.push_str("/>");
    }
    xml
}

/// `<w:rPr>…</w:rPr>` for a run, or empty string when plain.
pub(crate) fn docx_run_properties(run: &RichRun) -> String {
    let named_highlight = run.highlight.as_deref().and_then(hex_to_highlight_name);
    let mut xml = String::new();
    if run.font.is_some() || run.font_east_asia.is_some() {
        let escaped = |f: &Option<String>| f.as_deref().map(XmlSanitizer::escape);
        let (latin, east) = (
            escaped(&run.font),
            escaped(&run.font_east_asia).or_else(|| escaped(&run.font)),
        );
        let mut attrs = String::new();
        if let Some(f) = &latin {
            let _ = write!(attrs, " w:ascii=\"{f}\" w:hAnsi=\"{f}\"");
        }
        if let Some(f) = &east {
            let _ = write!(attrs, " w:eastAsia=\"{f}\"");
        }
        if let Some(f) = &latin {
            let _ = write!(attrs, " w:cs=\"{f}\"");
        }
        let _ = write!(xml, "<w:rFonts{attrs}/>");
    }
    if run.bold {
        xml.push_str("<w:b/>");
    }
    if run.italic {
        xml.push_str("<w:i/>");
    }
    xml.push_str(&run.advanced.fx.docx_caps());
    if run.advanced.fx.double_strike {
        xml.push_str("<w:dstrike/>");
    } else if run.strike {
        xml.push_str("<w:strike/>");
    }
    xml.push_str(run.advanced.docx_snap_xml());
    xml.push_str(run.advanced.fx.docx_vanish());
    if let Some(color) = run.color.as_deref() {
        let _ = write!(xml, "<w:color w:val=\"{color}\"/>");
    }
    if let Some(spacing) = run.letter_spacing_twips {
        let _ = write!(xml, "<w:spacing w:val=\"{spacing}\"/>");
    }
    xml.push_str(&run.advanced.docx_xml());
    if let Some(size) = run.size_half_pt {
        let _ = write!(xml, "<w:sz w:val=\"{size}\"/><w:szCs w:val=\"{size}\"/>");
    }
    if let Some(name) = named_highlight {
        let _ = write!(xml, "<w:highlight w:val=\"{name}\"/>");
    }
    if run.underline {
        xml.push_str(&run.advanced.fx.docx_underline());
    }
    if let (Some(fill), None) = (run.highlight.as_deref(), named_highlight) {
        let _ = write!(
            xml,
            "<w:shd w:val=\"clear\" w:color=\"auto\" w:fill=\"{fill}\"/>"
        );
    }
    match run.script {
        RichScript::Normal => {}
        RichScript::Superscript => xml.push_str("<w:vertAlign w:val=\"superscript\"/>"),
        RichScript::Subscript => xml.push_str("<w:vertAlign w:val=\"subscript\"/>"),
    }
    xml.push_str(&run.advanced.fx.docx_emphasis());
    xml.push_str(&run.advanced.open_type.docx_xml());
    xml.push_str(&run.advanced.fx.docx_w14_xml());
    if xml.is_empty() {
        xml
    } else {
        format!("<w:rPr>{xml}</w:rPr>")
    }
}

/// Emits `<w:t>` or `<w:delText>` segments inside `<w:r>`, splitting `\n` and `\t`.
pub(crate) fn push_docx_text_tagged(out: &mut String, text: &str, tag: &str) {
    for (l_idx, line) in text.split('\n').enumerate() {
        if l_idx > 0 {
            out.push_str("<w:br/>");
        }
        for (t_idx, seg) in line.split('\t').enumerate() {
            if t_idx > 0 {
                out.push_str("<w:tab/>");
            }
            if !seg.is_empty() {
                let _ = write!(out, "<{tag} xml:space=\"preserve\">");
                out.push_str(&XmlSanitizer::escape(seg));
                let _ = write!(out, "</{tag}>");
            }
        }
    }
}

pub(crate) fn push_docx_text(out: &mut String, text: &str) {
    push_docx_text_tagged(out, text, "w:t");
}

pub(super) fn docx_default_fonts(defaults: &RichDefaults) -> String {
    let mut attrs = String::new();
    if let Some(latin) = defaults.font.as_deref() {
        let f = XmlSanitizer::escape(latin);
        let _ = write!(attrs, " w:ascii=\"{f}\" w:hAnsi=\"{f}\"");
    }
    if let Some(asian) = defaults.east_asian_font.as_deref() {
        let _ = write!(attrs, " w:eastAsia=\"{}\"", XmlSanitizer::escape(asian));
    }
    format!("<w:rFonts{attrs} w:cs=\"Times New Roman\"/>")
}

pub(super) fn docx_default_paragraph(defaults: &RichDefaults) -> String {
    let jc = match defaults.alignment {
        Some(RichAlignment::Justify) => "<w:jc w:val=\"both\"/>",
        Some(RichAlignment::Distribute) => "<w:jc w:val=\"distribute\"/>",
        Some(RichAlignment::Center) => "<w:jc w:val=\"center\"/>",
        Some(RichAlignment::Right) => "<w:jc w:val=\"right\"/>",
        Some(RichAlignment::Left) | None => "",
    };
    let before = match defaults.space_before_twips {
        0 => String::new(),
        twips => format!(" w:before=\"{twips}\""),
    };
    format!(
        "<w:spacing{before} w:after=\"{}\" w:line=\"{}\" w:lineRule=\"auto\"/>{jc}",
        defaults.space_after_twips, defaults.line_240ths
    )
}

// ---------------------------------------------------------------- Notes, comments, revisions

const DOCX_FOOTNOTES_PART: &str = "word/footnotes.xml";
const DOCX_ENDNOTES_PART: &str = "word/endnotes.xml";
const DOCX_COMMENTS_PART: &str = "word/comments.xml";
const DOCX_FOOTNOTES_REL_ID: &str = "rIdFootnotes";
const DOCX_ENDNOTES_REL_ID: &str = "rIdEndnotes";
const DOCX_COMMENTS_REL_ID: &str = "rIdComments";
pub(crate) const DOCX_FOOTNOTES_REL_TYPE: &str =
    "http://schemas.openxmlformats.org/officeDocument/2006/relationships/footnotes";
pub(crate) const DOCX_ENDNOTES_REL_TYPE: &str =
    "http://schemas.openxmlformats.org/officeDocument/2006/relationships/endnotes";
pub(crate) const DOCX_COMMENTS_REL_TYPE: &str =
    "http://schemas.openxmlformats.org/officeDocument/2006/relationships/comments";
pub(crate) const DOCX_FOOTNOTES_CT: &str =
    "application/vnd.openxmlformats-officedocument.wordprocessingml.footnotes+xml";
pub(crate) const DOCX_ENDNOTES_CT: &str =
    "application/vnd.openxmlformats-officedocument.wordprocessingml.endnotes+xml";
pub(crate) const DOCX_COMMENTS_CT: &str =
    "application/vnd.openxmlformats-officedocument.wordprocessingml.comments+xml";

pub(super) struct DocxNoteParts {
    pub(super) entries: Vec<(String, Vec<u8>)>,
    pub(super) relationships: String,
    pub(super) content_types: String,
}

fn validate_part_xml(xml: &str) -> Result<(), ConsorsOfficeError> {
    XmlSanitizer::validate_safe_xml(xml)?;
    docx4_xml::parse_xml_bytes(xml.as_bytes(), &consorsoffice_xml_limits())
        .map(|_| ())
        .map_err(super::map_xml_error)
}

pub(crate) fn build_docx_notes_xml(
    root: &str,
    item_tag: &str,
    ref_tag: &str,
    notes: &[(u32, String)],
) -> String {
    let mut xml = format!(
        concat!(
            "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>",
            "<{root} xmlns:w=\"http://schemas.openxmlformats.org/wordprocessingml/2006/main\">",
            "<{item_tag} w:type=\"separator\" w:id=\"-1\"><w:p><w:r><w:separator/></w:r></w:p></{item_tag}>",
            "<{item_tag} w:type=\"continuationSeparator\" w:id=\"0\"><w:p><w:r><w:continuationSeparator/></w:r></w:p></{item_tag}>"
        ),
        root = root,
        item_tag = item_tag,
    );
    for (id, text) in notes {
        let _ = write!(
            xml,
            "<{item_tag} w:id=\"{id}\"><w:p><w:r><w:rPr><w:vertAlign w:val=\"superscript\"/></w:rPr><{ref_tag}/></w:r><w:r>"
        );
        let with_space = format!(" {text}");
        push_docx_text_tagged(&mut xml, &with_space, "w:t");
        let _ = write!(xml, "</w:r></w:p></{item_tag}>");
    }
    let _ = write!(xml, "</{root}>");
    xml
}

pub(crate) fn build_docx_comments_xml(doc: &RichDocument) -> Option<String> {
    let comments = doc.validated_comments();
    if comments.is_empty() {
        return None;
    }
    let mut xml = String::from(concat!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>",
        "<w:comments xmlns:w=\"http://schemas.openxmlformats.org/wordprocessingml/2006/main\">"
    ));
    for c in comments {
        let author = XmlSanitizer::escape(&c.author);
        let date = XmlSanitizer::escape(&c.date);
        let _ = write!(
            xml,
            "<w:comment w:id=\"{}\" w:author=\"{author}\" w:date=\"{date}\"><w:p><w:r>",
            c.id
        );
        if c.text.is_empty() {
            xml.push_str("<w:t/>");
        } else {
            push_docx_text_tagged(&mut xml, &c.text, "w:t");
        }
        xml.push_str("</w:r></w:p></w:comment>");
    }
    xml.push_str("</w:comments>");
    Some(xml)
}

pub(super) fn build_docx_note_parts(
    doc: &RichDocument,
) -> Result<DocxNoteParts, ConsorsOfficeError> {
    let mut parts = DocxNoteParts {
        entries: Vec::new(),
        relationships: String::new(),
        content_types: String::new(),
    };
    let validated = doc.validated_notes();
    let mut seen: HashSet<(RichNoteKind, u32)> = HashSet::with_capacity(validated.len());
    let mut footnotes: Vec<(u32, String)> = Vec::new();
    let mut endnotes: Vec<(u32, String)> = Vec::new();
    for n in validated {
        if n.id == 0 {
            continue;
        }
        seen.insert((n.kind, n.id));
        match n.kind {
            RichNoteKind::Footnote => footnotes.push((n.id, n.text)),
            RichNoteKind::Endnote => endnotes.push((n.id, n.text)),
        }
    }
    for block in &doc.blocks {
        let RichBlock::Paragraph(p) = block else {
            continue;
        };
        for run in &p.runs {
            if let Some((kind, id)) = run.note_ref {
                if id > 0 && seen.len() < MAX_NOTES_PER_DOCUMENT && seen.insert((kind, id)) {
                    match kind {
                        RichNoteKind::Footnote => footnotes.push((id, String::new())),
                        RichNoteKind::Endnote => endnotes.push((id, String::new())),
                    }
                }
            }
        }
    }
    if !footnotes.is_empty() {
        let xml = build_docx_notes_xml("w:footnotes", "w:footnote", "w:footnoteRef", &footnotes);
        validate_part_xml(&xml)?;
        parts
            .entries
            .push((DOCX_FOOTNOTES_PART.to_string(), xml.into_bytes()));
        let _ = write!(
            parts.relationships,
            "<Relationship Id=\"{DOCX_FOOTNOTES_REL_ID}\" Type=\"{DOCX_FOOTNOTES_REL_TYPE}\" Target=\"footnotes.xml\"/>"
        );
        let _ = write!(
            parts.content_types,
            "<Override PartName=\"/{DOCX_FOOTNOTES_PART}\" ContentType=\"{DOCX_FOOTNOTES_CT}\"/>"
        );
    }
    if !endnotes.is_empty() {
        let xml = build_docx_notes_xml("w:endnotes", "w:endnote", "w:endnoteRef", &endnotes);
        validate_part_xml(&xml)?;
        parts
            .entries
            .push((DOCX_ENDNOTES_PART.to_string(), xml.into_bytes()));
        let _ = write!(
            parts.relationships,
            "<Relationship Id=\"{DOCX_ENDNOTES_REL_ID}\" Type=\"{DOCX_ENDNOTES_REL_TYPE}\" Target=\"endnotes.xml\"/>"
        );
        let _ = write!(
            parts.content_types,
            "<Override PartName=\"/{DOCX_ENDNOTES_PART}\" ContentType=\"{DOCX_ENDNOTES_CT}\"/>"
        );
    }
    if let Some(xml) = build_docx_comments_xml(doc) {
        validate_part_xml(&xml)?;
        parts
            .entries
            .push((DOCX_COMMENTS_PART.to_string(), xml.into_bytes()));
        let _ = write!(
            parts.relationships,
            "<Relationship Id=\"{DOCX_COMMENTS_REL_ID}\" Type=\"{DOCX_COMMENTS_REL_TYPE}\" Target=\"comments.xml\"/>"
        );
        let _ = write!(
            parts.content_types,
            "<Override PartName=\"/{DOCX_COMMENTS_PART}\" ContentType=\"{DOCX_COMMENTS_CT}\"/>"
        );
    }
    Ok(parts)
}

fn close_revision(out: &mut String, open_rev: &mut Option<&RichRevision>) {
    if let Some(rev) = open_rev.take() {
        out.push_str(match rev.kind {
            RichRevisionKind::Insert => "</w:ins>",
            RichRevisionKind::Delete => "</w:del>",
        });
    }
}

fn push_field_begin(out: &mut String, code: &str) {
    let _ = write!(
        out,
        "<w:r><w:fldChar w:fldCharType=\"begin\"/></w:r><w:r><w:instrText xml:space=\"preserve\"> {} </w:instrText></w:r><w:r><w:fldChar w:fldCharType=\"separate\"/></w:r>",
        XmlSanitizer::escape(code)
    );
}

fn close_field(out: &mut String, open_field: &mut Option<&str>) {
    if open_field.take().is_some() {
        out.push_str("<w:r><w:fldChar w:fldCharType=\"end\"/></w:r>");
    }
}

fn close_comment(out: &mut String, open_comment: &mut Option<u32>) {
    if let Some(cid) = open_comment.take() {
        let _ = write!(
            out,
            "<w:commentRangeEnd w:id=\"{cid}\"/><w:r><w:rPr><w:vertAlign w:val=\"superscript\"/></w:rPr><w:commentReference w:id=\"{cid}\"/></w:r>"
        );
    }
}

pub(super) struct DocxPermTracker<'a> {
    exceptions: &'a [crate::RichEditException],
    cursor: u32,
    open: Vec<usize>,
}

impl<'a> DocxPermTracker<'a> {
    pub(super) fn new(exceptions: &'a [crate::RichEditException]) -> Self {
        Self {
            exceptions,
            cursor: 0,
            open: Vec::new(),
        }
    }

    pub(super) fn is_active(&self) -> bool {
        !self.exceptions.is_empty()
    }

    pub(super) fn touches_span(&self, span_len: u32) -> bool {
        if self.exceptions.is_empty() {
            return false;
        }
        let end = self.cursor.saturating_add(span_len);
        !self.open.is_empty()
            || self
                .exceptions
                .iter()
                .any(|ex| ex.from < end && ex.to > self.cursor)
    }

    pub(super) fn advance(&mut self, span_len: u32) {
        self.cursor = self.cursor.saturating_add(span_len);
    }

    pub(super) fn emit_starts_at_cursor(&mut self, out: &mut String) {
        for (idx, ex) in self.exceptions.iter().enumerate() {
            if ex.from == self.cursor && !self.open.contains(&idx) {
                out.push_str(&ex.perm_start_xml(idx));
                self.open.push(idx);
            }
        }
    }

    pub(super) fn emit_ends_at_cursor(&mut self, out: &mut String) {
        let mut i = self.open.len();
        while i > 0 {
            i -= 1;
            let idx = self.open[i];
            if self.exceptions[idx].to <= self.cursor {
                out.push_str(&crate::RichEditException::perm_end_xml(idx));
                self.open.remove(i);
            }
        }
    }

    pub(super) fn close_all(&mut self, out: &mut String) {
        while let Some(idx) = self.open.pop() {
            out.push_str(&crate::RichEditException::perm_end_xml(idx));
        }
    }

    fn split_points_for(&self, utf16_len: u32) -> Vec<u32> {
        let start = self.cursor;
        let end = start.saturating_add(utf16_len);
        let mut pts = Vec::new();
        for ex in self.exceptions {
            if ex.from > start && ex.from < end {
                pts.push(ex.from - start);
            }
            if ex.to > start && ex.to < end {
                pts.push(ex.to - start);
            }
        }
        pts.sort_unstable();
        pts.dedup();
        pts
    }
}

pub(super) fn utf16_len(text: &str) -> u32 {
    u32::try_from(text.encode_utf16().count()).unwrap_or(u32::MAX)
}

pub(super) fn paragraph_utf16_len(p: &RichParagraph) -> u32 {
    p.runs.iter().fold(0u32, |acc, r| {
        if r.note_ref.is_some() || r.field.is_some() || r.math.is_some() || r.form_control.is_some()
        {
            acc
        } else {
            acc.saturating_add(utf16_len(&r.text))
        }
    })
}

pub(super) fn table_utf16_len(table: &RichTable) -> u32 {
    let cell_paras = table.validated_cell_paragraphs();
    let mut para_cursor = 0usize;
    let mut total = 0u32;
    for (r, row) in table.rows.iter().enumerate() {
        for (c, cell) in row.iter().enumerate() {
            let target = (r as u32, c as u32);
            while para_cursor < cell_paras.len()
                && (cell_paras[para_cursor].row, cell_paras[para_cursor].col) < target
            {
                para_cursor += 1;
            }
            if para_cursor < cell_paras.len()
                && (cell_paras[para_cursor].row, cell_paras[para_cursor].col) == target
            {
                for p in &cell_paras[para_cursor].paragraphs {
                    for run in &p.runs {
                        total = total.saturating_add(utf16_len(&run.text));
                    }
                }
                para_cursor += 1;
            } else {
                total = total.saturating_add(utf16_len(cell));
            }
        }
    }
    total
}

fn slice_utf16_segments<'a>(text: &'a str, utf16_cuts: &[u32]) -> Vec<&'a str> {
    if utf16_cuts.is_empty() {
        return vec![text];
    }
    let mut byte_cuts = Vec::with_capacity(utf16_cuts.len());
    let mut cut_idx = 0usize;
    let mut u16_pos = 0u32;
    for (byte_idx, ch) in text.char_indices() {
        while cut_idx < utf16_cuts.len() && u16_pos >= utf16_cuts[cut_idx] {
            byte_cuts.push(byte_idx);
            cut_idx += 1;
        }
        if cut_idx >= utf16_cuts.len() {
            break;
        }
        u16_pos = u16_pos.saturating_add(ch.len_utf16() as u32);
    }
    let mut out = Vec::with_capacity(byte_cuts.len() + 1);
    let mut prev = 0usize;
    for cut in byte_cuts {
        if cut > prev && cut < text.len() {
            out.push(&text[prev..cut]);
            prev = cut;
        }
    }
    if prev < text.len() {
        out.push(&text[prev..]);
    }
    out
}

pub(super) fn push_docx_paragraph_runs_with_perm(
    out: &mut String,
    p: &RichParagraph,
    links: &mut DocxLinks,
    mut perm: Option<&mut DocxPermTracker<'_>>,
) {
    let mut cur_comment: Option<u32> = None;
    let mut cur_rev: Option<&RichRevision> = None;
    let mut cur_link: Option<&str> = None;
    let mut cur_field: Option<&str> = None;

    for run in p.runs.iter().filter(|r| {
        !r.text.is_empty()
            || r.field.is_some()
            || r.field_code.is_some()
            || r.note_ref.is_some()
            || r.comment_id.is_some()
            || r.bookmark_start.is_some()
            || r.bookmark_end.is_some()
            || r.math.is_some()
            || r.form_control.is_some()
            || r.break_clear_all
    }) {
        let want_comment = run.comment_id;
        let want_rev = run.revision.as_ref();
        let want_link = run.link.as_deref().and_then(safe_link_target);

        if cur_rev.is_some()
            && (cur_rev != want_rev || cur_link != want_link || cur_comment != want_comment)
        {
            close_revision(out, &mut cur_rev);
        }
        if cur_link.is_some() && (cur_link != want_link || cur_comment != want_comment) {
            out.push_str("</w:hyperlink>");
            cur_link = None;
        }
        if cur_comment != want_comment {
            close_comment(out, &mut cur_comment);
            if let Some(cid) = want_comment {
                let _ = write!(out, "<w:commentRangeStart w:id=\"{cid}\"/>");
                cur_comment = Some(cid);
            }
        }
        if cur_link != want_link {
            if let Some(url) = want_link {
                match url.strip_prefix('#') {
                    Some(anchor) => {
                        let _ = write!(
                            out,
                            "<w:hyperlink w:anchor=\"{}\" w:history=\"1\">",
                            XmlSanitizer::escape(anchor)
                        );
                    }
                    None => {
                        let _ = write!(
                            out,
                            "<w:hyperlink r:id=\"{}\" w:history=\"1\">",
                            links.rel_id(url)
                        );
                    }
                }
                cur_link = Some(url);
            }
        }
        if cur_rev != want_rev {
            if let Some(rev) = want_rev {
                let tag = match rev.kind {
                    RichRevisionKind::Insert => "w:ins",
                    RichRevisionKind::Delete => "w:del",
                };
                let author = XmlSanitizer::escape(&truncate_utf8(&rev.author, MAX_AUTHOR_BYTES));
                let date = XmlSanitizer::escape(&truncate_utf8(&rev.date, MAX_DATE_BYTES));
                let rev_id = links.resolve_revision_id(rev.id);
                let _ = write!(
                    out,
                    "<{tag} w:id=\"{rev_id}\" w:author=\"{author}\" w:date=\"{date}\">"
                );
                cur_rev = Some(rev);
            }
        }

        let want_field = run.field_code.as_deref();
        if cur_field != want_field {
            close_field(out, &mut cur_field);
            if let Some(code) = want_field {
                push_field_begin(out, code);
                cur_field = Some(code);
            }
        }
        if let Some((id, name)) = run
            .bookmark_start
            .as_deref()
            .and_then(|name| links.start_bookmark(name).map(|id| (id, name)))
        {
            let _ = write!(
                out,
                "<w:bookmarkStart w:id=\"{id}\" w:name=\"{}\"/>",
                XmlSanitizer::escape(name)
            );
        }
        let bookmark_end = run
            .bookmark_end
            .as_deref()
            .and_then(|name| links.bookmark_id(name));

        if let Some((kind, id)) = run.note_ref {
            let tag = match kind {
                RichNoteKind::Footnote => "w:footnoteReference",
                RichNoteKind::Endnote => "w:endnoteReference",
            };
            let _ = write!(
                out,
                "<w:r><w:rPr><w:vertAlign w:val=\"superscript\"/></w:rPr><{tag} w:id=\"{id}\"/></w:r>"
            );
        } else if let Some(field) = run.field {
            out.push_str(&docx_field_run(field, &docx_run_properties(run)));
        } else if let Some(math) = &run.math {
            out.push_str(math);
        } else if let Some(fc) = &run.form_control {
            crate::rich_form_controls::push_docx_form_control(out, fc);
        } else if run.break_clear_all {
            let properties = docx_run_properties(run);
            let text_tag = if is_deleted_run(run) {
                "w:delText"
            } else {
                "w:t"
            };
            out.push_str("<w:r>");
            out.push_str(&if cur_link.is_some() {
                docx_linked_run_properties(&properties)
            } else {
                properties
            });
            if run.text == "\n" || run.text.is_empty() {
                out.push_str("<w:br w:type=\"textWrapping\" w:clear=\"all\"/>");
            } else if let Some((before, after)) = run.text.split_once('\n') {
                if !before.is_empty() {
                    push_docx_text_tagged(out, before, text_tag);
                }
                out.push_str("<w:br w:type=\"textWrapping\" w:clear=\"all\"/>");
                if !after.is_empty() {
                    push_docx_text_tagged(out, after, text_tag);
                }
            } else {
                push_docx_text_tagged(out, &run.text, text_tag);
                out.push_str("<w:br w:type=\"textWrapping\" w:clear=\"all\"/>");
            }
            out.push_str("</w:r>");
        } else if !run.text.is_empty() {
            let properties = docx_run_properties(run);
            let run_props = if cur_link.is_some() {
                docx_linked_run_properties(&properties)
            } else {
                properties
            };
            let text_tag = if is_deleted_run(run) {
                "w:delText"
            } else {
                "w:t"
            };
            if let Some(tracker) = perm.as_deref_mut().filter(|t| t.is_active()) {
                let len = utf16_len(&run.text);
                let cuts = tracker.split_points_for(len);
                for segment in slice_utf16_segments(&run.text, &cuts) {
                    tracker.emit_starts_at_cursor(out);
                    out.push_str("<w:r>");
                    out.push_str(&run_props);
                    push_docx_text_tagged(out, segment, text_tag);
                    out.push_str("</w:r>");
                    tracker.advance(utf16_len(segment));
                    tracker.emit_ends_at_cursor(out);
                }
            } else {
                out.push_str("<w:r>");
                out.push_str(&run_props);
                push_docx_text_tagged(out, &run.text, text_tag);
                out.push_str("</w:r>");
            }
        }
        if let Some(id) = bookmark_end {
            let _ = write!(out, "<w:bookmarkEnd w:id=\"{id}\"/>");
        }
    }

    close_field(out, &mut cur_field);
    close_revision(out, &mut cur_rev);
    if cur_link.is_some() {
        out.push_str("</w:hyperlink>");
    }
    close_comment(out, &mut cur_comment);
}

// ---------------------------------------------------------------- Tables

const DOCX_TABLE_CELL_PPR: &str =
    "<w:pPr><w:spacing w:after=\"0\" w:line=\"240\" w:lineRule=\"auto\"/><w:jc w:val=\"left\"/></w:pPr>";

pub(super) struct DocxTableContext<'a> {
    pub(super) links: &'a mut DocxLinks,
    pub(super) media: &'a mut MediaParts,
    pub(super) image_rels: &'a mut String,
    pub(super) first_image_rel: usize,
    pub(super) media_dir: &'a str,
    pub(super) text_width_twips: usize,
    pub(super) preservation_ctx: Option<&'a crate::docx_lossless::DocxPreservationContext<'a>>,
    pub(super) seen_para_ids: &'a mut HashSet<String>,
}

pub(crate) fn slice_cell_links<'a>(
    links: &'a [TableCellLink],
    cursor: &mut usize,
    row: usize,
    col: usize,
) -> &'a [TableCellLink] {
    let target = (row as u32, col as u32);
    while *cursor < links.len() && (links[*cursor].row, links[*cursor].col) < target {
        *cursor += 1;
    }
    let start = *cursor;
    while *cursor < links.len() && (links[*cursor].row, links[*cursor].col) == target {
        *cursor += 1;
    }
    &links[start..*cursor]
}

fn push_docx_tc_borders(out: &mut String, borders: TableCellBorders) {
    out.push_str("<w:tcBorders>");
    for (tag, edge) in [
        ("w:top", borders.top),
        ("w:left", borders.left),
        ("w:bottom", borders.bottom),
        ("w:right", borders.right),
    ] {
        match edge.kind() {
            TableBorderKind::Unspecified => {}
            TableBorderKind::None => {
                let _ = write!(out, "<{tag} w:val=\"nil\"/>");
            }
            kind => {
                let (val, sz) = match kind {
                    TableBorderKind::Thin => ("single", "4"),
                    TableBorderKind::Thick => ("single", "12"),
                    TableBorderKind::Dashed => ("dashed", "6"),
                    TableBorderKind::Dotted => ("dotted", "6"),
                    TableBorderKind::Double => ("double", "6"),
                    TableBorderKind::Unspecified | TableBorderKind::None => unreachable!(),
                };
                let _ = write!(
                    out,
                    "<{tag} w:val=\"{val}\" w:sz=\"{sz}\" w:space=\"0\" w:color=\""
                );
                edge.write_hex(out);
                out.push_str("\"/>");
            }
        }
    }
    out.push_str("</w:tcBorders>");
}

fn push_docx_cell_paragraphs(out: &mut String, paras: &[RichCellParagraph], links: &mut DocxLinks) {
    for p in paras {
        out.push_str("<w:p><w:pPr>");
        let line = docx_line_attributes(p.line_spacing.unwrap_or(RichLineSpacing::Multiple(100)));
        let _ = write!(out, "<w:spacing w:after=\"0\"{line}/>");
        let jc = match p.alignment.unwrap_or(RichAlignment::Left) {
            RichAlignment::Left => "left",
            RichAlignment::Center => "center",
            RichAlignment::Right => "right",
            RichAlignment::Justify => "both",
            RichAlignment::Distribute => "distribute",
        };
        let _ = write!(out, "<w:jc w:val=\"{jc}\"/></w:pPr>");
        let mut cur_link: Option<&str> = None;
        for run in &p.runs {
            if run.text.is_empty() {
                continue;
            }
            let want_link = run.link.as_deref().and_then(safe_link_target);
            if cur_link.is_some() && cur_link != want_link {
                out.push_str("</w:hyperlink>");
                cur_link = None;
            }
            if cur_link != want_link {
                if let Some(url) = want_link {
                    match url.strip_prefix('#') {
                        Some(anchor) => {
                            let _ = write!(
                                out,
                                "<w:hyperlink w:anchor=\"{}\" w:history=\"1\">",
                                XmlSanitizer::escape(anchor)
                            );
                        }
                        None => {
                            let _ = write!(
                                out,
                                "<w:hyperlink r:id=\"{}\" w:history=\"1\">",
                                links.rel_id(url)
                            );
                        }
                    }
                    cur_link = Some(url);
                }
            }
            let props = docx_run_properties(run);
            out.push_str("<w:r>");
            out.push_str(&if cur_link.is_some() {
                docx_linked_run_properties(&props)
            } else {
                props
            });
            push_docx_text(out, &run.text);
            out.push_str("</w:r>");
        }
        if cur_link.is_some() {
            out.push_str("</w:hyperlink>");
        }
        out.push_str("</w:p>");
    }
}

#[expect(
    clippy::too_many_arguments,
    reason = "single-pass DOCX table cell writer takes layout, style, link, and image slices"
)]
fn push_docx_cell(
    out: &mut String,
    tc_w: Option<u32>,
    col_span: u32,
    v_merge: Option<&str>,
    cell_style: Option<(CellFill, TableCellBorders)>,
    text: &str,
    cell_links: &[TableCellLink],
    cell_images: &[&TableCellImage],
    cell_paras: Option<&[RichCellParagraph]>,
    ctx: &mut DocxTableContext<'_>,
) {
    out.push_str("<w:tc>");
    let has_borders = cell_style.is_some_and(|(_, b)| !b.is_unspecified());
    let has_fill = cell_style.is_some_and(|(f, _)| !f.is_none());
    if tc_w.is_some() || col_span > 1 || v_merge.is_some() || has_borders || has_fill {
        out.push_str("<w:tcPr>");
        if let Some(w) = tc_w {
            let _ = write!(out, "<w:tcW w:w=\"{w}\" w:type=\"dxa\"/>");
        }
        if col_span > 1 {
            let _ = write!(out, "<w:gridSpan w:val=\"{col_span}\"/>");
        }
        match v_merge {
            Some("restart") => out.push_str("<w:vMerge w:val=\"restart\"/>"),
            Some(_) => out.push_str("<w:vMerge/>"),
            None => {}
        }
        if let Some((_, borders)) = cell_style.filter(|(_, b)| !b.is_unspecified()) {
            push_docx_tc_borders(out, borders);
        }
        if let Some((fill, _)) = cell_style.filter(|(f, _)| !f.is_none()) {
            out.push_str("<w:shd w:val=\"clear\" w:color=\"auto\" w:fill=\"");
            fill.write_hex(out);
            out.push_str("\"/>");
        }
        out.push_str("</w:tcPr>");
    }
    if let Some(paras) = cell_paras.filter(|ps| !ps.is_empty()) {
        push_docx_cell_paragraphs(out, paras, ctx.links);
    } else if !text.is_empty() || !cell_links.is_empty() || cell_images.is_empty() {
        out.push_str("<w:p>");
        out.push_str(DOCX_TABLE_CELL_PPR);
        if cell_links.is_empty() {
            out.push_str("<w:r>");
            push_docx_text(out, text);
            out.push_str("</w:r>");
        } else {
            let mut pos = 0usize;
            for link in cell_links {
                let (s, e) = (link.start as usize, link.end as usize);
                if pos < s {
                    out.push_str("<w:r>");
                    push_docx_text(out, &text[pos..s]);
                    out.push_str("</w:r>");
                }
                match link.url.strip_prefix('#') {
                    Some(anchor) => {
                        let _ = write!(
                            out,
                            "<w:hyperlink w:anchor=\"{}\" w:history=\"1\">",
                            XmlSanitizer::escape(anchor)
                        );
                    }
                    None => {
                        let _ = write!(
                            out,
                            "<w:hyperlink r:id=\"{}\" w:history=\"1\">",
                            ctx.links.rel_id(&link.url)
                        );
                    }
                }
                out.push_str("<w:r><w:rPr><w:rStyle w:val=\"Hyperlink\"/></w:rPr>");
                push_docx_text(out, &text[s..e]);
                out.push_str("</w:r></w:hyperlink>");
                pos = e;
            }
            if pos < text.len() {
                out.push_str("<w:r>");
                push_docx_text(out, &text[pos..]);
                out.push_str("</w:r>");
            }
        }
        out.push_str("</w:p>");
    }
    for ci in cell_images {
        let picture = ctx.media.add(ctx.media_dir, &ci.image);
        let rel_id = ctx.links.image_rel_id(picture.part, ctx.first_image_rel);
        let drawing_id = ctx.links.alloc_doc_pr_id(picture.ordinal);
        if picture.first_use {
            let target = picture.path.strip_prefix("word/").unwrap_or(&picture.path);
            ctx.image_rels
                .push_str(&docx_image_relationship(&rel_id, target));
        }
        out.push_str(&docx_image_paragraph(&ci.image, drawing_id, &rel_id));
    }
    out.push_str("</w:tc>");
}

fn spanned_width_twips(col_widths: Option<&[u32]>, col: usize, col_span: u32) -> Option<u32> {
    let widths = col_widths?;
    let end = col.checked_add(col_span as usize)?;
    widths
        .get(col..end)
        .map(|slice| slice.iter().copied().fold(0u32, u32::saturating_add))
}

pub(super) fn push_docx_table(out: &mut String, table: &RichTable, ctx: &mut DocxTableContext<'_>) {
    if let Some(preserved) = table.source_xml.as_ref() {
        if let Some(patched) = crate::docx_patcher::patch_docx_table_xml(
            preserved,
            table,
            ctx.preservation_ctx,
            ctx.seen_para_ids,
        ) {
            out.push_str(&patched);
            return;
        }
    }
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
    out.push_str("<w:tbl>");
    crate::ooxml_shared_parts::push_docx_table_properties_with_widths_for_page(
        out,
        &table.rows,
        col_widths.as_deref(),
        ctx.text_width_twips,
    );
    for (r, row) in table.rows.iter().enumerate() {
        out.push_str(if (r as u32) < table.header_rows {
            "<w:tr><w:trPr><w:tblHeader/></w:trPr>"
        } else {
            "<w:tr>"
        });
        let mut c = 0;
        while c < row.len() {
            let state = spans.as_ref().map_or(CellSpan::Plain, |m| m.at(r, c));
            match state {
                CellSpan::Plain => {
                    let tc_w = spanned_width_twips(col_widths.as_deref(), c, 1);
                    let cl = slice_cell_links(&links, &mut link_cursor, r, c);
                    let st = next_cell_style(&styles, &mut style_cursor, r, c);
                    let ci = slice_cell_images(&images, &mut image_cursor, r, c);
                    let cp = slice_cell_paragraphs(&cell_paras, &mut para_cursor, r, c);
                    push_docx_cell(out, tc_w, 1, None, st, &row[c], cl, ci, cp, ctx);
                }
                CellSpan::Anchor { row_span, col_span } => {
                    let v_merge = (row_span > 1).then_some("restart");
                    let tc_w = spanned_width_twips(col_widths.as_deref(), c, col_span);
                    let cl = slice_cell_links(&links, &mut link_cursor, r, c);
                    let st = next_cell_style(&styles, &mut style_cursor, r, c);
                    let ci = slice_cell_images(&images, &mut image_cursor, r, c);
                    let cp = slice_cell_paragraphs(&cell_paras, &mut para_cursor, r, c);
                    push_docx_cell(out, tc_w, col_span, v_merge, st, &row[c], cl, ci, cp, ctx);
                    c += col_span as usize - 1;
                }
                CellSpan::Covered {
                    row_offset,
                    col_offset,
                } => {
                    let anchor = spans
                        .as_ref()
                        .map(|m| m.at(r - row_offset as usize, c - col_offset as usize));
                    if let (0, Some(CellSpan::Anchor { col_span, .. })) = (col_offset, anchor) {
                        let tc_w = spanned_width_twips(col_widths.as_deref(), c, col_span);
                        push_docx_cell(
                            out,
                            tc_w,
                            col_span,
                            Some("continue"),
                            None,
                            "",
                            &[],
                            &[],
                            None,
                            ctx,
                        );
                        c += col_span as usize - 1;
                    }
                }
            }
            c += 1;
        }
        out.push_str("</w:tr>");
    }
    out.push_str("</w:tbl>");
}

// ---------------------------------------------------------------- Generated TOC / Index / Captions

const TOC_INDENT_TWIPS: u32 = 220;
const DOCX_TOC_OPEN: &str = "<w:sdt><w:sdtPr><w:docPartObj><w:docPartGallery w:val=\"Table of Contents\"/><w:docPartUnique/></w:docPartObj></w:sdtPr><w:sdtContent>";
const DOCX_BIB_OPEN: &str = "<w:sdt><w:sdtPr><w:docPartObj><w:docPartGallery w:val=\"Bibliographies\"/><w:docPartUnique/></w:docPartObj></w:sdtPr><w:sdtContent>";
const DOCX_TOC_CLOSE: &str = "</w:sdtContent></w:sdt>";
const DOCX_FIELD_END: &str = "<w:r><w:fldChar w:fldCharType=\"end\"/></w:r>";
const DOCX_TAB_POS_TWIPS: u32 = 9026;

pub(super) fn is_toc_block(block: &RichBlock) -> bool {
    matches!(block, RichBlock::Paragraph(p) if p.toc.is_some())
}

pub(super) struct TocShape {
    levels: u8,
    dots: Option<bool>,
    source: RichTocSource,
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
        source: source.clone(),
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

fn entry_source(block: Option<&RichBlock>) -> Option<&RichTocSource> {
    match block {
        Some(RichBlock::Paragraph(p))
            if matches!(p.toc, Some(RichToc::Entry(_) | RichToc::Group)) =>
        {
            Some(p.block_source())
        }
        _ => None,
    }
}

fn continues_field(blocks: &[RichBlock], index: usize, other: Option<&RichBlock>) -> bool {
    entry_source(other).is_some() && entry_source(other) == entry_source(blocks.get(index))
}

fn docx_field_begin(shape: &TocShape) -> String {
    let levels = shape.levels;
    let no_pages = if shape.dots.is_none() { " \\n" } else { "" };
    let instruction = shape
        .source
        .instruction(shape.dots.is_none())
        .unwrap_or_else(|| format!(" TOC \\o \"1-{levels}\" \\h{no_pages} "));
    let instruction = instruction
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;");
    format!(
        "<w:r><w:fldChar w:fldCharType=\"begin\"/></w:r><w:r><w:instrText xml:space=\"preserve\">{instruction}</w:instrText></w:r><w:r><w:fldChar w:fldCharType=\"separate\"/></w:r>"
    )
}

pub(super) fn docx_field_edges_cached(
    blocks: &[RichBlock],
    index: usize,
    cache: &mut Option<TocShape>,
) -> (String, &'static str) {
    if entry_source(blocks.get(index)).is_none() {
        *cache = None;
        return (String::new(), "");
    }
    let first = index == 0 || !continues_field(blocks, index, blocks.get(index - 1));
    let last = !continues_field(blocks, index, blocks.get(index + 1));
    let begin = if first {
        let shape = cache.get_or_insert_with(|| shape_from(blocks, index));
        docx_field_begin(shape)
    } else {
        String::new()
    };
    if last {
        *cache = None;
        (begin, DOCX_FIELD_END)
    } else {
        (begin, "")
    }
}

pub(super) fn docx_toc_tabs(p: &RichParagraph) -> String {
    match (p.toc, p.toc_page) {
        (Some(RichToc::Entry(_)), Some(_)) => format!(
            "<w:tabs><w:tab w:val=\"right\" w:leader=\"{}\" w:pos=\"{DOCX_TAB_POS_TWIPS}\"/></w:tabs>",
            if p.toc_dots { "dot" } else { "none" }
        ),
        (Some(RichToc::Entry(_)), None)
            if matches!(
                p.block_source(),
                RichTocSource::Index {
                    right_align: true,
                    ..
                }
            ) =>
        {
            format!(
                "<w:tabs><w:tab w:val=\"right\" w:leader=\"dot\" w:pos=\"{DOCX_TAB_POS_TWIPS}\"/></w:tabs>"
            )
        }
        _ => String::new(),
    }
}

pub(super) fn docx_toc_page(p: &RichParagraph) -> String {
    let Some(page) = p.toc_page.filter(|_| p.toc.is_some()) else {
        return String::new();
    };
    let result = format!("<w:r><w:t>{page}</w:t></w:r>");
    let target = p
        .runs
        .iter()
        .find_map(|r| r.link.as_deref()?.strip_prefix('#'))
        .and_then(toc_bookmark_number);
    let page_xml = match target {
        Some(num) => format!(
            "<w:r><w:fldChar w:fldCharType=\"begin\"/></w:r><w:r><w:instrText xml:space=\"preserve\"> PAGEREF _Toc{num} \\h </w:instrText></w:r><w:r><w:fldChar w:fldCharType=\"separate\"/></w:r>{result}{DOCX_FIELD_END}"
        ),
        None => result,
    };
    format!("<w:r><w:tab/></w:r>{page_xml}")
}

pub(super) fn docx_toc_style_id(role: RichToc, source: &RichTocSource) -> String {
    match (role, source) {
        (RichToc::Entry(_), RichTocSource::Captions { .. }) => "TableofFigures".to_string(),
        (RichToc::Entry(level), RichTocSource::Index { .. }) => format!("Index{level}"),
        (RichToc::Entry(_), RichTocSource::Bibliography { .. }) => "Bibliography".to_string(),
        (RichToc::Group, _) => "IndexHeading".to_string(),
        (RichToc::Title, _) => "TOCHeading".to_string(),
        (RichToc::Entry(level), RichTocSource::Headings) => format!("TOC{level}"),
    }
}

pub(super) fn generated_role_from_name(name: &str, source: &RichTocSource) -> Option<RichToc> {
    let compact: String = name
        .chars()
        .filter(|c| !c.is_whitespace() && *c != '_')
        .collect::<String>()
        .to_ascii_lowercase();
    match source {
        RichTocSource::Headings => None,
        RichTocSource::Captions { .. } => {
            (compact == "tableoffigures").then_some(RichToc::Entry(1))
        }
        RichTocSource::Bibliography { .. } => {
            (compact == "bibliography").then_some(RichToc::Entry(1))
        }
        RichTocSource::Index { .. } => {
            let rest = compact.strip_prefix("index")?;
            if rest == "heading" {
                return Some(RichToc::Group);
            }
            rest.parse::<u8>()
                .ok()
                .filter(|n| (1..=MAX_TOC_LEVEL).contains(n))
                .map(RichToc::Entry)
        }
    }
}

pub(crate) fn docx_toc_styles_xml() -> String {
    let mut xml = String::from(
        "<w:style w:type=\"paragraph\" w:styleId=\"TOCHeading\"><w:name w:val=\"TOC Heading\"/><w:basedOn w:val=\"Normal\"/><w:next w:val=\"Normal\"/><w:pPr><w:keepNext/><w:spacing w:before=\"240\" w:after=\"120\"/></w:pPr><w:rPr><w:b/><w:bCs/><w:sz w:val=\"32\"/><w:szCs w:val=\"32\"/></w:rPr></w:style>",
    );
    for level in 1..=MAX_TOC_LEVEL {
        let _ = write!(
            xml,
            "<w:style w:type=\"paragraph\" w:styleId=\"TOC{level}\"><w:name w:val=\"toc {level}\"/><w:basedOn w:val=\"Normal\"/><w:next w:val=\"Normal\"/><w:pPr><w:spacing w:after=\"60\"/><w:ind w:left=\"{}\"/></w:pPr></w:style>",
            u32::from(level - 1) * TOC_INDENT_TWIPS
        );
    }
    xml.push_str("<w:style w:type=\"paragraph\" w:styleId=\"TableofFigures\"><w:name w:val=\"table of figures\"/><w:basedOn w:val=\"Normal\"/><w:next w:val=\"Normal\"/><w:pPr><w:spacing w:after=\"60\"/></w:pPr></w:style>");
    xml.push_str("<w:style w:type=\"paragraph\" w:styleId=\"Bibliography\"><w:name w:val=\"Bibliography\"/><w:basedOn w:val=\"Normal\"/><w:next w:val=\"Normal\"/><w:pPr><w:spacing w:after=\"120\"/><w:ind w:left=\"480\" w:hanging=\"480\"/></w:pPr></w:style>");
    xml.push_str("<w:style w:type=\"paragraph\" w:styleId=\"IndexHeading\"><w:name w:val=\"index heading\"/><w:basedOn w:val=\"Normal\"/><w:next w:val=\"Normal\"/><w:pPr><w:keepNext/><w:spacing w:before=\"120\" w:after=\"60\"/></w:pPr><w:rPr><w:b/><w:bCs/></w:rPr></w:style>");
    for level in 1..=MAX_TOC_LEVEL {
        let _ = write!(
            xml,
            "<w:style w:type=\"paragraph\" w:styleId=\"Index{level}\"><w:name w:val=\"index {level}\"/><w:basedOn w:val=\"Normal\"/><w:next w:val=\"Normal\"/><w:pPr><w:spacing w:after=\"0\"/><w:ind w:left=\"{}\"/></w:pPr></w:style>",
            u32::from(level - 1) * TOC_INDENT_TWIPS
        );
    }
    xml
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum DocxSdtKind {
    Headings,
    Bibliography,
}

pub(super) struct DocxTocScope {
    open: Option<DocxSdtKind>,
}

impl DocxTocScope {
    pub(super) fn new() -> Self {
        Self { open: None }
    }

    pub(super) fn enter(&mut self, out: &mut String, blocks: &[RichBlock], index: usize) {
        let wanted = blocks.get(index).filter(|b| is_toc_block(b)).and_then(|_| {
            match source_at(blocks, index) {
                RichTocSource::Headings => Some(DocxSdtKind::Headings),
                RichTocSource::Bibliography { .. } => Some(DocxSdtKind::Bibliography),
                _ => None,
            }
        });
        if wanted == self.open {
            return;
        }
        if self.open.is_some() {
            out.push_str(DOCX_TOC_CLOSE);
        }
        match wanted {
            Some(DocxSdtKind::Headings) => out.push_str(DOCX_TOC_OPEN),
            Some(DocxSdtKind::Bibliography) => out.push_str(DOCX_BIB_OPEN),
            None => {}
        }
        self.open = wanted;
    }
}
