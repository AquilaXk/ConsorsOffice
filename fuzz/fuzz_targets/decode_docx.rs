#![no_main]

use consorsoffice_formats::{
    DecodedContent, DocumentFormat, FormatDetector, OoxmlCodec, UniversalFormatConverter,
};
use libfuzzer_sys::fuzz_target;

fuzz_target!(|data: &[u8]| {
    if data.len() > 2 * 1024 * 1024 {
        return;
    }
    let _ = FormatDetector::detect(data, Some("fuzz.docx"));
    let _ = FormatDetector::detect(data, None);
    let _ = OoxmlCodec::unpack_docx(data);
    if let Ok(decoded) = UniversalFormatConverter::decode_rich(data, Some("fuzz.docx")) {
        if decoded.format == DocumentFormat::Docx {
            if let DecodedContent::Document(doc) = decoded.content {
                let _ = UniversalFormatConverter::encode_rich(&doc, DocumentFormat::Docx, None);
            }
        }
    }
});
