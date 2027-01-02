//! Pure-Rust ECMA-376 `<b:Sources>` bibliography helpers and tabular mail-merge over DOCX.
//!
//! Replaces `docx4`'s bibliography and mail-merge adapters directly on `crate::rich_bibliography`,
//! `super::opc`, and `super::wml` with zero `docx4` crate dependencies.

use std::collections::BTreeMap;

use crate::rich_bibliography::{read_docx_bibliography, RichBibliography, RichPerson, RichSource};
use crate::{ConsorsOfficeError, XmlSanitizer, ZipArchiveCodec};

use super::wml::{Block, Docx, InlineNode, Paragraph, Run, RunItem};
use super::{open_docx_checked, PD262_MAX_MAIL_MERGE_RECORDS};

/// Bibliography citation formatting style.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BibliographyStyle {
    Apa,
    Mla,
    Chicago,
    Ieee,
    Gost,
    Iso690,
    Gb7714,
    Harvard,
    Sist02,
    Turabian,
}

impl BibliographyStyle {
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Apa => "APA",
            Self::Mla => "MLA",
            Self::Chicago => "Chicago",
            Self::Ieee => "IEEE",
            Self::Gost => "GOST",
            Self::Iso690 => "ISO690",
            Self::Gb7714 => "GB7714",
            Self::Harvard => "Harvard",
            Self::Sist02 => "SIST02",
            Self::Turabian => "Turabian",
        }
    }
}

/// Bibliography catalog parsed from a DOCX package's `customXml/*.xml` `<b:Sources>` part.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct BibliographyCatalog {
    pub style: String,
    pub sources: Vec<RichSource>,
}

impl From<RichBibliography> for BibliographyCatalog {
    fn from(b: RichBibliography) -> Self {
        Self {
            style: b.style,
            sources: b.sources,
        }
    }
}

impl BibliographyCatalog {
    fn to_rich(&self) -> RichBibliography {
        RichBibliography {
            style: self.style.clone(),
            sources: self.sources.clone(),
        }
    }
}

/// Reads the ECMA-376 `<b:Sources>` bibliography catalog from `.docx` bytes.
pub fn parse_docx_bibliography(
    docx_bytes: &[u8],
) -> Result<Option<BibliographyCatalog>, ConsorsOfficeError> {
    let docx = open_docx_checked(docx_bytes)?;
    let mut parts: Vec<(&str, &str)> = Vec::new();
    for (path, payload) in &docx.package.entries {
        if path.starts_with("customXml/") && path.ends_with(".xml") {
            if let Ok(xml) = std::str::from_utf8(payload.bytes()) {
                parts.push((path.as_str(), xml));
            }
        }
    }
    if parts.is_empty() {
        return Ok(None);
    }
    let (bib, _) = read_docx_bibliography(&parts);
    Ok(bib.map(BibliographyCatalog::from))
}

/// Writes an ECMA-376 `<b:Sources>` bibliography catalog into `.docx` bytes.
pub fn set_docx_bibliography(
    docx_bytes: &[u8],
    catalog: &BibliographyCatalog,
) -> Result<Vec<u8>, ConsorsOfficeError> {
    let docx = open_docx_checked(docx_bytes)?;
    let rich_bib = catalog.to_rich();
    let bib_parts = rich_bib.docx_parts();

    let mut map: BTreeMap<String, Vec<u8>> = docx
        .package
        .entries
        .iter()
        .map(|(k, v)| (k.clone(), v.bytes().to_vec()))
        .collect();
    for (path, data) in bib_parts.entries {
        map.insert(path, data);
    }
    let entries: Vec<(String, Vec<u8>)> = map.into_iter().collect();
    ZipArchiveCodec::pack_compressed(&entries)
}

fn format_author_short(src: &RichSource) -> String {
    if let Some(first) = src.authors.first() {
        let name = format!("{}{}", first.last, first.first);
        let trimmed = name.trim();
        if !trimmed.is_empty() {
            return trimmed.to_string();
        }
    }
    if let Some(ref corp) = src.corporate {
        let trimmed = corp.trim();
        if !trimmed.is_empty() {
            return trimmed.to_string();
        }
    }
    src.tag.clone()
}

