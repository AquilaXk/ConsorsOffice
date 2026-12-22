//! Document stylesheet, default paragraph/list/column/cell styles, drawing presets, theme
//! palette, and cached anonymous style variations.
//!
//! Named styles carry display names and canonical identifiers registered in `DocumentStylesheet`.
//! Formatting overrides on paragraphs, character runs, lists, multi-column sections, and table
//! cells are materialized once per distinct key as anonymous variation styles (no name or
//! identifier, parent reference, `is_variation = 1`, and accurate `override_count`).

use std::collections::{BTreeMap, HashSet};

use super::package::{Blueprint, ComponentId, ROOT};
use super::wire::{bytes, float, msg, reference, string, varint, Fld};
use crate::pages_schema::{compact_para, para_props, table, ty};
use crate::{
    ConsorsOfficeError, RichAlignment, RichColumns, RichDefaults, RichLineSpacing, RichListNumber,
    RichNumberEnclosure, RichNumberFormat, RichScript, MAX_PARA_SPACING_TWIPS,
};

const TYPE_STYLESHEET: u32 = 401;
const TYPE_CHARACTER_STYLE: u32 = 2021;
const TYPE_PARAGRAPH_STYLE: u32 = ty::PARA_STYLE;
const TYPE_LIST_STYLE: u32 = ty::LIST_STYLE;
const TYPE_COLUMN_STYLE: u32 = ty::COLUMN_STYLE;
const TYPE_SHAPE_STYLE: u32 = 2025;
const TYPE_MEDIA_STYLE: u32 = 3016;
const TYPE_CELL_STYLE: u32 = ty::CELL_STYLE;

const BODY_POINTS: f32 = 11.0;
const HEADING_POINTS: [f32; 6] = [18.0, 16.0, 14.0, 13.0, 12.0, 11.0];
const BODY_FONT: &str = "AppleSDGothicNeo-Regular";
const HEADING_FONT: &str = "AppleSDGothicNeo-Bold";
const DEFAULT_TAB_STOPS_PT: f32 = 36.0;
const ALIGN_NATURAL: u64 = 4;

/// Default paragraph font size in half-points for `heading_level` (`0` = Body, `1..=6` = Heading).
pub(super) fn default_half_points(heading_level: u8) -> u16 {
    let points = match usize::from(heading_level).min(6) {
        0 => BODY_POINTS,
        level => HEADING_POINTS[level - 1],
    };
    (points * 2.0) as u16
}

/// Theme drawing preset groups: `(prefix, count, theme_field_number, is_media_style)`.
/// Total: 26 presets (6 line, 6 shape, 1 text box, 6 image, 6 movie, 1 drawing line).
const DRAWING_PRESETS: [(&str, usize, u32, bool); 6] = [
    ("line-style", 6, 4, false),
    ("shape-style", 6, 5, false),
    ("textbox-style", 1, 6, false),
    ("image-style", 6, 7, true),
    ("movie-style", 6, 8, true),
    ("drawing-line-style", 1, 9, false),
];

const BODY_IDENTIFIER: &str = "text-0-paragraphstyle-Body";
const DEFAULT_PARAGRAPH_IDENTIFIER: &str = "paragraph-style-default";
const LIST_IDENTIFIER: &str = "text-0-liststyle-None";
const NULL_CHARACTER_IDENTIFIER: &str = "character-style-null";
const TEXT_BOX_IDENTIFIER: &str = "textbox-style-preset-0";
const IMAGE_IDENTIFIER: &str = "image-style-preset-0";
const TABLE_CELL_IDENTIFIER: &str = "tableCell-0-bodyStyle";

/// Twenty-seven theme palette colors (neutrals followed by two accent rows).
const THEME_PALETTE: [u32; 27] = [
    0xFFFFFF, 0xE6E6E6, 0xBFBFBF, 0x8C8C8C, 0x595959, 0x000000, 0xB3E0FF, 0x66B8FF, 0x1F7FD1,
    0x0F4C8A, 0xE86A5C, 0xF08C3A, 0xF2C94C, 0x6FB05C, 0x4A74C9, 0x8A58A8, 0xC2527A, 0x666666,
    0xA6A6A6, 0xF2F2F2, 0xFAD9D9, 0xD9FAD9, 0xD9D9FA, 0xFAFAD9, 0xD9FAFA, 0xFAD9FA, 0x7F7F7F,
];

