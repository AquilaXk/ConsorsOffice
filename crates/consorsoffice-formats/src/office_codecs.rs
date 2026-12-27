use crate::decode_budget::DecodeBudget;
pub use crate::odf_hwpx_codecs::*;
pub use crate::rtf_xml_helpers::*;
use crate::sheet_styling::SheetStyling;
use crate::{ConsorsOfficeError, XmlSanitizer, ZipArchiveCodec, ZipSecurityPolicy};

/// Payload for OOXML WordprocessingML (`.docx`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OoxmlDocxPayload {
    pub title: String,
    pub paragraphs: Vec<String>,
    pub tables: Vec<Vec<Vec<String>>>,
}

/// Payload for OOXML SpreadsheetML (`.xlsx`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OoxmlXlsxPayload {
    pub sheet_name: String,
    pub cells: Vec<(u32, u32, String)>,
}

/// Payload for OOXML PresentationML (`.pptx` and `.ppsx`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OoxmlPptxPayload {
    pub title: String,
    pub is_slideshow: bool,
    pub slides: Vec<(String, Vec<String>, String)>,
}

/// Computed result of a formula cell, written as the SpreadsheetML cached value (`<v>`).
#[derive(Debug, Clone, PartialEq)]
pub enum XlsxCachedValue {
    Number(f64),
    Text(String),
    Boolean(bool),
}

/// Per-sheet formula cache keyed by zero-based `(row, col)`.
pub type XlsxFormulaCache = std::collections::HashMap<(u32, u32), XlsxCachedValue>;

/// ECMA-376 OOXML container codec for `.docx`, `.xlsx`, `.pptx`, and `.ppsx`.
pub struct OoxmlCodec;

impl OoxmlCodec {
    pub const MAX_XLSX_ROWS: u32 = 1_048_576;
    pub const MAX_XLSX_COLS: u32 = 16_384;
    /// Worksheets one workbook may list (PD-175).
    pub const MAX_XLSX_SHEETS: usize = 1_024;

    pub fn pack_docx(payload: &OoxmlDocxPayload) -> Result<Vec<u8>, ConsorsOfficeError> {
        crate::doc_engine::pack_docx_flat(payload)
    }

    pub fn unpack_docx(bytes: &[u8]) -> Result<OoxmlDocxPayload, ConsorsOfficeError> {
        crate::doc_engine::unpack_docx_flat(bytes)
    }

    pub fn pack_xlsx(payload: &OoxmlXlsxPayload) -> Result<Vec<u8>, ConsorsOfficeError> {
        Self::pack_xlsx_multi(&[(payload.sheet_name.clone(), payload.cells.clone())])
    }

    pub fn pack_xlsx_multi(sheets: &[OdsUnpacked]) -> Result<Vec<u8>, ConsorsOfficeError> {
        Self::pack_xlsx_multi_with_formula_cache(sheets, &[])
    }

    pub fn pack_xlsx_multi_with_formula_cache(
        sheets: &[OdsUnpacked],
        caches: &[XlsxFormulaCache],
    ) -> Result<Vec<u8>, ConsorsOfficeError> {
        Self::pack_xlsx_multi_styled(sheets, caches, &[])
    }

    pub fn pack_xlsx_multi_styled(
        sheets: &[OdsUnpacked],
        caches: &[XlsxFormulaCache],
        stylings: &[SheetStyling],
    ) -> Result<Vec<u8>, ConsorsOfficeError> {
        if sheets.len() > Self::MAX_XLSX_SHEETS {
            return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                "XLSX 시트 수가 허용 상한({})을 초과했습니다.",
                Self::MAX_XLSX_SHEETS
            )));
        }
        crate::sheet_styling::check_style_refs(stylings)?;
        crate::sheet_engine::codec_xlsx::pack_xlsx_via_xlsx6(sheets, caches, stylings)
    }

    pub fn unpack_xlsx(bytes: &[u8]) -> Result<OoxmlXlsxPayload, ConsorsOfficeError> {
        let mut sheets = Self::unpack_xlsx_multi(bytes)?;
        let (sheet_name, cells) = if sheets.is_empty() {
            ("Sheet1".to_string(), Vec::new())
        } else {
            sheets.remove(0)
        };
        Ok(OoxmlXlsxPayload { sheet_name, cells })
    }

    pub fn unpack_xlsx_multi(bytes: &[u8]) -> Result<Vec<OdsUnpacked>, ConsorsOfficeError> {
        Ok(crate::sheet_engine::codec_xlsx::unpack_xlsx_via_xlsx6(bytes, false)?.0)
    }

    pub fn unpack_xlsx_styling(
        bytes: &[u8],
    ) -> Result<Vec<(String, SheetStyling)>, ConsorsOfficeError> {
        Ok(crate::sheet_engine::codec_xlsx::unpack_xlsx_via_xlsx6(bytes, true)?.1)
    }

    #[expect(
        clippy::type_complexity,
        reason = "single-pass XLSX unpack returns sheets and styling"
    )]
    pub fn unpack_xlsx_with_styling(
        bytes: &[u8],
    ) -> Result<(Vec<OdsUnpacked>, Vec<(String, SheetStyling)>), ConsorsOfficeError> {
        crate::sheet_engine::codec_xlsx::unpack_xlsx_via_xlsx6(bytes, true)
    }
}

pub(crate) use crate::encrypted_container::checked_zip_xml_entries_for;

/// The XML entries of a package as `(path, text)`, each UTF-8 checked and scanned for DOCTYPE and
/// entity declarations once.
pub(crate) fn checked_zip_xml_entries(
    entries: &[crate::ZipArchiveEntry],
) -> Result<Vec<(&str, &str)>, ConsorsOfficeError> {
    checked_zip_xml_entries_for(entries, None)
}

/// The text of `path` among `parts` from [`checked_zip_xml_entries`].
pub(crate) fn checked_part<'a>(parts: &[(&str, &'a str)], path: &str) -> Option<&'a str> {
    parts.iter().find(|(p, _)| *p == path).map(|(_, xml)| *xml)
}

#[cfg(test)]
#[path = "office_codecs/tests.rs"]
mod tests;
