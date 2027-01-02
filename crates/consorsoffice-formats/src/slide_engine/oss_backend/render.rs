//! DrawingML -> [`PageLayerTree`] Common Paint IR emitter for [`OssPresentation`].
//!
//! Emits validated [`PageLayerTree`] pages with mandatory [`SourceAnchor`] (`source_node_id` +
//! `byte_range`) and finite [`RectPt`] bounds on every draw/text/push operation, including:
//! - Solid and linear-gradient slide backgrounds
//! - Shapes with geometry, fills, strokes, and multi-paragraph styled text runs
//! - Recursive group shapes (`p:grpSp`) with exact child-space (`chOff`/`chExt`) -> parent
//!   (`off`/`ext`) affine mapping and Fail-Closed nesting depth enforcement
//! - Tables (`a:tbl`) with `gridCol`/`tr`/`gridSpan`/`rowSpan` geometry, cell fills/borders/text
//! - Pictures (`p:pic`) and shape `blipFill` with resolved `r:embed` resource IDs
//! - Master/Layout inherited shapes and header/footer placeholders
//! - 3-tier font resolution through [`FontResolver`] recording every [`FontSubstitutionBadge`]

use std::collections::HashSet;

use crate::font_layer::{
    FontResolutionMode, FontResolver, FontSubstitutionBadge, InstalledFontSet,
};
use crate::paint_ir::{
    ColorRgba, FillRectOp, FontSubstitution, GroupPushOp, ImageRefOp, PageLayerTree, PageNode,
    PaintLayer, PaintLayerKind, PaintOp, PathCommand, PathOp, PointPt, RectPt, SourceAnchor,
    StrokeRectOp, StrokeStyle, TextRunOp,
};
use crate::ConsorsOfficeError;

use super::model::{
    FillSpec, GroupModel, OssPresentation, ParagraphModel, PictureModel, ShapeGeometry, ShapeModel,
    SlideBackground, SlideElement, SlideModel, StrokeSpec, TableModel, TextAlign,
    MAX_GROUP_NESTING_DEPTH, MAX_TABLE_CELLS, MAX_TABLE_COLS, MAX_TABLE_ROWS,
};
use super::style::resolve_run_font;

/// Maximum UTF-8 byte length of a single emitted [`TextRunOp`] (matches `PaintIrLimits`).
const MAX_RUN_CHUNK_BYTES: usize = 60_000;

/// Options controlling [`render_presentation_to_page_layer_tree`].
#[derive(Debug, Clone)]
pub struct SlideRenderOptions {
    pub document_id: Option<String>,
    pub installed_fonts: InstalledFontSet,
    /// Font resolution policy (`StandardThreeTier` by default; `DeterministicBundledOnly` ignores
    /// `installed_fonts` for 100% cross-OS deterministic rendering).
    pub font_resolution_mode: FontResolutionMode,
    /// Number of discrete color bands emitted for a linear gradient fill (`1..=32`).
    pub gradient_bands: usize,
    /// Maximum allowed recursive group depth during rendering (Fail-Closed).
    pub max_group_depth: usize,
    /// Maximum rows permitted per table during rendering (defense-in-depth Fail-Closed).
    pub max_table_rows: usize,
    /// Maximum columns permitted per table during rendering (defense-in-depth Fail-Closed).
    pub max_table_cols: usize,
    /// Maximum logical grid / merge-expanded cells permitted per table during rendering.
    pub max_table_cells: usize,
}

impl Default for SlideRenderOptions {
    fn default() -> Self {
        Self {
            document_id: None,
            installed_fonts: InstalledFontSet::new(),
            font_resolution_mode: FontResolutionMode::StandardThreeTier,
            gradient_bands: 8,
            max_group_depth: MAX_GROUP_NESTING_DEPTH,
            max_table_rows: MAX_TABLE_ROWS,
            max_table_cols: MAX_TABLE_COLS,
            max_table_cells: MAX_TABLE_CELLS,
        }
    }
}

impl SlideRenderOptions {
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

/// 2D axis-aligned affine transform (`x' = tx + x * sx`, `y' = ty + y * sy`).
#[derive(Debug, Clone, Copy)]
struct Affine2d {
    tx: f64,
    ty: f64,
    sx: f64,
    sy: f64,
}

impl Affine2d {
    const IDENTITY: Self = Self {
        tx: 0.0,
        ty: 0.0,
        sx: 1.0,
        sy: 1.0,
    };

