//! Fail-Closed PD-262 preflight and Open Packaging Conventions (OPC) reader for PPTX packages.
//!
//! Enforces ZIP entry count, per-entry and cumulative uncompressed byte caps, 100:1 compression
//! ratio bomb protection, path-traversal and external-relationship rejection, XXE/DTD blocking,
//! and XML nesting depth bounds before handing parts to the DrawingML style and slide parsers.

use std::collections::HashMap;

use crate::encrypted_container::is_ole2_offcrypto_encrypted;
use crate::slide_engine::{
    MAX_SLIDE_COMPRESSION_RATIO, MAX_SLIDE_ENTRY_BYTES, MAX_SLIDE_TOTAL_BYTES,
    MAX_SLIDE_ZIP_ENTRIES,
};
use crate::xml_stream::{attr, local_name, XmlEvent, XmlReader};
use crate::{
    ConsorsOfficeError, ContainerFamily, DocumentFormat, XmlSanitizer, ZipArchiveCodec,
    ZipSecurityGuard, ZipSecurityPolicy,
};

use super::model::{DEFAULT_SLIDE_HEIGHT_EMU, DEFAULT_SLIDE_WIDTH_EMU, MAX_GROUP_NESTING_DEPTH};

const ZIP_MAGIC: [u8; 2] = [0x50, 0x4B];

/// Fail-Closed PD-262 limits applied when opening a PPTX archive via the OSS backend.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct OssSlideLimits {
    pub max_input_bytes: usize,
    pub max_zip_entries: usize,
    pub max_single_entry_bytes: u64,
    pub max_total_uncompressed_bytes: u64,
    pub max_compression_ratio: f64,
    pub max_xml_depth: usize,
    pub max_xml_events: usize,
    pub max_xml_nodes: usize,
    pub max_slides: usize,
    pub max_group_depth: usize,
}

impl Default for OssSlideLimits {
    fn default() -> Self {
        Self {
            max_input_bytes: MAX_SLIDE_ENTRY_BYTES,
            max_zip_entries: MAX_SLIDE_ZIP_ENTRIES,
            max_single_entry_bytes: MAX_SLIDE_ENTRY_BYTES as u64,
            max_total_uncompressed_bytes: MAX_SLIDE_TOTAL_BYTES as u64,
            max_compression_ratio: MAX_SLIDE_COMPRESSION_RATIO as f64,
            max_xml_depth: 128,
            max_xml_events: 2_000_000,
            max_xml_nodes: 250_000,
            max_slides: 2_000,
            max_group_depth: MAX_GROUP_NESTING_DEPTH,
        }
    }
}

/// One parsed OPC relationship entry from a `.rels` part.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OoxmlRelationship {
    pub id: String,
    pub rel_type: String,
    pub target: String,
    pub is_external: bool,
}

/// Slide reference resolved from `<p:sldIdLst>` in `ppt/presentation.xml`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PresentationSlideRef {
    pub slide_id: u32,
    pub r_id: String,
    pub part_path: String,
}

/// Validated OPC container for a PresentationML `.pptx` package with O(1) part and relationship
/// lookup.
#[derive(Debug, Clone)]
pub struct OoxmlSlidePackage {
    parts: HashMap<String, Vec<u8>>,
    lower_index: HashMap<String, String>,
    rels: HashMap<String, HashMap<String, OoxmlRelationship>>,
    pub slide_width_emu: i64,
    pub slide_height_emu: i64,
    pub slides: Vec<PresentationSlideRef>,
    pub master_paths: Vec<String>,
    pub default_theme_path: Option<String>,
}

impl OoxmlSlidePackage {
    /// Opens and validates a `.pptx` byte slice using [`OssSlideLimits::default`].
    pub fn open(bytes: &[u8]) -> Result<Self, ConsorsOfficeError> {
        Self::open_with_limits(bytes, &OssSlideLimits::default())
    }

