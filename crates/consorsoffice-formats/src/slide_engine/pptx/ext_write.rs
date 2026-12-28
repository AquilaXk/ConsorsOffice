//! PresentationML writers for the slide extensions of [`crate::SlideExt`] (`PD-415`): background, rotation and
//! flip, outline dash, outer shadow, paragraph format, header/footer fields and the animation timeline.
//!
//! Clean-room specification (`ECMA-376-1` §§19.3, 19.5, 20.1, 21.1):
//! - DrawingML angle unit `1/60000` degree (`ANGLE_UNIT = 60_000.0`), opacity `1/1000` percent,
//!   paragraph line spacing `spcPct` in `1/1000` percent, shadow blur/distance in EMU.
//! - Background fills (`p:bg`/`p:bgPr`), lines (`a:ln`), outer shadow (`a:outerShdw`), bullets
//!   (`a:buChar`/`a:buAutoNum`), and timing tree (`p:timing`/`p:tnLst`/`p:mainSeq`/`interactiveSeq`).

use std::collections::{HashMap, HashSet};
use std::fmt::Write;

use super::master::footer_placeholder_specs;
use super::parity_ext::{media_timing_with_opts, write_anim_sound};
use crate::rich_image_writers::MediaParts;
use crate::rich_slide::{pt_to_emu, SlideTextAlign};
use crate::rich_slide_ext::{
    hex6, AnimClass, AnimDir, AnimEffect, AnimStart, ElementFx, MediaPlaybackOpts, SlideAnim,
    SlideBackground, SlideBullet, SlideDash, SlideDate, SlideExt, SlideParaFmt, SlideShadow,
    SHAPE_FILTERS, SPLIT_FILTERS,
};

mod text_fx;
use crate::rich_slide_media::{ClipParts, MediaKind};
use crate::XmlSanitizer;
pub(crate) use text_fx::{alternate_open, body_pr, math_run, run_effects, run_outline};

/// Marker the reader uses to tell the generated date field from a typed date.
pub(crate) const DATE_FIELD_TYPE: &str = "datetime1";
const ANGLE_UNIT: f64 = 60_000.0;
const PARA_MARGIN_EMU: u32 = 342_900;

/// `a:xfrm` attributes for an element's rotation and flips.
pub(crate) fn xfrm_attrs(fx: Option<&ElementFx>) -> String {
    let Some(fx) = fx else {
        return String::new();
    };
    let mut s = String::new();
    if fx.rotation_deg != 0.0 && fx.rotation_deg.is_finite() {
        let _ = write!(
            s,
            " rot=\"{}\"",
            (fx.rotation_deg * ANGLE_UNIT).round() as i64
        );
    }
    if fx.flip_h {
        s.push_str(" flipH=\"1\"");
    }
    if fx.flip_v {
        s.push_str(" flipV=\"1\"");
    }
    s
}

/// `a:ln` with an optional width, a color (`None` means no line) and the dash pattern.
pub(crate) fn push_ln(
    out: &mut String,
    width_pt: Option<f64>,
    color: Option<&str>,
    dash: SlideDash,
) {
    out.push_str("<a:ln");
    if let Some(w) = width_pt {
        let _ = write!(out, " w=\"{}\"", pt_to_emu(w));
    }
    out.push('>');
    match color {
        Some(h) => {
            let _ = write!(
                out,
                "<a:solidFill><a:srgbClr val=\"{}\"/></a:solidFill>",
                hex6(h)
            );
            match dash {
                SlideDash::Solid => {}
                d => {
                    let _ = write!(out, "<a:prstDash val=\"{}\"/>", d.as_str());
                }
            }
        }
        None => out.push_str("<a:noFill/>"),
    }
    out.push_str("</a:ln>");
}

/// `a:outerShdw` of a shadow.
pub(crate) fn push_outer_shadow(out: &mut String, s: &SlideShadow) {
    let dir = if s.angle_deg.is_finite() {
        (s.angle_deg * ANGLE_UNIT).round() as i64
    } else {
        0
    };
    let _ = write!(
        out,
        "<a:outerShdw blurRad=\"{}\" dist=\"{}\" dir=\"{dir}\" algn=\"tl\" rotWithShape=\"0\"><a:srgbClr val=\"{}\"><a:alpha val=\"{}\"/></a:srgbClr></a:outerShdw>",
        pt_to_emu(s.blur_pt),
        pt_to_emu(s.dist_pt),
        hex6(&s.color),
        u32::from(s.alpha_pct) * 1_000
    );
}

