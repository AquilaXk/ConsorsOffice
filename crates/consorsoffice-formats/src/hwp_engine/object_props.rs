//! Extended picture/shape/textbox property schema stored in session metadata.
//!
//! The legacy `hwp2x` 0.5.8 `PictureObject`/`ShapeObject`/`TextBoxObject` models only expose
//! size, wrap, offset, stroke and solid fill. Every other control in the HWP picture/shape
//! properties dialog (rotation, flip, crop, padding, pattern/gradient fill, picture effects,
//! glow/reflection/soft-edge/shadow, caption details, line styles, text-box margins, corner
//! radius, ...) is validated here and persisted in [`HwpSessionMeta::object_props`].
//! Unknown keys are ignored so older bridges that send extra fields keep working.

use std::collections::{BTreeMap, HashMap};

use hwp2x::model::{Document, InlineControl};
use serde_json::{Map, Value};

use crate::ConsorsOfficeError;

const MAX_HWP_UNIT: i64 = 1_000_000_000;
const MAX_SIGNED_HWP_UNIT: i64 = 1_000_000_000;

/// Extended keys accepted for pictures (beyond legacy width/height/treatAsChar/textWrap/description).
pub const PICTURE_EXT_KEYS: &[&str] = &[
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

/// Extended keys accepted for shapes and text boxes.
pub const SHAPE_EXT_KEYS: &[&str] = &[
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
    if raw.chars().count() > 10_000 {
        return Err(invalid(key, "값이 허용 길이를 초과했습니다."));
    }
    if raw
        .chars()
        .any(|c| c != '\n' && c != '\r' && c.is_control())
    {
        return Err(invalid(key, "값에 제어 문자를 넣을 수 없습니다."));
    }
    Ok(Value::from(raw))
}

fn validate_ext_value(key: &str, value: &Value) -> Result<Option<Value>, ConsorsOfficeError> {
    let validated = match key {
        "sizeProtect"
        | "restrictInPage"
        | "allowOverlap"
        | "horzFlip"
        | "vertFlip"
        | "hasCaption"
        | "captionIncludeMargin"
        | "reflectionEnabled"
        | "glowEnabled"
        | "softEdgeEnabled" => expect_bool(key, value)?,
        "vertRelTo" => expect_enum(key, value, &["Paper", "Page", "Para"])?,
        "horzRelTo" => expect_enum(key, value, &["Paper", "Page", "Column", "Para"])?,
        "horzAlign" => expect_enum(key, value, &["Left", "Center", "Right", "Outside"])?,
        "vertAlign" => expect_enum(key, value, &["Top", "Center", "Bottom"])?,
        "tbVerticalAlign" => expect_enum(key, value, &["Top", "Center", "Bottom"])?,
        "captionDirection" => expect_enum(key, value, &["Left", "Right", "Top", "Bottom"])?,
        "captionVertAlign" => expect_enum(key, value, &["Top", "Center", "Bottom"])?,
        "effect" => expect_enum(
            key,
            value,
            &["RealPic", "GrayScale", "BlackWhite", "Pattern8x8"],
        )?,
        "fillType" => expect_enum(key, value, &["none", "solid", "gradient"])?,
        "description" => expect_text(key, value)?,
        "width" | "height" | "cropLeft" | "cropTop" | "cropRight" | "cropBottom"
        | "paddingLeft" | "paddingTop" | "paddingRight" | "paddingBottom" | "borderWidth"
        | "captionWidth" | "captionSpacing" | "captionMaxWidth" | "originalWidth"
        | "originalHeight" | "roundRate" => expect_int(key, value, 0, MAX_HWP_UNIT)?,
        "vertOffset" | "horzOffset" | "outerMarginLeft" | "outerMarginTop" | "outerMarginRight"
        | "outerMarginBottom" | "shadowOffsetX" | "shadowOffsetY" | "gradientAngle" => {
            expect_int(key, value, -MAX_SIGNED_HWP_UNIT, MAX_SIGNED_HWP_UNIT)?
        }
        "rotationAngle" => expect_int(key, value, -360, 360)?,
        "brightness" | "contrast" => expect_int(key, value, -100, 100)?,
        "transparency" | "shadowTransparency" | "glowTransparency" | "reflectionSize"
        | "reflectionDistance" | "glowSize" | "gradientCenterX" | "gradientCenterY"
        | "gradientBlur" => expect_int(key, value, 0, 100)?,
        "softEdgeSize" => expect_int(key, value, 0, 100)?,
        "fillAlpha" => expect_int(key, value, 0, 255)?,
        "fillPatType" => expect_int(key, value, -1, 5)?,
        "gradientType" => expect_int(key, value, 1, 7)?,
        "shadowType" => expect_int(key, value, 0, 9)?,
        "lineType" => expect_int(key, value, 0, 17)?,
        "lineEndShape" | "borderOutlineStyle" => expect_int(key, value, 0, 1)?,
        "arrowStart" | "arrowEnd" => expect_int(key, value, 0, 6)?,
        "arrowStartSize" | "arrowEndSize" => expect_int(key, value, 0, 8)?,
        "borderAttr" => expect_int(key, value, 0, u32::MAX as i64)?,
        "borderColor" | "shadowColor" | "glowColor" | "fillBgColor" | "fillPatColor"
        | "gradientStartColor" | "gradientEndColor" => expect_int(key, value, 0, u32::MAX as i64)?,
        "tbMarginLeft" | "tbMarginRight" | "tbMarginTop" | "tbMarginBottom" => {
            expect_int(key, value, 0, MAX_HWP_UNIT)?
        }
        _ => return Ok(None),
    };
    Ok(Some(validated))
}

/// Validates `patch` and merges every recognized extended key into `ext`.
///
/// Legacy keys are applied by the caller to the `hwp2x` object model. Keys not listed in
/// `allowed` are ignored (same permissive contract as the previous setter).
pub fn merge_ext_patch(
    ext: &mut BTreeMap<String, Value>,
    patch: &Value,
    allowed: &[&str],
) -> Result<(), ConsorsOfficeError> {
    let Some(map) = patch.as_object() else {
        return Err(ConsorsOfficeError::InvalidArgument(
            "개체 속성 값은 JSON 객체여야 합니다.".to_string(),
        ));
    };
    for (key, value) in map {
        if !allowed.contains(&key.as_str()) {
            continue;
        }
        if let Some(validated) = validate_ext_value(key, value)? {
            ext.insert(key.clone(), validated);
        }
    }
    Ok(())
}

/// Overlays stored extended properties onto a base JSON property object.
pub fn overlay_ext(map: &mut Map<String, Value>, ext: Option<&Value>) {
    let Some(ext_map) = ext.and_then(Value::as_object) else {
        return;
    };
    for (key, value) in ext_map {
        map.insert(key.clone(), value.clone());
    }
}

/// Stable object identity fingerprint used in metadata keys.
///
/// Only attributes that survive property patching and container round-trips participate:
/// pictures use their binary item id, shapes use their geometry kind and points, text boxes
/// use their border/fill id. Size, offsets, wrap mode, stroke and fill are intentionally
/// excluded because `setPictureProperties`/`setShapeProperties` mutate them.
fn object_fingerprint(control: &InlineControl) -> Option<(&'static str, String)> {
    match control {
        InlineControl::Picture(pic) => Some(("picture", format!("p{}", pic.bin_item_id))),
        InlineControl::Shape(shape) => {
            let mut points = String::new();
            for (x, y) in &shape.points {
                points.push_str(&format!("{}:{},", x.raw(), y.raw()));
            }
            Some(("shape", format!("s{:?}|{points}", shape.kind)))
        }
        InlineControl::TextBox(tb) => {
            let text = tb
                .paragraphs
                .iter()
                .map(hwp2x::model::Paragraph::plain_text)
                .collect::<Vec<_>>()
                .join("\n");
            Some((
                "textbox",
                format!("t{}|{}", tb.paragraphs.len(), fingerprint_digest(&text)),
            ))
        }
        _ => None,
    }
}

fn fingerprint_digest(fingerprint: &str) -> String {
    // FNV-1a 64-bit keeps the key compact and deterministic across runs and platforms.
    let mut hash = 0xcbf2_9ce4_8422_2325u64;
    for byte in fingerprint.as_bytes() {
        hash ^= u64::from(*byte);
        hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
    }
    format!("{hash:016x}")
}

fn stable_key_from_fingerprint(
    section: usize,
    kind: &str,
    digest: &str,
    occurrence: usize,
) -> String {
    format!("obj:v2:{section}:{kind}:{digest}:{occurrence}")
}

/// Computes the stable metadata key for the `ordinal`-th control of `kind` in `(section, para)`.
///
/// The key is independent of the paragraph index so inserting or deleting preceding
/// paragraphs keeps extended properties attached to the same object.
pub(crate) fn stable_object_key(
    doc: &Document,
    section: usize,
    para: usize,
    kind: &str,
    ordinal: usize,
) -> Option<String> {
    let target = doc.sections.get(section)?.paragraphs.get(para)?;
    target
        .runs
        .iter()
        .filter_map(|run| run.control.as_ref())
        .filter(|control| object_fingerprint(control).is_some_and(|(k, _)| k == kind))
        .nth(ordinal)?;

    let mut occurrences: HashMap<String, usize> = HashMap::new();
    for (pi, paragraph) in doc.sections.get(section)?.paragraphs.iter().enumerate() {
        let mut ord = 0usize;
        for run in &paragraph.runs {
            let Some(control) = run.control.as_ref() else {
                continue;
            };
            let Some((ctrl_kind, fp)) = object_fingerprint(control) else {
                continue;
            };
            if ctrl_kind != kind {
                continue;
            }
            let digest = fingerprint_digest(&fp);
            let seen = *occurrences.entry(digest.clone()).or_insert(0);
            if pi == para && ord == ordinal {
                return Some(stable_key_from_fingerprint(section, kind, &digest, seen));
            }
            *occurrences.entry(digest).or_insert(0) = seen + 1;
            ord += 1;
        }
    }
    None
}

/// Looks up extended properties for a control using its stable object key.
pub(crate) fn lookup_object_ext<'a>(
    props: &'a BTreeMap<String, Value>,
    doc: &Document,
    section: usize,
    para: usize,
    kind: &str,
    ordinal: usize,
) -> Option<&'a Value> {
    if props.is_empty() {
        return None;
    }
    let key = stable_object_key(doc, section, para, kind, ordinal)?;
    props.get(&key)
}

