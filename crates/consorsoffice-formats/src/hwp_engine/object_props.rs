//! Extended picture/shape/textbox property schema stored in session metadata.
//!
//! The legacy `hwp2x` 0.5.8 `PictureObject`/`ShapeObject`/`TextBoxObject` models only expose
//! size, wrap, offset, stroke and solid fill. Every other control in the HWP picture/shape
//! properties dialog (rotation, flip, crop, padding, pattern/gradient fill, picture effects,
//! glow/reflection/soft-edge/shadow, caption details, line styles, text-box margins, corner
//! radius, ...) is validated here and persisted in [`HwpSessionMeta::object_props`].
//! Unknown keys are ignored so older bridges that send extra fields keep working.

use std::collections::{BTreeMap, HashMap};

use crate::hwp_engine::rhwp_compat::model::{Document, InlineControl, Paragraph};
use serde_json::{Map, Value};

use super::session::HwpCellPathStep;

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
    "captionText",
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
    "captionText",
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

/// Native picture keys accepted for EMF controls, which have no wrap/alt-text fields in the
/// public `hwp2x` model. They are stored in the session metadata so the dialog round-trips.
pub(crate) const EMF_COMPAT_EXT_KEYS: &[&str] = &["description", "treatAsChar", "textWrap"];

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
        | "softEdgeEnabled"
        | "treatAsChar" => expect_bool(key, value)?,
        "textWrap" => expect_enum(
            key,
            value,
            &[
                "Square",
                "Tight",
                "Through",
                "TopAndBottom",
                "BehindText",
                "InFrontOfText",
            ],
        )?,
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
        "description" | "captionText" => expect_text(key, value)?,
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
fn textbox_geometry_fingerprint(
    tb: &crate::hwp_engine::rhwp_compat::model::TextBoxObject,
) -> String {
    // Text boxes have no model id; size, character-flow flag and wrap mode survive text edits
    // and are re-keyed by the property setter when the dialog changes them. Paragraph content
    // is intentionally excluded so editing the text keeps extended properties attached.
    format!(
        "g{}:{}:{}:{:?}",
        tb.width.raw(),
        tb.height.raw(),
        u8::from(tb.treat_as_char),
        tb.wrap_mode
    )
}

fn object_fingerprint(control: &InlineControl) -> Option<(&'static str, String)> {
    match control {
        InlineControl::Picture(pic) => Some(("picture", format!("p{}", pic.bin_item_id))),
        InlineControl::Emf(emf) => Some(("picture", format!("p{}", emf.bin_item_id))),
        InlineControl::Shape(shape) => {
            let mut points = String::new();
            for (x, y) in &shape.points {
                points.push_str(&format!("{}:{},", x.raw(), y.raw()));
            }
            Some(("shape", format!("s{:?}|{points}", shape.kind)))
        }
        InlineControl::TextBox(tb) => Some(("textbox", textbox_geometry_fingerprint(tb))),
        _ => None,
    }
}

/// Legacy PD-1203 textbox fingerprint (paragraph count + content hash), used only to migrate or
/// read stored `obj:v2:...:textbox:...` entries written before PD-1204.
fn legacy_textbox_fingerprint(tb: &crate::hwp_engine::rhwp_compat::model::TextBoxObject) -> String {
    let text = tb
        .paragraphs
        .iter()
        .map(crate::hwp_engine::rhwp_compat::model::Paragraph::plain_text)
        .collect::<Vec<_>>()
        .join("\n");
    format!("t{}|{}", tb.paragraphs.len(), fingerprint_digest(&text))
}

