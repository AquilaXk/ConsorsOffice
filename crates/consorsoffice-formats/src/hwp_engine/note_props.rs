//! PD-1199: extended picture/shape/textbox/table properties for footnote and endnote objects.
//!
//! The public `hwp2x` 0.5.8 object models inside `FootnoteObject` paragraphs expose only
//! width/height/wrap/stroke/solid-fill/offset fields. Rotation, flip, crop, picture effects,
//! paper/page-relative offsets and the other picture/shape properties-dialog fields are stored
//! in a session metadata map keyed by the note address plus object type and ordinal:
//!
//! - HWP 5.0: OLE2 root stream `EoNoteMeta` (JSON).
//! - HWPX: `Contents/eo-note-meta.json`.
//!
//! The record is fail-closed on size, entry count, version and value type. Unknown streams or
//! parts in third-party documents are ignored.
//!
//! Rendering of the stored fields lives in `note_render.rs` and is scoped to note slices only so
//! the root-object extended-property work in the sibling object-property path stays separate.

use std::collections::BTreeMap;
use std::io::Cursor;

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use crate::{
    ConsorsOfficeError, FormatDetector, Ole2ContainerCodec, ZipArchiveCodec, ZipSecurityPolicy,
};

/// HWPX package part holding the note-object property record.
pub(crate) const HWPX_NOTE_META_PART: &str = "Contents/eo-note-meta.json";
/// HWP 5.0 OLE2 root stream holding the note-object property record.
pub(crate) const HWP5_NOTE_META_STREAM: &str = "EoNoteMeta";

const NOTE_META_VERSION: u32 = 1;
const MAX_NOTE_META_BYTES: usize = 4 * 1024 * 1024;
const MAX_NOTE_META_ENTRIES: usize = 4_096;
const MAX_HWP_ENTRY_BYTES: usize = 64 * 1024 * 1024;
const MAX_HWP_TOTAL_UNCOMPRESSED_BYTES: usize = 256 * 1024 * 1024;
const MAX_SIGNED_HWP_UNIT: i64 = 1_000_000_000;

/// Per-session map of note-object extended properties keyed by note address.
pub(crate) type NoteObjectProps = BTreeMap<String, Value>;

pub(crate) const PICTURE_EXT_KEYS: &[&str] = &[
    "sizeProtect",
    "vertRelTo",
    "vertAlign",
    "horzRelTo",
    "horzAlign",
    "vertOffset",
    "horzOffset",
    "restrictInPage",
    "allowOverlap",
    "rotationAngle",
    "horzFlip",
    "vertFlip",
    "originalWidth",
    "originalHeight",
    "cropLeft",
    "cropTop",
    "cropRight",
    "cropBottom",
    "paddingLeft",
    "paddingTop",
    "paddingRight",
    "paddingBottom",
    "outerMarginLeft",
    "outerMarginTop",
    "outerMarginRight",
    "outerMarginBottom",
    "borderColor",
    "borderWidth",
    "hasCaption",
    "captionDirection",
    "captionVertAlign",
    "captionWidth",
    "captionSpacing",
    "captionMaxWidth",
    "captionIncludeMargin",
    "brightness",
    "contrast",
    "effect",
    "transparency",
    "shadowType",
    "shadowColor",
    "shadowOffsetX",
    "shadowOffsetY",
    "shadowTransparency",
    "reflectionEnabled",
    "reflectionSize",
    "reflectionDistance",
    "glowEnabled",
    "glowColor",
    "glowTransparency",
    "glowSize",
    "softEdgeEnabled",
    "softEdgeSize",
];

