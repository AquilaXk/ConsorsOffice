//! Extended picture/shape/textbox property schema stored in session metadata.
//!
//! The legacy `hwp2x` 0.5.8 `PictureObject`/`ShapeObject`/`TextBoxObject` models only expose
//! size, wrap, offset, stroke and solid fill. Every other control in the HWP picture/shape
//! properties dialog (rotation, flip, crop, padding, pattern/gradient fill, picture effects,
//! glow/reflection/soft-edge/shadow, caption details, line styles, text-box margins, corner
//! radius, ...) is validated here and persisted in [`HwpSessionMeta::object_props`].
//! Unknown keys are ignored so older bridges that send extra fields keep working.

use std::collections::BTreeMap;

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

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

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
