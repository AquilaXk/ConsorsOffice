//! DrawingML `.thmx` theme package adapter backed by `pptx5::engine` (`read_thmx_bytes`,
//! `write_thmx_bytes`, `PresentationSession::apply_thmx_bytes`).
//!
//! Preserves ConsorsOffice's `ParsedTheme` (12-color scheme + Korean/East-Asian font preference +
//! 128-character control-stripped sanitization) and Fail-Closed PD-262 bounds.

use pptx5::engine::{read_thmx_bytes, write_thmx_bytes, ThemePackage};
use pptx5::opc::{ExternalRelationshipPolicy, OpcPackage, ZipSecurityPolicy};
use pptx5::xml::parse_xml;

use super::{consorsoffice_pptx5_open_options, map_engine_error, map_opc_error, map_xml_error};
use crate::{ConsorsOfficeError, XmlSanitizer};

/// Maximum accepted raw `.thmx` container size (2 MiB).
pub const MAX_THMX_BYTES: usize = pptx5::engine::MAX_THMX_BYTES;
/// Maximum accepted ZIP entries inside a `.thmx` archive.
pub const MAX_THMX_ENTRIES: usize = pptx5::engine::MAX_THMX_ENTRIES;
/// Maximum accepted uncompressed XML part size inside `.thmx` (1 MiB).
pub const MAX_THMX_XML_BYTES: usize = pptx5::engine::MAX_THMX_XML_BYTES;

const MAX_THEME_LABEL_CHARS: usize = 128;

const THMX_PART_CANDIDATES: [&str; 4] = [
    "theme/theme/theme1.xml",
    "word/theme/theme1.xml",
    "xl/theme/theme1.xml",
    "ppt/theme/theme1.xml",
];

/// Parsed `.thmx` theme metadata with DrawingML 12-color scheme
/// `[dk1, lt1, dk2, lt2, accent1..6, hlink, folHlink]`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ParsedTheme {
    pub name: String,
    pub colors: [u32; 12],
    pub major_font: String,
    pub minor_font: String,
}

fn clean_label(raw: &str) -> String {
    raw.chars()
        .filter(|c| !c.is_control())
        .collect::<String>()
        .trim()
        .chars()
        .take(MAX_THEME_LABEL_CHARS)
        .collect()
}

fn thmx_policy() -> ZipSecurityPolicy {
    ZipSecurityPolicy {
        max_entries: MAX_THMX_ENTRIES,
        max_single_entry_bytes: MAX_THMX_XML_BYTES,
        max_total_uncompressed_bytes: MAX_THMX_XML_BYTES * 2,
        max_compression_ratio: 100,
        reject_encrypted: true,
        reject_zip64: true,
        reject_path_traversal: true,
        reject_duplicates: true,
        reject_overlapping_entries: true,
        external_relationships: ExternalRelationshipPolicy::Reject,
    }
}

/// Extracts preferred Korean/East-Asian font (`<a:font script="Hang">` -> `<a:ea>` -> `<a:latin>`)
/// from a `pptx5_xml` `<a:majorFont>` / `<a:minorFont>` node, stripping control chars.
fn preferred_theme_font(font_el: &pptx5::xml::XmlElement, fallback: &str) -> String {
    let mut hang = None;
    let mut ea = None;
    let mut latin = None;
    for child in font_el.child_elements() {
        match child.local_name() {
            "font" if child.attr("script") == Some("Hang") => {
                if let Some(tf) = child.attr("typeface") {
                    let c = clean_label(tf);
                    if !c.is_empty() {
                        hang = Some(c);
                    }
                }
            }
            "ea" => {
                if let Some(tf) = child.attr("typeface") {
                    let c = clean_label(tf);
                    if !c.is_empty() {
                        ea = Some(c);
                    }
                }
            }
            "latin" => {
                if let Some(tf) = child.attr("typeface") {
                    let c = clean_label(tf);
                    if !c.is_empty() {
                        latin = Some(c);
                    }
                }
            }
            _ => {}
        }
    }
    hang.or(ea)
        .or(latin)
        .unwrap_or_else(|| clean_label(fallback))
}

