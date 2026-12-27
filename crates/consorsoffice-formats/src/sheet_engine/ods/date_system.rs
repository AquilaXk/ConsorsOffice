//! The date system and calculation settings of an ODS workbook (PD-263, PD-309):
//! `table:calculation-settings` holds `table:null-date` (default 1899-12-30, or 1904-01-01) and
//! `table:iteration` (OASIS ODF 1.2 9.4.6-9.4.9).

use crate::rtf_xml_helpers::{extract_attr_from_fragment, extract_tags_or_self_closing_with_attrs};
use crate::sheet_styling::sheet_calc_options::{ods_iteration_xml, read_ods_iteration};
use crate::SheetStyling;

const NULL_DATE_1904: &str = "1904-01-01";

/// `table:calculation-settings` for a workbook in the 1904 system and/or iterative calculation; empty for defaults.
pub(crate) fn calculation_settings_xml(stylings: &[SheetStyling]) -> String {
    let Some(first) = stylings.first() else {
        return String::new();
    };
    let iter_xml = ods_iteration_xml(&first.calc_options);
    if !first.date1904 && iter_xml.is_empty() {
        return String::new();
    }
    let null_date = if first.date1904 {
        format!(r#"<table:null-date table:value-type="date" table:date-value="{NULL_DATE_1904}"/>"#)
    } else {
        String::new()
    };
    format!("<table:calculation-settings>{null_date}{iter_xml}</table:calculation-settings>")
}

/// Whether the workbook's null date is 1904-01-01.
pub(crate) fn is_date1904(content_xml: &str) -> bool {
    extract_tags_or_self_closing_with_attrs(content_xml, "table:null-date")
        .into_iter()
        .next()
        .and_then(|(attrs, _)| extract_attr_from_fragment(attrs, "table:date-value"))
        .is_some_and(|date| date.trim() == NULL_DATE_1904)
}

/// Sets `date1904` and iterative calculation settings on the first sheet from `content.xml`.
pub(crate) fn read_date_system(content_xml: &str, stylings: &mut [(String, SheetStyling)]) {
    if let Some((_, first)) = stylings.first_mut() {
        first.date1904 = is_date1904(content_xml);
        read_ods_iteration(content_xml, &mut first.calc_options);
    }
}

fn days_from_civil(year: i64, month: i64, day: i64) -> i64 {
    let y = if month <= 2 { year - 1 } else { year };
    let era = y.div_euclid(400);
    let yoe = y - era * 400;
    let doy = (153 * (month + if month > 2 { -3 } else { 9 }) + 2) / 5 + day - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}

fn is_leap(year: i64) -> bool {
    (year % 4 == 0 && year % 100 != 0) || year % 400 == 0
}

fn days_in_month(year: i64, month: i64) -> i64 {
    match month {
        2 if is_leap(year) => 29,
        2 => 28,
        4 | 6 | 9 | 11 => 30,
        _ => 31,
    }
}

fn digits(s: &str, n: usize) -> Option<(i64, &str)> {
    let head = s.get(..n)?;
    if !head.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    Some((head.parse().ok()?, &s[n..]))
}

fn date_serial(text: &str, date1904: bool) -> Option<(i64, &str)> {
    let (year, rest) = digits(text, 4)?;
    let (month, rest) = digits(rest.strip_prefix('-')?, 2)?;
    let (day, rest) = digits(rest.strip_prefix('-')?, 2)?;
    if !(1..=12).contains(&month) || !(1..=days_in_month(year, month)).contains(&day) {
        return None;
    }
    let days = days_from_civil(year, month, day);
    if date1904 {
        let serial = days - days_from_civil(1904, 1, 1);
        return (serial >= 0).then_some((serial, rest));
    }
    let diff = days - days_from_civil(1899, 12, 30);
    match diff {
        2..=60 => Some((diff - 1, rest)),
        61.. => Some((diff, rest)),
        _ => None,
    }
}

fn day_fraction(text: &str) -> Option<f64> {
    let (hour, rest) = digits(text, 2)?;
    let (minute, rest) = digits(rest.strip_prefix(':')?, 2)?;
    let (second, rest) = digits(rest.strip_prefix(':')?, 2)?;
    if hour > 23 || minute > 59 || second > 59 {
        return None;
    }
    let fraction = match rest.strip_prefix('.') {
        Some(tail) => {
            let end = tail.bytes().take_while(u8::is_ascii_digit).count();
            let frac: f64 = format!("0.{}", &tail[..end]).parse().ok()?;
            (end > 0).then_some(frac)?
        }
        None => 0.0,
    };
    Some(((hour * 3600 + minute * 60 + second) as f64 + fraction) / 86_400.0)
}

/// Converts an ISO 8601 date/time string into its spreadsheet serial number string.
pub(crate) fn iso_to_serial(text: &str, date1904: bool) -> Option<String> {
    let text = text.trim();
    if text.as_bytes().get(2) == Some(&b':') {
        return day_fraction(text).map(|f| f.to_string());
    }
    let (day, rest) = date_serial(text, date1904)?;
    if rest.is_empty() {
        return Some(day.to_string());
    }
    let time = rest.strip_prefix('T').or_else(|| rest.strip_prefix(' '))?;
    Some((day as f64 + day_fraction(time)?).to_string())
}
