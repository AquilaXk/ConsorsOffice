//! Scoped DOCX pagination and validated [`PageLayerTree`] emitter.
//!
//! Emits `Background`, `Body`, `Table`, `Float`, and `HeaderFooter` layers with mandatory
//! [`SourceAnchor`] (`source_node_id` + `byte_range`) and [`RectPt`] on every operation.
//! Handles `w:sectPr` page geometry/margins, explicit page breaks (`w:pageBreakBefore`,
//! `<w:br w:type="page"/>`, mid-document section breaks), greedy vertical pagination,
//! headers/footers, inline images, tables (including nested tables), lists, footnotes, and
//! hyperlinks. Zero `docx4` usage.

use std::collections::BTreeSet;

use crate::font_layer::{
    FontResolutionMode, FontResolver, FontSubstitutionBadge, InstalledFontSet,
};
use crate::paint_ir::{
    ColorRgba, FillRectOp, FontSubstitution, ImageRefOp, PageLayerTree, PageNode, PaintLayer,
    PaintLayerKind, PaintOp, RectPt, SourceAnchor, StrokeRectOp, TextRunOp,
};
use crate::ConsorsOfficeError;

use super::layout::{
    compute_block_flow_offsets, DocLayoutEngine, LaidBlock, LaidParagraph, LaidTable,
};
use super::package::{
    DocBlock, DocFeatureLossReport, DocxOssLimits, DocxOssPackage, HeaderFooterRef,
    HeaderFooterSlotKind, SectionProps,
};

const CELL_PAD_X_PT: f64 = 4.0;
const CELL_PAD_Y_PT: f64 = 3.0;
const MAX_RENDER_PAGES: usize = 5_000;

/// Options controlling open-source DOCX rendering into [`PageLayerTree`].
#[derive(Debug, Clone, Default)]
pub struct DocxRenderOptions {
    /// Host OS installed font family set for Tier 1 font resolution. When empty, Tier 2
    /// metric-compatible bundled families (`Carlito`, `Caladea`, `Noto Sans KR`, etc.) are used.
    pub installed_fonts: InstalledFontSet,
    /// Font resolution policy (`StandardThreeTier` by default; `DeterministicBundledOnly` ignores
    /// `installed_fonts` for 100% cross-OS deterministic rendering).
    pub font_resolution_mode: FontResolutionMode,
    /// Fail-Closed PD-262 container/XML/style bounds.
    pub limits: DocxOssLimits,
    /// Optional document identifier stored on [`PageLayerTree::document_id`].
    pub document_id: Option<String>,
}

impl DocxRenderOptions {
    /// Returns options locked to [`FontResolutionMode::DeterministicBundledOnly`] for cross-OS
    /// parity rendering.
    #[must_use]
    pub fn deterministic_bundled() -> Self {
        Self {
            font_resolution_mode: FontResolutionMode::DeterministicBundledOnly,
            ..Self::default()
        }
    }
}

/// Complete output of rendering a DOCX package through the Step 7 open-source backend.
#[derive(Debug, Clone)]
pub struct DocxRenderResult {
    pub tree: PageLayerTree,
    pub loss_report: DocFeatureLossReport,
    pub font_substitutions: Vec<FontSubstitutionBadge>,
    pub page_count: usize,
    pub paragraph_count: usize,
    pub table_count: usize,
    pub image_count: usize,
    pub footnote_count: usize,
    pub hyperlink_count: usize,
}

/// Parses, lays out, paginates, and validates raw `.docx`/`.dotx` bytes into a [`PageLayerTree`].
pub fn render_docx_to_page_layer_tree(
    bytes: &[u8],
    options: &DocxRenderOptions,
) -> Result<DocxRenderResult, ConsorsOfficeError> {
    let pkg = DocxOssPackage::parse_with_limits(bytes, &options.limits)?;
    render_package_to_page_layer_tree(&pkg, options)
}

