//! Equation decoder for Pages IWA drawables.
//!
//! Handles image-backed equations (`3005` extension fields `100..=103`, containing direct or
//! nested LaTeX/MathML source) and standalone equations (`2015` fields `[2, 3, 4]` and drawable
//! description fallback), enforcing the 64 KiB fail-closed size limit on every candidate.

use std::borrow::Cow;

use super::{reference, Reader};
use crate::pages_proto::{read_varint, ArchiveObject, Message, WireValue};
use crate::pages_schema::{attachment, drawable, equation, ty};
use crate::rich_read_pages_image::{PageImage, CROPPED};
use crate::{ConsorsOfficeError, RichBlock, RichParagraph, RichRun, XmlSanitizer};

const MAX_SUPER_DEPTH: usize = 6;
const ANNOTATION_CLOSE_TAG: &str = "</annotation>";

struct EquationPayload {
    text: Option<String>,
}

fn enforce_equation_cap(len: usize) -> Result<(), ConsorsOfficeError> {
    if len > equation::MAX_EQUATION_BYTES {
        return Err(ConsorsOfficeError::ResourceBudgetExceeded(
            "Pages 방정식 문자열 크기 한도(64KiB) 초과".to_string(),
        ));
    }
    Ok(())
}

/// Checks whether `raw` begins with a wire-format field tag for a nested protobuf message.
fn looks_like_nested_proto(raw: &[u8]) -> bool {
    let Some(&first) = raw.first() else {
        return false;
    };
    if matches!(first, 0x08 | 0x10 | 0x12 | 0x18 | 0x1A | 0x20 | 0x22) {
        return true;
    }
    if first == 0x0A {
        let mut pos = 1usize;
        if let Ok(len) = read_varint(raw, &mut pos) {
            if usize::try_from(len)
                .ok()
                .and_then(|n| pos.checked_add(n))
                .is_some_and(|end| end <= raw.len())
            {
                return true;
            }
        }
    }
    false
}

fn find_ascii_ci(haystack: &str, needle: &str) -> Option<usize> {
    let h = haystack.as_bytes();
    let n = needle.as_bytes();
    if n.is_empty() || h.len() < n.len() {
        return None;
    }
    h.windows(n.len())
        .position(|window| window.eq_ignore_ascii_case(n))
}

fn is_mathml(source: &str) -> bool {
    let trimmed = source.trim_start();
    let body = if let Some(after_decl) = trimmed.strip_prefix("<?xml") {
        after_decl
            .find("?>")
            .map_or(trimmed, |idx| after_decl[idx + 2..].trim_start())
    } else {
        trimmed
    };
    body.get(..5)
        .is_some_and(|head| head.eq_ignore_ascii_case("<math"))
}

fn strip_mathml_tags(xml: &str) -> String {
    let mut visible = String::with_capacity(xml.len());
    let bytes = xml.as_bytes();
    let mut pos = 0usize;
    while pos < bytes.len() {
        if bytes[pos] == b'<' {
            let tag_rest = &xml[pos + 1..];
            // Skip `<annotation>...</annotation>` once presentation tokens are already present.
            if !visible.trim().is_empty()
                && tag_rest
                    .get(..10)
                    .is_some_and(|head| head.eq_ignore_ascii_case("annotation"))
            {
                if let Some(end_rel) = find_ascii_ci(&xml[pos..], ANNOTATION_CLOSE_TAG) {
                    pos += end_rel + ANNOTATION_CLOSE_TAG.len();
                    continue;
                }
            }
            match xml[pos..].find('>') {
                Some(close_rel) => pos += close_rel + 1,
                None => break,
            }
        } else {
            let next_tag = xml[pos..].find('<').map_or(xml.len(), |rel| pos + rel);
            visible.push_str(&xml[pos..next_tag]);
            pos = next_tag;
        }
    }
    XmlSanitizer::unescape(&visible)
}

