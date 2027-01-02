//! PresentationML + DrawingML XML parser producing an editable [`OssPresentation`] and
//! [`SlideFeatureLossReport`] from a validated [`OoxmlSlidePackage`].
//!
//! Zero `pptx5` usage; built directly on `crate::xml_stream::XmlReader` (`quick-xml 0.42`) and
//! [`super::style`] cascading inheritance.

use std::collections::HashMap;

use crate::paint_ir::{ColorRgba, RectPt};
use crate::ConsorsOfficeError;

use super::model::{
    emu_to_pt, FillSpec, GroupModel, MediaAsset, OssPresentation, ParagraphModel, PictureModel,
    PlaceholderKey, ShapeGeometry, ShapeModel, SlideElement, SlideFeatureLossReport, SlideModel,
    SlideUnsupportedFeatureKind, StrokeSpec, TableCellBorders, TableCellModel, TableModel,
    TableRowModel, TextAlign, TextRunModel, XfrmEmu,
};
use super::package::{OoxmlSlidePackage, OssSlideLimits};
use super::style::{
    parse_background, parse_clr_map_override, parse_color_from_container,
    parse_fill_from_container, parse_list_style, parse_p_pr, parse_placeholder_key, parse_r_pr,
    parse_slide_layout_style, parse_slide_master_style, parse_stroke_from_ln, parse_theme_xml,
    parse_xfrm, parse_xml_tree, ColorMap, SlideLayoutStyle, SlideMasterStyle, SlideStyleContext,
    TextResolveQuery, TextStyleProps, ThemeStyle, XmlNode,
};

