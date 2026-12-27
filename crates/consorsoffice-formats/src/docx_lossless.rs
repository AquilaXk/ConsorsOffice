//! DOCX lossless paragraph XML preservation (PD-541).
//!
//! When opening a DOCX package, each eligible top-level `<w:p>...</w:p>` element's exact UTF-8
//! bytes are captured together with a deterministic 64-bit semantic fingerprint of the decoded
//! [`RichParagraph`]. On DOCX save, if the paragraph's semantic fingerprint still matches and
//! no structural override (section break, TOC wrapper, list numbering re-binding) applies, the
//! original `<w:p>...</w:p>` bytes are emitted verbatim without loss; any edited paragraph
//! mismatches the fingerprint and is regenerated cleanly from the semantic model.

use std::collections::BTreeSet;

use quick_xml::events::Event;

use crate::rich_document::{
    RichAlignment, RichField, RichLineSpacing, RichListKind, RichNumberEnclosure, RichNumberFormat,
    RichParagraph, RichRun, RichScript, RichToc, RichTocSource,
};
use crate::rich_notes::{RichNoteKind, RichRevisionKind};
use crate::rich_word_blocks::{RichBorderLine, RichParaBorders};
use crate::xml_stream::xml_part_guard::{
    attrs_of, general_ref_ok, has_forbidden_char, strict_reader, NameProblem, Scopes,
};
use crate::XmlSanitizer;

/// Maximum UTF-8 byte length of one preserved `<w:p>...</w:p>` fragment.
pub const MAX_PRESERVED_PARA_XML_BYTES: usize = 64 * 1024;
/// Maximum combined UTF-8 bytes of preserved paragraph XML kept across one document.
pub const MAX_PRESERVED_DOC_XML_BYTES: usize = 8 * 1024 * 1024;
/// Maximum XML element nesting depth inside a preserved `<w:p>` fragment.
pub const MAX_PRESERVED_PARA_DEPTH: usize = 32;

/// Root namespace bindings always emitted on `<w:document>` by `docx_write::docx_rich_entries`.
pub(crate) const DOCX_ROOT_NAMESPACES: [(&str, &str); 7] = [
    (
        "xmlns:w",
        "http://schemas.openxmlformats.org/wordprocessingml/2006/main",
    ),
    (
        "xmlns:w14",
        "http://schemas.microsoft.com/office/word/2010/wordml",
    ),
    (
        "xmlns:m",
        "http://schemas.openxmlformats.org/officeDocument/2006/math",
    ),
    (
        "xmlns:r",
        "http://schemas.openxmlformats.org/officeDocument/2006/relationships",
    ),
    (
        "xmlns:wp",
        "http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing",
    ),
    (
        "xmlns:a",
        "http://schemas.openxmlformats.org/drawingml/2006/main",
    ),
    (
        "xmlns:pic",
        "http://schemas.openxmlformats.org/drawingml/2006/picture",
    ),
];

/// Built-in paragraph style IDs always emitted verbatim in `word/styles.xml` by `docx_styles_xml`.
/// Any `<w:pStyle w:val="..."/>` outside this set (such as localized/numeric OOXML style IDs `"1"`,
/// `"a3"`, `"Title"`, or custom styles regenerated as `EoStyleN`) disqualifies verbatim reuse so
/// the paragraph is regenerated with the matching `w:styleId`.
const GUARANTEED_BUILTIN_PARA_STYLES: [&str; 8] = [
    "Normal", "Heading1", "Heading2", "Heading3", "Heading4", "Heading5", "Heading6", "Caption",
];

/// Elements whose package-local IDs or container semantics are regenerated on DOCX save,
/// disqualifying verbatim paragraph reuse.
const DISQUALIFYING_ELEMENTS: [&str; 15] = [
    "w:sectPr",
    "w:hyperlink",
    "w:numPr",
    "w:drawing",
    "w:pict",
    "w:object",
    "w:bookmarkStart",
    "w:bookmarkEnd",
    "w:footnoteReference",
    "w:endnoteReference",
    "w:commentRangeStart",
    "w:commentRangeEnd",
    "w:commentReference",
    "w:sdt",
    "w:rStyle",
];