/// Normalizes LaTeX or MathML equation text by stripping MathML markup, dropping control
/// characters, and collapsing runs of whitespace into single spaces.
pub(crate) fn clean_equation_text(source: &str) -> String {
    let body: Cow<'_, str> = if is_mathml(source) {
        Cow::Owned(strip_mathml_tags(source))
    } else {
        Cow::Borrowed(source)
    };
    let mut out = String::with_capacity(body.len());
    let mut prev_space = false;
    for ch in body.chars() {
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

fn extract_candidate(
    parent: &Message<'_>,
    raw: &[u8],
) -> Result<Option<String>, ConsorsOfficeError> {
    enforce_equation_cap(raw.len())?;
    if raw.is_empty() {
        return Ok(None);
    }
    if looks_like_nested_proto(raw) {
        if let Ok(sub) = parent.parse_sub(raw) {
            for field_no in equation::NESTED_FIELDS {
                if let Some(inner) = sub.bytes(field_no) {
                    enforce_equation_cap(inner.len())?;
                    if let Ok(s) = std::str::from_utf8(inner) {
                        let cleaned = clean_equation_text(s);
                        if !cleaned.is_empty() {
                            return Ok(Some(cleaned));
                        }
                    }
                }
            }
        }
    }
    if let Ok(s) = std::str::from_utf8(raw) {
        let cleaned = clean_equation_text(s);
        if !cleaned.is_empty() {
            return Ok(Some(cleaned));
        }
    }
    Ok(None)
}

fn is_equation_ext_field(field_number: u32) -> bool {
    (equation::IMAGE_EXT_FIRST..=equation::IMAGE_EXT_LAST).contains(&field_number)
}

/// Checks for equation extension fields (`100..=103`) and extracts the first payload in one pass.
fn probe_image_equation(msg: &Message<'_>) -> Result<Option<EquationPayload>, ConsorsOfficeError> {
    let mut has_ext = false;
    for field in &msg.fields {
        if !is_equation_ext_field(field.number) {
            continue;
        }
        has_ext = true;
        if let WireValue::Bytes(raw) = field.value {
            if let Some(found) = extract_candidate(msg, raw)? {
                return Ok(Some(EquationPayload { text: Some(found) }));
            }
        }
    }
    Ok(has_ext.then_some(EquationPayload { text: None }))
}

/// Returns whether a `3005` image archive carries any equation extension field (`100..=103`).
pub(crate) fn is_image_equation(msg: &Message<'_>) -> bool {
    msg.fields.iter().any(|f| is_equation_ext_field(f.number))
}

/// Extracts the equation source from a `3005` image archive, enforcing the 64 KiB cap.
pub(crate) fn image_equation_text(msg: &Message<'_>) -> Result<Option<String>, ConsorsOfficeError> {
    Ok(probe_image_equation(msg)?.and_then(|payload| payload.text))
}

/// Extracts the equation source from a standalone `2015` archive, enforcing the 64 KiB cap.
pub(crate) fn standalone_equation_text(
    msg: &Message<'_>,
) -> Result<Option<String>, ConsorsOfficeError> {
    for field_no in equation::INFO_FIELDS {
        for raw in msg.all_bytes(field_no) {
            if let Some(found) = extract_candidate(msg, raw)? {
                return Ok(Some(found));
            }
        }
    }
    let mut cur = msg.clone();
    for _ in 0..MAX_SUPER_DEPTH {
        if let Some(desc) = cur.bytes(drawable::DESCRIPTION) {
            enforce_equation_cap(desc.len())?;
            if let Ok(s) = std::str::from_utf8(desc) {
                let cleaned = clean_equation_text(s);
                if !cleaned.is_empty() {
                    return Ok(Some(cleaned));
                }
            }
        }
        let Some(next) = cur.sub(drawable::GEOMETRY)? else {
            break;
        };
        cur = next;
    }
    Ok(None)
}

impl Reader<'_> {
    /// Resolves an inline text equation behind `att_id` (`2015`, or `2003` -> `2015`/`3005`
    /// without a supported raster). Returns `Ok(None)` when block-level handling should run.
    pub(super) fn inline_equation_at_attachment(
        &mut self,
        att_id: u64,
    ) -> Result<Option<String>, ConsorsOfficeError> {
        let target_obj = match self.objects.get(att_id) {
            Some(obj) if obj.type_id == ty::EQUATION => obj,
            Some(obj) if obj.type_id == ty::ATTACHMENT => {
                let Ok(m) = Message::parse(&obj.payload) else {
                    return Ok(None);
                };
                let Some(did) = reference(&m, attachment::DRAWABLE) else {
                    return Ok(None);
                };
                let Some(target) = self.objects.get(did) else {
                    return Ok(None);
                };
                target
            }
            _ => return Ok(None),
        };

        match target_obj.type_id {
            ty::EQUATION => {
                let msg = Message::parse(&target_obj.payload)?;
                let Some(eq) = standalone_equation_text(&msg)? else {
                    return Ok(None);
                };
                self.text_budget.charge(eq.len(), "Pages 방정식 텍스트")?;
                Ok(Some(eq))
            }
            ty::IMAGE => {
                let msg = Message::parse(&target_obj.payload)?;
                // Always enforce the 64 KiB cap even when a supported raster is present.
                let Some(payload) = probe_image_equation(&msg)? else {
                    return Ok(None);
                };
                if self.images.has_supported_raster(target_obj) {
                    return Ok(None);
                }
                if let Some(eq) = payload.text {
                    self.text_budget.charge(eq.len(), "Pages 방정식 텍스트")?;
                    return Ok(Some(eq));
                }
                Ok(None)
            }
            _ => Ok(None),
        }
    }

    /// Reads a `3005` drawable that may represent either an equation or a regular picture.
    pub(super) fn read_picture_or_equation(
        &mut self,
        obj: &ArchiveObject,
        floating: bool,
    ) -> Result<Vec<RichBlock>, ConsorsOfficeError> {
        if let Ok(msg) = Message::parse(&obj.payload) {
            if let Some(payload) = probe_image_equation(&msg)? {
                match self
                    .images
                    .read_with_fallback_alt(obj, payload.text.as_deref())?
                {
                    PageImage::Picture { image, cropped } => {
                        if cropped {
                            self.report_many(CROPPED, 1);
                        }
                        return Ok(vec![RichBlock::Image(image)]);
                    }
                    PageImage::Skipped(_) => {
                        if let Some(text) = payload.text {
                            self.text_budget.charge(text.len(), "Pages 방정식 텍스트")?;
                            return Ok(vec![RichBlock::Paragraph(Box::new(RichParagraph {
                                runs: vec![RichRun::plain(text)],
                                ..RichParagraph::default()
                            }))]);
                        }
                        let label = if floating {
                            "쪽 위의 개체: 방정식"
                        } else {
                            "방정식"
                        };
                        self.skip(label);
                        return Ok(Vec::new());
                    }
                }
            }
        }
        Ok(self.read_picture(obj)?.into_iter().collect())
    }

    /// Reads a standalone `2015` equation drawable into a text paragraph or skip warning.
    pub(super) fn read_standalone_equation(
        &mut self,
        obj: &ArchiveObject,
        floating: bool,
    ) -> Result<Vec<RichBlock>, ConsorsOfficeError> {
        let msg = Message::parse(&obj.payload)?;
        if let Some(text) = standalone_equation_text(&msg)? {
            self.text_budget.charge(text.len(), "Pages 방정식 텍스트")?;
            return Ok(vec![RichBlock::Paragraph(Box::new(RichParagraph {
                runs: vec![RichRun::plain(text)],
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
}
