//! WordprocessingML font and style cascade resolver (zero `docx4` usage).
//!
//! Resolves `docDefaults` (`w:rPrDefault` / `w:pPrDefault`) → default paragraph style →
//! `styles.xml` (`w:basedOn` chain with strict cycle & depth guards) → paragraph `w:pPr` →
//! character `w:rStyle` → run `w:rPr`, and maps `w:rFonts` (`ascii` / `hAnsi` / `eastAsia` /
//! `cs`) through [`crate::font_layer::FontResolver`] while recording every
//! [`FontSubstitutionBadge`].

use std::collections::{BTreeMap, HashSet};

use crate::font_layer::{FontResolver, FontSubstitutionBadge, InstalledFontProvider};
use crate::paint_ir::ColorRgba;
use crate::xml_stream::{attr, local_name, XmlEvent, XmlReader};
use crate::ConsorsOfficeError;

/// Default maximum `w:basedOn` inheritance depth before failing closed.
pub const DEFAULT_MAX_STYLE_CHAIN_DEPTH: usize = 32;

/// Default Latin font family when a DOCX omits `w:rFonts`.
pub const DEFAULT_LATIN_FONT: &str = "Calibri";

/// Default East Asian font family when a DOCX omits `w:rFonts[@w:eastAsia]`.
pub const DEFAULT_EAST_ASIA_FONT: &str = "Malgun Gothic";

/// Horizontal paragraph alignment from `<w:jc w:val="..."/>`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum ParaAlign {
    #[default]
    Left,
    Center,
    Right,
    Justify,
}

/// Line spacing mode parsed from `<w:spacing w:line="..." w:lineRule="..."/>`.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum LineSpacingMode {
    /// Proportional multiplier (OOXML `auto`: `w:line / 240.0`).
    Multiple(f64),
    /// Exact line height in points (`w:line / 20.0`).
    ExactPt(f64),
    /// Minimum line height in points (`w:line / 20.0`).
    AtLeastPt(f64),
}

/// Raw font family slots from `<w:rFonts>`.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct FontSlots {
    pub ascii: Option<String>,
    pub h_ansi: Option<String>,
    pub east_asia: Option<String>,
    pub cs: Option<String>,
}

impl FontSlots {
    /// Overlays non-`None` slots from `child` onto `self`.
    pub fn apply_override(&mut self, child: &Self) {
        if child.ascii.is_some() {
            self.ascii.clone_from(&child.ascii);
        }
        if child.h_ansi.is_some() {
            self.h_ansi.clone_from(&child.h_ansi);
        }
        if child.east_asia.is_some() {
            self.east_asia.clone_from(&child.east_asia);
        }
        if child.cs.is_some() {
            self.cs.clone_from(&child.cs);
        }
    }

    /// Selects the requested family name for `text` based on East Asian script presence.
    #[must_use]
    pub fn select_for_text<'a>(&'a self, text: &str) -> &'a str {
        if contains_cjk(text) {
            self.east_asia
                .as_deref()
                .or(self.h_ansi.as_deref())
                .or(self.ascii.as_deref())
                .unwrap_or(DEFAULT_EAST_ASIA_FONT)
        } else {
            self.ascii
                .as_deref()
                .or(self.h_ansi.as_deref())
                .or(self.east_asia.as_deref())
                .or(self.cs.as_deref())
                .unwrap_or(DEFAULT_LATIN_FONT)
        }
    }
}

/// Returns `true` if `text` contains Hangul, CJK Unified Ideographs, Hiragana, Katakana, or
/// CJK punctuation/compatibility code points.
#[must_use]
pub fn contains_cjk(text: &str) -> bool {
    text.chars().any(is_cjk_char)
}

#[inline]
fn is_cjk_char(ch: char) -> bool {
    matches!(
        ch as u32,
        0x1100..=0x11FF
            | 0x2E80..=0x30FF
            | 0x3130..=0x318F
            | 0x31F0..=0x31FF
            | 0x3400..=0x4DBF
            | 0x4E00..=0x9FFF
            | 0xA960..=0xA97F
            | 0xAC00..=0xD7FF
            | 0xF900..=0xFAFF
            | 0xFF00..=0xFFEF
            | 0x20000..=0x2FA1F
    )
}

