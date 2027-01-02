//! Fail-Closed PD-262 OPC/ZIP preflight and zero-`docx4` WordprocessingML reader.
//!
//! Enforces ZIP entry count, single-entry/total uncompressed size, compression ratio, path
//! traversal, case-insensitive duplicate entry, VBA macro, encrypted container, strict UTF-8/16,
//! XXE/DTD, XML nesting depth, nested `<w:tbl>` depth, XML node count, and `w:basedOn` cycle
//! bounds BEFORE emitting a structured [`DocxOssPackage`].

use std::collections::{BTreeMap, HashMap, HashSet};

use serde::{Deserialize, Serialize};

use crate::doc_engine::{
    decode_xml_part_strict, PD262_MAX_COMPRESSION_RATIO, PD262_MAX_DOC_BLOCKS, PD262_MAX_ENTRIES,
    PD262_MAX_ENTRY_BYTES, PD262_MAX_TABLE_DEPTH, PD262_MAX_TOTAL_BYTES, PD262_MAX_XML_DEPTH,
    PD262_MAX_XML_NODES,
};
use crate::encrypted_container::is_ole2_offcrypto_encrypted;
use crate::paint_ir::ColorRgba;
use crate::xml_stream::{attr, local_name, XmlEvent, XmlReader};
use crate::{
    ConsorsOfficeError, ContainerFamily, DocumentFormat, XmlSanitizer, ZipArchiveCodec,
    ZipArchiveEntry, ZipSecurityPolicy,
};

use super::style::{
    apply_p_pr_tag, apply_r_pr_tag, attr_i64, attr_val, parse_ooxml_color, twips_to_pt,
    RawParagraphProps, RawRunProps, StyleSheet, DEFAULT_MAX_STYLE_CHAIN_DEPTH,
};

const ZIP_MAGIC: [u8; 2] = [0x50, 0x4B];
const EMU_PER_PT: f64 = 12_700.0;
/// Maximum byte length allowed for a numbering level `<w:lvlText>` template (Fail-Closed DoS guard).
pub const MAX_NUMBERING_LVL_TEXT_BYTES: usize = 128;

/// Fail-Closed PD-262 limits enforced by the open-source DOCX reader.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct DocxOssLimits {
    pub max_input_bytes: usize,
    pub max_zip_entries: usize,
    pub max_single_entry_bytes: usize,
    pub max_total_uncompressed_bytes: usize,
    pub max_compression_ratio: usize,
    pub max_xml_depth: usize,
    pub max_table_depth: usize,
    pub max_table_rows: usize,
    pub max_table_cols: usize,
    pub max_table_cells: usize,
    pub max_xml_nodes: usize,
    pub max_style_chain_depth: usize,
    pub max_blocks: usize,
}

impl Default for DocxOssLimits {
    fn default() -> Self {
        Self {
            max_input_bytes: PD262_MAX_ENTRY_BYTES,
            max_zip_entries: PD262_MAX_ENTRIES,
            max_single_entry_bytes: PD262_MAX_ENTRY_BYTES,
            max_total_uncompressed_bytes: PD262_MAX_TOTAL_BYTES,
            max_compression_ratio: PD262_MAX_COMPRESSION_RATIO,
            max_xml_depth: PD262_MAX_XML_DEPTH,
            max_table_depth: PD262_MAX_TABLE_DEPTH,
            max_table_rows: 4_096,
            max_table_cols: 256,
            max_table_cells: 100_000,
            max_xml_nodes: PD262_MAX_XML_NODES,
            max_style_chain_depth: DEFAULT_MAX_STYLE_CHAIN_DEPTH,
            max_blocks: PD262_MAX_DOC_BLOCKS,
        }
    }
}

/// Category of complex DOCX feature outside the Step 7 scoped renderer that is audited explicitly
/// rather than silently dropped.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DocUnsupportedFeatureKind {
    MultiColumnLayout,
    FloatingWrapFrame,
    TrackedChanges,
    OmmlMath,
    VmlLegacyShape,
    ComplexFieldCode,
    EmbeddedChart,
    Comments,
    Endnotes,
    SmartArtOrDiagram,
}

/// One audited unsupported or degraded construct in a DOCX package.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct DocUnsupportedFeature {
    pub kind: DocUnsupportedFeatureKind,
    pub part_path: String,
    pub count: usize,
    pub detail: String,
}

/// Explicit feature-loss and degradation report produced for every rendered DOCX.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct DocFeatureLossReport {
    pub multi_column_sections: usize,
    pub floating_frames_count: usize,
    pub tracked_changes_count: usize,
    pub omml_math_count: usize,
    pub vml_shapes_count: usize,
    pub complex_fields_count: usize,
    pub charts_count: usize,
    pub comments_count: usize,
    pub endnotes_count: usize,
    pub smartart_count: usize,
    pub unsupported_elements: Vec<DocUnsupportedFeature>,
    pub warnings: Vec<String>,
}

impl DocFeatureLossReport {
    /// Returns `true` when at least one unsupported or partially degraded feature was detected.
    #[must_use]
    pub fn has_loss(&self) -> bool {
        !self.unsupported_elements.is_empty()
            || self.multi_column_sections > 0
            || self.floating_frames_count > 0
            || self.tracked_changes_count > 0
            || self.omml_math_count > 0
            || self.vml_shapes_count > 0
            || self.complex_fields_count > 0
            || self.charts_count > 0
            || self.comments_count > 0
            || self.endnotes_count > 0
            || self.smartart_count > 0
    }

    /// Total audited unsupported items across all categories.
    #[must_use]
    pub fn total_unsupported_items(&self) -> usize {
        self.unsupported_elements.iter().map(|e| e.count).sum()
    }

    pub(crate) fn record(
        &mut self,
        kind: DocUnsupportedFeatureKind,
        part_path: &str,
        count: usize,
        detail: &str,
    ) {
        if count == 0 {
            return;
        }
        if let Some(existing) = self
            .unsupported_elements
            .iter_mut()
            .find(|item| item.kind == kind && item.part_path == part_path)
        {
            existing.count += count;
            return;
        }
        self.unsupported_elements.push(DocUnsupportedFeature {
            kind,
            part_path: part_path.to_string(),
            count,
            detail: detail.to_string(),
        });
        let msg = format!("{part_path}: {detail}");
        if !self.warnings.contains(&msg) {
            self.warnings.push(msg);
        }
    }
}

/// One OPC relationship entry parsed from `*.rels`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OpcRelationship {
    pub id: String,
    pub rel_type: String,
    pub target: String,
    pub resolved_path: Option<String>,
    pub external: bool,
}

/// Header or footer slot type (`default`, `first`, `even`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum HeaderFooterSlotKind {
    Default,
    First,
    Even,
}

/// Reference from `<w:sectPr>` to a header/footer XML part.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HeaderFooterRef {
    pub slot: HeaderFooterSlotKind,
    pub rel_id: String,
}

/// Section geometry and header/footer references parsed from `<w:sectPr>`.
#[derive(Debug, Clone, PartialEq)]
pub struct SectionProps {
    pub page_width_pt: f64,
    pub page_height_pt: f64,
    pub margin_top_pt: f64,
    pub margin_bottom_pt: f64,
    pub margin_left_pt: f64,
    pub margin_right_pt: f64,
    pub header_dist_pt: f64,
    pub footer_dist_pt: f64,
    pub columns_count: u16,
    pub header_refs: Vec<HeaderFooterRef>,
    pub footer_refs: Vec<HeaderFooterRef>,
}

impl Default for SectionProps {
    fn default() -> Self {
        Self {
            // Standard OOXML Letter fallback (12240 x 15840 twips = 612 x 792 pt).
            page_width_pt: 612.0,
            page_height_pt: 792.0,
            margin_top_pt: 72.0,
            margin_bottom_pt: 72.0,
            margin_left_pt: 72.0,
            margin_right_pt: 72.0,
            header_dist_pt: 36.0,
            footer_dist_pt: 36.0,
            columns_count: 1,
            header_refs: Vec::new(),
            footer_refs: Vec::new(),
        }
    }
}

impl SectionProps {
    /// Usable body width in points between left and right margins.
    #[must_use]
    pub fn content_width_pt(&self) -> f64 {
        (self.page_width_pt - self.margin_left_pt - self.margin_right_pt).max(72.0)
    }

    /// Usable body height in points between top and bottom margins.
    #[must_use]
    pub fn content_height_pt(&self) -> f64 {
        (self.page_height_pt - self.margin_top_pt - self.margin_bottom_pt).max(72.0)
    }
}

/// Inline or anchored image extracted from `<w:drawing>`.
#[derive(Debug, Clone, PartialEq)]
pub struct DocInlineImage {
    pub rel_id: String,
    pub resource_id: String,
    pub width_pt: f64,
    pub height_pt: f64,
    pub natural_width_px: u32,
    pub natural_height_px: u32,
    pub byte_range: (usize, usize),
    pub floating: bool,
}

/// Atomic item inside a [`DocRun`].
#[derive(Debug, Clone, PartialEq)]
pub enum DocRunItem {
    Text {
        text: String,
        byte_range: (usize, usize),
    },
    Tab,
    LineBreak,
    PageBreak,
    Image(DocInlineImage),
    FootnoteRef {
        id: u32,
    },
}

/// One WordprocessingML `<w:r>` run.
#[derive(Debug, Clone, PartialEq)]
pub struct DocRun {
    pub byte_range: (usize, usize),
    pub r_pr: RawRunProps,
    pub items: Vec<DocRunItem>,
    pub hyperlink_target: Option<String>,
}

/// One WordprocessingML `<w:p>` paragraph.
#[derive(Debug, Clone, PartialEq)]
pub struct DocParagraph {
    pub node_id: String,
    pub byte_range: (usize, usize),
    pub p_pr: RawParagraphProps,
    pub runs: Vec<DocRun>,
    pub section_break_after: Option<SectionProps>,
    pub from_textbox: bool,
}

/// Vertical merge marker from `<w:tcPr><w:vMerge .../></w:tcPr>`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum VMergeKind {
    #[default]
    None,
    Restart,
    Continue,
}

/// One WordprocessingML `<w:tc>` table cell.
#[derive(Debug, Clone, PartialEq)]
pub struct DocTableCell {
    pub grid_span: usize,
    pub v_merge: VMergeKind,
    pub width_pt: Option<f64>,
    pub shading: Option<ColorRgba>,
    pub blocks: Vec<DocBlock>,
    pub byte_range: (usize, usize),
}

