use crate::chart_compile::{
    chart_style_top_color, chart_style_vertical_fill, display_category_label, emit_chart_label,
    emit_line_segment_primitive, emit_polyline_primitive, emit_rect_primitive,
    estimate_chart_text_width_emu, format_tick_number, is_gradient_chart_style,
    series_primary_color, ChartPrimitive, NiceScale,
};
use crate::chart_layout::{resolve_data_label_collisions, LabelRect};
use crate::{ExplainPlan, TextQueryContext};
use pptx5_geom::{ArenaPathRef, PathArena};
use pptx5_layout::GlyphCacheKey;
use pptx5_model::{
    ArrowEndKind, AxisFlags, Bar3DShape, BarGrouping, ChartPlotGroup, ChartSpaceModel, DashPreset,
    Emu, FillStyle, NumFmtFormatter, OfPieKind, OfPieSplitType, RgbColor, SeriesFlags, StrokeStyle,
    TextAlign, TextAnchor, TextVerticalMode, View3DSpec,
};
use std::collections::HashMap;
use std::f64::consts::PI;

#[inline]
pub(crate) fn shade_rgb(c: RgbColor, factor: f64) -> RgbColor {
    let clamp_u8 = |v: f64| -> u8 { v.round().clamp(0.0, 255.0) as u8 };
    if factor <= 1.0 {
        RgbColor {
            r: clamp_u8((c.r as f64) * factor),
            g: clamp_u8((c.g as f64) * factor),
            b: clamp_u8((c.b as f64) * factor),
        }
    } else {
        let lift = (factor - 1.0).clamp(0.0, 1.0);
        RgbColor {
            r: clamp_u8((c.r as f64) + (255.0 - (c.r as f64)) * lift),
            g: clamp_u8((c.g as f64) + (255.0 - (c.g as f64)) * lift),
            b: clamp_u8((c.b as f64) + (255.0 - (c.b as f64)) * lift),
        }
    }
}

#[derive(Debug, Clone, Copy)]
pub struct ChartIsometricProjector {
    pub dx_per_z: f64,
    pub dy_per_z: f64,
    pub depth_emu: f64,
}

impl ChartIsometricProjector {
    pub fn from_view3d(v: View3DSpec, plot_w: f64, plot_h: f64) -> Self {
        let rot_y = (v.rot_y_deg as f64).clamp(-90.0, 90.0) * (PI / 180.0);
        let rot_x = (v.rot_x_deg as f64).clamp(-90.0, 90.0) * (PI / 180.0);
        let base_depth =
            (plot_w.min(plot_h) * 0.085) * ((v.depth_pct as f64) / 100.0).clamp(0.25, 3.0);
        let dx = rot_y.sin().clamp(-0.85, 0.85);
        let dy = -rot_x.sin().clamp(-0.85, 0.85);
        Self {
            dx_per_z: if dx.abs() < 0.08 { 0.42 } else { dx },
            dy_per_z: if dy.abs() < 0.08 { -0.34 } else { dy },
            depth_emu: base_depth.max(25_400.0),
        }
    }

