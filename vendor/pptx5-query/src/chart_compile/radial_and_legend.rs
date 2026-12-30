use super::*;

type PieSink<'a, 'b, 'c> = (
    &'a mut Option<&'b mut TextQueryContext<'c>>,
    &'a mut PathArena,
    &'a mut HashMap<GlyphCacheKey, ArenaPathRef>,
    &'a mut Vec<ChartPrimitive>,
    &'a mut usize,
    &'a mut ExplainPlan,
);

#[inline]
fn contrast_text_on_fill(fill: RgbColor, dk1: RgbColor, lt1: RgbColor) -> RgbColor {
    let luma = 0.299 * (fill.r as f64) + 0.587 * (fill.g as f64) + 0.114 * (fill.b as f64);
    if luma > 165.0 {
        dk1
    } else {
        lt1
    }
}

fn compact_arc_label(label: &str, max_w: f64) -> Option<(String, u32)> {
    if max_w < 75_000.0 || label.is_empty() {
        return None;
    }
    for font_100pt in [850u32, 700, 600] {
        if estimate_chart_text_width_emu(label, font_100pt) <= max_w * 1.02 {
            return Some((label.to_string(), font_100pt));
        }
    }
    let font_100pt = 600u32;
    let chars: Vec<char> = label.chars().collect();
    for keep in (1..chars.len()).rev() {
        let mut cand: String = chars[..keep].iter().collect();
        cand.push('…');
        if estimate_chart_text_width_emu(&cand, font_100pt) <= max_w * 1.05 {
            return Some((cand, font_100pt));
        }
    }
    None
}

pub(super) fn render_pie_or_doughnut(
    model: &ChartSpaceModel,
    pg: &ChartPlotGroup,
    plot_rect: [f64; 4],
    chart_size: [f64; 2],
    colors: (&[RgbColor; 6], RgbColor, RgbColor),
    flags: (bool, bool),
    sink: PieSink<'_, '_, '_>,
) {
    let [px0, py0, pw, ph] = plot_rect;
    let [chart_w, chart_h] = chart_size;
    let (palette, dk1, lt1) = colors;
    let (need_fill_stroke, need_text) = flags;
    let (text_ctx, arena, glyph_cse, prims, points_compiled, explain) = sink;
    let (hole_pct, first_deg) = match pg.kind {
        PlotKind::Pie {
            hole_size_pct,
            first_slice_deg,
        } => (hole_size_pct, first_slice_deg),
        _ => (0, 0.0),
    };
    let ser = match pg.series.first() {
        Some(s) => s,
        None => return,
    };
    let vals = model.arena.values_of(ser.y_slice);
    let cats = model.arena.categories_of(ser.cat_slice);
    let sum: f64 = vals.iter().copied().filter(|&v| v > 0.0).sum();
    if sum <= 1e-9 {
        return;
    }

    let has_outer_labels = ser.flags.has(SeriesFlags::SHOW_VAL)
        || ser.flags.has(SeriesFlags::SHOW_PERCENT)
        || ser.flags.has(SeriesFlags::SHOW_CAT_NAME)
        || !ser.point_explosions.is_empty();
    let is_right_legend = model.flags.has(pptx5_model::ChartFlags::HAS_LEGEND)
        && matches!(model.legend_pos, LegendPos::Right | LegendPos::TopRight);
    let cx = if is_right_legend && !has_outer_labels {
        px0 + pw * 0.487
    } else if is_right_legend && has_outer_labels {
        px0 + pw * 0.494
    } else if has_outer_labels
        && ser.flags.has(SeriesFlags::DLBL_OUTSIDE_END)
        && model.flags.has(pptx5_model::ChartFlags::HAS_LEGEND)
        && model.legend_pos == LegendPos::Bottom
    {
        px0 + pw * 0.4975
    } else {
        px0 + pw * 0.50
    };
    let cy = if has_outer_labels
        && ser.flags.has(SeriesFlags::DLBL_OUTSIDE_END)
        && model.flags.has(pptx5_model::ChartFlags::HAS_LEGEND)
        && model.legend_pos == LegendPos::Bottom
    {
        py0 + ph * 0.533
    } else if is_right_legend && has_outer_labels {
        py0 + ph * 0.526
    } else if is_right_legend && !has_outer_labels {
        py0 + ph * 0.509
    } else {
        py0 + ph * 0.50
    };
    let _ = lt1;
    let r_outer = if hole_pct > 0 {
        pw.min(ph) * 0.495
    } else if has_outer_labels {
        if ser.flags.has(SeriesFlags::DLBL_OUTSIDE_END) {
            pw.min(ph) * 0.460
        } else {
            pw.min(ph) * 0.435
        }
    } else if is_right_legend {
        pw.min(ph) * 0.505
    } else {
        pw.min(ph) * 0.485
    };
    let r_inner = r_outer * ((hole_pct as f64) / 100.0);
    let mut cur_deg = -90.0 + first_deg;
    let seam_stroke = ser.stroke;
    let show_leaders = ser.flags.has(SeriesFlags::SHOW_LEADER_LINES);
    struct PieLabelJob {
        text: String,
        rect: crate::chart_layout::LabelRect,
        rim_pt: (f64, f64),
        elbow_pt: (f64, f64),
        shelf_dx: f64,
        already_outside: bool,
    }
    let mut pie_labels: Vec<PieLabelJob> = Vec::new();

    for (pi, &v) in vals.iter().enumerate() {
        if v <= 0.0 {
            continue;
        }
        *points_compiled += 1;
        let frac = v / sum;
        let sweep_deg = (frac * 360.0).clamp(0.2, 359.99);
        let mid_rad = (cur_deg + sweep_deg * 0.5) * (PI / 180.0);

        let exp_pct = ser
            .point_explosions
            .iter()
            .find(|&&(idx, _)| idx as usize == pi || idx == u32::MAX)
            .map(|&(_, e)| e)
            .unwrap_or(0.0);
        let exp_dist = r_outer * (exp_pct / 100.0);
        let scx = cx + exp_dist * mid_rad.cos();
        let scy = cy + exp_dist * mid_rad.sin();

        let st_rad = cur_deg * (PI / 180.0);
        let end_deg = cur_deg + sweep_deg;
        let end_rad = end_deg * (PI / 180.0);
        let mut slice_y_min = scy
            .min(scy + r_outer * st_rad.sin())
            .min(scy + r_outer * end_rad.sin());
        let mut slice_y_max = scy
            .max(scy + r_outer * st_rad.sin())
            .max(scy + r_outer * end_rad.sin());
        for &crit in &[-90.0f64, 90.0, 270.0, 450.0] {
            if crit > cur_deg && crit < end_deg {
                let sy = scy + r_outer * (crit * (PI / 180.0)).sin();
                slice_y_min = slice_y_min.min(sy);
                slice_y_max = slice_y_max.max(sy);
            }
        }

        let fill = ser
            .point_fills
            .iter()
            .find(|&&(idx, _)| idx as usize == pi)
            .map(|(_, f)| f.clone())
            .unwrap_or_else(|| {
                super::chart_style_vertical_fill(
                    palette[pi % 6],
                    model.style_id,
                    slice_y_min,
                    slice_y_max,
                    chart_h,
                )
            });

        if need_fill_stroke {
            let sub_start = arena.mark_shape_start();
            let flags = if seam_stroke.is_some() {
                SubpathFlags::norm()
            } else {
                SubpathFlags::fill_only(SubpathShade::Norm)
            };
            let mut sb = arena.begin_subpath(flags);
            let x_out_0 = scx + r_outer * st_rad.cos();
            let y_out_0 = scy + r_outer * st_rad.sin();

            if r_inner > 1.0 {
                let x_in_1 = scx + r_inner * end_rad.cos();
                let y_in_1 = scy + r_inner * end_rad.sin();
                sb.move_to(x_out_0, y_out_0)
                    .dml_arc_to(r_outer, r_outer, cur_deg, sweep_deg)
                    .line_to(x_in_1, y_in_1)
                    .dml_arc_to(r_inner, r_inner, end_deg, -sweep_deg)
                    .close();
            } else {
                sb.move_to(scx, scy)
                    .line_to(x_out_0, y_out_0)
                    .dml_arc_to(r_outer, r_outer, cur_deg, sweep_deg)
                    .close();
            }
            sb.finish();
            let pref = arena.finish_shape(sub_start);
            prims.push(ChartPrimitive::Path {
                path_ref: pref,
                fill,
                stroke: seam_stroke,
            });
        }

        if need_text
            && (ser.flags.has(SeriesFlags::SHOW_PERCENT)
                || ser.flags.has(SeriesFlags::SHOW_VAL)
                || ser.flags.has(SeriesFlags::SHOW_CAT_NAME))
        {
            let mut parts = Vec::new();
            if ser.flags.has(SeriesFlags::SHOW_CAT_NAME) {
                if let Some(cn) = cats.get(pi) {
                    if !cn.is_empty() {
                        parts.push(display_category_label(cn).into_owned());
                    }
                }
            }
            if ser.flags.has(SeriesFlags::SHOW_VAL) {
                parts.push(format_tick_number(v, false));
            }
            if ser.flags.has(SeriesFlags::SHOW_PERCENT) {
                parts.push(format!("{:.0}%", frac * 100.0));
            }
            let lbl_text = parts.join(" ");
            let place_outside =
                ser.flags.has(SeriesFlags::DLBL_OUTSIDE_END) || (show_leaders && sweep_deg < 34.0);
            let r_lbl = if place_outside {
                r_outer * 1.18
            } else if r_inner > 1.0 {
                0.5 * (r_inner + r_outer)
            } else {
                r_outer * 0.78
            };
            let p0x = scx + r_outer * mid_rad.cos();
            let p0y = scy + r_outer * mid_rad.sin();
            let p1x = scx + (r_outer * 1.09) * mid_rad.cos();
            let p1y = scy + (r_outer * 1.09) * mid_rad.sin();
            let shelf_dx = if mid_rad.cos() >= 0.0 {
                57_150.0
            } else {
                -57_150.0
            };
            let lx = scx + r_lbl * mid_rad.cos();
            let ly = scy + r_lbl * mid_rad.sin();
            let est_w = (estimate_chart_text_width_emu(&lbl_text, 900) + 28_000.0).max(110_000.0);
            let est_h = 135_000.0;
            pie_labels.push(PieLabelJob {
                text: lbl_text,
                rect: crate::chart_layout::LabelRect {
                    x: lx - est_w * 0.5,
                    y: ly - est_h * 0.5,
                    w: est_w,
                    h: est_h,
                    anchor_x: lx,
                    anchor_y: ly,
                    needs_leader_line: false,
                },
                rim_pt: (p0x, p0y),
                elbow_pt: (p1x, p1y),
                shelf_dx,
                already_outside: place_outside,
            });
        }

        cur_deg += sweep_deg;
    }

    if need_text && !pie_labels.is_empty() {
        let mut rects: Vec<crate::chart_layout::LabelRect> =
            pie_labels.iter().map(|j| j.rect).collect();
        if rects.len() > 1 {
            let _ = crate::chart_layout::resolve_data_label_collisions(
                &mut rects,
                19_050.0,
                19_050.0,
                (chart_w - 19_050.0).max(120_000.0),
                (chart_h - 19_050.0).max(120_000.0),
                12_700.0,
                18,
            );
        }
        let leader_st = solid_chart_stroke(
            RgbColor {
                r: 140,
                g: 140,
                b: 140,
            },
            9_525,
        );
        for (job, r) in pie_labels.into_iter().zip(rects) {
            let (rcx, rcy) = r.center();
            if show_leaders && need_fill_stroke {
                if job.already_outside && !r.needs_leader_line {
                    emit_polyline_primitive(
                        prims,
                        arena,
                        &[
                            job.rim_pt,
                            job.elbow_pt,
                            (job.elbow_pt.0 + job.shelf_dx, job.elbow_pt.1),
                        ],
                        false,
                        false,
                        FillStyle::None,
                        Some(leader_st),
                    );
                } else if job.already_outside || r.needs_leader_line {
                    emit_polyline_primitive(
                        prims,
                        arena,
                        &[job.rim_pt, job.elbow_pt, (rcx, rcy)],
                        false,
                        false,
                        FillStyle::None,
                        Some(leader_st),
                    );
                }
            }
            let emit_w = (r.w + 36_000.0).max(180_000.0) as i64;
            let emit_h = (r.h + 25_000.0).max(160_000.0) as i64;
            emit_chart_label(
                prims,
                &job.text,
                [
                    (rcx as i64) - emit_w / 2,
                    (rcy as i64) - emit_h / 2,
                    emit_w,
                    emit_h,
                ],
                (900, false, dk1),
                (
                    TextAlign::Center,
                    TextAnchor::Middle,
                    TextVerticalMode::Horz,
                ),
                (text_ctx, arena, glyph_cse, explain),
            );
        }
    }
}

