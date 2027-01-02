//! Pure-Rust Fail-Closed PD-262 OPC/ZIP package reader and `quick-xml` DOM/validator.
//!
//! Replaces the legacy `docx4-opc` and `docx4-xml` dependencies directly on ConsorsOffice's
//! `ZipArchiveCodec` + `quick-xml` + `XmlSanitizer` stack with zero external engine crates.

use std::collections::{BTreeMap, HashSet};
use std::fmt::Write as _;

use quick_xml::events::{BytesStart, Event};
use quick_xml::Reader;

use crate::{
    ConsorsOfficeError, ContainerFamily, XmlSanitizer, ZipArchiveCodec, ZipSecurityPolicy,
};

use super::{
    decode_xml_part_strict, PD262_MAX_COMPRESSION_RATIO, PD262_MAX_ENTRIES, PD262_MAX_ENTRY_BYTES,
    PD262_MAX_TABLE_DEPTH, PD262_MAX_TOTAL_BYTES, PD262_MAX_XML_DEPTH, PD262_MAX_XML_NODES,
};

const MAX_XML_ATTRS_PER_ELEMENT: usize = 1_024;
const MAX_XML_CDATA_BYTES: usize = 16 * 1024 * 1024;
const ZIP_MAGIC: [u8; 2] = [0x50, 0x4B];

/// Raw byte payload of a single OPC package part.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PartPayload(pub Vec<u8>);

impl PartPayload {
    #[inline]
    #[must_use]
    pub fn bytes(&self) -> &[u8] {
        &self.0
    }
}

/// Relationship identifier (`Id` attribute in `*.rels`).
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct RelId(pub String);

/// Single relationship entry parsed from an OPC `.rels` part.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RelEntry {
    pub rel_type: String,
    pub target: String,
    pub is_external: bool,
}

/// Relationship table for one OPC source part (e.g. `word/_rels/document.xml.rels`).
#[derive(Debug, Clone, Default)]
pub struct RelStore {
    pub by_id: BTreeMap<RelId, RelEntry>,
    pub quarantined_external: Vec<(String, String)>,
}

impl RelStore {
    /// Resolves an internal relationship target relative to `base_dir` (e.g. `"word"`).
    #[must_use]
    pub fn resolve_target_for_id(&self, base_dir: &str, rel_id: &str) -> Option<String> {
        let entry = self.by_id.get(&RelId(rel_id.to_string()))?;
        if entry.is_external {
            return None;
        }
        resolve_rel_target(base_dir, &entry.target)
    }
}

/// Lightweight XML DOM node produced by [`parse_xml_bytes`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum XmlNode {
    Element(XmlElement),
    Text(String),
}

/// Lightweight XML DOM element produced by [`parse_xml_bytes`].
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct XmlElement {
    pub qname: String,
    pub attrs: Vec<(String, String)>,
    pub children: Vec<XmlNode>,
}

impl XmlElement {
    #[inline]
    #[must_use]
    pub fn local_name(&self) -> &str {
        self.qname.rsplit(':').next().unwrap_or(&self.qname)
    }

    /// Looks up an attribute by exact qualified name first, falling back to local name only if
    /// `key` contains no namespace prefix.
    #[must_use]
    pub fn attr(&self, key: &str) -> Option<&str> {
        if let Some((_, v)) = self.attrs.iter().find(|(k, _)| k == key) {
            return Some(v.as_str());
        }
        if !key.contains(':') {
            return self
                .attrs
                .iter()
                .find(|(k, _)| k.rsplit(':').next() == Some(key))
                .map(|(_, v)| v.as_str());
        }
        None
    }

    pub fn child_elements(&self) -> impl Iterator<Item = &XmlElement> {
        self.children.iter().filter_map(|n| match n {
            XmlNode::Element(el) => Some(el),
            XmlNode::Text(_) => None,
        })
    }

    #[must_use]
    pub fn text_concat(&self) -> String {
        let mut out = String::new();
        for n in &self.children {
            match n {
                XmlNode::Text(t) => out.push_str(t),
                XmlNode::Element(ch) => out.push_str(&ch.text_concat()),
            }
        }
        out
    }
}