fn legacy_object_fingerprint(control: &InlineControl) -> Option<(&'static str, String)> {
    match control {
        InlineControl::TextBox(tb) => Some(("textbox", legacy_textbox_fingerprint(tb))),
        _ => object_fingerprint(control),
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
    let version = if kind == "textbox" { "v3" } else { "v2" };
    format!("obj:{version}:{section}:{kind}:{digest}:{occurrence}")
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

/// Computes the legacy PD-1203 `obj:v2:...:textbox:...` key for one textbox.
fn legacy_textbox_key(
    doc: &Document,
    section: usize,
    para: usize,
    ordinal: usize,
) -> Option<String> {
    let target = doc.sections.get(section)?.paragraphs.get(para)?;
    target
        .runs
        .iter()
        .filter_map(|run| run.control.as_ref())
        .filter(|control| matches!(control, InlineControl::TextBox(_)))
        .nth(ordinal)?;
    let mut occurrences: HashMap<String, usize> = HashMap::new();
    for (pi, paragraph) in doc.sections.get(section)?.paragraphs.iter().enumerate() {
        let mut ord = 0usize;
        for run in &paragraph.runs {
            let Some(control) = run.control.as_ref() else {
                continue;
            };
            let Some((ctrl_kind, fp)) = legacy_object_fingerprint(control) else {
                continue;
            };
            if ctrl_kind != "textbox" {
                continue;
            }
            let digest = fingerprint_digest(&fp);
            let seen = *occurrences.entry(digest.clone()).or_insert(0);
            if pi == para && ord == ordinal {
                return Some(format!("obj:v2:{section}:textbox:{digest}:{seen}"));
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
    if let Some(value) = props.get(&key) {
        return Some(value);
    }
    if kind == "textbox" {
        let legacy = legacy_textbox_key(doc, section, para, ordinal)?;
        return props.get(&legacy);
    }
    None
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
    for (old_key, section, para, kind, ordinal, value) in legacy {
        props.remove(&old_key);
        let Some(new_key) = stable_object_key(doc, section, para, &kind, ordinal) else {
            continue;
        };
        props.entry(new_key).or_insert(value);
    }
    migrate_legacy_textbox_keys(doc, props);
}

/// Moves stored PD-1203 content-hash textbox keys (`obj:v2:...:textbox:...`) to the content-
/// independent PD-1204 geometry keys (`obj:v3:...:textbox:...`). Entries whose content no longer
/// matches any textbox are dropped (they were already unreachable under the legacy key).
fn migrate_legacy_textbox_keys(doc: &Document, props: &mut BTreeMap<String, Value>) {
    let legacy_keys: Vec<String> = props
        .keys()
        .filter(|key| {
            key.starts_with("obj:v2:")
                && key.split(':').nth(3).is_some_and(|kind| kind == "textbox")
        })
        .cloned()
        .collect();
    if legacy_keys.is_empty() {
        return;
    }
    let mut mapping: HashMap<String, String> = HashMap::new();
    for (section_idx, section) in doc.sections.iter().enumerate() {
        let mut occurrences: HashMap<String, usize> = HashMap::new();
        for (para_idx, paragraph) in section.paragraphs.iter().enumerate() {
            let mut ord = 0usize;
            for run in &paragraph.runs {
                let Some(control) = run.control.as_ref() else {
                    continue;
                };
                if !matches!(control, InlineControl::TextBox(_)) {
                    continue;
                }
                let Some((_, legacy_fp)) = legacy_object_fingerprint(control) else {
                    continue;
                };
                let legacy_digest = fingerprint_digest(&legacy_fp);
                let legacy_seen = *occurrences.entry(legacy_digest.clone()).or_insert(0);
                let legacy_key =
                    format!("obj:v2:{section_idx}:textbox:{legacy_digest}:{legacy_seen}");
                *occurrences.entry(legacy_digest).or_insert(0) = legacy_seen + 1;
                if let Some(new_key) = stable_object_key(doc, section_idx, para_idx, "textbox", ord)
                {
                    mapping.insert(legacy_key, new_key);
                }
                ord += 1;
            }
        }
    }
    for old_key in legacy_keys {
        let Some(value) = props.remove(&old_key) else {
            continue;
        };
        if let Some(new_key) = mapping.get(&old_key) {
            props.entry(new_key.clone()).or_insert(value);
        }
    }
}

/// Header/footer sub-list selector.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HeaderFooterKind {
    Header,
    Footer,
}

impl HeaderFooterKind {
    pub fn parse(raw: &str) -> Result<Self, ConsorsOfficeError> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "header" | "head" => Ok(Self::Header),
            "footer" | "foot" => Ok(Self::Footer),
            other => Err(ConsorsOfficeError::InvalidArgument(format!(
                "머리말/꼬리말 구분({other})이 올바르지 않습니다."
            ))),
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Header => "header",
            Self::Footer => "footer",
        }
    }
}

fn textbox_like_paragraph(
    paragraph: &Paragraph,
    ordinal: usize,
    para_index: usize,
) -> Option<&Paragraph> {
    paragraph
        .runs
        .iter()
        .filter_map(|run| match run.control.as_ref() {
            Some(InlineControl::TextBox(tb)) => Some(tb.paragraphs.as_slice()),
            Some(InlineControl::Shape(shape)) => Some(shape.paragraphs.as_slice()),
            _ => None,
        })
        .nth(ordinal)?
        .get(para_index)
}

fn textbox_like_paragraph_mut(
    paragraph: &mut Paragraph,
    ordinal: usize,
    para_index: usize,
) -> Option<&mut Paragraph> {
    paragraph
        .runs
        .iter_mut()
        .filter_map(|run| match run.control.as_mut() {
            Some(InlineControl::TextBox(tb)) => Some(tb.paragraphs.as_mut_slice()),
            Some(InlineControl::Shape(shape)) => Some(shape.paragraphs.as_mut_slice()),
            _ => None,
        })
        .nth(ordinal)?
        .get_mut(para_index)
}

fn descend_cell_step<'a>(
    paragraph: &'a Paragraph,
    step: &HwpCellPathStep,
) -> Result<&'a Paragraph, ConsorsOfficeError> {
    if let Some(table) = paragraph.tables().nth(step.control_index) {
        let cols = usize::from(table.col_count.max(1));
        let row = step.cell_index / cols;
        let col = step.cell_index % cols;
        if let Some(cell) = table.cell(row, col) {
            return cell.paragraphs.get(step.para_index).ok_or_else(|| {
                ConsorsOfficeError::InvalidArgument(format!(
                    "셀 문단({})을 찾을 수 없습니다.",
                    step.para_index
                ))
            });
        }
        if step.cell_index != 0 {
            return Err(ConsorsOfficeError::InvalidArgument(format!(
                "표 셀({:?}:{})을 찾을 수 없습니다.",
                step, step.cell_index
            )));
        }
    } else if step.cell_index != 0 {
        return Err(ConsorsOfficeError::InvalidArgument(format!(
            "표 컨트롤({})을 찾을 수 없습니다.",
            step.control_index
        )));
    }
    textbox_like_paragraph(paragraph, step.control_index, step.para_index).ok_or_else(|| {
        ConsorsOfficeError::InvalidArgument(format!(
            "셀 문단({}:{})을 찾을 수 없습니다.",
            step.control_index, step.para_index
        ))
    })
}