    #[inline]
    fn map_rect(self, r: RectPt) -> RectPt {
        let x = self.tx + r.x * self.sx;
        let y = self.ty + r.y * self.sy;
        let w = (r.width * self.sx).abs();
        let h = (r.height * self.sy).abs();
        sanitize_rect(RectPt::new(x, y, w, h))
    }

    #[inline]
    fn compose_group(self, group: &GroupModel) -> (RectPt, Self) {
        let mapped_box = self.map_rect(group.bbox_pt);
        let (ch_x, ch_y) = group.child_off_pt;
        let (ch_w, ch_h) = group.child_ext_pt;
        let sx = if ch_w.is_finite() && ch_w > 0.0 {
            mapped_box.width / ch_w
        } else {
            self.sx
        };
        let sy = if ch_h.is_finite() && ch_h > 0.0 {
            mapped_box.height / ch_h
        } else {
            self.sy
        };
        let tx = mapped_box.x - ch_x * sx;
        let ty = mapped_box.y - ch_y * sy;
        (mapped_box, Self { tx, ty, sx, sy })
    }
}

/// Shared immutable rendering configuration passed while emitting one slide.
struct SlideRenderCtx<'a> {
    pres: &'a OssPresentation,
    font_resolver: &'a FontResolver<InstalledFontSet>,
    gradient_bands: usize,
    max_group_depth: usize,
    max_table_rows: usize,
    max_table_cols: usize,
    max_table_cells: usize,
}

/// Renders an [`OssPresentation`] into a validated [`PageLayerTree`].
pub fn render_presentation_to_page_layer_tree(
    pres: &OssPresentation,
    options: &SlideRenderOptions,
) -> Result<PageLayerTree, ConsorsOfficeError> {
    let width_pt = pres.slide_width_pt();
    let height_pt = pres.slide_height_pt();
    if !width_pt.is_finite()
        || !height_pt.is_finite()
        || width_pt <= 0.0
        || height_pt <= 0.0
        || width_pt > 14_400.0
        || height_pt > 14_400.0
    {
        return Err(ConsorsOfficeError::InvalidArgument(format!(
            "슬라이드 크기({width_pt}x{height_pt} pt)가 유효 범위를 벗어났습니다."
        )));
    }

    let font_resolver = FontResolver::with_mode(
        options.installed_fonts.clone(),
        options.font_resolution_mode,
    );
    let ctx = SlideRenderCtx {
        pres,
        font_resolver: &font_resolver,
        gradient_bands: options.gradient_bands.clamp(1, 32),
        max_group_depth: options.max_group_depth,
        max_table_rows: options.max_table_rows,
        max_table_cols: options.max_table_cols,
        max_table_cells: options.max_table_cells,
    };

    let mut pages = Vec::with_capacity(pres.slides.len());
    for (idx, slide) in pres.slides.iter().enumerate() {
        let page = render_slide_page(slide, idx as u32, width_pt, height_pt, &ctx)?;
        pages.push(page);
    }

    let doc_id = options
        .document_id
        .clone()
        .or_else(|| pres.document_id.clone());
    let tree = PageLayerTree::new(doc_id, pages);
    tree.validate()?;
    Ok(tree)
}