/// `a:effectLst` (ECMA-376-1 §20.1.8.26 `CT_EffectList` sequence: `glow`, `outerShdw`,
/// `reflection`, `softEdge`) and optional `a:sp3d/a:bevelT`.
pub(crate) fn push_effects(out: &mut String, fx: Option<&ElementFx>) {
    let Some(fx) = fx else {
        return;
    };
    let sfx = fx.shape_fx.as_ref().filter(|s| !s.is_empty());
    let has_list = fx.shadow.is_some()
        || sfx.is_some_and(|s| {
            s.reflection.is_some() || s.glow.is_some() || s.soft_edge_pt.is_some()
        });
    if has_list {
        out.push_str("<a:effectLst>");
        if let Some(g) = sfx.and_then(|s| s.glow.as_ref()) {
            let _ = write!(
                out,
                "<a:glow rad=\"{}\"><a:srgbClr val=\"{}\"><a:alpha val=\"{}\"/></a:srgbClr></a:glow>",
                pt_to_emu(g.radius_pt),
                hex6(&g.color),
                u32::from(g.alpha_pct) * 1_000,
            );
        }
        if let Some(s) = &fx.shadow {
            push_outer_shadow(out, s);
        }
        if let Some(r) = sfx.and_then(|s| s.reflection.as_ref()) {
            let _ = write!(
                out,
                "<a:reflection blurRad=\"0\" stA=\"{}\" endA=\"0\" endPos=\"{}\" dist=\"{}\" dir=\"5400000\" sy=\"-100000\" algn=\"bl\" rotWithShape=\"0\"/>",
                u32::from(r.alpha_pct) * 1_000,
                u32::from(r.size_pct) * 1_000,
                pt_to_emu(r.dist_pt),
            );
        }
        if let Some(se) = sfx.and_then(|s| s.soft_edge_pt) {
            let _ = write!(out, "<a:softEdge rad=\"{}\"/>", pt_to_emu(se));
        }
        out.push_str("</a:effectLst>");
    }
    if let Some(prst) = sfx.and_then(|s| s.bevel_preset.as_deref()) {
        let sz = pt_to_emu(sfx.and_then(|s| s.bevel_pt).unwrap_or(6.0));
        let _ = write!(
            out,
            "<a:sp3d><a:bevelT w=\"{sz}\" h=\"{sz}\" prst=\"{}\"/></a:sp3d>",
            XmlSanitizer::escape(prst)
        );
    }
}

fn push_spacing(out: &mut String, tag: &str, pts: Option<f64>) {
    if let Some(p) = pts {
        let _ = write!(
            out,
            "<a:{tag}><a:spcPts val=\"{}\"/></a:{tag}>",
            (p * 100.0).round() as u32
        );
    }
}

/// `a:pPr` of a paragraph: alignment plus the paragraph format overlay.
pub(crate) fn ppr_xml(align: SlideTextAlign, para: Option<&SlideParaFmt>) -> String {
    let Some(p) = para.filter(|p| !p.is_default()) else {
        return format!("<a:pPr algn=\"{}\"/>", align.ooxml_algn());
    };
    let algn = if p.justify {
        "just"
    } else {
        align.ooxml_algn()
    };
    let bulleted = p.bullet != SlideBullet::None;
    let mut s = String::from("<a:pPr");
    if bulleted {
        let _ = write!(
            s,
            " marL=\"{PARA_MARGIN_EMU}\" indent=\"-{PARA_MARGIN_EMU}\""
        );
    }
    let _ = write!(s, " algn=\"{algn}\">");
    if let Some(pct) = p.line_spacing_pct {
        let _ = write!(
            s,
            "<a:lnSpc><a:spcPct val=\"{}\"/></a:lnSpc>",
            u32::from(pct) * 1_000
        );
    }
    push_spacing(&mut s, "spcBef", p.space_before_pt);
    push_spacing(&mut s, "spcAft", p.space_after_pt);
    match p.bullet {
        SlideBullet::None => {}
        SlideBullet::Char(c) => {
            let _ = write!(
                s,
                "<a:buFont typeface=\"Arial\"/><a:buChar char=\"{}\"/>",
                XmlSanitizer::escape(&c.to_string())
            );
        }
        SlideBullet::Number(n) => {
            let _ = write!(
                s,
                "<a:buFont typeface=\"+mj-lt\"/><a:buAutoNum type=\"{}\"/>",
                n.as_str()
            );
        }
    }
    s.push_str("</a:pPr>");
    s
}

