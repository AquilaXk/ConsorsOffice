//! ECMA-376 DrawingML worksheet chart model (`§20.5` anchors & `§21.2` chart schemas),
//! fail-closed resource budgets, single-pass series derivation, and O(1) packed coordinate
//! lookup (`SheetCellIndex`, `PD-254`).

use std::collections::BTreeMap;

use crate::cell_numbers::numeric_cell_value;
use crate::rich_image::MAX_ALT_TEXT_BYTES;
use crate::sheet_styling::sheet_anchor_edit::{AnchorCells, AnchorEdit};
use crate::sheet_styling::sheet_media_notes::MAX_SHEET_IMAGE_DIM_PX;
use crate::sheet_styling::sheet_row_offsets::{RowOffsets, SheetGrid};
use crate::{CellBox, OdsUnpacked, OoxmlCodec};

#[path = "sheet_chart_resolve.rs"]
mod resolve;
use resolve::data_range_within_points_budget;
#[allow(
    unused_imports,
    reason = "helper re-exported for formula-style chart reference parsing"
)]
pub(crate) use resolve::is_r1c1_like;
pub use resolve::{
    format_sheet_range_ref, parse_chart_number, parse_sheet_and_box, ref_point_count,
    sheet_name_needs_quotes, validate_workbook_charts, ResolvedSeriesData, SheetCellIndex,
};

pub const MAX_CHARTS_PER_SHEET: usize = 64;
pub const MAX_WORKBOOK_CHARTS: usize = 256;
pub const MAX_SERIES_PER_CHART: usize = 32;
pub const MAX_POINTS_PER_SERIES: usize = 4_096;
pub const MAX_CHART_TEXT_BYTES: usize = 512;

pub const DEFAULT_CHART_WIDTH_PX: u32 = 420;
pub const DEFAULT_CHART_HEIGHT_PX: u32 = 260;
pub const EMU_PER_PX: u64 = 9_525;

/// Supported OOXML DrawingML chart variants (`PD-254`, `PD-402`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum ChartKind {
    #[default]
    Column,
    Bar,
    Line,
    Pie,
    Scatter,
    Doughnut,
    Radar,
    Bubble,
    Stock,
    Combo,
}

impl ChartKind {
    pub const ALL: [Self; 10] = [
        Self::Column,
        Self::Bar,
        Self::Line,
        Self::Pie,
        Self::Scatter,
        Self::Doughnut,
        Self::Radar,
        Self::Bubble,
        Self::Stock,
        Self::Combo,
    ];

    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Column => "column",
            Self::Bar => "bar",
            Self::Line => "line",
            Self::Pie => "pie",
            Self::Scatter => "scatter",
            Self::Doughnut => "doughnut",
            Self::Radar => "radar",
            Self::Bubble => "bubble",
            Self::Stock => "stock",
            Self::Combo => "combo",
        }
    }

    pub fn parse(s: &str) -> Option<Self> {
        let trimmed = s.trim();
        Self::ALL
            .into_iter()
            .find(|k| trimmed.eq_ignore_ascii_case(k.as_str()))
    }

    /// Classic chart type used when vector PDF rendering approximates extended chart kinds (`PD-402`).
    pub const fn pdf_base(self) -> Self {
        match self {
            Self::Doughnut => Self::Pie,
            Self::Radar | Self::Stock => Self::Line,
            Self::Bubble => Self::Scatter,
            Self::Combo => Self::Column,
            other => other,
        }
    }

    #[inline]
    pub const fn has_numeric_x(self) -> bool {
        matches!(self, Self::Scatter | Self::Bubble)
    }

    #[inline]
    pub const fn is_sliced(self) -> bool {
        matches!(self, Self::Pie | Self::Doughnut)
    }
}

/// DrawingML legend position (`ST_LegendPos`, ECMA-376 `§21.2.3.24`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum ChartLegendPos {
    None,
    #[default]
    Right,
    Bottom,
    Top,
    Left,
}