fn field_val<'a>(src: &'a RichSource, key: &str) -> Option<&'a str> {
    src.fields
        .iter()
        .find(|(k, _)| k.eq_ignore_ascii_case(key))
        .map(|(_, v)| v.as_str())
}

fn format_citation(src: &RichSource, _style: &str) -> String {
    let author = format_author_short(src);
    match field_val(src, "Year") {
        Some(year) if !year.trim().is_empty() => format!("({author}, {})", year.trim()),
        _ => format!("({author})"),
    }
}

fn format_bibliography_entry(src: &RichSource, _style: &str) -> String {
    let author = if !src.authors.is_empty() {
        src.authors
            .iter()
            .map(|p: &RichPerson| format!("{}{}", p.last, p.first).trim().to_string())
            .filter(|s| !s.is_empty())
            .collect::<Vec<_>>()
            .join(", ")
    } else {
        format_author_short(src)
    };
    let year = field_val(src, "Year").unwrap_or("").trim();
    let title = field_val(src, "Title").unwrap_or("").trim();
    let publisher = field_val(src, "Publisher").unwrap_or("").trim();
    let mut out = String::new();
    if !author.is_empty() {
        out.push_str(&author);
        out.push_str(". ");
    }
    if !year.is_empty() {
        out.push('(');
        out.push_str(year);
        out.push_str("). ");
    }
    if !title.is_empty() {
        out.push_str(title);
        out.push('.');
    }
    if !publisher.is_empty() {
        out.push(' ');
        out.push_str(publisher);
        out.push('.');
    }
    out.trim().to_string()
}

/// Updates `CITATION` and `BIBLIOGRAPHY` field display runs in `.docx` bytes from its `b:Sources`.
pub fn update_docx_bibliography_fields(
    docx_bytes: &[u8],
    style_override: Option<BibliographyStyle>,
) -> Result<(Vec<u8>, usize), ConsorsOfficeError> {
    let docx = open_docx_checked(docx_bytes)?;
    let Some(catalog) = parse_docx_bibliography(docx_bytes)? else {
        return Ok((docx_bytes.to_vec(), 0));
    };
    let style = style_override
        .map(BibliographyStyle::as_str)
        .unwrap_or(&catalog.style);
    let by_tag: BTreeMap<&str, &RichSource> = catalog
        .sources
        .iter()
        .map(|s| (s.tag.as_str(), s))
        .collect();

    let main_part = docx.package.main_document_part_name();
    let main_bytes = docx.package.part_bytes(&main_part).ok_or_else(|| {
        ConsorsOfficeError::CorruptedContainer(
            "DOCX 컨테이너에 본문 파트(word/document.xml)가 없습니다.".to_string(),
        )
    })?;
    let xml = std::str::from_utf8(main_bytes)
        .map_err(|_| ConsorsOfficeError::InvalidUtf8("word/document.xml UTF-8 오류".to_string()))?;

    let mut updated_count = 0usize;
    let mut new_xml = xml.to_string();

    // Update CITATION field cached text spans following `CITATION <tag>` instructions.
    for (tag, src) in &by_tag {
        let citation_text = format_citation(src, style);
        let escaped = XmlSanitizer::escape(&citation_text);
        if let Some(updated) = replace_field_cached_text(&new_xml, "CITATION", Some(tag), &escaped)
        {
            new_xml = updated.0;
            updated_count += updated.1;
        }
    }

    // Update BIBLIOGRAPHY field if present.
    if !catalog.sources.is_empty() {
        let bib_text = catalog
            .sources
            .iter()
            .map(|s| format_bibliography_entry(s, style))
            .collect::<Vec<_>>()
            .join("\n");
        let escaped = XmlSanitizer::escape(&bib_text);
        if let Some(updated) = replace_field_cached_text(&new_xml, "BIBLIOGRAPHY", None, &escaped) {
            new_xml = updated.0;
            updated_count += updated.1;
        }
    }

    let mut entries: Vec<(String, Vec<u8>)> = docx
        .package
        .entries
        .iter()
        .map(|(k, v)| {
            if k == &main_part {
                (k.clone(), new_xml.as_bytes().to_vec())
            } else {
                (k.clone(), v.bytes().to_vec())
            }
        })
        .collect();
    if entries.is_empty() {
        entries.push((main_part, new_xml.into_bytes()));
    }
    let out = ZipArchiveCodec::pack_compressed(&entries)?;
    Ok((out, updated_count))
}

