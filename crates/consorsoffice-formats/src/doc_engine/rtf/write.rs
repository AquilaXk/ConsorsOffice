//! RTF writer for [`RichDocument`]: one `\pard\plain ... \par` line per paragraph, so each line
//! starts from default paragraph and character state and a heading's size cannot reach the next
//! paragraph.

use std::collections::HashMap;
use std::fmt::Write;

use super::table::rtf_table_lines;
use crate::doc_engine::docx_write_helpers::heading_half_points;
use crate::rich_defaults::RichDefaults;
use crate::rich_document::{
    RichAlignment, RichBindingKind, RichBlock, RichDocument, RichLineSpacing, RichListKind,
    RichPageMargins, RichPaper, RichParagraph, RichRun, RichScript,
};
use crate::rich_notes::{collect_note_ordinals, is_deleted_run, RichNoteKind};
use crate::RtfCodec;

const RTF_FALLBACK_FONT: &str = "Times New Roman";

const RTF_FORMAT_WORDS: [&str; 28] = [
    "pard",
    "ql",
    "qc",
    "qr",
    "qj",
    "b",
    "i",
    "ul",
    "ulnone",
    "strike",
    "fs",
    "li",
    "fi",
    "sl",
    "slmult",
    "ls",
    "ilvl",
    "super",
    "sub",
    "nosupersub",
    "pnlvlblt",
    "pnlvlbody",
    "outlinelevel",
    "plain",
    "s",
    "f",
    "cf",
    "highlight",
];

const LIST_LEFT_INDENT_TWIPS: u32 = 720;
const LIST_HANGING_TWIPS: u32 = 360;
const SINGLE_LINE_240THS: u32 = 240;

const BULLET_LIST_OVERRIDE: u32 = 1;
const ORDERED_LIST_OVERRIDE: u32 = 2;
const TASK_UNCHECKED_OVERRIDE: u32 = 3;
const TASK_CHECKED_OVERRIDE: u32 = 4;

#[derive(Default)]
struct RtfRunTables {
    fonts: Vec<String>,
    font_map: HashMap<String, usize>,
    colors: Vec<String>,
    color_map: HashMap<String, usize>,
}

impl RtfRunTables {
    fn collect<'a>(runs: impl Iterator<Item = &'a RichRun>) -> Self {
        let mut t = Self::default();
        for run in runs.filter(|r| !r.text.is_empty()) {
            for f in [run.font.as_ref(), run.font_east_asia.as_ref()]
                .into_iter()
                .flatten()
            {
                if !t.font_map.contains_key(f) {
                    let idx = t.fonts.len() + 1;
                    t.font_map.insert(f.clone(), idx);
                    t.fonts.push(f.clone());
                }
            }
            for c in [run.color.as_ref(), run.highlight.as_ref()]
                .into_iter()
                .flatten()
            {
                if !t.color_map.contains_key(c) {
                    let idx = t.colors.len() + 1;
                    t.color_map.insert(c.clone(), idx);
                    t.colors.push(c.clone());
                }
            }
        }
        t
    }

    fn header_lines(&self, defaults: &RichDefaults) -> Vec<String> {
        let mut lines = Vec::new();
        let mut font_line = format!(
            "{{\\fonttbl{{\\f0\\fnil\\fcharset129 {};}}",
            RtfCodec::escape_rtf_text(defaults.font.as_deref().unwrap_or(RTF_FALLBACK_FONT))
        );
        for (i, font) in self.fonts.iter().enumerate() {
            let _ = write!(
                font_line,
                "{{\\f{}\\fnil {};}}",
                i + 1,
                RtfCodec::escape_rtf_text(font)
            );
        }
        font_line.push('}');
        lines.push(font_line);
        if !self.colors.is_empty() {
            let mut line = String::from("{\\colortbl;");
            for hex in &self.colors {
                let n = u32::from_str_radix(hex, 16).unwrap_or(0);
                let _ = write!(
                    line,
                    "\\red{}\\green{}\\blue{};",
                    (n >> 16) & 0xFF,
                    (n >> 8) & 0xFF,
                    n & 0xFF
                );
            }
            line.push('}');
            lines.push(line);
        }
        lines
    }

    fn run_words(&self, run: &RichRun) -> String {
        let mut out = String::new();
        if let Some(&idx) = run
            .font_east_asia
            .as_ref()
            .and_then(|font| self.font_map.get(font))
        {
            let _ = write!(out, "\\dbch\\af{idx}\\loch ");
        }
        if let Some(font) = &run.font {
            if let Some(&idx) = self.font_map.get(font) {
                let _ = write!(out, "\\f{idx} ");
            }
        }
        if let Some(size) = run.size_half_pt {
            let _ = write!(out, "\\fs{size} ");
        }
        if let Some(spacing) = run.letter_spacing_twips {
            let _ = write!(out, "\\expndtw{spacing} ");
        }
        out.push_str(&run.advanced.rtf_words(run.underline));
        if let Some(color) = &run.color {
            if let Some(&idx) = self.color_map.get(color) {
                let _ = write!(out, "\\cf{idx} ");
            }
        }
        if let Some(hl) = &run.highlight {
            if let Some(&idx) = self.color_map.get(hl) {
                let _ = write!(out, "\\highlight{idx} ");
            }
        }
        out
    }
}

