//! The time one evaluation request may take (PD-215). The sheet engine stops a pass at the limit and
//! reports the cells it did not reach as having no value (never as an error). An answer the page
//! shows leaves those cells out and says `timedOut`; a file keeps its formulas without cached values
//! where a format can (XLSX, ODS and the formula records of XLS recalculate on open) and refuses the
//! save where the format would have to hold the values (CSV, PDF, XLS values, documents).

use crate::ConsorsOfficeIpcRouter;
use consorsoffice_formats::sheet_engine::{
    EvaluatedCellValue, SpillArea, WorkbookBatchEvaluation, WorkbookEngine, WorkbookEvalTarget,
    MAX_EVAL_TIME,
};
use consorsoffice_formats::ConsorsOfficeError;
use std::fmt::Write as _;
use std::time::Duration;

/// The longest a save or conversion calculates the formulas it writes values for. Nobody is typing
/// into the window meanwhile and the alternative is a refused save, so it is longer than
/// [`MAX_EVAL_TIME`].
pub(crate) const MAX_SAVE_EVAL_TIME: Duration = Duration::from_secs(60);

#[cfg(test)]
thread_local! {
    static TEST_LIMIT: std::cell::Cell<Option<Duration>> = const { std::cell::Cell::new(None) };
}

/// The limit of one request that evaluates a workbook for the page.
pub(crate) fn eval_time() -> Duration {
    #[cfg(test)]
    if let Some(limit) = TEST_LIMIT.with(std::cell::Cell::get) {
        return limit;
    }
    MAX_EVAL_TIME
}

/// The limit of one save or conversion.
pub(crate) fn save_eval_time() -> Duration {
    #[cfg(test)]
    if let Some(limit) = TEST_LIMIT.with(std::cell::Cell::get) {
        return limit;
    }
    MAX_SAVE_EVAL_TIME
}

/// Sets `limit` as the limit of every request on this test thread until the guard is dropped.
#[cfg(test)]
pub(crate) struct LimitGuard;

#[cfg(test)]
impl LimitGuard {
    pub(crate) fn set(limit: Duration) -> Self {
        TEST_LIMIT.with(|cell| cell.set(Some(limit)));
        Self
    }
}

#[cfg(test)]
impl Drop for LimitGuard {
    fn drop(&mut self) {
        TEST_LIMIT.with(|cell| cell.set(None));
    }
}

/// Evaluates `requests` (`(sheet, cell or formula)`) for an answer the page shows.
pub(crate) fn evaluate(
    wb: &WorkbookEngine,
    requests: &[(&str, &str)],
    anchor: Option<consorsoffice_formats::sheet_engine::PackedCellCoordinate>,
) -> WorkbookBatchEvaluation {
    let targets: Vec<WorkbookEvalTarget<'_>> = requests
        .iter()
        .map(|&(sheet, expr)| WorkbookEvalTarget {
            sheet,
            expr,
            anchor,
        })
        .collect();
    wb.evaluate_targets_within(&targets, eval_time())
}

/// Appends an already JSON-escaped value as a quoted string, or `null`.
fn push_optional_escaped_string(out: &mut String, value: Option<&str>) {
    match value {
        Some(value) => {
            out.push('"');
            out.push_str(value);
            out.push('"');
        }
        None => out.push_str("null"),
    }
}