#[allow(clippy::too_many_arguments)]
pub(super) fn render_radar_plot(
    model: &ChartSpaceModel,
    pg: &ChartPlotGroup,
    px0: f64,
    py0: f64,
    pw: f64,
    ph: f64,
    palette: &[RgbColor; 6],
    dk1: RgbColor,
    need_fill_stroke: bool,
    need_text: bool,
    text_ctx: &mut Option<&mut TextQueryContext<'_>>,
    arena: &mut PathArena,
    glyph_cse: &mut HashMap<GlyphCacheKey, ArenaPathRef>,
    prims: &mut Vec<ChartPrimitive>,
    points_compiled: &mut usize,
    explain: &mut ExplainPlan,
) {
    let (filled, has_markers) = match pg.kind {
        PlotKind::Radar {
            filled,
            has_markers,
        } => (filled, has_markers),
        _ => (false, true),
    };
    let n_axes = pg
        .series
        .iter()
        .map(|s| model.arena.values_of(s.y_slice).len())
        .max()
        .unwrap_or(0);
    if n_axes < 3 {
        return;
    }

    let mut max_v = 1.0f64;
    for s in &pg.series {
        for &v in model.arena.values_of(s.y_slice) {
            if v > max_v {
                max_v = v;
            }
        }
    }
    let val_ax = model
        .axes
        .iter()
        .find(|a| a.flags.has(AxisFlags::IS_VALUE_AXIS));
    let raw_scale = compute_nice_scale(
        0.0,
        max_v,
        true,
        val_ax.and_then(|a| a.min).or(Some(0.0)),
        val_ax.and_then(|a| a.max),
        val_ax.and_then(|a| a.major_unit),
        false,
    );
    // Radar charts tighten outer ring to exact nice ceiling (no 5% headroom overshoot).
    let tight_max = val_ax.and_then(|a| a.max).unwrap_or_else(|| {
        let st = raw_scale.step.max(1e-9);
        ((max_v / st).ceil() * st).max(raw_scale.min + st)
    });
    let cx = px0 + pw * 0.497;
    let cy = py0 + ph * 0.560;
    let r_max = pw.min(ph) * 0.456;
    let radar_step = if val_ax.and_then(|a| a.major_unit).is_some() {
        raw_scale.step
    } else if r_max < 1_150_000.0 && ((tight_max - raw_scale.min) / raw_scale.step).round() > 3.0 {
        tight_max - raw_scale.min
    } else {
        raw_scale.step
    };
    let scale = NiceScale::linear(raw_scale.min, tight_max, radar_step.max(1e-9));

    let grid_st = solid_chart_stroke(
        RgbColor {
            r: 140,
            g: 140,
            b: 140,
        },
        9_525,
    );

    if need_fill_stroke {
        let ticks = scale.ticks();
        for &tv in &ticks {
            let rf = scale.norm(tv) * r_max;
            if rf < 2_000.0 {
                continue;
            }
            let mut ring = Vec::with_capacity(n_axes);
            for i in 0..n_axes {
                let ang = -PI * 0.5 + (2.0 * PI * (i as f64)) / (n_axes as f64);
                ring.push((cx + rf * ang.cos(), cy + rf * ang.sin()));
            }
            emit_polyline_primitive(
                prims,
                arena,
                &ring,
                false,
                true,
                FillStyle::None,
                Some(grid_st),
            );
        }
        for i in 0..n_axes {
            let ang = -PI * 0.5 + (2.0 * PI * (i as f64)) / (n_axes as f64);
            emit_line_segment_primitive(
                prims,
                arena,
                cx,
                cy,
                cx + r_max * ang.cos(),
                cy + r_max * ang.sin(),
                grid_st,
            );
        }
    }

    if need_text {
        let cats = pg
            .series
            .first()
            .map(|s| model.arena.categories_of(s.cat_slice))
            .unwrap_or(&[]);
        for i in 0..n_axes {
            let lbl = cats
                .get(i)
                .filter(|s| !s.is_empty())
                .cloned()
                .unwrap_or_else(|| format!("{}", i + 1));
            let ang = -PI * 0.5 + (2.0 * PI * (i as f64)) / (n_axes as f64);
            let rl = r_max + 135_000.0;
            let lx = cx + rl * ang.cos();
            let ly = cy + rl * ang.sin();
            emit_chart_label(
                prims,
                &lbl,
                [
                    (lx as i64) - 180_000,
                    (ly as i64) - 80_000,
                    360_000,
                    160_000,
                ],
                (900, false, dk1),
                (
                    TextAlign::Center,
                    TextAnchor::Middle,
                    TextVerticalMode::Horz,
                ),
                (text_ctx, arena, glyph_cse, explain),
            );
        }
        if val_ax.map_or(true, |a| !a.flags.has(AxisFlags::DELETED)) {
            for &tv in &scale.ticks() {
                let rf = scale.norm(tv) * r_max;
                let s = format_tick_number(tv, false);
                emit_chart_label(
                    prims,
                    &s,
                    [
                        (cx + 28_000.0) as i64,
                        (cy - rf - 65_000.0) as i64,
                        220_000,
                        130_000,
                    ],
                    (850, false, dk1),
                    (TextAlign::Left, TextAnchor::Middle, TextVerticalMode::Horz),
                    (text_ctx, arena, glyph_cse, explain),
                );
            }
        }
    }

    if need_fill_stroke {
        for (si, ser) in pg.series.iter().enumerate() {
            let clr = series_primary_color(ser, palette, si);
            let vals = model.arena.values_of(ser.y_slice);
            let mut pts = Vec::with_capacity(n_axes);
            for i in 0..n_axes {
                let v = vals.get(i).copied().unwrap_or(0.0);
                let rf = scale.norm(v) * r_max;
                let ang = -PI * 0.5 + (2.0 * PI * (i as f64)) / (n_axes as f64);
                pts.push((cx + rf * ang.cos(), cy + rf * ang.sin()));
                *points_compiled += 1;
            }
            let fill = if filled {
                FillStyle::Solid {
                    color: clr,
                    alpha: 120,
                }
            } else {
                FillStyle::None
            };
            let st = ser
                .stroke
                .unwrap_or_else(|| solid_chart_stroke(clr, 22_225));
            emit_polyline_primitive(prims, arena, &pts, false, true, fill, Some(st));

            if has_markers || ser.marker.symbol != MarkerSymbol::None {
                let mr = Emu::from_pt(ser.marker.size_pt * 0.5).0 as f64;
                for &(mx, my) in &pts {
                    emit_marker_primitive(
                        prims,
                        arena,
                        (mx, my),
                        mr,
                        (
                            if has_markers && ser.marker.symbol == MarkerSymbol::None {
                                MarkerSymbol::Auto
                            } else {
                                ser.marker.symbol
                            },
                            si + 1,
                        ),
                        ser.marker
                            .fill
                            .clone()
                            .unwrap_or_else(|| FillStyle::solid_opaque(clr)),
                        ser.marker.stroke,
                    );
                }
            }
        }
    }
}