/// Replaces the first `<w:t ...>...</w:t>` payload inside complex fields (`fldChar`
/// `begin`..`separate`..`end`) whose `instrText` starts with `keyword` (and optional `arg`).
fn replace_field_cached_text(
    xml: &str,
    keyword: &str,
    arg: Option<&str>,
    replacement_escaped: &str,
) -> Option<(String, usize)> {
    let mut out = String::with_capacity(xml.len() + 64);
    let mut cursor = 0usize;
    let mut count = 0usize;
    let needle = "w:instrText";

    while let Some(rel) = xml[cursor..].find(needle) {
        let tag_start = cursor + rel;
        let Some(gt) = xml[tag_start..].find('>') else {
            break;
        };
        let content_start = tag_start + gt + 1;
        let Some(close_rel) = xml[content_start..].find("</w:instrText>") else {
            break;
        };
        let instr = xml[content_start..content_start + close_rel].trim();
        let mut parts = instr.split_ascii_whitespace();
        let kw_match = parts
            .next()
            .is_some_and(|w| w.eq_ignore_ascii_case(keyword));
        let arg_match = match arg {
            Some(expected) => parts.next().is_some_and(|w| w == expected),
            None => true,
        };
        if !kw_match || !arg_match {
            let next_pos = content_start + close_rel + "</w:instrText>".len();
            out.push_str(&xml[cursor..next_pos]);
            cursor = next_pos;
            continue;
        }
        // Locate subsequent `separate` then first `<w:t` before `end`.
        let after_instr = content_start + close_rel + "</w:instrText>".len();
        let Some(sep_rel) = xml[after_instr..].find("separate") else {
            out.push_str(&xml[cursor..after_instr]);
            cursor = after_instr;
            continue;
        };
        let after_sep = after_instr + sep_rel + "separate".len();
        let end_limit = xml[after_sep..]
            .find("fldCharType=\"end\"")
            .or_else(|| xml[after_sep..].find("fldCharType='end'"))
            .map_or(xml.len(), |r| after_sep + r);
        if let Some(t_rel) = xml[after_sep..end_limit].find("<w:t") {
            let t_open = after_sep + t_rel;
            if let Some(t_gt) = xml[t_open..end_limit].find('>') {
                let t_body = t_open + t_gt + 1;
                if let Some(t_close) = xml[t_body..end_limit].find("</w:t>") {
                    out.push_str(&xml[cursor..t_body]);
                    out.push_str(replacement_escaped);
                    cursor = t_body + t_close;
                    count += 1;
                    continue;
                }
            }
        }
        out.push_str(&xml[cursor..after_sep]);
        cursor = after_sep;
    }

    if count == 0 {
        return None;
    }
    out.push_str(&xml[cursor..]);
    Some((out, count))
}

/// One materialized document emitted by [`execute_docx_mail_merge`].
#[derive(Debug, Clone)]
pub struct MergedDocument {
    pub paragraphs: Vec<String>,
}

impl MergedDocument {
    #[must_use]
    pub fn plain_text(&self) -> String {
        self.paragraphs.join("\n")
    }
}

/// Result of executing a tabular mail-merge over a `.docx` template.
#[derive(Debug, Clone)]
pub struct TabularMailMergeResult {
    pub records_emitted: usize,
    pub per_record_documents: Vec<MergedDocument>,
}