/// One WordprocessingML `<w:tr>` table row.
#[derive(Debug, Clone, PartialEq)]
pub struct DocTableRow {
    pub cells: Vec<DocTableCell>,
    pub min_height_pt: Option<f64>,
    pub is_header: bool,
}

/// One WordprocessingML `<w:tbl>` table (supports recursive nested tables).
#[derive(Debug, Clone, PartialEq)]
pub struct DocTable {
    pub node_id: String,
    pub byte_range: (usize, usize),
    pub col_widths_pt: Vec<f64>,
    pub table_width_pt: Option<f64>,
    pub border_color: ColorRgba,
    pub border_width_pt: f64,
    pub rows: Vec<DocTableRow>,
}

/// Top-level or cell-level document flow block.
#[derive(Debug, Clone, PartialEq)]
pub enum DocBlock {
    Paragraph(Box<DocParagraph>),
    Table(DocTable),
}

/// One numbering level definition from `word/numbering.xml`.
#[derive(Debug, Clone, PartialEq)]
pub struct NumberingLevel {
    pub ilvl: u8,
    pub num_fmt: String,
    pub lvl_text: String,
    pub start: u32,
    pub indent_left_pt: f64,
    pub hanging_pt: f64,
}

/// Parsed `word/numbering.xml` catalog.
#[derive(Debug, Clone, Default)]
pub struct NumberingCatalog {
    pub abstract_nums: HashMap<u32, HashMap<u8, NumberingLevel>>,
    pub num_to_abstract: HashMap<u32, u32>,
}

impl NumberingCatalog {
    /// Resolves `(marker_text, indent_left_pt, hanging_pt)` for `(num_id, ilvl, counter)`.
    #[must_use]
    pub fn format_marker(&self, num_id: u32, ilvl: u8, counter: u32) -> (String, f64, f64) {
        let lvl = self
            .num_to_abstract
            .get(&num_id)
            .and_then(|abs_id| self.abstract_nums.get(abs_id))
            .and_then(|levels| levels.get(&ilvl));

        let Some(lvl) = lvl else {
            let indent = 18.0 * f64::from(ilvl + 1);
            return ("• ".to_string(), indent, 12.0);
        };

        let formatted_num = match lvl.num_fmt.as_str() {
            "bullet" => {
                let raw = lvl.lvl_text.trim();
                let symbol = if raw.is_empty()
                    || raw.chars().all(|c| ('\u{F000}'..='\u{F0FF}').contains(&c))
                {
                    "•"
                } else {
                    raw
                };
                return (format!("{symbol} "), lvl.indent_left_pt, lvl.hanging_pt);
            }
            "lowerLetter" => alpha_marker(counter, false),
            "upperLetter" => alpha_marker(counter, true),
            "lowerRoman" => roman_marker(counter, false),
            "upperRoman" => roman_marker(counter, true),
            "none" => String::new(),
            _ => counter.to_string(),
        };

        let placeholder = format!("%{}", ilvl + 1);
        let text = if lvl.lvl_text.contains(&placeholder) {
            // Replace only the first level placeholder to prevent `%1%1...` expansion amplification.
            lvl.lvl_text.replacen(&placeholder, &formatted_num, 1)
        } else if formatted_num.is_empty() {
            String::new()
        } else {
            format!("{formatted_num}.")
        };

        let marker = if text.is_empty() {
            String::new()
        } else {
            format!("{text} ")
        };
        (marker, lvl.indent_left_pt, lvl.hanging_pt)
    }

    /// Returns the configured start number for `(num_id, ilvl)` (default 1).
    #[must_use]
    pub fn start_value(&self, num_id: u32, ilvl: u8) -> u32 {
        self.num_to_abstract
            .get(&num_id)
            .and_then(|abs_id| self.abstract_nums.get(abs_id))
            .and_then(|levels| levels.get(&ilvl))
            .map_or(1, |lvl| lvl.start)
    }
}

fn alpha_marker(n: u32, upper: bool) -> String {
    let idx = n.saturating_sub(1) % 26;
    let base = if upper { b'A' } else { b'a' };
    char::from(base + idx as u8).to_string()
}

fn roman_marker(mut n: u32, upper: bool) -> String {
    // Standard Roman numerals are defined for 1..=3999 (at most 15 bytes: "MMMDCCCLXXXVIII").
    // Fall back to decimal outside that range to prevent unbounded `M` repetition DoS.
    if n == 0 || n > 3_999 {
        return n.to_string();
    }
    const TABLE: [(u32, &str); 13] = [
        (1000, "M"),
        (900, "CM"),
        (500, "D"),
        (400, "CD"),
        (100, "C"),
        (90, "XC"),
        (50, "L"),
        (40, "XL"),
        (10, "X"),
        (9, "IX"),
        (5, "V"),
        (4, "IV"),
        (1, "I"),
    ];
    let mut out = String::new();
    for (val, sym) in TABLE {
        while n >= val {
            out.push_str(sym);
            n -= val;
        }
    }
    if upper {
        out
    } else {
        out.to_ascii_lowercase()
    }
}

/// One footnote parsed from `word/footnotes.xml`.
#[derive(Debug, Clone, PartialEq)]
pub struct DocFootnote {
    pub id: u32,
    pub paragraphs: Vec<DocParagraph>,
}

/// One review comment parsed from `word/comments.xml`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DocComment {
    pub id: u32,
    pub author: String,
    pub text: String,
}

/// Fully preflighted and parsed DOCX package produced by the zero-`docx4` OSS reader.
#[derive(Debug, Clone)]
pub struct DocxOssPackage {
    pub main_part_path: String,
    pub main_xml: String,
    pub styles: StyleSheet,
    pub numbering: NumberingCatalog,
    pub body: Vec<DocBlock>,
    pub section: SectionProps,
    pub headers: BTreeMap<String, Vec<DocBlock>>,
    pub footers: BTreeMap<String, Vec<DocBlock>>,
    pub footnotes: BTreeMap<u32, DocFootnote>,
    pub comments: Vec<DocComment>,
    pub rels: BTreeMap<String, OpcRelationship>,
    pub media_dimensions: HashMap<String, (u32, u32)>,
    pub loss_report: DocFeatureLossReport,
    pub entry_count: usize,
    pub uncompressed_bytes: usize,
}

impl DocxOssPackage {
    /// Parses untrusted `.docx`/`.dotx` bytes with default PD-262 limits.
    pub fn parse(bytes: &[u8]) -> Result<Self, ConsorsOfficeError> {
        Self::parse_with_limits(bytes, &DocxOssLimits::default())
    }

