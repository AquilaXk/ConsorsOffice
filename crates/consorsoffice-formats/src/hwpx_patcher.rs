//! HWPX (KS X 6101) untouched ZIP/XML part preservation and surgical re-packing.
//!
//! When opening an HWPX package, untouched auxiliary ZIP parts (`Preview/*`, `BinData/*`,
//! `settings.xml`, `version.xml`, `META-INF/container.xml`), `Contents/header.xml` shape
//! definitions, and top-level `<hp:p>...</hp:p>` body blocks are captured under strict
//! Fail-Closed memory budgets (16 MiB auxiliary parts, 8 MiB body XML, 32-level nesting cap).
//!
//! On save back to HWPX, untouched blocks whose semantic fingerprint still matches are emitted
//! byte-for-byte, untouched auxiliary parts pass through verbatim, and newly created shapes for
//! edited blocks are appended into the preserved `Contents/header.xml` using collision-free IDs.

use std::collections::HashMap;
use std::fmt::Write;

use quick_xml::events::Event;

use crate::docx_lossless::docx_paragraph_fingerprint;
use crate::rich_document::{RichBlock, RichPageFrame, RichParagraph};
use crate::rich_image::RichImage;
use crate::rich_notes::RichComment;
use crate::rich_table::RichTable;
use crate::rich_word_blocks::RichStyleDef;
use crate::xml_stream::xml_part_guard::{
    attrs_of, general_ref_ok, has_forbidden_char, strict_reader,
};
use crate::{ConsorsOfficeError, XmlSanitizer, ZipArchiveEntry};

/// Maximum total byte size of preserved auxiliary ZIP parts (16 MiB, Fail-Closed).
pub const MAX_PRESERVED_HWPX_AUX_BYTES: usize = 16 * 1024 * 1024;
/// Maximum total byte size of preserved `<hp:p>`/`<hp:tbl>` body XML across one document (8 MiB).
pub const MAX_PRESERVED_HWPX_BODY_BYTES: usize = 8 * 1024 * 1024;
/// Maximum byte size of one preserved `<hp:p>...</hp:p>` block.
pub const MAX_PRESERVED_HWPX_BLOCK_BYTES: usize = 512 * 1024;
/// Maximum XML nesting depth inside one preserved `<hp:p>` fragment.
pub const MAX_PRESERVED_HWPX_DEPTH: usize = 32;
/// Maximum number of preserved auxiliary ZIP parts.
pub const MAX_PRESERVED_HWPX_PARTS: usize = 1_024;

/// Verbatim `<hp:p>...</hp:p>` XML captured from `Contents/section0.xml` with its semantic fingerprint.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HwpxPreservedBlock {
    pub block_index: usize,
    pub fingerprint: u64,
    pub raw_xml: String,
    pub has_sec_pr: bool,
}

/// Highest existing IDs found in a preserved `Contents/header.xml` so appended definitions never collide.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct HwpxPreservedHeaderIds {
    pub max_font_id: usize,
    pub max_border_fill_id: u32,
    pub max_char_pr_id: usize,
    pub max_para_pr_id: usize,
    pub max_style_id: usize,
    pub max_tc_id: u32,
    pub max_tc_author_id: u32,
    pub has_memo_properties: bool,
}

/// Original `opf:item` media entry from `Contents/content.hpf` so preserved `BinData/*` IDs remain valid.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HwpxPreservedHpfItem {
    pub id: String,
    pub href: String,
    pub media_type: String,
}

/// Preserved original HWPX package parts and untouched body blocks attached to [`crate::RichDocument`].
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct HwpxPreservedPackage {
    /// Untouched auxiliary parts (`Preview/*`, `BinData/*`, `settings.xml`, `version.xml`, etc.).
    pub auxiliary_parts: Vec<(String, Vec<u8>)>,
    /// Original `Contents/header.xml` UTF-8 source for shape-preserving surgical patching.
    pub original_header_xml: Option<String>,
    /// Original media `<opf:item>` entries from `Contents/content.hpf`.
    pub original_hpf_items: Vec<HwpxPreservedHpfItem>,
    /// Exact `<hs:sec ...>` opening tag from `Contents/section0.xml`.
    pub section_open_tag: Option<String>,
    /// Verbatim `<hp:p>...</hp:p>` blocks captured from `Contents/section0.xml`.
    pub preserved_blocks: Vec<HwpxPreservedBlock>,
    /// Highest IDs in `original_header_xml` to prevent ID collisions when appending new shapes.
    pub header_ids: HwpxPreservedHeaderIds,
    /// Highest `hp:p/@id`, `hp:tbl/@id`, and `hp:fieldBegin/@id` in `Contents/section0.xml`.
    pub max_para_id: u32,
    pub max_table_id: u32,
    pub max_field_id: u32,
    /// Semantic fingerprint of `RichDocument::page_frame` at decode time.
    pub page_frame_fingerprint: u64,
}

