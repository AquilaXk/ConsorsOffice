//! Shared character format and run helpers of the DOCX, HWPX, and ODT readers. The XML event
//! reader lives in [`crate::xml_stream`].

use crate::rich_notes::RichRevision;
use crate::{ConsorsOfficeError, RichRun, RichScript};

/// Deepest open-paragraph stack a reader keeps (a paragraph inside a text box inside a paragraph, and
/// so on). Real documents stay in single digits; a stream of unclosed paragraph tags does not (PD-262).
pub(crate) const MAX_OPEN_PARAGRAPHS: usize = 64;

/// Refuses to open another paragraph when `open` paragraphs are already open.
pub(crate) fn check_paragraph_depth(open: usize) -> Result<(), ConsorsOfficeError> {
    if open >= MAX_OPEN_PARAGRAPHS {
        return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
            "열린 문단이 허용 깊이({MAX_OPEN_PARAGRAPHS})를 초과했습니다."
        )));
    }
    Ok(())
}

/// Character format shared by every reader: the four toggles plus size, font, and colors.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub(crate) struct CharFmt {
    pub bold: bool,
    pub italic: bool,
    pub underline: bool,
    pub strike: bool,
    pub size_half_pt: Option<u16>,
    pub font: Option<String>,
    pub font_east_asia: Option<String>,
    pub color: Option<String>,
    pub highlight: Option<String>,
    pub script: RichScript,
    pub letter_spacing_twips: Option<i16>,
    pub advanced: crate::CharAdvanced,
}

impl From<&RichRun> for CharFmt {
    /// The character format of a run, to merge it back through [`push_run`].
    fn from(run: &RichRun) -> Self {
        Self {
            bold: run.bold,
            italic: run.italic,
            underline: run.underline,
            strike: run.strike,
            size_half_pt: run.size_half_pt,
            font: run.font.clone(),
            font_east_asia: run.font_east_asia.clone(),
            color: run.color.clone(),
            highlight: run.highlight.clone(),
            script: run.script,
            letter_spacing_twips: run.letter_spacing_twips,
            advanced: run.advanced,
        }
    }
}

impl CharFmt {
    /// Sets the Latin and the East Asian font a file names (`None`: it names none). A file that names only one gives it to
    /// both, and a pair that is the same font is one font, so a document with a single font keeps its single value (PD-376).
    pub(crate) fn set_fonts(&mut self, latin: Option<String>, east_asia: Option<String>) {
        match (latin, east_asia) {
            (None, east) => {
                self.font = east;
                self.font_east_asia = None;
            }
            (latin, east) => {
                self.font_east_asia = east.filter(|e| Some(e) != latin.as_ref());
                self.font = latin;
            }
        }
    }

    #[inline]
    pub(crate) fn style_bits(&self) -> u8 {
        let script_bits = match self.script {
            RichScript::Normal => 0,
            RichScript::Superscript => 1 << 4,
            RichScript::Subscript => 2 << 4,
        };
        u8::from(self.bold)
            | (u8::from(self.italic) << 1)
            | (u8::from(self.underline) << 2)
            | (u8::from(self.strike) << 3)
            | script_bits
    }

    #[inline]
    fn matches_run(&self, run: &RichRun) -> bool {
        let run_script_bits = match run.script {
            RichScript::Normal => 0,
            RichScript::Superscript => 1 << 4,
            RichScript::Subscript => 2 << 4,
        };
        let run_bits = u8::from(run.bold)
            | (u8::from(run.italic) << 1)
            | (u8::from(run.underline) << 2)
            | (u8::from(run.strike) << 3)
            | run_script_bits;
        self.style_bits() == run_bits
            && self.size_half_pt == run.size_half_pt
            && self.font == run.font
            && self.font_east_asia == run.font_east_asia
            && self.color == run.color
            && self.highlight == run.highlight
            && self.letter_spacing_twips == run.letter_spacing_twips
            && self.advanced == run.advanced
    }
}

