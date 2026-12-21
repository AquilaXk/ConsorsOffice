//! Shared storage-table builders, drawable geometry helpers, object attachment encoders
//! (pictures, charts, footnotes/endnotes, comment highlights), and the unified `\u{FFFC}`
//! attachment-paragraph emitter.

use std::collections::{HashMap, HashSet};

use super::package::Blueprint;
use super::styles::Styles;
use super::wire::{bytes, double, float, msg, reference, string, varint, Fld};
use crate::pages_schema::{chart, drawable, footnote, geometry, image, storage, ty};
use crate::rich_doc_chart::RichDocChart;
use crate::rich_notes::{is_deleted_run, MAX_NOTES_PER_DOCUMENT};
use crate::sheet_chart::ChartKind;
use crate::{
    ConsorsOfficeError, RichBlock, RichDocument, RichImage, RichImageFormat, RichNote, RichNoteKind,
};

const EMU_PER_POINT: f32 = 12_700.0;

/// Builds one storage attribute-table entry `{ 1: utf16_index, [2: object_ref] }`.
pub(super) fn table_entry(index: u64, object_id: Option<u64>) -> Fld {
    let mut fields = vec![varint(storage::ENTRY_INDEX, index)];
    if let Some(id) = object_id {
        fields.push(reference(storage::ENTRY_OBJECT, id));
    }
    msg(storage::TABLE_ENTRIES, fields)
}

/// Builds one list-level table entry `{ 1: utf16_index, 2: level }`.
pub(super) fn level_entry(index: u64, level: u64) -> Fld {
    msg(
        storage::TABLE_ENTRIES,
        vec![
            varint(storage::ENTRY_INDEX, index),
            varint(storage::ENTRY_LEVEL, level),
        ],
    )
}

/// Builds a default single-zero storage attribute table at `field_number`.
pub(super) fn zero_entry(field_number: u32) -> Fld {
    msg(
        field_number,
        vec![msg(1, vec![varint(1, 0), varint(2, 0), varint(3, 0)])],
    )
}

/// Appends or overwrites a run-table transition only when `value` changes.
pub(super) fn push_run_change(entries: &mut Vec<(u64, u64)>, offset: u64, value: u64) {
    if entries.last().map(|&(_, v)| v) != Some(value) {
        if let Some((last_off, last_val)) = entries.last_mut() {
            if *last_off == offset {
                *last_val = value;
                return;
            }
        }
        entries.push((offset, value));
    }
}

/// Cleans `text` in a single pass for single-line storage contexts (footnotes, comments, and
/// reader-normalized comparisons): line breaks become spaces, control characters and `\u{FFFC}`
/// are stripped, and `\t` is preserved.
pub(super) fn clean_single_line(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut chars = text.chars().peekable();
    while let Some(c) = chars.next() {
        match c {
            '\r' => {
                if chars.peek() == Some(&'\n') {
                    chars.next();
                }
                out.push(' ');
            }
            '\n' | '\u{B}' | '\u{C}' | '\u{2028}' | '\u{2029}' => out.push(' '),
            '\t' => out.push('\t'),
            '\u{FFFC}' => {}
            c if c.is_control() => {}
            c => out.push(c),
        }
    }
    out
}

/// Builds `TSD.DrawableArchive` fields carrying size geometry and optional alt-text description.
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

/// Writes an inline PNG/JPEG image (`TSD.ImageArchive` 3005 + `TSWP.DrawableAttachment` 2003),
/// deduplicating identical raw image payloads in `Data/`.
pub(super) fn write_image_attachment<'a>(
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

