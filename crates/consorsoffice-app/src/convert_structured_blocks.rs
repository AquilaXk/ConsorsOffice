//! The paragraph and block parts of the structured document JSON (PD-401), both ways.
//!
//! Paragraph: `"tabs"` (`[{"pos","align","leader"}]`), `"border"` (`top`/`right`/`bottom`/`left` of `{"style","eighths",
//! "color","space"}`), `"shade"` (fill color), `"dropCap"` (`{"lines","margin","distance"}`, the distance in twips), `"columnBreak"`, `"columnLook"`
//! (`{"separator","narrow"}`), `"textBoxes"` (`[{"widthEmu","heightEmu","wrap","fill","border","outlineColor",
//! "outlineEighths","outlineDash","direction","warp","paragraphs"}]`) and
//! `"styleName"`. Run: `"math"` (the OMML of an equation). Document: `"styles"` (the styles of the user) and
//! `"docColumnSeparator"` / `"docColumnNarrow"` next to `"docColumns"`. A value that is not one the formats keep (see
//! `consorsoffice_formats::rich_word_blocks`) rejects the save instead of being dropped.

use std::fmt::Write;

use consorsoffice_formats::json_out::push_json_string as push_json_str;
use consorsoffice_formats::rich_word_blocks::{
    checked_omml, is_reserved_style_name, normalize_tab_stops, RichBorderLine, RichBorderStyle,
    RichBoxFormat, RichColumnLook, RichDropCap, RichNarrowColumn, RichParaBorders,
    RichParagraphWord, RichStyleDef, RichStyleFrame, RichStyleNumbering, RichStyleType,
    RichTabAlign, RichTabLeader, RichTabStop, RichTextBox, RichTextDirection, MAX_CUSTOM_STYLES,
    MAX_MATHS, MAX_STYLE_FORMAT_CHARS, MAX_STYLE_FRAME_TWIPS, MAX_STYLE_NUMBERING_INDENT_TWIPS,
    MAX_TAB_POSITION_TWIPS, MAX_TAB_STOPS, MAX_TEXT_BOXES, MAX_TEXT_BOX_EMU,
    MAX_TEXT_BOX_PARAGRAPHS, STYLE_FRAME_H_ALIGNS, STYLE_FRAME_H_ANCHORS, STYLE_FRAME_V_ALIGNS,
    STYLE_FRAME_V_ANCHORS, STYLE_FRAME_WRAPS, STYLE_NUMBERING_KINDS, STYLE_NUMBERING_STYLES,
};
use consorsoffice_formats::{
    CharAdvanced, ConsorsOfficeError, RichAlignment, RichBlock, RichDocument, RichDocumentLanguage,
    RichImageWrap, RichParagraph, RichRun, StrictJsonValue,
};

use super::{
    as_array, as_object, field, invalid, opt_bool, opt_bounded, opt_color, opt_font,
    opt_size_half_pt, opt_str, parse_alignment, parse_paragraph, Budget, JsonObject,
};
use crate::line_spacing_json::{parse_line_spacing, write_line_spacing_json};

/// The OMML of a run (`"math"`): checked against the list of elements and bounds of the reader. A save with an equation
/// that fails the check is refused.
pub(crate) fn parse_run_math(
    run: &JsonObject,
    budget: &mut Budget,
) -> Result<Option<String>, ConsorsOfficeError> {
    let Some(raw) = opt_str(run, "math")?.filter(|m| !m.is_empty()) else {
        return Ok(None);
    };
    budget.maths += 1;
    if budget.maths > MAX_MATHS {
        return Err(invalid("구조화 저장: 수식이 문서당 한도를 넘었습니다."));
    }
    checked_omml(raw)
        .map(|(omml, _)| Some(omml))
        .ok_or_else(|| invalid("구조화 저장: 'math'는 크기·깊이 한도 안의 OMML 수식이어야 합니다."))
}

fn form_opt_str<'a>(obj: &'a JsonObject, key: &str) -> Result<Option<&'a str>, ConsorsOfficeError> {
    match StrictJsonValue::get_field(obj, key) {
        None => Ok(None),
        Some(v) => v.as_str().map(Some).ok_or_else(|| {
            invalid(format!(
                "구조화 저장: formControl '{key}'는 문자열이어야 합니다."
            ))
        }),
    }
}

fn form_opt_bool(obj: &JsonObject, key: &str) -> Result<bool, ConsorsOfficeError> {
    match StrictJsonValue::get_field(obj, key) {
        None => Ok(false),
        Some(v) => v.as_bool().ok_or_else(|| {
            invalid(format!(
                "구조화 저장: formControl '{key}'는 true/false여야 합니다."
            ))
        }),
    }
}

