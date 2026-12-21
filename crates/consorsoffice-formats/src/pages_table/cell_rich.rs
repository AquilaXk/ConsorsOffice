//! Rich-text table cell storage (`2001`) decoder for Pages IWA tables.
//!
//! Extracts cleaned cell text, byte-indexed hyperlinks with strict scheme validation,
//! inline equations (`2015` or `3005` extensions without raster), and picture anchors
//! (`3005`) while tracking unimported attachments and rejected hyperlink counts.

use crate::pages_proto::{read_reference, ArchiveObject, Message, ObjectTable};
use crate::pages_schema::{attachment, hyperlink, storage, ty};
use crate::rich_read_pages::equations::{
    image_equation_text, is_image_equation, standalone_equation_text,
};
use crate::rich_read_pages_image::PageImages;
use crate::ConsorsOfficeError;

pub(crate) const MAX_CELL_MARK_ENTRIES: usize = 50_000;

/// Decoded contents of a single rich-text table cell storage.
#[derive(Debug, Default)]
pub(crate) struct RichCellDecoded {
    pub text: String,
    pub links: Vec<(u32, u32, String)>,
    pub images: Vec<(u64, Option<String>)>,
    pub cell_objects: usize,
    pub unsafe_links: usize,
}

enum CellAttachmentAction {
    InlineText(String),
    Image {
        drawable_id: u64,
        equation_alt: Option<String>,
    },
    Unimported,
}

fn ref_field(msg: &Message<'_>, field: u32) -> Option<u64> {
    msg.bytes(field).and_then(read_reference)
}

fn parse_cell_table(
    st: &Message<'_>,
    field: u32,
    budget_label: &str,
) -> Result<Vec<(u64, Option<u64>)>, ConsorsOfficeError> {
    let Some(tbl) = st.sub(field)? else {
        return Ok(Vec::new());
    };
    let mut entries = Vec::new();
    tbl.for_each_sub(storage::TABLE_ENTRIES, |entry| {
        if entries.len() >= MAX_CELL_MARK_ENTRIES {
            return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                "Pages {budget_label} 항목 수 한도 초과"
            )));
        }
        if let Some(idx) = entry.varint(storage::ENTRY_INDEX) {
            entries.push((idx, ref_field(&entry, storage::ENTRY_OBJECT)));
        }
        Ok(())
    })?;
    entries.sort_by_key(|(idx, _)| *idx);
    Ok(entries)
}

fn is_disallowed_url_char(ch: char) -> bool {
    ch <= ' ' || ('\u{7f}'..='\u{9f}').contains(&ch)
}

/// Validates an address against the allowlisted schemes without allocating a lowercase copy.
fn sanitize_hyperlink_url(raw: &str) -> Option<String> {
    let url = raw.trim();
    if url.is_empty()
        || url.len() > hyperlink::MAX_URL_BYTES
        || url.chars().any(is_disallowed_url_char)
    {
        return None;
    }
    let scheme = hyperlink::ALLOWED_SCHEMES.iter().find(|candidate| {
        url.get(..candidate.len())
            .is_some_and(|prefix| prefix.eq_ignore_ascii_case(candidate))
    })?;
    let rest = &url[scheme.len()..];
    (!rest.is_empty() && !rest.starts_with(['/', '?', '#'])).then(|| url.to_string())
}

fn decode_hyperlink_object(obj: &ArchiveObject) -> Option<String> {
    let msg = Message::parse(&obj.payload).ok()?;
    let raw = msg.string(hyperlink::URL).ok().flatten()?;
    sanitize_hyperlink_url(&raw)
}

type CellLinkCut = (u64, Option<String>);

/// Resolves hyperlink cuts from the first field table containing hyperlink objects,
/// performing at most one `objects.get` lookup per entry.
fn extract_cell_link_runs(
    objects: &ObjectTable,
    st: &Message<'_>,
) -> Result<(Vec<CellLinkCut>, usize), ConsorsOfficeError> {
    for field in [storage::SMARTFIELD_TABLE, storage::LANGUAGE_OR_FIELD_TABLE] {
        let entries = parse_cell_table(st, field, "표 셀 하이퍼링크 표")?;
        if entries.is_empty() {
            continue;
        }
        let mut found_hyperlink = false;
        let mut unsafe_links = 0usize;
        let mut runs: Vec<CellLinkCut> = Vec::new();
        for (idx, maybe_id) in entries {
            let hl_obj = maybe_id
                .and_then(|id| objects.get(id))
                .filter(|obj| obj.type_id == ty::HYPERLINK);
            let kept = match hl_obj {
                Some(obj) => {
                    found_hyperlink = true;
                    let url = decode_hyperlink_object(obj);
                    if url.is_none() {
                        unsafe_links += 1;
                    }
                    url
                }
                None => None,
            };
            if runs
                .last()
                .map_or(kept.is_some(), |(_, prev)| *prev != kept)
            {
                runs.push((idx, kept));
            }
        }
        if found_hyperlink {
            return Ok((runs, unsafe_links));
        }
    }
    Ok((Vec::new(), 0))
}

fn lookup_attachment(entries: &[(u64, Option<u64>)], utf16_idx: u64) -> Option<u64> {
    entries
        .binary_search_by_key(&utf16_idx, |(idx, _)| *idx)
        .ok()
        .and_then(|pos| entries[pos].1)
}

