//! PD-1194: native HWP chart listing, data edit, snapshot/delta cache fields, and HWP/HWPX
//! export round-trip; engine boundaries (chart kind, nested containers) stay fail closed.

use consorsoffice_formats::hwp_engine::model::{
    ChartKind, ChartObject, InlineControl, Paragraph, Run, Table,
};
use consorsoffice_formats::hwp_engine::HwpEditorSession;
use consorsoffice_formats::hwp_engine::HwpUnit;
use serde_json::{json, Value};

fn data_of(session: &HwpEditorSession, index: usize) -> Value {
    serde_json::from_str(&session.get_chart_data_json(index)).expect("chart data json")
}

fn list_of(session: &HwpEditorSession) -> Value {
    serde_json::from_str(&session.list_charts_json()).expect("chart list json")
}

fn first_chart(session: &HwpEditorSession) -> Option<ChartObject> {
    for section in &session.editor().document().sections {
        for para in &section.paragraphs {
            for run in &para.runs {
                if let Some(InlineControl::Chart(chart)) = &run.control {
                    return Some((**chart).clone());
                }
            }
        }
    }
    None
}

fn insert_line_chart(session: &mut HwpEditorSession) {
    let spec = json!({
        "section": 0,
        "paragraph": 0,
        "title": "분기 실적 <&>",
        "kind": "line",
        "categories": ["1분기", "2분기", "3분기"],
        "series": [
            { "name": "매출", "values": [10.0, 20.5, 30.0] },
            { "name": "비용", "values": [4.0, 5.0, 6.0] }
        ],
        "widthMm": 110,
        "heightMm": 65
    });
    session
        .insert_chart_json(&spec.to_string())
        .expect("insert chart");
}

#[test]
fn chart_list_read_edit_and_snapshot_delta_cache_contract() {
    let mut session = HwpEditorSession::create_blank(Some("chart.hwp".to_string()));
    insert_line_chart(&mut session);

    let list = list_of(&session);
    assert_eq!(list["ok"], true);
    assert_eq!(
        list["charts"],
        json!([{ "index": 0, "section": 0, "paragraph": 0, "control": 0 }])
    );
    let data = data_of(&session, 0);
    assert_eq!(data["ok"], true);
    assert_eq!(data["chart"], 1);
    assert_eq!(data["plot"], "line");
    assert_eq!(data["axis"], "category");
    assert_eq!(data["labelsShared"], true);
    assert_eq!(data["labelsMultiLevel"], false);
    assert_eq!(data["labels"], json!(["1분기", "2분기", "3분기"]));
    assert_eq!(
        data["series"],
        json!([
            { "name": "매출", "values": ["10", "20.5", "30"] },
            { "name": "비용", "values": ["4", "5", "6"] }
        ])
    );

    // Snapshot and cache-sync deltas carry the chart enumeration for the studio selection cache.
    let snapshot = session.build_snapshot(0).expect("snapshot");
    assert_eq!(snapshot.charts.len(), 1);
    assert_eq!(snapshot.charts[0].index, 0);
    assert_eq!(snapshot.charts[0].paragraph, 0);
    assert_eq!(snapshot.charts[0].control, 0);
    let delta_cache = session.build_edit_turn_delta(None, 0, None, true);
    assert_eq!(
        delta_cache.charts.as_ref().map(Vec::len),
        Some(1),
        "cache-sync deltas include charts"
    );
    let delta_light = session.build_edit_turn_delta(None, 0, None, false);
    assert!(
        delta_light.charts.is_none(),
        "light deltas skip the chart scan"
    );

    // Structure edit: add a category row, rename a series and change values (all strings).
    let structured = json!({
        "labels": ["1분기", "2분기", "3분기", "4분기"],
        "series": [
            { "name": "매출액", "values": ["10", "20.5", "30", "42"] },
            { "name": "비용", "values": ["4", "5", "6", "7"] }
        ],
        "structure": true
    });
    let dry = data_of_edit(
        &mut session,
        0,
        &json!({ "dryRun": true, "labels": structured["labels"], "series": structured["series"], "structure": true }),
    );
    assert_eq!(dry["ok"], true);
    assert_eq!(dry["dryRun"], true);
    assert_eq!(dry["changedCount"], 4);
    assert_eq!(
        data_of(&session, 0)["labels"],
        json!(["1분기", "2분기", "3분기"]),
        "dryRun does not mutate"
    );
    let applied = data_of_edit(&mut session, 0, &structured);
    assert_eq!(applied["ok"], true);
    assert!(applied["changedCount"].as_u64().unwrap_or(0) > 0);
    assert_eq!(applied["wrote"], json!(["nestedCopy"]));
    let edited = data_of(&session, 0);
    assert_eq!(
        edited["labels"],
        json!(["1분기", "2분기", "3분기", "4분기"])
    );
    assert_eq!(
        edited["series"],
        json!([
            { "name": "매출액", "values": ["10", "20.5", "30", "42"] },
            { "name": "비용", "values": ["4", "5", "6", "7"] }
        ])
    );
    let chart = first_chart(&session).expect("chart model");
    assert_eq!(chart.title, "분기 실적 <&>");
    assert_eq!(chart.kind, ChartKind::Line);
    assert_eq!(chart.categories, vec!["1분기", "2분기", "3분기", "4분기"]);
    assert_eq!(chart.series[0].name, "매출액");
    assert_eq!(chart.series[0].values, vec![10.0, 20.5, 30.0, 42.0]);
}