    /// Parses untrusted `.docx`/`.dotx` bytes enforcing caller-supplied Fail-Closed limits.
    pub fn parse_with_limits(
        bytes: &[u8],
        limits: &DocxOssLimits,
    ) -> Result<Self, ConsorsOfficeError> {
        if bytes.is_empty() {
            return Err(ConsorsOfficeError::EmptyPayload);
        }
        if bytes.len() > limits.max_input_bytes {
            return Err(ConsorsOfficeError::PayloadTooLarge {
                actual: bytes.len(),
                max: limits.max_input_bytes,
            });
        }
        if is_ole2_offcrypto_encrypted(bytes) {
            return Err(ConsorsOfficeError::EncryptedDocumentUnsupported(
                DocumentFormat::Docx,
            ));
        }
        if bytes.len() < 4 || bytes[..2] != ZIP_MAGIC {
            return Err(ConsorsOfficeError::SignatureMismatch {
                expected: ContainerFamily::ZipOoxml,
                detail: "DOCX PKZIP 시그니처가 아닙니다.".to_string(),
            });
        }

        let zip_bytes = strip_safe_eocd_trailing_newline(bytes);
        let policy = ZipSecurityPolicy {
            max_entries: limits.max_zip_entries,
            max_single_entry_uncompressed_bytes: limits.max_single_entry_bytes as u64,
            max_total_uncompressed_bytes: limits.max_total_uncompressed_bytes as u64,
            max_compression_ratio: limits.max_compression_ratio as f64,
            ..ZipSecurityPolicy::default()
        };
        let entries = ZipArchiveCodec::unpack(zip_bytes, &policy)?;
        let uncompressed_bytes: usize = entries.iter().map(|e| e.data.len()).sum();

        validate_entries_and_xml(&entries, limits)?;

        let mut parts: HashMap<String, &[u8]> = HashMap::with_capacity(entries.len());
        let mut parts_ci: HashMap<String, String> = HashMap::with_capacity(entries.len());
        let mut media_dimensions: HashMap<String, (u32, u32)> = HashMap::new();
        let mut loss_report = DocFeatureLossReport::default();

        for entry in &entries {
            let lower = entry.path.to_ascii_lowercase();
            parts.insert(entry.path.clone(), entry.data.as_slice());
            parts_ci.insert(lower.clone(), entry.path.clone());

            if lower.starts_with("word/media/") {
                if let Some(dims) = probe_image_dimensions(&entry.data) {
                    media_dimensions.insert(entry.path.clone(), dims);
                }
            } else if lower.starts_with("word/charts/") && lower.ends_with(".xml") {
                loss_report.charts_count += 1;
                loss_report.record(
                    DocUnsupportedFeatureKind::EmbeddedChart,
                    &entry.path,
                    1,
                    "임베드 OOXML 차트는 Step 7 DOCX OSS 렌더러에서 벡터 렌더링되지 않으며 경고로 보고됩니다.",
                );
            } else if lower.starts_with("word/diagrams/") && lower.ends_with(".xml") {
                loss_report.smartart_count += 1;
                loss_report.record(
                    DocUnsupportedFeatureKind::SmartArtOrDiagram,
                    &entry.path,
                    1,
                    "SmartArt 다이어그램 파트는 Step 7 DOCX OSS 렌더러에서 도형으로 렌더링되지 않습니다.",
                );
            }
        }

        // Resolve root relationship to locate main document part.
        let main_part_path = resolve_main_part_path(&parts, &parts_ci)?;
        let main_bytes = parts.get(&main_part_path).copied().ok_or_else(|| {
            ConsorsOfficeError::CorruptedContainer(format!(
                "DOCX 본문 파트('{main_part_path}')를 찾을 수 없습니다."
            ))
        })?;
        let main_xml = decode_xml_part_strict(main_bytes, &main_part_path)?.into_owned();
        verify_document_root_element(&main_xml)?;

        let rels_path = rels_part_for(&main_part_path);
        let rels = match lookup_part_ci(&parts, &parts_ci, &rels_path) {
            Some((actual, data)) => {
                let xml = decode_xml_part_strict(data, actual)?;
                parse_rels_xml(&xml, &main_part_path)?
            }
            None => BTreeMap::new(),
        };

        // Parse word/styles.xml (strict cycle guard!).
        let styles =
            match resolve_rel_or_default(&parts, &parts_ci, &rels, "/styles", "word/styles.xml") {
                Some((actual, data)) => {
                    let xml = decode_xml_part_strict(data, actual)?;
                    StyleSheet::parse_xml(&xml, limits.max_style_chain_depth)?
                }
                None => StyleSheet::default(),
            };

        // Parse word/numbering.xml.
        let numbering = match resolve_rel_or_default(
            &parts,
            &parts_ci,
            &rels,
            "/numbering",
            "word/numbering.xml",
        ) {
            Some((actual, data)) => {
                let xml = decode_xml_part_strict(data, actual)?;
                parse_numbering_xml(&xml)?
            }
            None => NumberingCatalog::default(),
        };

        // Parse main document body.
        let (body, section) = parse_story_xml(
            &main_xml,
            &main_part_path,
            "body",
            &rels,
            &media_dimensions,
            limits,
            &mut loss_report,
        )?;

        // Parse referenced headers and footers.
        let mut headers = BTreeMap::new();
        let mut footers = BTreeMap::new();
        let mut all_hf_refs: Vec<(&str, bool)> = Vec::new();
        for href in &section.header_refs {
            all_hf_refs.push((href.rel_id.as_str(), true));
        }
        for fref in &section.footer_refs {
            all_hf_refs.push((fref.rel_id.as_str(), false));
        }
        for block in &body {
            if let DocBlock::Paragraph(p) = block {
                if let Some(ref sp) = p.section_break_after {
                    for href in &sp.header_refs {
                        all_hf_refs.push((href.rel_id.as_str(), true));
                    }
                    for fref in &sp.footer_refs {
                        all_hf_refs.push((fref.rel_id.as_str(), false));
                    }
                }
            }
        }
        for (rel_id, is_header) in all_hf_refs {
            if (is_header && headers.contains_key(rel_id))
                || (!is_header && footers.contains_key(rel_id))
            {
                continue;
            }
            let Some(rel) = rels.get(rel_id) else {
                continue;
            };
            let Some(ref target_path) = rel.resolved_path else {
                continue;
            };
            let Some((actual, data)) = lookup_part_ci(&parts, &parts_ci, target_path) else {
                continue;
            };
            let story_rels_path = rels_part_for(actual);
            let story_rels = match lookup_part_ci(&parts, &parts_ci, &story_rels_path) {
                Some((r_actual, r_data)) => {
                    let r_xml = decode_xml_part_strict(r_data, r_actual)?;
                    parse_rels_xml(&r_xml, actual)?
                }
                None => BTreeMap::new(),
            };
            let xml = decode_xml_part_strict(data, actual)?;
            let prefix = if is_header {
                format!("hdr-{rel_id}")
            } else {
                format!("ftr-{rel_id}")
            };
            let (blocks, _) = parse_story_xml(
                &xml,
                actual,
                &prefix,
                &story_rels,
                &media_dimensions,
                limits,
                &mut loss_report,
            )?;
            if is_header {
                headers.insert(rel_id.to_string(), blocks);
            } else {
                footers.insert(rel_id.to_string(), blocks);
            }
        }

        // Parse word/footnotes.xml.
        let footnotes = match resolve_rel_or_default(
            &parts,
            &parts_ci,
            &rels,
            "/footnotes",
            "word/footnotes.xml",
        ) {
            Some((actual, data)) => {
                let xml = decode_xml_part_strict(data, actual)?;
                parse_footnotes_xml(
                    &xml,
                    actual,
                    &rels,
                    &media_dimensions,
                    limits,
                    &mut loss_report,
                )?
            }
            None => BTreeMap::new(),
        };

        // Audit word/endnotes.xml if non-separator endnotes exist.
        if let Some((actual, data)) =
            resolve_rel_or_default(&parts, &parts_ci, &rels, "/endnotes", "word/endnotes.xml")
        {
            let xml = decode_xml_part_strict(data, actual)?;
            let endnote_count = count_real_notes(&xml, "endnote")?;
            if endnote_count > 0 {
                loss_report.endnotes_count += endnote_count;
                loss_report.record(
                    DocUnsupportedFeatureKind::Endnotes,
                    actual,
                    endnote_count,
                    "미주(endnotes) 본문은 Step 7 범위에서 별도 말미 페이지로 조판되지 않습니다.",
                );
            }
        }

        // Parse and audit word/comments.xml.
        let comments = match resolve_rel_or_default(
            &parts,
            &parts_ci,
            &rels,
            "/comments",
            "word/comments.xml",
        ) {
            Some((actual, data)) => {
                let xml = decode_xml_part_strict(data, actual)?;
                let parsed = parse_comments_xml(&xml)?;
                if !parsed.is_empty() {
                    loss_report.comments_count += parsed.len();
                    loss_report.record(
                        DocUnsupportedFeatureKind::Comments,
                        actual,
                        parsed.len(),
                        "검토 메모(comments.xml)는 여백 풍선으로 렌더링되지 않으며 손실 보고서에 기록됩니다.",
                    );
                }
                parsed
            }
            None => Vec::new(),
        };

        Ok(Self {
            main_part_path,
            main_xml,
            styles,
            numbering,
            body,
            section,
            headers,
            footers,
            footnotes,
            comments,
            rels,
            media_dimensions,
            loss_report,
            entry_count: entries.len(),
            uncompressed_bytes,
        })
    }
}

fn validate_entries_and_xml(
    entries: &[ZipArchiveEntry],
    limits: &DocxOssLimits,
) -> Result<(), ConsorsOfficeError> {
    let mut seen_lower: HashSet<String> = HashSet::with_capacity(entries.len());

    for entry in entries {
        let path = &entry.path;
        if path.is_empty()
            || path.starts_with('/')
            || path.contains('\\')
            || path.chars().any(char::is_control)
            || path
                .split('/')
                .any(|seg| seg.is_empty() || seg == "." || seg == "..")
        {
            return Err(ConsorsOfficeError::SecurityViolation(format!(
                "DOCX 컨테이너에 허용되지 않는 경로가 포함되어 있습니다: '{path}'"
            )));
        }

        let lower = path.to_ascii_lowercase();
        if !seen_lower.insert(lower.clone()) {
            return Err(ConsorsOfficeError::SecurityViolation(format!(
                "DOCX 컨테이너에 대소문자 중복 경로가 포함되어 있습니다: '{path}'"
            )));
        }

        if lower == "encryptioninfo" || lower == "encryptedpackage" {
            return Err(ConsorsOfficeError::EncryptedDocumentUnsupported(
                DocumentFormat::Docx,
            ));
        }

        if lower.ends_with("vbaproject.bin") {
            return Err(ConsorsOfficeError::SecurityViolation(format!(
                "문서에 허용되지 않는 매크로 바이너리가 포함되어 있습니다: '{path}'"
            )));
        }

        if lower.ends_with(".xml") || lower.ends_with(".rels") {
            let text = decode_xml_part_strict(&entry.data, path)?;
            XmlSanitizer::validate_safe_xml(&text)?;
            preflight_xml_bounds(&text, path, limits)?;
        }
    }

    Ok(())
}

fn preflight_xml_bounds(
    xml: &str,
    part_path: &str,
    limits: &DocxOssLimits,
) -> Result<(), ConsorsOfficeError> {
    let mut reader = XmlReader::with_budget(xml, limits.max_xml_nodes.saturating_mul(2).max(16));
    let mut depth = 0usize;
    let mut table_depth = 0usize;
    let mut nodes = 0usize;

    while let Some(ev) = reader.next_event()? {
        match ev {
            XmlEvent::Start { name, .. } => {
                depth += 1;
                nodes += 1;
                if depth > limits.max_xml_depth {
                    return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                        "문서 XML('{part_path}') 중첩 깊이({depth})가 상한({})을 초과했습니다.",
                        limits.max_xml_depth
                    )));
                }
                if nodes > limits.max_xml_nodes {
                    return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                        "문서 XML('{part_path}') 노드 수({nodes})가 상한({})을 초과했습니다.",
                        limits.max_xml_nodes
                    )));
                }
                if local_name(name) == "tbl" {
                    table_depth += 1;
                    if table_depth > limits.max_table_depth {
                        return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                            "문서 XML('{part_path}') 중첩 표 깊이({table_depth})가 상한({})을 초과했습니다.",
                            limits.max_table_depth
                        )));
                    }
                }
            }
            XmlEvent::End(name) => {
                depth = depth.saturating_sub(1);
                if local_name(name) == "tbl" {
                    table_depth = table_depth.saturating_sub(1);
                }
            }
            XmlEvent::Text(_) => {}
        }
    }
    Ok(())
}

fn lookup_part_ci<'a>(
    parts: &'a HashMap<String, &'a [u8]>,
    parts_ci: &'a HashMap<String, String>,
    target: &str,
) -> Option<(&'a str, &'a [u8])> {
    let trimmed = target.trim_start_matches('/');
    if let Some((k, v)) = parts.get_key_value(trimmed) {
        return Some((k.as_str(), *v));
    }
    let key = parts_ci.get(&trimmed.to_ascii_lowercase())?;
    parts.get_key_value(key).map(|(k, v)| (k.as_str(), *v))
}

fn resolve_rel_or_default<'a>(
    parts: &'a HashMap<String, &'a [u8]>,
    parts_ci: &'a HashMap<String, String>,
    rels: &BTreeMap<String, OpcRelationship>,
    rel_suffix: &str,
    default_path: &str,
) -> Option<(&'a str, &'a [u8])> {
    for rel in rels.values() {
        if !rel.external && rel.rel_type.to_ascii_lowercase().ends_with(rel_suffix) {
            if let Some(ref resolved) = rel.resolved_path {
                if let Some(found) = lookup_part_ci(parts, parts_ci, resolved) {
                    return Some(found);
                }
            }
        }
    }
    lookup_part_ci(parts, parts_ci, default_path)
}

