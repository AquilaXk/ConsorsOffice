//! ODT reader producing a [`RichDocument`] from `content.xml` and `styles.xml` inside a
//! PD-262-validated `doc_engine::opc::OpcPackage`.

use std::collections::HashMap;

use super::read_frame::{finalize_odt_document, resolve_style_parents, OdtListStyle};
use super::read_notes::OdtNotesState;
pub(crate) use super::read_styles::length_emu;
use super::read_styles::{merge_span_fmt, read_styles_into, StyleProps};
use super::read_table::{read_frame, OdtTableState, OdtTableStylesMap};
use crate::decode_budget::DecodeBudget;
use crate::doc_engine::{decode_xml_part_strict, part_bytes_ci};
use crate::rich_document::{safe_link_target, RichToc, RichTocSource};
use crate::rich_image::{safe_package_path, ImageBudget};
use crate::rich_table::{
    estimate_cell_paragraphs_bytes, join_rich_cell_paragraphs, run_extra_metadata_bytes,
    TableAssembler, MAX_CELL_PARAGRAPH_ENTRIES, MAX_PADDED_COLUMNS,
};
use crate::rich_toc_source::{safe_caption_label, safe_switches};
use crate::rich_xml::{check_paragraph_depth, take_toc_page, toc_role_from_name, CharFmt};
use crate::xml_stream::{attr, Attrs, XmlEvent, XmlReader};
use crate::{
    ConsorsOfficeError, OdfCodec, RichBlock, RichColumns, RichDocument, RichField, RichImage,
    RichListKind, RichParagraph, RichRun,
};

pub(super) const SPACES_64: &str =
    "                                                                ";

pub(super) struct Para {
    pub(super) runs: Vec<RichRun>,
    pub(super) style: StyleProps,
    pub(super) outline: u8,
    pub(super) toc: Option<RichToc>,
    pub(super) toc_source: Option<RichTocSource>,
    /// Number of a `_Toc` bookmark that starts in the paragraph.
    pub(super) bookmark: Option<u32>,
    /// The entry style is not the `Plain` (blank tab fill) variant.
    pub(super) toc_dots: bool,
    pub(super) base: CharFmt,
    pub(super) images: Vec<RichImage>,
}

pub(super) const MAX_REPEATED_SPACES: usize = 1024;
const MAX_OUTLINE_LEVEL: u8 = 9;
const UNSUPPORTED_OBJECT_NOTE: &str = "그림·도형·OLE 개체는 가져오지 않았습니다.";

/// A positive count attribute; unreadable values are 1 and huge ones saturate.
pub(super) fn count_attr(attrs: &Attrs<'_>, name: &str) -> u32 {
    attr(attrs, name)
        .and_then(|v| v.trim().parse::<u64>().ok())
        .map_or(1, |v| u32::try_from(v).unwrap_or(u32::MAX).max(1))
}

/// Walker state for ODF `content.xml` events.
pub(super) struct OdtWalker<'a> {
    pub(super) styles: &'a HashMap<String, StyleProps>,
    pub(super) list_styles: &'a HashMap<String, OdtListStyle>,
    table_styles: &'a OdtTableStylesMap,
    pub(super) title: String,
    pub(super) warnings: Vec<String>,
    pub(super) blocks: Vec<RichBlock>,
    paras: Vec<Para>,
    span_fmts: Vec<CharFmt>,
    list_stack: Vec<OdtListStyle>,
    tbl_depth: usize,
    table: TableAssembler,
    table_state: OdtTableState,
    cell_paras: Vec<RichParagraph>,
    /// Row span, column span and repeat count of the open top-level cell.
    cell_shape: (u32, u32, u32),
    /// Merged regions dropped as invalid in this document.
    pub(super) dropped_merges: usize,
    in_automatic_styles: bool,
    /// The columns of the open `text:section`s, innermost last.
    sections: Vec<Option<RichColumns>>,
    budget: ImageBudget,
    text_budget: DecodeBudget,
    /// Address of the open `text:a`, when it is a safe link.
    link: Option<String>,
    /// The last paragraph that held no text asked for a page break; the next one carries it.
    pending_page_break: bool,
    /// Pending `style:master-page-name` carried from an empty paragraph or table start to the next emitted block.
    pending_master_page: Option<String>,
    /// Header and footer text: a page-number field is kept as a field run.
    pub(super) frame_mode: bool,
    in_field: bool,
    active_toc_source: Option<RichTocSource>,
    pub(super) notes: OdtNotesState,
    pub(super) section_master_pages: Vec<(usize, String)>,
}