/// Parsed XML document rooted at [`Self::root`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct XmlDoc {
    pub root: XmlElement,
}

/// Serializes an [`XmlElement`] subtree back to escaped XML text.
pub fn serialize_element(el: &XmlElement, out: &mut String) {
    out.push('<');
    out.push_str(&el.qname);
    for (k, v) in &el.attrs {
        let _ = write!(out, " {k}=\"{}\"", XmlSanitizer::escape(v));
    }
    if el.children.is_empty() {
        out.push_str("/>");
        return;
    }
    out.push('>');
    for child in &el.children {
        match child {
            XmlNode::Text(t) => out.push_str(&XmlSanitizer::escape(t)),
            XmlNode::Element(ch) => serialize_element(ch, out),
        }
    }
    let _ = write!(out, "</{}>", el.qname);
}

#[inline]
fn qname_local(qname: &str) -> &str {
    qname.rsplit(':').next().unwrap_or(qname)
}

fn decode_attrs(start: &BytesStart<'_>) -> Result<Vec<(String, String)>, ConsorsOfficeError> {
    let mut attrs = Vec::new();
    for attr_res in start.attributes() {
        let attr = attr_res.map_err(|_| {
            ConsorsOfficeError::CorruptedContainer(
                "문서 XML 속성 구문이 올바르지 않습니다.".to_string(),
            )
        })?;
        if attrs.len() >= MAX_XML_ATTRS_PER_ELEMENT {
            return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                "문서 XML 요소 속성 수가 보안 상한을 초과했습니다.".to_string(),
            ));
        }
        let key: String = attr.key.as_ref().to_string();
        let val = attr
            .normalized_value(quick_xml::XmlVersion::Implicit1_0)
            .map_err(|_| {
                ConsorsOfficeError::CorruptedContainer(
                    "문서 XML 속성 값 이스케이프가 올바르지 않습니다.".to_string(),
                )
            })?
            .into_owned();
        attrs.push((key, val));
    }
    Ok(attrs)
}

fn validate_attrs_only(start: &BytesStart<'_>) -> Result<(), ConsorsOfficeError> {
    let mut count = 0usize;
    for attr_res in start.attributes() {
        let attr = attr_res.map_err(|_| {
            ConsorsOfficeError::CorruptedContainer(
                "문서 XML 속성 구문이 올바르지 않습니다.".to_string(),
            )
        })?;
        count += 1;
        if count > MAX_XML_ATTRS_PER_ELEMENT {
            return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                "문서 XML 요소 속성 수가 보안 상한을 초과했습니다.".to_string(),
            ));
        }
        let _ = attr
            .normalized_value(quick_xml::XmlVersion::Implicit1_0)
            .map_err(|_| {
                ConsorsOfficeError::CorruptedContainer(
                    "문서 XML 속성 값 이스케이프가 올바르지 않습니다.".to_string(),
                )
            })?;
    }
    Ok(())
}