    #[inline]
    pub fn project(&self, x: f64, y: f64, z_frac: f64) -> (f64, f64) {
        let z = z_frac * self.depth_emu;
        (x + z * self.dx_per_z, y + z * self.dy_per_z)
    }
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn emit_3d_plot_frame(
    prims: &mut Vec<ChartPrimitive>,
    arena: &mut PathArena,
    proj: &ChartIsometricProjector,
    px0: f64,
    py0: f64,
    pw: f64,
    ph: f64,
    wall_stroke: StrokeStyle,
) {
    let tl_f = (px0, py0);
    let tr_f = (px0 + pw, py0);
    let br_f = (px0 + pw, py0 + ph);
    let bl_f = (px0, py0 + ph);
    let tl_b = proj.project(tl_f.0, tl_f.1, 1.0);
    let tr_b = proj.project(tr_f.0, tr_f.1, 1.0);
    let br_b = proj.project(br_f.0, br_f.1, 1.0);
    let bl_b = proj.project(bl_f.0, bl_f.1, 1.0);

    // Back wall
    emit_polyline_primitive(
        prims,
        arena,
        &[tl_b, tr_b, br_b, bl_b],
        false,
        true,
        FillStyle::solid_opaque(RgbColor {
            r: 244,
            g: 244,
            b: 246,
        }),
        Some(wall_stroke),
    );
    // Side wall on the visible rear edge
    let side_quad = if proj.dx_per_z >= 0.0 {
        [tl_f, tl_b, bl_b, bl_f]
    } else {
        [tr_f, tr_b, br_b, br_f]
    };
    emit_polyline_primitive(
        prims,
        arena,
        &side_quad,
        false,
        true,
        FillStyle::solid_opaque(RgbColor {
            r: 230,
            g: 230,
            b: 234,
        }),
        Some(wall_stroke),
    );
    // Floor slab
    emit_polyline_primitive(
        prims,
        arena,
        &[bl_f, br_f, br_b, bl_b],
        false,
        true,
        FillStyle::solid_opaque(RgbColor {
            r: 222,
            g: 222,
            b: 226,
        }),
        Some(wall_stroke),
    );
}

#[allow(clippy::too_many_arguments)]
pub fn emit_3d_bar_solid(
    prims: &mut Vec<ChartPrimitive>,
    arena: &mut PathArena,
    proj: &ChartIsometricProjector,
    shape: Bar3DShape,
    x: f64,
    y: f64,
    w: f64,
    h: f64,
    horizontal: bool,
    base_color: RgbColor,
) {
    if w <= 1.0 || h <= 1.0 {
        return;
    }
    let front_c = base_color;
    let top_c = shade_rgb(base_color, 1.24);
    let side_c = shade_rgb(base_color, 0.72);
    let dark_c = shade_rgb(base_color, 0.56);

    match shape {
        Bar3DShape::Pyramid | Bar3DShape::PyramidToMax => {
            if horizontal {
                let apex_front = (x + w, y + h * 0.5);
                let apex_back = proj.project(x + w, y + h * 0.5, 1.0);
                let p_tl = (x, y);
                let p_bl = (x, y + h);
                let b_tl = proj.project(x, y, 1.0);
                emit_polyline_primitive(
                    prims,
                    arena,
                    &[p_tl, b_tl, apex_back, apex_front],
                    false,
                    true,
                    FillStyle::solid_opaque(top_c),
                    None,
                );
                emit_polyline_primitive(
                    prims,
                    arena,
                    &[p_tl, apex_front, p_bl],
                    false,
                    true,
                    FillStyle::solid_opaque(front_c),
                    None,
                );
            } else {
                let apex = proj.project(x + w * 0.5, y, 0.5);
                let f_bl = (x, y + h);
                let f_br = (x + w, y + h);
                let b_br = proj.project(x + w, y + h, 1.0);
                emit_polyline_primitive(
                    prims,
                    arena,
                    &[f_br, b_br, apex],
                    false,
                    true,
                    FillStyle::solid_opaque(side_c),
                    None,
                );
                emit_polyline_primitive(
                    prims,
                    arena,
                    &[f_bl, f_br, apex],
                    false,
                    true,
                    FillStyle::solid_opaque(front_c),
                    None,
                );
            }
        }
        Bar3DShape::Cone | Bar3DShape::ConeToMax => {
            let apex = if horizontal {
                proj.project(x + w, y + h * 0.5, 0.5)
            } else {
                proj.project(x + w * 0.5, y, 0.5)
            };
            let steps = 8usize;
            for s in 0..steps {
                let t0 = (s as f64) / (steps as f64);
                let t1 = ((s + 1) as f64) / (steps as f64);
                let shade_f = 1.18 - 0.52 * t0;
                let band_c = shade_rgb(base_color, shade_f);
                if horizontal {
                    let y0 = y + h * t0;
                    let y1 = y + h * t1;
                    emit_polyline_primitive(
                        prims,
                        arena,
                        &[(x, y0), apex, (x, y1)],
                        false,
                        true,
                        FillStyle::solid_opaque(band_c),
                        None,
                    );
                } else {
                    let x0 = x + w * t0;
                    let x1 = x + w * t1;
                    emit_polyline_primitive(
                        prims,
                        arena,
                        &[(x0, y + h), (x1, y + h), apex],
                        false,
                        true,
                        FillStyle::solid_opaque(band_c),
                        None,
                    );
                }
            }
        }
        Bar3DShape::Cylinder => {
            let bands = 6usize;
            for b in 0..bands {
                let t0 = (b as f64) / (bands as f64);
                let t1 = ((b + 1) as f64) / (bands as f64);
                let bell = ((t0 + 0.15) * PI).sin();
                let band_c = shade_rgb(base_color, 0.68 + 0.52 * bell);
                if horizontal {
                    emit_rect_primitive(
                        prims,
                        arena,
                        [x, y + h * t0, w, (h * (t1 - t0)).max(1.0)],
                        FillStyle::solid_opaque(band_c),
                        None,
                    );
                } else {
                    emit_rect_primitive(
                        prims,
                        arena,
                        [x + w * t0, y, (w * (t1 - t0)).max(1.0), h],
                        FillStyle::solid_opaque(band_c),
                        None,
                    );
                }
            }
            if !horizontal {
                let cap_ry = (w * 0.16).min(proj.depth_emu * 0.45).max(9_525.0);
                let mut cap = Vec::with_capacity(20);
                for i in 0..20 {
                    let a = (i as f64) * (2.0 * PI / 20.0);
                    cap.push((x + w * 0.5 + (w * 0.5) * a.cos(), y + cap_ry * a.sin()));
                }
                emit_polyline_primitive(
                    prims,
                    arena,
                    &cap,
                    false,
                    true,
                    FillStyle::solid_opaque(top_c),
                    None,
                );
            }
        }
        Bar3DShape::Box => {
            let f_tl = (x, y);
            let f_tr = (x + w, y);
            let f_br = (x + w, y + h);
            let f_bl = (x, y + h);
            let b_tl = proj.project(x, y, 1.0);
            let b_tr = proj.project(x + w, y, 1.0);
            let b_br = proj.project(x + w, y + h, 1.0);

            if proj.dy_per_z <= 0.0 {
                emit_polyline_primitive(
                    prims,
                    arena,
                    &[f_tl, b_tl, b_tr, f_tr],
                    false,
                    true,
                    FillStyle::solid_opaque(top_c),
                    None,
                );
            }
            if proj.dx_per_z >= 0.0 {
                emit_polyline_primitive(
                    prims,
                    arena,
                    &[f_tr, b_tr, b_br, f_br],
                    false,
                    true,
                    FillStyle::solid_opaque(side_c),
                    None,
                );
            } else {
                let b_bl = proj.project(x, y + h, 1.0);
                emit_polyline_primitive(
                    prims,
                    arena,
                    &[f_tl, b_tl, b_bl, f_bl],
                    false,
                    true,
                    FillStyle::solid_opaque(dark_c),
                    None,
                );
            }
            emit_rect_primitive(
                prims,
                arena,
                [x, y, w, h],
                FillStyle::solid_opaque(front_c),
                None,
            );
        }
    }
}

#[allow(clippy::too_many_arguments)]
pub fn render_pie_3d(
    model: &ChartSpaceModel,
    pg: &ChartPlotGroup,
    view3d: View3DSpec,
    first_slice_deg: f64,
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
    let vals = model.arena.values_of(ser.y_slice);
    let cats = model.arena.categories_of(ser.cat_slice);
    let total: f64 = vals.iter().copied().filter(|&v| v > 0.0).sum();
    if total <= 1e-12 {
        return;
    }

    let tilt_deg = (view3d.rot_x_deg as f64).clamp(12.0, 75.0);
    let tilt_rad = tilt_deg * (PI / 180.0);
    let sin_t = tilt_rad.sin().clamp(0.25, 0.96);
    let cos_t = tilt_rad.cos().clamp(0.15, 0.97);
    let use_persp = !view3d.right_angle_axes;
    let cam_d = if use_persp {
        let p_deg = (view3d.perspective_deg as f64).clamp(10.0, 90.0);
        (7.8 * (30.0 / p_deg)).clamp(3.0, 18.0)
    } else {
        1e6
    };
    let h_rel = (0.198 * ((view3d.depth_pct as f64) / 100.0).clamp(0.4, 2.5)).clamp(0.08, 0.38);

    // Project normalized 3D cylinder point `(x, y_down, z)` where `x = cos(ang)`, `z = sin(ang)`
    // (`z > 0` is front / closer to viewer, `y_down > 0` goes down the cylinder rim).
    let raw_proj = |x: f64, y_down: f64, z: f64| -> (f64, f64) {
        let y_cam = z * sin_t + y_down * cos_t;
        let z_cam = z * cos_t - y_down * sin_t;
        let f = if use_persp {
            cam_d / (cam_d - z_cam).max(0.5)
        } else {
            1.0
        };
        (x * f, y_cam * f)
    };
    let mut min_u = f64::INFINITY;
    let mut max_u = f64::NEG_INFINITY;
    let mut min_v = f64::INFINITY;
    let mut max_v = f64::NEG_INFINITY;
    for i in 0..72 {
        let a = (i as f64) * (2.0 * PI / 72.0);
        for &yd in &[0.0, h_rel] {
            let (u, v) = raw_proj(a.cos(), yd, a.sin());
            min_u = min_u.min(u);
            max_u = max_u.max(u);
            min_v = min_v.min(v);
            max_v = max_v.max(v);
        }
    }
    let span_u = (max_u - min_u).max(1e-6);
    let span_v = (max_v - min_v).max(1e-6);
    let scale = ((pw * 0.746) / span_u)
        .min((ph * 0.995) / span_v)
        .max(95_250.0);
    let cx = px0 + pw * 0.50;
    let cy_base = py0 + (ph - span_v * scale) * 0.5 - min_v * scale;
    let proj_pt = |x: f64, y_down: f64, z: f64| -> (f64, f64) {
        let (u, v) = raw_proj(x, y_down, z);
        (
            cx + (u - 0.5 * (min_u + max_u)) * scale,
            cy_base + v * scale,
        )
    };

    let mut slices: Vec<(usize, f64, f64, RgbColor, Option<FillStyle>, f64)> = Vec::new();
    let mut cur_ang = (first_slice_deg - 90.0) * (PI / 180.0);

    for (i, &v) in vals.iter().enumerate() {
        if v <= 0.0 {
            continue;
        }
        let sweep = (v / total) * 2.0 * PI;
        let pt_fill = ser
            .point_fills
            .iter()
            .find(|&&(idx, _)| idx as usize == i)
            .map(|(_, f)| f.clone());
        let clr = pt_fill
            .as_ref()
            .and_then(|f| match f {
                FillStyle::Solid { color, .. } => Some(*color),
                FillStyle::Gradient { stops, .. } if !stops.is_empty() => {
                    let first = stops[0].color;
                    let last = stops[stops.len() - 1].color;
                    Some(RgbColor {
                        r: (((first.r as u16) * 3 + (last.r as u16)) / 4) as u8,
                        g: (((first.g as u16) * 3 + (last.g as u16)) / 4) as u8,
                        b: (((first.b as u16) * 3 + (last.b as u16)) / 4) as u8,
                    })
                }
                _ => None,
            })
            .unwrap_or(palette[i % 6]);
        let exp_pct = ser
            .point_explosions
            .iter()
            .find(|&&(idx, _)| idx as usize == i)
            .map(|&(_, e)| e)
            .unwrap_or(0.0);
        slices.push((i, cur_ang, cur_ang + sweep, clr, pt_fill, exp_pct));
        cur_ang += sweep;
    }

    type RimQuad = (f64, [(f64, f64); 4], RgbColor);
    let mut rim_quads: Vec<RimQuad> = Vec::new();
    let mut rim_bottom_arcs: Vec<Vec<(f64, f64)>> = Vec::new();
    for &(_, a0, a1, clr, _, exp_pct) in &slices {
        let mid = 0.5 * (a0 + a1);
        let exp_r = (exp_pct / 100.0).clamp(0.0, 0.45) * 0.45;
        let dx = exp_r * mid.cos();
        let dz = exp_r * mid.sin();

        let steps = (((a1 - a0).abs() / (PI / 32.0)).ceil() as usize).clamp(4, 72);
        let mut bot_arc: Vec<(f64, f64)> = Vec::new();
        for s in 0..steps {
            let t0 = a0 + (a1 - a0) * ((s as f64) / (steps as f64));
            let t1_raw = a0 + (a1 - a0) * (((s + 1) as f64) / (steps as f64));
            // Small angular overlap between adjacent quads prevents 4x4 MSAA seam cracks.
            let t1 = if s + 1 < steps {
                (t1_raw + 0.008).min(a1)
            } else {
                t1_raw
            };
            let tm = 0.5 * (t0 + t1_raw);
            if tm.sin() > -0.15 {
                let p0t = proj_pt(dx + t0.cos(), 0.0, dz + t0.sin());
                let p1t = proj_pt(dx + t1.cos(), 0.0, dz + t1.sin());
                let p1b = proj_pt(dx + t1.cos(), h_rel, dz + t1.sin());
                let p0b = proj_pt(dx + t0.cos(), h_rel, dz + t0.sin());
                let shade = (0.76 + 0.15 * tm.sin().max(0.0) + 0.06 * tm.cos()).clamp(0.65, 0.93);
                rim_quads.push((dz + tm.sin(), [p0t, p1t, p1b, p0b], shade_rgb(clr, shade)));
                if tm.sin() > 0.0 {
                    if bot_arc.is_empty() {
                        bot_arc.push(p0b);
                    }
                    bot_arc.push(proj_pt(dx + t1_raw.cos(), h_rel, dz + t1_raw.sin()));
                }
            }
        }
        if bot_arc.len() >= 2 {
            rim_bottom_arcs.push(bot_arc);
        }

        if exp_r > 1e-4 {
            for &ang in &[a0, a1] {
                let wall_depth = dz + 0.5 * ang.sin();
                let pc_t = proj_pt(dx, 0.0, dz);
                let pe_t = proj_pt(dx + ang.cos(), 0.0, dz + ang.sin());
                let pe_b = proj_pt(dx + ang.cos(), h_rel, dz + ang.sin());
                let pc_b = proj_pt(dx, h_rel, dz);
                rim_quads.push((
                    wall_depth - 0.02,
                    [pc_t, pe_t, pe_b, pc_b],
                    shade_rgb(clr, 0.78),
                ));
            }
        }
    }

    rim_quads.sort_by(|a, b| a.0.partial_cmp(&b.0).unwrap_or(std::cmp::Ordering::Equal));

    let sep_stroke = StrokeStyle {
        color: lt1,
        alpha: 210,
        width: Emu(15_875),
        dash: DashPreset::Solid,
        head_end: ArrowEndKind::None,
        tail_end: ArrowEndKind::None,
    };
    let top_stroke = if ser.flags.has(SeriesFlags::EXPLICIT_NO_LINE) && ser.stroke.is_none() {
        None
    } else {
        Some(sep_stroke)
    };

    if need_fill_stroke {
        for (_, quad, r_clr) in rim_quads {
            emit_polyline_primitive(
                prims,
                arena,
                &quad,
                false,
                true,
                FillStyle::solid_opaque(r_clr),
                None,
            );
        }
        if let Some(st) = top_stroke {
            for arc in rim_bottom_arcs {
                emit_polyline_primitive(
                    prims,
                    arena,
                    &arc,
                    false,
                    false,
                    FillStyle::None,
                    Some(st),
                );
            }
        }
    }

    let mut top_order = slices.clone();
    top_order.sort_by(|a, b| {
        let ya = (0.5 * (a.1 + a.2)).sin();
        let yb = (0.5 * (b.1 + b.2)).sin();
        ya.partial_cmp(&yb).unwrap_or(std::cmp::Ordering::Equal)
    });

    let dlbl_font_100pt = if ser.flags.has(SeriesFlags::DLBL_LARGE_FONT) {
        1_800
    } else {
        1_100
    };
    let mut pie3d_labels: Vec<(String, LabelRect, (f64, f64))> = Vec::new();
    let show_leaders = ser.flags.has(SeriesFlags::SHOW_LEADER_LINES);

    for (orig_i, a0, a1, clr, pt_fill, exp_pct) in top_order {
        *points_compiled += 1;
        let mid = 0.5 * (a0 + a1);
        let exp_r = (exp_pct / 100.0).clamp(0.0, 0.45) * 0.45;
        let dx = exp_r * mid.cos();
        let dz = exp_r * mid.sin();

        if need_fill_stroke {
            let steps = (((a1 - a0).abs() / (PI / 32.0)).ceil() as usize).clamp(4, 72);
            let mut poly = Vec::with_capacity(steps + 2);
            poly.push(proj_pt(dx, 0.0, dz));
            for s in 0..=steps {
                let ang = a0 + (a1 - a0) * ((s as f64) / (steps as f64));
                poly.push(proj_pt(dx + ang.cos(), 0.0, dz + ang.sin()));
            }
            let top_fill = match pt_fill {
                Some(FillStyle::Gradient { kind, stops }) if !stops.is_empty() => {
                    FillStyle::Gradient { kind, stops }
                }
                _ => FillStyle::solid_opaque(shade_rgb(clr, 0.955)),
            };
            emit_polyline_primitive(prims, arena, &poly, false, true, top_fill, top_stroke);
        }

        if need_text
            && (ser.flags.has(SeriesFlags::SHOW_VAL)
                || ser.flags.has(SeriesFlags::SHOW_PERCENT)
                || ser.flags.has(SeriesFlags::SHOW_CAT_NAME))
        {
            let mut parts = Vec::new();
            if ser.flags.has(SeriesFlags::SHOW_CAT_NAME) {
                if let Some(c) = cats.get(orig_i).filter(|s| !s.is_empty()) {
                    parts.push(c.clone());
                }
            }
            if ser.flags.has(SeriesFlags::SHOW_VAL) {
                parts.push(
                    NumFmtFormatter::format_value(vals[orig_i], ser.dlbl_num_fmt.as_deref(), false)
                        .text,
                );
            }
            if ser.flags.has(SeriesFlags::SHOW_PERCENT) {
                parts.push(format!("{:.0}%", (vals[orig_i] / total) * 100.0));
            }
            if !parts.is_empty() {
                let sep = ser.dlbl_separator.as_deref().unwrap_or(", ");
                let lbl = parts.join(sep);
                let place_outside = ser.flags.has(SeriesFlags::DLBL_OUTSIDE_END)
                    || (show_leaders && (a1 - a0).abs() < 0.59);
                let (lp_x, lp_y) = if place_outside {
                    proj_pt(dx + 1.32 * mid.cos(), 0.0, dz + 1.32 * mid.sin())
                } else {
                    proj_pt(dx + 0.50 * mid.cos(), 0.0, dz + 0.50 * mid.sin())
                };
                let rim_pt = proj_pt(dx + mid.cos(), 0.0, dz + mid.sin());
                let box_w = (estimate_chart_text_width_emu(&lbl, dlbl_font_100pt) + 32_000.0)
                    .max(160_000.0);
                let box_h = ((dlbl_font_100pt as f64) * 135.0).max(150_000.0);
                pie3d_labels.push((
                    lbl,
                    LabelRect {
                        x: lp_x - box_w * 0.5,
                        y: lp_y - box_h * 0.5,
                        w: box_w,
                        h: box_h,
                        anchor_x: lp_x,
                        anchor_y: lp_y,
                        needs_leader_line: place_outside,
                    },
                    rim_pt,
                ));
            }
        }
    }

    if need_text && !pie3d_labels.is_empty() {
        let mut rects: Vec<LabelRect> = pie3d_labels.iter().map(|(_, r, _)| *r).collect();
        if rects.len() > 1 {
            let _ = resolve_data_label_collisions(
                &mut rects,
                px0,
                py0,
                px0 + pw,
                py0 + ph,
                12_700.0,
                18,
            );
        }
        let leader_st = StrokeStyle {
            color: RgbColor {
                r: 140,
                g: 140,
                b: 140,
            },
            alpha: 220,
            width: Emu(9_525),
            dash: DashPreset::Solid,
            head_end: ArrowEndKind::None,
            tail_end: ArrowEndKind::None,
        };
        for ((lbl, _, rim_pt), r) in pie3d_labels.into_iter().zip(rects) {
            let (rcx, rcy) = r.center();
            if show_leaders && need_fill_stroke && r.needs_leader_line {
                emit_line_segment_primitive(prims, arena, rim_pt.0, rim_pt.1, rcx, rcy, leader_st);
            }
            let emit_w = (r.w + 48_000.0).max(200_000.0) as i64;
            let emit_h = (r.h + 24_000.0).max(160_000.0) as i64;
            emit_chart_label(
                prims,
                &lbl,
                [
                    (rcx as i64) - emit_w / 2,
                    (rcy as i64) - emit_h / 2,
                    emit_w,
                    emit_h,
                ],
                (dlbl_font_100pt, false, dk1),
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
pub fn render_of_pie_chart(
    model: &ChartSpaceModel,
    pg: &ChartPlotGroup,
    sub_kind: OfPieKind,
    split_type: OfPieSplitType,
    split_pos: f64,
    second_pie_scale_pct: u16,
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
    let vals = model.arena.values_of(ser.y_slice);
    let cats = model.arena.categories_of(ser.cat_slice);
    let total: f64 = vals.iter().copied().filter(|&v| v > 0.0).sum();
    if total <= 1e-12 {
        return;
    }

    let n = vals.len();
    let split_count = match split_type {
        OfPieSplitType::Position => {
            (split_pos.round() as usize).clamp(1, n.saturating_sub(1).max(1))
        }
        _ => 2.min(n.saturating_sub(1).max(1)),
    };

    let mut primary_items: Vec<(String, f64, RgbColor)> = Vec::new();
    let mut secondary_items: Vec<(String, f64, RgbColor)> = Vec::new();
    let mut sec_sum = 0.0f64;

    for (i, &v) in vals.iter().enumerate() {
        if v <= 0.0 {
            continue;
        }
        let name = cats
            .get(i)
            .filter(|s| !s.is_empty())
            .cloned()
            .unwrap_or_else(|| format!("{}", i + 1));
        let is_sec = match split_type {
            OfPieSplitType::Value => v < split_pos,
            OfPieSplitType::Percent => (v / total) * 100.0 < split_pos,
            _ => i >= n.saturating_sub(split_count),
        };
        if is_sec && n > 1 {
            sec_sum += v;
            secondary_items.push((name, v, palette[(i + 1) % 6]));
        } else {
            primary_items.push((name, v, palette[i % 6]));
        }
    }

    if secondary_items.is_empty() && primary_items.len() > 1 {
        if let Some(last) = primary_items.pop() {
            sec_sum += last.1;
            secondary_items.push(last);
        }
    }

    let r1 = (pw * 0.24).min(ph * 0.38).max(95_250.0);
    let r2 = (r1 * ((second_pie_scale_pct as f64) / 100.0).clamp(0.45, 1.25)).min(ph * 0.34);
    let cx1 = px0 + pw * 0.30;
    let cy1 = py0 + ph * 0.50;
    let cx2 = px0 + pw * 0.76;
    let cy2 = py0 + ph * 0.50;

    let other_sweep = if sec_sum > 0.0 {
        (sec_sum / total) * 2.0 * PI
    } else {
        0.0
    };
    let mut cur_ang = other_sweep * 0.5;
    let sep_st = StrokeStyle {
        color: lt1,
        alpha: 240,
        width: Emu(12_700),
        dash: DashPreset::Solid,
        head_end: ArrowEndKind::None,
        tail_end: ArrowEndKind::None,
    };

    for (_, val, clr) in &primary_items {
        *points_compiled += 1;
        let sw = (*val / total) * 2.0 * PI;
        if need_fill_stroke {
            emit_pie_sector_2d(
                prims,
                arena,
                cx1,
                cy1,
                r1,
                cur_ang,
                cur_ang + sw,
                *clr,
                Some(sep_st),
            );
        }
        cur_ang += sw;
    }

    if sec_sum > 0.0 && need_fill_stroke {
        emit_pie_sector_2d(
            prims,
            arena,
            cx1,
            cy1,
            r1,
            -other_sweep * 0.5,
            other_sweep * 0.5,
            RgbColor {
                r: 165,
                g: 165,
                b: 165,
            },
            Some(sep_st),
        );
    }

    let conn_st = StrokeStyle {
        color: RgbColor {
            r: 130,
            g: 130,
            b: 130,
        },
        alpha: 220,
        width: Emu(12_700),
        dash: DashPreset::Solid,
        head_end: ArrowEndKind::None,
        tail_end: ArrowEndKind::None,
    };

    let p_top = (
        cx1 + r1 * (-other_sweep * 0.5).cos(),
        cy1 + r1 * (-other_sweep * 0.5).sin(),
    );
    let p_bot = (
        cx1 + r1 * (other_sweep * 0.5).cos(),
        cy1 + r1 * (other_sweep * 0.5).sin(),
    );

    match sub_kind {
        OfPieKind::PieOfPie => {
            if need_fill_stroke {
                emit_line_segment_primitive(prims, arena, p_top.0, p_top.1, cx2, cy2 - r2, conn_st);
                emit_line_segment_primitive(prims, arena, p_bot.0, p_bot.1, cx2, cy2 + r2, conn_st);
            }
            let mut sa = -PI * 0.5;
            for (_, sval, sclr) in &secondary_items {
                *points_compiled += 1;
                let sw = if sec_sum > 0.0 {
                    (*sval / sec_sum) * 2.0 * PI
                } else {
                    0.0
                };
                if need_fill_stroke {
                    emit_pie_sector_2d(
                        prims,
                        arena,
                        cx2,
                        cy2,
                        r2,
                        sa,
                        sa + sw,
                        *sclr,
                        Some(sep_st),
                    );
                }
                sa += sw;
            }
        }
        OfPieKind::BarOfPie => {
            let bw = (r2 * 0.95).max(95_250.0);
            let bh_total = (r2 * 1.75).max(152_400.0);
            let bx = cx2 - bw * 0.5;
            let by0 = cy2 - bh_total * 0.5;
            if need_fill_stroke {
                emit_line_segment_primitive(prims, arena, p_top.0, p_top.1, bx, by0, conn_st);
                emit_line_segment_primitive(
                    prims,
                    arena,
                    p_bot.0,
                    p_bot.1,
                    bx,
                    by0 + bh_total,
                    conn_st,
                );
            }
            let mut cur_y = by0;
            for (sname, sval, sclr) in &secondary_items {
                *points_compiled += 1;
                let sh = if sec_sum > 0.0 {
                    (*sval / sec_sum) * bh_total
                } else {
                    0.0
                };
                if need_fill_stroke {
                    emit_rect_primitive(
                        prims,
                        arena,
                        [bx, cur_y, bw, sh.max(9_525.0)],
                        FillStyle::solid_opaque(*sclr),
                        Some(sep_st),
                    );
                }
                if need_text && sh > 120_000.0 {
                    emit_chart_label(
                        prims,
                        sname,
                        [
                            (bx + bw + 25_400.0) as i64,
                            cur_y as i64,
                            450_000,
                            sh as i64,
                        ],
                        (800, false, dk1),
                        (TextAlign::Left, TextAnchor::Middle, TextVerticalMode::Horz),
                        (text_ctx, arena, glyph_cse, explain),
                    );
                }
                cur_y += sh;
            }
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn emit_pie_sector_2d(
    prims: &mut Vec<ChartPrimitive>,
    arena: &mut PathArena,
    cx: f64,
    cy: f64,
    r: f64,
    a0: f64,
    a1: f64,
    color: RgbColor,
    stroke: Option<StrokeStyle>,
) {
    let steps = (((a1 - a0).abs() / (PI / 24.0)).ceil() as usize).clamp(3, 64);
    let mut pts = Vec::with_capacity(steps + 2);
    pts.push((cx, cy));
    for s in 0..=steps {
        let a = a0 + (a1 - a0) * ((s as f64) / (steps as f64));
        pts.push((cx + r * a.cos(), cy + r * a.sin()));
    }
    emit_polyline_primitive(
        prims,
        arena,
        &pts,
        false,
        true,
        FillStyle::solid_opaque(color),
        stroke,
    );
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn render_area_3d(
    model: &ChartSpaceModel,
    pg: &ChartPlotGroup,
    grouping: BarGrouping,
    val_scale: NiceScale,
    is_pct_fmt: bool,
    plot_rect: [f64; 4],
    chart_h: f64,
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
    let [px0, py0, pw, ph] = plot_rect;
    let n_series = pg.series.len();
    if n_series == 0 {
        return;
    }
    let max_cats = pg
        .series
        .iter()
        .map(|s| model.arena.values_of(s.y_slice).len())
        .max()
        .unwrap_or(0);
    if max_cats < 2 {
        return;
    }

    let view3d = model.view3d.unwrap_or_default();
    let rot_y_rad = (view3d.rot_y_deg as f64).clamp(-45.0, 45.0) * (PI / 180.0);
    let rot_x_rad = (view3d.rot_x_deg as f64).clamp(-45.0, 45.0) * (PI / 180.0);
    let depth_factor = ((view3d.depth_pct as f64) / 100.0).clamp(0.4, 2.5);

    let is_stacked_3d = matches!(grouping, BarGrouping::Stacked | BarGrouping::PercentStacked);
    // True 3D camera projection for perspective mode (`rAngAx="0"`) and oblique isometric
    // projection when right-angle axes are enabled (`rAngAx="1"`).
    let (
        use_persp,
        cam_d,
        depth_ratio,
        y_aspect,
        min_rx,
        span_rx,
        min_ry,
        span_ry,
        box_x0,
        box_w,
        box_y0,
        box_h,
    ) = if !view3d.right_angle_axes {
        let persp_deg = (view3d.perspective_deg as f64).clamp(5.0, 90.0);
        let cam_dist = (1.0 / (persp_deg * 0.5 * (PI / 180.0)).tan()).clamp(1.6, 12.0);
        // Unstacked 3D Area places each series in its own depth lane along Z, so depth scales with series count.
        let base_depth = if is_stacked_3d || n_series <= 1 {
            0.23
        } else {
            (0.26 + 0.14 * ((n_series - 1).min(4) as f64)).min(0.58)
        };
        let d_ratio = (base_depth * depth_factor).clamp(0.10, 0.65);
        let eff_py0 = if is_stacked_3d { py0 + ph * 0.015 } else { py0 };
        let eff_ph = if is_stacked_3d { ph * 0.985 } else { ph };
        let y_asp = (eff_ph / pw.max(1.0)).clamp(0.80, 1.45);
        let cy_r = rot_y_rad.cos();
        let sy_r = rot_y_rad.sin();
        let cx_r = rot_x_rad.cos();
        let sx_r = rot_x_rad.sin();
        let raw_proj = |u: f64, v: f64, z: f64| -> (f64, f64) {
            let x0 = u - 0.5;
            let y0 = (v - 0.5) * y_asp;
            let z0 = (z - 0.5) * d_ratio;
            // Yaw around Y (back z=1 shifts right, right u=1 moves closer to camera)
            let x1 = x0 * cy_r + z0 * sy_r;
            let z1 = -x0 * sy_r + z0 * cy_r;
            // Pitch around X (looking slightly down from above)
            let y2 = y0 * cx_r + z1 * sx_r;
            let z2 = -y0 * sx_r + z1 * cx_r;
            let f = cam_dist / (cam_dist + z2).max(0.25);
            (x1 * f, -y2 * f)
        };
        let mut mn_x = f64::INFINITY;
        let mut mx_x = f64::NEG_INFINITY;
        let mut mn_y = f64::INFINITY;
        let mut mx_y = f64::NEG_INFINITY;
        for &u in &[0.0, 1.0] {
            for &v in &[0.0, 1.0] {
                for &z in &[0.0, 1.0] {
                    let (rx, ry) = raw_proj(u, v, z);
                    mn_x = mn_x.min(rx);
                    mx_x = mx_x.max(rx);
                    mn_y = mn_y.min(ry);
                    mx_y = mx_y.max(ry);
                }
            }
        }
        let sp_x = (mx_x - mn_x).max(1e-6);
        let sp_y = (mx_y - mn_y).max(1e-6);
        // Preserve isotropic 3D aspect ratio and anchor to plot bottom so shallower stacked
        // slabs do not stretch vertically above deeper multi-lane 3D area boxes.
        let iso_scale = (pw / sp_x).min(eff_ph / sp_y);
        let used_w = sp_x * iso_scale;
        let used_h = sp_y * iso_scale;
        let adj_y0 = eff_py0 + (eff_ph - used_h);
        (
            true, cam_dist, d_ratio, y_asp, mn_x, sp_x, mn_y, sp_y, px0, used_w, adj_y0, used_h,
        )
    } else {
        (
            false,
            4.0,
            0.22 * depth_factor,
            1.0,
            0.0,
            1.0,
            0.0,
            1.0,
            px0,
            pw,
            py0,
            ph,
        )
    };

    let z_dx =
        (pw * 0.14 * depth_factor * rot_y_rad.sin().abs().max(0.30)).clamp(pw * 0.06, pw * 0.20);
    let z_dy =
        -(ph * 0.075 * depth_factor * rot_x_rad.sin().abs().max(0.26)).clamp(ph * 0.03, ph * 0.12);
    let front_x0 = px0 + pw * 0.02;
    let front_w = (pw - z_dx - pw * 0.025).max(pw * 0.68);
    let front_y_top = py0 + z_dy.abs();
    let front_h = (ph - z_dy.abs()).max(ph * 0.72);

    let cy_r = rot_y_rad.cos();
    let sy_r = rot_y_rad.sin();
    let cx_r = rot_x_rad.cos();
    let sx_r = rot_x_rad.sin();

    let project_3d = |u: f64, v_norm: f64, z: f64| -> (f64, f64) {
        if use_persp {
            let x0 = u - 0.5;
            let y0 = (v_norm - 0.5) * y_aspect;
            let z0 = (z - 0.5) * depth_ratio;
            let x1 = x0 * cy_r + z0 * sy_r;
            let z1 = -x0 * sy_r + z0 * cy_r;
            let y2 = y0 * cx_r + z1 * sx_r;
            let z2 = -y0 * sx_r + z1 * cx_r;
            let f = cam_d / (cam_d + z2).max(0.25);
            let rx = x1 * f;
            let ry = -y2 * f;
            (
                box_x0 + ((rx - min_rx) / span_rx) * box_w,
                box_y0 + ((ry - min_ry) / span_ry) * box_h,
            )
        } else {
            let x = front_x0 + u * front_w + z * z_dx;
            let y = front_y_top + (1.0 - v_norm) * front_h + z * z_dy;
            (x, y)
        }
    };

    let wall_stroke = StrokeStyle {
        color: RgbColor {
            r: 170,
            g: 170,
            b: 170,
        },
        alpha: 255,
        width: Emu(9_525),
        dash: DashPreset::Solid,
        head_end: ArrowEndKind::None,
        tail_end: ArrowEndKind::None,
    };

    // Draw 3D back wall, left wall, floor outlines & horizontal back-wall gridlines.
    let ticks = val_scale.ticks();
    let min_tick_gap = ((label_font_100pt as f64) * 110.0).max(95_000.0);
    let y_tick_stride = if ticks.len() > 2 && (front_h / ((ticks.len() - 1) as f64)) < min_tick_gap
    {
        2usize
    } else {
        1usize
    };

    if need_fill_stroke {
        let bl_f = project_3d(0.0, 0.0, 0.0);
        let br_f = project_3d(1.0, 0.0, 0.0);
        let bl_b = project_3d(0.0, 0.0, 1.0);
        let br_b = project_3d(1.0, 0.0, 1.0);
        let tl_f = project_3d(0.0, 1.0, 0.0);
        let tl_b = project_3d(0.0, 1.0, 1.0);
        let tr_b = project_3d(1.0, 1.0, 1.0);

        // Back wall & left wall border
        emit_polyline_primitive(
            prims,
            arena,
            &[tl_b, tr_b, br_b, bl_b],
            false,
            true,
            FillStyle::None,
            Some(wall_stroke),
        );
        emit_polyline_primitive(
            prims,
            arena,
            &[tl_f, tl_b, bl_b, bl_f],
            false,
            true,
            FillStyle::None,
            Some(wall_stroke),
        );
        // Floor outline
        emit_polyline_primitive(
            prims,
            arena,
            &[bl_f, br_f, br_b, bl_b],
            false,
            true,
            FillStyle::None,
            Some(wall_stroke),
        );
    }

    for (t_idx, &tv) in ticks.iter().enumerate() {
        let vn = val_scale.norm(tv);
        let p_left_f = project_3d(0.0, vn, 0.0);
        let p_left_b = project_3d(0.0, vn, 1.0);
        let p_right_b = project_3d(1.0, vn, 1.0);
        if need_fill_stroke {
            emit_polyline_primitive(
                prims,
                arena,
                &[p_left_f, p_left_b, p_right_b],
                false,
                false,
                FillStyle::None,
                Some(wall_stroke),
            );
        }
        if need_text && (t_idx % y_tick_stride == 0) {
            let s = format_tick_number(tv, is_pct_fmt);
            let tick_gap = ((label_font_100pt as f64) * 52.0).max(58_000.0);
            let lw = (p_left_f.0 - tick_gap).max(70_000.0) as i64;
            let y_opt_up = ((label_font_100pt as i64) * 18).max(12_000);
            emit_chart_label(
                prims,
                &s,
                [
                    0,
                    (p_left_f.1 as i64) - ((label_font_100pt as i64) * 90).max(75_000) - y_opt_up,
                    lw,
                    ((label_font_100pt as i64) * 180).max(150_000),
                ],
                (label_font_100pt, false, dk1),
                (TextAlign::Right, TextAnchor::Middle, TextVerticalMode::Horz),
                (text_ctx, arena, glyph_cse, explain),
            );
        }
    }

    let is_stacked = matches!(grouping, BarGrouping::Stacked | BarGrouping::PercentStacked);
    let mut prev_stack = vec![0.0f64; max_cats];
    struct Area3DBand {
        si: usize,
        color: RgbColor,
        fill: Option<FillStyle>,
        stroke: Option<StrokeStyle>,
        lo_norms: Vec<f64>,
        hi_norms: Vec<f64>,
    }
    let mut series_bands: Vec<Area3DBand> = Vec::with_capacity(n_series);

    for (si, ser) in pg.series.iter().enumerate() {
        let clr = series_primary_color(ser, palette, si);
        let yv = model.arena.values_of(ser.y_slice);
        let mut lo_norms = Vec::with_capacity(max_cats);
        let mut hi_norms = Vec::with_capacity(max_cats);

        for (ci, stack_slot) in prev_stack.iter_mut().enumerate().take(max_cats) {
            let raw_v = yv.get(ci).copied().unwrap_or(0.0);
            *points_compiled += 1;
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
                    let lo = *stack_slot;
                    let hi = lo + (raw_v.abs() / sum) * 100.0;
                    *stack_slot = hi;
                    (lo, hi)
                }
                _ => (0.0, raw_v),
            };
            lo_norms.push(val_scale.norm(lo_v));
            hi_norms.push(val_scale.norm(hi_v));
        }
        series_bands.push(Area3DBand {
            si,
            color: clr,
            fill: ser.fill.clone(),
            stroke: ser.stroke,
            lo_norms,
            hi_norms,
        });
    }

    let active_cat_ax = model
        .axes
        .iter()
        .find(|a| !a.flags.has(AxisFlags::IS_VALUE_AXIS) && !a.flags.has(AxisFlags::DELETED));
    let has_cat_ax = active_cat_ax.is_some();
    if has_cat_ax && (need_text || need_fill_stroke) {
        let cats = pg
            .series
            .first()
            .map(|s| model.arena.categories_of(s.cat_slice))
            .unwrap_or(&[]);
        let cat_reverse = active_cat_ax.is_some_and(|a| a.flags.has(AxisFlags::REVERSE_ORDER));
        let stride = crate::chart_layout::compute_adaptive_tick_stride(
            max_cats,
            front_w,
            6,
            label_font_100pt,
        );
        let slot_w = front_w / ((max_cats.saturating_sub(1)).max(1) as f64);
        let lbl_h = ((label_font_100pt as i64) * 180).max(155_000);
        for ci in 0..max_cats {
            let mut u = if max_cats > 1 {
                (ci as f64) / ((max_cats - 1) as f64)
            } else {
                0.5
            };
            if cat_reverse {
                u = 1.0 - u;
            }
            let p_cat = project_3d(u, 0.0, 0.0);
            if need_fill_stroke {
                emit_line_segment_primitive(
                    prims,
                    arena,
                    p_cat.0,
                    p_cat.1,
                    p_cat.0,
                    p_cat.1 + 32_000.0,
                    wall_stroke,
                );
            }
            if need_text && ci % stride == 0 {
                let raw_lbl = cats
                    .get(ci)
                    .filter(|s| !s.is_empty())
                    .map(|s| s.as_str())
                    .unwrap_or("");
                let lbl = if raw_lbl.is_empty() {
                    std::borrow::Cow::Owned(format!("{}", ci + 1))
                } else {
                    display_category_label(raw_lbl)
                };
                let lw = (slot_w * (stride as f64)).max(240_000.0) as i64;
                emit_chart_label(
                    prims,
                    &lbl,
                    [
                        (p_cat.0 as i64) - lw / 2,
                        (p_cat.1 + 38_000.0) as i64,
                        lw,
                        lbl_h,
                    ],
                    (label_font_100pt, false, dk1),
                    (TextAlign::Center, TextAnchor::Top, TextVerticalMode::Horz),
                    (text_ctx, arena, glyph_cse, explain),
                );
            }
        }
    }

    if !need_fill_stroke {
        return;
    }

    let grad_style = is_gradient_chart_style(model.style_id);
    let mut emit_area_band =
        |band: &Area3DBand, z_front: f64, z_back: f64, emit_top_ridge: bool| {
            let clr = band.color;
            let top_c = chart_style_top_color(clr, model.style_id);
            let side_c = shade_rgb(clr, 0.89);

            let top_seam_stroke = StrokeStyle {
                color: top_c,
                alpha: 255,
                width: Emu(6_350),
                dash: DashPreset::Solid,
                head_end: ArrowEndKind::None,
                tail_end: ArrowEndKind::None,
            };
            let side_seam_stroke = StrokeStyle {
                color: if grad_style { clr } else { side_c },
                alpha: 255,
                width: Emu(6_350),
                dash: DashPreset::Solid,
                head_end: ArrowEndKind::None,
                tail_end: ArrowEndKind::None,
            };

            if emit_top_ridge {
                for ci in 0..(max_cats - 1) {
                    let u0 = (ci as f64) / ((max_cats - 1) as f64);
                    let u1 = ((ci + 1) as f64) / ((max_cats - 1) as f64);
                    let p0f = project_3d(u0, band.hi_norms[ci], z_front);
                    let p1f = project_3d(u1, band.hi_norms[ci + 1], z_front);
                    let p1b = project_3d(u1, band.hi_norms[ci + 1], z_back);
                    let p0b = project_3d(u0, band.hi_norms[ci], z_back);
                    let q_fill = if grad_style {
                        chart_style_vertical_fill(clr, model.style_id, py0, py0 + ph, chart_h)
                    } else {
                        FillStyle::solid_opaque(top_c)
                    };
                    emit_polyline_primitive(
                        prims,
                        arena,
                        &[p0f, p0b, p1b, p1f],
                        false,
                        true,
                        q_fill,
                        Some(top_seam_stroke),
                    );
                }
            }

            // Right end cap at u = 1.0
            let last_i = max_cats - 1;
            let r_tf = project_3d(1.0, band.hi_norms[last_i], z_front);
            let r_tb = project_3d(1.0, band.hi_norms[last_i], z_back);
            let r_bb = project_3d(1.0, band.lo_norms[last_i], z_back);
            let r_bf = project_3d(1.0, band.lo_norms[last_i], z_front);
            let side_fill = if grad_style {
                chart_style_vertical_fill(clr, model.style_id, py0, py0 + ph, chart_h)
            } else {
                FillStyle::solid_opaque(side_c)
            };
            emit_polyline_primitive(
                prims,
                arena,
                &[r_tf, r_tb, r_bb, r_bf],
                false,
                true,
                side_fill,
                Some(side_seam_stroke),
            );

            // Front face polygon
            let mut front_poly = Vec::with_capacity(max_cats * 2);
            let mut y_min = f64::INFINITY;
            let mut y_max = f64::NEG_INFINITY;
            for (ci, &hn) in band.hi_norms.iter().enumerate().take(max_cats) {
                let u = (ci as f64) / ((max_cats - 1) as f64);
                let pt = project_3d(u, hn, z_front);
                y_min = y_min.min(pt.1);
                y_max = y_max.max(pt.1);
                front_poly.push(pt);
            }
            for (ci, &ln) in band.lo_norms.iter().enumerate().take(max_cats).rev() {
                let u = (ci as f64) / ((max_cats - 1) as f64);
                let pt = project_3d(u, ln, z_front);
                y_min = y_min.min(pt.1);
                y_max = y_max.max(pt.1);
                front_poly.push(pt);
            }
            let front_fill = band.fill.clone().unwrap_or_else(|| {
                chart_style_vertical_fill(clr, model.style_id, y_min, y_max, chart_h)
            });
            emit_polyline_primitive(
                prims,
                arena,
                &front_poly,
                false,
                true,
                front_fill,
                band.stroke,
            );
        };

    if is_stacked {
        // Shared depth slab z in [0.04..0.96]: draw bottom-to-top front faces, right end caps,
        // and top ridge ribbon on the top-most series.
        for (idx, band) in series_bands.iter().enumerate() {
            emit_area_band(band, 0.04, 0.96, idx + 1 == series_bands.len());
        }
    } else {
        // Standard 3D Area: draw series back-to-front (highest index in back, index 0 in front).
        let slot_z = 1.0 / (n_series as f64);
        let gap_z = slot_z * 0.04;
        for band in series_bands.iter().rev() {
            let z_front = (band.si as f64) * slot_z + gap_z * 0.5;
            let z_back = ((band.si + 1) as f64) * slot_z - gap_z * 0.5;
            emit_area_band(band, z_front, z_back, true);
        }
    }
}

#[allow(clippy::too_many_arguments)]
pub fn render_surface_3d_chart(
    model: &ChartSpaceModel,
    pg: &ChartPlotGroup,
    view3d: View3DSpec,
    wireframe: bool,
    px0: f64,
    py0: f64,
    pw: f64,
    ph: f64,
    palette: &[RgbColor; 6],
    need_fill_stroke: bool,
    arena: &mut PathArena,
    prims: &mut Vec<ChartPrimitive>,
    points_compiled: &mut usize,
) {
    let rows = pg.series.len();
    if rows == 0 {
        return;
    }
    let cols = pg
        .series
        .iter()
        .map(|s| model.arena.values_of(s.y_slice).len())
        .max()
        .unwrap_or(0);
    if cols < 2 {
        return;
    }

    let mut min_v = f64::INFINITY;
    let mut max_v = f64::NEG_INFINITY;
    for s in &pg.series {
        for &v in model.arena.values_of(s.y_slice) {
            if v.is_finite() {
                min_v = min_v.min(v);
                max_v = max_v.max(v);
            }
        }
    }
    if !min_v.is_finite() || (max_v - min_v).abs() < 1e-9 {
        min_v = 0.0;
        max_v = 1.0;
    }
    let span_v = (max_v - min_v).max(1e-9);

    let proj = ChartIsometricProjector::from_view3d(view3d, pw, ph);
    let inner_w = pw * 0.78;
    let inner_h = ph * 0.68;
    let base_x = px0 + pw * 0.06;
    let base_y = py0 + ph * 0.86;

    let map_surface_pt = |r_idx: usize, c_idx: usize, val: f64| -> (f64, f64) {
        let u = (c_idx as f64) / ((cols - 1).max(1) as f64);
        let z = if rows > 1 {
            (r_idx as f64) / ((rows - 1) as f64) * 2.2
        } else {
            0.0
        };
        let h_norm = ((val - min_v) / span_v).clamp(0.0, 1.0);
        let x2d = base_x + u * inner_w;
        let y2d = base_y - h_norm * inner_h;
        proj.project(x2d, y2d, z)
    };

    let mesh_st = StrokeStyle {
        color: RgbColor {
            r: 70,
            g: 70,
            b: 70,
        },
        alpha: 200,
        width: Emu(9_525),
        dash: DashPreset::Solid,
        head_end: ArrowEndKind::None,
        tail_end: ArrowEndKind::None,
    };

    for r in (0..rows.saturating_sub(1).max(1)).rev() {
        let r1 = (r + 1).min(rows - 1);
        let row0 = model.arena.values_of(pg.series[r].y_slice);
        let row1 = model.arena.values_of(pg.series[r1].y_slice);
        for c in 0..(cols - 1) {
            *points_compiled += 1;
            let v00 = row0.get(c).copied().unwrap_or(min_v);
            let v01 = row0.get(c + 1).copied().unwrap_or(min_v);
            let v11 = row1.get(c + 1).copied().unwrap_or(v01);
            let v10 = row1.get(c).copied().unwrap_or(v00);

            if need_fill_stroke {
                let p00 = map_surface_pt(r, c, v00);
                let p01 = map_surface_pt(r, c + 1, v01);
                let p11 = map_surface_pt(r1, c + 1, v11);
                let p10 = map_surface_pt(r1, c, v10);
                let avg_norm = (((v00 + v01 + v11 + v10) * 0.25 - min_v) / span_v).clamp(0.0, 1.0);
                let band_idx = ((avg_norm * 5.99).floor() as usize).min(5);
                let fill = if wireframe {
                    FillStyle::None
                } else {
                    FillStyle::solid_opaque(palette[band_idx])
                };
                emit_polyline_primitive(
                    prims,
                    arena,
                    &[p00, p01, p11, p10],
                    false,
                    true,
                    fill,
                    Some(mesh_st),
                );
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn test_explain_plan() -> ExplainPlan {
        ExplainPlan {
            access_path: crate::PhysicalAccessPath::SequentialZOrderScan,
            projection: crate::Projection(0xFF),
            selectivity: 1.0,
            estimated_cost: 0.0,
            total_leaf_candidates: 0,
            groups_visited: 0,
            groups_pruned_by_bbox: 0,
            leaves_skipped_in_pruned_groups: 0,
            leaves_pruned_by_flags: 0,
            leaves_pruned_by_bbox: 0,
            inheritance_short_circuits: 0,
            inheritance_parent_lookups: 0,
            geom_cse_compiles: 0,
            geom_cse_hits: 0,
            geom_skipped_by_projection: 0,
            glyph_cse_compiles: 0,
            glyph_cse_hits: 0,
            positioned_glyphs: 0,
            text_skipped_by_projection: 0,
            table_cells_compiled: 0,
            table_cells_pruned_by_viewport: 0,
            tables_skipped_by_projection: 0,
            chart_points_compiled: 0,
            chart_points_pruned_by_viewport: 0,
            charts_skipped_by_projection: 0,
            output_rows: 0,
        }
    }

    fn test_series(
        idx: u32,
        name: &str,
        flags: SeriesFlags,
        cat_slice: pptx5_model::ArenaSlice,
        y_slice: pptx5_model::ArenaSlice,
        bounds: ((f64, f64), (f64, f64)),
        point_fills: Vec<(u32, FillStyle)>,
    ) -> pptx5_model::ChartSeriesModel {
        let (x_bounds, y_bounds) = bounds;
        pptx5_model::ChartSeriesModel {
            idx,
            order: idx,
            name: name.to_string(),
            flags,
            fill: None,
            stroke: None,
            marker: pptx5_model::MarkerSpec::default(),
            cat_slice,
            x_slice: pptx5_model::ArenaSlice::default(),
            y_slice,
            bubble_slice: pptx5_model::ArenaSlice::default(),
            x_bounds,
            y_bounds,
            max_bubble: 1.0,
            monotonic_x: true,
            err_bars: None,
            trendline_name: None,
            trendline_stroke: None,
            trendlines: Vec::new(),
            dlbl_num_fmt: None,
            dlbl_separator: None,
            point_explosions: Vec::new(),
            point_fills,
            subtotal_indices: Vec::new(),
        }
    }

    fn test_chart_model(
        style_id: u16,
        default_font_size_100pt: Option<u32>,
        legend_pos: pptx5_model::LegendPos,
        view3d: View3DSpec,
        pg: &ChartPlotGroup,
        arena: pptx5_model::ChartDataArena,
    ) -> ChartSpaceModel {
        ChartSpaceModel {
            flags: pptx5_model::ChartFlags::default(),
            style_id,
            default_font_size_100pt,
            title: None,
            legend_pos,
            chart_bg: None,
            chart_border: None,
            plot_bg: None,
            plot_border: None,
            manual_plot_rect: None,
            view3d: Some(view3d),
            plots: vec![pg.clone()],
            axes: Vec::new(),
            arena,
        }
    }

    fn test_pie3d_view() -> View3DSpec {
        View3DSpec {
            rot_x_deg: 30,
            rot_y_deg: 0,
            perspective_deg: 30,
            depth_pct: 100,
            height_pct: 100,
            right_angle_axes: false,
        }
    }

    #[test]
    fn isometric_projector_and_bar3d_emit_non_empty_shaded_faces() {
        let mut arena = PathArena::default();
        let mut prims = Vec::new();
        let proj =
            ChartIsometricProjector::from_view3d(View3DSpec::default(), 4_000_000.0, 3_000_000.0);
        for shape in [
            Bar3DShape::Box,
            Bar3DShape::Cylinder,
            Bar3DShape::Cone,
            Bar3DShape::Pyramid,
        ] {
            let before = prims.len();
            emit_3d_bar_solid(
                &mut prims,
                &mut arena,
                &proj,
                shape,
                100_000.0,
                100_000.0,
                250_000.0,
                800_000.0,
                false,
                RgbColor {
                    r: 68,
                    g: 114,
                    b: 196,
                },
            );
            assert!(prims.len() > before);
        }
    }

    #[test]
    fn area_3d_emits_shaded_extruded_polygons_for_all_groupings() {
        let mut arena = PathArena::default();
        let mut data_arena = pptx5_model::ChartDataArena::default();
        let cats = data_arena.push_categories(&["A".to_string(), "B".to_string(), "C".to_string()]);
        let y0 = data_arena.push_values(&[10.0, 20.0, 15.0]);
        let y1 = data_arena.push_values(&[5.0, 10.0, 12.0]);
        let palette = [RgbColor::BLACK; 6];
        for grouping in [
            BarGrouping::Standard,
            BarGrouping::Stacked,
            BarGrouping::PercentStacked,
        ] {
            let pg = ChartPlotGroup {
                kind: pptx5_model::PlotKind::Area3D { grouping },
                vary_colors: false,
                axis_ids: Vec::new(),
                series: vec![
                    test_series(
                        0,
                        "S1",
                        SeriesFlags::default(),
                        cats,
                        y0,
                        ((0.0, 3.0), (5.0, 20.0)),
                        Vec::new(),
                    ),
                    test_series(
                        1,
                        "S2",
                        SeriesFlags::default(),
                        cats,
                        y1,
                        ((0.0, 3.0), (5.0, 20.0)),
                        Vec::new(),
                    ),
                ],
                drop_lines: None,
                hi_low_lines: None,
                up_down_bars: None,
            };
            let model = test_chart_model(
                18,
                Some(1000),
                pptx5_model::LegendPos::Right,
                View3DSpec::default(),
                &pg,
                data_arena.clone(),
            );
            let mut prims = Vec::new();
            let mut pts = 0usize;
            let mut glyph_cse = HashMap::new();
            let mut explain = test_explain_plan();
            let scale = crate::chart_compile::compute_nice_scale(
                0.0,
                if grouping == BarGrouping::PercentStacked {
                    100.0
                } else {
                    35.0
                },
                true,
                None,
                None,
                None,
                false,
            );
            render_area_3d(
                &model,
                &pg,
                grouping,
                scale,
                grouping == BarGrouping::PercentStacked,
                [200_000.0, 100_000.0, 2_400_000.0, 2_200_000.0],
                2_600_000.0,
                1000,
                &palette,
                RgbColor::BLACK,
                true,
                false,
                &mut None,
                &mut arena,
                &mut glyph_cse,
                &mut prims,
                &mut pts,
                &mut explain,
            );
            assert!(
                prims.len() >= 10,
                "expected 3D walls + ridges + front polygons for {:?}",
                grouping
            );
            assert_eq!(pts, 6);
        }
    }

    fn run_pie3d_test(
        ser: pptx5_model::ChartSeriesModel,
        data_arena: pptx5_model::ChartDataArena,
        palette: &[RgbColor; 6],
        rect: [f64; 4],
    ) -> (Vec<ChartPrimitive>, usize) {
        let mut arena = PathArena::default();
        let pg = ChartPlotGroup {
            kind: pptx5_model::PlotKind::Pie3D {
                first_slice_deg: 0.0,
            },
            vary_colors: true,
            axis_ids: Vec::new(),
            series: vec![ser],
            drop_lines: None,
            hi_low_lines: None,
            up_down_bars: None,
        };
        let view3d = test_pie3d_view();
        let model = test_chart_model(
            102,
            Some(1197),
            pptx5_model::LegendPos::Bottom,
            view3d,
            &pg,
            data_arena,
        );
        let mut prims = Vec::new();
        let mut pts = 0usize;
        let mut glyph_cse = HashMap::new();
        let mut explain = test_explain_plan();
        render_pie_3d(
            &model,
            &pg,
            view3d,
            0.0,
            rect[0],
            rect[1],
            rect[2],
            rect[3],
            palette,
            RgbColor::BLACK,
            RgbColor::WHITE,
            true,
            false,
            &mut None,
            &mut arena,
            &mut glyph_cse,
            &mut prims,
            &mut pts,
            &mut explain,
        );
        (prims, pts)
    }

    #[test]
    fn pie_3d_perspective_projects_rim_and_top_slices() {
        let mut data_arena = pptx5_model::ChartDataArena::default();
        let cats = data_arena.push_categories(&[
            "Q1".to_string(),
            "Q2".to_string(),
            "Q3".to_string(),
            "Q4".to_string(),
        ]);
        let y0 = data_arena.push_values(&[8.2, 3.2, 1.4, 1.2]);
        let ser = test_series(
            0,
            "Sales",
            SeriesFlags(SeriesFlags::SHOW_VAL | SeriesFlags::DLBL_LARGE_FONT),
            cats,
            y0,
            ((0.0, 4.0), (1.2, 8.2)),
            Vec::new(),
        );
        let palette = [
            RgbColor {
                r: 91,
                g: 155,
                b: 213,
            },
            RgbColor {
                r: 237,
                g: 125,
                b: 49,
            },
            RgbColor {
                r: 165,
                g: 165,
                b: 165,
            },
            RgbColor {
                r: 255,
                g: 192,
                b: 0,
            },
            RgbColor::BLACK,
            RgbColor::BLACK,
        ];
        let (prims, pts) = run_pie3d_test(
            ser,
            data_arena,
            &palette,
            [200_000.0, 600_000.0, 7_400_000.0, 3_300_000.0],
        );
        assert_eq!(pts, 4);
        assert!(
            prims.len() >= 20,
            "expected perspective rim quads + top slices"
        );
        let stroked_count = prims
            .iter()
            .filter(|p| {
                matches!(
                    p,
                    ChartPrimitive::Path {
                        stroke: Some(_),
                        ..
                    }
                )
            })
            .count();
        assert!(
            stroked_count > 4,
            "stroked 3D pie should emit both top slice borders and bottom rim contour arcs"
        );
    }

    #[test]
    fn pie_3d_respects_explicit_no_line_and_gradient_point_fills() {
        let mut data_arena = pptx5_model::ChartDataArena::default();
        let y0 = data_arena.push_values(&[8.2, 3.2]);
        let grad = FillStyle::Gradient {
            kind: pptx5_model::GradientKind::Linear {
                angle_60k: 5_400_000,
                scaled: true,
            },
            stops: vec![
                pptx5_model::GradientStop {
                    pos_100k: 0,
                    color: RgbColor {
                        r: 36,
                        g: 150,
                        b: 204,
                    },
                    alpha: 255,
                },
                pptx5_model::GradientStop {
                    pos_100k: 100_000,
                    color: RgbColor {
                        r: 68,
                        g: 182,
                        b: 236,
                    },
                    alpha: 255,
                },
            ],
        };
        let ser = test_series(
            0,
            "Sales",
            SeriesFlags(SeriesFlags::EXPLICIT_NO_LINE),
            pptx5_model::ArenaSlice::default(),
            y0,
            ((0.0, 2.0), (3.2, 8.2)),
            vec![(0, grad)],
        );
        let palette = [RgbColor::BLACK; 6];
        let (prims, pts) = run_pie3d_test(
            ser,
            data_arena,
            &palette,
            [100_000.0, 600_000.0, 3_200_000.0, 800_000.0],
        );
        assert_eq!(pts, 2);
        let stroked_count = prims
            .iter()
            .filter(|p| {
                matches!(
                    p,
                    ChartPrimitive::Path {
                        stroke: Some(_),
                        ..
                    }
                )
            })
            .count();
        assert_eq!(
            stroked_count, 0,
            "EXPLICIT_NO_LINE pie3D must omit white slice outlines"
        );
    }
}