impl ChartLegendPos {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::None => "none",
            Self::Right => "right",
            Self::Bottom => "bottom",
            Self::Top => "top",
            Self::Left => "left",
        }
    }

    pub fn parse(s: &str) -> Option<Self> {
        let t = s.trim();
        if t.eq_ignore_ascii_case("none") {
            Some(Self::None)
        } else if t.eq_ignore_ascii_case("right") || t.eq_ignore_ascii_case("r") {
            Some(Self::Right)
        } else if t.eq_ignore_ascii_case("bottom") || t.eq_ignore_ascii_case("b") {
            Some(Self::Bottom)
        } else if t.eq_ignore_ascii_case("top") || t.eq_ignore_ascii_case("t") {
            Some(Self::Top)
        } else if t.eq_ignore_ascii_case("left") || t.eq_ignore_ascii_case("l") {
            Some(Self::Left)
        } else {
            None
        }
    }

    pub const fn ooxml_val(self) -> Option<&'static str> {
        match self {
            Self::None => None,
            Self::Right => Some("r"),
            Self::Bottom => Some("b"),
            Self::Top => Some("t"),
            Self::Left => Some("l"),
        }
    }

    pub fn from_ooxml(val: &str) -> Self {
        match val.trim() {
            "b" => Self::Bottom,
            "t" => Self::Top,
            "l" => Self::Left,
            _ => Self::Right,
        }
    }
}

/// Two-cell DrawingML anchor (`ECMA-376 §20.5.2.33`) paired with layout pixel metrics.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ChartAnchor {
    pub edit_as: AnchorEdit,
    pub from_col: u32,
    pub from_row: u32,
    pub to_col: u32,
    pub to_row: u32,
    pub col_off_emu: u32,
    pub row_off_emu: u32,
    pub to_col_off_emu: u32,
    pub to_row_off_emu: u32,
    pub left_px: u32,
    pub top_px: u32,
    pub width_px: u32,
    pub height_px: u32,
}

impl Default for ChartAnchor {
    fn default() -> Self {
        Self {
            edit_as: AnchorEdit::TwoCell,
            from_col: 0,
            from_row: 0,
            to_col: 0,
            to_row: 0,
            col_off_emu: 0,
            row_off_emu: 0,
            to_col_off_emu: 0,
            to_row_off_emu: 0,
            left_px: 0,
            top_px: 0,
            width_px: DEFAULT_CHART_WIDTH_PX,
            height_px: DEFAULT_CHART_HEIGHT_PX,
        }
    }
}

/// Cumulative x-offset in CSS pixels for zero-based `col` over sparse custom column widths.
pub fn col_left_px(col: u32, columns: &BTreeMap<u32, u32>, default_px: u32) -> u64 {
    let def = u64::from(default_px);
    let mut x = u64::from(col) * def;
    for (&_c, &w) in columns.range(..col) {
        x = x.saturating_add(u64::from(w.max(1))).saturating_sub(def);
    }
    x
}

#[inline]
pub(crate) fn emu_to_px_rounded(emu: u32) -> u64 {
    (u64::from(emu) + EMU_PER_PX / 2) / EMU_PER_PX
}

pub(crate) fn px_to_col_and_emu(
    target_px: u64,
    columns: &BTreeMap<u32, u32>,
    default_px: u32,
) -> (u32, u32) {
    let default_px = u64::from(default_px.max(1));
    let max_col = OoxmlCodec::MAX_XLSX_COLS - 1;
    let mut cur_col = 0u32;
    let mut cur_x = 0u64;
    for (&col, &w) in columns {
        if col > max_col {
            break;
        }
        let gap_px = u64::from(col - cur_col) * default_px;
        if target_px < cur_x + gap_px {
            let rem = target_px - cur_x;
            return (
                cur_col + (rem / default_px) as u32,
                ((rem % default_px) * EMU_PER_PX).min(u64::from(u32::MAX)) as u32,
            );
        }
        cur_x += gap_px;
        let cw = u64::from(w.max(1));
        if target_px < cur_x + cw {
            return (
                col,
                ((target_px - cur_x) * EMU_PER_PX).min(u64::from(u32::MAX)) as u32,
            );
        }
        cur_x += cw;
        cur_col = col + 1;
    }
    let rem = target_px.saturating_sub(cur_x);
    let dc = rem / default_px;
    if u64::from(cur_col) + dc > u64::from(max_col) {
        return (max_col, 0);
    }
    (
        cur_col + dc as u32,
        ((rem % default_px) * EMU_PER_PX).min(u64::from(u32::MAX)) as u32,
    )
}

