//! Summary of a conversion response derived from the source content instead of decoding the
//! bytes just written (PD-730). The fields (`title`, `paragraphCount`, `tableCount`) are what
//! `UniversalFormatConverter::decode` reports for the target format.

use consorsoffice_formats::{
    DocumentFormat, RichBlock, RichDocument, RichParagraph, RichRevisionKind, RichSlideDeck,
    SheetStyling, SlideElement, SlidePlaceholderRole, UniversalDocumentModel,
};

use crate::convert_structured::StructuredContent;

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct OutputSummary {
    pub(crate) title: String,
    pub(crate) paragraph_count: usize,
    pub(crate) table_count: usize,
}

impl OutputSummary {
    fn new(title: String, paragraph_count: usize, table_count: usize) -> Self {
        Self {
            title,
            paragraph_count,
            table_count,
        }
    }
}

fn display_title(title: &str) -> String {
    if title.trim().is_empty() {
        "문서".to_string()
    } else {
        title.to_string()
    }
}

fn is_deleted(run: &consorsoffice_formats::RichRun) -> bool {
    run.revision
        .as_ref()
        .is_some_and(|r| r.kind == RichRevisionKind::Delete)
}

fn paragraph_plain_text(p: &RichParagraph) -> String {
    p.runs
        .iter()
        .filter(|r| r.note_ref.is_none() && !is_deleted(r))
        .map(|r| r.text.as_str())
        .collect()
}

fn paragraph_has_visible_text(p: &RichParagraph) -> bool {
    p.runs
        .iter()
        .filter(|r| !is_deleted(r))
        .any(|r| r.note_ref.is_some() || r.text.chars().any(|c| !c.is_whitespace()))
}

fn paragraph_newlines(p: &RichParagraph) -> usize {
    p.runs
        .iter()
        .filter(|r| r.note_ref.is_none() && !is_deleted(r))
        .map(|r| r.text.matches('\n').count())
        .sum()
}

fn paragraph_nonempty_lines(p: &RichParagraph) -> usize {
    let mut count = 0usize;
    let mut has = false;
    for run in &p.runs {
        if is_deleted(run) || run.note_ref.is_some() {
            continue;
        }
        for ch in run.text.chars() {
            if ch == '\n' {
                if has {
                    count += 1;
                    has = false;
                }
            } else {
                has = true;
            }
        }
    }
    if has {
        count += 1;
    }
    count
}

fn text_nonempty_lines(text: &str) -> usize {
    text.lines().filter(|l| !l.is_empty()).count()
}

fn text_segments(text: &str) -> usize {
    text.split('\n').count()
}

fn all_deleted(p: &RichParagraph) -> bool {
    !p.runs.is_empty() && p.runs.iter().all(is_deleted)
}

fn rich_generic_counts(doc: &RichDocument) -> (usize, usize) {
    let mut paragraphs = 0usize;
    let mut tables = 0usize;
    for block in &doc.blocks {
        match block {
            RichBlock::Paragraph(_)
            | RichBlock::Image(_)
            | RichBlock::ExternalImage(_)
            | RichBlock::Chart(_) => paragraphs += 1,
            RichBlock::Table(_) => tables += 1,
        }
    }
    (paragraphs, tables)
}

fn rich_docx_counts(doc: &RichDocument) -> (usize, usize) {
    let mut paragraphs = 0usize;
    let mut tables = 0usize;
    for block in &doc.blocks {
        match block {
            RichBlock::Paragraph(_)
            | RichBlock::Image(_)
            | RichBlock::ExternalImage(_)
            | RichBlock::Chart(_) => paragraphs += 1,
            RichBlock::Table(_) => {
                tables += 1;
                // The writer keeps a table from touching another table or ending the body with an
                // empty paragraph.
                paragraphs += 1;
            }
        }
    }
    (paragraphs, tables)
}

