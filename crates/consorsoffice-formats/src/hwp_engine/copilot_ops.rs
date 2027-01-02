//! Extended rich formatting, table-cell editing, and property readback helpers for
//! [`HwpEditorSession`] under PD-262 Fail-Closed resource limits.

use crate::hwp_engine::rhwp_compat::model::{
    Alignment, BorderLineStyle, CharShape, Document, FontFace, HeadingKind, InlineControl,
    LineSpacingKind, OutlineType, ParaShape, ParaVerticalAlign, Paragraph, Run, ShadowType,
    SymMark, Table, TableCell, TablePageBreak, TableRow, UnderlineKind,
};
use crate::hwp_engine::rhwp_compat::{ColorRef, HwpUnit};
use serde::Serialize;
use serde_json::{Map, Value};

use super::session::{
    HwpCellPathStep, HwpEditorSession, HwpTablePropertiesReport, MAX_TABLE_CELL_SPACING_HU,
};
use crate::ConsorsOfficeError;

/// Fail-Closed ceiling on total `CharShape` or `ParaShape` entries created in a document.
pub const MAX_DOC_SHAPES: usize = 8_192;
/// Fail-Closed ceiling on paragraphs allowed inside a single table cell.
pub const MAX_CELL_PARAGRAPHS: usize = 256;
/// Fail-Closed ceiling on incoming format specification JSON bytes (64 KiB).
pub const MAX_FORMAT_SPEC_BYTES: usize = 65_536;
/// Fail-Closed ceiling on document font table entries when registering new faces by name.
pub const MAX_DOC_FONTS: usize = 1_024;
/// Fail-Closed ceiling on font face name length in characters.
pub const MAX_FONT_NAME_CHARS: usize = 256;
/// Fail-Closed ceiling on paragraphs targeted by a single body para-format range request.
pub const MAX_PARA_FORMAT_RANGE: usize = 10_000;
/// Matches the engine's per-cell text byte ceiling.
const MAX_TABLE_CELL_TEXT_BYTES: usize = 1_048_576;

const MIN_FONT_SIZE_PT: f64 = 1.0;
const MAX_FONT_SIZE_PT: f64 = 1_000.0;
const MIN_FONT_SIZE_HU: i32 = 100;
const MAX_FONT_SIZE_HU: i32 = 100_000;
const MIN_MARGIN_HU: i32 = -500_000;
const MAX_MARGIN_HU: i32 = 500_000;
const MIN_MARGIN_PT: f64 = -5_000.0;
const MAX_MARGIN_PT: f64 = 5_000.0;
const MIN_LINE_SPACING: i32 = 10;
const MAX_LINE_SPACING: i32 = 100_000;
const MIN_SHADOW_OFFSET: i8 = -100;
const MAX_SHADOW_OFFSET: i8 = 100;
const MAX_OUTLINE_TYPE: u8 = 6;
const MAX_SHADOW_TYPE: u8 = 2;
const MAX_EMPHASIS_DOT: u8 = 10;
const MAX_UNDERLINE_SHAPE: u8 = 17;
const MAX_STRIKE_SHAPE: u8 = 12;
const MAX_VERTICAL_ALIGN: u8 = 3;
const MAX_HEADING_LEVEL: u8 = 9;
const MAX_PARA_LEVEL: u8 = 6;

#[derive(Debug, Default)]
struct CharFormatPatch {
    bold: Option<bool>,
    italic: Option<bool>,
    underline: Option<UnderlineKind>,
    underline_shape: Option<BorderLineStyle>,
    underline_color: Option<ColorRef>,
    strikeout: Option<bool>,
    strike_shape: Option<BorderLineStyle>,
    strike_color: Option<ColorRef>,
    font_name: Option<String>,
    font_size_hu: Option<i32>,
    text_color: Option<ColorRef>,
    shade_color: Option<Option<ColorRef>>,
    superscript: Option<bool>,
    subscript: Option<bool>,
    kerning: Option<bool>,
    emboss: Option<bool>,
    engrave: Option<bool>,
    outline_type: Option<OutlineType>,
    shadow_type: Option<ShadowType>,
    shadow_color: Option<ColorRef>,
    shadow_offset_x: Option<i8>,
    shadow_offset_y: Option<i8>,
    emphasis_dot: Option<SymMark>,
    spacing_percent: Option<i16>,
    ratio_percent: Option<u16>,
}

#[derive(Debug, Default)]
struct ParaFormatPatch {
    alignment: Option<Alignment>,
    line_spacing: Option<i32>,
    line_spacing_kind: Option<LineSpacingKind>,
    indent_hu: Option<i32>,
    margin_left_hu: Option<i32>,
    margin_right_hu: Option<i32>,
    space_before_hu: Option<i32>,
    space_after_hu: Option<i32>,
    heading_kind: Option<HeadingKind>,
    para_level: Option<u8>,
    heading_level_1based: Option<u8>,
    numbering_id: Option<u16>,
    widow_orphan: Option<bool>,
    keep_with_next: Option<bool>,
    keep_lines_together: Option<bool>,
    page_break_before: Option<bool>,
    vertical_align: Option<ParaVerticalAlign>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct CharPropertiesPayload {
    char_shape_id: u16,
    bold: bool,
    italic: bool,
    underline: bool,
    underline_type: &'static str,
    underline_shape: u8,
    underline_color: String,
    strikethrough: bool,
    strikeout: bool,
    strike_shape: u8,
    strike_color: String,
    font_name: String,
    font_size: i32,
    font_size_pt: f64,
    text_color: String,
    color_hex: String,
    shade_color: Option<String>,
    shade_color_hex: Option<String>,
    superscript: bool,
    subscript: bool,
    kerning: bool,
    emboss: bool,
    engrave: bool,
    outline_type: u8,
    shadow_type: u8,
    shadow_color: String,
    shadow_offset_x: i8,
    shadow_offset_y: i8,
    emphasis_dot: u8,
    spacing_percent: i16,
    ratio_percent: u16,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct ParaPropertiesPayload {
    para_shape_id: u16,
    style_id: u16,
    alignment: &'static str,
    line_spacing: i32,
    line_spacing_type: &'static str,
    line_spacing_kind: &'static str,
    indent: i32,
    indent_hu: i32,
    indent_pt: f64,
    margin_left: i32,
    margin_left_hu: i32,
    margin_left_pt: f64,
    margin_right: i32,
    margin_right_hu: i32,
    margin_right_pt: f64,
    spacing_before: i32,
    space_before_hu: i32,
    space_before_pt: f64,
    spacing_after: i32,
    space_after_hu: i32,
    space_after_pt: f64,
    head_type: &'static str,
    heading_kind: &'static str,
    para_level: u8,
    heading_level: u8,
    numbering_id: u16,
    widow_orphan: bool,
    keep_with_next: bool,
    keep_lines: bool,
    keep_lines_together: bool,
    page_break_before: bool,
    vertical_align: u8,
}

fn invalid_arg(msg: impl Into<String>) -> ConsorsOfficeError {
    ConsorsOfficeError::InvalidArgument(msg.into())
}

fn parse_spec_object(
    spec_json: &str,
    label: &str,
) -> Result<Map<String, Value>, ConsorsOfficeError> {
    if spec_json.len() > MAX_FORMAT_SPEC_BYTES {
        return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
            "{label} JSON 크기가 보안 상한({MAX_FORMAT_SPEC_BYTES} 바이트)을 초과했습니다."
        )));
    }
    let val: Value = serde_json::from_str(spec_json)
        .map_err(|err| invalid_arg(format!("{label} JSON 파싱 오류: {err}")))?;
    match val {
        Value::Object(map) => Ok(map),
        _ => Err(invalid_arg(format!("{label} JSON 루트는 객체여야 합니다."))),
    }
}

fn map_first<'a>(map: &'a Map<String, Value>, keys: &[&str]) -> Option<&'a Value> {
    keys.iter().find_map(|k| map.get(*k))
}

fn opt_bool(
    map: &Map<String, Value>,
    keys: &[&str],
    label: &str,
) -> Result<Option<bool>, ConsorsOfficeError> {
    let Some(val) = map_first(map, keys) else {
        return Ok(None);
    };
    val.as_bool()
        .map(Some)
        .ok_or_else(|| invalid_arg(format!("{label} 값은 불리언이어야 합니다.")))
}

fn opt_usize(
    map: &Map<String, Value>,
    keys: &[&str],
    label: &str,
) -> Result<Option<usize>, ConsorsOfficeError> {
    let Some(val) = map_first(map, keys) else {
        return Ok(None);
    };
    val.as_u64()
        .and_then(|n| usize::try_from(n).ok())
        .map(Some)
        .ok_or_else(|| invalid_arg(format!("{label} 값은 음이 아닌 정수여야 합니다.")))
}

fn opt_i32_bounded(
    map: &Map<String, Value>,
    keys: &[&str],
    min: i32,
    max: i32,
    label: &str,
) -> Result<Option<i32>, ConsorsOfficeError> {
    let Some(val) = map_first(map, keys) else {
        return Ok(None);
    };
    let n = val
        .as_i64()
        .and_then(|v| i32::try_from(v).ok())
        .ok_or_else(|| invalid_arg(format!("{label} 값은 정수여야 합니다.")))?;
    if n < min || n > max {
        return Err(invalid_arg(format!(
            "{label} 값({n})이 허용 범위({min}..={max})를 벗어났습니다."
        )));
    }
    Ok(Some(n))
}

fn opt_u8_bounded(
    map: &Map<String, Value>,
    keys: &[&str],
    min: u8,
    max: u8,
    label: &str,
) -> Result<Option<u8>, ConsorsOfficeError> {
    let Some(val) = map_first(map, keys) else {
        return Ok(None);
    };
    let n = val
        .as_u64()
        .and_then(|v| u8::try_from(v).ok())
        .ok_or_else(|| invalid_arg(format!("{label} 값은 0..=255 정수여야 합니다.")))?;
    if n < min || n > max {
        return Err(invalid_arg(format!(
            "{label} 값({n})이 허용 범위({min}..={max})를 벗어났습니다."
        )));
    }
    Ok(Some(n))
}

fn parse_color_str(raw: &str, label: &str) -> Result<ColorRef, ConsorsOfficeError> {
    let trimmed = raw.trim();
    let hex = trimmed.strip_prefix('#').unwrap_or(trimmed);
    let expanded = if hex.len() == 3 && hex.bytes().all(|b| b.is_ascii_hexdigit()) {
        let mut s = String::with_capacity(6);
        for b in hex.bytes() {
            let c = b as char;
            s.push(c);
            s.push(c);
        }
        s
    } else if hex.len() == 6 && hex.bytes().all(|b| b.is_ascii_hexdigit()) {
        hex.to_string()
    } else {
        return Err(invalid_arg(format!(
            "{label} 색상('{trimmed}')은 #RRGGBB 또는 #RGB 형식이어야 합니다."
        )));
    };
    ColorRef::from_hex(&expanded)
        .ok_or_else(|| invalid_arg(format!("{label} 색상('{trimmed}')을 해석하지 못했습니다.")))
}

fn opt_color(
    map: &Map<String, Value>,
    keys: &[&str],
    label: &str,
) -> Result<Option<ColorRef>, ConsorsOfficeError> {
    let Some(val) = map_first(map, keys) else {
        return Ok(None);
    };
    let raw = val
        .as_str()
        .ok_or_else(|| invalid_arg(format!("{label} 색상은 문자열이어야 합니다.")))?;
    parse_color_str(raw, label).map(Some)
}

fn opt_nullable_color(
    map: &Map<String, Value>,
    keys: &[&str],
    label: &str,
) -> Result<Option<Option<ColorRef>>, ConsorsOfficeError> {
    let Some(val) = map_first(map, keys) else {
        return Ok(None);
    };
    if val.is_null() {
        return Ok(Some(None));
    }
    let raw = val
        .as_str()
        .ok_or_else(|| invalid_arg(format!("{label} 색상은 문자열 또는 null이어야 합니다.")))?;
    if raw.trim().is_empty() {
        return Ok(Some(None));
    }
    parse_color_str(raw, label).map(|c| Some(Some(c)))
}

fn parse_underline_kind(val: &Value) -> Result<UnderlineKind, ConsorsOfficeError> {
    match val {
        Value::Bool(true) => Ok(UnderlineKind::Bottom),
        Value::Bool(false) => Ok(UnderlineKind::None),
        Value::String(s) => match s.trim().to_ascii_lowercase().as_str() {
            "none" | "false" | "off" => Ok(UnderlineKind::None),
            "bottom" | "solid" | "single" | "true" | "on" => Ok(UnderlineKind::Bottom),
            "center" => Ok(UnderlineKind::Center),
            "top" => Ok(UnderlineKind::Top),
            other => Err(invalid_arg(format!(
                "지원하지 않는 밑줄 종류입니다: '{other}'"
            ))),
        },
        _ => Err(invalid_arg("밑줄 값은 불리언 또는 문자열이어야 합니다.")),
    }
}

fn parse_border_line_style(
    val: &Value,
    max_code: u8,
    label: &str,
) -> Result<BorderLineStyle, ConsorsOfficeError> {
    if let Some(n) = val.as_u64() {
        let code = u8::try_from(n).map_err(|_| {
            invalid_arg(format!(
                "{label} 값이 허용 범위(0..={max_code})를 벗어났습니다."
            ))
        })?;
        if code > max_code {
            return Err(invalid_arg(format!(
                "{label} 값({code})이 허용 범위(0..={max_code})를 벗어났습니다."
            )));
        }
        return Ok(BorderLineStyle::from_hwp5(code));
    }
    if let Some(s) = val.as_str() {
        let trimmed = s.trim();
        let parsed =
            if trimmed.eq_ignore_ascii_case("none") || trimmed.eq_ignore_ascii_case("no_line") {
                BorderLineStyle::None
            } else {
                let candidate = BorderLineStyle::from_hwpx_str(trimmed);
                if matches!(candidate, BorderLineStyle::None) {
                    return Err(invalid_arg(format!(
                        "지원하지 않는 {label}입니다: '{trimmed}'"
                    )));
                }
                candidate
            };
        if parsed.to_hwp5() > max_code {
            return Err(invalid_arg(format!(
                "{label}('{trimmed}')이 허용 범위(0..={max_code})를 벗어났습니다."
            )));
        }
        return Ok(parsed);
    }
    Err(invalid_arg(format!(
        "{label} 값은 정수 또는 문자열이어야 합니다."
    )))
}

