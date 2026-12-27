//! 5-part Fail-Closed OOXML package integrity validator for PresentationML (`.pptx`/`.ppsx`/`.potx`),
//! WordprocessingML (`.docx`/`.dotx`), and SpreadsheetML (`.xlsx`) containers.
//!
//! Reuse (3-step dependency judgment):
//! (1) Delegates ZIP/OPC container parsing, PD-262 bounds, case-insensitive duplicate part checks,
//!     and external relationship quarantine to `pptx5::opc::OpcPackage::from_bytes_with_policy`
//!     (MIT/Apache-2.0) and strict XML tokenization to `quick-xml` (MIT);
//! (2) Reuses `consorsoffice_formats` `XmlSanitizer::validate_safe_xml`, `consorsoffice_pptx5_zip_policy`,
//!     `open_pptx5_session`, and `xlsx_parts::resolve_zip_target`;
//! (3) Adds clean-room 5-part ECMA-376 Part 2 (OPC) & Part 1 (`[Content_Types].xml`, `.rels`,
//!     media, and presentation/document graph) checks with Fail-Closed caps.

use std::collections::{HashMap, HashSet};

use pptx5::opc::OpcPackage;
use quick_xml::events::Event;
use quick_xml::reader::Reader;
use serde::Serialize;

use super::super::{consorsoffice_pptx5_zip_policy, map_opc_error, open_pptx5_session};
use crate::sheet_styling::xlsx_parts::{part_rels_path, resolve_zip_target};
use crate::xml_stream::{local_name as xml_local_name, unescape_cow};
use crate::{ConsorsOfficeError, DocumentFormat, XmlSanitizer};

/// Maximum integrity issues recorded before truncating Fail-Closed.
pub const MAX_INTEGRITY_ISSUES: usize = 1_024;
/// Maximum XML nesting depth permitted in strict well-formedness check.
const MAX_INTEGRITY_XML_DEPTH: usize = 256;
/// Maximum XML parser events permitted per part before failing closed.
const MAX_INTEGRITY_XML_EVENTS: usize = 2_000_000;

/// Which of the 5 OOXML integrity gates produced an [`OoxmlIntegrityIssue`].
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum OoxmlIntegrityCheck {
    ZipContainer,
    XmlWellFormedness,
    ContentTypes,
    Relationships,
    MediaAndGraph,
}

impl OoxmlIntegrityCheck {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::ZipContainer => "zipContainer",
            Self::XmlWellFormedness => "xmlWellFormedness",
            Self::ContentTypes => "contentTypes",
            Self::Relationships => "relationships",
            Self::MediaAndGraph => "mediaAndGraph",
        }
    }
}

/// Detected ECMA-376 OOXML package kind.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum OoxmlPackageKind {
    Pptx,
    Docx,
    Xlsx,
    Unknown,
}

impl OoxmlPackageKind {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Pptx => "pptx",
            Self::Docx => "docx",
            Self::Xlsx => "xlsx",
            Self::Unknown => "unknown",
        }
    }
}

/// One structured integrity failure discovered during [`validate_ooxml_package`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OoxmlIntegrityIssue {
    pub check: OoxmlIntegrityCheck,
    pub part_path: String,
    pub code: String,
    pub message: String,
}

/// Result of running all 5 OOXML package integrity checks.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OoxmlIntegrityReport {
    pub valid: bool,
    pub package_kind: OoxmlPackageKind,
    pub part_count: usize,
    pub xml_part_count: usize,
    pub media_part_count: usize,
    pub quarantined_external_rels: usize,
    pub issues: Vec<OoxmlIntegrityIssue>,
    pub truncated: bool,
}

impl OoxmlIntegrityReport {
    fn new() -> Self {
        Self {
            valid: false,
            package_kind: OoxmlPackageKind::Unknown,
            part_count: 0,
            xml_part_count: 0,
            media_part_count: 0,
            quarantined_external_rels: 0,
            issues: Vec::new(),
            truncated: false,
        }
    }

    #[inline]
    fn push(
        &mut self,
        check: OoxmlIntegrityCheck,
        part_path: impl Into<String>,
        code: impl Into<String>,
        message: impl Into<String>,
    ) -> bool {
        if self.issues.len() >= MAX_INTEGRITY_ISSUES {
            self.truncated = true;
            return false;
        }
        self.issues.push(OoxmlIntegrityIssue {
            check,
            part_path: part_path.into(),
            code: code.into(),
            message: message.into(),
        });
        true
    }
}

struct ParsedRel {
    id: String,
    rel_type: String,
    target: String,
}

struct ContentTypesIndex {
    defaults: HashSet<String>,
    overrides: HashSet<String>,
    detected_kind: OoxmlPackageKind,
}

