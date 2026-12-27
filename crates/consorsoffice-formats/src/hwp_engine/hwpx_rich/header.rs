//! HWPX `Contents/header.xml` parser (`hh:font`, `hh:charPr`, `hh:paraPr`, `hh:style`,
//! `hh:numberings`, `hh:borderFills`).

use std::borrow::Cow;
use std::collections::HashMap;

use super::super::char_fx::HwpxLine;
use super::super::hwpx_parts::{
    DEFAULT_CHAR_HEIGHT, DEFAULT_FONT_FACE, DEFAULT_LINE_SPACING, HWPUNIT_PER_TWIP,
};
use super::table_style::BorderFillReader;
use crate::rich_char_spacing::{from_permille, MAX_SPACING_PERCENT};
use crate::rich_document::normalize_hex_color;
use crate::rich_list_writers::HwpxNumberingReader;
use crate::rich_notes::{
    RichRevision, RichRevisionKind, MAX_AUTHOR_BYTES, MAX_DATE_BYTES, MAX_REVISIONS_PER_DOCUMENT,
};
use crate::rich_table_style::{CellFill, TableCellBorders};
use crate::rich_word_blocks::{
    is_reserved_style_name, RichParaBorders, RichStyleDef, MAX_CUSTOM_STYLES,
};
use crate::rich_xml::{heading_level_from_name, CharFmt};
use crate::text_limits::truncate_utf8;
use crate::xml_stream::{attr, Attrs, XmlEvent, XmlReader};
use crate::{CharAdvanced, ConsorsOfficeError, RichAlignment, RichLineSpacing, RichScript, TextFx};

#[derive(Default, Clone)]
pub(super) struct ParaShape {
    pub(super) align: Option<String>,
    pub(super) heading_type: String,
    pub(super) heading_id_ref: u32,
    pub(super) heading_level: u8,
    pub(super) checked: bool,
    pub(super) left: u32,
    pub(super) right: u32,
    pub(super) intent: i32,
    /// Space before paragraph (`hc:prev`), HWPUNIT.
    pub(super) prev: u32,
    /// Space after paragraph (`hc:next`), HWPUNIT.
    pub(super) next: u32,
    /// `hh:lineSpacing` with its type.
    pub(super) line_spacing: Option<RichLineSpacing>,
    /// `hh:border/@borderFillIDRef`.
    pub(super) border_fill_id: Option<String>,
    /// `[left, right, top, bottom]` offsets of `hh:border`, in HWPUNIT.
    pub(super) border_offsets: [u32; 4],
}

#[derive(Default, Clone)]
pub(super) struct StyleInfo {
    pub(super) style_type: String,
    pub(super) name: String,
    pub(super) eng_name: String,
    pub(super) para_pr: String,
    pub(super) char_pr: String,
}

#[derive(Default)]
pub(super) struct Header {
    pub(super) fonts: HashMap<String, String>,
    pub(super) latin_fonts: HashMap<String, String>,
    pub(super) chars: HashMap<String, CharFmt>,
    pub(super) paras: HashMap<String, ParaShape>,
    pub(super) styles: HashMap<String, StyleInfo>,
    pub(super) style_order: Vec<String>,
    pub(super) border_fills: HashMap<String, (CellFill, TableCellBorders)>,
    pub(super) para_border_fills: HashMap<String, (Option<String>, RichParaBorders)>,
    pub(super) numberings: HwpxNumberingReader,
    /// `hh:trackChange` entries keyed by `id`: `(kind, date, author_id)`.
    pub(super) track_changes: HashMap<String, (RichRevisionKind, String, String)>,
    /// `hh:trackChangeAuthor` entries keyed by `id`: `name`.
    pub(super) track_change_authors: HashMap<String, String>,
}

/// Extracted non-built-in user paragraph styles from `Contents/header.xml`.
pub(super) struct ExtractedCustomStyles {
    pub(super) defs: Vec<RichStyleDef>,
    pub(super) defs_with_ids: Vec<(usize, RichStyleDef)>,
    pub(super) id_to_name: HashMap<String, String>,
}

