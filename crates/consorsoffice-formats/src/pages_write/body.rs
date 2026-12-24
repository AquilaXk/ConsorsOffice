//! Body text storage writer (`TSWP.StorageArchive`, type 2001): text sanitization, script-run
//! splitting for East Asian font pairs, character/paragraph/list/column formatting, hyperlinks,
//! footnote/endnote marks, comment highlights, and inline object attachment paragraphs.

use std::collections::{BTreeSet, HashMap};

use super::objects::{
    clean_single_line, level_entry, push_run_change, table_entry, write_chart_attachment,
    write_comment_highlight, write_footnote_attachment, write_image_attachment, zero_entry,
    BodyFlow,
};
use super::package::Blueprint;
use super::styles::{default_half_points, CharLook, ListLook, ParaLook, Styles};
use super::tables::{write_table_attachment, TableWriteBudget};
use super::wire::{msg, reference, string, varint, Fld};
use crate::pages_schema::{hyperlink, storage, ty};
use crate::rich_image::check_document_images;
use crate::rich_notes::{is_deleted_run, MAX_NOTES_PER_DOCUMENT};
use crate::rich_table::safe_cell_link_url;
use crate::{
    ConsorsOfficeError, RichAlignment, RichBlock, RichDocument, RichField, RichLineSpacing,
    RichListKind, RichNote, RichNoteKind, RichNumberEnclosure, RichNumberFormat, RichParagraph,
    RichRun, MAX_LINE_SPACING_TWIPS, MAX_PARA_SPACING_TWIPS,
};

/// Reader-aligned document ceilings enforced fail-closed during writing.
const MAX_PARAGRAPHS: usize = 200_000;
const MAX_RUNS: usize = 1_000_000;
const MAX_MARK_ENTRIES: usize = 50_000;
const MAX_FONT_NAME_BYTES: usize = 128;
const MAX_HALF_POINTS: u16 = 1_999;
const MAX_INDENT_TWIPS: i32 = 20_000;
const MAX_SPACING_PERCENT: u16 = 1_000;
/// In-paragraph line break stored in `TSWP.StorageArchive` text.
const LINE_BREAK: char = '\u{2028}';

/// Sanitizes body run text for `TSWP.StorageArchive`: line breaks normalize to `\u{2028}`,
/// `\t` is kept, and control characters plus `\u{FFFC}` are stripped.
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

/// Validates an external hyperlink URL for `TSWP.HyperlinkFieldArchive` (`http`, `https`,
/// `mailto`, `tel`, `ftp`); in-document `#...` anchors and overlong URLs are rejected.
pub(super) fn valid_pages_link(raw: &str) -> Option<&str> {
    let url = safe_cell_link_url(raw)?;
    (!url.starts_with('#') && url.len() <= hyperlink::MAX_URL_BYTES).then_some(url)
}

fn parse_rgb(raw: &str) -> Option<[u8; 3]> {
    let rgb = crate::hex_codec::parse_rgb_trimmed_hash(raw)?;
    Some([(rgb >> 16) as u8, (rgb >> 8) as u8, rgb as u8])
}

/// Returns `true` when `c` belongs to East Asian scripts (Hangul, CJK, Kana, or Fullwidth).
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

/// Zero-allocation iterator yielding contiguous `(slice, is_east_asian)` segments of a run.
pub(super) struct ScriptSlices<'a> {
    rest: &'a str,
    split_scripts: bool,
}

/// Splits `text` along East Asian / non-East Asian script boundaries when `split_scripts` is
/// `true`; otherwise yields `(text, false)` once with zero allocation.
pub(super) fn split_script_slices(text: &str, split_scripts: bool) -> ScriptSlices<'_> {
    ScriptSlices {
        rest: text,
        split_scripts,
    }
}

impl<'a> Iterator for ScriptSlices<'a> {
    type Item = (&'a str, bool);

    fn next(&mut self) -> Option<Self::Item> {
        if self.rest.is_empty() {
            return None;
        }
        if !self.split_scripts {
            let whole = self.rest;
            self.rest = "";
            return Some((whole, false));
        }
        let mut chars = self.rest.char_indices();
        let (_, first) = chars.next()?;
        let first_ea = is_east_asian_char(first);
        for (idx, ch) in chars {
            if is_east_asian_char(ch) != first_ea {
                let (head, tail) = self.rest.split_at(idx);
                self.rest = tail;
                return Some((head, first_ea));
            }
        }
        let whole = self.rest;
        self.rest = "";
        Some((whole, first_ea))
    }
}

/// Reports whether a run carries formatting that `.pages` cannot represent faithfully.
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

/// Reports whether a paragraph carries attributes that `.pages` cannot represent faithfully.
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

/// Builds the character style key for `run` using the primary (non-East Asian) font.
pub(super) fn look_of(run: &RichRun, default_half_points: u16) -> CharLook {
    look_of_for_script(run, default_half_points, false)
}

/// Builds the character style key for a Latin (`east_asian = false`) or East Asian slice of `run`.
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
        strike: run.strike || run.advanced.fx.double_strike,
        size_half_pt: run.size_half_pt.filter(|&s| s > 0 && s <= MAX_HALF_POINTS),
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
        RichAlignment::Justify | RichAlignment::Distribute => 3,
    }
}

