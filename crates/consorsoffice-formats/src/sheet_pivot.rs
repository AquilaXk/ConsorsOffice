//! ECMA-376 SpreadsheetML PivotTable & PivotCache domain model (`§18.10`) with
//! fail-closed resource budgets and zero-allocation deduplication keys (`PD-255`).

use std::borrow::Cow;
use std::collections::HashMap;
use std::fmt::Write;

use crate::cell_numbers::numeric_cell_value;
use crate::sheet_names::fold_name;
use crate::sheet_styling::sheet_chart::parse_sheet_and_box;
use crate::sheet_styling::sheet_slicer::{MAX_SLICER_DIM_PX, MAX_SLICER_POS_PX, MIN_SLICER_DIM_PX};
use crate::{CellBox, ConsorsOfficeError, OdsUnpacked, OoxmlCodec, SheetStyling, XmlSanitizer};

pub(crate) const MAX_SHARED_ITEMS_PER_FIELD: usize = 16_384;

pub const MAX_PIVOTS_PER_SHEET: usize = 32;
pub const MAX_WORKBOOK_PIVOTS: usize = 128;
pub const MAX_PIVOT_AXIS_FIELDS: usize = 16;
pub const MAX_PIVOT_VALUE_FIELDS: usize = 16;
pub const MAX_PIVOT_SLICERS: usize = 32;
pub const MAX_PIVOT_FILTER_VALUES: usize = 2_000;
pub const MAX_PIVOT_ITEM_CACHE: usize = 5_000;
pub const MAX_PIVOT_COLLAPSED: usize = 1_000;
pub const MAX_PIVOT_TEXT_BYTES: usize = 512;
pub const MAX_PIVOT_ALT_TITLE_BYTES: usize = 1024;
pub const MAX_PIVOT_ALT_DESCRIPTION_BYTES: usize = 16_384;
pub(crate) const MAX_PIVOT_FIELD_NAMES_BYTES: usize = 256 * 1024;
pub(crate) const MAX_WORKBOOK_PIVOT_FIELD_NAMES_BYTES: usize = 4 * 1024 * 1024;
pub(crate) const MAX_PIVOT_FILTERS: usize = 64;

/// Data consolidation function (`ST_DataConsolidateFunction`, ECMA-376 `§18.18.21`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum PivotAggKind {
    #[default]
    Sum,
    Average,
    Count,
    Min,
    Max,
}

