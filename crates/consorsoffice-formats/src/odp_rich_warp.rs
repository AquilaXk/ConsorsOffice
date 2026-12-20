//! ODF Fontwork text warp (`draw:enhanced-geometry draw:text-path="true"`) mapping and parser.

use crate::rich_slide_ext::TextWarp;
use crate::xml_stream::{attr, local_name as loc, Attrs, XmlEvent};
use crate::XmlSanitizer;

fn attr_of(attrs: &Attrs<'_>, qualified: &str) -> Option<String> {
    attr(attrs, qualified)
        .or_else(|| attr(attrs, loc(qualified)))
        .map(|s| s.into_owned())
}

/// 1-to-1 mapping between ECMA-376 `ST_TextShapeType` (`a:prstTxWarp`) and ODF Fontwork types.
const FONTWORK_TABLE: [(&str, &str); 40] = [
    ("textPlain", "fontwork-plain-text"),
    ("textStop", "fontwork-stop"),
    ("textTriangle", "fontwork-triangle-up"),
    ("textTriangleInverted", "fontwork-triangle-down"),
    ("textChevron", "fontwork-chevron-up"),
    ("textChevronInverted", "fontwork-chevron-down"),
    ("textRingInside", "fontwork-ring-inside"),
    ("textRingOutside", "fontwork-ring-outside"),
    ("textArchUp", "fontwork-arch-up-curve"),
    ("textArchDown", "fontwork-arch-down-curve"),
    ("textCircle", "fontwork-circle-curve"),
    ("textButton", "fontwork-open-circle-curve"),
    ("textArchUpPour", "fontwork-arch-up-pour"),
    ("textArchDownPour", "fontwork-arch-down-pour"),
    ("textCirclePour", "fontwork-circle-pour"),
    ("textButtonPour", "fontwork-open-circle-pour"),
    ("textCurveUp", "fontwork-curve-up"),
    ("textCurveDown", "fontwork-curve-down"),
    ("textCanUp", "fontwork-can-up"),
    ("textCanDown", "fontwork-can-down"),
    ("textWave1", "fontwork-wave"),
    ("textWave2", "fontwork-wave2"),
    ("textDoubleWave1", "fontwork-double-wave-1"),
    ("textWave4", "fontwork-wave4"),
    ("textInflate", "fontwork-inflate"),
    ("textDeflate", "fontwork-deflate"),
    ("textInflateBottom", "fontwork-inflate-bottom"),
    ("textDeflateBottom", "fontwork-deflate-bottom"),
    ("textInflateTop", "fontwork-inflate-top"),
    ("textDeflateTop", "fontwork-deflate-top"),
    ("textDeflateInflate", "fontwork-deflate-inflate"),
    (
        "textDeflateInflateDeflate",
        "fontwork-deflate-inflate-deflate",
    ),
    ("textFadeRight", "fontwork-fade-right"),
    ("textFadeLeft", "fontwork-fade-left"),
    ("textFadeUp", "fontwork-fade-up"),
    ("textFadeDown", "fontwork-fade-down"),
    ("textSlantUp", "fontwork-slant-up"),
    ("textSlantDown", "fontwork-slant-down"),
    ("textCascadeUp", "fontwork-cascade-up"),
    ("textCascadeDown", "fontwork-cascade-down"),
];

pub(crate) fn odf_fontwork_type(preset: &str) -> Option<&'static str> {
    FONTWORK_TABLE
        .iter()
        .find(|(p, _)| *p == preset)
        .map(|(_, odf)| *odf)
}

fn preset_from_odf_fontwork(raw: &str) -> Option<&'static str> {
    FONTWORK_TABLE
        .iter()
        .find(|(p, odf)| *odf == raw || *p == raw)
        .map(|(p, _)| *p)
}

fn format_warp_adj(adj: &[(String, i32)]) -> String {
    if adj.is_empty() {
        return String::new();
    }
    let body: Vec<String> = adj
        .iter()
        .map(|(k, v)| format!("{}={v}", XmlSanitizer::escape(k)))
        .collect();
    format!(" loext:text-warp-adj=\"{}\"", body.join(";"))
}

/// Attributes added onto a `<draw:enhanced-geometry>` of a custom shape that also carries a text warp.
pub(crate) fn shape_warp_attrs(warp: Option<&TextWarp>) -> String {
    let Some(w) = warp else {
        return String::new();
    };
    let Some(odf) = odf_fontwork_type(&w.preset) else {
        return String::new();
    };
    format!(
        " draw:text-path=\"true\" loext:text-warp=\"{odf}\"{}",
        format_warp_adj(&w.adj)
    )
}

/// Child `<draw:enhanced-geometry>` element emitted inside `<draw:frame>` for a warped text box.
pub(crate) fn textbox_warp_xml(warp: Option<&TextWarp>) -> String {
    let Some(w) = warp else {
        return String::new();
    };
    let Some(odf) = odf_fontwork_type(&w.preset) else {
        return String::new();
    };
    format!(
        "<draw:enhanced-geometry svg:viewBox=\"0 0 21600 21600\" draw:text-path=\"true\" draw:type=\"{odf}\"{}/>",
        format_warp_adj(&w.adj)
    )
}

/// Reads a validated [`TextWarp`] from `<draw:enhanced-geometry draw:text-path="true">` (Fail-Closed).
pub(crate) fn read_fontwork_warp(sub: &[XmlEvent<'_>]) -> Option<TextWarp> {
    for ev in sub {
        let XmlEvent::Start { name, attrs } = ev else {
            continue;
        };
        if loc(name) != "enhanced-geometry" {
            continue;
        }
        if attr_of(attrs, "draw:text-path").as_deref() != Some("true") {
            continue;
        }
        let raw_type = attr(attrs, "loext:text-warp")
            .map(|s| s.into_owned())
            .or_else(|| attr_of(attrs, "draw:type"))?;
        let preset = preset_from_odf_fontwork(&raw_type)?;
        let mut adj = Vec::new();
        if let Some(raw_adj) = attr(attrs, "loext:text-warp-adj") {
            for pair in raw_adj.split(';').take(4) {
                if let Some((k, v)) = pair.split_once('=') {
                    if let Ok(n) = v.trim().parse::<i32>() {
                        adj.push((k.trim().to_string(), n));
                    }
                }
            }
        }
        if let Some(w) = TextWarp::checked(preset, &adj) {
            return Some(w);
        }
        return TextWarp::checked(preset, &[]);
    }
    None
}
