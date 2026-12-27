//! The page setup of a document in the open and save JSON (PD-213): `"pageSetup":{"paper":{"width","height"},
//! "margins":{"top","bottom","header","footer","left","right"}}` in twips. `top` and `bottom` are the
//! distances from the page edge to the body, `header` and `footer` those to the header and footer areas
//! (`consorsoffice_formats::RichPageMargins`). Either key may be absent; a setup that leaves less than
//! `MIN_PAGE_BODY_TWIPS` of text room, a side over `MAX_PAGE_MARGIN_TWIPS` or a header or footer distance
//! beyond its body distance rejects the save.

use std::fmt::Write as _;

use consorsoffice_formats::json_out::push_json;
use consorsoffice_formats::rich_page_look::parse_rgb;
use consorsoffice_formats::rich_word_features::MAX_SECTION_BREAKS;
use consorsoffice_formats::{
    ConsorsOfficeError, RichBinding, RichBindingKind, RichDocGrid, RichDocGridKind,
    RichDrawingGrid, RichPageFrame, RichPageMargins, RichPaper, RichPaperSource,
    RichSectionDirection, RichSectionSetup, RichTextDirection, DEFAULT_DRAWING_GRID_SPACING_TWIPS,
    MAX_DRAWING_GRID_EVERY, MAX_GRID_CHARS_PER_LINE, MAX_GRID_LINES_PER_PAGE,
    MAX_PAGE_MARGIN_TWIPS,
};

use crate::convert_structured::{field, invalid, opt_bounded, JsonObject};
use crate::page_look_json::{parse_page_border_obj, write_page_border_value};
use serde::Serialize;

#[derive(Serialize)]
struct PaperOut {
    width: u32,
    height: u32,
}

#[derive(Serialize)]
struct MarginsOut {
    top: u32,
    bottom: u32,
    header: u32,
    footer: u32,
    left: u32,
    right: u32,
}

#[derive(Serialize)]
struct BindingOut {
    kind: &'static str,
    gutter: u32,
}

#[derive(Serialize)]
struct PaperSourceOut {
    first: u16,
    other: u16,
}

#[derive(Serialize)]
struct DocGridOut {
    #[serde(rename = "type")]
    kind: &'static str,
    #[serde(rename = "charsPerLine")]
    chars_per_line: u8,
    #[serde(rename = "linesPerPage")]
    lines_per_page: u16,
    #[serde(rename = "linePitch", skip_serializing_if = "is_zero_u16")]
    line_pitch: u16,
    #[serde(rename = "charSpace", skip_serializing_if = "is_zero_i16")]
    char_space: i16,
}

fn is_zero_u16(value: &u16) -> bool {
    *value == 0
}

fn is_zero_i16(value: &i16) -> bool {
    *value == 0
}

#[derive(Serialize)]
struct DrawingGridOut {
    #[serde(rename = "horizontalSpacing")]
    horizontal_spacing: u32,
    #[serde(rename = "verticalSpacing")]
    vertical_spacing: u32,
    #[serde(rename = "useMargins")]
    use_margins: bool,
    #[serde(rename = "horizontalOrigin")]
    horizontal_origin: u32,
    #[serde(rename = "verticalOrigin")]
    vertical_origin: u32,
    display: bool,
    #[serde(rename = "horizontalEvery")]
    horizontal_every: u8,
    #[serde(rename = "verticalEvery")]
    vertical_every: u8,
}

#[derive(Serialize)]
struct PageSetupOut {
    #[serde(skip_serializing_if = "Option::is_none")]
    paper: Option<PaperOut>,
    #[serde(skip_serializing_if = "Option::is_none")]
    margins: Option<MarginsOut>,
    #[serde(skip_serializing_if = "Option::is_none")]
    binding: Option<BindingOut>,
    #[serde(rename = "paperSource", skip_serializing_if = "Option::is_none")]
    paper_source: Option<PaperSourceOut>,
    #[serde(skip_serializing_if = "Option::is_none")]
    direction: Option<&'static str>,
    #[serde(rename = "docGrid", skip_serializing_if = "Option::is_none")]
    doc_grid: Option<DocGridOut>,
    #[serde(rename = "textDirection", skip_serializing_if = "Option::is_none")]
    text_direction: Option<&'static str>,
    #[serde(rename = "drawingGrid", skip_serializing_if = "Option::is_none")]
    drawing_grid: Option<DrawingGridOut>,
}

