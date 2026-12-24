//! Spreadsheet cell formatting and column widths carried next to the plain cell values (PD-089).
//!
//! The value model of a sheet stays `(row, col, raw)`; formatting travels beside it as
//! [`SheetStyling`] so every existing codec signature keeps working. XLSX (`styles.xml`, `s="N"`,
//! `<cols>`) and ODS (automatic cell/column styles) read and write it.

use std::collections::BTreeMap;
use std::sync::Arc;

// XLSX and ODS style tables live beside this module's model; they are internal to the crate.
#[path = "ods_bounds.rs"]
pub(crate) mod ods_bounds;
#[path = "ods_cell_styles.rs"]
pub(crate) mod ods_cell_styles;
#[path = "ods_date_system.rs"]
pub(crate) mod ods_date_system;
#[path = "ods_default_style.rs"]
pub(crate) mod ods_default_style;
#[path = "ods_filter.rs"]
pub(crate) mod ods_filter;
#[path = "ods_grid.rs"]
pub(crate) mod ods_grid;
#[path = "ods_names.rs"]
pub(crate) mod ods_names;
#[path = "ods_numfmt.rs"]
pub(crate) mod ods_numfmt;
#[path = "ods_page.rs"]
pub(crate) mod ods_page;
#[path = "ods_protect.rs"]
pub(crate) mod ods_protect;
#[path = "ods_shapes.rs"]
pub(crate) mod ods_shapes;
#[path = "ods_sparklines.rs"]
pub(crate) mod ods_sparklines;
#[path = "ods_styles.rs"]
pub(crate) mod ods_styles;
#[path = "ods_view.rs"]
pub(crate) mod ods_view;
#[path = "ods_whatif.rs"]
pub(crate) mod ods_whatif;
#[path = "sheet_anchor_edit.rs"]
pub(crate) mod sheet_anchor_edit;
#[path = "sheet_calc_options.rs"]
pub(crate) mod sheet_calc_options;
#[path = "sheet_cell_style.rs"]
pub(crate) mod sheet_cell_style;
#[path = "sheet_cell_styles.rs"]
pub(crate) mod sheet_cell_styles;
#[path = "sheet_chart.rs"]
pub(crate) mod sheet_chart;
#[path = "sheet_default_col_width.rs"]
pub(crate) mod sheet_default_col_width;
#[path = "sheet_default_font.rs"]
pub(crate) mod sheet_default_font;
#[path = "sheet_digit_width.rs"]
pub(crate) mod sheet_digit_width;
#[path = "sheet_equation_omml.rs"]
pub(crate) mod sheet_equation_omml;
#[path = "sheet_filter.rs"]
pub(crate) mod sheet_filter;
#[path = "sheet_fonts.rs"]
pub(crate) mod sheet_fonts;
#[path = "sheet_links.rs"]
pub(crate) mod sheet_links;
#[path = "sheet_look.rs"]
pub(crate) mod sheet_look;
#[path = "sheet_media_notes.rs"]
pub(crate) mod sheet_media_notes;
#[path = "sheet_names.rs"]
pub(crate) mod sheet_names;
#[path = "sheet_numfmt.rs"]
pub(crate) mod sheet_numfmt;
#[path = "sheet_object_arrange.rs"]
pub(crate) mod sheet_object_arrange;
#[path = "sheet_page.rs"]
pub(crate) mod sheet_page;
#[path = "sheet_pivot.rs"]
pub(crate) mod sheet_pivot;
#[path = "sheet_protect.rs"]
pub(crate) mod sheet_protect;
#[path = "sheet_row_height.rs"]
pub(crate) mod sheet_row_height;
#[path = "sheet_row_offsets.rs"]
pub(crate) mod sheet_row_offsets;
#[path = "sheet_rules.rs"]
pub(crate) mod sheet_rules;
#[path = "sheet_shapes.rs"]
pub(crate) mod sheet_shapes;
#[path = "sheet_sparkline.rs"]
pub(crate) mod sheet_sparkline;
#[path = "sheet_spill.rs"]
pub(crate) mod sheet_spill;
#[path = "sheet_table.rs"]
pub(crate) mod sheet_table;
#[path = "sheet_view.rs"]
pub(crate) mod sheet_view;
#[path = "sheet_whatif.rs"]
pub(crate) mod sheet_whatif;
#[path = "structured_cells.rs"]
pub(crate) mod structured_cells;
#[path = "structured_edit.rs"]
pub(crate) mod structured_edit;
#[path = "structured_ref.rs"]
pub(crate) mod structured_ref;
#[path = "table_style.rs"]
pub(crate) mod table_style;
#[path = "xlsx_array_kind.rs"]
pub(crate) mod xlsx_array_kind;
#[path = "xlsx_bounds.rs"]
pub(crate) mod xlsx_bounds;
#[path = "xlsx_cell_styles.rs"]
pub(crate) mod xlsx_cell_styles;
#[path = "xlsx_charts.rs"]
pub(crate) mod xlsx_charts;
#[path = "xlsx_color.rs"]
pub(crate) mod xlsx_color;
#[path = "xlsx_comments.rs"]
pub(crate) mod xlsx_comments;
#[path = "xlsx_drawings.rs"]
pub(crate) mod xlsx_drawings;
#[path = "xlsx_dxf_border.rs"]
pub(crate) mod xlsx_dxf_border;
#[path = "xlsx_eta_funcs.rs"]
pub(crate) mod xlsx_eta_funcs;
#[path = "xlsx_filter.rs"]
pub(crate) mod xlsx_filter;
#[path = "xlsx_filter_dxf.rs"]
pub(crate) mod xlsx_filter_dxf;
#[path = "xlsx_formula_text.rs"]
pub(crate) mod xlsx_formula_text;
#[path = "xlsx_layout.rs"]
pub(crate) mod xlsx_layout;
#[path = "xlsx_names.rs"]
pub(crate) mod xlsx_names;
#[path = "xlsx_normal_font.rs"]
pub(crate) mod xlsx_normal_font;
#[path = "xlsx_page.rs"]
pub(crate) mod xlsx_page;
#[path = "xlsx_parts.rs"]
pub(crate) mod xlsx_parts;
#[path = "xlsx_phonetic.rs"]
pub(crate) mod xlsx_phonetic;
#[path = "xlsx_pivots.rs"]
pub(crate) mod xlsx_pivots;
#[path = "xlsx_protect.rs"]
pub(crate) mod xlsx_protect;
#[path = "xlsx_sheet.rs"]
pub(crate) mod xlsx_sheet;
#[path = "xlsx_sheet_meta.rs"]
pub(crate) mod xlsx_sheet_meta;
#[path = "xlsx_sheet_writer.rs"]
pub(crate) mod xlsx_sheet_writer;
#[path = "xlsx_single_operator.rs"]
pub(crate) mod xlsx_single_operator;
#[path = "xlsx_slicers.rs"]
pub(crate) mod xlsx_slicers;
#[path = "xlsx_sparklines.rs"]
pub(crate) mod xlsx_sparklines;
#[path = "xlsx_styles.rs"]
pub(crate) mod xlsx_styles;
#[cfg(test)]
#[path = "xlsx_styles_tests.rs"]
mod xlsx_styles_tests;
#[path = "xlsx_view.rs"]
pub(crate) mod xlsx_view;