/// Context describing which auxiliary parts of the source DOCX package are preserved, allowing
/// package-bound XML elements (`w:pStyle`, `w:rStyle`, `w:numPr`, `w:hyperlink`, bookmarks,
/// notes, comments, SDTs, and drawings with valid non-blocked relationships) to pass validation.
#[derive(Debug, Clone, Default)]
pub struct DocxPreservationContext<'a> {
    /// Additional root namespace bindings declared on `<w:document>` beyond [`DOCX_ROOT_NAMESPACES`].
    pub extra_namespaces: &'a [(String, String)],
    /// Style IDs present in preserved `word/styles.xml` (`None` when `styles.xml` is regenerated).
    pub preserved_style_ids: Option<&'a BTreeSet<String>>,
    /// Whether preserved `word/numbering.xml` is retained.
    pub has_numbering: bool,
    /// Relationship IDs present in preserved `word/_rels/document.xml.rels` (`None` when regenerated).
    pub preserved_rel_ids: Option<&'a BTreeSet<String>>,
    /// Relationship IDs blocked for security (e.g. external image links/fallbacks) that must never
    /// be referenced from verbatim XML.
    pub blocked_rel_ids: Option<&'a BTreeSet<String>>,
    /// Whether preserved `word/footnotes.xml` is retained.
    pub has_footnotes: bool,
    /// Whether preserved `word/endnotes.xml` is retained.
    pub has_endnotes: bool,
    /// Whether preserved `word/comments.xml` is retained.
    pub has_comments: bool,
}

impl DocxPreservationContext<'_> {
    pub(crate) fn has_preserved_package(&self) -> bool {
        self.preserved_style_ids.is_some() || self.preserved_rel_ids.is_some()
    }

    pub(crate) fn rel_id_allowed(&self, rel_id: &str) -> bool {
        let Some(rel_ids) = self.preserved_rel_ids else {
            return false;
        };
        if !rel_ids.contains(rel_id) {
            return false;
        }
        self.blocked_rel_ids
            .is_none_or(|blocked| !blocked.contains(rel_id))
    }

    pub(crate) fn element_allowed(&self, name: &str) -> bool {
        match name {
            // Section properties inside paragraphs are always managed by section layout.
            "w:sectPr" => false,
            // Embedded/linked OLE objects may carry external targets outside OPC rels.
            "w:object" | "o:OLEObject" => false,
            "w:numPr" => self.has_numbering,
            "w:hyperlink" => self.preserved_rel_ids.is_some(),
            "w:drawing" | "w:pict" => self.preserved_rel_ids.is_some(),
            "w:bookmarkStart" | "w:bookmarkEnd" | "w:sdt" => self.has_preserved_package(),
            "w:footnoteReference" => self.has_footnotes,
            "w:endnoteReference" => self.has_endnotes,
            "w:commentRangeStart" | "w:commentRangeEnd" | "w:commentReference" => self.has_comments,
            "w:rStyle" => self.preserved_style_ids.is_some(),
            _ => !DISQUALIFYING_ELEMENTS.contains(&name),
        }
    }

    /// Rejects VML/Office external-reference attributes (`href`, `o:href`, `src`) and verifies
    /// VML `o:relid` values against `preserved_rel_ids` / `blocked_rel_ids` (Fail-Closed).
    pub(crate) fn attrs_allowed(&self, attrs: &[(String, String)]) -> bool {
        for (k, v) in attrs {
            let local = k.rsplit_once(':').map_or(k.as_str(), |(_, l)| l);
            if matches!(local, "href" | "src") && !v.trim().is_empty() {
                return false;
            }
            if local == "relid" && !self.rel_id_allowed(v) {
                return false;
            }
        }
        true
    }

    pub(crate) fn pstyle_allowed(&self, attrs: &[(String, String)]) -> bool {
        if let Some(style_ids) = self.preserved_style_ids {
            return attrs
                .iter()
                .find(|(k, _)| k == "w:val")
                .is_some_and(|(_, v)| {
                    !v.is_empty()
                        && (style_ids.contains(v.as_str())
                            || GUARANTEED_BUILTIN_PARA_STYLES.contains(&v.as_str()))
                });
        }
        pstyle_allowed(attrs)
    }
}