fn drawing_grid_out(grid: Option<RichDrawingGrid>) -> Option<DrawingGridOut> {
    let g = grid.and_then(RichDrawingGrid::checked)?;
    (!g.is_default()).then_some(DrawingGridOut {
        horizontal_spacing: g.horizontal_spacing,
        vertical_spacing: g.vertical_spacing,
        use_margins: g.use_margins,
        horizontal_origin: g.horizontal_origin,
        vertical_origin: g.vertical_origin,
        display: g.display,
        horizontal_every: g.horizontal_every,
        vertical_every: g.vertical_every,
    })
}

fn paper_source_out(source: RichPaperSource) -> Option<PaperSourceOut> {
    (!source.is_default()).then_some(PaperSourceOut {
        first: source.first,
        other: source.other,
    })
}

fn direction_out(direction: RichSectionDirection) -> Option<&'static str> {
    match direction {
        RichSectionDirection::LeftToRight => None,
        RichSectionDirection::RightToLeft => Some("rtl"),
    }
}

fn doc_grid_out(grid: RichDocGrid) -> Option<DocGridOut> {
    (!grid.is_default()).then_some(DocGridOut {
        kind: grid.kind.wire_name(),
        chars_per_line: grid.chars_per_line,
        lines_per_page: grid.lines_per_page,
        line_pitch: grid.line_pitch,
        char_space: grid.char_space,
    })
}

fn text_direction_out(direction: RichTextDirection) -> Option<&'static str> {
    match direction {
        RichTextDirection::Horizontal => None,
        RichTextDirection::Vertical => Some("vertical"),
    }
}

fn binding_out_explicit(binding: RichBinding) -> BindingOut {
    BindingOut {
        kind: match binding.kind {
            RichBindingKind::Single => "single",
            RichBindingKind::Duplex => "duplex",
            RichBindingKind::Top => "top",
            RichBindingKind::BookFold => "bookfold",
        },
        gutter: binding.gutter,
    }
}

fn binding_out(binding: RichBinding) -> Option<BindingOut> {
    (binding != RichBinding::default()).then_some(binding_out_explicit(binding))
}

