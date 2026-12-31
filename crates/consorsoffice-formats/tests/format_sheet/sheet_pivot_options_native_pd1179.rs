//! PD-1179: Native SpreadsheetML pivot option attributes (`pivotTableDefinition` and
//! `pivotField showAll`) interoperate with the stored options while `eo:*` keeps the exact round trip.

use consorsoffice_formats::{
    CellBox, OdsUnpacked, OoxmlCodec, PivotAggKind, PivotLayout, PivotTableOptions,
    PivotValueField, SheetPivotTable, SheetStyling, ZipArchiveCodec, ZipSecurityPolicy,
};

fn sample_sheets() -> Vec<OdsUnpacked> {
    vec![
        (
            "데이터".to_string(),
            vec![
                (0, 0, "지역".to_string()),
                (0, 1, "매출".to_string()),
                (1, 0, "서울".to_string()),
                (1, 1, "100".to_string()),
                (2, 0, "부산".to_string()),
                (2, 1, "200".to_string()),
            ],
        ),
        ("요약".to_string(), vec![(0, 0, "대시보드".to_string())]),
    ]
}

fn sample_pivot(name: &str) -> SheetPivotTable {
    SheetPivotTable {
        name: name.to_string(),
        cache_id: 1,
        source_sheet: "데이터".to_string(),
        source_range: "A1:B3".to_string(),
        source_table: None,
        has_header: true,
        location: CellBox::parse("D1:E4").unwrap(),
        field_names: vec!["지역".to_string(), "매출".to_string()],
        row_fields: vec![0],
        col_fields: vec![],
        filter_fields: vec![],
        value_fields: vec![PivotValueField {
            col: 1,
            agg: PivotAggKind::Sum,
            name: "합계:매출".to_string(),
        }],
        filters: vec![],
        slicers: vec![],
        layout: PivotLayout::default(),
        options: PivotTableOptions::default(),
        item_cache: vec![],
        collapsed: vec![],
    }
}

fn pack_pivot_xlsx(pivot: SheetPivotTable) -> Vec<u8> {
    let mut st = SheetStyling::default();
    st.pivots.push(pivot);
    OoxmlCodec::pack_xlsx_multi_styled(&sample_sheets(), &[], &[st, SheetStyling::default()])
        .unwrap()
}

fn part_text(bytes: &[u8], path: &str) -> String {
    let entries = ZipArchiveCodec::unpack(bytes, &ZipSecurityPolicy::default()).unwrap();
    std::str::from_utf8(
        &entries
            .iter()
            .find(|e| e.path == path)
            .unwrap_or_else(|| panic!("missing part {path}"))
            .data,
    )
    .unwrap()
    .to_string()
}