    /// Opens and validates a `.pptx` byte slice using explicit Fail-Closed `limits`.
    pub fn open_with_limits(
        bytes: &[u8],
        limits: &OssSlideLimits,
    ) -> Result<Self, ConsorsOfficeError> {
        if bytes.is_empty() {
            return Err(ConsorsOfficeError::EmptyPayload);
        }
        if bytes.len() > limits.max_input_bytes {
            return Err(ConsorsOfficeError::PayloadTooLarge {
                actual: bytes.len(),
                max: limits.max_input_bytes,
            });
        }
        if is_ole2_offcrypto_encrypted(bytes) {
            return Err(ConsorsOfficeError::EncryptedDocumentUnsupported(
                DocumentFormat::Pptx,
            ));
        }
        if bytes.len() < 4 || bytes[..2] != ZIP_MAGIC {
            return Err(ConsorsOfficeError::SignatureMismatch {
                expected: ContainerFamily::ZipOoxml,
                detail: "유효한 PKZIP/OOXML 프레젠테이션 시그니처가 아닙니다.".to_string(),
            });
        }

        let zip_policy = ZipSecurityPolicy {
            max_entries: limits.max_zip_entries,
            max_single_entry_uncompressed_bytes: limits.max_single_entry_bytes,
            max_total_uncompressed_bytes: limits.max_total_uncompressed_bytes,
            max_compression_ratio: limits.max_compression_ratio,
            binary_budget: None,
        };
        let entries = ZipArchiveCodec::unpack(bytes, &zip_policy)?;

        let mut parts: HashMap<String, Vec<u8>> = HashMap::with_capacity(entries.len());
        let mut lower_index: HashMap<String, String> = HashMap::with_capacity(entries.len());

        for entry in entries {
            let norm_path = normalize_part_path(&entry.path)?;
            if is_xml_or_rels(&norm_path) {
                validate_xml_part_bytes(&norm_path, &entry.data, limits)?;
            }
            let lower = norm_path.to_ascii_lowercase();
            lower_index.insert(lower, norm_path.clone());
            parts.insert(norm_path, entry.data);
        }

        let mut pkg = Self {
            parts,
            lower_index,
            rels: HashMap::new(),
            slide_width_emu: DEFAULT_SLIDE_WIDTH_EMU,
            slide_height_emu: DEFAULT_SLIDE_HEIGHT_EMU,
            slides: Vec::new(),
            master_paths: Vec::new(),
            default_theme_path: None,
        };

        // Parse every `.rels` part eagerly so path traversal / hostile external targets fail
        // closed during open.
        let rels_paths: Vec<String> = pkg
            .parts
            .keys()
            .filter(|p| p.to_ascii_lowercase().ends_with(".rels"))
            .cloned()
            .collect();
        for rels_path in rels_paths {
            let owner = owner_part_for_rels(&rels_path);
            let xml = pkg.get_xml(&rels_path)?;
            let parsed = parse_rels_xml(&owner, xml)?;
            pkg.rels.insert(owner.to_ascii_lowercase(), parsed);
        }

        // Presentation root part must exist.
        let pres_path = pkg.resolve_presentation_part()?;
        let pres_xml = pkg.get_xml(&pres_path)?.to_string();
        let pres_meta = parse_presentation_meta(&pres_xml, limits)?;
        pkg.slide_width_emu = pres_meta.width_emu;
        pkg.slide_height_emu = pres_meta.height_emu;

        if pres_meta.slide_refs.len() > limits.max_slides {
            return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                "슬라이드 수({})가 허용 상한({})을 초과했습니다.",
                pres_meta.slide_refs.len(),
                limits.max_slides
            )));
        }

        // Resolve presentation relationships (mandatory when slides or masters are referenced).
        let pres_rels = pkg.rels_for(&pres_path);
        if (!pres_meta.slide_refs.is_empty() || !pres_meta.master_rids.is_empty())
            && pres_rels.is_none()
        {
            return Err(ConsorsOfficeError::CorruptedContainer(format!(
                "프레젠테이션 관계 파트({})가 누락되었습니다.",
                rels_path_for(&pres_path)
            )));
        }

        let mut resolved_slides = Vec::with_capacity(pres_meta.slide_refs.len());
        for (slide_id, r_id) in pres_meta.slide_refs {
            let rel = pkg.resolve_rel(&pres_path, &r_id).ok_or_else(|| {
                ConsorsOfficeError::CorruptedContainer(format!(
                    "ppt/presentation.xml의 슬라이드 관계('{r_id}')를 찾을 수 없습니다."
                ))
            })?;
            if rel.is_external {
                return Err(ConsorsOfficeError::SecurityViolation(format!(
                    "슬라이드 관계('{r_id}')가 외부 경로를 참조합니다."
                )));
            }
            if !pkg.contains_part(&rel.target) {
                return Err(ConsorsOfficeError::CorruptedContainer(format!(
                    "슬라이드 파트('{}')가 패키지에 존재하지 않습니다.",
                    rel.target
                )));
            }
            resolved_slides.push(PresentationSlideRef {
                slide_id,
                r_id,
                part_path: pkg
                    .canonical_path(&rel.target)
                    .unwrap_or_else(|| rel.target.clone()),
            });
        }
        pkg.slides = resolved_slides;

        let mut masters = Vec::new();
        for r_id in pres_meta.master_rids {
            if let Some(rel) = pkg.resolve_rel(&pres_path, &r_id) {
                if !rel.is_external && pkg.contains_part(&rel.target) {
                    masters.push(
                        pkg.canonical_path(&rel.target)
                            .unwrap_or_else(|| rel.target.clone()),
                    );
                }
            }
        }
        pkg.master_paths = masters;

        // Discover presentation-level theme if referenced.
        if let Some(map) = pkg.rels_for(&pres_path) {
            for rel in map.values() {
                if !rel.is_external
                    && rel.rel_type.ends_with("/theme")
                    && pkg.contains_part(&rel.target)
                {
                    pkg.default_theme_path = Some(
                        pkg.canonical_path(&rel.target)
                            .unwrap_or_else(|| rel.target.clone()),
                    );
                    break;
                }
            }
        }

        Ok(pkg)
    }

    fn resolve_presentation_part(&self) -> Result<String, ConsorsOfficeError> {
        if let Some(root_rels) = self.rels_for("") {
            for rel in root_rels.values() {
                if !rel.is_external
                    && rel.rel_type.ends_with("/officeDocument")
                    && self.contains_part(&rel.target)
                {
                    return Ok(self
                        .canonical_path(&rel.target)
                        .unwrap_or_else(|| rel.target.clone()));
                }
            }
        }
        if let Some(canon) = self.canonical_path("ppt/presentation.xml") {
            return Ok(canon);
        }
        Err(ConsorsOfficeError::CorruptedContainer(
            "프레젠테이션 루트 파트(ppt/presentation.xml)가 패키지에 없습니다.".to_string(),
        ))
    }

    /// Returns `true` when `path` exists in the archive (case-insensitive OPC matching).
    #[must_use]
    pub fn contains_part(&self, path: &str) -> bool {
        self.lower_index.contains_key(&path.to_ascii_lowercase())
    }

    /// Returns the canonical stored path for a case-insensitive part lookup.
    #[must_use]
    pub fn canonical_path(&self, path: &str) -> Option<String> {
        self.lower_index.get(&path.to_ascii_lowercase()).cloned()
    }

    /// Returns raw bytes of `path`.
    #[must_use]
    pub fn get_bytes(&self, path: &str) -> Option<&[u8]> {
        let key = self.lower_index.get(&path.to_ascii_lowercase())?;
        self.parts.get(key).map(Vec::as_slice)
    }

    /// Returns UTF-8 XML text of `path`.
    pub fn get_xml(&self, path: &str) -> Result<&str, ConsorsOfficeError> {
        let bytes = self.get_bytes(path).ok_or_else(|| {
            ConsorsOfficeError::CorruptedContainer(format!(
                "필수 XML 파트('{path}')가 패키지에 없습니다."
            ))
        })?;
        std::str::from_utf8(bytes).map_err(|_| {
            ConsorsOfficeError::InvalidUtf8(format!("XML 파트('{path}') UTF-8 디코딩 실패"))
        })
    }

    /// Returns all relationships owned by `part_path` (empty string for package root `_rels/.rels`).
    #[must_use]
    pub fn rels_for(&self, part_path: &str) -> Option<&HashMap<String, OoxmlRelationship>> {
        self.rels.get(&part_path.to_ascii_lowercase())
    }

    /// Looks up relationship `r_id` owned by `part_path`.
    #[must_use]
    pub fn resolve_rel(&self, part_path: &str, r_id: &str) -> Option<&OoxmlRelationship> {
        self.rels_for(part_path)?.get(r_id)
    }

    /// Finds the first internal relationship target whose type URI ends with `type_suffix`.
    #[must_use]
    pub fn find_rel_target_by_type_suffix(
        &self,
        part_path: &str,
        type_suffix: &str,
    ) -> Option<String> {
        let map = self.rels_for(part_path)?;
        let mut candidates: Vec<(&str, &str)> = map
            .values()
            .filter(|rel| !rel.is_external && rel.rel_type.ends_with(type_suffix))
            .map(|rel| (rel.id.as_str(), rel.target.as_str()))
            .collect();
        candidates.sort_by(|a, b| a.0.cmp(b.0));
        for (_, target) in candidates {
            if let Some(canon) = self.canonical_path(target) {
                return Some(canon);
            }
        }
        None
    }

    /// Iterates over all stored `(part_path, bytes)` entries matching `prefix`.
    pub fn iter_parts_with_prefix<'a>(
        &'a self,
        prefix: &'a str,
    ) -> impl Iterator<Item = (&'a str, &'a [u8])> {
        let prefix_lower = prefix.to_ascii_lowercase();
        self.parts.iter().filter_map(move |(k, v)| {
            k.to_ascii_lowercase()
                .starts_with(&prefix_lower)
                .then_some((k.as_str(), v.as_slice()))
        })
    }
}

