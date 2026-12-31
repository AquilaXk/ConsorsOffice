//! JSON parser, serializer, and row/column structure shift helpers for sheet pivots (`PD-255`).

use std::collections::HashSet;
use std::fmt::Write;

use consorsoffice_formats::sheet_engine::{shift_boxes, Axis, AxisEdit};
use consorsoffice_formats::{
    fold_name, CellBox, ConsorsOfficeError, PivotAggKind, PivotFilterCriteria, PivotLayout,
    PivotSlicer, PivotTableOptions, PivotValueField, SheetPivotTable, StrictJsonValue,
    MAX_PIVOTS_PER_SHEET, MAX_PIVOT_ALT_DESCRIPTION_BYTES, MAX_PIVOT_ALT_TITLE_BYTES,
    MAX_PIVOT_AXIS_FIELDS, MAX_PIVOT_COLLAPSED, MAX_PIVOT_FILTER_VALUES, MAX_PIVOT_ITEM_CACHE,
    MAX_PIVOT_SLICERS, MAX_PIVOT_TEXT_BYTES, MAX_PIVOT_VALUE_FIELDS,
};

const LAST_ROW: u32 = 1_048_575;
const LAST_COL: u32 = 16_383;
const MAX_PIVOT_FILTERS: usize = 64;

fn bad(what: &str) -> ConsorsOfficeError {
    ConsorsOfficeError::InvalidArgument(format!("피벗 JSON이 올바르지 않습니다: {what}"))
}

fn over(msg: impl Into<String>) -> ConsorsOfficeError {
    ConsorsOfficeError::ResourceBudgetExceeded(msg.into())
}

fn check_text_limit(key: &str, text: &str, max_bytes: usize) -> Result<(), ConsorsOfficeError> {
    if text.len() > max_bytes {
        return Err(over(format!(
            "피벗 '{key}' 길이가 허용 상한({max_bytes}B)을 초과했습니다."
        )));
    }
    if text
        .chars()
        .any(|c| c.is_control() && !matches!(c, '\t' | '\n' | '\r'))
    {
        return Err(bad(key));
    }
    Ok(())
}

fn check_text(key: &str, text: &str) -> Result<(), ConsorsOfficeError> {
    check_text_limit(key, text, MAX_PIVOT_TEXT_BYTES)
}

fn opt_text_limit(
    obj: &[(String, StrictJsonValue)],
    key: &str,
    max_bytes: usize,
) -> Result<Option<String>, ConsorsOfficeError> {
    match StrictJsonValue::get_field(obj, key) {
        None | Some(StrictJsonValue::Null) => Ok(None),
        Some(StrictJsonValue::Str(s)) => {
            check_text_limit(key, s, max_bytes)?;
            Ok(Some(s.clone()))
        }
        Some(_) => Err(bad(key)),
    }
}

fn opt_text(
    obj: &[(String, StrictJsonValue)],
    key: &str,
) -> Result<Option<String>, ConsorsOfficeError> {
    match StrictJsonValue::get_field(obj, key) {
        None | Some(StrictJsonValue::Null) => Ok(None),
        Some(StrictJsonValue::Str(s)) => {
            check_text(key, s)?;
            Ok(Some(s.clone()))
        }
        Some(_) => Err(bad(key)),
    }
}

fn opt_bool(
    obj: &[(String, StrictJsonValue)],
    key: &str,
    default: bool,
) -> Result<bool, ConsorsOfficeError> {
    match StrictJsonValue::get_field(obj, key) {
        None | Some(StrictJsonValue::Null) => Ok(default),
        Some(StrictJsonValue::Bool(b)) => Ok(*b),
        Some(_) => Err(bad(key)),
    }
}

fn parse_u32_array(
    obj: &[(String, StrictJsonValue)],
    key: &str,
    max_len: usize,
) -> Result<Vec<u32>, ConsorsOfficeError> {
    let Some(val) =
        StrictJsonValue::get_field(obj, key).filter(|v| !matches!(v, StrictJsonValue::Null))
    else {
        return Ok(Vec::new());
    };
    let items = val.as_array().ok_or_else(|| bad(key))?;
    if items.len() > max_len {
        return Err(over(format!(
            "피벗 '{key}' 개수가 허용 상한({max_len})을 초과했습니다."
        )));
    }
    items
        .iter()
        .map(|v| {
            v.as_u64()
                .and_then(|n| u32::try_from(n).ok())
                .filter(|&c| c <= LAST_COL)
                .ok_or_else(|| bad(key))
        })
        .collect()
}