pub use sheet_anchor_edit::{AnchorCells, AnchorEdit};
pub use sheet_calc_options::{
    CalcMode, CalcOptions, DEFAULT_ITERATE_COUNT, DEFAULT_ITERATE_DELTA, MAX_ITERATE_COUNT,
    MAX_ITERATE_DELTA,
};
pub(crate) use sheet_cell_style::StyleKey;
pub use sheet_cell_style::{
    normalize_text_rotation, CellStyle, MAX_CELL_INDENT, MAX_TEXT_ROTATION, MIN_TEXT_ROTATION,
    STYLE_BOLD, STYLE_ITALIC, STYLE_STRIKE, STYLE_UNDERLINE, VERTICAL_TEXT_ROTATION,
};
pub use sheet_cell_styles::*;
pub use sheet_chart::*;
pub use sheet_default_col_width::{
    default_col_px, DefaultColWidth, DEFAULT_COL_PX, MAX_BASE_COL_WIDTH, MAX_COL_WIDTH_CHARS,
    MAX_DEFAULT_COL_PX, MIN_COL_WIDTH_CHARS,
};
pub use sheet_default_font::{
    DefaultFont, MAX_FONT_SIZE_PT, STANDARD_DIGIT_PX, STANDARD_FONT_NAME, STANDARD_FONT_SIZE_PT,
};
pub use sheet_digit_width::{max_digit_px, MAX_DIGIT_PX};
pub use sheet_equation_omml::{validate_sheet_omml, MAX_SHAPE_OMML_BYTES};
pub use sheet_filter::*;
pub use sheet_fonts::*;
pub use sheet_links::*;
pub use sheet_look::{
    parse_hex_rgb, BorderEdge, BorderLine, CellBorders, HAlign, VAlign, BORDER_DEFAULT_RGB,
};
pub use sheet_media_notes::*;
pub use sheet_names::*;
pub use sheet_numfmt::*;
pub use sheet_object_arrange::*;
pub use sheet_page::*;
pub use sheet_pivot::*;
pub use sheet_protect::*;
pub use sheet_row_height::{
    default_row_centipt_for_font, row_heights_within_bounds, RowHeight, RowHeights,
    CALIBRI_ROW_HEIGHT_CENTIPT, GRID_ROW_PX, MAX_ROW_HEIGHTS, MAX_ROW_HEIGHT_CENTIPT,
    STANDARD_ROW_HEIGHT_CENTIPT,
};
pub use sheet_row_offsets::{RowOffsets, SheetGrid};
pub use sheet_rules::*;
pub use sheet_shapes::*;
pub use sheet_sparkline::*;
pub use sheet_spill::*;
pub use sheet_table::{
    merges_clear_of_tables, table_name_problem, tables_within_bounds, unique_name,
    unique_table_names, workbook_tables_within_bounds, SheetTable, TableRegistry, MAX_TABLES,
    MAX_TABLE_COLUMNS_TOTAL, MAX_TABLE_TEXT_CHARS,
};
pub use sheet_view::*;
pub use sheet_whatif::{
    ScenarioCell, SheetDataTable, SheetScenario, SheetWhatIf, MAX_DATA_TABLES,
    MAX_DATA_TABLE_CELLS, MAX_SCENARIOS, MAX_SCENARIO_CELLS, MAX_SHEET_DATA_TABLE_CELLS,
    MAX_WHATIF_TEXT_CHARS,
};
pub use structured_edit::{convert_table_refs, rename_table_refs, rename_tables_refs};
pub use structured_ref::*;
pub use table_style::{
    is_builtin_table_style, StyleElement, StyleFormat, TableEdge, TableLine, TableStyleDef,
    EDGE_KEYS, MAX_STRIPE, MAX_TABLE_STYLES,
};
pub use xlsx_formula_text::{from_file_formula, to_file_formula};
pub use xlsx_layout::{
    intersect_runs, merges_overlap, merges_valid, normalize_runs, run_total, MAX_HIDDEN_ROWS,
    MAX_MERGES,
};
pub use xlsx_phonetic::{
    CellPhonetic, PhoneticAlign, PhoneticKind, PhoneticRun, MAX_PHONETIC_RUNS_PER_CELL,
    MAX_PHONETIC_TEXT_BYTES,
};
pub use xlsx_sheet_meta::{
    SheetIgnoredError, WorkbookWatchItem, MAX_IGNORED_ERRORS_PER_SHEET,
    MAX_IGNORED_ERRORS_WORKBOOK, MAX_WATCH_ITEMS,
};
pub use xlsx_slicers::{
    TableSlicer, MAX_SLICERS_PER_TABLE, MAX_SLICERS_TOTAL, MAX_SLICER_DIM_PX, MAX_SLICER_POS_PX,
    MIN_SLICER_DIM_PX,
};
pub use xlsx_view::DEFAULT_THEME;