#[inline]
fn is_xml_or_rels(path: &str) -> bool {
    let lower = path.to_ascii_lowercase();
    lower.ends_with(".xml") || lower.ends_with(".rels")
}

/// Validates one XML/RELS part for UTF-8, XXE/DTD absence, and bounded nesting depth.
fn validate_xml_part_bytes(
    part_path: &str,
    data: &[u8],
    limits: &OssSlideLimits,
) -> Result<(), ConsorsOfficeError> {
    let xml = std::str::from_utf8(data).map_err(|_| {
        ConsorsOfficeError::InvalidUtf8(format!("파트('{part_path}')가 유효한 UTF-8이 아닙니다."))
    })?;
    XmlSanitizer::validate_safe_xml(xml)?;

    let mut reader = XmlReader::with_budget(xml, limits.max_xml_events);
    let mut depth: usize = 0;
    while let Some(event) = reader.next_event()? {
        match event {
            XmlEvent::Start { .. } => {
                depth += 1;
                if depth > limits.max_xml_depth {
                    return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                        "파트('{part_path}')의 XML 중첩 깊이({depth})가 상한({})을 초과했습니다.",
                        limits.max_xml_depth
                    )));
                }
            }
            XmlEvent::End(_) => {
                depth = depth.saturating_sub(1);
            }
            XmlEvent::Text(_) => {}
        }
    }
    Ok(())
}