/// Unresolved run properties parsed from `<w:rPr>`.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct RawRunProps {
    pub r_style: Option<String>,
    pub fonts: FontSlots,
    pub font_size_pt: Option<f64>,
    pub bold: Option<bool>,
    pub italic: Option<bool>,
    pub underline: Option<bool>,
    pub strike: Option<bool>,
    pub color: Option<ColorRgba>,
    pub shading: Option<ColorRgba>,
    pub superscript: Option<bool>,
    pub subscript: Option<bool>,
}

impl RawRunProps {
    /// Applies non-`None` properties from `child` onto `self`.
    pub fn apply_override(&mut self, child: &Self) {
        if child.r_style.is_some() {
            self.r_style.clone_from(&child.r_style);
        }
        self.fonts.apply_override(&child.fonts);
        if child.font_size_pt.is_some() {
            self.font_size_pt = child.font_size_pt;
        }
        if child.bold.is_some() {
            self.bold = child.bold;
        }
        if child.italic.is_some() {
            self.italic = child.italic;
        }
        if child.underline.is_some() {
            self.underline = child.underline;
        }
        if child.strike.is_some() {
            self.strike = child.strike;
        }
        if child.color.is_some() {
            self.color = child.color;
        }
        if child.shading.is_some() {
            self.shading = child.shading;
        }
        if child.superscript.is_some() {
            self.superscript = child.superscript;
        }
        if child.subscript.is_some() {
            self.subscript = child.subscript;
        }
    }
}

/// Unresolved paragraph properties parsed from `<w:pPr>`.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct RawParagraphProps {
    pub p_style: Option<String>,
    pub align: Option<ParaAlign>,
    pub space_before_pt: Option<f64>,
    pub space_after_pt: Option<f64>,
    pub line_spacing: Option<LineSpacingMode>,
    pub indent_left_pt: Option<f64>,
    pub indent_right_pt: Option<f64>,
    pub indent_first_line_pt: Option<f64>,
    pub indent_hanging_pt: Option<f64>,
    pub num_id: Option<u32>,
    pub ilvl: Option<u8>,
    pub page_break_before: bool,
    pub shading: Option<ColorRgba>,
    pub r_pr: RawRunProps,
}

impl RawParagraphProps {
    /// Applies non-`None` properties from `child` onto `self`.
    pub fn apply_override(&mut self, child: &Self) {
        if child.p_style.is_some() {
            self.p_style.clone_from(&child.p_style);
        }
        if child.align.is_some() {
            self.align = child.align;
        }
        if child.space_before_pt.is_some() {
            self.space_before_pt = child.space_before_pt;
        }
        if child.space_after_pt.is_some() {
            self.space_after_pt = child.space_after_pt;
        }
        if child.line_spacing.is_some() {
            self.line_spacing = child.line_spacing;
        }
        if child.indent_left_pt.is_some() {
            self.indent_left_pt = child.indent_left_pt;
        }
        if child.indent_right_pt.is_some() {
            self.indent_right_pt = child.indent_right_pt;
        }
        if child.indent_first_line_pt.is_some() {
            self.indent_first_line_pt = child.indent_first_line_pt;
        }
        if child.indent_hanging_pt.is_some() {
            self.indent_hanging_pt = child.indent_hanging_pt;
        }
        if child.num_id.is_some() {
            self.num_id = child.num_id;
        }
        if child.ilvl.is_some() {
            self.ilvl = child.ilvl;
        }
        if child.page_break_before {
            self.page_break_before = true;
        }
        if child.shading.is_some() {
            self.shading = child.shading;
        }
        self.r_pr.apply_override(&child.r_pr);
    }
}

/// Kind of `<w:style w:type="...">` entry.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StyleKind {
    Paragraph,
    Character,
    Table,
    Numbering,
    Other,
}

/// One style definition parsed from `word/styles.xml`.
#[derive(Debug, Clone, PartialEq)]
pub struct StyleDef {
    pub style_id: String,
    pub kind: StyleKind,
    pub is_default: bool,
    pub based_on: Option<String>,
    pub p_pr: RawParagraphProps,
    pub r_pr: RawRunProps,
}