/// Renders an already-parsed [`DocxOssPackage`] into a validated [`PageLayerTree`].
pub fn render_package_to_page_layer_tree(
    pkg: &DocxOssPackage,
    options: &DocxRenderOptions,
) -> Result<DocxRenderResult, ConsorsOfficeError> {
    let resolver = FontResolver::with_mode(
        options.installed_fonts.clone(),
        options.font_resolution_mode,
    );
    let mut badges: Vec<FontSubstitutionBadge> = Vec::new();
    let mut layout_engine = DocLayoutEngine::new();

    let (paragraph_count, table_count, image_count, hyperlink_count) = count_body_stats(&pkg.body);

    // Split body into section-aligned block runs so mid-document section breaks start a new page.
    let mut active_section = pkg.section.clone();
    let laid_blocks = layout_engine.layout_blocks(
        &pkg.body,
        active_section.content_width_pt(),
        &pkg.styles,
        &pkg.numbering,
        options.limits.max_style_chain_depth,
        &resolver,
        &mut badges,
    )?;

    // Track explicit section breaks attached to body paragraphs (aligned by index).
    let section_breaks: Vec<Option<SectionProps>> = pkg
        .body
        .iter()
        .map(|b| match b {
            DocBlock::Paragraph(p) => p.section_break_after.clone(),
            DocBlock::Table(_) => None,
        })
        .collect();

    // Pre-lay out headers, footers, and footnotes once for reuse across pages.
    let mut laid_headers = std::collections::BTreeMap::new();
    for (rel_id, blocks) in &pkg.headers {
        let laid = layout_engine.layout_blocks(
            blocks,
            active_section.content_width_pt(),
            &pkg.styles,
            &pkg.numbering,
            options.limits.max_style_chain_depth,
            &resolver,
            &mut badges,
        )?;
        laid_headers.insert(rel_id.clone(), laid);
    }

    let mut laid_footers = std::collections::BTreeMap::new();
    for (rel_id, blocks) in &pkg.footers {
        let laid = layout_engine.layout_blocks(
            blocks,
            active_section.content_width_pt(),
            &pkg.styles,
            &pkg.numbering,
            options.limits.max_style_chain_depth,
            &resolver,
            &mut badges,
        )?;
        laid_footers.insert(rel_id.clone(), laid);
    }

    let mut laid_footnotes = std::collections::BTreeMap::new();
    for (fn_id, footnote) in &pkg.footnotes {
        let mut fn_blocks = Vec::with_capacity(footnote.paragraphs.len());
        for p in &footnote.paragraphs {
            let lp = layout_engine.layout_paragraph(
                p,
                active_section.content_width_pt(),
                &pkg.styles,
                &pkg.numbering,
                options.limits.max_style_chain_depth,
                &resolver,
                &mut badges,
            )?;
            fn_blocks.push(LaidBlock::Paragraph(Box::new(lp)));
        }
        laid_footnotes.insert(*fn_id, fn_blocks);
    }

    // Greedy vertical block pagination.
    struct PageAcc {
        section: SectionProps,
        body_ops: Vec<PaintOp>,
        table_ops: Vec<PaintOp>,
        float_ops: Vec<PaintOp>,
        cursor_y: f64,
        has_content: bool,
        footnote_ids: BTreeSet<u32>,
    }

    impl PageAcc {
        fn new(section: SectionProps) -> Self {
            let start_y = section.margin_top_pt;
            Self {
                section,
                body_ops: Vec::new(),
                table_ops: Vec::new(),
                float_ops: Vec::new(),
                cursor_y: start_y,
                has_content: false,
                footnote_ids: BTreeSet::new(),
            }
        }

        fn bottom_limit(&self) -> f64 {
            let fn_reserve = if self.footnote_ids.is_empty() {
                0.0
            } else {
                (self.footnote_ids.len() as f64 * 16.0 + 12.0).min(160.0)
            };
            (self.section.page_height_pt - self.section.margin_bottom_pt - fn_reserve)
                .max(self.section.margin_top_pt + 36.0)
        }
    }

    let mut pages_acc: Vec<PageAcc> = vec![PageAcc::new(active_section.clone())];

    let push_new_page =
        |pages_acc: &mut Vec<PageAcc>, sec: &SectionProps| -> Result<(), ConsorsOfficeError> {
            if pages_acc.len() >= MAX_RENDER_PAGES {
                return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                    "문서 페이지 수가 보안 상한({MAX_RENDER_PAGES})을 초과했습니다."
                )));
            }
            pages_acc.push(PageAcc::new(sec.clone()));
            Ok(())
        };

    for (block_idx, block) in laid_blocks.iter().enumerate() {
        let page_break_before = match block {
            LaidBlock::Paragraph(p) => p.style.page_break_before,
            LaidBlock::Table(_) => false,
        };
        if page_break_before && pages_acc.last().is_some_and(|p| p.has_content) {
            push_new_page(&mut pages_acc, &active_section)?;
        }

        let block_h = block.height_pt();
        let top_gap = if pages_acc.last().is_some_and(|p| p.has_content) {
            block.space_before_pt()
        } else {
            0.0
        };

        // Greedy overflow check: move whole block to next page if current page already has content.
        if let Some(cur) = pages_acc.last() {
            if cur.has_content && cur.cursor_y + top_gap + block_h > cur.bottom_limit() {
                push_new_page(&mut pages_acc, &active_section)?;
            }
        }

        let cur = pages_acc
            .last_mut()
            .expect("pages_acc always contains at least one page");
        let y_start = if cur.has_content {
            cur.cursor_y + block.space_before_pt()
        } else {
            cur.cursor_y
        };
        let x_start = cur.section.margin_left_pt;

        match block {
            LaidBlock::Paragraph(p) => {
                for &fid in &p.footnote_refs {
                    cur.footnote_ids.insert(fid);
                }
                let target_ops = if p.from_textbox {
                    &mut cur.float_ops
                } else {
                    &mut cur.body_ops
                };
                emit_paragraph_ops(p, x_start, y_start, target_ops);
                cur.cursor_y = y_start + p.height_pt + p.style.space_after_pt;
                cur.has_content = true;

                if p.has_inline_page_break {
                    push_new_page(&mut pages_acc, &active_section)?;
                }
            }
            LaidBlock::Table(tbl) => {
                collect_table_footnotes(tbl, &mut cur.footnote_ids);
                emit_table_ops(tbl, x_start, y_start, &mut cur.table_ops);
                cur.cursor_y = y_start + tbl.height_pt + 6.0;
                cur.has_content = true;
            }
        }

        if let Some(Some(next_sec)) = section_breaks.get(block_idx) {
            active_section = next_sec.clone();
            if pages_acc.last().is_some_and(|p| p.has_content) {
                push_new_page(&mut pages_acc, &active_section)?;
            }
        }
    }

    // Drop trailing empty page only if an earlier page already holds content (keeps single blank
    // page for empty docs and preserves explicit page break pages when content follows).
    if pages_acc.len() > 1 && pages_acc.last().is_some_and(|p| !p.has_content) {
        pages_acc.pop();
    }

    let page_subs: Vec<FontSubstitution> = badges.iter().map(FontSubstitution::from).collect();
    let mut rendered_footnotes = 0usize;
    let mut page_nodes = Vec::with_capacity(pages_acc.len());

    for (page_idx, acc) in pages_acc.into_iter().enumerate() {
        let mut layers = Vec::with_capacity(5);

        // 1. Background layer (white page sheet).
        layers.push(PaintLayer {
            kind: PaintLayerKind::Background,
            ops: vec![PaintOp::FillRect(FillRectOp {
                anchor: SourceAnchor::new(format!("page-bg-{page_idx}"), None),
                bbox_pt: RectPt::new(
                    0.0,
                    0.0,
                    acc.section.page_width_pt,
                    acc.section.page_height_pt,
                ),
                color: ColorRgba::WHITE,
                corner_radius_pt: 0.0,
            })],
        });

        // 2. HeaderFooter layer (headers, footers, and page footnotes).
        let mut hf_ops = Vec::new();
        if let Some(hdr_rel) = select_hf_rel(&acc.section.header_refs, page_idx) {
            if let Some(hdr_blocks) = laid_headers.get(hdr_rel) {
                emit_hf_story(
                    hdr_blocks,
                    acc.section.margin_left_pt,
                    acc.section.header_dist_pt,
                    acc.section.content_width_pt(),
                    &mut hf_ops,
                )?;
            }
        }
        if let Some(ftr_rel) = select_hf_rel(&acc.section.footer_refs, page_idx) {
            if let Some(ftr_blocks) = laid_footers.get(ftr_rel) {
                let ftr_y = (acc.section.page_height_pt - acc.section.margin_bottom_pt + 8.0)
                    .min(acc.section.page_height_pt - 18.0)
                    .max(acc.section.margin_top_pt);
                emit_hf_story(
                    ftr_blocks,
                    acc.section.margin_left_pt,
                    ftr_y,
                    acc.section.content_width_pt(),
                    &mut hf_ops,
                )?;
            }
        }
        if !acc.footnote_ids.is_empty() {
            let mut fn_y = (acc.section.page_height_pt
                - acc.section.margin_bottom_pt
                - (acc.footnote_ids.len() as f64 * 16.0).min(140.0))
            .max(acc.section.margin_top_pt + 20.0);
            hf_ops.push(PaintOp::FillRect(FillRectOp {
                anchor: SourceAnchor::new(format!("page-{page_idx}-fn-sep"), None),
                bbox_pt: RectPt::new(acc.section.margin_left_pt, fn_y - 4.0, 120.0, 0.5),
                color: ColorRgba::rgb(120, 120, 120),
                corner_radius_pt: 0.0,
            }));
            for fid in &acc.footnote_ids {
                if let Some(fn_blocks) = laid_footnotes.get(fid) {
                    rendered_footnotes += 1;
                    let (offsets, total_h) =
                        compute_block_flow_offsets(fn_blocks, acc.section.content_width_pt())?;
                    for (blk, off_y) in fn_blocks.iter().zip(offsets) {
                        if let LaidBlock::Paragraph(fp) = blk {
                            emit_paragraph_ops(
                                fp,
                                acc.section.margin_left_pt,
                                fn_y + off_y,
                                &mut hf_ops,
                            );
                        }
                    }
                    fn_y += total_h + 2.0;
                }
            }
        }
        if !hf_ops.is_empty() {
            layers.push(PaintLayer {
                kind: PaintLayerKind::HeaderFooter,
                ops: hf_ops,
            });
        }

        // 3. Body layer.
        if !acc.body_ops.is_empty() {
            layers.push(PaintLayer {
                kind: PaintLayerKind::Body,
                ops: acc.body_ops,
            });
        }

        // 4. Table layer.
        if !acc.table_ops.is_empty() {
            layers.push(PaintLayer {
                kind: PaintLayerKind::Table,
                ops: acc.table_ops,
            });
        }

        // 5. Float layer (VML textboxes etc.).
        if !acc.float_ops.is_empty() {
            layers.push(PaintLayer {
                kind: PaintLayerKind::Float,
                ops: acc.float_ops,
            });
        }

        page_nodes.push(PageNode {
            page_index: page_idx as u32,
            width_pt: acc.section.page_width_pt,
            height_pt: acc.section.page_height_pt,
            layers,
            font_substitutions: page_subs.clone(),
        });
    }

    let page_count = page_nodes.len();
    let tree = PageLayerTree::new(options.document_id.clone(), page_nodes);
    tree.validate()?;

    Ok(DocxRenderResult {
        tree,
        loss_report: pkg.loss_report.clone(),
        font_substitutions: badges,
        page_count,
        paragraph_count,
        table_count,
        image_count,
        footnote_count: rendered_footnotes.max(pkg.footnotes.len()),
        hyperlink_count,
    })
}

