//! Bidirectional OOXML SpreadsheetML pivot table & pivot cache codec (`ECMA-376 Part 1 §18.10`)
//! with XML validation, deduplicated shared caches, and fail-closed resource budgets (`PD-255`).

use std::collections::{HashMap, HashSet};
use std::fmt::Write;
use std::sync::Arc;

use crate::sheet_names::fold_name;
use crate::sheet_styling::sheet_chart::{parse_sheet_and_box, SheetCellIndex};
use crate::sheet_styling::sheet_pivot::{
    resolve_pivot_source, validate_workbook_pivots, CacheCell, PivotAggKind, PivotFilterCriteria,
    PivotLayout, PivotSlicer, PivotTableOptions, PivotValueField, SharedItemsCol, SheetPivotTable,
    MAX_PIVOTS_PER_SHEET, MAX_PIVOT_AXIS_FIELDS, MAX_PIVOT_COLLAPSED, MAX_PIVOT_FIELD_NAMES_BYTES,
    MAX_PIVOT_FILTERS, MAX_PIVOT_FILTER_VALUES, MAX_PIVOT_ITEM_CACHE, MAX_PIVOT_SLICERS,
    MAX_PIVOT_TEXT_BYTES, MAX_PIVOT_VALUE_FIELDS, MAX_WORKBOOK_PIVOTS,
    MAX_WORKBOOK_PIVOT_FIELD_NAMES_BYTES,
};
use crate::sheet_styling::xlsx_parts::resolve_zip_target;
use crate::sheet_styling::xlsx_slicers::{MAX_SLICER_DIM_PX, MAX_SLICER_POS_PX, MIN_SLICER_DIM_PX};
use crate::sheet_styling::SheetStyling;
use crate::xml_stream::{unescape_cow, Attrs, XmlEvent, XmlReader};
use crate::{CellBox, ConsorsOfficeError, OdsUnpacked, OoxmlCodec, XlsxFormulaCache, XmlSanitizer};

const PIVOT_CACHE_DEF_REL: &str =
    "http://schemas.openxmlformats.org/officeDocument/2006/relationships/pivotCacheDefinition";
const PIVOT_CACHE_REC_REL: &str =
    "http://schemas.openxmlformats.org/officeDocument/2006/relationships/pivotCacheRecords";
const PIVOT_TABLE_REL: &str =
    "http://schemas.openxmlformats.org/officeDocument/2006/relationships/pivotTable";

// eo:options 속성에 여러 줄 대체 텍스트를 넣어도 다시 읽을 때 줄바꿈이 남도록 개행을 숫자 문자 참조로 쓴다.
fn escape_eo_attr(text: &str) -> String {
    let normalized = text.replace("\r\n", "\n").replace('\r', "\n");
    XmlSanitizer::escape(&normalized).replace('\n', "&#10;")
}
const PIVOT_CACHE_DEF_CT: &str =
    "application/vnd.openxmlformats-officedocument.spreadsheetml.pivotCacheDefinition+xml";
const PIVOT_CACHE_REC_CT: &str =
    "application/vnd.openxmlformats-officedocument.spreadsheetml.pivotCacheRecords+xml";
const PIVOT_TABLE_CT: &str =
    "application/vnd.openxmlformats-officedocument.spreadsheetml.pivotTable+xml";
const EO_PIVOT_EXT_URI: &str = "{E0511CE5-2420-4E05-9A11-511CE5000255}";
const EO_PIVOT_NS: &str = "urn:consorsoffice:spreadsheet:pivots:1.0";
const SPREADSHEET_NS: &str = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const REL_NS: &str = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const PKG_RELS_NS: &str = "http://schemas.openxmlformats.org/package/2006/relationships";
const MAX_CACHE_RECORDS: usize = 100_000;
const MAX_PIVOT_XML_EVENTS: usize = 262_144;

#[inline]
fn local_name(name: &str) -> &str {
    name.rsplit(':').next().unwrap_or(name)
}

#[derive(Clone, PartialEq, Eq, Hash)]
struct CacheSourceKey {
    sheet: String,
    range: String,
    table: Option<String>,
}

/// Emits `xl/pivotCache/*`, `xl/pivotTables/*`, workbook `<pivotCaches>`, relationships, and content types.
pub(crate) struct PivotWriter {
    pub(crate) parts: Vec<(String, Vec<u8>)>,
    pub(crate) content_types: String,
    pub(crate) wb_rels: String,
    pub(crate) wb_pivot_caches: String,
    pub(crate) sheet_rels: Vec<String>,
}

impl PivotWriter {
    pub(crate) fn build(
        sheets: &[OdsUnpacked],
        caches: &[XlsxFormulaCache],
        stylings: &[SheetStyling],
    ) -> Result<Self, ConsorsOfficeError> {
        validate_workbook_pivots(stylings)?;
        let mut sheet_rels = vec![String::new(); sheets.len()];
        if stylings.iter().all(|st| st.pivots.is_empty()) {
            return Ok(Self {
                parts: Vec::new(),
                content_types: String::new(),
                wb_rels: String::new(),
                wb_pivot_caches: String::new(),
                sheet_rels,
            });
        }
        let cell_index = SheetCellIndex::build(sheets);
        let max_rows_by_sheet: Vec<u32> = sheets
            .iter()
            .map(|(_, cells)| cells.iter().map(|&(r, _, _)| r).max().unwrap_or(0))
            .collect();
        let (mut parts, mut content_types, mut wb_rels, mut wb_caches_inner) =
            (Vec::new(), String::new(), String::new(), String::new());
        let mut cache_ids: HashMap<CacheSourceKey, (u32, Arc<Vec<String>>)> = HashMap::new();
        let mut cache_opts: HashMap<CacheSourceKey, (bool, bool)> = HashMap::new();
        for (s_idx, (sheet_name, _)) in sheets.iter().enumerate() {
            let Some(st) = stylings.get(s_idx) else {
                continue;
            };
            for pivot in &st.pivots {
                let (src_sheet, src_box) =
                    resolve_pivot_source(pivot, sheet_name, sheets, stylings);
                let key = CacheSourceKey {
                    sheet: fold_name(&src_sheet),
                    range: src_box.to_a1(),
                    table: pivot.source_table.as_deref().map(fold_name),
                };
                let entry = cache_opts.entry(key).or_insert((false, false));
                entry.0 |= pivot.options.save_source_data;
                entry.1 |= pivot.options.refresh_on_open;
            }
        }
        let (mut next_cid, mut next_pid) = (1u32, 1usize);

        for (s_idx, (sheet_name, _)) in sheets.iter().enumerate() {
            let Some(st) = stylings.get(s_idx) else {
                continue;
            };
            for pivot in &st.pivots {
                let (src_sheet, src_box) =
                    resolve_pivot_source(pivot, sheet_name, sheets, stylings);
                let key = CacheSourceKey {
                    sheet: fold_name(&src_sheet),
                    range: src_box.to_a1(),
                    table: pivot.source_table.as_deref().map(fold_name),
                };
                let (cid, field_names) = if let Some((c, n)) = cache_ids.get(&key) {
                    (*c, Arc::clone(n))
                } else {
                    let cid = next_cid;
                    next_cid += 1;
                    let (save_data, refresh_on_open) =
                        cache_opts.get(&key).copied().unwrap_or((true, true));
                    let names = Arc::new(emit_cache_parts(
                        cid,
                        &src_sheet,
                        src_box,
                        pivot,
                        save_data,
                        refresh_on_open,
                        &cell_index,
                        caches,
                        sheets,
                        &max_rows_by_sheet,
                        &mut parts,
                        &mut content_types,
                    )?);
                    let _ = write!(
                        wb_rels,
                        "<Relationship Id=\"rIdPC{cid}\" Type=\"{PIVOT_CACHE_DEF_REL}\" \
                         Target=\"pivotCache/pivotCacheDefinition{cid}.xml\"/>"
                    );
                    let _ = write!(
                        wb_caches_inner,
                        "<pivotCache cacheId=\"{cid}\" r:id=\"rIdPC{cid}\"/>"
                    );
                    cache_ids.insert(key, (cid, Arc::clone(&names)));
                    (cid, names)
                };

                let p_num = next_pid;
                next_pid += 1;
                let pt_xml = emit_pivot_table_xml(pivot, cid, &field_names);
                XmlSanitizer::validate_safe_xml(&pt_xml)?;
                let pt_rels = format!(
                    "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\
                     <Relationships xmlns=\"{PKG_RELS_NS}\">\
                     <Relationship Id=\"rId1\" Type=\"{PIVOT_CACHE_DEF_REL}\" \
                     Target=\"../pivotCache/pivotCacheDefinition{cid}.xml\"/></Relationships>"
                );
                XmlSanitizer::validate_safe_xml(&pt_rels)?;
                parts.push((
                    format!("xl/pivotTables/pivotTable{p_num}.xml"),
                    pt_xml.into_bytes(),
                ));
                parts.push((
                    format!("xl/pivotTables/_rels/pivotTable{p_num}.xml.rels"),
                    pt_rels.into_bytes(),
                ));
                let _ = write!(
                    content_types,
                    "<Override PartName=\"/xl/pivotTables/pivotTable{p_num}.xml\" ContentType=\"{PIVOT_TABLE_CT}\"/>"
                );
                let _ = write!(
                    sheet_rels[s_idx],
                    "<Relationship Id=\"rIdPT{p_num}\" Type=\"{PIVOT_TABLE_REL}\" \
                     Target=\"../pivotTables/pivotTable{p_num}.xml\"/>"
                );
            }
        }
        let wb_pivot_caches = if wb_caches_inner.is_empty() {
            String::new()
        } else {
            format!("<pivotCaches>{wb_caches_inner}</pivotCaches>")
        };
        Ok(Self {
            parts,
            content_types,
            wb_rels,
            wb_pivot_caches,
            sheet_rels,
        })
    }
}

