//! KS X 6101 (OWPML) HWPX container codec for `.hwpx` and `.hwtx` under `hwp_engine`.
//!
//! The writer stores `mimetype` first (uncompressed), lists every part in both
//! `META-INF/manifest.xml` and `Contents/content.hpf`, writes a populated `header.xml`
//! (fonts, character/paragraph shapes, styles), `version.xml`, and `settings.xml`, places
//! `hp:secPr` in the first paragraph of `section0.xml`, references shape IDs from every paragraph
//! and run, and wraps tables as `hp:p > hp:run > hp:tbl` with `hp:tc > hp:subList > hp:p` cells.
//! Document metadata (template flag, issuing agency, approval lines) lives in OPF `opf:meta`.
use std::collections::{HashMap, HashSet, VecDeque};
use std::fmt::Write;

use super::hwpx_parts::{
    char_pr_xml, custom_border_fill_xml, header_xml, header_xml_with_review, hwpx_col_ctrl_xml,
    manifest_xml, para_pr_xml, section_properties_xml, style_xml, text_width,
    track_change_author_xml, track_change_xml, HwpxCharShape, HwpxParaShape, HwpxStyle,
    HwpxTrackChangeAuthor, HwpxTrackChangeEntry, CELL_HEIGHT, CONTAINER_XML, DEFAULT_CHAR_HEIGHT,
    DEFAULT_FONT_FACE, DEFAULT_LINE_SPACING, HEADING_BULLET, HEADING_NONE, HEADING_NUMBER,
    HEADING_OUTLINE, HWPUNIT_PER_TWIP, LIST_LEFT_MARGIN, MAX_HWPX_BORDER_FILLS,
    MEMO_PROPERTIES_XML, NS_CORE, NS_PARAGRAPH, NS_SECTION, SETTINGS_XML, VERSION_XML,
};
pub(crate) use super::hwpx_unpack::section_xml;
use crate::bytes_hash::{hash_bytes, random_seed};
use crate::doc_engine::docx_write_helpers::slice_cell_links;
use crate::hwpx_patcher::{
    hwpx_block_fingerprint, hwpx_page_frame_fingerprint, patch_header_xml, HwpxHeaderPatch,
    HwpxPreservedPackage,
};
use crate::office_codecs::checked_part;
use crate::rich_char_spacing::MAX_SPACING_PERCENT;
use crate::rich_document::{
    frame_paragraph, safe_link_target, RichAlignment, RichBinding, RichBlock, RichColumns,
    RichDocGrid, RichDocument, RichField, RichPageMargins, RichPaper, RichParagraph,
    RichTextDirection,
};
use crate::rich_image::{check_document_images, RichImage};
use crate::rich_image_writers::hwpx_picture_run;
use crate::rich_link_writers::{external_link_groups, hwpx_link_begin, hwpx_link_end};
use crate::rich_list_writers::{
    hwpx_numberings_xml, hwpx_ordered_run_ids, list_kind_of, plan_lists, HWPX_MAX_LIST_LEVEL,
};
use crate::rich_notes::{
    is_deleted_run, RichComment, RichNoteKind, RichRevision, RichRevisionKind, MAX_AUTHOR_BYTES,
    MAX_DATE_BYTES, MAX_NOTE_TEXT_BYTES, MAX_REVISIONS_PER_DOCUMENT,
};
use crate::rich_page_frame::{
    hwpx_frame_control_typed, hwpx_number_control, hwpx_page_hiding_control,
};
use crate::rich_table::{CellSpan, RichTable, TableCellLink};
use crate::rich_table_style::{
    next_cell_style, slice_cell_images, CellFill, TableBorderEdge, TableBorderKind,
    TableCellBorders,
};
use crate::rich_word_blocks::{
    is_reserved_style_name, RichBorderLine, RichBorderStyle, RichParagraphWord, RichStyleDef,
    MAX_CUSTOM_STYLES,
};
use crate::rtf_xml_helpers::{
    extract_attr, extract_attr_from_fragment, extract_tag_bodies, extract_tags_with_attrs,
};
use crate::text_limits::truncate_utf8;
use crate::{ConsorsOfficeError, RichImageFormat, XmlSanitizer, ZipArchiveCodec};

/// OPF metadata entry marking a document as a template (`.hwtx`).
pub const HWPX_TEMPLATE_META_MARKER: &str =
    "<opf:meta name=\"isTemplate\" content=\"text\">1</opf:meta>";

const HWPX_MEDIA_DIR: &str = "BinData";
const HWPX_BIBLIOGRAPHY_PATH: &str = "Contents/eo-bibliography.xml";
const META_AGENCY: &str = "officialAgency";
const META_APPROVAL: &str = "approvalLines";

#[derive(Default)]
struct HwpxExtras {
    bibliography_xml: Option<String>,
    generated_blocks_meta: Option<String>,
}

struct HwpxMediaEntry {
    item_id: String,
    path: String,
    bytes: Vec<u8>,
    format: RichImageFormat,
}

struct HwpxMediaRef {
    ordinal: usize,
    item_id: String,
}

/// Collision-free HWPX media allocator shared by body images and table cell images.
///
/// Accounts for preserved `original_hpf_items` and `auxiliary_parts` so newly added pictures
/// never reuse an existing OPF item ID or `BinData/*` ZIP path.
struct HwpxMediaBag {
    entries: Vec<HwpxMediaEntry>,
    by_hash: HashMap<(usize, u64), Vec<usize>>,
    used_ids: HashSet<String>,
    used_paths: HashSet<String>,
    next_num: usize,
    seed: u64,
    references: usize,
}

impl HwpxMediaBag {
    fn new() -> Self {
        Self {
            entries: Vec::new(),
            by_hash: HashMap::new(),
            used_ids: HashSet::new(),
            used_paths: HashSet::new(),
            next_num: 1,
            seed: random_seed(),
            references: 0,
        }
    }

    fn bump_image_num(token: &str, next_num: &mut usize) {
        let base = token.rsplit('/').next().unwrap_or(token);
        let stem = base.split('.').next().unwrap_or(base);
        if let Some(num) = stem
            .strip_prefix("image")
            .and_then(|digits| digits.parse::<usize>().ok())
        {
            *next_num = (*next_num).max(num.saturating_add(1));
        }
    }

    fn from_preserved(preserved: Option<&HwpxPreservedPackage>) -> Self {
        let mut bag = Self::new();
        if let Some(pkg) = preserved {
            for item in &pkg.original_hpf_items {
                bag.used_ids.insert(item.id.clone());
                bag.used_paths.insert(item.href.clone());
                Self::bump_image_num(&item.id, &mut bag.next_num);
                Self::bump_image_num(&item.href, &mut bag.next_num);
            }
            for (path, _) in &pkg.auxiliary_parts {
                bag.used_paths.insert(path.clone());
                Self::bump_image_num(path, &mut bag.next_num);
            }
            bag.references = pkg.original_hpf_items.len();
        }
        bag
    }

    fn add(&mut self, dir: &str, img: &RichImage) -> HwpxMediaRef {
        self.references = self.references.saturating_add(1);
        let ordinal = self.references;
        let bytes = img.bytes();
        let key = (bytes.len(), hash_bytes(bytes, self.seed));
        let known = self
            .by_hash
            .get(&key)
            .and_then(|cands| cands.iter().find(|&&at| self.entries[at].bytes == bytes));
        if let Some(&at) = known {
            return HwpxMediaRef {
                ordinal,
                item_id: self.entries[at].item_id.clone(),
            };
        }
        let ext = img.format().extension();
        let (item_id, path) = loop {
            let k = self.next_num;
            self.next_num = self.next_num.saturating_add(1);
            let candidate_id = format!("image{k}");
            let candidate_path = format!("{dir}/image{k}.{ext}");
            if !self.used_ids.contains(&candidate_id) && !self.used_paths.contains(&candidate_path)
            {
                break (candidate_id, candidate_path);
            }
        };
        self.used_ids.insert(item_id.clone());
        self.used_paths.insert(path.clone());
        let idx = self.entries.len();
        self.by_hash.entry(key).or_default().push(idx);
        self.entries.push(HwpxMediaEntry {
            item_id: item_id.clone(),
            path,
            bytes: bytes.to_vec(),
            format: img.format(),
        });
        HwpxMediaRef { ordinal, item_id }
    }

