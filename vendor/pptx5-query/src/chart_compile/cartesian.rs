use super::*;

type CartesianSink<'a, 'b, 'c> = (
    &'a mut Option<&'b mut TextQueryContext<'c>>,
    &'a mut PathArena,
    &'a mut HashMap<GlyphCacheKey, ArenaPathRef>,
    &'a mut Vec<ChartPrimitive>,
    &'a mut usize,
    &'a mut usize,
    &'a mut ExplainPlan,
);

use crate::chart_layout::{resolve_data_label_collisions, LabelRect};

struct PointLabelJob {
    text: String,
    rect: LabelRect,
    font_size_100pt: u32,
    align: TextAlign,
    anchor: TextAnchor,
}

#[allow(clippy::too_many_arguments)]
fn emit_resolved_point_labels(
    jobs: Vec<PointLabelJob>,
    clip: [f64; 4],
    dk1: RgbColor,
    text_ctx: &mut Option<&mut TextQueryContext<'_>>,
    arena: &mut PathArena,
    glyph_cse: &mut HashMap<GlyphCacheKey, ArenaPathRef>,
    prims: &mut Vec<ChartPrimitive>,
    explain: &mut ExplainPlan,
) {
    if jobs.is_empty() {
        return;
    }
    let mut rects: Vec<LabelRect> = jobs.iter().map(|j| j.rect).collect();
    if rects.len() > 1 {
        let _ = resolve_data_label_collisions(
            &mut rects, clip[0], clip[1], clip[2], clip[3], 6_350.0, 18,
        );
    }
    for (job, r) in jobs.into_iter().zip(rects) {
        let emit_w = (r.w + 24_000.0).max(120_000.0) as i64;
        let emit_h = (r.h + 16_000.0).max(110_000.0) as i64;
        let (rcx, rcy) = r.center();
        emit_chart_label(
            prims,
            &job.text,
            [
                (rcx as i64) - emit_w / 2,
                (rcy as i64) - emit_h / 2,
                emit_w,
                emit_h,
            ],
            (job.font_size_100pt, false, dk1),
            (job.align, job.anchor, TextVerticalMode::Horz),
            (text_ctx, arena, glyph_cse, explain),
        );
    }
}

