//! Table reader backed by `pgx2` wire/table/stroke primitives (`pgx2-wire`, `pgx2-table`,
//! `pgx2-model`): decodes BNC v5/v6 and `pgx2` extended cells, multi-tile storage, `6007` and
//! field-47 merge formulas, `6006` column widths, `6004` cell fills & borders, `6305`/`6306`
//! RLE stroke sidecars, rich-cell hyperlinks/images, Korean duration/thousands formatting, and
//! PD-262 / PD-355 Fail-Closed budgets.

use std::collections::{BTreeMap, BTreeSet};

use pgx2_model::{
    decode_tsd_stroke_archive, MSG_STORAGE, MSG_TABLE_INFO, MSG_TABLE_MODEL, MSG_TABLE_RICH_PAYLOAD,
};
use pgx2_table::{BncV5Cursor, BorderLineStyle, BorderStroke, Decimal128Payload};
use pgx2_wire::{decode_zigzag_i64, ArchiveObject, ObjectId, RawMessage};

use crate::decode_budget::DecodeBudget;
use crate::rich_table::safe_cell_link_url;
use crate::rich_table_style::{
    CellFill, TableBorderEdge, TableBorderKind, TableCellBorders, TableCellStyleEntry,
    MAX_STYLED_TABLE_CELLS,
};
use crate::{CellMerge, ConsorsOfficeError, TableCellLink};

use super::read_media::{
    image_equation_text, is_image_equation, standalone_equation_text, PageImages,
};
use super::read_style::decode_tsp_color_rgb;
use super::wire_ext::{
    decode_ref_bytes, msg_f32_any, msg_opt_string, msg_ref, msg_sub, msg_subs, msg_text, AttrTable,
    ObjectIndex,
};

const MAX_TABLES: usize = 2_000;
pub(crate) const MAX_TABLE_ROWS: usize = 10_000;
pub(crate) const MAX_TABLE_COLS: usize = 256;
pub(crate) const MAX_TABLE_CELLS: usize = 2_000_000;
const MAX_TOTAL_CELLS: usize = 4_000_000;
const MAX_TOTAL_STYLED_CELLS: usize = 2_000_000;
const MAX_TILE_CELLS_PER_TABLE: usize = 2_000_000;
const MAX_HEADER_BUCKET_ENTRIES: usize = 4_096;
const MAX_STROKE_LAYERS_PER_TABLE: usize = 20_514;
const MAX_STROKE_RUNS_PER_LAYER: usize = 250_000;
const MAX_STROKE_RUNS_PER_DOC: usize = 2_000_000;
const MAX_STROKE_EXPANDED_CELLS_PER_TABLE: usize = 2_000_000;
const MAX_STROKE_EXPANDED_CELLS_PER_DOC: usize = 8_000_000;
const MAX_MERGES_PER_TABLE: usize = 4_096;
const MAX_CELL_LINK_ENTRIES: usize = 50_000;
const MAX_COL_WIDTH_TWIPS: u32 = 28_800;
const TWIPS_PER_POINT: f32 = 20.0;
const CELL_TEXT_OVERHEAD: usize = 16;

const MSG_HEADER_BUCKET: u32 = 6006;
const MSG_MERGE_MAP: u32 = 6007;
const MSG_CELL_STYLE: u32 = 6004;
const MSG_STROKE_SIDECAR: u32 = 6305;
const MSG_STROKE_LAYER: u32 = 6306;
const MSG_ATTACHMENT: u32 = 2003;
const MSG_EQUATION: u32 = 2015;
const MSG_IMAGE: u32 = 3005;
const MSG_HYPERLINK: u32 = 2032;

const CELL_TYPE_EMPTY: u8 = 0;
const CELL_TYPE_NUMBER: u8 = 2;
const CELL_TYPE_STRING: u8 = 3;
const CELL_TYPE_DATE: u8 = 5;
const CELL_TYPE_BOOL: u8 = 6;
const CELL_TYPE_DURATION: u8 = 7;
const CELL_TYPE_ERROR: u8 = 8;
const CELL_TYPE_RICH_TEXT: u8 = 9;
const CELL_TYPE_CURRENCY: u8 = 10;

/// Cumulative table budget shared across one document.
#[derive(Debug, Default)]
pub(crate) struct TableBudget {
    tables: usize,
    total_cells: usize,
    total_styled_cells: usize,
    total_stroke_runs: usize,
    total_stroke_expanded_cells: usize,
}

impl TableBudget {
    pub(crate) fn charge_table(&mut self) -> Result<(), ConsorsOfficeError> {
        self.tables = self.tables.saturating_add(1);
        if self.tables > MAX_TABLES {
            return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                "Pages 표 수 한도 초과".to_string(),
            ));
        }
        Ok(())
    }

    pub(crate) fn charge_cells(&mut self, cells: usize) -> Result<(), ConsorsOfficeError> {
        self.total_cells = self
            .total_cells
            .checked_add(cells)
            .filter(|t| *t <= MAX_TOTAL_CELLS)
            .ok_or_else(|| {
                ConsorsOfficeError::ResourceBudgetExceeded("Pages 표 셀 총수 한도 초과".to_string())
            })?;
        Ok(())
    }

    fn charge_styled_cells(&mut self, cells: usize) -> Result<(), ConsorsOfficeError> {
        self.total_styled_cells = self
            .total_styled_cells
            .checked_add(cells)
            .filter(|t| *t <= MAX_TOTAL_STYLED_CELLS)
            .ok_or_else(|| {
                ConsorsOfficeError::ResourceBudgetExceeded(
                    "Pages 표 셀 스타일 총수 한도 초과".to_string(),
                )
            })?;
        Ok(())
    }

    fn charge_stroke_runs(&mut self, runs: usize) -> Result<(), ConsorsOfficeError> {
        self.total_stroke_runs = self
            .total_stroke_runs
            .checked_add(runs)
            .filter(|t| *t <= MAX_STROKE_RUNS_PER_DOC)
            .ok_or_else(|| {
                ConsorsOfficeError::ResourceBudgetExceeded(
                    "Pages 표 테두리 런 총수 한도 초과".to_string(),
                )
            })?;
        Ok(())
    }

    fn charge_stroke_expanded_cells(&mut self, cells: usize) -> Result<(), ConsorsOfficeError> {
        self.total_stroke_expanded_cells = self
            .total_stroke_expanded_cells
            .checked_add(cells)
            .filter(|t| *t <= MAX_STROKE_EXPANDED_CELLS_PER_DOC)
            .ok_or_else(|| {
                ConsorsOfficeError::ResourceBudgetExceeded(
                    "Pages 표 테두리 확장 셀 총수 한도 초과".to_string(),
                )
            })?;
        Ok(())
    }
}

pub(crate) struct DecodedPagesTable {
    pub grid: Vec<Vec<String>>,
    pub merges: Vec<CellMerge>,
    pub links: Vec<TableCellLink>,
    pub col_widths_twips: Vec<u32>,
    pub cell_styles: Vec<TableCellStyleEntry>,
    pub cell_images: Vec<(u64, Option<String>)>,
    pub unsupported: usize,
    pub cell_objects: usize,
    pub unsafe_links: usize,
}

