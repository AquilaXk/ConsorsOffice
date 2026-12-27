//! HWPX codec helpers for Word-style fields and bookmarks (`PD-421`).
//!
//! Standards:
//! - KS X 6101 (OWPML) `hp:bookmark` and `hp:fieldBegin`/`hp:fieldEnd` restricted to the
//!   valid OWPML `FieldType` enumeration (`BOOKMARK`, `DATE`, `DOC_DATE`, `CROSSREF`, `FORMULA`).

use crate::rich_word_features::{field_code_verb, safe_bookmark_name, safe_field_code};
use crate::XmlSanitizer;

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
    let field_type = match field_code_verb(&safe) {
        "DATE" | "TIME" => "DATE",
        "REF" | "PAGEREF" => "CROSSREF",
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

/// Validates and recovers a safe field code from an HWPX `hp:fieldBegin` type and `Command` param.
pub(crate) fn hwpx_field_code_from_begin(field_type: &str, command: &str) -> Option<String> {
    if !matches!(field_type, "DATE" | "DOC_DATE" | "CROSSREF" | "FORMULA") {
        return None;
    }
    safe_field_code(command).or_else(|| {
        (matches!(field_type, "DATE" | "DOC_DATE") && command.trim().is_empty())
            .then(|| "DATE".to_string())
    })
}