fn parse_outline_type(val: &Value) -> Result<OutlineType, ConsorsOfficeError> {
    if let Some(n) = val.as_u64() {
        let code = u8::try_from(n)
            .ok()
            .filter(|c| *c <= MAX_OUTLINE_TYPE)
            .ok_or_else(|| invalid_arg("outlineType 값은 0..=6 정수여야 합니다."))?;
        return Ok(OutlineType::from_hwp5(code));
    }
    if let Some(s) = val.as_str() {
        let trimmed = s.trim();
        if trimmed.eq_ignore_ascii_case("none") {
            return Ok(OutlineType::None);
        }
        let parsed = OutlineType::from_hwpx_str(trimmed);
        if matches!(parsed, OutlineType::None) {
            return Err(invalid_arg(format!(
                "지원하지 않는 outlineType입니다: '{trimmed}'"
            )));
        }
        return Ok(parsed);
    }
    Err(invalid_arg(
        "outlineType 값은 정수 또는 문자열이어야 합니다.",
    ))
}

fn parse_shadow_type(val: &Value) -> Result<ShadowType, ConsorsOfficeError> {
    if let Some(n) = val.as_u64() {
        let code = u8::try_from(n)
            .ok()
            .filter(|c| *c <= MAX_SHADOW_TYPE)
            .ok_or_else(|| invalid_arg("shadowType 값은 0..=2 정수여야 합니다."))?;
        return Ok(ShadowType::from_hwp5(code));
    }
    if let Some(s) = val.as_str() {
        let trimmed = s.trim();
        if trimmed.eq_ignore_ascii_case("none") {
            return Ok(ShadowType::None);
        }
        let parsed = ShadowType::from_hwpx_str(trimmed);
        if matches!(parsed, ShadowType::None) {
            return Err(invalid_arg(format!(
                "지원하지 않는 shadowType입니다: '{trimmed}'"
            )));
        }
        return Ok(parsed);
    }
    Err(invalid_arg(
        "shadowType 값은 정수 또는 문자열이어야 합니다.",
    ))
}

fn parse_sym_mark(val: &Value) -> Result<SymMark, ConsorsOfficeError> {
    if let Some(n) = val.as_u64() {
        let code = u8::try_from(n)
            .ok()
            .filter(|c| *c <= MAX_EMPHASIS_DOT)
            .ok_or_else(|| invalid_arg("emphasisDot 값은 0..=10 정수여야 합니다."))?;
        return Ok(SymMark::from_hwp5(code));
    }
    if let Some(s) = val.as_str() {
        let trimmed = s.trim();
        if trimmed.eq_ignore_ascii_case("none") {
            return Ok(SymMark::None);
        }
        let parsed = SymMark::from_hwpx_str(trimmed);
        if matches!(parsed, SymMark::None) {
            return Err(invalid_arg(format!(
                "지원하지 않는 emphasisDot입니다: '{trimmed}'"
            )));
        }
        return Ok(parsed);
    }
    Err(invalid_arg(
        "emphasisDot 값은 정수 또는 문자열이어야 합니다.",
    ))
}

fn parse_alignment(raw: &str) -> Result<Alignment, ConsorsOfficeError> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "justify" => Ok(Alignment::Justify),
        "left" => Ok(Alignment::Left),
        "right" => Ok(Alignment::Right),
        "center" => Ok(Alignment::Center),
        "distribute" => Ok(Alignment::Distribute),
        "split" | "division" | "divide" | "distributespace" | "distribute_space"
        | "distribute-space" => Ok(Alignment::DistributeSpace),
        other => Err(invalid_arg(format!(
            "지원하지 않는 정렬 방식입니다: '{other}'"
        ))),
    }
}

fn parse_line_spacing_kind(raw: &str) -> Result<LineSpacingKind, ConsorsOfficeError> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "percent" => Ok(LineSpacingKind::Percent),
        "fixed" => Ok(LineSpacingKind::Fixed),
        "spaceonly" | "space_only" | "betweenlines" | "between_lines" => {
            Ok(LineSpacingKind::BetweenLines)
        }
        "minimum" | "atleast" | "at_least" => Ok(LineSpacingKind::AtLeast),
        other => Err(invalid_arg(format!(
            "지원하지 않는 줄 간격 종류입니다: '{other}'"
        ))),
    }
}

fn parse_heading_kind(raw: &str) -> Result<HeadingKind, ConsorsOfficeError> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "none" => Ok(HeadingKind::None),
        "outline" => Ok(HeadingKind::Outline),
        "number" => Ok(HeadingKind::Number),
        "bullet" => Ok(HeadingKind::Bullet),
        other => Err(invalid_arg(format!(
            "지원하지 않는 문단 번호 종류입니다: '{other}'"
        ))),
    }
}

fn parse_vertical_align(val: &Value) -> Result<ParaVerticalAlign, ConsorsOfficeError> {
    if let Some(n) = val.as_u64() {
        let code = u8::try_from(n)
            .ok()
            .filter(|c| *c <= MAX_VERTICAL_ALIGN)
            .ok_or_else(|| invalid_arg("verticalAlign 값은 0..=3 정수여야 합니다."))?;
        return Ok(ParaVerticalAlign::from_hwp5(code));
    }
    if let Some(s) = val.as_str() {
        return match s.trim().to_ascii_lowercase().as_str() {
            "baseline" => Ok(ParaVerticalAlign::Baseline),
            "top" => Ok(ParaVerticalAlign::Top),
            "center" => Ok(ParaVerticalAlign::Center),
            "bottom" => Ok(ParaVerticalAlign::Bottom),
            other => Err(invalid_arg(format!(
                "지원하지 않는 verticalAlign입니다: '{other}'"
            ))),
        };
    }
    Err(invalid_arg(
        "verticalAlign 값은 정수 또는 문자열이어야 합니다.",
    ))
}

fn resolve_measure_hu(
    hu_val: Option<&Value>,
    pt_val: Option<&Value>,
    label: &str,
) -> Result<Option<i32>, ConsorsOfficeError> {
    if let Some(v) = hu_val {
        let n = v
            .as_i64()
            .and_then(|raw| i32::try_from(raw).ok())
            .ok_or_else(|| invalid_arg(format!("{label} HWPUNIT 값은 정수여야 합니다.")))?;
        if !(MIN_MARGIN_HU..=MAX_MARGIN_HU).contains(&n) {
            return Err(invalid_arg(format!(
                "{label} 값({n} HWPUNIT)이 허용 범위({MIN_MARGIN_HU}..={MAX_MARGIN_HU})를 벗어났습니다."
            )));
        }
        return Ok(Some(n));
    }
    if let Some(v) = pt_val {
        let pt = v
            .as_f64()
            .ok_or_else(|| invalid_arg(format!("{label} pt 값은 숫자여야 합니다.")))?;
        if !pt.is_finite() || !(MIN_MARGIN_PT..=MAX_MARGIN_PT).contains(&pt) {
            return Err(invalid_arg(format!(
                "{label} 값({pt} pt)이 허용 범위({MIN_MARGIN_PT}..={MAX_MARGIN_PT})를 벗어났습니다."
            )));
        }
        return Ok(Some(HwpUnit::from_pt(pt).raw()));
    }
    Ok(None)
}

fn parse_char_patch(map: &Map<String, Value>) -> Result<CharFormatPatch, ConsorsOfficeError> {
    let mut patch = CharFormatPatch {
        bold: opt_bool(map, &["bold"], "bold")?,
        italic: opt_bool(map, &["italic"], "italic")?,
        strikeout: opt_bool(
            map,
            &["strikethrough", "strikeout", "strike"],
            "strikethrough",
        )?,
        superscript: opt_bool(map, &["superscript"], "superscript")?,
        subscript: opt_bool(map, &["subscript"], "subscript")?,
        kerning: opt_bool(map, &["kerning", "useKerning"], "kerning")?,
        emboss: opt_bool(map, &["emboss"], "emboss")?,
        engrave: opt_bool(map, &["engrave"], "engrave")?,
        underline_color: opt_color(
            map,
            &["underlineColor", "underline_color"],
            "underlineColor",
        )?,
        strike_color: opt_color(
            map,
            &["strikeColor", "strikeoutColor", "strike_color"],
            "strikeColor",
        )?,
        text_color: opt_color(
            map,
            &["textColor", "colorHex", "color_hex", "color"],
            "textColor",
        )?,
        shade_color: opt_nullable_color(
            map,
            &[
                "shadeColor",
                "shadeColorHex",
                "shade_color_hex",
                "highlight",
                "backgroundColor",
            ],
            "shadeColor",
        )?,
        shadow_color: opt_color(map, &["shadowColor", "shadow_color"], "shadowColor")?,
        shadow_offset_x: opt_i32_bounded(
            map,
            &["shadowOffsetX", "shadow_offset_x"],
            i32::from(MIN_SHADOW_OFFSET),
            i32::from(MAX_SHADOW_OFFSET),
            "shadowOffsetX",
        )?
        .map(|v| v as i8),
        shadow_offset_y: opt_i32_bounded(
            map,
            &["shadowOffsetY", "shadow_offset_y"],
            i32::from(MIN_SHADOW_OFFSET),
            i32::from(MAX_SHADOW_OFFSET),
            "shadowOffsetY",
        )?
        .map(|v| v as i8),
        spacing_percent: opt_i32_bounded(
            map,
            &["spacingPercent", "spacing_percent", "letterSpacing"],
            -50,
            50,
            "spacingPercent",
        )?
        .map(|v| v as i16),
        ratio_percent: opt_i32_bounded(
            map,
            &["ratioPercent", "ratio_percent"],
            50,
            200,
            "ratioPercent",
        )?
        .map(|v| v as u16),
        ..CharFormatPatch::default()
    };

    if let Some(ul_type) = map_first(map, &["underlineType", "underline_type"]) {
        patch.underline = Some(parse_underline_kind(ul_type)?);
    } else if let Some(ul) = map_first(map, &["underline"]) {
        patch.underline = Some(parse_underline_kind(ul)?);
    }

    if let Some(v) = map_first(map, &["underlineShape", "underline_shape"]) {
        patch.underline_shape = Some(parse_border_line_style(
            v,
            MAX_UNDERLINE_SHAPE,
            "underlineShape",
        )?);
    }
    if let Some(v) = map_first(map, &["strikeShape", "strikeoutShape", "strike_shape"]) {
        patch.strike_shape = Some(parse_border_line_style(v, MAX_STRIKE_SHAPE, "strikeShape")?);
    }
    if let Some(v) = map_first(map, &["outlineType", "outline_type"]) {
        patch.outline_type = Some(parse_outline_type(v)?);
    }
    if let Some(v) = map_first(map, &["shadowType", "shadow_type"]) {
        patch.shadow_type = Some(parse_shadow_type(v)?);
    }
    if let Some(v) = map_first(map, &["emphasisDot", "symMark", "emphasis_dot"]) {
        patch.emphasis_dot = Some(parse_sym_mark(v)?);
    }

    if let Some(val) = map_first(map, &["fontName", "fontFamily", "font_name"]) {
        let raw = val
            .as_str()
            .ok_or_else(|| invalid_arg("fontName 값은 문자열이어야 합니다."))?;
        let trimmed = raw.trim();
        if trimmed.is_empty() || trimmed.chars().count() > MAX_FONT_NAME_CHARS {
            return Err(invalid_arg(format!(
                "fontName 길이는 1..={MAX_FONT_NAME_CHARS}자여야 합니다."
            )));
        }
        if trimmed.chars().any(char::is_control) {
            return Err(invalid_arg("fontName에 제어 문자를 포함할 수 없습니다."));
        }
        patch.font_name = Some(trimmed.to_string());
    }

    if let Some(v) = map_first(map, &["fontSize", "font_size_hu"]) {
        let hu = v
            .as_i64()
            .and_then(|n| i32::try_from(n).ok())
            .ok_or_else(|| invalid_arg("fontSize(HWPUNIT) 값은 정수여야 합니다."))?;
        if !(MIN_FONT_SIZE_HU..=MAX_FONT_SIZE_HU).contains(&hu) {
            return Err(invalid_arg(format!(
                "fontSize({hu})가 허용 범위({MIN_FONT_SIZE_HU}..={MAX_FONT_SIZE_HU})를 벗어났습니다."
            )));
        }
        patch.font_size_hu = Some(hu);
    } else if let Some(v) = map_first(map, &["fontSizePt", "font_size_pt"]) {
        let pt = v
            .as_f64()
            .ok_or_else(|| invalid_arg("fontSizePt 값은 숫자여야 합니다."))?;
        if !pt.is_finite() || !(MIN_FONT_SIZE_PT..=MAX_FONT_SIZE_PT).contains(&pt) {
            return Err(invalid_arg(format!(
                "fontSizePt({pt})가 허용 범위({MIN_FONT_SIZE_PT}..={MAX_FONT_SIZE_PT})를 벗어났습니다."
            )));
        }
        patch.font_size_hu = Some(HwpUnit::from_pt(pt).raw());
    }

    Ok(patch)
}