impl<'a> OdtWalker<'a> {
    pub(super) fn new(
        styles: &'a HashMap<String, StyleProps>,
        list_styles: &'a HashMap<String, OdtListStyle>,
        table_styles: &'a OdtTableStylesMap,
    ) -> Self {
        Self {
            styles,
            list_styles,
            table_styles,
            title: String::new(),
            warnings: Vec::new(),
            blocks: Vec::new(),
            paras: Vec::new(),
            span_fmts: Vec::new(),
            list_stack: Vec::new(),
            tbl_depth: 0,
            table: TableAssembler::default(),
            table_state: OdtTableState::default(),
            cell_paras: Vec::new(),
            cell_shape: (1, 1, 1),
            dropped_merges: 0,
            in_automatic_styles: false,
            sections: Vec::new(),
            budget: ImageBudget::default(),
            text_budget: DecodeBudget::new(),
            link: None,
            pending_page_break: false,
            pending_master_page: None,
            frame_mode: false,
            in_field: false,
            active_toc_source: None,
            notes: OdtNotesState::default(),
            section_master_pages: Vec::new(),
        }
    }

    /// Handles an element start; returns true when the subtree must be skipped.
    pub(super) fn on_start(
        &mut self,
        name: &str,
        attrs: &Attrs<'_>,
    ) -> Result<bool, ConsorsOfficeError> {
        match name {
            "office:document-content" => {
                self.title = attr(attrs, "title").unwrap_or_default().into_owned()
            }
            "office:automatic-styles" | "office:font-face-decls" => self.in_automatic_styles = true,
            "text:section" => {
                let columns = attr(attrs, "text:style-name")
                    .and_then(|n| self.styles.get(n.as_ref()))
                    .and_then(|s| s.columns);
                self.sections.push(columns);
            }
            "office:annotation-end" | "text:change-start" | "text:change-end" | "text:change" => {
                self.notes.on_marker_start(
                    name,
                    attrs,
                    &mut self.paras,
                    &self.span_fmts,
                    self.link.as_deref(),
                    &mut self.text_budget,
                )?;
            }
            "draw:custom-shape" => {
                if !self.warnings.iter().any(|w| w == UNSUPPORTED_OBJECT_NOTE) {
                    self.warnings.push(UNSUPPORTED_OBJECT_NOTE.to_string());
                }
                return Ok(true);
            }
            "text:p" | "text:h" if !self.in_automatic_styles => {
                check_paragraph_depth(self.paras.len())?;
                self.start_paragraph(name, attrs);
            }
            "text:span" if !self.paras.is_empty() => self.start_span(attrs),
            "text:a" => {
                self.link = attr(attrs, "xlink:href")
                    .and_then(|href| safe_link_target(&href).map(str::to_string));
            }
            "text:illustration-index" => {
                let label = attr(attrs, "eo:toc-label")
                    .as_deref()
                    .and_then(safe_caption_label)
                    .map(str::to_string);
                let switches = attr(attrs, "eo:toc-switches")
                    .as_deref()
                    .and_then(safe_switches)
                    .map(str::to_string);
                self.active_toc_source =
                    label.and_then(|l| RichTocSource::Captions { label: l, switches }.checked());
            }
            "text:illustration-index-source" if self.active_toc_source.is_none() => {
                if let Some(label) = attr(attrs, "text:caption-sequence-name")
                    .as_deref()
                    .and_then(safe_caption_label)
                {
                    self.active_toc_source = RichTocSource::Captions {
                        label: label.to_string(),
                        switches: None,
                    }
                    .checked();
                }
            }
            "text:alphabetical-index" => {
                let columns = attr(attrs, "eo:toc-cols")
                    .as_deref()
                    .and_then(|v| v.parse::<u8>().ok())
                    .unwrap_or(1);
                let right_align = attr(attrs, "eo:toc-right")
                    .as_deref()
                    .is_some_and(|v| v == "1" || v.eq_ignore_ascii_case("true"));
                let switches = attr(attrs, "eo:toc-switches")
                    .as_deref()
                    .and_then(safe_switches)
                    .map(str::to_string);
                self.active_toc_source = RichTocSource::Index {
                    columns,
                    right_align,
                    switches,
                }
                .checked();
            }
            "text:bibliography" => {
                let switches = attr(attrs, "eo:toc-switches")
                    .as_deref()
                    .and_then(safe_switches)
                    .map(str::to_string);
                self.active_toc_source = RichTocSource::Bibliography { switches }.checked();
            }
            "text:bookmark-start"
            | "text:bookmark-end"
            | "text:bookmark"
            | "text:date"
            | "text:time"
            | "text:bookmark-ref"
            | "text:sequence"
            | "text:alphabetical-index-mark"
            | "text:bibliography-mark" => self.notes.on_word_start(name, attrs, &mut self.paras),
            "text:page-number" | "text:page-count" | "text:file-name" if self.frame_mode => {
                self.in_field = true;
                let field = match name {
                    "text:page-number" => RichField::PageNumber,
                    "text:page-count" => RichField::TotalPages,
                    _ => RichField::FileName,
                };
                self.notes.push_field_run(
                    &mut self.paras,
                    &self.span_fmts,
                    field,
                    &mut self.text_budget,
                )?;
            }
            "text:tab" => self.push_inline("\t")?,
            "text:line-break" => self.push_inline("\n")?,
            "text:s" => {
                let mut rem = attr(attrs, "text:c")
                    .as_deref()
                    .and_then(|c| c.parse::<usize>().ok())
                    .unwrap_or(1)
                    .min(MAX_REPEATED_SPACES);
                while rem > 0 {
                    let chunk = rem.min(SPACES_64.len());
                    self.push_inline(&SPACES_64[..chunk])?;
                    rem -= chunk;
                }
            }
            "text:list" => {
                let entry = attr(attrs, "text:style-name")
                    .as_deref()
                    .and_then(|n| self.list_styles.get(n))
                    .copied()
                    .or_else(|| self.list_stack.last().copied())
                    .unwrap_or_else(|| OdtListStyle::new(RichListKind::Bullet));
                self.list_stack.push(entry);
            }
            "table:table" => {
                self.tbl_depth += 1;
                if self.tbl_depth == 1 {
                    self.table.reset();
                    self.table_state.reset();
                    if let Some(mp) = attr(attrs, "table:style-name")
                        .and_then(|n| self.styles.get(n.as_ref()))
                        .and_then(|s| s.master_page_name.clone())
                    {
                        if !self.frame_mode {
                            self.pending_master_page = Some(mp);
                        }
                    }
                }
            }
            "table:table-column" if self.tbl_depth == 1 => {
                self.table_state.on_table_column(attrs, self.table_styles);
            }
            "table:table-header-rows" if self.tbl_depth == 1 => {
                self.table_state.in_header_rows = true;
            }
            "table:table-row" if self.tbl_depth == 1 => {
                self.table_state.on_row_start();
                self.table.start_row();
            }
            "table:table-cell" if self.tbl_depth == 1 => {
                self.cell_paras.clear();
                self.cell_shape = (
                    count_attr(attrs, "table:number-rows-spanned"),
                    count_attr(attrs, "table:number-columns-spanned"),
                    count_attr(attrs, "table:number-columns-repeated"),
                );
                self.table_state.start_cell(attrs, self.table_styles);
            }
            "table:covered-table-cell" if self.tbl_depth == 1 => {
                let repeated = count_attr(attrs, "table:number-columns-repeated");
                for _ in 0..repeated.min(self.padding_room()) {
                    self.text_budget.charge_cell(0, "ODT 병합 셀")?;
                    self.table.covered(&mut self.text_budget)?;
                }
            }
            _ => {}
        }
        Ok(false)
    }