/// `p:bg` of a slide; a picture adds an image part and a relationship.
pub(crate) fn push_bg(
    out: &mut String,
    bg: &SlideBackground,
    media: &mut MediaParts,
    rels: &mut Vec<(String, &'static str, String)>,
    next_rel: &mut usize,
) {
    out.push_str("<p:bg><p:bgPr>");
    match bg {
        SlideBackground::Solid(c) => {
            let c = hex6(c);
            let _ = write!(out, "<a:solidFill><a:srgbClr val=\"{c}\"/></a:solidFill>");
        }
        SlideBackground::Gradient {
            from,
            to,
            angle_deg,
        } => {
            let (from, to) = (hex6(from), hex6(to));
            let _ = write!(
                out,
                "<a:gradFill rotWithShape=\"1\"><a:gsLst><a:gs pos=\"0\"><a:srgbClr val=\"{from}\"/></a:gs><a:gs pos=\"100000\"><a:srgbClr val=\"{to}\"/></a:gs></a:gsLst><a:lin ang=\"{}\" scaled=\"0\"/></a:gradFill>",
                u32::from(*angle_deg) * 60_000
            );
        }
        SlideBackground::Picture(img) => {
            let mref = media.add("ppt/media", img);
            let rid = format!("rId{}", *next_rel);
            *next_rel += 1;
            rels.push((
                rid.clone(),
                "image",
                format!(
                    "../{}",
                    mref.path.strip_prefix("ppt/").unwrap_or(&mref.path)
                ),
            ));
            let _ = write!(
                out,
                "<a:blipFill dpi=\"0\" rotWithShape=\"1\"><a:blip r:embed=\"{rid}\"/><a:srcRect/><a:stretch><a:fillRect/></a:stretch></a:blipFill>"
            );
        }
    }
    out.push_str("<a:effectLst/></p:bgPr></p:bg>");
}

fn push_footer_sp(
    out: &mut String,
    sid: usize,
    idx: usize,
    algn: &str,
    body: &str,
    emu_w: u64,
    emu_h: u64,
) {
    let spec = &footer_placeholder_specs(emu_w, emu_h)[idx];
    let e = spec.emu;
    let _ = write!(
        out,
        "<p:sp><p:nvSpPr><p:cNvPr id=\"{sid}\" name=\"{}\"/><p:cNvSpPr><a:spLocks noGrp=\"1\"/></p:cNvSpPr><p:nvPr>{}</p:nvPr></p:nvSpPr><p:spPr><a:xfrm><a:off x=\"{}\" y=\"{}\"/><a:ext cx=\"{}\" cy=\"{}\"/></a:xfrm></p:spPr><p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:pPr algn=\"{algn}\"/>{body}</a:p></p:txBody></p:sp>",
        spec.name, spec.ph_xml, e.x, e.y, e.cx, e.cy
    );
}

const FOOTER_RPR: &str =
    "<a:rPr lang=\"ko-KR\" sz=\"1200\" dirty=\"0\"><a:solidFill><a:srgbClr val=\"8B8B8B\"/></a:solidFill></a:rPr>";

/// Date, footer and slide-number placeholders; returns how many shape ids were used.
pub(crate) fn push_footer(
    out: &mut String,
    ext: &SlideExt,
    first_sid: usize,
    emu_w: u64,
    emu_h: u64,
) -> usize {
    let mut sid = first_sid;
    let f = &ext.footer;
    let run = |t: &str| {
        format!(
            "<a:r>{FOOTER_RPR}<a:t>{}</a:t></a:r>",
            XmlSanitizer::escape(t)
        )
    };
    match &f.date {
        SlideDate::None => {}
        SlideDate::Auto => {
            let body = format!(
                "<a:fld id=\"{{B1F0A1C2-3D4E-4F50-8A6B-7C8D9E0F1A2B}}\" type=\"{DATE_FIELD_TYPE}\">{FOOTER_RPR}<a:t>2026-01-01</a:t></a:fld>"
            );
            push_footer_sp(out, sid, 0, "l", &body, emu_w, emu_h);
            sid += 1;
        }
        SlideDate::Fixed(t) => {
            push_footer_sp(out, sid, 0, "l", &run(t), emu_w, emu_h);
            sid += 1;
        }
    }
    if let Some(t) = &f.text {
        push_footer_sp(out, sid, 1, "ctr", &run(t), emu_w, emu_h);
        sid += 1;
    }
    if f.number {
        let body = format!(
            "<a:fld id=\"{{C2A1B0D3-4E5F-4061-9B7C-8D9E0F1A2B3C}}\" type=\"slidenum\">{FOOTER_RPR}<a:t>‹#›</a:t></a:fld>"
        );
        push_footer_sp(out, sid, 2, "r", &body, emu_w, emu_h);
        sid += 1;
    }
    sid - first_sid
}

struct Ids(u32);

impl Ids {
    fn next(&mut self) -> u32 {
        self.0 += 1;
        self.0
    }
}

fn set_visibility(out: &mut String, ids: &mut Ids, spid: usize, shown: bool, delay_ms: u32) {
    let _ = write!(
        out,
        "<p:set><p:cBhvr><p:cTn id=\"{}\" dur=\"1\" fill=\"hold\"><p:stCondLst><p:cond delay=\"{delay_ms}\"/></p:stCondLst></p:cTn><p:tgtEl><p:spTgt spid=\"{spid}\"/></p:tgtEl><p:attrNameLst><p:attrName>style.visibility</p:attrName></p:attrNameLst></p:cBhvr><p:to><p:strVal val=\"{}\"/></p:to></p:set>",
        ids.next(),
        if shown { "visible" } else { "hidden" }
    );
}

fn anim_effect(
    out: &mut String,
    ids: &mut Ids,
    spid: usize,
    entering: bool,
    filter: &str,
    dur: u32,
) {
    let _ = write!(
        out,
        "<p:animEffect transition=\"{}\" filter=\"{filter}\"><p:cBhvr><p:cTn id=\"{}\" dur=\"{dur}\"/><p:tgtEl><p:spTgt spid=\"{spid}\"/></p:tgtEl></p:cBhvr></p:animEffect>",
        if entering { "in" } else { "out" },
        ids.next()
    );
}

fn anim_num(
    out: &mut String,
    ids: &mut Ids,
    spid: usize,
    attr: &str,
    (from, to): (&str, &str),
    dur: u32,
) {
    let _ = write!(
        out,
        "<p:anim calcmode=\"lin\" valueType=\"num\"><p:cBhvr additive=\"base\"><p:cTn id=\"{}\" dur=\"{dur}\" fill=\"hold\"/><p:tgtEl><p:spTgt spid=\"{spid}\"/></p:tgtEl><p:attrNameLst><p:attrName>{attr}</p:attrName></p:attrNameLst></p:cBhvr><p:tavLst><p:tav tm=\"0\"><p:val><p:strVal val=\"{from}\"/></p:val></p:tav><p:tav tm=\"100000\"><p:val><p:strVal val=\"{to}\"/></p:val></p:tav></p:tavLst></p:anim>",
        ids.next()
    );
}

/// Where a fly-in starts (and a fly-out ends): off the slide edge on the chosen side.
fn fly_offscreen(dir: AnimDir) -> (&'static str, &'static str) {
    match dir {
        AnimDir::Left => ("0-#ppt_w/2", "#ppt_y"),
        AnimDir::Right => ("1+#ppt_w/2", "#ppt_y"),
        AnimDir::Top => ("#ppt_x", "0-#ppt_h/2"),
        AnimDir::Bottom | AnimDir::In | AnimDir::Out => ("#ppt_x", "1+#ppt_h/2"),
    }
}

fn wipe_filter(dir: AnimDir) -> &'static str {
    match dir {
        AnimDir::Left => "wipe(left)",
        AnimDir::Right => "wipe(right)",
        AnimDir::Top => "wipe(up)",
        AnimDir::Bottom | AnimDir::In | AnimDir::Out => "wipe(down)",
    }
}