fn minimal_pivot_workbook(pivot_xml: &str) -> Vec<u8> {
    ZipArchiveCodec::pack_compressed(&[
        ("xl/workbook.xml".to_string(), br#"<?xml version="1.0"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="S1" sheetId="1" r:id="rId1"/></sheets><pivotCaches><pivotCache cacheId="1" r:id="rIdPC1"/></pivotCaches></workbook>"#.to_vec()),
        ("xl/_rels/workbook.xml.rels".to_string(), br#"<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rIdPC1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/pivotCacheDefinition" Target="pivotCache/pivotCacheDefinition1.xml"/></Relationships>"#.to_vec()),
        ("xl/worksheets/sheet1.xml".to_string(), br#"<?xml version="1.0"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData/></worksheet>"#.to_vec()),
        ("xl/worksheets/_rels/sheet1.xml.rels".to_string(), br#"<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rIdPT1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/pivotTable" Target="../pivotTables/pivotTable1.xml"/></Relationships>"#.to_vec()),
        ("xl/pivotCache/pivotCacheDefinition1.xml".to_string(), br#"<?xml version="1.0"?><pivotCacheDefinition xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><cacheSource type="worksheet"><worksheetSource ref="A1:C3" sheet="S1"/></cacheSource><cacheFields count="3"><cacheField name="A"/><cacheField name="B"/><cacheField name="C"/></cacheFields></pivotCacheDefinition>"#.to_vec()),
        ("xl/pivotTables/pivotTable1.xml".to_string(), pivot_xml.as_bytes().to_vec()),
    ])
    .unwrap()
}

fn native_only_pivot(extra_root: &str) -> String {
    format!(
        r#"<?xml version="1.0"?><pivotTableDefinition xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" name="P" cacheId="1" {extra_root}><location ref="D1:F4"/><pivotFields count="3"><pivotField axis="axisRow" showAll="1"/><pivotField axis="axisCol" showAll="1"/><pivotField axis="axisPage" showAll="0"/></pivotFields><rowFields count="1"><field x="0"/></rowFields><colFields count="1"><field x="1"/></colFields><pageFields count="1"><pageField fld="2" hier="-1"/></pageFields><dataFields count="1"><dataField name="V" fld="2" subtotal="sum" baseField="0" baseItem="0"/></dataFields></pivotTableDefinition>"#
    )
}

#[test]
fn native_option_attributes_are_written_alongside_eo_and_round_trip_exactly() {
    let mut pivot = sample_pivot("네이티브 피벗");
    pivot.layout = PivotLayout {
        subtotals: "bottom".to_string(),
        include_filtered: true,
        grand_totals: "columns".to_string(),
        report_layout: "outline".to_string(),
        repeat_labels: true,
        blank_rows: true,
    };
    pivot.options = PivotTableOptions {
        merge_labels: true,
        indent: 3,
        filter_area_display: "columnFirst".to_string(),
        filter_fields_per_column: 2,
        show_error_value: true,
        error_value: "ER&R".to_string(),
        show_blank_cells: false,
        blank_cell_value: "-".to_string(),
        auto_fit_columns: true,
        preserve_formatting: false,
        show_row_grand_totals: false,
        show_column_grand_totals: false,
        filter_page_items_subtotals: true,
        allow_multiple_filters: true,
        use_custom_lists: false,
        show_expand_collapse: false,
        show_contextual_tooltips: false,
        show_properties_in_tooltips: false,
        show_field_captions: false,
        classic_layout: true,
        show_items_no_data_rows: true,
        show_items_no_data_columns: true,
        show_labels_no_field: false,
        field_list_sort: "dataSource".to_string(),
        print_expand_collapse: true,
        print_repeat_row_labels: true,
        print_titles: true,
        save_source_data: false,
        enable_show_details: false,
        refresh_on_open: false,
        retain_deleted_items: true,
        items_to_retain: "max".to_string(),
        enable_edit_in_value_area: true,
        alt_title: "제목".to_string(),
        alt_description: "설명".to_string(),
    };
    let bytes = pack_pivot_xlsx(pivot.clone());
    let xml = part_text(&bytes, "xl/pivotTables/pivotTable1.xml");
    for attr in [
        r#"gridDropZones="1""#,
        r#"mergeItem="1""#,
        r#"indent="3""#,
        r#"pageOverThenDown="1""#,
        r#"pageWrap="2""#,
        r#"showError="1""#,
        r#"errorCaption="ER&amp;R""#,
        r#"showMissing="0""#,
        r#"missingCaption="-""#,
        r#"preserveFormatting="0""#,
        r#"rowGrandTotals="0""#,
        r#"colGrandTotals="0""#,
        r#"subtotalHiddenItems="1""#,
        r#"multipleFieldFilters="1""#,
        r#"customListSort="0""#,
        r#"showDrill="0""#,
        r#"showDataTips="0""#,
        r#"showMemberPropertyTips="0""#,
        r#"showHeaders="0""#,
        r#"printDrill="1""#,
        r#"fieldListSortAscending="0""#,
        r#"enableDrill="0""#,
        r#"fieldPrintTitles="1""#,
        r#"itemPrintTitles="1""#,
        r#"editData="1""#,
        r#"axis="axisRow" showAll="1""#,
    ] {
        assert!(xml.contains(attr), "missing native attr {attr} in {xml}");
    }
    assert!(xml.contains("<eo:options"), "{xml}");
    assert!(
        xml.contains(r#"autoFitColumns="1""#),
        "eo-only option kept: {xml}"
    );

    let (_, out) = OoxmlCodec::unpack_xlsx_with_styling(&bytes).unwrap();
    let restored = &out[0].1.pivots[0];
    assert_eq!(restored.options, pivot.options);
    assert_eq!(restored.layout, pivot.layout);
}

#[test]
fn default_pivot_omits_native_option_overrides_and_keeps_showall_zero() {
    let bytes = pack_pivot_xlsx(sample_pivot("기본"));
    let xml = part_text(&bytes, "xl/pivotTables/pivotTable1.xml");
    for absent in [
        "pageOverThenDown",
        "pageWrap",
        "showError",
        "multipleFieldFilters",
        "customListSort",
        "showDrill",
        "showDataTips",
        "showHeaders",
        "gridDropZones",
        "mergeItem",
        "indent=",
    ] {
        assert!(
            !xml.contains(absent),
            "unexpected default native attr {absent}: {xml}"
        );
    }
    assert!(xml.contains(r#"axis="axisRow" showAll="0""#), "{xml}");
    let (_, out) = OoxmlCodec::unpack_xlsx_with_styling(&bytes).unwrap();
    assert_eq!(out[0].1.pivots[0].options, PivotTableOptions::default());
}

#[test]
fn native_only_pivot_attributes_populate_options_and_reject_invalid_values() {
    let workbook = minimal_pivot_workbook(&native_only_pivot(
        r#"indent="5" pageOverThenDown="1" pageWrap="3" showError="1" errorCaption="오류" showMissing="0" missingCaption="빈칸" preserveFormatting="0" rowGrandTotals="0" colGrandTotals="0" subtotalHiddenItems="1" multipleFieldFilters="1" customListSort="0" showDrill="0" showDataTips="0" showMemberPropertyTips="0" showHeaders="0" printDrill="1" fieldListSortAscending="0" mergeItem="1" enableDrill="0" fieldPrintTitles="1" itemPrintTitles="1" editData="1" gridDropZones="1""#,
    ));
    let (_, out) = OoxmlCodec::unpack_xlsx_with_styling(&workbook).unwrap();
    assert_eq!(out[0].1.pivots_rejected, 0);
    let o = &out[0].1.pivots[0].options;
    assert_eq!(o.indent, 5);
    assert_eq!(o.filter_area_display, "columnFirst");
    assert_eq!(o.filter_fields_per_column, 3);
    assert!(o.show_error_value);
    assert_eq!(o.error_value, "오류");
    assert!(!o.show_blank_cells);
    assert_eq!(o.blank_cell_value, "빈칸");
    assert!(!o.preserve_formatting);
    assert!(!o.show_row_grand_totals);
    assert!(!o.show_column_grand_totals);
    assert!(o.filter_page_items_subtotals);
    assert!(o.allow_multiple_filters);
    assert!(!o.use_custom_lists);
    assert!(!o.show_expand_collapse);
    assert!(!o.show_contextual_tooltips);
    assert!(!o.show_properties_in_tooltips);
    assert!(!o.show_field_captions);
    assert!(o.print_expand_collapse);
    assert_eq!(o.field_list_sort, "dataSource");
    assert!(o.merge_labels);
    assert!(!o.enable_show_details);
    assert!(o.print_repeat_row_labels);
    assert!(o.print_titles);
    assert!(o.enable_edit_in_value_area);
    assert!(o.classic_layout);
    assert!(o.show_items_no_data_rows);
    assert!(o.show_items_no_data_columns);
    // Options with no native attribute keep their defaults unless `eo:options` carries them.
    assert!(!o.auto_fit_columns);
    assert!(o.show_labels_no_field);
    assert!(!o.retain_deleted_items);

    let invalid = minimal_pivot_workbook(&native_only_pivot(r#"showDrill="maybe""#));
    let (_, out) = OoxmlCodec::unpack_xlsx_with_styling(&invalid).unwrap();
    assert_eq!(out[0].1.pivots_rejected, 1);
}

#[test]
fn eo_options_override_native_attributes_and_native_fills_missing_eo_keys() {
    let with_eo = minimal_pivot_workbook(
        r#"<?xml version="1.0"?><pivotTableDefinition xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" name="P" cacheId="1" showDrill="0" showHeaders="0"><location ref="D1:F4"/><pivotFields count="2"><pivotField axis="axisRow" showAll="0"/><pivotField axis="axisCol" showAll="0"/></pivotFields><rowFields count="1"><field x="0"/></rowFields><colFields count="1"><field x="1"/></colFields><dataFields count="1"><dataField name="V" fld="2"/></dataFields><extLst><ext uri="{E0511CE5-2420-4E05-9A11-511CE5000255}" xmlns:eo="urn:consorsoffice:spreadsheet:pivots:1.0"><eo:pivot hasHeader="1"><eo:options showExpandCollapse="1" altTitle="제목"/></eo:pivot></ext></extLst></pivotTableDefinition>"#,
    );
    let (_, out) = OoxmlCodec::unpack_xlsx_with_styling(&with_eo).unwrap();
    assert_eq!(out[0].1.pivots_rejected, 0);
    let o = &out[0].1.pivots[0].options;
    assert!(
        o.show_expand_collapse,
        "eo:options wins over native showDrill"
    );
    assert!(
        !o.show_field_captions,
        "native showHeaders fills the missing eo key"
    );
    assert_eq!(o.alt_title, "제목");
    assert_eq!(o.field_list_sort, "ascending");

    let alt_only = minimal_pivot_workbook(
        r#"<?xml version="1.0"?><pivotTableDefinition xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" name="P" cacheId="1" showDrill="0"><location ref="D1:F4"/><pivotFields count="2"><pivotField axis="axisRow" showAll="0"/><pivotField axis="axisCol" showAll="0"/></pivotFields><rowFields count="1"><field x="0"/></rowFields><colFields count="1"><field x="1"/></colFields><dataFields count="1"><dataField name="V" fld="2"/></dataFields><extLst><ext uri="{E0511CE5-2420-4E05-9A11-511CE5000255}" xmlns:eo="urn:consorsoffice:spreadsheet:pivots:1.0"><eo:pivot hasHeader="1"><eo:options altTitle="제목" altDescription=""/></eo:pivot></ext></extLst></pivotTableDefinition>"#,
    );
    let (_, out) = OoxmlCodec::unpack_xlsx_with_styling(&alt_only).unwrap();
    let o = &out[0].1.pivots[0].options;
    assert!(
        !o.show_expand_collapse,
        "native showDrill applies when eo:options omits it"
    );
}
