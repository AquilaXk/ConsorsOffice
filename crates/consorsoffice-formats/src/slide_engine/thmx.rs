//! DrawingML `.thmx` theme package codec built on workspace `ZipArchiveCodec` and `XmlReader`.
//!
//! Preserves ConsorsOffice's `ParsedTheme` (12-color scheme + Korean/East-Asian font preference +
//! 128-character control-stripped sanitization) and Fail-Closed PD-262 bounds.

use super::{pack_slide_zip_entries, pptx, unpack_slide_zip_with_quarantine};
use crate::xml_stream::{attr, local_name, XmlEvent, XmlReader};
use crate::{ConsorsOfficeError, DocumentFormat, XmlSanitizer, ZipSecurityPolicy};

/// Maximum accepted raw `.thmx` container size (2 MiB).
pub const MAX_THMX_BYTES: usize = 2 * 1024 * 1024;
/// Maximum accepted ZIP entries inside a `.thmx` archive.
pub const MAX_THMX_ENTRIES: usize = 64;
/// Maximum accepted uncompressed XML part size inside `.thmx` (1 MiB).
pub const MAX_THMX_XML_BYTES: usize = 1024 * 1024;

const MAX_THEME_LABEL_CHARS: usize = 128;

const THMX_PART_CANDIDATES: [&str; 4] = [
    "theme/theme/theme1.xml",
    "word/theme/theme1.xml",
    "xl/theme/theme1.xml",
    "ppt/theme/theme1.xml",
];