fn dir_subtype(dir: AnimDir) -> u8 {
    match dir {
        AnimDir::Top => 1,
        AnimDir::Right => 2,
        AnimDir::Bottom | AnimDir::In | AnimDir::Out => 4,
        AnimDir::Left => 8,
    }
}

/// `(presetID, presetSubtype)` the presentation formats assign the effect.
pub(crate) fn preset_of(a: &SlideAnim) -> (u8, u8) {
    match a.effect {
        AnimEffect::Appear => (1, 0),
        AnimEffect::Fade => (10, 0),
        AnimEffect::Fly => (2, dir_subtype(a.direction)),
        AnimEffect::Wipe => (22, dir_subtype(a.direction)),
        AnimEffect::Zoom => (53, 16),
        AnimEffect::Spin => (8, 0),
        AnimEffect::GrowShrink => (6, 0),
        // Box, circle, diamond and plus are the shape presets; subtype 16 is in (안쪽), 32 is out (바깥쪽).
        AnimEffect::Shape => (
            [6, 4, 8, 13][usize::from(a.option & 3)],
            if crate::rich_slide_ext::anim_ext::shape_out(a.class, a.direction) {
                32
            } else {
                16
            },
        ),
        AnimEffect::Wheel => (21, a.option),
        AnimEffect::Split => (16, [26, 42, 21, 37][usize::from(a.option & 3)]),
        AnimEffect::Float => (42, 0),
        AnimEffect::Blinds => (
            3,
            if matches!(a.direction, AnimDir::Top | AnimDir::Bottom) {
                10
            } else {
                5
            },
        ),
        AnimEffect::Checkerboard => (
            5,
            if matches!(a.direction, AnimDir::Top | AnimDir::Bottom) {
                5
            } else {
                10
            },
        ),
        AnimEffect::RandomBar => (
            14,
            if matches!(a.direction, AnimDir::Top | AnimDir::Bottom) {
                5
            } else {
                10
            },
        ),
        AnimEffect::GrowAndTurn => (31, 0),
        AnimEffect::Wedge => (20, 0),
        AnimEffect::Swivel => (18, 0),
        AnimEffect::Bounce => (26, 0),
        AnimEffect::Pulse => (26, 0),
        AnimEffect::LineColor => (7, 2),
        AnimEffect::Teeter => (32, 0),
        AnimEffect::Transparency => (9, 0),
        AnimEffect::FillColor => (1, 0),
        AnimEffect::FontColor => (2, 0),
        AnimEffect::Lighten => (17, 0),
        AnimEffect::Darken => (16, 0),
        // The preset id 0 is the custom path, whose path travels in `p:animMotion`.
        AnimEffect::MotionPath => (0, 0),
    }
}

fn anim_color_xml(color: Option<&str>) -> String {
    match color {
        Some(hex) => format!("<a:srgbClr val=\"{}\"/>", hex6(hex)),
        None => "<a:schemeClr val=\"accent2\"/>".to_string(),
    }
}