/// Normalizes an archive entry path while preserving strict ZIP path validation.
fn normalize_part_path(raw: &str) -> Result<String, ConsorsOfficeError> {
    ZipSecurityGuard::validate_entry_path(raw)?;
    Ok(raw.trim_start_matches('/').to_string())
}

/// Computes the `.rels` path corresponding to an owner OPC part (e.g. `ppt/slides/slide1.xml` ->
/// `ppt/slides/_rels/slide1.xml.rels`).
#[must_use]
pub fn rels_path_for(part_path: &str) -> String {
    if part_path.is_empty() {
        return "_rels/.rels".to_string();
    }
    match part_path.rsplit_once('/') {
        Some((dir, file)) => format!("{dir}/_rels/{file}.rels"),
        None => format!("_rels/{part_path}.rels"),
    }
}

/// Inverts [`rels_path_for`], returning the owner part path (empty string for `_rels/.rels`).
fn owner_part_for_rels(rels_path: &str) -> String {
    let trimmed = rels_path.trim_start_matches('/');
    if trimmed.eq_ignore_ascii_case("_rels/.rels") {
        return String::new();
    }
    let without_suffix = trimmed.strip_suffix(".rels").unwrap_or(trimmed);
    if let Some((dir, file)) = without_suffix.rsplit_once("/_rels/") {
        if dir.is_empty() {
            file.to_string()
        } else {
            format!("{dir}/{file}")
        }
    } else if let Some(file) = without_suffix.strip_prefix("_rels/") {
        file.to_string()
    } else {
        without_suffix.to_string()
    }
}

