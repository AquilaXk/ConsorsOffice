use crate::sheet_styling::SheetStyling;
use crate::ConsorsOfficeError;

/// Unpacked ODF text document (`(title, paragraphs, tables)`).
pub type OdtUnpacked = (String, Vec<String>, Vec<Vec<Vec<String>>>);
/// Unpacked ODF spreadsheet (`(sheet_name, cells)`).
pub type OdsUnpacked = (String, Vec<(u32, u32, String)>);
/// Unpacked multi-sheet ODF spreadsheet (`Vec<(sheet_name, cells)>`).
pub type OdsMultiUnpacked = Vec<(String, Vec<(u32, u32, String)>)>;
/// Unpacked ODF presentation (`(title, slides)`).
pub type OdpUnpacked = (String, Vec<(String, Vec<String>, String)>);

#[allow(dead_code, reason = "helper used by ODF package readers")]
pub(crate) fn ods_budget_error(message: &str) -> ConsorsOfficeError {
    ConsorsOfficeError::ResourceBudgetExceeded(message.to_string())
}

/// ISO/IEC 26300 OpenDocument Format (ODF) container codec for `.odt`, `.ods`, and `.odp`.
pub struct OdfCodec;

impl OdfCodec {
    pub const MIMETYPE_ODT: &str = "application/vnd.oasis.opendocument.text";
    pub const MIMETYPE_ODS: &str = "application/vnd.oasis.opendocument.spreadsheet";
    pub const MIMETYPE_ODP: &str = "application/vnd.oasis.opendocument.presentation";
    pub const MAX_CELLS: usize = 200_000;
    pub const MAX_ROWS: u32 = 1_048_575;
    pub const MAX_COLS: u32 = 16_383;

    pub fn to_open_formula_syntax(formula_without_eq: &str) -> String {
        crate::sheet_engine::ods::open_formula_syntax::to_open_formula_syntax_impl(
            formula_without_eq,
        )
    }

    pub fn normalize_ods_formula(raw: &str) -> String {
        crate::sheet_engine::ods::open_formula_syntax::normalize_ods_formula_impl(raw)
    }

    pub fn pack_odt(
        title: &str,
        paragraphs: &[String],
        tables: &[Vec<Vec<String>>],
    ) -> Result<Vec<u8>, ConsorsOfficeError> {
        crate::doc_engine::pack_odt_flat(title, paragraphs, tables)
    }

    pub fn unpack_odt(bytes: &[u8]) -> Result<OdtUnpacked, ConsorsOfficeError> {
        crate::doc_engine::unpack_odt_flat(bytes)
    }

    pub fn pack_ods(
        sheet_name: &str,
        cells: &[(u32, u32, String)],
    ) -> Result<Vec<u8>, ConsorsOfficeError> {
        Self::pack_ods_multi(&[(sheet_name.to_string(), cells.to_vec())])
    }

    pub fn pack_ods_multi(sheets: &[OdsUnpacked]) -> Result<Vec<u8>, ConsorsOfficeError> {
        Self::pack_ods_multi_styled(sheets, &[])
    }

    pub fn pack_ods_multi_styled(
        sheets: &[OdsUnpacked],
        stylings: &[SheetStyling],
    ) -> Result<Vec<u8>, ConsorsOfficeError> {
        Self::pack_ods_multi_styled_with_cache(sheets, &[], stylings)
    }

    pub fn pack_ods_multi_styled_with_cache(
        sheets: &[OdsUnpacked],
        caches: &[crate::XlsxFormulaCache],
        stylings: &[SheetStyling],
    ) -> Result<Vec<u8>, ConsorsOfficeError> {
        crate::sheet_styling::check_style_refs(stylings)?;
        crate::sheet_engine::codec_ods::pack_ods_via_xlsx6(sheets, caches, stylings)
    }

    pub fn unpack_ods(bytes: &[u8]) -> Result<OdsUnpacked, ConsorsOfficeError> {
        let mut sheets = Self::unpack_ods_multi(bytes)?;
        if sheets.is_empty() {
            Ok(("Sheet1".to_string(), Vec::new()))
        } else {
            Ok(sheets.remove(0))
        }
    }

    pub fn unpack_ods_styling(
        bytes: &[u8],
    ) -> Result<Vec<(String, SheetStyling)>, ConsorsOfficeError> {
        Ok(crate::sheet_engine::codec_ods::unpack_ods_via_xlsx6(bytes, true)?.1)
    }

    pub fn unpack_ods_multi(bytes: &[u8]) -> Result<OdsMultiUnpacked, ConsorsOfficeError> {
        Ok(crate::sheet_engine::codec_ods::unpack_ods_via_xlsx6(bytes, false)?.0)
    }

    pub fn unpack_ods_with_styling(
        bytes: &[u8],
    ) -> Result<(OdsMultiUnpacked, Vec<(String, SheetStyling)>), ConsorsOfficeError> {
        crate::sheet_engine::codec_ods::unpack_ods_via_xlsx6(bytes, true)
    }
}

pub use crate::hwp_engine::{HwpxCodec, HwpxPayload};
