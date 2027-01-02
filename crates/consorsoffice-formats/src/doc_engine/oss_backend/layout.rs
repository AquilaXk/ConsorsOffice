//! CJK/Latin text measurement (`parley 0.13`) and block/table box layout (`taffy 0.17`).
//!
//! Uses `parley::FontContext` + `parley::LayoutContext` for real Unicode UAX #14 CJK/Latin
//! line breaking, shaping, and line/glyph metrics, and `taffy::TaffyTree` (`Display::Grid` +
//! `Display::Flex`) for table cell placement (`w:tblGrid`, `w:gridSpan`, `w:vMerge`, nested
//! tables) and vertical block stacking. Zero `docx4` usage.

use std::collections::HashMap;

use parley::{
    Alignment, AlignmentOptions, FontContext, FontFamily, FontStyle, FontWeight, LayoutContext,
    LineHeight, PositionedLayoutItem, StyleProperty, WordBreak,
};
use taffy::prelude::{
    auto, length, line, span, AvailableSpace, Dimension, Display, FlexDirection,
    GridTemplateComponent, Line, Size, Style as TaffyStyle, TaffyTree,
};

use crate::font_layer::{FontResolver, FontSubstitutionBadge, InstalledFontProvider};
use crate::paint_ir::{ColorRgba, RectPt};
use crate::ConsorsOfficeError;

use super::package::{
    DocBlock, DocInlineImage, DocParagraph, DocRunItem, DocTable, NumberingCatalog, VMergeKind,
};
use super::style::{
    contains_cjk, LineSpacingMode, ParaAlign, ResolvedParagraphStyle, ResolvedRunStyle, StyleSheet,
};

const CELL_PAD_X_PT: f64 = 4.0;
const CELL_PAD_Y_PT: f64 = 3.0;
const MIN_TABLE_COL_PT: f64 = 18.0;
const DEFENSE_MAX_TABLE_ROWS: usize = 4_096;
const DEFENSE_MAX_TABLE_COLS: usize = 256;
const DEFENSE_MAX_TABLE_CELLS: usize = 100_000;

/// One styled text span inside a concatenated paragraph string.
#[derive(Debug, Clone)]
pub struct StyledTextSpan {
    pub text_start: usize,
    pub text_end: usize,
    pub style: ResolvedRunStyle,
    pub source_byte_range: (usize, usize),
}

/// One laid-out text fragment positioned relative to its paragraph origin.
#[derive(Debug, Clone)]
pub struct LaidTextFragment {
    pub text: String,
    pub style: ResolvedRunStyle,
    pub source_byte_range: (usize, usize),
    pub x_pt: f64,
    pub y_pt: f64,
    pub width_pt: f64,
    pub height_pt: f64,
    pub baseline_y_pt: f64,
    pub glyph_advances_pt: Vec<f64>,
}

/// One visual line produced by `parley` for a paragraph.
#[derive(Debug, Clone)]
pub struct LaidLine {
    pub y_pt: f64,
    pub height_pt: f64,
    pub baseline_y_pt: f64,
    pub fragments: Vec<LaidTextFragment>,
}

/// One positioned inline image inside a paragraph.
#[derive(Debug, Clone)]
pub struct LaidImage {
    pub image: DocInlineImage,
    pub x_pt: f64,
    pub y_pt: f64,
    pub width_pt: f64,
    pub height_pt: f64,
}

/// Measured and positioned paragraph block ready for pagination and Paint IR emission.
#[derive(Debug, Clone)]
pub struct LaidParagraph {
    pub node_id: String,
    pub byte_range: (usize, usize),
    pub style: ResolvedParagraphStyle,
    pub list_marker: Option<(String, ResolvedRunStyle, f64)>,
    pub lines: Vec<LaidLine>,
    pub images: Vec<LaidImage>,
    pub footnote_refs: Vec<u32>,
    pub has_inline_page_break: bool,
    pub from_textbox: bool,
    pub width_pt: f64,
    pub height_pt: f64,
}

/// One laid-out table cell positioned relative to its parent table origin via `taffy`.
#[derive(Debug, Clone)]
pub struct LaidTableCell {
    pub row_index: usize,
    pub col_index: usize,
    pub col_span: usize,
    pub row_span: usize,
    pub rect_pt: RectPt,
    pub shading: Option<ColorRgba>,
    pub byte_range: (usize, usize),
    pub blocks: Vec<LaidBlock>,
}

/// Measured and positioned table block (recursive for nested tables).
#[derive(Debug, Clone)]
pub struct LaidTable {
    pub node_id: String,
    pub byte_range: (usize, usize),
    pub width_pt: f64,
    pub height_pt: f64,
    pub border_color: ColorRgba,
    pub border_width_pt: f64,
    pub cells: Vec<LaidTableCell>,
}

/// Unified laid-out document block.
#[derive(Debug, Clone)]
pub enum LaidBlock {
    Paragraph(Box<LaidParagraph>),
    Table(LaidTable),
}

impl LaidBlock {
    /// Total vertical height of this block in points (excluding inter-paragraph spacing).
    #[must_use]
    pub fn height_pt(&self) -> f64 {
        match self {
            Self::Paragraph(p) => p.height_pt,
            Self::Table(t) => t.height_pt,
        }
    }

    /// Top margin (`space_before_pt`) before this block.
    #[must_use]
    pub fn space_before_pt(&self) -> f64 {
        match self {
            Self::Paragraph(p) => p.style.space_before_pt,
            Self::Table(_) => 4.0,
        }
    }

    /// Bottom margin (`space_after_pt`) after this block.
    #[must_use]
    pub fn space_after_pt(&self) -> f64 {
        match self {
            Self::Paragraph(p) => p.style.space_after_pt,
            Self::Table(_) => 6.0,
        }
    }
}

