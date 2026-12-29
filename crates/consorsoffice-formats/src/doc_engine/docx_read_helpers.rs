//! Helper decoders for `doc_engine::docx_read`: OMML validation, style/numbering cascade from
//! `docx4-style`/`docx4-numbering`, settings/core-props/page-setup/background extraction, and
//! media/drawing/chart/textbox resolution from `docx4-opc`.

use std::collections::{BTreeSet, HashMap, HashSet};
use std::fmt::Write as _;

use docx4::{
    ColumnLayoutSpec, DocumentSettings, HeaderFooterStory, NumFmt, NumberingSheet, OpcPackage,
    RunProps, SectPr, SectionBreakKind, StyleSheet,
};
use docx4_model::{ModelBorderEdge, ParagraphProps, TabLeaderKind, TabStopKind, VertAlignRun};
use docx4_xml::{XmlElement, XmlNode};

use crate::rich_char_adv::{char_kerning, char_position, char_scale, CharAdvanced};
use crate::rich_char_fx::{
    TextGradient, TextGradientDir, TextGradientKind, TextGradientStop, MAX_TEXT_GRADIENT_STOPS,
    MAX_TEXT_OUTLINE_QPT,
};
use crate::rich_char_spacing::letter_spacing;
use crate::rich_defaults::RichDefaults;
use crate::rich_doc_chart::{parse_docx_chart_xml, RichDocChart, MAX_DOC_CHARTS};
use crate::rich_doc_design::{RichDocumentProtection, RichImageArrange, RichImageMask};
use crate::rich_document::{
    highlight_name_to_hex, normalize_hex_color, safe_link_target, RichAlignment, RichBinding,
    RichBindingKind, RichColumns, RichDocGrid, RichDocGridKind, RichDrawingGrid, RichHyphenation,
    RichLineNumberRestart, RichLineNumbers, RichLineSpacing, RichListKind, RichListNumber,
    RichNumberEnclosure, RichNumberFormat, RichPageMargins, RichPaper, RichPaperSource,
    RichProperties, RichRun, RichScript, RichSectionBreak, RichSectionDirection, RichToc,
    RichTocSource, MAX_DRAWING_GRID_EVERY, MAX_PAGE_MARGIN_TWIPS, MAX_PAGE_START,
    MAX_PARA_SPACING_TWIPS, MAX_TOC_LEVEL,
};
use crate::rich_external_image::{RichExternalImage, MAX_EXTERNAL_IMAGES_PER_DOCUMENT};
use crate::rich_image::{RichImage, MAX_IMAGES_PER_DOCUMENT, MAX_TOTAL_IMAGE_BYTES};
use crate::rich_image_layout::{
    RichImageCrop, RichImageLayout, RichImageWrap, MAX_CROP_SIDE, MAX_IMAGE_POS_EMU,
};
use crate::rich_page_look::{
    parse_rgb, RichPageBorder, RichPageBorderArt, RichPageBorderEffect, DEFAULT_ART_BORDER_PT,
    MAX_ART_BORDER_PT, MIN_ART_BORDER_PT,
};
use crate::rich_page_setup::RichTextDirection as PageTextDirection;
use crate::rich_word_blocks::{
    is_reserved_style_name, normalize_tab_stops, RichBorderLine, RichBorderStyle, RichBoxFormat,
    RichColumnLook, RichColumnSpec, RichDropCap, RichNarrowColumn, RichParaBorders, RichStyleDef,
    RichStyleFrame, RichStyleNumbering, RichStyleType, RichTabAlign, RichTabLeader, RichTabStop,
    RichTextDirection, MAX_BORDER_EIGHTHS, MAX_BORDER_SPACE_PT, MAX_COLUMNS, MAX_COLUMN_TWIPS,
    MAX_CUSTOM_STYLES, MAX_DROP_CAP_DISTANCE_TWIPS, MAX_MATH_BYTES, MAX_MATH_DEPTH, MAX_MATH_NODES,
    MAX_TAB_STOPS, MAX_TEXT_BOX_EMU, MIN_TEXT_BOX_EMU,
};
use crate::rich_word_features::MAX_PROPERTY_BYTES;
use crate::xml_stream::{attr, XmlEvent, XmlReader};
use crate::{
    ConsorsOfficeError, RichDocumentLanguage, RichPageFill, RichPageGradient,
    RichPageGradientStyle, RichPagePattern, XmlSanitizer, MAX_PAGE_PATTERN,
};

use super::consorsoffice_xml_limits;
use super::docx_write_helpers::generated_role_from_name;

// ---------------------------------------------------------------- OMML validation (ECMA-376 §22.1)

const OMML_NAMES: &[&str] = &[
    "m:acc",
    "m:accPr",
    "m:aln",
    "m:bar",
    "m:barPr",
    "m:baseJc",
    "m:begChr",
    "m:borderBox",
    "m:borderBoxPr",
    "m:box",
    "m:boxPr",
    "m:brk",
    "m:cGp",
    "m:cGpRule",
    "m:cSp",
    "m:chr",
    "m:count",
    "m:d",
    "m:dPr",
    "m:deg",
    "m:degHide",
    "m:den",
    "m:e",
    "m:endChr",
    "m:eqArr",
    "m:eqArrPr",
    "m:f",
    "m:fName",
    "m:fPr",
    "m:func",
    "m:funcPr",
    "m:groupChr",
    "m:groupChrPr",
    "m:grow",
    "m:jc",
    "m:lim",
    "m:limLoc",
    "m:limLow",
    "m:limLowPr",
    "m:limUpp",
    "m:limUppPr",
    "m:lit",
    "m:m",
    "m:mPr",
    "m:maxDist",
    "m:mc",
    "m:mcJc",
    "m:mcPr",
    "m:mcs",
    "m:mr",
    "m:nary",
    "m:naryPr",
    "m:nor",
    "m:num",
    "m:oMath",
    "m:oMathPara",
    "m:oMathParaPr",
    "m:phant",
    "m:phantPr",
    "m:pos",
    "m:r",
    "m:rPr",
    "m:rSp",
    "m:rSpRule",
    "m:rad",
    "m:radPr",
    "m:sPre",
    "m:sPrePr",
    "m:sSub",
    "m:sSubPr",
    "m:sSubSup",
    "m:sSubSupPr",
    "m:sSup",
    "m:sSupPr",
    "m:scr",
    "m:sepChr",
    "m:show",
    "m:sty",
    "m:sub",
    "m:subHide",
    "m:sup",
    "m:supHide",
    "m:t",
    "m:transp",
    "m:type",
    "m:vertJc",
    "m:zeroAsc",
    "m:zeroDesc",
    "m:zeroWid",
];

#[inline]
fn is_omml_name(name: &str) -> bool {
    OMML_NAMES.binary_search(&name).is_ok()
}