#[inline]
fn attr_val<'a>(a: &'a quick_xml::events::attributes::Attribute<'a>) -> std::borrow::Cow<'a, str> {
    unescape_cow(a.value.as_ref())
}

fn is_xml_or_rels_part(path: &str) -> bool {
    let lower = path.to_ascii_lowercase();
    lower.ends_with(".xml") || lower.ends_with(".rels")
}

fn is_media_part(path: &str) -> bool {
    let lower = path.to_ascii_lowercase();
    lower.starts_with("ppt/media/")
        || lower.starts_with("word/media/")
        || lower.starts_with("xl/media/")
}

fn is_media_rel_type(rel_type: &str) -> bool {
    let lower = rel_type.to_ascii_lowercase();
    lower.ends_with("/image")
        || lower.ends_with("/media")
        || lower.ends_with("/audio")
        || lower.ends_with("/video")
        || lower.ends_with("/hdphoto")
}

fn is_unsafe_external_target(target: &str) -> bool {
    let trimmed = target.trim();
    let lower = trimmed.to_ascii_lowercase();
    lower.starts_with("file:")
        || lower.starts_with("smb:")
        || lower.starts_with("javascript:")
        || lower.starts_with("data:")
        || trimmed.starts_with("\\\\")
        || trimmed.starts_with("//")
        || trimmed.contains("..\\")
        || trimmed.contains("../")
}

fn has_uri_scheme(target: &str) -> bool {
    let Some((scheme, _)) = target.split_once(':') else {
        return false;
    };
    !scheme.is_empty()
        && scheme
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'+' | b'-' | b'.'))
}

fn rels_owner_base_and_source(rels_path: &str) -> Option<(&str, String)> {
    if rels_path.eq_ignore_ascii_case("_rels/.rels") {
        return Some(("", String::new()));
    }
    let (prefix, file) = rels_path.rsplit_once("/_rels/")?;
    let source_name = file
        .strip_suffix(".rels")
        .or_else(|| file.strip_suffix(".RELS"))?;
    if source_name.is_empty() {
        return None;
    }
    let source = if prefix.is_empty() {
        source_name.to_string()
    } else {
        format!("{prefix}/{source_name}")
    };
    Some((prefix, source))
}

fn check_xml_strict(xml: &str) -> Result<(), (&'static str, String)> {
    if let Err(err) = XmlSanitizer::validate_safe_xml(xml) {
        return match err {
            ConsorsOfficeError::XxeOrExternalEntityDetected => Err((
                "doctype_or_entity",
                "XML에 허용되지 않는 DOCTYPE 또는 ENTITY 선언이 포함되어 있습니다.".to_string(),
            )),
            other => Err(("malformed_xml", other.to_string())),
        };
    }
    let mut reader = Reader::from_str(xml);
    reader.config_mut().check_end_names = true;
    reader.config_mut().check_comments = true;

    let mut depth = 0usize;
    let mut events = 0usize;
    let mut root_count = 0usize;
    loop {
        events += 1;
        if events > MAX_INTEGRITY_XML_EVENTS {
            return Err((
                "xml_event_budget_exceeded",
                format!("XML 이벤트 수가 상한({MAX_INTEGRITY_XML_EVENTS})을 초과했습니다."),
            ));
        }
        match reader.read_event() {
            Ok(Event::Start(e)) => {
                for attr_res in e.attributes() {
                    if let Err(err) = attr_res {
                        return Err((
                            "malformed_xml",
                            format!("XML 속성 구문이 올바르지 않습니다: {err}"),
                        ));
                    }
                }
                if depth == 0 {
                    root_count += 1;
                }
                depth += 1;
                if depth > MAX_INTEGRITY_XML_DEPTH {
                    return Err((
                        "xml_depth_exceeded",
                        format!("XML 중첩 깊이가 상한({MAX_INTEGRITY_XML_DEPTH})을 초과했습니다."),
                    ));
                }
            }
            Ok(Event::Empty(e)) => {
                for attr_res in e.attributes() {
                    if let Err(err) = attr_res {
                        return Err((
                            "malformed_xml",
                            format!("XML 속성 구문이 올바르지 않습니다: {err}"),
                        ));
                    }
                }
                if depth == 0 {
                    root_count += 1;
                }
            }
            Ok(Event::End(_)) => {
                if depth == 0 {
                    return Err((
                        "malformed_xml",
                        "여는 태그 없이 닫는 태그가 나타났습니다.".to_string(),
                    ));
                }
                depth -= 1;
            }
            Ok(Event::DocType(_)) => {
                return Err((
                    "doctype_or_entity",
                    "XML에 허용되지 않는 DOCTYPE 선언이 포함되어 있습니다.".to_string(),
                ));
            }
            Ok(Event::Eof) => break,
            Ok(_) => {}
            Err(err) => {
                return Err((
                    "malformed_xml",
                    format!("XML 구문이 올바르지 않습니다: {err}"),
                ));
            }
        }
    }
    if depth != 0 {
        return Err((
            "malformed_xml",
            "닫히지 않은 XML 요소가 남아 있습니다.".to_string(),
        ));
    }
    if root_count != 1 {
        return Err((
            "malformed_xml",
            format!("XML 루트 요소 개수가 올바르지 않습니다({root_count}개)."),
        ));
    }
    Ok(())
}