/// Full sRGB `TSP.Color` fields: model 1, RGBA channels, color space 1, and trailing float.
fn srgb_color(red: f32, green: f32, blue: f32) -> Vec<Fld> {
    vec![
        varint(1, 1),
        float(3, red),
        float(4, green),
        float(5, blue),
        float(6, 1.0),
        varint(12, 1),
        float(13, 1.0),
    ]
}

/// Converts an 8-bit RGB triple into a complete `TSP.Color` field list.
pub(super) fn rgb(channels: [u8; 3]) -> Vec<Fld> {
    srgb_color(
        f32::from(channels[0]) / 255.0,
        f32::from(channels[1]) / 255.0,
        f32::from(channels[2]) / 255.0,
    )
}

/// Character formatting variation key; only non-default properties are emitted.
#[derive(Clone, PartialEq, Eq, PartialOrd, Ord)]
pub(super) struct CharLook {
    pub bold: bool,
    pub italic: bool,
    pub underline: bool,
    pub strike: bool,
    pub size_half_pt: Option<u16>,
    pub font: Option<String>,
    pub color: Option<[u8; 3]>,
    pub highlight: Option<[u8; 3]>,
    pub script: u8,
    /// Letter spacing (`tracking`, field 27) in per-mille of font size; `0` means unset.
    pub tracking_permille: i32,
}

impl CharLook {
    pub(super) fn script_code(script: RichScript) -> u8 {
        match script {
            RichScript::Normal => 0,
            RichScript::Superscript => 1,
            RichScript::Subscript => 2,
        }
    }

    pub(super) fn is_plain(&self) -> bool {
        !self.bold
            && !self.italic
            && !self.underline
            && !self.strike
            && self.size_half_pt.is_none()
            && self.font.is_none()
            && self.color.is_none()
            && self.highlight.is_none()
            && self.script == 0
            && self.tracking_permille == 0
    }
}

/// Paragraph formatting variation key relative to a base paragraph style (`Body` or `Heading 1..6`).
#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Default)]
pub(super) struct ParaLook {
    pub alignment: Option<u64>,
    pub first_line_indent_twips: Option<i32>,
    pub left_indent_twips: Option<u32>,
    pub right_indent_twips: Option<u32>,
    pub line_spacing: Option<RichLineSpacing>,
    pub space_before_twips: Option<u32>,
    pub space_after_twips: Option<u32>,
}

impl ParaLook {
    pub(super) fn is_plain(&self) -> bool {
        self.alignment.is_none()
            && self.first_line_indent_twips.is_none()
            && self.left_indent_twips.is_none()
            && self.right_indent_twips.is_none()
            && self.line_spacing.is_none()
            && self.space_before_twips.is_none()
            && self.space_after_twips.is_none()
    }
}

/// List style variation key: unordered bullets or an ordered number format code.
#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub(super) enum ListLook {
    Bullet,
    Ordered(u64),
}

impl ListLook {
    pub(super) fn ordered_code(num: RichListNumber) -> u64 {
        let enclosure_offset = match num.enclosure {
            RichNumberEnclosure::Dot => 0,
            RichNumberEnclosure::Parentheses => 1,
            RichNumberEnclosure::RightParenthesis => 2,
        };
        match num.format {
            RichNumberFormat::Decimal => enclosure_offset,
            RichNumberFormat::UpperRoman => 3 + enclosure_offset,
            RichNumberFormat::LowerRoman => 6 + enclosure_offset,
            RichNumberFormat::LowerLatin => 9 + enclosure_offset,
            RichNumberFormat::UpperLatin => 12 + enclosure_offset,
            RichNumberFormat::HangulSyllable => 45,
        }
    }
}