/// Parses an [`OoxmlSlidePackage`] into a complete [`OssPresentation`] with resolved theme,
/// master, and layout inheritance plus explicit [`SlideFeatureLossReport`] diagnostics.
pub fn parse_presentation(
    pkg: &OoxmlSlidePackage,
    limits: &OssSlideLimits,
    document_id: Option<String>,
) -> Result<OssPresentation, ConsorsOfficeError> {
    let media = index_media_assets(pkg);

    // Parse presentation-level defaultTextStyle if present.
    let pres_default_theme = pkg
        .default_theme_path
        .as_deref()
        .and_then(|p| pkg.get_xml(p).ok())
        .map(|xml| parse_theme_xml(xml, limits))
        .transpose()?
        .unwrap_or_default();

    let pres_default_text_style = pkg
        .canonical_path("ppt/presentation.xml")
        .and_then(|p| pkg.get_xml(&p).ok())
        .map(|xml| parse_xml_tree(xml, limits))
        .transpose()?
        .and_then(|root| {
            root.child("defaultTextStyle")
                .map(|n| parse_list_style(n, &pres_default_theme, &ColorMap::default()))
        });

    // Cache parsed themes, slide masters, and slide layouts on demand.
    let mut theme_cache: HashMap<String, ThemeStyle> = HashMap::new();
    if let Some(ref p) = pkg.default_theme_path {
        theme_cache.insert(p.clone(), pres_default_theme.clone());
    }
    let mut master_cache: HashMap<String, (SlideMasterStyle, XmlNode)> = HashMap::new();
    let mut layout_cache: HashMap<String, (SlideLayoutStyle, XmlNode)> = HashMap::new();

    let slide_w_pt = emu_to_pt(pkg.slide_width_emu);
    let slide_h_pt = emu_to_pt(pkg.slide_height_emu);

    let mut slides = Vec::with_capacity(pkg.slides.len());
    let mut loss_report = SlideFeatureLossReport::default();

    for (slide_idx, sref) in pkg.slides.iter().enumerate() {
        let slide_xml = pkg.get_xml(&sref.part_path)?;
        let slide_root = parse_xml_tree(slide_xml, limits)?;

        // Resolve slide -> layout -> master -> theme chain.
        let layout_path = pkg.find_rel_target_by_type_suffix(&sref.part_path, "/slideLayout");
        let master_path = if let Some(ref lp) = layout_path {
            pkg.find_rel_target_by_type_suffix(lp, "/slideMaster")
                .or_else(|| pkg.master_paths.first().cloned())
        } else {
            pkg.master_paths.first().cloned()
        };

        if let Some(ref mp) = master_path {
            if !master_cache.contains_key(mp) {
                let master_xml = pkg.get_xml(mp)?;
                let master_root = parse_xml_tree(master_xml, limits)?;
                let theme_path = pkg
                    .find_rel_target_by_type_suffix(mp, "/theme")
                    .or_else(|| pkg.default_theme_path.clone());
                let theme = if let Some(ref tp) = theme_path {
                    if let Some(cached) = theme_cache.get(tp) {
                        cached.clone()
                    } else {
                        let t_xml = pkg.get_xml(tp)?;
                        let parsed = parse_theme_xml(t_xml, limits)?;
                        theme_cache.insert(tp.clone(), parsed.clone());
                        parsed
                    }
                } else {
                    pres_default_theme.clone()
                };
                let style = parse_slide_master_style(mp, &master_root, theme);
                master_cache.insert(mp.clone(), (style, master_root));
            }
        }

        if let Some(ref lp) = layout_path {
            if !layout_cache.contains_key(lp) {
                let layout_xml = pkg.get_xml(lp)?;
                let layout_root = parse_xml_tree(layout_xml, limits)?;
                let (theme_ref, master_map) = master_path
                    .as_ref()
                    .and_then(|mp| master_cache.get(mp))
                    .map_or((&pres_default_theme, ColorMap::default()), |(m, _)| {
                        (&m.theme, m.clr_map.clone())
                    });
                let style = parse_slide_layout_style(
                    lp,
                    &layout_root,
                    master_path.clone(),
                    theme_ref,
                    &master_map,
                );
                layout_cache.insert(lp.clone(), (style, layout_root));
            }
        }

        let master_entry = master_path.as_ref().and_then(|mp| master_cache.get(mp));
        let layout_entry = layout_path.as_ref().and_then(|lp| layout_cache.get(lp));

        let theme = master_entry.map_or(&pres_default_theme, |(m, _)| &m.theme);
        let slide_clr_map_ovr = parse_clr_map_override(&slide_root);
        let effective_clr_map = slide_clr_map_ovr
            .as_ref()
            .or_else(|| layout_entry.and_then(|(l, _)| l.clr_map_ovr.as_ref()))
            .or_else(|| master_entry.map(|(m, _)| &m.clr_map))
            .cloned()
            .unwrap_or_default();

        let style_ctx = SlideStyleContext {
            theme,
            clr_map: &effective_clr_map,
            presentation_default: pres_default_text_style.as_ref(),
            master: master_entry.map(|(m, _)| m),
            layout: layout_entry.map(|(l, _)| l),
        };

        let c_sld = slide_root.child("cSld");
        let slide_bg = c_sld.and_then(|c| parse_background(c, theme, &effective_clr_map));
        let background = style_ctx.resolve_background(slide_bg);

        // Audit slide-level animations, 3D effects, and audio/video.
        audit_slide_level_losses(
            &slide_root,
            slide_idx as u32,
            &sref.part_path,
            &mut loss_report,
        );

        let mut elements = Vec::new();
        if let Some(sp_tree) = c_sld.and_then(|c| c.child("spTree")) {
            let mut ctx = ParseCtx {
                pkg,
                media: &media,
                style: &style_ctx,
                limits,
                slide_index: slide_idx as u32,
                owner_part: &sref.part_path,
                id_prefix: format!("slide:{slide_idx}"),
                slide_w_pt,
                slide_h_pt,
                loss_report: Some(&mut loss_report),
                skip_placeholders: false,
                force_header_footer: false,
            };
            parse_sp_tree_children(sp_tree, &mut ctx, 0, &mut elements)?;
        }

        // Collect non-placeholder decorative shapes inherited from master & layout
        // (e.g. layout/master footer text boxes like `pptx-09`).
        let slide_show_master_sp = slide_root
            .attr("showMasterSp")
            .is_none_or(|v| v != "0" && !v.eq_ignore_ascii_case("false"));
        let mut inherited_elements = Vec::new();
        if slide_show_master_sp {
            let layout_allows_master = layout_entry.is_none_or(|(l, _)| l.show_master_sp);
            if layout_allows_master {
                if let Some((master_style, master_root)) = master_entry {
                    if let Some(sp_tree) = master_root.child("cSld").and_then(|c| c.child("spTree"))
                    {
                        let mut ctx = ParseCtx {
                            pkg,
                            media: &media,
                            style: &style_ctx,
                            limits,
                            slide_index: slide_idx as u32,
                            owner_part: &master_style.part_path,
                            id_prefix: format!("slide:{slide_idx}:master"),
                            slide_w_pt,
                            slide_h_pt,
                            loss_report: None,
                            skip_placeholders: true,
                            force_header_footer: true,
                        };
                        parse_sp_tree_children(sp_tree, &mut ctx, 0, &mut inherited_elements)?;
                    }
                }
            }
            if let Some((layout_style, layout_root)) = layout_entry {
                if let Some(sp_tree) = layout_root.child("cSld").and_then(|c| c.child("spTree")) {
                    let mut ctx = ParseCtx {
                        pkg,
                        media: &media,
                        style: &style_ctx,
                        limits,
                        slide_index: slide_idx as u32,
                        owner_part: &layout_style.part_path,
                        id_prefix: format!("slide:{slide_idx}:layout"),
                        slide_w_pt,
                        slide_h_pt,
                        loss_report: None,
                        skip_placeholders: true,
                        force_header_footer: true,
                    };
                    parse_sp_tree_children(sp_tree, &mut ctx, 0, &mut inherited_elements)?;
                }
            }
        }

        // Parse slide notes text if a notesSlide relationship exists.
        let notes_text = pkg
            .find_rel_target_by_type_suffix(&sref.part_path, "/notesSlide")
            .and_then(|np| pkg.get_xml(&np).ok())
            .and_then(|xml| parse_xml_tree(xml, limits).ok())
            .map(|root| extract_plain_notes_text(&root))
            .unwrap_or_default();

        slides.push(SlideModel {
            slide_id: sref.slide_id,
            part_path: sref.part_path.clone(),
            background,
            elements,
            inherited_elements,
            notes_text,
        });
    }

    Ok(OssPresentation {
        document_id,
        slide_width_emu: pkg.slide_width_emu,
        slide_height_emu: pkg.slide_height_emu,
        slides,
        media,
        loss_report,
    })
}