fn classify_cell_attachment(
    objects: &ObjectTable,
    images: &mut PageImages<'_>,
    att_id: u64,
) -> Result<CellAttachmentAction, ConsorsOfficeError> {
    let (drawable_id, target_obj) = match objects.get(att_id) {
        Some(obj) if obj.type_id == ty::EQUATION => (att_id, obj),
        Some(obj) if obj.type_id == ty::ATTACHMENT => {
            let Some(did) = Message::parse(&obj.payload)
                .ok()
                .and_then(|m| ref_field(&m, attachment::DRAWABLE))
            else {
                return Ok(CellAttachmentAction::Unimported);
            };
            let Some(target) = objects.get(did) else {
                return Ok(CellAttachmentAction::Unimported);
            };
            (did, target)
        }
        _ => return Ok(CellAttachmentAction::Unimported),
    };

    match target_obj.type_id {
        ty::EQUATION => {
            let msg = Message::parse(&target_obj.payload)?;
            Ok(match standalone_equation_text(&msg)? {
                Some(eq) => CellAttachmentAction::InlineText(eq),
                None => CellAttachmentAction::Unimported,
            })
        }
        ty::IMAGE => {
            let Ok(msg) = Message::parse(&target_obj.payload) else {
                return Ok(CellAttachmentAction::Unimported);
            };
            if is_image_equation(&msg) {
                let eq = image_equation_text(&msg)?;
                if images.has_supported_raster(target_obj) {
                    Ok(CellAttachmentAction::Image {
                        drawable_id,
                        equation_alt: eq,
                    })
                } else if let Some(eq_text) = eq {
                    Ok(CellAttachmentAction::InlineText(eq_text))
                } else {
                    Ok(CellAttachmentAction::Unimported)
                }
            } else {
                Ok(CellAttachmentAction::Image {
                    drawable_id,
                    equation_alt: None,
                })
            }
        }
        _ => Ok(CellAttachmentAction::Unimported),
    }
}

fn push_link_span(links: &mut Vec<(u32, u32, String)>, start: usize, end: usize, url: String) {
    if end > start {
        if let (Ok(s), Ok(e)) = (u32::try_from(start), u32::try_from(end)) {
            links.push((s, e, url));
        }
    }
}

/// Decodes a rich-text cell storage into plain text, UTF-8 byte-indexed links, and cell objects.
pub(crate) fn decode_rich_cell_storage(
    objects: &ObjectTable,
    images: &mut PageImages<'_>,
    st: &Message<'_>,
) -> Result<RichCellDecoded, ConsorsOfficeError> {
    let raw = st.text(storage::TEXT)?;
    let attachments = parse_cell_table(st, storage::ATTACHMENT_TABLE, "표 셀 첨부 표")?;
    let (link_runs, unsafe_links) = extract_cell_link_runs(objects, st)?;

    let mut out = String::with_capacity(raw.len());
    let mut links: Vec<(u32, u32, String)> = Vec::new();
    let mut cell_images: Vec<(u64, Option<String>)> = Vec::new();
    let mut cell_objects = 0usize;

    let mut link_cursor = 0usize;
    let mut active_link: Option<(usize, String)> = None;
    let mut utf16 = 0u64;

    for ch in raw.chars() {
        let mut cut_reached = false;
        let mut next_url: Option<&str> = None;
        while link_cursor < link_runs.len() && link_runs[link_cursor].0 <= utf16 {
            next_url = link_runs[link_cursor].1.as_deref();
            link_cursor += 1;
            cut_reached = true;
        }
        if cut_reached && active_link.as_ref().map(|(_, u)| u.as_str()) != next_url {
            if let Some((start_b, url)) = active_link.take() {
                push_link_span(&mut links, start_b, out.len(), url);
            }
            if let Some(url) = next_url {
                active_link = Some((out.len(), url.to_string()));
            }
        }
        match ch {
            '\u{2028}' => out.push(' '),
            '\n' | '\t' => out.push(ch),
            '\u{FFFC}' => match lookup_attachment(&attachments, utf16) {
                Some(att_id) => match classify_cell_attachment(objects, images, att_id)? {
                    CellAttachmentAction::InlineText(eq) => out.push_str(&eq),
                    CellAttachmentAction::Image {
                        drawable_id,
                        equation_alt,
                    } => cell_images.push((drawable_id, equation_alt)),
                    CellAttachmentAction::Unimported => cell_objects += 1,
                },
                None => cell_objects += 1,
            },
            c if c.is_control() => {}
            c => out.push(c),
        }
        utf16 += ch.len_utf16() as u64;
    }

    if let Some((start_b, url)) = active_link.take() {
        push_link_span(&mut links, start_b, out.len(), url);
    }

    let trimmed_len = out.trim_end_matches('\n').len();
    out.truncate(trimmed_len);
    let max_offset = u32::try_from(trimmed_len).unwrap_or(u32::MAX);
    links.retain_mut(|(s, e, _)| {
        *e = (*e).min(max_offset);
        *s < *e
    });

    Ok(RichCellDecoded {
        text: out,
        links,
        images: cell_images,
        cell_objects,
        unsafe_links,
    })
}