#[expect(
    clippy::too_many_arguments,
    reason = "XLSX pivot writer takes cache and parts explicitly"
)]
fn emit_cache_parts(
    cid: u32,
    src_sheet: &str,
    src_box: CellBox,
    pivot: &SheetPivotTable,
    save_source_data: bool,
    refresh_on_open: bool,
    cell_index: &SheetCellIndex<'_>,
    caches: &[XlsxFormulaCache],
    sheets: &[OdsUnpacked],
    max_rows_by_sheet: &[u32],
    parts: &mut Vec<(String, Vec<u8>)>,
    content_types: &mut String,
) -> Result<Vec<String>, ConsorsOfficeError> {
    let col_count = (src_box.col1 - src_box.col0 + 1) as usize;
    let field_names: Vec<String> = (0..col_count)
        .map(|c_off| {
            let header = pivot
                .has_header
                .then(|| {
                    cell_index
                        .cell_display_text(
                            src_sheet,
                            src_box.row0,
                            src_box.col0 + c_off as u32,
                            caches,
                        )
                        .filter(|s| !s.trim().is_empty())
                })
                .flatten();
            pivot
                .field_names
                .get(c_off)
                .filter(|s| !s.trim().is_empty())
                .cloned()
                .or(header)
                .unwrap_or_else(|| format!("Column{}", c_off + 1))
        })
        .collect();

    let data_row0 = src_box.row0 + u32::from(pivot.has_header);
    let sheet_max_r = sheets
        .iter()
        .position(|(n, _)| n.eq_ignore_ascii_case(src_sheet))
        .map_or(src_box.row1, |i| max_rows_by_sheet[i]);
    let data_row1 = src_box.row1.min(sheet_max_r);

    let mut cols: Vec<SharedItemsCol> = (0..col_count).map(|_| SharedItemsCol::new()).collect();
    let mut records_xml = String::with_capacity(1024);
    let mut record_count = 0usize;
    if save_source_data && data_row0 <= data_row1 {
        for r in data_row0..=data_row1 {
            if record_count >= MAX_CACHE_RECORDS {
                break;
            }
            record_count += 1;
            records_xml.push_str("<r>");
            for (c_off, shared) in cols.iter_mut().enumerate() {
                let txt = cell_index
                    .cell_display_text(src_sheet, r, src_box.col0 + c_off as u32, caches)
                    .unwrap_or_default();
                let cell = CacheCell::from_owned(txt);
                match shared.push_cell(cell) {
                    Ok(idx) => {
                        let _ = write!(records_xml, "<x v=\"{idx}\"/>");
                    }
                    Err(cell) => cell.write_xml(&mut records_xml),
                }
            }
            records_xml.push_str("</r>");
        }
    }

    let full_records_xml = format!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\
         <pivotCacheRecords xmlns=\"{SPREADSHEET_NS}\" xmlns:r=\"{REL_NS}\" count=\"{record_count}\">\
         {records_xml}</pivotCacheRecords>"
    );
    XmlSanitizer::validate_safe_xml(&full_records_xml)?;

    let mut def_xml = String::with_capacity(1024 + col_count * 128);
    let records_rel = if save_source_data {
        " r:id=\"rIdPCR1\""
    } else {
        ""
    };
    let refresh_flag = u8::from(refresh_on_open);
    let save_flag = u8::from(save_source_data);
    let _ = write!(
        def_xml,
        "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\
         <pivotCacheDefinition xmlns=\"{SPREADSHEET_NS}\" xmlns:r=\"{REL_NS}\"{records_rel} \
         refreshOnLoad=\"{refresh_flag}\" saveData=\"{save_flag}\" createdVersion=\"3\" refreshedVersion=\"3\" \
         minRefreshableVersion=\"3\" recordCount=\"{record_count}\">\
         <cacheSource type=\"worksheet\"><worksheetSource ref=\"{}\" sheet=\"{}\"/></cacheSource>\
         <cacheFields count=\"{col_count}\">",
        XmlSanitizer::escape(&src_box.to_a1()),
        XmlSanitizer::escape(src_sheet),
    );
    for (fname, shared) in field_names.iter().zip(&cols) {
        shared.write_cache_field_xml(fname, &mut def_xml);
    }
    def_xml.push_str("</cacheFields></pivotCacheDefinition>");
    XmlSanitizer::validate_safe_xml(&def_xml)?;

    let cache_rels = format!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\
         <Relationships xmlns=\"{PKG_RELS_NS}\">\
         <Relationship Id=\"rIdPCR1\" Type=\"{PIVOT_CACHE_REC_REL}\" Target=\"pivotCacheRecords{cid}.xml\"/>\
         </Relationships>"
    );
    XmlSanitizer::validate_safe_xml(&cache_rels)?;
    parts.push((
        format!("xl/pivotCache/pivotCacheDefinition{cid}.xml"),
        def_xml.into_bytes(),
    ));
    if save_source_data {
        parts.push((
            format!("xl/pivotCache/_rels/pivotCacheDefinition{cid}.xml.rels"),
            cache_rels.into_bytes(),
        ));
        parts.push((
            format!("xl/pivotCache/pivotCacheRecords{cid}.xml"),
            full_records_xml.into_bytes(),
        ));
        let _ = write!(
            content_types,
            "<Override PartName=\"/xl/pivotCache/pivotCacheDefinition{cid}.xml\" ContentType=\"{PIVOT_CACHE_DEF_CT}\"/>\
             <Override PartName=\"/xl/pivotCache/pivotCacheRecords{cid}.xml\" ContentType=\"{PIVOT_CACHE_REC_CT}\"/>"
        );
    } else {
        let _ = write!(
            content_types,
            "<Override PartName=\"/xl/pivotCache/pivotCacheDefinition{cid}.xml\" ContentType=\"{PIVOT_CACHE_DEF_CT}\"/>"
        );
    }
    Ok(field_names)
}

fn push_axis_fields(xml: &mut String, tag: &str, fields: &[u32]) {
    if fields.is_empty() {
        return;
    }
    let _ = write!(xml, "<{tag} count=\"{}\">", fields.len());
    for &col in fields {
        let _ = write!(xml, "<field x=\"{col}\"/>");
    }
    let _ = write!(xml, "</{tag}>");
}

fn eo_bool_attr(xml: &mut String, key: &str, value: bool, default: bool) {
    if value != default {
        let _ = write!(xml, " {key}=\"{}\"", u8::from(value));
    }
}

fn eo_u32_attr(xml: &mut String, key: &str, value: u32, default: u32) {
    if value != default {
        let _ = write!(xml, " {key}=\"{value}\"");
    }
}

fn eo_text_attr(xml: &mut String, key: &str, value: &str, default: &str) {
    if value != default {
        let _ = write!(xml, " {key}=\"{}\"", XmlSanitizer::escape(value));
    }
}

fn eo_alt_attr(xml: &mut String, key: &str, value: &str, default: &str) {
    if value != default {
        let _ = write!(xml, " {key}=\"{}\"", escape_eo_attr(value));
    }
}

fn push_eo_options_attrs(xml: &mut String, o: &PivotTableOptions) {
    let d = PivotTableOptions::default();
    eo_bool_attr(xml, "mergeLabels", o.merge_labels, d.merge_labels);
    eo_u32_attr(xml, "indent", o.indent, d.indent);
    eo_text_attr(
        xml,
        "filterAreaDisplay",
        &o.filter_area_display,
        &d.filter_area_display,
    );
    eo_u32_attr(
        xml,
        "filterFieldsPerColumn",
        o.filter_fields_per_column,
        d.filter_fields_per_column,
    );
    eo_bool_attr(
        xml,
        "showErrorValue",
        o.show_error_value,
        d.show_error_value,
    );
    eo_text_attr(xml, "errorValue", &o.error_value, &d.error_value);
    eo_bool_attr(
        xml,
        "showBlankCells",
        o.show_blank_cells,
        d.show_blank_cells,
    );
    eo_text_attr(
        xml,
        "blankCellValue",
        &o.blank_cell_value,
        &d.blank_cell_value,
    );
    eo_bool_attr(
        xml,
        "autoFitColumns",
        o.auto_fit_columns,
        d.auto_fit_columns,
    );
    eo_bool_attr(
        xml,
        "preserveFormatting",
        o.preserve_formatting,
        d.preserve_formatting,
    );
    eo_bool_attr(
        xml,
        "showRowGrandTotals",
        o.show_row_grand_totals,
        d.show_row_grand_totals,
    );
    eo_bool_attr(
        xml,
        "showColumnGrandTotals",
        o.show_column_grand_totals,
        d.show_column_grand_totals,
    );
    eo_bool_attr(
        xml,
        "filterPageItemsSubtotals",
        o.filter_page_items_subtotals,
        d.filter_page_items_subtotals,
    );
    eo_bool_attr(
        xml,
        "allowMultipleFilters",
        o.allow_multiple_filters,
        d.allow_multiple_filters,
    );
    eo_bool_attr(
        xml,
        "useCustomLists",
        o.use_custom_lists,
        d.use_custom_lists,
    );
    eo_bool_attr(
        xml,
        "showExpandCollapse",
        o.show_expand_collapse,
        d.show_expand_collapse,
    );
    eo_bool_attr(
        xml,
        "showContextualTooltips",
        o.show_contextual_tooltips,
        d.show_contextual_tooltips,
    );
    eo_bool_attr(
        xml,
        "showPropertiesInTooltips",
        o.show_properties_in_tooltips,
        d.show_properties_in_tooltips,
    );
    eo_bool_attr(
        xml,
        "showFieldCaptions",
        o.show_field_captions,
        d.show_field_captions,
    );
    eo_bool_attr(xml, "classicLayout", o.classic_layout, d.classic_layout);
    eo_bool_attr(
        xml,
        "showItemsNoDataRows",
        o.show_items_no_data_rows,
        d.show_items_no_data_rows,
    );
    eo_bool_attr(
        xml,
        "showItemsNoDataColumns",
        o.show_items_no_data_columns,
        d.show_items_no_data_columns,
    );
    eo_bool_attr(
        xml,
        "showLabelsNoField",
        o.show_labels_no_field,
        d.show_labels_no_field,
    );
    eo_text_attr(xml, "fieldListSort", &o.field_list_sort, &d.field_list_sort);
    eo_bool_attr(
        xml,
        "printExpandCollapse",
        o.print_expand_collapse,
        d.print_expand_collapse,
    );
    eo_bool_attr(
        xml,
        "printRepeatRowLabels",
        o.print_repeat_row_labels,
        d.print_repeat_row_labels,
    );
    eo_bool_attr(xml, "printTitles", o.print_titles, d.print_titles);
    eo_bool_attr(
        xml,
        "saveSourceData",
        o.save_source_data,
        d.save_source_data,
    );
    eo_bool_attr(
        xml,
        "enableShowDetails",
        o.enable_show_details,
        d.enable_show_details,
    );
    eo_bool_attr(xml, "refreshOnOpen", o.refresh_on_open, d.refresh_on_open);
    eo_bool_attr(
        xml,
        "retainDeletedItems",
        o.retain_deleted_items,
        d.retain_deleted_items,
    );
    eo_text_attr(xml, "itemsToRetain", &o.items_to_retain, &d.items_to_retain);
    eo_bool_attr(
        xml,
        "enableEditInValueArea",
        o.enable_edit_in_value_area,
        d.enable_edit_in_value_area,
    );
    eo_alt_attr(xml, "altTitle", &o.alt_title, &d.alt_title);
    eo_alt_attr(
        xml,
        "altDescription",
        &o.alt_description,
        &d.alt_description,
    );
}