    fn into_entries(self) -> Vec<(String, Vec<u8>)> {
        self.entries
            .into_iter()
            .map(|e| (e.path, e.bytes))
            .collect()
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HwpxPayload {
    pub title: String,
    pub is_template: bool,
    pub official_agency: Option<String>,
    pub approval_lines: Vec<String>,
    pub paragraphs: Vec<String>,
    pub tables: Vec<Vec<Vec<String>>>,
}

/// The shape tables of `header.xml` (fonts, character and paragraph shapes, styles, memos,
/// track changes) and the paragraph writer that fills them.
struct ShapeTables {
    char_shapes: Vec<HwpxCharShape>,
    char_map: HashMap<HwpxCharShape, usize>,
    char_id_offset: usize,
    para_shapes: Vec<HwpxParaShape>,
    para_map: HashMap<HwpxParaShape, usize>,
    para_id_offset: usize,
    styles: Vec<HwpxStyle>,
    updated_styles: Vec<(usize, HwpxStyle)>,
    style_map: HashMap<u8, usize>,
    custom_style_map: HashMap<String, usize>,
    style_id_offset: usize,
    fonts: Vec<String>,
    font_map: HashMap<String, usize>,
    font_id_offset: usize,
    border_fills: Vec<(CellFill, TableCellBorders)>,
    border_fill_map: HashMap<(CellFill, TableCellBorders), u32>,
    border_fill_id_offset: u32,
    next_field_id: u32,
    file_text: String,
    notes_by_key: HashMap<(RichNoteKind, u32), String>,
    comments_by_id: HashMap<u32, RichComment>,
    has_memos: bool,
    track_changes: Vec<HwpxTrackChangeEntry>,
    track_change_map: HashMap<(u32, bool, String, String), u32>,
    used_tc_ids: HashSet<u32>,
    next_tc_id: u32,
    tc_id_offset: u32,
    track_change_authors: Vec<HwpxTrackChangeAuthor>,
    track_change_author_map: HashMap<String, u32>,
    tc_author_id_offset: u32,
}

fn hwpx_align_token(align: Option<RichAlignment>) -> Option<&'static str> {
    match align {
        None => None,
        Some(RichAlignment::Left) => Some("LEFT"),
        Some(RichAlignment::Center) => Some("CENTER"),
        Some(RichAlignment::Right) => Some("RIGHT"),
        Some(RichAlignment::Justify) => Some("JUSTIFY"),
        Some(RichAlignment::Distribute) => Some("DISTRIBUTE"),
    }
}

fn para_border_edge(line: Option<&RichBorderLine>) -> (TableBorderEdge, u32) {
    let Some(line) = line.and_then(|l| l.clone().checked()) else {
        return (TableBorderEdge::NONE, 0);
    };
    let rgb = line.color.as_deref().and_then(hex_rgb).unwrap_or(0);
    let kind = match line.style {
        RichBorderStyle::Double => TableBorderKind::Double,
        RichBorderStyle::Dashed => TableBorderKind::Dashed,
        RichBorderStyle::Dotted => TableBorderKind::Dotted,
        RichBorderStyle::Single => {
            if line.eighths >= 8 {
                TableBorderKind::Thick
            } else {
                TableBorderKind::Thin
            }
        }
    };
    (
        TableBorderEdge::new(kind, rgb),
        u32::from(line.space_pt) * 100,
    )
}

fn para_border_fill(w: &RichParagraphWord) -> Option<(CellFill, TableCellBorders, [u32; 4])> {
    let fill = w
        .shading
        .as_deref()
        .and_then(CellFill::from_hex)
        .unwrap_or_else(CellFill::none);
    let bdr = w.borders.as_ref().filter(|b| !b.is_empty());
    if fill.is_none() && bdr.is_none() {
        return None;
    }
    let (left, ol) = para_border_edge(bdr.and_then(|b| b.left.as_ref()));
    let (right, or) = para_border_edge(bdr.and_then(|b| b.right.as_ref()));
    let (top, ot) = para_border_edge(bdr.and_then(|b| b.top.as_ref()));
    let (bottom, ob) = para_border_edge(bdr.and_then(|b| b.bottom.as_ref()));
    Some((
        fill,
        TableCellBorders {
            top,
            right,
            bottom,
            left,
        },
        [ol, or, ot, ob],
    ))
}

fn clean_control_chars(raw: &str, max_bytes: usize) -> String {
    let cleaned: String = raw.chars().filter(|c| !c.is_control()).collect();
    truncate_utf8(&cleaned, max_bytes)
}

fn hwpx_memo_begin(field_id: u32, comment: &RichComment, next_para_id: &mut u32) -> String {
    let author = XmlSanitizer::escape(&clean_control_chars(&comment.author, MAX_AUTHOR_BYTES));
    let date = XmlSanitizer::escape(&clean_control_chars(&comment.date, MAX_DATE_BYTES));
    let mut paras = String::new();
    for line in comment.text.split('\n') {
        let pid = *next_para_id;
        *next_para_id = next_para_id.saturating_add(1);
        let safe_line = clean_control_chars(line, MAX_NOTE_TEXT_BYTES);
        let _ = write!(
            paras,
            "<hp:p id=\"{pid}\" paraPrIDRef=\"0\" styleIDRef=\"0\" pageBreak=\"0\" columnBreak=\"0\" merged=\"0\"><hp:run charPrIDRef=\"0\"><hp:t>{}</hp:t></hp:run></hp:p>",
            XmlSanitizer::escape(&safe_line)
        );
    }
    format!(
        concat!(
            "<hp:run charPrIDRef=\"0\"><hp:ctrl>",
            "<hp:fieldBegin id=\"{fid}\" type=\"MEMO\" name=\"\" editable=\"0\" dirty=\"0\" zorder=\"-1\" fieldid=\"{cid}\">",
            "<hp:parameters cnt=\"4\" name=\"\">",
            "<hp:stringParam name=\"Author\">{author}</hp:stringParam>",
            "<hp:stringParam name=\"CreateDateTime\">{date}</hp:stringParam>",
            "<hp:integerParam name=\"Number\">{cid}</hp:integerParam>",
            "<hp:stringParam name=\"MemoShapeIDRef\">1</hp:stringParam>",
            "</hp:parameters>",
            "<hp:subList id=\"\" textDirection=\"HORIZONTAL\" lineWrap=\"BREAK\" vertAlign=\"TOP\" ",
            "linkListIDRef=\"0\" linkListNextIDRef=\"0\" textWidth=\"0\" textHeight=\"0\" ",
            "hasTextRef=\"0\" hasNumRef=\"0\">{paras}</hp:subList>",
            "</hp:fieldBegin></hp:ctrl></hp:run>"
        ),
        fid = field_id,
        cid = comment.id,
        author = author,
        date = date,
        paras = paras,
    )
}

fn hwpx_tc_begin(mark_id: u32, tc_id: u32) -> String {
    format!(
        "<hp:run charPrIDRef=\"0\"><hp:ctrl><hp:trackChangeBegin id=\"{mark_id}\" TcId=\"{tc_id}\" paraend=\"0\"/></hp:ctrl></hp:run>"
    )
}

fn hwpx_tc_end(mark_id: u32, tc_id: u32) -> String {
    format!(
        "<hp:run charPrIDRef=\"0\"><hp:ctrl><hp:trackChangeEnd id=\"{mark_id}\" TcId=\"{tc_id}\"/></hp:ctrl></hp:run>"
    )
}

fn hwpx_spacing_percent(run: &crate::RichRun, base_height: u32) -> i8 {
    let size = run
        .size_half_pt
        .or_else(|| u16::try_from(base_height / 50).ok());
    let permille = run
        .letter_spacing_twips
        .map_or(0, |t| crate::rich_char_spacing::to_permille(t, size));
    let percent = (permille + permille.signum() * 5) / 10;
    percent.clamp(-MAX_SPACING_PERCENT, MAX_SPACING_PERCENT) as i8
}

fn hex_rgb(hex: &str) -> Option<u32> {
    u32::from_str_radix(hex, 16).ok()
}

/// Index of `item` in `table` offset by `id_offset`, added when it is new.
fn intern_with_offset<T: Eq + std::hash::Hash + Copy>(
    table: &mut Vec<T>,
    map: &mut HashMap<T, usize>,
    id_offset: usize,
    item: T,
) -> usize {
    if let Some(&id) = map.get(&item) {
        return id;
    }
    let id = id_offset + table.len();
    table.push(item);
    map.insert(item, id);
    id
}

impl ShapeTables {
    fn new() -> Self {
        Self {
            char_shapes: vec![HwpxCharShape::default()],
            char_map: HashMap::from([(HwpxCharShape::default(), 0)]),
            char_id_offset: 0,
            para_shapes: vec![HwpxParaShape::default()],
            para_map: HashMap::from([(HwpxParaShape::default(), 0)]),
            para_id_offset: 0,
            styles: Vec::new(),
            updated_styles: Vec::new(),
            style_map: HashMap::new(),
            custom_style_map: HashMap::new(),
            style_id_offset: 1,
            fonts: Vec::new(),
            font_map: HashMap::new(),
            font_id_offset: 1,
            border_fills: Vec::new(),
            border_fill_map: HashMap::new(),
            border_fill_id_offset: 3,
            next_field_id: 0,
            file_text: String::new(),
            notes_by_key: HashMap::new(),
            comments_by_id: HashMap::new(),
            has_memos: false,
            track_changes: Vec::new(),
            track_change_map: HashMap::new(),
            used_tc_ids: HashSet::new(),
            next_tc_id: 1,
            tc_id_offset: 0,
            track_change_authors: Vec::new(),
            track_change_author_map: HashMap::new(),
            tc_author_id_offset: 0,
        }
    }