/// Parses `"formControl"` of a run (`checkbox` | `dropdown` | `text`) fail-closed (`PD-426`).
pub(crate) fn parse_run_form_control(
    run: &JsonObject,
    budget: &mut Budget,
) -> Result<Option<Box<consorsoffice_formats::RichFormControl>>, ConsorsOfficeError> {
    let Some(val) = StrictJsonValue::get_field(run, "formControl") else {
        return Ok(None);
    };
    let obj = val
        .as_object()
        .ok_or_else(|| invalid("구조화 저장: 'formControl'은 객체여야 합니다."))?;
    budget.form_controls += 1;
    if budget.form_controls > consorsoffice_formats::MAX_FORM_CONTROLS_PER_DOC {
        return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
            "구조화 저장: 양식 컨트롤 수 한도({})를 초과했습니다.",
            consorsoffice_formats::MAX_FORM_CONTROLS_PER_DOC
        )));
    }
    let kind = form_opt_str(obj, "kind")?
        .ok_or_else(|| invalid("구조화 저장: formControl.kind가 필요합니다."))?;
    let name = form_opt_str(obj, "name")?.unwrap_or("").to_string();
    let ctrl = match kind {
        "checkbox" => consorsoffice_formats::RichFormControl::CheckBox {
            name,
            checked: form_opt_bool(obj, "checked")?,
            label: form_opt_str(obj, "label")?.unwrap_or("").to_string(),
        },
        "dropdown" => {
            let items = StrictJsonValue::get_field(obj, "options")
                .and_then(StrictJsonValue::as_array)
                .ok_or_else(|| invalid("구조화 저장: dropdown options 배열이 필요합니다."))?;
            if items.is_empty() || items.len() > consorsoffice_formats::MAX_FORM_DROPDOWN_OPTIONS {
                return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                    "구조화 저장: 드롭다운 항목 수가 허용 범위를 벗어났습니다.".to_string(),
                ));
            }
            let mut options = Vec::with_capacity(items.len());
            for item in items {
                let s = item
                    .as_str()
                    .ok_or_else(|| invalid("구조화 저장: dropdown 항목은 문자열이어야 합니다."))?;
                options.push(s.to_string());
            }
            let selected = match StrictJsonValue::get_field(obj, "selected") {
                None => 0,
                Some(StrictJsonValue::Number(text)) => text
                    .parse::<usize>()
                    .ok()
                    .filter(|n| *n < items.len())
                    .ok_or_else(|| {
                        invalid("구조화 저장: dropdown selected가 정수 항목 범위를 벗어났습니다.")
                    })?,
                Some(_) => {
                    return Err(invalid("구조화 저장: dropdown selected는 정수여야 합니다."));
                }
            };
            consorsoffice_formats::RichFormControl::DropDown {
                name,
                options,
                selected,
            }
        }
        "text" => consorsoffice_formats::RichFormControl::TextInput {
            name,
            value: form_opt_str(obj, "value")?.unwrap_or("").to_string(),
            default_text: form_opt_str(obj, "defaultText")?.unwrap_or("").to_string(),
        },
        other => {
            return Err(invalid(format!(
                "구조화 저장: 지원하지 않는 양식 컨트롤 종류 '{other}'"
            )));
        }
    };
    let checked = ctrl.checked().ok_or_else(|| {
        ConsorsOfficeError::ResourceBudgetExceeded(
            "구조화 저장: 양식 컨트롤 속성이 허용 한도를 초과했습니다.".to_string(),
        )
    })?;
    Ok(Some(Box::new(checked)))
}

fn enum_of<T>(
    obj: &JsonObject,
    key: &str,
    parse: impl Fn(&str) -> Option<T>,
) -> Result<Option<T>, ConsorsOfficeError> {
    match opt_str(obj, key)?.filter(|s| !s.is_empty()) {
        None => Ok(None),
        Some(name) => parse(name)
            .map(Some)
            .ok_or_else(|| invalid(format!("구조화 저장: '{key}'의 알 수 없는 값 '{name}'"))),
    }
}

fn parse_tabs(obj: &JsonObject) -> Result<Vec<RichTabStop>, ConsorsOfficeError> {
    let Some(value) = field(obj, "tabs") else {
        return Ok(Vec::new());
    };
    let items = as_array(value, "tabs")?;
    if items.len() > MAX_TAB_STOPS {
        return Err(invalid("구조화 저장: 탭 정지가 문단당 한도를 넘었습니다."));
    }
    let mut stops = Vec::with_capacity(items.len());
    for item in items {
        let stop = as_object(item, "tabs")?;
        stops.push(RichTabStop {
            pos_twips: opt_bounded(stop, "pos", 0, i64::from(MAX_TAB_POSITION_TWIPS))?
                .ok_or_else(|| invalid("구조화 저장: 탭 정지에는 'pos'가 필요합니다."))?
                as u32,
            align: enum_of(stop, "align", RichTabAlign::from_wire_name)?.unwrap_or_default(),
            leader: enum_of(stop, "leader", RichTabLeader::from_wire_name)?.unwrap_or_default(),
        });
    }
    Ok(normalize_tab_stops(stops))
}

pub(crate) fn parse_border_side(
    obj: &JsonObject,
    key: &str,
) -> Result<Option<RichBorderLine>, ConsorsOfficeError> {
    let Some(value) = field(obj, key) else {
        return Ok(None);
    };
    let side = as_object(value, key)?;
    RichBorderLine {
        style: enum_of(side, "style", RichBorderStyle::from_wire_name)?.unwrap_or_default(),
        eighths: opt_bounded(side, "eighths", 0, 255)?.unwrap_or(4) as u8,
        color: opt_color(side, "color")?,
        space_pt: opt_bounded(side, "space", 0, 255)?.unwrap_or(0) as u8,
    }
    .checked()
    .map(Some)
    .ok_or_else(|| {
        invalid(format!(
            "구조화 저장: 문단 테두리 '{key}'가 범위를 벗어났습니다."
        ))
    })
}

fn parse_borders(obj: &JsonObject) -> Result<Option<RichParaBorders>, ConsorsOfficeError> {
    let Some(value) = field(obj, "border") else {
        return Ok(None);
    };
    let sides = as_object(value, "border")?;
    let borders = RichParaBorders {
        top: parse_border_side(sides, "top")?,
        right: parse_border_side(sides, "right")?,
        bottom: parse_border_side(sides, "bottom")?,
        left: parse_border_side(sides, "left")?,
    };
    Ok((!borders.is_empty()).then_some(borders))
}

fn parse_style_frame(obj: &JsonObject) -> Result<Option<RichStyleFrame>, ConsorsOfficeError> {
    let Some(value) = field(obj, "frame") else {
        return Ok(None);
    };
    let f = as_object(value, "frame")?;
    let token =
        |key: &str, allowed: &[&str], default: &str| -> Result<String, ConsorsOfficeError> {
            match opt_str(f, key)? {
                None => Ok(default.to_string()),
                Some(v) if allowed.contains(&v) => Ok(v.to_string()),
                Some(_) => Err(invalid(format!(
                    "구조화 저장: 스타일 프레임 '{key}' 값이 올바르지 않습니다."
                ))),
            }
        };
    let frame = RichStyleFrame {
        wrap: token("wrap", &STYLE_FRAME_WRAPS, "around")?,
        top: opt_bounded(f, "top", 0, i64::from(MAX_STYLE_FRAME_TWIPS))?.unwrap_or(0) as u32,
        bottom: opt_bounded(f, "bottom", 0, i64::from(MAX_STYLE_FRAME_TWIPS))?.unwrap_or(0) as u32,
        left: opt_bounded(f, "left", 0, i64::from(MAX_STYLE_FRAME_TWIPS))?.unwrap_or(0) as u32,
        right: opt_bounded(f, "right", 0, i64::from(MAX_STYLE_FRAME_TWIPS))?.unwrap_or(0) as u32,
        width: opt_bounded(f, "width", 1, i64::from(MAX_STYLE_FRAME_TWIPS))?.map(|v| v as u32),
        height: opt_bounded(f, "height", 1, i64::from(MAX_STYLE_FRAME_TWIPS))?.map(|v| v as u32),
        h_anchor: token("hAnchor", &STYLE_FRAME_H_ANCHORS, "text")?,
        v_anchor: token("vAnchor", &STYLE_FRAME_V_ANCHORS, "text")?,
        h_align: token("hAlign", &STYLE_FRAME_H_ALIGNS, "left")?,
        v_align: token("vAlign", &STYLE_FRAME_V_ALIGNS, "top")?,
    };
    frame
        .checked()
        .map(Some)
        .ok_or_else(|| invalid("구조화 저장: 스타일 프레임이 범위를 벗어났습니다."))
}

