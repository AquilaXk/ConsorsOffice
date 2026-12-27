//! DOCX package-preserving surgical ZIP/XML patcher (Phase 1).
//!
//! Preserves untouched auxiliary OOXML parts (`word/styles.xml`, `word/numbering.xml`,
//! `word/theme/theme1.xml`, `word/fontTable.xml`, `word/webSettings.xml`, `word/settings.xml`,
//! `word/footnotes.xml`, `word/endnotes.xml`, `word/comments.xml`, `word/_rels/document.xml.rels`,
//! `docProps/app.xml`, `customXml/*`, media parts, `[Content_Types].xml`), captures and patches
//! `<w:tbl>` cells without disturbing `<w:tblPr>`/`<w:tblGrid>`/`<w:trPr>`/`<w:tcPr>`/`<w:pPr>`/`<w:rPr>`,
//! and allocates monotonic collision-free `rIdN` / `w:id` / style / numbering IDs.
//!
//! Reference implementation patterns (3-step permissive OSS check):
//! - `python-openxml/python-docx` (MIT): OPC part graph & monotonic `rId` allocation (`opc/package.py`),
//!   `<w:tc>` structure preservation (`oxml/table.py`).
//! - `dotnet/Open-XML-SDK` (MIT): package-wide `w:id` collision avoidance across revisions,
//!   comments, and bookmarks.

use std::borrow::Cow;
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::fmt::{self, Write as _};

use quick_xml::events::Event;

use crate::docx_lossless::{
    docx_paragraph_fingerprint, hash_run_into, DocxPreservationContext, Fnv64, DOCX_ROOT_NAMESPACES,
};
use crate::rich_document::{RichBlock, RichDocument};
use crate::rich_notes::{RichComment, RichNoteKind};
use crate::rich_table::{CellMerge, RichCellParagraph, RichTable, TableCellParagraphs};
use crate::xml_stream::xml_part_guard::{
    attrs_of, general_ref_ok, has_forbidden_char, strict_reader, NameProblem, Scopes,
};
use crate::{ConsorsOfficeError, XmlSanitizer, ZipArchiveEntry};

/// Maximum total byte budget of preserved auxiliary ZIP parts kept on one [`RichDocument`] (16 MiB).
pub const MAX_PRESERVED_PACKAGE_BYTES: usize = 16 * 1024 * 1024;
/// Maximum number of preserved auxiliary ZIP entries kept on one [`RichDocument`].
pub const MAX_PRESERVED_PACKAGE_ENTRIES: usize = 1_024;
/// Maximum UTF-8 byte length of one preserved `<w:tbl>...</w:tbl>` fragment (512 KiB).
pub const MAX_PRESERVED_TABLE_XML_BYTES: usize = 512 * 1024;
/// Maximum XML element nesting depth inside a preserved `<w:tbl>` fragment.
pub const MAX_PRESERVED_TABLE_DEPTH: usize = 48;

const WORD_DOCUMENT_PART: &str = "word/document.xml";
const WORD_STYLES_PART: &str = "word/styles.xml";
const WORD_NUMBERING_PART: &str = "word/numbering.xml";
const WORD_THEME_PART: &str = "word/theme/theme1.xml";
const WORD_SETTINGS_PART: &str = "word/settings.xml";
const WORD_FOOTNOTES_PART: &str = "word/footnotes.xml";
const WORD_ENDNOTES_PART: &str = "word/endnotes.xml";
const WORD_COMMENTS_PART: &str = "word/comments.xml";
const WORD_DOC_RELS_PART: &str = "word/_rels/document.xml.rels";
const ROOT_RELS_PART: &str = "_rels/.rels";
const CONTENT_TYPES_PART: &str = "[Content_Types].xml";
const DOCPROPS_CORE_PART: &str = "docProps/core.xml";

/// Semantic fingerprints of package-level DOCX state recorded at decode time so the surgical
/// writer knows which auxiliary parts stayed untouched and can be emitted byte-for-byte.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct DocxPackageFingerprint {
    pub styles_fp: u64,
    pub theme_fp: u64,
    pub settings_fp: u64,
    pub page_frame_fp: u64,
    pub footnotes_fp: u64,
    pub endnotes_fp: u64,
    pub comments_fp: u64,
    pub bibliography_fp: u64,
    pub properties_fp: u64,
    pub section_breaks_fp: u64,
}

impl DocxPackageFingerprint {
    pub fn of(doc: &RichDocument) -> Self {
        Self {
            styles_fp: hash_styles_state(doc),
            theme_fp: hash_debug_state(&doc.theme),
            settings_fp: hash_settings_state(doc),
            page_frame_fp: hash_page_frame_state(doc),
            footnotes_fp: hash_notes_of_kind(doc, RichNoteKind::Footnote),
            endnotes_fp: hash_notes_of_kind(doc, RichNoteKind::Endnote),
            comments_fp: hash_comments_state(doc),
            bibliography_fp: hash_debug_state(&doc.bibliography),
            properties_fp: hash_properties_state(doc),
            section_breaks_fp: hash_section_breaks_state(doc),
        }
    }
}

fn hash_debug_state<T: fmt::Debug>(val: &T) -> u64 {
    let mut h = Fnv64::new();
    h.str(&format!("{val:?}"));
    h.finish()
}

fn hash_styles_state(doc: &RichDocument) -> u64 {
    let mut h = Fnv64::new();
    h.str(&format!("{:?}", doc.defaults));
    h.str(&format!("{:?}", doc.language));
    h.usize(doc.styles.len());
    for st in &doc.styles {
        h.str(&format!("{st:?}"));
    }
    h.finish()
}

fn hash_settings_state(doc: &RichDocument) -> u64 {
    let mut h = Fnv64::new();
    let pf = &doc.page_frame;
    h.str(&format!("{:?}", pf.binding));
    h.bool(pf.even_odd_different);
    h.bool(doc.track_changes);
    h.str(&format!(
        "{:?}",
        doc.defaults.as_ref().map(|d| d.tab_stop_twips)
    ));
    h.str(&format!("{:?}", pf.hyphenation));
    h.bool(pf.page_color.is_some() || pf.page_image.is_some() || pf.page_fill.is_some());
    h.str(&format!("{:?}", doc.protection));
    h.str(&format!("{:?}", pf.drawing_grid));
    h.finish()
}

fn hash_page_frame_state(doc: &RichDocument) -> u64 {
    let mut h = Fnv64::new();
    let pf = &doc.page_frame;
    for list in [
        &pf.header,
        &pf.footer,
        &pf.first_header,
        &pf.first_footer,
        &pf.even_header,
        &pf.even_footer,
    ] {
        h.usize(list.len());
        for p in list {
            h.write_bytes(&docx_paragraph_fingerprint(p).to_le_bytes());
        }
    }
    h.bool(pf.first_page_different);
    h.bool(pf.even_odd_different);
    h.str(&format!("{:?}", pf.margins));
    h.str(&format!("{:?}", pf.paper));
    h.str(&format!("{:?}", pf.binding));
    h.str(&format!("{:?}", pf.line_numbers));
    h.opt_str(pf.watermark.as_deref());
    h.str(&format!("{:?}", pf.page_color));
    h.bool(pf.page_image.is_some());
    h.str(&format!("{:?}", pf.page_fill));
    h.str(&format!("{:?}", pf.page_border));
    h.str(&format!("{:?}", pf.paper_source));
    h.str(&format!("{:?}", pf.direction));
    h.str(&format!("{:?}", pf.doc_grid));
    h.str(&format!("{:?}", pf.text_direction));
    h.str(&format!("{:?}", pf.drawing_grid));
    h.str(&format!("{:?}", pf.section_setups));
    h.str(&format!("{:?}", pf.page_start));
    h.finish()
}

fn hash_notes_of_kind(doc: &RichDocument, kind: RichNoteKind) -> u64 {
    let mut h = Fnv64::new();
    for n in &doc.notes {
        if n.kind == kind {
            h.u32(n.id);
            h.str(&n.text);
        }
    }
    h.finish()
}

fn hash_comments_state(doc: &RichDocument) -> u64 {
    let mut h = Fnv64::new();
    h.usize(doc.comments.len());
    for c in &doc.comments {
        h.u32(c.id);
        h.str(&c.author);
        h.str(&c.date);
        h.str(&c.text);
    }
    h.finish()
}

fn hash_properties_state(doc: &RichDocument) -> u64 {
    let mut h = Fnv64::new();
    h.str(&doc.title);
    h.str(&doc.properties.title);
    h.str(&doc.properties.author);
    h.str(&doc.properties.subject);
    h.str(&doc.properties.keywords);
    h.str(&doc.properties.comments);
    h.finish()
}

fn hash_section_breaks_state(doc: &RichDocument) -> u64 {
    let mut h = Fnv64::new();
    for (idx, block) in doc.blocks.iter().enumerate() {
        if let RichBlock::Paragraph(p) = block {
            if p.section_break.is_some()
                || p.columns.is_some()
                || p.word.column_look.is_some()
                || p.word.column_specs.is_some()
            {
                h.usize(idx);
                h.str(&format!(
                    "{:?}|{:?}|{:?}|{:?}",
                    p.section_break, p.columns, p.word.column_look, p.word.column_specs
                ));
            }
        }
    }
    h.finish()
}

/// Preserved raw auxiliary ZIP parts and structural metadata captured when opening a DOCX package.
///
/// Attached optionally to [`RichDocument::source_docx_package`] so untouched auxiliary parts
/// (`styles.xml`, `numbering.xml`, `theme1.xml`, `fontTable.xml`, `webSettings.xml`,
/// `settings.xml`, `footnotes.xml`, `endnotes.xml`, `comments.xml`, `document.xml.rels`,
/// `docProps/app.xml`, `customXml/*`, media) survive DOCX save byte-for-byte within the
/// [`MAX_PRESERVED_PACKAGE_BYTES`] (16 MiB) Fail-Closed budget.
#[derive(Clone)]
pub struct DocxPreservedPackage {
    /// Auxiliary ZIP parts (excluding `word/document.xml`) keyed by normalized archive path.
    pub parts: BTreeMap<String, Vec<u8>>,
    /// Combined byte length of all values in `parts`.
    pub total_bytes: usize,
    /// Extra `xmlns:*` declarations captured from the source `<w:document>` root element.
    pub document_namespaces: Vec<(String, String)>,
    /// Optional `mc:Ignorable` attribute from the source `<w:document>` root element.
    pub mc_ignorable: Option<String>,
    /// Semantic snapshot computed right after decoding.
    pub source_fingerprint: DocxPackageFingerprint,
    /// Trailing body `<w:sectPr>...</w:sectPr>` captured verbatim from source `word/document.xml`.
    pub source_trailing_sect_pr: Option<String>,
    /// All `w:styleId` values present in preserved `word/styles.xml`.
    pub style_ids: BTreeSet<String>,
    /// Map from lowercase style `w:name` -> original `w:styleId` in preserved `word/styles.xml`.
    pub style_name_to_id: BTreeMap<String, String>,
    /// All `Id` values present in preserved `word/_rels/document.xml.rels`.
    pub rel_ids: BTreeSet<String>,
    /// Relationship IDs excluded for security (e.g. blocked external image links/fallbacks).
    pub excluded_rel_ids: BTreeSet<String>,
    /// Original comment IDs present in preserved `word/comments.xml`.
    pub source_comment_ids: BTreeSet<u32>,
    /// Per-ID decoded content hashes of comments at read time (detects edits to existing comments).
    pub source_comment_hashes: BTreeMap<u32, u64>,
    /// Original footnote IDs present in preserved `word/footnotes.xml`.
    pub source_footnote_ids: BTreeSet<u32>,
    /// Per-ID decoded content hashes of footnotes at read time (detects edits to existing footnotes).
    pub source_footnote_hashes: BTreeMap<u32, u64>,
    /// Original endnote IDs present in preserved `word/endnotes.xml`.
    pub source_endnote_ids: BTreeSet<u32>,
    /// Per-ID decoded content hashes of endnotes at read time (detects edits to existing endnotes).
    pub source_endnote_hashes: BTreeMap<u32, u64>,
    pub has_numbering: bool,
    pub has_document_rels: bool,
    pub has_footnotes: bool,
    pub has_endnotes: bool,
    pub has_comments: bool,
}

impl fmt::Debug for DocxPreservedPackage {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("DocxPreservedPackage")
            .field("parts_count", &self.parts.len())
            .field("total_bytes", &self.total_bytes)
            .field("style_ids", &self.style_ids.len())
            .field("rel_ids", &self.rel_ids.len())
            .field("has_numbering", &self.has_numbering)
            .finish()
    }
}

fn is_safe_archive_path(path: &str) -> bool {
    !path.is_empty()
        && !path.starts_with('/')
        && !path.contains('\\')
        && !has_forbidden_char(path)
        && !path
            .split('/')
            .any(|seg| seg.is_empty() || seg == "." || seg == "..")
}

fn local_xml_name(name: &str) -> &str {
    name.rsplit_once(':').map_or(name, |(_, l)| l)
}

fn is_xml_archive_path(path: &str) -> bool {
    let lower = path.to_ascii_lowercase();
    lower.ends_with(".xml") || lower.ends_with(".rels") || lower.ends_with(".vml")
}

fn hash_comment_entry(c: &RichComment) -> u64 {
    let mut h = Fnv64::new();
    h.u32(c.id);
    h.str(&c.author);
    h.str(&c.date);
    h.str(&c.text);
    h.finish()
}

fn hash_note_entry(id: u32, text: &str) -> u64 {
    let mut h = Fnv64::new();
    h.u32(id);
    h.str(text);
    h.finish()
}

