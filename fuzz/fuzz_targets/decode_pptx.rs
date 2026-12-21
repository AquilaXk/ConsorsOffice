#![no_main]

use consorsoffice_formats::{DocumentFormat, FormatDetector, OoxmlCodec, UniversalFormatConverter};
use libfuzzer_sys::fuzz_target;

fuzz_target!(|data: &[u8]| {
    if data.len() > 2 * 1024 * 1024 {
        return;
    }
    let _ = FormatDetector::detect(data, Some("fuzz.pptx"));
    let _ = OoxmlCodec::unpack_pptx(data);
    if let Ok((_, _, Some(deck))) =
        UniversalFormatConverter::decode_rich_full(data, Some("fuzz.pptx"))
    {
        if !deck.slides.is_empty() {
            let _ = UniversalFormatConverter::encode_rich_slides(&deck, DocumentFormat::Pptx);
        }
    }
});
