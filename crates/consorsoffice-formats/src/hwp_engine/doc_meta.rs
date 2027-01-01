//! Session/document metadata carried in HWP 5.0 and HWPX containers.
//!
//! `hwp2x` 0.5.8 exposes only the legacy picture/shape/textbox models through
//! `EditorSession`, so extended dialog fields (rotation, crop, fill patterns, effects,
//! captions, ...) and HWP 5 memo bodies live in a session metadata record that is
//! written on export and read back on open:
//! - HWPX: `Contents/eo-session-meta.json` (listed in `META-INF/manifest.xml` and
//!   `Contents/content.hpf` when present).
//! - HWP 5.0: an `EoSessionMeta` stream in the OLE2 container root.
//!
//! The record is fail-closed on size/entry bounds and JSON syntax, and unknown
//! streams/parts in third-party documents are ignored.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::memo::{HwpMemo, HwpMemoShape};
use crate::{
    ConsorsOfficeError, DocumentFormat, FormatDetector, Ole2ContainerCodec, ZipArchiveCodec,
    ZipSecurityPolicy,
};

/// HWPX package part holding the ConsorsOffice session metadata record.
pub const HWPX_SESSION_META_PART: &str = "Contents/eo-session-meta.json";
/// HWP 5.0 OLE2 root stream holding the ConsorsOffice session metadata record.
pub const HWP5_SESSION_META_STREAM: &str = "EoSessionMeta";

const SESSION_META_VERSION: u32 = 1;
const MAX_SESSION_META_BYTES: usize = 4 * 1024 * 1024;
const MAX_SESSION_META_OBJECTS: usize = 4_096;
const MAX_SESSION_META_MEMOS: usize = 4_096;
const MAX_FIELD_OVERRIDE_STRING_BYTES: usize = 64 * 1024;

/// Lossless override for a text box `border_fill_id` reset to `1` by the HWP 5.0 parser.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HwpTextboxBorderFillOverride {
    #[serde(default)]
    pub path: String,
    #[serde(default)]
    pub border_fill_id: u16,
}

/// Lossless override for a field whose HWP 5.0 ctrl id cannot express its original kind.
///
/// `hwp2x` 0.5.8 serializes `FieldKind::PageNum` as `%clk` (the same ctrl id as `ClickHere`) and
/// maps `%clk` back to `ClickHere` on parse; HWPX preserves `PAGE_NUM`. The override records the
/// original field at a deterministic address path so reopening this container restores the kind
/// (and original name/command/instruction/text) when the field descriptor still matches.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HwpPageNumFieldOverride {
    #[serde(default)]
    pub path: String,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub command: String,
    #[serde(default)]
    pub instruction: String,
    #[serde(default)]
    pub text: String,
}

/// Session metadata persisted alongside the document container.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HwpSessionMeta {
    #[serde(default)]
    pub version: u32,
    /// Extended picture/shape/textbox properties keyed by document object address.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub object_props: BTreeMap<String, Value>,
    /// Memo bodies and anchors (HWP 5.0 has no native memo part; HWPX uses its own fields).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub memos: Vec<HwpMemo>,
    /// Memo shape table (when explicitly edited).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub memo_shapes: Option<Vec<HwpMemoShape>>,
    /// Whether the memo shape table was explicitly written by the session.
    #[serde(default)]
    pub memo_shapes_explicit: bool,
    /// `PageNum` field overrides for HWP 5.0 exports whose `%clk` ctrl id would read `ClickHere`.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub page_num_fields: Vec<HwpPageNumFieldOverride>,
    /// TextBox `border_fill_id` overrides for HWP 5.0 exports, whose parser projects every
    /// text box with `border_fill_id: 1` (source: `parser/hwp5/shapes.rs`).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub textbox_border_fills: Vec<HwpTextboxBorderFillOverride>,
}

impl HwpSessionMeta {
    pub fn is_empty(&self) -> bool {
        self.object_props.is_empty()
            && self.memos.is_empty()
            && self.memo_shapes.is_none()
            && !self.memo_shapes_explicit
            && self.page_num_fields.is_empty()
            && self.textbox_border_fills.is_empty()
    }
}

fn meta_error(message: impl Into<String>) -> ConsorsOfficeError {
    ConsorsOfficeError::CorruptedContainer(message.into())
}