fn parse_para_patch(map: &Map<String, Value>) -> Result<ParaFormatPatch, ConsorsOfficeError> {
    let margins = map.get("margins").and_then(Value::as_object);
    let alignment = match map_first(map, &["alignment"]) {
        Some(v) => {
            let s = v
                .as_str()
                .ok_or_else(|| invalid_arg("alignment 값은 문자열이어야 합니다."))?;
            Some(parse_alignment(s)?)
        }
        None => None,
    };
    let line_spacing_kind = match map_first(
        map,
        &[
            "lineSpacingType",
            "lineSpacingKind",
            "line_spacing_kind",
            "line_spacing_type",
        ],
    ) {
        Some(v) => {
            let s = v
                .as_str()
                .ok_or_else(|| invalid_arg("lineSpacingType 값은 문자열이어야 합니다."))?;
            Some(parse_line_spacing_kind(s)?)
        }
        None => None,
    };
    let heading_kind = match map_first(
        map,
        &["headType", "headingKind", "heading_kind", "head_type"],
    ) {
        Some(v) => {
            let s = v
                .as_str()
                .ok_or_else(|| invalid_arg("headType 값은 문자열이어야 합니다."))?;
            Some(parse_heading_kind(s)?)
        }
        None => None,
    };
    let vertical_align = match map_first(map, &["verticalAlign", "vertical_align"]) {
        Some(v) => Some(parse_vertical_align(v)?),
        None => None,
    };
    let numbering_id = opt_i32_bounded(
        map,
        &["numberingId", "headingId", "numbering_id", "heading_id"],
        0,
        i32::from(u16::MAX),
        "numberingId",
    )?
    .map(|v| v as u16);

    let para_level = opt_u8_bounded(
        map,
        &["paraLevel", "para_level"],
        0,
        MAX_PARA_LEVEL,
        "paraLevel",
    )?;
    let heading_level_1based = opt_u8_bounded(
        map,
        &[
            "headingLevel",
            "outlineLevel",
            "heading_level",
            "outline_level",
        ],
        0,
        MAX_HEADING_LEVEL,
        "headingLevel",
    )?;

    let m_left_hu = map_first(map, &["marginLeftHu", "margin_left_hu", "marginLeft"])
        .or_else(|| margins.and_then(|m| map_first(m, &["leftHu", "left_hu"])));
    let m_left_pt = map_first(map, &["marginLeftPt", "margin_left_pt"])
        .or_else(|| margins.and_then(|m| map_first(m, &["leftPt", "left_pt", "left"])));

    let m_right_hu = map_first(map, &["marginRightHu", "margin_right_hu", "marginRight"])
        .or_else(|| margins.and_then(|m| map_first(m, &["rightHu", "right_hu"])));
    let m_right_pt = map_first(map, &["marginRightPt", "margin_right_pt"])
        .or_else(|| margins.and_then(|m| map_first(m, &["rightPt", "right_pt", "right"])));

    let s_before_hu = map_first(
        map,
        &[
            "spaceBeforeHu",
            "space_before_hu",
            "spacingBefore",
            "spacing_before",
        ],
    )
    .or_else(|| margins.and_then(|m| map_first(m, &["beforeHu", "before_hu", "topHu", "top_hu"])));
    let s_before_pt =
        map_first(map, &["spaceBeforePt", "space_before_pt", "spaceBefore"]).or_else(|| {
            margins.and_then(|m| map_first(m, &["beforePt", "before_pt", "before", "top"]))
        });

    let s_after_hu = map_first(
        map,
        &[
            "spaceAfterHu",
            "space_after_hu",
            "spacingAfter",
            "spacing_after",
        ],
    )
    .or_else(|| {
        margins.and_then(|m| map_first(m, &["afterHu", "after_hu", "bottomHu", "bottom_hu"]))
    });
    let s_after_pt =
        map_first(map, &["spaceAfterPt", "space_after_pt", "spaceAfter"]).or_else(|| {
            margins.and_then(|m| map_first(m, &["afterPt", "after_pt", "after", "bottom"]))
        });

    Ok(ParaFormatPatch {
        alignment,
        line_spacing: opt_i32_bounded(
            map,
            &["lineSpacing", "line_spacing", "lineSpacingValue"],
            MIN_LINE_SPACING,
            MAX_LINE_SPACING,
            "lineSpacing",
        )?,
        line_spacing_kind,
        indent_hu: resolve_measure_hu(
            map_first(map, &["indentHu", "indent_hu", "indent"]),
            map_first(map, &["indentPt", "indent_pt"]),
            "indent",
        )?,
        margin_left_hu: resolve_measure_hu(m_left_hu, m_left_pt, "marginLeft")?,
        margin_right_hu: resolve_measure_hu(m_right_hu, m_right_pt, "marginRight")?,
        space_before_hu: resolve_measure_hu(s_before_hu, s_before_pt, "spacingBefore")?,
        space_after_hu: resolve_measure_hu(s_after_hu, s_after_pt, "spacingAfter")?,
        heading_kind,
        para_level,
        heading_level_1based,
        numbering_id,
        widow_orphan: opt_bool(map, &["widowOrphan", "widow_orphan"], "widowOrphan")?,
        keep_with_next: opt_bool(map, &["keepWithNext", "keep_with_next"], "keepWithNext")?,
        keep_lines_together: opt_bool(
            map,
            &[
                "keepLines",
                "keepLinesTogether",
                "keep_lines_together",
                "keep_lines",
            ],
            "keepLines",
        )?,
        page_break_before: opt_bool(
            map,
            &["pageBreakBefore", "page_break_before"],
            "pageBreakBefore",
        )?,
        vertical_align,
    })
}

fn ensure_font_id(doc: &mut Document, font_name: &str) -> Result<u16, ConsorsOfficeError> {
    if let Some(existing) = doc
        .doc_info
        .fonts
        .iter()
        .find(|f| f.name.eq_ignore_ascii_case(font_name))
    {
        return Ok(existing.id);
    }
    if doc.doc_info.fonts.len() >= MAX_DOC_FONTS {
        return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
            "문서 글꼴 수가 보안 상한({MAX_DOC_FONTS})을 초과했습니다."
        )));
    }
    let next_id = doc
        .doc_info
        .fonts
        .iter()
        .map(|f| f.id)
        .max()
        .map_or(Ok(0u16), |m| {
            m.checked_add(1).ok_or_else(|| {
                ConsorsOfficeError::ResourceBudgetExceeded(
                    "문서 글꼴 ID가 상한을 초과했습니다.".to_string(),
                )
            })
        })?;
    doc.doc_info.fonts.push(FontFace::new(next_id, font_name));
    Ok(next_id)
}

fn apply_char_patch_fields(
    doc: &mut Document,
    cs: &mut CharShape,
    patch: &CharFormatPatch,
) -> Result<(), ConsorsOfficeError> {
    if let Some(v) = patch.bold {
        cs.bold = v;
    }
    if let Some(v) = patch.italic {
        cs.italic = v;
    }
    if let Some(ul) = patch.underline {
        cs.underline = ul;
        if matches!(ul, UnderlineKind::None) {
            cs.underline_shape = BorderLineStyle::None;
        } else if matches!(cs.underline_shape, BorderLineStyle::None) {
            cs.underline_shape = BorderLineStyle::Solid;
        }
        if matches!(ul, UnderlineKind::Top) {
            cs.overline_shape = cs.underline_shape;
        }
    }
    if let Some(shape) = patch.underline_shape {
        cs.underline_shape = shape;
        if matches!(shape, BorderLineStyle::None) {
            cs.underline = UnderlineKind::None;
        } else if matches!(cs.underline, UnderlineKind::None) {
            cs.underline = UnderlineKind::Bottom;
        }
        if matches!(cs.underline, UnderlineKind::Top) {
            cs.overline_shape = shape;
        }
    }
    if let Some(color) = patch.underline_color {
        cs.underline_color = color;
        if matches!(cs.underline, UnderlineKind::Top) {
            cs.overline_color = color;
        }
    }
    if let Some(strike) = patch.strikeout {
        cs.strikeout = strike;
        if !strike {
            cs.strikeout_shape = BorderLineStyle::None;
        } else if matches!(cs.strikeout_shape, BorderLineStyle::None) {
            cs.strikeout_shape = BorderLineStyle::Solid;
        }
    }
    if let Some(shape) = patch.strike_shape {
        cs.strikeout_shape = shape;
        cs.strikeout = !matches!(shape, BorderLineStyle::None);
    }
    if let Some(color) = patch.strike_color {
        cs.strikeout_color = color;
    }
    if let Some(ref name) = patch.font_name {
        let fid = ensure_font_id(doc, name)?;
        cs.font_ids = [fid; 7];
    }
    if let Some(hu) = patch.font_size_hu {
        cs.base_size = HwpUnit::new(hu);
    }
    if let Some(color) = patch.text_color {
        cs.text_color = color;
    }
    if let Some(shade) = patch.shade_color {
        cs.shade_color = shade;
    }
    if let Some(sup) = patch.superscript {
        cs.superscript = sup;
        if sup {
            cs.subscript = false;
        }
    }
    if let Some(sub) = patch.subscript {
        cs.subscript = sub;
        if sub {
            cs.superscript = false;
        }
    }
    if let Some(v) = patch.kerning {
        cs.use_kerning = v;
    }
    if let Some(v) = patch.emboss {
        cs.emboss = v;
    }
    if let Some(v) = patch.engrave {
        cs.engrave = v;
    }
    if let Some(ot) = patch.outline_type {
        cs.outline_type = ot;
        cs.outline = !matches!(ot, OutlineType::None);
    }
    if let Some(st) = patch.shadow_type {
        cs.shadow_type = st;
        cs.shadow = !matches!(st, ShadowType::None);
    }
    if let Some(color) = patch.shadow_color {
        cs.shadow_color = color;
    }
    if let Some(x) = patch.shadow_offset_x {
        cs.shadow_offset_x = x;
    }
    if let Some(y) = patch.shadow_offset_y {
        cs.shadow_offset_y = y;
    }
    if let Some(mark) = patch.emphasis_dot {
        cs.sym_mark = mark;
    }
    if let Some(sp) = patch.spacing_percent {
        cs.spacing_percent = sp;
        cs.spacings = [sp as i8; 7];
    }
    if let Some(rp) = patch.ratio_percent {
        cs.ratio_percent = rp;
        cs.ratios = [rp as u8; 7];
    }
    cs.raw_data = None;
    cs.raw_attr = cs.encode_hwp5_attr();
    Ok(())
}

fn char_shape_semantic_eq(a: &CharShape, b: &CharShape) -> bool {
    a.font_ids == b.font_ids
        && a.base_size == b.base_size
        && a.bold == b.bold
        && a.italic == b.italic
        && a.underline == b.underline
        && a.strikeout == b.strikeout
        && a.outline == b.outline
        && a.shadow == b.shadow
        && a.emboss == b.emboss
        && a.engrave == b.engrave
        && a.superscript == b.superscript
        && a.subscript == b.subscript
        && a.text_color == b.text_color
        && a.shade_color == b.shade_color
        && a.ratio_percent == b.ratio_percent
        && a.spacing_percent == b.spacing_percent
        && a.ratios == b.ratios
        && a.spacings == b.spacings
        && a.rel_sizes == b.rel_sizes
        && a.char_offsets == b.char_offsets
        && a.underline_shape == b.underline_shape
        && a.underline_color == b.underline_color
        && a.outline_type == b.outline_type
        && a.shadow_type == b.shadow_type
        && a.shadow_offset_x == b.shadow_offset_x
        && a.shadow_offset_y == b.shadow_offset_y
        && a.shadow_color == b.shadow_color
        && a.strikeout_shape == b.strikeout_shape
        && a.strikeout_color == b.strikeout_color
        && a.overline_shape == b.overline_shape
        && a.overline_color == b.overline_color
        && a.sym_mark == b.sym_mark
        && a.use_font_space == b.use_font_space
        && a.use_kerning == b.use_kerning
        && a.border_fill_id == b.border_fill_id
        && a.raw_attr == b.raw_attr
        && a.raw_data.is_none()
        && b.raw_data.is_none()
}

fn intern_char_shape(doc: &mut Document, mut cs: CharShape) -> Result<u16, ConsorsOfficeError> {
    cs.raw_data = None;
    cs.raw_attr = cs.encode_hwp5_attr();
    if let Some(existing) = doc
        .doc_info
        .char_shapes
        .iter()
        .find(|cand| char_shape_semantic_eq(cand, &cs))
    {
        return Ok(existing.id);
    }
    if doc.doc_info.char_shapes.len() >= MAX_DOC_SHAPES {
        return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
            "문서 글자 모양 수가 보안 상한({MAX_DOC_SHAPES})을 초과했습니다."
        )));
    }
    let next_id = doc
        .doc_info
        .char_shapes
        .iter()
        .map(|c| c.id)
        .max()
        .map_or(Ok(0u16), |m| {
            m.checked_add(1).ok_or_else(|| {
                ConsorsOfficeError::ResourceBudgetExceeded(
                    "문서 글자 모양 ID가 상한을 초과했습니다.".to_string(),
                )
            })
        })?;
    cs.id = next_id;
    doc.doc_info.char_shapes.push(cs);
    Ok(next_id)
}

fn apply_para_patch_fields(ps: &mut ParaShape, patch: &ParaFormatPatch) {
    if let Some(a) = patch.alignment {
        ps.alignment = a;
    }
    if let Some(ls) = patch.line_spacing {
        ps.line_spacing_value = ls;
    }
    if let Some(k) = patch.line_spacing_kind {
        ps.line_spacing_kind = k;
    }
    if let Some(v) = patch.indent_hu {
        ps.indent = HwpUnit::new(v);
    }
    if let Some(v) = patch.margin_left_hu {
        ps.margin_left = HwpUnit::new(v);
    }
    if let Some(v) = patch.margin_right_hu {
        ps.margin_right = HwpUnit::new(v);
    }
    if let Some(v) = patch.space_before_hu {
        ps.space_before = HwpUnit::new(v);
    }
    if let Some(v) = patch.space_after_hu {
        ps.space_after = HwpUnit::new(v);
    }
    if let Some(k) = patch.heading_kind {
        ps.heading_kind = k;
    }
    if let Some(lvl) = patch.para_level {
        ps.heading_level = lvl;
    } else if let Some(lvl1) = patch.heading_level_1based {
        if lvl1 == 0 {
            if patch.heading_kind.is_none() {
                ps.heading_kind = HeadingKind::None;
            }
            ps.heading_level = 0;
        } else {
            if patch.heading_kind.is_none() && matches!(ps.heading_kind, HeadingKind::None) {
                ps.heading_kind = HeadingKind::Outline;
            }
            ps.heading_level = lvl1.saturating_sub(1).min(MAX_PARA_LEVEL);
        }
    }
    if let Some(id) = patch.numbering_id {
        ps.heading_id = id;
    }
    if let Some(v) = patch.widow_orphan {
        ps.widow_orphan = v;
    }
    if let Some(v) = patch.keep_with_next {
        ps.keep_with_next = v;
    }
    if let Some(v) = patch.keep_lines_together {
        ps.keep_lines_together = v;
    }
    if let Some(v) = patch.page_break_before {
        ps.page_break_before = v;
    }
    if let Some(va) = patch.vertical_align {
        ps.vertical_align = va;
    }
    ps.raw_data = None;
    ps.raw_attrs = ps.encode_hwp5_attrs();
}