/// Manages `DocumentStylesheet`, named base styles, drawing presets, and deduplicated variations.
pub(super) struct Styles {
    pub stylesheet: u64,
    pub body: u64,
    pub headings: [u64; 6],
    pub list: u64,
    pub body_column: u64,
    pub image: u64,
    pub table_cell: u64,
    component: ComponentId,
    null_character: u64,
    column: u64,
    named: Vec<(String, u64)>,
    families: Vec<(u64, Vec<u64>)>,
    paragraph_variations: BTreeMap<(u64, ParaLook), u64>,
    character_variations: BTreeMap<CharLook, u64>,
    list_variations: BTreeMap<ListLook, u64>,
    column_variations: BTreeMap<(u8, bool, u32), u64>,
    cell_variations: BTreeMap<[u8; 3], u64>,
    presets: Vec<(u32, u64)>,
}

fn line_spacing_field(spacing: RichLineSpacing) -> Fld {
    let (mode, amount) = match spacing {
        RichLineSpacing::Multiple(pct) => (compact_para::SPACING_MULTIPLE, f32::from(pct) / 100.0),
        RichLineSpacing::AtLeast(twips) => (compact_para::SPACING_MINIMUM, f32::from(twips) / 20.0),
        RichLineSpacing::Exact(twips) => (compact_para::SPACING_EXACT, f32::from(twips) / 20.0),
        RichLineSpacing::Between(twips) => (compact_para::SPACING_BETWEEN, f32::from(twips) / 20.0),
    };
    msg(
        13,
        vec![
            varint(compact_para::SPACING_MODE, mode),
            float(compact_para::SPACING_AMOUNT, amount),
        ],
    )
}

fn named_header(display: &str, identifier: &str, stylesheet: u64) -> Fld {
    msg(
        1,
        vec![
            string(1, display),
            string(2, identifier),
            reference(5, stylesheet),
        ],
    )
}

fn variation_header(parent: u64, stylesheet: u64) -> Fld {
    msg(
        1,
        vec![reference(3, parent), varint(4, 1), reference(5, stylesheet)],
    )
}

fn build_list_style(stylesheet: u64) -> Vec<Fld> {
    let mut fields = vec![
        named_header("None", LIST_IDENTIFIER, stylesheet),
        varint(10, 4),
    ];
    fields.extend((0..9).map(|_| varint(11, 0)));
    fields.extend((0..9).map(|_| float(12, 0.0)));
    fields.extend((0..9).map(|level| float(13, 36.0 * level as f32)));
    fields
}

fn build_column_style(stylesheet: u64) -> Vec<Fld> {
    vec![
        named_header("None", "column-style-default", stylesheet),
        varint(10, 9),
        msg(
            11,
            vec![
                varint(1, 1),
                varint(2, 0),
                varint(3, 0),
                float(4, 0.0),
                varint(5, 0),
                msg(7, vec![reference(1, ROOT)]),
            ],
        ),
    ]
}

fn build_paragraph_style(
    name: &str,
    identifier: &str,
    size: f32,
    bold: bool,
    stylesheet: u64,
    list: u64,
    defaults: Option<&RichDefaults>,
) -> Vec<Fld> {
    let default_font = if bold { HEADING_FONT } else { BODY_FONT };
    let (size_pt, font_name, align_code, tab_pt) = match defaults {
        Some(d) => {
            let sz = f32::from(d.size_half_points.clamp(12, 400)) / 2.0;
            let f = d
                .font
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty() && s.len() <= 128 && !s.chars().any(char::is_control))
                .unwrap_or(default_font);
            let align = match d.alignment {
                Some(RichAlignment::Left) => para_props::ALIGN_LEFT,
                Some(RichAlignment::Right) => para_props::ALIGN_RIGHT,
                Some(RichAlignment::Center) => para_props::ALIGN_CENTER,
                Some(RichAlignment::Justify | RichAlignment::Distribute) => {
                    para_props::ALIGN_JUSTIFY
                }
                None => ALIGN_NATURAL,
            };
            let tab = d.tab_stop_twips.clamp(20, 31_680) as f32 / 20.0;
            (sz, f, align, tab)
        }
        None => (size, default_font, ALIGN_NATURAL, DEFAULT_TAB_STOPS_PT),
    };

    let mut para_bag = vec![varint(para_props::ALIGNMENT, align_code), float(4, tab_pt)];
    if let Some(d) = defaults {
        if d.line_240ths > 0 && d.line_240ths != 240 {
            let pct = d.line_percent().clamp(10, 1_000) as u16;
            para_bag.push(line_spacing_field(RichLineSpacing::Multiple(pct)));
        }
        if d.space_after_twips > 0 {
            para_bag.push(float(
                20,
                d.space_after_twips.min(MAX_PARA_SPACING_TWIPS) as f32 / 20.0,
            ));
        }
        if d.space_before_twips > 0 {
            para_bag.push(float(
                21,
                d.space_before_twips.min(MAX_PARA_SPACING_TWIPS) as f32 / 20.0,
            ));
        }
    }
    para_bag.push(reference(40, list));

    // Six character properties plus all emitted paragraph properties.
    let override_count = 6u64 + para_bag.len() as u64;
    vec![
        named_header(name, identifier, stylesheet),
        varint(10, override_count),
        msg(
            11,
            vec![
                varint(1, u64::from(bold)),
                varint(2, 0),
                float(3, size_pt),
                string(5, font_name),
                msg(7, srgb_color(0.0, 0.0, 0.0)),
                msg(46, vec![msg(1, srgb_color(0.0, 0.0, 0.0))]),
            ],
        ),
        msg(12, para_bag),
    ]
}

