//! RTF reader producing a [`RichDocument`]: runs with bold/italic/underline/strike, size
//! (`\fs`), font (`\f` through `\fonttbl`), color (`\cf`) and highlight (`\highlight`) through
//! `\colortbl`, paragraph alignment, outline levels, and `\trowd` table rows in position.
//! Unknown destinations (`\*`, style sheets, pictures, headers) are skipped.

mod char_state;
mod decode;
mod defaults;

use std::collections::HashMap;

use char_state::CharState;
use decode::{decode_raw_bytes, escape_len, group_len, RtfPageSetup};

use crate::decode_budget::DecodeBudget;
use crate::rich_document::normalize_hex_color;
use crate::rich_rtf_table::{merges_from_marks, CellMarks, HMark, VMark};
use crate::rich_table::RichTable;
use crate::rich_writers::heading_half_points;
use crate::rich_xml::{push_run, CharFmt};
use crate::{
    ConsorsOfficeError, RichAlignment, RichBlock, RichDocument, RichLineSpacing, RichParagraph,
    RichRun,
};

const MAX_GROUP_DEPTH: usize = 256;
const DEFAULT_TITLE: &str = "RTF 문서";
/// RTF 1.9.1: `\uc1` is in force until a `\ucN` says otherwise.
const DEFAULT_UNICODE_SKIP: usize = 1;
const SKIPPED_DESTINATIONS: [&str; 13] = [
    "stylesheet",
    "pict",
    "header",
    "footer",
    "footnote",
    "fldinst",
    "generator",
    "themedata",
    "colorschememapping",
    "latentstyles",
    "datastore",
    "rsidtbl",
    "xmlnstbl",
];

#[derive(Clone, Copy, PartialEq, Eq)]
enum Dest {
    Body,
    FontTbl,
    ColorTbl,
    Info,
    Title,
    /// `\listtable`: each `\list` with its `\listid` and the `\levelnfc` of its first level.
    ListTable,
    /// `\listoverridetable`: `\listoverride\listid` and the `\lsN` that refers to it.
    ListOverrides,
    Skip,
}

/// `\levelnfc` values that are not numbers: bullet (23) and none (255).
const NFC_BULLET: i32 = 23;
const NFC_NONE: i32 = 255;
/// Code page of the `\'hh` bytes when no `\ansicpgN` says (the engine's Korean default).
const DEFAULT_CODE_PAGE: u32 = 949;

#[derive(Clone)]
struct Group {
    dest: Dest,
    chars: CharState,
    first_word: bool,
    /// `\ucN`: how many fallback units follow each `\uN` (scoped to the group, 1 by default).
    unicode_skip: usize,
}

#[derive(Default, Clone)]
struct ParaProps {
    align: Option<RichAlignment>,
    heading: u8,
    list: Option<crate::RichListKind>,
    task_checked: bool,
    left_indent: Option<u32>,
    right_indent: Option<u32>,
    first_line: Option<i32>,
    sl: Option<i32>,
    slmult: bool,
}

struct Reader {
    stack: Vec<Group>,
    fonts: HashMap<i32, String>,
    colors: Vec<Option<String>>,
    default_font: i32,
    font_idx: i32,
    font_name: String,
    rgb: [Option<u8>; 3],
    title: String,
    runs: Vec<RichRun>,
    para: ParaProps,
    blocks: Vec<RichBlock>,
    page_setup: RtfPageSetup,
    in_row: bool,
    cell: String,
    row: Vec<String>,
    table_idx: usize,
    table: Option<OpenTable>,
    pending_marks: CellMarks,
    row_marks: Vec<CellMarks>,
    merges_dropped: usize,
    high_surrogate: Option<u16>,
    /// `\ansicpgN`: the code page of `\'hh` bytes in fonts that name no charset of their own.
    code_page: u32,
    /// `\fcharsetN` of each font of the font table.
    font_charsets: HashMap<i32, u8>,
    /// The first code page number met that has no table (reported once).
    unsupported_code_page: Option<u32>,
    /// `\'hh` bytes that no table cell maps (shown as U+FFFD).
    undecodable_bytes: usize,
    /// `\lsN` -> `\listid` -> number format / checkable task flag of the first level.
    list_first_nfc: HashMap<i32, i32>,
    list_first_task: HashMap<i32, bool>,
    ls_list: HashMap<i32, i32>,
    open_list: OpenList,
    text_budget: DecodeBudget,
}