/// Validates OMML events against the ECMA-376 §22.1 whitelist and bounds, returning
/// `(sanitized_omml, linear_text)`. Shared with `pptx_rich_read/math.rs`.
pub(crate) fn read_math(events: &[XmlEvent<'_>]) -> Option<(String, String)> {
    let (mut omml, mut text) = (String::new(), String::new());
    let (mut open, mut roots): (Vec<&str>, usize) = (Vec::new(), 0);
    let (mut nodes, mut skipping) = (0usize, 0usize);
    let mut in_text = false;
    for event in events {
        match event {
            XmlEvent::Start { name, attrs } => {
                if skipping > 0 {
                    skipping += 1;
                    continue;
                }
                if !is_omml_name(name) {
                    if open.is_empty() {
                        return None;
                    }
                    skipping += 1;
                    continue;
                }
                if open.is_empty() {
                    roots += 1;
                    if roots > 1 || !matches!(*name, "m:oMath" | "m:oMathPara") {
                        return None;
                    }
                }
                open.push(name);
                nodes += 1;
                if open.len() > MAX_MATH_DEPTH || nodes > MAX_MATH_NODES {
                    return None;
                }
                omml.push('<');
                omml.push_str(name);
                if let Some(val) = attr(attrs, "m:val")
                    .filter(|v| v.len() <= 64 && !v.chars().any(char::is_control))
                {
                    let _ = write!(omml, " m:val=\"{}\"", XmlSanitizer::escape(&val));
                }
                omml.push('>');
                in_text = *name == "m:t";
            }
            XmlEvent::End(name) => {
                if skipping > 0 {
                    skipping -= 1;
                    continue;
                }
                let opened = open.pop()?;
                if opened != *name {
                    return None;
                }
                let _ = write!(omml, "</{opened}>");
                in_text = false;
            }
            XmlEvent::Text(t) if skipping == 0 && in_text => {
                omml.push_str(&XmlSanitizer::escape(t));
                text.push_str(t);
            }
            XmlEvent::Text(_) => {}
        }
        if omml.len() > MAX_MATH_BYTES {
            return None;
        }
    }
    (open.is_empty() && skipping == 0 && roots == 1 && !omml.is_empty()).then_some((omml, text))
}

/// Validates an OMML XML string against [`read_math`] bounds, returning `(sanitized_omml, text)`.
pub fn checked_omml(omml: &str) -> Option<(String, String)> {
    let events = XmlReader::new(omml).collect::<Result<Vec<_>, _>>().ok()?;
    read_math(&events).filter(|(checked, _)| checked.starts_with("<m:oMath"))
}

pub(super) fn omml_element_to_checked(el: &XmlElement) -> Option<(String, String)> {
    let mut raw = String::new();
    docx4_xml::serialize_element(el, &mut raw);
    checked_omml(&raw)
}

// ---------------------------------------------------------------- Value mappers

pub(super) fn map_justification(j: docx4::Justification) -> RichAlignment {
    match j {
        docx4::Justification::Start => RichAlignment::Left,
        docx4::Justification::Center => RichAlignment::Center,
        docx4::Justification::End => RichAlignment::Right,
        docx4::Justification::Both => RichAlignment::Justify,
        docx4::Justification::Distribute => RichAlignment::Distribute,
    }
}

pub(super) fn map_line_spacing(props: &ParagraphProps) -> Option<RichLineSpacing> {
    match props.line_rule {
        Some(docx4::LineRule::AtLeast) => {
            let tw = props.line_spacing_twip?.0;
            RichLineSpacing::from_twips(RichLineSpacing::AtLeast, i64::from(tw))
        }
        Some(docx4::LineRule::Exact) => {
            let tw = props.line_spacing_twip?.0;
            RichLineSpacing::from_twips(RichLineSpacing::Exact, i64::from(tw))
        }
        Some(docx4::LineRule::Auto) | None => {
            if let Some(l240) = props.line_spacing_auto {
                let raw = i64::from(l240.0);
                if raw <= 0 {
                    return None;
                }
                let pct = raw
                    .checked_mul(100)
                    .and_then(|v| v.checked_add(120))
                    .map(|v| v / 240)?;
                return RichLineSpacing::multiple(pct);
            }
            if let Some(tw) = props.line_spacing_twip {
                let raw = i64::from(tw.0);
                if raw > 0 {
                    let pct = raw
                        .checked_mul(100)
                        .and_then(|v| v.checked_add(120))
                        .map(|v| v / 240)?;
                    return RichLineSpacing::multiple(pct);
                }
            }
            None
        }
    }
}

pub(super) fn map_border_edge_with_raw(
    edge: &ModelBorderEdge,
    raw_el: Option<&XmlElement>,
) -> Option<RichBorderLine> {
    if edge.is_none_or_nil() {
        return None;
    }
    let style = RichBorderStyle::from_docx(&edge.val)?;
    let eighths = match raw_el.and_then(|el| el.attr("w:sz")) {
        Some(raw_sz) => raw_sz
            .trim()
            .parse::<u64>()
            .ok()
            .map_or(4u8, |v| v.clamp(2, u64::from(MAX_BORDER_EIGHTHS)) as u8),
        None => {
            if edge.sz_eighth_pt == 0 {
                4
            } else {
                edge.sz_eighth_pt.clamp(2, u16::from(MAX_BORDER_EIGHTHS)) as u8
            }
        }
    };
    let space_pt = match raw_el.and_then(|el| el.attr("w:space")) {
        Some(raw_sp) => raw_sp
            .trim()
            .parse::<u64>()
            .ok()
            .map_or(0u8, |v| v.min(u64::from(MAX_BORDER_SPACE_PT)) as u8),
        None => edge.space_pt.min(u16::from(MAX_BORDER_SPACE_PT)) as u8,
    };
    let color = edge
        .color_hex
        .as_deref()
        .and_then(normalize_hex_color)
        .filter(|c| c != "000000");
    Some(RichBorderLine {
        style,
        eighths,
        space_pt,
        color,
    })
}

pub(super) fn map_para_borders_with_raw(
    pb: &docx4_model::ParagraphBorders,
    raw_pbdr: Option<&XmlElement>,
) -> Option<RichParaBorders> {
    let find_side =
        |side: &str| raw_pbdr.and_then(|el| el.child_elements().find(|c| c.local_name() == side));
    let out = RichParaBorders {
        top: pb
            .top
            .as_ref()
            .and_then(|e| map_border_edge_with_raw(e, find_side("top"))),
        bottom: pb
            .bottom
            .as_ref()
            .and_then(|e| map_border_edge_with_raw(e, find_side("bottom"))),
        left: pb
            .left
            .as_ref()
            .and_then(|e| map_border_edge_with_raw(e, find_side("left"))),
        right: pb
            .right
            .as_ref()
            .and_then(|e| map_border_edge_with_raw(e, find_side("right"))),
    };
    (!out.is_empty()).then_some(out)
}

pub(super) fn map_tab_stops(tabs: &[docx4_model::TabStopSpec]) -> Vec<RichTabStop> {
    let stops = tabs.iter().take(MAX_TAB_STOPS).filter_map(|t| {
        let align = match t.kind {
            TabStopKind::Left => RichTabAlign::Left,
            TabStopKind::Center => RichTabAlign::Center,
            TabStopKind::Right => RichTabAlign::Right,
            TabStopKind::Decimal => RichTabAlign::Decimal,
            TabStopKind::Bar => RichTabAlign::Bar,
            TabStopKind::Clear | TabStopKind::Num => return None,
        };
        let leader = match t.leader {
            TabLeaderKind::Dot => RichTabLeader::Dot,
            TabLeaderKind::Hyphen => RichTabLeader::Hyphen,
            TabLeaderKind::Underscore => RichTabLeader::Underscore,
            TabLeaderKind::None | TabLeaderKind::Heavy | TabLeaderKind::MiddleDot => {
                RichTabLeader::None
            }
        };
        let pos = u32::try_from(t.pos.0).ok()?;
        Some(RichTabStop {
            pos_twips: pos,
            align,
            leader,
        })
    });
    normalize_tab_stops(stops)
}

pub(super) fn map_drop_cap(fp: &docx4_model::FrameProps) -> Option<RichDropCap> {
    let in_margin = match fp.drop_cap.as_deref()? {
        "drop" => false,
        "margin" => true,
        _ => return None,
    };
    let lines = fp.lines.unwrap_or(3);
    if !(2..=10).contains(&lines) {
        return None;
    }
    let distance_twips = fp.h_space.map_or(0, |t| {
        t.0.clamp(0, i32::from(MAX_DROP_CAP_DISTANCE_TWIPS)) as u16
    });
    RichDropCap {
        in_margin,
        lines,
        distance_twips,
    }
    .checked()
}

fn docx_underline_style_index(val: &str) -> u8 {
    const NAMES: [&str; 17] = [
        "single",
        "words",
        "double",
        "thick",
        "dotted",
        "dottedHeavy",
        "dash",
        "dashedHeavy",
        "dashLong",
        "dashLongHeavy",
        "dotDash",
        "dashDotHeavy",
        "dotDotDash",
        "dashDotDotHeavy",
        "wave",
        "wavyHeavy",
        "wavyDouble",
    ];
    NAMES
        .iter()
        .position(|n| *n == val.trim())
        .map_or(0, |i| i as u8)
}

fn docx_ligatures_mask(val: &str) -> u8 {
    match val.trim() {
        "none" => return 0,
        "all" => return 0b1111,
        _ => {}
    }
    const WORDS: [(&str, &str, u8); 4] = [
        ("standard", "Standard", 1),
        ("contextual", "Contextual", 2),
        ("historical", "Historical", 4),
        ("discretional", "Discretional", 8),
    ];
    let mut rest = val.trim();
    let mut mask = 0u8;
    for (lower, upper, bit) in WORDS {
        let word = if mask == 0 { lower } else { upper };
        if let Some(after) = rest.strip_prefix(word) {
            mask |= bit;
            rest = after;
        }
    }
    if rest.is_empty() {
        mask
    } else {
        0
    }
}

pub(super) fn map_run_props(rp: &RunProps, run: &mut RichRun) {
    if let Some(b) = rp.bold {
        run.bold = b;
    }
    if let Some(i) = rp.italic {
        run.italic = i;
    }
    if let Some(ref u) = rp.underline {
        if u.is_active() {
            run.underline = true;
            run.advanced.fx.underline_style = docx_underline_style_index(&u.val);
            if let Some(ref c) = u.color_hex {
                run.advanced.fx.underline_color = parse_rgb(c);
            }
        } else {
            run.underline = false;
        }
    }
    if let Some(ds) = rp.dstrike {
        run.advanced.fx.double_strike = ds;
    }
    if let Some(s) = rp.strike {
        run.strike = s;
    }
    if let Some(c) = rp.caps {
        run.advanced.fx.all_caps = c;
    }
    if let Some(sc) = rp.small_caps {
        run.advanced.fx.small_caps = sc;
    }
    if let Some(v) = rp.vanish {
        run.advanced.fx.hidden = v;
    }
    if let Some(sz) = rp.size_hps {
        if sz.0 > 0 {
            run.size_half_pt = u16::try_from(sz.0).ok();
        }
    }
    if let Some(ref fonts) = rp.fonts {
        let latin = fonts
            .ascii
            .as_deref()
            .or(fonts.h_ansi.as_deref())
            .or(fonts.cs.as_deref())
            .map(str::trim)
            .filter(|s| !s.is_empty());
        let ea = fonts
            .east_asia
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty());
        match (latin, ea) {
            (Some(f), Some(e)) => {
                run.font = Some(f.to_string());
                if f != e {
                    run.font_east_asia = Some(e.to_string());
                }
            }
            (Some(f), None) => {
                run.font = Some(f.to_string());
            }
            (None, Some(e)) => {
                run.font = Some(e.to_string());
            }
            (None, None) => {}
        }
    }
    if let Some(ref hex) = rp.color_hex {
        if let Some(norm) = normalize_hex_color(hex) {
            run.color = Some(norm);
        }
    }
    if let Some(ref hl) = rp.highlight {
        if let Some(hex) = highlight_name_to_hex(hl) {
            run.highlight = Some(hex);
        }
    } else if let Some(ref fill) = rp.shading_fill_hex {
        if let Some(norm) = normalize_hex_color(fill) {
            run.highlight = Some(norm);
        }
    }
    if let Some(va) = rp.vert_align {
        run.script = match va {
            VertAlignRun::Baseline => RichScript::Normal,
            VertAlignRun::Superscript => RichScript::Superscript,
            VertAlignRun::Subscript => RichScript::Subscript,
        };
    }
    if let Some(sp) = rp.char_spacing_twip {
        run.letter_spacing_twips = letter_spacing(i64::from(sp.0));
    }
    if let Some(scale) = rp.char_scale_pct {
        run.advanced.scale_percent = char_scale(i64::from(scale));
    }

    // Residual children inside <w:rPr> (w:position, w:kern, w:snapToGrid, w:em, w14:*)
    for child in &rp.residual_children {
        apply_rpr_residual(child, &mut run.advanced);
    }
}

fn apply_rpr_residual(el: &XmlElement, adv: &mut CharAdvanced) {
    match el.qname.as_str() {
        "w:position" => {
            if let Some(v) = el.attr("w:val").and_then(|s| s.trim().parse::<i64>().ok()) {
                adv.position_half_pt = char_position(v);
            }
        }
        "w:kern" => {
            if let Some(v) = el.attr("w:val").and_then(|s| s.trim().parse::<i64>().ok()) {
                adv.kerning_half_pt = char_kerning(v);
            }
        }
        "w:snapToGrid" => {
            let on = el
                .attr("w:val")
                .is_none_or(|v| !matches!(v, "0" | "false" | "off"));
            if !on {
                adv.grid_snap_off = true;
            }
        }
        "w:em" => {
            if let Some(val) = el.attr("w:val") {
                adv.fx.emphasis = match val.trim() {
                    "dot" => 1,
                    "comma" => 2,
                    "circle" => 3,
                    "underDot" => 4,
                    _ => 0,
                };
            }
        }
        "w14:textFill" => {
            if let Some(grad_el) = el.child_elements().find(|c| c.local_name() == "gradFill") {
                adv.fx.text_gradient = parse_w14_grad_fill(grad_el);
                adv.fx.text_fill_color = None;
            } else {
                adv.fx.text_gradient = None;
                adv.fx.text_fill_color = find_w14_srgb(el);
            }
        }
        "w14:textOutline" => {
            let mut width_qpt = 4u16;
            if let Some(w_emu) = el
                .attr("w14:w")
                .or_else(|| el.attr("w"))
                .and_then(|s| s.trim().parse::<u64>().ok())
            {
                let qpt = ((w_emu + 1587) / 3175).clamp(1, u64::from(MAX_TEXT_OUTLINE_QPT)) as u16;
                width_qpt = qpt;
            }
            let color = find_w14_srgb(el).unwrap_or(0);
            adv.fx.text_outline_width_qpt = Some(width_qpt);
            adv.fx.text_outline_color = Some(color);
        }
        "w14:shadow" => {
            adv.fx.text_shadow = true;
        }
        "w14:glow" => {
            if let Some(c) = find_w14_srgb(el) {
                adv.fx.text_glow_color = Some(c);
            }
        }
        "w14:reflection" => {
            adv.fx.text_reflection = true;
        }
        "w14:ligatures" => {
            if let Some(val) = el.attr("w14:val") {
                adv.open_type.ligatures = docx_ligatures_mask(val);
            }
        }
        "w14:numForm" => {
            if let Some(val) = el.attr("w14:val") {
                adv.open_type.num_form = match val.trim() {
                    "lining" => 1,
                    "oldStyle" => 2,
                    _ => 0,
                };
            }
        }
        "w14:numSpacing" => {
            if let Some(val) = el.attr("w14:val") {
                adv.open_type.num_spacing = match val.trim() {
                    "proportional" => 1,
                    "tabular" => 2,
                    _ => 0,
                };
            }
        }
        "w14:cntxtAlts" => {
            let on = el
                .attr("w14:val")
                .is_none_or(|v| !matches!(v, "0" | "false" | "off"));
            adv.open_type.contextual_alts = on;
        }
        "w14:stylisticSets" => {
            let mut bits = 0u32;
            for ch in el.child_elements() {
                if ch.local_name() == "styleSet" {
                    if let Some(id) = ch.attr("w14:id").and_then(|s| s.parse::<u32>().ok()) {
                        if (1..=20).contains(&id) {
                            let off = ch
                                .attr("w14:val")
                                .is_some_and(|v| matches!(v.trim(), "0" | "false" | "off"));
                            if off {
                                bits &= !(1u32 << (id - 1));
                            } else {
                                bits |= 1u32 << (id - 1);
                            }
                        }
                    }
                }
            }
            if bits != 0 {
                adv.open_type.style_sets = bits;
            }
        }
        _ => {}
    }
}

fn find_w14_srgb(el: &XmlElement) -> Option<u32> {
    for ch in el.child_elements() {
        if ch.local_name() == "srgbClr" {
            if let Some(val) = ch.attr("w14:val").or_else(|| ch.attr("val")) {
                if let Some(rgb) = parse_rgb(val) {
                    return Some(rgb);
                }
            }
        }
        if let Some(rgb) = find_w14_srgb(ch) {
            return Some(rgb);
        }
    }
    None
}

// ---------------------------------------------------------------- Style & Numbering Resolver

#[derive(Default)]
pub(super) struct StyleNameMeta {
    pub(super) display_names: HashMap<String, String>,
    pub(super) custom_styles: Vec<RichStyleDef>,
    pub(super) custom_id_to_name: HashMap<String, String>,
    pub(super) warnings: Vec<String>,
}