pub(super) fn para_look_of(p: &RichParagraph) -> ParaLook {
    ParaLook {
        alignment: p.alignment.map(alignment_value),
        first_line_indent_twips: p
            .first_line_indent_twips
            .filter(|&t| t != 0 && t.saturating_abs() <= MAX_INDENT_TWIPS),
        left_indent_twips: p
            .left_indent_twips
            .filter(|&t| t > 0 && t <= MAX_INDENT_TWIPS as u32),
        right_indent_twips: p
            .right_indent_twips
            .filter(|&t| t > 0 && t <= MAX_INDENT_TWIPS as u32),
        line_spacing: p
            .line_spacing
            .filter(|&s| s != RichLineSpacing::Multiple(100) && line_spacing_fits(s)),
        space_before_twips: p
            .space_before_twips
            .filter(|&t| t > 0 && t <= MAX_PARA_SPACING_TWIPS),
        space_after_twips: p
            .space_after_twips
            .filter(|&t| t > 0 && t <= MAX_PARA_SPACING_TWIPS),
    }
}

fn line_spacing_fits(spacing: RichLineSpacing) -> bool {
    match spacing {
        RichLineSpacing::Multiple(pct) => (1..=MAX_SPACING_PERCENT).contains(&pct),
        RichLineSpacing::AtLeast(twips) | RichLineSpacing::Exact(twips) => {
            (1..=MAX_LINE_SPACING_TWIPS).contains(&twips)
        }
        RichLineSpacing::Between(twips) => twips <= MAX_LINE_SPACING_TWIPS,
    }
}

fn next_free_offset(used: &mut BTreeSet<u64>, preferred: u64) -> u64 {
    let mut at = preferred;
    while !used.insert(at) {
        let Some(next) = at.checked_add(1) else {
            break;
        };
        at = next;
    }
    at
}

