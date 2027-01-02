//! Conditional formatting runtime, packed visuals wire codec, and data validation backed by `xlsx6`.

use std::collections::{HashMap, HashSet};
use std::time::{Duration, Instant};

use crate::{
    numeric_cell_value, BorderEdge, CellBorders, CellBox, CfBar as BarKind, CfBarAxis,
    CfBarDirection, CfKind, CfRule, CfValue, Cmp, DataValidation, DvAlert, DvKind, SheetRules,
    TextOp, TimePeriod, ValueKind, DEFAULT_BAR_AXIS_COLOR,
};
use xlsx6::grid::{serial_to_ymd_with_system, DateSystem};

use super::axis::{rewrite_formula_refs, rewrite_sheet_names, shift_boxes, AxisEdit, SheetChange};
use super::{CellMap, EvaluatedCellValue, MemoTable, PackedCellCoordinate, WorkbookEngine};

pub use crate::CfBar as Bar;
pub use crate::DataValidation as SheetDataValidation;

pub const MAX_PALETTE: usize = 0xFFFF;
pub const MAX_RULE_HITS: usize = 4_000_000;
/// Bounded `RangeStatsCache` entry ceiling (Fail-Closed fallback beyond budget).
pub const MAX_STATS_CACHE_ENTRIES: usize = 64;
/// Bounded `RangeStatsCache` total tracked cell ceiling across all cached ranges.
pub const MAX_STATS_CACHE_CELLS: usize = 200_000;

const BG: u32 = 1 << 18;
const FG: u32 = 1 << 19;
const BAR: u32 = 1 << 20;
const ICON: u32 = 1 << 21;
const HIDE: u32 = 1 << 22;
const GRADIENT: u32 = 1 << 23;
const BAR_DIR_SHIFT: u32 = 20;
const BAR_BORDER: u32 = 1 << 22;
const BAR_AXIS_SHIFT: u32 = 23;
const BAR_EXTRAS: u32 = 1 << 25;
const BORDER: u32 = 1 << 31;
const ROW_MASK: u32 = (1 << 20) - 1;