fn data_of_edit(session: &mut HwpEditorSession, index: usize, edits: &Value) -> Value {
    let raw = session
        .set_chart_data_json(index, &edits.to_string())
        .expect("set_chart_data_json");
    serde_json::from_str(&raw).expect("set result json")
}

#[test]
fn chart_validation_rejects_invalid_payloads() {
    let mut session = HwpEditorSession::create_blank(None);
    insert_line_chart(&mut session);

    let cases = [
        (json!({ "series": [] }), "seriesRequired"),
        (
            json!({ "series": [{ "values": ["1", "2", "3"] }] }),
            "seriesCountMismatch",
        ),
        (
            json!({ "series": [{ "values": ["1", "2"] }, { "values": ["3", "4", "5"] }] }),
            "valueCountMismatch",
        ),
        (
            json!({ "series": [{ "values": ["1", "x", "3"] }, { "values": ["4", "5", "6"] }] }),
            "valueNotNumber",
        ),
        (
            json!({ "series": [{ "values": ["1", "2", "3"] }, { "values": ["4", "5", "6"] }], "labels": ["a", "<b>", "c"] }),
            "unsafeText",
        ),
        (
            json!({ "series": [{ "name": "<x>", "values": ["1", "2", "3"] }, { "values": ["4", "5", "6"] }] }),
            "unsafeText",
        ),
        (
            json!({ "series": [{ "values": ["1", "2", "3"] }, { "values": ["4", "5", "6"] }], "labels": ["a", "b"] }),
            "categoryMismatch",
        ),
        (
            json!({
                "structure": true,
                "labels": ["a", "b"],
                "series": [{ "values": ["1", "2", "3"] }]
            }),
            "valueCountMismatch",
        ),
        (
            json!({
                "kind": "radar",
                "series": [{ "values": ["1", "2", "3"] }, { "values": ["4", "5", "6"] }]
            }),
            "invalidKind",
        ),
    ];
    for (edits, expected_reason) in cases {
        let result = data_of_edit(&mut session, 0, &edits);
        assert_eq!(result["ok"], false, "edits {edits} must fail: {result}");
        assert_eq!(
            result["invalid"][0]["reason"], expected_reason,
            "edits {edits} reason: {result}"
        );
    }

    // Requesting the unchanged kind is accepted (no-op kind field), and requesting a different
    // kind updates the live chart model through the OOXML chart replacement path.
    let same_kind = data_of_edit(
        &mut session,
        0,
        &json!({
            "kind": "line",
            "series": [{ "values": ["1", "2", "3"] }, { "values": ["4", "5", "6"] }]
        }),
    );
    assert_eq!(same_kind["ok"], true, "{same_kind}");
    assert_eq!(first_chart(&session).unwrap().kind, ChartKind::Line);
    let changed_kind = data_of_edit(
        &mut session,
        0,
        &json!({
            "kind": "pie",
            "series": [{ "values": ["1", "2", "3"] }, { "values": ["4", "5", "6"] }]
        }),
    );
    assert_eq!(changed_kind["ok"], true, "{changed_kind}");
    assert_eq!(changed_kind["kind"], "pie");
    assert_eq!(first_chart(&session).unwrap().kind, ChartKind::Pie);

    let missing = data_of_edit(&mut session, 9, &json!({ "series": [{ "values": ["1"] }] }));
    assert_eq!(missing["ok"], false);
    assert_eq!(missing["invalid"][0]["reason"], "notFound");
}