use crate::cell_type::{pack_cell_pos, CellValueKind};
use crate::pages_proto::FastU64Map;
use crate::{ConsorsOfficeError, DocumentFormat, LegacyOle2Codec, OdfCodec, OoxmlCodec};

/// Largest number of styled cells or sized columns one sheet may carry.
pub const MAX_STYLED_CELLS: usize = 500_000;
/// Smallest and largest column width (CSS px) the editor and the writers accept.
pub const MIN_COLUMN_PX: u32 = 8;
pub const MAX_COLUMN_PX: u32 = 2_000;
/// Spreadsheet programs limit a font size to 1..=409 pt.
pub const MIN_SIZE_PT: f64 = 1.0;
pub const MAX_SIZE_PT: f64 = 409.0;

/// Formatting of one sheet: styled cells by zero-based `(row, col)` and custom column widths in
/// CSS pixels by zero-based column.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct SheetStyling {
    pub cells: BTreeMap<(u32, u32), CellStyle>,
    /// Sparse explicit cell value kinds, stored only when a cell's kind differs from
    /// [`CellValueKind::infer`] (PD-241).
    pub cell_types: FastU64Map<CellValueKind>,
    pub columns: BTreeMap<u32, u32>,
    /// Heights of rows by zero-based row, and whether a user set them (PD-278).
    pub row_heights: RowHeights,
    /// The height of the rows that have none of their own (XLSX `sheetFormatPr`, the ODS band that ends a table). Only
    /// a default a user set (`custom`) changes how the page draws the sheet (PD-286).
    pub default_row_height: Option<RowHeight>,
    /// The sheet-wide column width of an XLSX file (`defaultColWidth`, `baseColWidth`), kept so a save writes it back. Every
    /// column without a width of its own is [`SheetStyling::default_col_px`] wide, on the page, in the file and in the PDF
    /// (PD-305).
    pub default_col_width: Option<DefaultColWidth>,
    /// Conditional formatting and data validation (PD-171).
    pub rules: SheetRules,
    /// Custom number format codes: the cell id `CUSTOM_BASE + n` names entry `n` (PD-193). A
    /// workbook's sheets share one table.
    pub num_fmts: Arc<Vec<String>>,
    /// The workbook's named cell styles, the same list on every sheet; a cell's `cell_style` names an entry (PD-404).
    pub cell_styles: Arc<Vec<NamedCellStyle>>,
    /// Number formats a reader replaced with General because they broke a bound (PD-193).
    pub num_fmts_rejected: u32,
    /// Non-default font family names: the cell id `1..=n` names entry `0..n` (PD-244).
    pub fonts: Arc<Vec<String>>,
    /// Font names a reader replaced with the default font because they broke a bound (PD-244).
    pub fonts_rejected: u32,
    /// Merged ranges (each more than one cell).
    pub merges: Vec<CellBox>,
    /// Hidden rows and columns as sorted, disjoint, zero-based inclusive runs.
    pub hidden_rows: Vec<(u32, u32)>,
    pub hidden_cols: Vec<(u32, u32)>,
    /// The auto filter (PD-198). The rows it hides are `filter.hidden`, apart from `hidden_rows`.
    pub filter: Option<SheetFilter>,
    /// The rows an ODS file marks as hidden by a filter (`table:visibility="filter"`), until the
    /// database ranges are read and say which filter they belong to (PD-226). Empty after a read.
    pub filtered_rows: Vec<(u32, u32)>,
    /// Frozen rows and columns (PD-208).
    pub freeze: Option<Freeze>,
    /// Colour of the sheet's tab as `0xRRGGBB` (PD-208).
    pub tab_color: Option<u32>,
    /// The sheet is hidden: it has no tab until the user shows it again (PD-209).
    pub hidden: bool,
    /// The sheet is hidden for good: the sheet menu does not list it either (PD-209). Implies `hidden`.
    pub very_hidden: bool,
    /// Row and column groups and the groups the user folded (PD-208).
    pub outline: Outline,
    /// The selected cells, the zoom and the scroll position the sheet was left at (PD-208).
    pub view: ViewState,
    /// Paper, margins, scale, print area and repeated rows and columns for printing (PD-213).
    pub page: SheetPage,
    /// The defined names of the workbook (PD-214), carried by the first sheet like the number format
    /// count; the other sheets keep it empty.
    pub defined_names: Vec<DefinedName>,
    /// Names a reader left out because the workbook had more than [`MAX_NAMES`] (PD-214).
    pub names_rejected: u32,
    /// The protection of the sheet (PD-216); `None` for a sheet that has none.
    pub protect: Option<SheetProtection>,
    /// Rows and columns whose own format is unlocked, as sorted, disjoint, zero-based inclusive runs: a
    /// cell of them with no format of its own is unlocked (PD-216).
    pub unlocked_rows: Vec<(u32, u32)>,
    pub unlocked_cols: Vec<(u32, u32)>,
    /// The protection of the workbook structure (PD-216), carried by the first sheet like the names.
    pub workbook_protect: Option<WorkbookProtection>,
    /// Non-default 12-slot SpreadsheetML theme palette of the workbook (`xl/theme/theme1.xml`, PD-242),
    /// carried by the first sheet like `defined_names` and `workbook_protect`.
    pub workbook_theme: Option<[u32; 12]>,
    /// The workbook counts its dates from 1904-01-01 (XLSX `workbookPr date1904`, XLS `DATEMODE`, ODS `table:null-date`), not from
    /// 1899-12-30: a serial 1,462 lower for the same day (PD-263). Carried by the first sheet like `workbook_theme`.
    pub date1904: bool,
    /// Workbook calculation mode, save/load recalculation flags, and iterative circular-reference settings (PD-309).
    /// Carried by the first sheet like `date1904`.
    pub calc_options: CalcOptions,
    /// Workbook document properties (`docProps/core.xml` for XLSX, `meta.xml` for ODS, PD-417).
    /// Carried by the first sheet like `calc_options`.
    pub properties: crate::CoreProperties,
    /// The default font of the workbook (the Normal cell style) when it is not the standard one, Malgun Gothic 11 pt (PD-306).
    /// Its widest digit is the unit of the widths in characters. Every sheet of a workbook has the same value; the writer reads
    /// the first one's.
    pub default_font: Option<DefaultFont>,
    /// The arrays that spill, by anchor (PD-217).
    pub spills: Vec<SpillRef>,
    /// The hyperlinks of the cells (PD-218).
    pub links: SheetLinks,
    /// Links a reader turned away: an address the policy refuses or a bound (PD-218).
    pub links_rejected: u32,
    /// The tables of the sheet (PD-224): the table parts of XLSX, the database ranges of ODS.
    pub tables: Vec<SheetTable>,
    /// Tables a reader turned away: a bound, an overlap or a part it could not read (PD-224).
    pub tables_rejected: u32,
    /// Merged ranges a reader left out because they shared cells with a table (PD-224).
    pub merges_dropped: u32,
    /// Charts attached to the sheet (PD-254).
    pub charts: Vec<SheetChart>,
    /// Charts a reader turned away because a part was invalid or broke a bound (PD-254).
    pub charts_rejected: u32,
    /// Pivot tables anchored on the sheet (PD-255).
    pub pivots: Vec<SheetPivotTable>,
    /// Pivot tables a reader turned away because a part was invalid or broke a bound (PD-255).
    pub pivots_rejected: u32,
    /// Floating pictures attached to the sheet (PD-256).
    pub images: Vec<SheetFloatingImage>,
    /// Floating pictures a reader turned away because a part was invalid or unsupported (PD-256).
    pub images_rejected: u32,
    /// Tiled worksheet background picture (`ECMA-376 §18.3.1.67 <picture r:id="..."/>`, screen-only, PD-470).
    pub background: Option<crate::RichImage>,
    /// Floating vector shapes and text boxes attached to the sheet (PD-425).
    pub shapes: Vec<SheetFloatingShape>,
    /// Floating shapes a reader turned away because an entry was invalid or out of bounds (PD-425).
    pub shapes_rejected: u32,
    /// Cross-object z-order, visibility, transforms, and grouping metadata (PD-468).
    pub object_arrange: SheetObjectArrange,
    /// Cell notes keyed by packed `(row << 32) | col` cell key (PD-256).
    pub notes: BTreeMap<u64, SheetCellNote>,
    /// Cell notes a reader turned away because a ref or entry was invalid (PD-256).
    pub notes_rejected: u32,
    /// Per-cell XLSX `<rPh>` phonetic guides keyed by packed `(row, col)` (PD-319).
    pub phonetics: FastU64Map<CellPhonetic>,
    /// Sparklines (`x14:sparklineGroups`) and the unknown worksheet extensions kept beside them (PD-406).
    pub sparklines: SheetSparklines,
    /// Scenarios of the scenario manager and the data tables of the sheet (PD-464).
    pub what_if: SheetWhatIf,
    /// Per-sheet ignored error cells (`<ignoredErrors>` ECMA-376 §18.3.1.50, PD-489).
    pub ignored_errors: Vec<SheetIgnoredError>,
    /// Workbook watch window target list, carried by the first sheet (`PD-489`).
    pub watch_list: Vec<WorkbookWatchItem>,
}

