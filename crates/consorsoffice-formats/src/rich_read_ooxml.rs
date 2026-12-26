//! DOCX reader producing a [`RichDocument`]: runs (bold/italic/underline/strike), alignment,
//! heading levels (style names and outline levels), lists (list styles and `numPr` through
//! `numbering.xml`: kind, nesting level and number format), and tables at their position in the
//! body.

use std::borrow::Cow;
use std::collections::{HashMap, HashSet};

use crate::decode_budget::DecodeBudget;
use crate::rich_document::{toc_bookmark_number, RichColumns};
use crate::rich_notes::{RichRevision, RichRevisionKind};
use crate::rich_page_frame::field_of_instruction;
use crate::rich_page_look::DocxPageBorderReader;
use crate::rich_read_images::{drawing_picture, DocxMedia, DrawingOutcome};
use crate::rich_read_page_setup::{
    doc_grid, page_gutter, page_margins, page_paper, page_source, text_direction,
};
use crate::rich_table::{
    estimate_cell_paragraphs_bytes, join_rich_cell_paragraphs, run_extra_metadata_bytes,
    TableAssembler, MAX_CELL_PARAGRAPH_ENTRIES,
};
use crate::rich_word_features::{
    safe_bookmark_name, safe_field_code, RichLineNumberRestart, RichLineNumbers, RichProperties,
    RichSectionBreak, MAX_BOOKMARKS, MAX_LINE_NUMBER_VALUE, MAX_SECTION_BREAKS,
};
use crate::rich_xml::{check_paragraph_depth, push_linked_run, toggle_on, CharFmt};
use crate::xml_stream::{attr, Attrs, XmlEvent, XmlReader};
use crate::{
    ConsorsOfficeError, RichBlock, RichDocGrid, RichField, RichPageMargins, RichPaper,
    RichPaperSource, RichParagraph, RichRun, RichSectionDirection, RichTextDirection, XmlSanitizer,
    MAX_IMAGES_PER_DOCUMENT, MAX_TOTAL_IMAGE_BYTES,
};

#[path = "rich_read_ooxml/defaults.rs"]
mod defaults;
#[path = "rich_read_ooxml/frame.rs"]
mod frame;
#[path = "rich_read_ooxml/generated.rs"]
mod generated;
#[path = "rich_read_ooxml/notes.rs"]
mod notes;
#[path = "rich_read_ooxml/reader.rs"]
mod reader;
#[path = "rich_read_ooxml/styles.rs"]
mod styles;
#[path = "rich_read_ooxml/table.rs"]
mod table;
#[path = "rich_read_ooxml/word.rs"]
mod word;
#[path = "rich_read_ooxml/word_blocks.rs"]
mod word_blocks;
use frame::parse_docx_cols;
pub(crate) use reader::read_docx;
use reader::{apply_para_layout, bookmark_anchor_link, run_keeps_paragraph, walk_part};
use styles::*;
use table::{grid_span, DocxTableState, VMerge};
pub(crate) use word_blocks::{checked_omml, read_math};

/// The page setup read from one `w:sectPr`.
#[derive(Debug, Clone, Copy, Default)]
struct RawSectionSetup {
    margins: Option<RichPageMargins>,
    paper: Option<RichPaper>,
    gutter: u32,
    paper_source: RichPaperSource,
    direction: RichSectionDirection,
    doc_grid: RichDocGrid,
    text_direction: RichTextDirection,
}

/// A `w:headerReference` or `w:footerReference` of a section.
pub(super) struct FrameRef {
    pub(super) header: bool,
    /// `default`, `first` or `even`.
    pub(super) kind: String,
    pub(super) rel_id: String,
    pub(super) section: usize,
    pub(super) section_title_pg: bool,
}

/// Elements whose whole subtree is ignored (property-change metadata, field instructions).
const SKIPPED_ELEMENTS: [&str; 8] = [
    "w:rPrChange",
    "w:pPrChange",
    "w:sectPrChange",
    "w:tblPrChange",
    "w:trPrChange",
    "w:tcPrChange",
    "w:moveFrom",
    "w:instrText",
];
/// `mc:Choice/@Requires` namespace prefixes our DOCX reader handles (ECMA-376 Part 3 §10.2.1).
const SUPPORTED_MC_REQUIRES: [&str; 5] = ["wps", "w14", "m", "wpc", "wpg"];
const MAX_MC_DEPTH: usize = 16;
const UNSUPPORTED_OBJECT_ELEMENTS: [&str; 2] = ["w:pict", "w:object"];
const DRAWING_ELEMENT: &str = "w:drawing";
const UNSUPPORTED_OBJECT_NOTE: &str = "그림·도형·OLE 개체는 가져오지 않았습니다.";

