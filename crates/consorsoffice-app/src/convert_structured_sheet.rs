//! Structured sheet save payload parsing (`sheets`, cell styles, number formats, fonts, columns).

use std::collections::{BTreeMap, HashSet};

use consorsoffice_formats::sheet_engine::{PackedCellCoordinate, WorkbookEngine};
use consorsoffice_formats::{
    clean_font_name, code_within_bounds, is_general, CellStyle, ConsorsOfficeError, DefaultFont,
    FontTable, NumFmtTable, OdsUnpacked, OoxmlCodec, SheetStyling, StrictJsonValue, MAX_COLUMN_PX,
    MAX_FONT_FACES, MAX_NUM_FMTS, MAX_SIZE_PT, MIN_COLUMN_PX, MIN_SIZE_PT,
};

use super::{as_array, as_object, field, invalid, opt_bool, opt_str, Budget, JsonObject};
use crate::sheet_look_json::parse_look;

const MAX_SHEETS: usize = 256;
/// Upper bound on custom column widths of one sheet (the XLSX grid has 16,384 columns).
const MAX_COLUMN_ENTRIES: usize = 16_384;

/// Optional finite number field.
pub(super) fn opt_number(obj: &JsonObject, key: &str) -> Result<Option<f64>, ConsorsOfficeError> {
    field(obj, key)
        .map(|v| match v {
            StrictJsonValue::Number(text) => text
                .parse::<f64>()
                .ok()
                .filter(|n| n.is_finite())
                .ok_or_else(|| invalid(format!("구조화 저장: '{key}'는 유한한 수여야 합니다."))),
            _ => Err(invalid(format!("구조화 저장: '{key}'는 숫자여야 합니다."))),
        })
        .transpose()
}

/// Cell format of the sheet editor (PD-084/PD-089): `{"bold","italic","underline","strike",
/// "sizePt","nf"}` and the look keys of `sheet_look_json` (`ha`, `va`, `wrap`, `bd`, PD-207); `sizePt` is 1 to 409 points and is stored with two decimals; `nf` is the
/// 1-based entry of the sheet's `numFmts` (`num_fmt_ids` holds the format id of each entry).
fn parse_cell_style(
    obj: &JsonObject,
    num_fmt_ids: &[u16],
    font_ids: &[u16],
    font_table: &mut FontTable,
) -> Result<CellStyle, ConsorsOfficeError> {
    let size_pt = opt_number(obj, "sizePt")?
        .map(|pt| {
            if (MIN_SIZE_PT..=MAX_SIZE_PT).contains(&pt) {
                Ok((pt * 100.0).round() / 100.0)
            } else {
                Err(invalid(format!(
                    "구조화 저장: 'sizePt'는 {MIN_SIZE_PT}~{MAX_SIZE_PT} 사이여야 합니다."
                )))
            }
        })
        .transpose()?;
    let num_fmt = match field(obj, "nf") {
        None => 0,
        Some(v) => v
            .as_u64()
            .and_then(|n| usize::try_from(n).ok())
            .filter(|&n| (1..=num_fmt_ids.len()).contains(&n))
            .map_or_else(
                || {
                    Err(invalid(
                        "구조화 저장: 'nf'가 'numFmts' 범위를 벗어났습니다.",
                    ))
                },
                |n| Ok(num_fmt_ids[n - 1]),
            )?,
    };
    let font = match field(obj, "fn") {
        Some(v) => v
            .as_u64()
            .and_then(|n| usize::try_from(n).ok())
            .filter(|&n| n <= font_ids.len())
            .map_or_else(
                || Err(invalid("구조화 저장: 'fn'이 'fonts' 범위를 벗어났습니다.")),
                |n| Ok(n.checked_sub(1).map_or(0, |at| font_ids[at])),
            )?,
        None => match opt_str(obj, "font")? {
            None | Some("") => 0,
            Some(raw) => {
                let Some(clean) = clean_font_name(raw) else {
                    return Err(invalid("구조화 저장: 올바르지 않은 셀 글꼴 이름입니다."));
                };
                let id = font_table.intern(clean);
                if id == 0 {
                    return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                        "글꼴 이름 수가 한도({MAX_FONT_FACES})를 초과했습니다."
                    )));
                }
                id
            }
        },
    };
    let mut style = CellStyle {
        bold: opt_bool(obj, "bold")?,
        italic: opt_bool(obj, "italic")?,
        underline: opt_bool(obj, "underline")?,
        strike: opt_bool(obj, "strike")?,
        size_pt,
        num_fmt,
        font,
        ..CellStyle::default()
    };
    parse_look(obj, &mut style)?;
    Ok(style)
}

