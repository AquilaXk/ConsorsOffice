//! ODP carriers for the slide text extensions (PD-1109): WordArt outline, shadow, reflection and glow on the
//! graphic style of the text object, and the checked OMML equation (`eo:omml`) with its fallback picture.
//!
//! Mapping and standard evidence:
//! - glow: `loext:glow-text-radius`/`-color`/`-transparency` on `<style:text-properties>` of the graphic style
//!   (the same attributes the reference office suite writes for its character glow);
//! - outline and shadow: the reference suite's `drawooo:fontwork-outline`/`drawooo:fontwork-shadow-*`
//!   attributes on `<style:graphic-properties>`; width/color and blur have no reference attribute, so they are
//!   kept in the `eo:` extension namespace (`urn:consorsoffice:odf-extension:1`) beside them;
//! - reflection: ODF text properties have no character reflection, so it is kept in `eo:text-reflection-*`;
//! - equation: ODF Presentation has no inline OMML element (ODF formulas are separate embedded Math documents),
//!   so the checked OMML is kept in `eo:omml` on the object and its fallback picture in `eo:omml-fallback`.
//!   Other viewers see the linear text (and ignore the extension attributes); our own reader restores the
//!   equation from the same checked OMML bounds as the PPTX reader.

use std::fmt::Write;

use crate::rich_document::normalize_hex_color;
use crate::rich_image_writers::MediaParts;
use crate::rich_slide::parse_length_pt;
use crate::rich_slide_ext::{
    ElementFx, SlideMath, SlideOutline, SlideShadow, TextEffects, TextGlow, TextReflection,
    MAX_GLOW_PT, MAX_REFLECTION_DIST_PT, MAX_SHADOW_PT,
};
use crate::xml_stream::{attr, local_name as loc, Attrs};
use crate::XmlSanitizer;

use crate::rich_slide_ext::hex6;

fn attr_of(attrs: &Attrs<'_>, qualified: &str) -> Option<String> {
    attr(attrs, qualified)
        .or_else(|| attr(attrs, loc(qualified)))
        .map(|s| s.into_owned())
}

fn pct_value(attrs: &Attrs<'_>, key: &str, default: u8) -> u8 {
    attr_of(attrs, key)
        .and_then(|v| {
            let t = v.trim();
            let n = t.strip_suffix('%').unwrap_or(t).trim();
            n.parse::<f64>().ok()
        })
        .filter(|v| v.is_finite())
        .map_or(default, |v| v.clamp(0.0, 100.0).round() as u8)
}

/// `style:graphic-properties` attributes of the WordArt outline, shadow and reflection (each with a leading space).
pub(crate) fn wordart_graphic_attrs(fx: Option<&ElementFx>) -> String {
    let Some(t) = fx.and_then(|f| f.text_fx.as_ref()) else {
        return String::new();
    };
    let mut out = String::new();
    if let Some(o) = &t.outline {
        let _ = write!(
            out,
            " drawooo:fontwork-outline=\"true\" eo:text-outline-color=\"#{}\" eo:text-outline-width=\"{:.3}pt\"",
            hex6(&o.color),
            o.width_pt
        );
    }
    if let Some(s) = &t.shadow {
        let rad = s.angle_deg.to_radians();
        let transp = 100u8.saturating_sub(s.alpha_pct.min(100));
        let _ = write!(
            out,
            " drawooo:fontwork-shadow-color=\"#{}\" drawooo:fontwork-shadow-offset-x=\"{:.3}pt\" drawooo:fontwork-shadow-offset-y=\"{:.3}pt\" drawooo:fontwork-shadow-transparence=\"{transp}%\" eo:text-shadow-blur=\"{:.3}pt\"",
            hex6(&s.color),
            s.dist_pt * rad.cos(),
            s.dist_pt * rad.sin(),
            s.blur_pt
        );
    }
    if let Some(r) = &t.reflection {
        let _ = write!(
            out,
            " eo:text-reflection-opacity=\"{}%\" eo:text-reflection-size=\"{}%\" eo:text-reflection-distance=\"{:.3}pt\"",
            r.alpha_pct, r.size_pct, r.dist_pt
        );
    }
    out
}

/// `<style:text-properties>` child of the graphic style carrying the WordArt glow (empty when there is none).
pub(crate) fn wordart_text_props_xml(fx: Option<&ElementFx>) -> String {
    let Some(g) = fx
        .and_then(|f| f.text_fx.as_ref())
        .and_then(|t| t.glow.as_ref())
    else {
        return String::new();
    };
    let transp = 100u8.saturating_sub(g.alpha_pct.min(100));
    format!(
        "<style:text-properties loext:glow-text-radius=\"{:.3}pt\" loext:glow-text-color=\"#{}\" loext:glow-text-transparency=\"{transp}%\"/>",
        g.radius_pt,
        hex6(&g.color)
    )
}