pub(crate) enum TableOutcome {
    Read(DecodedPagesTable),
    Absent,
    Skipped(&'static str),
}

/// Formats seconds since 2001-01-01T00:00:00Z as `YYYY-MM-DD` (Howard Hinnant civil algorithm).
pub(crate) fn format_iso_date(secs_since_2001: f64) -> Option<String> {
    if !secs_since_2001.is_finite() || secs_since_2001.abs() > 1e12 {
        return None;
    }
    const UNIX_2001: f64 = 978_307_200.0;
    let unix_secs = secs_since_2001 + UNIX_2001;
    let days = (unix_secs / 86_400.0).floor() as i64;
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = y + i64::from(m <= 2);
    if !(1..=9999).contains(&year) {
        return None;
    }
    Some(format!("{year:04}-{m:02}-{d:02}"))
}

#[derive(Debug, Clone, Default)]
struct CellFormatSpec {
    kind: u64,
    decimals: Option<u32>,
    currency: Option<String>,
    thousands: bool,
    duration_largest: u64,
    duration_smallest: u64,
}

impl CellFormatSpec {
    fn from_msg(m: &RawMessage) -> Self {
        let currency = msg_opt_string(m, 4).or_else(|| msg_opt_string(m, 3));
        let raw_kind = m.get_varint(1).unwrap_or(0);
        let kind = match raw_kind {
            256 | 257 if currency.is_some() => 256,
            256 | 257 => 257,
            other => other,
        };
        let decimals = m
            .get_varint(3)
            .or_else(|| m.get_varint(2))
            .filter(|v| *v <= 20)
            .and_then(|v| u32::try_from(v).ok());
        Self {
            kind,
            decimals,
            currency,
            thousands: m.get_varint(5).is_some_and(|v| v != 0),
            duration_largest: m.get_varint(15).or_else(|| m.get_varint(18)).unwrap_or(0),
            duration_smallest: m.get_varint(16).or_else(|| m.get_varint(19)).unwrap_or(0),
        }
    }
}

fn currency_symbol(code: &str) -> &str {
    match code {
        "KRW" => "\u{20A9}",
        "USD" => "$",
        "EUR" => "\u{20AC}",
        "JPY" | "CNY" => "\u{A5}",
        "GBP" => "\u{A3}",
        "AUD" => "A$",
        "CAD" => "CA$",
        "HKD" => "HK$",
        "SGD" => "S$",
        "TWD" => "NT$",
        other => other,
    }
}

fn insert_thousands(int_digits: &str) -> String {
    let len = int_digits.len();
    if len <= 3 {
        return int_digits.to_string();
    }
    let mut out = String::with_capacity(len + len / 3);
    for (i, ch) in int_digits.chars().enumerate() {
        if i > 0 && (len - i).is_multiple_of(3) {
            out.push(',');
        }
        out.push(ch);
    }
    out
}

fn format_number(val: f64, spec: Option<&CellFormatSpec>, is_currency_cell: bool) -> String {
    if !val.is_finite() {
        return String::new();
    }
    let is_percent = spec.is_some_and(|s| s.kind == 258);
    let is_currency =
        is_currency_cell || spec.is_some_and(|s| s.kind == 256 || s.currency.is_some());
    let scaled = if is_percent { val * 100.0 } else { val };
    let negative = scaled < 0.0 && scaled.abs() > 0.0;
    let abs_val = scaled.abs();

    let formatted_core = if let Some(dp) = spec.and_then(|s| s.decimals) {
        let p = dp.min(12) as usize;
        format!("{abs_val:.p$}")
    } else if abs_val.fract().abs() < 1e-9 && abs_val < 1e15 {
        format!("{}", abs_val.round() as u64)
    } else {
        let s = format!("{abs_val:.6}");
        s.trim_end_matches('0').trim_end_matches('.').to_string()
    };

    let use_thousands = spec.is_some_and(|s| s.thousands);
    let grouped = if use_thousands {
        if let Some((int_part, frac_part)) = formatted_core.split_once('.') {
            format!("{}.{frac_part}", insert_thousands(int_part))
        } else {
            insert_thousands(&formatted_core)
        }
    } else {
        formatted_core
    };

    let mut out = String::new();
    if negative {
        out.push('-');
    }
    if is_currency {
        if let Some(code) = spec.and_then(|s| s.currency.as_deref()) {
            out.push_str(currency_symbol(code));
        }
    }
    out.push_str(&grouped);
    if is_percent {
        out.push('%');
    }
    out
}

fn format_korean_duration(secs: f64, spec: Option<&CellFormatSpec>) -> String {
    if !secs.is_finite() {
        return String::new();
    }
    let neg = secs < 0.0;
    let total_secs = secs.abs().round() as i64;
    let largest = spec.map_or(0, |s| s.duration_largest);
    let smallest = spec.map_or(0, |s| s.duration_smallest);

    // IWA duration unit masks: 1=weeks, 2=days, 4=hours, 8=minutes, 16=seconds.
    let show_days = largest == 2 || (largest == 0 && total_secs >= 86_400);
    let show_hours = largest <= 4 && (smallest == 0 || smallest >= 4);
    let show_mins = (smallest == 0 || smallest >= 8) && (largest <= 8);
    let show_secs = smallest >= 16 || (smallest == 0 && total_secs < 60);

    let mut rem = total_secs;
    let mut parts: Vec<String> = Vec::new();
    if show_days {
        let d = rem / 86_400;
        rem %= 86_400;
        if d > 0 || (largest == 2 && smallest == 2) {
            parts.push(format!("{d}일"));
        }
    }
    if show_hours {
        let h = rem / 3_600;
        rem %= 3_600;
        if h > 0 || (!parts.is_empty() && smallest == 4) || (largest == 4 && smallest == 4) {
            parts.push(format!("{h}시간"));
        }
    }
    if show_mins {
        let m = rem / 60;
        rem %= 60;
        if m > 0 || (!parts.is_empty() && smallest == 8) || (largest == 8 && smallest == 8) {
            parts.push(format!("{m}분"));
        }
    }
    if show_secs && (rem > 0 || parts.is_empty()) {
        parts.push(format!("{rem}초"));
    }
    if parts.is_empty() {
        parts.push("0초".to_string());
    }
    let joined = parts.join(" ");
    if neg {
        format!("-{joined}")
    } else {
        joined
    }
}

#[derive(Debug, Clone, Copy)]
struct DecodedCellRaw {
    kind: u8,
    number: Option<f64>,
    date_or_dur: Option<f64>,
    string_key: Option<u32>,
    rich_text_key: Option<u32>,
    format_key: Option<u32>,
    cell_style_key: Option<u32>,
    row_span: u16,
    col_span: u16,
}

fn read_u32_le(buf: &[u8], off: usize) -> Option<u32> {
    Some(u32::from_le_bytes(buf.get(off..off + 4)?.try_into().ok()?))
}

fn read_f64_le(buf: &[u8], off: usize) -> Option<f64> {
    Some(f64::from_le_bytes(buf.get(off..off + 8)?.try_into().ok()?))
}

fn decode_apple_v5_cell(buf: &[u8], pos: usize) -> Option<DecodedCellRaw> {
    let head = buf.get(pos..)?;
    if head.len() < 12 || head[0] != 5 {
        return None;
    }
    let meta_bits = u16::from_le_bytes([head[2], head[3]]);
    // `pgx2` extended cells set bit 15 of meta_bits -> delegate to pgx2-table's BncV5Cursor.
    if (meta_bits & 0x8000) != 0 {
        let cur = BncV5Cursor::open(buf, pos)?;
        let kind = head[1];
        return Some(DecodedCellRaw {
            kind,
            number: cur.read_number_f64_branchless(),
            date_or_dur: cur
                .read_date_or_duration_f64()
                .or_else(|| cur.read_number_f64_branchless()),
            string_key: cur.read_u32_slot_popcnt(pgx2_table::BNC_FLAG_STRING_KEY),
            rich_text_key: cur.read_u32_slot_popcnt(pgx2_table::BNC_FLAG_RICH_TEXT_KEY),
            format_key: cur.read_u32_slot_popcnt(pgx2_table::BNC_FLAG_FORMAT_KEY),
            cell_style_key: cur.read_u32_slot_popcnt(pgx2_table::BNC_FLAG_STYLE_KEY),
            row_span: cur.raw_row_span.max(1),
            col_span: cur.raw_col_span.max(1),
        });
    }

    let kind = head[1];
    let flags = read_u32_le(head, 8)?;
    let mut cursor = 12usize;
    let mut number = None;
    let mut date_or_dur = None;
    let mut string_key = None;
    let mut rich_text_key = None;
    let mut format_key = None;
    let mut cell_style_key = None;

    // IWA BNC v5 flag bits in ascending bit order.
    let mut mask = flags & 0x00FF_FFFF;
    while mask != 0 {
        let bit = mask.trailing_zeros();
        mask &= mask - 1;
        let size = match bit {
            0 => 16,    // Decimal128 (BID128)
            1 | 2 => 8, // double / date-or-duration double
            _ => 4,     // u32 table key
        };
        let end = cursor.checked_add(size)?;
        let field = head.get(cursor..end)?;
        match bit {
            0 => {
                let mut raw = [0u8; 16];
                raw.copy_from_slice(field);
                number = Decimal128Payload(raw).to_f64();
            }
            1 => {
                let v = read_f64_le(field, 0)?;
                number = Some(v);
                if date_or_dur.is_none() {
                    date_or_dur = Some(v);
                }
            }
            2 => {
                date_or_dur = Some(read_f64_le(field, 0)?);
            }
            3 => string_key = Some(read_u32_le(field, 0)?),
            4 => rich_text_key = Some(read_u32_le(field, 0)?),
            5 => cell_style_key = Some(read_u32_le(field, 0)?),
            // Format keys in IWA BNC v5 live in bits 13..=18
            // (number=13, currency=14, date=15, duration=16, text/control=17, bool=18)
            13..=16 | 18 => {
                if format_key.is_none() {
                    format_key = Some(read_u32_le(field, 0)?);
                }
            }
            17 => {
                let val = read_u32_le(field, 0)?;
                if kind == CELL_TYPE_RICH_TEXT && rich_text_key.is_none() {
                    rich_text_key = Some(val);
                } else if format_key.is_none() {
                    format_key = Some(val);
                }
            }
            _ => {}
        }
        cursor = end;
    }

    Some(DecodedCellRaw {
        kind,
        number,
        date_or_dur,
        string_key,
        rich_text_key,
        format_key,
        cell_style_key,
        row_span: 1,
        col_span: 1,
    })
}

fn decode_apple_v1_cell(buf: &[u8], pos: usize) -> Option<DecodedCellRaw> {
    let head = buf.get(pos..)?;
    if head.len() < 8 || head[0] != 1 {
        return None;
    }
    let kind = head[1];
    let flags = read_u32_le(head, 4)?;
    let mut cursor = 8usize;
    let mut number = None;
    let mut date_or_dur = None;
    let mut string_key = None;
    let mut rich_text_key = None;
    let mut format_key = None;
    let cell_style_key = None;

    let mut mask = flags & ((1u32 << 11) - 1);
    while mask != 0 {
        let bit = mask.trailing_zeros();
        mask &= mask - 1;
        let size = match bit {
            6 => match kind {
                CELL_TYPE_NUMBER | CELL_TYPE_CURRENCY => 16,
                CELL_TYPE_DATE | CELL_TYPE_DURATION | CELL_TYPE_BOOL => 8,
                CELL_TYPE_STRING | CELL_TYPE_ERROR => 4,
                _ => 4,
            },
            _ => 4,
        };
        let end = cursor.checked_add(size)?;
        let field = head.get(cursor..end)?;
        match bit {
            6 => match kind {
                CELL_TYPE_NUMBER | CELL_TYPE_CURRENCY => {
                    let mut raw = [0u8; 16];
                    raw.copy_from_slice(field);
                    number = Decimal128Payload(raw).to_f64();
                }
                CELL_TYPE_DATE | CELL_TYPE_DURATION | CELL_TYPE_BOOL => {
                    let v = read_f64_le(field, 0)?;
                    number = Some(v);
                    date_or_dur = Some(v);
                }
                CELL_TYPE_STRING | CELL_TYPE_ERROR => {
                    string_key = Some(read_u32_le(field, 0)?);
                }
                _ => {}
            },
            9 => rich_text_key = Some(read_u32_le(field, 0)?),
            10 => format_key = Some(read_u32_le(field, 0)?),
            _ => {}
        }
        cursor = end;
    }

    Some(DecodedCellRaw {
        kind,
        number,
        date_or_dur,
        string_key,
        rich_text_key,
        format_key,
        cell_style_key,
        row_span: 1,
        col_span: 1,
    })
}

fn decode_stroke_edge(stroke_bytes: &[u8]) -> TableBorderEdge {
    if let Ok(msg) = RawMessage::decode(stroke_bytes) {
        if let Ok(Some(pat)) = msg_sub(&msg, 6) {
            let width = msg.get_f32(2).unwrap_or(1.0);
            let ptype = pat.get_varint(1);
            if ptype == Some(2) || !width.is_finite() || width <= 0.0 {
                return TableBorderEdge::NONE;
            }
            let rgb = msg_sub(&msg, 1)
                .ok()
                .flatten()
                .and_then(|c| decode_tsp_color_rgb(&c))
                .map(|[r, g, b]| (u32::from(r) << 16) | (u32::from(g) << 8) | u32::from(b))
                .unwrap_or(0);
            let kind = if ptype == Some(0) {
                let dash = pat.get_f32(4).or_else(|| {
                    let raw = pat.get_bytes(4)?;
                    let chunk = raw.get(..4)?;
                    Some(f32::from_le_bytes([chunk[0], chunk[1], chunk[2], chunk[3]]))
                });
                if dash.is_some_and(|d| d.is_finite() && d <= 2.5) {
                    TableBorderKind::Dotted
                } else {
                    TableBorderKind::Dashed
                }
            } else if width >= 1.5 {
                TableBorderKind::Thick
            } else {
                TableBorderKind::Thin
            };
            return TableBorderEdge::new(kind, rgb);
        }
    }
    decode_tsd_stroke_archive(stroke_bytes)
        .map(stroke_to_edge)
        .unwrap_or(TableBorderEdge::UNSPECIFIED)
}

fn stroke_to_edge(stroke: BorderStroke) -> TableBorderEdge {
    if stroke.style == BorderLineStyle::None || stroke.width_pt <= 0.0 || (stroke.rgba & 0xFF) == 0
    {
        return TableBorderEdge::NONE;
    }
    let kind = match stroke.style {
        BorderLineStyle::None => TableBorderKind::None,
        BorderLineStyle::Solid | BorderLineStyle::Hairline => {
            if stroke.width_pt >= 1.75 {
                TableBorderKind::Thick
            } else {
                TableBorderKind::Thin
            }
        }
        BorderLineStyle::Dashed => TableBorderKind::Dashed,
        BorderLineStyle::Dotted => TableBorderKind::Dotted,
        BorderLineStyle::Double => TableBorderKind::Double,
    };
    let rgb = stroke.rgba >> 8;
    TableBorderEdge::new(kind, rgb)
}

fn decode_cell_style_fill(objects: &ObjectIndex<'_>, style_id: u64) -> Option<CellFill> {
    let style_obj = objects.get_typed(style_id, MSG_CELL_STYLE)?;
    let msg = style_obj.primary_message()?;
    let props = msg_sub(msg, 11).ok().flatten()?;
    let fill = msg_sub(&props, 1).ok().flatten()?;
    let color = msg_sub(&fill, 1).ok().flatten()?;
    if let Some([r, g, b]) = decode_tsp_color_rgb(&color) {
        let a = color.get_f32(6).unwrap_or(1.0);
        if !a.is_finite() || a <= 0.0 {
            return None;
        }
        let rgb = (u32::from(r) << 16) | (u32::from(g) << 8) | u32::from(b);
        return Some(CellFill::solid(rgb));
    }
    let r = color.get_f32(3).or_else(|| color.get_f32(1))?;
    let g = color.get_f32(4).or_else(|| color.get_f32(2))?;
    let b = color.get_f32(5).or_else(|| color.get_f32(3))?;
    let a = color.get_f32(6).or_else(|| color.get_f32(4)).unwrap_or(1.0);
    if !(r.is_finite() && g.is_finite() && b.is_finite() && a.is_finite()) || a <= 0.0 {
        return None;
    }
    let to_u8 = |v: f32| (v.clamp(0.0, 1.0) * 255.0).round() as u32;
    let rgb = (to_u8(r) << 16) | (to_u8(g) << 8) | to_u8(b);
    Some(CellFill::solid(rgb))
}

fn read_header_bucket_widths(
    objects: &ObjectIndex<'_>,
    store_msg: &RawMessage,
    cols: usize,
) -> Result<Vec<f32>, ConsorsOfficeError> {
    let mut widths = vec![0.0f32; cols];
    let mut seen_entries = 0usize;
    for store_field in [1u32, 2u32] {
        let mut bucket_ids = Vec::new();
        if let Some(direct_id) = msg_ref(store_msg, store_field) {
            if objects.get_typed(direct_id, MSG_HEADER_BUCKET).is_some() {
                bucket_ids.push(direct_id);
            }
        }
        if let Some(hdr_msg) = msg_sub(store_msg, store_field).ok().flatten() {
            for raw in hdr_msg.get_all_bytes(1) {
                if let Some(id) = decode_ref_bytes(raw) {
                    if !bucket_ids.contains(&id) {
                        bucket_ids.push(id);
                    }
                } else if let Ok(sub) = RawMessage::decode(raw) {
                    if let Some(id) = msg_ref(&sub, 2).or_else(|| msg_ref(&sub, 1)) {
                        if !bucket_ids.contains(&id) {
                            bucket_ids.push(id);
                        }
                    }
                }
            }
        }
        for bid in bucket_ids {
            let Some(b_msg) = objects
                .get_typed(bid, MSG_HEADER_BUCKET)
                .and_then(|o| o.primary_message())
            else {
                continue;
            };
            let raw_entries = b_msg.get_all_bytes(2);
            seen_entries = seen_entries.saturating_add(raw_entries.len());
            if seen_entries > MAX_HEADER_BUCKET_ENTRIES {
                return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                    "Pages 표 열 너비 버킷 항목 수 한도 초과".to_string(),
                ));
            }
            if store_field == 2 {
                for raw in raw_entries {
                    let Ok(ent) = RawMessage::decode(raw) else {
                        continue;
                    };
                    let idx = ent.get_varint(1).unwrap_or(usize::MAX as u64) as usize;
                    if idx < cols {
                        if let Some(sz) = ent.get_f32(2) {
                            if sz.is_finite() && sz > 0.0 {
                                widths[idx] = sz;
                            }
                        }
                    }
                }
            }
        }
    }
    Ok(widths)
}