/// Writes the document body `TSWP.StorageArchive` (2001) under `body_id` and returns
/// `(body_id, emitted_notes, ordered_comments)`.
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
    let note_by_key: HashMap<(RichNoteKind, u32), &RichNote> = validated_notes
        .iter()
        .map(|n| ((n.kind, n.id), n))
        .collect();
    let comments = doc.validated_comments();
    let comment_by_id: HashMap<u32, String> = comments
        .iter()
        .filter_map(|c| {
            let cleaned = clean_single_line(&c.text);
            let trimmed = cleaned.trim();
            if trimmed.is_empty() {
                None
            } else if trimmed.len() == cleaned.len() {
                Some((c.id, cleaned))
            } else {
                Some((c.id, trimmed.to_string()))
            }
        })
        .collect();

    let doc_comp = bp.document();
    let mut flow = BodyFlow::new();
    let mut footnote_entries = Vec::new();
    let mut written_notes = Vec::new();
    let mut comment_anchors: Vec<(u64, u64, String)> = Vec::new();
    let mut used_comment_offsets = BTreeSet::new();
    let mut anchored_comment_ids = BTreeSet::new();
    let mut runs = 0usize;
    let mut any_list_level = false;
    let mut table_budget = TableWriteBudget::default();
    let mut image_data: HashMap<&'a [u8], u64> = HashMap::new();
    let mut next_image_num = 0usize;

    for block in doc.body_blocks() {
        match block {
            RichBlock::Paragraph(paragraph) => {
                flow.begin_paragraph(MAX_PARAGRAPHS)?;

                let base = match usize::from(paragraph.heading_level).min(6) {
                    0 => styles.body,
                    level => styles.headings[level - 1],
                };
                let pstyle = styles.paragraph_variation(bp, base, para_look_of(paragraph))?;
                flow.paragraph_entries
                    .push(table_entry(flow.offset, Some(pstyle)));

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
                push_run_change(&mut flow.list_levels, flow.offset, lvl);
                push_run_change(&mut flow.list_styles, flow.offset, lstyle);

                let cstyle = match paragraph.columns.filter(|c| c.count >= 2) {
                    Some(cols) => styles.column_variation(bp, cols, body_width_pt)?,
                    None => styles.body_column,
                };
                push_run_change(&mut flow.layout_styles, flow.offset, cstyle);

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
                                let at = next_free_offset(&mut used_comment_offsets, flow.offset);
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
                            flow.close_link();
                            flow.reset_char_style();
                            let note = RichNote {
                                id: key.1,
                                kind: key.0,
                                text: note_by_key
                                    .get(&key)
                                    .map_or(String::new(), |n| n.text.clone()),
                            };
                            let fn_att_id = write_footnote_attachment(bp, styles, &note)?;
                            footnote_entries.push(table_entry(flow.offset, Some(fn_att_id)));
                            written_notes.push(note);
                            flow.text.push(storage::FOOTNOTE_MARK_CHAR);
                            flow.offset += 1;
                        }
                        continue;
                    }

                    let piece = clean(&run.text);
                    if piece.is_empty() {
                        continue;
                    }
                    let wanted_link = run.link.as_deref().and_then(valid_pages_link);
                    if wanted_link != flow.active_link {
                        if flow.active_link.is_some() {
                            flow.smartfield_entries.push(table_entry(flow.offset, None));
                        }
                        if let Some(url) = wanted_link {
                            if flow.smartfield_entries.len() + 2 > MAX_MARK_ENTRIES {
                                return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                                    "Pages 쓰기: 하이퍼링크 수가 열기 한도를 넘었습니다"
                                        .to_string(),
                                ));
                            }
                            let hid =
                                bp.add(doc_comp, ty::HYPERLINK, &[string(hyperlink::URL, url)])?;
                            flow.smartfield_entries
                                .push(table_entry(flow.offset, Some(hid)));
                        }
                        flow.active_link = wanted_link;
                    }

                    let split_scripts = run.font_face.is_none() && run.font_east_asia.is_some();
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
                        if wanted != flow.current_char {
                            flow.character_entries.push((flow.offset, wanted));
                            flow.current_char = wanted;
                        }
                        flow.text.push_str(slice);
                        flow.offset += slice.encode_utf16().count() as u64;
                    }
                }
                flow.close_link();
            }
            _ => write_non_paragraph_block(
                block,
                bp,
                styles,
                &mut flow,
                body_width_pt,
                &mut table_budget,
                &mut image_data,
                &mut next_image_num,
            )?,
        }
    }
    append_unattached_comment_anchors(
        bp,
        &comments,
        &comment_by_id,
        &anchored_comment_ids,
        &mut comment_anchors,
        &mut used_comment_offsets,
    )?;

    let handled_comment_texts = {
        let mut ordered = comment_anchors.clone();
        ordered.sort_unstable_by_key(|(at, _, _)| *at);
        ordered.into_iter().map(|(_, _, text)| text).collect()
    };
    let fields = build_body_storage_fields(
        flow,
        styles,
        any_list_level,
        footnote_entries,
        comment_anchors,
        section_id,
    );
    bp.put(doc_comp, body_id, ty::STORAGE, &fields)?;
    Ok((body_id, written_notes, handled_comment_texts))
}

#[expect(
    clippy::too_many_arguments,
    reason = "body block dispatch threads writer state and attachment caches"
)]
fn write_non_paragraph_block<'a>(
    block: &'a RichBlock,
    bp: &mut Blueprint,
    styles: &mut Styles,
    flow: &mut BodyFlow<'a>,
    body_width_pt: f32,
    table_budget: &mut TableWriteBudget,
    image_data: &mut HashMap<&'a [u8], u64>,
    next_image_num: &mut usize,
) -> Result<(), ConsorsOfficeError> {
    match block {
        RichBlock::Table(tbl) => {
            let Some(att_id) =
                write_table_attachment(bp, styles, tbl, body_width_pt, table_budget)?
            else {
                return Ok(());
            };
            flow.emit_attachment_id(styles, att_id, MAX_PARAGRAPHS)?;
            for ci in tbl.validated_cell_images() {
                flow.emit_attachment_paragraph(styles, MAX_PARAGRAPHS, |st| {
                    write_image_attachment(bp, st, &ci.image, image_data, next_image_num)
                })?;
            }
        }
        RichBlock::Image(img) => {
            flow.emit_attachment_paragraph(styles, MAX_PARAGRAPHS, |st| {
                write_image_attachment(bp, st, img, image_data, next_image_num)
            })?;
        }
        RichBlock::ExternalImage(ext) => {
            let fallback = clean(&ext.fallback_text());
            flow.emit_plain_body_paragraph(styles, &fallback, MAX_PARAGRAPHS)?;
        }
        RichBlock::Chart(chart) => {
            if chart.is_valid() {
                flow.emit_attachment_paragraph(styles, MAX_PARAGRAPHS, |st| {
                    write_chart_attachment(bp, st, chart)
                })?;
            } else {
                let fallback = clean(chart.fallback_title());
                flow.emit_plain_body_paragraph(styles, &fallback, MAX_PARAGRAPHS)?;
            }
        }
        RichBlock::Paragraph(_) => {}
    }
    Ok(())
}