type EdgeWords = [u32; 4];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Icon {
    pub set: u8,
    pub index: u8,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct CellVisual {
    pub coord: PackedCellCoordinate,
    pub bg: Option<u32>,
    pub fg: Option<u32>,
    pub flags: u8,
    pub bar: Option<Bar>,
    pub icon: Option<Icon>,
    pub hide_value: bool,
    pub border: CellBorders,
}

impl CellVisual {
    pub fn blank(coord: PackedCellCoordinate) -> Self {
        Self {
            coord,
            bg: None,
            fg: None,
            flags: 0,
            bar: None,
            icon: None,
            hide_value: false,
            border: CellBorders::NONE,
        }
    }

    pub fn is_none(&self) -> bool {
        self.bg.is_none()
            && self.fg.is_none()
            && self.flags == 0
            && self.bar.is_none()
            && self.icon.is_none()
            && self.border.is_none()
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct PackedVisuals {
    pub palette: Vec<u32>,
    pub borders: Vec<EdgeWords>,
    pub words: Vec<u32>,
}

impl PackedVisuals {
    pub fn word_bytes(&self) -> Vec<u8> {
        let mut bytes = Vec::with_capacity(self.words.len().saturating_mul(4));
        for &w in &self.words {
            bytes.extend_from_slice(&w.to_le_bytes());
        }
        bytes
    }
}

struct Palette {
    colors: Vec<u32>,
    index: CellMap<u16>,
}

impl Palette {
    fn id(&mut self, rgb: u32) -> u32 {
        let key = PackedCellCoordinate(u64::from(rgb));
        if let Some(&i) = self.index.get(&key) {
            return u32::from(i);
        }
        if self.colors.len() >= MAX_PALETTE {
            return (MAX_PALETTE - 1) as u32;
        }
        let i = self.colors.len() as u16;
        self.colors.push(rgb);
        self.index.insert(key, i);
        u32::from(i)
    }
}

fn edge_words(b: CellBorders) -> EdgeWords {
    [b.top.bits(), b.right.bits(), b.bottom.bits(), b.left.bits()]
}

fn borders_from_words(w: EdgeWords) -> CellBorders {
    CellBorders {
        top: BorderEdge::from_bits(w[0]),
        right: BorderEdge::from_bits(w[1]),
        bottom: BorderEdge::from_bits(w[2]),
        left: BorderEdge::from_bits(w[3]),
    }
}

#[derive(Default)]
struct BorderTable {
    sets: Vec<EdgeWords>,
    index: HashMap<EdgeWords, u16>,
}

impl BorderTable {
    fn id(&mut self, borders: CellBorders) -> u32 {
        let words = edge_words(borders);
        if let Some(&i) = self.index.get(&words) {
            return u32::from(i);
        }
        if self.sets.len() >= MAX_PALETTE {
            return (MAX_PALETTE - 1) as u32;
        }
        let i = self.sets.len() as u16;
        self.sets.push(words);
        self.index.insert(words, i);
        u32::from(i)
    }
}

fn dir_bits(d: CfBarDirection) -> u32 {
    match d {
        CfBarDirection::Context => 0,
        CfBarDirection::LeftToRight => 1,
        CfBarDirection::RightToLeft => 2,
    }
}

fn dir_from_bits(bits: u32) -> CfBarDirection {
    match bits & 3 {
        1 => CfBarDirection::LeftToRight,
        2 => CfBarDirection::RightToLeft,
        _ => CfBarDirection::Context,
    }
}

fn axis_bits(a: CfBarAxis) -> u32 {
    match a {
        CfBarAxis::Automatic => 0,
        CfBarAxis::Midpoint => 1,
        CfBarAxis::None => 2,
    }
}

fn axis_from_bits(bits: u32) -> CfBarAxis {
    match bits & 3 {
        1 => CfBarAxis::Midpoint,
        2 => CfBarAxis::None,
        _ => CfBarAxis::Automatic,
    }
}

pub fn encode_visuals(visuals: &[CellVisual]) -> PackedVisuals {
    let mut palette = Palette {
        colors: Vec::new(),
        index: CellMap::default(),
    };
    let mut borders = BorderTable::default();
    let mut words = Vec::with_capacity(visuals.len() * 3);
    for v in visuals {
        let mut head = (v.coord.col() & 0x3FFF) | (u32::from(v.flags & 0xF) << 14);
        if v.bg.is_some() {
            head |= BG;
        }
        if v.fg.is_some() {
            head |= FG;
        }
        if v.bar.is_some() {
            head |= BAR;
        }
        if let Some(icon) = v.icon {
            head |= ICON | ((u32::from(icon.set) << 3 | u32::from(icon.index)) << 24);
        }
        if v.hide_value {
            head |= HIDE;
        }
        if v.bar.is_some_and(|b| b.gradient) {
            head |= GRADIENT;
        }
        let bordered = !v.border.is_none();
        let (bar_meta, bar_extras) = match v.bar {
            Some(bar) => {
                let extras = bar.border || bar.axis_color != DEFAULT_BAR_AXIS_COLOR;
                let mut m = (dir_bits(bar.direction) << BAR_DIR_SHIFT)
                    | (axis_bits(bar.axis_position) << BAR_AXIS_SHIFT);
                if bar.border {
                    m |= BAR_BORDER;
                }
                if extras {
                    m |= BAR_EXTRAS;
                }
                (m, extras)
            }
            None => (0, false),
        };
        let mut w0 = (v.coord.row() & ROW_MASK) | bar_meta;
        if bordered {
            w0 |= BORDER;
        }
        words.push(w0);
        words.push(head);
        if v.bg.is_some() || v.fg.is_some() {
            let bg_id = v.bg.map_or(0, |c| palette.id(c));
            let fg_id = v.fg.map_or(0, |c| palette.id(c));
            words.push(bg_id | (fg_id << 16));
        }
        if bordered {
            words.push(borders.id(v.border));
        }
        if let Some(bar) = v.bar {
            let cid = palette.id(bar.color);
            let len_enc = (i32::from(bar.pct) + 128).clamp(0, 255) as u32;
            let axis_enc = u32::from(bar.start);
            words.push(cid | (len_enc << 16) | (axis_enc << 24));
            if bar_extras {
                let b_id = palette.id(bar.border_color);
                let a_id = palette.id(bar.axis_color);
                words.push(b_id | (a_id << 16));
            }
        }
    }
    PackedVisuals {
        palette: palette.colors,
        borders: borders.sets,
        words,
    }
}

pub fn decode_visuals(packed: &PackedVisuals) -> Vec<CellVisual> {
    decode_visuals_opt(packed).unwrap_or_default()
}

fn decode_visuals_opt(packed: &PackedVisuals) -> Option<Vec<CellVisual>> {
    let mut out = Vec::new();
    let mut i = 0usize;
    let w = &packed.words;
    while i + 1 < w.len() {
        let w0 = w[i];
        let head = w[i + 1];
        i += 2;
        let row = w0 & ROW_MASK;
        let col = head & 0x3FFF;
        let coord = PackedCellCoordinate::new(row, col).ok()?;
        let flags = ((head >> 14) & 0xF) as u8;
        let has_bg = (head & BG) != 0;
        let has_fg = (head & FG) != 0;
        let has_bar = (head & BAR) != 0;
        let has_icon = (head & ICON) != 0;
        let hide_value = (head & HIDE) != 0;
        let gradient = (head & GRADIENT) != 0;
        let bordered = (w0 & BORDER) != 0;

        let (mut bg, mut fg) = (None, None);
        if has_bg || has_fg {
            let cw = *w.get(i)?;
            i += 1;
            if has_bg {
                bg = packed.palette.get((cw & 0xFFFF) as usize).copied();
            }
            if has_fg {
                fg = packed.palette.get(((cw >> 16) & 0xFFFF) as usize).copied();
            }
        }
        let border = if bordered {
            let bw = *w.get(i)?;
            i += 1;
            packed
                .borders
                .get((bw & 0xFFFF) as usize)
                .copied()
                .map(borders_from_words)
                .unwrap_or(CellBorders::NONE)
        } else {
            CellBorders::NONE
        };
        let bar = if has_bar {
            let bw = *w.get(i)?;
            i += 1;
            let color = packed.palette.get((bw & 0xFFFF) as usize).copied()?;
            let length = (((bw >> 16) & 0xFF) as i32 - 128).clamp(-100, 100) as i8;
            let axis_pct = ((bw >> 24) & 0xFF) as u8;
            let direction = dir_from_bits(w0 >> BAR_DIR_SHIFT);
            let axis = axis_from_bits(w0 >> BAR_AXIS_SHIFT);
            let has_border = (w0 & BAR_BORDER) != 0;
            let (border_color, axis_color) = if (w0 & BAR_EXTRAS) != 0 {
                let ew = *w.get(i)?;
                i += 1;
                (
                    packed
                        .palette
                        .get((ew & 0xFFFF) as usize)
                        .copied()
                        .unwrap_or(color),
                    packed
                        .palette
                        .get(((ew >> 16) & 0xFFFF) as usize)
                        .copied()
                        .unwrap_or(DEFAULT_BAR_AXIS_COLOR),
                )
            } else {
                (color, DEFAULT_BAR_AXIS_COLOR)
            };
            Some(BarKind {
                color,
                pct: length,
                start: axis_pct,
                gradient,
                border: has_border,
                border_color,
                direction,
                axis_position: axis,
                axis_color,
            })
        } else {
            None
        };
        let icon = has_icon.then(|| {
            let packed_icon = ((head >> 24) & 0xFF) as u8;
            Icon {
                set: packed_icon >> 3,
                index: packed_icon & 0x7,
            }
        });
        out.push(CellVisual {
            coord,
            bg,
            fg,
            flags,
            bar,
            icon,
            hide_value,
            border,
        });
    }
    Some(out)
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Verdict {
    Valid,
    Invalid {
        alert: DvAlert,
        title: String,
        message: String,
        show: bool,
    },
}

fn truthy_eval(v: &EvaluatedCellValue) -> bool {
    match v {
        EvaluatedCellValue::Boolean(b) => *b,
        EvaluatedCellValue::Number(n) => *n != 0.0 && n.is_finite(),
        _ => false,
    }
}

fn compare_cmp(cmp: Cmp, v: f64, a: f64, b: f64) -> bool {
    match cmp {
        Cmp::Between => v >= a.min(b) && v <= a.max(b),
        Cmp::NotBetween => v < a.min(b) || v > a.max(b),
        Cmp::Equal => (v - a).abs() <= 1e-12,
        Cmp::NotEqual => (v - a).abs() > 1e-12,
        Cmp::Greater => v > a,
        Cmp::GreaterEqual => v >= a,
        Cmp::Less => v < a,
        Cmp::LessEqual => v <= a,
    }
}

fn eval_bound(wb: &WorkbookEngine, sheet: &str, expr: &str) -> Option<f64> {
    let trimmed = expr.trim();
    if trimmed.is_empty() {
        return None;
    }
    if let Some(n) = numeric_cell_value(trimmed) {
        return Some(n);
    }
    let f = if trimmed.starts_with('=') {
        trimmed.to_string()
    } else {
        format!("={trimmed}")
    };
    wb.evaluate_formula_on_sheet(sheet, &f).as_number()
}

/// Evaluates data validation rules on `(sheet_idx, coord)` for candidate input `raw`.
pub fn validate_input(
    wb: &WorkbookEngine,
    sheet_idx: usize,
    validations: &[DataValidation],
    coord: PackedCellCoordinate,
    raw: &str,
    memo: MemoTable,
) -> (Verdict, MemoTable) {
    let Some(sheet) = wb.sheet_name_at(sheet_idx) else {
        return (Verdict::Valid, memo);
    };
    let verdict = validate_input_on_sheet(wb, sheet, coord, raw, validations);
    (verdict, memo)
}

pub(crate) fn validate_input_on_sheet(
    wb: &WorkbookEngine,
    sheet: &str,
    coord: PackedCellCoordinate,
    raw: &str,
    validations: &[DataValidation],
) -> Verdict {
    let Some(dv) = validations.iter().find(|d| {
        d.ranges
            .iter()
            .any(|b| b.contains(coord.row(), coord.col()))
    }) else {
        return Verdict::Valid;
    };
    let trimmed = raw.trim();
    if trimmed.is_empty() && dv.allow_blank {
        return Verdict::Valid;
    }
    let ok = match dv.kind {
        DvKind::Whole | DvKind::Decimal | DvKind::Date | DvKind::Time => {
            let parsed = numeric_cell_value(trimmed).or_else(|| {
                if dv.kind == DvKind::Date {
                    let f = format!("=DATEVALUE(\"{}\")", trimmed.replace('"', "\"\""));
                    wb.evaluate_formula_on_sheet(sheet, &f).as_number()
                } else if dv.kind == DvKind::Time {
                    let f = format!("=TIMEVALUE(\"{}\")", trimmed.replace('"', "\"\""));
                    wb.evaluate_formula_on_sheet(sheet, &f).as_number()
                } else {
                    None
                }
            });
            match parsed {
                Some(v) => {
                    if dv.kind == DvKind::Whole && v.fract() != 0.0 {
                        false
                    } else {
                        let a = eval_bound(wb, sheet, &dv.a).unwrap_or(f64::NAN);
                        let b = eval_bound(wb, sheet, &dv.b).unwrap_or(a);
                        a.is_finite() && compare_cmp(dv.cmp, v, a, b)
                    }
                }
                None => false,
            }
        }
        DvKind::TextLength => {
            let len = raw.chars().count() as f64;
            let a = eval_bound(wb, sheet, &dv.a).unwrap_or(f64::NAN);
            let b = eval_bound(wb, sheet, &dv.b).unwrap_or(a);
            a.is_finite() && compare_cmp(dv.cmp, len, a, b)
        }
        DvKind::List => {
            let items = resolve_list_items(wb, sheet, &dv.a);
            items.iter().any(|it| it.eq_ignore_ascii_case(trimmed))
        }
        DvKind::ListMultiple => {
            let items = resolve_list_items(wb, sheet, &dv.a);
            trimmed
                .split(',')
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .all(|tok| items.iter().any(|it| it.eq_ignore_ascii_case(tok)))
        }
        DvKind::Checkbox => {
            if !dv.a.is_empty() || !dv.b.is_empty() {
                (!dv.a.is_empty() && trimmed == dv.a.trim())
                    || (!dv.b.is_empty() && trimmed == dv.b.trim())
            } else {
                trimmed.eq_ignore_ascii_case("TRUE") || trimmed.eq_ignore_ascii_case("FALSE")
            }
        }
        DvKind::Custom => {
            let mut copy = wb.clone();
            let _ = copy.set_cell(sheet, &coord.to_a1(), raw);
            let f = if dv.a.trim().starts_with('=') {
                dv.a.trim().to_string()
            } else {
                format!("={}", dv.a.trim())
            };
            truthy_eval(&copy.evaluate_formula_on_sheet(sheet, &f))
        }
    };
    if ok {
        Verdict::Valid
    } else {
        Verdict::Invalid {
            alert: dv.alert,
            title: dv.error_title.clone(),
            message: dv.error.clone(),
            show: dv.show_error,
        }
    }
}

fn resolve_list_items(wb: &WorkbookEngine, sheet: &str, spec: &str) -> Vec<String> {
    match spec.trim().strip_prefix('=') {
        None => spec
            .split(',')
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .collect(),
        Some(reference) => {
            let (target_sheet, area) = match reference.rsplit_once('!') {
                Some((s, a)) => (s.trim().trim_matches('\''), a),
                None => (sheet, reference),
            };
            let Some(b) = CellBox::parse(area) else {
                return Vec::new();
            };
            let mut out = Vec::new();
            let max_cells = 1_024usize;
            for r in b.row0..=b.row1 {
                for c in b.col0..=b.col1 {
                    if out.len() >= max_cells {
                        return out;
                    }
                    let txt = wb.eval_cell_coord(target_sheet, r, c).to_display_string();
                    if !txt.is_empty() {
                        out.push(txt);
                    }
                }
            }
            out
        }
    }
}

/// Shifts all conditional formatting and data validation rules for an axis edit.
pub fn shift_rules(
    rules: &mut SheetRules,
    own_sheet: &str,
    target_sheet: &str,
    edit: &AxisEdit,
) -> bool {
    let mut changed = false;
    let same = own_sheet.eq_ignore_ascii_case(target_sheet);
    for rule in &mut rules.cf {
        if same {
            let next = shift_boxes(&rule.ranges, edit, false);
            if next != rule.ranges {
                rule.ranges = next;
                changed = true;
            }
        }
        changed |= rewrite_cf_kind(&mut rule.kind, |s| {
            rewrite_formula_refs(s, own_sheet, target_sheet, edit, false)
        });
    }
    let before_cf = rules.cf.len();
    rules.cf.retain(|r| !r.ranges.is_empty());
    if rules.cf.len() != before_cf {
        changed = true;
    }
    for dv in &mut rules.dv {
        if same {
            let next = shift_boxes(&dv.ranges, edit, false);
            if next != dv.ranges {
                dv.ranges = next;
                changed = true;
            }
        }
        if let Some(n) = rewrite_formula_refs(&dv.a, own_sheet, target_sheet, edit, false) {
            dv.a = n;
            changed = true;
        }
        if let Some(n) = rewrite_formula_refs(&dv.b, own_sheet, target_sheet, edit, false) {
            dv.b = n;
            changed = true;
        }
    }
    let before_dv = rules.dv.len();
    rules.dv.retain(|d| !d.ranges.is_empty());
    if rules.dv.len() != before_dv {
        changed = true;
    }
    changed
}

/// Rewrites sheet names inside conditional formatting and data validation formulas.
pub fn follow_sheet_change(rules: &mut SheetRules, change: SheetChange<'_>) -> bool {
    let mut changed = false;
    for rule in &mut rules.cf {
        changed |= rewrite_cf_kind(&mut rule.kind, |s| rewrite_sheet_names(s, change));
    }
    for dv in &mut rules.dv {
        if let Some(n) = rewrite_sheet_names(&dv.a, change) {
            dv.a = n;
            changed = true;
        }
        if let Some(n) = rewrite_sheet_names(&dv.b, change) {
            dv.b = n;
            changed = true;
        }
    }
    changed
}

fn rewrite_cf_kind(kind: &mut CfKind, mut f: impl FnMut(&str) -> Option<String>) -> bool {
    let mut changed = false;
    let mut upd = |s: &mut String| {
        if let Some(n) = f(s) {
            *s = n;
            changed = true;
        }
    };
    match kind {
        CfKind::CellIs { a, b, .. } => {
            upd(a);
            upd(b);
        }
        CfKind::Expression(expr) => upd(expr),
        CfKind::ColorScale(stops) => {
            for (st, _) in stops {
                if st.kind == ValueKind::Formula {
                    upd(&mut st.text);
                }
            }
        }
        CfKind::DataBar { min, max, .. } => {
            if min.kind == ValueKind::Formula {
                upd(&mut min.text);
            }
            if max.kind == ValueKind::Formula {
                upd(&mut max.text);
            }
        }
        CfKind::IconSet { thresholds, .. } => {
            for t in thresholds {
                if t.kind == ValueKind::Formula {
                    upd(&mut t.text);
                }
            }
        }
        _ => {}
    }
    changed
}

type RangeKey = Vec<CellBox>;

fn normalize_range_key(ranges: &[CellBox]) -> RangeKey {
    let mut key: RangeKey = ranges.to_vec();
    key.sort_by_key(|b| (b.row0, b.col0, b.row1, b.col1));
    key.dedup();
    key
}

fn rule_contains(ranges: &[CellBox], coord: PackedCellCoordinate) -> bool {
    let (r, c) = (coord.row(), coord.col());
    ranges.iter().any(|b| b.contains(r, c))
}

fn is_literal_cell_is_bound(expr: &str) -> bool {
    let t = expr.trim();
    t.is_empty()
        || numeric_cell_value(t).is_some()
        || (t.len() >= 2 && t.starts_with('"') && t.ends_with('"'))
}

fn rule_needs_numeric_stats(kind: &CfKind) -> bool {
    match kind {
        CfKind::Top { .. } | CfKind::Average { .. } => true,
        CfKind::ColorScale(stops) => stops.iter().any(|(v, _)| {
            matches!(
                v.kind,
                ValueKind::Min | ValueKind::Max | ValueKind::Percent | ValueKind::Percentile
            )
        }),
        CfKind::DataBar { min, max, .. } => [min, max].iter().any(|v| {
            matches!(
                v.kind,
                ValueKind::Min | ValueKind::Max | ValueKind::Percent | ValueKind::Percentile
            )
        }),
        CfKind::IconSet { thresholds, .. } => thresholds.iter().skip(1).any(|v| {
            matches!(
                v.kind,
                ValueKind::Min | ValueKind::Max | ValueKind::Percent | ValueKind::Percentile
            )
        }),
        _ => false,
    }
}

fn rule_needs_sorted_buffer(kind: &CfKind) -> bool {
    match kind {
        CfKind::Top { .. } => true,
        CfKind::ColorScale(stops) => stops.iter().any(|(v, _)| v.kind == ValueKind::Percentile),
        CfKind::DataBar { min, max, .. } => {
            min.kind == ValueKind::Percentile || max.kind == ValueKind::Percentile
        }
        CfKind::IconSet { thresholds, .. } => thresholds
            .iter()
            .skip(1)
            .any(|v| v.kind == ValueKind::Percentile),
        _ => false,
    }
}

fn rule_has_formula_bound(kind: &CfKind) -> bool {
    match kind {
        CfKind::Expression(_) => true,
        CfKind::CellIs { a, b, .. } => !is_literal_cell_is_bound(a) || !is_literal_cell_is_bound(b),
        CfKind::ColorScale(stops) => stops.iter().any(|(v, _)| v.kind == ValueKind::Formula),
        CfKind::DataBar { min, max, .. } => {
            min.kind == ValueKind::Formula || max.kind == ValueKind::Formula
        }
        CfKind::IconSet { thresholds, .. } => thresholds
            .iter()
            .skip(1)
            .any(|v| v.kind == ValueKind::Formula),
        _ => false,
    }
}

#[derive(Default)]
struct RangeDelta {
    min_max_changed: bool,
    mean_sd_changed: bool,
    sorted_changed: bool,
    crossed_dup_keys: Vec<String>,
}

#[derive(Default)]
struct RangeStats {
    cell_nums: HashMap<PackedCellCoordinate, f64>,
    min_val: f64,
    min_count: usize,
    max_val: f64,
    max_count: usize,
    count: usize,
    sum: f64,
    mean: f64,
    m2: f64,
    sorted_nums: Option<Vec<f64>>,
    sorted_dirty: bool,
    has_dups: bool,
    cell_keys: HashMap<PackedCellCoordinate, String>,
    freq: HashMap<String, usize>,
}

impl RangeStats {
    fn tracked_cells(&self) -> usize {
        self.cell_nums.len().max(self.cell_keys.len())
    }

    fn heap_bytes(&self) -> usize {
        self.cell_nums.len() * 24
            + self.sorted_nums.as_ref().map_or(0, |v| v.len() * 8)
            + self.cell_keys.len() * 48
            + self.freq.len() * 48
    }

    fn build(
        wb: &WorkbookEngine,
        sheet: &str,
        candidates: &[PackedCellCoordinate],
        need_nums: bool,
        need_sorted: bool,
        need_dups: bool,
    ) -> Self {
        let mut stats = Self {
            has_dups: need_dups,
            ..Self::default()
        };
        if need_nums {
            stats.cell_nums.reserve(candidates.len());
        }
        if need_dups {
            stats.cell_keys.reserve(candidates.len());
        }
        for &coord in candidates {
            let val = wb.eval_cell_coord(sheet, coord.row(), coord.col());
            if need_nums {
                if let Some(n) = val.as_number() {
                    stats.insert_num_initial(coord, n);
                }
            }
            if need_dups {
                let key = val.to_display_string().to_lowercase();
                if !key.is_empty() {
                    *stats.freq.entry(key.clone()).or_insert(0) += 1;
                    stats.cell_keys.insert(coord, key);
                }
            }
        }
        if need_sorted {
            stats.ensure_sorted();
        }
        stats
    }

    fn insert_num_initial(&mut self, coord: PackedCellCoordinate, n: f64) {
        self.cell_nums.insert(coord, n);
        if self.sorted_nums.is_some() {
            self.sorted_dirty = true;
        }
        if self.count == 0 {
            self.min_val = n;
            self.min_count = 1;
            self.max_val = n;
            self.max_count = 1;
        } else {
            match n.total_cmp(&self.min_val) {
                std::cmp::Ordering::Less => {
                    self.min_val = n;
                    self.min_count = 1;
                }
                std::cmp::Ordering::Equal => {
                    self.min_count += 1;
                }
                std::cmp::Ordering::Greater => {}
            }
            match n.total_cmp(&self.max_val) {
                std::cmp::Ordering::Greater => {
                    self.max_val = n;
                    self.max_count = 1;
                }
                std::cmp::Ordering::Equal => {
                    self.max_count += 1;
                }
                std::cmp::Ordering::Less => {}
            }
        }
        self.count += 1;
        self.sum += n;
        let delta = n - self.mean;
        self.mean += delta / self.count as f64;
        let delta2 = n - self.mean;
        self.m2 += delta * delta2;
    }

    fn recompute_min_max(&mut self) {
        self.min_count = 0;
        self.max_count = 0;
        for &n in self.cell_nums.values() {
            if self.min_count == 0 {
                self.min_val = n;
                self.min_count = 1;
                self.max_val = n;
                self.max_count = 1;
            } else {
                match n.total_cmp(&self.min_val) {
                    std::cmp::Ordering::Less => {
                        self.min_val = n;
                        self.min_count = 1;
                    }
                    std::cmp::Ordering::Equal => self.min_count += 1,
                    std::cmp::Ordering::Greater => {}
                }
                match n.total_cmp(&self.max_val) {
                    std::cmp::Ordering::Greater => {
                        self.max_val = n;
                        self.max_count = 1;
                    }
                    std::cmp::Ordering::Equal => self.max_count += 1,
                    std::cmp::Ordering::Less => {}
                }
            }
        }
    }

    fn recompute_welford(&mut self) {
        self.count = 0;
        self.sum = 0.0;
        self.mean = 0.0;
        self.m2 = 0.0;
        for &n in self.cell_nums.values() {
            self.count += 1;
            self.sum += n;
            let d1 = n - self.mean;
            self.mean += d1 / self.count as f64;
            let d2 = n - self.mean;
            self.m2 += d1 * d2;
        }
    }

    fn ensure_sorted(&mut self) -> &[f64] {
        if self.sorted_nums.is_none() || self.sorted_dirty {
            let mut v = self.sorted_nums.take().unwrap_or_default();
            v.clear();
            v.reserve(self.cell_nums.len());
            v.extend(self.cell_nums.values().copied());
            v.sort_unstable_by(f64::total_cmp);
            self.sorted_nums = Some(v);
            self.sorted_dirty = false;
        }
        self.sorted_nums.as_deref().unwrap_or(&[])
    }

    fn ensure_dups(
        &mut self,
        wb: &WorkbookEngine,
        sheet: &str,
        candidates: &[PackedCellCoordinate],
    ) {
        if self.has_dups {
            return;
        }
        self.has_dups = true;
        self.cell_keys.clear();
        self.freq.clear();
        self.cell_keys.reserve(candidates.len());
        for &coord in candidates {
            let key = wb
                .eval_cell_coord(sheet, coord.row(), coord.col())
                .to_display_string()
                .to_lowercase();
            if !key.is_empty() {
                *self.freq.entry(key.clone()).or_insert(0) += 1;
                self.cell_keys.insert(coord, key);
            }
        }
    }

    fn update_cell(
        &mut self,
        coord: PackedCellCoordinate,
        val: &EvaluatedCellValue,
        track_nums: bool,
        defer_sorted: bool,
        delta_out: &mut RangeDelta,
    ) {
        if track_nums {
            let new_num = val.as_number();
            let old_num = self.cell_nums.get(&coord).copied();
            if old_num.map(f64::to_bits) != new_num.map(f64::to_bits) {
                delta_out.mean_sd_changed = true;
                delta_out.sorted_changed = true;
                let mut need_min_max_rescan = false;
                let mut need_welford_resync = false;
                let defer_this = defer_sorted || self.sorted_dirty;
                if defer_this && self.sorted_nums.is_some() {
                    self.sorted_dirty = true;
                }

                if let Some(old) = old_num {
                    self.cell_nums.remove(&coord);
                    if !defer_this {
                        if let Some(sorted) = &mut self.sorted_nums {
                            if let Ok(idx) = sorted.binary_search_by(|x| x.total_cmp(&old)) {
                                sorted.remove(idx);
                            }
                        }
                    }
                    if old.total_cmp(&self.min_val) == std::cmp::Ordering::Equal {
                        self.min_count = self.min_count.saturating_sub(1);
                        if self.min_count == 0 {
                            delta_out.min_max_changed = true;
                            need_min_max_rescan = true;
                        }
                    }
                    if old.total_cmp(&self.max_val) == std::cmp::Ordering::Equal {
                        self.max_count = self.max_count.saturating_sub(1);
                        if self.max_count == 0 {
                            delta_out.min_max_changed = true;
                            need_min_max_rescan = true;
                        }
                    }
                    if self.count <= 1 {
                        self.count = 0;
                        self.sum = 0.0;
                        self.mean = 0.0;
                        self.m2 = 0.0;
                    } else {
                        let d1 = old - self.mean;
                        self.count -= 1;
                        self.sum -= old;
                        self.mean = self.sum / self.count as f64;
                        let d2 = old - self.mean;
                        self.m2 -= d1 * d2;
                        if self.m2 < -1e-7 || !self.m2.is_finite() {
                            need_welford_resync = true;
                        }
                    }
                }

                if let Some(n) = new_num {
                    self.cell_nums.insert(coord, n);
                    if !defer_this {
                        if let Some(sorted) = &mut self.sorted_nums {
                            let pos = sorted
                                .binary_search_by(|x| x.total_cmp(&n))
                                .unwrap_or_else(|p| p);
                            sorted.insert(pos, n);
                        }
                    }
                    if !need_min_max_rescan {
                        if self.min_count == 0 {
                            self.min_val = n;
                            self.min_count = 1;
                            self.max_val = n;
                            self.max_count = 1;
                            delta_out.min_max_changed = true;
                        } else {
                            match n.total_cmp(&self.min_val) {
                                std::cmp::Ordering::Less => {
                                    self.min_val = n;
                                    self.min_count = 1;
                                    delta_out.min_max_changed = true;
                                }
                                std::cmp::Ordering::Equal => self.min_count += 1,
                                std::cmp::Ordering::Greater => {}
                            }
                            match n.total_cmp(&self.max_val) {
                                std::cmp::Ordering::Greater => {
                                    self.max_val = n;
                                    self.max_count = 1;
                                    delta_out.min_max_changed = true;
                                }
                                std::cmp::Ordering::Equal => self.max_count += 1,
                                std::cmp::Ordering::Less => {}
                            }
                        }
                    }
                    if !need_welford_resync {
                        self.count += 1;
                        self.sum += n;
                        let d1 = n - self.mean;
                        self.mean += d1 / self.count as f64;
                        let d2 = n - self.mean;
                        self.m2 += d1 * d2;
                    }
                }

                if need_min_max_rescan {
                    self.recompute_min_max();
                }
                if need_welford_resync {
                    self.recompute_welford();
                }
            }
        }

        if self.has_dups {
            let new_key_raw = val.to_display_string().to_lowercase();
            let new_key = (!new_key_raw.is_empty()).then_some(new_key_raw);
            let old_key = self.cell_keys.get(&coord).cloned();
            if old_key != new_key {
                if let Some(ok) = old_key {
                    let crossed = if let Some(cnt) = self.freq.get_mut(&ok) {
                        let prev = *cnt;
                        *cnt = cnt.saturating_sub(1);
                        let now = *cnt;
                        if now == 0 {
                            self.freq.remove(&ok);
                        }
                        prev == 2 && now == 1
                    } else {
                        false
                    };
                    if crossed {
                        delta_out.crossed_dup_keys.push(ok);
                    }
                }
                if let Some(nk) = new_key {
                    let cnt = self.freq.entry(nk.clone()).or_insert(0);
                    *cnt += 1;
                    if *cnt == 2 {
                        delta_out.crossed_dup_keys.push(nk.clone());
                    }
                    self.cell_keys.insert(coord, nk);
                } else {
                    self.cell_keys.remove(&coord);
                }
            }
        }
    }

    fn min(&self) -> Option<f64> {
        (self.count > 0 && self.min_count > 0).then_some(self.min_val)
    }

    fn max(&self) -> Option<f64> {
        (self.count > 0 && self.max_count > 0).then_some(self.max_val)
    }

    fn mean_and_std_dev(&self, std_dev_mult: u8) -> Option<(f64, f64)> {
        if self.count == 0 {
            return None;
        }
        let sd = if std_dev_mult > 0 && self.count > 1 {
            let var = self.m2.max(0.0) / (self.count - 1) as f64;
            var.sqrt() * f64::from(std_dev_mult)
        } else {
            0.0
        };
        Some((self.mean, sd))
    }
}

#[derive(Default)]
struct RangeStatsCache {
    entries: HashMap<RangeKey, RangeStats>,
    total_cells: usize,
}

impl RangeStatsCache {
    fn clear(&mut self) {
        self.entries.clear();
        self.total_cells = 0;
    }

    fn heap_bytes(&self) -> usize {
        self.entries
            .values()
            .map(RangeStats::heap_bytes)
            .sum::<usize>()
            + self.entries.len() * 64
    }

    fn can_insert(&self, additional_cells: usize) -> bool {
        self.entries.len() < MAX_STATS_CACHE_ENTRIES
            && self.total_cells.saturating_add(additional_cells) <= MAX_STATS_CACHE_CELLS
    }

    fn recount_cells(&mut self) {
        self.total_cells = self.entries.values().map(RangeStats::tracked_cells).sum();
    }

    fn enforce_cell_budget(&mut self, max_cells: usize) {
        self.recount_cells();
        while self.total_cells > max_cells && !self.entries.is_empty() {
            let victim = self
                .entries
                .iter()
                .max_by(|(ka, sa), (kb, sb)| {
                    sa.tracked_cells()
                        .cmp(&sb.tracked_cells())
                        .then_with(|| ka.len().cmp(&kb.len()))
                })
                .map(|(k, _)| k.clone());
            let Some(victim_key) = victim else {
                break;
            };
            if let Some(removed) = self.entries.remove(&victim_key) {
                self.total_cells = self.total_cells.saturating_sub(removed.tracked_cells());
            }
        }
    }
}

enum PreparedKind {
    CellIs {
        cmp: Cmp,
        num_a: Option<f64>,
        num_b: Option<f64>,
        str_a_lo: Option<String>,
        str_b_lo: Option<String>,
        formula_a: Option<String>,
        formula_b: Option<String>,
    },
    Text {
        op: TextOp,
        needle_lo: String,
    },
    Blanks {
        not: bool,
    },
    Errors {
        not: bool,
    },
    Top {
        bottom: bool,
        cutoff: Option<f64>,
    },
    Average {
        above: bool,
        equal: bool,
        target: Option<f64>,
    },
    Duplicates {
        unique: bool,
        range_key: Option<RangeKey>,
        fallback_freq: Option<HashMap<String, usize>>,
    },
    TimePeriod {
        period: TimePeriod,
        sys: DateSystem,
        today_ymd: Option<(i32, u32)>,
        today_dow: i64,
    },
    Expression {
        formula: String,
    },
    ColorScale {
        stops: Vec<(f64, u32)>,
    },
    DataBar {
        spec: Option<DataBarEval>,
        show_value: bool,
    },
    IconSet {
        set: u8,
        thresholds: Vec<(f64, bool)>,
        total_thresholds: usize,
        reverse: bool,
        show_value: bool,
    },
}

/// Conditional formatting & data validation evaluator bound to one sheet.
pub struct RuleRuntime {
    rules: Vec<CfRule>,
    today: i64,
    emitted: CellMap<CellVisual>,
    pub validations: Vec<DataValidation>,
    max_hits: usize,
    initialized: bool,
    stats_cache: RangeStatsCache,
    last_rule_signatures: Vec<Vec<u64>>,
    last_eval_cell_visits: usize,
}

impl RuleRuntime {
    pub fn new(rules: SheetRules) -> Self {
        Self::with_max_hits(rules, MAX_RULE_HITS)
    }

    pub fn with_max_hits(rules: SheetRules, max_hits: usize) -> Self {
        let today = rules.today.unwrap_or_else(super::filter::utc_today);
        let mut cf = rules.cf;
        cf.sort_by_key(|r| r.priority);
        let rule_count = cf.len();
        Self {
            rules: cf,
            today,
            emitted: CellMap::default(),
            validations: rules.dv,
            max_hits,
            initialized: false,
            stats_cache: RangeStatsCache::default(),
            last_rule_signatures: vec![Vec::new(); rule_count],
            last_eval_cell_visits: 0,
        }
    }

    pub fn heap_bytes(&self) -> usize {
        self.emitted.len() * std::mem::size_of::<CellVisual>()
            + self.rules.len() * 128
            + self.validations.len() * 128
            + self.stats_cache.heap_bytes()
    }

    /// Deterministic count of `(rule, cell)` evaluations performed during the most recent
    /// `evaluate_all` or `evaluate_delta` call.
    pub fn last_eval_cell_visits(&self) -> usize {
        self.last_eval_cell_visits
    }

    /// Invalidates cached range statistics (for example, after an axis insert/delete).
    pub fn invalidate_stats_cache(&mut self) {
        self.stats_cache.clear();
        self.initialized = false;
        for sig in &mut self.last_rule_signatures {
            sig.clear();
        }
    }

    fn prepare_rule_with_stats(
        &self,
        wb: &WorkbookEngine,
        sheet: &str,
        rule: &CfRule,
        stats_opt: Option<&RangeStats>,
        range_key: Option<RangeKey>,
    ) -> (PreparedKind, Vec<u64>) {
        match &rule.kind {
            CfKind::CellIs { cmp, a, b } => {
                let num_a = eval_bound(wb, sheet, a);
                let num_b = eval_bound(wb, sheet, b);
                let prep_str = |op: &str| -> (Option<String>, Option<String>) {
                    let t = op.trim();
                    if t.len() >= 2 && t.starts_with('"') && t.ends_with('"') {
                        (
                            Some(t[1..t.len() - 1].replace("\"\"", "\"").to_lowercase()),
                            None,
                        )
                    } else if t.starts_with('=') {
                        (None, Some(t.to_string()))
                    } else {
                        (Some(t.to_lowercase()), None)
                    }
                };
                let (str_a_lo, formula_a) = prep_str(a);
                let (str_b_lo, formula_b) = prep_str(b);
                let sig = vec![
                    num_a.map_or(u64::MAX, f64::to_bits),
                    num_b.map_or(u64::MAX, f64::to_bits),
                ];
                (
                    PreparedKind::CellIs {
                        cmp: *cmp,
                        num_a,
                        num_b,
                        str_a_lo,
                        str_b_lo,
                        formula_a,
                        formula_b,
                    },
                    sig,
                )
            }
            CfKind::Text { op, text } => (
                PreparedKind::Text {
                    op: *op,
                    needle_lo: text.to_lowercase(),
                },
                Vec::new(),
            ),
            CfKind::Blanks { not } => (PreparedKind::Blanks { not: *not }, Vec::new()),
            CfKind::Errors { not } => (PreparedKind::Errors { not: *not }, Vec::new()),
            CfKind::Top { n, percent, bottom } => {
                let cutoff = stats_opt
                    .and_then(|s| s.sorted_nums.as_deref())
                    .filter(|s| !s.is_empty())
                    .map(|sorted| {
                        let k = if *percent {
                            ((sorted.len() as f64) * (*n as f64) / 100.0).floor() as usize
                        } else {
                            *n as usize
                        }
                        .clamp(1, sorted.len());
                        if *bottom {
                            sorted[k - 1]
                        } else {
                            sorted[sorted.len() - k]
                        }
                    });
                let sig = vec![cutoff.map_or(u64::MAX, f64::to_bits)];
                (
                    PreparedKind::Top {
                        bottom: *bottom,
                        cutoff,
                    },
                    sig,
                )
            }
            CfKind::Average {
                above,
                equal,
                std_dev,
            } => {
                let target = stats_opt
                    .and_then(|s| s.mean_and_std_dev(*std_dev))
                    .map(|(mean, sd)| if *above { mean + sd } else { mean - sd });
                let sig = vec![target.map_or(u64::MAX, f64::to_bits)];
                (
                    PreparedKind::Average {
                        above: *above,
                        equal: *equal,
                        target,
                    },
                    sig,
                )
            }
            CfKind::Duplicates { unique } => (
                PreparedKind::Duplicates {
                    unique: *unique,
                    range_key,
                    fallback_freq: None,
                },
                Vec::new(),
            ),
            CfKind::TimePeriod(period) => {
                let sys = if super::in_date_1904() {
                    DateSystem::Excel1904
                } else {
                    DateSystem::Excel1900
                };
                let today_ymd = serial_to_ymd_with_system(self.today as f64, sys)
                    .ok()
                    .map(|(y, m, _)| (y, m));
                let today_dow = (self.today + 6).rem_euclid(7);
                (
                    PreparedKind::TimePeriod {
                        period: *period,
                        sys,
                        today_ymd,
                        today_dow,
                    },
                    Vec::new(),
                )
            }
            CfKind::Expression(expr) => {
                let trimmed = expr.trim();
                let formula = if trimmed.starts_with('=') {
                    trimmed.to_string()
                } else {
                    format!("={trimmed}")
                };
                (PreparedKind::Expression { formula }, Vec::new())
            }
            CfKind::ColorScale(stops) => {
                let resolved: Vec<(f64, u32)> = stops
                    .iter()
                    .filter_map(|(s, c)| {
                        resolve_threshold_from_stats(s, stats_opt, wb, sheet).map(|t| (t, *c))
                    })
                    .collect();
                let sig: Vec<u64> = resolved.iter().map(|&(t, _)| t.to_bits()).collect();
                (PreparedKind::ColorScale { stops: resolved }, sig)
            }
            CfKind::DataBar {
                min,
                max,
                positive,
                negative,
                gradient,
                border,
                border_positive,
                border_negative,
                direction,
                axis_position,
                axis_color,
                show_value,
            } => {
                let a = resolve_threshold_from_stats(min, stats_opt, wb, sheet);
                let b = resolve_threshold_from_stats(max, stats_opt, wb, sheet);
                let spec = a.zip(b).map(|(va, vb)| DataBarEval {
                    lo: va.min(vb),
                    hi: va.max(vb),
                    positive: *positive,
                    negative: *negative,
                    gradient: *gradient,
                    border: *border,
                    border_positive: *border_positive,
                    border_negative: *border_negative,
                    direction: *direction,
                    axis_position: *axis_position,
                    axis_color: *axis_color,
                });
                let sig = match &spec {
                    Some(s) => vec![s.lo.to_bits(), s.hi.to_bits()],
                    None => vec![u64::MAX],
                };
                (
                    PreparedKind::DataBar {
                        spec,
                        show_value: *show_value,
                    },
                    sig,
                )
            }
            CfKind::IconSet {
                set,
                thresholds,
                reverse,
                show_value,
            } => {
                let mut resolved = Vec::with_capacity(thresholds.len().saturating_sub(1));
                let mut sig = Vec::with_capacity(thresholds.len().saturating_sub(1));
                for t in thresholds.iter().skip(1) {
                    if let Some(th) = resolve_threshold_from_stats(t, stats_opt, wb, sheet) {
                        resolved.push((th, t.gte));
                        sig.push(th.to_bits());
                    } else {
                        sig.push(u64::MAX);
                    }
                }
                (
                    PreparedKind::IconSet {
                        set: *set,
                        thresholds: resolved,
                        total_thresholds: thresholds.len(),
                        reverse: *reverse,
                        show_value: *show_value,
                    },
                    sig,
                )
            }
        }
    }

    pub fn evaluate_all(
        &mut self,
        wb: &WorkbookEngine,
        sheet: &str,
        deadline: Option<Instant>,
    ) -> (Vec<CellVisual>, bool) {
        self.last_eval_cell_visits = 0;
        self.stats_cache.clear();
        let mut next_map: CellMap<CellVisual> = CellMap::default();
        let mut stopped: HashSet<PackedCellCoordinate> = HashSet::new();
        let mut complete = true;

        let populated = wb.sheet_populated_coords(sheet);
        for (rule_idx, rule) in self.rules.iter().enumerate() {
            if deadline.is_some_and(|d| Instant::now() >= d) {
                complete = false;
                break;
            }
            let candidates = collect_rule_coords(rule, &populated);
            let need_nums = rule_needs_numeric_stats(&rule.kind);
            let need_sorted = rule_needs_sorted_buffer(&rule.kind);
            let need_dups = matches!(rule.kind, CfKind::Duplicates { .. });

            let mut temp_stats: Option<RangeStats> = None;
            let mut cached_key: Option<RangeKey> = None;
            if need_nums || need_dups {
                let key = normalize_range_key(&rule.ranges);
                if let Some(existing) = self.stats_cache.entries.get_mut(&key) {
                    if need_nums && existing.cell_nums.is_empty() && !candidates.is_empty() {
                        for &c in &candidates {
                            if let Some(n) = wb.eval_cell_coord(sheet, c.row(), c.col()).as_number()
                            {
                                existing.insert_num_initial(c, n);
                            }
                        }
                    }
                    if need_sorted {
                        existing.ensure_sorted();
                    }
                    if need_dups {
                        existing.ensure_dups(wb, sheet, &candidates);
                    }
                    let grew_over_budget = self
                        .stats_cache
                        .entries
                        .values()
                        .map(RangeStats::tracked_cells)
                        .sum::<usize>()
                        > MAX_STATS_CACHE_CELLS;
                    if grew_over_budget {
                        self.stats_cache.enforce_cell_budget(MAX_STATS_CACHE_CELLS);
                        if self.stats_cache.entries.contains_key(&key) {
                            cached_key = Some(key);
                        } else {
                            temp_stats = Some(RangeStats::build(
                                wb,
                                sheet,
                                &candidates,
                                need_nums,
                                need_sorted,
                                need_dups,
                            ));
                        }
                    } else {
                        self.stats_cache.recount_cells();
                        cached_key = Some(key);
                    }
                } else if self.stats_cache.can_insert(candidates.len()) {
                    let built = RangeStats::build(
                        wb,
                        sheet,
                        &candidates,
                        need_nums,
                        need_sorted,
                        need_dups,
                    );
                    self.stats_cache.total_cells = self
                        .stats_cache
                        .total_cells
                        .saturating_add(built.tracked_cells());
                    self.stats_cache.entries.insert(key.clone(), built);
                    cached_key = Some(key);
                } else {
                    temp_stats = Some(RangeStats::build(
                        wb,
                        sheet,
                        &candidates,
                        need_nums,
                        need_sorted,
                        need_dups,
                    ));
                }
            }

            let stats_ref = match (&cached_key, &temp_stats) {
                (Some(k), _) => self.stats_cache.entries.get(k),
                (None, Some(t)) => Some(t),
                (None, None) => None,
            };
            let (mut prepared, sig) =
                self.prepare_rule_with_stats(wb, sheet, rule, stats_ref, cached_key.clone());
            if let (
                PreparedKind::Duplicates {
                    fallback_freq,
                    range_key,
                    ..
                },
                Some(t),
            ) = (&mut prepared, temp_stats.take())
            {
                *range_key = None;
                *fallback_freq = Some(t.freq);
            }
            if let Some(slot) = self.last_rule_signatures.get_mut(rule_idx) {
                *slot = sig;
            }

            for &coord in &candidates {
                if stopped.contains(&coord) {
                    continue;
                }
                if next_map.len() >= self.max_hits {
                    complete = false;
                    break;
                }
                self.last_eval_cell_visits += 1;
                let val = wb.eval_cell_coord(sheet, coord.row(), coord.col());
                let entry = next_map
                    .entry(coord)
                    .or_insert_with(|| CellVisual::blank(coord));
                let matched = apply_prepared_rule_to_cell(
                    wb,
                    sheet,
                    rule,
                    &prepared,
                    &self.stats_cache,
                    coord,
                    &val,
                    self.today,
                    entry,
                );
                if matched && rule.stop_if_true {
                    stopped.insert(coord);
                }
            }
        }
        next_map.retain(|_, v| !v.is_none());

        let mut delta = Vec::new();
        for (&coord, &vis) in &next_map {
            if self.emitted.get(&coord) != Some(&vis) {
                delta.push(vis);
            }
        }
        for &coord in self.emitted.keys() {
            if !next_map.contains_key(&coord) {
                delta.push(CellVisual::blank(coord));
            }
        }
        self.emitted = next_map;
        self.initialized = complete;
        delta.sort_by_key(|v| (v.coord.row(), v.coord.col()));
        (delta, complete)
    }

    /// Incrementally evaluates conditional formatting rules for `touched` cells on `sheet`.
    ///
    /// Cell-local rules (`CellIs` literal, `Text`, `Blanks`, `Errors`, `TimePeriod`) visit ONLY
    /// touched cells (`O(changed)`). Range-stat rules (`DataBar`, `ColorScale`, `IconSet`, `Top`,
    /// `Average`, `Duplicates`) update `RangeStatsCache` in place and rescan the rule range only
    /// when a threshold/min/max/duplicate-boundary shifts or on Fail-Closed fallback (formula
    /// bounds, `Expression`, or cache budget exhaustion).
    pub fn evaluate_delta(
        &mut self,
        wb: &WorkbookEngine,
        sheet: &str,
        touched: &[PackedCellCoordinate],
        any_workbook_change: bool,
        deadline: Option<Instant>,
    ) -> (Vec<CellVisual>, bool) {
        if !self.initialized {
            return self.evaluate_all(wb, sheet, deadline);
        }
        self.last_eval_cell_visits = 0;
        if self.rules.is_empty() {
            return (Vec::new(), true);
        }

        // Deduplicate touched coords once.
        let mut touched_set: HashSet<PackedCellCoordinate> = HashSet::with_capacity(touched.len());
        let mut unique_touched: Vec<PackedCellCoordinate> = Vec::with_capacity(touched.len());
        for &c in touched {
            if touched_set.insert(c) {
                unique_touched.push(c);
            }
        }

        // Cache evaluated values of touched coords once.
        let mut touched_vals: HashMap<PackedCellCoordinate, EvaluatedCellValue> =
            HashMap::with_capacity(unique_touched.len());
        for &c in &unique_touched {
            touched_vals.insert(c, wb.eval_cell_coord(sheet, c.row(), c.col()));
        }

        // Step 1: Update cached range stats for each distinct cached key touched by `unique_touched`.
        let mut range_deltas: HashMap<RangeKey, RangeDelta> = HashMap::new();
        let mut range_needs_nums: HashMap<RangeKey, bool> = HashMap::new();
        for rule in &self.rules {
            if rule_needs_numeric_stats(&rule.kind) {
                let k = normalize_range_key(&rule.ranges);
                range_needs_nums.insert(k, true);
            }
        }
        if !unique_touched.is_empty() {
            let defer_sorted = unique_touched.len() > 1;
            let mut evicted_keys: Vec<RangeKey> = Vec::new();
            let mut running_total = self.stats_cache.total_cells;
            for (key, stats) in &mut self.stats_cache.entries {
                let track_nums = range_needs_nums.get(key).copied().unwrap_or(false);
                let mut rdelta = RangeDelta::default();
                let before_cells = stats.tracked_cells();
                let mut over_budget = false;
                for &coord in &unique_touched {
                    if rule_contains(key, coord) {
                        if let Some(val) = touched_vals.get(&coord) {
                            stats.update_cell(coord, val, track_nums, defer_sorted, &mut rdelta);
                            let now_cells = stats.tracked_cells();
                            let projected = running_total
                                .saturating_sub(before_cells)
                                .saturating_add(now_cells);
                            if projected > MAX_STATS_CACHE_CELLS {
                                over_budget = true;
                                break;
                            }
                        }
                    }
                }
                if over_budget {
                    running_total = running_total.saturating_sub(before_cells);
                    evicted_keys.push(key.clone());
                } else {
                    running_total = running_total
                        .saturating_sub(before_cells)
                        .saturating_add(stats.tracked_cells());
                    range_deltas.insert(key.clone(), rdelta);
                }
            }
            for key in evicted_keys {
                self.stats_cache.entries.remove(&key);
            }
            self.stats_cache.enforce_cell_budget(MAX_STATS_CACHE_CELLS);
        }

        // Step 2: Prepare every rule (hoisted once!) and collect dirty coords that need re-eval.
        let mut dirty_coords: HashSet<PackedCellCoordinate> = HashSet::new();
        for &c in &unique_touched {
            if self.rules.iter().any(|r| rule_contains(&r.ranges, c)) {
                dirty_coords.insert(c);
            }
        }

        let mut populated_opt: Option<Vec<PackedCellCoordinate>> = None;
        let mut prepared_rules: Vec<PreparedKind> = Vec::with_capacity(self.rules.len());
        let mut pending_sigs: Vec<Vec<u64>> = Vec::with_capacity(self.rules.len());
        let mut complete = true;

        for (rule_idx, rule) in self.rules.iter().enumerate() {
            if deadline.is_some_and(|d| Instant::now() >= d) {
                complete = false;
                break;
            }
            let need_nums = rule_needs_numeric_stats(&rule.kind);
            let need_sorted = rule_needs_sorted_buffer(&rule.kind);
            let need_dups = matches!(rule.kind, CfKind::Duplicates { .. });
            let formula_bound = rule_has_formula_bound(&rule.kind);

            let key = if need_nums || need_dups {
                Some(normalize_range_key(&rule.ranges))
            } else {
                None
            };

            let mut cache_hit = false;
            let mut temp_stats: Option<RangeStats> = None;
            if let Some(ref k) = key {
                if self.stats_cache.entries.contains_key(k) {
                    cache_hit = true;
                    if need_sorted {
                        if let Some(st) = self.stats_cache.entries.get_mut(k) {
                            st.ensure_sorted();
                        }
                    }
                } else {
                    // Fail-Closed fallback: range wasn't cached (over budget).
                    let pop = populated_opt.get_or_insert_with(|| wb.sheet_populated_coords(sheet));
                    let cands = collect_rule_coords(rule, pop);
                    temp_stats = Some(RangeStats::build(
                        wb,
                        sheet,
                        &cands,
                        need_nums,
                        need_sorted,
                        need_dups,
                    ));
                }
            }

            let stats_ref = match (&key, cache_hit, &temp_stats) {
                (Some(k), true, _) => self.stats_cache.entries.get(k),
                (_, false, Some(t)) => Some(t),
                _ => None,
            };
            let (mut prepared, new_sig) = self.prepare_rule_with_stats(
                wb,
                sheet,
                rule,
                stats_ref,
                cache_hit.then(|| key.clone()).flatten(),
            );
            if let (
                PreparedKind::Duplicates {
                    fallback_freq,
                    range_key,
                    ..
                },
                Some(t),
            ) = (&mut prepared, temp_stats.take())
            {
                *range_key = None;
                *fallback_freq = Some(t.freq);
            }

            let prev_sig = self
                .last_rule_signatures
                .get(rule_idx)
                .map(Vec::as_slice)
                .unwrap_or(&[]);
            let sig_changed = !new_sig.is_empty() && prev_sig != new_sig.as_slice();
            pending_sigs.push(new_sig);

            let mut needs_full_range = false;
            if formula_bound && any_workbook_change {
                // Fail-Closed fallback for Expression and formula-bound rules.
                needs_full_range = true;
            } else if need_dups {
                if !cache_hit {
                    if !unique_touched.is_empty() {
                        needs_full_range = true;
                    }
                } else if let Some(ref k) = key {
                    if let Some(rdelta) = range_deltas.get(k) {
                        if !rdelta.crossed_dup_keys.is_empty() {
                            if let Some(st) = self.stats_cache.entries.get(k) {
                                for (&c, ck) in &st.cell_keys {
                                    if rdelta.crossed_dup_keys.iter().any(|x| x == ck) {
                                        dirty_coords.insert(c);
                                    }
                                }
                            }
                        }
                    }
                }
            } else if need_nums && ((!cache_hit && !unique_touched.is_empty()) || sig_changed) {
                needs_full_range = true;
            }

            if needs_full_range {
                let pop = populated_opt.get_or_insert_with(|| wb.sheet_populated_coords(sheet));
                for c in collect_rule_coords(rule, pop) {
                    dirty_coords.insert(c);
                }
                // Any previously emitted cell inside this rule's ranges may have been cleared.
                for &c in self.emitted.keys() {
                    if rule_contains(&rule.ranges, c) {
                        dirty_coords.insert(c);
                    }
                }
            }

            prepared_rules.push(prepared);
        }

        if !complete {
            // Partial evaluation must invalidate incremental state so the next edit reconciles all skipped cells.
            self.initialized = false;
            self.stats_cache.clear();
            return (Vec::new(), false);
        }
        if dirty_coords.is_empty() {
            self.last_rule_signatures = pending_sigs;
            return (Vec::new(), true);
        }

        // Step 3: Re-evaluate ONLY `dirty_coords` across the sheet's rules in priority order.
        let mut dirty_list: Vec<PackedCellCoordinate> = dirty_coords.into_iter().collect();
        dirty_list.sort_by_key(|c| (c.row(), c.col()));

        let mut delta = Vec::new();
        for coord in dirty_list {
            if deadline.is_some_and(|d| Instant::now() >= d) {
                complete = false;
                break;
            }
            let val = match touched_vals.get(&coord) {
                Some(v) => v.clone(),
                None => wb.eval_cell_coord(sheet, coord.row(), coord.col()),
            };
            let mut vis = CellVisual::blank(coord);
            for (rule, prepared) in self.rules.iter().zip(&prepared_rules) {
                if !rule_contains(&rule.ranges, coord) {
                    continue;
                }
                self.last_eval_cell_visits += 1;
                let matched = apply_prepared_rule_to_cell(
                    wb,
                    sheet,
                    rule,
                    prepared,
                    &self.stats_cache,
                    coord,
                    &val,
                    self.today,
                    &mut vis,
                );
                if matched && rule.stop_if_true {
                    break;
                }
            }
            if vis.is_none() {
                if self.emitted.remove(&coord).is_some() {
                    delta.push(CellVisual::blank(coord));
                }
            } else if self.emitted.get(&coord) != Some(&vis) {
                if !self.emitted.contains_key(&coord) && self.emitted.len() >= self.max_hits {
                    complete = false;
                    break;
                }
                self.emitted.insert(coord, vis);
                delta.push(vis);
            }
        }
        if complete {
            self.last_rule_signatures = pending_sigs;
        } else {
            self.initialized = false;
            self.stats_cache.clear();
        }
        delta.sort_by_key(|v| (v.coord.row(), v.coord.col()));
        (delta, complete)
    }

    pub fn current_visuals(&self) -> Vec<CellVisual> {
        let mut out: Vec<CellVisual> = self.emitted.values().copied().collect();
        out.sort_by_key(|v| (v.coord.row(), v.coord.col()));
        out
    }
}

fn collect_rule_coords(
    rule: &CfRule,
    populated: &[PackedCellCoordinate],
) -> Vec<PackedCellCoordinate> {
    let mut out = Vec::new();
    let mut seen: HashSet<PackedCellCoordinate> = HashSet::new();
    for &c in populated {
        if rule_contains(&rule.ranges, c) && seen.insert(c) {
            out.push(c);
        }
    }
    if matches!(
        rule.kind,
        CfKind::Blanks { not: false } | CfKind::Expression(_)
    ) {
        for b in &rule.ranges {
            let area = u64::from(b.row1 - b.row0 + 1) * u64::from(b.col1 - b.col0 + 1);
            if area <= 4_096 {
                for r in b.row0..=b.row1 {
                    for c in b.col0..=b.col1 {
                        if let Ok(coord) = PackedCellCoordinate::new(r, c) {
                            if seen.insert(coord) {
                                out.push(coord);
                            }
                        }
                    }
                }
            }
        }
    }
    out
}

fn resolve_threshold_from_stats(
    v: &CfValue,
    stats: Option<&RangeStats>,
    wb: &WorkbookEngine,
    sheet: &str,
) -> Option<f64> {
    match v.kind {
        ValueKind::Min => stats.and_then(RangeStats::min),
        ValueKind::Max => stats.and_then(RangeStats::max),
        ValueKind::Num => numeric_cell_value(&v.text),
        ValueKind::Formula => eval_bound(wb, sheet, &v.text),
        ValueKind::Percent => {
            let p = numeric_cell_value(&v.text)?;
            let lo = stats.and_then(RangeStats::min)?;
            let hi = stats.and_then(RangeStats::max)?;
            Some(lo + (hi - lo) * (p / 100.0))
        }
        ValueKind::Percentile => {
            let sorted = stats.and_then(|s| s.sorted_nums.as_deref())?;
            if sorted.is_empty() {
                return None;
            }
            let p = numeric_cell_value(&v.text)?.clamp(0.0, 100.0) / 100.0;
            let idx = (p * (sorted.len().saturating_sub(1) as f64)).round() as usize;
            sorted.get(idx).copied()
        }
    }
}

fn blend_rgb(a: u32, b: u32, t: f64) -> u32 {
    let t = t.clamp(0.0, 1.0);
    let ch = |shift: u32| -> u32 {
        let ca = f64::from((a >> shift) & 0xFF);
        let cb = f64::from((b >> shift) & 0xFF);
        (ca + (cb - ca) * t).round().clamp(0.0, 255.0) as u32
    };
    (ch(16) << 16) | (ch(8) << 8) | ch(0)
}

#[expect(
    clippy::too_many_arguments,
    reason = "prepared rule evaluation combines workbook, rule, hoisted stats, and visual sink"
)]
fn apply_prepared_rule_to_cell(
    wb: &WorkbookEngine,
    sheet: &str,
    rule: &CfRule,
    prepared: &PreparedKind,
    stats_cache: &RangeStatsCache,
    coord: PackedCellCoordinate,
    val: &EvaluatedCellValue,
    today: i64,
    vis: &mut CellVisual,
) -> bool {
    let apply_style = |vis: &mut CellVisual| {
        if let Some(bg) = rule.style.bg {
            vis.bg = Some(bg);
        }
        if let Some(fg) = rule.style.fg {
            vis.fg = Some(fg);
        }
        vis.flags |= rule.style.flags;
        if !rule.style.border.is_none() {
            if !rule.style.border.top.is_none() {
                vis.border.top = rule.style.border.top;
            }
            if !rule.style.border.right.is_none() {
                vis.border.right = rule.style.border.right;
            }
            if !rule.style.border.bottom.is_none() {
                vis.border.bottom = rule.style.border.bottom;
            }
            if !rule.style.border.left.is_none() {
                vis.border.left = rule.style.border.left;
            }
        }
    };

    match prepared {
        PreparedKind::CellIs {
            cmp,
            num_a,
            num_b,
            str_a_lo,
            str_b_lo,
            formula_a,
            formula_b,
        } => {
            if let Some(v) = val.as_number() {
                let va = num_a.unwrap_or(f64::NAN);
                let vb = num_b.unwrap_or(va);
                if va.is_finite() && compare_cmp(*cmp, v, va, vb) {
                    apply_style(vis);
                    return true;
                }
            } else {
                let c_lo = val.to_display_string().to_lowercase();
                let a_owned;
                let a_lo = match (str_a_lo, formula_a) {
                    (Some(s), _) => s.as_str(),
                    (None, Some(f)) => {
                        a_owned = wb
                            .evaluate_formula_at(sheet, f, coord)
                            .to_display_string()
                            .to_lowercase();
                        a_owned.as_str()
                    }
                    _ => "",
                };
                let b_owned;
                let b_lo = match (str_b_lo, formula_b) {
                    (Some(s), _) => s.as_str(),
                    (None, Some(f)) => {
                        b_owned = wb
                            .evaluate_formula_at(sheet, f, coord)
                            .to_display_string()
                            .to_lowercase();
                        b_owned.as_str()
                    }
                    _ => "",
                };
                let hit = match cmp {
                    Cmp::Equal => c_lo.as_str() == a_lo,
                    Cmp::NotEqual => c_lo.as_str() != a_lo,
                    Cmp::Greater => c_lo.as_str() > a_lo,
                    Cmp::GreaterEqual => c_lo.as_str() >= a_lo,
                    Cmp::Less => c_lo.as_str() < a_lo,
                    Cmp::LessEqual => c_lo.as_str() <= a_lo,
                    Cmp::Between => {
                        let lo = a_lo.min(b_lo);
                        let hi = a_lo.max(b_lo);
                        c_lo.as_str() >= lo && c_lo.as_str() <= hi
                    }
                    Cmp::NotBetween => {
                        let lo = a_lo.min(b_lo);
                        let hi = a_lo.max(b_lo);
                        c_lo.as_str() < lo || c_lo.as_str() > hi
                    }
                };
                if hit {
                    apply_style(vis);
                    return true;
                }
            }
            false
        }
        PreparedKind::Text { op, needle_lo } => {
            let s = val.to_display_string().to_lowercase();
            let m = match op {
                TextOp::Contains => s.contains(needle_lo.as_str()),
                TextOp::NotContains => !s.contains(needle_lo.as_str()),
                TextOp::Begins => s.starts_with(needle_lo.as_str()),
                TextOp::Ends => s.ends_with(needle_lo.as_str()),
            };
            if m {
                apply_style(vis);
            }
            m
        }
        PreparedKind::Blanks { not } => {
            let is_blank = matches!(val, EvaluatedCellValue::Empty)
                || matches!(val, EvaluatedCellValue::Text(s) if s.trim().is_empty());
            let m = if *not { !is_blank } else { is_blank };
            if m {
                apply_style(vis);
            }
            m
        }
        PreparedKind::Errors { not } => {
            let is_err = matches!(val, EvaluatedCellValue::Error(_));
            let m = if *not { !is_err } else { is_err };
            if m {
                apply_style(vis);
            }
            m
        }
        PreparedKind::Top { bottom, cutoff } => {
            let (Some(v), Some(cut)) = (val.as_number(), *cutoff) else {
                return false;
            };
            let hit = if *bottom { v <= cut } else { v >= cut };
            if hit {
                apply_style(vis);
            }
            hit
        }
        PreparedKind::Average {
            above,
            equal,
            target,
        } => {
            let (Some(v), Some(t)) = (val.as_number(), *target) else {
                return false;
            };
            let hit = if *above {
                if *equal {
                    v >= t
                } else {
                    v > t
                }
            } else if *equal {
                v <= t
            } else {
                v < t
            };
            if hit {
                apply_style(vis);
            }
            hit
        }
        PreparedKind::Duplicates {
            unique,
            range_key,
            fallback_freq,
        } => {
            let key = val.to_display_string().to_lowercase();
            if key.is_empty() {
                return false;
            }
            let count = if let Some(ref rk) = range_key {
                stats_cache
                    .entries
                    .get(rk)
                    .and_then(|st| st.freq.get(&key).copied())
                    .unwrap_or(0)
            } else if let Some(ref map) = fallback_freq {
                map.get(&key).copied().unwrap_or(0)
            } else {
                0
            };
            let hit = if *unique { count == 1 } else { count > 1 };
            if hit {
                apply_style(vis);
            }
            hit
        }
        PreparedKind::TimePeriod {
            period,
            sys,
            today_ymd,
            today_dow,
        } => {
            let Some(serial) = val.as_number() else {
                return false;
            };
            let day = serial.floor() as i64;
            let Some((ty, tm)) = *today_ymd else {
                return false;
            };
            let Ok((y, m, _)) = serial_to_ymd_with_system(serial, *sys) else {
                return false;
            };
            let hit = match period {
                TimePeriod::Today => day == today,
                TimePeriod::Yesterday => day == today - 1,
                TimePeriod::Tomorrow => day == today + 1,
                TimePeriod::Last7Days => day >= today - 6 && day <= today,
                TimePeriod::ThisMonth => y == ty && m == tm,
                TimePeriod::LastMonth => {
                    let (py, pm) = if tm == 1 { (ty - 1, 12) } else { (ty, tm - 1) };
                    y == py && m == pm
                }
                TimePeriod::NextMonth => {
                    let (ny, nm) = if tm == 12 { (ty + 1, 1) } else { (ty, tm + 1) };
                    y == ny && m == nm
                }
                TimePeriod::ThisWeek => day >= today - today_dow && day < today - today_dow + 7,
                TimePeriod::LastWeek => day >= today - today_dow - 7 && day < today - today_dow,
                TimePeriod::NextWeek => {
                    day >= today - today_dow + 7 && day < today - today_dow + 14
                }
            };
            if hit {
                apply_style(vis);
            }
            hit
        }
        PreparedKind::Expression { formula } => {
            let shifted = if let Some(origin) = rule.ranges.first() {
                let dr = i64::from(coord.row()) - i64::from(origin.row0);
                let dc = i64::from(coord.col()) - i64::from(origin.col0);
                if dr != 0 || dc != 0 {
                    shift_relative_formula_refs(formula, dr, dc)
                } else {
                    formula.clone()
                }
            } else {
                formula.clone()
            };
            let hit = truthy_eval(&wb.evaluate_formula_at(sheet, &shifted, coord));
            if hit {
                apply_style(vis);
            }
            hit
        }
        PreparedKind::ColorScale { stops } => {
            let Some(v) = val.as_number() else {
                return false;
            };
            if stops.len() < 2 {
                return false;
            }
            let last = stops.len() - 1;
            let color = if v <= stops[0].0 {
                stops[0].1
            } else if v >= stops[last].0 {
                stops[last].1
            } else if stops.len() == 3 && v >= stops[1].0 {
                let span = (stops[2].0 - stops[1].0).max(1e-12);
                blend_rgb(stops[1].1, stops[2].1, (v - stops[1].0) / span)
            } else {
                let span = (stops[1].0 - stops[0].0).max(1e-12);
                blend_rgb(stops[0].1, stops[1].1, (v - stops[0].0) / span)
            };
            vis.bg = Some(color);
            true
        }
        PreparedKind::DataBar { spec, show_value } => {
            let (Some(v), Some(s)) = (val.as_number(), spec.as_ref()) else {
                return false;
            };
            if let Some(b) = eval_data_bar(s, v) {
                vis.bar = Some(b);
            }
            if !*show_value && (vis.bar.is_some() || (v >= s.lo && s.lo < s.hi)) {
                vis.hide_value = true;
            }
            vis.bar.is_some() || vis.hide_value
        }
        PreparedKind::IconSet {
            set,
            thresholds,
            total_thresholds,
            reverse,
            show_value,
        } => {
            let Some(v) = val.as_number() else {
                return false;
            };
            if *total_thresholds == 0 {
                return false;
            }
            let mut idx = 0usize;
            for &(th, gte) in thresholds {
                if (gte && v >= th) || (!gte && v > th) {
                    idx += 1;
                }
            }
            let max_idx = total_thresholds.saturating_sub(1);
            let final_idx = if *reverse {
                max_idx.saturating_sub(idx)
            } else {
                idx.min(max_idx)
            };
            vis.icon = Some(Icon {
                set: *set,
                index: final_idx as u8,
            });
            if !*show_value {
                vis.hide_value = true;
            }
            true
        }
    }
}

/// Opaque parsed spreadsheet formula handle backed by the active sheet engine.
#[derive(Debug, Clone)]
pub struct ParsedFormula {
    expr: xlsx6::formula::Expr,
}

/// Cell or rectangular range reference extracted from a parsed formula.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FormulaRefBox {
    pub sheet: String,
    pub r0: u32,
    pub c0: u32,
    pub r1: u32,
    pub c1: u32,
    pub cross_sheet: bool,
}

impl ParsedFormula {
    /// Parses a formula string (with or without leading `=`) and returns an opaque handle.
    pub fn parse(formula: &str) -> Result<Self, String> {
        xlsx6::formula::parse_formula(formula)
            .map(|expr| Self { expr })
            .map_err(|err| format!("{err:?}"))
    }

    /// Shifts relative cell references by `(d_row, d_col)` and formats the result as A1 formula text.
    pub fn shift_relative_refs(&self, d_row: i64, d_col: i64) -> String {
        shift_parsed_formula_refs(&self.expr, d_row, d_col)
    }

    /// Extracts up to `cap` cell/range references from this formula.
    ///
    /// Returns `(refs, truncated)` where `truncated` is `true` if `cap` was reached before
    /// exhausting all references in the expression tree.
    pub fn collect_refs(&self, own_sheet: &str, cap: usize) -> (Vec<FormulaRefBox>, bool) {
        let mut out = Vec::new();
        let mut truncated = false;
        collect_expr_ref_boxes(&self.expr, own_sheet, &mut out, &mut truncated, cap);
        (out, truncated)
    }
}

/// Validates formula syntax without exposing underlying engine AST types.
pub fn validate_formula_syntax(formula: &str) -> Result<(), String> {
    ParsedFormula::parse(formula).map(|_| ())
}

/// Parses `formula` and extracts up to `cap` cell/range references relative to `own_sheet`.
pub fn collect_formula_refs(
    formula: &str,
    own_sheet: &str,
    cap: usize,
) -> Option<(Vec<FormulaRefBox>, bool)> {
    let parsed = ParsedFormula::parse(formula).ok()?;
    Some(parsed.collect_refs(own_sheet, cap))
}

fn collect_expr_ref_boxes(
    expr: &xlsx6::formula::Expr,
    own_sheet: &str,
    out: &mut Vec<FormulaRefBox>,
    truncated: &mut bool,
    cap: usize,
) {
    use xlsx6::formula::{Expr, SheetQual};
    if out.len() >= cap {
        *truncated = true;
        return;
    }
    let resolve_sheet = |q: &SheetQual| -> (String, bool) {
        match q {
            SheetQual::Local => (own_sheet.to_string(), false),
            SheetQual::Named(name) => {
                let cross = !name.eq_ignore_ascii_case(own_sheet);
                (name.clone(), cross)
            }
        }
    };
    match expr {
        Expr::Cell(q, a) | Expr::SpillRef(q, a) => {
            let (sh, cross) = resolve_sheet(q);
            let r = a.addr.row.saturating_sub(1);
            let c = u32::from(a.addr.col.saturating_sub(1));
            out.push(FormulaRefBox {
                sheet: sh,
                r0: r,
                c0: c,
                r1: r,
                c1: c,
                cross_sheet: cross,
            });
        }
        Expr::Range(q, a, b) => {
            let (sh, cross) = resolve_sheet(q);
            let r0 = a.addr.row.min(b.addr.row).saturating_sub(1);
            let r1 = a.addr.row.max(b.addr.row).saturating_sub(1);
            let c0 = u32::from(a.addr.col.min(b.addr.col).saturating_sub(1));
            let c1 = u32::from(a.addr.col.max(b.addr.col).saturating_sub(1));
            out.push(FormulaRefBox {
                sheet: sh,
                r0,
                c0,
                r1,
                c1,
                cross_sheet: cross,
            });
        }
        Expr::Binary(_, l, r) => {
            collect_expr_ref_boxes(l, own_sheet, out, truncated, cap);
            collect_expr_ref_boxes(r, own_sheet, out, truncated, cap);
        }
        Expr::UnaryNeg(e)
        | Expr::UnaryPlus(e)
        | Expr::Percent(e)
        | Expr::Paren(e)
        | Expr::ImplicitIntersect(e) => {
            collect_expr_ref_boxes(e, own_sheet, out, truncated, cap);
        }
        Expr::Call(_, args) => {
            for arg in args {
                collect_expr_ref_boxes(arg, own_sheet, out, truncated, cap);
            }
        }
        Expr::Invoke(f, args) => {
            collect_expr_ref_boxes(f, own_sheet, out, truncated, cap);
            for arg in args {
                collect_expr_ref_boxes(arg, own_sheet, out, truncated, cap);
            }
        }
        _ => {}
    }
}

pub fn shift_relative_formula_refs(formula: &str, d_row: i64, d_col: i64) -> String {
    let Ok(parsed) = xlsx6::formula::parse_formula(formula) else {
        return formula.to_string();
    };
    shift_parsed_formula_refs(&parsed, d_row, d_col)
}

pub(crate) fn shift_parsed_formula_refs(
    parsed: &xlsx6::formula::Expr,
    d_row: i64,
    d_col: i64,
) -> String {
    let shifted = shift_expr_rel(parsed, d_row, d_col);
    xlsx6::formula::stringify_formula_a1(&shifted)
}

fn shift_cell_ref_rel(
    r: xlsx6::grid::AnchorAddr,
    d_row: i64,
    d_col: i64,
) -> Option<xlsx6::grid::AnchorAddr> {
    let row = if r.lock_row {
        r.addr.row
    } else {
        let nr = i64::from(r.addr.row) + d_row;
        if !(1..=1_048_576).contains(&nr) {
            return None;
        }
        nr as u32
    };
    let col = if r.lock_col {
        r.addr.col
    } else {
        let nc = i64::from(r.addr.col) + d_col;
        if !(1..=16_384).contains(&nc) {
            return None;
        }
        nc as u16
    };
    Some(xlsx6::grid::AnchorAddr {
        addr: xlsx6::grid::CellAddr { row, col },
        lock_row: r.lock_row,
        lock_col: r.lock_col,
    })
}

fn shift_expr_rel(expr: &xlsx6::formula::Expr, d_row: i64, d_col: i64) -> xlsx6::formula::Expr {
    use xlsx6::formula::Expr;
    use xlsx6::grid::CalcError;
    match expr {
        Expr::Cell(q, r) => match shift_cell_ref_rel(*r, d_row, d_col) {
            Some(nr) => Expr::Cell(q.clone(), nr),
            None => Expr::ErrorLit(CalcError::Ref),
        },
        Expr::Range(q, a, b) => match (
            shift_cell_ref_rel(*a, d_row, d_col),
            shift_cell_ref_rel(*b, d_row, d_col),
        ) {
            (Some(na), Some(nb)) => Expr::Range(q.clone(), na, nb),
            _ => Expr::ErrorLit(CalcError::Ref),
        },
        Expr::SpillRef(q, r) => match shift_cell_ref_rel(*r, d_row, d_col) {
            Some(nr) => Expr::SpillRef(q.clone(), nr),
            None => Expr::ErrorLit(CalcError::Ref),
        },
        Expr::Binary(op, l, r) => Expr::Binary(
            op.clone(),
            Box::new(shift_expr_rel(l, d_row, d_col)),
            Box::new(shift_expr_rel(r, d_row, d_col)),
        ),
        Expr::UnaryNeg(e) => Expr::UnaryNeg(Box::new(shift_expr_rel(e, d_row, d_col))),
        Expr::UnaryPlus(e) => Expr::UnaryPlus(Box::new(shift_expr_rel(e, d_row, d_col))),
        Expr::Percent(e) => Expr::Percent(Box::new(shift_expr_rel(e, d_row, d_col))),
        Expr::Paren(e) => Expr::Paren(Box::new(shift_expr_rel(e, d_row, d_col))),
        Expr::ImplicitIntersect(e) => {
            Expr::ImplicitIntersect(Box::new(shift_expr_rel(e, d_row, d_col)))
        }
        Expr::Call(name, args) => Expr::Call(
            name.clone(),
            args.iter()
                .map(|a| shift_expr_rel(a, d_row, d_col))
                .collect(),
        ),
        Expr::Invoke(f, args) => Expr::Invoke(
            Box::new(shift_expr_rel(f, d_row, d_col)),
            args.iter()
                .map(|a| shift_expr_rel(a, d_row, d_col))
                .collect(),
        ),
        other => other.clone(),
    }
}

pub fn default_rule_deadline() -> Instant {
    Instant::now() + Duration::from_secs(5)
}

struct DataBarEval {
    lo: f64,
    hi: f64,
    positive: u32,
    negative: u32,
    gradient: bool,
    border: bool,
    border_positive: u32,
    border_negative: u32,
    direction: CfBarDirection,
    axis_position: CfBarAxis,
    axis_color: u32,
}

fn eval_data_bar(spec: &DataBarEval, val: f64) -> Option<BarKind> {
    if !val.is_finite()
        || !spec.lo.is_finite()
        || !spec.hi.is_finite()
        || val < spec.lo
        || spec.lo >= spec.hi
    {
        return None;
    }
    let axis_pct = match spec.axis_position {
        CfBarAxis::Midpoint => 50u8,
        CfBarAxis::None => 0u8,
        CfBarAxis::Automatic => {
            let pos = if spec.lo < 0.0 && spec.hi <= 0.0 {
                100.0
            } else if spec.lo < 0.0 && spec.hi > 0.0 {
                (spec.lo.abs() / (spec.hi.abs() + spec.lo.abs()) * 100.0).clamp(1.0, 99.0)
            } else if spec.lo >= 0.0 && spec.hi > 0.0 {
                0.0
            } else {
                50.0
            };
            pos.round().clamp(0.0, 100.0) as u8
        }
    };
    let has_axis = spec.axis_position == CfBarAxis::Midpoint
        || (spec.axis_position == CfBarAxis::Automatic && axis_pct > 0 && axis_pct < 100);

    let emit = |pct_float: f64, pos_side: bool| -> Option<BarKind> {
        let pct = pct_float.round().clamp(-100.0, 100.0) as i8;
        if pct == 0 && !has_axis {
            return None;
        }
        Some(BarKind {
            color: if pos_side {
                spec.positive
            } else {
                spec.negative
            },
            pct,
            start: axis_pct,
            gradient: spec.gradient,
            border: spec.border,
            border_color: if pos_side {
                spec.border_positive
            } else {
                spec.border_negative
            },
            direction: spec.direction,
            axis_position: spec.axis_position,
            axis_color: spec.axis_color,
        })
    };

    if val == 0.0 {
        return has_axis.then_some(BarKind {
            color: spec.positive,
            pct: 0,
            start: axis_pct,
            gradient: spec.gradient,
            border: spec.border,
            border_color: spec.border_positive,
            direction: spec.direction,
            axis_position: spec.axis_position,
            axis_color: spec.axis_color,
        });
    }

    if spec.axis_position == CfBarAxis::None {
        if spec.lo < 0.0 && spec.hi > 0.0 {
            let max_abs = spec.hi.abs().max(spec.lo.abs());
            return if val > 0.0 {
                emit(((val / max_abs).min(1.0) * 100.0).clamp(0.0, 100.0), true)
            } else {
                emit(
                    -((val.abs() / max_abs).min(1.0) * 100.0).clamp(0.0, 100.0),
                    false,
                )
            };
        }
        return if spec.lo < 0.0 && spec.hi <= 0.0 {
            emit(
                -(((spec.hi - val) / (spec.hi - spec.lo) * 100.0).clamp(0.0, 100.0)),
                false,
            )
        } else if spec.lo >= 0.0 && spec.hi > 0.0 {
            emit(
                ((1.0 - (spec.hi - val) / (spec.hi - spec.lo)) * 100.0).clamp(0.0, 100.0),
                true,
            )
        } else {
            None
        };
    }

    if spec.lo < 0.0 && spec.hi <= 0.0 {
        emit(
            -(((spec.hi - val) / (spec.hi - spec.lo) * 100.0).clamp(0.0, 100.0)),
            false,
        )
    } else if spec.lo < 0.0 && spec.hi > 0.0 {
        if val > 0.0 {
            emit(((val / spec.hi).min(1.0) * 100.0).clamp(0.0, 100.0), true)
        } else {
            emit(
                -(((val / spec.lo).min(1.0) * 100.0).clamp(0.0, 100.0)),
                false,
            )
        }
    } else if spec.lo >= 0.0 && spec.hi > 0.0 {
        emit(
            ((1.0 - (spec.hi - val) / (spec.hi - spec.lo)) * 100.0).clamp(0.0, 100.0),
            true,
        )
    } else {
        None
    }
}

#[cfg(test)]
mod databar_tests {
    use super::*;
    use crate::sheet_engine::workbook::WorkbookEngine;
    use crate::{CellBox, CfStyle};

    fn eval_sheet_bar(
        values: &[&str],
        direction: CfBarDirection,
        border: bool,
        axis_position: CfBarAxis,
    ) -> std::collections::HashMap<String, CellVisual> {
        let mut wb = WorkbookEngine::new();
        wb.add_sheet("S");
        for (i, raw) in values.iter().enumerate() {
            let cell_ref = format!("A{}", i + 1);
            let _ = wb.set_cell("S", &cell_ref, *raw);
        }
        let rules = SheetRules {
            cf: vec![CfRule {
                ranges: vec![CellBox {
                    row0: 0,
                    col0: 0,
                    row1: values.len().saturating_sub(1) as u32,
                    col1: 0,
                }],
                priority: 1,
                stop_if_true: false,
                kind: CfKind::DataBar {
                    min: CfValue::new(ValueKind::Min, ""),
                    max: CfValue::new(ValueKind::Max, ""),
                    positive: 0x63_8E_C6,
                    negative: 0xFF_00_00,
                    gradient: true,
                    show_value: true,
                    direction,
                    border,
                    border_positive: 0x11_22_33,
                    border_negative: 0x99_00_00,
                    axis_position,
                    axis_color: 0x44_55_66,
                },
                style: CfStyle::default(),
            }],
            ..SheetRules::default()
        };
        let mut rt = RuleRuntime::new(rules);
        let (visuals, complete) = rt.evaluate_all(&wb, "S", None);
        assert!(complete);
        visuals
            .into_iter()
            .map(|v| (format!("A{}", v.coord.row() + 1), v))
            .collect()
    }

    #[test]
    fn midpoint_axis_places_axis_at_half_even_for_all_positive_and_zero() {
        let map = eval_sheet_bar(
            &["0", "5", "10"],
            CfBarDirection::RightToLeft,
            true,
            CfBarAxis::Midpoint,
        );
        let zero = map["A1"].bar.unwrap();
        assert_eq!(
            (zero.pct, zero.start, zero.axis_position),
            (0, 50, CfBarAxis::Midpoint)
        );
        let mid = map["A2"].bar.unwrap();
        assert_eq!(mid.pct, 50);
        assert_eq!(mid.start, 50);
        assert_eq!(mid.direction, CfBarDirection::RightToLeft);
        assert!(mid.border);
        assert_eq!(mid.border_color, 0x11_22_33);
        assert_eq!(mid.axis_color, 0x44_55_66);
        assert_eq!(map["A3"].bar.unwrap().pct, 100);
    }

    #[test]
    fn midpoint_axis_scales_mixed_signs_rtl_and_keeps_zero_axis() {
        let map = eval_sheet_bar(
            &["-10", "0", "10"],
            CfBarDirection::RightToLeft,
            true,
            CfBarAxis::Midpoint,
        );
        let neg = map["A1"].bar.unwrap();
        assert_eq!(
            (neg.pct, neg.start, neg.color, neg.border_color),
            (-100, 50, 0xFF_00_00, 0x99_00_00)
        );
        let zero = map["A2"].bar.unwrap();
        assert_eq!((zero.pct, zero.start, zero.axis_color), (0, 50, 0x44_55_66));
        let pos = map["A3"].bar.unwrap();
        assert_eq!(
            (pos.pct, pos.start, pos.color, pos.border_color),
            (100, 50, 0x63_8E_C6, 0x11_22_33)
        );
    }

    #[test]
    fn none_axis_scales_mixed_signs_from_zero_edge_with_sign_colors() {
        let map = eval_sheet_bar(
            &["-10", "0", "5", "10"],
            CfBarDirection::LeftToRight,
            true,
            CfBarAxis::None,
        );
        assert!(!map.contains_key("A2"), "zero with axis=none emits no bar");
        let neg = map["A1"].bar.unwrap();
        assert_eq!(
            (
                neg.pct,
                neg.start,
                neg.color,
                neg.border_color,
                neg.axis_position
            ),
            (-100, 0, 0xFF_00_00, 0x99_00_00, CfBarAxis::None)
        );
        let pos = map["A3"].bar.unwrap();
        assert_eq!(
            (
                pos.pct,
                pos.start,
                pos.color,
                pos.border_color,
                pos.direction
            ),
            (50, 0, 0x63_8E_C6, 0x11_22_33, CfBarDirection::LeftToRight)
        );
    }

    #[test]
    fn automatic_mixed_signs_keeps_interior_axis_on_zero_value() {
        let map = eval_sheet_bar(
            &["-10", "0", "10"],
            CfBarDirection::Context,
            false,
            CfBarAxis::Automatic,
        );
        let zero = map["A2"].bar.unwrap();
        assert_eq!(zero.pct, 0);
        assert_eq!(zero.start, 50);
        assert_eq!(zero.axis_position, CfBarAxis::Automatic);
    }

    #[test]
    fn pack_round_trips_extended_bar_direction_border_and_axis() {
        let visuals = vec![CellVisual {
            coord: PackedCellCoordinate::new(3, 5).unwrap(),
            bg: Some(0xEE_EE_EE),
            fg: None,
            flags: 1,
            bar: Some(BarKind {
                pct: -42,
                start: 50,
                color: 0xFF_00_00,
                gradient: false,
                direction: CfBarDirection::RightToLeft,
                border: true,
                border_color: 0x99_00_00,
                axis_position: CfBarAxis::Midpoint,
                axis_color: 0x44_55_66,
            }),
            icon: Some(Icon { set: 2, index: 1 }),
            hide_value: true,
            border: CellBorders::NONE,
        }];
        let packed = encode_visuals(&visuals);
        let back = decode_visuals(&packed);
        assert_eq!(back, visuals);
    }

    #[test]
    fn evaluate_delta_cell_local_rules_visit_only_touched_cells() {
        let mut wb = WorkbookEngine::new();
        wb.add_sheet("S");
        for r in 0..1_000u32 {
            let _ = wb.set_cell("S", &format!("A{}", r + 1), format!("{}", r + 1));
        }
        let rules = SheetRules {
            cf: vec![CfRule {
                ranges: vec![CellBox {
                    row0: 0,
                    col0: 0,
                    row1: 999,
                    col1: 0,
                }],
                priority: 1,
                stop_if_true: false,
                kind: CfKind::CellIs {
                    cmp: Cmp::Greater,
                    a: "500".to_string(),
                    b: String::new(),
                },
                style: CfStyle {
                    bg: Some(0xFF_00_00),
                    ..CfStyle::default()
                },
            }],
            ..SheetRules::default()
        };
        let mut rt = RuleRuntime::new(rules);
        let (init, ok) = rt.evaluate_all(&wb, "S", None);
        assert!(ok);
        assert_eq!(init.len(), 500);
        assert_eq!(rt.last_eval_cell_visits(), 1_000);

        let coord = PackedCellCoordinate::new(9, 0).unwrap();
        let _ = wb.set_cell("S", "A10", "999");
        let (delta, ok) = rt.evaluate_delta(&wb, "S", &[coord], true, None);
        assert!(ok);
        assert_eq!(delta.len(), 1);
        assert_eq!(delta[0].coord, coord);
        assert_eq!(delta[0].bg, Some(0xFF_00_00));
        assert!(
            rt.last_eval_cell_visits() <= 2,
            "expected O(changed) visits, got {}",
            rt.last_eval_cell_visits()
        );
    }

    #[test]
    fn evaluate_delta_range_stats_cache_skips_range_rescan_when_bounds_hold() {
        let mut wb = WorkbookEngine::new();
        wb.add_sheet("S");
        for r in 0..500u32 {
            let _ = wb.set_cell("S", &format!("A{}", r + 1), format!("{}", r * 2));
        }
        let rules = SheetRules {
            cf: vec![CfRule {
                ranges: vec![CellBox {
                    row0: 0,
                    col0: 0,
                    row1: 499,
                    col1: 0,
                }],
                priority: 1,
                stop_if_true: false,
                kind: CfKind::DataBar {
                    min: CfValue::new(ValueKind::Min, ""),
                    max: CfValue::new(ValueKind::Max, ""),
                    positive: 0x63_8E_C6,
                    negative: 0xFF_00_00,
                    gradient: false,
                    show_value: true,
                    direction: CfBarDirection::LeftToRight,
                    border: false,
                    border_positive: 0x63_8E_C6,
                    border_negative: 0xFF_00_00,
                    axis_position: CfBarAxis::Automatic,
                    axis_color: DEFAULT_BAR_AXIS_COLOR,
                },
                style: CfStyle::default(),
            }],
            ..SheetRules::default()
        };
        let mut rt = RuleRuntime::new(rules.clone());
        let (_, ok) = rt.evaluate_all(&wb, "S", None);
        assert!(ok);

        // Edit interior value inside [0, 998] -> min/max unchanged -> O(1) cell visit!
        let c10 = PackedCellCoordinate::new(9, 0).unwrap();
        let _ = wb.set_cell("S", "A10", "500");
        let (delta, ok) = rt.evaluate_delta(&wb, "S", &[c10], true, None);
        assert!(ok);
        assert_eq!(delta.len(), 1);
        assert_eq!(delta[0].coord, c10);
        assert!(
            rt.last_eval_cell_visits() <= 2,
            "expected O(1) visit when min/max unchanged, got {}",
            rt.last_eval_cell_visits()
        );

        // Edit crossing max -> rescans range and matches fresh evaluate_all exactly!
        let _ = wb.set_cell("S", "A10", "2000");
        let (delta2, ok2) = rt.evaluate_delta(&wb, "S", &[c10], true, None);
        assert!(ok2);
        assert!(!delta2.is_empty());
        let mut fresh = RuleRuntime::new(rules);
        let (_, ok_fresh) = fresh.evaluate_all(&wb, "S", None);
        assert!(ok_fresh);
        assert_eq!(rt.current_visuals(), fresh.current_visuals());
    }

    #[test]
    fn evaluate_delta_average_and_duplicates_match_fresh_full_eval() {
        let mut wb = WorkbookEngine::new();
        wb.add_sheet("S");
        for r in 0..400u32 {
            let _ = wb.set_cell("S", &format!("A{}", r + 1), format!("{}", (r % 50) + 1));
            let _ = wb.set_cell("S", &format!("B{}", r + 1), format!("item-{}", r % 100));
        }
        let rules = SheetRules {
            cf: vec![
                CfRule {
                    ranges: vec![CellBox {
                        row0: 0,
                        col0: 0,
                        row1: 399,
                        col1: 0,
                    }],
                    priority: 1,
                    stop_if_true: false,
                    kind: CfKind::Average {
                        above: true,
                        equal: false,
                        std_dev: 1,
                    },
                    style: CfStyle {
                        bg: Some(0x11_22_33),
                        ..CfStyle::default()
                    },
                },
                CfRule {
                    ranges: vec![CellBox {
                        row0: 0,
                        col0: 1,
                        row1: 399,
                        col1: 1,
                    }],
                    priority: 2,
                    stop_if_true: false,
                    kind: CfKind::Duplicates { unique: false },
                    style: CfStyle {
                        fg: Some(0xAA_00_00),
                        ..CfStyle::default()
                    },
                },
            ],
            ..SheetRules::default()
        };
        let mut rt = RuleRuntime::new(rules.clone());
        let (_, ok) = rt.evaluate_all(&wb, "S", None);
        assert!(ok);

        // Change B1 from "item-0" (count 4 -> 3) to "unique-brand-new" (count 0 -> 1):
        // neither crosses 1<->2 for other cells, so only B1 needs re-evaluation!
        let b1 = PackedCellCoordinate::new(0, 1).unwrap();
        let _ = wb.set_cell("S", "B1", "unique-brand-new");
        let (delta, ok) = rt.evaluate_delta(&wb, "S", &[b1], true, None);
        assert!(ok);
        assert_eq!(delta.len(), 1);
        assert_eq!(delta[0].coord, b1);
        assert!(delta[0].is_none());
        assert!(
            rt.last_eval_cell_visits() <= 2,
            "expected O(1) visits for non-boundary duplicate edit, got {}",
            rt.last_eval_cell_visits()
        );

        // Now change A1 to 1000 (shifts mean & std_dev) and verify exact parity with fresh eval
        let a1 = PackedCellCoordinate::new(0, 0).unwrap();
        let _ = wb.set_cell("S", "A1", "1000");
        let (_, ok) = rt.evaluate_delta(&wb, "S", &[a1], true, None);
        assert!(ok);
        let mut fresh = RuleRuntime::new(rules);
        let (_, ok_fresh) = fresh.evaluate_all(&wb, "S", None);
        assert!(ok_fresh);
        assert_eq!(rt.current_visuals(), fresh.current_visuals());
    }

    #[test]
    fn evaluate_delta_top_n_and_cache_budget_fail_closed() {
        let mut wb = WorkbookEngine::new();
        wb.add_sheet("S");
        for r in 0..200u32 {
            let _ = wb.set_cell("S", &format!("A{}", r + 1), format!("{}", r + 1));
        }
        let rules = SheetRules {
            cf: vec![CfRule {
                ranges: vec![CellBox {
                    row0: 0,
                    col0: 0,
                    row1: 199,
                    col1: 0,
                }],
                priority: 1,
                stop_if_true: false,
                kind: CfKind::Top {
                    n: 10,
                    percent: false,
                    bottom: false,
                },
                style: CfStyle {
                    bg: Some(0x22_AA_22),
                    ..CfStyle::default()
                },
            }],
            ..SheetRules::default()
        };
        let mut rt = RuleRuntime::new(rules.clone());
        let (_, ok) = rt.evaluate_all(&wb, "S", None);
        assert!(ok);

        // Edit A5 (value 5 -> 50, still well below top-10 cutoff 191): O(1) cell visit!
        let a5 = PackedCellCoordinate::new(4, 0).unwrap();
        let _ = wb.set_cell("S", "A5", "50");
        let (delta, ok) = rt.evaluate_delta(&wb, "S", &[a5], true, None);
        assert!(ok);
        assert!(delta.is_empty());
        assert!(
            rt.last_eval_cell_visits() <= 2,
            "expected O(1) visit when Top-N cutoff unchanged, got {}",
            rt.last_eval_cell_visits()
        );

        // Edit A5 -> 500 (crosses cutoff 191 -> 192): rescans range and matches fresh eval!
        let _ = wb.set_cell("S", "A5", "500");
        let (_, ok) = rt.evaluate_delta(&wb, "S", &[a5], true, None);
        assert!(ok);
        let mut fresh = RuleRuntime::new(rules);
        let (_, ok_fresh) = fresh.evaluate_all(&wb, "S", None);
        assert!(ok_fresh);
        assert_eq!(rt.current_visuals(), fresh.current_visuals());

        // Cache budget exhaustion (> MAX_STATS_CACHE_ENTRIES distinct ranges) falls back cleanly
        let mut many_cf = Vec::new();
        for idx in 0..(MAX_STATS_CACHE_ENTRIES + 4) {
            let r = idx as u32;
            many_cf.push(CfRule {
                ranges: vec![CellBox {
                    row0: r,
                    col0: 0,
                    row1: r + 1,
                    col1: 0,
                }],
                priority: (idx + 1) as u32,
                stop_if_true: false,
                kind: CfKind::Average {
                    above: true,
                    equal: false,
                    std_dev: 0,
                },
                style: CfStyle {
                    bg: Some(0x10_20_30),
                    ..CfStyle::default()
                },
            });
        }
        let mut bounded_rt = RuleRuntime::new(SheetRules {
            cf: many_cf.clone(),
            ..SheetRules::default()
        });
        let (_, ok_b) = bounded_rt.evaluate_all(&wb, "S", None);
        assert!(ok_b);
        assert!(bounded_rt.stats_cache.entries.len() <= MAX_STATS_CACHE_ENTRIES);
        let (_, ok_d) = bounded_rt.evaluate_delta(&wb, "S", &[a5], true, None);
        assert!(ok_d);
        let mut fresh_many = RuleRuntime::new(SheetRules {
            cf: many_cf,
            ..SheetRules::default()
        });
        let (_, ok_fm) = fresh_many.evaluate_all(&wb, "S", None);
        assert!(ok_fm);
        assert_eq!(bounded_rt.current_visuals(), fresh_many.current_visuals());
    }

    #[test]
    fn evaluate_delta_invalidates_on_partial_timeout_or_max_hits_and_recovers() {
        let mut wb = WorkbookEngine::new();
        for r in 0..40u32 {
            let _ = wb.set_cell("S", &format!("A{}", r + 1), format!("{}", r + 1));
        }
        let rules = SheetRules {
            cf: vec![CfRule {
                ranges: vec![CellBox {
                    row0: 0,
                    col0: 0,
                    row1: 39,
                    col1: 0,
                }],
                priority: 1,
                stop_if_true: false,
                kind: CfKind::Top {
                    n: 10,
                    percent: false,
                    bottom: false,
                },
                style: CfStyle {
                    bg: Some(0xAA_BB_CC),
                    ..CfStyle::default()
                },
            }],
            ..SheetRules::default()
        };
        let mut rt = RuleRuntime::new(rules.clone());
        let (_, ok0) = rt.evaluate_all(&wb, "S", None);
        assert!(ok0);
        assert!(rt.initialized);

        // Mutate A1 -> 1000 (shifts Top-10 cutoff) and trigger an immediate deadline expiry.
        let _ = wb.set_cell("S", "A1", "1000");
        let a1 = PackedCellCoordinate::new(0, 0).unwrap();
        let expired = Instant::now().checked_sub(std::time::Duration::from_secs(1));
        let (_, ok_timeout) = rt.evaluate_delta(&wb, "S", &[a1], true, expired);
        assert!(!ok_timeout, "expired deadline must return complete=false");
        assert!(
            !rt.initialized,
            "partial timeout must invalidate incremental state so skipped cells are not left stale"
        );
        assert!(rt.stats_cache.entries.is_empty());

        // Subsequent delta call recovers completely and matches fresh evaluate_all.
        let (_, ok_recover) = rt.evaluate_delta(&wb, "S", &[], false, None);
        assert!(ok_recover);
        assert!(rt.initialized);
        let mut fresh = RuleRuntime::new(rules.clone());
        let (_, ok_fresh) = fresh.evaluate_all(&wb, "S", None);
        assert!(ok_fresh);
        assert_eq!(rt.current_visuals(), fresh.current_visuals());

        // Also test max_hits truncation during evaluate_delta invalidates state cleanly.
        let mut capped_rt = RuleRuntime::new(rules.clone());
        let (_, ok_c0) = capped_rt.evaluate_all(&wb, "S", None);
        assert!(ok_c0);
        capped_rt.max_hits = 10; // already at 10 emitted hits; adding a new match triggers max_hits break.
        let _ = wb.set_cell("S", "A2", "1000");
        let a2 = PackedCellCoordinate::new(1, 0).unwrap();
        let (_, ok_cap) = capped_rt.evaluate_delta(&wb, "S", &[a2], true, None);
        assert!(!ok_cap, "hitting max_hits must return complete=false");
        assert!(!capped_rt.initialized);
        capped_rt.max_hits = 100;
        let (_, ok_cap_recover) = capped_rt.evaluate_delta(&wb, "S", &[], false, None);
        assert!(ok_cap_recover);
        let mut fresh2 = RuleRuntime::new(rules);
        let _ = fresh2.evaluate_all(&wb, "S", None);
        assert_eq!(capped_rt.current_visuals(), fresh2.current_visuals());
    }

    #[test]
    fn batch_delta_defers_sorted_rebuild_and_enforces_max_stats_cache_cells() {
        let mut wb = WorkbookEngine::new();
        for r in 0..200u32 {
            let _ = wb.set_cell("S", &format!("A{}", r + 1), format!("{}", r + 1));
        }
        let rules = SheetRules {
            cf: vec![CfRule {
                ranges: vec![CellBox {
                    row0: 0,
                    col0: 0,
                    row1: 199,
                    col1: 0,
                }],
                priority: 1,
                stop_if_true: false,
                kind: CfKind::Top {
                    n: 20,
                    percent: false,
                    bottom: false,
                },
                style: CfStyle {
                    bg: Some(0x11_22_33),
                    ..CfStyle::default()
                },
            }],
            ..SheetRules::default()
        };
        let mut rt = RuleRuntime::new(rules.clone());
        let (_, ok0) = rt.evaluate_all(&wb, "S", None);
        assert!(ok0);

        // Batch edit 50 cells at once: deferred sort produces exact parity with evaluate_all.
        let mut touched = Vec::with_capacity(50);
        for r in 0..50u32 {
            let _ = wb.set_cell("S", &format!("A{}", r + 1), format!("{}", 1000 + r));
            touched.push(PackedCellCoordinate::new(r, 0).unwrap());
        }
        let (_, ok1) = rt.evaluate_delta(&wb, "S", &touched, true, None);
        assert!(ok1);
        let mut fresh = RuleRuntime::new(rules);
        let _ = fresh.evaluate_all(&wb, "S", None);
        assert_eq!(rt.current_visuals(), fresh.current_visuals());

        // Enforce cell budget eviction cleanly when total_cells exceeds cap.
        let mut cache = RangeStatsCache::default();
        let k1 = vec![CellBox {
            row0: 0,
            col0: 0,
            row1: 9,
            col1: 0,
        }];
        let k2 = vec![CellBox {
            row0: 10,
            col0: 0,
            row1: 29,
            col1: 0,
        }];
        let mut s1 = RangeStats::default();
        for r in 0..10u32 {
            s1.insert_num_initial(PackedCellCoordinate::new(r, 0).unwrap(), f64::from(r));
        }
        let mut s2 = RangeStats::default();
        for r in 10..30u32 {
            s2.insert_num_initial(PackedCellCoordinate::new(r, 0).unwrap(), f64::from(r));
        }
        cache.entries.insert(k1.clone(), s1);
        cache.entries.insert(k2.clone(), s2);
        cache.enforce_cell_budget(15);
        assert!(cache.total_cells <= 15);
        assert!(cache.entries.contains_key(&k1));
        assert!(!cache.entries.contains_key(&k2));
    }

    #[test]
    fn parsed_formula_facade_shifts_validates_and_collects_bounded_refs() {
        assert!(validate_formula_syntax("=SUM(A1:B3)+Other!C4").is_ok());
        assert!(validate_formula_syntax("=SUM(").is_err());

        let parsed = ParsedFormula::parse("=A1+$B$2").expect("valid formula");
        assert_eq!(parsed.shift_relative_refs(2, 1), "=B3+$B$2");

        let (refs, trunc) =
            collect_formula_refs("=SUM(A1:B2)+Sheet2!C3+D4", "Sheet1", 10).expect("refs");
        assert!(!trunc);
        assert_eq!(refs.len(), 3);
        assert_eq!(
            refs[0],
            FormulaRefBox {
                sheet: "Sheet1".to_string(),
                r0: 0,
                c0: 0,
                r1: 1,
                c1: 1,
                cross_sheet: false,
            }
        );
        assert_eq!(
            refs[1],
            FormulaRefBox {
                sheet: "Sheet2".to_string(),
                r0: 2,
                c0: 2,
                r1: 2,
                c1: 2,
                cross_sheet: true,
            }
        );

        let (capped, was_trunc) =
            collect_formula_refs("=A1+B1+C1", "Sheet1", 2).expect("capped refs");
        assert!(was_trunc);
        assert_eq!(capped.len(), 2);
    }
}