fn resolve_main_part_path(
    parts: &HashMap<String, &[u8]>,
    parts_ci: &HashMap<String, String>,
) -> Result<String, ConsorsOfficeError> {
    if let Some((actual, data)) = lookup_part_ci(parts, parts_ci, "_rels/.rels") {
        let xml = decode_xml_part_strict(data, actual)?;
        let root_rels = parse_rels_xml(&xml, "")?;
        for rel in root_rels.values() {
            if !rel.external
                && rel
                    .rel_type
                    .to_ascii_lowercase()
                    .ends_with("/officedocument")
            {
                if let Some(ref target) = rel.resolved_path {
                    if let Some((found_path, _)) = lookup_part_ci(parts, parts_ci, target) {
                        return Ok(found_path.to_string());
                    }
                }
            }
        }
    }
    if let Some((found_path, _)) = lookup_part_ci(parts, parts_ci, "word/document.xml") {
        return Ok(found_path.to_string());
    }
    Err(ConsorsOfficeError::CorruptedContainer(
        "DOCX 컨테이너에 본문 파트(word/document.xml)가 없습니다.".to_string(),
    ))
}

fn verify_document_root_element(xml: &str) -> Result<(), ConsorsOfficeError> {
    let mut reader = XmlReader::new(xml);
    while let Some(ev) = reader.next_event()? {
        if let XmlEvent::Start { name, .. } = ev {
            if local_name(name) == "document" {
                return Ok(());
            }
            return Err(ConsorsOfficeError::CorruptedContainer(format!(
                "DOCX 본문 루트 요소('{name}')가 올바른 WordprocessingML 문서가 아닙니다."
            )));
        }
    }
    Err(ConsorsOfficeError::CorruptedContainer(
        "DOCX 본문 XML이 비어 있습니다.".to_string(),
    ))
}

pub(crate) fn rels_part_for(part: &str) -> String {
    match part.rsplit_once('/') {
        Some((dir, file)) => format!("{dir}/_rels/{file}.rels"),
        None => format!("_rels/{part}.rels"),
    }
}

fn resolve_opc_target(base_part: &str, target: &str) -> Result<String, ConsorsOfficeError> {
    let trimmed = target.trim();
    if trimmed.contains('\\') || trimmed.chars().any(char::is_control) {
        return Err(ConsorsOfficeError::SecurityViolation(format!(
            "OPC 관계 대상 경로가 안전하지 않습니다: '{target}'"
        )));
    }
    let raw = trimmed.strip_prefix('/').unwrap_or(trimmed);
    let mut stack: Vec<&str> = if trimmed.starts_with('/') {
        Vec::new()
    } else {
        match base_part.rsplit_once('/') {
            Some((dir, _)) if !dir.is_empty() => dir.split('/').collect(),
            _ => Vec::new(),
        }
    };
    for seg in raw.split('/') {
        match seg {
            "" | "." => {}
            ".." => {
                if stack.pop().is_none() {
                    return Err(ConsorsOfficeError::SecurityViolation(format!(
                        "OPC 관계 대상이 패키지 루트를 벗어났습니다: '{target}'"
                    )));
                }
            }
            other => stack.push(other),
        }
    }
    Ok(stack.join("/"))
}

fn parse_rels_xml(
    xml: &str,
    base_part: &str,
) -> Result<BTreeMap<String, OpcRelationship>, ConsorsOfficeError> {
    let mut out = BTreeMap::new();
    let mut reader = XmlReader::new(xml);
    while let Some(ev) = reader.next_event()? {
        if let XmlEvent::Start { name, attrs } = ev {
            if local_name(name) != "Relationship" {
                continue;
            }
            let Some(id) = attr(&attrs, "Id").map(|s| s.into_owned()) else {
                continue;
            };
            let rel_type = attr(&attrs, "Type")
                .map(|s| s.into_owned())
                .unwrap_or_default();
            let target = attr(&attrs, "Target")
                .map(|s| s.into_owned())
                .unwrap_or_default();
            let external =
                attr(&attrs, "TargetMode").is_some_and(|m| m.eq_ignore_ascii_case("External"));
            let resolved_path = if external {
                None
            } else {
                Some(resolve_opc_target(base_part, &target)?)
            };
            out.insert(
                id.clone(),
                OpcRelationship {
                    id,
                    rel_type,
                    target,
                    resolved_path,
                    external,
                },
            );
        }
    }
    Ok(out)
}

fn parse_numbering_xml(xml: &str) -> Result<NumberingCatalog, ConsorsOfficeError> {
    let mut catalog = NumberingCatalog::default();
    let mut reader = XmlReader::new(xml);

    let mut cur_abstract_id: Option<u32> = None;
    let mut cur_lvl: Option<NumberingLevel> = None;
    let mut cur_num_id: Option<u32> = None;

    while let Some(ev) = reader.next_event()? {
        match ev {
            XmlEvent::Start { name, attrs } => match local_name(name) {
                "abstractNum" => {
                    cur_abstract_id =
                        attr_i64(&attrs, "abstractNumId").and_then(|v| u32::try_from(v).ok());
                }
                "lvl" if cur_abstract_id.is_some() => {
                    if let Some(ilvl) = attr_i64(&attrs, "ilvl").and_then(|v| u8::try_from(v).ok())
                    {
                        cur_lvl = Some(NumberingLevel {
                            ilvl,
                            num_fmt: "decimal".to_string(),
                            lvl_text: format!("%{}.", ilvl + 1),
                            start: 1,
                            indent_left_pt: 18.0 * f64::from(ilvl + 1),
                            hanging_pt: 12.0,
                        });
                    }
                }
                "start" => {
                    if let Some(ref mut lvl) = cur_lvl {
                        if let Some(v) = attr_i64(&attrs, "val").and_then(|n| u32::try_from(n).ok())
                        {
                            lvl.start = v;
                        }
                    }
                }
                "numFmt" => {
                    if let Some(ref mut lvl) = cur_lvl {
                        if let Some(v) = attr_val(&attrs) {
                            lvl.num_fmt = v;
                        }
                    }
                }
                "lvlText" => {
                    if let Some(ref mut lvl) = cur_lvl {
                        if let Some(v) = attr_val(&attrs) {
                            if v.len() > MAX_NUMBERING_LVL_TEXT_BYTES {
                                return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                                    "번호 매기기 서식 문자열(<w:lvlText>, {} bytes)이 보안 상한({MAX_NUMBERING_LVL_TEXT_BYTES} bytes)을 초과했습니다.",
                                    v.len()
                                )));
                            }
                            lvl.lvl_text = v;
                        }
                    }
                }
                "ind" => {
                    if let Some(ref mut lvl) = cur_lvl {
                        if let Some(left) = attr_i64(&attrs, "left") {
                            if left >= 0 {
                                lvl.indent_left_pt = twips_to_pt(left as f64).clamp(0.0, 240.0);
                            }
                        }
                        if let Some(hanging) = attr_i64(&attrs, "hanging") {
                            if hanging >= 0 {
                                lvl.hanging_pt = twips_to_pt(hanging as f64).clamp(0.0, 120.0);
                            }
                        }
                    }
                }
                "num" => {
                    cur_num_id = attr_i64(&attrs, "numId").and_then(|v| u32::try_from(v).ok());
                }
                "abstractNumId" => {
                    if let (Some(num_id), Some(abs_id)) = (
                        cur_num_id,
                        attr_i64(&attrs, "val").and_then(|v| u32::try_from(v).ok()),
                    ) {
                        catalog.num_to_abstract.insert(num_id, abs_id);
                    }
                }
                _ => {}
            },
            XmlEvent::End(name) => match local_name(name) {
                "lvl" => {
                    if let (Some(abs_id), Some(lvl)) = (cur_abstract_id, cur_lvl.take()) {
                        catalog
                            .abstract_nums
                            .entry(abs_id)
                            .or_default()
                            .insert(lvl.ilvl, lvl);
                    }
                }
                "abstractNum" => cur_abstract_id = None,
                "num" => cur_num_id = None,
                _ => {}
            },
            XmlEvent::Text(_) => {}
        }
    }

    Ok(catalog)
}

fn parse_footnotes_xml(
    xml: &str,
    part_path: &str,
    rels: &BTreeMap<String, OpcRelationship>,
    media_dims: &HashMap<String, (u32, u32)>,
    limits: &DocxOssLimits,
    loss_report: &mut DocFeatureLossReport,
) -> Result<BTreeMap<u32, DocFootnote>, ConsorsOfficeError> {
    let mut out = BTreeMap::new();
    let mut reader = XmlReader::new(xml);

    while let Some(ev) = reader.next_event()? {
        if let XmlEvent::Start { name, attrs } = ev {
            if local_name(name) != "footnote" {
                continue;
            }
            let raw_id = attr_i64(&attrs, "id").unwrap_or(-1);
            let fn_type = attr(&attrs, "w:type").or_else(|| attr(&attrs, "type"));
            if raw_id < 0
                || fn_type
                    .as_deref()
                    .is_some_and(|t| t == "separator" || t == "continuationSeparator")
            {
                reader.skip_subtree()?;
                continue;
            }
            let id = raw_id as u32;
            let mut paragraphs = Vec::new();
            let mut p_idx = 0usize;
            let mut depth = 1usize;
            let mut extra_txbx = Vec::new();
            while depth > 0 {
                let Some(inner) = reader.next_event()? else {
                    break;
                };
                match inner {
                    XmlEvent::Start { name: n, .. } => {
                        if local_name(n) == "p" && depth == 1 {
                            let start_byte = reader.last_event_span().start;
                            let para = parse_paragraph(
                                &mut reader,
                                start_byte,
                                format!("fn-{id}-p-{p_idx}"),
                                part_path,
                                rels,
                                media_dims,
                                false,
                                loss_report,
                                &mut extra_txbx,
                            )?;
                            p_idx += 1;
                            paragraphs.push(para);
                        } else {
                            depth += 1;
                        }
                    }
                    XmlEvent::End(_) => depth -= 1,
                    XmlEvent::Text(_) => {}
                }
            }
            if paragraphs.len() > limits.max_blocks {
                return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                    "각주 문단 수가 허용 상한을 초과했습니다.".to_string(),
                ));
            }
            out.insert(id, DocFootnote { id, paragraphs });
        }
    }
    Ok(out)
}

fn count_real_notes(xml: &str, tag: &str) -> Result<usize, ConsorsOfficeError> {
    let mut reader = XmlReader::new(xml);
    let mut count = 0usize;
    while let Some(ev) = reader.next_event()? {
        if let XmlEvent::Start { name, attrs } = ev {
            if local_name(name) == tag {
                let id = attr_i64(&attrs, "id").unwrap_or(-1);
                let ty = attr(&attrs, "w:type").or_else(|| attr(&attrs, "type"));
                if id >= 0
                    && !ty
                        .as_deref()
                        .is_some_and(|t| t == "separator" || t == "continuationSeparator")
                {
                    count += 1;
                }
            }
        }
    }
    Ok(count)
}

