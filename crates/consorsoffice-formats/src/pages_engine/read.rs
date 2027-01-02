//! `pgx2`-backed `.pages` reader producing `(RichDocument, Vec<String>)`.
//!
//! Decodes modern IWA archives, encrypted `.iwpv2` archives (with open password), and legacy
//! Pages `'09` archives (auto-migrated through `pgx2-legacy09`) under PD-262 security budgets.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::rc::Rc;

use pgx2_model::{
    decode_section_background_color, decode_section_first_page_hides_header_footer,
    MSG_ANNOTATION_AUTHOR, MSG_CHANGE, MSG_COLUMN_STYLE, MSG_COMMENT, MSG_COMMENT_STORAGE,
    MSG_DRAWABLE_ATTACHMENT, MSG_EQUATION_ARCHIVE, MSG_FLOATING_DRAWABLES, MSG_FOOTNOTE_ATTACHMENT,
    MSG_HEADER_FOOTER_FRAGMENT, MSG_HYPERLINK_FIELD, MSG_IMAGE, MSG_LIST_STYLE, MSG_SECTION,
    MSG_SHAPE_INFO, MSG_STORAGE, MSG_TABLE_INFO, MSG_TP_DOCUMENT, MSG_TP_SETTINGS,
};
use pgx2_wire::{ArchiveObject, ObjectId, RawMessage};

use crate::decode_budget::DecodeBudget;
use crate::fast_map::{FastU64Map, FastU64Set};
use crate::pdf_text_wrap::wrap_spans;
use crate::{
    frame_paragraph, safe_link_target, ConsorsOfficeError, RichAlignment, RichBlock, RichColumns,
    RichDocument, RichField, RichLineSpacing, RichListKind, RichListNumber, RichPageFrame,
    RichParagraph, RichRun, RichScript, RichTable, MAX_PAGE_FRAME_PARAGRAPHS,
};

use super::read_media::{
    drawable_origin, image_equation_text, indexed_template_storages, is_image_equation,
    read_chart_blocks, read_page_setup, standalone_equation_text, PageImage, PageImages,
    PageSetupResult, CROPPED, MSG_CHART_ARCHIVE_LEGACY, MSG_CHART_LEGACY,
};
use super::read_style::{
    alignment_of, heading_level, list_number, note_label, push_clean, styled_run, DocumentSettings,
    Fmt, TWIPS_PER_POINT,
};
use super::read_table::{read_table, TableBudget, TableOutcome};
use super::wire_ext::{
    msg_opt_string, msg_ref, msg_repeated_varints, msg_sub, msg_subs, msg_text, AttrTable,
    ObjectIndex,
};
use super::{consorsoffice_pgx2_budget, open_pages_package};

const MAX_PARAGRAPHS: usize = 200_000;
const MAX_RUNS: usize = 1_000_000;
const MAX_CONVERTED_TEXT_BYTES: usize = 64 * 1024 * 1024;
const MAX_STYLE_CHAIN: usize = 16;
const MAX_FMT_CACHE: usize = 65_536;
const MAX_LIST_LEVEL: u64 = 8;
const MAX_MARK_ENTRIES: usize = 50_000;
const MAX_COMMENTS: usize = 50_000;
const MAX_FLOATING: usize = 100_000;
const MAX_COLUMNS: u64 = 16;
const DEFAULT_FONT_SIZE_PT: f32 = 12.0;
const DEFAULT_LINE_HEIGHT_FACTOR: f32 = 1.2;
const MIN_WRAP_WIDTH_PT: f32 = 36.0;
const MIN_BODY_HEIGHT_PT: f32 = 72.0;

const FOOTNOTE_MARK_CHAR: char = '\u{E}';
const PAGE_BREAK: char = '\u{C}';
const SECTION_BREAK: char = '\u{4}';

const MSG_FOOTNOTE: u32 = 2012;
const MSG_COMMENT_INFO: u32 = 2014;
const MSG_PLACEHOLDER_FIELD: u32 = 2031;
const MSG_COMMENT_FIELD: u32 = 2033;
const MSG_DATE_FIELD: u32 = 2034;
const MSG_BOOKMARK: u32 = 2035;
const MSG_MERGE_FIELD: u32 = 2036;
const MSG_RUBY_FIELD: u32 = 2042;
const MSG_NUMBER_ATTACHMENT: u32 = 2043;
const MSG_DEPRECATED_AUTHOR: u32 = 2061;
const MSG_CHANGE_SESSION: u32 = 2062;
const MSG_TOC: u32 = 2240;
const MSG_SHAPE: u32 = 3004;
const MSG_MOVIE: u32 = 3007;
const MSG_GROUP: u32 = 3008;
const MSG_CONNECTION_LINE: u32 = 3009;
const MSG_COMMENT_TEXT_V2: u32 = 3059;
const MSG_CHART: u32 = 5021;

const UNSAFE_LINK: &str = "허용되지 않는 형식의 하이퍼링크 주소(글자만 가져옴)";
const UNREADABLE_COMMENT: &str = "읽을 수 없는 댓글";
const DATE_FIELD: &str = "날짜·시각 필드(저장된 글자만 가져옴)";
const BOOKMARK: &str = "책갈피";
const CHANGE: &str = "변경 추적";
const OTHER_FIELD: &str = "글 속 필드(자리표시자·병합·루비)";
const NESTED_COMMENT: &str = "도형·각주·머리말·꼬리말 안의 댓글";
const NESTED_FOOTNOTE: &str = "도형·각주·머리말·꼬리말 안의 각주";
const UNKNOWN_LIST_FORMAT: &str = "알 수 없는 목록 번호 형식(1. 형식으로 가져옴)";
const PAGE_BREAKS: &str = "쪽·단 나누기";
const SECTION_BREAKS: &str = "구역 나누기";
const EMPTY_SHAPE: &str = "글이 없는 도형";
const NESTED_UNSUPPORTED: &str = "도형·각주·머리말·꼬리말 안의 표·도형";
const PAGE_LAYOUT_NOTE: &str =
    "쪽 배치 문서입니다. 본문 대신 쪽 위의 글상자·그림·표를 쪽 순서와 위·왼쪽 위치 순서로 가져왔습니다.";

const FOOTNOTE_HEADING: &str = "각주";
const ENDNOTE_HEADING: &str = "미주";
const COMMENT_HEADING: &str = "댓글";
const CHANGE_HEADING: &str = "변경 추적";
const HEADER_HEADING: &str = "머리말";
const FOOTER_HEADING: &str = "꼬리말";
const APPENDIX_HEADING_LEVEL: u8 = 2;

const fn ends_paragraph(c: char) -> bool {
    matches!(c, '\n' | '\r' | '\u{c}' | '\u{4}' | '\u{5}')
}

fn corrupt(detail: &str) -> ConsorsOfficeError {
    ConsorsOfficeError::CorruptedContainer(format!("Pages 문서: {detail}"))
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Flow {
    Body,
    Nested,
}

#[derive(Debug, Clone, Copy)]
struct FootnoteMark {
    index: u64,
    id: u64,
    number: usize,
}

#[derive(Default)]
struct LineContent {
    runs: Vec<RichRun>,
    attachments: Vec<u64>,
}

#[derive(Clone)]
struct NestedRead {
    blocks: Vec<RichBlock>,
    paragraphs: usize,
    runs: usize,
    text_bytes: usize,
    skipped: Vec<(String, usize)>,
}

struct StorageTables {
    para_styles: AttrTable,
    char_styles: AttrTable,
    list_styles: AttrTable,
    list_levels: AttrTable,
    layout_styles: AttrTable,
    attachments: AttrTable,
    links: AttrTable,
    deleted_ranges: Vec<(u64, u64)>,
    footnote_marks: Vec<FootnoteMark>,
}

impl StorageTables {
    fn parse(
        st: &RawMessage,
        footnote_marks: Vec<FootnoteMark>,
        links: AttrTable,
        deleted_ranges: Vec<(u64, u64)>,
    ) -> Result<Self, ConsorsOfficeError> {
        Ok(Self {
            footnote_marks,
            links,
            deleted_ranges,
            para_styles: AttrTable::parse_refs(st, 5)?,
            list_levels: AttrTable::parse_values(st, 6)?,
            list_styles: AttrTable::parse_refs(st, 7)?,
            char_styles: AttrTable::parse_refs(st, 8)?,
            attachments: AttrTable::parse_refs(st, 9)?,
            layout_styles: AttrTable::parse_refs(st, 12)?,
        })
    }
}

#[derive(Debug, Clone)]
struct SectionInfo {
    inherits_header_footer: bool,
    first_page_different: bool,
    even_odd_different: bool,
    hides_first_page: bool,
    first_tpl: Option<u64>,
    even_tpl: Option<u64>,
    odd_tpl: Option<u64>,
    background_color: Option<u32>,
}

struct Reader<'a> {
    objects: &'a ObjectIndex<'a>,
    all_btree: BTreeMap<ObjectId, &'a ArchiveObject>,
    skipped: BTreeMap<String, usize>,
    paragraphs: usize,
    runs: usize,
    tables: TableBudget,
    fmt_cache: FastU64Map<Rc<Fmt>>,
    nested_reads: HashMap<(u64, bool), NestedRead>,
    images: PageImages<'a>,
    quiet: bool,
    settings: DocumentSettings,
    text_budget: DecodeBudget,
    body_width_pt: f32,
    body_height_pt: f32,
}

fn object_kind(type_id: u32) -> &'static str {
    match type_id {
        MSG_IMAGE => "그림",
        MSG_SHAPE | MSG_SHAPE_INFO => "도형",
        MSG_MOVIE => "동영상·오디오",
        MSG_GROUP => "개체 그룹",
        MSG_CONNECTION_LINE => "선·연결선",
        MSG_CHART | MSG_CHART_LEGACY | MSG_CHART_ARCHIVE_LEGACY => "차트",
        MSG_EQUATION_ARCHIVE => "방정식",
        MSG_TOC => "목차",
        MSG_TABLE_INFO => "표",
        _ => "그림·도형 등 개체",
    }
}

