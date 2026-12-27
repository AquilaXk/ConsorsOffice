//! Deterministic document redlining (`DocSuggestRedline`, `DocAddComment`) and template-field
//! filler for [`RichDocument`].
//!
//! Converts structured Copilot/MCP operations directly into native [`RichRun`] revisions
//! (`RichRevisionKind::Delete` / `RichRevisionKind::Insert`) and [`RichComment`] anchors so
//! downstream DOCX (OOXML `<w:del>/<w:ins>` + `<w:commentRange*>`) and HWPX (KS X 6101
//! `hp:trackChangeBegin/End` + `hp:fieldBegin type="MEMO"`) writers emit valid, deterministic XML
//! without the LLM ever touching raw XML.

use std::collections::HashMap;
use std::time::{SystemTime, UNIX_EPOCH};

use consorsoffice_formats::{
    ConsorsOfficeError, RichBlock, RichComment, RichDocument, RichParagraph, RichRevision,
    RichRevisionKind, RichRun, MAX_AUTHOR_BYTES, MAX_COMMENTS_PER_DOCUMENT, MAX_NOTE_TEXT_BYTES,
    MAX_REVISIONS_PER_DOCUMENT,
};

use super::op_types::CopilotOperation;

const DEFAULT_REDLINE_AUTHOR: &str = "ConsorsOffice Copilot";

/// Structured summary of one applied redline or review comment operation.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RedlineApplySummary {
    pub paragraph_index: usize,
    pub kind: &'static str,
    pub before: String,
    pub after: String,
    pub target_span: String,
    pub replacement: Option<String>,
    pub rationale_comment: Option<String>,
    pub author: String,
    pub delete_revision_id: Option<u32>,
    pub insert_revision_id: Option<u32>,
    pub comment_id: Option<u32>,
}

/// Structured diff entry for one deterministic template field replacement.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TemplateFillDiff {
    pub location: String,
    pub field_key: String,
    pub match_kind: &'static str,
    pub before: String,
    pub after: String,
}

fn utc_iso8601_now() -> String {
    let secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0u64, |d| d.as_secs());
    let days = (secs / 86_400) as i64;
    let rem = secs % 86_400;
    let hour = rem / 3_600;
    let min = (rem % 3_600) / 60;
    let sec = rem % 60;
    // Civil date from Unix epoch days (Howard Hinnant's algorithm, public domain).
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146_096) / 365;
    let y = (yoe as i64) + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = y + i64::from(m <= 2);
    format!("{year:04}-{m:02}-{d:02}T{hour:02}:{min:02}:{sec:02}Z")
}

#[inline]
fn is_deleted_run(run: &RichRun) -> bool {
    run.revision
        .as_ref()
        .is_some_and(|r| r.kind == RichRevisionKind::Delete)
}

#[inline]
fn is_active_text_run(run: &RichRun) -> bool {
    run.note_ref.is_none() && !is_deleted_run(run)
}

fn next_revision_id(doc: &RichDocument) -> Result<u32, ConsorsOfficeError> {
    let mut max_id = 0u32;
    let mut count = 0usize;
    for block in &doc.blocks {
        let RichBlock::Paragraph(p) = block else {
            continue;
        };
        for run in &p.runs {
            if let Some(rev) = &run.revision {
                max_id = max_id.max(rev.id);
                count = count.saturating_add(1);
            }
        }
    }
    if count >= MAX_REVISIONS_PER_DOCUMENT {
        return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
            "문서 변경 추적 개수가 허용 상한({MAX_REVISIONS_PER_DOCUMENT})에 도달했습니다."
        )));
    }
    max_id.checked_add(1).ok_or_else(|| {
        ConsorsOfficeError::ResourceBudgetExceeded("변경 추적 ID 범위를 초과했습니다.".to_string())
    })
}

