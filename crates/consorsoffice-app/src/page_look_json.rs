//! The page color, the page picture and the page border of a document in the open and save JSON (PD-446, PD-565):
//! `"pageColor":"RRGGBB"`, `"pageImage":{"format","base64","alt"}` and `"pageBorder":{"top","right","bottom","left":
//! {"style","eighths","color","space"},"fromText":bool,"effect":"none"|"shadow"|"threeD"}`. The sides are the paragraph
//! border's (`consorsoffice_formats::rich_word_blocks::RichBorderLine`: width 2 to 96 eighths of a point, distance 0 to 31 pt,
//! a six digit color). A color that is not `RRGGBB`, a picture that is not PNG/JPEG, a side out of bounds, an unknown effect
//! or a border with no side rejects the save instead of being dropped.

use std::fmt::Write;

use consorsoffice_formats::rich_page_look::parse_rgb;
use consorsoffice_formats::{
    base64_codec, ConsorsOfficeError, RichImage, RichPageBorder, RichPageBorderArt,
    RichPageBorderDisplay, RichPageBorderEffect, RichPageFill, RichPageFrame, RichPageGradient,
    RichPageGradientStyle, RichPagePattern, DEFAULT_ART_BORDER_PT, MAX_ART_BORDER_PT,
    MAX_IMAGE_BYTES, MAX_PAGE_PATTERN, MIN_ART_BORDER_PT,
};

use crate::convert_structured::convert_structured_blocks::{parse_border_side, write_line};
use crate::convert_structured::{
    as_object, field, invalid, opt_bool, opt_bounded, opt_str, JsonObject,
};
use consorsoffice_formats::rich_word_blocks::RichParaBorders;

pub(crate) fn parse_page_border_obj(
    value: &consorsoffice_formats::StrictJsonValue,
    scope: &str,
) -> Result<RichPageBorder, ConsorsOfficeError> {
    let obj = as_object(value, scope)?;
    let effect = match opt_str(obj, "effect")?.filter(|e| !e.is_empty()) {
        None => RichPageBorderEffect::None,
        Some(name) => RichPageBorderEffect::from_wire_name(name).ok_or_else(|| {
            invalid(format!(
                "구조화 저장: 알 수 없는 페이지 테두리 효과 '{name}'"
            ))
        })?,
    };
    let art = match opt_str(obj, "art")?.filter(|a| !a.is_empty() && *a != "none") {
        None => None,
        Some(name) => Some(RichPageBorderArt::from_wire_name(name).ok_or_else(|| {
            invalid(format!(
                "구조화 저장: 알 수 없는 페이지 그림 테두리 '{name}'"
            ))
        })?),
    };
    let art_size_pt = if art.is_some() {
        Some(
            opt_bounded(
                obj,
                "artSizePt",
                i64::from(MIN_ART_BORDER_PT),
                i64::from(MAX_ART_BORDER_PT),
            )?
            .unwrap_or(i64::from(DEFAULT_ART_BORDER_PT)) as u8,
        )
    } else {
        None
    };
    let surround_header = if field(obj, "surroundHeader").is_some() {
        opt_bool(obj, "surroundHeader")?
    } else {
        true
    };
    let surround_footer = if field(obj, "surroundFooter").is_some() {
        opt_bool(obj, "surroundFooter")?
    } else {
        true
    };
    let display = match opt_str(obj, "display")?.filter(|d| !d.is_empty()) {
        None => RichPageBorderDisplay::AllPages,
        Some(name) => RichPageBorderDisplay::from_wire_name(name).ok_or_else(|| {
            invalid(format!(
                "구조화 저장: 알 수 없는 페이지 테두리 적용 범위 '{name}'"
            ))
        })?,
    };
    let always_in_front = if field(obj, "alwaysInFront").is_some() {
        opt_bool(obj, "alwaysInFront")?
    } else {
        true
    };
    let align_borders_and_edges = opt_bool(obj, "alignBordersAndEdges")?;
    RichPageBorder {
        borders: RichParaBorders {
            top: parse_border_side(obj, "top")?,
            right: parse_border_side(obj, "right")?,
            bottom: parse_border_side(obj, "bottom")?,
            left: parse_border_side(obj, "left")?,
        },
        from_text: opt_bool(obj, "fromText")?,
        effect,
        art,
        art_size_pt,
        surround_header,
        surround_footer,
        display,
        always_in_front,
        align_borders_and_edges,
    }
    .checked()
    .ok_or_else(|| {
        invalid(format!(
            "구조화 저장: '{scope}'에 테두리가 없거나 범위를 벗어났습니다."
        ))
    })
}