#[inline]
pub(crate) fn px_to_row_and_emu(target_px: u64, rows: &RowOffsets) -> (u32, u32) {
    let (row, off_px) = rows.locate(target_px);
    (row, (off_px * EMU_PER_PX).min(u64::from(u32::MAX)) as u32)
}

impl ChartAnchor {
    pub fn has_explicit_grid(&self) -> bool {
        (self.to_col > self.from_col || self.to_col_off_emu > self.col_off_emu)
            && (self.to_row > self.from_row || self.to_row_off_emu > self.row_off_emu)
    }

    pub fn sync_px_from_grid(&mut self, grid: &SheetGrid<'_>) {
        let rows = grid.rows();
        let x0 = grid
            .col_left(self.from_col)
            .saturating_add(emu_to_px_rounded(self.col_off_emu));
        let y0 = rows
            .top(self.from_row)
            .saturating_add(emu_to_px_rounded(self.row_off_emu));
        let x1 = grid
            .col_left(self.to_col)
            .saturating_add(emu_to_px_rounded(self.to_col_off_emu));
        let y1 = rows
            .top(self.to_row)
            .saturating_add(emu_to_px_rounded(self.to_row_off_emu));
        self.left_px = x0.min(u64::from(u32::MAX)) as u32;
        self.top_px = y0.min(u64::from(u32::MAX)) as u32;
        if x1 > x0 {
            self.width_px = u32::try_from(x1 - x0)
                .unwrap_or(u32::MAX)
                .clamp(1, MAX_SHEET_IMAGE_DIM_PX);
        }
        if y1 > y0 {
            self.height_px = u32::try_from(y1 - y0)
                .unwrap_or(u32::MAX)
                .clamp(1, MAX_SHEET_IMAGE_DIM_PX);
        }
    }

    pub fn sync_grid_from_px(&mut self, grid: &SheetGrid<'_>) {
        let rows = grid.rows();
        let w = u64::from(self.width_px.clamp(1, MAX_SHEET_IMAGE_DIM_PX));
        let h = u64::from(self.height_px.clamp(1, MAX_SHEET_IMAGE_DIM_PX));
        let left = u64::from(self.left_px);
        let top = u64::from(self.top_px);
        (self.from_col, self.col_off_emu) = grid.col_at(left);
        (self.from_row, self.row_off_emu) = px_to_row_and_emu(top, rows);
        (self.to_col, self.to_col_off_emu) = grid.col_at(left.saturating_add(w));
        (self.to_row, self.to_row_off_emu) = px_to_row_and_emu(top.saturating_add(h), rows);
    }

    pub fn effective_two_cell(&self, grid: &SheetGrid<'_>) -> AnchorCells {
        let mut copy = *self;
        copy.settle(grid, Self::sync_grid_from_px);
        copy.cells()
    }

    pub fn within_bounds(&self) -> bool {
        (1..=MAX_SHEET_IMAGE_DIM_PX).contains(&self.width_px)
            && (1..=MAX_SHEET_IMAGE_DIM_PX).contains(&self.height_px)
            && self.from_col < OoxmlCodec::MAX_XLSX_COLS
            && self.to_col < OoxmlCodec::MAX_XLSX_COLS
            && self.from_row < OoxmlCodec::MAX_XLSX_ROWS
            && self.to_row < OoxmlCodec::MAX_XLSX_ROWS
    }
}

/// Series references inside a [`SheetChart`].
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct ChartSeriesRef {
    pub name: String,
    pub name_ref: Option<String>,
    pub categories_ref: Option<String>,
    pub values_ref: String,
}

impl ChartSeriesRef {
    pub fn within_bounds(&self) -> bool {
        self.name.len() <= MAX_CHART_TEXT_BYTES
            && self
                .name_ref
                .as_deref()
                .is_none_or(|s| s.len() <= MAX_CHART_TEXT_BYTES)
            && self
                .categories_ref
                .as_deref()
                .is_none_or(|s| s.len() <= MAX_CHART_TEXT_BYTES)
            && self.values_ref.len() <= MAX_CHART_TEXT_BYTES
            && ref_point_count(&self.values_ref).is_none_or(|n| n <= MAX_POINTS_PER_SERIES as u64)
            && self
                .categories_ref
                .as_deref()
                .and_then(ref_point_count)
                .is_none_or(|n| n <= MAX_POINTS_PER_SERIES as u64)
    }
}