/// Sorted, disjoint, zero-based inclusive runs of rows.
pub type RowRuns = Vec<(u32, u32)>;

impl SheetStyling {
    /// The rows the sheet hides, for the formulas that leave them out (`SUBTOTAL`, `AGGREGATE`, PD-232): the rows a user hid or a
    /// folded group hid, and the rows the sheet's filter and the tables' filters hid, as sorted, disjoint, zero-based runs.
    pub fn hidden_row_runs(&self) -> (RowRuns, RowRuns) {
        let mut hidden = self.hidden_rows.clone();
        hidden.extend_from_slice(&self.outline.collapsed_rows);
        let mut filtered: Vec<(u32, u32)> =
            self.filter.iter().flat_map(|f| f.hidden.clone()).collect();
        filtered.extend(
            self.tables
                .iter()
                .flat_map(|t| t.filter_hidden.iter().copied()),
        );
        normalize_runs(&mut hidden);
        normalize_runs(&mut filtered);
        (hidden, filtered)
    }

    /// `stylings` with the first sheet shown (see [`hides_every_sheet`]).
    pub(crate) fn with_first_shown(stylings: &[SheetStyling]) -> Vec<SheetStyling> {
        let mut shown = stylings.to_vec();
        if let Some(first) = shown.first_mut() {
            SheetState::Visible.apply(first);
        }
        shown
    }