fn parse_content_types(xml: &str, report: &mut OoxmlIntegrityReport) -> ContentTypesIndex {
    let mut index = ContentTypesIndex {
        defaults: HashSet::new(),
        overrides: HashSet::new(),
        detected_kind: OoxmlPackageKind::Unknown,
    };
    let mut reader = Reader::from_str(xml);
    reader.config_mut().check_end_names = true;

    loop {
        match reader.read_event() {
            Ok(Event::Start(e) | Event::Empty(e)) => {
                let name = e.name();
                let ln = xml_local_name(name.as_ref());
                if ln == "Default" {
                    let (mut ext, mut ct) = (None, None);
                    for a in e.attributes().flatten() {
                        let k = a.key.as_ref();
                        let v = attr_val(&a);
                        if k == "Extension" {
                            ext = Some(v.trim().to_ascii_lowercase());
                        } else if k == "ContentType" {
                            ct = Some(v.trim().to_string());
                        }
                    }
                    match (ext, ct) {
                        (Some(e), Some(c)) if !e.is_empty() && !c.is_empty() => {
                            index.defaults.insert(e);
                        }
                        _ => {
                            report.push(
                                OoxmlIntegrityCheck::ContentTypes,
                                "[Content_Types].xml",
                                "invalid_content_type_default",
                                "[Content_Types].xml의 Default 항목에 Extension 또는 ContentType이 비어 있습니다.",
                            );
                        }
                    }
                } else if ln == "Override" {
                    let (mut part_name, mut ct) = (None, None);
                    for a in e.attributes().flatten() {
                        let k = a.key.as_ref();
                        let v = attr_val(&a);
                        if k == "PartName" {
                            part_name = Some(v.trim().to_string());
                        } else if k == "ContentType" {
                            ct = Some(v.trim().to_string());
                        }
                    }
                    match (part_name, ct) {
                        (Some(pn), Some(c)) if !pn.is_empty() && !c.is_empty() => {
                            let norm = pn.trim_start_matches('/').to_ascii_lowercase();
                            if !index.overrides.insert(norm) {
                                report.push(
                                    OoxmlIntegrityCheck::ContentTypes,
                                    "[Content_Types].xml",
                                    "duplicate_content_type_override",
                                    format!(
                                        "[Content_Types].xml에 중복된 Override PartName('{pn}')이 있습니다."
                                    ),
                                );
                            }
                            let c_low = c.to_ascii_lowercase();
                            if c_low.contains("presentationml.presentation.main+xml")
                                || c_low.contains("presentationml.slideshow.main+xml")
                                || c_low.contains("presentationml.template.main+xml")
                            {
                                index.detected_kind = OoxmlPackageKind::Pptx;
                            } else if c_low.contains("wordprocessingml.document.main+xml")
                                || c_low.contains("wordprocessingml.template.main+xml")
                            {
                                index.detected_kind = OoxmlPackageKind::Docx;
                            } else if c_low.contains("spreadsheetml.sheet.main+xml") {
                                index.detected_kind = OoxmlPackageKind::Xlsx;
                            }
                        }
                        _ => {
                            report.push(
                                OoxmlIntegrityCheck::ContentTypes,
                                "[Content_Types].xml",
                                "invalid_content_type_override",
                                "[Content_Types].xml의 Override 항목에 PartName 또는 ContentType이 비어 있습니다.",
                            );
                        }
                    }
                }
            }
            Ok(Event::Eof) | Err(_) => break,
            Ok(_) => {}
        }
    }
    index
}

