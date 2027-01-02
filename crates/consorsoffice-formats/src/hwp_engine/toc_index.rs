//! Pure-Rust HWP/HWPX Table of Contents (차례) and Index (찾아보기/색인) backend (`PD-396`).
//!
//! Reuse decision (구현 원칙 3단계):
//! 1. No permissive Rust crate provides Korean 가나다/사전순 index collation combined with
//!    `rhwp`-backed HWP outline/style heading extraction and PD-262 Fail-Closed budgets.
//! 2. Reuses `rhwp_compat::model::{Document, Paragraph, InlineControl, FieldControl, FieldKind,
//!    HeadingKind}`, `rhwp_compat::layout::layout_document`, and `ConsorsOfficeError`.
//! 3. Clean-room pure-Rust TOC & Index generator (0 ported third-party lines, 0 new crates).

use std::cmp::Ordering;
use std::collections::{BTreeMap, BTreeSet, HashMap};

use serde::{Deserialize, Serialize};

use super::parse_hwp_bytes;
use super::rhwp_compat::layout::layout_document;
use super::rhwp_compat::model::{
    Document, FieldControl, FieldKind, HeadingKind, InlineControl, Paragraph,
};
use crate::ConsorsOfficeError;

/// PD-262 hard ceiling on TOC entries generated from a single document.
pub const MAX_TOC_ENTRIES: usize = 2_048;
/// PD-262 hard ceiling on HWP outline/heading depth (levels `1..=7`).
pub const MAX_TOC_DEPTH: u8 = 7;
/// PD-262 hard ceiling on UTF-8 byte length of a single TOC entry title.
pub const MAX_TOC_ENTRY_TEXT_BYTES: usize = 1_024;
/// PD-262 hard ceiling on cumulative UTF-8 text bytes across all TOC entries (512 KiB).
pub const MAX_TOC_TOTAL_TEXT_BYTES: usize = 512 * 1024;

/// PD-262 hard ceiling on distinct index entries (`(term, sub_term)`).
pub const MAX_INDEX_ENTRIES: usize = 4_096;
/// PD-262 hard ceiling on distinct page references attached to a single index entry.
pub const MAX_INDEX_PAGE_REFS_PER_TERM: usize = 256;
/// PD-262 hard ceiling on UTF-8 byte length of a single index term or sub-term.
pub const MAX_INDEX_TERM_BYTES: usize = 512;
/// PD-262 hard ceiling on cumulative UTF-8 text bytes across all index entries (512 KiB).
pub const MAX_INDEX_TOTAL_TEXT_BYTES: usize = 512 * 1024;

/// PD-262 hard ceiling on nested container recursion (tables, text boxes, shapes, footnotes).
pub const MAX_TOC_INDEX_NESTING_DEPTH: usize = 16;
/// PD-262 hard ceiling on total paragraphs scanned per TOC/Index generation pass.
pub const MAX_TOC_INDEX_SCAN_PARAGRAPHS: usize = 100_000;

/// Configuration options for [`generate_hwp_toc`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct HwpTocOptions {
    /// Inclusive maximum heading depth to collect (`1..=MAX_TOC_DEPTH`).
    pub max_depth: u8,
    /// When `true`, paragraphs with outline/heading styles (`개요 1`..`개요 7`, `제목 1`..`제목 7`,
    /// `Heading 1`..`Heading 7`, `Outline 1`..`Outline 7`) are also collected alongside
    /// `HeadingKind::Outline` paragraph shapes.
    pub include_heading_styles: bool,
    /// Maximum TOC entries accepted before failing closed (`1..=MAX_TOC_ENTRIES`).
    pub max_entries: usize,
    /// Maximum single-entry title byte length (`1..=MAX_TOC_ENTRY_TEXT_BYTES`).
    pub max_entry_text_bytes: usize,
    /// Maximum cumulative title bytes across all entries (`1..=MAX_TOC_TOTAL_TEXT_BYTES`).
    pub max_total_text_bytes: usize,
}

impl Default for HwpTocOptions {
    fn default() -> Self {
        Self {
            max_depth: 3,
            include_heading_styles: true,
            max_entries: MAX_TOC_ENTRIES,
            max_entry_text_bytes: MAX_TOC_ENTRY_TEXT_BYTES,
            max_total_text_bytes: MAX_TOC_TOTAL_TEXT_BYTES,
        }
    }
}

impl HwpTocOptions {
    /// Validates every option against PD-262 Fail-Closed hard ceilings.
    pub fn validate(&self) -> Result<(), ConsorsOfficeError> {
        if self.max_depth == 0 || self.max_depth > MAX_TOC_DEPTH {
            return Err(ConsorsOfficeError::InvalidArgument(format!(
                "차례 최대 깊이({})는 1..={MAX_TOC_DEPTH} 범위여야 합니다.",
                self.max_depth
            )));
        }
        if self.max_entries == 0 || self.max_entries > MAX_TOC_ENTRIES {
            return Err(ConsorsOfficeError::InvalidArgument(format!(
                "차례 최대 항목 수({})는 1..={MAX_TOC_ENTRIES} 범위여야 합니다.",
                self.max_entries
            )));
        }
        if self.max_entry_text_bytes == 0 || self.max_entry_text_bytes > MAX_TOC_ENTRY_TEXT_BYTES {
            return Err(ConsorsOfficeError::InvalidArgument(format!(
                "차례 항목 텍스트 상한({})은 1..={MAX_TOC_ENTRY_TEXT_BYTES} 바이트 범위여야 합니다.",
                self.max_entry_text_bytes
            )));
        }
        if self.max_total_text_bytes == 0 || self.max_total_text_bytes > MAX_TOC_TOTAL_TEXT_BYTES {
            return Err(ConsorsOfficeError::InvalidArgument(format!(
                "차례 총 텍스트 상한({})은 1..={MAX_TOC_TOTAL_TEXT_BYTES} 바이트 범위여야 합니다.",
                self.max_total_text_bytes
            )));
        }
        Ok(())
    }
}

/// One Table of Contents (차례) entry extracted from an HWP/HWPX document.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct HwpTocEntry {
    /// 1-based outline/heading level (`1..=7`).
    pub level: u8,
    /// Deterministic hierarchical outline number (e.g. `"1."`, `"1.1."`, `"1.1.1."`).
    pub number: String,
    /// Normalized single-line heading title.
    pub title: String,
    /// 1-based page number from layout/page-break mapping.
    pub page_number: u32,
    /// 0-based section index in [`Document::sections`].
    pub section_index: usize,
    /// 0-based paragraph index within the section.
    pub paragraph_index: usize,
}

