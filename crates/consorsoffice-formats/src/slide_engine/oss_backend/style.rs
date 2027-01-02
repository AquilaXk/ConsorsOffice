//! Style & Theme Inheritance Resolver for PresentationML (`theme` -> `slideMaster` ->
//! `slideLayout` -> `slide`) backed by [`crate::font_layer::FontResolver`].
//!
//! Resolves `a:clrScheme` (12 slots + color transforms), `a:fontScheme` (`majorFont`/`minorFont`
//! with Latin, East Asian `a:ea`, and script-specific `a:font script="Hang"`/`Jpan`/`Hans`/`Hant`),
//! `p:clrMap`, `p:txStyles` (`titleStyle`/`bodyStyle`/`otherStyle`, `lvl1pPr..lvl9pPr`), and
//! placeholder geometry/style cascading across masters, layouts, and slides.

use std::collections::HashMap;

use crate::font_layer::{FontResolver, FontSubstitutionBadge, InstalledFontProvider};
use crate::paint_ir::ColorRgba;
use crate::xml_stream::{local_name, unescape_cow, XmlEvent, XmlReader};
use crate::ConsorsOfficeError;

use super::model::{
    BulletSpec, FillSpec, PlaceholderKey, SlideBackground, StrokeSpec, TextAlign, XfrmEmu,
    EMU_PER_PT,
};
use super::package::OssSlideLimits;

/// Bounded in-memory XML element node carrying exact source XML byte offsets for `SourceAnchor`.
#[derive(Debug, Clone)]
pub(crate) struct XmlNode {
    pub local: String,
    pub attrs: Vec<(String, String)>,
    pub text: String,
    pub children: Vec<XmlNode>,
    pub byte_range: (usize, usize),
}

impl XmlNode {
    /// Returns the first attribute matching exact `key` or local attribute name `key`.
    #[must_use]
    pub fn attr(&self, key: &str) -> Option<&str> {
        if let Some((_, v)) = self.attrs.iter().find(|(k, _)| k == key) {
            return Some(v.as_str());
        }
        self.attrs
            .iter()
            .find(|(k, _)| local_name(k) == key)
            .map(|(_, v)| v.as_str())
    }

    /// Returns the first direct child with local tag name `name`.
    #[must_use]
    pub fn child(&self, name: &str) -> Option<&XmlNode> {
        self.children.iter().find(|c| c.local == name)
    }

    /// Iterates direct children matching local tag name `name`.
    pub fn children_named<'a>(&'a self, name: &'a str) -> impl Iterator<Item = &'a XmlNode> {
        self.children.iter().filter(move |c| c.local == name)
    }
}

/// Parses an XML string into a bounded [`XmlNode`] root using `quick-xml` (via [`XmlReader`]).
///
/// Enforces `limits.max_xml_depth`, `limits.max_xml_nodes`, and `limits.max_xml_events`, while
/// gracefully closing an unclosed inner tag when an enclosing ancestor's end tag arrives (e.g. an
/// omitted `</a:p>` right before `</p:txBody>`).
pub(crate) fn parse_xml_tree(
    xml: &str,
    limits: &OssSlideLimits,
) -> Result<XmlNode, ConsorsOfficeError> {
    let mut reader = XmlReader::with_budget(xml, limits.max_xml_events);
    let mut stack: Vec<XmlNode> = Vec::new();
    let mut root: Option<XmlNode> = None;
    let mut node_count: usize = 0;

    while let Some(event) = reader.next_event()? {
        match event {
            XmlEvent::Start { name, attrs } => {
                node_count += 1;
                if node_count > limits.max_xml_nodes {
                    return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                        "XML 노드 수({node_count})가 상한({})을 초과했습니다.",
                        limits.max_xml_nodes
                    )));
                }
                if stack.len() >= limits.max_xml_depth {
                    return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                        "XML 중첩 깊이({})가 상한({})을 초과했습니다.",
                        stack.len() + 1,
                        limits.max_xml_depth
                    )));
                }
                let span = reader.last_event_span();
                let mut attr_vec = Vec::new();
                for (k, v) in attrs.iter_raw() {
                    attr_vec.push((k.to_string(), unescape_cow(v).into_owned()));
                }
                stack.push(XmlNode {
                    local: local_name(name).to_string(),
                    attrs: attr_vec,
                    text: String::new(),
                    children: Vec::new(),
                    byte_range: (span.start, span.end),
                });
            }
            XmlEvent::Text(text) => {
                if let Some(top) = stack.last_mut() {
                    top.text.push_str(&text);
                }
            }
            XmlEvent::End(name) => {
                let end_local = local_name(name);
                let end_pos = reader.last_event_span().end;
                let Some(match_idx) = stack.iter().rposition(|n| n.local == end_local) else {
                    continue;
                };
                while stack.len() > match_idx {
                    if let Some(mut node) = stack.pop() {
                        if end_pos >= node.byte_range.0 {
                            node.byte_range.1 = end_pos;
                        }
                        if let Some(parent) = stack.last_mut() {
                            parent.children.push(node);
                        } else {
                            root = Some(node);
                        }
                    }
                }
            }
        }
    }

    while let Some(node) = stack.pop() {
        if let Some(parent) = stack.last_mut() {
            parent.children.push(node);
        } else {
            root = Some(node);
        }
    }

    root.ok_or_else(|| {
        ConsorsOfficeError::CorruptedContainer("XML 문서에 루트 요소가 없습니다.".to_string())
    })
}

/// DrawingML 12-slot theme color scheme (`a:clrScheme`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ThemeColorScheme {
    pub dk1: ColorRgba,
    pub lt1: ColorRgba,
    pub dk2: ColorRgba,
    pub lt2: ColorRgba,
    pub accent1: ColorRgba,
    pub accent2: ColorRgba,
    pub accent3: ColorRgba,
    pub accent4: ColorRgba,
    pub accent5: ColorRgba,
    pub accent6: ColorRgba,
    pub hlink: ColorRgba,
    pub fol_hlink: ColorRgba,
}

impl Default for ThemeColorScheme {
    fn default() -> Self {
        Self {
            dk1: ColorRgba::rgb(0x00, 0x00, 0x00),
            lt1: ColorRgba::rgb(0xFF, 0xFF, 0xFF),
            dk2: ColorRgba::rgb(0x1F, 0x49, 0x7D),
            lt2: ColorRgba::rgb(0xEE, 0xEC, 0xE1),
            accent1: ColorRgba::rgb(0x4F, 0x81, 0xBD),
            accent2: ColorRgba::rgb(0xC0, 0x50, 0x4D),
            accent3: ColorRgba::rgb(0x9B, 0xBB, 0x59),
            accent4: ColorRgba::rgb(0x80, 0x64, 0xA2),
            accent5: ColorRgba::rgb(0x4B, 0xAC, 0xC6),
            accent6: ColorRgba::rgb(0xF7, 0x96, 0x46),
            hlink: ColorRgba::rgb(0x00, 0x00, 0xFF),
            fol_hlink: ColorRgba::rgb(0x80, 0x00, 0x80),
        }
    }
}