fn render_slide_page(
    slide: &SlideModel,
    page_index: u32,
    width_pt: f64,
    height_pt: f64,
    ctx: &SlideRenderCtx<'_>,
) -> Result<PageNode, ConsorsOfficeError> {
    let mut badges: Vec<FontSubstitutionBadge> = Vec::new();
    let mut bg_ops = Vec::new();
    let mut hf_ops = Vec::new();
    let mut body_ops = Vec::new();
    let mut table_ops = Vec::new();
    let mut float_ops = Vec::new();

    // 1. Background layer.
    let bg_rect = RectPt::new(0.0, 0.0, width_pt, height_pt);
    let bg_anchor = SourceAnchor::new(format!("slide:{page_index}:bg"), None);
    match slide.background.as_ref() {
        Some(SlideBackground::Solid { color }) => {
            bg_ops.push(PaintOp::FillRect(FillRectOp {
                anchor: bg_anchor,
                bbox_pt: bg_rect,
                color: *color,
                corner_radius_pt: 0.0,
            }));
        }
        Some(SlideBackground::LinearGradient { angle_deg, stops }) => {
            emit_gradient_rects(
                &bg_anchor,
                bg_rect,
                *angle_deg,
                stops,
                ctx.gradient_bands,
                &mut bg_ops,
            );
        }
        None => {
            bg_ops.push(PaintOp::FillRect(FillRectOp {
                anchor: bg_anchor,
                bbox_pt: bg_rect,
                color: ColorRgba::WHITE,
                corner_radius_pt: 0.0,
            }));
        }
    }

    // 2. Master / Layout inherited elements (HeaderFooter layer).
    for el in &slide.inherited_elements {
        emit_element(el, Affine2d::IDENTITY, 0, ctx, &mut badges, &mut hf_ops)?;
    }

    // 3. Slide-owned elements partitioned into semantic layers.
    for el in &slide.elements {
        match el {
            SlideElement::Shape(shape) if shape.is_header_footer => {
                emit_shape(shape, Affine2d::IDENTITY, ctx, &mut badges, &mut hf_ops);
            }
            SlideElement::Shape(shape) => {
                emit_shape(shape, Affine2d::IDENTITY, ctx, &mut badges, &mut body_ops);
            }
            SlideElement::Group(group) => {
                emit_group(
                    group,
                    Affine2d::IDENTITY,
                    1,
                    ctx,
                    &mut badges,
                    &mut body_ops,
                )?;
            }
            SlideElement::Table(tbl) => {
                emit_table(tbl, Affine2d::IDENTITY, ctx, &mut badges, &mut table_ops)?;
            }
            SlideElement::Picture(pic) => {
                emit_picture(pic, Affine2d::IDENTITY, &mut float_ops);
            }
        }
    }

    let mut layers = vec![PaintLayer {
        kind: PaintLayerKind::Background,
        ops: bg_ops,
    }];
    if !hf_ops.is_empty() {
        layers.push(PaintLayer {
            kind: PaintLayerKind::HeaderFooter,
            ops: hf_ops,
        });
    }
    if !body_ops.is_empty() {
        layers.push(PaintLayer {
            kind: PaintLayerKind::Body,
            ops: body_ops,
        });
    }
    if !table_ops.is_empty() {
        layers.push(PaintLayer {
            kind: PaintLayerKind::Table,
            ops: table_ops,
        });
    }
    if !float_ops.is_empty() {
        layers.push(PaintLayer {
            kind: PaintLayerKind::Float,
            ops: float_ops,
        });
    }

    let font_substitutions = badges.iter().map(FontSubstitution::from).collect();

    Ok(PageNode {
        page_index,
        width_pt,
        height_pt,
        layers,
        font_substitutions,
    })
}

fn emit_element(
    el: &SlideElement,
    affine: Affine2d,
    group_depth: usize,
    ctx: &SlideRenderCtx<'_>,
    badges: &mut Vec<FontSubstitutionBadge>,
    ops: &mut Vec<PaintOp>,
) -> Result<(), ConsorsOfficeError> {
    match el {
        SlideElement::Shape(shape) => {
            emit_shape(shape, affine, ctx, badges, ops);
        }
        SlideElement::Group(group) => {
            emit_group(group, affine, group_depth + 1, ctx, badges, ops)?;
        }
        SlideElement::Table(tbl) => {
            emit_table(tbl, affine, ctx, badges, ops)?;
        }
        SlideElement::Picture(pic) => {
            emit_picture(pic, affine, ops);
        }
    }
    Ok(())
}

fn emit_group(
    group: &GroupModel,
    affine: Affine2d,
    depth: usize,
    ctx: &SlideRenderCtx<'_>,
    badges: &mut Vec<FontSubstitutionBadge>,
    ops: &mut Vec<PaintOp>,
) -> Result<(), ConsorsOfficeError> {
    if depth > ctx.max_group_depth {
        return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
            "그룹 도형('{}') 렌더링 중첩 깊이({depth})가 허용 상한({})을 초과했습니다.",
            group.source_node_id, ctx.max_group_depth
        )));
    }
    let (mapped_box, child_affine) = affine.compose_group(group);
    let label = (!group.name.trim().is_empty()).then(|| clean_id_str(&group.name));
    ops.push(PaintOp::GroupPush(GroupPushOp {
        anchor: SourceAnchor::new(clean_id_str(&group.source_node_id), group.byte_range),
        bbox_pt: mapped_box,
        opacity: 1.0,
        label,
    }));
    for child in &group.children {
        emit_element(child, child_affine, depth, ctx, badges, ops)?;
    }
    ops.push(PaintOp::GroupPop);
    Ok(())
}