fn read_sidecar_strokes(
    objects: &ObjectIndex<'_>,
    model_msg: &RawMessage,
    rows: usize,
    cols: usize,
    budget: &mut TableBudget,
    out: &mut BTreeMap<(u32, u32), TableCellBorders>,
) -> Result<(), ConsorsOfficeError> {
    let Some(sidecar_id) = msg_ref(model_msg, 49) else {
        return Ok(());
    };
    let Some(sidecar_msg) = objects
        .get_typed(sidecar_id, MSG_STROKE_SIDECAR)
        .and_then(|o| o.primary_message())
    else {
        return Ok(());
    };

    let mut table_layers = 0usize;
    let mut table_expanded_cells = 0usize;

    // Sidecar fields: 4 = left_col, 5 = right_col, 6 = top_row, 7 = bottom_row.
    for (field_no, side) in [(4u32, 0u8), (5u32, 1u8), (6u32, 2u8), (7u32, 3u8)] {
        let is_horizontal = side >= 2;
        for raw_ref in sidecar_msg.get_all_bytes(field_no) {
            table_layers += 1;
            if table_layers > MAX_STROKE_LAYERS_PER_TABLE {
                return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                    "Pages 표 테두리 레이어 수 한도 초과".to_string(),
                ));
            }
            let Some(layer_id) = decode_ref_bytes(raw_ref) else {
                continue;
            };
            let Some(layer_msg) = objects
                .get_typed(layer_id, MSG_STROKE_LAYER)
                .and_then(|o| o.primary_message())
            else {
                continue;
            };
            let line_idx = layer_msg.get_varint(1).unwrap_or(0) as usize;
            let raw_runs = layer_msg.get_all_bytes(2);
            if raw_runs.len() > MAX_STROKE_RUNS_PER_LAYER {
                return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                    "Pages 표 테두리 런 수 한도 초과".to_string(),
                ));
            }
            budget.charge_stroke_runs(raw_runs.len())?;

            for raw_run in raw_runs {
                let Ok(run) = RawMessage::decode(raw_run) else {
                    continue;
                };
                let origin = run.get_varint(1).unwrap_or(0) as usize;
                let len = run.get_varint(2).unwrap_or(0) as usize;
                if len == 0 {
                    continue;
                }
                let limit = if is_horizontal { cols } else { rows };
                let end = origin.saturating_add(len).min(limit);
                let span = end.saturating_sub(origin);
                if span == 0 {
                    continue;
                }
                table_expanded_cells = table_expanded_cells.saturating_add(span);
                if table_expanded_cells > MAX_STROKE_EXPANDED_CELLS_PER_TABLE {
                    return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                        "Pages 표 테두리 확장 셀 한도 초과".to_string(),
                    ));
                }
                budget.charge_stroke_expanded_cells(span)?;

                let Some(stroke_bytes) = run.get_bytes(3) else {
                    continue;
                };
                let edge = decode_stroke_edge(stroke_bytes);
                if edge.is_unspecified() {
                    continue;
                }
                match side {
                    0 => {
                        if line_idx < cols {
                            for r in origin..end {
                                out.entry((r as u32, line_idx as u32)).or_default().left = edge;
                            }
                        }
                    }
                    1 => {
                        if line_idx < cols {
                            for r in origin..end {
                                out.entry((r as u32, line_idx as u32)).or_default().right = edge;
                            }
                        } else if line_idx == cols && cols > 0 {
                            for r in origin..end {
                                out.entry((r as u32, (cols - 1) as u32)).or_default().right = edge;
                            }
                        }
                    }
                    2 => {
                        if line_idx < rows {
                            for c in origin..end {
                                out.entry((line_idx as u32, c as u32)).or_default().top = edge;
                            }
                        }
                    }
                    _ => {
                        if line_idx < rows {
                            for c in origin..end {
                                out.entry((line_idx as u32, c as u32)).or_default().bottom = edge;
                            }
                        } else if line_idx == rows && rows > 0 {
                            for c in origin..end {
                                out.entry(((rows - 1) as u32, c as u32)).or_default().bottom = edge;
                            }
                        }
                    }
                }
            }
        }
    }
    Ok(())
}