    fn from_preserved(pkg: &HwpxPreservedPackage) -> Self {
        let h = pkg.header_ids;
        Self {
            char_shapes: Vec::new(),
            char_map: HashMap::new(),
            char_id_offset: h.max_char_pr_id.saturating_add(1),
            para_shapes: Vec::new(),
            para_map: HashMap::new(),
            para_id_offset: h.max_para_pr_id.saturating_add(1),
            styles: Vec::new(),
            updated_styles: Vec::new(),
            style_map: HashMap::new(),
            custom_style_map: HashMap::new(),
            style_id_offset: h.max_style_id.saturating_add(1),
            fonts: Vec::new(),
            font_map: HashMap::new(),
            font_id_offset: h.max_font_id.saturating_add(1),
            border_fills: Vec::new(),
            border_fill_map: HashMap::new(),
            border_fill_id_offset: h.max_border_fill_id.saturating_add(1),
            next_field_id: pkg.max_field_id,
            file_text: String::new(),
            notes_by_key: HashMap::new(),
            comments_by_id: HashMap::new(),
            has_memos: false,
            track_changes: Vec::new(),
            track_change_map: HashMap::new(),
            used_tc_ids: HashSet::new(),
            next_tc_id: h.max_tc_id.saturating_add(1),
            tc_id_offset: h.max_tc_id,
            track_change_authors: Vec::new(),
            track_change_author_map: HashMap::new(),
            tc_author_id_offset: h.max_tc_author_id,
        }
    }

    fn to_header_patch(&self, pkg: &HwpxPreservedPackage) -> HwpxHeaderPatch {
        let extra_fonts = self
            .fonts
            .iter()
            .enumerate()
            .map(|(i, face)| (self.font_id_offset + i, face.clone()))
            .collect();
        let extra_border_fills_xml = self
            .border_fills
            .iter()
            .enumerate()
            .map(|(i, &(fill, borders))| {
                custom_border_fill_xml(self.border_fill_id_offset as usize + i, fill, borders)
            })
            .collect();
        let extra_char_prs_xml = self
            .char_shapes
            .iter()
            .enumerate()
            .map(|(i, s)| char_pr_xml(self.char_id_offset + i, s))
            .collect();
        let extra_para_prs_xml = self
            .para_shapes
            .iter()
            .enumerate()
            .map(|(i, s)| para_pr_xml(self.para_id_offset + i, s))
            .collect();
        let extra_styles_xml = self
            .styles
            .iter()
            .enumerate()
            .map(|(i, s)| style_xml(self.style_id_offset + i, s))
            .collect();
        let updated_styles_xml = self
            .updated_styles
            .iter()
            .map(|(id, s)| (*id, style_xml(*id, s)))
            .collect();
        let memo_properties_xml = (self.has_memos && !pkg.header_ids.has_memo_properties)
            .then(|| MEMO_PROPERTIES_XML.to_string());
        let extra_track_changes_xml = self.track_changes.iter().map(track_change_xml).collect();
        let extra_track_change_authors_xml = self
            .track_change_authors
            .iter()
            .map(track_change_author_xml)
            .collect();
        HwpxHeaderPatch {
            extra_fonts,
            extra_border_fills_xml,
            extra_char_prs_xml,
            extra_para_prs_xml,
            extra_styles_xml,
            updated_styles_xml,
            memo_properties_xml,
            extra_track_changes_xml,
            extra_track_change_authors_xml,
        }
    }

