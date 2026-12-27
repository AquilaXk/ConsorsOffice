pub use crate::biff8_xls_codec::*;
pub use crate::slide_engine::{ppt_legacy_slides_loss, ppt_save_loss, PptSaveLoss};
use crate::ConsorsOfficeError;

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