/// Shape and text-box extended keys shared by the geometry/dialog contract.
pub(crate) const SHAPE_EXT_KEYS: &[&str] = &[
    "sizeProtect",
    "vertRelTo",
    "vertAlign",
    "horzRelTo",
    "horzAlign",
    "restrictInPage",
    "allowOverlap",
    "rotationAngle",
    "horzFlip",
    "vertFlip",
    "outerMarginLeft",
    "outerMarginTop",
    "outerMarginRight",
    "outerMarginBottom",
    "hasCaption",
    "captionDirection",
    "captionVertAlign",
    "captionWidth",
    "captionSpacing",
    "captionMaxWidth",
    "captionIncludeMargin",
    "borderColor",
    "borderWidth",
    "borderAttr",
    "borderOutlineStyle",
    "lineType",
    "lineEndShape",
    "arrowStart",
    "arrowEnd",
    "arrowStartSize",
    "arrowEndSize",
    "tbMarginLeft",
    "tbMarginRight",
    "tbMarginTop",
    "tbMarginBottom",
    "tbVerticalAlign",
    "roundRate",
    "fillType",
    "fillBgColor",
    "fillPatColor",
    "fillPatType",
    "fillAlpha",
    "gradientType",
    "gradientAngle",
    "gradientCenterX",
    "gradientCenterY",
    "gradientBlur",
    "gradientStartColor",
    "gradientEndColor",
    "shadowType",
    "shadowColor",
    "shadowOffsetX",
    "shadowOffsetY",
    "shadowTransparency",
    "reflectionEnabled",
    "reflectionSize",
    "reflectionDistance",
    "glowEnabled",
    "glowColor",
    "glowTransparency",
    "glowSize",
    "softEdgeEnabled",
    "softEdgeSize",
    "description",
];

pub(crate) const TEXTBOX_EXT_KEYS: &[&str] = &[
    "sizeProtect",
    "vertRelTo",
    "vertAlign",
    "horzRelTo",
    "horzAlign",
    "vertOffset",
    "horzOffset",
    "restrictInPage",
    "allowOverlap",
    "rotationAngle",
    "horzFlip",
    "vertFlip",
    "outerMarginLeft",
    "outerMarginTop",
    "outerMarginRight",
    "outerMarginBottom",
    "hasCaption",
    "captionDirection",
    "captionVertAlign",
    "captionWidth",
    "captionSpacing",
    "captionMaxWidth",
    "captionIncludeMargin",
    "borderColor",
    "borderWidth",
    "strokeColor",
    "strokeWidth",
    "fillColor",
    "borderAttr",
    "borderOutlineStyle",
    "lineType",
    "lineEndShape",
    "arrowStart",
    "arrowEnd",
    "arrowStartSize",
    "arrowEndSize",
    "roundRate",
    "tbMarginLeft",
    "tbMarginRight",
    "tbMarginTop",
    "tbMarginBottom",
    "tbVerticalAlign",
    "fillType",
    "fillBgColor",
    "fillPatColor",
    "fillPatType",
    "fillAlpha",
    "gradientType",
    "gradientAngle",
    "gradientCenterX",
    "gradientCenterY",
    "gradientBlur",
    "gradientStartColor",
    "gradientEndColor",
    "shadowType",
    "shadowColor",
    "shadowOffsetX",
    "shadowOffsetY",
    "shadowTransparency",
    "reflectionEnabled",
    "reflectionSize",
    "reflectionDistance",
    "glowEnabled",
    "glowColor",
    "glowTransparency",
    "glowSize",
    "softEdgeEnabled",
    "softEdgeSize",
    "description",
];

pub(crate) const TABLE_EXT_KEYS: &[&str] = &[
    "horzOffset",
    "vertOffset",
    "horzRelTo",
    "vertRelTo",
    "horzAlign",
    "vertAlign",
    "sizeProtect",
    "restrictInPage",
    "allowOverlap",
];

/// Returns the extended-key allowlist for a note object type.
pub(crate) fn allowed_extended_keys(object_type: &str) -> &'static [&'static str] {
    match object_type.trim().to_ascii_lowercase().as_str() {
        "picture" | "image" => PICTURE_EXT_KEYS,
        "shape" => SHAPE_EXT_KEYS,
        "line" => SHAPE_EXT_KEYS,
        "textbox" | "text_box" | "text-box" => TEXTBOX_EXT_KEYS,
        "table" => TABLE_EXT_KEYS,
        _ => &[],
    }
}

fn invalid(key: &str, message: &str) -> ConsorsOfficeError {
    ConsorsOfficeError::InvalidArgument(format!("{key} {message}"))
}

fn expect_bool(key: &str, value: &Value) -> Result<Value, ConsorsOfficeError> {
    value
        .as_bool()
        .map(Value::Bool)
        .ok_or_else(|| invalid(key, "값은 불리언이어야 합니다."))
}