/// Resolves a nested table-cell or text-box path from a root paragraph.
pub(crate) fn resolve_cell_path<'a>(
    doc: &'a Document,
    section: usize,
    para: usize,
    path: &[HwpCellPathStep],
) -> Result<&'a Paragraph, ConsorsOfficeError> {
    if path.len() > 16 {
        return Err(ConsorsOfficeError::ResourceBudgetExceeded(
            "셀 주소 깊이가 한도를 초과했습니다.".to_string(),
        ));
    }
    let mut current = doc
        .sections
        .get(section)
        .and_then(|sec| sec.paragraphs.get(para))
        .ok_or_else(|| {
            ConsorsOfficeError::InvalidArgument("문단 위치를 찾을 수 없습니다.".to_string())
        })?;
    for step in path {
        current = descend_cell_step(current, step)?;
    }
    Ok(current)
}

fn descend_cell_step_mut<'a>(
    paragraph: &'a mut Paragraph,
    step: &HwpCellPathStep,
) -> Result<&'a mut Paragraph, ConsorsOfficeError> {
    let table_cols = paragraph
        .tables()
        .nth(step.control_index)
        .map(|table| usize::from(table.col_count.max(1)));
    if let Some(cols) = table_cols {
        let row = step.cell_index / cols;
        let col = step.cell_index % cols;
        let has_cell = paragraph
            .tables()
            .nth(step.control_index)
            .and_then(|table| table.cell(row, col))
            .is_some();
        if has_cell {
            let table = paragraph
                .tables_mut()
                .nth(step.control_index)
                .ok_or_else(|| {
                    ConsorsOfficeError::InvalidArgument(format!(
                        "표 컨트롤({})을 찾을 수 없습니다.",
                        step.control_index
                    ))
                })?;
            let cell = table.cell_mut(row, col).ok_or_else(|| {
                ConsorsOfficeError::InvalidArgument(format!(
                    "표 셀({row},{col})을 찾을 수 없습니다."
                ))
            })?;
            return cell.paragraphs.get_mut(step.para_index).ok_or_else(|| {
                ConsorsOfficeError::InvalidArgument(format!(
                    "셀 문단({})을 찾을 수 없습니다.",
                    step.para_index
                ))
            });
        }
        if step.cell_index != 0 {
            return Err(ConsorsOfficeError::InvalidArgument(format!(
                "표 셀({row},{col})을 찾을 수 없습니다."
            )));
        }
    } else if step.cell_index != 0 {
        return Err(ConsorsOfficeError::InvalidArgument(format!(
            "표 컨트롤({})을 찾을 수 없습니다.",
            step.control_index
        )));
    }
    textbox_like_paragraph_mut(paragraph, step.control_index, step.para_index).ok_or_else(|| {
        ConsorsOfficeError::InvalidArgument(format!(
            "셀 문단({}:{})을 찾을 수 없습니다.",
            step.control_index, step.para_index
        ))
    })
}