impl ThemeColorScheme {
    /// Looks up a raw `a:clrScheme` slot name (`dk1`, `lt1`, `accent1`, etc.).
    #[must_use]
    pub fn get_slot(&self, slot: &str) -> Option<ColorRgba> {
        match slot {
            "dk1" => Some(self.dk1),
            "lt1" => Some(self.lt1),
            "dk2" => Some(self.dk2),
            "lt2" => Some(self.lt2),
            "accent1" => Some(self.accent1),
            "accent2" => Some(self.accent2),
            "accent3" => Some(self.accent3),
            "accent4" => Some(self.accent4),
            "accent5" => Some(self.accent5),
            "accent6" => Some(self.accent6),
            "hlink" => Some(self.hlink),
            "folHlink" => Some(self.fol_hlink),
            _ => None,
        }
    }
}

/// SlideMaster/SlideLayout `<p:clrMap>` mapping semantic slots (`bg1`/`tx1`/...) to `a:clrScheme`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ColorMap {
    map: HashMap<String, String>,
}

impl Default for ColorMap {
    fn default() -> Self {
        let mut map = HashMap::with_capacity(12);
        for (k, v) in [
            ("bg1", "lt1"),
            ("tx1", "dk1"),
            ("bg2", "lt2"),
            ("tx2", "dk2"),
            ("accent1", "accent1"),
            ("accent2", "accent2"),
            ("accent3", "accent3"),
            ("accent4", "accent4"),
            ("accent5", "accent5"),
            ("accent6", "accent6"),
            ("hlink", "hlink"),
            ("folHlink", "folHlink"),
        ] {
            map.insert(k.to_string(), v.to_string());
        }
        Self { map }
    }
}

impl ColorMap {
    /// Maps a `schemeClr/@val` through `<p:clrMap>` to a concrete `a:clrScheme` slot name.
    #[must_use]
    pub fn resolve<'a>(&'a self, val: &'a str) -> &'a str {
        self.map.get(val).map_or(val, String::as_str)
    }
}

/// Script-specific font slots inside `<a:majorFont>` or `<a:minorFont>`.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct FontGroup {
    pub latin: Option<String>,
    pub ea: Option<String>,
    pub cs: Option<String>,
    pub hang: Option<String>,
    pub jpan: Option<String>,
    pub hans: Option<String>,
    pub hant: Option<String>,
}

impl FontGroup {
    /// Selects the most appropriate font family for `text_sample`.
    #[must_use]
    pub fn pick_for_text(&self, text_sample: &str, fallback: &str) -> String {
        let has_hangul = text_sample.chars().any(is_hangul);
        if has_hangul {
            return self
                .hang
                .as_deref()
                .or(self.ea.as_deref())
                .or(self.latin.as_deref())
                .unwrap_or("맑은 고딕")
                .to_string();
        }
        let has_kana = text_sample.chars().any(is_kana);
        if has_kana {
            return self
                .jpan
                .as_deref()
                .or(self.ea.as_deref())
                .or(self.latin.as_deref())
                .unwrap_or("Noto Sans JP")
                .to_string();
        }
        let has_cjk = text_sample.chars().any(is_cjk_ideograph);
        if has_cjk {
            return self
                .ea
                .as_deref()
                .or(self.hans.as_deref())
                .or(self.hant.as_deref())
                .or(self.hang.as_deref())
                .or(self.latin.as_deref())
                .unwrap_or("Noto Sans SC")
                .to_string();
        }
        self.latin
            .as_deref()
            .or(self.ea.as_deref())
            .unwrap_or(fallback)
            .to_string()
    }
}

/// Parsed `<a:fontScheme>` containing `majorFont` and `minorFont`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ThemeFontScheme {
    pub major: FontGroup,
    pub minor: FontGroup,
}

impl Default for ThemeFontScheme {
    fn default() -> Self {
        Self {
            major: FontGroup {
                latin: Some("Calibri".to_string()),
                ea: Some("맑은 고딕".to_string()),
                hang: Some("맑은 고딕".to_string()),
                ..FontGroup::default()
            },
            minor: FontGroup {
                latin: Some("Calibri".to_string()),
                ea: Some("맑은 고딕".to_string()),
                hang: Some("맑은 고딕".to_string()),
                ..FontGroup::default()
            },
        }
    }
}

impl ThemeFontScheme {
    /// Expands OOXML theme typeface aliases (`+mj-lt`, `+mn-lt`, `+mj-ea`, `+mn-ea`, `+mj-cs`,
    /// `+mn-cs`) or returns explicit family names unchanged.
    #[must_use]
    pub fn expand_typeface(&self, raw: &str, text_sample: &str) -> String {
        match raw.trim() {
            "+mj-lt" => self.major.pick_for_text(text_sample, "Calibri"),
            "+mn-lt" => self.minor.pick_for_text(text_sample, "Calibri"),
            "+mj-ea" => self
                .major
                .ea
                .as_deref()
                .or(self.major.hang.as_deref())
                .or(self.major.latin.as_deref())
                .unwrap_or("맑은 고딕")
                .to_string(),
            "+mn-ea" => self
                .minor
                .ea
                .as_deref()
                .or(self.minor.hang.as_deref())
                .or(self.minor.latin.as_deref())
                .unwrap_or("맑은 고딕")
                .to_string(),
            "+mj-cs" => self
                .major
                .cs
                .as_deref()
                .or(self.major.latin.as_deref())
                .unwrap_or("Calibri")
                .to_string(),
            "+mn-cs" => self
                .minor
                .cs
                .as_deref()
                .or(self.minor.latin.as_deref())
                .unwrap_or("Calibri")
                .to_string(),
            other => other.to_string(),
        }
    }
}

/// Complete parsed theme (`theme*.xml`).
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ThemeStyle {
    pub name: String,
    pub colors: ThemeColorScheme,
    pub fonts: ThemeFontScheme,
}

/// Cascading paragraph/run style properties (every field is optional so child overrides merge over
/// parent defaults).
#[derive(Debug, Clone, Default, PartialEq)]
pub struct TextStyleProps {
    pub font_latin: Option<String>,
    pub font_ea: Option<String>,
    pub font_size_pt: Option<f64>,
    pub bold: Option<bool>,
    pub italic: Option<bool>,
    pub color: Option<ColorRgba>,
    pub align: Option<TextAlign>,
    pub bullet: Option<BulletSpec>,
}

