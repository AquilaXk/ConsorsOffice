//! Standard OOXML `.thmx` theme package reader (ECMA-376 DrawingML §20.1.6, PD-489).
//!
//! Reuses [`ZipArchiveCodec::unpack`], `validate_zip_xml_entries`, and
//! [`crate::rich_doc_design::read_theme_xml`] with Fail-Closed size, entry count,
//! XML, color-slot, and label bounds.

use crate::office_codecs::validate_zip_xml_entries;
use crate::rich_doc_design::read_theme_xml;
use crate::{ConsorsOfficeError, ZipArchiveCodec, ZipSecurityPolicy};

/// Maximum accepted raw `.thmx` container size (2 MiB).
pub const MAX_THMX_BYTES: usize = 2 * 1024 * 1024;
/// Maximum accepted ZIP entries inside a `.thmx` archive.
pub const MAX_THMX_ENTRIES: usize = 64;
/// Maximum accepted uncompressed XML part size inside `.thmx` (1 MiB).
pub const MAX_THMX_XML_BYTES: usize = 1024 * 1024;

const THMX_PART_CANDIDATES: [&str; 4] = [
    "theme/theme/theme1.xml",
    "word/theme/theme1.xml",
    "xl/theme/theme1.xml",
    "ppt/theme/theme1.xml",
];

/// Parsed `.thmx` theme metadata with DrawingML 12-color scheme `[dk1, lt1, dk2, lt2, accent1..6, hlink, folHlink]`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ParsedTheme {
    pub name: String,
    pub colors: [u32; 12],
    pub major_font: String,
    pub minor_font: String,
}

fn thmx_policy() -> ZipSecurityPolicy {
    ZipSecurityPolicy {
        max_entries: MAX_THMX_ENTRIES,
        max_single_entry_uncompressed_bytes: MAX_THMX_XML_BYTES as u64,
        max_total_uncompressed_bytes: (MAX_THMX_XML_BYTES * 2) as u64,
        max_compression_ratio: 100.0,
        binary_budget: None,
    }
}

/// Parses an OOXML `.thmx` package and validates all 12 theme color slots and font metadata.
pub fn read_thmx_theme(bytes: &[u8]) -> Result<ParsedTheme, ConsorsOfficeError> {
    if bytes.is_empty() {
        return Err(ConsorsOfficeError::InvalidArgument(
            ".thmx 파일이 비어 있습니다.".to_string(),
        ));
    }
    if bytes.len() > MAX_THMX_BYTES {
        return Err(ConsorsOfficeError::PayloadTooLarge {
            actual: bytes.len(),
            max: MAX_THMX_BYTES,
        });
    }
    let entries = ZipArchiveCodec::unpack(bytes, &thmx_policy())?;
    validate_zip_xml_entries(&entries)?;

    let theme_entry = THMX_PART_CANDIDATES
        .iter()
        .find_map(|candidate| entries.iter().find(|e| e.path == *candidate))
        .ok_or_else(|| {
            ConsorsOfficeError::CorruptedContainer(
                ".thmx 파일에 theme1.xml 파트가 없습니다.".to_string(),
            )
        })?;
    if theme_entry.data.len() > MAX_THMX_XML_BYTES {
        return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
            "theme1.xml 크기({}B)가 한도({MAX_THMX_XML_BYTES}B)를 초과했습니다.",
            theme_entry.data.len()
        )));
    }
    let xml = std::str::from_utf8(&theme_entry.data).map_err(|_| {
        ConsorsOfficeError::InvalidUtf8(".thmx theme1.xml UTF-8 디코딩 실패".to_string())
    })?;
    let parsed = read_theme_xml(xml, true)?.ok_or_else(|| {
        ConsorsOfficeError::CorruptedContainer(
            ".thmx 테마의 12개 색 슬롯 또는 글꼴 구성이 올바르지 않습니다.".to_string(),
        )
    })?;

    let mut colors = [0u32; 12];
    for (idx, hex) in parsed.colors.iter().enumerate() {
        colors[idx] = u32::from_str_radix(hex, 16).map_err(|_| {
            ConsorsOfficeError::CorruptedContainer(format!(
                ".thmx 테마 색 값 '{hex}'가 올바르지 않습니다."
            ))
        })?;
    }
    Ok(ParsedTheme {
        name: parsed.name,
        colors,
        major_font: parsed.major_font,
        minor_font: parsed.minor_font,
    })
}
