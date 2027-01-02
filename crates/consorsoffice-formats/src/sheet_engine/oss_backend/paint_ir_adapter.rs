//! Adapter converting [`OssWorkbookEngine`] sheets and [`ViewportWindow`] snapshots into
//! validated [`PageLayerTree`] Common Paint IR for Step 3's 4-tier fidelity comparator.

use std::collections::HashSet;

use crate::paint_ir::{
    ColorRgba, FillRectOp, PageLayerTree, PageNode, PaintLayer, PaintLayerKind, PaintOp, RectPt,
    SourceAnchor, StrokeRectOp, TextRunOp,
};
use crate::ConsorsOfficeError;

use super::engine::{OssWorkbookEngine, VirtualGridViewport};

/// Deterministic layout parameters for emitting a spreadsheet [`PageLayerTree`].
#[derive(Debug, Clone)]
pub struct SheetPaintOptions {
    pub document_id: Option<String>,
    pub font_family: String,
    pub font_size_pt: f64,
    pub margin_pt: f64,
    pub default_col_width_pt: f64,
    pub default_row_height_pt: f64,
    pub max_rows_per_sheet: u32,
    pub max_cols_per_sheet: u32,
    pub show_gridlines: bool,
    pub show_sheet_header: bool,
}

impl Default for SheetPaintOptions {
    fn default() -> Self {
        Self {
            document_id: None,
            font_family: "Noto Sans KR".to_string(),
            font_size_pt: 10.0,
            margin_pt: 36.0,
            default_col_width_pt: 72.0,
            default_row_height_pt: 18.0,
            max_rows_per_sheet: 128,
            max_cols_per_sheet: 32,
            show_gridlines: true,
            show_sheet_header: true,
        }
    }
}

/// Emits a validated [`PageLayerTree`] with one [`PageNode`] per worksheet (bounded by
/// `options.max_rows_per_sheet` x `options.max_cols_per_sheet`) so sheets produce deterministic
/// `SourceAnchor` + `RectPt` layout ledgers.
pub fn workbook_to_page_layer_tree(
    engine: &OssWorkbookEngine,
    options: &SheetPaintOptions,
) -> Result<PageLayerTree, ConsorsOfficeError> {
    let mut pages = Vec::with_capacity(engine.sheet_count());
    for sheet_idx in 0..engine.sheet_count() {
        let (used_max_r, used_max_c) = engine.sheet_used_bounds(sheet_idx).unwrap_or((0, 0));
        let row_end = used_max_r.min(options.max_rows_per_sheet.saturating_sub(1));
        let col_end = used_max_c.min(options.max_cols_per_sheet.saturating_sub(1));
        let viewport = VirtualGridViewport::new(sheet_idx, 0, row_end, 0, col_end)?;
        pages.push(build_sheet_page_node(
            engine,
            viewport,
            sheet_idx as u32,
            options,
        )?);
    }
    let tree = PageLayerTree::new(options.document_id.clone(), pages);
    tree.validate()?;
    Ok(tree)
}

/// Emits a single-page validated [`PageLayerTree`] for an explicit O(viewport) window.
pub fn viewport_to_page_layer_tree(
    engine: &OssWorkbookEngine,
    viewport: VirtualGridViewport,
    options: &SheetPaintOptions,
) -> Result<PageLayerTree, ConsorsOfficeError> {
    let page = build_sheet_page_node(engine, viewport, 0, options)?;
    let tree = PageLayerTree::new(options.document_id.clone(), vec![page]);
    tree.validate()?;
    Ok(tree)
}