#[allow(clippy::too_many_arguments)]
pub(super) fn render_chart_legend(
    entries: &[LegendEntry],
    pos: LegendPos,
    label_font_100pt: u32,
    wf: f64,
    hf: f64,
    plot_right_x: f64,
    has_title: bool,
    reverse_vertical: bool,
    is_rtl: bool,
    dk1: RgbColor,
    need_fill_stroke: bool,
    need_text: bool,
    text_ctx: &mut Option<&mut TextQueryContext<'_>>,
    arena: &mut PathArena,
    glyph_cse: &mut HashMap<GlyphCacheKey, ArenaPathRef>,
    prims: &mut Vec<ChartPrimitive>,
    explain: &mut ExplainPlan,
) {
    let ordered: Vec<&LegendEntry> = if reverse_vertical
        && matches!(
            pos,
            LegendPos::Right | LegendPos::Left | LegendPos::TopRight
        ) {
        entries.iter().rev().collect()
    } else {
        entries.iter().collect()
    };

    match pos {
        LegendPos::Bottom | LegendPos::Top => {
            let base_cy = if pos == LegendPos::Bottom {
                let bottom_pad = ((label_font_100pt as f64) * 112.0).clamp(106_000.0, 195_000.0);
                (hf - bottom_pad).max(hf * 0.935)
            } else if has_title {
                hf * 0.19
            } else {
                hf * 0.07
            };
            let item_gap = ((label_font_100pt as f64) * 115.0).clamp(95_000.0, 155_000.0);
            let item_content_widths: Vec<f64> = ordered
                .iter()
                .map(|e| {
                    let sw = if e.is_line { 235_000.0 } else { 105_000.0 };
                    let has_rtl_chars = e
                        .label
                        .chars()
                        .any(|c| (0x0590..=0x06FF).contains(&(c as u32)));
                    let text_w = estimate_chart_text_width_emu(&e.label, label_font_100pt)
                        * if has_rtl_chars { 1.05 } else { 1.04 };
                    sw + text_w
                })
                .collect();
            let total_row_w: f64 = item_content_widths.iter().sum::<f64>()
                + item_gap * (ordered.len().saturating_sub(1) as f64);
            let row_split = if pos == LegendPos::Bottom
                && ((ordered.len() >= 3 && total_row_w > wf * 0.88)
                    || (ordered.len() >= 6 && total_row_w > wf * 0.68))
            {
                ordered.len().div_ceil(2)
            } else {
                ordered.len()
            };
            let rows: Vec<(usize, usize)> = if row_split < ordered.len() {
                vec![(0, row_split), (row_split, ordered.len())]
            } else {
                vec![(0, ordered.len())]
            };
            let row_step = ((label_font_100pt as f64) * 160.0).max(145_000.0);

            for (ri, &(r_start, r_end)) in rows.iter().enumerate() {
                let cy = if rows.len() == 2 {
                    let bot_row_cy = (hf
                        - ((label_font_100pt as f64) * 115.0).clamp(110_000.0, 175_000.0))
                    .min(hf * 0.935);
                    bot_row_cy - row_step + (ri as f64) * row_step
                } else {
                    base_cy
                };
                let row_indices: Vec<usize> =
                    if is_rtl && rows.len() == 2 && pos == LegendPos::Bottom {
                        (r_start..r_end).rev().collect()
                    } else {
                        (r_start..r_end).collect()
                    };
                let row_w: f64 = row_indices
                    .iter()
                    .map(|&i| item_content_widths[i])
                    .sum::<f64>()
                    + item_gap * (row_indices.len().saturating_sub(1) as f64);
                let mut cur_x = ((wf - row_w) * 0.5).max(wf * 0.04);

                for idx in row_indices {
                    let e = ordered[idx];
                    let iw = item_content_widths[idx];
                    let sw_w = if e.is_line {
                        if need_fill_stroke {
                            let st = StrokeStyle {
                                color: e.color,
                                alpha: 255,
                                width: Emu(if e.is_trendline { 12_700 } else { 19_050 }),
                                dash: DashPreset::Solid,
                                head_end: ArrowEndKind::None,
                                tail_end: ArrowEndKind::None,
                            };
                            emit_line_segment_primitive(
                                prims,
                                arena,
                                cur_x,
                                cy,
                                cur_x + 210_000.0,
                                cy,
                                st,
                            );
                            if e.marker != MarkerSymbol::None {
                                emit_marker_primitive(
                                    prims,
                                    arena,
                                    (cur_x + 105_000.0, cy),
                                    33_000.0,
                                    (e.marker, e.auto_idx),
                                    FillStyle::solid_opaque(e.color),
                                    None,
                                );
                            }
                        }
                        235_000.0
                    } else if e.marker_only {
                        if need_fill_stroke {
                            emit_marker_primitive(
                                prims,
                                arena,
                                (cur_x + 42_000.0, cy),
                                36_000.0,
                                (e.marker, e.auto_idx),
                                FillStyle::solid_opaque(e.color),
                                None,
                            );
                        }
                        105_000.0
                    } else {
                        if need_fill_stroke {
                            emit_rect_primitive(
                                prims,
                                arena,
                                [cur_x, cy - 38_000.0, 76_000.0, 76_000.0],
                                FillStyle::solid_opaque(e.color),
                                None,
                            );
                        }
                        105_000.0
                    };

                    if need_text {
                        let lh = ((label_font_100pt as i64) * 180).max(160_000);
                        emit_chart_label(
                            prims,
                            &e.label,
                            [
                                (cur_x + sw_w) as i64,
                                (cy as i64) - lh / 2,
                                (iw - sw_w + item_gap).max(80_000.0) as i64,
                                lh,
                            ],
                            (label_font_100pt, false, dk1),
                            (TextAlign::Left, TextAnchor::Middle, TextVerticalMode::Horz),
                            (text_ctx, arena, glyph_cse, explain),
                        );
                    }
                    cur_x += iw + item_gap;
                }
            }
        }
        LegendPos::Right | LegendPos::Left | LegendPos::TopRight => {
            let em_emu = (label_font_100pt as f64) * 127.0;
            let lx = if pos == LegendPos::Left {
                wf * 0.025
            } else if reverse_vertical {
                let gap = if has_title { 250_000.0 } else { 268_000.0 };
                (plot_right_x + gap).clamp(wf * 0.78, wf * 0.895)
            } else {
                (plot_right_x + 205_000.0).clamp(wf * 0.78, wf * 0.885)
            };
            let row_h = (em_emu * 1.24).max(152_000.0);
            let sw_sz = (em_emu * 0.62).clamp(76_000.0, 140_000.0);
            let block_h = row_h * (ordered.len() as f64);
            let mut cur_y = if pos == LegendPos::TopRight {
                hf * 0.20
            } else {
                ((hf - block_h) * 0.50 + row_h * 0.50).max(hf * 0.14)
            };
            let leg_opt_up = ((label_font_100pt as i64) * 18).max(12_000);

            for e in ordered {
                let sw_advance = if e.is_line {
                    let line_w = (em_emu * 1.15).clamp(140_000.0, 265_000.0);
                    if need_fill_stroke {
                        let st = StrokeStyle {
                            color: e.color,
                            alpha: 255,
                            width: Emu(if e.is_trendline { 14_288 } else { 22_225 }),
                            dash: if e.is_trendline {
                                DashPreset::Dash
                            } else {
                                DashPreset::Solid
                            },
                            head_end: ArrowEndKind::None,
                            tail_end: ArrowEndKind::None,
                        };
                        emit_line_segment_primitive(
                            prims,
                            arena,
                            lx,
                            cur_y,
                            lx + line_w,
                            cur_y,
                            st,
                        );
                        if e.marker != MarkerSymbol::None {
                            emit_marker_primitive(
                                prims,
                                arena,
                                (lx + line_w * 0.5, cur_y),
                                33_000.0,
                                (e.marker, e.auto_idx),
                                FillStyle::solid_opaque(e.color),
                                None,
                            );
                        }
                    }
                    line_w + 55_000.0
                } else if e.marker_only {
                    if need_fill_stroke {
                        emit_marker_primitive(
                            prims,
                            arena,
                            (lx + sw_sz * 0.5, cur_y),
                            36_000.0,
                            (e.marker, e.auto_idx),
                            FillStyle::solid_opaque(e.color),
                            None,
                        );
                    }
                    sw_sz + 55_000.0
                } else {
                    if need_fill_stroke {
                        emit_rect_primitive(
                            prims,
                            arena,
                            [lx, cur_y - sw_sz * 0.5, sw_sz, sw_sz],
                            FillStyle::solid_opaque(e.color),
                            None,
                        );
                    }
                    sw_sz + 55_000.0
                };
                if need_text {
                    let lh = ((label_font_100pt as i64) * 185).max(180_000);
                    emit_chart_label(
                        prims,
                        &e.label,
                        [
                            (lx + sw_advance) as i64,
                            (cur_y as i64) - lh / 2 - leg_opt_up,
                            (wf * 0.24).max(180_000.0) as i64,
                            lh,
                        ],
                        (label_font_100pt, false, dk1),
                        (TextAlign::Left, TextAnchor::Middle, TextVerticalMode::Horz),
                        (text_ctx, arena, glyph_cse, explain),
                    );
                }
                cur_y += row_h;
            }
        }
    }
    let _ = Angle60k(0);
}