    fn start_paragraph(&mut self, name: &str, attrs: &Attrs<'_>) {
        let style_name = attr(attrs, "text:style-name");
        let style = style_name
            .as_deref()
            .and_then(|n| self.styles.get(n))
            .cloned()
            .unwrap_or_default();
        let toc = style_name.as_deref().and_then(|n| {
            let lower = n.to_ascii_lowercase();
            let base = lower.strip_suffix("_20_plain").unwrap_or(&lower);
            if base == "index_20_heading" {
                Some(RichToc::Group)
            } else if base == "bibliography_20_1" || base == "illustration_20_index_20_1" {
                Some(RichToc::Entry(1))
            } else if let Some(rest) = base.strip_prefix("index_20_") {
                rest.parse::<u8>()
                    .ok()
                    .filter(|l| (1..=9).contains(l))
                    .map(RichToc::Entry)
            } else {
                toc_role_from_name(n)
            }
        });
        let toc_source = toc.and_then(|_| self.active_toc_source.clone());
        let outline = if name == "text:h" {
            attr(attrs, "text:outline-level")
                .as_deref()
                .and_then(|l| l.parse::<u8>().ok())
                .unwrap_or(1)
                .clamp(1, MAX_OUTLINE_LEVEL)
        } else {
            0
        };
        let base = if outline > 0 {
            CharFmt::default()
        } else {
            style.fmt.clone()
        };
        self.span_fmts.clear();
        self.span_fmts.push(base.clone());
        self.paras.push(Para {
            runs: Vec::new(),
            style,
            outline,
            toc,
            toc_source,
            bookmark: None,
            toc_dots: !style_name
                .as_deref()
                .is_some_and(|n| n.to_ascii_lowercase().contains("plain")),
            base,
            images: Vec::new(),
        });
    }

