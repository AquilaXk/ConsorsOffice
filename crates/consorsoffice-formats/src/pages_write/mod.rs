//! Pages IWA package writer: encodes a [`RichDocument`] into a Stored ZIP `.pages` archive.
//!
//! Supported features:
//! - Body paragraphs, `Heading 1..=6`, document `RichDefaults`, alignment, left/right/first-line
//!   indents, line spacing, paragraph spacing, and equal/unequal multi-column layouts.
//! - Character formatting (`bold`, `italic`, `underline`, `strike`, font size, font family with
//!   East Asian script splitting, text color, highlight, tracking, superscript/subscript) and
//!   external hyperlinks (`http`, `https`, `mailto`, `tel`, `ftp`).
//! - Bullet and 9-level numbered lists, inline PNG/JPEG pictures (`Data/` deduplication, alt text,
//!   display size), inline charts (data grid, type code, title/alt), footnotes/endnotes with
//!   document-wide numbering settings, and comment highlights.
//! - Multi-tile tables (256 rows per tile) with merged regions, cell hyperlinks, column widths,
//!   cell background fills, and RLE cell borders.
//! - Page setup (paper dimensions, margins, header/footer insets, duplex facing pages) and
//!   3-zone section headers/footers (first-page and even/odd variants, page-number and
//!   page-count fields).
//!
//! Unrepresentable features (`RichToc` containers, empty `0x0` tables, internal `#_Toc<N>`
//! anchors, `page_break_before`, top binding/gutter, `page_start > 1`, `FileName` fields,
//! mixed footnote/endnote conversions, tracked revisions) are tallied by [`pages_write_loss`].
//! Debug builds round-trip verify every written package through [`read_pages`] before returning;
//! release builds skip that internal self-check so saving does not decode the package twice.

mod body;
mod frame;
mod identity;
mod objects;
mod package;
mod refs;
mod sections;
mod styles;
mod tables;
mod wire;

use std::collections::BTreeSet;

use crate::pages_schema::{root, settings, ty};
use crate::rich_read_pages::{note_label, read_pages};
use crate::{
    CellMerge, ConsorsOfficeError, RichBindingKind, RichBlock, RichDocument, RichImageFormat,
    RichNote, RichNoteKind, RichPageMargins, RichPagesNoteFormat, RichPagesNoteKind,
    RichPagesNoteNumbering, RichPagesNotes, RichPaper, TableBorderKind,
};
use package::{Blueprint, ROOT};
use styles::Styles;
use wire::{float, msg, reference, string, varint};

const TYPE_THEME: u32 = 10001;
const TYPE_ZORDER: u32 = 10015;
const PAPER_NAME: &str = "iso-a4";

/// Counts of document elements and formatting attributes omitted when saving to `.pages`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct PagesWriteLoss {
    /// Structural elements omitted (`RichToc` containers, `0x0` tables, invalid charts,
    /// unanchored notes, tracked revisions).
    pub elements: usize,
    /// Formatting, link, table-style, or page-setup attributes omitted or approximated.
    pub formats: usize,
}

impl PagesWriteLoss {
    /// Formats user-facing Korean save warnings; empty when nothing is lost.
    pub fn warnings(&self) -> Vec<String> {
        let mut out = Vec::new();
        if self.elements > 0 {
            out.push(format!("Pages 저장에서 빠진 요소 {}개", self.elements));
        }
        if self.formats > 0 {
            out.push(format!("Pages 저장에서 빠진 서식 {}곳", self.formats));
        }
        out
    }
}