fn parse_comments_xml(xml: &str) -> Result<Vec<DocComment>, ConsorsOfficeError> {
    let mut out = Vec::new();
    let mut reader = XmlReader::new(xml);
    let mut cur: Option<DocComment> = None;
    let mut in_text = false;

    while let Some(ev) = reader.next_event()? {
        match ev {
            XmlEvent::Start { name, attrs } => match local_name(name) {
                "comment" => {
                    let id = attr_i64(&attrs, "id")
                        .and_then(|v| u32::try_from(v).ok())
                        .unwrap_or(0);
                    let author = attr(&attrs, "w:author")
                        .or_else(|| attr(&attrs, "author"))
                        .map(|s| s.into_owned())
                        .unwrap_or_default();
                    cur = Some(DocComment {
                        id,
                        author,
                        text: String::new(),
                    });
                }
                "t" if cur.is_some() => in_text = true,
                _ => {}
            },
            XmlEvent::End(name) => match local_name(name) {
                "t" => in_text = false,
                "comment" => {
                    if let Some(c) = cur.take() {
                        out.push(c);
                    }
                    in_text = false;
                }
                _ => {}
            },
            XmlEvent::Text(txt) if in_text => {
                if let Some(ref mut c) = cur {
                    c.text.push_str(&txt);
                }
            }
            XmlEvent::Text(_) => {}
        }
    }
    Ok(out)
}

fn parse_story_xml(
    xml: &str,
    part_path: &str,
    id_prefix: &str,
    rels: &BTreeMap<String, OpcRelationship>,
    media_dims: &HashMap<String, (u32, u32)>,
    limits: &DocxOssLimits,
    loss_report: &mut DocFeatureLossReport,
) -> Result<(Vec<DocBlock>, SectionProps), ConsorsOfficeError> {
    let mut reader = XmlReader::new(xml);
    let mut blocks = Vec::new();
    let mut section = SectionProps::default();
    let mut block_counter = 0usize;

    while let Some(ev) = reader.next_event()? {
        if let XmlEvent::Start { name, .. } = ev {
            match local_name(name) {
                "body" | "hdr" | "ftr" => {
                    parse_block_container(
                        &mut reader,
                        part_path,
                        id_prefix,
                        rels,
                        media_dims,
                        limits,
                        0,
                        &mut block_counter,
                        &mut blocks,
                        Some(&mut section),
                        loss_report,
                    )?;
                    break;
                }
                _ => {}
            }
        }
    }

    Ok((blocks, section))
}

#[expect(
    clippy::too_many_arguments,
    reason = "recursive container parser shares read-only limits/rels and mutable block counters"
)]
fn parse_block_container(
    reader: &mut XmlReader<'_>,
    part_path: &str,
    id_prefix: &str,
    rels: &BTreeMap<String, OpcRelationship>,
    media_dims: &HashMap<String, (u32, u32)>,
    limits: &DocxOssLimits,
    table_depth: usize,
    block_counter: &mut usize,
    out_blocks: &mut Vec<DocBlock>,
    mut out_section: Option<&mut SectionProps>,
    loss_report: &mut DocFeatureLossReport,
) -> Result<(), ConsorsOfficeError> {
    let mut wrapper_depth = 0usize;

    while let Some(ev) = reader.next_event()? {
        match ev {
            XmlEvent::Start { name, .. } => {
                let local = local_name(name);
                match local {
                    "p" => {
                        *block_counter += 1;
                        if *block_counter > limits.max_blocks {
                            return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                                "문서 블록 수가 보안 상한({})을 초과했습니다.",
                                limits.max_blocks
                            )));
                        }
                        let start_byte = reader.last_event_span().start;
                        let node_id = format!("{id_prefix}-p-{}", *block_counter - 1);
                        let mut extra_txbx_paras = Vec::new();
                        let para = parse_paragraph(
                            reader,
                            start_byte,
                            node_id,
                            part_path,
                            rels,
                            media_dims,
                            false,
                            loss_report,
                            &mut extra_txbx_paras,
                        )?;
                        out_blocks.push(DocBlock::Paragraph(Box::new(para)));
                        for txbx_p in extra_txbx_paras {
                            out_blocks.push(DocBlock::Paragraph(Box::new(txbx_p)));
                        }
                    }
                    "tbl" => {
                        let next_depth = table_depth + 1;
                        if next_depth > limits.max_table_depth {
                            return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                                "중첩 표 깊이({next_depth})가 보안 상한({})을 초과했습니다.",
                                limits.max_table_depth
                            )));
                        }
                        *block_counter += 1;
                        if *block_counter > limits.max_blocks {
                            return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                                "문서 블록 수가 보안 상한({})을 초과했습니다.",
                                limits.max_blocks
                            )));
                        }
                        let start_byte = reader.last_event_span().start;
                        let node_id = format!("{id_prefix}-tbl-{}", *block_counter - 1);
                        let tbl = parse_table(
                            reader,
                            start_byte,
                            node_id,
                            part_path,
                            rels,
                            media_dims,
                            limits,
                            next_depth,
                            block_counter,
                            loss_report,
                        )?;
                        out_blocks.push(DocBlock::Table(tbl));
                    }
                    "sectPr" if wrapper_depth == 0 => {
                        let parsed = parse_sect_pr(reader, part_path, loss_report)?;
                        if let Some(ref mut sec) = out_section {
                            **sec = parsed;
                        }
                    }
                    "sdt" | "sdtContent" => {
                        // Unwrap structured document tags transparently.
                        wrapper_depth += 1;
                    }
                    "Fallback" => {
                        // Prefer mc:Choice over mc:Fallback to prevent duplicate content.
                        reader.skip_subtree()?;
                    }
                    "AlternateContent" | "Choice" => {
                        wrapper_depth += 1;
                    }
                    "oMathPara" | "oMath" => {
                        loss_report.omml_math_count += 1;
                        loss_report.record(
                            DocUnsupportedFeatureKind::OmmlMath,
                            part_path,
                            1,
                            "OMML 수식(<m:oMath>)은 Step 7 범위에서 수식 조판되지 않으며 손실 보고서에 기록됩니다.",
                        );
                        reader.skip_subtree()?;
                    }
                    _ => {
                        reader.skip_subtree()?;
                    }
                }
            }
            XmlEvent::End(_) => {
                if wrapper_depth == 0 {
                    break;
                }
                wrapper_depth -= 1;
            }
            XmlEvent::Text(_) => {}
        }
    }
    Ok(())
}

#[expect(
    clippy::too_many_arguments,
    reason = "paragraph parser collects inline runs, textbox paragraphs, and loss audits in one pass"
)]
fn parse_paragraph(
    reader: &mut XmlReader<'_>,
    start_byte: usize,
    node_id: String,
    part_path: &str,
    rels: &BTreeMap<String, OpcRelationship>,
    media_dims: &HashMap<String, (u32, u32)>,
    from_textbox: bool,
    loss_report: &mut DocFeatureLossReport,
    extra_txbx_paras: &mut Vec<DocParagraph>,
) -> Result<DocParagraph, ConsorsOfficeError> {
    let mut p_pr = RawParagraphProps::default();
    let mut runs = Vec::new();
    let mut section_break_after = None;
    let mut end_byte = start_byte;

    let mut in_p_pr = false;
    let mut in_p_pr_r_pr = false;
    let mut wrapper_depth = 0usize;
    let mut active_hyperlink: Option<String> = None;

    while let Some(ev) = reader.next_event()? {
        match ev {
            XmlEvent::Start { name, attrs } => {
                let local = local_name(name);
                if in_p_pr {
                    if in_p_pr_r_pr {
                        apply_r_pr_tag(&mut p_pr.r_pr, local, &attrs);
                    } else if local == "rPr" {
                        in_p_pr_r_pr = true;
                    } else if local == "sectPr" {
                        section_break_after = Some(parse_sect_pr(reader, part_path, loss_report)?);
                    } else {
                        apply_p_pr_tag(&mut p_pr, local, &attrs);
                    }
                    continue;
                }

                match local {
                    "pPr" if wrapper_depth == 0 => {
                        in_p_pr = true;
                    }
                    "r" => {
                        let run_start = reader.last_event_span().start;
                        let run = parse_run(
                            reader,
                            run_start,
                            &node_id,
                            part_path,
                            rels,
                            media_dims,
                            active_hyperlink.clone(),
                            loss_report,
                            extra_txbx_paras,
                        )?;
                        if !run.items.is_empty() {
                            runs.push(run);
                        }
                    }
                    "hyperlink" => {
                        let target = attr(&attrs, "r:id")
                            .or_else(|| attr(&attrs, "id"))
                            .and_then(|rid| rels.get(rid.as_ref()).map(|r| r.target.clone()))
                            .or_else(|| {
                                attr(&attrs, "w:anchor")
                                    .or_else(|| attr(&attrs, "anchor"))
                                    .map(|a| format!("#{a}"))
                            });
                        active_hyperlink = target.or_else(|| Some(String::new()));
                        wrapper_depth += 1;
                    }
                    "ins" => {
                        loss_report.tracked_changes_count += 1;
                        loss_report.record(
                            DocUnsupportedFeatureKind::TrackedChanges,
                            part_path,
                            1,
                            "변경 추적(<w:ins>/<w:del>)은 삽입 본문을 유지하되 변경 추적 마크업 레이아웃은 표시하지 않습니다.",
                        );
                        wrapper_depth += 1;
                    }
                    "del" => {
                        loss_report.tracked_changes_count += 1;
                        loss_report.record(
                            DocUnsupportedFeatureKind::TrackedChanges,
                            part_path,
                            1,
                            "변경 추적(<w:ins>/<w:del>)은 삽입 본문을 유지하되 변경 추적 마크업 레이아웃은 표시하지 않습니다.",
                        );
                        reader.skip_subtree()?;
                    }
                    "sdt" | "sdtContent" | "fldSimple" | "smartTag" => {
                        if local == "fldSimple" {
                            loss_report.complex_fields_count += 1;
                            loss_report.record(
                                DocUnsupportedFeatureKind::ComplexFieldCode,
                                part_path,
                                1,
                                "필드 코드(<w:fldSimple>/<w:fldChar>)는 캐시된 표시 텍스트를 유지하며 동적 재계산은 수행하지 않습니다.",
                            );
                        }
                        wrapper_depth += 1;
                    }
                    "oMath" | "oMathPara" => {
                        loss_report.omml_math_count += 1;
                        loss_report.record(
                            DocUnsupportedFeatureKind::OmmlMath,
                            part_path,
                            1,
                            "OMML 수식(<m:oMath>)은 Step 7 범위에서 수식 조판되지 않으며 손실 보고서에 기록됩니다.",
                        );
                        reader.skip_subtree()?;
                    }
                    "Fallback" => {
                        reader.skip_subtree()?;
                    }
                    "AlternateContent" | "Choice" => {
                        wrapper_depth += 1;
                    }
                    _ => {
                        reader.skip_subtree()?;
                    }
                }
            }
            XmlEvent::End(name) => {
                let local = local_name(name);
                if in_p_pr {
                    if in_p_pr_r_pr && local == "rPr" {
                        in_p_pr_r_pr = false;
                    } else if local == "pPr" {
                        in_p_pr = false;
                    }
                    continue;
                }
                if wrapper_depth > 0 {
                    if local == "hyperlink" {
                        active_hyperlink = None;
                    }
                    if matches!(
                        local,
                        "hyperlink"
                            | "ins"
                            | "sdt"
                            | "sdtContent"
                            | "fldSimple"
                            | "smartTag"
                            | "AlternateContent"
                            | "Choice"
                    ) {
                        wrapper_depth -= 1;
                    }
                    continue;
                }
                if local == "p" {
                    end_byte = reader.last_event_span().end.max(start_byte);
                    break;
                }
            }
            XmlEvent::Text(_) => {}
        }
    }

    Ok(DocParagraph {
        node_id,
        byte_range: (start_byte, end_byte),
        p_pr,
        runs,
        section_break_after,
        from_textbox,
    })
}

