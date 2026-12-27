//! The defined names of a workbook in ODS (PD-214).

use std::collections::HashSet;
use std::fmt::Write;

use crate::rtf_xml_helpers::{
    extract_attr_from_fragment, extract_balanced_elements, format_col_letters,
};
use crate::sheet_names::{
    defined_name_problem, fold_name, DefinedName, MAX_NAMES, MAX_NAME_COMMENT_CHARS,
    MAX_REFERS_TO_CHARS,
};
use crate::{CellBox, OdfCodec, SheetStyling, XmlSanitizer};

pub(crate) const LOEXT_NS: &str =
    "urn:org:documentfoundation:names:experimental:office:xmlns:loext:1.0";

fn ods_sheet(name: &str) -> String {
    if !name.is_empty()
        && name.chars().all(|c| c.is_alphanumeric() || c == '_')
        && !name.starts_with(|c: char| c.is_ascii_digit())
    {
        format!("${name}")
    } else {
        format!("$'{}'", name.replace('\'', "''"))
    }
}

fn plain_range(refers_to: &str) -> Option<(String, CellBox)> {
    let text = refers_to.trim();
    let at = if let Some(rest) = text.strip_prefix('\'') {
        let mut i = 0;
        let bytes = rest.as_bytes();
        loop {
            let q = rest[i..].find('\'')? + i;
            if bytes.get(q + 1) == Some(&b'\'') {
                i = q + 2;
            } else {
                break q + 2;
            }
        }
    } else {
        text.find('!')?
    };
    let (sheet, range) = text.split_at(at);
    let range = range.strip_prefix('!')?;
    if range.contains([
        '(', ',', ' ', '+', '-', '*', '/', '^', '&', '=', '<', '>', '"', ';',
    ]) {
        return None;
    }
    let sheet = sheet
        .strip_prefix('\'')
        .map_or(sheet, |s| s.strip_suffix('\'').unwrap_or(s))
        .replace("''", "'");
    Some((sheet, CellBox::parse(range)?)).filter(|(s, _)| !s.is_empty() && !s.starts_with('['))
}

fn absolute(cell: (u32, u32)) -> String {
    format!("${}${}", format_col_letters(cell.1), cell.0 + 1)
}

fn push_one(out: &mut String, def: &DefinedName, base_sheet: &str) {
    let _ = write!(out, " table:name=\"{}\"", XmlSanitizer::escape(&def.name));
    let _ = write!(
        out,
        " table:base-cell-address=\"{}.$A$1\"",
        XmlSanitizer::escape(&ods_sheet(base_sheet))
    );
    if !def.comment.is_empty() {
        let _ = write!(
            out,
            " eo:comment=\"{}\"",
            XmlSanitizer::escape(&def.comment)
        );
    }
}

pub(crate) fn names_xml(names: &[DefinedName], scope: Option<&str>, first_sheet: &str) -> String {
    let same = |def: &DefinedName| match (def.scope.as_deref(), scope) {
        (None, None) => true,
        (Some(a), Some(b)) => a.eq_ignore_ascii_case(b) || a.to_lowercase() == b.to_lowercase(),
        _ => false,
    };
    let base = scope.unwrap_or(first_sheet);
    let mut out = String::new();
    for def in names.iter().filter(|d| same(d)) {
        if let Some((sheet, b)) = plain_range(&def.refers_to) {
            out.push_str("<table:named-range");
            push_one(&mut out, def, base);
            let to = if (b.row0, b.col0) == (b.row1, b.col1) {
                String::new()
            } else {
                format!(":.{}", absolute((b.row1, b.col1)))
            };
            let _ = write!(
                out,
                " table:cell-range-address=\"{}\"",
                XmlSanitizer::escape(&format!(
                    "{}.{}{to}",
                    ods_sheet(&sheet),
                    absolute((b.row0, b.col0))
                ))
            );
            if def.hidden {
                out.push_str(" table:range-usable-as=\"hidden\"");
            }
        } else {
            out.push_str("<table:named-expression");
            push_one(&mut out, def, base);
            let _ = write!(
                out,
                " table:expression=\"of:={}\"",
                XmlSanitizer::escape(&OdfCodec::to_open_formula_syntax(&def.refers_to))
            );
            if def.hidden {
                out.push_str(" loext:hidden=\"true\"");
            }
        }
        out.push_str("/>");
    }
    if out.is_empty() {
        out
    } else {
        format!("<table:named-expressions>{out}</table:named-expressions>")
    }
}

