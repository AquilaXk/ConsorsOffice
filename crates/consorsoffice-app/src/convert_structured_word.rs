//! The Word-style parts of the structured document JSON (PD-395), both ways.
//!
//! Run: `"fieldCode"` (the instruction of the field the run's text is the result of), `"bookmarkStart"` and
//! `"bookmarkEnd"` (a bookmark name). Paragraph: `"caption":true` and `"sectionBreak"` (`nextPage`, `continuous`,
//! `evenPage`, `oddPage`). Document: `"properties"` (`title`, `author`, `subject`, `keywords`, `comments`),
//! `"lineNumbers"` (`start`, `countBy`, `distance`, `restart`) and `"watermark"`. A value that is not one the formats keep
//! (see `consorsoffice_formats::rich_word_features`) rejects the save instead of being dropped.

use std::fmt::Write;

use consorsoffice_formats::json_out::push_json_string as push_json_str;
use consorsoffice_formats::rich_word_features::{
    safe_watermark_text, MAX_HYPHEN_LIMIT, MAX_HYPHEN_ZONE_TWIPS, MAX_LINE_NUMBER_VALUE,
    MAX_PROPERTY_BYTES,
};
use consorsoffice_formats::{
    safe_bookmark_name, safe_field_code, ConsorsOfficeError, RichDocument, RichDocumentLanguage,
    RichHyphenation, RichLineNumberRestart, RichLineNumbers, RichPagesNoteFormat,
    RichPagesNoteKind, RichPagesNoteNumbering, RichPagesNotes, RichParagraph, RichProperties,
    RichRun, RichSectionBreak, RichToc, RichTocSource, MAX_PAGE_START,
};

use super::{as_object, field, invalid, opt_bool, opt_bounded, opt_str, JsonObject};

/// The field and bookmark marks of one run.
#[derive(Default)]
pub(crate) struct RunWord {
    pub field_code: Option<String>,
    pub bookmark_start: Option<String>,
    pub bookmark_end: Option<String>,
}

fn bookmark(run: &JsonObject, key: &str) -> Result<Option<String>, ConsorsOfficeError> {
    match opt_str(run, key)?.filter(|n| !n.is_empty()) {
        None => Ok(None),
        Some(name) => safe_bookmark_name(name).map(Some).ok_or_else(|| {
            invalid(format!(
                "구조화 저장: '{key}'는 올바른 책갈피 이름이어야 합니다."
            ))
        }),
    }
}

pub(crate) fn parse_run_word(run: &JsonObject) -> Result<RunWord, ConsorsOfficeError> {
    let field_code = match opt_str(run, "fieldCode")?.filter(|c| !c.is_empty()) {
        None => None,
        Some(code) => Some(
            safe_field_code(code)
                .ok_or_else(|| invalid("구조화 저장: 'fieldCode'는 허용된 필드여야 합니다."))?,
        ),
    };
    Ok(RunWord {
        field_code,
        bookmark_start: bookmark(run, "bookmarkStart")?,
        bookmark_end: bookmark(run, "bookmarkEnd")?,
    })
}

pub(crate) fn write_run_word(out: &mut String, r: &RichRun) {
    for (key, value) in [
        ("fieldCode", &r.field_code),
        ("bookmarkStart", &r.bookmark_start),
        ("bookmarkEnd", &r.bookmark_end),
    ] {
        if let Some(v) = value {
            let _ = write!(out, ",\"{key}\":");
            push_json_str(out, v);
        }
    }
    super::convert_structured_blocks::write_run_math(out, r);
}

/// `"caption"` and `"sectionBreak"` of a paragraph.
pub(crate) fn parse_paragraph_word(
    obj: &JsonObject,
) -> Result<(bool, Option<RichSectionBreak>), ConsorsOfficeError> {
    let section_break = match opt_str(obj, "sectionBreak")?.filter(|s| !s.is_empty()) {
        None => None,
        Some(name) => Some(
            RichSectionBreak::from_wire_name(name)
                .ok_or_else(|| invalid(format!("구조화 저장: 알 수 없는 구역 나누기 '{name}'")))?,
        ),
    };
    Ok((opt_bool(obj, "caption")?, section_break))
}

/// The wire number of the letter line of an index in `"toc"` (0 is the title, 1 to 9 an entry level).
const TOC_GROUP_WIRE: u64 = 10;