fn parse_page_image(
    value: &consorsoffice_formats::StrictJsonValue,
) -> Result<RichImage, ConsorsOfficeError> {
    let obj = as_object(value, "pageImage")?;
    let encoded = opt_str(obj, "base64")?
        .ok_or_else(|| invalid("구조화 저장: 'pageImage'에는 'base64'가 필요합니다."))?;
    if encoded.len() / 4 * 3 > MAX_IMAGE_BYTES + 3 {
        return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
            "그림 크기가 한도({MAX_IMAGE_BYTES}바이트)를 넘었습니다."
        )));
    }
    let bytes = base64_codec::decode(encoded)
        .ok_or_else(|| invalid("구조화 저장: 'pageImage'의 'base64'가 올바르지 않습니다."))?;
    RichImage::new(bytes, opt_str(obj, "alt")?.unwrap_or(""))
}

fn parse_rgb_field(obj: &JsonObject, key: &str, scope: &str) -> Result<u32, ConsorsOfficeError> {
    let raw = opt_str(obj, key)?
        .filter(|c| !c.is_empty())
        .ok_or_else(|| {
            invalid(format!(
                "구조화 저장: '{scope}'에는 '{key}' 색이 필요합니다."
            ))
        })?;
    parse_rgb(raw).ok_or_else(|| {
        invalid(format!(
            "구조화 저장: '{scope}'의 '{key}'는 RRGGBB 색이어야 합니다."
        ))
    })
}

fn parse_page_fill(
    value: &consorsoffice_formats::StrictJsonValue,
) -> Result<RichPageFill, ConsorsOfficeError> {
    let obj = as_object(value, "pageFill")?;
    let kind = opt_str(obj, "kind")?.unwrap_or_default();
    let fill = match kind {
        "gradient" => {
            let style = match opt_str(obj, "style")?.filter(|s| !s.is_empty()) {
                None => RichPageGradientStyle::default(),
                Some(name) => RichPageGradientStyle::from_wire_name(name).ok_or_else(|| {
                    invalid(format!(
                        "구조화 저장: 알 수 없는 페이지 그라데이션 스타일 '{name}'"
                    ))
                })?,
            };
            RichPageFill::Gradient(RichPageGradient {
                color1: parse_rgb_field(obj, "color1", "pageFill")?,
                color2: parse_rgb_field(obj, "color2", "pageFill")?,
                style,
            })
        }
        "pattern" => {
            let pattern = opt_bounded(obj, "pattern", 1, i64::from(MAX_PAGE_PATTERN))?
                .ok_or_else(|| invalid("구조화 저장: 'pageFill'에는 'pattern'이 필요합니다."))?
                as u8;
            RichPageFill::Pattern(RichPagePattern {
                pattern,
                foreground: parse_rgb_field(obj, "foreground", "pageFill")?,
                background: parse_rgb_field(obj, "background", "pageFill")?,
            })
        }
        other => {
            return Err(invalid(format!(
                "구조화 저장: 알 수 없는 페이지 채우기 종류 '{other}'"
            )))
        }
    };
    fill.checked()
        .ok_or_else(|| invalid("구조화 저장: 'pageFill'의 값이 범위를 벗어났습니다."))
}

