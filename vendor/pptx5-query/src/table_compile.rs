//! Phase 4 DrawingML Table (`a:tbl`) Query Compiler:
//! 13-Region Table Style Cascade, `<a:tr h="0">` Dynamic Row-Height Expansion,
//! `O(log R + log C)` Prefix-Sum Sub-Table Cell Viewport Culling, and
//! ECMA-376 Collapsed Shared-Edge Border Conflict Solver.

use crate::{ExplainPlan, Projection, SceneQuery, TextQueryContext};
use pptx5_geom::{ArenaPathRef, PathArena};
use pptx5_layout::{
    compile_shape_text_layout, CompiledTextLayout, GlyphCacheKey, LayoutCseStats, TextStyleCascade,
};
pub use pptx5_layout::{CompiledTable, CompiledTableBorderSegment, CompiledTableCell};
use pptx5_model::{
    synthesize_builtin_office_table_style, Affine2D, BorderMask, CellFlags, Emu, FillStyle,
    NineLevelStyleSheet, PropMask, RawShapeStyle, RawTableCell, RawTableNode, RgbColor,
    RunPropMask, ShapeFlags, StrokeStyle, TableFlags, TableRegion, TableStyleDef, TextAnchor,
    TextVerticalMode, ThemePalette,
};
use std::collections::{BTreeMap, HashMap};

#[derive(Clone, Copy, Default)]
struct CandidateBorder {
    tier: u8,
    region_rank: u8,
    stroke: Option<StrokeStyle>,
}

impl CandidateBorder {
    #[inline]
    fn apply_style_slot(&mut self, rank: u8, slot: Option<Option<StrokeStyle>>) {
        if let Some(st_opt) = slot {
            self.tier = 1;
            self.region_rank = rank;
            self.stroke = st_opt;
        }
    }

    #[inline]
    fn apply_explicit_slot(&mut self, slot: Option<Option<StrokeStyle>>) {
        if let Some(st_opt) = slot {
            self.tier = 2;
            self.region_rank = 255;
            self.stroke = st_opt;
        }
    }
}

fn resolve_shared_edge_winner(a: CandidateBorder, b: CandidateBorder) -> Option<StrokeStyle> {
    if a.tier == 0 && b.tier == 0 {
        return None;
    }
    if a.tier != b.tier {
        return if a.tier > b.tier { a.stroke } else { b.stroke };
    }
    if a.tier == 2 {
        return match (a.stroke, b.stroke) {
            (Some(sa), Some(sb)) => {
                if sb.width.0 >= sa.width.0 {
                    Some(sb)
                } else {
                    Some(sa)
                }
            }
            (Some(sa), None) => Some(sa),
            (None, Some(sb)) => Some(sb),
            (None, None) => None,
        };
    }
    if a.region_rank != b.region_rank {
        return if a.region_rank > b.region_rank {
            a.stroke
        } else {
            b.stroke
        };
    }
    match (a.stroke, b.stroke) {
        (Some(sa), Some(sb)) => {
            if sb.width.0 >= sa.width.0 {
                Some(sb)
            } else {
                Some(sa)
            }
        }
        (Some(sa), None) => Some(sa),
        (None, Some(sb)) => Some(sb),
        (None, None) => None,
    }
}

#[derive(Clone)]
struct ResolvedCellAppearance {
    fill: FillStyle,
    text_color: Option<RgbColor>,
    font_family: Option<String>,
    bold: Option<bool>,
    italic: Option<bool>,
    left: CandidateBorder,
    right: CandidateBorder,
    top: CandidateBorder,
    bottom: CandidateBorder,
    diag_tl_to_br: Option<StrokeStyle>,
    diag_bl_to_tr: Option<StrokeStyle>,
}