fn check_rels_part(
    rels_path: &str,
    xml: &str,
    parts_exact: &HashSet<&str>,
    report: &mut OoxmlIntegrityReport,
) -> Option<(String, Vec<ParsedRel>)> {
    let Some((base_dir, source_part)) = rels_owner_base_and_source(rels_path) else {
        report.push(
            OoxmlIntegrityCheck::Relationships,
            rels_path,
            "invalid_rels_path",
            format!("관계 파트 경로('{rels_path}')가 OPC 규칙에 맞지 않습니다."),
        );
        return None;
    };

    let mut seen_ids: HashSet<String> = HashSet::new();
    let mut parsed = Vec::new();
    let mut reader = Reader::from_str(xml);
    reader.config_mut().check_end_names = true;

    loop {
        match reader.read_event() {
            Ok(Event::Start(e) | Event::Empty(e)) => {
                if xml_local_name(e.name().as_ref()) != "Relationship" {
                    continue;
                }
                let (mut id, mut rel_type, mut target, mut target_mode) =
                    (None, None, None, None::<String>);
                for a in e.attributes().flatten() {
                    let k = a.key.as_ref();
                    let v = attr_val(&a);
                    match k {
                        "Id" => id = Some(v.into_owned()),
                        "Type" => rel_type = Some(v.into_owned()),
                        "Target" => target = Some(v.into_owned()),
                        "TargetMode" => target_mode = Some(v.into_owned()),
                        _ => {}
                    }
                }
                let Some(id) = id.filter(|s| !s.trim().is_empty()) else {
                    report.push(
                        OoxmlIntegrityCheck::Relationships,
                        rels_path,
                        "missing_rel_id",
                        format!(
                            "관계 파트 '{rels_path}'에 Id가 비어 있는 Relationship이 있습니다."
                        ),
                    );
                    continue;
                };
                if !seen_ids.insert(id.clone()) {
                    report.push(
                        OoxmlIntegrityCheck::Relationships,
                        rels_path,
                        "duplicate_rel_id",
                        format!("관계 파트 '{rels_path}'에 중복된 관계 ID('{id}')가 있습니다."),
                    );
                }
                let Some(target) = target.filter(|s| !s.trim().is_empty()) else {
                    report.push(
                        OoxmlIntegrityCheck::Relationships,
                        rels_path,
                        "missing_rel_target",
                        format!("관계 파트 '{rels_path}'의 관계 '{id}'에 Target이 비어 있습니다."),
                    );
                    continue;
                };
                let is_external = target_mode
                    .as_deref()
                    .is_some_and(|m| m.eq_ignore_ascii_case("External"));
                if is_external {
                    if is_unsafe_external_target(&target) {
                        report.push(
                            OoxmlIntegrityCheck::Relationships,
                            rels_path,
                            "unsafe_external_target",
                            format!(
                                "관계 파트 '{rels_path}'의 외부 관계 '{id}'가 위험한 대상('{target}')을 가리킵니다."
                            ),
                        );
                    }
                    continue;
                }
                // Internal relationship target validation & resolution
                let raw_path = target.split('#').next().unwrap_or(&target);
                if raw_path.is_empty()
                    || raw_path.contains('\\')
                    || raw_path.contains('\0')
                    || has_uri_scheme(raw_path)
                {
                    report.push(
                        OoxmlIntegrityCheck::Relationships,
                        rels_path,
                        "invalid_rel_target",
                        format!(
                            "관계 파트 '{rels_path}'의 내부 관계 '{id}' 대상('{target}')이 올바르지 않습니다."
                        ),
                    );
                    continue;
                }
                let Some(resolved) = resolve_zip_target(base_dir, raw_path) else {
                    report.push(
                        OoxmlIntegrityCheck::Relationships,
                        rels_path,
                        "invalid_rel_target",
                        format!(
                            "관계 파트 '{rels_path}'의 내부 관계 '{id}' 대상('{target}')이 패키지 경계를 벗어납니다."
                        ),
                    );
                    continue;
                };
                if !parts_exact.contains(resolved.as_str()) {
                    report.push(
                        OoxmlIntegrityCheck::Relationships,
                        rels_path,
                        "dangling_rel_target",
                        format!(
                            "관계 파트 '{rels_path}'의 관계 '{id}'가 존재하지 않는 파트('{resolved}')를 참조합니다."
                        ),
                    );
                }
                parsed.push(ParsedRel {
                    id,
                    rel_type: rel_type.unwrap_or_default(),
                    target: resolved,
                });
            }
            Ok(Event::Eof) | Err(_) => break,
            Ok(_) => {}
        }
    }
    Some((source_part, parsed))
}

fn record_cnvpr_id(
    e: &quick_xml::events::BytesStart<'_>,
    slide_path: &str,
    seen_ids: &mut HashSet<String>,
    report: &mut OoxmlIntegrityReport,
) {
    for a in e.attributes().flatten() {
        if a.key.as_ref() == "id" {
            let id = attr_val(&a).trim().to_string();
            if !id.is_empty() && !seen_ids.insert(id.clone()) {
                report.push(
                    OoxmlIntegrityCheck::MediaAndGraph,
                    slide_path,
                    "duplicate_cnvpr_id",
                    format!("슬라이드 '{slide_path}'에 중복된 p:cNvPr/@id('{id}')가 있습니다."),
                );
            }
        }
    }
}