fn parse_value_fields(
    obj: &[(String, StrictJsonValue)],
) -> Result<Vec<PivotValueField>, ConsorsOfficeError> {
    let Some(val) = StrictJsonValue::get_field(obj, "valueFields")
        .filter(|v| !matches!(v, StrictJsonValue::Null))
    else {
        return Ok(Vec::new());
    };
    let items = val.as_array().ok_or_else(|| bad("valueFields"))?;
    if items.len() > MAX_PIVOT_VALUE_FIELDS {
        return Err(over(format!(
            "피벗 값 필드 수가 허용 상한({MAX_PIVOT_VALUE_FIELDS})을 초과했습니다."
        )));
    }
    let mut out = Vec::with_capacity(items.len());
    for item in items {
        let fobj = item.as_object().ok_or_else(|| bad("valueFields"))?;
        let col = StrictJsonValue::get_field(fobj, "col")
            .and_then(StrictJsonValue::as_u64)
            .and_then(|n| u32::try_from(n).ok())
            .filter(|&c| c <= LAST_COL)
            .ok_or_else(|| bad("valueFields.col"))?;
        let agg = StrictJsonValue::get_field(fobj, "agg")
            .and_then(StrictJsonValue::as_str)
            .and_then(PivotAggKind::parse)
            .ok_or_else(|| bad("valueFields.agg"))?;
        let name = opt_text(fobj, "name")?.unwrap_or_default();
        out.push(PivotValueField { col, agg, name });
    }
    Ok(out)
}

fn parse_filters(
    obj: &[(String, StrictJsonValue)],
) -> Result<Vec<PivotFilterCriteria>, ConsorsOfficeError> {
    let Some(val) =
        StrictJsonValue::get_field(obj, "filters").filter(|v| !matches!(v, StrictJsonValue::Null))
    else {
        return Ok(Vec::new());
    };
    let items = val.as_array().ok_or_else(|| bad("filters"))?;
    if items.len() > MAX_PIVOT_FILTERS {
        return Err(over(format!(
            "피벗 필터 수가 허용 상한({MAX_PIVOT_FILTERS})을 초과했습니다."
        )));
    }
    let mut out = Vec::with_capacity(items.len());
    for item in items {
        let fobj = item.as_object().ok_or_else(|| bad("filters"))?;
        let col = StrictJsonValue::get_field(fobj, "col")
            .and_then(StrictJsonValue::as_u64)
            .and_then(|n| u32::try_from(n).ok())
            .filter(|&c| c <= LAST_COL)
            .ok_or_else(|| bad("filters.col"))?;
        let blank = opt_bool(fobj, "blank", false)?;
        let vals_arr = match StrictJsonValue::get_field(fobj, "values") {
            None | Some(StrictJsonValue::Null) => &[][..],
            Some(v) => v.as_array().ok_or_else(|| bad("filters.values"))?,
        };
        if vals_arr.len() > MAX_PIVOT_FILTER_VALUES {
            return Err(over(format!(
                "피벗 필터 항목 수가 허용 상한({MAX_PIVOT_FILTER_VALUES})을 초과했습니다."
            )));
        }
        let mut values = Vec::with_capacity(vals_arr.len());
        for v in vals_arr {
            let s = v.as_str().ok_or_else(|| bad("filters.values"))?;
            check_text("filters.values", s)?;
            values.push(s.to_string());
        }
        out.push(PivotFilterCriteria { col, values, blank });
    }
    Ok(out)
}

fn parse_slicers(
    obj: &[(String, StrictJsonValue)],
) -> Result<Vec<PivotSlicer>, ConsorsOfficeError> {
    let Some(val) =
        StrictJsonValue::get_field(obj, "slicers").filter(|v| !matches!(v, StrictJsonValue::Null))
    else {
        return Ok(Vec::new());
    };
    let items = val.as_array().ok_or_else(|| bad("slicers"))?;
    if items.len() > MAX_PIVOT_SLICERS {
        return Err(over(format!(
            "피벗 슬라이서 수가 허용 상한({MAX_PIVOT_SLICERS})을 초과했습니다."
        )));
    }
    let mut out = Vec::with_capacity(items.len());
    let mut seen_cols = HashSet::with_capacity(items.len());
    for item in items {
        let sobj = item.as_object().ok_or_else(|| bad("slicers"))?;
        let u32_of = |key: &str| {
            StrictJsonValue::get_field(sobj, key)
                .and_then(StrictJsonValue::as_u64)
                .and_then(|n| u32::try_from(n).ok())
                .ok_or_else(|| bad(key))
        };
        let caption = opt_text(sobj, "caption")?
            .filter(|s| !s.trim().is_empty())
            .ok_or_else(|| bad("slicers.caption"))?;
        let col = u32_of("col")?;
        if !seen_cols.insert(col) {
            return Err(bad("slicers.col"));
        }
        let slicer = PivotSlicer {
            col,
            caption,
            left: u32_of("left")?,
            top: u32_of("top")?,
            width: u32_of("width")?,
            height: u32_of("height")?,
            multi_select: opt_bool(sobj, "multiSelect", false)?,
        };
        slicer.check_bounds(0)?;
        out.push(slicer);
    }
    Ok(out)
}