fn no_stroke_field() -> Fld {
    msg(
        2,
        vec![
            msg(
                1,
                vec![
                    varint(1, 1),
                    float(3, 0.0),
                    float(4, 0.0),
                    float(5, 0.0),
                    float(6, 1.0),
                ],
            ),
            float(2, 1.0),
            varint(3, 0),
            varint(4, 0),
            float(5, 4.0),
            msg(6, vec![varint(1, 2), float(2, 0.0), varint(3, 0)]),
        ],
    )
}

fn shape_preset(identifier: &str, stylesheet: u64, with_no_stroke: bool) -> Vec<Fld> {
    let mut bag = vec![bytes(1, Vec::new())];
    if with_no_stroke {
        bag.push(no_stroke_field());
    }
    vec![msg(
        1,
        vec![
            msg(1, vec![string(2, identifier), reference(5, stylesheet)]),
            varint(10, if with_no_stroke { 2 } else { 1 }),
            msg(11, bag),
        ],
    )]
}

fn media_preset(identifier: &str, stylesheet: u64) -> Vec<Fld> {
    vec![
        msg(1, vec![string(2, identifier), reference(5, stylesheet)]),
        msg(11, vec![bytes(1, Vec::new())]),
    ]
}

impl Styles {
    /// Creates `DocumentStylesheet` and all base named styles and 26 drawing presets.
    pub(super) fn define(
        bp: &mut Blueprint,
        defaults: Option<&RichDefaults>,
    ) -> Result<Self, ConsorsOfficeError> {
        let (component, stylesheet) = bp.component("DocumentStylesheet");
        let list = bp.add(component, TYPE_LIST_STYLE, &build_list_style(stylesheet))?;
        let mut named = vec![(LIST_IDENTIFIER.to_string(), list)];

        let body_fields = build_paragraph_style(
            "Body",
            BODY_IDENTIFIER,
            BODY_POINTS,
            false,
            stylesheet,
            list,
            defaults,
        );
        let body = bp.add(component, TYPE_PARAGRAPH_STYLE, &body_fields)?;
        named.push((BODY_IDENTIFIER.to_string(), body));

        let mut headings = [0u64; 6];
        for (idx, slot) in headings.iter_mut().enumerate() {
            let name = format!("Heading {}", idx + 1);
            let identifier = format!("text-0-paragraphstyle-{name}");
            let fields = build_paragraph_style(
                &name,
                &identifier,
                HEADING_POINTS[idx],
                true,
                stylesheet,
                list,
                None,
            );
            *slot = bp.add(component, TYPE_PARAGRAPH_STYLE, &fields)?;
            named.push((identifier, *slot));
        }

        let column = bp.add(
            component,
            TYPE_COLUMN_STYLE,
            &build_column_style(stylesheet),
        )?;
        let body_column = bp.add(
            component,
            TYPE_COLUMN_STYLE,
            &[variation_header(column, stylesheet), varint(10, 1)],
        )?;
        let null_character = bp.add(
            component,
            TYPE_CHARACTER_STYLE,
            &[named_header("None", NULL_CHARACTER_IDENTIFIER, stylesheet)],
        )?;
        named.push((NULL_CHARACTER_IDENTIFIER.to_string(), null_character));

        let mut presets = Vec::with_capacity(26);
        for (kind, count, theme_field, is_media) in DRAWING_PRESETS {
            for idx in 0..count {
                let identifier = format!("{kind}-preset-{idx}");
                let (type_id, fields) = if is_media {
                    (TYPE_MEDIA_STYLE, media_preset(&identifier, stylesheet))
                } else {
                    (
                        TYPE_SHAPE_STYLE,
                        shape_preset(&identifier, stylesheet, kind == "textbox-style"),
                    )
                };
                let id = bp.add(component, type_id, &fields)?;
                named.push((identifier, id));
                presets.push((theme_field, id));
            }
        }

        let text_box = bp.add(
            component,
            TYPE_SHAPE_STYLE,
            &shape_preset(TEXT_BOX_IDENTIFIER, stylesheet, true),
        )?;
        let image = bp.add(
            component,
            TYPE_MEDIA_STYLE,
            &media_preset(IMAGE_IDENTIFIER, stylesheet),
        )?;
        named.push((TEXT_BOX_IDENTIFIER.to_string(), text_box));
        named.push((IMAGE_IDENTIFIER.to_string(), image));
        named.push((DEFAULT_PARAGRAPH_IDENTIFIER.to_string(), body));

        let table_cell = bp.add(
            component,
            TYPE_CELL_STYLE,
            &[
                named_header("Table Cell", TABLE_CELL_IDENTIFIER, stylesheet),
                varint(10, 0),
            ],
        )?;
        named.push((TABLE_CELL_IDENTIFIER.to_string(), table_cell));

        Ok(Self {
            stylesheet,
            body,
            headings,
            list,
            body_column,
            image,
            table_cell,
            component,
            null_character,
            column,
            named,
            families: vec![(column, vec![body_column])],
            paragraph_variations: BTreeMap::new(),
            character_variations: BTreeMap::new(),
            list_variations: BTreeMap::new(),
            column_variations: BTreeMap::new(),
            cell_variations: BTreeMap::new(),
            presets,
        })
    }