pub(super) fn parse_style_names_and_customs(
    styles_xml: Option<&[u8]>,
    sheet: &StyleSheet,
) -> StyleNameMeta {
    let mut meta = StyleNameMeta::default();
    let Some(bytes) = styles_xml else {
        return meta;
    };
    let Ok(xml_doc) = docx4_xml::parse_xml_bytes(bytes, &consorsoffice_xml_limits()) else {
        return meta;
    };
    let mut seen_custom_names: HashSet<String> = HashSet::new();
    let mut dropped_custom_count = 0usize;
    let mut dropped_style_links = false;
    for el in xml_doc.root.child_elements() {
        if el.local_name() != "style" {
            continue;
        }
        let Some(id) = el.attr("w:styleId").filter(|s| !s.is_empty()) else {
            continue;
        };
        let style_type = match el.attr("w:type") {
            None | Some("paragraph") => Some(RichStyleType::Paragraph),
            Some("character") => Some(RichStyleType::Character),
            Some("linked") => Some(RichStyleType::Linked),
            Some(_) => None,
        };
        let is_custom = el
            .attr("w:customStyle")
            .is_some_and(|v| matches!(v, "1" | "true"));
        let name = el
            .child_elements()
            .find(|c| c.local_name() == "name")
            .and_then(|c| c.attr("w:val"))
            .unwrap_or(id)
            .trim()
            .to_string();
        if !name.is_empty() {
            meta.display_names.insert(id.to_string(), name.clone());
        }
        if let Some(style_type) = style_type {
            if is_custom && !name.is_empty() && !is_reserved_style_name(&name) {
                if meta.custom_styles.len() >= MAX_CUSTOM_STYLES {
                    dropped_custom_count += 1;
                    continue;
                }
                if !seen_custom_names.insert(name.clone()) {
                    continue;
                }
                let has_link_or_keep = el.child_elements().any(|c| {
                    matches!(c.local_name(), "next" | "link")
                        || (c.local_name() == "basedOn"
                            && c.attr("w:val").is_some_and(|v| v != "Normal"))
                });
                if has_link_or_keep {
                    dropped_style_links = true;
                }
                if let Some(def) = sheet.styles.get(id) {
                    let mut r = RichRun::default();
                    map_run_props(&def.r_pr, &mut r);
                    let raw_ppr = el.child_elements().find(|c| c.local_name() == "pPr");
                    let raw_rpr = el.child_elements().find(|c| c.local_name() == "rPr");
                    let raw_pbdr =
                        raw_ppr.and_then(|p| p.child_elements().find(|c| c.local_name() == "pBdr"));
                    let borders = def
                        .p_pr
                        .borders
                        .as_ref()
                        .and_then(|b| map_para_borders_with_raw(b, raw_pbdr))
                        .filter(|b| !b.is_empty());
                    let shading = def
                        .p_pr
                        .shading_fill_hex
                        .as_deref()
                        .and_then(normalize_hex_color);
                    let tab_stops = normalize_tab_stops(map_tab_stops(&def.p_pr.tabs));
                    let frame = raw_ppr
                        .and_then(|p| {
                            p.child_elements().find(|c| {
                                c.local_name() == "framePr" && c.attr("w:dropCap").is_none()
                            })
                        })
                        .and_then(parse_style_frame_el)
                        .and_then(|f| f.checked());
                    let numbering = match (
                        el.attr("eo:numKind"),
                        el.attr("eo:numStyle"),
                        el.attr("eo:numFormat"),
                    ) {
                        (Some(kind), Some(num_style), Some(format)) => Some(RichStyleNumbering {
                            kind: kind.to_string(),
                            num_style: num_style.to_string(),
                            format: format.to_string(),
                            start: el
                                .attr("eo:numStart")
                                .and_then(|v| v.trim().parse().ok())
                                .unwrap_or(1),
                            indent_twips: el
                                .attr("eo:numIndent")
                                .and_then(|v| v.trim().parse().ok())
                                .unwrap_or(0),
                        }),
                        _ => None,
                    };
                    let language = raw_rpr
                        .and_then(|rp| rp.child_elements().find(|c| c.local_name() == "lang"))
                        .and_then(|l| l.attr("w:eastAsia").or_else(|| l.attr("w:val")))
                        .and_then(|v| RichDocumentLanguage::from_wire_name(v.trim()));
                    let q_format = el.child_elements().any(|c| c.local_name() == "qFormat");
                    let auto_update = el
                        .child_elements()
                        .any(|c| c.local_name() == "autoRedefine");
                    let template_scope = el.attr("eo:scope") == Some("template");
                    let shortcut = el.attr("eo:shortcut").map(str::to_string);
                    let style_def = RichStyleDef {
                        name: name.clone(),
                        alignment: def.p_pr.justification.map(map_justification),
                        space_before_twips: def
                            .p_pr
                            .space_before
                            .and_then(|t| u32::try_from(t.0).ok())
                            .map(|v| v.min(MAX_PARA_SPACING_TWIPS)),
                        space_after_twips: def
                            .p_pr
                            .space_after
                            .and_then(|t| u32::try_from(t.0).ok())
                            .map(|v| v.min(MAX_PARA_SPACING_TWIPS)),
                        line_spacing: map_line_spacing(&def.p_pr),
                        left_indent_twips: def
                            .p_pr
                            .indent_left
                            .and_then(|t| u32::try_from(t.0).ok()),
                        first_line_indent_twips: def
                            .p_pr
                            .indent_first_line
                            .map(|t| t.0)
                            .or_else(|| def.p_pr.indent_hanging.map(|t| -t.0)),
                        bold: r.bold,
                        italic: r.italic,
                        underline: r.underline,
                        size_half_pt: r.size_half_pt,
                        font: r.font,
                        color: r.color,
                        tab_stops,
                        borders,
                        shading,
                        frame,
                        numbering,
                        language,
                        shortcut,
                        advanced: r.advanced,
                        q_format,
                        auto_update,
                        template_scope,
                        style_type,
                    };
                    if let Some(checked) = style_def.checked() {
                        meta.custom_id_to_name.insert(id.to_string(), name);
                        meta.custom_styles.push(checked);
                    }
                }
            }
        }
    }
    if dropped_style_links {
        meta.warnings.push(
            "사용자 스타일의 기반 스타일·다음 스타일·문단 유지 속성은 가져오지 않았습니다."
                .to_string(),
        );
    }
    if dropped_custom_count > 0 {
        meta.warnings.push(format!(
            "사용자 스타일이 한도({MAX_CUSTOM_STYLES})를 넘어 {dropped_custom_count}개는 건너뛰었습니다."
        ));
    }
    meta
}

pub(super) fn read_docx_defaults(
    sheet: &StyleSheet,
    settings: &DocumentSettings,
    has_styles_part: bool,
) -> Option<RichDefaults> {
    let mut d = RichDefaults {
        font: None,
        east_asian_font: None,
        size_half_points: 20,
        alignment: None,
        space_before_twips: 0,
        space_after_twips: 0,
        line_240ths: 240,
        tab_stop_twips: 720,
    };
    if settings.default_tab_stop.0 > 0 {
        d.tab_stop_twips = (settings.default_tab_stop.0 as u32).clamp(144, 2880);
    }
    if !has_styles_part {
        return Some(d);
    }
    let apply_r = |r: &RunProps, d: &mut RichDefaults| {
        if let Some(ref f) = r.fonts {
            let latin = f
                .ascii
                .as_deref()
                .or(f.h_ansi.as_deref())
                .map(str::trim)
                .filter(|s| !s.is_empty());
            let latin_resolved = latin.or_else(|| {
                f.ascii_theme
                    .as_deref()
                    .or(f.h_ansi_theme.as_deref())
                    .map(|t| {
                        if t.starts_with("major") {
                            sheet.theme_fonts.major_latin.as_str()
                        } else {
                            sheet.theme_fonts.minor_latin.as_str()
                        }
                    })
                    .filter(|s| !s.is_empty())
            });
            let ea = f
                .east_asia
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .or_else(|| {
                    f.east_asia_theme
                        .as_deref()
                        .map(|t| {
                            if t.starts_with("major") {
                                sheet.theme_fonts.major_east_asia.as_str()
                            } else {
                                sheet.theme_fonts.minor_east_asia.as_str()
                            }
                        })
                        .filter(|s| !s.is_empty())
                });
            if let Some(v) = latin_resolved {
                d.font = Some(v.to_string());
            }
            if let Some(v) = ea {
                d.east_asian_font = Some(v.to_string());
            }
        }
        if let Some(sz) = r.size_hps {
            if sz.0 > 0 {
                d.size_half_points = sz.0.clamp(1, i32::from(u16::MAX)) as u16;
            }
        }
    };
    let apply_p = |p: &ParagraphProps, d: &mut RichDefaults| {
        if let Some(sb) = p.space_before.and_then(|t| u32::try_from(t.0).ok()) {
            d.space_before_twips = sb.min(MAX_PARA_SPACING_TWIPS);
        }
        if let Some(sa) = p.space_after.and_then(|t| u32::try_from(t.0).ok()) {
            d.space_after_twips = sa.min(MAX_PARA_SPACING_TWIPS);
        }
        if let Some(l240) = p.line_spacing_auto {
            if l240.0 > 0 {
                d.line_240ths = l240.0.clamp(120, 2400) as u32;
            }
        }
        if let Some(j) = p.justification {
            d.alignment = Some(map_justification(j));
        }
    };
    apply_r(&sheet.doc_default_r, &mut d);
    apply_p(&sheet.doc_default_p, &mut d);
    // Default paragraph style (Normal) overrides docDefaults.
    if let Some(normal) = sheet.styles.get("Normal").or_else(|| {
        sheet
            .styles
            .values()
            .find(|s| s.is_default && format!("{:?}", s.kind).contains("Paragraph"))
    }) {
        apply_r(&normal.r_pr, &mut d);
        apply_p(&normal.p_pr, &mut d);
    }
    Some(d)
}

pub(super) fn classify_style_role(
    style_id: &str,
    display_name: Option<&str>,
    source: Option<&RichTocSource>,
) -> (u8, bool, Option<RichListKind>, Option<RichToc>) {
    let check_name = |raw: &str| -> (u8, bool, Option<RichListKind>, Option<RichToc>) {
        let compact: String = raw
            .chars()
            .filter(|c| !c.is_whitespace() && *c != '_')
            .collect::<String>()
            .to_ascii_lowercase();
        if let Some(rest) = compact
            .strip_prefix("heading")
            .or_else(|| compact.strip_prefix("제목"))
        {
            if let Ok(lvl) = rest.parse::<u8>() {
                if (1..=6).contains(&lvl) {
                    return (lvl, false, None, None);
                }
            }
        }
        if compact == "caption" || compact == "캡션" {
            return (0, true, None, None);
        }
        if compact == "listbullet" {
            return (0, false, Some(RichListKind::Bullet), None);
        }
        if compact == "listnumber" {
            return (0, false, Some(RichListKind::Ordered), None);
        }
        if compact == "tocheading" {
            return (0, false, None, Some(RichToc::Title));
        }
        if let Some(rest) = compact.strip_prefix("toc") {
            if let Ok(lvl) = rest.parse::<u8>() {
                if (1..=MAX_TOC_LEVEL).contains(&lvl) {
                    return (0, false, None, Some(RichToc::Entry(lvl)));
                }
            }
        }
        if let Some(src) = source {
            if let Some(role) = generated_role_from_name(raw, src) {
                return (0, false, None, Some(role));
            }
        }
        if compact == "tableoffigures" {
            return (0, false, None, Some(RichToc::Entry(1)));
        }
        if compact == "bibliography" {
            return (0, false, None, Some(RichToc::Entry(1)));
        }
        if compact == "indexheading" {
            return (0, false, None, Some(RichToc::Group));
        }
        if let Some(rest) = compact.strip_prefix("index") {
            if let Ok(lvl) = rest.parse::<u8>() {
                if (1..=MAX_TOC_LEVEL).contains(&lvl) {
                    return (0, false, None, Some(RichToc::Entry(lvl)));
                }
            }
        }
        (0, false, None, None)
    };
    let r1 = check_name(style_id);
    if r1 != (0, false, None, None) {
        return r1;
    }
    if let Some(dn) = display_name {
        return check_name(dn);
    }
    (0, false, None, None)
}

