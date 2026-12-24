//! Notes-slide text and core-title extraction for `ooxml_presentation`.

use crate::rtf_xml_helpers::{
    extract_attr_from_fragment, extract_balanced_elements, extract_tag_bodies,
};
use crate::xml_stream::{local_name, raw_attr, XmlEvent, XmlReader};
use crate::XmlSanitizer;

/// First `dc:title` text of a core-properties part, entities resolved as the reader returns them.
pub(crate) fn first_dc_title(xml: &str) -> Option<String> {
    let mut reader = XmlReader::new(xml);
    let mut depth = 0usize;
    let mut out = String::new();
    while let Ok(Some(ev)) = reader.next_event() {
        match ev {
            XmlEvent::Start {
                name: "dc:title", ..
            } => {
                if depth == 0 {
                    if reader.last_start_was_empty() {
                        return None;
                    }
                    depth = 1;
                } else {
                    depth += 1;
                }
            }
            XmlEvent::Start { .. } if depth > 0 => depth += 1,
            XmlEvent::End(_) if depth > 0 => {
                depth -= 1;
                if depth == 0 {
                    return Some(out);
                }
            }
            XmlEvent::Text(text) if depth > 0 => out.push_str(&text),
            _ => {}
        }
    }
    None
}


fn shape_paragraph_texts(sp_body: &str) -> Vec<String> {
    extract_tag_bodies(sp_body, "a:p")
        .into_iter()
        .map(|p_inner| {
            extract_tag_bodies(p_inner, "a:t")
                .into_iter()
                .map(XmlSanitizer::unescape)
                .collect::<Vec<_>>()
                .join("")
        })
        .collect()
}

/// Notes text via the tag scanner: on many-shape notes parts this measured
/// faster than a single-pass event reader (0.87~0.95ms vs 1.36~1.62ms on
/// 400/1,200-shape synthetic notes), so the scanner stays for notes only.
pub(crate) fn extract_notes_xml_text(notes_xml: &str) -> Option<String> {
    let mut non_empty = Vec::new();
    let mut saw_included = false;
    for sp in extract_tag_bodies(notes_xml, "p:sp") {
        let nv_pr = extract_tag_bodies(sp, "p:nvSpPr")
            .first()
            .copied()
            .unwrap_or(sp);
        let ph_elems = extract_balanced_elements(nv_pr, "p:ph");
        let include = if ph_elems.is_empty() && !nv_pr.contains("<p:ph") {
            true
        } else {
            ph_elems.iter().any(|(a, _)| {
                let ph_type = extract_attr_from_fragment(a, "type");
                !matches!(ph_type, Some("sldImg" | "sldNum" | "hdr" | "ftr" | "dt"))
                    && ph_type == Some("body")
            })
        };
        if include {
            saw_included = true;
            let text = shape_paragraph_texts(sp).join("\n");
            if !text.is_empty() {
                non_empty.push(text);
            }
        }
    }
    if !non_empty.is_empty() {
        Some(non_empty.join("\n"))
    } else if saw_included {
        Some(String::new())
    } else {
        None
    }
}