/// Streaming Fail-Closed PD-262 XML validator backed directly by `quick-xml` (zero DOM allocation).
pub fn validate_xml_bytes_strict(bytes: &[u8]) -> Result<(), ConsorsOfficeError> {
    if bytes.len() > PD262_MAX_ENTRY_BYTES {
        return Err(ConsorsOfficeError::ResourceBudgetExceeded(
            "문서 XML 크기가 허용된 보안 상한(64 MiB)을 초과했습니다.".to_string(),
        ));
    }
    let decoded = decode_xml_part_strict(bytes, "xml")?;
    XmlSanitizer::validate_safe_xml(&decoded)?;

    let mut reader = Reader::from_str(&decoded);
    reader.config_mut().check_end_names = true;

    let mut depth = 0usize;
    let mut tbl_depth = 0usize;
    let mut nodes = 0usize;
    let mut saw_root = false;

    loop {
        match reader.read_event() {
            Ok(Event::Start(ref e)) => {
                nodes += 1;
                if nodes > PD262_MAX_XML_NODES {
                    return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                        "문서 XML 노드 수가 보안 상한을 초과했습니다.".to_string(),
                    ));
                }
                depth += 1;
                if depth > PD262_MAX_XML_DEPTH {
                    return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                        "문서 XML 중첩 깊이가 보안 상한을 초과했습니다.".to_string(),
                    ));
                }
                let name = e.name();
                if qname_local(name.as_ref()) == "tbl" {
                    tbl_depth += 1;
                    if tbl_depth > PD262_MAX_TABLE_DEPTH {
                        return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                            "문서 중첩 표 깊이가 보안 상한을 초과했습니다.".to_string(),
                        ));
                    }
                }
                validate_attrs_only(e)?;
                saw_root = true;
            }
            Ok(Event::Empty(ref e)) => {
                nodes += 1;
                if nodes > PD262_MAX_XML_NODES {
                    return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                        "문서 XML 노드 수가 보안 상한을 초과했습니다.".to_string(),
                    ));
                }
                if depth + 1 > PD262_MAX_XML_DEPTH {
                    return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                        "문서 XML 중첩 깊이가 보안 상한을 초과했습니다.".to_string(),
                    ));
                }
                let name = e.name();
                if qname_local(name.as_ref()) == "tbl" && tbl_depth + 1 > PD262_MAX_TABLE_DEPTH {
                    return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                        "문서 중첩 표 깊이가 보안 상한을 초과했습니다.".to_string(),
                    ));
                }
                validate_attrs_only(e)?;
                saw_root = true;
            }
            Ok(Event::End(ref e)) => {
                let name = e.name();
                if qname_local(name.as_ref()) == "tbl" {
                    tbl_depth = tbl_depth.saturating_sub(1);
                }
                depth = depth.saturating_sub(1);
            }
            Ok(Event::CData(ref c)) => {
                if c.len() > MAX_XML_CDATA_BYTES {
                    return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                        "문서 XML CDATA 크기가 보안 상한을 초과했습니다.".to_string(),
                    ));
                }
            }
            Ok(Event::DocType(_)) => {
                return Err(ConsorsOfficeError::XxeOrExternalEntityDetected);
            }
            Ok(Event::Eof) => break,
            Ok(_) => {}
            Err(_) => {
                return Err(ConsorsOfficeError::CorruptedContainer(
                    "문서 XML 구문이 손상되었거나 올바르지 않습니다.".to_string(),
                ));
            }
        }
    }
    if !saw_root || depth != 0 {
        return Err(ConsorsOfficeError::CorruptedContainer(
            "문서 XML 루트 요소가 비어 있거나 닫히지 않았습니다.".to_string(),
        ));
    }
    Ok(())
}

