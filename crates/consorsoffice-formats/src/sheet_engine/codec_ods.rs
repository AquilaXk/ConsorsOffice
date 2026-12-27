//! OpenDocument Spreadsheet (`.ods`) parity adapter backed by `sheet_engine::ods`
//! with `xlsx6::ooxml::read_opc_zip_with_limits` + PD-262 preflight + Fail-Closed checks.

use crate::{ConsorsOfficeError, OdsUnpacked, SheetStyling, XlsxFormulaCache};

/// Translates spreadsheet A1 formula syntax to ODF 1.3 OpenFormula.
pub fn to_open_formula(formula: &str) -> String {
    super::ods::open_formula_syntax::to_open_formula_syntax_impl(formula)
}

/// Translates ODF 1.3 OpenFormula syntax to canonical spreadsheet A1 syntax.
pub fn from_open_formula(formula: &str) -> String {
    super::ods::open_formula_syntax::normalize_ods_formula_impl(formula)
}

/// Packs multi-sheet workbook and styling into an `.ods` archive with `mimetype` first & STORED
/// and 90:1 self-save ratio guard.
pub fn pack_ods_via_xlsx6(
    sheets: &[OdsUnpacked],
    caches: &[XlsxFormulaCache],
    stylings: &[SheetStyling],
) -> Result<Vec<u8>, ConsorsOfficeError> {
    super::ods::pack_ods(sheets, caches, stylings)
}

/// Unpacks an `.ods` archive enforcing `xlsx6` OPC ZIP limits, ODF manifest encryption,
/// mimetype validation, DTD/XXE on every XML entry, Fail-Closed sidecar checks, and PD-262
/// cumulative 256 MiB DecodeBudget.
pub fn unpack_ods_via_xlsx6(
    bytes: &[u8],
    with_styling: bool,
) -> Result<super::UnpackedWorkbook, ConsorsOfficeError> {
    super::ods::unpack_ods(bytes, with_styling)
}
