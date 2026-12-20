//! The body text storage: paragraphs, inline table/picture attachments (`\u{FFFC}`), lists,
//! hyperlinks, multi-column layouts and character/paragraph variations.
//!
//! Text and formatting are stored apart. Field 3 is the text (paragraphs separated by `\n`);
//! everything else is a table of entries anchored to UTF-16 positions: paragraph styles (field 5),
//! list levels (field 6), list styles (field 7), character styles (field 8), drawable attachments
//! (field 9), smartfield hyperlinks (field 11), column layout styles (field 12) and section
//! templates (field 17).
//!
//! 참조 구현: iwork-rs (MIT, Copyright (c) 2026 Zebra Pig), `FORMAT.md` "Text — TSWP.StorageArchive"
//! (454-594행)와 "The paragraph-style table has an entry for every paragraph"(728-770행),
//! `src/create.rs` 의 `body_storage`(1058-1088행), `src/drawable.rs`, `src/text.rs`.

use std::collections::{BTreeSet, HashMap, HashSet};

use super::package::Blueprint;
use super::styles::{default_half_points, CharLook, ListLook, ParaLook, Styles};
use super::tables::{write_table_attachment, TableWriteBudget};
use super::wire::{bytes, double, float, msg, reference, string, varint, Fld};
use crate::pages_schema::{chart, drawable, footnote, geometry, hyperlink, image, storage, ty};
use crate::rich_doc_chart::RichDocChart;
use crate::rich_image::check_document_images;
use crate::rich_notes::{is_deleted_run, MAX_NOTES_PER_DOCUMENT};
use crate::rich_table::safe_cell_link_url;
use crate::sheet_chart::ChartKind;
use crate::{
    normalize_hex_color, ConsorsOfficeError, RichAlignment, RichBlock, RichDocument, RichField,
    RichImage, RichImageFormat, RichLineSpacing, RichListKind, RichNote, RichNumberEnclosure,
    RichNumberFormat, RichParagraph, RichRun, MAX_LINE_SPACING_TWIPS, MAX_PARA_SPACING_TWIPS,
};

const TYPE_STORAGE: u32 = ty::STORAGE;
/// The reader's own ceilings (`rich_read_pages`): a document it would refuse is not written.
pub(super) const MAX_PARAGRAPHS: usize = 200_000;
pub(super) const MAX_RUNS: usize = 1_000_000;
const MAX_MARK_ENTRIES: usize = 50_000;
const MAX_FONT_NAME_BYTES: usize = 128;
const MAX_HALF_POINTS: u16 = 1_999;
const MAX_INDENT_TWIPS: i32 = 20_000;
const MAX_SPACING_PERCENT: u16 = 1_000;
const EMU_PER_POINT: f32 = 12_700.0;
/// Line break inside a paragraph (what the apps write for Shift+Return).
const LINE_BREAK: char = '\u{2028}';

