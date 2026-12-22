//! The page color, the page picture and the page border of a document in the open and save JSON (PD-446, PD-565):
//! `"pageColor":"RRGGBB"`, `"pageImage":{"format","base64","alt"}` and `"pageBorder":{"top","right","bottom","left":
//! {"style","eighths","color","space"},"fromText":bool,"effect":"none"|"shadow"|"threeD"}`. The sides are the paragraph
//! border's (`consorsoffice_formats::rich_word_blocks::RichBorderLine`: width 2 to 96 eighths of a point, distance 0 to 31 pt,
//! a six digit color). A color that is not `RRGGBB`, a picture that is not PNG/JPEG, a side out of bounds, an unknown effect
//! or a border with no side rejects the save instead of being dropped.

use std::fmt::Write;

use consorsoffice_formats::rich_page_look::parse_rgb;
use consorsoffice_formats::{
    base64_codec, ConsorsOfficeError, RichImage, RichPageBorder, RichPageBorderEffect,
    RichPageFrame, MAX_IMAGE_BYTES,
};

use crate::convert_structured::convert_structured_blocks::{parse_border_side, write_line};
use crate::convert_structured::{as_object, field, invalid, opt_bool, opt_str, JsonObject};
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
    RichPageBorder {
        borders: RichParaBorders {
            top: parse_border_side(obj, "top")?,
            right: parse_border_side(obj, "right")?,
            bottom: parse_border_side(obj, "bottom")?,
            left: parse_border_side(obj, "left")?,
        },
        from_text: opt_bool(obj, "fromText")?,
        effect,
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

/// `pageColor`, `pageImage` and `pageBorder` of a document payload.
pub(crate) fn parse_page_look(
    entries: &JsonObject,
) -> Result<(Option<u32>, Option<RichPageBorder>, Option<RichImage>), ConsorsOfficeError> {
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
    let border = field(entries, "pageBorder")
        .map(|value| parse_page_border_obj(value, "pageBorder"))
        .transpose()?;
    Ok((color, border, image))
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
        "\"fromText\":{},\"effect\":\"{}\"}}",
        border.from_text,
        border.effect.wire_name()
    );
}

/// `,"pageColor":"…","pageImage":{…},"pageBorder":{…}` of the open JSON, each when the document has it.
pub(crate) fn write_page_look(out: &mut String, frame: &RichPageFrame) {
    if let Some(color) = frame.page_color {
        let _ = write!(out, ",\"pageColor\":\"{:06X}\"", color & 0xFF_FFFF);
    }
    if let Some(image) = frame.page_image.as_ref() {
        out.push_str(",\"pageImage\":{");
        crate::convert_structured::convert_structured_table::write_image_fields(out, image);
        out.push('}');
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

    fn parse(
        json: &str,
    ) -> Result<(Option<u32>, Option<RichPageBorder>, Option<RichImage>), ConsorsOfficeError> {
        let value = entries(json);
        parse_page_look(value.as_object().expect("object"))
    }

    #[test]
    fn a_color_and_a_border_are_read_and_written_back() {
        let (color, border, image) = parse(
            r##"{"pageColor":"fff2cc","pageBorder":{"top":{"style":"double","eighths":12,"color":"1F4E79","space":24},"left":{"style":"single","eighths":4,"space":0},"fromText":true,"effect":"shadow"}}"##,
        )
        .expect("parsed");
        assert!(image.is_none());
        assert_eq!(color, Some(0xFFF2CC));
        let border = border.expect("border");
        assert!(border.from_text);
        assert_eq!(border.effect, RichPageBorderEffect::Shadow);
        assert!(border.borders.right.is_none());
        let frame = RichPageFrame {
            page_color: color,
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
        let (c2, b2, i2) = parse_page_look(again.as_object().unwrap()).expect("and reads back");
        assert_eq!((c2, b2), (frame.page_color, frame.page_border));
        assert_eq!(
            i2.expect("image").bytes(),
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
            r##"{"pageBorder":{"fromText":true}}"##,
            r##"{"pageBorder":"box"}"##,
            r##"{"pageBorder":{"top":{"style":"single","eighths":-4,"space":1}}}"##,
            r##"{"pageImage":{"base64":"not base64!","format":"png"}}"##,
            r##"{"pageImage":{"base64":"aGVsbG8=","format":"png"}}"##,
            r##"{"pageImage":"x"}"##,
        ] {
            assert!(parse(json).is_err(), "{json}");
        }
    }

    #[test]
    fn no_page_look_is_none_and_writes_nothing() {
        assert_eq!(parse("{}").expect("parsed"), (None, None, None));
        assert_eq!(
            parse(r##"{"pageColor":""}"##).expect("parsed"),
            (None, None, None)
        );
        let mut out = String::new();
        write_page_look(&mut out, &RichPageFrame::default());
        assert!(out.is_empty());
    }
}