fn select_hf_rel(refs: &[HeaderFooterRef], page_idx: usize) -> Option<&str> {
    if page_idx == 0 {
        if let Some(first) = refs.iter().find(|r| r.slot == HeaderFooterSlotKind::First) {
            return Some(first.rel_id.as_str());
        }
    }
    if page_idx % 2 == 1 {
        if let Some(even) = refs.iter().find(|r| r.slot == HeaderFooterSlotKind::Even) {
            return Some(even.rel_id.as_str());
        }
    }
    refs.iter()
        .find(|r| r.slot == HeaderFooterSlotKind::Default)
        .or_else(|| refs.first())
        .map(|r| r.rel_id.as_str())
}

fn emit_hf_story(
    blocks: &[LaidBlock],
    x_pt: f64,
    y_pt: f64,
    width_pt: f64,
    out: &mut Vec<PaintOp>,
) -> Result<(), ConsorsOfficeError> {
    let (offsets, _) = compute_block_flow_offsets(blocks, width_pt)?;
    for (block, dy) in blocks.iter().zip(offsets) {
        match block {
            LaidBlock::Paragraph(p) => emit_paragraph_ops(p, x_pt, y_pt + dy, out),
            LaidBlock::Table(t) => emit_table_ops(t, x_pt, y_pt + dy, out),
        }
    }
    Ok(())
}