pub(super) fn resolve_numbering_level(
    numbering: Option<&NumberingSheet>,
    num_id: i32,
    ilvl: u8,
) -> Option<(RichListKind, Option<RichListNumber>)> {
    if num_id <= 0 {
        return None;
    }
    let Some(sheet) = numbering else {
        return Some((RichListKind::Bullet, None));
    };
    let Some(inst) = sheet.nums.get(&num_id) else {
        return Some((RichListKind::Bullet, None));
    };
    let lvl_idx = usize::from(ilvl.min(8));
    let Some(lvl) = inst
        .overrides
        .get(&ilvl)
        .and_then(|ov| ov.level_def_override.as_ref())
        .or_else(|| {
            sheet
                .abstract_nums
                .get(&inst.abstract_num_id)
                .and_then(|abs| abs.levels[lvl_idx].as_ref().or(abs.levels[0].as_ref()))
        })
    else {
        return Some((RichListKind::Bullet, None));
    };
    if lvl.num_fmt == NumFmt::Bullet {
        return Some((RichListKind::Bullet, None));
    }
    if lvl.num_fmt == NumFmt::None {
        return None;
    }
    let format = match lvl.num_fmt {
        NumFmt::LowerLetter => RichNumberFormat::LowerLatin,
        NumFmt::UpperLetter => RichNumberFormat::UpperLatin,
        NumFmt::LowerRoman => RichNumberFormat::LowerRoman,
        NumFmt::UpperRoman => RichNumberFormat::UpperRoman,
        NumFmt::KoreanGanada | NumFmt::KoreanChosung => RichNumberFormat::HangulSyllable,
        _ => RichNumberFormat::Decimal,
    };
    let trimmed = lvl.lvl_text.trim();
    let enclosure = if trimmed.starts_with('(') && trimmed.ends_with(')') {
        RichNumberEnclosure::Parentheses
    } else if trimmed.ends_with(')') {
        RichNumberEnclosure::RightParenthesis
    } else {
        RichNumberEnclosure::Dot
    };
    let num = RichListNumber { format, enclosure };
    let is_plain_decimal = num == RichListNumber::default();
    Some((RichListKind::Ordered, (!is_plain_decimal).then_some(num)))
}

// ---------------------------------------------------------------- Settings & Core Properties

#[derive(Default)]
pub(super) struct DocxSettingsExtras {
    pub(super) track_changes: bool,
    pub(super) mirror_margins: bool,
    pub(super) gutter_at_top: bool,
    pub(super) book_fold: bool,
    pub(super) display_background: bool,
    pub(super) align_borders_and_edges: bool,
    pub(super) do_not_surround_header: bool,
    pub(super) do_not_surround_footer: bool,
    pub(super) hyphenation: Option<RichHyphenation>,
    pub(super) protection: Option<RichDocumentProtection>,
    pub(super) drawing_grid: Option<RichDrawingGrid>,
}

fn on_off_attr(el: &XmlElement) -> bool {
    el.attr("w:val")
        .is_none_or(|v| !matches!(v, "0" | "false" | "off"))
}

pub(super) fn read_settings_extras(settings: &DocumentSettings) -> DocxSettingsExtras {
    let mut out = DocxSettingsExtras::default();
    let mut auto_hyph = false;
    let mut hyph_zone: Option<u16> = None;
    let mut hyph_limit: Option<u8> = None;
    let mut hyph_caps = true;
    let mut grid = RichDrawingGrid::default();
    let mut has_grid = false;

    for el in settings.raw_root.child_elements() {
        match el.local_name() {
            "trackRevisions" => out.track_changes = on_off_attr(el),
            "mirrorMargins" => out.mirror_margins = on_off_attr(el),
            "gutterAtTop" => out.gutter_at_top = on_off_attr(el),
            "bookFoldPrinting" => out.book_fold = on_off_attr(el),
            "displayBackgroundShape" => out.display_background = on_off_attr(el),
            "alignBordersAndEdges" => out.align_borders_and_edges = on_off_attr(el),
            "bordersDoNotSurroundHeader" => out.do_not_surround_header = on_off_attr(el),
            "bordersDoNotSurroundFooter" => out.do_not_surround_footer = on_off_attr(el),
            "autoHyphenation" => auto_hyph = on_off_attr(el),
            "doNotHyphenateCaps" => hyph_caps = !on_off_attr(el),
            "hyphenationZone" => {
                if let Some(v) = el.attr("w:val").and_then(|s| s.parse::<u16>().ok()) {
                    hyph_zone = Some(v.clamp(72, 2880));
                }
            }
            "consecutiveHyphenLimit" => {
                if let Some(v) = el.attr("w:val").and_then(|s| s.parse::<u8>().ok()) {
                    hyph_limit = Some(v);
                }
            }
            "documentProtection" => {
                let mut raw_el = String::new();
                docx4_xml::serialize_element(el, &mut raw_el);
                if let Ok(evs) = XmlReader::new(&raw_el).collect::<Result<Vec<_>, _>>() {
                    if let Some(XmlEvent::Start { attrs, .. }) = evs.first() {
                        out.protection = RichDocumentProtection::from_docx_attrs(attrs);
                    }
                }
            }
            "drawingGridHorizontalSpacing" => {
                if let Some(v) = el
                    .attr("w:val")
                    .and_then(|s| s.trim().parse::<u32>().ok())
                    .filter(|v| (1..=MAX_PAGE_MARGIN_TWIPS).contains(v))
                {
                    grid.horizontal_spacing = v;
                    has_grid = true;
                }
            }
            "drawingGridVerticalSpacing" => {
                if let Some(v) = el
                    .attr("w:val")
                    .and_then(|s| s.trim().parse::<u32>().ok())
                    .filter(|v| (1..=MAX_PAGE_MARGIN_TWIPS).contains(v))
                {
                    grid.vertical_spacing = v;
                    has_grid = true;
                }
            }
            "displayHorizontalDrawingGridEvery" => {
                if let Some(v) = el
                    .attr("w:val")
                    .and_then(|s| s.trim().parse::<u8>().ok())
                    .filter(|v| *v <= MAX_DRAWING_GRID_EVERY)
                {
                    grid.horizontal_every = v;
                    has_grid = true;
                }
            }
            "displayVerticalDrawingGridEvery" => {
                if let Some(v) = el
                    .attr("w:val")
                    .and_then(|s| s.trim().parse::<u8>().ok())
                    .filter(|v| *v <= MAX_DRAWING_GRID_EVERY)
                {
                    grid.vertical_every = v;
                    has_grid = true;
                }
            }
            "doNotUseMarginsForDrawingGridOrigin" => {
                grid.use_margins = !on_off_attr(el);
                has_grid = true;
            }
            "drawingGridHorizontalOrigin" => {
                if let Some(v) = el
                    .attr("w:val")
                    .and_then(|s| s.trim().parse::<u32>().ok())
                    .filter(|v| *v <= MAX_PAGE_MARGIN_TWIPS)
                {
                    grid.horizontal_origin = v;
                    has_grid = true;
                }
            }
            "drawingGridVerticalOrigin" => {
                if let Some(v) = el
                    .attr("w:val")
                    .and_then(|s| s.trim().parse::<u32>().ok())
                    .filter(|v| *v <= MAX_PAGE_MARGIN_TWIPS)
                {
                    grid.vertical_origin = v;
                    has_grid = true;
                }
            }
            _ => {}
        }
    }
    if has_grid {
        out.drawing_grid = grid.checked();
    }
    if auto_hyph {
        out.hyphenation = RichHyphenation {
            auto: true,
            caps: hyph_caps,
            zone_twips: hyph_zone.map(u32::from),
            limit: hyph_limit.map(u16::from),
        }
        .checked();
    }
    out
}

pub(super) fn read_core_properties(pkg: &OpcPackage) -> (String, RichProperties) {
    let mut title = String::new();
    let mut props = RichProperties::default();
    let Some(bytes) = pkg.part_bytes("docProps/core.xml") else {
        return (title, props);
    };
    let Ok(doc) = docx4_xml::parse_xml_bytes(bytes, &consorsoffice_xml_limits()) else {
        return (title, props);
    };
    let trim_prop = |s: String| -> Option<String> {
        let t = s.trim();
        if t.is_empty() || t.len() > MAX_PROPERTY_BYTES {
            None
        } else {
            Some(t.to_string())
        }
    };
    for ch in doc.root.child_elements() {
        let txt = ch.text_concat();
        match ch.local_name() {
            "title" => {
                if !txt.is_empty() {
                    title = txt;
                }
            }
            "creator" => props.author = trim_prop(txt).unwrap_or_default(),
            "subject" => props.subject = trim_prop(txt).unwrap_or_default(),
            "keywords" => props.keywords = trim_prop(txt).unwrap_or_default(),
            "description" => props.comments = trim_prop(txt).unwrap_or_default(),
            _ => {}
        }
    }
    (title, props)
}

// ---------------------------------------------------------------- Page Setup, Columns, Background

pub(super) fn binding_of(
    gutter_twips: u32,
    mirror_margins: bool,
    gutter_at_top: bool,
    book_fold: bool,
) -> RichBinding {
    let kind = if book_fold {
        RichBindingKind::BookFold
    } else if mirror_margins {
        RichBindingKind::Duplex
    } else if gutter_at_top {
        RichBindingKind::Top
    } else {
        RichBindingKind::Single
    };
    RichBinding {
        kind,
        gutter: gutter_twips.min(MAX_PAGE_MARGIN_TWIPS),
    }
}

pub(super) fn fitting_setup(
    margins: Option<RichPageMargins>,
    paper: Option<RichPaper>,
    binding: RichBinding,
) -> (Option<RichPageMargins>, Option<RichPaper>) {
    let Some(m) = margins else {
        return (None, paper);
    };
    let ref_paper = paper.unwrap_or(RichPaper::A4);
    if ref_paper.holds_bound(&m, binding) {
        (Some(m), paper)
    } else {
        (None, None)
    }
}

pub(super) struct ParsedSection {
    pub(super) break_kind: RichSectionBreak,
    pub(super) paper: Option<RichPaper>,
    pub(super) margins: Option<RichPageMargins>,
    pub(super) gutter: u32,
    pub(super) paper_source: RichPaperSource,
    pub(super) direction: RichSectionDirection,
    pub(super) doc_grid: RichDocGrid,
    pub(super) text_direction: PageTextDirection,
    pub(super) page_border: Option<RichPageBorder>,
    pub(super) line_numbers: Option<RichLineNumbers>,
    pub(super) page_start: Option<u16>,
    pub(super) cols: Option<RichColumns>,
    pub(super) col_look: Option<RichColumnLook>,
    pub(super) col_specs: Option<Box<[RichColumnSpec]>>,
}

