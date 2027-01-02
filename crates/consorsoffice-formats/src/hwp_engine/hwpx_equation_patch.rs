//! HWPX equation geometry/treat-as-char export patch.
//!
//! `hwp2x` 0.5.8 `serializer/hwpx/shapes.rs::render_legacy_equation_xml` writes only
//! `<hp:equation ...><hp:script>..</hp:script></hp:equation>`, dropping `width`/`height` and
//! `treat_as_char`. The HWPX reader (`parser/hwpx/shapes.rs::EquationBuilder`) already reads
//! `<hp:sz>` and `<hp:pos treatAsChar="0|1">` children, so the fix is on the export side: inject
//! those children into the exported `Contents/section*.xml` equations that need non-default
//! geometry or `treatAsChar="0"`.

use crate::hwp_engine::rhwp_compat::model::{Document, EquationObject, InlineControl, Paragraph};
use crate::{ConsorsOfficeError, ZipArchiveCodec, ZipSecurityPolicy};

fn zip_policy() -> ZipSecurityPolicy {
    ZipSecurityPolicy {
        max_single_entry_uncompressed_bytes: 256 * 1024 * 1024,
        max_total_uncompressed_bytes: 512 * 1024 * 1024,
        max_compression_ratio: f64::INFINITY,
        ..ZipSecurityPolicy::default()
    }
}

fn xml_escape(value: &str) -> String {
    let mut out = String::with_capacity(value.len());
    for ch in value.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&apos;"),
            '\t' | '\n' | '\r' => out.push(ch),
            c if (c as u32) < 0x20 => {}
            _ => out.push(ch),
        }
    }
    out
}

fn collect_paragraph_equations<'a>(paragraph: &'a Paragraph, out: &mut Vec<&'a EquationObject>) {
    for run in &paragraph.runs {
        let Some(control) = run.control.as_ref() else {
            continue;
        };
        match control {
            InlineControl::Equation(equation) => out.push(equation),
            InlineControl::Table(table) => {
                for row in &table.rows {
                    for cell in &row.cells {
                        for child in &cell.paragraphs {
                            collect_paragraph_equations(child, out);
                        }
                    }
                }
            }
            InlineControl::TextBox(text_box) => {
                for child in &text_box.paragraphs {
                    collect_paragraph_equations(child, out);
                }
            }
            InlineControl::Footnote(note) => {
                for child in &note.paragraphs {
                    collect_paragraph_equations(child, out);
                }
            }
            _ => {}
        }
    }
}

fn section_equations(
    section: &crate::hwp_engine::rhwp_compat::model::Section,
) -> Vec<&EquationObject> {
    let mut out = Vec::new();
    // `render_section_prefix_run` serializes headers then footers before the body paragraphs.
    for item in section.headers.iter().chain(section.footers.iter()) {
        for paragraph in &item.paragraphs {
            collect_paragraph_equations(paragraph, &mut out);
        }
    }
    for paragraph in &section.paragraphs {
        collect_paragraph_equations(paragraph, &mut out);
    }
    out
}

fn xml_attr<'a>(tag: &'a str, name: &str) -> Option<&'a str> {
    let needle = format!(" {name}=\"");
    let start = tag.find(&needle)? + needle.len();
    let end = tag[start..].find('"')? + start;
    Some(&tag[start..end])
}

fn equation_matches(
    equation: &EquationObject,
    base_unit: Option<&str>,
    text_color: Option<&str>,
    script_escaped: &str,
) -> bool {
    base_unit == Some(equation.base_size.raw().to_string().as_str())
        && text_color == Some(equation.color.to_css_hex().as_str())
        && script_escaped == xml_escape(&equation.script)
}

