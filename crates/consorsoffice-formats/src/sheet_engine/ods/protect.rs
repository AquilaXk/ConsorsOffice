//! Protection in an ODS file (PD-216).

use std::fmt::Write;

use crate::rtf_xml_helpers::extract_attr_from_fragment;
use crate::sheet_protect::{
    credential_within_bounds, Credential, OdfKey, SheetProtection, WorkbookProtection, AUTO_FILTER,
    DELETE_COLUMNS, DELETE_ROWS, FLAG_NAMES, INSERT_COLUMNS, INSERT_ROWS, OBJECTS, PIVOT_TABLES,
    SCENARIOS, SELECT_LOCKED_CELLS, SELECT_UNLOCKED_CELLS,
};
use crate::{ConsorsOfficeError, SheetStyling, XmlSanitizer};

const ALLOW_ATTRS: [(&str, u16); 8] = [
    ("loext:select-protected-cells", SELECT_LOCKED_CELLS),
    ("loext:select-unprotected-cells", SELECT_UNLOCKED_CELLS),
    ("loext:insert-columns", INSERT_COLUMNS),
    ("loext:insert-rows", INSERT_ROWS),
    ("loext:delete-columns", DELETE_COLUMNS),
    ("loext:delete-rows", DELETE_ROWS),
    ("loext:use-autofilter", AUTO_FILTER),
    ("loext:use-pivot", PIVOT_TABLES),
];

const ODS_LOCKED: u16 = {
    let mut deny = 0u16;
    let mut i = 0;
    while i < FLAG_NAMES.len() {
        deny |= FLAG_NAMES[i].1;
        i += 1;
    }
    deny
};

fn too_long() -> ConsorsOfficeError {
    ConsorsOfficeError::ResourceBudgetExceeded(
        "ODS 보호 정보의 문자열이 허용 길이를 초과했습니다.".to_string(),
    )
}

fn read_key(tag: &str) -> Result<Credential, ConsorsOfficeError> {
    let key = extract_attr_from_fragment(tag, "table:protection-key").map(XmlSanitizer::unescape);
    let algorithm = extract_attr_from_fragment(tag, "table:protection-key-digest-algorithm")
        .map(XmlSanitizer::unescape);
    let credential = match (key, algorithm) {
        (None, None) => return Ok(Credential::None),
        (None, Some(algorithm)) => Credential::Odf(OdfKey {
            key: String::new(),
            algorithm: Some(algorithm),
        }),
        (Some(key), algorithm) => Credential::Odf(OdfKey { key, algorithm }),
    };
    if credential_within_bounds(&credential) {
        Ok(credential)
    } else {
        Err(too_long())
    }
}

fn write_key(xml: &mut String, credential: &Credential) {
    if let Some(odf) = credential.odf_part() {
        let _ = write!(
            xml,
            " table:protection-key=\"{}\"",
            XmlSanitizer::escape(&odf.key)
        );
        if let Some(algorithm) = &odf.algorithm {
            let _ = write!(
                xml,
                " table:protection-key-digest-algorithm=\"{}\"",
                XmlSanitizer::escape(algorithm)
            );
        }
    }
}

fn is_true(tag: &str, name: &str) -> bool {
    extract_attr_from_fragment(tag, name) == Some("true")
}

fn is_closed(tag: &str, name: &str) -> bool {
    extract_attr_from_fragment(tag, name).is_some_and(|v| v.trim() != "false")
}

pub(crate) fn table_attrs(protect: &SheetProtection) -> String {
    let mut xml = String::new();
    if protect.on {
        xml.push_str(" table:protected=\"true\"");
        write_key(&mut xml, &protect.credential);
    }
    xml
}

pub(crate) fn table_protection_xml(protect: &SheetProtection) -> String {
    if !protect.on {
        return String::new();
    }
    let mut xml = String::from("<loext:table-protection");
    for (name, bit) in ALLOW_ATTRS {
        let _ = write!(xml, " {name}=\"{}\"", protect.deny & bit == 0);
    }
    xml.push_str("/>");
    xml
}