fn parse_style_numbering(
    obj: &JsonObject,
) -> Result<Option<RichStyleNumbering>, ConsorsOfficeError> {
    let Some(value) = field(obj, "numbering") else {
        return Ok(None);
    };
    let n = as_object(value, "numbering")?;
    let kind = opt_str(n, "kind")?.unwrap_or("ordered");
    let num_style = opt_str(n, "numStyle")?.unwrap_or("decimal");
    let format = opt_str(n, "format")?.unwrap_or("%1.");
    if !STYLE_NUMBERING_KINDS.contains(&kind)
        || !STYLE_NUMBERING_STYLES.contains(&num_style)
        || format.trim().is_empty()
        || format.trim().chars().count() > MAX_STYLE_FORMAT_CHARS
        || format.chars().any(char::is_control)
    {
        return Err(invalid(
            "구조화 저장: 스타일 번호 매기기 값이 올바르지 않습니다.",
        ));
    }
    let numbering = RichStyleNumbering {
        kind: kind.to_string(),
        num_style: num_style.to_string(),
        format: format.trim().to_string(),
        start: opt_bounded(n, "start", 1, 9999)?.unwrap_or(1) as u16,
        indent_twips: opt_bounded(
            n,
            "indentTwips",
            0,
            i64::from(MAX_STYLE_NUMBERING_INDENT_TWIPS),
        )?
        .unwrap_or(0) as u32,
    };
    numbering
        .checked()
        .map(Some)
        .ok_or_else(|| invalid("구조화 저장: 스타일 번호 매기기가 범위를 벗어났습니다."))
}

fn parse_style_language(
    obj: &JsonObject,
) -> Result<Option<RichDocumentLanguage>, ConsorsOfficeError> {
    match opt_str(obj, "language")?.filter(|s| !s.is_empty()) {
        None => Ok(None),
        Some(name) => RichDocumentLanguage::from_wire_name(name)
            .map(Some)
            .ok_or_else(|| invalid(format!("구조화 저장: 알 수 없는 스타일 교정 언어 '{name}'"))),
    }
}

fn parse_style_advanced(obj: &JsonObject) -> Result<CharAdvanced, ConsorsOfficeError> {
    let mut advanced = CharAdvanced::default();
    let fx = &mut advanced.fx;
    if let Some(packed) = opt_bounded(obj, "textFx", 0, 4095)? {
        let packed = packed as u32;
        fx.double_strike = packed & 1 != 0;
        fx.small_caps = packed & 2 != 0;
        fx.all_caps = packed & 4 != 0;
        fx.hidden = packed & 8 != 0;
        let emphasis = ((packed >> 4) & 7) as u8;
        if emphasis > 4 {
            return Err(invalid(
                "구조화 저장: 텍스트 효과 강조점 값이 범위를 벗어났습니다.",
            ));
        }
        fx.emphasis = emphasis;
        let underline_style = ((packed >> 7) & 31) as u8;
        if underline_style > 16 {
            return Err(invalid(
                "구조화 저장: 텍스트 효과 밑줄 모양 값이 범위를 벗어났습니다.",
            ));
        }
        fx.underline_style = underline_style;
    }
    let hex_code = |key: &str| -> Result<Option<u32>, ConsorsOfficeError> {
        match opt_str(obj, key)? {
            None => Ok(None),
            Some(v) => {
                let c = consorsoffice_formats::normalize_hex_color(v).ok_or_else(|| {
                    invalid(format!(
                        "구조화 저장: 텍스트 효과 '{key}' 색이 올바르지 않습니다."
                    ))
                })?;
                u32::from_str_radix(&c, 16).map(Some).map_err(|_| {
                    invalid(format!(
                        "구조화 저장: 텍스트 효과 '{key}' 색이 올바르지 않습니다."
                    ))
                })
            }
        }
    };
    fx.underline_color = hex_code("underlineColor")?;
    fx.text_fill_color = hex_code("textFill")?;
    fx.text_outline_color = hex_code("textOutline")?;
    fx.text_outline_width_qpt = opt_bounded(obj, "textOutlineWidth", 1, 400)?.map(|v| v as u16);
    fx.text_shadow = opt_bool(obj, "textShadow")?;
    fx.text_glow_color = hex_code("textGlow")?;
    fx.text_reflection = opt_bool(obj, "textReflection")?;
    Ok(advanced)
}

fn parse_drop_cap(obj: &JsonObject) -> Result<Option<RichDropCap>, ConsorsOfficeError> {
    let Some(value) = field(obj, "dropCap") else {
        return Ok(None);
    };
    let cap = as_object(value, "dropCap")?;
    RichDropCap {
        lines: opt_bounded(cap, "lines", 0, 255)?.unwrap_or(3) as u8,
        in_margin: opt_bool(cap, "margin")?,
        distance_twips: opt_bounded(cap, "distance", 0, i64::from(u16::MAX))?.unwrap_or(0) as u16,
    }
    .checked()
    .map(Some)
    .ok_or_else(|| {
        invalid("구조화 저장: 'dropCap'의 줄 수는 2~10, 거리는 2880 twips 이하여야 합니다.")
    })
}