fn expect_int(key: &str, value: &Value, min: i64, max: i64) -> Result<Value, ConsorsOfficeError> {
    let Some(raw) = value.as_i64() else {
        return Err(invalid(key, "값은 정수여야 합니다."));
    };
    if !(min..=max).contains(&raw) {
        return Err(invalid(
            key,
            &format!("값({raw})은 {min}..={max} 범위여야 합니다."),
        ));
    }
    Ok(Value::from(raw))
}

fn expect_enum(key: &str, value: &Value, allowed: &[&str]) -> Result<Value, ConsorsOfficeError> {
    let Some(raw) = value.as_str() else {
        return Err(invalid(key, "값은 문자열이어야 합니다."));
    };
    let trimmed = raw.trim();
    if let Some(hit) = allowed
        .iter()
        .find(|candidate| candidate.eq_ignore_ascii_case(trimmed))
    {
        return Ok(Value::from(*hit));
    }
    if key == "effect" && trimmed.eq_ignore_ascii_case("original") {
        return Ok(Value::from("RealPic"));
    }
    Err(invalid(
        key,
        &format!("값({trimmed})이 허용 목록에 없습니다."),
    ))
}

fn expect_text(key: &str, value: &Value) -> Result<Value, ConsorsOfficeError> {
    let Some(raw) = value.as_str() else {
        return Err(invalid(key, "값은 문자열이어야 합니다."));
    };
    if raw.chars().count() > 4_000 {
        return Err(invalid(key, "값이 허용 길이를 초과했습니다."));
    }
    if raw
        .chars()
        .any(|c| c != '\n' && c != '\r' && c != '\t' && c.is_control())
    {
        return Err(invalid(key, "값에 제어 문자를 넣을 수 없습니다."));
    }
    Ok(Value::from(raw))
}

fn expect_color(key: &str, value: &Value) -> Result<Value, ConsorsOfficeError> {
    let Some(raw) = value.as_u64() else {
        return Err(invalid(key, "값은 24비트 COLORREF 정수여야 합니다."));
    };
    if raw > 0x00FF_FFFF {
        return Err(invalid(key, "값은 24비트 COLORREF 정수여야 합니다."));
    }
    Ok(Value::from(raw))
}