struct ParseCtx<'a> {
    pkg: &'a OoxmlSlidePackage,
    media: &'a HashMap<String, MediaAsset>,
    style: &'a SlideStyleContext<'a>,
    limits: &'a OssSlideLimits,
    slide_index: u32,
    owner_part: &'a str,
    id_prefix: String,
    slide_w_pt: f64,
    slide_h_pt: f64,
    loss_report: Option<&'a mut SlideFeatureLossReport>,
    skip_placeholders: bool,
    force_header_footer: bool,
}

fn parse_sp_tree_children(
    container: &XmlNode,
    ctx: &mut ParseCtx<'_>,
    group_depth: usize,
    out: &mut Vec<SlideElement>,
) -> Result<(), ConsorsOfficeError> {
    for (child_idx, child) in container.children.iter().enumerate() {
        match child.local.as_str() {
            "sp" => {
                if let Some(el) = parse_shape(child, child_idx, ctx, false) {
                    out.push(SlideElement::Shape(el));
                }
            }
            "cxnSp" => {
                if let Some(el) = parse_shape(child, child_idx, ctx, true) {
                    out.push(SlideElement::Shape(el));
                }
            }
            "grpSp" => {
                let next_depth = group_depth + 1;
                if next_depth > ctx.limits.max_group_depth {
                    return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                        "슬라이드 {}의 그룹 도형(p:grpSp) 중첩 깊이({next_depth})가 허용 상한({})을 초과했습니다.",
                        ctx.slide_index + 1,
                        ctx.limits.max_group_depth
                    )));
                }
                let grp = parse_group(child, child_idx, ctx, next_depth)?;
                out.push(SlideElement::Group(grp));
            }
            "graphicFrame" => {
                if let Some(tbl) = parse_graphic_frame(child, child_idx, ctx)? {
                    out.push(SlideElement::Table(tbl));
                }
            }
            "pic" => {
                if let Some(pic) = parse_picture(child, child_idx, ctx) {
                    out.push(SlideElement::Picture(pic));
                }
            }
            "AlternateContent" => {
                // Prefer `mc:Choice` if it yields renderable elements; otherwise fall back to
                // `mc:Fallback` without duplicating content.
                let mut choice_els = Vec::new();
                if let Some(choice) = child.child("Choice") {
                    parse_sp_tree_children(choice, ctx, group_depth, &mut choice_els)?;
                }
                if !choice_els.is_empty() {
                    out.extend(choice_els);
                } else if let Some(fallback) = child.child("Fallback") {
                    parse_sp_tree_children(fallback, ctx, group_depth, out)?;
                }
            }
            _ => {}
        }
    }
    Ok(())
}