impl PivotAggKind {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Sum => "sum",
            Self::Average => "average",
            Self::Count => "count",
            Self::Min => "min",
            Self::Max => "max",
        }
    }

    pub fn parse(s: &str) -> Option<Self> {
        let t = s.trim();
        if t.eq_ignore_ascii_case("sum") {
            Some(Self::Sum)
        } else if t.eq_ignore_ascii_case("average") || t.eq_ignore_ascii_case("avg") {
            Some(Self::Average)
        } else if t.eq_ignore_ascii_case("count") {
            Some(Self::Count)
        } else if t.eq_ignore_ascii_case("min") {
            Some(Self::Min)
        } else if t.eq_ignore_ascii_case("max") {
            Some(Self::Max)
        } else {
            None
        }
    }

    pub const fn ooxml_subtotal(self) -> &'static str {
        self.as_str()
    }

    pub fn from_ooxml(s: &str) -> Option<Self> {
        let t = s.trim();
        if t.eq_ignore_ascii_case("countnums") {
            Some(Self::Count)
        } else {
            Self::parse(t)
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct PivotValueField {
    pub col: u32,
    pub agg: PivotAggKind,
    pub name: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct PivotFilterCriteria {
    pub col: u32,
    pub values: Vec<String>,
    pub blank: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PivotSlicer {
    pub col: u32,
    pub caption: String,
    pub left: u32,
    pub top: u32,
    pub width: u32,
    pub height: u32,
    pub multi_select: bool,
}

impl Default for PivotSlicer {
    fn default() -> Self {
        Self {
            col: 0,
            caption: String::new(),
            left: 24,
            top: 24,
            width: 184,
            height: 210,
            multi_select: false,
        }
    }
}

impl PivotSlicer {
    pub fn check_bounds(&self, source_width: u32) -> Result<(), ConsorsOfficeError> {
        if self.caption.len() > MAX_PIVOT_TEXT_BYTES {
            return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                "피벗 슬라이서 캡션 길이가 허용 상한({MAX_PIVOT_TEXT_BYTES}B)을 초과했습니다."
            )));
        }
        if self.caption.trim().is_empty()
            || self
                .caption
                .chars()
                .any(|c| c.is_control() && !matches!(c, '\t' | '\n' | '\r'))
            || self.left > MAX_SLICER_POS_PX
            || self.top > MAX_SLICER_POS_PX
            || !(MIN_SLICER_DIM_PX..=MAX_SLICER_DIM_PX).contains(&self.width)
            || !(MIN_SLICER_DIM_PX..=MAX_SLICER_DIM_PX).contains(&self.height)
            || self.col >= OoxmlCodec::MAX_XLSX_COLS
            || (source_width > 0 && self.col >= source_width)
        {
            return Err(ConsorsOfficeError::InvalidArgument(
                "피벗 슬라이서 속성 또는 열 오프셋이 올바르지 않습니다.".to_string(),
            ));
        }
        Ok(())
    }
}

/// Pivot table layout edited by the 기본 레이아웃 편집 dialog (`PD-1178`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PivotLayout {
    pub subtotals: String,
    pub include_filtered: bool,
    pub grand_totals: String,
    pub report_layout: String,
    pub repeat_labels: bool,
    pub blank_rows: bool,
}

impl Default for PivotLayout {
    fn default() -> Self {
        Self {
            subtotals: "top".to_string(),
            include_filtered: false,
            grand_totals: "rowsAndColumns".to_string(),
            report_layout: "compact".to_string(),
            repeat_labels: false,
            blank_rows: false,
        }
    }
}

impl PivotLayout {
    pub fn valid(&self) -> bool {
        matches!(self.subtotals.as_str(), "top" | "bottom" | "none")
            && matches!(
                self.grand_totals.as_str(),
                "rowsAndColumns" | "rows" | "columns" | "off"
            )
            && matches!(
                self.report_layout.as_str(),
                "compact" | "outline" | "tabular"
            )
    }
}

/// Per-pivot options from the 피벗 테이블 옵션 dialog (`PD-1175`, `PD-1178`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PivotTableOptions {
    pub merge_labels: bool,
    pub indent: u32,
    pub filter_area_display: String,
    pub filter_fields_per_column: u32,
    pub show_error_value: bool,
    pub error_value: String,
    pub show_blank_cells: bool,
    pub blank_cell_value: String,
    pub auto_fit_columns: bool,
    pub preserve_formatting: bool,
    pub show_row_grand_totals: bool,
    pub show_column_grand_totals: bool,
    pub filter_page_items_subtotals: bool,
    pub allow_multiple_filters: bool,
    pub use_custom_lists: bool,
    pub show_expand_collapse: bool,
    pub show_contextual_tooltips: bool,
    pub show_properties_in_tooltips: bool,
    pub show_field_captions: bool,
    pub classic_layout: bool,
    pub show_items_no_data_rows: bool,
    pub show_items_no_data_columns: bool,
    pub show_labels_no_field: bool,
    pub field_list_sort: String,
    pub print_expand_collapse: bool,
    pub print_repeat_row_labels: bool,
    pub print_titles: bool,
    pub save_source_data: bool,
    pub enable_show_details: bool,
    pub refresh_on_open: bool,
    pub retain_deleted_items: bool,
    pub items_to_retain: String,
    pub enable_edit_in_value_area: bool,
    pub alt_title: String,
    pub alt_description: String,
}

