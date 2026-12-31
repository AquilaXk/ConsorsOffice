//! PD-1178: Pivot layout, option set, retained items and collapsed groups survive the structured
//! save/decode JSON contract, and the pivot engine honors `includeFiltered` with present/subtotal metadata.

use consorsoffice_app::ConsorsOfficeIpcRouter;
use consorsoffice_formats::{ConsorsOfficeError, StrictJsonValue};

fn parse_obj(json: &str) -> Vec<(String, StrictJsonValue)> {
    match StrictJsonValue::parse(json).expect("valid JSON response") {
        StrictJsonValue::Object(entries) => entries,
        other => panic!("expected root JSON object, got {other:?}"),
    }
}

fn field<'a>(entries: &'a [(String, StrictJsonValue)], key: &str) -> &'a StrictJsonValue {
    StrictJsonValue::get_field(entries, key)
        .unwrap_or_else(|| panic!("missing JSON field '{key}' in {entries:?}"))
}

fn as_f64(value: &StrictJsonValue) -> Option<f64> {
    match value {
        StrictJsonValue::Number(s) => s.parse::<f64>().ok(),
        _ => None,
    }
}

fn save_request(pivot_extra: &str) -> String {
    format!(
        r#"{{
        "targetFormat": "xlsx",
        "title": "피벗 옵션",
        "sheets": [
            {{
                "name": "데이터",
                "cells": [
                    {{"ref": "A1", "raw": "지역"}},
                    {{"ref": "B1", "raw": "분기"}},
                    {{"ref": "C1", "raw": "매출"}},
                    {{"ref": "A2", "raw": "서울"}},
                    {{"ref": "B2", "raw": "1Q"}},
                    {{"ref": "C2", "raw": "500"}},
                    {{"ref": "A3", "raw": "부산"}},
                    {{"ref": "B3", "raw": "2Q"}},
                    {{"ref": "C3", "raw": "300"}}
                ]
            }},
            {{
                "name": "요약",
                "cells": [{{"ref": "A1", "raw": "요약"}}],
                "pivots": [{{
                    "name": "피벗 테이블1",
                    "cacheId": 1,
                    "sourceSheet": "데이터",
                    "sourceRange": "A1:C3",
                    "sourceTable": null,
                    "hasHeader": true,
                    "location": "B2:D6",
                    "fieldNames": ["지역", "분기", "매출"],
                    "rowFields": [0],
                    "colFields": [1],
                    "filterFields": [],
                    "valueFields": [{{"col": 2, "agg": "sum", "name": "합계:매출"}}],
                    "filters": [],
                    "slicers": []{pivot_extra}
                }}]
            }}
        ]
    }}"#
    )
}