impl DocxPreservedPackage {
    /// Captures auxiliary ZIP parts strictly from raw `(path, bytes)` slices, returning
    /// `Err(ResourceBudgetExceeded)` past [`MAX_PRESERVED_PACKAGE_BYTES`] (16 MiB) or
    /// [`MAX_PRESERVED_PACKAGE_ENTRIES`], and failing closed on unsafe archive paths or unsafe XML
    /// (XXE / DOCTYPE).
    pub fn from_part_slices_strict<'a, I>(
        entries: I,
        doc_xml: &str,
        excluded_rel_ids: BTreeSet<String>,
        excluded_media_paths: &BTreeSet<String>,
    ) -> Result<Self, ConsorsOfficeError>
    where
        I: IntoIterator<Item = (&'a str, &'a [u8])>,
    {
        let mut parts: BTreeMap<String, Vec<u8>> = BTreeMap::new();
        let mut total_bytes: usize = 0;

        for (path, data) in entries {
            if path == WORD_DOCUMENT_PART || excluded_media_paths.contains(path) {
                continue;
            }
            if !is_safe_archive_path(path) {
                return Err(ConsorsOfficeError::SecurityViolation(format!(
                    "보존 대상 DOCX 파트 경로가 안전하지 않습니다: '{path}'"
                )));
            }
            if parts.len() >= MAX_PRESERVED_PACKAGE_ENTRIES {
                return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                    "보존 대상 DOCX 보조 파트 수가 상한({MAX_PRESERVED_PACKAGE_ENTRIES})을 초과했습니다."
                )));
            }
            let next_total = total_bytes.saturating_add(data.len());
            if next_total > MAX_PRESERVED_PACKAGE_BYTES {
                return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                    "보존 대상 DOCX 보조 파트 합계 크기({next_total} bytes)가 상한({MAX_PRESERVED_PACKAGE_BYTES} bytes, 16 MiB)을 초과했습니다."
                )));
            }
            if is_xml_archive_path(path) {
                let text = std::str::from_utf8(data)
                    .map_err(|_| ConsorsOfficeError::InvalidUtf8(format!("{path} UTF-8 오류")))?;
                XmlSanitizer::validate_safe_xml(text)?;
            }
            total_bytes = next_total;
            parts.insert(path.to_string(), data.to_vec());
        }

        let (document_namespaces, mc_ignorable) = extract_document_root_attrs(doc_xml);
        let source_trailing_sect_pr = extract_trailing_sect_pr(doc_xml, &document_namespaces);

        let (style_ids, style_name_to_id) = parts
            .get(WORD_STYLES_PART)
            .and_then(|b| std::str::from_utf8(b).ok())
            .map(extract_style_ids_and_names)
            .unwrap_or_default();

        let (has_document_rels, mut rel_ids) = match parts
            .get(WORD_DOC_RELS_PART)
            .and_then(|b| std::str::from_utf8(b).ok())
        {
            Some(rels_xml) => (true, extract_rel_ids(rels_xml)),
            None => (false, BTreeSet::new()),
        };
        for rid in &excluded_rel_ids {
            rel_ids.remove(rid);
        }

        let source_comment_ids = parts
            .get(WORD_COMMENTS_PART)
            .and_then(|b| std::str::from_utf8(b).ok())
            .map(|xml| extract_element_w_ids(xml, "w:comment"))
            .unwrap_or_default();
        let source_footnote_ids = parts
            .get(WORD_FOOTNOTES_PART)
            .and_then(|b| std::str::from_utf8(b).ok())
            .map(|xml| extract_element_w_ids(xml, "w:footnote"))
            .unwrap_or_default();
        let source_endnote_ids = parts
            .get(WORD_ENDNOTES_PART)
            .and_then(|b| std::str::from_utf8(b).ok())
            .map(|xml| extract_element_w_ids(xml, "w:endnote"))
            .unwrap_or_default();

        let has_numbering = parts.contains_key(WORD_NUMBERING_PART);
        let has_footnotes = parts.contains_key(WORD_FOOTNOTES_PART);
        let has_endnotes = parts.contains_key(WORD_ENDNOTES_PART);
        let has_comments = parts.contains_key(WORD_COMMENTS_PART);

        Ok(Self {
            parts,
            total_bytes,
            document_namespaces,
            mc_ignorable,
            source_fingerprint: DocxPackageFingerprint::default(),
            source_trailing_sect_pr,
            style_ids,
            style_name_to_id,
            rel_ids,
            excluded_rel_ids,
            source_comment_ids,
            source_comment_hashes: BTreeMap::new(),
            source_footnote_ids,
            source_footnote_hashes: BTreeMap::new(),
            source_endnote_ids,
            source_endnote_hashes: BTreeMap::new(),
            has_numbering,
            has_document_rels,
            has_footnotes,
            has_endnotes,
            has_comments,
        })
    }

    /// Captures auxiliary ZIP parts strictly, returning `Err(ResourceBudgetExceeded)` past
    /// [`MAX_PRESERVED_PACKAGE_BYTES`] (16 MiB) or [`MAX_PRESERVED_PACKAGE_ENTRIES`], and
    /// failing closed on unsafe archive paths or unsafe XML (XXE / DOCTYPE).
    pub fn from_zip_entries_strict(
        entries: &[ZipArchiveEntry],
        doc_xml: &str,
        excluded_rel_ids: BTreeSet<String>,
        excluded_media_paths: &BTreeSet<String>,
    ) -> Result<Self, ConsorsOfficeError> {
        Self::from_part_slices_strict(
            entries.iter().map(|e| (e.path.as_str(), e.data.as_slice())),
            doc_xml,
            excluded_rel_ids,
            excluded_media_paths,
        )
    }

    /// Excludes blocked relationship IDs and unreferenced fallback media parts discovered during
    /// body decoding so blocked external images or fallbacks are never re-emitted on save.
    pub fn exclude_blocked(&mut self, rel_ids: BTreeSet<String>, media_paths: &BTreeSet<String>) {
        for rid in rel_ids {
            self.rel_ids.remove(&rid);
            self.excluded_rel_ids.insert(rid);
        }
        for path in media_paths {
            if let Some(removed) = self.parts.remove(path) {
                self.total_bytes = self.total_bytes.saturating_sub(removed.len());
            }
        }
    }

    /// Records post-decode semantic snapshots (`source_fingerprint` and per-ID note/comment content
    /// hashes) so the surgical writer detects any edit to existing notes/comments/styles.
    pub fn record_decoded_state(&mut self, doc: &RichDocument) {
        self.source_fingerprint = DocxPackageFingerprint::of(doc);
        self.source_comment_hashes.clear();
        for c in &doc.comments {
            self.source_comment_hashes
                .insert(c.id, hash_comment_entry(c));
        }
        self.source_footnote_hashes.clear();
        self.source_endnote_hashes.clear();
        for n in &doc.notes {
            match n.kind {
                RichNoteKind::Footnote => {
                    self.source_footnote_hashes
                        .insert(n.id, hash_note_entry(n.id, &n.text));
                }
                RichNoteKind::Endnote => {
                    self.source_endnote_hashes
                        .insert(n.id, hash_note_entry(n.id, &n.text));
                }
            }
        }
    }

    /// Validates Fail-Closed bounds, archive path safety, and XML safety on a preserved package
    /// before save or during document invariant verification.
    pub fn validate(&self) -> Result<(), ConsorsOfficeError> {
        if self.parts.len() > MAX_PRESERVED_PACKAGE_ENTRIES {
            return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                "보존된 DOCX 보조 파트 수({})가 허용 상한({MAX_PRESERVED_PACKAGE_ENTRIES})을 초과했습니다.",
                self.parts.len()
            )));
        }
        let mut actual_bytes = 0usize;
        for (path, data) in &self.parts {
            if !is_safe_archive_path(path) {
                return Err(ConsorsOfficeError::SecurityViolation(format!(
                    "보존된 DOCX 파트 경로가 안전하지 않습니다: '{path}'"
                )));
            }
            actual_bytes = actual_bytes.saturating_add(data.len());
            if actual_bytes > MAX_PRESERVED_PACKAGE_BYTES {
                return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                    "보존된 DOCX 보조 파트 합계 크기가 허용 상한({MAX_PRESERVED_PACKAGE_BYTES} bytes, 16 MiB)을 초과했습니다."
                )));
            }
            if is_xml_archive_path(path) {
                let text = std::str::from_utf8(data)
                    .map_err(|_| ConsorsOfficeError::InvalidUtf8(format!("{path} UTF-8 오류")))?;
                XmlSanitizer::validate_safe_xml(text)?;
            }
        }
        if self.total_bytes > MAX_PRESERVED_PACKAGE_BYTES {
            return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                "보존된 DOCX 보조 파트 합계 크기({})가 허용 상한({MAX_PRESERVED_PACKAGE_BYTES} bytes, 16 MiB)을 초과했습니다.",
                self.total_bytes
            )));
        }
        Ok(())
    }

    /// Returns the preservation context reflecting which auxiliary parts are retained in this package.
    pub fn preservation_context(&self) -> DocxPreservationContext<'_> {
        DocxPreservationContext {
            extra_namespaces: &self.document_namespaces,
            preserved_style_ids: self
                .parts
                .contains_key(WORD_STYLES_PART)
                .then_some(&self.style_ids),
            has_numbering: self.has_numbering,
            preserved_rel_ids: self.has_document_rels.then_some(&self.rel_ids),
            blocked_rel_ids: (!self.excluded_rel_ids.is_empty()).then_some(&self.excluded_rel_ids),
            has_footnotes: self.has_footnotes,
            has_endnotes: self.has_endnotes,
            has_comments: self.has_comments,
        }
    }

    pub fn part_str(&self, path: &str) -> Option<&str> {
        self.parts
            .get(path)
            .and_then(|b| std::str::from_utf8(b).ok())
    }
}

fn extract_document_root_attrs(doc_xml: &str) -> (Vec<(String, String)>, Option<String>) {
    let mut reader = strict_reader(doc_xml);
    let mut extra_ns = Vec::new();
    let mut mc_ignorable = None;
    loop {
        match reader.read_event() {
            Ok(Event::Start(ref e) | Event::Empty(ref e)) => {
                if e.name().as_ref() == "w:document" {
                    if let Some(attrs) = attrs_of(e) {
                        for (k, v) in attrs {
                            if k == "mc:Ignorable" {
                                if !v.is_empty() && !has_forbidden_char(&v) {
                                    mc_ignorable = Some(v);
                                }
                            } else if k.starts_with("xmlns:")
                                && !DOCX_ROOT_NAMESPACES.iter().any(|(base, _)| *base == k)
                            {
                                extra_ns.push((k, v));
                            }
                        }
                    }
                }
                break;
            }
            Ok(Event::Eof) | Err(_) => break,
            _ => {}
        }
    }
    (extra_ns, mc_ignorable)
}

/// Extracts the trailing direct-child `<w:sectPr>...</w:sectPr>` immediately preceding `</w:body>`
/// in O(sectPr size) time without tokenizing the entire document body.
fn extract_trailing_sect_pr(doc_xml: &str, extra_ns: &[(String, String)]) -> Option<String> {
    let body_end = doc_xml.rfind("</w:body>")?;
    let trimmed = doc_xml.get(..body_end)?.trim_end();
    let raw = if trimmed.ends_with("</w:sectPr>") {
        let start = trimmed.rfind("<w:sectPr")?;
        let after = *trimmed.as_bytes().get(start + 9)?;
        if !matches!(after, b'>' | b' ' | b'\t' | b'\r' | b'\n') {
            return None;
        }
        trimmed.get(start..)?.trim()
    } else if trimmed.ends_with("/>") {
        let start = trimmed.rfind("<w:sectPr")?;
        let candidate = trimmed.get(start..)?.trim();
        let after = *candidate.as_bytes().get(9)?;
        if !matches!(after, b'/' | b' ' | b'\t' | b'\r' | b'\n') {
            return None;
        }
        // Ensure there is no earlier `>` between `<w:sectPr` and the closing `/>`.
        if candidate.get(..candidate.len() - 2)?.contains('>') {
            return None;
        }
        candidate
    } else {
        return None;
    };
    if raw.is_empty()
        || raw.len() > 64 * 1024
        || has_forbidden_char(raw)
        || XmlSanitizer::validate_safe_xml(raw).is_err()
    {
        return None;
    }
    // Validate well-formedness & namespace binding on the small trailing `<w:sectPr>` fragment only.
    let mut check = strict_reader(raw);
    let mut scopes = Scopes::default();
    let mut root_ns: Vec<(String, String)> = DOCX_ROOT_NAMESPACES
        .iter()
        .map(|(k, v)| ((*k).to_string(), (*v).to_string()))
        .collect();
    for (k, v) in extra_ns {
        if !root_ns.iter().any(|(b, _)| b == k) {
            root_ns.push((k.clone(), v.clone()));
        }
    }
    scopes.enter("w:document", &root_ns).ok()?;
    let mut depth = 0usize;
    let mut saw_root = false;
    let mut root_closed = false;
    loop {
        match check.read_event() {
            Ok(Event::Start(ref e)) => {
                if root_closed {
                    return None;
                }
                let tag = e.name();
                let name = tag.as_ref();
                if !saw_root {
                    if name != "w:sectPr" {
                        return None;
                    }
                    saw_root = true;
                }
                let attrs = attrs_of(e)?;
                scopes.enter_collecting_rels(name, &attrs).ok()?;
                depth += 1;
            }
            Ok(Event::Empty(ref e)) => {
                if root_closed {
                    return None;
                }
                let tag = e.name();
                let name = tag.as_ref();
                if !saw_root {
                    if name != "w:sectPr" {
                        return None;
                    }
                    saw_root = true;
                    root_closed = true;
                }
                let attrs = attrs_of(e)?;
                scopes.enter_collecting_rels(name, &attrs).ok()?;
                scopes.leave();
            }
            Ok(Event::End(ref e)) => {
                if depth == 0 {
                    return None;
                }
                depth -= 1;
                scopes.leave();
                if depth == 0 {
                    if e.name().as_ref() != "w:sectPr" {
                        return None;
                    }
                    root_closed = true;
                }
            }
            Ok(Event::Eof) => break,
            Ok(Event::Decl(_) | Event::PI(_) | Event::DocType(_)) | Err(_) => return None,
            _ => {}
        }
    }
    (saw_root && root_closed && depth == 0).then(|| raw.to_string())
}

fn extract_style_ids_and_names(styles_xml: &str) -> (BTreeSet<String>, BTreeMap<String, String>) {
    let mut ids = BTreeSet::new();
    let mut name_to_id = BTreeMap::new();
    let mut reader = strict_reader(styles_xml);
    let mut current_style_id: Option<String> = None;
    loop {
        match reader.read_event() {
            Ok(Event::Start(ref e)) => {
                let tag = e.name();
                if tag.as_ref() == "w:style" {
                    current_style_id = attrs_of(e)
                        .and_then(|a| a.into_iter().find(|(k, _)| k == "w:styleId"))
                        .map(|(_, v)| v);
                    if let Some(ref sid) = current_style_id {
                        if !sid.is_empty() {
                            ids.insert(sid.clone());
                        }
                    }
                } else if tag.as_ref() == "w:name" {
                    if let Some(ref sid) = current_style_id {
                        if let Some(name) = attrs_of(e)
                            .and_then(|a| a.into_iter().find(|(k, _)| k == "w:val"))
                            .map(|(_, v)| v)
                        {
                            name_to_id
                                .entry(name.to_ascii_lowercase())
                                .or_insert_with(|| sid.clone());
                        }
                    }
                }
            }
            Ok(Event::Empty(ref e)) => {
                let tag = e.name();
                if tag.as_ref() == "w:style" {
                    if let Some(sid) = attrs_of(e)
                        .and_then(|a| a.into_iter().find(|(k, _)| k == "w:styleId"))
                        .map(|(_, v)| v)
                    {
                        if !sid.is_empty() {
                            ids.insert(sid);
                        }
                    }
                } else if tag.as_ref() == "w:name" {
                    if let Some(ref sid) = current_style_id {
                        if let Some(name) = attrs_of(e)
                            .and_then(|a| a.into_iter().find(|(k, _)| k == "w:val"))
                            .map(|(_, v)| v)
                        {
                            name_to_id
                                .entry(name.to_ascii_lowercase())
                                .or_insert_with(|| sid.clone());
                        }
                    }
                }
            }
            Ok(Event::End(ref e)) => {
                if e.name().as_ref() == "w:style" {
                    current_style_id = None;
                }
            }
            Ok(Event::Eof) | Err(_) => break,
            _ => {}
        }
    }
    (ids, name_to_id)
}

fn extract_rel_ids(rels_xml: &str) -> BTreeSet<String> {
    let mut ids = BTreeSet::new();
    let mut reader = strict_reader(rels_xml);
    loop {
        match reader.read_event() {
            Ok(Event::Start(ref e) | Event::Empty(ref e))
                if local_xml_name(e.name().as_ref()) == "Relationship" =>
            {
                if let Some(id) = attrs_of(e)
                    .and_then(|a| a.into_iter().find(|(k, _)| k == "Id"))
                    .map(|(_, v)| v)
                {
                    if !id.is_empty() {
                        ids.insert(id);
                    }
                }
            }
            Ok(Event::Eof) | Err(_) => break,
            _ => {}
        }
    }
    ids
}

fn extract_element_w_ids(xml: &str, element_name: &str) -> BTreeSet<u32> {
    let mut ids = BTreeSet::new();
    let mut reader = strict_reader(xml);
    loop {
        match reader.read_event() {
            Ok(Event::Start(ref e) | Event::Empty(ref e)) if e.name().as_ref() == element_name => {
                if let Some(id) = attrs_of(e)
                    .and_then(|a| a.into_iter().find(|(k, _)| k == "w:id"))
                    .and_then(|(_, v)| v.trim().parse::<i64>().ok())
                    .filter(|&v| v > 0)
                    .and_then(|v| u32::try_from(v).ok())
                {
                    ids.insert(id);
                }
            }
            Ok(Event::Eof) | Err(_) => break,
            _ => {}
        }
    }
    ids
}

// ---------------------------------------------------------------- Preserved <w:tbl> XML

/// Per-cell semantic fingerprint captured when decoding a DOCX `<w:tbl>`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PreservedCellFingerprint {
    pub row: u32,
    pub col: u32,
    pub text_fp: u64,
    pub paras_fp: u64,
    pub paras_style_fp: u64,
}

/// Validated raw `<w:tbl>...</w:tbl>` bytes together with full, structural, and per-cell
/// deterministic fingerprints for verbatim reuse or surgical cell-level text patching.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RichPreservedTableXml {
    pub raw_xml: String,
    pub full_fingerprint: u64,
    pub structure_fingerprint: u64,
    pub cell_fingerprints: Vec<PreservedCellFingerprint>,
}

/// Optional preserved DOCX `<w:tbl>` XML attached to [`RichTable`].
///
/// Ignored in semantic equality (`PartialEq`/`Eq`) so tables with identical cells and styles
/// compare equal regardless of origin.
#[derive(Clone, Default)]
pub struct PreservedTableXmlSlot(pub Option<Box<RichPreservedTableXml>>);

impl fmt::Debug for PreservedTableXmlSlot {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self.0.as_deref() {
            None => f.write_str("None"),
            Some(v) => f
                .debug_struct("PreservedTableXml")
                .field("bytes", &v.raw_xml.len())
                .field("cells", &v.cell_fingerprints.len())
                .finish(),
        }
    }
}

impl PartialEq for PreservedTableXmlSlot {
    fn eq(&self, _other: &Self) -> bool {
        true
    }
}

impl Eq for PreservedTableXmlSlot {}