fn next_comment_id(doc: &RichDocument) -> Result<u32, ConsorsOfficeError> {
    if doc.comments.len() >= MAX_COMMENTS_PER_DOCUMENT {
        return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
            "문서 메모/댓글 개수가 허용 상한({MAX_COMMENTS_PER_DOCUMENT})에 도달했습니다."
        )));
    }
    let mut max_id = 0u32;
    for c in &doc.comments {
        max_id = max_id.max(c.id);
    }
    for block in &doc.blocks {
        let RichBlock::Paragraph(p) = block else {
            continue;
        };
        for run in &p.runs {
            if let Some(cid) = run.comment_id {
                max_id = max_id.max(cid);
            }
        }
    }
    max_id.checked_add(1).ok_or_else(|| {
        ConsorsOfficeError::ResourceBudgetExceeded("메모/댓글 ID 범위를 초과했습니다.".to_string())
    })
}

struct ActiveRunSpan {
    run_index: usize,
    start: usize,
    end: usize,
}

fn collect_active_text(para: &RichParagraph) -> (String, Vec<ActiveRunSpan>) {
    let total_len: usize = para
        .runs
        .iter()
        .filter(|r| is_active_text_run(r))
        .map(|r| r.text.len())
        .sum();
    let mut active = String::with_capacity(total_len);
    let mut spans = Vec::with_capacity(para.runs.len());
    for (run_index, run) in para.runs.iter().enumerate() {
        if !is_active_text_run(run) {
            continue;
        }
        let start = active.len();
        active.push_str(&run.text);
        let end = active.len();
        spans.push(ActiveRunSpan {
            run_index,
            start,
            end,
        });
    }
    (active, spans)
}

fn find_unique_span(
    active: &str,
    target_span: &str,
    paragraph_index: usize,
) -> Result<(usize, usize), ConsorsOfficeError> {
    if target_span.trim().is_empty() {
        return Err(ConsorsOfficeError::InvalidArgument(format!(
            "문단 {paragraph_index}: target_span은 비어 있을 수 없습니다."
        )));
    }
    let mut matches = active.match_indices(target_span);
    let Some((first_start, _)) = matches.next() else {
        return Err(ConsorsOfficeError::InvalidArgument(format!(
            "문단 {paragraph_index}: 대상 문구(target_span)가 문단에서 일치하지 않습니다."
        )));
    };
    if matches.next().is_some() {
        return Err(ConsorsOfficeError::InvalidArgument(format!(
            "문단 {paragraph_index}: 대상 문구(target_span)가 문단에서 여러 번 일치해 모호합니다."
        )));
    }
    Ok((first_start, first_start + target_span.len()))
}

fn sanitize_author(raw: Option<&str>) -> Result<String, ConsorsOfficeError> {
    let Some(s) = raw.map(str::trim).filter(|s| !s.is_empty()) else {
        return Ok(DEFAULT_REDLINE_AUTHOR.to_string());
    };
    if s.len() > MAX_AUTHOR_BYTES || s.chars().any(char::is_control) {
        return Err(ConsorsOfficeError::InvalidArgument(
            "작성자(author) 값이 허용 길이를 초과했거나 제어 문자를 포함했습니다.".to_string(),
        ));
    }
    Ok(s.to_string())
}

fn sanitize_comment_text(raw: &str) -> Result<String, ConsorsOfficeError> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(ConsorsOfficeError::InvalidArgument(
            "메모/댓글 본문은 비어 있을 수 없습니다.".to_string(),
        ));
    }
    if trimmed.len() > MAX_NOTE_TEXT_BYTES
        || trimmed
            .chars()
            .any(|c| c.is_control() && !matches!(c, '\n' | '\r' | '\t'))
    {
        return Err(ConsorsOfficeError::InvalidArgument(
            "메모/댓글 본문이 허용 길이를 초과했거나 잘못된 제어 문자를 포함했습니다.".to_string(),
        ));
    }
    Ok(trimmed.to_string())
}

fn clone_run_slice(base: &RichRun, text: String) -> RichRun {
    RichRun {
        text,
        bookmark_start: None,
        bookmark_end: None,
        note_ref: None,
        ..base.clone()
    }
}