/// `"columnLook"` of a paragraph, or the document's `"docColumnSeparator"` and `"docColumnNarrow"`.
fn parse_look(
    obj: &JsonObject,
    separator_key: &str,
    narrow_key: &str,
) -> Result<Option<RichColumnLook>, ConsorsOfficeError> {
    let look = RichColumnLook {
        separator: opt_bool(obj, separator_key)?,
        narrow: enum_of(obj, narrow_key, RichNarrowColumn::from_wire_name)?.unwrap_or_default(),
    };
    Ok((!look.is_default()).then_some(look))
}

/// The look of the columns the document-wide column setting gives (`docColumns` is the count).
pub(crate) fn parse_doc_column_look(
    entries: &JsonObject,
) -> Result<Option<RichColumnLook>, ConsorsOfficeError> {
    parse_look(entries, "docColumnSeparator", "docColumnNarrow")
}

fn parse_text_box(
    item: &JsonObject,
    budget: &mut Budget,
) -> Result<RichTextBox, ConsorsOfficeError> {
    if budget.in_text_box {
        return Err(invalid(
            "구조화 저장: 텍스트 상자 안에 텍스트 상자를 둘 수 없습니다.",
        ));
    }
    budget.text_boxes += 1;
    if budget.text_boxes > MAX_TEXT_BOXES {
        return Err(invalid(
            "구조화 저장: 텍스트 상자가 문서당 한도를 넘었습니다.",
        ));
    }
    let items = as_array(
        field(item, "paragraphs")
            .ok_or_else(|| invalid("구조화 저장: 텍스트 상자에는 'paragraphs'가 필요합니다."))?,
        "paragraphs",
    )?;
    if items.len() > MAX_TEXT_BOX_PARAGRAPHS {
        return Err(invalid(
            "구조화 저장: 텍스트 상자의 문단이 한도를 넘었습니다.",
        ));
    }
    let mut paragraphs = Vec::with_capacity(items.len());
    budget.in_text_box = true;
    for paragraph in items {
        let mut parsed = parse_paragraph(as_object(paragraph, "paragraphs")?, budget);
        if let Ok(p) = parsed.as_mut() {
            p.word.column_look = None;
        }
        paragraphs.push(parsed?);
    }
    budget.in_text_box = false;
    let side = |key: &str| -> Result<u32, ConsorsOfficeError> {
        Ok(opt_bounded(item, key, 0, i64::from(MAX_TEXT_BOX_EMU))?.unwrap_or(0) as u32)
    };
    let warp = match field(item, "warp") {
        None => None,
        Some(v) => {
            let obj = as_object(v, "warp")?;
            let preset = opt_str(obj, "preset")?.unwrap_or("");
            let mut adj = Vec::new();
            if let Some(adj_val) = field(obj, "adj") {
                let adj_obj = as_object(adj_val, "warp.adj")?;
                for (name, value) in adj_obj {
                    let StrictJsonValue::Number(text) = value else {
                        return Err(invalid("구조화 저장: 'warp.adj'의 값은 정수여야 합니다."));
                    };
                    let n = text
                        .parse::<i32>()
                        .map_err(|_| invalid("구조화 저장: 'warp.adj'의 값은 정수여야 합니다."))?;
                    adj.push((name.clone(), n));
                }
            }
            Some(
                consorsoffice_formats::TextWarp::checked(preset, &adj)
                    .ok_or_else(|| invalid("구조화 저장: 'warp'가 허용 범위를 벗어났습니다."))?,
            )
        }
    };
    let alt = match opt_str(item, "alt")? {
        None => None,
        Some(s) if s.len() > consorsoffice_formats::MAX_ALT_TEXT_BYTES => {
            return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                "구조화 저장: 텍스트 상자 대체 텍스트 길이가 허용 상한({}바이트)을 초과했습니다.",
                consorsoffice_formats::MAX_ALT_TEXT_BYTES
            )));
        }
        Some(s) => {
            let cleaned: String = s.trim().chars().filter(|c| !c.is_control()).collect();
            (!cleaned.is_empty()).then_some(cleaned)
        }
    };
    RichTextBox {
        paragraphs,
        width_emu: side("widthEmu")?,
        height_emu: side("heightEmu")?,
        wrap: enum_of(item, "wrap", RichImageWrap::from_wire_name)?
            .unwrap_or(RichImageWrap::Square),
        fill: opt_color(item, "fill")?,
        border: opt_bool(item, "border")?,
        format: RichBoxFormat {
            outline_color: opt_color(item, "outlineColor")?,
            outline_eighths: opt_bounded(item, "outlineEighths", 0, 255)?.map(|w| w as u8),
            outline_dash: enum_of(item, "outlineDash", RichBorderStyle::from_wire_name)?
                .unwrap_or_default(),
            direction: enum_of(item, "direction", RichTextDirection::from_wire_name)?
                .unwrap_or_default(),
            warp,
            alt,
        },
    }
    .checked()
    .ok_or_else(|| invalid("구조화 저장: 텍스트 상자의 크기나 윤곽선이 범위를 벗어났습니다."))
}

