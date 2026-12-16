//! JSON codecs for shape-level visual effects (`shapeFx`), Notes/Handout master settings
//! (`handoutMaster`, `notesMaster`), and slide PDF export options (`colorMode`, `includeComments`)
//! (PD-488). Parsing is Fail-Closed.

use std::fmt::Write;

use consorsoffice_formats::{
    clean_face, normalize_hex_color, ConsorsOfficeError, HandoutMasterSettings,
    NotesMasterSettings, ShapeEffects, SlideColorMode, SlidePdfOptions, StrictJsonValue, TextGlow,
    TextReflection, BEVEL_PRESETS, HANDOUT_SLIDES_PER_PAGE,
};

use crate::convert_structured::{as_object, field, invalid, opt_bool, opt_str, JsonObject};
use crate::slide_ext_json::num;

fn push_f64(out: &mut String, v: f64) {
    let r = (v * 1000.0).round() / 1000.0;
    let _ = write!(out, "{}", if r == 0.0 { 0.0 } else { r });
}

fn pct(o: &JsonObject, key: &str, default: f64) -> Result<u8, ConsorsOfficeError> {
    let v = num(o, key)?.unwrap_or(default);
    if (0.0..=100.0).contains(&v) {
        Ok(v.round() as u8)
    } else {
        Err(invalid(format!("도형 효과 '{key}'는 0~100%여야 합니다.")))
    }
}

fn req_hex(o: &JsonObject, key: &str) -> Result<String, ConsorsOfficeError> {
    let raw = opt_str(o, key)?.ok_or_else(|| invalid(format!("'{key}' 색이 필요합니다.")))?;
    normalize_hex_color(raw)
        .ok_or_else(|| invalid(format!("'{key}'는 RRGGBB 색이어야 합니다: {raw}")))
}

fn opt_hex(o: &JsonObject, key: &str) -> Result<Option<String>, ConsorsOfficeError> {
    match opt_str(o, key)?.filter(|s| !s.trim().is_empty()) {
        None => Ok(None),
        Some(raw) => normalize_hex_color(raw)
            .map(Some)
            .ok_or_else(|| invalid(format!("'{key}'는 RRGGBB 색이어야 합니다: {raw}"))),
    }
}

fn bool_def(o: &JsonObject, key: &str, default: bool) -> Result<bool, ConsorsOfficeError> {
    match field(o, key) {
        None => Ok(default),
        Some(v) => v
            .as_bool()
            .ok_or_else(|| invalid(format!("슬라이드 '{key}'는 true/false여야 합니다."))),
    }
}

pub(crate) fn parse_shape_fx(
    v: &StrictJsonValue,
) -> Result<Option<ShapeEffects>, ConsorsOfficeError> {
    let o = as_object(v, "shapeFx")?;
    let reflection = field(o, "reflection")
        .map(|rv| {
            let ro = as_object(rv, "shapeFx.reflection")?;
            Ok::<_, ConsorsOfficeError>(TextReflection {
                alpha_pct: pct(ro, "alphaPct", 50.0)?,
                dist_pt: num(ro, "distPt")?.unwrap_or(0.0),
                size_pct: pct(ro, "sizePct", 40.0)?,
            })
        })
        .transpose()?;
    let glow = field(o, "glow")
        .map(|gv| {
            let go = as_object(gv, "shapeFx.glow")?;
            Ok::<_, ConsorsOfficeError>(TextGlow {
                color: req_hex(go, "color")?,
                alpha_pct: pct(go, "alphaPct", 60.0)?,
                radius_pt: num(go, "radiusPt")?.unwrap_or(8.0),
            })
        })
        .transpose()?;
    let soft_edge_pt = match num(o, "softEdgePt")? {
        None | Some(0.0) => None,
        Some(v) => Some(v),
    };
    let bevel_preset = match opt_str(o, "bevelPreset")?.filter(|s| !s.is_empty()) {
        None => None,
        Some(p) if BEVEL_PRESETS.contains(&p) => Some(p.to_string()),
        Some(other) => {
            return Err(invalid(format!(
                "지원하지 않는 도형 입체 프리셋입니다: {other}"
            )))
        }
    };
    let raw_bevel_pt = num(o, "bevelPt")?;
    let bevel_pt = if bevel_preset.is_some() {
        Some(raw_bevel_pt.unwrap_or(6.0))
    } else {
        if let Some(bpt) = raw_bevel_pt {
            if !(0.0..=consorsoffice_formats::MAX_BEVEL_PT).contains(&bpt) {
                return Err(invalid("도형 입체 크기는 0~100pt여야 합니다."));
            }
        }
        None
    };
    let sfx = ShapeEffects {
        reflection,
        glow,
        soft_edge_pt,
        bevel_preset,
        bevel_pt,
    };
    sfx.validate()?;
    Ok((!sfx.is_empty()).then_some(sfx))
}

