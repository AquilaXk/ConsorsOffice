//! Tracked change reader for Pages IWA documents (`2060` change, `2062` session,
//! `212` / `2061` author).
//!
//! Omitted deletion ranges are computed in UTF-16 code units so character style and
//! hyperlink offsets stay aligned, while body insertions and deletions are summarized
//! in document order for the tracked-changes appendix.

use super::marks::MAX_MARK_ENTRIES;
use super::{ends_paragraph, reference, Reader};
use crate::pages_proto::Message;
use crate::pages_schema::{change, storage, ty};
use crate::{ConsorsOfficeError, RichBlock, RichParagraph, RichRun};

struct ChangeRecord {
    kind: u64,
    author: Option<String>,
}

struct TrackedSpan {
    start: u64,
    order: u8,
    end: u64,
    record: ChangeRecord,
}

fn parse_change_table(
    st: &Message<'_>,
    field: u32,
) -> Result<Vec<(u64, Option<u64>)>, ConsorsOfficeError> {
    let Some(tbl) = st.sub(field)? else {
        return Ok(Vec::new());
    };
    let mut entries = Vec::new();
    tbl.for_each_sub(storage::TABLE_ENTRIES, |entry| {
        if entries.len() >= MAX_MARK_ENTRIES {
            return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                "Pages 변경 추적 표 항목 수 한도 초과".to_string(),
            ));
        }
        if let Some(idx) = entry.varint(storage::ENTRY_INDEX) {
            entries.push((idx, reference(&entry, storage::ENTRY_OBJECT)));
        }
        Ok(())
    })?;
    entries.sort_by_key(|(idx, _)| *idx);
    Ok(entries)
}

/// Maps every UTF-16 code-unit offset `0..=total_u16` to its UTF-8 byte offset in one pass.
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

/// Finds the UTF-16 end offset of the paragraph containing `start_u16` without allocating a map.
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

/// Finds the UTF-16 end offset of the paragraph containing `start_u16` using a prebuilt map.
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
    let mut out = String::with_capacity(raw.len());
    let mut prev_space = false;
    for ch in raw.chars() {
        if ch == '\u{FFFC}' || ch == storage::FOOTNOTE_MARK_CHAR {
            continue;
        }
        if matches!(ch, '\n' | '\r' | '\t' | '\u{2028}' | ' ') {
            if !prev_space && !out.is_empty() {
                out.push(' ');
                prev_space = true;
            }
        } else if !ch.is_control() {
            if out.is_empty() && ch.is_whitespace() {
                continue;
            }
            out.push(ch);
            prev_space = false;
        }
    }
    let trimmed_len = out.trim_end().len();
    out.truncate(trimmed_len);
    out
}

impl Reader<'_> {
    /// Returns the raw tracked-change kind (`1` = insertion, `2` = deletion) for object `id`.
    pub(super) fn change_kind(&self, id: u64) -> Option<u64> {
        let obj = self.object(id, ty::CHANGE)?;
        Message::parse(&obj.payload).ok()?.varint(change::KIND)
    }

    /// Resolves both kind and author in a single parse of the change object.
    fn read_change_record(&self, change_id: u64) -> Option<ChangeRecord> {
        let chg_obj = self.object(change_id, ty::CHANGE)?;
        let chg_msg = Message::parse(&chg_obj.payload).ok()?;
        let kind = chg_msg.varint(change::KIND)?;
        let author = reference(&chg_msg, change::SESSION)
            .and_then(|sess_id| self.object(sess_id, ty::CHANGE_SESSION))
            .and_then(|sess_obj| Message::parse(&sess_obj.payload).ok())
            .and_then(|sess_msg| reference(&sess_msg, change::SESSION_AUTHOR))
            .and_then(|author_id| self.objects.get(author_id))
            .filter(|obj| matches!(obj.type_id, ty::AUTHOR | ty::DEPRECATED_AUTHOR))
            .and_then(|author_obj| Message::parse(&author_obj.payload).ok())
            .and_then(|author_msg| author_msg.string(change::AUTHOR_NAME).ok().flatten())
            .map(|name| name.trim().to_string())
            .filter(|name| !name.is_empty());
        Some(ChangeRecord { kind, author })
    }

    /// Returns sorted, merged UTF-16 `[start, end)` ranges of tracked deletions (`kind == 2`).
    /// Also enforces `MAX_MARK_ENTRIES` on `INSERTION_TABLE`.
    pub(super) fn deleted_ranges(
        &self,
        st: &Message<'_>,
        text: &str,
    ) -> Result<Vec<(u64, u64)>, ConsorsOfficeError> {
        let _ = parse_change_table(st, storage::INSERTION_TABLE)?;
        let entries = parse_change_table(st, storage::DELETION_TABLE)?;
        if entries.is_empty() {
            return Ok(Vec::new());
        }
        let mut raw_ranges: Vec<(u64, u64)> = Vec::new();
        for (idx, &(start, maybe_id)) in entries.iter().enumerate() {
            let Some(chg_id) = maybe_id else {
                continue;
            };
            if self.change_kind(chg_id) != Some(change::KIND_DELETION) {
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

    /// Builds appendix paragraphs summarizing body insertions and deletions in text order.
    pub(super) fn tracked_change_blocks(
        &mut self,
        body: &Message<'_>,
    ) -> Result<Vec<RichBlock>, ConsorsOfficeError> {
        let ins_entries = parse_change_table(body, storage::INSERTION_TABLE)?;
        let del_entries = parse_change_table(body, storage::DELETION_TABLE)?;
        if ins_entries.is_empty() && del_entries.is_empty() {
            return Ok(Vec::new());
        }
        let text = body.text(storage::TEXT)?;
        let u16_map = build_u16_byte_map(&text);
        let mut spans: Vec<TrackedSpan> = Vec::new();

        for (order, entries) in [(0u8, &ins_entries), (1u8, &del_entries)] {
            for (idx, &(start, maybe_id)) in entries.iter().enumerate() {
                let Some(chg_id) = maybe_id else {
                    continue;
                };
                let Some(record) = self.read_change_record(chg_id) else {
                    continue;
                };
                if !matches!(record.kind, change::KIND_INSERTION | change::KIND_DELETION) {
                    continue;
                }
                let end = if idx + 1 < entries.len() {
                    entries[idx + 1].0
                } else {
                    paragraph_end_u16_mapped(&text, &u16_map, start)
                };
                if end > start {
                    spans.push(TrackedSpan {
                        start,
                        order,
                        end,
                        record,
                    });
                }
            }
        }
        spans.sort_by_key(|span| (span.start, span.order));

        let mut out = Vec::new();
        for span in spans {
            let raw = slice_utf16(&text, &u16_map, span.start, span.end);
            // Overlapping spans are charged against the decode budget before filtering empty text.
            self.text_budget.charge(raw.len(), "Pages 변경 추적 범위")?;
            let excerpt = clean_excerpt(raw);
            if excerpt.is_empty() {
                continue;
            }
            let kind_label = if span.record.kind == change::KIND_DELETION {
                "삭제"
            } else {
                "삽입"
            };
            let line = match span.record.author {
                Some(author) => format!("[{kind_label} · {author}] {excerpt}"),
                None => format!("[{kind_label}] {excerpt}"),
            };
            self.text_budget
                .charge_block(line.len(), "Pages 변경 추적 부록")?;
            self.count_run()?;
            out.push(RichBlock::Paragraph(Box::new(RichParagraph {
                runs: vec![RichRun::plain(line)],
                ..RichParagraph::default()
            })));
        }
        Ok(out)
    }
}