fn decode_pivot(pivot_extra: &str) -> Vec<(String, StrictJsonValue)> {
    let saved =
        ConsorsOfficeIpcRouter::dispatch("convert_document_format", &save_request(pivot_extra))
            .expect("structured save succeeds");
    let b64 = field(&parse_obj(&saved), "convertedBase64")
        .as_str()
        .unwrap()
        .to_string();
    let dec_req =
        format!(r#"{{"action":"decode","fileName":"pivot.xlsx","sourceBase64":"{b64}"}}"#);
    let decoded = ConsorsOfficeIpcRouter::dispatch("convert_document_format", &dec_req).unwrap();
    let dec_obj = parse_obj(&decoded);
    let sheets = field(&dec_obj, "sheets").as_array().unwrap();
    let summary = sheets[1].as_object().unwrap();
    let pivots = field(summary, "pivots").as_array().unwrap();
    assert_eq!(pivots.len(), 1);
    pivots[0].as_object().unwrap().to_vec()
}

fn save_err(pivot_extra: &str) -> ConsorsOfficeError {
    ConsorsOfficeIpcRouter::dispatch("convert_document_format", &save_request(pivot_extra))
        .expect_err("hostile pivot options must fail closed")
}

#[test]
fn layout_options_retention_and_collapse_round_trip_through_structured_json() {
    let pivot = decode_pivot(
        r#",
        "itemCache": [["서울"], ["지원"]],
        "collapsed": ["[\"서울\"]"],
        "layout": {"subtotals": "bottom", "includeFiltered": true, "grandTotals": "rows", "reportLayout": "tabular", "repeatLabels": true, "blankRows": true},
        "options": {
            "mergeLabels": true, "indent": 3, "filterAreaDisplay": "columnFirst", "filterFieldsPerColumn": 2,
            "showErrorValue": true, "errorValue": "ER&R", "showBlankCells": false, "blankCellValue": "-",
            "autoFitColumns": true, "preserveFormatting": false, "showRowGrandTotals": false, "showColumnGrandTotals": false,
            "filterPageItemsSubtotals": true, "allowMultipleFilters": true, "useCustomLists": false,
            "showExpandCollapse": false, "showContextualTooltips": false, "showPropertiesInTooltips": false,
            "showFieldCaptions": false, "classicLayout": true, "showItemsNoDataRows": true, "showItemsNoDataColumns": true,
            "showLabelsNoField": false, "fieldListSort": "dataSource", "printExpandCollapse": true,
            "printRepeatRowLabels": true, "printTitles": true, "saveSourceData": false, "enableShowDetails": false,
            "refreshOnOpen": false, "retainDeletedItems": true, "itemsToRetain": "automatic", "enableEditInValueArea": true,
            "altTitle": "지역별 매출", "altDescription": "지역별 매출 요약입니다.\n둘째 줄"
        }"#,
    );
    assert_eq!(field(&pivot, "itemCache").as_array().unwrap().len(), 2);
    assert_eq!(
        field(&pivot, "collapsed").as_array().unwrap()[0].as_str(),
        Some("[\"서울\"]")
    );
    let layout = field(&pivot, "layout").as_object().unwrap();
    assert_eq!(field(layout, "subtotals").as_str(), Some("bottom"));
    assert_eq!(field(layout, "includeFiltered").as_bool(), Some(true));
    assert_eq!(field(layout, "grandTotals").as_str(), Some("rows"));
    assert_eq!(field(layout, "reportLayout").as_str(), Some("tabular"));
    assert_eq!(field(layout, "repeatLabels").as_bool(), Some(true));
    assert_eq!(field(layout, "blankRows").as_bool(), Some(true));
    let options = field(&pivot, "options").as_object().unwrap();
    assert_eq!(field(options, "mergeLabels").as_bool(), Some(true));
    assert_eq!(field(options, "indent").as_u64(), Some(3));
    assert_eq!(
        field(options, "filterAreaDisplay").as_str(),
        Some("columnFirst")
    );
    assert_eq!(field(options, "filterFieldsPerColumn").as_u64(), Some(2));
    assert_eq!(field(options, "showErrorValue").as_bool(), Some(true));
    assert_eq!(field(options, "errorValue").as_str(), Some("ER&R"));
    assert_eq!(field(options, "showBlankCells").as_bool(), Some(false));
    assert_eq!(field(options, "blankCellValue").as_str(), Some("-"));
    assert_eq!(field(options, "preserveFormatting").as_bool(), Some(false));
    assert_eq!(
        field(options, "showColumnGrandTotals").as_bool(),
        Some(false)
    );
    assert_eq!(field(options, "classicLayout").as_bool(), Some(true));
    assert_eq!(field(options, "fieldListSort").as_str(), Some("dataSource"));
    assert_eq!(field(options, "printTitles").as_bool(), Some(true));
    assert_eq!(field(options, "refreshOnOpen").as_bool(), Some(false));
    assert_eq!(field(options, "itemsToRetain").as_str(), Some("automatic"));
    assert_eq!(
        field(options, "enableEditInValueArea").as_bool(),
        Some(true)
    );
    assert_eq!(field(options, "altTitle").as_str(), Some("지역별 매출"));
    assert_eq!(
        field(options, "altDescription").as_str(),
        Some("지역별 매출 요약입니다.\n둘째 줄")
    );
}

#[test]
fn default_and_alt_only_options_keep_their_compact_json_shape() {
    for suffix in [
        "",
        r#", "options": {}"#,
        r#", "layout": {"subtotals": "top", "includeFiltered": false, "grandTotals": "rowsAndColumns", "reportLayout": "compact", "repeatLabels": false, "blankRows": false}"#,
    ] {
        let pivot = decode_pivot(suffix);
        assert!(
            StrictJsonValue::get_field(&pivot, "options").is_none(),
            "{suffix}"
        );
        assert!(
            StrictJsonValue::get_field(&pivot, "layout").is_none(),
            "{suffix}"
        );
    }

    let alt_only = decode_pivot(r#", "options": {"altTitle": "제목", "altDescription": "설명"}"#);
    let options = field(&alt_only, "options").as_object().unwrap();
    assert_eq!(options.len(), 2);
    assert_eq!(field(options, "altTitle").as_str(), Some("제목"));
    assert_eq!(field(options, "altDescription").as_str(), Some("설명"));

    let blank_title = decode_pivot(r#", "options": {"altTitle": "", "altDescription": "설명"}"#);
    let options = field(&blank_title, "options").as_object().unwrap();
    assert_eq!(field(options, "altTitle").as_str(), Some(""));
    assert_eq!(field(options, "altDescription").as_str(), Some("설명"));
}

#[test]
fn hostile_layout_options_and_retention_values_fail_closed() {
    for suffix in [
        r#", "layout": []"#,
        r#", "layout": {"subtotals": "middle"}"#,
        r#", "layout": {"grandTotals": "none"}"#,
        r#", "layout": {"reportLayout": "grid"}"#,
        r#", "layout": {"includeFiltered": "yes"}"#,
        r#", "options": {"filterAreaDisplay": "diagonal"}"#,
        r#", "options": {"fieldListSort": "random"}"#,
        r#", "options": {"itemsToRetain": "forever"}"#,
        r#", "options": {"indent": 251}"#,
        r#", "options": {"filterFieldsPerColumn": 1001}"#,
        r#", "options": {"indent": -1}"#,
        r#", "options": {"mergeLabels": "yes"}"#,
        r#", "options": {"showColumnGrandTotals": 1}"#,
        r#", "options": {"errorValue": "a\u0001b"}"#,
        r#", "options": {"blankCellValue": "a\u0007b"}"#,
        r#", "itemCache": "nope""#,
        r#", "itemCache": [["서울"], 7]"#,
        r#", "collapsed": "nope""#,
        r#", "collapsed": [7]"#,
    ] {
        assert!(
            matches!(save_err(suffix), ConsorsOfficeError::InvalidArgument(_)),
            "rejects {suffix}"
        );
    }

    let long_error = "a".repeat(513);
    assert!(matches!(
        save_err(&format!(r#", "options": {{"errorValue": "{long_error}"}}"#)),
        ConsorsOfficeError::ResourceBudgetExceeded(_)
    ));
}

#[test]
fn pivot_engine_reports_present_flags_and_subtotals_with_include_filtered() {
    let cells = [
        r#"{"cell":"A1","value":"지역"}"#,
        r#"{"cell":"B1","value":"품목"}"#,
        r#"{"cell":"C1","value":"수량"}"#,
        r#"{"cell":"A2","value":"서울"}"#,
        r#"{"cell":"B2","value":"사과"}"#,
        r#"{"cell":"C2","value":"10"}"#,
        r#"{"cell":"A3","value":"서울"}"#,
        r#"{"cell":"B3","value":"배"}"#,
        r#"{"cell":"C3","value":"20"}"#,
        r#"{"cell":"A4","value":"부산"}"#,
        r#"{"cell":"B4","value":"사과"}"#,
        r#"{"cell":"C4","value":"5"}"#,
        r#"{"cell":"A5","value":"부산"}"#,
        r#"{"cell":"B5","value":"배"}"#,
        r#"{"cell":"C5","value":"15"}"#,
    ]
    .join(",");
    let request = |include_filtered: bool| {
        format!(
            r#"{{
                "sessionAction":"pivot",
                "sheet":"S",
                "cells":[{cells}],
                "range":"A1:C5",
                "header":true,
                "rowFields":[0,1],
                "colFields":[],
                "filterFields":[],
                "valueFields":[{{"col":2,"agg":"sum"}}],
                "filters":[{{"col":0,"values":["서울"],"blank":false}}]{}
            }}"#,
            if include_filtered {
                r#", "includeFiltered": true"#
            } else {
                ""
            }
        )
    };

    let filtered =
        parse_obj(&ConsorsOfficeIpcRouter::dispatch("evaluate_sheet", &request(false)).unwrap());
    assert_eq!(
        as_f64(&field(&filtered, "valueGrandTotals").as_array().unwrap()[0]),
        Some(30.0)
    );
    let present = field(&filtered, "valuesPresent").as_array().unwrap();
    assert_eq!(present.len(), 2);
    assert_eq!(
        field(&filtered, "valueRowTotalsPresent")
            .as_array()
            .unwrap()
            .len(),
        2
    );
    assert_eq!(
        field(&filtered, "valueGrandTotalsPresent")
            .as_array()
            .unwrap()[0]
            .as_bool(),
        Some(true)
    );
    let sub_filtered = field(&filtered, "rowSubtotals").as_array().unwrap();
    assert_eq!(sub_filtered.len(), 1);
    let sub_filtered_groups = sub_filtered[0].as_array().unwrap();
    assert_eq!(sub_filtered_groups.len(), 1);
    assert_eq!(
        as_f64(
            &field(sub_filtered_groups[0].as_object().unwrap(), "totals")
                .as_array()
                .unwrap()[0],
        ),
        Some(30.0)
    );

    let included =
        parse_obj(&ConsorsOfficeIpcRouter::dispatch("evaluate_sheet", &request(true)).unwrap());
    assert_eq!(
        as_f64(&field(&included, "valueGrandTotals").as_array().unwrap()[0]),
        Some(50.0)
    );
    let groups = field(&included, "rowSubtotals").as_array().unwrap()[0]
        .as_array()
        .unwrap();
    assert_eq!(groups.len(), 2);
    let totals: Vec<(String, f64)> = groups
        .iter()
        .map(|g| {
            let obj = g.as_object().unwrap();
            let tuple = field(obj, "tuple").as_array().unwrap()[0]
                .as_str()
                .unwrap()
                .to_string();
            let total = as_f64(&field(obj, "totals").as_array().unwrap()[0]).unwrap();
            (tuple, total)
        })
        .collect();
    assert!(totals.contains(&("서울".to_string(), 30.0)), "{totals:?}");
    assert!(totals.contains(&("부산".to_string(), 20.0)), "{totals:?}");
}