fn behaviors(out: &mut String, ids: &mut Ids, a: &SlideAnim, spid: usize) {
    let (dur, entering) = (a.duration_ms.max(1), a.class == AnimClass::Entrance);
    let tail_delay = dur.saturating_sub(1);
    if entering {
        set_visibility(out, ids, spid, true, 0);
    }
    match a.effect {
        AnimEffect::Appear => {}
        AnimEffect::Fade => anim_effect(out, ids, spid, entering, "fade", dur),
        AnimEffect::Wipe => anim_effect(out, ids, spid, entering, wipe_filter(a.direction), dur),
        AnimEffect::Fly => {
            let (sx, sy) = fly_offscreen(a.direction);
            let (from_x, to_x, from_y, to_y) = if entering {
                (sx, "#ppt_x", sy, "#ppt_y")
            } else {
                ("#ppt_x", sx, "#ppt_y", sy)
            };
            anim_num(out, ids, spid, "ppt_x", (from_x, to_x), dur);
            anim_num(out, ids, spid, "ppt_y", (from_y, to_y), dur);
        }
        AnimEffect::Zoom => {
            let (w, h) = if entering {
                (("0", "#ppt_w"), ("0", "#ppt_h"))
            } else {
                (("#ppt_w", "0"), ("#ppt_h", "0"))
            };
            anim_num(out, ids, spid, "ppt_w", w, dur);
            anim_num(out, ids, spid, "ppt_h", h, dur);
            anim_effect(out, ids, spid, entering, "fade", dur);
        }
        AnimEffect::Spin => {
            let _ = write!(
                out,
                "<p:animRot by=\"21600000\"><p:cBhvr><p:cTn id=\"{}\" dur=\"{dur}\" fill=\"hold\"/><p:tgtEl><p:spTgt spid=\"{spid}\"/></p:tgtEl><p:attrNameLst><p:attrName>r</p:attrName></p:attrNameLst></p:cBhvr></p:animRot>",
                ids.next()
            );
        }
        AnimEffect::GrowShrink => {
            let _ = write!(
                out,
                "<p:animScale><p:cBhvr><p:cTn id=\"{}\" dur=\"{dur}\" fill=\"hold\"/><p:tgtEl><p:spTgt spid=\"{spid}\"/></p:tgtEl></p:cBhvr><p:by x=\"150000\" y=\"150000\"/></p:animScale>",
                ids.next()
            );
        }
        AnimEffect::Shape => {
            let name = SHAPE_FILTERS[usize::from(a.option & 3)];
            let way = if crate::rich_slide_ext::anim_ext::shape_out(a.class, a.direction) {
                "out"
            } else {
                "in"
            };
            anim_effect(out, ids, spid, entering, &format!("{name}({way})"), dur);
        }
        AnimEffect::Wheel => anim_effect(
            out,
            ids,
            spid,
            entering,
            &format!("wheel({})", a.option),
            dur,
        ),
        AnimEffect::Split => anim_effect(
            out,
            ids,
            spid,
            entering,
            SPLIT_FILTERS[usize::from(a.option & 3)],
            dur,
        ),
        AnimEffect::Float => {
            let (from, to) = if entering {
                ("#ppt_y+.1", "#ppt_y")
            } else {
                ("#ppt_y", "#ppt_y+.1")
            };
            anim_num(out, ids, spid, "ppt_y", (from, to), dur);
            anim_effect(out, ids, spid, entering, "fade", dur);
        }
        AnimEffect::Blinds => {
            let axis = if matches!(a.direction, AnimDir::Top | AnimDir::Bottom) {
                "blinds(horizontal)"
            } else {
                "blinds(vertical)"
            };
            anim_effect(out, ids, spid, entering, axis, dur);
        }
        AnimEffect::Checkerboard => {
            let axis = if matches!(a.direction, AnimDir::Top | AnimDir::Bottom) {
                "checkerboard(down)"
            } else {
                "checkerboard(across)"
            };
            anim_effect(out, ids, spid, entering, axis, dur);
        }
        AnimEffect::RandomBar => {
            let axis = if matches!(a.direction, AnimDir::Top | AnimDir::Bottom) {
                "randombar(horizontal)"
            } else {
                "randombar(vertical)"
            };
            anim_effect(out, ids, spid, entering, axis, dur);
        }
        AnimEffect::GrowAndTurn => {
            let (w, h) = if entering {
                (("0", "#ppt_w"), ("0", "#ppt_h"))
            } else {
                (("#ppt_w", "0"), ("#ppt_h", "0"))
            };
            anim_num(out, ids, spid, "ppt_w", w, dur);
            anim_num(out, ids, spid, "ppt_h", h, dur);
            let rot = if entering { "-3600000" } else { "3600000" };
            let _ = write!(
                out,
                "<p:animRot by=\"{rot}\"><p:cBhvr><p:cTn id=\"{}\" dur=\"{dur}\" fill=\"hold\"/><p:tgtEl><p:spTgt spid=\"{spid}\"/></p:tgtEl><p:attrNameLst><p:attrName>r</p:attrName></p:attrNameLst></p:cBhvr></p:animRot>",
                ids.next()
            );
            anim_effect(out, ids, spid, entering, "fade", dur);
        }
        AnimEffect::Wedge => anim_effect(out, ids, spid, entering, "wedge", dur),
        AnimEffect::Swivel => {
            let (from, to) = if entering {
                ("0", "#ppt_w")
            } else {
                ("#ppt_w", "0")
            };
            anim_num(out, ids, spid, "ppt_w", (from, to), dur);
        }
        AnimEffect::Bounce => {
            let (from, to) = if entering {
                ("#ppt_y-.25", "#ppt_y")
            } else {
                ("#ppt_y", "#ppt_y+.25")
            };
            anim_num(out, ids, spid, "ppt_y", (from, to), dur);
            anim_effect(out, ids, spid, entering, "fade", dur);
        }
        // A pulse grows a little and comes back, a teeter turns a few degrees and comes back (`autoRev`).
        AnimEffect::Pulse => {
            let _ = write!(
                out,
                "<p:animScale><p:cBhvr><p:cTn id=\"{}\" dur=\"{dur}\" autoRev=\"1\" fill=\"hold\"/><p:tgtEl><p:spTgt spid=\"{spid}\"/></p:tgtEl></p:cBhvr><p:by x=\"105000\" y=\"105000\"/></p:animScale>",
                ids.next()
            );
        }
        AnimEffect::Teeter => {
            let _ = write!(
                out,
                "<p:animRot by=\"180000\"><p:cBhvr><p:cTn id=\"{}\" dur=\"{dur}\" autoRev=\"1\" fill=\"hold\"/><p:tgtEl><p:spTgt spid=\"{spid}\"/></p:tgtEl><p:attrNameLst><p:attrName>r</p:attrName></p:attrNameLst></p:cBhvr></p:animRot>",
                ids.next()
            );
        }
        AnimEffect::LineColor => {
            let clr = anim_color_xml(a.color.as_deref());
            let _ = write!(
                out,
                "<p:animClr clrSpc=\"rgb\" dir=\"cw\"><p:cBhvr><p:cTn id=\"{}\" dur=\"{dur}\" autoRev=\"1\" fill=\"hold\"/><p:tgtEl><p:spTgt spid=\"{spid}\"/></p:tgtEl><p:attrNameLst><p:attrName>stroke.color</p:attrName></p:attrNameLst></p:cBhvr><p:to>{clr}</p:to></p:animClr>",
                ids.next()
            );
        }
        AnimEffect::FillColor => {
            let clr = anim_color_xml(a.color.as_deref());
            let _ = write!(
                out,
                "<p:animClr clrSpc=\"rgb\" dir=\"cw\"><p:cBhvr><p:cTn id=\"{}\" dur=\"{dur}\" fill=\"hold\"/><p:tgtEl><p:spTgt spid=\"{spid}\"/></p:tgtEl><p:attrNameLst><p:attrName>fillcolor</p:attrName></p:attrNameLst></p:cBhvr><p:to>{clr}</p:to></p:animClr>",
                ids.next()
            );
        }
        AnimEffect::FontColor => {
            let clr = anim_color_xml(a.color.as_deref());
            let _ = write!(
                out,
                "<p:animClr clrSpc=\"rgb\" dir=\"cw\"><p:cBhvr><p:cTn id=\"{}\" dur=\"{dur}\" fill=\"hold\"/><p:tgtEl><p:spTgt spid=\"{spid}\"/></p:tgtEl><p:attrNameLst><p:attrName>style.color</p:attrName></p:attrNameLst></p:cBhvr><p:to>{clr}</p:to></p:animClr>",
                ids.next()
            );
        }
        AnimEffect::Transparency => {
            anim_num(out, ids, spid, "style.opacity", ("1", "0.5"), dur);
        }
        AnimEffect::Lighten => {
            let _ = write!(
                out,
                "<p:animClr clrSpc=\"hsl\" dir=\"cw\"><p:cBhvr><p:cTn id=\"{}\" dur=\"{dur}\" fill=\"hold\"/><p:tgtEl><p:spTgt spid=\"{spid}\"/></p:tgtEl><p:attrNameLst><p:attrName>fillcolor</p:attrName></p:attrNameLst></p:cBhvr><p:by><p:hsl h=\"0\" s=\"0\" l=\"30000\"/></p:by></p:animClr>",
                ids.next()
            );
        }
        AnimEffect::Darken => {
            let _ = write!(
                out,
                "<p:animClr clrSpc=\"hsl\" dir=\"cw\"><p:cBhvr><p:cTn id=\"{}\" dur=\"{dur}\" fill=\"hold\"/><p:tgtEl><p:spTgt spid=\"{spid}\"/></p:tgtEl><p:attrNameLst><p:attrName>fillcolor</p:attrName></p:attrNameLst></p:cBhvr><p:by><p:hsl h=\"0\" s=\"0\" l=\"-30000\"/></p:by></p:animClr>",
                ids.next()
            );
        }
        AnimEffect::MotionPath => {
            // The path is the canonical text (digits, spaces and the command letters), so it needs no escaping.
            let _ = write!(
                out,
                "<p:animMotion origin=\"layout\" path=\"{}\" pathEditMode=\"relative\" rAng=\"0\"><p:cBhvr><p:cTn id=\"{}\" dur=\"{dur}\" fill=\"hold\"/><p:tgtEl><p:spTgt spid=\"{spid}\"/></p:tgtEl><p:attrNameLst><p:attrName>ppt_x</p:attrName><p:attrName>ppt_y</p:attrName></p:attrNameLst></p:cBhvr></p:animMotion>",
                a.path.as_deref().unwrap_or("M 0 0 E"),
                ids.next()
            );
        }
    }
    if a.class == AnimClass::Exit {
        set_visibility(out, ids, spid, false, tail_delay);
    }
}

