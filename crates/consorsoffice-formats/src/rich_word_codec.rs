//! Shared ODT and HWPX codecs for Word-style fields and bookmarks (`PD-421`).
//!
//! Keeps format-specific field/bookmark XML mapping and bounded reader state out of
//! `doc_engine/odt/` and `hwpx_codec.rs`.
//!
//! Standards:
//! - ODF 1.3 Part 3 §6.2–§6.3 (`text:bookmark-start`/`-end`, `text:date`, `text:time`,
//!   `text:bookmark-ref`, `text:sequence`).
//! - KS X 6101 (OWPML) `hp:bookmark` and `hp:fieldBegin`/`hp:fieldEnd` restricted to the
//!   valid OWPML `FieldType` enumeration (`BOOKMARK`, `DATE`, `DOC_DATE`, `CROSSREF`, `FORMULA`).

use std::fmt::Write;

use crate::doc_engine::odt::write::push_odt_text;
use crate::rich_bibliography::safe_tag;
use crate::rich_document::RichToc;
use crate::rich_toc_source::parse_block_instruction;
use crate::rich_word_features::{
    field_code_verb, safe_bookmark_name, safe_field_code, MAX_BOOKMARKS,
};
use crate::xml_stream::{attr, Attrs};
use crate::{RichBlock, RichRun, XmlSanitizer};

// ---------------------------------------------------------------- ODT writer

/// Emits `<text:bookmark-start text:name="..."/>` when `name` passes [`safe_bookmark_name`].
pub(crate) fn odt_write_bookmark_start(out: &mut String, name: Option<&str>) {
    if let Some(bm) = name.and_then(safe_bookmark_name) {
        let _ = write!(
            out,
            "<text:bookmark-start text:name=\"{}\"/>",
            XmlSanitizer::escape(&bm)
        );
    }
}

/// Emits `<text:bookmark-end text:name="..."/>` when `name` passes [`safe_bookmark_name`].
pub(crate) fn odt_write_bookmark_end(out: &mut String, name: Option<&str>) {
    if let Some(bm) = name.and_then(safe_bookmark_name) {
        let _ = write!(
            out,
            "<text:bookmark-end text:name=\"{}\"/>",
            XmlSanitizer::escape(&bm)
        );
    }
}

/// Extracts the primary and optional sub-entry from an `XE "main[:sub]" ...` field instruction.
fn parse_xe_terms(rest: &str) -> Option<(String, Option<String>)> {
    let after_quote = rest.strip_prefix('"')?;
    let mut raw = String::new();
    let mut chars = after_quote.chars();
    while let Some(c) = chars.next() {
        if c == '\\' {
            if let Some(escaped) = chars.next() {
                raw.push(escaped);
            }
        } else if c == '"' {
            break;
        } else {
            raw.push(c);
        }
    }
    if raw.is_empty() {
        return None;
    }
    match raw.split_once(':') {
        Some((main, sub)) if !main.is_empty() && !sub.is_empty() => {
            Some((sub.to_string(), Some(main.to_string())))
        }
        _ => Some((raw, None)),
    }
}