/// Mutable walker state for `word/document.xml` events.
#[derive(Default)]
pub(super) struct DocxWalker {
    warnings: Vec<String>,
    blocks: Vec<RichBlock>,
    paras: Vec<ParaState>,
    in_ppr: bool,
    in_run: bool,
    in_rpr: bool,
    in_t: bool,
    fmt: CharFmt,
    cur_text: String,
    tbl_depth: usize,
    table: TableAssembler,
    table_state: DocxTableState,
    cell_paras: Vec<RichParagraph>,
    /// `w:gridSpan` and `w:vMerge` of the open top-level cell.
    cell_span: u32,
    cell_v_merge: VMerge,
    /// Merged regions that were dropped as invalid (reported once per document).
    dropped_merges: usize,
    image_count: usize,
    image_bytes: usize,
    external_image_count: usize,
    preserved_xml_bytes: usize,
    chart_count: usize,
    /// Relationship id -> address of the document's hyperlinks, and the one of the open `w:hyperlink`.
    links: HashMap<String, String>,
    link: Option<String>,
    /// A page break was read that the next paragraph has to carry (a paragraph that held only the break is not kept).
    pending_page_break: bool,
    /// Header and footer parts keep page fields as field runs.
    frame_mode: bool,
    frame_refs: Vec<FrameRef>,
    /// Whether the first section shows its own first-page header and footer (`w:titlePg`).
    title_pg: bool,
    section_title_pg: bool,
    cur_section: usize,
    section_cols: Option<RichColumns>,
    sect_block_start: usize,
    /// Instruction text of the open complex field (`w:fldChar` begin to separate) and whether its text is open.
    field_instruction: Option<String>,
    in_instruction: bool,
    generated: generated::GeneratedFields, // open complex fields, generated blocks and entry marks (PD-451)
    /// The field of an open `w:fldSimple` and whether its field run is written.
    simple_field: Option<(RichField, bool)>,
    /// The field of a complex field whose result is open.
    result_field: Option<RichField>,
    /// The instruction of the body field whose result is open (`DATE`, `TIME`, `REF`, `SEQ`; PD-395).
    field_code: Option<String>,
    /// Bookmark ids to names, the bookmark that started and has no run yet, and how many were read.
    bookmark_names: HashMap<String, String>,
    pending_bookmark_start: Option<String>,
    bookmark_total: usize,
    /// Inside a `w:sectPr`, its `w:type`, the `w:type` of every section read, and the paragraphs that closed one.
    in_sect_pr: bool,
    section_type: Option<RichSectionBreak>,
    section_types: Vec<Option<RichSectionBreak>>,
    section_marks: Vec<(usize, usize)>,
    line_numbers: Option<RichLineNumbers>,
    page_start: Option<u16>,
    /// PD-401: the look of the open section's columns, the text boxes and equations read, and a column break the next
    /// paragraph has to carry.
    col_look: word_blocks::ColumnLookState,
    text_box_total: usize,
    math_total: usize,
    pending_column_break: bool,
    pub(super) form_state: crate::rich_form_controls::DocxFormReaderState,
    /// `w:pgMar` and `w:pgSz` of the open section, and the page setup of the first section that gives margins.
    section_margins: Option<RichPageMargins>,
    section_paper: Option<RichPaper>,
    first_margins: Option<RichPageMargins>,
    section_gutter: u32,
    first_gutter: u32,
    first_paper: Option<RichPaper>,
    section_paper_source: RichPaperSource,
    first_paper_source: RichPaperSource,
    section_direction: RichSectionDirection,
    first_direction: RichSectionDirection,
    section_doc_grid: RichDocGrid,
    first_doc_grid: RichDocGrid,
    section_text_direction: RichTextDirection,
    first_text_direction: RichTextDirection,
    section_raw_setups: Vec<RawSectionSetup>,
    page_look: DocxPageBorderReader,
    text_budget: DecodeBudget,
    sdt_stack: Vec<Option<bool>>,
    checkbox_sdt_content_depth: usize,
    alt_choice_matched: Vec<bool>,
    pub(super) revision_stack: Vec<RichRevision>,
    pub(super) revision_count: usize,
    pub(super) in_del_text: bool,
    pub(super) active_comment_ranges: Vec<u32>,
    pub(super) comment_has_runs: HashSet<u32>,
    w14_fx_ctx: u8,
}

const MAX_SDT_DEPTH: usize = 16;