/// Computes the honest element and formatting loss that [`pack_pages`] incurs for `doc`.
pub fn pages_write_loss(doc: &RichDocument) -> PagesWriteLoss {
    let mut loss = PagesWriteLoss::default();
    for block in doc.body_blocks() {
        match block {
            RichBlock::Paragraph(p) => {
                loss.elements += usize::from(p.toc.is_some());
                loss.formats += usize::from(body::paragraph_loses_format(p))
                    + p.runs.iter().filter(|r| body::run_loses_format(r)).count();
            }
            RichBlock::Table(t) => {
                if t.rows.is_empty() || t.column_count() == 0 {
                    loss.elements += 1;
                } else {
                    loss.formats += t
                        .validated_links()
                        .iter()
                        .filter(|l| body::valid_pages_link(&l.url).is_none())
                        .count();
                    if !t.col_widths_twips.is_empty() && t.validated_col_widths().is_none() {
                        loss.formats += 1;
                    }
                    loss.formats += t
                        .validated_cell_styles()
                        .iter()
                        .filter(|e| {
                            [
                                e.borders.top,
                                e.borders.right,
                                e.borders.bottom,
                                e.borders.left,
                            ]
                            .into_iter()
                            .any(|edge| edge.kind() == TableBorderKind::Double)
                        })
                        .count();
                    loss.formats += t.validated_cell_images().len();
                    loss.formats += t.validated_cell_paragraphs().len();
                }
            }
            RichBlock::Image(_) => {}
            RichBlock::ExternalImage(_) => {
                loss.elements += 1;
            }
            RichBlock::Chart(chart) => {
                if !chart.is_valid() {
                    loss.elements += 1;
                }
            }
        }
    }

    let frame = &doc.page_frame;
    if frame.binding.kind == RichBindingKind::Top || frame.binding.gutter > 0 {
        loss.formats += 1;
    }
    if frame.page_start.is_some_and(|n| n > 1) {
        loss.formats += 1;
    }
    if frame.paper.is_some() || frame.margins.is_some() {
        let paper = frame.paper.unwrap_or(RichPaper::A4);
        let margins = frame.margins.unwrap_or(RichPageMargins::PAGES_DEFAULT);
        if !paper.holds_bound(&margins, frame.binding) {
            loss.formats += 1;
        }
    }
    for strip in [
        &frame.header,
        &frame.footer,
        &frame.first_header,
        &frame.first_footer,
        &frame.even_header,
        &frame.even_footer,
    ] {
        for p in strip {
            loss.formats += usize::from(body::paragraph_loses_format(p))
                + p.runs.iter().filter(|r| body::run_loses_format(r)).count();
        }
    }

    let (emitted_notes, unreferenced_notes) = objects::body_anchored_notes(doc);
    let (note_kind, _, _) = effective_note_settings(doc, &emitted_notes);
    let footnote_count = emitted_notes
        .iter()
        .filter(|n| n.kind == RichNoteKind::Footnote)
        .count();
    let endnote_count = emitted_notes.len() - footnote_count;
    loss.elements += unreferenced_notes
        + doc
            .body_blocks()
            .filter_map(|b| match b {
                RichBlock::Paragraph(p) => {
                    Some(p.runs.iter().filter(|r| r.revision.is_some()).count())
                }
                _ => None,
            })
            .sum::<usize>();
    let converted_notes = if footnote_count > 0 && endnote_count > 0 {
        if note_kind == 0 {
            endnote_count
        } else {
            footnote_count
        }
    } else {
        0
    };
    loss.formats += converted_notes + usize::from(doc.track_changes);
    loss
}

#[derive(Debug, PartialEq, Eq)]
enum ExpectedBlock {
    Paragraph(String),
    /// Paragraph whose literal text segments are separated by per-page-restarted note labels.
    NoteTemplate(Vec<String>),
    Table(Vec<Vec<String>>, Vec<CellMerge>),
    Image(RichImageFormat, u32, u32),
}

fn effective_note_settings(doc: &RichDocument, emitted_notes: &[RichNote]) -> (u64, u64, u64) {
    let endnotes_only = !emitted_notes.is_empty()
        && emitted_notes
            .iter()
            .all(|n| n.kind == RichNoteKind::Endnote);
    let Some(pn) = doc.page_frame.pages_notes else {
        return (u64::from(endnotes_only), 0, 0);
    };
    let kind = if endnotes_only && pn.kind == RichPagesNoteKind::Footnote {
        1
    } else {
        pn.kind.pages_code()
    };
    (kind, pn.format.pages_code(), pn.numbering.pages_code())
}

fn expected_pages_notes(kind: u64, format: u64, numbering: u64) -> Option<RichPagesNotes> {
    let notes = RichPagesNotes {
        kind: RichPagesNoteKind::from_pages_code(kind),
        format: RichPagesNoteFormat::from_pages_code(format),
        numbering: RichPagesNoteNumbering::from_pages_code(numbering),
    };
    (!notes.is_default()).then_some(notes)
}

