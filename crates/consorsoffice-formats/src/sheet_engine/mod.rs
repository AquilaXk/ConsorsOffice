//! ConsorsOffice SHEET engine adapter backed by `xlsx6` (PD-958).
//!
//! All spreadsheet calculation (528 functions, dynamic arrays, volatile functions, 3D refs),
//! OOXML `.xlsx`/`.xlsm`/`.xltx` & encrypted OOXML I/O, OpenDocument `.ods` parity I/O,
//! BIFF8 `.xls` I/O, RFC 4180 / CP949 CSV/TSV I/O, Analysis ToolPak (19 tools), Simplex LP +
//! GRG Nonlinear + Evolutionary Solver, Goal Seek, Data Tables, Scenarios, Pivot Tables,
//! AutoFilter, Locale Collation, Number Formatting, and TrueType/PDF 1.7 rendering are backed
//! by `xlsx6`, clamped to ConsorsOffice PD-262 security budgets with neutral Korean errors.

pub mod axis;
pub mod codec_csv;
pub(crate) mod codec_meta;
pub mod codec_ods;
pub mod codec_rules;
pub mod codec_xls;
pub mod codec_xlsx;
pub(crate) mod decode_preflight;
pub mod display;
pub mod filter;
pub(crate) mod formula_ext;
pub mod names_pivots;
pub(crate) mod ods;
pub mod oss_backend;
pub mod render;
pub mod rules;
pub mod session;
pub mod sort_keys;
pub mod types;
pub mod whatif;
pub mod workbook;
pub(crate) mod xls;
pub(crate) mod xlsx;

use std::sync::OnceLock;

use xlsx6::edit::EngineError;
use xlsx6::grid::GridError;
use xlsx6::ooxml::{
    AgileCryptoLimits, CryptoError, OoxmlError, OoxmlSecurityLimits, ZipSecurityLimits,
};

use crate::{ConsorsOfficeError, DocumentFormat};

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
    build_isolated_font_db, export_sheet_pdf_via_xlsx6, host_sheet_font_db,
    register_host_sheet_font, render_workbook_first_page_png, SheetPdfRenderOptions,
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
/// Number of canonical worksheet functions provided by `xlsx6`.
pub const SUPPORTED_FUNCTION_COUNT: usize = xlsx6::formula::fn_registry::EXCEL_FN_CATALOG.len();
/// Compile-time pinned function count checked against `xlsx6::formula::fn_registry::EXCEL_FN_CATALOG.len()`.
pub const EXPECTED_SUPPORTED_FUNCTION_COUNT: usize = 528;
const _: () = assert!(SUPPORTED_FUNCTION_COUNT == EXPECTED_SUPPORTED_FUNCTION_COUNT);

/// Returns `xlsx6` [`OoxmlSecurityLimits`] clamped to ConsorsOffice PD-262 budgets.
pub fn consorsoffice_ooxml_limits() -> OoxmlSecurityLimits {
    let zip = ZipSecurityLimits::strict()
        .with_max_entries(MAX_SHEET_ZIP_ENTRIES)
        .with_max_compression_ratio(MAX_SHEET_COMPRESSION_RATIO)
        .with_max_single_entry_bytes(MAX_SHEET_ENTRY_BYTES)
        .with_max_total_uncompressed_bytes(MAX_SHEET_TOTAL_BYTES);
    OoxmlSecurityLimits::strict()
        .with_zip_limits(zip)
        .with_max_sheets(MAX_WORKBOOK_SHEETS)
}

/// Returns `xlsx6` [`AgileCryptoLimits`] clamped to ConsorsOffice PD-262 budgets (`spinCount <= 1_000_000`, plaintext package <= 256 MiB).
pub fn consorsoffice_agile_crypto_limits() -> AgileCryptoLimits {
    AgileCryptoLimits::strict()
        .with_max_spin_count(MAX_SHEET_SPIN_COUNT)
        .with_max_plaintext_bytes(crate::ooxml_crypto::MAX_ENCRYPTED_PLAINTEXT_BYTES)
}

/// Returns the canonical slice of all built-in worksheet functions supported by `xlsx6`.
pub fn supported_function_names() -> &'static [&'static str] {
    static NAMES: OnceLock<Vec<&'static str>> = OnceLock::new();
    NAMES
        .get_or_init(|| {
            xlsx6::formula::fn_registry::EXCEL_FN_CATALOG
                .iter()
                .map(|m| m.canonical)
                .collect()
        })
        .as_slice()
}