#[test]
fn chart_data_survives_hwpx_and_hwp_export_reopen() {
    let mut session = HwpEditorSession::create_blank(Some("chart-roundtrip.hwp".to_string()));
    insert_line_chart(&mut session);
    let applied = data_of_edit(
        &mut session,
        0,
        &json!({
            "labels": ["가", "나", "다", "라"],
            "series": [
                { "name": "매출", "values": ["10", "20.5", "30", "40"] },
                { "name": "비용", "values": ["5", "6", "7", "8"] }
            ],
            "structure": true
        }),
    );
    assert_eq!(applied["ok"], true);
    let edited = data_of(&session, 0);

    let hwpx = session.export_hwpx().expect("export hwpx");
    let hwp5 = session.export_hwp().expect("export hwp");
    for (label, bytes, expected_format) in [("hwpx", hwpx, "hwpx"), ("hwp5", hwp5, "hwp")] {
        let reopened = HwpEditorSession::open_bytes(&bytes, None, None)
            .unwrap_or_else(|err| panic!("{label} reopen failed: {err}"));
        assert_eq!(
            reopened.list_chart_refs().len(),
            1,
            "{label} keeps the body chart control"
        );
        let roundtrip = data_of(&reopened, 0);
        assert_eq!(roundtrip["ok"], true, "{label}: {roundtrip}");
        assert_eq!(roundtrip["labels"], edited["labels"], "{label} labels");
        assert_eq!(roundtrip["series"], edited["series"], "{label} series");
        assert_eq!(roundtrip["plot"], "line", "{label} plot kind");
        let chart = first_chart(&reopened).expect("reopened chart model");
        assert_eq!(chart.title, "분기 실적 <&>", "{label} title");
        assert_eq!(chart.kind, ChartKind::Line, "{label} kind");
        assert_eq!(
            chart.categories,
            vec!["가", "나", "다", "라"],
            "{label} categories"
        );
        assert_eq!(chart.series.len(), 2, "{label} series count");
        assert_eq!(
            chart.series[1].values,
            vec![5.0, 6.0, 7.0, 8.0],
            "{label} values"
        );
        let format = reopened.editor().source_format();
        assert_eq!(format, expected_format);
    }
}

#[test]
fn all_legacy_chart_kinds_roundtrip_through_hwpx_and_hwp() {
    for (spec_kind, expected) in [
        ("column", ChartKind::Column),
        ("bar", ChartKind::Bar),
        ("line", ChartKind::Line),
        ("pie", ChartKind::Pie),
    ] {
        let mut session = HwpEditorSession::create_blank(None);
        let spec = json!({
            "section": 0,
            "paragraph": 0,
            "title": format!("{spec_kind} 차트"),
            "kind": spec_kind,
            "categories": ["A", "B"],
            "series": [{ "name": "값", "values": [1.0, 2.0] }],
            "widthMm": 90,
            "heightMm": 55
        });
        session.insert_chart_json(&spec.to_string()).unwrap();
        for bytes in [
            session.export_hwpx().unwrap(),
            session.export_hwp().unwrap(),
        ] {
            let reopened = HwpEditorSession::open_bytes(&bytes, None, None).unwrap();
            let chart = first_chart(&reopened).expect("chart after reopen");
            assert_eq!(chart.kind, expected, "kind {spec_kind}");
            assert_eq!(chart.title, format!("{spec_kind} 차트"));
            assert_eq!(chart.categories, vec!["A", "B"]);
            assert_eq!(chart.series[0].values, vec![1.0, 2.0]);
        }
    }
}

#[test]
fn nested_table_cell_charts_are_listed_with_container_address_and_editable() {
    let mut session = HwpEditorSession::create_blank(None);
    {
        let doc = session.editor_mut().core_mut().document_mut();
        let mut table = Table::new_grid(7, 1, 1, HwpUnit::from_mm(60.0));
        let cell_chart = ChartObject {
            title: "셀 차트".to_string(),
            kind: ChartKind::Column,
            categories: vec!["A".to_string()],
            series: Vec::new(),
            width: HwpUnit::from_mm(40.0),
            height: HwpUnit::from_mm(25.0),
        };
        if let Some(cell) = table.cell_mut(0, 0) {
            let mut paragraph = Paragraph::default();
            paragraph
                .runs
                .push(Run::control(0, InlineControl::Chart(Box::new(cell_chart))));
            cell.paragraphs = vec![paragraph];
        }
        doc.sections[0].paragraphs[0]
            .runs
            .push(Run::control(0, InlineControl::Table(Box::new(table))));
    }
    session.editor_mut().core_mut().invalidate_caches();
    assert_eq!(
        list_of(&session)["charts"],
        json!([{
            "index": 0,
            "section": 0,
            "paragraph": 0,
            "control": 0,
            "container": [{ "kind": "tableCell", "control": 0, "paragraph": 0, "cell": 0 }]
        }])
    );
    assert_eq!(data_of(&session, 0)["ok"], true);
    let applied = data_of_edit(
        &mut session,
        0,
        &json!({
            "structure": true,
            "labels": ["B", "C"],
            "series": [{ "name": "값", "values": ["7", "8"] }]
        }),
    );
    assert_eq!(applied["ok"], true, "{applied}");
    let edited = data_of(&session, 0);
    assert_eq!(edited["labels"], json!(["B", "C"]));
    assert_eq!(
        edited["series"],
        json!([{ "name": "값", "values": ["7", "8"] }])
    );
}