/// Maps [`ChartKind`] to its Pages `TSCH.ChartArchive` chart type code.
fn pages_chart_type_code(kind: ChartKind) -> u64 {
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

/// Returns the Korean chart type label produced when the reader decodes [`pages_chart_type_code`].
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

/// Sanitizes a chart title, category, series name, or alt text label.
pub(super) fn clean_chart_label(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    for c in raw.chars() {
        if matches!(c, '\n' | '\r' | '\u{2028}') {
            out.push(' ');
        } else if !c.is_control() && c != '\u{FFFC}' && c != storage::FOOTNOTE_MARK_CHAR {
            out.push(c);
        }
    }
    let trimmed = out.trim();
    if trimmed.len() == out.len() {
        out
    } else {
        trimmed.to_string()
    }
}

/// Writes a minimal single-style `TSWP.StorageArchive` (2001) used by chart titles and notes.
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
    fields.push(msg(
        storage::PARA_STYLE_TABLE,
        vec![table_entry(0, Some(styles.body))],
    ));
    fields.push(zero_entry(storage::LIST_LEVEL_TABLE));
    fields.push(msg(
        storage::LIST_STYLE_TABLE,
        vec![table_entry(0, Some(styles.list))],
    ));
    fields.push(varint(10, 1));
    fields.push(msg(
        storage::LAYOUT_STYLE_TABLE,
        vec![table_entry(0, Some(styles.body_column))],
    ));
    fields.push(zero_entry(14));
    fields.push(zero_entry(24));
    bp.add(doc_comp, ty::STORAGE, &fields)
}