impl Default for PivotTableOptions {
    fn default() -> Self {
        Self {
            merge_labels: false,
            indent: 1,
            filter_area_display: "rowFirst".to_string(),
            filter_fields_per_column: 0,
            show_error_value: false,
            error_value: String::new(),
            show_blank_cells: true,
            blank_cell_value: String::new(),
            auto_fit_columns: false,
            preserve_formatting: true,
            show_row_grand_totals: true,
            show_column_grand_totals: true,
            filter_page_items_subtotals: false,
            allow_multiple_filters: false,
            use_custom_lists: true,
            show_expand_collapse: true,
            show_contextual_tooltips: true,
            show_properties_in_tooltips: true,
            show_field_captions: true,
            classic_layout: false,
            show_items_no_data_rows: false,
            show_items_no_data_columns: false,
            show_labels_no_field: true,
            field_list_sort: "ascending".to_string(),
            print_expand_collapse: false,
            print_repeat_row_labels: false,
            print_titles: false,
            save_source_data: true,
            enable_show_details: true,
            refresh_on_open: true,
            retain_deleted_items: false,
            items_to_retain: "none".to_string(),
            enable_edit_in_value_area: false,
            alt_title: String::new(),
            alt_description: String::new(),
        }
    }
}

impl PivotTableOptions {
    pub fn valid(&self) -> bool {
        matches!(
            self.filter_area_display.as_str(),
            "rowFirst" | "columnFirst"
        ) && matches!(self.field_list_sort.as_str(), "ascending" | "dataSource")
            && matches!(self.items_to_retain.as_str(), "none" | "automatic" | "max")
            && self.indent <= 250
            && self.filter_fields_per_column <= 1000
            && self.error_value.len() <= MAX_PIVOT_TEXT_BYTES
            && self.blank_cell_value.len() <= MAX_PIVOT_TEXT_BYTES
            && !has_forbidden_pivot_control(&self.error_value)
            && !has_forbidden_pivot_control(&self.blank_cell_value)
            && self.alt_title.len() <= MAX_PIVOT_ALT_TITLE_BYTES
            && self.alt_description.len() <= MAX_PIVOT_ALT_DESCRIPTION_BYTES
            && !has_forbidden_pivot_control(&self.alt_title)
            && !has_forbidden_pivot_control(&self.alt_description)
    }
}

/// Persistent OOXML pivot table definition stored in `SheetStyling::pivots`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SheetPivotTable {
    pub name: String,
    pub cache_id: u32,
    pub source_sheet: String,
    pub source_range: String,
    pub source_table: Option<String>,
    pub has_header: bool,
    pub location: CellBox,
    pub field_names: Vec<String>,
    pub row_fields: Vec<u32>,
    pub col_fields: Vec<u32>,
    pub filter_fields: Vec<u32>,
    pub value_fields: Vec<PivotValueField>,
    pub filters: Vec<PivotFilterCriteria>,
    pub slicers: Vec<PivotSlicer>,
    pub layout: PivotLayout,
    pub options: PivotTableOptions,
    pub item_cache: Vec<Vec<String>>,
    pub collapsed: Vec<String>,
}

impl Default for SheetPivotTable {
    fn default() -> Self {
        Self {
            name: "피벗 테이블1".to_string(),
            cache_id: 1,
            source_sheet: String::new(),
            source_range: String::new(),
            source_table: None,
            has_header: true,
            location: CellBox::cell(0, 0),
            field_names: Vec::new(),
            row_fields: Vec::new(),
            col_fields: Vec::new(),
            filter_fields: Vec::new(),
            value_fields: Vec::new(),
            filters: Vec::new(),
            slicers: Vec::new(),
            layout: PivotLayout::default(),
            options: PivotTableOptions::default(),
            item_cache: Vec::new(),
            collapsed: Vec::new(),
        }
    }
}