/// Resolves a nested path for mutation.
pub(crate) fn resolve_cell_path_mut<'a>(
    doc: &'a mut Document,
    section: usize,
    para: usize,
    path: &[HwpCellPathStep],
) -> Result<&'a mut Paragraph, ConsorsOfficeError> {
    if path.len() > 16 {
        return Err(ConsorsOfficeError::ResourceBudgetExceeded(
            "셀 주소 깊이가 한도를 초과했습니다.".to_string(),
        ));
    }
    let mut current = doc
        .sections
        .get_mut(section)
        .and_then(|sec| sec.paragraphs.get_mut(para))
        .ok_or_else(|| {
            ConsorsOfficeError::InvalidArgument("문단 위치를 찾을 수 없습니다.".to_string())
        })?;
    for step in path {
        current = descend_cell_step_mut(current, step)?;
    }
    Ok(current)
}

/// Resolves a header/footer inner paragraph.
pub(crate) fn resolve_header_footer_paragraph(
    doc: &Document,
    section: usize,
    kind: HeaderFooterKind,
    definition_index: usize,
    para: usize,
) -> Result<&Paragraph, ConsorsOfficeError> {
    let sec = doc.sections.get(section).ok_or_else(|| {
        ConsorsOfficeError::InvalidArgument(format!(
            "구역 인덱스({section})가 문서 범위를 벗어났습니다."
        ))
    })?;
    let list = match kind {
        HeaderFooterKind::Header => &sec.headers,
        HeaderFooterKind::Footer => &sec.footers,
    };
    let item = list.get(definition_index).ok_or_else(|| {
        ConsorsOfficeError::InvalidArgument(format!(
            "머리말/꼬리말({definition_index})을 찾을 수 없습니다."
        ))
    })?;
    item.paragraphs.get(para).ok_or_else(|| {
        ConsorsOfficeError::InvalidArgument(format!(
            "머리말/꼬리말 문단({para})을 찾을 수 없습니다."
        ))
    })
}

pub(crate) fn resolve_header_footer_paragraph_mut(
    doc: &mut Document,
    section: usize,
    kind: HeaderFooterKind,
    definition_index: usize,
    para: usize,
) -> Result<&mut Paragraph, ConsorsOfficeError> {
    let sec = doc.sections.get_mut(section).ok_or_else(|| {
        ConsorsOfficeError::InvalidArgument(format!(
            "구역 인덱스({section})가 문서 범위를 벗어났습니다."
        ))
    })?;
    let list = match kind {
        HeaderFooterKind::Header => &mut sec.headers,
        HeaderFooterKind::Footer => &mut sec.footers,
    };
    let item = list.get_mut(definition_index).ok_or_else(|| {
        ConsorsOfficeError::InvalidArgument(format!(
            "머리말/꼬리말({definition_index})을 찾을 수 없습니다."
        ))
    })?;
    item.paragraphs.get_mut(para).ok_or_else(|| {
        ConsorsOfficeError::InvalidArgument(format!(
            "머리말/꼬리말 문단({para})을 찾을 수 없습니다."
        ))
    })
}

/// Assigns stable metadata keys to nested objects in document order.
///
/// Body-level objects keep the original `obj:v2:{section}:...` keys. Objects nested inside
/// tables/text boxes use a separate `cell` namespace and header/footer descendants use `hf`,
/// so inserting or deleting preceding body paragraphs does not move their metadata.
pub(crate) struct NestedObjectKeyState {
    section: usize,
    scope: &'static str,
    counts: HashMap<(&'static str, String), usize>,
}

impl NestedObjectKeyState {
    pub(crate) fn for_cell(section: usize) -> Self {
        Self {
            section,
            scope: "cell",
            counts: HashMap::new(),
        }
    }