/// Text as the storage holds it: breaks become line breaks, controls and the object marker go.
pub(super) fn clean(text: &str) -> String {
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

/// Validates a hyperlink target against Pages `TSWP.HyperlinkFieldArchive` schemes (`http`,
/// `https`, `mailto`, `tel`, `ftp`); in-document `#_Toc<N>` anchors are excluded.
pub(super) fn valid_pages_link(raw: &str) -> Option<&str> {
    let url = safe_cell_link_url(raw)?;
    (!url.starts_with('#') && url.len() <= hyperlink::MAX_URL_BYTES).then_some(url)
}

fn parse_rgb(raw: &str) -> Option<[u8; 3]> {
    let hex = normalize_hex_color(raw)?;
    let ch = |at: usize| u8::from_str_radix(&hex[at..at + 2], 16).ok();
    Some([ch(0)?, ch(2)?, ch(4)?])
}

/// Whether `c` belongs to East Asian scripts (Hangul, CJK Ideographs, Kana, Fullwidth).
pub(super) fn is_east_asian_char(c: char) -> bool {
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

/// Splits `text` into contiguous `(slice, is_east_asian)` runs when a run carries an East Asian
/// font pair, because Pages `TSWP.CharacterStylePropertiesArchive` stores a single `font_name`
/// (field 5) per character style entry (PD-430).
pub(super) fn split_script_slices(text: &str, split_scripts: bool) -> Vec<(&str, bool)> {
    if !split_scripts || text.is_empty() {
        return vec![(text, false)];
    }
    let mut out = Vec::new();
    let mut chars = text.char_indices();
    let Some((_, first)) = chars.next() else {
        return out;
    };
    let mut start = 0usize;
    let mut cur_ea = is_east_asian_char(first);
    for (idx, ch) in chars {
        let ea = is_east_asian_char(ch);
        if ea != cur_ea {
            out.push((&text[start..idx], cur_ea));
            start = idx;
            cur_ea = ea;
        }
    }
    out.push((&text[start..], cur_ea));
    out
}

/// What the writer still drops from a run or a paragraph (counted for the save warning).
pub(super) fn run_loses_format(run: &RichRun) -> bool {
    !run.advanced.is_none()
        || run
            .font_east_asia
            .as_deref()
            .is_some_and(|f| f.trim().is_empty() || f.trim().len() > MAX_FONT_NAME_BYTES)
        || run
            .link
            .as_deref()
            .is_some_and(|u| valid_pages_link(u).is_none())
        || run.field == Some(RichField::FileName)
        || run
            .font
            .as_deref()
            .is_some_and(|f| f.trim().is_empty() || f.trim().len() > MAX_FONT_NAME_BYTES)
        || run.color.as_deref().is_some_and(|c| parse_rgb(c).is_none())
        || run
            .highlight
            .as_deref()
            .is_some_and(|h| parse_rgb(h).is_none())
        || run
            .size_half_pt
            .is_some_and(|s| s == 0 || s > MAX_HALF_POINTS)
}

pub(super) fn paragraph_loses_format(p: &RichParagraph) -> bool {
    p.page_break_before
        || p.bookmark.is_some()
        || (p.list == Some(RichListKind::Task) && !(1..=6).contains(&p.heading_level))
        || (p.list == Some(RichListKind::Ordered)
            && p.list_number.is_some_and(|n| {
                n.format == RichNumberFormat::HangulSyllable
                    && n.enclosure != RichNumberEnclosure::Dot
            }))
        || p.left_indent_twips
            .is_some_and(|t| t > MAX_INDENT_TWIPS as u32)
        || p.right_indent_twips
            .is_some_and(|t| t > MAX_INDENT_TWIPS as u32)
        || p.first_line_indent_twips
            .is_some_and(|t| t.saturating_abs() > MAX_INDENT_TWIPS)
        || p.line_spacing.is_some_and(|s| !line_spacing_fits(s))
}

pub(super) fn drawable_archive_fields(w_pt: f32, h_pt: f32, description: Option<&str>) -> Vec<Fld> {
    let mut fields = vec![msg(
        drawable::GEOMETRY,
        vec![
            msg(geometry::POSITION, vec![float(1, 0.0), float(2, 0.0)]),
            msg(geometry::SIZE, vec![float(1, w_pt), float(2, h_pt)]),
        ],
    )];
    if let Some(desc) = description.map(str::trim).filter(|s| !s.is_empty()) {
        fields.push(string(drawable::DESCRIPTION, desc));
    }
    fields
}

/// The look of a run; `default_half_points` is the size its paragraph draws it at when the run names none.
pub(super) fn look_of(run: &RichRun, default_half_points: u16) -> CharLook {
    look_of_for_script(run, default_half_points, false)
}

/// The look of a run slice for either Latin (`east_asian = false`) or East Asian (`east_asian = true`).
pub(super) fn look_of_for_script(
    run: &RichRun,
    default_half_points: u16,
    east_asian: bool,
) -> CharLook {
    let size = run.size_half_pt.or(Some(default_half_points));
    let picked_font = if east_asian {
        run.font_east_asia.as_deref().or(run.font.as_deref())
    } else {
        run.font.as_deref()
    };
    CharLook {
        tracking_permille: run.letter_spacing_twips.map_or(0, |t| {
            i32::try_from(crate::rich_char_spacing::to_permille(t, size)).unwrap_or(0)
        }),
        bold: run.bold,
        italic: run.italic,
        underline: run.underline,
        // Pages has no double line: a double strikethrough is written as a strikethrough.
        strike: run.strike || run.advanced.fx.double_strike,
        size_half_pt: run.size_half_pt.filter(|s| *s > 0 && *s <= MAX_HALF_POINTS),
        // The variant's PostScript name when the run has one (PD-368), else the script-matched font name.
        font: run
            .font_face
            .as_deref()
            .and_then(crate::font_face)
            .or_else(|| {
                picked_font
                    .map(str::trim)
                    .filter(|f| !f.is_empty() && f.len() <= MAX_FONT_NAME_BYTES)
                    .map(str::to_string)
            }),
        color: run.color.as_deref().and_then(parse_rgb),
        highlight: run.highlight.as_deref().and_then(parse_rgb),
        script: CharLook::script_code(run.script),
    }
}

pub(super) fn alignment_value(alignment: RichAlignment) -> u64 {
    match alignment {
        RichAlignment::Left => 0,
        RichAlignment::Right => 1,
        RichAlignment::Center => 2,
        RichAlignment::Justify => 3,
    }
}

pub(super) fn para_look_of(p: &RichParagraph) -> ParaLook {
    ParaLook {
        alignment: p.alignment.map(alignment_value),
        first_line_indent_twips: p
            .first_line_indent_twips
            .filter(|t| *t != 0 && t.saturating_abs() <= MAX_INDENT_TWIPS),
        left_indent_twips: p
            .left_indent_twips
            .filter(|t| *t > 0 && *t <= MAX_INDENT_TWIPS as u32),
        right_indent_twips: p
            .right_indent_twips
            .filter(|t| *t > 0 && *t <= MAX_INDENT_TWIPS as u32),
        line_spacing: p
            .line_spacing
            .filter(|s| *s != RichLineSpacing::Multiple(100) && line_spacing_fits(*s)),
        space_before_twips: p
            .space_before_twips
            .filter(|t| *t > 0 && *t <= MAX_PARA_SPACING_TWIPS),
        space_after_twips: p
            .space_after_twips
            .filter(|t| *t > 0 && *t <= MAX_PARA_SPACING_TWIPS),
    }
}

/// Whether the line spacing is one the writer stores as it is: a multiple of at least 1% and at
/// most [`MAX_SPACING_PERCENT`], or a length in `MAX_LINE_SPACING_TWIPS` (zero is no spacing at
/// all, except between lines where it is the single line).
fn line_spacing_fits(spacing: RichLineSpacing) -> bool {
    match spacing {
        RichLineSpacing::Multiple(pct) => (1..=MAX_SPACING_PERCENT).contains(&pct),
        RichLineSpacing::AtLeast(twips) | RichLineSpacing::Exact(twips) => {
            (1..=MAX_LINE_SPACING_TWIPS).contains(&twips)
        }
        RichLineSpacing::Between(twips) => twips <= MAX_LINE_SPACING_TWIPS,
    }
}

fn table(number: u32, entries: Vec<Fld>) -> Fld {
    msg(number, entries)
}

fn entry(index: u64, style: Option<u64>) -> Fld {
    let mut fields = vec![varint(1, index)];
    fields.extend(style.map(|id| reference(2, id)));
    msg(1, fields)
}

fn level_entry(index: u64, level: u64) -> Fld {
    msg(1, vec![varint(1, index), varint(2, level)])
}

fn zero_entry(number: u32) -> Fld {
    table(
        number,
        vec![msg(1, vec![varint(1, 0), varint(2, 0), varint(3, 0)])],
    )
}

fn push_run_change(entries: &mut Vec<(u64, u64)>, offset: u64, value: u64) {
    if entries.last().map(|(_, v)| *v) != Some(value) {
        if let Some((last_off, last_val)) = entries.last_mut() {
            if *last_off == offset {
                *last_val = value;
                return;
            }
        }
        entries.push((offset, value));
    }
}

fn write_image_attachment<'a>(
    bp: &mut Blueprint,
    styles: &Styles,
    img: &'a RichImage,
    image_data: &mut HashMap<&'a [u8], u64>,
    next_image_num: &mut usize,
) -> Result<u64, ConsorsOfficeError> {
    let raw = img.bytes();
    let data_id = if let Some(&existing) = image_data.get(raw) {
        existing
    } else {
        *next_image_num += 1;
        let ext = match img.format() {
            RichImageFormat::Png => "png",
            RichImageFormat::Jpeg => "jpg",
        };
        let name = format!("image-{}.{ext}", *next_image_num);
        let id = bp.add_data(name, raw.to_vec());
        image_data.insert(raw, id);
        id
    };

    let (w_emu, h_emu) = img.display_emu();
    let w_pt = (w_emu as f32 / EMU_PER_POINT).max(0.75);
    let h_pt = (h_emu as f32 / EMU_PER_POINT).max(0.75);
    let drawable_fields = drawable_archive_fields(w_pt, h_pt, Some(img.alt()));

    let doc_comp = bp.document();
    let img_obj = bp.add(
        doc_comp,
        ty::IMAGE,
        &[
            msg(image::DRAWABLE, drawable_fields),
            reference(3, styles.image),
            msg(
                9,
                vec![
                    float(1, (img.width_px() as f32 * 0.75).max(0.75)),
                    float(2, (img.height_px() as f32 * 0.75).max(0.75)),
                ],
            ),
            msg(image::DATA, vec![varint(1, data_id)]),
        ],
    )?;
    bp.add(doc_comp, ty::ATTACHMENT, &[reference(1, img_obj)])
}

pub(super) fn pages_chart_type_code(kind: ChartKind) -> u64 {
    match kind {
        ChartKind::Column => 1,
        ChartKind::Bar => 2,
        ChartKind::Line | ChartKind::Stock => 3,
        ChartKind::Pie => 5,
        ChartKind::Scatter => 9,
        ChartKind::Combo => 10,
        ChartKind::Bubble => 22,
        ChartKind::Doughnut => 25,
        ChartKind::Radar => 27,
    }
}

pub(super) fn pages_chart_type_label(kind: ChartKind) -> &'static str {
    match pages_chart_type_code(kind) {
        1 => "세로 막대형",
        2 => "가로 막대형",
        3 => "꺾은선형",
        5 => "원형",
        9 => "분산형",
        10 => "혼합형",
        22 => "거품형",
        25 => "도넛형",
        27 => "방사형",
        _ => "미지정",
    }
}