/// Reads WordArt outline, shadow and reflection from `<style:graphic-properties>` (Fail-Closed, values clamped to
/// the model bounds; an outline without color/width from another writer uses `000000` and 1 pt).
pub(crate) fn read_graphic_effects(attrs: &Attrs<'_>) -> Option<TextEffects> {
    let mut fx = TextEffects::default();
    let has_outline = attr_of(attrs, "drawooo:fontwork-outline").as_deref() == Some("true")
        || attr_of(attrs, "eo:text-outline-color").is_some()
        || attr_of(attrs, "eo:text-outline-width").is_some();
    if has_outline {
        let color = attr_of(attrs, "eo:text-outline-color")
            .and_then(|v| normalize_hex_color(&v))
            .unwrap_or_else(|| "000000".to_string());
        let width = attr_of(attrs, "eo:text-outline-width")
            .and_then(|v| parse_length_pt(&v))
            .filter(|v| v.is_finite() && *v >= 0.0)
            .map(|v| ((v * 100.0).round() / 100.0).clamp(0.0, 24.0))
            .unwrap_or(1.0);
        fx.outline = Some(SlideOutline {
            color,
            width_pt: width,
        });
    }
    let has_shadow = attr_of(attrs, "drawooo:fontwork-shadow").as_deref() == Some("true")
        || attr_of(attrs, "drawooo:fontwork-shadow-color").is_some()
        || attr_of(attrs, "drawooo:fontwork-shadow-offset-x").is_some()
        || attr_of(attrs, "drawooo:fontwork-shadow-offset-y").is_some();
    if has_shadow {
        let len = |k: &str| {
            attr_of(attrs, k)
                .and_then(|v| parse_length_pt(&v))
                .filter(|v| v.is_finite())
                .unwrap_or(0.0)
        };
        let (dx, dy) = (
            len("drawooo:fontwork-shadow-offset-x"),
            len("drawooo:fontwork-shadow-offset-y"),
        );
        let color = attr_of(attrs, "drawooo:fontwork-shadow-color")
            .and_then(|v| normalize_hex_color(&v))
            .unwrap_or_else(|| "000000".to_string());
        let transp = pct_value(attrs, "drawooo:fontwork-shadow-transparence", 0);
        let blur = attr_of(attrs, "eo:text-shadow-blur")
            .and_then(|v| parse_length_pt(&v))
            .filter(|v| v.is_finite() && *v >= 0.0)
            .map(|v| ((v * 100.0).round() / 100.0).clamp(0.0, MAX_SHADOW_PT))
            .unwrap_or(0.0);
        fx.shadow = Some(SlideShadow {
            color,
            alpha_pct: 100u8.saturating_sub(transp.min(100)),
            blur_pt: blur,
            dist_pt: (((dx.hypot(dy)) * 100.0).round() / 100.0).clamp(0.0, MAX_SHADOW_PT),
            angle_deg: ((((dy.atan2(dx).to_degrees()) * 100.0).round() / 100.0).rem_euclid(360.0)),
        });
    }
    if attr_of(attrs, "eo:text-reflection-opacity").is_some()
        || attr_of(attrs, "eo:text-reflection-size").is_some()
        || attr_of(attrs, "eo:text-reflection-distance").is_some()
    {
        let dist = attr_of(attrs, "eo:text-reflection-distance")
            .and_then(|v| parse_length_pt(&v))
            .filter(|v| v.is_finite() && *v >= 0.0)
            .map(|v| ((v * 100.0).round() / 100.0).clamp(0.0, MAX_REFLECTION_DIST_PT))
            .unwrap_or(0.0);
        fx.reflection = Some(TextReflection {
            alpha_pct: pct_value(attrs, "eo:text-reflection-opacity", 50),
            size_pct: pct_value(attrs, "eo:text-reflection-size", 40),
            dist_pt: dist,
        });
    }
    (!fx.is_empty()).then_some(fx)
}

/// Merges the WordArt glow from a graphic style's `<style:text-properties>` into the effects already read.
pub(crate) fn merge_text_props_effects(
    existing: Option<TextEffects>,
    attrs: &Attrs<'_>,
) -> Option<TextEffects> {
    let mut fx = existing.unwrap_or_default();
    if let Some(rad) = attr_of(attrs, "loext:glow-text-radius")
        .and_then(|v| parse_length_pt(&v))
        .filter(|v| v.is_finite() && *v >= 0.0)
    {
        let transp = pct_value(attrs, "loext:glow-text-transparency", 40);
        fx.glow = Some(TextGlow {
            color: attr_of(attrs, "loext:glow-text-color")
                .and_then(|v| normalize_hex_color(&v))
                .unwrap_or_else(|| "FFC000".to_string()),
            radius_pt: ((rad * 100.0).round() / 100.0).clamp(0.0, MAX_GLOW_PT),
            alpha_pct: 100u8.saturating_sub(transp),
        });
    }
    (!fx.is_empty()).then_some(fx)
}

/// `eo:omml` and optional `eo:omml-fallback` attributes of the element (each with a leading space).
pub(crate) fn math_attrs(fx: Option<&ElementFx>, media: &mut MediaParts) -> String {
    let Some(m) = fx.and_then(|f| f.math.as_ref()) else {
        return String::new();
    };
    let mut out = format!(" eo:omml=\"{}\"", XmlSanitizer::escape(&m.omml));
    if let Some(img) = &m.fallback {
        let path = media.add("Pictures", img).path;
        let _ = write!(out, " eo:omml-fallback=\"{}\"", XmlSanitizer::escape(&path));
    }
    out
}

/// The checked equation and optional fallback path carried by an element's attributes.
pub(crate) fn read_math_attrs(attrs: &Attrs<'_>) -> Option<(SlideMath, Option<String>)> {
    let raw = attr(attrs, "eo:omml").or_else(|| attr(attrs, "omml"))?;
    let math = SlideMath::checked(&raw, None)?;
    let fallback = attr(attrs, "eo:omml-fallback")
        .or_else(|| attr(attrs, "omml-fallback"))
        .map(|s| s.into_owned());
    Some((math, fallback))
}