/// Parses XML bytes into a lightweight [`XmlDoc`] DOM enforcing PD-262 Fail-Closed budgets.
pub fn parse_xml_bytes(bytes: &[u8]) -> Result<XmlDoc, ConsorsOfficeError> {
    if bytes.len() > PD262_MAX_ENTRY_BYTES {
        return Err(ConsorsOfficeError::ResourceBudgetExceeded(
            "문서 XML 크기가 허용된 보안 상한(64 MiB)을 초과했습니다.".to_string(),
        ));
    }
    let decoded = decode_xml_part_strict(bytes, "xml")?;
    XmlSanitizer::validate_safe_xml(&decoded)?;

    let mut reader = Reader::from_str(&decoded);
    reader.config_mut().check_end_names = true;

    let mut stack: Vec<XmlElement> = Vec::new();
    let mut root: Option<XmlElement> = None;
    let mut tbl_depth = 0usize;
    let mut nodes = 0usize;

    loop {
        match reader.read_event() {
            Ok(Event::Start(ref e)) => {
                nodes += 1;
                if nodes > PD262_MAX_XML_NODES {
                    return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                        "문서 XML 노드 수가 보안 상한을 초과했습니다.".to_string(),
                    ));
                }
                if stack.len() + 1 > PD262_MAX_XML_DEPTH {
                    return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                        "문서 XML 중첩 깊이가 보안 상한을 초과했습니다.".to_string(),
                    ));
                }
                let qname = e.name().as_ref().to_string();
                if qname_local(&qname) == "tbl" {
                    tbl_depth += 1;
                    if tbl_depth > PD262_MAX_TABLE_DEPTH {
                        return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                            "문서 중첩 표 깊이가 보안 상한을 초과했습니다.".to_string(),
                        ));
                    }
                }
                let attrs = decode_attrs(e)?;
                stack.push(XmlElement {
                    qname,
                    attrs,
                    children: Vec::new(),
                });
            }
            Ok(Event::Empty(ref e)) => {
                nodes += 1;
                if nodes > PD262_MAX_XML_NODES {
                    return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                        "문서 XML 노드 수가 보안 상한을 초과했습니다.".to_string(),
                    ));
                }
                if stack.len() + 1 > PD262_MAX_XML_DEPTH {
                    return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                        "문서 XML 중첩 깊이가 보안 상한을 초과했습니다.".to_string(),
                    ));
                }
                let qname = e.name().as_ref().to_string();
                if qname_local(&qname) == "tbl" && tbl_depth + 1 > PD262_MAX_TABLE_DEPTH {
                    return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                        "문서 중첩 표 깊이가 보안 상한을 초과했습니다.".to_string(),
                    ));
                }
                let attrs = decode_attrs(e)?;
                let el = XmlElement {
                    qname,
                    attrs,
                    children: Vec::new(),
                };
                if let Some(parent) = stack.last_mut() {
                    parent.children.push(XmlNode::Element(el));
                } else if root.is_none() {
                    root = Some(el);
                } else {
                    return Err(ConsorsOfficeError::CorruptedContainer(
                        "문서 XML에 루트 요소가 둘 이상 있습니다.".to_string(),
                    ));
                }
            }
            Ok(Event::End(ref e)) => {
                let name = e.name();
                if qname_local(name.as_ref()) == "tbl" {
                    tbl_depth = tbl_depth.saturating_sub(1);
                }
                let Some(el) = stack.pop() else {
                    return Err(ConsorsOfficeError::CorruptedContainer(
                        "문서 XML 닫힘 태그가 열림 태그와 일치하지 않습니다.".to_string(),
                    ));
                };
                if let Some(parent) = stack.last_mut() {
                    parent.children.push(XmlNode::Element(el));
                } else if root.is_none() {
                    root = Some(el);
                } else {
                    return Err(ConsorsOfficeError::CorruptedContainer(
                        "문서 XML에 루트 요소가 둘 이상 있습니다.".to_string(),
                    ));
                }
            }
            Ok(Event::Text(ref t)) => {
                if let Some(parent) = stack.last_mut() {
                    let s: &str = t.as_ref();
                    let unescaped = quick_xml::escape::unescape(s).map_err(|_| {
                        ConsorsOfficeError::CorruptedContainer(
                            "문서 XML 엔티티 디코딩에 실패했습니다.".to_string(),
                        )
                    })?;
                    if !unescaped.is_empty() {
                        parent.children.push(XmlNode::Text(unescaped.into_owned()));
                    }
                }
            }
            Ok(Event::GeneralRef(ref g)) => {
                if let Some(parent) = stack.last_mut() {
                    let raw: &str = g.as_ref();
                    let resolved = match raw {
                        "lt" => "<".to_string(),
                        "gt" => ">".to_string(),
                        "amp" => "&".to_string(),
                        "quot" => "\"".to_string(),
                        "apos" => "'".to_string(),
                        other => {
                            if let Some(ch) = g.resolve_char_ref().map_err(|_| {
                                ConsorsOfficeError::CorruptedContainer(
                                    "문서 XML 숫자 문자 참조가 올바르지 않습니다.".to_string(),
                                )
                            })? {
                                ch.to_string()
                            } else {
                                return Err(ConsorsOfficeError::CorruptedContainer(format!(
                                    "허용되지 않는 XML 엔티티 참조입니다: &{other};"
                                )));
                            }
                        }
                    };
                    parent.children.push(XmlNode::Text(resolved));
                }
            }
            Ok(Event::CData(ref c)) => {
                if c.len() > MAX_XML_CDATA_BYTES {
                    return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                        "문서 XML CDATA 크기가 보안 상한을 초과했습니다.".to_string(),
                    ));
                }
                if let Some(parent) = stack.last_mut() {
                    let s: &str = c.as_ref();
                    if !s.is_empty() {
                        parent.children.push(XmlNode::Text(s.to_string()));
                    }
                }
            }
            Ok(Event::DocType(_)) => {
                return Err(ConsorsOfficeError::XxeOrExternalEntityDetected);
            }
            Ok(Event::Eof) => break,
            Ok(_) => {}
            Err(_) => {
                return Err(ConsorsOfficeError::CorruptedContainer(
                    "문서 XML 구문이 손상되었거나 올바르지 않습니다.".to_string(),
                ));
            }
        }
    }

    if !stack.is_empty() {
        return Err(ConsorsOfficeError::CorruptedContainer(
            "문서 XML 요소가 정상적으로 닫히지 않았습니다.".to_string(),
        ));
    }
    let Some(root) = root else {
        return Err(ConsorsOfficeError::CorruptedContainer(
            "문서 XML에 루트 요소가 없습니다.".to_string(),
        ));
    };
    Ok(XmlDoc { root })
}

