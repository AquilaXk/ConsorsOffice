//! AutoFilter evaluation, value/date/color listing, and row visibility bitsets backed by `xlsx6`.

use std::collections::{BTreeMap, HashMap};

use xlsx6::grid::{
    current_now_serial_with_system, excel_wildcard_match_case_insensitive,
    serial_to_ymd_with_system, DateSystem,
};

use crate::{
    normalize_runs, CustomCondition, CustomOp, DateUnit, DynamicDate, FilterCriteria, SheetFilter,
};

pub const NO_COLOR: u32 = u32::MAX;
pub const MAX_COLOR_LIST: usize = 1_000;
pub const MAX_DATE_DAYS: usize = 10_000;
pub const FIRST_DAY_SERIAL: i64 = 1;
pub const LAST_DAY_SERIAL: i64 = 2_958_465;

/// Packed bitset of row flags.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct RowBits {
    words: Vec<u64>,
    len: usize,
}

impl RowBits {
    pub fn new(len: usize) -> Self {
        Self {
            words: vec![0u64; len.div_ceil(64)],
            len,
        }
    }

    #[inline]
    pub fn len(&self) -> usize {
        self.len
    }

    #[inline]
    pub fn is_empty(&self) -> bool {
        self.len == 0
    }

    #[inline]
    pub fn set(&mut self, idx: usize) {
        if idx < self.len {
            self.words[idx >> 6] |= 1u64 << (idx & 63);
        }
    }

    #[inline]
    pub fn get(&self, idx: usize) -> bool {
        idx < self.len && ((self.words[idx >> 6] >> (idx & 63)) & 1) != 0
    }

    pub fn count(&self) -> usize {
        self.words.iter().map(|w| w.count_ones() as usize).sum()
    }

    pub fn or_assign(&mut self, other: &Self) {
        for (a, &b) in self.words.iter_mut().zip(&other.words) {
            *a |= b;
        }
    }

    pub fn union_with(&mut self, other: &Self) {
        self.or_assign(other);
    }

    pub fn runs(&self, base_row: u32) -> Vec<(u32, u32)> {
        self.to_runs(base_row)
    }

    pub fn to_runs(&self, base_row: u32) -> Vec<(u32, u32)> {
        let mut out = Vec::new();
        let mut start: Option<u32> = None;
        for i in 0..self.len {
            if self.get(i) {
                if start.is_none() {
                    start = Some(base_row + i as u32);
                }
            } else if let Some(s) = start.take() {
                out.push((s, base_row + i as u32 - 1));
            }
        }
        if let Some(s) = start {
            out.push((s, base_row + self.len as u32 - 1));
        }
        out
    }
}

/// Numeric, date, fill, and font color metadata attached to one filter column.
#[derive(Debug, Clone, Default)]
pub struct CellAux {
    pub numbers: Vec<f64>,
    pub dates: RowBits,
    pub fills: Vec<u32>,
    pub fonts: Vec<u32>,
}

impl CellAux {
    #[inline]
    pub fn number(&self, row: usize) -> Option<f64> {
        self.numbers.get(row).copied().filter(|n| n.is_finite())
    }
}