fn emit_shape(
    shape: &ShapeModel,
    affine: Affine2d,
    ctx: &SlideRenderCtx<'_>,
    badges: &mut Vec<FontSubstitutionBadge>,
    ops: &mut Vec<PaintOp>,
) {
    let rect = affine.map_rect(shape.bbox_pt);
    let anchor = SourceAnchor::new(clean_id_str(&shape.source_node_id), shape.byte_range);

    match &shape.geometry {
        ShapeGeometry::Line => {
            if let Some(stroke) = shape.stroke {
                ops.push(PaintOp::Path(PathOp {
                    anchor: anchor.clone(),
                    bbox_pt: rect,
                    commands: vec![
                        PathCommand::MoveTo {
                            to: PointPt::new(rect.x, rect.y),
                        },
                        PathCommand::LineTo {
                            to: PointPt::new(rect.right(), rect.bottom()),
                        },
                    ],
                    fill: None,
                    stroke: Some(StrokeStyle {
                        color: stroke.color,
                        width_pt: stroke.width_pt.max(0.25),
                    }),
                }));
            }
        }
        ShapeGeometry::Ellipse => {
            let fill_color = match &shape.fill {
                FillSpec::Solid { color } => Some(*color),
                FillSpec::LinearGradient { stops, .. } => stops.first().map(|(_, c)| *c),
                _ => None,
            };
            let stroke_style = shape.stroke.map(|s| StrokeStyle {
                color: s.color,
                width_pt: s.width_pt.max(0.25),
            });
            if fill_color.is_some() || stroke_style.is_some() {
                ops.push(PaintOp::Path(PathOp {
                    anchor: anchor.clone(),
                    bbox_pt: rect,
                    commands: ellipse_path_commands(rect),
                    fill: fill_color,
                    stroke: stroke_style,
                }));
            }
        }
        ShapeGeometry::Rect | ShapeGeometry::RoundRect { .. } | ShapeGeometry::Other { .. } => {
            let corner_radius_pt = match shape.geometry {
                ShapeGeometry::RoundRect { corner_ratio } => {
                    (rect.width.min(rect.height) * corner_ratio).max(0.0)
                }
                _ => 0.0,
            };
            match &shape.fill {
                FillSpec::None => {}
                FillSpec::Solid { color } => {
                    ops.push(PaintOp::FillRect(FillRectOp {
                        anchor: anchor.clone(),
                        bbox_pt: rect,
                        color: *color,
                        corner_radius_pt,
                    }));
                }
                FillSpec::LinearGradient { angle_deg, stops } => {
                    emit_gradient_rects(&anchor, rect, *angle_deg, stops, ctx.gradient_bands, ops);
                }
                FillSpec::PictureRef { resource_id } => {
                    let (nw, nh) = ctx
                        .pres
                        .media
                        .get(resource_id)
                        .map_or((1, 1), |m| (m.width_px.max(1), m.height_px.max(1)));
                    ops.push(PaintOp::ImageRef(ImageRefOp {
                        anchor: SourceAnchor::new(
                            clean_id_str(&format!("{}:blip", shape.source_node_id)),
                            shape.byte_range,
                        ),
                        bbox_pt: rect,
                        resource_id: clean_id_str(resource_id),
                        natural_width_px: nw,
                        natural_height_px: nh,
                        opacity: 1.0,
                    }));
                }
            }
            if let Some(stroke) = shape.stroke {
                if rect.width == 0.0 || rect.height == 0.0 {
                    ops.push(PaintOp::Path(PathOp {
                        anchor: SourceAnchor::new(
                            clean_id_str(&format!("{}:stroke", shape.source_node_id)),
                            shape.byte_range,
                        ),
                        bbox_pt: rect,
                        commands: vec![
                            PathCommand::MoveTo {
                                to: PointPt::new(rect.x, rect.y),
                            },
                            PathCommand::LineTo {
                                to: PointPt::new(rect.right(), rect.bottom()),
                            },
                        ],
                        fill: None,
                        stroke: Some(StrokeStyle {
                            color: stroke.color,
                            width_pt: stroke.width_pt.max(0.25),
                        }),
                    }));
                } else {
                    ops.push(PaintOp::StrokeRect(StrokeRectOp {
                        anchor: SourceAnchor::new(
                            clean_id_str(&format!("{}:stroke", shape.source_node_id)),
                            shape.byte_range,
                        ),
                        bbox_pt: rect,
                        color: stroke.color,
                        stroke_width_pt: stroke.width_pt.max(0.25),
                    }));
                }
            }
        }
    }

    emit_paragraphs(&shape.paragraphs, rect, ctx.font_resolver, badges, ops);
}