    pub(crate) fn for_header_footer(section: usize) -> Self {
        Self {
            section,
            scope: "hf",
            counts: HashMap::new(),
        }
    }

    pub(crate) fn next_key(&mut self, control: &InlineControl) -> Option<String> {
        let (kind, fingerprint) = object_fingerprint(control)?;
        let digest = fingerprint_digest(&fingerprint);
        let count = self.counts.entry((kind, digest.clone())).or_insert(0);
        let key = format!(
            "obj:v2:{}:{}:{}:{}:{}",
            self.scope, self.section, kind, digest, *count
        );
        *count += 1;
        Some(key)
    }
}

struct KeyScanner<'a> {
    state: NestedObjectKeyState,
    target_paragraph: *const Paragraph,
    target_kind: &'static str,
    target_ordinal: usize,
    found: Option<String>,
    _marker: std::marker::PhantomData<&'a Paragraph>,
}

impl<'a> KeyScanner<'a> {
    fn new(
        state: NestedObjectKeyState,
        target_paragraph: &'a Paragraph,
        target_kind: &'static str,
        target_ordinal: usize,
    ) -> Self {
        Self {
            state,
            target_paragraph: target_paragraph as *const Paragraph,
            target_kind,
            target_ordinal,
            found: None,
            _marker: std::marker::PhantomData,
        }
    }

    fn visit_paragraph(&mut self, paragraph: &'a Paragraph) {
        if self.found.is_some() {
            return;
        }
        let mut ordinals: HashMap<&'static str, usize> = HashMap::new();
        for run in &paragraph.runs {
            let Some(control) = run.control.as_ref() else {
                continue;
            };
            if let Some((kind, _)) = object_fingerprint(control) {
                let entry = ordinals.entry(kind).or_insert(0);
                let ordinal = *entry;
                *entry += 1;
                let key = self.state.next_key(control);
                if std::ptr::eq(paragraph, self.target_paragraph)
                    && kind == self.target_kind
                    && ordinal == self.target_ordinal
                {
                    self.found = key;
                    return;
                }
            }
            match control {
                InlineControl::Table(table) => {
                    for row in &table.rows {
                        for cell in &row.cells {
                            for child in &cell.paragraphs {
                                self.visit_paragraph(child);
                                if self.found.is_some() {
                                    return;
                                }
                            }
                        }
                    }
                }
                InlineControl::TextBox(tb) => {
                    for child in &tb.paragraphs {
                        self.visit_paragraph(child);
                        if self.found.is_some() {
                            return;
                        }
                    }
                }
                InlineControl::Shape(shape) => {
                    for child in &shape.paragraphs {
                        self.visit_paragraph(child);
                        if self.found.is_some() {
                            return;
                        }
                    }
                }
                _ => {}
            }
        }
    }
}

/// Key for an object inside a table cell or text box of a body section.
pub(crate) fn nested_cell_object_key(
    doc: &Document,
    section: usize,
    target: &Paragraph,
    obj_kind: &'static str,
    ordinal: usize,
) -> Option<String> {
    let mut scanner = KeyScanner::new(
        NestedObjectKeyState::for_cell(section),
        target,
        obj_kind,
        ordinal,
    );
    let sec = doc.sections.get(section)?;
    for paragraph in &sec.paragraphs {
        for run in &paragraph.runs {
            let Some(control) = run.control.as_ref() else {
                continue;
            };
            match control {
                InlineControl::Table(table) => {
                    for row in &table.rows {
                        for cell in &row.cells {
                            for child in &cell.paragraphs {
                                scanner.visit_paragraph(child);
                                if scanner.found.is_some() {
                                    return scanner.found;
                                }
                            }
                        }
                    }
                }
                InlineControl::TextBox(tb) => {
                    for child in &tb.paragraphs {
                        scanner.visit_paragraph(child);
                        if scanner.found.is_some() {
                            return scanner.found;
                        }
                    }
                }
                InlineControl::Shape(shape) => {
                    for child in &shape.paragraphs {
                        scanner.visit_paragraph(child);
                        if scanner.found.is_some() {
                            return scanner.found;
                        }
                    }
                }
                _ => {}
            }
        }
    }
    scanner.found
}