#[allow(clippy::too_many_arguments)]
pub(super) fn render_treemap_or_funnel(
    model: &ChartSpaceModel,
    pg: &ChartPlotGroup,
    px0: f64,
    py0: f64,
    pw: f64,
    ph: f64,
    palette: &[RgbColor; 6],
    dk1: RgbColor,
    lt1: RgbColor,
    need_fill_stroke: bool,
    need_text: bool,
    text_ctx: &mut Option<&mut TextQueryContext<'_>>,
    arena: &mut PathArena,
    glyph_cse: &mut HashMap<GlyphCacheKey, ArenaPathRef>,
    prims: &mut Vec<ChartPrimitive>,
    points_compiled: &mut usize,
    explain: &mut ExplainPlan,
) {
    let ser = match pg.series.first() {
        Some(s) => s,
        None => return,
    };
    let yv = model.arena.values_of(ser.y_slice);
    let cats = model.arena.categories_of(ser.cat_slice);
    if yv.is_empty() {
        return;
    }

    if matches!(pg.kind, PlotKind::Funnel) {
        let max_v = yv
            .iter()
            .copied()
            .fold(0.0f64, |a, b| a.max(b.abs()))
            .max(1e-9);
        let n = yv.len();
        let row_h = ph / (n as f64);
        let cat_col_w = (pw * 0.22).min(680_000.0);
        let bar_area_x = px0 + cat_col_w;
        let bar_area_w = (pw - cat_col_w).max(120_000.0);
        let mid_x = bar_area_x + bar_area_w * 0.5;
        let sep_st = solid_chart_stroke(lt1, 12_700);
        for (i, &v) in yv.iter().enumerate() {
            *points_compiled += 1;
            let top_frac = (v.abs() / max_v).clamp(0.06, 1.0);
            let bot_frac = if i + 1 < n {
                (yv[i + 1].abs() / max_v).clamp(0.06, 1.0)
            } else {
                top_frac
            };
            let top_w = bar_area_w * top_frac;
            let bot_w = bar_area_w * bot_frac;
            let by = py0 + (i as f64) * row_h + row_h * 0.03;
            let bh = (row_h * 0.94).max(19_050.0);
            let stage_clr = palette[i % 6];
            if need_fill_stroke {
                let trap = [
                    (mid_x - top_w * 0.5, by),
                    (mid_x + top_w * 0.5, by),
                    (mid_x + bot_w * 0.5, by + bh),
                    (mid_x - bot_w * 0.5, by + bh),
                ];
                emit_polyline_primitive(
                    prims,
                    arena,
                    &trap,
                    false,
                    true,
                    FillStyle::solid_opaque(stage_clr),
                    Some(sep_st),
                );
            }
            if need_text {
                if let Some(cat) = cats.get(i).filter(|s| !s.is_empty()) {
                    emit_chart_label(
                        prims,
                        cat,
                        [
                            px0 as i64,
                            by as i64,
                            (cat_col_w - 38_100.0).max(76_200.0) as i64,
                            bh as i64,
                        ],
                        (900, false, dk1),
                        (TextAlign::Right, TextAnchor::Middle, TextVerticalMode::Horz),
                        (text_ctx, arena, glyph_cse, explain),
                    );
                }
                let vs = format_tick_number(v, false);
                let est_w = (estimate_chart_text_width_emu(&vs, 900) + 52_000.0).max(90_000.0);
                let min_w = top_w.min(bot_w);
                if min_w >= est_w {
                    let fg = contrast_text_on_fill(stage_clr, dk1, lt1);
                    emit_chart_label(
                        prims,
                        &vs,
                        [
                            (mid_x - min_w * 0.5) as i64,
                            by as i64,
                            min_w as i64,
                            bh as i64,
                        ],
                        (900, true, fg),
                        (
                            TextAlign::Center,
                            TextAnchor::Middle,
                            TextVerticalMode::Horz,
                        ),
                        (text_ctx, arena, glyph_cse, explain),
                    );
                } else {
                    let lbl_w = est_w.min(bar_area_w);
                    let lx = (mid_x + top_w.max(bot_w) * 0.5 + 24_000.0)
                        .min(bar_area_x + bar_area_w - lbl_w)
                        .max(bar_area_x);
                    emit_chart_label(
                        prims,
                        &vs,
                        [lx as i64, by as i64, lbl_w as i64, bh as i64],
                        (900, true, dk1),
                        (
                            TextAlign::Center,
                            TextAnchor::Middle,
                            TextVerticalMode::Horz,
                        ),
                        (text_ctx, arena, glyph_cse, explain),
                    );
                }
            }
        }
        return;
    }

    let is_hierarchical = cats.iter().any(|c| c.contains(" / "));
    let border_st = solid_chart_stroke(lt1, 19_050);
    if is_hierarchical {
        type TreemapGroup = (String, Vec<(usize, String, f64)>);
        let mut groups: Vec<TreemapGroup> = Vec::new();
        for (i, &v) in yv.iter().enumerate() {
            if v <= 0.0 || !v.is_finite() {
                continue;
            }
            let raw = cats
                .get(i)
                .filter(|s| !s.is_empty())
                .map(|s| s.as_str())
                .unwrap_or("");
            let (parent, child) = match raw.split_once(" / ") {
                Some((p, c)) => (p.trim(), c.trim()),
                None => (if raw.is_empty() { "Other" } else { raw }, raw),
            };
            if let Some((_, list)) = groups.iter_mut().find(|(g, _)| g == parent) {
                list.push((i, child.to_string(), v));
            } else {
                groups.push((parent.to_string(), vec![(i, child.to_string(), v)]));
            }
        }
        let group_totals: Vec<f64> = groups
            .iter()
            .map(|(_, ch)| ch.iter().map(|c| c.2).sum::<f64>())
            .collect();
        let group_tiles =
            crate::chart_layout::compute_squarified_treemap(&group_totals, px0, py0, pw, ph);
        let child_border_st = solid_chart_stroke(lt1, 12_700);
        for gtile in group_tiles {
            let (ref parent_name, ref children) = groups[gtile.index];
            let base_clr = palette[gtile.index % 6];
            let frame_clr = base_clr.apply_shade(84_000);
            if need_fill_stroke {
                emit_rect_primitive(
                    prims,
                    arena,
                    [gtile.x, gtile.y, gtile.w, gtile.h],
                    FillStyle::solid_opaque(frame_clr),
                    Some(border_st),
                );
            }
            let header_h = if gtile.h > 280_000.0 && gtile.w > 220_000.0 {
                (gtile.h * 0.16).clamp(135_000.0, 220_000.0)
            } else {
                0.0
            };
            if need_text && header_h > 0.0 {
                let h_fg = contrast_text_on_fill(frame_clr, dk1, lt1);
                emit_chart_label(
                    prims,
                    parent_name,
                    [
                        (gtile.x + 32_000.0) as i64,
                        (gtile.y + 12_000.0) as i64,
                        (gtile.w - 64_000.0).max(80_000.0) as i64,
                        (header_h - 16_000.0).max(80_000.0) as i64,
                    ],
                    (850, true, h_fg),
                    (TextAlign::Left, TextAnchor::Middle, TextVerticalMode::Horz),
                    (text_ctx, arena, glyph_cse, explain),
                );
            }
            let pad = 22_000.0f64.min(gtile.w * 0.04).min(gtile.h * 0.04);
            let cx = gtile.x + pad;
            let cy = gtile.y + header_h + pad * 0.5;
            let cw = (gtile.w - 2.0 * pad).max(1.0);
            let ch = (gtile.h - header_h - 1.5 * pad).max(1.0);
            let child_vals: Vec<f64> = children.iter().map(|c| c.2).collect();
            let ctiles =
                crate::chart_layout::compute_squarified_treemap(&child_vals, cx, cy, cw, ch);
            for ctile in ctiles {
                let (orig_idx, ref child_lbl, val) = children[ctile.index];
                *points_compiled += 1;
                let tint_pct = (96_000 - ((ctile.index % 4) as i32) * 14_000).clamp(50_000, 96_000);
                let child_clr = base_clr.apply_tint(tint_pct);
                if need_fill_stroke {
                    emit_rect_primitive(
                        prims,
                        arena,
                        [ctile.x, ctile.y, ctile.w, ctile.h],
                        FillStyle::solid_opaque(child_clr),
                        Some(child_border_st),
                    );
                }
                if need_text && ctile.w > 180_000.0 && ctile.h > 130_000.0 {
                    let lbl_name = if child_lbl.is_empty() {
                        format!("{}", orig_idx + 1)
                    } else {
                        child_lbl.clone()
                    };
                    let lbl = format!("{} ({})", lbl_name, format_tick_number(val, false));
                    let c_fg = contrast_text_on_fill(child_clr, dk1, lt1);
                    emit_chart_label(
                        prims,
                        &lbl,
                        [
                            (ctile.x + 28_575.0) as i64,
                            (ctile.y + 22_000.0) as i64,
                            (ctile.w - 57_150.0).max(60_000.0) as i64,
                            (ctile.h - 44_000.0).max(60_000.0) as i64,
                        ],
                        (800, false, c_fg),
                        (TextAlign::Left, TextAnchor::Top, TextVerticalMode::Horz),
                        (text_ctx, arena, glyph_cse, explain),
                    );
                }
            }
        }
        return;
    }

    let tiles = crate::chart_layout::compute_squarified_treemap(yv, px0, py0, pw, ph);
    for tile in tiles {
        let orig_idx = tile.index;
        let (rx, ry, rw, rh) = (tile.x, tile.y, tile.w, tile.h);
        *points_compiled += 1;
        if need_fill_stroke {
            emit_rect_primitive(
                prims,
                arena,
                [rx, ry, rw, rh],
                FillStyle::solid_opaque(palette[orig_idx % 6]),
                Some(border_st),
            );
        }
        if need_text && rw > 220_000.0 && rh > 160_000.0 {
            let cat = cats
                .get(orig_idx)
                .filter(|s| !s.is_empty())
                .cloned()
                .unwrap_or_else(|| format!("{}", orig_idx + 1));
            let lbl = format!("{} ({})", cat, format_tick_number(yv[orig_idx], false));
            emit_chart_label(
                prims,
                &lbl,
                [
                    (rx + 38_100.0) as i64,
                    (ry + 28_575.0) as i64,
                    (rw - 76_200.0) as i64,
                    (rh - 57_150.0) as i64,
                ],
                (900, true, lt1),
                (TextAlign::Left, TextAnchor::Top, TextVerticalMode::Horz),
                (text_ctx, arena, glyph_cse, explain),
            );
        }
    }
}