fn normalize_ext_value(key: &str, value: &Value) -> Result<Value, ConsorsOfficeError> {
    match key {
        "sizeProtect"
        | "restrictInPage"
        | "allowOverlap"
        | "horzFlip"
        | "vertFlip"
        | "hasCaption"
        | "captionIncludeMargin"
        | "reflectionEnabled"
        | "glowEnabled"
        | "softEdgeEnabled" => expect_bool(key, value),
        "rotationAngle" => expect_int(key, value, -360, 360),
        "brightness" | "contrast" => expect_int(key, value, -100, 100),
        "transparency" | "shadowTransparency" | "glowTransparency" | "reflectionSize"
        | "reflectionDistance" | "glowSize" | "softEdgeSize" | "gradientCenterX"
        | "gradientCenterY" | "gradientBlur" => expect_int(key, value, 0, 100),
        "fillAlpha" => expect_int(key, value, 0, 255),
        "fillPatType" => expect_int(key, value, -1, 5),
        "roundRate" => expect_int(key, value, 0, 100),
        "gradientType" => expect_int(key, value, 1, 7),
        "gradientAngle" => expect_int(key, value, -360, 360),
        "shadowType" | "lineType" | "lineEndShape" | "arrowStart" | "arrowEnd"
        | "arrowStartSize" | "arrowEndSize" | "borderAttr" | "shadowOffsetX" | "shadowOffsetY" => {
            expect_int(key, value, 0, MAX_SIGNED_HWP_UNIT)
        }
        "horzOffset" | "vertOffset" => {
            expect_int(key, value, -MAX_SIGNED_HWP_UNIT, MAX_SIGNED_HWP_UNIT)
        }
        "originalWidth" | "originalHeight" | "cropLeft" | "cropTop" | "cropRight"
        | "cropBottom" | "paddingLeft" | "paddingTop" | "paddingRight" | "paddingBottom"
        | "outerMarginLeft" | "outerMarginTop" | "outerMarginRight" | "outerMarginBottom"
        | "borderWidth" | "captionWidth" | "captionSpacing" | "captionMaxWidth"
        | "tbMarginLeft" | "tbMarginRight" | "tbMarginTop" | "tbMarginBottom" => {
            expect_int(key, value, 0, MAX_SIGNED_HWP_UNIT)
        }
        "borderColor" | "strokeColor" | "fillBgColor" | "fillPatColor" | "gradientStartColor"
        | "gradientEndColor" | "shadowColor" | "glowColor" => expect_color(key, value),
        "fillColor" => {
            if value.is_null() {
                Ok(Value::Null)
            } else {
                expect_color(key, value)
            }
        }
        "strokeWidth" => expect_int(key, value, 0, MAX_SIGNED_HWP_UNIT),
        "horzRelTo" => expect_enum(
            key,
            value,
            &[
                "TakePlace",
                "Paper",
                "Page",
                "Column",
                "Para",
                "Char",
                "Block",
            ],
        ),
        "vertRelTo" => expect_enum(
            key,
            value,
            &["Paper", "Page", "Para", "Column", "Char", "Block"],
        ),
        "horzAlign" => expect_enum(
            key,
            value,
            &["Left", "Center", "Right", "Inside", "Outside"],
        ),
        "vertAlign" => expect_enum(
            key,
            value,
            &["Top", "Center", "Bottom", "Inside", "Outside"],
        ),
        "captionDirection" => expect_enum(key, value, &["Left", "Right", "Top", "Bottom"]),
        "captionVertAlign" | "tbVerticalAlign" => {
            expect_enum(key, value, &["Top", "Center", "Bottom"])
        }
        "effect" => expect_enum(key, value, &["RealPic", "GrayScale", "BlackWhite"]),
        "fillType" => expect_enum(key, value, &["none", "solid", "gradient"]),
        "description" | "borderOutlineStyle" => expect_text(key, value),
        _ => Err(invalid(key, "은(는) 각주·미주 개체 확장 속성이 아닙니다.")),
    }
}

/// Validates and returns the extended entries of a note-object patch. Legacy keys handled by
/// `note_edit.rs` are ignored here; unknown keys are rejected fail-closed.
pub(crate) fn collect_extended_patch(
    object_type: &str,
    obj: &Map<String, Value>,
) -> Result<Map<String, Value>, ConsorsOfficeError> {
    let allowed = allowed_extended_keys(object_type);
    let mut out = Map::new();
    for (key, value) in obj {
        if !allowed.contains(&key.as_str()) {
            continue;
        }
        out.insert(key.clone(), normalize_ext_value(key, value)?);
    }
    Ok(out)
}

/// Builds the metadata key for one note-scoped object address.
#[allow(
    clippy::too_many_arguments,
    reason = "address threads note and object ordinals"
)]
pub(crate) fn note_props_key(
    note_kind: &str,
    section: usize,
    root_para: usize,
    control_idx: usize,
    note_para: usize,
    object_type: &str,
    inner_control_idx: usize,
) -> String {
    format!(
        "{note_kind}:{section}:{root_para}:{control_idx}:{note_para}:{object_type}:{inner_control_idx}"
    )
}

/// Looks up stored extended properties for a note object address.
#[allow(
    clippy::too_many_arguments,
    reason = "address threads note and object ordinals"
)]
pub(crate) fn note_props_for<'a>(
    props: &'a NoteObjectProps,
    note_kind: &str,
    section: usize,
    root_para: usize,
    control_idx: usize,
    note_para: usize,
    object_type: &str,
    inner_control_idx: usize,
) -> Option<&'a Map<String, Value>> {
    props
        .get(&note_props_key(
            note_kind,
            section,
            root_para,
            control_idx,
            note_para,
            object_type,
            inner_control_idx,
        ))
        .and_then(Value::as_object)
}

