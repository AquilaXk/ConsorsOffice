#![no_main]

use consorsoffice_formats::pages_engine;
use consorsoffice_formats::{
    DecodedContent, DocumentFormat, FormatDetector, UniversalFormatConverter,
};
use libfuzzer_sys::fuzz_target;

fuzz_target!(|data: &[u8]| {
    if data.len() > 2 * 1024 * 1024 {
        return;
    }
    let _ = FormatDetector::detect(data, Some("fuzz.pages"));
    let _ = pages_engine::inspect_pages_package(data);
    if let Ok(decoded) = UniversalFormatConverter::decode_rich(data, Some("fuzz.pages")) {
        if decoded.format == DocumentFormat::Pages {
            if let DecodedContent::Document(doc) = decoded.content {
                let _ = UniversalFormatConverter::encode_rich(&doc, DocumentFormat::Pages, None);
            }
        }
    }
});
