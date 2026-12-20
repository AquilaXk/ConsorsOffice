//! JSON form of the 메모 of a slide (PD-449): `"comments":[{"author","text","date"}]` on a slide object. Parsing is Fail-Closed:
//! a list over the limit or a field that is not a string is an error; the texts, names and dates are then checked by the
//! deck validator (`SlideComment`).

use consorsoffice_formats::{
    ConsorsOfficeError, SlideComment, StrictJsonValue, MAX_COMMENT_POS_EIGHTH_PT,
    MAX_SLIDE_COMMENTS,
};

use crate::convert_structured::{as_array, as_object, field, invalid, opt_str, JsonObject};
use crate::slide_ext_json::num;

fn required<'a>(obj: &'a JsonObject, key: &str) -> Result<&'a str, ConsorsOfficeError> {
    opt_str(obj, key)?.ok_or_else(|| invalid(format!("슬라이드 메모에 '{key}'가 필요합니다.")))
}

/// The `comments` of a slide object; none when it has no list.
pub(crate) fn parse_comments(obj: &JsonObject) -> Result<Vec<SlideComment>, ConsorsOfficeError> {
    let Some(v) = field(obj, "comments") else {
        return Ok(Vec::new());
    };
    let items = as_array(v, "comments")?;
    if items.len() > MAX_SLIDE_COMMENTS {
        return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
            "슬라이드 메모 수가 상한({MAX_SLIDE_COMMENTS})을 초과했습니다."
        )));
    }
    items.iter().map(parse_comment).collect()
}

fn parse_pos_pt(o: &JsonObject, key: &str) -> Result<Option<i32>, ConsorsOfficeError> {
    let Some(pt) = num(o, key)? else {
        return Ok(None);
    };
    let eighth = (pt * 8.0).round();
    if !eighth.is_finite() || !(0.0..=f64::from(MAX_COMMENT_POS_EIGHTH_PT)).contains(&eighth) {
        return Err(invalid(format!(
            "슬라이드 메모 좌표 '{key}'가 허용 범위를 벗어났습니다."
        )));
    }
    Ok(Some(eighth as i32))
}

fn parse_comment(v: &StrictJsonValue) -> Result<SlideComment, ConsorsOfficeError> {
    let o = as_object(v, "comments[]")?;
    let x_eighth_pt = parse_pos_pt(o, "xPt")?;
    let y_eighth_pt = parse_pos_pt(o, "yPt")?;
    if x_eighth_pt.is_some() != y_eighth_pt.is_some() {
        return Err(invalid(
            "슬라이드 메모 좌표는 'xPt'와 'yPt'를 함께 지정해야 합니다.".to_string(),
        ));
    }
    Ok(SlideComment {
        author: required(o, "author")?.to_string(),
        text: required(o, "text")?.to_string(),
        date: opt_str(o, "date")?.unwrap_or_default().to_string(),
        x_eighth_pt,
        y_eighth_pt,
    })
}

/// `,"comments":[...]` of a slide object; nothing for a slide without comments.
pub(crate) fn write_comments(
    out: &mut String,
    comments: &[SlideComment],
    push_str: fn(&mut String, &str),
) {
    if comments.is_empty() {
        return;
    }
    out.push_str(",\"comments\":[");
    for (i, c) in comments.iter().enumerate() {
        out.push_str(if i > 0 {
            ",{\"author\":"
        } else {
            "{\"author\":"
        });
        push_str(out, &c.author);
        out.push_str(",\"text\":");
        push_str(out, &c.text);
        out.push_str(",\"date\":");
        push_str(out, &c.date);
        if let (Some(x), Some(y)) = (c.x_eighth_pt, c.y_eighth_pt) {
            use std::fmt::Write;
            let _ = write!(
                out,
                ",\"xPt\":{:.3},\"yPt\":{:.3}",
                f64::from(x) / 8.0,
                f64::from(y) / 8.0
            );
        }
        out.push('}');
    }
    out.push(']');
}

#[cfg(test)]
mod tests {
    use super::*;

    fn parse_obj(raw: &str) -> Vec<(String, StrictJsonValue)> {
        let StrictJsonValue::Object(map) = StrictJsonValue::parse(raw).expect("valid test JSON")
        else {
            panic!("expected object");
        };
        map
    }

    #[test]
    fn comment_position_requires_both_x_and_y_and_roundtrips() {
        let ok_obj = parse_obj(
            r#"{"comments":[{"author":"리뷰어","text":"좌표 쌍","date":"2026-12-14T10:00:00","xPt":120.5,"yPt":80.25}]}"#,
        );
        let list = parse_comments(&ok_obj).expect("paired coordinates parse");
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].x_eighth_pt, Some(964));
        assert_eq!(list[0].y_eighth_pt, Some(642));

        let mut out = String::from("{");
        write_comments(&mut out, &list, |buf, s| {
            buf.push('"');
            buf.push_str(s);
            buf.push('"');
        });
        out.push('}');
        let reparsed = parse_comments(&parse_obj(&out.replacen("{,", "{", 1)))
            .expect("roundtripped comments parse");
        assert_eq!(reparsed, list);

        let no_pos = parse_obj(r#"{"comments":[{"author":"리뷰어","text":"좌표 없음"}]}"#);
        let plain = parse_comments(&no_pos).expect("no coordinates parse");
        assert_eq!(plain[0].x_eighth_pt, None);
        assert_eq!(plain[0].y_eighth_pt, None);

        let only_x = parse_obj(r#"{"comments":[{"author":"리뷰어","text":"반쪽 X","xPt":100}]}"#);
        assert!(
            parse_comments(&only_x).is_err(),
            "xPt without yPt must fail closed"
        );

        let only_y = parse_obj(r#"{"comments":[{"author":"리뷰어","text":"반쪽 Y","yPt":50}]}"#);
        assert!(
            parse_comments(&only_y).is_err(),
            "yPt without xPt must fail closed"
        );
    }
}
