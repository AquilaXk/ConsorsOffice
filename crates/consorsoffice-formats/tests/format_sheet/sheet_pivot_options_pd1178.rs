//! PD-1178: Pivot layout, per-pivot options, retained items and collapsed keys survive the XLSX
//! `eo:layout`/`eo:options`/`eo:itemCache`/`eo:collapsed` extension with fail-closed budgets.

use consorsoffice_formats::{
    CellBox, ConsorsOfficeError, OdsUnpacked, OoxmlCodec, PivotAggKind, PivotLayout,
    PivotTableOptions, PivotValueField, SheetPivotTable, SheetStyling, ZipArchiveCodec,
    ZipSecurityPolicy, MAX_PIVOT_AXIS_FIELDS, MAX_PIVOT_COLLAPSED, MAX_PIVOT_ITEM_CACHE,
    MAX_PIVOT_TEXT_BYTES,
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

fn pack_pivot_xlsx(pivot: SheetPivotTable) -> Result<Vec<u8>, ConsorsOfficeError> {
    let mut st = SheetStyling::default();
    st.pivots.push(pivot);
    OoxmlCodec::pack_xlsx_multi_styled(&sample_sheets(), &[], &[st, SheetStyling::default()])
}

fn pivot_xml(inner: &str) -> Vec<u8> {
    format!(
        r#"<?xml version="1.0"?><pivotTableDefinition xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" name="P" cacheId="1"><location ref="D1:E3"/><rowFields count="1"><field x="0"/></rowFields><dataFields count="1"><dataField name="V" fld="1"/></dataFields><extLst><ext uri="{{E0511CE5-2420-4E05-9A11-511CE5000255}}" xmlns:eo="urn:consorsoffice:spreadsheet:pivots:1.0"><eo:pivot hasHeader="1">{inner}</eo:pivot></ext></extLst></pivotTableDefinition>"#
    )
    .into_bytes()
}

fn minimal_pivot_workbook(pivot_xml: Vec<u8>) -> Vec<u8> {
    ZipArchiveCodec::pack_compressed(&[
        ("xl/workbook.xml".to_string(), br#"<?xml version="1.0"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="S1" sheetId="1" r:id="rId1"/></sheets><pivotCaches><pivotCache cacheId="1" r:id="rIdPC1"/></pivotCaches></workbook>"#.to_vec()),
        ("xl/_rels/workbook.xml.rels".to_string(), br#"<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rIdPC1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/pivotCacheDefinition" Target="pivotCache/pivotCacheDefinition1.xml"/></Relationships>"#.to_vec()),
        ("xl/worksheets/sheet1.xml".to_string(), br#"<?xml version="1.0"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData/></worksheet>"#.to_vec()),
        ("xl/worksheets/_rels/sheet1.xml.rels".to_string(), br#"<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rIdPT1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/pivotTable" Target="../pivotTables/pivotTable1.xml"/></Relationships>"#.to_vec()),
        ("xl/pivotCache/pivotCacheDefinition1.xml".to_string(), br#"<?xml version="1.0"?><pivotCacheDefinition xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><cacheSource type="worksheet"><worksheetSource ref="A1:B2" sheet="S1"/></cacheSource><cacheFields count="2"><cacheField name="A"/><cacheField name="B"/></cacheFields></pivotCacheDefinition>"#.to_vec()),
        ("xl/pivotTables/pivotTable1.xml".to_string(), pivot_xml),
    ])
    .unwrap()
}

#[test]
fn layout_options_retention_and_collapse_round_trip_through_xlsx() {
    let mut pivot = sample_pivot("모든 옵션 피벗");
    pivot.layout = PivotLayout {
        subtotals: "bottom".to_string(),
        include_filtered: true,
        grand_totals: "rows".to_string(),
        report_layout: "tabular".to_string(),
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
        save_source_data: true,
        enable_show_details: false,
        refresh_on_open: false,
        retain_deleted_items: true,
        items_to_retain: "automatic".to_string(),
        enable_edit_in_value_area: true,
        alt_title: "지역별 매출".to_string(),
        alt_description: "첫째 줄\n둘째 줄".to_string(),
    };
    pivot.item_cache = vec![vec!["서울".to_string()], vec!["대구".to_string()]];
    pivot.collapsed = vec!["[\"서울\"]".to_string()];
    let bytes = pack_pivot_xlsx(pivot.clone()).unwrap();
    let entries = ZipArchiveCodec::unpack(&bytes, &ZipSecurityPolicy::default()).unwrap();
    let xml = std::str::from_utf8(
        &entries
            .iter()
            .find(|e| e.path == "xl/pivotTables/pivotTable1.xml")
            .unwrap()
            .data,
    )
    .unwrap();
    assert!(xml.contains("<eo:layout subtotals=\"bottom\" includeFiltered=\"1\" grandTotals=\"rows\" reportLayout=\"tabular\" repeatLabels=\"1\" blankRows=\"1\"/>"), "{xml}");
    assert!(xml.contains("<eo:itemCache>"), "{xml}");
    assert!(xml.contains("<eo:collapsed>"), "{xml}");
    assert!(xml.contains("altTitle=\"지역별 매출\""), "{xml}");
    assert!(xml.contains("indent=\"3\""), "{xml}");

    let (_, out) = OoxmlCodec::unpack_xlsx_with_styling(&bytes).unwrap();
    assert_eq!(out[0].1.pivots_rejected, 0);
    let back = &out[0].1.pivots[0];
    assert_eq!(back.layout, pivot.layout);
    assert_eq!(back.options, pivot.options);
    assert_eq!(back.item_cache, pivot.item_cache);
    assert_eq!(back.collapsed, pivot.collapsed);
}

#[test]
fn default_pivot_omits_extension_elements_and_alt_only_keeps_its_two_attributes() {
    let bytes = pack_pivot_xlsx(sample_pivot("기본 피벗")).unwrap();
    let entries = ZipArchiveCodec::unpack(&bytes, &ZipSecurityPolicy::default()).unwrap();
    let xml = std::str::from_utf8(
        &entries
            .iter()
            .find(|e| e.path == "xl/pivotTables/pivotTable1.xml")
            .unwrap()
            .data,
    )
    .unwrap();
    for tag in ["eo:layout", "eo:options", "eo:itemCache", "eo:collapsed"] {
        assert!(!xml.contains(tag), "{tag} missing expectation: {xml}");
    }

    let mut alt = sample_pivot("대체 텍스트");
    alt.options.alt_title = "제목".to_string();
    alt.options.alt_description = "설명".to_string();
    let bytes = pack_pivot_xlsx(alt).unwrap();
    let entries = ZipArchiveCodec::unpack(&bytes, &ZipSecurityPolicy::default()).unwrap();
    let xml = std::str::from_utf8(
        &entries
            .iter()
            .find(|e| e.path == "xl/pivotTables/pivotTable1.xml")
            .unwrap()
            .data,
    )
    .unwrap();
    assert!(
        xml.contains(r#"<eo:options altTitle="제목" altDescription="설명" nativeSnapshot=""/>"#),
        "{xml}"
    );
}

#[test]
fn invalid_layout_and_option_values_fail_closed_on_pack() {
    let mut invalid_layout = sample_pivot("잘못된 레이아웃");
    invalid_layout.layout.subtotals = "middle".to_string();
    assert!(matches!(
        pack_pivot_xlsx(invalid_layout),
        Err(ConsorsOfficeError::InvalidArgument(_))
    ));

    let mut invalid_grand = sample_pivot("잘못된 총합계");
    invalid_grand.layout.grand_totals = "none".to_string();
    assert!(matches!(
        pack_pivot_xlsx(invalid_grand),
        Err(ConsorsOfficeError::InvalidArgument(_))
    ));

    let mut invalid_display = sample_pivot("잘못된 표시");
    invalid_display.options.filter_area_display = "diagonal".to_string();
    assert!(matches!(
        pack_pivot_xlsx(invalid_display),
        Err(ConsorsOfficeError::InvalidArgument(_))
    ));

    let mut invalid_sort = sample_pivot("잘못된 정렬");
    invalid_sort.options.field_list_sort = "random".to_string();
    assert!(matches!(
        pack_pivot_xlsx(invalid_sort),
        Err(ConsorsOfficeError::InvalidArgument(_))
    ));

    let mut invalid_retain = sample_pivot("잘못된 유지");
    invalid_retain.options.items_to_retain = "forever".to_string();
    assert!(matches!(
        pack_pivot_xlsx(invalid_retain),
        Err(ConsorsOfficeError::InvalidArgument(_))
    ));

    let mut indent = sample_pivot("들여쓰기 초과");
    indent.options.indent = 251;
    assert!(matches!(
        pack_pivot_xlsx(indent),
        Err(ConsorsOfficeError::InvalidArgument(_))
    ));

    let mut per_column = sample_pivot("필터 필드 초과");
    per_column.options.filter_fields_per_column = 1001;
    assert!(matches!(
        pack_pivot_xlsx(per_column),
        Err(ConsorsOfficeError::InvalidArgument(_))
    ));

    let mut error_text = sample_pivot("오류 값 초과");
    error_text.options.error_value = "a".repeat(MAX_PIVOT_TEXT_BYTES + 1);
    assert!(matches!(
        pack_pivot_xlsx(error_text),
        Err(ConsorsOfficeError::ResourceBudgetExceeded(_))
    ));

    let mut blank_text = sample_pivot("빈 셀 값 제어");
    blank_text.options.blank_cell_value = "a\u{1}b".to_string();
    assert!(matches!(
        pack_pivot_xlsx(blank_text),
        Err(ConsorsOfficeError::InvalidArgument(_))
    ));
}

#[test]
fn retention_and_collapse_budgets_fail_closed_on_pack() {
    let mut too_many_cache = sample_pivot("항목 캐시 초과");
    too_many_cache.item_cache = vec![vec!["x".to_string()]; MAX_PIVOT_ITEM_CACHE + 1];
    assert!(matches!(
        pack_pivot_xlsx(too_many_cache),
        Err(ConsorsOfficeError::ResourceBudgetExceeded(_))
    ));

    let mut tuple_fields = sample_pivot("항목 필드 초과");
    tuple_fields.item_cache = vec![vec!["x".to_string(); MAX_PIVOT_AXIS_FIELDS + 1]];
    assert!(matches!(
        pack_pivot_xlsx(tuple_fields),
        Err(ConsorsOfficeError::ResourceBudgetExceeded(_))
    ));

    let mut too_many_collapsed = sample_pivot("접기 초과");
    too_many_collapsed.collapsed = vec!["[\"x\"]".to_string(); MAX_PIVOT_COLLAPSED + 1];
    assert!(matches!(
        pack_pivot_xlsx(too_many_collapsed),
        Err(ConsorsOfficeError::ResourceBudgetExceeded(_))
    ));
}

#[test]
fn hostile_extension_attributes_reject_the_pivot_on_read() {
    let bad_layout = minimal_pivot_workbook(pivot_xml(r#"<eo:layout subtotals="middle"/>"#));
    let (_, out) = OoxmlCodec::unpack_xlsx_with_styling(&bad_layout).unwrap();
    assert_eq!(out[0].1.pivots_rejected, 1);
    assert!(out[0].1.pivots.is_empty());

    let bad_display =
        minimal_pivot_workbook(pivot_xml(r#"<eo:options filterAreaDisplay="diagonal"/>"#));
    let (_, out) = OoxmlCodec::unpack_xlsx_with_styling(&bad_display).unwrap();
    assert_eq!(out[0].1.pivots_rejected, 1);

    let bad_indent = minimal_pivot_workbook(pivot_xml(r#"<eo:options indent="251"/>"#));
    let (_, out) = OoxmlCodec::unpack_xlsx_with_styling(&bad_indent).unwrap();
    assert_eq!(out[0].1.pivots_rejected, 1);

    let bad_bool = minimal_pivot_workbook(pivot_xml(r#"<eo:options mergeLabels="maybe"/>"#));
    let (_, out) = OoxmlCodec::unpack_xlsx_with_styling(&bad_bool).unwrap();
    assert_eq!(out[0].1.pivots_rejected, 1);

    let long_error = "a".repeat(MAX_PIVOT_TEXT_BYTES + 1);
    let over = minimal_pivot_workbook(pivot_xml(&format!(
        r#"<eo:options errorValue="{long_error}"/>"#
    )));
    let (_, out) = OoxmlCodec::unpack_xlsx_with_styling(&over).unwrap();
    assert_eq!(out[0].1.pivots_rejected, 1);

    let partial = minimal_pivot_workbook(pivot_xml(
        r#"<eo:layout reportLayout="outline"/><eo:options indent="5"/>"#,
    ));
    let (_, out) = OoxmlCodec::unpack_xlsx_with_styling(&partial).unwrap();
    assert_eq!(out[0].1.pivots_rejected, 0);
    let pivot = &out[0].1.pivots[0];
    assert_eq!(pivot.layout.report_layout, "outline");
    assert_eq!(pivot.layout.subtotals, "top");
    assert_eq!(pivot.options.indent, 5);
    assert!(pivot.options.preserve_formatting);
}

#[test]
fn save_source_data_and_refresh_on_open_drive_the_xlsx_cache_flags() {
    let mut off = sample_pivot("저장 안 함");
    off.options.save_source_data = false;
    off.options.refresh_on_open = false;
    let bytes = pack_pivot_xlsx(off).unwrap();
    let entries = ZipArchiveCodec::unpack(&bytes, &ZipSecurityPolicy::default()).unwrap();
    assert!(!entries
        .iter()
        .any(|e| e.path == "xl/pivotCache/pivotCacheRecords1.xml"));
    assert!(!entries
        .iter()
        .any(|e| e.path == "xl/pivotCache/_rels/pivotCacheDefinition1.xml.rels"));
    let def = std::str::from_utf8(
        &entries
            .iter()
            .find(|e| e.path == "xl/pivotCache/pivotCacheDefinition1.xml")
            .unwrap()
            .data,
    )
    .unwrap();
    assert!(def.contains("saveData=\"0\""), "{def}");
    assert!(def.contains("refreshOnLoad=\"0\""), "{def}");
    assert!(!def.contains("rIdPCR1"), "{def}");
    let ct = std::str::from_utf8(
        &entries
            .iter()
            .find(|e| e.path == "[Content_Types].xml")
            .unwrap()
            .data,
    )
    .unwrap();
    assert!(!ct.contains("pivotCacheRecords+xml"), "{ct}");
    let (_, out) = OoxmlCodec::unpack_xlsx_with_styling(&bytes).unwrap();
    assert!(!out[0].1.pivots[0].options.save_source_data);
    assert!(!out[0].1.pivots[0].options.refresh_on_open);

    let keep = sample_pivot("보존");
    let mut drop = sample_pivot("저장 안 함");
    drop.location = CellBox::parse("H1:J4").unwrap();
    drop.options.save_source_data = false;
    let st = SheetStyling {
        pivots: vec![keep, drop],
        ..SheetStyling::default()
    };
    let bytes =
        OoxmlCodec::pack_xlsx_multi_styled(&sample_sheets(), &[], &[st, SheetStyling::default()])
            .unwrap();
    let entries = ZipArchiveCodec::unpack(&bytes, &ZipSecurityPolicy::default()).unwrap();
    assert!(entries
        .iter()
        .any(|e| e.path == "xl/pivotCache/pivotCacheRecords1.xml"));
}