fn has_forbidden_pivot_control(text: &str) -> bool {
    text.chars()
        .any(|c| c.is_control() && !matches!(c, '\t' | '\n' | '\r'))
}

fn check_text_limit_len(
    label: &str,
    text: &str,
    max_bytes: usize,
) -> Result<(), ConsorsOfficeError> {
    if text.len() > max_bytes {
        return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
            "피벗 '{label}' 길이가 허용 상한({max_bytes}B)을 초과했습니다."
        )));
    }
    if has_forbidden_pivot_control(text) {
        return Err(ConsorsOfficeError::InvalidArgument(format!(
            "피벗 '{label}'에 허용되지 않는 제어 문자가 포함되어 있습니다."
        )));
    }
    Ok(())
}

fn check_text_len(label: &str, text: &str) -> Result<(), ConsorsOfficeError> {
    check_text_limit_len(label, text, MAX_PIVOT_TEXT_BYTES)
}

impl SheetPivotTable {
    pub fn known_source_width(&self) -> u32 {
        if !self.source_range.trim().is_empty() {
            if let Some((_, b)) = parse_sheet_and_box(&self.source_sheet, &self.source_range) {
                return b.col1 - b.col0 + 1;
            }
        }
        self.field_names.len() as u32
    }

    pub(crate) fn field_name_bytes(&self) -> usize {
        self.field_names.iter().map(String::len).sum()
    }