fn para_shape_semantic_eq(a: &ParaShape, b: &ParaShape) -> bool {
    a.alignment == b.alignment
        && a.margin_left == b.margin_left
        && a.margin_right == b.margin_right
        && a.indent == b.indent
        && a.space_before == b.space_before
        && a.space_after == b.space_after
        && a.line_spacing_kind == b.line_spacing_kind
        && a.line_spacing_value == b.line_spacing_value
        && a.tab_def_id == b.tab_def_id
        && a.border_fill_id == b.border_fill_id
        && a.heading_kind == b.heading_kind
        && a.heading_id == b.heading_id
        && a.heading_level == b.heading_level
        && a.keep_with_next == b.keep_with_next
        && a.keep_lines_together == b.keep_lines_together
        && a.page_break_before == b.page_break_before
        && a.break_latin_word == b.break_latin_word
        && a.break_non_latin_word == b.break_non_latin_word
        && a.widow_orphan == b.widow_orphan
        && a.auto_space_ea_en == b.auto_space_ea_en
        && a.auto_space_ea_num == b.auto_space_ea_num
        && a.condense == b.condense
        && a.snap_to_grid == b.snap_to_grid
        && a.font_line_height == b.font_line_height
        && a.single_line == b.single_line
        && a.suppress_line_numbers == b.suppress_line_numbers
        && a.vertical_align == b.vertical_align
        && a.border_spacing == b.border_spacing
        && a.border_connect == b.border_connect
        && a.border_ignore_margin == b.border_ignore_margin
        && a.unit_provenance == b.unit_provenance
        && a.raw_attrs == b.raw_attrs
        && a.raw_data.is_none()
        && b.raw_data.is_none()
}

fn intern_para_shape(doc: &mut Document, mut ps: ParaShape) -> Result<u16, ConsorsOfficeError> {
    ps.raw_data = None;
    ps.raw_attrs = ps.encode_hwp5_attrs();
    if let Some(existing) = doc
        .doc_info
        .para_shapes
        .iter()
        .find(|cand| para_shape_semantic_eq(cand, &ps))
    {
        return Ok(existing.id);
    }
    if doc.doc_info.para_shapes.len() >= MAX_DOC_SHAPES {
        return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
            "문서 문단 모양 수가 보안 상한({MAX_DOC_SHAPES})을 초과했습니다."
        )));
    }
    let next_id = doc
        .doc_info
        .para_shapes
        .iter()
        .map(|p| p.id)
        .max()
        .map_or(Ok(0u16), |m| {
            m.checked_add(1).ok_or_else(|| {
                ConsorsOfficeError::ResourceBudgetExceeded(
                    "문서 문단 모양 ID가 상한을 초과했습니다.".to_string(),
                )
            })
        })?;
    ps.id = next_id;
    doc.doc_info.para_shapes.push(ps);
    Ok(next_id)
}

fn char_to_byte_offset(text: &str, char_idx: usize) -> usize {
    text.char_indices()
        .nth(char_idx)
        .map_or(text.len(), |(byte_idx, _)| byte_idx)
}

fn control_char_len(ctrl: &InlineControl) -> usize {
    match ctrl {
        InlineControl::Tab | InlineControl::LineBreak => 1,
        InlineControl::Field(f) => {
            if !f.text.is_empty() {
                f.text.chars().count()
            } else {
                f.instruction.chars().count()
            }
        }
        _ => 0,
    }
}

fn paragraph_text_char_len(para: &Paragraph) -> usize {
    para.runs
        .iter()
        .map(|r| r.text.chars().count() + r.control.as_ref().map_or(0, control_char_len))
        .sum()
}

fn coalesce_text_runs(runs: &mut Vec<Run>) {
    let mut merged: Vec<Run> = Vec::with_capacity(runs.len());
    for run in runs.drain(..) {
        if run.control.is_none() && run.text.is_empty() {
            continue;
        }
        if run.control.is_none() {
            if let Some(prev) = merged.last_mut() {
                if prev.control.is_none() && prev.char_shape_id == run.char_shape_id {
                    prev.text.push_str(&run.text);
                    continue;
                }
            }
        }
        merged.push(run);
    }
    *runs = merged;
}

fn apply_char_patch_to_runs(
    doc: &mut Document,
    runs: Vec<Run>,
    start_char: usize,
    end_char: usize,
    patch: &CharFormatPatch,
) -> Result<Vec<Run>, ConsorsOfficeError> {
    if start_char == end_char {
        return Ok(runs);
    }
    let mut next_runs: Vec<Run> = Vec::with_capacity(runs.len() + 2);
    let mut shape_cache: Vec<(u16, u16)> = Vec::new();
    let mut cursor = 0usize;

    let mut resolve_shape = |doc: &mut Document, old_id: u16| -> Result<u16, ConsorsOfficeError> {
        if let Some((_, cached)) = shape_cache.iter().find(|(k, _)| *k == old_id) {
            return Ok(*cached);
        }
        let mut cs = doc.doc_info.char_shape(old_id).clone();
        apply_char_patch_fields(doc, &mut cs, patch)?;
        let new_id = intern_char_shape(doc, cs)?;
        shape_cache.push((old_id, new_id));
        Ok(new_id)
    };

    for run in runs {
        if !run.text.is_empty() {
            let run_chars = run.text.chars().count();
            let r_start = cursor;
            let r_end = cursor + run_chars;
            if r_end <= start_char || r_start >= end_char {
                next_runs.push(Run::text(run.char_shape_id, run.text));
            } else {
                let rel_start = start_char.saturating_sub(r_start);
                let rel_end = end_char.min(r_end).saturating_sub(r_start);
                let b_start = char_to_byte_offset(&run.text, rel_start);
                let b_end = char_to_byte_offset(&run.text, rel_end);
                if b_start > 0 {
                    next_runs.push(Run::text(run.char_shape_id, &run.text[..b_start]));
                }
                if b_end > b_start {
                    let new_id = resolve_shape(doc, run.char_shape_id)?;
                    next_runs.push(Run::text(new_id, &run.text[b_start..b_end]));
                }
                if b_end < run.text.len() {
                    next_runs.push(Run::text(run.char_shape_id, &run.text[b_end..]));
                }
            }
            cursor = r_end;
        }
        if let Some(ctrl) = run.control {
            let ctrl_len = control_char_len(&ctrl);
            let overlaps = ctrl_len > 0 && cursor < end_char && cursor + ctrl_len > start_char;
            let shape_id = if overlaps {
                resolve_shape(doc, run.char_shape_id)?
            } else {
                run.char_shape_id
            };
            next_runs.push(Run::control(shape_id, ctrl));
            cursor += ctrl_len;
        }
    }

    coalesce_text_runs(&mut next_runs);
    Ok(next_runs)
}

fn split_runs_at_char(runs: Vec<Run>, char_offset: usize) -> (Vec<Run>, Vec<Run>) {
    let mut left: Vec<Run> = Vec::new();
    let mut right: Vec<Run> = Vec::new();
    let mut cursor = 0usize;

    for run in runs {
        if !run.text.is_empty() {
            let run_chars = run.text.chars().count();
            let r_start = cursor;
            let r_end = cursor + run_chars;
            if r_end <= char_offset {
                left.push(Run::text(run.char_shape_id, run.text));
            } else if r_start >= char_offset {
                right.push(Run::text(run.char_shape_id, run.text));
            } else {
                let rel = char_offset - r_start;
                let byte_idx = char_to_byte_offset(&run.text, rel);
                if byte_idx > 0 {
                    left.push(Run::text(run.char_shape_id, &run.text[..byte_idx]));
                }
                if byte_idx < run.text.len() {
                    right.push(Run::text(run.char_shape_id, &run.text[byte_idx..]));
                }
            }
            cursor = r_end;
        }
        if let Some(ctrl) = run.control {
            let ctrl_len = control_char_len(&ctrl);
            if cursor < char_offset {
                left.push(Run::control(run.char_shape_id, ctrl));
            } else {
                right.push(Run::control(run.char_shape_id, ctrl));
            }
            cursor += ctrl_len;
        }
    }

    coalesce_text_runs(&mut left);
    coalesce_text_runs(&mut right);
    (left, right)
}

fn text_run_char_len(para: &Paragraph) -> usize {
    para.runs
        .iter()
        .filter(|r| r.control.is_none())
        .map(|r| r.text.chars().count())
        .sum()
}

fn insert_text_preserving_runs_compat(para: &mut Paragraph, char_offset: usize, text: &str) {
    if text.is_empty() {
        return;
    }
    let (mut left, right) = split_runs_at_char(std::mem::take(&mut para.runs), char_offset);
    let cs = left
        .last()
        .or_else(|| right.first())
        .map(|r| r.char_shape_id)
        .unwrap_or(0);
    left.push(Run::text(cs, text));
    left.extend(right);
    coalesce_text_runs(&mut left);
    para.runs = left;
    para.line_segs.clear();
}

fn delete_text_preserving_runs_compat(para: &mut Paragraph, char_offset: usize, char_len: usize) {
    if char_len == 0 {
        return;
    }
    let (mut left, rest) = split_runs_at_char(std::mem::take(&mut para.runs), char_offset);
    let (removed, right) = split_runs_at_char(rest, char_len);
    for run in removed {
        if run.control.is_some() {
            left.push(run);
        }
    }
    left.extend(right);
    coalesce_text_runs(&mut left);
    para.runs = left;
    para.line_segs.clear();
}

fn cell_ref_at_path<'a>(
    doc: &'a Document,
    section: usize,
    para: usize,
    cell_path: &[HwpCellPathStep],
) -> Result<&'a TableCell, ConsorsOfficeError> {
    let Some(last) = cell_path.last() else {
        return Err(invalid_arg("셀 경로가 비어 있습니다."));
    };
    let prefix = &cell_path[..cell_path.len() - 1];
    let parent_para = super::session::paragraph_at_cell_path(doc, section, para, prefix)?;
    let tbl = parent_para
        .tables()
        .nth(last.control_index)
        .ok_or_else(|| {
            invalid_arg(format!(
                "표 컨트롤({})을 찾을 수 없습니다.",
                last.control_index
            ))
        })?;
    let cols = usize::from(tbl.col_count.max(1));
    let row = last.cell_index / cols;
    let col = last.cell_index % cols;
    if row >= tbl.rows.len() || col >= cols {
        return Err(invalid_arg(format!(
            "표 셀 위치({row},{col})가 범위를 벗어났습니다."
        )));
    }
    if let Some(exact) = tbl
        .rows
        .iter()
        .flat_map(|r| r.cells.iter())
        .find(|c| usize::from(c.row) == row && usize::from(c.col) == col)
    {
        return Ok(exact);
    }
    tbl.rows
        .iter()
        .flat_map(|r| r.cells.iter())
        .find(|c| {
            let r0 = usize::from(c.row);
            let c0 = usize::from(c.col);
            let rs = usize::from(c.row_span.max(1));
            let cs = usize::from(c.col_span.max(1));
            row >= r0 && row < r0 + rs && col >= c0 && col < c0 + cs
        })
        .ok_or_else(|| invalid_arg(format!("표 셀({row},{col})을 찾을 수 없습니다.")))
}

fn cell_mut_at_path<'a>(
    doc: &'a mut Document,
    section: usize,
    para: usize,
    cell_path: &[HwpCellPathStep],
) -> Result<&'a mut TableCell, ConsorsOfficeError> {
    let Some(last) = cell_path.last() else {
        return Err(invalid_arg("셀 경로가 비어 있습니다."));
    };
    let prefix = &cell_path[..cell_path.len() - 1];
    let parent_para = super::session::paragraph_at_cell_path_mut(doc, section, para, prefix)?;
    let tbl = parent_para
        .tables_mut()
        .nth(last.control_index)
        .ok_or_else(|| {
            invalid_arg(format!(
                "표 컨트롤({})을 찾을 수 없습니다.",
                last.control_index
            ))
        })?;
    let cols = usize::from(tbl.col_count.max(1));
    let row = last.cell_index / cols;
    let col = last.cell_index % cols;
    if row >= tbl.rows.len() || col >= cols {
        return Err(invalid_arg(format!(
            "표 셀 위치({row},{col})가 범위를 벗어났습니다."
        )));
    }
    let mut found: Option<(usize, usize)> = None;
    'exact: for (ri, trow) in tbl.rows.iter().enumerate() {
        for (ci, cell) in trow.cells.iter().enumerate() {
            if usize::from(cell.row) == row && usize::from(cell.col) == col {
                found = Some((ri, ci));
                break 'exact;
            }
        }
    }
    if found.is_none() {
        'span: for (ri, trow) in tbl.rows.iter().enumerate() {
            for (ci, cell) in trow.cells.iter().enumerate() {
                let r0 = usize::from(cell.row);
                let c0 = usize::from(cell.col);
                let rs = usize::from(cell.row_span.max(1));
                let cs = usize::from(cell.col_span.max(1));
                if row >= r0 && row < r0 + rs && col >= c0 && col < c0 + cs {
                    found = Some((ri, ci));
                    break 'span;
                }
            }
        }
    }
    let (ri, ci) =
        found.ok_or_else(|| invalid_arg(format!("표 셀({row},{col})을 찾을 수 없습니다.")))?;
    Ok(&mut tbl.rows[ri].cells[ci])
}