    fn border_fill_id(
        &mut self,
        fill: CellFill,
        borders: TableCellBorders,
    ) -> Result<u32, ConsorsOfficeError> {
        if fill.is_none() && borders.is_unspecified() {
            return Ok(2);
        }
        if let Some(&id) = self.border_fill_map.get(&(fill, borders)) {
            return Ok(id);
        }
        if self.border_fills.len() + 2 >= MAX_HWPX_BORDER_FILLS {
            return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                "HWPX 테두리·배경 정의 수가 한도({MAX_HWPX_BORDER_FILLS})를 초과했습니다."
            )));
        }
        let id = self
            .border_fill_id_offset
            .saturating_add(self.border_fills.len() as u32);
        self.border_fills.push((fill, borders));
        self.border_fill_map.insert((fill, borders), id);
        Ok(id)
    }

    /// Index (0 is the default face) of a font name.
    fn font_index(&mut self, name: &str) -> usize {
        if name == DEFAULT_FONT_FACE {
            return 0;
        }
        if let Some(&idx) = self.font_map.get(name) {
            return idx;
        }
        let id = self.font_id_offset + self.fonts.len();
        self.fonts.push(name.to_string());
        self.font_map.insert(name.to_string(), id);
        id
    }

    fn intern_char(&mut self, shape: HwpxCharShape) -> usize {
        intern_with_offset(
            &mut self.char_shapes,
            &mut self.char_map,
            self.char_id_offset,
            shape,
        )
    }

    fn intern_para(&mut self, shape: HwpxParaShape) -> usize {
        intern_with_offset(
            &mut self.para_shapes,
            &mut self.para_map,
            self.para_id_offset,
            shape,
        )
    }

    fn build_custom_style(&mut self, def: &RichStyleDef) -> HwpxStyle {
        let font = def.font.as_deref().map_or(0, |f| self.font_index(f));
        let char_shape = HwpxCharShape {
            bold: def.bold,
            italic: def.italic,
            underline: def.underline,
            height: def
                .size_half_pt
                .map_or(DEFAULT_CHAR_HEIGHT, |s| u32::from(s) * 50),
            font,
            font_east: font,
            text_color: def.color.as_deref().and_then(hex_rgb),
            ..HwpxCharShape::default()
        };
        let para_shape = HwpxParaShape {
            align: hwpx_align_token(def.alignment),
            left_margin: def
                .left_indent_twips
                .map_or(0, |t| t.saturating_mul(HWPUNIT_PER_TWIP)),
            intent: def
                .first_line_indent_twips
                .map_or(0, |t| t.saturating_mul(HWPUNIT_PER_TWIP as i32)),
            prev_margin: def
                .space_before_twips
                .map_or(0, |t| t.saturating_mul(HWPUNIT_PER_TWIP)),
            next_margin: def
                .space_after_twips
                .map_or(0, |t| t.saturating_mul(HWPUNIT_PER_TWIP)),
            line_spacing: def.line_spacing.unwrap_or(DEFAULT_LINE_SPACING),
            ..HwpxParaShape::default()
        };
        let char_pr = self.intern_char(char_shape);
        let para_pr = self.intern_para(para_shape);
        HwpxStyle {
            name: def.name.clone(),
            eng_name: def.name.clone(),
            para_pr,
            char_pr,
        }
    }

    /// Registers custom user styles (`doc.styles`) into `<hh:styles>` with their own `paraPr` & `charPr`.
    fn register_custom_styles(&mut self, styles: &[RichStyleDef]) {
        for raw in styles.iter().take(MAX_CUSTOM_STYLES) {
            let Some(def) = raw.clone().checked() else {
                continue;
            };
            if def.name == "바탕글"
                || is_reserved_style_name(&def.name)
                || self.custom_style_map.contains_key(&def.name)
            {
                continue;
            }
            let style = self.build_custom_style(&def);
            let style_id = self.style_id_offset + self.styles.len();
            self.styles.push(style);
            self.custom_style_map.insert(def.name, style_id);
        }
    }

    /// Synchronizes `doc.styles` against preserved header styles during surgical patching:
    /// maps unchanged styles to their original `styleIDRef`, patches modified styles in place,
    /// and appends newly added styles with fresh IDs.
    fn sync_preserved_custom_styles(
        &mut self,
        styles: &[RichStyleDef],
        preserved: &[(usize, RichStyleDef)],
    ) {
        let preserved_by_name: HashMap<&str, (usize, &RichStyleDef)> = preserved
            .iter()
            .map(|(id, def)| (def.name.as_str(), (*id, def)))
            .collect();
        for raw in styles.iter().take(MAX_CUSTOM_STYLES) {
            let Some(def) = raw.clone().checked() else {
                continue;
            };
            if def.name == "바탕글"
                || is_reserved_style_name(&def.name)
                || self.custom_style_map.contains_key(&def.name)
            {
                continue;
            }
            if let Some(&(orig_sid, orig_def)) = preserved_by_name.get(def.name.as_str()) {
                self.custom_style_map.insert(def.name.clone(), orig_sid);
                if orig_def.clone().checked().as_ref() != Some(&def) {
                    let style = self.build_custom_style(&def);
                    self.updated_styles.push((orig_sid, style));
                }
            } else {
                let style = self.build_custom_style(&def);
                let style_id = self.style_id_offset + self.styles.len();
                self.styles.push(style);
                self.custom_style_map.insert(def.name, style_id);
            }
        }
    }

    fn intern_track_change(&mut self, rev: &RichRevision) -> Option<u32> {
        let is_delete = rev.kind == RichRevisionKind::Delete;
        let author = clean_control_chars(&rev.author, MAX_AUTHOR_BYTES);
        let date = clean_control_chars(&rev.date, MAX_DATE_BYTES);
        let key = (rev.id, is_delete, author.clone(), date.clone());
        if let Some(&tc_id) = self.track_change_map.get(&key) {
            return Some(tc_id);
        }
        if self.track_changes.len() >= MAX_REVISIONS_PER_DOCUMENT {
            return None;
        }
        let author_id = if let Some(&aid) = self.track_change_author_map.get(&author) {
            aid
        } else {
            let aid = self
                .tc_author_id_offset
                .saturating_add(self.track_change_authors.len() as u32)
                .saturating_add(1);
            self.track_change_authors.push(HwpxTrackChangeAuthor {
                id: aid,
                name: author.clone(),
            });
            self.track_change_author_map.insert(author, aid);
            aid
        };
        let tc_id =
            if rev.id >= 1 && rev.id > self.tc_id_offset && !self.used_tc_ids.contains(&rev.id) {
                rev.id
            } else {
                while self.used_tc_ids.contains(&self.next_tc_id) || self.next_tc_id == 0 {
                    self.next_tc_id = self.next_tc_id.saturating_add(1);
                }
                let id = self.next_tc_id;
                self.next_tc_id = self.next_tc_id.saturating_add(1);
                id
            };
        self.used_tc_ids.insert(tc_id);
        self.track_changes.push(HwpxTrackChangeEntry {
            id: tc_id,
            is_delete,
            date,
            author_id,
        });
        self.track_change_map.insert(key, tc_id);
        Some(tc_id)
    }

    fn write_paragraph(
        &mut self,
        sec: &mut SectionWriter,
        p: &RichParagraph,
        ordered_run_id: Option<u32>,
    ) -> Result<(), ConsorsOfficeError> {
        let level = if (1..=6).contains(&p.heading_level) {
            p.heading_level
        } else {
            0
        };
        let list_kind = list_kind_of(p);
        let list_lvl = if list_kind.is_some() {
            p.list_level.min(HWPX_MAX_LIST_LEVEL)
        } else {
            0
        };
        let (heading_type, heading_id_ref, checked) = match list_kind {
            Some(crate::RichListKind::Bullet) => {
                (HEADING_BULLET, u32::from(list_lvl % 3) + 1, false)
            }
            Some(crate::RichListKind::Task) => (
                HEADING_BULLET,
                crate::rich_list_writers::HWPX_TASK_BULLET_ID,
                p.task_checked,
            ),
            Some(crate::RichListKind::Ordered) => {
                (HEADING_NUMBER, ordered_run_id.unwrap_or(1).max(1), false)
            }
            None if level > 0 => (HEADING_OUTLINE, 0, false),
            None => (HEADING_NONE, 0, false),
        };
        let heading_level = if list_kind.is_none() && level > 0 {
            level - 1
        } else {
            list_lvl
        };
        let (border_fill_id, border_offsets) = match para_border_fill(&p.word) {
            Some((fill, borders, offsets)) => (self.border_fill_id(fill, borders)?, offsets),
            None => (1, [0; 4]),
        };
        let para = HwpxParaShape {
            align: hwpx_align_token(p.alignment),
            heading_type,
            heading_id_ref,
            heading_level,
            checked,
            left_margin: p
                .left_indent_twips
                .map(|t| t.saturating_mul(HWPUNIT_PER_TWIP))
                .unwrap_or(if list_kind.is_some() {
                    LIST_LEFT_MARGIN * (u32::from(list_lvl) + 1)
                } else {
                    0
                }),
            right_margin: p
                .right_indent_twips
                .map_or(0, |t| t.saturating_mul(HWPUNIT_PER_TWIP)),
            intent: p
                .first_line_indent_twips
                .map_or(0, |t| t.saturating_mul(HWPUNIT_PER_TWIP as i32)),
            prev_margin: p
                .space_before_twips
                .map_or(0, |t| t.saturating_mul(HWPUNIT_PER_TWIP)),
            next_margin: p
                .space_after_twips
                .map_or(0, |t| t.saturating_mul(HWPUNIT_PER_TWIP)),
            line_spacing: p.line_spacing.unwrap_or(DEFAULT_LINE_SPACING),
            border_fill_id,
            border_offsets,
        };
        let para_pr = self.intern_para(para);
        let base = HwpxCharShape {
            bold: level > 0,
            height: [1600, 1400, 1300, 1200, 1100, 1000]
                .get(usize::from(level).wrapping_sub(1))
                .copied()
                .unwrap_or(DEFAULT_CHAR_HEIGHT),
            ..HwpxCharShape::default()
        };
        let style = if level > 0 {
            let char_pr = self.intern_char(base);
            if let Some(&sid) = self.style_map.get(&level) {
                sid
            } else {
                let sid = self.style_id_offset + self.styles.len();
                self.styles.push(HwpxStyle {
                    name: format!("개요 {level}"),
                    eng_name: format!("Outline {level}"),
                    para_pr,
                    char_pr,
                });
                self.style_map.insert(level, sid);
                sid
            }
        } else {
            p.word
                .style_name
                .as_deref()
                .and_then(|name| self.custom_style_map.get(name).copied())
                .unwrap_or_default()
        };
        sec.open_paragraph_with_cols(para_pr, style, p.columns);

        let groups = external_link_groups(&p.runs);
        let mut wrote_visible_run = false;
        if groups.is_empty() {
            let char_pr = self.intern_char(base);
            sec.run(char_pr, "");
            wrote_visible_run = true;
        }

        // Strict LIFO nesting: link (outer) -> memo (middle) -> revision (inner).
        let mut active_link: Option<(&str, u32)> = None;
        let mut active_memo: Option<(u32, u32)> = None;
        let mut active_tc: Option<(u32, u32)> = None;
        let mut open_bookmarks: Vec<(String, u32)> = Vec::new();

        for (group_link, group) in groups {
            for run in group {
                let deleted = is_deleted_run(run);
                let want_link = if deleted { None } else { group_link };
                let want_memo = run
                    .comment_id
                    .filter(|cid| self.comments_by_id.contains_key(cid));
                let want_tc = run
                    .revision
                    .as_ref()
                    .and_then(|rev| self.intern_track_change(rev));

                let link_changed = active_link.map(|(u, _)| u) != want_link;
                let memo_changed = link_changed || active_memo.map(|(c, _)| c) != want_memo;
                let tc_changed = memo_changed || active_tc.map(|(t, _)| t) != want_tc;

                if tc_changed {
                    if let Some((tc_id, mark_id)) = active_tc.take() {
                        sec.xml.push_str(&hwpx_tc_end(mark_id, tc_id));
                    }
                }
                if memo_changed {
                    if let Some((_, fid)) = active_memo.take() {
                        sec.xml
                            .push_str(&crate::rich_word_codec::hwpx_field_end(fid));
                    }
                }
                if link_changed {
                    if let Some((_, fid)) = active_link.take() {
                        sec.xml.push_str(&hwpx_link_end(fid));
                    }
                }

                if let Some(url) = want_link {
                    if active_link.is_none() {
                        self.next_field_id = self.next_field_id.saturating_add(1);
                        let fid = self.next_field_id;
                        sec.xml.push_str(&hwpx_link_begin(fid, url));
                        active_link = Some((url, fid));
                    }
                }
                if let Some(cid) = want_memo {
                    if active_memo.is_none() {
                        if let Some(comment) = self.comments_by_id.get(&cid).cloned() {
                            self.next_field_id = self.next_field_id.saturating_add(1);
                            let fid = self.next_field_id;
                            self.has_memos = true;
                            sec.xml.push_str(&hwpx_memo_begin(
                                fid,
                                &comment,
                                &mut sec.next_para_id,
                            ));
                            active_memo = Some((cid, fid));
                        }
                    }
                }
                if let Some(tc_id) = want_tc {
                    if active_tc.is_none() {
                        self.next_field_id = self.next_field_id.saturating_add(1);
                        let mark_id = self.next_field_id;
                        sec.xml.push_str(&hwpx_tc_begin(mark_id, tc_id));
                        active_tc = Some((tc_id, mark_id));
                    }
                }

                if let Some(bm) = run.bookmark_start.as_deref() {
                    let next = self.next_field_id.saturating_add(1);
                    if let Some(xml) = crate::rich_word_codec::hwpx_bookmark_begin(next, bm) {
                        self.next_field_id = next;
                        sec.xml.push_str(&xml);
                        open_bookmarks.push((bm.to_string(), next));
                    }
                }
                let coded_id = run.field_code.as_deref().and_then(|code| {
                    let next = self.next_field_id.saturating_add(1);
                    crate::rich_word_codec::hwpx_coded_field_begin(next, code).map(|xml| {
                        self.next_field_id = next;
                        sec.xml.push_str(&xml);
                        next
                    })
                });
                let font = run.font.as_ref().map_or(0, |f| self.font_index(f));
                let font_east = run
                    .font_east_asia
                    .as_ref()
                    .map_or(font, |f| self.font_index(f));
                let size = run
                    .size_half_pt
                    .or_else(|| u16::try_from(base.height / 50).ok());
                let (ratio_percent, offset_percent, kerning) = run.advanced.hwpx_values(size);
                let shape = HwpxCharShape {
                    bold: base.bold || run.bold,
                    italic: run.italic,
                    underline: run.underline,
                    strike: run.strike || run.advanced.fx.double_strike,
                    strike_double: run.advanced.fx.double_strike && !run.strike,
                    height: run.size_half_pt.map_or(base.height, |s| u32::from(s) * 50),
                    font,
                    font_east,
                    text_color: run.color.as_deref().and_then(hex_rgb),
                    shade_color: run.highlight.as_deref().and_then(hex_rgb),
                    script: run.script,
                    spacing_percent: hwpx_spacing_percent(run, base.height),
                    ratio_percent,
                    offset_percent,
                    kerning,
                    fx: run.advanced.fx.hwpx_kept(run.underline),
                };
                let char_pr = self.intern_char(shape);
                if let Some(key) = run.note_ref {
                    let note_text = self.notes_by_key.remove(&key).unwrap_or_default();
                    sec.note_run(char_pr, key.0, &note_text);
                } else if let Some(field) = run.field {
                    sec.field_run(char_pr, field, &self.file_text);
                } else if !run.text.is_empty() || coded_id.is_some() {
                    sec.run(char_pr, &run.text);
                }
                if let Some(id) = coded_id {
                    sec.xml
                        .push_str(&crate::rich_word_codec::hwpx_field_end(id));
                }
                if let Some(bm) = run.bookmark_end.as_deref() {
                    if let Some(pos) = open_bookmarks.iter().rposition(|(n, _)| n == bm) {
                        let (_, id) = open_bookmarks.remove(pos);
                        sec.xml
                            .push_str(&crate::rich_word_codec::hwpx_field_end(id));
                    }
                }
                if !deleted {
                    wrote_visible_run = true;
                }
            }
        }
        while let Some((_, id)) = open_bookmarks.pop() {
            sec.xml
                .push_str(&crate::rich_word_codec::hwpx_field_end(id));
        }
        if let Some((tc_id, mark_id)) = active_tc.take() {
            sec.xml.push_str(&hwpx_tc_end(mark_id, tc_id));
        }
        if let Some((_, fid)) = active_memo.take() {
            sec.xml
                .push_str(&crate::rich_word_codec::hwpx_field_end(fid));
        }
        if let Some((_, fid)) = active_link.take() {
            sec.xml.push_str(&hwpx_link_end(fid));
        }
        if !wrote_visible_run {
            sec.xml
                .push_str("<hp:run charPrIDRef=\"0\"><hp:t/></hp:run>");
        }
        sec.xml.push_str("</hp:p>");
        Ok(())
    }
}