/// Deterministically applies a single [`CopilotOperation::DocSuggestRedline`] or
/// [`CopilotOperation::DocAddComment`] directly onto a [`RichDocument`].
///
/// Rejects missing, ambiguous, out-of-range, or non-paragraph targets Fail-Closed without mutating
/// `doc`.
pub fn apply_doc_redline_to_rich_document(
    doc: &mut RichDocument,
    op: &CopilotOperation,
) -> Result<RedlineApplySummary, ConsorsOfficeError> {
    match op {
        CopilotOperation::DocSuggestRedline {
            paragraph_index,
            target_span,
            replacement,
            rationale_comment,
            author,
        } => apply_suggest_redline(
            doc,
            *paragraph_index,
            target_span,
            replacement,
            rationale_comment.as_deref(),
            author.as_deref(),
        ),
        CopilotOperation::DocAddComment {
            paragraph_index,
            target_span,
            text,
            author,
        } => apply_add_comment(doc, *paragraph_index, target_span, text, author.as_deref()),
        _ => Err(ConsorsOfficeError::InvalidArgument(
            "apply_doc_redline_to_rich_document는 doc.suggest_redline 또는 doc.add_comment만 처리합니다."
                .to_string(),
        )),
    }
}

/// Transactionally applies a sequence of redline/comment operations to `doc`.
///
/// If any operation fails validation or span matching, `doc` remains completely unmodified.
pub fn apply_doc_redlines_to_rich_document(
    doc: &mut RichDocument,
    ops: &[CopilotOperation],
) -> Result<Vec<RedlineApplySummary>, ConsorsOfficeError> {
    if ops.is_empty() {
        return Ok(Vec::new());
    }
    let mut staged = doc.clone();
    let mut summaries = Vec::with_capacity(ops.len());
    for op in ops {
        summaries.push(apply_doc_redline_to_rich_document(&mut staged, op)?);
    }
    *doc = staged;
    Ok(summaries)
}

fn apply_suggest_redline(
    doc: &mut RichDocument,
    paragraph_index: usize,
    target_span: &str,
    replacement: &str,
    rationale_comment: Option<&str>,
    author: Option<&str>,
) -> Result<RedlineApplySummary, ConsorsOfficeError> {
    let author_clean = sanitize_author(author)?;
    let comment_clean = match rationale_comment.map(str::trim).filter(|s| !s.is_empty()) {
        Some(raw) => Some(sanitize_comment_text(raw)?),
        None => None,
    };

    let del_rev_id = next_revision_id(doc)?;
    let ins_rev_id = if replacement.is_empty() {
        None
    } else {
        Some(del_rev_id.checked_add(1).ok_or_else(|| {
            ConsorsOfficeError::ResourceBudgetExceeded(
                "변경 추적 ID 범위를 초과했습니다.".to_string(),
            )
        })?)
    };
    let comment_id = if comment_clean.is_some() {
        Some(next_comment_id(doc)?)
    } else {
        None
    };

    let Some(RichBlock::Paragraph(para)) = doc.blocks.get_mut(paragraph_index) else {
        return Err(ConsorsOfficeError::InvalidArgument(format!(
            "문단 인덱스 {paragraph_index}가 문서 범위를 벗어났거나 일반 문단이 아닙니다."
        )));
    };

    let (active_before, active_spans) = collect_active_text(para);
    let (match_start, match_end) = find_unique_span(&active_before, target_span, paragraph_index)?;
    let date = utc_iso8601_now();

    let mut span_by_run: HashMap<usize, (usize, usize)> =
        HashMap::with_capacity(active_spans.len());
    for span in &active_spans {
        span_by_run.insert(span.run_index, (span.start, span.end));
    }

    let del_rev = RichRevision {
        id: del_rev_id,
        kind: RichRevisionKind::Delete,
        author: author_clean.clone(),
        date: date.clone(),
    };
    let ins_rev = ins_rev_id.map(|id| RichRevision {
        id,
        kind: RichRevisionKind::Insert,
        author: author_clean.clone(),
        date: date.clone(),
    });

    let mut new_runs: Vec<RichRun> = Vec::with_capacity(para.runs.len() + 3);
    let mut insert_template: Option<RichRun> = None;
    let mut inserted_emitted = false;

    for (run_idx, run) in para.runs.iter().enumerate() {
        let Some(&(r_start, r_end)) = span_by_run.get(&run_idx) else {
            new_runs.push(run.clone());
            continue;
        };
        if r_end <= match_start || r_start >= match_end {
            new_runs.push(run.clone());
            continue;
        }
        let local_start = match_start.saturating_sub(r_start);
        let local_end = (match_end - r_start).min(run.text.len());

        if local_start > 0 {
            let mut prefix = run.clone();
            prefix.text = run.text[..local_start].to_string();
            prefix.bookmark_end = None;
            new_runs.push(prefix);
        }

        if insert_template.is_none() {
            insert_template = Some(run.clone());
        }

        let deleted_piece = &run.text[local_start..local_end];
        if !deleted_piece.is_empty() {
            let mut del_run = clone_run_slice(run, deleted_piece.to_string());
            del_run.revision = Some(del_rev.clone());
            if let Some(cid) = comment_id {
                del_run.comment_id = Some(cid);
            }
            new_runs.push(del_run);
        }

        // Emit the inserted replacement immediately after the final deleted slice of the matched span.
        if !inserted_emitted && r_end >= match_end {
            inserted_emitted = true;
            if let Some(ref rev) = ins_rev {
                let template = insert_template.as_ref().unwrap_or(run);
                let mut ins_run = clone_run_slice(template, replacement.to_string());
                ins_run.revision = Some(rev.clone());
                if let Some(cid) = comment_id {
                    ins_run.comment_id = Some(cid);
                }
                new_runs.push(ins_run);
            }
        }

        if local_end < run.text.len() {
            let mut suffix = run.clone();
            suffix.text = run.text[local_end..].to_string();
            suffix.bookmark_start = None;
            new_runs.push(suffix);
        }
    }

    para.runs = new_runs;
    let active_after = para.plain_text();
    doc.track_changes = true;
    if let (Some(cid), Some(comment_text)) = (comment_id, comment_clean.clone()) {
        doc.comments.push(RichComment {
            id: cid,
            author: author_clean.clone(),
            date,
            text: comment_text,
        });
    }

    Ok(RedlineApplySummary {
        paragraph_index,
        kind: "doc.suggest_redline",
        before: active_before,
        after: active_after,
        target_span: target_span.to_string(),
        replacement: Some(replacement.to_string()),
        rationale_comment: comment_clean,
        author: author_clean,
        delete_revision_id: Some(del_rev_id),
        insert_revision_id: ins_rev_id,
        comment_id,
    })
}