impl TextStyleProps {
    /// Overlays `child`'s explicitly set properties onto `self`.
    pub fn apply_override(&mut self, child: &Self) {
        if let Some(ref f) = child.font_latin {
            self.font_latin = Some(f.clone());
        }
        if let Some(ref f) = child.font_ea {
            self.font_ea = Some(f.clone());
        }
        if let Some(sz) = child.font_size_pt {
            self.font_size_pt = Some(sz);
        }
        if let Some(b) = child.bold {
            self.bold = Some(b);
        }
        if let Some(i) = child.italic {
            self.italic = Some(i);
        }
        if let Some(c) = child.color {
            self.color = Some(c);
        }
        if let Some(a) = child.align {
            self.align = Some(a);
        }
        if let Some(ref bu) = child.bullet {
            self.bullet = Some(bu.clone());
        }
    }
}

/// Paragraph style definitions for `a:defPPr` and `a:lvl1pPr`..`a:lvl9pPr`.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct ListStyleLevels {
    pub def_p_pr: Option<TextStyleProps>,
    pub levels: [Option<TextStyleProps>; 9],
}

impl ListStyleLevels {
    /// Applies `def_p_pr` and then the matching `level` (`0..=8`) onto `out`.
    pub fn apply_level(&self, level: u8, out: &mut TextStyleProps) {
        if let Some(ref def) = self.def_p_pr {
            out.apply_override(def);
        }
        let idx = usize::from(level.min(8));
        if let Some(ref lvl) = self.levels[idx] {
            out.apply_override(lvl);
        }
    }
}

/// Placeholder template parsed from a `slideMaster` or `slideLayout`.
#[derive(Debug, Clone, PartialEq)]
pub struct PlaceholderTemplate {
    pub key: PlaceholderKey,
    pub xfrm: Option<XfrmEmu>,
    pub lst_style: ListStyleLevels,
    pub fill: Option<FillSpec>,
    pub stroke: Option<StrokeSpec>,
    pub default_text: TextStyleProps,
}

/// Parsed style and template information from `ppt/slideMasters/slideMaster*.xml`.
#[derive(Debug, Clone)]
pub struct SlideMasterStyle {
    pub part_path: String,
    pub theme: ThemeStyle,
    pub clr_map: ColorMap,
    pub title_style: ListStyleLevels,
    pub body_style: ListStyleLevels,
    pub other_style: ListStyleLevels,
    pub background: Option<SlideBackground>,
    pub placeholders: Vec<PlaceholderTemplate>,
}

impl SlideMasterStyle {
    /// Finds the best matching placeholder template on the master using OOXML matching semantics
    /// (`(type, idx)` -> `type` with `ctrTitle`->`title`/`subTitle`->`body` -> `idx`).
    #[must_use]
    pub fn find_placeholder(&self, key: &PlaceholderKey) -> Option<&PlaceholderTemplate> {
        find_matching_placeholder(&self.placeholders, key)
    }
}

/// Parsed style and template information from `ppt/slideLayouts/slideLayout*.xml`.
#[derive(Debug, Clone)]
pub struct SlideLayoutStyle {
    pub part_path: String,
    pub master_path: Option<String>,
    pub show_master_sp: bool,
    pub clr_map_ovr: Option<ColorMap>,
    pub background: Option<SlideBackground>,
    pub placeholders: Vec<PlaceholderTemplate>,
}

impl SlideLayoutStyle {
    /// Finds the best matching placeholder template on the layout.
    #[must_use]
    pub fn find_placeholder(&self, key: &PlaceholderKey) -> Option<&PlaceholderTemplate> {
        find_matching_placeholder(&self.placeholders, key)
    }
}

/// Fully resolved text run visual properties after cascading inheritance and 3-tier font
/// resolution.
#[derive(Debug, Clone, PartialEq)]
pub struct ResolvedRunVisual {
    pub requested_font: String,
    pub resolved_font: String,
    pub width_scale: f32,
    pub font_size_pt: f64,
    pub weight: u16,
    pub italic: bool,
    pub color: ColorRgba,
}

/// Input bundle for [`SlideStyleContext::resolve_text_props`].
pub struct TextResolveQuery<'a> {
    pub placeholder: Option<&'a PlaceholderKey>,
    pub shape_font_color: Option<ColorRgba>,
    pub shape_lst_style: &'a ListStyleLevels,
    pub p_pr: &'a TextStyleProps,
    pub r_pr: &'a TextStyleProps,
    pub level: u8,
}

/// Cascading style resolver combining `theme`, `presentation defaultTextStyle`, `slideMaster`,
/// and `slideLayout` for a single slide.
pub struct SlideStyleContext<'a> {
    pub theme: &'a ThemeStyle,
    pub clr_map: &'a ColorMap,
    pub presentation_default: Option<&'a ListStyleLevels>,
    pub master: Option<&'a SlideMasterStyle>,
    pub layout: Option<&'a SlideLayoutStyle>,
}

impl<'a> SlideStyleContext<'a> {
    /// Resolves a placeholder's inherited transform (`layout` -> `master`).
    #[must_use]
    pub fn resolve_placeholder_xfrm(&self, key: &PlaceholderKey) -> Option<XfrmEmu> {
        if let Some(layout) = self.layout {
            if let Some(ph) = layout.find_placeholder(key) {
                if ph.xfrm.is_some_and(XfrmEmu::has_extent) {
                    return ph.xfrm;
                }
            }
        }
        if let Some(master) = self.master {
            if let Some(ph) = master.find_placeholder(key) {
                if ph.xfrm.is_some_and(XfrmEmu::has_extent) {
                    return ph.xfrm;
                }
            }
        }
        None
    }

    /// Resolves a placeholder's inherited fill (`layout` -> `master`).
    #[must_use]
    pub fn resolve_placeholder_fill(&self, key: &PlaceholderKey) -> Option<FillSpec> {
        if let Some(layout) = self.layout {
            if let Some(ph) = layout.find_placeholder(key) {
                if let Some(ref f) = ph.fill {
                    return Some(f.clone());
                }
            }
        }
        if let Some(master) = self.master {
            if let Some(ph) = master.find_placeholder(key) {
                if let Some(ref f) = ph.fill {
                    return Some(f.clone());
                }
            }
        }
        None
    }