// Native `CT_PivotTableDefinition` attributes that mirror per-pivot options. Options without a
// direct native attribute (autoFitColumns, showLabelsNoField, retained items, value-area editing,
// alt text) stay in `eo:options` only; `eo:options` also keeps the exact model round trip.
fn push_native_options_attrs(xml: &mut String, o: &PivotTableOptions) {
    let d = PivotTableOptions::default();
    eo_bool_attr(xml, "gridDropZones", o.classic_layout, d.classic_layout);
    eo_bool_attr(xml, "mergeItem", o.merge_labels, d.merge_labels);
    eo_u32_attr(xml, "indent", o.indent, d.indent);
    eo_bool_attr(
        xml,
        "pageOverThenDown",
        o.filter_area_display == "columnFirst",
        false,
    );
    eo_u32_attr(
        xml,
        "pageWrap",
        o.filter_fields_per_column,
        d.filter_fields_per_column,
    );
    eo_bool_attr(xml, "showError", o.show_error_value, d.show_error_value);
    if o.error_value != d.error_value {
        let _ = write!(
            xml,
            " errorCaption=\"{}\"",
            XmlSanitizer::escape(&o.error_value)
        );
    }
    eo_bool_attr(xml, "showMissing", o.show_blank_cells, d.show_blank_cells);
    if o.blank_cell_value != d.blank_cell_value {
        let _ = write!(
            xml,
            " missingCaption=\"{}\"",
            XmlSanitizer::escape(&o.blank_cell_value)
        );
    }
    eo_bool_attr(
        xml,
        "preserveFormatting",
        o.preserve_formatting,
        d.preserve_formatting,
    );
    eo_bool_attr(
        xml,
        "rowGrandTotals",
        o.show_row_grand_totals,
        d.show_row_grand_totals,
    );
    eo_bool_attr(
        xml,
        "colGrandTotals",
        o.show_column_grand_totals,
        d.show_column_grand_totals,
    );
    eo_bool_attr(
        xml,
        "subtotalHiddenItems",
        o.filter_page_items_subtotals,
        d.filter_page_items_subtotals,
    );
    eo_bool_attr(
        xml,
        "multipleFieldFilters",
        o.allow_multiple_filters,
        d.allow_multiple_filters,
    );
    eo_bool_attr(
        xml,
        "customListSort",
        o.use_custom_lists,
        d.use_custom_lists,
    );
    eo_bool_attr(
        xml,
        "showDrill",
        o.show_expand_collapse,
        d.show_expand_collapse,
    );
    eo_bool_attr(
        xml,
        "showDataTips",
        o.show_contextual_tooltips,
        d.show_contextual_tooltips,
    );
    eo_bool_attr(
        xml,
        "showMemberPropertyTips",
        o.show_properties_in_tooltips,
        d.show_properties_in_tooltips,
    );
    eo_bool_attr(
        xml,
        "showHeaders",
        o.show_field_captions,
        d.show_field_captions,
    );
    eo_bool_attr(
        xml,
        "printDrill",
        o.print_expand_collapse,
        d.print_expand_collapse,
    );
    eo_bool_attr(
        xml,
        "fieldListSortAscending",
        o.field_list_sort != "dataSource",
        true,
    );
    eo_bool_attr(
        xml,
        "enableDrill",
        o.enable_show_details,
        d.enable_show_details,
    );
    eo_bool_attr(
        xml,
        "fieldPrintTitles",
        o.print_repeat_row_labels,
        d.print_repeat_row_labels,
    );
    eo_bool_attr(xml, "itemPrintTitles", o.print_titles, d.print_titles);
    eo_bool_attr(
        xml,
        "editData",
        o.enable_edit_in_value_area,
        d.enable_edit_in_value_area,
    );
}

fn emit_pivot_table_xml(
    pivot: &SheetPivotTable,
    cache_id: u32,
    resolved_names: &[String],
) -> String {
    let f_count = resolved_names.len().max(pivot.field_names.len()).max(1);
    let mut xml = String::with_capacity(2048);
    let _ = write!(
        xml,
        "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\
         <pivotTableDefinition xmlns=\"{SPREADSHEET_NS}\" name=\"{}\" cacheId=\"{cache_id}\" \
         dataCaption=\"값\" updatedVersion=\"3\" minRefreshableVersion=\"3\" createdVersion=\"3\" \
         useAutoFormatting=\"1\" applyNumberFormats=\"0\" applyWidthHeightFormats=\"1\" \
         outline=\"0\" compact=\"0\" compactData=\"0\"",
        XmlSanitizer::escape(&pivot.name),
    );
    push_native_options_attrs(&mut xml, &pivot.options);
    let _ = write!(
        xml,
        "><location ref=\"{}\" firstHeaderRow=\"1\" firstDataRow=\"{}\" firstDataCol=\"{}\"/>\
         <pivotFields count=\"{f_count}\">",
        pivot.location.to_a1(),
        1 + pivot.col_fields.len(),
        pivot.row_fields.len().max(1),
    );
    for idx in 0..f_count {
        let col = idx as u32;
        let axis = if pivot.row_fields.contains(&col) {
            Some("axisRow")
        } else if pivot.col_fields.contains(&col) {
            Some("axisCol")
        } else if pivot.filter_fields.contains(&col) {
            Some("axisPage")
        } else {
            None
        };
        xml.push_str("<pivotField");
        if let Some(ax) = axis {
            let _ = write!(xml, " axis=\"{ax}\"");
        }
        if pivot.value_fields.iter().any(|v| v.col == col) {
            xml.push_str(" dataField=\"1\"");
        }
        let show_all = u8::from(match axis {
            Some("axisRow") => pivot.options.show_items_no_data_rows,
            Some("axisCol") => pivot.options.show_items_no_data_columns,
            _ => false,
        });
        if axis.is_some() {
            let _ = write!(
                xml,
                " showAll=\"{show_all}\"><items count=\"1\"><item t=\"default\"/></items></pivotField>"
            );
        } else {
            let _ = write!(xml, " showAll=\"{show_all}\"/>");
        }
    }
    xml.push_str("</pivotFields>");
    push_axis_fields(&mut xml, "rowFields", &pivot.row_fields);
    push_axis_fields(&mut xml, "colFields", &pivot.col_fields);
    if !pivot.filter_fields.is_empty() {
        let _ = write!(xml, "<pageFields count=\"{}\">", pivot.filter_fields.len());
        for &col in &pivot.filter_fields {
            let _ = write!(xml, "<pageField fld=\"{col}\" hier=\"-1\"/>");
        }
        xml.push_str("</pageFields>");
    }
    if !pivot.value_fields.is_empty() {
        let _ = write!(xml, "<dataFields count=\"{}\">", pivot.value_fields.len());
        for vf in &pivot.value_fields {
            let fallback;
            let name: &str = if !vf.name.trim().is_empty() {
                &vf.name
            } else if let Some(found) = resolved_names.get(vf.col as usize) {
                found.as_str()
            } else {
                fallback = format!("Value{}", vf.col + 1);
                &fallback
            };
            let _ = write!(
                xml,
                "<dataField name=\"{}\" fld=\"{}\" subtotal=\"{}\" baseField=\"0\" baseItem=\"0\"/>",
                XmlSanitizer::escape(name),
                vf.col,
                vf.agg.ooxml_subtotal(),
            );
        }
        xml.push_str("</dataFields>");
    }
    xml.push_str(
        "<pivotTableStyleInfo name=\"PivotStyleLight16\" showRowHeaders=\"1\" showColHeaders=\"1\" \
         showRowStripes=\"0\" showColStripes=\"0\" showLastColumn=\"1\"/>",
    );

    let layout_non_default = pivot.layout != PivotLayout::default();
    let options_non_default = pivot.options != PivotTableOptions::default();
    if pivot.source_table.is_some()
        || !pivot.has_header
        || !pivot.filters.is_empty()
        || !pivot.slicers.is_empty()
        || !pivot.item_cache.is_empty()
        || !pivot.collapsed.is_empty()
        || layout_non_default
        || options_non_default
    {
        let _ = write!(
            xml,
            "<extLst><ext uri=\"{EO_PIVOT_EXT_URI}\" xmlns:eo=\"{EO_PIVOT_NS}\"><eo:pivot hasHeader=\"{}\"",
            u8::from(pivot.has_header)
        );
        if let Some(tbl) = pivot.source_table.as_deref() {
            let _ = write!(xml, " sourceTable=\"{}\"", XmlSanitizer::escape(tbl));
        }
        xml.push('>');
        for f in &pivot.filters {
            let _ = write!(
                xml,
                "<eo:filter col=\"{}\" blank=\"{}\">",
                f.col,
                u8::from(f.blank)
            );
            for v in &f.values {
                let _ = write!(xml, "<eo:val>{}</eo:val>", XmlSanitizer::escape(v));
            }
            xml.push_str("</eo:filter>");
        }
        for s in &pivot.slicers {
            let _ = write!(
                xml,
                "<eo:slicer col=\"{}\" caption=\"{}\" left=\"{}\" top=\"{}\" width=\"{}\" height=\"{}\" multi=\"{}\"/>",
                s.col,
                XmlSanitizer::escape(&s.caption),
                s.left,
                s.top,
                s.width,
                s.height,
                u8::from(s.multi_select),
            );
        }
        if layout_non_default {
            let _ = write!(
                xml,
                "<eo:layout subtotals=\"{}\" includeFiltered=\"{}\" grandTotals=\"{}\" reportLayout=\"{}\" repeatLabels=\"{}\" blankRows=\"{}\"/>",
                pivot.layout.subtotals,
                u8::from(pivot.layout.include_filtered),
                pivot.layout.grand_totals,
                pivot.layout.report_layout,
                u8::from(pivot.layout.repeat_labels),
                u8::from(pivot.layout.blank_rows),
            );
        }
        if options_non_default {
            xml.push_str("<eo:options");
            push_eo_options_attrs(&mut xml, &pivot.options);
            let snapshot = encode_native_snapshot(
                &pivot.options,
                !pivot.row_fields.is_empty(),
                !pivot.col_fields.is_empty(),
            );
            let _ = write!(xml, " nativeSnapshot=\"{}\"", escape_eo_attr(&snapshot));
            xml.push_str("/>");
        }
        if !pivot.item_cache.is_empty() {
            xml.push_str("<eo:itemCache>");
            for tuple in &pivot.item_cache {
                xml.push_str("<eo:tuple>");
                for field in tuple {
                    let _ = write!(xml, "<eo:val>{}</eo:val>", XmlSanitizer::escape(field));
                }
                xml.push_str("</eo:tuple>");
            }
            xml.push_str("</eo:itemCache>");
        }
        if !pivot.collapsed.is_empty() {
            xml.push_str("<eo:collapsed>");
            for key in &pivot.collapsed {
                let _ = write!(
                    xml,
                    "<eo:collapse>{}</eo:collapse>",
                    XmlSanitizer::escape(key)
                );
            }
            xml.push_str("</eo:collapsed>");
        }
        xml.push_str("</eo:pivot></ext></extLst>");
    }
    xml.push_str("</pivotTableDefinition>");
    xml
}

