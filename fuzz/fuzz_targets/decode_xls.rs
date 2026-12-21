#![no_main]

use consorsoffice_formats::{
    DecodedContent, DocumentFormat, FormatDetector, LegacyOle2Codec, LegacyXlsPayload,
    UniversalFormatConverter, MAX_BIFF8_COL, MAX_BIFF8_ROW,
};
use libfuzzer_sys::fuzz_target;

fuzz_target!(|data: &[u8]| {
    if data.len() > 2 * 1024 * 1024 {
        return;
    }
    let _ = FormatDetector::detect(data, Some("fuzz.xls"));
    let _ = LegacyOle2Codec::unpack_xls_multi(data);
    let _ = LegacyOle2Codec::unpack_xls_with_styling(data);
    if let Ok((decoded, _)) =
        UniversalFormatConverter::decode_rich_with_styling(data, Some("fuzz.xls"))
    {
        if decoded.format == DocumentFormat::Xls {
            if let DecodedContent::Workbook(sheets) = decoded.content {
                if !sheets.is_empty() {
                    let payloads: Vec<LegacyXlsPayload> = sheets
                        .into_iter()
                        .map(|(sheet_name, cells)| LegacyXlsPayload {
                            sheet_name,
                            cells: cells
                                .into_iter()
                                .filter(|(r, c, _)| *r <= MAX_BIFF8_ROW && *c <= MAX_BIFF8_COL)
                                .collect(),
                        })
                        .collect();
                    let _ = LegacyOle2Codec::pack_xls_multi_values(&payloads);
                }
            }
        }
    }
});