#[allow(clippy::too_many_arguments)]
pub(super) fn render_sunburst_chart(
    model: &ChartSpaceModel,
    pg: &ChartPlotGroup,
    px0: f64,
    py0: f64,
    pw: f64,
    ph: f64,
    palette: &[RgbColor; 6],
    dk1: RgbColor,
    lt1: RgbColor,
    need_fill_stroke: bool,
    need_text: bool,
    text_ctx: &mut Option<&mut TextQueryContext<'_>>,
    arena: &mut PathArena,
    glyph_cse: &mut HashMap<GlyphCacheKey, ArenaPathRef>,
    prims: &mut Vec<ChartPrimitive>,
    points_compiled: &mut usize,
    explain: &mut ExplainPlan,
) {
    let Some(ser) = pg.series.first() else {
        return;
    };
    let yv = model.arena.values_of(ser.y_slice);
    let cats = model.arena.categories_of(ser.cat_slice);
    if yv.is_empty() {
        return;
    }

    // Build hierarchical SunburstNode tree from `"Parent / Child"` category paths (or flat leaves).
    let mut roots: Vec<crate::chart_layout::SunburstNode> = Vec::new();
    for (i, &v) in yv.iter().enumerate() {
        if v <= 0.0 || !v.is_finite() {
            continue;
        }
        let raw_cat = cats
            .get(i)
            .filter(|s| !s.is_empty())
            .cloned()
            .unwrap_or_else(|| format!("Item {}", i + 1));
        let parts: Vec<&str> = raw_cat
            .split(" / ")
            .map(|s| s.trim())
            .filter(|s| !s.is_empty())
            .collect();
        if parts.len() <= 1 {
            roots.push(crate::chart_layout::SunburstNode {
                label: raw_cat,
                value: v,
                children: Vec::new(),
            });
        } else {
            fn insert_path(
                nodes: &mut Vec<crate::chart_layout::SunburstNode>,
                parts: &[&str],
                val: f64,
            ) {
                if parts.len() == 1 {
                    nodes.push(crate::chart_layout::SunburstNode {
                        label: parts[0].to_string(),
                        value: val,
                        children: Vec::new(),
                    });
                    return;
                }
                let head = parts[0];
                if let Some(existing) = nodes.iter_mut().find(|n| n.label == head) {
                    insert_path(&mut existing.children, &parts[1..], val);
                } else {
                    let mut child_vec = Vec::new();
                    insert_path(&mut child_vec, &parts[1..], val);
                    nodes.push(crate::chart_layout::SunburstNode {
                        label: head.to_string(),
                        value: 0.0,
                        children: child_vec,
                    });
                }
            }
            insert_path(&mut roots, &parts, v);
        }
    }

    let cx = px0 + pw * 0.497;
    let cy = py0 + ph * 0.5;
    let max_r = (pw.min(ph) * 0.46).max(63_500.0);
    let arcs = crate::chart_layout::compute_sunburst_arcs(&roots, max_r);
    let border_st = solid_chart_stroke(lt1, 15_875);

    let mut root_color_idx = 0usize;
    let mut last_top_end = f64::NEG_INFINITY;
    for arc in &arcs {
        *points_compiled += 1;
        if arc.depth == 0 {
            if arc.start_rad >= last_top_end - 1e-6 && last_top_end.is_finite() {
                root_color_idx += 1;
            }
            last_top_end = arc.end_rad;
        }
        let base_clr = palette[root_color_idx % 6];
        let fill_clr = if arc.depth == 0 {
            base_clr
        } else {
            let tint = (100_000 - (arc.depth as i32 * 18_000)).clamp(35_000, 100_000);
            base_clr.apply_tint(tint)
        };
        let sweep = (arc.end_rad - arc.start_rad).max(0.01);
        let segs = ((sweep / 0.14).ceil() as usize).clamp(4, 48);
        if need_fill_stroke {
            let sub_start = arena.mark_shape_start();
            let mut sb = arena.begin_subpath(SubpathFlags::norm());
            for s in 0..=segs {
                let ang = arc.start_rad + sweep * ((s as f64) / (segs as f64));
                let x = cx + arc.outer_r * ang.cos();
                let y = cy + arc.outer_r * ang.sin();
                if s == 0 {
                    sb.move_to(x, y);
                } else {
                    sb.line_to(x, y);
                }
            }
            for s in (0..=segs).rev() {
                let ang = arc.start_rad + sweep * ((s as f64) / (segs as f64));
                let x = cx + arc.inner_r * ang.cos();
                let y = cy + arc.inner_r * ang.sin();
                sb.line_to(x, y);
            }
            sb.close();
            sb.finish();
            let pref = arena.finish_shape(sub_start);
            prims.push(ChartPrimitive::Path {
                path_ref: pref,
                fill: FillStyle::solid_opaque(fill_clr),
                stroke: Some(border_st),
            });
        }
        let ring_thick = arc.outer_r - arc.inner_r;
        if need_text && sweep > 0.14 && ring_thick > 70_000.0 {
            let mid_ang = 0.5 * (arc.start_rad + arc.end_rad);
            let mid_r = 0.5 * (arc.inner_r + arc.outer_r);
            let arc_w = (mid_r * sweep * 0.88).min(950_000.0);
            if let Some((compact_lbl, font_100pt)) = compact_arc_label(&arc.label, arc_w) {
                let lx = cx + mid_r * mid_ang.cos();
                let ly = cy + mid_r * mid_ang.sin();
                let box_w = arc_w.max(75_000.0);
                let box_h = (ring_thick * 0.72).clamp(65_000.0, 260_000.0);
                let fg = contrast_text_on_fill(fill_clr, dk1, lt1);
                emit_chart_label(
                    prims,
                    &compact_lbl,
                    [
                        (lx - box_w * 0.5) as i64,
                        (ly - box_h * 0.5) as i64,
                        box_w as i64,
                        box_h as i64,
                    ],
                    (font_100pt, arc.depth == 0, fg),
                    (
                        TextAlign::Center,
                        TextAnchor::Middle,
                        TextVerticalMode::Horz,
                    ),
                    (text_ctx, arena, glyph_cse, explain),
                );
            }
        }
    }
}