fn pstyle_allowed(attrs: &[(String, String)]) -> bool {
    attrs
        .iter()
        .find(|(k, _)| k == "w:val")
        .is_some_and(|(_, v)| GUARANTEED_BUILTIN_PARA_STYLES.contains(&v.as_str()))
}

/// Verbatim `<w:p>...</w:p>` bytes and the semantic fingerprint computed at read time.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RichPreservedParagraphXml {
    pub raw_xml: String,
    pub fingerprint: u64,
}

/// Optional preserved DOCX paragraph XML attached to [`crate::rich_word_blocks::RichParagraphWord`].
///
/// Semantic equality (`PartialEq`/`Eq`) ignores the cached original XML slice so that two
/// paragraphs with identical text and formatting compare equal whether or not one originated
/// from a DOCX package.
#[derive(Debug, Clone, Default)]
pub struct PreservedParagraphXmlSlot(pub Option<Box<RichPreservedParagraphXml>>);

impl PartialEq for PreservedParagraphXmlSlot {
    fn eq(&self, _other: &Self) -> bool {
        true
    }
}

impl Eq for PreservedParagraphXmlSlot {}

impl PreservedParagraphXmlSlot {
    pub fn as_ref(&self) -> Option<&RichPreservedParagraphXml> {
        self.0.as_deref()
    }

    pub fn set(&mut self, value: RichPreservedParagraphXml) {
        self.0 = Some(Box::new(value));
    }

    pub fn clear(&mut self) {
        self.0 = None;
    }

    pub fn byte_len(&self) -> usize {
        self.0.as_deref().map_or(0, |v| v.raw_xml.len())
    }
}

/// Validates that `raw` is a single self-contained, well-formed `<w:p>...</w:p>` XML fragment
/// safe for verbatim emission inside `<w:document><w:body>` without preserved auxiliary parts.
pub fn validate_preserved_docx_paragraph(raw: &str) -> Option<String> {
    validate_preserved_docx_paragraph_with_context(raw, &DocxPreservationContext::default())
}