const fn is_footnote(type_id: u32) -> bool {
    type_id == MSG_FOOTNOTE || type_id == MSG_FOOTNOTE_ATTACHMENT
}

const fn is_comment_anchor(type_id: u32) -> bool {
    matches!(
        type_id,
        MSG_COMMENT_FIELD | MSG_COMMENT_STORAGE | MSG_COMMENT_INFO
    )
}

fn is_in_ranges(ranges: &[(u64, u64)], idx: u64) -> bool {
    let pos = ranges.partition_point(|&(s, _)| s <= idx);
    pos.checked_sub(1).is_some_and(|k| idx < ranges[k].1)
}

fn table_objects(st: &RawMessage, field: u32) -> Result<Vec<(u64, u64)>, ConsorsOfficeError> {
    let Some(tbl) = msg_sub(st, field).ok().flatten() else {
        return Ok(Vec::new());
    };
    let Ok(entries) = msg_subs(&tbl, 1) else {
        return Ok(Vec::new());
    };
    let mut out = Vec::new();
    for e in entries {
        if out.len() >= MAX_MARK_ENTRIES {
            return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                "Pages 표식 테이블 항목 수 한도 초과".to_string(),
            ));
        }
        if let (Some(idx), Some(obj)) = (e.get_varint(1), msg_ref(&e, 2)) {
            out.push((idx, obj));
        }
    }
    Ok(out)
}

fn parse_change_table(
    st: &RawMessage,
    field: u32,
) -> Result<Vec<(u64, Option<u64>)>, ConsorsOfficeError> {
    let Some(tbl) = msg_sub(st, field)? else {
        return Ok(Vec::new());
    };
    let mut entries = Vec::new();
    for e in msg_subs(&tbl, 1)? {
        if entries.len() >= MAX_MARK_ENTRIES {
            return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                "Pages 변경 추적 표 항목 수 한도 초과".to_string(),
            ));
        }
        if let Some(idx) = e.get_varint(1) {
            entries.push((idx, msg_ref(&e, 2)));
        }
    }
    entries.sort_by_key(|(idx, _)| *idx);
    Ok(entries)
}

fn line_height_pt(size_pt: f32, spacing: Option<RichLineSpacing>) -> f32 {
    let single = size_pt * DEFAULT_LINE_HEIGHT_FACTOR;
    let pt = |twips: u16| f32::from(twips) / TWIPS_PER_POINT;
    let height = match spacing {
        None => single,
        Some(RichLineSpacing::Multiple(pct)) => (f32::from(pct) / 100.0) * single,
        Some(RichLineSpacing::AtLeast(twips)) => single.max(pt(twips)),
        Some(RichLineSpacing::Exact(twips)) => pt(twips),
        Some(RichLineSpacing::Between(twips)) => single + pt(twips),
    };
    height.max(1.0)
}

fn build_u16_byte_map(text: &str) -> Vec<usize> {
    let mut map = Vec::with_capacity(text.len().saturating_add(1));
    for (byte_idx, ch) in text.char_indices() {
        map.push(byte_idx);
        if ch.len_utf16() == 2 {
            map.push(byte_idx);
        }
    }
    map.push(text.len());
    map
}

fn paragraph_end_u16_scan(text: &str, start_u16: u64) -> u64 {
    let mut u16_pos = 0u64;
    for ch in text.chars() {
        if u16_pos >= start_u16 && ends_paragraph(ch) {
            return u16_pos;
        }
        u16_pos += ch.len_utf16() as u64;
    }
    u16_pos
}

fn paragraph_end_u16_mapped(text: &str, u16_map: &[usize], start_u16: u64) -> u64 {
    let total_u16 = u16_map.len().saturating_sub(1) as u64;
    if start_u16 >= total_u16 {
        return total_u16;
    }
    let mut u16_pos = start_u16;
    let mut byte_idx = u16_map[start_u16 as usize];
    while byte_idx > 0 && !text.is_char_boundary(byte_idx) {
        byte_idx -= 1;
    }
    for ch in text[byte_idx..].chars() {
        if ends_paragraph(ch) {
            break;
        }
        u16_pos += ch.len_utf16() as u64;
    }
    u16_pos.min(total_u16)
}

fn slice_utf16<'a>(text: &'a str, u16_map: &[usize], start: u64, end: u64) -> &'a str {
    let max_idx = u16_map.len().saturating_sub(1);
    let s = usize::try_from(start).unwrap_or(max_idx).min(max_idx);
    let e = usize::try_from(end).unwrap_or(max_idx).min(max_idx);
    if s >= e {
        return "";
    }
    let mut bs = u16_map[s];
    while bs < text.len() && !text.is_char_boundary(bs) {
        bs += 1;
    }
    let mut be = u16_map[e];
    while be < text.len() && !text.is_char_boundary(be) {
        be += 1;
    }
    if bs >= be {
        ""
    } else {
        &text[bs..be]
    }
}

fn clean_excerpt(raw: &str) -> String {
    super::read_media::collapse_inline_whitespace(raw, |ch| {
        ch == '\u{FFFC}' || ch == FOOTNOTE_MARK_CHAR
    })
}

fn non_empty(block: &RichBlock) -> bool {
    match block {
        RichBlock::Paragraph(p) => !p.plain_text().trim().is_empty(),
        _ => true,
    }
}

fn frame_copies(mut blocks: Vec<RichBlock>) -> Vec<RichBlock> {
    for block in &mut blocks {
        if let RichBlock::Paragraph(p) = block {
            p.frame_copy = Some(p.plain_text());
        }
    }
    blocks
}

fn appendix_heading(text: &str) -> RichBlock {
    RichBlock::Paragraph(Box::new(RichParagraph {
        runs: vec![RichRun::plain(text)],
        heading_level: APPENDIX_HEADING_LEVEL,
        ..RichParagraph::default()
    }))
}

fn same_appendix_block(a: &RichBlock, b: &RichBlock) -> bool {
    match (a, b) {
        (RichBlock::Paragraph(pa), RichBlock::Paragraph(pb)) => pa.runs == pb.runs,
        _ => a == b,
    }
}

fn column_gap_twips(body_width_twips: f32, fraction: Option<f32>) -> u16 {
    match fraction {
        Some(f) if f.is_finite() && f > 0.0 && f < 1.0 => (f * body_width_twips)
            .round()
            .clamp(0.0, f32::from(u16::MAX))
            as u16,
        _ => 0,
    }
}

fn order_key(origin: Option<(f32, f32)>) -> (u8, i64, i64) {
    origin.map_or((1, 0, 0), |(x, y)| {
        (0, (y * 4.0).round() as i64, (x * 4.0).round() as i64)
    })
}

impl<'a> Reader<'a> {
    fn skip_many(&mut self, kind: impl Into<String>, count: usize) {
        if !self.quiet {
            self.report_many(kind, count);
        }
    }

    fn report_many(&mut self, kind: impl Into<String>, count: usize) {
        if count > 0 {
            *self.skipped.entry(kind.into()).or_default() += count;
        }
    }

    fn skip(&mut self, kind: impl Into<String>) {
        self.skip_many(kind, 1);
    }