fn emit_paragraph_ops(para: &LaidParagraph, origin_x: f64, origin_y: f64, ops: &mut Vec<PaintOp>) {
    if let Some(bg) = para.style.shading {
        ops.push(PaintOp::FillRect(FillRectOp {
            anchor: SourceAnchor::new(format!("{}-bg", para.node_id), Some(para.byte_range)),
            bbox_pt: RectPt::new(origin_x, origin_y, para.width_pt, para.height_pt),
            color: bg,
            corner_radius_pt: 0.0,
        }));
    }

    if let Some((ref marker_text, ref marker_style, marker_x)) = para.list_marker {
        let first_line_h = para
            .lines
            .first()
            .map_or(marker_style.font_size_pt * 1.2, |l| l.height_pt);
        let first_baseline = para
            .lines
            .first()
            .map_or(marker_style.font_size_pt * 0.85, |l| l.baseline_y_pt);
        ops.push(PaintOp::TextRun(TextRunOp {
            anchor: SourceAnchor::new(format!("{}-marker", para.node_id), Some(para.byte_range)),
            bbox_pt: RectPt::new(
                origin_x + marker_x,
                origin_y,
                (marker_text.chars().count() as f64 * marker_style.font_size_pt * 0.6).max(6.0),
                first_line_h,
            ),
            text: marker_text.trim_end().to_string(),
            font_family: marker_style.font_family.clone(),
            font_size_pt: marker_style.font_size_pt,
            weight: marker_style.weight,
            italic: marker_style.italic,
            color: marker_style.color,
            baseline_y_pt: origin_y + first_baseline,
            width_scale: marker_style.width_scale,
            glyph_advances_pt: Vec::new(),
        }));
    }

    for (line_idx, line) in para.lines.iter().enumerate() {
        for (frag_idx, frag) in line.fragments.iter().enumerate() {
            let x = origin_x + frag.x_pt;
            let y = origin_y + frag.y_pt;
            let node_id = format!("{}-l-{line_idx}-f-{frag_idx}", para.node_id);

            if let Some(bg) = frag.style.shading {
                ops.push(PaintOp::FillRect(FillRectOp {
                    anchor: SourceAnchor::new(
                        format!("{node_id}-shd"),
                        Some(frag.source_byte_range),
                    ),
                    bbox_pt: RectPt::new(x, y, frag.width_pt, frag.height_pt),
                    color: bg,
                    corner_radius_pt: 0.0,
                }));
            }

            ops.push(PaintOp::TextRun(TextRunOp {
                anchor: SourceAnchor::new(node_id.clone(), Some(frag.source_byte_range)),
                bbox_pt: RectPt::new(x, y, frag.width_pt, frag.height_pt),
                text: frag.text.clone(),
                font_family: frag.style.font_family.clone(),
                font_size_pt: frag.style.font_size_pt,
                weight: frag.style.weight,
                italic: frag.style.italic,
                color: frag.style.color,
                baseline_y_pt: origin_y + frag.baseline_y_pt,
                width_scale: frag.style.width_scale,
                glyph_advances_pt: frag.glyph_advances_pt.clone(),
            }));

            if frag.style.underline {
                ops.push(PaintOp::FillRect(FillRectOp {
                    anchor: SourceAnchor::new(
                        format!("{node_id}-ul"),
                        Some(frag.source_byte_range),
                    ),
                    bbox_pt: RectPt::new(
                        x,
                        origin_y + frag.baseline_y_pt + 1.2,
                        frag.width_pt,
                        0.6,
                    ),
                    color: frag.style.color,
                    corner_radius_pt: 0.0,
                }));
            }
        }
    }

    for (img_idx, img) in para.images.iter().enumerate() {
        ops.push(PaintOp::ImageRef(ImageRefOp {
            anchor: SourceAnchor::new(
                format!("{}-img-{img_idx}", para.node_id),
                Some(img.image.byte_range),
            ),
            bbox_pt: RectPt::new(
                origin_x + img.x_pt,
                origin_y + img.y_pt,
                img.width_pt,
                img.height_pt,
            ),
            resource_id: img.image.resource_id.clone(),
            natural_width_px: img.image.natural_width_px,
            natural_height_px: img.image.natural_height_px,
            opacity: 1.0,
        }));
    }
}