/// Validates that `raw` is a single well-formed `<w:p>...</w:p>` XML fragment safe for verbatim
/// emission under `ctx` (relaxing style/numbering/rels/note disqualifiers only when the
/// corresponding auxiliary parts of the source DOCX package are preserved).
pub fn validate_preserved_docx_paragraph_with_context(
    raw: &str,
    ctx: &DocxPreservationContext<'_>,
) -> Option<String> {
    if raw.is_empty()
        || raw.len() > MAX_PRESERVED_PARA_XML_BYTES
        || has_forbidden_char(raw)
        || XmlSanitizer::validate_safe_xml(raw).is_err()
    {
        return None;
    }
    let trimmed = raw.trim();
    if !trimmed.starts_with("<w:p") {
        return None;
    }
    let after_name = trimmed.as_bytes().get(4)?;
    if !matches!(after_name, b'>' | b'/' | b' ' | b'\t' | b'\r' | b'\n') {
        return None;
    }

    let mut reader = strict_reader(trimmed);
    let mut scopes = Scopes::default();
    let mut root_ns: Vec<(String, String)> = DOCX_ROOT_NAMESPACES
        .iter()
        .map(|(k, v)| ((*k).to_string(), (*v).to_string()))
        .collect();
    for (k, v) in ctx.extra_namespaces {
        if !root_ns.iter().any(|(existing, _)| existing == k) {
            root_ns.push((k.clone(), v.clone()));
        }
    }
    if scopes.enter("w:document", &root_ns).is_err() {
        return None;
    }

    let mut depth: usize = 0;
    let mut saw_root = false;
    let mut root_closed = false;

    loop {
        match reader.read_event() {
            Ok(Event::Start(ref e)) => {
                if root_closed {
                    return None;
                }
                let qname = e.name();
                let name = qname.as_ref();
                if !saw_root {
                    if name != "w:p" {
                        return None;
                    }
                    saw_root = true;
                } else if !ctx.element_allowed(name) {
                    return None;
                }
                let attrs = attrs_of(e)?;
                if !ctx.attrs_allowed(&attrs) {
                    return None;
                }
                if name == "w:pStyle" && !ctx.pstyle_allowed(&attrs) {
                    return None;
                }
                let rel_vals = match scopes.enter_collecting_rels(name, &attrs) {
                    Ok(vals) => vals,
                    Err(NameProblem::Undeclared | NameProblem::Relationship) => return None,
                };
                if rel_vals.iter().any(|r| !ctx.rel_id_allowed(r)) {
                    return None;
                }
                depth += 1;
                if depth > MAX_PRESERVED_PARA_DEPTH {
                    return None;
                }
            }
            Ok(Event::Empty(ref e)) => {
                if root_closed {
                    return None;
                }
                let qname = e.name();
                let name = qname.as_ref();
                if !saw_root {
                    if name != "w:p" {
                        return None;
                    }
                    saw_root = true;
                    root_closed = true;
                } else if !ctx.element_allowed(name) {
                    return None;
                }
                let attrs = attrs_of(e)?;
                if !ctx.attrs_allowed(&attrs) {
                    return None;
                }
                if name == "w:pStyle" && !ctx.pstyle_allowed(&attrs) {
                    return None;
                }
                let rel_vals = match scopes.enter_collecting_rels(name, &attrs) {
                    Ok(vals) => vals,
                    Err(NameProblem::Undeclared | NameProblem::Relationship) => return None,
                };
                scopes.leave();
                if rel_vals.iter().any(|r| !ctx.rel_id_allowed(r)) {
                    return None;
                }
            }
            Ok(Event::End(ref e)) => {
                let qname = e.name();
                let name = qname.as_ref();
                if depth == 0 || has_forbidden_char(name) {
                    return None;
                }
                depth -= 1;
                scopes.leave();
                if depth == 0 {
                    if name != "w:p" {
                        return None;
                    }
                    root_closed = true;
                }
            }
            Ok(Event::Text(ref t)) => {
                let s = t.as_ref();
                if has_forbidden_char(s) {
                    return None;
                }
                if (!saw_root || root_closed) && !s.trim().is_empty() {
                    return None;
                }
            }
            Ok(Event::GeneralRef(ref r)) => {
                if !saw_root || root_closed || !general_ref_ok(r) {
                    return None;
                }
            }
            Ok(Event::CData(ref c)) => {
                let s = c.as_ref();
                if !saw_root || root_closed || has_forbidden_char(s) {
                    return None;
                }
            }
            Ok(Event::Comment(_)) => {
                if !saw_root || root_closed {
                    return None;
                }
            }
            Ok(Event::Eof) => break,
            Ok(Event::Decl(_) | Event::PI(_) | Event::DocType(_)) | Err(_) => return None,
        }
    }

    (saw_root && root_closed && depth == 0).then(|| trimmed.to_string())
}

/// Returns `true` when `raw` is a validated self-contained preserved `<w:p>` fragment.
pub fn is_valid_preserved_docx_paragraph(raw: &str) -> bool {
    validate_preserved_docx_paragraph(raw).is_some()
}

/// Returns `true` when `raw` is a validated preserved `<w:p>` fragment under `ctx`.
pub fn is_valid_preserved_docx_paragraph_with_context(
    raw: &str,
    ctx: &DocxPreservationContext<'_>,
) -> bool {
    validate_preserved_docx_paragraph_with_context(raw, ctx).is_some()
}