#[expect(
    clippy::too_many_arguments,
    reason = "run parser decodes inline text, breaks, drawings, footnotes, and VML textboxes in one pass"
)]
fn parse_run(
    reader: &mut XmlReader<'_>,
    start_byte: usize,
    parent_node_id: &str,
    part_path: &str,
    rels: &BTreeMap<String, OpcRelationship>,
    media_dims: &HashMap<String, (u32, u32)>,
    hyperlink_target: Option<String>,
    loss_report: &mut DocFeatureLossReport,
    extra_txbx_paras: &mut Vec<DocParagraph>,
) -> Result<DocRun, ConsorsOfficeError> {
    let mut r_pr = RawRunProps::default();
    let mut items = Vec::new();
    let mut end_byte = start_byte;

    let mut in_r_pr = false;
    let mut in_t = false;
    let mut cur_text = String::new();
    let mut cur_text_start = start_byte;

    while let Some(ev) = reader.next_event()? {
        match ev {
            XmlEvent::Start { name, attrs } => {
                let local = local_name(name);
                if in_r_pr {
                    apply_r_pr_tag(&mut r_pr, local, &attrs);
                    continue;
                }
                match local {
                    "rPr" => in_r_pr = true,
                    "t" => {
                        in_t = true;
                        cur_text.clear();
                        cur_text_start = reader.last_event_span().start;
                    }
                    "tab" => {
                        items.push(DocRunItem::Tab);
                        reader.skip_subtree()?;
                    }
                    "cr" => {
                        items.push(DocRunItem::LineBreak);
                        reader.skip_subtree()?;
                    }
                    "br" => {
                        let br_type = attr(&attrs, "w:type").or_else(|| attr(&attrs, "type"));
                        if br_type.as_deref() == Some("page") {
                            items.push(DocRunItem::PageBreak);
                        } else {
                            items.push(DocRunItem::LineBreak);
                        }
                        reader.skip_subtree()?;
                    }
                    "footnoteReference" => {
                        if let Some(id) = attr_i64(&attrs, "id").and_then(|v| u32::try_from(v).ok())
                        {
                            items.push(DocRunItem::FootnoteRef { id });
                        }
                        reader.skip_subtree()?;
                    }
                    "drawing" => {
                        let d_start = reader.last_event_span().start;
                        if let Some(img) = parse_drawing(
                            reader,
                            d_start,
                            part_path,
                            rels,
                            media_dims,
                            loss_report,
                        )? {
                            items.push(DocRunItem::Image(img));
                        }
                    }
                    "pict" => {
                        loss_report.vml_shapes_count += 1;
                        loss_report.record(
                            DocUnsupportedFeatureKind::VmlLegacyShape,
                            part_path,
                            1,
                            "레거시 VML 도형(<w:pict>)은 텍스트 상자 본문만 보존되며 도형 벡터는 생략됩니다.",
                        );
                        parse_pict_textboxes(
                            reader,
                            parent_node_id,
                            part_path,
                            rels,
                            media_dims,
                            loss_report,
                            extra_txbx_paras,
                        )?;
                    }
                    "fldChar" | "instrText" => {
                        if local == "instrText" {
                            loss_report.complex_fields_count += 1;
                            loss_report.record(
                                DocUnsupportedFeatureKind::ComplexFieldCode,
                                part_path,
                                1,
                                "필드 코드(<w:fldChar>/<w:instrText>)는 캐시된 표시 텍스트를 유지하며 동적 재계산은 수행하지 않습니다.",
                            );
                        }
                        reader.skip_subtree()?;
                    }
                    _ => {
                        reader.skip_subtree()?;
                    }
                }
            }
            XmlEvent::End(name) => {
                let local = local_name(name);
                if in_r_pr {
                    if local == "rPr" {
                        in_r_pr = false;
                    }
                    continue;
                }
                if in_t && local == "t" {
                    in_t = false;
                    let text_end = reader.last_event_span().end.max(cur_text_start);
                    if !cur_text.is_empty() {
                        items.push(DocRunItem::Text {
                            text: std::mem::take(&mut cur_text),
                            byte_range: (cur_text_start, text_end),
                        });
                    }
                    continue;
                }
                if local == "r" {
                    end_byte = reader.last_event_span().end.max(start_byte);
                    break;
                }
            }
            XmlEvent::Text(txt) if in_t => {
                cur_text.push_str(&txt);
            }
            XmlEvent::Text(_) => {}
        }
    }

    Ok(DocRun {
        byte_range: (start_byte, end_byte),
        r_pr,
        items,
        hyperlink_target,
    })
}

fn parse_drawing(
    reader: &mut XmlReader<'_>,
    start_byte: usize,
    part_path: &str,
    rels: &BTreeMap<String, OpcRelationship>,
    media_dims: &HashMap<String, (u32, u32)>,
    loss_report: &mut DocFeatureLossReport,
) -> Result<Option<DocInlineImage>, ConsorsOfficeError> {
    let mut depth = 1usize;
    let mut floating = false;
    let mut width_pt = 120.0_f64;
    let mut height_pt = 80.0_f64;
    let mut rel_id: Option<String> = None;
    let mut end_byte = start_byte;

    while depth > 0 {
        let Some(ev) = reader.next_event()? else {
            break;
        };
        match ev {
            XmlEvent::Start { name, attrs } => {
                depth += 1;
                match local_name(name) {
                    "anchor" => {
                        floating = true;
                        loss_report.floating_frames_count += 1;
                        loss_report.record(
                            DocUnsupportedFeatureKind::FloatingWrapFrame,
                            part_path,
                            1,
                            "부동 배치 개체(<wp:anchor>)는 인라인 흐름 근사로 배치되며 주변 텍스트 감싸기는 생략됩니다.",
                        );
                    }
                    "extent" => {
                        if let Some(cx) = attr_i64(&attrs, "cx")
                            .or_else(|| attr(&attrs, "cx").and_then(|v| v.parse::<i64>().ok()))
                        {
                            if cx > 0 {
                                width_pt = (cx as f64 / EMU_PER_PT).clamp(4.0, 2_000.0);
                            }
                        }
                        if let Some(cy) = attr_i64(&attrs, "cy")
                            .or_else(|| attr(&attrs, "cy").and_then(|v| v.parse::<i64>().ok()))
                        {
                            if cy > 0 {
                                height_pt = (cy as f64 / EMU_PER_PT).clamp(4.0, 2_000.0);
                            }
                        }
                    }
                    "blip" => {
                        if let Some(embed) =
                            attr(&attrs, "r:embed").or_else(|| attr(&attrs, "embed"))
                        {
                            rel_id = Some(embed.into_owned());
                        }
                    }
                    "chart" => {
                        loss_report.charts_count += 1;
                        loss_report.record(
                            DocUnsupportedFeatureKind::EmbeddedChart,
                            part_path,
                            1,
                            "임베드 차트(<c:chart>)는 Step 7 DOCX OSS 렌더러에서 렌더링되지 않으며 손실 보고서에 기록됩니다.",
                        );
                    }
                    _ => {}
                }
            }
            XmlEvent::End(_) => {
                depth -= 1;
                if depth == 0 {
                    end_byte = reader.last_event_span().end.max(start_byte);
                }
            }
            XmlEvent::Text(_) => {}
        }
    }

    let Some(rid) = rel_id else {
        return Ok(None);
    };
    let resource_id = rels
        .get(&rid)
        .and_then(|r| r.resolved_path.clone())
        .unwrap_or_else(|| format!("rel:{rid}"));
    let (natural_width_px, natural_height_px) =
        media_dims.get(&resource_id).copied().unwrap_or_else(|| {
            (
                ((width_pt * 96.0 / 72.0).round() as u32).max(1),
                ((height_pt * 96.0 / 72.0).round() as u32).max(1),
            )
        });

    Ok(Some(DocInlineImage {
        rel_id: rid,
        resource_id,
        width_pt,
        height_pt,
        natural_width_px,
        natural_height_px,
        byte_range: (start_byte, end_byte),
        floating,
    }))
}

fn parse_pict_textboxes(
    reader: &mut XmlReader<'_>,
    parent_node_id: &str,
    part_path: &str,
    rels: &BTreeMap<String, OpcRelationship>,
    media_dims: &HashMap<String, (u32, u32)>,
    loss_report: &mut DocFeatureLossReport,
    extra_txbx_paras: &mut Vec<DocParagraph>,
) -> Result<(), ConsorsOfficeError> {
    let mut depth = 1usize;
    let mut in_txbx = false;
    let mut txbx_depth = 0usize;
    let mut nested = Vec::new();

    while depth > 0 {
        let Some(ev) = reader.next_event()? else {
            break;
        };
        match ev {
            XmlEvent::Start { name, .. } => {
                let local = local_name(name);
                if in_txbx && local == "p" {
                    let p_start = reader.last_event_span().start;
                    let idx = extra_txbx_paras.len();
                    let p = parse_paragraph(
                        reader,
                        p_start,
                        format!("{parent_node_id}-txbx-{idx}"),
                        part_path,
                        rels,
                        media_dims,
                        true,
                        loss_report,
                        &mut nested,
                    )?;
                    extra_txbx_paras.push(p);
                    continue;
                }
                depth += 1;
                if local == "txbxContent" {
                    in_txbx = true;
                    txbx_depth = depth;
                }
            }
            XmlEvent::End(_) => {
                if in_txbx && depth == txbx_depth {
                    in_txbx = false;
                }
                depth -= 1;
            }
            XmlEvent::Text(_) => {}
        }
    }
    extra_txbx_paras.extend(nested);
    Ok(())
}