/// `"toc"` (the role in a generated block) and `"tocSource"` (what the block lists: `{"kind":"captions","label"}` or
/// `{"kind":"index","columns","rightAlign"}`; none for the headings). A source on a paragraph without a role, a value
/// past the bounds or an unknown kind rejects the save.
pub(crate) fn parse_toc(
    obj: &JsonObject,
) -> Result<(Option<RichToc>, Option<Box<RichTocSource>>), ConsorsOfficeError> {
    let toc = match field(obj, "toc") {
        None => None,
        Some(v) => Some(
            v.as_u64()
                .filter(|n| *n <= TOC_GROUP_WIRE)
                .map(|n| match n {
                    0 => RichToc::Title,
                    TOC_GROUP_WIRE => RichToc::Group,
                    level => RichToc::Entry(level as u8),
                })
                .ok_or_else(|| invalid("구조화 저장: 'toc'는 0~10 정수여야 합니다."))?,
        ),
    };
    let source = match field(obj, "tocSource") {
        None => None,
        Some(_) if toc.is_none() => {
            return Err(invalid(
                "구조화 저장: 'tocSource'는 목차 문단에만 쓸 수 있습니다.",
            ))
        }
        Some(v) => {
            let source = as_object(v, "tocSource")?;
            match opt_str(source, "kind")? {
                Some("captions") => RichTocSource::Captions {
                    label: opt_str(source, "label")?.unwrap_or_default().to_string(),
                    switches: opt_str(source, "switches")?.map(str::to_string),
                },
                Some("index") => RichTocSource::Index {
                    columns: opt_bounded(source, "columns", 1, 255)?.unwrap_or(1) as u8,
                    right_align: opt_bool(source, "rightAlign")?,
                    switches: opt_str(source, "switches")?.map(str::to_string),
                },
                Some("bibliography") => RichTocSource::Bibliography {
                    switches: opt_str(source, "switches")?.map(str::to_string),
                },
                _ => return Err(invalid("구조화 저장: 'tocSource.kind'를 알 수 없습니다.")),
            }
            .checked()
            .map(|checked| Some(Box::new(checked)))
            .ok_or_else(|| invalid("구조화 저장: 'tocSource'가 범위를 벗어났습니다."))?
        }
    };
    if matches!(toc, Some(RichToc::Group))
        && !matches!(source.as_deref(), Some(RichTocSource::Index { .. }))
    {
        return Err(invalid(
            "구조화 저장: 'toc' 10은 색인 블록에만 쓸 수 있습니다.",
        ));
    }
    Ok((toc, source))
}

/// `"toc"` and `"tocSource"` of the open JSON.
pub(crate) fn write_toc(out: &mut String, p: &RichParagraph) {
    match p.toc {
        Some(RichToc::Title) => out.push_str(",\"toc\":0"),
        Some(RichToc::Entry(level)) => {
            let _ = write!(out, ",\"toc\":{level}");
        }
        Some(RichToc::Group) => {
            let _ = write!(out, ",\"toc\":{TOC_GROUP_WIRE}");
        }
        None => return,
    }
    match p.block_source() {
        RichTocSource::Headings => {}
        RichTocSource::Captions { label, switches } => {
            out.push_str(",\"tocSource\":{\"kind\":\"captions\",\"label\":");
            push_json_str(out, label);
            write_switches(out, switches.as_deref());
        }
        RichTocSource::Index {
            columns,
            right_align,
            switches,
        } => {
            let _ = write!(
                out,
                ",\"tocSource\":{{\"kind\":\"index\",\"columns\":{columns},\"rightAlign\":{right_align}"
            );
            write_switches(out, switches.as_deref());
        }
        RichTocSource::Bibliography { switches } => {
            out.push_str(",\"tocSource\":{\"kind\":\"bibliography\"");
            write_switches(out, switches.as_deref());
        }
    }
}

/// The kept switches of a block's instruction and the end of its `tocSource` object.
fn write_switches(out: &mut String, switches: Option<&str>) {
    if let Some(text) = switches {
        out.push_str(",\"switches\":");
        push_json_str(out, text);
    }
    out.push('}');
}

/// The paragraph flags of the open JSON: `pageBreakBefore`, `caption` and `sectionBreak`.
pub(crate) fn write_paragraph_word(out: &mut String, p: &RichParagraph) {
    if p.page_break_before {
        out.push_str(",\"pageBreakBefore\":true");
    }
    if p.keep_next {
        out.push_str(",\"keepNext\":true");
    }
    if p.keep_lines {
        out.push_str(",\"keepLines\":true");
    }
    if p.widow_control {
        out.push_str(",\"widowControl\":true");
    }
    if p.caption {
        out.push_str(",\"caption\":true");
    }
    if let Some(kind) = p.section_break {
        let _ = write!(out, ",\"sectionBreak\":\"{}\"", kind.wire_name());
    }
    super::convert_structured_blocks::write_paragraph_blocks(
        out,
        p,
        crate::convert_open::write_paragraph,
    );
}

