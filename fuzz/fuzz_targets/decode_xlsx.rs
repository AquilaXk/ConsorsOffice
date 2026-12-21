#![no_main]

use consorsoffice_formats::{DecodedContent, FormatDetector, OoxmlCodec, UniversalFormatConverter};
use libfuzzer_sys::fuzz_target;

fuzz_target!(|data: &[u8]| {
    if data.len() > 2 * 1024 * 1024 {
        return;
    }
    let _ = FormatDetector::detect(data, Some("fuzz.xlsx"));
    let _ = OoxmlCodec::unpack_xlsx_multi(data);
    if let Ok((decoded, _)) =
        UniversalFormatConverter::decode_rich_with_styling(data, Some("fuzz.xlsx"))
    {
        if let DecodedContent::Workbook(sheets) = decoded.content {
            if !sheets.is_empty() {
                let _ = OoxmlCodec::pack_xlsx_multi_with_formula_cache(&sheets, &[]);
            }
        }
    }
});