const COLOR_SLOTS: [&str; 12] = [
    "dk1", "lt1", "dk2", "lt2", "accent1", "accent2", "accent3", "accent4", "accent5", "accent6",
    "hlink", "folHlink",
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

fn thmx_zip_policy() -> ZipSecurityPolicy {
    ZipSecurityPolicy {
        max_entries: MAX_THMX_ENTRIES,
        max_single_entry_uncompressed_bytes: MAX_THMX_XML_BYTES as u64,
        max_total_uncompressed_bytes: (MAX_THMX_XML_BYTES * 2) as u64,
        max_compression_ratio: 100.0,
        binary_budget: None,
    }
}

fn parse_hex_rgb(raw: &str) -> Option<u32> {
    let hex = raw.trim().trim_start_matches('#');
    if hex.len() != 6 || !hex.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    u32::from_str_radix(hex, 16).ok()
}

fn extract_theme_xml_from_thmx(bytes: &[u8]) -> Result<String, ConsorsOfficeError> {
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
    let (entries, quarantined) = unpack_slide_zip_with_quarantine(bytes, &thmx_zip_policy(), true)?;
    if !quarantined.is_empty() {
        return Err(ConsorsOfficeError::SecurityViolation(
            ".thmx 파일에 허용되지 않는 외부 관계 경로가 포함되어 있습니다.".to_string(),
        ));
    }

    let theme_entry = THMX_PART_CANDIDATES
        .iter()
        .find_map(|cand| {
            entries
                .iter()
                .find(|entry| entry.path.eq_ignore_ascii_case(cand))
        })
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
    XmlSanitizer::validate_safe_xml(xml)?;
    let clean_xml: String = xml
        .chars()
        .filter(|&c| !c.is_control() || matches!(c, '\t' | '\n' | '\r'))
        .collect();
    Ok(clean_xml)
}

#[derive(Default)]
struct FontBucket {
    hang: Option<String>,
    ea: Option<String>,
    latin: Option<String>,
}

impl FontBucket {
    fn resolve(self) -> String {
        self.hang
            .or(self.ea)
            .or(self.latin)
            .unwrap_or_else(|| "맑은 고딕".to_string())
    }
}

fn parse_theme_xml_strict(xml: &str) -> Result<ParsedTheme, ConsorsOfficeError> {
    let mut reader = XmlReader::with_budget(xml, 250_000);
    let mut saw_theme = false;
    let mut saw_clr_scheme = false;
    let mut in_theme_elements = false;
    let mut theme_name = String::new();
    let mut colors = [0u32; 12];
    let mut slot_seen = [false; 12];
    let mut current_slot: Option<usize> = None;
    let mut in_clr_scheme = false;
    let mut in_font_scheme = false;
    let mut in_major_font = false;
    let mut in_minor_font = false;
    let mut major = FontBucket::default();
    let mut minor = FontBucket::default();

    while let Some(event) = reader.next_event()? {
        match event {
            XmlEvent::Start { name, attrs } => match local_name(name) {
                "theme" => {
                    saw_theme = true;
                    if let Some(raw_name) = attr(&attrs, "name") {
                        theme_name = clean_label(&raw_name);
                    }
                }
                "themeElements" => {
                    in_theme_elements = true;
                }
                "clrScheme" if in_theme_elements && !saw_clr_scheme => {
                    saw_clr_scheme = true;
                    in_clr_scheme = true;
                    if theme_name.is_empty() {
                        if let Some(raw_name) = attr(&attrs, "name") {
                            theme_name = clean_label(&raw_name);
                        }
                    }
                }
                slot if in_clr_scheme && current_slot.is_none() => {
                    if let Some(idx) = COLOR_SLOTS.iter().position(|&s| s == slot) {
                        current_slot = Some(idx);
                    }
                }
                "srgbClr" if current_slot.is_some() => {
                    if let Some(idx) = current_slot {
                        let Some(val) = attr(&attrs, "val") else {
                            return Err(ConsorsOfficeError::CorruptedContainer(format!(
                                ".thmx 색상 슬롯('{}')의 srgbClr/@val이 누락되었습니다.",
                                COLOR_SLOTS[idx]
                            )));
                        };
                        let rgb = parse_hex_rgb(&val).ok_or_else(|| {
                            ConsorsOfficeError::CorruptedContainer(format!(
                                ".thmx 색상 슬롯('{}')에 유효하지 않은 RGB 값('{val}')이 있습니다.",
                                COLOR_SLOTS[idx]
                            ))
                        })?;
                        colors[idx] = rgb;
                        slot_seen[idx] = true;
                    }
                }
                "sysClr" if current_slot.is_some() => {
                    if let Some(idx) = current_slot {
                        let Some(val) = attr(&attrs, "lastClr") else {
                            return Err(ConsorsOfficeError::CorruptedContainer(format!(
                                ".thmx 색상 슬롯('{}')의 sysClr/@lastClr가 누락되었습니다.",
                                COLOR_SLOTS[idx]
                            )));
                        };
                        let rgb = parse_hex_rgb(&val).ok_or_else(|| {
                            ConsorsOfficeError::CorruptedContainer(format!(
                                ".thmx 색상 슬롯('{}')에 유효하지 않은 시스템 색상('{val}')이 있습니다.",
                                COLOR_SLOTS[idx]
                            ))
                        })?;
                        colors[idx] = rgb;
                        slot_seen[idx] = true;
                    }
                }
                "fontScheme" if in_theme_elements => {
                    in_font_scheme = true;
                }
                "majorFont" if in_font_scheme => {
                    in_major_font = true;
                }
                "minorFont" if in_font_scheme => {
                    in_minor_font = true;
                }
                "font" if in_major_font || in_minor_font => {
                    if attr(&attrs, "script").as_deref() == Some("Hang") {
                        if let Some(tf) = attr(&attrs, "typeface") {
                            let c = clean_label(&tf);
                            if !c.is_empty() {
                                if in_major_font {
                                    major.hang = Some(c);
                                } else {
                                    minor.hang = Some(c);
                                }
                            }
                        }
                    }
                }
                "ea" if in_major_font || in_minor_font => {
                    if let Some(tf) = attr(&attrs, "typeface") {
                        let c = clean_label(&tf);
                        if !c.is_empty() {
                            if in_major_font {
                                major.ea = Some(c);
                            } else {
                                minor.ea = Some(c);
                            }
                        }
                    }
                }
                "latin" if in_major_font || in_minor_font => {
                    if let Some(tf) = attr(&attrs, "typeface") {
                        let c = clean_label(&tf);
                        if !c.is_empty() {
                            if in_major_font {
                                major.latin = Some(c);
                            } else {
                                minor.latin = Some(c);
                            }
                        }
                    }
                }
                _ => {}
            },
            XmlEvent::End(name) => match local_name(name) {
                "themeElements" => {
                    in_theme_elements = false;
                    in_clr_scheme = false;
                    in_font_scheme = false;
                    in_major_font = false;
                    in_minor_font = false;
                    current_slot = None;
                }
                "clrScheme" if in_clr_scheme => {
                    in_clr_scheme = false;
                    current_slot = None;
                }
                slot if in_clr_scheme
                    && current_slot.is_some_and(|idx| COLOR_SLOTS[idx] == slot) =>
                {
                    current_slot = None;
                }
                "fontScheme" if in_font_scheme => {
                    in_font_scheme = false;
                    in_major_font = false;
                    in_minor_font = false;
                }
                "majorFont" => in_major_font = false,
                "minorFont" => in_minor_font = false,
                _ => {}
            },
            XmlEvent::Text(_) => {}
        }
    }

    if !saw_theme || !saw_clr_scheme {
        return Err(ConsorsOfficeError::CorruptedContainer(
            ".thmx theme1.xml에 필수 <a:theme> 또는 <a:clrScheme> 정의가 없습니다.".to_string(),
        ));
    }
    if let Some(missing_idx) = slot_seen.iter().position(|&ok| !ok) {
        return Err(ConsorsOfficeError::CorruptedContainer(format!(
            ".thmx theme1.xml에 필수 색상 슬롯('{}')이 누락되었습니다.",
            COLOR_SLOTS[missing_idx]
        )));
    }

    Ok(ParsedTheme {
        name: if theme_name.is_empty() {
            "Theme".to_string()
        } else {
            theme_name
        },
        colors,
        major_font: major.resolve(),
        minor_font: minor.resolve(),
    })
}

/// Parses an OOXML `.thmx` package and validates all 12 theme color slots and font metadata
/// under Fail-Closed PD-262 limits.
pub fn read_thmx_theme(bytes: &[u8]) -> Result<ParsedTheme, ConsorsOfficeError> {
    let clean_xml = extract_theme_xml_from_thmx(bytes)?;
    parse_theme_xml_strict(&clean_xml)
}

fn build_theme_xml(theme: &ParsedTheme) -> String {
    let name = clean_label(&theme.name);
    let major = clean_label(&theme.major_font);
    let minor = clean_label(&theme.minor_font);
    let mut clr = String::new();
    for (slot, &rgb) in COLOR_SLOTS.iter().zip(theme.colors.iter()) {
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
    format!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?><a:theme xmlns:a=\"http://schemas.openxmlformats.org/drawingml/2006/main\" name=\"{esc_name}\"><a:themeElements><a:clrScheme name=\"{esc_name}\">{clr}</a:clrScheme><a:fontScheme name=\"{esc_name}\"><a:majorFont><a:latin typeface=\"{esc_major}\"/><a:ea typeface=\"{esc_major}\"/><a:cs typeface=\"\"/><a:font script=\"Hang\" typeface=\"{esc_major}\"/></a:majorFont><a:minorFont><a:latin typeface=\"{esc_minor}\"/><a:ea typeface=\"{esc_minor}\"/><a:cs typeface=\"\"/><a:font script=\"Hang\" typeface=\"{esc_minor}\"/></a:minorFont></a:fontScheme><a:fmtScheme name=\"Office\"><a:fillStyleLst><a:solidFill><a:schemeClr val=\"phClr\"/></a:solidFill></a:fillStyleLst><a:lnStyleLst><a:ln w=\"9525\"><a:solidFill><a:schemeClr val=\"phClr\"/></a:solidFill></a:ln></a:lnStyleLst><a:effectStyleLst><a:effectStyle><a:effectLst/></a:effectStyle></a:effectStyleLst><a:bgFillStyleLst><a:solidFill><a:schemeClr val=\"phClr\"/></a:solidFill></a:bgFillStyleLst></a:fmtScheme></a:themeElements></a:theme>"
    )
}

/// Packages a [`ParsedTheme`] into a standards-compliant OOXML `.thmx` archive.
pub fn write_thmx_theme(theme: &ParsedTheme) -> Result<Vec<u8>, ConsorsOfficeError> {
    let theme_xml = build_theme_xml(theme);
    let content_types = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/theme/theme/theme1.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/><Override PartName="/theme/themeManager.xml" ContentType="application/vnd.openxmlformats-officedocument.themeManager+xml"/></Types>"#;
    let root_rels = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/themeManager" Target="theme/themeManager.xml"/></Relationships>"#;
    let theme_mgr = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><a:themeManager xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"/>"#;
    let theme_mgr_rels = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme" Target="theme/theme1.xml"/></Relationships>"#;

    let entries = vec![
        (
            "[Content_Types].xml".to_string(),
            content_types.as_bytes().to_vec(),
        ),
        ("_rels/.rels".to_string(), root_rels.as_bytes().to_vec()),
        (
            "theme/themeManager.xml".to_string(),
            theme_mgr.as_bytes().to_vec(),
        ),
        (
            "theme/_rels/themeManager.xml.rels".to_string(),
            theme_mgr_rels.as_bytes().to_vec(),
        ),
        ("theme/theme/theme1.xml".to_string(), theme_xml.into_bytes()),
    ];
    pack_slide_zip_entries(&entries)
}

/// Applies an OOXML `.thmx` theme package to a `.pptx` buffer and returns the updated `.pptx`
/// bytes.
pub fn apply_thmx_to_pptx(
    pptx_bytes: &[u8],
    thmx_bytes: &[u8],
) -> Result<Vec<u8>, ConsorsOfficeError> {
    if crate::encrypted_container::is_ole2_offcrypto_encrypted(pptx_bytes) {
        return Err(ConsorsOfficeError::EncryptedDocumentUnsupported(
            DocumentFormat::Pptx,
        ));
    }
    let clean_theme_xml = extract_theme_xml_from_thmx(thmx_bytes)?;
    let _ = parse_theme_xml_strict(&clean_theme_xml)?;
    let entries = pptx::unpack_opc_entries(pptx_bytes)?;

    let mut replaced = false;
    let mut out_entries: Vec<(String, Vec<u8>)> = Vec::with_capacity(entries.len() + 1);
    for entry in entries {
        if !replaced && entry.path.eq_ignore_ascii_case("ppt/theme/theme1.xml") {
            out_entries.push((entry.path, clean_theme_xml.as_bytes().to_vec()));
            replaced = true;
        } else {
            out_entries.push((entry.path, entry.data));
        }
    }
    if !replaced {
        out_entries.push((
            "ppt/theme/theme1.xml".to_string(),
            clean_theme_xml.into_bytes(),
        ));
    }
    pptx::pack_opc_entries(&out_entries)
}
