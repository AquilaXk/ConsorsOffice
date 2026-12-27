pub use crate::slide_engine::{ppt_legacy_slides_loss, ppt_save_loss, PptSaveLoss};
use crate::{ConsorsOfficeError, SheetLinks, SheetStyling, XlsxFormulaCache};

/// Legacy `.xls` BIFF8 spreadsheet payload model.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LegacyXlsPayload {
    pub sheet_name: String,
    pub cells: Vec<(u32, u32, String)>,
}

/// Legacy `.doc` payload model.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LegacyDocPayload {
    pub title: String,
    pub paragraphs: Vec<String>,
    pub tables: Vec<Vec<Vec<String>>>,
}

/// Slide record inside a legacy `.ppt` presentation stream.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LegacyPptSlide {
    pub title: String,
    pub bullets: Vec<String>,
    pub notes: String,
    pub theme: String,
    pub transition: String,
}

/// Legacy `.ppt` presentation payload model.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LegacyPptPayload {
    pub title: String,
    pub slides: Vec<LegacyPptSlide>,
}

/// Legacy OLE2 binary codecs for `.doc`, `.xls` (BIFF8), and `.ppt`.
pub struct LegacyOle2Codec;

impl LegacyOle2Codec {
    pub const DOC_FIB_MAGIC: u16 = 0xA5EC;
    pub const DOC_FIB_VERSION: u16 = 0x00C1;
    pub const DOC_FLAG_ENCRYPTED: u16 = 0x0100;
    pub const DOC_FLAG_WHICH_TBL_STM: u16 = 0x0200;
    pub const DOC_TRAILER_MAGIC: u32 = 0x454F_4443;
    pub const DOC_FIB_MARKER: u32 = 0x454F_4443;

    pub const RT_DOCUMENT: u16 = 0x03E8;
    pub const RT_SLIDE: u16 = 0x03EE;
    pub const RT_SLIDE_ATOM: u16 = 0x03EF;
    pub const RT_SLIDE_PERSIST_ATOM: u16 = 0x03F3;
    pub const RT_SLIDE_LIST_WITH_TEXT: u16 = 0x0FF0;
    pub const RT_TEXT_HEADER_ATOM: u16 = 0x0F9F;
    pub const RT_TEXT_CHARS_ATOM: u16 = 0x0FA0;
    pub const RT_TEXT_BYTES_ATOM: u16 = 0x0FA8;
    pub const PPT_RT_TEXT_CHARS_ATOM: u16 = 0x0FA0;

    pub const BIFF8_BOF: u16 = 0x0809;
    pub const BIFF8_EOF: u16 = 0x000A;
    pub const BIFF8_FILEPASS: u16 = 0x002F;
    pub const BIFF8_FONT: u16 = 0x0031;
    pub const BIFF8_CONTINUE: u16 = 0x003C;
    pub const BIFF8_BOUNDSHEET: u16 = 0x0085;
    pub const BIFF8_MULRK: u16 = 0x00BD;
    pub const BIFF8_XF: u16 = 0x00E0;
    pub const BIFF8_SST: u16 = 0x00FC;
    pub const BIFF8_LABELSST: u16 = 0x00FD;
    pub const BIFF8_DIMENSIONS: u16 = 0x0200;
    pub const BIFF8_NUMBER: u16 = 0x0203;
    pub const BIFF8_LABEL: u16 = 0x0204;
    pub const BIFF8_BOOLERR: u16 = 0x0205;
    pub const BIFF8_STRING: u16 = 0x0207;
    pub const BIFF8_RK: u16 = 0x027E;
    pub const BIFF8_FORMULA: u16 = 0x0006;

    /// Sheet names a BIFF8 workbook accepts.
    pub fn sanitize_sheet_names<S: AsRef<str>>(names: &[S]) -> Vec<String> {
        crate::sheet_styling::sheet_names::sanitize_sheet_names(names)
    }

    pub fn pack_xls(payload: &LegacyXlsPayload) -> Result<Vec<u8>, ConsorsOfficeError> {
        Self::pack_xls_multi(std::slice::from_ref(payload))
    }

