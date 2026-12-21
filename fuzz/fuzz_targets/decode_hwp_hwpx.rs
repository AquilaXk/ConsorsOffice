#![no_main]

use consorsoffice_formats::{
    DecodedContent, DocumentFormat, FormatDetector, Hwp5Codec, HwpxCodec, UniversalFormatConverter,
};
use libfuzzer_sys::fuzz_target;

fuzz_target!(|data: &[u8]| {
    if data.len() > 2 * 1024 * 1024 {
        return;
    }
    let _ = FormatDetector::detect(data, None);
    let _ = Hwp5Codec::unpack(data);
    let _ = HwpxCodec::unpack(data);
    if let Ok(decoded) = UniversalFormatConverter::decode_rich(data, Some("fuzz.hwpx")) {
        if let DecodedContent::Document(doc) = decoded.content {
            if decoded.format == DocumentFormat::Hwpx {
                let _ = UniversalFormatConverter::encode_rich(&doc, DocumentFormat::Hwpx, None);
            }
        }
    }
    let _ = UniversalFormatConverter::decode_rich(data, Some("fuzz.hwp"));
});
