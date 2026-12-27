//! Shape-level DrawingML effect reader (`a:reflection`, `a:glow`, `a:softEdge`, `a:sp3d/a:bevelT`)
//! split from `pptx_ext_read.rs` to keep modules concise (PD-488).

use super::super::theme_color::{PptxClrMap, PptxThemePalette};
use crate::rich_slide::emu_to_pt;
use crate::rich_slide_ext::{
    ShapeEffects, TextGlow, TextReflection, BEVEL_PRESETS, MAX_BEVEL_PT, MAX_GLOW_PT,
    MAX_REFLECTION_DIST_PT, MAX_SOFT_EDGE_PT,
};
use crate::xml_stream::{attr, local_name as loc, Attrs, XmlEvent};

fn fnum(attrs: &Attrs<'_>, key: &str) -> Option<f64> {
    attr(attrs, key)
        .and_then(|v| v.trim().parse::<f64>().ok())
        .filter(|v| v.is_finite())
}

fn pct_from_milli(attrs: &Attrs<'_>, key: &str, default: u8) -> u8 {
    fnum(attrs, key).map_or(default, |v| (v / 1_000.0).clamp(0.0, 100.0).round() as u8)
}

/// Parses shape-level reflection, glow, soft edge and 3D top bevel from a shape's XML events
/// (skipping text-run `rPr` subtrees which belong to `text_fx.rs`).
pub(crate) fn scan_shape_fx(
    events: &[XmlEvent<'_>],
    palette: &PptxThemePalette,
    clr_map: &PptxClrMap,
) -> Option<ShapeEffects> {
    let mut sfx = ShapeEffects::default();
    let mut stack: Vec<&str> = Vec::new();
    for (i, ev) in events.iter().enumerate() {
        match ev {
            XmlEvent::Start { name, attrs } => {
                let ln = loc(name);
                let parent = stack.last().copied().unwrap_or("");
                let in_shape_props = stack.contains(&"spPr")
                    && !stack.contains(&"txBody")
                    && !stack.contains(&"rPr")
                    && !stack.contains(&"defRPr")
                    && !stack.contains(&"endParaRPr");
                if in_shape_props {
                    match (ln, parent) {
                        ("reflection", "effectLst") if sfx.reflection.is_none() => {
                            sfx.reflection = Some(TextReflection {
                                alpha_pct: pct_from_milli(attrs, "stA", 50),
                                dist_pt: emu_to_pt(fnum(attrs, "dist").unwrap_or(0.0))
                                    .clamp(0.0, MAX_REFLECTION_DIST_PT),
                                size_pct: pct_from_milli(attrs, "endPos", 40),
                            });
                        }
                        ("glow", "effectLst") if sfx.glow.is_none() => {
                            let rad = emu_to_pt(fnum(attrs, "rad").unwrap_or(0.0))
                                .clamp(0.0, MAX_GLOW_PT);
                            if rad > 0.0 {
                                sfx.glow = Some(TextGlow {
                                    color: "FFC000".to_string(),
                                    alpha_pct: 60,
                                    radius_pt: rad,
                                });
                            }
                        }
                        (c, "glow") if super::is_color(c) => {
                            if let (Some(g), Some((hex, alpha))) = (
                                sfx.glow.as_mut(),
                                super::color_at(events, i, palette, clr_map),
                            ) {
                                g.color = hex;
                                if let Some(a) = alpha {
                                    g.alpha_pct = a;
                                }
                            }
                        }
                        ("softEdge", "effectLst") if sfx.soft_edge_pt.is_none() => {
                            let rad = emu_to_pt(fnum(attrs, "rad").unwrap_or(0.0))
                                .clamp(0.0, MAX_SOFT_EDGE_PT);
                            if rad > 0.0 {
                                sfx.soft_edge_pt = Some(rad);
                            }
                        }
                        ("bevelT", "sp3d") if sfx.bevel_preset.is_none() => {
                            let prst = attr(attrs, "prst")
                                .map(|s| s.into_owned())
                                .filter(|p| BEVEL_PRESETS.contains(&p.as_str()))
                                .unwrap_or_else(|| "circle".to_string());
                            let w = fnum(attrs, "w")
                                .or_else(|| fnum(attrs, "h"))
                                .map(|v| emu_to_pt(v).clamp(0.5, MAX_BEVEL_PT))
                                .unwrap_or(6.0);
                            sfx.bevel_preset = Some(prst);
                            sfx.bevel_pt = Some(w);
                        }
                        _ => {}
                    }
                }
                stack.push(ln);
            }
            XmlEvent::End(_) => {
                stack.pop();
            }
            XmlEvent::Text(_) => {}
        }
    }
    (!sfx.is_empty()).then_some(sfx)
}