impl PreservedTableXmlSlot {
    pub fn as_ref(&self) -> Option<&RichPreservedTableXml> {
        self.0.as_deref()
    }

    pub fn set(&mut self, value: RichPreservedTableXml) {
        self.0 = Some(Box::new(value));
    }

    pub fn clear(&mut self) {
        self.0 = None;
    }

    pub fn byte_len(&self) -> usize {
        self.0.as_deref().map_or(0, |v| v.raw_xml.len())
    }
}

fn hash_cell_text(text: &str) -> u64 {
    let mut h = Fnv64::new();
    h.str(text);
    h.finish()
}

fn hash_cell_paragraphs(paras: &[RichCellParagraph]) -> u64 {
    let mut h = Fnv64::new();
    h.usize(paras.len());
    for p in paras {
        h.str(&format!("{:?}|{:?}", p.alignment, p.line_spacing));
        h.usize(p.runs.len());
        for r in &p.runs {
            hash_run_into(&mut h, r);
        }
    }
    h.finish()
}

/// Hashes only formatting/layout of cell paragraphs (excluding plain text), so we can distinguish
/// a pure cell-text edit from a run-formatting edit.
fn hash_cell_paragraphs_style_only(paras: &[RichCellParagraph]) -> u64 {
    let mut h = Fnv64::new();
    h.usize(paras.len());
    for p in paras {
        h.str(&format!("{:?}|{:?}", p.alignment, p.line_spacing));
        h.usize(p.runs.len());
        for r in &p.runs {
            h.bool(r.bold);
            h.bool(r.italic);
            h.bool(r.underline);
            h.bool(r.strike);
            h.opt_u16(r.size_half_pt);
            h.opt_str(r.font.as_deref());
            h.opt_str(r.font_east_asia.as_deref());
            h.opt_str(r.color.as_deref());
            h.opt_str(r.highlight.as_deref());
            h.opt_str(r.link.as_deref());
        }
    }
    h.finish()
}

/// Computes the structural fingerprint of `table` (row/col dimensions, merges, links, column
/// widths, cell styles, cell images, header rows — excluding cell text).
pub fn docx_table_structure_fingerprint(table: &RichTable) -> u64 {
    let mut h = Fnv64::new();
    h.usize(table.rows.len());
    for row in &table.rows {
        h.usize(row.len());
    }
    h.u32(table.header_rows);
    h.usize(table.merges.len());
    for CellMerge {
        row,
        col,
        row_span,
        col_span,
    } in &table.merges
    {
        h.u32(*row);
        h.u32(*col);
        h.u32(*row_span);
        h.u32(*col_span);
    }
    h.usize(table.links.len());
    for l in &table.links {
        h.u32(l.row);
        h.u32(l.col);
        h.u32(l.start);
        h.u32(l.end);
        h.str(&l.url);
    }
    h.usize(table.col_widths_twips.len());
    for &w in &table.col_widths_twips {
        h.u32(w);
    }
    h.usize(table.cell_styles.len());
    for st in &table.cell_styles {
        h.str(&format!("{st:?}"));
    }
    h.usize(table.cell_images.len());
    for ci in &table.cell_images {
        h.u32(ci.row);
        h.u32(ci.col);
        h.usize(ci.image.bytes().len());
        h.str(ci.image.alt());
    }
    h.finish()
}

/// Computes per-cell fingerprints in row-major order for `table`.
pub fn docx_table_cell_fingerprints(table: &RichTable) -> Vec<PreservedCellFingerprint> {
    let mut paras_map: HashMap<(u32, u32), &TableCellParagraphs> =
        HashMap::with_capacity(table.cell_paragraphs.len());
    for cp in &table.cell_paragraphs {
        paras_map.insert((cp.row, cp.col), cp);
    }
    let mut out = Vec::new();
    for (r, row) in table.rows.iter().enumerate() {
        for (c, cell) in row.iter().enumerate() {
            let (ru, cu) = (r as u32, c as u32);
            let (paras_fp, paras_style_fp) = match paras_map.get(&(ru, cu)) {
                Some(cp) => (
                    hash_cell_paragraphs(&cp.paragraphs),
                    hash_cell_paragraphs_style_only(&cp.paragraphs),
                ),
                None => (0, 0),
            };
            out.push(PreservedCellFingerprint {
                row: ru,
                col: cu,
                text_fp: hash_cell_text(cell),
                paras_fp,
                paras_style_fp,
            });
        }
    }
    out
}

/// Computes the full semantic fingerprint of `table` (structure + all cells + cell paragraphs).
pub fn docx_table_full_fingerprint(table: &RichTable) -> u64 {
    let mut h = Fnv64::new();
    h.write_bytes(&docx_table_structure_fingerprint(table).to_le_bytes());
    for row in &table.rows {
        for cell in row {
            h.str(cell);
        }
    }
    h.usize(table.cell_paragraphs.len());
    for cp in &table.cell_paragraphs {
        h.u32(cp.row);
        h.u32(cp.col);
        h.write_bytes(&hash_cell_paragraphs(&cp.paragraphs).to_le_bytes());
    }
    h.finish()
}