pub(super) fn parse_sect_pr(sect: &SectPr) -> ParsedSection {
    let break_kind = match sect.break_kind {
        SectionBreakKind::NextPage => RichSectionBreak::NextPage,
        SectionBreakKind::Continuous => RichSectionBreak::Continuous,
        SectionBreakKind::EvenPage => RichSectionBreak::EvenPage,
        SectionBreakKind::OddPage => RichSectionBreak::OddPage,
    };

    let mut has_pg_sz = false;
    let mut landscape = false;
    let mut pg_sz_over_bound = false;
    let mut has_pg_mar = false;
    let mut pg_mar_complete = false;
    let mut gutter = 0u32;
    let mut page_start: Option<u16> = None;
    let mut paper_source = RichPaperSource::default();
    let mut direction = RichSectionDirection::LeftToRight;
    let mut doc_grid = RichDocGrid::default();
    let mut text_direction = PageTextDirection::Horizontal;

    for ch in sect.raw.child_elements() {
        match ch.local_name() {
            "pgSz" => {
                has_pg_sz = true;
                landscape = ch.attr("w:orient") == Some("landscape");
                let raw_w = ch.attr("w:w").and_then(|s| s.trim().parse::<u64>().ok());
                let raw_h = ch.attr("w:h").and_then(|s| s.trim().parse::<u64>().ok());
                if raw_w.is_none_or(|v| v == 0 || v > u64::from(MAX_PAGE_MARGIN_TWIPS))
                    || raw_h.is_none_or(|v| v == 0 || v > u64::from(MAX_PAGE_MARGIN_TWIPS))
                {
                    pg_sz_over_bound = true;
                }
            }
            "pgMar" => {
                has_pg_mar = true;
                let req_ok = ["w:top", "w:bottom", "w:header", "w:footer"]
                    .iter()
                    .all(|k| {
                        ch.attr(k)
                            .and_then(|s| s.trim().parse::<i64>().ok())
                            .is_some_and(|v| {
                                v.checked_abs()
                                    .is_some_and(|a| a as u64 <= u64::from(MAX_PAGE_MARGIN_TWIPS))
                            })
                    });
                pg_mar_complete = req_ok;
                if let Some(g) = ch.attr("w:gutter").and_then(|s| s.parse::<u32>().ok()) {
                    gutter = g.min(MAX_PAGE_MARGIN_TWIPS);
                }
            }
            "paperSrc" => {
                let bin = |k: &str| {
                    ch.attr(k)
                        .and_then(|v| v.trim().parse::<u16>().ok())
                        .unwrap_or(0)
                };
                paper_source = RichPaperSource {
                    first: bin("w:first"),
                    other: bin("w:other"),
                };
            }
            "bidi" => {
                let on = ch
                    .attr("w:val")
                    .is_none_or(|v| !matches!(v.trim(), "0" | "false" | "off"));
                direction = if on {
                    RichSectionDirection::RightToLeft
                } else {
                    RichSectionDirection::LeftToRight
                };
            }
            "docGrid" => {
                let kind = ch
                    .attr("w:type")
                    .map(str::trim)
                    .and_then(RichDocGridKind::from_wire_name)
                    .unwrap_or_default();
                let line_pitch = ch
                    .attr("w:linePitch")
                    .and_then(|v| v.trim().parse::<u16>().ok())
                    .unwrap_or(0);
                let char_space = ch
                    .attr("w:charSpace")
                    .and_then(|v| v.trim().parse::<i16>().ok())
                    .unwrap_or(0);
                doc_grid = RichDocGrid {
                    kind,
                    chars_per_line: 0,
                    lines_per_page: 0,
                    line_pitch,
                    char_space,
                };
            }
            "textDirection" => {
                text_direction = match ch.attr("w:val").map(str::trim) {
                    Some("tbRl" | "tbRlV" | "btLr" | "tbLrV") => PageTextDirection::Vertical,
                    _ => PageTextDirection::Horizontal,
                };
            }
            "pgNumType" => {
                if let Some(s) = ch.attr("w:start").and_then(|v| v.parse::<u16>().ok()) {
                    if (1..=MAX_PAGE_START).contains(&s) {
                        page_start = Some(s);
                    }
                }
            }
            _ => {}
        }
    }

    let paper = if has_pg_sz && !pg_sz_over_bound && sect.page_width.0 > 0 && sect.page_height.0 > 0
    {
        let mut w = sect.page_width.0 as u32;
        let mut h = sect.page_height.0 as u32;
        if landscape && h > w {
            std::mem::swap(&mut w, &mut h);
        }
        Some(RichPaper {
            width: w,
            height: h,
        })
    } else {
        None
    };

    let margins = if has_pg_mar && pg_mar_complete && !pg_sz_over_bound {
        Some(RichPageMargins {
            top: sect.margin_top.0.unsigned_abs().min(MAX_PAGE_MARGIN_TWIPS),
            bottom: sect
                .margin_bottom
                .0
                .unsigned_abs()
                .min(MAX_PAGE_MARGIN_TWIPS),
            left: (sect.margin_left.0.max(0) as u32).min(MAX_PAGE_MARGIN_TWIPS),
            right: (sect.margin_right.0.max(0) as u32).min(MAX_PAGE_MARGIN_TWIPS),
            header: (sect.header_margin.0.max(0) as u32).min(MAX_PAGE_MARGIN_TWIPS),
            footer: (sect.footer_margin.0.max(0) as u32).min(MAX_PAGE_MARGIN_TWIPS),
        })
    } else {
        None
    };

    let raw_pg_borders = sect
        .raw
        .child_elements()
        .find(|c| c.local_name() == "pgBorders");
    let page_border = sect.pg_borders.as_ref().and_then(|pb| {
        let find_side = |side: &str| {
            raw_pg_borders.and_then(|el| el.child_elements().find(|c| c.local_name() == side))
        };
        let borders = RichParaBorders {
            top: pb
                .top
                .as_ref()
                .and_then(|e| map_border_edge_with_raw(e, find_side("top"))),
            bottom: pb
                .bottom
                .as_ref()
                .and_then(|e| map_border_edge_with_raw(e, find_side("bottom"))),
            left: pb
                .left
                .as_ref()
                .and_then(|e| map_border_edge_with_raw(e, find_side("left"))),
            right: pb
                .right
                .as_ref()
                .and_then(|e| map_border_edge_with_raw(e, find_side("right"))),
        };
        if borders.is_empty() {
            return None;
        }
        let has_frame = raw_pg_borders.is_some_and(|el| {
            el.child_elements()
                .any(|s| s.attr("w:frame").is_some_and(|v| matches!(v, "1" | "true")))
        });
        let has_shadow = raw_pg_borders.is_some_and(|el| {
            el.child_elements().any(|s| {
                s.attr("w:shadow")
                    .is_some_and(|v| matches!(v, "1" | "true"))
            })
        });
        let art_match = raw_pg_borders.and_then(|el| {
            ["top", "left", "bottom", "right"]
                .into_iter()
                .find_map(|side| {
                    let s = el.child_elements().find(|c| c.local_name() == side)?;
                    let val = s.attr("w:val")?;
                    let art = RichPageBorderArt::from_wire_name(val)?;
                    let pt = s
                        .attr("w:sz")
                        .and_then(|raw| raw.trim().parse::<u64>().ok())
                        .map_or(DEFAULT_ART_BORDER_PT, |v| {
                            v.clamp(u64::from(MIN_ART_BORDER_PT), u64::from(MAX_ART_BORDER_PT))
                                as u8
                        });
                    Some((art, pt))
                })
        });
        let (art, art_size_pt) = match art_match {
            Some((a, pt)) => (Some(a), Some(pt)),
            None => (None, None),
        };
        let display = raw_pg_borders
            .and_then(|el| el.attr("w:display"))
            .and_then(crate::RichPageBorderDisplay::from_wire_name)
            .unwrap_or_default();
        let always_in_front = raw_pg_borders
            .and_then(|el| el.attr("w:zOrder"))
            .is_none_or(|v| !v.trim().eq_ignore_ascii_case("back"));
        Some(RichPageBorder {
            borders,
            from_text: pb.offset_from != "page",
            effect: if has_frame {
                RichPageBorderEffect::ThreeD
            } else if has_shadow {
                RichPageBorderEffect::Shadow
            } else {
                RichPageBorderEffect::None
            },
            art,
            art_size_pt,
            surround_header: true,
            surround_footer: true,
            display,
            always_in_front,
            align_borders_and_edges: false,
        })
    });

    let raw_ln_num = sect
        .raw
        .child_elements()
        .find(|c| c.local_name() == "lnNumType");
    let line_numbers = sect.ln_num_type.as_ref().and_then(|ln| {
        let restart = match ln.restart.as_str() {
            "newSection" => RichLineNumberRestart::EachSection,
            "continuous" => RichLineNumberRestart::Continuous,
            _ => RichLineNumberRestart::EachPage,
        };
        // ECMA-376 §17.6.8: w:start is 0-based (0 displays as 1), with 31680 clamped to 31680.
        let start = if let Some(raw_s) = raw_ln_num.and_then(|el| el.attr("w:start")) {
            let parsed = raw_s.trim().parse::<u32>().ok()?;
            if parsed > crate::rich_word_features::MAX_LINE_NUMBER_VALUE {
                return None;
            }
            parsed
                .saturating_add(1)
                .min(crate::rich_word_features::MAX_LINE_NUMBER_VALUE)
        } else {
            u32::from(ln.start)
                .saturating_add(1)
                .min(crate::rich_word_features::MAX_LINE_NUMBER_VALUE)
        };
        let count_by = if let Some(raw_c) = raw_ln_num.and_then(|el| el.attr("w:countBy")) {
            raw_c.trim().parse::<u32>().ok()?
        } else {
            u32::from(ln.count_by)
        };
        let distance_twips = if let Some(raw_d) = raw_ln_num.and_then(|el| el.attr("w:distance")) {
            raw_d.trim().parse::<u32>().ok()?
        } else {
            ln.distance
                .map_or(0, |d| u32::try_from(d.0).unwrap_or(u32::MAX))
        };
        RichLineNumbers {
            start,
            count_by,
            distance_twips,
            restart,
        }
        .checked()
    });

    let (cols, col_look, col_specs) = map_columns(&sect.cols, &sect.raw);

    ParsedSection {
        break_kind,
        paper,
        margins,
        gutter,
        paper_source,
        direction,
        doc_grid,
        text_direction,
        page_border,
        line_numbers,
        page_start,
        cols,
        col_look,
        col_specs,
    }
}

fn map_columns(
    c: &ColumnLayoutSpec,
    sect_raw: &XmlElement,
) -> (
    Option<RichColumns>,
    Option<RichColumnLook>,
    Option<Box<[RichColumnSpec]>>,
) {
    let raw_cols_el = sect_raw
        .child_elements()
        .find(|el| el.local_name() == "cols");
    let raw_num = raw_cols_el
        .and_then(|el| el.attr("w:num"))
        .and_then(|s| s.trim().parse::<usize>().ok());
    let effective_num = raw_num.unwrap_or(c.num_cols);
    if effective_num <= 1 {
        return (None, None, None);
    }
    let count = effective_num.min(usize::from(MAX_COLUMNS)) as u8;
    let gap = u16::try_from(c.space.0.max(0)).unwrap_or(720);
    let cols = RichColumns {
        count,
        equal: c.equal_width,
        gap_twips: gap,
    };
    let widths: Vec<u32> = c
        .custom_cols
        .iter()
        .take(usize::from(MAX_COLUMNS))
        .map(|(w, _)| (w.0.max(0) as u32).min(MAX_COLUMN_TWIPS))
        .collect();
    let narrow = match widths[..] {
        [a, b] if a != b && u64::from(a) * 3 <= u64::from(b) * 2 => RichNarrowColumn::First,
        [a, b] if a != b && u64::from(b) * 3 <= u64::from(a) * 2 => RichNarrowColumn::Last,
        _ => RichNarrowColumn::None,
    };
    let look = RichColumnLook {
        separator: c.draw_separator,
        narrow,
    };
    let specs = if !c.equal_width && widths.len() == usize::from(count) && !widths.contains(&0) {
        let list: Vec<RichColumnSpec> = c
            .custom_cols
            .iter()
            .take(usize::from(count))
            .map(|(w, s)| RichColumnSpec {
                width_twips: (w.0.max(0) as u32).min(MAX_COLUMN_TWIPS),
                gap_twips: u16::try_from(s.0.max(0)).unwrap_or(0),
            })
            .collect();
        Some(list.into_boxed_slice())
    } else {
        None
    };
    (Some(cols), (!look.is_default()).then_some(look), specs)
}

pub(super) fn read_document_language(styles_xml: Option<&[u8]>) -> Option<RichDocumentLanguage> {
    let bytes = styles_xml?;
    let doc = docx4_xml::parse_xml_bytes(bytes, &consorsoffice_xml_limits()).ok()?;
    let defaults = doc
        .root
        .child_elements()
        .find(|c| c.local_name() == "docDefaults")?;
    let lang = find_descendant(defaults, "lang")?;
    let east_asia = lang
        .attr("w:eastAsia")
        .and_then(|v| RichDocumentLanguage::from_wire_name(v.trim()));
    let latin = lang
        .attr("w:val")
        .and_then(|v| RichDocumentLanguage::from_wire_name(v.trim()));
    east_asia
        .or(latin)
        .filter(|l| *l != RichDocumentLanguage::KoKr)
}