fn parse_item_cache(
    obj: &[(String, StrictJsonValue)],
) -> Result<Vec<Vec<String>>, ConsorsOfficeError> {
    let Some(val) = StrictJsonValue::get_field(obj, "itemCache")
        .filter(|v| !matches!(v, StrictJsonValue::Null))
    else {
        return Ok(Vec::new());
    };
    let items = val.as_array().ok_or_else(|| bad("itemCache"))?;
    if items.len() > MAX_PIVOT_ITEM_CACHE {
        return Err(over(format!(
            "피벗 보존 항목 수가 허용 상한({MAX_PIVOT_ITEM_CACHE})을 초과했습니다."
        )));
    }
    let mut out = Vec::with_capacity(items.len());
    for item in items {
        let tuple = item.as_array().ok_or_else(|| bad("itemCache"))?;
        if tuple.len() > MAX_PIVOT_AXIS_FIELDS {
            return Err(over(format!(
                "피벗 보존 항목 필드 수가 허용 상한({MAX_PIVOT_AXIS_FIELDS})을 초과했습니다."
            )));
        }
        let mut fields = Vec::with_capacity(tuple.len());
        for field in tuple {
            let s = field.as_str().ok_or_else(|| bad("itemCache"))?;
            check_text("itemCache", s)?;
            fields.push(s.to_string());
        }
        out.push(fields);
    }
    Ok(out)
}

fn parse_collapsed(obj: &[(String, StrictJsonValue)]) -> Result<Vec<String>, ConsorsOfficeError> {
    let Some(val) = StrictJsonValue::get_field(obj, "collapsed")
        .filter(|v| !matches!(v, StrictJsonValue::Null))
    else {
        return Ok(Vec::new());
    };
    let items = val.as_array().ok_or_else(|| bad("collapsed"))?;
    if items.len() > MAX_PIVOT_COLLAPSED {
        return Err(over(format!(
            "피벗 접기 상태 수가 허용 상한({MAX_PIVOT_COLLAPSED})을 초과했습니다."
        )));
    }
    let mut out = Vec::with_capacity(items.len());
    for item in items {
        let s = item.as_str().ok_or_else(|| bad("collapsed"))?;
        check_text("collapsed", s)?;
        out.push(s.to_string());
    }
    Ok(out)
}

pub(crate) fn parse_pivots(
    v: &StrictJsonValue,
) -> Result<Vec<SheetPivotTable>, ConsorsOfficeError> {
    let items = v.as_array().ok_or_else(|| bad("pivots"))?;
    if items.len() > MAX_PIVOTS_PER_SHEET {
        return Err(over(format!(
            "시트 피벗 테이블 수({})가 허용 상한({MAX_PIVOTS_PER_SHEET})을 초과했습니다.",
            items.len()
        )));
    }
    let mut names = HashSet::with_capacity(items.len());
    let mut out = Vec::with_capacity(items.len());
    for (idx, item) in items.iter().enumerate() {
        let pivot = parse_pivot(idx, item)?;
        if !names.insert(fold_name(&pivot.name)) {
            return Err(bad("name"));
        }
        out.push(pivot);
    }
    Ok(out)
}

fn parse_pivot_layout(
    obj: &[(String, StrictJsonValue)],
) -> Result<PivotLayout, ConsorsOfficeError> {
    let Some(v) =
        StrictJsonValue::get_field(obj, "layout").filter(|v| !matches!(v, StrictJsonValue::Null))
    else {
        return Ok(PivotLayout::default());
    };
    let o = v.as_object().ok_or_else(|| bad("layout"))?;
    let layout = PivotLayout {
        subtotals: opt_text(o, "subtotals")?.unwrap_or_else(|| "top".to_string()),
        include_filtered: opt_bool(o, "includeFiltered", false)?,
        grand_totals: opt_text(o, "grandTotals")?.unwrap_or_else(|| "rowsAndColumns".to_string()),
        report_layout: opt_text(o, "reportLayout")?.unwrap_or_else(|| "compact".to_string()),
        repeat_labels: opt_bool(o, "repeatLabels", false)?,
        blank_rows: opt_bool(o, "blankRows", false)?,
    };
    if !layout.valid() {
        return Err(bad("layout"));
    }
    Ok(layout)
}