fn emit_table_ops(table: &LaidTable, origin_x: f64, origin_y: f64, ops: &mut Vec<PaintOp>) {
    for cell in &table.cells {
        let cell_rect = RectPt::new(
            origin_x + cell.rect_pt.x,
            origin_y + cell.rect_pt.y,
            cell.rect_pt.width,
            cell.rect_pt.height,
        );
        let cell_id = format!("{}-r{}-c{}", table.node_id, cell.row_index, cell.col_index);

        if let Some(bg) = cell.shading {
            ops.push(PaintOp::FillRect(FillRectOp {
                anchor: SourceAnchor::new(format!("{cell_id}-bg"), Some(cell.byte_range)),
                bbox_pt: cell_rect,
                color: bg,
                corner_radius_pt: 0.0,
            }));
        }

        ops.push(PaintOp::StrokeRect(StrokeRectOp {
            anchor: SourceAnchor::new(format!("{cell_id}-border"), Some(cell.byte_range)),
            bbox_pt: cell_rect,
            color: table.border_color,
            stroke_width_pt: table.border_width_pt.max(0.25),
        }));

        let mut inner_y = cell_rect.y + CELL_PAD_Y_PT;
        let inner_x = cell_rect.x + CELL_PAD_X_PT;
        for blk in &cell.blocks {
            match blk {
                LaidBlock::Paragraph(p) => {
                    emit_paragraph_ops(p, inner_x, inner_y, ops);
                    inner_y += p.height_pt + p.style.space_after_pt.min(4.0);
                }
                LaidBlock::Table(nested) => {
                    emit_table_ops(nested, inner_x, inner_y, ops);
                    inner_y += nested.height_pt + 4.0;
                }
            }
        }
    }
}