fn emit_table(
    tbl: &TableModel,
    affine: Affine2d,
    ctx: &SlideRenderCtx<'_>,
    badges: &mut Vec<FontSubstitutionBadge>,
    ops: &mut Vec<PaintOp>,
) -> Result<(), ConsorsOfficeError> {
    let frame_rect = affine.map_rect(tbl.bbox_pt);
    let num_rows = tbl.rows.len();
    if num_rows == 0 {
        return Ok(());
    }
    let num_cols = tbl
        .col_widths_emu
        .len()
        .max(tbl.rows.iter().map(|r| r.cells.len()).max().unwrap_or(0));
    if num_cols == 0 {
        return Ok(());
    }
    if num_rows > ctx.max_table_rows || num_cols > ctx.max_table_cols {
        return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
            "표('{}') 크기({num_rows}x{num_cols})가 렌더링 상한({}x{})을 초과했습니다.",
            tbl.source_node_id, ctx.max_table_rows, ctx.max_table_cols
        )));
    }
    let total_grid_cells = num_rows.checked_mul(num_cols).ok_or_else(|| {
        ConsorsOfficeError::ResourceBudgetExceeded(format!(
            "표('{}') 그리드 크기가 오버플로했습니다.",
            tbl.source_node_id
        ))
    })?;
    if total_grid_cells > ctx.max_table_cells {
        return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
            "표('{}') 그리드 셀 수({total_grid_cells})가 렌더링 상한({})을 초과했습니다.",
            tbl.source_node_id, ctx.max_table_cells
        )));
    }

    // Compute scaled column widths matching `frame_rect.width`.
    let raw_col_sum: f64 = tbl
        .col_widths_emu
        .iter()
        .map(|&w| (w.max(0) as f64) / 12_700.0)
        .sum();
    let col_widths: Vec<f64> = if raw_col_sum > 0.0 && tbl.col_widths_emu.len() == num_cols {
        let scale = if frame_rect.width > 0.0 {
            frame_rect.width / raw_col_sum
        } else {
            1.0
        };
        tbl.col_widths_emu
            .iter()
            .map(|&w| ((w.max(0) as f64) / 12_700.0 * scale).max(1.0))
            .collect()
    } else {
        vec![(frame_rect.width / num_cols as f64).max(1.0); num_cols]
    };

    let raw_row_sum: f64 = tbl
        .rows
        .iter()
        .map(|r| (r.height_emu.max(127_000) as f64) / 12_700.0)
        .sum();
    let row_scale = if raw_row_sum > 0.0 && frame_rect.height > 0.0 {
        frame_rect.height / raw_row_sum
    } else {
        1.0
    };
    let row_heights: Vec<f64> = tbl
        .rows
        .iter()
        .map(|r| ((r.height_emu.max(127_000) as f64) / 12_700.0 * row_scale).max(10.0))
        .collect();

    let mut col_x = Vec::with_capacity(num_cols + 1);
    let mut acc_x = frame_rect.x;
    col_x.push(acc_x);
    for &w in &col_widths {
        acc_x += w;
        col_x.push(acc_x);
    }

    let mut row_y = Vec::with_capacity(num_rows + 1);
    let mut acc_y = frame_rect.y;
    row_y.push(acc_y);
    for &h in &row_heights {
        acc_y += h;
        row_y.push(acc_y);
    }

    let mut covered: HashSet<(usize, usize)> = HashSet::new();
    let mut span_ops_budget: usize = 0;

    for (r_idx, row) in tbl.rows.iter().enumerate() {
        for (c_idx, cell) in row.cells.iter().enumerate() {
            if c_idx >= num_cols {
                continue;
            }
            let span_c = cell.grid_span.min(num_cols - c_idx).max(1);
            let span_r = cell.row_span.min(num_rows - r_idx).max(1);
            let span_area = span_r.checked_mul(span_c).ok_or_else(|| {
                ConsorsOfficeError::ResourceBudgetExceeded(format!(
                    "표('{}') 셀('{}') 병합 면적이 오버플로했습니다.",
                    tbl.source_node_id, cell.source_node_id
                ))
            })?;
            span_ops_budget = span_ops_budget.saturating_add(span_area);
            if span_ops_budget > ctx.max_table_cells {
                return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                    "표('{}') 병합 전개 수({span_ops_budget})가 렌더링 상한({})을 초과했습니다.",
                    tbl.source_node_id, ctx.max_table_cells
                )));
            }
            let cell_rect = sanitize_rect(RectPt::new(
                col_x[c_idx],
                row_y[r_idx],
                col_x[c_idx + span_c] - col_x[c_idx],
                row_y[r_idx + span_r] - row_y[r_idx],
            ));

            let is_covered = cell.h_merge || cell.v_merge || covered.contains(&(r_idx, c_idx));
            if !is_covered {
                for dr in 0..span_r {
                    for dc in 0..span_c {
                        if dr != 0 || dc != 0 {
                            covered.insert((r_idx + dr, c_idx + dc));
                        }
                    }
                }
                let cell_anchor =
                    SourceAnchor::new(clean_id_str(&cell.source_node_id), cell.byte_range);
                match &cell.fill {
                    FillSpec::None => {}
                    FillSpec::Solid { color } => {
                        ops.push(PaintOp::FillRect(FillRectOp {
                            anchor: cell_anchor.clone(),
                            bbox_pt: cell_rect,
                            color: *color,
                            corner_radius_pt: 0.0,
                        }));
                    }
                    FillSpec::LinearGradient { angle_deg, stops } => {
                        emit_gradient_rects(
                            &cell_anchor,
                            cell_rect,
                            *angle_deg,
                            stops,
                            ctx.gradient_bands,
                            ops,
                        );
                    }
                    FillSpec::PictureRef { .. } => {}
                }
                emit_cell_borders(
                    &cell.source_node_id,
                    cell.byte_range,
                    cell_rect,
                    &cell.borders,
                    ops,
                );
            }

            // Always emit any non-empty text runs even if a malformed file put text in a merged
            // follower cell, preserving 100% lossless text fidelity.
            emit_paragraphs(&cell.paragraphs, cell_rect, ctx.font_resolver, badges, ops);
        }
    }
    Ok(())
}

