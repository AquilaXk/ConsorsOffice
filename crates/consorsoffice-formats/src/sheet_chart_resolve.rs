//! Chart reference parsing/formatting, fail-closed workbook chart budget validation,
//! and O(1) packed coordinate series resolution (`SheetCellIndex`, `PD-254`, `PD-483`).

use std::borrow::Cow;
use std::fmt::Write;

use crate::cell_numbers::numeric_cell_value;
use crate::cell_type::pack_cell_pos;
use crate::pages_proto::FastU64Map;
use crate::rtf_xml_helpers::format_col_letters;
use crate::{
    CellBox, ConsorsOfficeError, OdsUnpacked, SheetStyling, XlsxCachedValue, XlsxFormulaCache,
};

use super::{ChartSeriesRef, MAX_CHARTS_PER_SHEET, MAX_POINTS_PER_SERIES, MAX_WORKBOOK_CHARTS};

pub(super) fn data_range_within_points_budget(data_range: &str, switch_row_col: bool) -> bool {
    let Some((_, area)) = parse_sheet_and_box("", data_range) else {
        return true;
    };
    let rows = area.row1 - area.row0 + 1;
    let cols = area.col1 - area.col0 + 1;
    if rows == 1 || cols == 1 {
        return area.area() <= MAX_POINTS_PER_SERIES as u64;
    }
    let points = if switch_row_col { cols } else { rows };
    points <= MAX_POINTS_PER_SERIES as u32
}

pub fn ref_point_count(raw_ref: &str) -> Option<u64> {
    Some(parse_sheet_and_box("", raw_ref)?.1.area())
}

fn split_sheet_bang(s: &str) -> Option<(&str, &str)> {
    let bytes = s.as_bytes();
    if bytes.first() != Some(&b'\'') {
        return s.split_once('!');
    }
    let mut i = 1usize;
    while i < bytes.len() {
        if bytes[i] == b'\'' {
            if bytes.get(i + 1) == Some(&b'\'') {
                i += 2;
                continue;
            }
            return (bytes.get(i + 1) == Some(&b'!')).then(|| (&s[..=i], &s[i + 2..]));
        }
        i += 1;
    }
    None
}

fn unquote_sheet_name(raw: &str) -> Option<Cow<'_, str>> {
    let t = raw.trim();
    if t.is_empty() {
        return None;
    }
    if let Some(inner) = t.strip_prefix('\'') {
        let body = inner.strip_suffix('\'')?;
        let unescaped = if body.contains("''") {
            Cow::Owned(body.replace("''", "'"))
        } else {
            Cow::Borrowed(body)
        };
        (!unescaped.trim().is_empty()).then_some(unescaped)
    } else {
        Some(Cow::Borrowed(t))
    }
}

/// Parses `"Sheet1!$A$2:$A$5"`, `"'My Sheet'!A2:A5"`, or `"A2:A5"` into `(sheet_name, CellBox)`.
/// Borrows the default sheet or unquoted sheet name from the input when no escape needs unquoting.
pub fn parse_sheet_and_box<'a>(
    default_sheet: &'a str,
    raw_ref: &'a str,
) -> Option<(Cow<'a, str>, CellBox)> {
    let trimmed = raw_ref.trim();
    if trimmed.is_empty() {
        return None;
    }
    let (sheet, a1_part) = if let Some((prefix, rest)) = split_sheet_bang(trimmed) {
        (unquote_sheet_name(prefix)?, rest.trim())
    } else {
        (Cow::Borrowed(default_sheet), trimmed)
    };
    Some((sheet, CellBox::parse(a1_part)?))
}

#[inline]
pub(crate) fn is_r1c1_like(name: &str) -> bool {
    let bytes = name.as_bytes();
    let count_digits = |from: usize| {
        bytes[from..]
            .iter()
            .take_while(|b| b.is_ascii_digit())
            .count()
    };
    let mut end = 0;
    if matches!(bytes.first(), Some(b'R' | b'r')) {
        end = 1 + count_digits(1);
    }
    if matches!(bytes.get(end), Some(b'C' | b'c')) {
        end += 1 + count_digits(end + 1);
    }
    end > 0 && end == bytes.len()
}

/// Returns `true` when `name` requires single quoting before `!` per ECMA-376 lexical rules.
pub fn sheet_name_needs_quotes(name: &str) -> bool {
    let bytes = name.as_bytes();
    let Some(&first) = bytes.first() else {
        return true;
    };
    if !(first.is_ascii_alphabetic() || first == b'_') {
        return true;
    }
    if !bytes
        .iter()
        .all(|b| b.is_ascii_alphanumeric() || *b == b'_')
    {
        return true;
    }
    if name.eq_ignore_ascii_case("TRUE") || name.eq_ignore_ascii_case("FALSE") || is_r1c1_like(name)
    {
        return true;
    }
    if let Some(idx) = name.find(|c: char| c.is_ascii_digit()) {
        let (letters, digits) = name.split_at(idx);
        if (1..=3).contains(&letters.len()) && digits.bytes().all(|b| b.is_ascii_digit()) {
            return true;
        }
    }
    false
}