fn expected_blocks(
    doc: &RichDocument,
    endnotes_mode: bool,
    note_format: u64,
    per_page_notes: bool,
    written_notes: &[RichNote],
    ordered_comments: &[String],
) -> Vec<ExpectedBlock> {
    let mut out =
        Vec::with_capacity(doc.blocks.len() + written_notes.len() + ordered_comments.len() + 2);
    let mut next_note_ord = 0usize;

    for block in doc.body_blocks() {
        match block {
            RichBlock::Paragraph(p) => {
                if per_page_notes {
                    let mut segments = vec![String::new()];
                    for r in p
                        .runs
                        .iter()
                        .filter(|r| !crate::rich_notes::is_deleted_run(r))
                    {
                        match r.note_ref {
                            Some(_) if next_note_ord < written_notes.len() => {
                                next_note_ord += 1;
                                segments.push(String::new());
                            }
                            Some(_) => {}
                            None => {
                                if let Some(last) = segments.last_mut() {
                                    last.push_str(&objects::clean_single_line(&r.text));
                                }
                            }
                        }
                    }
                    if segments.len() > 1 {
                        out.push(ExpectedBlock::NoteTemplate(segments));
                    } else {
                        out.push(ExpectedBlock::Paragraph(
                            segments.into_iter().next().unwrap_or_default(),
                        ));
                    }
                } else {
                    let text: String = p
                        .runs
                        .iter()
                        .filter(|r| !crate::rich_notes::is_deleted_run(r))
                        .map(|r| match r.note_ref {
                            Some(_) if next_note_ord < written_notes.len() => {
                                next_note_ord += 1;
                                note_label(note_format, next_note_ord)
                            }
                            Some(_) => String::new(),
                            None => objects::clean_single_line(&r.text),
                        })
                        .collect();
                    out.push(ExpectedBlock::Paragraph(text));
                }
            }
            RichBlock::Table(t) => {
                let cols = t.column_count();
                if t.rows.is_empty() || cols == 0 {
                    continue;
                }
                let mut has_links = vec![vec![false; cols]; t.rows.len()];
                for l in t.validated_links() {
                    if body::valid_pages_link(&l.url).is_some() {
                        if let Some(cell) = has_links
                            .get_mut(l.row as usize)
                            .and_then(|r| r.get_mut(l.col as usize))
                        {
                            *cell = true;
                        }
                    }
                }
                let grid: Vec<Vec<String>> = t
                    .rows
                    .iter()
                    .enumerate()
                    .map(|(r_idx, r)| {
                        (0..cols)
                            .map(|c_idx| {
                                let raw = r.get(c_idx).map_or("", String::as_str);
                                if has_links[r_idx][c_idx] {
                                    raw.trim_end_matches('\n')
                                        .chars()
                                        .filter_map(|c| match c {
                                            '\n' | '\t' => Some(c),
                                            '\r' | '\u{2028}' | '\u{2029}' => Some(' '),
                                            '\u{FFFC}' => None,
                                            c if c.is_control() => None,
                                            c => Some(c),
                                        })
                                        .collect()
                                } else {
                                    raw.to_string()
                                }
                            })
                            .collect()
                    })
                    .collect();
                let merges: Vec<CellMerge> = t
                    .validated_merges()
                    .into_iter()
                    .filter(|m| {
                        m.row <= 0xFFFF
                            && m.col <= 0xFFFF
                            && m.row_span <= 0xFFFF
                            && m.col_span <= 0xFFFF
                    })
                    .collect();
                out.push(ExpectedBlock::Table(grid, merges));
                for ci in t.validated_cell_images() {
                    out.push(ExpectedBlock::Image(
                        ci.image.format(),
                        ci.image.width_px(),
                        ci.image.height_px(),
                    ));
                }
            }
            RichBlock::Image(img) => {
                out.push(ExpectedBlock::Image(
                    img.format(),
                    img.width_px(),
                    img.height_px(),
                ));
            }
            RichBlock::ExternalImage(ext) => {
                out.push(ExpectedBlock::Paragraph(objects::clean_single_line(
                    &ext.fallback_text(),
                )));
            }
            RichBlock::Chart(chart) => {
                if chart.is_valid() {
                    let kind_label = objects::pages_chart_type_label(chart.kind);
                    let title = objects::clean_chart_label(&chart.title);
                    let heading_line = if title.is_empty() {
                        format!("차트 ({kind_label})")
                    } else {
                        format!("차트: {title} ({kind_label})")
                    };
                    out.push(ExpectedBlock::Paragraph(heading_line));

                    let mut grid = Vec::with_capacity(chart.categories.len() + 1);
                    let mut hdr = Vec::with_capacity(chart.series.len() + 1);
                    hdr.push(String::new());
                    for ser in &chart.series {
                        hdr.push(objects::clean_chart_label(&ser.name));
                    }
                    grid.push(hdr);

                    for (r, cat) in chart.categories.iter().enumerate() {
                        let mut row = Vec::with_capacity(chart.series.len() + 1);
                        row.push(objects::clean_chart_label(cat));
                        for ser in &chart.series {
                            let cell = ser.values.get(r).map_or_else(String::new, |v| {
                                let n = v.get();
                                let n = if n == 0.0 { 0.0 } else { n };
                                if n.fract() == 0.0 && n.abs() < 1e15 {
                                    format!("{}", n as i64)
                                } else {
                                    n.to_string()
                                }
                            });
                            row.push(cell);
                        }
                        grid.push(row);
                    }
                    out.push(ExpectedBlock::Table(grid, Vec::new()));

                    if let Some(alt) = chart
                        .alt
                        .as_deref()
                        .map(objects::clean_chart_label)
                        .filter(|a| !a.is_empty() && a != &title)
                    {
                        out.push(ExpectedBlock::Paragraph(alt));
                    }
                } else {
                    out.push(ExpectedBlock::Paragraph(objects::clean_single_line(
                        chart.fallback_title(),
                    )));
                }
            }
        }
    }

    while matches!(out.last(), Some(ExpectedBlock::Paragraph(s)) if s.is_empty()) {
        out.pop();
    }
    if !written_notes.is_empty() {
        out.push(ExpectedBlock::Paragraph(
            if endnotes_mode { "미주" } else { "각주" }.to_string(),
        ));
        for (idx, note) in written_notes.iter().enumerate() {
            let note_body = objects::clean_single_line(&note.text);
            let suffix = if note_body.trim().is_empty() {
                " ".to_string()
            } else {
                format!(" {note_body}")
            };
            if per_page_notes {
                out.push(ExpectedBlock::NoteTemplate(vec![String::new(), suffix]));
            } else {
                let label = note_label(note_format, idx + 1);
                out.push(ExpectedBlock::Paragraph(format!("{label}{suffix}")));
            }
        }
    }
    if !ordered_comments.is_empty() {
        out.push(ExpectedBlock::Paragraph("댓글".to_string()));
        for text in ordered_comments {
            out.push(ExpectedBlock::Paragraph(text.clone()));
        }
    }
    out
}