#[derive(Clone, Default)]
struct ParsedCacheDef {
    source_sheet: String,
    source_range: String,
    source_table: Option<String>,
    field_names: Vec<String>,
}

fn budget_err(msg: impl Into<String>) -> ConsorsOfficeError {
    ConsorsOfficeError::ResourceBudgetExceeded(msg.into())
}

#[inline]
fn check_limit(within: bool, msg: &str) -> Result<(), ConsorsOfficeError> {
    if within {
        Ok(())
    } else {
        Err(budget_err(msg))
    }
}

fn rels_of_part(
    entries: &HashMap<&str, &[u8]>,
    part_path: &str,
    wanted_type: &str,
) -> Vec<(String, String)> {
    let Some(xml) = crate::sheet_styling::xlsx_parts::rels_xml_for_part(entries, part_path) else {
        return Vec::new();
    };
    let mut reader = XmlReader::with_budget(xml, MAX_PIVOT_XML_EVENTS);
    let mut out = Vec::new();
    while let Ok(Some(ev)) = reader.next_event() {
        let XmlEvent::Start { name, attrs } = ev else {
            continue;
        };
        if local_name(name) != "Relationship" {
            continue;
        }
        let (mut ty_ok, mut id, mut target) = (false, None, None);
        for (k, v) in attrs.iter_raw() {
            match k {
                "Type" => ty_ok = v == wanted_type,
                "Id" => id = Some(unescape_cow(v)),
                "Target" => target = Some(unescape_cow(v)),
                _ => {}
            }
        }
        if ty_ok {
            if let (Some(id), Some(target)) = (id, target) {
                out.push((id.into_owned(), target.into_owned()));
            }
        }
    }
    out
}

fn parse_workbook_pivot_caches(
    wb_xml: &str,
    entries: &HashMap<&str, &[u8]>,
) -> HashMap<u32, String> {
    let wb_rels: HashMap<String, String> =
        rels_of_part(entries, "xl/workbook.xml", PIVOT_CACHE_DEF_REL)
            .into_iter()
            .collect();
    let mut out = HashMap::new();
    let mut reader = XmlReader::with_budget(wb_xml, MAX_PIVOT_XML_EVENTS);
    while let Ok(Some(ev)) = reader.next_event() {
        let XmlEvent::Start { name, attrs } = ev else {
            continue;
        };
        if local_name(name) != "pivotCache" {
            continue;
        }
        let cid = attrs
            .get("cacheId")
            .and_then(|s| s.trim().parse::<u32>().ok())
            .filter(|&c| c > 0);
        let rid = attrs.get("r:id").or_else(|| attrs.get("id"));
        if let (Some(cid), Some(rid)) = (cid, rid) {
            if let Some(path) = wb_rels
                .get(rid.as_ref())
                .and_then(|t| resolve_zip_target("xl", t))
            {
                out.insert(cid, path);
            }
        }
    }
    out
}

fn parse_cache_definition(xml: &str) -> Result<Option<ParsedCacheDef>, ConsorsOfficeError> {
    let mut reader = XmlReader::with_budget(xml, MAX_PIVOT_XML_EVENTS);
    let mut def = ParsedCacheDef::default();
    let mut saw_root = false;
    let mut field_name_bytes = 0usize;
    while let Some(ev) = match reader.next_event() {
        Ok(e) => e,
        Err(e @ ConsorsOfficeError::ResourceBudgetExceeded(_)) => return Err(e),
        Err(_) => return Ok(None),
    } {
        let XmlEvent::Start { name, attrs } = ev else {
            continue;
        };
        match local_name(name) {
            "pivotCacheDefinition" => saw_root = true,
            "worksheetSource" => {
                if let Some(sh) = attrs.get("sheet") {
                    check_limit(
                        sh.len() <= MAX_PIVOT_TEXT_BYTES,
                        "피벗 캐시 시트 이름이 길이 상한을 초과했습니다.",
                    )?;
                    def.source_sheet = sh.into_owned();
                }
                if let Some(rf) = attrs.get("ref") {
                    check_limit(
                        rf.len() <= MAX_PIVOT_TEXT_BYTES,
                        "피벗 캐시 범위 문자열이 길이 상한을 초과했습니다.",
                    )?;
                    if let Some((_, b)) = parse_sheet_and_box(&def.source_sheet, &rf) {
                        def.source_range = b.to_a1();
                    }
                }
                if let Some(tbl) = attrs.get("name").filter(|s| !s.trim().is_empty()) {
                    check_limit(
                        tbl.len() <= MAX_PIVOT_TEXT_BYTES,
                        "피벗 캐시 표 이름이 길이 상한을 초과했습니다.",
                    )?;
                    def.source_table = Some(tbl.into_owned());
                }
            }
            "cacheField" => {
                check_limit(
                    def.field_names.len() < OoxmlCodec::MAX_XLSX_COLS as usize,
                    "피벗 캐시 필드 수가 최대 열 수를 초과했습니다.",
                )?;
                if let Some(fname) = attrs.get("name") {
                    check_limit(
                        fname.len() <= MAX_PIVOT_TEXT_BYTES,
                        "피벗 캐시 필드 이름이 길이 상한을 초과했습니다.",
                    )?;
                    field_name_bytes += fname.len();
                    check_limit(
                        field_name_bytes <= MAX_PIVOT_FIELD_NAMES_BYTES,
                        "피벗 캐시 필드 이름 총 길이가 상한을 초과했습니다.",
                    )?;
                    def.field_names.push(fname.into_owned());
                }
            }
            _ => {}
        }
    }
    Ok(saw_root.then_some(def))
}

fn parse_eo_layout_attrs(attrs: &Attrs<'_>) -> Option<PivotLayout> {
    let b = |k: &str, d: bool| -> Option<bool> {
        match attrs.get(k).as_deref() {
            Some("1" | "true") => Some(true),
            Some("0" | "false") => Some(false),
            None => Some(d),
            _ => None,
        }
    };
    let t = |k: &str, d: &str| -> String {
        attrs
            .get(k)
            .map_or_else(|| d.to_string(), |s| s.into_owned())
    };
    let d = PivotLayout::default();
    let layout = PivotLayout {
        subtotals: t("subtotals", &d.subtotals),
        include_filtered: b("includeFiltered", d.include_filtered)?,
        grand_totals: t("grandTotals", &d.grand_totals),
        report_layout: t("reportLayout", &d.report_layout),
        repeat_labels: b("repeatLabels", d.repeat_labels)?,
        blank_rows: b("blankRows", d.blank_rows)?,
    };
    layout.valid().then_some(layout)
}