pub fn format_sheet_range_ref(sheet_name: &str, range: CellBox) -> String {
    let mut out = String::with_capacity(sheet_name.len() + 20);
    if !sheet_name.is_empty() {
        if sheet_name_needs_quotes(sheet_name) {
            out.push('\'');
            for ch in sheet_name.chars() {
                if ch == '\'' {
                    out.push_str("''");
                } else {
                    out.push(ch);
                }
            }
            out.push('\'');
        } else {
            out.push_str(sheet_name);
        }
        out.push('!');
    }
    let _ = write!(
        out,
        "${}${}",
        format_col_letters(range.col0),
        range.row0 + 1
    );
    if range.row0 != range.row1 || range.col0 != range.col1 {
        let _ = write!(
            out,
            ":${}${}",
            format_col_letters(range.col1),
            range.row1 + 1
        );
    }
    out
}

/// Fail-closed validation of workbook and per-sheet chart limits.
pub fn validate_workbook_charts(stylings: &[SheetStyling]) -> Result<(), ConsorsOfficeError> {
    let mut total = 0usize;
    for st in stylings {
        if st.charts.len() > MAX_CHARTS_PER_SHEET {
            return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                "시트 차트 수({})가 허용 상한({MAX_CHARTS_PER_SHEET})을 초과했습니다.",
                st.charts.len()
            )));
        }
        total = total.saturating_add(st.charts.len());
        if total > MAX_WORKBOOK_CHARTS {
            return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                "통합 문서 전체 차트 수({total})가 허용 상한({MAX_WORKBOOK_CHARTS})을 초과했습니다."
            )));
        }
        for chart in &st.charts {
            if !chart.within_bounds() {
                return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                    "차트 '{}'의 계열·포인트·텍스트 또는 크기 예산이 허용 상한을 초과했습니다.",
                    chart.id
                )));
            }
        }
    }
    Ok(())
}

/// Materialized values for one series used by XLSX cache generation and vector PDF charts.
#[derive(Debug, Clone, Default)]
pub struct ResolvedSeriesData {
    pub name: String,
    pub categories: Vec<String>,
    pub values: Vec<Option<f64>>,
    pub categories_numeric: bool,
}

/// O(1) packed cell coordinate lookup across sheets, built in a single pass.
pub struct SheetCellIndex<'a> {
    sheets: Vec<(&'a str, FastU64Map<&'a str>)>,
}

impl<'a> SheetCellIndex<'a> {
    pub fn build(sheets: &'a [OdsUnpacked]) -> Self {
        let mut indexed = Vec::with_capacity(sheets.len());
        for (name, cells) in sheets {
            let mut map = FastU64Map::with_capacity_and_hasher(cells.len(), Default::default());
            for &(row, col, ref raw) in cells {
                map.insert(pack_cell_pos(row, col), raw.as_str());
            }
            indexed.push((name.as_str(), map));
        }
        Self { sheets: indexed }
    }

    #[inline]
    pub fn sheet_idx(&self, name: &str) -> Option<usize> {
        self.sheets
            .iter()
            .position(|(n, _)| n.eq_ignore_ascii_case(name))
    }