pub(crate) fn write_shape_fx(out: &mut String, sfx: &ShapeEffects) {
    if sfx.is_empty() {
        return;
    }
    out.push_str(",\"shapeFx\":{");
    let mut first = true;
    let sep = |out: &mut String, first: &mut bool| {
        if !*first {
            out.push(',');
        }
        *first = false;
    };
    if let Some(r) = &sfx.reflection {
        sep(out, &mut first);
        let _ = write!(
            out,
            "\"reflection\":{{\"alphaPct\":{},\"sizePct\":{},\"distPt\":",
            r.alpha_pct, r.size_pct
        );
        push_f64(out, r.dist_pt);
        out.push('}');
    }
    if let Some(g) = &sfx.glow {
        sep(out, &mut first);
        let _ = write!(
            out,
            "\"glow\":{{\"color\":\"{}\",\"alphaPct\":{},\"radiusPt\":",
            g.color, g.alpha_pct
        );
        push_f64(out, g.radius_pt);
        out.push('}');
    }
    if let Some(se) = sfx.soft_edge_pt {
        sep(out, &mut first);
        out.push_str("\"softEdgePt\":");
        push_f64(out, se);
    }
    if let Some(prst) = &sfx.bevel_preset {
        sep(out, &mut first);
        let _ = write!(out, "\"bevelPreset\":\"{prst}\"");
        if let Some(bpt) = sfx.bevel_pt {
            out.push_str(",\"bevelPt\":");
            push_f64(out, bpt);
        }
    }
    out.push('}');
}

pub(crate) fn parse_handout_master(
    obj: &JsonObject,
) -> Result<HandoutMasterSettings, ConsorsOfficeError> {
    let Some(v) = field(obj, "handoutMaster") else {
        return Ok(HandoutMasterSettings::default());
    };
    let o = as_object(v, "handoutMaster")?;
    let spp = match num(o, "slidesPerPage")? {
        None => 6,
        Some(n) if n.fract() == 0.0 && (1.0..=9.0).contains(&n) => n as u8,
        Some(_) => {
            return Err(invalid(
                "유인물 마스터 페이지당 슬라이드 수는 1·2·3·4·6·9 중 하나여야 합니다.",
            ))
        }
    };
    if !HANDOUT_SLIDES_PER_PAGE.contains(&spp) {
        return Err(invalid(
            "유인물 마스터 페이지당 슬라이드 수는 1·2·3·4·6·9 중 하나여야 합니다.",
        ));
    }
    let hm = HandoutMasterSettings {
        slides_per_page: spp,
        landscape: bool_def(o, "landscape", false)?,
        background_hex: opt_hex(o, "backgroundHex")?,
        show_header: bool_def(o, "showHeader", true)?,
        show_date: bool_def(o, "showDate", true)?,
        show_footer: bool_def(o, "showFooter", true)?,
        show_page_number: bool_def(o, "showPageNumber", true)?,
    };
    hm.validate()?;
    Ok(hm)
}