impl DocxWalker {
    /// Handles an element start; returns true when the whole subtree must be skipped.
    fn on_start(&mut self, name: &str, attrs: &Attrs<'_>) -> Result<bool, ConsorsOfficeError> {
        if name == "w:instrText" {
            self.in_instruction = true;
            return Ok(false);
        }
        if name == "mc:AlternateContent" {
            if self.alt_choice_matched.len() >= MAX_MC_DEPTH {
                return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                    "DOCX mc:AlternateContent 중첩 깊이가 상한(16)을 초과했습니다.".to_string(),
                ));
            }
            self.alt_choice_matched.push(false);
            return Ok(false);
        }
        if name == "mc:Choice" {
            let already = self.alt_choice_matched.last().copied().unwrap_or(false);
            let supported = attr(attrs, "Requires").is_some_and(|req| {
                let mut tokens = req.split_whitespace();
                tokens.clone().next().is_some()
                    && tokens.all(|tok| SUPPORTED_MC_REQUIRES.contains(&tok))
            });
            if already || !supported {
                return Ok(true);
            }
            if let Some(slot) = self.alt_choice_matched.last_mut() {
                *slot = true;
            }
            return Ok(false);
        }
        if name == "mc:Fallback" {
            if self.alt_choice_matched.last().copied().unwrap_or(true) {
                return Ok(true);
            }
            return Ok(false);
        }
        if SKIPPED_ELEMENTS.contains(&name) {
            return Ok(true);
        }
        if self.frame_mode && name == DRAWING_ELEMENT {
            self.warn_once("머리말·꼬리말의 그림·도형은 가져오지 않았습니다.".to_string());
            return Ok(true);
        }
        if UNSUPPORTED_OBJECT_ELEMENTS.contains(&name) {
            if !self.warnings.iter().any(|w| w == UNSUPPORTED_OBJECT_NOTE) {
                self.warnings.push(UNSUPPORTED_OBJECT_NOTE.to_string());
            }
            return Ok(true);
        }
        if name == "w:sdt" {
            if self.sdt_stack.len() >= MAX_SDT_DEPTH {
                return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                    "DOCX 콘텐츠 컨트롤(w:sdt) 중첩 깊이가 상한(16)을 초과했습니다.".to_string(),
                ));
            }
            self.sdt_stack.push(None);
        } else if name == "w14:checkbox" || name.ends_with(":checkbox") {
            if let Some(slot) = self.sdt_stack.last_mut() {
                *slot = Some(slot.unwrap_or(false));
            }
        } else if name == "w14:checked" || name.ends_with(":checked") {
            if let Some(slot @ Some(_)) = self.sdt_stack.last_mut() {
                let val = attr(attrs, "w14:val").or_else(|| attr(attrs, "w:val"));
                *slot = Some(toggle_on(val.as_deref()));
            }
        } else if name == "w:sdtContent" && self.sdt_stack.last().copied().flatten().is_some() {
            self.checkbox_sdt_content_depth += 1;
        }
        if name == "w:p" {
            check_paragraph_depth(self.paras.len())?;
        }
        self.track_structure(name, attrs);
        self.track_frame(name, attrs)?;
        self.on_start_note_or_review(name, attrs)?;
        if self.tbl_depth == 1 && !self.in_ppr && !self.in_rpr {
            self.table_state.on_start(name, attrs);
        }
        if let Some(top) = self.paras.last_mut() {
            if self.in_ppr {
                Self::apply_para_property(top, name, attr(attrs, "w:val").as_deref());
                apply_para_layout(top, name, attrs);
                word_blocks::apply_ppr(top, name, attrs);
            }
        }
        if self.in_run && self.in_rpr {
            apply_run_property(&mut self.fmt, &mut self.w14_fx_ctx, name, attrs);
        } else if self.in_run && !self.in_ppr {
            self.apply_inline_break(name, attrs)?;
        }
        Ok(false)
    }

    fn track_structure(&mut self, name: &str, attrs: &Attrs<'_>) {
        match name {
            "w:tbl" => {
                self.tbl_depth += 1;
                if self.tbl_depth == 1 {
                    self.table.reset();
                    self.table_state.reset_table();
                }
            }
            "w:tr" if self.tbl_depth == 1 => self.table.start_row(),
            "w:tc" if self.tbl_depth == 1 => {
                self.cell_paras.clear();
                self.cell_span = 1;
                self.cell_v_merge = VMerge::None;
                self.table_state.start_cell();
            }
            "w:gridSpan" if self.tbl_depth == 1 => self.cell_span = grid_span(attrs),
            "w:vMerge" if self.tbl_depth == 1 => {
                self.cell_v_merge = if attr(attrs, "w:val").as_deref() == Some("restart") {
                    VMerge::Restart
                } else {
                    VMerge::Continue
                };
            }
            "w:p" => self.paras.push(self.new_para_state()),
            "w:hyperlink" => {
                self.link = attr(attrs, "r:id")
                    .and_then(|id| self.links.get(id.as_ref()).cloned())
                    .or_else(|| attr(attrs, "w:anchor").and_then(|a| bookmark_anchor_link(&a)));
            }
            "w:bookmarkStart" => {
                let number = attr(attrs, "w:name").and_then(|n| toc_bookmark_number(&n));
                if let Some(top) = self.paras.last_mut() {
                    top.bookmark = top.bookmark.or(number);
                }
                self.start_bookmark(attrs);
            }
            "w:bookmarkEnd" => self.end_bookmark(attrs),
            "w:pPr" => self.in_ppr = true,
            "w:tab" if self.in_ppr => {
                if let Some(top) = self.paras.last_mut() {
                    top.tab_leader = top
                        .tab_leader
                        .take()
                        .or_else(|| attr(attrs, "w:leader").map(Cow::into_owned));
                }
            }
            "w:r" => {
                self.in_run = true;
                self.fmt = CharFmt::default();
                self.cur_text.clear();
            }
            "w:rPr" if self.in_run => self.in_rpr = true,
            "w:t" if self.in_run => self.in_t = true,
            _ => {}
        }
    }

    /// Section header/footer references (body parts) and page fields (header/footer parts).
    fn track_frame(&mut self, name: &str, attrs: &Attrs<'_>) -> Result<(), ConsorsOfficeError> {
        self.page_look
            .on_start(name, attrs, self.in_sect_pr, word_blocks::border_line);
        match name {
            "w:sectPr" if self.tbl_depth == 0 => {
                self.section_margins = None;
                self.section_paper = None;
                self.section_gutter = 0;
                self.section_paper_source = RichPaperSource::default();
                self.section_direction = RichSectionDirection::LeftToRight;
                self.section_doc_grid = RichDocGrid::default();
                self.section_text_direction = RichTextDirection::Horizontal;
                self.section_cols = None;
                self.section_title_pg = false;
                self.section_type = None;
                self.in_sect_pr = true;
            }
            "w:type" if self.in_sect_pr => {
                self.section_type = attr(attrs, "w:val")
                    .as_deref()
                    .and_then(RichSectionBreak::from_wire_name);
            }
            "w:lnNumType" if self.in_sect_pr => self.read_line_numbers(attrs),
            "w:pgNumType" if self.in_sect_pr => self.read_page_start(attrs),
            "w:pgMar" if self.in_sect_pr => {
                self.section_margins = page_margins(attrs);
                self.section_gutter = page_gutter(attrs);
            }
            "w:pgSz" if self.in_sect_pr => self.section_paper = page_paper(attrs),
            "w:paperSrc" if self.in_sect_pr => self.section_paper_source = page_source(attrs),
            "w:bidi" if self.in_sect_pr => {
                self.section_direction = if toggle_on(attr(attrs, "w:val").as_deref()) {
                    RichSectionDirection::RightToLeft
                } else {
                    RichSectionDirection::LeftToRight
                };
            }
            "w:docGrid" if self.in_sect_pr => self.section_doc_grid = doc_grid(attrs),
            "w:textDirection" if self.in_sect_pr => {
                self.section_text_direction = text_direction(attrs);
            }
            "w:cols" if self.in_sect_pr => {
                self.section_cols = parse_docx_cols(attrs);
                self.col_look.begin(attrs);
            }
            "w:col" if self.in_sect_pr => self.col_look.push_width(attrs),
            "w:headerReference" | "w:footerReference" if self.in_sect_pr => {
                if let Some(rel_id) = attr(attrs, "r:id") {
                    self.frame_refs.push(FrameRef {
                        header: name == "w:headerReference",
                        kind: attr(attrs, "w:type").map_or("default".to_string(), Cow::into_owned),
                        rel_id: rel_id.into_owned(),
                        section: self.cur_section,
                        section_title_pg: false,
                    });
                }
            }
            "w:titlePg" if self.in_sect_pr => {
                self.section_title_pg |= toggle_on(attr(attrs, "w:val").as_deref());
            }
            "w:fldSimple" if self.frame_mode => {
                self.simple_field = attr(attrs, "w:instr")
                    .and_then(|i| field_of_instruction(&i))
                    .map(|field| (field, false));
            }
            "w:fldSimple" => {
                self.field_code = attr(attrs, "w:instr").and_then(|i| safe_field_code(&i));
            }
            "w:fldChar" => self.on_fld_char(attr(attrs, "w:fldCharType").as_deref())?,
            _ => {}
        }
        Ok(())
    }

    pub(super) fn push_field_run(&mut self, field: RichField) -> Result<(), ConsorsOfficeError> {
        if let Some(top) = self.paras.last_mut() {
            self.text_budget.charge_run(0, "DOCX 페이지 필드")?;
            top.runs.push(RichRun {
                bold: self.fmt.bold,
                italic: self.fmt.italic,
                underline: self.fmt.underline,
                strike: self.fmt.strike,
                size_half_pt: self.fmt.size_half_pt,
                font: self.fmt.font.clone(),
                font_east_asia: self.fmt.font_east_asia.clone(),
                color: self.fmt.color.clone(),
                highlight: self.fmt.highlight.clone(),
                script: self.fmt.script,
                letter_spacing_twips: self.fmt.letter_spacing_twips,
                advanced: self.fmt.advanced,
                field: Some(field),
                ..RichRun::default()
            });
        }
        Ok(())
    }

    fn apply_para_property(top: &mut ParaState, name: &str, val: Option<&str>) {
        match name {
            "w:pStyle" => top.style_id = val.map(str::to_string),
            "w:jc" => top.jc = val.map(str::to_string),
            "w:numId" => top.num_id = val.map(str::to_string),
            "w:ilvl" => top.ilvl = val.and_then(|v| v.trim().parse().ok()),
            "w:outlineLvl" => top.outline = val.and_then(|v| v.parse().ok()),
            "w:pageBreakBefore" => top.page_break_before = toggle_on(val),
            "w:keepNext" => top.keep_next = toggle_on(val),
            "w:keepLines" => top.keep_lines = toggle_on(val),
            "w:widowControl" => top.widow_control = toggle_on(val),
            _ => {}
        }
    }

    fn apply_inline_break(
        &mut self,
        name: &str,
        attrs: &Attrs<'_>,
    ) -> Result<(), ConsorsOfficeError> {
        if self.frame_mode && name == "w:ptab" {
            if let Some(next_jc) = match attr(attrs, "w:alignment").as_deref() {
                Some("center") => Some("center"),
                Some("right") => Some("right"),
                _ => None,
            } {
                if let Some(top) = self.paras.last_mut() {
                    if !self.cur_text.is_empty() {
                        let link_len = self.link.as_deref().map_or(0, str::len);
                        self.text_budget.charge_run(link_len, "DOCX 런")?;
                        push_linked_run(
                            &mut top.runs,
                            &self.cur_text,
                            &self.fmt,
                            self.link.as_deref(),
                        );
                        self.cur_text.clear();
                    }
                    let prev_jc = top.jc.take().unwrap_or_else(|| "left".to_string());
                    let prev_runs = top.take_runs();
                    top.zones.push((prev_jc, prev_runs));
                    top.jc = Some(next_jc.to_string());
                    return Ok(());
                }
            }
        }
        let ch = match name {
            "w:tab" | "w:ptab" => Some('\t'),
            "w:br" if attr(attrs, "w:type").as_deref() == Some("page") => {
                self.note_page_break();
                None
            }
            "w:br" if attr(attrs, "w:type").as_deref() == Some("column") => {
                self.note_column_break();
                None
            }
            "w:br"
                if matches!(
                    attr(attrs, "w:type").as_deref(),
                    None | Some("textWrapping")
                ) && attr(attrs, "w:clear").as_deref() == Some("all") =>
            {
                if !self.paras.is_empty() {
                    self.flush_current_run_text()?;
                    let comment_id = self.active_comment_ranges.last().copied();
                    if let Some(cid) = comment_id {
                        self.comment_has_runs.insert(cid);
                    }
                    let link_len = self.link.as_deref().map_or(0, str::len);
                    self.text_budget
                        .charge_run(link_len, "DOCX 텍스트 줄 바꿈")?;
                    self.text_budget.charge(1, "DOCX 텍스트 줄 바꿈")?;
                    let bookmark_start = self.pending_bookmark_start.take();
                    if let Some(top) = self.paras.last_mut() {
                        top.runs.push(RichRun {
                            text: "\n".to_string(),
                            break_clear_all: true,
                            link: self.link.clone(),
                            comment_id,
                            revision: self.revision_stack.last().cloned(),
                            field_code: self.field_code.clone(),
                            bookmark_start,
                            ..Default::default()
                        });
                    }
                }
                None
            }
            "w:br" => Some('\n'),
            "w:cr" => Some('\n'),
            "w:noBreakHyphen" => Some('-'),
            _ => None,
        };
        if let Some(c) = ch {
            self.text_budget.charge(1, "DOCX 제어 문자")?;
            self.cur_text.push(c);
        }
        Ok(())
    }

    /// A `w:br w:type="page"`: text after it starts the page, so a break before any text belongs to this paragraph
    /// and one after text to the next.
    fn note_page_break(&mut self) {
        let before_text = self.cur_text.trim().is_empty();
        if let Some(top) = self.paras.last_mut() {
            if before_text && top.runs_are_blank() {
                top.page_break_before = true;
            } else {
                top.page_break_after = true;
            }
        }
    }

    fn on_text(&mut self, text: &str) -> Result<(), ConsorsOfficeError> {
        if self.checkbox_sdt_content_depth > 0 {
            self.text_budget.charge(text.len(), "DOCX 확인란 기호")?;
            return Ok(());
        }
        if self.form_state.in_result && self.in_t {
            self.text_budget.charge(text.len(), "DOCX 양식 컨트롤")?;
            self.form_state.push_result_text(text);
            return Ok(());
        }
        let in_delete = self
            .revision_stack
            .last()
            .is_some_and(|r| r.kind == RichRevisionKind::Delete);
        if (self.in_t && !in_delete) || (self.in_del_text && in_delete) {
            self.text_budget.charge(text.len(), "DOCX 텍스트")?;
            self.cur_text.push_str(text);
        } else if self.in_instruction {
            if let Some(instruction) = self.field_instruction.as_mut() {
                self.text_budget.charge(text.len(), "DOCX 필드")?;
                instruction.push_str(text);
            }
        }
        Ok(())
    }

    fn on_end(&mut self, name: &str, resolver: &Resolver<'_>) -> Result<(), ConsorsOfficeError> {
        self.on_end_with_raw_p(name, resolver, None)
    }

    fn on_end_with_raw_p(
        &mut self,
        name: &str,
        resolver: &Resolver<'_>,
        raw_p_xml: Option<&str>,
    ) -> Result<(), ConsorsOfficeError> {
        if self.tbl_depth == 0 {
            self.page_look.on_end(name);
        }
        match name {
            "mc:AlternateContent" => {
                self.alt_choice_matched.pop();
            }
            "w:sdtContent" if self.sdt_stack.last().copied().flatten().is_some() => {
                self.checkbox_sdt_content_depth = self.checkbox_sdt_content_depth.saturating_sub(1);
            }
            "w:sdt" => {
                if let Some(Some(checked)) = self.sdt_stack.pop() {
                    if let Some(top) = self.paras.last_mut() {
                        if top.task_checkbox.is_none() && top.runs.is_empty() {
                            top.task_checkbox = Some(checked);
                            top.strip_task_space = true;
                        }
                    }
                }
            }
            "w:t" => self.in_t = false,
            "w:delText" => self.in_del_text = false,
            "w:ins" | "w:del" if !self.in_ppr && !self.in_rpr => {
                self.revision_stack.pop();
            }
            "w:instrText" => self.in_instruction = false,
            "w:fldSimple" => {
                self.simple_field = None;
                self.field_code = None;
            }
            "w:sectPr" if self.tbl_depth == 0 => {
                self.in_sect_pr = false;
                let ordinal = self.section_types.len();
                self.section_types.push(self.section_type.take());
                let first_section = self.section_raw_setups.is_empty();
                if self.section_raw_setups.len() <= MAX_SECTION_BREAKS {
                    self.section_raw_setups.push(RawSectionSetup {
                        margins: self.section_margins,
                        paper: self.section_paper,
                        gutter: self.section_gutter,
                        paper_source: self.section_paper_source,
                        direction: self.section_direction,
                        doc_grid: self.section_doc_grid,
                        text_direction: self.section_text_direction,
                    });
                }
                if self.first_margins.is_none() && self.section_margins.is_some() {
                    self.first_gutter = self.section_gutter;
                }
                self.first_margins = self.first_margins.or(self.section_margins);
                self.first_paper = self.first_paper.or(self.section_paper);
                if first_section {
                    self.first_paper_source = self.section_paper_source;
                    self.first_direction = self.section_direction;
                    self.first_doc_grid = self.section_doc_grid;
                    self.first_text_direction = self.section_text_direction;
                }
                let sec = self.cur_section;
                let tpg = self.section_title_pg;
                if sec == 0 {
                    self.title_pg = tpg;
                }
                for r in self.frame_refs.iter_mut().rev() {
                    if r.section != sec {
                        break;
                    }
                    r.section_title_pg = tpg;
                }
                self.cur_section += 1;
                let cols = self.section_cols.take();
                let (look, specs) = self.col_look.finish(cols);
                let look = look.filter(|_| cols.is_some());
                let specs = specs.filter(|_| cols.is_some());
                if let Some(top) = self.paras.last_mut() {
                    top.sect_end = Some(cols);
                    top.sect_look = look;
                    top.sect_specs = specs;
                    top.section_ordinal = Some(ordinal);
                } else {
                    self.apply_section_cols(cols, look, specs);
                }
            }
            "w:rPr" => {
                self.in_rpr = false;
                self.w14_fx_ctx = 0;
                if let Some(top) = self.paras.last_mut().filter(|_| self.in_ppr) {
                    word_blocks::end_ppr_child(top, name);
                }
            }
            "w:pBdr" if self.in_ppr => {
                if let Some(top) = self.paras.last_mut() {
                    word_blocks::end_ppr_child(top, name);
                }
            }
            "w:pPr" => self.in_ppr = false,
            "w:r" => {
                if let Some((field, written)) = self.simple_field {
                    if !written {
                        self.push_field_run(field)?;
                        self.simple_field = Some((field, true));
                    }
                } else if self.result_field.is_none() && self.checkbox_sdt_content_depth == 0 {
                    if let Some(top) = self.paras.last_mut() {
                        if top.strip_task_space && !self.cur_text.is_empty() {
                            top.strip_task_space = false;
                            if self.cur_text == " " {
                                self.cur_text.clear();
                            } else if let Some(rest) = self.cur_text.strip_prefix(' ') {
                                self.cur_text = rest.to_string();
                            }
                        }
                        if !self.cur_text.is_empty() {
                            self.flush_current_run_text()?;
                        }
                    }
                }
                self.cur_text.clear();
                self.in_run = false;
                self.in_rpr = false;
                self.in_t = false;
                self.in_del_text = false;
            }
            "w:hyperlink" => self.link = None,
            "w:p" => {
                self.finish_paragraph(resolver, raw_p_xml)?;
                // A kept field (date, time, reference, number) lives in one paragraph: one that never ends closes here.
                self.field_code = None;
            }
            "w:tblPr" | "w:tblGrid" | "w:tcBorders" | "w:tcPr"
                if self.tbl_depth == 1 && !self.in_ppr && !self.in_rpr =>
            {
                self.table_state.on_end(name);
            }
            "w:tc" if self.tbl_depth == 1 => {
                let (text, spans, rich_paras) = join_rich_cell_paragraphs(&self.cell_paras);
                self.cell_paras.clear();
                self.text_budget.charge_cell(text.len(), "DOCX 표 셀")?;
                let (row, col) = self.table.next_coord();
                let (fill, borders, images) = self.table_state.finish_cell(self.cell_span);
                if self.cell_v_merge != VMerge::Continue {
                    if !spans.is_empty() {
                        self.table.push_cell_links(row, col, &spans);
                    }
                    if let Some(paras) = rich_paras {
                        if self.table.cell_paragraphs_len() < MAX_CELL_PARAGRAPH_ENTRIES {
                            self.text_budget.charge(
                                estimate_cell_paragraphs_bytes(&paras),
                                "DOCX 표 셀 문단 서식",
                            )?;
                            self.table.push_cell_paragraphs(row, col, paras);
                        }
                    }
                    self.table.push_cell_style(row, col, fill, borders);
                    if !images.is_empty() {
                        self.table.push_cell_images(row, col, images);
                    }
                }
                self.push_cell(text)?;
            }
            "w:tr" if self.tbl_depth == 1 => {
                self.table.end_row();
                self.table_state.finish_row();
            }
            "w:tbl" => {
                self.tbl_depth = self.tbl_depth.saturating_sub(1);
                if self.tbl_depth == 0 && !self.table.is_empty() {
                    self.text_budget.charge_block(0, "DOCX 표")?;
                    let (mut table, dropped) =
                        std::mem::take(&mut self.table).finish(&mut self.text_budget)?;
                    if let Some(widths) = self.table_state.resolve_col_widths(table.column_count())
                    {
                        table.col_widths_twips = widths;
                    }
                    table.header_rows = self.table_state.header_rows.min(table.rows.len() as u32);
                    self.dropped_merges += dropped;
                    self.blocks.push(RichBlock::Table(table));
                }
            }
            _ => {}
        }
        Ok(())
    }

    fn push_cell(&mut self, text: String) -> Result<(), ConsorsOfficeError> {
        let span = self.cell_span;
        match self.cell_v_merge {
            VMerge::None => self.table.spanning(text, span, &mut self.text_budget)?,
            VMerge::Restart => self.table.restart(text, span, &mut self.text_budget)?,
            VMerge::Continue => self
                .table
                .continue_above(text, span, &mut self.text_budget)?,
        }
        Ok(())
    }

    /// Reads a `word/charts/chart*.xml` part referenced by a `<c:chart r:id="..."/>` drawing.
    fn on_chart(
        &mut self,
        rel_id: &str,
        width_emu: u32,
        height_emu: u32,
        alt: Option<String>,
        media: &DocxMedia<'_>,
    ) -> Result<(), ConsorsOfficeError> {
        if self.tbl_depth > 0 || self.paras.is_empty() {
            self.warn_once("표 안의 차트는 가져오지 않았습니다.".to_string());
            return Ok(());
        }
        self.chart_count += 1;
        if self.chart_count > crate::MAX_DOC_CHARTS {
            return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                "DOCX 차트가 문서당 한도({}개)를 넘었습니다.",
                crate::MAX_DOC_CHARTS
            )));
        }
        let Some(xml) = media.chart_xml(rel_id)? else {
            self.warn_once("가져오지 못한 차트가 있습니다.".to_string());
            return Ok(());
        };
        match crate::rich_doc_chart::parse_docx_chart_xml(xml, width_emu, height_emu, alt)? {
            Some(chart) => {
                if let Some(top) = self.paras.last_mut() {
                    top.charts.push(chart);
                }
            }
            None => self.warn_once("가져오지 못한 차트가 있습니다.".to_string()),
        }
        Ok(())
    }

    /// Records the picture of a `w:drawing` in the open paragraph or table cell, or a warning when skipped.
    fn on_drawing(
        &mut self,
        events: &[XmlEvent<'_>],
        media: &DocxMedia<'_>,
    ) -> Result<(), ConsorsOfficeError> {
        let img = match drawing_picture(events, media) {
            DrawingOutcome::Picture(img) => img,
            DrawingOutcome::ExternalBlocked(ext) => {
                if self.tbl_depth == 0 {
                    self.warn_once(
                        "외부 연결 그림의 자동 다운로드를 차단했습니다. 저장 시 원본 외부 연결 관계는 유지됩니다."
                            .to_string(),
                    );
                    self.external_image_count += 1;
                    if self.external_image_count > crate::MAX_EXTERNAL_IMAGES_PER_DOCUMENT {
                        return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                            "DOCX 외부 연결 그림이 문서당 한도({}개)를 넘었습니다.",
                            crate::MAX_EXTERNAL_IMAGES_PER_DOCUMENT
                        )));
                    }
                    if let Some(top) = self.paras.last_mut() {
                        top.external_images.push(ext);
                    }
                } else {
                    self.warn_once(
                        "표 안의 외부 연결 그림의 자동 다운로드를 차단했습니다.".to_string(),
                    );
                }
                return Ok(());
            }
            DrawingOutcome::Skipped(note) => {
                self.warn_once(note);
                return Ok(());
            }
        };
        if self.tbl_depth > 1
            || (self.tbl_depth == 1 && !self.table_state.in_cell)
            || self.paras.is_empty()
        {
            self.warn_once("표 안의 그림은 가져오지 않았습니다.".to_string());
            return Ok(());
        }
        self.image_count += 1;
        self.image_bytes = self.image_bytes.saturating_add(img.bytes().len());
        if self.image_count > MAX_IMAGES_PER_DOCUMENT || self.image_bytes > MAX_TOTAL_IMAGE_BYTES {
            return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                "DOCX 그림이 문서당 한도(개수·합계 크기)를 넘었습니다.".to_string(),
            ));
        }
        if self.tbl_depth == 1 {
            self.table_state.cell_images.push(img);
        } else if let Some(top) = self.paras.last_mut() {
            top.images.push(img);
        }
        Ok(())
    }

    fn warn_once(&mut self, note: String) {
        if !self.warnings.contains(&note) {
            self.warnings.push(note);
        }
    }

    fn apply_section_cols(
        &mut self,
        cols: Option<RichColumns>,
        look: Option<crate::rich_word_blocks::RichColumnLook>,
        specs: Option<Box<[crate::rich_word_blocks::RichColumnSpec]>>,
    ) {
        if cols.is_some() {
            for block in &mut self.blocks[self.sect_block_start..] {
                if let RichBlock::Paragraph(p) = block {
                    p.columns = cols;
                    p.word.column_look = look;
                    p.word.column_specs = specs.clone();
                }
            }
        }
        self.sect_block_start = self.blocks.len();
    }

    fn finish_paragraph(
        &mut self,
        resolver: &Resolver<'_>,
        raw_p_xml: Option<&str>,
    ) -> Result<(), ConsorsOfficeError> {
        let Some(mut p) = self.paras.pop() else {
            return Ok(());
        };
        let sect_end = p.sect_end.take();
        let sect_look = p.sect_look.take();
        let sect_specs = p.sect_specs.take();
        let section_ordinal = p.section_ordinal.take();
        let images = std::mem::take(&mut p.images);
        let external_images = std::mem::take(&mut p.external_images);
        let charts = std::mem::take(&mut p.charts);
        if self.tbl_depth > 0 {
            let para = resolver.finish(p);
            self.note_cell_paragraph(&para);
            let extra = para.runs.iter().fold(0usize, |acc, r| {
                acc.saturating_add(run_extra_metadata_bytes(r))
            });
            self.text_budget.charge_block(extra, "DOCX 표 문단")?;
            self.cell_paras.push(para);
        } else if !p.zones.is_empty() {
            let mut zones = std::mem::take(&mut p.zones);
            let last_jc = p.jc.take().unwrap_or_else(|| "left".to_string());
            let last_runs = std::mem::take(&mut p.runs);
            zones.push((last_jc, last_runs));
            for (jc, runs) in zones {
                if runs.iter().any(run_keeps_paragraph) {
                    self.text_budget.charge_block(0, "DOCX 문단")?;
                    let zone_state = ParaState {
                        runs,
                        style_id: p.style_id.clone(),
                        jc: Some(jc),
                        ..ParaState::default()
                    };
                    self.blocks
                        .push(RichBlock::Paragraph(Box::new(resolver.finish(zone_state))));
                }
            }
            self.blocks.extend(images.into_iter().map(RichBlock::Image));
            self.blocks.extend(
                external_images
                    .into_iter()
                    .map(|e| RichBlock::ExternalImage(Box::new(e))),
            );
            self.blocks
                .extend(charts.into_iter().map(|c| RichBlock::Chart(Box::new(c))));
        } else {
            let carried = p.page_break_before;
            let after = p.page_break_after;
            let (col_carried, col_after) = (p.word.column_break_before, p.column_break_after);
            let has_sibling_objects = !images.is_empty()
                || !external_images.is_empty()
                || !charts.is_empty()
                || !p.word.text_boxes.is_empty();
            let mut kept = false;
            if p.runs.iter().any(run_keeps_paragraph) || !p.word.text_boxes.is_empty() {
                self.text_budget.charge_block(0, "DOCX 문단")?;
                let mut paragraph = resolver.finish(p);
                let pending_pb = std::mem::take(&mut self.pending_page_break);
                let pending_cb = std::mem::take(&mut self.pending_column_break);
                paragraph.page_break_before |= pending_pb;
                paragraph.word.column_break_before |= pending_cb;
                if !has_sibling_objects
                    && !pending_pb
                    && !pending_cb
                    && sect_end.is_none()
                    && section_ordinal.is_none()
                {
                    if let Some(raw) = raw_p_xml {
                        let next_bytes = self.preserved_xml_bytes.saturating_add(raw.len());
                        if next_bytes <= crate::docx_lossless::MAX_PRESERVED_DOC_XML_BYTES {
                            if let Some(clean_raw) =
                                crate::docx_lossless::validate_preserved_docx_paragraph(raw)
                            {
                                let fp =
                                    crate::docx_lossless::docx_paragraph_fingerprint(&paragraph);
                                self.preserved_xml_bytes =
                                    self.preserved_xml_bytes.saturating_add(clean_raw.len());
                                paragraph.word.source_xml.set(
                                    crate::docx_lossless::RichPreservedParagraphXml {
                                        raw_xml: clean_raw,
                                        fingerprint: fp,
                                    },
                                );
                            }
                        }
                    }
                }
                self.blocks.push(RichBlock::Paragraph(Box::new(paragraph)));
                kept = true;
            }
            self.pending_page_break |= (carried && !kept) || after;
            self.pending_column_break |= (col_carried && !kept) || col_after;
            self.blocks.extend(images.into_iter().map(RichBlock::Image));
            self.blocks.extend(
                external_images
                    .into_iter()
                    .map(|e| RichBlock::ExternalImage(Box::new(e))),
            );
            self.blocks
                .extend(charts.into_iter().map(|c| RichBlock::Chart(Box::new(c))));
            if let Some(ordinal) =
                section_ordinal.filter(|_| self.section_marks.len() < MAX_SECTION_BREAKS)
            {
                self.section_marks.push((self.blocks.len(), ordinal));
            }
            if let Some(cols) = sect_end {
                self.apply_section_cols(cols, sect_look, sect_specs);
            }
        }
        Ok(())
    }
}

#[cfg(test)]
#[path = "rich_read_ooxml/tests.rs"]
mod tests;