pub(super) fn render_cartesian_plots(
    model: &ChartSpaceModel,
    plot_rect: [f64; 4],
    chart_size: [f64; 2],
    style: (u32, Option<&str>, &[RgbColor; 6], RgbColor),
    query_ctx: (&Affine2D, &SceneQuery, bool, bool),
    sink: CartesianSink<'_, '_, '_>,
) {
    let [px0, py0, pw, ph] = plot_rect;
    let [chart_w, chart_h] = chart_size;
    let (label_font_100pt, y_axis_title, palette, dk1) = style;
    let (world_affine, query, need_fill_stroke, need_text) = query_ctx;
    let (text_ctx, arena, glyph_cse, prims, points_compiled, points_pruned, explain) = sink;
    let first_kind = model.plots[0].kind;
    let is_xy = matches!(
        first_kind,
        PlotKind::Scatter { .. } | PlotKind::Bubble { .. }
    );
    let is_bubble = matches!(first_kind, PlotKind::Bubble { .. });
    let is_horiz_bar = matches!(
        first_kind,
        PlotKind::Bar {
            horizontal: true,
            ..
        } | PlotKind::Bar3D {
            horizontal: true,
            ..
        }
    );

    let val_axes: Vec<_> = model
        .axes
        .iter()
        .filter(|a| a.flags.has(AxisFlags::IS_VALUE_AXIS) && !a.flags.has(AxisFlags::DELETED))
        .collect();
    let cat_ax_active = model
        .axes
        .iter()
        .find(|a| !a.flags.has(AxisFlags::IS_VALUE_AXIS) && !a.flags.has(AxisFlags::DELETED));
    let cat_ax_deleted = model
        .axes
        .iter()
        .any(|a| !a.flags.has(AxisFlags::IS_VALUE_AXIS) && a.flags.has(AxisFlags::DELETED));
    let cat_reverse = cat_ax_active.is_some_and(|a| a.flags.has(AxisFlags::REVERSE_ORDER));

    let (x_val_ax, y_val_ax, sec_y_val_ax) = if is_xy && val_axes.len() >= 2 {
        let xax = val_axes
            .iter()
            .copied()
            .find(|a| matches!(a.pos, AxisPos::Bottom | AxisPos::Top))
            .unwrap_or(val_axes[0]);
        let yax = val_axes
            .iter()
            .copied()
            .find(|a| a.id != xax.id)
            .unwrap_or(val_axes[1]);
        (Some(xax), Some(yax), None)
    } else {
        let prim = val_axes
            .iter()
            .copied()
            .find(|a| !matches!(a.pos, AxisPos::Right))
            .or_else(|| val_axes.first().copied());
        let sec = val_axes
            .iter()
            .copied()
            .find(|a| matches!(a.pos, AxisPos::Right) && prim.map_or(true, |p| p.id != a.id));
        (None, prim, sec)
    };

    let mut max_cats = 0usize;
    let mut primary_cats: Vec<String> = Vec::new();
    let mut x_min_data = f64::INFINITY;
    let mut x_max_data = f64::NEG_INFINITY;
    let mut max_bubble_val = 1.0f64;

    for pg in &model.plots {
        for ser in &pg.series {
            let cats = model.arena.categories_of(ser.cat_slice);
            max_cats = max_cats.max(ser.y_slice.len as usize).max(cats.len());
            if primary_cats.is_empty() && !cats.is_empty() {
                primary_cats = cats.to_vec();
            }
            if ser.max_bubble > max_bubble_val {
                max_bubble_val = ser.max_bubble;
            }
            x_min_data = x_min_data.min(ser.x_bounds.0);
            x_max_data = x_max_data.max(ser.x_bounds.1);
        }
    }

    let sec_ax_id = sec_y_val_ax.map(|sa| sa.id);
    let (mut data_min, data_max, is_pct_stacked, _) =
        compute_group_y_range(model, sec_ax_id, false);
    let (sec_min, sec_max, sec_pct_stacked, _) = compute_group_y_range(model, sec_ax_id, true);

    if !data_min.is_finite() {
        data_min = 0.0;
    }
    let data_max = if data_max.is_finite() { data_max } else { 1.0 };

    let val_scale = if is_pct_stacked {
        let mut sc = NiceScale::linear(0.0, 100.0, if ph < 1_800_000.0 { 20.0 } else { 10.0 });
        if y_val_ax.is_some_and(|a| a.flags.has(AxisFlags::REVERSE_ORDER)) {
            sc = compute_axis_scale(y_val_ax, 0.0, 100.0, true, false);
        }
        sc
    } else {
        compute_axis_scale(y_val_ax, data_min, data_max, true, false)
    };

    let sec_val_scale: Option<NiceScale> = sec_y_val_ax.map(|sa| {
        if sec_pct_stacked {
            compute_axis_scale(Some(sa), 0.0, 100.0, true, false)
        } else {
            let smin = if sec_min.is_finite() { sec_min } else { 0.0 };
            let smax = if sec_max.is_finite() { sec_max } else { 1.0 };
            compute_axis_scale(Some(sa), smin, smax, true, false)
        }
    });

    let x_scale = if is_xy {
        if !x_min_data.is_finite() {
            x_min_data = 0.0;
            x_max_data = 1.0;
        }
        let x_anchor_zero = if is_bubble {
            false
        } else {
            // Standard XY scatter auto-min rule: keep zero-anchored unless positive
            // data sits well above zero (`x_min > x_max / 6`), allowing clean auto-min
            // scaling (e.g. `[0.7..3.2]` -> `0.5..3.5`) without shrinking near-zero sets.
            !(x_min_data > 0.0 && x_max_data > x_min_data && x_min_data > x_max_data / 6.0)
        };
        compute_axis_scale(x_val_ax, x_min_data, x_max_data, x_anchor_zero, is_bubble)
    } else {
        NiceScale::linear(0.0, max_cats.max(1) as f64, 1.0)
    };
    let cat_slot = |ci: usize| -> usize {
        if cat_reverse && max_cats > 0 {
            max_cats - 1 - ci
        } else {
            ci
        }
    };
    let y_val_reverse = y_val_ax.is_some_and(|a| a.flags.has(AxisFlags::REVERSE_ORDER));

    let vp_local_x: Option<(f64, f64)> = match query.viewport {
        Some(ref vp)
            if world_affine.m01.abs() < 1e-6
                && world_affine.m10.abs() < 1e-6
                && world_affine.m00 > 1e-6 =>
        {
            let inv_sx = 1.0 / world_affine.m00;
            Some((
                ((vp.min_x as f64) - world_affine.tx) * inv_sx - 95_250.0,
                ((vp.max_x as f64) - world_affine.tx) * inv_sx + 95_250.0,
            ))
        }
        _ => None,
    };

    let axis_gray = RgbColor {
        r: 136,
        g: 136,
        b: 136,
    };
    let grid_st = y_val_ax.and_then(|a| a.grid_stroke).unwrap_or(StrokeStyle {
        color: axis_gray,
        alpha: 255,
        width: Emu(9_525),
        dash: DashPreset::Solid,
        head_end: ArrowEndKind::None,
        tail_end: ArrowEndKind::None,
    });
    let axis_st = StrokeStyle {
        color: axis_gray,
        alpha: 255,
        width: Emu(9_525),
        dash: DashPreset::Solid,
        head_end: ArrowEndKind::None,
        tail_end: ArrowEndKind::None,
    };

    let is_pct_fmt =
        is_pct_stacked || y_val_ax.is_some_and(|a| a.flags.has(AxisFlags::PERCENT_FORMAT));
    let y_num_fmt = y_val_ax.and_then(|a| a.num_fmt.as_deref());
    let fmt_primary_y = |tv: f64| -> String {
        if is_pct_stacked {
            format_tick_number(tv, true)
        } else {
            format_tick_with_numfmt(tv, y_num_fmt, is_pct_fmt)
        }
    };
    let is_area_3d_only = model.plots.len() == 1 && matches!(first_kind, PlotKind::Area3D { .. });
    let has_3d_box_frame = model.plots.iter().any(|p| {
        matches!(
            p.kind,
            PlotKind::Bar3D {
                horizontal: false,
                ..
            } | PlotKind::Line3D { .. }
        )
    });
    let frame_3d_proj = crate::chart_3d::ChartIsometricProjector::from_view3d(
        model.view3d.unwrap_or_default(),
        pw,
        ph,
    );

    if is_area_3d_only {
        if let PlotKind::Area3D { grouping } = first_kind {
            let area3d_scale = if is_pct_stacked {
                val_scale
            } else {
                // Area3D axes tighten to exact data ceiling without extra 5% headroom.
                let base_sc = compute_nice_scale(
                    data_min,
                    data_max,
                    true,
                    y_val_ax.and_then(|a| a.min),
                    y_val_ax.and_then(|a| a.max),
                    y_val_ax.and_then(|a| a.major_unit),
                    false,
                );
                let step = base_sc
                    .ticks()
                    .windows(2)
                    .next()
                    .map(|w| (w[1] - w[0]).abs())
                    .unwrap_or(1.0)
                    .max(1e-9);
                let tight_max = y_val_ax
                    .and_then(|a| a.max)
                    .unwrap_or_else(|| (data_max.max(0.0) / step).ceil() * step)
                    .max(data_min.min(0.0) + step);
                NiceScale::linear(data_min.min(0.0), tight_max, step)
            };
            crate::chart_3d::render_area_3d(
                model,
                &model.plots[0],
                grouping,
                area3d_scale,
                is_pct_fmt,
                [px0, py0, pw, ph],
                chart_h,
                label_font_100pt,
                palette,
                dk1,
                need_fill_stroke,
                need_text,
                text_ctx,
                arena,
                glyph_cse,
                prims,
                points_compiled,
                explain,
            );
            return;
        }
    }

    if need_fill_stroke && has_3d_box_frame {
        crate::chart_3d::emit_3d_plot_frame(
            prims,
            arena,
            &frame_3d_proj,
            px0,
            py0,
            pw,
            ph,
            axis_st,
        );
    }

    if is_horiz_bar {
        let ticks = val_scale.ticks();
        for &tv in &ticks {
            let tx = px0 + pw * val_scale.norm(tv);
            if need_fill_stroke {
                emit_line_segment_primitive(
                    prims,
                    arena,
                    tx,
                    py0,
                    tx,
                    py0 + ph + 38_100.0,
                    grid_st,
                );
            }
            if need_text {
                let s = fmt_primary_y(tv);
                let lh = ((label_font_100pt as i64) * 180).max(150_000);
                emit_chart_label(
                    prims,
                    &s,
                    [
                        (tx as i64) - 220_000,
                        (py0 + ph + 42_000.0) as i64,
                        440_000,
                        lh,
                    ],
                    (label_font_100pt, false, dk1),
                    (TextAlign::Center, TextAnchor::Top, TextVerticalMode::Horz),
                    (text_ctx, arena, glyph_cse, explain),
                );
            }
        }
        if need_fill_stroke {
            emit_line_segment_primitive(prims, arena, px0, py0 + ph, px0 + pw, py0 + ph, axis_st);
            emit_line_segment_primitive(prims, arena, px0, py0, px0, py0 + ph, axis_st);
        }
        if max_cats > 0 {
            let slot_h = ph / (max_cats as f64);
            for ci in 0..max_cats {
                let slot_top = py0 + ph - ((ci + 1) as f64) * slot_h;
                if need_fill_stroke {
                    emit_line_segment_primitive(
                        prims,
                        arena,
                        px0 - 38_100.0,
                        slot_top,
                        px0,
                        slot_top,
                        axis_st,
                    );
                }
                if need_text {
                    let lbl = primary_cats
                        .get(cat_slot(ci))
                        .filter(|s| !s.is_empty())
                        .map(|s| display_category_label(s).into_owned())
                        .unwrap_or_else(|| format!("{}", cat_slot(ci) + 1));
                    let lw = (px0 - 55_000.0).max(80_000.0) as i64;
                    emit_chart_label(
                        prims,
                        &lbl,
                        [0, slot_top as i64, lw, slot_h as i64],
                        (label_font_100pt, false, dk1),
                        (TextAlign::Right, TextAnchor::Middle, TextVerticalMode::Horz),
                        (text_ctx, arena, glyph_cse, explain),
                    );
                }
            }
        }
    } else {
        let ticks = val_scale.ticks();
        let min_tick_gap = ((label_font_100pt as f64) * 110.0).max(110_000.0);
        let y_tick_stride = if ticks.len() > 2 && (ph / ((ticks.len() - 1) as f64)) < min_tick_gap {
            2usize
        } else {
            1usize
        };
        let no_val_tick = model
            .flags
            .has(pptx5_model::ChartFlags::VAL_AXIS_NO_MAJOR_TICK);
        let no_cat_tick = model
            .flags
            .has(pptx5_model::ChartFlags::CAT_AXIS_NO_MAJOR_TICK);
        let grid_left_overhang = if no_val_tick { 0.0 } else { 32_000.0 };
        let y_opt_up = ((label_font_100pt as i64) * 18).max(12_000);
        for (t_idx, &tv) in ticks.iter().enumerate() {
            let ty = py0 + ph * (1.0 - val_scale.norm(tv));
            if need_fill_stroke {
                emit_line_segment_primitive(
                    prims,
                    arena,
                    px0 - grid_left_overhang,
                    ty,
                    px0 + pw,
                    ty,
                    grid_st,
                );
            }
            if need_text && (t_idx % y_tick_stride == 0) {
                let s = fmt_primary_y(tv);
                let title_pad = if y_axis_title.is_some() {
                    135_000.0
                } else {
                    0.0
                };
                let em_emu = (label_font_100pt as f64) * 127.0;
                let tick_gap = if no_val_tick {
                    (0.26 * em_emu).max(32_000.0)
                } else {
                    (0.39 * em_emu).max(46_000.0)
                };
                let lw = (px0 - title_pad - tick_gap).max(70_000.0) as i64;
                emit_chart_label(
                    prims,
                    &s,
                    [
                        title_pad as i64,
                        (ty as i64) - ((label_font_100pt as i64) * 90).max(75_000) - y_opt_up,
                        lw,
                        ((label_font_100pt as i64) * 180).max(150_000),
                    ],
                    (label_font_100pt, false, dk1),
                    (TextAlign::Right, TextAnchor::Middle, TextVerticalMode::Horz),
                    (text_ctx, arena, glyph_cse, explain),
                );
            }
        }

        if need_text {
            if let Some(yt) = y_axis_title {
                let max_tick_w = ticks
                    .iter()
                    .map(|&tv| estimate_chart_text_width_emu(&fmt_primary_y(tv), label_font_100pt))
                    .fold(0.0f64, f64::max);
                let title_x =
                    (px0 - max_tick_w - 235_000.0).clamp(9_525.0, (px0 - 150_000.0).max(9_525.0));
                emit_chart_label(
                    prims,
                    yt,
                    [title_x as i64, py0 as i64, 135_000, ph as i64],
                    (900, true, dk1),
                    (
                        TextAlign::Center,
                        TextAnchor::Middle,
                        TextVerticalMode::Vert270,
                    ),
                    (text_ctx, arena, glyph_cse, explain),
                );
            }
        }

        if need_fill_stroke && is_xy {
            if let Some(x_vgrid_st) = x_val_ax.and_then(|a| a.grid_stroke) {
                if x_vgrid_st.alpha > 0 {
                    for &xv in &x_scale.ticks() {
                        let tx = px0 + pw * x_scale.norm(xv);
                        emit_line_segment_primitive(
                            prims,
                            arena,
                            tx,
                            py0,
                            tx,
                            py0 + ph,
                            x_vgrid_st,
                        );
                    }
                }
            }
        }

        if need_fill_stroke {
            let y_ax_stroke = y_val_ax.and_then(|a| a.line_stroke);
            let x_ax_stroke = cat_ax_active.or(x_val_ax).and_then(|a| a.line_stroke);
            let x_axis_y = if data_min < 0.0 && data_max > 0.0 {
                py0 + ph * (1.0 - val_scale.norm(0.0))
            } else if y_val_reverse {
                py0
            } else {
                py0 + ph
            };
            if y_ax_stroke.map_or(true, |st| st.alpha > 0) {
                emit_line_segment_primitive(
                    prims,
                    arena,
                    px0,
                    py0,
                    px0,
                    py0 + ph,
                    y_ax_stroke.unwrap_or(axis_st),
                );
            }
            if x_ax_stroke.map_or(true, |st| st.alpha > 0) {
                emit_line_segment_primitive(
                    prims,
                    arena,
                    px0,
                    x_axis_y,
                    px0 + pw,
                    x_axis_y,
                    x_ax_stroke.unwrap_or(axis_st),
                );
            }
            if let Some(sa) = sec_y_val_ax {
                let sec_ax_stroke = sa.line_stroke;
                if sec_ax_stroke.map_or(true, |st| st.alpha > 0) {
                    emit_line_segment_primitive(
                        prims,
                        arena,
                        px0 + pw,
                        py0,
                        px0 + pw,
                        py0 + ph,
                        sec_ax_stroke.unwrap_or(axis_st),
                    );
                }
            }
        }
        if let (Some(sa), Some(s_scale)) = (sec_y_val_ax, sec_val_scale) {
            if !sa.flags.has(AxisFlags::DELETED) {
                let sticks = s_scale.ticks();
                let sec_pct = sec_pct_stacked || sa.flags.has(AxisFlags::PERCENT_FORMAT);
                let sec_ax_stroke = sa.line_stroke;
                let s_stride =
                    if sticks.len() > 2 && (ph / ((sticks.len() - 1) as f64)) < min_tick_gap {
                        2usize
                    } else {
                        1usize
                    };
                let mut max_sec_tick_w = 0.0f64;
                for (si_t, &stv) in sticks.iter().enumerate() {
                    let sty = py0 + ph * (1.0 - s_scale.norm(stv));
                    let ss = format_tick_with_numfmt(stv, sa.num_fmt.as_deref(), sec_pct);
                    let tw = estimate_chart_text_width_emu(&ss, label_font_100pt);
                    if tw > max_sec_tick_w {
                        max_sec_tick_w = tw;
                    }
                    if need_fill_stroke && sec_ax_stroke.map_or(true, |st| st.alpha > 0) {
                        emit_line_segment_primitive(
                            prims,
                            arena,
                            px0 + pw,
                            sty,
                            px0 + pw + 32_000.0,
                            sty,
                            sec_ax_stroke.unwrap_or(axis_st),
                        );
                    }
                    if need_text && (si_t % s_stride == 0) {
                        let lbl_w = (tw + 70_000.0).max(240_000.0) as i64;
                        emit_chart_label(
                            prims,
                            &ss,
                            [
                                (px0 + pw + 42_000.0) as i64,
                                (sty as i64) - ((label_font_100pt as i64) * 90).max(75_000),
                                lbl_w,
                                ((label_font_100pt as i64) * 180).max(150_000),
                            ],
                            (label_font_100pt, false, dk1),
                            (TextAlign::Left, TextAnchor::Middle, TextVerticalMode::Horz),
                            (text_ctx, arena, glyph_cse, explain),
                        );
                    }
                }
                if need_text {
                    if let Some(ref stitle) = sa.title {
                        let title_x = (px0 + pw + max_sec_tick_w + 135_000.0)
                            .min((chart_w - 145_000.0).max(px0 + pw + 42_000.0));
                        emit_chart_label(
                            prims,
                            stitle,
                            [title_x as i64, py0 as i64, 135_000, ph as i64],
                            (900, true, dk1),
                            (
                                TextAlign::Center,
                                TextAnchor::Middle,
                                TextVerticalMode::Vert90,
                            ),
                            (text_ctx, arena, glyph_cse, explain),
                        );
                    }
                }
            }
        }

        if is_xy {
            let x_ticks = x_scale.ticks();
            for &xv in &x_ticks {
                let tx = px0 + pw * x_scale.norm(xv);
                if need_fill_stroke && !no_val_tick {
                    emit_line_segment_primitive(
                        prims,
                        arena,
                        tx,
                        py0 + ph,
                        tx,
                        py0 + ph + 35_000.0,
                        axis_st,
                    );
                }
                if need_text {
                    let s = format_tick_number(xv, false);
                    emit_chart_label(
                        prims,
                        &s,
                        [
                            (tx as i64) - 180_000,
                            (py0 + ph + 40_000.0) as i64,
                            360_000,
                            ((label_font_100pt as i64) * 180).max(150_000),
                        ],
                        (label_font_100pt, false, dk1),
                        (TextAlign::Center, TextAnchor::Top, TextVerticalMode::Horz),
                        (text_ctx, arena, glyph_cse, explain),
                    );
                }
            }
        } else if max_cats > 0 && !cat_ax_deleted {
            let cat_has_vgrid =
                cat_ax_active.is_some_and(|a| a.flags.has(AxisFlags::MAJOR_GRIDLINES));
            let cat_vgrid_st = cat_ax_active.and_then(|a| a.grid_stroke).unwrap_or(grid_st);
            let is_area_std = matches!(first_kind, PlotKind::Area { .. } | PlotKind::Area3D { .. })
                && !y_val_ax.is_some_and(|ax| ax.flags.has(AxisFlags::CROSS_BETWEEN_BETWEEN));
            let slot_w = pw / (max_cats as f64);
            let area_step_w = if max_cats > 1 {
                pw / ((max_cats - 1) as f64)
            } else {
                pw
            };
            let cat_depth = category_depth(&primary_cats);
            let row_h = ((label_font_100pt as i64) * 180).max(155_000);
            let label_stride = ((max_cats / 14) + 1).max(1);
            for ci in 0..max_cats {
                let tick_x = if is_area_std && max_cats > 1 {
                    px0 + (ci as f64) * area_step_w
                } else {
                    px0 + ((ci + 1) as f64) * slot_w
                };
                if need_fill_stroke
                    && cat_has_vgrid
                    && ci > 0
                    && (!is_area_std || ci + 1 < max_cats)
                {
                    emit_line_segment_primitive(
                        prims,
                        arena,
                        tick_x,
                        py0,
                        tick_x,
                        py0 + ph,
                        cat_vgrid_st,
                    );
                }
                if need_fill_stroke && !no_cat_tick {
                    emit_line_segment_primitive(
                        prims,
                        arena,
                        tick_x,
                        py0 + ph,
                        tick_x,
                        py0 + ph + 35_000.0,
                        axis_st,
                    );
                }
                if need_text && ci % label_stride == 0 {
                    let src_idx = cat_slot(ci);
                    let lbl = if primary_cats.is_empty() {
                        format!("{}", src_idx + 1)
                    } else {
                        primary_cats
                            .get(src_idx)
                            .map(|raw| {
                                if cat_depth > 1 {
                                    raw.rsplit(MULTI_LVL_CAT_SEP)
                                        .next()
                                        .unwrap_or("")
                                        .to_string()
                                } else {
                                    raw.clone()
                                }
                            })
                            .unwrap_or_default()
                    };
                    if !lbl.is_empty() {
                        let cx = if is_area_std && max_cats > 1 {
                            px0 + (ci as f64) * area_step_w
                        } else {
                            px0 + (ci as f64 + 0.5) * slot_w
                        };
                        let lw = (slot_w * (label_stride as f64)).max(240_000.0) as i64;
                        emit_chart_label(
                            prims,
                            &lbl,
                            [
                                (cx as i64) - lw / 2,
                                (py0 + ph + 40_000.0) as i64,
                                lw,
                                row_h,
                            ],
                            (label_font_100pt, false, dk1),
                            (TextAlign::Center, TextAnchor::Top, TextVerticalMode::Horz),
                            (text_ctx, arena, glyph_cse, explain),
                        );
                    }
                }
            }
            if cat_depth > 1 {
                // Build padded outer-to-inner segments for every visual slot.
                let mut per_slot: Vec<Vec<&str>> = Vec::with_capacity(max_cats);
                for ci in 0..max_cats {
                    let raw = primary_cats
                        .get(cat_slot(ci))
                        .map(|s| s.as_str())
                        .unwrap_or("");
                    let parts: Vec<&str> = raw.split(MULTI_LVL_CAT_SEP).collect();
                    let mut padded = vec![""; cat_depth];
                    let offset = cat_depth.saturating_sub(parts.len());
                    for (pi, seg) in parts.iter().take(cat_depth).enumerate() {
                        padded[offset + pi] = seg;
                    }
                    per_slot.push(padded);
                }
                for lvl in 1..cat_depth {
                    let col_idx = cat_depth - 1 - lvl;
                    let level_y = py0 + ph + 40_000.0 + (lvl as f64) * (row_h as f64);
                    let tick_top = py0 + ph;
                    let tick_bot = level_y + (row_h as f64);
                    let mut run_start = 0usize;
                    while run_start < max_cats {
                        let key_slice = &per_slot[run_start][..=col_idx];
                        let mut run_end = run_start + 1;
                        while run_end < max_cats && &per_slot[run_end][..=col_idx] == key_slice {
                            run_end += 1;
                        }
                        if need_fill_stroke {
                            let gx0 = px0 + (run_start as f64) * slot_w;
                            emit_line_segment_primitive(
                                prims, arena, gx0, tick_top, gx0, tick_bot, axis_st,
                            );
                            if run_end == max_cats {
                                let gx1 = px0 + (run_end as f64) * slot_w;
                                emit_line_segment_primitive(
                                    prims, arena, gx1, tick_top, gx1, tick_bot, axis_st,
                                );
                            }
                        }
                        let grp_lbl = key_slice[col_idx];
                        if need_text && !grp_lbl.is_empty() {
                            let gx0 = px0 + (run_start as f64) * slot_w;
                            let gw = ((run_end - run_start) as f64) * slot_w;
                            emit_chart_label(
                                prims,
                                grp_lbl,
                                [gx0 as i64, level_y as i64, gw.max(120_000.0) as i64, row_h],
                                (label_font_100pt, false, dk1),
                                (
                                    TextAlign::Center,
                                    TextAnchor::Middle,
                                    TextVerticalMode::Horz,
                                ),
                                (text_ctx, arena, glyph_cse, explain),
                            );
                        }
                        run_start = run_end;
                    }
                }
            }
        }
    }

    let val_scale_primary = val_scale;
    let mut global_ser_offset = 0usize;
    for pg in &model.plots {
        let val_scale = match (sec_y_val_ax, sec_val_scale) {
            (Some(sa), Some(sc)) if pg.axis_ids.contains(&sa.id) => sc,
            _ => val_scale_primary,
        };
        let s_count = pg.series.len().max(1);
        match pg.kind {
            PlotKind::Bar {
                horizontal,
                grouping,
                gap_width_pct,
                ..
            }
            | PlotKind::Bar3D {
                horizontal,
                grouping,
                gap_width_pct,
                ..
            } => {
                let overlap_ratio = match pg.kind {
                    PlotKind::Bar { overlap_pct, .. } => {
                        (overlap_pct.clamp(-100, 100) as f64) / 100.0
                    }
                    _ => 0.0,
                };
                let bar_3d_shape = match pg.kind {
                    PlotKind::Bar3D { shape, .. } => Some(shape),
                    _ => None,
                };
                let bar_3d_proj = crate::chart_3d::ChartIsometricProjector::from_view3d(
                    model.view3d.unwrap_or_default(),
                    pw,
                    ph,
                );
                if max_cats == 0 {
                    global_ser_offset += pg.series.len();
                    continue;
                }
                let slot_span = if horizontal {
                    ph / (max_cats as f64)
                } else {
                    pw / (max_cats as f64)
                };
                let (cat_lo, cat_hi) = if !horizontal && !cat_reverse && max_cats >= 16 {
                    if let Some((vx_min, vx_max)) = vp_local_x {
                        let lo =
                            (((vx_min - px0) / slot_span).floor().max(0.0) as usize).min(max_cats);
                        let hi =
                            (((vx_max - px0) / slot_span).ceil().max(0.0) as usize).min(max_cats);
                        *points_pruned +=
                            (max_cats.saturating_sub(hi.saturating_sub(lo))) * pg.series.len();
                        (lo, hi)
                    } else {
                        (0, max_cats)
                    }
                } else {
                    (0, max_cats)
                };

                let gap_ratio = (gap_width_pct as f64) / 100.0;

                struct BarLabelJob {
                    text: String,
                    swatch_color: Option<RgbColor>,
                    rect: [i64; 4],
                    collision_box: LabelRect,
                    font_size_100pt: u32,
                    align: TextAlign,
                    anchor: TextAnchor,
                }
                let mut bar_labels: Vec<BarLabelJob> = Vec::new();
                let is_stacked_bar =
                    matches!(grouping, BarGrouping::Stacked | BarGrouping::PercentStacked);

                for ci in cat_lo..cat_hi {
                    let vis_ci = cat_slot(ci);
                    let cat_sum: f64 = if grouping == BarGrouping::PercentStacked {
                        pg.series
                            .iter()
                            .map(|s| {
                                model
                                    .arena
                                    .values_of(s.y_slice)
                                    .get(ci)
                                    .copied()
                                    .unwrap_or(0.0)
                                    .abs()
                            })
                            .sum::<f64>()
                            .max(1e-9)
                    } else {
                        1.0
                    };
                    let mut stack_pos = 0.0f64;
                    let mut stack_neg = 0.0f64;

                    for (si, ser) in pg.series.iter().enumerate() {
                        let yv = model.arena.values_of(ser.y_slice);
                        let raw_v = yv.get(ci).copied().unwrap_or(0.0);
                        *points_compiled += 1;

                        let clr = if pg.vary_colors && pg.series.len() == 1 {
                            palette[ci % 6]
                        } else {
                            series_primary_color(ser, palette, global_ser_offset + si)
                        };
                        let explicit_fill = ser
                            .point_fills
                            .iter()
                            .find(|&&(idx, _)| idx as usize == ci)
                            .map(|(_, f)| f.clone())
                            .or_else(|| ser.fill.clone());

                        let (v_lo, v_hi) = match grouping {
                            BarGrouping::Clustered | BarGrouping::Standard => {
                                (0.0f64.min(raw_v), 0.0f64.max(raw_v))
                            }
                            BarGrouping::Stacked => {
                                if raw_v >= 0.0 {
                                    let a = stack_pos;
                                    stack_pos += raw_v;
                                    (a, stack_pos)
                                } else {
                                    let a = stack_neg;
                                    stack_neg += raw_v;
                                    (stack_neg, a)
                                }
                            }
                            BarGrouping::PercentStacked => {
                                let pct = (raw_v.abs() / cat_sum) * 100.0;
                                let a = stack_pos;
                                stack_pos += pct;
                                (a, stack_pos)
                            }
                        };

                        let has_bar_dlbl = need_text
                            && (ser.flags.has(SeriesFlags::SHOW_VAL)
                                || ser.flags.has(SeriesFlags::SHOW_CAT_NAME)
                                || ser.flags.has(SeriesFlags::SHOW_SER_NAME)
                                || ser.flags.has(SeriesFlags::SHOW_PERCENT));
                        let pct_opt = (grouping == BarGrouping::PercentStacked)
                            .then(|| (raw_v.abs() / cat_sum) * 100.0);
                        let cat_lbl_ref = primary_cats
                            .get(ci)
                            .filter(|s| !s.is_empty())
                            .map(|s| s.as_str());
                        let format_bar_dlbl = |multi_line: bool| -> String {
                            let fallback_cat;
                            let cref = match cat_lbl_ref {
                                Some(s) => Some(s),
                                None => {
                                    fallback_cat = format!("{}", ci + 1);
                                    Some(fallback_cat.as_str())
                                }
                            };
                            format_point_dlbl(ser, cref, raw_v, pct_opt, multi_line, "; ")
                        };

                        if horizontal {
                            let slot_bottom = py0 + ph - (vis_ci as f64) * slot_span;
                            let (bar_y, bar_h) = if is_stacked_bar {
                                let bh = slot_span / (1.0 + gap_ratio);
                                let pad = (slot_span - bh) * 0.5;
                                (slot_bottom - pad - bh, bh)
                            } else {
                                let eff_units = (s_count as f64)
                                    - ((s_count.saturating_sub(1)) as f64) * overlap_ratio;
                                let bw_unit = slot_span / (eff_units.max(0.5) + gap_ratio);
                                let step = bw_unit * (1.0 - overlap_ratio);
                                let grp_h = bw_unit + ((s_count.saturating_sub(1)) as f64) * step;
                                let pad = (slot_span - grp_h) * 0.5;
                                (slot_bottom - pad - bw_unit - (si as f64) * step, bw_unit)
                            };
                            let x_a = px0 + pw * val_scale.norm(v_lo);
                            let x_b = px0 + pw * val_scale.norm(v_hi);
                            let bx_min = x_a.min(x_b);
                            let bx_max = x_a.max(x_b);
                            let bw_abs = (bx_max - bx_min).max(9_525.0);
                            let fill = explicit_fill.unwrap_or_else(|| {
                                super::chart_style_vertical_fill(
                                    clr,
                                    model.style_id,
                                    bar_y,
                                    bar_y + bar_h,
                                    chart_h,
                                )
                            });
                            if need_fill_stroke {
                                if let Some(bshape) = bar_3d_shape {
                                    crate::chart_3d::emit_3d_bar_solid(
                                        prims,
                                        arena,
                                        &bar_3d_proj,
                                        bshape,
                                        bx_min,
                                        bar_y,
                                        bw_abs,
                                        bar_h,
                                        true,
                                        clr,
                                    );
                                } else {
                                    emit_rect_primitive(
                                        prims,
                                        arena,
                                        [bx_min, bar_y, bw_abs, bar_h],
                                        fill,
                                        ser.stroke,
                                    );
                                }
                            }
                            if has_bar_dlbl {
                                let txt = format_bar_dlbl(true);
                                let dlbl_font = label_font_100pt.clamp(850, 1800);
                                let est_w =
                                    estimate_chart_text_width_emu(&txt, dlbl_font) + 12_000.0;
                                let est_h = ((dlbl_font as f64) * 115.0).max(115_000.0);
                                let swatch_clr = if ser.flags.has(SeriesFlags::SHOW_LEGEND_KEY) {
                                    Some(clr)
                                } else {
                                    None
                                };
                                let cy_bar = bar_y + bar_h * 0.5;
                                let use_ctr = (is_stacked_bar
                                    && !ser.flags.has(SeriesFlags::DLBL_OUTSIDE_END)
                                    && !ser.flags.has(SeriesFlags::DLBL_IN_END)
                                    && !ser.flags.has(SeriesFlags::DLBL_IN_BASE))
                                    || ser.flags.has(SeriesFlags::DLBL_CTR);
                                let (rect, align, col_cx) = if use_ctr {
                                    (
                                        [
                                            bx_min as i64,
                                            bar_y as i64,
                                            bw_abs.max(120_000.0) as i64,
                                            bar_h.max(120_000.0) as i64,
                                        ],
                                        TextAlign::Center,
                                        bx_min + bw_abs * 0.5,
                                    )
                                } else if ser.flags.has(SeriesFlags::DLBL_IN_END) {
                                    let pad = 28_000.0;
                                    if raw_v >= 0.0 {
                                        (
                                            [
                                                bx_min as i64,
                                                bar_y as i64,
                                                (bw_abs - pad).max(120_000.0) as i64,
                                                bar_h.max(120_000.0) as i64,
                                            ],
                                            TextAlign::Right,
                                            (bx_max - pad - est_w * 0.5).max(bx_min),
                                        )
                                    } else {
                                        (
                                            [
                                                (bx_min + pad) as i64,
                                                bar_y as i64,
                                                (bw_abs - pad).max(120_000.0) as i64,
                                                bar_h.max(120_000.0) as i64,
                                            ],
                                            TextAlign::Left,
                                            bx_min + pad + est_w * 0.5,
                                        )
                                    }
                                } else if ser.flags.has(SeriesFlags::DLBL_IN_BASE) {
                                    let pad = 28_000.0;
                                    if raw_v >= 0.0 {
                                        (
                                            [
                                                (bx_min + pad) as i64,
                                                bar_y as i64,
                                                (bw_abs - pad).max(120_000.0) as i64,
                                                bar_h.max(120_000.0) as i64,
                                            ],
                                            TextAlign::Left,
                                            bx_min + pad + est_w * 0.5,
                                        )
                                    } else {
                                        (
                                            [
                                                bx_min as i64,
                                                bar_y as i64,
                                                (bw_abs - pad).max(120_000.0) as i64,
                                                bar_h.max(120_000.0) as i64,
                                            ],
                                            TextAlign::Right,
                                            (bx_max - pad - est_w * 0.5).max(bx_min),
                                        )
                                    }
                                } else {
                                    let box_h =
                                        (bar_h.max((dlbl_font as f64) * 320.0)).max(240_000.0);
                                    (
                                        [
                                            (bx_max + 32_000.0) as i64,
                                            (cy_bar - box_h * 0.5) as i64,
                                            1_500_000,
                                            box_h as i64,
                                        ],
                                        TextAlign::Left,
                                        bx_max + 32_000.0 + est_w * 0.5,
                                    )
                                };
                                bar_labels.push(BarLabelJob {
                                    text: txt,
                                    swatch_color: swatch_clr,
                                    rect,
                                    collision_box: LabelRect {
                                        x: col_cx - est_w * 0.5,
                                        y: cy_bar - est_h * 0.5,
                                        w: est_w,
                                        h: est_h,
                                        anchor_x: col_cx,
                                        anchor_y: cy_bar,
                                        needs_leader_line: false,
                                    },
                                    font_size_100pt: dlbl_font,
                                    align,
                                    anchor: TextAnchor::Middle,
                                });
                            }
                        } else {
                            let slot_left = px0 + (vis_ci as f64) * slot_span;
                            let (bar_x, bar_w) = if is_stacked_bar {
                                let bw = slot_span / (1.0 + gap_ratio);
                                (slot_left + (slot_span - bw) * 0.5, bw)
                            } else {
                                let eff_units = (s_count as f64)
                                    - ((s_count.saturating_sub(1)) as f64) * overlap_ratio;
                                let bw_unit = slot_span / (eff_units.max(0.5) + gap_ratio);
                                let step = bw_unit * (1.0 - overlap_ratio);
                                let grp_w = bw_unit + ((s_count.saturating_sub(1)) as f64) * step;
                                let pad = (slot_span - grp_w) * 0.5;
                                (slot_left + pad + (si as f64) * step, bw_unit)
                            };
                            let y_top = py0 + ph * (1.0 - val_scale.norm(v_hi));
                            let y_bot = py0 + ph * (1.0 - val_scale.norm(v_lo));
                            let b_y0 = y_top.min(y_bot);
                            let b_y1 = y_top.max(y_bot);
                            let b_h = (b_y1 - b_y0).abs().max(4_762.0);
                            let fill = explicit_fill.unwrap_or_else(|| {
                                super::chart_style_vertical_fill(
                                    clr,
                                    model.style_id,
                                    b_y0,
                                    b_y1,
                                    chart_h,
                                )
                            });
                            if need_fill_stroke {
                                if let Some(bshape) = bar_3d_shape {
                                    crate::chart_3d::emit_3d_bar_solid(
                                        prims,
                                        arena,
                                        &bar_3d_proj,
                                        bshape,
                                        bar_x,
                                        b_y0,
                                        bar_w,
                                        b_h.max(9_525.0),
                                        false,
                                        clr,
                                    );
                                } else {
                                    emit_rect_primitive(
                                        prims,
                                        arena,
                                        [bar_x, b_y0, bar_w, b_h],
                                        fill,
                                        ser.stroke,
                                    );
                                }
                                if let Some(ref eb) = ser.err_bars {
                                    let delta = eval_error_delta(eb.amount, raw_v, yv);
                                    emit_vertical_error_bar(
                                        prims,
                                        arena,
                                        (bar_x + bar_w * 0.5, v_hi, delta),
                                        (eb.dir, eb.end_cap),
                                        eb.stroke,
                                        (val_scale, py0, ph),
                                    );
                                }
                            }
                            if has_bar_dlbl {
                                let txt = format_bar_dlbl(false);
                                let dlbl_font = if is_stacked_bar {
                                    label_font_100pt.clamp(850, 1200)
                                } else {
                                    900
                                };
                                let est_w =
                                    estimate_chart_text_width_emu(&txt, dlbl_font) + 12_000.0;
                                let est_h = ((dlbl_font as f64) * 115.0).max(115_000.0);
                                let use_ctr = (is_stacked_bar
                                    && !ser.flags.has(SeriesFlags::DLBL_OUTSIDE_END)
                                    && !ser.flags.has(SeriesFlags::DLBL_IN_END)
                                    && !ser.flags.has(SeriesFlags::DLBL_IN_BASE))
                                    || ser.flags.has(SeriesFlags::DLBL_CTR);
                                let swatch_clr = if ser.flags.has(SeriesFlags::SHOW_LEGEND_KEY) {
                                    Some(clr)
                                } else {
                                    None
                                };
                                let bar_cx = bar_x + bar_w * 0.5;
                                let (rect, anchor, col_cy) = if use_ctr {
                                    let seg_h = b_h.max(120_000.0);
                                    (
                                        [
                                            bar_cx as i64 - 200_000,
                                            (0.5 * (b_y0 + b_y1) - seg_h * 0.5) as i64,
                                            400_000,
                                            seg_h as i64,
                                        ],
                                        TextAnchor::Middle,
                                        0.5 * (b_y0 + b_y1),
                                    )
                                } else if ser.flags.has(SeriesFlags::DLBL_IN_END) {
                                    let pad = 16_000.0;
                                    if raw_v >= 0.0 {
                                        (
                                            [
                                                bar_cx as i64 - 180_000,
                                                (b_y0 + pad) as i64,
                                                360_000,
                                                (b_h - pad).max(120_000.0) as i64,
                                            ],
                                            TextAnchor::Top,
                                            b_y0 + pad + est_h * 0.5,
                                        )
                                    } else {
                                        (
                                            [
                                                bar_cx as i64 - 180_000,
                                                b_y0 as i64,
                                                360_000,
                                                (b_h - pad).max(120_000.0) as i64,
                                            ],
                                            TextAnchor::Bottom,
                                            (b_y1 - pad - est_h * 0.5).max(b_y0),
                                        )
                                    }
                                } else if ser.flags.has(SeriesFlags::DLBL_IN_BASE) {
                                    let pad = 16_000.0;
                                    if raw_v >= 0.0 {
                                        (
                                            [
                                                bar_cx as i64 - 180_000,
                                                b_y0 as i64,
                                                360_000,
                                                (b_h - pad).max(120_000.0) as i64,
                                            ],
                                            TextAnchor::Bottom,
                                            (b_y1 - pad - est_h * 0.5).max(b_y0),
                                        )
                                    } else {
                                        (
                                            [
                                                bar_cx as i64 - 180_000,
                                                (b_y0 + pad) as i64,
                                                360_000,
                                                (b_h - pad).max(120_000.0) as i64,
                                            ],
                                            TextAnchor::Top,
                                            b_y0 + pad + est_h * 0.5,
                                        )
                                    }
                                } else if raw_v < 0.0 {
                                    (
                                        [
                                            bar_cx as i64 - 180_000,
                                            (b_y1 as i64) + 12_000,
                                            360_000,
                                            145_000,
                                        ],
                                        TextAnchor::Top,
                                        b_y1 + 12_000.0 + est_h * 0.5,
                                    )
                                } else {
                                    (
                                        [
                                            bar_cx as i64 - 180_000,
                                            (b_y0 as i64) - 155_000,
                                            360_000,
                                            145_000,
                                        ],
                                        TextAnchor::Bottom,
                                        b_y0 - 10_000.0 - est_h * 0.5,
                                    )
                                };
                                bar_labels.push(BarLabelJob {
                                    text: txt,
                                    swatch_color: swatch_clr,
                                    rect,
                                    collision_box: LabelRect {
                                        x: bar_cx - est_w * 0.5,
                                        y: col_cy - est_h * 0.5,
                                        w: est_w,
                                        h: est_h,
                                        anchor_x: bar_cx,
                                        anchor_y: col_cy,
                                        needs_leader_line: false,
                                    },
                                    font_size_100pt: dlbl_font,
                                    align: TextAlign::Center,
                                    anchor,
                                });
                            }
                        }
                    }
                }

                let mut col_rects: Vec<LabelRect> =
                    bar_labels.iter().map(|j| j.collision_box).collect();
                if col_rects.len() > 1 {
                    let _ = resolve_data_label_collisions(
                        &mut col_rects,
                        0.0,
                        0.0,
                        chart_w,
                        chart_h,
                        6_350.0,
                        18,
                    );
                }
                for (job, resolved) in bar_labels.into_iter().zip(col_rects) {
                    let (orig_cx, orig_cy) = job.collision_box.center();
                    let (new_cx, new_cy) = resolved.center();
                    let mut txt_rect = job.rect;
                    txt_rect[0] += (new_cx - orig_cx).round() as i64;
                    txt_rect[1] += (new_cy - orig_cy).round() as i64;
                    if let Some(sw_clr) = job.swatch_color {
                        let sw_sz =
                            ((job.font_size_100pt as f64) * 72.0).clamp(64_000.0, 115_000.0);
                        let sw_x = txt_rect[0] as f64;
                        let sw_y = (txt_rect[1] as f64) + (txt_rect[3] as f64) * 0.5 - sw_sz * 0.5;
                        if need_fill_stroke {
                            emit_rect_primitive(
                                prims,
                                arena,
                                [sw_x, sw_y, sw_sz, sw_sz],
                                FillStyle::solid_opaque(sw_clr),
                                None,
                            );
                        }
                        let adv = (sw_sz + 32_000.0) as i64;
                        txt_rect[0] += adv;
                        txt_rect[2] = (txt_rect[2] - adv).max(80_000);
                    }
                    if job.text.contains('\n') {
                        let lines: Vec<&str> = job.text.split('\n').collect();
                        let line_h = ((job.font_size_100pt as i64) * 122).max(125_000);
                        let total_h = line_h * (lines.len() as i64);
                        let y_opt_up = ((job.font_size_100pt as i64) * 16).max(10_000);
                        let start_y = txt_rect[1] + (txt_rect[3] - total_h) / 2 - y_opt_up;
                        let max_line_w = lines
                            .iter()
                            .map(|l| estimate_chart_text_width_emu(l, job.font_size_100pt))
                            .fold(0.0f64, f64::max)
                            .ceil() as i64;
                        let box_w = if job.align == TextAlign::Left && max_line_w > 0 {
                            (max_line_w + 40_000).min(txt_rect[2])
                        } else {
                            txt_rect[2]
                        };
                        let line_align = if job.align == TextAlign::Left {
                            TextAlign::Center
                        } else {
                            job.align
                        };
                        for (li, line_s) in lines.iter().enumerate() {
                            emit_chart_label(
                                prims,
                                line_s,
                                [txt_rect[0], start_y + (li as i64) * line_h, box_w, line_h],
                                (job.font_size_100pt, false, dk1),
                                (line_align, TextAnchor::Middle, TextVerticalMode::Horz),
                                (text_ctx, arena, glyph_cse, explain),
                            );
                        }
                    } else {
                        emit_chart_label(
                            prims,
                            &job.text,
                            txt_rect,
                            (job.font_size_100pt, false, dk1),
                            (job.align, job.anchor, TextVerticalMode::Horz),
                            (text_ctx, arena, glyph_cse, explain),
                        );
                    }
                }
            }
            PlotKind::Area { grouping } | PlotKind::Area3D { grouping } => {
                if max_cats < 2 {
                    global_ser_offset += pg.series.len();
                    continue;
                }
                let is_mid_cat =
                    !y_val_ax.is_some_and(|ax| ax.flags.has(AxisFlags::CROSS_BETWEEN_BETWEEN));
                let slot_w = pw / (max_cats as f64);
                let step_w = pw / ((max_cats - 1) as f64);
                let mut prev_stack = vec![0.0f64; max_cats];
                let mut area_polys = Vec::with_capacity(pg.series.len());
                let mut area_labels: Vec<PointLabelJob> = Vec::new();
                let dlbl_font = label_font_100pt.clamp(750, 1200);

                for (si, ser) in pg.series.iter().enumerate() {
                    let clr = series_primary_color(ser, palette, global_ser_offset + si);
                    let yv = model.arena.values_of(ser.y_slice);
                    let mut top_pts = Vec::with_capacity(max_cats);
                    let mut bot_pts = Vec::with_capacity(max_cats);
                    let has_dlbl = need_text
                        && (ser.flags.has(SeriesFlags::SHOW_VAL)
                            || ser.flags.has(SeriesFlags::SHOW_CAT_NAME)
                            || ser.flags.has(SeriesFlags::SHOW_SER_NAME)
                            || ser.flags.has(SeriesFlags::SHOW_PERCENT));

                    for (ci, stack_slot) in prev_stack.iter_mut().enumerate().take(max_cats) {
                        let vis_ci = cat_slot(ci);
                        let cx = if is_mid_cat {
                            px0 + (vis_ci as f64) * step_w
                        } else {
                            px0 + (vis_ci as f64 + 0.5) * slot_w
                        };
                        let raw_v = yv.get(ci).copied().unwrap_or(0.0);
                        *points_compiled += 1;
                        let mut pct_opt = None;
                        let (lo_v, hi_v) = match grouping {
                            BarGrouping::Stacked => {
                                let lo = *stack_slot;
                                let hi = lo + raw_v;
                                *stack_slot = hi;
                                (lo, hi)
                            }
                            BarGrouping::PercentStacked => {
                                let sum: f64 = pg
                                    .series
                                    .iter()
                                    .map(|s| {
                                        model
                                            .arena
                                            .values_of(s.y_slice)
                                            .get(ci)
                                            .copied()
                                            .unwrap_or(0.0)
                                            .abs()
                                    })
                                    .sum::<f64>()
                                    .max(1e-9);
                                let pct = (raw_v.abs() / sum) * 100.0;
                                pct_opt = Some(pct);
                                let lo = *stack_slot;
                                let hi = lo + pct;
                                *stack_slot = hi;
                                (lo, hi)
                            }
                            _ => (0.0, raw_v),
                        };
                        let ty = py0 + ph * (1.0 - val_scale.norm(hi_v));
                        top_pts.push((cx, ty));
                        bot_pts.push((cx, py0 + ph * (1.0 - val_scale.norm(lo_v))));
                        if has_dlbl {
                            let txt = format_point_dlbl(
                                ser,
                                primary_cats.get(ci).map(|s| s.as_str()),
                                raw_v,
                                pct_opt,
                                false,
                                ", ",
                            );
                            if !txt.is_empty() {
                                let est_w =
                                    estimate_chart_text_width_emu(&txt, dlbl_font) + 12_000.0;
                                let est_h = ((dlbl_font as f64) * 115.0).max(115_000.0);
                                let ly = if ty - est_h - 24_000.0 < py0 {
                                    ty + 24_000.0 + est_h * 0.5
                                } else {
                                    ty - 24_000.0 - est_h * 0.5
                                };
                                area_labels.push(PointLabelJob {
                                    text: txt,
                                    rect: LabelRect {
                                        x: cx - est_w * 0.5,
                                        y: ly - est_h * 0.5,
                                        w: est_w,
                                        h: est_h,
                                        anchor_x: cx,
                                        anchor_y: ty,
                                        needs_leader_line: false,
                                    },
                                    font_size_100pt: dlbl_font,
                                    align: TextAlign::Center,
                                    anchor: TextAnchor::Middle,
                                });
                            }
                        }
                    }

                    if need_fill_stroke {
                        let mut poly = top_pts;
                        bot_pts.reverse();
                        poly.extend(bot_pts);
                        let (mut a_ymin, mut a_ymax) = (f64::INFINITY, f64::NEG_INFINITY);
                        for &(_, py_pt) in &poly {
                            a_ymin = a_ymin.min(py_pt);
                            a_ymax = a_ymax.max(py_pt);
                        }
                        let fill = ser.fill.clone().unwrap_or_else(|| {
                            super::chart_style_vertical_fill(
                                clr,
                                model.style_id,
                                a_ymin,
                                a_ymax,
                                chart_h,
                            )
                        });
                        area_polys.push((poly, fill, ser.stroke));
                    }
                }

                if matches!(grouping, BarGrouping::Standard | BarGrouping::Clustered) {
                    area_polys.reverse();
                }
                for (poly, fill, stroke) in area_polys {
                    emit_polyline_primitive(prims, arena, &poly, false, true, fill, stroke);
                }
                if need_fill_stroke {
                    if let Some(dl_st) = pg.drop_lines {
                        let base_y = (py0 + ph * (1.0 - val_scale.norm(0.0))).clamp(py0, py0 + ph);
                        let mut drop_stack = vec![0.0f64; max_cats];
                        for ser in &pg.series {
                            let yv = model.arena.values_of(ser.y_slice);
                            for (ci, stack_slot) in drop_stack.iter_mut().enumerate().take(max_cats)
                            {
                                let vis_ci = cat_slot(ci);
                                let cx = if is_mid_cat {
                                    px0 + (vis_ci as f64) * step_w
                                } else {
                                    px0 + (vis_ci as f64 + 0.5) * slot_w
                                };
                                let raw_v = yv.get(ci).copied().unwrap_or(0.0);
                                let hi_v = if grouping == BarGrouping::Stacked {
                                    *stack_slot += raw_v;
                                    *stack_slot
                                } else {
                                    raw_v
                                };
                                let cy = py0 + ph * (1.0 - val_scale.norm(hi_v));
                                emit_line_segment_primitive(
                                    prims, arena, cx, cy, cx, base_y, dl_st,
                                );
                            }
                        }
                    }
                }
                emit_resolved_point_labels(
                    area_labels,
                    [0.0, 0.0, chart_w, chart_h],
                    dk1,
                    text_ctx,
                    arena,
                    glyph_cse,
                    prims,
                    explain,
                );
            }
            PlotKind::Line { grouping } | PlotKind::Line3D { grouping } => {
                if max_cats == 0 {
                    global_ser_offset += pg.series.len();
                    continue;
                }
                let is_line_3d = matches!(pg.kind, PlotKind::Line3D { .. });
                let slot_w = pw / (max_cats as f64);
                let (cat_lo, cat_hi) = if !cat_reverse && max_cats >= 16 {
                    if let Some((vx_min, vx_max)) = vp_local_x {
                        let lo = (((vx_min - px0) / slot_w).floor().max(0.0) as usize)
                            .saturating_sub(1)
                            .min(max_cats);
                        let hi = ((((vx_max - px0) / slot_w).ceil().max(0.0) as usize) + 1)
                            .min(max_cats);
                        *points_pruned +=
                            (max_cats.saturating_sub(hi.saturating_sub(lo))) * pg.series.len();
                        (lo, hi)
                    } else {
                        (0, max_cats)
                    }
                } else {
                    (0, max_cats)
                };

                let mut prev_stack = vec![0.0f64; max_cats];
                let mut line_labels: Vec<PointLabelJob> = Vec::new();
                let dlbl_font = label_font_100pt.clamp(750, 1200);
                let n_line_series = pg.series.len().max(1);
                let z_slot = 1.0 / (n_line_series as f64);
                struct LineSeriesBatch<'a> {
                    si: usize,
                    ser: &'a ChartSeriesModel,
                    clr: RgbColor,
                    pts: Vec<(f64, f64)>,
                    raw_for_err: Vec<(f64, f64, f64)>,
                }
                let mut stacked_series_pts: Vec<LineSeriesBatch<'_>> =
                    Vec::with_capacity(pg.series.len());

                for (si, ser) in pg.series.iter().enumerate() {
                    let g_idx = global_ser_offset + si;
                    let clr = series_primary_color(ser, palette, g_idx);
                    let yv = model.arena.values_of(ser.y_slice);
                    let mut pts = Vec::with_capacity(cat_hi.saturating_sub(cat_lo));
                    let mut raw_for_err = Vec::with_capacity(pts.capacity());
                    let has_dlbl = need_text
                        && (ser.flags.has(SeriesFlags::SHOW_VAL)
                            || ser.flags.has(SeriesFlags::SHOW_CAT_NAME)
                            || ser.flags.has(SeriesFlags::SHOW_SER_NAME)
                            || ser.flags.has(SeriesFlags::SHOW_PERCENT));
                    let mr = if ser.marker.symbol != MarkerSymbol::None {
                        Emu::from_pt(ser.marker.size_pt * 0.5).0 as f64
                    } else {
                        0.0
                    };

                    for (ci, stack_slot) in
                        prev_stack.iter_mut().enumerate().take(cat_hi).skip(cat_lo)
                    {
                        let vis_ci = cat_slot(ci);
                        let cx = px0 + (vis_ci as f64 + 0.5) * slot_w;
                        let raw_v = yv.get(ci).copied().unwrap_or(0.0);
                        *points_compiled += 1;
                        let eff_v = if grouping == BarGrouping::Stacked {
                            *stack_slot += raw_v;
                            *stack_slot
                        } else {
                            raw_v
                        };
                        let cy = py0 + ph * (1.0 - val_scale.norm(eff_v));
                        pts.push((cx, cy));
                        raw_for_err.push((cx, eff_v, raw_v));

                        if has_dlbl {
                            let txt = format_point_dlbl(
                                ser,
                                primary_cats.get(ci).map(|s| s.as_str()),
                                raw_v,
                                None,
                                false,
                                ", ",
                            );
                            if !txt.is_empty() {
                                let est_w =
                                    estimate_chart_text_width_emu(&txt, dlbl_font) + 12_000.0;
                                let est_h = ((dlbl_font as f64) * 115.0).max(115_000.0);
                                let off = mr + 28_000.0 + est_h * 0.5;
                                let ly = if cy - off - est_h * 0.5 < py0 {
                                    cy + off
                                } else {
                                    cy - off
                                };
                                line_labels.push(PointLabelJob {
                                    text: txt,
                                    rect: LabelRect {
                                        x: cx - est_w * 0.5,
                                        y: ly - est_h * 0.5,
                                        w: est_w,
                                        h: est_h,
                                        anchor_x: cx,
                                        anchor_y: cy,
                                        needs_leader_line: false,
                                    },
                                    font_size_100pt: dlbl_font,
                                    align: TextAlign::Center,
                                    anchor: TextAnchor::Middle,
                                });
                            }
                        }
                    }
                    stacked_series_pts.push(LineSeriesBatch {
                        si,
                        ser,
                        clr,
                        pts,
                        raw_for_err,
                    });
                }

                // Draw Line3D back-to-front so foreground ribbons occlude rear series naturally.
                if is_line_3d {
                    stacked_series_pts.reverse();
                }

                for LineSeriesBatch {
                    si,
                    ser,
                    clr,
                    pts,
                    raw_for_err,
                } in stacked_series_pts
                {
                    let g_idx = global_ser_offset + si;
                    let yv = model.arena.values_of(ser.y_slice);
                    if need_fill_stroke {
                        if is_line_3d && pts.len() >= 2 {
                            let z_front = (si as f64) * z_slot + z_slot * 0.12;
                            let z_back = ((si + 1) as f64) * z_slot - z_slot * 0.12;
                            let front_edge: Vec<(f64, f64)> = pts
                                .iter()
                                .map(|&(x, y)| frame_3d_proj.project(x, y, z_front))
                                .collect();
                            for w in pts.windows(2) {
                                let p0f = frame_3d_proj.project(w[0].0, w[0].1, z_front);
                                let p1f = frame_3d_proj.project(w[1].0, w[1].1, z_front);
                                let p1b = frame_3d_proj.project(w[1].0, w[1].1, z_back);
                                let p0b = frame_3d_proj.project(w[0].0, w[0].1, z_back);
                                let shade_f = if w[1].1 < w[0].1 { 1.12 } else { 0.84 };
                                let facet_clr = crate::chart_3d::shade_rgb(clr, shade_f);
                                let seam_st = StrokeStyle {
                                    color: facet_clr,
                                    alpha: 255,
                                    width: Emu(6_350),
                                    dash: DashPreset::Solid,
                                    head_end: ArrowEndKind::None,
                                    tail_end: ArrowEndKind::None,
                                };
                                emit_polyline_primitive(
                                    prims,
                                    arena,
                                    &[p0f, p1f, p1b, p0b],
                                    false,
                                    true,
                                    FillStyle::solid_opaque(facet_clr),
                                    Some(seam_st),
                                );
                            }
                            let front_st = ser.stroke.unwrap_or(StrokeStyle {
                                color: crate::chart_3d::shade_rgb(clr, 0.72),
                                alpha: 255,
                                width: Emu(19_050),
                                dash: DashPreset::Solid,
                                head_end: ArrowEndKind::None,
                                tail_end: ArrowEndKind::None,
                            });
                            emit_polyline_primitive(
                                prims,
                                arena,
                                &front_edge,
                                false,
                                false,
                                FillStyle::None,
                                Some(front_st),
                            );
                        } else if !ser.flags.has(SeriesFlags::EXPLICIT_NO_LINE) && pts.len() >= 2 {
                            let st = ser.stroke.unwrap_or(StrokeStyle {
                                color: clr,
                                alpha: 255,
                                width: Emu(28_575),
                                dash: DashPreset::Solid,
                                head_end: ArrowEndKind::None,
                                tail_end: ArrowEndKind::None,
                            });
                            let smooth = ser.flags.has(SeriesFlags::SMOOTH);
                            emit_polyline_primitive(
                                prims,
                                arena,
                                &pts,
                                smooth,
                                false,
                                FillStyle::None,
                                Some(st),
                            );
                        }
                        if ser.marker.symbol != MarkerSymbol::None && pts.len() <= 256 {
                            let mr = Emu::from_pt(ser.marker.size_pt * 0.5).0 as f64;
                            for &(mx, my) in &pts {
                                emit_marker_primitive(
                                    prims,
                                    arena,
                                    (mx, my),
                                    mr,
                                    (ser.marker.symbol, g_idx),
                                    ser.marker
                                        .fill
                                        .clone()
                                        .unwrap_or_else(|| FillStyle::solid_opaque(clr)),
                                    ser.marker.stroke,
                                );
                            }
                        }
                        if let Some(ref eb) = ser.err_bars {
                            for &(cx, eff_v, raw_v) in &raw_for_err {
                                let d = eval_error_delta(eb.amount, raw_v, yv);
                                emit_vertical_error_bar(
                                    prims,
                                    arena,
                                    (cx, eff_v, d),
                                    (eb.dir, eb.end_cap),
                                    eb.stroke,
                                    (val_scale, py0, ph),
                                );
                            }
                        }
                    }
                }
                emit_resolved_point_labels(
                    line_labels,
                    [0.0, 0.0, chart_w, chart_h],
                    dk1,
                    text_ctx,
                    arena,
                    glyph_cse,
                    prims,
                    explain,
                );
                if need_fill_stroke {
                    if let Some(dl_st) = pg.drop_lines {
                        let base_y = (py0 + ph * (1.0 - val_scale.norm(0.0))).clamp(py0, py0 + ph);
                        let mut drop_stack = vec![0.0f64; max_cats];
                        for ser in &pg.series {
                            let yv = model.arena.values_of(ser.y_slice);
                            for (ci, stack_slot) in
                                drop_stack.iter_mut().enumerate().take(cat_hi).skip(cat_lo)
                            {
                                let cx = px0 + (cat_slot(ci) as f64 + 0.5) * slot_w;
                                let raw_v = yv.get(ci).copied().unwrap_or(0.0);
                                let eff_v = if grouping == BarGrouping::Stacked {
                                    *stack_slot += raw_v;
                                    *stack_slot
                                } else {
                                    raw_v
                                };
                                let cy = py0 + ph * (1.0 - val_scale.norm(eff_v));
                                emit_line_segment_primitive(
                                    prims, arena, cx, cy, cx, base_y, dl_st,
                                );
                            }
                        }
                    }
                    if let Some(hl_st) = pg.hi_low_lines {
                        if pg.series.len() >= 2 {
                            for ci in cat_lo..cat_hi {
                                let mut mn = f64::INFINITY;
                                let mut mx = f64::NEG_INFINITY;
                                for ser in &pg.series {
                                    if let Some(&v) = model.arena.values_of(ser.y_slice).get(ci) {
                                        mn = mn.min(v);
                                        mx = mx.max(v);
                                    }
                                }
                                if mn.is_finite() && mx.is_finite() {
                                    let cx = px0 + (cat_slot(ci) as f64 + 0.5) * slot_w;
                                    let y_hi = py0 + ph * (1.0 - val_scale.norm(mx));
                                    let y_lo = py0 + ph * (1.0 - val_scale.norm(mn));
                                    emit_line_segment_primitive(
                                        prims, arena, cx, y_hi, cx, y_lo, hl_st,
                                    );
                                }
                            }
                        }
                    }
                    if let Some(ref udb) = pg.up_down_bars {
                        if pg.series.len() >= 2 {
                            let open_vals = model.arena.values_of(pg.series[0].y_slice);
                            let close_vals = model
                                .arena
                                .values_of(pg.series[pg.series.len() - 1].y_slice);
                            let gap_ratio = (udb.gap_width_pct as f64) / 100.0;
                            let bar_w = (slot_w / (1.0 + gap_ratio)).clamp(19_050.0, slot_w * 0.85);
                            let def_stroke = StrokeStyle {
                                color: RgbColor {
                                    r: 64,
                                    g: 64,
                                    b: 64,
                                },
                                alpha: 255,
                                width: Emu(9_525),
                                dash: DashPreset::Solid,
                                head_end: ArrowEndKind::None,
                                tail_end: ArrowEndKind::None,
                            };
                            for ci in cat_lo..cat_hi {
                                let open_v = open_vals.get(ci).copied().unwrap_or(0.0);
                                let close_v = close_vals.get(ci).copied().unwrap_or(0.0);
                                let cx = px0 + (cat_slot(ci) as f64 + 0.5) * slot_w;
                                let yo = py0 + ph * (1.0 - val_scale.norm(open_v));
                                let yc = py0 + ph * (1.0 - val_scale.norm(close_v));
                                let is_up = close_v >= open_v;
                                let fill = if is_up {
                                    udb.up_fill
                                        .clone()
                                        .unwrap_or_else(|| FillStyle::solid_opaque(RgbColor::WHITE))
                                } else {
                                    udb.down_fill.clone().unwrap_or_else(|| {
                                        FillStyle::solid_opaque(RgbColor {
                                            r: 64,
                                            g: 64,
                                            b: 64,
                                        })
                                    })
                                };
                                let st = if is_up {
                                    udb.up_stroke.unwrap_or(def_stroke)
                                } else {
                                    udb.down_stroke.unwrap_or(def_stroke)
                                };
                                emit_rect_primitive(
                                    prims,
                                    arena,
                                    [
                                        cx - bar_w * 0.5,
                                        yo.min(yc),
                                        bar_w,
                                        (yc - yo).abs().max(6_350.0),
                                    ],
                                    fill,
                                    Some(st),
                                );
                            }
                        }
                    }
                }
            }
            PlotKind::Scatter { has_lines, smooth } => {
                let mut scatter_labels: Vec<PointLabelJob> = Vec::new();
                let dlbl_font = label_font_100pt.clamp(750, 1200);
                for (si, ser) in pg.series.iter().enumerate() {
                    let g_idx = global_ser_offset + si;
                    let clr = series_primary_color(ser, palette, g_idx);
                    let xv = model.arena.values_of(ser.x_slice);
                    let yv = model.arena.values_of(ser.y_slice);
                    let n = xv.len().min(yv.len());
                    if n == 0 {
                        continue;
                    }

                    let is_monotonic_x = ser.monotonic_x;
                    let (i_lo, i_hi) = if is_monotonic_x && n >= 16 {
                        if let Some((vx_min, vx_max)) = vp_local_x {
                            let lo = xv
                                .partition_point(|&x| px0 + pw * x_scale.norm(x) < vx_min)
                                .saturating_sub(1);
                            let hi =
                                (xv.partition_point(|&x| px0 + pw * x_scale.norm(x) <= vx_max) + 1)
                                    .min(n);
                            *points_pruned += n.saturating_sub(hi.saturating_sub(lo));
                            (lo, hi)
                        } else {
                            (0, n)
                        }
                    } else {
                        (0, n)
                    };

                    let has_dlbl = need_text
                        && (ser.flags.has(SeriesFlags::SHOW_VAL)
                            || ser.flags.has(SeriesFlags::SHOW_CAT_NAME)
                            || ser.flags.has(SeriesFlags::SHOW_SER_NAME));
                    let mr = if ser.marker.symbol != MarkerSymbol::None {
                        Emu::from_pt(ser.marker.size_pt * 0.5).0 as f64
                    } else {
                        0.0
                    };
                    let mut pts = Vec::with_capacity(i_hi.saturating_sub(i_lo));
                    for idx in i_lo..i_hi {
                        let px = px0 + pw * x_scale.norm(xv[idx]);
                        let py = py0 + ph * (1.0 - val_scale.norm(yv[idx]));
                        pts.push((px, py));
                        *points_compiled += 1;
                        if has_dlbl {
                            let x_fallback;
                            let cat_opt = match primary_cats.get(idx).filter(|s| !s.is_empty()) {
                                Some(s) => Some(s.as_str()),
                                None => {
                                    x_fallback = format_tick_number(xv[idx], false);
                                    Some(x_fallback.as_str())
                                }
                            };
                            let txt = format_point_dlbl(ser, cat_opt, yv[idx], None, false, ", ");
                            if !txt.is_empty() {
                                let est_w =
                                    estimate_chart_text_width_emu(&txt, dlbl_font) + 12_000.0;
                                let est_h = ((dlbl_font as f64) * 115.0).max(115_000.0);
                                let off = mr + 24_000.0 + est_h * 0.5;
                                let ly = if py - off - est_h * 0.5 < py0 {
                                    py + off
                                } else {
                                    py - off
                                };
                                scatter_labels.push(PointLabelJob {
                                    text: txt,
                                    rect: LabelRect {
                                        x: px - est_w * 0.5,
                                        y: ly - est_h * 0.5,
                                        w: est_w,
                                        h: est_h,
                                        anchor_x: px,
                                        anchor_y: py,
                                        needs_leader_line: false,
                                    },
                                    font_size_100pt: dlbl_font,
                                    align: TextAlign::Center,
                                    anchor: TextAnchor::Middle,
                                });
                            }
                        }
                    }

                    if need_fill_stroke {
                        if has_lines
                            && !ser.flags.has(SeriesFlags::EXPLICIT_NO_LINE)
                            && pts.len() >= 2
                        {
                            let st = ser.stroke.unwrap_or(StrokeStyle {
                                color: clr,
                                alpha: 255,
                                width: Emu(19_050),
                                dash: DashPreset::Solid,
                                head_end: ArrowEndKind::None,
                                tail_end: ArrowEndKind::None,
                            });
                            emit_polyline_primitive(
                                prims,
                                arena,
                                &pts,
                                smooth || ser.flags.has(SeriesFlags::SMOOTH),
                                false,
                                FillStyle::None,
                                Some(st),
                            );
                        }

                        if ser.marker.symbol != MarkerSymbol::None {
                            let mr = Emu::from_pt(ser.marker.size_pt * 0.5).0 as f64;
                            let m_sym = if ser.marker.symbol == MarkerSymbol::Auto {
                                MarkerSymbol::Diamond
                            } else {
                                ser.marker.symbol
                            };
                            let m_clr = if ser.flags.has(SeriesFlags::EXPLICIT_NO_LINE)
                                && ser.fill.is_none()
                                && ser.marker.fill.is_none()
                            {
                                clr.apply_tint(50_000)
                            } else {
                                clr
                            };
                            for &(mx, my) in &pts {
                                emit_marker_primitive(
                                    prims,
                                    arena,
                                    (mx, my),
                                    mr,
                                    (m_sym, g_idx),
                                    ser.marker
                                        .fill
                                        .clone()
                                        .unwrap_or_else(|| FillStyle::solid_opaque(m_clr)),
                                    ser.marker.stroke,
                                );
                            }
                        }

                        if ser.flags.has(SeriesFlags::HAS_LINEAR_TRENDLINE) && n >= 2 {
                            let nf = n as f64;
                            let sx: f64 = xv[..n].iter().sum();
                            let sy: f64 = yv[..n].iter().sum();
                            let sxx: f64 = xv[..n].iter().map(|&x| x * x).sum();
                            let sxy: f64 = xv[..n]
                                .iter()
                                .zip(yv[..n].iter())
                                .map(|(&x, &y)| x * y)
                                .sum();
                            let denom = nf * sxx - sx * sx;
                            if denom.abs() > 1e-12 {
                                let slope = (nf * sxy - sx * sy) / denom;
                                let intercept = (sy - slope * sx) / nf;
                                let xmin = xv[..n].iter().copied().fold(f64::INFINITY, f64::min);
                                let xmax =
                                    xv[..n].iter().copied().fold(f64::NEG_INFINITY, f64::max);
                                let tx0 = px0 + pw * x_scale.norm(xmin);
                                let ty0 =
                                    py0 + ph * (1.0 - val_scale.norm(slope * xmin + intercept));
                                let tx1 = px0 + pw * x_scale.norm(xmax);
                                let ty1 =
                                    py0 + ph * (1.0 - val_scale.norm(slope * xmax + intercept));
                                let tst = ser.trendline_stroke.unwrap_or(StrokeStyle {
                                    color: RgbColor::BLACK,
                                    alpha: 255,
                                    width: Emu(9_525),
                                    dash: DashPreset::Solid,
                                    head_end: ArrowEndKind::None,
                                    tail_end: ArrowEndKind::None,
                                });
                                emit_line_segment_primitive(prims, arena, tx0, ty0, tx1, ty1, tst);
                            }
                        }
                    }
                }
                emit_resolved_point_labels(
                    scatter_labels,
                    [0.0, 0.0, chart_w, chart_h],
                    dk1,
                    text_ctx,
                    arena,
                    glyph_cse,
                    prims,
                    explain,
                );
            }
            PlotKind::Bubble { scale_pct } => {
                let max_r = pw.min(ph) * 0.124 * ((scale_pct as f64) / 100.0);
                let mut bubble_labels: Vec<PointLabelJob> = Vec::new();
                let dlbl_font = label_font_100pt.clamp(750, 1200);
                for (si, ser) in pg.series.iter().enumerate() {
                    let clr = series_primary_color(ser, palette, global_ser_offset + si);
                    let xv = model.arena.values_of(ser.x_slice);
                    let yv = model.arena.values_of(ser.y_slice);
                    let bv = model.arena.values_of(ser.bubble_slice);
                    let n = xv.len().min(yv.len());
                    let has_dlbl = need_text
                        && (ser.flags.has(SeriesFlags::SHOW_VAL)
                            || ser.flags.has(SeriesFlags::SHOW_CAT_NAME)
                            || ser.flags.has(SeriesFlags::SHOW_SER_NAME));
                    for idx in 0..n {
                        *points_compiled += 1;
                        let b_sz = bv.get(idx).copied().unwrap_or(1.0).max(0.01);
                        let r = ((b_sz / max_bubble_val).sqrt() * max_r).max(28_575.0);
                        let bx = px0 + pw * x_scale.norm(xv[idx]);
                        let by = py0 + ph * (1.0 - val_scale.norm(yv[idx]));
                        if need_fill_stroke {
                            emit_marker_primitive(
                                prims,
                                arena,
                                (bx, by),
                                r,
                                (MarkerSymbol::Circle, 0),
                                ser.fill
                                    .clone()
                                    .unwrap_or_else(|| FillStyle::solid_opaque(clr)),
                                ser.stroke,
                            );
                        }
                        if has_dlbl {
                            let txt = format_point_dlbl(
                                ser,
                                primary_cats.get(idx).map(|s| s.as_str()),
                                yv[idx],
                                None,
                                false,
                                ", ",
                            );
                            if !txt.is_empty() {
                                let est_w =
                                    estimate_chart_text_width_emu(&txt, dlbl_font) + 12_000.0;
                                let est_h = ((dlbl_font as f64) * 115.0).max(115_000.0);
                                let ly = if r > est_w * 0.55 {
                                    by
                                } else {
                                    by - r - 18_000.0 - est_h * 0.5
                                };
                                bubble_labels.push(PointLabelJob {
                                    text: txt,
                                    rect: LabelRect {
                                        x: bx - est_w * 0.5,
                                        y: ly - est_h * 0.5,
                                        w: est_w,
                                        h: est_h,
                                        anchor_x: bx,
                                        anchor_y: by,
                                        needs_leader_line: false,
                                    },
                                    font_size_100pt: dlbl_font,
                                    align: TextAlign::Center,
                                    anchor: TextAnchor::Middle,
                                });
                            }
                        }
                    }
                }
                emit_resolved_point_labels(
                    bubble_labels,
                    [0.0, 0.0, chart_w, chart_h],
                    dk1,
                    text_ctx,
                    arena,
                    glyph_cse,
                    prims,
                    explain,
                );
            }
            PlotKind::Stock => {
                if pg.series.len() >= 3 && max_cats > 0 {
                    let slot_w = pw / (max_cats as f64);
                    let is_ohlc = pg.series.len() >= 4;
                    let (open_opt, high_s, low_s, close_s) = if is_ohlc {
                        (
                            Some(&pg.series[0]),
                            &pg.series[1],
                            &pg.series[2],
                            &pg.series[3],
                        )
                    } else {
                        (None, &pg.series[0], &pg.series[1], &pg.series[2])
                    };
                    let hv = model.arena.values_of(high_s.y_slice);
                    let lv = model.arena.values_of(low_s.y_slice);
                    let cv = model.arena.values_of(close_s.y_slice);
                    let ov = open_opt.map(|o| model.arena.values_of(o.y_slice));
                    let st = pg.hi_low_lines.unwrap_or(StrokeStyle {
                        color: RgbColor::BLACK,
                        alpha: 255,
                        width: Emu(12_700),
                        dash: DashPreset::Solid,
                        head_end: ArrowEndKind::None,
                        tail_end: ArrowEndKind::None,
                    });
                    let tick_w = (slot_w * 0.11).clamp(38_100.0, 120_000.0);
                    let udb_bar_w = pg.up_down_bars.as_ref().map(|udb| {
                        let gap_ratio = (udb.gap_width_pct as f64) / 100.0;
                        (slot_w / (1.0 + gap_ratio)).clamp(19_050.0, slot_w * 0.85)
                    });
                    for ci in 0..max_cats {
                        *points_compiled += 1;
                        if !need_fill_stroke {
                            continue;
                        }
                        let cx = px0 + (ci as f64 + 0.5) * slot_w;
                        let yh =
                            py0 + ph * (1.0 - val_scale.norm(hv.get(ci).copied().unwrap_or(0.0)));
                        let yl =
                            py0 + ph * (1.0 - val_scale.norm(lv.get(ci).copied().unwrap_or(0.0)));
                        let close_v = cv.get(ci).copied().unwrap_or(0.0);
                        let yc = py0 + ph * (1.0 - val_scale.norm(close_v));
                        emit_line_segment_primitive(prims, arena, cx, yh, cx, yl, st);
                        if let (Some(o_slice), Some(udb), Some(bar_w)) =
                            (ov, pg.up_down_bars.as_ref(), udb_bar_w)
                        {
                            let open_v = o_slice.get(ci).copied().unwrap_or(0.0);
                            let yo = py0 + ph * (1.0 - val_scale.norm(open_v));
                            let is_up = close_v >= open_v;
                            let fill = if is_up {
                                udb.up_fill
                                    .clone()
                                    .unwrap_or_else(|| FillStyle::solid_opaque(RgbColor::WHITE))
                            } else {
                                udb.down_fill.clone().unwrap_or_else(|| {
                                    FillStyle::solid_opaque(RgbColor {
                                        r: 64,
                                        g: 64,
                                        b: 64,
                                    })
                                })
                            };
                            let bar_st = if is_up {
                                udb.up_stroke.unwrap_or(st)
                            } else {
                                udb.down_stroke.unwrap_or(st)
                            };
                            emit_rect_primitive(
                                prims,
                                arena,
                                [
                                    cx - bar_w * 0.5,
                                    yo.min(yc),
                                    bar_w,
                                    (yc - yo).abs().max(6_350.0),
                                ],
                                fill,
                                Some(bar_st),
                            );
                        } else {
                            emit_line_segment_primitive(
                                prims,
                                arena,
                                cx - tick_w,
                                yc,
                                cx + tick_w,
                                yc,
                                st,
                            );
                            if let Some(o_slice) = ov {
                                let yo = py0
                                    + ph * (1.0
                                        - val_scale.norm(o_slice.get(ci).copied().unwrap_or(0.0)));
                                emit_line_segment_primitive(
                                    prims,
                                    arena,
                                    cx - tick_w,
                                    yo,
                                    cx,
                                    yo,
                                    st,
                                );
                            }
                        }
                    }
                }
            }
            PlotKind::Waterfall => {
                if let Some(ser) = pg.series.first() {
                    let yv = model.arena.values_of(ser.y_slice);
                    let n = yv.len().min(max_cats.max(yv.len()));
                    if n > 0 {
                        let slot_w = pw / (n as f64);
                        let bar_w = slot_w * 0.64;
                        let mut running = 0.0f64;
                        let mut prev_end_y: Option<(f64, f64)> = None;
                        let show_connectors = pg.drop_lines.map_or(true, |st| st.alpha > 0);
                        let conn_st = StrokeStyle {
                            color: RgbColor {
                                r: 150,
                                g: 150,
                                b: 150,
                            },
                            alpha: 255,
                            width: Emu(9_525),
                            dash: DashPreset::Dot,
                            head_end: ArrowEndKind::None,
                            tail_end: ArrowEndKind::None,
                        };
                        for (ci, &v) in yv.iter().enumerate().take(n) {
                            let is_sub = ser.subtotal_indices.contains(&(ci as u32));
                            let (v0, v1, display_v, default_clr) = if is_sub {
                                let sub_val = if v.abs() < 1e-12 { running } else { v };
                                running = sub_val;
                                (0.0, sub_val, sub_val, palette[2])
                            } else {
                                let start = running;
                                running += v;
                                let c = if v >= 0.0 { palette[0] } else { palette[1] };
                                (start, running, v, c)
                            };
                            let bar_fill = ser
                                .point_fills
                                .iter()
                                .find(|&&(idx, _)| idx as usize == ci)
                                .map(|(_, f)| f.clone())
                                .or_else(|| ser.fill.clone())
                                .unwrap_or_else(|| FillStyle::solid_opaque(default_clr));
                            *points_compiled += 1;
                            let bx = px0 + (cat_slot(ci) as f64) * slot_w + (slot_w - bar_w) * 0.5;
                            let y0 = py0 + ph * (1.0 - val_scale.norm(v0));
                            let y1 = py0 + ph * (1.0 - val_scale.norm(v1));
                            if need_fill_stroke {
                                if show_connectors {
                                    if let Some((px_end, py_end)) = prev_end_y {
                                        emit_line_segment_primitive(
                                            prims, arena, px_end, py_end, bx, py_end, conn_st,
                                        );
                                    }
                                }
                                emit_rect_primitive(
                                    prims,
                                    arena,
                                    [bx, y0.min(y1), bar_w, (y1 - y0).abs().max(9_525.0)],
                                    bar_fill,
                                    ser.stroke,
                                );
                            }
                            prev_end_y = Some((bx + bar_w, y1));
                            if need_text && ser.flags.has(SeriesFlags::SHOW_VAL) {
                                let s = format_tick_number(display_v, false);
                                let is_neg_bar = !is_sub && display_v < 0.0;
                                let (lbl_y, lbl_anchor) = if is_neg_bar {
                                    ((y0.max(y1) as i64) + 18_000, TextAnchor::Top)
                                } else {
                                    ((y0.min(y1) as i64) - 150_000, TextAnchor::Bottom)
                                };
                                emit_chart_label(
                                    prims,
                                    &s,
                                    [(bx + bar_w * 0.5) as i64 - 180_000, lbl_y, 360_000, 140_000],
                                    (850, false, dk1),
                                    (TextAlign::Center, lbl_anchor, TextVerticalMode::Horz),
                                    (text_ctx, arena, glyph_cse, explain),
                                );
                            }
                        }
                    }
                }
            }
            PlotKind::Pie { .. }
            | PlotKind::Pie3D { .. }
            | PlotKind::OfPie { .. }
            | PlotKind::Surface { .. }
            | PlotKind::Radar { .. }
            | PlotKind::Treemap
            | PlotKind::Funnel
            | PlotKind::Sunburst
            | PlotKind::BoxWhisker
            | PlotKind::Histogram { .. } => {}
        }
        for (si, ser) in pg.series.iter().enumerate() {
            if ser.trendlines.is_empty() || matches!(pg.kind, PlotKind::Scatter { .. }) {
                continue;
            }
            let yv = model.arena.values_of(ser.y_slice);
            if yv.len() < 2 {
                continue;
            }
            let xs: Vec<f64> = (0..yv.len()).map(|i| (i + 1) as f64).collect();
            let slot_span = pw / (max_cats.max(1) as f64);
            let def_clr = series_primary_color(ser, palette, global_ser_offset + si);
            for tl_spec in &ser.trendlines {
                if let Some(ev) =
                    crate::chart_analytics::solve_trendline_curve(tl_spec, &xs, yv, 36)
                {
                    if need_fill_stroke {
                        let pts_px: Vec<(f64, f64)> = ev
                            .samples
                            .iter()
                            .map(|&(xv, yval)| {
                                (
                                    px0 + (xv - 0.5) * slot_span,
                                    py0 + ph * (1.0 - val_scale.norm(yval)),
                                )
                            })
                            .collect();
                        let tl_st = tl_spec.stroke.unwrap_or(StrokeStyle {
                            color: def_clr,
                            alpha: 235,
                            width: Emu(19_050),
                            dash: DashPreset::Dash,
                            head_end: ArrowEndKind::None,
                            tail_end: ArrowEndKind::None,
                        });
                        emit_polyline_primitive(
                            prims,
                            arena,
                            &pts_px,
                            false,
                            false,
                            FillStyle::None,
                            Some(tl_st),
                        );
                    }
                    if need_text && (tl_spec.disp_eq || tl_spec.disp_r_sq) {
                        let mut eq_parts = Vec::new();
                        if tl_spec.disp_eq {
                            eq_parts.push(ev.equation_text);
                        }
                        if tl_spec.disp_r_sq {
                            eq_parts.push(format!("R^2 = {:.4}", ev.r_squared));
                        }
                        let txt = eq_parts.join("  ");
                        emit_chart_label(
                            prims,
                            &txt,
                            [
                                (px0 + pw * 0.52) as i64,
                                (py0 + 38_100.0 + (si as f64) * 180_000.0) as i64,
                                (pw * 0.46) as i64,
                                180_000,
                            ],
                            (800, false, dk1),
                            (TextAlign::Right, TextAnchor::Top, TextVerticalMode::Horz),
                            (text_ctx, arena, glyph_cse, explain),
                        );
                    }
                }
            }
        }
        global_ser_offset += pg.series.len();
    }
}