/// The `\list` or `\listoverride` being read; its parts come in either order.
#[derive(Default)]
struct OpenList {
    levels: usize,
    nfc: Option<i32>,
    task: Option<bool>,
    id: Option<i32>,
}

/// Rows (text and merge marks) of the table being read, numbered by `\tblidx`.
struct OpenTable {
    idx: usize,
    rows: Vec<Vec<String>>,
    marks: Vec<Vec<CellMarks>>,
}

impl Reader {
    fn new() -> Self {
        Self::with_budget(DecodeBudget::new())
    }

    fn with_budget(text_budget: DecodeBudget) -> Self {
        Self {
            stack: vec![Group {
                dest: Dest::Body,
                chars: CharState::default(),
                first_word: false,
                unicode_skip: DEFAULT_UNICODE_SKIP,
            }],
            fonts: HashMap::new(),
            colors: Vec::new(),
            default_font: 0,
            font_idx: 0,
            font_name: String::new(),
            rgb: [None; 3],
            title: String::new(),
            runs: Vec::new(),
            para: ParaProps::default(),
            blocks: Vec::new(),
            in_row: false,
            cell: String::new(),
            row: Vec::new(),
            table_idx: 0,
            table: None,
            pending_marks: CellMarks::default(),
            row_marks: Vec::new(),
            merges_dropped: 0,
            high_surrogate: None,
            code_page: DEFAULT_CODE_PAGE,
            font_charsets: HashMap::new(),
            unsupported_code_page: None,
            undecodable_bytes: 0,
            list_first_nfc: HashMap::new(),
            list_first_task: HashMap::new(),
            ls_list: HashMap::new(),
            open_list: OpenList::default(),
            page_setup: RtfPageSetup::default(),
            text_budget,
        }
    }

    fn top(&mut self) -> &mut Group {
        let last = self.stack.len() - 1;
        &mut self.stack[last]
    }

    fn resolve(&self, st: &CharState) -> CharFmt {
        // Index 0 of the color table is "auto" and stored as `None`.
        let color_at = |i: Option<usize>| i.and_then(|i| self.colors.get(i)).and_then(Clone::clone);
        // The default face is no font only when both `\f` and the East Asian face (`\dbch\af`) are it; next to another face it
        // is a name like any other.
        let default = self.default_font;
        let east_font = st.east_font();
        let both_default =
            st.font.is_none_or(|f| f == default) && east_font.is_none_or(|f| f == default);
        let face = |id: Option<i32>| self.fonts.get(&id?).cloned();
        let (latin, east) = if both_default {
            (None, None)
        } else {
            (face(st.font), face(east_font))
        };
        CharFmt {
            bold: st.bold,
            italic: st.italic,
            underline: st.underline,
            strike: st.strike,
            size_half_pt: st.size,
            font: None,
            font_east_asia: None,
            color: color_at(st.color),
            highlight: color_at(st.highlight),
            script: st.script,
            letter_spacing_twips: st.spacing,
            advanced: st.advanced,
        }
        .with_fonts(latin, east)
    }