pub struct HwpxCodec;

struct SectionWriter {
    xml: String,
    next_para_id: u32,
    next_table_id: u32,
    sec_pr_pending: bool,
    track_columns: bool,
    current_columns: Option<RichColumns>,
    frame_controls: String,
    margins: Option<RichPageMargins>,
    paper: Option<RichPaper>,
    binding: RichBinding,
    text_direction: RichTextDirection,
    doc_grid: RichDocGrid,
    memo_shape_id_ref: u32,
}

impl SectionWriter {
    fn new() -> Self {
        Self {
            xml: format!(
                "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?><hs:sec xmlns:hs=\"{NS_SECTION}\" xmlns:hp=\"{NS_PARAGRAPH}\" xmlns:hc=\"{NS_CORE}\">"
            ),
            next_para_id: 0,
            next_table_id: 1,
            sec_pr_pending: true,
            track_columns: true,
            current_columns: None,
            frame_controls: String::new(),
            margins: None,
            paper: None,
            binding: RichBinding::default(),
            text_direction: RichTextDirection::Horizontal,
            doc_grid: RichDocGrid::default(),
            memo_shape_id_ref: 0,
        }
    }

    fn from_preserved(pkg: &HwpxPreservedPackage) -> Self {
        let open_tag = pkg.section_open_tag.as_deref().unwrap_or(concat!(
            "<hs:sec xmlns:hs=\"http://www.owpml.org/owpml/2011/section\" ",
            "xmlns:hp=\"http://www.owpml.org/owpml/2011/paragraph\" ",
            "xmlns:hc=\"http://www.owpml.org/owpml/2011/core\">"
        ));
        Self {
            xml: format!("<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>{open_tag}"),
            next_para_id: pkg.max_para_id.saturating_add(1),
            next_table_id: pkg.max_table_id.saturating_add(1).max(1),
            sec_pr_pending: true,
            track_columns: true,
            current_columns: None,
            frame_controls: String::new(),
            margins: None,
            paper: None,
            binding: RichBinding::default(),
            text_direction: RichTextDirection::Horizontal,
            doc_grid: RichDocGrid::default(),
            memo_shape_id_ref: 0,
        }
    }

    fn fragment(first_para_id: u32) -> Self {
        Self {
            xml: String::new(),
            next_para_id: first_para_id,
            next_table_id: 1,
            sec_pr_pending: false,
            track_columns: false,
            current_columns: None,
            frame_controls: String::new(),
            margins: None,
            paper: None,
            binding: RichBinding::default(),
            text_direction: RichTextDirection::Horizontal,
            doc_grid: RichDocGrid::default(),
            memo_shape_id_ref: 0,
        }
    }

    fn finish(mut self) -> String {
        if self.sec_pr_pending {
            self.open_paragraph();
            self.xml.push_str("</hp:p>");
        }
        self.xml.push_str("</hs:sec>");
        self.xml
    }

    fn open_paragraph(&mut self) {
        let cols = self.current_columns;
        self.open_paragraph_with_cols(0, 0, cols);
    }

    fn open_paragraph_with_cols(
        &mut self,
        para_pr: usize,
        style: usize,
        cols: Option<RichColumns>,
    ) {
        self.xml.push_str(&format!(
            "<hp:p id=\"{}\" paraPrIDRef=\"{para_pr}\" styleIDRef=\"{style}\" pageBreak=\"0\" columnBreak=\"0\" merged=\"0\">",
            self.next_para_id
        ));
        self.next_para_id += 1;
        if self.sec_pr_pending {
            self.sec_pr_pending = false;
            self.current_columns = cols;
            self.xml.push_str("<hp:run charPrIDRef=\"0\">");
            self.xml.push_str(&section_properties_xml(
                self.margins.as_ref(),
                self.paper.as_ref(),
                self.binding,
                cols,
                self.text_direction,
                self.doc_grid,
                self.memo_shape_id_ref,
            ));
            self.xml.push_str(&self.frame_controls);
            self.xml.push_str("</hp:run>");
        } else if self.track_columns && cols != self.current_columns {
            self.current_columns = cols;
            self.xml.push_str(&format!(
                "<hp:run charPrIDRef=\"0\">{}</hp:run>",
                hwpx_col_ctrl_xml(cols)
            ));
        }
    }

    /// `ordinal` numbers this reference (the picture id); `item_id` is the manifest item of the bytes.
    fn picture_paragraph(&mut self, img: &RichImage, ordinal: usize, item_id: &str) {
        self.open_paragraph();
        self.xml.push_str(&hwpx_picture_run(img, ordinal, item_id));
        self.xml.push_str("</hp:p>");
    }

    fn text_paragraph(&mut self, text: &str) {
        self.open_paragraph();
        self.run(0, text);
        self.xml.push_str("</hp:p>");
    }

    fn run(&mut self, char_pr: usize, text: &str) {
        self.xml
            .push_str(&format!("<hp:run charPrIDRef=\"{char_pr}\"><hp:t>"));
        if !text.contains(['\t', '\n']) {
            self.xml.push_str(&XmlSanitizer::escape(text));
        } else {
            let mut start = 0;
            for (idx, ch) in text.char_indices() {
                let tag = match ch {
                    '\t' => "<hp:tab width=\"0\" leader=\"0\" type=\"1\"/>",
                    '\n' => "<hp:lineBreak/>",
                    _ => continue,
                };
                if idx > start {
                    self.xml.push_str(&XmlSanitizer::escape(&text[start..idx]));
                }
                self.xml.push_str(tag);
                start = idx + 1;
            }
            if start < text.len() {
                self.xml.push_str(&XmlSanitizer::escape(&text[start..]));
            }
        }
        self.xml.push_str("</hp:t></hp:run>");
    }

    fn field_run(&mut self, char_pr: usize, field: RichField, file_name: &str) {
        let inner = match field {
            RichField::PageNumber => format!("{}<hp:t/>", hwpx_number_control("PAGE")),
            RichField::TotalPages => format!("{}<hp:t/>", hwpx_number_control("TOTAL_PAGE")),
            RichField::FileName => format!("<hp:t>{}</hp:t>", XmlSanitizer::escape(file_name)),
        };
        self.xml.push_str(&format!(
            "<hp:run charPrIDRef=\"{char_pr}\">{inner}</hp:run>"
        ));
    }

    fn note_run(&mut self, char_pr: usize, kind: RichNoteKind, text: &str) {
        let (tag, num_type) = match kind {
            RichNoteKind::Footnote => ("hp:footNote", "FOOTNOTE"),
            RichNoteKind::Endnote => ("hp:endNote", "ENDNOTE"),
        };
        let mut paras = String::new();
        for (idx, line) in text.split('\n').enumerate() {
            paras.push_str("<hp:p paraPrIDRef=\"0\"><hp:run charPrIDRef=\"0\">");
            if idx == 0 {
                let _ = write!(
                    paras,
                    "<hp:ctrl><hp:autoNum numType=\"{num_type}\"/></hp:ctrl>"
                );
            }
            paras.push_str("<hp:t>");
            paras.push_str(&XmlSanitizer::escape(line));
            paras.push_str("</hp:t></hp:run></hp:p>");
        }
        self.xml.push_str(&format!(
            "<hp:run charPrIDRef=\"{char_pr}\"><hp:ctrl><{tag}><hp:subList id=\"\" textDirection=\"HORIZONTAL\" lineWrap=\"BREAK\" vertAlign=\"TOP\">{paras}</hp:subList></{tag}></hp:ctrl></hp:run>"
        ));
    }

    fn write_table_line_runs(
        &mut self,
        line: &str,
        line_start: usize,
        cell_links: &[TableCellLink],
        next_field_id: &mut u32,
    ) {
        let line_end = line_start + line.len();
        let mut pos = 0usize;
        for link in cell_links {
            let (s, e) = (link.start as usize, link.end as usize);
            if e <= line_start || s >= line_end {
                continue;
            }
            let Some(url) = safe_link_target(&link.url).filter(|u| !u.starts_with('#')) else {
                continue;
            };
            let ls = s.max(line_start) - line_start;
            let le = e.min(line_end) - line_start;
            if pos < ls {
                self.run(0, &line[pos..ls]);
            }
            *next_field_id += 1;
            let id = *next_field_id;
            self.xml.push_str(&hwpx_link_begin(id, url));
            self.run(0, &line[ls..le]);
            self.xml.push_str(&hwpx_link_end(id));
            pos = le;
        }
        if pos < line.len() || line.is_empty() {
            self.run(0, &line[pos..]);
        }
    }