fn parse_pivot_options(
    obj: &[(String, StrictJsonValue)],
) -> Result<PivotTableOptions, ConsorsOfficeError> {
    let Some(v) =
        StrictJsonValue::get_field(obj, "options").filter(|v| !matches!(v, StrictJsonValue::Null))
    else {
        return Ok(PivotTableOptions::default());
    };
    let o = v.as_object().ok_or_else(|| bad("options"))?;
    let d = PivotTableOptions::default();
    let error_value = opt_text(o, "errorValue")?.unwrap_or_default();
    let blank_cell_value = opt_text(o, "blankCellValue")?.unwrap_or_default();
    check_text("errorValue", &error_value)?;
    check_text("blankCellValue", &blank_cell_value)?;
    let alt_title = opt_text_limit(o, "altTitle", MAX_PIVOT_ALT_TITLE_BYTES)?.unwrap_or_default();
    let alt_description =
        opt_text_limit(o, "altDescription", MAX_PIVOT_ALT_DESCRIPTION_BYTES)?.unwrap_or_default();
    let u32_of = |k: &str, fallback: u32| -> Result<u32, ConsorsOfficeError> {
        match StrictJsonValue::get_field(o, k) {
            None | Some(StrictJsonValue::Null) => Ok(fallback),
            Some(v) => v
                .as_u64()
                .and_then(|n| u32::try_from(n).ok())
                .ok_or_else(|| bad(k)),
        }
    };
    let options = PivotTableOptions {
        merge_labels: opt_bool(o, "mergeLabels", d.merge_labels)?,
        indent: u32_of("indent", d.indent)?,
        filter_area_display: opt_text(o, "filterAreaDisplay")?.unwrap_or(d.filter_area_display),
        filter_fields_per_column: u32_of("filterFieldsPerColumn", d.filter_fields_per_column)?,
        show_error_value: opt_bool(o, "showErrorValue", d.show_error_value)?,
        error_value,
        show_blank_cells: opt_bool(o, "showBlankCells", d.show_blank_cells)?,
        blank_cell_value,
        auto_fit_columns: opt_bool(o, "autoFitColumns", d.auto_fit_columns)?,
        preserve_formatting: opt_bool(o, "preserveFormatting", d.preserve_formatting)?,
        show_row_grand_totals: opt_bool(o, "showRowGrandTotals", d.show_row_grand_totals)?,
        show_column_grand_totals: opt_bool(o, "showColumnGrandTotals", d.show_column_grand_totals)?,
        filter_page_items_subtotals: opt_bool(
            o,
            "filterPageItemsSubtotals",
            d.filter_page_items_subtotals,
        )?,
        allow_multiple_filters: opt_bool(o, "allowMultipleFilters", d.allow_multiple_filters)?,
        use_custom_lists: opt_bool(o, "useCustomLists", d.use_custom_lists)?,
        show_expand_collapse: opt_bool(o, "showExpandCollapse", d.show_expand_collapse)?,
        show_contextual_tooltips: opt_bool(
            o,
            "showContextualTooltips",
            d.show_contextual_tooltips,
        )?,
        show_properties_in_tooltips: opt_bool(
            o,
            "showPropertiesInTooltips",
            d.show_properties_in_tooltips,
        )?,
        show_field_captions: opt_bool(o, "showFieldCaptions", d.show_field_captions)?,
        classic_layout: opt_bool(o, "classicLayout", d.classic_layout)?,
        show_items_no_data_rows: opt_bool(o, "showItemsNoDataRows", d.show_items_no_data_rows)?,
        show_items_no_data_columns: opt_bool(
            o,
            "showItemsNoDataColumns",
            d.show_items_no_data_columns,
        )?,
        show_labels_no_field: opt_bool(o, "showLabelsNoField", d.show_labels_no_field)?,
        field_list_sort: opt_text(o, "fieldListSort")?.unwrap_or(d.field_list_sort),
        print_expand_collapse: opt_bool(o, "printExpandCollapse", d.print_expand_collapse)?,
        print_repeat_row_labels: opt_bool(o, "printRepeatRowLabels", d.print_repeat_row_labels)?,
        print_titles: opt_bool(o, "printTitles", d.print_titles)?,
        save_source_data: opt_bool(o, "saveSourceData", d.save_source_data)?,
        enable_show_details: opt_bool(o, "enableShowDetails", d.enable_show_details)?,
        refresh_on_open: opt_bool(o, "refreshOnOpen", d.refresh_on_open)?,
        retain_deleted_items: opt_bool(o, "retainDeletedItems", d.retain_deleted_items)?,
        items_to_retain: opt_text(o, "itemsToRetain")?.unwrap_or(d.items_to_retain),
        enable_edit_in_value_area: opt_bool(
            o,
            "enableEditInValueArea",
            d.enable_edit_in_value_area,
        )?,
        alt_title,
        alt_description,
    };
    if !options.valid() {
        return Err(bad("options"));
    }
    Ok(options)
}