/// Emits an ODF 1.3 field element for `code` (validated via [`safe_field_code`]) around `text`.
/// Returns `true` when emitted, `false` when the caller should fall back to plain text.
pub(crate) fn odt_write_coded_field(
    out: &mut String,
    code: &str,
    text: &str,
    style_id: Option<usize>,
) -> bool {
    let Some(safe) = safe_field_code(code) else {
        return false;
    };
    let verb = field_code_verb(&safe);
    let rest = safe.strip_prefix(verb).unwrap_or("").trim();
    if verb == "XE" {
        let Some((string_val, key1)) = parse_xe_terms(rest) else {
            return false;
        };
        let _ = write!(
            out,
            "<text:alphabetical-index-mark text:string-value=\"{}\"",
            XmlSanitizer::escape(&string_val)
        );
        if let Some(k1) = key1 {
            let _ = write!(out, " text:key1=\"{}\"", XmlSanitizer::escape(&k1));
        }
        let _ = write!(out, " eo:field-code=\"{}\"/>", XmlSanitizer::escape(&safe));
        return true;
    }
    let (open, close): (String, &'static str) = match verb {
        "DATE" => (
            "<text:date text:fixed=\"false\">".to_string(),
            "</text:date>",
        ),
        "TIME" => (
            "<text:time text:fixed=\"false\">".to_string(),
            "</text:time>",
        ),
        "PAGEREF" => {
            let Some(bm) = rest.split(' ').next().and_then(safe_bookmark_name) else {
                return false;
            };
            (
                format!(
                    "<text:bookmark-ref text:reference-format=\"page\" text:ref-name=\"{}\">",
                    XmlSanitizer::escape(&bm)
                ),
                "</text:bookmark-ref>",
            )
        }
        "REF" => {
            let mut parts = rest.split(' ');
            let Some(bm) = parts.next().and_then(safe_bookmark_name) else {
                return false;
            };
            let has_pos = parts.any(|tok| tok == "\\p");
            let fmt = if has_pos { "direction" } else { "text" };
            (
                format!(
                    "<text:bookmark-ref text:reference-format=\"{fmt}\" text:ref-name=\"{}\">",
                    XmlSanitizer::escape(&bm)
                ),
                "</text:bookmark-ref>",
            )
        }
        "SEQ" => {
            let Some(seq) = rest.split(' ').next().filter(|s| {
                !s.is_empty() && s.chars().count() <= 40 && !s.chars().any(char::is_control)
            }) else {
                return false;
            };
            (
                format!(
                    "<text:sequence text:name=\"{}\">",
                    XmlSanitizer::escape(seq)
                ),
                "</text:sequence>",
            )
        }
        "CITATION" => {
            let Some(tag) = rest.split(' ').next().and_then(safe_tag) else {
                return false;
            };
            (
                format!(
                    "<text:bibliography-mark text:identifier=\"{}\" text:bibliography-type=\"book\" eo:field-code=\"{}\">",
                    XmlSanitizer::escape(tag),
                    XmlSanitizer::escape(&safe)
                ),
                "</text:bibliography-mark>",
            )
        }
        _ => return false,
    };
    if let Some(t) = style_id {
        let _ = write!(out, "<text:span text:style-name=\"T{t}\">");
    }
    out.push_str(&open);
    push_odt_text(out, text);
    out.push_str(close);
    if style_id.is_some() {
        out.push_str("</text:span>");
    }
    true
}

// ---------------------------------------------------------------- ODT reader state

/// Tracks non-TOC bookmarks and coded fields while walking ODT `content.xml`.
#[derive(Default)]
pub(crate) struct OdtWordState {
    bookmark_count: usize,
    pub(crate) pending_bookmark_start: Option<String>,
    pub(crate) active_field_code: Option<String>,
}

impl OdtWordState {
    pub(crate) fn on_bookmark_start(&mut self, name: &str, runs: Option<&mut Vec<RichRun>>) {
        if self.bookmark_count >= MAX_BOOKMARKS {
            return;
        }
        if let Some(bm) = safe_bookmark_name(name) {
            self.bookmark_count += 1;
            if let Some(prev) = self.pending_bookmark_start.replace(bm) {
                if let Some(runs) = runs {
                    runs.push(RichRun {
                        bookmark_start: Some(prev),
                        ..RichRun::default()
                    });
                }
            }
        }
    }

    pub(crate) fn on_point_bookmark(&mut self, name: &str, runs: &mut Vec<RichRun>) {
        if self.bookmark_count >= MAX_BOOKMARKS {
            return;
        }
        if let Some(bm) = safe_bookmark_name(name) {
            self.bookmark_count += 1;
            runs.push(RichRun {
                bookmark_start: Some(bm.clone()),
                bookmark_end: Some(bm),
                ..RichRun::default()
            });
        }
    }

