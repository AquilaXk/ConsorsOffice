//! JSON serialization and zero-copy RPC parsing helpers for sheet session actions.

use std::borrow::Cow;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::fmt::Write as _;
use std::time::{Duration, Instant};

use crate::sheet_rules_json::visuals_json;
use crate::sheet_session::{
    applied_json, parse_changes, registry, session_id, EXPIRED, LIMITS, REFUSED,
};
use crate::ConsorsOfficeIpcRouter;
use consorsoffice_formats::sheet_engine::{
    collect_formula_refs, serial_to_ymd_current_system, validate_formula_syntax, Axis, AxisBudget,
    AxisEdit, CellRange, ChangedCell, EditKind, EvaluatedCellValue, FormulaError,
    PackedCellCoordinate, ParsedFormula, RecalcOutcome, RecalcSession, TypedCellChange,
};
use consorsoffice_formats::{
    numeric_cell_value, parse_strict_json_borrowed, sheet_name_problem, CellBox, CellValueKind,
    ConsorsOfficeError, StrictJsonBorrow, StrictJsonValue,
};

pub(crate) fn parse_cell_kind_tag(
    tag: Option<&str>,
) -> Result<Option<CellValueKind>, ConsorsOfficeError> {
    tag.map(|t| {
        CellValueKind::from_tag(t).ok_or_else(|| {
            ConsorsOfficeError::InvalidArgument(format!("알 수 없는 셀 타입 태그입니다: '{t}'"))
        })
    })
    .transpose()
}

fn borrow_opt_str<'a, 'b>(
    entries: &'b [(Cow<'a, str>, StrictJsonBorrow<'a>)],
    key: &str,
) -> Result<Option<&'b str>, ConsorsOfficeError> {
    match StrictJsonBorrow::get_field(entries, key) {
        None | Some(StrictJsonBorrow::Null) => Ok(None),
        Some(StrictJsonBorrow::Str(s)) => Ok(Some(s.as_ref())),
        Some(_) => Err(ConsorsOfficeError::InvalidArgument(format!(
            "JSON 필드 '{key}'는 문자열이어야 합니다."
        ))),
    }
}

fn borrow_session_id<'a, 'b>(
    entries: &'b [(Cow<'a, str>, StrictJsonBorrow<'a>)],
) -> Result<&'b str, ConsorsOfficeError> {
    borrow_opt_str(entries, "session")?
        .filter(|id| !id.is_empty())
        .ok_or_else(|| {
            ConsorsOfficeError::InvalidArgument("JSON 'session' 필드가 필요합니다.".to_string())
        })
}

fn parse_borrowed_changes<'a>(
    entries: Vec<(Cow<'a, str>, StrictJsonBorrow<'a>)>,
) -> Result<(String, bool, Vec<TypedCellChange>), ConsorsOfficeError> {
    let mut session = None;
    let mut recalc = true;
    let mut changes_val = None;
    for (k, v) in entries {
        match k.as_ref() {
            "session" => match v {
                StrictJsonBorrow::Str(s) if !s.is_empty() => session = Some(s.into_owned()),
                StrictJsonBorrow::Null | StrictJsonBorrow::Str(_) => {}
                _ => {
                    return Err(ConsorsOfficeError::InvalidArgument(
                        "JSON 필드 'session'는 문자열이어야 합니다.".to_string(),
                    ))
                }
            },
            "recalc" => {
                if matches!(v, StrictJsonBorrow::Bool(false)) {
                    recalc = false;
                }
            }
            "changes" => changes_val = Some(v),
            _ => {}
        }
    }
    let id = session.ok_or_else(|| {
        ConsorsOfficeError::InvalidArgument("JSON 'session' 필드가 필요합니다.".to_string())
    })?;
    let Some(items_val) = changes_val else {
        return Ok((id, recalc, Vec::new()));
    };
    let StrictJsonBorrow::Array(items) = items_val else {
        return Err(ConsorsOfficeError::InvalidArgument(
            "JSON 'changes' 필드는 배열이어야 합니다.".to_string(),
        ));
    };
    let mut out = Vec::with_capacity(items.len());
    for item in items {
        let StrictJsonBorrow::Object(fields) = item else {
            return Err(ConsorsOfficeError::InvalidArgument(
                "JSON 'changes' 항목은 객체여야 합니다.".to_string(),
            ));
        };
        let mut sheet: Option<Cow<'a, str>> = None;
        let mut cell: Option<Cow<'a, str>> = None;
        let mut raw = String::new();
        let mut kind: Option<CellValueKind> = None;
        let mut ph_raw: Option<Cow<'a, str>> = None;
        for (fk, fv) in fields {
            match fk.as_ref() {
                "sheet" => match fv {
                    StrictJsonBorrow::Null => {}
                    StrictJsonBorrow::Str(s) => sheet = Some(s),
                    _ => {
                        return Err(ConsorsOfficeError::InvalidArgument(
                            "JSON 필드 'sheet'는 문자열이어야 합니다.".to_string(),
                        ))
                    }
                },
                "cell" => match fv {
                    StrictJsonBorrow::Null => {}
                    StrictJsonBorrow::Str(s) => cell = Some(s),
                    _ => {
                        return Err(ConsorsOfficeError::InvalidArgument(
                            "JSON 필드 'cell'는 문자열이어야 합니다.".to_string(),
                        ))
                    }
                },
                "value" => {
                    raw = fv.into_scalar_string().ok_or_else(|| {
                        ConsorsOfficeError::InvalidArgument(
                            "JSON 셀 'value'는 문자열·숫자·불리언·null 스칼라여야 합니다."
                                .to_string(),
                        )
                    })?;
                }
                "t" => match fv {
                    StrictJsonBorrow::Null => {}
                    StrictJsonBorrow::Str(s) => kind = parse_cell_kind_tag(Some(s.as_ref()))?,
                    _ => {
                        return Err(ConsorsOfficeError::InvalidArgument(
                            "JSON 필드 't'는 문자열이어야 합니다.".to_string(),
                        ))
                    }
                },
                "ph" => match fv {
                    StrictJsonBorrow::Null => {}
                    StrictJsonBorrow::Str(s) => ph_raw = Some(s),
                    _ => {
                        return Err(ConsorsOfficeError::InvalidArgument(
                            "JSON 필드 'ph'는 문자열이어야 합니다.".to_string(),
                        ))
                    }
                },
                _ => {}
            }
        }
        let coord = PackedCellCoordinate::parse_a1(cell.as_deref().unwrap_or("").trim())?;
        let sheet_owned = match sheet {
            Some(s) if !s.is_empty() => s.into_owned(),
            _ => String::new(),
        };
        let phonetic = crate::sheet_phonetic_json::checked_eval_phonetic(ph_raw.as_deref())?;
        out.push(TypedCellChange {
            sheet: sheet_owned,
            coord,
            raw,
            kind,
            phonetic,
        });
    }
    Ok((id, recalc, out))
}

/// Zero-copy fast path for high-volume stateful sheet RPC actions (`open`, `apply`, `close`).
pub(crate) fn try_fast_sheet_session_borrowed(
    payload: &str,
    owner: &str,
) -> Result<Option<String>, ConsorsOfficeError> {
    if !payload.contains("\"sessionAction\"") {
        return Ok(None);
    }
    let root = parse_strict_json_borrowed(payload)?;
    let StrictJsonBorrow::Object(entries) = root else {
        return Err(ConsorsOfficeError::InvalidArgument(
            "RPC JSON 페이로드 루트는 객체여야 합니다.".to_string(),
        ));
    };
    let Some(action) = borrow_opt_str(&entries, "sessionAction")? else {
        return Ok(None);
    };
    // The request calculates in the workbook's date system (PD-264).
    let _date_system = consorsoffice_formats::sheet_engine::enter_date_system(matches!(
        StrictJsonBorrow::get_field(&entries, "date1904"),
        Some(StrictJsonBorrow::Bool(true))
    ));
    let _calc_options = crate::sheet_calc_options_json::enter_from_borrowed(&entries)?;
    match action {
        "open" => {
            let items = StrictJsonBorrow::get_field(&entries, "sheets")
                .and_then(StrictJsonBorrow::as_array)
                .ok_or_else(|| {
                    ConsorsOfficeError::InvalidArgument(
                        "JSON 'sheets' 필드는 문자열 배열이어야 합니다.".to_string(),
                    )
                })?;
            let sheets = items
                .iter()
                .map(|item| {
                    item.as_str()
                        .filter(|n| !n.trim().is_empty())
                        .map(ToString::to_string)
                        .ok_or_else(|| {
                            ConsorsOfficeError::InvalidArgument(
                                "JSON 'sheets' 항목은 비어 있지 않은 문자열이어야 합니다."
                                    .to_string(),
                            )
                        })
                })
                .collect::<Result<Vec<_>, _>>()?;
            match registry().open(&sheets, owner, Instant::now()) {
                Ok(id) => Ok(Some(format!("{{\"session\":\"{id}\"}}"))),
                Err(ConsorsOfficeError::ResourceBudgetExceeded(_)) => Ok(Some(REFUSED.to_string())),
                Err(err) => Err(err),
            }
        }
        "apply" => {
            let (id, recalc, changes) = parse_borrowed_changes(entries)?;
            match registry().apply_typed(&id, owner, &changes, recalc, Instant::now()) {
                Ok(applied) => Ok(Some(applied_json(applied))),
                Err(ConsorsOfficeError::ResourceBudgetExceeded(_)) => Ok(Some(REFUSED.to_string())),
                Err(err) => Err(err),
            }
        }
        "close" => {
            let id = borrow_session_id(&entries)?;
            let closed = registry().close(id, owner);
            Ok(Some(format!("{{\"closed\":{closed}}}")))
        }
        _ => Ok(None),
    }
}

/// `[{"sheet","cell","value"}, ...]` for the formula cells of `changed`.
pub(crate) fn write_changed(out: &mut String, session: &RecalcSession, changed: &[ChangedCell]) {
    out.push('[');
    if !changed.is_empty() {
        let escaped_sheets: Vec<String> = session
            .sheet_names()
            .map(ConsorsOfficeIpcRouter::escape_json_str)
            .collect();
        for (i, c) in changed.iter().enumerate() {
            if i > 0 {
                out.push(',');
            }
            out.push_str("{\"sheet\":\"");
            if let Some(sh) = escaped_sheets.get(c.sheet) {
                out.push_str(sh);
            }
            out.push_str("\",\"cell\":\"");
            c.coord.write_a1(out);
            out.push_str("\",\"value\":\"");
            match &c.value {
                EvaluatedCellValue::Empty => {}
                EvaluatedCellValue::Boolean(b) => out.push_str(if *b { "TRUE" } else { "FALSE" }),
                EvaluatedCellValue::Error(e) => out.push_str(e.code()),
                EvaluatedCellValue::Text(s) => ConsorsOfficeIpcRouter::escape_json_into(out, s),
                EvaluatedCellValue::Number(_) => {
                    let num_str = c.value.to_display_string();
                    out.push_str(&num_str);
                }
            }
            if c.hyperlink {
                out.push_str("\",\"link\":true}");
            } else {
                out.push_str("\"}");
            }
        }
    }
    out.push(']');
}

/// `,"spills":[{"sheet","cell","rows","cols","blocked"}, ...]` for the arrays whose area changed in the
/// recalculation (`rows` is 0 when the formula no longer spills); nothing when none did (PD-217).
pub(crate) fn spills_field(session: &RecalcSession, outcome: &RecalcOutcome) -> String {
    if outcome.spills.is_empty() {
        return String::new();
    }
    let escaped_sheets: Vec<String> = session
        .sheet_names()
        .map(ConsorsOfficeIpcRouter::escape_json_str)
        .collect();
    let mut out = String::with_capacity(16 + outcome.spills.len() * 56);
    out.push_str(",\"spills\":[");
    for (i, spill) in outcome.spills.iter().enumerate() {
        if i > 0 {
            out.push(',');
        }
        out.push_str("{\"sheet\":\"");
        if let Some(sh) = escaped_sheets.get(spill.sheet) {
            out.push_str(sh);
        }
        out.push_str("\",\"cell\":\"");
        spill.anchor.write_a1(&mut out);
        let _ = write!(
            out,
            "\",\"rows\":{},\"cols\":{},\"blocked\":{}}}",
            spill.rows, spill.cols, spill.blocked
        );
    }
    out.push(']');
    out
}

/// `,"timedOut":true,"pending":n` when the recalculation ran out of time: `pending` formulas keep the
/// value the page shows and are computed by the next `apply` (the page sends one without changes).
pub(crate) fn timed_out_field(outcome: &RecalcOutcome) -> String {
    if outcome.timed_out {
        format!(",\"timedOut\":true,\"pending\":{}", outcome.pending)
    } else {
        String::new()
    }
}

/// The answer to an `apply` that recalculated: the changed formula cells, `circular`, the cells whose
/// conditional formatting changed and the sheets that lost their rules.
pub(crate) fn recalc_answer(
    id: &str,
    session: &mut RecalcSession,
    changes: &[TypedCellChange],
    outcome: &RecalcOutcome,
) -> String {
    let mut out = String::with_capacity(64 + outcome.changed.len() * 40);
    out.push_str(&format!("{{\"session\":\"{id}\",\"changed\":"));
    write_changed(&mut out, session, &outcome.changed);
    out.push_str(&format!(
        ",\"circular\":{},\"recomputed\":{}",
        outcome.circular, outcome.recomputed
    ));
    out.push_str(&timed_out_field(outcome));
    out.push_str(&spills_field(session, outcome));
    let rule_updates = session.rule_updates_typed(changes, outcome);
    if !rule_updates.changed.is_empty() {
        out.push_str(",\"cf\":[");
        for (i, (sheet, visuals)) in rule_updates.changed.iter().enumerate() {
            if i > 0 {
                out.push(',');
            }
            let name = ConsorsOfficeIpcRouter::escape_json_str(
                session.sheet_name(*sheet).unwrap_or_default(),
            );
            let packed = visuals_json(visuals);
            out.push_str(&format!("{{\"sheet\":\"{name}\",{}", &packed[1..]));
        }
        out.push(']');
    }
    if !rule_updates.dropped.is_empty() {
        let names: Vec<String> = rule_updates
            .dropped
            .iter()
            .map(|&i| {
                format!(
                    "\"{}\"",
                    ConsorsOfficeIpcRouter::escape_json_str(
                        session.sheet_name(i).unwrap_or_default()
                    )
                )
            })
            .collect();
        out.push_str(&format!(",\"cfDropped\":[{}]", names.join(",")));
    }
    out.push('}');
    out
}

const MAX_DRY_RUN_CHANGES: usize = 250_000;
const MAX_DRY_RUN_TIME_MS: u64 = 500;
const MAX_DRY_RUN_OPS: usize = 64;
const MAX_ERROR_SAMPLES: usize = 64;
const MAX_SAMPLE_DIFF: usize = 32;
const MAX_COERCION_WARNINGS: usize = 64;
const MAX_DELTA_LIMIT: usize = 4_096;
const DEFAULT_DELTA_LIMIT: usize = 1_024;
const MAX_VIEWPORT_CELLS: usize = 4_096;
const MAX_EXCLUDE_REFS: usize = 16_384;
const MAX_SHEET_ROW_IDX: u32 = 1_048_575;
const MAX_SHEET_COL_IDX: u32 = 16_383;
const MIN_SHEET_SUMMARY_BYTES: usize = 256;
const MAX_SHEET_SUMMARY_BYTES: usize = 1_536;
const MAX_SUMMARY_UNIQUE_TRACK: usize = 64;
const MAX_SUMMARY_SAMPLE_ROWS: usize = 5;
const MAX_SUMMARY_OUTLIERS: usize = 5;

struct ErrorSample {
    sheet: String,
    cell: String,
    error: String,
}

struct CoercionWarning {
    sheet: String,
    cell: String,
    original: String,
    reason: String,
}

struct SampleDiffEntry {
    sheet: String,
    cell: String,
    before: String,
    after: String,
    raw: String,
}

struct SheetBounds {
    sheet: String,
    row0: u32,
    col0: u32,
    row1: u32,
    col1: u32,
}

impl SheetBounds {
    fn write_json(&self, out: &mut String) {
        let start = PackedCellCoordinate::new(self.row0, self.col0)
            .map(|c| c.to_a1())
            .unwrap_or_default();
        let end = PackedCellCoordinate::new(self.row1, self.col1)
            .map(|c| c.to_a1())
            .unwrap_or_default();
        let range = if start == end {
            start
        } else {
            format!("{start}:{end}")
        };
        out.push_str("{\"sheet\":\"");
        ConsorsOfficeIpcRouter::escape_json_into(out, &self.sheet);
        out.push_str("\",\"range\":\"");
        ConsorsOfficeIpcRouter::escape_json_into(out, &range);
        let _ = write!(
            out,
            "\",\"row0\":{},\"col0\":{},\"row1\":{},\"col1\":{}}}",
            self.row0, self.col0, self.row1, self.col1
        );
    }
}

struct BoundsTracker {
    sheets: Vec<SheetBounds>,
}

impl BoundsTracker {
    fn new() -> Self {
        Self { sheets: Vec::new() }
    }

    fn include(&mut self, sheet: &str, coord: PackedCellCoordinate) {
        if sheet.is_empty() {
            return;
        }
        let (r, c) = (coord.row(), coord.col());
        if let Some(existing) = self
            .sheets
            .iter_mut()
            .find(|b| b.sheet.eq_ignore_ascii_case(sheet))
        {
            existing.row0 = existing.row0.min(r);
            existing.col0 = existing.col0.min(c);
            existing.row1 = existing.row1.max(r);
            existing.col1 = existing.col1.max(c);
        } else {
            self.sheets.push(SheetBounds {
                sheet: sheet.to_string(),
                row0: r,
                col0: c,
                row1: r,
                col1: c,
            });
        }
    }

    fn write_json(&self, out: &mut String) {
        match self.sheets.first() {
            Some(primary) => primary.write_json(out),
            None => out.push_str("null"),
        }
    }

    fn write_all_json(&self, out: &mut String) {
        out.push('[');
        for (i, bounds) in self.sheets.iter().enumerate() {
            if i > 0 {
                out.push(',');
            }
            bounds.write_json(out);
        }
        out.push(']');
    }
}

struct VectorOpGuards {
    compare_column: Option<u32>,
    visible_rows_only: Option<bool>,
    explicit_hidden_rows: Vec<(u32, u32)>,
    exclude_refs: HashSet<(Option<String>, PackedCellCoordinate)>,
}