/// One pivot table of a `pivots` array; `idx` is its place, which a missing name counts from.
pub(crate) fn parse_pivot(
    idx: usize,
    item: &StrictJsonValue,
) -> Result<SheetPivotTable, ConsorsOfficeError> {
    let obj = item.as_object().ok_or_else(|| bad("pivots"))?;
    let name = match opt_text(obj, "name")? {
        Some(s) if !s.trim().is_empty() => s,
        Some(_) => return Err(bad("name")),
        None => format!("피벗 테이블{}", idx + 1),
    };
    let cache_id = match StrictJsonValue::get_field(obj, "cacheId") {
        None | Some(StrictJsonValue::Null) => 1,
        Some(v) => v
            .as_u64()
            .and_then(|n| u32::try_from(n).ok())
            .filter(|&n| n >= 1)
            .ok_or_else(|| bad("cacheId"))?,
    };
    let source_sheet = opt_text(obj, "sourceSheet")?.unwrap_or_default();
    let source_range = opt_text(obj, "sourceRange")?.unwrap_or_default();
    let source_table = opt_text(obj, "sourceTable")?;
    let has_header = opt_bool(obj, "hasHeader", true)?;
    let location = opt_text(obj, "location")?
        .as_deref()
        .and_then(CellBox::parse)
        .filter(|b| b.row1 <= LAST_ROW && b.col1 <= LAST_COL)
        .ok_or_else(|| bad("location"))?;

    let field_names = match StrictJsonValue::get_field(obj, "fieldNames")
        .filter(|v| !matches!(v, StrictJsonValue::Null))
    {
        None => Vec::new(),
        Some(v) => {
            let arr = v.as_array().ok_or_else(|| bad("fieldNames"))?;
            if arr.len() > (LAST_COL as usize + 1) {
                return Err(over("피벗 필드 이름이 최대 열 수를 초과했습니다."));
            }
            let mut names = Vec::with_capacity(arr.len());
            for f in arr {
                let s = f.as_str().ok_or_else(|| bad("fieldNames"))?;
                check_text("fieldNames", s)?;
                names.push(s.to_string());
            }
            names
        }
    };

    let pivot = SheetPivotTable {
        name,
        cache_id,
        source_sheet,
        source_range,
        source_table,
        has_header,
        location,
        field_names,
        row_fields: parse_u32_array(obj, "rowFields", MAX_PIVOT_AXIS_FIELDS)?,
        col_fields: parse_u32_array(obj, "colFields", MAX_PIVOT_AXIS_FIELDS)?,
        filter_fields: parse_u32_array(obj, "filterFields", MAX_PIVOT_AXIS_FIELDS)?,
        value_fields: parse_value_fields(obj)?,
        filters: parse_filters(obj)?,
        slicers: parse_slicers(obj)?,
        layout: parse_pivot_layout(obj)?,
        options: parse_pivot_options(obj)?,
        item_cache: parse_item_cache(obj)?,
        collapsed: parse_collapsed(obj)?,
    };
    pivot.check_budgets()?;
    Ok(pivot)
}

use consorsoffice_formats::json_out::push_json_string as push_json_str_into;

fn push_u32_array(out: &mut String, vals: &[u32]) {
    out.push('[');
    for (i, &v) in vals.iter().enumerate() {
        if i > 0 {
            out.push(',');
        }
        let _ = write!(out, "{v}");
    }
    out.push(']');
}

fn push_str_array(out: &mut String, vals: &[String]) {
    out.push('[');
    for (i, s) in vals.iter().enumerate() {
        if i > 0 {
            out.push(',');
        }
        push_json_str_into(out, s);
    }
    out.push(']');
}