    pub(crate) fn on_bookmark_end(&mut self, name: &str, runs: &mut Vec<RichRun>) {
        let Some(bm) = safe_bookmark_name(name) else {
            return;
        };
        if self.pending_bookmark_start.as_deref() == Some(bm.as_str()) {
            let start = self.pending_bookmark_start.take();
            runs.push(RichRun {
                bookmark_start: start,
                bookmark_end: Some(bm),
                ..RichRun::default()
            });
        } else if let Some(last) = runs.last_mut().filter(|r| r.bookmark_end.is_none()) {
            last.bookmark_end = Some(bm);
        } else {
            runs.push(RichRun {
                bookmark_end: Some(bm),
                ..RichRun::default()
            });
        }
    }

    /// Recognizes ODF coded field elements (`text:date`, `text:time`, `text:bookmark-ref`,
    /// `text:sequence`, `text:bibliography-mark`, and point `text:alphabetical-index-mark`).
    pub(crate) fn on_field_start(
        &mut self,
        tag: &str,
        attrs: &Attrs<'_>,
        runs: Option<&mut Vec<RichRun>>,
    ) -> bool {
        if tag == "text:alphabetical-index-mark" {
            let code = attr(attrs, "eo:field-code")
                .as_deref()
                .and_then(safe_field_code)
                .filter(|c| field_code_verb(c) == "XE")
                .or_else(|| {
                    let val = attr(attrs, "text:string-value")?;
                    let val = val.trim();
                    if val.is_empty() {
                        return None;
                    }
                    let combined = match attr(attrs, "text:key1").as_deref().map(str::trim) {
                        Some(k1) if !k1.is_empty() => format!("{k1}:{val}"),
                        _ => val.to_string(),
                    };
                    let escaped = combined.replace('\\', "\\\\").replace('"', "\\\"");
                    safe_field_code(&format!("XE \"{escaped}\""))
                });
            if let (Some(code), Some(runs)) = (code, runs) {
                runs.push(RichRun {
                    field_code: Some(code),
                    ..RichRun::default()
                });
            }
            return true;
        }
        let code = match tag {
            "text:date" => Some("DATE".to_string()),
            "text:time" => Some("TIME".to_string()),
            "text:bookmark-ref" => {
                let bm = attr(attrs, "text:ref-name")
                    .as_deref()
                    .and_then(safe_bookmark_name);
                bm.and_then(
                    |name| match attr(attrs, "text:reference-format").as_deref() {
                        Some("page") => safe_field_code(&format!("PAGEREF {name}")),
                        Some("direction") => safe_field_code(&format!("REF {name} \\p")),
                        _ => safe_field_code(&format!("REF {name}")),
                    },
                )
            }
            "text:sequence" => attr(attrs, "text:name")
                .as_deref()
                .and_then(|name| safe_field_code(&format!("SEQ {name}"))),
            "text:bibliography-mark" => attr(attrs, "eo:field-code")
                .as_deref()
                .and_then(safe_field_code)
                .filter(|c| field_code_verb(c) == "CITATION")
                .or_else(|| {
                    attr(attrs, "text:identifier")
                        .as_deref()
                        .and_then(safe_tag)
                        .and_then(|t| safe_field_code(&format!("CITATION {t} \\l 1042")))
                }),
            _ => return false,
        };
        self.active_field_code = code;
        true
    }

    pub(crate) fn on_field_end(&mut self, tag: &str) -> bool {
        if matches!(
            tag,
            "text:date"
                | "text:time"
                | "text:bookmark-ref"
                | "text:sequence"
                | "text:bibliography-mark"
        ) {
            self.active_field_code = None;
            true
        } else {
            false
        }
    }

    pub(crate) fn take_pending_start(&mut self) -> Option<String> {
        self.pending_bookmark_start.take()
    }

    pub(crate) fn finish_paragraph(&mut self, runs: &mut Vec<RichRun>) {
        if let Some(bm) = self.pending_bookmark_start.take() {
            runs.push(RichRun {
                bookmark_start: Some(bm),
                ..RichRun::default()
            });
        }
        self.active_field_code = None;
    }
}

// ---------------------------------------------------------------- HWPX writer & reader helpers