/// Complete Table of Contents (차례) result for an HWP/HWPX document.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct HwpTocResult {
    pub entries: Vec<HwpTocEntry>,
    pub total_pages: u32,
    pub total_text_bytes: usize,
}

impl HwpTocResult {
    /// Formats the TOC entries as plain text with indentation, optional dot leader, and page numbers.
    pub fn render_plain_text(&self, dot_leader: bool) -> String {
        let mut lines = Vec::with_capacity(self.entries.len());
        for entry in &self.entries {
            let indent = "  ".repeat(usize::from(entry.level.saturating_sub(1)));
            let separator = if dot_leader { " ...... " } else { "\t" };
            lines.push(format!(
                "{indent}{} {}{separator}{}",
                entry.number, entry.title, entry.page_number
            ));
        }
        lines.join("\n")
    }
}

/// Configuration options for [`generate_hwp_index`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct HwpIndexOptions {
    /// Maximum distinct `(term, sub_term)` index entries (`1..=MAX_INDEX_ENTRIES`).
    pub max_entries: usize,
    /// Maximum single term or sub-term byte length (`1..=MAX_INDEX_TERM_BYTES`).
    pub max_term_bytes: usize,
    /// Maximum cumulative term bytes across all entries (`1..=MAX_INDEX_TOTAL_TEXT_BYTES`).
    pub max_total_text_bytes: usize,
    /// Maximum distinct page references per entry (`1..=MAX_INDEX_PAGE_REFS_PER_TERM`).
    pub max_page_refs_per_term: usize,
    /// Maximum nested container depth scanned for index markers (`1..=MAX_TOC_INDEX_NESTING_DEPTH`).
    pub max_nesting_depth: usize,
}

impl Default for HwpIndexOptions {
    fn default() -> Self {
        Self {
            max_entries: MAX_INDEX_ENTRIES,
            max_term_bytes: MAX_INDEX_TERM_BYTES,
            max_total_text_bytes: MAX_INDEX_TOTAL_TEXT_BYTES,
            max_page_refs_per_term: MAX_INDEX_PAGE_REFS_PER_TERM,
            max_nesting_depth: MAX_TOC_INDEX_NESTING_DEPTH,
        }
    }
}

impl HwpIndexOptions {
    /// Validates every option against PD-262 Fail-Closed hard ceilings.
    pub fn validate(&self) -> Result<(), ConsorsOfficeError> {
        if self.max_entries == 0 || self.max_entries > MAX_INDEX_ENTRIES {
            return Err(ConsorsOfficeError::InvalidArgument(format!(
                "색인 최대 항목 수({})는 1..={MAX_INDEX_ENTRIES} 범위여야 합니다.",
                self.max_entries
            )));
        }
        if self.max_term_bytes == 0 || self.max_term_bytes > MAX_INDEX_TERM_BYTES {
            return Err(ConsorsOfficeError::InvalidArgument(format!(
                "색인 항목 바이트 상한({})은 1..={MAX_INDEX_TERM_BYTES} 범위여야 합니다.",
                self.max_term_bytes
            )));
        }
        if self.max_total_text_bytes == 0 || self.max_total_text_bytes > MAX_INDEX_TOTAL_TEXT_BYTES
        {
            return Err(ConsorsOfficeError::InvalidArgument(format!(
                "색인 총 텍스트 상한({})은 1..={MAX_INDEX_TOTAL_TEXT_BYTES} 바이트 범위여야 합니다.",
                self.max_total_text_bytes
            )));
        }
        if self.max_page_refs_per_term == 0
            || self.max_page_refs_per_term > MAX_INDEX_PAGE_REFS_PER_TERM
        {
            return Err(ConsorsOfficeError::InvalidArgument(format!(
                "색인 항목당 최대 쪽 번호 수({})는 1..={MAX_INDEX_PAGE_REFS_PER_TERM} 범위여야 합니다.",
                self.max_page_refs_per_term
            )));
        }
        if self.max_nesting_depth == 0 || self.max_nesting_depth > MAX_TOC_INDEX_NESTING_DEPTH {
            return Err(ConsorsOfficeError::InvalidArgument(format!(
                "색인 중첩 탐색 깊이({})는 1..={MAX_TOC_INDEX_NESTING_DEPTH} 범위여야 합니다.",
                self.max_nesting_depth
            )));
        }
        Ok(())
    }
}

/// One sorted Index (찾아보기/색인) entry with deduplicated ascending 1-based page numbers.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct HwpIndexEntry {
    /// Korean initial consonant (`ㄱ`..`ㅎ`), uppercase Latin (`A`..`Z`), `"0-9"`, or `"#"`.
    pub group: String,
    /// Primary index term.
    pub term: String,
    /// Optional sub-entry term.
    pub sub_term: Option<String>,
    /// Deduplicated, ascending-sorted 1-based page numbers where this marker appears.
    pub pages: Vec<u32>,
}

/// One collated group of index entries under a shared heading (`ㄱ`, `ㄴ`, ..., `A`, ...).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct HwpIndexGroup {
    pub heading: String,
    pub entries: Vec<HwpIndexEntry>,
}

/// Complete Index (찾아보기/색인) result for an HWP/HWPX document.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct HwpIndexResult {
    pub entries: Vec<HwpIndexEntry>,
    pub groups: Vec<HwpIndexGroup>,
    pub total_pages: u32,
    pub total_markers: usize,
    pub total_text_bytes: usize,
}

impl HwpIndexResult {
    /// Formats the collated index as plain text grouped by initial consonant / alphabet heading.
    pub fn render_plain_text(&self) -> String {
        let mut lines = Vec::new();
        for (idx, group) in self.groups.iter().enumerate() {
            if idx > 0 {
                lines.push(String::new());
            }
            lines.push(format!("[{}]", group.heading));
            for entry in &group.entries {
                let pages = entry
                    .pages
                    .iter()
                    .map(u32::to_string)
                    .collect::<Vec<_>>()
                    .join(", ");
                match &entry.sub_term {
                    Some(sub) => lines.push(format!("  {}, {sub} — {pages}", entry.term)),
                    None => lines.push(format!("  {} — {pages}", entry.term)),
                }
            }
        }
        lines.join("\n")
    }
}