#[expect(
    clippy::too_many_arguments,
    reason = "animation paragraph writer threads XML buffer, id counter, target shape, clip parts, and slide rels"
)]
fn effect_par(
    out: &mut String,
    ids: &mut Ids,
    a: &SlideAnim,
    spid: usize,
    text_shape: bool,
    clip_parts: &mut ClipParts,
    rels: &mut Vec<(String, &'static str, String)>,
    next_rel: &mut usize,
) {
    let (preset, subtype) = preset_of(a);
    let class = match a.class {
        AnimClass::Entrance => "entr",
        AnimClass::Emphasis => "emph",
        AnimClass::Exit => "exit",
        AnimClass::Path => "path",
    };
    let node = match a.start {
        AnimStart::OnClick => "clickEffect",
        AnimStart::WithPrevious => "withEffect",
        AnimStart::AfterPrevious => "afterEffect",
    };
    let grp = if text_shape { " grpId=\"0\"" } else { "" };
    let _ = write!(
        out,
        "<p:par><p:cTn id=\"{}\" presetID=\"{preset}\" presetClass=\"{class}\" presetSubtype=\"{subtype}\" fill=\"hold\"{grp} nodeType=\"{node}\" dur=\"{}\"><p:stCondLst><p:cond delay=\"{}\"/></p:stCondLst><p:childTnLst>",
        ids.next(),
        a.duration_ms,
        a.delay_ms
    );
    behaviors(out, ids, a, spid);
    out.push_str("</p:childTnLst>");
    if let Some(sound) = &a.sound {
        write_anim_sound(out, sound, clip_parts, rels, next_rel);
    }
    out.push_str("</p:cTn></p:par>");
}

type Step<'a> = (&'a SlideAnim, usize);