fn collect_table_footnotes(table: &LaidTable, out: &mut BTreeSet<u32>) {
    for cell in &table.cells {
        for blk in &cell.blocks {
            match blk {
                LaidBlock::Paragraph(p) => {
                    for &fid in &p.footnote_refs {
                        out.insert(fid);
                    }
                }
                LaidBlock::Table(nested) => collect_table_footnotes(nested, out),
            }
        }
    }
}

fn count_body_stats(blocks: &[DocBlock]) -> (usize, usize, usize, usize) {
    let mut paras = 0usize;
    let mut tables = 0usize;
    let mut images = 0usize;
    let mut links = 0usize;

    for blk in blocks {
        match blk {
            DocBlock::Paragraph(p) => {
                paras += 1;
                for r in &p.runs {
                    if r.hyperlink_target.is_some() {
                        links += 1;
                    }
                    for item in &r.items {
                        if matches!(item, super::package::DocRunItem::Image(_)) {
                            images += 1;
                        }
                    }
                }
            }
            DocBlock::Table(t) => {
                tables += 1;
                for row in &t.rows {
                    for cell in &row.cells {
                        let (cp, ct, ci, cl) = count_body_stats(&cell.blocks);
                        paras += cp;
                        tables += ct;
                        images += ci;
                        links += cl;
                    }
                }
            }
        }
    }

    (paras, tables, images, links)
}