pub(crate) fn parse_properties(entries: &JsonObject) -> Result<RichProperties, ConsorsOfficeError> {
    let Some(value) = field(entries, "properties") else {
        return Ok(RichProperties::default());
    };
    let obj = as_object(value, "properties")?;
    let text = |key: &str| -> Result<String, ConsorsOfficeError> {
        let raw = opt_str(obj, key)?.unwrap_or_default();
        if raw.len() > MAX_PROPERTY_BYTES * 4 {
            return Err(invalid(format!(
                "구조화 저장: 'properties.{key}'가 너무 깁니다."
            )));
        }
        Ok(raw.to_string())
    };
    Ok(RichProperties {
        title: text("title")?,
        author: text("author")?,
        subject: text("subject")?,
        keywords: text("keywords")?,
        comments: text("comments")?,
    }
    .bounded())
}

fn line_numbers(entries: &JsonObject) -> Result<Option<RichLineNumbers>, ConsorsOfficeError> {
    let Some(value) = field(entries, "lineNumbers") else {
        return Ok(None);
    };
    let obj = as_object(value, "lineNumbers")?;
    let number = |key: &str, min: i64, default: u32| -> Result<u32, ConsorsOfficeError> {
        Ok(
            opt_bounded(obj, key, min, i64::from(MAX_LINE_NUMBER_VALUE))?
                .map_or(default, |v| v as u32),
        )
    };
    let restart = match opt_str(obj, "restart")?.filter(|r| !r.is_empty()) {
        None => RichLineNumberRestart::default(),
        Some(name) => RichLineNumberRestart::from_wire_name(name).ok_or_else(|| {
            invalid(format!(
                "구조화 저장: 알 수 없는 줄 번호 다시 시작 '{name}'"
            ))
        })?,
    };
    RichLineNumbers {
        start: number("start", 0, 1)?,
        count_by: number("countBy", 1, 1)?,
        distance_twips: number("distance", 0, 0)?,
        restart,
    }
    .checked()
    .map(Some)
    .ok_or_else(|| invalid("구조화 저장: 'lineNumbers'가 범위를 벗어났습니다."))
}

fn hyphenation(entries: &JsonObject) -> Result<Option<RichHyphenation>, ConsorsOfficeError> {
    let Some(value) = field(entries, "hyphenation") else {
        return Ok(None);
    };
    let obj = as_object(value, "hyphenation")?;
    if !opt_bool(obj, "auto")? {
        return Ok(None);
    }
    let caps = match field(obj, "caps") {
        None => true,
        Some(_) => opt_bool(obj, "caps")?,
    };
    let zone_twips =
        opt_bounded(obj, "zoneTwips", 1, i64::from(MAX_HYPHEN_ZONE_TWIPS))?.map(|v| v as u32);
    let limit = opt_bounded(obj, "limit", 0, i64::from(MAX_HYPHEN_LIMIT))?
        .map(|v| v as u16)
        .filter(|&l| l > 0);
    RichHyphenation {
        auto: true,
        caps,
        zone_twips,
        limit,
    }
    .checked()
    .map(Some)
    .ok_or_else(|| invalid("구조화 저장: 'hyphenation'이 범위를 벗어났습니다."))
}

fn pages_notes(entries: &JsonObject) -> Result<Option<RichPagesNotes>, ConsorsOfficeError> {
    let Some(value) = field(entries, "pagesNotes") else {
        return Ok(None);
    };
    let obj = as_object(value, "pagesNotes")?;
    let kind = match opt_str(obj, "kind")?.filter(|v| !v.is_empty()) {
        None => RichPagesNoteKind::default(),
        Some(name) => RichPagesNoteKind::from_wire_name(name)
            .ok_or_else(|| invalid(format!("구조화 저장: 알 수 없는 Pages 각주 종류 '{name}'")))?,
    };
    let format = match opt_str(obj, "format")?.filter(|v| !v.is_empty()) {
        None => RichPagesNoteFormat::default(),
        Some(name) => RichPagesNoteFormat::from_wire_name(name)
            .ok_or_else(|| invalid(format!("구조화 저장: 알 수 없는 Pages 각주 포맷 '{name}'")))?,
    };
    let numbering = match opt_str(obj, "numbering")?.filter(|v| !v.is_empty()) {
        None => RichPagesNoteNumbering::default(),
        Some(name) => RichPagesNoteNumbering::from_wire_name(name).ok_or_else(|| {
            invalid(format!(
                "구조화 저장: 알 수 없는 Pages 각주 번호 매기기 '{name}'"
            ))
        })?,
    };
    let notes = RichPagesNotes {
        kind,
        format,
        numbering,
    };
    Ok((!notes.is_default()).then_some(notes))
}

fn page_start(entries: &JsonObject) -> Result<Option<u16>, ConsorsOfficeError> {
    Ok(opt_bounded(entries, "pageStart", 1, i64::from(MAX_PAGE_START))?.map(|v| v as u16))
}