pub(super) fn clean_chart_label(s: &str) -> String {
    s.chars()
        .map(|c| {
            if matches!(c, '\n' | '\r' | '\u{2028}') {
                ' '
            } else {
                c
            }
        })
        .filter(|c| !c.is_control() && *c != '\u{FFFC}' && *c != storage::FOOTNOTE_MARK_CHAR)
        .collect::<String>()
        .trim()
        .to_string()
}

fn write_simple_storage(
    bp: &mut Blueprint,
    styles: &Styles,
    text: &str,
) -> Result<u64, ConsorsOfficeError> {
    let doc_comp = bp.document();
    let mut fields = vec![varint(1, 0), reference(2, styles.stylesheet)];
    if !text.is_empty() {
        fields.push(string(storage::TEXT, text));
    }
    fields.push(table(
        storage::PARA_STYLE_TABLE,
        vec![entry(0, Some(styles.body))],
    ));
    fields.push(zero_entry(storage::LIST_LEVEL_TABLE));
    fields.push(table(
        storage::LIST_STYLE_TABLE,
        vec![entry(0, Some(styles.list))],
    ));
    fields.push(varint(10, 1));
    fields.push(table(
        storage::LAYOUT_STYLE_TABLE,
        vec![entry(0, Some(styles.body_column))],
    ));
    fields.push(zero_entry(14));
    fields.push(zero_entry(24));
    bp.add(doc_comp, TYPE_STORAGE, &fields)
}