fn check_slide_cnvpr_ids(slide_path: &str, slide_xml: &str, report: &mut OoxmlIntegrityReport) {
    let mut reader = Reader::from_str(slide_xml);
    reader.config_mut().check_end_names = true;
    let mut seen_ids: HashSet<String> = HashSet::new();
    let mut fallback_depth = 0usize;

    loop {
        match reader.read_event() {
            Ok(Event::Start(e)) => {
                let name = e.name();
                let ln = xml_local_name(name.as_ref());
                if ln == "Fallback" {
                    fallback_depth += 1;
                    continue;
                }
                if fallback_depth == 0 && ln == "cNvPr" {
                    record_cnvpr_id(&e, slide_path, &mut seen_ids, report);
                }
            }
            Ok(Event::Empty(e)) => {
                let name = e.name();
                let ln = xml_local_name(name.as_ref());
                if fallback_depth == 0 && ln == "cNvPr" {
                    record_cnvpr_id(&e, slide_path, &mut seen_ids, report);
                }
            }
            Ok(Event::End(e)) => {
                if xml_local_name(e.name().as_ref()) == "Fallback" {
                    fallback_depth = fallback_depth.saturating_sub(1);
                }
            }
            Ok(Event::Eof) | Err(_) => break,
            Ok(_) => {}
        }
    }
}

fn check_pptx_graph(
    bytes: &[u8],
    parts_exact: &HashSet<&str>,
    xml_parts: &HashMap<&str, &str>,
    rels_by_source: &HashMap<String, Vec<ParsedRel>>,
    report: &mut OoxmlIntegrityReport,
) {
    let pres_path = rels_by_source
        .get("")
        .and_then(|rels| {
            rels.iter()
                .find(|r| r.rel_type.ends_with("/officeDocument"))
                .map(|r| r.target.as_str())
        })
        .unwrap_or("ppt/presentation.xml");

    let Some(&pres_xml) = xml_parts.get(pres_path) else {
        report.push(
            OoxmlIntegrityCheck::MediaAndGraph,
            pres_path,
            "missing_presentation_part",
            format!("프레젠테이션 주 파트('{pres_path}')가 누락되었거나 유효한 XML이 아닙니다."),
        );
        return;
    };

    let pres_rel_map: HashMap<&str, &ParsedRel> = rels_by_source
        .get(pres_path)
        .map(|list| list.iter().map(|r| (r.id.as_str(), r)).collect())
        .unwrap_or_default();

    let mut seen_sld_ids: HashSet<String> = HashSet::new();
    let mut slide_targets: Vec<String> = Vec::new();
    let mut saw_master_ref = false;

    let mut reader = Reader::from_str(pres_xml);
    reader.config_mut().check_end_names = true;
    loop {
        match reader.read_event() {
            Ok(Event::Start(e) | Event::Empty(e)) => {
                let name = e.name();
                let ln = xml_local_name(name.as_ref());
                if ln == "sldMasterId" {
                    saw_master_ref = true;
                    let mut rid = None;
                    for a in e.attributes().flatten() {
                        if a.key.as_ref() == "r:id" {
                            rid = Some(attr_val(&a).into_owned());
                        }
                    }
                    if let Some(rid) = rid {
                        match pres_rel_map.get(rid.as_str()) {
                            Some(rel) if parts_exact.contains(rel.target.as_str()) => {}
                            _ => {
                                report.push(
                                    OoxmlIntegrityCheck::MediaAndGraph,
                                    pres_path,
                                    "broken_slide_master_graph",
                                    format!(
                                        "프레젠테이션 마스터 참조('{rid}')가 유효한 slideMaster 파트를 가리키지 않습니다."
                                    ),
                                );
                            }
                        }
                    }
                } else if ln == "sldId" {
                    let (mut sld_id, mut rid) = (None, None);
                    for a in e.attributes().flatten() {
                        let k = a.key.as_ref();
                        if k == "id" {
                            sld_id = Some(attr_val(&a).trim().to_string());
                        } else if k == "r:id" {
                            rid = Some(attr_val(&a).trim().to_string());
                        }
                    }
                    if let Some(sid) = sld_id {
                        if !sid.is_empty() && !seen_sld_ids.insert(sid.clone()) {
                            report.push(
                                OoxmlIntegrityCheck::MediaAndGraph,
                                pres_path,
                                "duplicate_slide_id",
                                format!("프레젠테이션에 중복된 p:sldId/@id('{sid}')가 있습니다."),
                            );
                        }
                    }
                    if let Some(rid) = rid {
                        match pres_rel_map.get(rid.as_str()) {
                            Some(rel) if parts_exact.contains(rel.target.as_str()) => {
                                slide_targets.push(rel.target.clone());
                            }
                            _ => {
                                report.push(
                                    OoxmlIntegrityCheck::MediaAndGraph,
                                    pres_path,
                                    "broken_slide_graph",
                                    format!(
                                        "프레젠테이션 슬라이드 참조('{rid}')가 유효한 슬라이드 파트를 가리키지 않습니다."
                                    ),
                                );
                            }
                        }
                    }
                }
            }
            Ok(Event::Eof) | Err(_) => break,
            Ok(_) => {}
        }
    }

    if !saw_master_ref {
        report.push(
            OoxmlIntegrityCheck::MediaAndGraph,
            pres_path,
            "missing_slide_master_ref",
            "프레젠테이션에 slideMaster 참조(p:sldMasterId)가 없습니다.",
        );
    }

    let mut checked_slides: HashSet<String> = HashSet::new();
    for slide_path in slide_targets {
        if !checked_slides.insert(slide_path.clone()) {
            continue;
        }
        if let Some(&s_xml) = xml_parts.get(slide_path.as_str()) {
            check_slide_cnvpr_ids(&slide_path, s_xml, report);
        }
        let layout_rel = rels_by_source
            .get(&slide_path)
            .and_then(|rels| rels.iter().find(|r| r.rel_type.ends_with("/slideLayout")));
        let Some(layout_rel) = layout_rel else {
            report.push(
                OoxmlIntegrityCheck::MediaAndGraph,
                &slide_path,
                "broken_slide_layout_graph",
                format!("슬라이드 '{slide_path}'에 slideLayout 관계가 없습니다."),
            );
            continue;
        };
        if !parts_exact.contains(layout_rel.target.as_str()) {
            report.push(
                OoxmlIntegrityCheck::MediaAndGraph,
                &slide_path,
                "broken_slide_layout_graph",
                format!(
                    "슬라이드 '{slide_path}'가 참조하는 레이아웃 파트('{}')가 패키지에 없습니다.",
                    layout_rel.target
                ),
            );
            continue;
        }
        let master_rel = rels_by_source
            .get(&layout_rel.target)
            .and_then(|rels| rels.iter().find(|r| r.rel_type.ends_with("/slideMaster")));
        match master_rel {
            Some(mrel) if parts_exact.contains(mrel.target.as_str()) => {}
            _ => {
                report.push(
                    OoxmlIntegrityCheck::MediaAndGraph,
                    &layout_rel.target,
                    "broken_slide_master_graph",
                    format!(
                        "슬라이드 레이아웃 '{}'에 유효한 slideMaster 관계가 없습니다.",
                        layout_rel.target
                    ),
                );
            }
        }
    }

    // Delegate final structural verification to pptx5 session loader when no prior issues were found.
    if report.issues.is_empty() {
        if let Err(err) = open_pptx5_session(bytes) {
            report.push(
                OoxmlIntegrityCheck::MediaAndGraph,
                pres_path,
                "pptx5_session_open_failed",
                format!("프레젠테이션 엔진 검증에 실패했습니다: {err}"),
            );
        }
    }
}