fn has_extra_run_format(run: &RichRun) -> bool {
    run.size_half_pt.is_some()
        || run.letter_spacing_twips.is_some()
        || !run.advanced.is_none()
        || run.font.is_some()
        || run.font_east_asia.is_some()
        || run.color.is_some()
        || run.highlight.is_some()
        || run.script != RichScript::Normal
}

pub(super) fn strip_rtf_format_words(input: &str) -> String {
    let rest = input.strip_prefix(' ').unwrap_or(input);
    let bytes = rest.as_bytes();
    let mut out = String::with_capacity(rest.len());
    let mut i = 0usize;
    while i < bytes.len() {
        if bytes[i] != b'\\' {
            let ch = rest[i..].chars().next().unwrap_or(' ');
            out.push(ch);
            i += ch.len_utf8();
            continue;
        }
        let word_start = i + 1;
        let mut j = word_start;
        while j < bytes.len() && bytes[j].is_ascii_lowercase() {
            j += 1;
        }
        let word = &rest[word_start..j];
        if word.is_empty() {
            let end = (i + 2).min(bytes.len());
            out.push_str(&rest[i..end]);
            i = end;
            continue;
        }
        if !RTF_FORMAT_WORDS.contains(&word) {
            out.push_str(&rest[i..j]);
            i = j;
            continue;
        }
        let mut k = j;
        if k < bytes.len() && bytes[k] == b'-' {
            k += 1;
        }
        while k < bytes.len() && bytes[k].is_ascii_digit() {
            k += 1;
        }
        if k < bytes.len() && bytes[k] == b' ' {
            k += 1;
        }
        i = k;
    }
    out
}

fn rtf_alignment_word(a: RichAlignment) -> &'static str {
    match a {
        RichAlignment::Left => "\\ql",
        RichAlignment::Center => "\\qc",
        RichAlignment::Right => "\\qr",
        RichAlignment::Justify | RichAlignment::Distribute => "\\qj",
    }
}

fn is_heading(p: &RichParagraph) -> bool {
    (1..=6).contains(&p.heading_level)
}

fn list_kind_of(p: &RichParagraph) -> Option<RichListKind> {
    p.list.filter(|_| !is_heading(p))
}

fn list_override_id(kind: RichListKind, checked: bool) -> u32 {
    match kind {
        RichListKind::Bullet => BULLET_LIST_OVERRIDE,
        RichListKind::Ordered => ORDERED_LIST_OVERRIDE,
        RichListKind::Task if checked => TASK_CHECKED_OVERRIDE,
        RichListKind::Task => TASK_UNCHECKED_OVERRIDE,
    }
}

fn list_table_lines() -> [String; 2] {
    let level = |nfc: u32, text: &str, numbers: &str| {
        format!(
            "{{\\listlevel\\levelnfc{nfc}\\levelstartat1\\leveljc0{{\\leveltext{text};}}{{\\levelnumbers{numbers};}}\\fi-{LIST_HANGING_TWIPS}\\li{LIST_LEFT_INDENT_TWIPS}}}"
        )
    };
    let bullet = level(23, "\\'01\\uc0\\u8226 ", "");
    let ordered = level(0, "\\'02\\'00.", "\\'01");
    let task_unchecked = level(23, "\\'01\\uc0\\u9744 ", "");
    let task_checked = level(23, "\\'01\\uc0\\u9745 ", "");
    [
        format!(
            concat!(
                "{{\\*\\listtable",
                "{{\\list\\listtemplateid{b}{bullet}\\listid{b}}}",
                "{{\\list\\listtemplateid{o}{ordered}\\listid{o}}}",
                "{{\\list\\listtemplateid{tu}{task_unchecked}\\listid{tu}}}",
                "{{\\list\\listtemplateid{tc}{task_checked}\\listid{tc}}}",
                "}}"
            ),
            b = BULLET_LIST_OVERRIDE,
            o = ORDERED_LIST_OVERRIDE,
            tu = TASK_UNCHECKED_OVERRIDE,
            tc = TASK_CHECKED_OVERRIDE,
            bullet = bullet,
            ordered = ordered,
            task_unchecked = task_unchecked,
            task_checked = task_checked,
        ),
        format!(
            concat!(
                "{{\\*\\listoverridetable",
                "{{\\listoverride\\listid{b}\\listoverridecount0\\ls{b}}}",
                "{{\\listoverride\\listid{o}\\listoverridecount0\\ls{o}}}",
                "{{\\listoverride\\listid{tu}\\listoverridecount0\\ls{tu}}}",
                "{{\\listoverride\\listid{tc}\\listoverridecount0\\ls{tc}}}",
                "}}"
            ),
            b = BULLET_LIST_OVERRIDE,
            o = ORDERED_LIST_OVERRIDE,
            tu = TASK_UNCHECKED_OVERRIDE,
            tc = TASK_CHECKED_OVERRIDE,
        ),
    ]
}