/// Validates that `raw` is a single well-formed, bounded (`<= 512 KiB`, depth `<= 48`), safe
/// `<w:tbl>...</w:tbl>` XML fragment valid under `ctx`.
pub fn validate_preserved_docx_table(
    raw: &str,
    ctx: Option<&DocxPreservationContext<'_>>,
) -> Option<String> {
    if raw.is_empty()
        || raw.len() > MAX_PRESERVED_TABLE_XML_BYTES
        || has_forbidden_char(raw)
        || XmlSanitizer::validate_safe_xml(raw).is_err()
    {
        return None;
    }
    let trimmed = raw.trim();
    if !trimmed.starts_with("<w:tbl") {
        return None;
    }
    let after_name = trimmed.as_bytes().get(6)?;
    if !matches!(after_name, b'>' | b'/' | b' ' | b'\t' | b'\r' | b'\n') {
        return None;
    }

    let default_ctx = DocxPreservationContext::default();
    let ctx = ctx.unwrap_or(&default_ctx);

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
                    if name != "w:tbl" {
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
                if depth > MAX_PRESERVED_TABLE_DEPTH {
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
                    if name != "w:tbl" {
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
                    if name != "w:tbl" {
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

/// Returns `true` when `raw` is a validated preserved `<w:tbl>` fragment under `ctx`.
pub fn is_valid_preserved_docx_table(raw: &str, ctx: Option<&DocxPreservationContext<'_>>) -> bool {
    validate_preserved_docx_table(raw, ctx).is_some()
}

/// Extracts all `w14:paraId` attribute values (uppercased) inside a preserved `<w:tbl>` fragment.
pub fn extract_docx_table_para_ids(raw: &str) -> Vec<String> {
    let mut ids = Vec::new();
    let mut reader = strict_reader(raw);
    loop {
        match reader.read_event() {
            Ok(Event::Start(ref e) | Event::Empty(ref e)) if e.name().as_ref() == "w:p" => {
                if let Some(attrs) = attrs_of(e) {
                    if let Some((_, v)) = attrs.into_iter().find(|(k, _)| k == "w14:paraId") {
                        let up = v.trim().to_ascii_uppercase();
                        if !up.is_empty() {
                            ids.push(up);
                        }
                    }
                }
            }
            Ok(Event::Eof) | Err(_) => break,
            _ => {}
        }
    }
    ids
}

fn format_docx_cell_text_runs(out: &mut String, text: &str) {
    if text.is_empty() {
        out.push_str("<w:t/>");
        return;
    }
    let normalized: Cow<'_, str> = if text.contains('\r') {
        Cow::Owned(text.replace("\r\n", "\n").replace('\r', "\n"))
    } else {
        Cow::Borrowed(text)
    };
    for (l_idx, line) in normalized.split('\n').enumerate() {
        if l_idx > 0 {
            out.push_str("<w:br/>");
        }
        for (t_idx, seg) in line.split('\t').enumerate() {
            if t_idx > 0 {
                out.push_str("<w:tab/>");
            }
            if !seg.is_empty() {
                let needs_preserve =
                    seg.starts_with(char::is_whitespace) || seg.ends_with(char::is_whitespace);
                if needs_preserve {
                    out.push_str("<w:t xml:space=\"preserve\">");
                } else {
                    out.push_str("<w:t>");
                }
                out.push_str(&XmlSanitizer::escape(seg));
                out.push_str("</w:t>");
            }
        }
    }
}

fn run_contains_w_t(run_xml: &str) -> bool {
    let mut reader = strict_reader(run_xml);
    loop {
        match reader.read_event() {
            Ok(Event::Start(ref e) | Event::Empty(ref e)) if e.name().as_ref() == "w:t" => {
                return true;
            }
            Ok(Event::Eof) | Err(_) => return false,
            _ => {}
        }
    }
}

/// Returns `true` only when `p_xml` contains exclusively `<w:pPr>` and plain text runs (`<w:r>`
/// with only `<w:rPr>`, `<w:t>`, `<w:br>`, `<w:tab>`, `<w:cr>`), so dropping/merging trailing
/// paragraphs during a multi-paragraph cell edit cannot silently discard drawings, bookmarks,
/// comments, footnotes, or fields.
fn para_is_pure_text(p_xml: &str) -> bool {
    let mut reader = strict_reader(p_xml);
    let mut depth = 0usize;
    let mut in_ppr_or_rpr = 0usize;
    loop {
        match reader.read_event() {
            Ok(Event::Start(ref e)) => {
                let tag = e.name();
                let name = tag.as_ref();
                depth += 1;
                if in_ppr_or_rpr > 0 {
                    continue;
                }
                if depth == 1 {
                    if name != "w:p" {
                        return false;
                    }
                } else if depth == 2 {
                    if name == "w:pPr" {
                        in_ppr_or_rpr = depth;
                    } else if name != "w:r" {
                        return false;
                    }
                } else if depth == 3 {
                    if name == "w:rPr" {
                        in_ppr_or_rpr = depth;
                    } else if !matches!(name, "w:t" | "w:br" | "w:tab" | "w:cr") {
                        return false;
                    }
                } else {
                    return false;
                }
            }
            Ok(Event::Empty(ref e)) => {
                let tag = e.name();
                let name = tag.as_ref();
                if in_ppr_or_rpr > 0 {
                    continue;
                }
                if depth == 0 {
                    if name != "w:p" {
                        return false;
                    }
                } else if depth == 1 {
                    if !matches!(name, "w:pPr" | "w:r") {
                        return false;
                    }
                } else if depth == 2 {
                    if !matches!(name, "w:rPr" | "w:t" | "w:br" | "w:tab" | "w:cr") {
                        return false;
                    }
                } else {
                    return false;
                }
            }
            Ok(Event::End(_)) => {
                if in_ppr_or_rpr == depth {
                    in_ppr_or_rpr = 0;
                }
                depth = depth.saturating_sub(1);
            }
            Ok(Event::Eof) => return true,
            Err(_) => return false,
            _ => {}
        }
    }
}

/// Patches a single `<w:r>...</w:r>` keeping its opening tag and `<w:rPr>...</w:rPr>` intact
/// while replacing all inner text elements (`<w:t>`, `<w:br>`, `<w:tab>`, `<w:cr>`) with `new_text`
/// (or clearing them when `new_text` is `None`). Returns `(patched_run, kept_non_text_content)`.
fn patch_single_run_xml(run_xml: &str, new_text: Option<&str>) -> Option<(String, bool)> {
    let mut reader = strict_reader(run_xml);
    let mut depth = 0usize;
    let mut open_tag_end = 0usize;
    let mut rpr_span: Option<(usize, usize)> = None;
    let mut rpr_start: Option<usize> = None;
    let mut non_text_spans: Vec<(usize, usize)> = Vec::new();
    let mut non_text_start: Option<usize> = None;
    let mut skip_text_depth = 0usize;
    let mut is_empty_run = false;

    loop {
        let ev_start = reader.buffer_position() as usize;
        match reader.read_event() {
            Ok(Event::Start(ref e)) => {
                let ev_end = reader.buffer_position() as usize;
                let tag = e.name();
                let name = tag.as_ref();
                depth += 1;
                if depth == 1 {
                    if name != "w:r" {
                        return None;
                    }
                    open_tag_end = ev_end;
                } else if depth == 2 {
                    if name == "w:rPr" {
                        rpr_start = Some(ev_start);
                    } else if matches!(name, "w:t" | "w:br" | "w:tab" | "w:cr") {
                        skip_text_depth = depth;
                    } else {
                        non_text_start = Some(ev_start);
                    }
                }
            }
            Ok(Event::Empty(ref e)) => {
                let ev_end = reader.buffer_position() as usize;
                let tag = e.name();
                let name = tag.as_ref();
                if depth == 0 {
                    if name != "w:r" {
                        return None;
                    }
                    is_empty_run = true;
                    open_tag_end = ev_end;
                } else if depth == 1 {
                    if name == "w:rPr" {
                        rpr_span = Some((ev_start, ev_end));
                    } else if !matches!(name, "w:t" | "w:br" | "w:tab" | "w:cr") {
                        non_text_spans.push((ev_start, ev_end));
                    }
                }
            }
            Ok(Event::End(ref e)) => {
                let ev_end = reader.buffer_position() as usize;
                let tag = e.name();
                let name = tag.as_ref();
                if depth == 2 {
                    if name == "w:rPr" {
                        if let Some(s) = rpr_start.take() {
                            rpr_span = Some((s, ev_end));
                        }
                    } else if skip_text_depth == 2 {
                        skip_text_depth = 0;
                    } else if let Some(s) = non_text_start.take() {
                        non_text_spans.push((s, ev_end));
                    }
                }
                depth = depth.saturating_sub(1);
            }
            Ok(Event::Eof) => break,
            Err(_) => return None,
            _ => {}
        }
    }

    let has_non_text = !non_text_spans.is_empty();
    if new_text.is_none() && !has_non_text {
        return Some((String::new(), false));
    }

    let mut out = String::with_capacity(run_xml.len() + new_text.map_or(0, str::len) + 32);
    if is_empty_run {
        let trimmed = run_xml.trim_end();
        let prefix = trimmed.strip_suffix("/>")?;
        out.push_str(prefix);
        out.push('>');
    } else {
        out.push_str(run_xml.get(..open_tag_end)?);
    }
    if let Some((s, e)) = rpr_span {
        out.push_str(run_xml.get(s..e)?);
    }
    for (s, e) in non_text_spans {
        out.push_str(run_xml.get(s..e)?);
    }
    if let Some(text) = new_text {
        format_docx_cell_text_runs(&mut out, text);
    }
    out.push_str("</w:r>");
    Some((out, has_non_text))
}

/// Surgically replaces the text inside a single `<w:p>...</w:p>` cell paragraph while keeping
/// `<w:p>` attributes, `<w:pPr>...</w:pPr>`, and the first run's `<w:rPr>...</w:rPr>` intact.
fn patch_single_cell_para_xml(p_xml: &str, new_text: &str) -> Option<String> {
    let mut reader = strict_reader(p_xml);
    let mut depth = 0usize;
    let mut open_tag_end = 0usize;
    let mut is_empty_p = false;
    let mut run_spans: Vec<(usize, usize)> = Vec::new();
    let mut run_start: Option<usize> = None;

    loop {
        let ev_start = reader.buffer_position() as usize;
        match reader.read_event() {
            Ok(Event::Start(ref e)) => {
                let ev_end = reader.buffer_position() as usize;
                let tag = e.name();
                let name = tag.as_ref();
                depth += 1;
                if depth == 1 {
                    if name != "w:p" {
                        return None;
                    }
                    open_tag_end = ev_end;
                } else if depth == 2 {
                    if name == "w:r" {
                        run_start = Some(ev_start);
                    } else if matches!(
                        name,
                        "w:hyperlink"
                            | "w:ins"
                            | "w:del"
                            | "w:fldSimple"
                            | "w:sdt"
                            | "w:smartTag"
                            | "w:moveFrom"
                            | "w:moveTo"
                            | "mc:AlternateContent"
                    ) {
                        // Complex inline wrapper in edited cell: fall back safely to full serializer.
                        return None;
                    }
                } else if matches!(name, "w:fldChar" | "mc:AlternateContent") {
                    return None;
                }
            }
            Ok(Event::Empty(ref e)) => {
                let ev_end = reader.buffer_position() as usize;
                let tag = e.name();
                let name = tag.as_ref();
                if depth == 0 {
                    if name != "w:p" {
                        return None;
                    }
                    is_empty_p = true;
                    open_tag_end = ev_end;
                } else if depth == 1 && name == "w:r" {
                    run_spans.push((ev_start, ev_end));
                } else if matches!(
                    name,
                    "w:fldChar"
                        | "w:hyperlink"
                        | "w:ins"
                        | "w:del"
                        | "w:fldSimple"
                        | "w:sdt"
                        | "w:smartTag"
                        | "w:moveFrom"
                        | "w:moveTo"
                        | "mc:AlternateContent"
                ) {
                    return None;
                }
            }
            Ok(Event::End(ref e)) => {
                let ev_end = reader.buffer_position() as usize;
                if depth == 2 && e.name().as_ref() == "w:r" {
                    if let Some(s) = run_start.take() {
                        run_spans.push((s, ev_end));
                    }
                }
                depth = depth.saturating_sub(1);
            }
            Ok(Event::Eof) => break,
            Err(_) => return None,
            _ => {}
        }
    }

    if is_empty_p {
        let trimmed = p_xml.trim_end();
        let prefix = trimmed.strip_suffix("/>")?;
        let mut out = String::with_capacity(p_xml.len() + new_text.len() + 48);
        out.push_str(prefix);
        out.push_str("><w:r>");
        format_docx_cell_text_runs(&mut out, new_text);
        out.push_str("</w:r></w:p>");
        return Some(out);
    }

    if run_spans.is_empty() {
        let close_pos = p_xml.rfind("</w:p>")?;
        let mut out = String::with_capacity(p_xml.len() + new_text.len() + 48);
        out.push_str(p_xml.get(..close_pos)?);
        out.push_str("<w:r>");
        format_docx_cell_text_runs(&mut out, new_text);
        out.push_str("</w:r></w:p>");
        return Some(out);
    }

    // Prefer the first run that already contains a `<w:t>` element (not `<w:tab/>`) as host run.
    let host_idx = run_spans
        .iter()
        .position(|&(s, e)| p_xml.get(s..e).is_some_and(run_contains_w_t))
        .unwrap_or(0);

    let mut out = String::with_capacity(p_xml.len() + new_text.len() + 32);
    let mut cursor = 0usize;
    let _ = open_tag_end;
    for (idx, &(rs, re)) in run_spans.iter().enumerate() {
        out.push_str(p_xml.get(cursor..rs)?);
        let run_slice = p_xml.get(rs..re)?;
        let replacement = if idx == host_idx {
            patch_single_run_xml(run_slice, Some(new_text))?.0
        } else {
            patch_single_run_xml(run_slice, None)?.0
        };
        out.push_str(&replacement);
        cursor = re;
    }
    out.push_str(p_xml.get(cursor..)?);
    Some(out)
}

/// Surgically patches one `<w:tc>...</w:tc>` XML fragment to contain `new_text`, preserving
/// `<w:tcPr>`, `<w:pPr>`, and `<w:rPr>` byte-for-byte.
fn patch_single_tc_xml(tc_xml: &str, new_text: &str) -> Option<String> {
    let mut reader = strict_reader(tc_xml);
    let mut depth = 0usize;
    let mut para_spans: Vec<(usize, usize)> = Vec::new();
    let mut para_start: Option<usize> = None;

    loop {
        let ev_start = reader.buffer_position() as usize;
        match reader.read_event() {
            Ok(Event::Start(ref e)) => {
                let tag = e.name();
                let name = tag.as_ref();
                depth += 1;
                if depth == 1 && name != "w:tc" {
                    return None;
                }
                if depth > 1 && name == "w:tbl" {
                    // Nested table inside edited cell: fall back safely.
                    return None;
                }
                if depth == 2 && name == "w:p" {
                    para_start = Some(ev_start);
                }
            }
            Ok(Event::Empty(ref e)) => {
                let ev_end = reader.buffer_position() as usize;
                let tag = e.name();
                let name = tag.as_ref();
                if depth == 1 && name == "w:p" {
                    para_spans.push((ev_start, ev_end));
                }
            }
            Ok(Event::End(ref e)) => {
                let ev_end = reader.buffer_position() as usize;
                if depth == 2 && e.name().as_ref() == "w:p" {
                    if let Some(s) = para_start.take() {
                        para_spans.push((s, ev_end));
                    }
                }
                depth = depth.saturating_sub(1);
            }
            Ok(Event::Eof) => break,
            Err(_) => return None,
            _ => {}
        }
    }

    if para_spans.is_empty() {
        return None;
    }

    let lines: Vec<&str> = new_text.split('\n').collect();
    let per_para_match = para_spans.len() > 1 && lines.len() == para_spans.len();

    // When collapsing/merging a multi-paragraph cell, never discard trailing paragraphs that hold
    // non-text objects (drawings, bookmarks, comments, footnotes, fields) — fall back cleanly.
    if !per_para_match && para_spans.len() > 1 {
        for &(ps, pe) in &para_spans[1..] {
            let p_slice = tc_xml.get(ps..pe)?;
            if !para_is_pure_text(p_slice) {
                return None;
            }
        }
    }

    let mut out = String::with_capacity(tc_xml.len() + new_text.len() + 32);
    let mut cursor = 0usize;
    for (idx, &(ps, pe)) in para_spans.iter().enumerate() {
        out.push_str(tc_xml.get(cursor..ps)?);
        let p_slice = tc_xml.get(ps..pe)?;
        if per_para_match {
            out.push_str(&patch_single_cell_para_xml(p_slice, lines[idx])?);
        } else if idx == 0 {
            out.push_str(&patch_single_cell_para_xml(p_slice, new_text)?);
        }
        cursor = pe;
    }
    out.push_str(tc_xml.get(cursor..)?);
    Some(out)
}

/// Attempts to emit a preserved `<w:tbl>` either verbatim (when completely untouched) or via
/// surgical cell-level `<w:t>` patching (when table structure is unchanged and only cell texts
/// changed). Returns `None` if structural edits occurred or validation fails, so the caller
/// cleanly falls back to the full table serializer.
pub fn patch_docx_table_xml(
    preserved: &RichPreservedTableXml,
    table: &RichTable,
    ctx: Option<&DocxPreservationContext<'_>>,
    seen_para_ids: &mut HashSet<String>,
) -> Option<String> {
    if !is_valid_preserved_docx_table(&preserved.raw_xml, ctx) {
        return None;
    }

    // Guard against duplicate `w14:paraId` across cloned tables in the same document.
    let tbl_para_ids = extract_docx_table_para_ids(&preserved.raw_xml);
    if tbl_para_ids.iter().any(|id| seen_para_ids.contains(id)) {
        return None;
    }

    // Fast path: table is 100% untouched.
    if preserved.full_fingerprint == docx_table_full_fingerprint(table) {
        for id in tbl_para_ids {
            seen_para_ids.insert(id);
        }
        return Some(preserved.raw_xml.clone());
    }

    // Structural change check: row/col counts, merges, widths, styles, links, images, headers.
    if preserved.structure_fingerprint != docx_table_structure_fingerprint(table) {
        return None;
    }

    // Identify cells whose text changed without formatting changes in cell_paragraphs.
    let mut cur_paras_map: HashMap<(u32, u32), &TableCellParagraphs> =
        HashMap::with_capacity(table.cell_paragraphs.len());
    for cp in &table.cell_paragraphs {
        cur_paras_map.insert((cp.row, cp.col), cp);
    }

    let mut fp_map: HashMap<(usize, usize), PreservedCellFingerprint> =
        HashMap::with_capacity(preserved.cell_fingerprints.len());
    for cf in &preserved.cell_fingerprints {
        fp_map.insert((cf.row as usize, cf.col as usize), *cf);
    }

    let mut edited_cells: HashMap<(usize, usize), Cow<'_, str>> = HashMap::new();
    for (r, row) in table.rows.iter().enumerate() {
        for (c, cell_text) in row.iter().enumerate() {
            if has_forbidden_char(cell_text) {
                return None;
            }
            let prev = fp_map.get(&(r, c))?;
            let cur_text_fp = hash_cell_text(cell_text);
            let cur_cp = cur_paras_map.get(&(r as u32, c as u32)).copied();
            let (cur_paras_fp, cur_style_fp) = match cur_cp {
                Some(cp) => (
                    hash_cell_paragraphs(&cp.paragraphs),
                    hash_cell_paragraphs_style_only(&cp.paragraphs),
                ),
                None => (0, 0),
            };
            let text_changed = cur_text_fp != prev.text_fp;
            let paras_changed = cur_paras_fp != prev.paras_fp;
            if !text_changed && !paras_changed {
                continue;
            }
            // If cell_paragraphs formatting (bold/color/link/alignment/count) changed, fall back.
            if paras_changed && cur_style_fp != prev.paras_style_fp {
                return None;
            }
            let effective_text: Cow<'_, str> = if !text_changed && paras_changed {
                let cp = cur_cp?;
                let joined = cp
                    .paragraphs
                    .iter()
                    .map(|p| {
                        p.runs
                            .iter()
                            .map(|run| run.text.as_str())
                            .collect::<String>()
                    })
                    .collect::<Vec<_>>()
                    .join("\n");
                if has_forbidden_char(&joined) {
                    return None;
                }
                Cow::Owned(joined)
            } else {
                Cow::Borrowed(cell_text.as_str())
            };
            edited_cells.insert((r, c), effective_text);
        }
    }

    if edited_cells.is_empty() {
        for id in tbl_para_ids {
            seen_para_ids.insert(id);
        }
        return Some(preserved.raw_xml.clone());
    }

    // Locate `<w:tc>...</w:tc>` spans at outer table depth == 1, respecting `w:gridSpan` & `w:vMerge`.
    let raw = preserved.raw_xml.as_str();
    let mut reader = strict_reader(raw);
    let mut tbl_depth = 0usize;
    let mut in_tr = false;
    let mut row_idx = 0usize;
    let mut col_cursor = 0usize;
    let mut in_tc = false;
    let mut in_tc_pr = false;
    let mut tc_start = 0usize;
    let mut tc_grid_span = 1usize;
    let mut tc_is_vmerge_cont = false;
    let mut replacements: Vec<(usize, usize, String)> = Vec::new();
    let mut patched_coords: HashSet<(usize, usize)> = HashSet::new();

    loop {
        let ev_start = reader.buffer_position() as usize;
        match reader.read_event() {
            Ok(Event::Start(ref e)) => {
                let tag = e.name();
                let name = tag.as_ref();
                match name {
                    "w:tbl" => tbl_depth += 1,
                    "w:tr" if tbl_depth == 1 => {
                        in_tr = true;
                        col_cursor = 0;
                    }
                    "w:tc" if tbl_depth == 1 && in_tr => {
                        in_tc = true;
                        in_tc_pr = false;
                        tc_start = ev_start;
                        tc_grid_span = 1;
                        tc_is_vmerge_cont = false;
                    }
                    "w:tcPr" if tbl_depth == 1 && in_tc => in_tc_pr = true,
                    "w:gridSpan" if tbl_depth == 1 && in_tc_pr => {
                        if let Some(span) = attrs_of(e)
                            .and_then(|a| a.into_iter().find(|(k, _)| k == "w:val"))
                            .and_then(|(_, v)| v.trim().parse::<usize>().ok())
                            .filter(|&n| n >= 1)
                        {
                            tc_grid_span = span;
                        }
                    }
                    "w:vMerge" if tbl_depth == 1 && in_tc_pr => {
                        let restart = attrs_of(e)
                            .and_then(|a| a.into_iter().find(|(k, _)| k == "w:val"))
                            .is_some_and(|(_, v)| v == "restart");
                        if !restart {
                            tc_is_vmerge_cont = true;
                        }
                    }
                    _ => {}
                }
            }
            Ok(Event::Empty(ref e)) => {
                let tag = e.name();
                let name = tag.as_ref();
                if tbl_depth == 1 && in_tc_pr {
                    if name == "w:gridSpan" {
                        if let Some(span) = attrs_of(e)
                            .and_then(|a| a.into_iter().find(|(k, _)| k == "w:val"))
                            .and_then(|(_, v)| v.trim().parse::<usize>().ok())
                            .filter(|&n| n >= 1)
                        {
                            tc_grid_span = span;
                        }
                    } else if name == "w:vMerge" {
                        let restart = attrs_of(e)
                            .and_then(|a| a.into_iter().find(|(k, _)| k == "w:val"))
                            .is_some_and(|(_, v)| v == "restart");
                        if !restart {
                            tc_is_vmerge_cont = true;
                        }
                    }
                }
            }
            Ok(Event::End(ref e)) => {
                let ev_end = reader.buffer_position() as usize;
                let tag = e.name();
                let name = tag.as_ref();
                match name {
                    "w:tcPr" if tbl_depth == 1 && in_tc => in_tc_pr = false,
                    "w:tc" if tbl_depth == 1 && in_tc => {
                        let coord = (row_idx, col_cursor);
                        if !tc_is_vmerge_cont {
                            if let Some(new_text) = edited_cells.get(&coord) {
                                let tc_slice = raw.get(tc_start..ev_end)?;
                                let patched = patch_single_tc_xml(tc_slice, new_text.as_ref())?;
                                replacements.push((tc_start, ev_end, patched));
                                patched_coords.insert(coord);
                            }
                        }
                        col_cursor = col_cursor.saturating_add(tc_grid_span);
                        in_tc = false;
                        in_tc_pr = false;
                    }
                    "w:tr" if tbl_depth == 1 && in_tr => {
                        in_tr = false;
                        row_idx += 1;
                    }
                    "w:tbl" => tbl_depth = tbl_depth.saturating_sub(1),
                    _ => {}
                }
            }
            Ok(Event::Eof) => break,
            Err(_) => return None,
            _ => {}
        }
    }

    if patched_coords.len() != edited_cells.len() {
        return None;
    }

    let mut out = String::with_capacity(raw.len() + 64);
    let mut cursor = 0usize;
    for (s, e, rep) in replacements {
        out.push_str(raw.get(cursor..s)?);
        out.push_str(&rep);
        cursor = e;
    }
    out.push_str(raw.get(cursor..)?);

    // Final Fail-Closed validation of the patched `<w:tbl>` before emitting.
    let validated = validate_preserved_docx_table(&out, ctx)?;
    for id in tbl_para_ids {
        seen_para_ids.insert(id);
    }
    Some(validated)
}

// ---------------------------------------------------------------- Monotonic Collision-Free DocxIdPool

/// Deterministic monotonic ID allocator scanning an existing DOCX package so newly appended
/// relationships (`rIdN`), revisions/comments/bookmarks (`w:id`), styles (`EoStyleN`),
/// numbering definitions (`w:numId` / `w:abstractNumId`), drawing IDs, and media paths allocate
/// strictly above the existing maximums with zero collisions.
#[derive(Debug, Clone)]
pub struct DocxIdPool {
    next_rel_num: u64,
    used_rel_ids: HashSet<String>,
    next_w_id: u32,
    /// All `w:id` values present in the package (comments, notes, revisions, bookmarks).
    used_w_ids: HashSet<u32>,
    /// `w:id` values already committed in preserved XML or preserved note/comment parts.
    preserved_w_ids: HashSet<u32>,
    next_style_num: u32,
    used_style_ids: HashSet<String>,
    next_num_id: u32,
    next_abstract_num_id: u32,
    next_doc_pr_id: u32,
    next_media_num: usize,
    used_media_paths: HashSet<String>,
    used_part_paths: HashSet<String>,
}

impl Default for DocxIdPool {
    fn default() -> Self {
        Self {
            next_rel_num: 1,
            used_rel_ids: HashSet::new(),
            next_w_id: 1,
            used_w_ids: HashSet::new(),
            preserved_w_ids: HashSet::new(),
            next_style_num: 1,
            used_style_ids: HashSet::new(),
            next_num_id: 1,
            next_abstract_num_id: 1,
            next_doc_pr_id: 1,
            next_media_num: 1,
            used_media_paths: HashSet::new(),
            used_part_paths: HashSet::new(),
        }
    }
}

impl DocxIdPool {
    /// Builds a collision-free ID pool from `pkg` and all preserved/model IDs in `doc`.
    pub fn scan(pkg: &DocxPreservedPackage, doc: &RichDocument) -> Self {
        let mut pool = Self::default();

        // 1. Relationships (`rIdN`, arbitrary IDs, and excluded/blocked IDs so they are never reused)
        for rid in &pkg.rel_ids {
            pool.reserve_rel_id(rid);
        }
        for rid in &pkg.excluded_rel_ids {
            pool.reserve_rel_id(rid);
        }

        // 2. Styles (`w:styleId`)
        for sid in &pkg.style_ids {
            pool.reserve_style_id(sid);
        }

        // 3. Numbering (`w:numId`, `w:abstractNumId`)
        if let Some(num_xml) = pkg.part_str(WORD_NUMBERING_PART) {
            pool.scan_numbering_xml(num_xml);
        }

        // 4. Comments, footnotes, endnotes (`w:id`)
        for &id in &pkg.source_comment_ids {
            pool.reserve_preserved_w_id(id);
        }
        for &id in &pkg.source_footnote_ids {
            pool.reserve_preserved_w_id(id);
        }
        for &id in &pkg.source_endnote_ids {
            pool.reserve_preserved_w_id(id);
        }

        // 5. All preserved archive part paths + media paths (`word/media/imageN.*`)
        for path in pkg.parts.keys() {
            pool.used_part_paths.insert(path.clone());
            if path.starts_with("word/media/") {
                pool.reserve_media_path(path);
            }
        }

        // 6. Preserved body `<w:p>` and `<w:tbl>` fragments (scan `w:id`, `wp:docPr/@id`, `pic:cNvPr/@id`)
        for block in &doc.blocks {
            match block {
                RichBlock::Paragraph(p) => {
                    if let Some(preserved) = p.word.source_xml.as_ref() {
                        pool.scan_body_fragment(&preserved.raw_xml);
                    }
                }
                RichBlock::Table(t) => {
                    if let Some(preserved) = t.source_xml.as_ref() {
                        pool.scan_body_fragment(&preserved.raw_xml);
                    }
                }
                _ => {}
            }
        }

        // 7. Model comment/note IDs so newly allocated revision/bookmark IDs don't collide with
        //    newly appended comments or notes either!
        for c in &doc.comments {
            pool.reserve_w_id(c.id);
        }
        for n in &doc.notes {
            pool.reserve_w_id(n.id);
        }

        pool
    }

    pub fn reserve_rel_id(&mut self, id: &str) {
        self.used_rel_ids.insert(id.to_string());
        if let Some(n) = id.strip_prefix("rId").and_then(|s| s.parse::<u64>().ok()) {
            self.next_rel_num = self.next_rel_num.max(n.saturating_add(1));
        }
    }

    pub fn reserve_style_id(&mut self, id: &str) {
        self.used_style_ids.insert(id.to_string());
        if let Some(n) = id
            .strip_prefix("EoStyle")
            .and_then(|s| s.parse::<u32>().ok())
        {
            self.next_style_num = self.next_style_num.max(n.saturating_add(1));
        }
    }

    pub fn reserve_w_id(&mut self, id: u32) {
        if id > 0 {
            self.used_w_ids.insert(id);
            self.next_w_id = self.next_w_id.max(id.saturating_add(1));
        }
    }

    pub fn reserve_preserved_w_id(&mut self, id: u32) {
        if id > 0 {
            self.preserved_w_ids.insert(id);
            self.reserve_w_id(id);
        }
    }

    pub fn reserve_media_path(&mut self, path: &str) {
        self.used_media_paths.insert(path.to_string());
        if let Some(rest) = path.strip_prefix("word/media/image") {
            let digits: String = rest.chars().take_while(char::is_ascii_digit).collect();
            if let Ok(n) = digits.parse::<usize>() {
                self.next_media_num = self.next_media_num.max(n.saturating_add(1));
            }
        }
    }

    fn scan_numbering_xml(&mut self, xml: &str) {
        let mut reader = strict_reader(xml);
        loop {
            match reader.read_event() {
                Ok(Event::Start(ref e) | Event::Empty(ref e)) => {
                    let tag = e.name();
                    let name = tag.as_ref();
                    if name == "w:num" {
                        if let Some(n) = attrs_of(e)
                            .and_then(|a| a.into_iter().find(|(k, _)| k == "w:numId"))
                            .and_then(|(_, v)| v.trim().parse::<u32>().ok())
                        {
                            self.next_num_id = self.next_num_id.max(n.saturating_add(1));
                        }
                    } else if name == "w:abstractNum" {
                        if let Some(n) = attrs_of(e)
                            .and_then(|a| a.into_iter().find(|(k, _)| k == "w:abstractNumId"))
                            .and_then(|(_, v)| v.trim().parse::<u32>().ok())
                        {
                            self.next_abstract_num_id =
                                self.next_abstract_num_id.max(n.saturating_add(1));
                        }
                    }
                }
                Ok(Event::Eof) | Err(_) => break,
                _ => {}
            }
        }
    }

    fn scan_body_fragment(&mut self, xml: &str) {
        let mut reader = strict_reader(xml);
        loop {
            match reader.read_event() {
                Ok(Event::Start(ref e) | Event::Empty(ref e)) => {
                    let tag = e.name();
                    let name = tag.as_ref();
                    if matches!(
                        name,
                        "w:ins"
                            | "w:del"
                            | "w:tcPrChange"
                            | "w:trPrChange"
                            | "w:rPrChange"
                            | "w:pPrChange"
                            | "w:tblPrChange"
                            | "w:sectPrChange"
                            | "w:tblGridChange"
                            | "w:moveFrom"
                            | "w:moveTo"
                            | "w:moveFromRangeStart"
                            | "w:moveFromRangeEnd"
                            | "w:moveToRangeStart"
                            | "w:moveToRangeEnd"
                            | "w:bookmarkStart"
                            | "w:bookmarkEnd"
                            | "w:commentRangeStart"
                            | "w:commentRangeEnd"
                            | "w:commentReference"
                            | "w:footnoteReference"
                            | "w:endnoteReference"
                    ) {
                        if let Some(n) = attrs_of(e)
                            .and_then(|a| a.into_iter().find(|(k, _)| k == "w:id"))
                            .and_then(|(_, v)| v.trim().parse::<i64>().ok())
                            .filter(|&v| v > 0)
                            .and_then(|v| u32::try_from(v).ok())
                        {
                            self.reserve_preserved_w_id(n);
                        }
                    } else if matches!(name, "wp:docPr" | "pic:cNvPr") {
                        if let Some(n) = attrs_of(e)
                            .and_then(|a| a.into_iter().find(|(k, _)| k == "id"))
                            .and_then(|(_, v)| v.trim().parse::<u32>().ok())
                        {
                            self.next_doc_pr_id = self.next_doc_pr_id.max(n.saturating_add(1));
                        }
                    }
                }
                Ok(Event::Eof) | Err(_) => break,
                _ => {}
            }
        }
    }

    /// Allocates the next collision-free `rIdN` relationship ID.
    pub fn alloc_rel_id(&mut self) -> String {
        loop {
            let candidate = format!("rId{}", self.next_rel_num);
            self.next_rel_num = self.next_rel_num.saturating_add(1);
            if self.used_rel_ids.insert(candidate.clone()) {
                return candidate;
            }
        }
    }

    /// Allocates a collision-free relationship ID with `prefix` (e.g. `rIdExtImg1`).
    pub fn alloc_rel_id_with_prefix(&mut self, prefix: &str) -> String {
        let mut seq = 1usize;
        loop {
            let candidate = format!("{prefix}{seq}");
            if self.used_rel_ids.insert(candidate.clone()) {
                return candidate;
            }
            seq += 1;
        }
    }

    /// Allocates the next collision-free `w:id` across revisions, comments, and bookmarks.
    pub fn alloc_w_id(&mut self) -> u32 {
        loop {
            let id = self.next_w_id.max(1);
            self.next_w_id = id.saturating_add(1);
            if self.used_w_ids.insert(id) {
                return id;
            }
        }
    }

    /// Resolves a revision `w:id` for a regenerated `<w:ins>`/`<w:del>`: keeps `requested` when it
    /// is positive and does not collide with any preserved or already-emitted `w:id`; otherwise
    /// allocates a fresh monotonic ID from the pool.
    pub fn resolve_revision_id(
        &mut self,
        requested: u32,
        emitted_rev_ids: &mut HashSet<u32>,
    ) -> u32 {
        if requested > 0
            && !self.preserved_w_ids.contains(&requested)
            && !self.used_w_ids.contains(&requested)
            && emitted_rev_ids.insert(requested)
        {
            self.reserve_w_id(requested);
            return requested;
        }
        let fresh = self.alloc_w_id();
        emitted_rev_ids.insert(fresh);
        fresh
    }

    /// Allocates a collision-free custom style ID (`EoStyleN`).
    pub fn alloc_style_id(&mut self) -> String {
        loop {
            let candidate = format!("EoStyle{}", self.next_style_num);
            self.next_style_num = self.next_style_num.saturating_add(1);
            if self.used_style_ids.insert(candidate.clone()) {
                return candidate;
            }
        }
    }

    pub fn alloc_num_id(&mut self) -> u32 {
        let id = self.next_num_id.max(1);
        self.next_num_id = id.saturating_add(1);
        id
    }

    pub fn alloc_abstract_num_id(&mut self) -> u32 {
        let id = self.next_abstract_num_id.max(1);
        self.next_abstract_num_id = id.saturating_add(1);
        id
    }

    pub fn alloc_doc_pr_id(&mut self) -> u32 {
        let id = self.next_doc_pr_id.max(1);
        self.next_doc_pr_id = id.saturating_add(1);
        id
    }

    pub fn alloc_media_path(&mut self, ext: &str) -> String {
        loop {
            let candidate = format!("word/media/image{}.{ext}", self.next_media_num);
            self.next_media_num += 1;
            if self.used_media_paths.insert(candidate.clone()) {
                self.used_part_paths.insert(candidate.clone());
                return candidate;
            }
        }
    }

    /// Allocates the next collision-free numbered archive part path (e.g. `word/header1.xml` or
    /// `word/charts/chart1.xml`) that does not exist in the preserved package.
    pub fn alloc_part_path(&mut self, prefix: &str, suffix: &str) -> String {
        let mut n = 1usize;
        loop {
            let candidate = format!("{prefix}{n}{suffix}");
            if self.used_part_paths.insert(candidate.clone()) {
                return candidate;
            }
            n += 1;
        }
    }

    /// Allocates the lowest positive index `n` where `customXml/item{n}.xml`,
    /// `customXml/itemProps{n}.xml`, and `customXml/_rels/item{n}.xml.rels` are all unused.
    pub fn alloc_custom_xml_index(&mut self) -> usize {
        let mut n = 1usize;
        loop {
            let item = format!("customXml/item{n}.xml");
            let props = format!("customXml/itemProps{n}.xml");
            let rels = format!("customXml/_rels/item{n}.xml.rels");
            if !self.used_part_paths.contains(&item)
                && !self.used_part_paths.contains(&props)
                && !self.used_part_paths.contains(&rels)
            {
                self.used_part_paths.insert(item);
                self.used_part_paths.insert(props);
                self.used_part_paths.insert(rels);
                return n;
            }
            n += 1;
        }
    }

    pub fn has_rel_id(&self, id: &str) -> bool {
        self.used_rel_ids.contains(id)
    }

    pub fn has_w_id(&self, id: u32) -> bool {
        self.used_w_ids.contains(&id)
    }

    pub fn has_style_id(&self, id: &str) -> bool {
        self.used_style_ids.contains(id)
    }

    pub fn next_media_num(&self) -> usize {
        self.next_media_num
    }
}

// ---------------------------------------------------------------- Surgical Auxiliary Part Merging

fn validate_docx_xml_strict(xml: &str) -> Result<(), ConsorsOfficeError> {
    XmlSanitizer::validate_safe_xml(xml)?;
    docx4_xml::parse_xml_bytes(
        xml.as_bytes(),
        &crate::doc_engine::consorsoffice_xml_limits(),
    )
    .map(|_| ())
    .map_err(crate::doc_engine::map_xml_error)
}

/// Splices `insertion` immediately before the final `closing_tag` of `xml`.
pub(crate) fn splice_before_closing_tag(
    xml: &str,
    closing_tag: &str,
    insertion: &str,
) -> Option<String> {
    if insertion.is_empty() {
        return Some(xml.to_string());
    }
    let pos = xml.rfind(closing_tag)?;
    let mut out = String::with_capacity(xml.len() + insertion.len());
    out.push_str(xml.get(..pos)?);
    out.push_str(insertion);
    out.push_str(xml.get(pos..)?);
    Some(out)
}

/// Removes `<Relationship .../>` elements whose `Id` is in `excluded_ids` or whose `Type` is in
/// `removed_rel_types` and appends `extra_rels_xml` before `</Relationships>`. Returns the original
/// XML byte-for-byte when nothing is pruned or appended.
pub(crate) fn merge_document_rels(
    original_xml: &str,
    excluded_ids: &BTreeSet<String>,
    removed_rel_types: &HashSet<&str>,
    extra_rels_xml: &str,
) -> Result<String, ConsorsOfficeError> {
    if excluded_ids.is_empty() && removed_rel_types.is_empty() && extra_rels_xml.is_empty() {
        return Ok(original_xml.to_string());
    }
    let pruned = if excluded_ids.is_empty() && removed_rel_types.is_empty() {
        original_xml.to_string()
    } else {
        prune_relationships(original_xml, excluded_ids, removed_rel_types)?
    };
    let merged = splice_before_closing_tag(&pruned, "</Relationships>", extra_rels_xml)
        .or_else(|| {
            // Support namespace-prefixed root closing tags such as `</rel:Relationships>`.
            let end_pos = pruned.rfind(":Relationships>")?;
            let lt_pos = pruned[..end_pos].rfind("</")?;
            let mut out = String::with_capacity(pruned.len() + extra_rels_xml.len());
            out.push_str(&pruned[..lt_pos]);
            out.push_str(extra_rels_xml);
            out.push_str(&pruned[lt_pos..]);
            Some(out)
        })
        .ok_or_else(|| {
            ConsorsOfficeError::CorruptedContainer(
                "word/_rels/document.xml.rels 종료 태그를 찾을 수 없습니다.".to_string(),
            )
        })?;
    validate_docx_xml_strict(&merged)?;
    Ok(merged)
}

fn relationship_matches_prune(
    e: &quick_xml::events::BytesStart<'_>,
    excluded_ids: &BTreeSet<String>,
    removed_rel_types: &HashSet<&str>,
) -> bool {
    let Some(attrs) = attrs_of(e) else {
        return false;
    };
    let id_hit = attrs
        .iter()
        .find(|(k, _)| k == "Id")
        .is_some_and(|(_, v)| excluded_ids.contains(v));
    if id_hit {
        return true;
    }
    !removed_rel_types.is_empty()
        && attrs
            .iter()
            .find(|(k, _)| k == "Type")
            .is_some_and(|(_, v)| removed_rel_types.contains(v.as_str()))
}

fn prune_relationships(
    rels_xml: &str,
    excluded_ids: &BTreeSet<String>,
    removed_rel_types: &HashSet<&str>,
) -> Result<String, ConsorsOfficeError> {
    let mut reader = strict_reader(rels_xml);
    let mut drop_spans: Vec<(usize, usize)> = Vec::new();
    let mut open_start: Option<usize> = None;

    loop {
        let ev_start = reader.buffer_position() as usize;
        match reader.read_event() {
            Ok(Event::Start(ref e)) if local_xml_name(e.name().as_ref()) == "Relationship" => {
                if relationship_matches_prune(e, excluded_ids, removed_rel_types) {
                    open_start = Some(ev_start);
                }
            }
            Ok(Event::Empty(ref e)) if local_xml_name(e.name().as_ref()) == "Relationship" => {
                let ev_end = reader.buffer_position() as usize;
                if relationship_matches_prune(e, excluded_ids, removed_rel_types) {
                    drop_spans.push((ev_start, ev_end));
                }
            }
            Ok(Event::End(ref e)) if local_xml_name(e.name().as_ref()) == "Relationship" => {
                if let Some(s) = open_start.take() {
                    let ev_end = reader.buffer_position() as usize;
                    drop_spans.push((s, ev_end));
                }
            }
            Ok(Event::Eof) => break,
            Err(_) => {
                return Err(ConsorsOfficeError::CorruptedContainer(
                    "word/_rels/document.xml.rels 파싱 오류".to_string(),
                ));
            }
            _ => {}
        }
    }

    if drop_spans.is_empty() {
        return Ok(rels_xml.to_string());
    }
    let mut out = String::with_capacity(rels_xml.len());
    let mut cursor = 0usize;
    for (s, e) in drop_spans {
        out.push_str(&rels_xml[cursor..s]);
        cursor = e;
    }
    out.push_str(&rels_xml[cursor..]);
    Ok(out)
}

/// Checks whether a `<Relationship>` of `rel_type` already exists in `rels_xml`.
pub(crate) fn rels_has_type(rels_xml: &str, rel_type: &str) -> bool {
    let mut reader = strict_reader(rels_xml);
    loop {
        match reader.read_event() {
            Ok(Event::Start(ref e) | Event::Empty(ref e))
                if local_xml_name(e.name().as_ref()) == "Relationship" =>
            {
                if attrs_of(e)
                    .and_then(|a| a.into_iter().find(|(k, _)| k == "Type"))
                    .is_some_and(|(_, v)| v == rel_type)
                {
                    return true;
                }
            }
            Ok(Event::Eof) | Err(_) => break,
            _ => {}
        }
    }
    false
}

fn prune_content_type_overrides(
    ct_xml: &str,
    removed_overrides: &HashSet<String>,
) -> Result<String, ConsorsOfficeError> {
    if removed_overrides.is_empty() {
        return Ok(ct_xml.to_string());
    }
    let mut reader = strict_reader(ct_xml);
    let mut drop_spans: Vec<(usize, usize)> = Vec::new();
    let mut open_start: Option<usize> = None;
    loop {
        let ev_start = reader.buffer_position() as usize;
        match reader.read_event() {
            Ok(Event::Start(ref e)) if local_xml_name(e.name().as_ref()) == "Override" => {
                let hit = attrs_of(e)
                    .and_then(|a| a.into_iter().find(|(k, _)| k == "PartName"))
                    .is_some_and(|(_, v)| removed_overrides.contains(&v));
                if hit {
                    open_start = Some(ev_start);
                }
            }
            Ok(Event::Empty(ref e)) if local_xml_name(e.name().as_ref()) == "Override" => {
                let ev_end = reader.buffer_position() as usize;
                let hit = attrs_of(e)
                    .and_then(|a| a.into_iter().find(|(k, _)| k == "PartName"))
                    .is_some_and(|(_, v)| removed_overrides.contains(&v));
                if hit {
                    drop_spans.push((ev_start, ev_end));
                }
            }
            Ok(Event::End(ref e)) if local_xml_name(e.name().as_ref()) == "Override" => {
                if let Some(s) = open_start.take() {
                    let ev_end = reader.buffer_position() as usize;
                    drop_spans.push((s, ev_end));
                }
            }
            Ok(Event::Eof) => break,
            Err(_) => {
                return Err(ConsorsOfficeError::CorruptedContainer(
                    "[Content_Types].xml 파싱 오류".to_string(),
                ));
            }
            _ => {}
        }
    }
    if drop_spans.is_empty() {
        return Ok(ct_xml.to_string());
    }
    let mut out = String::with_capacity(ct_xml.len());
    let mut cursor = 0usize;
    for (s, e) in drop_spans {
        out.push_str(&ct_xml[cursor..s]);
        cursor = e;
    }
    out.push_str(&ct_xml[cursor..]);
    Ok(out)
}

/// Surgically prunes `removed_overrides` and merges new `<Default>` extensions and `<Override>`
/// part declarations into `[Content_Types].xml`. Returns the original XML byte-for-byte if nothing
/// changed.
pub(crate) fn merge_content_types(
    original_ct: &str,
    removed_overrides: &HashSet<String>,
    needed_defaults: &[(&str, &str)],
    needed_overrides: &[(&str, &str)],
) -> Result<String, ConsorsOfficeError> {
    let base_ct = prune_content_type_overrides(original_ct, removed_overrides)?;
    let pruned_changed = base_ct.len() != original_ct.len();
    let mut existing_exts = HashSet::new();
    let mut existing_parts = HashSet::new();
    let mut reader = strict_reader(&base_ct);
    loop {
        match reader.read_event() {
            Ok(Event::Start(ref e) | Event::Empty(ref e)) => {
                let tag = e.name();
                let local = local_xml_name(tag.as_ref());
                if local == "Default" {
                    if let Some(ext) = attrs_of(e)
                        .and_then(|a| a.into_iter().find(|(k, _)| k == "Extension"))
                        .map(|(_, v)| v.to_ascii_lowercase())
                    {
                        existing_exts.insert(ext);
                    }
                } else if local == "Override" {
                    if let Some(pn) = attrs_of(e)
                        .and_then(|a| a.into_iter().find(|(k, _)| k == "PartName"))
                        .map(|(_, v)| v)
                    {
                        existing_parts.insert(pn);
                    }
                }
            }
            Ok(Event::Eof) | Err(_) => break,
            _ => {}
        }
    }

    let mut insert = String::new();
    for &(ext, mime) in needed_defaults {
        if existing_exts.insert(ext.to_ascii_lowercase()) {
            let _ = write!(
                insert,
                "<Default Extension=\"{}\" ContentType=\"{}\"/>",
                XmlSanitizer::escape(ext),
                XmlSanitizer::escape(mime)
            );
        }
    }
    for &(part_name, content_type) in needed_overrides {
        let normalized = if part_name.starts_with('/') {
            part_name.to_string()
        } else {
            format!("/{part_name}")
        };
        if existing_parts.insert(normalized.clone()) {
            let _ = write!(
                insert,
                "<Override PartName=\"{}\" ContentType=\"{}\"/>",
                XmlSanitizer::escape(&normalized),
                XmlSanitizer::escape(content_type)
            );
        }
    }

    if insert.is_empty() && !pruned_changed {
        return Ok(original_ct.to_string());
    }
    let merged = if insert.is_empty() {
        base_ct
    } else {
        splice_before_closing_tag(&base_ct, "</Types>", &insert).ok_or_else(|| {
            ConsorsOfficeError::CorruptedContainer(
                "[Content_Types].xml 종료 태그를 찾을 수 없습니다.".to_string(),
            )
        })?
    };
    validate_docx_xml_strict(&merged)?;
    Ok(merged)
}

/// Surgically appends newly added comments into preserved `word/comments.xml` ONLY when every
/// original comment remains present AND semantically unchanged. Returns `Ok(None)` if any existing
/// comment was removed or edited so the caller regenerates `word/comments.xml` without data loss.
pub(crate) fn merge_comments_xml(
    original_xml: &str,
    source_ids: &BTreeSet<u32>,
    source_hashes: &BTreeMap<u32, u64>,
    validated_comments: &[RichComment],
) -> Result<Option<String>, ConsorsOfficeError> {
    let cur_by_id: HashMap<u32, &RichComment> =
        validated_comments.iter().map(|c| (c.id, c)).collect();
    for &sid in source_ids {
        let Some(&cur) = cur_by_id.get(&sid) else {
            return Ok(None);
        };
        if let Some(&orig_hash) = source_hashes.get(&sid) {
            if hash_comment_entry(cur) != orig_hash {
                return Ok(None);
            }
        }
    }
    let mut extra = String::new();
    for c in validated_comments {
        if source_ids.contains(&c.id) {
            continue;
        }
        let author = XmlSanitizer::escape(&c.author);
        let date = XmlSanitizer::escape(&c.date);
        let _ = write!(
            extra,
            "<w:comment w:id=\"{}\" w:author=\"{author}\" w:date=\"{date}\"><w:p><w:r>",
            c.id
        );
        if c.text.is_empty() {
            extra.push_str("<w:t/>");
        } else {
            crate::doc_engine::docx_write_helpers::push_docx_text_tagged(
                &mut extra, &c.text, "w:t",
            );
        }
        extra.push_str("</w:r></w:p></w:comment>");
    }
    if extra.is_empty() {
        return Ok(Some(original_xml.to_string()));
    }
    let Some(merged) = splice_before_closing_tag(original_xml, "</w:comments>", &extra) else {
        return Ok(None);
    };
    validate_docx_xml_strict(&merged)?;
    Ok(Some(merged))
}

/// Surgically appends newly added footnotes or endnotes into preserved `word/footnotes.xml` or
/// `word/endnotes.xml` ONLY when every original note remains present AND semantically unchanged.
pub(crate) fn merge_notes_xml(
    original_xml: &str,
    closing_tag: &str,
    item_tag: &str,
    ref_tag: &str,
    source_ids: &BTreeSet<u32>,
    source_hashes: &BTreeMap<u32, u64>,
    notes: &[(u32, String)],
) -> Result<Option<String>, ConsorsOfficeError> {
    let cur_by_id: HashMap<u32, &str> = notes.iter().map(|(id, t)| (*id, t.as_str())).collect();
    for &sid in source_ids {
        let Some(&cur_text) = cur_by_id.get(&sid) else {
            return Ok(None);
        };
        if let Some(&orig_hash) = source_hashes.get(&sid) {
            if hash_note_entry(sid, cur_text) != orig_hash {
                return Ok(None);
            }
        }
    }
    let mut extra = String::new();
    for (id, text) in notes {
        if source_ids.contains(id) {
            continue;
        }
        let _ = write!(
            extra,
            "<{item_tag} w:id=\"{id}\"><w:p><w:r><w:rPr><w:vertAlign w:val=\"superscript\"/></w:rPr><{ref_tag}/></w:r><w:r>"
        );
        let with_space = format!(" {text}");
        crate::doc_engine::docx_write_helpers::push_docx_text_tagged(
            &mut extra,
            &with_space,
            "w:t",
        );
        let _ = write!(extra, "</w:r></w:p></{item_tag}>");
    }
    if extra.is_empty() {
        return Ok(Some(original_xml.to_string()));
    }
    let Some(merged) = splice_before_closing_tag(original_xml, closing_tag, &extra) else {
        return Ok(None);
    };
    validate_docx_xml_strict(&merged)?;
    Ok(Some(merged))
}

/// Filters `<w:style w:styleId="...">...</w:style>` elements from `styles_fragment`, returning
/// only those whose `w:styleId` is NOT already in `existing_ids`.
fn filter_missing_styles(styles_fragment: &str, existing_ids: &BTreeSet<String>) -> String {
    let wrapped = format!("<w:styles>{styles_fragment}</w:styles>");
    let mut reader = strict_reader(&wrapped);
    let mut out = String::new();
    let mut depth = 0usize;
    let mut style_start: Option<usize> = None;
    let mut keep_current = false;
    loop {
        let ev_start = reader.buffer_position() as usize;
        match reader.read_event() {
            Ok(Event::Start(ref e)) => {
                depth += 1;
                if depth == 2 && e.name().as_ref() == "w:style" {
                    let sid = attrs_of(e)
                        .and_then(|a| a.into_iter().find(|(k, _)| k == "w:styleId"))
                        .map(|(_, v)| v);
                    keep_current = sid.is_some_and(|id| !existing_ids.contains(&id));
                    style_start = Some(ev_start);
                }
            }
            Ok(Event::Empty(ref e)) => {
                let ev_end = reader.buffer_position() as usize;
                if depth == 1 && e.name().as_ref() == "w:style" {
                    let sid = attrs_of(e)
                        .and_then(|a| a.into_iter().find(|(k, _)| k == "w:styleId"))
                        .map(|(_, v)| v);
                    if sid.is_some_and(|id| !existing_ids.contains(&id)) {
                        if let Some(slice) = wrapped.get(ev_start..ev_end) {
                            out.push_str(slice);
                        }
                    }
                }
            }
            Ok(Event::End(ref e)) => {
                let ev_end = reader.buffer_position() as usize;
                if depth == 2 && e.name().as_ref() == "w:style" {
                    if let Some(s) = style_start.take() {
                        if keep_current {
                            if let Some(slice) = wrapped.get(s..ev_end) {
                                out.push_str(slice);
                            }
                        }
                    }
                    keep_current = false;
                }
                depth = depth.saturating_sub(1);
            }
            Ok(Event::Eof) | Err(_) => break,
            _ => {}
        }
    }
    out
}

/// Locates the exact byte offset of the first direct child `<w:num>` inside `<w:numbering>` using
/// `strict_reader` (resilient to whitespace/newlines after `<w:num` and XML comments).
fn find_first_top_level_w_num_offset(xml: &str) -> Option<usize> {
    let mut reader = strict_reader(xml);
    let mut depth = 0usize;
    loop {
        let ev_start = reader.buffer_position() as usize;
        match reader.read_event() {
            Ok(Event::Start(ref e)) => {
                depth += 1;
                if depth == 2 && e.name().as_ref() == "w:num" {
                    return Some(ev_start);
                }
            }
            Ok(Event::Empty(ref e)) => {
                if depth == 1 && e.name().as_ref() == "w:num" {
                    return Some(ev_start);
                }
            }
            Ok(Event::End(_)) => {
                depth = depth.saturating_sub(1);
            }
            Ok(Event::Eof) | Err(_) => return None,
            _ => {}
        }
    }
}

/// Splices extra `<w:style>` entries into preserved `word/styles.xml`.
pub(crate) fn merge_styles_xml(
    original_xml: &str,
    extra_styles: &str,
) -> Result<String, ConsorsOfficeError> {
    if extra_styles.is_empty() {
        return Ok(original_xml.to_string());
    }
    let merged =
        splice_before_closing_tag(original_xml, "</w:styles>", extra_styles).ok_or_else(|| {
            ConsorsOfficeError::CorruptedContainer(
                "word/styles.xml 종료 태그를 찾을 수 없습니다.".to_string(),
            )
        })?;
    validate_docx_xml_strict(&merged)?;
    Ok(merged)
}

/// Splices extra `<w:abstractNum>` (before the first top-level `<w:num>`) and `<w:num>` (before
/// `</w:numbering>`) into preserved `word/numbering.xml` preserving OOXML CT_Numbering schema order.
pub(crate) fn merge_numbering_xml(
    original_xml: &str,
    extra_abstract_nums: &str,
    extra_nums: &str,
) -> Result<String, ConsorsOfficeError> {
    if extra_abstract_nums.is_empty() && extra_nums.is_empty() {
        return Ok(original_xml.to_string());
    }
    let with_abstract = if extra_abstract_nums.is_empty() {
        original_xml.to_string()
    } else if let Some(first_num) = find_first_top_level_w_num_offset(original_xml) {
        let mut s = String::with_capacity(original_xml.len() + extra_abstract_nums.len());
        s.push_str(&original_xml[..first_num]);
        s.push_str(extra_abstract_nums);
        s.push_str(&original_xml[first_num..]);
        s
    } else {
        splice_before_closing_tag(original_xml, "</w:numbering>", extra_abstract_nums).ok_or_else(
            || {
                ConsorsOfficeError::CorruptedContainer(
                    "word/numbering.xml 종료 태그를 찾을 수 없습니다.".to_string(),
                )
            },
        )?
    };
    let merged = splice_before_closing_tag(&with_abstract, "</w:numbering>", extra_nums)
        .ok_or_else(|| {
            ConsorsOfficeError::CorruptedContainer(
                "word/numbering.xml 종료 태그를 찾을 수 없습니다.".to_string(),
            )
        })?;
    validate_docx_xml_strict(&merged)?;
    Ok(merged)
}

/// Identifies preserved `customXml/item{N}.xml` parts whose root is an OOXML bibliography
/// (`<b:Sources>`), returning `(item_path, numeric_suffix)` pairs.
fn find_preserved_bibliography_parts(parts: &BTreeMap<String, Vec<u8>>) -> Vec<(String, String)> {
    let mut found = Vec::new();
    for (path, bytes) in parts {
        let Some(suffix) = path
            .strip_prefix("customXml/item")
            .and_then(|rest| rest.strip_suffix(".xml"))
            .filter(|s| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit()))
        else {
            continue;
        };
        let Ok(xml) = std::str::from_utf8(bytes) else {
            continue;
        };
        if matches!(
            crate::rich_bibliography::RichBibliography::parse(xml),
            Ok(Some(_))
        ) {
            found.push((path.clone(), suffix.to_string()));
        }
    }
    found
}

/// Resolves a `word/_rels/document.xml.rels` relative `Target` (e.g. `../customXml/item1.xml`)
/// into a normalized archive path.
fn resolve_doc_rel_target(target: &str) -> String {
    if let Some(stripped) = target.strip_prefix('/') {
        stripped.to_string()
    } else if let Some(parent) = target.strip_prefix("../") {
        parent.to_string()
    } else {
        format!("word/{target}")
    }
}

/// Finds all `<Relationship Id="...">` entries in `word/_rels/document.xml.rels` targeting any
/// normalized archive path in `target_parts`.
fn find_rel_ids_targeting_parts(
    rels_xml: &str,
    target_parts: &HashSet<String>,
) -> BTreeSet<String> {
    let mut ids = BTreeSet::new();
    if target_parts.is_empty() {
        return ids;
    }
    let mut reader = strict_reader(rels_xml);
    loop {
        match reader.read_event() {
            Ok(Event::Start(ref e) | Event::Empty(ref e))
                if local_xml_name(e.name().as_ref()) == "Relationship" =>
            {
                if let Some(attrs) = attrs_of(e) {
                    let is_ext = attrs
                        .iter()
                        .find(|(k, _)| k == "TargetMode")
                        .is_some_and(|(_, v)| v.eq_ignore_ascii_case("external"));
                    if is_ext {
                        continue;
                    }
                    let id = attrs
                        .iter()
                        .find(|(k, _)| k == "Id")
                        .map(|(_, v)| v.as_str());
                    let target = attrs
                        .iter()
                        .find(|(k, _)| k == "Target")
                        .map(|(_, v)| v.as_str());
                    if let (Some(id), Some(target)) = (id, target) {
                        if target_parts.contains(&resolve_doc_rel_target(target)) {
                            ids.insert(id.to_string());
                        }
                    }
                }
            }
            Ok(Event::Eof) | Err(_) => break,
            _ => {}
        }
    }
    ids
}

/// Extracts `customXml/<target>` paths referenced by `customXml/_rels/itemN.xml.rels`.
fn find_custom_xml_props_targets(item_rels_xml: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut reader = strict_reader(item_rels_xml);
    loop {
        match reader.read_event() {
            Ok(Event::Start(ref e) | Event::Empty(ref e))
                if local_xml_name(e.name().as_ref()) == "Relationship" =>
            {
                if let Some(target) = attrs_of(e)
                    .and_then(|a| a.into_iter().find(|(k, _)| k == "Target"))
                    .map(|(_, v)| v)
                {
                    let resolved = if let Some(stripped) = target.strip_prefix('/') {
                        stripped.to_string()
                    } else if target.starts_with("customXml/") {
                        target
                    } else {
                        format!("customXml/{target}")
                    };
                    out.push(resolved);
                }
            }
            Ok(Event::Eof) | Err(_) => break,
            _ => {}
        }
    }
    out
}

/// Checks if a preserved package part path is managed explicitly by the surgical writer
/// (all other auxiliary parts are copied through byte-for-byte).
pub(crate) fn is_managed_auxiliary_part(path: &str) -> bool {
    matches!(
        path,
        CONTENT_TYPES_PART
            | ROOT_RELS_PART
            | WORD_DOCUMENT_PART
            | WORD_DOC_RELS_PART
            | WORD_STYLES_PART
            | WORD_NUMBERING_PART
            | WORD_SETTINGS_PART
            | WORD_THEME_PART
            | WORD_FOOTNOTES_PART
            | WORD_ENDNOTES_PART
            | WORD_COMMENTS_PART
            | DOCPROPS_CORE_PART
    )
}

/// Inputs required to assemble a package-preserving DOCX archive from a [`DocxPreservedPackage`].
pub(crate) struct PreservedDocxFinish<'a> {
    pub(crate) doc: &'a RichDocument,
    pub(crate) pkg: &'a DocxPreservedPackage,
    pub(crate) body_xml: String,
    pub(crate) fallback_root_rels: &'a str,
    pub(crate) fallback_core_xml: String,
    pub(crate) fallback_styles_xml: String,
    pub(crate) fallback_settings_xml: String,
    pub(crate) fallback_theme_xml: Option<String>,
    pub(crate) lists: &'a crate::rich_list_writers::ListPlan,
    pub(crate) extra_numbering_abstract: String,
    pub(crate) extra_numbering_nums: String,
    pub(crate) extra_custom_styles_xml: String,
    pub(crate) has_toc: bool,
    pub(crate) links: crate::rich_link_writers::DocxLinks,
    pub(crate) media: crate::rich_image_writers::MediaParts,
    pub(crate) image_rels: String,
    pub(crate) frame_entries: Vec<(String, Vec<u8>)>,
    pub(crate) frame_rels: String,
    pub(crate) frame_content_types: String,
    pub(crate) emitted_frame_refs: bool,
    pub(crate) charts: crate::rich_doc_chart::DocxCharts,
}

const DOCX_STYLES_REL_TYPE: &str =
    "http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles";
const DOCX_NUMBERING_REL_TYPE: &str =
    "http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering";
const DOCX_SETTINGS_REL_TYPE: &str =
    "http://schemas.openxmlformats.org/officeDocument/2006/relationships/settings";
const DOCX_THEME_REL_TYPE: &str =
    "http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme";
const DOCX_STYLES_CT: &str =
    "application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml";
const DOCX_NUMBERING_CT: &str =
    "application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml";
const DOCX_SETTINGS_CT: &str =
    "application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml";
const DOCX_THEME_CT: &str = "application/vnd.openxmlformats-officedocument.theme+xml";

type DocxNoteEntries = Vec<(u32, String)>;

/// Collects footnote and endnote `(id, text)` pairs matching `docx_notes_writer::build_docx_note_parts`.
fn collect_docx_note_lists(doc: &RichDocument) -> (DocxNoteEntries, DocxNoteEntries) {
    let validated = doc.validated_notes();
    let mut seen: HashSet<(RichNoteKind, u32)> = HashSet::with_capacity(validated.len());
    let mut footnotes = Vec::new();
    let mut endnotes = Vec::new();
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
                if id > 0
                    && seen.len() < crate::rich_notes::MAX_NOTES_PER_DOCUMENT
                    && seen.insert((kind, id))
                {
                    match kind {
                        RichNoteKind::Footnote => footnotes.push((id, String::new())),
                        RichNoteKind::Endnote => endnotes.push((id, String::new())),
                    }
                }
            }
        }
    }
    (footnotes, endnotes)
}