/// `"pageSetup":{…},` (and `"sectionSetups":[…],` when distinct per-section setups exist) for the open JSON.
pub(crate) fn write_page_setup(out: &mut String, frame: &RichPageFrame) {
    let drawing_grid = drawing_grid_out(frame.drawing_grid);
    if frame.margins.is_some()
        || frame.paper.is_some()
        || !frame.paper_source.is_default()
        || frame.direction != RichSectionDirection::LeftToRight
        || !frame.doc_grid.is_default()
        || frame.text_direction != RichTextDirection::Horizontal
        || drawing_grid.is_some()
    {
        let setup = PageSetupOut {
            paper: frame.paper.map(|p| PaperOut {
                width: p.width,
                height: p.height,
            }),
            margins: frame.margins.map(|m| MarginsOut {
                top: m.top,
                bottom: m.bottom,
                header: m.header,
                footer: m.footer,
                left: m.left,
                right: m.right,
            }),
            binding: binding_out(frame.binding),
            paper_source: paper_source_out(frame.paper_source),
            direction: direction_out(frame.direction),
            doc_grid: doc_grid_out(frame.doc_grid),
            text_direction: text_direction_out(frame.text_direction),
            drawing_grid,
        };
        out.push_str("\"pageSetup\":");
        push_json(out, &setup);
        out.push(',');
    }
    if !frame.section_setups.is_empty() {
        out.push_str("\"sectionSetups\":[");
        for (idx, sec) in frame.section_setups.iter().enumerate() {
            if idx > 0 {
                out.push(',');
            }
            out.push('{');
            let mut need_comma = false;
            if let Some(p) = sec.paper {
                out.push_str("\"paper\":");
                push_json(
                    out,
                    &PaperOut {
                        width: p.width,
                        height: p.height,
                    },
                );
                need_comma = true;
            }
            if let Some(m) = sec.margins {
                if need_comma {
                    out.push(',');
                }
                out.push_str("\"margins\":");
                push_json(
                    out,
                    &MarginsOut {
                        top: m.top,
                        bottom: m.bottom,
                        header: m.header,
                        footer: m.footer,
                        left: m.left,
                        right: m.right,
                    },
                );
                need_comma = true;
            }
            if let Some(raw_b) = sec.binding {
                if raw_b != frame.binding || raw_b != RichBinding::default() {
                    if need_comma {
                        out.push(',');
                    }
                    out.push_str("\"binding\":");
                    push_json(out, &binding_out_explicit(raw_b));
                    need_comma = true;
                }
            }
            if let Some(border_opt) = &sec.page_border {
                if need_comma {
                    out.push(',');
                }
                out.push_str("\"pageBorder\":");
                match border_opt {
                    Some(border) => write_page_border_value(out, border),
                    None => out.push_str("null"),
                }
                need_comma = true;
            }
            if let Some(bg_opt) = sec.background_color {
                if need_comma {
                    out.push(',');
                }
                out.push_str("\"backgroundColor\":");
                match bg_opt {
                    Some(bg) => {
                        let _ = write!(out, "\"{bg:06X}\"");
                    }
                    None => out.push_str("null"),
                }
                need_comma = true;
            }
            if let Some(source) = sec.paper_source {
                if source != frame.paper_source {
                    if need_comma {
                        out.push(',');
                    }
                    out.push_str("\"paperSource\":");
                    push_json(
                        out,
                        &PaperSourceOut {
                            first: source.first,
                            other: source.other,
                        },
                    );
                    need_comma = true;
                }
            }
            if let Some(direction) = sec.direction {
                if direction != frame.direction {
                    if need_comma {
                        out.push(',');
                    }
                    out.push_str("\"direction\":");
                    let _ = write!(
                        out,
                        "\"{}\"",
                        if direction == RichSectionDirection::RightToLeft {
                            "rtl"
                        } else {
                            "ltr"
                        }
                    );
                    need_comma = true;
                }
            }
            if let Some(grid) = sec.doc_grid {
                if grid != frame.doc_grid {
                    if need_comma {
                        out.push(',');
                    }
                    out.push_str("\"docGrid\":");
                    push_json(
                        out,
                        &DocGridOut {
                            kind: grid.kind.wire_name(),
                            chars_per_line: grid.chars_per_line,
                            lines_per_page: grid.lines_per_page,
                            line_pitch: grid.line_pitch,
                            char_space: grid.char_space,
                        },
                    );
                    need_comma = true;
                }
            }
            if let Some(direction) = sec.text_direction {
                if direction != frame.text_direction {
                    if need_comma {
                        out.push(',');
                    }
                    out.push_str("\"textDirection\":");
                    let _ = write!(
                        out,
                        "\"{}\"",
                        if direction == RichTextDirection::Vertical {
                            "vertical"
                        } else {
                            "horizontal"
                        }
                    );
                }
            }
            out.push('}');
        }
        out.push_str("],");
    }
}

fn object<'a>(
    value: &'a consorsoffice_formats::StrictJsonValue,
    key: &str,
) -> Result<&'a JsonObject, ConsorsOfficeError> {
    value
        .as_object()
        .ok_or_else(|| invalid(format!("구조화 저장: '{key}'는 객체여야 합니다.")))
}

fn twips(obj: &JsonObject, key: &str, min: i64, scope: &str) -> Result<u32, ConsorsOfficeError> {
    opt_bounded(obj, key, min, i64::from(MAX_PAGE_MARGIN_TWIPS))?
        .map(|v| v as u32)
        .ok_or_else(|| invalid(format!("구조화 저장: '{scope}.{key}'가 필요합니다.")))
}

fn parse_paper(obj: &JsonObject) -> Result<RichPaper, ConsorsOfficeError> {
    Ok(RichPaper {
        width: twips(obj, "width", 1, "pageSetup.paper")?,
        height: twips(obj, "height", 1, "pageSetup.paper")?,
    })
}

fn parse_margins(obj: &JsonObject) -> Result<RichPageMargins, ConsorsOfficeError> {
    let value = |key: &str| twips(obj, key, 0, "pageSetup.margins");
    let margins = RichPageMargins {
        top: value("top")?,
        bottom: value("bottom")?,
        header: value("header")?,
        footer: value("footer")?,
        left: value("left")?,
        right: value("right")?,
    };
    if margins.header > margins.top || margins.footer > margins.bottom {
        return Err(invalid(
            "구조화 저장: 머리말·꼬리말 간격은 위·아래 여백보다 클 수 없습니다.",
        ));
    }
    Ok(margins)
}