/// Generates a Table of Contents (차례) from untrusted HWP 5.0 / HWPX bytes under PD-262 limits.
pub fn generate_hwp_toc_from_bytes(
    bytes: &[u8],
    options: &HwpTocOptions,
) -> Result<HwpTocResult, ConsorsOfficeError> {
    options.validate()?;
    let doc = parse_hwp_bytes(bytes)?;
    generate_hwp_toc(&doc, options)
}

/// Generates an Index (찾아보기/색인) from untrusted HWP 5.0 / HWPX bytes under PD-262 limits.
pub fn generate_hwp_index_from_bytes(
    bytes: &[u8],
    options: &HwpIndexOptions,
) -> Result<HwpIndexResult, ConsorsOfficeError> {
    options.validate()?;
    let doc = parse_hwp_bytes(bytes)?;
    generate_hwp_index(&doc, options)
}

/// Generates a Table of Contents (차례) from outline/heading paragraphs in `doc`.
///
/// Enforces PD-262 Fail-Closed budgets on paragraph scan count, heading depth, entry count,
/// per-entry text bytes, and cumulative text bytes.
pub fn generate_hwp_toc(
    doc: &Document,
    options: &HwpTocOptions,
) -> Result<HwpTocResult, ConsorsOfficeError> {
    options.validate()?;
    validate_document_scan_bounds(doc, MAX_TOC_INDEX_NESTING_DEPTH)?;

    if doc.sections.is_empty() {
        return Ok(HwpTocResult::default());
    }

    let (page_map, total_pages) = compute_paragraph_page_map(doc);
    let mut entries = Vec::new();
    let mut total_text_bytes = 0usize;
    let mut level_counters = [0u32; MAX_TOC_DEPTH as usize];

    for (sec_idx, section) in doc.sections.iter().enumerate() {
        for (para_idx, para) in section.paragraphs.iter().enumerate() {
            let Some(level) = detect_heading_level(doc, para, options.include_heading_styles)?
            else {
                continue;
            };
            if level > options.max_depth {
                continue;
            }
            let raw_text = para.plain_text();
            let title = normalize_single_line(&raw_text);
            if title.is_empty() {
                continue;
            }
            if title.len() > options.max_entry_text_bytes {
                return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                    "차례 항목 제목 크기({} 바이트)가 상한({} 바이트)을 초과했습니다.",
                    title.len(),
                    options.max_entry_text_bytes
                )));
            }
            if entries.len() >= options.max_entries {
                return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                    "차례 항목 수가 상한({})을 초과했습니다.",
                    options.max_entries
                )));
            }
            let next_total = total_text_bytes.saturating_add(title.len());
            if next_total > options.max_total_text_bytes {
                return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                    "차례 누적 텍스트 크기({next_total} 바이트)가 상한({} 바이트)을 초과했습니다.",
                    options.max_total_text_bytes
                )));
            }
            total_text_bytes = next_total;

            let level_idx = usize::from(level - 1);
            level_counters[level_idx] = level_counters[level_idx].saturating_add(1);
            for counter in &mut level_counters[(level_idx + 1)..] {
                *counter = 0;
            }
            let number = format_outline_number(&level_counters[..=level_idx]);
            let page_number = page_map.get(&(sec_idx, para_idx)).copied().unwrap_or(1);

            entries.push(HwpTocEntry {
                level,
                number,
                title,
                page_number,
                section_index: sec_idx,
                paragraph_index: para_idx,
            });
        }
    }

    Ok(HwpTocResult {
        entries,
        total_pages,
        total_text_bytes,
    })
}

/// Generates a Korean/dictionary-collated Index (찾아보기/색인) from Field/Index markers in `doc`.
///
/// Recognizes HWP/HWPX index markers (`INDEXMARK`, `INDEX_MARK`, `INDEX`, `IDXM`, `%idx`, `XE`,
/// `찾아보기`) in top-level paragraphs and nested containers (tables, text boxes, shapes, footnotes)
/// up to `options.max_nesting_depth`, merges duplicate `(term, sub_term)` keys into deduplicated
/// ascending page lists, and sorts in deterministic 가나다 / dictionary order.
pub fn generate_hwp_index(
    doc: &Document,
    options: &HwpIndexOptions,
) -> Result<HwpIndexResult, ConsorsOfficeError> {
    options.validate()?;
    validate_document_scan_bounds(doc, options.max_nesting_depth)?;

    if doc.sections.is_empty() {
        return Ok(HwpIndexResult::default());
    }

    let (page_map, total_pages) = compute_paragraph_page_map(doc);
    let mut collector = IndexCollector::new(options);

    for (sec_idx, section) in doc.sections.iter().enumerate() {
        for (para_idx, para) in section.paragraphs.iter().enumerate() {
            let page_number = page_map.get(&(sec_idx, para_idx)).copied().unwrap_or(1);
            collector.visit_paragraph(para, page_number, 0)?;
        }
    }

    let total_markers = collector.total_markers;
    let total_text_bytes = collector.total_text_bytes;
    let mut entries: Vec<HwpIndexEntry> = collector
        .collected
        .into_iter()
        .map(|((term, sub_term), pages)| {
            let group = index_group_heading(&term).to_string();
            HwpIndexEntry {
                group,
                term,
                sub_term,
                pages: pages.into_iter().collect(),
            }
        })
        .collect();

    entries.sort_by(|a, b| {
        compare_korean_dict(&a.term, &b.term).then_with(|| match (&a.sub_term, &b.sub_term) {
            (None, None) => Ordering::Equal,
            (None, Some(_)) => Ordering::Less,
            (Some(_), None) => Ordering::Greater,
            (Some(sa), Some(sb)) => compare_korean_dict(sa, sb),
        })
    });

    let mut groups: Vec<HwpIndexGroup> = Vec::new();
    for entry in &entries {
        if let Some(last) = groups.last_mut() {
            if last.heading == entry.group {
                last.entries.push(entry.clone());
                continue;
            }
        }
        groups.push(HwpIndexGroup {
            heading: entry.group.clone(),
            entries: vec![entry.clone()],
        });
    }

    Ok(HwpIndexResult {
        entries,
        groups,
        total_pages,
        total_markers,
        total_text_bytes,
    })
}

fn validate_document_scan_bounds(
    doc: &Document,
    max_nesting_depth: usize,
) -> Result<(), ConsorsOfficeError> {
    let mut total_paragraphs = 0usize;
    for section in &doc.sections {
        for para in &section.paragraphs {
            validate_paragraph_bounds(para, 0, max_nesting_depth, &mut total_paragraphs)?;
        }
    }
    Ok(())
}

