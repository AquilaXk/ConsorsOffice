//! `pgx2`-backed `.pages` writer (`pack_pages` and non-destructive `pack_pages_preserving`).
//!
//! Emits a valid `pgx2::PagesDocument` / `PagesPackage` using `pgx2_wire` for IWA/Protobuf
//! encoding, `pgx2_model::encode_table_archive_objects` for BNC v5 + `TST.CellStylePropertiesArchive`
//! tables, `pgx2_container::PagesPackage` for ZIP serialization (preserving untouched clean IWA
//! components when updating an existing package), and `pgx2::Editor::save_pages_bytes_with_preview`
//! for optional page-1 JPEG preview generation.

use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};

use pgx2::pgx2_container::{ComponentSlot, ContainerTopology, PagesPackage};
use pgx2::pgx2_edit::EditorSession;
use pgx2::pgx2_model::{
    encode_table_archive_objects, CellAlign, PagesDocument, PagesTable, RgbaColor, TableCell,
    TableRichCellStyle, TableRichMetadata, MSG_CHAR_STYLE, MSG_COLUMN_STYLE, MSG_COMMENT,
    MSG_COMMENT_STORAGE, MSG_DRAWABLE_ATTACHMENT, MSG_FLOATING_DRAWABLES, MSG_FOOTNOTE_ATTACHMENT,
    MSG_HEADER_FOOTER_FRAGMENT, MSG_HYPERLINK_FIELD, MSG_IMAGE, MSG_LIST_STYLE,
    MSG_PACKAGE_METADATA, MSG_PARA_STYLE, MSG_SECTION, MSG_STORAGE, MSG_STYLESHEET,
    MSG_TP_DOCUMENT, MSG_TP_SETTINGS,
};
use pgx2::pgx2_table::{BncVertAlign, BorderLineStyle, BorderStroke, CellBorderBox};
use pgx2::pgx2_wire::{encode_reference, ArchiveObject, FieldValue, ObjectId, RawMessage};
use pgx2::{Editor, SavePreviewOptions};

use crate::rich_doc_chart::RichDocChart;
use crate::rich_image::check_document_images;
use crate::rich_notes::is_deleted_run;
use crate::rich_table_style::{TableBorderEdge, TableBorderKind};
use crate::{
    ConsorsOfficeError, RichAlignment, RichBindingKind, RichBlock, RichColumns, RichDocument,
    RichField, RichImage, RichImageFormat, RichLineSpacing, RichListKind, RichListNumber, RichNote,
    RichNumberEnclosure, RichNumberFormat, RichPageMargins, RichPaper, RichParagraph, RichRun,
    RichScript, RichTable, MAX_PARA_SPACING_TWIPS,
};

use super::write_loss::{
    body_anchored_notes, effective_note_settings, line_spacing_fits, parse_rgb, valid_pages_link,
    MAX_FONT_NAME_BYTES, MAX_HALF_POINTS, MAX_INDENT_TWIPS,
};
use super::{map_container_error, map_model_error, open_pages_package};

const VERSION: [u32; 3] = [1, 0, 5];
const MAX_PARAGRAPHS: usize = 200_000;
const MAX_RUNS: usize = 1_000_000;
const TWIPS_PER_POINT: f32 = 20.0;
const EMU_PER_POINT: f64 = 12_700.0;
const LINE_BREAK: char = '\u{2028}';

const BODY_POINTS: f32 = 11.0;
const HEADING_POINTS: [f32; 6] = [18.0, 16.0, 14.0, 13.0, 12.0, 11.0];
const BODY_FONT: &str = "AppleSDGothicNeo-Regular";
const HEADING_FONT: &str = "AppleSDGothicNeo-Bold";
const DEFAULT_TAB_STOPS_PT: f32 = 36.0;
const PAPER_NAME: &str = "iso-a4";

const MSG_NUMBER_ATTACHMENT: u32 = 2043;
const MSG_CHART: u32 = 5021;
const MSG_DOC_METADATA: u32 = 11011;
const MSG_CELL_STYLE: u32 = 6004;
const MSG_HEADER_BUCKET: u32 = 6006;
const MSG_MERGE_MAP: u32 = 6007;
const MSG_STROKE_SIDECAR: u32 = 6305;
const MSG_STROKE_LAYER: u32 = 6306;
const MSG_SHAPE_STYLE: u32 = 3016;
const MSG_TOC_STYLE: u32 = 2025;
const MSG_THEME: u32 = 10001;
const DOC_METADATA_ID: u64 = 71;

fn sort_msg_fields(msg: &mut RawMessage) {
    msg.fields.sort_by_key(|f| f.field_number);
}

fn new_obj(id: u64, type_id: u32, mut msg: RawMessage) -> ArchiveObject {
    sort_msg_fields(&mut msg);
    ArchiveObject::new_single(ObjectId(id), type_id, VERSION.to_vec(), msg)
}

fn new_obj_with_refs(id: u64, type_id: u32, mut msg: RawMessage, refs: Vec<u64>) -> ArchiveObject {
    sort_msg_fields(&mut msg);
    let mut obj = ArchiveObject::new_single(ObjectId(id), type_id, VERSION.to_vec(), msg);
    let unique: Vec<ObjectId> = refs
        .into_iter()
        .collect::<BTreeSet<_>>()
        .into_iter()
        .map(ObjectId)
        .collect();
    obj.set_object_references(unique);
    obj
}

fn random_uuid_v4() -> String {
    let mut b = [0u8; 16];
    let _ = getrandom::fill(&mut b);
    b[6] = (b[6] & 0x0F) | 0x40;
    b[8] = (b[8] & 0x3F) | 0x80;
    format!(
        "{:02x}{:02x}{:02x}{:02x}-{:02x}{:02x}-{:02x}{:02x}-{:02x}{:02x}-{:02x}{:02x}{:02x}{:02x}{:02x}{:02x}",
        b[0], b[1], b[2], b[3], b[4], b[5], b[6], b[7], b[8], b[9], b[10], b[11], b[12], b[13],
        b[14], b[15]
    )
}

enum PlistVal<'a> {
    Str(&'a str),
    Bool(bool),
    Int(u64),
}