    /// Resolves a placeholder's inherited stroke (`layout` -> `master`).
    #[must_use]
    pub fn resolve_placeholder_stroke(&self, key: &PlaceholderKey) -> Option<StrokeSpec> {
        if let Some(layout) = self.layout {
            if let Some(ph) = layout.find_placeholder(key) {
                if ph.stroke.is_some() {
                    return ph.stroke;
                }
            }
        }
        if let Some(master) = self.master {
            if let Some(ph) = master.find_placeholder(key) {
                if ph.stroke.is_some() {
                    return ph.stroke;
                }
            }
        }
        None
    }

    /// Resolves effective slide background (`slide` -> `layout` -> `master`).
    #[must_use]
    pub fn resolve_background(&self, slide_bg: Option<SlideBackground>) -> Option<SlideBackground> {
        slide_bg
            .or_else(|| self.layout.and_then(|l| l.background.clone()))
            .or_else(|| self.master.and_then(|m| m.background.clone()))
    }

    /// Computes cascading [`TextStyleProps`] for a paragraph at `level` inside a shape with
    /// optional `placeholder`, shape-level `lst_style`, shape-level `p:style` font ref color,
    /// paragraph `p_pr`, and run `r_pr`.
    #[must_use]
    pub fn resolve_text_props(&self, query: &TextResolveQuery<'_>) -> TextStyleProps {
        let placeholder = query.placeholder;
        let shape_font_color = query.shape_font_color;
        let shape_lst_style = query.shape_lst_style;
        let p_pr = query.p_pr;
        let r_pr = query.r_pr;
        let level = query.level;
        let is_title = placeholder.is_some_and(PlaceholderKey::is_title);
        let is_body = placeholder.is_some_and(PlaceholderKey::is_body);
        let is_hf = placeholder.is_some_and(PlaceholderKey::is_header_footer);

        // 1. Base defaults derived from theme.
        let mut props = TextStyleProps {
            font_latin: Some(if is_title {
                "+mj-lt".to_string()
            } else {
                "+mn-lt".to_string()
            }),
            font_ea: Some(if is_title {
                "+mj-ea".to_string()
            } else {
                "+mn-ea".to_string()
            }),
            font_size_pt: Some(if is_title {
                36.0
            } else if is_hf {
                12.0
            } else {
                18.0
            }),
            bold: Some(false),
            italic: Some(false),
            color: Some(
                self.theme
                    .colors
                    .get_slot(self.clr_map.resolve("tx1"))
                    .unwrap_or(ColorRgba::BLACK),
            ),
            align: Some(TextAlign::Left),
            bullet: None,
        };

        // 2. Presentation defaultTextStyle.
        if let Some(pres_def) = self.presentation_default {
            pres_def.apply_level(level, &mut props);
        }

        // 3. SlideMaster `p:txStyles` (titleStyle / bodyStyle / otherStyle) + master placeholder.
        if let Some(master) = self.master {
            if is_title {
                master.title_style.apply_level(level, &mut props);
            } else if is_body {
                master.body_style.apply_level(level, &mut props);
            } else {
                master.other_style.apply_level(level, &mut props);
            }
            if let Some(key) = placeholder {
                if let Some(ph) = master.find_placeholder(key) {
                    props.apply_override(&ph.default_text);
                    ph.lst_style.apply_level(level, &mut props);
                }
            }
        }

        // 4. SlideLayout placeholder style.
        if let (Some(layout), Some(key)) = (self.layout, placeholder) {
            if let Some(ph) = layout.find_placeholder(key) {
                props.apply_override(&ph.default_text);
                ph.lst_style.apply_level(level, &mut props);
            }
        }

        // 5. Shape `p:style/a:fontRef` color, shape `a:lstStyle`, paragraph `a:pPr`, run `a:rPr`.
        if let Some(color) = shape_font_color {
            props.color = Some(color);
        }
        shape_lst_style.apply_level(level, &mut props);
        props.apply_override(p_pr);
        props.apply_override(r_pr);
        props
    }

    /// Selects the requested font family for a run based on script (Hangul/CJK vs Latin) and
    /// expands theme font references (`+mj-lt`, `+mn-ea`, etc.).
    #[must_use]
    pub fn pick_requested_font(&self, props: &TextStyleProps, text: &str) -> String {
        let needs_ea = text
            .chars()
            .any(|c| is_hangul(c) || is_kana(c) || is_cjk_ideograph(c));
        let raw = if needs_ea {
            props
                .font_ea
                .as_deref()
                .filter(|s| !s.is_empty())
                .or_else(|| props.font_latin.as_deref().filter(|s| !s.is_empty()))
                .unwrap_or("+mn-ea")
        } else {
            props
                .font_latin
                .as_deref()
                .filter(|s| !s.is_empty())
                .or_else(|| props.font_ea.as_deref().filter(|s| !s.is_empty()))
                .unwrap_or("+mn-lt")
        };
        let expanded = self.theme.fonts.expand_typeface(raw, text);
        if expanded.trim().is_empty() {
            self.theme.fonts.minor.pick_for_text(text, "Calibri")
        } else {
            expanded
        }
    }
}

/// Resolves a requested font family through [`FontResolver`] and records any substitution badge.
pub fn resolve_run_font<P: InstalledFontProvider>(
    resolver: &FontResolver<P>,
    requested_font: &str,
    font_size_pt: f64,
    weight: u16,
    italic: bool,
    color: ColorRgba,
    badges: &mut Vec<FontSubstitutionBadge>,
) -> ResolvedRunVisual {
    let resolved = resolver.resolve_and_record(requested_font, badges);
    ResolvedRunVisual {
        requested_font: resolved.requested,
        resolved_font: resolved.resolved,
        width_scale: resolved.width_scale,
        font_size_pt: font_size_pt.clamp(1.0, 400.0),
        weight,
        italic,
        color,
    }
}

