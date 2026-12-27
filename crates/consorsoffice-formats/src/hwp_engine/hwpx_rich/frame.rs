//! Header and footer controls (`hp:header` / `hp:footer`: `BOTH`/`ODD`/`EVEN` slots, extras
//! reported), section page setup (`hp:secPr` / `hp:pagePr`), footnote/endnote property controls
//! (`hp:footNotePr` / `hp:endNotePr`), and inline controls (`hp:bookmark`, `hp:fieldBegin` /
//! `hp:fieldEnd`, `hp:colPr`, `hp:pageHiding`) of a HWPX section (`PD-247`).
//!
//! 참조 구현: `rhwp` (MIT, Copyright (c) 2025-2026 Edward Kim; see `THIRD_PARTY_NOTICES.md`),
//! `src/parser/hwpx/section.rs` (`parse_page_pr` 465-497행, landscape `NARROWLY` 470-479행;
//! `parse_note_pr_children` 1375-1640행).

use std::borrow::Cow;

use super::super::hwpx_parts::HWPUNIT_PER_TWIP;
use super::objects::{decode_note_deco, NoteNumKind};
use super::{Header, SectionWalker};
use crate::rich_document::{
    frame_paragraph, safe_link_target, RichColumns, MAX_PAGE_FRAME_PARAGRAPHS,
};
use crate::rich_notes::{
    RichComment, RichRevisionKind, MAX_ACTIVE_COMMENT_RANGES, MAX_AUTHOR_BYTES,
    MAX_COMMENTS_PER_DOCUMENT, MAX_DATE_BYTES, MAX_NOTE_TEXT_BYTES,
};
use crate::rich_page_frame::margins_from_hwpx;
use crate::rich_page_setup::derive_doc_grid;
use crate::rich_word_codec::hwpx_field_code_from_begin;
use crate::rich_word_features::{safe_bookmark_name, MAX_BOOKMARKS};
use crate::text_limits::truncate_utf8;
use crate::xml_stream::{attr, Attrs, XmlEvent};
use crate::{
    ConsorsOfficeError, RichBinding, RichBindingKind, RichBlock, RichDocGrid, RichDocGridKind,
    RichField, RichPageMargins, RichPaper, RichRun, RichTextDirection,
};

/// Maximum simultaneously open track-change revision ranges while parsing a section.
const MAX_ACTIVE_TRACK_CHANGE_RANGES: usize = 64;
/// Maximum lines collected inside one `<hp:fieldBegin type="MEMO">` subList.
const MAX_MEMO_LINES: usize = 1_024;
/// Maximum raw byte length buffered for any field `Command` / `Direction` parameter.
const MAX_FIELD_PARAM_BYTES: usize = 4_096;

/// Appends at most `max_bytes` UTF-8 bytes from `src` into `dst` (staying on a char boundary).
fn push_bounded(dst: &mut String, src: &str, max_bytes: usize) {
    let rem = max_bytes.saturating_sub(dst.len());
    if rem == 0 || src.is_empty() {
        return;
    }
    if src.len() <= rem {
        dst.push_str(src);
    } else {
        dst.push_str(&truncate_utf8(src, rem));
    }
}

/// Header and footer controls that are not kept.
#[derive(Default)]
pub(super) struct FrameLeftOut {
    pub(super) pages: bool,
    pub(super) sections: bool,
    pub(super) objects: bool,
    pub(super) long: bool,
}

fn to_twips(hwpunit: u32) -> u32 {
    hwpunit.saturating_add(HWPUNIT_PER_TWIP / 2) / HWPUNIT_PER_TWIP
}

fn doc_grid_from_hwpx(
    line_grid: i16,
    char_grid: i16,
    paper: Option<RichPaper>,
    margins: Option<RichPageMargins>,
) -> RichDocGrid {
    let line_pitch = to_twips(u32::from(line_grid.max(0) as u16)).min(u32::from(u16::MAX));
    let char_twips = to_twips(u32::from(char_grid.max(0) as u16));
    let kind = match (line_pitch > 0, char_twips > 0) {
        (true, true) => RichDocGridKind::LinesAndChars,
        (true, false) => RichDocGridKind::Lines,
        (false, true) => RichDocGridKind::SnapToChars,
        (false, false) => RichDocGridKind::Default,
    };
    derive_doc_grid(
        RichDocGrid {
            kind,
            chars_per_line: 0,
            lines_per_page: 0,
            line_pitch: line_pitch as u16,
            char_space: char_twips.min(i16::MAX as u32) as i16,
        },
        paper,
        margins,
    )
}