impl Header {
    /// Resolves a `TcId` against `<hh:trackChanges>` + `<hh:trackChangeAuthors>`.
    pub(super) fn resolve_revision(
        &self,
        tc_id: &str,
        fallback_kind: Option<RichRevisionKind>,
    ) -> Option<RichRevision> {
        let numeric_id = tc_id
            .trim()
            .parse::<u32>()
            .ok()
            .filter(|&n| n > 0)
            .unwrap_or(1);
        if let Some((kind, date, author_id)) = self.track_changes.get(tc_id) {
            let author = self
                .track_change_authors
                .get(author_id)
                .cloned()
                .unwrap_or_default();
            return Some(RichRevision {
                id: numeric_id,
                kind: *kind,
                author,
                date: date.clone(),
            });
        }
        fallback_kind.map(|kind| RichRevision {
            id: numeric_id,
            kind,
            author: String::new(),
            date: String::new(),
        })
    }

    /// Extracts non-built-in user paragraph styles (`<hh:style>`) as `(style_id, RichStyleDef)`
    /// definitions together with an `id -> name` map for attaching `p.word.style_name` on paragraphs.
    pub(super) fn extract_custom_styles(&self) -> ExtractedCustomStyles {
        let mut defs = Vec::new();
        let mut defs_with_ids = Vec::new();
        let mut id_to_name = HashMap::new();
        let mut seen_names = std::collections::HashSet::new();
        let default_half_pt = u16::try_from(DEFAULT_CHAR_HEIGHT / 50).ok();
        let to_twips_u32 = |hu: u32| (hu > 0).then_some(hu / HWPUNIT_PER_TWIP);
        let to_twips_i32 = |hu: i32| (hu != 0).then_some(hu / HWPUNIT_PER_TWIP as i32);

        for id in &self.style_order {
            if defs.len() >= MAX_CUSTOM_STYLES {
                break;
            }
            if id == "0" {
                continue;
            }
            let Some(info) = self.styles.get(id) else {
                continue;
            };
            if !info.style_type.is_empty() && !info.style_type.eq_ignore_ascii_case("PARA") {
                continue;
            }
            let name = info.name.trim();
            if name.is_empty()
                || name == "바탕글"
                || is_reserved_style_name(name)
                || (!info.eng_name.is_empty() && is_reserved_style_name(&info.eng_name))
                || heading_level_from_name(name) > 0
                || heading_level_from_name(&info.eng_name) > 0
                || seen_names.contains(name)
            {
                continue;
            }
            let ch = self.chars.get(&info.char_pr);
            let pa = self.paras.get(&info.para_pr);
            let alignment = pa.and_then(|p| match p.align.as_deref() {
                Some("LEFT") => Some(RichAlignment::Left),
                Some("CENTER") => Some(RichAlignment::Center),
                Some("RIGHT") => Some(RichAlignment::Right),
                Some("JUSTIFY") => Some(RichAlignment::Justify),
                Some("DISTRIBUTE" | "DISTRIBUTE_SPACE") => Some(RichAlignment::Distribute),
                _ => None,
            });
            let def = RichStyleDef {
                name: name.to_string(),
                font: ch.and_then(|c| c.font.clone().or_else(|| c.font_east_asia.clone())),
                size_half_pt: ch
                    .and_then(|c| c.size_half_pt)
                    .filter(|s| Some(*s) != default_half_pt),
                bold: ch.is_some_and(|c| c.bold),
                italic: ch.is_some_and(|c| c.italic),
                underline: ch.is_some_and(|c| c.underline),
                color: ch.and_then(|c| c.color.clone()),
                alignment,
                left_indent_twips: pa.and_then(|p| to_twips_u32(p.left)),
                first_line_indent_twips: pa.and_then(|p| to_twips_i32(p.intent)),
                space_before_twips: pa.and_then(|p| to_twips_u32(p.prev)),
                space_after_twips: pa.and_then(|p| to_twips_u32(p.next)),
                line_spacing: pa
                    .and_then(|p| p.line_spacing)
                    .filter(|s| *s != DEFAULT_LINE_SPACING),
                ..RichStyleDef::default()
            };
            if let Some(valid) = def.checked() {
                seen_names.insert(valid.name.clone());
                id_to_name.insert(id.clone(), valid.name.clone());
                if let Ok(num_id) = id.trim().parse::<usize>() {
                    defs_with_ids.push((num_id, valid.clone()));
                }
                defs.push(valid);
            }
        }
        ExtractedCustomStyles {
            defs,
            defs_with_ids,
            id_to_name,
        }
    }
}