/// `<hp:fieldBegin type="BOOKMARK">` opening a named bookmark range in HWPX (KS X 6101).
pub(crate) fn hwpx_bookmark_begin(field_id: u32, name: &str) -> Option<String> {
    let bm = safe_bookmark_name(name)?;
    Some(format!(
        "<hp:run charPrIDRef=\"0\"><hp:ctrl><hp:fieldBegin id=\"{field_id}\" type=\"BOOKMARK\" name=\"{}\" editable=\"0\" dirty=\"0\"/></hp:ctrl></hp:run>",
        XmlSanitizer::escape(&bm)
    ))
}

/// `<hp:fieldBegin>` opening a coded field in HWPX using strictly valid OWPML `FieldType` values.
pub(crate) fn hwpx_coded_field_begin(field_id: u32, code: &str) -> Option<String> {
    let safe = safe_field_code(code)?;
    let verb = field_code_verb(&safe);
    if verb == "CLICK_HERE" {
        let direction = safe.strip_prefix("CLICK_HERE").unwrap_or("").trim();
        return Some(format!(
            "<hp:run charPrIDRef=\"0\"><hp:ctrl><hp:fieldBegin id=\"{field_id}\" type=\"CLICK_HERE\" name=\"\" editable=\"1\" dirty=\"0\"><hp:parameters cnt=\"1\" name=\"\"><hp:stringParam name=\"Direction\">{}</hp:stringParam></hp:parameters></hp:fieldBegin></hp:ctrl></hp:run>",
            XmlSanitizer::escape(direction)
        ));
    }
    let field_type = match verb {
        "DATE" | "TIME" => "DATE",
        "REF" | "PAGEREF" | "CITATION" | "XE" => "CROSSREF",
        "SEQ" => "FORMULA",
        _ => return None,
    };
    Some(format!(
        "<hp:run charPrIDRef=\"0\"><hp:ctrl><hp:fieldBegin id=\"{field_id}\" type=\"{field_type}\" name=\"\" editable=\"0\" dirty=\"0\"><hp:parameters cnt=\"1\" name=\"\"><hp:stringParam name=\"Command\">{}</hp:stringParam></hp:parameters></hp:fieldBegin></hp:ctrl></hp:run>",
        XmlSanitizer::escape(&safe)
    ))
}

/// `<hp:fieldEnd>` closing an open HWPX field or bookmark range.
pub(crate) fn hwpx_field_end(field_id: u32) -> String {
    format!(
        "<hp:run charPrIDRef=\"0\"><hp:ctrl><hp:fieldEnd beginIDRef=\"{field_id}\"/></hp:ctrl></hp:run>"
    )
}

/// Validates and recovers a safe field code from an HWPX `hp:fieldBegin` type and parameter text
/// (`Direction` for `CLICK_HERE`, `Command` for all other coded fields).
pub(crate) fn hwpx_field_code_from_begin(field_type: &str, param: &str) -> Option<String> {
    if field_type == "CLICK_HERE" {
        let trimmed = param.trim();
        return if trimmed.is_empty() {
            Some("CLICK_HERE".to_string())
        } else {
            safe_field_code(&format!("CLICK_HERE {trimmed}"))
        };
    }
    if !matches!(field_type, "DATE" | "DOC_DATE" | "CROSSREF" | "FORMULA") {
        return None;
    }
    safe_field_code(param).or_else(|| {
        (matches!(field_type, "DATE" | "DOC_DATE") && param.trim().is_empty())
            .then(|| "DATE".to_string())
    })
}

/// OPF metadata key storing generated block roles (`TOC \c`, `INDEX`, `BIBLIOGRAPHY`, `TOC`) in HWPX (PD-1120).
pub(crate) const HWPX_GENERATED_BLOCKS_META: &str = "eoGeneratedBlocks";
const MAX_HWPX_GEN_META_BYTES: usize = 65_536;
const MAX_HWPX_GEN_ENTRIES: usize = 5_000;

fn encode_hex(bytes: &[u8]) -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut out = String::with_capacity(bytes.len() * 2);
    for &b in bytes {
        out.push(HEX[usize::from(b >> 4)] as char);
        out.push(HEX[usize::from(b & 0x0f)] as char);
    }
    out
}