fn parse_w14_grad_fill(grad_el: &XmlElement) -> Option<TextGradient> {
    let mut grad = TextGradient {
        kind: TextGradientKind::Linear,
        direction: TextGradientDir::Center,
        angle_deg: 90,
        stop_count: 0,
        stops: [TextGradientStop::default(); MAX_TEXT_GRADIENT_STOPS],
    };
    if let Some(gs_lst) = grad_el.child_elements().find(|c| c.local_name() == "gsLst") {
        for gs in gs_lst.child_elements().filter(|c| c.local_name() == "gs") {
            let idx = usize::from(grad.stop_count);
            if idx >= MAX_TEXT_GRADIENT_STOPS {
                break;
            }
            let raw_pos = gs
                .attr("w14:pos")
                .or_else(|| gs.attr("pos"))
                .and_then(|v| v.trim().parse::<u32>().ok())
                .unwrap_or(if idx == 0 { 0 } else { 100_000 });
            let pos_pct = ((raw_pos.min(100_000) + 500) / 1_000).min(100) as u8;
            let color = find_w14_srgb(gs).unwrap_or(0);
            let alpha_pct = find_descendant(gs, "alpha")
                .and_then(|a| a.attr("w14:val").or_else(|| a.attr("val")))
                .and_then(|v| v.trim().parse::<u32>().ok())
                .map_or(100, |raw| ((raw.min(100_000) + 500) / 1_000).min(100) as u8);
            grad.stops[idx] = TextGradientStop {
                pos_pct,
                color,
                alpha_pct,
            };
            grad.stop_count += 1;
        }
    }
    if let Some(lin) = grad_el.child_elements().find(|c| c.local_name() == "lin") {
        grad.kind = TextGradientKind::Linear;
        if let Some(ang) = lin
            .attr("w14:ang")
            .or_else(|| lin.attr("ang"))
            .and_then(|v| v.trim().parse::<i64>().ok())
        {
            let deg = (ang.rem_euclid(21_600_000) + 30_000) / 60_000;
            grad.angle_deg = (deg % 360) as u16;
        }
    } else if let Some(path_el) = grad_el.child_elements().find(|c| c.local_name() == "path") {
        grad.kind = match path_el
            .attr("w14:path")
            .or_else(|| path_el.attr("path"))
            .map(str::trim)
        {
            Some("circle") => TextGradientKind::Radial,
            Some("rect") => TextGradientKind::Rectangular,
            Some("shape") => TextGradientKind::Path,
            _ => TextGradientKind::Radial,
        };
        grad.angle_deg = 0;
        grad.direction = TextGradientDir::Center;
        if let Some(rect) = path_el
            .child_elements()
            .find(|c| c.local_name() == "fillToRect")
        {
            let parse_side = |k1: &str, k2: &str| {
                rect.attr(k1)
                    .or_else(|| rect.attr(k2))
                    .and_then(|v| v.trim().parse::<u32>().ok())
                    .unwrap_or(50_000)
            };
            if grad.kind != TextGradientKind::Path {
                grad.direction = TextGradientDir::from_fill_to_rect(
                    parse_side("w14:l", "l"),
                    parse_side("w14:t", "t"),
                    parse_side("w14:r", "r"),
                    parse_side("w14:b", "b"),
                );
            }
        }
    }
    (grad.stop_count >= 2).then_some(grad)
}

fn parse_style_frame_el(el: &XmlElement) -> Option<RichStyleFrame> {
    let num = |k: &str| el.attr(k).and_then(|v| v.trim().parse::<u32>().ok());
    let wrap = match el.attr("w:wrap") {
        Some("none") => "none",
        Some("topAndBottom" | "topBottom") => "topBottom",
        Some("through") => "through",
        Some("behind") => "behind",
        Some("inFront") => "inFront",
        _ => "around",
    };
    let left = num("w:hSpace").unwrap_or(0);
    let top = num("w:vSpace").unwrap_or(0);
    Some(RichStyleFrame {
        wrap: wrap.to_string(),
        top,
        bottom: num("eo:bottom").unwrap_or(top),
        left,
        right: num("eo:right").unwrap_or(left),
        width: num("w:w"),
        height: num("w:h"),
        h_anchor: el.attr("w:hAnchor").unwrap_or("text").to_string(),
        v_anchor: el.attr("w:vAnchor").unwrap_or("text").to_string(),
        h_align: el.attr("w:xAlign").unwrap_or("left").to_string(),
        v_align: el.attr("w:yAlign").unwrap_or("top").to_string(),
    })
}

pub(super) fn read_document_background(
    pre_body: &[XmlElement],
    display_background: bool,
    media: &mut DocxMediaResolver<'_>,
) -> (
    Option<u32>,
    Option<RichImage>,
    bool,
    Option<RichPageFill>,
    Vec<String>,
) {
    let mut color = None;
    let mut image = None;
    let mut image_tile = false;
    let mut page_fill = None;
    let mut notes = Vec::new();
    for el in pre_body {
        if el.local_name() != "background" {
            continue;
        }
        if let Some(raw_color) = el.attr("w:color") {
            if let Some(rgb) = parse_rgb(raw_color) {
                if display_background {
                    color = Some(rgb);
                }
            } else {
                notes.push(
                    "페이지 배경의 테마 색·그림 채우기 중 테마 색은 가져오지 않았습니다."
                        .to_string(),
                );
            }
        }
        if display_background {
            if let Some(fill_el) = find_descendant(el, "fill") {
                let fill_type = fill_el.attr("type");
                if let Some(rid) = fill_el.attr("r:id").or_else(|| fill_el.attr("o:relid")) {
                    match media.load_page_image(rid) {
                        Some(img) => {
                            image = Some(img);
                            image_tile = fill_type == Some("tile");
                        }
                        None => {
                            notes.push("페이지 배경 그림을 가져오지 않았습니다.".to_string());
                        }
                    }
                } else if matches!(fill_type, Some("gradient" | "gradientRadial")) {
                    let style = if fill_type == Some("gradientRadial") {
                        RichPageGradientStyle::FromCenter
                    } else {
                        match fill_el
                            .attr("angle")
                            .and_then(|v| v.trim().parse::<i32>().ok())
                            .unwrap_or(90)
                        {
                            0 => RichPageGradientStyle::Horizontal,
                            45 => RichPageGradientStyle::DiagonalDown,
                            90 => RichPageGradientStyle::Vertical,
                            135 => RichPageGradientStyle::DiagonalUp,
                            _ => RichPageGradientStyle::Vertical,
                        }
                    };
                    let c1 = fill_el
                        .attr("color")
                        .and_then(|v| parse_rgb(v.trim_start_matches('#')));
                    let c2 = fill_el
                        .attr("color2")
                        .and_then(|v| parse_rgb(v.trim_start_matches('#')));
                    match (c1, c2) {
                        (Some(color1), Some(color2)) => {
                            page_fill = RichPageFill::Gradient(RichPageGradient {
                                color1,
                                color2,
                                style,
                            })
                            .checked();
                        }
                        _ => {
                            notes.push("페이지 배경 그라데이션을 가져오지 않았습니다.".to_string())
                        }
                    }
                } else if fill_type == Some("pattern") {
                    let pattern = fill_el
                        .attr("eo:pattern")
                        .and_then(|v| v.trim().parse::<u8>().ok())
                        .filter(|n| (1..=MAX_PAGE_PATTERN).contains(n));
                    let c1 = fill_el
                        .attr("color")
                        .and_then(|v| parse_rgb(v.trim_start_matches('#')));
                    let c2 = fill_el
                        .attr("color2")
                        .and_then(|v| parse_rgb(v.trim_start_matches('#')));
                    match (pattern, c1, c2) {
                        (Some(pattern), Some(foreground), Some(background)) => {
                            page_fill = RichPageFill::Pattern(RichPagePattern {
                                pattern,
                                foreground,
                                background,
                            })
                            .checked();
                        }
                        _ => notes.push("페이지 배경 무늬를 가져오지 않았습니다.".to_string()),
                    }
                } else {
                    notes.push(
                        "페이지 배경의 테마 색·그림 채우기 중 그림이 아닌 채우기는 가져오지 않았습니다."
                            .to_string(),
                    );
                }
            }
        }
    }
    (color, image, image_tile, page_fill, notes)
}

fn find_textpath_string(el: &XmlElement) -> Option<&str> {
    if el.local_name() == "textpath" {
        if let Some(s) = el.attr("string") {
            return Some(s);
        }
    }
    for ch in el.child_elements() {
        if let Some(found) = find_textpath_string(ch) {
            return Some(found);
        }
    }
    None
}

pub(super) fn extract_watermark_from_xml(xml: &str) -> Option<String> {
    let doc = docx4_xml::parse_xml_bytes(xml.as_bytes(), &consorsoffice_xml_limits()).ok()?;
    let s = find_textpath_string(&doc.root)?;
    crate::rich_word_features::safe_watermark_text(s)
}

pub(super) fn extract_header_watermark(
    story: &HeaderFooterStory,
    raw_part_xml: Option<&str>,
) -> Option<String> {
    for blk in &story.blocks {
        if let docx4::Block::Paragraph(p) = blk {
            for inl in &p.inlines {
                if let docx4::InlineNode::Run(r) = inl {
                    for item in &r.items {
                        if let docx4::RunItem::Opaque(el) = item {
                            if let Some(s) = find_textpath_string(el) {
                                if let Some(clean) =
                                    crate::rich_word_features::safe_watermark_text(s)
                                {
                                    return Some(clean);
                                }
                            }
                        }
                    }
                }
            }
        }
    }
    raw_part_xml.and_then(extract_watermark_from_xml)
}

pub(super) fn find_descendant<'a>(el: &'a XmlElement, local: &str) -> Option<&'a XmlElement> {
    if el.local_name() == local {
        return Some(el);
    }
    for ch in el.child_elements() {
        if let Some(found) = find_descendant(ch, local) {
            return Some(found);
        }
    }
    None
}

// ---------------------------------------------------------------- Media, Drawings, Charts, TextBoxes

pub(super) struct DocxMediaResolver<'a> {
    pkg: &'a OpcPackage,
    main_part: String,
    main_rels_key: String,
    image_count: usize,
    image_bytes: usize,
    external_image_count: usize,
    chart_count: usize,
    image_cache: HashMap<String, RichImage>,
    pub(super) links: HashMap<String, String>,
    pub(super) external_images: HashMap<String, String>,
    blocked_rels: BTreeSet<String>,
    blocked_media: BTreeSet<String>,
    kept_embed_rels: HashSet<String>,
    kept_media: HashSet<String>,
    pub(super) warnings: Vec<String>,
}

impl<'a> DocxMediaResolver<'a> {
    pub(super) fn new(pkg: &'a OpcPackage) -> Self {
        let main_part = pkg.main_document_part_name();
        let main_rels_key = docx4_opc::rels_path_for_part(&main_part);
        let mut links = HashMap::new();
        let mut external_images = HashMap::new();
        let mut warnings = Vec::new();
        if let Some(store) = pkg.rels.get(&main_rels_key) {
            for (rid, rel) in &store.by_id {
                if rel.is_external {
                    if rel.rel_type.ends_with("/hyperlink") {
                        if let Some(safe) = safe_link_target(&rel.target) {
                            links.insert(rid.0.clone(), safe.to_string());
                        }
                    } else if rel.rel_type.ends_with("/image") {
                        external_images.insert(rid.0.clone(), rel.target.clone());
                    }
                }
            }
            if !store.quarantined_external.is_empty() {
                warnings
                    .push("보안 정책에 따라 안전하지 않은 외부 참조를 차단했습니다.".to_string());
            }
        }
        // Also scan raw document.xml.rels for lowercase TargetMode="external" image relationships.
        if let Some(rels_bytes) = pkg.part_bytes(&main_rels_key) {
            if let Ok(doc) = docx4_xml::parse_xml_bytes(rels_bytes, &consorsoffice_xml_limits()) {
                for ch in doc.root.child_elements() {
                    if ch.local_name() == "Relationship" {
                        let is_ext = ch
                            .attr("TargetMode")
                            .is_some_and(|m| m.eq_ignore_ascii_case("external"));
                        let is_img = ch.attr("Type").is_some_and(|t| t.ends_with("/image"));
                        if is_ext && is_img {
                            if let (Some(id), Some(target)) = (ch.attr("Id"), ch.attr("Target")) {
                                external_images
                                    .entry(id.to_string())
                                    .or_insert_with(|| target.to_string());
                            }
                        }
                    }
                }
            }
        }
        Self {
            pkg,
            main_part,
            main_rels_key,
            image_count: 0,
            image_bytes: 0,
            external_image_count: 0,
            chart_count: 0,
            image_cache: HashMap::new(),
            links,
            external_images,
            blocked_rels: BTreeSet::new(),
            blocked_media: BTreeSet::new(),
            kept_embed_rels: HashSet::new(),
            kept_media: HashSet::new(),
            warnings,
        }
    }

    /// Relationship IDs that point to external images (and must never be preserved verbatim).
    pub(super) fn initial_external_rel_ids(&self) -> BTreeSet<String> {
        let mut out: BTreeSet<String> = self.external_images.keys().cloned().collect();
        if let Some(store) = self.pkg.rels.get(&self.main_rels_key) {
            for (rid, _) in &store.quarantined_external {
                out.insert(rid.clone());
            }
        }
        out
    }

    /// Returns `(excluded_rel_ids, excluded_media_paths)` for blocked external drawings and their
    /// unreferenced embedded fallback media after body decoding completes.
    pub(super) fn blocked_exclusions(&self) -> (BTreeSet<String>, BTreeSet<String>) {
        let mut rels = self.initial_external_rel_ids();
        for rid in &self.blocked_rels {
            if !self.kept_embed_rels.contains(rid) {
                rels.insert(rid.clone());
            }
        }
        let media = self
            .blocked_media
            .iter()
            .filter(|p| !self.kept_media.contains(*p))
            .cloned()
            .collect();
        (rels, media)
    }