#[derive(Debug, PartialEq, Eq)]
pub(crate) struct ParsedPageLook {
    pub color: Option<u32>,
    pub border: Option<RichPageBorder>,
    pub image: Option<RichImage>,
    pub image_tile: bool,
    pub fill: Option<RichPageFill>,
}

/// `pageColor`, `pageImage`, `pageImage.tile`, `pageFill` and `pageBorder` of a document payload.
pub(crate) fn parse_page_look(entries: &JsonObject) -> Result<ParsedPageLook, ConsorsOfficeError> {
    let color = match opt_str(entries, "pageColor")?.filter(|c| !c.is_empty()) {
        None => None,
        Some(raw) => Some(
            parse_rgb(raw)
                .ok_or_else(|| invalid("구조화 저장: 'pageColor'는 RRGGBB 색이어야 합니다."))?,
        ),
    };
    let image = field(entries, "pageImage")
        .map(parse_page_image)
        .transpose()?;
    let image_tile = match field(entries, "pageImage") {
        Some(value) => opt_bool(as_object(value, "pageImage")?, "tile")?,
        None => false,
    };
    let fill = field(entries, "pageFill")
        .map(parse_page_fill)
        .transpose()?;
    let border = field(entries, "pageBorder")
        .map(|value| parse_page_border_obj(value, "pageBorder"))
        .transpose()?;
    Ok(ParsedPageLook {
        color,
        border,
        image,
        image_tile,
        fill,
    })
}

pub(crate) fn write_page_border_value(out: &mut String, border: &RichPageBorder) {
    out.push('{');
    for (key, side) in [
        ("top", &border.borders.top),
        ("right", &border.borders.right),
        ("bottom", &border.borders.bottom),
        ("left", &border.borders.left),
    ] {
        if let Some(line) = side {
            write_line(out, key, line);
            out.push(',');
        }
    }
    let _ = write!(
        out,
        "\"fromText\":{},\"effect\":\"{}\"",
        border.from_text,
        border.effect.wire_name()
    );
    if let (Some(art), Some(sz)) = (border.art, border.art_size_pt) {
        let _ = write!(out, ",\"art\":\"{}\",\"artSizePt\":{sz}", art.wire_name());
    }
    if !border.surround_header {
        out.push_str(",\"surroundHeader\":false");
    }
    if !border.surround_footer {
        out.push_str(",\"surroundFooter\":false");
    }
    if border.display != RichPageBorderDisplay::AllPages {
        let _ = write!(out, ",\"display\":\"{}\"", border.display.wire_name());
    }
    if !border.always_in_front {
        out.push_str(",\"alwaysInFront\":false");
    }
    if border.align_borders_and_edges {
        out.push_str(",\"alignBordersAndEdges\":true");
    }
    out.push('}');
}

/// `,"pageColor":"…","pageImage":{…},"pageBorder":{…}` of the open JSON, each when the document has it.
pub(crate) fn write_page_look(out: &mut String, frame: &RichPageFrame) {
    if let Some(color) = frame.page_color {
        let _ = write!(out, ",\"pageColor\":\"{:06X}\"", color & 0xFF_FFFF);
    }
    if let Some(image) = frame.page_image.as_ref() {
        out.push_str(",\"pageImage\":{");
        crate::convert_structured::convert_structured_table::write_image_fields(out, image);
        if frame.page_image_tile {
            out.push_str(",\"tile\":true");
        }
        out.push('}');
    }
    if let Some(fill) = frame.page_fill.as_ref() {
        match fill {
            RichPageFill::Gradient(g) => {
                let _ = write!(
                    out,
                    ",\"pageFill\":{{\"kind\":\"gradient\",\"color1\":\"{:06X}\",\"color2\":\"{:06X}\",\"style\":\"{}\"}}",
                    g.color1 & 0xFF_FFFF,
                    g.color2 & 0xFF_FFFF,
                    g.style.wire_name()
                );
            }
            RichPageFill::Pattern(p) => {
                let _ = write!(
                    out,
                    ",\"pageFill\":{{\"kind\":\"pattern\",\"pattern\":{},\"foreground\":\"{:06X}\",\"background\":\"{:06X}\"}}",
                    p.pattern,
                    p.foreground & 0xFF_FFFF,
                    p.background & 0xFF_FFFF
                );
            }
        }
    }
    let Some(border) = frame.page_border.as_ref() else {
        return;
    };
    out.push_str(",\"pageBorder\":");
    write_page_border_value(out, border);
}