fn parse_shape(
    sp: &XmlNode,
    child_idx: usize,
    ctx: &ParseCtx<'_>,
    is_connector: bool,
) -> Option<ShapeModel> {
    let placeholder = if is_connector {
        None
    } else {
        parse_placeholder_key(sp)
    };
    if ctx.skip_placeholders && placeholder.is_some() {
        return None;
    }

    let nv_tag = if is_connector { "nvCxnSpPr" } else { "nvSpPr" };
    let c_nv_pr = sp.child(nv_tag).and_then(|nv| nv.child("cNvPr"));
    let shape_id = c_nv_pr
        .and_then(|n| n.attr("id"))
        .map_or_else(|| child_idx.to_string(), str::to_string);
    let name = c_nv_pr
        .and_then(|n| n.attr("name"))
        .unwrap_or("")
        .to_string();
    let source_node_id = format!("{}:sp:{shape_id}_{child_idx}", ctx.id_prefix);

    let sp_pr = sp.child("spPr");
    let local_xfrm = sp_pr.and_then(|n| n.child("xfrm")).map(parse_xfrm);
    let effective_xfrm = match local_xfrm {
        Some(xf) if xf.has_extent() => Some(xf),
        _ => placeholder
            .as_ref()
            .and_then(|ph| ctx.style.resolve_placeholder_xfrm(ph))
            .or(local_xfrm),
    };
    let bbox_pt = effective_xfrm.map_or_else(
        || fallback_shape_rect(placeholder.as_ref(), ctx.slide_w_pt, ctx.slide_h_pt),
        XfrmEmu::to_rect_pt,
    );

    let geometry = if is_connector {
        ShapeGeometry::Line
    } else {
        parse_geometry(sp_pr)
    };

    let resolve_blip = |r_id: &str| -> Option<String> {
        let rel = ctx.pkg.resolve_rel(ctx.owner_part, r_id)?;
        if rel.is_external {
            return None;
        }
        ctx.pkg.canonical_path(&rel.target)
    };

    let local_fill = sp_pr.and_then(|n| {
        parse_fill_from_container(n, ctx.style.theme, ctx.style.clr_map, &resolve_blip)
    });
    let style_node = sp.child("style");
    let style_fill_color = style_node.and_then(|s| s.child("fillRef")).and_then(|fr| {
        let idx = fr
            .attr("idx")
            .and_then(|v| v.parse::<u32>().ok())
            .unwrap_or(0);
        if idx == 0 {
            None
        } else {
            parse_color_from_container(fr, ctx.style.theme, ctx.style.clr_map)
        }
    });
    let fill = local_fill
        .or_else(|| {
            placeholder
                .as_ref()
                .and_then(|ph| ctx.style.resolve_placeholder_fill(ph))
        })
        .or_else(|| style_fill_color.map(|color| FillSpec::Solid { color }))
        .unwrap_or(FillSpec::None);

    let local_stroke = sp_pr
        .and_then(|n| n.child("ln"))
        .and_then(|ln| parse_stroke_from_ln(ln, ctx.style.theme, ctx.style.clr_map));
    let style_stroke = style_node.and_then(|s| s.child("lnRef")).and_then(|lr| {
        let idx = lr
            .attr("idx")
            .and_then(|v| v.parse::<u32>().ok())
            .unwrap_or(0);
        if idx == 0 {
            return None;
        }
        let color = parse_color_from_container(lr, ctx.style.theme, ctx.style.clr_map)?;
        Some(StrokeSpec {
            color,
            width_pt: 0.75,
        })
    });
    let stroke = local_stroke
        .or_else(|| {
            placeholder
                .as_ref()
                .and_then(|ph| ctx.style.resolve_placeholder_stroke(ph))
        })
        .or(style_stroke);

    let shape_font_color = style_node
        .and_then(|s| s.child("fontRef"))
        .and_then(|fr| parse_color_from_container(fr, ctx.style.theme, ctx.style.clr_map));

    let paragraphs = sp
        .child("txBody")
        .map(|tb| {
            parse_text_body(
                tb,
                &source_node_id,
                placeholder.as_ref(),
                shape_font_color,
                ctx.style,
            )
        })
        .unwrap_or_default();

    let is_header_footer = ctx.force_header_footer
        || placeholder
            .as_ref()
            .is_some_and(PlaceholderKey::is_header_footer);

    // Skip non-placeholder inherited shapes that have neither visible visuals nor text.
    if ctx.skip_placeholders
        && paragraphs.iter().all(|p| p.runs.is_empty())
        && matches!(fill, FillSpec::None)
        && stroke.is_none()
    {
        return None;
    }

    Some(ShapeModel {
        source_node_id,
        byte_range: Some(sp.byte_range),
        name,
        placeholder,
        bbox_pt,
        geometry,
        fill,
        stroke,
        paragraphs,
        is_header_footer,
    })
}

fn parse_group(
    grp: &XmlNode,
    child_idx: usize,
    ctx: &mut ParseCtx<'_>,
    depth: usize,
) -> Result<GroupModel, ConsorsOfficeError> {
    let c_nv_pr = grp.child("nvGrpSpPr").and_then(|nv| nv.child("cNvPr"));
    let grp_id = c_nv_pr
        .and_then(|n| n.attr("id"))
        .map_or_else(|| child_idx.to_string(), str::to_string);
    let name = c_nv_pr
        .and_then(|n| n.attr("name"))
        .unwrap_or("")
        .to_string();
    let source_node_id = format!("{}:grp:{grp_id}_{child_idx}", ctx.id_prefix);

    let xfrm = grp
        .child("grpSpPr")
        .and_then(|p| p.child("xfrm"))
        .map(parse_xfrm)
        .unwrap_or_default();
    let bbox_pt = xfrm.to_rect_pt();
    let child_off_pt = (
        emu_to_pt(xfrm.ch_x.unwrap_or(0)),
        emu_to_pt(xfrm.ch_y.unwrap_or(0)),
    );
    let child_ext_pt = (
        emu_to_pt(xfrm.ch_cx.unwrap_or(xfrm.cx).max(0)),
        emu_to_pt(xfrm.ch_cy.unwrap_or(xfrm.cy).max(0)),
    );

    let prev_prefix = std::mem::replace(&mut ctx.id_prefix, source_node_id.clone());
    let mut children = Vec::new();
    let res = parse_sp_tree_children(grp, ctx, depth, &mut children);
    ctx.id_prefix = prev_prefix;
    res?;

    Ok(GroupModel {
        source_node_id,
        byte_range: Some(grp.byte_range),
        name,
        bbox_pt,
        child_off_pt,
        child_ext_pt,
        depth,
        children,
    })
}