    pub(super) fn load_page_image(&mut self, rel_id: &str) -> Option<RichImage> {
        let raw = self
            .pkg
            .resolve_media_bytes_for_part(&self.main_part, rel_id)?;
        let img = RichImage::new(raw.to_vec(), String::new()).ok()?;
        self.kept_embed_rels.insert(rel_id.to_string());
        if let Some(path) = self.resolve_hf_rel(rel_id) {
            self.kept_media.insert(path);
        }
        Some(img)
    }

    pub(super) fn try_parse_chart(
        &mut self,
        drawing_el: &XmlElement,
    ) -> Result<Option<RichDocChart>, ConsorsOfficeError> {
        let Some(chart_el) = find_descendant(drawing_el, "chart") else {
            return Ok(None);
        };
        let Some(rid) = chart_el.attr("r:id").or_else(|| chart_el.attr("id")) else {
            return Ok(None);
        };
        if self.chart_count >= MAX_DOC_CHARTS {
            return Ok(None);
        }
        let Some(chart_bytes) = self.pkg.resolve_media_bytes_for_part(&self.main_part, rid) else {
            return Ok(None);
        };
        let Ok(chart_xml) = std::str::from_utf8(chart_bytes) else {
            return Ok(None);
        };
        let (w_emu, h_emu) = parse_extent_emu(drawing_el);
        let alt = find_descendant(drawing_el, "docPr")
            .and_then(|d| d.attr("descr").or_else(|| d.attr("title")))
            .unwrap_or("")
            .to_string();
        let width_u32 = w_emu
            .and_then(|v| u32::try_from(v).ok())
            .unwrap_or(5_486_400);
        let height_u32 = h_emu
            .and_then(|v| u32::try_from(v).ok())
            .unwrap_or(3_200_400);
        let alt_opt = (!alt.is_empty()).then_some(alt);
        if let Some(chart) = parse_docx_chart_xml(chart_xml, width_u32, height_u32, alt_opt)? {
            self.chart_count += 1;
            return Ok(Some(chart));
        }
        Ok(None)
    }

    pub(super) fn parse_drawing_image(
        &mut self,
        drawing_el: &XmlElement,
        in_table_cell: bool,
    ) -> Result<Option<DrawingImageResult>, ConsorsOfficeError> {
        let Some(blip) = find_descendant(drawing_el, "blip") else {
            return Ok(None);
        };
        let alt = find_descendant(drawing_el, "docPr")
            .and_then(|d| d.attr("descr").or_else(|| d.attr("title")))
            .unwrap_or("")
            .to_string();
        let (w_emu, h_emu) = parse_extent_emu(drawing_el);

        let ext_rid = blip
            .attr("r:link")
            .filter(|rid| self.external_images.contains_key(*rid))
            .or_else(|| {
                blip.attr("r:embed")
                    .filter(|rid| self.external_images.contains_key(*rid))
            });
        if let Some(link_rid) = ext_rid {
            self.blocked_rels.insert(link_rid.to_string());
            if let Some(embed_rid) = blip.attr("r:embed") {
                self.blocked_rels.insert(embed_rid.to_string());
                if let Some(media_path) = self.resolve_hf_rel(embed_rid) {
                    self.blocked_media.insert(media_path);
                }
            }
            if let Some(target) = self.external_images.get(link_rid).cloned() {
                if self.external_image_count >= MAX_EXTERNAL_IMAGES_PER_DOCUMENT {
                    return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                        "외부 링크 그림 개수가 보안 상한을 초과했습니다.".to_string(),
                    ));
                }
                self.external_image_count += 1;
                if !in_table_cell {
                    let note =
                        "외부 연결 그림의 자동 다운로드를 차단했습니다. 문서에는 원본 참조만 안전하게 보존됩니다."
                            .to_string();
                    if !self.warnings.contains(&note) {
                        self.warnings.push(note);
                    }
                }
                if let Ok(mut ext) = RichExternalImage::new(target, alt) {
                    if let (Some(w), Some(h)) = (w_emu, h_emu) {
                        let _ = ext.set_display_emu(w, h);
                    }
                    return Ok(Some(DrawingImageResult::External(ext)));
                }
            }
            return Ok(None);
        }
        if let Some(dangling_link_rid) = blip.attr("r:link") {
            self.blocked_rels.insert(dangling_link_rid.to_string());
            if let Some(embed_rid) = blip.attr("r:embed") {
                self.blocked_rels.insert(embed_rid.to_string());
                if let Some(media_path) = self.resolve_hf_rel(embed_rid) {
                    self.blocked_media.insert(media_path);
                }
            }
            return Ok(None);
        }

        let Some(embed_rid) = blip.attr("r:embed") else {
            return Ok(None);
        };
        if self.image_count >= MAX_IMAGES_PER_DOCUMENT {
            return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                "문서 그림 개수가 보안 상한을 초과했습니다.".to_string(),
            ));
        }
        let cache_key = self
            .resolve_hf_rel(embed_rid)
            .unwrap_or_else(|| embed_rid.to_string());
        let mut img = if let Some(cached) = self.image_cache.get(&cache_key) {
            self.image_count += 1;
            cached.clone().with_alt(&alt)
        } else {
            let Some(raw) = self
                .pkg
                .resolve_media_bytes_for_part(&self.main_part, embed_rid)
            else {
                return Ok(None);
            };
            if self.image_bytes.saturating_add(raw.len()) > MAX_TOTAL_IMAGE_BYTES {
                return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                    "문서 그림 전체 크기가 보안 상한을 초과했습니다.".to_string(),
                ));
            }
            let Ok(parsed) = RichImage::new(raw.to_vec(), alt) else {
                self.warnings.push(format!(
                    "손상되거나 지원하지 않는 그림({cache_key})은 건너뛰었습니다."
                ));
                return Ok(None);
            };
            self.image_count += 1;
            self.image_bytes += raw.len();
            self.image_cache.insert(cache_key, parsed.clone());
            parsed
        };
        if let (Some(w), Some(h)) = (w_emu, h_emu) {
            let _ = img.set_display_emu(w, h);
        }
        self.kept_embed_rels.insert(embed_rid.to_string());
        if let Some(path) = self.resolve_hf_rel(embed_rid) {
            self.kept_media.insert(path);
        }
        apply_drawing_layout_and_arrange(drawing_el, &mut img);
        Ok(Some(DrawingImageResult::Embedded(img)))
    }

    pub(super) fn resolve_hf_rel(&self, rel_id: &str) -> Option<String> {
        let store = self.pkg.rels.get(&self.main_rels_key)?;
        let base_dir = docx4_opc::source_dir_for_rels(&self.main_rels_key);
        store.resolve_target_for_id(&base_dir, rel_id)
    }
}

pub(super) enum DrawingImageResult {
    Embedded(RichImage),
    External(RichExternalImage),
}

fn parse_extent_emu(drawing_el: &XmlElement) -> (Option<u64>, Option<u64>) {
    let Some(ext) = find_descendant(drawing_el, "extent") else {
        return (None, None);
    };
    let cx = ext
        .attr("cx")
        .and_then(|s| s.parse::<u64>().ok())
        .filter(|&v| v > 0);
    let cy = ext
        .attr("cy")
        .and_then(|s| s.parse::<u64>().ok())
        .filter(|&v| v > 0);
    (cx, cy)
}

fn apply_drawing_layout_and_arrange(drawing_el: &XmlElement, img: &mut RichImage) {
    let mut layout = RichImageLayout::default();
    if let Some(anchor) = find_descendant(drawing_el, "anchor") {
        let behind = anchor.attr("behindDoc") == Some("1");
        layout.wrap = if find_descendant(anchor, "wrapSquare").is_some()
            || find_descendant(anchor, "wrapTight").is_some()
        {
            RichImageWrap::Square
        } else if find_descendant(anchor, "wrapTopAndBottom").is_some() {
            RichImageWrap::TopBottom
        } else if find_descendant(anchor, "wrapNone").is_some() {
            if behind {
                RichImageWrap::Behind
            } else {
                RichImageWrap::InFront
            }
        } else {
            RichImageWrap::Square
        };
        if let Some(pos_h) = find_descendant(anchor, "positionH") {
            if let Some(off) = find_descendant(pos_h, "posOffset") {
                if let Ok(v) = off.text_concat().trim().parse::<i64>() {
                    if v != 0 {
                        layout.pos_x_emu = Some(v.clamp(-MAX_IMAGE_POS_EMU, MAX_IMAGE_POS_EMU));
                    }
                }
            }
        }
        if let Some(pos_v) = find_descendant(anchor, "positionV") {
            if let Some(off) = find_descendant(pos_v, "posOffset") {
                if let Ok(v) = off.text_concat().trim().parse::<i64>() {
                    if v != 0 {
                        layout.pos_y_emu = Some(v.clamp(-MAX_IMAGE_POS_EMU, MAX_IMAGE_POS_EMU));
                    }
                }
            }
        }
    }
    if let Some(src_rect) = find_descendant(drawing_el, "srcRect") {
        let side = |k: &str| {
            src_rect
                .attr(k)
                .and_then(|s| s.parse::<i32>().ok())
                .map(|v| v.clamp(0, MAX_CROP_SIDE as i32) as u32)
                .unwrap_or(0)
        };
        let crop = RichImageCrop {
            left: side("l"),
            top: side("t"),
            right: side("r"),
            bottom: side("b"),
        };
        if crop != RichImageCrop::default() && crop.is_valid() {
            layout.crop = crop;
        }
    }
    if let Some(xfrm) = find_descendant(drawing_el, "xfrm") {
        if let Some(rot) = xfrm.attr("rot").and_then(|s| s.parse::<i64>().ok()) {
            let deg = ((rot.rem_euclid(21_600_000) + 30_000) / 60_000) as u16 % 360;
            layout.rotation_degrees = deg;
        }
        let fh = xfrm
            .attr("flipH")
            .is_some_and(|v| matches!(v.trim(), "1" | "true"));
        let fv = xfrm
            .attr("flipV")
            .is_some_and(|v| matches!(v.trim(), "1" | "true"));
        if fh || fv {
            img.set_flip(fh, fv);
        }
    }
    if layout != RichImageLayout::default() {
        let _ = img.set_layout(layout);
    }

    // Arrange metadata (PD-471)
    let mut arrange = RichImageArrange::default();
    if let Some(prst) = find_descendant(drawing_el, "prstGeom").and_then(|e| e.attr("prst")) {
        arrange.mask_shape = RichImageMask::from_ooxml_prst(prst);
    }
    if let Some(anchor) = find_descendant(drawing_el, "anchor") {
        if let Some(rh) = anchor
            .attr("relativeHeight")
            .and_then(|s| s.parse::<u32>().ok())
        {
            if let Some(z) = rh.checked_sub(251_658_240) {
                if z > 0 && i32::try_from(z).is_ok_and(|zi| zi <= crate::MAX_DOC_IMAGE_Z_INDEX) {
                    arrange.z_index = Some(z as i32);
                }
            }
        }
        if anchor
            .attr("locked")
            .is_some_and(|v| v == "1" || v == "true")
        {
            arrange.locked = true;
        }
    }
    if let Some(doc_pr) = find_descendant(drawing_el, "docPr") {
        if doc_pr
            .attr("hidden")
            .is_some_and(|v| v == "1" || v == "true")
        {
            arrange.hidden = true;
        }
        let raw_gid = doc_pr
            .attr("title")
            .and_then(|t| t.strip_prefix("eo-grp:"))
            .or_else(|| {
                doc_pr
                    .attr("name")
                    .and_then(|n| n.strip_prefix("eo-group-"))
            });
        if let Some(gid_str) = raw_gid {
            if let Ok(gid) = gid_str.parse::<u16>() {
                if (1..=crate::MAX_DOC_OBJECT_GROUP_ID).contains(&gid) {
                    arrange.group_id = Some(gid);
                }
            }
        }
    }
    if let Some(locks) = find_descendant(drawing_el, "picLocks") {
        if locks
            .attr("noMove")
            .is_some_and(|v| v == "1" || v == "true")
            || locks
                .attr("noResize")
                .is_some_and(|v| v == "1" || v == "true")
        {
            arrange.locked = true;
        }
    }
    if arrange != RichImageArrange::default() {
        let _ = img.set_arrange(arrange);
    }
}