fn apply_add_comment(
    doc: &mut RichDocument,
    paragraph_index: usize,
    target_span: &str,
    text: &str,
    author: Option<&str>,
) -> Result<RedlineApplySummary, ConsorsOfficeError> {
    let author_clean = sanitize_author(author)?;
    let comment_clean = sanitize_comment_text(text)?;
    let cid = next_comment_id(doc)?;

    let Some(RichBlock::Paragraph(para)) = doc.blocks.get_mut(paragraph_index) else {
        return Err(ConsorsOfficeError::InvalidArgument(format!(
            "문단 인덱스 {paragraph_index}가 문서 범위를 벗어났거나 일반 문단이 아닙니다."
        )));
    };

    let (active_before, active_spans) = collect_active_text(para);
    let (match_start, match_end) = find_unique_span(&active_before, target_span, paragraph_index)?;
    let date = utc_iso8601_now();

    let mut span_by_run: HashMap<usize, (usize, usize)> =
        HashMap::with_capacity(active_spans.len());
    for span in &active_spans {
        span_by_run.insert(span.run_index, (span.start, span.end));
    }

    let mut new_runs: Vec<RichRun> = Vec::with_capacity(para.runs.len() + 2);
    for (run_idx, run) in para.runs.iter().enumerate() {
        let Some(&(r_start, r_end)) = span_by_run.get(&run_idx) else {
            new_runs.push(run.clone());
            continue;
        };
        if r_end <= match_start || r_start >= match_end {
            new_runs.push(run.clone());
            continue;
        }
        let local_start = match_start.saturating_sub(r_start);
        let local_end = (match_end - r_start).min(run.text.len());
        if local_start > 0 {
            let mut prefix = run.clone();
            prefix.text = run.text[..local_start].to_string();
            prefix.bookmark_end = None;
            new_runs.push(prefix);
        }
        let mut anchored = clone_run_slice(run, run.text[local_start..local_end].to_string());
        anchored.comment_id = Some(cid);
        new_runs.push(anchored);
        if local_end < run.text.len() {
            let mut suffix = run.clone();
            suffix.text = run.text[local_end..].to_string();
            suffix.bookmark_start = None;
            new_runs.push(suffix);
        }
    }

    para.runs = new_runs;
    let active_after = para.plain_text();
    doc.comments.push(RichComment {
        id: cid,
        author: author_clean.clone(),
        date,
        text: comment_clean.clone(),
    });

    Ok(RedlineApplySummary {
        paragraph_index,
        kind: "doc.add_comment",
        before: active_before,
        after: active_after,
        target_span: target_span.to_string(),
        replacement: None,
        rationale_comment: Some(comment_clean),
        author: author_clean,
        delete_revision_id: None,
        insert_revision_id: None,
        comment_id: Some(cid),
    })
}