fn rich_markdown_summary(doc: &RichDocument, display: String) -> OutputSummary {
    let opens_with_h1 = matches!(
        doc.blocks.first(),
        Some(RichBlock::Paragraph(p)) if p.heading_level == 1
    );
    let title = if opens_with_h1 {
        match doc.blocks.first() {
            Some(RichBlock::Paragraph(p)) => paragraph_plain_text(p),
            _ => display,
        }
    } else {
        display
    };
    let mut paragraphs = 0usize;
    let mut tables = 0usize;
    for (idx, block) in doc.blocks.iter().enumerate() {
        match block {
            RichBlock::Paragraph(p) => {
                if all_deleted(p) {
                    continue;
                }
                if (1..=6).contains(&p.heading_level) {
                    if opens_with_h1 && idx == 0 && p.heading_level == 1 {
                        continue;
                    }
                    paragraphs += 1;
                } else if p.list.is_some() || paragraph_has_visible_text(p) {
                    paragraphs += 1;
                }
            }
            RichBlock::Image(_) | RichBlock::ExternalImage(_) => paragraphs += 1,
            RichBlock::Table(table) => {
                if table.rows.iter().any(|r| !r.is_empty()) {
                    tables += 1;
                }
            }
            RichBlock::Chart(chart) => {
                paragraphs += 1;
                if chart.fallback_table().rows.iter().any(|r| !r.is_empty()) {
                    tables += 1;
                }
            }
        }
    }
    OutputSummary::new(title, paragraphs, tables)
}

fn rich_txt_summary(doc: &RichDocument, display: String) -> OutputSummary {
    let mut segments = text_segments(&display);
    for block in &doc.blocks {
        match block {
            RichBlock::Paragraph(p) => segments += 1 + paragraph_newlines(p),
            RichBlock::Image(img) => segments += text_segments(img.fallback_text()),
            RichBlock::ExternalImage(ext) => segments += text_segments(&ext.fallback_text()),
            RichBlock::Table(table) => {
                for row in table.rows.iter().filter(|r| !r.is_empty()) {
                    let mut newlines = 0usize;
                    for cell in row {
                        newlines += cell.matches('\n').count();
                    }
                    segments += 1 + newlines;
                }
            }
            RichBlock::Chart(chart) => {
                segments += text_segments(chart.fallback_title());
                for row in chart.fallback_table().rows.iter().filter(|r| !r.is_empty()) {
                    let mut newlines = 0usize;
                    for cell in row {
                        newlines += cell.matches('\n').count();
                    }
                    segments += 1 + newlines;
                }
            }
        }
    }
    let paragraphs = segments.saturating_sub(1).max(1);
    OutputSummary::new(display, paragraphs, 0)
}

fn rich_pdf_summary(doc: &RichDocument, display: String) -> OutputSummary {
    let mut paragraphs = 0usize;
    for block in &doc.blocks {
        match block {
            RichBlock::Paragraph(p) => paragraphs += paragraph_nonempty_lines(p),
            RichBlock::Image(img) => paragraphs += text_nonempty_lines(img.fallback_text()),
            RichBlock::ExternalImage(ext) => {
                paragraphs += text_nonempty_lines(&ext.fallback_text())
            }
            RichBlock::Table(table) => {
                for row in table.rows.iter().filter(|r| !r.is_empty()) {
                    let mut line = String::new();
                    for (i, cell) in row.iter().enumerate() {
                        if i > 0 {
                            line.push_str(" | ");
                        }
                        line.push_str(cell);
                    }
                    paragraphs += text_nonempty_lines(&line);
                }
            }
            RichBlock::Chart(chart) => {
                paragraphs += text_nonempty_lines(chart.fallback_title());
                for row in chart.fallback_table().rows.iter().filter(|r| !r.is_empty()) {
                    let mut line = String::new();
                    for (i, cell) in row.iter().enumerate() {
                        if i > 0 {
                            line.push_str(" | ");
                        }
                        line.push_str(cell);
                    }
                    paragraphs += text_nonempty_lines(&line);
                }
            }
        }
    }
    OutputSummary::new(display, paragraphs, 0)
}

fn rich_pages_summary(doc: &RichDocument) -> OutputSummary {
    let title = match doc.blocks.first() {
        Some(RichBlock::Paragraph(p)) if p.heading_level == 1 => paragraph_plain_text(p),
        _ => String::new(),
    };
    let (paragraphs, tables) = rich_generic_counts(doc);
    OutputSummary::new(title, paragraphs, tables)
}