pub(crate) fn write_pivot_json(out: &mut String, pivot: &SheetPivotTable) {
    out.push_str("{\"name\":");
    push_json_str_into(out, &pivot.name);
    let _ = write!(out, ",\"cacheId\":{},\"sourceSheet\":", pivot.cache_id);
    push_json_str_into(out, &pivot.source_sheet);
    out.push_str(",\"sourceRange\":");
    push_json_str_into(out, &pivot.source_range);
    out.push_str(",\"sourceTable\":");
    match pivot.source_table.as_deref() {
        Some(t) => push_json_str_into(out, t),
        None => out.push_str("null"),
    }
    let _ = write!(out, ",\"hasHeader\":{},\"location\":", pivot.has_header);
    push_json_str_into(out, &pivot.location.to_a1());
    out.push_str(",\"fieldNames\":");
    push_str_array(out, &pivot.field_names);
    out.push_str(",\"rowFields\":");
    push_u32_array(out, &pivot.row_fields);
    out.push_str(",\"colFields\":");
    push_u32_array(out, &pivot.col_fields);
    out.push_str(",\"filterFields\":");
    push_u32_array(out, &pivot.filter_fields);
    out.push_str(",\"valueFields\":[");
    for (i, vf) in pivot.value_fields.iter().enumerate() {
        if i > 0 {
            out.push(',');
        }
        let _ = write!(
            out,
            "{{\"col\":{},\"agg\":\"{}\",\"name\":",
            vf.col,
            vf.agg.as_str()
        );
        push_json_str_into(out, &vf.name);
        out.push('}');
    }
    out.push_str("],\"filters\":[");
    for (i, f) in pivot.filters.iter().enumerate() {
        if i > 0 {
            out.push(',');
        }
        let _ = write!(out, "{{\"col\":{},\"values\":", f.col);
        push_str_array(out, &f.values);
        let _ = write!(out, ",\"blank\":{}}}", f.blank);
    }
    out.push_str("],\"slicers\":[");
    for (i, s) in pivot.slicers.iter().enumerate() {
        if i > 0 {
            out.push(',');
        }
        let _ = write!(out, "{{\"col\":{},\"caption\":", s.col);
        push_json_str_into(out, &s.caption);
        let _ = write!(
            out,
            ",\"left\":{},\"top\":{},\"width\":{},\"height\":{},\"multiSelect\":{}}}",
            s.left, s.top, s.width, s.height, s.multi_select
        );
    }
    out.push(']');
    if !pivot.item_cache.is_empty() {
        out.push_str(",\"itemCache\":[");
        for (i, tuple) in pivot.item_cache.iter().enumerate() {
            if i > 0 {
                out.push(',');
            }
            out.push('[');
            for (j, field) in tuple.iter().enumerate() {
                if j > 0 {
                    out.push(',');
                }
                push_json_str_into(out, field);
            }
            out.push(']');
        }
        out.push(']');
    }
    if !pivot.collapsed.is_empty() {
        out.push_str(",\"collapsed\":");
        push_str_array(out, &pivot.collapsed);
    }
    if pivot.layout != PivotLayout::default() {
        let _ = write!(
            out,
            ",\"layout\":{{\"subtotals\":\"{}\",\"includeFiltered\":{},\"grandTotals\":\"{}\",\"reportLayout\":\"{}\",\"repeatLabels\":{},\"blankRows\":{}}}",
            pivot.layout.subtotals,
            pivot.layout.include_filtered,
            pivot.layout.grand_totals,
            pivot.layout.report_layout,
            pivot.layout.repeat_labels,
            pivot.layout.blank_rows
        );
    }
    if pivot.options != PivotTableOptions::default() {
        let o = &pivot.options;
        let d = PivotTableOptions::default();
        let mut opts = String::new();
        let mut first = true;
        // Alternative text stays in every non-default options object, matching the PD-1175 key set.
        json_opt_str_always(&mut opts, &mut first, "altTitle", &o.alt_title);
        json_opt_str_always(&mut opts, &mut first, "altDescription", &o.alt_description);
        json_opt_bool(
            &mut opts,
            &mut first,
            "mergeLabels",
            o.merge_labels,
            d.merge_labels,
        );
        json_opt_u32(&mut opts, &mut first, "indent", o.indent, d.indent);
        json_opt_str(
            &mut opts,
            &mut first,
            "filterAreaDisplay",
            &o.filter_area_display,
            &d.filter_area_display,
        );
        json_opt_u32(
            &mut opts,
            &mut first,
            "filterFieldsPerColumn",
            o.filter_fields_per_column,
            d.filter_fields_per_column,
        );
        json_opt_bool(
            &mut opts,
            &mut first,
            "showErrorValue",
            o.show_error_value,
            d.show_error_value,
        );
        json_opt_str(
            &mut opts,
            &mut first,
            "errorValue",
            &o.error_value,
            &d.error_value,
        );
        json_opt_bool(
            &mut opts,
            &mut first,
            "showBlankCells",
            o.show_blank_cells,
            d.show_blank_cells,
        );
        json_opt_str(
            &mut opts,
            &mut first,
            "blankCellValue",
            &o.blank_cell_value,
            &d.blank_cell_value,
        );
        json_opt_bool(
            &mut opts,
            &mut first,
            "autoFitColumns",
            o.auto_fit_columns,
            d.auto_fit_columns,
        );
        json_opt_bool(
            &mut opts,
            &mut first,
            "preserveFormatting",
            o.preserve_formatting,
            d.preserve_formatting,
        );
        json_opt_bool(
            &mut opts,
            &mut first,
            "showRowGrandTotals",
            o.show_row_grand_totals,
            d.show_row_grand_totals,
        );
        json_opt_bool(
            &mut opts,
            &mut first,
            "showColumnGrandTotals",
            o.show_column_grand_totals,
            d.show_column_grand_totals,
        );
        json_opt_bool(
            &mut opts,
            &mut first,
            "filterPageItemsSubtotals",
            o.filter_page_items_subtotals,
            d.filter_page_items_subtotals,
        );
        json_opt_bool(
            &mut opts,
            &mut first,
            "allowMultipleFilters",
            o.allow_multiple_filters,
            d.allow_multiple_filters,
        );
        json_opt_bool(
            &mut opts,
            &mut first,
            "useCustomLists",
            o.use_custom_lists,
            d.use_custom_lists,
        );
        json_opt_bool(
            &mut opts,
            &mut first,
            "showExpandCollapse",
            o.show_expand_collapse,
            d.show_expand_collapse,
        );
        json_opt_bool(
            &mut opts,
            &mut first,
            "showContextualTooltips",
            o.show_contextual_tooltips,
            d.show_contextual_tooltips,
        );
        json_opt_bool(
            &mut opts,
            &mut first,
            "showPropertiesInTooltips",
            o.show_properties_in_tooltips,
            d.show_properties_in_tooltips,
        );
        json_opt_bool(
            &mut opts,
            &mut first,
            "showFieldCaptions",
            o.show_field_captions,
            d.show_field_captions,
        );
        json_opt_bool(
            &mut opts,
            &mut first,
            "classicLayout",
            o.classic_layout,
            d.classic_layout,
        );
        json_opt_bool(
            &mut opts,
            &mut first,
            "showItemsNoDataRows",
            o.show_items_no_data_rows,
            d.show_items_no_data_rows,
        );
        json_opt_bool(
            &mut opts,
            &mut first,
            "showItemsNoDataColumns",
            o.show_items_no_data_columns,
            d.show_items_no_data_columns,
        );
        json_opt_bool(
            &mut opts,
            &mut first,
            "showLabelsNoField",
            o.show_labels_no_field,
            d.show_labels_no_field,
        );
        json_opt_str(
            &mut opts,
            &mut first,
            "fieldListSort",
            &o.field_list_sort,
            &d.field_list_sort,
        );
        json_opt_bool(
            &mut opts,
            &mut first,
            "printExpandCollapse",
            o.print_expand_collapse,
            d.print_expand_collapse,
        );
        json_opt_bool(
            &mut opts,
            &mut first,
            "printRepeatRowLabels",
            o.print_repeat_row_labels,
            d.print_repeat_row_labels,
        );
        json_opt_bool(
            &mut opts,
            &mut first,
            "printTitles",
            o.print_titles,
            d.print_titles,
        );
        json_opt_bool(
            &mut opts,
            &mut first,
            "saveSourceData",
            o.save_source_data,
            d.save_source_data,
        );
        json_opt_bool(
            &mut opts,
            &mut first,
            "enableShowDetails",
            o.enable_show_details,
            d.enable_show_details,
        );
        json_opt_bool(
            &mut opts,
            &mut first,
            "refreshOnOpen",
            o.refresh_on_open,
            d.refresh_on_open,
        );
        json_opt_bool(
            &mut opts,
            &mut first,
            "retainDeletedItems",
            o.retain_deleted_items,
            d.retain_deleted_items,
        );
        json_opt_str(
            &mut opts,
            &mut first,
            "itemsToRetain",
            &o.items_to_retain,
            &d.items_to_retain,
        );
        json_opt_bool(
            &mut opts,
            &mut first,
            "enableEditInValueArea",
            o.enable_edit_in_value_area,
            d.enable_edit_in_value_area,
        );
        out.push_str(",\"options\":{");
        out.push_str(&opts);
        out.push('}');
    }
    out.push('}');
}