/// Click groups, each a list of after-previous groups of effects that start together.
fn click_groups<'a>(steps: &[Step<'a>]) -> Vec<Vec<Vec<Step<'a>>>> {
    let mut clicks: Vec<Vec<Vec<Step<'a>>>> = Vec::new();
    for &step in steps {
        match step.0.start {
            AnimStart::OnClick => clicks.push(vec![vec![step]]),
            AnimStart::AfterPrevious => match clicks.last_mut() {
                Some(c) => c.push(vec![step]),
                None => clicks.push(vec![vec![step]]),
            },
            AnimStart::WithPrevious => match clicks.last_mut().and_then(|c| c.last_mut()) {
                Some(g) => g.push(step),
                None => clicks.push(vec![vec![step]]),
            },
        }
    }
    clicks
}

/// The groups of one click: each group starts when the one before it ends, its effects start together.
fn click_body(
    out: &mut String,
    n: &mut Ids,
    click: &[Vec<Step<'_>>],
    text_shapes: &HashSet<usize>,
    clip_parts: &mut ClipParts,
    rels: &mut Vec<(String, &'static str, String)>,
    next_rel: &mut usize,
) {
    let mut start_ms = 0u32;
    for group in click {
        let _ = write!(out, "<p:par><p:cTn id=\"{}\" fill=\"hold\"><p:stCondLst><p:cond delay=\"{start_ms}\"/></p:stCondLst><p:childTnLst>", n.next());
        for &(a, spid) in group {
            effect_par(
                out,
                n,
                a,
                spid,
                text_shapes.contains(&spid),
                clip_parts,
                rels,
                next_rel,
            );
        }
        out.push_str("</p:childTnLst></p:cTn></p:par>");
        let longest = group
            .iter()
            .map(|(a, _)| a.delay_ms.saturating_add(a.duration_ms))
            .max()
            .unwrap_or(0);
        start_ms = start_ms.saturating_add(longest);
    }
}

/// The sequence of a trigger (`interactiveSeq`): a click on the shape `trigger` plays its effects, once per click.
#[expect(
    clippy::too_many_arguments,
    reason = "interactive trigger writer threads XML buffer, id counter, trigger shape, clip parts, and slide rels"
)]
fn trigger_seq(
    out: &mut String,
    n: &mut Ids,
    trigger: usize,
    steps: &[Step<'_>],
    text_shapes: &HashSet<usize>,
    clip_parts: &mut ClipParts,
    rels: &mut Vec<(String, &'static str, String)>,
    next_rel: &mut usize,
) {
    let _ = write!(
        out,
        "<p:seq concurrent=\"1\" nextAc=\"seek\"><p:cTn id=\"{}\" restart=\"whenNotActive\" fill=\"hold\" evtFilter=\"cancelBubble\" nodeType=\"interactiveSeq\"><p:stCondLst><p:cond evt=\"onClick\" delay=\"0\"><p:tgtEl><p:spTgt spid=\"{trigger}\"/></p:tgtEl></p:cond></p:stCondLst><p:endSync evt=\"end\" delay=\"0\"><p:rtn val=\"all\"/></p:endSync><p:childTnLst>",
        n.next()
    );
    for click in click_groups(steps) {
        let _ = write!(
            out,
            "<p:par><p:cTn id=\"{}\" fill=\"hold\"><p:stCondLst><p:cond delay=\"0\"/></p:stCondLst><p:childTnLst>",
            n.next()
        );
        click_body(out, n, &click, text_shapes, clip_parts, rels, next_rel);
        out.push_str("</p:childTnLst></p:cTn></p:par>");
    }
    let _ = write!(
        out,
        "</p:childTnLst></p:cTn><p:nextCondLst><p:cond evt=\"onClick\" delay=\"0\"><p:tgtEl><p:spTgt spid=\"{trigger}\"/></p:tgtEl></p:cond></p:nextCondLst></p:seq>"
    );
}

/// `p:timing` of a slide. `ids` maps element and group ids to shape ids; `text_shapes` holds the shape
/// ids that go into `p:bldLst` (shapes and text boxes).
#[expect(
    clippy::too_many_arguments,
    reason = "slide timing writer threads XML buffer, shape id maps, media clips, clip parts, and slide rels"
)]
pub(crate) fn push_timing(
    out: &mut String,
    anims: &[SlideAnim],
    ids: &HashMap<String, usize>,
    text_shapes: &HashSet<usize>,
    clips: &[(usize, MediaKind, Option<MediaPlaybackOpts>)],
    clip_parts: &mut ClipParts,
    rels: &mut Vec<(String, &'static str, String)>,
    next_rel: &mut usize,
) {
    // The effects of the slide's own click sequence, and those a click on a shape starts, grouped by that shape (PD-408). An
    // effect whose trigger or target did not become a shape is not written.
    let mut steps: Vec<Step<'_>> = Vec::new();
    let mut triggered: Vec<(usize, Vec<Step<'_>>)> = Vec::new();
    for a in anims {
        let Some(&spid) = ids.get(&a.target) else {
            continue;
        };
        match a.trigger.as_ref().map(|t| ids.get(t)) {
            None => steps.push((a, spid)),
            Some(Some(&trig)) => match triggered.iter_mut().find(|(t, _)| *t == trig) {
                Some((_, list)) => list.push((a, spid)),
                None => triggered.push((trig, vec![(a, spid)])),
            },
            Some(None) => {}
        }
    }
    if steps.is_empty() && triggered.is_empty() && clips.is_empty() {
        return;
    }
    let mut n = Ids(2);
    out.push_str("<p:timing><p:tnLst><p:par><p:cTn id=\"1\" dur=\"indefinite\" restart=\"never\" nodeType=\"tmRoot\"><p:childTnLst><p:seq concurrent=\"1\" nextAc=\"seek\"><p:cTn id=\"2\" dur=\"indefinite\" nodeType=\"mainSeq\"><p:childTnLst>");
    for (ci, click) in click_groups(&steps).iter().enumerate() {
        let auto = ci == 0 && click[0][0].0.start != AnimStart::OnClick;
        let _ = write!(
            out,
            "<p:par><p:cTn id=\"{}\" fill=\"hold\"><p:stCondLst><p:cond delay=\"indefinite\"/>",
            n.next()
        );
        if auto {
            out.push_str("<p:cond evt=\"onBegin\" delay=\"0\"><p:tn val=\"2\"/></p:cond>");
        }
        out.push_str("</p:stCondLst><p:childTnLst>");
        click_body(out, &mut n, click, text_shapes, clip_parts, rels, next_rel);
        out.push_str("</p:childTnLst></p:cTn></p:par>");
    }
    out.push_str("</p:childTnLst></p:cTn><p:prevCondLst><p:cond evt=\"onPrev\" delay=\"0\"><p:tgtEl><p:sldTgt/></p:tgtEl></p:cond></p:prevCondLst><p:nextCondLst><p:cond evt=\"onNext\" delay=\"0\"><p:tgtEl><p:sldTgt/></p:tgtEl></p:cond></p:nextCondLst></p:seq>");
    for (trigger, list) in &triggered {
        trigger_seq(
            out,
            &mut n,
            *trigger,
            list,
            text_shapes,
            clip_parts,
            rels,
            next_rel,
        );
    }
    for (spid, kind, opts) in clips {
        media_timing_with_opts(out, n.next() as usize, *spid, *kind, opts.as_ref());
    }
    out.push_str("</p:childTnLst></p:cTn></p:par></p:tnLst>");
    let mut bld: Vec<usize> = steps
        .iter()
        .chain(triggered.iter().flat_map(|(_, list)| list))
        .map(|s| s.1)
        .filter(|s| text_shapes.contains(s))
        .collect();
    bld.sort_unstable();
    bld.dedup();
    if !bld.is_empty() {
        out.push_str("<p:bldLst>");
        for spid in bld {
            let _ = write!(out, "<p:bldP spid=\"{spid}\" grpId=\"0\" animBg=\"1\"/>");
        }
        out.push_str("</p:bldLst>");
    }
    out.push_str("</p:timing>");
}