/// Parsed `word/styles.xml` cascade table.
#[derive(Debug, Clone, Default)]
pub struct StyleSheet {
    pub default_p_pr: RawParagraphProps,
    pub default_r_pr: RawRunProps,
    pub default_paragraph_style_id: Option<String>,
    pub styles: BTreeMap<String, StyleDef>,
}

/// Fully cascaded paragraph layout style.
#[derive(Debug, Clone, PartialEq)]
pub struct ResolvedParagraphStyle {
    pub align: ParaAlign,
    pub space_before_pt: f64,
    pub space_after_pt: f64,
    pub line_spacing: LineSpacingMode,
    pub indent_left_pt: f64,
    pub indent_right_pt: f64,
    pub indent_first_line_pt: f64,
    pub indent_hanging_pt: f64,
    pub num_id: Option<u32>,
    pub ilvl: u8,
    pub page_break_before: bool,
    pub shading: Option<ColorRgba>,
    pub base_run_props: RawRunProps,
}

/// Fully cascaded and font-resolved run style ready for shaping and Paint IR emission.
#[derive(Debug, Clone, PartialEq)]
pub struct ResolvedRunStyle {
    pub requested_font: String,
    pub font_family: String,
    pub width_scale: f32,
    pub font_size_pt: f64,
    pub weight: u16,
    pub italic: bool,
    pub underline: bool,
    pub strike: bool,
    pub color: ColorRgba,
    pub shading: Option<ColorRgba>,
    pub is_hyperlink: bool,
}

impl ResolvedRunStyle {
    /// Returns `true` when two runs share identical visual styling and can be coalesced safely.
    #[must_use]
    pub fn visually_equal(&self, other: &Self) -> bool {
        self.font_family == other.font_family
            && (self.width_scale - other.width_scale).abs() < 1e-5
            && (self.font_size_pt - other.font_size_pt).abs() < 1e-4
            && self.weight == other.weight
            && self.italic == other.italic
            && self.underline == other.underline
            && self.strike == other.strike
            && self.color == other.color
            && self.shading == other.shading
            && self.is_hyperlink == other.is_hyperlink
    }
}