/// Extracts the opening `<w:p>` element's `w14:paraId` attribute (uppercased for case-insensitive
/// uniqueness tracking across `word/document.xml`), or `None` when absent.
pub fn extract_docx_para_id(raw: &str) -> Option<String> {
    let mut reader = strict_reader(raw.trim());
    match reader.read_event() {
        Ok(Event::Start(ref e) | Event::Empty(ref e)) if e.name().as_ref() == "w:p" => {
            let attrs = attrs_of(e)?;
            attrs
                .into_iter()
                .find(|(k, _)| k == "w14:paraId")
                .map(|(_, v)| v.trim().to_ascii_uppercase())
                .filter(|v| !v.is_empty())
        }
        _ => None,
    }
}

/// Formats a 64-bit paragraph fingerprint as 16 lowercase hexadecimal characters.
pub fn format_fingerprint_hex(fp: u64) -> String {
    format!("{fp:016x}")
}

/// Parses a 16-character hexadecimal paragraph fingerprint.
pub fn parse_fingerprint_hex(hex: &str) -> Option<u64> {
    (hex.len() == 16 && hex.bytes().all(|b| b.is_ascii_hexdigit()))
        .then(|| u64::from_str_radix(hex, 16).ok())
        .flatten()
}

// ---------------------------------------------------------------- Deterministic FNV-1a fingerprint

const FNV_OFFSET_BASIS: u64 = 0xcbf2_9ce4_8422_2325;
const FNV_PRIME: u64 = 0x0100_0000_01b3;

pub(crate) struct Fnv64(u64);

impl std::hash::Hasher for Fnv64 {
    fn write(&mut self, bytes: &[u8]) {
        self.write_bytes(bytes);
    }

    fn finish(&self) -> u64 {
        self.0
    }
}

impl Fnv64 {
    pub(crate) const fn new() -> Self {
        Self(FNV_OFFSET_BASIS)
    }

    pub(crate) fn write_bytes(&mut self, bytes: &[u8]) {
        for &b in bytes {
            self.0 ^= u64::from(b);
            self.0 = self.0.wrapping_mul(FNV_PRIME);
        }
    }

    pub(crate) fn tag(&mut self, t: u8) {
        self.write_bytes(&[t]);
    }

    pub(crate) fn bool(&mut self, v: bool) {
        self.tag(u8::from(v));
    }

    pub(crate) fn u8(&mut self, v: u8) {
        self.tag(v);
    }

    pub(crate) fn u16(&mut self, v: u16) {
        self.write_bytes(&v.to_le_bytes());
    }

    pub(crate) fn i16(&mut self, v: i16) {
        self.write_bytes(&v.to_le_bytes());
    }

    pub(crate) fn u32(&mut self, v: u32) {
        self.write_bytes(&v.to_le_bytes());
    }

    pub(crate) fn i32(&mut self, v: i32) {
        self.write_bytes(&v.to_le_bytes());
    }

    pub(crate) fn usize(&mut self, v: usize) {
        self.write_bytes(&(v as u64).to_le_bytes());
    }

    pub(crate) fn str(&mut self, s: &str) {
        self.usize(s.len());
        self.write_bytes(s.as_bytes());
    }

    pub(crate) fn opt_str(&mut self, s: Option<&str>) {
        match s {
            Some(v) => {
                self.tag(1);
                self.str(v);
            }
            None => self.tag(0),
        }
    }

    pub(crate) fn opt_u16(&mut self, v: Option<u16>) {
        match v {
            Some(n) => {
                self.tag(1);
                self.u16(n);
            }
            None => self.tag(0),
        }
    }

    pub(crate) fn opt_i16(&mut self, v: Option<i16>) {
        match v {
            Some(n) => {
                self.tag(1);
                self.i16(n);
            }
            None => self.tag(0),
        }
    }

    pub(crate) fn opt_u32(&mut self, v: Option<u32>) {
        match v {
            Some(n) => {
                self.tag(1);
                self.u32(n);
            }
            None => self.tag(0),
        }
    }