fn parse_graphic_frame(
    frame: &XmlNode,
    child_idx: usize,
    ctx: &mut ParseCtx<'_>,
) -> Result<Option<TableModel>, ConsorsOfficeError> {
    let c_nv_pr = frame
        .child("nvGraphicFramePr")
        .and_then(|nv| nv.child("cNvPr"));
    let frame_id = c_nv_pr
        .and_then(|n| n.attr("id"))
        .map_or_else(|| child_idx.to_string(), str::to_string);
    let name = c_nv_pr
        .and_then(|n| n.attr("name"))
        .unwrap_or("")
        .to_string();
    let source_node_id = format!("{}:tbl:{frame_id}_{child_idx}", ctx.id_prefix);

    let xfrm = frame.child("xfrm").map(parse_xfrm).unwrap_or_default();
    let bbox_pt = if xfrm.has_extent() {
        xfrm.to_rect_pt()
    } else {
        RectPt::new(
            36.0,
            72.0,
            (ctx.slide_w_pt - 72.0).max(120.0),
            (ctx.slide_h_pt - 144.0).max(80.0),
        )
    };

    let Some(graphic_data) = frame.child("graphic").and_then(|g| g.child("graphicData")) else {
        return Ok(None);
    };
    let uri = graphic_data.attr("uri").unwrap_or("");

    // Detect Charts, SmartArt, and OLE objects and record them in SlideFeatureLossReport.
    if uri.contains("/chart") || graphic_data.child("chart").is_some() {
        if let Some(ref mut report) = ctx.loss_report {
            let chart_rel = graphic_data
                .child("chart")
                .and_then(|c| c.attr("r:id").or_else(|| c.attr("id")))
                .and_then(|rid| ctx.pkg.resolve_rel(ctx.owner_part, rid))
                .map_or_else(|| "chart".to_string(), |rel| rel.target.clone());
            report.record(
                SlideUnsupportedFeatureKind::Chart,
                ctx.slide_index,
                ctx.owner_part,
                1,
                format!("DrawingML 차트({chart_rel})"),
            );
        }
        return Ok(None);
    }
    if uri.contains("/diagram") || graphic_data.child("relIds").is_some() {
        if let Some(ref mut report) = ctx.loss_report {
            report.record(
                SlideUnsupportedFeatureKind::SmartArt,
                ctx.slide_index,
                ctx.owner_part,
                1,
                "DrawingML SmartArt(dgm:relIds)".to_string(),
            );
        }
        return Ok(None);
    }
    if uri.contains("/ole") || graphic_data.child("oleObj").is_some() {
        if let Some(ref mut report) = ctx.loss_report {
            report.record(
                SlideUnsupportedFeatureKind::EmbeddedOle,
                ctx.slide_index,
                ctx.owner_part,
                1,
                "포함된 OLE 개체".to_string(),
            );
        }
        return Ok(None);
    }

    let Some(tbl) = graphic_data.child("tbl") else {
        return Ok(None);
    };
    let col_widths_emu: Vec<i64> = tbl
        .child("tblGrid")
        .map(|grid| {
            grid.children_named("gridCol")
                .map(|c| c.attr("w").and_then(|v| v.parse::<i64>().ok()).unwrap_or(0))
                .collect()
        })
        .unwrap_or_default();

    if col_widths_emu.len() > ctx.limits.max_table_cols {
        return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
            "슬라이드 {} 표('{}')의 열 수({})가 허용 상한({})을 초과했습니다.",
            ctx.slide_index + 1,
            source_node_id,
            col_widths_emu.len(),
            ctx.limits.max_table_cols
        )));
    }

    let noop = |_: &str| None;
    let mut rows = Vec::new();
    let mut max_seen_cols = col_widths_emu.len();
    let mut span_cells_budget: usize = 0;

    for (row_idx, tr) in tbl.children_named("tr").enumerate() {
        if row_idx >= ctx.limits.max_table_rows {
            return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                "슬라이드 {} 표('{}')의 행 수가 허용 상한({})을 초과했습니다.",
                ctx.slide_index + 1,
                source_node_id,
                ctx.limits.max_table_rows
            )));
        }
        let height_emu = tr
            .attr("h")
            .and_then(|v| v.parse::<i64>().ok())
            .unwrap_or(370_840);
        let mut cells = Vec::new();
        for (col_idx, tc) in tr.children_named("tc").enumerate() {
            if col_idx >= ctx.limits.max_table_cols {
                return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                    "슬라이드 {} 표('{}')의 행 {} 셀 수가 열 상한({})을 초과했습니다.",
                    ctx.slide_index + 1,
                    source_node_id,
                    row_idx + 1,
                    ctx.limits.max_table_cols
                )));
            }
            let cell_id = format!("{source_node_id}:r{row_idx}c{col_idx}");
            let grid_span = tc
                .attr("gridSpan")
                .and_then(|v| v.parse::<usize>().ok())
                .unwrap_or(1)
                .max(1);
            let row_span = tc
                .attr("rowSpan")
                .and_then(|v| v.parse::<usize>().ok())
                .unwrap_or(1)
                .max(1);
            if grid_span > ctx.limits.max_table_cols || row_span > ctx.limits.max_table_rows {
                return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                    "슬라이드 {} 표('{}') 셀('{cell_id}') 병합 범위({row_span}x{grid_span})가 허용 상한을 초과했습니다.",
                    ctx.slide_index + 1,
                    source_node_id
                )));
            }
            let cell_area = row_span.checked_mul(grid_span).ok_or_else(|| {
                ConsorsOfficeError::ResourceBudgetExceeded(format!(
                    "슬라이드 {} 표('{}') 셀('{cell_id}') 병합 면적이 오버플로했습니다.",
                    ctx.slide_index + 1,
                    source_node_id
                ))
            })?;
            span_cells_budget = span_cells_budget.saturating_add(cell_area);
            if span_cells_budget > ctx.limits.max_table_cells {
                return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                    "슬라이드 {} 표('{}')의 누적 셀 병합 수({span_cells_budget})가 허용 상한({})을 초과했습니다.",
                    ctx.slide_index + 1,
                    source_node_id,
                    ctx.limits.max_table_cells
                )));
            }
            let h_merge = tc
                .attr("hMerge")
                .is_some_and(|v| v == "1" || v.eq_ignore_ascii_case("true"));
            let v_merge = tc
                .attr("vMerge")
                .is_some_and(|v| v == "1" || v.eq_ignore_ascii_case("true"));

            let tc_pr = tc.child("tcPr");
            let fill = tc_pr
                .and_then(|p| {
                    parse_fill_from_container(p, ctx.style.theme, ctx.style.clr_map, &noop)
                })
                .unwrap_or(FillSpec::None);
            let borders = tc_pr.map_or_else(TableCellBorders::default, |p| TableCellBorders {
                left: p
                    .child("lnL")
                    .and_then(|ln| parse_stroke_from_ln(ln, ctx.style.theme, ctx.style.clr_map)),
                right: p
                    .child("lnR")
                    .and_then(|ln| parse_stroke_from_ln(ln, ctx.style.theme, ctx.style.clr_map)),
                top: p
                    .child("lnT")
                    .and_then(|ln| parse_stroke_from_ln(ln, ctx.style.theme, ctx.style.clr_map)),
                bottom: p
                    .child("lnB")
                    .and_then(|ln| parse_stroke_from_ln(ln, ctx.style.theme, ctx.style.clr_map)),
            });

            let paragraphs = tc
                .child("txBody")
                .map(|tb| parse_text_body(tb, &cell_id, None, None, ctx.style))
                .unwrap_or_default();

            cells.push(TableCellModel {
                source_node_id: cell_id,
                byte_range: Some(tc.byte_range),
                grid_span,
                row_span,
                h_merge,
                v_merge,
                fill,
                borders,
                paragraphs,
            });
        }
        max_seen_cols = max_seen_cols.max(cells.len());
        rows.push(TableRowModel { height_emu, cells });
    }

    let grid_cells = rows.len().checked_mul(max_seen_cols).ok_or_else(|| {
        ConsorsOfficeError::ResourceBudgetExceeded(format!(
            "슬라이드 {} 표('{}') 그리드 크기가 오버플로했습니다.",
            ctx.slide_index + 1,
            source_node_id
        ))
    })?;
    if grid_cells > ctx.limits.max_table_cells {
        return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
            "슬라이드 {} 표('{}')의 논리 그리드 셀 수({grid_cells})가 허용 상한({})을 초과했습니다.",
            ctx.slide_index + 1,
            source_node_id,
            ctx.limits.max_table_cells
        )));
    }

    Ok(Some(TableModel {
        source_node_id,
        byte_range: Some(frame.byte_range),
        name,
        bbox_pt,
        col_widths_emu,
        rows,
    }))
}