    pub fn is_empty(&self) -> bool {
        self.cells.is_empty()
            && self.cell_types.is_empty()
            && self.columns.is_empty()
            && self.row_heights.is_empty()
            && self.default_row_height.is_none()
            && self.default_col_width.is_none()
            && self.rules.is_empty()
            && self.merges.is_empty()
            && self.hidden_rows.is_empty()
            && self.hidden_cols.is_empty()
            && self.filter.is_none()
            && self.freeze.is_none()
            && self.tab_color.is_none()
            && !self.hidden
            && !self.very_hidden
            && self.outline.is_empty()
            && self.view.is_default()
            && self.page.is_default()
            && self.defined_names.is_empty()
            && self.protect.is_none()
            && self.unlocked_rows.is_empty()
            && self.unlocked_cols.is_empty()
            && self.workbook_protect.is_none()
            && self.workbook_theme.is_none()
            && !self.date1904
            && self.calc_options.is_default()
            && self.spills.is_empty()
            && self.links.is_empty()
            && self.tables.is_empty()
            && self.charts.is_empty()
            && self.pivots.is_empty()
            && self.images.is_empty()
            && self.background.is_none()
            && self.shapes.is_empty()
            && self.object_arrange.is_empty()
            && self.notes.is_empty()
            && self.phonetics.is_empty()
            && self.sparklines.is_empty()
            && self.what_if.is_empty()
            && self.ignored_errors.is_empty()
            && self.watch_list.is_empty()
    }