fn table_ref_at_path<'a>(
    doc: &'a Document,
    section: usize,
    para: usize,
    cell_path: &[HwpCellPathStep],
) -> Result<&'a Table, ConsorsOfficeError> {
    let Some(last) = cell_path.last() else {
        return Err(invalid_arg("셀 경로가 비어 있습니다."));
    };
    let prefix = &cell_path[..cell_path.len() - 1];
    let parent_para = super::session::paragraph_at_cell_path(doc, section, para, prefix)?;
    parent_para.tables().nth(last.control_index).ok_or_else(|| {
        invalid_arg(format!(
            "표 컨트롤({})을 찾을 수 없습니다.",
            last.control_index
        ))
    })
}

fn table_mut_at_path<'a>(
    doc: &'a mut Document,
    section: usize,
    para: usize,
    cell_path: &[HwpCellPathStep],
) -> Result<&'a mut Table, ConsorsOfficeError> {
    let Some(last) = cell_path.last() else {
        return Err(invalid_arg("셀 경로가 비어 있습니다."));
    };
    let prefix = &cell_path[..cell_path.len() - 1];
    let parent_para = super::session::paragraph_at_cell_path_mut(doc, section, para, prefix)?;
    parent_para
        .tables_mut()
        .nth(last.control_index)
        .ok_or_else(|| {
            invalid_arg(format!(
                "표 컨트롤({})을 찾을 수 없습니다.",
                last.control_index
            ))
        })
}

fn reindex_table_compat(tbl: &mut Table) {
    let total_cols = usize::from(tbl.col_count.max(1));
    let mut occupied: Vec<Vec<bool>> = vec![vec![false; total_cols]; tbl.rows.len()];
    for (r_idx, row) in tbl.rows.iter_mut().enumerate() {
        let mut c_cursor = 0usize;
        for cell in &mut row.cells {
            while c_cursor < total_cols && occupied[r_idx][c_cursor] {
                c_cursor += 1;
            }
            cell.row = r_idx as u16;
            cell.col = c_cursor as u16;
            let rs = usize::from(cell.row_span.max(1));
            let cs = usize::from(cell.col_span.max(1));
            for dr in 0..rs {
                for dc in 0..cs {
                    if r_idx + dr < occupied.len() && c_cursor + dc < total_cols {
                        occupied[r_idx + dr][c_cursor + dc] = true;
                    }
                }
            }
            c_cursor += cs;
        }
    }
}

fn resolve_body_para(
    doc: &Document,
    section: usize,
    para: usize,
) -> Result<&Paragraph, ConsorsOfficeError> {
    let sec = doc.sections.get(section).ok_or_else(|| {
        invalid_arg(format!(
            "구역 번호({section})가 범위를 벗어났습니다(구역 수: {}).",
            doc.sections.len()
        ))
    })?;
    sec.paragraphs.get(para).ok_or_else(|| {
        invalid_arg(format!(
            "문단 번호({para})가 범위를 벗어났습니다(문단 수: {}).",
            sec.paragraphs.len()
        ))
    })
}

fn resolve_cell_ref(
    doc: &Document,
    section: usize,
    para: usize,
    table_index: usize,
    row: usize,
    col: usize,
) -> Result<&TableCell, ConsorsOfficeError> {
    let body_para = resolve_body_para(doc, section, para)?;
    let tbl = body_para.tables().nth(table_index).ok_or_else(|| {
        invalid_arg(format!(
            "표 번호({table_index})가 범위를 벗어났습니다(구역 {section}, 문단 {para})."
        ))
    })?;
    if row >= tbl.rows.len() || col >= usize::from(tbl.col_count) {
        return Err(invalid_arg(format!(
            "표 셀 위치({row},{col})가 범위를 벗어났습니다(행: {}, 열: {}).",
            tbl.rows.len(),
            tbl.col_count
        )));
    }
    if let Some(exact) = tbl
        .rows
        .iter()
        .flat_map(|r| r.cells.iter())
        .find(|c| usize::from(c.row) == row && usize::from(c.col) == col)
    {
        return Ok(exact);
    }
    tbl.rows
        .iter()
        .flat_map(|r| r.cells.iter())
        .find(|c| {
            let r0 = usize::from(c.row);
            let c0 = usize::from(c.col);
            let rs = usize::from(c.row_span.max(1));
            let cs = usize::from(c.col_span.max(1));
            row >= r0 && row < r0 + rs && col >= c0 && col < c0 + cs
        })
        .ok_or_else(|| {
            invalid_arg(format!(
                "표 셀({row},{col})을 찾을 수 없습니다(구역 {section}, 문단 {para}, 표 {table_index})."
            ))
        })
}

fn resolve_cell_mut(
    doc: &mut Document,
    section: usize,
    para: usize,
    table_index: usize,
    row: usize,
    col: usize,
) -> Result<&mut TableCell, ConsorsOfficeError> {
    let sec = doc
        .sections
        .get_mut(section)
        .ok_or_else(|| invalid_arg(format!("구역 번호({section})가 범위를 벗어났습니다.")))?;
    let body_para = sec
        .paragraphs
        .get_mut(para)
        .ok_or_else(|| invalid_arg(format!("문단 번호({para})가 범위를 벗어났습니다.")))?;
    let tbl = body_para.tables_mut().nth(table_index).ok_or_else(|| {
        invalid_arg(format!(
            "표 번호({table_index})가 범위를 벗어났습니다(구역 {section}, 문단 {para})."
        ))
    })?;
    if row >= tbl.rows.len() || col >= usize::from(tbl.col_count) {
        return Err(invalid_arg(format!(
            "표 셀 위치({row},{col})가 범위를 벗어났습니다(행: {}, 열: {}).",
            tbl.rows.len(),
            tbl.col_count
        )));
    }
    let mut found_pos: Option<(usize, usize)> = None;
    for (ri, trow) in tbl.rows.iter().enumerate() {
        for (ci, cell) in trow.cells.iter().enumerate() {
            if usize::from(cell.row) == row && usize::from(cell.col) == col {
                found_pos = Some((ri, ci));
                break;
            }
        }
        if found_pos.is_some() {
            break;
        }
    }
    if found_pos.is_none() {
        'scan: for (ri, trow) in tbl.rows.iter().enumerate() {
            for (ci, cell) in trow.cells.iter().enumerate() {
                let r0 = usize::from(cell.row);
                let c0 = usize::from(cell.col);
                let rs = usize::from(cell.row_span.max(1));
                let cs = usize::from(cell.col_span.max(1));
                if row >= r0 && row < r0 + rs && col >= c0 && col < c0 + cs {
                    found_pos = Some((ri, ci));
                    break 'scan;
                }
            }
        }
    }
    let (ri, ci) = found_pos.ok_or_else(|| {
        invalid_arg(format!(
            "표 셀({row},{col})을 찾을 수 없습니다(구역 {section}, 문단 {para}, 표 {table_index})."
        ))
    })?;
    Ok(&mut tbl.rows[ri].cells[ci])
}

fn char_shape_id_at(para: &Paragraph, char_offset: usize) -> Result<u16, ConsorsOfficeError> {
    let total = paragraph_text_char_len(para);
    if char_offset > total {
        return Err(invalid_arg(format!(
            "문자 위치({char_offset})가 문단 길이({total})를 벗어났습니다."
        )));
    }
    let mut cursor = 0usize;
    let mut last_id = para.runs.first().map_or(0u16, |r| r.char_shape_id);
    for run in &para.runs {
        let len = run.text.chars().count() + run.control.as_ref().map_or(0, control_char_len);
        if len > 0 {
            last_id = run.char_shape_id;
            if char_offset < cursor + len {
                return Ok(run.char_shape_id);
            }
        }
        cursor += len;
    }
    Ok(last_id)
}

fn underline_type_str(kind: UnderlineKind) -> &'static str {
    match kind {
        UnderlineKind::None => "None",
        UnderlineKind::Bottom => "Bottom",
        UnderlineKind::Center => "Center",
        UnderlineKind::Top => "Top",
    }
}

fn alignment_str(alignment: Alignment) -> &'static str {
    match alignment {
        Alignment::Justify => "justify",
        Alignment::Left => "left",
        Alignment::Right => "right",
        Alignment::Center => "center",
        Alignment::Distribute => "distribute",
        Alignment::DistributeSpace => "division",
    }
}

fn line_spacing_type_str(kind: LineSpacingKind) -> &'static str {
    match kind {
        LineSpacingKind::Percent => "Percent",
        LineSpacingKind::Fixed => "Fixed",
        LineSpacingKind::BetweenLines => "SpaceOnly",
        LineSpacingKind::AtLeast => "Minimum",
    }
}

fn line_spacing_kind_lower(kind: LineSpacingKind) -> &'static str {
    match kind {
        LineSpacingKind::Percent => "percent",
        LineSpacingKind::Fixed => "fixed",
        LineSpacingKind::BetweenLines => "betweenLines",
        LineSpacingKind::AtLeast => "atLeast",
    }
}

fn head_type_str(kind: HeadingKind) -> &'static str {
    match kind {
        HeadingKind::None => "None",
        HeadingKind::Outline => "Outline",
        HeadingKind::Number => "Number",
        HeadingKind::Bullet => "Bullet",
    }
}

fn heading_kind_lower(kind: HeadingKind) -> &'static str {
    match kind {
        HeadingKind::None => "none",
        HeadingKind::Outline => "outline",
        HeadingKind::Number => "number",
        HeadingKind::Bullet => "bullet",
    }
}

fn serialize_char_props(doc: &Document, char_shape_id: u16) -> Result<String, ConsorsOfficeError> {
    let cs = doc.doc_info.char_shape(char_shape_id);
    let color_hex = cs.text_color.to_css_hex();
    let shade_hex = cs.shade_color.map(ColorRef::to_css_hex);
    let font_name = doc.doc_info.font_name(cs.font_ids[0]).to_string();
    let payload = CharPropertiesPayload {
        char_shape_id: cs.id,
        bold: cs.bold,
        italic: cs.italic,
        underline: !matches!(cs.underline, UnderlineKind::None),
        underline_type: underline_type_str(cs.underline),
        underline_shape: cs.underline_shape.to_hwp5(),
        underline_color: cs.underline_color.to_css_hex(),
        strikethrough: cs.strikeout,
        strikeout: cs.strikeout,
        strike_shape: cs.strikeout_shape.to_hwp5(),
        strike_color: cs.strikeout_color.to_css_hex(),
        font_name,
        font_size: cs.base_size.raw(),
        font_size_pt: cs.base_size.to_pt(),
        text_color: color_hex.clone(),
        color_hex,
        shade_color: shade_hex.clone(),
        shade_color_hex: shade_hex,
        superscript: cs.superscript,
        subscript: cs.subscript,
        kerning: cs.use_kerning,
        emboss: cs.emboss,
        engrave: cs.engrave,
        outline_type: cs.outline_type.to_hwp5(),
        shadow_type: cs.shadow_type.to_hwp5(),
        shadow_color: cs.shadow_color.to_css_hex(),
        shadow_offset_x: cs.shadow_offset_x,
        shadow_offset_y: cs.shadow_offset_y,
        emphasis_dot: cs.sym_mark.to_hwp5(),
        spacing_percent: cs.spacing_percent,
        ratio_percent: cs.ratio_percent,
    };
    serde_json::to_string(&payload).map_err(|err| {
        ConsorsOfficeError::CorruptedContainer(format!("글자 속성 직렬화 오류: {err}"))
    })
}

fn serialize_para_props(doc: &Document, para: &Paragraph) -> Result<String, ConsorsOfficeError> {
    let ps = doc.doc_info.para_shape(para.para_shape_id);
    let heading_level = if matches!(ps.heading_kind, HeadingKind::None) {
        0
    } else {
        ps.heading_level.saturating_add(1)
    };
    let payload = ParaPropertiesPayload {
        para_shape_id: para.para_shape_id,
        style_id: para.style_id,
        alignment: alignment_str(ps.alignment),
        line_spacing: ps.line_spacing_value,
        line_spacing_type: line_spacing_type_str(ps.line_spacing_kind),
        line_spacing_kind: line_spacing_kind_lower(ps.line_spacing_kind),
        indent: ps.indent.raw(),
        indent_hu: ps.indent.raw(),
        indent_pt: ps.indent.to_pt(),
        margin_left: ps.margin_left.raw(),
        margin_left_hu: ps.margin_left.raw(),
        margin_left_pt: ps.margin_left.to_pt(),
        margin_right: ps.margin_right.raw(),
        margin_right_hu: ps.margin_right.raw(),
        margin_right_pt: ps.margin_right.to_pt(),
        spacing_before: ps.space_before.raw(),
        space_before_hu: ps.space_before.raw(),
        space_before_pt: ps.space_before.to_pt(),
        spacing_after: ps.space_after.raw(),
        space_after_hu: ps.space_after.raw(),
        space_after_pt: ps.space_after.to_pt(),
        head_type: head_type_str(ps.heading_kind),
        heading_kind: heading_kind_lower(ps.heading_kind),
        para_level: ps.heading_level,
        heading_level,
        numbering_id: ps.heading_id,
        widow_orphan: ps.widow_orphan,
        keep_with_next: ps.keep_with_next,
        keep_lines: ps.keep_lines_together,
        keep_lines_together: ps.keep_lines_together,
        page_break_before: ps.page_break_before,
        vertical_align: ps.vertical_align.to_hwp5(),
    };
    serde_json::to_string(&payload).map_err(|err| {
        ConsorsOfficeError::CorruptedContainer(format!("문단 속성 직렬화 오류: {err}"))
    })
}