fn parse_eo_options_attrs(attrs: &Attrs<'_>) -> Option<PivotTableOptions> {
    let b = |k: &str, d: bool| -> Option<bool> {
        match attrs.get(k).as_deref() {
            Some("1" | "true") => Some(true),
            Some("0" | "false") => Some(false),
            None => Some(d),
            _ => None,
        }
    };
    let u = |k: &str, d: u32| -> Option<u32> {
        match attrs.get(k) {
            Some(v) => v.trim().parse().ok(),
            None => Some(d),
        }
    };
    let t = |k: &str, d: &str| -> String {
        attrs
            .get(k)
            .map_or_else(|| d.to_string(), |s| s.into_owned())
    };
    let d = PivotTableOptions::default();
    let o = PivotTableOptions {
        merge_labels: b("mergeLabels", d.merge_labels)?,
        indent: u("indent", d.indent)?,
        filter_area_display: t("filterAreaDisplay", &d.filter_area_display),
        filter_fields_per_column: u("filterFieldsPerColumn", d.filter_fields_per_column)?,
        show_error_value: b("showErrorValue", d.show_error_value)?,
        error_value: t("errorValue", &d.error_value),
        show_blank_cells: b("showBlankCells", d.show_blank_cells)?,
        blank_cell_value: t("blankCellValue", &d.blank_cell_value),
        auto_fit_columns: b("autoFitColumns", d.auto_fit_columns)?,
        preserve_formatting: b("preserveFormatting", d.preserve_formatting)?,
        show_row_grand_totals: b("showRowGrandTotals", d.show_row_grand_totals)?,
        show_column_grand_totals: b("showColumnGrandTotals", d.show_column_grand_totals)?,
        filter_page_items_subtotals: b("filterPageItemsSubtotals", d.filter_page_items_subtotals)?,
        allow_multiple_filters: b("allowMultipleFilters", d.allow_multiple_filters)?,
        use_custom_lists: b("useCustomLists", d.use_custom_lists)?,
        show_expand_collapse: b("showExpandCollapse", d.show_expand_collapse)?,
        show_contextual_tooltips: b("showContextualTooltips", d.show_contextual_tooltips)?,
        show_properties_in_tooltips: b("showPropertiesInTooltips", d.show_properties_in_tooltips)?,
        show_field_captions: b("showFieldCaptions", d.show_field_captions)?,
        classic_layout: b("classicLayout", d.classic_layout)?,
        show_items_no_data_rows: b("showItemsNoDataRows", d.show_items_no_data_rows)?,
        show_items_no_data_columns: b("showItemsNoDataColumns", d.show_items_no_data_columns)?,
        show_labels_no_field: b("showLabelsNoField", d.show_labels_no_field)?,
        field_list_sort: t("fieldListSort", &d.field_list_sort),
        print_expand_collapse: b("printExpandCollapse", d.print_expand_collapse)?,
        print_repeat_row_labels: b("printRepeatRowLabels", d.print_repeat_row_labels)?,
        print_titles: b("printTitles", d.print_titles)?,
        save_source_data: b("saveSourceData", d.save_source_data)?,
        enable_show_details: b("enableShowDetails", d.enable_show_details)?,
        refresh_on_open: b("refreshOnOpen", d.refresh_on_open)?,
        retain_deleted_items: b("retainDeletedItems", d.retain_deleted_items)?,
        items_to_retain: t("itemsToRetain", &d.items_to_retain),
        enable_edit_in_value_area: b("enableEditInValueArea", d.enable_edit_in_value_area)?,
        alt_title: t("altTitle", &d.alt_title),
        alt_description: t("altDescription", &d.alt_description),
    };
    o.valid().then_some(o)
}

// Native pivot options: `pivotTableDefinition` and `pivotField` attributes written by spreadsheet
// editors. `pivotField showAll` is applied per row/column axis in `parse_pivot_table_xml`.
fn parse_native_pivot_attrs(attrs: &Attrs<'_>, o: &mut PivotTableOptions) -> Option<()> {
    let b = |k: &str, d: bool| -> Option<bool> {
        match attrs.get(k).as_deref() {
            Some("1" | "true") => Some(true),
            Some("0" | "false") => Some(false),
            None => Some(d),
            _ => None,
        }
    };
    let u = |k: &str, d: u32| -> Option<u32> {
        match attrs.get(k) {
            Some(v) => v.trim().parse().ok(),
            None => Some(d),
        }
    };
    let d = PivotTableOptions::default();
    o.merge_labels = b("mergeItem", d.merge_labels)?;
    o.indent = u("indent", d.indent)?;
    o.filter_area_display = if b("pageOverThenDown", false)? {
        "columnFirst".to_string()
    } else {
        "rowFirst".to_string()
    };
    o.filter_fields_per_column = u("pageWrap", d.filter_fields_per_column)?;
    o.show_error_value = b("showError", d.show_error_value)?;
    if let Some(v) = attrs.get("errorCaption") {
        o.error_value = v.into_owned();
    }
    o.show_blank_cells = b("showMissing", d.show_blank_cells)?;
    if let Some(v) = attrs.get("missingCaption") {
        o.blank_cell_value = v.into_owned();
    }
    o.preserve_formatting = b("preserveFormatting", d.preserve_formatting)?;
    o.show_row_grand_totals = b("rowGrandTotals", d.show_row_grand_totals)?;
    o.show_column_grand_totals = b("colGrandTotals", d.show_column_grand_totals)?;
    o.filter_page_items_subtotals = b("subtotalHiddenItems", d.filter_page_items_subtotals)?;
    o.allow_multiple_filters = b("multipleFieldFilters", d.allow_multiple_filters)?;
    o.use_custom_lists = b("customListSort", d.use_custom_lists)?;
    o.show_expand_collapse = b("showDrill", d.show_expand_collapse)?;
    o.show_contextual_tooltips = b("showDataTips", d.show_contextual_tooltips)?;
    o.show_properties_in_tooltips = b("showMemberPropertyTips", d.show_properties_in_tooltips)?;
    o.show_field_captions = b("showHeaders", d.show_field_captions)?;
    o.classic_layout = b("gridDropZones", d.classic_layout)?;
    o.field_list_sort = if b("fieldListSortAscending", true)? {
        "ascending".to_string()
    } else {
        "dataSource".to_string()
    };
    o.print_expand_collapse = b("printDrill", d.print_expand_collapse)?;
    o.enable_show_details = b("enableDrill", d.enable_show_details)?;
    o.print_repeat_row_labels = b("fieldPrintTitles", d.print_repeat_row_labels)?;
    o.print_titles = b("itemPrintTitles", d.print_titles)?;
    o.enable_edit_in_value_area = b("editData", d.enable_edit_in_value_area)?;
    Some(())
}

// Native attributes seed the options. `eo:options` keeps the exact model round trip, and its
// `nativeSnapshot` records the native-mapped values written alongside it. On read, a mapped key
// whose current native value differs from that snapshot was changed by another editor, so the native
// value wins; unchanged keys keep the eo value. Legacy files without `nativeSnapshot` keep eo priority.
const MAX_NATIVE_SNAPSHOT_BYTES: usize = 4096;

fn snapshot_hex_encode(text: &str) -> String {
    const HEX: &[u8; 16] = b"0123456789ABCDEF";
    let mut out = String::with_capacity(text.len() * 2);
    for &b in text.as_bytes() {
        out.push(HEX[usize::from(b >> 4)] as char);
        out.push(HEX[usize::from(b & 0x0f)] as char);
    }
    out
}

fn snapshot_hex_decode(hex: &str, max_bytes: usize) -> Option<String> {
    if !hex.len().is_multiple_of(2) || hex.len() / 2 > max_bytes {
        return None;
    }
    let bytes = hex.as_bytes();
    let mut out = Vec::with_capacity(bytes.len() / 2);
    for pair in bytes.as_chunks::<2>().0 {
        let hi = (pair[0] as char).to_digit(16)?;
        let lo = (pair[1] as char).to_digit(16)?;
        out.push(((hi << 4) | lo) as u8);
    }
    String::from_utf8(out).ok()
}