/// Returns the OPC relationships path for `part` (e.g. `"word/document.xml"` → `"word/_rels/document.xml.rels"`).
#[must_use]
pub fn rels_path_for_part(part: &str) -> String {
    let trimmed = part.trim_start_matches('/');
    if trimmed.is_empty() {
        return "_rels/.rels".to_string();
    }
    match trimmed.rsplit_once('/') {
        Some((dir, file)) => format!("{dir}/_rels/{file}.rels"),
        None => format!("_rels/{trimmed}.rels"),
    }
}

/// Returns the source directory of an OPC `.rels` part (e.g. `"word/_rels/document.xml.rels"` → `"word"`).
#[must_use]
pub fn source_dir_for_rels(rels_path: &str) -> String {
    let trimmed = rels_path.trim_start_matches('/');
    if let Some((prefix, _)) = trimmed.split_once("/_rels/") {
        prefix.to_string()
    } else {
        String::new()
    }
}

/// Resolves an internal relative or root-anchored OPC target against `base_dir`, rejecting traversal.
#[must_use]
pub fn resolve_rel_target(base_dir: &str, target: &str) -> Option<String> {
    let t = target.trim();
    if t.is_empty() || t.contains('\\') || t.contains('\0') {
        return None;
    }
    let mut stack: Vec<&str> = if t.starts_with('/') || base_dir.is_empty() {
        Vec::new()
    } else {
        base_dir.split('/').filter(|s| !s.is_empty()).collect()
    };
    for seg in t.trim_start_matches('/').split('/') {
        match seg {
            "" | "." => {}
            ".." => {
                stack.pop()?;
            }
            other => stack.push(other),
        }
    }
    (!stack.is_empty()).then(|| stack.join("/"))
}

fn strip_safe_eocd_trailing_newline(bytes: &[u8]) -> &[u8] {
    let trimmed = bytes
        .strip_suffix(b"\r\n")
        .or_else(|| bytes.strip_suffix(b"\n"))
        .unwrap_or(bytes);
    if trimmed.len() >= 22 {
        let cand = &trimmed[trimmed.len() - 22..];
        if cand.starts_with(&[0x50, 0x4B, 0x05, 0x06]) && cand[20] == 0 && cand[21] == 0 {
            return trimmed;
        }
    }
    bytes
}

fn is_forbidden_macro_part(lower_path: &str) -> bool {
    lower_path.ends_with("vbaproject.bin")
        || lower_path.ends_with("vbadata.xml")
        || lower_path.contains("/vba/")
        || lower_path.starts_with("word/vba")
}