fn append_unattached_comment_anchors(
    bp: &mut Blueprint,
    comments: &[crate::rich_notes::RichComment],
    comment_by_id: &HashMap<u32, String>,
    anchored_comment_ids: &BTreeSet<u32>,
    comment_anchors: &mut Vec<(u64, u64, String)>,
    used_comment_offsets: &mut BTreeSet<u64>,
) -> Result<(), ConsorsOfficeError> {
    for comment in comments {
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
        let at = next_free_offset(used_comment_offsets, 0);
        comment_anchors.push((at, hl_id, comment_text.clone()));
    }
    Ok(())
}

fn build_body_storage_fields(
    mut flow: BodyFlow<'_>,
    styles: &Styles,
    any_list_level: bool,
    footnote_entries: Vec<Fld>,
    comment_anchors: Vec<(u64, u64, String)>,
    section_id: Option<u64>,
) -> Vec<Fld> {
    if flow.lines == 0 {
        flow.paragraph_entries
            .push(table_entry(0, Some(styles.body)));
        flow.list_styles.push((0, styles.list));
        flow.layout_styles.push((0, styles.body_column));
    }
    let mut fields: Vec<Fld> = vec![varint(1, 0), reference(2, styles.stylesheet)];
    if !flow.text.is_empty() {
        fields.push(string(storage::TEXT, &flow.text));
    }
    fields.push(msg(storage::PARA_STYLE_TABLE, flow.paragraph_entries));
    if any_list_level {
        if flow.list_levels.first().map(|&(i, _)| i) != Some(0) {
            flow.list_levels.insert(0, (0, 0));
        }
        fields.push(msg(
            storage::LIST_LEVEL_TABLE,
            flow.list_levels
                .into_iter()
                .map(|(at, lvl)| level_entry(at, lvl))
                .collect(),
        ));
    } else {
        fields.push(zero_entry(storage::LIST_LEVEL_TABLE));
    }
    if flow.list_styles.first().map(|&(i, _)| i) != Some(0) {
        flow.list_styles.insert(0, (0, styles.list));
    }
    fields.push(msg(
        storage::LIST_STYLE_TABLE,
        flow.list_styles
            .into_iter()
            .map(|(at, id)| table_entry(at, Some(id)))
            .collect(),
    ));
    if !flow.character_entries.is_empty() {
        if flow.character_entries[0].0 != 0 {
            flow.character_entries.insert(0, (0, None));
        }
        fields.push(msg(
            storage::CHAR_STYLE_TABLE,
            flow.character_entries
                .into_iter()
                .map(|(at, id)| table_entry(at, id))
                .collect(),
        ));
    }
    if !flow.attachment_entries.is_empty() {
        fields.push(msg(storage::ATTACHMENT_TABLE, flow.attachment_entries));
    }
    fields.push(varint(10, 1));
    if !flow.smartfield_entries.is_empty() {
        fields.push(msg(storage::SMARTFIELD_TABLE, flow.smartfield_entries));
    }
    if flow.layout_styles.first().map(|&(i, _)| i) != Some(0) {
        flow.layout_styles.insert(0, (0, styles.body_column));
    }
    fields.push(msg(
        storage::LAYOUT_STYLE_TABLE,
        flow.layout_styles
            .into_iter()
            .map(|(at, id)| table_entry(at, Some(id)))
            .collect(),
    ));
    fields.push(zero_entry(14));
    if !footnote_entries.is_empty() {
        fields.push(msg(storage::FOOTNOTE_TABLE_V2, footnote_entries));
    }
    if let Some(sec_id) = section_id {
        fields.push(msg(
            storage::SECTION_TABLE,
            vec![table_entry(0, Some(sec_id))],
        ));
    }
    if !comment_anchors.is_empty() {
        let mut comment_anchors = comment_anchors;
        comment_anchors.sort_unstable_by_key(|(at, _, _)| *at);
        let mut entries = Vec::with_capacity(comment_anchors.len());
        for (at, id, _) in comment_anchors {
            entries.push(table_entry(at, Some(id)));
        }
        fields.push(msg(23, entries));
    }
    fields.push(zero_entry(24));
    fields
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

    #[test]
    fn script_slices_split_mixed_runs_without_allocating() {
        let mixed: Vec<_> = split_script_slices("Hello 한글 World", true).collect();
        assert_eq!(
            mixed,
            vec![("Hello ", false), ("한글", true), (" World", false)]
        );
        let unsplit: Vec<_> = split_script_slices("Hello 한글", false).collect();
        assert_eq!(unsplit, vec![("Hello 한글", false)]);
    }
}
