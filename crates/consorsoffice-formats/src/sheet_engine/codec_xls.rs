//! Legacy BIFF8 `.xls` OLE2 codec entrypoints delegating to the full-parity `sheet_engine::xls`
//! reader/writer with Fail-Closed OLE2/MS-OFFCRYPTO/`FILEPASS`/256 MiB preflight enforcement.

use crate::{
    ConsorsOfficeError, LegacyXlsPayload, OdsUnpacked, SheetLinks, SheetStyling, XlsxFormulaCache,
};

/// Packs sheets into an OLE2 + BIFF8 `.xls` binary container.
pub fn pack_xls_via_xlsx6(
    sheets: &[OdsUnpacked],
    caches: &[XlsxFormulaCache],
    stylings: &[SheetStyling],
) -> Result<Vec<u8>, ConsorsOfficeError> {
    let payloads: Vec<LegacyXlsPayload> = sheets
        .iter()
        .map(|(sheet_name, cells)| LegacyXlsPayload {
            sheet_name: sheet_name.clone(),
            cells: cells.clone(),
        })
        .collect();
    let links: Vec<SheetLinks> = stylings.iter().map(|s| s.links.clone()).collect();
    super::xls::pack_xls_multi_inner(&payloads, true, caches, &links, stylings)
}

/// Packs [`LegacyXlsPayload`] slices with optional formula caches, links, and stylings.
pub fn pack_xls_payloads_via_xlsx6(
    sheets: &[LegacyXlsPayload],
    allow_formulas: bool,
    caches: &[XlsxFormulaCache],
    links: &[SheetLinks],
    stylings: &[SheetStyling],
) -> Result<Vec<u8>, ConsorsOfficeError> {
    super::xls::pack_xls_multi_inner(sheets, allow_formulas, caches, links, stylings)
}

/// Counts colours in `stylings` that must be approximated onto the 56-colour BIFF8 palette or
/// dropped because they lie outside the 65,536 × 256 BIFF8 grid.
pub fn xls_color_losses(stylings: &[SheetStyling]) -> (u32, u32) {
    super::xls::xls_color_losses(stylings)
}

/// Unpacks a legacy BIFF8 `.xls` OLE2 binary container, rejecting root MS-OFFCRYPTO streams and
/// BIFF8 `FILEPASS (0x002F)` Fail-Closed with `DocumentFormat::Xls` and enforcing the
/// PD-175 / PD-262 256 MiB cumulative `DecodeBudget`.
pub fn unpack_xls_via_xlsx6(
    bytes: &[u8],
    with_styling: bool,
) -> Result<super::UnpackedWorkbook, ConsorsOfficeError> {
    let (sheets, stylings) = super::xls::unpack_xls_with_styling(bytes)?;
    if with_styling {
        Ok((sheets, stylings))
    } else {
        Ok((sheets, Vec::new()))
    }
}