    fn register_variation(&mut self, parent: u64, child: u64) {
        match self.families.iter_mut().find(|(p, _)| *p == parent) {
            Some((_, children)) => children.push(child),
            None => self.families.push((parent, vec![child])),
        }
    }

    /// Returns a cached anonymous paragraph style variation of `parent` for `look`.
    pub(super) fn paragraph_variation(
        &mut self,
        bp: &mut Blueprint,
        parent: u64,
        look: ParaLook,
    ) -> Result<u64, ConsorsOfficeError> {
        if look.is_plain() {
            return Ok(parent);
        }
        if let Some(&id) = self.paragraph_variations.get(&(parent, look)) {
            return Ok(id);
        }
        let mut bag = Vec::new();
        let mut count = 0u64;
        if let Some(align) = look.alignment {
            bag.push(varint(para_props::ALIGNMENT, align));
            count += 1;
        }
        if let Some(first_tw) = look.first_line_indent_twips {
            bag.push(float(7, first_tw as f32 / 20.0));
            count += 1;
        }
        if let Some(left_tw) = look.left_indent_twips {
            bag.push(float(11, left_tw as f32 / 20.0));
            count += 1;
        }
        if let Some(spacing) = look.line_spacing {
            bag.push(line_spacing_field(spacing));
            count += 1;
        }
        if let Some(right_tw) = look.right_indent_twips {
            bag.push(float(para_props::RIGHT_INDENT, right_tw as f32 / 20.0));
            count += 1;
        }
        for (field_num, twips) in [(20, look.space_after_twips), (21, look.space_before_twips)] {
            if let Some(tw) = twips {
                bag.push(float(field_num, tw as f32 / 20.0));
                count += 1;
            }
        }
        let fields = [
            variation_header(parent, self.stylesheet),
            varint(10, count),
            msg(12, bag),
        ];
        let id = bp.add(self.component, TYPE_PARAGRAPH_STYLE, &fields)?;
        self.paragraph_variations.insert((parent, look), id);
        self.register_variation(parent, id);
        Ok(id)
    }

