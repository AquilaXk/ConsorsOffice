//! PD-1180: `eo:options` records a `nativeSnapshot` of the native attributes it wrote so a later
//! external change to a native `pivotTableDefinition` / `pivotField` attribute is detected and
//! applied on read, while legacy files without the snapshot keep the eo-priority rule.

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
                (0, 1, "월".to_string()),
                (0, 2, "매출".to_string()),
                (1, 0, "서울".to_string()),
                (1, 1, "1월".to_string()),
                (1, 2, "100".to_string()),
                (2, 0, "부산".to_string()),
                (2, 1, "2월".to_string()),
                (2, 2, "200".to_string()),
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
        source_range: "A1:C3".to_string(),
        source_table: None,
        has_header: true,
        location: CellBox::parse("E1:H6").unwrap(),
        field_names: vec!["지역".to_string(), "월".to_string(), "매출".to_string()],
        row_fields: vec![0],
        col_fields: vec![],
        filter_fields: vec![],
        value_fields: vec![PivotValueField {
            col: 2,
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

fn replace_part(bytes: &[u8], path: &str, edit: impl FnOnce(&str) -> String) -> Vec<u8> {
    let entries = ZipArchiveCodec::unpack(bytes, &ZipSecurityPolicy::default()).unwrap();
    let mut edit = Some(edit);
    let mut parts: Vec<(String, Vec<u8>)> = Vec::with_capacity(entries.len());
    for entry in entries {
        let data = if entry.path == path {
            let text = String::from_utf8(entry.data).unwrap();
            let edit = edit.take().expect("target part appears once");
            edit(&text).into_bytes()
        } else {
            entry.data
        };
        parts.push((entry.path, data));
    }
    ZipArchiveCodec::pack_compressed(&parts).unwrap()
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

fn eo_options_pivot(extra_root: &str, eo_attrs: &str) -> String {
    format!(
        r#"<?xml version="1.0"?><pivotTableDefinition xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" name="P" cacheId="1" {extra_root}><location ref="D1:F4"/><pivotFields count="3"><pivotField axis="axisRow" showAll="0"/><pivotField axis="axisCol" showAll="0"/><pivotField axis="axisPage" showAll="0"/></pivotFields><rowFields count="1"><field x="0"/></rowFields><colFields count="1"><field x="1"/></colFields><pageFields count="1"><pageField fld="2" hier="-1"/></pageFields><dataFields count="1"><dataField name="V" fld="2" subtotal="sum" baseField="0" baseItem="0"/></dataFields><extLst><ext uri="{{E0511CE5-2420-4E05-9A11-511CE5000255}}" xmlns:eo="urn:consorsoffice:spreadsheet:pivots:1.0"><eo:pivot hasHeader="1"><eo:options {eo_attrs}/></eo:pivot></ext></extLst></pivotTableDefinition>"#
    )
}

#[test]
fn external_native_showdrill_edit_and_removal_detected_through_native_snapshot() {
    let mut pivot = sample_pivot("스냅샷");
    pivot.options = PivotTableOptions {
        indent: 3,
        show_expand_collapse: false,
        alt_title: "제목".to_string(),
        ..PivotTableOptions::default()
    };
    let bytes = pack_pivot_xlsx(pivot);
    let path = "xl/pivotTables/pivotTable1.xml";
    let xml = part_text(&bytes, path);
    assert!(xml.contains("nativeSnapshot=\""), "{xml}");
    assert!(xml.contains(r#"showDrill="0""#), "{xml}");

    let changed = replace_part(&bytes, path, |text| {
        text.replace(r#"showDrill="0""#, r#"showDrill="1""#)
    });
    let (_, out) = OoxmlCodec::unpack_xlsx_with_styling(&changed).unwrap();
    assert_eq!(out[0].1.pivots_rejected, 0);
    let options = &out[0].1.pivots[0].options;
    assert!(
        options.show_expand_collapse,
        "external native showDrill change wins over the eo value"
    );
    assert_eq!(
        options.indent, 3,
        "unchanged mapped value keeps the eo model"
    );
    assert_eq!(options.alt_title, "제목", "eo-only option survives");

    let removed = replace_part(&bytes, path, |text| text.replace(r#" showDrill="0""#, ""));
    let (_, out) = OoxmlCodec::unpack_xlsx_with_styling(&removed).unwrap();
    assert_eq!(out[0].1.pivots_rejected, 0);
    assert!(
        out[0].1.pivots[0].options.show_expand_collapse,
        "removing the native attribute resets it to the native default"
    );
    assert_eq!(out[0].1.pivots[0].options.indent, 3);
}

#[test]
fn external_native_indent_and_boolean_reset_changes_apply() {
    let mut pivot = sample_pivot("스냅샷2");
    pivot.options = PivotTableOptions {
        indent: 3,
        preserve_formatting: false,
        error_value: "오류값".to_string(),
        show_error_value: true,
        ..PivotTableOptions::default()
    };
    let bytes = pack_pivot_xlsx(pivot);
    let path = "xl/pivotTables/pivotTable1.xml";
    let changed = replace_part(&bytes, path, |text| {
        text.replace(r#"indent="3""#, r#"indent="7""#)
            .replace(r#"preserveFormatting="0""#, "")
    });
    let (_, out) = OoxmlCodec::unpack_xlsx_with_styling(&changed).unwrap();
    assert_eq!(out[0].1.pivots_rejected, 0);
    let options = &out[0].1.pivots[0].options;
    assert_eq!(options.indent, 7, "external indent change wins");
    assert!(
        options.preserve_formatting,
        "external removal back to the native default wins"
    );
    assert!(options.show_error_value);
    assert_eq!(
        options.error_value, "오류값",
        "unchanged caption keeps eo model"
    );
}

#[test]
fn external_showall_change_is_detected_per_axis() {
    let mut pivot = sample_pivot("스냅샷3");
    pivot.col_fields = vec![1];
    pivot.options = PivotTableOptions {
        show_items_no_data_rows: true,
        show_items_no_data_columns: true,
        ..PivotTableOptions::default()
    };
    let bytes = pack_pivot_xlsx(pivot);
    let path = "xl/pivotTables/pivotTable1.xml";
    let xml = part_text(&bytes, path);
    assert!(xml.contains(r#"axis="axisRow" showAll="1""#), "{xml}");
    assert!(xml.contains(r#"axis="axisCol" showAll="1""#), "{xml}");

    let rows_off = replace_part(&bytes, path, |text| {
        text.replace(
            r#"axis="axisRow" showAll="1""#,
            r#"axis="axisRow" showAll="0""#,
        )
    });
    let (_, out) = OoxmlCodec::unpack_xlsx_with_styling(&rows_off).unwrap();
    assert_eq!(out[0].1.pivots_rejected, 0);
    let options = &out[0].1.pivots[0].options;
    assert!(
        !options.show_items_no_data_rows,
        "external row showAll change wins"
    );
    assert!(
        options.show_items_no_data_columns,
        "unchanged column showAll keeps the eo value"
    );

    let cols_off = replace_part(&bytes, path, |text| {
        text.replace(
            r#"axis="axisCol" showAll="1""#,
            r#"axis="axisCol" showAll="0""#,
        )
    });
    let (_, out) = OoxmlCodec::unpack_xlsx_with_styling(&cols_off).unwrap();
    assert_eq!(out[0].1.pivots_rejected, 0);
    let options = &out[0].1.pivots[0].options;
    assert!(options.show_items_no_data_rows);
    assert!(
        !options.show_items_no_data_columns,
        "external column showAll change wins"
    );
}

#[test]
fn eo_only_file_snapshot_detects_new_native_override() {
    let mut pivot = sample_pivot("대체텍스트만");
    pivot.options = PivotTableOptions {
        alt_title: "제목만".to_string(),
        ..PivotTableOptions::default()
    };
    let bytes = pack_pivot_xlsx(pivot);
    let path = "xl/pivotTables/pivotTable1.xml";
    let xml = part_text(&bytes, path);
    assert!(xml.contains(r#"nativeSnapshot="""#), "{xml}");

    let changed = replace_part(&bytes, path, |text| {
        text.replacen(r#"outline="0""#, r#"outline="0" showDrill="0""#, 1)
    });
    let (_, out) = OoxmlCodec::unpack_xlsx_with_styling(&changed).unwrap();
    assert_eq!(out[0].1.pivots_rejected, 0);
    let options = &out[0].1.pivots[0].options;
    assert!(
        !options.show_expand_collapse,
        "a native attribute added by another editor is detected against the empty snapshot"
    );
    assert_eq!(options.alt_title, "제목만");
}

#[test]
fn malformed_native_snapshot_rejects_the_pivot() {
    for bad in [
        r#"indent="3" nativeSnapshot="bogus""#,
        r#"indent="3" nativeSnapshot="unknown=1""#,
        r#"indent="3" nativeSnapshot="indent=abc""#,
        r#"indent="3" nativeSnapshot="showExpandCollapse=yes""#,
        r#"indent="3" nativeSnapshot="indent=3;indent=4""#,
        r#"indent="3" nativeSnapshot="indent=3;""#,
    ] {
        let workbook = minimal_pivot_workbook(&eo_options_pivot("", bad));
        let (_, out) = OoxmlCodec::unpack_xlsx_with_styling(&workbook).unwrap();
        assert_eq!(
            out[0].1.pivots_rejected, 1,
            "malformed snapshot should reject: {bad}"
        );
    }
}

#[test]
fn valid_snapshot_keeps_unchanged_eo_values_and_rejects_legacy_priority_change() {
    let workbook = minimal_pivot_workbook(&eo_options_pivot(
        r#"showDrill="0""#,
        r#"showExpandCollapse="0" nativeSnapshot="showExpandCollapse=0""#,
    ));
    let (_, out) = OoxmlCodec::unpack_xlsx_with_styling(&workbook).unwrap();
    assert_eq!(out[0].1.pivots_rejected, 0);
    assert!(
        !out[0].1.pivots[0].options.show_expand_collapse,
        "native showDrill matches the snapshot, so the eo value stays"
    );

    let changed = minimal_pivot_workbook(&eo_options_pivot(
        r#"showDrill="1""#,
        r#"showExpandCollapse="0" nativeSnapshot="showExpandCollapse=0""#,
    ));
    let (_, out) = OoxmlCodec::unpack_xlsx_with_styling(&changed).unwrap();
    assert_eq!(out[0].1.pivots_rejected, 0);
    assert!(
        out[0].1.pivots[0].options.show_expand_collapse,
        "native showDrill differs from the snapshot, so the external change wins"
    );

    let legacy = minimal_pivot_workbook(&eo_options_pivot(
        r#"showDrill="0""#,
        r#"showExpandCollapse="1""#,
    ));
    let (_, out) = OoxmlCodec::unpack_xlsx_with_styling(&legacy).unwrap();
    assert_eq!(out[0].1.pivots_rejected, 0);
    assert!(
        out[0].1.pivots[0].options.show_expand_collapse,
        "legacy eo:options without snapshot keeps eo priority"
    );
}