/// Column texts plus optional auxiliary data passed into AutoFilter evaluation.
pub struct ColumnText<'a> {
    pub col: u32,
    pub texts: &'a [String],
    pub aux: Option<&'a CellAux>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ValueItem {
    pub text: String,
    pub count: usize,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ValueList {
    pub items: Vec<ValueItem>,
    pub blank: usize,
    pub more: bool,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ColorList {
    pub colors: Vec<(u32, usize)>,
    pub none: usize,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct DateMonth {
    pub month: u8,
    pub count: usize,
    pub days: Vec<(u8, usize)>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct DateTree {
    pub years: Vec<(i32, usize, Vec<DateMonth>)>,
    pub more: bool,
}

#[inline]
pub fn number_of(text: &str) -> Option<f64> {
    text.trim().parse::<f64>().ok().filter(|n| n.is_finite())
}

#[inline]
pub fn utc_today() -> i64 {
    let sys = current_date_system();
    current_now_serial_with_system(sys).floor() as i64
}

fn current_date_system() -> DateSystem {
    if super::in_date_1904() {
        DateSystem::Excel1904
    } else {
        DateSystem::Excel1900
    }
}

fn serial_ymd(serial: f64) -> Option<(i32, u8, u8)> {
    if !serial.is_finite() || serial < 0.0 || serial > LAST_DAY_SERIAL as f64 {
        return None;
    }
    let (y, m, d) = serial_to_ymd_with_system(serial, current_date_system()).ok()?;
    Some((y, m as u8, d as u8))
}

fn matches_custom(cond: &CustomCondition, text: &str, num: Option<f64>) -> bool {
    let target_num = number_of(&cond.text);
    match cond.op {
        None | Some(CustomOp::Equal) => {
            if let (Some(a), Some(b)) = (num, target_num) {
                (a - b).abs() <= 1e-12
            } else {
                excel_wildcard_match_case_insensitive(&cond.text, text)
            }
        }
        Some(CustomOp::NotEqual) => !matches_custom(
            &CustomCondition {
                op: Some(CustomOp::Equal),
                text: cond.text.clone(),
            },
            text,
            num,
        ),
        Some(
            op @ (CustomOp::LessThan
            | CustomOp::LessThanOrEqual
            | CustomOp::GreaterThan
            | CustomOp::GreaterThanOrEqual),
        ) => {
            let ord = if let Some(b) = target_num {
                let Some(a) = num else {
                    return false;
                };
                a.total_cmp(&b)
            } else {
                if num.is_some() {
                    return false;
                }
                text.to_lowercase().cmp(&cond.text.to_lowercase())
            };
            match op {
                CustomOp::LessThan => ord.is_lt(),
                CustomOp::LessThanOrEqual => ord.is_le(),
                CustomOp::GreaterThan => ord.is_gt(),
                CustomOp::GreaterThanOrEqual => ord.is_ge(),
                _ => false,
            }
        }
    }
}

fn matches_dynamic_date(kind: DynamicDate, serial: f64, today: i64) -> bool {
    let day = serial.floor() as i64;
    let Some((y, m, _d)) = serial_ymd(serial) else {
        return false;
    };
    let Some((ty, tm, _td)) = serial_ymd(today as f64) else {
        return false;
    };
    let q = (m - 1) / 3;
    let tq = (tm - 1) / 3;
    match kind {
        DynamicDate::Today => day == today,
        DynamicDate::Yesterday => day == today - 1,
        DynamicDate::Tomorrow => day == today + 1,
        DynamicDate::ThisWeek => {
            let dow = (today + 6).rem_euclid(7);
            let start = today - dow;
            day >= start && day < start + 7
        }
        DynamicDate::LastWeek => {
            let dow = (today + 6).rem_euclid(7);
            let start = today - dow - 7;
            day >= start && day < start + 7
        }
        DynamicDate::NextWeek => {
            let dow = (today + 6).rem_euclid(7);
            let start = today - dow + 7;
            day >= start && day < start + 7
        }
        DynamicDate::ThisMonth => y == ty && m == tm,
        DynamicDate::LastMonth => {
            let (py, pm) = if tm == 1 { (ty - 1, 12) } else { (ty, tm - 1) };
            y == py && m == pm
        }
        DynamicDate::NextMonth => {
            let (ny, nm) = if tm == 12 { (ty + 1, 1) } else { (ty, tm + 1) };
            y == ny && m == nm
        }
        DynamicDate::ThisQuarter => y == ty && q == tq,
        DynamicDate::LastQuarter => {
            let (py, pq) = if tq == 0 { (ty - 1, 3) } else { (ty, tq - 1) };
            y == py && q == pq
        }
        DynamicDate::NextQuarter => {
            let (ny, nq) = if tq == 3 { (ty + 1, 0) } else { (ty, tq + 1) };
            y == ny && q == nq
        }
        DynamicDate::ThisYear => y == ty,
        DynamicDate::LastYear => y == ty - 1,
        DynamicDate::NextYear => y == ty + 1,
        DynamicDate::YearToDate => y == ty && day <= today,
        DynamicDate::Q1 => q == 0,
        DynamicDate::Q2 => q == 1,
        DynamicDate::Q3 => q == 2,
        DynamicDate::Q4 => q == 3,
        DynamicDate::M1 => m == 1,
        DynamicDate::M2 => m == 2,
        DynamicDate::M3 => m == 3,
        DynamicDate::M4 => m == 4,
        DynamicDate::M5 => m == 5,
        DynamicDate::M6 => m == 6,
        DynamicDate::M7 => m == 7,
        DynamicDate::M8 => m == 8,
        DynamicDate::M9 => m == 9,
        DynamicDate::M10 => m == 10,
        DynamicDate::M11 => m == 11,
        DynamicDate::M12 => m == 12,
    }
}

pub fn hidden_bits(
    filter: &SheetFilter,
    columns: &[ColumnText<'_>],
    skip_col: Option<u32>,
) -> Result<RowBits, crate::ConsorsOfficeError> {
    hidden_bits_at(filter, columns, skip_col, utc_today())
}

pub fn hidden_bits_at(
    filter: &SheetFilter,
    columns: &[ColumnText<'_>],
    skip_col: Option<u32>,
    today: i64,
) -> Result<RowBits, crate::ConsorsOfficeError> {
    let rows = (filter.range.row1.saturating_sub(filter.range.row0)) as usize;
    let mut hidden = RowBits::new(rows);
    // Validate that every active filter column has data supplied.
    for col_spec in &filter.columns {
        if skip_col == Some(col_spec.col) {
            continue;
        }
        if !columns.iter().any(|c| c.col == col_spec.col) {
            return Err(crate::ConsorsOfficeError::InvalidArgument(
                "필터 조건에 해당하는 열 데이터가 없습니다.".to_string(),
            ));
        }
    }
    // Pass 1: non-aggregate criteria (Values, Custom, DynamicDate, Color).
    // Pass 2: aggregate criteria (Top, Average) judged over rows left visible by Pass 1.
    for pass in 0..2 {
        for col_spec in &filter.columns {
            if skip_col == Some(col_spec.col) {
                continue;
            }
            let is_agg = matches!(
                col_spec.criteria,
                FilterCriteria::Top { .. } | FilterCriteria::Average { .. }
            );
            if (pass == 0 && is_agg) || (pass == 1 && !is_agg) {
                continue;
            }
            let Some(data) = columns.iter().find(|c| c.col == col_spec.col) else {
                continue;
            };
            match &col_spec.criteria {
                FilterCriteria::Values {
                    values,
                    dates,
                    blank,
                } => {
                    let lowered: Vec<String> = values.iter().map(|v| v.to_lowercase()).collect();
                    for r in 0..rows {
                        let t = data.texts.get(r).map(String::as_str).unwrap_or("");
                        let keep = if t.is_empty() {
                            *blank
                        } else {
                            let matched_val = lowered.iter().any(|v| v == &t.to_lowercase());
                            let matched_date = !dates.is_empty()
                                && data.aux.is_some_and(|aux| {
                                    aux.dates.get(r)
                                        && aux.number(r).and_then(serial_ymd).is_some_and(
                                            |(y, m, d)| {
                                                dates.iter().any(|dg| {
                                                    dg.year == y as u16
                                                        && (dg.unit < DateUnit::Month
                                                            || dg.month == m)
                                                        && (dg.unit < DateUnit::Day || dg.day == d)
                                                })
                                            },
                                        )
                                });
                            matched_val || matched_date
                        };
                        if !keep {
                            hidden.set(r);
                        }
                    }
                }
                FilterCriteria::Custom { first, and, second } => {
                    for r in 0..rows {
                        let t = data.texts.get(r).map(String::as_str).unwrap_or("");
                        let n = data.aux.and_then(|a| a.number(r)).or_else(|| number_of(t));
                        let a_ok = matches_custom(first, t, n);
                        let keep = match second {
                            None => a_ok,
                            Some(sec) => {
                                let b_ok = matches_custom(sec, t, n);
                                if *and {
                                    a_ok && b_ok
                                } else {
                                    a_ok || b_ok
                                }
                            }
                        };
                        if !keep {
                            hidden.set(r);
                        }
                    }
                }
                FilterCriteria::Top {
                    bottom,
                    percent,
                    count,
                } => {
                    let top = !*bottom;
                    let mut nums: Vec<f64> = (0..rows)
                        .filter(|&r| !hidden.get(r))
                        .filter_map(|r| {
                            data.aux
                                .and_then(|a| a.number(r))
                                .or_else(|| data.texts.get(r).and_then(|t| number_of(t)))
                        })
                        .collect();
                    nums.sort_by(f64::total_cmp);
                    let k = if *percent {
                        ((nums.len() as f64) * (*count as f64) / 100.0).floor() as usize
                    } else {
                        *count as usize
                    }
                    .clamp(1, nums.len().max(1));
                    let cutoff = if nums.is_empty() {
                        None
                    } else if top {
                        Some(nums[nums.len().saturating_sub(k)])
                    } else {
                        Some(nums[k.saturating_sub(1).min(nums.len() - 1)])
                    };
                    for r in 0..rows {
                        if hidden.get(r) {
                            continue;
                        }
                        let n = data
                            .aux
                            .and_then(|a| a.number(r))
                            .or_else(|| data.texts.get(r).and_then(|t| number_of(t)));
                        let keep = match (n, cutoff) {
                            (Some(v), Some(c)) => {
                                if top {
                                    v >= c
                                } else {
                                    v <= c
                                }
                            }
                            _ => false,
                        };
                        if !keep {
                            hidden.set(r);
                        }
                    }
                }
                FilterCriteria::Average { above } => {
                    let mut sum = 0.0;
                    let mut cnt = 0usize;
                    for r in 0..rows {
                        if hidden.get(r) {
                            continue;
                        }
                        if let Some(v) = data
                            .aux
                            .and_then(|a| a.number(r))
                            .or_else(|| data.texts.get(r).and_then(|t| number_of(t)))
                        {
                            sum += v;
                            cnt += 1;
                        }
                    }
                    let mean = if cnt > 0 { sum / cnt as f64 } else { f64::NAN };
                    for r in 0..rows {
                        if hidden.get(r) {
                            continue;
                        }
                        let n = data
                            .aux
                            .and_then(|a| a.number(r))
                            .or_else(|| data.texts.get(r).and_then(|t| number_of(t)));
                        let keep = n.is_some_and(|v| {
                            mean.is_finite() && if *above { v > mean } else { v < mean }
                        });
                        if !keep {
                            hidden.set(r);
                        }
                    }
                }
                FilterCriteria::DynamicDate(kind) => {
                    for r in 0..rows {
                        let keep = data.aux.is_some_and(|aux| {
                            aux.dates.get(r)
                                && aux
                                    .number(r)
                                    .is_some_and(|s| matches_dynamic_date(*kind, s, today))
                        });
                        if !keep {
                            hidden.set(r);
                        }
                    }
                }
                FilterCriteria::Color { font, color: rgb } => {
                    let slice = data
                        .aux
                        .map(|aux| if *font { &aux.fonts } else { &aux.fills });
                    // When the caller did not supply color runs for this channel, the criterion is a no-op.
                    if slice.is_none_or(|s| s.is_empty()) {
                        continue;
                    }
                    let slice = slice.unwrap();
                    for r in 0..rows {
                        let got = slice.get(r).copied().unwrap_or(NO_COLOR);
                        let keep = match rgb {
                            Some(target) => got == *target,
                            None => got == NO_COLOR,
                        };
                        if !keep {
                            hidden.set(r);
                        }
                    }
                }
            }
        }
    }
    Ok(hidden)
}

pub fn hidden_runs(filter: &SheetFilter, columns: &[ColumnText<'_>]) -> Vec<(u32, u32)> {
    hidden_bits(filter, columns, None)
        .map(|bits| bits.to_runs(filter.range.row0 + 1))
        .unwrap_or_default()
}

pub fn value_list(texts: &[String], excluded: &RowBits, query: &str, limit: usize) -> ValueList {
    let q = query.to_lowercase();
    let mut counts: HashMap<String, (String, usize)> = HashMap::new();
    let mut blank = 0usize;
    for (i, t) in texts.iter().enumerate() {
        if excluded.get(i) {
            continue;
        }
        if t.is_empty() {
            if q.is_empty() {
                blank += 1;
            }
            continue;
        }
        let low = t.to_lowercase();
        if !q.is_empty() && !low.contains(&q) {
            continue;
        }
        counts
            .entry(low)
            .and_modify(|e| e.1 += 1)
            .or_insert_with(|| (t.clone(), 1));
    }
    let mut items: Vec<ValueItem> = counts
        .into_values()
        .map(|(text, count)| ValueItem { text, count })
        .collect();
    items.sort_by(|a, b| a.text.to_lowercase().cmp(&b.text.to_lowercase()));
    let more = items.len() > limit;
    items.truncate(limit);
    ValueList { items, blank, more }
}

pub fn color_list(colors: &[u32], excluded: &RowBits) -> ColorList {
    let mut counts: BTreeMap<u32, usize> = BTreeMap::new();
    let mut none = 0usize;
    let total_rows = excluded.len().max(colors.len());
    for i in 0..total_rows {
        if excluded.get(i) {
            continue;
        }
        let rgb = colors.get(i).copied().unwrap_or(NO_COLOR);
        if rgb == NO_COLOR {
            none += 1;
        } else {
            *counts.entry(rgb).or_insert(0) += 1;
        }
    }
    let mut colors: Vec<(u32, usize)> = counts.into_iter().take(MAX_COLOR_LIST).collect();
    colors.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
    ColorList { colors, none }
}

pub fn date_tree(numbers: &[f64], dates: &RowBits, excluded: &RowBits) -> DateTree {
    let mut tree: BTreeMap<i32, BTreeMap<u8, BTreeMap<u8, usize>>> = BTreeMap::new();
    let mut distinct_days = 0usize;
    let mut more = false;
    for (i, &n) in numbers.iter().enumerate() {
        if excluded.get(i) || !dates.get(i) {
            continue;
        }
        if let Some((y, m, d)) = serial_ymd(n) {
            let days_map = tree.entry(y).or_default().entry(m).or_default();
            if let Some(cnt) = days_map.get_mut(&d) {
                *cnt += 1;
            } else if distinct_days < MAX_DATE_DAYS {
                days_map.insert(d, 1);
                distinct_days += 1;
            } else {
                more = true;
            }
        }
    }
    let mut years = Vec::with_capacity(tree.len());
    for (year, months_map) in tree {
        let mut months = Vec::with_capacity(months_map.len());
        let mut y_count = 0usize;
        for (month, days_map) in months_map {
            let mut days = Vec::with_capacity(days_map.len());
            let mut m_count = 0usize;
            for (day, cnt) in days_map {
                m_count += cnt;
                days.push((day, cnt));
            }
            if m_count == 0 {
                continue;
            }
            y_count += m_count;
            months.push(DateMonth {
                month,
                count: m_count,
                days,
            });
        }
        if y_count == 0 {
            continue;
        }
        years.push((year, y_count, months));
    }
    DateTree { years, more }
}

pub fn tree_rows(numbers: &[f64], dates: &RowBits, excluded: &RowBits) -> RowBits {
    let mut out = RowBits::new(numbers.len());
    for (i, &n) in numbers.iter().enumerate() {
        if !excluded.get(i) && dates.get(i) && serial_ymd(n).is_some() {
            out.set(i);
        }
    }
    out
}

pub fn split_hidden_rows(
    filter: &mut SheetFilter,
    all_hidden: &mut Vec<(u32, u32)>,
    columns: &[ColumnText<'_>],
    unread: &RowBits,
) -> Result<(), crate::ConsorsOfficeError> {
    let computed = hidden_bits(filter, columns, None)?;
    let data_first = filter.range.row0.saturating_add(1);
    let data_last = filter.range.row1;
    let mut by_filter = Vec::new();
    let mut user_only = Vec::new();
    for &(a, b) in all_hidden.iter() {
        if b < data_first || a > data_last {
            user_only.push((a, b));
            continue;
        }
        if a < data_first {
            user_only.push((a, data_first - 1));
        }
        let lo = a.max(data_first);
        let hi = b.min(data_last);
        for r in lo..=hi {
            let idx = (r - data_first) as usize;
            if computed.get(idx) || unread.get(idx) {
                by_filter.push((r, r));
            } else {
                user_only.push((r, r));
            }
        }
        if b > data_last {
            user_only.push((data_last + 1, b));
        }
    }
    normalize_runs(&mut by_filter);
    normalize_runs(&mut user_only);
    filter.hidden = by_filter;
    *all_hidden = user_only;
    Ok(())
}