#[expect(
    clippy::too_many_arguments,
    reason = "recursive table parser propagates bounds, rels, and shared block counters"
)]
fn parse_table(
    reader: &mut XmlReader<'_>,
    start_byte: usize,
    node_id: String,
    part_path: &str,
    rels: &BTreeMap<String, OpcRelationship>,
    media_dims: &HashMap<String, (u32, u32)>,
    limits: &DocxOssLimits,
    table_depth: usize,
    block_counter: &mut usize,
    loss_report: &mut DocFeatureLossReport,
) -> Result<DocTable, ConsorsOfficeError> {
    let mut col_widths_pt = Vec::new();
    let mut table_width_pt = None;
    let mut border_color = ColorRgba::rgb(180, 180, 180);
    let mut border_width_pt = 0.5_f64;
    let mut rows = Vec::new();
    let mut end_byte = start_byte;
    let mut max_row_cols = 0usize;

    while let Some(ev) = reader.next_event()? {
        match ev {
            XmlEvent::Start { name, .. } => match local_name(name) {
                "tblPr" => {
                    parse_tbl_pr(
                        reader,
                        &mut table_width_pt,
                        &mut border_color,
                        &mut border_width_pt,
                    )?;
                }
                "tblGrid" => {
                    parse_tbl_grid(reader, &mut col_widths_pt, limits.max_table_cols)?;
                }
                "tr" => {
                    if rows.len() >= limits.max_table_rows {
                        return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                            "표 행 수가 보안 상한({})을 초과했습니다.",
                            limits.max_table_rows
                        )));
                    }
                    let row_idx = rows.len();
                    let row = parse_table_row(
                        reader,
                        &format!("{node_id}-r-{row_idx}"),
                        part_path,
                        rels,
                        media_dims,
                        limits,
                        table_depth,
                        block_counter,
                        loss_report,
                    )?;
                    let row_cols: usize = row
                        .cells
                        .iter()
                        .try_fold(0usize, |acc, c| acc.checked_add(c.grid_span.max(1)))
                        .unwrap_or(usize::MAX);
                    if row_cols > limits.max_table_cols {
                        return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                            "표 열 수({row_cols})가 보안 상한({})을 초과했습니다.",
                            limits.max_table_cols
                        )));
                    }
                    max_row_cols = max_row_cols.max(row_cols);
                    rows.push(row);
                    let grid_cols = col_widths_pt.len().max(max_row_cols);
                    if rows.len().saturating_mul(grid_cols) > limits.max_table_cells {
                        return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                            "표 그리드 셀 수({}x{})가 보안 상한({})을 초과했습니다.",
                            rows.len(),
                            grid_cols,
                            limits.max_table_cells
                        )));
                    }
                }
                _ => {
                    reader.skip_subtree()?;
                }
            },
            XmlEvent::End(name) if local_name(name) == "tbl" => {
                end_byte = reader.last_event_span().end.max(start_byte);
                break;
            }
            XmlEvent::End(_) | XmlEvent::Text(_) => {}
        }
    }

    Ok(DocTable {
        node_id,
        byte_range: (start_byte, end_byte),
        col_widths_pt,
        table_width_pt,
        border_color,
        border_width_pt,
        rows,
    })
}

fn parse_tbl_pr(
    reader: &mut XmlReader<'_>,
    table_width_pt: &mut Option<f64>,
    border_color: &mut ColorRgba,
    border_width_pt: &mut f64,
) -> Result<(), ConsorsOfficeError> {
    let mut depth = 1usize;
    while depth > 0 {
        let Some(ev) = reader.next_event()? else {
            break;
        };
        match ev {
            XmlEvent::Start { name, attrs } => {
                depth += 1;
                match local_name(name) {
                    "tblW" => {
                        let ty = attr(&attrs, "w:type").or_else(|| attr(&attrs, "type"));
                        if ty.as_deref() == Some("dxa") {
                            if let Some(w) = attr_i64(&attrs, "w") {
                                if w > 0 {
                                    *table_width_pt = Some(twips_to_pt(w as f64));
                                }
                            }
                        }
                    }
                    "top" | "bottom" | "left" | "right" | "insideH" | "insideV" => {
                        if let Some(c) = attr(&attrs, "w:color").or_else(|| attr(&attrs, "color")) {
                            if let Some(rgba) = parse_ooxml_color(&c) {
                                *border_color = rgba;
                            }
                        }
                        if let Some(sz) = attr_i64(&attrs, "sz") {
                            if sz > 0 {
                                // OOXML border size is in 1/8 pt.
                                *border_width_pt = (sz as f64 / 8.0).clamp(0.25, 6.0);
                            }
                        }
                    }
                    _ => {}
                }
            }
            XmlEvent::End(_) => depth -= 1,
            XmlEvent::Text(_) => {}
        }
    }
    Ok(())
}

fn parse_tbl_grid(
    reader: &mut XmlReader<'_>,
    col_widths_pt: &mut Vec<f64>,
    max_table_cols: usize,
) -> Result<(), ConsorsOfficeError> {
    let mut depth = 1usize;
    while depth > 0 {
        let Some(ev) = reader.next_event()? else {
            break;
        };
        match ev {
            XmlEvent::Start { name, attrs } => {
                depth += 1;
                if local_name(name) == "gridCol" {
                    if col_widths_pt.len() >= max_table_cols {
                        return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                            "표 그리드 열 수(<w:gridCol>)가 보안 상한({max_table_cols})을 초과했습니다."
                        )));
                    }
                    if let Some(w) = attr_i64(&attrs, "w") {
                        if w > 0 {
                            col_widths_pt.push(twips_to_pt(w as f64).clamp(8.0, 2_000.0));
                        }
                    }
                }
            }
            XmlEvent::End(_) => depth -= 1,
            XmlEvent::Text(_) => {}
        }
    }
    Ok(())
}

#[expect(
    clippy::too_many_arguments,
    reason = "table row parser propagates recursive table depth and shared counters"
)]
fn parse_table_row(
    reader: &mut XmlReader<'_>,
    row_id: &str,
    part_path: &str,
    rels: &BTreeMap<String, OpcRelationship>,
    media_dims: &HashMap<String, (u32, u32)>,
    limits: &DocxOssLimits,
    table_depth: usize,
    block_counter: &mut usize,
    loss_report: &mut DocFeatureLossReport,
) -> Result<DocTableRow, ConsorsOfficeError> {
    let mut cells = Vec::new();
    let mut min_height_pt = None;
    let mut is_header = false;

    while let Some(ev) = reader.next_event()? {
        match ev {
            XmlEvent::Start { name, .. } => match local_name(name) {
                "trPr" => {
                    let mut d = 1usize;
                    while d > 0 {
                        let Some(inner) = reader.next_event()? else {
                            break;
                        };
                        match inner {
                            XmlEvent::Start { name: n, attrs: a } => {
                                d += 1;
                                match local_name(n) {
                                    "trHeight" => {
                                        if let Some(h) = attr_i64(&a, "val") {
                                            if h > 0 {
                                                min_height_pt = Some(twips_to_pt(h as f64));
                                            }
                                        }
                                    }
                                    "tblHeader" => is_header = true,
                                    _ => {}
                                }
                            }
                            XmlEvent::End(_) => d -= 1,
                            XmlEvent::Text(_) => {}
                        }
                    }
                }
                "tc" => {
                    let cell_idx = cells.len();
                    let cell_start = reader.last_event_span().start;
                    let cell = parse_table_cell(
                        reader,
                        cell_start,
                        &format!("{row_id}-c-{cell_idx}"),
                        part_path,
                        rels,
                        media_dims,
                        limits,
                        table_depth,
                        block_counter,
                        loss_report,
                    )?;
                    cells.push(cell);
                }
                _ => {
                    reader.skip_subtree()?;
                }
            },
            XmlEvent::End(name) if local_name(name) == "tr" => break,
            XmlEvent::End(_) | XmlEvent::Text(_) => {}
        }
    }

    Ok(DocTableRow {
        cells,
        min_height_pt,
        is_header,
    })
}