    fn emit(&mut self, text: &str) -> Result<(), ConsorsOfficeError> {
        self.high_surrogate = None;
        match self.top().dest {
            Dest::Body => {
                if self.in_row {
                    // Table writers put a separator space between the row group and the first cell.
                    let first_cell = self.row.is_empty() && self.cell.is_empty();
                    let s = if first_cell { text.trim_start() } else { text };
                    self.text_budget.charge(s.len(), "RTF 표 셀")?;
                    self.cell.push_str(s);
                } else {
                    self.text_budget.charge_run(text.len(), "RTF 런")?;
                    let chars = self.top().chars.clone();
                    let fmt = self.resolve(&chars);
                    push_run(&mut self.runs, text, &fmt);
                }
            }
            Dest::FontTbl => {
                self.text_budget.charge(text.len(), "RTF 메타데이터")?;
                for ch in text.chars() {
                    if ch == ';' {
                        let name = self.font_name.trim().to_string();
                        if !name.is_empty() {
                            self.fonts.insert(self.font_idx, name);
                        }
                        self.font_name.clear();
                    } else {
                        self.font_name.push(ch);
                    }
                }
            }
            Dest::ColorTbl => {
                for _ in text.matches(';') {
                    if self.colors.len() >= 4096 {
                        return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                            "RTF 색상표 엔트리 개수가 상한(4,096)을 초과했습니다.".to_string(),
                        ));
                    }
                    self.text_budget
                        .charge(std::mem::size_of::<Option<String>>() + 8, "RTF 색상표")?;
                    let [r, g, b] = self.rgb;
                    let color = (r.is_some() || g.is_some() || b.is_some()).then(|| {
                        format!(
                            "{:02X}{:02X}{:02X}",
                            r.unwrap_or(0),
                            g.unwrap_or(0),
                            b.unwrap_or(0)
                        )
                    });
                    self.colors
                        .push(color.and_then(|c| normalize_hex_color(&c)));
                    self.rgb = [None; 3];
                }
            }
            Dest::Title => {
                self.text_budget.charge(text.len(), "RTF 메타데이터")?;
                self.title.push_str(text);
            }
            Dest::ListTable => {
                if self.open_list.levels == 1 {
                    if text.contains('\u{2610}') {
                        self.open_list.task = Some(false);
                    } else if text.contains('\u{2611}') || text.contains('\u{2612}') {
                        self.open_list.task = Some(true);
                    }
                    if let (Some(id), Some(checked)) = (self.open_list.id, self.open_list.task) {
                        self.list_first_task.insert(id, checked);
                    }
                }
            }
            Dest::Info | Dest::Skip | Dest::ListOverrides => {}
        }
        Ok(())
    }

    fn flush_table(&mut self) -> Result<(), ConsorsOfficeError> {
        if let Some(open) = self.table.take() {
            if !open.rows.is_empty() {
                self.text_budget.charge_block(0, "RTF 표")?;
                let merges = merges_from_marks(&open.marks);
                let (table, dropped) = RichTable::with_merges(open.rows, merges);
                self.merges_dropped += dropped;
                self.blocks.push(RichBlock::Table(table));
            }
        }
        Ok(())
    }

    fn end_paragraph(&mut self) -> Result<(), ConsorsOfficeError> {
        let mut runs = std::mem::take(&mut self.runs);
        // Paragraph properties last until `\pard`, not until the end of the paragraph.
        let para = self.para.clone();
        if para.heading > 0 {
            let inherited = u16::try_from(heading_half_points(para.heading)).ok();
            if self.top().chars.size == inherited {
                self.top().chars.size = None;
            }
            let mut merged: Vec<RichRun> = Vec::new();
            for r in runs {
                let fmt = CharFmt {
                    size_half_pt: r.size_half_pt.filter(|s| Some(*s) != inherited),
                    ..CharFmt::from(&r)
                };
                push_run(&mut merged, &r.text, &fmt);
            }
            runs = merged;
        }
        if runs.iter().any(|r| !r.text.trim().is_empty()) {
            self.flush_table()?;
            self.text_budget.charge_block(0, "RTF 문단")?;
            let list = if para.heading > 0 { None } else { para.list };
            let task_checked = list == Some(crate::RichListKind::Task) && para.task_checked;
            let left_indent_twips = if list.is_some() && para.left_indent == Some(720) {
                None
            } else {
                para.left_indent
            };
            let line_spacing = para
                .sl
                .and_then(|sl| RichLineSpacing::from_rtf(i64::from(sl), para.slmult));
            self.blocks
                .push(RichBlock::Paragraph(Box::new(RichParagraph {
                    runs,
                    alignment: para.align,
                    heading_level: para.heading,
                    list,
                    task_checked,
                    left_indent_twips,
                    right_indent_twips: para.right_indent,
                    first_line_indent_twips: para.first_line,
                    line_spacing,
                    ..RichParagraph::default()
                })));
        }
        Ok(())
    }

    fn end_row(&mut self) -> Result<(), ConsorsOfficeError> {
        let row = std::mem::take(&mut self.row);
        let marks = std::mem::take(&mut self.row_marks);
        self.in_row = false;
        self.cell.clear();
        if self
            .table
            .as_ref()
            .is_some_and(|open| open.idx != self.table_idx)
        {
            self.flush_table()?;
        }
        match self.table.as_mut() {
            Some(open) => {
                open.rows.push(row);
                open.marks.push(marks);
            }
            None => {
                self.table = Some(OpenTable {
                    idx: self.table_idx,
                    rows: vec![row],
                    marks: vec![marks],
                })
            }
        }
        Ok(())
    }

    fn emit_unicode(&mut self, n: i32) -> Result<(), ConsorsOfficeError> {
        let unit = (n & 0xFFFF) as u16;
        if (0xD800..0xDC00).contains(&unit) {
            self.high_surrogate = Some(unit);
            return Ok(());
        }
        let ch = match self.high_surrogate.take() {
            Some(high) if (0xDC00..0xE000).contains(&unit) => {
                char::decode_utf16([high, unit]).next().and_then(Result::ok)
            }
            _ => char::from_u32(u32::from(unit)),
        };
        let mut buf = [0u8; 4];
        self.emit(ch.unwrap_or('\u{FFFD}').encode_utf8(&mut buf))
    }

    fn control_word(&mut self, word: &str, param: Option<i32>) -> Result<(), ConsorsOfficeError> {
        if word == "tblidx" {
            self.table_idx = usize::try_from(param.unwrap_or(0)).unwrap_or(0);
            return Ok(());
        }
        if word == "ansicpg" {
            self.code_page = param.and_then(|n| u32::try_from(n).ok()).unwrap_or(0);
            return Ok(());
        }
        if word == "uc" {
            self.top().unicode_skip = usize::try_from(param.unwrap_or(1)).unwrap_or(0);
            return Ok(());
        }
        if word == "u" && param.is_some() && self.top().dest != Dest::Skip {
            self.top().first_word = false;
            return self.emit_unicode(param.unwrap_or(0));
        }
        let first = std::mem::replace(&mut self.top().first_word, false);
        if first {
            let dest = match word {
                "fonttbl" => Some(Dest::FontTbl),
                "listtable" => Some(Dest::ListTable),
                "listoverridetable" => Some(Dest::ListOverrides),
                "colortbl" => Some(Dest::ColorTbl),
                "info" => Some(Dest::Info),
                "title" if self.top().dest == Dest::Info => Some(Dest::Title),
                w if SKIPPED_DESTINATIONS.contains(&w) => Some(Dest::Skip),
                _ => None,
            };
            if let Some(dest) = dest {
                self.top().dest = dest;
                return Ok(());
            }
        }
        if word == "pnlvlblt" {
            self.para.list = Some(crate::RichListKind::Bullet);
            return Ok(());
        }
        if matches!(word, "pnlvlbody" | "pnlvl") {
            self.para.list = Some(crate::RichListKind::Ordered);
            return Ok(());
        }
        match self.top().dest {
            Dest::FontTbl => {
                match word {
                    "f" => {
                        self.font_idx = param.unwrap_or(0);
                        self.font_name.clear();
                    }
                    "fcharset" => {
                        if let Some(charset) = param.and_then(|n| u8::try_from(n).ok()) {
                            self.font_charsets.insert(self.font_idx, charset);
                        }
                    }
                    _ => {}
                }
                return Ok(());
            }
            Dest::ColorTbl => {
                let value = param.and_then(|v| u8::try_from(v.clamp(0, 255)).ok());
                match word {
                    "red" => self.rgb[0] = value,
                    "green" => self.rgb[1] = value,
                    "blue" => self.rgb[2] = value,
                    _ => {}
                }
                return Ok(());
            }
            Dest::ListTable | Dest::ListOverrides => {
                self.list_table_word(word, param);
                return Ok(());
            }
            Dest::Skip | Dest::Info | Dest::Title => return Ok(()),
            Dest::Body => {}
        }
        self.body_word(word, param)
    }

    /// One control word of the list table or the override table.
    fn list_table_word(&mut self, word: &str, param: Option<i32>) {
        let in_overrides = self.top().dest == Dest::ListOverrides;
        let open = &mut self.open_list;
        match word {
            "list" | "listoverride" => *open = OpenList::default(),
            "listlevel" => open.levels += 1,
            "levelnfc" if open.levels == 1 => open.nfc = param,
            "listid" => open.id = param,
            "ls" if in_overrides => {
                if let (Some(ls), Some(id)) = (param, open.id) {
                    self.ls_list.insert(ls, id);
                }
            }
            _ => {}
        }
        if !in_overrides {
            if let (Some(id), Some(nfc)) = (open.id, open.nfc) {
                self.list_first_nfc.insert(id, nfc);
            }
            if let (Some(id), Some(checked)) = (open.id, open.task) {
                self.list_first_task.insert(id, checked);
            }
        }
    }

    /// Kind of the list `\lsN` names: bullet or none for the list table's first level, numbers
    /// otherwise. Without a table entry, `\ls2` is the numbered list (the engine's own writer).
    fn list_kind(&self, ls: Option<i32>) -> (crate::RichListKind, bool) {
        let list_id = ls.and_then(|ls| self.ls_list.get(&ls)).copied();
        if let Some(checked) = list_id.and_then(|id| self.list_first_task.get(&id).copied()) {
            return (crate::RichListKind::Task, checked);
        }
        let nfc = list_id.and_then(|id| self.list_first_nfc.get(&id));
        match nfc {
            Some(&NFC_BULLET | &NFC_NONE) => (crate::RichListKind::Bullet, false),
            Some(_) => (crate::RichListKind::Ordered, false),
            None if ls == Some(2) => (crate::RichListKind::Ordered, false),
            None => (crate::RichListKind::Bullet, false),
        }
    }

    fn body_word(&mut self, word: &str, param: Option<i32>) -> Result<(), ConsorsOfficeError> {
        let on = param != Some(0);
        match word {
            "par" if !self.in_row => self.end_paragraph()?,
            "par" | "line" if self.in_row => {
                self.high_surrogate = None;
                if !self.cell.is_empty() {
                    self.text_budget.charge(1, "RTF 표 셀")?;
                    self.cell.push('\n');
                }
            }
            "pard" => {
                self.para = ParaProps::default();
            }
            "line" => self.emit("\n")?,
            "tab" => self.emit("\t")?,
            "emdash" => self.emit("\u{2014}")?,
            "endash" => self.emit("\u{2013}")?,
            "bullet" => self.emit("\u{2022}")?,
            "lquote" => self.emit("\u{2018}")?,
            "rquote" => self.emit("\u{2019}")?,
            "ldblquote" => self.emit("\u{201C}")?,
            "rdblquote" => self.emit("\u{201D}")?,
            "enspace" => self.emit("\u{2002}")?,
            "emspace" => self.emit("\u{2003}")?,
            "deff" => self.default_font = param.unwrap_or(0),
            "trowd" => {
                self.in_row = true;
                self.row.clear();
                self.row_marks.clear();
                self.pending_marks = CellMarks::default();
                self.cell.clear();
            }
            "clmgf" if self.in_row => self.pending_marks.h = HMark::First,
            "clmrg" if self.in_row => self.pending_marks.h = HMark::Merged,
            "clvmgf" if self.in_row => self.pending_marks.v = VMark::First,
            "clvmrg" if self.in_row => self.pending_marks.v = VMark::Merged,
            "cellx" if self.in_row => {
                let marks = std::mem::take(&mut self.pending_marks);
                self.row_marks.push(marks);
            }
            "cell" if self.in_row => {
                self.text_budget.charge_cell(0, "RTF 표 셀")?;
                let cell = std::mem::take(&mut self.cell);
                self.row.push(cell);
            }
            "row" if self.in_row => self.end_row()?,
            "ql" => self.para.align = Some(RichAlignment::Left),
            "qc" => self.para.align = Some(RichAlignment::Center),
            "qr" => self.para.align = Some(RichAlignment::Right),
            "qj" => self.para.align = Some(RichAlignment::Justify),
            "ls" => {
                let (kind, checked) = self.list_kind(param);
                self.para.list = Some(kind);
                self.para.task_checked = checked;
            }
            "li" => {
                self.para.left_indent = param.filter(|v| *v > 0).and_then(|v| u32::try_from(v).ok())
            }
            "ri" => {
                self.para.right_indent =
                    param.filter(|v| *v > 0).and_then(|v| u32::try_from(v).ok())
            }
            "fi" => {
                self.para.first_line = param.filter(|v| *v != 0);
            }
            "sl" => {
                self.para.sl = param;
            }
            "slmult" => {
                self.para.slmult = on;
            }
            "outlinelevel" => {
                if let Some(n) = param.filter(|n| (0..=5).contains(n)) {
                    self.para.heading = (n + 1) as u8;
                }
            }
            "paperw" => self.page_setup.paper_w = param.and_then(|v| u32::try_from(v).ok()),
            "paperh" => self.page_setup.paper_h = param.and_then(|v| u32::try_from(v).ok()),
            "margl" => self.page_setup.marg_l = param.and_then(|v| u32::try_from(v).ok()),
            "margr" => self.page_setup.marg_r = param.and_then(|v| u32::try_from(v).ok()),
            "margt" => self.page_setup.marg_t = param.and_then(|v| u32::try_from(v).ok()),
            "margb" => self.page_setup.marg_b = param.and_then(|v| u32::try_from(v).ok()),
            "headery" => self.page_setup.header_y = param.and_then(|v| u32::try_from(v).ok()),
            "footery" => self.page_setup.footer_y = param.and_then(|v| u32::try_from(v).ok()),
            "gutter" => {
                self.page_setup.gutter = param.and_then(|v| u32::try_from(v).ok()).unwrap_or(0)
            }
            "facingp" => self.page_setup.facing = on,
            _ => self.char_word(word, param, on),
        }
        Ok(())
    }

    /// Reads `\ucN` fallback units as the text runs: each plain character, `\'hh`, control
    /// word, control symbol or whole `{...}` group is one unit, and nothing is skipped past the
    /// end of the group that holds the `\uN`.
    fn run(&mut self, text: &str) -> Result<(), ConsorsOfficeError> {
        let mut i = 0usize;
        let mut skip_fallback = 0usize;
        while i < text.len() {
            let rest = &text[i..];
            let Some(ch) = rest.chars().next() else { break };
            match ch {
                '{' if skip_fallback > 0 => {
                    skip_fallback -= 1;
                    i += group_len(rest);
                }
                '{' => {
                    if self.stack.len() >= MAX_GROUP_DEPTH {
                        return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                            "RTF 그룹 중첩이 허용 깊이를 초과했습니다.".to_string(),
                        ));
                    }
                    let mut g = self.top().clone();
                    g.first_word = true;
                    self.stack.push(g);
                    skip_fallback = 0;
                    i += 1;
                }
                '}' => {
                    if self.stack.len() > 1 {
                        self.stack.pop();
                    }
                    skip_fallback = 0;
                    i += 1;
                }
                '\\' => {
                    let after = &rest[1..];
                    let name_len = after.bytes().take_while(u8::is_ascii_alphabetic).count();
                    if name_len == 0 {
                        // `\*` marks an ignorable destination; `\'hh` is a code-page byte.
                        let adv = if skip_fallback > 0 {
                            skip_fallback -= 1;
                            escape_len(after)
                        } else {
                            self.escape_symbol(after)?
                        };
                        i += 1 + adv;
                        continue;
                    }
                    let word = &after[..name_len];
                    let mut j = name_len;
                    let digits_from = j;
                    if after[j..].starts_with('-') {
                        j += 1;
                    }
                    j += after[j..].bytes().take_while(u8::is_ascii_digit).count();
                    let param = after[digits_from..j].parse::<i32>().ok();
                    if after[j..].starts_with(' ') {
                        j += 1;
                    }
                    i += 1 + j;
                    if skip_fallback > 0 {
                        skip_fallback -= 1;
                        continue;
                    }
                    self.control_word(word, param)?;
                    if word == "u" && param.is_some() {
                        skip_fallback = self.top().unicode_skip;
                    }
                }
                '\r' | '\n' => i += 1,
                _ => {
                    if skip_fallback > 0 {
                        skip_fallback -= 1;
                    } else {
                        let end = rest
                            .find(['\\', '{', '}', '\r', '\n'])
                            .unwrap_or(rest.len());
                        let end = end.max(ch.len_utf8());
                        let chunk = &rest[..end];
                        self.emit(chunk)?;
                        i += end;
                        continue;
                    }
                    i += ch.len_utf8();
                }
            }
        }
        Ok(())
    }
}