/// Appends `text` as a run inside a hyperlink: runs merge only when they share the same link.
pub(crate) fn push_linked_run(
    runs: &mut Vec<RichRun>,
    text: &str,
    fmt: &CharFmt,
    link: Option<&str>,
) {
    push_annotated_run(runs, text, fmt, link, None, None);
}

/// [`push_linked_run`] preserving `comment_id` and `revision`; runs never merge across distinct
/// `note_ref`, `comment_id`, or `revision` boundaries.
pub(crate) fn push_annotated_run(
    runs: &mut Vec<RichRun>,
    text: &str,
    fmt: &CharFmt,
    link: Option<&str>,
    comment_id: Option<u32>,
    revision: Option<&RichRevision>,
) {
    push_marked_run(
        runs,
        text,
        fmt,
        link,
        comment_id,
        revision,
        RunMarks::default(),
    );
}

/// What a run carries beyond its format: the field it is the result of and the bookmark that starts before it.
#[derive(Default)]
pub(crate) struct RunMarks<'a> {
    pub(crate) field_code: Option<&'a str>,
    pub(crate) bookmark_start: Option<String>,
}

/// [`push_annotated_run`] with the field and bookmark marks (PD-395): runs do not merge across a field boundary, into a run
/// that a bookmark ends at, or into a run a bookmark starts at.
pub(crate) fn push_marked_run(
    runs: &mut Vec<RichRun>,
    text: &str,
    fmt: &CharFmt,
    link: Option<&str>,
    comment_id: Option<u32>,
    revision: Option<&RichRevision>,
    marks: RunMarks<'_>,
) {
    if text.is_empty() {
        return;
    }
    if let Some(last) = runs.last_mut() {
        if last.field.is_none()
            && last.math.is_none()
            && last.form_control.is_none()
            && !last.break_clear_all
            && last.note_ref.is_none()
            && last.comment_id == comment_id
            && last.revision.as_ref() == revision
            && fmt.matches_run(last)
            && last.link.as_deref() == link
            && last.field_code.as_deref() == marks.field_code
            && last.bookmark_end.is_none()
            && marks.bookmark_start.is_none()
        {
            last.text.push_str(text);
            return;
        }
    }
    runs.push(RichRun {
        field_code: marks.field_code.map(str::to_string),
        bookmark_start: marks.bookmark_start,
        bookmark_end: None,
        field: None,
        link: link.map(str::to_string),
        text: text.to_string(),
        bold: fmt.bold,
        italic: fmt.italic,
        underline: fmt.underline,
        strike: fmt.strike,
        size_half_pt: fmt.size_half_pt,
        font: fmt.font.clone(),
        font_east_asia: fmt.font_east_asia.clone(),
        font_face: None,
        color: fmt.color.clone(),
        highlight: fmt.highlight.clone(),
        script: fmt.script,
        letter_spacing_twips: fmt.letter_spacing_twips,
        advanced: fmt.advanced,
        note_ref: None,
        comment_id,
        revision: revision.cloned(),
        math: None,
        form_control: None,
        break_clear_all: false,
    });
}

/// Heading level from a style name such as `heading 2`, `Heading2`, `제목 3`, `개요 1`, `Title`.
pub(crate) fn heading_level_from_name(name: &str) -> u8 {
    let s = name.trim_matches(|c: char| c.is_whitespace() || c == '_' || c == '-');
    if s.eq_ignore_ascii_case("title") {
        return 1;
    }
    let rest = if s
        .get(..7)
        .is_some_and(|p| p.eq_ignore_ascii_case("heading") || p.eq_ignore_ascii_case("outline"))
    {
        Some(&s[7..])
    } else {
        s.strip_prefix("제목").or_else(|| s.strip_prefix("개요"))
    };
    if let Some(tail) = rest {
        let digits = tail.trim_matches(|c: char| c.is_whitespace() || c == '_' || c == '-');
        if let Ok(n) = digits.parse::<u8>() {
            return n.clamp(1, 6);
        }
    }
    0
}