/// Assembles the final DOCX ZIP entries preserving all untouched auxiliary parts byte-for-byte
/// and surgically merging any newly added relationships, content types, styles, numbering, notes,
/// comments, media, or charts using [`DocxIdPool`] with zero ID collisions.
pub(crate) fn assemble_preserved_docx_entries(
    mut input: PreservedDocxFinish<'_>,
) -> Result<Vec<(String, Vec<u8>)>, ConsorsOfficeError> {
    use crate::doc_engine::docx_write_helpers::{
        build_docx_comments_xml, build_docx_notes_xml, docx_toc_styles_xml, DOCX_COMMENTS_CT,
        DOCX_COMMENTS_REL_TYPE, DOCX_ENDNOTES_CT, DOCX_ENDNOTES_REL_TYPE, DOCX_FOOTNOTES_CT,
        DOCX_FOOTNOTES_REL_TYPE,
    };
    use crate::rich_image_writers::docx_content_types;
    use crate::rich_link_writers::DOCX_LINK_STYLE_XML;
    use crate::rich_list_writers::{docx_numbering_xml, has_docx_numbering};
    use crate::RichImageFormat;

    input.pkg.validate()?;
    validate_docx_xml_strict(&input.body_xml)?;

    let cur_fp = DocxPackageFingerprint::of(input.doc);
    let src_fp = &input.pkg.source_fingerprint;
    let orig_rels_str = input.pkg.part_str(WORD_DOC_RELS_PART);
    let mut out_parts: BTreeMap<String, Vec<u8>> = BTreeMap::new();
    let mut extra_rels = String::new();
    let mut pruned_rel_ids: BTreeSet<String> = input.pkg.excluded_rel_ids.clone();
    let mut removed_rel_types: HashSet<&str> = HashSet::new();
    let mut removed_overrides: HashSet<String> = HashSet::new();
    let mut needed_defaults: Vec<(&str, &str)> = Vec::new();
    let mut needed_overrides: Vec<(String, String)> = Vec::new();

    let alloc_rel = |links: &mut crate::rich_link_writers::DocxLinks, fallback: &str| -> String {
        match links.id_pool_mut() {
            Some(pool) => pool.alloc_rel_id(),
            None => fallback.to_string(),
        }
    };

    // 1. Copy every non-managed auxiliary part byte-for-byte (fontTable, webSettings, docProps/app,
    //    customXml/*, media/* minus blocked fallbacks, headers/footers, rels of subparts, etc.).
    let page_frame_unchanged = cur_fp.page_frame_fp == src_fp.page_frame_fp;
    for (path, bytes) in &input.pkg.parts {
        if is_managed_auxiliary_part(path) {
            continue;
        }
        out_parts.insert(path.clone(), bytes.clone());
    }

    // 2. word/document.xml
    out_parts.insert(WORD_DOCUMENT_PART.to_string(), input.body_xml.into_bytes());

    // 3. word/styles.xml (regenerate when doc.defaults or doc.styles changed; preserve otherwise)
    let styles_unchanged = cur_fp.styles_fp == src_fp.styles_fp;
    if let Some(orig_styles) = input
        .pkg
        .part_str(WORD_STYLES_PART)
        .filter(|_| styles_unchanged)
    {
        let mut extra_styles = String::new();
        if input.links.has_new_links() && !input.pkg.style_ids.contains("Hyperlink") {
            extra_styles.push_str(DOCX_LINK_STYLE_XML);
        }
        if input.has_toc {
            extra_styles.push_str(&filter_missing_styles(
                &docx_toc_styles_xml(),
                &input.pkg.style_ids,
            ));
        }
        extra_styles.push_str(&input.extra_custom_styles_xml);
        let styles_out = merge_styles_xml(orig_styles, &extra_styles)?;
        out_parts.insert(WORD_STYLES_PART.to_string(), styles_out.into_bytes());
    } else {
        validate_docx_xml_strict(&input.fallback_styles_xml)?;
        out_parts.insert(
            WORD_STYLES_PART.to_string(),
            input.fallback_styles_xml.into_bytes(),
        );
        if orig_rels_str.is_some_and(|r| !rels_has_type(r, DOCX_STYLES_REL_TYPE)) {
            let rid = alloc_rel(&mut input.links, "rId1");
            let _ = write!(
                extra_rels,
                "<Relationship Id=\"{rid}\" Type=\"{DOCX_STYLES_REL_TYPE}\" Target=\"styles.xml\"/>"
            );
        }
        needed_overrides.push((format!("/{WORD_STYLES_PART}"), DOCX_STYLES_CT.to_string()));
    }

    // 4. word/numbering.xml
    let has_lists = has_docx_numbering(input.lists);
    if let Some(orig_num) = input.pkg.part_str(WORD_NUMBERING_PART) {
        let num_out = merge_numbering_xml(
            orig_num,
            &input.extra_numbering_abstract,
            &input.extra_numbering_nums,
        )?;
        out_parts.insert(WORD_NUMBERING_PART.to_string(), num_out.into_bytes());
    } else if has_lists {
        let num_xml = docx_numbering_xml(input.lists);
        validate_docx_xml_strict(&num_xml)?;
        out_parts.insert(WORD_NUMBERING_PART.to_string(), num_xml.into_bytes());
        if orig_rels_str.is_some_and(|r| !rels_has_type(r, DOCX_NUMBERING_REL_TYPE)) {
            let rid = alloc_rel(&mut input.links, "rIdNumbering");
            let _ = write!(
                extra_rels,
                "<Relationship Id=\"{rid}\" Type=\"{DOCX_NUMBERING_REL_TYPE}\" Target=\"numbering.xml\"/>"
            );
        }
        needed_overrides.push((
            format!("/{WORD_NUMBERING_PART}"),
            DOCX_NUMBERING_CT.to_string(),
        ));
    }

    // 5. word/theme/theme1.xml
    if let Some(orig_theme) = input.pkg.parts.get(WORD_THEME_PART) {
        if cur_fp.theme_fp == src_fp.theme_fp {
            out_parts.insert(WORD_THEME_PART.to_string(), orig_theme.clone());
        } else if let Some(xml) = input.fallback_theme_xml {
            validate_docx_xml_strict(&xml)?;
            out_parts.insert(WORD_THEME_PART.to_string(), xml.into_bytes());
        } else {
            // Theme was explicitly cleared (`doc.theme = None`): omit stale theme part and prune
            // its relationship and content-type override so the OPC package stays valid.
            removed_rel_types.insert(DOCX_THEME_REL_TYPE);
            removed_overrides.insert(format!("/{WORD_THEME_PART}"));
        }
    } else if let Some(xml) = input.fallback_theme_xml {
        validate_docx_xml_strict(&xml)?;
        out_parts.insert(WORD_THEME_PART.to_string(), xml.into_bytes());
        if orig_rels_str.is_some_and(|r| !rels_has_type(r, DOCX_THEME_REL_TYPE)) {
            let rid = alloc_rel(&mut input.links, "rIdTheme1");
            let _ = write!(
                extra_rels,
                "<Relationship Id=\"{rid}\" Type=\"{DOCX_THEME_REL_TYPE}\" Target=\"theme/theme1.xml\"/>"
            );
        }
        needed_overrides.push((format!("/{WORD_THEME_PART}"), DOCX_THEME_CT.to_string()));
    }

    // 6. word/settings.xml
    if let Some(orig_settings) = input.pkg.parts.get(WORD_SETTINGS_PART) {
        if cur_fp.settings_fp == src_fp.settings_fp {
            out_parts.insert(WORD_SETTINGS_PART.to_string(), orig_settings.clone());
        } else {
            validate_docx_xml_strict(&input.fallback_settings_xml)?;
            out_parts.insert(
                WORD_SETTINGS_PART.to_string(),
                input.fallback_settings_xml.into_bytes(),
            );
        }
    } else {
        out_parts.insert(
            WORD_SETTINGS_PART.to_string(),
            input.fallback_settings_xml.into_bytes(),
        );
        if orig_rels_str.is_some_and(|r| !rels_has_type(r, DOCX_SETTINGS_REL_TYPE)) {
            let rid = alloc_rel(&mut input.links, "rIdSettings1");
            let _ = write!(
                extra_rels,
                "<Relationship Id=\"{rid}\" Type=\"{DOCX_SETTINGS_REL_TYPE}\" Target=\"settings.xml\"/>"
            );
        }
        needed_overrides.push((
            format!("/{WORD_SETTINGS_PART}"),
            DOCX_SETTINGS_CT.to_string(),
        ));
    }

    // 7. docProps/core.xml
    if let Some(orig_core) = input.pkg.parts.get(DOCPROPS_CORE_PART) {
        if cur_fp.properties_fp == src_fp.properties_fp {
            out_parts.insert(DOCPROPS_CORE_PART.to_string(), orig_core.clone());
        } else {
            validate_docx_xml_strict(&input.fallback_core_xml)?;
            out_parts.insert(
                DOCPROPS_CORE_PART.to_string(),
                input.fallback_core_xml.into_bytes(),
            );
        }
    } else {
        validate_docx_xml_strict(&input.fallback_core_xml)?;
        out_parts.insert(
            DOCPROPS_CORE_PART.to_string(),
            input.fallback_core_xml.into_bytes(),
        );
    }

    // 8. Footnotes, Endnotes, Comments
    let (footnotes, endnotes) = collect_docx_note_lists(input.doc);
    if let Some(orig_fn) = input.pkg.part_str(WORD_FOOTNOTES_PART) {
        if cur_fp.footnotes_fp == src_fp.footnotes_fp {
            out_parts.insert(WORD_FOOTNOTES_PART.to_string(), orig_fn.as_bytes().to_vec());
        } else if let Some(merged) = merge_notes_xml(
            orig_fn,
            "</w:footnotes>",
            "w:footnote",
            "w:footnoteRef",
            &input.pkg.source_footnote_ids,
            &input.pkg.source_footnote_hashes,
            &footnotes,
        )? {
            out_parts.insert(WORD_FOOTNOTES_PART.to_string(), merged.into_bytes());
        } else if !footnotes.is_empty() {
            let xml =
                build_docx_notes_xml("w:footnotes", "w:footnote", "w:footnoteRef", &footnotes);
            validate_docx_xml_strict(&xml)?;
            out_parts.insert(WORD_FOOTNOTES_PART.to_string(), xml.into_bytes());
        } else {
            removed_rel_types.insert(DOCX_FOOTNOTES_REL_TYPE);
            removed_overrides.insert(format!("/{WORD_FOOTNOTES_PART}"));
        }
    } else if !footnotes.is_empty() {
        let xml = build_docx_notes_xml("w:footnotes", "w:footnote", "w:footnoteRef", &footnotes);
        validate_docx_xml_strict(&xml)?;
        out_parts.insert(WORD_FOOTNOTES_PART.to_string(), xml.into_bytes());
        if orig_rels_str.is_some_and(|r| !rels_has_type(r, DOCX_FOOTNOTES_REL_TYPE)) {
            let rid = alloc_rel(&mut input.links, "rIdFootnotes");
            let _ = write!(
                extra_rels,
                "<Relationship Id=\"{rid}\" Type=\"{DOCX_FOOTNOTES_REL_TYPE}\" Target=\"footnotes.xml\"/>"
            );
        }
        needed_overrides.push((
            format!("/{WORD_FOOTNOTES_PART}"),
            DOCX_FOOTNOTES_CT.to_string(),
        ));
    }

    if let Some(orig_en) = input.pkg.part_str(WORD_ENDNOTES_PART) {
        if cur_fp.endnotes_fp == src_fp.endnotes_fp {
            out_parts.insert(WORD_ENDNOTES_PART.to_string(), orig_en.as_bytes().to_vec());
        } else if let Some(merged) = merge_notes_xml(
            orig_en,
            "</w:endnotes>",
            "w:endnote",
            "w:endnoteRef",
            &input.pkg.source_endnote_ids,
            &input.pkg.source_endnote_hashes,
            &endnotes,
        )? {
            out_parts.insert(WORD_ENDNOTES_PART.to_string(), merged.into_bytes());
        } else if !endnotes.is_empty() {
            let xml = build_docx_notes_xml("w:endnotes", "w:endnote", "w:endnoteRef", &endnotes);
            validate_docx_xml_strict(&xml)?;
            out_parts.insert(WORD_ENDNOTES_PART.to_string(), xml.into_bytes());
        } else {
            removed_rel_types.insert(DOCX_ENDNOTES_REL_TYPE);
            removed_overrides.insert(format!("/{WORD_ENDNOTES_PART}"));
        }
    } else if !endnotes.is_empty() {
        let xml = build_docx_notes_xml("w:endnotes", "w:endnote", "w:endnoteRef", &endnotes);
        validate_docx_xml_strict(&xml)?;
        out_parts.insert(WORD_ENDNOTES_PART.to_string(), xml.into_bytes());
        if orig_rels_str.is_some_and(|r| !rels_has_type(r, DOCX_ENDNOTES_REL_TYPE)) {
            let rid = alloc_rel(&mut input.links, "rIdEndnotes");
            let _ = write!(
                extra_rels,
                "<Relationship Id=\"{rid}\" Type=\"{DOCX_ENDNOTES_REL_TYPE}\" Target=\"endnotes.xml\"/>"
            );
        }
        needed_overrides.push((
            format!("/{WORD_ENDNOTES_PART}"),
            DOCX_ENDNOTES_CT.to_string(),
        ));
    }

    let validated_comments = input.doc.validated_comments();
    if let Some(orig_cm) = input.pkg.part_str(WORD_COMMENTS_PART) {
        if cur_fp.comments_fp == src_fp.comments_fp {
            out_parts.insert(WORD_COMMENTS_PART.to_string(), orig_cm.as_bytes().to_vec());
        } else if let Some(merged) = merge_comments_xml(
            orig_cm,
            &input.pkg.source_comment_ids,
            &input.pkg.source_comment_hashes,
            &validated_comments,
        )? {
            out_parts.insert(WORD_COMMENTS_PART.to_string(), merged.into_bytes());
        } else if let Some(xml) = build_docx_comments_xml(input.doc) {
            validate_docx_xml_strict(&xml)?;
            out_parts.insert(WORD_COMMENTS_PART.to_string(), xml.into_bytes());
        } else {
            removed_rel_types.insert(DOCX_COMMENTS_REL_TYPE);
            removed_overrides.insert(format!("/{WORD_COMMENTS_PART}"));
        }
    } else if let Some(xml) = build_docx_comments_xml(input.doc) {
        validate_docx_xml_strict(&xml)?;
        out_parts.insert(WORD_COMMENTS_PART.to_string(), xml.into_bytes());
        if orig_rels_str.is_some_and(|r| !rels_has_type(r, DOCX_COMMENTS_REL_TYPE)) {
            let rid = alloc_rel(&mut input.links, "rIdComments");
            let _ = write!(
                extra_rels,
                "<Relationship Id=\"{rid}\" Type=\"{DOCX_COMMENTS_REL_TYPE}\" Target=\"comments.xml\"/>"
            );
        }
        needed_overrides.push((
            format!("/{WORD_COMMENTS_PART}"),
            DOCX_COMMENTS_CT.to_string(),
        ));
    }

    // 9. Headers / footers whenever page_frame changed OR regenerated inline/trailing sectPr references them
    let mut extra_ct_raw = String::new();
    if !page_frame_unchanged || input.emitted_frame_refs {
        for (path, part_bytes) in input.frame_entries {
            if let Ok(xml) = std::str::from_utf8(&part_bytes) {
                validate_docx_xml_strict(xml)?;
            }
            out_parts.insert(path, part_bytes);
        }
        extra_rels.push_str(&input.frame_rels);
        extra_ct_raw.push_str(&input.frame_content_types);
    }

    // 10. Newly emitted media, hyperlinks, charts, bibliography
    for fmt in [RichImageFormat::Png, RichImageFormat::Jpeg] {
        if input.media.has_format(fmt) {
            needed_defaults.push((fmt.extension(), fmt.mime()));
        }
    }
    extra_rels.push_str(&input.image_rels);
    extra_rels.push_str(&input.links.relationships());
    extra_rels.push_str(&input.charts.relationships);
    extra_ct_raw.push_str(&input.charts.content_types);

    if cur_fp.bibliography_fp != src_fp.bibliography_fp {
        let stale_bibs = find_preserved_bibliography_parts(&input.pkg.parts);
        if !stale_bibs.is_empty() {
            let mut stale_item_paths: HashSet<String> = HashSet::new();
            for (item_path, suffix) in stale_bibs {
                out_parts.remove(&item_path);
                removed_overrides.insert(format!("/{item_path}"));
                stale_item_paths.insert(item_path);

                let rels_path = format!("customXml/_rels/item{suffix}.xml.rels");
                if let Some(item_rels_str) = input.pkg.part_str(&rels_path) {
                    for props_path in find_custom_xml_props_targets(item_rels_str) {
                        out_parts.remove(&props_path);
                        removed_overrides.insert(format!("/{props_path}"));
                    }
                }
                out_parts.remove(&rels_path);

                let default_props = format!("customXml/itemProps{suffix}.xml");
                out_parts.remove(&default_props);
                removed_overrides.insert(format!("/{default_props}"));
            }
            if let Some(orig_rels) = orig_rels_str {
                for rid in find_rel_ids_targeting_parts(orig_rels, &stale_item_paths) {
                    pruned_rel_ids.insert(rid);
                }
            }
        }
        if let Some(bib) = input
            .doc
            .bibliography
            .as_ref()
            .map(|b| b.docx_parts_with_pool(input.links.id_pool_mut()))
        {
            for (path, part_bytes) in bib.entries {
                if let Ok(xml) = std::str::from_utf8(&part_bytes) {
                    validate_docx_xml_strict(xml)?;
                }
                out_parts.insert(path, part_bytes);
            }
            extra_rels.push_str(&bib.document_relationship);
            extra_ct_raw.push_str(&bib.content_type_override);
        }
    }

    for (path, bytes) in input.charts.entries {
        out_parts.insert(path, bytes);
    }
    for (path, bytes) in input.media.into_entries() {
        out_parts.insert(path, bytes);
    }

    // Parse any raw `<Override PartName="..." ContentType="..."/>` fragments into needed_overrides.
    if !extra_ct_raw.is_empty() {
        let wrapped = format!("<Types>{extra_ct_raw}</Types>");
        let mut reader = strict_reader(&wrapped);
        loop {
            match reader.read_event() {
                Ok(Event::Start(ref e) | Event::Empty(ref e))
                    if local_xml_name(e.name().as_ref()) == "Override" =>
                {
                    if let Some(attrs) = attrs_of(e) {
                        let pn = attrs
                            .iter()
                            .find(|(k, _)| k == "PartName")
                            .map(|(_, v)| v.clone());
                        let ct = attrs
                            .iter()
                            .find(|(k, _)| k == "ContentType")
                            .map(|(_, v)| v.clone());
                        if let (Some(p), Some(c)) = (pn, ct) {
                            needed_overrides.push((p, c));
                        }
                    }
                }
                Ok(Event::Eof) | Err(_) => break,
                _ => {}
            }
        }
    }

    // 11. word/_rels/document.xml.rels
    if let Some(orig_rels) = orig_rels_str {
        let merged_rels =
            merge_document_rels(orig_rels, &pruned_rel_ids, &removed_rel_types, &extra_rels)?;
        out_parts.insert(WORD_DOC_RELS_PART.to_string(), merged_rels.into_bytes());
    } else {
        let doc_rels = format!(
            concat!(
                "<?xml version=\"1.0\" encoding=\"UTF-8\"?>",
                "<Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\">",
                "<Relationship Id=\"rId1\" Type=\"{styles}\" Target=\"styles.xml\"/>",
                "{extra}</Relationships>"
            ),
            styles = DOCX_STYLES_REL_TYPE,
            extra = extra_rels
        );
        validate_docx_xml_strict(&doc_rels)?;
        out_parts.insert(WORD_DOC_RELS_PART.to_string(), doc_rels.into_bytes());
    }

    // 12. _rels/.rels
    if let Some(orig_root_rels) = input.pkg.parts.get(ROOT_RELS_PART) {
        out_parts.insert(ROOT_RELS_PART.to_string(), orig_root_rels.clone());
    } else {
        out_parts.insert(
            ROOT_RELS_PART.to_string(),
            input.fallback_root_rels.as_bytes().to_vec(),
        );
    }

    // 13. [Content_Types].xml
    if let Some(orig_ct) = input.pkg.part_str(CONTENT_TYPES_PART) {
        let override_refs: Vec<(&str, &str)> = needed_overrides
            .iter()
            .map(|(p, c)| (p.as_str(), c.as_str()))
            .collect();
        let merged_ct = merge_content_types(
            orig_ct,
            &removed_overrides,
            &needed_defaults,
            &override_refs,
        )?;
        out_parts.insert(CONTENT_TYPES_PART.to_string(), merged_ct.into_bytes());
    } else {
        let empty_media = crate::rich_image_writers::MediaParts::new();
        let ct = docx_content_types(&empty_media, has_lists, &extra_ct_raw);
        out_parts.insert(CONTENT_TYPES_PART.to_string(), ct.into_bytes());
    }

    Ok(out_parts.into_iter().collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn strict_capture_rejects_over_16mib_auxiliary_package_fail_closed() {
        let doc_xml = "<w:document xmlns:w=\"http://schemas.openxmlformats.org/wordprocessingml/2006/main\"><w:body><w:sectPr/></w:body></w:document>";
        let oversized = vec![
            ZipArchiveEntry {
                path: "word/document.xml".to_string(),
                data: doc_xml.as_bytes().to_vec(),
                crc32: 0,
            },
            ZipArchiveEntry {
                path: "word/media/huge.bin".to_string(),
                data: vec![0x42u8; MAX_PRESERVED_PACKAGE_BYTES + 1],
                crc32: 0,
            },
        ];
        let err = DocxPreservedPackage::from_zip_entries_strict(
            &oversized,
            doc_xml,
            BTreeSet::new(),
            &BTreeSet::new(),
        )
        .expect_err("must fail closed above 16 MiB auxiliary package cap");
        assert!(matches!(err, ConsorsOfficeError::ResourceBudgetExceeded(_)));
    }

    #[test]
    fn table_validation_rejects_over_512kib_deep_nesting_and_xxe() {
        // 1. > 512 KiB single <w:tbl> rejected.
        let big_cell = "A".repeat(MAX_PRESERVED_TABLE_XML_BYTES + 64);
        let big_tbl = format!(
            "<w:tbl><w:tr><w:tc><w:p><w:r><w:t>{big_cell}</w:t></w:r></w:p></w:tc></w:tr></w:tbl>"
        );
        assert!(validate_preserved_docx_table(&big_tbl, None).is_none());

        // 2. Depth > MAX_PRESERVED_TABLE_DEPTH (48) rejected.
        let mut deep = String::from("<w:tbl>");
        for _ in 0..(MAX_PRESERVED_TABLE_DEPTH + 4) {
            deep.push_str("<w:tr>");
        }
        for _ in 0..(MAX_PRESERVED_TABLE_DEPTH + 4) {
            deep.push_str("</w:tr>");
        }
        deep.push_str("</w:tbl>");
        assert!(validate_preserved_docx_table(&deep, None).is_none());

        // 3. XXE / DOCTYPE rejected.
        let xxe = "<!DOCTYPE x><w:tbl><w:tr><w:tc><w:p/></w:tc></w:tr></w:tbl>";
        assert!(validate_preserved_docx_table(xxe, None).is_none());

        // 4. Unclosed / malformed XML rejected.
        let corrupt = "<w:tbl><w:tr><w:tc><w:p><w:r><w:t>broken</w:t></w:r></w:tc></w:tr></w:tbl>";
        assert!(validate_preserved_docx_table(corrupt, None).is_none());
    }

    #[test]
    fn id_pool_scans_existing_ids_and_allocates_monotonically_without_collision() {
        let mut rel_ids = BTreeSet::new();
        for i in 1..=12 {
            rel_ids.insert(format!("rId{i}"));
        }
        let mut style_ids = BTreeSet::new();
        style_ids.insert("Normal".to_string());
        style_ids.insert("EoStyle1".to_string());
        style_ids.insert("EoStyle3".to_string());
        let mut comment_ids = BTreeSet::new();
        for i in 1..=9 {
            comment_ids.insert(i);
        }
        let pkg = DocxPreservedPackage {
            parts: BTreeMap::new(),
            total_bytes: 0,
            document_namespaces: Vec::new(),
            mc_ignorable: None,
            source_fingerprint: DocxPackageFingerprint::default(),
            source_trailing_sect_pr: None,
            style_ids,
            style_name_to_id: BTreeMap::new(),
            rel_ids,
            excluded_rel_ids: BTreeSet::new(),
            source_comment_ids: comment_ids,
            source_comment_hashes: BTreeMap::new(),
            source_footnote_ids: BTreeSet::new(),
            source_footnote_hashes: BTreeMap::new(),
            source_endnote_ids: BTreeSet::new(),
            source_endnote_hashes: BTreeMap::new(),
            has_numbering: false,
            has_document_rels: true,
            has_footnotes: false,
            has_endnotes: false,
            has_comments: true,
        };
        let doc = RichDocument::default();
        let mut pool = DocxIdPool::scan(&pkg, &doc);
        assert_eq!(pool.alloc_rel_id(), "rId13");
        assert_eq!(pool.alloc_rel_id(), "rId14");
        assert_eq!(pool.alloc_w_id(), 10);
        assert_eq!(pool.alloc_w_id(), 11);
        assert_eq!(pool.alloc_style_id(), "EoStyle4");
    }

    #[test]
    fn surgical_cell_patch_preserves_tcpr_ppr_rpr_and_handles_whitespace_and_escaping() {
        let raw = concat!(
            "<w:tbl>",
            "<w:tblPr><w:tblStyle w:val=\"CustomTbl\"/></w:tblPr>",
            "<w:tblGrid><w:gridCol w:w=\"4000\"/><w:gridCol w:w=\"5000\"/></w:tblGrid>",
            "<w:tr><w:trPr><w:tblHeader/></w:trPr>",
            "<w:tc><w:tcPr><w:tcW w:w=\"4000\" w:type=\"dxa\"/><w:shd w:val=\"clear\" w:fill=\"EEEEEE\"/></w:tcPr>",
            "<w:p w14:paraId=\"AAA11111\"><w:pPr><w:jc w:val=\"center\"/></w:pPr>",
            "<w:r><w:rPr><w:b/><w:color w:val=\"112233\"/></w:rPr><w:t>원본1</w:t></w:r></w:p></w:tc>",
            "<w:tc><w:tcPr><w:tcW w:w=\"5000\" w:type=\"dxa\"/></w:tcPr>",
            "<w:p w14:paraId=\"BBB22222\"><w:pPr><w:jc w:val=\"right\"/></w:pPr>",
            "<w:r><w:rPr><w:i/></w:rPr><w:t>원</w:t></w:r><w:r><w:t>본2</w:t></w:r></w:p></w:tc>",
            "</w:tr></w:tbl>"
        );
        let mut table = RichTable::new(vec![vec!["원본1".to_string(), "원본2".to_string()]]);
        let preserved = RichPreservedTableXml {
            raw_xml: raw.to_string(),
            full_fingerprint: docx_table_full_fingerprint(&table),
            structure_fingerprint: docx_table_structure_fingerprint(&table),
            cell_fingerprints: docx_table_cell_fingerprints(&table),
        };
        table.rows[0][1] = "  수정 & <값>  ".to_string();

        let mut seen = HashSet::new();
        let patched = patch_docx_table_xml(&preserved, &table, None, &mut seen)
            .expect("must patch cell surgically");
        assert!(patched.contains("<w:tblStyle w:val=\"CustomTbl\"/>"));
        assert!(patched.contains("<w:gridCol w:w=\"4000\"/><w:gridCol w:w=\"5000\"/>"));
        assert!(patched.contains("<w:pPr><w:jc w:val=\"right\"/></w:pPr>"));
        assert!(patched.contains("<w:rPr><w:i/></w:rPr>"));
        assert!(patched.contains("<w:t xml:space=\"preserve\">  수정 &amp; &lt;값&gt;  </w:t>"));
        assert!(!patched.contains("본2"));
        assert!(patched.contains("<w:t>원본1</w:t>"));
    }
}
