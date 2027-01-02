//! Open-source spreadsheet engine backend powered by permissive pure-Rust crates
//! (see `THIRD_PARTY_NOTICES.md` for crate versions and licenses):
//! - resilient `.xlsx`/`.xlsm`/`.xls`/`.ods` spreadsheet reader crate (MIT)
//! - `ironcalc_base` formula evaluation and workbook model (MIT OR Apache-2.0)
//! - `rust_xlsxwriter` standards-compliant `.xlsx` writer (MIT OR Apache-2.0)
//!
//! All untrusted container bytes pass through Fail-Closed PD-262 ZIP/XML/OLE2/dimension
//! preflights and OOXML feature-loss auditing BEFORE entering the reader or calculation core.

pub mod engine;
pub mod normalizer;
pub mod paint_ir_adapter;
pub mod preflight;
pub mod writer;

pub use engine::{
    OssCellKind, OssCellSnapshot, OssSheetSummary, OssWorkbookEngine, UnmergeFillResult,
    ViewportCell, ViewportMergeBox, ViewportWindow, VirtualGridViewport, MAX_OSS_GRID_COLS,
    MAX_OSS_GRID_ROWS, MAX_OSS_SHEETS, MAX_OSS_TOTAL_CELLS, MAX_OSS_VIEWPORT_CELLS,
};
pub use normalizer::{normalize_number_clean_kr, shift_formula_relative_rows};
pub use paint_ir_adapter::{
    viewport_to_page_layer_tree, workbook_to_page_layer_tree, SheetPaintOptions,
};
pub use preflight::{
    detect_container_kind, preflight_and_audit_spreadsheet, preflight_and_audit_xlsx,
    OssPreflightLimits, OssPreflightSummary, SheetFeatureLossReport, SpreadsheetContainerKind,
    UnsupportedFeatureKind, UnsupportedSheetFeature,
};
pub use writer::{
    write_workbook_xlsx_bytes, write_workbook_xlsx_bytes_with_limits, OssWriteLimits,
};