enum VectorOpSpec {
    ApplyRangeFormula {
        sheet: String,
        range: CellRange,
        formula: String,
        guards: VectorOpGuards,
    },
    NormalizeColumn {
        sheet: String,
        range: CellRange,
        normalizer: String,
        target_unit: Option<String>,
        guards: VectorOpGuards,
    },
    UnmergeFill {
        sheet: String,
        range: CellRange,
        explicit_merges: Option<Vec<CellBox>>,
        guards: VectorOpGuards,
    },
    MergeBySchema {
        source_sheets: Vec<String>,
        target_sheet: String,
        header_aliases: Vec<(String, Vec<String>)>,
        deduplicate_by: Option<String>,
        include_source_col: bool,
    },
}

fn parse_compare_column_opt(
    obj: &[(String, StrictJsonValue)],
    outer: Option<&[(String, StrictJsonValue)]>,
) -> Result<Option<u32>, ConsorsOfficeError> {
    let raw_val = StrictJsonValue::get_field(obj, "compareColumn")
        .or_else(|| outer.and_then(|o| StrictJsonValue::get_field(o, "compareColumn")));
    let Some(val) = raw_val.filter(|v| !matches!(v, StrictJsonValue::Null)) else {
        return Ok(None);
    };
    let s = val
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| {
            ConsorsOfficeError::InvalidArgument(
                "'compareColumn'은 유효한 열 문자(예: 'D')여야 합니다.".to_string(),
            )
        })?;
    if s.len() > 3 || !s.bytes().all(|b| b.is_ascii_alphabetic()) {
        return Err(ConsorsOfficeError::InvalidArgument(format!(
            "유효하지 않은 비교 열 이름입니다: '{s}'"
        )));
    }
    let upper = s.to_ascii_uppercase();
    let coord = PackedCellCoordinate::parse_a1(&format!("{upper}1"))?;
    Ok(Some(coord.col()))
}

pub(crate) fn normalize_row_runs(mut runs: Vec<(u32, u32)>) -> Vec<(u32, u32)> {
    if runs.len() <= 1 {
        return runs;
    }
    runs.sort_unstable_by_key(|&(a, b)| (a, b));
    let mut merged: Vec<(u32, u32)> = Vec::with_capacity(runs.len());
    for (r0, r1) in runs {
        if let Some(last) = merged.last_mut() {
            if r0 <= last.1.saturating_add(1) {
                if r1 > last.1 {
                    last.1 = r1;
                }
                continue;
            }
        }
        merged.push((r0, r1));
    }
    merged
}

type VectorHiddenRows = (Option<bool>, Vec<(u32, u32)>);

fn parse_vector_hidden_rows(
    obj: &[(String, StrictJsonValue)],
    outer: Option<&[(String, StrictJsonValue)]>,
) -> Result<VectorHiddenRows, ConsorsOfficeError> {
    let raw_hidden = StrictJsonValue::get_field(obj, "hiddenRows")
        .or_else(|| outer.and_then(|o| StrictJsonValue::get_field(o, "hiddenRows")));
    let explicit = match raw_hidden.filter(|v| !matches!(v, StrictJsonValue::Null)) {
        None => Vec::new(),
        Some(StrictJsonValue::Object(_)) => {
            let (h, f) = crate::sheet_layout_json::parse_engine_hidden_rows(
                raw_hidden.unwrap_or(&StrictJsonValue::Null),
            )?;
            let mut merged = Vec::with_capacity(h.len() + f.len());
            merged.extend(h);
            merged.extend(f);
            normalize_row_runs(merged)
        }
        Some(StrictJsonValue::Array(items)) => {
            if items.len() > MAX_DRY_RUN_CHANGES {
                return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                    "hiddenRows 항목 수({})가 상한({MAX_DRY_RUN_CHANGES}개)을 초과했습니다.",
                    items.len()
                )));
            }
            let mut runs = Vec::with_capacity(items.len());
            for item in items {
                if let Some(pair) = item.as_array() {
                    if pair.len() != 2 {
                        return Err(ConsorsOfficeError::InvalidArgument(
                            "hiddenRows 범위 항목은 [시작행, 끝행] 배열이어야 합니다.".to_string(),
                        ));
                    }
                    let a = pair[0]
                        .as_u64()
                        .and_then(|n| u32::try_from(n).ok())
                        .filter(|&n| (1..=MAX_SHEET_ROW_IDX + 1).contains(&n))
                        .ok_or_else(|| {
                            ConsorsOfficeError::InvalidArgument(
                                "hiddenRows 행 번호는 1..=1048576 범위여야 합니다.".to_string(),
                            )
                        })?;
                    let b = pair[1]
                        .as_u64()
                        .and_then(|n| u32::try_from(n).ok())
                        .filter(|&n| (1..=MAX_SHEET_ROW_IDX + 1).contains(&n))
                        .ok_or_else(|| {
                            ConsorsOfficeError::InvalidArgument(
                                "hiddenRows 행 번호는 1..=1048576 범위여야 합니다.".to_string(),
                            )
                        })?;
                    if a > b {
                        return Err(ConsorsOfficeError::InvalidArgument(
                            "hiddenRows 범위의 시작 행이 끝 행보다 클 수 없습니다.".to_string(),
                        ));
                    }
                    runs.push((a - 1, b - 1));
                } else if let Some(row1) = item.as_u64().and_then(|n| u32::try_from(n).ok()) {
                    if row1 == 0 || row1 > MAX_SHEET_ROW_IDX + 1 {
                        return Err(ConsorsOfficeError::InvalidArgument(
                            "hiddenRows 행 번호는 1..=1048576 범위여야 합니다.".to_string(),
                        ));
                    }
                    runs.push((row1 - 1, row1 - 1));
                } else {
                    return Err(ConsorsOfficeError::InvalidArgument(
                        "hiddenRows 항목은 1-기반 행 번호 또는 [시작, 끝] 쌍이어야 합니다."
                            .to_string(),
                    ));
                }
            }
            normalize_row_runs(runs)
        }
        Some(_) => {
            return Err(ConsorsOfficeError::InvalidArgument(
                "'hiddenRows'는 배열 또는 {hidden, filtered} 객체여야 합니다.".to_string(),
            ))
        }
    };
    let explicit_vis = StrictJsonValue::get_field(obj, "visibleRowsOnly")
        .or_else(|| outer.and_then(|o| StrictJsonValue::get_field(o, "visibleRowsOnly")))
        .filter(|v| !matches!(v, StrictJsonValue::Null));
    let visible_rows_only = match explicit_vis {
        Some(StrictJsonValue::Bool(b)) => Some(*b),
        Some(_) => {
            return Err(ConsorsOfficeError::InvalidArgument(
                "'visibleRowsOnly'는 불리언이어야 합니다.".to_string(),
            ))
        }
        None => None,
    };
    Ok((visible_rows_only, explicit))
}

fn parse_exclude_refs(
    obj: &[(String, StrictJsonValue)],
    outer: Option<&[(String, StrictJsonValue)]>,
) -> Result<HashSet<(Option<String>, PackedCellCoordinate)>, ConsorsOfficeError> {
    let raw = StrictJsonValue::get_field(obj, "excludeRefs")
        .or_else(|| outer.and_then(|o| StrictJsonValue::get_field(o, "excludeRefs")));
    let Some(val) = raw.filter(|v| !matches!(v, StrictJsonValue::Null)) else {
        return Ok(HashSet::new());
    };
    let arr = val.as_array().ok_or_else(|| {
        ConsorsOfficeError::InvalidArgument("'excludeRefs'는 문자열 배열이어야 합니다.".to_string())
    })?;
    if arr.len() > MAX_EXCLUDE_REFS {
        return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
            "excludeRefs 항목 수({})가 상한({MAX_EXCLUDE_REFS}개)을 초과했습니다.",
            arr.len()
        )));
    }
    let mut set = HashSet::with_capacity(arr.len());
    for item in arr {
        let s = item
            .as_str()
            .map(str::trim)
            .filter(|s| !s.is_empty() && s.len() <= 160)
            .ok_or_else(|| {
                ConsorsOfficeError::InvalidArgument(
                    "excludeRefs 항목은 비어 있지 않은 셀 참조 문자열이어야 합니다.".to_string(),
                )
            })?;
        let (sheet_opt, cell_part) = match s.rsplit_once('!') {
            Some((sh, cell)) => {
                let unquoted = sh
                    .trim()
                    .strip_prefix('\'')
                    .and_then(|t| t.strip_suffix('\''))
                    .map(|t| t.replace("''", "'"))
                    .unwrap_or_else(|| sh.trim().to_string());
                if unquoted.is_empty() {
                    return Err(ConsorsOfficeError::InvalidArgument(format!(
                        "유효하지 않은 제외 참조입니다: '{s}'"
                    )));
                }
                (Some(unquoted.to_ascii_lowercase()), cell.trim())
            }
            None => (None, s),
        };
        let coord = PackedCellCoordinate::parse_a1(cell_part)?;
        set.insert((sheet_opt, coord));
    }
    Ok(set)
}

fn parse_vector_guards(
    obj: &[(String, StrictJsonValue)],
    outer: Option<&[(String, StrictJsonValue)]>,
) -> Result<VectorOpGuards, ConsorsOfficeError> {
    let compare_column = parse_compare_column_opt(obj, outer)?;
    let (visible_rows_only, explicit_hidden_rows) = parse_vector_hidden_rows(obj, outer)?;
    let exclude_refs = parse_exclude_refs(obj, outer)?;
    Ok(VectorOpGuards {
        compare_column,
        visible_rows_only,
        explicit_hidden_rows,
        exclude_refs,
    })
}

fn is_row_in_runs(row: u32, runs: &[(u32, u32)]) -> bool {
    let idx = runs.partition_point(|&(r0, _)| r0 <= row);
    idx > 0 && row <= runs[idx - 1].1
}

fn is_ref_excluded(
    sheet_lower: &str,
    coord: PackedCellCoordinate,
    exclude_refs: &HashSet<(Option<String>, PackedCellCoordinate)>,
) -> bool {
    if exclude_refs.is_empty() {
        return false;
    }
    exclude_refs.contains(&(None, coord))
        || exclude_refs.contains(&(Some(sheet_lower.to_string()), coord))
}

fn parse_vector_range(raw: &str) -> Result<CellRange, ConsorsOfficeError> {
    let t = raw.trim();
    if t.is_empty() || t.len() > 40 || !t.bytes().all(|b| b.is_ascii_alphanumeric() || b == b':') {
        return Err(ConsorsOfficeError::InvalidArgument(format!(
            "유효하지 않은 셀 범위입니다: '{raw}'"
        )));
    }
    let range = CellRange::parse(t)?;
    if range.cell_count() == 0 || range.cell_count() > MAX_DRY_RUN_CHANGES {
        return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
            "벡터 연산 범위 셀 수({})가 허용 상한({MAX_DRY_RUN_CHANGES}개)을 초과했습니다.",
            range.cell_count()
        )));
    }
    Ok(range)
}

fn parse_vector_op_spec(
    obj: &[(String, StrictJsonValue)],
    outer: Option<&[(String, StrictJsonValue)]>,
    default_sheet: &str,
) -> Result<VectorOpSpec, ConsorsOfficeError> {
    let op_raw = ConsorsOfficeIpcRouter::optional_json_str(obj, "op")?
        .or(ConsorsOfficeIpcRouter::optional_json_str(obj, "kind")?)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| {
            ConsorsOfficeError::InvalidArgument(
                "벡터 연산 'op' 또는 'kind'가 필요합니다.".to_string(),
            )
        })?;
    let sheet = ConsorsOfficeIpcRouter::optional_json_str(obj, "sheet")?
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(default_sheet)
        .to_string();
    match op_raw {
        "apply_range_formula" | "sheet.apply_range_formula" => {
            let range_str =
                ConsorsOfficeIpcRouter::optional_json_str(obj, "range")?.ok_or_else(|| {
                    ConsorsOfficeError::InvalidArgument(
                        "apply_range_formula에는 'range' 필드가 필요합니다.".to_string(),
                    )
                })?;
            let range = parse_vector_range(range_str)?;
            let formula = ConsorsOfficeIpcRouter::optional_json_str(obj, "formula")?
                .map(str::trim)
                .filter(|s| s.starts_with('=') && s.len() >= 2 && s.len() <= 4_096)
                .ok_or_else(|| {
                    ConsorsOfficeError::InvalidArgument(
                        "apply_range_formula의 'formula'는 '='로 시작하는 유효한 수식이어야 합니다."
                            .to_string(),
                    )
                })?;
            if formula.chars().any(char::is_control) {
                return Err(ConsorsOfficeError::InvalidArgument(
                    "수식에 제어 문자를 포함할 수 없습니다.".to_string(),
                ));
            }
            validate_formula_syntax(formula).map_err(|err| {
                ConsorsOfficeError::InvalidArgument(format!("수식 구문 오류입니다: {err}"))
            })?;
            let guards = parse_vector_guards(obj, outer)?;
            Ok(VectorOpSpec::ApplyRangeFormula {
                sheet,
                range,
                formula: formula.to_string(),
                guards,
            })
        }
        "normalize_column" | "sheet.normalize_column" => {
            let range_str =
                ConsorsOfficeIpcRouter::optional_json_str(obj, "range")?.ok_or_else(|| {
                    ConsorsOfficeError::InvalidArgument(
                        "normalize_column에는 'range' 필드가 필요합니다.".to_string(),
                    )
                })?;
            let range = parse_vector_range(range_str)?;
            let normalizer = ConsorsOfficeIpcRouter::optional_json_str(obj, "normalizer")?
                .map(str::trim)
                .ok_or_else(|| {
                    ConsorsOfficeError::InvalidArgument(
                        "normalize_column에는 'normalizer' 필드가 필요합니다.".to_string(),
                    )
                })?;
            if !matches!(
                normalizer,
                "trim_whitespace"
                    | "collapse_spaces"
                    | "date_iso"
                    | "number_clean"
                    | "uppercase"
                    | "lowercase"
                    | "phone_kr"
            ) {
                return Err(ConsorsOfficeError::InvalidArgument(format!(
                    "지원하지 않는 정규화 규칙입니다: '{normalizer}'"
                )));
            }
            let target_unit = match ConsorsOfficeIpcRouter::optional_json_str(obj, "targetUnit")?
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                None => None,
                Some(raw) => match raw.to_ascii_lowercase().as_str() {
                    "won" | "원" => Some("won".to_string()),
                    "thousand" | "천원" => Some("thousand".to_string()),
                    "million" | "백만원" => Some("million".to_string()),
                    "hundred_million" | "억원" => Some("hundred_million".to_string()),
                    _ => {
                        return Err(ConsorsOfficeError::InvalidArgument(format!(
                            "지원하지 않는 목표 단위입니다: '{raw}'"
                        )))
                    }
                },
            };
            let guards = parse_vector_guards(obj, outer)?;
            Ok(VectorOpSpec::NormalizeColumn {
                sheet,
                range,
                normalizer: normalizer.to_string(),
                target_unit,
                guards,
            })
        }
        "unmerge_fill" | "sheet.unmerge_fill" => {
            let range_str =
                ConsorsOfficeIpcRouter::optional_json_str(obj, "range")?.ok_or_else(|| {
                    ConsorsOfficeError::InvalidArgument(
                        "unmerge_fill에는 'range' 필드가 필요합니다.".to_string(),
                    )
                })?;
            let range = parse_vector_range(range_str)?;
            let explicit_merges = match StrictJsonValue::get_field(obj, "merges")
                .or_else(|| outer.and_then(|o| StrictJsonValue::get_field(o, "merges")))
                .filter(|v| !matches!(v, StrictJsonValue::Null))
            {
                Some(v) => Some(crate::sheet_layout_json::parse_merges(v)?),
                None => None,
            };
            let guards = parse_vector_guards(obj, outer)?;
            Ok(VectorOpSpec::UnmergeFill {
                sheet,
                range,
                explicit_merges,
                guards,
            })
        }
        "merge_by_schema" | "sheet.merge_by_schema" => {
            let arr = StrictJsonValue::get_field(obj, "sourceSheets")
                .and_then(StrictJsonValue::as_array)
                .ok_or_else(|| {
                    ConsorsOfficeError::InvalidArgument(
                        "merge_by_schema에는 'sourceSheets' 배열이 필요합니다.".to_string(),
                    )
                })?;
            if arr.is_empty() || arr.len() > 32 {
                return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                    "merge_by_schema의 sourceSheets는 1~32개여야 합니다.".to_string(),
                ));
            }
            let mut source_sheets = Vec::with_capacity(arr.len());
            for item in arr {
                let s = item
                    .as_str()
                    .map(str::trim)
                    .filter(|s| !s.is_empty() && s.len() <= 128 && !s.chars().any(char::is_control))
                    .ok_or_else(|| {
                        ConsorsOfficeError::InvalidArgument(
                            "sourceSheets 항목은 유효한 시트 이름이어야 합니다.".to_string(),
                        )
                    })?;
                source_sheets.push(s.to_string());
            }
            let target_sheet = ConsorsOfficeIpcRouter::optional_json_str(obj, "targetSheet")?
                .map(str::trim)
                .filter(|s| !s.is_empty() && s.len() <= 128)
                .ok_or_else(|| {
                    ConsorsOfficeError::InvalidArgument(
                        "merge_by_schema에는 'targetSheet'가 필요합니다.".to_string(),
                    )
                })?;
            if sheet_name_problem(target_sheet).is_some() {
                return Err(ConsorsOfficeError::InvalidArgument(format!(
                    "유효하지 않은 대상 시트 이름입니다: '{target_sheet}'"
                )));
            }
            let mut header_aliases = Vec::new();
            if let Some(val) = StrictJsonValue::get_field(obj, "headerAliases")
                .filter(|v| !matches!(v, StrictJsonValue::Null))
            {
                let alias_obj = val.as_object().ok_or_else(|| {
                    ConsorsOfficeError::InvalidArgument(
                        "'headerAliases'는 객체여야 합니다.".to_string(),
                    )
                })?;
                if alias_obj.len() > 128 {
                    return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                        "headerAliases 항목 수가 상한(128개)을 초과했습니다.".to_string(),
                    ));
                }
                for (canon, list_val) in alias_obj {
                    let c_trim = canon.trim();
                    if c_trim.is_empty() || c_trim.len() > 128 {
                        return Err(ConsorsOfficeError::InvalidArgument(
                            "headerAliases 키가 올바르지 않습니다.".to_string(),
                        ));
                    }
                    let list = list_val.as_array().ok_or_else(|| {
                        ConsorsOfficeError::InvalidArgument(
                            "headerAliases 값은 문자열 배열이어야 합니다.".to_string(),
                        )
                    })?;
                    if list.len() > 32 {
                        return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                            "headerAliases 별칭 수가 상한(32개)을 초과했습니다.".to_string(),
                        ));
                    }
                    let mut aliases = Vec::with_capacity(list.len());
                    for a in list {
                        let s = a
                            .as_str()
                            .map(str::trim)
                            .filter(|s| !s.is_empty() && s.len() <= 128)
                            .ok_or_else(|| {
                                ConsorsOfficeError::InvalidArgument(
                                    "headerAliases 별칭은 비어 있지 않은 문자열이어야 합니다."
                                        .to_string(),
                                )
                            })?;
                        aliases.push(s.to_string());
                    }
                    header_aliases.push((c_trim.to_string(), aliases));
                }
            }
            let deduplicate_by = ConsorsOfficeIpcRouter::optional_json_str(obj, "deduplicateBy")?
                .map(str::trim)
                .filter(|s| !s.is_empty() && s.len() <= 128)
                .map(ToString::to_string);
            let include_source_col = StrictJsonValue::get_field(obj, "includeSourceCol")
                .and_then(StrictJsonValue::as_bool)
                .unwrap_or(false);
            Ok(VectorOpSpec::MergeBySchema {
                source_sheets,
                target_sheet: target_sheet.to_string(),
                header_aliases,
                deduplicate_by,
                include_source_col,
            })
        }
        other => Err(ConsorsOfficeError::InvalidArgument(format!(
            "지원하지 않는 시트 벡터 연산입니다: '{other}'"
        ))),
    }
}