impl StyleSheet {
    /// Parses `word/styles.xml` and immediately validates all `w:basedOn` chains against cycles
    /// and `max_chain_depth` (Fail-Closed).
    pub fn parse_xml(xml: &str, max_chain_depth: usize) -> Result<Self, ConsorsOfficeError> {
        let mut sheet = Self::default();
        let mut reader = XmlReader::new(xml);

        #[derive(Debug, Clone, Copy, PartialEq, Eq)]
        enum Zone {
            Root,
            DocDefaultsRPr,
            DocDefaultsPPr,
            Style,
            StylePPr,
            StyleRPr,
        }

        let mut zone = Zone::Root;
        let mut in_doc_defaults = false;
        let mut current_style: Option<StyleDef> = None;

        while let Some(ev) = reader.next_event()? {
            match ev {
                XmlEvent::Start { name, attrs } => {
                    let local = local_name(name);
                    match local {
                        "docDefaults" => in_doc_defaults = true,
                        "rPrDefault" if in_doc_defaults => zone = Zone::DocDefaultsRPr,
                        "pPrDefault" if in_doc_defaults => zone = Zone::DocDefaultsPPr,
                        "style" if !in_doc_defaults => {
                            let Some(style_id) = attr(&attrs, "w:styleId")
                                .or_else(|| attr(&attrs, "styleId"))
                                .map(|s| s.into_owned())
                            else {
                                continue;
                            };
                            let kind = match attr(&attrs, "w:type")
                                .or_else(|| attr(&attrs, "type"))
                                .as_deref()
                            {
                                Some("paragraph") => StyleKind::Paragraph,
                                Some("character") => StyleKind::Character,
                                Some("table") => StyleKind::Table,
                                Some("numbering") => StyleKind::Numbering,
                                _ => StyleKind::Other,
                            };
                            let is_default = attr(&attrs, "w:default")
                                .or_else(|| attr(&attrs, "default"))
                                .is_some_and(|v| v == "1" || v.eq_ignore_ascii_case("true"));
                            current_style = Some(StyleDef {
                                style_id,
                                kind,
                                is_default,
                                based_on: None,
                                p_pr: RawParagraphProps::default(),
                                r_pr: RawRunProps::default(),
                            });
                            zone = Zone::Style;
                        }
                        "basedOn" if zone == Zone::Style => {
                            if let Some(ref mut st) = current_style {
                                st.based_on = attr_val(&attrs);
                            }
                        }
                        "pPr" if zone == Zone::Style => zone = Zone::StylePPr,
                        "rPr" if zone == Zone::Style => zone = Zone::StyleRPr,
                        _ => match zone {
                            Zone::DocDefaultsRPr => {
                                apply_r_pr_tag(&mut sheet.default_r_pr, local, &attrs);
                            }
                            Zone::DocDefaultsPPr => {
                                apply_p_pr_tag(&mut sheet.default_p_pr, local, &attrs);
                            }
                            Zone::StylePPr => {
                                if let Some(ref mut st) = current_style {
                                    apply_p_pr_tag(&mut st.p_pr, local, &attrs);
                                }
                            }
                            Zone::StyleRPr => {
                                if let Some(ref mut st) = current_style {
                                    apply_r_pr_tag(&mut st.r_pr, local, &attrs);
                                }
                            }
                            Zone::Root | Zone::Style => {}
                        },
                    }
                }
                XmlEvent::End(name) => match local_name(name) {
                    "docDefaults" => {
                        in_doc_defaults = false;
                        zone = Zone::Root;
                    }
                    "rPrDefault" | "pPrDefault" if in_doc_defaults => {
                        zone = Zone::Root;
                    }
                    "pPr" if zone == Zone::StylePPr => zone = Zone::Style,
                    "rPr" if zone == Zone::StyleRPr => zone = Zone::Style,
                    "style" => {
                        if let Some(st) = current_style.take() {
                            if st.kind == StyleKind::Paragraph && st.is_default {
                                sheet.default_paragraph_style_id = Some(st.style_id.clone());
                            }
                            sheet.styles.insert(st.style_id.clone(), st);
                        }
                        zone = Zone::Root;
                    }
                    _ => {}
                },
                XmlEvent::Text(_) => {}
            }
        }

        if sheet.default_paragraph_style_id.is_none() && sheet.styles.contains_key("Normal") {
            sheet.default_paragraph_style_id = Some("Normal".to_string());
        }

        sheet.validate_no_cycles(max_chain_depth)?;
        Ok(sheet)
    }