fn validate_paragraph_bounds(
    para: &Paragraph,
    depth: usize,
    max_nesting_depth: usize,
    total_paragraphs: &mut usize,
) -> Result<(), ConsorsOfficeError> {
    if depth > max_nesting_depth {
        return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
            "문서 개체 중첩 깊이({depth})가 보안 상한({max_nesting_depth})을 초과했습니다."
        )));
    }
    *total_paragraphs = total_paragraphs.saturating_add(1);
    if *total_paragraphs > MAX_TOC_INDEX_SCAN_PARAGRAPHS {
        return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
            "스캔 문단 수({})가 보안 상한({MAX_TOC_INDEX_SCAN_PARAGRAPHS})을 초과했습니다.",
            *total_paragraphs
        )));
    }
    for run in &para.runs {
        let Some(control) = run.control.as_ref() else {
            continue;
        };
        let next_depth = depth.saturating_add(1);
        match control {
            InlineControl::Table(table) => {
                for row in &table.rows {
                    for cell in &row.cells {
                        for child in &cell.paragraphs {
                            validate_paragraph_bounds(
                                child,
                                next_depth,
                                max_nesting_depth,
                                total_paragraphs,
                            )?;
                        }
                    }
                }
            }
            InlineControl::TextBox(tb) => {
                for child in &tb.paragraphs {
                    validate_paragraph_bounds(
                        child,
                        next_depth,
                        max_nesting_depth,
                        total_paragraphs,
                    )?;
                }
            }
            InlineControl::Shape(shape) => {
                for child in &shape.paragraphs {
                    validate_paragraph_bounds(
                        child,
                        next_depth,
                        max_nesting_depth,
                        total_paragraphs,
                    )?;
                }
            }
            InlineControl::Footnote(note) => {
                for child in &note.paragraphs {
                    validate_paragraph_bounds(
                        child,
                        next_depth,
                        max_nesting_depth,
                        total_paragraphs,
                    )?;
                }
            }
            _ => {}
        }
    }
    Ok(())
}

fn compute_paragraph_page_map(doc: &Document) -> (HashMap<(usize, usize), u32>, u32) {
    let layout = layout_document(doc);
    let mut page_map = HashMap::new();
    let mut max_page = u32::try_from(layout.pages.len()).unwrap_or(u32::MAX);

    let mut fallback_page = 1u32;
    for (sec_idx, section) in doc.sections.iter().enumerate() {
        if sec_idx > 0 {
            fallback_page = fallback_page.saturating_add(1);
        }
        for (para_idx, para) in section.paragraphs.iter().enumerate() {
            let ps = doc.doc_info.para_shape(para.para_shape_id);
            if para_idx > 0 && (para.page_break || ps.page_break_before) {
                fallback_page = fallback_page.saturating_add(1);
            }
            let page_number = layout
                .para_anchors
                .get(&(sec_idx, para_idx))
                .map(|spot| {
                    u32::try_from(spot.page_idx)
                        .unwrap_or(u32::MAX - 1)
                        .saturating_add(1)
                })
                .unwrap_or(fallback_page);
            max_page = max_page.max(page_number);
            page_map.insert((sec_idx, para_idx), page_number);

            if para
                .runs
                .iter()
                .any(|run| matches!(run.control, Some(InlineControl::PageBreak)))
            {
                fallback_page = fallback_page.saturating_add(1);
            }
        }
    }
    (page_map, max_page.max(1))
}

fn detect_heading_level(
    doc: &Document,
    para: &Paragraph,
    include_heading_styles: bool,
) -> Result<Option<u8>, ConsorsOfficeError> {
    let ps = doc.doc_info.para_shape(para.para_shape_id);
    if ps.heading_kind == HeadingKind::Outline {
        if ps.heading_level >= MAX_TOC_DEPTH {
            return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                "개요 문단 깊이({})가 허용 상한({MAX_TOC_DEPTH})을 초과했습니다.",
                u16::from(ps.heading_level) + 1
            )));
        }
        return Ok(Some(ps.heading_level + 1));
    }
    if !include_heading_styles {
        return Ok(None);
    }
    let style = doc
        .doc_info
        .styles
        .iter()
        .find(|s| s.id == para.style_id)
        .or_else(|| doc.doc_info.styles.get(usize::from(para.style_id)));
    let Some(style) = style else {
        return Ok(None);
    };
    if let Some(level) = parse_heading_style_level(&style.name)
        .or_else(|| parse_heading_style_level(&style.english_name))
    {
        if level == 0 || level > MAX_TOC_DEPTH {
            return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                "제목 스타일 깊이({level})가 허용 상한({MAX_TOC_DEPTH})을 초과했습니다."
            )));
        }
        return Ok(Some(level));
    }
    Ok(None)
}

fn parse_heading_style_level(name: &str) -> Option<u8> {
    let trimmed = name.trim();
    if trimmed.is_empty() {
        return None;
    }
    // Exclude TOC styles themselves so generated TOC paragraphs do not self-index.
    if trimmed.starts_with("차례") || trimmed.to_ascii_lowercase().starts_with("toc") {
        return None;
    }
    let lower = trimmed.to_ascii_lowercase();
    for prefix in ["개요", "제목"] {
        if let Some(rest) = trimmed.strip_prefix(prefix) {
            let digits = rest.trim();
            if !digits.is_empty() && digits.chars().all(|c| c.is_ascii_digit()) {
                return digits.parse::<u8>().ok().or(Some(u8::MAX));
            }
        }
    }
    for prefix in ["outline", "heading", "title"] {
        if let Some(rest) = lower.strip_prefix(prefix) {
            let digits = rest.trim();
            if !digits.is_empty() && digits.chars().all(|c| c.is_ascii_digit()) {
                return digits.parse::<u8>().ok().or(Some(u8::MAX));
            }
        }
    }
    None
}

fn format_outline_number(counters: &[u32]) -> String {
    let mut out = String::new();
    for (idx, count) in counters.iter().enumerate() {
        if idx > 0 {
            out.push('.');
        }
        let effective = if *count == 0 { 1 } else { *count };
        out.push_str(&effective.to_string());
    }
    out.push('.');
    out
}

fn normalize_single_line(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    let mut prev_ws = false;
    for ch in raw.chars() {
        if ch == '\0' || (ch.is_control() && !ch.is_whitespace()) {
            continue;
        }
        if ch.is_whitespace() {
            if !out.is_empty() && !prev_ws {
                out.push(' ');
                prev_ws = true;
            }
        } else {
            out.push(ch);
            prev_ws = false;
        }
    }
    while out.ends_with(' ') {
        out.pop();
    }
    out
}