fn parse_line_spacing(attrs: &Attrs<'_>) -> Option<RichLineSpacing> {
    let raw: i64 = attr(attrs, "value")?.trim().parse().ok()?;
    let twips = raw / i64::from(HWPUNIT_PER_TWIP);
    match attr(attrs, "type").as_deref() {
        Some("PERCENT") => RichLineSpacing::multiple(raw),
        Some("FIXED") => RichLineSpacing::from_twips(RichLineSpacing::Exact, twips),
        Some("AT_LEAST") => RichLineSpacing::from_twips(RichLineSpacing::AtLeast, twips),
        Some("BETWEEN_LINES") if raw >= 0 => RichLineSpacing::between(twips),
        _ => None,
    }
}

fn char_fmt_from_attrs(attrs: &Attrs<'_>) -> CharFmt {
    let mut fx = TextFx::default();
    fx.read_hwpx_sym_mark(attr(attrs, "symMark").as_deref());
    CharFmt {
        size_half_pt: attr(attrs, "height")
            .as_deref()
            .and_then(|v| v.parse::<u32>().ok())
            .map(|v| v / 50)
            .and_then(|v| u16::try_from(v).ok())
            .filter(|v| *v > 0),
        color: attr(attrs, "textColor")
            .as_deref()
            .and_then(normalize_hex_color)
            .filter(|c| c != "000000"),
        highlight: attr(attrs, "shadeColor")
            .as_deref()
            .and_then(normalize_hex_color),
        advanced: CharAdvanced {
            kerning_half_pt: CharAdvanced::hwpx_kerning(attr(attrs, "useKerning").as_deref()),
            fx,
            ..CharAdvanced::default()
        },
        ..CharFmt::default()
    }
}

fn hangul_percent(attrs: &Attrs<'_>) -> Option<i64> {
    attr(attrs, "hangul").and_then(|v| v.trim().parse().ok())
}

#[derive(Default)]
struct HeaderBuilder {
    header: Header,
    border_fills: BorderFillReader,
    cur_char: Option<(String, CharFmt)>,
    cur_para: Option<(String, ParaShape, bool)>,
    intent_seen: bool,
    font_slot: Option<bool>,
}

impl HeaderBuilder {
    fn char_fmt_mut(&mut self) -> Option<&mut CharFmt> {
        self.cur_char.as_mut().map(|(_, f)| f)
    }

    fn para_mut(&mut self) -> Option<&mut ParaShape> {
        self.cur_para.as_mut().map(|(_, p, _)| p)
    }

    fn on_start(&mut self, name: &str, attrs: &Attrs<'_>) -> Result<(), ConsorsOfficeError> {
        self.header.numberings.on_start(name, attrs);
        self.border_fills.on_start(name, attrs)?;
        if !self.on_char_start(name, attrs) {
            self.on_para_start(name, attrs)?;
        }
        Ok(())
    }

    fn on_char_start(&mut self, name: &str, attrs: &Attrs<'_>) -> bool {
        match name {
            "hh:fontface" => {
                self.font_slot = match attr(attrs, "lang").as_deref() {
                    Some("HANGUL") => Some(true),
                    Some("LATIN") => Some(false),
                    _ => None,
                }
            }
            "hh:font" if self.font_slot.is_some() => {
                if let (Some(id), Some(face)) = (attr(attrs, "id"), attr(attrs, "face")) {
                    let table = if self.font_slot == Some(true) {
                        &mut self.header.fonts
                    } else {
                        &mut self.header.latin_fonts
                    };
                    table.insert(id.to_string(), face.to_string());
                }
            }
            "hh:charPr" => {
                self.cur_char =
                    attr(attrs, "id").map(|id| (id.to_string(), char_fmt_from_attrs(attrs)))
            }
            "hh:fontRef" => {
                let face = |slot: &str, table: &HashMap<String, String>| {
                    attr(attrs, slot)
                        .as_deref()
                        .and_then(|id| table.get(id))
                        .cloned()
                };
                let east = face("hangul", &self.header.fonts);
                let latin_table = if self.header.latin_fonts.is_empty() {
                    &self.header.fonts
                } else {
                    &self.header.latin_fonts
                };
                let latin = face("latin", latin_table);
                let is_default =
                    |f: &Option<String>| f.as_deref().is_none_or(|f| f == DEFAULT_FONT_FACE);
                let (latin, east) = if is_default(&latin) && is_default(&east) {
                    (None, None)
                } else {
                    (latin, east)
                };
                if let Some(f) = self.char_fmt_mut() {
                    f.set_fonts(latin, east);
                }
            }
            "hh:spacing" => {
                let percent = hangul_percent(attrs);
                if let Some(f) = self.char_fmt_mut() {
                    f.letter_spacing_twips = percent.and_then(|p| {
                        from_permille(
                            p.clamp(-MAX_SPACING_PERCENT, MAX_SPACING_PERCENT) * 10,
                            f.size_half_pt,
                        )
                    });
                }
            }
            "hh:ratio" => {
                let percent = hangul_percent(attrs);
                if let Some(f) = self.char_fmt_mut() {
                    f.advanced.scale_percent = CharAdvanced::hwpx_scale(percent);
                }
            }
            "hh:offset" => {
                let percent = hangul_percent(attrs);
                if let Some(f) = self.char_fmt_mut() {
                    f.advanced.position_half_pt =
                        CharAdvanced::hwpx_position(percent, f.size_half_pt);
                }
            }
            "hh:bold" => {
                if let Some(f) = self.char_fmt_mut() {
                    f.bold = true;
                }
            }
            "hh:italic" => {
                if let Some(f) = self.char_fmt_mut() {
                    f.italic = true;
                }
            }
            "hh:underline" => {
                if let Some(f) = self.char_fmt_mut() {
                    let line = f.advanced.fx.read_hwpx_underline(attrs, f.color.as_deref());
                    f.underline = line == HwpxLine::Underline;
                    f.strike |= line == HwpxLine::Through;
                }
            }
            "hh:strikeout" => {
                if let Some(f) = self.char_fmt_mut() {
                    let shape = attr(attrs, "shape");
                    f.advanced.fx.double_strike = shape.as_deref() == Some("DOUBLE_SLIM");
                    f.strike |= shape.is_some_and(|t| t != "NONE") && !f.advanced.fx.double_strike;
                }
            }
            "hh:supscript" | "hh:subscript" => {
                let script = if name == "hh:supscript" {
                    RichScript::Superscript
                } else {
                    RichScript::Subscript
                };
                if let Some(f) = self.char_fmt_mut() {
                    f.script = script;
                }
            }
            _ => return false,
        }
        true
    }