/// `numFmts`: the sheet's format codes (at most `MAX_NUM_FMTS`, each within the code bounds).
/// Returns the table and the format id of each entry.
fn parse_num_fmts(
    items: &[StrictJsonValue],
) -> Result<(NumFmtTable, Vec<u16>), ConsorsOfficeError> {
    if items.len() > MAX_NUM_FMTS {
        return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
            "서식 코드 수가 한도({MAX_NUM_FMTS})를 초과했습니다."
        )));
    }
    let mut table = NumFmtTable::default();
    let mut ids = Vec::with_capacity(items.len());
    let mut seen: HashSet<&str> = HashSet::with_capacity(items.len());
    for item in items {
        let code = item
            .as_str()
            .filter(|code| code_within_bounds(code) && !is_general(code))
            .ok_or_else(|| invalid("구조화 저장: 서식 코드는 한도 안의 문자열이어야 합니다."))?;
        if !seen.insert(code) {
            return Err(invalid("구조화 저장: 'numFmts' 항목이 중복되었습니다."));
        }
        ids.push(table.intern(code));
    }
    Ok((table, ids))
}

/// `fonts`: the sheet's non-default font family names (at most `MAX_FONT_FACES`, each validated).
fn parse_sheet_fonts(
    items: &[StrictJsonValue],
) -> Result<(FontTable, Vec<u16>), ConsorsOfficeError> {
    if items.len() > MAX_FONT_FACES {
        return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
            "글꼴 이름 수가 한도({MAX_FONT_FACES})를 초과했습니다."
        )));
    }
    let mut table = FontTable::default();
    let mut ids = Vec::with_capacity(items.len());
    for item in items {
        let face = item
            .as_str()
            .and_then(clean_font_name)
            .ok_or_else(|| invalid("구조화 저장: 글꼴 이름은 한도 안의 문자열이어야 합니다."))?;
        ids.push(table.intern(face));
    }
    Ok((table, ids))
}

/// `columns`: `[{"index": 1-based column, "widthPx": 8..=2000}]`, at most one entry per column
/// of the sheet grid.
fn parse_columns(
    items: &[StrictJsonValue],
    budget: &mut Budget,
) -> Result<BTreeMap<u32, u32>, ConsorsOfficeError> {
    if items.len() > MAX_COLUMN_ENTRIES {
        return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
            "열 너비 항목 수가 한도({MAX_COLUMN_ENTRIES})를 초과했습니다."
        )));
    }
    let mut columns = BTreeMap::new();
    let mut seen_cols: HashSet<u32> = HashSet::with_capacity(items.len());
    for item in items {
        budget.take(1)?;
        let obj = as_object(item, "columns")?;
        let index = field(obj, "index")
            .and_then(StrictJsonValue::as_u64)
            .filter(|n| (1..=u64::from(OoxmlCodec::MAX_XLSX_COLS)).contains(n))
            .ok_or_else(|| invalid("구조화 저장: 열 'index'는 1~16384 정수여야 합니다."))?;
        let width = field(obj, "widthPx")
            .and_then(StrictJsonValue::as_u64)
            .filter(|n| (u64::from(MIN_COLUMN_PX)..=u64::from(MAX_COLUMN_PX)).contains(n))
            .ok_or_else(|| {
                invalid(format!(
                    "구조화 저장: 'widthPx'는 {MIN_COLUMN_PX}~{MAX_COLUMN_PX} 정수여야 합니다."
                ))
            })?;
        let col = index as u32 - 1;
        if !seen_cols.insert(col) {
            return Err(invalid("구조화 저장: 열 항목의 'index'가 중복되었습니다."));
        }
        columns.insert(col, width as u32);
    }
    Ok(columns)
}

pub(super) type ParsedSheets = (Vec<OdsUnpacked>, Vec<SheetStyling>);