    pub(crate) fn opt_i32(&mut self, v: Option<i32>) {
        match v {
            Some(n) => {
                self.tag(1);
                self.i32(n);
            }
            None => self.tag(0),
        }
    }

    pub(crate) fn finish(self) -> u64 {
        self.0
    }
}

pub(crate) fn hash_run_into(h: &mut Fnv64, r: &RichRun) {
    hash_run(h, r);
}

fn hash_border_line(h: &mut Fnv64, line: Option<&RichBorderLine>) {
    match line {
        None => h.tag(0),
        Some(l) => {
            h.tag(1);
            h.str(l.style.wire_name());
            h.u8(l.eighths);
            h.opt_str(l.color.as_deref());
            h.u8(l.space_pt);
        }
    }
}

fn hash_borders(h: &mut Fnv64, borders: Option<&RichParaBorders>) {
    match borders {
        None => h.tag(0),
        Some(b) => {
            h.tag(1);
            hash_border_line(h, b.top.as_ref());
            hash_border_line(h, b.right.as_ref());
            hash_border_line(h, b.bottom.as_ref());
            hash_border_line(h, b.left.as_ref());
        }
    }
}

fn hash_run(h: &mut Fnv64, r: &RichRun) {
    h.str(&r.text);
    h.bool(r.bold);
    h.bool(r.italic);
    h.bool(r.underline);
    h.bool(r.strike);
    h.opt_u16(r.size_half_pt);
    h.opt_str(r.font.as_deref());
    h.opt_str(r.font_east_asia.as_deref());
    h.opt_str(r.font_face.as_deref());
    h.opt_str(r.color.as_deref());
    h.opt_str(r.highlight.as_deref());
    h.u8(match r.script {
        RichScript::Normal => 0,
        RichScript::Superscript => 1,
        RichScript::Subscript => 2,
    });
    h.opt_i16(r.letter_spacing_twips);
    std::hash::Hash::hash(&r.advanced, h);
    h.opt_str(r.link.as_deref());
    h.u8(match r.field {
        None => 0,
        Some(RichField::PageNumber) => 1,
        Some(RichField::TotalPages) => 2,
        Some(RichField::FileName) => 3,
    });
    match r.note_ref {
        None => h.tag(0),
        Some((kind, id)) => {
            h.tag(1);
            h.u8(match kind {
                RichNoteKind::Footnote => 1,
                RichNoteKind::Endnote => 2,
            });
            h.u32(id);
        }
    }
    h.opt_u32(r.comment_id);
    match &r.revision {
        None => h.tag(0),
        Some(rev) => {
            h.tag(1);
            h.u32(rev.id);
            h.u8(match rev.kind {
                RichRevisionKind::Insert => 1,
                RichRevisionKind::Delete => 2,
            });
            h.str(&rev.author);
            h.str(&rev.date);
        }
    }
    h.opt_str(r.field_code.as_deref());
    h.opt_str(r.bookmark_start.as_deref());
    h.opt_str(r.bookmark_end.as_deref());
    h.opt_str(r.math.as_deref());
    match r.form_control.as_deref() {
        None => h.tag(0),
        Some(fc) => {
            h.tag(1);
            h.str(&format!("{fc:?}"));
        }
    }
    h.bool(r.break_clear_all);
}