    /// Returns a cached anonymous character style variation of `null_character` for `look`.
    pub(super) fn character(
        &mut self,
        bp: &mut Blueprint,
        look: CharLook,
    ) -> Result<u64, ConsorsOfficeError> {
        if let Some(&id) = self.character_variations.get(&look) {
            return Ok(id);
        }
        let mut bag = Vec::new();
        let mut count = 0u64;
        if look.bold {
            bag.push(varint(1, 1));
            count += 1;
        }
        if look.italic {
            bag.push(varint(2, 1));
            count += 1;
        }
        if let Some(half_pt) = look.size_half_pt {
            bag.push(float(3, f32::from(half_pt) / 2.0));
            count += 1;
        }
        if let Some(ref font_name) = look.font {
            bag.push(string(5, font_name));
            count += 1;
        }
        if let Some(rgb_bytes) = look.color {
            bag.push(msg(7, rgb(rgb_bytes)));
            count += 1;
        }
        if look.script != 0 {
            bag.push(varint(10, u64::from(look.script)));
            count += 1;
        }
        if look.underline {
            bag.push(varint(11, 1));
            count += 1;
        }
        if look.strike {
            bag.push(varint(12, 1));
            count += 1;
        }
        if let Some(hl_bytes) = look.highlight {
            bag.push(msg(26, rgb(hl_bytes)));
            count += 1;
        }
        if look.tracking_permille != 0 {
            bag.push(float(27, look.tracking_permille as f32 / 1000.0));
            count += 1;
        }
        if let Some(rgb_bytes) = look.color {
            bag.push(msg(46, vec![msg(1, rgb(rgb_bytes))]));
        }
        let fields = [
            variation_header(self.null_character, self.stylesheet),
            varint(10, count),
            msg(11, bag),
        ];
        let id = bp.add(self.component, TYPE_CHARACTER_STYLE, &fields)?;
        self.character_variations.insert(look, id);
        self.register_variation(self.null_character, id);
        Ok(id)
    }

    /// Returns a cached anonymous list style variation for bullet or ordered lists.
    pub(super) fn list_variation(
        &mut self,
        bp: &mut Blueprint,
        look: ListLook,
    ) -> Result<u64, ConsorsOfficeError> {
        if let Some(&id) = self.list_variations.get(&look) {
            return Ok(id);
        }
        let (kind_val, override_count, number_code) = match look {
            ListLook::Bullet => (2u64, 4u64, None),
            ListLook::Ordered(code) => (3u64, 5u64, Some(code)),
        };
        let mut fields = vec![
            variation_header(self.list, self.stylesheet),
            varint(10, override_count),
        ];
        fields.extend((0..9).map(|_| varint(11, kind_val)));
        fields.extend((0..9).map(|_| float(12, 0.0)));
        fields.extend((0..9).map(|level| float(13, 36.0 * level as f32)));
        if let Some(code) = number_code {
            fields.extend((0..9).map(|_| varint(15, code)));
        }
        let id = bp.add(self.component, TYPE_LIST_STYLE, &fields)?;
        self.list_variations.insert(look, id);
        self.register_variation(self.list, id);
        Ok(id)
    }