/// Parses an OOXML `.thmx` package via `pptx5` and validates all 12 theme color slots and font
/// metadata under Fail-Closed PD-262 limits.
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
    let pkg = OpcPackage::from_bytes_with_policy(bytes, thmx_policy()).map_err(map_opc_error)?;
    let theme_path = THMX_PART_CANDIDATES
        .iter()
        .find(|cand| pkg.get_part(cand).is_some())
        .ok_or_else(|| {
            ConsorsOfficeError::CorruptedContainer(
                ".thmx 파일에 theme1.xml 파트가 없습니다.".to_string(),
            )
        })?;
    let raw = pkg.get_part(theme_path).ok_or_else(|| {
        ConsorsOfficeError::CorruptedContainer(
            ".thmx 파일에 theme1.xml 파트가 없습니다.".to_string(),
        )
    })?;
    if raw.len() > MAX_THMX_XML_BYTES {
        return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
            "theme1.xml 크기({}B)가 한도({MAX_THMX_XML_BYTES}B)를 초과했습니다.",
            raw.len()
        )));
    }
    let xml = std::str::from_utf8(&raw).map_err(|_| {
        ConsorsOfficeError::InvalidUtf8(".thmx theme1.xml UTF-8 디코딩 실패".to_string())
    })?;
    XmlSanitizer::validate_safe_xml(xml)?;
    let clean_xml: String = xml
        .chars()
        .filter(|&c| !c.is_control() || matches!(c, '\t' | '\n' | '\r'))
        .collect();

    // Validate through pptx5's canonical `.thmx` / `<a:theme>` parser.
    let tp: ThemePackage =
        pptx5::engine::parse_theme_xml_package(&clean_xml).map_err(map_engine_error)?;

    // Also inspect the `<a:fontScheme>` element for Hangul `<a:font script="Hang"/>` precedence.
    let doc = parse_xml(&clean_xml).map_err(map_xml_error)?;
    let font_scheme = doc
        .root
        .find_child("themeElements")
        .and_then(|te| te.find_child("fontScheme"));
    let major_font = font_scheme
        .and_then(|fs| fs.find_child("majorFont"))
        .map(|mf| preferred_theme_font(mf, &tp.major_latin_font))
        .unwrap_or_else(|| clean_label(&tp.major_latin_font));
    let minor_font = font_scheme
        .and_then(|fs| fs.find_child("minorFont"))
        .map(|mf| preferred_theme_font(mf, &tp.minor_latin_font))
        .unwrap_or_else(|| clean_label(&tp.minor_latin_font));

    let mut colors = [0u32; 12];
    for (idx, c) in tp.colors_12.iter().enumerate() {
        colors[idx] = (u32::from(c.r) << 16) | (u32::from(c.g) << 8) | u32::from(c.b);
    }
    let name = clean_label(&tp.name);
    Ok(ParsedTheme {
        name: if name.is_empty() {
            "Theme".to_string()
        } else {
            name
        },
        colors,
        major_font: if major_font.is_empty() {
            "맑은 고딕".to_string()
        } else {
            major_font
        },
        minor_font: if minor_font.is_empty() {
            "맑은 고딕".to_string()
        } else {
            minor_font
        },
    })
}

/// Packages a [`ParsedTheme`] into a standards-compliant OOXML `.thmx` archive via `pptx5`.
pub fn write_thmx_theme(theme: &ParsedTheme) -> Result<Vec<u8>, ConsorsOfficeError> {
    let name = clean_label(&theme.name);
    let major = clean_label(&theme.major_font);
    let minor = clean_label(&theme.minor_font);
    const SLOTS: [&str; 12] = [
        "dk1", "lt1", "dk2", "lt2", "accent1", "accent2", "accent3", "accent4", "accent5",
        "accent6", "hlink", "folHlink",
    ];
    let mut clr = String::new();
    for (slot, &rgb) in SLOTS.iter().zip(theme.colors.iter()) {
        let hex = format!("{:06X}", rgb & 0x00FF_FFFF);
        clr.push_str(&format!("<a:{slot}><a:srgbClr val=\"{hex}\"/></a:{slot}>"));
    }
    let esc_name = XmlSanitizer::escape(if name.is_empty() { "Theme" } else { &name });
    let esc_major = XmlSanitizer::escape(if major.is_empty() {
        "맑은 고딕"
    } else {
        &major
    });
    let esc_minor = XmlSanitizer::escape(if minor.is_empty() {
        "맑은 고딕"
    } else {
        &minor
    });
    let xml = format!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?><a:theme xmlns:a=\"http://schemas.openxmlformats.org/drawingml/2006/main\" name=\"{esc_name}\"><a:themeElements><a:clrScheme name=\"{esc_name}\">{clr}</a:clrScheme><a:fontScheme name=\"{esc_name}\"><a:majorFont><a:latin typeface=\"{esc_major}\"/><a:ea typeface=\"{esc_major}\"/><a:cs typeface=\"\"/><a:font script=\"Hang\" typeface=\"{esc_major}\"/></a:majorFont><a:minorFont><a:latin typeface=\"{esc_minor}\"/><a:ea typeface=\"{esc_minor}\"/><a:cs typeface=\"\"/><a:font script=\"Hang\" typeface=\"{esc_minor}\"/></a:minorFont></a:fontScheme><a:fmtScheme name=\"Office\"><a:fillStyleLst><a:solidFill><a:schemeClr val=\"phClr\"/></a:solidFill></a:fillStyleLst><a:lnStyleLst><a:ln w=\"9525\"><a:solidFill><a:schemeClr val=\"phClr\"/></a:solidFill></a:ln></a:lnStyleLst><a:effectStyleLst><a:effectStyle><a:effectLst/></a:effectStyle></a:effectStyleLst><a:bgFillStyleLst><a:solidFill><a:schemeClr val=\"phClr\"/></a:solidFill></a:bgFillStyleLst></a:fmtScheme></a:themeElements></a:theme>"
    );
    let tp = pptx5::engine::parse_theme_xml_package(&xml).map_err(map_engine_error)?;
    write_thmx_bytes(&tp).map_err(map_engine_error)
}

/// Applies an OOXML `.thmx` theme package to a `.pptx` buffer via `pptx5` and returns the updated
/// `.pptx` bytes.
pub fn apply_thmx_to_pptx(
    pptx_bytes: &[u8],
    thmx_bytes: &[u8],
) -> Result<Vec<u8>, ConsorsOfficeError> {
    if crate::encrypted_container::is_ole2_offcrypto_encrypted(pptx_bytes) {
        return Err(ConsorsOfficeError::EncryptedDocumentUnsupported(
            crate::DocumentFormat::Pptx,
        ));
    }
    let _ = read_thmx_bytes(thmx_bytes).map_err(map_engine_error)?;
    let mut sess = pptx5::engine::PresentationSession::open_with_options(
        pptx_bytes,
        &consorsoffice_pptx5_open_options(),
    )
    .map_err(map_engine_error)?;
    sess.apply_thmx_bytes(0, thmx_bytes)
        .map_err(map_engine_error)?;
    sess.export_pptx().map_err(map_engine_error)
}