#[allow(clippy::too_many_arguments)]
pub(super) fn render_box_whisker_chart(
    model: &ChartSpaceModel,
    pg: &ChartPlotGroup,
    px0: f64,
    py0: f64,
    pw: f64,
    ph: f64,
    label_font_100pt: u32,
    palette: &[RgbColor; 6],
    dk1: RgbColor,
    need_fill_stroke: bool,
    need_text: bool,
    text_ctx: &mut Option<&mut TextQueryContext<'_>>,
    arena: &mut PathArena,
    glyph_cse: &mut HashMap<GlyphCacheKey, ArenaPathRef>,
    prims: &mut Vec<ChartPrimitive>,
    points_compiled: &mut usize,
    explain: &mut ExplainPlan,
) {
    // Group samples by category (if repeated categories exist in single series) or per series.
    let mut groups: Vec<(String, Vec<f64>, RgbColor)> = Vec::new();
    if pg.series.len() == 1 {
        let ser = &pg.series[0];
        let cats = model.arena.categories_of(ser.cat_slice);
        let yv = model.arena.values_of(ser.y_slice);
        let mut by_cat: Vec<(String, Vec<f64>)> = Vec::new();
        for (i, &v) in yv.iter().enumerate() {
            if !v.is_finite() {
                continue;
            }
            let key = cats
                .get(i)
                .filter(|s| !s.is_empty())
                .cloned()
                .unwrap_or_else(|| ser.name.clone());
            if let Some((_, bucket)) = by_cat.iter_mut().find(|(k, _)| k == &key) {
                bucket.push(v);
            } else {
                by_cat.push((key, vec![v]));
            }
        }
        let has_grouped_cats = by_cat.len() < yv.len() && by_cat.iter().any(|(_, b)| b.len() >= 2);
        if has_grouped_cats {
            for (gi, (label, vals)) in by_cat.into_iter().enumerate() {
                groups.push((label, vals, palette[gi % 6]));
            }
        } else {
            let all_vals: Vec<f64> = yv.iter().copied().filter(|v| v.is_finite()).collect();
            groups.push((
                ser.name.clone(),
                all_vals,
                series_primary_color(ser, palette, 0),
            ));
        }
    } else {
        for (si, ser) in pg.series.iter().enumerate() {
            let vals: Vec<f64> = model
                .arena
                .values_of(ser.y_slice)
                .iter()
                .copied()
                .filter(|v| v.is_finite())
                .collect();
            groups.push((
                ser.name.clone(),
                vals,
                series_primary_color(ser, palette, si),
            ));
        }
    }

    let stats_list: Vec<(
        String,
        Vec<f64>,
        crate::chart_layout::BoxWhiskerStats,
        RgbColor,
    )> = groups
        .into_iter()
        .filter_map(|(lbl, vals, clr)| {
            crate::chart_layout::compute_box_whisker_stats(&vals).map(|st| (lbl, vals, st, clr))
        })
        .collect();
    if stats_list.is_empty() {
        return;
    }
    let show_mean_line = pg.drop_lines.is_some();
    let show_inner_points = pg
        .series
        .iter()
        .any(|s| s.marker.symbol != MarkerSymbol::None);

    let mut dmin = f64::INFINITY;
    let mut dmax = f64::NEG_INFINITY;
    for (_, _, st, _) in &stats_list {
        dmin = dmin.min(st.whisker_low);
        dmax = dmax.max(st.whisker_high);
        for &o in &st.outliers {
            dmin = dmin.min(o);
            dmax = dmax.max(o);
        }
    }
    let y_scale = compute_nice_scale(dmin, dmax, false, None, None, None, true);
    let inner_x = px0 + (pw * 0.08).max(160_000.0);
    let inner_w = (pw - (inner_x - px0)).max(150_000.0);
    let inner_h = (ph * 0.86).max(150_000.0);
    let to_y = |v: f64| py0 + inner_h * (1.0 - y_scale.norm(v));
    emit_horizontal_value_grid(
        prims,
        &y_scale,
        [px0, py0, inner_x, inner_w, inner_h],
        label_font_100pt,
        dk1,
        need_fill_stroke,
        need_text,
        (text_ctx, arena, glyph_cse, explain),
    );

    let n = stats_list.len();
    let slot_w = inner_w / (n as f64);
    let box_w = (slot_w * 0.48).clamp(90_000.0, 900_000.0);
    let cap_w = box_w * 0.55;
    let mut mean_points: Vec<(f64, f64)> = Vec::with_capacity(n);

    for (i, (label, raw_vals, st, clr)) in stats_list.iter().enumerate() {
        *points_compiled += 1 + st.outliers.len();
        let cx = inner_x + ((i as f64) + 0.5) * slot_w;
        let y_q1 = to_y(st.q1);
        let y_q3 = to_y(st.q3);
        let y_med = to_y(st.median);
        let y_mean = to_y(st.mean);
        let y_wlo = to_y(st.whisker_low);
        let y_whi = to_y(st.whisker_high);
        mean_points.push((cx, y_mean));
        let dark_stroke = solid_chart_stroke(
            RgbColor {
                r: (clr.r / 2).max(20),
                g: (clr.g / 2).max(20),
                b: (clr.b / 2).max(20),
            },
            19_050,
        );
        if need_fill_stroke {
            // Vertical whisker stems + horizontal caps
            emit_line_segment_primitive(prims, arena, cx, y_whi, cx, y_q3, dark_stroke);
            emit_line_segment_primitive(prims, arena, cx, y_q1, cx, y_wlo, dark_stroke);
            emit_line_segment_primitive(
                prims,
                arena,
                cx - cap_w * 0.5,
                y_whi,
                cx + cap_w * 0.5,
                y_whi,
                dark_stroke,
            );
            emit_line_segment_primitive(
                prims,
                arena,
                cx - cap_w * 0.5,
                y_wlo,
                cx + cap_w * 0.5,
                y_wlo,
                dark_stroke,
            );
            // IQR box [Q3..Q1]
            let bx_top = y_q3.min(y_q1);
            let bx_h = (y_q1 - y_q3).abs().max(19_050.0);
            emit_rect_primitive(
                prims,
                arena,
                [cx - box_w * 0.5, bx_top, box_w, bx_h],
                FillStyle::Solid {
                    color: *clr,
                    alpha: 215,
                },
                Some(dark_stroke),
            );
            // Median horizontal divider
            emit_line_segment_primitive(
                prims,
                arena,
                cx - box_w * 0.5,
                y_med,
                cx + box_w * 0.5,
                y_med,
                dark_stroke,
            );
            // Mean cross marker
            let mr = (box_w * 0.14).clamp(25_400.0, 63_500.0);
            emit_line_segment_primitive(
                prims,
                arena,
                cx - mr,
                y_mean - mr,
                cx + mr,
                y_mean + mr,
                dark_stroke,
            );
            emit_line_segment_primitive(
                prims,
                arena,
                cx - mr,
                y_mean + mr,
                cx + mr,
                y_mean - mr,
                dark_stroke,
            );
            // Outlier circle markers
            for &ov in &st.outliers {
                emit_marker_primitive(
                    prims,
                    arena,
                    (cx, to_y(ov)),
                    mr * 0.85,
                    (MarkerSymbol::Circle, i),
                    FillStyle::solid_opaque(*clr),
                    Some(dark_stroke),
                );
            }
            if show_inner_points {
                let inner_r = (mr * 0.55).max(16_000.0);
                for (vi, &rv) in raw_vals.iter().enumerate() {
                    if rv >= st.whisker_low && rv <= st.whisker_high {
                        let jitter = (((vi % 5) as f64) - 2.0) * (box_w * 0.11);
                        emit_marker_primitive(
                            prims,
                            arena,
                            (cx + jitter, to_y(rv)),
                            inner_r,
                            (MarkerSymbol::Circle, i),
                            FillStyle::solid_opaque(RgbColor::WHITE),
                            Some(dark_stroke),
                        );
                    }
                }
            }
        }
        if need_text {
            emit_chart_label(
                prims,
                label,
                [
                    (inner_x + (i as f64) * slot_w) as i64,
                    (py0 + inner_h + 25_400.0) as i64,
                    slot_w as i64,
                    (ph - inner_h - 25_400.0).max(120_000.0) as i64,
                ],
                (label_font_100pt, false, dk1),
                (TextAlign::Center, TextAnchor::Top, TextVerticalMode::Horz),
                (text_ctx, arena, glyph_cse, explain),
            );
        }
    }

    if show_mean_line && need_fill_stroke && mean_points.len() >= 2 {
        let mean_st = pg.drop_lines.unwrap_or_else(|| {
            solid_chart_stroke(
                RgbColor {
                    r: 64,
                    g: 64,
                    b: 64,
                },
                15_875,
            )
        });
        emit_polyline_primitive(
            prims,
            arena,
            &mean_points,
            false,
            false,
            FillStyle::None,
            Some(mean_st),
        );
    }
}