    #[inline]
    pub fn get(&self, sheet: &str, row: u32, col: u32) -> Option<&'a str> {
        let idx = self.sheet_idx(sheet)?;
        self.sheets[idx].1.get(&pack_cell_pos(row, col)).copied()
    }

    pub fn cell_display_text(
        &self,
        sheet: &str,
        row: u32,
        col: u32,
        caches: &[XlsxFormulaCache],
    ) -> Option<String> {
        let idx = self.sheet_idx(sheet)?;
        if let Some(cached) = caches.get(idx).and_then(|c| c.get(&(row, col))) {
            return Some(match cached {
                XlsxCachedValue::Number(n) if n.is_finite() => n.to_string(),
                XlsxCachedValue::Number(_) => String::new(),
                XlsxCachedValue::Text(t) => t.clone(),
                XlsxCachedValue::Boolean(b) => if *b { "TRUE" } else { "FALSE" }.to_string(),
            });
        }
        self.sheets[idx]
            .1
            .get(&pack_cell_pos(row, col))
            .map(|&s| s.to_string())
    }

    pub fn cell_number(
        &self,
        sheet: &str,
        row: u32,
        col: u32,
        caches: &[XlsxFormulaCache],
    ) -> Option<f64> {
        let idx = self.sheet_idx(sheet)?;
        if let Some(cached) = caches.get(idx).and_then(|c| c.get(&(row, col))) {
            return match cached {
                XlsxCachedValue::Number(n) if n.is_finite() => Some(*n),
                _ => None,
            };
        }
        let raw = self.sheets[idx].1.get(&pack_cell_pos(row, col)).copied()?;
        parse_chart_number(raw)
    }

    pub fn resolve_series(
        &self,
        default_sheet: &str,
        caches: &[XlsxFormulaCache],
        series: &ChartSeriesRef,
    ) -> ResolvedSeriesData {
        let mut name = series.name.clone();
        if let Some(nref) = series.name_ref.as_deref() {
            if let Some((s, b)) = parse_sheet_and_box(default_sheet, nref) {
                if let Some(text) = self.cell_display_text(&s, b.row0, b.col0, caches) {
                    if !text.is_empty() {
                        name = text;
                    }
                }
            }
        }

        let mut categories = Vec::new();
        let mut categories_numeric = false;
        if let Some(cref) = series.categories_ref.as_deref() {
            if let Some((s, b)) = parse_sheet_and_box(default_sheet, cref) {
                categories.reserve(b.area().min(MAX_POINTS_PER_SERIES as u64) as usize);
                let mut any_val = false;
                let mut all_num = true;
                'cat_loop: for r in b.row0..=b.row1 {
                    for c in b.col0..=b.col1 {
                        if categories.len() >= MAX_POINTS_PER_SERIES {
                            break 'cat_loop;
                        }
                        let text = self.cell_display_text(&s, r, c, caches).unwrap_or_default();
                        if !text.trim().is_empty() {
                            any_val = true;
                            if self.cell_number(&s, r, c, caches).is_none() {
                                all_num = false;
                            }
                        }
                        categories.push(text);
                    }
                }
                categories_numeric = any_val && all_num;
            }
        }

        let mut values = Vec::new();
        if let Some((s, b)) = parse_sheet_and_box(default_sheet, &series.values_ref) {
            values.reserve(b.area().min(MAX_POINTS_PER_SERIES as u64) as usize);
            'val_loop: for r in b.row0..=b.row1 {
                for c in b.col0..=b.col1 {
                    if values.len() >= MAX_POINTS_PER_SERIES {
                        break 'val_loop;
                    }
                    values.push(self.cell_number(&s, r, c, caches));
                }
            }
        }

        ResolvedSeriesData {
            name,
            categories,
            values,
            categories_numeric,
        }
    }
}

pub fn parse_chart_number(raw: &str) -> Option<f64> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.starts_with('=') {
        return None;
    }
    if let Some(n) = numeric_cell_value(trimmed) {
        return Some(n);
    }
    if trimmed.contains(',') {
        let clean: String = trimmed.chars().filter(|&ch| ch != ',').collect();
        return clean.parse::<f64>().ok().filter(|n| n.is_finite());
    }
    if let Some(pct) = trimmed.strip_suffix('%') {
        let inner = pct.trim();
        let parsed = if inner.contains(',') {
            let clean: String = inner.chars().filter(|&ch| ch != ',').collect();
            clean.parse::<f64>().ok()
        } else {
            inner.parse::<f64>().ok()
        };
        return parsed.filter(|n| n.is_finite()).map(|n| n / 100.0);
    }
    trimmed.parse::<f64>().ok().filter(|n| n.is_finite())
}

#[cfg(test)]
mod tests {
    use super::super::SheetChart;
    use super::*;

    #[test]
    fn sheet_names_that_read_as_cells_are_quoted_in_chart_references() {
        let a1 = CellBox::parse("A2:B3").unwrap();
        for name in [
            "A1", "XFD10", "R1C1", "r1c1", "R", "C", "RC", "R12", "C3", "RC5", "R2C", "TRUE",
            "My Sheet", "매출",
        ] {
            let quoted = format_sheet_range_ref(name, a1);
            assert!(quoted.starts_with('\''), "{name}: {quoted}");
        }
        for name in ["Sheet1", "Report", "Rows", "Col", "Data_2026", "RCAA1"] {
            assert_eq!(
                format_sheet_range_ref(name, a1),
                format!("{name}!$A$2:$B$3")
            );
        }
    }

    #[test]
    fn parse_sheet_and_box_borrows_plain_refs_and_owns_only_unescaped_quotes() {
        use std::borrow::Cow;

        let (sheet, area) = parse_sheet_and_box("Sheet1", "$A$1:$B$2").unwrap();
        assert!(matches!(sheet, Cow::Borrowed("Sheet1")));
        assert_eq!(area.to_a1(), "A1:B2");
        let (sheet, area) = parse_sheet_and_box("Default", "'My Sheet'!A2:B3").unwrap();
        assert!(matches!(sheet, Cow::Borrowed("My Sheet")));
        assert_eq!(area.to_a1(), "A2:B3");
        let (sheet, _) = parse_sheet_and_box("Default", "'O''Brien'!A1").unwrap();
        assert!(matches!(sheet, Cow::Owned(_)));
        assert_eq!(sheet, "O'Brien");
    }

    #[test]
    fn oversize_chart_budgets_fail_closed() {
        let st = SheetStyling {
            charts: vec![SheetChart::default(); MAX_CHARTS_PER_SHEET + 1],
            ..SheetStyling::default()
        };
        assert!(matches!(
            validate_workbook_charts(&[st]),
            Err(ConsorsOfficeError::ResourceBudgetExceeded(_))
        ));
    }
}