/// Matches a placeholder key against a candidate list using OOXML placeholder inheritance rules.
fn find_matching_placeholder<'a>(
    candidates: &'a [PlaceholderTemplate],
    key: &PlaceholderKey,
) -> Option<&'a PlaceholderTemplate> {
    // 1. Exact (type, idx) match when both are present.
    if key.ph_type.is_some() && key.idx.is_some() {
        if let Some(hit) = candidates
            .iter()
            .find(|c| c.key.ph_type == key.ph_type && c.key.idx == key.idx)
        {
            return Some(hit);
        }
    }
    // 2. Exact `idx` match when `type` is omitted on the slide placeholder (common for content
    // placeholders like `<p:ph idx="1"/>`).
    if let Some(idx) = key.idx {
        if key.ph_type.is_none() {
            if let Some(hit) = candidates.iter().find(|c| c.key.idx == Some(idx)) {
                return Some(hit);
            }
        }
    }
    // 3. Exact `type` match (critical for master footers where slide `idx="11"` matches master
    // `type="ftr" idx="3"` as in `pptx-09`).
    if let Some(ref ty) = key.ph_type {
        if let Some(hit) = candidates
            .iter()
            .find(|c| c.key.ph_type.as_deref() == Some(ty.as_str()))
        {
            return Some(hit);
        }
        // 4. Canonical OOXML fallback: `ctrTitle` -> `title`, `subTitle` -> `body`.
        let fallback_ty = match ty.as_str() {
            "ctrTitle" => Some("title"),
            "subTitle" | "obj" => Some("body"),
            _ => None,
        };
        if let Some(fb) = fallback_ty {
            if let Some(hit) = candidates
                .iter()
                .find(|c| c.key.ph_type.as_deref() == Some(fb))
            {
                return Some(hit);
            }
        }
    }
    // 5. Fallback `idx` match.
    if let Some(idx) = key.idx {
        if let Some(hit) = candidates.iter().find(|c| c.key.idx == Some(idx)) {
            return Some(hit);
        }
    }
    None
}

/// Parses `ppt/theme/theme*.xml` into a [`ThemeStyle`].
pub(crate) fn parse_theme_xml(
    xml: &str,
    limits: &OssSlideLimits,
) -> Result<ThemeStyle, ConsorsOfficeError> {
    let root = parse_xml_tree(xml, limits)?;
    let name = root.attr("name").unwrap_or("Office Theme").to_string();
    let mut colors = ThemeColorScheme::default();
    let mut fonts = ThemeFontScheme::default();

    if let Some(theme_el) = root.child("themeElements") {
        if let Some(clr_scheme) = theme_el.child("clrScheme") {
            for slot_node in &clr_scheme.children {
                if let Some(color) = parse_theme_slot_color(slot_node) {
                    match slot_node.local.as_str() {
                        "dk1" => colors.dk1 = color,
                        "lt1" => colors.lt1 = color,
                        "dk2" => colors.dk2 = color,
                        "lt2" => colors.lt2 = color,
                        "accent1" => colors.accent1 = color,
                        "accent2" => colors.accent2 = color,
                        "accent3" => colors.accent3 = color,
                        "accent4" => colors.accent4 = color,
                        "accent5" => colors.accent5 = color,
                        "accent6" => colors.accent6 = color,
                        "hlink" => colors.hlink = color,
                        "folHlink" => colors.fol_hlink = color,
                        _ => {}
                    }
                }
            }
        }
        if let Some(font_scheme) = theme_el.child("fontScheme") {
            if let Some(major) = font_scheme.child("majorFont") {
                fonts.major = parse_font_group(major);
            }
            if let Some(minor) = font_scheme.child("minorFont") {
                fonts.minor = parse_font_group(minor);
            }
        }
    }

    Ok(ThemeStyle {
        name,
        colors,
        fonts,
    })
}

fn parse_theme_slot_color(slot_node: &XmlNode) -> Option<ColorRgba> {
    if let Some(srgb) = slot_node.child("srgbClr") {
        let base = srgb.attr("val").and_then(parse_hex_rgb)?;
        return Some(apply_node_color_transforms(base, srgb));
    }
    if let Some(sys) = slot_node.child("sysClr") {
        let base = sys
            .attr("lastClr")
            .and_then(parse_hex_rgb)
            .or_else(|| sys.attr("val").and_then(parse_sys_color_name))?;
        return Some(apply_node_color_transforms(base, sys));
    }
    None
}

fn parse_font_group(node: &XmlNode) -> FontGroup {
    let mut group = FontGroup::default();
    for child in &node.children {
        let Some(tf) = child
            .attr("typeface")
            .map(str::trim)
            .filter(|s| !s.is_empty())
        else {
            continue;
        };
        match child.local.as_str() {
            "latin" => group.latin = Some(tf.to_string()),
            "ea" => group.ea = Some(tf.to_string()),
            "cs" => group.cs = Some(tf.to_string()),
            "font" => match child.attr("script") {
                Some("Hang") => group.hang = Some(tf.to_string()),
                Some("Jpan") => group.jpan = Some(tf.to_string()),
                Some("Hans") => group.hans = Some(tf.to_string()),
                Some("Hant") => group.hant = Some(tf.to_string()),
                _ => {}
            },
            _ => {}
        }
    }
    group
}

/// Parses `<p:clrMap>` attributes into a [`ColorMap`].
pub(crate) fn parse_clr_map(node: &XmlNode) -> ColorMap {
    let mut clr_map = ColorMap::default();
    for (k, v) in &node.attrs {
        let key = local_name(k);
        if matches!(
            key,
            "bg1"
                | "tx1"
                | "bg2"
                | "tx2"
                | "accent1"
                | "accent2"
                | "accent3"
                | "accent4"
                | "accent5"
                | "accent6"
                | "hlink"
                | "folHlink"
        ) {
            clr_map.map.insert(key.to_string(), v.clone());
        }
    }
    clr_map
}

/// Parses `<p:clrMapOvr><a:overrideClrMapping .../></p:clrMapOvr>` if present.
pub(crate) fn parse_clr_map_override(root: &XmlNode) -> Option<ColorMap> {
    let ovr = root.child("clrMapOvr")?;
    let override_map = ovr.child("overrideClrMapping")?;
    Some(parse_clr_map(override_map))
}

/// Parses `<a:xfrm>` (or `<p:xfrm>`) into [`XfrmEmu`].
pub(crate) fn parse_xfrm(node: &XmlNode) -> XfrmEmu {
    let mut xfrm = XfrmEmu::default();
    if let Some(rot) = node.attr("rot").and_then(|v| v.parse::<i64>().ok()) {
        xfrm.rot_deg = rot as f64 / 60_000.0;
    }
    if let Some(off) = node.child("off") {
        xfrm.x = off
            .attr("x")
            .and_then(|v| v.parse::<i64>().ok())
            .unwrap_or(0);
        xfrm.y = off
            .attr("y")
            .and_then(|v| v.parse::<i64>().ok())
            .unwrap_or(0);
    }
    if let Some(ext) = node.child("ext") {
        xfrm.cx = ext
            .attr("cx")
            .and_then(|v| v.parse::<i64>().ok())
            .unwrap_or(0);
        xfrm.cy = ext
            .attr("cy")
            .and_then(|v| v.parse::<i64>().ok())
            .unwrap_or(0);
    }
    if let Some(ch_off) = node.child("chOff") {
        xfrm.ch_x = ch_off.attr("x").and_then(|v| v.parse::<i64>().ok());
        xfrm.ch_y = ch_off.attr("y").and_then(|v| v.parse::<i64>().ok());
    }
    if let Some(ch_ext) = node.child("chExt") {
        xfrm.ch_cx = ch_ext.attr("cx").and_then(|v| v.parse::<i64>().ok());
        xfrm.ch_cy = ch_ext.attr("cy").and_then(|v| v.parse::<i64>().ok());
    }
    xfrm
}