fn parse_picture(pic: &XmlNode, child_idx: usize, ctx: &ParseCtx<'_>) -> Option<PictureModel> {
    let c_nv_pr = pic.child("nvPicPr").and_then(|nv| nv.child("cNvPr"));
    let pic_id = c_nv_pr
        .and_then(|n| n.attr("id"))
        .map_or_else(|| child_idx.to_string(), str::to_string);
    let name = c_nv_pr
        .and_then(|n| n.attr("name"))
        .unwrap_or("")
        .to_string();
    let source_node_id = format!("{}:pic:{pic_id}_{child_idx}", ctx.id_prefix);

    let r_id = pic
        .child("blipFill")
        .and_then(|bf| bf.child("blip"))
        .and_then(|b| b.attr("r:embed").or_else(|| b.attr("embed")))?;
    let rel = ctx.pkg.resolve_rel(ctx.owner_part, r_id)?;
    if rel.is_external {
        return None;
    }
    let resource_id = ctx.pkg.canonical_path(&rel.target)?;

    let (natural_width_px, natural_height_px) = ctx
        .media
        .get(&resource_id)
        .map_or((1, 1), |m| (m.width_px.max(1), m.height_px.max(1)));

    let sp_pr = pic.child("spPr");
    let placeholder = pic
        .child("nvPicPr")
        .and_then(|nv| nv.child("nvPr"))
        .and_then(|nv_pr| nv_pr.child("ph"))
        .map(|ph| PlaceholderKey {
            ph_type: ph.attr("type").map(str::to_string),
            idx: ph.attr("idx").and_then(|v| v.parse::<u32>().ok()),
        });
    let local_xfrm = sp_pr.and_then(|n| n.child("xfrm")).map(parse_xfrm);
    let effective_xfrm = match local_xfrm {
        Some(xf) if xf.has_extent() => Some(xf),
        _ => placeholder
            .as_ref()
            .and_then(|ph| ctx.style.resolve_placeholder_xfrm(ph))
            .or(local_xfrm),
    };
    let bbox_pt =
        effective_xfrm.map_or_else(|| RectPt::new(36.0, 36.0, 120.0, 90.0), XfrmEmu::to_rect_pt);

    let src_rect = pic
        .child("blipFill")
        .and_then(|bf| bf.child("srcRect"))
        .and_then(|sr| {
            let l = sr
                .attr("l")
                .and_then(|v| v.parse::<i32>().ok())
                .unwrap_or(0);
            let t = sr
                .attr("t")
                .and_then(|v| v.parse::<i32>().ok())
                .unwrap_or(0);
            let r = sr
                .attr("r")
                .and_then(|v| v.parse::<i32>().ok())
                .unwrap_or(0);
            let b = sr
                .attr("b")
                .and_then(|v| v.parse::<i32>().ok())
                .unwrap_or(0);
            (l != 0 || t != 0 || r != 0 || b != 0).then_some([l, t, r, b])
        });

    Some(PictureModel {
        source_node_id,
        byte_range: Some(pic.byte_range),
        name,
        bbox_pt,
        resource_id,
        natural_width_px,
        natural_height_px,
        opacity: 1.0,
        src_rect,
    })
}