/// Maps an `xlsx6` OOXML/ZIP error into a neutral Korean [`ConsorsOfficeError`].
pub fn map_ooxml_error(err: OoxmlError) -> ConsorsOfficeError {
    match err {
        OoxmlError::EncryptedOle2Container => {
            ConsorsOfficeError::EncryptedDocumentUnsupported(DocumentFormat::Xlsx)
        }
        OoxmlError::UnsafeZipPath(_)
        | OoxmlError::DuplicateZipEntry(_)
        | OoxmlError::ForbiddenXmlDtdOrEntity => ConsorsOfficeError::SecurityViolation(
            "스프레드시트 파일에 허용되지 않는 경로, 중복 항목 또는 외부 엔티티가 포함되어 있습니다."
                .to_string(),
        ),
        OoxmlError::ZipLimitExceeded(_) | OoxmlError::SecurityLimitExceeded(_) => {
            ConsorsOfficeError::ResourceBudgetExceeded(
                "스프레드시트 파일이 허용 한도(엔트리 4,096개, 압축비 100:1, 항목당 128 MiB, 합계 512 MiB, 복원 256 MiB)를 초과했습니다.".to_string(),
            )
        }
        OoxmlError::LegacyBiffXlsContainer
        | OoxmlError::InvalidZipContainer(_)
        | OoxmlError::UnsupportedCompression(_)
        | OoxmlError::Deflate(_)
        | OoxmlError::CrcMismatch
        | OoxmlError::MalformedXml(_)
        | OoxmlError::InvalidSharedStringIndex(_) => ConsorsOfficeError::CorruptedContainer(
            "스프레드시트 파일 구조가 손상되었거나 지원하지 않는 형식입니다.".to_string(),
        ),
        _ => ConsorsOfficeError::CorruptedContainer(
            "스프레드시트 파일을 읽을 수 없습니다.".to_string(),
        ),
    }
}

/// Maps an `xlsx6` Agile crypto error into a neutral Korean [`ConsorsOfficeError`].
pub fn map_crypto_error(err: CryptoError) -> ConsorsOfficeError {
    match err {
        CryptoError::WrongPassword => ConsorsOfficeError::WrongPassword,
        CryptoError::SecurityLimitExceeded(_) => ConsorsOfficeError::ResourceBudgetExceeded(
            "암호화된 스프레드시트가 허용 한도(spinCount 1,000,000회, EncryptionInfo 256 KiB, 평문 패키지 256 MiB)를 초과했습니다.".to_string(),
        ),
        CryptoError::IntegrityCheckFailed => ConsorsOfficeError::CorruptedContainer(
            "암호화된 스프레드시트의 무결성 검증에 실패했습니다.".to_string(),
        ),
        CryptoError::UnsupportedAlgorithm(_) => {
            ConsorsOfficeError::EncryptedDocumentUnsupported(DocumentFormat::Xlsx)
        }
        _ => ConsorsOfficeError::CorruptedContainer(
            "암호화된 스프레드시트를 복호화할 수 없습니다.".to_string(),
        ),
    }
}

/// Maps an `xlsx6` [`GridError`] into a neutral Korean [`ConsorsOfficeError`].
pub fn map_grid_error(_err: GridError) -> ConsorsOfficeError {
    ConsorsOfficeError::InvalidArgument(
        "셀 좌표 또는 범위가 허용된 시트 경계를 벗어났습니다.".to_string(),
    )
}

/// Maps an `xlsx6` [`EngineError`] into a neutral Korean [`ConsorsOfficeError`].
pub fn map_engine_error(err: EngineError) -> ConsorsOfficeError {
    match err {
        EngineError::Ooxml(e) => map_ooxml_error(e),
        EngineError::Crypto(e) => map_crypto_error(e),
        EngineError::Grid(e) => map_grid_error(e),
        EngineError::SheetNotFound(_) => {
            ConsorsOfficeError::InvalidArgument("지정한 시트를 찾을 수 없습니다.".to_string())
        }
        EngineError::InvalidActionPayload(_)
        | EngineError::InvalidSheetName(_)
        | EngineError::InvalidDefinedName(_)
        | EngineError::InvalidPattern(_)
        | EngineError::PivotConfigError(_)
        | EngineError::ParseError(_) => ConsorsOfficeError::InvalidArgument(
            "스프레드시트 요청 인자가 올바르지 않습니다.".to_string(),
        ),
        _ => ConsorsOfficeError::FormulaError(
            "스프레드시트 엔진 처리 중 오류가 발생했습니다.".to_string(),
        ),
    }
}