fn json_opt_bool(out: &mut String, first: &mut bool, key: &str, value: bool, default: bool) {
    if value == default {
        return;
    }
    if !*first {
        out.push(',');
    }
    *first = false;
    let _ = write!(out, "\"{key}\":{value}");
}

fn json_opt_u32(out: &mut String, first: &mut bool, key: &str, value: u32, default: u32) {
    if value == default {
        return;
    }
    if !*first {
        out.push(',');
    }
    *first = false;
    let _ = write!(out, "\"{key}\":{value}");
}

fn json_opt_str_always(out: &mut String, first: &mut bool, key: &str, value: &str) {
    if !*first {
        out.push(',');
    }
    *first = false;
    let _ = write!(out, "\"{key}\":");
    push_json_str_into(out, value);
}

fn json_opt_str(out: &mut String, first: &mut bool, key: &str, value: &str, default: &str) {
    if value == default {
        return;
    }
    if !*first {
        out.push(',');
    }
    *first = false;
    let _ = write!(out, "\"{key}\":");
    push_json_str_into(out, value);
}

pub(crate) fn pivots_json(pivots: &[SheetPivotTable]) -> String {
    let mut out = String::with_capacity(64 + pivots.len() * 256);
    out.push('[');
    for (i, p) in pivots.iter().enumerate() {
        if i > 0 {
            out.push(',');
        }
        write_pivot_json(&mut out, p);
    }
    out.push(']');
    out
}