fn patch_section_xml(xml: &str, candidates: &[&EquationObject]) -> (String, bool) {
    if candidates.is_empty() {
        return (xml.to_string(), false);
    }
    let mut out = String::with_capacity(xml.len() + 64);
    let mut cursor = 0usize;
    let mut searched_from = 0usize;
    let mut used = vec![false; candidates.len()];
    let mut patched = false;
    while let Some(relative) = xml[cursor..].find("<hp:equation ") {
        let start = cursor + relative;
        let Some(tag_close_rel) = xml[start..].find('>') else {
            break;
        };
        let open_end = start + tag_close_rel + 1;
        let tag = &xml[start..open_end];
        let script_start_rel = xml[open_end..].find("<hp:script>");
        let script_span = script_start_rel.and_then(|offset| {
            let content_start = open_end + offset + "<hp:script>".len();
            let close_rel = xml[content_start..].find("</hp:script>")?;
            Some((content_start, content_start + close_rel))
        });
        let base_unit = xml_attr(tag, "baseUnit");
        let text_color = xml_attr(tag, "textColor");
        let script_escaped = script_span.map_or("", |(s, e)| &xml[s..e]);
        let mut matched = None;
        if searched_from < candidates.len()
            && !used[searched_from]
            && equation_matches(
                candidates[searched_from],
                base_unit,
                text_color,
                script_escaped,
            )
        {
            matched = Some(searched_from);
        } else {
            for (index, candidate) in candidates.iter().enumerate() {
                if !used[index]
                    && equation_matches(candidate, base_unit, text_color, script_escaped)
                {
                    matched = Some(index);
                    break;
                }
            }
        }
        out.push_str(&xml[cursor..open_end]);
        cursor = open_end;
        let Some(index) = matched else {
            continue;
        };
        used[index] = true;
        if index == searched_from {
            searched_from += 1;
            while searched_from < candidates.len() && used[searched_from] {
                searched_from += 1;
            }
        }
        let equation = candidates[index];
        let needs_size = equation.width.raw() != 0 || equation.height.raw() != 0;
        let needs_pos = !equation.treat_as_char;
        if !needs_size && !needs_pos {
            continue;
        }
        if needs_size {
            out.push_str(&format!(
                "<hp:sz width=\"{}\" height=\"{}\"/>",
                equation.width.raw(),
                equation.height.raw()
            ));
        }
        if needs_pos {
            out.push_str("<hp:pos treatAsChar=\"0\"/>");
        }
        patched = true;
    }
    out.push_str(&xml[cursor..]);
    (out, patched)
}

fn section_index_from_path(path: &str) -> Option<usize> {
    let lower = path.to_ascii_lowercase();
    let rest = lower
        .strip_prefix("contents/section")?
        .strip_suffix(".xml")?;
    rest.parse::<usize>().ok()
}

/// Patches exported HWPX `Contents/section*.xml` equations with `treatAsChar`/size children that
/// `hwp2x` 0.5.8 drops on export. Returns the input bytes unchanged when nothing needs patching.
pub(crate) fn patch_hwpx_equation_roundtrip(
    bytes: &[u8],
    doc: &Document,
) -> Result<Vec<u8>, ConsorsOfficeError> {
    let needs_patch = doc.sections.iter().any(|section| {
        section_equations(section).iter().any(|equation| {
            !equation.treat_as_char || equation.width.raw() != 0 || equation.height.raw() != 0
        })
    });
    if !needs_patch {
        return Ok(bytes.to_vec());
    }
    let entries = ZipArchiveCodec::unpack(bytes, &zip_policy())?;
    let mut mimetype: Option<(String, Vec<u8>)> = None;
    let mut ordered: Vec<(String, Vec<u8>)> = Vec::with_capacity(entries.len());
    let mut changed = false;
    for entry in entries {
        if entry.path == "mimetype" {
            mimetype = Some((entry.path, entry.data));
            continue;
        }
        let mut data = entry.data;
        if let Some(section_index) = section_index_from_path(&entry.path) {
            if let Some(section) = doc.sections.get(section_index) {
                if let Ok(text) = std::str::from_utf8(&data) {
                    let candidates = section_equations(section);
                    let (patched, patched_any) = patch_section_xml(text, &candidates);
                    if patched_any {
                        data = patched.into_bytes();
                        changed = true;
                    }
                }
            }
        }
        ordered.push((entry.path, data));
    }
    if !changed {
        return Ok(bytes.to_vec());
    }
    if let Some(mt) = mimetype {
        ordered.insert(0, mt);
    }
    ZipArchiveCodec::pack_compressed(&ordered)
}