/// Reusable `parley` text layout context paired with style/list tracking state.
pub struct DocLayoutEngine {
    font_cx: FontContext,
    layout_cx: LayoutContext<usize>,
    list_counters: HashMap<(u32, u8), u32>,
}

impl Default for DocLayoutEngine {
    fn default() -> Self {
        Self::new()
    }
}

impl DocLayoutEngine {
    /// Creates a new layout engine initializing `parley`'s font and shaping contexts once.
    #[must_use]
    pub fn new() -> Self {
        Self {
            font_cx: FontContext::new(),
            layout_cx: LayoutContext::new(),
            list_counters: HashMap::new(),
        }
    }

    /// Lays out a slice of [`DocBlock`]s inside `available_width_pt`.
    #[expect(
        clippy::too_many_arguments,
        reason = "block layout shares style/numbering/font resolver context across paragraphs and tables"
    )]
    pub fn layout_blocks<P: InstalledFontProvider>(
        &mut self,
        blocks: &[DocBlock],
        available_width_pt: f64,
        styles: &StyleSheet,
        numbering: &NumberingCatalog,
        max_style_depth: usize,
        resolver: &FontResolver<P>,
        badges: &mut Vec<FontSubstitutionBadge>,
    ) -> Result<Vec<LaidBlock>, ConsorsOfficeError> {
        let mut out = Vec::with_capacity(blocks.len());
        for block in blocks {
            match block {
                DocBlock::Paragraph(p) => {
                    let laid = self.layout_paragraph(
                        p,
                        available_width_pt,
                        styles,
                        numbering,
                        max_style_depth,
                        resolver,
                        badges,
                    )?;
                    out.push(LaidBlock::Paragraph(Box::new(laid)));
                }
                DocBlock::Table(tbl) => {
                    let laid = self.layout_table(
                        tbl,
                        available_width_pt,
                        styles,
                        numbering,
                        max_style_depth,
                        resolver,
                        badges,
                    )?;
                    out.push(LaidBlock::Table(laid));
                }
            }
        }
        Ok(out)
    }

    /// Measures and breaks one [`DocParagraph`] using `parley 0.13` (UAX #14 CJK/Latin line
    /// breaking) and resolves its fonts through [`FontResolver`].
    #[expect(
        clippy::too_many_arguments,
        reason = "paragraph layout takes immutable document context and mutable badge collector"
    )]
    pub fn layout_paragraph<P: InstalledFontProvider>(
        &mut self,
        para: &DocParagraph,
        available_width_pt: f64,
        styles: &StyleSheet,
        numbering: &NumberingCatalog,
        max_style_depth: usize,
        resolver: &FontResolver<P>,
        badges: &mut Vec<FontSubstitutionBadge>,
    ) -> Result<LaidParagraph, ConsorsOfficeError> {
        let p_style = styles.resolve_paragraph(&para.p_pr, max_style_depth)?;

        let mut list_marker: Option<(String, ResolvedRunStyle, f64)> = None;
        let mut effective_left_indent = p_style.indent_left_pt;
        if let Some(num_id) = p_style.num_id {
            let ilvl = p_style.ilvl;
            let start = numbering.start_value(num_id, ilvl);
            let counter = self
                .list_counters
                .entry((num_id, ilvl))
                .and_modify(|c| *c = c.saturating_add(1))
                .or_insert(start);
            let (marker_text, num_indent, hanging) =
                numbering.format_marker(num_id, ilvl, *counter);
            if !marker_text.is_empty() {
                let marker_style = styles.resolve_run(
                    &p_style,
                    &para.p_pr.r_pr,
                    &marker_text,
                    false,
                    max_style_depth,
                    resolver,
                    badges,
                )?;
                effective_left_indent = effective_left_indent.max(num_indent);
                let marker_x = (effective_left_indent - hanging).max(0.0);
                list_marker = Some((marker_text, marker_style, marker_x));
            }
        }

        let text_x_offset = effective_left_indent;
        let text_max_width =
            (available_width_pt - text_x_offset - p_style.indent_right_pt).max(24.0);

        // Flatten runs into a paragraph text buffer + coalesced styled spans + inline images.
        let mut para_text = String::new();
        let mut spans: Vec<StyledTextSpan> = Vec::new();
        let mut raw_images: Vec<DocInlineImage> = Vec::new();
        let mut footnote_refs: Vec<u32> = Vec::new();
        let mut has_inline_page_break = false;

        for run in &para.runs {
            let is_link = run.hyperlink_target.is_some();
            for item in &run.items {
                match item {
                    DocRunItem::Text { text, byte_range } => {
                        if text.is_empty() {
                            continue;
                        }
                        let run_style = styles.resolve_run(
                            &p_style,
                            &run.r_pr,
                            text,
                            is_link,
                            max_style_depth,
                            resolver,
                            badges,
                        )?;
                        let start = para_text.len();
                        para_text.push_str(text);
                        let end = para_text.len();
                        if let Some(prev) = spans.last_mut() {
                            if prev.text_end == start && prev.style.visually_equal(&run_style) {
                                prev.text_end = end;
                                prev.source_byte_range.1 =
                                    prev.source_byte_range.1.max(byte_range.1);
                                continue;
                            }
                        }
                        spans.push(StyledTextSpan {
                            text_start: start,
                            text_end: end,
                            style: run_style,
                            source_byte_range: *byte_range,
                        });
                    }
                    DocRunItem::Tab => {
                        let start = para_text.len();
                        para_text.push('\t');
                        if let Some(prev) = spans.last_mut() {
                            if prev.text_end == start {
                                prev.text_end = para_text.len();
                            }
                        }
                    }
                    DocRunItem::LineBreak => {
                        let start = para_text.len();
                        para_text.push('\n');
                        if let Some(prev) = spans.last_mut() {
                            if prev.text_end == start {
                                prev.text_end = para_text.len();
                            }
                        }
                    }
                    DocRunItem::PageBreak => {
                        has_inline_page_break = true;
                    }
                    DocRunItem::Image(img) => {
                        raw_images.push(img.clone());
                    }
                    DocRunItem::FootnoteRef { id } => {
                        footnote_refs.push(*id);
                    }
                }
            }
        }

        let mut lines = Vec::new();
        let mut cursor_y = 0.0_f64;

        if !para_text.is_empty() && !spans.is_empty() {
            let default_font_size = spans[0].style.font_size_pt as f32;
            let has_cjk = contains_cjk(&para_text);
            let mut builder =
                self.layout_cx
                    .ranged_builder(&mut self.font_cx, &para_text, 1.0, true);
            builder.push_default(StyleProperty::FontSize(default_font_size));
            builder.push_default(StyleProperty::LineHeight(to_parley_line_height(
                p_style.line_spacing,
            )));
            if has_cjk {
                // Keep Korean word clusters (어절) intact across lines while still wrapping cleanly.
                builder.push_default(StyleProperty::WordBreak(WordBreak::KeepAll));
            }
            for (idx, sp) in spans.iter().enumerate() {
                let range = sp.text_start..sp.text_end;
                builder.push(StyleProperty::Brush(idx), range.clone());
                builder.push(
                    StyleProperty::FontSize(sp.style.font_size_pt as f32),
                    range.clone(),
                );
                builder.push(
                    StyleProperty::FontWeight(FontWeight::new(sp.style.weight as f32)),
                    range.clone(),
                );
                builder.push(
                    StyleProperty::FontStyle(if sp.style.italic {
                        FontStyle::Italic
                    } else {
                        FontStyle::Normal
                    }),
                    range.clone(),
                );
                builder.push(
                    StyleProperty::FontFamily(FontFamily::named(&sp.style.font_family)),
                    range,
                );
            }

            let mut layout = builder.build(&para_text);
            let parley_align = match p_style.align {
                ParaAlign::Left => Alignment::Start,
                ParaAlign::Center => Alignment::Center,
                ParaAlign::Right => Alignment::End,
                ParaAlign::Justify => Alignment::Justify,
            };
            layout.set_alignment(parley_align, AlignmentOptions::default());
            layout.break_all_lines(Some(text_max_width as f32));

            // Extract raw parley line ranges and adjust mid-token breaks cleanly so whitespace
            // tokens are never torn in half when a non-CJK/hyphenated token straddles a line edge.
            let raw_lines: Vec<RawParleyLine> = layout
                .lines()
                .map(|ln| {
                    let m = ln.metrics();
                    let min_x = f64::from(m.offset + m.inline_min_coord).max(0.0);
                    let line_h = f64::from(m.line_height).max(f64::from(default_font_size) * 1.15);
                    let baseline_rel = f64::from(m.baseline - m.block_min_coord)
                        .clamp(f64::from(default_font_size) * 0.75, line_h);
                    let mut run_metrics = Vec::new();
                    for item in ln.items() {
                        if let PositionedLayoutItem::GlyphRun(gr) = item {
                            let brush_idx = gr.style().brush;
                            let advs: Vec<f64> = gr
                                .positioned_glyphs()
                                .map(|g| f64::from(g.advance).max(0.0))
                                .collect();
                            run_metrics.push(RawParleyRunMetric {
                                brush_idx,
                                advance_pt: f64::from(gr.advance()).max(0.0),
                                glyph_advances_pt: advs,
                            });
                        }
                    }
                    RawParleyLine {
                        text_range: ln.text_range(),
                        min_x,
                        line_h,
                        baseline_rel,
                        line_adv: f64::from(m.advance).max(0.0),
                        run_metrics,
                    }
                })
                .collect();

            let adjusted_ranges =
                if raw_lines.is_empty() || raw_lines.iter().all(|ln| ln.line_adv <= 0.0) {
                    wrap_unshaped_line_range(&para_text, 0..para_text.len(), &spans, text_max_width)
                } else {
                    snap_line_ranges_to_word_boundaries(&para_text, &raw_lines)
                };

            let fallback_line_h = f64::from(default_font_size) * 1.15;
            let fallback_baseline_rel = f64::from(default_font_size) * 0.85;
            let empty_run_metrics: &[RawParleyRunMetric] = &[];

            for (line_idx, range) in adjusted_ranges.into_iter().enumerate() {
                let raw_ln = raw_lines.get(line_idx.min(raw_lines.len().saturating_sub(1)));
                let min_x = raw_ln.map_or(0.0, |ln| ln.min_x);
                let line_h = raw_ln.map_or(fallback_line_h, |ln| ln.line_h);
                let baseline_rel = raw_ln.map_or(fallback_baseline_rel, |ln| ln.baseline_rel);
                let line_adv = raw_ln.map_or(0.0, |ln| ln.line_adv);
                let run_metrics = raw_ln.map_or(empty_run_metrics, |ln| ln.run_metrics.as_slice());
                let line_y = cursor_y;
                let mut fragments = Vec::new();

                if !range.is_empty() {
                    let mut frag_x = text_x_offset + min_x;
                    for (span_idx, sp) in spans.iter().enumerate() {
                        let seg_start = range.start.max(sp.text_start);
                        let seg_end = range.end.min(sp.text_end);
                        if seg_start >= seg_end {
                            continue;
                        }
                        let seg_text = &para_text[seg_start..seg_end];
                        let trimmed = seg_text.trim_matches(['\r', '\n']);
                        if trimmed.is_empty() {
                            continue;
                        }

                        // Aggregate parley glyph advances for this span on this line when available.
                        let mut glyph_advances = Vec::new();
                        let mut measured_w = 0.0_f64;
                        for rm in run_metrics {
                            if rm.brush_idx == span_idx {
                                measured_w += rm.advance_pt * f64::from(sp.style.width_scale);
                                glyph_advances.extend(
                                    rm.glyph_advances_pt
                                        .iter()
                                        .map(|a| *a * f64::from(sp.style.width_scale)),
                                );
                            }
                        }
                        if measured_w <= 0.0 {
                            measured_w = estimate_text_width_pt(trimmed, &sp.style);
                        }
                        let frag_w = measured_w.min(text_max_width).max(
                            if line_adv > 0.0 && spans.len() == 1 {
                                (line_adv * f64::from(sp.style.width_scale)).min(text_max_width)
                            } else {
                                measured_w.min(text_max_width)
                            },
                        );

                        fragments.push(LaidTextFragment {
                            text: trimmed.to_string(),
                            style: sp.style.clone(),
                            source_byte_range: sp.source_byte_range,
                            x_pt: frag_x,
                            y_pt: line_y,
                            width_pt: frag_w.max(1.0),
                            height_pt: line_h,
                            baseline_y_pt: line_y + baseline_rel,
                            glyph_advances_pt: glyph_advances,
                        });
                        frag_x += frag_w;
                    }
                }

                lines.push(LaidLine {
                    y_pt: line_y,
                    height_pt: line_h,
                    baseline_y_pt: line_y + baseline_rel,
                    fragments,
                });
                cursor_y += line_h;
            }
        }

        // Position inline images below text lines inside the paragraph box.
        let mut images = Vec::with_capacity(raw_images.len());
        for img in raw_images {
            let scale = if img.width_pt > text_max_width && img.width_pt > 0.0 {
                text_max_width / img.width_pt
            } else {
                1.0
            };
            let w = (img.width_pt * scale).max(4.0);
            let h = (img.height_pt * scale).max(4.0);
            images.push(LaidImage {
                image: img,
                x_pt: text_x_offset,
                y_pt: cursor_y,
                width_pt: w,
                height_pt: h,
            });
            cursor_y += h + 4.0;
        }

        // Preserve empty paragraph vertical rhythm.
        if cursor_y <= 0.0 {
            let empty_sz = p_style.base_run_props.font_size_pt.unwrap_or(11.0);
            cursor_y = empty_sz * 1.2;
        }

        Ok(LaidParagraph {
            node_id: para.node_id.clone(),
            byte_range: para.byte_range,
            style: p_style,
            list_marker,
            lines,
            images,
            footnote_refs,
            has_inline_page_break,
            from_textbox: para.from_textbox,
            width_pt: available_width_pt,
            height_pt: cursor_y,
        })
    }

    /// Lays out one [`DocTable`] (handling `w:tblGrid`, `w:gridSpan`, `w:vMerge`, and recursive
    /// nested tables) using `taffy 0.17`'s CSS Grid solver.
    #[expect(
        clippy::too_many_arguments,
        reason = "recursive table layout carries style/numbering/font resolver context"
    )]
    pub fn layout_table<P: InstalledFontProvider>(
        &mut self,
        table: &DocTable,
        available_width_pt: f64,
        styles: &StyleSheet,
        numbering: &NumberingCatalog,
        max_style_depth: usize,
        resolver: &FontResolver<P>,
        badges: &mut Vec<FontSubstitutionBadge>,
    ) -> Result<LaidTable, ConsorsOfficeError> {
        let num_rows = table.rows.len();
        if num_rows == 0 {
            return Ok(LaidTable {
                node_id: table.node_id.clone(),
                byte_range: table.byte_range,
                width_pt: available_width_pt,
                height_pt: 0.0,
                border_color: table.border_color,
                border_width_pt: table.border_width_pt,
                cells: Vec::new(),
            });
        }

        let max_row_cols = table
            .rows
            .iter()
            .map(|r| r.cells.iter().map(|c| c.grid_span.max(1)).sum::<usize>())
            .max()
            .unwrap_or(1)
            .max(1);
        let num_cols = table.col_widths_pt.len().max(max_row_cols).max(1);
        if num_rows > DEFENSE_MAX_TABLE_ROWS
            || num_cols > DEFENSE_MAX_TABLE_COLS
            || num_rows.saturating_mul(num_cols) > DEFENSE_MAX_TABLE_CELLS
        {
            return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                "표 레이아웃 차원({num_rows}x{num_cols})이 보안 상한({DEFENSE_MAX_TABLE_ROWS}행/{DEFENSE_MAX_TABLE_COLS}열/{DEFENSE_MAX_TABLE_CELLS}셀)을 초과했습니다."
            )));
        }

        let col_widths = resolve_table_column_widths(table, num_cols, available_width_pt);
        let table_total_w: f64 = col_widths.iter().sum();

        // Step 1: Map each row's cells onto grid columns and resolve vMerge row spans.
        struct PendingCell {
            row_idx: usize,
            col_idx: usize,
            col_span: usize,
            row_span: usize,
            min_row_height: f64,
            shading: Option<ColorRgba>,
            byte_range: (usize, usize),
            blocks: Vec<LaidBlock>,
            content_height: f64,
        }

        let mut grid_owners: Vec<Vec<Option<usize>>> = vec![vec![None; num_cols]; num_rows];
        let mut pending: Vec<PendingCell> = Vec::new();

        for (r_idx, row) in table.rows.iter().enumerate() {
            let mut c_cursor = 0usize;
            for cell in &row.cells {
                while c_cursor < num_cols && grid_owners[r_idx][c_cursor].is_some() {
                    c_cursor += 1;
                }
                if c_cursor >= num_cols {
                    break;
                }
                let span_cols = cell.grid_span.max(1).min(num_cols - c_cursor);

                if cell.v_merge == VMergeKind::Continue && r_idx > 0 {
                    if let Some(owner_idx) = grid_owners[r_idx - 1][c_cursor] {
                        let owner = &mut pending[owner_idx];
                        owner.row_span = owner.row_span.max(r_idx - owner.row_idx + 1);
                        grid_owners[r_idx][c_cursor..(c_cursor + span_cols)].fill(Some(owner_idx));
                        // Even if malformed DOCX puts text inside a vMerge-continue cell,
                        // append it to the owning cell so zero <w:t> text is ever dropped!
                        if !cell.blocks.is_empty() {
                            let spanned_w: f64 = col_widths[owner.col_idx
                                ..(owner.col_idx + owner.col_span).min(col_widths.len())]
                                .iter()
                                .sum();
                            let inner_w = (spanned_w - CELL_PAD_X_PT * 2.0).max(16.0);
                            let extra = self.layout_blocks(
                                &cell.blocks,
                                inner_w,
                                styles,
                                numbering,
                                max_style_depth,
                                resolver,
                                badges,
                            )?;
                            owner.content_height += measure_block_stack_height(&extra);
                            owner.blocks.extend(extra);
                        }
                        c_cursor += span_cols;
                        continue;
                    }
                }

                let spanned_w: f64 = col_widths[c_cursor..(c_cursor + span_cols).min(num_cols)]
                    .iter()
                    .sum();
                let inner_w = (spanned_w - CELL_PAD_X_PT * 2.0).max(16.0);
                let laid_blocks = self.layout_blocks(
                    &cell.blocks,
                    inner_w,
                    styles,
                    numbering,
                    max_style_depth,
                    resolver,
                    badges,
                )?;
                let content_h = measure_block_stack_height(&laid_blocks) + CELL_PAD_Y_PT * 2.0;

                let idx = pending.len();
                pending.push(PendingCell {
                    row_idx: r_idx,
                    col_idx: c_cursor,
                    col_span: span_cols,
                    row_span: 1,
                    min_row_height: row.min_height_pt.unwrap_or(16.0).max(14.0),
                    shading: cell.shading,
                    byte_range: cell.byte_range,
                    blocks: laid_blocks,
                    content_height: content_h.max(16.0),
                });
                grid_owners[r_idx][c_cursor..(c_cursor + span_cols)].fill(Some(idx));
                c_cursor += span_cols;
            }
        }

        // Step 2: Solve exact cell rectangles using `taffy 0.17` CSS Grid.
        let mut taffy_tree: TaffyTree<()> = TaffyTree::new();
        let mut child_nodes = Vec::with_capacity(pending.len());

        for cell in &pending {
            let cell_h = cell.content_height.max(cell.min_row_height) as f32;
            let node = taffy_tree
                .new_leaf(TaffyStyle {
                    grid_column: Line {
                        start: line((cell.col_idx + 1) as i16),
                        end: span(cell.col_span as u16),
                    },
                    grid_row: Line {
                        start: line((cell.row_idx + 1) as i16),
                        end: span(cell.row_span as u16),
                    },
                    min_size: Size {
                        width: auto(),
                        height: length(cell_h),
                    },
                    ..Default::default()
                })
                .map_err(|e| {
                    eprintln!("doc layout: table cell node failed: {e:?}");
                    ConsorsOfficeError::CorruptedContainer(
                        "표 셀 배치를 계산하지 못했습니다.".to_string(),
                    )
                })?;
            child_nodes.push(node);
        }

        let grid_cols: Vec<GridTemplateComponent<String>> = col_widths
            .iter()
            .map(|&w| GridTemplateComponent::Single(length(w as f32)))
            .collect();
        let root_node = taffy_tree
            .new_with_children(
                TaffyStyle {
                    display: Display::Grid,
                    grid_template_columns: grid_cols,
                    size: Size {
                        width: length(table_total_w as f32),
                        height: auto(),
                    },
                    ..Default::default()
                },
                &child_nodes,
            )
            .map_err(|e| {
                eprintln!("doc layout: table grid container failed: {e:?}");
                ConsorsOfficeError::CorruptedContainer(
                    "표 그리드를 구성하지 못했습니다.".to_string(),
                )
            })?;

        taffy_tree
            .compute_layout(
                root_node,
                Size {
                    width: AvailableSpace::Definite(table_total_w as f32),
                    height: AvailableSpace::MaxContent,
                },
            )
            .map_err(|e| {
                eprintln!("doc layout: table compute_layout failed: {e:?}");
                ConsorsOfficeError::CorruptedContainer(
                    "표 레이아웃을 계산하지 못했습니다.".to_string(),
                )
            })?;

        let root_layout = taffy_tree.layout(root_node).map_err(|e| {
            eprintln!("doc layout: table root layout failed: {e:?}");
            ConsorsOfficeError::CorruptedContainer(
                "표 레이아웃 결과를 읽지 못했습니다.".to_string(),
            )
        })?;
        let mut total_h = f64::from(root_layout.size.height);

        let mut laid_cells = Vec::with_capacity(pending.len());
        for (cell, node) in pending.into_iter().zip(child_nodes) {
            let layout = taffy_tree.layout(node).map_err(|e| {
                eprintln!("doc layout: table cell layout failed: {e:?}");
                ConsorsOfficeError::CorruptedContainer(
                    "표 셀 레이아웃 결과를 읽지 못했습니다.".to_string(),
                )
            })?;
            let rect = RectPt::new(
                f64::from(layout.location.x).max(0.0),
                f64::from(layout.location.y).max(0.0),
                f64::from(layout.size.width).max(1.0),
                f64::from(layout.size.height).max(1.0),
            );
            total_h = total_h.max(rect.bottom());
            laid_cells.push(LaidTableCell {
                row_index: cell.row_idx,
                col_index: cell.col_idx,
                col_span: cell.col_span,
                row_span: cell.row_span,
                rect_pt: rect,
                shading: cell.shading,
                byte_range: cell.byte_range,
                blocks: cell.blocks,
            });
        }

        Ok(LaidTable {
            node_id: table.node_id.clone(),
            byte_range: table.byte_range,
            width_pt: table_total_w,
            height_pt: total_h,
            border_color: table.border_color,
            border_width_pt: table.border_width_pt,
            cells: laid_cells,
        })
    }
}