fn remap_source_columns(
    pivot: &mut SheetPivotTable,
    old_box: CellBox,
    new_box: CellBox,
    edit: &AxisEdit,
) {
    let map_rel = |rel: u32| -> Option<u32> {
        let abs = old_box.col0.checked_add(rel)?;
        let mapped = edit
            .map_index(abs)
            .filter(|c| (new_box.col0..=new_box.col1).contains(c))?;
        Some(mapped - new_box.col0)
    };
    if !pivot.field_names.is_empty() {
        let mut taken: HashSet<String> = HashSet::new();
        let mut names = Vec::with_capacity((new_box.col1 - new_box.col0 + 1) as usize);
        let mut inserted = Vec::new();
        for col in new_box.col0..=new_box.col1 {
            let old = edit
                .unmap_index(col)
                .filter(|c| (old_box.col0..=old_box.col1).contains(c));
            match old.and_then(|c| pivot.field_names.get((c - old_box.col0) as usize)) {
                Some(name) => {
                    taken.insert(name.to_ascii_lowercase());
                    names.push(name.clone());
                }
                None => {
                    inserted.push(names.len());
                    names.push(String::new());
                }
            }
        }
        let mut next = 1usize;
        for at in inserted {
            let name = loop {
                let cand = format!("Column{next}");
                next += 1;
                if taken.insert(cand.to_ascii_lowercase()) {
                    break cand;
                }
            };
            names[at] = name;
        }
        pivot.field_names = names;
    }
    pivot.row_fields = pivot
        .row_fields
        .iter()
        .filter_map(|&c| map_rel(c))
        .collect();
    pivot.col_fields = pivot
        .col_fields
        .iter()
        .filter_map(|&c| map_rel(c))
        .collect();
    pivot.filter_fields = pivot
        .filter_fields
        .iter()
        .filter_map(|&c| map_rel(c))
        .collect();
    pivot.value_fields = pivot
        .value_fields
        .iter()
        .filter_map(|vf| {
            Some(PivotValueField {
                col: map_rel(vf.col)?,
                ..vf.clone()
            })
        })
        .collect();
    pivot.filters = pivot
        .filters
        .iter()
        .filter_map(|f| {
            Some(PivotFilterCriteria {
                col: map_rel(f.col)?,
                ..f.clone()
            })
        })
        .collect();
    pivot.slicers = pivot
        .slicers
        .iter()
        .filter_map(|s| {
            Some(PivotSlicer {
                col: map_rel(s.col)?,
                ..s.clone()
            })
        })
        .collect();
}

pub(crate) fn shift_pivots(
    pivots: &[SheetPivotTable],
    sheet: &str,
    edit: &AxisEdit,
) -> Vec<SheetPivotTable> {
    pivots
        .iter()
        .filter_map(|p| {
            let mut next = p.clone();
            let moved_loc = shift_boxes(&[next.location], edit, false);
            next.location = *moved_loc.first()?;
            let same_sheet =
                next.source_sheet.is_empty() || next.source_sheet.eq_ignore_ascii_case(sheet);
            if same_sheet
                && !next.source_range.trim().is_empty()
                && !next.source_range.contains('!')
            {
                if let Some(old_box) = CellBox::parse(&next.source_range) {
                    let moved_src = shift_boxes(&[old_box], edit, false);
                    let new_box = *moved_src.first()?;
                    next.source_range = new_box.to_a1();
                    if edit.axis == Axis::Col {
                        remap_source_columns(&mut next, old_box, new_box, edit);
                        if next.row_fields.is_empty() && next.value_fields.is_empty() {
                            return None;
                        }
                    }
                }
            }
            Some(next)
        })
        .collect()
}