pub(crate) struct ParsedSetup {
    pub margins: Option<RichPageMargins>,
    pub paper: Option<RichPaper>,
    pub binding: RichBinding,
    pub section_setups: Vec<RichSectionSetup>,
    pub paper_source: RichPaperSource,
    pub direction: RichSectionDirection,
    pub doc_grid: RichDocGrid,
    pub text_direction: RichTextDirection,
    pub drawing_grid: Option<RichDrawingGrid>,
}

fn parse_drawing_grid(
    obj: &JsonObject,
    scope: &str,
) -> Result<RichDrawingGrid, ConsorsOfficeError> {
    let horizontal_spacing = opt_bounded(
        obj,
        "horizontalSpacing",
        1,
        i64::from(MAX_PAGE_MARGIN_TWIPS),
    )?
    .map(|v| v as u32)
    .unwrap_or(DEFAULT_DRAWING_GRID_SPACING_TWIPS);
    let vertical_spacing =
        opt_bounded(obj, "verticalSpacing", 1, i64::from(MAX_PAGE_MARGIN_TWIPS))?
            .map(|v| v as u32)
            .unwrap_or(DEFAULT_DRAWING_GRID_SPACING_TWIPS);
    let use_margins = match field(obj, "useMargins") {
        None => true,
        Some(v) => v.as_bool().ok_or_else(|| {
            invalid(format!(
                "구조화 저장: '{scope}.useMargins'는 불리언이어야 합니다."
            ))
        })?,
    };
    let horizontal_origin =
        opt_bounded(obj, "horizontalOrigin", 0, i64::from(MAX_PAGE_MARGIN_TWIPS))?.unwrap_or(0)
            as u32;
    let vertical_origin = opt_bounded(obj, "verticalOrigin", 0, i64::from(MAX_PAGE_MARGIN_TWIPS))?
        .unwrap_or(0) as u32;
    let display = match field(obj, "display") {
        None => false,
        Some(v) => v.as_bool().ok_or_else(|| {
            invalid(format!(
                "구조화 저장: '{scope}.display'는 불리언이어야 합니다."
            ))
        })?,
    };
    let horizontal_every =
        opt_bounded(obj, "horizontalEvery", 0, i64::from(MAX_DRAWING_GRID_EVERY))?.unwrap_or(2)
            as u8;
    let vertical_every =
        opt_bounded(obj, "verticalEvery", 0, i64::from(MAX_DRAWING_GRID_EVERY))?.unwrap_or(1) as u8;
    Ok(RichDrawingGrid {
        horizontal_spacing,
        vertical_spacing,
        use_margins,
        horizontal_origin,
        vertical_origin,
        display,
        horizontal_every,
        vertical_every,
    })
}

fn parse_paper_source(
    obj: &JsonObject,
    _scope: &str,
) -> Result<RichPaperSource, ConsorsOfficeError> {
    let bin = |key: &str| -> Result<u16, ConsorsOfficeError> {
        Ok(opt_bounded(obj, key, 0, i64::from(u16::MAX))?
            .map(|v| v as u16)
            .unwrap_or(0))
    };
    Ok(RichPaperSource {
        first: bin("first")?,
        other: bin("other")?,
    })
}

fn parse_doc_grid(obj: &JsonObject, scope: &str) -> Result<RichDocGrid, ConsorsOfficeError> {
    let kind = match crate::convert_structured::opt_str(obj, "type")? {
        None | Some("default") => RichDocGridKind::Default,
        Some("lines") => RichDocGridKind::Lines,
        Some("linesAndChars") => RichDocGridKind::LinesAndChars,
        Some("snapToChars") => RichDocGridKind::SnapToChars,
        Some(other) => {
            return Err(invalid(format!(
                "구조화 저장: '{scope}.type'이 올바르지 않습니다: {other}"
            )))
        }
    };
    let chars_per_line =
        opt_bounded(obj, "charsPerLine", 0, i64::from(MAX_GRID_CHARS_PER_LINE))?.unwrap_or(0) as u8;
    let lines_per_page = opt_bounded(obj, "linesPerPage", 0, i64::from(MAX_GRID_LINES_PER_PAGE))?
        .unwrap_or(0) as u16;
    let line_pitch = opt_bounded(obj, "linePitch", 0, i64::from(u16::MAX))?.unwrap_or(0) as u16;
    let char_space = opt_bounded(obj, "charSpace", 0, i64::from(i16::MAX))?.unwrap_or(0) as i16;
    Ok(RichDocGrid {
        kind,
        chars_per_line,
        lines_per_page,
        line_pitch,
        char_space,
    })
}

