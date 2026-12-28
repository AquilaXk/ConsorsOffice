//! Conditional formatting runtime, packed visuals wire codec, and data validation backed by `xlsx6`.

use std::collections::HashMap;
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

/// Conditional formatting & data validation evaluator bound to one sheet.
pub struct RuleRuntime {
    rules: Vec<CfRule>,
    today: i64,
    emitted: CellMap<CellVisual>,
    pub validations: Vec<DataValidation>,
    max_hits: usize,
}

impl RuleRuntime {
    pub fn new(rules: SheetRules) -> Self {
        Self::with_max_hits(rules, MAX_RULE_HITS)
    }

    pub fn with_max_hits(rules: SheetRules, max_hits: usize) -> Self {
        let today = rules.today.unwrap_or_else(super::filter::utc_today);
        let mut cf = rules.cf;
        cf.sort_by_key(|r| r.priority);
        Self {
            rules: cf,
            today,
            emitted: CellMap::default(),
            validations: rules.dv,
            max_hits,
        }
    }

    pub fn heap_bytes(&self) -> usize {
        self.emitted.len() * std::mem::size_of::<CellVisual>()
            + self.rules.len() * 128
            + self.validations.len() * 128
    }

    pub fn evaluate_all(
        &mut self,
        wb: &WorkbookEngine,
        sheet: &str,
        deadline: Option<Instant>,
    ) -> (Vec<CellVisual>, bool) {
        let mut next_map: CellMap<CellVisual> = CellMap::default();
        let mut stopped: std::collections::HashSet<PackedCellCoordinate> =
            std::collections::HashSet::new();
        let mut complete = true;

        let populated = wb.sheet_populated_coords(sheet);
        for rule in &self.rules {
            if deadline.is_some_and(|d| Instant::now() >= d) {
                complete = false;
                break;
            }
            let candidates = collect_rule_coords(rule, &populated);
            let nums: Vec<(PackedCellCoordinate, f64)> = candidates
                .iter()
                .filter_map(|&c| {
                    let v = wb.eval_cell_coord(sheet, c.row(), c.col());
                    v.as_number().map(|n| (c, n))
                })
                .collect();
            let mut vals_only: Vec<f64> = nums.iter().map(|&(_, n)| n).collect();
            vals_only.sort_by(f64::total_cmp);

            for &coord in &candidates {
                if stopped.contains(&coord) {
                    continue;
                }
                if next_map.len() >= self.max_hits {
                    complete = false;
                    break;
                }
                let val = wb.eval_cell_coord(sheet, coord.row(), coord.col());
                let entry = next_map
                    .entry(coord)
                    .or_insert_with(|| CellVisual::blank(coord));
                let matched =
                    apply_rule_to_cell(wb, sheet, rule, coord, &val, &vals_only, self.today, entry);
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
    for &c in populated {
        if rule.ranges.iter().any(|b| b.contains(c.row(), c.col())) {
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
                            if !out.contains(&coord) {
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

fn resolve_threshold(v: &CfValue, sorted: &[f64], wb: &WorkbookEngine, sheet: &str) -> Option<f64> {
    if sorted.is_empty()
        && matches!(
            v.kind,
            ValueKind::Min | ValueKind::Max | ValueKind::Percent | ValueKind::Percentile
        )
    {
        return None;
    }
    match v.kind {
        ValueKind::Min => sorted.first().copied(),
        ValueKind::Max => sorted.last().copied(),
        ValueKind::Num => numeric_cell_value(&v.text),
        ValueKind::Formula => eval_bound(wb, sheet, &v.text),
        ValueKind::Percent => {
            let p = numeric_cell_value(&v.text)?;
            let lo = *sorted.first()?;
            let hi = *sorted.last()?;
            Some(lo + (hi - lo) * (p / 100.0))
        }
        ValueKind::Percentile => {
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
    reason = "rule evaluation combines workbook, rule, value, range stats, and visual sink"
)]
fn apply_rule_to_cell(
    wb: &WorkbookEngine,
    sheet: &str,
    rule: &CfRule,
    coord: PackedCellCoordinate,
    val: &EvaluatedCellValue,
    sorted_nums: &[f64],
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

    match &rule.kind {
        CfKind::CellIs { cmp, a, b } => {
            if let Some(v) = val.as_number() {
                let va = eval_bound(wb, sheet, a).unwrap_or(f64::NAN);
                let vb = eval_bound(wb, sheet, b).unwrap_or(va);
                if va.is_finite() && compare_cmp(*cmp, v, va, vb) {
                    apply_style(vis);
                    return true;
                }
            } else {
                let cell_s = val.to_display_string();
                let eval_str = |op: &str| -> String {
                    let t = op.trim();
                    if t.len() >= 2 && t.starts_with('"') && t.ends_with('"') {
                        return t[1..t.len() - 1].replace("\"\"", "\"");
                    }
                    if t.starts_with('=') {
                        wb.evaluate_formula_at(sheet, t, coord).to_display_string()
                    } else {
                        t.to_string()
                    }
                };
                let sa = eval_str(a);
                let sb = eval_str(b);
                let c_lo = cell_s.to_lowercase();
                let a_lo = sa.to_lowercase();
                let b_lo = sb.to_lowercase();
                let hit = match cmp {
                    Cmp::Equal => c_lo == a_lo,
                    Cmp::NotEqual => c_lo != a_lo,
                    Cmp::Greater => c_lo > a_lo,
                    Cmp::GreaterEqual => c_lo >= a_lo,
                    Cmp::Less => c_lo < a_lo,
                    Cmp::LessEqual => c_lo <= a_lo,
                    Cmp::Between => {
                        let lo = a_lo.as_str().min(b_lo.as_str());
                        let hi = a_lo.as_str().max(b_lo.as_str());
                        c_lo.as_str() >= lo && c_lo.as_str() <= hi
                    }
                    Cmp::NotBetween => {
                        let lo = a_lo.as_str().min(b_lo.as_str());
                        let hi = a_lo.as_str().max(b_lo.as_str());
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
        CfKind::Text { op, text } => {
            let s = val.to_display_string().to_lowercase();
            let q = text.to_lowercase();
            let m = match op {
                TextOp::Contains => s.contains(&q),
                TextOp::NotContains => !s.contains(&q),
                TextOp::Begins => s.starts_with(&q),
                TextOp::Ends => s.ends_with(&q),
            };
            if m {
                apply_style(vis);
            }
            m
        }
        CfKind::Blanks { not } => {
            let is_blank = matches!(val, EvaluatedCellValue::Empty)
                || matches!(val, EvaluatedCellValue::Text(s) if s.trim().is_empty());
            let m = if *not { !is_blank } else { is_blank };
            if m {
                apply_style(vis);
            }
            m
        }
        CfKind::Errors { not } => {
            let is_err = matches!(val, EvaluatedCellValue::Error(_));
            let m = if *not { !is_err } else { is_err };
            if m {
                apply_style(vis);
            }
            m
        }
        CfKind::Top { n, percent, bottom } => {
            let Some(v) = val.as_number() else {
                return false;
            };
            if sorted_nums.is_empty() {
                return false;
            }
            let k = if *percent {
                ((sorted_nums.len() as f64) * (*n as f64) / 100.0).floor() as usize
            } else {
                *n as usize
            }
            .clamp(1, sorted_nums.len());
            let hit = if *bottom {
                v <= sorted_nums[k - 1]
            } else {
                v >= sorted_nums[sorted_nums.len() - k]
            };
            if hit {
                apply_style(vis);
            }
            hit
        }
        CfKind::Average {
            above,
            equal,
            std_dev,
        } => {
            let Some(v) = val.as_number() else {
                return false;
            };
            if sorted_nums.is_empty() {
                return false;
            }
            let mean = sorted_nums.iter().sum::<f64>() / sorted_nums.len() as f64;
            let sd = if *std_dev > 0 && sorted_nums.len() > 1 {
                let var = sorted_nums.iter().map(|x| (x - mean).powi(2)).sum::<f64>()
                    / (sorted_nums.len() - 1) as f64;
                var.sqrt() * f64::from(*std_dev)
            } else {
                0.0
            };
            let target = if *above { mean + sd } else { mean - sd };
            let hit = if *above {
                if *equal {
                    v >= target
                } else {
                    v > target
                }
            } else if *equal {
                v <= target
            } else {
                v < target
            };
            if hit {
                apply_style(vis);
            }
            hit
        }
        CfKind::Duplicates { unique } => {
            let key = val.to_display_string().to_lowercase();
            if key.is_empty() {
                return false;
            }
            let count = wb
                .sheet_populated_coords(sheet)
                .into_iter()
                .filter(|c| rule.ranges.iter().any(|b| b.contains(c.row(), c.col())))
                .filter(|c| {
                    wb.eval_cell_coord(sheet, c.row(), c.col())
                        .to_display_string()
                        .to_lowercase()
                        == key
                })
                .count();
            let hit = if *unique { count == 1 } else { count > 1 };
            if hit {
                apply_style(vis);
            }
            hit
        }
        CfKind::TimePeriod(period) => {
            let Some(serial) = val.as_number() else {
                return false;
            };
            let day = serial.floor() as i64;
            let sys = if super::in_date_1904() {
                DateSystem::Excel1904
            } else {
                DateSystem::Excel1900
            };
            let Ok((y, m, _)) = serial_to_ymd_with_system(serial, sys) else {
                return false;
            };
            let Ok((ty, tm, _)) = serial_to_ymd_with_system(today as f64, sys) else {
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
                TimePeriod::ThisWeek => {
                    let dow = (today + 6).rem_euclid(7);
                    day >= today - dow && day < today - dow + 7
                }
                TimePeriod::LastWeek => {
                    let dow = (today + 6).rem_euclid(7);
                    day >= today - dow - 7 && day < today - dow
                }
                TimePeriod::NextWeek => {
                    let dow = (today + 6).rem_euclid(7);
                    day >= today - dow + 7 && day < today - dow + 14
                }
            };
            if hit {
                apply_style(vis);
            }
            hit
        }
        CfKind::Expression(expr) => {
            let f = if expr.trim().starts_with('=') {
                expr.trim().to_string()
            } else {
                format!("={}", expr.trim())
            };
            let shifted = if let Some(origin) = rule.ranges.first() {
                let dr = i64::from(coord.row()) - i64::from(origin.row0);
                let dc = i64::from(coord.col()) - i64::from(origin.col0);
                if dr != 0 || dc != 0 {
                    shift_relative_formula_refs(&f, dr, dc)
                } else {
                    f
                }
            } else {
                f
            };
            let hit = truthy_eval(&wb.evaluate_formula_at(sheet, &shifted, coord));
            if hit {
                apply_style(vis);
            }
            hit
        }
        CfKind::ColorScale(stops) => {
            let Some(v) = val.as_number() else {
                return false;
            };
            let resolved: Vec<(f64, u32)> = stops
                .iter()
                .filter_map(|(s, c)| resolve_threshold(s, sorted_nums, wb, sheet).map(|t| (t, *c)))
                .collect();
            if resolved.len() < 2 {
                return false;
            }
            let last = resolved.len() - 1;
            let color = if v <= resolved[0].0 {
                resolved[0].1
            } else if v >= resolved[last].0 {
                resolved[last].1
            } else if resolved.len() == 3 && v >= resolved[1].0 {
                let span = (resolved[2].0 - resolved[1].0).max(1e-12);
                blend_rgb(resolved[1].1, resolved[2].1, (v - resolved[1].0) / span)
            } else {
                let span = (resolved[1].0 - resolved[0].0).max(1e-12);
                blend_rgb(resolved[0].1, resolved[1].1, (v - resolved[0].0) / span)
            };
            vis.bg = Some(color);
            true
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
            let Some(v) = val.as_number() else {
                return false;
            };
            let Some(a) = resolve_threshold(min, sorted_nums, wb, sheet) else {
                return false;
            };
            let Some(b) = resolve_threshold(max, sorted_nums, wb, sheet) else {
                return false;
            };
            let (lo, hi) = (a.min(b), a.max(b));
            let spec = DataBarEval {
                lo,
                hi,
                positive: *positive,
                negative: *negative,
                gradient: *gradient,
                border: *border,
                border_positive: *border_positive,
                border_negative: *border_negative,
                direction: *direction,
                axis_position: *axis_position,
                axis_color: *axis_color,
            };
            let bar = eval_data_bar(&spec, v);
            if let Some(b) = bar {
                vis.bar = Some(b);
            }
            if !*show_value && (vis.bar.is_some() || (v >= lo && lo < hi)) {
                vis.hide_value = true;
            }
            vis.bar.is_some() || vis.hide_value
        }
        CfKind::IconSet {
            set,
            thresholds,
            reverse,
            show_value,
        } => {
            let Some(v) = val.as_number() else {
                return false;
            };
            if thresholds.is_empty() {
                return false;
            }
            let mut idx = 0usize;
            for t in thresholds.iter().skip(1) {
                if let Some(th) = resolve_threshold(t, sorted_nums, wb, sheet) {
                    if (t.gte && v >= th) || (!t.gte && v > th) {
                        idx += 1;
                    }
                }
            }
            let max_idx = thresholds.len().saturating_sub(1);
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

fn shift_relative_formula_refs(formula: &str, d_row: i64, d_col: i64) -> String {
    let Ok(parsed) = xlsx6::formula::parse_formula(formula) else {
        return formula.to_string();
    };
    let shifted = shift_expr_rel(&parsed, d_row, d_col);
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
}