impl SectionWalker {
    pub(super) fn on_section_properties(&mut self, events: &[XmlEvent<'_>]) {
        let first_setup = self.margins.is_none();
        let (mut paper, mut landscape) = (None, false);
        let mut kind = RichBindingKind::Single;
        let mut note_target: Option<bool> = None;
        let mut selected = false;
        let mut text_direction = RichTextDirection::Horizontal;
        let (mut line_grid, mut char_grid) = (0i16, 0i16);
        for event in events {
            match event {
                XmlEvent::End("hp:footNotePr" | "hp:endNotePr") => {
                    note_target = None;
                    continue;
                }
                XmlEvent::Start { name, attrs } => {
                    if *name == "hp:footNotePr" {
                        note_target = Some(false);
                        continue;
                    }
                    if *name == "hp:endNotePr" {
                        note_target = Some(true);
                        continue;
                    }
                    if let Some(is_end) = note_target {
                        let spec = if is_end {
                            &mut self.endnote_spec
                        } else {
                            &mut self.footnote_spec
                        };
                        if *name == "hp:autoNumFormat" {
                            if let Some(t) = attr(attrs, "type") {
                                spec.kind = NoteNumKind::from_owpml(&t);
                            }
                            if let Some(p) = attr(attrs, "prefixChar") {
                                spec.prefix = decode_note_deco(Some(&p), None);
                            }
                            if let Some(s) = attr(attrs, "suffixChar") {
                                spec.suffix = decode_note_deco(Some(&s), None);
                            }
                            if let Some(u) = attr(attrs, "userChar") {
                                spec.user_char = decode_note_deco(Some(&u), None);
                            }
                        } else if *name == "hp:numbering" {
                            let restart = matches!(
                                attr(attrs, "type").as_deref(),
                                Some("ON_SECTION" | "ON_PAGE")
                            );
                            spec.restart_each_section = restart;
                            let new_num = attr(attrs, "newNum")
                                .and_then(|v| v.trim().parse::<usize>().ok())
                                .filter(|n| *n > 0);
                            if restart {
                                let base = new_num.unwrap_or(1).saturating_sub(1);
                                if is_end {
                                    self.next_endnote = base;
                                } else {
                                    self.next_footnote = base;
                                }
                            } else if first_setup {
                                if let Some(start) = new_num {
                                    let base = start.saturating_sub(1);
                                    if is_end {
                                        self.next_endnote = base;
                                    } else {
                                        self.next_footnote = base;
                                    }
                                }
                            }
                        }
                        continue;
                    }
                    if !first_setup {
                        continue;
                    }
                    if *name == "hp:secPr" {
                        if attr(attrs, "textDirection")
                            .is_some_and(|v| v.eq_ignore_ascii_case("VERTICAL"))
                        {
                            text_direction = RichTextDirection::Vertical;
                        }
                        continue;
                    }
                    if *name == "hp:grid" {
                        let grid_attr = |key: &str| {
                            attr(attrs, key)
                                .and_then(|v| v.trim().parse::<i32>().ok())
                                .unwrap_or(0)
                                .clamp(0, i32::from(i16::MAX)) as i16
                        };
                        line_grid = grid_attr("lineGrid");
                        char_grid = grid_attr("charGrid");
                        continue;
                    }
                    if *name == "hp:visibility"
                        && (attr(attrs, "hideFirstHeader").as_deref() == Some("1")
                            || attr(attrs, "hideFirstFooter").as_deref() == Some("1"))
                    {
                        self.frame.first_page_different = true;
                        continue;
                    }
                    let value =
                        |key: &str| attr(attrs, key).and_then(|v| v.trim().parse::<u32>().ok());
                    if *name == "hp:pagePr" {
                        landscape = attr(attrs, "landscape")
                            .is_some_and(|v| v.eq_ignore_ascii_case("NARROWLY"));
                        kind = match attr(attrs, "gutterType").as_deref() {
                            Some("LEFT_RIGHT") => RichBindingKind::Duplex,
                            Some("TOP_BOTTOM") => RichBindingKind::Top,
                            _ => RichBindingKind::Single,
                        };
                        if let (Some(width), Some(height)) = (value("width"), value("height")) {
                            let (short_hw, long_hw) = (width.min(height), width.max(height));
                            paper = Some(
                                if short_hw.abs_diff(59_528) <= 3 && long_hw.abs_diff(84_188) <= 3 {
                                    (RichPaper::A4.width, RichPaper::A4.height)
                                } else {
                                    (to_twips(width), to_twips(height))
                                },
                            );
                        }
                        continue;
                    }
                    if *name != "hp:margin" {
                        continue;
                    }
                    if let (
                        Some(header),
                        Some(footer),
                        Some(top),
                        Some(bottom),
                        Some(left),
                        Some(right),
                    ) = (
                        value("header"),
                        value("footer"),
                        value("top"),
                        value("bottom"),
                        value("left"),
                        value("right"),
                    ) {
                        let margins =
                            margins_from_hwpx((header, footer, top, bottom), (left, right));
                        let paper = paper.map(|(w, h)| {
                            let (short, long) = (w.min(h), w.max(h));
                            if landscape {
                                RichPaper {
                                    width: long,
                                    height: short,
                                }
                            } else {
                                RichPaper {
                                    width: short,
                                    height: long,
                                }
                            }
                        });
                        let binding = RichBinding {
                            kind,
                            gutter: to_twips(value("gutter").unwrap_or(0)),
                        };
                        if paper
                            .unwrap_or(RichPaper::A4)
                            .holds_bound(&margins, binding)
                        {
                            self.margins = Some(margins);
                            self.paper = paper;
                            self.binding = binding;
                            selected = true;
                        }
                    }
                }
                _ => {}
            }
        }
        if selected {
            self.frame.text_direction = text_direction;
            self.frame.doc_grid =
                doc_grid_from_hwpx(line_grid, char_grid, self.paper, self.margins);
        }
    }

    pub(super) fn push_page_field(
        &mut self,
        header: &Header,
        field: RichField,
    ) -> Result<(), ConsorsOfficeError> {
        self.flush_run(header)?;
        let fmt = self
            .runs
            .last()
            .and_then(|run| header.chars.get(&run.char_pr))
            .cloned()
            .unwrap_or_default();
        if let Some(top) = self.paras.last_mut() {
            self.text_budget.charge_run(0, "HWPX 페이지 필드")?;
            top.runs.push(RichRun {
                bold: fmt.bold,
                italic: fmt.italic,
                underline: fmt.underline,
                strike: fmt.strike,
                size_half_pt: fmt.size_half_pt,
                font: fmt.font,
                font_east_asia: fmt.font_east_asia,
                color: fmt.color,
                highlight: fmt.highlight,
                script: fmt.script,
                letter_spacing_twips: fmt.letter_spacing_twips,
                advanced: fmt.advanced,
                field: Some(field),
                ..RichRun::default()
            });
        }
        Ok(())
    }

    pub(super) fn on_frame_control(
        &mut self,
        events: &[XmlEvent<'_>],
        header: &Header,
    ) -> Result<bool, ConsorsOfficeError> {
        let Some((at, is_header, apply)) = events.iter().enumerate().find_map(|(i, e)| match e {
            XmlEvent::Start {
                name: name @ ("hp:header" | "hp:footer"),
                attrs,
            } => Some((
                i,
                *name == "hp:header",
                attr(attrs, "applyPageType").map_or(String::new(), Cow::into_owned),
            )),
            _ => None,
        }) else {
            return Ok(false);
        };
        let base = usize::from(!is_header);
        let slot = match apply.as_str() {
            "" | "BOTH" => base,
            "ODD" => 2 + base,
            "EVEN" => 4 + base,
            "FIRST" => 6 + base,
            _ => {
                self.left_out.pages = true;
                return Ok(true);
            }
        };
        if self.frame_found[slot] {
            self.left_out.sections = true;
            return Ok(true);
        }
        self.frame_found[slot] = true;
        if matches!(slot, 2..=5) {
            self.frame.even_odd_different = true;
        } else if matches!(slot, 6..=7) {
            self.frame.first_page_different = true;
        }
        let mut walker = SectionWalker {
            text_budget: self.text_budget.clone(),
            ..Default::default()
        };
        let mut blocks = Vec::new();
        let mut depth = 0usize;
        for event in &events[at..] {
            match event {
                XmlEvent::Start {
                    name: "hp:autoNum",
                    attrs,
                } if matches!(
                    attr(attrs, "numType").as_deref(),
                    Some("PAGE" | "TOTAL_PAGE")
                ) =>
                {
                    depth += 1;
                    let total = attr(attrs, "numType").as_deref() == Some("TOTAL_PAGE");
                    walker.push_page_field(
                        header,
                        if total {
                            RichField::TotalPages
                        } else {
                            RichField::PageNumber
                        },
                    )?;
                }
                XmlEvent::Start { name, attrs } => {
                    depth += 1;
                    if matches!(
                        *name,
                        "hp:pic"
                            | "hp:equation"
                            | "hp:ole"
                            | "hp:rect"
                            | "hp:ellipse"
                            | "hp:line"
                            | "hp:container"
                    ) {
                        self.left_out.objects = true;
                    }
                    walker.on_start(name, attrs, header, &mut blocks)?;
                }
                XmlEvent::Text(text) => walker.on_text(text)?,
                XmlEvent::End(name) => {
                    depth = depth.saturating_sub(1);
                    walker.on_end(name, header, &mut blocks)?;
                    if depth == 0 {
                        break;
                    }
                }
            }
        }
        let mut paragraphs = Vec::new();
        for block in blocks {
            match block {
                RichBlock::Paragraph(p) => paragraphs.push(frame_paragraph(&p)),
                _ => self.left_out.objects = true,
            }
        }
        if paragraphs.len() > MAX_PAGE_FRAME_PARAGRAPHS {
            paragraphs.truncate(MAX_PAGE_FRAME_PARAGRAPHS);
            self.left_out.long = true;
        }
        match (slot, is_header) {
            (4, _) => self.frame.even_header = paragraphs,
            (5, _) => self.frame.even_footer = paragraphs,
            (6, _) => self.frame.first_header = paragraphs,
            (7, _) => self.frame.first_footer = paragraphs,
            (0, _) if self.frame_found[2] => {}
            (1, _) if self.frame_found[3] => {}
            (_, true) => self.frame.header = paragraphs,
            (_, false) => self.frame.footer = paragraphs,
        }
        self.text_budget = walker.text_budget;
        Ok(true)
    }

    pub(super) fn on_track_change_begin(
        &mut self,
        tag: &str,
        attrs: &Attrs<'_>,
        header: &Header,
    ) -> Result<(), ConsorsOfficeError> {
        self.flush_run(header)?;
        if self.active_revisions.len() >= MAX_ACTIVE_TRACK_CHANGE_RANGES {
            return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                "HWPX 변경 추적 중첩 깊이가 한도({MAX_ACTIVE_TRACK_CHANGE_RANGES})를 초과했습니다."
            )));
        }
        let mark_id = attr(attrs, "id")
            .or_else(|| attr(attrs, "Id"))
            .unwrap_or_default()
            .into_owned();
        let tc_id = attr(attrs, "TcId")
            .or_else(|| attr(attrs, "tcId"))
            .unwrap_or_default()
            .into_owned();
        let fallback_kind = match tag {
            "hp:insertBegin" => Some(RichRevisionKind::Insert),
            "hp:deleteBegin" => Some(RichRevisionKind::Delete),
            _ => None,
        };
        if let Some(rev) = header.resolve_revision(&tc_id, fallback_kind) {
            self.saw_track_changes = true;
            self.active_revisions.push((mark_id, tc_id, rev));
        }
        Ok(())
    }

    pub(super) fn on_track_change_end(
        &mut self,
        attrs: &Attrs<'_>,
        header: &Header,
    ) -> Result<(), ConsorsOfficeError> {
        self.flush_run(header)?;
        let mark_id = attr(attrs, "id")
            .or_else(|| attr(attrs, "Id"))
            .unwrap_or_default();
        let tc_id = attr(attrs, "TcId")
            .or_else(|| attr(attrs, "tcId"))
            .unwrap_or_default();
        if !mark_id.is_empty() {
            if let Some(pos) = self
                .active_revisions
                .iter()
                .rposition(|(m, _, _)| m == mark_id.as_ref())
            {
                self.active_revisions.remove(pos);
                return Ok(());
            }
        }
        if !tc_id.is_empty() {
            if let Some(pos) = self
                .active_revisions
                .iter()
                .rposition(|(_, tc, _)| tc == tc_id.as_ref())
            {
                self.active_revisions.remove(pos);
                return Ok(());
            }
        }
        self.active_revisions.pop();
        Ok(())
    }

    /// Reads inline controls (`HYPERLINK`/`BOOKMARK`/`MEMO`/`CLICK_HERE`/coded fields, `hp:bookmark`,
    /// `hp:trackChangeBegin`/`End`, `hp:colPr`, `hp:pageHiding`).
    pub(super) fn on_ctrl(
        &mut self,
        events: &[XmlEvent<'_>],
        header: &Header,
    ) -> Result<(), ConsorsOfficeError> {
        let mut begin: Option<(String, String, String, Option<u32>)> = None;
        let mut param_slot: Option<&'static str> = None;
        let mut command = String::new();
        let mut direction = String::new();
        let mut memo_author = String::new();
        let mut memo_date = String::new();
        let mut memo_number: Option<u32> = None;
        let mut memo_lines: Vec<String> = Vec::new();
        let mut memo_total_bytes = 0usize;
        let mut in_memo_sublist = 0usize;
        let mut in_memo_p = false;
        let mut in_memo_t = false;
        let mut cur_memo_line = String::new();

        for event in events {
            if in_memo_sublist > 0 {
                match event {
                    XmlEvent::Start { name, .. } => {
                        if *name == "hp:subList" {
                            in_memo_sublist += 1;
                        } else if *name == "hp:p" {
                            in_memo_p = true;
                            cur_memo_line.clear();
                        } else if *name == "hp:t" && in_memo_p {
                            in_memo_t = true;
                        } else if *name == "hp:lineBreak" && in_memo_t {
                            let avail = MAX_NOTE_TEXT_BYTES.saturating_sub(memo_total_bytes);
                            push_bounded(&mut cur_memo_line, "\n", avail);
                        } else if *name == "hp:tab" && in_memo_t {
                            let avail = MAX_NOTE_TEXT_BYTES.saturating_sub(memo_total_bytes);
                            push_bounded(&mut cur_memo_line, "\t", avail);
                        }
                    }
                    XmlEvent::Text(text) if in_memo_t => {
                        let avail = MAX_NOTE_TEXT_BYTES.saturating_sub(memo_total_bytes);
                        push_bounded(&mut cur_memo_line, text, avail);
                    }
                    XmlEvent::End("hp:t") => in_memo_t = false,
                    XmlEvent::End("hp:p") => {
                        if in_memo_p {
                            let line = std::mem::take(&mut cur_memo_line);
                            if memo_lines.len() < MAX_MEMO_LINES
                                && memo_total_bytes < MAX_NOTE_TEXT_BYTES
                            {
                                let sep = usize::from(!memo_lines.is_empty());
                                let rem = MAX_NOTE_TEXT_BYTES
                                    .saturating_sub(memo_total_bytes.saturating_add(sep));
                                let kept = truncate_utf8(&line, rem);
                                memo_total_bytes = memo_total_bytes
                                    .saturating_add(sep)
                                    .saturating_add(kept.len());
                                memo_lines.push(kept);
                            }
                            in_memo_p = false;
                        }
                    }
                    XmlEvent::End("hp:subList") => {
                        in_memo_sublist = in_memo_sublist.saturating_sub(1);
                    }
                    _ => {}
                }
                continue;
            }
            match event {
                XmlEvent::Start {
                    name: name @ ("hp:trackChangeBegin" | "hp:insertBegin" | "hp:deleteBegin"),
                    attrs,
                } => {
                    self.on_track_change_begin(name, attrs, header)?;
                }
                XmlEvent::Start {
                    name: "hp:trackChangeEnd" | "hp:insertEnd" | "hp:deleteEnd",
                    attrs,
                } => {
                    self.on_track_change_end(attrs, header)?;
                }
                XmlEvent::Start {
                    name: "hp:bookmark",
                    attrs,
                } => {
                    self.flush_run(header)?;
                    if self.bookmark_count < MAX_BOOKMARKS {
                        if let Some(bm) =
                            attr(attrs, "name").as_deref().and_then(safe_bookmark_name)
                        {
                            self.bookmark_count += 1;
                            if let Some(top) = self.paras.last_mut() {
                                top.runs.push(RichRun {
                                    bookmark_start: Some(bm.clone()),
                                    bookmark_end: Some(bm),
                                    ..RichRun::default()
                                });
                            }
                        }
                    }
                }
                XmlEvent::Start {
                    name: "hp:fieldBegin",
                    attrs,
                } => {
                    let ft = attr(attrs, "type").unwrap_or_default().into_owned();
                    let canonical = if ft == "CLICKHERE" {
                        "CLICK_HERE".to_string()
                    } else {
                        ft
                    };
                    if matches!(
                        canonical.as_str(),
                        "HYPERLINK"
                            | "BOOKMARK"
                            | "DATE"
                            | "DOC_DATE"
                            | "CROSSREF"
                            | "FORMULA"
                            | "CLICK_HERE"
                            | "MEMO"
                    ) {
                        self.flush_run(header)?;
                        let id = attr(attrs, "id").unwrap_or_default().into_owned();
                        let name = attr(attrs, "name").unwrap_or_default().into_owned();
                        let field_id_num = attr(attrs, "fieldid")
                            .and_then(|v| v.trim().parse::<u32>().ok())
                            .filter(|&n| n > 0);
                        begin = Some((canonical, id, name, field_id_num));
                    }
                }
                XmlEvent::Start {
                    name: "hp:subList", ..
                } if begin.as_ref().is_some_and(|(ft, ..)| ft == "MEMO") => {
                    in_memo_sublist = 1;
                }
                XmlEvent::Start {
                    name: "hp:fieldEnd",
                    attrs,
                } => {
                    self.flush_run(header)?;
                    let end_ref = attr(attrs, "beginIDRef").unwrap_or_default();
                    let mut matched = false;
                    if !end_ref.is_empty() {
                        if self
                            .active_field_code
                            .as_ref()
                            .is_some_and(|(id, _)| id == end_ref.as_ref())
                        {
                            if let Some((_, code)) = self.active_field_code.take() {
                                if !self.field_code_emitted {
                                    if let Some(top) = self.paras.last_mut() {
                                        top.runs.push(RichRun {
                                            field_code: Some(code),
                                            comment_id: self
                                                .active_memos
                                                .last()
                                                .map(|(_, cid, _)| *cid),
                                            revision: self
                                                .active_revisions
                                                .last()
                                                .map(|(_, _, r)| r.clone()),
                                            ..RichRun::default()
                                        });
                                        if let Some(m) = self.active_memos.last_mut() {
                                            m.2 = true;
                                        }
                                    }
                                }
                                self.field_code_emitted = false;
                            }
                            matched = true;
                        } else if let Some(pos) = self
                            .active_memos
                            .iter()
                            .rposition(|(id, _, _)| id == end_ref.as_ref())
                        {
                            let (_, cid, emitted) = self.active_memos.remove(pos);
                            if !emitted {
                                if let Some(top) = self.paras.last_mut() {
                                    top.runs.push(RichRun {
                                        comment_id: Some(cid),
                                        ..RichRun::default()
                                    });
                                }
                            }
                            matched = true;
                        } else if let Some(pos) = self
                            .active_bookmarks
                            .iter()
                            .rposition(|(id, _)| id == end_ref.as_ref())
                        {
                            let (_, bm) = self.active_bookmarks.remove(pos);
                            if let Some(top) = self.paras.last_mut() {
                                if self.pending_bookmark_start.as_deref() == Some(bm.as_str()) {
                                    let start = self.pending_bookmark_start.take();
                                    top.runs.push(RichRun {
                                        bookmark_start: start,
                                        bookmark_end: Some(bm),
                                        ..RichRun::default()
                                    });
                                } else if let Some(last) =
                                    top.runs.last_mut().filter(|r| r.bookmark_end.is_none())
                                {
                                    last.bookmark_end = Some(bm);
                                } else {
                                    top.runs.push(RichRun {
                                        bookmark_end: Some(bm),
                                        ..RichRun::default()
                                    });
                                }
                            }
                            matched = true;
                        } else if self.link_id.as_deref() == Some(end_ref.as_ref()) {
                            self.link = None;
                            self.link_id = None;
                            matched = true;
                        }
                    }
                    if !matched && (end_ref.is_empty() || self.link_id.is_none()) {
                        self.link = None;
                        self.link_id = None;
                        if end_ref.is_empty() {
                            self.active_field_code = None;
                            self.field_code_emitted = false;
                        }
                    }
                }
                XmlEvent::Start {
                    name: "hp:stringParam" | "hp:integerParam",
                    attrs,
                } => {
                    let pname = attr(attrs, "name");
                    param_slot =
                        match (begin.as_ref().map(|(ft, ..)| ft.as_str()), pname.as_deref()) {
                            (Some("CLICK_HERE"), Some("Direction")) => Some("direction"),
                            (Some("CLICK_HERE"), _) => None,
                            (Some("MEMO"), Some("Author")) => Some("memo_author"),
                            (Some("MEMO"), Some("CreateDateTime" | "Date")) => Some("memo_date"),
                            (Some("MEMO"), Some("Number")) => Some("memo_number"),
                            (Some("MEMO"), Some("Memo")) => Some("command"),
                            (Some(_), Some("Command")) => Some("command"),
                            _ => None,
                        };
                }
                XmlEvent::Start {
                    name: "hp:colPr",
                    attrs,
                } => {
                    if let Some(c) =
                        attr(attrs, "colCount").and_then(|v| v.trim().parse::<u8>().ok())
                    {
                        self.current_columns = if c >= 2 {
                            let equal = attr(attrs, "sameSz").as_deref() != Some("0");
                            let gap_hwp = attr(attrs, "sameGap")
                                .and_then(|v| v.trim().parse::<u32>().ok())
                                .unwrap_or(0);
                            let gap_twips = u16::try_from(to_twips(gap_hwp)).unwrap_or(u16::MAX);
                            Some(RichColumns {
                                count: c.min(16),
                                equal,
                                gap_twips,
                            })
                        } else {
                            None
                        };
                        if self.tbl_depth == 0 {
                            if let Some(top) = self.paras.last_mut() {
                                top.columns = self.current_columns;
                            }
                        }
                    }
                }
                XmlEvent::Start {
                    name: "hp:pageHiding",
                    attrs,
                } if attr(attrs, "hideHeader").as_deref() == Some("1")
                    || attr(attrs, "hideFooter").as_deref() == Some("1") =>
                {
                    self.frame.first_page_different = true;
                }
                XmlEvent::Text(text) => match param_slot {
                    Some("command") => push_bounded(&mut command, text, MAX_FIELD_PARAM_BYTES),
                    Some("direction") => push_bounded(&mut direction, text, MAX_FIELD_PARAM_BYTES),
                    Some("memo_author") => push_bounded(&mut memo_author, text, MAX_AUTHOR_BYTES),
                    Some("memo_date") => push_bounded(&mut memo_date, text, MAX_DATE_BYTES),
                    Some("memo_number") => {
                        if let Ok(n) = text.trim().parse::<u32>() {
                            if n > 0 {
                                memo_number = Some(n);
                            }
                        }
                    }
                    _ => {}
                },
                XmlEvent::End("hp:stringParam" | "hp:integerParam") => param_slot = None,
                _ => {}
            }
        }
        if let Some((ft, id, name, field_id_num)) = begin {
            match ft.as_str() {
                "HYPERLINK" => {
                    self.link = link_from_command(&command);
                    self.link_id = (!id.is_empty()).then_some(id);
                }
                "BOOKMARK" => {
                    if self.bookmark_count < MAX_BOOKMARKS {
                        if let Some(bm) = safe_bookmark_name(&name) {
                            self.bookmark_count += 1;
                            if let Some(prev) = self.pending_bookmark_start.replace(bm.clone()) {
                                if let Some(top) = self.paras.last_mut() {
                                    top.runs.push(RichRun {
                                        bookmark_start: Some(prev),
                                        ..RichRun::default()
                                    });
                                }
                            }
                            self.active_bookmarks.push((id, bm));
                        }
                    }
                }
                "MEMO" => {
                    if self.active_memos.len() >= MAX_ACTIVE_COMMENT_RANGES {
                        return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                            "HWPX 메모 중첩 깊이가 한도({MAX_ACTIVE_COMMENT_RANGES})를 초과했습니다."
                        )));
                    }
                    if self.comments.len() >= MAX_COMMENTS_PER_DOCUMENT {
                        return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                            "HWPX 메모 수가 한도({MAX_COMMENTS_PER_DOCUMENT})를 초과했습니다."
                        )));
                    }
                    let cid = memo_number.or(field_id_num).unwrap_or_else(|| {
                        self.next_comment_id = self.next_comment_id.saturating_add(1).max(1);
                        self.next_comment_id
                    });
                    self.next_comment_id = self.next_comment_id.max(cid);
                    let body = if !memo_lines.is_empty() {
                        memo_lines.join("\n")
                    } else {
                        command
                    };
                    let body_bounded = truncate_utf8(&body, MAX_NOTE_TEXT_BYTES);
                    self.text_budget
                        .charge(body_bounded.len(), "HWPX 메모 본문")?;
                    if self.comment_ids_seen.insert(cid) {
                        self.comments.push(RichComment {
                            id: cid,
                            author: truncate_utf8(&memo_author, MAX_AUTHOR_BYTES),
                            date: truncate_utf8(&memo_date, MAX_DATE_BYTES),
                            text: body_bounded,
                        });
                    }
                    self.active_memos.push((id, cid, false));
                }
                "CLICK_HERE" => {
                    if let Some(code) = hwpx_field_code_from_begin("CLICK_HERE", &direction) {
                        self.active_field_code = Some((id, code));
                        self.field_code_emitted = false;
                    }
                }
                other => {
                    if let Some(code) = hwpx_field_code_from_begin(other, &command) {
                        self.active_field_code = Some((id, code));
                        self.field_code_emitted = false;
                    }
                }
            }
        }
        Ok(())
    }
}

pub(super) fn link_from_command(command: &str) -> Option<String> {
    let command = command.trim();
    let quoted = command
        .strip_prefix("HYPERLINK")
        .map(str::trim_start)
        .and_then(|rest| rest.strip_prefix('"'))
        .and_then(|rest| rest.strip_suffix('"'));
    let address = quoted.map_or_else(|| strip_link_flags(command), str::to_string);
    safe_link_target(&address).map(str::to_string)
}

fn strip_link_flags(command: &str) -> String {
    let flags = command.strip_suffix(';').and_then(|rest| {
        let mut parts = rest.rsplitn(4, ';');
        let numbers = [parts.next()?, parts.next()?, parts.next()?];
        let address = parts.next()?;
        numbers
            .iter()
            .all(|n| !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit()))
            .then_some(address)
    });
    let Some(address) = flags else {
        return command.to_string();
    };
    let mut out = String::with_capacity(address.len());
    let mut chars = address.chars();
    while let Some(c) = chars.next() {
        out.push(if c == '\\' {
            chars.next().unwrap_or(c)
        } else {
            c
        });
    }
    out
}