/// Spreadsheet chart definition stored in `SheetStyling::charts`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SheetChart {
    pub id: String,
    pub kind: ChartKind,
    pub title: String,
    /// Accessibility alternative text (`<xdr:cNvPr descr="...">`).
    pub alt: String,
    pub data_range: String,
    pub switch_row_col: bool,
    pub legend: ChartLegendPos,
    pub anchor: ChartAnchor,
    pub series: Vec<ChartSeriesRef>,
    pub format: crate::chart_kinds::ChartFormatOptions,
    /// Optional linked pivot table source name (`ECMA-376 §21.2.2.138 <c:pivotSource>`, PD-470).
    pub pivot_source: Option<String>,
}

impl Default for SheetChart {
    fn default() -> Self {
        Self {
            id: "chart-1".to_string(),
            kind: ChartKind::Column,
            title: String::new(),
            alt: String::new(),
            data_range: String::new(),
            switch_row_col: false,
            legend: ChartLegendPos::Right,
            anchor: ChartAnchor::default(),
            series: Vec::new(),
            format: crate::chart_kinds::ChartFormatOptions::default(),
            pivot_source: None,
        }
    }
}

struct HeaderScan {
    row0_non_num_after_corner: bool,
    row0_non_empty_after_corner: u32,
    col0_non_num_after_corner: bool,
    corner_non_empty: bool,
    row0_labels: BTreeMap<u32, String>,
    col0_labels: BTreeMap<u32, String>,
}

fn scan_area_headers(sheet_cells: &[(u32, u32, String)], area: CellBox) -> HeaderScan {
    let mut scan = HeaderScan {
        row0_non_num_after_corner: false,
        row0_non_empty_after_corner: 0,
        col0_non_num_after_corner: false,
        corner_non_empty: false,
        row0_labels: BTreeMap::new(),
        col0_labels: BTreeMap::new(),
    };
    for &(r, c, ref raw) in sheet_cells {
        if r != area.row0 && c != area.col0 {
            continue;
        }
        if !area.contains(r, c) {
            continue;
        }
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            continue;
        }
        let is_text_header = !trimmed.starts_with('=') && numeric_cell_value(trimmed).is_none();
        if r == area.row0 && c == area.col0 {
            scan.corner_non_empty = true;
        }
        if r == area.row0 {
            scan.row0_labels.insert(c, raw.clone());
            if c > area.col0 {
                scan.row0_non_empty_after_corner += 1;
                if is_text_header {
                    scan.row0_non_num_after_corner = true;
                }
            }
        }
        if c == area.col0 {
            scan.col0_labels.insert(r, raw.clone());
            if r > area.row0 && is_text_header {
                scan.col0_non_num_after_corner = true;
            }
        }
    }
    scan
}

impl SheetChart {
    pub fn within_bounds(&self) -> bool {
        !self.id.trim().is_empty()
            && self.id.len() <= MAX_CHART_TEXT_BYTES
            && self.title.len() <= MAX_CHART_TEXT_BYTES
            && self.alt.len() <= MAX_ALT_TEXT_BYTES
            && !self.alt.chars().any(char::is_control)
            && self.data_range.len() <= MAX_CHART_TEXT_BYTES
            && self.series.len() <= MAX_SERIES_PER_CHART
            && self.anchor.within_bounds()
            && self.series.iter().all(ChartSeriesRef::within_bounds)
            && self.format.within_bounds()
            && self
                .pivot_source
                .as_deref()
                .is_none_or(|p| !p.trim().is_empty() && p.len() <= MAX_CHART_TEXT_BYTES)
            && data_range_within_points_budget(&self.data_range, self.switch_row_col)
    }