    pub fn check_budgets(&self) -> Result<(), ConsorsOfficeError> {
        check_text_len("name", &self.name)?;
        check_text_len("sourceSheet", &self.source_sheet)?;
        check_text_len("sourceRange", &self.source_range)?;
        if let Some(tbl) = self.source_table.as_deref() {
            check_text_len("sourceTable", tbl)?;
            if tbl.trim().is_empty() {
                return Err(ConsorsOfficeError::InvalidArgument(
                    "피벗 원본 표 이름이 비어 있습니다.".to_string(),
                ));
            }
        }
        if self.name.trim().is_empty() || self.cache_id == 0 {
            return Err(ConsorsOfficeError::InvalidArgument(
                "피벗 이름 또는 cacheId가 올바르지 않습니다.".to_string(),
            ));
        }
        if self.location.row1 >= OoxmlCodec::MAX_XLSX_ROWS
            || self.location.col1 >= OoxmlCodec::MAX_XLSX_COLS
        {
            return Err(ConsorsOfficeError::InvalidArgument(
                "피벗 위치 범위가 시트 경계를 벗어났습니다.".to_string(),
            ));
        }
        if self.row_fields.len() > MAX_PIVOT_AXIS_FIELDS
            || self.col_fields.len() > MAX_PIVOT_AXIS_FIELDS
            || self.filter_fields.len() > MAX_PIVOT_AXIS_FIELDS
        {
            return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                "피벗 축 필드 수가 허용 상한({MAX_PIVOT_AXIS_FIELDS})을 초과했습니다."
            )));
        }
        if self.value_fields.len() > MAX_PIVOT_VALUE_FIELDS {
            return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                "피벗 값 필드 수가 허용 상한({MAX_PIVOT_VALUE_FIELDS})을 초과했습니다."
            )));
        }
        if self.row_fields.is_empty() && self.value_fields.is_empty() {
            return Err(ConsorsOfficeError::InvalidArgument(
                "피벗 테이블은 행 필드 또는 값 필드를 하나 이상 가져야 합니다.".to_string(),
            ));
        }
        if self.slicers.len() > MAX_PIVOT_SLICERS {
            return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                "피벗 슬라이서 수가 허용 상한({MAX_PIVOT_SLICERS})을 초과했습니다."
            )));
        }
        if self.filters.len() > MAX_PIVOT_FILTERS {
            return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                "피벗 필터 수가 허용 상한({MAX_PIVOT_FILTERS})을 초과했습니다."
            )));
        }
        if self
            .slicers
            .iter()
            .enumerate()
            .any(|(i, s)| self.slicers[i + 1..].iter().any(|other| other.col == s.col))
        {
            return Err(ConsorsOfficeError::InvalidArgument(
                "피벗 슬라이서 열이 중복되었습니다.".to_string(),
            ));
        }
        if self.field_names.len() > OoxmlCodec::MAX_XLSX_COLS as usize {
            return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                "피벗 필드 이름이 최대 열 수를 초과했습니다.".to_string(),
            ));
        }
        for fname in &self.field_names {
            check_text_len("fieldName", fname)?;
        }
        check_text_limit_len(
            "errorValue",
            &self.options.error_value,
            MAX_PIVOT_TEXT_BYTES,
        )?;
        check_text_limit_len(
            "blankCellValue",
            &self.options.blank_cell_value,
            MAX_PIVOT_TEXT_BYTES,
        )?;
        check_text_limit_len(
            "altTitle",
            &self.options.alt_title,
            MAX_PIVOT_ALT_TITLE_BYTES,
        )?;
        check_text_limit_len(
            "altDescription",
            &self.options.alt_description,
            MAX_PIVOT_ALT_DESCRIPTION_BYTES,
        )?;
        if !self.layout.valid() {
            return Err(ConsorsOfficeError::InvalidArgument(
                "피벗 레이아웃 값이 올바르지 않습니다.".to_string(),
            ));
        }
        if !self.options.valid() {
            return Err(ConsorsOfficeError::InvalidArgument(
                "피벗 옵션 값이 올바르지 않습니다.".to_string(),
            ));
        }
        if self.item_cache.len() > MAX_PIVOT_ITEM_CACHE {
            return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                "피벗 보존 항목 수({})가 허용 상한({MAX_PIVOT_ITEM_CACHE})을 초과했습니다.",
                self.item_cache.len()
            )));
        }
        for tuple in &self.item_cache {
            if tuple.len() > MAX_PIVOT_AXIS_FIELDS {
                return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                    "피벗 보존 항목 필드 수가 허용 상한({MAX_PIVOT_AXIS_FIELDS})을 초과했습니다."
                )));
            }
            for field in tuple {
                check_text_len("itemCache", field)?;
            }
        }
        if self.collapsed.len() > MAX_PIVOT_COLLAPSED {
            return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                "피벗 접기 상태 수({})가 허용 상한({MAX_PIVOT_COLLAPSED})을 초과했습니다.",
                self.collapsed.len()
            )));
        }
        for key in &self.collapsed {
            check_text_len("collapsed", key)?;
        }
        if self.field_name_bytes() > MAX_PIVOT_FIELD_NAMES_BYTES {
            return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                "피벗 필드 이름 총 길이가 허용 상한({MAX_PIVOT_FIELD_NAMES_BYTES}B)을 초과했습니다."
            )));
        }

        let has_range = !self.source_range.trim().is_empty();
        if !has_range && self.source_table.is_none() {
            return Err(ConsorsOfficeError::InvalidArgument(
                "피벗 원본 범위 또는 원본 표가 필요합니다.".to_string(),
            ));
        }
        let mut range_width = 0u32;
        if has_range {
            let Some((_, box_ref)) = parse_sheet_and_box(&self.source_sheet, &self.source_range)
            else {
                return Err(ConsorsOfficeError::InvalidArgument(
                    "피벗 원본 범위 형식이 올바르지 않습니다.".to_string(),
                ));
            };
            if box_ref.row1 >= OoxmlCodec::MAX_XLSX_ROWS
                || box_ref.col1 >= OoxmlCodec::MAX_XLSX_COLS
            {
                return Err(ConsorsOfficeError::InvalidArgument(
                    "피벗 원본 범위가 시트 경계를 벗어났습니다.".to_string(),
                ));
            }
            range_width = box_ref.col1 - box_ref.col0 + 1;
        }
        let known_width = if range_width > 0 {
            range_width
        } else {
            self.field_names.len() as u32
        };
        let check_col = |c: u32| -> Result<(), ConsorsOfficeError> {
            if c >= OoxmlCodec::MAX_XLSX_COLS || (known_width > 0 && c >= known_width) {
                return Err(ConsorsOfficeError::InvalidArgument(
                    "피벗 열 오프셋이 원본 범위를 벗어났습니다.".to_string(),
                ));
            }
            Ok(())
        };
        for &c in self
            .row_fields
            .iter()
            .chain(self.col_fields.iter())
            .chain(self.filter_fields.iter())
        {
            check_col(c)?;
        }
        for vf in &self.value_fields {
            check_text_len("valueField.name", &vf.name)?;
            check_col(vf.col)?;
        }
        for f in &self.filters {
            check_col(f.col)?;
            if f.values.len() > MAX_PIVOT_FILTER_VALUES {
                return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                    "피벗 필터 항목 수({})가 허용 상한({MAX_PIVOT_FILTER_VALUES})을 초과했습니다.",
                    f.values.len()
                )));
            }
            for v in &f.values {
                check_text_len("filter.value", v)?;
            }
        }
        for s in &self.slicers {
            s.check_bounds(known_width)?;
        }
        Ok(())
    }

    pub fn within_bounds(&self) -> bool {
        self.check_budgets().is_ok()
    }
}

