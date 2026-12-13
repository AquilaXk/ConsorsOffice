//! JSON form of the 메모 of a slide (PD-449): `"comments":[{"author","text","date"}]` on a slide object. Parsing is Fail-Closed:
//! a list over the limit or a field that is not a string is an error; the texts, names and dates are then checked by the
//! deck validator (`SlideComment`).

use easyoffice_formats::{
    EasyOfficeError, SlideComment, StrictJsonValue, MAX_COMMENT_POS_EIGHTH_PT, MAX_SLIDE_COMMENTS,
};

use crate::convert_structured::{as_array, as_object, field, invalid, opt_str, JsonObject};
use crate::slide_ext_json::num;

fn required<'a>(obj: &'a JsonObject, key: &str) -> Result<&'a str, EasyOfficeError> {
    opt_str(obj, key)?.ok_or_else(|| invalid(format!("슬라이드 메모에 '{key}'가 필요합니다.")))
}

/// The `comments` of a slide object; none when it has no list.
pub(crate) fn parse_comments(obj: &JsonObject) -> Result<Vec<SlideComment>, EasyOfficeError> {
    let Some(v) = field(obj, "comments") else {
        return Ok(Vec::new());
    };
    let items = as_array(v, "comments")?;
    if items.len() > MAX_SLIDE_COMMENTS {
        return Err(EasyOfficeError::ResourceBudgetExceeded(format!(
            "슬라이드 메모 수가 상한({MAX_SLIDE_COMMENTS})을 초과했습니다."
        )));
    }
    items.iter().map(parse_comment).collect()
}

fn parse_pos_pt(o: &JsonObject, key: &str) -> Result<Option<i32>, EasyOfficeError> {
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

fn parse_comment(v: &StrictJsonValue) -> Result<SlideComment, EasyOfficeError> {
    let o = as_object(v, "comments[]")?;
    Ok(SlideComment {
        author: required(o, "author")?.to_string(),
        text: required(o, "text")?.to_string(),
        date: opt_str(o, "date")?.unwrap_or_default().to_string(),
        x_eighth_pt: parse_pos_pt(o, "xPt")?,
        y_eighth_pt: parse_pos_pt(o, "yPt")?,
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