/// Executes a tabular mail-merge (`MERGEFIELD`, `IF`, `NEXT`, `NEXTIF`, `SKIPIF`) over `.docx`
/// bytes, clamping `max_records` to [`PD262_MAX_MAIL_MERGE_RECORDS`].
pub fn execute_docx_mail_merge(
    docx_bytes: &[u8],
    rows: &[BTreeMap<String, String>],
    max_records: usize,
) -> Result<TabularMailMergeResult, ConsorsOfficeError> {
    let docx = open_docx_checked(docx_bytes)?;
    let cap = max_records.min(PD262_MAX_MAIL_MERGE_RECORDS);
    if rows.len() > cap {
        return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
            "메일 병합 레코드 수({})가 보안 상한({cap})을 초과했습니다.",
            rows.len()
        )));
    }

    let mut per_record_documents = Vec::with_capacity(rows.len());
    let mut row_idx = 0usize;
    while row_idx < rows.len() {
        let mut current_idx = row_idx;
        let mut skipped = false;
        let mut rendered_paragraphs = Vec::new();
        for blk in &docx.document.body.blocks {
            if let Some(skip) =
                render_block_for_merge(blk, rows, &mut current_idx, &mut rendered_paragraphs)
            {
                if skip {
                    skipped = true;
                    break;
                }
            }
        }
        if !skipped {
            per_record_documents.push(MergedDocument {
                paragraphs: rendered_paragraphs,
            });
        }
        row_idx = current_idx + 1;
    }

    Ok(TabularMailMergeResult {
        records_emitted: per_record_documents.len(),
        per_record_documents,
    })
}

fn render_block_for_merge(
    blk: &Block,
    rows: &[BTreeMap<String, String>],
    row_idx: &mut usize,
    out: &mut Vec<String>,
) -> Option<bool> {
    match blk {
        Block::Paragraph(p) => {
            let (text, skip) = render_paragraph_for_merge(p, rows, row_idx);
            if skip {
                return Some(true);
            }
            if !text.is_empty() {
                out.push(text);
            }
            Some(false)
        }
        Block::Table(tbl) => {
            for r in &tbl.rows {
                for c in &r.cells {
                    for cb in &c.blocks {
                        if render_block_for_merge(cb, rows, row_idx, out) == Some(true) {
                            return Some(true);
                        }
                    }
                }
            }
            Some(false)
        }
        Block::Sdt(sdt) => {
            for sb in &sdt.blocks {
                if render_block_for_merge(sb, rows, row_idx, out) == Some(true) {
                    return Some(true);
                }
            }
            Some(false)
        }
        Block::Opaque(_) => None,
    }
}

fn render_paragraph_for_merge(
    p: &Paragraph,
    rows: &[BTreeMap<String, String>],
    row_idx: &mut usize,
) -> (String, bool) {
    let mut out = String::new();
    let mut in_instr = false;
    let mut instr_buf = String::new();
    let mut suppress_result = false;
    let mut skip_record = false;

    for inl in &p.inlines {
        match inl {
            InlineNode::Run(r) => {
                process_merge_run(
                    r,
                    rows,
                    row_idx,
                    &mut out,
                    &mut in_instr,
                    &mut instr_buf,
                    &mut suppress_result,
                    &mut skip_record,
                );
                if skip_record {
                    return (String::new(), true);
                }
            }
            InlineNode::SimpleField(sf) => {
                if let Some((val, skip)) = eval_merge_instruction(&sf.instr, rows, row_idx) {
                    if skip {
                        return (String::new(), true);
                    }
                    out.push_str(&val);
                } else {
                    out.push_str(&sf.plain_text());
                }
            }
            InlineNode::Hyperlink(h) => {
                for ch in &h.children {
                    if let InlineNode::Run(r) = ch {
                        process_merge_run(
                            r,
                            rows,
                            row_idx,
                            &mut out,
                            &mut in_instr,
                            &mut instr_buf,
                            &mut suppress_result,
                            &mut skip_record,
                        );
                    }
                }
            }
            _ => {}
        }
    }

    (out, skip_record)
}