fn line_spacing_240ths(percent: u16) -> u32 {
    (u32::from(percent) * SINGLE_LINE_240THS + 50) / 100
}

fn rtf_line_words(spacing: RichLineSpacing) -> String {
    match spacing {
        RichLineSpacing::AtLeast(twips) => format!("\\sl{twips}\\slmult0"),
        RichLineSpacing::Exact(twips) => format!("\\sl-{twips}\\slmult0"),
        other => format!(
            "\\sl{}\\slmult1",
            line_spacing_240ths(other.multiple_percent())
        ),
    }
}

fn rtf_paragraph_line(
    p: &RichParagraph,
    tables: &RtfRunTables,
    ordinals: &HashMap<(RichNoteKind, u32), usize>,
) -> String {
    let mut line = String::from("\\pard\\plain");
    if let Some(a) = p.alignment {
        line.push_str(rtf_alignment_word(a));
    }
    let mut base = String::new();
    let list = list_kind_of(p);
    if is_heading(p) {
        let size = heading_half_points(p.heading_level);
        let _ = write!(line, "\\outlinelevel{}\\fs{size}", p.heading_level - 1);
        base = format!("\\fs{size} ");
    } else if let Some(kind) = list {
        let _ = write!(
            line,
            "\\ls{}\\ilvl0",
            list_override_id(kind, p.task_checked)
        );
    }
    let left = p
        .left_indent_twips
        .filter(|v| *v > 0)
        .or_else(|| list.map(|_| LIST_LEFT_INDENT_TWIPS));
    if let Some(left) = left {
        let _ = write!(line, "\\li{left}");
    }
    if let Some(right) = p.right_indent_twips.filter(|v| *v > 0) {
        let _ = write!(line, "\\ri{right}");
    }
    if let Some(first) = p.first_line_indent_twips.filter(|v| *v != 0) {
        let _ = write!(line, "\\fi{first}");
    }
    if let Some(spacing) = p.line_spacing {
        line.push_str(&rtf_line_words(spacing));
    }
    line.push(' ');
    for run in &p.runs {
        if is_deleted_run(run) {
            continue;
        }
        if let Some(key) = run.note_ref {
            let ord = ordinals.get(&key).copied().unwrap_or(1);
            let note_run = RichRun {
                text: format!("[{ord}]"),
                bold: run.bold,
                italic: run.italic,
                underline: run.underline,
                strike: run.strike,
                size_half_pt: run.size_half_pt,
                font: run.font.clone(),
                font_east_asia: run.font_east_asia.clone(),
                color: run.color.clone(),
                highlight: run.highlight.clone(),
                script: RichScript::Superscript,
                letter_spacing_twips: run.letter_spacing_twips,
                advanced: run.advanced,
                ..RichRun::default()
            };
            push_rtf_run(&mut line, &note_run, tables, &base);
            continue;
        }
        push_rtf_run(&mut line, run, tables, &base);
    }
    line.push_str("\\par");
    line
}

fn push_rtf_run(line: &mut String, run: &RichRun, tables: &RtfRunTables, base: &str) {
    let toggles = [
        (run.bold, "\\b ", "\\b0 "),
        (run.italic, "\\i ", "\\i0 "),
        (run.underline, "\\ul ", "\\ulnone "),
        (run.strike, "\\strike ", "\\strike0 "),
    ];
    for (on, open, _) in toggles {
        if on {
            line.push_str(open);
        }
    }
    match run.script {
        RichScript::Normal => {}
        RichScript::Superscript => line.push_str("\\super "),
        RichScript::Subscript => line.push_str("\\sub "),
    }
    line.push_str(&tables.run_words(run));
    line.push_str(&RtfCodec::escape_rtf_text(&run.text));
    if has_extra_run_format(run) {
        line.push_str("\\plain ");
        line.push_str(base);
        return;
    }
    for (on, _, close) in toggles {
        if on {
            line.push_str(close);
        }
    }
}

fn rtf_default_paragraph(defaults: &RichDefaults) -> String {
    let align = match defaults.alignment {
        Some(RichAlignment::Justify | RichAlignment::Distribute) => "\\qj",
        Some(RichAlignment::Center) => "\\qc",
        Some(RichAlignment::Right) => "\\qr",
        Some(RichAlignment::Left) | None => "\\ql",
    };
    let before = match defaults.space_before_twips {
        0 => String::new(),
        twips => format!("\\sb{twips}"),
    };
    format!(
        "{align}{before}\\sa{}\\sl{}\\slmult1",
        defaults.space_after_twips, defaults.line_240ths
    )
}