fn emit_cell_borders(
    cell_id: &str,
    byte_range: Option<(usize, usize)>,
    rect: RectPt,
    borders: &super::model::TableCellBorders,
    ops: &mut Vec<PaintOp>,
) {
    let edges: [(&str, Option<StrokeSpec>, PointPt, PointPt); 4] = [
        (
            "top",
            borders.top,
            PointPt::new(rect.x, rect.y),
            PointPt::new(rect.right(), rect.y),
        ),
        (
            "bottom",
            borders.bottom,
            PointPt::new(rect.x, rect.bottom()),
            PointPt::new(rect.right(), rect.bottom()),
        ),
        (
            "left",
            borders.left,
            PointPt::new(rect.x, rect.y),
            PointPt::new(rect.x, rect.bottom()),
        ),
        (
            "right",
            borders.right,
            PointPt::new(rect.right(), rect.y),
            PointPt::new(rect.right(), rect.bottom()),
        ),
    ];
    let mut emitted_any = false;
    for (edge_name, stroke_opt, p0, p1) in edges {
        if let Some(stroke) = stroke_opt {
            emitted_any = true;
            ops.push(PaintOp::Path(PathOp {
                anchor: SourceAnchor::new(
                    clean_id_str(&format!("{cell_id}:bd:{edge_name}")),
                    byte_range,
                ),
                bbox_pt: rect,
                commands: vec![
                    PathCommand::MoveTo { to: p0 },
                    PathCommand::LineTo { to: p1 },
                ],
                fill: None,
                stroke: Some(StrokeStyle {
                    color: stroke.color,
                    width_pt: stroke.width_pt.max(0.25),
                }),
            }));
        }
    }
    if !emitted_any {
        ops.push(PaintOp::StrokeRect(StrokeRectOp {
            anchor: SourceAnchor::new(clean_id_str(&format!("{cell_id}:grid")), byte_range),
            bbox_pt: rect,
            color: ColorRgba::rgb(203, 213, 225),
            stroke_width_pt: 0.5,
        }));
    }
}

fn emit_picture(pic: &PictureModel, affine: Affine2d, ops: &mut Vec<PaintOp>) {
    let rect = affine.map_rect(pic.bbox_pt);
    ops.push(PaintOp::ImageRef(ImageRefOp {
        anchor: SourceAnchor::new(clean_id_str(&pic.source_node_id), pic.byte_range),
        bbox_pt: rect,
        resource_id: clean_id_str(&pic.resource_id),
        natural_width_px: pic.natural_width_px.max(1),
        natural_height_px: pic.natural_height_px.max(1),
        opacity: pic.opacity.clamp(0.0, 1.0),
    }));
}