/// Parses a DrawingML color child (`a:srgbClr`, `a:schemeClr`, `a:sysClr`, `a:prstClr`) inside
/// `container`.
pub(crate) fn parse_color_from_container(
    container: &XmlNode,
    theme: &ThemeStyle,
    clr_map: &ColorMap,
) -> Option<ColorRgba> {
    if let Some(srgb) = container.child("srgbClr") {
        let base = srgb.attr("val").and_then(parse_hex_rgb)?;
        return Some(apply_node_color_transforms(base, srgb));
    }
    if let Some(scheme) = container.child("schemeClr") {
        let val = scheme.attr("val")?;
        let mapped = clr_map.resolve(val);
        let base = theme
            .colors
            .get_slot(mapped)
            .or_else(|| theme.colors.get_slot(val))
            .unwrap_or(ColorRgba::BLACK);
        return Some(apply_node_color_transforms(base, scheme));
    }
    if let Some(sys) = container.child("sysClr") {
        let base = sys
            .attr("lastClr")
            .and_then(parse_hex_rgb)
            .or_else(|| sys.attr("val").and_then(parse_sys_color_name))?;
        return Some(apply_node_color_transforms(base, sys));
    }
    if let Some(prst) = container.child("prstClr") {
        let base = prst.attr("val").and_then(parse_preset_color)?;
        return Some(apply_node_color_transforms(base, prst));
    }
    None
}

/// Parses a fill specification (`noFill`, `solidFill`, `gradFill`, `blipFill`) from `container`.
pub(crate) fn parse_fill_from_container(
    container: &XmlNode,
    theme: &ThemeStyle,
    clr_map: &ColorMap,
    resolve_blip: &dyn Fn(&str) -> Option<String>,
) -> Option<FillSpec> {
    if container.child("noFill").is_some() {
        return Some(FillSpec::None);
    }
    if let Some(solid) = container.child("solidFill") {
        if let Some(color) = parse_color_from_container(solid, theme, clr_map) {
            return Some(FillSpec::Solid { color });
        }
    }
    if let Some(grad) = container.child("gradFill") {
        let angle_deg = grad
            .child("lin")
            .and_then(|lin| lin.attr("ang"))
            .and_then(|v| v.parse::<i64>().ok())
            .map_or(0.0, |a| a as f64 / 60_000.0);
        let mut stops = Vec::new();
        if let Some(gs_lst) = grad.child("gsLst") {
            for gs in gs_lst.children_named("gs") {
                let pos = gs
                    .attr("pos")
                    .and_then(|v| v.parse::<f32>().ok())
                    .map_or(0.0, |p| (p / 100_000.0).clamp(0.0, 1.0));
                if let Some(color) = parse_color_from_container(gs, theme, clr_map) {
                    stops.push((pos, color));
                }
            }
        }
        stops.sort_by(|a, b| a.0.total_cmp(&b.0));
        if !stops.is_empty() {
            return Some(FillSpec::LinearGradient { angle_deg, stops });
        }
    }
    if let Some(blip_fill) = container.child("blipFill") {
        if let Some(blip) = blip_fill.child("blip") {
            if let Some(r_id) = blip.attr("r:embed").or_else(|| blip.attr("embed")) {
                if let Some(res_id) = resolve_blip(r_id) {
                    return Some(FillSpec::PictureRef {
                        resource_id: res_id,
                    });
                }
            }
        }
    }
    None
}

/// Parses `<a:ln>` stroke specification.
pub(crate) fn parse_stroke_from_ln(
    ln: &XmlNode,
    theme: &ThemeStyle,
    clr_map: &ColorMap,
) -> Option<StrokeSpec> {
    if ln.child("noFill").is_some() {
        return None;
    }
    let width_pt = ln
        .attr("w")
        .and_then(|v| v.parse::<i64>().ok())
        .map_or(0.75, |w| (w as f64 / EMU_PER_PT).max(0.25));
    let color = ln
        .child("solidFill")
        .and_then(|sf| parse_color_from_container(sf, theme, clr_map))?;
    Some(StrokeSpec { color, width_pt })
}

/// Parses slide/layout/master `<p:bg>` background into [`SlideBackground`].
pub(crate) fn parse_background(
    c_sld: &XmlNode,
    theme: &ThemeStyle,
    clr_map: &ColorMap,
) -> Option<SlideBackground> {
    let bg = c_sld.child("bg")?;
    if let Some(bg_pr) = bg.child("bgPr") {
        let noop = |_: &str| None;
        return match parse_fill_from_container(bg_pr, theme, clr_map, &noop) {
            Some(FillSpec::Solid { color }) => Some(SlideBackground::Solid { color }),
            Some(FillSpec::LinearGradient { angle_deg, stops }) => {
                Some(SlideBackground::LinearGradient { angle_deg, stops })
            }
            _ => None,
        };
    }
    if let Some(bg_ref) = bg.child("bgRef") {
        if let Some(color) = parse_color_from_container(bg_ref, theme, clr_map) {
            return Some(SlideBackground::Solid { color });
        }
    }
    None
}

/// Parses `<a:lstStyle>`, `<p:titleStyle>`, `<p:bodyStyle>`, `<p:otherStyle>`, or
/// `<p:defaultTextStyle>`.
pub(crate) fn parse_list_style(
    node: &XmlNode,
    theme: &ThemeStyle,
    clr_map: &ColorMap,
) -> ListStyleLevels {
    let mut out = ListStyleLevels::default();
    if let Some(def) = node.child("defPPr") {
        out.def_p_pr = Some(parse_p_pr(def, theme, clr_map));
    }
    const LEVEL_TAGS: [&str; 9] = [
        "lvl1pPr", "lvl2pPr", "lvl3pPr", "lvl4pPr", "lvl5pPr", "lvl6pPr", "lvl7pPr", "lvl8pPr",
        "lvl9pPr",
    ];
    for (idx, tag) in LEVEL_TAGS.iter().enumerate() {
        if let Some(lvl_node) = node.child(tag) {
            out.levels[idx] = Some(parse_p_pr(lvl_node, theme, clr_map));
        }
    }
    out
}