impl HwpxPreservedPackage {
    /// Total UTF-8/binary bytes held in auxiliary parts and original header XML.
    pub fn aux_byte_len(&self) -> usize {
        let mut total = self
            .original_header_xml
            .as_ref()
            .map_or(0, |s| s.len())
            .saturating_add(self.section_open_tag.as_ref().map_or(0, |s| s.len()));
        for (path, data) in &self.auxiliary_parts {
            total = total.saturating_add(path.len()).saturating_add(data.len());
        }
        total
    }

    /// Total UTF-8 bytes held in preserved `<hp:p>`/`<hp:tbl>` body blocks.
    pub fn body_byte_len(&self) -> usize {
        self.preserved_blocks
            .iter()
            .fold(0usize, |acc, b| acc.saturating_add(b.raw_xml.len()))
    }

    /// Enforces all Fail-Closed size, entry-count, path, and XML well-formedness budgets.
    pub fn validate(&self) -> Result<(), ConsorsOfficeError> {
        if self.auxiliary_parts.len() > MAX_PRESERVED_HWPX_PARTS {
            return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                "보존된 HWPX 보조 파트 수가 허용 상한({MAX_PRESERVED_HWPX_PARTS})을 초과했습니다."
            )));
        }
        if self.aux_byte_len() > MAX_PRESERVED_HWPX_AUX_BYTES {
            return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                "보존된 HWPX 보조 파트 합계 크기가 허용 상한({MAX_PRESERVED_HWPX_AUX_BYTES} 바이트)을 초과했습니다."
            )));
        }
        if self.body_byte_len() > MAX_PRESERVED_HWPX_BODY_BYTES {
            return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                "보존된 HWPX 본문 XML 합계 크기가 허용 상한({MAX_PRESERVED_HWPX_BODY_BYTES} 바이트)을 초과했습니다."
            )));
        }
        for (path, _) in &self.auxiliary_parts {
            if !is_safe_aux_path(path) {
                return Err(ConsorsOfficeError::SecurityViolation(format!(
                    "보존된 HWPX 보조 파트 경로가 안전하지 않습니다: '{path}'"
                )));
            }
        }
        if let Some(ref hdr) = self.original_header_xml {
            XmlSanitizer::validate_safe_xml(hdr)?;
        }
        for block in &self.preserved_blocks {
            if validate_preserved_hwpx_block(&block.raw_xml).is_none() {
                return Err(ConsorsOfficeError::CorruptedContainer(
                    "보존된 HWPX 문단 XML이 정형성·안전성 또는 중첩 깊이 한도를 통과하지 못했습니다."
                        .to_string(),
                ));
            }
        }
        Ok(())
    }

    /// Returns a preserved auxiliary part by exact ZIP path.
    pub fn auxiliary_part(&self, path: &str) -> Option<&[u8]> {
        self.auxiliary_parts
            .iter()
            .find(|(p, _)| p == path)
            .map(|(_, data)| data.as_slice())
    }
}

fn is_safe_aux_path(path: &str) -> bool {
    !path.is_empty()
        && !path.starts_with('/')
        && !path.contains('\\')
        && !path
            .split('/')
            .any(|seg| seg.is_empty() || seg == "." || seg == "..")
        && !has_forbidden_char(path)
        && !path.chars().any(char::is_control)
}