/// What a paragraph of the payload carries of PD-401.
pub(crate) fn parse_paragraph_blocks(
    obj: &JsonObject,
    budget: &mut Budget,
) -> Result<RichParagraphWord, ConsorsOfficeError> {
    let mut text_boxes = Vec::new();
    if let Some(value) = field(obj, "textBoxes") {
        for item in as_array(value, "textBoxes")? {
            text_boxes.push(parse_text_box(as_object(item, "textBoxes")?, budget)?);
        }
    }
    let style_name = opt_str(obj, "styleName")?
        .filter(|n| !n.is_empty())
        .map(str::to_string);
    if let Some(name) = style_name.as_deref() {
        if name.chars().count() > consorsoffice_formats::rich_word_blocks::MAX_STYLE_NAME_CHARS {
            return Err(invalid("구조화 저장: 'styleName'이 너무 깁니다."));
        }
        if name.chars().any(char::is_control) {
            return Err(invalid(
                "구조화 저장: 'styleName'에 제어 문자를 쓸 수 없습니다.",
            ));
        }
    }
    let outline_level = match field(obj, "outline") {
        None => 0,
        Some(v) => v
            .as_u64()
            .filter(|n| (1..=9).contains(n))
            .ok_or_else(|| invalid("구조화 저장: 'outline'은 1~9 정수여야 합니다."))?
            as u8,
    };
    let mut source_xml = consorsoffice_formats::docx_lossless::PreservedParagraphXmlSlot::default();
    if let (Some(raw_xml), Some(fp_hex)) = (opt_str(obj, "sourceXml")?, opt_str(obj, "sourceFp")?) {
        if !raw_xml.is_empty() {
            let next_bytes = budget.preserved_xml_bytes.saturating_add(raw_xml.len());
            if next_bytes > consorsoffice_formats::docx_lossless::MAX_PRESERVED_DOC_XML_BYTES {
                return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                    "구조화 저장: 보존된 원본 문단 XML 합계 크기가 한도(8 MiB)를 넘었습니다."
                        .to_string(),
                ));
            }
            if let (Some(clean_xml), Some(fp)) = (
                consorsoffice_formats::docx_lossless::validate_preserved_docx_paragraph(raw_xml),
                consorsoffice_formats::docx_lossless::parse_fingerprint_hex(fp_hex),
            ) {
                budget.preserved_xml_bytes =
                    budget.preserved_xml_bytes.saturating_add(clean_xml.len());
                source_xml.set(
                    consorsoffice_formats::docx_lossless::RichPreservedParagraphXml {
                        raw_xml: clean_xml,
                        fingerprint: fp,
                    },
                );
            }
        }
    }
    Ok(RichParagraphWord {
        tab_stops: parse_tabs(obj)?,
        borders: parse_borders(obj)?,
        shading: opt_color(obj, "shade")?,
        drop_cap: parse_drop_cap(obj)?,
        column_break_before: opt_bool(obj, "columnBreak")?,
        suppress_line_numbers: opt_bool(obj, "suppressLineNumbers")?,
        column_look: match field(obj, "columnLook") {
            None => None,
            Some(v) => parse_look(as_object(v, "columnLook")?, "separator", "narrow")?,
        },
        column_specs: None,
        text_boxes,
        style_name,
        outline_level,
        source_xml,
    })
}

/// Parses a blocked externally linked picture block (`type: "externalImage"`, PD-541).
pub(crate) fn parse_external_image(
    obj: &JsonObject,
    budget: &mut Budget,
) -> Result<consorsoffice_formats::RichExternalImage, ConsorsOfficeError> {
    budget.external_images += 1;
    if budget.external_images > consorsoffice_formats::MAX_EXTERNAL_IMAGES_PER_DOCUMENT {
        return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
            "구조화 저장: 외부 연결 그림이 한도({}개)를 넘었습니다.",
            consorsoffice_formats::MAX_EXTERNAL_IMAGES_PER_DOCUMENT
        )));
    }
    let target = opt_str(obj, "target")?
        .ok_or_else(|| invalid("구조화 저장: externalImage에는 'target'이 필요합니다."))?;
    let alt = opt_str(obj, "alt")?.unwrap_or_default();
    let mut ext = consorsoffice_formats::RichExternalImage::new(target, alt)?;
    let w = opt_bounded(obj, "widthEmu", 1, 182_880_000)?.map(|v| v as u64);
    let h = opt_bounded(obj, "heightEmu", 1, 182_880_000)?.map(|v| v as u64);
    if let (Some(w), Some(h)) = (w, h) {
        ext.set_display_emu(w, h)?;
    }
    if let Some(wrap_name) = opt_str(obj, "wrap")?.filter(|w| !w.is_empty()) {
        let wrap = RichImageWrap::from_wire_name(wrap_name).ok_or_else(|| {
            invalid(format!(
                "구조화 저장: 알 수 없는 외부 그림 배치 '{wrap_name}'"
            ))
        })?;
        ext.set_layout(consorsoffice_formats::RichImageLayout {
            wrap,
            ..consorsoffice_formats::RichImageLayout::default()
        })?;
    }
    Ok(ext)
}

fn opt_style_ref(obj: &JsonObject, key: &str) -> Result<Option<String>, ConsorsOfficeError> {
    let Some(raw) = opt_str(obj, key)? else {
        return Ok(None);
    };
    let value = raw.trim();
    if value.is_empty() {
        return Ok(None);
    }
    if value.chars().count() > consorsoffice_formats::rich_word_blocks::MAX_STYLE_NAME_CHARS
        || value.chars().any(char::is_control)
    {
        return Err(invalid(format!(
            "구조화 저장: '{key}' 스타일 참조가 허용 범위를 벗어났습니다."
        )));
    }
    Ok(Some(value.to_string()))
}