#[allow(clippy::too_many_arguments)]
pub(super) fn render_histogram_chart(
    model: &ChartSpaceModel,
    pg: &ChartPlotGroup,
    explicit_bins: Option<u16>,
    px0: f64,
    py0: f64,
    pw: f64,
    ph: f64,
    label_font_100pt: u32,
    palette: &[RgbColor; 6],
    dk1: RgbColor,
    need_fill_stroke: bool,
    need_text: bool,
    text_ctx: &mut Option<&mut TextQueryContext<'_>>,
    arena: &mut PathArena,
    glyph_cse: &mut HashMap<GlyphCacheKey, ArenaPathRef>,
    prims: &mut Vec<ChartPrimitive>,
    points_compiled: &mut usize,
    explain: &mut ExplainPlan,
) {
    let Some(ser) = pg.series.first() else {
        return;
    };
    let vals: Vec<f64> = model
        .arena
        .values_of(ser.y_slice)
        .iter()
        .copied()
        .filter(|v| v.is_finite())
        .collect();
    if vals.is_empty() {
        return;
    }

    const MAX_HIST_BINS: usize = 64;
    let vmin = vals.iter().copied().fold(f64::INFINITY, f64::min);
    let vmax = vals.iter().copied().fold(f64::NEG_INFINITY, f64::max);
    let span = (vmax - vmin).max(1e-6);
    let explicit_bin_size = model
        .axes
        .iter()
        .find(|a| !a.flags.has(AxisFlags::IS_VALUE_AXIS) && matches!(a.pos, AxisPos::Bottom))
        .and_then(|a| a.major_unit)
        .filter(|&s| s.is_finite() && s > 0.0);
    let (n_bins, bin_w) = if let Some(bs) = explicit_bin_size {
        let raw_n = (span / bs).ceil();
        let clamped_n = if raw_n.is_finite() && raw_n >= 1.0 {
            (raw_n as usize).clamp(1, MAX_HIST_BINS)
        } else {
            MAX_HIST_BINS
        };
        let eff_w = if clamped_n == MAX_HIST_BINS && raw_n > (MAX_HIST_BINS as f64) {
            span / (MAX_HIST_BINS as f64)
        } else {
            bs
        };
        (clamped_n, eff_w)
    } else {
        let nb = explicit_bins
            .map(|b| (b as usize).clamp(2, 32))
            .unwrap_or_else(|| {
                // Sturges rule: ceil(log2(n)) + 1, clamped to 3..=12
                (((vals.len() as f64).log2().ceil() as usize) + 1).clamp(3, 12)
            });
        (nb, span / (nb as f64))
    };
    let mut counts = vec![0usize; n_bins];
    for &v in &vals {
        let mut bi = ((v - vmin) / bin_w).floor() as isize;
        if bi < 0 {
            bi = 0;
        }
        if bi as usize >= n_bins {
            bi = (n_bins - 1) as isize;
        }
        counts[bi as usize] += 1;
    }

    let has_pareto = model
        .plots
        .iter()
        .any(|p| matches!(p.kind, PlotKind::Line { .. }));
    let mut bins: Vec<(usize, f64, f64)> = counts
        .into_iter()
        .enumerate()
        .map(|(bi, cnt)| {
            let lo = vmin + (bi as f64) * bin_w;
            (cnt, lo, lo + bin_w)
        })
        .collect();
    if has_pareto {
        bins.sort_by_key(|a| std::cmp::Reverse(a.0));
    }

    let max_cnt = bins.iter().map(|b| b.0).max().unwrap_or(1) as f64;
    let total_cnt = (bins.iter().map(|b| b.0).sum::<usize>().max(1)) as f64;
    let y_scale = compute_nice_scale(0.0, max_cnt, true, Some(0.0), None, None, false);
    let inner_x = px0 + (pw * 0.08).max(160_000.0);
    let right_pad = if has_pareto {
        (pw * 0.11).max(220_000.0)
    } else {
        0.0
    };
    let inner_w = (pw - (inner_x - px0) - right_pad).max(150_000.0);
    let inner_h = (ph * 0.84).max(150_000.0);
    let to_y = |v: f64| py0 + inner_h * (1.0 - y_scale.norm(v));
    emit_horizontal_value_grid(
        prims,
        &y_scale,
        [px0, py0, inner_x, inner_w, inner_h],
        label_font_100pt,
        dk1,
        need_fill_stroke,
        need_text,
        (text_ctx, arena, glyph_cse, explain),
    );

    let bar_clr = series_primary_color(ser, palette, 0);
    let bar_border = solid_chart_stroke(RgbColor::WHITE, 12_700);
    let col_w = inner_w / (n_bins as f64);
    let y0_px = to_y(0.0);
    let stride =
        crate::chart_layout::compute_adaptive_tick_stride(n_bins, inner_w, 10, label_font_100pt);
    let mut pareto_pts: Vec<(f64, f64)> = Vec::with_capacity(if has_pareto { n_bins } else { 0 });
    let mut cum_cnt = 0usize;

    for (bi, &(cnt, lo, hi)) in bins.iter().enumerate() {
        *points_compiled += 1;
        let bx = inner_x + (bi as f64) * col_w;
        let by = to_y(cnt as f64);
        let bh = (y0_px - by).max(0.0);
        if need_fill_stroke && bh > 1.0 {
            emit_rect_primitive(
                prims,
                arena,
                [bx, by, col_w, bh],
                FillStyle::solid_opaque(bar_clr),
                Some(bar_border),
            );
        }
        if has_pareto {
            cum_cnt += cnt;
            let pct = (cum_cnt as f64) / total_cnt;
            pareto_pts.push((bx + col_w * 0.5, py0 + inner_h * (1.0 - pct)));
        }
        if need_text && (bi % stride == 0) {
            let lbl = format!(
                "[{}, {}]",
                format_tick_number(lo, false),
                format_tick_number(hi, false)
            );
            emit_chart_label(
                prims,
                &lbl,
                [
                    bx as i64,
                    (py0 + inner_h + 25_400.0) as i64,
                    (col_w * (stride as f64)) as i64,
                    (ph - inner_h - 25_400.0).max(120_000.0) as i64,
                ],
                ((label_font_100pt * 85) / 100, false, dk1),
                (TextAlign::Center, TextAnchor::Top, TextVerticalMode::Horz),
                (text_ctx, arena, glyph_cse, explain),
            );
        }
    }

    if has_pareto {
        let axis_st = solid_chart_stroke(
            RgbColor {
                r: 136,
                g: 136,
                b: 136,
            },
            9_525,
        );
        let rx = inner_x + inner_w;
        if need_fill_stroke {
            emit_line_segment_primitive(prims, arena, rx, py0, rx, py0 + inner_h, axis_st);
        }
        for step in 0..=4 {
            let pct = (step * 25) as f64;
            let ty = py0 + inner_h * (1.0 - pct / 100.0);
            if need_fill_stroke {
                emit_line_segment_primitive(prims, arena, rx, ty, rx + 28_000.0, ty, axis_st);
            }
            if need_text {
                emit_chart_label(
                    prims,
                    &format!("{}%", step * 25),
                    [
                        (rx + 36_000.0) as i64,
                        (ty - 75_000.0) as i64,
                        (right_pad - 36_000.0).max(100_000.0) as i64,
                        150_000,
                    ],
                    ((label_font_100pt * 85) / 100, false, dk1),
                    (TextAlign::Left, TextAnchor::Middle, TextVerticalMode::Horz),
                    (text_ctx, arena, glyph_cse, explain),
                );
            }
        }
        if need_fill_stroke && !pareto_pts.is_empty() {
            let p_clr = palette[1];
            let p_st = solid_chart_stroke(p_clr, 22_225);
            if pareto_pts.len() >= 2 {
                emit_polyline_primitive(
                    prims,
                    arena,
                    &pareto_pts,
                    false,
                    false,
                    FillStyle::None,
                    Some(p_st),
                );
            }
            for &pt in &pareto_pts {
                emit_marker_primitive(
                    prims,
                    arena,
                    pt,
                    28_575.0,
                    (MarkerSymbol::Circle, 1),
                    FillStyle::solid_opaque(p_clr),
                    None,
                );
            }
        }
    }
}