fn parse_meta_bytes(data: &[u8]) -> Result<HwpSessionMeta, ConsorsOfficeError> {
    if data.is_empty() {
        return Err(meta_error("세션 메타데이터가 비어 있습니다."));
    }
    if data.len() > MAX_SESSION_META_BYTES {
        return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
            "세션 메타데이터 크기({} 바이트)가 허용 상한({MAX_SESSION_META_BYTES} 바이트)을 초과했습니다.",
            data.len()
        )));
    }
    let meta: HwpSessionMeta = serde_json::from_slice(data)
        .map_err(|err| meta_error(format!("세션 메타데이터 JSON 오류: {err}")))?;
    if meta.version > SESSION_META_VERSION {
        return Err(meta_error(format!(
            "지원하지 않는 세션 메타데이터 버전({})입니다.",
            meta.version
        )));
    }
    if meta.object_props.len() > MAX_SESSION_META_OBJECTS {
        return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
            "세션 개체 속성 수({})가 허용 상한({MAX_SESSION_META_OBJECTS})을 초과했습니다.",
            meta.object_props.len()
        )));
    }
    if meta.memos.len() > MAX_SESSION_META_MEMOS {
        return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
            "세션 메모 수({})가 허용 상한({MAX_SESSION_META_MEMOS})을 초과했습니다.",
            meta.memos.len()
        )));
    }
    validate_field_overrides(&meta.page_num_fields, &meta.textbox_border_fills)?;
    Ok(meta)
}

fn validate_field_overrides(
    page_num_fields: &[HwpPageNumFieldOverride],
    textbox_border_fills: &[HwpTextboxBorderFillOverride],
) -> Result<(), ConsorsOfficeError> {
    if page_num_fields.len() > MAX_SESSION_META_OBJECTS {
        return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
            "필드 메타데이터 수({})가 허용 상한({MAX_SESSION_META_OBJECTS})을 초과했습니다.",
            page_num_fields.len()
        )));
    }
    if textbox_border_fills.len() > MAX_SESSION_META_OBJECTS {
        return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
            "글상자 테두리 채우기 수({})가 허용 상한({MAX_SESSION_META_OBJECTS})을 초과했습니다.",
            textbox_border_fills.len()
        )));
    }
    for entry in textbox_border_fills {
        if entry.path.len() > MAX_FIELD_OVERRIDE_STRING_BYTES {
            return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                "글상자 메타데이터 문자열이 허용 상한({MAX_FIELD_OVERRIDE_STRING_BYTES} 바이트)을 초과했습니다."
            )));
        }
    }
    for entry in page_num_fields {
        for value in [
            &entry.path,
            &entry.name,
            &entry.command,
            &entry.instruction,
            &entry.text,
        ] {
            if value.len() > MAX_FIELD_OVERRIDE_STRING_BYTES {
                return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                    "필드 메타데이터 문자열이 허용 상한({MAX_FIELD_OVERRIDE_STRING_BYTES} 바이트)을 초과했습니다."
                )));
            }
        }
    }
    Ok(())
}

fn serialize_meta(meta: &HwpSessionMeta) -> Result<Vec<u8>, ConsorsOfficeError> {
    let mut normalized = meta.clone();
    normalized.version = SESSION_META_VERSION;
    if normalized.object_props.len() > MAX_SESSION_META_OBJECTS {
        return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
            "세션 개체 속성 수({})가 허용 상한({MAX_SESSION_META_OBJECTS})을 초과했습니다.",
            normalized.object_props.len()
        )));
    }
    validate_field_overrides(
        &normalized.page_num_fields,
        &normalized.textbox_border_fills,
    )?;
    let bytes = serde_json::to_vec(&normalized).map_err(|err| {
        ConsorsOfficeError::CorruptedContainer(format!("세션 메타데이터 직렬화 오류: {err}"))
    })?;
    if bytes.len() > MAX_SESSION_META_BYTES {
        return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
            "세션 메타데이터 크기({} 바이트)가 허용 상한({MAX_SESSION_META_BYTES} 바이트)을 초과했습니다.",
            bytes.len()
        )));
    }
    Ok(bytes)
}

fn repos_policy() -> ZipSecurityPolicy {
    ZipSecurityPolicy {
        max_single_entry_uncompressed_bytes: 64 * 1024 * 1024,
        max_total_uncompressed_bytes: 256 * 1024 * 1024,
        max_compression_ratio: f64::INFINITY,
        ..ZipSecurityPolicy::default()
    }
}

/// Reads the ConsorsOffice session metadata record from raw HWP 5.0 / HWPX bytes.
///
/// Returns `Ok(None)` when the container has no metadata record (third-party documents).
pub fn read_hwp_session_meta(bytes: &[u8]) -> Result<Option<HwpSessionMeta>, ConsorsOfficeError> {
    if bytes.starts_with(&FormatDetector::ZIP_MAGIC) {
        let entries = ZipArchiveCodec::unpack(bytes, &repos_policy())?;
        let Some(entry) = entries
            .into_iter()
            .find(|entry| entry.path.eq_ignore_ascii_case(HWPX_SESSION_META_PART))
        else {
            return Ok(None);
        };
        return parse_meta_bytes(&entry.data).map(Some);
    }
    if bytes.starts_with(&FormatDetector::OLE2_MAGIC) {
        let streams = Ole2ContainerCodec::unpack(bytes)?;
        let Some(stream) = streams
            .into_iter()
            .find(|stream| stream.name == HWP5_SESSION_META_STREAM)
        else {
            return Ok(None);
        };
        return parse_meta_bytes(&stream.data).map(Some);
    }
    Ok(None)
}