/// Stacks vertical block heights using `taffy 0.17` Flexbox column layout and returns the
/// vertical y-offsets of each block plus total stacked height.
pub fn compute_block_flow_offsets(
    blocks: &[LaidBlock],
    container_width_pt: f64,
) -> Result<(Vec<f64>, f64), ConsorsOfficeError> {
    if blocks.is_empty() {
        return Ok((Vec::new(), 0.0));
    }
    let mut tree: TaffyTree<()> = TaffyTree::new();
    let mut leaves = Vec::with_capacity(blocks.len());

    for (idx, block) in blocks.iter().enumerate() {
        let top_gap = if idx == 0 {
            0.0
        } else {
            block.space_before_pt()
        };
        let bottom_gap = block.space_after_pt();
        let node = tree
            .new_leaf(TaffyStyle {
                size: Size {
                    width: Dimension::percent(1.0),
                    height: length(block.height_pt().max(1.0) as f32),
                },
                margin: taffy::Rect {
                    top: taffy::LengthPercentageAuto::length(top_gap as f32),
                    bottom: taffy::LengthPercentageAuto::length(bottom_gap as f32),
                    left: taffy::LengthPercentageAuto::length(0.0),
                    right: taffy::LengthPercentageAuto::length(0.0),
                },
                ..Default::default()
            })
            .map_err(|e| {
                eprintln!("doc layout: block flow leaf failed: {e:?}");
                ConsorsOfficeError::CorruptedContainer(
                    "문서 블록 배치를 준비하지 못했습니다.".to_string(),
                )
            })?;
        leaves.push(node);
    }

    let root = tree
        .new_with_children(
            TaffyStyle {
                display: Display::Flex,
                flex_direction: FlexDirection::Column,
                size: Size {
                    width: length(container_width_pt.max(24.0) as f32),
                    height: auto(),
                },
                ..Default::default()
            },
            &leaves,
        )
        .map_err(|e| {
            eprintln!("doc layout: block flow root failed: {e:?}");
            ConsorsOfficeError::CorruptedContainer(
                "문서 블록 영역을 구성하지 못했습니다.".to_string(),
            )
        })?;

    tree.compute_layout(
        root,
        Size {
            width: AvailableSpace::Definite(container_width_pt.max(24.0) as f32),
            height: AvailableSpace::MaxContent,
        },
    )
    .map_err(|e| {
        eprintln!("doc layout: block flow compute_layout failed: {e:?}");
        ConsorsOfficeError::CorruptedContainer("문서 블록 배치를 계산하지 못했습니다.".to_string())
    })?;

    let mut offsets = Vec::with_capacity(leaves.len());
    for leaf in leaves {
        let layout = tree.layout(leaf).map_err(|e| {
            eprintln!("doc layout: block offset read failed: {e:?}");
            ConsorsOfficeError::CorruptedContainer("문서 블록 위치를 읽지 못했습니다.".to_string())
        })?;
        offsets.push(f64::from(layout.location.y).max(0.0));
    }
    let root_h = f64::from(
        tree.layout(root)
            .map_err(|e| {
                eprintln!("doc layout: block container height read failed: {e:?}");
                ConsorsOfficeError::CorruptedContainer(
                    "문서 블록 높이를 읽지 못했습니다.".to_string(),
                )
            })?
            .size
            .height,
    );
    Ok((offsets, root_h))
}