fn parse_text_body(
    tx_body: &XmlNode,
    parent_id: &str,
    placeholder: Option<&PlaceholderKey>,
    shape_font_color: Option<ColorRgba>,
    style: &SlideStyleContext<'_>,
) -> Vec<ParagraphModel> {
    let shape_lst_style = tx_body
        .child("lstStyle")
        .map(|ls| parse_list_style(ls, style.theme, style.clr_map))
        .unwrap_or_default();

    let mut paragraphs = Vec::new();
    for (p_idx, p_node) in tx_body.children_named("p").enumerate() {
        let p_pr_node = p_node.child("pPr");
        let level = p_pr_node
            .and_then(|p| p.attr("lvl"))
            .and_then(|v| v.parse::<u8>().ok())
            .unwrap_or(0)
            .min(8);
        let p_pr = p_pr_node
            .map(|p| parse_p_pr(p, style.theme, style.clr_map))
            .unwrap_or_default();

        let empty_r_pr = TextStyleProps::default();
        let para_base = style.resolve_text_props(&TextResolveQuery {
            placeholder,
            shape_font_color,
            shape_lst_style: &shape_lst_style,
            p_pr: &p_pr,
            r_pr: &empty_r_pr,
            level,
        });

        let mut runs = Vec::new();
        let mut run_idx: usize = 0;
        for child in &p_node.children {
            match child.local.as_str() {
                "r" | "fld" => {
                    let Some(t_node) = child.child("t") else {
                        continue;
                    };
                    if t_node.text.is_empty() {
                        continue;
                    }
                    let r_pr = child
                        .child("rPr")
                        .map(|r| parse_r_pr(r, style.theme, style.clr_map))
                        .unwrap_or_default();
                    let resolved = style.resolve_text_props(&TextResolveQuery {
                        placeholder,
                        shape_font_color,
                        shape_lst_style: &shape_lst_style,
                        p_pr: &p_pr,
                        r_pr: &r_pr,
                        level,
                    });
                    let requested_font = style.pick_requested_font(&resolved, &t_node.text);
                    let font_size_pt = resolved.font_size_pt.unwrap_or(18.0).clamp(1.0, 400.0);
                    let weight = if resolved.bold.unwrap_or(false) {
                        700
                    } else {
                        400
                    };
                    let italic = resolved.italic.unwrap_or(false);
                    let color = resolved.color.unwrap_or(ColorRgba::BLACK);

                    runs.push(TextRunModel {
                        source_node_id: format!("{parent_id}:p{p_idx}:r{run_idx}"),
                        byte_range: Some(t_node.byte_range),
                        text: t_node.text.clone(),
                        requested_font,
                        font_size_pt,
                        weight,
                        italic,
                        color,
                    });
                    run_idx += 1;
                }
                _ => {}
            }
        }

        paragraphs.push(ParagraphModel {
            level,
            align: para_base.align.unwrap_or(TextAlign::Left),
            bullet: para_base.bullet,
            runs,
        });
    }
    paragraphs
}

fn parse_geometry(sp_pr: Option<&XmlNode>) -> ShapeGeometry {
    let Some(prst) = sp_pr
        .and_then(|p| p.child("prstGeom"))
        .and_then(|g| g.attr("prst"))
    else {
        return ShapeGeometry::Rect;
    };
    match prst {
        "rect" => ShapeGeometry::Rect,
        "roundRect" => ShapeGeometry::RoundRect { corner_ratio: 0.16 },
        "ellipse" => ShapeGeometry::Ellipse,
        "line" | "straightConnector1" => ShapeGeometry::Line,
        other => ShapeGeometry::Other {
            preset: other.to_string(),
        },
    }
}