#[cfg(test)]
mod tests {
    use super::*;
    use consorsoffice_formats::StrictJsonValue;

    const PNG_B64: &str =
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

    fn entries(json: &str) -> StrictJsonValue {
        StrictJsonValue::parse(json).expect("json")
    }

    fn parse(json: &str) -> Result<ParsedPageLook, ConsorsOfficeError> {
        let value = entries(json);
        parse_page_look(value.as_object().expect("object"))
    }

    #[test]
    fn a_color_and_a_border_are_read_and_written_back() {
        let parsed = parse(
            r##"{"pageColor":"fff2cc","pageBorder":{"top":{"style":"double","eighths":12,"color":"1F4E79","space":24},"left":{"style":"single","eighths":4,"space":0},"fromText":true,"effect":"shadow"}}"##,
        )
        .expect("parsed");
        assert!(parsed.image.is_none());
        assert!(parsed.fill.is_none());
        assert!(!parsed.image_tile);
        assert_eq!(parsed.color, Some(0xFFF2CC));
        let border = parsed.border.expect("border");
        assert!(border.from_text);
        assert_eq!(border.effect, RichPageBorderEffect::Shadow);
        assert!(border.borders.right.is_none());
        let frame = RichPageFrame {
            page_color: parsed.color,
            page_border: Some(border),
            page_image: Some(
                RichImage::new(base64_codec::decode(PNG_B64).expect("png"), "배경").expect("png"),
            ),
            ..RichPageFrame::default()
        };
        let mut out = String::from("{\"x\":1");
        write_page_look(&mut out, &frame);
        out.push('}');
        let again = StrictJsonValue::parse(&out).expect("the open JSON is JSON");
        let again = parse_page_look(again.as_object().unwrap()).expect("and reads back");
        assert_eq!(
            (again.color, again.border),
            (frame.page_color, frame.page_border)
        );
        assert_eq!(
            again.image.expect("image").bytes(),
            frame.page_image.as_ref().unwrap().bytes()
        );
    }