#[expect(
    clippy::too_many_arguments,
    reason = "stateful mail-merge field evaluation across Word run items"
)]
fn process_merge_run(
    r: &Run,
    rows: &[BTreeMap<String, String>],
    row_idx: &mut usize,
    out: &mut String,
    in_instr: &mut bool,
    instr_buf: &mut String,
    suppress_result: &mut bool,
    skip_record: &mut bool,
) {
    for item in &r.items {
        match item {
            RunItem::Text(t) => {
                if !*suppress_result && !*in_instr {
                    out.push_str(t);
                }
            }
            RunItem::Tab => {
                if !*suppress_result && !*in_instr {
                    out.push('\t');
                }
            }
            RunItem::Break(_) => {
                if !*suppress_result && !*in_instr {
                    out.push('\n');
                }
            }
            RunItem::Opaque(el) => match el.local_name() {
                "fldChar" => match el.attr("w:fldCharType") {
                    Some("begin") => {
                        *in_instr = true;
                        instr_buf.clear();
                        *suppress_result = false;
                    }
                    Some("separate") => {
                        *in_instr = false;
                        if let Some((val, skip)) = eval_merge_instruction(instr_buf, rows, row_idx)
                        {
                            if skip {
                                *skip_record = true;
                                return;
                            }
                            out.push_str(&val);
                            *suppress_result = true;
                        }
                    }
                    Some("end") => {
                        if *in_instr {
                            if let Some((val, skip)) =
                                eval_merge_instruction(instr_buf, rows, row_idx)
                            {
                                if skip {
                                    *skip_record = true;
                                    return;
                                }
                                out.push_str(&val);
                            }
                        }
                        *in_instr = false;
                        *suppress_result = false;
                        instr_buf.clear();
                    }
                    _ => {}
                },
                "instrText" => {
                    if *in_instr {
                        instr_buf.push_str(&el.text_concat());
                    }
                }
                _ => {}
            },
            _ => {}
        }
    }
}

fn eval_merge_instruction(
    instr: &str,
    rows: &[BTreeMap<String, String>],
    row_idx: &mut usize,
) -> Option<(String, bool)> {
    let trimmed = instr.trim();
    let mut tokens = trimmed.split_ascii_whitespace();
    let kw = tokens.next()?.to_ascii_uppercase();
    let record = rows.get(*row_idx)?;
    match kw.as_str() {
        "MERGEFIELD" => {
            let field = tokens.next()?.trim_matches('"');
            let val = record
                .get(field)
                .or_else(|| {
                    record
                        .iter()
                        .find(|(k, _)| k.eq_ignore_ascii_case(field))
                        .map(|(_, v)| v)
                })
                .cloned()
                .unwrap_or_default();
            Some((val, false))
        }
        "NEXT" => {
            if *row_idx + 1 < rows.len() {
                *row_idx += 1;
            }
            Some((String::new(), false))
        }
        "SKIPIF" => {
            let rest = trimmed[kw.len()..].trim();
            Some((String::new(), eval_simple_condition(rest, record)))
        }
        "NEXTIF" => {
            let rest = trimmed[kw.len()..].trim();
            if eval_simple_condition(rest, record) && *row_idx + 1 < rows.len() {
                *row_idx += 1;
            }
            Some((String::new(), false))
        }
        "IF" => {
            let rest = trimmed[kw.len()..].trim();
            let val = eval_if_expr(rest, record);
            Some((val, false))
        }
        _ => None,
    }
}

fn resolve_token_value(tok: &str, record: &BTreeMap<String, String>) -> String {
    let clean = tok.trim().trim_matches('"');
    record
        .get(clean)
        .cloned()
        .unwrap_or_else(|| clean.to_string())
}

fn eval_simple_condition(expr: &str, record: &BTreeMap<String, String>) -> bool {
    for op in ["<>", "!=", ">=", "<=", "=", ">", "<"] {
        if let Some((lhs, rhs)) = expr.split_once(op) {
            let l = resolve_token_value(lhs, record);
            let r = resolve_token_value(rhs, record);
            return match op {
                "=" => l == r,
                "<>" | "!=" => l != r,
                ">" => l > r,
                "<" => l < r,
                ">=" => l >= r,
                "<=" => l <= r,
                _ => false,
            };
        }
    }
    false
}

fn eval_if_expr(expr: &str, record: &BTreeMap<String, String>) -> String {
    // Parse `lhs op rhs "true_text" "false_text"`
    let parts: Vec<&str> = expr.split('"').collect();
    if parts.len() >= 4 {
        let cond = parts[0].trim();
        let true_val = parts[1];
        let false_val = parts.get(3).copied().unwrap_or("");
        if eval_simple_condition(cond, record) {
            return true_val.to_string();
        }
        return false_val.to_string();
    }
    String::new()
}

/// Ensures `Docx` is referenced cleanly by callers importing `bib_merge`.
#[allow(dead_code, reason = "helper re-exported for merge callers")]
pub(crate) fn docx_plain_text(doc: &Docx) -> String {
    doc.plain_text()
}