fn parse_dry_run_axis_edit(
    obj: &[(String, StrictJsonValue)],
    default_sheet: &str,
) -> Result<(String, AxisEdit), ConsorsOfficeError> {
    let sheet = ConsorsOfficeIpcRouter::optional_json_str(obj, "sheet")?
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(default_sheet)
        .to_string();
    let axis = match ConsorsOfficeIpcRouter::optional_json_str(obj, "axis")? {
        Some("row") => Axis::Row,
        Some("col") => Axis::Col,
        _ => {
            return Err(ConsorsOfficeError::InvalidArgument(
                "structure 'axis'는 'row' 또는 'col'이어야 합니다.".to_string(),
            ))
        }
    };
    let kind = match ConsorsOfficeIpcRouter::optional_json_str(obj, "op")? {
        Some("insert") => EditKind::Insert,
        Some("delete") => EditKind::Delete,
        _ => {
            return Err(ConsorsOfficeError::InvalidArgument(
                "structure 'op'는 'insert' 또는 'delete'여야 합니다.".to_string(),
            ))
        }
    };
    let num = |key: &str| -> Result<u32, ConsorsOfficeError> {
        StrictJsonValue::get_field(obj, key)
            .and_then(StrictJsonValue::as_u64)
            .and_then(|n| u32::try_from(n).ok())
            .ok_or_else(|| {
                ConsorsOfficeError::InvalidArgument(format!(
                    "structure '{key}'는 양의 정수여야 합니다."
                ))
            })
    };
    let at = num("at")?.checked_sub(1).ok_or_else(|| {
        ConsorsOfficeError::InvalidArgument("structure 'at'은 1 이상이어야 합니다.".to_string())
    })?;
    let count = num("count")?;
    let edit = AxisEdit::new(axis, kind, at, count)?;
    Ok((sheet, edit))
}

fn is_valid_calendar_date(y: i32, m: u32, d: u32) -> bool {
    if !(1900..=2200).contains(&y) || !(1..=12).contains(&m) || d == 0 {
        return false;
    }
    let leap = (y % 4 == 0 && y % 100 != 0) || (y % 400 == 0);
    let max_d = match m {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 => {
            if leap {
                29
            } else {
                28
            }
        }
        _ => return false,
    };
    d <= max_d
}

fn expand_two_digit_year(yy: i32) -> i32 {
    if yy <= 29 {
        2000 + yy
    } else {
        1900 + yy
    }
}

fn normalize_date_iso(raw: &str) -> Result<String, &'static str> {
    let t = raw.trim().trim_end_matches('.');
    if t.is_empty() {
        return Err("빈 날짜입니다.");
    }
    // Korean date: YYYY년 M월 D일 or YY년 M월 D일
    if let Some((y_part, rest)) = t.split_once('년') {
        if let Some((m_part, d_rest)) = rest.split_once('월') {
            let d_part = d_rest.trim().trim_end_matches('일').trim();
            if let (Ok(raw_y), Ok(m), Ok(d)) = (
                y_part.trim().parse::<i32>(),
                m_part.trim().parse::<u32>(),
                d_part.parse::<u32>(),
            ) {
                let y = if y_part.trim().len() == 2 && (0..=99).contains(&raw_y) {
                    expand_two_digit_year(raw_y)
                } else {
                    raw_y
                };
                if is_valid_calendar_date(y, m, d) {
                    return Ok(format!("{y:04}-{m:02}-{d:02}"));
                }
                return Err("유효하지 않은 달력 날짜입니다.");
            }
        }
    }
    // 8-digit compact YYYYMMDD
    if t.len() == 8 && t.bytes().all(|b| b.is_ascii_digit()) {
        let y = t[0..4].parse::<i32>().unwrap_or(0);
        let m = t[4..6].parse::<u32>().unwrap_or(0);
        let d = t[6..8].parse::<u32>().unwrap_or(0);
        if is_valid_calendar_date(y, m, d) {
            return Ok(format!("{y:04}-{m:02}-{d:02}"));
        }
        return Err("유효하지 않은 8자리 날짜입니다.");
    }
    // Separator-based: -, /, .
    for sep in ['-', '/', '.'] {
        let parts: Vec<&str> = t
            .split(sep)
            .map(str::trim)
            .filter(|p| !p.is_empty())
            .collect();
        if parts.len() == 3 && parts.iter().all(|p| p.bytes().all(|b| b.is_ascii_digit())) {
            if parts[0].len() == 4 {
                let (Ok(y), Ok(m), Ok(d)) = (
                    parts[0].parse::<i32>(),
                    parts[1].parse::<u32>(),
                    parts[2].parse::<u32>(),
                ) else {
                    return Err("날짜 숫자를 해석할 수 없습니다.");
                };
                if is_valid_calendar_date(y, m, d) {
                    return Ok(format!("{y:04}-{m:02}-{d:02}"));
                }
                return Err("유효하지 않은 달력 날짜입니다.");
            }
            if parts[2].len() == 4 {
                let (Ok(a), Ok(b), Ok(y)) = (
                    parts[0].parse::<u32>(),
                    parts[1].parse::<u32>(),
                    parts[2].parse::<i32>(),
                ) else {
                    return Err("날짜 숫자를 해석할 수 없습니다.");
                };
                if is_valid_calendar_date(y, a, b) {
                    return Ok(format!("{y:04}-{a:02}-{b:02}"));
                }
                if is_valid_calendar_date(y, b, a) {
                    return Ok(format!("{y:04}-{b:02}-{a:02}"));
                }
                return Err("유효하지 않은 달력 날짜입니다.");
            }
            // Short 2-digit year: YY.MM.DD / YY-MM-DD / YY/MM/DD (and US MM/DD/YY with '/')
            if parts[0].len() <= 2 && parts[1].len() <= 2 && parts[2].len() <= 2 {
                let (Ok(a), Ok(b), Ok(c)) = (
                    parts[0].parse::<u32>(),
                    parts[1].parse::<u32>(),
                    parts[2].parse::<u32>(),
                ) else {
                    return Err("날짜 숫자를 해석할 수 없습니다.");
                };
                if sep == '/' && (1..=12).contains(&a) && b > 12 && b <= 31 {
                    let y = expand_two_digit_year(c as i32);
                    if is_valid_calendar_date(y, a, b) {
                        return Ok(format!("{y:04}-{a:02}-{b:02}"));
                    }
                }
                if parts[0].len() == 2 {
                    let y = expand_two_digit_year(a as i32);
                    if is_valid_calendar_date(y, b, c) {
                        return Ok(format!("{y:04}-{b:02}-{c:02}"));
                    }
                }
                if sep == '/' && parts[2].len() == 2 {
                    let y = expand_two_digit_year(c as i32);
                    if is_valid_calendar_date(y, a, b) {
                        return Ok(format!("{y:04}-{a:02}-{b:02}"));
                    }
                }
                return Err("유효하지 않은 달력 날짜입니다.");
            }
        }
    }
    // Serial date number
    if let Some(serial) = numeric_cell_value(t) {
        if (1.0..=2_958_465.0).contains(&serial) {
            if let Some((y, m, d)) = serial_to_ymd_current_system(serial) {
                if is_valid_calendar_date(y, m, d) {
                    return Ok(format!("{y:04}-{m:02}-{d:02}"));
                }
            }
        }
    }
    Err("ISO 날짜로 변환할 수 없는 값입니다.")
}

fn normalize_number_clean(raw: &str, target_unit: Option<&str>) -> Result<String, &'static str> {
    consorsoffice_formats::sheet_engine::oss_backend::normalize_number_clean_kr(raw, target_unit)
}

fn normalize_phone_kr(raw: &str) -> Result<String, &'static str> {
    let trimmed = raw.trim();
    let mut digits = String::with_capacity(trimmed.len());
    for (idx, ch) in trimmed.chars().enumerate() {
        if ch.is_ascii_digit() {
            digits.push(ch);
        } else if (ch == '+' && idx == 0) || matches!(ch, '-' | '.' | ' ' | '(' | ')') {
            continue;
        } else {
            return Err("전화번호에 허용되지 않는 문자가 포함되어 있습니다.");
        }
    }
    if let Some(rest) = digits.strip_prefix("82") {
        if rest.len() >= 9 && !rest.starts_with('0') {
            digits = format!("0{rest}");
        }
    }
    if digits.starts_with("02") {
        match digits.len() {
            9 => {
                return Ok(format!(
                    "{}-{}-{}",
                    &digits[0..2],
                    &digits[2..5],
                    &digits[5..9]
                ))
            }
            10 => {
                return Ok(format!(
                    "{}-{}-{}",
                    &digits[0..2],
                    &digits[2..6],
                    &digits[6..10]
                ))
            }
            _ => return Err("서울 지역번호 자릿수가 올바르지 않습니다."),
        }
    }
    if digits.starts_with('0') {
        match digits.len() {
            10 => {
                return Ok(format!(
                    "{}-{}-{}",
                    &digits[0..3],
                    &digits[3..6],
                    &digits[6..10]
                ))
            }
            11 => {
                return Ok(format!(
                    "{}-{}-{}",
                    &digits[0..3],
                    &digits[3..7],
                    &digits[7..11]
                ))
            }
            _ => return Err("국내 전화번호 자릿수가 올바르지 않습니다."),
        }
    }
    if digits.len() == 8 && matches!(&digits[0..2], "15" | "16" | "18") {
        return Ok(format!("{}-{}", &digits[0..4], &digits[4..8]));
    }
    Err("국내 전화번호 형식으로 변환할 수 없습니다.")
}

fn apply_normalizer(
    normalizer: &str,
    raw: &str,
    target_unit: Option<&str>,
) -> Result<String, &'static str> {
    match normalizer {
        "trim_whitespace" => {
            let trimmed = raw.trim();
            let mut out = String::with_capacity(trimmed.len());
            for ch in trimmed.chars() {
                if matches!(ch, '\r' | '\n' | '\t') {
                    out.push(' ');
                } else {
                    out.push(ch);
                }
            }
            Ok(out)
        }
        "collapse_spaces" => {
            let mut out = String::with_capacity(raw.len());
            let mut prev_ws = true;
            for ch in raw.chars() {
                if ch.is_whitespace() {
                    if !prev_ws {
                        out.push(' ');
                        prev_ws = true;
                    }
                } else {
                    out.push(ch);
                    prev_ws = false;
                }
            }
            if out.ends_with(' ') {
                out.pop();
            }
            Ok(out)
        }
        "uppercase" => Ok(raw.to_uppercase()),
        "lowercase" => Ok(raw.to_lowercase()),
        "date_iso" => normalize_date_iso(raw),
        "number_clean" => normalize_number_clean(raw, target_unit),
        "phone_kr" => normalize_phone_kr(raw),
        _ => Err("지원하지 않는 정규화 규칙입니다."),
    }
}

struct VectorOpExpanded {
    changes: Vec<TypedCellChange>,
    new_sheet: Option<String>,
    unmerged: Vec<(String, CellBox)>,
}

fn format_cell_box_a1(b: &CellBox) -> String {
    let start = PackedCellCoordinate::new(b.row0, b.col0)
        .map(|c| c.to_a1())
        .unwrap_or_default();
    let end = PackedCellCoordinate::new(b.row1, b.col1)
        .map(|c| c.to_a1())
        .unwrap_or_default();
    format!("{start}:{end}")
}