    fn table_paragraph(
        &mut self,
        table: &RichTable,
        shapes: &mut ShapeTables,
        media: &mut HwpxMediaBag,
    ) -> Result<(), ConsorsOfficeError> {
        let spans = table.span_map();
        let links = table.validated_links();
        let styles = table.validated_cell_styles();
        let images = table.validated_cell_images();
        let col_widths_hu: Option<Vec<u32>> = table.validated_col_widths().map(|widths| {
            widths
                .into_iter()
                .map(|t| t.saturating_mul(HWPUNIT_PER_TWIP))
                .collect()
        });
        let row_cnt = table.rows.len();
        let col_cnt = table.column_count().max(1);
        let default_cell_w =
            text_width(self.margins.as_ref(), self.paper.as_ref(), self.binding) / col_cnt as u32;
        let total_w = col_widths_hu.as_ref().map_or_else(
            || default_cell_w * col_cnt as u32,
            |hu| hu.iter().copied().fold(0u32, u32::saturating_add),
        );
        let no_adjust = if col_widths_hu.is_some() { "1" } else { "0" };
        let header_count = (table.header_rows as usize).min(row_cnt);
        let repeat_header = if header_count > 0 { "1" } else { "0" };
        let tbl_id = self.next_table_id;
        self.next_table_id += 1;
        let mut link_cursor = 0usize;
        let mut style_cursor = 0usize;
        let mut img_cursor = 0usize;
        self.open_paragraph();
        self.xml.push_str("<hp:run charPrIDRef=\"0\">");
        self.xml.push_str(&format!(
            concat!(
                "<hp:tbl id=\"{id}\" zOrder=\"0\" numberingType=\"TABLE\" textWrap=\"TOP_AND_BOTTOM\" textFlow=\"BOTH_SIDES\" lock=\"0\" dropcapstyle=\"None\" pageBreak=\"CELL\" repeatHeader=\"{repeat_header}\" rowCnt=\"{rows}\" colCnt=\"{cols}\" cellSpacing=\"0\" borderFillIDRef=\"2\" noAdjust=\"{no_adjust}\">",
                "<hp:sz width=\"{w}\" widthRelTo=\"ABSOLUTE\" height=\"{h}\" heightRelTo=\"ABSOLUTE\" protect=\"0\"/>",
                "<hp:pos treatAsChar=\"1\" affectLSpacing=\"0\" flowWithText=\"1\" allowOverlap=\"0\" holdAnchorAndSO=\"0\" vertRelTo=\"PARA\" horzRelTo=\"COLUMN\" vertAlign=\"TOP\" horzAlign=\"LEFT\" vertOffset=\"0\" horzOffset=\"0\"/>",
                "<hp:outMargin left=\"283\" right=\"283\" top=\"283\" bottom=\"283\"/>",
                "<hp:inMargin left=\"510\" right=\"510\" top=\"141\" bottom=\"141\"/>"
            ),
            id = tbl_id,
            repeat_header = repeat_header,
            rows = row_cnt,
            cols = col_cnt,
            no_adjust = no_adjust,
            w = total_w,
            h = CELL_HEIGHT * row_cnt as u32
        ));
        for (r_idx, row) in table.rows.iter().enumerate() {
            self.xml.push_str("<hp:tr>");
            for (c_idx, cell) in row.iter().enumerate() {
                let (row_span, col_span) = match spans
                    .as_ref()
                    .map_or(CellSpan::Plain, |m| m.at(r_idx, c_idx))
                {
                    CellSpan::Plain => (1, 1),
                    CellSpan::Anchor { row_span, col_span } => (row_span, col_span),
                    CellSpan::Covered { .. } => continue,
                };
                let cl = slice_cell_links(&links, &mut link_cursor, r_idx, c_idx);
                let bf_id = match next_cell_style(&styles, &mut style_cursor, r_idx, c_idx) {
                    Some((fill, borders)) => shapes.border_fill_id(fill, borders)?,
                    None => 2,
                };
                let cell_imgs = slice_cell_images(&images, &mut img_cursor, r_idx, c_idx);
                let is_header = if r_idx < header_count { "1" } else { "0" };
                let _ = write!(self.xml,
                    "<hp:tc name=\"\" header=\"{is_header}\" hasMargin=\"0\" protect=\"0\" editable=\"0\" dirty=\"0\" borderFillIDRef=\"{bf_id}\">"
                );
                self.xml.push_str("<hp:subList id=\"\" textDirection=\"HORIZONTAL\" lineWrap=\"BREAK\" vertAlign=\"CENTER\" linkListIDRef=\"0\" linkListNextIDRef=\"0\" textWidth=\"0\" textHeight=\"0\" hasTextRef=\"0\" hasNumRef=\"0\">");
                if !cell.is_empty() || !cl.is_empty() || cell_imgs.is_empty() {
                    let mut line_start = 0usize;
                    for line in cell.split('\n') {
                        let line_end = line_start + line.len();
                        let _ = write!(self.xml,
                            "<hp:p id=\"{}\" paraPrIDRef=\"0\" styleIDRef=\"0\" pageBreak=\"0\" columnBreak=\"0\" merged=\"0\">",
                            self.next_para_id,
                        );
                        self.next_para_id += 1;
                        if cl.is_empty() {
                            self.run(0, line);
                        } else {
                            self.write_table_line_runs(
                                line,
                                line_start,
                                cl,
                                &mut shapes.next_field_id,
                            );
                        }
                        self.xml.push_str("</hp:p>");
                        line_start = line_end + 1;
                    }
                }
                for ci in cell_imgs {
                    let picture = media.add(HWPX_MEDIA_DIR, &ci.image);
                    let _ = write!(self.xml,
                        "<hp:p id=\"{}\" paraPrIDRef=\"0\" styleIDRef=\"0\" pageBreak=\"0\" columnBreak=\"0\" merged=\"0\">{}</hp:p>",
                        self.next_para_id,
                        hwpx_picture_run(&ci.image, picture.ordinal, &picture.item_id),
                    );
                    self.next_para_id += 1;
                }
                let cell_w_span = col_widths_hu
                    .as_ref()
                    .and_then(|hu| hu.get(c_idx..c_idx + col_span as usize))
                    .map_or(default_cell_w * col_span, |s| {
                        s.iter().copied().fold(0u32, u32::saturating_add)
                    });
                let cell_h_span = CELL_HEIGHT * row_span;
                let _ = write!(self.xml,
                    "</hp:subList><hp:cellAddr colAddr=\"{c_idx}\" rowAddr=\"{r_idx}\"/><hp:cellSpan colSpan=\"{col_span}\" rowSpan=\"{row_span}\"/><hp:cellSz width=\"{cell_w_span}\" height=\"{cell_h_span}\"/><hp:cellMargin left=\"510\" right=\"510\" top=\"141\" bottom=\"141\"/></hp:tc>"
                );
            }
            self.xml.push_str("</hp:tr>");
        }
        self.xml.push_str("</hp:tbl></hp:run></hp:p>");
        Ok(())
    }
}

pub(super) fn opf_meta_values(hpf_xml: &str) -> Vec<(&str, String)> {
    extract_tags_with_attrs(hpf_xml, "opf:meta")
        .into_iter()
        .filter_map(|(attrs, body)| {
            extract_attr_from_fragment(attrs, "name")
                .map(|name| (name, XmlSanitizer::unescape(body)))
        })
        .collect()
}

impl HwpxCodec {
    pub const MIMETYPE_HWPX: &str = "application/hwp+zip";

    pub fn pack(payload: &HwpxPayload) -> Result<Vec<u8>, ConsorsOfficeError> {
        let mut sec = SectionWriter::new();
        let mut shapes = ShapeTables::new();
        let mut media = HwpxMediaBag::new();
        for p in &payload.paragraphs {
            sec.text_paragraph(p);
        }
        for tbl in &payload.tables {
            let rich = RichTable::new(tbl.clone());
            sec.table_paragraph(&rich, &mut shapes, &mut media)?;
        }
        Self::pack_package(payload, header_xml(), sec.finish(), HwpxMediaBag::new())
    }

    pub fn pack_rich(doc: &RichDocument, is_template: bool) -> Result<Vec<u8>, ConsorsOfficeError> {
        let entries = Self::pack_rich_entries(doc, is_template)?;
        ZipArchiveCodec::pack_compressed(&entries)
    }