fn evaluate_cell_region_cascade(
    tbl: &RawTableNode,
    style_def: &TableStyleDef,
    r: usize,
    c: usize,
    cell: &RawTableCell,
) -> ResolvedCellAppearance {
    let rows = tbl.rows;
    let cols = tbl.cols;
    let r_end = (r + (cell.row_span as usize).saturating_sub(1)).min(rows.saturating_sub(1));
    let c_end = (c + (cell.grid_span as usize).saturating_sub(1)).min(cols.saturating_sub(1));

    let tf = tbl.table_flags;
    let has_first_row = tf.has(TableFlags::FIRST_ROW);
    let has_last_row = tf.has(TableFlags::LAST_ROW) && !(has_first_row && rows <= 1);
    let has_first_col = tf.has(TableFlags::FIRST_COL);
    let has_last_col = tf.has(TableFlags::LAST_COL) && !(has_first_col && cols <= 1);
    let has_band_row = tf.has(TableFlags::BAND_ROW);
    let has_band_col = tf.has(TableFlags::BAND_COL);

    let in_first_row = has_first_row && r == 0;
    let in_last_row = has_last_row && r_end + 1 == rows;
    let in_first_col = has_first_col && c == 0;
    let in_last_col = has_last_col && c_end + 1 == cols;

    let mut active_regions: [(TableRegion, usize, usize, usize, usize); 8] =
        [(TableRegion::WholeTbl, 0, 0, 0, 0); 8];
    let mut reg_len = 0usize;

    active_regions[reg_len] = (
        TableRegion::WholeTbl,
        0,
        rows.saturating_sub(1),
        0,
        cols.saturating_sub(1),
    );
    reg_len += 1;

    if has_band_row && !in_first_row && !in_last_row {
        let band_r = if has_first_row {
            r.saturating_sub(1)
        } else {
            r
        };
        let reg = if band_r % 2 == 0 {
            TableRegion::Band1H
        } else {
            TableRegion::Band2H
        };
        active_regions[reg_len] = (reg, r, r_end, 0, cols.saturating_sub(1));
        reg_len += 1;
    }

    if has_band_col && !in_first_col && !in_last_col {
        let band_c = if has_first_col {
            c.saturating_sub(1)
        } else {
            c
        };
        let reg = if band_c % 2 == 0 {
            TableRegion::Band1V
        } else {
            TableRegion::Band2V
        };
        active_regions[reg_len] = (reg, 0, rows.saturating_sub(1), c, c_end);
        reg_len += 1;
    }

    if in_last_col {
        active_regions[reg_len] = (
            TableRegion::LastCol,
            0,
            rows.saturating_sub(1),
            cols.saturating_sub(1),
            cols.saturating_sub(1),
        );
        reg_len += 1;
    }
    if in_first_col {
        active_regions[reg_len] = (TableRegion::FirstCol, 0, rows.saturating_sub(1), 0, 0);
        reg_len += 1;
    }
    if in_last_row {
        active_regions[reg_len] = (
            TableRegion::LastRow,
            rows.saturating_sub(1),
            rows.saturating_sub(1),
            0,
            cols.saturating_sub(1),
        );
        reg_len += 1;
    }
    if in_first_row {
        active_regions[reg_len] = (TableRegion::FirstRow, 0, 0, 0, cols.saturating_sub(1));
        reg_len += 1;
    }

    if in_last_row && in_last_col {
        active_regions[reg_len] = (
            TableRegion::SeCell,
            rows.saturating_sub(1),
            rows.saturating_sub(1),
            cols.saturating_sub(1),
            cols.saturating_sub(1),
        );
        reg_len += 1;
    } else if in_last_row && in_first_col {
        active_regions[reg_len] = (
            TableRegion::SwCell,
            rows.saturating_sub(1),
            rows.saturating_sub(1),
            0,
            0,
        );
        reg_len += 1;
    } else if in_first_row && in_last_col {
        active_regions[reg_len] = (
            TableRegion::NeCell,
            0,
            0,
            cols.saturating_sub(1),
            cols.saturating_sub(1),
        );
        reg_len += 1;
    } else if in_first_row && in_first_col {
        active_regions[reg_len] = (TableRegion::NwCell, 0, 0, 0, 0);
        reg_len += 1;
    }

    let mut fill = FillStyle::None;
    let mut text_color = None;
    let mut font_family = None;
    let mut bold = None;
    let mut italic = None;
    let mut left = CandidateBorder::default();
    let mut right = CandidateBorder::default();
    let mut top = CandidateBorder::default();
    let mut bottom = CandidateBorder::default();
    let mut diag_tl = CandidateBorder::default();
    let mut diag_bl = CandidateBorder::default();

    for &(reg, r0, r1, c0, c1) in &active_regions[..reg_len] {
        let rank = reg as u8;
        if let Some(ref part) = style_def.parts[reg as usize] {
            if let Some(ref f) = part.fill {
                fill = f.clone();
            }
            if part.text_color.is_some() {
                text_color = part.text_color;
            }
            if part.font_family.is_some() {
                font_family = part.font_family.clone();
            }
            if part.bold.is_some() {
                bold = part.bold;
            }
            if part.italic.is_some() {
                italic = part.italic;
            }

            let l_slot = if c == c0 {
                part.borders.get_slot(BorderMask::LEFT)
            } else {
                part.borders.get_slot(BorderMask::INSIDE_V)
            };
            let r_slot = if c_end == c1 {
                part.borders.get_slot(BorderMask::RIGHT)
            } else {
                part.borders.get_slot(BorderMask::INSIDE_V)
            };
            let t_slot = if r == r0 {
                part.borders.get_slot(BorderMask::TOP)
            } else {
                part.borders.get_slot(BorderMask::INSIDE_H)
            };
            let b_slot = if r_end == r1 {
                part.borders.get_slot(BorderMask::BOTTOM)
            } else {
                part.borders.get_slot(BorderMask::INSIDE_H)
            };

            left.apply_style_slot(rank, l_slot);
            right.apply_style_slot(rank, r_slot);
            top.apply_style_slot(rank, t_slot);
            bottom.apply_style_slot(rank, b_slot);
            diag_tl.apply_style_slot(rank, part.borders.get_slot(BorderMask::TL_TO_BR));
            diag_bl.apply_style_slot(rank, part.borders.get_slot(BorderMask::BL_TO_TR));
        }
    }

    if cell.flags.has(CellFlags::EXPLICIT_FILL) {
        if let Some(ref cf) = cell.fill {
            fill = cf.clone();
        }
    }

    left.apply_explicit_slot(cell.borders.get_slot(BorderMask::LEFT));
    right.apply_explicit_slot(cell.borders.get_slot(BorderMask::RIGHT));
    top.apply_explicit_slot(cell.borders.get_slot(BorderMask::TOP));
    bottom.apply_explicit_slot(cell.borders.get_slot(BorderMask::BOTTOM));
    diag_tl.apply_explicit_slot(cell.borders.get_slot(BorderMask::TL_TO_BR));
    diag_bl.apply_explicit_slot(cell.borders.get_slot(BorderMask::BL_TO_TR));

    ResolvedCellAppearance {
        fill,
        text_color,
        font_family,
        bold,
        italic,
        left,
        right,
        top,
        bottom,
        diag_tl_to_br: diag_tl.stroke,
        diag_bl_to_tr: diag_bl.stroke,
    }
}