    /// Whether the frozen pane, the tab colour, the groups and the page setup are within the bounds of a sheet that
    /// has `max_row` rows and `max_col` columns.
    pub fn view_within_bounds(&self, max_row: u32, max_col: u32) -> bool {
        self.freeze
            .is_none_or(|f| Freeze::new(f.rows, f.cols).is_some())
            && self.tab_color.is_none_or(|rgb| rgb <= 0xFF_FFFF)
            && self.outline.within_bounds(max_row, max_col)
            && self.view.within_bounds(max_row, max_col)
            && self.page.within_bounds(max_row, max_col)
            && self
                .protect
                .as_ref()
                .is_none_or(SheetProtection::within_bounds)
            && self
                .workbook_protect
                .as_ref()
                .is_none_or(WorkbookProtection::within_bounds)
            && self.unlocked_rows.last().is_none_or(|r| r.1 < max_row)
            && self.unlocked_cols.last().is_none_or(|c| c.1 < max_col)
            && run_total(&self.unlocked_rows) <= MAX_HIDDEN_ROWS
    }

    /// Drops the "kept locked" mark of cells that no unlocked row or column covers: they are locked anyway and
    /// a file writes the mark on every cell format that names `locked="1"` (PD-216).
    pub(crate) fn normalize_locks(&mut self) {
        let (rows, cols) = (&self.unlocked_rows, &self.unlocked_cols);
        for (&(row, col), style) in &mut self.cells {
            let covered =
                xlsx_layout::run_contains(rows, row) || xlsx_layout::run_contains(cols, col);
            if style.force_locked && !covered {
                style.force_locked = false;
            }
        }
        self.cells.retain(|_, style| !style.is_plain());
    }