fn encode_bplist00_dict(entries: &[(&str, PlistVal<'_>)]) -> Vec<u8> {
    let count = 1 + entries.len() * 2;
    let mut body = Vec::new();
    let mut offsets = vec![8usize];
    if entries.len() < 15 {
        body.push(0xD0 | (entries.len() as u8));
    } else {
        body.push(0xDF);
        body.push(0x10);
        body.push(entries.len() as u8);
    }
    for i in 0..entries.len() {
        body.push((1 + i) as u8);
    }
    for i in 0..entries.len() {
        body.push((1 + entries.len() + i) as u8);
    }
    let write_ascii = |body: &mut Vec<u8>, s: &str| {
        if s.len() < 15 {
            body.push(0x50 | (s.len() as u8));
        } else {
            body.push(0x5F);
            body.push(0x10);
            body.push(s.len() as u8);
        }
        body.extend_from_slice(s.as_bytes());
    };
    for (k, _) in entries {
        offsets.push(8 + body.len());
        write_ascii(&mut body, k);
    }
    for (_, v) in entries {
        offsets.push(8 + body.len());
        match *v {
            PlistVal::Str(s) => write_ascii(&mut body, s),
            PlistVal::Bool(true) => body.push(0x09),
            PlistVal::Bool(false) => body.push(0x08),
            PlistVal::Int(n) => {
                if n <= 0xFF {
                    body.push(0x10);
                    body.push(n as u8);
                } else {
                    body.push(0x11);
                    body.extend_from_slice(&(n as u16).to_be_bytes());
                }
            }
        }
    }
    let table_at = 8 + body.len();
    let off_size: u8 = if table_at <= 0xFF { 1 } else { 2 };
    let mut out = Vec::with_capacity(table_at + offsets.len() * usize::from(off_size) + 32);
    out.extend_from_slice(b"bplist00");
    out.extend_from_slice(&body);
    for off in offsets {
        if off_size == 1 {
            out.push(off as u8);
        } else {
            out.extend_from_slice(&(off as u16).to_be_bytes());
        }
    }
    out.extend_from_slice(&[0u8; 6]);
    out.push(off_size);
    out.push(1);
    out.extend_from_slice(&(count as u64).to_be_bytes());
    out.extend_from_slice(&0u64.to_be_bytes());
    out.extend_from_slice(&(table_at as u64).to_be_bytes());
    out
}

fn encode_properties_plist(doc_uuid: &str) -> Vec<u8> {
    let share_uuid = random_uuid_v4();
    let stable_uuid = random_uuid_v4();
    let private_uuid = random_uuid_v4();
    let version_uuid = random_uuid_v4();
    encode_bplist00_dict(&[
        ("documentUUID", PlistVal::Str(doc_uuid)),
        ("shareUUID", PlistVal::Str(&share_uuid)),
        ("stableDocumentUUID", PlistVal::Str(&stable_uuid)),
        ("privateUUID", PlistVal::Str(&private_uuid)),
        ("versionUUID", PlistVal::Str(&version_uuid)),
        ("revision", PlistVal::Int(1)),
        ("fileFormatVersion", PlistVal::Str("1.0.5")),
        ("isMultiPage", PlistVal::Bool(true)),
        ("hasExternalReferenceOrMissingData", PlistVal::Bool(false)),
        ("hasUnmaterializedRemoteData", PlistVal::Bool(false)),
    ])
}

fn sort_raw_message_deep(m: &mut RawMessage, depth: usize) {
    sort_msg_fields(m);
    if depth >= 4 {
        return;
    }
    for f in &mut m.fields {
        if let FieldValue::LengthDelimited(bytes) = &mut f.value {
            if bytes.len() >= 2 && bytes.iter().any(|b| *b < 0x20) {
                if let Ok(mut sub) = RawMessage::decode(bytes) {
                    if sub.encode().len() == bytes.len() {
                        sort_raw_message_deep(&mut sub, depth + 1);
                        *bytes = sub.encode();
                    }
                }
            }
        }
    }
}

fn sort_object_fields_deep(obj: &mut ArchiveObject) {
    if obj.primary_type() == Some(6002) {
        if let Some(m) = obj.primary_message_mut() {
            sort_msg_fields(m);
        }
        return;
    }
    if let Some(m) = obj.primary_message_mut() {
        sort_raw_message_deep(m, 0);
    }
}

fn encode_tsd_stroke(edge: TableBorderEdge) -> Option<Vec<u8>> {
    let (pattern_type, dash_pt, width_pt) = match edge.kind() {
        TableBorderKind::Unspecified => return None,
        TableBorderKind::None => (2u64, None, 0.0f32),
        TableBorderKind::Thin => (1u64, None, 1.0f32),
        TableBorderKind::Thick => (1u64, None, 2.0f32),
        TableBorderKind::Dashed => (0u64, Some(4.0f32), 1.0f32),
        TableBorderKind::Dotted => (0u64, Some(1.0f32), 1.0f32),
        TableBorderKind::Double => (1u64, None, 2.0f32),
    };
    let rgb = edge.rgb();
    let r = ((rgb >> 16) & 0xFF) as f32 / 255.0;
    let g = ((rgb >> 8) & 0xFF) as f32 / 255.0;
    let b = (rgb & 0xFF) as f32 / 255.0;
    let mut color = RawMessage::default();
    color.set_varint(1, 1);
    color.set_f32(3, r);
    color.set_f32(4, g);
    color.set_f32(5, b);
    color.set_f32(6, 1.0);
    color.set_varint(12, 1);
    let mut pat = RawMessage::default();
    pat.set_varint(1, pattern_type);
    if let Some(d) = dash_pt {
        pat.set_f32(4, d);
    }
    let mut stroke = RawMessage::default();
    stroke.set_bytes(1, color.encode());
    stroke.set_f32(2, width_pt);
    stroke.set_bytes(6, pat.encode());
    Some(stroke.encode())
}

fn srgb_color_bytes(rgb: [u8; 3]) -> Vec<u8> {
    let mut m = RawMessage::default();
    m.set_varint(1, 1);
    m.set_f32(3, f32::from(rgb[0]) / 255.0);
    m.set_f32(4, f32::from(rgb[1]) / 255.0);
    m.set_f32(5, f32::from(rgb[2]) / 255.0);
    m.set_f32(6, 1.0);
    m.set_varint(12, 1);
    m.set_f32(13, 1.0);
    m.encode()
}

fn ref_bytes(id: u64) -> Vec<u8> {
    encode_reference(ObjectId(id))
}

fn clean_text(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut chars = text.chars().peekable();
    while let Some(c) = chars.next() {
        match c {
            '\r' => {
                if chars.peek() == Some(&'\n') {
                    chars.next();
                }
                out.push(LINE_BREAK);
            }
            '\n' | '\u{B}' | '\u{C}' | '\u{2028}' | '\u{2029}' => out.push(LINE_BREAK),
            '\t' => out.push(c),
            '\u{FFFC}' => {}
            c if c.is_control() => {}
            c => out.push(c),
        }
    }
    out
}

fn clean_single_line(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for c in text.chars() {
        match c {
            '\r' | '\n' | '\u{B}' | '\u{C}' | '\u{2028}' | '\u{2029}' => out.push(' '),
            '\t' => out.push('\t'),
            '\u{FFFC}' => {}
            c if c.is_control() => {}
            c => out.push(c),
        }
    }
    out
}

fn is_east_asian_char(c: char) -> bool {
    let cp = c as u32;
    matches!(
        cp,
        0x1100..=0x11FF
            | 0x2E80..=0x33FF
            | 0x3400..=0x4DBF
            | 0x4E00..=0x9FFF
            | 0xA960..=0xA97F
            | 0xAC00..=0xD7A3
            | 0xD7B0..=0xD7FF
            | 0xF900..=0xFAFF
            | 0xFF00..=0xFFEF
            | 0x20000..=0x3FFFF
    )
}

fn split_script_slices(text: &str, split_scripts: bool) -> Vec<(&str, bool)> {
    if text.is_empty() {
        return Vec::new();
    }
    if !split_scripts {
        return vec![(text, false)];
    }
    let mut out = Vec::new();
    let mut rest = text;
    while !rest.is_empty() {
        let mut chars = rest.char_indices();
        let Some((_, first)) = chars.next() else {
            break;
        };
        let first_ea = is_east_asian_char(first);
        let mut split_at = rest.len();
        for (idx, ch) in chars {
            if is_east_asian_char(ch) != first_ea {
                split_at = idx;
                break;
            }
        }
        out.push((&rest[..split_at], first_ea));
        rest = &rest[split_at..];
    }
    out
}

fn encode_ref_table(entries: &[(u64, Option<u64>)]) -> Vec<u8> {
    let mut tbl = RawMessage::default();
    let encoded: Vec<Vec<u8>> = entries
        .iter()
        .map(|&(idx, target)| {
            let mut e = RawMessage::default();
            e.set_varint(1, idx);
            if let Some(id) = target {
                e.set_bytes(2, ref_bytes(id));
            }
            e.encode()
        })
        .collect();
    tbl.replace_repeated_bytes(1, encoded);
    tbl.encode()
}

fn encode_level_table(entries: &[(u64, u64)]) -> Vec<u8> {
    let mut tbl = RawMessage::default();
    let encoded: Vec<Vec<u8>> = entries
        .iter()
        .map(|&(idx, level)| {
            let mut e = RawMessage::default();
            e.set_varint(1, idx);
            e.set_varint(2, level);
            e.encode()
        })
        .collect();
    tbl.replace_repeated_bytes(1, encoded);
    tbl.encode()
}

#[derive(Clone, PartialEq, Eq, PartialOrd, Ord)]
struct CharLook {
    bold: bool,
    italic: bool,
    underline: bool,
    strike: bool,
    size_half_pt: Option<u16>,
    font: Option<String>,
    color: Option<[u8; 3]>,
    highlight: Option<[u8; 3]>,
    script: u8,
    tracking_permille: i32,
}

impl CharLook {
    fn is_plain(&self) -> bool {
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

#[derive(Clone, PartialEq, Eq, PartialOrd, Ord)]
struct ParaLook {
    heading: u8,
    align: Option<u8>,
    left_indent_twips: u32,
    right_indent_twips: u32,
    first_line_indent_twips: i32,
    line_spacing: Option<RichLineSpacing>,
    space_before_twips: u32,
    space_after_twips: u32,
}

#[derive(Clone, Copy, PartialEq, Eq, Hash)]
enum ListLook {
    Bullet,
    Ordered(Option<RichListNumber>),
}

fn list_number_code(n: RichListNumber) -> u64 {
    if n.format == RichNumberFormat::HangulSyllable {
        return 45;
    }
    let group: u64 = match n.format {
        RichNumberFormat::Decimal => 0,
        RichNumberFormat::UpperRoman => 1,
        RichNumberFormat::LowerRoman => 2,
        RichNumberFormat::LowerLatin => 3,
        RichNumberFormat::UpperLatin => 4,
        RichNumberFormat::HangulSyllable => 0,
    };
    let enc: u64 = match n.enclosure {
        RichNumberEnclosure::Dot => 0,
        RichNumberEnclosure::Parentheses => 1,
        RichNumberEnclosure::RightParenthesis => 2,
    };
    group * 3 + enc
}

fn valid_font(raw: Option<&str>) -> Option<String> {
    let s = raw?.trim();
    (!s.is_empty() && s.len() <= MAX_FONT_NAME_BYTES).then(|| s.to_string())
}

fn char_look_of(run: &RichRun, default_half_pt: u16, east_asian: bool) -> CharLook {
    let size_half_pt = run.size_half_pt.filter(|&s| s > 0 && s <= MAX_HALF_POINTS);
    let effective_size = size_half_pt.or(Some(default_half_pt));
    let font = if east_asian {
        if run.font_east_asia.is_some() {
            valid_font(run.font_east_asia.as_deref())
        } else {
            valid_font(run.font.as_deref())
        }
    } else {
        valid_font(run.font_face.as_deref()).or_else(|| valid_font(run.font.as_deref()))
    };
    let tracking_permille = run.letter_spacing_twips.map_or(0, |t| {
        i32::try_from(crate::rich_char_spacing::to_permille(t, effective_size)).unwrap_or(0)
    });
    CharLook {
        bold: run.bold,
        italic: run.italic,
        underline: run.underline,
        strike: run.strike || run.advanced.fx.double_strike,
        size_half_pt,
        font,
        color: run.color.as_deref().and_then(parse_rgb),
        highlight: run.highlight.as_deref().and_then(parse_rgb),
        script: match run.script {
            RichScript::Normal => 0,
            RichScript::Superscript => 1,
            RichScript::Subscript => 2,
        },
        tracking_permille,
    }
}

fn para_look_of(p: &RichParagraph) -> ParaLook {
    let align = p.alignment.map(|a| match a {
        RichAlignment::Left => 0,
        RichAlignment::Right => 1,
        RichAlignment::Center => 2,
        RichAlignment::Justify | RichAlignment::Distribute => 3,
    });
    let left_indent_twips = p
        .left_indent_twips
        .filter(|&t| t <= MAX_INDENT_TWIPS as u32)
        .unwrap_or(0);
    let right_indent_twips = p
        .right_indent_twips
        .filter(|&t| t <= MAX_INDENT_TWIPS as u32)
        .unwrap_or(0);
    let first_line_indent_twips = p
        .first_line_indent_twips
        .filter(|&t| t.saturating_abs() <= MAX_INDENT_TWIPS)
        .unwrap_or(0);
    let line_spacing = p.line_spacing.filter(|&s| line_spacing_fits(s));
    let space_before_twips = p
        .space_before_twips
        .map_or(0, |t| t.min(MAX_PARA_SPACING_TWIPS));
    let space_after_twips = p
        .space_after_twips
        .map_or(0, |t| t.min(MAX_PARA_SPACING_TWIPS));
    ParaLook {
        heading: p.heading_level.min(6),
        align,
        left_indent_twips,
        right_indent_twips,
        first_line_indent_twips,
        line_spacing,
        space_before_twips,
        space_after_twips,
    }
}

fn default_half_points(heading_level: u8) -> u16 {
    let pt = match usize::from(heading_level).min(6) {
        0 => BODY_POINTS,
        l => HEADING_POINTS[l - 1],
    };
    (pt * 2.0) as u16
}

struct PagesWriter {
    next_id: u64,
    doc_objects: Vec<ArchiveObject>,
    style_objects: Vec<ArchiveObject>,
    stylesheet_id: u64,
    body_para_style_id: u64,
    heading_style_ids: [u64; 6],
    none_list_style_id: u64,
    null_char_style_id: u64,
    default_col_style_id: u64,
    para_cache: BTreeMap<ParaLook, u64>,
    char_cache: BTreeMap<CharLook, u64>,
    list_cache: HashMap<ListLook, u64>,
    col_cache: HashMap<RichColumns, u64>,
    stylesheet_entries: Vec<u64>,
    named_style_ids: Vec<u64>,
    all_style_ids: Vec<u64>,
    media_files: BTreeMap<String, Vec<u8>>,
    media_datas: Vec<(u64, String, usize)>,
    media_dedup: HashMap<Vec<u8>, u64>,
    body_width_pt: f32,
    paragraphs: usize,
    runs: usize,
}

impl PagesWriter {
    fn new(start_id: u64, doc: &RichDocument, body_width_pt: f32) -> Self {
        let mut w = Self {
            next_id: start_id.max(100),
            doc_objects: Vec::new(),
            style_objects: Vec::new(),
            stylesheet_id: 0,
            body_para_style_id: 0,
            heading_style_ids: [0; 6],
            none_list_style_id: 0,
            null_char_style_id: 0,
            default_col_style_id: 0,
            para_cache: BTreeMap::new(),
            char_cache: BTreeMap::new(),
            list_cache: HashMap::new(),
            col_cache: HashMap::new(),
            stylesheet_entries: Vec::new(),
            named_style_ids: Vec::new(),
            all_style_ids: Vec::new(),
            media_files: BTreeMap::new(),
            media_datas: Vec::new(),
            media_dedup: HashMap::new(),
            body_width_pt,
            paragraphs: 0,
            runs: 0,
        };
        w.init_stylesheet(doc);
        w
    }

    fn alloc(&mut self) -> u64 {
        let id = self.next_id;
        self.next_id += 1;
        id
    }

    fn init_stylesheet(&mut self, doc: &RichDocument) {
        self.stylesheet_id = self.alloc();
        self.null_char_style_id = self.alloc();
        self.body_para_style_id = self.alloc();
        for i in 0..6 {
            self.heading_style_ids[i] = self.alloc();
        }
        self.none_list_style_id = self.alloc();
        self.default_col_style_id = self.alloc();

        // Null character style
        {
            let mut hdr = RawMessage::default();
            hdr.set_str(1, "없음");
            hdr.set_str(2, "character-style-null");
            hdr.set_bool(4, false);
            hdr.set_bytes(5, ref_bytes(self.stylesheet_id));
            let mut m = RawMessage::default();
            m.set_bytes(1, hdr.encode());
            m.set_varint(10, 0);
            self.style_objects
                .push(new_obj(self.null_char_style_id, MSG_CHAR_STYLE, m));
            self.stylesheet_entries.push(self.null_char_style_id);
            self.named_style_ids.push(self.null_char_style_id);
            self.all_style_ids.push(self.null_char_style_id);
        }

        // Body & Heading 1..=6 named paragraph styles (PD-312 Korean ISO A4 template + PD-423 RichDefaults)
        let body_font = doc
            .defaults
            .as_ref()
            .and_then(|d| d.font.as_deref())
            .filter(|f| {
                let t = f.trim();
                !t.is_empty() && t.len() <= MAX_FONT_NAME_BYTES && !t.chars().any(char::is_control)
            })
            .map(|f| f.trim())
            .unwrap_or(BODY_FONT);
        let body_pt = doc
            .defaults
            .as_ref()
            .map(|d| d.size_half_points)
            .filter(|&s| s > 0 && s <= MAX_HALF_POINTS)
            .map_or(BODY_POINTS, |s| f32::from(s) * 0.5);

        self.push_named_para_style(
            self.body_para_style_id,
            "본문",
            "text-0-paragraphstyle-Body",
            false,
            body_pt,
            body_font,
            doc.defaults.as_ref(),
        );
        for (idx, &pt) in HEADING_POINTS.iter().enumerate() {
            let level = idx + 1;
            self.push_named_para_style(
                self.heading_style_ids[idx],
                &format!("제목 {level}"),
                &format!("text-0-paragraphstyle-Heading {level}"),
                true,
                pt,
                HEADING_FONT,
                None,
            );
        }

        // None list style
        {
            let mut hdr = RawMessage::default();
            hdr.set_str(1, "없음");
            hdr.set_str(2, "text-0-liststyle-None");
            hdr.set_bool(4, false);
            hdr.set_bytes(5, ref_bytes(self.stylesheet_id));
            let mut m = RawMessage::default();
            m.set_bytes(1, hdr.encode());
            m.set_varint(10, 0);
            m.set_packed_varints(11, &[0u64; 9]);
            self.style_objects
                .push(new_obj(self.none_list_style_id, MSG_LIST_STYLE, m));
            self.stylesheet_entries.push(self.none_list_style_id);
            self.named_style_ids.push(self.none_list_style_id);
            self.all_style_ids.push(self.none_list_style_id);
        }

        // Default single-column style
        {
            let mut hdr = RawMessage::default();
            hdr.set_str(1, "단 없음");
            hdr.set_str(2, "column-style-default");
            hdr.set_bool(4, false);
            hdr.set_bytes(5, ref_bytes(self.stylesheet_id));
            let mut props = RawMessage::default();
            props.set_varint(6, 1);
            let mut m = RawMessage::default();
            m.set_bytes(1, hdr.encode());
            m.set_varint(10, 1);
            m.set_bytes(11, props.encode());
            self.style_objects
                .push(new_obj(self.default_col_style_id, MSG_COLUMN_STYLE, m));
            self.stylesheet_entries.push(self.default_col_style_id);
            self.named_style_ids.push(self.default_col_style_id);
            self.all_style_ids.push(self.default_col_style_id);
        }

        // Standard auxiliary styles (shape 3016, toc 2025, theme 10001, default cell style 6004)
        for (ty, name, ident) in [
            (MSG_TOC_STYLE, "목차", "toc-style-default"),
            (MSG_SHAPE_STYLE, "도형", "shape-style-default"),
            (MSG_THEME, "테마", "theme-default"),
            (MSG_CELL_STYLE, "표 셀", "cell-style-default"),
        ] {
            let sid = self.alloc();
            let mut hdr = RawMessage::default();
            hdr.set_str(1, name);
            hdr.set_str(2, ident);
            hdr.set_bool(4, false);
            hdr.set_bytes(5, ref_bytes(self.stylesheet_id));
            let mut m = RawMessage::default();
            m.set_bytes(1, hdr.encode());
            m.set_varint(10, 0);
            if ty == MSG_CELL_STYLE {
                m.set_bytes(11, RawMessage::default().encode());
            }
            self.style_objects.push(new_obj(sid, ty, m));
            self.stylesheet_entries.push(sid);
            self.named_style_ids.push(sid);
            self.all_style_ids.push(sid);
        }
        for (cname, cident, cbold, cital) in [
            ("강조", "text-0-characterstyle-Emphasis", false, true),
            ("강한 강조", "text-0-characterstyle-Strong", true, false),
            ("밑줄", "text-0-characterstyle-Underline", false, false),
            ("취소선", "text-0-characterstyle-Strike", false, false),
            ("링크", "text-0-characterstyle-Link", false, false),
            (
                "각주 참조",
                "text-0-characterstyle-FootnoteRef",
                false,
                false,
            ),
        ] {
            let cid = self.alloc();
            let mut hdr = RawMessage::default();
            hdr.set_str(1, cname);
            hdr.set_str(2, cident);
            hdr.set_bool(4, false);
            hdr.set_bytes(5, ref_bytes(self.stylesheet_id));
            let mut bag = RawMessage::default();
            bag.set_varint(1, u64::from(cbold));
            bag.set_varint(2, u64::from(cital));
            let mut m = RawMessage::default();
            m.set_bytes(1, hdr.encode());
            m.set_varint(10, 2);
            m.set_bytes(11, bag.encode());
            self.style_objects.push(new_obj(cid, MSG_CHAR_STYLE, m));
            self.stylesheet_entries.push(cid);
            self.named_style_ids.push(cid);
            self.all_style_ids.push(cid);
        }
        for (pname, pident, pbold, ppt) in [
            ("제목", "text-0-paragraphstyle-Title", true, 24.0),
            ("부제목", "text-0-paragraphstyle-Subtitle", false, 15.0),
            ("머리글", "text-0-paragraphstyle-Header", false, 10.0),
            ("바닥글", "text-0-paragraphstyle-Footer", false, 10.0),
            ("각주", "text-0-paragraphstyle-Footnote", false, 9.0),
            ("캡션", "text-0-paragraphstyle-Caption", false, 10.0),
            ("인용문", "text-0-paragraphstyle-Quote", false, 11.0),
            ("목록", "text-0-paragraphstyle-List", false, 11.0),
            ("표 본문", "text-0-paragraphstyle-TableBody", false, 10.0),
            ("표 머리글", "text-0-paragraphstyle-TableHeader", true, 10.0),
        ] {
            let pid = self.alloc();
            self.push_named_para_style(
                pid,
                pname,
                pident,
                pbold,
                ppt,
                if pbold { HEADING_FONT } else { BODY_FONT },
                None,
            );
        }
    }

    #[allow(
        clippy::too_many_arguments,
        reason = "named paragraph style builder parameters"
    )]
    fn push_named_para_style(
        &mut self,
        id: u64,
        name: &str,
        ident: &str,
        bold: bool,
        size_pt: f32,
        font: &str,
        defaults: Option<&crate::RichDefaults>,
    ) {
        let mut hdr = RawMessage::default();
        hdr.set_str(1, name);
        hdr.set_str(2, ident);
        hdr.set_bool(4, false);
        hdr.set_bytes(5, ref_bytes(self.stylesheet_id));

        let mut char_bag = RawMessage::default();
        char_bag.set_varint(1, u64::from(bold));
        char_bag.set_varint(2, 0);
        char_bag.set_f32(3, size_pt);
        char_bag.set_str(5, font);
        char_bag.set_bytes(7, srgb_color_bytes([0, 0, 0]));
        char_bag.set_varint(11, 0);
        char_bag.set_varint(12, 0);

        let mut para_bag = RawMessage::default();
        let align_code = defaults
            .and_then(|d| d.alignment)
            .map_or(4u64, |a| match a {
                RichAlignment::Left => 0,
                RichAlignment::Right => 1,
                RichAlignment::Center => 2,
                RichAlignment::Justify | RichAlignment::Distribute => 3,
            });
        para_bag.set_varint(1, align_code);
        let tab_pt = defaults
            .map(|d| d.tab_stop_twips)
            .filter(|&t| t > 0)
            .map_or(DEFAULT_TAB_STOPS_PT, |t| {
                (t.min(28_800) as f32 / TWIPS_PER_POINT).clamp(1.0, 1_440.0)
            });
        para_bag.set_f32(4, tab_pt);
        if let Some(d) = defaults {
            if d.line_240ths > 0 && d.line_240ths != 240 {
                let pct = ((f64::from(d.line_240ths) * 100.0) / 240.0)
                    .round()
                    .clamp(50.0, 1000.0) as f32;
                let mut sp = RawMessage::default();
                sp.set_varint(1, 0);
                sp.set_f32(2, pct / 100.0);
                para_bag.set_bytes(13, sp.encode());
            }
            if d.space_after_twips > 0 {
                let clamped = d.space_after_twips.min(MAX_PARA_SPACING_TWIPS);
                para_bag.set_f32(20, clamped as f32 / TWIPS_PER_POINT);
            }
            if d.space_before_twips > 0 {
                let clamped = d.space_before_twips.min(MAX_PARA_SPACING_TWIPS);
                para_bag.set_f32(21, clamped as f32 / TWIPS_PER_POINT);
            }
        }

        let mut m = RawMessage::default();
        m.set_bytes(1, hdr.encode());
        m.set_varint(10, 9);
        m.set_bytes(11, char_bag.encode());
        m.set_bytes(12, para_bag.encode());
        self.style_objects.push(new_obj(id, MSG_PARA_STYLE, m));
        self.stylesheet_entries.push(id);
        self.named_style_ids.push(id);
        self.all_style_ids.push(id);
    }

    fn para_style_id(&mut self, look: &ParaLook) -> u64 {
        let base_id = if look.heading == 0 {
            self.body_para_style_id
        } else {
            self.heading_style_ids[usize::from(look.heading - 1)]
        };
        if look.align.is_none()
            && look.left_indent_twips == 0
            && look.right_indent_twips == 0
            && look.first_line_indent_twips == 0
            && look.line_spacing.is_none()
            && look.space_before_twips == 0
            && look.space_after_twips == 0
        {
            return base_id;
        }
        if let Some(&id) = self.para_cache.get(look) {
            return id;
        }
        let id = self.alloc();
        let mut hdr = RawMessage::default();
        hdr.set_bytes(3, ref_bytes(base_id));
        hdr.set_bool(4, true);
        hdr.set_bytes(5, ref_bytes(self.stylesheet_id));

        let mut pp = RawMessage::default();
        let mut overrides = 0u64;
        if let Some(a) = look.align {
            pp.set_varint(1, u64::from(a));
            overrides += 1;
        }
        if look.first_line_indent_twips != 0 {
            pp.set_f32(7, look.first_line_indent_twips as f32 / TWIPS_PER_POINT);
            overrides += 1;
        }
        if look.left_indent_twips > 0 {
            pp.set_f32(11, look.left_indent_twips as f32 / TWIPS_PER_POINT);
            overrides += 1;
        }
        if look.right_indent_twips > 0 {
            pp.set_f32(19, look.right_indent_twips as f32 / TWIPS_PER_POINT);
            overrides += 1;
        }
        if let Some(ls) = look.line_spacing {
            let mut sp = RawMessage::default();
            match ls {
                RichLineSpacing::Multiple(pct) => {
                    sp.set_varint(1, 0);
                    sp.set_f32(2, f32::from(pct) / 100.0);
                }
                RichLineSpacing::AtLeast(tw) => {
                    sp.set_varint(1, 1);
                    sp.set_f32(2, f32::from(tw) / TWIPS_PER_POINT);
                }
                RichLineSpacing::Exact(tw) => {
                    sp.set_varint(1, 2);
                    sp.set_f32(2, f32::from(tw) / TWIPS_PER_POINT);
                }
                RichLineSpacing::Between(tw) => {
                    sp.set_varint(1, 4);
                    sp.set_f32(2, f32::from(tw) / TWIPS_PER_POINT);
                }
            }
            pp.set_bytes(13, sp.encode());
            overrides += 1;
        }
        if look.space_after_twips > 0 {
            pp.set_f32(20, look.space_after_twips as f32 / TWIPS_PER_POINT);
            overrides += 1;
        }
        if look.space_before_twips > 0 {
            pp.set_f32(21, look.space_before_twips as f32 / TWIPS_PER_POINT);
            overrides += 1;
        }

        let mut m = RawMessage::default();
        m.set_bytes(1, hdr.encode());
        m.set_varint(10, overrides);
        m.set_bytes(12, pp.encode());
        self.style_objects.push(new_obj(id, MSG_PARA_STYLE, m));
        self.all_style_ids.push(id);
        self.para_cache.insert(look.clone(), id);
        id
    }

    fn char_style_id(&mut self, look: &CharLook) -> Option<u64> {
        if look.is_plain() {
            return None;
        }
        if let Some(&id) = self.char_cache.get(look) {
            return Some(id);
        }
        let id = self.alloc();
        let mut hdr = RawMessage::default();
        hdr.set_bytes(3, ref_bytes(self.null_char_style_id));
        hdr.set_bool(4, true);
        hdr.set_bytes(5, ref_bytes(self.stylesheet_id));

        let mut cp = RawMessage::default();
        let mut overrides = 0u64;
        if look.bold {
            cp.set_varint(1, 1);
            overrides += 1;
        }
        if look.italic {
            cp.set_varint(2, 1);
            overrides += 1;
        }
        if let Some(sz) = look.size_half_pt {
            cp.set_f32(3, f32::from(sz) * 0.5);
            overrides += 1;
        }
        if let Some(ref f) = look.font {
            cp.set_str(5, f);
            overrides += 1;
        }
        if let Some(c) = look.color {
            cp.set_bytes(7, srgb_color_bytes(c));
            overrides += 1;
        }
        if look.script != 0 {
            cp.set_varint(10, u64::from(look.script));
            overrides += 1;
        }
        if look.underline {
            cp.set_varint(11, 1);
            overrides += 1;
        }
        if look.strike {
            cp.set_varint(12, 1);
            overrides += 1;
        }
        if let Some(h) = look.highlight {
            let hl_bytes = srgb_color_bytes(h);
            cp.set_bytes(26, hl_bytes.clone());
            cp.set_bytes(46, hl_bytes);
            overrides += 1;
        }
        if look.tracking_permille != 0 {
            cp.set_f32(27, (look.tracking_permille as f64 / 1000.0) as f32);
            overrides += 1;
        }

        let mut m = RawMessage::default();
        m.set_bytes(1, hdr.encode());
        m.set_varint(10, overrides);
        m.set_bytes(11, cp.encode());
        self.style_objects.push(new_obj(id, MSG_CHAR_STYLE, m));
        self.all_style_ids.push(id);
        self.char_cache.insert(look.clone(), id);
        Some(id)
    }

    fn list_style_id(&mut self, look: ListLook) -> u64 {
        if let Some(&id) = self.list_cache.get(&look) {
            return id;
        }
        let id = self.alloc();
        let mut hdr = RawMessage::default();
        hdr.set_bytes(3, ref_bytes(self.none_list_style_id));
        hdr.set_bool(4, true);
        hdr.set_bytes(5, ref_bytes(self.stylesheet_id));

        let mut m = RawMessage::default();
        m.set_bytes(1, hdr.encode());
        m.set_varint(10, 1);
        match look {
            ListLook::Bullet => {
                m.set_packed_varints(11, &[2u64; 9]);
            }
            ListLook::Ordered(num) => {
                let code = num.map_or(0, list_number_code);
                m.set_packed_varints(11, &[3u64; 9]);
                m.set_packed_varints(15, &[code; 9]);
            }
        }
        self.style_objects.push(new_obj(id, MSG_LIST_STYLE, m));
        self.all_style_ids.push(id);
        self.list_cache.insert(look, id);
        id
    }

    fn column_style_id(&mut self, cols: RichColumns) -> u64 {
        if cols.count < 2 {
            return self.default_col_style_id;
        }
        if let Some(&id) = self.col_cache.get(&cols) {
            return id;
        }
        let id = self.alloc();
        let mut hdr = RawMessage::default();
        hdr.set_bytes(3, ref_bytes(self.default_col_style_id));
        hdr.set_bool(4, true);
        hdr.set_bytes(5, ref_bytes(self.stylesheet_id));

        let body_twips = (self.body_width_pt * TWIPS_PER_POINT).max(1.0);
        let gap_frac = (f32::from(cols.gap_twips) / body_twips).clamp(0.0, 0.9);
        let mut cols_msg = RawMessage::default();
        if cols.equal {
            let mut eq = RawMessage::default();
            eq.set_varint(1, u64::from(cols.count));
            if gap_frac > 0.0 {
                eq.set_f32(2, gap_frac);
            }
            cols_msg.set_bytes(1, eq.encode());
        } else {
            let mut uneq = RawMessage::default();
            let following: Vec<Vec<u8>> = (1..cols.count)
                .map(|_| {
                    let mut f = RawMessage::default();
                    if gap_frac > 0.0 {
                        f.set_f32(1, gap_frac);
                    }
                    f.encode()
                })
                .collect();
            uneq.replace_repeated_bytes(2, following);
            cols_msg.set_bytes(2, uneq.encode());
        }
        let mut props = RawMessage::default();
        props.set_bytes(7, cols_msg.encode());
        let mut m = RawMessage::default();
        m.set_bytes(1, hdr.encode());
        m.set_varint(10, 1);
        m.set_bytes(11, props.encode());
        self.style_objects.push(new_obj(id, MSG_COLUMN_STYLE, m));
        self.all_style_ids.push(id);
        self.col_cache.insert(cols, id);
        id
    }

    fn add_image_attachment(&mut self, img: &RichImage) -> u64 {
        let data_id = if let Some(&existing) = self.media_dedup.get(img.bytes()) {
            existing
        } else {
            let id = self.alloc();
            let seq = self.media_datas.len() + 1;
            let ext = match img.format() {
                RichImageFormat::Png => "png",
                RichImageFormat::Jpeg => "jpg",
            };
            let fname = format!("image-{seq}.{ext}");
            self.media_files
                .insert(format!("Data/{fname}"), img.bytes().to_vec());
            self.media_datas.push((id, fname, img.bytes().len()));
            self.media_dedup.insert(img.bytes().to_vec(), id);
            id
        };

        let img_id = self.alloc();
        let att_id = self.alloc();
        let (w_emu, h_emu) = img.display_emu();
        let w_pt = ((w_emu as f64) / EMU_PER_POINT).max(1.0) as f32;
        let h_pt = ((h_emu as f64) / EMU_PER_POINT).max(1.0) as f32;

        let mut size_msg = RawMessage::default();
        size_msg.set_f32(1, w_pt);
        size_msg.set_f32(2, h_pt);
        let mut geom_msg = RawMessage::default();
        geom_msg.set_bytes(2, size_msg.encode());
        let mut drawable_msg = RawMessage::default();
        drawable_msg.set_bytes(1, geom_msg.encode());
        if !img.alt().is_empty() {
            drawable_msg.set_str(8, img.alt());
        }
        let mut data_ref = RawMessage::default();
        data_ref.set_varint(1, data_id);

        let mut img_msg = RawMessage::default();
        img_msg.set_bytes(1, drawable_msg.encode());
        img_msg.set_bytes(11, data_ref.encode());
        self.doc_objects.push(new_obj(img_id, MSG_IMAGE, img_msg));

        let mut att_msg = RawMessage::default();
        att_msg.set_bytes(1, ref_bytes(img_id));
        self.doc_objects
            .push(new_obj(att_id, MSG_DRAWABLE_ATTACHMENT, att_msg));
        att_id
    }

    fn add_table_attachment(
        &mut self,
        table: &RichTable,
        anchor_u16: u32,
    ) -> Result<Option<u64>, ConsorsOfficeError> {
        let rows = table.rows.len();
        let cols = table.column_count();
        if rows == 0 || cols == 0 {
            return Ok(None);
        }
        if rows > super::read_table::MAX_TABLE_ROWS
            || cols > super::read_table::MAX_TABLE_COLS
            || rows
                .checked_mul(cols)
                .is_none_or(|n| n > super::read_table::MAX_TABLE_CELLS)
        {
            return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                "Pages 저장 표 크기가 허용 상한을 초과했습니다.".to_string(),
            ));
        }
        let att_id = self.alloc();
        let info_id = self.alloc();
        let model_id = self.alloc();
        let tile_id = self.alloc();
        let string_table_id = self.alloc();

        let explicit_widths_pt: Option<Vec<f32>> = table.validated_col_widths().map(|valid| {
            valid
                .iter()
                .map(|&tw| (tw as f32 / TWIPS_PER_POINT).max(12.0))
                .collect()
        });
        let col_widths_pt: Vec<f32> = if let Some(ref w) = explicit_widths_pt {
            w.clone()
        } else {
            let each = (self.body_width_pt / cols as f32).max(36.0);
            vec![each; cols]
        };
        let total_width_pt: f32 = col_widths_pt.iter().sum::<f32>().max(self.body_width_pt);
        let default_col_w = (total_width_pt / cols as f32).max(36.0);
        let total_height_pt = (rows as f32) * 22.0;

        let mut pgx_tbl = PagesTable {
            attachment_id: ObjectId(att_id),
            table_info_id: ObjectId(info_id),
            table_model_id: ObjectId(model_id),
            tile_id: ObjectId(tile_id),
            string_table_id: ObjectId(string_table_id),
            anchor_utf16: anchor_u16,
            name: "표".to_string(),
            rows: rows as u32,
            cols: cols as u32,
            header_rows: 0,
            repeat_header_rows: false,
            col_widths_pt: col_widths_pt.clone(),
            default_row_height_pt: 22.0,
            cells: BTreeMap::new(),
            ext: TableRichMetadata::default(),
        };

        let merge_map: HashMap<(u32, u32), (u16, u16)> = table
            .merges
            .iter()
            .filter(|m| {
                (m.row as usize) < rows
                    && (m.col as usize) < cols
                    && (m.row_span > 1 || m.col_span > 1)
            })
            .map(|m| ((m.row, m.col), (m.row_span as u16, m.col_span as u16)))
            .collect();

        for (r, row) in table.rows.iter().enumerate() {
            for c in 0..cols {
                let text = row.get(c).map(String::as_str).unwrap_or("");
                let mut cell = TableCell::text(text);
                cell.align = CellAlign::Auto;
                if let Some(&(rs, cs)) = merge_map.get(&(r as u32, c as u32)) {
                    cell.row_span = rs;
                    cell.col_span = cs;
                }
                pgx_tbl.set_cell(r as u32, c as u32, cell);
            }
        }

        let valid_styles = table.validated_cell_styles();
        for style_entry in &valid_styles {
            let pos = (style_entry.row, style_entry.col);
            if let Some(rgb) = style_entry.fill.rgb() {
                let rgba = (rgb << 8) | 0xFF;
                pgx_tbl.ext.rich_styles.insert(
                    pos,
                    TableRichCellStyle {
                        bg_rgba: Some(rgba),
                        vert_align: BncVertAlign::Middle,
                        ..TableRichCellStyle::default()
                    },
                );
            }
            let b = cell_borders_to_box(style_entry.borders);
            if b.top.is_some() || b.right.is_some() || b.bottom.is_some() || b.left.is_some() {
                pgx_tbl.ext.borders.insert(pos, b);
            }
        }

        let mut objs = encode_table_archive_objects(&pgx_tbl);
        let max_used = objs.iter().map(|o| o.id.0).max().unwrap_or(self.next_id);
        if max_used >= self.next_id {
            self.next_id = max_used + 1;
        }
        // Remove any `pgx2`-generated `6006`/`6305`/`6306` objects before emitting our
        // exact IWA `6006` column-width bucket and 4-axis `6305`/`6306` stroke sidecar.
        objs.retain(|o| {
            !matches!(
                o.primary_type(),
                Some(MSG_HEADER_BUCKET | MSG_STROKE_SIDECAR | MSG_STROKE_LAYER)
            )
        });

        // Build tile_id_map (tile ObjectId -> tile bucket index) before mutating model/store.
        let mut tile_bucket_by_id: HashMap<u64, u32> = HashMap::new();
        if let Some(model_obj) = objs.iter().find(|o| o.id.0 == model_id) {
            if let Some(mm) = model_obj.primary_message() {
                if let Some(store_b) = mm.get_bytes(4) {
                    if let Ok(store) = RawMessage::decode(store_b) {
                        if let Some(tiles_b) = store.get_bytes(3) {
                            if let Ok(tiles) = RawMessage::decode(tiles_b) {
                                for raw_te in tiles.get_all_bytes(1) {
                                    if let Ok(te) = RawMessage::decode(raw_te) {
                                        let bucket = te.get_varint(1).unwrap_or(0) as u32;
                                        if let Some(tid_b) = te.get_bytes(2) {
                                            if let Ok(tid) =
                                                pgx2::pgx2_wire::decode_reference(tid_b)
                                            {
                                                tile_bucket_by_id.insert(tid.0, bucket);
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }

        // Emit `6006` column header bucket when explicit column widths exist.
        let mut col_bucket_id_opt = None;
        if let Some(ref widths_pt) = explicit_widths_pt {
            let bid = self.alloc();
            let mut entries = Vec::with_capacity(widths_pt.len());
            for (idx, &w_pt) in widths_pt.iter().enumerate() {
                let mut e = RawMessage::default();
                e.set_varint(1, idx as u64);
                e.set_f32(2, w_pt);
                entries.push(e.encode());
            }
            let mut bm = RawMessage::default();
            bm.replace_repeated_bytes(2, entries);
            objs.push(new_obj(bid, MSG_HEADER_BUCKET, bm));
            col_bucket_id_opt = Some(bid);
        }

        // Emit `6007` TST.MergeRegionMap when merges exist.
        let mut merge_map_id_opt = None;
        if !merge_map.is_empty() {
            let mid = self.alloc();
            let mut entries = Vec::with_capacity(merge_map.len());
            let mut sorted_merges: Vec<_> = merge_map.iter().collect();
            sorted_merges.sort_by_key(|(&(r, c), _)| (r, c));
            for (&(r, c), &(rs, cs)) in sorted_merges {
                let mut e = RawMessage::default();
                e.set_varint(1, (u64::from(r) << 16) | u64::from(c));
                e.set_varint(2, (u64::from(rs) << 16) | u64::from(cs));
                entries.push(e.encode());
            }
            let mut mm = RawMessage::default();
            mm.replace_repeated_bytes(1, entries);
            objs.push(new_obj(mid, MSG_MERGE_MAP, mm));
            merge_map_id_opt = Some(mid);
        }

        // Emit `6004` cell styles + `6005` style list for fills, and `6305`/`6306` stroke sidecar for borders.
        let mut fill_style_list_id = None;
        let mut cell_fill_key_by_coord: BTreeMap<(u32, u32), u32> = BTreeMap::new();
        {
            let mut fill_to_key: HashMap<u32, u32> = HashMap::new();
            let mut style_entries: Vec<Vec<u8>> = Vec::new();
            for st in &valid_styles {
                if let Some(rgb) = st.fill.rgb() {
                    let key = if let Some(&k) = fill_to_key.get(&rgb) {
                        k
                    } else {
                        let k = (fill_to_key.len() as u32) + 1;
                        let sid = self.alloc();
                        let mut hdr = RawMessage::default();
                        hdr.set_bytes(3, ref_bytes(self.stylesheet_id));
                        hdr.set_bool(4, true);
                        hdr.set_bytes(5, ref_bytes(self.stylesheet_id));
                        let mut fill_msg = RawMessage::default();
                        fill_msg.set_bytes(
                            1,
                            srgb_color_bytes([
                                ((rgb >> 16) & 0xFF) as u8,
                                ((rgb >> 8) & 0xFF) as u8,
                                (rgb & 0xFF) as u8,
                            ]),
                        );
                        let mut props = RawMessage::default();
                        props.set_bytes(1, fill_msg.encode());
                        let mut sm = RawMessage::default();
                        sm.set_bytes(1, hdr.encode());
                        sm.set_varint(10, 1);
                        sm.set_bytes(11, props.encode());
                        objs.push(new_obj(sid, MSG_CELL_STYLE, sm));
                        let mut ent = RawMessage::default();
                        ent.set_varint(1, u64::from(k));
                        ent.set_varint(2, 1);
                        ent.set_bytes(5, ref_bytes(sid));
                        style_entries.push(ent.encode());
                        fill_to_key.insert(rgb, k);
                        k
                    };
                    cell_fill_key_by_coord.insert((st.row, st.col), key);
                }
            }
            if !style_entries.is_empty() {
                let lid = self.alloc();
                let mut lm = RawMessage::default();
                lm.set_varint(1, 5);
                lm.replace_repeated_bytes(3, style_entries);
                objs.push(new_obj(lid, 6005, lm));
                fill_style_list_id = Some(lid);
            }
        }

        // Emit `6305` / `6306` stroke sidecar for borders (fields 4=left_col, 5=right_col, 6=top_row, 7=bottom_row).
        let mut sidecar_id_opt = None;
        {
            let mut left_edges: BTreeMap<usize, BTreeMap<usize, TableBorderEdge>> = BTreeMap::new();
            let mut right_edges: BTreeMap<usize, BTreeMap<usize, TableBorderEdge>> =
                BTreeMap::new();
            let mut top_edges: BTreeMap<usize, BTreeMap<usize, TableBorderEdge>> = BTreeMap::new();
            let mut bottom_edges: BTreeMap<usize, BTreeMap<usize, TableBorderEdge>> =
                BTreeMap::new();
            for st in &valid_styles {
                let r = st.row as usize;
                let c = st.col as usize;
                if encode_tsd_stroke(st.borders.left).is_some() {
                    left_edges.entry(c).or_default().insert(r, st.borders.left);
                }
                if encode_tsd_stroke(st.borders.right).is_some() {
                    right_edges
                        .entry(c)
                        .or_default()
                        .insert(r, st.borders.right);
                }
                if encode_tsd_stroke(st.borders.top).is_some() {
                    top_edges.entry(r).or_default().insert(c, st.borders.top);
                }
                if encode_tsd_stroke(st.borders.bottom).is_some() {
                    bottom_edges
                        .entry(r)
                        .or_default()
                        .insert(c, st.borders.bottom);
                }
            }
            if !left_edges.is_empty()
                || !right_edges.is_empty()
                || !top_edges.is_empty()
                || !bottom_edges.is_empty()
            {
                let mut build_layers =
                    |edges: BTreeMap<usize, BTreeMap<usize, TableBorderEdge>>| {
                        let mut refs = Vec::new();
                        for (line_idx, cells_map) in edges {
                            let lid = self.alloc();
                            let mut runs = Vec::new();
                            for (pos, edge) in cells_map {
                                if let Some(sb) = encode_tsd_stroke(edge) {
                                    let mut rm = RawMessage::default();
                                    rm.set_varint(1, pos as u64);
                                    rm.set_varint(2, 1);
                                    rm.set_bytes(3, sb);
                                    rm.set_varint(4, 1);
                                    runs.push(rm.encode());
                                }
                            }
                            let mut lm = RawMessage::default();
                            lm.set_varint(1, line_idx as u64);
                            lm.replace_repeated_bytes(2, runs);
                            objs.push(new_obj(lid, MSG_STROKE_LAYER, lm));
                            refs.push(ref_bytes(lid));
                        }
                        refs
                    };
                let left_refs = build_layers(left_edges);
                let right_refs = build_layers(right_edges);
                let top_refs = build_layers(top_edges);
                let bottom_refs = build_layers(bottom_edges);
                let sc_id = self.alloc();
                let mut sc = RawMessage::default();
                sc.set_varint(1, 1);
                sc.set_varint(2, cols as u64);
                sc.set_varint(3, rows as u64);
                if !left_refs.is_empty() {
                    sc.replace_repeated_bytes(4, left_refs);
                }
                if !right_refs.is_empty() {
                    sc.replace_repeated_bytes(5, right_refs);
                }
                if !top_refs.is_empty() {
                    sc.replace_repeated_bytes(6, top_refs);
                }
                if !bottom_refs.is_empty() {
                    sc.replace_repeated_bytes(7, bottom_refs);
                }
                objs.push(new_obj(sc_id, MSG_STROKE_SIDECAR, sc));
                sidecar_id_opt = Some(sc_id);
            }
        }

        // Patch `6000` drawable geometry size `(total_width_pt, total_height_pt)`.
        if let Some(info_obj) = objs.iter_mut().find(|o| o.id.0 == info_id) {
            if let Some(im) = info_obj.primary_message_mut() {
                let mut sz = RawMessage::default();
                sz.set_f32(1, total_width_pt);
                sz.set_f32(2, total_height_pt);
                let mut geom = RawMessage::default();
                geom.set_bytes(2, sz.encode());
                let mut drawable = RawMessage::default();
                drawable.set_bytes(1, geom.encode());
                im.set_bytes(1, drawable.encode());
            }
        }

        // Patch `6001` model UUID, default row height (f32 field 8), default col width (f32 field 9),
        // sidecar ref (field 49), and data_store refs (col bucket 2, fill style list 5, merge map 13).
        if let Some(model_obj) = objs.iter_mut().find(|o| o.id.0 == model_id) {
            if let Some(mm) = model_obj.primary_message_mut() {
                let uuid = format!("00000000-0000-4000-8000-{model_id:012x}");
                mm.set_str(1, &uuid);
                mm.set_f32(8, 22.0);
                mm.set_f32(9, default_col_w);
                if let Some(sc_id) = sidecar_id_opt {
                    mm.set_bytes(49, ref_bytes(sc_id));
                }
                if let Some(store_b) = mm.get_bytes(4).map(ToOwned::to_owned) {
                    if let Ok(mut store) = RawMessage::decode(&store_b) {
                        if let Some(bid) = col_bucket_id_opt {
                            store.set_bytes(2, ref_bytes(bid));
                        }
                        if let Some(flid) = fill_style_list_id {
                            store.set_bytes(5, ref_bytes(flid));
                        }
                        if let Some(mid) = merge_map_id_opt {
                            store.set_bytes(13, ref_bytes(mid));
                        }
                        sort_msg_fields(&mut store);
                        mm.set_bytes(4, store.encode());
                    }
                }
            }
        }

        // Patch tile cells with `BNC_FLAG_STYLE_KEY` for fill styles.
        if !cell_fill_key_by_coord.is_empty() {
            patch_tile_cells_u32_slot(
                &mut objs,
                &tile_bucket_by_id,
                &cell_fill_key_by_coord,
                pgx2::pgx2_table::BNC_FLAG_STYLE_KEY,
                None,
            );
        }

        // Attach cell hyperlinks via rich-text payloads (`6218`) with exact UTF-16 ranges.
        let valid_links: Vec<(u32, u32, u32, u32, String)> = table
            .validated_links()
            .into_iter()
            .filter_map(|l| {
                valid_pages_link(&l.url).map(|u| (l.row, l.col, l.start, l.end, u.to_string()))
            })
            .collect();
        if !valid_links.is_empty() {
            self.attach_table_cell_links(
                &mut objs,
                model_id,
                &tile_bucket_by_id,
                table,
                &valid_links,
            );
        }

        let live_ids: HashSet<u64> = objs.iter().map(|o| o.id.0).collect();
        for obj in &mut objs {
            for (mi, _) in &mut obj.messages {
                mi.object_references.retain(|r| live_ids.contains(&r.0));
            }
            sort_object_fields_deep(obj);
        }

        self.doc_objects.extend(objs);
        Ok(Some(att_id))
    }

    fn attach_table_cell_links(
        &mut self,
        table_objs: &mut Vec<ArchiveObject>,
        model_id: u64,
        tile_bucket_by_id: &HashMap<u64, u32>,
        table: &RichTable,
        links: &[(u32, u32, u32, u32, String)],
    ) {
        type CellLinkMap<'a> = BTreeMap<(u32, u32), Vec<(u32, u32, &'a str)>>;
        let mut by_cell: CellLinkMap<'_> = BTreeMap::new();
        for (r, c, s, e, url) in links {
            by_cell
                .entry((*r, *c))
                .or_default()
                .push((*s, *e, url.as_str()));
        }

        let mut rt_entries: Vec<Vec<u8>> = Vec::new();
        let mut coord_to_key: BTreeMap<(u32, u32), u32> = BTreeMap::new();
        for (idx, ((r, c), cell_links)) in by_cell.into_iter().enumerate() {
            let key = (idx as u32) + 1;
            let text = table
                .rows
                .get(r as usize)
                .and_then(|row| row.get(c as usize))
                .map(String::as_str)
                .unwrap_or("");
            let mut link_table_entries: Vec<(u64, Option<u64>)> = Vec::new();
            for (start_b, end_b, url) in cell_links {
                let s_b = (start_b as usize).min(text.len());
                let e_b = (end_b as usize).min(text.len());
                if s_b >= e_b || !text.is_char_boundary(s_b) || !text.is_char_boundary(e_b) {
                    continue;
                }
                let s_u16 = text[..s_b].encode_utf16().count() as u64;
                let e_u16 = text[..e_b].encode_utf16().count() as u64;
                let hl_id = self.alloc();
                let mut hl_msg = RawMessage::default();
                hl_msg.set_str(2, url);
                table_objs.push(new_obj(hl_id, MSG_HYPERLINK_FIELD, hl_msg));
                link_table_entries.push((s_u16, Some(hl_id)));
                link_table_entries.push((e_u16, None));
            }
            if link_table_entries.is_empty() {
                continue;
            }
            let st_id = self.alloc();
            let mut st_msg = RawMessage::default();
            st_msg.set_str(3, text);
            st_msg.set_bytes(11, encode_ref_table(&link_table_entries));
            table_objs.push(new_obj(st_id, MSG_STORAGE, st_msg));

            let payload_id = self.alloc();
            let mut pl_msg = RawMessage::default();
            pl_msg.set_bytes(1, ref_bytes(st_id));
            table_objs.push(new_obj(payload_id, 6218, pl_msg));

            let mut entry = RawMessage::default();
            entry.set_varint(1, u64::from(key));
            entry.set_varint(2, 1);
            entry.set_bytes(9, ref_bytes(payload_id));
            rt_entries.push(entry.encode());
            coord_to_key.insert((r, c), key);
        }
        if rt_entries.is_empty() {
            return;
        }

        let rt_list_id = self.alloc();
        let mut rt_list = RawMessage::default();
        rt_list.set_varint(1, 8);
        rt_list.replace_repeated_bytes(3, rt_entries);
        table_objs.push(new_obj(rt_list_id, 6005, rt_list));

        if let Some(model_obj) = table_objs.iter_mut().find(|o| o.id.0 == model_id) {
            if let Some(mm) = model_obj.primary_message_mut() {
                if let Some(store_bytes) = mm.get_bytes(4).map(ToOwned::to_owned) {
                    if let Ok(mut store) = RawMessage::decode(&store_bytes) {
                        store.set_bytes(17, ref_bytes(rt_list_id));
                        sort_msg_fields(&mut store);
                        mm.set_bytes(4, store.encode());
                    }
                }
            }
        }
        // Tag linked cells across ALL tiles (bucket * 256 + row_idx) as CELL_TYPE_RICH_TEXT (9)
        // with `BNC_FLAG_RICH_TEXT_KEY` -> `rtk`.
        patch_tile_cells_u32_slot(
            table_objs,
            tile_bucket_by_id,
            &coord_to_key,
            pgx2::pgx2_table::BNC_FLAG_RICH_TEXT_KEY,
            Some(9),
        );
    }

    fn add_chart_attachment(&mut self, chart: &RichDocChart) -> Option<u64> {
        if !chart.is_valid() {
            return None;
        }
        let chart_id = self.alloc();
        let att_id = self.alloc();

        let kind_code: u64 = match chart.kind {
            crate::ChartKind::Column | crate::ChartKind::Stock => 1,
            crate::ChartKind::Bar => 2,
            crate::ChartKind::Line => 3,
            crate::ChartKind::Pie => 5,
            crate::ChartKind::Scatter => 9,
            crate::ChartKind::Combo => 10,
            crate::ChartKind::Bubble => 22,
            crate::ChartKind::Doughnut => 25,
            crate::ChartKind::Radar => 27,
        };

        let mut grid = RawMessage::default();
        let row_names: Vec<Vec<u8>> = chart
            .categories
            .iter()
            .map(|c| c.as_bytes().to_vec())
            .collect();
        let col_names: Vec<Vec<u8>> = chart
            .series
            .iter()
            .map(|s| s.name.as_bytes().to_vec())
            .collect();
        grid.replace_repeated_bytes(1, row_names);
        grid.replace_repeated_bytes(2, col_names);

        let mut row_msgs = Vec::with_capacity(chart.categories.len());
        for r in 0..chart.categories.len() {
            let mut rm = RawMessage::default();
            let mut vals = Vec::with_capacity(chart.series.len());
            for s in &chart.series {
                if let Some(v) = s.values.get(r).copied() {
                    let mut vm = RawMessage::default();
                    vm.set_f64(1, v.get());
                    vals.push(vm.encode());
                } else {
                    vals.push(Vec::new());
                }
            }
            rm.replace_repeated_bytes(1, vals);
            row_msgs.push(rm.encode());
        }
        grid.replace_repeated_bytes(3, row_msgs);

        let mut ext = RawMessage::default();
        ext.set_varint(1, kind_code);
        ext.set_bytes(7, grid.encode());

        let mut drawable_msg = RawMessage::default();
        if !chart.title.trim().is_empty() {
            let title_st_id = self.alloc();
            let mut ts = RawMessage::default();
            ts.set_str(3, chart.title.trim());
            self.doc_objects.push(new_obj(title_st_id, MSG_STORAGE, ts));
            drawable_msg.set_bytes(10, ref_bytes(title_st_id));
        }

        let mut chart_msg = RawMessage::default();
        chart_msg.set_bytes(1, drawable_msg.encode());
        chart_msg.set_bytes(10_000, ext.encode());
        self.doc_objects
            .push(new_obj(chart_id, MSG_CHART, chart_msg));

        let mut att_msg = RawMessage::default();
        att_msg.set_bytes(1, ref_bytes(chart_id));
        self.doc_objects
            .push(new_obj(att_id, MSG_DRAWABLE_ATTACHMENT, att_msg));
        Some(att_id)
    }

    fn add_footnote_object(&mut self, note: &RichNote) -> u64 {
        let st_id = self.alloc();
        let fn_id = self.alloc();
        let mut st_msg = RawMessage::default();
        st_msg.set_str(3, &clean_single_line(&note.text));
        st_msg.set_bytes(2, ref_bytes(self.stylesheet_id));
        st_msg.set_bytes(5, encode_ref_table(&[(0, Some(self.body_para_style_id))]));
        self.doc_objects.push(new_obj(st_id, MSG_STORAGE, st_msg));

        let mut fn_msg = RawMessage::default();
        fn_msg.set_bytes(2, ref_bytes(st_id));
        self.doc_objects
            .push(new_obj(fn_id, MSG_FOOTNOTE_ATTACHMENT, fn_msg));
        fn_id
    }

    fn add_comment_anchor(&mut self, author: &str, text: &str) -> u64 {
        let txt_id = self.alloc();
        let anchor_id = self.alloc();
        let mut txt_msg = RawMessage::default();
        txt_msg.set_str(1, &clean_single_line(text));
        if !author.trim().is_empty() {
            let author_id = self.alloc();
            let mut am = RawMessage::default();
            am.set_str(1, author.trim());
            self.doc_objects.push(new_obj(
                author_id,
                pgx2::pgx2_model::MSG_ANNOTATION_AUTHOR,
                am,
            ));
            txt_msg.set_bytes(2, ref_bytes(author_id));
        }
        self.doc_objects.push(new_obj(txt_id, MSG_COMMENT, txt_msg));
        let mut anchor_msg = RawMessage::default();
        anchor_msg.set_bytes(1, ref_bytes(txt_id));
        self.doc_objects
            .push(new_obj(anchor_id, MSG_COMMENT_STORAGE, anchor_msg));
        anchor_id
    }

    fn build_header_footer_storage(
        &mut self,
        paragraphs: &[RichParagraph],
    ) -> Result<Option<u64>, ConsorsOfficeError> {
        if paragraphs.is_empty() {
            return Ok(None);
        }
        let st_id = self.alloc();
        let mut text = String::new();
        let mut u16_pos = 0u64;
        let mut para_runs: Vec<(u64, Option<u64>)> = Vec::new();
        let mut char_runs: Vec<(u64, Option<u64>)> = Vec::new();
        let mut att_runs: Vec<(u64, Option<u64>)> = Vec::new();

        for (p_idx, p) in paragraphs.iter().enumerate() {
            if p_idx > 0 {
                text.push('\n');
                u16_pos += 1;
            }
            let pl = para_look_of(p);
            let ps_id = self.para_style_id(&pl);
            para_runs.push((u16_pos, Some(ps_id)));
            let def_hp = default_half_points(0);

            for r in &p.runs {
                if let Some(field) = r.field {
                    let kind = match field {
                        RichField::PageNumber => 0u64,
                        RichField::TotalPages => 1u64,
                        RichField::FileName => continue,
                    };
                    let na_id = self.alloc();
                    let mut na = RawMessage::default();
                    na.set_varint(2, kind);
                    self.doc_objects
                        .push(new_obj(na_id, MSG_NUMBER_ATTACHMENT, na));
                    att_runs.push((u16_pos, Some(na_id)));
                    text.push('\u{FFFC}');
                    u16_pos += 1;
                    continue;
                }
                let cleaned = clean_text(&r.text);
                if cleaned.is_empty() {
                    continue;
                }
                let split_ea = r.font_east_asia.is_some();
                for (slice, is_ea) in split_script_slices(&cleaned, split_ea) {
                    let cl = char_look_of(r, def_hp, is_ea);
                    let cs_id = self.char_style_id(&cl);
                    char_runs.push((u16_pos, cs_id));
                    text.push_str(slice);
                    u16_pos += slice.encode_utf16().count() as u64;
                }
            }
        }
        if text.is_empty() {
            return Ok(None);
        }
        let mut st = RawMessage::default();
        st.set_varint(1, 2);
        st.set_bytes(2, ref_bytes(self.stylesheet_id));
        st.set_str(3, &text);
        st.set_bytes(5, encode_ref_table(&para_runs));
        if !char_runs.is_empty() {
            st.set_bytes(8, encode_ref_table(&char_runs));
        }
        if !att_runs.is_empty() {
            st.set_bytes(9, encode_ref_table(&att_runs));
        }
        self.doc_objects.push(new_obj(st_id, MSG_STORAGE, st));
        Ok(Some(st_id))
    }

    fn build_template_fragment(
        &mut self,
        header: &[RichParagraph],
        footer: &[RichParagraph],
    ) -> Result<Option<u64>, ConsorsOfficeError> {
        let mut h_zones = [Vec::new(), Vec::new(), Vec::new()];
        for p in header {
            let idx = match p.alignment {
                Some(RichAlignment::Center) => 1,
                Some(RichAlignment::Right) => 2,
                _ => 0,
            };
            h_zones[idx].push(p.clone());
        }
        let mut f_zones = [Vec::new(), Vec::new(), Vec::new()];
        for p in footer {
            let idx = match p.alignment {
                Some(RichAlignment::Center) => 1,
                Some(RichAlignment::Right) => 2,
                _ => 0,
            };
            f_zones[idx].push(p.clone());
        }
        let mut any = false;
        let mut h_refs = Vec::with_capacity(3);
        for z in &h_zones {
            if let Some(id) = self.build_header_footer_storage(z)? {
                any = true;
                h_refs.push(ref_bytes(id));
            } else {
                h_refs.push(ref_bytes(0));
            }
        }
        let mut f_refs = Vec::with_capacity(3);
        for z in &f_zones {
            if let Some(id) = self.build_header_footer_storage(z)? {
                any = true;
                f_refs.push(ref_bytes(id));
            } else {
                f_refs.push(ref_bytes(0));
            }
        }
        if !any {
            return Ok(None);
        }
        let tpl_id = self.alloc();
        let mut tpl = RawMessage::default();
        tpl.replace_repeated_bytes(1, h_refs);
        tpl.replace_repeated_bytes(2, f_refs);
        self.doc_objects
            .push(new_obj(tpl_id, MSG_HEADER_FOOTER_FRAGMENT, tpl));
        Ok(Some(tpl_id))
    }

    fn write_body(
        &mut self,
        doc: &RichDocument,
        section_id: u64,
    ) -> Result<u64, ConsorsOfficeError> {
        let body_id = self.alloc();
        let mut text = String::new();
        let mut u16_pos = 0u64;
        let mut para_runs: Vec<(u64, Option<u64>)> = Vec::new();
        let mut char_runs: Vec<(u64, Option<u64>)> = Vec::new();
        let mut list_runs: Vec<(u64, Option<u64>)> = Vec::new();
        let mut list_levels: Vec<(u64, u64)> = Vec::new();
        let mut col_runs: Vec<(u64, Option<u64>)> = Vec::new();
        let mut att_runs: Vec<(u64, Option<u64>)> = Vec::new();
        let mut link_runs: Vec<(u64, Option<u64>)> = Vec::new();
        let mut fn_runs: Vec<(u64, Option<u64>)> = Vec::new();
        let mut comment_runs: Vec<(u64, Option<u64>)> = Vec::new();

        let (emitted_notes, _) = body_anchored_notes(doc);
        let note_by_key: HashMap<(crate::RichNoteKind, u32), &RichNote> =
            emitted_notes.iter().map(|n| ((n.kind, n.id), n)).collect();

        let valid_comments = doc.validated_comments();
        let comment_by_id: HashMap<u32, (String, String)> = valid_comments
            .into_iter()
            .map(|c| (c.id, (c.author, c.text)))
            .collect();
        let mut comment_anchors: HashMap<u32, u64> = HashMap::new();

        let mut need_newline = false;
        let mut last_list: Option<u64> = None;
        let mut last_level: u64 = 0;
        let mut last_col: Option<u64> = None;
        let mut last_char: Option<u64> = None;
        let mut last_link: Option<u64> = None;

        for block in doc.body_blocks() {
            match block {
                RichBlock::Paragraph(p) => {
                    if p.toc.is_some() {
                        continue;
                    }
                    self.paragraphs += 1;
                    if self.paragraphs > MAX_PARAGRAPHS {
                        return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                            "Pages 저장 문단 수 한도 초과".to_string(),
                        ));
                    }
                    if need_newline {
                        text.push('\n');
                        u16_pos += 1;
                    }
                    need_newline = true;

                    let pl = para_look_of(p);
                    let ps_id = self.para_style_id(&pl);
                    para_runs.push((u16_pos, Some(ps_id)));

                    let target_list = match p.list {
                        Some(RichListKind::Bullet) => Some(self.list_style_id(ListLook::Bullet)),
                        Some(RichListKind::Ordered) => {
                            Some(self.list_style_id(ListLook::Ordered(p.list_number)))
                        }
                        _ => Some(self.none_list_style_id),
                    };
                    if target_list != last_list {
                        list_runs.push((u16_pos, target_list));
                        last_list = target_list;
                    }
                    let target_level =
                        if matches!(p.list, Some(RichListKind::Bullet | RichListKind::Ordered)) {
                            u64::from(p.list_level.min(8))
                        } else {
                            0
                        };
                    if target_level != last_level || (list_levels.is_empty() && target_level > 0) {
                        list_levels.push((u16_pos, target_level));
                        last_level = target_level;
                    }
                    let target_col = p
                        .columns
                        .map(|c| self.column_style_id(c))
                        .unwrap_or(self.default_col_style_id);
                    if Some(target_col) != last_col {
                        col_runs.push((u16_pos, Some(target_col)));
                        last_col = Some(target_col);
                    }

                    let def_hp = default_half_points(p.heading_level);
                    for r in p.runs.iter().filter(|r| !is_deleted_run(r)) {
                        if let Some(key) = r.note_ref {
                            if let Some(note) = note_by_key.get(&key) {
                                let fn_id = self.add_footnote_object(note);
                                fn_runs.push((u16_pos, Some(fn_id)));
                                text.push('\u{FFFC}');
                                u16_pos += 1;
                            }
                            continue;
                        }
                        if let Some(cid) = r.comment_id {
                            if let Some((author, ctext)) = comment_by_id.get(&cid) {
                                let anchor = *comment_anchors
                                    .entry(cid)
                                    .or_insert_with(|| self.add_comment_anchor(author, ctext));
                                comment_runs.push((u16_pos, Some(anchor)));
                            }
                        }
                        let cleaned = clean_text(&r.text);
                        if cleaned.is_empty() {
                            continue;
                        }
                        let link_id = r.link.as_deref().and_then(valid_pages_link).map(|url| {
                            let id = self.alloc();
                            let mut hm = RawMessage::default();
                            hm.set_str(2, url);
                            self.doc_objects.push(new_obj(id, MSG_HYPERLINK_FIELD, hm));
                            id
                        });
                        let split_ea = r.font_east_asia.is_some();
                        for (slice, is_ea) in split_script_slices(&cleaned, split_ea) {
                            self.runs += 1;
                            if self.runs > MAX_RUNS {
                                return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                                    "Pages 저장 글자 구간 수 한도 초과".to_string(),
                                ));
                            }
                            let cl = char_look_of(r, def_hp, is_ea);
                            let cs_id = self.char_style_id(&cl);
                            if cs_id != last_char {
                                char_runs.push((u16_pos, cs_id));
                                last_char = cs_id;
                            }
                            if link_id != last_link {
                                link_runs.push((u16_pos, link_id));
                                last_link = link_id;
                            }
                            text.push_str(slice);
                            u16_pos += slice.encode_utf16().count() as u64;
                        }
                    }
                    if last_link.is_some() {
                        link_runs.push((u16_pos, None));
                        last_link = None;
                    }
                    if last_char.is_some() {
                        char_runs.push((u16_pos, None));
                        last_char = None;
                    }
                }
                RichBlock::Table(t) => {
                    if t.rows.is_empty() || t.column_count() == 0 {
                        continue;
                    }
                    if need_newline {
                        text.push('\n');
                        u16_pos += 1;
                    }
                    need_newline = true;
                    para_runs.push((u16_pos, Some(self.body_para_style_id)));
                    if let Some(att_id) = self.add_table_attachment(t, u16_pos as u32)? {
                        att_runs.push((u16_pos, Some(att_id)));
                        text.push('\u{FFFC}');
                        u16_pos += 1;
                    }
                    for cell_img in &t.cell_images {
                        text.push('\n');
                        u16_pos += 1;
                        para_runs.push((u16_pos, Some(self.body_para_style_id)));
                        let img_att = self.add_image_attachment(&cell_img.image);
                        att_runs.push((u16_pos, Some(img_att)));
                        text.push('\u{FFFC}');
                        u16_pos += 1;
                    }
                }
                RichBlock::Image(img) => {
                    if need_newline {
                        text.push('\n');
                        u16_pos += 1;
                    }
                    need_newline = true;
                    para_runs.push((u16_pos, Some(self.body_para_style_id)));
                    let att_id = self.add_image_attachment(img);
                    att_runs.push((u16_pos, Some(att_id)));
                    text.push('\u{FFFC}');
                    u16_pos += 1;
                }
                RichBlock::Chart(chart) => {
                    if let Some(att_id) = self.add_chart_attachment(chart) {
                        if need_newline {
                            text.push('\n');
                            u16_pos += 1;
                        }
                        need_newline = true;
                        para_runs.push((u16_pos, Some(self.body_para_style_id)));
                        att_runs.push((u16_pos, Some(att_id)));
                        text.push('\u{FFFC}');
                        u16_pos += 1;
                    }
                }
                RichBlock::ExternalImage(ext) => {
                    let placeholder = clean_single_line(&ext.fallback_text());
                    if !placeholder.is_empty() {
                        self.paragraphs += 1;
                        if self.paragraphs > MAX_PARAGRAPHS {
                            return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                                "Pages 저장 문단 수 한도 초과".to_string(),
                            ));
                        }
                        if need_newline {
                            text.push('\n');
                            u16_pos += 1;
                        }
                        need_newline = true;
                        para_runs.push((u16_pos, Some(self.body_para_style_id)));
                        text.push_str(&placeholder);
                        u16_pos += placeholder.encode_utf16().count() as u64;
                    }
                }
            }
        }

        // Emit any valid unanchored comments (not bound to a run) at offset 0 so none are lost.
        for c in doc.validated_comments() {
            if !comment_anchors.contains_key(&c.id) {
                let anchor = self.add_comment_anchor(&c.author, &c.text);
                comment_runs.push((u16_pos, Some(anchor)));
            }
        }

        if para_runs.is_empty() {
            para_runs.push((0, Some(self.body_para_style_id)));
        }
        let mut owned_refs: Vec<u64> = Vec::new();
        for tbl in [&para_runs, &list_runs, &char_runs, &col_runs] {
            for &(_, oid) in tbl {
                if let Some(id) = oid {
                    owned_refs.push(id);
                }
            }
        }
        let mut st = RawMessage::default();
        st.set_varint(1, 1);
        st.set_bytes(2, ref_bytes(self.stylesheet_id));
        if !text.is_empty() {
            st.set_str(3, &text);
        }
        st.set_bytes(5, encode_ref_table(&para_runs));
        if !list_levels.is_empty() {
            st.set_bytes(6, encode_level_table(&list_levels));
        }
        if !list_runs.is_empty() {
            st.set_bytes(7, encode_ref_table(&list_runs));
        }
        if !char_runs.is_empty() {
            st.set_bytes(8, encode_ref_table(&char_runs));
        }
        if !att_runs.is_empty() {
            st.set_bytes(9, encode_ref_table(&att_runs));
        }
        if !link_runs.is_empty() {
            st.set_bytes(11, encode_ref_table(&link_runs));
        }
        if !col_runs.is_empty() {
            st.set_bytes(12, encode_ref_table(&col_runs));
        }
        if !fn_runs.is_empty() {
            st.set_bytes(16, encode_ref_table(&fn_runs));
        }
        st.set_bytes(17, encode_ref_table(&[(0, Some(section_id))]));
        if !comment_runs.is_empty() {
            st.set_bytes(23, encode_ref_table(&comment_runs));
        }
        // Keep body storage as the FIRST 2001 record in Document.iwa.
        self.doc_objects
            .insert(0, new_obj_with_refs(body_id, MSG_STORAGE, st, owned_refs));
        Ok(body_id)
    }

    fn finish_stylesheet_object(&mut self) {
        let mut ss = RawMessage::default();
        let refs: Vec<Vec<u8>> = self
            .stylesheet_entries
            .iter()
            .map(|&id| ref_bytes(id))
            .collect();
        ss.replace_repeated_bytes(1, refs);
        self.style_objects.insert(
            0,
            new_obj_with_refs(
                self.stylesheet_id,
                MSG_STYLESHEET,
                ss,
                self.named_style_ids.clone(),
            ),
        );
    }
}

fn patch_tile_cells_u32_slot(
    table_objs: &mut [ArchiveObject],
    tile_bucket_by_id: &HashMap<u64, u32>,
    coord_to_val: &BTreeMap<(u32, u32), u32>,
    slot_flag: u32,
    override_kind: Option<u8>,
) {
    for obj in table_objs.iter_mut() {
        if obj.primary_type() != Some(6002) {
            continue;
        }
        let bucket = tile_bucket_by_id.get(&obj.id.0).copied().unwrap_or(0);
        let row_base = bucket.saturating_mul(256);
        let Some(tm) = obj.primary_message_mut() else {
            continue;
        };
        let mut updated_rows = Vec::new();
        let mut tile_changed = false;
        for raw_row in tm.get_all_bytes(5) {
            let Ok(mut rm) = RawMessage::decode(raw_row) else {
                updated_rows.push(raw_row.to_vec());
                continue;
            };
            let rel_row = rm.get_varint(1).unwrap_or(0) as u32;
            let abs_row = row_base.saturating_add(rel_row);
            let has_match = coord_to_val.keys().any(|&(r, _)| r == abs_row);
            if has_match {
                if let (Some(buf), Some(offs)) = (
                    rm.get_bytes(6).map(ToOwned::to_owned),
                    rm.get_bytes(7).map(ToOwned::to_owned),
                ) {
                    let mut new_buf = Vec::new();
                    let mut new_offs = offs.clone();
                    let slots = offs.len() / 2;
                    let mut row_changed = false;
                    for c in 0..slots {
                        let off = u16::from_le_bytes([offs[c * 2], offs[c * 2 + 1]]);
                        if off == 0xFFFF || (off as usize) >= buf.len() {
                            continue;
                        }
                        let next_off = ((c + 1)..slots)
                            .filter_map(|nc| {
                                let no = u16::from_le_bytes([offs[nc * 2], offs[nc * 2 + 1]]);
                                (no != 0xFFFF && (no as usize) > (off as usize))
                                    .then_some(no as usize)
                            })
                            .min()
                            .unwrap_or(buf.len());
                        let start = new_buf.len() as u16;
                        new_offs[c * 2..c * 2 + 2].copy_from_slice(&start.to_le_bytes());
                        if let Some(&slot_val) = coord_to_val.get(&(abs_row, c as u32)) {
                            let cell_bytes = &buf[off as usize..next_off];
                            if cell_bytes.len() >= 12 && cell_bytes[0] == 5 {
                                let mut flags = u32::from_le_bytes([
                                    cell_bytes[8],
                                    cell_bytes[9],
                                    cell_bytes[10],
                                    cell_bytes[11],
                                ]);
                                let pre_bits = flags & (slot_flag - 1);
                                let mut byte_off = 12usize;
                                if pre_bits & pgx2::pgx2_table::BNC_FLAG_DECIMAL128 != 0 {
                                    byte_off += 16;
                                }
                                if pre_bits & pgx2::pgx2_table::BNC_FLAG_NUMBER_F64 != 0 {
                                    byte_off += 8;
                                }
                                if pre_bits & pgx2::pgx2_table::BNC_FLAG_DATE_OR_DUR_F64 != 0 {
                                    byte_off += 8;
                                }
                                let u32_mask = pre_bits
                                    & !(pgx2::pgx2_table::BNC_FLAG_DECIMAL128
                                        | pgx2::pgx2_table::BNC_FLAG_NUMBER_F64
                                        | pgx2::pgx2_table::BNC_FLAG_DATE_OR_DUR_F64);
                                byte_off += (u32_mask.count_ones() as usize) * 4;
                                if flags & slot_flag == 0 && byte_off <= cell_bytes.len() {
                                    flags |= slot_flag;
                                    let mut patched = Vec::with_capacity(cell_bytes.len() + 4);
                                    patched.push(cell_bytes[0]);
                                    patched.push(override_kind.unwrap_or(cell_bytes[1]));
                                    patched.extend_from_slice(&cell_bytes[2..8]);
                                    patched.extend_from_slice(&flags.to_le_bytes());
                                    patched.extend_from_slice(&cell_bytes[12..byte_off]);
                                    patched.extend_from_slice(&slot_val.to_le_bytes());
                                    patched.extend_from_slice(&cell_bytes[byte_off..]);
                                    new_buf.extend_from_slice(&patched);
                                    row_changed = true;
                                    tile_changed = true;
                                    continue;
                                } else if flags & slot_flag != 0 && byte_off + 4 <= cell_bytes.len()
                                {
                                    let mut patched = cell_bytes.to_vec();
                                    if let Some(k) = override_kind {
                                        patched[1] = k;
                                    }
                                    patched[byte_off..byte_off + 4]
                                        .copy_from_slice(&slot_val.to_le_bytes());
                                    new_buf.extend_from_slice(&patched);
                                    row_changed = true;
                                    tile_changed = true;
                                    continue;
                                }
                            }
                        }
                        new_buf.extend_from_slice(&buf[off as usize..next_off]);
                    }
                    if row_changed {
                        rm.set_bytes(6, new_buf);
                        rm.set_bytes(7, new_offs);
                    }
                }
            }
            updated_rows.push(rm.encode());
        }
        if tile_changed {
            tm.replace_repeated_bytes(5, updated_rows);
        }
    }
}

fn edge_to_stroke(edge: TableBorderEdge) -> Option<BorderStroke> {
    let (style, width_pt) = match edge.kind() {
        TableBorderKind::Unspecified | TableBorderKind::None => return None,
        TableBorderKind::Thin => (BorderLineStyle::Solid, 1.0),
        TableBorderKind::Thick => (BorderLineStyle::Solid, 2.0),
        TableBorderKind::Dashed => (BorderLineStyle::Dashed, 1.0),
        TableBorderKind::Dotted => (BorderLineStyle::Dotted, 1.0),
        TableBorderKind::Double => (BorderLineStyle::Solid, 1.5),
    };
    let rgba = (edge.rgb() << 8) | 0xFF;
    Some(BorderStroke {
        style,
        width_pt,
        rgba,
    })
}

fn cell_borders_to_box(b: crate::rich_table_style::TableCellBorders) -> CellBorderBox {
    CellBorderBox {
        top: edge_to_stroke(b.top),
        right: edge_to_stroke(b.right),
        bottom: edge_to_stroke(b.bottom),
        left: edge_to_stroke(b.left),
    }
}

fn resolve_page_geometry(doc: &RichDocument) -> (f32, f32, f32, f32, f32, f32, f32, f32, bool) {
    let frame = &doc.page_frame;
    let facing = frame.binding.kind == RichBindingKind::Duplex;
    let paper = frame.paper.unwrap_or(RichPaper::A4);
    let margins = frame.margins.unwrap_or(RichPageMargins::PAGES_DEFAULT);
    let (paper, margins) = if paper.holds_bound(&margins, frame.binding) {
        (paper, margins)
    } else {
        (RichPaper::A4, RichPageMargins::PAGES_DEFAULT)
    };
    let to_pt = |tw: u32| tw as f32 / TWIPS_PER_POINT;
    let (w_pt, h_pt) = if frame.paper.is_none() {
        (595.28, 841.89)
    } else {
        (to_pt(paper.width), to_pt(paper.height))
    };
    let (l, r, t, b, hd, ft) =
        if frame.margins.is_none() || margins == RichPageMargins::PAGES_DEFAULT {
            (
                56.692_913, 56.692_913, 56.692_913, 56.692_913, 35.433_07, 42.519_684,
            )
        } else {
            (
                to_pt(margins.left),
                to_pt(margins.right),
                to_pt(margins.top),
                to_pt(margins.bottom),
                to_pt(margins.header),
                to_pt(margins.footer),
            )
        };
    (w_pt, h_pt, l, r, t, b, hd, ft, facing)
}

fn build_pages_package(
    doc: &RichDocument,
    base_package: Option<PagesPackage>,
) -> Result<PagesPackage, ConsorsOfficeError> {
    check_document_images(doc)?;

    let (w_pt, h_pt, left_pt, right_pt, top_pt, bottom_pt, header_pt, footer_pt, facing) =
        resolve_page_geometry(doc);
    let body_width_pt = (w_pt - left_pt - right_pt).max(72.0);

    let mut pkg = base_package.unwrap_or_else(|| PagesPackage::new(ContainerTopology::FlatZip));
    let mut start_id = 0x1000u64;
    if let Some(meta_slot) = pkg.iwa_components.get_mut("Index/Metadata.iwa") {
        let max_entry = super::consorsoffice_pgx2_budget().max_entry_bytes();
        if let Ok(objs) = meta_slot.ensure_decoded_with_limit(max_entry) {
            for o in objs.iter() {
                if o.primary_type() == Some(MSG_PACKAGE_METADATA) {
                    if let Some(last) = o.primary_message().and_then(|m| m.get_varint(1)) {
                        start_id = start_id.max(last.saturating_add(100));
                    }
                }
            }
        }
    }

    let mut w = PagesWriter::new(start_id, doc, body_width_pt);

    let odd_tpl = w.build_template_fragment(&doc.page_frame.header, &doc.page_frame.footer)?;
    let first_tpl = if doc.page_frame.first_page_different {
        w.build_template_fragment(&doc.page_frame.first_header, &doc.page_frame.first_footer)?
            .or_else(|| {
                let id = w.alloc();
                w.doc_objects.push(new_obj(
                    id,
                    MSG_HEADER_FOOTER_FRAGMENT,
                    RawMessage::default(),
                ));
                Some(id)
            })
    } else {
        odd_tpl
    };
    let even_tpl = if doc.page_frame.even_odd_different {
        w.build_template_fragment(&doc.page_frame.even_header, &doc.page_frame.even_footer)?
    } else {
        None
    };

    let section_id = w.alloc();
    let mut sec_msg = RawMessage::default();
    sec_msg.set_varint(17, 0);
    sec_msg.set_varint(18, u64::from(doc.page_frame.first_page_different));
    sec_msg.set_varint(19, u64::from(doc.page_frame.even_odd_different));
    if let Some(tid) = first_tpl {
        sec_msg.set_bytes(23, ref_bytes(tid));
    }
    if let Some(tid) = even_tpl {
        sec_msg.set_bytes(24, ref_bytes(tid));
    }
    if let Some(tid) = odd_tpl {
        sec_msg.set_bytes(25, ref_bytes(tid));
    }
    let hides_first = doc.page_frame.first_page_different
        && doc.page_frame.first_header.is_empty()
        && doc.page_frame.first_footer.is_empty();
    sec_msg.set_varint(28, u64::from(hides_first));
    w.doc_objects
        .push(new_obj(section_id, MSG_SECTION, sec_msg));

    let body_id = w.write_body(doc, section_id)?;

    let (emitted_notes, _) = body_anchored_notes(doc);
    let (note_kind, note_format, note_numbering) = effective_note_settings(doc, &emitted_notes);
    let settings_id = w.alloc();
    let mut settings_msg = RawMessage::default();
    settings_msg.set_bool(1, true);
    settings_msg.set_varint(30, note_kind);
    settings_msg.set_varint(31, note_format);
    settings_msg.set_varint(32, note_numbering);
    settings_msg.set_varint(34, u64::from(facing));
    w.doc_objects
        .push(new_obj(settings_id, MSG_TP_SETTINGS, settings_msg));

    let floating_id = w.alloc();
    w.doc_objects.push(new_obj(
        floating_id,
        MSG_FLOATING_DRAWABLES,
        RawMessage::default(),
    ));

    // Root `TP.DocumentArchive` (ID 1, type 10000) with field 15 required by `PagesDocument`.
    let mut root_msg = RawMessage::default();
    root_msg.set_bytes(2, ref_bytes(w.stylesheet_id));
    root_msg.set_bytes(4, ref_bytes(body_id));
    root_msg.set_bytes(5, ref_bytes(floating_id));
    root_msg.set_bytes(7, ref_bytes(settings_id));
    root_msg.set_bytes(15, ref_bytes(floating_id));
    root_msg.set_f32(30, w_pt);
    root_msg.set_f32(31, h_pt);
    root_msg.set_f32(32, left_pt);
    root_msg.set_f32(33, right_pt);
    root_msg.set_f32(34, top_pt);
    root_msg.set_f32(35, bottom_pt);
    root_msg.set_f32(36, header_pt);
    root_msg.set_f32(37, footer_pt);
    root_msg.set_bool(38, true);
    root_msg.set_bool(39, true);
    root_msg.set_str(44, PAPER_NAME);
    w.doc_objects.insert(
        0,
        new_obj_with_refs(
            1,
            MSG_TP_DOCUMENT,
            root_msg,
            vec![body_id, settings_id, floating_id],
        ),
    );

    w.finish_stylesheet_object();

    // DocumentMetadata (`Index/DocumentMetadata.iwa`, id = 71, type = 11011)
    let mut doc_meta_msg = RawMessage::default();
    doc_meta_msg.set_bool(1, true);
    let doc_meta_obj = new_obj(DOC_METADATA_ID, MSG_DOC_METADATA, doc_meta_msg);

    // PackageMetadata (`Index/Metadata.iwa`, id = 2, type = 11006)
    let mut doc_ext_refs: Vec<Vec<u8>> = Vec::with_capacity(1 + w.all_style_ids.len());
    {
        // Short-form root declaration for stylesheet component: `{1: stylesheet_id}` (no field 2).
        let mut root_decl = RawMessage::default();
        root_decl.set_varint(1, w.stylesheet_id);
        doc_ext_refs.push(root_decl.encode());
        for &sid in &w.all_style_ids {
            let mut ext = RawMessage::default();
            ext.set_varint(1, w.stylesheet_id);
            ext.set_varint(2, sid);
            doc_ext_refs.push(ext.encode());
        }
    }
    let make_comp = |id: u64, locator: &str, ext_refs: Option<Vec<Vec<u8>>>| -> Vec<u8> {
        let mut c = RawMessage::default();
        c.set_varint(1, id);
        c.set_str(2, locator);
        if let Some(refs) = ext_refs {
            c.replace_repeated_bytes(6, refs);
        }
        c.set_varint(10, 1);
        c.set_varint(12, 0);
        sort_msg_fields(&mut c);
        c.encode()
    };
    let components = vec![
        make_comp(1, "Document", Some(doc_ext_refs)),
        make_comp(DOC_METADATA_ID, "DocumentMetadata", None),
        make_comp(w.stylesheet_id, "DocumentStylesheet", None),
    ];

    let mut meta_msg = RawMessage::default();
    meta_msg.set_varint(1, w.next_id + 16);
    meta_msg.set_varint(2, 1);
    meta_msg.replace_repeated_bytes(3, components);
    if !w.media_datas.is_empty() {
        let datas: Vec<Vec<u8>> = w
            .media_datas
            .iter()
            .map(|(id, fname, len)| {
                let mut d = RawMessage::default();
                d.set_varint(1, *id);
                d.set_str(3, fname);
                d.set_str(4, fname);
                d.set_varint(5, *len as u64);
                d.encode()
            })
            .collect();
        meta_msg.replace_repeated_bytes(4, datas);
    }
    meta_msg.set_packed_varints(5, &[1, 0, 5]);
    meta_msg.set_packed_varints(7, &[1, 0, 5]);
    meta_msg.set_packed_varints(8, &[1, 0, 5]);
    let meta_obj = new_obj(2, MSG_PACKAGE_METADATA, meta_msg);

    pkg.iwa_components.insert(
        "Index/Document.iwa".to_string(),
        ComponentSlot::Decoded {
            original_bytes: Vec::new(),
            objects: w.doc_objects,
            dirty: true,
        },
    );
    pkg.iwa_components.insert(
        "Index/DocumentMetadata.iwa".to_string(),
        ComponentSlot::Decoded {
            original_bytes: Vec::new(),
            objects: vec![doc_meta_obj],
            dirty: true,
        },
    );
    pkg.iwa_components.insert(
        "Index/DocumentStylesheet.iwa".to_string(),
        ComponentSlot::Decoded {
            original_bytes: Vec::new(),
            objects: w.style_objects,
            dirty: true,
        },
    );
    pkg.iwa_components.insert(
        "Index/Metadata.iwa".to_string(),
        ComponentSlot::Decoded {
            original_bytes: Vec::new(),
            objects: vec![meta_obj],
            dirty: true,
        },
    );
    for (path, bytes) in w.media_files {
        pkg.raw_assets.insert(path, bytes);
    }
    let doc_uuid = random_uuid_v4();
    pkg.raw_assets.insert(
        "Metadata/DocumentIdentifier".to_string(),
        doc_uuid.as_bytes().to_vec(),
    );
    pkg.raw_assets.insert(
        "Metadata/Properties.plist".to_string(),
        encode_properties_plist(&doc_uuid),
    );
    let _ = RgbaColor::BLACK;
    Ok(pkg)
}

/// Encodes a [`RichDocument`] into a Stored ZIP `.pages` archive via `pgx2`.
pub fn pack_pages(doc: &RichDocument) -> Result<Vec<u8>, ConsorsOfficeError> {
    pack_pages_preserving(doc, None, false)
}

/// Encodes a [`RichDocument`] into a `.pages` archive, optionally preserving untouched clean IWA
/// components from `original_package` and optionally generating page-1 JPEG previews
/// (`preview.jpg` and `QuickLook/Thumbnail.jpg`) via `pgx2::SavePreviewOptions`.
pub fn pack_pages_preserving(
    doc: &RichDocument,
    original_package: Option<&[u8]>,
    generate_preview: bool,
) -> Result<Vec<u8>, ConsorsOfficeError> {
    let base = match original_package {
        Some(orig) => Some(open_pages_package(orig, None)?.0),
        None => None,
    };
    let pkg = build_pages_package(doc, base)?;
    if generate_preview {
        let budget = super::consorsoffice_pgx2_budget();
        let pages_doc = PagesDocument::from_package(pkg).map_err(map_model_error)?;
        let session = EditorSession::new(pages_doc);
        let mut editor = Editor::from_session_headless(session);
        return editor
            .save_pages_bytes_with_preview(&SavePreviewOptions::default(), &budget)
            .map_err(|_| {
                ConsorsOfficeError::CorruptedContainer(
                    "Pages 미리보기 저장에 실패했습니다.".to_string(),
                )
            });
    }
    pkg.to_zip_bytes().map_err(map_container_error)
}