fn build_cell_style_sheet(
    cell: &RawTableCell,
    app: &ResolvedCellAppearance,
) -> Option<NineLevelStyleSheet> {
    let has_table_tx_override = app.text_color.is_some()
        || app.font_family.is_some()
        || app.bold.is_some()
        || app.italic.is_some();
    if cell.lst_style.is_none() && !has_table_tx_override {
        return None;
    }

    let mut sheet = cell.lst_style.as_deref().cloned().unwrap_or_default();
    if has_table_tx_override {
        for lvl in 0..9u8 {
            let entry = &mut sheet.levels[lvl as usize];
            if let Some(clr) = app.text_color {
                if !entry.def_rpr.mask.has(RunPropMask::COLOR) {
                    entry.def_rpr.color = Some(clr);
                    entry.def_rpr.mask.set(RunPropMask::COLOR);
                }
                if !entry.def_rpr.mask.has(RunPropMask::TEXT_FILL) {
                    entry.def_rpr.text_fill = Some(FillStyle::solid_opaque(clr));
                    entry.def_rpr.mask.set(RunPropMask::TEXT_FILL);
                }
            }
            if let Some(ref fam) = app.font_family {
                if !entry.def_rpr.mask.has(RunPropMask::LATIN_FONT) {
                    entry.def_rpr.latin_font = Some(fam.clone());
                    entry.def_rpr.mask.set(RunPropMask::LATIN_FONT);
                }
            }
            if let Some(b) = app.bold {
                if !entry.def_rpr.mask.has(RunPropMask::BOLD) {
                    entry.def_rpr.bold = b;
                    entry.def_rpr.mask.set(RunPropMask::BOLD);
                }
            }
            if let Some(i) = app.italic {
                if !entry.def_rpr.mask.has(RunPropMask::ITALIC) {
                    entry.def_rpr.italic = i;
                    entry.def_rpr.mask.set(RunPropMask::ITALIC);
                }
            }
        }
    }
    Some(sheet)
}