/// Key for an object inside a header/footer paragraph or nested container.
pub(crate) fn nested_header_footer_object_key(
    doc: &Document,
    section: usize,
    target: &Paragraph,
    obj_kind: &'static str,
    ordinal: usize,
) -> Option<String> {
    let mut scanner = KeyScanner::new(
        NestedObjectKeyState::for_header_footer(section),
        target,
        obj_kind,
        ordinal,
    );
    let sec = doc.sections.get(section)?;
    for item in sec.headers.iter().chain(sec.footers.iter()) {
        for paragraph in &item.paragraphs {
            scanner.visit_paragraph(paragraph);
            if scanner.found.is_some() {
                return scanner.found;
            }
        }
    }
    scanner.found
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::hwp_engine::rhwp_compat::model::{
        Paragraph, PictureObject, Run, ShapeKind, ShapeObject, TextWrapMode,
    };
    use crate::hwp_engine::rhwp_compat::{ColorRef, Document, HwpUnit};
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
    fn textbox_key_survives_content_edit_and_migrates_legacy_v2_key() {
        use crate::hwp_engine::rhwp_compat::model::TextBoxObject;
        let mut doc = Document::new_blank();
        let mut tb = TextBoxObject {
            width: HwpUnit::from_mm(50.0),
            height: HwpUnit::from_mm(20.0),
            border_fill_id: 0,
            treat_as_char: true,
            wrap_mode: TextWrapMode::TopAndBottom,
            paragraphs: vec![Paragraph::from_text("글상자")],
        };
        doc.sections[0].paragraphs[0].runs = vec![Run::control(
            0,
            InlineControl::TextBox(Box::new(tb.clone())),
        )];
        let key = stable_object_key(&doc, 0, 0, "textbox", 0).expect("textbox key");
        assert!(key.starts_with("obj:v3:0:textbox:"));
        let legacy_key = legacy_textbox_key(&doc, 0, 0, 0).expect("legacy key");
        assert!(legacy_key.starts_with("obj:v2:0:textbox:"));
        let mut props = BTreeMap::new();
        props.insert(key.clone(), json!({ "tbMarginLeft": 900 }));
        tb.paragraphs = vec![Paragraph::from_text("고친 글상자 내용")];
        doc.sections[0].paragraphs[0].runs = vec![Run::control(
            0,
            InlineControl::TextBox(Box::new(tb.clone())),
        )];
        assert_eq!(
            stable_object_key(&doc, 0, 0, "textbox", 0).as_deref(),
            Some(key.as_str())
        );
        assert_eq!(
            lookup_object_ext(&props, &doc, 0, 0, "textbox", 0),
            Some(&json!({ "tbMarginLeft": 900 }))
        );
        // Legacy v2 entries written from the old content hash resolve through migration when the
        // content is unchanged, while content edits keep the v3 key stable.
        let mut legacy_props = BTreeMap::new();
        legacy_props.insert(legacy_key.clone(), json!({ "tbMarginLeft": 750 }));
        let original = TextBoxObject {
            width: HwpUnit::from_mm(50.0),
            height: HwpUnit::from_mm(20.0),
            border_fill_id: 0,
            treat_as_char: true,
            wrap_mode: TextWrapMode::TopAndBottom,
            paragraphs: vec![Paragraph::from_text("글상자")],
        };
        doc.sections[0].paragraphs[0].runs =
            vec![Run::control(0, InlineControl::TextBox(Box::new(original)))];
        migrate_legacy_object_props(&doc, &mut legacy_props);
        assert!(!legacy_props.contains_key(&legacy_key));
        assert_eq!(
            legacy_props.get(&key),
            Some(&json!({ "tbMarginLeft": 750 }))
        );
        // Geometry change yields a new key (session setter re-keys the entry).
        let resized = TextBoxObject {
            width: HwpUnit::from_mm(70.0),
            height: HwpUnit::from_mm(20.0),
            border_fill_id: 0,
            treat_as_char: true,
            wrap_mode: TextWrapMode::TopAndBottom,
            paragraphs: vec![Paragraph::from_text("글상자")],
        };
        doc.sections[0].paragraphs[0].runs =
            vec![Run::control(0, InlineControl::TextBox(Box::new(resized)))];
        let resized_key = stable_object_key(&doc, 0, 0, "textbox", 0).expect("resized key");
        assert_ne!(resized_key, key);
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