fn rich_summary(
    doc: &RichDocument,
    format: DocumentFormat,
    title: &str,
    shell_hwp: bool,
) -> OutputSummary {
    let display = display_title(title);
    match format {
        DocumentFormat::Hwp | DocumentFormat::Hwt if shell_hwp => {
            let (paragraphs, tables) = rich_generic_counts(doc);
            OutputSummary::new(display, paragraphs + tables, tables)
        }
        DocumentFormat::Docx => {
            let title = if doc.properties.title.is_empty() {
                display
            } else {
                doc.properties.title.clone()
            };
            let (paragraphs, tables) = rich_docx_counts(doc);
            OutputSummary::new(title, paragraphs, tables)
        }
        DocumentFormat::Odt | DocumentFormat::Rtf | DocumentFormat::Hwpx | DocumentFormat::Hwtx => {
            let (paragraphs, tables) = rich_generic_counts(doc);
            OutputSummary::new(display, paragraphs, tables)
        }
        DocumentFormat::Markdown => rich_markdown_summary(doc, display),
        DocumentFormat::Txt => rich_txt_summary(doc, display),
        DocumentFormat::Pdf => rich_pdf_summary(doc, display),
        DocumentFormat::Pages => rich_pages_summary(doc),
        _ => {
            let src = RichFlat { doc, title };
            flat_summary(&src, format)
        }
    }
}

trait FlatSource {
    fn raw_title(&self) -> &str;
    fn visit_paragraphs(&self, f: &mut dyn FnMut(&str));
    fn visit_tables(&self, f: &mut dyn FnMut(&[Vec<String>]));
    fn explicit_cells(&self) -> Option<&[(u32, u32, String)]> {
        None
    }
    fn slide_paragraph_count(&self) -> usize;
}

struct ModelFlat<'a>(&'a UniversalDocumentModel);

impl FlatSource for ModelFlat<'_> {
    fn raw_title(&self) -> &str {
        &self.0.title
    }

    fn visit_paragraphs(&self, f: &mut dyn FnMut(&str)) {
        let m = self.0;
        if !m.paragraphs.is_empty() {
            for p in &m.paragraphs {
                f(p);
            }
            return;
        }
        if !m.slides.is_empty() {
            let mut out = 0usize;
            for (s_title, bullets, notes) in &m.slides {
                if !s_title.is_empty() {
                    f(s_title);
                    out += 1;
                }
                for b in bullets {
                    f(b);
                    out += 1;
                }
                if !notes.is_empty() {
                    f(notes);
                    out += 1;
                }
            }
            if out > 0 {
                return;
            }
        }
        if !m.sheet_cells.is_empty() {
            for (_, _, v) in &m.sheet_cells {
                f(v);
            }
            return;
        }
        f(&m.title);
    }

    fn visit_tables(&self, f: &mut dyn FnMut(&[Vec<String>])) {
        for tbl in &self.0.tables {
            f(tbl);
        }
    }

    fn explicit_cells(&self) -> Option<&[(u32, u32, String)]> {
        (!self.0.sheet_cells.is_empty()).then_some(self.0.sheet_cells.as_slice())
    }

    fn slide_paragraph_count(&self) -> usize {
        let m = self.0;
        let mut count = 0usize;
        let push_text = |text: &str, count: &mut usize, last: &mut String| {
            if !text.is_empty() && last != text {
                *count += 1;
                last.clear();
                last.push_str(text);
            }
        };
        if !m.slides.is_empty() {
            let mut last = String::new();
            for (s_title, bullets, notes) in &m.slides {
                if !s_title.is_empty() {
                    count += 1;
                    last.clear();
                    last.push_str(s_title);
                }
                for b in bullets {
                    push_text(b, &mut count, &mut last);
                }
                if !notes.is_empty() && last != *notes {
                    count += 1;
                    last.clear();
                    last.push_str(notes);
                }
            }
            return count;
        }
        let mut last = String::new();
        if !m.title.is_empty() {
            count += 1;
            last.push_str(&m.title);
        }
        self.visit_paragraphs(&mut |p| push_text(p, &mut count, &mut last));
        count
    }
}