/// Merges stored extended values into a properties JSON object for dialog reads.
pub(crate) fn merge_stored_props(props: &mut Map<String, Value>, stored: &Map<String, Value>) {
    for (key, value) in stored {
        props.entry(key.clone()).or_insert_with(|| value.clone());
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct NoteMetaFile {
    #[serde(default)]
    version: u32,
    #[serde(default)]
    note_object_props: BTreeMap<String, Value>,
}

fn meta_error(message: impl Into<String>) -> ConsorsOfficeError {
    ConsorsOfficeError::CorruptedContainer(message.into())
}

fn parse_meta_bytes(data: &[u8]) -> Result<NoteObjectProps, ConsorsOfficeError> {
    if data.is_empty() {
        return Err(meta_error("각주 메타데이터가 비어 있습니다."));
    }
    if data.len() > MAX_NOTE_META_BYTES {
        return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
            "각주 메타데이터 크기({} 바이트)가 허용 상한({MAX_NOTE_META_BYTES} 바이트)을 초과했습니다.",
            data.len()
        )));
    }
    let meta: NoteMetaFile = serde_json::from_slice(data)
        .map_err(|err| meta_error(format!("각주 메타데이터 JSON 오류: {err}")))?;
    if meta.version > NOTE_META_VERSION {
        return Err(meta_error(format!(
            "지원하지 않는 각주 메타데이터 버전({})입니다.",
            meta.version
        )));
    }
    if meta.note_object_props.len() > MAX_NOTE_META_ENTRIES {
        return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
            "각주 개체 속성 수({})가 허용 상한({MAX_NOTE_META_ENTRIES})을 초과했습니다.",
            meta.note_object_props.len()
        )));
    }
    for (key, value) in &meta.note_object_props {
        if !value.is_object() {
            return Err(meta_error(format!(
                "각주 개체 속성 항목({key})이 JSON 객체가 아닙니다."
            )));
        }
    }
    Ok(meta.note_object_props)
}

fn serialize_meta(props: &NoteObjectProps) -> Result<Vec<u8>, ConsorsOfficeError> {
    if props.len() > MAX_NOTE_META_ENTRIES {
        return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
            "각주 개체 속성 수({})가 허용 상한({MAX_NOTE_META_ENTRIES})을 초과했습니다.",
            props.len()
        )));
    }
    let meta = NoteMetaFile {
        version: NOTE_META_VERSION,
        note_object_props: props.clone(),
    };
    let bytes = serde_json::to_vec(&meta).map_err(|err| {
        ConsorsOfficeError::CorruptedContainer(format!("각주 메타데이터 직렬화 오류: {err}"))
    })?;
    if bytes.len() > MAX_NOTE_META_BYTES {
        return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
            "각주 메타데이터 크기({} 바이트)가 허용 상한({MAX_NOTE_META_BYTES} 바이트)을 초과했습니다.",
            bytes.len()
        )));
    }
    Ok(bytes)
}

fn zip_policy() -> ZipSecurityPolicy {
    ZipSecurityPolicy {
        max_single_entry_uncompressed_bytes: MAX_HWP_ENTRY_BYTES as u64,
        max_total_uncompressed_bytes: MAX_HWP_TOTAL_UNCOMPRESSED_BYTES as u64,
        max_compression_ratio: f64::INFINITY,
        ..ZipSecurityPolicy::default()
    }
}

/// Reads note-object extended properties from raw HWP 5.0 / HWPX bytes.
///
/// Returns an empty map when the container carries no `EoNoteMeta` stream/part.
pub(crate) fn read_note_meta(bytes: &[u8]) -> Result<NoteObjectProps, ConsorsOfficeError> {
    if bytes.starts_with(&FormatDetector::ZIP_MAGIC) {
        let entries = ZipArchiveCodec::unpack(bytes, &zip_policy())?;
        let Some(entry) = entries
            .into_iter()
            .find(|entry| entry.path.eq_ignore_ascii_case(HWPX_NOTE_META_PART))
        else {
            return Ok(BTreeMap::new());
        };
        return parse_meta_bytes(&entry.data);
    }
    if bytes.starts_with(&FormatDetector::OLE2_MAGIC) {
        let streams = Ole2ContainerCodec::unpack(bytes)?;
        let Some(stream) = streams
            .into_iter()
            .find(|stream| stream.name.trim_start_matches('/') == HWP5_NOTE_META_STREAM)
        else {
            return Ok(BTreeMap::new());
        };
        return parse_meta_bytes(&stream.data);
    }
    Ok(BTreeMap::new())
}