pub(super) fn parse_textbox_props(
    drawing_el: &XmlElement,
) -> (u32, u32, RichImageWrap, Option<String>, bool, RichBoxFormat) {
    let mut fmt = RichBoxFormat::default();
    let (w, h) = parse_extent_emu(drawing_el);
    let mut width_emu = w
        .map(|v| u32::try_from(v).unwrap_or(u32::MAX))
        .unwrap_or(2_743_200);
    let mut height_emu = h
        .map(|v| u32::try_from(v).unwrap_or(u32::MAX))
        .unwrap_or(1_371_600);
    let wrap = if let Some(anchor) = find_descendant(drawing_el, "anchor") {
        let behind = anchor.attr("behindDoc") == Some("1");
        if find_descendant(anchor, "wrapTopAndBottom").is_some() {
            RichImageWrap::TopBottom
        } else if find_descendant(anchor, "wrapNone").is_some() {
            if behind {
                RichImageWrap::Behind
            } else {
                RichImageWrap::InFront
            }
        } else {
            RichImageWrap::Square
        }
    } else {
        RichImageWrap::Square
    };
    let mut fill_hex: Option<String> = None;
    let mut border = true;
    // VML <v:shape> attributes (fallback branch of mc:AlternateContent)
    if let Some(shape) = find_descendant(drawing_el, "shape") {
        if let Some(fc) = shape.attr("fillcolor").and_then(normalize_hex_color) {
            fill_hex = Some(fc);
        }
        if shape.attr("filled") == Some("f") || shape.attr("filled") == Some("false") {
            fill_hex = None;
        }
        if shape.attr("stroked") == Some("f") || shape.attr("stroked") == Some("false") {
            border = false;
        }
        if let Some(sc) = shape.attr("strokecolor").and_then(normalize_hex_color) {
            fmt.outline_color = Some(sc);
        }
        if let Some(sw) = shape.attr("strokeweight") {
            let trimmed = sw.trim().to_ascii_lowercase();
            if let Some(pt_str) = trimmed.strip_suffix("pt") {
                if let Ok(pt) = pt_str.trim().parse::<f64>() {
                    if pt.is_finite() && (0.0..=1_000_000.0).contains(&pt) {
                        let eighths = (pt * 8.0).round() as u64;
                        fmt.outline_eighths =
                            Some(eighths.clamp(2, u64::from(MAX_BORDER_EIGHTHS)) as u8);
                    }
                }
            }
        }
        if let Some(stroke) = find_descendant(shape, "stroke") {
            if let Some(dash) = stroke.attr("dashstyle") {
                fmt.outline_dash = match dash.trim().to_ascii_lowercase().as_str() {
                    "dot" | "shortdot" => RichBorderStyle::Dotted,
                    "dash" | "shortdash" | "longdash" | "dashdot" => RichBorderStyle::Dashed,
                    _ => RichBorderStyle::Single,
                };
            }
        }
        if let Some(tb_el) = find_descendant(shape, "textbox") {
            if let Some(st) = tb_el.attr("style") {
                for decl in st.split(';') {
                    if let Some((k, v)) = decl.split_once(':') {
                        if k.trim().eq_ignore_ascii_case("layout-flow")
                            && v.trim().eq_ignore_ascii_case("vertical")
                        {
                            fmt.direction = RichTextDirection::Rotate90;
                        }
                    }
                }
            }
        }
        if let Some(alt) = shape.attr("alt").map(str::trim).filter(|s| !s.is_empty()) {
            fmt.alt = Some(alt.to_string());
        }
        if let Some(style) = shape.attr("style") {
            for decl in style.split(';') {
                if let Some((k, v)) = decl.split_once(':') {
                    let key = k.trim().to_ascii_lowercase();
                    let val = v.trim().to_ascii_lowercase();
                    if key == "width" || key == "height" {
                        let emu_opt = if let Some(pt) = val.strip_suffix("pt") {
                            pt.trim()
                                .parse::<f64>()
                                .ok()
                                .map(|x| (x * 12_700.0).round())
                        } else if let Some(in_v) = val.strip_suffix("in") {
                            in_v.trim()
                                .parse::<f64>()
                                .ok()
                                .map(|x| (x * 914_400.0).round())
                        } else {
                            None
                        };
                        if let Some(emu) = emu_opt.filter(|x| x.is_finite() && *x >= 0.0) {
                            let u = if emu > f64::from(u32::MAX) {
                                u32::MAX
                            } else {
                                emu as u32
                            };
                            if key == "width" {
                                width_emu = u;
                            } else {
                                height_emu = u;
                            }
                        }
                    }
                }
            }
        }
    }
    if let Some(sp_pr) = find_descendant(drawing_el, "spPr") {
        if let Some(fill) = find_descendant(sp_pr, "solidFill") {
            if let Some(srgb) = find_descendant(fill, "srgbClr") {
                if let Some(hex) = srgb.attr("val").and_then(normalize_hex_color) {
                    fill_hex = Some(hex);
                }
            }
        }
        if let Some(ln) = find_descendant(sp_pr, "ln") {
            if find_descendant(ln, "noFill").is_some() {
                border = false;
            } else {
                if let Some(w_emu) = ln.attr("w").and_then(|s| s.parse::<u64>().ok()) {
                    let eighths = (w_emu.saturating_add(793) / 1_588)
                        .clamp(2, u64::from(MAX_BORDER_EIGHTHS))
                        as u8;
                    fmt.outline_eighths = Some(eighths);
                }
                if let Some(srgb) = find_descendant(ln, "srgbClr") {
                    if let Some(hex) = srgb.attr("val").and_then(normalize_hex_color) {
                        fmt.outline_color = Some(hex);
                    }
                }
                if let Some(dash) = find_descendant(ln, "prstDash").and_then(|e| e.attr("val")) {
                    fmt.outline_dash = match dash {
                        "sysDot" | "dot" => RichBorderStyle::Dotted,
                        "dash" | "sysDash" | "lgDash" | "dashDot" => RichBorderStyle::Dashed,
                        _ => RichBorderStyle::Single,
                    };
                }
            }
        }
    }
    if let Some(bp) = find_descendant(drawing_el, "bodyPr") {
        fmt.direction = match bp.attr("vert") {
            Some("eaVert" | "vert") => RichTextDirection::Rotate90,
            Some("vert270") => RichTextDirection::Rotate270,
            _ => RichTextDirection::Horizontal,
        };
        if let Some(warp_el) = find_descendant(bp, "prstTxWarp") {
            if let Some(preset) = warp_el.attr("prst") {
                let adj: Vec<(String, i32)> = warp_el
                    .child_elements()
                    .flat_map(|c| {
                        if c.local_name() == "avLst" {
                            c.child_elements().collect::<Vec<_>>()
                        } else {
                            vec![c]
                        }
                    })
                    .filter(|c| c.local_name() == "gd")
                    .filter_map(|gd| {
                        let name = gd.attr("name")?;
                        let val = gd
                            .attr("fmla")?
                            .strip_prefix("val ")?
                            .trim()
                            .parse::<i32>()
                            .ok()?;
                        Some((name.to_string(), val))
                    })
                    .collect();
                fmt.warp = crate::rich_slide_ext::TextWarp::checked(preset, &adj);
            }
        }
    }
    if fmt.alt.is_none() {
        if let Some(alt) = find_descendant(drawing_el, "docPr")
            .and_then(|d| d.attr("descr").or_else(|| d.attr("title")))
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            fmt.alt = Some(alt.to_string());
        }
    }
    let _ = (MIN_TEXT_BOX_EMU, MAX_TEXT_BOX_EMU);
    (width_emu, height_emu, wrap, fill_hex, border, fmt)
}

// ---------------------------------------------------------------- Top-level verbatim <w:p> scanner (PD-541 / PD-710)

/// Extracts exact UTF-8 `<w:p ...>...</w:p>` and `<w:tbl ...>...</w:tbl>` slices for every
/// direct child `<w:p>` and `<w:tbl>` of `<w:body>`, aligned 1-to-1 with top-level
/// `Block::Paragraph` and `Block::Table` elements in `WordDocument::body.blocks`.
///
/// Uses a zero-allocation byte scanner (skipping XML comments, CDATA, PIs, and quoted attribute
/// values) so large single-paragraph documents with hundreds of thousands of runs finish in
/// milliseconds even in debug builds.
pub(super) fn extract_top_level_body_slices(doc_xml: &str) -> (Vec<&str>, Vec<&str>) {
    let Some(body_open) = doc_xml.find("<w:body") else {
        return (Vec::new(), Vec::new());
    };
    let Some(gt_rel) = doc_xml[body_open..].find('>') else {
        return (Vec::new(), Vec::new());
    };
    let body_start = body_open + gt_rel + 1;
    let body_end = doc_xml[body_start..]
        .rfind("</w:body>")
        .map_or(doc_xml.len(), |r| body_start + r);
    let body = &doc_xml[body_start..body_end];
    let bytes = body.as_bytes();

    let mut out_p = Vec::new();
    let mut out_tbl = Vec::new();
    let mut depth = 0usize;
    let mut active_p_start: Option<usize> = None;
    let mut active_tbl_start: Option<usize> = None;
    let mut pos = 0usize;

    while let Some(rel_lt) = body[pos..].find('<') {
        let lt = pos + rel_lt;
        let rest = &bytes[lt..];
        if rest.starts_with(b"<!--") {
            let Some(end_rel) = body[lt + 4..].find("-->") else {
                break;
            };
            pos = lt + 4 + end_rel + 3;
            continue;
        }
        if rest.starts_with(b"<![CDATA[") {
            let Some(end_rel) = body[lt + 9..].find("]]>") else {
                break;
            };
            pos = lt + 9 + end_rel + 3;
            continue;
        }
        if rest.starts_with(b"<?") {
            let Some(end_rel) = body[lt + 2..].find("?>") else {
                break;
            };
            pos = lt + 2 + end_rel + 2;
            continue;
        }
        if rest.starts_with(b"<!") {
            let Some(gt) = find_tag_end(bytes, lt + 2) else {
                break;
            };
            pos = gt + 1;
            continue;
        }
        let Some(gt) = find_tag_end(bytes, lt + 1) else {
            break;
        };
        if lt + 1 < gt && bytes[lt + 1] == b'/' {
            let name = body[lt + 2..gt].trim();
            depth = depth.saturating_sub(1);
            if depth == 0 && name == "w:p" {
                if let Some(start) = active_p_start.take() {
                    out_p.push(&body[start..=gt]);
                }
            } else if depth == 0 && name == "w:tbl" {
                if let Some(start) = active_tbl_start.take() {
                    out_tbl.push(&body[start..=gt]);
                }
            }
        } else {
            let mut name_end = lt + 1;
            while name_end < gt && !bytes[name_end].is_ascii_whitespace() && bytes[name_end] != b'/'
            {
                name_end += 1;
            }
            let name = &body[lt + 1..name_end];
            let self_closing = gt > lt + 1 && bytes[gt - 1] == b'/';
            if self_closing {
                if depth == 0 && name == "w:p" {
                    out_p.push(&body[lt..=gt]);
                } else if depth == 0 && name == "w:tbl" {
                    out_tbl.push(&body[lt..=gt]);
                }
            } else {
                if depth == 0 && name == "w:p" {
                    active_p_start = Some(lt);
                } else if depth == 0 && name == "w:tbl" {
                    active_tbl_start = Some(lt);
                }
                depth += 1;
            }
        }
        pos = gt + 1;
    }
    (out_p, out_tbl)
}

fn find_tag_end(bytes: &[u8], start: usize) -> Option<usize> {
    let mut i = start;
    let mut quote: u8 = 0;
    while i < bytes.len() {
        let b = bytes[i];
        if quote != 0 {
            if b == quote {
                quote = 0;
            }
        } else if b == b'"' || b == b'\'' {
            quote = b;
        } else if b == b'>' {
            return Some(i);
        }
        i += 1;
    }
    None
}

/// Checks if an `<w:sdt>` element contains a `<w14:checkbox>` and returns its checked state.
pub(super) fn sdt_checkbox_state(sdt_pr: Option<&XmlElement>) -> Option<bool> {
    let pr = sdt_pr?;
    let cb = find_descendant(pr, "checkbox")?;
    let checked = find_descendant(cb, "checked")
        .and_then(|c| c.attr("w14:val").or_else(|| c.attr("w:val")))
        .is_some_and(|v| matches!(v, "1" | "true"));
    Some(checked)
}

pub(super) fn xml_element_text(el: &XmlElement) -> String {
    let mut s = String::new();
    for node in &el.children {
        match node {
            XmlNode::Text(t) => s.push_str(t),
            XmlNode::Element(ch) => s.push_str(&xml_element_text(ch)),
        }
    }
    s
}