pub(super) fn encode_rtf_rich(doc: &RichDocument) -> String {
    let (notes, ordinals) = collect_note_ordinals(doc);
    let mut lines: Vec<String> = Vec::with_capacity(doc.blocks.len() + notes.len() + 10);
    lines.push("{\\rtf1\\ansi\\ansicpg949\\deff0".to_string());
    lines.push(format!(
        "{{\\info{{\\title {}}}}}",
        RtfCodec::escape_rtf_text(&doc.display_title())
    ));
    let tables = RtfRunTables::collect(
        doc.blocks
            .iter()
            .flat_map(|b| match b {
                RichBlock::Paragraph(p) => p.runs.as_slice(),
                RichBlock::Table(_)
                | RichBlock::Image(_)
                | RichBlock::ExternalImage(_)
                | RichBlock::Chart(_) => &[],
            })
            .filter(|r| !is_deleted_run(r)),
    );
    let defaults = RichDefaults::of(doc);
    lines.extend(tables.header_lines(&defaults));
    let (para, half_pt) = (rtf_default_paragraph(&defaults), defaults.size_half_points);
    lines.push(format!(
        "{{\\*\\defchp \\fs{half_pt}}}{{\\*\\defpap {para}}}"
    ));
    lines.push(format!(
        "{{\\stylesheet{{\\s0{para}\\f0\\fs{half_pt} Normal;}}}}"
    ));
    let has_list = doc
        .blocks
        .iter()
        .any(|b| matches!(b, RichBlock::Paragraph(p) if list_kind_of(p).is_some()));
    if has_list {
        lines.extend(list_table_lines());
    }
    let paper = doc.page_frame.paper.unwrap_or(RichPaper::A4);
    let m = doc
        .page_frame
        .margins
        .unwrap_or(RichPageMargins::DOC_DEFAULT);
    let orient = if paper.width > paper.height {
        "\\lndscpsxn"
    } else {
        ""
    };
    let facing = if matches!(
        doc.page_frame.binding.kind,
        RichBindingKind::Duplex | RichBindingKind::BookFold
    ) {
        "\\facingp"
    } else {
        ""
    };
    let gutter = if doc.page_frame.binding.gutter > 0 {
        format!("\\gutter{}", doc.page_frame.binding.gutter)
    } else {
        String::new()
    };
    lines.push(format!(
        "\\paperw{}\\paperh{}{orient}\\margl{}\\margr{}\\margt{}\\margb{}\\headery{}\\footery{}{gutter}{facing}\\deftab{}",
        paper.width,
        paper.height,
        m.left,
        m.right,
        m.top,
        m.bottom,
        m.header,
        m.footer,
        defaults.tab_stop_twips
    ));
    let mut table_idx = 0usize;
    for block in &doc.blocks {
        match block {
            RichBlock::Paragraph(p) => {
                if !p.runs.is_empty() && p.runs.iter().all(is_deleted_run) {
                    continue;
                }
                lines.push(rtf_paragraph_line(p, &tables, &ordinals));
            }
            RichBlock::Image(img) => {
                let stand_in = RichParagraph {
                    runs: vec![RichRun::plain(img.fallback_text())],
                    ..RichParagraph::default()
                };
                lines.push(rtf_paragraph_line(&stand_in, &tables, &ordinals));
            }
            RichBlock::Table(table) => {
                lines.extend(rtf_table_lines(table, table_idx));
                table_idx += 1;
            }
            RichBlock::ExternalImage(ext) => {
                let stand_in = RichParagraph {
                    runs: vec![RichRun::plain(ext.fallback_text())],
                    ..RichParagraph::default()
                };
                lines.push(rtf_paragraph_line(&stand_in, &tables, &ordinals));
            }
            RichBlock::Chart(chart) => {
                let stand_in = RichParagraph {
                    runs: vec![RichRun::plain(chart.fallback_title())],
                    ..RichParagraph::default()
                };
                lines.push(rtf_paragraph_line(&stand_in, &tables, &ordinals));
                lines.extend(rtf_table_lines(&chart.fallback_table(), table_idx));
                table_idx += 1;
            }
        }
    }
    for (note, ord) in notes {
        let note_para = RichParagraph {
            runs: vec![RichRun::plain(format!(
                "[{ord}] {}",
                note.text.replace('\n', " ")
            ))],
            ..RichParagraph::default()
        };
        lines.push(rtf_paragraph_line(&note_para, &tables, &ordinals));
    }
    lines.push("}".to_string());
    lines.join("\n")
}