    fn storage_msg(&self, id: u64) -> Option<&'a RawMessage> {
        self.objects
            .get_typed(id, MSG_STORAGE)
            .and_then(|o| o.primary_message())
    }

    fn style_fmt(&mut self, id: u64) -> Rc<Fmt> {
        if let Some(f) = self.fmt_cache.get(&id) {
            return Rc::clone(f);
        }
        let chain = self.objects.chain(id, MAX_STYLE_CHAIN, |o| {
            let m = o.primary_message()?;
            let header = msg_sub(m, 1).ok().flatten()?;
            msg_ref(&header, 3)
        });
        let mut out = Fmt::default();
        for sid in chain {
            if let Some(obj) = self.objects.get(sid) {
                out.merge_object(obj);
            }
        }
        let out = Rc::new(out);
        if self.fmt_cache.len() < MAX_FMT_CACHE {
            self.fmt_cache.insert(id, Rc::clone(&out));
        }
        out
    }

    fn list_kind(&self, list_style: u64, level: u64) -> Option<RichListKind> {
        let m = self
            .objects
            .get_typed(list_style, MSG_LIST_STYLE)?
            .primary_message()?;
        let types = msg_repeated_varints(m, 11);
        let at = usize::try_from(level)
            .ok()?
            .min(types.len().checked_sub(1)?);
        match types.get(at)? {
            1 | 2 => Some(RichListKind::Bullet),
            3 => Some(RichListKind::Ordered),
            _ => None,
        }
    }

    fn list_number_of(&mut self, list_style: u64, level: u64) -> Option<RichListNumber> {
        let m = self
            .objects
            .get_typed(list_style, MSG_LIST_STYLE)?
            .primary_message()?;
        let formats = msg_repeated_varints(m, 15);
        if formats.is_empty() {
            return None;
        }
        let at = usize::try_from(level)
            .ok()?
            .min(formats.len().checked_sub(1)?);
        let code = *formats.get(at)?;
        match list_number(code) {
            Some(n) => {
                if n.format == crate::RichNumberFormat::Decimal
                    && n.enclosure == crate::RichNumberEnclosure::Dot
                {
                    None
                } else {
                    Some(n)
                }
            }
            None => {
                self.skip(UNKNOWN_LIST_FORMAT);
                None
            }
        }
    }

    fn resolve_columns(&self, style_id: u64) -> Option<RichColumns> {
        let chain = self.objects.chain(style_id, MAX_STYLE_CHAIN, |o| {
            let m = o.primary_message()?;
            let hdr = msg_sub(m, 1).ok().flatten()?;
            msg_ref(&hdr, 3)
        });
        let body_twips = self.body_width_pt * TWIPS_PER_POINT;
        for sid in chain {
            let Some(m) = self
                .objects
                .get_typed(sid, MSG_COLUMN_STYLE)
                .and_then(|o| o.primary_message())
            else {
                continue;
            };
            let Ok(Some(props)) = msg_sub(m, 11) else {
                continue;
            };
            if props.get_varint(6) == Some(1) {
                return None;
            }
            let Ok(Some(cols)) = msg_sub(&props, 7) else {
                continue;
            };
            if let Ok(Some(eq)) = msg_sub(&cols, 1) {
                let count = eq.get_varint(1).unwrap_or(1);
                if (2..=MAX_COLUMNS).contains(&count) {
                    return Some(RichColumns {
                        count: count as u8,
                        equal: true,
                        gap_twips: column_gap_twips(body_twips, eq.get_f32(2)),
                    });
                }
                return None;
            }
            if let Ok(Some(uneq)) = msg_sub(&cols, 2) {
                let following = msg_subs(&uneq, 2).unwrap_or_default();
                let count = (following.len() as u64).saturating_add(1);
                if (2..=MAX_COLUMNS).contains(&count) {
                    let gap = following.first().and_then(|f| f.get_f32(1));
                    return Some(RichColumns {
                        count: count as u8,
                        equal: false,
                        gap_twips: column_gap_twips(body_twips, gap),
                    });
                }
                return None;
            }
        }
        None
    }

    fn link_url(&mut self, id: u64) -> Option<String> {
        let m = self
            .objects
            .get_typed(id, MSG_HYPERLINK_FIELD)?
            .primary_message()?;
        let raw = msg_opt_string(m, 2)?;
        if raw.len() > 4096 {
            self.skip(UNSAFE_LINK);
            return None;
        }
        match safe_link_target(&raw) {
            Some(url) if !url.starts_with('#') => Some(url.to_string()),
            _ => {
                self.skip(UNSAFE_LINK);
                None
            }
        }
    }

    fn link_table(&mut self, st: &RawMessage) -> Result<AttrTable, ConsorsOfficeError> {
        let mut entries: Vec<(u64, Option<u64>)> = Vec::new();
        for field in [11u32, 19] {
            let Some(tbl) = msg_sub(st, field).ok().flatten() else {
                continue;
            };
            let Ok(rows) = msg_subs(&tbl, 1) else {
                continue;
            };
            for row in rows {
                if entries.len() >= MAX_MARK_ENTRIES {
                    return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                        "Pages 하이퍼링크 표 항목 수 한도 초과".to_string(),
                    ));
                }
                let Some(idx) = row.get_varint(1) else {
                    continue;
                };
                match msg_ref(&row, 2) {
                    Some(oid) if self.objects.get_typed(oid, MSG_HYPERLINK_FIELD).is_some() => {
                        entries.push((idx, Some(oid)));
                    }
                    None => entries.push((idx, None)),
                    _ => {}
                }
            }
        }
        Ok(AttrTable::from_entries(entries))
    }

    fn change_kind(&self, id: u64) -> Option<u64> {
        self.objects
            .get_typed(id, MSG_CHANGE)?
            .primary_message()?
            .get_varint(1)
    }

    fn read_change_record(&self, change_id: u64) -> Option<(u64, Option<String>)> {
        let m = self
            .objects
            .get_typed(change_id, MSG_CHANGE)?
            .primary_message()?;
        let kind = m.get_varint(1)?;
        let author = msg_ref(m, 2)
            .and_then(|sid| self.objects.get_typed(sid, MSG_CHANGE_SESSION))
            .and_then(|so| so.primary_message())
            .and_then(|sm| msg_ref(sm, 2))
            .and_then(|aid| self.objects.get(aid))
            .filter(|ao| {
                matches!(
                    ao.primary_type(),
                    Some(MSG_ANNOTATION_AUTHOR | MSG_DEPRECATED_AUTHOR)
                )
            })
            .and_then(|ao| ao.primary_message())
            .and_then(|am| msg_opt_string(am, 1))
            .map(|n| n.trim().to_string())
            .filter(|n| !n.is_empty());
        Some((kind, author))
    }

    fn deleted_ranges(
        &self,
        st: &RawMessage,
        text: &str,
    ) -> Result<Vec<(u64, u64)>, ConsorsOfficeError> {
        let _ = parse_change_table(st, 21)?;
        let entries = parse_change_table(st, 22)?;
        if entries.is_empty() {
            return Ok(Vec::new());
        }
        let mut raw_ranges: Vec<(u64, u64)> = Vec::new();
        for (idx, &(start, maybe_id)) in entries.iter().enumerate() {
            let Some(chg_id) = maybe_id else {
                continue;
            };
            if self.change_kind(chg_id) != Some(2) {
                continue;
            }
            let end = if idx + 1 < entries.len() {
                entries[idx + 1].0
            } else {
                paragraph_end_u16_scan(text, start)
            };
            if end > start {
                raw_ranges.push((start, end));
            }
        }
        raw_ranges.sort_unstable_by_key(|&(start, _)| start);
        let mut merged: Vec<(u64, u64)> = Vec::with_capacity(raw_ranges.len());
        for (start, end) in raw_ranges {
            if let Some(last) = merged.last_mut() {
                if start <= last.1 {
                    last.1 = last.1.max(end);
                    continue;
                }
            }
            merged.push((start, end));
        }
        Ok(merged)
    }

    fn tracked_change_blocks(
        &mut self,
        body: &RawMessage,
    ) -> Result<Vec<RichBlock>, ConsorsOfficeError> {
        let ins_entries = parse_change_table(body, 21)?;
        let del_entries = parse_change_table(body, 22)?;
        if ins_entries.is_empty() && del_entries.is_empty() {
            return Ok(Vec::new());
        }
        let text = msg_text(body, 3)?;
        let u16_map = build_u16_byte_map(&text);
        let mut spans: Vec<(u64, u8, u64, u64, Option<String>)> = Vec::new();
        for (order, entries) in [(0u8, &ins_entries), (1u8, &del_entries)] {
            for (idx, &(start, maybe_id)) in entries.iter().enumerate() {
                let Some(chg_id) = maybe_id else {
                    continue;
                };
                let Some((kind, author)) = self.read_change_record(chg_id) else {
                    continue;
                };
                if !matches!(kind, 1 | 2) {
                    continue;
                }
                let end = if idx + 1 < entries.len() {
                    entries[idx + 1].0
                } else {
                    paragraph_end_u16_mapped(&text, &u16_map, start)
                };
                if end > start {
                    spans.push((start, order, end, kind, author));
                }
            }
        }
        spans.sort_by_key(|s| (s.0, s.1));
        let mut out = Vec::new();
        for (start, _, end, kind, author) in spans {
            let excerpt = clean_excerpt(slice_utf16(&text, &u16_map, start, end));
            if excerpt.is_empty() {
                continue;
            }
            let tag = if kind == 1 { "삽입" } else { "삭제" };
            let line = match author {
                Some(a) => format!("[{tag} · {a}] {excerpt}"),
                None => format!("[{tag}] {excerpt}"),
            };
            self.text_budget.charge(line.len(), "Pages 변경 추적")?;
            out.push(RichBlock::Paragraph(Box::new(RichParagraph {
                runs: vec![RichRun::plain(line)],
                ..RichParagraph::default()
            })));
        }
        Ok(out)
    }

    fn note_marks(&mut self, st: &RawMessage, flow: Flow) -> Result<(), ConsorsOfficeError> {
        let mut seen = FastU64Set::default();
        for field in [11u32, 15, 16, 19, 21, 22, 23] {
            for (_, id) in table_objects(st, field)? {
                if !seen.insert(id) {
                    continue;
                }
                let Some(obj) = self.objects.get(id) else {
                    continue;
                };
                let Some(tid) = obj.primary_type() else {
                    continue;
                };
                match tid {
                    MSG_HYPERLINK_FIELD => {}
                    t if is_footnote(t) => {
                        if flow == Flow::Nested {
                            self.skip(NESTED_FOOTNOTE);
                        }
                    }
                    t if is_comment_anchor(t) => {
                        if flow == Flow::Nested {
                            self.skip(NESTED_COMMENT);
                        }
                    }
                    MSG_DATE_FIELD => self.skip(DATE_FIELD),
                    MSG_BOOKMARK => self.skip(BOOKMARK),
                    MSG_CHANGE => {
                        let known_kind = matches!(self.change_kind(id), Some(1..=4));
                        if flow == Flow::Nested || !known_kind {
                            self.skip(CHANGE);
                        }
                    }
                    MSG_PLACEHOLDER_FIELD | MSG_MERGE_FIELD | MSG_RUBY_FIELD => {
                        self.skip(OTHER_FIELD);
                    }
                    other => self.skip(format!("글 속 표시(형식 {other})")),
                }
            }
        }
        Ok(())
    }

    fn number_footnotes_per_page(
        &mut self,
        st: &RawMessage,
        marks: &[(u64, u64)],
    ) -> Result<Vec<FootnoteMark>, ConsorsOfficeError> {
        let text = msg_text(st, 3)?;
        let para_styles = AttrTable::parse_refs(st, 5)?;
        let char_styles = AttrTable::parse_refs(st, 8)?;
        let layout_styles = AttrTable::parse_refs(st, 12)?;

        let mut out = Vec::with_capacity(marks.len());
        let mut mark_cursor = 0usize;
        let mut current_page = 0usize;
        let mut mark_page_seen: Option<usize> = None;
        let mut number = 0usize;
        let mut used_height_pt = 0.0f32;
        let mut u16_pos = 0u64;
        let mut byte_offset = 0usize;

        let mut emit_until = |limit_u16: u64, page: usize| {
            while mark_cursor < marks.len() && marks[mark_cursor].0 < limit_u16 {
                if mark_page_seen != Some(page) {
                    mark_page_seen = Some(page);
                    number = 0;
                }
                number += 1;
                let (index, id) = marks[mark_cursor];
                out.push(FootnoteMark { index, id, number });
                mark_cursor += 1;
            }
        };

        for line in text.split(ends_paragraph) {
            let term = text[byte_offset + line.len()..].chars().next();
            byte_offset += line.len() + term.map_or(0, char::len_utf8);

            let para_start = u16_pos;
            let pfmt = para_styles.at(para_start).map(|id| self.style_fmt(id));
            let cfmt = char_styles.at(para_start).map(|id| self.style_fmt(id));
            let cols = layout_styles
                .at(para_start)
                .and_then(|id| self.resolve_columns(id));
            let col_count = cols.map_or(1u32, |c| u32::from(c.count.max(1)));
            let gap_pt = cols.map_or(0.0f32, |c| f32::from(c.gap_twips) / TWIPS_PER_POINT);
            let indent_pt = pfmt
                .as_ref()
                .and_then(|f| f.left_indent_twips)
                .map_or(0.0f32, |tw| tw as f32 / TWIPS_PER_POINT);
            let col_width_pt = ((self.body_width_pt
                - gap_pt * (col_count.saturating_sub(1) as f32))
                / (col_count as f32)
                - indent_pt)
                .max(MIN_WRAP_WIDTH_PT);

            let size_pt = cfmt
                .as_ref()
                .and_then(|f| f.size_half_pt)
                .or_else(|| pfmt.as_ref().and_then(|f| f.size_half_pt))
                .map_or(DEFAULT_FONT_SIZE_PT, |hp| f32::from(hp) * 0.5);
            let line_h_pt = line_height_pt(size_pt, pfmt.as_ref().and_then(|f| f.line_spacing));
            let page_cap_pt = self.body_height_pt.max(MIN_BODY_HEIGHT_PT) * (col_count as f32);
            let max_units = ((col_width_pt / size_pt) * 1000.0).round().max(1000.0) as u32;

            let spans = wrap_spans(line, max_units);
            let mut chars = line.char_indices().peekable();
            let mut cur_u16 = para_start;

            for (span_idx, _) in spans.iter().enumerate() {
                if used_height_pt + line_h_pt > page_cap_pt && used_height_pt > 0.0 {
                    current_page += 1;
                    used_height_pt = line_h_pt;
                } else {
                    used_height_pt += line_h_pt;
                }
                let boundary_byte = spans
                    .get(span_idx + 1)
                    .map_or(line.len(), |next| next.start);
                while let Some(&(_, ch)) = chars.peek().filter(|&&(b, _)| b < boundary_byte) {
                    cur_u16 += ch.len_utf16() as u64;
                    chars.next();
                }
                emit_until(cur_u16, current_page);
            }
            for (_, ch) in chars {
                cur_u16 += ch.len_utf16() as u64;
            }
            let next_para_start = cur_u16.saturating_add(u64::from(term.is_some()));
            emit_until(next_para_start, current_page);
            u16_pos = next_para_start;

            if matches!(term, Some(PAGE_BREAK | SECTION_BREAK)) {
                current_page += 1;
                used_height_pt = 0.0;
            }
        }
        emit_until(u64::MAX, current_page);
        Ok(out)
    }

    fn footnote_marks(
        &mut self,
        st: &RawMessage,
        deleted_ranges: &[(u64, u64)],
    ) -> Result<Vec<FootnoteMark>, ConsorsOfficeError> {
        let mut marks: Vec<(u64, u64)> = Vec::new();
        for field in [11u32, 16] {
            for (idx, id) in table_objects(st, field)? {
                if is_in_ranges(deleted_ranges, idx) {
                    continue;
                }
                if self
                    .objects
                    .get(id)
                    .and_then(|o| o.primary_type())
                    .is_some_and(is_footnote)
                {
                    if marks.len() >= MAX_MARK_ENTRIES {
                        return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                            "Pages 각주 표식 수 한도 초과".to_string(),
                        ));
                    }
                    marks.push((idx, id));
                }
            }
        }
        marks.sort_unstable_by_key(|(i, _)| *i);
        marks.dedup_by_key(|(i, _)| *i);
        if marks.is_empty() {
            return Ok(Vec::new());
        }
        if self.settings.notes.numbering == 1 {
            return self.number_footnotes_per_page(st, &marks);
        }
        let restart_at_sections = self.settings.notes.numbering == 2;
        let mut sections: Vec<u64> = if restart_at_sections {
            table_objects(st, 17)?.into_iter().map(|(i, _)| i).collect()
        } else {
            Vec::new()
        };
        sections.sort_unstable();
        let mut out = Vec::with_capacity(marks.len());
        let (mut number, mut section) = (0usize, 0usize);
        for (index, id) in marks {
            let current = sections.partition_point(|s| *s <= index);
            if current != section {
                section = current;
                number = 0;
            }
            number += 1;
            out.push(FootnoteMark { index, id, number });
        }
        Ok(out)
    }

    fn comment_texts(&mut self, body: &RawMessage) -> Result<Vec<String>, ConsorsOfficeError> {
        let mut anchor_ids: Vec<(u64, u64)> = Vec::new();
        for field in [11u32, 19, 23] {
            for (idx, id) in table_objects(body, field)? {
                if self
                    .objects
                    .get(id)
                    .and_then(|o| o.primary_type())
                    .is_some_and(is_comment_anchor)
                {
                    anchor_ids.push((idx, id));
                }
            }
        }
        anchor_ids.sort_unstable_by_key(|(i, _)| *i);
        let mut seen_anchors = FastU64Set::default();
        let mut cache: FastU64Map<Option<String>> = FastU64Map::default();
        let mut out = Vec::new();
        for (_, aid) in anchor_ids {
            if !seen_anchors.insert(aid) {
                continue;
            }
            if out.len() >= MAX_COMMENTS {
                return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                    "Pages 댓글 수 한도 초과".to_string(),
                ));
            }
            let text_opt = if let Some(cached) = cache.get(&aid) {
                cached.clone()
            } else {
                let resolved = self.resolve_comment_anchor(aid);
                cache.insert(aid, resolved.clone());
                resolved
            };
            match text_opt {
                Some(txt) => {
                    self.text_budget.charge(txt.len(), "Pages 댓글")?;
                    out.push(txt);
                }
                None => self.skip(UNREADABLE_COMMENT),
            }
        }
        Ok(out)
    }

    fn resolve_comment_anchor(&self, anchor_id: u64) -> Option<String> {
        let obj = self.objects.get(anchor_id)?;
        let m = obj.primary_message()?;
        // Direct comment storage reference in field 1 or 2.
        for f in [1u32, 2] {
            if let Some(tid) = msg_ref(m, f) {
                if let Some(txt) = self.read_comment_text_obj(tid) {
                    return Some(txt);
                }
            }
        }
        self.read_comment_text_obj(anchor_id)
    }

    fn read_comment_text_obj(&self, id: u64) -> Option<String> {
        let obj = self.objects.get(id)?;
        let m = obj.primary_message()?;
        match obj.primary_type()? {
            MSG_COMMENT | MSG_COMMENT_TEXT_V2 => {
                let raw = msg_opt_string(m, 1)?;
                let cleaned = clean_excerpt(&raw);
                if cleaned.is_empty() {
                    return None;
                }
                let author = msg_ref(m, 2)
                    .and_then(|aid| self.objects.get(aid))
                    .and_then(|ao| ao.primary_message())
                    .and_then(|am| msg_opt_string(am, 1))
                    .map(|n| n.trim().to_string())
                    .filter(|n| !n.is_empty());
                Some(match author {
                    Some(a) => format!("{a}: {cleaned}"),
                    None => cleaned,
                })
            }
            MSG_STORAGE => {
                let raw = msg_text(m, 3).ok()?;
                let cleaned = clean_excerpt(&raw);
                (!cleaned.is_empty()).then_some(cleaned)
            }
            _ => None,
        }
    }

    fn paragraph_header(
        &mut self,
        t: &StorageTables,
        start: u64,
        flow: Flow,
    ) -> (RichParagraph, Option<Rc<Fmt>>) {
        let mut para = RichParagraph::default();
        if flow == Flow::Body {
            para.columns = t
                .layout_styles
                .at(start)
                .and_then(|id| self.resolve_columns(id));
        }
        let pfmt = t.para_styles.at(start).map(|id| self.style_fmt(id));
        if let Some(f) = &pfmt {
            para.alignment = f.align.and_then(alignment_of);
            para.heading_level = f.identifier.as_deref().map_or(0, heading_level);
            para.left_indent_twips = f.left_indent_twips;
            para.right_indent_twips = f.right_indent_twips;
            para.first_line_indent_twips = f.first_line_indent_twips;
            para.line_spacing = f.line_spacing;
            para.space_before_twips = f.space_before_twips;
            para.space_after_twips = f.space_after_twips;
        }
        let level = t.list_levels.at(start).unwrap_or(0);
        if let Some(style_id) = t.list_styles.at(start) {
            para.list = self.list_kind(style_id, level);
            if let Some(kind) = para.list {
                para.list_level = u8::try_from(level.min(MAX_LIST_LEVEL)).unwrap_or(0);
                if kind == RichListKind::Ordered {
                    para.list_number = self.list_number_of(style_id, level);
                }
            }
        }
        (para, pfmt)
    }

    fn count_run(&mut self) -> Result<(), ConsorsOfficeError> {
        self.runs += 1;
        if self.runs > MAX_RUNS {
            return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                "Pages 글자 구간 수 한도 초과".to_string(),
            ));
        }
        Ok(())
    }

    fn footnote_number_run(&mut self, number: usize) -> Result<RichRun, ConsorsOfficeError> {
        self.count_run()?;
        Ok(RichRun {
            script: RichScript::Superscript,
            ..RichRun::plain(note_label(self.settings.notes.format, number))
        })
    }

    fn flush_run(
        &mut self,
        content: &mut LineContent,
        cur: &mut String,
        t: &StorageTables,
        seg_start: u64,
        pfmt: Option<&Fmt>,
    ) -> Result<(), ConsorsOfficeError> {
        if cur.is_empty() {
            return Ok(());
        }
        self.count_run()?;
        let cfmt = t.char_styles.at(seg_start).map(|id| self.style_fmt(id));
        let mut run = styled_run(std::mem::take(cur), cfmt.as_deref(), pfmt);
        run.link = t.links.at(seg_start).and_then(|id| self.link_url(id));
        if let Some(link) = &run.link {
            self.text_budget.charge(link.len(), "Pages 하이퍼링크")?;
        }
        if let Some(prev) = content.runs.last_mut() {
            if runs_mergeable(prev, &run) {
                prev.text.push_str(&run.text);
                return Ok(());
            }
        }
        content.runs.push(run);
        Ok(())
    }

    fn inline_equation_at_attachment(
        &mut self,
        att_id: u64,
    ) -> Result<Option<String>, ConsorsOfficeError> {
        let target_obj = match self.objects.get(att_id) {
            Some(obj) if obj.primary_type() == Some(MSG_EQUATION_ARCHIVE) => obj,
            Some(obj) if obj.primary_type() == Some(MSG_DRAWABLE_ATTACHMENT) => {
                let Some(did) = obj.primary_message().and_then(|m| msg_ref(m, 1)) else {
                    return Ok(None);
                };
                let Some(target) = self.objects.get(did) else {
                    return Ok(None);
                };
                target
            }
            _ => return Ok(None),
        };
        match target_obj.primary_type() {
            Some(MSG_EQUATION_ARCHIVE) => {
                if let Some(txt) = standalone_equation_text(target_obj)? {
                    self.text_budget.charge(txt.len(), "Pages 방정식")?;
                    return Ok(Some(txt));
                }
                Ok(None)
            }
            Some(MSG_IMAGE) => {
                if let Some(msg) = target_obj.primary_message() {
                    if is_image_equation(msg) && !self.images.has_supported_raster(target_obj) {
                        if let Some(txt) = image_equation_text(msg)? {
                            self.text_budget.charge(txt.len(), "Pages 방정식")?;
                            return Ok(Some(txt));
                        }
                    }
                }
                Ok(None)
            }
            _ => Ok(None),
        }
    }

    fn convert_line(
        &mut self,
        t: &StorageTables,
        line: &str,
        start: u64,
        pfmt: Option<&Fmt>,
    ) -> Result<(LineContent, u64, bool), ConsorsOfficeError> {
        let mut style_cuts = t.char_styles.boundaries_after(start).peekable();
        let mut link_cuts = t.links.boundaries_after(start).peekable();
        let mut fn_cursor = t.footnote_marks.partition_point(|m| m.index < start);
        let mut del_cursor = t.deleted_ranges.partition_point(|&(_, end)| end <= start);
        let mut content = LineContent::default();
        let mut cur = String::new();
        let mut seg_start = start;
        let mut utf16 = start;
        let mut all_deleted = !line.is_empty();
        for ch in line.chars() {
            while del_cursor < t.deleted_ranges.len() && t.deleted_ranges[del_cursor].1 <= utf16 {
                del_cursor += 1;
            }
            let deleted = del_cursor < t.deleted_ranges.len()
                && t.deleted_ranges[del_cursor].0 <= utf16
                && utf16 < t.deleted_ranges[del_cursor].1;
            if deleted {
                self.flush_run(&mut content, &mut cur, t, seg_start, pfmt)?;
                while style_cuts.next_if(|c| *c <= utf16).is_some() {}
                while link_cuts.next_if(|c| *c <= utf16).is_some() {}
                utf16 += ch.len_utf16() as u64;
                seg_start = utf16;
                continue;
            }
            all_deleted = false;
            let mut cut = false;
            while style_cuts.next_if(|c| *c <= utf16).is_some() {
                cut = true;
            }
            while link_cuts.next_if(|c| *c <= utf16).is_some() {
                cut = true;
            }
            if cut {
                self.flush_run(&mut content, &mut cur, t, seg_start, pfmt)?;
                seg_start = utf16;
            }
            if ch == '\u{FFFC}' || ch == FOOTNOTE_MARK_CHAR {
                if ch == '\u{FFFC}' {
                    if let Some(att_id) = t.attachments.exact(utf16) {
                        if let Some(eq_text) = self.inline_equation_at_attachment(att_id)? {
                            cur.push_str(&eq_text);
                        } else {
                            content.attachments.push(att_id);
                        }
                    }
                }
                while fn_cursor < t.footnote_marks.len()
                    && t.footnote_marks[fn_cursor].index < utf16
                {
                    fn_cursor += 1;
                }
                if fn_cursor < t.footnote_marks.len() && t.footnote_marks[fn_cursor].index == utf16
                {
                    let number = t.footnote_marks[fn_cursor].number;
                    fn_cursor += 1;
                    self.flush_run(&mut content, &mut cur, t, seg_start, pfmt)?;
                    seg_start = utf16 + 1;
                    content.runs.push(self.footnote_number_run(number)?);
                }
            } else {
                push_clean(&mut cur, ch);
            }
            utf16 += ch.len_utf16() as u64;
        }
        self.flush_run(&mut content, &mut cur, t, seg_start, pfmt)?;
        Ok((content, utf16 - start, all_deleted))
    }

    fn convert_storage(
        &mut self,
        st: &RawMessage,
        flow: Flow,
    ) -> Result<Vec<RichBlock>, ConsorsOfficeError> {
        let text = msg_text(st, 3)?;
        self.text_budget.charge(text.len(), "Pages 본문 텍스트")?;
        let deleted_ranges = if flow == Flow::Body {
            self.deleted_ranges(st, &text)?
        } else {
            Vec::new()
        };
        let marks = if flow == Flow::Body {
            self.footnote_marks(st, &deleted_ranges)?
        } else {
            Vec::new()
        };
        let links = self.link_table(st)?;
        let tables = StorageTables::parse(st, marks, links, deleted_ranges)?;
        self.note_marks(st, flow)?;
        let mut blocks = Vec::new();
        let mut pos: u64 = 0;
        let (mut page_breaks, mut section_breaks) = (0usize, 0usize);
        let mut offset = 0usize;
        for line in text.split(ends_paragraph) {
            let term = text[offset + line.len()..].chars().next();
            match term {
                Some(PAGE_BREAK) => page_breaks += 1,
                Some(SECTION_BREAK) => section_breaks += 1,
                _ => {}
            }
            offset += line.len() + term.map_or(0, char::len_utf8);
            self.paragraphs += 1;
            if self.paragraphs > MAX_PARAGRAPHS {
                return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                    "Pages 문단 수 한도 초과".to_string(),
                ));
            }
            let start = pos;
            let (mut para, pfmt) = self.paragraph_header(&tables, start, flow);
            let (content, len_u16, all_deleted) =
                self.convert_line(&tables, line, start, pfmt.as_deref())?;
            pos = start.saturating_add(len_u16).saturating_add(1);
            para.runs = content.runs;
            if !all_deleted && (!para.runs.is_empty() || content.attachments.is_empty()) {
                blocks.push(RichBlock::Paragraph(Box::new(para)));
            }
            for att in content.attachments {
                blocks.extend(self.attachment_blocks(att, flow)?);
            }
        }
        self.skip_many(PAGE_BREAKS, page_breaks);
        self.skip_many(SECTION_BREAKS, section_breaks);
        Ok(blocks)
    }

    fn read_picture_or_equation(
        &mut self,
        obj: &ArchiveObject,
        floating: bool,
    ) -> Result<Vec<RichBlock>, ConsorsOfficeError> {
        let eq_text = obj
            .primary_message()
            .filter(|m| is_image_equation(m))
            .map(image_equation_text)
            .transpose()?
            .flatten();
        if let Some(ref eq) = eq_text {
            if !self.images.has_supported_raster(obj) {
                self.text_budget.charge(eq.len(), "Pages 방정식")?;
                return Ok(vec![RichBlock::Paragraph(Box::new(RichParagraph {
                    runs: vec![RichRun::plain(eq.clone())],
                    ..RichParagraph::default()
                }))]);
            }
        }
        match self
            .images
            .read_with_fallback_alt(obj, eq_text.as_deref())?
        {
            PageImage::Picture { image, cropped } => {
                if cropped {
                    self.report_many(CROPPED, 1);
                }
                Ok(vec![RichBlock::Image(image)])
            }
            PageImage::Skipped(why) => {
                if floating {
                    self.report_many(format!("쪽 위의 {why}"), 1);
                } else {
                    self.report_many(why, 1);
                }
                Ok(Vec::new())
            }
        }
    }

    fn read_standalone_equation(
        &mut self,
        obj: &ArchiveObject,
        floating: bool,
    ) -> Result<Vec<RichBlock>, ConsorsOfficeError> {
        if let Some(txt) = standalone_equation_text(obj)? {
            self.text_budget.charge(txt.len(), "Pages 방정식")?;
            return Ok(vec![RichBlock::Paragraph(Box::new(RichParagraph {
                runs: vec![RichRun::plain(txt)],
                ..RichParagraph::default()
            }))]);
        }
        if floating {
            self.skip("쪽 위의 개체: 방정식(형식 2015)");
        } else {
            self.skip("방정식(형식 2015)");
        }
        Ok(Vec::new())
    }

    fn read_chart_or_skip(
        &mut self,
        obj: &ArchiveObject,
        floating: bool,
    ) -> Result<Vec<RichBlock>, ConsorsOfficeError> {
        match read_chart_blocks(self.objects, obj, &mut self.tables, &mut self.text_budget)? {
            Some(blocks) => Ok(blocks),
            None => {
                let tid = obj.primary_type().unwrap_or(MSG_CHART);
                if floating {
                    self.skip(format!("쪽 위의 개체: 차트(형식 {tid})"));
                } else {
                    self.skip(format!("차트(형식 {tid})"));
                }
                Ok(Vec::new())
            }
        }
    }

    fn read_table_blocks(
        &mut self,
        info: &ArchiveObject,
    ) -> Result<Vec<RichBlock>, ConsorsOfficeError> {
        match read_table(
            self.objects,
            &self.all_btree,
            info,
            &mut self.tables,
            &mut self.images,
            &mut self.text_budget,
        )? {
            TableOutcome::Read(t) => {
                self.skip_many("표 셀의 읽을 수 없는 값(문자열·기간 등)", t.unsupported);
                self.skip_many("표 셀 안의 개체(그림·필드 등)", t.cell_objects);
                self.skip_many(UNSAFE_LINK, t.unsafe_links);
                let (mut table, dropped_merges, dropped_links) =
                    RichTable::with_merges_and_links(t.grid, t.merges, t.links);
                table.col_widths_twips = t.col_widths_twips;
                table.cell_styles = t.cell_styles;
                self.skip_many("범위를 벗어나거나 겹치는 표 병합 영역", dropped_merges);
                self.skip_many(UNSAFE_LINK, dropped_links);
                let mut out = Vec::with_capacity(1 + t.cell_images.len());
                out.push(RichBlock::Table(table));
                for (did, eq_alt) in t.cell_images {
                    let Some(img_obj) = self.objects.get_typed(did, MSG_IMAGE) else {
                        self.skip("표 셀 안의 개체(그림·필드 등)");
                        continue;
                    };
                    match self
                        .images
                        .read_with_fallback_alt(img_obj, eq_alt.as_deref())?
                    {
                        PageImage::Picture { image, cropped } => {
                            if cropped {
                                self.report_many(CROPPED, 1);
                            }
                            out.push(RichBlock::Image(image));
                        }
                        PageImage::Skipped(why) => self.report_many(why, 1),
                    }
                }
                Ok(out)
            }
            TableOutcome::Absent => Ok(Vec::new()),
            TableOutcome::Skipped(why) => {
                self.skip(why);
                Ok(Vec::new())
            }
        }
    }

    fn nested_text(
        &mut self,
        payload: &RawMessage,
        field: u32,
    ) -> Result<Vec<RichBlock>, ConsorsOfficeError> {
        let Some(storage_id) = msg_ref(payload, field) else {
            return Ok(Vec::new());
        };
        if let Some(read) = self.nested_reads.get(&(storage_id, self.quiet)).cloned() {
            return self.replay_nested(read);
        }
        let Some(st) = self.storage_msg(storage_id) else {
            return Ok(Vec::new());
        };
        let before = (
            self.paragraphs,
            self.runs,
            self.text_budget.remaining(),
            self.skipped.clone(),
        );
        let mut blocks = self.convert_storage(st, Flow::Nested)?;
        blocks.retain(non_empty);
        if blocks.iter().all(|b| matches!(b, RichBlock::Paragraph(_))) {
            let skipped = self
                .skipped
                .iter()
                .filter_map(|(kind, &n)| {
                    let new = n - before.3.get(kind).copied().unwrap_or(0);
                    (new > 0).then(|| (kind.clone(), new))
                })
                .collect();
            let read = NestedRead {
                blocks: blocks.clone(),
                paragraphs: self.paragraphs - before.0,
                runs: self.runs - before.1,
                text_bytes: before.2 - self.text_budget.remaining(),
                skipped,
            };
            self.nested_reads.insert((storage_id, self.quiet), read);
        }
        Ok(blocks)
    }

    fn replay_nested(&mut self, read: NestedRead) -> Result<Vec<RichBlock>, ConsorsOfficeError> {
        self.paragraphs += read.paragraphs;
        if self.paragraphs > MAX_PARAGRAPHS {
            return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                "Pages 문단 수 한도 초과".to_string(),
            ));
        }
        self.runs += read.runs;
        if self.runs > MAX_RUNS {
            return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                "Pages 글자 구간 수 한도 초과".to_string(),
            ));
        }
        self.text_budget
            .charge(read.text_bytes, "Pages 반복 참조 텍스트")?;
        for (kind, n) in read.skipped {
            *self.skipped.entry(kind).or_default() += n;
        }
        Ok(read.blocks)
    }

    fn shape_blocks(&mut self, obj: &ArchiveObject) -> Result<Vec<RichBlock>, ConsorsOfficeError> {
        let Some(m) = obj.primary_message() else {
            return Ok(Vec::new());
        };
        self.nested_text(m, 2)
    }

    fn attachment_blocks(
        &mut self,
        att_id: u64,
        flow: Flow,
    ) -> Result<Vec<RichBlock>, ConsorsOfficeError> {
        if self
            .objects
            .get_typed(att_id, MSG_NUMBER_ATTACHMENT)
            .is_some()
        {
            self.skip("쪽 번호·쪽 수 필드");
            return Ok(Vec::new());
        }
        if let Some(eq_obj) = self.objects.get_typed(att_id, MSG_EQUATION_ARCHIVE) {
            return self.read_standalone_equation(eq_obj, false);
        }
        let drawable = self
            .objects
            .get_typed(att_id, MSG_DRAWABLE_ATTACHMENT)
            .and_then(|o| o.primary_message())
            .and_then(|m| msg_ref(m, 1));
        let Some(did) = drawable else {
            self.skip("알 수 없는 첨부 개체");
            return Ok(Vec::new());
        };
        let Some(obj) = self.objects.get(did) else {
            self.skip("끊어진 개체 참조");
            return Ok(Vec::new());
        };
        let Some(tid) = obj.primary_type() else {
            self.skip("알 수 없는 첨부 개체");
            return Ok(Vec::new());
        };
        if flow == Flow::Nested
            && matches!(
                tid,
                MSG_TABLE_INFO
                    | MSG_SHAPE_INFO
                    | MSG_CHART
                    | MSG_CHART_LEGACY
                    | MSG_CHART_ARCHIVE_LEGACY
            )
        {
            self.skip(NESTED_UNSUPPORTED);
            return Ok(Vec::new());
        }
        match tid {
            MSG_TABLE_INFO => self.read_table_blocks(obj),
            MSG_IMAGE => self.read_picture_or_equation(obj, false),
            MSG_EQUATION_ARCHIVE => self.read_standalone_equation(obj, false),
            MSG_CHART | MSG_CHART_LEGACY | MSG_CHART_ARCHIVE_LEGACY => {
                self.read_chart_or_skip(obj, false)
            }
            MSG_SHAPE_INFO => {
                let blocks = self.shape_blocks(obj)?;
                if blocks.is_empty() {
                    self.skip(EMPTY_SHAPE);
                }
                Ok(blocks)
            }
            other => {
                self.skip(format!("{}(형식 {other})", object_kind(other)));
                Ok(Vec::new())
            }
        }
    }

    fn floating_blocks(&mut self) -> Result<Vec<RichBlock>, ConsorsOfficeError> {
        let mut list_ids: Vec<u64> = self
            .objects
            .objects
            .iter()
            .filter(|(_, o)| o.primary_type() == Some(MSG_FLOATING_DRAWABLES))
            .map(|(id, _)| *id)
            .collect();
        list_ids.sort_unstable();
        let mut pages: Vec<(u64, Vec<u64>)> = Vec::new();
        for id in list_ids {
            let Some(list) = self.objects.get(id).and_then(|o| o.primary_message()) else {
                continue;
            };
            for group in msg_subs(list, 1).unwrap_or_default() {
                let page = group.get_varint(1).unwrap_or(0);
                let ids = msg_subs(&group, 4)
                    .unwrap_or_default()
                    .iter()
                    .filter_map(|e| msg_ref(e, 1))
                    .collect();
                pages.push((page, ids));
            }
        }
        pages.sort_by_key(|(page, _)| *page);
        let mut seen = HashSet::new();
        let mut blocks = Vec::new();
        for (_, ids) in pages {
            let mut entries: Vec<(u64, Option<(f32, f32)>)> = Vec::with_capacity(ids.len());
            for id in ids {
                if !seen.insert(id) {
                    continue;
                }
                if seen.len() > MAX_FLOATING {
                    return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                        "Pages 쪽 위 개체 수 한도 초과".to_string(),
                    ));
                }
                let at = self
                    .objects
                    .get(id)
                    .and_then(|o| o.primary_message())
                    .and_then(drawable_origin);
                entries.push((id, at));
            }
            entries.sort_by_key(|(_, at)| order_key(*at));
            for (id, _) in entries {
                let Some(obj) = self.objects.get(id) else {
                    self.skip("쪽 위의 끊어진 개체 참조");
                    continue;
                };
                match obj.primary_type() {
                    Some(MSG_SHAPE_INFO) => {
                        let b = self.shape_blocks(obj)?;
                        if b.is_empty() {
                            self.skip(EMPTY_SHAPE);
                        }
                        blocks.extend(b);
                    }
                    Some(MSG_IMAGE) => blocks.extend(self.read_picture_or_equation(obj, true)?),
                    Some(MSG_EQUATION_ARCHIVE) => {
                        blocks.extend(self.read_standalone_equation(obj, true)?)
                    }
                    Some(MSG_TABLE_INFO) => blocks.extend(self.read_table_blocks(obj)?),
                    Some(MSG_CHART | MSG_CHART_LEGACY | MSG_CHART_ARCHIVE_LEGACY) => {
                        blocks.extend(self.read_chart_or_skip(obj, true)?)
                    }
                    Some(other) => {
                        self.skip(format!(
                            "쪽 위의 개체: {}(형식 {other})",
                            object_kind(other)
                        ));
                    }
                    None => {}
                }
            }
        }
        Ok(blocks)
    }

    fn read_sections(&self, body: &RawMessage) -> Vec<SectionInfo> {
        let mut pairs: Vec<(u64, u64)> = Vec::new();
        if let Ok(Some(tbl)) = msg_sub(body, 17) {
            for entry in msg_subs(&tbl, 1).unwrap_or_default() {
                if let (Some(idx), Some(id)) = (
                    entry.get_varint(1),
                    msg_ref(&entry, 2).filter(|id| *id != 0),
                ) {
                    if self.objects.get_typed(id, MSG_SECTION).is_some() {
                        pairs.push((idx, id));
                    }
                }
            }
        }
        pairs.sort_by_key(|(idx, _)| *idx);
        if pairs.is_empty() {
            let mut loose: Vec<u64> = self
                .objects
                .objects
                .iter()
                .filter(|(_, o)| o.primary_type() == Some(MSG_SECTION))
                .map(|(id, _)| *id)
                .collect();
            loose.sort_unstable();
            pairs = loose.into_iter().map(|id| (0, id)).collect();
        }
        let mut out = Vec::with_capacity(pairs.len());
        for (_, id) in pairs {
            let Some(sec_obj) = self.objects.get_typed(id, MSG_SECTION) else {
                continue;
            };
            let Some(m) = sec_obj.primary_message() else {
                continue;
            };
            let flag = |f: u32| m.get_varint(f).unwrap_or(0) != 0;
            let background_color = decode_section_background_color(sec_obj)
                .filter(|c| c.a > 0)
                .map(|c| (u32::from(c.r) << 16) | (u32::from(c.g) << 8) | u32::from(c.b));
            out.push(SectionInfo {
                inherits_header_footer: flag(17),
                first_page_different: flag(18),
                even_odd_different: flag(19),
                hides_first_page: decode_section_first_page_hides_header_footer(sec_obj),
                first_tpl: msg_ref(m, 23).filter(|id| *id != 0),
                even_tpl: msg_ref(m, 24).filter(|id| *id != 0),
                odd_tpl: msg_ref(m, 25).filter(|id| *id != 0),
                background_color,
            });
        }
        out
    }

    fn number_attachment_field(&self, att_id: u64) -> Option<RichField> {
        let obj = match self.objects.get(att_id) {
            Some(o) if o.primary_type() == Some(MSG_NUMBER_ATTACHMENT) => o,
            Some(o) if o.primary_type() == Some(MSG_DRAWABLE_ATTACHMENT) => {
                let did = msg_ref(o.primary_message()?, 1)?;
                self.objects.get_typed(did, MSG_NUMBER_ATTACHMENT)?
            }
            _ => return None,
        };
        let m = obj.primary_message()?;
        let kind = match msg_sub(m, 1).ok().flatten() {
            Some(sup) => sup.get_varint(2).unwrap_or(0),
            None => m.get_varint(2)?,
        };
        match kind {
            0 => Some(RichField::PageNumber),
            1 => Some(RichField::TotalPages),
            _ => None,
        }
    }

    fn frame_zone_paragraphs(
        &mut self,
        storage_id: u64,
        zone: Option<RichAlignment>,
        out: &mut Vec<RichParagraph>,
    ) -> Result<(), ConsorsOfficeError> {
        let Some(st) = self.storage_msg(storage_id) else {
            return Ok(());
        };
        let text = msg_text(st, 3)?;
        let para_styles = AttrTable::parse_refs(st, 5)?;
        let char_styles = AttrTable::parse_refs(st, 8)?;
        let attachments = AttrTable::parse_refs(st, 9)?;
        let mut pos = 0u64;
        for line in text.split(ends_paragraph) {
            if out.len() >= MAX_PAGE_FRAME_PARAGRAPHS {
                break;
            }
            let start = pos;
            let pfmt = para_styles.at(start).map(|id| self.style_fmt(id));
            let mut style_cuts = char_styles.boundaries_after(start).peekable();
            let mut runs = Vec::new();
            let mut cur = String::new();
            let mut seg_start = start;
            let mut utf16 = start;
            for ch in line.chars() {
                let mut cut = false;
                while style_cuts.next_if(|c| *c <= utf16).is_some() {
                    cut = true;
                }
                if cut && !cur.is_empty() {
                    self.count_run()?;
                    let cfmt = char_styles.at(seg_start).map(|id| self.style_fmt(id));
                    runs.push(styled_run(
                        std::mem::take(&mut cur),
                        cfmt.as_deref(),
                        pfmt.as_deref(),
                    ));
                    seg_start = utf16;
                }
                if ch == '\u{FFFC}' {
                    if let Some(att_id) = attachments.exact(utf16) {
                        if let Some(field) = self.number_attachment_field(att_id) {
                            if !cur.is_empty() {
                                self.count_run()?;
                                let cfmt = char_styles.at(seg_start).map(|id| self.style_fmt(id));
                                runs.push(styled_run(
                                    std::mem::take(&mut cur),
                                    cfmt.as_deref(),
                                    pfmt.as_deref(),
                                ));
                            }
                            self.count_run()?;
                            runs.push(RichRun {
                                field: Some(field),
                                ..RichRun::default()
                            });
                            seg_start = utf16 + 1;
                        }
                    }
                } else {
                    push_clean(&mut cur, ch);
                }
                utf16 += ch.len_utf16() as u64;
            }
            if !cur.is_empty() {
                self.count_run()?;
                let cfmt = char_styles.at(seg_start).map(|id| self.style_fmt(id));
                runs.push(styled_run(cur, cfmt.as_deref(), pfmt.as_deref()));
            }
            pos = utf16.saturating_add(1);
            let has_content = runs
                .iter()
                .any(|r| r.field.is_some() || !r.text.trim().is_empty());
            if !has_content {
                continue;
            }
            let mut para = RichParagraph {
                runs,
                alignment: pfmt
                    .as_ref()
                    .and_then(|f| f.align)
                    .and_then(alignment_of)
                    .or(zone),
                left_indent_twips: pfmt.as_ref().and_then(|f| f.left_indent_twips),
                right_indent_twips: pfmt.as_ref().and_then(|f| f.right_indent_twips),
                first_line_indent_twips: pfmt.as_ref().and_then(|f| f.first_line_indent_twips),
                line_spacing: pfmt.as_ref().and_then(|f| f.line_spacing),
                space_before_twips: pfmt.as_ref().and_then(|f| f.space_before_twips),
                space_after_twips: pfmt.as_ref().and_then(|f| f.space_after_twips),
                ..RichParagraph::default()
            };
            para = frame_paragraph(&para);
            out.push(para);
        }
        Ok(())
    }

    fn is_header_footer_fragment(type_id: Option<u32>) -> bool {
        type_id == Some(MSG_HEADER_FOOTER_FRAGMENT)
    }

    fn unreferenced_templates(&self, sections: &[SectionInfo]) -> Vec<u64> {
        let mut referenced = FastU64Set::default();
        for sec in sections {
            if let Some(id) = sec.first_tpl {
                referenced.insert(id);
            }
            if let Some(id) = sec.even_tpl {
                referenced.insert(id);
            }
            if let Some(id) = sec.odd_tpl {
                referenced.insert(id);
            }
        }
        let mut out: Vec<u64> = self
            .objects
            .objects
            .iter()
            .filter(|(id, o)| {
                Self::is_header_footer_fragment(o.primary_type()) && !referenced.contains(id)
            })
            .map(|(id, _)| *id)
            .collect();
        out.sort_unstable();
        out
    }

    fn template_strip_paragraphs(
        &mut self,
        tpl_id: u64,
        field: u32,
    ) -> Result<Vec<RichParagraph>, ConsorsOfficeError> {
        let Some(m) = self
            .objects
            .get(tpl_id)
            .filter(|o| Self::is_header_footer_fragment(o.primary_type()))
            .and_then(|o| o.primary_message())
        else {
            return Ok(Vec::new());
        };
        let mut out: Vec<RichParagraph> = Vec::new();
        for (zone, sid) in indexed_template_storages(m, field) {
            let mut zone_paras = Vec::new();
            self.frame_zone_paragraphs(sid, zone, &mut zone_paras)?;
            for para in zone_paras {
                if !out.iter().any(|existing| existing.runs == para.runs) {
                    out.push(para);
                }
            }
        }
        Ok(out)
    }

    fn build_page_frame(
        &mut self,
        setup: PageSetupResult,
        body: &RawMessage,
    ) -> Result<RichPageFrame, ConsorsOfficeError> {
        let mut frame = RichPageFrame {
            paper: setup.paper,
            margins: setup.margins,
            binding: setup.binding,
            ..RichPageFrame::default()
        };
        let sections = self.read_sections(body);
        if let Some(bg) = sections.first().and_then(|s| s.background_color) {
            frame.page_color = Some(bg);
        }
        let unreferenced = self.unreferenced_templates(&sections);
        if let Some(sec0) = sections
            .first()
            .filter(|s| s.odd_tpl.is_some() || s.even_tpl.is_some() || s.first_tpl.is_some())
        {
            frame.first_page_different = sec0.first_page_different || sec0.hides_first_page;
            frame.even_odd_different = sec0.even_odd_different || self.settings.facing_pages;
            if let Some(odd_id) = sec0.odd_tpl {
                frame.header = self.template_strip_paragraphs(odd_id, 1)?;
                frame.footer = self.template_strip_paragraphs(odd_id, 2)?;
            }
            if sec0.first_page_different && !sec0.hides_first_page {
                if let Some(fid) = sec0.first_tpl {
                    frame.first_header = self.template_strip_paragraphs(fid, 1)?;
                    frame.first_footer = self.template_strip_paragraphs(fid, 2)?;
                }
            } else if !sec0.hides_first_page {
                if let Some(fid) = sec0.first_tpl {
                    if frame.header.is_empty() {
                        frame.header = self.template_strip_paragraphs(fid, 1)?;
                    }
                    if frame.footer.is_empty() {
                        frame.footer = self.template_strip_paragraphs(fid, 2)?;
                    }
                }
            }
            if frame.even_odd_different {
                if let Some(eid) = sec0.even_tpl {
                    let eh = self.template_strip_paragraphs(eid, 1)?;
                    let ef = self.template_strip_paragraphs(eid, 2)?;
                    if sec0.even_odd_different || !eh.is_empty() || !ef.is_empty() {
                        frame.even_header = eh;
                        frame.even_footer = ef;
                    } else if !sec0.even_odd_different {
                        frame.even_odd_different = false;
                    }
                } else if !sec0.even_odd_different {
                    frame.even_odd_different = false;
                }
            }
            if !frame.header.is_empty()
                || !frame.footer.is_empty()
                || !frame.first_header.is_empty()
                || !frame.first_footer.is_empty()
                || !frame.even_header.is_empty()
                || !frame.even_footer.is_empty()
            {
                return Ok(frame);
            }
        }
        if let Some(&tid) = unreferenced.first() {
            frame.header = self.template_strip_paragraphs(tid, 1)?;
            frame.footer = self.template_strip_paragraphs(tid, 2)?;
        }
        Ok(frame)
    }

    fn appendix_header_footer_blocks(
        &mut self,
        body: &RawMessage,
        field: u32,
    ) -> Result<Vec<RichBlock>, ConsorsOfficeError> {
        let sections = self.read_sections(body);
        let unreferenced = self.unreferenced_templates(&sections);
        let mut tpl_entries: Vec<(u64, Option<&'static str>)> = Vec::new();
        let mut fallback_first: Vec<u64> = Vec::new();
        let mut push_tpl = |tid: Option<u64>, pfx: Option<&'static str>| {
            if let Some(t) = tid {
                if !tpl_entries.iter().any(|&(id, _)| id == t) {
                    tpl_entries.push((t, pfx));
                }
            }
        };
        for (sec_idx, sec) in sections.iter().enumerate() {
            if sec_idx > 0 && sec.inherits_header_footer {
                continue;
            }
            push_tpl(sec.odd_tpl, None);
            if sec.first_page_different && !sec.hides_first_page {
                push_tpl(sec.first_tpl, Some("[첫 쪽] "));
            } else if !sec.hides_first_page {
                if let Some(fid) = sec.first_tpl {
                    fallback_first.push(fid);
                }
            }
            if sec.even_odd_different || self.settings.facing_pages {
                push_tpl(sec.even_tpl, Some("[짝수 쪽] "));
            }
        }
        for tid in unreferenced {
            push_tpl(Some(tid), None);
        }
        let prev_quiet = self.quiet;
        self.quiet = true;
        let mut out: Vec<RichBlock> = Vec::new();
        let mut collect = |list: &[(u64, Option<&'static str>)],
                           out: &mut Vec<RichBlock>|
         -> Result<(), ConsorsOfficeError> {
            for &(tid, prefix) in list {
                let Some(m) = self
                    .objects
                    .get(tid)
                    .filter(|o| Self::is_header_footer_fragment(o.primary_type()))
                    .and_then(|o| o.primary_message())
                else {
                    continue;
                };
                for (_, sid) in indexed_template_storages(m, field) {
                    let Some(st) = self.storage_msg(sid) else {
                        continue;
                    };
                    let mut blocks = self.convert_storage(st, Flow::Nested)?;
                    blocks.retain(non_empty);
                    for mut b in blocks {
                        if let (Some(pfx), RichBlock::Paragraph(p)) = (prefix, &mut b) {
                            p.runs.insert(0, RichRun::plain(pfx));
                        }
                        if out.iter().any(|existing| same_appendix_block(existing, &b)) {
                            if let RichBlock::Image(ref pic) = b {
                                self.images.release(pic);
                            }
                            continue;
                        }
                        out.push(b);
                    }
                }
            }
            Ok(())
        };
        collect(&tpl_entries, &mut out)?;
        if out.is_empty() && !fallback_first.is_empty() {
            let fb: Vec<(u64, Option<&'static str>)> =
                fallback_first.into_iter().map(|id| (id, None)).collect();
            collect(&fb, &mut out)?;
        }
        self.quiet = prev_quiet;
        Ok(out)
    }

    fn footnote_blocks(&mut self, body: &RawMessage) -> Result<Vec<RichBlock>, ConsorsOfficeError> {
        let mut out = Vec::new();
        let body_text = msg_text(body, 3)?;
        let deleted = self.deleted_ranges(body, &body_text)?;
        let marks = self.footnote_marks(body, &deleted)?;
        for mark in marks {
            let Some(m) = self.objects.get(mark.id).and_then(|o| o.primary_message()) else {
                continue;
            };
            let mut blocks = self.nested_text(m, 2)?;
            let mut lead = vec![self.footnote_number_run(mark.number)?, RichRun::plain(" ")];
            match blocks.first_mut() {
                Some(RichBlock::Paragraph(p)) => {
                    lead.append(&mut p.runs);
                    p.runs = lead;
                }
                _ => blocks.insert(
                    0,
                    RichBlock::Paragraph(Box::new(RichParagraph {
                        runs: lead,
                        ..RichParagraph::default()
                    })),
                ),
            }
            out.extend(blocks);
        }
        Ok(out)
    }

    fn appendix_blocks(&mut self, body: &RawMessage) -> Result<Vec<RichBlock>, ConsorsOfficeError> {
        let note_heading = if self.settings.notes.endnotes() {
            ENDNOTE_HEADING
        } else {
            FOOTNOTE_HEADING
        };
        let comments: Vec<RichBlock> = self
            .comment_texts(body)?
            .into_iter()
            .map(|text| {
                RichBlock::Paragraph(Box::new(RichParagraph {
                    runs: vec![RichRun::plain(text)],
                    ..RichParagraph::default()
                }))
            })
            .collect();
        let changes = self.tracked_change_blocks(body)?;
        let sections = [
            (note_heading, self.footnote_blocks(body)?),
            (
                HEADER_HEADING,
                frame_copies(self.appendix_header_footer_blocks(body, 1)?),
            ),
            (
                FOOTER_HEADING,
                frame_copies(self.appendix_header_footer_blocks(body, 2)?),
            ),
            (COMMENT_HEADING, comments),
            (CHANGE_HEADING, changes),
        ];
        let mut out = Vec::new();
        for (title, blocks) in sections {
            if blocks.is_empty() {
                continue;
            }
            let mut head = appendix_heading(title);
            if let (RichBlock::Paragraph(h), Some(RichBlock::Paragraph(first))) =
                (&mut head, blocks.first())
            {
                if first.frame_copy.is_some() {
                    h.frame_copy = Some(h.plain_text());
                }
            }
            out.push(head);
            out.extend(blocks);
        }
        Ok(out)
    }
}

/// Reads an unencrypted (or legacy `'09`) `.pages` package into `(RichDocument, warnings)`.
pub fn read_pages(bytes: &[u8]) -> Result<(RichDocument, Vec<String>), ConsorsOfficeError> {
    read_pages_inner(bytes, None)
}

/// Reads a `.pages` package (decrypting `.iwpv2` when encrypted) into `(RichDocument, warnings)`.
pub fn read_pages_with_password(
    bytes: &[u8],
    password: &str,
) -> Result<(RichDocument, Vec<String>), ConsorsOfficeError> {
    read_pages_inner(bytes, Some(password))
}

fn read_pages_inner(
    bytes: &[u8],
    password: Option<&str>,
) -> Result<(RichDocument, Vec<String>), ConsorsOfficeError> {
    let (mut pkg, _) = open_pages_package(bytes, password)?;
    let budget = consorsoffice_pgx2_budget();
    let all_objects = super::decode_all_iwa_objects_bounded(&mut pkg, &budget)?;
    let index = ObjectIndex::from_slice(&all_objects);
    let root_obj = all_objects
        .iter()
        .find(|o| o.primary_type() == Some(MSG_TP_DOCUMENT))
        .ok_or_else(|| corrupt("문서 루트 객체가 없습니다"))?;
    let root_msg = root_obj
        .primary_message()
        .ok_or_else(|| corrupt("문서 루트 객체가 비어 있습니다"))?;
    let body_id = msg_ref(root_msg, 4).ok_or_else(|| corrupt("본문 저장소 참조가 없습니다"))?;

    let settings = msg_ref(root_msg, 7)
        .and_then(|id| index.get_typed(id, MSG_TP_SETTINGS))
        .or_else(|| {
            all_objects
                .iter()
                .find(|o| o.primary_type() == Some(MSG_TP_SETTINGS))
        })
        .map(DocumentSettings::read)
        .unwrap_or_default();

    let setup = read_page_setup(root_msg, settings.facing_pages);
    let all_btree = index.to_btree();
    let mut reader = Reader {
        objects: &index,
        all_btree,
        skipped: BTreeMap::new(),
        paragraphs: 0,
        runs: 0,
        tables: TableBudget::default(),
        fmt_cache: FastU64Map::default(),
        nested_reads: HashMap::new(),
        images: PageImages::new(&index, &pkg.raw_assets),
        quiet: false,
        settings,
        text_budget: DecodeBudget::with_limit(MAX_CONVERTED_TEXT_BYTES),
        body_width_pt: setup.body_width_pt,
        body_height_pt: setup.body_height_pt,
    };

    let body = reader
        .storage_msg(body_id)
        .ok_or_else(|| corrupt("본문 저장소를 읽을 수 없습니다"))?;
    let mut page_frame = reader.build_page_frame(setup, body)?;
    page_frame.pages_notes = reader.settings.notes.to_rich();
    let mut blocks = reader.convert_storage(body, Flow::Body)?;
    while matches!(blocks.last(), Some(RichBlock::Paragraph(p)) if p.runs.is_empty()) {
        blocks.pop();
    }
    blocks.extend(reader.floating_blocks()?);
    blocks.extend(reader.appendix_blocks(body)?);

    let mut warnings: Vec<String> = reader
        .skipped
        .iter()
        .map(|(kind, n)| format!("가져오지 않은 요소: {kind} {n}개"))
        .collect();
    if reader.settings.page_layout {
        warnings.push(PAGE_LAYOUT_NOTE.to_string());
    }
    warnings.push(
        "Pages 문서의 머리말·꼬리말·각주·댓글은 본문 뒤 부록 문단으로도 옮기며, 동영상·오디오 등 일부 요소는 가져오지 않고 서식이 단순화될 수 있습니다. Pages로 저장할 때 도형·각주·댓글 등은 쓰지 않습니다."
            .to_string(),
    );
    let title = blocks
        .iter()
        .find_map(|b| match b {
            RichBlock::Paragraph(p) if p.heading_level == 1 => {
                let text = p.plain_text();
                (!text.trim().is_empty()).then_some(text)
            }
            _ => None,
        })
        .unwrap_or_default();

    Ok((
        RichDocument {
            page_frame,
            title,
            blocks,
            official_agency: None,
            ..RichDocument::default()
        },
        warnings,
    ))
}

fn runs_mergeable(a: &RichRun, b: &RichRun) -> bool {
    a.field.is_none()
        && b.field.is_none()
        && a.note_ref.is_none()
        && b.note_ref.is_none()
        && a.bold == b.bold
        && a.italic == b.italic
        && a.underline == b.underline
        && a.strike == b.strike
        && a.size_half_pt == b.size_half_pt
        && a.color == b.color
        && a.highlight == b.highlight
        && a.font == b.font
        && a.font_east_asia == b.font_east_asia
        && a.letter_spacing_twips == b.letter_spacing_twips
        && a.script == b.script
        && a.link == b.link
        && a.comment_id == b.comment_id
        && a.revision == b.revision
        && a.advanced == b.advanced
}