pub(crate) fn body_attrs(protect: &WorkbookProtection) -> String {
    let mut xml = String::new();
    if protect.lock_structure {
        xml.push_str(" table:structure-protected=\"true\"");
        write_key(&mut xml, &protect.credential);
    }
    xml
}

fn start_tag<'a>(xml: &'a str, name: &str) -> Option<&'a str> {
    let open = format!("<{name}");
    let mut from = 0;
    while let Some(at) = xml[from..].find(&open) {
        let begin = from + at + open.len();
        let next = xml.as_bytes().get(begin).copied();
        if matches!(next, Some(b' ' | b'>' | b'/' | b'\t' | b'\n' | b'\r')) {
            let end = begin + xml[begin..].find('>')?;
            return Some(&xml[begin..end]);
        }
        from = begin;
    }
    None
}

pub(crate) fn read_protection(
    content_xml: &str,
    stylings: &mut [(String, SheetStyling)],
) -> Result<(), ConsorsOfficeError> {
    if !content_xml.contains("protected") {
        return Ok(());
    }
    if let (Some(tag), Some((_, first))) = (
        start_tag(content_xml, "office:spreadsheet"),
        stylings.first_mut(),
    ) {
        if is_closed(tag, "table:structure-protected") {
            first.workbook_protect = Some(WorkbookProtection {
                lock_structure: true,
                credential: read_key(tag)?,
                ..WorkbookProtection::default()
            });
        }
    }
    for (attrs, inner) in
        crate::rtf_xml_helpers::extract_balanced_elements(content_xml, "table:table")
    {
        if !is_closed(attrs, "table:protected") || start_tag(inner, "table:scenario").is_some() {
            continue;
        }
        let Some(name) =
            extract_attr_from_fragment(attrs, "table:name").map(XmlSanitizer::unescape)
        else {
            continue;
        };
        let Some((_, styling)) = stylings.iter_mut().find(|(n, _)| *n == name) else {
            continue;
        };
        let mut deny = ODS_LOCKED & !(SELECT_LOCKED_CELLS | SELECT_UNLOCKED_CELLS);
        if let Some(at) = inner.find("<loext:table-protection") {
            let tag = start_tag(&inner[at..], "loext:table-protection").unwrap_or("");
            deny = ODS_LOCKED;
            for (name, bit) in ALLOW_ATTRS {
                if is_true(tag, name) {
                    deny &= !bit;
                }
            }
        }
        deny |= OBJECTS | SCENARIOS;
        let ranges = styling
            .protect
            .as_ref()
            .map(|kept| kept.ranges.clone())
            .unwrap_or_default();
        styling.protect = Some(SheetProtection {
            on: true,
            deny,
            credential: read_key(attrs)?,
            ranges,
        });
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{PasswordCheck, FORMAT_CELLS};

    fn read(xml: &str, names: &[&str]) -> Vec<(String, SheetStyling)> {
        let mut stylings: Vec<(String, SheetStyling)> = names
            .iter()
            .map(|name| ((*name).to_string(), SheetStyling::default()))
            .collect();
        read_protection(xml, &mut stylings).unwrap();
        stylings
    }

    #[test]
    fn a_protected_table_with_options_and_a_key() {
        let key = Credential::new_odf("pw").unwrap();
        let mut p = SheetProtection::locked_with(key);
        p.deny &= !(INSERT_ROWS | SELECT_LOCKED_CELLS | SELECT_UNLOCKED_CELLS);
        let xml = format!(
            "<office:spreadsheet><table:table table:name=\"A\"{}>{}<table:table-row/></table:table><table:table table:name=\"B\"></table:table></office:spreadsheet>",
            table_attrs(&p),
            table_protection_xml(&p)
        );
        let read = read(&xml, &["A", "B"]);
        let got = read[0].1.protect.as_ref().unwrap();
        assert!(got.on && got.allows(INSERT_ROWS) && !got.allows(DELETE_ROWS));
        assert!(got.allows(SELECT_LOCKED_CELLS));
        assert!(!got.allows(FORMAT_CELLS));
        assert_eq!(got.credential.verify("pw"), PasswordCheck::Accepted);
        assert_eq!(got.credential.verify("pwx"), PasswordCheck::Rejected);
        assert!(read[1].1.protect.is_none());
    }
}