fn write_chart_attachment(
    bp: &mut Blueprint,
    styles: &Styles,
    chart_doc: &RichDocChart,
) -> Result<u64, ConsorsOfficeError> {
    let doc_comp = bp.document();
    let w_pt = (chart_doc.width_emu as f32 / EMU_PER_POINT).max(36.0);
    let h_pt = (chart_doc.height_emu as f32 / EMU_PER_POINT).max(36.0);

    let mut drawable_fields = drawable_archive_fields(w_pt, h_pt, chart_doc.alt.as_deref());
    let title = clean_chart_label(&chart_doc.title);
    if !title.is_empty() {
        let title_storage = write_simple_storage(bp, styles, &title)?;
        drawable_fields.push(reference(drawable::TITLE, title_storage));
    }

    let mut grid_fields: Vec<Fld> = Vec::new();
    for cat in &chart_doc.categories {
        grid_fields.push(string(chart::GRID_ROW_NAMES, &clean_chart_label(cat)));
    }
    for ser in &chart_doc.series {
        grid_fields.push(string(chart::GRID_COL_NAMES, &clean_chart_label(&ser.name)));
    }
    for r in 0..chart_doc.categories.len() {
        let mut row_cells: Vec<Fld> = Vec::with_capacity(chart_doc.series.len());
        for ser in &chart_doc.series {
            if let Some(val) = ser.values.get(r) {
                row_cells.push(msg(
                    chart::ROW_VALUES,
                    vec![double(chart::VAL_NUMBER, val.get())],
                ));
            } else {
                row_cells.push(bytes(chart::ROW_VALUES, Vec::new()));
            }
        }
        grid_fields.push(msg(chart::GRID_ROWS, row_cells));
    }

    let chart_ext = msg(
        chart::EXTENSION,
        vec![
            varint(chart::CHART_TYPE, pages_chart_type_code(chart_doc.kind)),
            msg(chart::GRID, grid_fields),
        ],
    );
    drawable_fields.push(chart_ext);

    let chart_obj = bp.add(doc_comp, ty::CHART, &drawable_fields)?;
    bp.add(doc_comp, ty::ATTACHMENT, &[reference(1, chart_obj)])
}

fn write_footnote_attachment(
    bp: &mut Blueprint,
    styles: &Styles,
    note: &RichNote,
) -> Result<u64, ConsorsOfficeError> {
    let doc_comp = bp.document();
    let cleaned = clean(&note.text.replace('\n', " "));
    let note_storage = write_simple_storage(bp, styles, &cleaned)?;
    bp.add(
        doc_comp,
        ty::FOOTNOTE_ATTACHMENT,
        &[reference(footnote::TEXT_STORAGE, note_storage)],
    )
}