fn expand_vector_op(
    session: &RecalcSession,
    pending_new_sheets: &[String],
    session_hidden_rows: &HashMap<String, Vec<(u32, u32)>>,
    session_merges: &HashMap<String, Vec<CellBox>>,
    spec: &VectorOpSpec,
    remaining_budget: usize,
    warnings: &mut Vec<CoercionWarning>,
) -> Result<VectorOpExpanded, ConsorsOfficeError> {
    let sheet_exists = |name: &str| {
        session.workbook().sheet_index(name).is_some()
            || pending_new_sheets
                .iter()
                .any(|s| s.eq_ignore_ascii_case(name))
    };
    match spec {
        VectorOpSpec::ApplyRangeFormula {
            sheet,
            range,
            formula,
            guards,
        } => {
            if !sheet_exists(sheet) {
                return Err(ConsorsOfficeError::InvalidArgument(format!(
                    "시트를 찾을 수 없습니다: {sheet}"
                )));
            }
            let count = range.cell_count();
            if count > remaining_budget {
                return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                    "벡터 연산 셀 수({count})가 허용 상한({MAX_DRY_RUN_CHANGES}개)을 초과했습니다."
                )));
            }
            let parsed = ParsedFormula::parse(formula).map_err(|err| {
                ConsorsOfficeError::InvalidArgument(format!("수식 구문 오류입니다: {err}"))
            })?;
            let (r0, r1) = (
                range.start.row().min(range.end.row()),
                range.start.row().max(range.end.row()),
            );
            let (c0, c1) = (
                range.start.col().min(range.end.col()),
                range.start.col().max(range.end.col()),
            );
            let width = c1 - c0;
            if let Some(cmp_col) = guards.compare_column {
                if cmp_col.saturating_add(width) > MAX_SHEET_COL_IDX {
                    return Err(ConsorsOfficeError::InvalidArgument(
                        "비교 열(compareColumn) 범위가 시트 최대 열(XFD)을 초과했습니다."
                            .to_string(),
                    ));
                }
            }
            let sheet_lower = sheet.to_ascii_lowercase();
            let sess_hidden = session_hidden_rows
                .get(&sheet_lower)
                .map_or(&[][..], Vec::as_slice);
            let skip_hidden = guards
                .visible_rows_only
                .unwrap_or(!sess_hidden.is_empty() || !guards.explicit_hidden_rows.is_empty());
            let mut changes = Vec::with_capacity(count);
            for r in r0..=r1 {
                if skip_hidden
                    && (is_row_in_runs(r, sess_hidden)
                        || is_row_in_runs(r, &guards.explicit_hidden_rows))
                {
                    continue;
                }
                let dr = i64::from(r) - i64::from(r0);
                for c in c0..=c1 {
                    let dc = i64::from(c) - i64::from(c0);
                    let dest_c = match guards.compare_column {
                        Some(cmp_col) => cmp_col + (c - c0),
                        None => c,
                    };
                    let coord = PackedCellCoordinate::new(r, dest_c)?;
                    if is_ref_excluded(&sheet_lower, coord, &guards.exclude_refs) {
                        continue;
                    }
                    let shifted = if dr == 0 && dc == 0 {
                        formula.clone()
                    } else {
                        parsed.shift_relative_refs(dr, dc)
                    };
                    changes.push(TypedCellChange {
                        sheet: sheet.clone(),
                        coord,
                        raw: shifted,
                        kind: None,
                        phonetic: None,
                    });
                }
            }
            Ok(VectorOpExpanded {
                changes,
                new_sheet: None,
                unmerged: Vec::new(),
            })
        }
        VectorOpSpec::NormalizeColumn {
            sheet,
            range,
            normalizer,
            target_unit,
            guards,
        } => {
            let Some(s_idx) = session.workbook().sheet_index(sheet) else {
                return Err(ConsorsOfficeError::InvalidArgument(format!(
                    "시트를 찾을 수 없습니다: {sheet}"
                )));
            };
            let (r0, r1) = (
                range.start.row().min(range.end.row()),
                range.start.row().max(range.end.row()),
            );
            let (c0, c1) = (
                range.start.col().min(range.end.col()),
                range.start.col().max(range.end.col()),
            );
            let width = c1 - c0;
            if let Some(cmp_col) = guards.compare_column {
                if cmp_col.saturating_add(width) > MAX_SHEET_COL_IDX {
                    return Err(ConsorsOfficeError::InvalidArgument(
                        "비교 열(compareColumn) 범위가 시트 최대 열(XFD)을 초과했습니다."
                            .to_string(),
                    ));
                }
            }
            let Some(sh) = session.sheet_at(s_idx) else {
                return Err(ConsorsOfficeError::InvalidArgument(format!(
                    "시트를 찾을 수 없습니다: {sheet}"
                )));
            };
            let sheet_lower = sheet.to_ascii_lowercase();
            let sess_hidden = session_hidden_rows
                .get(&sheet_lower)
                .map_or(&[][..], Vec::as_slice);
            let skip_hidden = guards
                .visible_rows_only
                .unwrap_or(!sess_hidden.is_empty() || !guards.explicit_hidden_rows.is_empty());
            // Collect only populated cells inside `range` in deterministic (row, col) order.
            let mut targets: Vec<(PackedCellCoordinate, String)> = sh
                .raw_cells()
                .iter()
                .filter(|(&coord, raw)| {
                    !raw.is_empty()
                        && !raw.starts_with('=')
                        && (r0..=r1).contains(&coord.row())
                        && (c0..=c1).contains(&coord.col())
                })
                .map(|(&coord, raw)| (coord, raw.clone()))
                .collect();
            targets.sort_by_key(|(c, _)| (c.row(), c.col()));
            let mut changes = Vec::new();
            for (coord, raw) in targets {
                if skip_hidden
                    && (is_row_in_runs(coord.row(), sess_hidden)
                        || is_row_in_runs(coord.row(), &guards.explicit_hidden_rows))
                {
                    continue;
                }
                let dest_coord = match guards.compare_column {
                    Some(cmp_col) => {
                        PackedCellCoordinate::new(coord.row(), cmp_col + (coord.col() - c0))?
                    }
                    None => coord,
                };
                if is_ref_excluded(&sheet_lower, dest_coord, &guards.exclude_refs) {
                    continue;
                }
                match apply_normalizer(normalizer, &raw, target_unit.as_deref()) {
                    Ok(next) => {
                        if guards.compare_column.is_some() || next != raw {
                            if changes.len() >= remaining_budget {
                                return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                                    "정규화 변경 셀 수가 허용 상한({MAX_DRY_RUN_CHANGES}개)을 초과했습니다."
                                )));
                            }
                            changes.push(TypedCellChange {
                                sheet: sheet.clone(),
                                coord: dest_coord,
                                raw: next,
                                kind: None,
                                phonetic: None,
                            });
                        }
                    }
                    Err(reason) => {
                        if warnings.len() < MAX_COERCION_WARNINGS {
                            warnings.push(CoercionWarning {
                                sheet: sheet.clone(),
                                cell: coord.to_a1(),
                                original: raw,
                                reason: reason.to_string(),
                            });
                        }
                    }
                }
            }
            Ok(VectorOpExpanded {
                changes,
                new_sheet: None,
                unmerged: Vec::new(),
            })
        }
        VectorOpSpec::UnmergeFill {
            sheet,
            range,
            explicit_merges,
            guards,
        } => {
            let Some(s_idx) = session.workbook().sheet_index(sheet) else {
                return Err(ConsorsOfficeError::InvalidArgument(format!(
                    "시트를 찾을 수 없습니다: {sheet}"
                )));
            };
            let Some(sh) = session.sheet_at(s_idx) else {
                return Err(ConsorsOfficeError::InvalidArgument(format!(
                    "시트를 찾을 수 없습니다: {sheet}"
                )));
            };
            let (r0, r1) = (
                range.start.row().min(range.end.row()),
                range.start.row().max(range.end.row()),
            );
            let (c0, c1) = (
                range.start.col().min(range.end.col()),
                range.start.col().max(range.end.col()),
            );
            let sheet_lower = sheet.to_ascii_lowercase();
            let merges_slice: &[CellBox] = match explicit_merges {
                Some(v) => v.as_slice(),
                None => session_merges
                    .get(&sheet_lower)
                    .map_or(&[][..], Vec::as_slice),
            };
            let mut intersecting: Vec<CellBox> = merges_slice
                .iter()
                .copied()
                .filter(|m| m.row0 <= r1 && m.row1 >= r0 && m.col0 <= c1 && m.col1 >= c0)
                .collect();
            intersecting.sort_by_key(|m| (m.row0, m.col0, m.row1, m.col1));

            let sess_hidden = session_hidden_rows
                .get(&sheet_lower)
                .map_or(&[][..], Vec::as_slice);
            let skip_hidden = guards.visible_rows_only.unwrap_or(false);

            let mut changes = Vec::new();
            let mut unmerged = Vec::with_capacity(intersecting.len());
            for box_ref in intersecting {
                let top_left = PackedCellCoordinate::new(box_ref.row0, box_ref.col0)?;
                let anchor_raw = sh.raw_cells().get(&top_left).cloned().unwrap_or_default();
                let is_formula = anchor_raw.starts_with('=');
                for r in box_ref.row0..=box_ref.row1 {
                    if skip_hidden
                        && (is_row_in_runs(r, sess_hidden)
                            || is_row_in_runs(r, &guards.explicit_hidden_rows))
                    {
                        continue;
                    }
                    let dr = i64::from(r) - i64::from(box_ref.row0);
                    let row_fill_raw = if is_formula {
                        consorsoffice_formats::sheet_engine::oss_backend::shift_formula_relative_rows(
                            &anchor_raw,
                            dr,
                        )
                    } else {
                        anchor_raw.clone()
                    };
                    for c in box_ref.col0..=box_ref.col1 {
                        if r == box_ref.row0 && c == box_ref.col0 {
                            continue;
                        }
                        let coord = PackedCellCoordinate::new(r, c)?;
                        if is_ref_excluded(&sheet_lower, coord, &guards.exclude_refs) {
                            continue;
                        }
                        if changes.len() >= remaining_budget {
                            return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                                "병합 해제 채우기 셀 수가 허용 상한({MAX_DRY_RUN_CHANGES}개)을 초과했습니다."
                            )));
                        }
                        changes.push(TypedCellChange {
                            sheet: sheet.clone(),
                            coord,
                            raw: row_fill_raw.clone(),
                            kind: None,
                            phonetic: None,
                        });
                    }
                }
                unmerged.push((sheet.clone(), box_ref));
            }
            Ok(VectorOpExpanded {
                changes,
                new_sheet: None,
                unmerged,
            })
        }
        VectorOpSpec::MergeBySchema {
            source_sheets,
            target_sheet,
            header_aliases,
            deduplicate_by,
            include_source_col,
        } => {
            // Build alias -> canonical lookup map (case-insensitive trimmed).
            let mut alias_to_canon: HashMap<String, String> = HashMap::new();
            let mut canonical_order: Vec<String> = Vec::new();
            let mut canonical_seen: HashSet<String> = HashSet::new();
            for (canon, aliases) in header_aliases {
                let c_key = canon.trim().to_lowercase();
                if canonical_seen.insert(c_key.clone()) {
                    canonical_order.push(canon.clone());
                }
                alias_to_canon.insert(c_key, canon.clone());
                for alias in aliases {
                    alias_to_canon.insert(alias.trim().to_lowercase(), canon.clone());
                }
            }

            // Inspect every source sheet, verify existence, and discover headers & data rows.
            struct SheetRows {
                name: String,
                col_to_canon: Vec<(u32, String)>,
                rows: BTreeMap<u32, Vec<(u32, String)>>,
            }
            let mut parsed_sources: Vec<SheetRows> = Vec::with_capacity(source_sheets.len());
            for src_name in source_sheets {
                let Some(s_idx) = session.workbook().sheet_index(src_name) else {
                    return Err(ConsorsOfficeError::InvalidArgument(format!(
                        "원본 시트를 찾을 수 없습니다: {src_name}"
                    )));
                };
                let Some(sh) = session.sheet_at(s_idx) else {
                    continue;
                };
                if sh.raw_cells().is_empty() {
                    continue;
                }
                let min_row = sh.raw_cells().keys().map(|c| c.row()).min().unwrap_or(0);
                let mut header_cols: BTreeMap<u32, String> = BTreeMap::new();
                let mut data_rows: BTreeMap<u32, Vec<(u32, String)>> = BTreeMap::new();
                for (&coord, raw) in sh.raw_cells() {
                    if coord.row() == min_row {
                        header_cols.insert(coord.col(), raw.trim().to_string());
                    } else {
                        data_rows
                            .entry(coord.row())
                            .or_default()
                            .push((coord.col(), raw.clone()));
                    }
                }
                let mut col_to_canon = Vec::with_capacity(header_cols.len());
                for (col, h_raw) in header_cols {
                    let h_key = h_raw.to_lowercase();
                    let canon = match alias_to_canon.get(&h_key) {
                        Some(c) => c.clone(),
                        None => {
                            if canonical_seen.insert(h_key.clone()) {
                                canonical_order.push(h_raw.clone());
                            }
                            alias_to_canon.insert(h_key, h_raw.clone());
                            h_raw
                        }
                    };
                    col_to_canon.push((col, canon));
                }
                parsed_sources.push(SheetRows {
                    name: sh.name.clone(),
                    col_to_canon,
                    rows: data_rows,
                });
            }

            if *include_source_col {
                canonical_order.push("_source".to_string());
            }
            if canonical_order.len() > 256 {
                return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                    "병합 결과 열 수가 상한(256열)을 초과했습니다.".to_string(),
                ));
            }

            let canon_col_idx: HashMap<String, u32> = canonical_order
                .iter()
                .enumerate()
                .map(|(idx, name)| (name.to_lowercase(), idx as u32))
                .collect();
            let dedup_col = deduplicate_by.as_deref().and_then(|d| {
                let k = d.trim().to_lowercase();
                alias_to_canon
                    .get(&k)
                    .and_then(|c| canon_col_idx.get(&c.to_lowercase()))
                    .or_else(|| canon_col_idx.get(&k))
                    .copied()
            });

            let mut changes: Vec<TypedCellChange> = Vec::new();
            // Clear existing cells in target_sheet if it already exists.
            if let Some(t_idx) = session.workbook().sheet_index(target_sheet) {
                if let Some(t_sh) = session.sheet_at(t_idx) {
                    let existing: Vec<PackedCellCoordinate> =
                        t_sh.raw_cells().keys().copied().collect();
                    for coord in existing {
                        if changes.len() >= remaining_budget {
                            return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                                "병합 셀 수가 허용 상한({MAX_DRY_RUN_CHANGES}개)을 초과했습니다."
                            )));
                        }
                        changes.push(TypedCellChange {
                            sheet: target_sheet.clone(),
                            coord,
                            raw: String::new(),
                            kind: None,
                            phonetic: None,
                        });
                    }
                }
            }

            // Write canonical header row (row 0).
            for (c_idx, h_name) in canonical_order.iter().enumerate() {
                if changes.len() >= remaining_budget {
                    return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                        "병합 셀 수가 허용 상한({MAX_DRY_RUN_CHANGES}개)을 초과했습니다."
                    )));
                }
                changes.push(TypedCellChange {
                    sheet: target_sheet.clone(),
                    coord: PackedCellCoordinate::new(0, c_idx as u32)?,
                    raw: h_name.clone(),
                    kind: None,
                    phonetic: None,
                });
            }

            let mut out_row = 1u32;
            let mut seen_dedup: HashSet<String> = HashSet::new();
            let src_col_idx = include_source_col.then_some(canonical_order.len() as u32 - 1);

            for src in parsed_sources {
                let col_map: HashMap<u32, u32> = src
                    .col_to_canon
                    .iter()
                    .filter_map(|(sc, canon)| {
                        canon_col_idx
                            .get(&canon.to_lowercase())
                            .map(|&tc| (*sc, tc))
                    })
                    .collect();
                for (_, row_cells) in src.rows {
                    let mut mapped: Vec<(u32, String)> = Vec::with_capacity(row_cells.len() + 1);
                    for (sc, val) in row_cells {
                        if let Some(&tc) = col_map.get(&sc) {
                            mapped.push((tc, val));
                        }
                    }
                    if let Some(d_col) = dedup_col {
                        let key = mapped
                            .iter()
                            .find(|(c, _)| *c == d_col)
                            .map(|(_, v)| v.trim().to_lowercase())
                            .unwrap_or_default();
                        if !key.is_empty() && !seen_dedup.insert(key) {
                            continue;
                        }
                    }
                    if let Some(sc_idx) = src_col_idx {
                        mapped.push((sc_idx, src.name.clone()));
                    }
                    for (tc, val) in mapped {
                        if changes.len() >= remaining_budget {
                            return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                                "병합 셀 수가 허용 상한({MAX_DRY_RUN_CHANGES}개)을 초과했습니다."
                            )));
                        }
                        changes.push(TypedCellChange {
                            sheet: target_sheet.clone(),
                            coord: PackedCellCoordinate::new(out_row, tc)?,
                            raw: val,
                            kind: None,
                            phonetic: None,
                        });
                    }
                    out_row = out_row.saturating_add(1);
                }
            }

            // Defer sheet creation until pre-mutation budget validation succeeds.
            let new_sheet = if !sheet_exists(target_sheet) {
                if session
                    .sheet_count()
                    .saturating_add(pending_new_sheets.len())
                    >= LIMITS.max_sheets
                {
                    return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                        "시트 수 상한을 초과하여 병합 대상 시트를 추가할 수 없습니다.".to_string(),
                    ));
                }
                Some(target_sheet.clone())
            } else {
                None
            };
            Ok(VectorOpExpanded {
                changes,
                new_sheet,
                unmerged: Vec::new(),
            })
        }
    }
}

struct DryRunReport {
    changed_count: usize,
    formula_errors: usize,
    error_samples: Vec<ErrorSample>,
    coercion_warnings: Vec<CoercionWarning>,
    timed_out: bool,
    pending: usize,
    sample_diff: Vec<SampleDiffEntry>,
    affected_bounds: BoundsTracker,
    delta_cells: Vec<(String, PackedCellCoordinate, String, String)>,
    delta_total: usize,
    delta_offset: usize,
    delta_truncated: bool,
    changed_cells: Vec<(String, PackedCellCoordinate, String)>,
    changed_truncated: bool,
    added_sheets: Vec<String>,
    unmerged_boxes: Vec<(String, CellBox)>,
    mirror_invalidated: bool,
}

fn snapshot_before_display(
    session: &RecalcSession,
    sheet_idx: usize,
    coord: PackedCellCoordinate,
) -> String {
    if let Some(v) = session.prev_value(sheet_idx, coord) {
        return v.to_display_string();
    }
    session
        .sheet_at(sheet_idx)
        .and_then(|sh| sh.raw_cells().get(&coord))
        .cloned()
        .unwrap_or_default()
}

fn deduplicate_changes_last_write_wins(changes: Vec<TypedCellChange>) -> Vec<TypedCellChange> {
    let mut deduped: Vec<TypedCellChange> = Vec::with_capacity(changes.len());
    let mut slot_by_key: HashMap<(String, PackedCellCoordinate), usize> =
        HashMap::with_capacity(changes.len());
    for ch in changes {
        let key = (ch.sheet.to_ascii_lowercase(), ch.coord);
        if let Some(&slot) = slot_by_key.get(&key) {
            deduped[slot] = ch;
        } else {
            let slot = deduped.len();
            slot_by_key.insert(key, slot);
            deduped.push(ch);
        }
    }
    deduped
}

fn select_sample_change_indices(len: usize) -> Vec<usize> {
    if len <= MAX_SAMPLE_DIFF {
        return (0..len).collect();
    }
    // Always capture top 5 rows + deterministic boundary rows (middle + tail including last row).
    let mut picked = Vec::with_capacity(MAX_SAMPLE_DIFF);
    for i in 0..5.min(len) {
        picked.push(i);
    }
    let mid = len / 2;
    if !picked.contains(&mid) {
        picked.push(mid);
    }
    let tail_start = len.saturating_sub(3);
    for i in tail_start..len {
        if !picked.contains(&i) {
            picked.push(i);
        }
    }
    picked.sort_unstable();
    picked.truncate(MAX_SAMPLE_DIFF);
    picked
}

#[derive(Clone, Copy, Default)]
struct SessionReportLimits {
    delta_limit: usize,
    delta_offset: usize,
    changed_limit: usize,
}