fn check_docx_graph(
    parts_exact: &HashSet<&str>,
    part_sizes: &HashMap<&str, usize>,
    xml_parts: &HashMap<&str, &str>,
    rels_by_source: &HashMap<String, Vec<ParsedRel>>,
    report: &mut OoxmlIntegrityReport,
) {
    let doc_path = rels_by_source
        .get("")
        .and_then(|rels| {
            rels.iter()
                .find(|r| r.rel_type.ends_with("/officeDocument"))
                .map(|r| r.target.as_str())
        })
        .unwrap_or("word/document.xml");

    let Some(&doc_xml) = xml_parts.get(doc_path) else {
        report.push(
            OoxmlIntegrityCheck::MediaAndGraph,
            doc_path,
            "missing_document_part",
            format!("문서 주 파트('{doc_path}')가 누락되었거나 유효한 XML이 아닙니다."),
        );
        return;
    };

    let doc_rel_map: HashMap<&str, &ParsedRel> = rels_by_source
        .get(doc_path)
        .map(|list| list.iter().map(|r| (r.id.as_str(), r)).collect())
        .unwrap_or_default();

    let mut reader = Reader::from_str(doc_xml);
    reader.config_mut().check_end_names = true;
    loop {
        match reader.read_event() {
            Ok(Event::Start(e) | Event::Empty(e)) => {
                let name = e.name();
                let ln = xml_local_name(name.as_ref());
                if ln == "blip" || ln == "imagedata" {
                    let mut rid = None;
                    for a in e.attributes().flatten() {
                        let k = a.key.as_ref();
                        if k == "r:embed" || k == "r:id" {
                            rid = Some(attr_val(&a).trim().to_string());
                        }
                    }
                    if let Some(rid) = rid.filter(|s| !s.is_empty()) {
                        match doc_rel_map.get(rid.as_str()) {
                            Some(rel) if parts_exact.contains(rel.target.as_str()) => {
                                if part_sizes.get(rel.target.as_str()).copied().unwrap_or(0) == 0 {
                                    report.push(
                                        OoxmlIntegrityCheck::MediaAndGraph,
                                        &rel.target,
                                        "empty_media_part",
                                        format!(
                                            "문서가 참조하는 미디어 파트('{}')가 비어 있습니다.",
                                            rel.target
                                        ),
                                    );
                                }
                            }
                            _ => {
                                let rels_file = part_rels_path(doc_path);
                                report.push(
                                    OoxmlIntegrityCheck::MediaAndGraph,
                                    rels_file,
                                    "missing_media_part",
                                    format!(
                                        "문서 이미지 참조('{rid}')가 유효한 미디어 파트를 가리키지 않습니다."
                                    ),
                                );
                            }
                        }
                    }
                }
            }
            Ok(Event::Eof) | Err(_) => break,
            Ok(_) => {}
        }
    }
}

