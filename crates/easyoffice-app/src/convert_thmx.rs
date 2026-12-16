//! Fail-Closed `.thmx` parsing handler routed from `convert_document_format` (`action = "parse_thmx"`).

use std::fmt::Write;

use consorsoffice_formats::{read_thmx_theme, ConsorsOfficeError, StrictJsonValue, MAX_THMX_BYTES};

use crate::ConsorsOfficeIpcRouter;

const MAX_THMX_BASE64_BYTES: usize = MAX_THMX_BYTES / 3 * 4 + 8;

/// Parses `"sourceBase64"` as an OOXML `.thmx` container and emits normalized theme JSON.
pub(crate) fn handle_parse_thmx(
    entries: &[(String, StrictJsonValue)],
) -> Result<String, ConsorsOfficeError> {
    let b64 = ConsorsOfficeIpcRouter::optional_json_str(entries, "sourceBase64")?
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| {
            ConsorsOfficeError::InvalidArgument(
                "parse_thmx 요청에는 sourceBase64가 필요합니다.".to_string(),
            )
        })?;
    if b64.len() > MAX_THMX_BASE64_BYTES {
        return Err(ConsorsOfficeError::PayloadTooLarge {
            actual: b64.len() / 4 * 3,
            max: MAX_THMX_BYTES,
        });
    }
    let bytes = ConsorsOfficeIpcRouter::decode_base64(b64).ok_or_else(|| {
        ConsorsOfficeError::InvalidArgument("유효하지 않은 Base64 .thmx 데이터입니다.".to_string())
    })?;
    if bytes.len() > MAX_THMX_BYTES {
        return Err(ConsorsOfficeError::PayloadTooLarge {
            actual: bytes.len(),
            max: MAX_THMX_BYTES,
        });
    }
    let theme = read_thmx_theme(&bytes)?;
    let mut out = String::with_capacity(384);
    out.push_str("{\"status\":\"ok\",\"theme\":{\"name\":\"");
    ConsorsOfficeIpcRouter::escape_json_into(&mut out, &theme.name);
    out.push_str("\",\"colors\":[");
    for (idx, rgb) in theme.colors.iter().enumerate() {
        if idx > 0 {
            out.push(',');
        }
        let _ = write!(out, "\"#{:06X}\"", rgb & 0xFF_FFFF);
    }
    out.push_str("],\"majorFont\":\"");
    ConsorsOfficeIpcRouter::escape_json_into(&mut out, &theme.major_font);
    out.push_str("\",\"minorFont\":\"");
    ConsorsOfficeIpcRouter::escape_json_into(&mut out, &theme.minor_font);
    out.push_str("\"}}");
    Ok(out)
}