fn execute_session_changes(
    session: &mut RecalcSession,
    session_hidden_rows: &HashMap<String, Vec<(u32, u32)>>,
    session_merges: &HashMap<String, Vec<CellBox>>,
    direct_changes: Vec<TypedCellChange>,
    structures: Vec<(String, AxisEdit)>,
    vector_ops: Vec<VectorOpSpec>,
    limits: SessionReportLimits,
) -> Result<DryRunReport, ConsorsOfficeError> {
    let SessionReportLimits {
        delta_limit,
        delta_offset,
        changed_limit,
    } = limits;
    let mut coercion_warnings = Vec::new();
    let mut bounds = BoundsTracker::new();
    let mut structure_touched = 0usize;

    for (sheet, edit) in structures {
        let (report, _) = session.apply_axis_edit(&sheet, edit, AxisBudget::default())?;
        structure_touched = structure_touched
            .saturating_add(report.rewritten.len())
            .saturating_add(report.removed_cells);
        for (s_idx, coord) in &report.rewritten {
            if let Some(name) = session.sheet_name(*s_idx) {
                bounds.include(name, *coord);
            }
        }
    }

    let mut raw_changes = direct_changes;
    if raw_changes.len() > MAX_DRY_RUN_CHANGES {
        return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
            "변경 셀 수({})가 허용 상한({MAX_DRY_RUN_CHANGES}개)을 초과했습니다.",
            raw_changes.len()
        )));
    }
    let mut pending_new_sheets: Vec<String> = Vec::new();
    let mut unmerged_boxes: Vec<(String, CellBox)> = Vec::new();
    for spec in &vector_ops {
        let remaining = MAX_DRY_RUN_CHANGES.saturating_sub(raw_changes.len());
        let expanded = expand_vector_op(
            session,
            &pending_new_sheets,
            session_hidden_rows,
            session_merges,
            spec,
            remaining,
            &mut coercion_warnings,
        )?;
        raw_changes.extend(expanded.changes);
        unmerged_boxes.extend(expanded.unmerged);
        if let Some(sheet_name) = expanded.new_sheet {
            if !pending_new_sheets
                .iter()
                .any(|s| s.eq_ignore_ascii_case(&sheet_name))
            {
                pending_new_sheets.push(sheet_name);
            }
        }
    }

    // Deduplicate writes by (sheet, coord) with last-write-wins semantics so overwriting
    // an existing sheet never emits duplicate deltaCells entries or redundant writes.
    let all_changes = deduplicate_changes_last_write_wins(raw_changes);

    // Verify every referenced sheet exists (or is queued for creation) and validate session
    // footprint budget BEFORE mutating the live session (no leaked empty sheets on OverBudget).
    for ch in &all_changes {
        let exists = session.workbook().sheet_index(&ch.sheet).is_some()
            || pending_new_sheets
                .iter()
                .any(|s| s.eq_ignore_ascii_case(&ch.sheet));
        if !exists {
            return Err(ConsorsOfficeError::InvalidArgument(format!(
                "시트를 찾을 수 없습니다: {}",
                ch.sheet
            )));
        }
    }
    session.check_typed_changes_budget(&all_changes)?;

    // Record before-state for top-5 + boundary sample diffs & changed-count deduplication prior to mutation.
    let mut added_indices: Vec<(usize, String)> = Vec::with_capacity(pending_new_sheets.len());
    for sheet_name in pending_new_sheets {
        match session.add_sheet(&sheet_name) {
            Ok(idx) => added_indices.push((idx, sheet_name)),
            Err(err) => {
                for (idx, _) in added_indices.into_iter().rev() {
                    session.pop_added_sheet(idx);
                }
                return Err(err.into());
            }
        }
    }

    let sample_indices = select_sample_change_indices(all_changes.len());
    let sample_index_set: HashSet<usize> = sample_indices.iter().copied().collect();
    let mut written_before: HashMap<(usize, PackedCellCoordinate), (String, String)> =
        HashMap::with_capacity(sample_indices.len());
    let mut written_keys: HashSet<(usize, PackedCellCoordinate)> =
        HashSet::with_capacity(all_changes.len());
    for (idx, ch) in all_changes.iter().enumerate() {
        let Some(s_idx) = session.workbook().sheet_index(&ch.sheet) else {
            for (added_idx, _) in added_indices.into_iter().rev() {
                session.pop_added_sheet(added_idx);
            }
            return Err(ConsorsOfficeError::InvalidArgument(format!(
                "시트를 찾을 수 없습니다: {}",
                ch.sheet
            )));
        };
        let key = (s_idx, ch.coord);
        if written_keys.insert(key) {
            bounds.include(&ch.sheet, ch.coord);
            if sample_index_set.contains(&idx) {
                let before = snapshot_before_display(session, s_idx, ch.coord);
                written_before.insert(key, (before, ch.raw.clone()));
            }
        }
    }

    if !all_changes.is_empty() {
        if let Err(err) = session.apply_typed(&all_changes) {
            for (idx, _) in added_indices.into_iter().rev() {
                session.pop_added_sheet(idx);
            }
            return Err(err.into());
        }
    }
    let added_sheets: Vec<String> = added_indices.into_iter().map(|(_, name)| name).collect();
    let outcome = session.recalculate();

    let mut formula_errors = 0usize;
    let mut error_samples = Vec::new();
    let mut seen_errors: HashSet<(usize, PackedCellCoordinate)> = HashSet::new();
    let mut sample_diff = Vec::new();
    let mut seen_diff: HashSet<(usize, PackedCellCoordinate)> = HashSet::new();
    let mut changed_keys: HashSet<(usize, PackedCellCoordinate)> = written_keys;
    let mut changed_cells: Vec<(String, PackedCellCoordinate, String)> = Vec::new();
    let changed_truncated = outcome.changed.len() > changed_limit;

    // Seed sampleDiff with the selected top-5 + boundary written cells first so large ops
    // always expose both leading rows and tail boundary rows.
    for &idx in &sample_indices {
        let ch = &all_changes[idx];
        let Some(s_idx) = session.workbook().sheet_index(&ch.sheet) else {
            continue;
        };
        let key = (s_idx, ch.coord);
        if sample_diff.len() < MAX_SAMPLE_DIFF && seen_diff.insert(key) {
            let before = written_before
                .get(&key)
                .map(|(b, _)| b.clone())
                .unwrap_or_default();
            let after = session
                .prev_value(s_idx, ch.coord)
                .map(EvaluatedCellValue::to_display_string)
                .unwrap_or_else(|| ch.raw.clone());
            sample_diff.push(SampleDiffEntry {
                sheet: ch.sheet.clone(),
                cell: ch.coord.to_a1(),
                before,
                after,
                raw: ch.raw.clone(),
            });
        }
    }

    // Inspect formula changes from recalculation.
    for c in &outcome.changed {
        let key = (c.sheet, c.coord);
        changed_keys.insert(key);
        let sheet_name = session.sheet_name(c.sheet).unwrap_or_default().to_string();
        bounds.include(&sheet_name, c.coord);
        let display_val = c.value.to_display_string();
        if changed_cells.len() < changed_limit {
            changed_cells.push((sheet_name.clone(), c.coord, display_val.clone()));
        }
        if let EvaluatedCellValue::Error(err) = c.value {
            if seen_errors.insert(key) {
                formula_errors += 1;
                if error_samples.len() < MAX_ERROR_SAMPLES {
                    error_samples.push(ErrorSample {
                        sheet: sheet_name.clone(),
                        cell: c.coord.to_a1(),
                        error: err.code().to_string(),
                    });
                }
            }
        }
        if sample_diff.len() < MAX_SAMPLE_DIFF && seen_diff.insert(key) {
            let (before, raw) = match written_before.get(&key) {
                Some((b, r)) => (b.clone(), r.clone()),
                None => {
                    let raw = session
                        .sheet_at(c.sheet)
                        .and_then(|sh| sh.raw_cells().get(&c.coord))
                        .cloned()
                        .unwrap_or_default();
                    (String::new(), raw)
                }
            };
            sample_diff.push(SampleDiffEntry {
                sheet: sheet_name,
                cell: c.coord.to_a1(),
                before,
                after: display_val,
                raw,
            });
        }
    }

    // Check if any written formula evaluates to Error even if unchanged.
    for ch in &all_changes {
        let Some(s_idx) = session.workbook().sheet_index(&ch.sheet) else {
            continue;
        };
        let key = (s_idx, ch.coord);
        if let Some(EvaluatedCellValue::Error(err)) = session.prev_value(s_idx, ch.coord) {
            if seen_errors.insert(key) {
                formula_errors += 1;
                if error_samples.len() < MAX_ERROR_SAMPLES {
                    error_samples.push(ErrorSample {
                        sheet: ch.sheet.clone(),
                        cell: ch.coord.to_a1(),
                        error: err.code().to_string(),
                    });
                }
            }
        }
    }

    // Build bounded/paginated deduplicated deltaCells for UI mirror sync.
    let delta_total = all_changes.len();
    let delta_truncated = delta_offset.saturating_add(delta_limit) < delta_total;
    let mut delta_cells = Vec::new();
    if delta_limit > 0 && delta_offset < delta_total {
        let end = delta_offset.saturating_add(delta_limit).min(delta_total);
        delta_cells.reserve(end - delta_offset);
        for ch in &all_changes[delta_offset..end] {
            let value = session
                .workbook()
                .sheet_index(&ch.sheet)
                .and_then(|s_idx| session.prev_value(s_idx, ch.coord))
                .map(EvaluatedCellValue::to_display_string)
                .unwrap_or_else(|| ch.raw.clone());
            delta_cells.push((ch.sheet.clone(), ch.coord, ch.raw.clone(), value));
        }
    }
    let mirror_invalidated =
        delta_truncated || delta_offset > 0 || changed_truncated || !added_sheets.is_empty();

    Ok(DryRunReport {
        changed_count: changed_keys.len().saturating_add(structure_touched),
        formula_errors,
        error_samples,
        coercion_warnings,
        timed_out: outcome.timed_out,
        pending: outcome.pending,
        sample_diff,
        affected_bounds: bounds,
        delta_cells,
        delta_total,
        delta_offset,
        delta_truncated,
        changed_cells,
        changed_truncated,
        added_sheets,
        unmerged_boxes,
        mirror_invalidated,
    })
}

fn format_report_json(id: &str, dry_run_field: Option<bool>, report: &DryRunReport) -> String {
    let mut out = String::with_capacity(512 + report.delta_cells.len() * 48);
    out.push_str("{\"ok\":true,\"session\":\"");
    ConsorsOfficeIpcRouter::escape_json_into(&mut out, id);
    out.push('"');
    if let Some(dr) = dry_run_field {
        let _ = write!(out, ",\"dryRun\":{dr}");
    }
    let _ = write!(
        out,
        ",\"changedCount\":{},\"formulaErrors\":{},\"errorSamples\":[",
        report.changed_count, report.formula_errors
    );
    for (i, e) in report.error_samples.iter().enumerate() {
        if i > 0 {
            out.push(',');
        }
        out.push_str("{\"sheet\":\"");
        ConsorsOfficeIpcRouter::escape_json_into(&mut out, &e.sheet);
        out.push_str("\",\"cell\":\"");
        ConsorsOfficeIpcRouter::escape_json_into(&mut out, &e.cell);
        out.push_str("\",\"error\":\"");
        ConsorsOfficeIpcRouter::escape_json_into(&mut out, &e.error);
        out.push_str("\"}");
    }
    out.push_str("],\"coercionWarnings\":[");
    for (i, w) in report.coercion_warnings.iter().enumerate() {
        if i > 0 {
            out.push(',');
        }
        out.push_str("{\"sheet\":\"");
        ConsorsOfficeIpcRouter::escape_json_into(&mut out, &w.sheet);
        out.push_str("\",\"cell\":\"");
        ConsorsOfficeIpcRouter::escape_json_into(&mut out, &w.cell);
        out.push_str("\",\"original\":\"");
        ConsorsOfficeIpcRouter::escape_json_into(&mut out, &w.original);
        out.push_str("\",\"reason\":\"");
        ConsorsOfficeIpcRouter::escape_json_into(&mut out, &w.reason);
        out.push_str("\"}");
    }
    let _ = write!(
        out,
        "],\"timedOut\":{},\"pending\":{},\"sampleDiff\":[",
        report.timed_out, report.pending
    );
    for (i, d) in report.sample_diff.iter().enumerate() {
        if i > 0 {
            out.push(',');
        }
        out.push_str("{\"sheet\":\"");
        ConsorsOfficeIpcRouter::escape_json_into(&mut out, &d.sheet);
        out.push_str("\",\"cell\":\"");
        ConsorsOfficeIpcRouter::escape_json_into(&mut out, &d.cell);
        out.push_str("\",\"before\":\"");
        ConsorsOfficeIpcRouter::escape_json_into(&mut out, &d.before);
        out.push_str("\",\"after\":\"");
        ConsorsOfficeIpcRouter::escape_json_into(&mut out, &d.after);
        out.push_str("\",\"raw\":\"");
        ConsorsOfficeIpcRouter::escape_json_into(&mut out, &d.raw);
        out.push_str("\"}");
    }
    out.push_str("],\"affectedBounds\":");
    report.affected_bounds.write_json(&mut out);
    out.push_str(",\"affectedSheets\":");
    report.affected_bounds.write_all_json(&mut out);
    if dry_run_field.is_some() {
        out.push_str(",\"deltaCells\":[");
        for (i, (sheet, coord, raw, value)) in report.delta_cells.iter().enumerate() {
            if i > 0 {
                out.push(',');
            }
            out.push_str("{\"sheet\":\"");
            ConsorsOfficeIpcRouter::escape_json_into(&mut out, sheet);
            out.push_str("\",\"cell\":\"");
            coord.write_a1(&mut out);
            out.push_str("\",\"raw\":\"");
            ConsorsOfficeIpcRouter::escape_json_into(&mut out, raw);
            out.push_str("\",\"value\":\"");
            ConsorsOfficeIpcRouter::escape_json_into(&mut out, value);
            out.push_str("\"}");
        }
        let _ = write!(
            out,
            "],\"deltaTotal\":{},\"deltaOffset\":{},\"deltaTruncated\":{},\"changed\":[",
            report.delta_total, report.delta_offset, report.delta_truncated
        );
        for (i, (sheet, coord, value)) in report.changed_cells.iter().enumerate() {
            if i > 0 {
                out.push(',');
            }
            out.push_str("{\"sheet\":\"");
            ConsorsOfficeIpcRouter::escape_json_into(&mut out, sheet);
            out.push_str("\",\"cell\":\"");
            coord.write_a1(&mut out);
            out.push_str("\",\"value\":\"");
            ConsorsOfficeIpcRouter::escape_json_into(&mut out, value);
            out.push_str("\"}");
        }
        let _ = write!(
            out,
            "],\"changedTruncated\":{},\"addedSheets\":[",
            report.changed_truncated
        );
        for (i, sheet_name) in report.added_sheets.iter().enumerate() {
            if i > 0 {
                out.push(',');
            }
            out.push('"');
            ConsorsOfficeIpcRouter::escape_json_into(&mut out, sheet_name);
            out.push('"');
        }
        let _ = write!(out, "],\"mirrorInvalidated\":{}", report.mirror_invalidated);
    }
    if !report.unmerged_boxes.is_empty() {
        out.push_str(",\"unmergedRanges\":[");
        for (i, (_, bx)) in report.unmerged_boxes.iter().enumerate() {
            if i > 0 {
                out.push(',');
            }
            out.push('"');
            out.push_str(&format_cell_box_a1(bx));
            out.push('"');
        }
        out.push(']');
    }
    out.push('}');
    out
}

fn parse_max_time_ms(entries: &[(String, StrictJsonValue)]) -> Result<u64, ConsorsOfficeError> {
    match StrictJsonValue::get_field(entries, "maxTimeMs") {
        None | Some(StrictJsonValue::Null) => Ok(MAX_DRY_RUN_TIME_MS),
        Some(v) => {
            let ms = v.as_u64().ok_or_else(|| {
                ConsorsOfficeError::InvalidArgument(
                    "JSON 'maxTimeMs'는 1..=500 사이의 정수여야 합니다.".to_string(),
                )
            })?;
            if ms == 0 || ms > MAX_DRY_RUN_TIME_MS {
                return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                    "dryRun 시간 상한({ms}ms)은 1..={MAX_DRY_RUN_TIME_MS}ms 범위여야 합니다."
                )));
            }
            Ok(ms)
        }
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum SummaryCellKind {
    Number = 0,
    Date = 1,
    String = 2,
    Formula = 3,
    Bool = 4,
    Error = 5,
}

fn classify_summary_cell(raw: &str) -> (SummaryCellKind, Option<f64>) {
    if raw.starts_with('=') {
        return (SummaryCellKind::Formula, None);
    }
    let trimmed = raw.trim();
    if FormulaError::from_code(trimmed).is_some() {
        return (SummaryCellKind::Error, None);
    }
    if trimmed.eq_ignore_ascii_case("TRUE") || trimmed.eq_ignore_ascii_case("FALSE") {
        return (SummaryCellKind::Bool, None);
    }
    if let Some(n) = numeric_cell_value(trimmed) {
        return (SummaryCellKind::Number, Some(n));
    }
    if looks_like_date_text(trimmed) {
        return (SummaryCellKind::Date, None);
    }
    (SummaryCellKind::String, None)
}

fn looks_like_date_text(t: &str) -> bool {
    if t.len() < 8 || t.len() > 24 {
        return false;
    }
    if t.contains('년') && t.contains('월') {
        return normalize_date_iso(t).is_ok();
    }
    for sep in ['-', '/', '.'] {
        if t.contains(sep) {
            return normalize_date_iso(t).is_ok();
        }
    }
    false
}

fn clip_utf8_chars(s: &str, max_chars: usize) -> String {
    let mut out = String::new();
    for (count, ch) in s.chars().enumerate() {
        if count >= max_chars {
            out.push('…');
            break;
        }
        if matches!(ch, '\r' | '\n' | '\t') {
            out.push(' ');
        } else {
            out.push(ch);
        }
    }
    out
}

fn col_letters(mut col0: u32) -> String {
    let mut buf = [0u8; 4];
    let mut len = 0usize;
    let mut c = col0 + 1;
    while c > 0 && len < buf.len() {
        buf[len] = b'A' + ((c - 1) % 26) as u8;
        len += 1;
        c = (c - 1) / 26;
    }
    let _ = &mut col0;
    buf[..len].reverse();
    String::from_utf8_lossy(&buf[..len]).into_owned()
}

#[derive(Default)]
struct ColSummaryAcc {
    counts: [usize; 6],
    non_empty: usize,
    min_num: Option<f64>,
    max_num: Option<f64>,
    unique: HashSet<String>,
    unique_capped: bool,
    samples_by_kind: [Vec<(u32, String)>; 6],
}

fn clip_utf8_json_escaped_bytes(s: &str, max_bytes: usize) -> String {
    let mut out = String::new();
    let mut used = 0usize;
    for ch in s.chars() {
        let normalized = if matches!(ch, '\r' | '\n' | '\t') {
            ' '
        } else {
            ch
        };
        let esc_len = match normalized {
            '"' | '\\' => 2,
            c if (c as u32) < 0x20 => 6,
            c => c.len_utf8(),
        };
        if used + esc_len > max_bytes {
            break;
        }
        out.push(normalized);
        used += esc_len;
    }
    out
}