pub(crate) fn split_address(part: &str) -> Option<(Option<String>, &str)> {
    let part = part.trim().trim_start_matches('$');
    if let Some(rest) = part.strip_prefix('\'') {
        let mut i = 0;
        let bytes = rest.as_bytes();
        loop {
            let q = rest[i..].find('\'')? + i;
            if bytes.get(q + 1) == Some(&b'\'') {
                i = q + 2;
            } else {
                let sheet = rest[..q].replace("''", "'");
                return Some((Some(sheet), rest[q + 1..].strip_prefix('.')?));
            }
        }
    }
    let dot = part.find('.')?;
    let sheet = &part[..dot];
    Some((
        (!sheet.is_empty()).then(|| sheet.to_string()),
        &part[dot + 1..],
    ))
}

pub(crate) fn quote(sheet: &str) -> String {
    if sheet.chars().all(|c| c.is_alphanumeric() || c == '_')
        && !sheet.starts_with(|c: char| c.is_ascii_digit())
    {
        sheet.to_string()
    } else {
        format!("'{}'", sheet.replace('\'', "''"))
    }
}

fn range_from_ods(address: &str) -> Option<String> {
    let (from, to) = address.split_once(':').unwrap_or((address, address));
    let (sheet, first) = split_address(from)?;
    let sheet = sheet?;
    let (other, last) = split_address(to)?;
    if other.is_some_and(|o| !o.eq_ignore_ascii_case(&sheet)) {
        return None;
    }
    let b = CellBox::parse(&format!("{first}:{last}"))?;
    let tail = if (b.row0, b.col0) == (b.row1, b.col1) {
        String::new()
    } else {
        format!(":{}", absolute((b.row1, b.col1)))
    };
    Some(format!(
        "{}!{}{tail}",
        quote(&sheet),
        absolute((b.row0, b.col0))
    ))
}

fn read_block(
    inner: &str,
    scope: Option<&str>,
    out: &mut Vec<DefinedName>,
    seen: &mut HashSet<(String, Option<String>)>,
    rejected: &mut u32,
) {
    let items = extract_balanced_elements(inner, "table:named-range")
        .into_iter()
        .map(|(attrs, _)| (attrs, true))
        .chain(
            extract_balanced_elements(inner, "table:named-expression")
                .into_iter()
                .map(|(attrs, _)| (attrs, false)),
        );
    for (attrs, is_range) in items {
        let attr = |name: &str| extract_attr_from_fragment(attrs, name).map(XmlSanitizer::unescape);
        let Some(name) = attr("table:name") else {
            continue;
        };
        let (refers_to, hidden) = if is_range {
            (
                attr("table:cell-range-address").and_then(|a| range_from_ods(&a)),
                attr("table:range-usable-as")
                    .is_some_and(|u| u.split_whitespace().any(|t| t == "hidden")),
            )
        } else {
            (
                attr("table:expression")
                    .map(|e| OdfCodec::normalize_ods_formula(&e)[1..].trim().to_string()),
                attr("loext:hidden").as_deref() == Some("true"),
            )
        };
        let comment = attr("eo:comment").unwrap_or_default();
        let usable = refers_to
            .as_ref()
            .is_some_and(|r| r.chars().count() <= MAX_REFERS_TO_CHARS)
            && comment.chars().count() <= MAX_NAME_COMMENT_CHARS
            && defined_name_problem(&name).is_none()
            && out.len() < MAX_NAMES
            && seen.insert((fold_name(&name), scope.map(str::to_lowercase)));
        let Some(refers_to) = refers_to.filter(|_| usable) else {
            *rejected = rejected.saturating_add(1);
            continue;
        };
        out.push(DefinedName {
            name,
            scope: scope.map(str::to_string),
            refers_to,
            comment,
            hidden,
        });
    }
}

pub(crate) fn read_names(content: &str, stylings: &mut [(String, SheetStyling)]) {
    if !content.contains("table:named-expressions") {
        return;
    }
    let mut names = Vec::new();
    let mut seen = HashSet::new();
    let mut rejected = 0u32;
    for (attrs, inner) in extract_balanced_elements(content, "table:table") {
        let Some(table) =
            extract_attr_from_fragment(attrs, "table:name").map(XmlSanitizer::unescape)
        else {
            continue;
        };
        let Some((sheet, _)) = stylings.iter().find(|(n, _)| *n == table) else {
            continue;
        };
        for (_, block) in extract_balanced_elements(inner, "table:named-expressions") {
            read_block(
                block,
                Some(&sheet.clone()),
                &mut names,
                &mut seen,
                &mut rejected,
            );
        }
    }
    let tail = content
        .rfind("</table:table>")
        .map_or(content, |at| &content[at..]);
    for (_, block) in extract_balanced_elements(tail, "table:named-expressions") {
        read_block(block, None, &mut names, &mut seen, &mut rejected);
    }
    if let Some((_, first)) = stylings.first_mut() {
        first.defined_names = names;
        first.names_rejected = rejected;
    }
}