fn fallback_shape_rect(ph: Option<&PlaceholderKey>, slide_w: f64, slide_h: f64) -> RectPt {
    let margin = 36.0;
    let w = (slide_w - margin * 2.0).max(100.0);
    match ph.and_then(|p| p.ph_type.as_deref()) {
        Some("title" | "ctrTitle") => RectPt::new(margin, margin, w, (slide_h * 0.18).max(40.0)),
        Some("ftr" | "dt" | "sldNum") => {
            RectPt::new(margin, (slide_h - 36.0).max(0.0), w * 0.5, 24.0)
        }
        _ => RectPt::new(margin, slide_h * 0.22, w, (slide_h * 0.65).max(80.0)),
    }
}

fn audit_slide_level_losses(
    slide_root: &XmlNode,
    slide_index: u32,
    part_path: &str,
    loss_report: &mut SlideFeatureLossReport,
) {
    let mut animations = 0usize;
    let mut effects_3d = 0usize;
    let mut audio_video = 0usize;

    let mut stack = vec![slide_root];
    while let Some(node) = stack.pop() {
        match node.local.as_str() {
            "timing" => animations += 1,
            "sp3d" | "scene3d" => effects_3d += 1,
            "audioFile" | "videoFile" | "wavAudioFile" | "quickTimeFile" => audio_video += 1,
            _ => {}
        }
        for child in &node.children {
            stack.push(child);
        }
    }

    if animations > 0 {
        loss_report.record(
            SlideUnsupportedFeatureKind::Animation,
            slide_index,
            part_path,
            animations,
            "PresentationML <p:timing> 애니메이션 시퀀스".to_string(),
        );
    }
    if effects_3d > 0 {
        loss_report.record(
            SlideUnsupportedFeatureKind::Effect3D,
            slide_index,
            part_path,
            effects_3d,
            "DrawingML 3D 장면/도형 효과(sp3d/scene3d)".to_string(),
        );
    }
    if audio_video > 0 {
        loss_report.record(
            SlideUnsupportedFeatureKind::AudioVideo,
            slide_index,
            part_path,
            audio_video,
            "포함된 오디오/비디오 미디어 참조".to_string(),
        );
    }
}

fn extract_plain_notes_text(root: &XmlNode) -> Vec<String> {
    let mut out = Vec::new();
    let mut stack = vec![root];
    while let Some(node) = stack.pop() {
        if node.local == "t" && !node.text.trim().is_empty() {
            out.push(node.text.clone());
        }
        for child in node.children.iter().rev() {
            stack.push(child);
        }
    }
    out
}

fn index_media_assets(pkg: &OoxmlSlidePackage) -> HashMap<String, MediaAsset> {
    let mut assets = HashMap::new();
    for (path, bytes) in pkg.iter_parts_with_prefix("ppt/media/") {
        let (width_px, height_px) = probe_image_dimensions(bytes).unwrap_or((1, 1));
        assets.insert(
            path.to_string(),
            MediaAsset {
                part_path: path.to_string(),
                byte_len: bytes.len(),
                width_px,
                height_px,
            },
        );
    }
    assets
}

/// Fast, allocation-free header probe for PNG, GIF, WebP, and JPEG image dimensions.
fn probe_image_dimensions(bytes: &[u8]) -> Option<(u32, u32)> {
    // PNG: 8-byte signature + IHDR length(4) + "IHDR"(4) + width(4) + height(4)
    if bytes.len() >= 24 && bytes[..8] == [0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A] {
        let w = u32::from_be_bytes([bytes[16], bytes[17], bytes[18], bytes[19]]);
        let h = u32::from_be_bytes([bytes[20], bytes[21], bytes[22], bytes[23]]);
        if w > 0 && h > 0 {
            return Some((w, h));
        }
    }
    // GIF87a / GIF89a
    if bytes.len() >= 10 && (&bytes[..6] == b"GIF87a" || &bytes[..6] == b"GIF89a") {
        let w = u32::from(u16::from_le_bytes([bytes[6], bytes[7]]));
        let h = u32::from(u16::from_le_bytes([bytes[8], bytes[9]]));
        if w > 0 && h > 0 {
            return Some((w, h));
        }
    }
    // JPEG SOF0..SOF2
    if bytes.len() >= 4 && bytes[0] == 0xFF && bytes[1] == 0xD8 {
        let mut i = 2usize;
        while i + 9 < bytes.len() {
            if bytes[i] != 0xFF {
                break;
            }
            let marker = bytes[i + 1];
            i += 2;
            if marker == 0xD9 || marker == 0xDA {
                break;
            }
            if i + 2 > bytes.len() {
                break;
            }
            let seg_len = usize::from(u16::from_be_bytes([bytes[i], bytes[i + 1]]));
            if seg_len < 2 || i + seg_len > bytes.len() {
                break;
            }
            if matches!(marker, 0xC0..=0xC3) && seg_len >= 7 {
                let h = u32::from(u16::from_be_bytes([bytes[i + 3], bytes[i + 4]]));
                let w = u32::from(u16::from_be_bytes([bytes[i + 5], bytes[i + 6]]));
                if w > 0 && h > 0 {
                    return Some((w, h));
                }
            }
            i += seg_len;
        }
    }
    None
}