struct RichFlat<'a> {
    doc: &'a RichDocument,
    title: &'a str,
}

fn visit_rich_flat_paragraphs(doc: &RichDocument, f: &mut dyn FnMut(&str)) {
    let mut buf = String::new();
    for block in &doc.blocks {
        match block {
            RichBlock::Paragraph(p) => {
                buf.clear();
                for run in &p.runs {
                    if run.note_ref.is_none() && !is_deleted(run) {
                        buf.push_str(&run.text);
                    }
                }
                f(&buf);
            }
            RichBlock::Image(img) => f(img.fallback_text()),
            RichBlock::ExternalImage(ext) => {
                let text = ext.fallback_text();
                f(&text);
            }
            RichBlock::Chart(chart) => f(chart.fallback_title()),
            RichBlock::Table(_) => {}
        }
    }
}

fn visit_rich_flat_tables(doc: &RichDocument, f: &mut dyn FnMut(&[Vec<String>])) {
    for block in &doc.blocks {
        match block {
            RichBlock::Table(table) => f(&table.rows),
            RichBlock::Chart(chart) => {
                let table = chart.fallback_table();
                f(&table.rows);
            }
            _ => {}
        }
    }
}

impl FlatSource for RichFlat<'_> {
    fn raw_title(&self) -> &str {
        self.title
    }

    fn visit_paragraphs(&self, f: &mut dyn FnMut(&str)) {
        visit_rich_flat_paragraphs(self.doc, f);
    }

    fn visit_tables(&self, f: &mut dyn FnMut(&[Vec<String>])) {
        visit_rich_flat_tables(self.doc, f);
    }

    fn slide_paragraph_count(&self) -> usize {
        let mut count = 0usize;
        let mut last = String::new();
        let mut any_paragraph = false;
        if !self.title.is_empty() {
            count += 1;
            last.push_str(self.title);
        }
        self.visit_paragraphs(&mut |p| {
            any_paragraph = true;
            if !p.is_empty() && last != p {
                count += 1;
                last.clear();
                last.push_str(p);
            }
        });
        if !any_paragraph {
            // `effective_paragraphs` falls back to `[title]`; the leading title bullet is
            // deduplicated against the slide title.
            if !self.title.is_empty() && last != self.title {
                count += 1;
            }
        }
        count
    }
}

struct SlidesFlat<'a> {
    title: &'a str,
    slides: &'a [crate::convert_structured::SlideTriple],
}

impl FlatSource for SlidesFlat<'_> {
    fn raw_title(&self) -> &str {
        self.title
    }

    fn visit_paragraphs(&self, f: &mut dyn FnMut(&str)) {
        let mut out = 0usize;
        for (s_title, bullets, notes) in self.slides {
            if !s_title.is_empty() {
                f(s_title);
                out += 1;
            }
            for b in bullets {
                f(b);
                out += 1;
            }
            if !notes.is_empty() {
                f(notes);
                out += 1;
            }
        }
        if out == 0 {
            f(self.title);
        }
    }

    fn visit_tables(&self, _f: &mut dyn FnMut(&[Vec<String>])) {}

    fn slide_paragraph_count(&self) -> usize {
        let mut count = 0usize;
        let mut last = String::new();
        for (s_title, bullets, notes) in self.slides {
            if !s_title.is_empty() {
                count += 1;
                last.clear();
                last.push_str(s_title);
            }
            for b in bullets {
                if !b.is_empty() && last != *b {
                    count += 1;
                    last.clear();
                    last.push_str(b);
                }
            }
            if !notes.is_empty() && last != *notes {
                count += 1;
                last.clear();
                last.push_str(notes);
            }
        }
        count
    }
}