    pub fn pack_xls_multi(sheets: &[LegacyXlsPayload]) -> Result<Vec<u8>, ConsorsOfficeError> {
        Self::pack_xls_multi_with_formula_cache(sheets, &[])
    }

    pub fn pack_xls_multi_with_formula_cache(
        sheets: &[LegacyXlsPayload],
        caches: &[XlsxFormulaCache],
    ) -> Result<Vec<u8>, ConsorsOfficeError> {
        crate::sheet_engine::codec_xls::pack_xls_payloads_via_xlsx6(sheets, true, caches, &[], &[])
    }

    pub fn pack_xls_multi_values(
        sheets: &[LegacyXlsPayload],
    ) -> Result<Vec<u8>, ConsorsOfficeError> {
        crate::sheet_engine::codec_xls::pack_xls_payloads_via_xlsx6(sheets, false, &[], &[], &[])
    }

    pub fn pack_xls_multi_values_linked(
        sheets: &[LegacyXlsPayload],
        links: &[SheetLinks],
    ) -> Result<Vec<u8>, ConsorsOfficeError> {
        crate::sheet_engine::codec_xls::pack_xls_payloads_via_xlsx6(sheets, false, &[], links, &[])
    }

    pub fn pack_xls_multi_values_styled(
        sheets: &[LegacyXlsPayload],
        links: &[SheetLinks],
        stylings: &[SheetStyling],
    ) -> Result<Vec<u8>, ConsorsOfficeError> {
        crate::sheet_engine::codec_xls::pack_xls_payloads_via_xlsx6(
            sheets,
            false,
            &[],
            links,
            stylings,
        )
    }

    pub fn xls_color_losses(stylings: &[SheetStyling]) -> (u32, u32) {
        crate::sheet_engine::codec_xls::xls_color_losses(stylings)
    }

    pub fn unpack_xls(bytes: &[u8]) -> Result<LegacyXlsPayload, ConsorsOfficeError> {
        let mut sheets = Self::unpack_xls_multi(bytes)?;
        if sheets.is_empty() {
            Ok(LegacyXlsPayload {
                sheet_name: "Sheet1".to_string(),
                cells: Vec::new(),
            })
        } else {
            Ok(sheets.remove(0))
        }
    }

    pub fn unpack_xls_multi(bytes: &[u8]) -> Result<Vec<LegacyXlsPayload>, ConsorsOfficeError> {
        let (sheets, _) = crate::sheet_engine::codec_xls::unpack_xls_via_xlsx6(bytes, false)?;
        Ok(sheets
            .into_iter()
            .map(|(sheet_name, cells)| LegacyXlsPayload { sheet_name, cells })
            .collect())
    }