pub(crate) fn write_handout_master(out: &mut String, hm: &HandoutMasterSettings) {
    if hm.is_default() {
        return;
    }
    let _ = write!(
        out,
        ",\"handoutMaster\":{{\"slidesPerPage\":{},\"landscape\":{},\"showHeader\":{},\"showDate\":{},\"showFooter\":{},\"showPageNumber\":{}",
        hm.slides_per_page,
        hm.landscape,
        hm.show_header,
        hm.show_date,
        hm.show_footer,
        hm.show_page_number
    );
    if let Some(bg) = &hm.background_hex {
        let _ = write!(out, ",\"backgroundHex\":\"{bg}\"");
    }
    out.push('}');
}

pub(crate) fn parse_notes_master(
    obj: &JsonObject,
) -> Result<NotesMasterSettings, ConsorsOfficeError> {
    let Some(v) = field(obj, "notesMaster") else {
        return Ok(NotesMasterSettings::default());
    };
    let o = as_object(v, "notesMaster")?;
    let font = match opt_str(o, "font")?.filter(|s| !s.trim().is_empty()) {
        None => None,
        Some(raw) if clean_face(raw).as_deref() == Some(raw) => Some(raw.to_string()),
        Some(_) => return Err(invalid("노트 마스터 글꼴 이름이 올바르지 않습니다.")),
    };
    let nm = NotesMasterSettings {
        landscape: bool_def(o, "landscape", false)?,
        background_hex: opt_hex(o, "backgroundHex")?,
        font,
        font_size_pt: num(o, "fontSizePt")?,
        color_hex: opt_hex(o, "colorHex")?,
        show_header: bool_def(o, "showHeader", true)?,
        show_date: bool_def(o, "showDate", true)?,
        show_footer: bool_def(o, "showFooter", true)?,
        show_page_number: bool_def(o, "showPageNumber", true)?,
    };
    nm.validate()?;
    Ok(nm)
}

pub(crate) fn write_notes_master(
    out: &mut String,
    nm: &NotesMasterSettings,
    push_str: fn(&mut String, &str),
) {
    if nm.is_default() {
        return;
    }
    let _ = write!(
        out,
        ",\"notesMaster\":{{\"landscape\":{},\"showHeader\":{},\"showDate\":{},\"showFooter\":{},\"showPageNumber\":{}",
        nm.landscape, nm.show_header, nm.show_date, nm.show_footer, nm.show_page_number
    );
    if let Some(bg) = &nm.background_hex {
        let _ = write!(out, ",\"backgroundHex\":\"{bg}\"");
    }
    if let Some(f) = &nm.font {
        out.push_str(",\"font\":");
        push_str(out, f);
    }
    if let Some(pt) = nm.font_size_pt {
        out.push_str(",\"fontSizePt\":");
        push_f64(out, pt);
    }
    if let Some(c) = &nm.color_hex {
        let _ = write!(out, ",\"colorHex\":\"{c}\"");
    }
    out.push('}');
}

pub(crate) fn parse_slide_pdf_options(
    obj: &JsonObject,
) -> Result<SlidePdfOptions, ConsorsOfficeError> {
    let color_mode = match opt_str(obj, "colorMode")? {
        None => SlideColorMode::Color,
        Some(raw) => SlideColorMode::parse(raw)
            .ok_or_else(|| invalid(format!("지원하지 않는 슬라이드 색상 모드입니다: {raw}")))?,
    };
    let include_comments = opt_bool(obj, "includeComments")?;
    Ok(SlidePdfOptions {
        color_mode,
        include_comments,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_shape_fx_rejects_negative_soft_edge_and_bevel_size() {
        let neg_soft = StrictJsonValue::parse(r#"{"softEdgePt":-5}"#).expect("json");
        assert!(parse_shape_fx(&neg_soft).is_err());

        let zero_soft = StrictJsonValue::parse(r#"{"softEdgePt":0}"#).expect("json");
        assert_eq!(parse_shape_fx(&zero_soft).expect("zero ok"), None);

        let neg_bevel = StrictJsonValue::parse(r#"{"bevelPt":-3}"#).expect("json");
        assert!(parse_shape_fx(&neg_bevel).is_err());
    }
}