fn document_language(
    entries: &JsonObject,
) -> Result<Option<RichDocumentLanguage>, ConsorsOfficeError> {
    match opt_str(entries, "language")?.filter(|s| !s.is_empty()) {
        None => Ok(None),
        Some(name) => RichDocumentLanguage::from_wire_name(name)
            .map(Some)
            .ok_or_else(|| invalid(format!("구조화 저장: 알 수 없는 교정 언어 '{name}'"))),
    }
}

/// Word-style document settings parsed from a save payload.
pub(crate) struct DocumentWordMeta {
    pub properties: RichProperties,
    pub line_numbers: Option<RichLineNumbers>,
    pub watermark: Option<String>,
    pub hyphenation: Option<RichHyphenation>,
    pub pages_notes: Option<RichPagesNotes>,
    pub page_start: Option<u16>,
    pub language: Option<RichDocumentLanguage>,
}

/// Parses `(properties, lineNumbers, watermark, hyphenation, pagesNotes, pageStart)` of a document payload.
pub(crate) fn parse_document_word(
    entries: &JsonObject,
) -> Result<DocumentWordMeta, ConsorsOfficeError> {
    let watermark = opt_str(entries, "watermark")?.and_then(safe_watermark_text);
    Ok(DocumentWordMeta {
        properties: parse_properties(entries)?,
        line_numbers: line_numbers(entries)?,
        watermark,
        hyphenation: hyphenation(entries)?,
        pages_notes: pages_notes(entries)?,
        page_start: page_start(entries)?,
        language: document_language(entries)?,
    })
}

/// Appends `,"properties":{…}` to an open JSON payload when `props` has non-empty fields.
pub(crate) fn write_properties_json(out: &mut String, props: &RichProperties, include_title: bool) {
    let fields: [(&str, &str); 5] = [
        ("title", if include_title { &props.title } else { "" }),
        ("author", &props.author),
        ("subject", &props.subject),
        ("keywords", &props.keywords),
        ("comments", &props.comments),
    ];
    if fields.iter().all(|(_, v)| v.is_empty()) {
        return;
    }
    out.push_str(",\"properties\":{");
    let mut first = true;
    for (key, value) in fields {
        if value.is_empty() {
            continue;
        }
        if !first {
            out.push(',');
        }
        first = false;
        let _ = write!(out, "\"{key}\":");
        push_json_str(out, value);
    }
    out.push('}');
}

/// `,"properties":{…},"lineNumbers":{…},"watermark":"…"` of the open JSON, each when the document has it.
pub(crate) fn write_doc_word(out: &mut String, doc: &RichDocument) {
    write_properties_json(out, &doc.properties, false);
    if let Some(n) = doc.page_frame.line_numbers {
        let _ = write!(
            out,
            ",\"lineNumbers\":{{\"start\":{},\"countBy\":{},\"distance\":{},\"restart\":\"{}\"}}",
            n.start,
            n.count_by,
            n.distance_twips,
            n.restart.wire_name()
        );
    }
    if let Some(text) = &doc.page_frame.watermark {
        out.push_str(",\"watermark\":");
        push_json_str(out, text);
    }
    if let Some(h) = doc.page_frame.hyphenation.filter(|h| h.auto) {
        let _ = write!(out, ",\"hyphenation\":{{\"auto\":true,\"caps\":{}", h.caps);
        if let Some(zone) = h.zone_twips {
            let _ = write!(out, ",\"zoneTwips\":{zone}");
        }
        if let Some(limit) = h.limit.filter(|&l| l > 0) {
            let _ = write!(out, ",\"limit\":{limit}");
        }
        out.push('}');
    }
    if let Some(pn) = doc.page_frame.pages_notes.filter(|n| !n.is_default()) {
        let _ = write!(
            out,
            ",\"pagesNotes\":{{\"kind\":\"{}\",\"format\":\"{}\",\"numbering\":\"{}\"}}",
            pn.kind.wire_name(),
            pn.format.wire_name(),
            pn.numbering.wire_name()
        );
    }
    if let Some(start) = doc
        .page_frame
        .page_start
        .filter(|&n| (1..=MAX_PAGE_START).contains(&n))
    {
        let _ = write!(out, ",\"pageStart\":{start}");
    }
    if let Some(language) = doc.language {
        let _ = write!(out, ",\"language\":\"{}\"", language.wire_name());
    }
    crate::page_look_json::write_page_look(out, &doc.page_frame);
    super::convert_structured_blocks::write_doc_blocks(out, doc);
    super::convert_structured_bibliography::write_bibliography(out, doc);
    super::convert_structured_design::write_doc_design(out, doc);
}