/// Adds or replaces the `EoNoteMeta` OLE2 stream on exported HWP 5.0 bytes.
pub(crate) fn patch_hwp5_note_meta(
    bytes: &[u8],
    props: &NoteObjectProps,
) -> Result<Vec<u8>, ConsorsOfficeError> {
    if props.is_empty() {
        return Ok(bytes.to_vec());
    }
    let data = serialize_meta(props)?;
    let streams = Ole2ContainerCodec::unpack(bytes)?;
    let mut updated: Vec<(String, Vec<u8>)> = Vec::with_capacity(streams.len() + 1);
    let mut replaced = false;
    for stream in streams {
        if stream.name.trim_start_matches('/') == HWP5_NOTE_META_STREAM {
            updated.push((stream.name, data.clone()));
            replaced = true;
        } else {
            updated.push((stream.name, stream.data));
        }
    }
    if !replaced {
        updated.push((HWP5_NOTE_META_STREAM.to_string(), data));
    }
    Ole2ContainerCodec::pack(&updated)
}

/// Adds or replaces the `Contents/eo-note-meta.json` part on exported HWPX bytes.
pub(crate) fn patch_hwpx_note_meta(
    bytes: &[u8],
    props: &NoteObjectProps,
) -> Result<Vec<u8>, ConsorsOfficeError> {
    if props.is_empty() {
        return Ok(bytes.to_vec());
    }
    let data = serialize_meta(props)?;
    let entries = ZipArchiveCodec::unpack(bytes, &zip_policy())?;
    let mut mimetype: Option<(String, Vec<u8>)> = None;
    let mut ordered: Vec<(String, Vec<u8>)> = Vec::with_capacity(entries.len() + 1);
    let mut replaced = false;
    for entry in entries {
        if entry.path == "mimetype" {
            mimetype = Some((entry.path, entry.data));
            continue;
        }
        if entry.path.eq_ignore_ascii_case(HWPX_NOTE_META_PART) {
            ordered.push((HWPX_NOTE_META_PART.to_string(), data.clone()));
            replaced = true;
        } else {
            ordered.push((entry.path, entry.data));
        }
    }
    if !replaced {
        ordered.push((HWPX_NOTE_META_PART.to_string(), data));
    }
    if let Some(mt) = mimetype {
        ordered.insert(0, mt);
    }
    ZipArchiveCodec::pack_compressed(&ordered)
}

/// Encodes PNG bytes for a transformed picture. Returns `None` on encoder failure.
pub(crate) fn encode_png_bytes(image: &image::RgbaImage) -> Option<Vec<u8>> {
    let mut out = Vec::new();
    image
        .write_to(&mut Cursor::new(&mut out), image::ImageFormat::Png)
        .ok()?;
    Some(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn extended_patch_validates_ranges_and_enums() {
        let mut patch = Map::new();
        patch.insert("rotationAngle".to_string(), json!(45));
        patch.insert("cropLeft".to_string(), json!(100));
        patch.insert("effect".to_string(), json!("GrayScale"));
        patch.insert("horzRelTo".to_string(), json!("Paper"));
        patch.insert("horzOffset".to_string(), json!(-300));
        let out = collect_extended_patch("picture", &patch).unwrap();
        assert_eq!(out["rotationAngle"], 45);
        assert_eq!(out["effect"], "GrayScale");

        let mut bad = Map::new();
        bad.insert("rotationAngle".to_string(), json!(400));
        assert!(collect_extended_patch("picture", &bad).is_err());

        let mut bad_effect = Map::new();
        bad_effect.insert("effect".to_string(), json!("Sepia"));
        assert!(collect_extended_patch("picture", &bad_effect).is_err());

        let mut legacy_only = Map::new();
        legacy_only.insert("width".to_string(), json!(3000));
        assert!(collect_extended_patch("picture", &legacy_only)
            .unwrap()
            .is_empty());
    }

    #[test]
    fn note_props_key_is_stable() {
        assert_eq!(
            note_props_key("footnote", 1, 2, 3, 4, "picture", 5),
            "footnote:1:2:3:4:picture:5"
        );
    }
}