fn parse_direction(value: &str, scope: &str) -> Result<RichSectionDirection, ConsorsOfficeError> {
    match value.trim() {
        "ltr" => Ok(RichSectionDirection::LeftToRight),
        "rtl" => Ok(RichSectionDirection::RightToLeft),
        _ => Err(invalid(format!(
            "구조화 저장: '{scope}'는 ltr 또는 rtl이어야 합니다."
        ))),
    }
}

fn parse_text_direction(value: &str, scope: &str) -> Result<RichTextDirection, ConsorsOfficeError> {
    match value.trim() {
        "horizontal" => Ok(RichTextDirection::Horizontal),
        "vertical" => Ok(RichTextDirection::Vertical),
        _ => Err(invalid(format!(
            "구조화 저장: '{scope}'는 horizontal 또는 vertical이어야 합니다."
        ))),
    }
}

fn parse_section_setups(
    entries: &JsonObject,
    base_paper: Option<RichPaper>,
    base_margins: Option<RichPageMargins>,
    base_binding: RichBinding,
) -> Result<Vec<RichSectionSetup>, ConsorsOfficeError> {
    let Some(value) = field(entries, "sectionSetups") else {
        return Ok(Vec::new());
    };
    let arr = value
        .as_array()
        .ok_or_else(|| invalid("구조화 저장: 'sectionSetups'는 배열이어야 합니다."))?;
    if arr.len() > MAX_SECTION_BREAKS + 1 {
        return Err(invalid(format!(
            "구조화 저장: 'sectionSetups'는 최대 {}개 구역까지만 허용됩니다.",
            MAX_SECTION_BREAKS + 1
        )));
    }
    let mut out = Vec::with_capacity(arr.len());
    for (idx, item) in arr.iter().enumerate() {
        let obj = object(item, "sectionSetups[]")?;
        let paper = field(obj, "paper")
            .map(|v| object(v, "sectionSetups.paper").and_then(parse_paper))
            .transpose()?;
        let margins = field(obj, "margins")
            .map(|v| object(v, "sectionSetups.margins").and_then(parse_margins))
            .transpose()?;
        let binding = field(obj, "binding")
            .map(|v| object(v, "sectionSetups.binding").and_then(parse_binding))
            .transpose()?;
        let page_border = match consorsoffice_formats::StrictJsonValue::get_field(obj, "pageBorder")
        {
            None => None,
            Some(consorsoffice_formats::StrictJsonValue::Null) => Some(None),
            Some(v) => Some(Some(parse_page_border_obj(v, "sectionSetups.pageBorder")?)),
        };
        let background_color = match consorsoffice_formats::StrictJsonValue::get_field(
            obj,
            "backgroundColor",
        ) {
            None => None,
            Some(consorsoffice_formats::StrictJsonValue::Null) => Some(None),
            Some(v) => {
                let raw = v.as_str().ok_or_else(|| {
                        invalid(
                            "구조화 저장: 'sectionSetups.backgroundColor'는 RRGGBB 색 또는 null이어야 합니다.",
                        )
                    })?;
                if raw.is_empty() {
                    None
                } else {
                    Some(Some(parse_rgb(raw).ok_or_else(|| {
                            invalid(
                                "구조화 저장: 'sectionSetups.backgroundColor'는 RRGGBB 색이어야 합니다.",
                            )
                        })?))
                }
            }
        };
        let paper_source = field(obj, "paperSource")
            .map(|v| {
                object(v, "sectionSetups.paperSource")
                    .and_then(|o| parse_paper_source(o, "sectionSetups.paperSource"))
            })
            .transpose()?;
        let direction = crate::convert_structured::opt_str(obj, "direction")?
            .map(|v| parse_direction(v, "sectionSetups.direction"))
            .transpose()?;
        let doc_grid = field(obj, "docGrid")
            .map(|v| {
                object(v, "sectionSetups.docGrid")
                    .and_then(|o| parse_doc_grid(o, "sectionSetups.docGrid"))
            })
            .transpose()?;
        let text_direction = crate::convert_structured::opt_str(obj, "textDirection")?
            .map(|v| parse_text_direction(v, "sectionSetups.textDirection"))
            .transpose()?;
        let eff_p = paper.or(base_paper);
        let eff_m = margins.or(base_margins);
        let eff_b = binding.unwrap_or(base_binding);
        if let (Some(p), Some(m)) = (eff_p, eff_m) {
            if !p.holds_bound(&m, eff_b) {
                return Err(invalid(format!(
                    "구조화 저장: 구역 {}의 여백이 커서 본문이 남지 않습니다.",
                    idx + 1
                )));
            }
        }
        let sec = RichSectionSetup {
            paper,
            margins,
            binding,
            page_border,
            background_color,
            paper_source,
            direction,
            doc_grid,
            text_direction,
        }
        .checked()
        .ok_or_else(|| {
            invalid(format!(
                "구조화 저장: 구역 {}의 쪽 설정이 허용 범위를 벗어났습니다.",
                idx + 1
            ))
        })?;
        out.push(sec);
    }
    Ok(out)
}