/// Resolves an OPC relationship `target` relative to `owner_part`, rejecting path traversal
/// escaping the package root, backslashes, NUL bytes, and Windows drive paths.
pub fn resolve_opc_target(owner_part: &str, target: &str) -> Result<String, ConsorsOfficeError> {
    let target = target.trim();
    if target.is_empty() {
        return Err(ConsorsOfficeError::SecurityViolation(
            "비어 있는 OPC 관계 대상은 허용되지 않습니다.".to_string(),
        ));
    }
    if target.as_bytes().contains(&0) || target.contains('\\') {
        return Err(ConsorsOfficeError::SecurityViolation(format!(
            "허용되지 않는 문자가 포함된 OPC 관계 대상: {target}"
        )));
    }
    // Strip optional fragment (#...) before normalizing path segments.
    let target_path = target.split('#').next().unwrap_or(target);
    let target_bytes = target_path.as_bytes();
    if target_bytes.len() >= 2 && target_bytes[0].is_ascii_alphabetic() && target_bytes[1] == b':' {
        return Err(ConsorsOfficeError::SecurityViolation(format!(
            "드라이브 문자가 포함된 OPC 관계 대상: {target}"
        )));
    }
    // Reject scheme-like targets that were not marked TargetMode="External".
    let lower = target_path.to_ascii_lowercase();
    if lower.starts_with("file:")
        || lower.starts_with("smb:")
        || lower.starts_with("http:")
        || lower.starts_with("https:")
        || lower.starts_with("//")
    {
        return Err(ConsorsOfficeError::SecurityViolation(format!(
            "내부 OPC 관계에 외부 URI 대상이 지정되었습니다: {target}"
        )));
    }

    let mut segments: Vec<&str> = Vec::new();
    if !target_path.starts_with('/') {
        if let Some((dir, _)) = owner_part.rsplit_once('/') {
            for seg in dir.split('/') {
                if !seg.is_empty() {
                    segments.push(seg);
                }
            }
        }
    }

    for seg in target_path.trim_start_matches('/').split('/') {
        if seg.is_empty() || seg == "." {
            continue;
        }
        if seg == ".." {
            if segments.pop().is_none() {
                return Err(ConsorsOfficeError::SecurityViolation(format!(
                    "OPC 관계 대상이 패키지 루트를 벗어납니다: {target}"
                )));
            }
        } else {
            if seg.contains(':') {
                return Err(ConsorsOfficeError::SecurityViolation(format!(
                    "비정상 세그먼트가 포함된 OPC 관계 대상: {target}"
                )));
            }
            segments.push(seg);
        }
    }

    if segments.is_empty() {
        return Err(ConsorsOfficeError::SecurityViolation(format!(
            "유효한 대상 경로로 해석되지 않는 OPC 관계: {target}"
        )));
    }
    Ok(segments.join("/"))
}

fn validate_external_target(target: &str) -> Result<(), ConsorsOfficeError> {
    let trimmed = target.trim();
    let lower = trimmed.to_ascii_lowercase();
    if lower.starts_with("file:")
        || lower.starts_with("smb:")
        || lower.starts_with("\\\\")
        || lower.starts_with("//")
        || trimmed.contains("..")
    {
        return Err(ConsorsOfficeError::SecurityViolation(format!(
            "위험한 외부 관계 대상(file/smb/UNC/상위경로)이 차단되었습니다: {trimmed}"
        )));
    }
    Ok(())
}