/// Encodes `doc` into a Stored ZIP `.pages` archive and verifies the result by reading it back.
pub fn pack_pages(doc: &RichDocument) -> Result<Vec<u8>, ConsorsOfficeError> {
    let (emitted_notes, _) = objects::body_anchored_notes(doc);
    let (note_kind, note_format, note_numbering) = effective_note_settings(doc, &emitted_notes);

    let mut bp = Blueprint::new();
    let mut styles = Styles::define(&mut bp, doc.defaults.as_ref())?;
    let body_id = bp.allocate();
    let setup = sections::resolve_page_setup(
        &mut bp,
        &doc.page_frame,
        note_kind,
        note_format,
        note_numbering,
    )?;
    let section_id = sections::write_section(&mut bp, &mut styles, doc)?;
    let (body, written_notes, ordered_comments) = body::write_body(
        &mut bp,
        &mut styles,
        doc,
        body_id,
        setup.body_width_pt,
        section_id,
    )?;

    let document = bp.document();
    let floating = bp.add(document, ty::FLOATING_DRAWABLES, &[])?;
    let zorder = bp.add(document, TYPE_ZORDER, &[reference(1, body)])?;
    let theme = bp.add(document, TYPE_THEME, &styles.theme())?;
    let stylesheet = styles.stylesheet;
    styles.finish(&mut bp)?;

    let mut root_fields = vec![
        reference(2, stylesheet),
        reference(3, floating),
        reference(root::BODY_STORAGE, body),
        reference(6, theme),
    ];
    if let Some(settings_id) = setup.settings_id {
        root_fields.push(reference(root::SETTINGS, settings_id));
    }
    root_fields.extend([
        msg(
            15,
            vec![msg(
                1,
                vec![varint(10, 1), varint(12, 0), varint(15, 1), varint(16, 1)],
            )],
        ),
        reference(20, zorder),
        float(root::PAGE_WIDTH, setup.page_width_pt),
        float(root::PAGE_HEIGHT, setup.page_height_pt),
        float(root::LEFT_MARGIN, setup.left_pt),
        float(root::RIGHT_MARGIN, setup.right_pt),
        float(root::TOP_MARGIN, setup.top_pt),
        float(root::BOTTOM_MARGIN, setup.bottom_pt),
        float(root::HEADER_MARGIN, setup.header_pt),
        float(root::FOOTER_MARGIN, setup.footer_pt),
        float(38, 1.0),
        varint(39, u64::from(setup.page_width_pt > setup.page_height_pt)),
        varint(40, 0),
        varint(42, 0),
        string(43, " "),
        string(44, PAPER_NAME),
    ]);
    bp.put(document, ROOT, ty::DOCUMENT_ROOT, &root_fields)?;

    let bytes = bp.finish()?;
    let per_page_notes =
        note_numbering == settings::NUMBERING_PER_PAGE && !written_notes.is_empty();
    let expected = expected_blocks(
        doc,
        note_kind != 0,
        note_format,
        per_page_notes,
        &written_notes,
        &ordered_comments,
    );
    if cfg!(debug_assertions) {
        verify_written(
            &bytes,
            &expected,
            section_id.is_some(),
            expected_pages_notes(note_kind, note_format, note_numbering),
            per_page_notes,
            note_format,
            written_notes.len(),
        )?;
    }
    Ok(bytes)
}