    /// Verifies that every `w:basedOn` inheritance chain is acyclic and within `max_chain_depth`.
    pub fn validate_no_cycles(&self, max_chain_depth: usize) -> Result<(), ConsorsOfficeError> {
        let cap = max_chain_depth.max(1);
        for id in self.styles.keys() {
            let mut visited: HashSet<&str> = HashSet::new();
            let mut current = Some(id.as_str());
            let mut steps = 0usize;
            while let Some(cur) = current {
                if !visited.insert(cur) {
                    return Err(ConsorsOfficeError::CorruptedContainer(format!(
                        "스타일 상속(w:basedOn)에 순환 참조가 감지되었습니다: '{cur}'"
                    )));
                }
                steps += 1;
                if steps > cap {
                    return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                        "스타일 상속(w:basedOn) 깊이가 상한({cap})을 초과했습니다: '{id}'"
                    )));
                }
                current = self.styles.get(cur).and_then(|st| st.based_on.as_deref());
            }
        }
        Ok(())
    }

    /// Collects the root-to-leaf `basedOn` chain for `style_id`, failing closed on cycles.
    fn collect_chain<'a>(
        &'a self,
        style_id: &'a str,
        max_depth: usize,
    ) -> Result<Vec<&'a StyleDef>, ConsorsOfficeError> {
        let mut chain = Vec::new();
        let mut visited: HashSet<&str> = HashSet::new();
        let mut current = Some(style_id);
        let cap = max_depth.max(1);
        while let Some(cur) = current {
            if !visited.insert(cur) {
                return Err(ConsorsOfficeError::CorruptedContainer(format!(
                    "스타일 상속(w:basedOn)에 순환 참조가 감지되었습니다: '{cur}'"
                )));
            }
            if chain.len() >= cap {
                return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                    "스타일 상속(w:basedOn) 깊이가 상한({cap})을 초과했습니다: '{style_id}'"
                )));
            }
            let Some(def) = self.styles.get(cur) else {
                break;
            };
            chain.push(def);
            current = def.based_on.as_deref();
        }
        chain.reverse();
        Ok(chain)
    }

    /// Resolves paragraph properties by cascading `docDefaults` → default paragraph style →
    /// `pStyle` chain → direct `pPr`.
    pub fn resolve_paragraph(
        &self,
        direct: &RawParagraphProps,
        max_depth: usize,
    ) -> Result<ResolvedParagraphStyle, ConsorsOfficeError> {
        let mut p_pr = self.default_p_pr.clone();
        let mut r_pr = self.default_r_pr.clone();

        let target_style = direct
            .p_style
            .as_deref()
            .or(self.default_paragraph_style_id.as_deref());
        if let Some(style_id) = target_style {
            for def in self.collect_chain(style_id, max_depth)? {
                p_pr.apply_override(&def.p_pr);
                r_pr.apply_override(&def.r_pr);
            }
        }
        p_pr.apply_override(direct);
        r_pr.apply_override(&direct.r_pr);

        Ok(ResolvedParagraphStyle {
            align: p_pr.align.unwrap_or(ParaAlign::Left),
            space_before_pt: p_pr.space_before_pt.unwrap_or(0.0).clamp(0.0, 720.0),
            space_after_pt: p_pr.space_after_pt.unwrap_or(4.0).clamp(0.0, 720.0),
            line_spacing: p_pr.line_spacing.unwrap_or(LineSpacingMode::Multiple(1.15)),
            indent_left_pt: p_pr.indent_left_pt.unwrap_or(0.0).clamp(0.0, 360.0),
            indent_right_pt: p_pr.indent_right_pt.unwrap_or(0.0).clamp(0.0, 360.0),
            indent_first_line_pt: p_pr.indent_first_line_pt.unwrap_or(0.0).clamp(0.0, 200.0),
            indent_hanging_pt: p_pr.indent_hanging_pt.unwrap_or(0.0).clamp(0.0, 200.0),
            num_id: p_pr.num_id,
            ilvl: p_pr.ilvl.unwrap_or(0).min(8),
            page_break_before: p_pr.page_break_before,
            shading: p_pr.shading,
            base_run_props: r_pr,
        })
    }

    /// Resolves one run's final typography and resolves its requested font family through
    /// [`FontResolver`], appending deduplicated [`FontSubstitutionBadge`]s into `badges`.
    #[expect(
        clippy::too_many_arguments,
        reason = "cascades paragraph style, direct run props, text script, link state, depth cap, resolver, and badge sink"
    )]
    pub fn resolve_run<P: InstalledFontProvider>(
        &self,
        para_style: &ResolvedParagraphStyle,
        direct_run: &RawRunProps,
        text: &str,
        is_hyperlink: bool,
        max_depth: usize,
        resolver: &FontResolver<P>,
        badges: &mut Vec<FontSubstitutionBadge>,
    ) -> Result<ResolvedRunStyle, ConsorsOfficeError> {
        let mut r_pr = para_style.base_run_props.clone();
        if let Some(ref r_style) = direct_run.r_style {
            for def in self.collect_chain(r_style, max_depth)? {
                r_pr.apply_override(&def.r_pr);
            }
        }
        r_pr.apply_override(direct_run);

        let requested_font = r_pr.fonts.select_for_text(text).to_string();
        let resolved = resolver.resolve_and_record(&requested_font, badges);

        let mut font_size_pt = r_pr.font_size_pt.unwrap_or(11.0).clamp(4.0, 200.0);
        if r_pr.superscript == Some(true) || r_pr.subscript == Some(true) {
            font_size_pt = (font_size_pt * 0.72).max(5.0);
        }
        let weight = if r_pr.bold == Some(true) { 700 } else { 400 };
        let italic = r_pr.italic.unwrap_or(false);
        let underline = r_pr.underline.unwrap_or(is_hyperlink);
        let strike = r_pr.strike.unwrap_or(false);
        let color = r_pr.color.unwrap_or_else(|| {
            if is_hyperlink {
                ColorRgba::rgb(5, 99, 193)
            } else {
                ColorRgba::BLACK
            }
        });

        Ok(ResolvedRunStyle {
            requested_font,
            font_family: resolved.resolved,
            width_scale: resolved.width_scale,
            font_size_pt,
            weight,
            italic,
            underline,
            strike,
            color,
            shading: r_pr.shading,
            is_hyperlink,
        })
    }
}