/// `"styles"`: the styles of the user, each checked; a name the word processor owns, a repeated name, a dead or
/// cyclic style reference and more than [`MAX_CUSTOM_STYLES`] reject the save.
pub(crate) fn parse_doc_styles(
    entries: &JsonObject,
) -> Result<Vec<RichStyleDef>, ConsorsOfficeError> {
    let Some(value) = field(entries, "styles") else {
        return Ok(Vec::new());
    };
    let items = as_array(value, "styles")?;
    if items.len() > MAX_CUSTOM_STYLES {
        return Err(invalid("구조화 저장: 스타일이 문서당 한도를 넘었습니다."));
    }
    let mut pending: Vec<(RichStyleDef, Option<String>, Option<String>)> =
        Vec::with_capacity(items.len());
    let mut names: Vec<String> = Vec::with_capacity(items.len());
    for item in items {
        let obj = as_object(item, "styles")?;
        let style_type = match opt_str(obj, "styleType")? {
            None | Some("paragraph") => RichStyleType::Paragraph,
            Some("character") => RichStyleType::Character,
            Some("linked") => RichStyleType::Linked,
            Some(other) => {
                return Err(invalid(format!(
                    "구조화 저장: 알 수 없는 스타일 종류 '{other}'"
                )))
            }
        };
        let template_scope = match opt_str(obj, "scope")? {
            None | Some("document") => false,
            Some("template") => true,
            Some(_) => {
                return Err(invalid(
                    "구조화 저장: 스타일 적용 범위가 올바르지 않습니다.",
                ))
            }
        };
        let q_format = match field(obj, "qFormat") {
            None => true,
            Some(v) => v
                .as_bool()
                .ok_or_else(|| invalid("구조화 저장: 'qFormat'은 true/false여야 합니다."))?,
        };
        let based_on = opt_style_ref(obj, "basedOn")?;
        let next_style = opt_style_ref(obj, "nextStyle")?;
        let def = RichStyleDef {
            // White space around the name is not part of it (the page takes the name the same way).
            name: opt_str(obj, "name")?.unwrap_or_default().trim().to_string(),
            font: opt_font(obj, "font")?,
            size_half_pt: opt_size_half_pt(obj)?,
            bold: opt_bool(obj, "bold")?,
            italic: opt_bool(obj, "italic")?,
            underline: opt_bool(obj, "underline")?,
            color: opt_color(obj, "color")?,
            alignment: parse_alignment(obj)?,
            left_indent_twips: opt_bounded(obj, "leftIndentTwips", 0, 288_000)?.map(|v| v as u32),
            first_line_indent_twips: opt_bounded(obj, "firstLineIndentTwips", -288_000, 288_000)?
                .map(|v| v as i32),
            space_before_twips: opt_bounded(obj, "spaceBeforeTwips", 0, 8000)?.map(|v| v as u32),
            space_after_twips: opt_bounded(obj, "spaceAfterTwips", 0, 8000)?.map(|v| v as u32),
            line_spacing: parse_line_spacing(obj)?,
            tab_stops: parse_tabs(obj)?,
            borders: parse_borders(obj)?,
            shading: opt_color(obj, "shade")?,
            frame: parse_style_frame(obj)?,
            numbering: parse_style_numbering(obj)?,
            language: parse_style_language(obj)?,
            shortcut: opt_str(obj, "shortcut")?
                .filter(|s| !s.is_empty())
                .map(str::to_string),
            advanced: parse_style_advanced(obj)?,
            q_format,
            auto_update: opt_bool(obj, "autoUpdate")?,
            template_scope,
            style_type,
        };
        let name = def.name.clone();
        if based_on.as_deref() == Some(name.as_str()) {
            return Err(invalid(
                "구조화 저장: 스타일이 자기 자신을 기준 스타일로 지정할 수 없습니다.",
            ));
        }
        let def = def
            .checked()
            .filter(|_| {
                !is_reserved_style_name(&name)
                    && !names.iter().any(|n| n.eq_ignore_ascii_case(&name))
            })
            .ok_or_else(|| invalid(format!("구조화 저장: 사용할 수 없는 스타일 이름 '{name}'")))?;
        names.push(name);
        pending.push((def, based_on, next_style));
    }
    let known_ref = |reference: &str| {
        names.iter().any(|name| name == reference) || is_reserved_style_name(reference)
    };
    for (_, based_on, next_style) in &pending {
        if let Some(reference) = based_on.as_deref().filter(|r| !known_ref(r)) {
            return Err(invalid(format!(
                "구조화 저장: 기준 스타일 '{reference}'을 찾을 수 없습니다."
            )));
        }
        if let Some(reference) = next_style.as_deref().filter(|r| !known_ref(r)) {
            return Err(invalid(format!(
                "구조화 저장: 다음 단락 스타일 '{reference}'을 찾을 수 없습니다."
            )));
        }
    }
    for (start, _, _) in &pending {
        let mut seen: Vec<&str> = Vec::new();
        let mut current: Option<&str> = Some(start.name.as_str());
        while let Some(name) = current {
            if seen.contains(&name) {
                return Err(invalid("구조화 저장: 기준 스타일이 순환 참조됩니다."));
            }
            if seen.len() > pending.len() {
                return Err(invalid("구조화 저장: 기준 스타일이 순환 참조됩니다."));
            }
            seen.push(name);
            current = pending
                .iter()
                .find(|(def, _, _)| def.name == name)
                .and_then(|(_, based_on, _)| based_on.as_deref());
        }
    }
    Ok(pending.into_iter().map(|(def, _, _)| def).collect())
}

/// Every paragraph style name in the structured save must name a style of the same document, fail-closed.
pub(crate) fn check_document_style_refs(doc: &RichDocument) -> Result<(), ConsorsOfficeError> {
    let names: Vec<&str> = doc.styles.iter().map(|s| s.name.as_str()).collect();
    fn check_paragraph(
        paragraph: &RichParagraph,
        names: &[&str],
    ) -> Result<(), ConsorsOfficeError> {
        if let Some(name) = paragraph.word.style_name.as_deref() {
            if !names.contains(&name) {
                return Err(invalid(format!(
                    "구조화 저장: 문단이 참조하는 스타일 '{name}'이 없습니다."
                )));
            }
        }
        for tb in &paragraph.word.text_boxes {
            for nested in &tb.paragraphs {
                check_paragraph(nested, names)?;
            }
        }
        Ok(())
    }
    for block in &doc.blocks {
        if let RichBlock::Paragraph(p) = block {
            check_paragraph(p, &names)?;
        }
    }
    for paragraphs in [
        &doc.page_frame.header,
        &doc.page_frame.footer,
        &doc.page_frame.first_header,
        &doc.page_frame.first_footer,
        &doc.page_frame.even_header,
        &doc.page_frame.even_footer,
    ] {
        for paragraph in paragraphs {
            check_paragraph(paragraph, &names)?;
        }
    }
    Ok(())
}

// ---------------------------------------------------------------- open JSON

pub(crate) fn write_line(out: &mut String, key: &str, line: &RichBorderLine) {
    let _ = write!(
        out,
        "\"{key}\":{{\"style\":\"{}\",\"eighths\":{},\"space\":{}",
        line.style.wire_name(),
        line.eighths,
        line.space_pt
    );
    if let Some(color) = &line.color {
        let _ = write!(out, ",\"color\":\"{color}\"");
    }
    out.push('}');
}