pub(super) fn parse_sheets(
    items: &[StrictJsonValue],
    budget: &mut Budget,
    default_font: Option<&DefaultFont>,
    cell_styles: &std::sync::Arc<Vec<consorsoffice_formats::NamedCellStyle>>,
) -> Result<ParsedSheets, ConsorsOfficeError> {
    if items.len() > MAX_SHEETS {
        return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
            "시트 수가 한도({MAX_SHEETS})를 초과했습니다."
        )));
    }
    let mut sheets: Vec<OdsUnpacked> = Vec::with_capacity(items.len());
    let mut stylings: Vec<SheetStyling> = Vec::with_capacity(items.len());
    for item in items {
        let obj = as_object(item, "sheets")?;
        let name = opt_str(obj, "name")?.unwrap_or("").trim().to_string();
        if name.is_empty() {
            return Err(invalid("구조화 저장: 시트 이름이 비어 있습니다."));
        }
        if sheets
            .iter()
            .any(|(n, _)| WorkbookEngine::is_same_sheet_identity(n, &name))
        {
            return Err(invalid(format!(
                "구조화 저장: 시트 이름이 중복됩니다: {name}"
            )));
        }
        let mut cells: BTreeMap<(u32, u32), String> = BTreeMap::new();
        let mut seen_cells: HashSet<(u32, u32)> = HashSet::new();
        let mut styling = SheetStyling {
            default_font: default_font.cloned(),
            cell_styles: std::sync::Arc::clone(cell_styles),
            ..SheetStyling::default()
        };
        let (num_fmts, num_fmt_ids) = match field(obj, "numFmts") {
            Some(v) => parse_num_fmts(as_array(v, "numFmts")?)?,
            None => (NumFmtTable::default(), Vec::new()),
        };
        let (mut font_table, font_ids) = match field(obj, "fonts") {
            Some(v) => parse_sheet_fonts(as_array(v, "fonts")?)?,
            None => (FontTable::default(), Vec::new()),
        };
        styling.num_fmts = num_fmts.finish().0;
        if let Some(v) = field(obj, "cells") {
            for cell_v in as_array(v, "cells")? {
                budget.take(1)?;
                let cell = as_object(cell_v, "cells")?;
                let a1 = opt_str(cell, "ref")?.unwrap_or("");
                let coord = PackedCellCoordinate::parse_a1(a1.trim())
                    .map_err(|_| invalid(format!("구조화 저장: 잘못된 셀 주소 '{a1}'")))?;
                let key = (coord.row(), coord.col());
                if !seen_cells.insert(key) {
                    return Err(invalid(format!(
                        "구조화 저장: 셀 주소 '{a1}'이 중복됩니다."
                    )));
                }
                if let Some(style_v) = field(cell, "style") {
                    let style_obj = as_object(style_v, "style")?;
                    let mut style =
                        parse_cell_style(style_obj, &num_fmt_ids, &font_ids, &mut font_table)?;
                    style.cell_style = crate::sheet_cell_styles_json::parse_cell_style_ref(
                        style_obj,
                        cell_styles.len(),
                    )?;
                    if !style.is_plain() {
                        styling.cells.insert(key, style);
                    }
                }
                let raw = opt_str(cell, "raw")?.unwrap_or("");
                let explicit_kind = match opt_str(cell, "t")? {
                    None => None,
                    Some(tag) => Some(
                        consorsoffice_formats::CellValueKind::from_tag(tag).ok_or_else(|| {
                            invalid(format!("구조화 저장: 알 수 없는 셀 타입 '{tag}'"))
                        })?,
                    ),
                };
                if !raw.is_empty() {
                    if let Some(kind) = explicit_kind {
                        styling.set_cell_kind(key.0, key.1, raw, kind);
                    }
                    if let Some(ph_val) = field(cell, "ph") {
                        if let Some(ph) =
                            crate::sheet_phonetic_json::parse_cell_phonetic_json(ph_val, raw)?
                        {
                            styling.set_cell_phonetic(key.0, key.1, raw, ph);
                        }
                    }
                    cells.insert(key, raw.to_string());
                }
            }
        }
        styling.fonts = font_table.finish().0;
        if let Some(v) = field(obj, "columns") {
            styling.columns = parse_columns(as_array(v, "columns")?, budget)?;
        }
        if let Some(v) = field(obj, "rules") {
            styling.rules = crate::sheet_rules_json::parse_rules(v)?;
        }
        if let Some(v) = field(obj, "links") {
            styling.links = crate::sheet_links_json::parse_links(v)?;
        }
        crate::sheet_layout_json::parse_layout(obj, &mut styling)?;
        sheets.push((
            name,
            cells.into_iter().map(|((r, c), raw)| (r, c, raw)).collect(),
        ));
        stylings.push(styling);
    }
    Ok((sheets, stylings))
}