    /// Whether the cell at `(row, col)` may be changed on a protected sheet: its own format says unlocked,
    /// or it has none and its row or column is unlocked (PD-216).
    pub fn cell_unlocked(&self, row: u32, col: u32) -> bool {
        match self.cells.get(&(row, col)) {
            Some(style) => style.unlocked,
            None => {
                xlsx_layout::run_contains(&self.unlocked_rows, row)
                    || xlsx_layout::run_contains(&self.unlocked_cols, col)
            }
        }
    }

    /// The format a cell with a hyperlink is written with: its own, or the plain one that carries the lock of
    /// its row or column (PD-223).
    pub fn link_cell_style(&self, row: u32, col: u32) -> CellStyle {
        self.cells
            .get(&(row, col))
            .copied()
            .unwrap_or_else(|| CellStyle {
                unlocked: self.cell_unlocked(row, col),
                ..CellStyle::default()
            })
    }

    /// The runs of rows the filter and the tables' filters hide.
    pub(crate) fn filter_hidden_runs(&self) -> impl Iterator<Item = &(u32, u32)> {
        self.filter
            .iter()
            .flat_map(|f| f.hidden.iter())
            .chain(self.tables.iter().flat_map(|t| t.filter_hidden.iter()))
    }

    /// Whether the filter or a table's filter hides `row`.
    pub(crate) fn filter_hides(&self, row: u32) -> bool {
        self.filter.as_ref().is_some_and(|f| f.hides(row))
            || self
                .tables
                .iter()
                .any(|t| xlsx_layout::run_contains(&t.filter_hidden, row))
    }

    /// Records an explicit cell value kind in sparse delta form (`kind != infer(raw)`), bounded by
    /// [`MAX_STYLED_CELLS`] (PD-241).
    pub fn set_cell_kind(&mut self, row: u32, col: u32, raw: &str, kind: CellValueKind) {
        let packed = pack_cell_pos(row, col);
        if raw.is_empty() || kind == CellValueKind::infer(raw) {
            self.cell_types.remove(&packed);
        } else if self.cell_types.len() < MAX_STYLED_CELLS || self.cell_types.contains_key(&packed)
        {
            self.cell_types.insert(packed, kind);
        }
    }

    /// Effective value kind of `(row, col)` with stored text `raw`.
    #[inline]
    pub fn cell_kind(&self, row: u32, col: u32, raw: &str) -> CellValueKind {
        if raw.is_empty() {
            return CellValueKind::Text;
        }
        self.cell_types
            .get(&pack_cell_pos(row, col))
            .copied()
            .unwrap_or_else(|| CellValueKind::infer(raw))
    }