/// Helper to read `w:val` or `val` attribute as owned `String`.
pub(crate) fn attr_val(attrs: &crate::xml_stream::Attrs<'_>) -> Option<String> {
    attr(attrs, "w:val")
        .or_else(|| attr(attrs, "val"))
        .map(|s| s.into_owned())
}

/// Parses an OOXML boolean toggle element (`<w:b/>` => `true`, `<w:b w:val="0"/>` => `false`).
pub(crate) fn parse_toggle_attr(attrs: &crate::xml_stream::Attrs<'_>) -> bool {
    match attr(attrs, "w:val").or_else(|| attr(attrs, "val")) {
        None => true,
        Some(v) => !matches!(v.as_ref(), "0" | "false" | "FALSE" | "off" | "OFF" | "none"),
    }
}

/// Parses a 6-digit hex RGB color (`"1A2B3C"`, ignoring `"auto"`).
pub(crate) fn parse_ooxml_color(raw: &str) -> Option<ColorRgba> {
    let trimmed = raw.trim().trim_start_matches('#');
    if trimmed.len() != 6 || trimmed.eq_ignore_ascii_case("auto") {
        return None;
    }
    let r = u8::from_str_radix(&trimmed[0..2], 16).ok()?;
    let g = u8::from_str_radix(&trimmed[2..4], 16).ok()?;
    let b = u8::from_str_radix(&trimmed[4..6], 16).ok()?;
    Some(ColorRgba::rgb(r, g, b))
}

/// Converts OOXML twips (`1/20 pt`) to points.
#[inline]
pub(crate) fn twips_to_pt(twips: f64) -> f64 {
    twips / 20.0
}

/// Parses a signed or unsigned integer attribute from `w:<key>` or `<key>`.
pub(crate) fn attr_i64(attrs: &crate::xml_stream::Attrs<'_>, key: &str) -> Option<i64> {
    let w_key = format!("w:{key}");
    attr(attrs, &w_key)
        .or_else(|| attr(attrs, key))
        .and_then(|v| v.trim().parse::<i64>().ok())
}

/// Applies one child element inside `<w:rPr>` onto `props`.
pub(crate) fn apply_r_pr_tag(
    props: &mut RawRunProps,
    local: &str,
    attrs: &crate::xml_stream::Attrs<'_>,
) {
    match local {
        "rStyle" => {
            if let Some(v) = attr_val(attrs) {
                props.r_style = Some(v);
            }
        }
        "rFonts" => {
            if let Some(v) = attr(attrs, "w:ascii").or_else(|| attr(attrs, "ascii")) {
                if !v.trim().is_empty() {
                    props.fonts.ascii = Some(v.into_owned());
                }
            }
            if let Some(v) = attr(attrs, "w:hAnsi").or_else(|| attr(attrs, "hAnsi")) {
                if !v.trim().is_empty() {
                    props.fonts.h_ansi = Some(v.into_owned());
                }
            }
            if let Some(v) = attr(attrs, "w:eastAsia").or_else(|| attr(attrs, "eastAsia")) {
                if !v.trim().is_empty() {
                    props.fonts.east_asia = Some(v.into_owned());
                }
            }
            if let Some(v) = attr(attrs, "w:cs").or_else(|| attr(attrs, "cs")) {
                if !v.trim().is_empty() {
                    props.fonts.cs = Some(v.into_owned());
                }
            }
        }
        "sz" => {
            if let Some(hp) = attr_i64(attrs, "val") {
                if hp > 0 {
                    props.font_size_pt = Some(hp as f64 / 2.0);
                }
            }
        }
        "szCs" if props.font_size_pt.is_none() => {
            if let Some(hp) = attr_i64(attrs, "val") {
                if hp > 0 {
                    props.font_size_pt = Some(hp as f64 / 2.0);
                }
            }
        }
        "b" | "bCs" => {
            props.bold = Some(parse_toggle_attr(attrs));
        }
        "i" | "iCs" => {
            props.italic = Some(parse_toggle_attr(attrs));
        }
        "u" => {
            let val = attr(attrs, "w:val").or_else(|| attr(attrs, "val"));
            props.underline = Some(
                val.as_deref()
                    .is_none_or(|v| !v.eq_ignore_ascii_case("none")),
            );
        }
        "strike" | "dstrike" => {
            props.strike = Some(parse_toggle_attr(attrs));
        }
        "color" => {
            if let Some(v) = attr_val(attrs) {
                if let Some(color) = parse_ooxml_color(&v) {
                    props.color = Some(color);
                }
            }
        }
        "shd" => {
            if let Some(fill) = attr(attrs, "w:fill").or_else(|| attr(attrs, "fill")) {
                if let Some(color) = parse_ooxml_color(&fill) {
                    props.shading = Some(color);
                }
            }
        }
        "vertAlign" => {
            if let Some(v) = attr_val(attrs) {
                props.superscript = Some(v == "superscript");
                props.subscript = Some(v == "subscript");
            }
        }
        _ => {}
    }
}

