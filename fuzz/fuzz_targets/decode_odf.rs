#![no_main]

use consorsoffice_formats::{
    DecodedContent, DocumentFormat, FormatDetector, OdfCodec, UniversalFormatConverter,
};
use libfuzzer_sys::fuzz_target;

fuzz_target!(|data: &[u8]| {
    if data.len() > 2 * 1024 * 1024 {
        return;
    }
    let _ = FormatDetector::detect(data, None);
    let _ = OdfCodec::unpack_odt(data);
    let _ = OdfCodec::unpack_ods_multi(data);
    let _ = OdfCodec::unpack_ods_with_styling(data);
    let _ = OdfCodec::unpack_odp(data);
    let _ = OdfCodec::unpack_odp_rich(data);
    if let Ok((decoded, _, deck)) = UniversalFormatConverter::decode_rich_full(data, None) {
        match (decoded.format, &decoded.content, deck.as_ref()) {
            (DocumentFormat::Odt, DecodedContent::Document(doc), _) => {
                let _ = UniversalFormatConverter::encode_rich(doc, DocumentFormat::Odt, None);
            }
            (DocumentFormat::Ods, DecodedContent::Workbook(sheets), _) if !sheets.is_empty() => {
                let _ = OdfCodec::pack_ods_multi_styled_with_cache(sheets, &[], &[]);
            }
            (DocumentFormat::Odp, _, Some(rich_deck)) if !rich_deck.slides.is_empty() => {
                let _ =
                    UniversalFormatConverter::encode_rich_slides(rich_deck, DocumentFormat::Odp);
            }
            _ => {}
        }
    }
});