/// Decodes an RTF document into runs, paragraph properties, and tables.
pub(crate) fn read_rtf(bytes: &[u8]) -> Result<(RichDocument, Vec<String>), ConsorsOfficeError> {
    let text_cow = match std::str::from_utf8(bytes) {
        Ok(s) => std::borrow::Cow::Borrowed(s),
        Err(_) => std::borrow::Cow::Owned(decode_raw_bytes(bytes)),
    };
    let mut reader = Reader::new();
    reader.run(text_cow.as_ref())?;
    reader.end_paragraph()?;
    reader.flush_table()?;
    let title = if reader.title.trim().is_empty() {
        DEFAULT_TITLE.to_string()
    } else {
        reader.title.trim().to_string()
    };
    let mut warnings = vec!["표 셀 서식·그림·머리말은 가져오지 않았습니다.".to_string()];
    if let Some(number) = reader.unsupported_code_page {
        warnings.push(format!(
            "코드 페이지 {number}의 글자는 변환표가 없어 가져오지 못했습니다(\u{FFFD}로 표시)."
        ));
    }
    if reader.undecodable_bytes > 0 {
        warnings.push(format!(
            "코드 페이지에 없는 바이트 {}개를 \u{FFFD}로 표시했습니다.",
            reader.undecodable_bytes
        ));
    }
    if reader.merges_dropped > 0 {
        warnings.push(format!(
            "표의 병합 {}곳은 범위를 벗어나거나 겹쳐 가져오지 않았습니다.",
            reader.merges_dropped
        ));
    }
    Ok((
        RichDocument {
            page_frame: reader.page_setup.into_frame(),
            title,
            blocks: reader.blocks,
            official_agency: None,
            defaults: Some(defaults::read_rtf_defaults(text_cow.as_ref())),
            ..RichDocument::default()
        },
        warnings,
    ))
}

#[cfg(test)]
#[path = "rich_read_rtf/tests.rs"]
mod tests;