/// Writes an inline chart (`TSCH.ChartDrawableArchive` 5021 + `TSWP.DrawableAttachment` 2003).
pub(super) fn write_chart_attachment(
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

    let mut grid_fields =
        Vec::with_capacity(chart_doc.categories.len() * 2 + chart_doc.series.len());
    for cat in &chart_doc.categories {
        grid_fields.push(string(chart::GRID_ROW_NAMES, &clean_chart_label(cat)));
    }
    for ser in &chart_doc.series {
        grid_fields.push(string(chart::GRID_COL_NAMES, &clean_chart_label(&ser.name)));
    }
    for r in 0..chart_doc.categories.len() {
        let mut row_cells = Vec::with_capacity(chart_doc.series.len());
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

    drawable_fields.push(msg(
        chart::EXTENSION,
        vec![
            varint(chart::CHART_TYPE, pages_chart_type_code(chart_doc.kind)),
            msg(chart::GRID, grid_fields),
        ],
    ));

    let chart_obj = bp.add(doc_comp, ty::CHART, &drawable_fields)?;
    bp.add(doc_comp, ty::ATTACHMENT, &[reference(1, chart_obj)])
}

/// Writes a footnote/endnote reference attachment (`2008`) pointing to its cleaned note storage.
pub(super) fn write_footnote_attachment(
    bp: &mut Blueprint,
    styles: &Styles,
    note: &RichNote,
) -> Result<u64, ConsorsOfficeError> {
    let doc_comp = bp.document();
    let cleaned = clean_single_line(&note.text);
    let note_storage = write_simple_storage(bp, styles, &cleaned)?;
    bp.add(
        doc_comp,
        ty::FOOTNOTE_ATTACHMENT,
        &[reference(footnote::TEXT_STORAGE, note_storage)],
    )
}

/// Writes a comment highlight anchor (`2013`) referencing its comment text record (`3056`).
pub(super) fn write_comment_highlight(
    bp: &mut Blueprint,
    text: &str,
) -> Result<u64, ConsorsOfficeError> {
    let doc_comp = bp.document();
    let text_obj = bp.add(doc_comp, ty::COMMENT_TEXT, &[string(1, text)])?;
    bp.add(doc_comp, ty::HIGHLIGHT, &[reference(1, text_obj)])
}

/// Collects notes anchored by non-deleted runs in `doc.body_blocks()` in emission order, along
/// with the count of validated notes in `doc.notes` that have no body anchor.
pub(super) fn body_anchored_notes(doc: &RichDocument) -> (Vec<RichNote>, usize) {
    let notes = doc.validated_notes();
    let by_key: HashMap<(RichNoteKind, u32), &RichNote> =
        notes.iter().map(|n| ((n.kind, n.id), n)).collect();
    let mut emitted = Vec::new();
    let mut referenced_keys = HashSet::new();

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

/// Accumulates body text and parallel UTF-16-indexed attribute tables, providing a single
/// `\u{FFFC}` attachment-paragraph path shared by tables, cell images, inline images, and charts.
pub(super) struct BodyFlow<'a> {
    pub text: String,
    pub offset: u64,
    pub lines: usize,
    pub paragraph_entries: Vec<Fld>,
    pub list_levels: Vec<(u64, u64)>,
    pub list_styles: Vec<(u64, u64)>,
    pub layout_styles: Vec<(u64, u64)>,
    pub character_entries: Vec<(u64, Option<u64>)>,
    pub attachment_entries: Vec<Fld>,
    pub smartfield_entries: Vec<Fld>,
    pub current_char: Option<u64>,
    pub active_link: Option<&'a str>,
}

impl<'a> BodyFlow<'a> {
    pub(super) fn new() -> Self {
        Self {
            text: String::new(),
            offset: 0,
            lines: 0,
            paragraph_entries: Vec::new(),
            list_levels: Vec::new(),
            list_styles: Vec::new(),
            layout_styles: Vec::new(),
            character_entries: Vec::new(),
            attachment_entries: Vec::new(),
            smartfield_entries: Vec::new(),
            current_char: None,
            active_link: None,
        }
    }

    pub(super) fn close_link(&mut self) {
        if self.active_link.take().is_some() {
            self.smartfield_entries.push(table_entry(self.offset, None));
        }
    }

    pub(super) fn reset_char_style(&mut self) {
        if self.current_char.is_some() {
            self.character_entries.push((self.offset, None));
            self.current_char = None;
        }
    }

    /// Starts a new paragraph, enforcing `max_paragraphs` and emitting the separating `\n`.
    pub(super) fn begin_paragraph(
        &mut self,
        max_paragraphs: usize,
    ) -> Result<(), ConsorsOfficeError> {
        self.lines += 1;
        if self.lines > max_paragraphs {
            return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                "Pages 쓰기: 문단 수가 열기 한도를 넘었습니다".to_string(),
            ));
        }
        if self.lines > 1 {
            self.close_link();
            self.text.push('\n');
            self.offset += 1;
        }
        Ok(())
    }

    fn begin_body_object_paragraph(
        &mut self,
        styles: &Styles,
        max_paragraphs: usize,
    ) -> Result<(), ConsorsOfficeError> {
        self.begin_paragraph(max_paragraphs)?;
        self.paragraph_entries
            .push(table_entry(self.offset, Some(styles.body)));
        push_run_change(&mut self.list_levels, self.offset, 0);
        push_run_change(&mut self.list_styles, self.offset, styles.list);
        push_run_change(&mut self.layout_styles, self.offset, styles.body_column);
        self.reset_char_style();
        Ok(())
    }

    /// Emits a standalone `\u{FFFC}` paragraph anchored to an already-created `att_id`.
    pub(super) fn emit_attachment_id(
        &mut self,
        styles: &Styles,
        att_id: u64,
        max_paragraphs: usize,
    ) -> Result<(), ConsorsOfficeError> {
        self.begin_body_object_paragraph(styles, max_paragraphs)?;
        self.attachment_entries
            .push(table_entry(self.offset, Some(att_id)));
        self.text.push('\u{FFFC}');
        self.offset += 1;
        Ok(())
    }

    /// Checks paragraph budget, constructs an attachment via `build`, and emits its `\u{FFFC}`
    /// paragraph.
    pub(super) fn emit_attachment_paragraph<F>(
        &mut self,
        styles: &Styles,
        max_paragraphs: usize,
        build: F,
    ) -> Result<(), ConsorsOfficeError>
    where
        F: FnOnce(&Styles) -> Result<u64, ConsorsOfficeError>,
    {
        if self.lines >= max_paragraphs {
            return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                "Pages 쓰기: 문단 수가 열기 한도를 넘었습니다".to_string(),
            ));
        }
        let att_id = build(styles)?;
        self.emit_attachment_id(styles, att_id, max_paragraphs)
    }

    /// Emits a plain body-styled paragraph carrying `cleaned_text` (used for chart fallback text).
    pub(super) fn emit_plain_body_paragraph(
        &mut self,
        styles: &Styles,
        cleaned_text: &str,
        max_paragraphs: usize,
    ) -> Result<(), ConsorsOfficeError> {
        self.begin_body_object_paragraph(styles, max_paragraphs)?;
        self.text.push_str(cleaned_text);
        self.offset += cleaned_text.encode_utf16().count() as u64;
        Ok(())
    }
}