fn slide_deck_legacy_text(slide: &consorsoffice_formats::RichSlide) -> (&str, Vec<&str>, &str) {
    let title = if !slide.title.is_empty() {
        slide.title.as_str()
    } else {
        slide
            .elements
            .iter()
            .find_map(|el| match el {
                SlideElement::TextBox {
                    role: Some(SlidePlaceholderRole::Title),
                    text,
                    ..
                } if !text.trim().is_empty() => Some(text.as_str()),
                _ => None,
            })
            .unwrap_or("")
    };
    let bullets: Vec<&str> = if !slide.bullets.is_empty() {
        slide.bullets.iter().map(String::as_str).collect()
    } else {
        slide
            .elements
            .iter()
            .filter_map(|el| match el {
                SlideElement::TextBox {
                    role: Some(SlidePlaceholderRole::Body),
                    text,
                    ..
                } if !text.trim().is_empty() => Some(text.as_str()),
                _ => None,
            })
            .collect()
    };
    (title, bullets, slide.notes.as_str())
}

struct DeckFlat<'a> {
    title: &'a str,
    deck: &'a RichSlideDeck,
}

impl DeckFlat<'_> {
    fn visit_legacy_slides(&self, f: &mut dyn FnMut(&str, &[&str], &str)) {
        for slide in &self.deck.slides {
            let (title, bullets, notes) = slide_deck_legacy_text(slide);
            f(title, &bullets, notes);
        }
    }
}

impl FlatSource for DeckFlat<'_> {
    fn raw_title(&self) -> &str {
        self.title
    }

    fn visit_paragraphs(&self, f: &mut dyn FnMut(&str)) {
        let mut out = 0usize;
        self.visit_legacy_slides(&mut |title, bullets, notes| {
            if !title.is_empty() {
                f(title);
                out += 1;
            }
            for b in bullets {
                f(b);
                out += 1;
            }
            if !notes.is_empty() {
                f(notes);
                out += 1;
            }
        });
        if out == 0 {
            f(self.title);
        }
    }

    fn visit_tables(&self, _f: &mut dyn FnMut(&[Vec<String>])) {}

    fn slide_paragraph_count(&self) -> usize {
        let mut count = 0usize;
        let mut last = String::new();
        self.visit_legacy_slides(&mut |title, bullets, notes| {
            if !title.is_empty() {
                count += 1;
                last.clear();
                last.push_str(title);
            }
            for b in bullets {
                if !b.is_empty() && last != *b {
                    count += 1;
                    last.clear();
                    last.push_str(b);
                }
            }
            if !notes.is_empty() && last != *notes {
                count += 1;
                last.clear();
                last.push_str(notes);
            }
        });
        count
    }
}