/// Validates workbook and per-sheet pivot budgets fail-closed.
pub fn validate_workbook_pivots(stylings: &[SheetStyling]) -> Result<(), ConsorsOfficeError> {
    let mut total = 0usize;
    for st in stylings {
        if st.pivots.len() > MAX_PIVOTS_PER_SHEET {
            return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                "시트 피벗 테이블 수({})가 허용 상한({MAX_PIVOTS_PER_SHEET})을 초과했습니다.",
                st.pivots.len()
            )));
        }
        total = total.saturating_add(st.pivots.len());
        if total > MAX_WORKBOOK_PIVOTS {
            return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                "통합 문서 전체 피벗 테이블 수({total})가 허용 상한({MAX_WORKBOOK_PIVOTS})을 초과했습니다."
            )));
        }
        for pivot in &st.pivots {
            pivot.check_budgets()?;
        }
    }
    Ok(())
}

#[derive(Debug, PartialEq)]
pub(crate) enum CacheCell {
    Blank,
    Number(f64),
    Bool(bool),
    Text(String),
}

impl CacheCell {
    pub(crate) fn from_owned(raw: String) -> Self {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            return Self::Blank;
        }
        if trimmed.eq_ignore_ascii_case("TRUE") {
            return Self::Bool(true);
        }
        if trimmed.eq_ignore_ascii_case("FALSE") {
            return Self::Bool(false);
        }
        if let Some(n) = numeric_cell_value(trimmed) {
            return Self::Number(n);
        }
        if let Ok(n) = trimmed.parse::<f64>() {
            if n.is_finite() {
                return Self::Number(n);
            }
        }
        Self::Text(raw)
    }

    pub(crate) fn write_xml(&self, out: &mut String) {
        match self {
            CacheCell::Blank => out.push_str("<m/>"),
            CacheCell::Number(n) => {
                let _ = write!(out, "<n v=\"{n}\"/>");
            }
            CacheCell::Bool(b) => {
                let _ = write!(out, "<b v=\"{}\"/>", u8::from(*b));
            }
            CacheCell::Text(s) => {
                let _ = write!(out, "<s v=\"{}\"/>", XmlSanitizer::escape(s));
            }
        }
    }
}

#[derive(Hash, PartialEq, Eq)]
enum SharedKey {
    Blank,
    Number(u64),
    Bool(bool),
}