fn push_snapshot_flag(
    out: &mut Vec<(&'static str, String)>,
    key: &'static str,
    value: bool,
    default: bool,
) {
    if value != default {
        out.push((
            key,
            if value {
                "1".to_string()
            } else {
                "0".to_string()
            },
        ));
    }
}

fn native_snapshot_entries(
    o: &PivotTableOptions,
    row_axis: bool,
    col_axis: bool,
) -> Vec<(&'static str, String)> {
    let d = PivotTableOptions::default();
    let mut out = Vec::new();
    push_snapshot_flag(&mut out, "mergeLabels", o.merge_labels, d.merge_labels);
    if o.indent != d.indent {
        out.push(("indent", o.indent.to_string()));
    }
    if o.filter_area_display != d.filter_area_display {
        out.push(("filterAreaDisplay", o.filter_area_display.clone()));
    }
    if o.filter_fields_per_column != d.filter_fields_per_column {
        out.push((
            "filterFieldsPerColumn",
            o.filter_fields_per_column.to_string(),
        ));
    }
    push_snapshot_flag(
        &mut out,
        "showErrorValue",
        o.show_error_value,
        d.show_error_value,
    );
    if o.error_value != d.error_value {
        out.push(("errorValue", snapshot_hex_encode(&o.error_value)));
    }
    push_snapshot_flag(
        &mut out,
        "showBlankCells",
        o.show_blank_cells,
        d.show_blank_cells,
    );
    if o.blank_cell_value != d.blank_cell_value {
        out.push(("blankCellValue", snapshot_hex_encode(&o.blank_cell_value)));
    }
    push_snapshot_flag(
        &mut out,
        "preserveFormatting",
        o.preserve_formatting,
        d.preserve_formatting,
    );
    push_snapshot_flag(
        &mut out,
        "showRowGrandTotals",
        o.show_row_grand_totals,
        d.show_row_grand_totals,
    );
    push_snapshot_flag(
        &mut out,
        "showColumnGrandTotals",
        o.show_column_grand_totals,
        d.show_column_grand_totals,
    );
    push_snapshot_flag(
        &mut out,
        "filterPageItemsSubtotals",
        o.filter_page_items_subtotals,
        d.filter_page_items_subtotals,
    );
    push_snapshot_flag(
        &mut out,
        "allowMultipleFilters",
        o.allow_multiple_filters,
        d.allow_multiple_filters,
    );
    push_snapshot_flag(
        &mut out,
        "useCustomLists",
        o.use_custom_lists,
        d.use_custom_lists,
    );
    push_snapshot_flag(
        &mut out,
        "showExpandCollapse",
        o.show_expand_collapse,
        d.show_expand_collapse,
    );
    push_snapshot_flag(
        &mut out,
        "showContextualTooltips",
        o.show_contextual_tooltips,
        d.show_contextual_tooltips,
    );
    push_snapshot_flag(
        &mut out,
        "showPropertiesInTooltips",
        o.show_properties_in_tooltips,
        d.show_properties_in_tooltips,
    );
    push_snapshot_flag(
        &mut out,
        "showFieldCaptions",
        o.show_field_captions,
        d.show_field_captions,
    );
    push_snapshot_flag(
        &mut out,
        "classicLayout",
        o.classic_layout,
        d.classic_layout,
    );
    if row_axis {
        push_snapshot_flag(
            &mut out,
            "showItemsNoDataRows",
            o.show_items_no_data_rows,
            d.show_items_no_data_rows,
        );
    }
    if col_axis {
        push_snapshot_flag(
            &mut out,
            "showItemsNoDataColumns",
            o.show_items_no_data_columns,
            d.show_items_no_data_columns,
        );
    }
    if o.field_list_sort != d.field_list_sort {
        out.push(("fieldListSort", o.field_list_sort.clone()));
    }
    push_snapshot_flag(
        &mut out,
        "printExpandCollapse",
        o.print_expand_collapse,
        d.print_expand_collapse,
    );
    push_snapshot_flag(
        &mut out,
        "printRepeatRowLabels",
        o.print_repeat_row_labels,
        d.print_repeat_row_labels,
    );
    push_snapshot_flag(&mut out, "printTitles", o.print_titles, d.print_titles);
    push_snapshot_flag(
        &mut out,
        "enableShowDetails",
        o.enable_show_details,
        d.enable_show_details,
    );
    push_snapshot_flag(
        &mut out,
        "enableEditInValueArea",
        o.enable_edit_in_value_area,
        d.enable_edit_in_value_area,
    );
    out
}

fn encode_native_snapshot(o: &PivotTableOptions, row_axis: bool, col_axis: bool) -> String {
    native_snapshot_entries(o, row_axis, col_axis)
        .into_iter()
        .map(|(key, value)| format!("{key}={value}"))
        .collect::<Vec<_>>()
        .join(";")
}

fn native_snapshot_map(
    o: &PivotTableOptions,
    row_axis: bool,
    col_axis: bool,
) -> HashMap<String, String> {
    native_snapshot_entries(o, row_axis, col_axis)
        .into_iter()
        .map(|(key, value)| (key.to_string(), value))
        .collect()
}

fn parse_native_snapshot(raw: &str) -> Option<HashMap<String, String>> {
    if raw.len() > MAX_NATIVE_SNAPSHOT_BYTES {
        return None;
    }
    let mut out = HashMap::new();
    if raw.is_empty() {
        return Some(out);
    }
    for part in raw.split(';') {
        let (key, value) = part.split_once('=')?;
        if out.contains_key(key) {
            return None;
        }
        let normalized = match key {
            "mergeLabels"
            | "showErrorValue"
            | "showBlankCells"
            | "preserveFormatting"
            | "showRowGrandTotals"
            | "showColumnGrandTotals"
            | "filterPageItemsSubtotals"
            | "allowMultipleFilters"
            | "useCustomLists"
            | "showExpandCollapse"
            | "showContextualTooltips"
            | "showPropertiesInTooltips"
            | "showFieldCaptions"
            | "classicLayout"
            | "showItemsNoDataRows"
            | "showItemsNoDataColumns"
            | "printExpandCollapse"
            | "printRepeatRowLabels"
            | "printTitles"
            | "enableShowDetails"
            | "enableEditInValueArea" => {
                if !matches!(value, "0" | "1") {
                    return None;
                }
                value.to_string()
            }
            "indent" | "filterFieldsPerColumn" => {
                value.parse::<u32>().ok()?;
                value.to_string()
            }
            "filterAreaDisplay" => {
                if !matches!(value, "rowFirst" | "columnFirst") {
                    return None;
                }
                value.to_string()
            }
            "fieldListSort" => {
                if !matches!(value, "ascending" | "dataSource") {
                    return None;
                }
                value.to_string()
            }
            "errorValue" | "blankCellValue" => {
                snapshot_hex_decode(value, MAX_PIVOT_TEXT_BYTES)?;
                value.to_ascii_uppercase()
            }
            _ => return None,
        };
        out.insert(key.to_string(), normalized);
    }
    Some(out)
}

struct EoOptionsState {
    options: PivotTableOptions,
    present: HashSet<String>,
    snapshot: Option<HashMap<String, String>>,
}

// Native attributes seed the options; `eo:options` attributes present in the same part override
// their counterpart unless `nativeSnapshot` shows that native value changed since we wrote it.
fn merge_native_eo_options(
    native: &PivotTableOptions,
    eo: Option<EoOptionsState>,
    row_axis: bool,
    col_axis: bool,
) -> PivotTableOptions {
    let Some(EoOptionsState {
        options: eo,
        present,
        snapshot,
    }) = eo
    else {
        return native.clone();
    };
    let current = native_snapshot_map(native, row_axis, col_axis);
    let use_eo = |key: &str| -> bool {
        if !present.contains(key) {
            return false;
        }
        match snapshot.as_ref() {
            None => true,
            Some(snap) => snap.get(key) == current.get(key),
        }
    };
    let b = |k: &str, e: bool, n: bool| if use_eo(k) { e } else { n };
    let u = |k: &str, e: u32, n: u32| if use_eo(k) { e } else { n };
    let t = |k: &str, e: &str, n: &str| {
        if use_eo(k) {
            e.to_string()
        } else {
            n.to_string()
        }
    };
    PivotTableOptions {
        merge_labels: b("mergeLabels", eo.merge_labels, native.merge_labels),
        indent: u("indent", eo.indent, native.indent),
        filter_area_display: t(
            "filterAreaDisplay",
            &eo.filter_area_display,
            &native.filter_area_display,
        ),
        filter_fields_per_column: u(
            "filterFieldsPerColumn",
            eo.filter_fields_per_column,
            native.filter_fields_per_column,
        ),
        show_error_value: b(
            "showErrorValue",
            eo.show_error_value,
            native.show_error_value,
        ),
        error_value: t("errorValue", &eo.error_value, &native.error_value),
        show_blank_cells: b(
            "showBlankCells",
            eo.show_blank_cells,
            native.show_blank_cells,
        ),
        blank_cell_value: t(
            "blankCellValue",
            &eo.blank_cell_value,
            &native.blank_cell_value,
        ),
        auto_fit_columns: b(
            "autoFitColumns",
            eo.auto_fit_columns,
            native.auto_fit_columns,
        ),
        preserve_formatting: b(
            "preserveFormatting",
            eo.preserve_formatting,
            native.preserve_formatting,
        ),
        show_row_grand_totals: b(
            "showRowGrandTotals",
            eo.show_row_grand_totals,
            native.show_row_grand_totals,
        ),
        show_column_grand_totals: b(
            "showColumnGrandTotals",
            eo.show_column_grand_totals,
            native.show_column_grand_totals,
        ),
        filter_page_items_subtotals: b(
            "filterPageItemsSubtotals",
            eo.filter_page_items_subtotals,
            native.filter_page_items_subtotals,
        ),
        allow_multiple_filters: b(
            "allowMultipleFilters",
            eo.allow_multiple_filters,
            native.allow_multiple_filters,
        ),
        use_custom_lists: b(
            "useCustomLists",
            eo.use_custom_lists,
            native.use_custom_lists,
        ),
        show_expand_collapse: b(
            "showExpandCollapse",
            eo.show_expand_collapse,
            native.show_expand_collapse,
        ),
        show_contextual_tooltips: b(
            "showContextualTooltips",
            eo.show_contextual_tooltips,
            native.show_contextual_tooltips,
        ),
        show_properties_in_tooltips: b(
            "showPropertiesInTooltips",
            eo.show_properties_in_tooltips,
            native.show_properties_in_tooltips,
        ),
        show_field_captions: b(
            "showFieldCaptions",
            eo.show_field_captions,
            native.show_field_captions,
        ),
        classic_layout: b("classicLayout", eo.classic_layout, native.classic_layout),
        show_items_no_data_rows: b(
            "showItemsNoDataRows",
            eo.show_items_no_data_rows,
            native.show_items_no_data_rows,
        ),
        show_items_no_data_columns: b(
            "showItemsNoDataColumns",
            eo.show_items_no_data_columns,
            native.show_items_no_data_columns,
        ),
        show_labels_no_field: b(
            "showLabelsNoField",
            eo.show_labels_no_field,
            native.show_labels_no_field,
        ),
        field_list_sort: t(
            "fieldListSort",
            &eo.field_list_sort,
            &native.field_list_sort,
        ),
        print_expand_collapse: b(
            "printExpandCollapse",
            eo.print_expand_collapse,
            native.print_expand_collapse,
        ),
        print_repeat_row_labels: b(
            "printRepeatRowLabels",
            eo.print_repeat_row_labels,
            native.print_repeat_row_labels,
        ),
        print_titles: b("printTitles", eo.print_titles, native.print_titles),
        save_source_data: b(
            "saveSourceData",
            eo.save_source_data,
            native.save_source_data,
        ),
        enable_show_details: b(
            "enableShowDetails",
            eo.enable_show_details,
            native.enable_show_details,
        ),
        refresh_on_open: b("refreshOnOpen", eo.refresh_on_open, native.refresh_on_open),
        retain_deleted_items: b(
            "retainDeletedItems",
            eo.retain_deleted_items,
            native.retain_deleted_items,
        ),
        items_to_retain: t(
            "itemsToRetain",
            &eo.items_to_retain,
            &native.items_to_retain,
        ),
        enable_edit_in_value_area: b(
            "enableEditInValueArea",
            eo.enable_edit_in_value_area,
            native.enable_edit_in_value_area,
        ),
        alt_title: t("altTitle", &eo.alt_title, &native.alt_title),
        alt_description: t(
            "altDescription",
            &eo.alt_description,
            &native.alt_description,
        ),
    }
}

fn parse_eo_slicer_attrs(attrs: &Attrs<'_>) -> Option<PivotSlicer> {
    let u32_of = |k: &str| attrs.get(k)?.trim().parse::<u32>().ok();
    let s = PivotSlicer {
        col: u32_of("col")?,
        caption: attrs.get("caption")?.into_owned(),
        left: u32_of("left")?,
        top: u32_of("top")?,
        width: u32_of("width")?,
        height: u32_of("height")?,
        multi_select: matches!(attrs.get("multi").as_deref(), Some("1" | "true")),
    };
    let ok = s.left <= MAX_SLICER_POS_PX
        && s.top <= MAX_SLICER_POS_PX
        && (MIN_SLICER_DIM_PX..=MAX_SLICER_DIM_PX).contains(&s.width)
        && (MIN_SLICER_DIM_PX..=MAX_SLICER_DIM_PX).contains(&s.height)
        && !s.caption.trim().is_empty();
    ok.then_some(s)
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum AxisSection {
    None,
    Row,
    Col,
}

fn parse_pivot_table_xml(xml: &str) -> Result<Option<SheetPivotTable>, ConsorsOfficeError> {
    let mut reader = XmlReader::with_budget(xml, MAX_PIVOT_XML_EVENTS);
    let mut pt = SheetPivotTable::default();
    let (mut saw_root, mut saw_location, mut in_eo_pivot, mut in_eo_val) =
        (false, false, false, false);
    let (mut in_eo_item_cache, mut in_eo_collapsed, mut in_eo_tuple, mut in_eo_collapse) =
        (false, false, false, false);
    let mut axis_sec = AxisSection::None;
    let mut native_opts = PivotTableOptions::default();
    let mut eo_opts_state: Option<EoOptionsState> = None;
    let mut cur_filter: Option<PivotFilterCriteria> = None;
    let mut cur_tuple: Vec<String> = Vec::new();
    let mut val_buf = String::new();

    while let Some(ev) = match reader.next_event() {
        Ok(e) => e,
        Err(e @ ConsorsOfficeError::ResourceBudgetExceeded(_)) => return Err(e),
        Err(_) => return Ok(None),
    } {
        match ev {
            XmlEvent::Start { name, attrs } => match local_name(name) {
                "pivotTableDefinition" if !saw_root => {
                    saw_root = true;
                    let Some(pt_name) = attrs.get("name").filter(|s| !s.trim().is_empty()) else {
                        return Ok(None);
                    };
                    check_limit(
                        pt_name.len() <= MAX_PIVOT_TEXT_BYTES,
                        "피벗 이름이 상한을 초과했습니다.",
                    )?;
                    let Some(cid) = attrs
                        .get("cacheId")
                        .and_then(|s| s.trim().parse::<u32>().ok())
                        .filter(|&c| c > 0)
                    else {
                        return Ok(None);
                    };
                    pt.name = pt_name.into_owned();
                    pt.cache_id = cid;
                    if parse_native_pivot_attrs(&attrs, &mut native_opts).is_none() {
                        return Ok(None);
                    }
                }
                "pivotField" if saw_root => {
                    if let Some(sa) = attrs.get("showAll") {
                        match sa.as_ref() {
                            "1" | "true" => match attrs.get("axis").as_deref() {
                                Some("axisRow") => native_opts.show_items_no_data_rows = true,
                                Some("axisCol") => native_opts.show_items_no_data_columns = true,
                                _ => {}
                            },
                            "0" | "false" => {}
                            _ => return Ok(None),
                        }
                    }
                }
                "location" if saw_root => {
                    let Some(loc_box) = attrs.get("ref").and_then(|r| CellBox::parse(&r)) else {
                        return Ok(None);
                    };
                    pt.location = loc_box;
                    saw_location = true;
                }
                "rowFields" if saw_root => axis_sec = AxisSection::Row,
                "colFields" if saw_root => axis_sec = AxisSection::Col,
                "field" if axis_sec != AxisSection::None => {
                    if let Some(Ok(col)) = attrs
                        .get("x")
                        .and_then(|s| s.trim().parse::<i32>().ok())
                        .map(u32::try_from)
                    {
                        let target = if axis_sec == AxisSection::Row {
                            &mut pt.row_fields
                        } else {
                            &mut pt.col_fields
                        };
                        check_limit(
                            target.len() < MAX_PIVOT_AXIS_FIELDS,
                            "피벗 축 필드 수가 상한을 초과했습니다.",
                        )?;
                        target.push(col);
                    }
                }
                "pageField" if saw_root => {
                    if let Some(col) = attrs.get("fld").and_then(|s| s.trim().parse::<u32>().ok()) {
                        check_limit(
                            pt.filter_fields.len() < MAX_PIVOT_AXIS_FIELDS,
                            "피벗 필터 필드 수가 상한을 초과했습니다.",
                        )?;
                        pt.filter_fields.push(col);
                    }
                }
                "dataField" if saw_root => {
                    check_limit(
                        pt.value_fields.len() < MAX_PIVOT_VALUE_FIELDS,
                        "피벗 값 필드 수가 상한을 초과했습니다.",
                    )?;
                    let Some(col) = attrs.get("fld").and_then(|s| s.trim().parse::<u32>().ok())
                    else {
                        return Ok(None);
                    };
                    let agg = match attrs.get("subtotal") {
                        None => PivotAggKind::Sum,
                        Some(s) => match PivotAggKind::from_ooxml(&s) {
                            Some(a) => a,
                            None => return Ok(None),
                        },
                    };
                    let fname = attrs
                        .get("name")
                        .map_or_else(String::new, |s| s.into_owned());
                    check_limit(
                        fname.len() <= MAX_PIVOT_TEXT_BYTES,
                        "피벗 값 필드 이름이 상한을 초과했습니다.",
                    )?;
                    pt.value_fields.push(PivotValueField {
                        col,
                        agg,
                        name: fname,
                    });
                }
                "pivot" if saw_root && name.starts_with("eo:") => {
                    in_eo_pivot = true;
                    if let Some(hh) = attrs.get("hasHeader") {
                        pt.has_header = matches!(hh.as_ref(), "1" | "true");
                    }
                    if let Some(tbl) = attrs.get("sourceTable").filter(|s| !s.trim().is_empty()) {
                        check_limit(
                            tbl.len() <= MAX_PIVOT_TEXT_BYTES,
                            "피벗 표 이름이 상한을 초과했습니다.",
                        )?;
                        pt.source_table = Some(tbl.into_owned());
                    }
                }
                "layout" if in_eo_pivot && name.starts_with("eo:") => {
                    let Some(layout) = parse_eo_layout_attrs(&attrs) else {
                        return Ok(None);
                    };
                    pt.layout = layout;
                }
                "options" if in_eo_pivot && name.starts_with("eo:") => {
                    let Some(options) = parse_eo_options_attrs(&attrs) else {
                        return Ok(None);
                    };
                    let snapshot = match attrs.get("nativeSnapshot") {
                        Some(raw) => match parse_native_snapshot(&raw) {
                            Some(map) => Some(map),
                            None => return Ok(None),
                        },
                        None => None,
                    };
                    let present: HashSet<String> = attrs
                        .iter_raw()
                        .map(|(k, _)| k.to_string())
                        .filter(|k| k != "nativeSnapshot")
                        .collect();
                    eo_opts_state = Some(EoOptionsState {
                        options,
                        present,
                        snapshot,
                    });
                }
                "itemCache" if in_eo_pivot && name.starts_with("eo:") => {
                    in_eo_item_cache = true;
                }
                "collapsed" if in_eo_pivot && name.starts_with("eo:") => {
                    in_eo_collapsed = true;
                }
                "tuple" if in_eo_item_cache && name.starts_with("eo:") => {
                    in_eo_tuple = true;
                    cur_tuple.clear();
                }
                "collapse" if in_eo_collapsed && name.starts_with("eo:") => {
                    in_eo_collapse = true;
                    val_buf.clear();
                }
                "filter" if in_eo_pivot && name.starts_with("eo:") => {
                    check_limit(
                        pt.filters.len() < MAX_PIVOT_FILTERS,
                        "피벗 필터 수가 상한을 초과했습니다.",
                    )?;
                    let Some(col) = attrs.get("col").and_then(|s| s.trim().parse::<u32>().ok())
                    else {
                        return Ok(None);
                    };
                    cur_filter = Some(PivotFilterCriteria {
                        col,
                        values: Vec::new(),
                        blank: matches!(attrs.get("blank").as_deref(), Some("1" | "true")),
                    });
                }
                "val" if (cur_filter.is_some() || in_eo_tuple) && name.starts_with("eo:") => {
                    in_eo_val = true;
                    val_buf.clear();
                }
                "slicer" if in_eo_pivot && name.starts_with("eo:") => {
                    check_limit(
                        pt.slicers.len() < MAX_PIVOT_SLICERS,
                        "피벗 슬라이서 수가 상한을 초과했습니다.",
                    )?;
                    let Some(s) = parse_eo_slicer_attrs(&attrs) else {
                        return Ok(None);
                    };
                    check_limit(
                        s.caption.len() <= MAX_PIVOT_TEXT_BYTES,
                        "피벗 슬라이서 캡션이 상한을 초과했습니다.",
                    )?;
                    pt.slicers.push(s);
                }
                _ => {}
            },
            XmlEvent::Text(t) if in_eo_val || in_eo_collapse => {
                check_limit(
                    val_buf.len() + t.len() <= MAX_PIVOT_TEXT_BYTES,
                    "피벗 필터 값이 상한을 초과했습니다.",
                )?;
                val_buf.push_str(&t);
            }
            XmlEvent::End(name) => match local_name(name) {
                "rowFields" | "colFields" => axis_sec = AxisSection::None,
                "pivot" if in_eo_pivot && name.starts_with("eo:") => in_eo_pivot = false,
                "val" if in_eo_val => {
                    in_eo_val = false;
                    if in_eo_tuple {
                        check_limit(
                            cur_tuple.len() < MAX_PIVOT_AXIS_FIELDS,
                            "피벗 보존 항목 필드 수가 상한을 초과했습니다.",
                        )?;
                        cur_tuple.push(std::mem::take(&mut val_buf));
                    } else if let Some(f) = cur_filter.as_mut() {
                        check_limit(
                            f.values.len() < MAX_PIVOT_FILTER_VALUES,
                            "피벗 필터 항목 수가 상한을 초과했습니다.",
                        )?;
                        f.values.push(std::mem::take(&mut val_buf));
                    }
                }
                "tuple" if in_eo_tuple && name.starts_with("eo:") => {
                    in_eo_tuple = false;
                    if in_eo_item_cache {
                        check_limit(
                            pt.item_cache.len() < MAX_PIVOT_ITEM_CACHE,
                            "피벗 보존 항목 수가 상한을 초과했습니다.",
                        )?;
                        let tuple = std::mem::take(&mut cur_tuple);
                        check_limit(
                            tuple.len() <= MAX_PIVOT_AXIS_FIELDS,
                            "피벗 보존 항목 필드 수가 상한을 초과했습니다.",
                        )?;
                        pt.item_cache.push(tuple);
                    }
                }
                "itemCache" if in_eo_item_cache && name.starts_with("eo:") => {
                    in_eo_item_cache = false;
                }
                "collapse" if in_eo_collapse && name.starts_with("eo:") => {
                    in_eo_collapse = false;
                    check_limit(
                        pt.collapsed.len() < MAX_PIVOT_COLLAPSED,
                        "피벗 접기 상태 수가 상한을 초과했습니다.",
                    )?;
                    pt.collapsed.push(std::mem::take(&mut val_buf));
                }
                "collapsed" if in_eo_collapsed && name.starts_with("eo:") => {
                    in_eo_collapsed = false;
                }
                "filter" if cur_filter.is_some() && name.starts_with("eo:") => {
                    if let Some(f) = cur_filter.take() {
                        pt.filters.push(f);
                    }
                }
                _ => {}
            },
            _ => {}
        }
    }
    if !(saw_root && saw_location) {
        return Ok(None);
    }
    pt.options = merge_native_eo_options(
        &native_opts,
        eo_opts_state,
        !pt.row_fields.is_empty(),
        !pt.col_fields.is_empty(),
    );
    if !pt.options.valid() {
        return Ok(None);
    }
    Ok(Some(pt))
}

/// Reads pivot definitions across all sheets in the workbook after sheet tables are loaded.
pub(crate) fn read_workbook_pivots(
    entries: &HashMap<&str, &[u8]>,
    wb_xml: &str,
    sheet_part_paths: &[&str],
    stylings: &mut [(String, SheetStyling)],
) -> Result<(), ConsorsOfficeError> {
    let wb_cache_paths = parse_workbook_pivot_caches(wb_xml, entries);
    let mut parsed_caches: HashMap<u32, ParsedCacheDef> = HashMap::new();
    for (&cid, path) in &wb_cache_paths {
        if parsed_caches.len() >= MAX_WORKBOOK_PIVOTS {
            break;
        }
        if let Some(xml) = entries
            .get(path.as_str())
            .and_then(|d| std::str::from_utf8(d).ok())
        {
            if let Some(def) = parse_cache_definition(xml)? {
                parsed_caches.insert(cid, def);
            }
        }
    }

    let table_lookup: HashMap<String, (usize, CellBox)> = stylings
        .iter()
        .enumerate()
        .flat_map(|(sh_idx, (_, st))| {
            st.tables
                .iter()
                .map(move |t| (fold_name(&t.name), (sh_idx, t.range)))
        })
        .collect();

    let mut workbook_total = 0usize;
    let mut workbook_field_name_bytes = 0usize;
    for (s_idx, &part_path) in sheet_part_paths.iter().enumerate() {
        let rels = rels_of_part(entries, part_path, PIVOT_TABLE_REL);
        if rels.is_empty() {
            continue;
        }
        check_limit(
            rels.len() <= MAX_PIVOTS_PER_SHEET,
            &format!(
                "시트 피벗 테이블 수({})가 허용 상한({MAX_PIVOTS_PER_SHEET})을 초과했습니다.",
                rels.len()
            ),
        )?;
        workbook_total += rels.len();
        check_limit(
            workbook_total <= MAX_WORKBOOK_PIVOTS,
            &format!("통합 문서 전체 피벗 테이블 수({workbook_total})가 허용 상한({MAX_WORKBOOK_PIVOTS})을 초과했습니다."),
        )?;

        let sheet_dir = part_path.rsplit_once('/').map_or("", |(d, _)| d);
        let mut seen_paths = HashSet::new();
        let mut rejected = 0u32;
        for (_, target) in rels {
            let Some(pt_path) = resolve_zip_target(sheet_dir, &target) else {
                rejected = rejected.saturating_add(1);
                continue;
            };
            if !seen_paths.insert(pt_path.clone()) {
                continue;
            }
            let Some(pt_xml) = entries
                .get(pt_path.as_str())
                .and_then(|d| std::str::from_utf8(d).ok())
            else {
                rejected = rejected.saturating_add(1);
                continue;
            };
            let Some(mut pt) = parse_pivot_table_xml(pt_xml)? else {
                rejected = rejected.saturating_add(1);
                continue;
            };
            let cache_def = parsed_caches.get(&pt.cache_id).cloned().or_else(|| {
                let pt_dir = pt_path.rsplit_once('/').map_or("", |(d, _)| d);
                rels_of_part(entries, &pt_path, PIVOT_CACHE_DEF_REL)
                    .into_iter()
                    .next()
                    .and_then(|(_, t)| resolve_zip_target(pt_dir, &t))
                    .and_then(|p| entries.get(p.as_str()).copied())
                    .and_then(|d| std::str::from_utf8(d).ok())
                    .and_then(|xml| parse_cache_definition(xml).ok().flatten())
            });
            let Some(mut cache_def) = cache_def else {
                rejected = rejected.saturating_add(1);
                continue;
            };
            if cache_def.source_range.is_empty() {
                if let Some(tbl_name) = pt
                    .source_table
                    .as_deref()
                    .or(cache_def.source_table.as_deref())
                {
                    if let Some(&(sh_idx, range)) = table_lookup.get(&fold_name(tbl_name)) {
                        cache_def.source_sheet = stylings[sh_idx].0.clone();
                        cache_def.source_range = range.to_a1();
                    }
                }
            }
            pt.source_sheet = cache_def.source_sheet;
            pt.source_range = cache_def.source_range;
            if pt.source_table.is_none() {
                pt.source_table = cache_def.source_table;
            }
            pt.field_names = cache_def.field_names;
            workbook_field_name_bytes += pt.field_name_bytes();
            check_limit(
                workbook_field_name_bytes <= MAX_WORKBOOK_PIVOT_FIELD_NAMES_BYTES,
                &format!("통합 문서 전체 피벗 필드 이름 총 길이가 상한({MAX_WORKBOOK_PIVOT_FIELD_NAMES_BYTES}B)을 초과했습니다."),
            )?;
            for vf in &mut pt.value_fields {
                if vf.name.trim().is_empty() {
                    vf.name = pt
                        .field_names
                        .get(vf.col as usize)
                        .cloned()
                        .unwrap_or_else(|| format!("Value{}", vf.col + 1));
                }
            }
            match pt.check_budgets() {
                Ok(()) => stylings[s_idx].1.pivots.push(pt),
                Err(ConsorsOfficeError::ResourceBudgetExceeded(m)) => {
                    return Err(ConsorsOfficeError::ResourceBudgetExceeded(m))
                }
                Err(_) => rejected = rejected.saturating_add(1),
            }
        }
        stylings[s_idx].1.pivots_rejected = rejected;
    }

    crate::sheet_styling::xlsx_slicers::read_pivot_slicer_parts(entries, stylings);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn corrupt_or_oversized_pivot_xml_fails_closed() {
        assert!(matches!(
            parse_pivot_table_xml("<pivotTableDefinition name=\"P\" cacheId=\"0\"/>"),
            Ok(None)
        ));
        let long_name = "x".repeat(MAX_PIVOT_TEXT_BYTES + 1);
        let hostile = format!(
            "<pivotTableDefinition name=\"{long_name}\" cacheId=\"1\"><location ref=\"A1\"/></pivotTableDefinition>"
        );
        assert!(matches!(
            parse_pivot_table_xml(&hostile),
            Err(ConsorsOfficeError::ResourceBudgetExceeded(_))
        ));
    }
}