fn matches_note_template(text: &str, segments: &[String], valid_labels: &[String]) -> bool {
    let Some((first, rest)) = segments.split_first() else {
        return text.is_empty();
    };
    if !text.starts_with(first.as_str()) {
        return false;
    }
    let mut positions = BTreeSet::new();
    positions.insert(first.len());
    for seg in rest {
        let mut next = BTreeSet::new();
        for &pos in &positions {
            let tail = &text[pos..];
            for lbl in valid_labels {
                if let Some(after_lbl) = tail.strip_prefix(lbl.as_str()) {
                    if after_lbl.starts_with(seg.as_str()) {
                        next.insert(pos + lbl.len() + seg.len());
                    }
                }
            }
        }
        if next.is_empty() {
            return false;
        }
        positions = next;
    }
    positions.contains(&text.len())
}

fn blocks_match(
    got: &[ExpectedBlock],
    expected: &[ExpectedBlock],
    per_page_notes: bool,
    note_format: u64,
    note_count: usize,
) -> bool {
    if got.len() != expected.len() {
        return false;
    }
    if !per_page_notes {
        return got == expected;
    }
    let valid_labels: Vec<String> = (1..=note_count)
        .map(|ord| note_label(note_format, ord))
        .collect();
    got.iter().zip(expected.iter()).all(|(g, e)| match (g, e) {
        (ExpectedBlock::Paragraph(gt), ExpectedBlock::NoteTemplate(segments)) => {
            matches_note_template(gt, segments, &valid_labels)
        }
        _ => g == e,
    })
}

/// Reads back `bytes` through [`read_pages`] and verifies body blocks, section frame presence,
/// and document-wide note settings.
fn verify_written(
    bytes: &[u8],
    expected: &[ExpectedBlock],
    wrote_section: bool,
    expected_notes: Option<RichPagesNotes>,
    per_page_notes: bool,
    note_format: u64,
    note_count: usize,
) -> Result<(), ConsorsOfficeError> {
    let (read, _) = read_pages(bytes)?;
    let got: Vec<ExpectedBlock> = read
        .blocks
        .iter()
        .filter(|b| !matches!(b, RichBlock::Paragraph(p) if p.frame_copy.is_some()))
        .map(|b| match b {
            RichBlock::Paragraph(p) => ExpectedBlock::Paragraph(p.plain_text()),
            RichBlock::Table(t) => ExpectedBlock::Table(t.rows.clone(), t.merges.clone()),
            RichBlock::Image(img) => {
                ExpectedBlock::Image(img.format(), img.width_px(), img.height_px())
            }
            RichBlock::ExternalImage(ext) => ExpectedBlock::Paragraph(ext.fallback_text()),
            RichBlock::Chart(chart) => ExpectedBlock::Paragraph(chart.fallback_title().to_string()),
        })
        .collect();
    let frame_ok = !wrote_section || !read.page_frame.is_empty();
    let notes_ok = read.page_frame.pages_notes == expected_notes;
    let blocks_ok = blocks_match(&got, expected, per_page_notes, note_format, note_count);
    if blocks_ok && frame_ok && notes_ok {
        Ok(())
    } else {
        Err(ConsorsOfficeError::CorruptedContainer(
            "Pages 쓰기: 다시 읽은 본문이 쓰려던 본문과 다릅니다".to_string(),
        ))
    }
}