/// Parses `<a:pPr>` (or `<a:lvlNpPr>` / `<a:defPPr>`) into [`TextStyleProps`].
pub(crate) fn parse_p_pr(node: &XmlNode, theme: &ThemeStyle, clr_map: &ColorMap) -> TextStyleProps {
    let mut props = TextStyleProps::default();
    if let Some(algn) = node.attr("algn") {
        props.align = Some(match algn {
            "ctr" => TextAlign::Center,
            "r" => TextAlign::Right,
            "just" | "justLow" | "dist" => TextAlign::Justify,
            _ => TextAlign::Left,
        });
    }
    if node.child("buNone").is_some() {
        props.bullet = Some(BulletSpec::None);
    } else if let Some(bu_char) = node.child("buChar") {
        if let Some(ch) = bu_char.attr("char") {
            props.bullet = Some(BulletSpec::Char { ch: ch.to_string() });
        }
    } else if let Some(bu_auto) = node.child("buAutoNum") {
        let scheme = bu_auto.attr("type").unwrap_or("arabicPeriod").to_string();
        props.bullet = Some(BulletSpec::AutoNum { scheme });
    }
    if let Some(def_r_pr) = node.child("defRPr") {
        let r_props = parse_r_pr(def_r_pr, theme, clr_map);
        props.apply_override(&r_props);
    }
    props
}

/// Parses `<a:rPr>` or `<a:defRPr>` into [`TextStyleProps`].
pub(crate) fn parse_r_pr(node: &XmlNode, theme: &ThemeStyle, clr_map: &ColorMap) -> TextStyleProps {
    let mut props = TextStyleProps::default();
    if let Some(sz) = node.attr("sz").and_then(|v| v.parse::<f64>().ok()) {
        if sz > 0.0 {
            props.font_size_pt = Some(sz / 100.0);
        }
    }
    if let Some(b) = node.attr("b") {
        props.bold = Some(b == "1" || b.eq_ignore_ascii_case("true"));
    }
    if let Some(i) = node.attr("i") {
        props.italic = Some(i == "1" || i.eq_ignore_ascii_case("true"));
    }
    if let Some(solid) = node.child("solidFill") {
        props.color = parse_color_from_container(solid, theme, clr_map);
    }
    if let Some(latin) = node.child("latin") {
        if let Some(tf) = latin
            .attr("typeface")
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            props.font_latin = Some(tf.to_string());
        }
    }
    if let Some(ea) = node.child("ea") {
        if let Some(tf) = ea.attr("typeface").map(str::trim).filter(|s| !s.is_empty()) {
            props.font_ea = Some(tf.to_string());
        }
    }
    props
}

/// Extracts `<p:ph type="..." idx="..."/>` from a shape's `<p:nvSpPr><p:nvPr>`.
pub(crate) fn parse_placeholder_key(sp_node: &XmlNode) -> Option<PlaceholderKey> {
    let nv = sp_node.child("nvSpPr")?;
    let nv_pr = nv.child("nvPr")?;
    let ph = nv_pr.child("ph")?;
    let ph_type = ph.attr("type").map(str::to_string);
    let idx = ph.attr("idx").and_then(|v| v.parse::<u32>().ok());
    Some(PlaceholderKey { ph_type, idx })
}

/// Parses a `slideMaster*.xml` into a [`SlideMasterStyle`].
pub(crate) fn parse_slide_master_style(
    part_path: &str,
    root: &XmlNode,
    theme: ThemeStyle,
) -> SlideMasterStyle {
    let clr_map = root.child("clrMap").map(parse_clr_map).unwrap_or_default();

    let (title_style, body_style, other_style) = if let Some(tx_styles) = root.child("txStyles") {
        (
            tx_styles
                .child("titleStyle")
                .map(|n| parse_list_style(n, &theme, &clr_map))
                .unwrap_or_default(),
            tx_styles
                .child("bodyStyle")
                .map(|n| parse_list_style(n, &theme, &clr_map))
                .unwrap_or_default(),
            tx_styles
                .child("otherStyle")
                .map(|n| parse_list_style(n, &theme, &clr_map))
                .unwrap_or_default(),
        )
    } else {
        (
            ListStyleLevels::default(),
            ListStyleLevels::default(),
            ListStyleLevels::default(),
        )
    };

    let background = root
        .child("cSld")
        .and_then(|c| parse_background(c, &theme, &clr_map));

    let placeholders = root
        .child("cSld")
        .and_then(|c| c.child("spTree"))
        .map(|tree| parse_placeholder_templates(tree, &theme, &clr_map))
        .unwrap_or_default();

    SlideMasterStyle {
        part_path: part_path.to_string(),
        theme,
        clr_map,
        title_style,
        body_style,
        other_style,
        background,
        placeholders,
    }
}

/// Parses a `slideLayout*.xml` into a [`SlideLayoutStyle`].
pub(crate) fn parse_slide_layout_style(
    part_path: &str,
    root: &XmlNode,
    master_path: Option<String>,
    theme: &ThemeStyle,
    master_clr_map: &ColorMap,
) -> SlideLayoutStyle {
    let show_master_sp = root
        .attr("showMasterSp")
        .is_none_or(|v| v != "0" && !v.eq_ignore_ascii_case("false"));
    let clr_map_ovr = parse_clr_map_override(root);
    let active_map = clr_map_ovr.as_ref().unwrap_or(master_clr_map);
    let background = root
        .child("cSld")
        .and_then(|c| parse_background(c, theme, active_map));
    let placeholders = root
        .child("cSld")
        .and_then(|c| c.child("spTree"))
        .map(|tree| parse_placeholder_templates(tree, theme, active_map))
        .unwrap_or_default();

    SlideLayoutStyle {
        part_path: part_path.to_string(),
        master_path,
        show_master_sp,
        clr_map_ovr,
        background,
        placeholders,
    }
}

fn parse_placeholder_templates(
    sp_tree: &XmlNode,
    theme: &ThemeStyle,
    clr_map: &ColorMap,
) -> Vec<PlaceholderTemplate> {
    let mut templates = Vec::new();
    let noop = |_: &str| None;
    for sp in sp_tree.children_named("sp") {
        let Some(key) = parse_placeholder_key(sp) else {
            continue;
        };
        let sp_pr = sp.child("spPr");
        let xfrm = sp_pr.and_then(|n| n.child("xfrm")).map(parse_xfrm);
        let fill = sp_pr.and_then(|n| parse_fill_from_container(n, theme, clr_map, &noop));
        let stroke = sp_pr
            .and_then(|n| n.child("ln"))
            .and_then(|ln| parse_stroke_from_ln(ln, theme, clr_map));
        let lst_style = sp
            .child("txBody")
            .and_then(|tb| tb.child("lstStyle"))
            .map(|ls| parse_list_style(ls, theme, clr_map))
            .unwrap_or_default();
        let default_text = sp
            .child("txBody")
            .and_then(|tb| tb.child("p"))
            .and_then(|p| p.child("pPr"))
            .map(|ppr| parse_p_pr(ppr, theme, clr_map))
            .unwrap_or_default();
        templates.push(PlaceholderTemplate {
            key,
            xfrm,
            lst_style,
            fill,
            stroke,
            default_text,
        });
    }
    templates
}