    pub(crate) fn pack_rich_entries(
        doc: &RichDocument,
        is_template: bool,
    ) -> Result<Vec<(String, Vec<u8>)>, ConsorsOfficeError> {
        check_document_images(doc)?;
        let preserved_pkg = match doc.source_hwpx_package.as_deref() {
            Some(pkg) => {
                pkg.validate()?;
                Some(pkg)
            }
            None => None,
        };
        let use_surgical = preserved_pkg.is_some_and(|pkg| pkg.original_header_xml.is_some());
        let mut media = HwpxMediaBag::from_preserved(preserved_pkg);
        let mut sec = match preserved_pkg.filter(|_| use_surgical) {
            Some(pkg) => SectionWriter::from_preserved(pkg),
            None => SectionWriter::new(),
        };
        let mut shapes = match preserved_pkg.filter(|_| use_surgical) {
            Some(pkg) => ShapeTables::from_preserved(pkg),
            None => ShapeTables::new(),
        };
        shapes.file_text = doc.display_title();
        for note in doc.validated_notes() {
            shapes.notes_by_key.insert((note.kind, note.id), note.text);
        }
        let validated_comments = doc.validated_comments();
        for comment in &validated_comments {
            shapes.comments_by_id.insert(comment.id, comment.clone());
        }
        if !validated_comments.is_empty() {
            sec.memo_shape_id_ref = 1;
        }
        if !use_surgical {
            shapes.register_custom_styles(&doc.styles);
        } else if let Some(pkg) = preserved_pkg {
            shapes.sync_preserved_custom_styles(&doc.styles, &pkg.preserved_custom_styles);
        }
        sec.margins = doc.page_frame.margins;
        sec.paper = doc.page_frame.paper;
        sec.binding = doc.page_frame.binding;
        sec.text_direction = doc.page_frame.text_direction;
        sec.doc_grid = doc.page_frame.doc_grid;
        let list_plan = plan_lists(&doc.blocks);
        let ordered_ids = hwpx_ordered_run_ids(&list_plan);
        let numberings_xml = hwpx_numberings_xml(&list_plan);
        let pf = &doc.page_frame;
        let eo = pf.even_odd_different;
        let frame_unchanged = preserved_pkg
            .is_some_and(|pkg| hwpx_page_frame_fingerprint(pf) == pkg.page_frame_fingerprint);
        if !use_surgical || !frame_unchanged {
            let mut ctrl_id = 0u32;
            for (header, apply, paragraphs) in [
                (true, if eo { "ODD" } else { "BOTH" }, &pf.header),
                (true, "EVEN", &pf.even_header),
                (true, "FIRST", &pf.first_header),
                (false, if eo { "ODD" } else { "BOTH" }, &pf.footer),
                (false, "EVEN", &pf.even_footer),
                (false, "FIRST", &pf.first_footer),
            ] {
                if (apply == "EVEN" && !eo)
                    || (apply == "FIRST" && !pf.first_page_different)
                    || paragraphs.is_empty()
                {
                    continue;
                }
                let mut fragment = SectionWriter::fragment(sec.next_para_id);
                for p in paragraphs {
                    shapes.write_paragraph(&mut fragment, &frame_paragraph(p), None)?;
                }
                sec.next_para_id = fragment.next_para_id;
                ctrl_id += 1;
                sec.frame_controls.push_str(&hwpx_frame_control_typed(
                    header,
                    ctrl_id,
                    apply,
                    &fragment.xml,
                ));
            }
            if pf.first_page_different {
                let hide_hdr = pf.first_header.is_empty() && pf.has_any_header();
                let hide_ftr = pf.first_footer.is_empty() && pf.has_any_footer();
                if hide_hdr || hide_ftr {
                    sec.frame_controls
                        .push_str(&hwpx_page_hiding_control(hide_hdr, hide_ftr));
                }
            }
        }

        // Build O(1) lookup for preserved top-level `<hp:p>` blocks when surgical patching is active.
        let comments_ref: HashMap<u32, &RichComment> =
            validated_comments.iter().map(|c| (c.id, c)).collect();
        let styles_ref: HashMap<&str, &RichStyleDef> =
            doc.styles.iter().map(|s| (s.name.as_str(), s)).collect();
        let mut exact_by_idx: HashMap<usize, usize> = HashMap::new();
        let mut by_fp: HashMap<u64, VecDeque<usize>> = HashMap::new();
        let mut used_preserved: Vec<bool> = Vec::new();
        if let Some(pkg) = preserved_pkg.filter(|_| use_surgical) {
            used_preserved.resize(pkg.preserved_blocks.len(), false);
            for (pi, pb) in pkg.preserved_blocks.iter().enumerate() {
                exact_by_idx.entry(pb.block_index).or_insert(pi);
                by_fp.entry(pb.fingerprint).or_default().push_back(pi);
            }
        }

        for (idx, block) in doc.blocks.iter().enumerate() {
            if let Some(pkg) = preserved_pkg.filter(|_| use_surgical) {
                let fp = hwpx_block_fingerprint(block, &comments_ref, &styles_ref);
                let matched_pi = exact_by_idx
                    .get(&idx)
                    .copied()
                    .filter(|&pi| {
                        let pb = &pkg.preserved_blocks[pi];
                        !used_preserved[pi]
                            && pb.fingerprint == fp
                            && if idx == 0 {
                                pb.has_sec_pr && frame_unchanged
                            } else {
                                !pb.has_sec_pr
                            }
                    })
                    .or_else(|| {
                        let queue = by_fp.get_mut(&fp)?;
                        while let Some(pi) = queue.pop_front() {
                            if used_preserved[pi] {
                                continue;
                            }
                            let pb = &pkg.preserved_blocks[pi];
                            let ok = if idx == 0 {
                                pb.has_sec_pr && frame_unchanged
                            } else {
                                !pb.has_sec_pr
                            };
                            if ok {
                                return Some(pi);
                            }
                        }
                        None
                    });
                if let Some(pi) = matched_pi {
                    used_preserved[pi] = true;
                    let pb = &pkg.preserved_blocks[pi];
                    if idx == 0 && pb.has_sec_pr {
                        sec.sec_pr_pending = false;
                    }
                    sec.xml.push_str(&pb.raw_xml);
                    continue;
                }
            }
            match block {
                RichBlock::Paragraph(p) => {
                    let ordered_id = list_plan
                        .block_run
                        .get(idx)
                        .copied()
                        .flatten()
                        .and_then(|run| ordered_ids.get(run).copied());
                    shapes.write_paragraph(&mut sec, p, ordered_id)?;
                }
                RichBlock::Table(table) => {
                    sec.table_paragraph(table, &mut shapes, &mut media)?;
                }
                RichBlock::Image(img) => {
                    let picture = media.add(HWPX_MEDIA_DIR, img);
                    sec.picture_paragraph(img, picture.ordinal, &picture.item_id);
                }
                RichBlock::ExternalImage(ext) => {
                    let placeholder = RichParagraph {
                        runs: vec![crate::RichRun::plain(ext.fallback_text())],
                        ..RichParagraph::default()
                    };
                    shapes.write_paragraph(&mut sec, &placeholder, None)?;
                }
                RichBlock::Chart(chart) => {
                    let title_para = RichParagraph {
                        runs: vec![crate::RichRun::plain(chart.fallback_title())],
                        ..RichParagraph::default()
                    };
                    shapes.write_paragraph(&mut sec, &title_para, None)?;
                    sec.table_paragraph(&chart.fallback_table(), &mut shapes, &mut media)?;
                }
            }
        }
        let header = match preserved_pkg
            .filter(|_| use_surgical)
            .and_then(|pkg| pkg.original_header_xml.as_deref().map(|h| (pkg, h)))
        {
            Some((pkg, orig_hdr)) => {
                let patch = shapes.to_header_patch(pkg);
                patch_header_xml(orig_hdr, &patch)?
            }
            None => header_xml_with_review(
                &shapes.char_shapes,
                &shapes.para_shapes,
                &shapes.styles,
                &shapes.fonts,
                Some(&numberings_xml),
                &shapes.border_fills,
                shapes.has_memos,
                &shapes.track_changes,
                &shapes.track_change_authors,
            ),
        };
        let meta = HwpxPayload {
            title: doc.display_title(),
            is_template,
            official_agency: doc.official_agency.clone(),
            approval_lines: Self::default_approval_lines(doc.official_agency.as_deref()),
            paragraphs: Vec::new(),
            tables: Vec::new(),
        };
        let extras = HwpxExtras {
            bibliography_xml: doc
                .bibliography
                .as_ref()
                .and_then(|b| b.clone().checked())
                .map(|b| b.to_xml()),
            generated_blocks_meta: crate::rich_word_codec::encode_hwpx_generated_blocks(
                &doc.blocks,
            ),
        };
        Self::package_entries_with_preserved(
            &meta,
            header,
            sec.finish(),
            media,
            preserved_pkg,
            &extras,
        )
    }

    pub(crate) fn default_approval_lines(agency: Option<&str>) -> Vec<String> {
        if agency.is_some_and(|a| !a.trim().is_empty()) {
            vec!["기안".to_string(), "검토".to_string(), "결재".to_string()]
        } else {
            Vec::new()
        }
    }

    fn pack_package(
        payload: &HwpxPayload,
        header: String,
        section: String,
        media: HwpxMediaBag,
    ) -> Result<Vec<u8>, ConsorsOfficeError> {
        let entries = Self::package_entries(payload, header, section, media)?;
        ZipArchiveCodec::pack_compressed(&entries)
    }

    fn package_entries(
        payload: &HwpxPayload,
        header: String,
        section: String,
        media: HwpxMediaBag,
    ) -> Result<Vec<(String, Vec<u8>)>, ConsorsOfficeError> {
        Self::package_entries_with_preserved(
            payload,
            header,
            section,
            media,
            None,
            &HwpxExtras::default(),
        )
    }