#[derive(Default)]
pub(crate) struct SharedItemsCol {
    pub(crate) items: Vec<CacheCell>,
    index: HashMap<SharedKey, usize>,
    text_index: HashMap<String, usize>,
    pub(crate) has_str: bool,
    pub(crate) has_num: bool,
    pub(crate) has_bool: bool,
    pub(crate) has_blank: bool,
    pub(crate) all_int: bool,
    pub(crate) min_num: Option<f64>,
    pub(crate) max_num: Option<f64>,
    pub(crate) overflowed: bool,
}

impl SharedItemsCol {
    pub(crate) fn new() -> Self {
        Self {
            all_int: true,
            ..Default::default()
        }
    }

    pub(crate) fn push_cell(&mut self, cell: CacheCell) -> Result<usize, CacheCell> {
        let key = match &cell {
            CacheCell::Blank => {
                self.has_blank = true;
                SharedKey::Blank
            }
            CacheCell::Number(n) => {
                self.has_num = true;
                if n.fract() != 0.0 {
                    self.all_int = false;
                }
                self.min_num = Some(self.min_num.map_or(*n, |m| m.min(*n)));
                self.max_num = Some(self.max_num.map_or(*n, |m| m.max(*n)));
                let bits = if *n == 0.0 { 0 } else { n.to_bits() };
                SharedKey::Number(bits)
            }
            CacheCell::Bool(b) => {
                self.has_bool = true;
                SharedKey::Bool(*b)
            }
            CacheCell::Text(s) => {
                self.has_str = true;
                if let Some(&idx) = self.text_index.get(s.as_str()) {
                    return Ok(idx);
                }
                if self.overflowed || self.items.len() >= MAX_SHARED_ITEMS_PER_FIELD {
                    self.overflowed = true;
                    return Err(cell);
                }
                let idx = self.items.len();
                let key = s.clone();
                self.items.push(cell);
                self.text_index.insert(key, idx);
                return Ok(idx);
            }
        };
        if let Some(&idx) = self.index.get(&key) {
            return Ok(idx);
        }
        if self.overflowed || self.items.len() >= MAX_SHARED_ITEMS_PER_FIELD {
            self.overflowed = true;
            return Err(cell);
        }
        let idx = self.items.len();
        self.items.push(cell);
        self.index.insert(key, idx);
        Ok(idx)
    }

    pub(crate) fn write_cache_field_xml(&self, fname: &str, out: &mut String) {
        let _ = write!(
            out,
            "<cacheField name=\"{}\" numFmtId=\"0\"><sharedItems",
            XmlSanitizer::escape(fname)
        );
        if self.has_blank {
            out.push_str(" containsBlank=\"1\"");
        }
        if self.has_num && !self.has_str && !self.has_bool {
            out.push_str(" containsSemiMixedTypes=\"0\" containsString=\"0\" containsNumber=\"1\"");
            if self.all_int {
                out.push_str(" containsInteger=\"1\"");
            }
            if let (Some(mn), Some(mx)) = (self.min_num, self.max_num) {
                let _ = write!(out, " minValue=\"{mn}\" maxValue=\"{mx}\"");
            }
        } else if self.has_num && self.has_str {
            out.push_str(" containsMixedTypes=\"1\" containsNumber=\"1\"");
        } else if !self.has_str {
            out.push_str(" containsString=\"0\"");
        }
        if self.overflowed || self.items.is_empty() {
            out.push_str("/></cacheField>");
        } else {
            let _ = write!(out, " count=\"{}\">", self.items.len());
            for item in &self.items {
                item.write_xml(out);
            }
            out.push_str("</sharedItems></cacheField>");
        }
    }
}

fn find_table_source<'a>(
    table_name: &str,
    preferred_sheet: &str,
    sheets: &'a [OdsUnpacked],
    stylings: &[SheetStyling],
) -> Option<(&'a str, CellBox)> {
    let folded = fold_name(table_name);
    for prefer in [true, false] {
        for (idx, st) in stylings.iter().enumerate() {
            let sh_name = sheets.get(idx).map(|(n, _)| n.as_str()).unwrap_or("");
            if prefer
                && !preferred_sheet.is_empty()
                && !sh_name.eq_ignore_ascii_case(preferred_sheet)
            {
                continue;
            }
            if let Some(t) = st.tables.iter().find(|t| fold_name(&t.name) == folded) {
                return Some((sh_name, t.range));
            }
        }
    }
    None
}