fn write_comment_highlight(bp: &mut Blueprint, text: &str) -> Result<u64, ConsorsOfficeError> {
    let doc_comp = bp.document();
    let text_obj = bp.add(doc_comp, ty::COMMENT_TEXT, &[string(1, text)])?;
    bp.add(doc_comp, ty::HIGHLIGHT, &[reference(1, text_obj)])
}

/// Notes anchored by non-deleted runs in `doc.body_blocks()` in exact mark emission order, plus
/// the count of validated notes in `doc.notes` that have no body anchor (and therefore cannot be
/// written to `.pages`).
pub(super) fn body_anchored_notes(doc: &RichDocument) -> (Vec<RichNote>, usize) {
    let notes = doc.validated_notes();
    let by_key: HashMap<(crate::RichNoteKind, u32), &RichNote> =
        notes.iter().map(|n| ((n.kind, n.id), n)).collect();
    let mut emitted: Vec<RichNote> = Vec::new();
    let mut referenced_keys: HashSet<(crate::RichNoteKind, u32)> = HashSet::new();
    for block in doc.body_blocks() {
        let RichBlock::Paragraph(p) = block else {
            continue;
        };
        for run in &p.runs {
            if is_deleted_run(run) {
                continue;
            }
            if let Some(key) = run.note_ref {
                if emitted.len() < MAX_NOTES_PER_DOCUMENT {
                    referenced_keys.insert(key);
                    let text = by_key.get(&key).map_or(String::new(), |n| n.text.clone());
                    emitted.push(RichNote {
                        id: key.1,
                        kind: key.0,
                        text,
                    });
                }
            }
        }
    }
    let unreferenced = notes
        .iter()
        .filter(|n| !referenced_keys.contains(&(n.kind, n.id)))
        .count();
    (emitted, unreferenced)
}