fn compile_single_cell_text(
    cell: &RawTableCell,
    app: &ResolvedCellAppearance,
    cell_size: (i64, i64),
    tctx: &mut TextQueryContext<'_>,
    arena: &mut PathArena,
    glyph_cse: &mut HashMap<GlyphCacheKey, ArenaPathRef>,
    stats: &mut LayoutCseStats,
) -> CompiledTextLayout {
    let (cell_w, cell_h) = cell_size;
    let mut bp = cell.body_props.unwrap_or_default();
    bp.l_ins = cell.mar_l;
    bp.r_ins = cell.mar_r;
    bp.t_ins = cell.mar_t;
    bp.b_ins = cell.mar_b;
    if cell.flags.has(CellFlags::EXPLICIT_ANCHOR) {
        bp.anchor = cell.anchor;
    }
    if cell.flags.has(CellFlags::ANCHOR_CTR) {
        bp.anchor_ctr = true;
    }
    if cell.flags.has(CellFlags::EXPLICIT_VERT) {
        bp.vert = cell.vert;
    }

    let synth_lst = build_cell_style_sheet(cell, app);
    let synth_shape = RawShapeStyle {
        id: 0,
        name: String::new(),
        prop_mask: PropMask(PropMask::TEXT),
        flags: ShapeFlags::default(),
        placeholder: None,
        xfrm: None,
        geom: None,
        fill: None,
        stroke: None,
        shadow: None,
        extra_effects: pptx5_model::ExtraShapeEffects::default(),
        style_font_color: app.text_color,
        style_font_family: app.font_family.clone(),
        body_props: Some(bp),
        lst_style: synth_lst.map(Box::new),
        paragraphs: Vec::new(),
    };

    let cascade = TextStyleCascade {
        default_text_style: tctx.default_text_style,
        master_tx_styles: tctx.master_tx_styles,
        master_placeholder: None,
        layout_placeholder: None,
        slide_shape: &synth_shape,
        slide_rels: tctx.slide_rels,
        theme_minor_font: tctx.theme_minor_font,
        theme_major_font: tctx.theme_major_font,
    };

    compile_shape_text_layout(
        tctx.slide_number,
        (Emu(cell_w.max(12_700)), Emu(cell_h.max(12_700))),
        bp,
        &cell.paragraphs,
        &cascade,
        tctx.fonts,
        arena,
        glyph_cse,
        stats,
    )
}