#[expect(
    clippy::too_many_arguments,
    reason = "table cell parser handles cell properties and recursive nested blocks"
)]
fn parse_table_cell(
    reader: &mut XmlReader<'_>,
    start_byte: usize,
    cell_id: &str,
    part_path: &str,
    rels: &BTreeMap<String, OpcRelationship>,
    media_dims: &HashMap<String, (u32, u32)>,
    limits: &DocxOssLimits,
    table_depth: usize,
    block_counter: &mut usize,
    loss_report: &mut DocFeatureLossReport,
) -> Result<DocTableCell, ConsorsOfficeError> {
    let mut grid_span = 1usize;
    let mut v_merge = VMergeKind::None;
    let mut width_pt = None;
    let mut shading = None;
    let mut blocks = Vec::new();
    let mut end_byte = start_byte;

    while let Some(ev) = reader.next_event()? {
        match ev {
            XmlEvent::Start { name, .. } => match local_name(name) {
                "tcPr" => {
                    let mut d = 1usize;
                    while d > 0 {
                        let Some(inner) = reader.next_event()? else {
                            break;
                        };
                        match inner {
                            XmlEvent::Start { name: n, attrs: a } => {
                                d += 1;
                                match local_name(n) {
                                    "gridSpan" => {
                                        if let Some(span) = attr_i64(&a, "val") {
                                            if span >= 1 {
                                                grid_span = (span as usize).min(128);
                                            }
                                        }
                                    }
                                    "vMerge" => {
                                        let val = attr(&a, "w:val").or_else(|| attr(&a, "val"));
                                        v_merge = if val.as_deref() == Some("restart") {
                                            VMergeKind::Restart
                                        } else {
                                            VMergeKind::Continue
                                        };
                                    }
                                    "tcW" => {
                                        let ty = attr(&a, "w:type").or_else(|| attr(&a, "type"));
                                        if ty.as_deref() == Some("dxa") {
                                            if let Some(w) = attr_i64(&a, "w") {
                                                if w > 0 {
                                                    width_pt = Some(twips_to_pt(w as f64));
                                                }
                                            }
                                        }
                                    }
                                    "shd" => {
                                        if let Some(fill) =
                                            attr(&a, "w:fill").or_else(|| attr(&a, "fill"))
                                        {
                                            if let Some(rgba) = parse_ooxml_color(&fill) {
                                                shading = Some(rgba);
                                            }
                                        }
                                    }
                                    _ => {}
                                }
                            }
                            XmlEvent::End(_) => d -= 1,
                            XmlEvent::Text(_) => {}
                        }
                    }
                }
                "p" => {
                    *block_counter += 1;
                    if *block_counter > limits.max_blocks {
                        return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                            "문서 블록 수가 보안 상한({})을 초과했습니다.",
                            limits.max_blocks
                        )));
                    }
                    let p_start = reader.last_event_span().start;
                    let p_id = format!("{cell_id}-p-{}", blocks.len());
                    let mut extra_txbx = Vec::new();
                    let p = parse_paragraph(
                        reader,
                        p_start,
                        p_id,
                        part_path,
                        rels,
                        media_dims,
                        false,
                        loss_report,
                        &mut extra_txbx,
                    )?;
                    blocks.push(DocBlock::Paragraph(Box::new(p)));
                    for tp in extra_txbx {
                        blocks.push(DocBlock::Paragraph(Box::new(tp)));
                    }
                }
                "tbl" => {
                    let next_depth = table_depth + 1;
                    if next_depth > limits.max_table_depth {
                        return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                            "중첩 표 깊이({next_depth})가 보안 상한({})을 초과했습니다.",
                            limits.max_table_depth
                        )));
                    }
                    *block_counter += 1;
                    if *block_counter > limits.max_blocks {
                        return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                            "문서 블록 수가 보안 상한({})을 초과했습니다.",
                            limits.max_blocks
                        )));
                    }
                    let t_start = reader.last_event_span().start;
                    let t_id = format!("{cell_id}-tbl-{}", blocks.len());
                    let nested_tbl = parse_table(
                        reader,
                        t_start,
                        t_id,
                        part_path,
                        rels,
                        media_dims,
                        limits,
                        next_depth,
                        block_counter,
                        loss_report,
                    )?;
                    blocks.push(DocBlock::Table(nested_tbl));
                }
                _ => {
                    reader.skip_subtree()?;
                }
            },
            XmlEvent::End(name) if local_name(name) == "tc" => {
                end_byte = reader.last_event_span().end.max(start_byte);
                break;
            }
            XmlEvent::End(_) | XmlEvent::Text(_) => {}
        }
    }

    Ok(DocTableCell {
        grid_span,
        v_merge,
        width_pt,
        shading,
        blocks,
        byte_range: (start_byte, end_byte),
    })
}

fn parse_sect_pr(
    reader: &mut XmlReader<'_>,
    part_path: &str,
    loss_report: &mut DocFeatureLossReport,
) -> Result<SectionProps, ConsorsOfficeError> {
    let mut sec = SectionProps::default();
    let mut depth = 1usize;

    while depth > 0 {
        let Some(ev) = reader.next_event()? else {
            break;
        };
        match ev {
            XmlEvent::Start { name, attrs } => {
                depth += 1;
                match local_name(name) {
                    "pgSz" => {
                        if let Some(w) = attr_i64(&attrs, "w") {
                            if w > 0 {
                                sec.page_width_pt = twips_to_pt(w as f64).clamp(72.0, 14_400.0);
                            }
                        }
                        if let Some(h) = attr_i64(&attrs, "h") {
                            if h > 0 {
                                sec.page_height_pt = twips_to_pt(h as f64).clamp(72.0, 14_400.0);
                            }
                        }
                    }
                    "pgMar" => {
                        if let Some(v) = attr_i64(&attrs, "top") {
                            sec.margin_top_pt = twips_to_pt(v.abs() as f64).clamp(12.0, 360.0);
                        }
                        if let Some(v) = attr_i64(&attrs, "bottom") {
                            sec.margin_bottom_pt = twips_to_pt(v.abs() as f64).clamp(12.0, 360.0);
                        }
                        if let Some(v) = attr_i64(&attrs, "left") {
                            sec.margin_left_pt = twips_to_pt(v.abs() as f64).clamp(12.0, 360.0);
                        }
                        if let Some(v) = attr_i64(&attrs, "right") {
                            sec.margin_right_pt = twips_to_pt(v.abs() as f64).clamp(12.0, 360.0);
                        }
                        if let Some(v) = attr_i64(&attrs, "header") {
                            sec.header_dist_pt = twips_to_pt(v.abs() as f64).clamp(8.0, 200.0);
                        }
                        if let Some(v) = attr_i64(&attrs, "footer") {
                            sec.footer_dist_pt = twips_to_pt(v.abs() as f64).clamp(8.0, 200.0);
                        }
                    }
                    "cols" => {
                        if let Some(num) = attr_i64(&attrs, "num") {
                            if num > 1 {
                                sec.columns_count = num.min(32) as u16;
                                loss_report.multi_column_sections += 1;
                                loss_report.record(
                                    DocUnsupportedFeatureKind::MultiColumnLayout,
                                    part_path,
                                    1,
                                    "다단 구역(<w:cols num>1>)은 Step 7 범위에서 단일 단 흐름으로 배치됩니다.",
                                );
                            }
                        }
                    }
                    "headerReference" => {
                        if let Some(rid) = attr(&attrs, "r:id").or_else(|| attr(&attrs, "id")) {
                            let slot = parse_hf_slot(&attrs);
                            sec.header_refs.push(HeaderFooterRef {
                                slot,
                                rel_id: rid.into_owned(),
                            });
                        }
                    }
                    "footerReference" => {
                        if let Some(rid) = attr(&attrs, "r:id").or_else(|| attr(&attrs, "id")) {
                            let slot = parse_hf_slot(&attrs);
                            sec.footer_refs.push(HeaderFooterRef {
                                slot,
                                rel_id: rid.into_owned(),
                            });
                        }
                    }
                    _ => {}
                }
            }
            XmlEvent::End(_) => depth -= 1,
            XmlEvent::Text(_) => {}
        }
    }

    Ok(sec)
}

fn parse_hf_slot(attrs: &crate::xml_stream::Attrs<'_>) -> HeaderFooterSlotKind {
    match attr(attrs, "w:type")
        .or_else(|| attr(attrs, "type"))
        .as_deref()
    {
        Some("first") => HeaderFooterSlotKind::First,
        Some("even") => HeaderFooterSlotKind::Even,
        _ => HeaderFooterSlotKind::Default,
    }
}

/// Strips at most 4 trailing CR/LF bytes appended after a valid PKZIP EOCD record (a common
/// mail/HTTP transfer artifact on real-world `.docx` files) while preserving Fail-Closed
/// rejection of arbitrary trailing polyglot payloads.
pub(crate) fn strip_safe_eocd_trailing_newline(bytes: &[u8]) -> &[u8] {
    const EOCD_SIG: [u8; 4] = [0x50, 0x4B, 0x05, 0x06];
    const EOCD_MIN_LEN: usize = 22;

    let mut end = bytes.len();
    let mut trimmed = 0usize;
    while trimmed < 4 && end > EOCD_MIN_LEN && matches!(bytes[end - 1], b'\n' | b'\r') {
        end -= 1;
        trimmed += 1;
        let candidate = &bytes[..end];
        if candidate.len() >= EOCD_MIN_LEN {
            let search_from = candidate.len().saturating_sub(EOCD_MIN_LEN + 65_535);
            let mut cursor = candidate.len() - (EOCD_MIN_LEN - 1);
            while cursor > search_from {
                let Some(rel) = candidate[search_from..cursor]
                    .iter()
                    .rposition(|&b| b == 0x50)
                else {
                    break;
                };
                let pos = search_from + rel;
                if candidate[pos..pos + 4] == EOCD_SIG {
                    let comment_len = usize::from(u16::from_le_bytes([
                        candidate[pos + 20],
                        candidate[pos + 21],
                    ]));
                    if pos + EOCD_MIN_LEN + comment_len == candidate.len() {
                        return candidate;
                    }
                }
                cursor = pos;
            }
        }
    }
    bytes
}

/// Lightweight header-only raster image dimension sniffer (PNG / JPEG / GIF).
fn probe_image_dimensions(bytes: &[u8]) -> Option<(u32, u32)> {
    // PNG: 8-byte signature + IHDR length(4) + "IHDR"(4) + width(4) + height(4)
    if bytes.len() >= 24 && bytes[..8] == [0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A] {
        let w = u32::from_be_bytes([bytes[16], bytes[17], bytes[18], bytes[19]]);
        let h = u32::from_be_bytes([bytes[20], bytes[21], bytes[22], bytes[23]]);
        if w > 0 && h > 0 {
            return Some((w, h));
        }
    }
    // GIF87a / GIF89a
    if bytes.len() >= 10 && (&bytes[..6] == b"GIF87a" || &bytes[..6] == b"GIF89a") {
        let w = u32::from(u16::from_le_bytes([bytes[6], bytes[7]]));
        let h = u32::from(u16::from_le_bytes([bytes[8], bytes[9]]));
        if w > 0 && h > 0 {
            return Some((w, h));
        }
    }
    // JPEG SOF0..SOF2
    if bytes.len() >= 4 && bytes[0] == 0xFF && bytes[1] == 0xD8 {
        let mut i = 2usize;
        while i + 9 < bytes.len() {
            if bytes[i] != 0xFF {
                break;
            }
            while i < bytes.len() && bytes[i] == 0xFF {
                i += 1;
            }
            if i >= bytes.len() {
                break;
            }
            let marker = bytes[i];
            i += 1;
            if matches!(marker, 0xD8 | 0xD9 | 0x01) || (0xD0..=0xD7).contains(&marker) {
                continue;
            }
            if i + 2 > bytes.len() {
                break;
            }
            let seg_len = usize::from(u16::from_be_bytes([bytes[i], bytes[i + 1]]));
            if seg_len < 2 || i + seg_len > bytes.len() {
                break;
            }
            if matches!(marker, 0xC0..=0xC3) && seg_len >= 7 {
                let h = u32::from(u16::from_be_bytes([bytes[i + 3], bytes[i + 4]]));
                let w = u32::from(u16::from_be_bytes([bytes[i + 5], bytes[i + 6]]));
                if w > 0 && h > 0 {
                    return Some((w, h));
                }
            }
            i += seg_len;
        }
    }
    None
}