/// `"math"` of a run that holds an equation.
pub(crate) fn write_run_math(out: &mut String, run: &RichRun) {
    if let Some(math) = &run.math {
        out.push_str(",\"math\":");
        push_json_str(out, math);
    }
    if let Some(fc) = &run.form_control {
        out.push_str(",\"formControl\":{");
        match fc.as_ref() {
            consorsoffice_formats::RichFormControl::CheckBox {
                name,
                checked,
                label,
            } => {
                out.push_str("\"kind\":\"checkbox\",\"name\":");
                push_json_str(out, name);
                let _ = write!(out, ",\"checked\":{checked},\"label\":");
                push_json_str(out, label);
            }
            consorsoffice_formats::RichFormControl::DropDown {
                name,
                options,
                selected,
            } => {
                out.push_str("\"kind\":\"dropdown\",\"name\":");
                push_json_str(out, name);
                let _ = write!(out, ",\"selected\":{selected},\"options\":[");
                for (i, opt) in options.iter().enumerate() {
                    if i > 0 {
                        out.push(',');
                    }
                    push_json_str(out, opt);
                }
                out.push(']');
            }
            consorsoffice_formats::RichFormControl::TextInput {
                name,
                value,
                default_text,
            } => {
                out.push_str("\"kind\":\"text\",\"name\":");
                push_json_str(out, name);
                out.push_str(",\"value\":");
                push_json_str(out, value);
                out.push_str(",\"defaultText\":");
                push_json_str(out, default_text);
            }
        }
        out.push('}');
    }
    if run.break_clear_all {
        out.push_str(",\"breakClearAll\":true");
    }
}

/// The paragraph keys of PD-401 of the open JSON, each when the paragraph has it. `write_paragraph` writes a paragraph of a
/// text box.
pub(crate) fn write_paragraph_blocks(
    out: &mut String,
    p: &RichParagraph,
    write_paragraph: fn(&mut String, &RichParagraph),
) {
    let w = &p.word;
    if !w.tab_stops.is_empty() {
        out.push_str(",\"tabs\":[");
        for (i, s) in w.tab_stops.iter().enumerate() {
            let _ = write!(
                out,
                "{}{{\"pos\":{},\"align\":\"{}\",\"leader\":\"{}\"}}",
                if i > 0 { "," } else { "" },
                s.pos_twips,
                s.align.wire_name(),
                s.leader.wire_name()
            );
        }
        out.push(']');
    }
    if let Some(b) = w.borders.as_ref().filter(|b| !b.is_empty()) {
        out.push_str(",\"border\":{");
        let mut first = true;
        for (key, side) in [
            ("top", &b.top),
            ("right", &b.right),
            ("bottom", &b.bottom),
            ("left", &b.left),
        ] {
            if let Some(line) = side {
                if !first {
                    out.push(',');
                }
                first = false;
                write_line(out, key, line);
            }
        }
        out.push('}');
    }
    if let Some(fill) = &w.shading {
        let _ = write!(out, ",\"shade\":\"{fill}\"");
    }
    if let Some(cap) = w.drop_cap {
        let _ = write!(
            out,
            ",\"dropCap\":{{\"lines\":{},\"margin\":{}",
            cap.lines, cap.in_margin
        );
        if cap.distance_twips > 0 {
            let _ = write!(out, ",\"distance\":{}", cap.distance_twips);
        }
        out.push('}');
    }
    if w.column_break_before {
        out.push_str(",\"columnBreak\":true");
    }
    if w.suppress_line_numbers {
        out.push_str(",\"suppressLineNumbers\":true");
    }
    if (1..=9).contains(&w.outline_level) {
        let _ = write!(out, ",\"outline\":{}", w.outline_level);
    }
    if let Some(look) = w.column_look {
        let _ = write!(
            out,
            ",\"columnLook\":{{\"separator\":{},\"narrow\":\"{}\"}}",
            look.separator,
            look.narrow.wire_name()
        );
    }
    if !w.text_boxes.is_empty() {
        out.push_str(",\"textBoxes\":[");
        for (i, b) in w.text_boxes.iter().enumerate() {
            let _ = write!(
                out,
                "{}{{\"widthEmu\":{},\"heightEmu\":{},\"wrap\":\"{}\",\"border\":{}",
                if i > 0 { "," } else { "" },
                b.width_emu,
                b.height_emu,
                b.wrap.wire_name(),
                b.border
            );
            if let Some(fill) = &b.fill {
                let _ = write!(out, ",\"fill\":\"{fill}\"");
            }
            let f = &b.format;
            if let Some(color) = &f.outline_color {
                let _ = write!(out, ",\"outlineColor\":\"{color}\"");
            }
            if let Some(w) = f.outline_eighths {
                let _ = write!(out, ",\"outlineEighths\":{w}");
            }
            if f.outline_dash != RichBorderStyle::Single {
                let _ = write!(out, ",\"outlineDash\":\"{}\"", f.outline_dash.wire_name());
            }
            if f.direction != RichTextDirection::Horizontal {
                let _ = write!(out, ",\"direction\":\"{}\"", f.direction.wire_name());
            }
            if let Some(warp) = &f.warp {
                out.push_str(",\"warp\":{\"preset\":");
                push_json_str(out, &warp.preset);
                if !warp.adj.is_empty() {
                    out.push_str(",\"adj\":{");
                    for (i, (name, value)) in warp.adj.iter().enumerate() {
                        if i > 0 {
                            out.push(',');
                        }
                        push_json_str(out, name);
                        let _ = write!(out, ":{value}");
                    }
                    out.push('}');
                }
                out.push('}');
            }
            if let Some(alt) = f.alt.as_deref().filter(|a| !a.is_empty()) {
                out.push_str(",\"alt\":");
                push_json_str(out, alt);
            }
            out.push_str(",\"paragraphs\":[");
            for (j, inner) in b.paragraphs.iter().enumerate() {
                if j > 0 {
                    out.push(',');
                }
                write_paragraph(out, inner);
            }
            out.push_str("]}");
        }
        out.push(']');
    }
    if let Some(name) = &w.style_name {
        out.push_str(",\"styleName\":");
        push_json_str(out, name);
    }
    if let Some(preserved) = w.source_xml.as_ref() {
        out.push_str(",\"sourceXml\":");
        push_json_str(out, &preserved.raw_xml);
        let _ = write!(
            out,
            ",\"sourceFp\":\"{}\"",
            consorsoffice_formats::docx_lossless::format_fingerprint_hex(preserved.fingerprint)
        );
    }
}