    /// Derives [`ChartSeriesRef`] entries from `data_range` in one pass over header edge cells.
    pub fn resolved_series(&self, sheet_name: &str, sheets: &[OdsUnpacked]) -> Vec<ChartSeriesRef> {
        if !self.series.is_empty() {
            return self
                .series
                .iter()
                .take(MAX_SERIES_PER_CHART)
                .cloned()
                .collect();
        }
        let Some((target_sheet, area)) = parse_sheet_and_box(sheet_name, &self.data_range) else {
            return Vec::new();
        };
        let rows = area.row1 - area.row0 + 1;
        let cols = area.col1 - area.col0 + 1;
        if rows == 1 || cols == 1 {
            let name = if self.title.trim().is_empty() {
                "Series 1".to_string()
            } else {
                self.title.clone()
            };
            return vec![ChartSeriesRef {
                name,
                name_ref: None,
                categories_ref: None,
                values_ref: format_sheet_range_ref(&target_sheet, area),
            }];
        }

        let sheet_cells = sheets
            .iter()
            .find(|(n, _)| n.eq_ignore_ascii_case(&target_sheet))
            .map(|(_, cells)| cells.as_slice())
            .unwrap_or(&[]);
        let scan = scan_area_headers(sheet_cells, area);
        let mut out = Vec::new();

        if !self.switch_row_col {
            let has_col_headers = scan.row0_non_num_after_corner
                || (!scan.corner_non_empty
                    && scan.row0_non_empty_after_corner > 0
                    && scan.col0_non_num_after_corner);
            let data_row0 = area.row0 + u32::from(has_col_headers);
            let has_cat_col = scan.col0_non_num_after_corner;
            let first_val_col = area.col0 + u32::from(has_cat_col);
            let cat_ref = has_cat_col.then(|| {
                format_sheet_range_ref(
                    &target_sheet,
                    CellBox {
                        row0: data_row0,
                        col0: area.col0,
                        row1: area.row1,
                        col1: area.col0,
                    },
                )
            });
            for (idx, col) in (first_val_col..=area.col1)
                .take(MAX_SERIES_PER_CHART)
                .enumerate()
            {
                let (name, name_ref) = if has_col_headers {
                    let label = scan
                        .row0_labels
                        .get(&col)
                        .filter(|s| !s.trim().is_empty())
                        .cloned()
                        .unwrap_or_else(|| format!("Series {}", idx + 1));
                    (
                        label,
                        Some(format_sheet_range_ref(
                            &target_sheet,
                            CellBox::cell(area.row0, col),
                        )),
                    )
                } else {
                    (format!("Series {}", idx + 1), None)
                };
                out.push(ChartSeriesRef {
                    name,
                    name_ref,
                    categories_ref: cat_ref.clone(),
                    values_ref: format_sheet_range_ref(
                        &target_sheet,
                        CellBox {
                            row0: data_row0,
                            col0: col,
                            row1: area.row1,
                            col1: col,
                        },
                    ),
                });
            }
        } else {
            let has_row_headers = scan.col0_non_num_after_corner;
            let data_col0 = area.col0 + u32::from(has_row_headers);
            let has_cat_row = scan.row0_non_num_after_corner
                || (!scan.corner_non_empty
                    && scan.row0_non_empty_after_corner > 0
                    && has_row_headers);
            let first_val_row = area.row0 + u32::from(has_cat_row);
            let cat_ref = has_cat_row.then(|| {
                format_sheet_range_ref(
                    &target_sheet,
                    CellBox {
                        row0: area.row0,
                        col0: data_col0,
                        row1: area.row0,
                        col1: area.col1,
                    },
                )
            });
            for (idx, row) in (first_val_row..=area.row1)
                .take(MAX_SERIES_PER_CHART)
                .enumerate()
            {
                let (name, name_ref) = if has_row_headers {
                    let label = scan
                        .col0_labels
                        .get(&row)
                        .filter(|s| !s.trim().is_empty())
                        .cloned()
                        .unwrap_or_else(|| format!("Series {}", idx + 1));
                    (
                        label,
                        Some(format_sheet_range_ref(
                            &target_sheet,
                            CellBox::cell(row, area.col0),
                        )),
                    )
                } else {
                    (format!("Series {}", idx + 1), None)
                };
                out.push(ChartSeriesRef {
                    name,
                    name_ref,
                    categories_ref: cat_ref.clone(),
                    values_ref: format_sheet_range_ref(
                        &target_sheet,
                        CellBox {
                            row0: row,
                            col0: data_col0,
                            row1: row,
                            col1: area.col1,
                        },
                    ),
                });
            }
        }
        out
    }
}