struct IndexCollector<'a> {
    options: &'a HwpIndexOptions,
    scanned_paragraphs: usize,
    collected: BTreeMap<(String, Option<String>), BTreeSet<u32>>,
    total_markers: usize,
    total_text_bytes: usize,
}

impl<'a> IndexCollector<'a> {
    fn new(options: &'a HwpIndexOptions) -> Self {
        Self {
            options,
            scanned_paragraphs: 0,
            collected: BTreeMap::new(),
            total_markers: 0,
            total_text_bytes: 0,
        }
    }

    fn visit_paragraph(
        &mut self,
        para: &Paragraph,
        page_number: u32,
        depth: usize,
    ) -> Result<(), ConsorsOfficeError> {
        if depth > self.options.max_nesting_depth {
            return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                "색인 중첩 깊이({depth})가 상한({})을 초과했습니다.",
                self.options.max_nesting_depth
            )));
        }
        self.scanned_paragraphs = self.scanned_paragraphs.saturating_add(1);
        if self.scanned_paragraphs > MAX_TOC_INDEX_SCAN_PARAGRAPHS {
            return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                "색인 스캔 문단 수가 상한({MAX_TOC_INDEX_SCAN_PARAGRAPHS})을 초과했습니다."
            )));
        }

        for run in &para.runs {
            let Some(control) = run.control.as_ref() else {
                continue;
            };
            match control {
                InlineControl::Field(field) => {
                    if let Some((term, sub_term)) = extract_index_marker_terms(field) {
                        self.record_term(term, sub_term, page_number)?;
                    }
                }
                InlineControl::Table(table) => {
                    for row in &table.rows {
                        for cell in &row.cells {
                            for child in &cell.paragraphs {
                                self.visit_paragraph(child, page_number, depth.saturating_add(1))?;
                            }
                        }
                    }
                }
                InlineControl::TextBox(tb) => {
                    for child in &tb.paragraphs {
                        self.visit_paragraph(child, page_number, depth.saturating_add(1))?;
                    }
                }
                InlineControl::Shape(shape) => {
                    for child in &shape.paragraphs {
                        self.visit_paragraph(child, page_number, depth.saturating_add(1))?;
                    }
                }
                InlineControl::Footnote(note) => {
                    for child in &note.paragraphs {
                        self.visit_paragraph(child, page_number, depth.saturating_add(1))?;
                    }
                }
                _ => {}
            }
        }
        Ok(())
    }

    fn record_term(
        &mut self,
        term: String,
        sub_term: Option<String>,
        page_number: u32,
    ) -> Result<(), ConsorsOfficeError> {
        if term.len() > self.options.max_term_bytes {
            return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                "색인 항목 크기({} 바이트)가 상한({} 바이트)을 초과했습니다.",
                term.len(),
                self.options.max_term_bytes
            )));
        }
        if let Some(sub) = &sub_term {
            if sub.len() > self.options.max_term_bytes {
                return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                    "색인 하위 항목 크기({} 바이트)가 상한({} 바이트)을 초과했습니다.",
                    sub.len(),
                    self.options.max_term_bytes
                )));
            }
        }

        let key = (term, sub_term);
        if let Some(pages) = self.collected.get_mut(&key) {
            if !pages.contains(&page_number) && pages.len() >= self.options.max_page_refs_per_term {
                return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                    "색인 항목당 쪽 번호 수가 상한({})을 초과했습니다.",
                    self.options.max_page_refs_per_term
                )));
            }
            pages.insert(page_number);
        } else {
            if self.collected.len() >= self.options.max_entries {
                return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                    "색인 항목 수가 상한({})을 초과했습니다.",
                    self.options.max_entries
                )));
            }
            let added_bytes = key
                .0
                .len()
                .saturating_add(key.1.as_deref().map_or(0, str::len));
            let next_total = self.total_text_bytes.saturating_add(added_bytes);
            if next_total > self.options.max_total_text_bytes {
                return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                    "색인 누적 텍스트 크기({next_total} 바이트)가 상한({} 바이트)을 초과했습니다.",
                    self.options.max_total_text_bytes
                )));
            }
            self.total_text_bytes = next_total;
            let mut pages = BTreeSet::new();
            pages.insert(page_number);
            self.collected.insert(key, pages);
        }
        self.total_markers = self.total_markers.saturating_add(1);
        Ok(())
    }
}

fn is_index_field_tag(tag: &str) -> bool {
    let trimmed = tag.trim();
    trimmed.eq_ignore_ascii_case("INDEXMARK")
        || trimmed.eq_ignore_ascii_case("INDEX_MARK")
        || trimmed.eq_ignore_ascii_case("INDEX")
        || trimmed.eq_ignore_ascii_case("IDXM")
        || trimmed.eq_ignore_ascii_case("%idx")
        || trimmed.eq_ignore_ascii_case("XE")
        || trimmed == "찾아보기"
}

fn extract_index_marker_terms(field: &FieldControl) -> Option<(String, Option<String>)> {
    let kind_matches = match &field.kind {
        FieldKind::Unknown(tag) => is_index_field_tag(tag),
        _ => false,
    };
    let cmd_trimmed = field.command.trim();
    let instr_trimmed = field.instruction.trim();
    let cmd_matches = is_index_field_tag(cmd_trimmed)
        || cmd_trimmed.to_ascii_uppercase().starts_with("INDEXMARK:")
        || cmd_trimmed.to_ascii_uppercase().starts_with("INDEX:")
        || cmd_trimmed.to_ascii_uppercase().starts_with("XE ");
    let instr_matches = instr_trimmed.to_ascii_uppercase().starts_with("XE ")
        || instr_trimmed.to_ascii_uppercase().starts_with("INDEXMARK:");

    if !kind_matches && !cmd_matches && !instr_matches {
        return None;
    }

    // 1) Explicit `XE "primary:sub"` or `INDEXMARK:primary|sub` payload in instruction or command.
    if let Some(pair) = parse_prefixed_index_payload(instr_trimmed)
        .or_else(|| parse_prefixed_index_payload(cmd_trimmed))
    {
        return Some(pair);
    }

    // 2) `field.name` carries primary key when not a generic tag; `instruction` or `command`
    //    carries optional secondary key (`secondKey` in KS X 6101 `<hp:indexmark>`).
    let name_clean = normalize_single_line(&field.name);
    let text_clean = normalize_single_line(&field.text);
    let instr_clean = normalize_single_line(instr_trimmed);
    let cmd_clean = normalize_single_line(cmd_trimmed);

    let (primary_raw, secondary_candidate) =
        if !name_clean.is_empty() && !is_index_field_tag(&name_clean) {
            let sec = if !instr_clean.is_empty() && !is_index_field_tag(&instr_clean) {
                Some(instr_clean)
            } else if !cmd_clean.is_empty() && !is_index_field_tag(&cmd_clean) {
                Some(cmd_clean)
            } else {
                None
            };
            (name_clean, sec)
        } else if !text_clean.is_empty() {
            let sec = if !instr_clean.is_empty() && !is_index_field_tag(&instr_clean) {
                Some(instr_clean)
            } else {
                None
            };
            (text_clean, sec)
        } else if !instr_clean.is_empty() && !is_index_field_tag(&instr_clean) {
            (instr_clean, None)
        } else if !cmd_clean.is_empty() && !is_index_field_tag(&cmd_clean) {
            (cmd_clean, None)
        } else {
            return None;
        };

    let (primary, split_sub) = split_primary_and_sub(&primary_raw);
    if primary.is_empty() {
        return None;
    }
    let sub = split_sub.or_else(|| secondary_candidate.filter(|s| !s.is_empty() && s != &primary));
    Some((primary, sub))
}

