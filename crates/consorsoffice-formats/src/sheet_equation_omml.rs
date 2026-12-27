//! Worksheet floating equation OMML validation (`ECMA-376 Part 1 §22.1`, `PD-470`).

use crate::rich_word_blocks::checked_omml;

pub const MAX_SHAPE_OMML_BYTES: usize = 32_768;

/// Returns `(normalized_omml, fallback_text)` iff `omml` satisfies the crate's fail-closed OMML contract.
pub fn validate_sheet_omml(omml: &str) -> Option<(String, String)> {
    if omml.len() > MAX_SHAPE_OMML_BYTES {
        return None;
    }
    checked_omml(omml)
}