/// Writes the body storage into the `Document` component under `body_id` and returns `body_id`,
/// the notes emitted in mark order, and the comments emitted in anchor order.
pub(super) fn write_body<'a>(
    bp: &mut Blueprint,
    styles: &mut Styles,
    doc: &'a RichDocument,
    body_id: u64,
    body_width_pt: f32,
    section_id: Option<u64>,
) -> Result<(u64, Vec<RichNote>, Vec<String>), ConsorsOfficeError> {
    check_document_images(doc)?;
    let validated_notes = doc.validated_notes();
    let note_by_key: HashMap<(crate::RichNoteKind, u32), &RichNote> = validated_notes
        .iter()
        .map(|n| ((n.kind, n.id), n))
        .collect();
    let comments = doc.validated_comments();
    let comment_by_id: HashMap<u32, String> = comments
        .iter()
        .filter_map(|c| {
            let trimmed = clean(&c.text.replace('\n', " ")).trim().to_string();
            (!trimmed.is_empty()).then_some((c.id, trimmed))
        })
        .collect();
    let doc_comp = bp.document();

    let mut text = String::new();
    let mut offset = 0u64;
    let mut paragraph_entries: Vec<Fld> = Vec::new();
    let mut list_levels: Vec<(u64, u64)> = Vec::new();
    let mut list_styles: Vec<(u64, u64)> = Vec::new();
    let mut layout_styles: Vec<(u64, u64)> = Vec::new();
    let mut character_entries: Vec<(u64, Option<u64>)> = Vec::new();
    let mut attachment_entries: Vec<Fld> = Vec::new();
    let mut smartfield_entries: Vec<Fld> = Vec::new();
    let mut footnote_entries: Vec<Fld> = Vec::new();
    let mut written_notes: Vec<RichNote> = Vec::new();
    let mut comment_anchors: Vec<(u64, u64, String)> = Vec::new();
    let mut used_comment_offsets: BTreeSet<u64> = BTreeSet::new();
    let mut anchored_comment_ids: BTreeSet<u32> = BTreeSet::new();

    let mut current_char: Option<u64> = None;
    let mut active_link: Option<&str> = None;
    let mut lines = 0usize;
    let mut runs = 0usize;
    let mut any_list_level = false;
    let mut table_budget = TableWriteBudget::default();
    let mut image_data: HashMap<&'a [u8], u64> = HashMap::new();
    let mut next_image_num = 0usize;

    let close_link = |active: &mut Option<&str>, entries: &mut Vec<Fld>, at: u64| {
        if active.take().is_some() {
            entries.push(entry(at, None));
        }
    };
    let next_free_offset = |used: &mut BTreeSet<u64>, preferred: u64| -> u64 {
        let mut at = preferred;
        while !used.insert(at) {
            at = at.saturating_add(1);
        }
        at
    };

    for block in doc.body_blocks() {
        match block {
            RichBlock::Paragraph(paragraph) => {
                lines += 1;
                if lines > MAX_PARAGRAPHS {
                    return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                        "Pages 쓰기: 문단 수가 열기 한도를 넘었습니다".to_string(),
                    ));
                }
                if lines > 1 {
                    close_link(&mut active_link, &mut smartfield_entries, offset);
                    text.push('\n');
                    offset += 1;
                }

                let base = match usize::from(paragraph.heading_level).min(6) {
                    0 => styles.body,
                    level => styles.headings[level - 1],
                };
                let pstyle = styles.paragraph_variation(bp, base, para_look_of(paragraph))?;
                paragraph_entries.push(entry(offset, Some(pstyle)));

                let (lvl, lstyle) = match paragraph.list {
                    None => (0u64, styles.list),
                    Some(RichListKind::Bullet | RichListKind::Task) => {
                        let lvl = u64::from(paragraph.list_level.min(8));
                        any_list_level |= lvl > 0;
                        (lvl, styles.list_variation(bp, ListLook::Bullet)?)
                    }
                    Some(RichListKind::Ordered) => {
                        let lvl = u64::from(paragraph.list_level.min(8));
                        any_list_level |= lvl > 0;
                        let code =
                            ListLook::ordered_code(paragraph.list_number.unwrap_or_default());
                        (lvl, styles.list_variation(bp, ListLook::Ordered(code))?)
                    }
                };
                push_run_change(&mut list_levels, offset, lvl);
                push_run_change(&mut list_styles, offset, lstyle);

                let cstyle = match paragraph.columns.filter(|c| c.count >= 2) {
                    Some(cols) => styles.column_variation(bp, cols, body_width_pt)?,
                    None => styles.body_column,
                };
                push_run_change(&mut layout_styles, offset, cstyle);

                for run in &paragraph.runs {
                    if is_deleted_run(run) {
                        continue;
                    }
                    if let Some(cid) = run.comment_id {
                        if anchored_comment_ids.insert(cid) {
                            if let Some(comment_text) = comment_by_id.get(&cid) {
                                if comment_anchors.len() >= MAX_MARK_ENTRIES {
                                    return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                                        "Pages 쓰기: 댓글 수가 열기 한도를 넘었습니다".to_string(),
                                    ));
                                }
                                let hl_id = write_comment_highlight(bp, comment_text)?;
                                let at = next_free_offset(&mut used_comment_offsets, offset);
                                comment_anchors.push((at, hl_id, comment_text.clone()));
                            }
                        }
                    }
                    if let Some(key) = run.note_ref {
                        if written_notes.len() < MAX_NOTES_PER_DOCUMENT {
                            if footnote_entries.len() >= MAX_MARK_ENTRIES {
                                return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                                    "Pages 쓰기: 각주 수가 열기 한도를 넘었습니다".to_string(),
                                ));
                            }
                            close_link(&mut active_link, &mut smartfield_entries, offset);
                            if current_char.is_some() {
                                character_entries.push((offset, None));
                                current_char = None;
                            }
                            let note = RichNote {
                                id: key.1,
                                kind: key.0,
                                text: note_by_key
                                    .get(&key)
                                    .map_or(String::new(), |n| n.text.clone()),
                            };
                            let fn_att_id = write_footnote_attachment(bp, styles, &note)?;
                            footnote_entries.push(entry(offset, Some(fn_att_id)));
                            written_notes.push(note);
                            text.push(storage::FOOTNOTE_MARK_CHAR);
                            offset += 1;
                        }
                        continue;
                    }
                    let piece = clean(&run.text);
                    if piece.is_empty() {
                        continue;
                    }
                    let split_scripts = run.font_face.is_none() && run.font_east_asia.is_some();
                    let wanted_link = run.link.as_deref().and_then(valid_pages_link);
                    if wanted_link != active_link {
                        if active_link.is_some() {
                            smartfield_entries.push(entry(offset, None));
                        }
                        if let Some(url) = wanted_link {
                            if smartfield_entries.len() + 2 > MAX_MARK_ENTRIES {
                                return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                                    "Pages 쓰기: 하이퍼링크 수가 열기 한도를 넘었습니다"
                                        .to_string(),
                                ));
                            }
                            let hid =
                                bp.add(doc_comp, ty::HYPERLINK, &[string(hyperlink::URL, url)])?;
                            smartfield_entries.push(entry(offset, Some(hid)));
                        }
                        active_link = wanted_link;
                    }

                    for (slice, is_ea) in split_script_slices(&piece, split_scripts) {
                        runs += 1;
                        if runs > MAX_RUNS {
                            return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                                "Pages 쓰기: 글자 구간 수가 열기 한도를 넘었습니다".to_string(),
                            ));
                        }
                        let look = look_of_for_script(
                            run,
                            default_half_points(paragraph.heading_level),
                            is_ea,
                        );
                        let wanted = if look.is_plain() {
                            None
                        } else {
                            Some(styles.character(bp, look)?)
                        };
                        if wanted != current_char {
                            character_entries.push((offset, wanted));
                            current_char = wanted;
                        }
                        text.push_str(slice);
                        offset += slice.encode_utf16().count() as u64;
                    }
                }
                close_link(&mut active_link, &mut smartfield_entries, offset);
            }
            RichBlock::Table(tbl) => {
                let Some(att_id) =
                    write_table_attachment(bp, styles, tbl, body_width_pt, &mut table_budget)?
                else {
                    continue;
                };
                lines += 1;
                if lines > MAX_PARAGRAPHS {
                    return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                        "Pages 쓰기: 문단 수가 열기 한도를 넘었습니다".to_string(),
                    ));
                }
                if lines > 1 {
                    close_link(&mut active_link, &mut smartfield_entries, offset);
                    text.push('\n');
                    offset += 1;
                }
                paragraph_entries.push(entry(offset, Some(styles.body)));
                push_run_change(&mut list_levels, offset, 0);
                push_run_change(&mut list_styles, offset, styles.list);
                push_run_change(&mut layout_styles, offset, styles.body_column);
                if current_char.is_some() {
                    character_entries.push((offset, None));
                    current_char = None;
                }
                attachment_entries.push(entry(offset, Some(att_id)));
                text.push('\u{FFFC}');
                offset += 1;

                for ci in tbl.validated_cell_images() {
                    lines += 1;
                    if lines > MAX_PARAGRAPHS {
                        return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                            "Pages 쓰기: 문단 수가 열기 한도를 넘었습니다".to_string(),
                        ));
                    }
                    close_link(&mut active_link, &mut smartfield_entries, offset);
                    text.push('\n');
                    offset += 1;
                    let img_att_id = write_image_attachment(
                        bp,
                        styles,
                        &ci.image,
                        &mut image_data,
                        &mut next_image_num,
                    )?;
                    paragraph_entries.push(entry(offset, Some(styles.body)));
                    push_run_change(&mut list_levels, offset, 0);
                    push_run_change(&mut list_styles, offset, styles.list);
                    push_run_change(&mut layout_styles, offset, styles.body_column);
                    attachment_entries.push(entry(offset, Some(img_att_id)));
                    text.push('\u{FFFC}');
                    offset += 1;
                }
            }
            RichBlock::Image(img) => {
                lines += 1;
                if lines > MAX_PARAGRAPHS {
                    return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                        "Pages 쓰기: 문단 수가 열기 한도를 넘었습니다".to_string(),
                    ));
                }
                if lines > 1 {
                    close_link(&mut active_link, &mut smartfield_entries, offset);
                    text.push('\n');
                    offset += 1;
                }
                let att_id =
                    write_image_attachment(bp, styles, img, &mut image_data, &mut next_image_num)?;
                paragraph_entries.push(entry(offset, Some(styles.body)));
                push_run_change(&mut list_levels, offset, 0);
                push_run_change(&mut list_styles, offset, styles.list);
                push_run_change(&mut layout_styles, offset, styles.body_column);
                if current_char.is_some() {
                    character_entries.push((offset, None));
                    current_char = None;
                }
                attachment_entries.push(entry(offset, Some(att_id)));
                text.push('\u{FFFC}');
                offset += 1;
            }
            RichBlock::Chart(chart) => {
                lines += 1;
                if lines > MAX_PARAGRAPHS {
                    return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                        "Pages 쓰기: 문단 수가 열기 한도를 넘었습니다".to_string(),
                    ));
                }
                if lines > 1 {
                    close_link(&mut active_link, &mut smartfield_entries, offset);
                    text.push('\n');
                    offset += 1;
                }
                paragraph_entries.push(entry(offset, Some(styles.body)));
                push_run_change(&mut list_levels, offset, 0);
                push_run_change(&mut list_styles, offset, styles.list);
                push_run_change(&mut layout_styles, offset, styles.body_column);
                if current_char.is_some() {
                    character_entries.push((offset, None));
                    current_char = None;
                }
                if chart.is_valid() {
                    let att_id = write_chart_attachment(bp, styles, chart)?;
                    attachment_entries.push(entry(offset, Some(att_id)));
                    text.push('\u{FFFC}');
                    offset += 1;
                } else {
                    let chart_text = clean(chart.fallback_title());
                    text.push_str(&chart_text);
                    offset += chart_text.encode_utf16().count() as u64;
                }
            }
        }
    }
    for comment in &comments {
        if anchored_comment_ids.contains(&comment.id) {
            continue;
        }
        let Some(comment_text) = comment_by_id.get(&comment.id) else {
            continue;
        };
        if comment_anchors.len() >= MAX_MARK_ENTRIES {
            return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                "Pages 쓰기: 댓글 수가 열기 한도를 넘었습니다".to_string(),
            ));
        }
        let hl_id = write_comment_highlight(bp, comment_text)?;
        let at = next_free_offset(&mut used_comment_offsets, 0);
        comment_anchors.push((at, hl_id, comment_text.clone()));
    }

    if lines == 0 {
        paragraph_entries.push(entry(0, Some(styles.body)));
        list_styles.push((0, styles.list));
        layout_styles.push((0, styles.body_column));
    }

    let mut fields = vec![varint(1, 0), reference(2, styles.stylesheet)];
    if !text.is_empty() {
        fields.push(string(storage::TEXT, &text));
    }
    fields.push(table(storage::PARA_STYLE_TABLE, paragraph_entries));
    if any_list_level {
        if list_levels.first().map(|(i, _)| *i) != Some(0) {
            list_levels.insert(0, (0, 0));
        }
        fields.push(table(
            storage::LIST_LEVEL_TABLE,
            list_levels
                .into_iter()
                .map(|(at, lvl)| level_entry(at, lvl))
                .collect(),
        ));
    } else {
        fields.push(zero_entry(storage::LIST_LEVEL_TABLE));
    }
    if list_styles.first().map(|(i, _)| *i) != Some(0) {
        list_styles.insert(0, (0, styles.list));
    }
    fields.push(table(
        storage::LIST_STYLE_TABLE,
        list_styles
            .into_iter()
            .map(|(at, id)| entry(at, Some(id)))
            .collect(),
    ));
    if !character_entries.is_empty() {
        if character_entries[0].0 != 0 {
            character_entries.insert(0, (0, None));
        }
        fields.push(table(
            storage::CHAR_STYLE_TABLE,
            character_entries
                .into_iter()
                .map(|(at, id)| entry(at, id))
                .collect(),
        ));
    }
    if !attachment_entries.is_empty() {
        fields.push(table(storage::ATTACHMENT_TABLE, attachment_entries));
    }
    fields.push(varint(10, 1));
    if !smartfield_entries.is_empty() {
        fields.push(table(storage::SMARTFIELD_TABLE, smartfield_entries));
    }
    if layout_styles.first().map(|(i, _)| *i) != Some(0) {
        layout_styles.insert(0, (0, styles.body_column));
    }
    fields.push(table(
        storage::LAYOUT_STYLE_TABLE,
        layout_styles
            .into_iter()
            .map(|(at, id)| entry(at, Some(id)))
            .collect(),
    ));
    fields.push(zero_entry(14));
    if !footnote_entries.is_empty() {
        fields.push(table(storage::FOOTNOTE_TABLE_V2, footnote_entries));
    }
    if let Some(sec_id) = section_id {
        fields.push(table(storage::SECTION_TABLE, vec![entry(0, Some(sec_id))]));
    }
    let mut ordered_comments = Vec::new();
    if !comment_anchors.is_empty() {
        comment_anchors.sort_unstable_by_key(|(at, _, _)| *at);
        let mut entries = Vec::with_capacity(comment_anchors.len());
        for (at, id, text) in comment_anchors {
            entries.push(entry(at, Some(id)));
            ordered_comments.push(text);
        }
        fields.push(table(23, entries));
    }
    fields.push(zero_entry(24));

    bp.put(doc_comp, body_id, TYPE_STORAGE, &fields)?;
    Ok((body_id, written_notes, ordered_comments))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn breaks_and_controls_are_cleaned() {
        assert_eq!(
            clean("a\r\nb\nc\u{0}d\u{FFFC}e\tf"),
            "a\u{2028}b\u{2028}cde\tf"
        );
    }

    #[test]
    fn colors_parse_from_six_hex_digits_only() {
        let run = |c: &str| RichRun {
            color: Some(c.to_string()),
            ..RichRun::plain("x")
        };
        assert_eq!(look_of(&run("FF8000"), 22).color, Some([255, 128, 0]));
        assert_eq!(look_of(&run("#ff8000"), 22).color, Some([255, 128, 0]));
        assert_eq!(look_of(&run("FF80"), 22).color, None);
        assert_eq!(look_of(&run("GG0000"), 22).color, None);
        assert!(look_of(&RichRun::plain("x"), 22).is_plain());
    }
}