fn extract_click_here_key(field_code: &str) -> Option<&str> {
    let trimmed = field_code.trim();
    let rest = trimmed.strip_prefix("CLICK_HERE")?;
    if !rest.is_empty() && !rest.starts_with(char::is_whitespace) {
        return None;
    }
    let dir = rest.trim();
    (!dir.is_empty()).then_some(dir)
}

fn replace_mustache_in_paragraph(
    para: &mut RichParagraph,
    field_map: &HashMap<&str, &str>,
    location: &str,
    diffs: &mut Vec<TemplateFillDiff>,
) {
    // Pass 1: HWPX CLICK_HERE click-here fields (preserves run formatting and field_code).
    for run in &mut para.runs {
        if !is_active_text_run(run) {
            continue;
        }
        let matched_key = run
            .field_code
            .as_deref()
            .and_then(extract_click_here_key)
            .and_then(|dir| {
                if field_map.contains_key(dir) {
                    Some(dir)
                } else {
                    let stripped = dir.trim_matches(|c| c == '{' || c == '}' || c == ' ');
                    field_map.contains_key(stripped).then_some(stripped)
                }
            });
        if let Some(key) = matched_key {
            if let Some(&val) = field_map.get(key) {
                let before = run.text.clone();
                run.text = val.to_string();
                diffs.push(TemplateFillDiff {
                    location: location.to_string(),
                    field_key: key.to_string(),
                    match_kind: "click_here",
                    before,
                    after: val.to_string(),
                });
            }
        }
    }

    // Pass 2: {{key}} mustache placeholders across single or split adjacent runs.
    loop {
        let (active, spans) = collect_active_text(para);
        let Some((open_start, close_end, key)) = find_first_mustache_match(&active, field_map)
        else {
            break;
        };
        let replacement = field_map[key.as_str()];
        let before = active[open_start..close_end].to_string();

        let mut span_by_run: HashMap<usize, (usize, usize)> = HashMap::with_capacity(spans.len());
        for span in &spans {
            span_by_run.insert(span.run_index, (span.start, span.end));
        }

        let mut new_runs: Vec<RichRun> = Vec::with_capacity(para.runs.len() + 1);
        let mut emitted = false;
        for (run_idx, run) in para.runs.iter().enumerate() {
            let Some(&(r_start, r_end)) = span_by_run.get(&run_idx) else {
                new_runs.push(run.clone());
                continue;
            };
            if r_end <= open_start || r_start >= close_end {
                new_runs.push(run.clone());
                continue;
            }
            let local_start = open_start.saturating_sub(r_start);
            let local_end = (close_end - r_start).min(run.text.len());
            if local_start > 0 {
                let mut prefix = run.clone();
                prefix.text = run.text[..local_start].to_string();
                prefix.bookmark_end = None;
                new_runs.push(prefix);
            }
            if !emitted {
                emitted = true;
                let replaced = clone_run_slice(run, replacement.to_string());
                new_runs.push(replaced);
            }
            if local_end < run.text.len() {
                let mut suffix = run.clone();
                suffix.text = run.text[local_end..].to_string();
                suffix.bookmark_start = None;
                new_runs.push(suffix);
            }
        }
        para.runs = new_runs;
        diffs.push(TemplateFillDiff {
            location: location.to_string(),
            field_key: key,
            match_kind: "placeholder",
            before,
            after: replacement.to_string(),
        });
    }
}