pub(crate) fn resolve_pivot_source<'a>(
    pivot: &'a SheetPivotTable,
    sheet_name: &'a str,
    sheets: &'a [OdsUnpacked],
    stylings: &[SheetStyling],
) -> (Cow<'a, str>, CellBox) {
    if !pivot.source_range.trim().is_empty() {
        let def_sh = if pivot.source_sheet.trim().is_empty() {
            sheet_name
        } else {
            &pivot.source_sheet
        };
        if let Some((sh, b)) = parse_sheet_and_box(def_sh, &pivot.source_range) {
            return (sh, b);
        }
    }
    if let Some(tbl) = pivot.source_table.as_deref() {
        if let Some((sh, b)) = find_table_source(tbl, &pivot.source_sheet, sheets, stylings) {
            return (Cow::Borrowed(sh), b);
        }
    }
    let sh = if pivot.source_sheet.trim().is_empty() {
        Cow::Borrowed(sheet_name)
    } else {
        Cow::Borrowed(pivot.source_sheet.as_str())
    };
    (sh, pivot.location)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pivot_slicer_contracts_refuse_duplicates_controls_and_out_of_range() {
        let base = SheetPivotTable {
            name: "P".to_string(),
            cache_id: 1,
            source_sheet: "S".to_string(),
            source_range: "A1:C5".to_string(),
            source_table: None,
            has_header: true,
            location: CellBox::parse("E1:G3").unwrap(),
            field_names: vec!["a".into(), "b".into(), "c".into()],
            row_fields: vec![0],
            col_fields: vec![],
            filter_fields: vec![],
            value_fields: vec![PivotValueField {
                col: 2,
                agg: PivotAggKind::Sum,
                name: "합계".into(),
            }],
            filters: vec![],
            slicers: vec![],
            layout: PivotLayout::default(),
            options: PivotTableOptions::default(),
            item_cache: Vec::new(),
            collapsed: Vec::new(),
        };
        let slicer = |col: u32, caption: &str| PivotSlicer {
            col,
            caption: caption.to_string(),
            left: 24,
            top: 24,
            width: 184,
            height: 210,
            multi_select: false,
        };
        let mut ok = base.clone();
        ok.slicers = vec![slicer(0, "가")];
        assert!(ok.check_budgets().is_ok());
        let mut dup = ok.clone();
        dup.slicers.push(slicer(0, "나"));
        assert!(matches!(
            dup.check_budgets(),
            Err(ConsorsOfficeError::InvalidArgument(_))
        ));
        let mut control = base.clone();
        control.slicers = vec![slicer(0, "가\u{1}")];
        assert!(matches!(
            control.check_budgets(),
            Err(ConsorsOfficeError::InvalidArgument(_))
        ));
        let mut dead = base.clone();
        dead.slicers = vec![slicer(3, "가")];
        assert!(matches!(
            dead.check_budgets(),
            Err(ConsorsOfficeError::InvalidArgument(_))
        ));
        let mut repeated_filters = base.clone();
        repeated_filters.filters = vec![
            PivotFilterCriteria {
                col: 0,
                values: vec!["x".into()],
                blank: false,
            },
            PivotFilterCriteria {
                col: 0,
                values: vec!["y".into()],
                blank: false,
            },
        ];
        assert!(repeated_filters.check_budgets().is_ok());
        let mut control_name = base;
        control_name.name = "P\u{1}".to_string();
        assert!(matches!(
            control_name.check_budgets(),
            Err(ConsorsOfficeError::InvalidArgument(_))
        ));
    }
}