/// The `"pageSetup"` and `"sectionSetups"` of a document payload.
pub(crate) fn parse_page_setup(entries: &JsonObject) -> Result<ParsedSetup, ConsorsOfficeError> {
    let mut paper_source = RichPaperSource::default();
    let mut direction = RichSectionDirection::LeftToRight;
    let mut doc_grid = RichDocGrid::default();
    let mut text_direction = RichTextDirection::Horizontal;
    let mut drawing_grid = None;
    let (margins, paper, binding) = match field(entries, "pageSetup") {
        None => (None, None, RichBinding::default()),
        Some(value) => {
            let setup = object(value, "pageSetup")?;
            let paper = field(setup, "paper")
                .map(|v| object(v, "pageSetup.paper").and_then(parse_paper))
                .transpose()?;
            let margins = field(setup, "margins")
                .map(|v| object(v, "pageSetup.margins").and_then(parse_margins))
                .transpose()?;
            let binding = field(setup, "binding")
                .map(|v| object(v, "pageSetup.binding").and_then(parse_binding))
                .transpose()?
                .unwrap_or_default();
            if let Some(v) = field(setup, "paperSource") {
                paper_source = parse_paper_source(
                    object(v, "pageSetup.paperSource")?,
                    "pageSetup.paperSource",
                )?;
            }
            if let Some(v) = crate::convert_structured::opt_str(setup, "direction")? {
                direction = parse_direction(v, "pageSetup.direction")?;
            }
            if let Some(v) = field(setup, "docGrid") {
                doc_grid = parse_doc_grid(object(v, "pageSetup.docGrid")?, "pageSetup.docGrid")?;
            }
            if let Some(v) = crate::convert_structured::opt_str(setup, "textDirection")? {
                text_direction = parse_text_direction(v, "pageSetup.textDirection")?;
            }
            if let Some(v) = field(setup, "drawingGrid") {
                let parsed = parse_drawing_grid(
                    object(v, "pageSetup.drawingGrid")?,
                    "pageSetup.drawingGrid",
                )?;
                if !parsed.is_default() {
                    drawing_grid = Some(parsed);
                }
            }
            if let (Some(p), Some(m)) = (paper, margins) {
                if !p.holds_bound(&m, binding) {
                    return Err(invalid("구조화 저장: 여백이 커서 본문이 남지 않습니다."));
                }
            }
            (margins, paper, binding)
        }
    };
    let section_setups = parse_section_setups(entries, paper, margins, binding)?;
    Ok(ParsedSetup {
        margins,
        paper,
        binding,
        section_setups,
        paper_source,
        direction,
        doc_grid,
        text_direction,
        drawing_grid,
    })
}

fn parse_binding(obj: &JsonObject) -> Result<RichBinding, ConsorsOfficeError> {
    let kind = match crate::convert_structured::opt_str(obj, "kind")? {
        Some("single") | None => RichBindingKind::Single,
        Some("duplex") => RichBindingKind::Duplex,
        Some("top") => RichBindingKind::Top,
        Some("bookfold") => RichBindingKind::BookFold,
        Some(_) => {
            return Err(invalid(
                "구조화 저장: 'pageSetup.binding.kind'가 올바르지 않습니다.",
            ))
        }
    };
    let gutter =
        opt_bounded(obj, "gutter", 0, i64::from(MAX_PAGE_MARGIN_TWIPS))?.unwrap_or(0) as u32;
    Ok(RichBinding { kind, gutter })
}