fn build_sheet_summary_json(
    session: &RecalcSession,
    requested_sheet: Option<&str>,
    max_bytes: usize,
) -> Result<String, ConsorsOfficeError> {
    let budget = max_bytes.clamp(MIN_SHEET_SUMMARY_BYTES, MAX_SHEET_SUMMARY_BYTES);
    let s_idx = match requested_sheet.map(str::trim).filter(|s| !s.is_empty()) {
        Some(name) => session.workbook().sheet_index(name).ok_or_else(|| {
            ConsorsOfficeError::InvalidArgument(format!("시트를 찾을 수 없습니다: {name}"))
        })?,
        None => 0,
    };
    let Some(sh) = session.sheet_at(s_idx) else {
        return Err(ConsorsOfficeError::InvalidArgument(
            "요약할 시트가 없습니다.".to_string(),
        ));
    };

    let mut min_row = u32::MAX;
    let mut max_row = 0u32;
    let mut min_col = u32::MAX;
    let mut max_col = 0u32;
    let cell_count = sh.raw_cells().len();
    let mut top_rows: BTreeMap<u32, Vec<(u32, &str)>> = BTreeMap::new();
    let mut cols: BTreeMap<u32, ColSummaryAcc> = BTreeMap::new();

    // True single-pass O(N) scan over active WorkbookEngine sheet cells.
    for (&coord, raw) in sh.raw_cells() {
        let (r, c) = (coord.row(), coord.col());
        min_row = min_row.min(r);
        max_row = max_row.max(r);
        min_col = min_col.min(c);
        max_col = max_col.max(c);

        // Keep only the 6 smallest row indices (header + top 5 sample rows).
        let keep_row = top_rows.len() < (MAX_SUMMARY_SAMPLE_ROWS + 1)
            || top_rows.keys().next_back().is_some_and(|&max_k| r <= max_k);
        if keep_row {
            top_rows.entry(r).or_default().push((c, raw.as_str()));
            while top_rows.len() > (MAX_SUMMARY_SAMPLE_ROWS + 1) {
                let _ = top_rows.pop_last();
            }
        }

        if raw.trim().is_empty() {
            continue;
        }
        let acc = cols.entry(c).or_default();
        let (kind, num_opt) = classify_summary_cell(raw);
        let k_idx = kind as usize;
        acc.counts[k_idx] += 1;
        acc.non_empty += 1;
        if let Some(n) = num_opt {
            acc.min_num = Some(acc.min_num.map_or(n, |cur| cur.min(n)));
            acc.max_num = Some(acc.max_num.map_or(n, |cur| cur.max(n)));
        }
        if !acc.unique_capped {
            if acc.unique.len() < MAX_SUMMARY_UNIQUE_TRACK {
                acc.unique.insert(clip_utf8_chars(raw.trim(), 24));
            } else if !acc.unique.contains(raw.trim()) {
                acc.unique_capped = true;
            }
        }
        if acc.samples_by_kind[k_idx].len() < 7 {
            acc.samples_by_kind[k_idx].push((r, clip_utf8_chars(raw.trim(), 24)));
        }
    }

    let (rows_dim, cols_dim, used_range) = if cell_count == 0 {
        (0u32, 0u32, "-".to_string())
    } else {
        let start = PackedCellCoordinate::new(min_row, min_col)
            .map(|c| c.to_a1())
            .unwrap_or_default();
        let end = PackedCellCoordinate::new(max_row, max_col)
            .map(|c| c.to_a1())
            .unwrap_or_default();
        (
            max_row - min_row + 1,
            max_col - min_col + 1,
            format!("{start}:{end}"),
        )
    };

    let has_header = cell_count > 0 && max_row > min_row;
    let data_rows = if has_header {
        (max_row - min_row) as usize
    } else {
        usize::from(cell_count > 0)
    };
    let header_cells: HashMap<u32, &str> = if cell_count > 0 {
        top_rows
            .get(&min_row)
            .map(|items| items.iter().copied().collect())
            .unwrap_or_default()
    } else {
        HashMap::new()
    };

    // Build column descriptors & collect format outliers.
    let mut col_jsons: Vec<String> = Vec::with_capacity(cols.len());
    let mut outlier_candidates: Vec<(u32, u32, String)> = Vec::new();
    let ordered_cols: Vec<u32> = cols.keys().copied().collect();

    for (&c, acc) in &cols {
        let col_label = col_letters(c);
        let header_raw = header_cells.get(&c).copied().unwrap_or("");
        let header = if header_raw.trim().is_empty() {
            col_label.clone()
        } else {
            clip_utf8_chars(header_raw.trim(), 20)
        };
        let mut adj_counts = acc.counts;
        let mut adj_non_empty = acc.non_empty;
        if has_header && !header_raw.trim().is_empty() {
            let (hk, _) = classify_summary_cell(header_raw);
            adj_counts[hk as usize] = adj_counts[hk as usize].saturating_sub(1);
            adj_non_empty = adj_non_empty.saturating_sub(1);
        }
        let dominant_idx = (0..5)
            .max_by_key(|&i| (adj_counts[i], usize::MAX - i))
            .unwrap_or(2);
        let dominant_kind = if adj_non_empty == 0 {
            "empty"
        } else {
            match dominant_idx {
                0 => "number",
                1 => "date",
                2 => "string",
                3 => "formula",
                _ => "bool",
            }
        };
        let nulls = data_rows.saturating_sub(adj_non_empty);
        let mut cj = String::with_capacity(96);
        cj.push_str("{\"c\":\"");
        cj.push_str(&col_label);
        cj.push_str("\",\"h\":\"");
        ConsorsOfficeIpcRouter::escape_json_into(&mut cj, &header);
        let _ = write!(
            cj,
            "\",\"t\":\"{dominant_kind}\",\"n\":{nulls},\"u\":{}",
            acc.unique.len()
        );
        if acc.unique_capped {
            cj.push_str(",\"uc\":true");
        }
        if dominant_idx == 0 {
            if let (Some(lo), Some(hi)) = (acc.min_num, acc.max_num) {
                let lo_s = consorsoffice_formats::sheet_engine::format_general_number(lo);
                let hi_s = consorsoffice_formats::sheet_engine::format_general_number(hi);
                let _ = write!(cj, ",\"min\":\"{lo_s}\",\"max\":\"{hi_s}\"");
            }
        }
        cj.push('}');
        col_jsons.push(cj);

        if adj_non_empty > 0 {
            for (k_idx, samples) in acc.samples_by_kind.iter().enumerate() {
                if k_idx == dominant_idx {
                    continue;
                }
                let actual_name = match k_idx {
                    0 => "number",
                    1 => "date",
                    2 => "string",
                    3 => "formula",
                    4 => "bool",
                    _ => "error",
                };
                for (r, val_txt) in samples {
                    if has_header && *r == min_row {
                        continue;
                    }
                    let mut oj = String::with_capacity(80);
                    let _ = write!(oj, "{{\"r\":{},\"c\":\"{col_label}\",\"v\":\"", r + 1);
                    ConsorsOfficeIpcRouter::escape_json_into(&mut oj, val_txt);
                    let _ = write!(
                        oj,
                        "\",\"exp\":\"{dominant_kind}\",\"got\":\"{actual_name}\"}}"
                    );
                    outlier_candidates.push((*r, c, oj));
                }
            }
        }
    }

    outlier_candidates.sort_by_key(|(r, c, _)| (*r, *c));
    outlier_candidates.truncate(MAX_SUMMARY_OUTLIERS);

    let mut sample_row_jsons: Vec<String> = Vec::new();
    for (&r, items) in &top_rows {
        if has_header && r == min_row {
            continue;
        }
        if sample_row_jsons.len() >= MAX_SUMMARY_SAMPLE_ROWS {
            break;
        }
        let row_map: HashMap<u32, &str> = items.iter().copied().collect();
        let mut rj = String::with_capacity(64);
        let _ = write!(rj, "{{\"r\":{},\"v\":[", r + 1);
        for (i, &c) in ordered_cols.iter().take(12).enumerate() {
            if i > 0 {
                rj.push(',');
            }
            let val = clip_utf8_chars(row_map.get(&c).copied().unwrap_or("").trim(), 16);
            rj.push('"');
            ConsorsOfficeIpcRouter::escape_json_into(&mut rj, &val);
            rj.push('"');
        }
        rj.push_str("]}");
        sample_row_jsons.push(rj);
    }

    // Progressive budget-strict serialization guaranteed <= `budget` (256..=1,536 B UTF-8 JSON).
    // Closing suffixes:
    //   columns:     `],"sampleRows":[],"outlierRows":[],"truncated":true}` (52 B)
    //   sampleRows:  `],"outlierRows":[],"truncated":true}`                 (36 B)
    //   outlierRows: `],"truncated":true}`                                  (19 B)
    const RESERVE_AFTER_COLUMNS: usize = 52;
    const RESERVE_AFTER_SAMPLES: usize = 36;
    const RESERVE_AFTER_OUTLIERS: usize = 19;

    let sheet_budget = budget.saturating_sub(184).clamp(8, 144);
    let sheet_clipped = clip_utf8_json_escaped_bytes(&clip_utf8_chars(&sh.name, 48), sheet_budget);
    let mut out = String::with_capacity(budget);
    out.push_str("{\"ok\":true,\"sheet\":\"");
    ConsorsOfficeIpcRouter::escape_json_into(&mut out, &sheet_clipped);
    out.push_str("\",\"dimensions\":{\"rows\":");
    let _ = write!(
        out,
        "{rows_dim},\"cols\":{cols_dim},\"cellCount\":{cell_count},\"usedRange\":\""
    );
    ConsorsOfficeIpcRouter::escape_json_into(&mut out, &used_range);
    out.push_str("\"},\"columns\":[");

    let mut truncated = false;

    for (i, cj) in col_jsons.iter().enumerate() {
        let sep = usize::from(i > 0);
        if out.len() + sep + cj.len() + RESERVE_AFTER_COLUMNS > budget {
            truncated = true;
            break;
        }
        if i > 0 {
            out.push(',');
        }
        out.push_str(cj);
    }
    out.push_str("],\"sampleRows\":[");
    for (i, rj) in sample_row_jsons.iter().enumerate() {
        let sep = usize::from(i > 0);
        if out.len() + sep + rj.len() + RESERVE_AFTER_SAMPLES > budget {
            truncated = true;
            break;
        }
        if i > 0 {
            out.push(',');
        }
        out.push_str(rj);
    }
    out.push_str("],\"outlierRows\":[");
    for (i, (_, _, oj)) in outlier_candidates.iter().enumerate() {
        let sep = usize::from(i > 0);
        if out.len() + sep + oj.len() + RESERVE_AFTER_OUTLIERS > budget {
            truncated = true;
            break;
        }
        if i > 0 {
            out.push(',');
        }
        out.push_str(oj);
    }
    if truncated {
        out.push_str("],\"truncated\":true}");
    } else {
        out.push_str("]}");
    }
    debug_assert!(out.len() <= budget);
    Ok(out)
}