fn flat_summary(src: &dyn FlatSource, format: DocumentFormat) -> OutputSummary {
    let display = display_title(src.raw_title());
    let mut paragraph_count = 0usize;
    let mut nonempty_paragraphs = 0usize;
    let mut first_paragraph: Option<String> = None;
    src.visit_paragraphs(&mut |p| {
        if paragraph_count == 0 {
            first_paragraph = Some(p.to_string());
        }
        paragraph_count += 1;
        if !p.is_empty() {
            nonempty_paragraphs += 1;
        }
    });

    let mut table_count = 0usize;
    let mut markdown_tables = 0usize;
    let mut table_total_cells = 0usize;
    let mut nonempty_table_cells = 0usize;
    let mut first_table_cell: Option<String> = None;
    let mut row_index = 0usize;
    src.visit_tables(&mut |rows| {
        table_count += 1;
        if rows.iter().any(|r| !r.is_empty()) {
            markdown_tables += 1;
        }
        for row in rows {
            for (c_idx, cell) in row.iter().enumerate() {
                table_total_cells += 1;
                if !cell.is_empty() {
                    nonempty_table_cells += 1;
                }
                if paragraph_count == 0
                    && row_index == 0
                    && c_idx == 0
                    && first_table_cell.is_none()
                {
                    first_table_cell = Some(cell.clone());
                }
            }
            row_index += 1;
        }
    });

    let explicit = src.explicit_cells();
    let explicit_nonempty = explicit.map_or(0usize, |cells| {
        cells.iter().filter(|(_, _, v)| !v.is_empty()).count()
    });

    match format {
        DocumentFormat::Docx
        | DocumentFormat::Doc
        | DocumentFormat::Odt
        | DocumentFormat::Rtf
        | DocumentFormat::Hwp
        | DocumentFormat::Hwt
        | DocumentFormat::Hwpx
        | DocumentFormat::Hwtx => OutputSummary::new(display, paragraph_count, table_count),
        DocumentFormat::Markdown => {
            OutputSummary::new(display, nonempty_paragraphs, markdown_tables)
        }
        DocumentFormat::Txt => {
            let mut segments = text_segments(&display);
            src.visit_paragraphs(&mut |p| {
                segments += text_segments(p);
            });
            OutputSummary::new(display, segments.saturating_sub(1).max(1), 0)
        }
        DocumentFormat::Pdf => {
            let mut lines = 0usize;
            src.visit_paragraphs(&mut |p| lines += text_nonempty_lines(p));
            src.visit_tables(&mut |rows| {
                for row in rows.iter().filter(|r| !r.is_empty()) {
                    let mut line = String::new();
                    for (i, cell) in row.iter().enumerate() {
                        if i > 0 {
                            line.push_str(" | ");
                        }
                        line.push_str(cell);
                    }
                    lines += text_nonempty_lines(&line);
                }
            });
            OutputSummary::new(display, lines, 0)
        }
        DocumentFormat::Xlsx | DocumentFormat::Ods | DocumentFormat::Xls => {
            let cells = explicit_nonempty;
            let cells = if explicit.is_some() {
                cells
            } else {
                nonempty_paragraphs + nonempty_table_cells
            };
            let tables = usize::from(cells > 0);
            OutputSummary::new(display, cells, tables)
        }
        DocumentFormat::Csv | DocumentFormat::Tsv => {
            let (title, cells) = if let Some(explicit) = explicit {
                let title = explicit
                    .iter()
                    .find(|(r, c, _)| *r == 0 && *c == 0)
                    .map(|(_, _, v)| v.clone())
                    .unwrap_or_default();
                (title, explicit_nonempty)
            } else if paragraph_count > 0 || table_total_cells > 0 {
                let title = if paragraph_count > 0 {
                    first_paragraph.clone().unwrap_or_default()
                } else {
                    first_table_cell.clone().unwrap_or_default()
                };
                (title, nonempty_paragraphs + nonempty_table_cells)
            } else {
                (display.clone(), usize::from(!display.is_empty()))
            };
            let tables = usize::from(cells > 0);
            OutputSummary::new(title, cells, tables)
        }
        DocumentFormat::Pptx | DocumentFormat::Ppsx | DocumentFormat::Ppt | DocumentFormat::Odp => {
            OutputSummary::new(display, src.slide_paragraph_count(), 0)
        }
        _ => OutputSummary::new(display, paragraph_count, table_count),
    }
}

pub(crate) fn model_summary(
    model: &UniversalDocumentModel,
    format: DocumentFormat,
    shell_hwp: bool,
) -> OutputSummary {
    if shell_hwp && matches!(format, DocumentFormat::Hwp | DocumentFormat::Hwt) {
        let src = ModelFlat(model);
        let mut paragraphs = 0usize;
        src.visit_paragraphs(&mut |_| paragraphs += 1);
        let mut tables = 0usize;
        src.visit_tables(&mut |_| tables += 1);
        return OutputSummary::new(display_title(&model.title), paragraphs + tables, tables);
    }
    flat_summary(&ModelFlat(model), format)
}