/// Computes a deterministic 64-bit semantic fingerprint of `p` (excluding `word.source_xml`).
/// Any change to text, run styling, paragraph layout, alignment, list, borders, shading, tabs,
/// breaks, or style name changes the fingerprint and triggers clean XML regeneration on save.
pub fn docx_paragraph_fingerprint(p: &RichParagraph) -> u64 {
    let mut h = Fnv64::new();
    h.usize(p.runs.len());
    for r in &p.runs {
        hash_run(&mut h, r);
    }
    h.u8(match p.alignment {
        None => 0,
        Some(RichAlignment::Left) => 1,
        Some(RichAlignment::Center) => 2,
        Some(RichAlignment::Right) => 3,
        Some(RichAlignment::Justify) => 4,
        Some(RichAlignment::Distribute) => 5,
    });
    h.u8(p.heading_level);
    h.u8(match p.list {
        None => 0,
        Some(RichListKind::Bullet) => 1,
        Some(RichListKind::Ordered) => 2,
        Some(RichListKind::Task) => 3,
    });
    h.bool(p.task_checked);
    h.u8(p.list_level);
    match p.list_number {
        None => h.tag(0),
        Some(n) => {
            h.tag(1);
            h.u8(match n.format {
                RichNumberFormat::Decimal => 0,
                RichNumberFormat::LowerLatin => 1,
                RichNumberFormat::UpperLatin => 2,
                RichNumberFormat::LowerRoman => 3,
                RichNumberFormat::UpperRoman => 4,
                RichNumberFormat::HangulSyllable => 5,
            });
            h.u8(match n.enclosure {
                RichNumberEnclosure::Dot => 0,
                RichNumberEnclosure::Parentheses => 1,
                RichNumberEnclosure::RightParenthesis => 2,
            });
        }
    }
    h.opt_u32(p.left_indent_twips);
    h.opt_u32(p.right_indent_twips);
    h.opt_i32(p.first_line_indent_twips);
    match p.line_spacing {
        None => h.tag(0),
        Some(RichLineSpacing::Multiple(v)) => {
            h.tag(1);
            h.u16(v);
        }
        Some(RichLineSpacing::AtLeast(v)) => {
            h.tag(2);
            h.u16(v);
        }
        Some(RichLineSpacing::Exact(v)) => {
            h.tag(3);
            h.u16(v);
        }
        Some(RichLineSpacing::Between(v)) => {
            h.tag(4);
            h.u16(v);
        }
    }
    h.opt_u32(p.space_before_twips);
    h.opt_u32(p.space_after_twips);
    match p.columns {
        None => h.tag(0),
        Some(c) => {
            h.tag(1);
            h.u8(c.count);
            h.bool(c.equal);
            h.u16(c.gap_twips);
        }
    }
    match p.toc {
        None => h.tag(0),
        Some(RichToc::Title) => h.tag(1),
        Some(RichToc::Group) => h.tag(2),
        Some(RichToc::Entry(lvl)) => {
            h.tag(3);
            h.u8(lvl);
        }
    }
    match p.toc_source.as_deref() {
        None | Some(RichTocSource::Headings) => h.tag(0),
        Some(RichTocSource::Captions { label, switches }) => {
            h.tag(1);
            h.str(label);
            h.opt_str(switches.as_deref());
        }
        Some(RichTocSource::Index {
            columns,
            right_align,
            switches,
        }) => {
            h.tag(2);
            h.u8(*columns);
            h.bool(*right_align);
            h.opt_str(switches.as_deref());
        }
        Some(RichTocSource::Bibliography { switches }) => {
            h.tag(3);
            h.opt_str(switches.as_deref());
        }
    }
    h.opt_u32(p.bookmark);
    h.bool(p.page_break_before);
    h.bool(p.keep_next);
    h.bool(p.keep_lines);
    h.bool(p.widow_control);
    h.opt_u32(p.toc_page);
    h.bool(p.toc_dots);
    h.opt_str(p.frame_copy.as_deref());
    h.bool(p.caption);
    h.opt_str(p.section_break.map(|s| s.wire_name()));

    // Word-specific paragraph properties (excluding source_xml itself).
    h.usize(p.word.tab_stops.len());
    for tab in &p.word.tab_stops {
        h.u32(tab.pos_twips);
        h.str(tab.align.wire_name());
        h.str(tab.leader.wire_name());
    }
    hash_borders(&mut h, p.word.borders.as_ref());
    h.opt_str(p.word.shading.as_deref());
    match p.word.drop_cap {
        None => h.tag(0),
        Some(dc) => {
            h.tag(1);
            h.u8(dc.lines);
            h.bool(dc.in_margin);
            h.u16(dc.distance_twips);
        }
    }
    h.bool(p.word.column_break_before);
    h.bool(p.word.suppress_line_numbers);
    h.u8(p.word.outline_level);
    match p.word.column_look {
        None => h.tag(0),
        Some(look) => {
            h.tag(1);
            h.bool(look.separator);
            h.str(look.narrow.wire_name());
        }
    }
    match p.word.column_specs.as_deref() {
        None => h.tag(0),
        Some(specs) => {
            h.tag(1);
            h.usize(specs.len());
            for spec in specs {
                h.u32(spec.width_twips);
                h.u16(spec.gap_twips);
            }
        }
    }
    h.usize(p.word.text_boxes.len());
    h.opt_str(p.word.style_name.as_deref());
    h.finish()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_self_contained_paragraph_and_rejects_relationships_and_xxe() {
        let ok = r#"<w:p w14:paraId="1A2B3C4D" w:rsidR="00AA11BB"><w:pPr><w:contextualSpacing/></w:pPr><w:r><w:t>보존 문단</w:t></w:r></w:p>"#;
        assert!(validate_preserved_docx_paragraph(ok).is_some());

        let with_rel =
            r#"<w:p><w:hyperlink r:id="rId9"><w:r><w:t>link</w:t></w:r></w:hyperlink></w:p>"#;
        assert!(validate_preserved_docx_paragraph(with_rel).is_none());

        let with_unbound_ns = r#"<w:p w15:unknown="1"><w:r><w:t>x</w:t></w:r></w:p>"#;
        assert!(validate_preserved_docx_paragraph(with_unbound_ns).is_none());

        let with_sect = r#"<w:p><w:pPr><w:sectPr/></w:pPr></w:p>"#;
        assert!(validate_preserved_docx_paragraph(with_sect).is_none());

        let with_doctype = r#"<!DOCTYPE x><w:p><w:r><w:t>x</w:t></w:r></w:p>"#;
        assert!(validate_preserved_docx_paragraph(with_doctype).is_none());

        let two_paras = r#"<w:p><w:r><w:t>a</w:t></w:r></w:p><w:p><w:r><w:t>b</w:t></w:r></w:p>"#;
        assert!(validate_preserved_docx_paragraph(two_paras).is_none());

        let canonical_style =
            r#"<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>h</w:t></w:r></w:p>"#;
        assert!(validate_preserved_docx_paragraph(canonical_style).is_some());

        let localized_style =
            r#"<w:p><w:pPr><w:pStyle w:val="1"/></w:pPr><w:r><w:t>h</w:t></w:r></w:p>"#;
        assert!(validate_preserved_docx_paragraph(localized_style).is_none());

        let rstyle =
            r#"<w:p><w:r><w:rPr><w:rStyle w:val="Emphasis"/></w:rPr><w:t>x</w:t></w:r></w:p>"#;
        assert!(validate_preserved_docx_paragraph(rstyle).is_none());

        assert_eq!(extract_docx_para_id(ok).as_deref(), Some("1A2B3C4D"));
        assert_eq!(extract_docx_para_id(canonical_style), None);
    }

    #[test]
    fn fingerprint_changes_on_any_semantic_edit() {
        let p1 = RichParagraph {
            runs: vec![RichRun::plain("원본 문장")],
            ..RichParagraph::default()
        };
        let mut p2 = p1.clone();
        assert_eq!(
            docx_paragraph_fingerprint(&p1),
            docx_paragraph_fingerprint(&p2)
        );
        p2.runs[0].text = "수정 문장".to_string();
        assert_ne!(
            docx_paragraph_fingerprint(&p1),
            docx_paragraph_fingerprint(&p2)
        );
        let mut p3 = p1.clone();
        p3.runs[0].bold = true;
        assert_ne!(
            docx_paragraph_fingerprint(&p1),
            docx_paragraph_fingerprint(&p3)
        );
        let mut p4 = p1.clone();
        p4.alignment = Some(RichAlignment::Center);
        assert_ne!(
            docx_paragraph_fingerprint(&p1),
            docx_paragraph_fingerprint(&p4)
        );
    }
}