impl ConsorsOfficeIpcRouter {
    /// Non-mutating 100k+ DAG dry-run (`sessionAction: "dryRun"`).
    /// Forks the session, drops the registry mutex before evaluation, and returns compact diff/error telemetry.
    pub(crate) fn sheet_session_dry_run(
        entries: &[(String, StrictJsonValue)],
        owner: &str,
    ) -> Result<String, ConsorsOfficeError> {
        let id = session_id(entries)?;
        let max_time_ms = parse_max_time_ms(entries)?;
        let direct_changes = parse_changes(entries)?;
        if direct_changes.len() > MAX_DRY_RUN_CHANGES {
            return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                "dryRun 변경 셀 수({})가 상한({MAX_DRY_RUN_CHANGES}개)을 초과했습니다.",
                direct_changes.len()
            )));
        }

        let Some(handle) = registry().checkout(id, owner, Instant::now()) else {
            return Ok(EXPIRED.to_string());
        };
        let (mut fork, default_sheet) = {
            let Ok(session) = handle.lock() else {
                registry().forget(id);
                return Ok(EXPIRED.to_string());
            };
            let default_sheet = session.sheet_name(0).unwrap_or("Sheet1").to_string();
            let fork = session.fork_for_dry_run(Duration::from_millis(max_time_ms));
            (fork, default_sheet)
        };
        // Live session mutex is now dropped before any dry-run mutation or DAG recalculation.

        let mut structures = Vec::new();
        if let Some(st_val) = StrictJsonValue::get_field(entries, "structure")
            .filter(|v| !matches!(v, StrictJsonValue::Null))
        {
            let obj = st_val.as_object().ok_or_else(|| {
                ConsorsOfficeError::InvalidArgument("'structure'는 객체여야 합니다.".to_string())
            })?;
            structures.push(parse_dry_run_axis_edit(obj, &default_sheet)?);
        }
        if let Some(arr_val) = StrictJsonValue::get_field(entries, "structures")
            .filter(|v| !matches!(v, StrictJsonValue::Null))
        {
            let arr = arr_val.as_array().ok_or_else(|| {
                ConsorsOfficeError::InvalidArgument("'structures'는 배열이어야 합니다.".to_string())
            })?;
            if structures.len().saturating_add(arr.len()) > MAX_DRY_RUN_OPS {
                return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                    "dryRun 구조 변경 수가 상한({MAX_DRY_RUN_OPS}개)을 초과했습니다."
                )));
            }
            for item in arr {
                let obj = item.as_object().ok_or_else(|| {
                    ConsorsOfficeError::InvalidArgument(
                        "'structures' 항목은 객체여야 합니다.".to_string(),
                    )
                })?;
                structures.push(parse_dry_run_axis_edit(obj, &default_sheet)?);
            }
        }

        let session_hidden = registry().hidden_rows_map(id, owner);
        let session_merges = registry().merges_map(id, owner);
        let mut vector_ops = Vec::new();
        if let Some(v_val) = StrictJsonValue::get_field(entries, "vectorOp")
            .filter(|v| !matches!(v, StrictJsonValue::Null))
        {
            let obj = v_val.as_object().ok_or_else(|| {
                ConsorsOfficeError::InvalidArgument("'vectorOp'는 객체여야 합니다.".to_string())
            })?;
            vector_ops.push(parse_vector_op_spec(obj, Some(entries), &default_sheet)?);
        }
        if let Some(arr_val) = StrictJsonValue::get_field(entries, "vectorOps")
            .filter(|v| !matches!(v, StrictJsonValue::Null))
        {
            let arr = arr_val.as_array().ok_or_else(|| {
                ConsorsOfficeError::InvalidArgument("'vectorOps'는 배열이어야 합니다.".to_string())
            })?;
            if vector_ops.len().saturating_add(arr.len()) > MAX_DRY_RUN_OPS {
                return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                    "dryRun 벡터 연산 수가 상한({MAX_DRY_RUN_OPS}개)을 초과했습니다."
                )));
            }
            for item in arr {
                let obj = item.as_object().ok_or_else(|| {
                    ConsorsOfficeError::InvalidArgument(
                        "'vectorOps' 항목은 객체여야 합니다.".to_string(),
                    )
                })?;
                vector_ops.push(parse_vector_op_spec(obj, Some(entries), &default_sheet)?);
            }
        }

        let report = execute_session_changes(
            &mut fork,
            &session_hidden,
            &session_merges,
            direct_changes,
            structures,
            vector_ops,
            SessionReportLimits::default(),
        )?;
        Ok(format_report_json(id, None, &report))
    }

    /// Single-pass O(N) large-sheet schema & outlier summary capped strictly at `maxBytes`
    /// (optional, clamped `256..=1,536` bytes UTF-8 JSON; Fail-Closed on invalid/zero).
    pub(crate) fn sheet_session_summarize(
        entries: &[(String, StrictJsonValue)],
        owner: &str,
    ) -> Result<String, ConsorsOfficeError> {
        let id = session_id(entries)?;
        let sheet = Self::optional_json_str(entries, "sheet")?;
        let max_bytes = match StrictJsonValue::get_field(entries, "maxBytes") {
            None | Some(StrictJsonValue::Null) => MAX_SHEET_SUMMARY_BYTES,
            Some(v) => {
                let raw = v
                    .as_u64()
                    .and_then(|n| usize::try_from(n).ok())
                    .ok_or_else(|| {
                        ConsorsOfficeError::InvalidArgument(
                            "JSON 'maxBytes'는 양의 정수여야 합니다.".to_string(),
                        )
                    })?;
                if raw == 0 {
                    return Err(ConsorsOfficeError::InvalidArgument(
                        "JSON 'maxBytes'는 1 이상이어야 합니다.".to_string(),
                    ));
                }
                raw.clamp(MIN_SHEET_SUMMARY_BYTES, MAX_SHEET_SUMMARY_BYTES)
            }
        };
        let Some(handle) = registry().checkout(id, owner, Instant::now()) else {
            return Ok(EXPIRED.to_string());
        };
        let Ok(session) = handle.lock() else {
            registry().forget(id);
            return Ok(EXPIRED.to_string());
        };
        build_sheet_summary_json(&session, sheet, max_bytes)
    }

    /// Deterministic Rust vector operation (`sessionAction: "vectorOp"`) supporting both
    /// Shadow Patch preview (`dryRun: true`) and atomic live commit (`dryRun: false`).
    pub(crate) fn sheet_session_vector_op(
        entries: &[(String, StrictJsonValue)],
        owner: &str,
    ) -> Result<String, ConsorsOfficeError> {
        let id = session_id(entries)?;
        let dry_run = matches!(
            StrictJsonValue::get_field(entries, "dryRun"),
            Some(StrictJsonValue::Bool(true))
        );
        let default_delta_limit = if dry_run { 0 } else { DEFAULT_DELTA_LIMIT };
        let delta_limit = match StrictJsonValue::get_field(entries, "deltaLimit") {
            None | Some(StrictJsonValue::Null) => default_delta_limit,
            Some(v) => {
                let lim = v
                    .as_u64()
                    .and_then(|n| usize::try_from(n).ok())
                    .ok_or_else(|| {
                        ConsorsOfficeError::InvalidArgument(
                            "'deltaLimit'는 0..=4096 범위의 정수여야 합니다.".to_string(),
                        )
                    })?;
                if lim > MAX_DELTA_LIMIT {
                    return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                        "deltaLimit({lim})가 허용 상한({MAX_DELTA_LIMIT}개)을 초과했습니다."
                    )));
                }
                lim
            }
        };
        let delta_offset = match StrictJsonValue::get_field(entries, "deltaOffset") {
            None | Some(StrictJsonValue::Null) => 0,
            Some(v) => v
                .as_u64()
                .and_then(|n| usize::try_from(n).ok())
                .ok_or_else(|| {
                    ConsorsOfficeError::InvalidArgument(
                        "'deltaOffset'는 0 이상의 정수여야 합니다.".to_string(),
                    )
                })?,
        };
        let op_entries = match StrictJsonValue::get_field(entries, "operation")
            .filter(|v| !matches!(v, StrictJsonValue::Null))
        {
            Some(v) => v.as_object().ok_or_else(|| {
                ConsorsOfficeError::InvalidArgument("'operation'은 객체여야 합니다.".to_string())
            })?,
            None => entries,
        };

        let Some(handle) = registry().checkout(id, owner, Instant::now()) else {
            return Ok(EXPIRED.to_string());
        };
        let session_hidden = registry().hidden_rows_map(id, owner);
        let session_merges = registry().merges_map(id, owner);

        if dry_run {
            let max_time_ms = parse_max_time_ms(entries)?;
            let (mut fork, default_sheet) = {
                let Ok(session) = handle.lock() else {
                    registry().forget(id);
                    return Ok(EXPIRED.to_string());
                };
                let default_sheet = session.sheet_name(0).unwrap_or("Sheet1").to_string();
                let fork = session.fork_for_dry_run(Duration::from_millis(max_time_ms));
                (fork, default_sheet)
            };
            let spec = parse_vector_op_spec(op_entries, Some(entries), &default_sheet)?;
            let report = execute_session_changes(
                &mut fork,
                &session_hidden,
                &session_merges,
                Vec::new(),
                Vec::new(),
                vec![spec],
                SessionReportLimits {
                    delta_limit,
                    delta_offset,
                    changed_limit: 0,
                },
            )?;
            return Ok(format_report_json(id, Some(true), &report));
        }

        // Atomic live commit: validate & expand on session, enforce registry budget, recalculate.
        let Ok(mut session) = handle.lock() else {
            registry().forget(id);
            return Ok(EXPIRED.to_string());
        };
        let default_sheet = session.sheet_name(0).unwrap_or("Sheet1").to_string();
        let spec = parse_vector_op_spec(op_entries, Some(entries), &default_sheet)?;
        let report = execute_session_changes(
            &mut session,
            &session_hidden,
            &session_merges,
            Vec::new(),
            Vec::new(),
            vec![spec],
            SessionReportLimits {
                delta_limit,
                delta_offset,
                changed_limit: MAX_DELTA_LIMIT,
            },
        )?;
        let mut updated_merges: Vec<(String, Vec<CellBox>)> = Vec::new();
        if !report.unmerged_boxes.is_empty() {
            let mut by_sheet: HashMap<String, Vec<CellBox>> = HashMap::new();
            for (sh_name, bx) in &report.unmerged_boxes {
                by_sheet.entry(sh_name.clone()).or_default().push(*bx);
            }
            for (sh_name, removed) in by_sheet {
                let remaining: Vec<CellBox> = session_merges
                    .get(&sh_name.to_ascii_lowercase())
                    .map(|existing| {
                        existing
                            .iter()
                            .copied()
                            .filter(|b| !removed.contains(b))
                            .collect()
                    })
                    .unwrap_or_default();
                let _ = session.set_sheet_merges(&sh_name, remaining.clone());
                updated_merges.push((sh_name, remaining));
            }
        }
        let after = session.footprint();
        drop(session);
        if !registry().fits(id, after) {
            registry().forget(id);
            return Ok(REFUSED.to_string());
        }
        registry().record_footprint(id, after);
        for (sh_name, remaining) in updated_merges {
            registry().record_merges(id, &sh_name, remaining);
        }
        Ok(format_report_json(id, Some(false), &report))
    }

    /// Bounded O(viewport) rectangular cell reader (`sessionAction: "readViewport"` / `"readWindow"`)
    /// capped strictly at 4,096 cells so the WebUI can mirror visible rows without syncing 200k cells.
    pub(crate) fn sheet_session_read_viewport(
        entries: &[(String, StrictJsonValue)],
        owner: &str,
    ) -> Result<String, ConsorsOfficeError> {
        let id = session_id(entries)?;
        let requested_sheet = Self::optional_json_str(entries, "sheet")?;
        let parse_coord = |key: &str, max: u32| -> Result<u32, ConsorsOfficeError> {
            let n = StrictJsonValue::get_field(entries, key)
                .and_then(StrictJsonValue::as_u64)
                .and_then(|v| u32::try_from(v).ok())
                .ok_or_else(|| {
                    ConsorsOfficeError::InvalidArgument(format!(
                        "JSON '{key}'는 0..={max} 범위의 정수여야 합니다."
                    ))
                })?;
            if n > max {
                return Err(ConsorsOfficeError::InvalidArgument(format!(
                    "JSON '{key}'({n})가 최대 허용 인덱스({max})를 초과했습니다."
                )));
            }
            Ok(n)
        };
        let row_start = parse_coord("rowStart", MAX_SHEET_ROW_IDX)?;
        let row_end = parse_coord("rowEnd", MAX_SHEET_ROW_IDX)?;
        let col_start = parse_coord("colStart", MAX_SHEET_COL_IDX)?;
        let col_end = parse_coord("colEnd", MAX_SHEET_COL_IDX)?;
        if row_start > row_end || col_start > col_end {
            return Err(ConsorsOfficeError::InvalidArgument(
                "readViewport 범위의 시작 인덱스가 끝 인덱스보다 클 수 없습니다.".to_string(),
            ));
        }
        let rows_span = usize::try_from(row_end - row_start + 1).unwrap_or(usize::MAX);
        let cols_span = usize::try_from(col_end - col_start + 1).unwrap_or(usize::MAX);
        let window_cells = rows_span.saturating_mul(cols_span);
        if window_cells > MAX_VIEWPORT_CELLS {
            return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                "readViewport 요청 셀 수({window_cells})가 허용 상한({MAX_VIEWPORT_CELLS}개)을 초과했습니다."
            )));
        }

        let Some(handle) = registry().checkout(id, owner, Instant::now()) else {
            return Ok(EXPIRED.to_string());
        };
        let Ok(session) = handle.lock() else {
            registry().forget(id);
            return Ok(EXPIRED.to_string());
        };
        let s_idx = match requested_sheet.map(str::trim).filter(|s| !s.is_empty()) {
            Some(name) => session.workbook().sheet_index(name).ok_or_else(|| {
                ConsorsOfficeError::InvalidArgument(format!("시트를 찾을 수 없습니다: {name}"))
            })?,
            None => 0,
        };
        let Some(sh) = session.sheet_at(s_idx) else {
            return Err(ConsorsOfficeError::InvalidArgument(
                "조회할 시트가 없습니다.".to_string(),
            ));
        };
        let total_populated = sh.raw_cells().len();
        let mut out = String::with_capacity(256 + window_cells.min(512) * 48);
        out.push_str("{\"ok\":true,\"session\":\"");
        ConsorsOfficeIpcRouter::escape_json_into(&mut out, id);
        out.push_str("\",\"sheet\":\"");
        ConsorsOfficeIpcRouter::escape_json_into(&mut out, &sh.name);
        let _ = write!(
            out,
            "\",\"rowStart\":{row_start},\"rowEnd\":{row_end},\"colStart\":{col_start},\"colEnd\":{col_end},\"totalPopulatedCells\":{total_populated},\"cells\":["
        );
        let mut emitted = 0usize;
        for r in row_start..=row_end {
            for c in col_start..=col_end {
                let Ok(coord) = PackedCellCoordinate::new(r, c) else {
                    continue;
                };
                let raw_opt = sh.raw_cells().get(&coord);
                let val_opt = session.prev_value(s_idx, coord);
                if raw_opt.is_none() && val_opt.is_none() {
                    continue;
                }
                let raw = raw_opt.map_or("", String::as_str);
                let (value, is_error) = match val_opt {
                    Some(v) => (
                        v.to_display_string(),
                        matches!(v, EvaluatedCellValue::Error(_)),
                    ),
                    None => (raw.to_string(), false),
                };
                if raw.is_empty() && value.is_empty() {
                    continue;
                }
                if emitted > 0 {
                    out.push(',');
                }
                let _ = write!(out, "{{\"row\":{r},\"col\":{c},\"cell\":\"");
                coord.write_a1(&mut out);
                out.push_str("\",\"raw\":\"");
                ConsorsOfficeIpcRouter::escape_json_into(&mut out, raw);
                out.push_str("\",\"value\":\"");
                ConsorsOfficeIpcRouter::escape_json_into(&mut out, &value);
                let _ = write!(out, "\",\"error\":{is_error}}}");
                emitted += 1;
            }
        }
        out.push_str("]}");
        Ok(out)
    }

    /// Bounded formula precedent/dependent/cross-sheet tracer (`sessionAction: "tracePrecedents"`).
    pub(crate) fn sheet_session_trace_precedents(
        entries: &[(String, StrictJsonValue)],
        owner: &str,
    ) -> Result<String, ConsorsOfficeError> {
        const MAX_TRACE_REFS: usize = 256;
        const MAX_DEP_FORMULA_SCAN: usize = 50_000;
        let id = session_id(entries)?;
        let requested_sheet = Self::optional_json_str(entries, "sheet")?;
        let cell_raw = Self::optional_json_str(entries, "cell")?
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .ok_or_else(|| {
                ConsorsOfficeError::InvalidArgument(
                    "tracePrecedents에는 'cell' 좌표가 필요합니다.".to_string(),
                )
            })?;
        let target_coord = PackedCellCoordinate::parse_a1(cell_raw)?;
        let max_depth = match StrictJsonValue::get_field(entries, "maxDepth") {
            None | Some(StrictJsonValue::Null) => 1usize,
            Some(v) => v
                .as_u64()
                .and_then(|u| usize::try_from(u).ok())
                .filter(|&d| (1..=5).contains(&d))
                .ok_or_else(|| {
                    ConsorsOfficeError::InvalidArgument(
                        "'maxDepth'는 1..=5 범위의 정수여야 합니다.".to_string(),
                    )
                })?,
        };

        let Some(handle) = registry().checkout(id, owner, Instant::now()) else {
            return Ok(EXPIRED.to_string());
        };
        let Ok(session) = handle.lock() else {
            registry().forget(id);
            return Ok(EXPIRED.to_string());
        };
        let target_s_idx = match requested_sheet.map(str::trim).filter(|s| !s.is_empty()) {
            Some(name) => session.workbook().sheet_index(name).ok_or_else(|| {
                ConsorsOfficeError::InvalidArgument(format!("시트를 찾을 수 없습니다: {name}"))
            })?,
            None => 0,
        };
        let target_sheet_name = session
            .sheet_name(target_s_idx)
            .unwrap_or("Sheet1")
            .to_string();

        #[derive(Clone)]
        struct RefNode {
            sheet: String,
            r0: u32,
            c0: u32,
            r1: u32,
            c1: u32,
            cross_sheet: bool,
            depth: usize,
        }

        let format_ref_box = |r0: u32, c0: u32, r1: u32, c1: u32| -> String {
            let a = PackedCellCoordinate::new(r0, c0)
                .map(|c| c.to_a1())
                .unwrap_or_default();
            if r0 == r1 && c0 == c1 {
                a
            } else {
                let b = PackedCellCoordinate::new(r1, c1)
                    .map(|c| c.to_a1())
                    .unwrap_or_default();
                format!("{a}:{b}")
            }
        };

        let mut precedents: Vec<RefNode> = Vec::new();
        let mut cross_sheet_refs: Vec<String> = Vec::new();
        let mut cross_seen: HashSet<String> = HashSet::new();
        let mut truncated = false;

        // BFS up to max_depth for precedents
        let mut frontier: Vec<(usize, PackedCellCoordinate, usize)> =
            vec![(target_s_idx, target_coord, 1)];
        let mut visited: HashSet<(usize, PackedCellCoordinate)> = HashSet::new();
        visited.insert((target_s_idx, target_coord));
        while let Some((s_idx, coord, depth)) = frontier.pop() {
            let Some(sh) = session.sheet_at(s_idx) else {
                continue;
            };
            let Some(raw) = sh.raw_cells().get(&coord) else {
                continue;
            };
            if !raw.starts_with('=') {
                continue;
            }
            let Some((found, hit_cap)) = collect_formula_refs(
                raw,
                &sh.name,
                MAX_TRACE_REFS.saturating_sub(precedents.len()),
            ) else {
                continue;
            };
            if hit_cap {
                truncated = true;
            }
            for item in found {
                let node = RefNode {
                    sheet: item.sheet,
                    r0: item.r0,
                    c0: item.c0,
                    r1: item.r1,
                    c1: item.c1,
                    cross_sheet: item.cross_sheet,
                    depth,
                };
                let ref_str = format_ref_box(node.r0, node.c0, node.r1, node.c1);
                if node.cross_sheet {
                    let qual = format!("{}!{ref_str}", node.sheet);
                    if cross_seen.insert(qual.clone()) {
                        cross_sheet_refs.push(qual);
                    }
                }
                if depth < max_depth && node.r0 == node.r1 && node.c0 == node.c1 {
                    if let (Some(next_s), Ok(next_c)) = (
                        session.workbook().sheet_index(&node.sheet),
                        PackedCellCoordinate::new(node.r0, node.c0),
                    ) {
                        if visited.insert((next_s, next_c)) {
                            frontier.push((next_s, next_c, depth + 1));
                        }
                    }
                }
                if precedents.len() < MAX_TRACE_REFS {
                    precedents.push(node);
                } else {
                    truncated = true;
                    break;
                }
            }
        }

        // Bounded scan for direct dependents across all workbook sheets
        let mut dependents: Vec<(String, PackedCellCoordinate, bool)> = Vec::new();
        let mut scanned_formulas = 0usize;
        let (tr, tc) = (target_coord.row(), target_coord.col());
        'dep_scan: for s_idx in 0..session.sheet_count() {
            let Some(sh) = session.sheet_at(s_idx) else {
                continue;
            };
            let mut formula_cells: Vec<(PackedCellCoordinate, &str)> = sh
                .raw_cells()
                .iter()
                .filter(|(_, raw)| raw.starts_with('='))
                .map(|(&c, raw)| (c, raw.as_str()))
                .collect();
            formula_cells.sort_by_key(|(c, _)| (c.row(), c.col()));
            for (coord, raw) in formula_cells {
                if s_idx == target_s_idx && coord == target_coord {
                    continue;
                }
                scanned_formulas += 1;
                if scanned_formulas > MAX_DEP_FORMULA_SCAN {
                    truncated = true;
                    break 'dep_scan;
                }
                let Some((refs, _)) = collect_formula_refs(raw, &sh.name, 64) else {
                    continue;
                };
                let hits_target = refs.iter().any(|n| {
                    n.sheet.eq_ignore_ascii_case(&target_sheet_name)
                        && (n.r0..=n.r1).contains(&tr)
                        && (n.c0..=n.c1).contains(&tc)
                });
                if hits_target {
                    let cross = s_idx != target_s_idx;
                    if cross {
                        let qual = format!("{}!{}", sh.name, coord.to_a1());
                        if cross_seen.insert(qual.clone()) {
                            cross_sheet_refs.push(qual);
                        }
                    }
                    if dependents.len() < MAX_TRACE_REFS {
                        dependents.push((sh.name.clone(), coord, cross));
                    } else {
                        truncated = true;
                        break 'dep_scan;
                    }
                }
            }
        }

        let target_raw = session
            .sheet_at(target_s_idx)
            .and_then(|sh| sh.raw_cells().get(&target_coord))
            .map(String::as_str)
            .unwrap_or("");
        let target_val = session
            .prev_value(target_s_idx, target_coord)
            .map(EvaluatedCellValue::to_display_string)
            .unwrap_or_else(|| target_raw.to_string());

        let mut out = String::with_capacity(512);
        out.push_str("{\"ok\":true,\"session\":\"");
        ConsorsOfficeIpcRouter::escape_json_into(&mut out, id);
        out.push_str("\",\"sheet\":\"");
        ConsorsOfficeIpcRouter::escape_json_into(&mut out, &target_sheet_name);
        out.push_str("\",\"cell\":\"");
        target_coord.write_a1(&mut out);
        out.push_str("\",\"formula\":\"");
        ConsorsOfficeIpcRouter::escape_json_into(&mut out, target_raw);
        out.push_str("\",\"value\":\"");
        ConsorsOfficeIpcRouter::escape_json_into(&mut out, &target_val);
        out.push_str("\",\"precedents\":[");
        for (i, p) in precedents.iter().enumerate() {
            if i > 0 {
                out.push(',');
            }
            let r_str = format_ref_box(p.r0, p.c0, p.r1, p.c1);
            out.push_str("{\"sheet\":\"");
            ConsorsOfficeIpcRouter::escape_json_into(&mut out, &p.sheet);
            out.push_str("\",\"ref\":\"");
            out.push_str(&r_str);
            let _ = write!(
                out,
                "\",\"crossSheet\":{},\"depth\":{}}}",
                p.cross_sheet, p.depth
            );
        }
        out.push_str("],\"dependents\":[");
        for (i, (sh_name, coord, cross)) in dependents.iter().enumerate() {
            if i > 0 {
                out.push(',');
            }
            out.push_str("{\"sheet\":\"");
            ConsorsOfficeIpcRouter::escape_json_into(&mut out, sh_name);
            out.push_str("\",\"cell\":\"");
            coord.write_a1(&mut out);
            let _ = write!(out, "\",\"crossSheet\":{cross}}}");
        }
        out.push_str("],\"crossSheetRefs\":[");
        for (i, r) in cross_sheet_refs.iter().enumerate() {
            if i > 0 {
                out.push(',');
            }
            out.push('"');
            ConsorsOfficeIpcRouter::escape_json_into(&mut out, r);
            out.push('"');
        }
        let _ = write!(out, "],\"truncated\":{truncated}}}");
        Ok(out)
    }

    /// Bounded anomaly scanner (`sessionAction: "detectAnomalies"`): duplicate rows/keys,
    /// whitespace & format mismatches, and statistical IQR / Z-score numeric outliers.
    pub(crate) fn sheet_session_detect_anomalies(
        entries: &[(String, StrictJsonValue)],
        owner: &str,
    ) -> Result<String, ConsorsOfficeError> {
        const MAX_ANOMALY_SCAN_CELLS: usize = 100_000;
        const MAX_ANOMALIES_PER_KIND: usize = 128;

        let id = session_id(entries)?;
        let requested_sheet = Self::optional_json_str(entries, "sheet")?;
        let range_str = Self::optional_json_str(entries, "range")?.ok_or_else(|| {
            ConsorsOfficeError::InvalidArgument(
                "detectAnomalies에는 'range' 필드가 필요합니다.".to_string(),
            )
        })?;
        let range = parse_vector_range(range_str)?;
        if range.cell_count() > MAX_ANOMALY_SCAN_CELLS {
            return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                "detectAnomalies 범위 셀 수({})가 상한({MAX_ANOMALY_SCAN_CELLS}개)을 초과했습니다.",
                range.cell_count()
            )));
        }
        let key_col: Option<u32> = match Self::optional_json_str(entries, "keyColumn")?
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            None => None,
            Some(col) => {
                if col.len() > 3 || !col.bytes().all(|b| b.is_ascii_alphabetic()) {
                    return Err(ConsorsOfficeError::InvalidArgument(format!(
                        "유효하지 않은 keyColumn입니다: '{col}'"
                    )));
                }
                let upper = col.to_ascii_uppercase();
                let coord = PackedCellCoordinate::parse_a1(&format!("{upper}1"))?;
                Some(coord.col())
            }
        };
        let method = Self::optional_json_str(entries, "method")?
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("all");
        if !matches!(method, "all" | "duplicates" | "format" | "outliers") {
            return Err(ConsorsOfficeError::InvalidArgument(format!(
                "지원하지 않는 이상치 탐지 방식입니다: '{method}'"
            )));
        }

        let Some(handle) = registry().checkout(id, owner, Instant::now()) else {
            return Ok(EXPIRED.to_string());
        };
        let Ok(session) = handle.lock() else {
            registry().forget(id);
            return Ok(EXPIRED.to_string());
        };
        let s_idx = match requested_sheet.map(str::trim).filter(|s| !s.is_empty()) {
            Some(name) => session.workbook().sheet_index(name).ok_or_else(|| {
                ConsorsOfficeError::InvalidArgument(format!("시트를 찾을 수 없습니다: {name}"))
            })?,
            None => 0,
        };
        let Some(sh) = session.sheet_at(s_idx) else {
            return Err(ConsorsOfficeError::InvalidArgument(
                "검사할 시트가 없습니다.".to_string(),
            ));
        };

        let (r0, r1) = (
            range.start.row().min(range.end.row()),
            range.start.row().max(range.end.row()),
        );
        let (c0, c1) = (
            range.start.col().min(range.end.col()),
            range.start.col().max(range.end.col()),
        );
        let has_header = r1 > r0;
        let data_r0 = if has_header { r0 + 1 } else { r0 };

        let mut rows_data: BTreeMap<u32, BTreeMap<u32, String>> = BTreeMap::new();
        let mut scanned_cells = 0usize;
        for (&coord, raw) in sh.raw_cells() {
            let (r, c) = (coord.row(), coord.col());
            if (data_r0..=r1).contains(&r) && (c0..=c1).contains(&c) && !raw.is_empty() {
                let effective = if raw.starts_with('=') {
                    session
                        .prev_value(s_idx, coord)
                        .map(EvaluatedCellValue::to_display_string)
                        .unwrap_or_else(|| raw.clone())
                } else {
                    raw.clone()
                };
                rows_data.entry(r).or_default().insert(c, effective);
                scanned_cells += 1;
            }
        }

        let mut truncated = false;
        let mut duplicates: Vec<(u32, u32, String)> = Vec::new();
        let mut format_mismatches: Vec<(
            u32,
            u32,
            String,
            &'static str,
            &'static str,
            &'static str,
        )> = Vec::new();
        let mut outliers: Vec<(u32, u32, f64, f64, String)> = Vec::new();

        // 1. Duplicate rows / keys
        if matches!(method, "all" | "duplicates") {
            let mut seen_keys: HashMap<String, u32> = HashMap::new();
            for (&r, cols) in &rows_data {
                let key = match key_col {
                    Some(kc) => cols
                        .get(&kc)
                        .map(|s| s.trim().to_lowercase())
                        .unwrap_or_default(),
                    None => {
                        let mut sig = String::new();
                        for c in c0..=c1 {
                            if c > c0 {
                                sig.push('\x1f');
                            }
                            if let Some(v) = cols.get(&c) {
                                sig.push_str(&v.trim().to_lowercase());
                            }
                        }
                        sig
                    }
                };
                if key.trim().is_empty() {
                    continue;
                }
                if let Some(&first_r) = seen_keys.get(&key) {
                    if duplicates.len() < MAX_ANOMALIES_PER_KIND {
                        duplicates.push((r, first_r, clip_utf8_chars(&key, 64)));
                    } else {
                        truncated = true;
                        break;
                    }
                } else {
                    seen_keys.insert(key, r);
                }
            }
        }

        // Collect per-column stats for format mismatch & outlier checks
        let mut col_kinds: BTreeMap<u32, [usize; 6]> = BTreeMap::new();
        let mut col_nums: BTreeMap<u32, Vec<(u32, f64)>> = BTreeMap::new();
        let mut col_cells: BTreeMap<u32, Vec<(u32, &str, SummaryCellKind)>> = BTreeMap::new();
        for (&r, cols) in &rows_data {
            for (&c, val) in cols {
                let (kind, num_opt) = classify_summary_cell(val);
                col_kinds.entry(c).or_insert([0; 6])[kind as usize] += 1;
                col_cells
                    .entry(c)
                    .or_default()
                    .push((r, val.as_str(), kind));
                if let Some(n) = num_opt {
                    col_nums.entry(c).or_default().push((r, n));
                }
            }
        }

        // 2. Whitespace & format/type mismatches
        if matches!(method, "all" | "format") {
            let kind_name = |idx: usize| -> &'static str {
                match idx {
                    0 => "number",
                    1 => "date",
                    2 => "string",
                    3 => "formula",
                    4 => "bool",
                    _ => "error",
                }
            };
            'fmt_scan: for (&c, cells) in &col_cells {
                let counts = col_kinds.get(&c).copied().unwrap_or([0; 6]);
                let total: usize = counts.iter().sum();
                let dom_idx = (0..5)
                    .max_by_key(|&i| (counts[i], usize::MAX - i))
                    .unwrap_or(2);
                let dom_name = kind_name(dom_idx);
                for &(r, val, kind) in cells {
                    let has_ws_issue = val != val.trim() || val.contains("  ");
                    if has_ws_issue {
                        if format_mismatches.len() < MAX_ANOMALIES_PER_KIND {
                            format_mismatches.push((
                                r,
                                c,
                                clip_utf8_chars(val, 48),
                                "whitespace",
                                "trimmed",
                                "extra_whitespace",
                            ));
                        } else {
                            truncated = true;
                            break 'fmt_scan;
                        }
                    } else if total >= 3 && kind as usize != dom_idx && counts[dom_idx] * 2 >= total
                    {
                        if format_mismatches.len() < MAX_ANOMALIES_PER_KIND {
                            format_mismatches.push((
                                r,
                                c,
                                clip_utf8_chars(val, 48),
                                "type_mismatch",
                                dom_name,
                                kind_name(kind as usize),
                            ));
                        } else {
                            truncated = true;
                            break 'fmt_scan;
                        }
                    }
                }
            }
        }

        // 3. Statistical numeric outliers (IQR fence + Z-score > 3.0)
        if matches!(method, "all" | "outliers") {
            'out_scan: for (&c, vals) in &col_nums {
                if vals.len() < 4 {
                    continue;
                }
                let mut sorted: Vec<f64> = vals.iter().map(|(_, v)| *v).collect();
                sorted.sort_by(|a, b| a.total_cmp(b));
                let n = sorted.len();
                let q1 = sorted[n / 4];
                let q3 = sorted[(3 * n) / 4];
                let iqr = q3 - q1;
                let lo_fence = q1 - 1.5 * iqr;
                let hi_fence = q3 + 1.5 * iqr;

                // Overflow-safe scaled mean & stddev so extreme finite f64 inputs (e.g. 1e308)
                // never produce inf/NaN during sum or squared-difference accumulation.
                let max_abs = sorted.iter().fold(0.0_f64, |acc, &v| acc.max(v.abs()));
                let scale = if max_abs > 1.0 { max_abs } else { 1.0 };
                let mut mean_s = 0.0_f64;
                let mut m2_s = 0.0_f64;
                for (idx, &v) in sorted.iter().enumerate() {
                    let x = v / scale;
                    let delta = x - mean_s;
                    mean_s += delta / ((idx + 1) as f64);
                    let delta2 = x - mean_s;
                    m2_s += delta * delta2;
                }
                let stddev_s = (m2_s / (n as f64)).sqrt();

                for &(r, v) in vals {
                    let iqr_out = iqr.is_finite() && iqr > 0.0 && (v < lo_fence || v > hi_fence);
                    let raw_z = if stddev_s.is_finite() && stddev_s > 0.0 {
                        ((v / scale) - mean_s) / stddev_s
                    } else {
                        0.0
                    };
                    let z = if raw_z.is_finite() { raw_z } else { 0.0 };
                    let z_out = stddev_s.is_finite() && stddev_s > 0.0 && z.abs() > 3.0;
                    if iqr_out || z_out {
                        if outliers.len() < MAX_ANOMALIES_PER_KIND {
                            let fence_desc = format!(
                                "[{}, {}]",
                                consorsoffice_formats::sheet_engine::format_general_number(
                                    lo_fence
                                ),
                                consorsoffice_formats::sheet_engine::format_general_number(
                                    hi_fence
                                )
                            );
                            outliers.push((r, c, v, z, fence_desc));
                        } else {
                            truncated = true;
                            break 'out_scan;
                        }
                    }
                }
            }
        }

        let total_anomalies = duplicates.len() + format_mismatches.len() + outliers.len();
        let mut out = String::with_capacity(512);
        out.push_str("{\"ok\":true,\"session\":\"");
        ConsorsOfficeIpcRouter::escape_json_into(&mut out, id);
        out.push_str("\",\"sheet\":\"");
        ConsorsOfficeIpcRouter::escape_json_into(&mut out, &sh.name);
        out.push_str("\",\"range\":\"");
        ConsorsOfficeIpcRouter::escape_json_into(&mut out, range_str.trim());
        let _ = write!(
            out,
            "\",\"scannedRows\":{},\"scannedCells\":{scanned_cells},\"duplicates\":[",
            rows_data.len()
        );
        for (i, (r, first_r, key)) in duplicates.iter().enumerate() {
            if i > 0 {
                out.push(',');
            }
            let _ = write!(
                out,
                "{{\"row\":{},\"firstRow\":{},\"key\":\"",
                r + 1,
                first_r + 1
            );
            ConsorsOfficeIpcRouter::escape_json_into(&mut out, key);
            out.push_str("\"}");
        }
        out.push_str("],\"formatMismatches\":[");
        for (i, (r, c, val, issue, exp, got)) in format_mismatches.iter().enumerate() {
            if i > 0 {
                out.push(',');
            }
            let cell_a1 = PackedCellCoordinate::new(*r, *c)
                .map(|coord| coord.to_a1())
                .unwrap_or_default();
            let _ = write!(
                out,
                "{{\"cell\":\"{cell_a1}\",\"row\":{},\"col\":\"{}\",\"value\":\"",
                r + 1,
                col_letters(*c)
            );
            ConsorsOfficeIpcRouter::escape_json_into(&mut out, val);
            let _ = write!(
                out,
                "\",\"issue\":\"{issue}\",\"expected\":\"{exp}\",\"got\":\"{got}\"}}"
            );
        }
        out.push_str("],\"outliers\":[");
        for (i, (r, c, v, z, fence)) in outliers.iter().enumerate() {
            if i > 0 {
                out.push(',');
            }
            let cell_a1 = PackedCellCoordinate::new(*r, *c)
                .map(|coord| coord.to_a1())
                .unwrap_or_default();
            let val_s = consorsoffice_formats::sheet_engine::format_general_number(*v);
            let z_safe = if z.is_finite() { *z } else { 0.0 };
            let _ = write!(
                out,
                "{{\"cell\":\"{cell_a1}\",\"row\":{},\"col\":\"{}\",\"value\":\"{val_s}\",\"zScore\":{z_safe:.2},\"iqrFence\":\"",
                r + 1,
                col_letters(*c)
            );
            ConsorsOfficeIpcRouter::escape_json_into(&mut out, fence);
            out.push_str("\"}");
        }
        let _ = write!(
            out,
            "],\"totalAnomalies\":{total_anomalies},\"truncated\":{truncated}}}"
        );
        Ok(out)
    }

    /// Evaluates inline sheets/cells via the Step 5 OSS backend (`ironcalc_base`) and returns an
    /// O(viewport) [`consorsoffice_formats::sheet_engine::oss_backend::ViewportWindow`] JSON
    /// payload (`sessionAction: "ossEvaluate"`).
    pub(crate) fn sheet_session_oss_evaluate(
        entries: &[(String, StrictJsonValue)],
    ) -> Result<String, ConsorsOfficeError> {
        use consorsoffice_formats::sheet_engine::oss_backend::OssWorkbookEngine;

        let sheet_items = StrictJsonValue::get_field(entries, "sheets")
            .and_then(StrictJsonValue::as_array)
            .ok_or_else(|| {
                ConsorsOfficeError::InvalidArgument(
                    "ossEvaluate에는 'sheets' 문자열 배열이 필요합니다.".to_string(),
                )
            })?;
        let mut sheet_names = Vec::with_capacity(sheet_items.len());
        for item in sheet_items {
            let name = item
                .as_str()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| {
                    ConsorsOfficeError::InvalidArgument(
                        "ossEvaluate 'sheets' 항목은 비어 있지 않은 문자열이어야 합니다."
                            .to_string(),
                    )
                })?;
            sheet_names.push(name);
        }

        let mut engine = OssWorkbookEngine::new_with_sheets(&sheet_names)?;
        if let Some(cells_val) = StrictJsonValue::get_field(entries, "cells")
            .filter(|v| !matches!(v, StrictJsonValue::Null))
        {
            let arr = cells_val.as_array().ok_or_else(|| {
                ConsorsOfficeError::InvalidArgument(
                    "ossEvaluate 'cells'는 배열이어야 합니다.".to_string(),
                )
            })?;
            if arr.len() > MAX_VIEWPORT_CELLS {
                return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                    "ossEvaluate 입력 셀 수({})가 상한({MAX_VIEWPORT_CELLS}개)을 초과했습니다.",
                    arr.len()
                )));
            }
            for item in arr {
                let obj = item.as_object().ok_or_else(|| {
                    ConsorsOfficeError::InvalidArgument(
                        "ossEvaluate 'cells' 항목은 객체여야 합니다.".to_string(),
                    )
                })?;
                let sh_name = Self::optional_json_str(obj, "sheet")?.unwrap_or(sheet_names[0]);
                let s_idx = engine.sheet_index(sh_name).ok_or_else(|| {
                    ConsorsOfficeError::InvalidArgument(format!(
                        "시트를 찾을 수 없습니다: {sh_name}"
                    ))
                })?;
                let cell_a1 = Self::optional_json_str(obj, "cell")?.ok_or_else(|| {
                    ConsorsOfficeError::InvalidArgument(
                        "ossEvaluate 셀 항목에 'cell'이 필요합니다.".to_string(),
                    )
                })?;
                let coord = PackedCellCoordinate::parse_a1(cell_a1.trim())?;
                let raw = Self::optional_json_str(obj, "value")?.unwrap_or("");
                engine.set_cell_input(s_idx, coord.row(), coord.col(), raw)?;
            }
        }

        engine.evaluate();

        let target_sheet_idx = match Self::optional_json_str(entries, "sheet")?
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            Some(name) => engine.sheet_index(name).ok_or_else(|| {
                ConsorsOfficeError::InvalidArgument(format!("시트를 찾을 수 없습니다: {name}"))
            })?,
            None => 0,
        };
        let viewport = parse_oss_viewport(entries, target_sheet_idx)?;
        let window = engine.query_viewport(viewport)?;
        let payload = serde_json::json!({
            "ok": true,
            "backend": "oss_formula_engine",
            "sheets": engine.sheet_names(),
            "lossReport": engine.loss_report(),
            "viewport": window,
        });
        serde_json::to_string(&payload).map_err(|e| {
            eprintln!("sheet session serialize error: {e}");
            ConsorsOfficeError::InvalidArgument(
                "스프레드시트 결과를 처리하지 못했습니다.".to_string(),
            )
        })
    }

    /// Runs Fail-Closed PD-262 preflight, multi-format ingestion, formula evaluation,
    /// chart/pivot loss auditing, and O(viewport) virtual grid windowing on a base64 spreadsheet
    /// payload (`sessionAction: "ossAudit"`).
    pub(crate) fn sheet_session_oss_audit(
        entries: &[(String, StrictJsonValue)],
    ) -> Result<String, ConsorsOfficeError> {
        use consorsoffice_formats::sheet_engine::oss_backend::OssWorkbookEngine;

        let b64 = Self::optional_json_str(entries, "payloadBase64")?
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .ok_or_else(|| {
                ConsorsOfficeError::InvalidArgument(
                    "ossAudit에는 'payloadBase64' 필드가 필요합니다.".to_string(),
                )
            })?;
        let bytes = consorsoffice_formats::base64_codec::decode(b64).ok_or_else(|| {
            ConsorsOfficeError::InvalidArgument(
                "ossAudit 'payloadBase64' 디코딩에 실패했습니다.".to_string(),
            )
        })?;
        let engine = OssWorkbookEngine::from_bytes(&bytes)?;
        let target_sheet_idx = match Self::optional_json_str(entries, "sheet")?
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            Some(name) => engine.sheet_index(name).ok_or_else(|| {
                ConsorsOfficeError::InvalidArgument(format!("시트를 찾을 수 없습니다: {name}"))
            })?,
            None => 0,
        };
        let viewport = parse_oss_viewport(entries, target_sheet_idx)?;
        let window = engine.query_viewport(viewport)?;
        let payload = serde_json::json!({
            "ok": true,
            "backend": "oss_spreadsheet_engine",
            "containerKind": engine.container_kind(),
            "sheets": engine.sheet_summaries(),
            "lossReport": engine.loss_report(),
            "viewport": window,
        });
        serde_json::to_string(&payload).map_err(|e| {
            eprintln!("sheet audit serialize error: {e}");
            ConsorsOfficeError::InvalidArgument(
                "스프레드시트 검사 결과를 처리하지 못했습니다.".to_string(),
            )
        })
    }
}