fn has_macro_content_type(bytes: &[u8]) -> bool {
    let Ok(text) = std::str::from_utf8(bytes) else {
        return false;
    };
    let lower = text.to_ascii_lowercase();
    lower.contains("vbaProject".to_ascii_lowercase().as_str())
        || lower.contains("ms-office.vbaproject")
        || lower.contains("macroenabled")
}

fn has_active_script_bytes(bytes: &[u8]) -> bool {
    let lossy = String::from_utf8_lossy(bytes).to_ascii_lowercase();
    lossy.contains("<script") || lossy.contains("javascript:") || lossy.contains("vbscript:")
}

fn is_allowed_external_rel_type(rel_type: &str) -> bool {
    let lower = rel_type.to_ascii_lowercase();
    lower.ends_with("/hyperlink") || lower.ends_with("/image")
}

/// Fail-Closed PD-262 validated OPC/ZIP package.
#[derive(Debug, Clone, Default)]
pub struct OpcPackage {
    pub entries: BTreeMap<String, PartPayload>,
    pub rels: BTreeMap<String, RelStore>,
    pub warnings: Vec<String>,
}

impl OpcPackage {
    /// Opens and validates an untrusted ZIP/OPC container under PD-262 Fail-Closed budgets.
    pub fn open(bytes: &[u8]) -> Result<Self, ConsorsOfficeError> {
        if bytes.is_empty() {
            return Err(ConsorsOfficeError::EmptyPayload);
        }
        if bytes.len() < 4 || bytes[..2] != ZIP_MAGIC {
            return Err(ConsorsOfficeError::SignatureMismatch {
                expected: ContainerFamily::ZipOoxml,
                detail: "PKZIP 컨테이너 시그니처가 아닙니다.".to_string(),
            });
        }
        let zip_bytes = strip_safe_eocd_trailing_newline(bytes);
        let policy = ZipSecurityPolicy {
            max_entries: PD262_MAX_ENTRIES,
            max_single_entry_uncompressed_bytes: PD262_MAX_ENTRY_BYTES as u64,
            max_total_uncompressed_bytes: PD262_MAX_TOTAL_BYTES as u64,
            max_compression_ratio: PD262_MAX_COMPRESSION_RATIO as f64,
            ..ZipSecurityPolicy::default()
        };
        let unpacked = ZipArchiveCodec::unpack(zip_bytes, &policy)?;

        let mut entries: BTreeMap<String, PartPayload> = BTreeMap::new();
        let mut seen_ci: HashSet<String> = HashSet::with_capacity(unpacked.len());
        let mut warnings: Vec<String> = Vec::new();

        for entry in unpacked {
            let clean = entry.path.trim_start_matches('/').to_string();
            let lower = clean.to_ascii_lowercase();
            if !seen_ci.insert(lower.clone()) {
                return Err(ConsorsOfficeError::SecurityViolation(format!(
                    "문서 압축 컨테이너에 중복된 항목 경로가 포함되어 있습니다: {clean}"
                )));
            }
            if is_forbidden_macro_part(&lower) {
                return Err(ConsorsOfficeError::SecurityViolation(
                    "문서에 허용되지 않는 매크로 데이터가 포함되어 있습니다.".to_string(),
                ));
            }
            if lower == "[content_types].xml" && has_macro_content_type(&entry.data) {
                return Err(ConsorsOfficeError::SecurityViolation(
                    "문서에 허용되지 않는 매크로 데이터가 포함되어 있습니다.".to_string(),
                ));
            }
            entries.insert(clean, PartPayload(entry.data));
        }

        // Parse all .rels parts and enforce external beacon quarantine + altChunk active script rejection.
        let mut rels: BTreeMap<String, RelStore> = BTreeMap::new();
        let rels_paths: Vec<String> = entries
            .keys()
            .filter(|k| k.to_ascii_lowercase().ends_with(".rels"))
            .cloned()
            .collect();

        for rpath in rels_paths {
            let Some(payload) = entries.get(&rpath) else {
                continue;
            };
            let doc = parse_xml_bytes(payload.bytes())?;
            let base_dir = source_dir_for_rels(&rpath);
            let mut store = RelStore::default();
            for ch in doc.root.child_elements() {
                if ch.local_name() != "Relationship" {
                    continue;
                }
                let Some(id) = ch.attr("Id") else { continue };
                let Some(rel_type) = ch.attr("Type") else {
                    continue;
                };
                let Some(target) = ch.attr("Target") else {
                    continue;
                };
                let is_external = ch
                    .attr("TargetMode")
                    .is_some_and(|m| m.eq_ignore_ascii_case("external"));

                if is_external && !is_allowed_external_rel_type(rel_type) {
                    store
                        .quarantined_external
                        .push((id.to_string(), target.to_string()));
                    warnings.push(format!(
                        "quarantined external relationship {id}: {rel_type}"
                    ));
                    continue;
                }

                // Check altChunk internal parts for active script payloads.
                if !is_external && rel_type.to_ascii_lowercase().ends_with("/afchunk") {
                    if let Some(resolved) = resolve_rel_target(&base_dir, target) {
                        if let Some(chunk_bytes) = lookup_part_bytes_ci(&entries, &resolved) {
                            if has_active_script_bytes(chunk_bytes) {
                                return Err(ConsorsOfficeError::SecurityViolation(
                                    "문서에 허용되지 않는 활성 스크립트가 포함되어 있습니다."
                                        .to_string(),
                                ));
                            }
                        }
                    }
                }

                store.by_id.insert(
                    RelId(id.to_string()),
                    RelEntry {
                        rel_type: rel_type.to_string(),
                        target: target.to_string(),
                        is_external,
                    },
                );
            }
            rels.insert(rpath, store);
        }

        Ok(Self {
            entries,
            rels,
            warnings,
        })
    }