    fn package_entries_with_preserved(
        payload: &HwpxPayload,
        header: String,
        section: String,
        media: HwpxMediaBag,
        preserved: Option<&HwpxPreservedPackage>,
        extras: &HwpxExtras,
    ) -> Result<Vec<(String, Vec<u8>)>, ConsorsOfficeError> {
        let mut metadata = format!(
            "<opf:title>{}</opf:title><opf:language>ko</opf:language><opf:meta name=\"creator\" content=\"text\">ConsorsOffice</opf:meta>",
            XmlSanitizer::escape(&payload.title)
        );
        if payload.is_template {
            metadata.push_str(HWPX_TEMPLATE_META_MARKER);
        }
        if let Some(agency) = payload.official_agency.as_deref().filter(|a| !a.is_empty()) {
            metadata.push_str(&format!(
                "<opf:meta name=\"{META_AGENCY}\" content=\"text\">{}</opf:meta>",
                XmlSanitizer::escape(agency)
            ));
        }
        if !payload.approval_lines.is_empty() {
            metadata.push_str(&format!(
                "<opf:meta name=\"{META_APPROVAL}\" content=\"text\">{}</opf:meta>",
                XmlSanitizer::escape(&payload.approval_lines.join("|"))
            ));
        }
        if let Some(gen_meta) = extras
            .generated_blocks_meta
            .as_deref()
            .filter(|m| !m.is_empty())
        {
            metadata.push_str(&format!(
                "<opf:meta name=\"{}\" content=\"text\">{}</opf:meta>",
                crate::rich_word_codec::HWPX_GENERATED_BLOCKS_META,
                XmlSanitizer::escape(gen_meta)
            ));
        }

        let mut hpf_extra_items = String::new();
        let mut manifest_media: Vec<(String, &str)> = Vec::new();
        let mut seen_paths: HashSet<String> = HashSet::new();
        if extras.bibliography_xml.is_some()
            && seen_paths.insert(HWPX_BIBLIOGRAPHY_PATH.to_string())
        {
            let _ = write!(
                hpf_extra_items,
                "<opf:item id=\"eoBibliography\" href=\"{HWPX_BIBLIOGRAPHY_PATH}\" media-type=\"application/xml\"/>"
            );
            manifest_media.push((HWPX_BIBLIOGRAPHY_PATH.to_string(), "application/xml"));
        }
        if let Some(pkg) = preserved {
            for item in &pkg.original_hpf_items {
                if item.href == HWPX_BIBLIOGRAPHY_PATH {
                    continue;
                }
                if seen_paths.insert(item.href.clone()) {
                    let embedded_attr = item
                        .is_embedded
                        .as_deref()
                        .map(|v| format!(" isEmbeded=\"{}\"", XmlSanitizer::escape(v)))
                        .unwrap_or_default();
                    let _ = write!(
                        hpf_extra_items,
                        "<opf:item id=\"{}\" href=\"{}\" media-type=\"{}\"{embedded_attr}/>",
                        XmlSanitizer::escape(&item.id),
                        XmlSanitizer::escape(&item.href),
                        XmlSanitizer::escape(&item.media_type),
                    );
                    manifest_media.push((item.href.clone(), item.media_type.as_str()));
                }
            }
        }
        for entry in &media.entries {
            if seen_paths.insert(entry.path.clone()) {
                let mime = entry.format.mime();
                let _ = write!(
                    hpf_extra_items,
                    "<opf:item id=\"{}\" href=\"{}\" media-type=\"{mime}\" isEmbeded=\"1\"/>",
                    XmlSanitizer::escape(&entry.item_id),
                    XmlSanitizer::escape(&entry.path),
                );
                manifest_media.push((entry.path.clone(), mime));
            }
        }

        let content_hpf = format!(
            concat!(
                "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>",
                "<opf:package xmlns:opf=\"http://www.idpf.org/2007/opf/\" version=\"\" unique-identifier=\"\" id=\"\">",
                "<opf:metadata>{}</opf:metadata>",
                "<opf:manifest>",
                "<opf:item id=\"header\" href=\"Contents/header.xml\" media-type=\"application/xml\"/>",
                "<opf:item id=\"section0\" href=\"Contents/section0.xml\" media-type=\"application/xml\"/>",
                "<opf:item id=\"settings\" href=\"settings.xml\" media-type=\"application/xml\"/>{}",
                "</opf:manifest>",
                "<opf:spine><opf:itemref idref=\"header\" linear=\"yes\"/><opf:itemref idref=\"section0\" linear=\"yes\"/></opf:spine>",
                "</opf:package>"
            ),
            metadata,
            hpf_extra_items
        );

        let part_names = [
            "version.xml",
            "Contents/content.hpf",
            "Contents/header.xml",
            "Contents/section0.xml",
            "settings.xml",
        ];
        let manifest = manifest_xml(Self::MIMETYPE_HWPX, &part_names, &manifest_media);

        for xml in [&content_hpf, &header, &section, &manifest] {
            XmlSanitizer::validate_safe_xml(xml)?;
        }
        if let Some(bib_xml) = extras.bibliography_xml.as_deref() {
            XmlSanitizer::validate_safe_xml(bib_xml)?;
        }

        let version_bytes = preserved
            .and_then(|p| p.auxiliary_part("version.xml"))
            .map_or_else(|| VERSION_XML.as_bytes().to_vec(), |b| b.to_vec());
        let container_bytes = preserved
            .and_then(|p| p.auxiliary_part("META-INF/container.xml"))
            .map_or_else(|| CONTAINER_XML.as_bytes().to_vec(), |b| b.to_vec());
        let settings_bytes = preserved
            .and_then(|p| p.auxiliary_part("settings.xml"))
            .map_or_else(|| SETTINGS_XML.as_bytes().to_vec(), |b| b.to_vec());

        let mut entries = vec![
            (
                "mimetype".to_string(),
                Self::MIMETYPE_HWPX.as_bytes().to_vec(),
            ),
            ("version.xml".to_string(), version_bytes),
            ("META-INF/container.xml".to_string(), container_bytes),
            ("META-INF/manifest.xml".to_string(), manifest.into_bytes()),
            ("Contents/content.hpf".to_string(), content_hpf.into_bytes()),
            ("Contents/header.xml".to_string(), header.into_bytes()),
            ("Contents/section0.xml".to_string(), section.into_bytes()),
            ("settings.xml".to_string(), settings_bytes),
        ];
        let mut written_paths: HashSet<String> = entries.iter().map(|(p, _)| p.clone()).collect();
        if let Some(bib_xml) = extras.bibliography_xml.as_deref() {
            if written_paths.insert(HWPX_BIBLIOGRAPHY_PATH.to_string()) {
                entries.push((
                    HWPX_BIBLIOGRAPHY_PATH.to_string(),
                    bib_xml.as_bytes().to_vec(),
                ));
            }
        }
        if let Some(pkg) = preserved {
            for (path, data) in &pkg.auxiliary_parts {
                if path == HWPX_BIBLIOGRAPHY_PATH {
                    continue;
                }
                if written_paths.insert(path.clone()) {
                    entries.push((path.clone(), data.clone()));
                }
            }
        }
        for (path, data) in media.into_entries() {
            if written_paths.insert(path.clone()) {
                entries.push((path, data));
            }
        }
        Ok(entries)
    }

    #[expect(
        clippy::type_complexity,
        reason = "HWPX parser returns header, title, template flag, agency, and approval lines"
    )]
    pub(crate) fn extract_header_and_metadata<'a>(
        parts: &[(&str, &'a str)],
    ) -> Result<(&'a str, String, bool, Option<String>, Vec<String>), ConsorsOfficeError> {
        let header_xml = checked_part(parts, "Contents/header.xml").ok_or_else(|| {
            ConsorsOfficeError::CorruptedContainer(
                "HWPX 필수 엔트리 'Contents/header.xml'이 누락되었습니다.".to_string(),
            )
        })?;
        let hpf_xml = checked_part(parts, "Contents/content.hpf").unwrap_or_default();
        let hpf_title = extract_tag_bodies(hpf_xml, "opf:title")
            .into_iter()
            .next()
            .map(XmlSanitizer::unescape)
            .filter(|s| !s.is_empty());
        let metas = opf_meta_values(hpf_xml);
        let meta = |key: &str| {
            metas
                .iter()
                .find(|(name, _)| *name == key)
                .map(|(_, value)| value.clone())
                .filter(|s| !s.is_empty())
        };
        let legacy = |attr: &str| {
            extract_attr(header_xml, "<hh:head", attr)
                .map(XmlSanitizer::unescape)
                .filter(|s| !s.is_empty())
        };

        let title = legacy("title")
            .or(hpf_title)
            .unwrap_or_else(|| "HWPX 문서".to_string());
        let is_template = legacy("isTemplate").is_some_and(|s| s == "1")
            || meta("isTemplate").is_some_and(|s| s == "1");
        let official_agency = legacy("officialAgency").or_else(|| meta(META_AGENCY));
        let approval_lines: Vec<String> = legacy("approvalLines")
            .or_else(|| meta(META_APPROVAL))
            .map(|s| s.split('|').map(ToString::to_string).collect())
            .unwrap_or_default();

        Ok((
            header_xml,
            title,
            is_template,
            official_agency,
            approval_lines,
        ))
    }

    pub fn unpack(bytes: &[u8]) -> Result<HwpxPayload, ConsorsOfficeError> {
        super::hwpx_unpack::unpack_hwpx_bytes(bytes)
    }
}