fn find_first_mustache_match(
    text: &str,
    field_map: &HashMap<&str, &str>,
) -> Option<(usize, usize, String)> {
    let mut pos = 0usize;
    while let Some(open_rel) = text[pos..].find("{{") {
        let open_start = pos + open_rel;
        let inner_start = open_start + 2;
        let close_rel = text[inner_start..].find("}}")?;
        let close_start = inner_start + close_rel;
        let inner = &text[inner_start..close_start];
        if let Some(nested) = inner.find("{{") {
            pos = inner_start + nested;
            continue;
        }
        let key = inner.trim();
        if !key.is_empty() && !key.contains(['\n', '\r']) && field_map.contains_key(key) {
            return Some((open_start, close_start + 2, key.to_string()));
        }
        pos = close_start + 2;
    }
    None
}

fn replace_mustache_in_plain_string(
    raw: &str,
    field_map: &HashMap<&str, &str>,
    location: &str,
    diffs: &mut Vec<TemplateFillDiff>,
) -> String {
    let mut cur = raw.to_string();
    while let Some((open_start, close_end, key)) = find_first_mustache_match(&cur, field_map) {
        let val = field_map[key.as_str()];
        let before = cur[open_start..close_end].to_string();
        cur.replace_range(open_start..close_end, val);
        diffs.push(TemplateFillDiff {
            location: location.to_string(),
            field_key: key,
            match_kind: "placeholder",
            before,
            after: val.to_string(),
        });
    }
    cur
}

/// Deterministically fills `{{key}}` placeholders and HWPX `CLICK_HERE` fields across paragraphs
/// and table cells without altering surrounding run/paragraph formatting.
pub fn apply_template_fields_to_rich_document(
    doc: &mut RichDocument,
    fields: &[(String, String)],
) -> Result<Vec<TemplateFillDiff>, ConsorsOfficeError> {
    if fields.is_empty() {
        return Err(ConsorsOfficeError::InvalidArgument(
            "채울 템플릿 필드(fields)가 비어 있습니다.".to_string(),
        ));
    }
    let mut field_map: HashMap<&str, &str> = HashMap::with_capacity(fields.len());
    for (k, v) in fields {
        let key = k.trim();
        if key.is_empty() {
            return Err(ConsorsOfficeError::InvalidArgument(
                "템플릿 필드 이름은 비어 있을 수 없습니다.".to_string(),
            ));
        }
        field_map.insert(key, v.as_str());
    }

    let mut diffs = Vec::new();
    for (block_idx, block) in doc.blocks.iter_mut().enumerate() {
        match block {
            RichBlock::Paragraph(para) => {
                let loc = format!("paragraph[{block_idx}]");
                replace_mustache_in_paragraph(para, &field_map, &loc, &mut diffs);
            }
            RichBlock::Table(table) => {
                for (r_idx, row) in table.rows.iter_mut().enumerate() {
                    for (c_idx, cell) in row.iter_mut().enumerate() {
                        let loc = format!("table[{block_idx}].cell[{r_idx},{c_idx}]");
                        let replaced =
                            replace_mustache_in_plain_string(cell, &field_map, &loc, &mut diffs);
                        *cell = replaced;
                    }
                }
                for cp in &mut table.cell_paragraphs {
                    let loc = format!("table[{block_idx}].cell[{},{}]", cp.row, cp.col);
                    for para in &mut cp.paragraphs {
                        for run in &mut para.runs {
                            if !is_active_text_run(run) {
                                continue;
                            }
                            if let Some(key) = run
                                .field_code
                                .as_deref()
                                .and_then(extract_click_here_key)
                                .filter(|k| field_map.contains_key(*k))
                            {
                                let val = field_map[key];
                                let before = run.text.clone();
                                run.text = val.to_string();
                                diffs.push(TemplateFillDiff {
                                    location: loc.clone(),
                                    field_key: key.to_string(),
                                    match_kind: "click_here",
                                    before,
                                    after: val.to_string(),
                                });
                            } else {
                                let mut sink = Vec::new();
                                run.text = replace_mustache_in_plain_string(
                                    &run.text, &field_map, &loc, &mut sink,
                                );
                            }
                        }
                    }
                }
            }
            RichBlock::Image(_) | RichBlock::ExternalImage(_) | RichBlock::Chart(_) => {}
        }
    }

    Ok(diffs)
}