/// Applies one child element inside `<w:pPr>` onto `props`.
pub(crate) fn apply_p_pr_tag(
    props: &mut RawParagraphProps,
    local: &str,
    attrs: &crate::xml_stream::Attrs<'_>,
) {
    match local {
        "pStyle" => {
            if let Some(v) = attr_val(attrs) {
                props.p_style = Some(v);
            }
        }
        "jc" => {
            if let Some(v) = attr_val(attrs) {
                props.align = Some(match v.as_str() {
                    "center" => ParaAlign::Center,
                    "right" | "end" => ParaAlign::Right,
                    "both" | "distribute" => ParaAlign::Justify,
                    _ => ParaAlign::Left,
                });
            }
        }
        "spacing" => {
            if let Some(before) = attr_i64(attrs, "before") {
                if before >= 0 {
                    props.space_before_pt = Some(twips_to_pt(before as f64));
                }
            }
            if let Some(after) = attr_i64(attrs, "after") {
                if after >= 0 {
                    props.space_after_pt = Some(twips_to_pt(after as f64));
                }
            }
            if let Some(line) = attr_i64(attrs, "line") {
                if line > 0 {
                    let rule = attr(attrs, "w:lineRule").or_else(|| attr(attrs, "lineRule"));
                    props.line_spacing = Some(match rule.as_deref() {
                        Some("exact") => LineSpacingMode::ExactPt(twips_to_pt(line as f64)),
                        Some("atLeast") => LineSpacingMode::AtLeastPt(twips_to_pt(line as f64)),
                        _ => LineSpacingMode::Multiple((line as f64 / 240.0).clamp(0.7, 5.0)),
                    });
                }
            }
        }
        "ind" => {
            if let Some(left) = attr_i64(attrs, "left").or_else(|| attr_i64(attrs, "start")) {
                if left >= 0 {
                    props.indent_left_pt = Some(twips_to_pt(left as f64));
                }
            }
            if let Some(right) = attr_i64(attrs, "right").or_else(|| attr_i64(attrs, "end")) {
                if right >= 0 {
                    props.indent_right_pt = Some(twips_to_pt(right as f64));
                }
            }
            if let Some(first) = attr_i64(attrs, "firstLine") {
                if first >= 0 {
                    props.indent_first_line_pt = Some(twips_to_pt(first as f64));
                }
            }
            if let Some(hanging) = attr_i64(attrs, "hanging") {
                if hanging >= 0 {
                    props.indent_hanging_pt = Some(twips_to_pt(hanging as f64));
                }
            }
        }
        "numId" => {
            if let Some(id) = attr_i64(attrs, "val") {
                if id > 0 {
                    props.num_id = Some(id as u32);
                }
            }
        }
        "ilvl" => {
            if let Some(lvl) = attr_i64(attrs, "val") {
                if (0..=8).contains(&lvl) {
                    props.ilvl = Some(lvl as u8);
                }
            }
        }
        "pageBreakBefore" => {
            props.page_break_before = parse_toggle_attr(attrs);
        }
        "shd" => {
            if let Some(fill) = attr(attrs, "w:fill").or_else(|| attr(attrs, "fill")) {
                if let Some(color) = parse_ooxml_color(&fill) {
                    props.shading = Some(color);
                }
            }
        }
        _ => {}
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::font_layer::{FontResolutionTier, InstalledFontSet};

    #[test]
    fn style_cascade_resolves_doc_defaults_based_on_and_font_substitution() {
        let styles_xml = r#"<?xml version="1.0" encoding="UTF-8"?>
        <w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
          <w:docDefaults>
            <w:rPrDefault><w:rPr>
              <w:rFonts w:ascii="Calibri" w:eastAsia="Malgun Gothic"/>
              <w:sz w:val="22"/>
            </w:rPr></w:rPrDefault>
            <w:pPrDefault><w:pPr><w:spacing w:after="160"/></w:pPr></w:pPrDefault>
          </w:docDefaults>
          <w:style w:type="paragraph" w:default="1" w:styleId="Normal">
            <w:name w:val="Normal"/>
          </w:style>
          <w:style w:type="paragraph" w:styleId="Heading1">
            <w:basedOn w:val="Normal"/>
            <w:pPr><w:spacing w:before="240"/></w:pPr>
            <w:rPr><w:b/><w:sz w:val="32"/><w:color w:val="1F4E79"/></w:rPr>
          </w:style>
        </w:styles>"#;

        let sheet = StyleSheet::parse_xml(styles_xml, DEFAULT_MAX_STYLE_CHAIN_DEPTH)
            .expect("valid stylesheet");
        let p_direct = RawParagraphProps {
            p_style: Some("Heading1".to_string()),
            ..RawParagraphProps::default()
        };
        let p_res = sheet
            .resolve_paragraph(&p_direct, DEFAULT_MAX_STYLE_CHAIN_DEPTH)
            .expect("resolve Heading1");
        assert!((p_res.space_before_pt - 12.0).abs() < 1e-6);
        assert!((p_res.space_after_pt - 8.0).abs() < 1e-6);

        let resolver = FontResolver::new(InstalledFontSet::new());
        let mut badges = Vec::new();
        let ko_run = sheet
            .resolve_run(
                &p_res,
                &RawRunProps::default(),
                "한글 제목",
                false,
                DEFAULT_MAX_STYLE_CHAIN_DEPTH,
                &resolver,
                &mut badges,
            )
            .expect("resolve Korean run");
        assert_eq!(ko_run.requested_font, "Malgun Gothic");
        assert_eq!(ko_run.font_family, "Noto Sans KR");
        assert_eq!(ko_run.weight, 700);
        assert!((ko_run.font_size_pt - 16.0).abs() < 1e-6);
        assert_eq!(ko_run.color, ColorRgba::rgb(0x1F, 0x4E, 0x79));
        assert_eq!(badges.len(), 1);
        assert_eq!(badges[0].tier, FontResolutionTier::MetricCompatible);

        let en_run = sheet
            .resolve_run(
                &p_res,
                &RawRunProps::default(),
                "English Title",
                false,
                DEFAULT_MAX_STYLE_CHAIN_DEPTH,
                &resolver,
                &mut badges,
            )
            .expect("resolve English run");
        assert_eq!(en_run.requested_font, "Calibri");
        assert_eq!(en_run.font_family, "Carlito");
        assert_eq!(badges.len(), 2);
    }

    #[test]
    fn style_cycle_fails_closed() {
        let cyclic_xml = r#"<?xml version="1.0" encoding="UTF-8"?>
        <w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
          <w:style w:type="paragraph" w:styleId="A"><w:basedOn w:val="B"/></w:style>
          <w:style w:type="paragraph" w:styleId="B"><w:basedOn w:val="A"/></w:style>
        </w:styles>"#;

        let err = StyleSheet::parse_xml(cyclic_xml, DEFAULT_MAX_STYLE_CHAIN_DEPTH)
            .expect_err("style cycle must fail closed");
        assert!(matches!(err, ConsorsOfficeError::CorruptedContainer(_)));
    }
}