    /// Looks up a part by exact path first, then ASCII case-insensitive fallback.
    #[must_use]
    pub fn part_bytes(&self, target: &str) -> Option<&[u8]> {
        lookup_part_bytes_ci(&self.entries, target)
    }

    /// Resolves the main WordprocessingML document part path from `_rels/.rels` (falling back to
    /// `"word/document.xml"`).
    #[must_use]
    pub fn main_document_part_name(&self) -> String {
        if let Some(root_rels) = self.rels.get("_rels/.rels").or_else(|| {
            self.rels
                .iter()
                .find(|(k, _)| k.eq_ignore_ascii_case("_rels/.rels"))
                .map(|(_, v)| v)
        }) {
            for rel in root_rels.by_id.values() {
                if !rel.is_external
                    && rel
                        .rel_type
                        .to_ascii_lowercase()
                        .ends_with("/officedocument")
                {
                    if let Some(resolved) = resolve_rel_target("", &rel.target) {
                        return resolved;
                    }
                }
            }
        }
        "word/document.xml".to_string()
    }

    /// Resolves an internal relationship target from `base_part` and returns its raw part bytes.
    #[must_use]
    pub fn resolve_media_bytes_for_part(&self, base_part: &str, rel_id: &str) -> Option<&[u8]> {
        let rels_key = rels_path_for_part(base_part);
        let store = self.rels.get(&rels_key).or_else(|| {
            self.rels
                .iter()
                .find(|(k, _)| k.eq_ignore_ascii_case(&rels_key))
                .map(|(_, v)| v)
        })?;
        let base_dir = source_dir_for_rels(&rels_key);
        let resolved = store.resolve_target_for_id(&base_dir, rel_id)?;
        self.part_bytes(&resolved)
    }
}

fn lookup_part_bytes_ci<'a>(
    entries: &'a BTreeMap<String, PartPayload>,
    target: &str,
) -> Option<&'a [u8]> {
    let trimmed = target.trim_start_matches('/');
    if let Some(v) = entries.get(trimmed) {
        return Some(v.bytes());
    }
    entries
        .iter()
        .find(|(k, _)| k.trim_start_matches('/').eq_ignore_ascii_case(trimmed))
        .map(|(_, v)| v.bytes())
}
