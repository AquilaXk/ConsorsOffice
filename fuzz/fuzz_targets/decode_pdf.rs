#![no_main]

use consorsoffice_formats::{FormatDetector, PdfSerializer, UniversalFormatConverter};
use libfuzzer_sys::fuzz_target;

fuzz_target!(|data: &[u8]| {
    if data.len() > 2 * 1024 * 1024 {
        return;
    }
    let _ = FormatDetector::detect(data, Some("fuzz.pdf"));
    let _ = consorsoffice_formats::is_pdf_encrypted(data);
    let _ = PdfSerializer::parse(data);
    let _ = UniversalFormatConverter::decode_rich(data, Some("fuzz.pdf"));
});