    #[expect(
        clippy::type_complexity,
        reason = "single-pass XLS unpack returns sheets and styling"
    )]
    pub fn unpack_xls_with_styling(
        bytes: &[u8],
    ) -> Result<(Vec<crate::OdsUnpacked>, Vec<(String, SheetStyling)>), ConsorsOfficeError> {
        crate::sheet_engine::codec_xls::unpack_xls_via_xlsx6(bytes, true)
    }
    pub fn pack_doc(payload: &LegacyDocPayload) -> Result<Vec<u8>, ConsorsOfficeError> {
        crate::doc_engine::pack_doc_flat(payload)
    }

    pub fn unpack_doc(bytes: &[u8]) -> Result<LegacyDocPayload, ConsorsOfficeError> {
        crate::doc_engine::unpack_doc_flat(bytes)
    }

    pub fn pack_ppt(payload: &LegacyPptPayload) -> Result<Vec<u8>, ConsorsOfficeError> {
        crate::slide_engine::pack_legacy_ppt(payload)
    }

    pub fn unpack_ppt(bytes: &[u8]) -> Result<LegacyPptPayload, ConsorsOfficeError> {
        crate::slide_engine::unpack_legacy_ppt(bytes)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ole2_codec::encode_utf16le_swar;
    use crate::{
        DocumentFormat, FormatDetector, Hwp5Codec, Hwp5DocumentPayload, Hwp5ParagraphRecord,
        Ole2ContainerCodec,
    };

    #[test]
    fn test_ole2_hwp5_and_legacy_codecs_roundtrip() {
        let hwp_payload = Hwp5DocumentPayload {
            version: (5, 0, 3, 0),
            is_template: false,
            agency_name: "행정안전부 디지털정부실".to_string(),
            document_number: "고시 제2026-42호".to_string(),
            paragraphs: vec![
                Hwp5ParagraphRecord {
                    text: "1. 표준 전자문서 호환성 검증".to_string(),
                    style_name: "기관표제".to_string(),
                    is_official_header: true,
                },
                Hwp5ParagraphRecord {
                    text: "가. 32비트 레코드 헤더 및 UTF-16LE 본문 보존".to_string(),
                    style_name: "본문".to_string(),
                    is_official_header: false,
                },
            ],
            table_cells: vec![vec!["항목".to_string(), "상태".to_string()]],
        };
        let hwp_bytes = Hwp5Codec::pack(&hwp_payload).unwrap();
        assert_eq!(
            FormatDetector::detect(&hwp_bytes, Some("test.hwp")).unwrap(),
            DocumentFormat::Hwp
        );
        let decoded_hwp = Hwp5Codec::unpack(&hwp_bytes).unwrap();
        assert_eq!(decoded_hwp, hwp_payload);

        let xls_payload = LegacyXlsPayload {
            sheet_name: "예산시트".to_string(),
            cells: vec![
                (0, 0, "항목".to_string()),
                (0, 1, "1500".to_string()),
                (0, 2, "=B1*2".to_string()),
            ],
        };
        let xls_bytes = LegacyOle2Codec::pack_xls(&xls_payload).unwrap();
        let decoded_xls = LegacyOle2Codec::unpack_xls(&xls_bytes).unwrap();
        assert_eq!(decoded_xls, xls_payload);
    }

    #[test]
    fn test_hwp5_para_text_control_chars_and_cfb_dir_cmp() {
        assert_eq!(
            Ole2ContainerCodec::cmp_cfb_dir_names("DocInfo", "docinfo"),
            std::cmp::Ordering::Equal
        );
        assert_eq!(
            Ole2ContainerCodec::cmp_cfb_dir_names("a", "BB"),
            std::cmp::Ordering::Less
        );

        const HWP5_CTRL_SECTION_COL: u16 = 0x0002;
        const HWP5_CTRL_DRAWING_TABLE: u16 = 0x000B;
        const HWP5_CTRL_INLINE_TAB: u16 = 0x0009;
        const HWP5_CTRL_HYPHEN: u16 = 0x0018;
        let mut payload = Vec::new();
        payload.extend_from_slice(&encode_utf16le_swar("문단앞"));
        payload.extend_from_slice(&HWP5_CTRL_SECTION_COL.to_le_bytes());
        for i in 0..6u16 {
            payload.extend_from_slice(&(0xAC00 + i).to_le_bytes());
        }
        payload.extend_from_slice(&HWP5_CTRL_SECTION_COL.to_le_bytes());
        payload.extend_from_slice(&HWP5_CTRL_DRAWING_TABLE.to_le_bytes());
        for i in 0..6u16 {
            payload.extend_from_slice(&(0xAC00 + i).to_le_bytes());
        }
        payload.extend_from_slice(&HWP5_CTRL_DRAWING_TABLE.to_le_bytes());
        payload.extend_from_slice(&HWP5_CTRL_INLINE_TAB.to_le_bytes());
        payload.extend_from_slice(&[0u8; 12]);
        payload.extend_from_slice(&HWP5_CTRL_INLINE_TAB.to_le_bytes());
        payload.extend_from_slice(&HWP5_CTRL_HYPHEN.to_le_bytes());
        payload.extend_from_slice(&encode_utf16le_swar("문단뒤"));
        payload.extend_from_slice(&0x000Au16.to_le_bytes());
        payload.extend_from_slice(&encode_utf16le_swar("둘째줄"));
        payload.extend_from_slice(&0x000Du16.to_le_bytes());

        let decoded = Hwp5Codec::decode_hwp5_para_text(&payload).unwrap();
        assert_eq!(decoded, "문단앞\t\u{00AD}문단뒤\n둘째줄");
    }
}