fn build_sheet_page_node(
    engine: &OssWorkbookEngine,
    viewport: VirtualGridViewport,
    page_index: u32,
    options: &SheetPaintOptions,
) -> Result<PageNode, ConsorsOfficeError> {
    let window = engine.query_viewport(viewport)?;
    let rows_count = f64::from(viewport.row_end - viewport.row_start + 1);
    let cols_count = f64::from(viewport.col_end - viewport.col_start + 1);
    let header_h = if options.show_sheet_header { 22.0 } else { 0.0 };

    let content_w = cols_count * options.default_col_width_pt;
    let content_h = header_h + rows_count * options.default_row_height_pt;
    let width_pt = (content_w + options.margin_pt * 2.0).clamp(595.28, 14_400.0);
    let height_pt = (content_h + options.margin_pt * 2.0).clamp(841.89, 14_400.0);

    let bg_layer = PaintLayer {
        kind: PaintLayerKind::Background,
        ops: vec![PaintOp::FillRect(FillRectOp {
            anchor: SourceAnchor::new(format!("sheet:{}:bg", viewport.sheet), None),
            bbox_pt: RectPt::new(0.0, 0.0, width_pt, height_pt),
            color: ColorRgba::WHITE,
            corner_radius_pt: 0.0,
        })],
    };

    let mut layers = vec![bg_layer];

    if options.show_sheet_header && !window.sheet_name.is_empty() {
        let header_rect = RectPt::new(
            options.margin_pt,
            options.margin_pt,
            content_w.max(120.0),
            16.0,
        );
        layers.push(PaintLayer {
            kind: PaintLayerKind::HeaderFooter,
            ops: vec![PaintOp::TextRun(TextRunOp {
                anchor: SourceAnchor::new(format!("sheet:{}:title", viewport.sheet), None),
                bbox_pt: header_rect,
                text: window.sheet_name.clone(),
                font_family: options.font_family.clone(),
                font_size_pt: options.font_size_pt + 2.0,
                weight: 700,
                italic: false,
                color: ColorRgba::BLACK,
                baseline_y_pt: header_rect.y + options.font_size_pt + 2.0,
                width_scale: 1.0,
                glyph_advances_pt: Vec::new(),
            })],
        });
    }

    // Track cells covered by merged ranges (non-anchor cells) to avoid duplicate gridlines.
    let mut covered_by_merge: HashSet<(u32, u32)> = HashSet::new();
    for m in &window.merged_ranges_in_view {
        for r in m.row0.max(viewport.row_start)..=m.row1.min(viewport.row_end) {
            for c in m.col0.max(viewport.col_start)..=m.col1.min(viewport.col_end) {
                if r != m.row0 || c != m.col0 {
                    covered_by_merge.insert((r, c));
                }
            }
        }
    }

    let grid_origin_y = options.margin_pt + header_h;
    let mut table_ops = Vec::with_capacity(window.cells.len() * 2);

    for cell in &window.cells {
        if covered_by_merge.contains(&(cell.row, cell.col)) {
            continue;
        }
        let rel_r = f64::from(cell.row - viewport.row_start);
        let rel_c = f64::from(cell.col - viewport.col_start);
        let (span_r, span_c) = cell.merge_span.unwrap_or((1, 1));
        let x = options.margin_pt + rel_c * options.default_col_width_pt;
        let y = grid_origin_y + rel_r * options.default_row_height_pt;
        let w = f64::from(span_c) * options.default_col_width_pt;
        let h = f64::from(span_r) * options.default_row_height_pt;
        let cell_rect = RectPt::new(x, y, w, h);

        if options.show_gridlines {
            table_ops.push(PaintOp::StrokeRect(StrokeRectOp {
                anchor: SourceAnchor::new(
                    format!("sheet:{}:grid:{}", viewport.sheet, cell.a1),
                    None,
                ),
                bbox_pt: cell_rect,
                color: ColorRgba::rgb(217, 217, 217),
                stroke_width_pt: 0.5,
            }));
        }

        if !cell.display.is_empty() {
            let text_pad_x = 3.0;
            let text_pad_y = 2.0;
            let text_rect = RectPt::new(
                x + text_pad_x,
                y + text_pad_y,
                (w - text_pad_x * 2.0).max(1.0),
                (h - text_pad_y * 2.0).max(1.0),
            );
            let color = if cell.is_error {
                ColorRgba::rgb(192, 0, 0)
            } else {
                ColorRgba::BLACK
            };
            table_ops.push(PaintOp::TextRun(TextRunOp {
                anchor: SourceAnchor::new(
                    format!("sheet:{}:cell:{}", viewport.sheet, cell.a1),
                    None,
                ),
                bbox_pt: text_rect,
                text: cell.display.clone(),
                font_family: options.font_family.clone(),
                font_size_pt: options.font_size_pt,
                weight: 400,
                italic: false,
                color,
                baseline_y_pt: text_rect.y + options.font_size_pt,
                width_scale: 1.0,
                glyph_advances_pt: Vec::new(),
            }));
        }
    }

    layers.push(PaintLayer {
        kind: PaintLayerKind::Table,
        ops: table_ops,
    });

    if engine.loss_report().has_loss() {
        let banner_y = (grid_origin_y + rows_count * options.default_row_height_pt + 8.0)
            .min(height_pt - 24.0);
        let badge_text = format!(
            "손실 경고: 차트 {} · 피벗 {} · 미지원 {}건",
            engine.loss_report().charts_count,
            engine.loss_report().pivot_tables_count,
            engine.loss_report().total_unsupported_items()
        );
        layers.push(PaintLayer {
            kind: PaintLayerKind::Overlay,
            ops: vec![PaintOp::TextRun(TextRunOp {
                anchor: SourceAnchor::new(format!("sheet:{}:loss-warning", viewport.sheet), None),
                bbox_pt: RectPt::new(options.margin_pt, banner_y, 320.0, 14.0),
                text: badge_text,
                font_family: options.font_family.clone(),
                font_size_pt: 9.0,
                weight: 600,
                italic: false,
                color: ColorRgba::rgb(156, 87, 0),
                baseline_y_pt: banner_y + 9.0,
                width_scale: 1.0,
                glyph_advances_pt: Vec::new(),
            })],
        });
    }

    Ok(PageNode {
        page_index,
        width_pt,
        height_pt,
        layers,
        font_substitutions: Vec::new(),
    })
}
