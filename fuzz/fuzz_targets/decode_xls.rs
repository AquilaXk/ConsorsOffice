#![no_main]

use consorsoffice_formats::{FormatDetector, LegacyOle2Codec, UniversalFormatConverter};
use libfuzzer_sys::fuzz_target;

fuzz_target!(|data: &[u8]| {
    if data.len() > 2 * 1024 * 1024 {
        return;
    }
    let _ = FormatDetector::detect(data, Some("fuzz.xls"));
    let _ = LegacyOle2Codec::unpack_xls_multi(data);
    let _ = UniversalFormatConverter::decode_rich(data, Some("fuzz.xls"));
});