    /// Returns `Some(kind)` only when `(row, col)` overrides [`CellValueKind::infer`].
    #[inline]
    pub fn explicit_cell_kind(&self, row: u32, col: u32, raw: &str) -> Option<CellValueKind> {
        let kind = *self.cell_types.get(&pack_cell_pos(row, col))?;
        (!raw.is_empty() && kind != CellValueKind::infer(raw)).then_some(kind)
    }

    /// Stores validated phonetic runs for text cell `(row, col)`, or clears them when empty/mismatching (PD-319).
    pub fn set_cell_phonetic(&mut self, row: u32, col: u32, raw: &str, ph: CellPhonetic) {
        let packed = pack_cell_pos(row, col);
        if raw.is_empty()
            || self.cell_kind(row, col, raw) != CellValueKind::Text
            || !ph.matches_base(raw)
        {
            self.phonetics.remove(&packed);
        } else if self.phonetics.len() < MAX_STYLED_CELLS || self.phonetics.contains_key(&packed) {
            self.phonetics.insert(packed, ph);
        }
    }

    /// Phonetic guide for `(row, col)` iff it is a text cell whose current text matches `ph.base` (PD-319).
    #[inline]
    pub fn cell_phonetic(&self, row: u32, col: u32, raw: &str) -> Option<&CellPhonetic> {
        if raw.is_empty() || self.cell_kind(row, col, raw) != CellValueKind::Text {
            return None;
        }
        let ph = self.phonetics.get(&pack_cell_pos(row, col))?;
        ph.matches_base(raw).then_some(ph)
    }

    /// Whether the user, a folded group, the filter or a table's filter hides `row`.
    pub fn row_hidden(&self, row: u32) -> bool {
        xlsx_layout::run_contains(&self.hidden_rows, row)
            || xlsx_layout::run_contains(&self.outline.collapsed_rows, row)
            || self.filter_hides(row)
    }
}

/// Whether `stylings` hide every one of the `count` sheets of a workbook. A workbook shows at
/// least one sheet, so a writer shows the first one and a reader does the same (PD-209); the page
/// never sends or keeps such a state, a file made by another program might have it.
pub(crate) fn hides_every_sheet(stylings: &[SheetStyling], count: usize) -> bool {
    count > 0 && stylings.len() >= count && stylings[..count].iter().all(|s| s.hidden)
}

/// The state of each sheet of `stylings`. A workbook shows at least one sheet, so when every sheet is
/// hidden the first one is shown; the page never sends that, a file made by another program might.
pub(crate) fn sheet_states(sheet_count: usize, stylings: &[SheetStyling]) -> Vec<SheetState> {
    let mut states: Vec<SheetState> = (0..sheet_count)
        .map(|i| stylings.get(i).map_or(SheetState::Visible, SheetState::of))
        .collect();
    if hides_every_sheet(stylings, sheet_count) {
        states[0] = SheetState::Visible;
    }
    states
}

/// Formats a size in hundredths of a point without trailing zeros (`1125` -> `11.25`).
pub(crate) fn format_centipt(centi: u32) -> String {
    let text = format!("{}.{:02}", centi / 100, centi % 100);
    text.trim_end_matches('0').trim_end_matches('.').to_string()
}

/// Reads the formatting of every sheet of an XLSX or ODS file, keyed by sheet name; an XLS carries the
/// hyperlinks only (PD-223). Other formats carry none.
pub fn read_sheet_styling(
    bytes: &[u8],
    format: DocumentFormat,
) -> Result<Vec<(String, SheetStyling)>, ConsorsOfficeError> {
    match format {
        DocumentFormat::Xlsx => OoxmlCodec::unpack_xlsx_styling(bytes),
        DocumentFormat::Ods => OdfCodec::unpack_ods_styling(bytes),
        DocumentFormat::Xls => Ok(LegacyOle2Codec::unpack_xls_with_styling(bytes)?.1),
        _ => Ok(Vec::new()),
    }
}