    /// Paragraph shapes, styles, and track-change tables.
    fn on_para_start(&mut self, name: &str, attrs: &Attrs<'_>) -> Result<(), ConsorsOfficeError> {
        match name {
            "hh:paraPr" => {
                self.intent_seen = false;
                let checked = attr(attrs, "checked").as_deref() == Some("1");
                self.cur_para = attr(attrs, "id").map(|id| {
                    (
                        id.to_string(),
                        ParaShape {
                            checked,
                            ..ParaShape::default()
                        },
                        false,
                    )
                });
            }
            "hh:align" => {
                if let Some(p) = self.para_mut() {
                    p.align = attr(attrs, "horizontal").map(Cow::into_owned);
                }
            }
            "hh:heading" => {
                if let Some(p) = self.para_mut() {
                    p.heading_type =
                        attr(attrs, "type").map_or_else(|| "NONE".to_string(), Cow::into_owned);
                    p.heading_id_ref = attr(attrs, "idRef")
                        .as_deref()
                        .and_then(|v| v.parse().ok())
                        .unwrap_or(0);
                    p.heading_level = attr(attrs, "level")
                        .as_deref()
                        .and_then(|l| l.parse().ok())
                        .unwrap_or(0);
                }
            }
            "hc:left" => {
                if let Some((_, p, seen)) = self.cur_para.as_mut() {
                    if !*seen {
                        *seen = true;
                        p.left = attr(attrs, "value")
                            .as_deref()
                            .and_then(|v| v.parse().ok())
                            .unwrap_or(0);
                    }
                }
            }
            "hc:right" => {
                if let Some(p) = self.para_mut() {
                    if p.right == 0 {
                        p.right = attr(attrs, "value")
                            .as_deref()
                            .and_then(|v| v.parse().ok())
                            .unwrap_or(0);
                    }
                }
            }
            "hc:intent" if !self.intent_seen => {
                self.intent_seen = true;
                if let Some(p) = self.para_mut() {
                    p.intent = attr(attrs, "value")
                        .as_deref()
                        .and_then(|v| v.parse().ok())
                        .unwrap_or(0);
                }
            }
            "hc:prev" => {
                if let Some(p) = self.para_mut() {
                    if p.prev == 0 {
                        p.prev = attr(attrs, "value")
                            .as_deref()
                            .and_then(|v| v.parse().ok())
                            .unwrap_or(0);
                    }
                }
            }
            "hc:next" => {
                if let Some(p) = self.para_mut() {
                    if p.next == 0 {
                        p.next = attr(attrs, "value")
                            .as_deref()
                            .and_then(|v| v.parse().ok())
                            .unwrap_or(0);
                    }
                }
            }
            "hh:lineSpacing" => {
                if let Some(p) = self.para_mut() {
                    p.line_spacing = parse_line_spacing(attrs);
                }
            }
            "hh:border" => {
                if let Some(p) = self.para_mut() {
                    p.border_fill_id = attr(attrs, "borderFillIDRef").map(Cow::into_owned);
                    let u = |k: &str| {
                        attr(attrs, k)
                            .as_deref()
                            .and_then(|v| v.trim().parse::<u32>().ok())
                            .unwrap_or(0)
                    };
                    p.border_offsets = [
                        u("offsetLeft"),
                        u("offsetRight"),
                        u("offsetTop"),
                        u("offsetBottom"),
                    ];
                }
            }
            "hh:style" => self.register_style(attrs),
            "hh:trackChange" => {
                if self.header.track_changes.len() >= MAX_REVISIONS_PER_DOCUMENT {
                    return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                        "HWPX 변경 추적 정의 수가 한도({MAX_REVISIONS_PER_DOCUMENT})를 초과했습니다."
                    )));
                }
                if let Some(id) = attr(attrs, "id") {
                    let kind = match attr(attrs, "type").as_deref().map(str::trim) {
                        Some(t) if t.eq_ignore_ascii_case("DELETE") => RichRevisionKind::Delete,
                        _ => RichRevisionKind::Insert,
                    };
                    let date = attr(attrs, "date")
                        .map(|d| truncate_utf8(&d, MAX_DATE_BYTES))
                        .unwrap_or_default();
                    let author_id = attr(attrs, "authorID")
                        .or_else(|| attr(attrs, "authorId"))
                        .map(Cow::into_owned)
                        .unwrap_or_default();
                    self.header
                        .track_changes
                        .insert(id.into_owned(), (kind, date, author_id));
                }
            }
            "hh:trackChangeAuthor" => {
                if self.header.track_change_authors.len() >= MAX_REVISIONS_PER_DOCUMENT {
                    return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                        "HWPX 변경 추적 작성자 수가 한도({MAX_REVISIONS_PER_DOCUMENT})를 초과했습니다."
                    )));
                }
                if let Some(id) = attr(attrs, "id") {
                    let author_name = attr(attrs, "name")
                        .map(|n| truncate_utf8(&n, MAX_AUTHOR_BYTES))
                        .unwrap_or_default();
                    self.header
                        .track_change_authors
                        .insert(id.into_owned(), author_name);
                }
            }
            _ => {}
        }
        Ok(())
    }

    fn register_style(&mut self, attrs: &Attrs<'_>) {
        let Some(id) = attr(attrs, "id") else {
            return;
        };
        let id_owned = id.to_string();
        if !self.header.styles.contains_key(&id_owned) {
            self.header.style_order.push(id_owned.clone());
        }
        self.header.styles.insert(
            id_owned,
            StyleInfo {
                style_type: attr(attrs, "type").unwrap_or_default().into_owned(),
                name: attr(attrs, "name").unwrap_or_default().into_owned(),
                eng_name: attr(attrs, "engName").unwrap_or_default().into_owned(),
                para_pr: attr(attrs, "paraPrIDRef").unwrap_or_default().into_owned(),
                char_pr: attr(attrs, "charPrIDRef").unwrap_or_default().into_owned(),
            },
        );
    }

    fn on_end(&mut self, name: &str) {
        self.header.numberings.on_end(name);
        self.border_fills.on_end(name);
        match name {
            "hh:charPr" => {
                if let Some((id, f)) = self.cur_char.take() {
                    self.header.chars.insert(id, f);
                }
            }
            "hh:paraPr" => {
                if let Some((id, p, _)) = self.cur_para.take() {
                    self.header.paras.insert(id, p);
                }
            }
            _ => {}
        }
    }
}

pub(super) fn read_header(xml: &str) -> Result<Header, ConsorsOfficeError> {
    let mut builder = HeaderBuilder::default();
    for ev in XmlReader::new(xml) {
        match ev? {
            XmlEvent::Start { name, attrs } => builder.on_start(name, &attrs)?,
            XmlEvent::End(name) => builder.on_end(name),
            XmlEvent::Text(text) => builder.header.numberings.on_text(&text),
        }
    }
    builder.header.numberings.check_budget()?;
    builder.header.border_fills = builder.border_fills.entries;
    builder.header.para_border_fills = builder.border_fills.para_entries;
    Ok(builder.header)
}