fn read_merge_regions(
    objects: &ObjectIndex<'_>,
    model_msg: &RawMessage,
    store_msg: &RawMessage,
    rows: usize,
    cols: usize,
) -> Vec<CellMerge> {
    let mut seen: BTreeSet<(u32, u32, u32, u32)> = BTreeSet::new();
    let mut out = Vec::new();
    let mut push_merge = |r: u64, c: u64, rs: u64, cs: u64| {
        if out.len() >= MAX_MERGES_PER_TABLE {
            return;
        }
        if rs == 0 || cs == 0 || (rs == 1 && cs == 1) {
            return;
        }
        let (Ok(r32), Ok(c32), Ok(rs32), Ok(cs32)) = (
            u32::try_from(r),
            u32::try_from(c),
            u32::try_from(rs),
            u32::try_from(cs),
        ) else {
            return;
        };
        let Some(r_end) = (r32 as usize).checked_add(rs32 as usize) else {
            return;
        };
        let Some(c_end) = (c32 as usize).checked_add(cs32 as usize) else {
            return;
        };
        if r_end > rows || c_end > cols {
            return;
        }
        if seen.insert((r32, c32, rs32, cs32)) {
            out.push(CellMerge {
                row: r32,
                col: c32,
                row_span: rs32,
                col_span: cs32,
            });
        }
    };

    let mut pushed_any = false;
    // 1. Legacy/standard `6007` TST.MergeRegionMap referenced by data_store field 13.
    if let Some(merge_id) = msg_ref(store_msg, 13) {
        if let Some(merge_msg) = objects
            .get_typed(merge_id, MSG_MERGE_MAP)
            .and_then(|o| o.primary_message())
        {
            if let Ok(entries) = msg_subs(merge_msg, 1) {
                for ent in entries.into_iter().take(MAX_MERGES_PER_TABLE) {
                    if let (Some(packed_origin), Some(packed_size)) =
                        (ent.get_varint(1), ent.get_varint(2))
                    {
                        if packed_origin <= u64::from(u32::MAX)
                            && packed_size <= u64::from(u32::MAX)
                        {
                            let r = packed_origin >> 16;
                            let c = packed_origin & 0xFFFF;
                            let rs = packed_size >> 16;
                            let cs = packed_size & 0xFFFF;
                            if rs > 1 || cs > 1 {
                                push_merge(r, c, rs, cs);
                                pushed_any = true;
                            }
                        }
                    } else if let (Ok(Some(origin)), Ok(Some(size))) =
                        (msg_sub(&ent, 1), msg_sub(&ent, 2))
                    {
                        let packed_origin = origin.get_varint(1).unwrap_or(0);
                        let r = packed_origin & 0xFFFF;
                        let c = (packed_origin >> 16) & 0xFF;
                        let packed_size = size.get_varint(1).unwrap_or(0);
                        let cs = packed_size & 0xFFFF;
                        let rs = (packed_size >> 16) & 0xFFFF;
                        if rs > 1 || cs > 1 {
                            push_merge(r, c, rs, cs);
                            pushed_any = true;
                        }
                    }
                }
            }
        }
    }

    // 2. Modern Pages `TST.MergeOwnerArchive` formula store in model field 47.
    if !pushed_any {
        if let Ok(Some(owner)) = msg_sub(model_msg, 47) {
            if let Ok(Some(fstore)) = msg_sub(&owner, 2) {
                if let Ok(pairs) = msg_subs(&fstore, 3) {
                    for pair in pairs.into_iter().take(MAX_MERGES_PER_TABLE) {
                        let Ok(Some(formula)) = msg_sub(&pair, 2) else {
                            continue;
                        };
                        let Ok(Some(node_arr)) = msg_sub(&formula, 1) else {
                            continue;
                        };
                        let Ok(nodes) = msg_subs(&node_arr, 1) else {
                            continue;
                        };
                        for node in nodes.into_iter().take(64) {
                            let node_type = node.get_varint(1).unwrap_or(0);
                            if node_type == 67 {
                                // Colon tract: field 40 -> field 3 (col axis), field 4 (row axis).
                                if let Ok(Some(tract)) = msg_sub(&node, 40) {
                                    let axis = |f: u32| -> Option<(u64, u64)> {
                                        let a = msg_sub(&tract, f).ok().flatten()?;
                                        let begin = a.get_varint(1)?;
                                        let end = a.get_varint(2).unwrap_or(begin);
                                        if end < begin {
                                            return None;
                                        }
                                        let span = end.checked_sub(begin)?.checked_add(1)?;
                                        Some((begin, span))
                                    };
                                    if let (Some((c, cs)), Some((r, rs))) = (axis(3), axis(4)) {
                                        push_merge(r, c, rs, cs);
                                    }
                                }
                            } else if node_type == 36 {
                                // Valid positive single-cell reference shadows following tracts in the same pair.
                                let col_ok = msg_sub(&node, 26)
                                    .ok()
                                    .flatten()
                                    .and_then(|c| c.get_varint(1))
                                    .map(decode_zigzag_i64)
                                    .is_some_and(|v| v >= 0);
                                let row_ok = msg_sub(&node, 27)
                                    .ok()
                                    .flatten()
                                    .and_then(|r| r.get_varint(1))
                                    .map(decode_zigzag_i64)
                                    .is_some_and(|v| v >= 0);
                                if col_ok && row_ok {
                                    break;
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    out.sort_by_key(|m| (m.row, m.col));
    out
}

fn utf16_to_utf8_offset(text: &str, u16_target: u64) -> usize {
    let mut u16_acc = 0u64;
    for (byte_idx, ch) in text.char_indices() {
        if u16_acc >= u16_target {
            return byte_idx;
        }
        u16_acc += ch.len_utf16() as u64;
    }
    text.len()
}

struct RichCellExtras<'a, 'b> {
    images: &'a mut PageImages<'b>,
    links: Vec<TableCellLink>,
    cell_images: Vec<(u64, Option<String>)>,
    cell_objects: usize,
    unsafe_links: usize,
}

/// Inspects a rich-text cell payload (`6218` -> `2001`) for cell hyperlinks (exact UTF-8 byte
/// offsets), inline cell equations (returned as resolved cell text), and inline cell images.
fn inspect_rich_cell_extras(
    objects: &ObjectIndex<'_>,
    payload_id: u64,
    row: u32,
    col: u32,
    extras: &mut RichCellExtras<'_, '_>,
) -> Result<Option<String>, ConsorsOfficeError> {
    let st_id = match objects.get(payload_id) {
        Some(obj) if obj.primary_type() == Some(MSG_TABLE_RICH_PAYLOAD) => {
            obj.primary_message().and_then(|m| msg_ref(m, 1))
        }
        Some(obj) if obj.primary_type() == Some(MSG_STORAGE) => Some(payload_id),
        _ => None,
    };
    let Some(st_id) = st_id else {
        return Ok(None);
    };
    let Some(st_msg) = objects
        .get_typed(st_id, MSG_STORAGE)
        .and_then(|o| o.primary_message())
    else {
        return Ok(None);
    };
    let cell_text = msg_text(st_msg, 3).unwrap_or_default();
    let total_u16 = cell_text.encode_utf16().count() as u64;

    // Hyperlinks in smartfield tables (11 or 19) with exact UTF-16 -> UTF-8 range boundaries.
    for field in [11u32, 19] {
        let Ok(Some(tbl)) = msg_sub(st_msg, field) else {
            continue;
        };
        let raw_entries = tbl.get_all_bytes(1);
        if raw_entries.len() > MAX_CELL_LINK_ENTRIES {
            return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                "Pages 표 셀 하이퍼링크 항목 수 한도 초과".to_string(),
            ));
        }
        let mut parsed: Vec<(u64, Option<u64>)> = Vec::with_capacity(raw_entries.len());
        for raw in raw_entries {
            let Ok(entry) = RawMessage::decode(raw) else {
                continue;
            };
            if let Some(idx) = entry.get_varint(1) {
                parsed.push((idx, msg_ref(&entry, 2)));
            }
        }
        if parsed.is_empty() {
            continue;
        }
        let attr = AttrTable::from_entries(parsed);
        let cuts: Vec<u64> = attr.boundaries_after(0).collect();
        let mut all_bounds = Vec::with_capacity(cuts.len() + 2);
        all_bounds.push(0u64);
        for c in cuts {
            if c > 0 && c <= total_u16 {
                all_bounds.push(c);
            }
        }
        all_bounds.push(total_u16);
        all_bounds.dedup();
        for w in all_bounds.windows(2) {
            let (s_u16, e_u16) = (w[0], w[1]);
            if s_u16 >= e_u16 {
                continue;
            }
            let Some(oid) = attr.at(s_u16) else {
                continue;
            };
            let Some(h_msg) = objects
                .get_typed(oid, MSG_HYPERLINK)
                .and_then(|o| o.primary_message())
            else {
                continue;
            };
            let Some(raw_url) = msg_opt_string(h_msg, 2) else {
                continue;
            };
            if let Some(safe) = safe_cell_link_url(&raw_url) {
                let start = utf16_to_utf8_offset(&cell_text, s_u16) as u32;
                let end = utf16_to_utf8_offset(&cell_text, e_u16) as u32;
                if start < end {
                    extras.links.push(TableCellLink {
                        row,
                        col,
                        start,
                        end,
                        url: safe.to_string(),
                    });
                }
            } else {
                extras.unsafe_links += 1;
            }
        }
    }

    // Inline images / equations / attachments inside cell storage (field 9).
    let mut inline_eq_by_u16: BTreeMap<u64, String> = BTreeMap::new();
    let mut handled_u16: BTreeSet<u64> = BTreeSet::new();
    if let Ok(Some(att_tbl)) = msg_sub(st_msg, 9) {
        if let Ok(entries) = msg_subs(&att_tbl, 1) {
            for entry in entries {
                let Some(idx) = entry.get_varint(1) else {
                    continue;
                };
                let Some(att_id) = msg_ref(&entry, 2) else {
                    continue;
                };
                handled_u16.insert(idx);
                let target_id = objects
                    .get_typed(att_id, MSG_ATTACHMENT)
                    .and_then(|o| o.primary_message())
                    .and_then(|m| msg_ref(m, 1))
                    .unwrap_or(att_id);
                if let Some(eq_obj) = objects.get_typed(target_id, MSG_EQUATION) {
                    if let Some(eq_txt) = standalone_equation_text(eq_obj)? {
                        inline_eq_by_u16.insert(idx, eq_txt);
                    } else {
                        extras.cell_objects += 1;
                    }
                } else if let Some(img_obj) = objects.get_typed(target_id, MSG_IMAGE) {
                    if let Some(img_msg) = img_obj.primary_message() {
                        if is_image_equation(img_msg) {
                            let eq = image_equation_text(img_msg)?;
                            if extras.images.has_supported_raster(img_obj) {
                                extras.cell_images.push((target_id, eq));
                            } else if let Some(eq_txt) = eq {
                                inline_eq_by_u16.insert(idx, eq_txt);
                            } else {
                                extras.cell_objects += 1;
                            }
                            continue;
                        }
                    }
                    if extras.images.has_supported_raster(img_obj) {
                        extras.cell_images.push((target_id, None));
                    } else {
                        extras.cell_objects += 1;
                    }
                } else {
                    extras.cell_objects += 1;
                }
            }
        }
    }
    // Count bare `\u{FFFC}` markers inside a cell that have no matching attachment entry.
    let mut u16_pos = 0u64;
    let mut rebuilt = if inline_eq_by_u16.is_empty() {
        None
    } else {
        Some(String::with_capacity(cell_text.len() + 16))
    };
    for ch in cell_text.chars() {
        if ch == '\u{FFFC}' {
            if let Some(eq) = inline_eq_by_u16.get(&u16_pos) {
                if let Some(out) = rebuilt.as_mut() {
                    out.push_str(eq);
                }
            } else if !handled_u16.contains(&u16_pos) {
                extras.cell_objects += 1;
            }
        } else if let Some(out) = rebuilt.as_mut() {
            out.push(ch);
        }
        u16_pos += ch.len_utf16() as u64;
    }
    Ok(rebuilt)
}

/// Decodes a `TST.TableInfoArchive` (`6000`) through `pgx2` wire/table/stroke primitives with
/// full IWA BNC v5/v6 + `pgx2` cell support and PD-262/PD-355 Fail-Closed budgets.
pub(crate) fn read_table(
    objects: &ObjectIndex<'_>,
    _all_btree: &BTreeMap<ObjectId, &ArchiveObject>,
    info: &ArchiveObject,
    budget: &mut TableBudget,
    images: &mut PageImages<'_>,
    text_budget: &mut DecodeBudget,
) -> Result<TableOutcome, ConsorsOfficeError> {
    if info.primary_type() != Some(MSG_TABLE_INFO) {
        return Ok(TableOutcome::Absent);
    }
    let Some(info_msg) = info.primary_message() else {
        return Ok(TableOutcome::Skipped("읽을 수 없는 표"));
    };
    let Some(model_id) = msg_ref(info_msg, 2) else {
        return Ok(TableOutcome::Skipped("모델이 없는 표"));
    };
    let Some(model_obj) = objects.get_typed(model_id, MSG_TABLE_MODEL) else {
        return Ok(TableOutcome::Skipped("모델이 없는 표"));
    };
    let Some(model_msg) = model_obj.primary_message() else {
        return Ok(TableOutcome::Skipped("읽을 수 없는 표"));
    };

    let rows = model_msg.get_varint(6).unwrap_or(0) as usize;
    let cols = model_msg.get_varint(7).unwrap_or(0) as usize;
    if rows == 0 || cols == 0 {
        return Ok(TableOutcome::Absent);
    }
    if rows > MAX_TABLE_ROWS || cols > MAX_TABLE_COLS {
        return Ok(TableOutcome::Skipped("너무 큰 표"));
    }
    let Some(cell_count) = rows.checked_mul(cols).filter(|&n| n <= MAX_TABLE_CELLS) else {
        return Ok(TableOutcome::Skipped("너무 큰 표"));
    };
    budget.charge_table()?;
    budget.charge_cells(cell_count)?;

    let store_msg = match msg_sub(model_msg, 4) {
        Ok(Some(s)) => s,
        _ => return Ok(TableOutcome::Skipped("데이터가 없는 표")),
    };

    // 1. Decode string list (field 4), rich-text list (field 17), format list (field 11),
    //    cell style list (field 5) directly from `TST.TableDataList` (6005) objects.
    let mut strings: BTreeMap<u32, String> = BTreeMap::new();
    if let Some(st_list_id) = msg_ref(&store_msg, 4) {
        if let Some(m) = objects.get(st_list_id).and_then(|o| o.primary_message()) {
            for raw in m.get_all_bytes(3) {
                if let Ok(ent) = RawMessage::decode(raw) {
                    if let (Some(k), Some(s)) = (ent.get_varint(1), msg_opt_string(&ent, 3)) {
                        strings.insert(k as u32, s);
                    }
                }
            }
        }
    }

    let mut rich_texts: BTreeMap<u32, (String, u64)> = BTreeMap::new();
    if let Some(rt_list_id) = msg_ref(&store_msg, 17) {
        if let Some(m) = objects.get(rt_list_id).and_then(|o| o.primary_message()) {
            for raw in m.get_all_bytes(3) {
                if let Ok(ent) = RawMessage::decode(raw) {
                    if let (Some(k), Some(pid)) = (ent.get_varint(1), msg_ref(&ent, 9)) {
                        let st_id = match objects.get(pid) {
                            Some(o) if o.primary_type() == Some(MSG_TABLE_RICH_PAYLOAD) => {
                                o.primary_message().and_then(|pm| msg_ref(pm, 1))
                            }
                            Some(o) if o.primary_type() == Some(MSG_STORAGE) => Some(pid),
                            _ => None,
                        };
                        let txt = st_id
                            .and_then(|sid| objects.get_typed(sid, MSG_STORAGE))
                            .and_then(|o| o.primary_message())
                            .and_then(|sm| msg_text(sm, 3).ok())
                            .unwrap_or_default();
                        rich_texts.insert(k as u32, (txt, pid));
                    }
                }
            }
        }
    }

    let mut formats: BTreeMap<u32, CellFormatSpec> = BTreeMap::new();
    for fmt_field in [22u32, 11u32] {
        if let Some(fmt_list_id) = msg_ref(&store_msg, fmt_field) {
            if let Some(m) = objects.get(fmt_list_id).and_then(|o| o.primary_message()) {
                for raw in m.get_all_bytes(3) {
                    if let Ok(ent) = RawMessage::decode(raw) {
                        if let Some(k) = ent.get_varint(1) {
                            if let Ok(Some(fmsg)) = msg_sub(&ent, 6) {
                                formats
                                    .entry(k as u32)
                                    .or_insert_with(|| CellFormatSpec::from_msg(&fmsg));
                            }
                        }
                    }
                }
            }
        }
    }

    let mut style_fills: BTreeMap<u32, CellFill> = BTreeMap::new();
    if let Some(style_list_id) = msg_ref(&store_msg, 5) {
        if let Some(m) = objects.get(style_list_id).and_then(|o| o.primary_message()) {
            for raw in m.get_all_bytes(3) {
                if let Ok(ent) = RawMessage::decode(raw) {
                    if let (Some(k), Some(sid)) = (ent.get_varint(1), msg_ref(&ent, 5)) {
                        if let Some(fill) = decode_cell_style_fill(objects, sid) {
                            style_fills.insert(k as u32, fill);
                        }
                    }
                }
            }
        }
    }

    // 2. Column widths from `6006` header buckets (enforcing MAX_HEADER_BUCKET_ENTRIES).
    let bucket_widths_pt = read_header_bucket_widths(objects, &store_msg, cols)?;
    let default_col_w = msg_f32_any(model_msg, 9)
        .or_else(|| msg_f32_any(model_msg, 17))
        .unwrap_or(98.0);
    let mut col_widths_twips = Vec::new();
    if bucket_widths_pt.iter().any(|&w| w > 0.0) {
        let any_custom = bucket_widths_pt
            .iter()
            .any(|&w| w > 0.0 && (w - default_col_w).abs() > 0.25);
        if any_custom {
            col_widths_twips = bucket_widths_pt
                .iter()
                .map(|&w| {
                    let pt = if w > 0.0 { w } else { default_col_w };
                    ((pt * TWIPS_PER_POINT).round() as u32).clamp(1, MAX_COL_WIDTH_TWIPS)
                })
                .collect();
        }
    }

    // 3. Walk tiles enforcing MAX_TILE_CELLS_PER_TABLE.
    let mut grid = vec![vec![String::new(); cols]; rows];
    let mut fill_map: BTreeMap<(u32, u32), CellFill> = BTreeMap::new();
    let mut extras = RichCellExtras {
        images,
        links: Vec::new(),
        cell_images: Vec::new(),
        cell_objects: 0,
        unsafe_links: 0,
    };
    let mut unsupported = 0usize;
    let mut extra_merges: Vec<CellMerge> = Vec::new();

    if let Ok(Some(tiles_msg)) = msg_sub(&store_msg, 3) {
        let tile_size = tiles_msg.get_varint(2).unwrap_or(256).max(1) as u32;
        let mut tile_cells_seen = 0usize;
        if let Ok(tile_entries) = msg_subs(&tiles_msg, 1) {
            for te in tile_entries {
                let tile_id = te.get_varint(1).unwrap_or(0) as u32;
                let Some(tile_ref) = msg_ref(&te, 2) else {
                    continue;
                };
                let Some(tile_msg) = objects.get(tile_ref).and_then(|o| o.primary_message()) else {
                    continue;
                };
                let row_raws = tile_msg.get_all_bytes(5);
                for raw_row in row_raws {
                    let Ok(rm) = RawMessage::decode(raw_row) else {
                        continue;
                    };
                    let r_idx = rm.get_varint(1).unwrap_or(0) as u32;
                    let abs_row = tile_id.saturating_mul(tile_size).saturating_add(r_idx);
                    let (buf, offs) = match (rm.get_bytes(6), rm.get_bytes(7)) {
                        (Some(b6), Some(o7)) => (b6, o7),
                        _ => match (rm.get_bytes(3), rm.get_bytes(4)) {
                            (Some(b3), Some(o4)) => (b3, o4),
                            _ => continue,
                        },
                    };
                    let slot_count = (offs.len() / 2).min(cols);
                    tile_cells_seen = tile_cells_seen.saturating_add(slot_count);
                    if tile_cells_seen > MAX_TILE_CELLS_PER_TABLE {
                        return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                            "Pages 표 타일 셀 수 한도 초과".to_string(),
                        ));
                    }
                    if abs_row as usize >= rows {
                        continue;
                    }
                    for c in 0..slot_count {
                        let off = u16::from_le_bytes([offs[c * 2], offs[c * 2 + 1]]);
                        if off == 0xFFFF || (off as usize) >= buf.len() {
                            continue;
                        }
                        let pos = off as usize;
                        let decoded = match buf[pos] {
                            5 => decode_apple_v5_cell(buf, pos),
                            1 => decode_apple_v1_cell(buf, pos),
                            _ => None,
                        };
                        let Some(cell) = decoded else {
                            unsupported += 1;
                            continue;
                        };
                        if cell.row_span > 1 || cell.col_span > 1 {
                            extra_merges.push(CellMerge {
                                row: abs_row,
                                col: c as u32,
                                row_span: u32::from(cell.row_span),
                                col_span: u32::from(cell.col_span),
                            });
                        }
                        if let Some(sk) = cell.cell_style_key {
                            if let Some(&fill) = style_fills.get(&sk) {
                                fill_map.insert((abs_row, c as u32), fill);
                            }
                        }
                        let fmt_spec = cell.format_key.and_then(|fk| formats.get(&fk));
                        let cell_str = match cell.kind {
                            CELL_TYPE_EMPTY => String::new(),
                            CELL_TYPE_STRING => cell
                                .string_key
                                .and_then(|k| strings.get(&k))
                                .cloned()
                                .unwrap_or_default(),
                            CELL_TYPE_ERROR => cell
                                .string_key
                                .and_then(|k| strings.get(&k))
                                .cloned()
                                .unwrap_or_else(|| "#ERROR!".to_string()),
                            CELL_TYPE_RICH_TEXT => {
                                if let Some(rk) = cell.rich_text_key {
                                    if let Some((txt, pid)) = rich_texts.get(&rk) {
                                        let replaced = inspect_rich_cell_extras(
                                            objects,
                                            *pid,
                                            abs_row,
                                            c as u32,
                                            &mut extras,
                                        )?;
                                        replaced.unwrap_or_else(|| txt.clone())
                                    } else {
                                        String::new()
                                    }
                                } else {
                                    String::new()
                                }
                            }
                            CELL_TYPE_NUMBER => cell
                                .number
                                .map(|n| format_number(n, fmt_spec, false))
                                .unwrap_or_default(),
                            CELL_TYPE_CURRENCY => cell
                                .number
                                .map(|n| format_number(n, fmt_spec, true))
                                .unwrap_or_default(),
                            CELL_TYPE_DATE => cell
                                .date_or_dur
                                .and_then(format_iso_date)
                                .unwrap_or_default(),
                            CELL_TYPE_DURATION => cell
                                .date_or_dur
                                .or(cell.number)
                                .map(|s| format_korean_duration(s, fmt_spec))
                                .unwrap_or_default(),
                            CELL_TYPE_BOOL => {
                                let on = cell.number.unwrap_or(0.0) != 0.0;
                                if fmt_spec.is_some_and(|s| s.kind == 264) {
                                    if on { "\u{2611}" } else { "\u{2610}" }.to_string()
                                } else if on {
                                    "TRUE".to_string()
                                } else {
                                    "FALSE".to_string()
                                }
                            }
                            _ => {
                                unsupported += 1;
                                String::new()
                            }
                        };
                        let cleaned = clean_cell_text(&cell_str);
                        text_budget
                            .charge(cleaned.len() + CELL_TEXT_OVERHEAD, "Pages 표 셀 텍스트")?;
                        grid[abs_row as usize][c] = cleaned;
                    }
                }
            }
        }
    }

    // 4. Merges from `6007` + field 47 (`TST.MergeOwnerArchive`) + extended cell spans.
    let mut merges = read_merge_regions(objects, model_msg, &store_msg, rows, cols);
    for m in extra_merges {
        if !merges.iter().any(|x| x.row == m.row && x.col == m.col) {
            merges.push(m);
        }
    }
    merges.sort_by_key(|m| (m.row, m.col));

    // 5. Borders from sidecar `6305`/`6306` (with strict PD-355 RLE & cumulative budgets).
    let mut border_map: BTreeMap<(u32, u32), TableCellBorders> = BTreeMap::new();
    read_sidecar_strokes(objects, model_msg, rows, cols, budget, &mut border_map)?;

    let mut styled_coords: BTreeSet<(u32, u32)> = BTreeSet::new();
    styled_coords.extend(fill_map.keys().copied());
    styled_coords.extend(border_map.keys().copied());

    let mut cell_styles = Vec::with_capacity(styled_coords.len().min(MAX_STYLED_TABLE_CELLS));
    for (r, c) in styled_coords {
        if cell_styles.len() >= MAX_STYLED_TABLE_CELLS {
            break;
        }
        cell_styles.push(TableCellStyleEntry {
            row: r,
            col: c,
            fill: fill_map.get(&(r, c)).copied().unwrap_or(CellFill::NONE),
            borders: border_map.get(&(r, c)).copied().unwrap_or_default(),
        });
    }
    budget.charge_styled_cells(cell_styles.len())?;

    Ok(TableOutcome::Read(DecodedPagesTable {
        grid,
        merges,
        links: extras.links,
        col_widths_twips,
        cell_styles,
        cell_images: extras.cell_images,
        unsupported,
        cell_objects: extras.cell_objects,
        unsafe_links: extras.unsafe_links,
    }))
}

fn clean_cell_text(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    for ch in raw.chars() {
        match ch {
            '\u{FFFC}' => {}
            '\r' | '\u{2028}' => out.push('\n'),
            c if c.is_control() && c != '\n' && c != '\t' => {}
            c => out.push(c),
        }
    }
    out
}