fn measure_block_stack_height(blocks: &[LaidBlock]) -> f64 {
    let mut h = 0.0_f64;
    for (idx, b) in blocks.iter().enumerate() {
        if idx > 0 {
            h += b.space_before_pt().min(8.0);
        }
        h += b.height_pt();
        if idx + 1 < blocks.len() {
            h += b.space_after_pt().min(6.0);
        }
    }
    h
}

fn resolve_table_column_widths(
    table: &DocTable,
    num_cols: usize,
    available_width_pt: f64,
) -> Vec<f64> {
    let mut widths = if table.col_widths_pt.len() >= num_cols {
        table.col_widths_pt[..num_cols].to_vec()
    } else if !table.col_widths_pt.is_empty() {
        let mut v = table.col_widths_pt.clone();
        let avg = (v.iter().sum::<f64>() / v.len() as f64).max(MIN_TABLE_COL_PT);
        v.resize(num_cols, avg);
        v
    } else {
        let mut inferred = vec![0.0_f64; num_cols];
        for row in &table.rows {
            let mut c_idx = 0usize;
            for cell in &row.cells {
                let sp = cell.grid_span.max(1);
                if sp == 1 && c_idx < num_cols {
                    if let Some(w) = cell.width_pt {
                        inferred[c_idx] = inferred[c_idx].max(w);
                    }
                }
                c_idx += sp;
            }
        }
        let target_w = table
            .table_width_pt
            .unwrap_or(available_width_pt)
            .min(available_width_pt)
            .max(MIN_TABLE_COL_PT * num_cols as f64);
        let fallback_col = (target_w / num_cols as f64).max(MIN_TABLE_COL_PT);
        for w in &mut inferred {
            if *w <= 0.0 {
                *w = fallback_col;
            }
        }
        inferred
    };

    let sum: f64 = widths.iter().sum();
    if sum > available_width_pt && sum > 0.0 {
        let scale = available_width_pt / sum;
        for w in &mut widths {
            *w = (*w * scale).max(MIN_TABLE_COL_PT.min(available_width_pt / num_cols as f64));
        }
    }
    widths
}