#[allow(clippy::too_many_arguments)]
pub fn compile_table_node(
    tbl: &RawTableNode,
    world_affine: &Affine2D,
    query: &SceneQuery,
    text_ctx: &mut Option<&mut TextQueryContext<'_>>,
    arena: &mut PathArena,
    glyph_cse: &mut HashMap<GlyphCacheKey, ArenaPathRef>,
    explain: &mut ExplainPlan,
) -> CompiledTable {
    let rows = tbl.rows;
    let cols = tbl.cols;

    let mut col_x_offsets = Vec::with_capacity(cols + 1);
    col_x_offsets.push(0i64);
    let mut acc_x = 0i64;
    for w in &tbl.col_widths {
        acc_x += w.0.max(1);
        col_x_offsets.push(acc_x);
    }
    let total_w_emu = acc_x;

    let fallback_theme;
    let fallback_cmap;
    let (theme_ref, cmap_ref): (&ThemePalette, &BTreeMap<String, String>) =
        match text_ctx.as_deref() {
            Some(tc) => {
                fallback_theme = ThemePalette::default();
                fallback_cmap = BTreeMap::new();
                (
                    tc.theme.unwrap_or(&fallback_theme),
                    tc.color_map.unwrap_or(&fallback_cmap),
                )
            }
            None => {
                fallback_theme = ThemePalette::default();
                fallback_cmap = BTreeMap::new();
                (&fallback_theme, &fallback_cmap)
            }
        };

    let style_def = match text_ctx.as_deref().and_then(|tc| tc.table_styles) {
        Some(ts_xml) => ts_xml.resolve_style(tbl.style_id.as_deref(), theme_ref, cmap_ref),
        None => {
            let sid = tbl
                .style_id
                .as_deref()
                .map(|s| s.trim().to_ascii_uppercase())
                .unwrap_or_else(|| "{5C22544A-7EE6-4342-B048-85BDC9FD1C3A}".to_string());
            synthesize_builtin_office_table_style(&sid, theme_ref, cmap_ref)
        }
    };

    let mut owner: Vec<(u16, u16)> = vec![(0, 0); rows * cols];
    let mut max_grid_span = 1usize;
    let mut max_row_span = 1usize;
    for r in 0..rows {
        for c in 0..cols {
            let idx = r * cols + c;
            let cell = &tbl.cells[idx];
            if cell.flags.is_merged_continuation() {
                continue;
            }
            let gs = (cell.grid_span as usize).clamp(1, cols - c);
            let rs = (cell.row_span as usize).clamp(1, rows - r);
            max_grid_span = max_grid_span.max(gs);
            max_row_span = max_row_span.max(rs);
            for dr in 0..rs {
                for dc in 0..gs {
                    owner[(r + dr) * cols + (c + dc)] = (r as u16, c as u16);
                }
            }
        }
    }

    let mut appearances: Vec<Option<ResolvedCellAppearance>> = vec![None; rows * cols];
    for r in 0..rows {
        for c in 0..cols {
            let idx = r * cols + c;
            let cell = &tbl.cells[idx];
            if !cell.flags.is_merged_continuation() {
                appearances[idx] = Some(evaluate_cell_region_cascade(tbl, &style_def, r, c, cell));
            }
        }
    }

    let need_text = query.projection.has(Projection::TEXT);
    let mut resolved_row_heights: Vec<i64> = tbl.row_heights.iter().map(|h| h.0.max(0)).collect();
    let mut precompiled_layouts: Vec<Option<(i64, CompiledTextLayout)>> = vec![None; rows * cols];

    let vp_local_bounds = match query.viewport {
        Some(ref vp)
            if world_affine.m01.abs() < 1e-6
                && world_affine.m10.abs() < 1e-6
                && world_affine.m00 > 1e-6
                && world_affine.m11 > 1e-6 =>
        {
            let inv_sx = 1.0 / world_affine.m00;
            let inv_sy = 1.0 / world_affine.m11;
            Some((
                (((vp.min_x as f64) - world_affine.tx) * inv_sx).floor() as i64 - 76_200,
                (((vp.max_x as f64) - world_affine.tx) * inv_sx).ceil() as i64 + 76_200,
                (((vp.min_y as f64) - world_affine.ty) * inv_sy).floor() as i64 - 76_200,
                (((vp.max_y as f64) - world_affine.ty) * inv_sy).ceil() as i64 + 76_200,
            ))
        }
        _ => None,
    };

    if need_text {
        if let Some(tctx) = text_ctx.as_deref_mut() {
            let mut acc_y_prefix = 0i64;
            for r in 0..rows {
                if let Some((_, _, _, ly_max)) = vp_local_bounds {
                    if acc_y_prefix > ly_max {
                        break;
                    }
                }
                for c in 0..cols {
                    let idx = r * cols + c;
                    let cell = &tbl.cells[idx];
                    if cell.flags.is_merged_continuation() || cell.paragraphs.is_empty() {
                        continue;
                    }
                    let gs = (cell.grid_span as usize).clamp(1, cols - c);
                    let rs = (cell.row_span as usize).clamp(1, rows - r);
                    let cell_w = col_x_offsets[c + gs] - col_x_offsets[c];
                    let raw_span_h: i64 = resolved_row_heights[r..r + rs].iter().sum();
                    let probe_h = if raw_span_h > 0 { raw_span_h } else { 914_400 };

                    if let Some(ref app) = appearances[idx] {
                        let mut l_stats = LayoutCseStats::default();
                        let tl = compile_single_cell_text(
                            cell,
                            app,
                            (cell_w, probe_h),
                            tctx,
                            arena,
                            glyph_cse,
                            &mut l_stats,
                        );
                        explain.glyph_cse_compiles += l_stats.glyph_compiles;
                        explain.glyph_cse_hits += l_stats.glyph_cache_hits;
                        explain.positioned_glyphs += l_stats.total_positioned_glyphs;

                        if rs == 1 && cell.vert == TextVerticalMode::Horz {
                            let needed_h =
                                (tl.content_height_emu.ceil() as i64) + cell.mar_t.0 + cell.mar_b.0;
                            if needed_h > resolved_row_heights[r] {
                                resolved_row_heights[r] = needed_h;
                            }
                        }
                        precompiled_layouts[idx] = Some((probe_h, tl));
                    }
                }
                if resolved_row_heights[r] <= 0 {
                    resolved_row_heights[r] = 228_600;
                }
                acc_y_prefix += resolved_row_heights[r];
            }
        }
    }
    for rh in &mut resolved_row_heights {
        if *rh <= 0 {
            *rh = 228_600;
        }
    }

    let mut row_y_offsets = Vec::with_capacity(rows + 1);
    row_y_offsets.push(0i64);
    let mut acc_y = 0i64;
    for &rh in &resolved_row_heights {
        acc_y += rh;
        row_y_offsets.push(acc_y);
    }
    let total_h_emu = acc_y;

    let is_rtl = tbl.flags.has(TableFlags::RTL);
    let (r_win_start, r_win_end, c_win_start, c_win_end) = match query.viewport {
        Some(ref vp)
            if !is_rtl
                && world_affine.m01.abs() < 1e-6
                && world_affine.m10.abs() < 1e-6
                && world_affine.m00 > 1e-6
                && world_affine.m11 > 1e-6 =>
        {
            let inv_sx = 1.0 / world_affine.m00;
            let inv_sy = 1.0 / world_affine.m11;
            let lx_min = (((vp.min_x as f64) - world_affine.tx) * inv_sx).floor() as i64 - 76_200;
            let lx_max = (((vp.max_x as f64) - world_affine.tx) * inv_sx).ceil() as i64 + 76_200;
            let ly_min = (((vp.min_y as f64) - world_affine.ty) * inv_sy).floor() as i64 - 76_200;
            let ly_max = (((vp.max_y as f64) - world_affine.ty) * inv_sy).ceil() as i64 + 76_200;

            let c_hi = col_x_offsets[..cols].partition_point(|&x| x <= lx_max);
            let r_hi = row_y_offsets[..rows].partition_point(|&y| y <= ly_max);
            let c_first_vis = col_x_offsets[1..=cols].partition_point(|&xr| xr < lx_min);
            let r_first_vis = row_y_offsets[1..=rows].partition_point(|&yb| yb < ly_min);

            let c_lo = c_first_vis.saturating_sub(max_grid_span.saturating_sub(1));
            let r_lo = r_first_vis.saturating_sub(max_row_span.saturating_sub(1));
            (
                r_lo.min(rows),
                r_hi.min(rows),
                c_lo.min(cols),
                c_hi.min(cols),
            )
        }
        _ => (0, rows, 0, cols),
    };

    let need_fill_stroke = query.projection.has(Projection::FILL_STROKE);
    let mut compiled_cells = Vec::new();

    for r in 0..rows {
        for c in 0..cols {
            let idx = r * cols + c;
            let cell = &tbl.cells[idx];
            if cell.flags.is_merged_continuation() {
                continue;
            }
            if r < r_win_start || r >= r_win_end || c < c_win_start || c >= c_win_end {
                explain.table_cells_pruned_by_viewport += 1;
                continue;
            }

            let gs = (cell.grid_span as usize).clamp(1, cols - c);
            let rs = (cell.row_span as usize).clamp(1, rows - r);
            let x_emu = col_x_offsets[c];
            let y_emu = row_y_offsets[r];
            let w_emu = col_x_offsets[c + gs] - x_emu;
            let h_emu = row_y_offsets[r + rs] - y_emu;

            if let Some(ref vp) = query.viewport {
                let cell_affine =
                    world_affine.compose(&Affine2D::translation(x_emu as f64, y_emu as f64));
                let cell_aabb = cell_affine.world_aabb(w_emu, h_emu).expand(76_200);
                if !cell_aabb.intersects(vp) {
                    explain.table_cells_pruned_by_viewport += 1;
                    continue;
                }
            }

            explain.table_cells_compiled += 1;
            let app = match appearances.get(idx).and_then(|a| a.as_ref()) {
                Some(a) => a,
                None => continue,
            };

            let mut text_layout = precompiled_layouts[idx].take().map(|(probe_h, mut tl)| {
                if probe_h != h_emu {
                    let eff_anchor = if cell.flags.has(CellFlags::EXPLICIT_ANCHOR) {
                        cell.anchor
                    } else {
                        cell.body_props.map(|b| b.anchor).unwrap_or(TextAnchor::Top)
                    };
                    let probe_overflowed =
                        (tl.content_height_emu.ceil() as i64) + cell.mar_t.0 + cell.mar_b.0
                            > probe_h;
                    if eff_anchor != TextAnchor::Top
                        || cell.vert != TextVerticalMode::Horz
                        || probe_overflowed
                    {
                        if let Some(tctx) = text_ctx.as_deref_mut() {
                            let mut extra_stats = LayoutCseStats::default();
                            tl = compile_single_cell_text(
                                cell,
                                app,
                                (w_emu, h_emu),
                                tctx,
                                arena,
                                glyph_cse,
                                &mut extra_stats,
                            );
                        }
                    }
                }
                tl
            });

            if !need_text {
                if !cell.paragraphs.is_empty() {
                    explain.text_skipped_by_projection += 1;
                }
                text_layout = None;
            }

            compiled_cells.push(CompiledTableCell {
                row: r as u16,
                col: c as u16,
                grid_span: gs as u16,
                row_span: rs as u16,
                x_emu,
                y_emu,
                w_emu,
                h_emu,
                fill: if need_fill_stroke {
                    app.fill.clone()
                } else {
                    FillStyle::None
                },
                diag_tl_to_br: if need_fill_stroke {
                    app.diag_tl_to_br
                } else {
                    None
                },
                diag_bl_to_tr: if need_fill_stroke {
                    app.diag_bl_to_tr
                } else {
                    None
                },
                text_layout,
            });
        }
    }

    let mut border_segments = Vec::new();
    if need_fill_stroke {
        for r_edge in r_win_start..=r_win_end.min(rows) {
            let y = row_y_offsets[r_edge];
            let mut active_run: Option<(i64, StrokeStyle)> = None;

            for c in c_win_start..c_win_end.min(cols) {
                let st_opt = if r_edge == 0 {
                    let (ar, ac) = owner[c];
                    appearances
                        .get((ar as usize) * cols + (ac as usize))
                        .and_then(|a| a.as_ref())
                        .and_then(|app| {
                            resolve_shared_edge_winner(CandidateBorder::default(), app.top)
                        })
                } else if r_edge == rows {
                    let (ar, ac) = owner[(rows - 1) * cols + c];
                    appearances
                        .get((ar as usize) * cols + (ac as usize))
                        .and_then(|a| a.as_ref())
                        .and_then(|app| {
                            resolve_shared_edge_winner(app.bottom, CandidateBorder::default())
                        })
                } else {
                    let own_up = owner[(r_edge - 1) * cols + c];
                    let own_dn = owner[r_edge * cols + c];
                    if own_up == own_dn {
                        None
                    } else if let (Some(Some(app_up)), Some(Some(app_dn))) = (
                        appearances.get((own_up.0 as usize) * cols + (own_up.1 as usize)),
                        appearances.get((own_dn.0 as usize) * cols + (own_dn.1 as usize)),
                    ) {
                        resolve_shared_edge_winner(app_up.bottom, app_dn.top)
                    } else {
                        None
                    }
                };

                let seg_x0 = col_x_offsets[c];
                let seg_x1 = col_x_offsets[c + 1];

                match (active_run, st_opt) {
                    (Some((run_x0, prev_st)), Some(cur_st)) if prev_st == cur_st => {
                        active_run = Some((run_x0, prev_st));
                    }
                    (Some((run_x0, prev_st)), Some(cur_st)) => {
                        border_segments.push(CompiledTableBorderSegment {
                            x0_emu: run_x0,
                            y0_emu: y,
                            x1_emu: seg_x0,
                            y1_emu: y,
                            stroke: prev_st,
                        });
                        active_run = Some((seg_x0, cur_st));
                    }
                    (Some((run_x0, prev_st)), None) => {
                        border_segments.push(CompiledTableBorderSegment {
                            x0_emu: run_x0,
                            y0_emu: y,
                            x1_emu: seg_x0,
                            y1_emu: y,
                            stroke: prev_st,
                        });
                        active_run = None;
                    }
                    (None, Some(cur_st)) => {
                        active_run = Some((seg_x0, cur_st));
                    }
                    (None, None) => {}
                }

                if c + 1 == c_win_end.min(cols) {
                    if let Some((run_x0, prev_st)) = active_run.take() {
                        border_segments.push(CompiledTableBorderSegment {
                            x0_emu: run_x0,
                            y0_emu: y,
                            x1_emu: seg_x1,
                            y1_emu: y,
                            stroke: prev_st,
                        });
                    }
                }
            }
        }

        for c_edge in c_win_start..=c_win_end.min(cols) {
            let x = col_x_offsets[c_edge];
            let mut active_run: Option<(i64, StrokeStyle)> = None;

            for r in r_win_start..r_win_end.min(rows) {
                let st_opt = if c_edge == 0 {
                    let (ar, ac) = owner[r * cols];
                    appearances
                        .get((ar as usize) * cols + (ac as usize))
                        .and_then(|a| a.as_ref())
                        .and_then(|app| {
                            resolve_shared_edge_winner(CandidateBorder::default(), app.left)
                        })
                } else if c_edge == cols {
                    let (ar, ac) = owner[r * cols + (cols - 1)];
                    appearances
                        .get((ar as usize) * cols + (ac as usize))
                        .and_then(|a| a.as_ref())
                        .and_then(|app| {
                            resolve_shared_edge_winner(app.right, CandidateBorder::default())
                        })
                } else {
                    let own_lt = owner[r * cols + (c_edge - 1)];
                    let own_rt = owner[r * cols + c_edge];
                    if own_lt == own_rt {
                        None
                    } else if let (Some(Some(app_lt)), Some(Some(app_rt))) = (
                        appearances.get((own_lt.0 as usize) * cols + (own_lt.1 as usize)),
                        appearances.get((own_rt.0 as usize) * cols + (own_rt.1 as usize)),
                    ) {
                        resolve_shared_edge_winner(app_lt.right, app_rt.left)
                    } else {
                        None
                    }
                };

                let seg_y0 = row_y_offsets[r];
                let seg_y1 = row_y_offsets[r + 1];

                match (active_run, st_opt) {
                    (Some((run_y0, prev_st)), Some(cur_st)) if prev_st == cur_st => {
                        active_run = Some((run_y0, prev_st));
                    }
                    (Some((run_y0, prev_st)), Some(cur_st)) => {
                        border_segments.push(CompiledTableBorderSegment {
                            x0_emu: x,
                            y0_emu: run_y0,
                            x1_emu: x,
                            y1_emu: seg_y0,
                            stroke: prev_st,
                        });
                        active_run = Some((seg_y0, cur_st));
                    }
                    (Some((run_y0, prev_st)), None) => {
                        border_segments.push(CompiledTableBorderSegment {
                            x0_emu: x,
                            y0_emu: run_y0,
                            x1_emu: x,
                            y1_emu: seg_y0,
                            stroke: prev_st,
                        });
                        active_run = None;
                    }
                    (None, Some(cur_st)) => {
                        active_run = Some((seg_y0, cur_st));
                    }
                    (None, None) => {}
                }

                if r + 1 == r_win_end.min(rows) {
                    if let Some((run_y0, prev_st)) = active_run.take() {
                        border_segments.push(CompiledTableBorderSegment {
                            x0_emu: x,
                            y0_emu: run_y0,
                            x1_emu: x,
                            y1_emu: seg_y1,
                            stroke: prev_st,
                        });
                    }
                }
            }
        }

        border_segments.sort_by_key(|seg| seg.stroke.width.0);
    }

    if is_rtl {
        for cell in &mut compiled_cells {
            cell.x_emu = total_w_emu - (cell.x_emu + cell.w_emu);
            std::mem::swap(&mut cell.diag_tl_to_br, &mut cell.diag_bl_to_tr);
        }
        for seg in &mut border_segments {
            seg.x0_emu = total_w_emu - seg.x0_emu;
            seg.x1_emu = total_w_emu - seg.x1_emu;
            if seg.y0_emu == seg.y1_emu && seg.x0_emu > seg.x1_emu {
                std::mem::swap(&mut seg.x0_emu, &mut seg.x1_emu);
            }
        }
    }

    let table_bg = if need_fill_stroke {
        style_def.table_bg.unwrap_or(FillStyle::None)
    } else {
        FillStyle::None
    };

    CompiledTable {
        rows,
        cols,
        total_w_emu,
        total_h_emu,
        col_x_offsets,
        row_y_offsets,
        table_bg,
        cells: compiled_cells,
        border_segments,
    }
}
