//! Honest element and formatting loss accounting for `.pages` saves.

use std::collections::HashSet;

use crate::rich_notes::{is_deleted_run, MAX_NOTES_PER_DOCUMENT};
use crate::rich_table::safe_cell_link_url;
use crate::{
    RichBindingKind, RichBlock, RichDocument, RichField, RichLineSpacing, RichListKind, RichNote,
    RichNoteKind, RichNumberEnclosure, RichNumberFormat, RichPageMargins, RichPagesNoteKind,
    RichPaper, RichParagraph, RichRun, TableBorderKind, MAX_LINE_SPACING_TWIPS,
};

pub(crate) const MAX_FONT_NAME_BYTES: usize = 128;
pub(crate) const MAX_HALF_POINTS: u16 = 1_999;
pub(crate) const MAX_INDENT_TWIPS: i32 = 20_000;
pub(crate) const MAX_SPACING_PERCENT: u16 = 1_000;
pub(crate) const MAX_URL_BYTES: usize = 4_096;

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

/// Validates an external hyperlink URL for `TSWP.HyperlinkFieldArchive`.
pub(crate) fn valid_pages_link(raw: &str) -> Option<&str> {
    let url = safe_cell_link_url(raw)?;
    (!url.starts_with('#') && url.len() <= MAX_URL_BYTES).then_some(url)
}

pub(crate) fn parse_rgb(raw: &str) -> Option<[u8; 3]> {
    let rgb = crate::hex_codec::parse_rgb_trimmed_hash(raw)?;
    Some([(rgb >> 16) as u8, (rgb >> 8) as u8, rgb as u8])
}

pub(crate) fn line_spacing_fits(spacing: RichLineSpacing) -> bool {
    match spacing {
        RichLineSpacing::Multiple(pct) => (1..=MAX_SPACING_PERCENT).contains(&pct),
        RichLineSpacing::AtLeast(tw) | RichLineSpacing::Exact(tw) => {
            (1..=MAX_LINE_SPACING_TWIPS).contains(&tw)
        }
        RichLineSpacing::Between(tw) => tw <= MAX_LINE_SPACING_TWIPS,
    }
}

pub(crate) fn run_loses_format(run: &RichRun) -> bool {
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

pub(crate) fn paragraph_loses_format(p: &RichParagraph) -> bool {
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

/// Collects anchored notes in body mark order plus the count of unreferenced validated notes.
pub(crate) fn body_anchored_notes(doc: &RichDocument) -> (Vec<RichNote>, usize) {
    let valid = doc.validated_notes();
    if valid.is_empty() {
        return (Vec::new(), 0);
    }
    let mut by_key: std::collections::HashMap<(RichNoteKind, u32), RichNote> =
        std::collections::HashMap::with_capacity(valid.len());
    for note in valid {
        by_key.insert((note.kind, note.id), note);
    }
    let mut seen = HashSet::new();
    let mut emitted = Vec::new();
    for block in doc.body_blocks() {
        let RichBlock::Paragraph(p) = block else {
            continue;
        };
        for r in p.runs.iter().filter(|r| !is_deleted_run(r)) {
            if let Some(key) = r.note_ref {
                if emitted.len() < MAX_NOTES_PER_DOCUMENT && seen.insert(key) {
                    if let Some(note) = by_key.get(&key) {
                        emitted.push(note.clone());
                    }
                }
            }
        }
    }
    let unreferenced = by_key.len().saturating_sub(emitted.len());
    (emitted, unreferenced)
}

pub(crate) fn effective_note_settings(
    doc: &RichDocument,
    emitted_notes: &[RichNote],
) -> (u64, u64, u64) {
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

/// Computes the honest element and formatting loss that [`super::pack_pages`] incurs for `doc`.
pub fn pages_write_loss(doc: &RichDocument) -> PagesWriteLoss {
    let mut loss = PagesWriteLoss::default();
    for block in doc.body_blocks() {
        match block {
            RichBlock::Paragraph(p) => {
                loss.elements += usize::from(p.toc.is_some());
                loss.formats += usize::from(paragraph_loses_format(p))
                    + p.runs.iter().filter(|r| run_loses_format(r)).count();
            }
            RichBlock::Table(t) => {
                if t.rows.is_empty() || t.column_count() == 0 {
                    loss.elements += 1;
                } else {
                    loss.formats += t
                        .validated_links()
                        .iter()
                        .filter(|l| valid_pages_link(&l.url).is_none())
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
            loss.formats += usize::from(paragraph_loses_format(p))
                + p.runs.iter().filter(|r| run_loses_format(r)).count();
        }
    }

    let (emitted_notes, unreferenced_notes) = body_anchored_notes(doc);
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