/// The stateless `evaluate_sheet` answer: a target the pass did not reach is `null` (the page keeps
/// the value it shows) and left out of `values`; `timedOut` is added when any was not reached.
pub(crate) fn answer(requests: &[(&str, &str)], batch: &WorkbookBatchEvaluation) -> String {
    let displayed: Vec<Option<String>> = (0..requests.len())
        .map(|i| {
            (!batch.is_unreached(i)).then(|| {
                ConsorsOfficeIpcRouter::escape_json_str(&batch.values[i].to_display_string())
            })
        })
        .collect();
    let mut out = String::with_capacity(160usize.saturating_add(requests.len().saturating_mul(64)));
    out.push_str("{\"query\":\"");
    ConsorsOfficeIpcRouter::escape_json_into(&mut out, requests[0].1);
    out.push_str("\",\"value\":");
    push_optional_escaped_string(&mut out, displayed[0].as_deref());
    out.push_str(",\"values\":{");
    let mut first = true;
    for (i, &(sheet, expr)) in requests.iter().enumerate() {
        let Some(value) = displayed[i].as_deref() else {
            continue;
        };
        if !first {
            out.push(',');
        }
        first = false;
        out.push('"');
        ConsorsOfficeIpcRouter::escape_json_into(&mut out, sheet);
        out.push('!');
        ConsorsOfficeIpcRouter::escape_json_into(&mut out, expr);
        out.push_str("\":\"");
        out.push_str(value);
        out.push('"');
    }
    out.push_str("},\"targetValues\":[");
    for (i, value) in displayed.iter().enumerate() {
        if i > 0 {
            out.push(',');
        }
        push_optional_escaped_string(&mut out, value.as_deref());
    }
    out.push_str("],\"circular\":");
    out.push_str(if batch.circular { "true" } else { "false" });
    if !batch.spills.is_empty() {
        out.push_str(",\"spills\":");
        push_spill_areas_json(&mut out, &batch.spills);
    }
    if batch.has_hyperlink_formulas || !batch.formula_links.is_empty() {
        out.push_str(",\"formulaLinks\":[");
        for (i, (sheet, coord)) in batch.formula_links.iter().enumerate() {
            if i > 0 {
                out.push(',');
            }
            out.push('"');
            ConsorsOfficeIpcRouter::escape_json_into(&mut out, sheet);
            out.push('!');
            ConsorsOfficeIpcRouter::escape_json_into(&mut out, &coord.to_a1());
            out.push('"');
        }
        out.push(']');
    }
    out.push('}');
    with_timed_out(out, batch.timed_out)
}

fn push_spill_areas_json(out: &mut String, areas: &[SpillArea]) {
    out.push('[');
    for (i, a) in areas.iter().enumerate() {
        if i > 0 {
            out.push(',');
        }
        out.push_str("{\"sheet\":\"");
        ConsorsOfficeIpcRouter::escape_json_into(out, &a.sheet);
        out.push_str("\",\"cell\":\"");
        ConsorsOfficeIpcRouter::escape_json_into(out, &a.anchor.to_a1());
        let _ = write!(
            out,
            "\",\"rows\":{},\"cols\":{},\"blocked\":{},\"values\":[",
            a.rows, a.cols, a.blocked
        );
        for (vi, v) in a.values.iter().enumerate() {
            if vi > 0 {
                out.push(',');
            }
            out.push('"');
            ConsorsOfficeIpcRouter::escape_json_into(out, &v.to_display_string());
            out.push('"');
        }
        out.push(']');
        if !a.links.is_empty() {
            out.push_str(",\"links\":[");
            for (li, &b) in a.links.iter().enumerate() {
                if li > 0 {
                    out.push(',');
                }
                out.push_str(if b { "true" } else { "false" });
            }
            out.push(']');
        }
        out.push('}');
    }
    out.push(']');
}

/// `[{"sheet","cell","rows","cols","blocked","values"}, ...]`: the arrays that spill with the values of their
/// area, row by row (PD-217).
pub(crate) fn spill_areas_json(areas: &[SpillArea]) -> String {
    let mut out = String::with_capacity(2usize.saturating_add(areas.len().saturating_mul(96)));
    push_spill_areas_json(&mut out, areas);
    out
}

/// Evaluates `targets` for a file. With `complete` the save is refused when the pass did not reach
/// every target; without it an unreached target is `None` and its formula is written with no value.
/// The values come with the arrays that spill (PD-217): the cells they fill belong in a file as values.
pub(crate) fn evaluate_for_file(
    wb: &WorkbookEngine,
    targets: &[WorkbookEvalTarget<'_>],
    complete: bool,
) -> Result<(Vec<Option<EvaluatedCellValue>>, Vec<SpillArea>), ConsorsOfficeError> {
    let batch = wb.evaluate_targets_within(targets, save_eval_time());
    if complete && batch.timed_out {
        return Err(refused());
    }
    let WorkbookBatchEvaluation {
        values,
        unreached,
        spills,
        ..
    } = batch;
    let values = values
        .into_iter()
        .enumerate()
        .map(|(i, v)| (!unreached.get(i).copied().unwrap_or(false)).then_some(v))
        .collect();
    Ok((values, spills))
}

pub(crate) fn refused() -> ConsorsOfficeError {
    ConsorsOfficeError::ResourceBudgetExceeded(
        "수식 계산이 제한 시간을 넘어 저장할 수 없습니다.".into(),
    )
}

/// `json` (an object) with `"timedOut":true` added when the pass ran out of time.
pub(crate) fn with_timed_out(mut json: String, timed_out: bool) -> String {
    if timed_out && json.ends_with('}') {
        json.pop();
        json.push_str(",\"timedOut\":true}");
    }
    json
}