fn emit_paragraphs(
    paragraphs: &[ParagraphModel],
    container: RectPt,
    font_resolver: &FontResolver<InstalledFontSet>,
    badges: &mut Vec<FontSubstitutionBadge>,
    ops: &mut Vec<PaintOp>,
) {
    let pad_x = 4.0_f64.min(container.width * 0.1);
    let pad_y = 3.0_f64.min(container.height * 0.1);
    let inner_x = container.x + pad_x;
    let inner_w = (container.width - pad_x * 2.0).max(12.0);
    let mut cursor_y = container.y + pad_y;

    for para in paragraphs {
        if para.runs.is_empty() {
            cursor_y += 14.0;
            continue;
        }
        let indent_x = f64::from(para.level) * 14.0;
        let line_x_start = inner_x + indent_x;
        let avail_w = (inner_w - indent_x).max(12.0);

        let max_font_pt = para
            .runs
            .iter()
            .map(|r| r.font_size_pt)
            .fold(12.0_f64, f64::max)
            .clamp(6.0, 400.0);
        let line_h = max_font_pt * 1.25;

        // Estimate total paragraph width for alignment.
        let total_w: f64 = para
            .runs
            .iter()
            .map(|r| estimate_run_width_pt(&r.text, r.font_size_pt, 1.0))
            .sum();
        let align_offset = match para.align {
            TextAlign::Center => ((avail_w - total_w) * 0.5).max(0.0),
            TextAlign::Right => (avail_w - total_w).max(0.0),
            TextAlign::Left | TextAlign::Justify => 0.0,
        };
        let mut cursor_x = line_x_start + align_offset;

        for run in &para.runs {
            if run.text.is_empty() {
                continue;
            }
            let visual = resolve_run_font(
                font_resolver,
                &run.requested_font,
                run.font_size_pt,
                run.weight,
                run.italic,
                run.color,
                badges,
            );
            for (chunk_idx, chunk) in split_utf8_chunks(&run.text, MAX_RUN_CHUNK_BYTES)
                .into_iter()
                .enumerate()
            {
                let est_w = estimate_run_width_pt(
                    chunk,
                    visual.font_size_pt,
                    f64::from(visual.width_scale),
                )
                .max(1.0);
                let run_h = (visual.font_size_pt * 1.2).max(1.0);
                let run_rect = sanitize_rect(RectPt::new(cursor_x, cursor_y, est_w, run_h));
                let node_id = if chunk_idx == 0 {
                    clean_id_str(&run.source_node_id)
                } else {
                    clean_id_str(&format!("{}:c{chunk_idx}", run.source_node_id))
                };
                ops.push(PaintOp::TextRun(TextRunOp {
                    anchor: SourceAnchor::new(node_id, run.byte_range),
                    bbox_pt: run_rect,
                    text: chunk.to_string(),
                    font_family: visual.resolved_font.clone(),
                    font_size_pt: visual.font_size_pt,
                    weight: visual.weight,
                    italic: visual.italic,
                    color: visual.color,
                    baseline_y_pt: (run_rect.y + visual.font_size_pt).clamp(-999_000.0, 999_000.0),
                    width_scale: visual.width_scale,
                    glyph_advances_pt: Vec::new(),
                }));
                cursor_x += est_w;
            }
        }
        cursor_y += line_h;
    }
}

fn emit_gradient_rects(
    base_anchor: &SourceAnchor,
    rect: RectPt,
    angle_deg: f64,
    stops: &[(f32, ColorRgba)],
    bands: usize,
    ops: &mut Vec<PaintOp>,
) {
    if stops.is_empty() {
        return;
    }
    if stops.len() == 1 || bands <= 1 {
        ops.push(PaintOp::FillRect(FillRectOp {
            anchor: base_anchor.clone(),
            bbox_pt: rect,
            color: stops[0].1,
            corner_radius_pt: 0.0,
        }));
        return;
    }
    let normalized_angle = angle_deg.rem_euclid(360.0);
    let vertical =
        (45.0..135.0).contains(&normalized_angle) || (225.0..315.0).contains(&normalized_angle);
    for i in 0..bands {
        let t = (i as f32 + 0.5) / bands as f32;
        let color = sample_gradient_color(stops, t);
        let band_rect = if vertical {
            let bh = rect.height / bands as f64;
            RectPt::new(rect.x, rect.y + bh * i as f64, rect.width, bh)
        } else {
            let bw = rect.width / bands as f64;
            RectPt::new(rect.x + bw * i as f64, rect.y, bw, rect.height)
        };
        ops.push(PaintOp::FillRect(FillRectOp {
            anchor: SourceAnchor::new(
                clean_id_str(&format!("{}:g{i}", base_anchor.source_node_id)),
                base_anchor.byte_range,
            ),
            bbox_pt: sanitize_rect(band_rect),
            color,
            corner_radius_pt: 0.0,
        }));
    }
}