fn validate_char_range(
    para_len: usize,
    start_char: usize,
    end_char: usize,
) -> Result<(), ConsorsOfficeError> {
    if start_char > para_len {
        return Err(invalid_arg(format!(
            "startChar({start_char})가 문단 길이({para_len})를 벗어났습니다."
        )));
    }
    if end_char < start_char {
        return Err(invalid_arg(format!(
            "endChar({end_char})는 startChar({start_char}) 이상이어야 합니다."
        )));
    }
    if end_char > para_len {
        return Err(invalid_arg(format!(
            "endChar({end_char})가 문단 길이({para_len})를 벗어났습니다."
        )));
    }
    Ok(())
}

impl HwpEditorSession {
    /// Stages a document mutation on a cloned [`Document`] so budget/validation failures leave
    /// `self.editor()` (`doc_info`, `revision`, undo/redo stacks, lossless envelope) completely
    /// untouched, then commits the staged document inside a [`crate::hwp_engine::rhwp_compat::DocumentCore`] transaction
    /// so `undo()`/`redo()`, nested transactions, and `run_mutation` memory-cap rollbacks all
    /// observe a proper undo frame.
    fn commit_staged_doc_mutation<R>(
        &mut self,
        label: &str,
        section: usize,
        first_para: usize,
        mutate: impl FnOnce(&mut Document) -> Result<R, ConsorsOfficeError>,
    ) -> Result<R, ConsorsOfficeError> {
        let mut staged = self.editor().document().clone();
        let result = mutate(&mut staged)?;
        let final_para_shape_id = staged
            .sections
            .get(section)
            .and_then(|sec| sec.paragraphs.get(first_para))
            .map(|p| p.para_shape_id)
            .ok_or_else(|| {
                invalid_arg(format!(
                    "구역({section})/문단({first_para})을 찾을 수 없습니다."
                ))
            })?;
        let core = self.editor_mut().core_mut();
        core.begin_transaction(label);
        *core.document_mut() = staged;
        if let Err(err) = core.execute(crate::hwp_engine::rhwp_compat::EditCommand::SetParaShape {
            section,
            paragraph: first_para,
            para_shape_id: final_para_shape_id,
        }) {
            let _ = core.rollback_transaction();
            return Err(super::session::map_session_command_error(err));
        }
        if let Err(err) = core.commit_transaction() {
            let _ = core.rollback_transaction();
            return Err(super::session::map_session_command_error(err));
        }
        Ok(result)
    }

    /// Applies all extended character formatting properties to a body paragraph `[startChar..endChar]`
    /// with run boundary splitting, shape deduplication, and PD-262 Fail-Closed caps.
    pub fn apply_char_format_extended(
        &mut self,
        spec_json: &str,
    ) -> Result<String, ConsorsOfficeError> {
        let map = parse_spec_object(spec_json, "글자 서식")?;
        let section = opt_usize(
            &map,
            &["section", "sectionIndex", "section_index"],
            "section",
        )?
        .unwrap_or(0);
        let para = opt_usize(
            &map,
            &["paragraph", "para", "paraIndex", "para_index"],
            "paragraph",
        )?
        .ok_or_else(|| invalid_arg("JSON 'paragraph' 필드가 필요합니다."))?;
        let start_char =
            opt_usize(&map, &["startChar", "start_char", "from"], "startChar")?.unwrap_or(0);
        let end_opt = opt_usize(&map, &["endChar", "end_char", "to"], "endChar")?;
        let len_opt = opt_usize(&map, &["lenChars", "len_chars", "length"], "lenChars")?;
        let patch = parse_char_patch(&map)?;

        let (para_len, saved_runs) = {
            let p = resolve_body_para(self.editor().document(), section, para)?;
            (paragraph_text_char_len(p), p.runs.clone())
        };
        let end_char = match (end_opt, len_opt) {
            (Some(end), _) => end,
            (None, Some(len)) => start_char
                .checked_add(len)
                .ok_or_else(|| invalid_arg("startChar + lenChars 오버플로입니다."))?,
            (None, None) => para_len,
        };
        validate_char_range(para_len, start_char, end_char)?;

        self.commit_staged_doc_mutation("글자 서식 적용", section, para, |doc| {
            let updated = apply_char_patch_to_runs(doc, saved_runs, start_char, end_char, &patch)?;
            doc.sections[section].paragraphs[para].runs = updated;
            doc.sections[section].paragraphs[para].line_segs.clear();
            Ok(())
        })?;
        let revision = self.editor().revision();
        Ok(format!("{{\"ok\":true,\"revision\":{revision}}}"))
    }