fn workbook_sheet_summary(
    sheets: &[consorsoffice_formats::OdsUnpacked],
    _stylings: &[SheetStyling],
    format: DocumentFormat,
    title: &str,
) -> OutputSummary {
    match format {
        DocumentFormat::Xlsx | DocumentFormat::Ods | DocumentFormat::Xls => {
            let paragraphs: usize = sheets
                .iter()
                .map(|(_, cells)| cells.iter().filter(|(_, _, raw)| !raw.is_empty()).count())
                .sum();
            let tables = sheets.iter().filter(|(_, cells)| !cells.is_empty()).count();
            let sheet_title = sheets
                .first()
                .map(|(name, _)| name.clone())
                .unwrap_or_else(|| display_title(title));
            OutputSummary::new(sheet_title, paragraphs, tables)
        }
        DocumentFormat::Csv | DocumentFormat::Tsv => {
            let first = sheets.first();
            let cells: Vec<&(u32, u32, String)> = first
                .map(|(_, cells)| cells.iter().collect())
                .unwrap_or_default();
            let kept: Vec<&(u32, u32, String)> = cells
                .into_iter()
                .filter(|(r, c, raw)| {
                    !raw.is_empty()
                        && (*r as usize) < consorsoffice_formats::CsvCodec::MAX_ROWS
                        && (*c as usize) < consorsoffice_formats::CsvCodec::MAX_COLS
                })
                .collect();
            if kept.is_empty() && first.is_none_or(|(_, cells)| cells.is_empty()) {
                let title = display_title(title);
                OutputSummary::new(title, 1, 1)
            } else {
                let cell_title = first
                    .map(|(_, cells)| cells)
                    .and_then(|cells| {
                        cells
                            .iter()
                            .find(|(r, c, _)| *r == 0 && *c == 0)
                            .map(|(_, _, v)| v.clone())
                    })
                    .unwrap_or_default();
                let paragraphs = kept.len();
                let tables = usize::from(paragraphs > 0);
                OutputSummary::new(cell_title, paragraphs, tables)
            }
        }
        DocumentFormat::Pdf => {
            let cells: usize = sheets
                .iter()
                .map(|(_, cells)| cells.iter().filter(|(_, _, raw)| !raw.is_empty()).count())
                .sum();
            OutputSummary::new(display_title(title), cells, 0)
        }
        format if is_document_format(format) => workbook_document_summary(sheets, format, title),
        DocumentFormat::Pptx | DocumentFormat::Ppsx | DocumentFormat::Ppt | DocumentFormat::Odp => {
            let display = display_title(title);
            let mut count = 0usize;
            let mut last = String::new();
            if !title.is_empty() {
                count += 1;
                last.push_str(title);
            }
            for (name, _) in sheets {
                if !name.is_empty() && last != *name {
                    count += 1;
                    last.clear();
                    last.push_str(name);
                }
            }
            OutputSummary::new(display, count, 0)
        }
        _ => OutputSummary::new(display_title(title), 0, 0),
    }
}

fn is_document_format(format: DocumentFormat) -> bool {
    matches!(
        format,
        DocumentFormat::Docx
            | DocumentFormat::Doc
            | DocumentFormat::Odt
            | DocumentFormat::Rtf
            | DocumentFormat::Markdown
            | DocumentFormat::Txt
            | DocumentFormat::Hwp
            | DocumentFormat::Hwt
            | DocumentFormat::Hwpx
            | DocumentFormat::Hwtx
            | DocumentFormat::Pdf
    )
}

fn workbook_document_summary(
    sheets: &[consorsoffice_formats::OdsUnpacked],
    format: DocumentFormat,
    title: &str,
) -> OutputSummary {
    let display = display_title(title);
    let headings = sheets.len();
    let tables = sheets.iter().filter(|(_, cells)| !cells.is_empty()).count();
    let table_rows: Vec<usize> = sheets
        .iter()
        .map(|(_, cells)| {
            if cells.is_empty() {
                return 0;
            }
            let min_row = cells.iter().map(|(r, _, _)| *r).min().unwrap_or(0);
            let max_row = cells.iter().map(|(r, _, _)| *r).max().unwrap_or(0);
            (max_row - min_row) as usize + 1
        })
        .collect();
    match format {
        DocumentFormat::Docx => OutputSummary::new(display, headings + tables, tables),
        DocumentFormat::Doc | DocumentFormat::Hwp | DocumentFormat::Hwt => {
            OutputSummary::new(display, headings, tables)
        }
        DocumentFormat::Odt | DocumentFormat::Rtf | DocumentFormat::Hwpx | DocumentFormat::Hwtx => {
            OutputSummary::new(display, headings, tables)
        }
        DocumentFormat::Markdown => OutputSummary::new(display, headings, tables),
        DocumentFormat::Txt => {
            let rows: usize = table_rows.iter().sum();
            OutputSummary::new(display, headings + rows, 0)
        }
        DocumentFormat::Pdf => OutputSummary::new(display, 0, 0),
        _ => OutputSummary::new(display, headings, tables),
    }
}