    #[test]
    fn hostile_values_reject_the_save() {
        for json in [
            r##"{"pageColor":"javascript:alert(1)"}"##,
            r##"{"pageColor":"12345"}"##,
            r##"{"pageColor":"#GGGGGG"}"##,
            r##"{"pageBorder":{"top":{"style":"single","eighths":1,"space":0}}}"##,
            r##"{"pageBorder":{"top":{"style":"single","eighths":97,"space":0}}}"##,
            r##"{"pageBorder":{"top":{"style":"single","eighths":4,"space":32}}}"##,
            r##"{"pageBorder":{"top":{"style":"wavy","eighths":4,"space":1}}}"##,
            r##"{"pageBorder":{"top":{"style":"single","eighths":4,"space":1,"color":"zz"}}}"##,
            r##"{"pageBorder":{"top":{"style":"single","eighths":4,"space":1},"effect":"glow"}}"##,
            r##"{"pageBorder":{"top":{"style":"single","eighths":4,"space":1},"art":"unknownArt","artSizePt":12}}"##,
            r##"{"pageBorder":{"top":{"style":"single","eighths":4,"space":1},"art":"hearts","artSizePt":0}}"##,
            r##"{"pageBorder":{"top":{"style":"single","eighths":4,"space":1},"art":"hearts","artSizePt":32}}"##,
            r##"{"pageBorder":{"top":{"style":"single","eighths":4,"space":1},"surroundHeader":"no"}}"##,
            r##"{"pageBorder":{"top":{"style":"single","eighths":4,"space":1},"surroundFooter":1}}"##,
            r##"{"pageBorder":{"top":{"style":"single","eighths":4,"space":1},"display":"oddPages"}}"##,
            r##"{"pageBorder":{"top":{"style":"single","eighths":4,"space":1},"alwaysInFront":"no"}}"##,
            r##"{"pageBorder":{"top":{"style":"single","eighths":4,"space":1},"alignBordersAndEdges":1}}"##,
            r##"{"pageBorder":{"fromText":true}}"##,
            r##"{"pageBorder":"box"}"##,
            r##"{"pageBorder":{"top":{"style":"single","eighths":-4,"space":1}}}"##,
            r##"{"pageImage":{"base64":"not base64!","format":"png"}}"##,
            r##"{"pageImage":{"base64":"aGVsbG8=","format":"png"}}"##,
            r##"{"pageImage":"x"}"##,
            r##"{"pageFill":{"kind":"gradient","color1":"fff","color2":"000000"}}"##,
            r##"{"pageFill":{"kind":"gradient","color1":"FFFFFF","color2":"000000","style":"spiral"}}"##,
            r##"{"pageFill":{"kind":"pattern","pattern":0,"foreground":"000000","background":"FFFFFF"}}"##,
            r##"{"pageFill":{"kind":"pattern","pattern":49,"foreground":"000000","background":"FFFFFF"}}"##,
            r##"{"pageFill":{"kind":"pattern","pattern":3,"foreground":"000000"}}"##,
            r##"{"pageFill":{"kind":"texture","foreground":"000000"}}"##,
            r##"{"pageFill":"gradient"}"##,
        ] {
            assert!(parse(json).is_err(), "{json}");
        }
    }

    #[test]
    fn a_page_fill_and_a_tiled_picture_are_read_and_written_back() {
        let parsed = parse(
            r##"{"pageFill":{"kind":"gradient","color1":"FFFFFF","color2":"1F4E79","style":"diagonalDown"},"pageImage":{"format":"png","base64":"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==","tile":true}}"##,
        )
        .expect("parsed");
        assert!(parsed.image_tile);
        assert_eq!(
            parsed.fill,
            Some(RichPageFill::Gradient(RichPageGradient {
                color1: 0xFFFFFF,
                color2: 0x1F4E79,
                style: RichPageGradientStyle::DiagonalDown,
            }))
        );
        let pattern = parse(
            r##"{"pageFill":{"kind":"pattern","pattern":48,"foreground":"112233","background":"FFFFFF"}}"##,
        )
        .expect("parsed");
        assert_eq!(
            pattern.fill,
            Some(RichPageFill::Pattern(RichPagePattern {
                pattern: 48,
                foreground: 0x112233,
                background: 0xFFFFFF,
            }))
        );
        let frame = RichPageFrame {
            page_fill: pattern.fill,
            page_image_tile: true,
            page_image: parsed.image,
            ..RichPageFrame::default()
        };
        let mut out = String::from("{\"x\":1");
        write_page_look(&mut out, &frame);
        out.push('}');
        let again = StrictJsonValue::parse(&out).expect("the open JSON is JSON");
        let back = parse_page_look(again.as_object().unwrap()).expect("and reads back");
        assert_eq!(back.fill, frame.page_fill);
        assert!(back.image_tile);
    }