    /// Applies all extended paragraph formatting properties to a body paragraph or inclusive
    /// `[startPara..=endPara]` range with shape deduplication and PD-262 Fail-Closed caps.
    pub fn apply_para_format_extended(
        &mut self,
        spec_json: &str,
    ) -> Result<String, ConsorsOfficeError> {
        let map = parse_spec_object(spec_json, "문단 서식")?;
        let section = opt_usize(
            &map,
            &["section", "sectionIndex", "section_index"],
            "section",
        )?
        .unwrap_or(0);
        let single_para = opt_usize(
            &map,
            &["paragraph", "para", "paraIndex", "para_index"],
            "paragraph",
        )?;
        let start_opt = opt_usize(
            &map,
            &["startPara", "start_para", "fromPara", "from_para"],
            "startPara",
        )?;
        let end_opt = opt_usize(
            &map,
            &["endPara", "end_para", "toPara", "to_para"],
            "endPara",
        )?;
        let patch = parse_para_patch(&map)?;

        let (start_p, end_p) = match (start_opt, end_opt, single_para) {
            (Some(s), Some(e), _) => (s, e),
            (Some(s), None, _) => (s, s),
            (None, Some(e), _) => (0, e),
            (None, None, Some(p)) => (p, p),
            (None, None, None) => {
                return Err(invalid_arg(
                    "대상 문단 번호 또는 startPara/endPara 범위가 필요합니다.",
                ));
            }
        };
        if start_p > end_p {
            return Err(invalid_arg(format!(
                "startPara({start_p})는 endPara({end_p}) 이하여야 합니다."
            )));
        }
        let sec_len = self
            .editor()
            .document()
            .sections
            .get(section)
            .ok_or_else(|| invalid_arg(format!("구역 번호({section})가 범위를 벗어났습니다.")))?
            .paragraphs
            .len();
        if end_p >= sec_len {
            return Err(invalid_arg(format!(
                "문단 번호({end_p})가 범위를 벗어났습니다(문단 수: {sec_len})."
            )));
        }
        let range_len = end_p - start_p + 1;
        if range_len > MAX_PARA_FORMAT_RANGE {
            return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                "문단 서식 범위({range_len})가 보안 상한({MAX_PARA_FORMAT_RANGE})을 초과했습니다."
            )));
        }

        // Pre-compute new ParaShape ids before mutating paragraph references so a budget error
        // leaves every paragraph untouched.
        let mut shape_plan: Vec<(u16, ParaShape)> = Vec::new();
        {
            let doc = self.editor().document();
            for p_idx in start_p..=end_p {
                let old_id = doc.sections[section].paragraphs[p_idx].para_shape_id;
                if shape_plan.iter().any(|(id, _)| *id == old_id) {
                    continue;
                }
                let mut ps = doc.doc_info.para_shape(old_id).clone();
                apply_para_patch_fields(&mut ps, &patch);
                shape_plan.push((old_id, ps));
            }
        }
        self.commit_staged_doc_mutation("문단 서식 적용", section, start_p, |doc| {
            let mut id_map: Vec<(u16, u16)> = Vec::with_capacity(shape_plan.len());
            for (old_id, ps) in shape_plan {
                let new_id = intern_para_shape(doc, ps)?;
                id_map.push((old_id, new_id));
            }
            for p in doc.sections[section]
                .paragraphs
                .iter_mut()
                .take(end_p + 1)
                .skip(start_p)
            {
                if let Some((_, new_id)) = id_map.iter().find(|(old, _)| *old == p.para_shape_id) {
                    p.para_shape_id = *new_id;
                    p.line_segs.clear();
                }
            }
            Ok(())
        })?;
        let revision = self.editor().revision();
        Ok(format!("{{\"ok\":true,\"revision\":{revision}}}"))
    }

    /// Applies extended character formatting to `[start_char..end_char]` inside a table cell paragraph.
    #[expect(
        clippy::too_many_arguments,
        reason = "Matches the explicit native IPC table-cell coordinate contract."
    )]
    pub fn apply_char_format_in_cell(
        &mut self,
        section: usize,
        para: usize,
        table_index: usize,
        row: usize,
        col: usize,
        cell_para: usize,
        start_char: usize,
        end_char: usize,
        props_json: &str,
    ) -> Result<String, ConsorsOfficeError> {
        let map = parse_spec_object(props_json, "셀 글자 서식")?;
        let patch = parse_char_patch(&map)?;
        let (cell_para_len, saved_runs) = {
            let cell = resolve_cell_ref(
                self.editor().document(),
                section,
                para,
                table_index,
                row,
                col,
            )?;
            let cp = cell.paragraphs.get(cell_para).ok_or_else(|| {
                invalid_arg(format!(
                    "셀 문단 번호({cell_para})가 범위를 벗어났습니다(문단 수: {}).",
                    cell.paragraphs.len()
                ))
            })?;
            (paragraph_text_char_len(cp), cp.runs.clone())
        };
        validate_char_range(cell_para_len, start_char, end_char)?;

        self.commit_staged_doc_mutation("셀 글자 서식 적용", section, para, |doc| {
            let updated_runs =
                apply_char_patch_to_runs(doc, saved_runs, start_char, end_char, &patch)?;
            let cell = resolve_cell_mut(doc, section, para, table_index, row, col)?;
            let cp = &mut cell.paragraphs[cell_para];
            cp.runs = updated_runs;
            cp.line_segs.clear();
            Ok(())
        })?;
        let revision = self.editor().revision();
        Ok(format!("{{\"ok\":true,\"revision\":{revision}}}"))
    }

    /// Applies extended paragraph formatting to a paragraph inside a table cell.
    #[expect(
        clippy::too_many_arguments,
        reason = "Matches the explicit native IPC table-cell coordinate contract."
    )]
    pub fn apply_para_format_in_cell(
        &mut self,
        section: usize,
        para: usize,
        table_index: usize,
        row: usize,
        col: usize,
        cell_para: usize,
        props_json: &str,
    ) -> Result<String, ConsorsOfficeError> {
        let map = parse_spec_object(props_json, "셀 문단 서식")?;
        let patch = parse_para_patch(&map)?;
        let ps = {
            let doc = self.editor().document();
            let cell = resolve_cell_ref(doc, section, para, table_index, row, col)?;
            let cp = cell.paragraphs.get(cell_para).ok_or_else(|| {
                invalid_arg(format!(
                    "셀 문단 번호({cell_para})가 범위를 벗어났습니다(문단 수: {}).",
                    cell.paragraphs.len()
                ))
            })?;
            let mut next_ps = doc.doc_info.para_shape(cp.para_shape_id).clone();
            apply_para_patch_fields(&mut next_ps, &patch);
            next_ps
        };

        self.commit_staged_doc_mutation("셀 문단 서식 적용", section, para, |doc| {
            let new_id = intern_para_shape(doc, ps)?;
            let cell = resolve_cell_mut(doc, section, para, table_index, row, col)?;
            let cp = &mut cell.paragraphs[cell_para];
            cp.para_shape_id = new_id;
            cp.line_segs.clear();
            Ok(())
        })?;
        let revision = self.editor().revision();
        Ok(format!("{{\"ok\":true,\"revision\":{revision}}}"))
    }

    /// Splits a paragraph inside a table cell at `char_offset`, preserving runs and style IDs.
    #[expect(
        clippy::too_many_arguments,
        reason = "Matches the explicit native IPC table-cell coordinate contract."
    )]
    pub fn split_paragraph_in_cell(
        &mut self,
        section: usize,
        para: usize,
        table_index: usize,
        row: usize,
        col: usize,
        cell_para: usize,
        char_offset: usize,
    ) -> Result<String, ConsorsOfficeError> {
        {
            let cell = resolve_cell_ref(
                self.editor().document(),
                section,
                para,
                table_index,
                row,
                col,
            )?;
            if cell.paragraphs.len() >= MAX_CELL_PARAGRAPHS {
                return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                    "셀 내 문단 수가 보안 상한({MAX_CELL_PARAGRAPHS})을 초과했습니다."
                )));
            }
            let cp = cell.paragraphs.get(cell_para).ok_or_else(|| {
                invalid_arg(format!(
                    "셀 문단 번호({cell_para})가 범위를 벗어났습니다(문단 수: {}).",
                    cell.paragraphs.len()
                ))
            })?;
            let len = paragraph_text_char_len(cp);
            if char_offset > len {
                return Err(invalid_arg(format!(
                    "charOffset({char_offset})가 셀 문단 길이({len})를 벗어났습니다."
                )));
            }
        }

        let count =
            self.commit_staged_doc_mutation("셀 문단 나누기", section, para, |doc| {
                let cell = resolve_cell_mut(doc, section, para, table_index, row, col)?;
                let old_para = &mut cell.paragraphs[cell_para];
                let para_shape_id = old_para.para_shape_id;
                let style_id = old_para.style_id;
                let taken = std::mem::take(&mut old_para.runs);
                let (left_runs, right_runs) = split_runs_at_char(taken, char_offset);
                old_para.runs = left_runs;
                old_para.line_segs.clear();
                let tail = Paragraph {
                    id: 0,
                    para_shape_id,
                    style_id,
                    page_break: false,
                    column_break: false,
                    runs: right_runs,
                    line_segs: Vec::new(),
                };
                cell.paragraphs.insert(cell_para + 1, tail);
                Ok(cell.paragraphs.len())
            })?;
        let revision = self.editor().revision();
        Ok(format!(
            "{{\"ok\":true,\"revision\":{revision},\"cellPara\":{},\"paragraphCount\":{count}}}",
            cell_para + 1
        ))
    }

    /// Merges `cell_para + 1` into `cell_para` inside a table cell, coalescing adjacent runs.
    pub fn merge_paragraph_in_cell(
        &mut self,
        section: usize,
        para: usize,
        table_index: usize,
        row: usize,
        col: usize,
        cell_para: usize,
    ) -> Result<String, ConsorsOfficeError> {
        {
            let cell = resolve_cell_ref(
                self.editor().document(),
                section,
                para,
                table_index,
                row,
                col,
            )?;
            if cell_para.saturating_add(1) >= cell.paragraphs.len() {
                return Err(invalid_arg(format!(
                    "병합할 다음 셀 문단({})이 없습니다(문단 수: {}).",
                    cell_para + 1,
                    cell.paragraphs.len()
                )));
            }
        }

        let (merge_offset, count) =
            self.commit_staged_doc_mutation("셀 문단 합치기", section, para, |doc| {
                let cell = resolve_cell_mut(doc, section, para, table_index, row, col)?;
                let next_para = cell.paragraphs.remove(cell_para + 1);
                let target = &mut cell.paragraphs[cell_para];
                let merge_offset = paragraph_text_char_len(target);
                target.runs.extend(next_para.runs);
                coalesce_text_runs(&mut target.runs);
                target.line_segs.clear();
                Ok((merge_offset, cell.paragraphs.len()))
            })?;
        let revision = self.editor().revision();
        Ok(format!(
            "{{\"ok\":true,\"revision\":{revision},\"cellPara\":{cell_para},\"charOffset\":{merge_offset},\"paragraphCount\":{count}}}"
        ))
    }

    /// Resolves rendered cell bounding boxes for a cell-addressed path (nested tables).
    pub fn get_table_cell_bboxes_at_path(
        &self,
        section: usize,
        para: usize,
        cell_path: &[HwpCellPathStep],
    ) -> Result<Vec<Value>, ConsorsOfficeError> {
        if cell_path.is_empty() {
            return Err(invalid_arg("셀 경로가 비어 있습니다."));
        }
        super::nested_layout::table_cell_bboxes_at_path(self.editor(), section, para, cell_path)?
            .ok_or_else(|| invalid_arg("셀 경로에 표 주소가 없습니다."))
    }

    /// Inserts text into a cell paragraph addressed by a full cell path.
    pub fn insert_text_in_cell_at_path(
        &mut self,
        section: usize,
        para: usize,
        cell_path: &[HwpCellPathStep],
        char_offset: usize,
        text: &str,
    ) -> Result<String, ConsorsOfficeError> {
        if cell_path.is_empty() {
            return Err(invalid_arg("셀 경로가 비어 있습니다."));
        }
        if text.len() > MAX_TABLE_CELL_TEXT_BYTES {
            return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                "셀 텍스트({}바이트)가 허용 상한({MAX_TABLE_CELL_TEXT_BYTES}바이트)을 초과했습니다.",
                text.len()
            )));
        }
        let max_off = {
            let doc = self.editor().document();
            let cp = super::session::paragraph_at_cell_path(doc, section, para, cell_path)?;
            text_run_char_len(cp)
        };
        if char_offset > max_off {
            return Err(invalid_arg(format!(
                "charOffset({char_offset})가 셀 문단 길이({max_off})를 벗어났습니다."
            )));
        }
        self.commit_staged_doc_mutation("셀 텍스트 입력", section, para, |doc| {
            let cp = super::session::paragraph_at_cell_path_mut(doc, section, para, cell_path)?;
            insert_text_preserving_runs_compat(cp, char_offset, text);
            Ok(())
        })?;
        let revision = self.editor().revision();
        Ok(format!("{{\"ok\":true,\"revision\":{revision}}}"))
    }

    /// Deletes characters from a cell paragraph addressed by a full cell path.
    pub fn delete_text_in_cell_at_path(
        &mut self,
        section: usize,
        para: usize,
        cell_path: &[HwpCellPathStep],
        char_offset: usize,
        len: usize,
    ) -> Result<String, ConsorsOfficeError> {
        if cell_path.is_empty() {
            return Err(invalid_arg("셀 경로가 비어 있습니다."));
        }
        let max_off = {
            let doc = self.editor().document();
            let cp = super::session::paragraph_at_cell_path(doc, section, para, cell_path)?;
            text_run_char_len(cp)
        };
        let end = char_offset
            .checked_add(len)
            .ok_or_else(|| invalid_arg("charOffset + len 오버플로입니다."))?;
        if end > max_off {
            return Err(invalid_arg(format!(
                "삭제 범위 {char_offset}..{end}가 셀 문단 길이({max_off})를 벗어났습니다."
            )));
        }
        self.commit_staged_doc_mutation("셀 텍스트 삭제", section, para, |doc| {
            let cp = super::session::paragraph_at_cell_path_mut(doc, section, para, cell_path)?;
            delete_text_preserving_runs_compat(cp, char_offset, len);
            Ok(())
        })?;
        let revision = self.editor().revision();
        Ok(format!("{{\"ok\":true,\"revision\":{revision}}}"))
    }

    /// Splits a cell paragraph addressed by a full cell path at `char_offset`.
    pub fn split_paragraph_in_cell_at_path(
        &mut self,
        section: usize,
        para: usize,
        cell_path: &[HwpCellPathStep],
        char_offset: usize,
    ) -> Result<String, ConsorsOfficeError> {
        let Some(last) = cell_path.last() else {
            return Err(invalid_arg("셀 경로가 비어 있습니다."));
        };
        let target_para_idx = last.para_index;
        {
            let doc = self.editor().document();
            let cell = cell_ref_at_path(doc, section, para, cell_path)?;
            if cell.paragraphs.len() >= MAX_CELL_PARAGRAPHS {
                return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                    "셀 내 문단 수가 보안 상한({MAX_CELL_PARAGRAPHS})을 초과했습니다."
                )));
            }
            let cp = cell.paragraphs.get(target_para_idx).ok_or_else(|| {
                invalid_arg(format!(
                    "셀 문단 번호({target_para_idx})가 범위를 벗어났습니다(문단 수: {}).",
                    cell.paragraphs.len()
                ))
            })?;
            let len = paragraph_text_char_len(cp);
            if char_offset > len {
                return Err(invalid_arg(format!(
                    "charOffset({char_offset})가 셀 문단 길이({len})를 벗어났습니다."
                )));
            }
        }
        let count =
            self.commit_staged_doc_mutation("셀 문단 나누기", section, para, |doc| {
                let cell = cell_mut_at_path(doc, section, para, cell_path)?;
                let old_para = &mut cell.paragraphs[target_para_idx];
                let para_shape_id = old_para.para_shape_id;
                let style_id = old_para.style_id;
                let taken = std::mem::take(&mut old_para.runs);
                let (left_runs, right_runs) = split_runs_at_char(taken, char_offset);
                old_para.runs = left_runs;
                old_para.line_segs.clear();
                let tail = Paragraph {
                    id: 0,
                    para_shape_id,
                    style_id,
                    page_break: false,
                    column_break: false,
                    runs: right_runs,
                    line_segs: Vec::new(),
                };
                cell.paragraphs.insert(target_para_idx + 1, tail);
                Ok(cell.paragraphs.len())
            })?;
        let revision = self.editor().revision();
        Ok(format!(
            "{{\"ok\":true,\"revision\":{revision},\"cellPara\":{},\"paragraphCount\":{count}}}",
            target_para_idx + 1
        ))
    }

    /// Merges the next paragraph into the target cell paragraph addressed by a full cell path.
    pub fn merge_paragraph_in_cell_at_path(
        &mut self,
        section: usize,
        para: usize,
        cell_path: &[HwpCellPathStep],
    ) -> Result<String, ConsorsOfficeError> {
        let Some(last) = cell_path.last() else {
            return Err(invalid_arg("셀 경로가 비어 있습니다."));
        };
        let cell_para = last.para_index;
        {
            let doc = self.editor().document();
            let cell = cell_ref_at_path(doc, section, para, cell_path)?;
            if cell_para.saturating_add(1) >= cell.paragraphs.len() {
                return Err(invalid_arg(format!(
                    "병합할 다음 셀 문단({})이 없습니다(문단 수: {}).",
                    cell_para + 1,
                    cell.paragraphs.len()
                )));
            }
        }
        let (merge_offset, count) =
            self.commit_staged_doc_mutation("셀 문단 합치기", section, para, |doc| {
                let cell = cell_mut_at_path(doc, section, para, cell_path)?;
                let next_para = cell.paragraphs.remove(cell_para + 1);
                let target = &mut cell.paragraphs[cell_para];
                let merge_offset = paragraph_text_char_len(target);
                target.runs.extend(next_para.runs);
                coalesce_text_runs(&mut target.runs);
                target.line_segs.clear();
                Ok((merge_offset, cell.paragraphs.len()))
            })?;
        let revision = self.editor().revision();
        Ok(format!(
            "{{\"ok\":true,\"revision\":{revision},\"cellPara\":{cell_para},\"charOffset\":{merge_offset},\"paragraphCount\":{count}}}"
        ))
    }

    /// Inserts a row into the innermost table addressed by a cell path.
    pub fn insert_table_row_at_path(
        &mut self,
        section: usize,
        para: usize,
        cell_path: &[HwpCellPathStep],
        at_row: usize,
    ) -> Result<String, ConsorsOfficeError> {
        let (rows, cols) =
            self.commit_staged_doc_mutation("표 줄 추가", section, para, |doc| {
                let tbl = table_mut_at_path(doc, section, para, cell_path)?;
                let pos = at_row.min(tbl.rows.len());
                let col_w = HwpUnit::new(tbl.width.raw() / i32::from(tbl.col_count.max(1)));
                let cells = (0..tbl.col_count)
                    .map(|c| TableCell::simple(c, pos as u16, col_w, ""))
                    .collect();
                tbl.rows.insert(pos, TableRow { cells });
                tbl.row_count = tbl.rows.len() as u16;
                reindex_table_compat(tbl);
                Ok((tbl.rows.len(), usize::from(tbl.col_count)))
            })?;
        let revision = self.editor().revision();
        Ok(format!(
            "{{\"ok\":true,\"revision\":{revision},\"rowCount\":{rows},\"colCount\":{cols},\"cellCount\":{}}}",
            rows * cols
        ))
    }

    /// Deletes a row from the innermost table addressed by a cell path.
    pub fn delete_table_row_at_path(
        &mut self,
        section: usize,
        para: usize,
        cell_path: &[HwpCellPathStep],
        row: usize,
    ) -> Result<String, ConsorsOfficeError> {
        let (rows, cols) =
            self.commit_staged_doc_mutation("표 줄 지우기", section, para, |doc| {
                let tbl = table_mut_at_path(doc, section, para, cell_path)?;
                if row >= tbl.rows.len() || tbl.rows.len() <= 1 {
                    return Err(invalid_arg(format!("표 줄({row})을 지울 수 없습니다.")));
                }
                for (r_idx, r) in tbl.rows.iter_mut().enumerate() {
                    if r_idx < row {
                        for cell in &mut r.cells {
                            if r_idx + usize::from(cell.row_span) > row && cell.row_span > 1 {
                                cell.row_span -= 1;
                            }
                        }
                    }
                }
                tbl.rows.remove(row);
                tbl.row_count = tbl.rows.len() as u16;
                reindex_table_compat(tbl);
                Ok((tbl.rows.len(), usize::from(tbl.col_count)))
            })?;
        let revision = self.editor().revision();
        Ok(format!(
            "{{\"ok\":true,\"revision\":{revision},\"rowCount\":{rows},\"colCount\":{cols},\"cellCount\":{}}}",
            rows * cols
        ))
    }

    /// Inserts a column into the innermost table addressed by a cell path.
    pub fn insert_table_column_at_path(
        &mut self,
        section: usize,
        para: usize,
        cell_path: &[HwpCellPathStep],
        at_col: usize,
    ) -> Result<String, ConsorsOfficeError> {
        let (rows, cols) =
            self.commit_staged_doc_mutation("표 칸 추가", section, para, |doc| {
                let tbl = table_mut_at_path(doc, section, para, cell_path)?;
                let new_cols = tbl.col_count + 1;
                let col_w = HwpUnit::new(tbl.width.raw() / i32::from(new_cols.max(1)));
                for (ri, row) in tbl.rows.iter_mut().enumerate() {
                    let pos = at_col.min(row.cells.len());
                    row.cells
                        .insert(pos, TableCell::simple(pos as u16, ri as u16, col_w, ""));
                    for c in &mut row.cells {
                        c.width = HwpUnit::new(col_w.raw() * i32::from(c.col_span.max(1)));
                    }
                }
                tbl.col_count = new_cols;
                reindex_table_compat(tbl);
                Ok((tbl.rows.len(), usize::from(tbl.col_count)))
            })?;
        let revision = self.editor().revision();
        Ok(format!(
            "{{\"ok\":true,\"revision\":{revision},\"rowCount\":{rows},\"colCount\":{cols},\"cellCount\":{}}}",
            rows * cols
        ))
    }

    /// Deletes a column from the innermost table addressed by a cell path.
    pub fn delete_table_column_at_path(
        &mut self,
        section: usize,
        para: usize,
        cell_path: &[HwpCellPathStep],
        col: usize,
    ) -> Result<String, ConsorsOfficeError> {
        let (rows, cols) =
            self.commit_staged_doc_mutation("표 칸 지우기", section, para, |doc| {
                let tbl = table_mut_at_path(doc, section, para, cell_path)?;
                if col >= usize::from(tbl.col_count) || tbl.col_count <= 1 {
                    return Err(invalid_arg(format!("표 칸({col})을 지울 수 없습니다.")));
                }
                for row in &mut tbl.rows {
                    let mut removed = false;
                    if let Some(pos) = row.cells.iter().position(|c| usize::from(c.col) == col) {
                        if row.cells[pos].col_span > 1 {
                            row.cells[pos].col_span -= 1;
                        } else {
                            row.cells.remove(pos);
                        }
                        removed = true;
                    }
                    if !removed {
                        for c in &mut row.cells {
                            let start = usize::from(c.col);
                            let end = start + usize::from(c.col_span.max(1));
                            if col > start && col < end && c.col_span > 1 {
                                c.col_span -= 1;
                                break;
                            }
                        }
                    }
                }
                tbl.col_count -= 1;
                reindex_table_compat(tbl);
                Ok((tbl.rows.len(), usize::from(tbl.col_count)))
            })?;
        let revision = self.editor().revision();
        Ok(format!(
            "{{\"ok\":true,\"revision\":{revision},\"rowCount\":{rows},\"colCount\":{cols},\"cellCount\":{}}}",
            rows * cols
        ))
    }

    /// Sets table properties on the innermost table addressed by a cell path.
    #[expect(
        clippy::too_many_arguments,
        reason = "the cellPath and table-property options mirror the IPC contract fields"
    )]
    pub fn set_table_properties_at_path(
        &mut self,
        section: usize,
        para: usize,
        cell_path: &[HwpCellPathStep],
        treat_as_char: Option<bool>,
        repeat_header: Option<bool>,
        page_break: Option<TablePageBreak>,
        cell_spacing_hu: Option<i32>,
    ) -> Result<HwpTablePropertiesReport, ConsorsOfficeError> {
        let Some(last) = cell_path.last() else {
            return Err(invalid_arg("셀 경로가 비어 있습니다."));
        };
        if let Some(spacing) = cell_spacing_hu {
            if !(0..=MAX_TABLE_CELL_SPACING_HU).contains(&spacing) {
                return Err(invalid_arg(format!(
                    "cellSpacing({spacing})은 0..={MAX_TABLE_CELL_SPACING_HU} 범위여야 합니다."
                )));
            }
        }
        // Validate the table exists before staging.
        {
            let doc = self.editor().document();
            let _ = table_ref_at_path(doc, section, para, cell_path)?;
        }
        self.commit_staged_doc_mutation("표 속성 변경", section, para, |doc| {
            let tbl = table_mut_at_path(doc, section, para, cell_path)?;
            if let Some(rh) = repeat_header {
                tbl.repeat_header = rh;
            }
            if let Some(pb) = page_break {
                tbl.page_break = pb;
            }
            if let Some(cs) = cell_spacing_hu {
                tbl.cell_spacing = HwpUnit::new(cs);
            }
            if let Some(tac) = treat_as_char {
                tbl.treat_as_char = tac;
            }
            Ok(())
        })?;
        let table = {
            let doc = self.editor().document();
            table_ref_at_path(doc, section, para, cell_path)?.clone()
        };
        Ok(super::session::table_properties_report(
            self.editor().revision(),
            section,
            para,
            last.control_index,
            &table,
        ))
    }

    /// Merges a rectangular range inside the innermost table addressed by a cell path.
    #[expect(
        clippy::too_many_arguments,
        reason = "the merge rectangle corners are separate engine and IPC fields"
    )]
    pub fn merge_table_cells_at_path(
        &mut self,
        section: usize,
        para: usize,
        cell_path: &[HwpCellPathStep],
        r1: usize,
        c1: usize,
        r2: usize,
        c2: usize,
    ) -> Result<String, ConsorsOfficeError> {
        self.commit_staged_doc_mutation("셀 합치기", section, para, |doc| {
            let tbl = table_mut_at_path(doc, section, para, cell_path)?;
            let (r_lo, r_hi) = (r1.min(r2), r1.max(r2));
            let (c_lo, c_hi) = (c1.min(c2), c1.max(c2));
            if r_hi >= tbl.rows.len() || c_hi >= usize::from(tbl.col_count) {
                return Err(invalid_arg("셀 합치기 범위가 표 범위를 벗어났습니다."));
            }
            if r_lo == r_hi && c_lo == c_hi {
                return Ok(());
            }
            let mut extra_paras: Vec<Paragraph> = Vec::new();
            let mut merged_width_raw = 0i32;
            let mut merged_height_raw = 0i32;
            for (r, row_obj) in tbl.rows.iter_mut().enumerate().take(r_hi + 1).skip(r_lo) {
                if let Some(first_c) = row_obj.cells.iter().find(|c| usize::from(c.col) == c_lo) {
                    merged_height_raw += first_c.height.raw();
                }
                let mut kept_cells = Vec::new();
                for cell in row_obj.cells.drain(..) {
                    let cc = usize::from(cell.col);
                    if cc >= c_lo && cc <= c_hi {
                        if r == r_lo {
                            merged_width_raw += cell.width.raw();
                        }
                        if r == r_lo && cc == c_lo {
                            kept_cells.push(cell);
                        } else {
                            for p in cell.paragraphs {
                                if !p.plain_text().is_empty() {
                                    extra_paras.push(p);
                                }
                            }
                        }
                    } else {
                        kept_cells.push(cell);
                    }
                }
                row_obj.cells = kept_cells;
            }
            if let Some(anchor) = tbl.rows[r_lo]
                .cells
                .iter_mut()
                .find(|c| usize::from(c.col) == c_lo)
            {
                anchor.col_span = (c_hi - c_lo + 1) as u16;
                anchor.row_span = (r_hi - r_lo + 1) as u16;
                if merged_width_raw > 0 {
                    anchor.width = HwpUnit::new(merged_width_raw);
                }
                if merged_height_raw > 0 {
                    anchor.height = HwpUnit::new(merged_height_raw);
                }
                anchor.paragraphs.extend(extra_paras);
            }
            Ok(())
        })?;
        Ok(format!(
            "{{\"ok\":true,\"revision\":{}}}",
            self.editor().revision()
        ))
    }

    /// Splits (or unmerges) a cell inside the innermost table addressed by a cell path.
    #[expect(
        clippy::too_many_arguments,
        reason = "row/column/split counts match the engine command fields"
    )]
    pub fn split_table_cell_at_path(
        &mut self,
        section: usize,
        para: usize,
        cell_path: &[HwpCellPathStep],
        row: usize,
        col: usize,
        split_rows: u16,
        split_cols: u16,
    ) -> Result<String, ConsorsOfficeError> {
        self.commit_staged_doc_mutation("셀 나누기", section, para, |doc| {
            let tbl = table_mut_at_path(doc, section, para, cell_path)?;
            let target_r = row;
            if target_r >= tbl.rows.len() {
                return Err(invalid_arg(format!(
                    "표 줄({target_r})이 표 범위를 벗어났습니다."
                )));
            }
            let pos = tbl.rows[target_r]
                .cells
                .iter()
                .position(|c| usize::from(c.col) == col)
                .ok_or_else(|| invalid_arg(format!("표 셀({row},{col})을 찾을 수 없습니다.")))?;
            let old_cs = tbl.rows[target_r].cells[pos].col_span.max(1);
            let old_rs = tbl.rows[target_r].cells[pos].row_span.max(1);
            let want_cols = split_cols.max(1);
            let want_rows = split_rows.max(1);
            if old_cs > 1 || old_rs > 1 {
                let start_col = tbl.rows[target_r].cells[pos].col;
                let each_w =
                    HwpUnit::new(tbl.rows[target_r].cells[pos].width.raw() / i32::from(old_cs));
                let each_h =
                    HwpUnit::new(tbl.rows[target_r].cells[pos].height.raw() / i32::from(old_rs));
                tbl.rows[target_r].cells[pos].col_span = 1;
                tbl.rows[target_r].cells[pos].row_span = 1;
                tbl.rows[target_r].cells[pos].width = each_w;
                tbl.rows[target_r].cells[pos].height = each_h;
                for k in 1..old_cs {
                    tbl.rows[target_r].cells.insert(
                        pos + usize::from(k),
                        TableCell::simple(start_col + k, target_r as u16, each_w, ""),
                    );
                }
                for dr in 1..old_rs {
                    let rr = target_r + usize::from(dr);
                    if rr < tbl.rows.len() {
                        for k in 0..old_cs {
                            let c_num = start_col + k;
                            let insert_at = tbl.rows[rr].cells.partition_point(|c| c.col < c_num);
                            tbl.rows[rr]
                                .cells
                                .insert(insert_at, TableCell::simple(c_num, rr as u16, each_w, ""));
                        }
                    }
                }
            } else {
                if want_cols > 1 {
                    let start_col = tbl.rows[target_r].cells[pos].col;
                    let each_w = HwpUnit::new(
                        tbl.rows[target_r].cells[pos].width.raw() / i32::from(want_cols),
                    );
                    tbl.rows[target_r].cells[pos].width = each_w;
                    for k in 1..want_cols {
                        tbl.rows[target_r].cells.insert(
                            pos + usize::from(k),
                            TableCell::simple(start_col + k, target_r as u16, each_w, ""),
                        );
                    }
                    for (ri, r_obj) in tbl.rows.iter_mut().enumerate() {
                        if ri == target_r {
                            continue;
                        }
                        if let Some(c) = r_obj.cells.iter_mut().find(|c| c.col == start_col) {
                            c.col_span += want_cols - 1;
                        }
                    }
                    tbl.col_count += want_cols - 1;
                }
                if want_rows > 1 {
                    let each_h = HwpUnit::new(
                        tbl.rows[target_r].cells[pos].height.raw() / i32::from(want_rows),
                    );
                    tbl.rows[target_r].cells[pos].height = each_h;
                    let col_w = tbl.rows[target_r].cells[pos].width;
                    let start_col = tbl.rows[target_r].cells[pos].col;
                    for k in 1..want_rows {
                        let new_cell = TableCell::simple(
                            start_col,
                            (target_r + usize::from(k)) as u16,
                            col_w,
                            "",
                        );
                        tbl.rows.insert(
                            target_r + usize::from(k),
                            TableRow {
                                cells: vec![new_cell],
                            },
                        );
                    }
                    tbl.row_count = tbl.rows.len() as u16;
                }
            }
            reindex_table_compat(tbl);
            Ok(())
        })?;
        Ok(format!(
            "{{\"ok\":true,\"revision\":{}}}",
            self.editor().revision()
        ))
    }

    /// Reads the effective character properties at `char_offset` in a body paragraph.
    pub fn get_char_properties_json(
        &self,
        section: usize,
        para: usize,
        char_offset: usize,
    ) -> Result<String, ConsorsOfficeError> {
        let doc = self.editor().document();
        let p = resolve_body_para(doc, section, para)?;
        let cs_id = char_shape_id_at(p, char_offset)?;
        serialize_char_props(doc, cs_id)
    }

    /// Reads the effective character properties at `char_offset` in a table cell paragraph.
    #[expect(
        clippy::too_many_arguments,
        reason = "Matches the explicit native IPC table-cell coordinate contract."
    )]
    pub fn get_cell_char_properties_json(
        &self,
        section: usize,
        para: usize,
        table_index: usize,
        row: usize,
        col: usize,
        cell_para: usize,
        char_offset: usize,
    ) -> Result<String, ConsorsOfficeError> {
        let doc = self.editor().document();
        let cell = resolve_cell_ref(doc, section, para, table_index, row, col)?;
        let cp = cell.paragraphs.get(cell_para).ok_or_else(|| {
            invalid_arg(format!(
                "셀 문단 번호({cell_para})가 범위를 벗어났습니다(문단 수: {}).",
                cell.paragraphs.len()
            ))
        })?;
        let cs_id = char_shape_id_at(cp, char_offset)?;
        serialize_char_props(doc, cs_id)
    }

    /// Reads the effective paragraph properties of a table cell paragraph.
    pub fn get_cell_para_properties_json(
        &self,
        section: usize,
        para: usize,
        table_index: usize,
        row: usize,
        col: usize,
        cell_para: usize,
    ) -> Result<String, ConsorsOfficeError> {
        let doc = self.editor().document();
        let cell = resolve_cell_ref(doc, section, para, table_index, row, col)?;
        let cp = cell.paragraphs.get(cell_para).ok_or_else(|| {
            invalid_arg(format!(
                "셀 문단 번호({cell_para})가 범위를 벗어났습니다(문단 수: {}).",
                cell.paragraphs.len()
            ))
        })?;
        serialize_para_props(doc, cp)
    }

    /// Reads body paragraph properties enriched with all extended `ParaShape` fields
    /// while preserving `crate::hwp_engine::rhwp_compat::EditorSession::get_para_properties_json` compatibility.
    pub fn get_para_properties_extended_json(
        &self,
        section: usize,
        para: usize,
    ) -> Result<String, ConsorsOfficeError> {
        let base_raw = self
            .editor()
            .get_para_properties_json(section, para)
            .map_err(super::session::map_session_command_error)?;
        let mut val: Value = serde_json::from_str(&base_raw).map_err(|err| {
            ConsorsOfficeError::CorruptedContainer(format!("문단 속성 직렬화 오류: {err}"))
        })?;
        let doc = self.editor().document();
        let p = resolve_body_para(doc, section, para)?;
        let ps = doc.doc_info.para_shape(p.para_shape_id);
        if let Some(map) = val.as_object_mut() {
            map.insert(
                "lineSpacingType".to_string(),
                Value::String(line_spacing_type_str(ps.line_spacing_kind).to_string()),
            );
            map.insert(
                "headType".to_string(),
                Value::String(head_type_str(ps.heading_kind).to_string()),
            );
            map.insert("paraLevel".to_string(), Value::from(ps.heading_level));
            map.insert("numberingId".to_string(), Value::from(ps.heading_id));
            map.insert("widowOrphan".to_string(), Value::Bool(ps.widow_orphan));
            map.insert("keepLines".to_string(), Value::Bool(ps.keep_lines_together));
            map.insert(
                "verticalAlign".to_string(),
                Value::from(ps.vertical_align.to_hwp5()),
            );
        }
        serde_json::to_string(&val).map_err(|err| {
            ConsorsOfficeError::CorruptedContainer(format!("문단 속성 직렬화 오류: {err}"))
        })
    }
}