fn parse_prefixed_index_payload(raw: &str) -> Option<(String, Option<String>)> {
    let upper = raw.to_ascii_uppercase();
    let rest = if upper.starts_with("XE ") {
        raw[3..].trim()
    } else if upper.starts_with("INDEXMARK:") {
        raw[10..].trim()
    } else if upper.starts_with("INDEX:") {
        raw[6..].trim()
    } else {
        return None;
    };
    let unquoted = rest
        .strip_prefix('"')
        .and_then(|s| s.strip_suffix('"'))
        .unwrap_or(rest);
    let cleaned = normalize_single_line(unquoted);
    if cleaned.is_empty() {
        return None;
    }
    let (primary, sub) = split_primary_and_sub(&cleaned);
    if primary.is_empty() {
        None
    } else {
        Some((primary, sub))
    }
}

fn split_primary_and_sub(raw: &str) -> (String, Option<String>) {
    if let Some((left, right)) = raw.split_once('|') {
        let p = normalize_single_line(left);
        let s = normalize_single_line(right);
        return (p, if s.is_empty() { None } else { Some(s) });
    }
    if !raw.contains("://") {
        if let Some((left, right)) = raw.split_once(':') {
            let p = normalize_single_line(left);
            let s = normalize_single_line(right);
            return (p, if s.is_empty() { None } else { Some(s) });
        }
    }
    (normalize_single_line(raw), None)
}

/// Maps a term's leading character to its standard Korean/dictionary index section heading.
pub fn index_group_heading(term: &str) -> &'static str {
    let Some(first) = term.chars().next() else {
        return "#";
    };
    if ('가'..='힣').contains(&first) {
        const CHOSEONG_GROUP: [&str; 19] = [
            "ㄱ", "ㄱ", "ㄴ", "ㄷ", "ㄷ", "ㄹ", "ㅁ", "ㅂ", "ㅂ", "ㅅ", "ㅅ", "ㅇ", "ㅈ", "ㅈ",
            "ㅊ", "ㅋ", "ㅌ", "ㅍ", "ㅎ",
        ];
        let idx = ((first as u32 - '가' as u32) / 588) as usize;
        return CHOSEONG_GROUP.get(idx).copied().unwrap_or("#");
    }
    match first {
        'ㄱ' | 'ㄲ' => "ㄱ",
        'ㄴ' => "ㄴ",
        'ㄷ' | 'ㄸ' => "ㄷ",
        'ㄹ' => "ㄹ",
        'ㅁ' => "ㅁ",
        'ㅂ' | 'ㅃ' => "ㅂ",
        'ㅅ' | 'ㅆ' => "ㅅ",
        'ㅇ' => "ㅇ",
        'ㅈ' | 'ㅉ' => "ㅈ",
        'ㅊ' => "ㅊ",
        'ㅋ' => "ㅋ",
        'ㅌ' => "ㅌ",
        'ㅍ' => "ㅍ",
        'ㅎ' => "ㅎ",
        'a'..='z' | 'A'..='Z' => {
            const LATIN: [&str; 26] = [
                "A", "B", "C", "D", "E", "F", "G", "H", "I", "J", "K", "L", "M", "N", "O", "P",
                "Q", "R", "S", "T", "U", "V", "W", "X", "Y", "Z",
            ];
            let idx = (first.to_ascii_uppercase() as u8 - b'A') as usize;
            LATIN[idx]
        }
        '0'..='9' => "0-9",
        _ => "#",
    }
}

fn char_collation_rank(ch: char) -> (u8, u32, u32) {
    if ('가'..='힣').contains(&ch) {
        // Hangul syllables U+AC00..=U+D7A3 are encoded in exact Korean 가나다 order.
        (0, ch as u32, ch as u32)
    } else if ('\u{3131}'..='\u{318E}').contains(&ch) || ('\u{1100}'..='\u{11FF}').contains(&ch) {
        (0, ch as u32, ch as u32)
    } else if ch.is_ascii_alphabetic() {
        (1, ch.to_ascii_lowercase() as u32, ch as u32)
    } else if ch.is_ascii_digit() {
        (2, ch as u32, ch as u32)
    } else {
        (3, ch as u32, ch as u32)
    }
}

