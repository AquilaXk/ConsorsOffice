//! PD-1175: Pivot table alternative text options survive XLSX `eo:options` round-trip,
//! enforce byte limits and fail closed on over-limit, control-character and invalid-encoding input.

use consorsoffice_formats::{
    CellBox, ConsorsOfficeError, OdsUnpacked, OoxmlCodec, PivotAggKind, PivotTableOptions,
    PivotValueField, SheetPivotTable, SheetStyling, ZipArchiveCodec, ZipSecurityPolicy,
    MAX_PIVOT_ALT_DESCRIPTION_BYTES, MAX_PIVOT_ALT_TITLE_BYTES,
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
        layout: Default::default(),
        options: PivotTableOptions::default(),
        item_cache: Vec::new(),
        collapsed: Vec::new(),
    }
}

fn pack_pivot_xlsx(pivot: SheetPivotTable) -> Vec<u8> {
    let mut st = SheetStyling::default();
    st.pivots.push(pivot);
    OoxmlCodec::pack_xlsx_multi_styled(&sample_sheets(), &[], &[st, SheetStyling::default()])
        .unwrap()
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

fn pivot_xml(inner: &str) -> Vec<u8> {
    format!(
        r#"<?xml version="1.0"?><pivotTableDefinition xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" name="P" cacheId="1"><location ref="D1:E3"/><rowFields count="1"><field x="0"/></rowFields><dataFields count="1"><dataField name="V" fld="1"/></dataFields><extLst><ext uri="{{E0511CE5-2420-4E05-9A11-511CE5000255}}" xmlns:eo="urn:consorsoffice:spreadsheet:pivots:1.0"><eo:pivot hasHeader="1">{inner}</eo:pivot></ext></extLst></pivotTableDefinition>"#
    )
    .into_bytes()
}

#[test]
fn alt_text_round_trips_through_xlsx_without_affecting_default_pivots() {
    let mut pivot = sample_pivot("대체 텍스트 피벗");
    pivot.options = PivotTableOptions {
        alt_title: "지역별 매출 & <요약> \"A\"".to_string(),
        alt_description: "첫째 줄\r\n둘째 줄\n& \"인용\"".to_string(),
        ..PivotTableOptions::default()
    };
    let bytes = pack_pivot_xlsx(pivot);

    let entries = ZipArchiveCodec::unpack(&bytes, &ZipSecurityPolicy::default()).unwrap();
    let xml = std::str::from_utf8(
        &entries
            .iter()
            .find(|e| e.path == "xl/pivotTables/pivotTable1.xml")
            .unwrap()
            .data,
    )
    .unwrap();
    assert!(xml.contains(
        r#"<eo:options altTitle="지역별 매출 &amp; &lt;요약&gt; &quot;A&quot;" altDescription="첫째 줄&#10;둘째 줄&#10;&amp; &quot;인용&quot;" nativeSnapshot=""/>"#
    ), "{xml}");

    let (_, out_st) = OoxmlCodec::unpack_xlsx_with_styling(&bytes).unwrap();
    assert_eq!(out_st[0].1.pivots_rejected, 0);
    let out = &out_st[0].1.pivots[0].options;
    assert_eq!(out.alt_title, "지역별 매출 & <요약> \"A\"");
    assert_eq!(out.alt_description, "첫째 줄\n둘째 줄\n& \"인용\"");

    let plain = pack_pivot_xlsx(sample_pivot("기본 피벗"));
    let plain_entries = ZipArchiveCodec::unpack(&plain, &ZipSecurityPolicy::default()).unwrap();
    let plain_xml = std::str::from_utf8(
        &plain_entries
            .iter()
            .find(|e| e.path == "xl/pivotTables/pivotTable1.xml")
            .unwrap()
            .data,
    )
    .unwrap();
    assert!(!plain_xml.contains("eo:options"), "{plain_xml}");
    let (_, plain_out) = OoxmlCodec::unpack_xlsx_with_styling(&plain).unwrap();
    assert_eq!(
        plain_out[0].1.pivots[0].options,
        PivotTableOptions::default()
    );
}

#[test]
fn alt_text_accepts_exact_byte_limits_and_refuses_over_limit_or_control_input() {
    let mut at_title_limit = sample_pivot("제목 경계");
    at_title_limit.options.alt_title = "a".repeat(MAX_PIVOT_ALT_TITLE_BYTES);
    let bytes = pack_pivot_xlsx(at_title_limit);
    let (_, out) = OoxmlCodec::unpack_xlsx_with_styling(&bytes).unwrap();
    assert_eq!(
        out[0].1.pivots[0].options.alt_title.len(),
        MAX_PIVOT_ALT_TITLE_BYTES
    );

    let mut over_title = sample_pivot("제목 초과");
    over_title.options.alt_title = "a".repeat(MAX_PIVOT_ALT_TITLE_BYTES + 1);
    let mut st = SheetStyling::default();
    st.pivots.push(over_title);
    assert!(matches!(
        OoxmlCodec::pack_xlsx_multi_styled(&sample_sheets(), &[], &[st, SheetStyling::default()]),
        Err(ConsorsOfficeError::ResourceBudgetExceeded(_))
    ));

    let mut at_description_limit = sample_pivot("설명 경계");
    at_description_limit.options.alt_description = "a".repeat(MAX_PIVOT_ALT_DESCRIPTION_BYTES);
    let bytes = pack_pivot_xlsx(at_description_limit);
    let (_, out) = OoxmlCodec::unpack_xlsx_with_styling(&bytes).unwrap();
    assert_eq!(
        out[0].1.pivots[0].options.alt_description.len(),
        MAX_PIVOT_ALT_DESCRIPTION_BYTES
    );

    let mut over_description = sample_pivot("설명 초과");
    over_description.options.alt_description = "a".repeat(MAX_PIVOT_ALT_DESCRIPTION_BYTES + 1);
    let mut st = SheetStyling::default();
    st.pivots.push(over_description);
    assert!(matches!(
        OoxmlCodec::pack_xlsx_multi_styled(&sample_sheets(), &[], &[st, SheetStyling::default()]),
        Err(ConsorsOfficeError::ResourceBudgetExceeded(_))
    ));

    let mut control_title = sample_pivot("제어 제목");
    control_title.options.alt_title = "a\u{1}b".to_string();
    let mut st = SheetStyling::default();
    st.pivots.push(control_title);
    assert!(matches!(
        OoxmlCodec::pack_xlsx_multi_styled(&sample_sheets(), &[], &[st, SheetStyling::default()]),
        Err(ConsorsOfficeError::InvalidArgument(_))
    ));

    let mut control_description = sample_pivot("제어 설명");
    control_description.options.alt_description = "a\u{1}b".to_string();
    let mut st = SheetStyling::default();
    st.pivots.push(control_description);
    assert!(matches!(
        OoxmlCodec::pack_xlsx_multi_styled(&sample_sheets(), &[], &[st, SheetStyling::default()]),
        Err(ConsorsOfficeError::InvalidArgument(_))
    ));
}

#[test]
fn xlsx_alt_text_missing_attributes_default_and_hostile_values_reject_the_pivot() {
    let only_title = minimal_pivot_workbook(pivot_xml(r#"<eo:options altTitle="제목만"/>"#));
    let (_, out) = OoxmlCodec::unpack_xlsx_with_styling(&only_title).unwrap();
    assert_eq!(out[0].1.pivots_rejected, 0);
    assert_eq!(out[0].1.pivots[0].options.alt_title, "제목만");
    assert_eq!(out[0].1.pivots[0].options.alt_description, "");

    let none = minimal_pivot_workbook(pivot_xml(""));
    let (_, out) = OoxmlCodec::unpack_xlsx_with_styling(&none).unwrap();
    assert_eq!(out[0].1.pivots_rejected, 0);
    assert_eq!(out[0].1.pivots[0].options, PivotTableOptions::default());

    let long_title = "a".repeat(MAX_PIVOT_ALT_TITLE_BYTES + 1);
    let over = minimal_pivot_workbook(pivot_xml(&format!(
        r#"<eo:options altTitle="{long_title}"/>"#
    )));
    let (_, out) = OoxmlCodec::unpack_xlsx_with_styling(&over).unwrap();
    assert_eq!(out[0].1.pivots_rejected, 1);
    assert!(out[0].1.pivots.is_empty());

    let long_description = "a".repeat(MAX_PIVOT_ALT_DESCRIPTION_BYTES + 1);
    let over_desc = minimal_pivot_workbook(pivot_xml(&format!(
        r#"<eo:options altTitle="ok" altDescription="{long_description}"/>"#
    )));
    let (_, out) = OoxmlCodec::unpack_xlsx_with_styling(&over_desc).unwrap();
    assert_eq!(out[0].1.pivots_rejected, 1);
    assert!(out[0].1.pivots.is_empty());

    let control = minimal_pivot_workbook(pivot_xml("<eo:options altTitle=\"a\u{1}b\"/>"));
    let (_, out) = OoxmlCodec::unpack_xlsx_with_styling(&control).unwrap();
    assert_eq!(out[0].1.pivots_rejected, 1);
    assert!(out[0].1.pivots.is_empty());

    let mut broken_utf8 = pivot_xml(r#"<eo:options altTitle="손상"/>"#);
    broken_utf8.extend_from_slice(&[0xff, 0xfe]);
    let invalid = minimal_pivot_workbook(broken_utf8);
    assert!(
        OoxmlCodec::unpack_xlsx_with_styling(&invalid).is_err(),
        "invalid UTF-8 in the pivot XML part fails closed"
    );
}