fn sample_gradient_color(stops: &[(f32, ColorRgba)], t: f32) -> ColorRgba {
    if t <= stops[0].0 {
        return stops[0].1;
    }
    for win in stops.windows(2) {
        let (p0, c0) = win[0];
        let (p1, c1) = win[1];
        if t <= p1 {
            let span = (p1 - p0).max(f32::EPSILON);
            let f = ((t - p0) / span).clamp(0.0, 1.0);
            let lerp = |a: u8, b: u8| -> u8 {
                (f32::from(a) + (f32::from(b) - f32::from(a)) * f)
                    .round()
                    .clamp(0.0, 255.0) as u8
            };
            return ColorRgba::rgba(
                lerp(c0.r, c1.r),
                lerp(c0.g, c1.g),
                lerp(c0.b, c1.b),
                lerp(c0.a, c1.a),
            );
        }
    }
    stops.last().map_or(ColorRgba::WHITE, |(_, c)| *c)
}

fn ellipse_path_commands(rect: RectPt) -> Vec<PathCommand> {
    let cx = rect.x + rect.width * 0.5;
    let cy = rect.y + rect.height * 0.5;
    let rx = rect.width * 0.5;
    let ry = rect.height * 0.5;
    let k = 0.552_284_749_8;
    let ox = rx * k;
    let oy = ry * k;
    vec![
        PathCommand::MoveTo {
            to: PointPt::new(cx, rect.y),
        },
        PathCommand::CubicTo {
            ctrl1: PointPt::new(cx + ox, rect.y),
            ctrl2: PointPt::new(rect.right(), cy - oy),
            to: PointPt::new(rect.right(), cy),
        },
        PathCommand::CubicTo {
            ctrl1: PointPt::new(rect.right(), cy + oy),
            ctrl2: PointPt::new(cx + ox, rect.bottom()),
            to: PointPt::new(cx, rect.bottom()),
        },
        PathCommand::CubicTo {
            ctrl1: PointPt::new(cx - ox, rect.bottom()),
            ctrl2: PointPt::new(rect.x, cy + oy),
            to: PointPt::new(rect.x, cy),
        },
        PathCommand::CubicTo {
            ctrl1: PointPt::new(rect.x, cy - oy),
            ctrl2: PointPt::new(cx - ox, rect.y),
            to: PointPt::new(cx, rect.y),
        },
        PathCommand::Close,
    ]
}

fn estimate_run_width_pt(text: &str, font_size_pt: f64, width_scale: f64) -> f64 {
    let units: f64 = text
        .chars()
        .map(|c| if c.is_ascii() { 0.55 } else { 1.0 })
        .sum();
    (units * font_size_pt * width_scale).max(font_size_pt * 0.3)
}

fn sanitize_rect(r: RectPt) -> RectPt {
    let clamp_coord = |v: f64| -> f64 {
        if v.is_finite() {
            v.clamp(-999_000.0, 999_000.0)
        } else {
            0.0
        }
    };
    let clamp_dim = |v: f64| -> f64 {
        if v.is_finite() {
            v.clamp(0.0, 999_000.0)
        } else {
            0.0
        }
    };
    RectPt::new(
        clamp_coord(r.x),
        clamp_coord(r.y),
        clamp_dim(r.width),
        clamp_dim(r.height),
    )
}

fn clean_id_str(raw: &str) -> String {
    let cleaned: String = raw.chars().filter(|c| !c.is_control()).collect();
    let trimmed = cleaned.trim();
    if trimmed.is_empty() {
        return "node".to_string();
    }
    if trimmed.len() <= 240 {
        return trimmed.to_string();
    }
    let mut end = 240;
    while end > 0 && !trimmed.is_char_boundary(end) {
        end -= 1;
    }
    trimmed[..end].to_string()
}

/// Splits `text` into valid UTF-8 chunks each at most `max_bytes` bytes (Rust 1.88 compatible).
fn split_utf8_chunks(text: &str, max_bytes: usize) -> Vec<&str> {
    if text.len() <= max_bytes {
        return vec![text];
    }
    let mut out = Vec::new();
    let mut start = 0usize;
    while start < text.len() {
        let mut end = (start + max_bytes).min(text.len());
        while end > start && !text.is_char_boundary(end) {
            end -= 1;
        }
        if end == start {
            break;
        }
        out.push(&text[start..end]);
        start = end;
    }
    out
}