fn parse_oss_viewport(
    entries: &[(String, StrictJsonValue)],
    sheet_idx: usize,
) -> Result<consorsoffice_formats::sheet_engine::oss_backend::VirtualGridViewport, ConsorsOfficeError>
{
    use consorsoffice_formats::sheet_engine::oss_backend::VirtualGridViewport;
    let opt_u32 = |key: &str, default: u32| -> Result<u32, ConsorsOfficeError> {
        match StrictJsonValue::get_field(entries, key) {
            None | Some(StrictJsonValue::Null) => Ok(default),
            Some(v) => v
                .as_u64()
                .and_then(|n| u32::try_from(n).ok())
                .ok_or_else(|| {
                    ConsorsOfficeError::InvalidArgument(format!(
                        "JSON '{key}'는 0 이상의 정수여야 합니다."
                    ))
                }),
        }
    };
    let row_start = opt_u32("rowStart", 0)?;
    let row_end = opt_u32("rowEnd", 63)?;
    let col_start = opt_u32("colStart", 0)?;
    let col_end = opt_u32("colEnd", 15)?;
    VirtualGridViewport::new(sheet_idx, row_start, row_end, col_start, col_end)
}

#[cfg(test)]
pub(crate) fn execute_merge_by_schema_for_test(
    session: &mut RecalcSession,
    source_sheets: Vec<String>,
    target_sheet: String,
) -> Result<(), ConsorsOfficeError> {
    let spec = VectorOpSpec::MergeBySchema {
        source_sheets,
        target_sheet,
        header_aliases: Vec::new(),
        deduplicate_by: None,
        include_source_col: false,
    };
    let empty_hidden = HashMap::new();
    let empty_merges = HashMap::new();
    let _ = execute_session_changes(
        session,
        &empty_hidden,
        &empty_merges,
        Vec::new(),
        Vec::new(),
        vec![spec],
        SessionReportLimits::default(),
    )?;
    Ok(())
}