#[inline]
fn solid_chart_stroke(color: RgbColor, width_emu: i64) -> StrokeStyle {
    StrokeStyle {
        color,
        alpha: 255,
        width: Emu(width_emu),
        dash: DashPreset::Solid,
        head_end: ArrowEndKind::None,
        tail_end: ArrowEndKind::None,
    }
}

#[allow(clippy::too_many_arguments)]
fn emit_horizontal_value_grid(
    prims: &mut Vec<ChartPrimitive>,
    y_scale: &NiceScale,
    geom: [f64; 5],
    label_font_100pt: u32,
    dk1: RgbColor,
    need_fill_stroke: bool,
    need_text: bool,
    render_ctx: (
        &mut Option<&mut TextQueryContext<'_>>,
        &mut PathArena,
        &mut HashMap<GlyphCacheKey, ArenaPathRef>,
        &mut ExplainPlan,
    ),
) {
    let [px0, py0, inner_x, inner_w, inner_h] = geom;
    let (text_ctx, arena, glyph_cse, explain) = render_ctx;
    let grid_st = solid_chart_stroke(
        RgbColor {
            r: 217,
            g: 217,
            b: 217,
        },
        9_525,
    );
    for tick in y_scale.ticks() {
        let ty = py0 + inner_h * (1.0 - y_scale.norm(tick));
        if need_fill_stroke {
            emit_line_segment_primitive(prims, arena, inner_x, ty, inner_x + inner_w, ty, grid_st);
        }
        if need_text {
            let lbl = format_tick_number(tick, false);
            emit_chart_label(
                prims,
                &lbl,
                [
                    px0 as i64,
                    (ty - 80_000.0) as i64,
                    (inner_x - px0 - 25_400.0).max(60_000.0) as i64,
                    160_000,
                ],
                (label_font_100pt, false, dk1),
                (TextAlign::Right, TextAnchor::Middle, TextVerticalMode::Horz),
                (text_ctx, arena, glyph_cse, explain),
            );
        }
    }
}