fn ensure_hwpx_part_registered(content_hpf: &str, manifest: &str) -> (String, String) {
    let hpf_item = format!(
        "<opf:item id=\"eoSessionMeta\" href=\"{HWPX_SESSION_META_PART}\" media-type=\"application/json\"/>"
    );
    let manifest_item = format!(
        "<odf:file-entry odf:full-path=\"{HWPX_SESSION_META_PART}\" odf:media-type=\"application/json\"/>"
    );
    let content = if content_hpf.contains(HWPX_SESSION_META_PART) {
        content_hpf.to_string()
    } else if let Some(pos) = content_hpf.rfind("</opf:manifest>") {
        let mut out = String::with_capacity(content_hpf.len() + hpf_item.len());
        out.push_str(&content_hpf[..pos]);
        out.push_str(&hpf_item);
        out.push_str(&content_hpf[pos..]);
        out
    } else {
        content_hpf.to_string()
    };
    let manifest_out = if manifest.contains(HWPX_SESSION_META_PART) {
        manifest.to_string()
    } else if let Some(pos) = manifest.rfind("</odf:manifest>") {
        let mut out = String::with_capacity(manifest.len() + manifest_item.len());
        out.push_str(&manifest[..pos]);
        out.push_str(&manifest_item);
        out.push_str(&manifest[pos..]);
        out
    } else if let Some(pos) = manifest.rfind("</manifest:manifest>") {
        let mut out = String::with_capacity(manifest.len() + manifest_item.len());
        out.push_str(&manifest[..pos]);
        out.push_str(&manifest_item);
        out.push_str(&manifest[pos..]);
        out
    } else {
        manifest.to_string()
    };
    (content, manifest_out)
}

/// Writes the session metadata record into an HWPX package.
pub fn write_hwp_session_meta_hwpx(
    bytes: &[u8],
    meta: &HwpSessionMeta,
) -> Result<Vec<u8>, ConsorsOfficeError> {
    let payload = serialize_meta(meta)?;
    let entries = ZipArchiveCodec::unpack(bytes, &repos_policy())?;
    let mut ordered: Vec<(String, Vec<u8>)> = Vec::with_capacity(entries.len() + 1);
    let mut mimetype: Option<(String, Vec<u8>)> = None;
    let mut found = false;
    for entry in entries {
        if entry.path == "mimetype" {
            mimetype = Some((entry.path, entry.data));
            continue;
        }
        let mut data = entry.data;
        if entry.path.eq_ignore_ascii_case("Contents/content.hpf")
            || entry.path.eq_ignore_ascii_case("META-INF/manifest.xml")
        {
            let Ok(text) = std::str::from_utf8(&data) else {
                ordered.push((entry.path, data));
                continue;
            };
            let patched = if entry.path.eq_ignore_ascii_case("Contents/content.hpf") {
                let (content, _) = ensure_hwpx_part_registered(text, "");
                content
            } else {
                let (_, manifest) = ensure_hwpx_part_registered("", text);
                manifest
            };
            data = patched.into_bytes();
        } else if entry.path.eq_ignore_ascii_case(HWPX_SESSION_META_PART) {
            data = payload.clone();
            found = true;
        }
        ordered.push((entry.path, data));
    }
    if !found {
        ordered.push((HWPX_SESSION_META_PART.to_string(), payload));
    }
    if let Some(mt) = mimetype {
        ordered.insert(0, mt);
    }
    ZipArchiveCodec::pack_compressed(&ordered)
}

/// Writes the session metadata record into an HWP 5.0 OLE2 container.
pub fn write_hwp_session_meta_hwp5(
    bytes: &[u8],
    meta: &HwpSessionMeta,
) -> Result<Vec<u8>, ConsorsOfficeError> {
    let payload = serialize_meta(meta)?;
    let streams = Ole2ContainerCodec::unpack(bytes)?;
    let mut out: Vec<(String, Vec<u8>)> = Vec::with_capacity(streams.len() + 1);
    let mut replaced = false;
    for stream in streams {
        if stream.name == HWP5_SESSION_META_STREAM {
            out.push((stream.name, payload.clone()));
            replaced = true;
        } else {
            out.push((stream.name, stream.data));
        }
    }
    if !replaced {
        out.push((HWP5_SESSION_META_STREAM.to_string(), payload));
    }
    Ole2ContainerCodec::pack(&out)
}

/// Applies the session metadata record to exported bytes for `format`.
pub fn patch_exported_with_session_meta(
    bytes: Vec<u8>,
    format: DocumentFormat,
    meta: &HwpSessionMeta,
) -> Result<Vec<u8>, ConsorsOfficeError> {
    if meta.is_empty() {
        return Ok(bytes);
    }
    match format {
        DocumentFormat::Hwpx | DocumentFormat::Hwtx => write_hwp_session_meta_hwpx(&bytes, meta),
        DocumentFormat::Hwp | DocumentFormat::Hwt => write_hwp_session_meta_hwp5(&bytes, meta),
        _ => Ok(bytes),
    }
}