#[cfg(test)]
mod tests {
    use super::*;
    use consorsoffice_formats::StrictJsonValue;

    #[test]
    fn section_background_color_distinguishes_inherit_explicit_null_and_rgb_in_json() {
        let frame = RichPageFrame {
            page_color: Some(0xFFF3CD),
            section_setups: vec![
                RichSectionSetup {
                    background_color: Some(Some(0xFFF3CD)),
                    ..RichSectionSetup::default()
                },
                RichSectionSetup {
                    background_color: Some(None),
                    ..RichSectionSetup::default()
                },
                RichSectionSetup::default(),
            ],
            ..RichPageFrame::default()
        };
        let mut json = String::from("{");
        write_page_setup(&mut json, &frame);
        json.push_str("\"ok\":true}");
        assert!(json.contains(r#""backgroundColor":"FFF3CD""#));
        assert!(json.contains(r#""backgroundColor":null"#));

        let parsed = StrictJsonValue::parse(&json).expect("valid strict json");
        let entries = parsed.as_object().expect("json object");
        let parsed = parse_page_setup(entries).expect("parse sectionSetups");
        let setups = parsed.section_setups;
        assert_eq!(setups.len(), 3);
        assert_eq!(setups[0].background_color, Some(Some(0xFFF3CD)));
        assert_eq!(setups[1].background_color, Some(None));
        assert_eq!(setups[2].background_color, None);

        let bad = StrictJsonValue::parse(r#"{"sectionSetups":[{"backgroundColor":123}]}"#).unwrap();
        assert!(parse_page_setup(bad.as_object().unwrap()).is_err());
        let bad_hex =
            StrictJsonValue::parse(r#"{"sectionSetups":[{"backgroundColor":"not-hex"}]}"#).unwrap();
        assert!(parse_page_setup(bad_hex.as_object().unwrap()).is_err());
    }

    #[test]
    fn section_flow_fields_round_trip_and_reject_bad_values() {
        let frame = RichPageFrame {
            paper: Some(RichPaper::A4),
            margins: Some(RichPageMargins::DOC_DEFAULT),
            paper_source: RichPaperSource { first: 2, other: 3 },
            direction: RichSectionDirection::RightToLeft,
            doc_grid: RichDocGrid {
                kind: RichDocGridKind::LinesAndChars,
                chars_per_line: 40,
                lines_per_page: 30,
                line_pitch: 0,
                char_space: 0,
            },
            text_direction: RichTextDirection::Vertical,
            section_setups: vec![
                RichSectionSetup::default(),
                RichSectionSetup {
                    paper_source: Some(RichPaperSource { first: 4, other: 5 }),
                    direction: Some(RichSectionDirection::LeftToRight),
                    doc_grid: Some(RichDocGrid {
                        kind: RichDocGridKind::Lines,
                        chars_per_line: 0,
                        lines_per_page: 20,
                        line_pitch: 0,
                        char_space: 0,
                    }),
                    text_direction: Some(RichTextDirection::Horizontal),
                    ..RichSectionSetup::default()
                },
            ],
            ..RichPageFrame::default()
        };
        let mut json = String::from("{");
        write_page_setup(&mut json, &frame);
        json.push_str("\"ok\":true}");
        assert!(
            json.contains(r#""paperSource":{"first":2,"other":3}"#),
            "{json}"
        );
        assert!(json.contains(r#""direction":"rtl""#), "{json}");
        assert!(
            json.contains(
                r#""docGrid":{"type":"linesAndChars","charsPerLine":40,"linesPerPage":30}"#
            ),
            "{json}"
        );
        assert!(json.contains(r#""textDirection":"vertical""#), "{json}");
        assert!(
            json.contains(r#""paperSource":{"first":4,"other":5}"#),
            "{json}"
        );
        assert!(json.contains(r#""direction":"ltr""#), "{json}");
        assert!(
            json.contains(r#""docGrid":{"type":"lines","charsPerLine":0,"linesPerPage":20}"#),
            "{json}"
        );
        assert!(json.contains(r#""textDirection":"horizontal""#), "{json}");

        let parsed = StrictJsonValue::parse(&json).expect("valid strict json");
        let parsed =
            parse_page_setup(parsed.as_object().expect("json object")).expect("parse flow");
        assert_eq!(parsed.paper_source, RichPaperSource { first: 2, other: 3 });
        assert_eq!(parsed.direction, RichSectionDirection::RightToLeft);
        assert_eq!(parsed.doc_grid.kind, RichDocGridKind::LinesAndChars);
        assert_eq!(parsed.doc_grid.chars_per_line, 40);
        assert_eq!(parsed.doc_grid.lines_per_page, 30);
        assert_eq!(parsed.text_direction, RichTextDirection::Vertical);
        assert_eq!(
            parsed.section_setups[1].paper_source,
            Some(RichPaperSource { first: 4, other: 5 })
        );
        assert_eq!(
            parsed.section_setups[1].direction,
            Some(RichSectionDirection::LeftToRight)
        );
        assert_eq!(
            parsed.section_setups[1].doc_grid.map(|g| g.kind),
            Some(RichDocGridKind::Lines)
        );
        assert_eq!(
            parsed.section_setups[1].text_direction,
            Some(RichTextDirection::Horizontal)
        );

        for bad in [
            r#"{"pageSetup":{"direction":"sideways"}}"#,
            r#"{"pageSetup":{"textDirection":"diagonal"}}"#,
            r#"{"pageSetup":{"docGrid":{"type":"bogus"}}}"#,
            r#"{"pageSetup":{"docGrid":{"type":"lines","charsPerLine":46}}}"#,
            r#"{"pageSetup":{"docGrid":{"type":"lines","linesPerPage":51}}}"#,
            r#"{"pageSetup":{"paperSource":{"first":-1,"other":0}}}"#,
        ] {
            let value = StrictJsonValue::parse(bad).unwrap();
            assert!(
                parse_page_setup(value.as_object().unwrap()).is_err(),
                "refuse {bad}"
            );
        }
    }

    #[test]
    fn drawing_grid_round_trips_in_json_and_refuses_out_of_bounds_values() {
        let frame = RichPageFrame {
            drawing_grid: Some(RichDrawingGrid {
                horizontal_spacing: 283,
                vertical_spacing: 340,
                use_margins: false,
                horizontal_origin: 567,
                vertical_origin: 425,
                display: true,
                horizontal_every: 3,
                vertical_every: 2,
            }),
            ..RichPageFrame::default()
        };
        let mut json = String::from("{");
        write_page_setup(&mut json, &frame);
        json.push_str("\"ok\":true}");
        assert!(json.contains(r#""drawingGrid":{"#), "{json}");
        assert!(json.contains(r#""horizontalSpacing":283"#), "{json}");
        assert!(json.contains(r#""verticalSpacing":340"#), "{json}");
        assert!(json.contains(r#""useMargins":false"#), "{json}");
        assert!(json.contains(r#""horizontalOrigin":567"#), "{json}");
        assert!(json.contains(r#""verticalOrigin":425"#), "{json}");
        assert!(json.contains(r#""display":true"#), "{json}");
        assert!(json.contains(r#""horizontalEvery":3"#), "{json}");
        assert!(json.contains(r#""verticalEvery":2"#), "{json}");

        let parsed = StrictJsonValue::parse(&json).expect("valid strict json");
        let parsed = parse_page_setup(parsed.as_object().expect("obj")).expect("parse dg");
        assert_eq!(parsed.drawing_grid, frame.drawing_grid);

        for bad in [
            r#"{"pageSetup":{"drawingGrid":{"horizontalSpacing":0}}}"#,
            r#"{"pageSetup":{"drawingGrid":{"verticalSpacing":40000}}}"#,
            r#"{"pageSetup":{"drawingGrid":{"horizontalOrigin":-1}}}"#,
            r#"{"pageSetup":{"drawingGrid":{"horizontalEvery":31}}}"#,
            r#"{"pageSetup":{"drawingGrid":{"verticalEvery":99}}}"#,
            r#"{"pageSetup":{"drawingGrid":{"useMargins":"yes"}}}"#,
            r#"{"pageSetup":{"drawingGrid":{"display":1}}}"#,
        ] {
            let value = StrictJsonValue::parse(bad).unwrap();
            assert!(
                parse_page_setup(value.as_object().unwrap()).is_err(),
                "refuse {bad}"
            );
        }
    }
}
