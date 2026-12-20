//! ODF 1.3 Presentation (`.odp`) automatic-styles collector and box geometry parser.

use std::collections::HashMap;

use crate::odp_ext_read::{parse_transform, place_from_transform, OdpExtStyles};
use crate::odp_text_style::OdfTextStyle;
use crate::odp_transition::OdpTransition;
use crate::rich_document::normalize_hex_color;
use crate::rich_slide::{parse_length_pt, SlideBox, SlideTextAlign, MAX_SLIDE_STROKE_PT};
use crate::xml_stream::{attr, local_name as loc, Attrs, XmlEvent};
use crate::ConsorsOfficeError;

#[derive(Clone, Default)]
pub(crate) struct OdfGraphicStyle {
    pub fill: Option<String>,
    pub fill_gradient: Option<String>,
    pub stroke: Option<String>,
    pub stroke_width_pt: Option<f64>,
    pub clip: Option<String>,
}

#[derive(Default)]
pub(crate) struct OdpStyleMaps {
    pub transitions: HashMap<String, OdpTransition>,
    pub graphics: HashMap<String, OdfGraphicStyle>,
    pub paras: HashMap<String, SlideTextAlign>,
    pub texts: HashMap<String, OdfTextStyle>,
    pub x: OdpExtStyles,
}

pub(crate) fn parse_odp_rect(
    attrs: &Attrs<'_>,
    sx: f64,
    sy: f64,
) -> Result<Option<SlideBox>, ConsorsOfficeError> {
    let (xs, ys) = (
        attr(attrs, "svg:x").or_else(|| attr(attrs, "x")),
        attr(attrs, "svg:y").or_else(|| attr(attrs, "y")),
    );
    let transform = parse_transform(attrs);
    let (Some(ws), Some(hs)) = (
        attr(attrs, "svg:width").or_else(|| attr(attrs, "width")),
        attr(attrs, "svg:height").or_else(|| attr(attrs, "height")),
    ) else {
        return Ok(None);
    };
    if (xs.is_none() || ys.is_none()) && transform.as_ref().is_none_or(|t| t.translate.is_none()) {
        return Ok(None);
    }
    let corner =
        |s: &Option<std::borrow::Cow<'_, str>>| s.as_deref().map_or(Some(0.0), parse_length_pt);
    let (Some(x), Some(y), Some(w), Some(h)) = (
        corner(&xs),
        corner(&ys),
        parse_length_pt(&ws),
        parse_length_pt(&hs),
    ) else {
        return Err(ConsorsOfficeError::InvalidArgument(
            "ODP 개체 좌표/크기 단위 형식이 올바르지 않습니다.".to_string(),
        ));
    };
    let mut raw = SlideBox { x, y, w, h };
    if let Some(t) = &transform {
        raw = place_from_transform(raw, xs.is_some() && ys.is_some(), t);
    }
    raw.validate()?;
    let scaled = raw.scaled(sx, sy);
    scaled.validate()?;
    Ok(Some(scaled))
}

pub(crate) fn collect_odp_styles(sub: &[XmlEvent<'_>], maps: &mut OdpStyleMaps) {
    let (mut cur_name, mut family) = (String::new(), String::new());
    let (mut tr, mut gs, mut al, mut ts) = (
        OdpTransition::default(),
        OdfGraphicStyle::default(),
        SlideTextAlign::Left,
        OdfTextStyle::default(),
    );
    for ev in sub {
        match ev {
            XmlEvent::Start { name, attrs } => match loc(name) {
                "style" => {
                    cur_name = attr(attrs, "style:name")
                        .or_else(|| attr(attrs, "name"))
                        .map(|s| s.into_owned())
                        .unwrap_or_default();
                    family = attr(attrs, "style:family")
                        .or_else(|| attr(attrs, "family"))
                        .map(|s| s.into_owned())
                        .unwrap_or_default();
                    tr = OdpTransition::default();
                    gs = OdfGraphicStyle::default();
                    al = SlideTextAlign::Left;
                    ts = OdfTextStyle::default();
                }
                "drawing-page-properties" if family == "drawing-page" => {
                    tr = OdpTransition::read(attrs);
                }
                "sound" if family == "drawing-page" => {
                    tr.sound_href = attr(attrs, "xlink:href").map(|s| s.into_owned());
                }
                "graphic-properties" if family == "graphic" => {
                    let fill_mode = attr(attrs, "draw:fill").unwrap_or_default();
                    if fill_mode == "gradient" {
                        gs.fill_gradient =
                            attr(attrs, "draw:fill-gradient-name").map(|s| s.into_owned());
                    } else if fill_mode != "none" {
                        gs.fill =
                            attr(attrs, "draw:fill-color").and_then(|v| normalize_hex_color(&v));
                    }
                    let stroke_mode = attr(attrs, "draw:stroke").unwrap_or_default();
                    if stroke_mode != "none" {
                        gs.stroke =
                            attr(attrs, "svg:stroke-color").and_then(|v| normalize_hex_color(&v));
                    }
                    gs.stroke_width_pt = attr(attrs, "svg:stroke-width")
                        .and_then(|s| parse_length_pt(&s))
                        .map(|w| w.clamp(0.0, MAX_SLIDE_STROKE_PT));
                    gs.clip = attr(attrs, "fo:clip").map(|s| s.into_owned());
                }
                "paragraph-properties" if family == "paragraph" => {
                    if let Some(a) =
                        attr(attrs, "fo:text-align").and_then(|v| SlideTextAlign::parse(&v))
                    {
                        al = a;
                    }
                }
                "text-properties" if family == "text" => ts = OdfTextStyle::read(attrs),
                _ => {}
            },
            XmlEvent::End(name) if loc(name) == "style" && !cur_name.is_empty() => {
                match family.as_str() {
                    "drawing-page" => {
                        maps.transitions
                            .insert(cur_name.clone(), std::mem::take(&mut tr));
                    }
                    "graphic" => {
                        maps.graphics.insert(cur_name.clone(), gs.clone());
                    }
                    "paragraph" => {
                        maps.paras.insert(cur_name.clone(), al);
                    }
                    "text" => {
                        maps.texts.insert(cur_name.clone(), ts.clone());
                    }
                    _ => {}
                }
                cur_name.clear();
            }
            _ => {}
        }
    }
}