fn parse_rels_xml(
    owner_part: &str,
    xml: &str,
) -> Result<HashMap<String, OoxmlRelationship>, ConsorsOfficeError> {
    let mut reader = XmlReader::new(xml);
    let mut out = HashMap::new();
    while let Some(event) = reader.next_event()? {
        let XmlEvent::Start { name, attrs } = event else {
            continue;
        };
        if local_name(name) != "Relationship" {
            continue;
        }
        let Some(id) = attr(&attrs, "Id").map(|v| v.into_owned()) else {
            continue;
        };
        let rel_type = attr(&attrs, "Type")
            .map(|v| v.into_owned())
            .unwrap_or_default();
        let raw_target = attr(&attrs, "Target")
            .map(|v| v.into_owned())
            .unwrap_or_default();
        let is_external =
            attr(&attrs, "TargetMode").is_some_and(|mode| mode.eq_ignore_ascii_case("External"));

        let target = if is_external {
            validate_external_target(&raw_target)?;
            raw_target
        } else {
            resolve_opc_target(owner_part, &raw_target)?
        };
        out.insert(
            id.clone(),
            OoxmlRelationship {
                id,
                rel_type,
                target,
                is_external,
            },
        );
    }
    Ok(out)
}

struct PresentationMeta {
    width_emu: i64,
    height_emu: i64,
    slide_refs: Vec<(u32, String)>,
    master_rids: Vec<String>,
}

fn parse_presentation_meta(
    xml: &str,
    limits: &OssSlideLimits,
) -> Result<PresentationMeta, ConsorsOfficeError> {
    let mut reader = XmlReader::with_budget(xml, limits.max_xml_events);
    let mut width_emu = DEFAULT_SLIDE_WIDTH_EMU;
    let mut height_emu = DEFAULT_SLIDE_HEIGHT_EMU;
    let mut slide_refs = Vec::new();
    let mut master_rids = Vec::new();
    let mut in_sld_id_lst = false;
    let mut in_master_id_lst = false;

    while let Some(event) = reader.next_event()? {
        match event {
            XmlEvent::Start { name, attrs } => match local_name(name) {
                "sldSz" => {
                    if let Some(cx) = attr(&attrs, "cx").and_then(|v| v.parse::<i64>().ok()) {
                        if cx > 0 {
                            width_emu = cx;
                        }
                    }
                    if let Some(cy) = attr(&attrs, "cy").and_then(|v| v.parse::<i64>().ok()) {
                        if cy > 0 {
                            height_emu = cy;
                        }
                    }
                }
                "sldIdLst" => in_sld_id_lst = true,
                "sldMasterIdLst" => in_master_id_lst = true,
                "sldId" if in_sld_id_lst => {
                    let slide_id = attr(&attrs, "id")
                        .and_then(|v| v.parse::<u32>().ok())
                        .unwrap_or((slide_refs.len() + 256) as u32);
                    if let Some(r_id) = attr(&attrs, "r:id").or_else(|| attr(&attrs, "id")) {
                        if attr(&attrs, "r:id").is_some() {
                            slide_refs.push((slide_id, r_id.into_owned()));
                        }
                    }
                }
                "sldMasterId" if in_master_id_lst => {
                    if let Some(r_id) = attr(&attrs, "r:id") {
                        master_rids.push(r_id.into_owned());
                    }
                }
                _ => {}
            },
            XmlEvent::End(name) => match local_name(name) {
                "sldIdLst" => in_sld_id_lst = false,
                "sldMasterIdLst" => in_master_id_lst = false,
                _ => {}
            },
            XmlEvent::Text(_) => {}
        }
    }

    Ok(PresentationMeta {
        width_emu,
        height_emu,
        slide_refs,
        master_rids,
    })
}