/// Deterministic Korean 가나다 + case-insensitive Latin + numeric dictionary comparator.
pub fn compare_korean_dict(a: &str, b: &str) -> Ordering {
    let mut ca = a.chars();
    let mut cb = b.chars();
    loop {
        match (ca.next(), cb.next()) {
            (Some(x), Some(y)) => {
                let (xa, xb, _) = char_collation_rank(x);
                let (ya, yb, _) = char_collation_rank(y);
                let primary = (xa, xb).cmp(&(ya, yb));
                if primary != Ordering::Equal {
                    return primary;
                }
            }
            (None, None) => break,
            (None, Some(_)) => return Ordering::Less,
            (Some(_), None) => return Ordering::Greater,
        }
    }
    a.cmp(b)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::hwp_engine::rhwp_compat::model::{ParaShape, Run, Section, StyleDef, Table};
    use crate::hwp_engine::{serialize_document_to_hwpx, HwpEditorSession};

    fn make_outline_para_shape(id: u16, level_zero_based: u8) -> ParaShape {
        ParaShape {
            id,
            heading_kind: HeadingKind::Outline,
            heading_level: level_zero_based,
            ..ParaShape::default()
        }
    }

    fn make_index_field(
        tag: &str,
        name: &str,
        command: &str,
        instruction: &str,
        text: &str,
    ) -> Run {
        Run::control(
            0,
            InlineControl::Field(FieldControl {
                kind: FieldKind::Unknown(tag.to_string()),
                name: name.to_string(),
                command: command.to_string(),
                instruction: instruction.to_string(),
                text: text.to_string(),
            }),
        )
    }

    #[test]
    fn toc_collects_outline_and_style_headings_with_numbers_and_pages() {
        let mut doc = Document::new_blank();
        let ps1 = doc.doc_info.para_shapes.len() as u16;
        doc.doc_info
            .para_shapes
            .push(make_outline_para_shape(ps1, 0));
        let ps2 = doc.doc_info.para_shapes.len() as u16;
        doc.doc_info
            .para_shapes
            .push(make_outline_para_shape(ps2, 1));
        let st_h3 = doc.doc_info.styles.len() as u16;
        doc.doc_info.styles.push(StyleDef {
            id: st_h3,
            name: "제목 3".to_string(),
            english_name: "Heading 3".to_string(),
            para_shape_id: 0,
            char_shape_id: 0,
        });
        let st_toc1 = doc.doc_info.styles.len() as u16;
        doc.doc_info.styles.push(StyleDef {
            id: st_toc1,
            name: "차례 1".to_string(),
            english_name: "TOC 1".to_string(),
            para_shape_id: 0,
            char_shape_id: 0,
        });

        let mut h1 = Paragraph::from_text("서론");
        h1.para_shape_id = ps1;
        let mut h2 = Paragraph::from_text("배경 및 목적");
        h2.para_shape_id = ps2;
        let mut h3 = Paragraph::from_text("세부 목표");
        h3.style_id = st_h3;
        let mut toc_self = Paragraph::from_text("차례 항목은 제외되어야 함");
        toc_self.style_id = st_toc1;
        let mut h1_next = Paragraph::from_text("결론");
        h1_next.para_shape_id = ps1;
        h1_next.page_break = true;

        doc.sections[0].paragraphs = vec![
            toc_self,
            h1,
            Paragraph::from_text("일반 본문 문단입니다."),
            h2,
            h3,
            h1_next,
        ];

        let toc = generate_hwp_toc(&doc, &HwpTocOptions::default()).expect("generate TOC");
        assert_eq!(toc.entries.len(), 4);
        assert_eq!(toc.entries[0].level, 1);
        assert_eq!(toc.entries[0].number, "1.");
        assert_eq!(toc.entries[0].title, "서론");
        assert_eq!(toc.entries[0].page_number, 1);

        assert_eq!(toc.entries[1].level, 2);
        assert_eq!(toc.entries[1].number, "1.1.");
        assert_eq!(toc.entries[1].title, "배경 및 목적");

        assert_eq!(toc.entries[2].level, 3);
        assert_eq!(toc.entries[2].number, "1.1.1.");
        assert_eq!(toc.entries[2].title, "세부 목표");

        assert_eq!(toc.entries[3].level, 1);
        assert_eq!(toc.entries[3].number, "2.");
        assert_eq!(toc.entries[3].title, "결론");
        assert!(toc.entries[3].page_number >= 2);

        let rendered = toc.render_plain_text(true);
        assert!(rendered.contains("1. 서론 ...... 1"));
        assert!(rendered.contains("    1.1.1. 세부 목표"));
    }

    #[test]
    fn index_collates_korean_ganada_latin_digits_and_merges_pages() {
        let mut doc = Document::new_blank();

        let p1 = Paragraph {
            runs: vec![
                Run::text(0, "첫 쪽 본문 "),
                make_index_field("INDEXMARK", "하늘", "", "", ""),
                make_index_field("INDEXMARK", "가나다", "", "표준", ""),
                make_index_field("INDEXMARK", "Alpha", "", "", ""),
                make_index_field("INDEXMARK", "100년", "", "", ""),
            ],
            ..Paragraph::default()
        };

        let mut nested_table = Table::new_grid(1, 1, 1, crate::hwp_engine::HwpUnit::from_mm(80.0));
        nested_table.rows[0].cells[0].paragraphs = vec![Paragraph {
            runs: vec![make_index_field("XE", "", "", r#"XE "나비:곤충""#, "")],
            ..Paragraph::default()
        }];

        let mut p2 = Paragraph {
            page_break: true,
            runs: vec![
                Run::text(0, "둘째 쪽 본문 "),
                make_index_field("INDEXMARK", "가나다", "", "표준", ""),
                make_index_field("INDEXMARK", "가나다", "", "표준", ""), // duplicate on same page
                make_index_field("INDEXMARK", "beta", "", "", ""),
                Run::control(0, InlineControl::Table(Box::new(nested_table))),
            ],
            ..Paragraph::default()
        };
        p2.id = 2;

        doc.sections[0].paragraphs = vec![p1, p2];

        let idx = generate_hwp_index(&doc, &HwpIndexOptions::default()).expect("generate index");
        assert_eq!(idx.total_markers, 8);
        let ordered_terms: Vec<(&str, Option<&str>)> = idx
            .entries
            .iter()
            .map(|e| (e.term.as_str(), e.sub_term.as_deref()))
            .collect();
        assert_eq!(
            ordered_terms,
            vec![
                ("가나다", Some("표준")),
                ("나비", Some("곤충")),
                ("하늘", None),
                ("Alpha", None),
                ("beta", None),
                ("100년", None),
            ]
        );
        assert_eq!(idx.entries[0].group, "ㄱ");
        assert_eq!(idx.entries[0].pages, vec![1, 2]);
        assert_eq!(idx.entries[1].group, "ㄴ");
        assert_eq!(idx.entries[1].pages, vec![2]);
        assert_eq!(idx.entries[2].group, "ㅎ");
        assert_eq!(idx.entries[3].group, "A");
        assert_eq!(idx.entries[4].group, "B");
        assert_eq!(idx.entries[5].group, "0-9");

        let rendered = idx.render_plain_text();
        assert!(rendered.contains("[ㄱ]\n  가나다, 표준 — 1, 2"));
        assert!(rendered.contains("[ㄴ]\n  나비, 곤충 — 2"));
    }

    #[test]
    fn empty_and_corrupted_inputs_handle_safely_and_fail_closed() {
        let mut empty_doc = Document::new_blank();
        empty_doc.sections.clear();
        let toc = generate_hwp_toc(&empty_doc, &HwpTocOptions::default()).expect("empty doc toc");
        assert!(toc.entries.is_empty());
        let idx =
            generate_hwp_index(&empty_doc, &HwpIndexOptions::default()).expect("empty doc index");
        assert!(idx.entries.is_empty());

        assert!(matches!(
            generate_hwp_toc_from_bytes(&[], &HwpTocOptions::default()),
            Err(ConsorsOfficeError::EmptyPayload)
        ));
        assert!(matches!(
            generate_hwp_index_from_bytes(b"corrupted-not-hwp", &HwpIndexOptions::default()),
            Err(ConsorsOfficeError::CorruptedContainer(_))
        ));
    }

    #[test]
    fn pd262_adversarial_limits_fail_closed_for_toc_and_index() {
        let doc = Document::new_blank();
        // Invalid config ceilings rejected
        assert!(matches!(
            generate_hwp_toc(
                &doc,
                &HwpTocOptions {
                    max_depth: 0,
                    ..HwpTocOptions::default()
                }
            ),
            Err(ConsorsOfficeError::InvalidArgument(_))
        ));
        assert!(matches!(
            generate_hwp_toc(
                &doc,
                &HwpTocOptions {
                    max_depth: MAX_TOC_DEPTH + 1,
                    ..HwpTocOptions::default()
                }
            ),
            Err(ConsorsOfficeError::InvalidArgument(_))
        ));
        assert!(matches!(
            generate_hwp_index(
                &doc,
                &HwpIndexOptions {
                    max_entries: MAX_INDEX_ENTRIES + 1,
                    ..HwpIndexOptions::default()
                }
            ),
            Err(ConsorsOfficeError::InvalidArgument(_))
        ));

        // Corrupt outline heading_level >= 7 rejected
        let mut bad_depth_doc = Document::new_blank();
        let bad_ps = bad_depth_doc.doc_info.para_shapes.len() as u16;
        bad_depth_doc
            .doc_info
            .para_shapes
            .push(make_outline_para_shape(bad_ps, MAX_TOC_DEPTH));
        let mut p = Paragraph::from_text("잘못된 깊이 제목");
        p.para_shape_id = bad_ps;
        bad_depth_doc.sections[0].paragraphs = vec![p];
        assert!(matches!(
            generate_hwp_toc(&bad_depth_doc, &HwpTocOptions::default()),
            Err(ConsorsOfficeError::ResourceBudgetExceeded(_))
        ));

        // Entry count overflow rejected
        let mut many_headings = Document::new_blank();
        let many_ps = many_headings.doc_info.para_shapes.len() as u16;
        many_headings
            .doc_info
            .para_shapes
            .push(make_outline_para_shape(many_ps, 0));
        many_headings.sections[0].paragraphs = (0..5)
            .map(|i| {
                let mut para = Paragraph::from_text(format!("제목 {i}"));
                para.para_shape_id = many_ps;
                para
            })
            .collect();
        assert!(matches!(
            generate_hwp_toc(
                &many_headings,
                &HwpTocOptions {
                    max_entries: 3,
                    ..HwpTocOptions::default()
                }
            ),
            Err(ConsorsOfficeError::ResourceBudgetExceeded(_))
        ));

        // Oversized title bytes rejected
        let mut huge_title_doc = Document::new_blank();
        let huge_ps = huge_title_doc.doc_info.para_shapes.len() as u16;
        huge_title_doc
            .doc_info
            .para_shapes
            .push(make_outline_para_shape(huge_ps, 0));
        let mut huge_para = Paragraph::from_text("가".repeat(400));
        huge_para.para_shape_id = huge_ps;
        huge_title_doc.sections[0].paragraphs = vec![huge_para];
        assert!(matches!(
            generate_hwp_toc(&huge_title_doc, &HwpTocOptions::default()),
            Err(ConsorsOfficeError::ResourceBudgetExceeded(_))
        ));

        // Index entry & nesting depth overflow rejected
        let mut deep_doc = Document::new_blank();
        let mut leaf = Paragraph {
            runs: vec![make_index_field("INDEXMARK", "깊은항목", "", "", "")],
            ..Paragraph::default()
        };
        for _ in 0..4 {
            let tb = crate::hwp_engine::rhwp_compat::model::TextBoxObject {
                paragraphs: vec![leaf],
                ..Default::default()
            };
            leaf = Paragraph {
                runs: vec![Run::control(0, InlineControl::TextBox(Box::new(tb)))],
                ..Paragraph::default()
            };
        }
        deep_doc.sections[0].paragraphs = vec![leaf];
        assert!(matches!(
            generate_hwp_index(
                &deep_doc,
                &HwpIndexOptions {
                    max_nesting_depth: 2,
                    ..HwpIndexOptions::default()
                }
            ),
            Err(ConsorsOfficeError::ResourceBudgetExceeded(_))
        ));
    }

    #[test]
    fn session_integration_generates_toc_and_index() {
        let mut doc = Document::new_blank();
        let outline_ps = doc.doc_info.para_shapes.len() as u16;
        doc.doc_info
            .para_shapes
            .push(make_outline_para_shape(outline_ps, 0));
        let mut h1 = Paragraph::from_text("제1장 개요");
        h1.para_shape_id = outline_ps;
        let body = Paragraph {
            runs: vec![
                Run::text(0, "핵심 개념 "),
                make_index_field("INDEXMARK", "차례", "", "", ""),
            ],
            ..Paragraph::default()
        };
        doc.sections[0].paragraphs = vec![h1, body];
        let mut sec2 = Section::new(1);
        let mut h2 = Paragraph::from_text("제2장 색인");
        h2.para_shape_id = outline_ps;
        sec2.paragraphs = vec![h2];
        doc.sections.push(sec2);

        let hwpx = serialize_document_to_hwpx(&doc).expect("serialize hwpx");
        let session = HwpEditorSession::open_bytes(&hwpx, None, None).expect("open session");
        let toc = session
            .generate_toc(&HwpTocOptions::default())
            .expect("session toc");
        assert!(!toc.entries.is_empty());
        let index = session
            .generate_index(&HwpIndexOptions::default())
            .expect("session index");
        assert!(index.total_pages >= 1);
    }
}