fn to_parley_line_height(mode: LineSpacingMode) -> LineHeight {
    match mode {
        LineSpacingMode::Multiple(m) => LineHeight::FontSizeRelative(m as f32),
        LineSpacingMode::ExactPt(pt) | LineSpacingMode::AtLeastPt(pt) => {
            LineHeight::Absolute(pt as f32)
        }
    }
}

struct RawParleyRunMetric {
    brush_idx: usize,
    advance_pt: f64,
    glyph_advances_pt: Vec<f64>,
}

struct RawParleyLine {
    text_range: std::ops::Range<usize>,
    min_x: f64,
    line_h: f64,
    baseline_rel: f64,
    line_adv: f64,
    run_metrics: Vec<RawParleyRunMetric>,
}

/// Adjusts `parley` line break byte boundaries that split a non-whitespace token (e.g., after `/`
/// or `-`) back to the preceding whitespace boundary on that line, guaranteeing that every
/// whitespace-delimited token remains whole in `LayoutLedger::text_multiset` while preserving
/// multi-line wrapping.
fn snap_line_ranges_to_word_boundaries(
    text: &str,
    raw_lines: &[RawParleyLine],
) -> Vec<std::ops::Range<usize>> {
    if raw_lines.is_empty() {
        return Vec::new();
    }
    let mut out: Vec<std::ops::Range<usize>> = Vec::with_capacity(raw_lines.len());
    let mut cur_start = 0usize;

    for (idx, raw_ln) in raw_lines.iter().enumerate() {
        let is_last = idx + 1 == raw_lines.len();
        if is_last {
            out.push(cur_start..text.len());
            break;
        }
        let mut end = raw_ln.text_range.end.clamp(cur_start, text.len());
        if end > cur_start && end < text.len() {
            let prev_is_ws = text[cur_start..end]
                .chars()
                .next_back()
                .is_some_and(char::is_whitespace);
            let next_is_ws = text[end..].chars().next().is_some_and(char::is_whitespace);
            if !prev_is_ws && !next_is_ws {
                // Move straddling token to next line if there is earlier whitespace on this line;
                // otherwise extend to the end of the unbreakable token.
                if let Some((ws_rel, ws_ch)) = text[cur_start..end]
                    .char_indices()
                    .rev()
                    .find(|(_, c)| c.is_whitespace())
                {
                    end = cur_start + ws_rel + ws_ch.len_utf8();
                } else if let Some((ws_rel, _)) =
                    text[end..].char_indices().find(|(_, c)| c.is_whitespace())
                {
                    end += ws_rel;
                } else {
                    end = text.len();
                }
            }
        }
        out.push(cur_start..end);
        cur_start = end;
    }

    if cur_start < text.len() {
        if let Some(last) = out.last_mut() {
            last.end = text.len();
        }
    }
    out
}