/// `,"styles":[…]` and the column look of the open JSON, each when the document has it.
pub(crate) fn write_doc_blocks(out: &mut String, doc: &RichDocument) {
    if !doc.styles.is_empty() {
        out.push_str(",\"styles\":[");
        for (i, s) in doc.styles.iter().enumerate() {
            if i > 0 {
                out.push(',');
            }
            out.push_str("{\"name\":");
            push_json_str(out, &s.name);
            if let Some(font) = &s.font {
                out.push_str(",\"font\":");
                push_json_str(out, font);
            }
            for (key, value) in [
                ("sizeHalfPt", s.size_half_pt.map(i64::from)),
                ("leftIndentTwips", s.left_indent_twips.map(i64::from)),
                (
                    "firstLineIndentTwips",
                    s.first_line_indent_twips.map(i64::from),
                ),
                ("spaceBeforeTwips", s.space_before_twips.map(i64::from)),
                ("spaceAfterTwips", s.space_after_twips.map(i64::from)),
            ] {
                if let Some(v) = value {
                    let _ = write!(out, ",\"{key}\":{v}");
                }
            }
            for (key, on) in [
                ("bold", s.bold),
                ("italic", s.italic),
                ("underline", s.underline),
            ] {
                if on {
                    let _ = write!(out, ",\"{key}\":true");
                }
            }
            if let Some(color) = &s.color {
                let _ = write!(out, ",\"color\":\"{color}\"");
            }
            if let Some(a) = s.alignment {
                let token = match a {
                    RichAlignment::Left => "left",
                    RichAlignment::Center => "center",
                    RichAlignment::Right => "right",
                    RichAlignment::Justify => "justify",
                    RichAlignment::Distribute => "distribute",
                };
                let _ = write!(out, ",\"align\":\"{token}\"");
            }
            if let Some(spacing) = s.line_spacing {
                write_line_spacing_json(out, spacing);
            }
            if !s.tab_stops.is_empty() {
                out.push_str(",\"tabs\":[");
                for (j, stop) in s.tab_stops.iter().enumerate() {
                    let _ = write!(
                        out,
                        "{}{{\"pos\":{},\"align\":\"{}\",\"leader\":\"{}\"}}",
                        if j > 0 { "," } else { "" },
                        stop.pos_twips,
                        stop.align.wire_name(),
                        stop.leader.wire_name()
                    );
                }
                out.push(']');
            }
            if let Some(b) = s.borders.as_ref().filter(|b| !b.is_empty()) {
                out.push_str(",\"border\":{");
                let mut first = true;
                for (key, side) in [
                    ("top", &b.top),
                    ("right", &b.right),
                    ("bottom", &b.bottom),
                    ("left", &b.left),
                ] {
                    if let Some(line) = side {
                        if !first {
                            out.push(',');
                        }
                        first = false;
                        write_line(out, key, line);
                    }
                }
                out.push('}');
            }
            if let Some(fill) = &s.shading {
                let _ = write!(out, ",\"shade\":\"{fill}\"");
            }
            if let Some(frame) = &s.frame {
                let _ = write!(
                    out,
                    ",\"frame\":{{\"wrap\":\"{}\",\"top\":{},\"bottom\":{},\"left\":{},\"right\":{},\"hAnchor\":\"{}\",\"vAnchor\":\"{}\",\"hAlign\":\"{}\",\"vAlign\":\"{}\"",
                    frame.wrap,
                    frame.top,
                    frame.bottom,
                    frame.left,
                    frame.right,
                    frame.h_anchor,
                    frame.v_anchor,
                    frame.h_align,
                    frame.v_align
                );
                if let Some(w) = frame.width {
                    let _ = write!(out, ",\"width\":{w}");
                }
                if let Some(h) = frame.height {
                    let _ = write!(out, ",\"height\":{h}");
                }
                out.push('}');
            }
            if let Some(n) = &s.numbering {
                out.push_str(",\"numbering\":{\"kind\":\"");
                out.push_str(&n.kind);
                let _ = write!(out, "\",\"numStyle\":\"{}\",\"format\":", n.num_style);
                push_json_str(out, &n.format);
                let _ = write!(
                    out,
                    ",\"start\":{},\"indentTwips\":{}}}",
                    n.start, n.indent_twips
                );
            }
            if let Some(lang) = s.language {
                let _ = write!(out, ",\"language\":\"{}\"", lang.wire_name());
            }
            if let Some(shortcut) = &s.shortcut {
                out.push_str(",\"shortcut\":");
                push_json_str(out, shortcut);
            }
            let fx = &s.advanced.fx;
            let packed = (u32::from(fx.double_strike))
                | (u32::from(fx.small_caps) << 1)
                | (u32::from(fx.all_caps) << 2)
                | (u32::from(fx.hidden) << 3)
                | (u32::from(fx.emphasis) << 4)
                | (u32::from(fx.underline_style) << 7);
            if packed != 0 {
                let _ = write!(out, ",\"textFx\":{packed}");
            }
            if let Some(color) = fx.underline_color {
                let _ = write!(out, ",\"underlineColor\":\"{color:06X}\"");
            }
            if let Some(color) = fx.text_fill_color {
                let _ = write!(out, ",\"textFill\":\"{color:06X}\"");
            }
            if let Some(color) = fx.text_outline_color {
                let _ = write!(out, ",\"textOutline\":\"{color:06X}\"");
            }
            if let Some(width) = fx.text_outline_width_qpt {
                let _ = write!(out, ",\"textOutlineWidth\":{width}");
            }
            if fx.text_shadow {
                out.push_str(",\"textShadow\":true");
            }
            if let Some(color) = fx.text_glow_color {
                let _ = write!(out, ",\"textGlow\":\"{color:06X}\"");
            }
            if fx.text_reflection {
                out.push_str(",\"textReflection\":true");
            }
            if s.style_type != RichStyleType::Paragraph {
                let _ = write!(out, ",\"styleType\":\"{}\"", s.style_type.wire_name());
            }
            if !s.q_format {
                out.push_str(",\"qFormat\":false");
            }
            if s.auto_update {
                out.push_str(",\"autoUpdate\":true");
            }
            if s.template_scope {
                out.push_str(",\"scope\":\"template\"");
            }
            out.push('}');
        }
        out.push(']');
    }
}