fn decode_hex_utf8(hex: &str, max_bytes: usize) -> Option<String> {
    if hex.is_empty() || !hex.len().is_multiple_of(2) || hex.len() / 2 > max_bytes {
        return None;
    }
    let bytes = hex.as_bytes();
    let mut out = Vec::with_capacity(bytes.len() / 2);
    for pair in bytes.as_chunks::<2>().0 {
        let hi = (pair[0] as char).to_digit(16)?;
        let lo = (pair[1] as char).to_digit(16)?;
        out.push(((hi << 4) | lo) as u8);
    }
    String::from_utf8(out).ok()
}

/// Encodes generated block metadata (`RichToc`, `toc_page`, `toc_dots`, `RichTocSource`) for HWPX OPF `<opf:meta>`.
pub(crate) fn encode_hwpx_generated_blocks(blocks: &[RichBlock]) -> Option<String> {
    let mut out = String::new();
    let mut count = 0usize;
    for (idx, block) in blocks.iter().enumerate() {
        let RichBlock::Paragraph(p) = block else {
            continue;
        };
        let Some(role) = p.toc else {
            continue;
        };
        if count >= MAX_HWPX_GEN_ENTRIES {
            break;
        }
        let role_ch = match role {
            RichToc::Title => 'T',
            RichToc::Group => 'G',
            RichToc::Entry(lvl) if (1..=9).contains(&lvl) => (b'0' + lvl) as char,
            RichToc::Entry(_) => continue,
        };
        let page = p.toc_page.unwrap_or(0);
        let dots = u8::from(p.toc_page.is_some() && p.toc_dots);
        let instr_hex = p
            .toc_source
            .as_ref()
            .and_then(|s| s.instruction(false))
            .map(|s| encode_hex(s.as_bytes()))
            .unwrap_or_default();
        let entry = format!("{idx}:{role_ch}:{page}:{dots}:{instr_hex}");
        let sep = usize::from(!out.is_empty());
        if out.len().saturating_add(sep).saturating_add(entry.len()) > MAX_HWPX_GEN_META_BYTES {
            break;
        }
        if !out.is_empty() {
            out.push(';');
        }
        out.push_str(&entry);
        count += 1;
    }
    (!out.is_empty()).then_some(out)
}

/// Restores generated block metadata from HWPX OPF `<opf:meta>` onto decoded `blocks` (fail-closed).
pub(crate) fn apply_hwpx_generated_blocks(meta: &str, blocks: &mut [RichBlock]) {
    if meta.is_empty() || meta.len() > MAX_HWPX_GEN_META_BYTES {
        return;
    }
    for (seen, item) in meta.split(';').enumerate() {
        if seen >= MAX_HWPX_GEN_ENTRIES {
            break;
        }
        let mut parts = item.splitn(5, ':');
        let (Some(idx_s), Some(role_s), Some(page_s), Some(dots_s), Some(instr_hex)) = (
            parts.next(),
            parts.next(),
            parts.next(),
            parts.next(),
            parts.next(),
        ) else {
            continue;
        };
        let Ok(idx) = idx_s.parse::<usize>() else {
            continue;
        };
        let Some(RichBlock::Paragraph(p)) = blocks.get_mut(idx) else {
            continue;
        };
        let role = match role_s {
            "T" => RichToc::Title,
            "G" => RichToc::Group,
            s if s.len() == 1 => match s.as_bytes()[0] {
                b'1'..=b'9' => RichToc::Entry(s.as_bytes()[0] - b'0'),
                _ => continue,
            },
            _ => continue,
        };
        let Ok(page_num) = page_s.parse::<u32>() else {
            continue;
        };
        let toc_source = if instr_hex.is_empty() {
            None
        } else {
            match decode_hex_utf8(instr_hex, 256).and_then(|s| parse_block_instruction(&s)) {
                Some(src) => Some(src),
                None => continue,
            }
        };
        p.toc = Some(role);
        p.toc_page = (page_num > 0).then_some(page_num);
        p.toc_dots = page_num > 0 && dots_s == "1";
        p.toc_source = toc_source.map(Box::new);
    }
}