fn slide_deck_summary(deck: &RichSlideDeck, format: DocumentFormat, title: &str) -> OutputSummary {
    let titled = if title.trim().is_empty() {
        deck.title.clone()
    } else {
        title.to_string()
    };
    let display = display_title(&titled);
    if format == DocumentFormat::Pdf {
        let mut lines = 0usize;
        for slide in &deck.slides {
            let (s_title, bullets, _notes) = slide_deck_legacy_text(slide);
            lines += text_nonempty_lines(s_title);
            for b in bullets {
                lines += text_nonempty_lines(b);
            }
        }
        return OutputSummary::new(display, lines, 0);
    }
    if is_document_format(format) {
        let mut paragraphs = 0usize;
        let mut tables = 0usize;
        for slide in &deck.slides {
            let (s_title, bullets, notes) = slide_deck_legacy_text(slide);
            if !s_title.trim().is_empty() {
                paragraphs += 1;
            }
            for b in bullets {
                if !b.trim().is_empty() {
                    paragraphs += 1;
                }
            }
            for el in &slide.elements {
                match el {
                    SlideElement::TextBox { text, .. } | SlideElement::Shape { text, .. }
                        if !text.trim().is_empty() =>
                    {
                        paragraphs += 1;
                    }
                    SlideElement::Table { .. } => tables += 1,
                    SlideElement::Chart { title, .. } => {
                        if !title.trim().is_empty() {
                            paragraphs += 1;
                        }
                        tables += 1;
                    }
                    _ => {}
                }
            }
            if !notes.trim().is_empty() {
                paragraphs += 1;
            }
        }
        return match format {
            DocumentFormat::Docx => OutputSummary::new(display, paragraphs + tables, tables),
            DocumentFormat::Markdown
            | DocumentFormat::Txt
            | DocumentFormat::Odt
            | DocumentFormat::Rtf
            | DocumentFormat::Hwpx
            | DocumentFormat::Hwtx => OutputSummary::new(display, paragraphs, tables),
            DocumentFormat::Doc | DocumentFormat::Hwp | DocumentFormat::Hwt => {
                OutputSummary::new(display, paragraphs, tables)
            }
            DocumentFormat::Pdf => OutputSummary::new(display, paragraphs, 0),
            _ => OutputSummary::new(display, paragraphs, tables),
        };
    }
    flat_summary(
        &DeckFlat {
            title: &titled,
            deck,
        },
        format,
    )
}

fn slides_summary(
    slides: &[crate::convert_structured::SlideTriple],
    format: DocumentFormat,
    title: &str,
) -> OutputSummary {
    let display = display_title(title);
    if is_document_format(format) {
        let mut paragraphs = 0usize;
        for (s_title, bullets, notes) in slides {
            if !s_title.trim().is_empty() {
                paragraphs += 1;
            }
            for b in bullets {
                if !b.trim().is_empty() {
                    paragraphs += 1;
                }
            }
            if !notes.trim().is_empty() {
                paragraphs += 1;
            }
        }
        if format == DocumentFormat::Docx {
            return OutputSummary::new(display, paragraphs, 0);
        }
        if format == DocumentFormat::Pdf {
            return OutputSummary::new(display, paragraphs, 0);
        }
        return OutputSummary::new(display, paragraphs, 0);
    }
    flat_summary(&SlidesFlat { title, slides }, format)
}

pub(crate) fn structured_summary(
    content: &StructuredContent,
    format: DocumentFormat,
    title: &str,
    shell_hwp: bool,
) -> OutputSummary {
    match content {
        StructuredContent::Document(doc, _) => rich_summary(doc, format, title, shell_hwp),
        StructuredContent::Workbook(sheets, stylings) => {
            workbook_sheet_summary(sheets, stylings, format, title)
        }
        StructuredContent::SlideDeck(deck, _) => slide_deck_summary(deck, format, title),
        StructuredContent::Slides(slides) => slides_summary(slides, format, title),
    }
}