fn parse_legacy_key(key: &str) -> Option<(usize, usize, &str, usize)> {
    let rest = key.strip_prefix("body:")?;
    let mut parts = rest.split(':');
    let section = parts.next()?.parse().ok()?;
    let para = parts.next()?.parse().ok()?;
    let kind = parts.next()?;
    let ordinal = parts.next()?.parse().ok()?;
    if parts.next().is_some() {
        return None;
    }
    Some((section, para, kind, ordinal))
}

/// Rewrites legacy `body:sec:para:kind:ordinal` keys into stable object keys.
///
/// Call this once when session metadata is loaded, before any edit can shift paragraph
/// indices. Unresolvable legacy entries (objects no longer present) are dropped.
pub(crate) fn migrate_legacy_object_props(doc: &Document, props: &mut BTreeMap<String, Value>) {
    let legacy: Vec<(String, usize, usize, String, usize, Value)> = props
        .iter()
        .filter_map(|(key, value)| {
            let (section, para, kind, ordinal) = parse_legacy_key(key)?;
            Some((
                key.clone(),
                section,
                para,
                kind.to_string(),
                ordinal,
                value.clone(),
            ))
        })
        .collect();
    if legacy.is_empty() {
        return;
    }
    for (old_key, section, para, kind, ordinal, value) in legacy {
        props.remove(&old_key);
        let Some(new_key) = stable_object_key(doc, section, para, &kind, ordinal) else {
            continue;
        };
        props.entry(new_key).or_insert(value);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use hwp2x::model::{Paragraph, PictureObject, Run, ShapeKind, ShapeObject, TextWrapMode};
    use hwp2x::{ColorRef, Document, HwpUnit};
    use serde_json::json;

    fn picture(bin_item_id: u16) -> PictureObject {
        PictureObject {
            bin_item_id,
            width: HwpUnit::from_mm(40.0),
            height: HwpUnit::from_mm(30.0),
            treat_as_char: true,
            wrap_mode: TextWrapMode::Square,
            alt_text: String::new(),
        }
    }

    #[test]
    fn stable_key_survives_paragraph_insertion_and_deletion() {
        let mut doc = Document::new_blank();
        doc.sections[0].paragraphs = vec![
            Paragraph::from_text("first"),
            Paragraph {
                runs: vec![Run::control(0, InlineControl::Picture(picture(7)))],
                ..Paragraph::default()
            },
        ];
        let key = stable_object_key(&doc, 0, 1, "picture", 0).expect("key");
        assert!(key.starts_with("obj:v2:0:picture:"));
        assert!(!key.contains(":para:"));
        doc.sections[0]
            .paragraphs
            .insert(0, Paragraph::from_text("inserted before"));
        assert_eq!(
            stable_object_key(&doc, 0, 2, "picture", 0).as_deref(),
            Some(key.as_str())
        );
        doc.sections[0].paragraphs.remove(0);
        assert_eq!(
            stable_object_key(&doc, 0, 1, "picture", 0).as_deref(),
            Some(key.as_str())
        );
    }

    #[test]
    fn stable_key_ignores_property_mutable_attributes_and_disambiguates_occurrences() {
        let mut doc = Document::new_blank();
        let mut shape_a = ShapeObject {
            kind: ShapeKind::Rectangle,
            ..ShapeObject::default()
        };
        let mut shape_b = ShapeObject {
            kind: ShapeKind::Rectangle,
            fill_color: Some(ColorRef::WHITE),
            ..ShapeObject::default()
        };
        doc.sections[0].paragraphs[0].runs = vec![
            Run::control(0, InlineControl::Shape(Box::new(shape_a.clone()))),
            Run::control(0, InlineControl::Shape(Box::new(shape_b.clone()))),
        ];
        let key_a = stable_object_key(&doc, 0, 0, "shape", 0).expect("shape a");
        let key_b = stable_object_key(&doc, 0, 0, "shape", 1).expect("shape b");
        assert_ne!(key_a, key_b);
        shape_a.width = HwpUnit::from_mm(80.0);
        shape_b.stroke_width = HwpUnit::from_mm(1.0);
        doc.sections[0].paragraphs[0].runs = vec![
            Run::control(0, InlineControl::Shape(Box::new(shape_a))),
            Run::control(0, InlineControl::Shape(Box::new(shape_b))),
        ];
        assert_eq!(
            stable_object_key(&doc, 0, 0, "shape", 0).as_deref(),
            Some(key_a.as_str())
        );
        assert_eq!(
            stable_object_key(&doc, 0, 0, "shape", 1).as_deref(),
            Some(key_b.as_str())
        );
    }

    #[test]
    fn legacy_body_keys_migrate_to_stable_keys() {
        let mut doc = Document::new_blank();
        doc.sections[0].paragraphs = vec![
            Paragraph::from_text("intro"),
            Paragraph {
                runs: vec![Run::control(0, InlineControl::Picture(picture(3)))],
                ..Paragraph::default()
            },
        ];
        let mut props = BTreeMap::new();
        props.insert(
            "body:0:1:picture:0".to_string(),
            json!({ "rotationAngle": 30 }),
        );
        props.insert("unrelated".to_string(), json!({}));
        migrate_legacy_object_props(&doc, &mut props);
        assert!(!props.contains_key("body:0:1:picture:0"));
        assert!(props.contains_key("unrelated"));
        let key = stable_object_key(&doc, 0, 1, "picture", 0).expect("stable key");
        assert_eq!(props[&key], json!({ "rotationAngle": 30 }));
        doc.sections[0]
            .paragraphs
            .insert(0, Paragraph::from_text("inserted"));
        assert_eq!(
            lookup_object_ext(&props, &doc, 0, 2, "picture", 0),
            Some(&json!({ "rotationAngle": 30 }))
        );
    }

    #[test]
    fn merge_ext_patch_validates_and_ignores_unknown_keys() {
        let mut ext = BTreeMap::new();
        merge_ext_patch(
            &mut ext,
            &json!({
                "rotationAngle": 45,
                "horzFlip": true,
                "fillPatType": 3,
                "shadowType": 8,
                "captionDirection": "Bottom",
                "effect": "Original",
                "unknownKey": 1
            }),
            PICTURE_EXT_KEYS,
        )
        .expect("valid patch");
        assert_eq!(ext["rotationAngle"], json!(45));
        assert_eq!(ext["effect"], json!("RealPic"));
        assert!(!ext.contains_key("unknownKey"));
        assert!(
            merge_ext_patch(&mut ext, &json!({ "rotationAngle": 999 }), PICTURE_EXT_KEYS).is_err()
        );
        assert!(
            merge_ext_patch(&mut ext, &json!({ "horzFlip": "yes" }), PICTURE_EXT_KEYS).is_err()
        );
    }
}