    fn start_span(&mut self, attrs: &Attrs<'_>) {
        let cur = self.span_fmts.last().cloned().unwrap_or_default();
        let add = attr(attrs, "text:style-name")
            .as_deref()
            .and_then(|n| self.styles.get(n))
            .map(|s| s.fmt.clone())
            .unwrap_or_default();
        self.span_fmts.push(merge_span_fmt(cur, add));
    }

    pub(super) fn push_inline(&mut self, text: &str) -> Result<(), ConsorsOfficeError> {
        if self.in_field || self.paras.is_empty() {
            return Ok(());
        }
        let link_len = self.link.as_deref().map_or(0, str::len);
        self.text_budget
            .charge_run(text.len().saturating_add(link_len), "ODT 런")?;
        self.notes
            .push_text(&mut self.paras, &self.span_fmts, self.link.as_deref(), text);
        Ok(())
    }

    fn warn_once(&mut self, note: &str) {
        if !self.warnings.iter().any(|w| w == note) {
            self.warnings.push(note.to_string());
        }
    }

    /// Reads a `draw:frame`: an embedded PNG/JPEG becomes a picture of the open paragraph or table cell.
    fn on_frame(
        &mut self,
        events: &[XmlEvent<'_>],
        entry_by_path: &HashMap<&str, &[u8]>,
    ) -> Result<(), ConsorsOfficeError> {
        let Some(frame) = read_frame(events) else {
            self.warn_once(UNSUPPORTED_OBJECT_NOTE);
            return Ok(());
        };
        if self.tbl_depth > 1
            || (self.tbl_depth == 1 && !self.table_state.in_cell)
            || (self.tbl_depth == 0 && self.paras.is_empty())
        {
            self.warn_once("표 안의 그림은 가져오지 않았습니다.");
            return Ok(());
        }
        let resolved = safe_package_path(&frame.href)
            .and_then(|path| entry_by_path.get(path.as_str()).map(|&b| (path, b)));
        let Some((path, data)) = resolved else {
            self.warn_once("외부 링크이거나 찾을 수 없는 그림은 가져오지 않았습니다.");
            return Ok(());
        };
        self.budget.charge(data.len())?;
        let mut image = match RichImage::new(data.to_vec(), frame.alt.as_str()) {
            Ok(image) => image,
            Err(err) => {
                self.warnings
                    .push(format!("그림 '{path}'을 가져오지 않았습니다: {err}"));
                return Ok(());
            }
        };
        frame.apply_to(&mut image);
        if self.tbl_depth == 1 {
            self.table_state.cell_images.push(image);
        } else if let Some(top) = self.paras.last_mut() {
            top.images.push(image);
        }
        Ok(())
    }

    pub(super) fn on_end(&mut self, name: &str) -> Result<(), ConsorsOfficeError> {
        match name {
            "office:automatic-styles" | "office:font-face-decls" => {
                self.in_automatic_styles = false
            }
            "text:a" => self.link = None,
            "text:page-number" | "text:page-count" | "text:file-name" => self.in_field = false,
            "text:date"
            | "text:time"
            | "text:bookmark-ref"
            | "text:sequence"
            | "text:bibliography-mark" => {
                self.notes.word.on_field_end(name);
            }
            "text:illustration-index" | "text:alphabetical-index" | "text:bibliography" => {
                self.active_toc_source = None;
            }
            "table:table-header-rows" if self.tbl_depth == 1 => {
                self.table_state.in_header_rows = false;
            }
            "text:span" if !self.paras.is_empty() => {
                if self.span_fmts.len() > 1 {
                    self.span_fmts.pop();
                }
            }
            "text:list" => {
                self.list_stack.pop();
            }
            "text:section" => {
                self.sections.pop();
            }
            "text:p" | "text:h" if !self.in_automatic_styles => self.finish_paragraph()?,
            "table:table-cell" if self.tbl_depth == 1 => {
                let (text, spans, rich_paras) = join_rich_cell_paragraphs(&self.cell_paras);
                self.cell_paras.clear();
                self.push_cell_with_links(text, &spans, rich_paras.as_deref())?;
            }
            "table:table-row" if self.tbl_depth == 1 => self.table.end_row(),
            "table:table" => {
                self.tbl_depth = self.tbl_depth.saturating_sub(1);
                if self.tbl_depth == 0 && !self.table.is_empty() {
                    if let Some(mp) = self.pending_master_page.take() {
                        self.record_section_master_page(mp);
                    }
                    self.text_budget.charge_block(0, "ODT 표")?;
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

    fn padding_room(&self) -> u32 {
        u32::try_from(MAX_PADDED_COLUMNS.saturating_sub(self.table.row_len())).unwrap_or(0)
    }

    fn push_cell_with_links(
        &mut self,
        text: String,
        spans: &[(u32, u32, String)],
        rich_paras: Option<&[crate::rich_table::RichCellParagraph]>,
    ) -> Result<(), ConsorsOfficeError> {
        let (row_span, col_span, repeated) = self.cell_shape;
        let repeated = repeated.min(self.padding_room()).max(1);
        let (cell_style, cell_images) = self.table_state.finish_cell();
        let para_bytes = rich_paras.map_or(0, estimate_cell_paragraphs_bytes);
        for copy_idx in 0..repeated {
            self.text_budget.charge_cell(text.len(), "ODT 표 셀")?;
            let (rk, ck) = self.table.next_coord();
            if !spans.is_empty() {
                self.table.push_cell_links(rk, ck, spans);
            }
            if let Some(paras) = rich_paras {
                if self.table.cell_paragraphs_len() < MAX_CELL_PARAGRAPH_ENTRIES {
                    self.text_budget.charge(para_bytes, "ODT 표 셀 문단 서식")?;
                    self.table.push_cell_paragraphs(rk, ck, paras.to_vec());
                }
            }
            if let Some((fill, borders)) = cell_style {
                self.table.push_cell_style(rk, ck, fill, borders);
            }
            if !cell_images.is_empty() {
                if copy_idx > 0 {
                    for img in &cell_images {
                        self.budget.charge(img.bytes().len())?;
                    }
                }
                self.table.push_cell_images(rk, ck, cell_images.clone());
            }
            if copy_idx == 0 {
                self.table
                    .anchor(text.clone(), row_span, col_span, &mut self.text_budget)?;
            } else {
                self.table.cell(text.clone(), &mut self.text_budget)?;
            }
        }
        Ok(())
    }

    fn record_section_master_page(&mut self, mp: String) {
        if !self.frame_mode
            && self.section_master_pages.len() <= crate::rich_word_features::MAX_SECTION_BREAKS
        {
            self.section_master_pages.push((self.blocks.len(), mp));
        }
    }

    fn finish_paragraph(&mut self) -> Result<(), ConsorsOfficeError> {
        let Some(mut p) = self.paras.pop() else {
            return Ok(());
        };
        self.notes.word.finish_paragraph(&mut p.runs);
        let toc_page = match p.toc {
            Some(RichToc::Entry(_)) => take_toc_page(&mut p.runs),
            _ => None,
        };
        let text: String = p.runs.iter().map(|r| r.text.as_str()).collect();
        let has_special_run = p.runs.iter().any(|r| {
            r.field.is_some()
                || r.field_code.is_some()
                || r.bookmark_start.is_some()
                || r.bookmark_end.is_some()
                || r.note_ref.is_some()
                || r.comment_id.is_some()
                || r.revision.is_some()
        });
        let images = p.images;
        let (heading_level, outline_level) = if p.toc.is_some() || p.outline == 0 {
            (0, 0)
        } else if p.outline <= 6 {
            (p.outline, 0)
        } else {
            (0, p.outline)
        };
        if self.tbl_depth > 0 {
            let extra = p.runs.iter().fold(0usize, |acc, r| {
                acc.saturating_add(run_extra_metadata_bytes(r))
            });
            self.text_budget.charge_block(extra, "ODT 표 문단")?;
            self.cell_paras.push(RichParagraph {
                runs: p.runs,
                alignment: p.style.align,
                heading_level,
                line_spacing: p.style.line_spacing,
                word: crate::rich_word_blocks::RichParagraphWord {
                    outline_level,
                    ..Default::default()
                },
                ..RichParagraph::default()
            });
        } else if text.trim().is_empty() && !has_special_run {
            self.pending_page_break |= p.style.page_break_before;
            if let Some(mp) = p.style.master_page_name.take() {
                if !self.frame_mode {
                    self.pending_master_page = Some(mp);
                }
            }
        } else {
            let pending = self.pending_master_page.take();
            if let Some(mp) = p.style.master_page_name.take().or(pending) {
                self.record_section_master_page(mp);
            }
            self.text_budget.charge_block(0, "ODT 문단")?;
            let (list, task_checked, list_level, list_number) = if p.outline > 0 || p.toc.is_some()
            {
                (None, false, 0, None)
            } else if let Some(entry) = self.list_stack.last() {
                let lvl = (self.list_stack.len() - 1).min(8) as u8;
                let num = (entry.kind == RichListKind::Ordered)
                    .then(|| entry.levels[usize::from(lvl)])
                    .flatten()
                    .filter(|&n| n != crate::RichListNumber::default());
                (
                    Some(entry.kind),
                    entry.kind == RichListKind::Task && entry.checked,
                    lvl,
                    num,
                )
            } else if let Some(kind) = p.style.list_kind {
                (Some(kind), false, 0, None)
            } else if p.style.list_margin {
                (Some(RichListKind::Bullet), false, 0, None)
            } else {
                (None, false, 0, None)
            };
            self.blocks
                .push(RichBlock::Paragraph(Box::new(RichParagraph {
                    list_level,
                    list_number,
                    task_checked,
                    runs: p.runs,
                    alignment: p.style.align,
                    heading_level,
                    word: crate::rich_word_blocks::RichParagraphWord {
                        outline_level,
                        ..Default::default()
                    },
                    list,
                    left_indent_twips: p.style.left_twips,
                    right_indent_twips: p.style.right_twips,
                    first_line_indent_twips: p.style.first_line_twips,
                    line_spacing: p.style.line_spacing,
                    space_before_twips: p.style.space_before_twips,
                    space_after_twips: p.style.space_after_twips,
                    toc: p.toc,
                    toc_source: p.toc_source.map(Box::new),
                    bookmark: p.bookmark,
                    toc_page,
                    toc_dots: toc_page.is_some() && p.toc_dots,
                    page_break_before: p.style.page_break_before
                        | std::mem::take(&mut self.pending_page_break),
                    keep_next: p.style.keep_next,
                    keep_lines: p.style.keep_lines,
                    widow_control: p.style.widow_control,
                    columns: self.sections.last().copied().flatten(),
                    ..RichParagraph::default()
                })));
        }
        if self.tbl_depth == 0 && !images.is_empty() {
            if let Some(mp) = self.pending_master_page.take() {
                self.record_section_master_page(mp);
            }
            self.blocks.extend(images.into_iter().map(RichBlock::Image));
        }
        self.span_fmts.clear();
        let base = self
            .paras
            .last()
            .map_or_else(CharFmt::default, |q| q.base.clone());
        self.span_fmts.push(base);
        Ok(())
    }
}

/// Decodes `content.xml` and `styles.xml` of an already-opened PD-262-checked ODT `OpcPackage`.
pub(super) fn read_odt_from_pkg(
    pkg: &crate::doc_engine::opc::OpcPackage,
) -> Result<(RichDocument, Vec<String>), ConsorsOfficeError> {
    let entry_by_path: HashMap<&str, &[u8]> = pkg
        .entries
        .iter()
        .map(|(k, v)| (k.as_str(), v.bytes()))
        .collect();
    if let Some((_, m)) = part_bytes_ci(pkg, "mimetype") {
        let mt = std::str::from_utf8(m).unwrap_or_default().trim();
        if mt != OdfCodec::MIMETYPE_ODT && mt != "application/vnd.oasis.opendocument.text-template"
        {
            return Err(ConsorsOfficeError::SignatureMismatch {
                expected: crate::ContainerFamily::ZipOdf,
                detail: "ODF mimetype이 텍스트 문서(ODT)가 아닙니다.".to_string(),
            });
        }
    }
    let (_, content_bytes) = part_bytes_ci(pkg, "content.xml").ok_or_else(|| {
        ConsorsOfficeError::CorruptedContainer(
            "ODF 필수 엔트리 'content.xml'이 누락되었습니다.".to_string(),
        )
    })?;
    let xml = decode_xml_part_strict(content_bytes, "content.xml")?;
    let styles_xml = part_bytes_ci(pkg, "styles.xml")
        .map(|(_, b)| decode_xml_part_strict(b, "styles.xml"))
        .transpose()?;

    let mut styles: HashMap<String, StyleProps> = HashMap::new();
    let mut list_styles: HashMap<String, OdtListStyle> = HashMap::new();
    let mut table_styles = OdtTableStylesMap::default();
    if let Some(s_xml) = styles_xml.as_deref() {
        read_styles_into(s_xml, &mut styles, &mut list_styles, &mut table_styles)?;
    }
    read_styles_into(&xml, &mut styles, &mut list_styles, &mut table_styles)?;
    resolve_style_parents(&mut styles);

    let mut walker = OdtWalker::new(&styles, &list_styles, &table_styles);
    walker.notes.init_annotation_ends(&xml)?;
    let mut reader = XmlReader::new(&xml);
    while let Some(event) = reader.next_event()? {
        match event {
            XmlEvent::Start {
                name: "draw:frame", ..
            } => {
                let frame = reader.collect_subtree(event)?;
                walker.on_frame(&frame, &entry_by_path)?;
            }
            XmlEvent::Start {
                name: name @ ("text:tracked-changes" | "text:note" | "office:annotation"),
                ..
            } => {
                let sub = reader.collect_subtree(event)?;
                walker.notes.on_subtree(
                    name,
                    &sub,
                    &mut walker.paras,
                    walker.link.as_deref(),
                    &mut walker.text_budget,
                )?;
            }
            XmlEvent::Start { name, ref attrs } => {
                if walker.on_start(name, attrs)? {
                    reader.skip_subtree()?;
                }
            }
            XmlEvent::Text(text) => walker.push_inline(&text)?,
            XmlEvent::End(name) => walker.on_end(name)?,
        }
    }
    finalize_odt_document(
        walker,
        styles_xml.as_deref(),
        part_bytes_ci(pkg, "meta.xml").map(|(_, b)| b),
        &entry_by_path,
    )
}
