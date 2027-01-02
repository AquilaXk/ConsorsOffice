//! ConsorsOffice SHEET engine backed by permissive pure-Rust open-source crates
//! (`ironcalc_base`, `calamine`, `rust_xlsxwriter`, `quick-xml`, `zip`, `encoding_rs`,
//! `ooxml_crypto`, `pdf-writer`, `paint_ir`, `font_layer`), clamped to ConsorsOffice PD-262
//! security budgets with neutral Korean errors.

pub mod axis;
pub mod codec_csv;
pub mod codec_ods;
pub mod codec_xls;
pub mod codec_xlsx;
pub(crate) mod decode_preflight;
pub mod display;
pub mod filter;
pub mod filterxml;
pub(crate) mod fn_catalog;
pub(crate) mod forecast_ets;
pub(crate) mod forecast_ets_opt;
pub(crate) mod formula_ast;
pub(crate) mod formula_ext;
pub(crate) mod groupby_ext;
pub mod names_pivots;
pub(crate) mod ods;
pub mod oss_backend;
pub mod render;
pub mod rules;
pub mod session;
pub mod sort_keys;
pub mod types;
pub mod whatif;
pub mod whatif_analysis;
pub mod workbook;
pub(crate) mod xls;
pub(crate) mod xlsx;

pub use axis::{
    follow_sheet_change_links, follow_sheet_change_names, quote_sheet_name, rewrite_formula_refs,
    rewrite_sheet_names, shift_boxes, shift_filter, shift_levels, shift_link_targets, shift_names,
    shift_outline, shift_row_heights, shift_runs, shift_table, shift_tables, shift_widths, Axis,
    AxisBudget, AxisEdit, AxisEditReport, EditKind, FilterShift, SheetChange,
};
pub use display::{
    code_shows_date, compile_for_page, format_cell_value, format_for_page, format_for_page_typed,
    format_typed_cell_value, general_display, serial_to_ymd_current_system, CellText,
    CompiledNumFmt, FormatColor,
};
pub use names_pivots::{
    pivot_error_of, pivot_error_value, validate_names, DynamicPivotSpec, DynamicPivotSummary,
    NameIssue, NameTable, PivotError, PivotFieldFilter, PivotSpec, PivotTableDef, PivotValueDef,
    MAX_PIVOT_FIELDS, MAX_REGISTERED_PIVOTS, MAX_REGISTERED_PIVOT_BYTES,
};
pub use render::{
    build_isolated_font_db, export_sheet_pdf, host_sheet_font_db, register_host_sheet_font,
    render_workbook_first_page_png, IsolatedSheetFontDb, SheetPdfRenderOptions,
};
pub use rules::{
    collect_formula_refs, decode_visuals, encode_visuals, follow_sheet_change, shift_rules,
    validate_formula_syntax, validate_input, Bar, CellVisual, FormulaRefBox, Icon, PackedVisuals,
    ParsedFormula, RuleRuntime, Verdict,
};
pub use session::{
    Budget, CellChange, ChangedCell, Footprint, RecalcError, RecalcOutcome, RecalcSession,
    RuleUpdates,
};
pub use sort_keys::{sort_order, sorted_formula, SortColumn, SortKey, MAX_SORT_KEYS};
#[cfg(any(test, feature = "bench"))]
pub use types::wildcard_match_alloc_baseline;
pub use types::{
    compute_sheet_id, enter_calc_options, enter_date_system, format_general_number, in_date_1904,
    in_iteration, in_manual_calc, normalize_open_formula_references, wildcard_match,
    CalcOptionsGuard, CellMap, CellRange, CellValueKind, CoordHasher, DateSystemGuard, DetMap,
    DetSet, DetWordHasher, EvaluatedCellValue, FastMap, FormulaError, MemoTable,
    PackedCellCoordinate, PackedWorkbookCoord, PivotAggregation, PivotTableSummary, SheetCellMeta,
    SheetLock, SpillArea, SpillInfo, TypedCellChange, WorkbookBatchEvaluation, WorkbookEvalTarget,
    WorkbookMeta, MAX_CELL_TEXT_CHARS, MAX_EVAL_STEPS, MAX_EVAL_TIME, MAX_SPILL_CELLS,
    MAX_SPILL_ROUNDS, SERIAL_1904_OFFSET,
};
pub use workbook::{
    compile_formula_expr, BinaryOp, ChartModel, ChartPoint, ChartSeriesBuilder, ChartType, Expr,
    SheetEngine, WorkbookEngine, MAX_WORKBOOK_SHEETS, NAME_VALUE_CELLS,
};

/// Decoded spreadsheet sheets paired with their per-sheet [`crate::SheetStyling`] metadata.
pub type UnpackedWorkbook = (Vec<crate::OdsUnpacked>, Vec<(String, crate::SheetStyling)>);

/// PD-262 ZIP entry ceiling enforced on `.xlsx` / `.ods` archives.
pub const MAX_SHEET_ZIP_ENTRIES: usize = 4_096;
/// PD-262 maximum uncompressed-to-compressed ratio on spreadsheet archives.
pub const MAX_SHEET_COMPRESSION_RATIO: usize = 100;
/// PD-262 single decompressed entry cap (128 MiB, matching `ZipSecurityPolicy::default()`).
pub const MAX_SHEET_ENTRY_BYTES: usize = 128 * 1024 * 1024;
/// PD-262 cumulative archive decompressed cap (512 MiB, matching `ZipSecurityPolicy::default()`;
/// reconstructed document text/cells are additionally bounded at 256 MiB by `DecodeBudget`).
pub const MAX_SHEET_TOTAL_BYTES: usize = 512 * 1024 * 1024;
/// PD-262 PBKDF2 / Agile spinCount ceiling (`<= 1_000_000`).
pub const MAX_SHEET_SPIN_COUNT: u32 = 1_000_000;
/// Number of canonical worksheet functions provided by `ironcalc_base` + ConsorsOffice extensions.
pub const SUPPORTED_FUNCTION_COUNT: usize = fn_catalog::SHEET_FN_COUNT;
/// Compile-time pinned function count checked against `fn_catalog::SHEET_FN_COUNT`.
pub const EXPECTED_SUPPORTED_FUNCTION_COUNT: usize = 517;
const _: () = assert!(SUPPORTED_FUNCTION_COUNT == EXPECTED_SUPPORTED_FUNCTION_COUNT);

/// Returns the canonical sorted slice of all built-in and extension worksheet functions.
pub fn supported_function_names() -> &'static [&'static str] {
    fn_catalog::supported_function_names()
}