/// Validates that `raw` is a single well-formed `<hp:p>...</hp:p>` XML fragment within size and
/// nesting limits, free of DOCTYPE/PI/XXE and forbidden XML 1.0 control characters.
pub fn validate_preserved_hwpx_block(raw: &str) -> Option<String> {
    if raw.is_empty()
        || raw.len() > MAX_PRESERVED_HWPX_BLOCK_BYTES
        || has_forbidden_char(raw)
        || XmlSanitizer::validate_safe_xml(raw).is_err()
    {
        return None;
    }
    let trimmed = raw.trim();
    if !trimmed.starts_with("<hp:p") {
        return None;
    }
    let after_name = trimmed.as_bytes().get(5)?;
    if !matches!(after_name, b'>' | b'/' | b' ' | b'\t' | b'\r' | b'\n') {
        return None;
    }

    let mut reader = strict_reader(trimmed);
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
                    if name != "hp:p" {
                        return None;
                    }
                    saw_root = true;
                }
                let _attrs = attrs_of(e)?;
                depth += 1;
                if depth > MAX_PRESERVED_HWPX_DEPTH {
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
                    if name != "hp:p" {
                        return None;
                    }
                    saw_root = true;
                    root_closed = true;
                }
                let _attrs = attrs_of(e)?;
                if depth + 1 > MAX_PRESERVED_HWPX_DEPTH {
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
                if depth == 0 {
                    if name != "hp:p" {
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

/// Scans `Contents/section0.xml` in a single pass, returning:
/// `(section_open_tag, top_level_hp_p_byte_spans, max_para_id, max_table_id, max_field_id)`.
pub(crate) fn scan_top_level_hp_paragraphs(
    sec_xml: &str,
) -> (Option<String>, Vec<(usize, usize)>, u32, u32, u32) {
    let mut reader = strict_reader(sec_xml);
    let mut depth: usize = 0;
    let mut section_open_tag: Option<String> = None;
    let mut spans: Vec<(usize, usize)> = Vec::new();
    let mut current_p_start: Option<usize> = None;
    let mut max_para_id: u32 = 0;
    let mut max_table_id: u32 = 0;
    let mut max_field_id: u32 = 0;

    loop {
        let pos_before = reader.buffer_position() as usize;
        match reader.read_event() {
            Ok(Event::Start(ref e)) => {
                let pos_after = reader.buffer_position() as usize;
                let qname = e.name();
                let name = qname.as_ref();
                if depth == 0 && name == "hs:sec" {
                    if let Some(slice) = sec_xml.get(pos_before..pos_after) {
                        if let Some(lt) = slice.find('<') {
                            section_open_tag = Some(slice[lt..].to_string());
                        }
                    }
                } else if depth == 1 && name == "hp:p" {
                    let start = sec_xml
                        .get(pos_before..pos_after)
                        .and_then(|s| s.find('<').map(|lt| pos_before + lt))
                        .unwrap_or(pos_before);
                    current_p_start = Some(start);
                }
                track_section_max_ids(
                    name,
                    e,
                    &mut max_para_id,
                    &mut max_table_id,
                    &mut max_field_id,
                );
                depth += 1;
            }
            Ok(Event::Empty(ref e)) => {
                let pos_after = reader.buffer_position() as usize;
                let qname = e.name();
                let name = qname.as_ref();
                if depth == 1 && name == "hp:p" {
                    let start = sec_xml
                        .get(pos_before..pos_after)
                        .and_then(|s| s.find('<').map(|lt| pos_before + lt))
                        .unwrap_or(pos_before);
                    spans.push((start, pos_after));
                }
                track_section_max_ids(
                    name,
                    e,
                    &mut max_para_id,
                    &mut max_table_id,
                    &mut max_field_id,
                );
            }
            Ok(Event::End(ref e)) => {
                let pos_after = reader.buffer_position() as usize;
                depth = depth.saturating_sub(1);
                if depth == 1 && e.name().as_ref() == "hp:p" {
                    if let Some(start) = current_p_start.take() {
                        if start < pos_after && pos_after <= sec_xml.len() {
                            spans.push((start, pos_after));
                        }
                    }
                }
            }
            Ok(Event::Eof) | Err(_) => break,
            _ => {}
        }
    }

    (
        section_open_tag,
        spans,
        max_para_id,
        max_table_id,
        max_field_id,
    )
}

fn track_section_max_ids(
    name: &str,
    e: &quick_xml::events::BytesStart<'_>,
    max_para_id: &mut u32,
    max_table_id: &mut u32,
    max_field_id: &mut u32,
) {
    let parse_id = |key: &str| -> Option<u32> {
        let attrs = attrs_of(e)?;
        attrs
            .into_iter()
            .find(|(k, _)| k == key)
            .and_then(|(_, v)| v.trim().parse::<u32>().ok())
    };
    match name {
        "hp:p" => {
            if let Some(id) = parse_id("id") {
                *max_para_id = (*max_para_id).max(id);
            }
        }
        "hp:tbl" => {
            if let Some(id) = parse_id("id") {
                *max_table_id = (*max_table_id).max(id);
            }
        }
        "hp:fieldBegin" | "hp:trackChangeBegin" => {
            if let Some(id) = parse_id("id").or_else(|| parse_id("Id")) {
                *max_field_id = (*max_field_id).max(id);
            }
        }
        _ => {}
    }
}

/// Scans `Contents/header.xml` in a single pass for highest existing IDs of every shape table.
pub(crate) fn scan_header_max_ids(header_xml: &str) -> HwpxPreservedHeaderIds {
    let mut ids = HwpxPreservedHeaderIds {
        max_border_fill_id: 2,
        ..HwpxPreservedHeaderIds::default()
    };
    let mut reader = strict_reader(header_xml);
    loop {
        match reader.read_event() {
            Ok(Event::Start(ref e) | Event::Empty(ref e)) => {
                let qname = e.name();
                let name = qname.as_ref();
                if name == "hh:memoProperties" {
                    ids.has_memo_properties = true;
                }
                let id_u32 = || -> Option<u32> {
                    attrs_of(e)?
                        .into_iter()
                        .find(|(k, _)| k == "id")
                        .and_then(|(_, v)| v.trim().parse::<u32>().ok())
                };
                match name {
                    "hh:font" => {
                        if let Some(v) = id_u32() {
                            ids.max_font_id = ids.max_font_id.max(v as usize);
                        }
                    }
                    "hh:borderFill" => {
                        if let Some(v) = id_u32() {
                            ids.max_border_fill_id = ids.max_border_fill_id.max(v);
                        }
                    }
                    "hh:charPr" => {
                        if let Some(v) = id_u32() {
                            ids.max_char_pr_id = ids.max_char_pr_id.max(v as usize);
                        }
                    }
                    "hh:paraPr" => {
                        if let Some(v) = id_u32() {
                            ids.max_para_pr_id = ids.max_para_pr_id.max(v as usize);
                        }
                    }
                    "hh:style" => {
                        if let Some(v) = id_u32() {
                            ids.max_style_id = ids.max_style_id.max(v as usize);
                        }
                    }
                    "hh:trackChange" => {
                        if let Some(v) = id_u32() {
                            ids.max_tc_id = ids.max_tc_id.max(v);
                        }
                    }
                    "hh:trackChangeAuthor" => {
                        if let Some(v) = id_u32() {
                            ids.max_tc_author_id = ids.max_tc_author_id.max(v);
                        }
                    }
                    _ => {}
                }
            }
            Ok(Event::Eof) | Err(_) => break,
            _ => {}
        }
    }
    ids
}

/// Extracts non-core `<opf:item>` entries (such as `BinData/*`) from `Contents/content.hpf`.
pub(crate) fn scan_hpf_media_items(hpf_xml: &str) -> Vec<HwpxPreservedHpfItem> {
    let mut items = Vec::new();
    let mut reader = strict_reader(hpf_xml);
    loop {
        match reader.read_event() {
            Ok(Event::Start(ref e) | Event::Empty(ref e)) if e.name().as_ref() == "opf:item" => {
                if let Some(attrs) = attrs_of(e) {
                    let get =
                        |k: &str| attrs.iter().find(|(ak, _)| ak == k).map(|(_, v)| v.clone());
                    if let (Some(id), Some(href), Some(media_type)) =
                        (get("id"), get("href"), get("media-type"))
                    {
                        if !matches!(
                            href.as_str(),
                            "Contents/header.xml"
                                | "Contents/section0.xml"
                                | "settings.xml"
                                | "version.xml"
                        ) && !href.starts_with("Contents/section")
                            && is_safe_aux_path(&href)
                        {
                            items.push(HwpxPreservedHpfItem {
                                id,
                                href,
                                media_type,
                            });
                        }
                    }
                }
            }
            Ok(Event::Eof) | Err(_) => break,
            _ => {}
        }
    }
    items
}

/// Captures untouched auxiliary ZIP parts, `Contents/header.xml`, and 1-to-1 top-level `<hp:p>`
/// blocks during HWPX decoding. Returns `None` if budgets would be exceeded (Fail-Closed).
#[expect(
    clippy::too_many_arguments,
    reason = "captures package entries, XML parts, block mapping, and metadata in one pass"
)]
pub(crate) fn capture_hwpx_package(
    entries: &[ZipArchiveEntry],
    header_xml: &str,
    hpf_xml: &str,
    section0_xml: &str,
    blocks: &[RichBlock],
    para_block_map: &[(usize, usize)],
    comments: &[RichComment],
    styles: &[RichStyleDef],
    page_frame: &RichPageFrame,
) -> Option<Box<HwpxPreservedPackage>> {
    let mut auxiliary_parts: Vec<(String, Vec<u8>)> = Vec::new();
    let mut aux_bytes = header_xml.len();
    for entry in entries {
        if matches!(
            entry.path.as_str(),
            "mimetype" | "META-INF/manifest.xml" | "Contents/content.hpf" | "Contents/header.xml"
        ) || entry.path.starts_with("Contents/section")
        {
            continue;
        }
        if !is_safe_aux_path(&entry.path) {
            continue;
        }
        if auxiliary_parts.len() >= MAX_PRESERVED_HWPX_PARTS {
            return None;
        }
        aux_bytes = aux_bytes
            .saturating_add(entry.path.len())
            .saturating_add(entry.data.len());
        if aux_bytes > MAX_PRESERVED_HWPX_AUX_BYTES {
            return None;
        }
        auxiliary_parts.push((entry.path.clone(), entry.data.clone()));
    }

    let (section_open_tag, spans, max_para_id, max_table_id, max_field_id) =
        scan_top_level_hp_paragraphs(section0_xml);
    if let Some(ref tag) = section_open_tag {
        aux_bytes = aux_bytes.saturating_add(tag.len());
        if aux_bytes > MAX_PRESERVED_HWPX_AUX_BYTES {
            return None;
        }
    }

    let comments_by_id: HashMap<u32, &RichComment> = comments.iter().map(|c| (c.id, c)).collect();
    let styles_by_name: HashMap<&str, &RichStyleDef> =
        styles.iter().map(|s| (s.name.as_str(), s)).collect();

    let mut preserved_blocks = Vec::with_capacity(para_block_map.len());
    let mut body_bytes = 0usize;
    for &(para_idx, block_idx) in para_block_map {
        let Some(&(start, end)) = spans.get(para_idx) else {
            continue;
        };
        let Some(block) = blocks.get(block_idx) else {
            continue;
        };
        let Some(raw_slice) = section0_xml.get(start..end) else {
            continue;
        };
        let Some(valid_raw) = validate_preserved_hwpx_block(raw_slice) else {
            continue;
        };
        if body_bytes.saturating_add(valid_raw.len()) > MAX_PRESERVED_HWPX_BODY_BYTES {
            break;
        }
        body_bytes += valid_raw.len();
        let has_sec_pr = valid_raw.contains("<hp:secPr");
        let fingerprint = hwpx_block_fingerprint(block, &comments_by_id, &styles_by_name);
        preserved_blocks.push(HwpxPreservedBlock {
            block_index: block_idx,
            fingerprint,
            raw_xml: valid_raw,
            has_sec_pr,
        });
    }

    Some(Box::new(HwpxPreservedPackage {
        auxiliary_parts,
        original_header_xml: Some(header_xml.to_string()),
        original_hpf_items: scan_hpf_media_items(hpf_xml),
        section_open_tag,
        preserved_blocks,
        header_ids: scan_header_max_ids(header_xml),
        max_para_id,
        max_table_id,
        max_field_id,
        page_frame_fingerprint: hwpx_page_frame_fingerprint(page_frame),
    }))
}

// ---------------------------------------------------------------- Deterministic FNV-1a Fingerprints

const FNV_OFFSET_BASIS: u64 = 0xcbf2_9ce4_8422_2325;
const FNV_PRIME: u64 = 0x0100_0000_01b3;

struct Fnv64(u64);

impl Fnv64 {
    const fn new() -> Self {
        Self(FNV_OFFSET_BASIS)
    }

    fn bytes(&mut self, b: &[u8]) {
        for &byte in b {
            self.0 ^= u64::from(byte);
            self.0 = self.0.wrapping_mul(FNV_PRIME);
        }
    }

    fn u8(&mut self, v: u8) {
        self.bytes(&[v]);
    }

    fn u32(&mut self, v: u32) {
        self.bytes(&v.to_le_bytes());
    }

    fn u64(&mut self, v: u64) {
        self.bytes(&v.to_le_bytes());
    }

    fn usize(&mut self, v: usize) {
        self.u64(v as u64);
    }

    fn str(&mut self, s: &str) {
        self.usize(s.len());
        self.bytes(s.as_bytes());
    }

    fn opt_str(&mut self, s: Option<&str>) {
        match s {
            Some(v) => {
                self.u8(1);
                self.str(v);
            }
            None => self.u8(0),
        }
    }

    fn finish(self) -> u64 {
        self.0
    }
}

fn hash_style_def(h: &mut Fnv64, s: &RichStyleDef) {
    h.str(&s.name);
    h.opt_str(s.font.as_deref());
    h.u32(u32::from(s.size_half_pt.unwrap_or(0)));
    h.u8(u8::from(s.bold) | (u8::from(s.italic) << 1) | (u8::from(s.underline) << 2));
    h.opt_str(s.color.as_deref());
    h.str(&format!(
        "{:?}|{:?}|{:?}|{:?}|{:?}|{:?}",
        s.alignment,
        s.left_indent_twips,
        s.first_line_indent_twips,
        s.space_before_twips,
        s.space_after_twips,
        s.line_spacing
    ));
}

fn hash_table(h: &mut Fnv64, t: &RichTable) {
    h.u8(2);
    h.u32(t.header_rows);
    h.usize(t.rows.len());
    for row in &t.rows {
        h.usize(row.len());
        for cell in row {
            h.str(cell);
        }
    }
    h.usize(t.merges.len());
    for m in &t.merges {
        h.u32(m.row);
        h.u32(m.col);
        h.u32(m.row_span);
        h.u32(m.col_span);
    }
    h.usize(t.links.len());
    for l in &t.links {
        h.u32(l.row);
        h.u32(l.col);
        h.u32(l.start);
        h.u32(l.end);
        h.str(&l.url);
    }
    h.usize(t.col_widths_twips.len());
    for &w in &t.col_widths_twips {
        h.u32(w);
    }
    h.usize(t.cell_styles.len());
    for cs in &t.cell_styles {
        h.str(&format!("{cs:?}"));
    }
    h.usize(t.cell_images.len());
    for ci in &t.cell_images {
        h.u32(ci.row);
        h.u32(ci.col);
        hash_image(h, &ci.image);
    }
}

fn hash_image(h: &mut Fnv64, img: &RichImage) {
    h.u8(3);
    h.str(img.alt());
    let (w, ht) = img.display_emu();
    h.u64(w);
    h.u64(ht);
    h.bytes(img.bytes());
}

/// Deterministic 64-bit semantic fingerprint of one [`RichBlock`] (including any referenced comment
/// or custom style definition so editing a comment or style invalidates only affected blocks).
pub(crate) fn hwpx_block_fingerprint(
    block: &RichBlock,
    comments_by_id: &HashMap<u32, &RichComment>,
    styles_by_name: &HashMap<&str, &RichStyleDef>,
) -> u64 {
    let mut h = Fnv64::new();
    match block {
        RichBlock::Paragraph(p) => {
            h.u8(1);
            h.u64(docx_paragraph_fingerprint(p));
            for run in &p.runs {
                if let Some(cid) = run.comment_id {
                    if let Some(c) = comments_by_id.get(&cid) {
                        h.u8(1);
                        h.u32(c.id);
                        h.str(&c.author);
                        h.str(&c.date);
                        h.str(&c.text);
                    }
                }
            }
            if let Some(name) = p.word.style_name.as_deref() {
                if let Some(def) = styles_by_name.get(name) {
                    h.u8(1);
                    hash_style_def(&mut h, def);
                }
            }
        }
        RichBlock::Table(t) => hash_table(&mut h, t),
        RichBlock::Image(img) => hash_image(&mut h, img),
        RichBlock::ExternalImage(ext) => {
            h.u8(4);
            h.str(&ext.fallback_text());
        }
        RichBlock::Chart(chart) => {
            h.u8(5);
            h.str(chart.fallback_title());
        }
    }
    h.finish()
}

fn hash_frame_paras(h: &mut Fnv64, paras: &[RichParagraph]) {
    h.usize(paras.len());
    for p in paras {
        h.u64(docx_paragraph_fingerprint(p));
    }
}

/// Deterministic 64-bit semantic fingerprint of the HWPX-relevant portion of [`RichPageFrame`].
pub(crate) fn hwpx_page_frame_fingerprint(pf: &RichPageFrame) -> u64 {
    let mut h = Fnv64::new();
    h.u8(u8::from(pf.first_page_different) | (u8::from(pf.even_odd_different) << 1));
    hash_frame_paras(&mut h, &pf.header);
    hash_frame_paras(&mut h, &pf.footer);
    hash_frame_paras(&mut h, &pf.first_header);
    hash_frame_paras(&mut h, &pf.first_footer);
    hash_frame_paras(&mut h, &pf.even_header);
    hash_frame_paras(&mut h, &pf.even_footer);
    h.str(&format!("{:?}|{:?}|{:?}", pf.margins, pf.paper, pf.binding));
    h.finish()
}

// ---------------------------------------------------------------- Header Surgical Patching

/// Newly generated header XML fragments to splice into a preserved `Contents/header.xml`.
#[derive(Default)]
pub(crate) struct HwpxHeaderPatch {
    /// New `(font_id, face_name)` pairs to append to every `<hh:fontface>`.
    pub extra_fonts: Vec<(usize, String)>,
    /// New `<hh:borderFill ...>...</hh:borderFill>` XML elements.
    pub extra_border_fills_xml: Vec<String>,
    /// New `<hh:charPr ...>...</hh:charPr>` XML elements.
    pub extra_char_prs_xml: Vec<String>,
    /// New `<hh:paraPr ...>...</hh:paraPr>` XML elements.
    pub extra_para_prs_xml: Vec<String>,
    /// New `<hh:style .../>` XML elements.
    pub extra_styles_xml: Vec<String>,
    /// Optional `<hh:memoProperties ...>...</hh:memoProperties>` block to insert when absent.
    pub memo_properties_xml: Option<String>,
    /// New `<hh:trackChange .../>` XML elements.
    pub extra_track_changes_xml: Vec<String>,
    /// New `<hh:trackChangeAuthor .../>` XML elements.
    pub extra_track_change_authors_xml: Vec<String>,
}

impl HwpxHeaderPatch {
    pub(crate) fn is_empty(&self) -> bool {
        self.extra_fonts.is_empty()
            && self.extra_border_fills_xml.is_empty()
            && self.extra_char_prs_xml.is_empty()
            && self.extra_para_prs_xml.is_empty()
            && self.extra_styles_xml.is_empty()
            && self.memo_properties_xml.is_none()
            && self.extra_track_changes_xml.is_empty()
            && self.extra_track_change_authors_xml.is_empty()
    }
}

/// Updates an attribute `attr="old_num"` inside `tag_open` by adding `delta`.
fn bump_count_attr(tag_open: &str, attr_name: &str, delta: usize) -> String {
    let needle = format!("{attr_name}=\"");
    let Some(start) = tag_open.find(&needle) else {
        return tag_open.to_string();
    };
    let val_start = start + needle.len();
    let Some(rel_end) = tag_open[val_start..].find('"') else {
        return tag_open.to_string();
    };
    let val_end = val_start + rel_end;
    let Ok(cur) = tag_open[val_start..val_end].trim().parse::<usize>() else {
        return tag_open.to_string();
    };
    let next = cur.saturating_add(delta);
    let mut out = String::with_capacity(tag_open.len() + 8);
    out.push_str(&tag_open[..val_start]);
    let _ = write!(out, "{next}");
    out.push_str(&tag_open[val_end..]);
    out
}

/// Appends `items_xml` before `</{tag}>` and bumps `itemCnt` on `<{tag} ...>`.
/// If `<{tag}` is not present in `xml`, creates `<{tag} itemCnt="N">...</{tag}>` before `</hh:refList>`.
fn append_to_ref_list_container(xml: &mut String, tag: &str, items_xml: &[String]) {
    if items_xml.is_empty() {
        return;
    }
    let joined: String = items_xml.iter().map(String::as_str).collect();
    let open_prefix = format!("<{tag}");
    let close_tag = format!("</{tag}>");
    if let (Some(open_pos), Some(close_pos)) = (xml.find(&open_prefix), xml.find(&close_tag)) {
        if open_pos < close_pos {
            if let Some(gt_rel) = xml[open_pos..close_pos].find('>') {
                let open_end = open_pos + gt_rel + 1;
                let bumped = bump_count_attr(&xml[open_pos..open_end], "itemCnt", items_xml.len());
                let mut rebuilt = String::with_capacity(xml.len() + joined.len() + 16);
                rebuilt.push_str(&xml[..open_pos]);
                rebuilt.push_str(&bumped);
                rebuilt.push_str(&xml[open_end..close_pos]);
                rebuilt.push_str(&joined);
                rebuilt.push_str(&xml[close_pos..]);
                *xml = rebuilt;
                return;
            }
        }
    }
    if let Some(ref_close) = xml.find("</hh:refList>") {
        let block = format!("<{tag} itemCnt=\"{}\">{joined}</{tag}>", items_xml.len());
        xml.insert_str(ref_close, &block);
    }
}

/// Appends newly introduced font faces to every `<hh:fontface ...>...</hh:fontface>` in `xml`.
fn append_fonts_to_header(xml: &mut String, extra_fonts: &[(usize, String)]) {
    if extra_fonts.is_empty() {
        return;
    }
    let mut font_tags = String::new();
    for (id, face) in extra_fonts {
        let _ = write!(
            font_tags,
            "<hh:font id=\"{id}\" face=\"{}\" type=\"TTF\" isEmbedded=\"0\"/>",
            XmlSanitizer::escape(face)
        );
    }
    let mut out = String::with_capacity(xml.len() + font_tags.len() * 7 + 64);
    let mut cursor = 0usize;
    while let Some(rel_open) = xml[cursor..].find("<hh:fontface") {
        let open_pos = cursor + rel_open;
        let Some(rel_close) = xml[open_pos..].find("</hh:fontface>") else {
            break;
        };
        let close_pos = open_pos + rel_close;
        let Some(gt_rel) = xml[open_pos..close_pos].find('>') else {
            break;
        };
        let open_end = open_pos + gt_rel + 1;
        out.push_str(&xml[cursor..open_pos]);
        out.push_str(&bump_count_attr(
            &xml[open_pos..open_end],
            "fontCnt",
            extra_fonts.len(),
        ));
        out.push_str(&xml[open_end..close_pos]);
        out.push_str(&font_tags);
        out.push_str("</hh:fontface>");
        cursor = close_pos + "</hh:fontface>".len();
    }
    out.push_str(&xml[cursor..]);
    *xml = out;
}

/// Splices newly allocated shape/memo/track-change definitions into a preserved `Contents/header.xml`
/// without altering any untouched original definition bytes.
pub(crate) fn patch_header_xml(
    original_header: &str,
    patch: &HwpxHeaderPatch,
) -> Result<String, ConsorsOfficeError> {
    if patch.is_empty() {
        return Ok(original_header.to_string());
    }
    let mut xml = original_header.to_string();
    append_fonts_to_header(&mut xml, &patch.extra_fonts);
    append_to_ref_list_container(&mut xml, "hh:borderFills", &patch.extra_border_fills_xml);
    append_to_ref_list_container(&mut xml, "hh:charProperties", &patch.extra_char_prs_xml);
    append_to_ref_list_container(&mut xml, "hh:paraProperties", &patch.extra_para_prs_xml);
    append_to_ref_list_container(&mut xml, "hh:styles", &patch.extra_styles_xml);
    if let Some(ref memo_xml) = patch.memo_properties_xml {
        if !xml.contains("<hh:memoProperties") {
            if let Some(ref_close) = xml.find("</hh:refList>") {
                xml.insert_str(ref_close, memo_xml);
            }
        }
    }
    append_to_ref_list_container(&mut xml, "hh:trackChanges", &patch.extra_track_changes_xml);
    append_to_ref_list_container(
        &mut xml,
        "hh:trackChangeAuthors",
        &patch.extra_track_change_authors_xml,
    );
    XmlSanitizer::validate_safe_xml(&xml)?;
    Ok(xml)
}