fn char_estimated_width_pt(ch: char, style: &ResolvedRunStyle) -> f64 {
    let unit = if ch.is_ascii_whitespace() {
        0.28
    } else if ch.is_ascii() {
        0.55
    } else {
        1.0
    };
    unit * style.font_size_pt * f64::from(style.width_scale)
}

fn estimate_text_width_pt(text: &str, style: &ResolvedRunStyle) -> f64 {
    let width: f64 = text
        .chars()
        .map(|ch| char_estimated_width_pt(ch, style))
        .sum();
    width.max(1.0)
}

/// Wraps a `parley` line range that produced zero shaped advance (headless `FontContext` without
/// OS font discovery) using span-aware estimated character widths while keeping every
/// whitespace-delimited token intact across line boundaries.
fn wrap_unshaped_line_range(
    text: &str,
    range: std::ops::Range<usize>,
    spans: &[StyledTextSpan],
    max_width_pt: f64,
) -> Vec<std::ops::Range<usize>> {
    let start = range.start.min(text.len());
    let end = range.end.clamp(start, text.len());
    if start >= end {
        return std::iter::once(start..end).collect();
    }
    let Some(fallback_style) = spans.first().map(|sp| &sp.style) else {
        return std::iter::once(start..end).collect();
    };

    let mut out = Vec::new();
    let mut span_cursor = 0usize;
    let style_at = |byte_idx: usize, cursor: &mut usize| -> &ResolvedRunStyle {
        while *cursor + 1 < spans.len() && spans[*cursor].text_end <= byte_idx {
            *cursor += 1;
        }
        spans
            .get(*cursor)
            .filter(|sp| byte_idx >= sp.text_start && byte_idx < sp.text_end)
            .map_or(fallback_style, |sp| &sp.style)
    };

    let mut seg_start = start;
    while seg_start < end {
        let seg_end = text[seg_start..end]
            .find('\n')
            .map_or(end, |rel| seg_start + rel + 1);

        let mut cur_start = seg_start;
        let mut cur_width = 0.0_f64;
        let mut has_token = false;
        let mut idx = seg_start;

        while let Some(ch) = text[idx..seg_end].chars().next() {
            if ch == '\n' || ch == '\r' {
                idx += ch.len_utf8();
                continue;
            }
            if ch.is_whitespace() {
                while let Some(c) = text[idx..seg_end].chars().next() {
                    if !c.is_whitespace() || c == '\n' || c == '\r' {
                        break;
                    }
                    let st = style_at(idx, &mut span_cursor);
                    cur_width += char_estimated_width_pt(c, st);
                    idx += c.len_utf8();
                }
            } else {
                let tok_start = idx;
                let mut tok_width = 0.0_f64;
                while let Some(c) = text[idx..seg_end].chars().next() {
                    if c.is_whitespace() {
                        break;
                    }
                    let st = style_at(idx, &mut span_cursor);
                    tok_width += char_estimated_width_pt(c, st);
                    idx += c.len_utf8();
                }
                if has_token && cur_width + tok_width > max_width_pt {
                    out.push(cur_start..tok_start);
                    cur_start = tok_start;
                    cur_width = tok_width;
                } else {
                    cur_width += tok_width;
                    has_token = true;
                }
            }
        }

        out.push(cur_start..seg_end);
        seg_start = seg_end;
    }

    if out.is_empty() {
        out.push(start..end);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::doc_engine::oss_backend::package::{DocRun, DocTableCell, DocTableRow};
    use crate::doc_engine::oss_backend::style::{RawParagraphProps, RawRunProps};
    use crate::font_layer::InstalledFontSet;

    #[test]
    fn parley_wraps_mixed_korean_cjk_latin_paragraph_across_multiple_lines() {
        let mut engine = DocLayoutEngine::new();
        let styles = StyleSheet::default();
        let numbering = NumberingCatalog::default();
        let resolver = FontResolver::new(InstalledFontSet::new());
        let mut badges = Vec::new();

        let para = DocParagraph {
            node_id: "body-p-0".to_string(),
            byte_range: (0, 120),
            p_pr: RawParagraphProps::default(),
            runs: vec![DocRun {
                byte_range: (10, 110),
                r_pr: RawRunProps {
                    font_size_pt: Some(12.0),
                    ..RawRunProps::default()
                },
                items: vec![DocRunItem::Text {
                    text: "한글 문서 레이아웃 엔진의 UAX #14 줄바꿈과 영문 English 및 漢字 混合 문장 계측을 검증합니다.".to_string(),
                    byte_range: (12, 108),
                }],
                hyperlink_target: None,
            }],
            section_break_after: None,
            from_textbox: false,
        };

        let laid = engine
            .layout_paragraph(
                &para,
                180.0,
                &styles,
                &numbering,
                32,
                &resolver,
                &mut badges,
            )
            .expect("layout paragraph");
        assert!(
            laid.lines.len() >= 2,
            "180pt column must wrap Korean/Latin/CJK sentence onto multiple lines, got {}",
            laid.lines.len()
        );
        assert!(laid.height_pt > 24.0);
    }

    #[test]
    fn taffy_lays_out_grid_span_and_vmerge_table_cells_without_overlap() {
        let mut engine = DocLayoutEngine::new();
        let styles = StyleSheet::default();
        let numbering = NumberingCatalog::default();
        let resolver = FontResolver::new(InstalledFontSet::new());
        let mut badges = Vec::new();

        let mk_para = |id: &str, text: &str| {
            DocBlock::Paragraph(Box::new(DocParagraph {
                node_id: id.to_string(),
                byte_range: (0, 20),
                p_pr: RawParagraphProps::default(),
                runs: vec![DocRun {
                    byte_range: (0, 20),
                    r_pr: RawRunProps::default(),
                    items: vec![DocRunItem::Text {
                        text: text.to_string(),
                        byte_range: (0, 20),
                    }],
                    hyperlink_target: None,
                }],
                section_break_after: None,
                from_textbox: false,
            }))
        };

        let table = DocTable {
            node_id: "body-tbl-0".to_string(),
            byte_range: (0, 200),
            col_widths_pt: vec![120.0, 120.0, 120.0],
            table_width_pt: Some(360.0),
            border_color: ColorRgba::rgb(120, 120, 120),
            border_width_pt: 0.5,
            rows: vec![
                DocTableRow {
                    cells: vec![DocTableCell {
                        grid_span: 3,
                        v_merge: VMergeKind::None,
                        width_pt: Some(360.0),
                        shading: Some(ColorRgba::rgb(230, 240, 255)),
                        blocks: vec![mk_para("t-r0-c0", "병합 제목")],
                        byte_range: (10, 50),
                    }],
                    min_height_pt: Some(20.0),
                    is_header: true,
                },
                DocTableRow {
                    cells: vec![
                        DocTableCell {
                            grid_span: 1,
                            v_merge: VMergeKind::Restart,
                            width_pt: Some(120.0),
                            shading: None,
                            blocks: vec![mk_para("t-r1-c0", "세로 병합")],
                            byte_range: (60, 90),
                        },
                        DocTableCell {
                            grid_span: 2,
                            v_merge: VMergeKind::None,
                            width_pt: Some(240.0),
                            shading: None,
                            blocks: vec![mk_para("t-r1-c1", "행 1 오른쪽")],
                            byte_range: (91, 120),
                        },
                    ],
                    min_height_pt: None,
                    is_header: false,
                },
                DocTableRow {
                    cells: vec![
                        DocTableCell {
                            grid_span: 1,
                            v_merge: VMergeKind::Continue,
                            width_pt: Some(120.0),
                            shading: None,
                            blocks: Vec::new(),
                            byte_range: (121, 140),
                        },
                        DocTableCell {
                            grid_span: 1,
                            v_merge: VMergeKind::None,
                            width_pt: Some(120.0),
                            shading: None,
                            blocks: vec![mk_para("t-r2-c1", "셀 A")],
                            byte_range: (141, 170),
                        },
                        DocTableCell {
                            grid_span: 1,
                            v_merge: VMergeKind::None,
                            width_pt: Some(120.0),
                            shading: None,
                            blocks: vec![mk_para("t-r2-c2", "셀 B")],
                            byte_range: (171, 200),
                        },
                    ],
                    min_height_pt: None,
                    is_header: false,
                },
            ],
        };

        let laid = engine
            .layout_table(
                &table,
                400.0,
                &styles,
                &numbering,
                32,
                &resolver,
                &mut badges,
            )
            .expect("layout table");
        assert_eq!(laid.cells.len(), 5, "vMerge continue merges into owner");
        assert!((laid.cells[0].rect_pt.width - 360.0).abs() < 1.0);
        assert_eq!(laid.cells[1].row_span, 2);
        assert!(laid.cells[1].rect_pt.height > laid.cells[2].rect_pt.height);
    }
}