/// Validates an OOXML package (PPTX/PPSX/POTX, DOCX/DOTX, XLSX) across all 5 integrity gates:
/// 1. ZIP container structure & PD-262 security bounds (via `pptx5::opc::OpcPackage`).
/// 2. Strict XML well-formedness & XXE/DOCTYPE guard on every `.xml`/`.rels` part.
/// 3. `[Content_Types].xml` completeness for every archive entry.
/// 4. `.rels` referential integrity, unique `Id`s, and external relationship quarantine.
/// 5. Media non-emptiness and presentation/document structural graph integrity (including unique
///    `p:sldId/@id` and per-slide `p:cNvPr/@id` plus `pptx5` session verification for PPTX).
pub fn validate_ooxml_package(bytes: &[u8]) -> Result<OoxmlIntegrityReport, ConsorsOfficeError> {
    if crate::encrypted_container::is_ole2_offcrypto_encrypted(bytes) {
        return Err(ConsorsOfficeError::EncryptedDocumentUnsupported(
            DocumentFormat::Pptx,
        ));
    }

    // Check 1: ZIP structure & PD-262 security bounds via pptx5::opc::OpcPackage
    let pkg = OpcPackage::from_bytes_with_policy(bytes, consorsoffice_pptx5_zip_policy())
        .map_err(map_opc_error)?;

    let mut report = OoxmlIntegrityReport::new();
    let part_names: Vec<String> = pkg.part_names().to_vec();
    report.part_count = part_names.len();
    let quarantined = pkg.quarantined_external_relationships();
    report.quarantined_external_rels = quarantined.len();

    let mut owned_parts: Vec<(String, Vec<u8>)> = Vec::with_capacity(part_names.len());
    let mut lower_seen: HashSet<String> = HashSet::with_capacity(part_names.len());
    for name in &part_names {
        if name.starts_with('/')
            || name.contains('\\')
            || name.contains('\0')
            || name.split('/').any(|seg| seg == "..")
        {
            return Err(ConsorsOfficeError::SecurityViolation(format!(
                "OOXML 패키지에 허용되지 않는 경로가 포함되어 있습니다: {name}"
            )));
        }
        if !lower_seen.insert(name.to_ascii_lowercase()) {
            return Err(ConsorsOfficeError::SecurityViolation(format!(
                "OOXML 패키지에 대소문자만 다른 중복 파트가 포함되어 있습니다: {name}"
            )));
        }
        let data = pkg
            .get_part(name)
            .map(std::borrow::Cow::into_owned)
            .unwrap_or_default();
        owned_parts.push((name.clone(), data));
    }

    let parts_exact: HashSet<&str> = owned_parts.iter().map(|(p, _)| p.as_str()).collect();
    let part_sizes: HashMap<&str, usize> = owned_parts
        .iter()
        .map(|(p, d)| (p.as_str(), d.len()))
        .collect();

    // Check 2: Strict XML well-formedness & XXE/DOCTYPE guard on every .xml / .rels part
    let mut valid_xml_parts: HashMap<&str, &str> = HashMap::new();
    for (path, data) in &owned_parts {
        if !is_xml_or_rels_part(path) {
            continue;
        }
        report.xml_part_count += 1;
        let Ok(xml) = std::str::from_utf8(data) else {
            report.push(
                OoxmlIntegrityCheck::XmlWellFormedness,
                path,
                "invalid_utf8",
                format!("XML 파트 '{path}'가 올바른 UTF-8 문자열이 아닙니다."),
            );
            continue;
        };
        match check_xml_strict(xml) {
            Ok(()) => {
                valid_xml_parts.insert(path.as_str(), xml);
            }
            Err((code, msg)) => {
                report.push(OoxmlIntegrityCheck::XmlWellFormedness, path, code, msg);
            }
        }
    }

    // Check 3: [Content_Types].xml completeness
    let ct_index = if let Some(&ct_xml) = valid_xml_parts.get("[Content_Types].xml") {
        let idx = parse_content_types(ct_xml, &mut report);
        for (path, _) in &owned_parts {
            if path == "[Content_Types].xml" {
                continue;
            }
            let lower = path.to_ascii_lowercase();
            let covered_by_override = idx.overrides.contains(&lower);
            let covered_by_default = lower
                .rsplit_once('.')
                .is_some_and(|(_, ext)| idx.defaults.contains(ext));
            if !covered_by_override && !covered_by_default {
                report.push(
                    OoxmlIntegrityCheck::ContentTypes,
                    path,
                    "unmapped_part",
                    format!(
                        "파트 '{path}'에 대응하는 [Content_Types].xml Default 또는 Override 정의가 없습니다."
                    ),
                );
            }
        }
        Some(idx)
    } else if !parts_exact.contains("[Content_Types].xml") {
        report.push(
            OoxmlIntegrityCheck::ContentTypes,
            "[Content_Types].xml",
            "missing_content_types",
            "필수 파트 '[Content_Types].xml'이 패키지에 없습니다.",
        );
        None
    } else {
        None
    };

    // Determine package kind from Content_Types override or canonical root parts
    report.package_kind = ct_index
        .as_ref()
        .map(|i| i.detected_kind)
        .filter(|&k| k != OoxmlPackageKind::Unknown)
        .unwrap_or_else(|| {
            if parts_exact.contains("ppt/presentation.xml") {
                OoxmlPackageKind::Pptx
            } else if parts_exact.contains("word/document.xml") {
                OoxmlPackageKind::Docx
            } else if parts_exact.contains("xl/workbook.xml") {
                OoxmlPackageKind::Xlsx
            } else {
                OoxmlPackageKind::Unknown
            }
        });

    // Check 4: .rels referential integrity & external relationship quarantine
    for q in quarantined {
        report.push(
            OoxmlIntegrityCheck::Relationships,
            &q.rels_part,
            "quarantined_external_relationship",
            format!(
                "관계 파트 '{}'의 외부 관계('{}')가 보안 정책으로 격리되었습니다: {}",
                q.rels_part, q.id, q.original_target
            ),
        );
    }
    if !parts_exact.contains("_rels/.rels") {
        report.push(
            OoxmlIntegrityCheck::Relationships,
            "_rels/.rels",
            "missing_root_rels",
            "필수 패키지 루트 관계 파트 '_rels/.rels'가 없습니다.",
        );
    }

    let mut rels_by_source: HashMap<String, Vec<ParsedRel>> = HashMap::new();
    for (path, _) in &owned_parts {
        if !path.to_ascii_lowercase().ends_with(".rels") {
            continue;
        }
        if let Some(&r_xml) = valid_xml_parts.get(path.as_str()) {
            if let Some((source, rels)) = check_rels_part(path, r_xml, &parts_exact, &mut report) {
                rels_by_source.insert(source, rels);
            }
        }
    }

    // Check 5: Media & Presentation/Document graph integrity
    let mut empty_media_reported: HashSet<String> = HashSet::new();
    for (path, data) in &owned_parts {
        if is_media_part(path) {
            report.media_part_count += 1;
            if data.is_empty() && empty_media_reported.insert(path.clone()) {
                report.push(
                    OoxmlIntegrityCheck::MediaAndGraph,
                    path,
                    "empty_media_part",
                    format!("미디어 파트 '{path}'의 크기가 0바이트입니다."),
                );
            }
        }
    }
    for rels in rels_by_source.values() {
        for rel in rels {
            if is_media_rel_type(&rel.rel_type) || is_media_part(&rel.target) {
                if !parts_exact.contains(rel.target.as_str()) {
                    report.push(
                        OoxmlIntegrityCheck::MediaAndGraph,
                        &rel.target,
                        "missing_media_part",
                        format!(
                            "관계 '{}'가 참조하는 미디어 파트('{}')가 패키지에 없습니다.",
                            rel.id, rel.target
                        ),
                    );
                } else if part_sizes.get(rel.target.as_str()).copied().unwrap_or(0) == 0
                    && empty_media_reported.insert(rel.target.clone())
                {
                    report.push(
                        OoxmlIntegrityCheck::MediaAndGraph,
                        &rel.target,
                        "empty_media_part",
                        format!(
                            "참조된 미디어 파트('{}')의 크기가 0바이트입니다.",
                            rel.target
                        ),
                    );
                }
            }
        }
    }

    match report.package_kind {
        OoxmlPackageKind::Pptx => {
            check_pptx_graph(
                bytes,
                &parts_exact,
                &valid_xml_parts,
                &rels_by_source,
                &mut report,
            );
        }
        OoxmlPackageKind::Docx => {
            check_docx_graph(
                &parts_exact,
                &part_sizes,
                &valid_xml_parts,
                &rels_by_source,
                &mut report,
            );
        }
        OoxmlPackageKind::Xlsx | OoxmlPackageKind::Unknown => {}
    }

    report.valid = report.issues.is_empty();
    Ok(report)
}