    /// Returns a cached anonymous column layout variation for multi-column paragraphs (`2..=16`).
    pub(super) fn column_variation(
        &mut self,
        bp: &mut Blueprint,
        cols: RichColumns,
        body_width_pt: f32,
    ) -> Result<u64, ConsorsOfficeError> {
        let count = cols.count.clamp(2, 16);
        let body_w_twips = (body_width_pt * 20.0).max(1.0);
        let gap_frac = (f32::from(cols.gap_twips) / body_w_twips).clamp(0.0, 0.9);
        let key = (count, cols.equal, gap_frac.to_bits());
        if let Some(&id) = self.column_variations.get(&key) {
            return Ok(id);
        }
        let columns_inner = if cols.equal {
            let mut eq = vec![varint(1, u64::from(count))];
            if gap_frac > 0.0 {
                eq.push(float(2, gap_frac));
            }
            msg(1, eq)
        } else {
            let avail = (1.0 - gap_frac * f32::from(count - 1)).max(0.1);
            let width = avail / f32::from(count);
            let mut uneq = vec![float(1, width)];
            for _ in 1..count {
                uneq.push(msg(2, vec![float(1, gap_frac), float(2, width)]));
            }
            msg(2, uneq)
        };
        let fields = [
            variation_header(self.column, self.stylesheet),
            varint(10, 1),
            msg(11, vec![msg(7, vec![columns_inner])]),
        ];
        let id = bp.add(self.component, TYPE_COLUMN_STYLE, &fields)?;
        self.column_variations.insert(key, id);
        self.register_variation(self.column, id);
        Ok(id)
    }

    /// Returns a cached anonymous `TST.CellStyleArchive` (6004) variation with a solid fill.
    pub(super) fn table_cell_fill(
        &mut self,
        bp: &mut Blueprint,
        fill_rgb: [u8; 3],
    ) -> Result<u64, ConsorsOfficeError> {
        if let Some(&id) = self.cell_variations.get(&fill_rgb) {
            return Ok(id);
        }
        let fields = [
            variation_header(self.table_cell, self.stylesheet),
            varint(table::CELL_STYLE_OVERRIDES, 1),
            msg(
                table::CELL_STYLE_PROPS,
                vec![msg(
                    table::CELL_PROPS_FILL,
                    vec![msg(table::FILL_COLOR, rgb(fill_rgb))],
                )],
            ),
        ];
        let id = bp.add(self.component, TYPE_CELL_STYLE, &fields)?;
        self.cell_variations.insert(fill_rgb, id);
        self.register_variation(self.table_cell, id);
        Ok(id)
    }

    /// Builds the `TP.ThemeArchive` (10001) payload with the 27-color palette and preset lists.
    pub(super) fn theme(&self) -> Vec<Fld> {
        let mut theme = vec![reference(4, self.stylesheet)];
        theme.extend(THEME_PALETTE.iter().map(|rgb_val| {
            let [_, r, g, b] = rgb_val.to_be_bytes();
            msg(10, rgb([r, g, b]))
        }));
        theme.push(msg(
            100,
            self.presets
                .iter()
                .map(|&(field, id)| reference(field, id))
                .collect(),
        ));
        let mut text_presets = vec![
            reference(1, self.list),
            reference(6, self.null_character),
            reference(7, self.body),
        ];
        text_presets.extend(self.headings.iter().map(|&id| reference(7, id)));
        theme.push(msg(110, text_presets));
        vec![msg(1, theme)]
    }

    /// Finalizes and writes the `TSS.StylesheetArchive` (401) object once all variations exist.
    pub(super) fn finish(self, bp: &mut Blueprint) -> Result<(), ConsorsOfficeError> {
        let mut fields: Vec<Fld> = Vec::new();
        for (_, children) in self.families.iter().filter(|(p, _)| *p != self.column) {
            fields.extend(children.iter().map(|&id| reference(1, id)));
        }
        fields.push(varint(4, 0));
        for (parent, children) in &self.families {
            let mut family = vec![reference(1, *parent)];
            family.extend(children.iter().map(|&id| reference(2, id)));
            fields.push(msg(5, family));
        }
        // `can_cull_styles`: allow unused styles to be culled on subsequent edits.
        fields.push(varint(6, 1));

        let mut seen = HashSet::with_capacity(self.named.len());
        let mut listed: Vec<Fld> = Vec::with_capacity(self.named.len() * 2);
        for (_, id) in &self.named {
            if seen.insert(*id) {
                listed.push(reference(1, *id));
            }
        }
        listed.extend(
            self.named
                .iter()
                .map(|(identifier, id)| msg(2, vec![string(1, identifier), reference(2, *id)])),
        );
        fields.push(msg(8, listed));
        bp.put(self.component, self.stylesheet, TYPE_STYLESHEET, &fields)
    }
}