/// Parses a 6-character hex RGB string (`"1D4ED8"`).
pub(crate) fn parse_hex_rgb(hex: &str) -> Option<ColorRgba> {
    let trimmed = hex.trim().trim_start_matches('#');
    if trimmed.len() != 6 {
        return None;
    }
    let r = u8::from_str_radix(&trimmed[0..2], 16).ok()?;
    let g = u8::from_str_radix(&trimmed[2..4], 16).ok()?;
    let b = u8::from_str_radix(&trimmed[4..6], 16).ok()?;
    Some(ColorRgba::rgb(r, g, b))
}

fn parse_sys_color_name(val: &str) -> Option<ColorRgba> {
    match val {
        "windowText" => Some(ColorRgba::BLACK),
        "window" => Some(ColorRgba::WHITE),
        _ => Some(ColorRgba::BLACK),
    }
}

fn parse_preset_color(val: &str) -> Option<ColorRgba> {
    match val.to_ascii_lowercase().as_str() {
        "black" => Some(ColorRgba::BLACK),
        "white" => Some(ColorRgba::WHITE),
        "red" => Some(ColorRgba::rgb(255, 0, 0)),
        "green" => Some(ColorRgba::rgb(0, 128, 0)),
        "blue" => Some(ColorRgba::rgb(0, 0, 255)),
        "gray" | "grey" => Some(ColorRgba::rgb(128, 128, 128)),
        "yellow" => Some(ColorRgba::rgb(255, 255, 0)),
        "navy" => Some(ColorRgba::rgb(0, 0, 128)),
        "silver" => Some(ColorRgba::rgb(192, 192, 192)),
        _ => None,
    }
}

/// Applies OOXML DrawingML color transforms (`lumMod`, `lumOff`, `tint`, `shade`, `alpha`).
fn apply_node_color_transforms(base: ColorRgba, node: &XmlNode) -> ColorRgba {
    let mut r = f64::from(base.r) / 255.0;
    let mut g = f64::from(base.g) / 255.0;
    let mut b = f64::from(base.b) / 255.0;
    let mut a = f64::from(base.a) / 255.0;

    for child in &node.children {
        let Some(val) = child.attr("val").and_then(|v| v.parse::<f64>().ok()) else {
            continue;
        };
        let f = val / 100_000.0;
        match child.local.as_str() {
            "alpha" => a = (a * f).clamp(0.0, 1.0),
            "tint" => {
                r = (r * f + (1.0 - f)).clamp(0.0, 1.0);
                g = (g * f + (1.0 - f)).clamp(0.0, 1.0);
                b = (b * f + (1.0 - f)).clamp(0.0, 1.0);
            }
            "shade" => {
                r = (r * f).clamp(0.0, 1.0);
                g = (g * f).clamp(0.0, 1.0);
                b = (b * f).clamp(0.0, 1.0);
            }
            "lumMod" => {
                let (h, s, l) = rgb_to_hsl(r, g, b);
                let (nr, ng, nb) = hsl_to_rgb(h, s, (l * f).clamp(0.0, 1.0));
                r = nr;
                g = ng;
                b = nb;
            }
            "lumOff" => {
                let (h, s, l) = rgb_to_hsl(r, g, b);
                let (nr, ng, nb) = hsl_to_rgb(h, s, (l + f).clamp(0.0, 1.0));
                r = nr;
                g = ng;
                b = nb;
            }
            _ => {}
        }
    }

    ColorRgba::rgba(
        (r * 255.0).round().clamp(0.0, 255.0) as u8,
        (g * 255.0).round().clamp(0.0, 255.0) as u8,
        (b * 255.0).round().clamp(0.0, 255.0) as u8,
        (a * 255.0).round().clamp(0.0, 255.0) as u8,
    )
}

fn rgb_to_hsl(r: f64, g: f64, b: f64) -> (f64, f64, f64) {
    let max = r.max(g).max(b);
    let min = r.min(g).min(b);
    let l = (max + min) * 0.5;
    if (max - min).abs() < f64::EPSILON {
        return (0.0, 0.0, l);
    }
    let d = max - min;
    let s = if l > 0.5 {
        d / (2.0 - max - min)
    } else {
        d / (max + min)
    };
    let mut h = if (max - r).abs() < f64::EPSILON {
        (g - b) / d + if g < b { 6.0 } else { 0.0 }
    } else if (max - g).abs() < f64::EPSILON {
        (b - r) / d + 2.0
    } else {
        (r - g) / d + 4.0
    };
    h /= 6.0;
    (h, s, l)
}

fn hsl_to_rgb(h: f64, s: f64, l: f64) -> (f64, f64, f64) {
    if s <= f64::EPSILON {
        return (l, l, l);
    }
    let q = if l < 0.5 {
        l * (1.0 + s)
    } else {
        l + s - l * s
    };
    let p = 2.0 * l - q;
    let hue_to_rgb = |mut t: f64| {
        if t < 0.0 {
            t += 1.0;
        }
        if t > 1.0 {
            t -= 1.0;
        }
        if t < 1.0 / 6.0 {
            p + (q - p) * 6.0 * t
        } else if t < 0.5 {
            q
        } else if t < 2.0 / 3.0 {
            p + (q - p) * (2.0 / 3.0 - t) * 6.0
        } else {
            p
        }
    };
    (
        hue_to_rgb(h + 1.0 / 3.0),
        hue_to_rgb(h),
        hue_to_rgb(h - 1.0 / 3.0),
    )
}

#[inline]
fn is_hangul(ch: char) -> bool {
    matches!(
        ch as u32,
        0x1100..=0x11FF | 0x3130..=0x318F | 0xAC00..=0xD7AF
    )
}

#[inline]
fn is_kana(ch: char) -> bool {
    matches!(ch as u32, 0x3040..=0x30FF | 0x31F0..=0x31FF)
}

#[inline]
fn is_cjk_ideograph(ch: char) -> bool {
    matches!(ch as u32, 0x4E00..=0x9FFF | 0x3400..=0x4DBF)
}