    #[test]
    fn no_page_look_is_none_and_writes_nothing() {
        let empty = ParsedPageLook {
            color: None,
            border: None,
            image: None,
            image_tile: false,
            fill: None,
        };
        assert_eq!(parse("{}").expect("parsed"), empty);
        assert_eq!(parse(r##"{"pageColor":""}"##).expect("parsed"), empty);
        let mut out = String::new();
        write_page_look(&mut out, &RichPageFrame::default());
        assert!(out.is_empty());
    }

    #[test]
    fn page_border_display_z_order_and_align_edges_round_trip_in_json() {
        let parsed = parse(
            r##"{"pageBorder":{"top":{"style":"single","eighths":8,"space":12},"fromText":true,"display":"firstPage","alwaysInFront":false,"alignBordersAndEdges":true,"surroundHeader":false}}"##,
        )
        .expect("parsed");
        let border = parsed.border.expect("border");
        assert_eq!(border.display, RichPageBorderDisplay::FirstPage);
        assert!(!border.always_in_front);
        assert!(border.align_borders_and_edges);
        assert!(!border.surround_header);
        assert!(border.surround_footer);
        let frame = RichPageFrame {
            page_border: Some(border.clone()),
            ..RichPageFrame::default()
        };
        let mut out = String::from("{\"x\":1");
        write_page_look(&mut out, &frame);
        out.push('}');
        assert!(out.contains("\"display\":\"firstPage\""));
        assert!(out.contains("\"alwaysInFront\":false"));
        assert!(out.contains("\"alignBordersAndEdges\":true"));
        let again = StrictJsonValue::parse(&out).expect("json");
        let back = parse_page_look(again.as_object().unwrap()).expect("back");
        assert_eq!(back.border, Some(border));
    }

    #[test]
    fn art_border_and_surround_options_round_trip_through_json() {
        let parsed = parse(
            r##"{"pageBorder":{"top":{"style":"single","eighths":4,"color":"C00000","space":12},"bottom":{"style":"single","eighths":4,"color":"C00000","space":12},"fromText":true,"effect":"threeD","art":"hearts","artSizePt":18,"surroundHeader":false,"surroundFooter":true}}"##,
        )
        .expect("parsed");
        let border = parsed.border.expect("border");
        assert_eq!(border.art, Some(RichPageBorderArt::Hearts));
        assert_eq!(border.art_size_pt, Some(18));
        assert!(!border.surround_header);
        assert!(border.surround_footer);
        assert_eq!(border.effect, RichPageBorderEffect::ThreeD);
        let frame = RichPageFrame {
            page_border: Some(border),
            ..RichPageFrame::default()
        };
        let mut out = String::from("{\"x\":1");
        write_page_look(&mut out, &frame);
        out.push('}');
        let back = StrictJsonValue::parse(&out).expect("valid json");
        let again = parse_page_look(back.as_object().unwrap()).expect("roundtrip");
        assert_eq!(again.border, frame.page_border);

        // All 164 ECMA-376 ST_Border art motifs round-trip cleanly through JSON IPC (PD-1131).
        assert_eq!(RichPageBorderArt::ALL.len(), 164);
        for art in RichPageBorderArt::ALL {
            let wire = art.wire_name();
            let raw = format!(
                r##"{{"pageBorder":{{"top":{{"style":"single","eighths":4,"space":12}},"art":"{wire}","artSizePt":15}}}}"##
            );
            let parsed = parse(&raw).expect(wire);
            let b = parsed.border.expect(wire);
            assert_eq!(b.art, Some(art), "{wire}");
            assert_eq!(b.art_size_pt, Some(15), "{wire}");
            let f = RichPageFrame {
                page_border: Some(b),
                ..RichPageFrame::default()
            };
            let mut buf = String::from("{\"x\":1");
            write_page_look(&mut buf, &f);
            buf.push('}');
            let v = StrictJsonValue::parse(&buf).expect("json");
            let rt = parse_page_look(v.as_object().unwrap()).expect("rt");
            assert_eq!(rt.border, f.page_border, "{wire}");
        }
    }
}
