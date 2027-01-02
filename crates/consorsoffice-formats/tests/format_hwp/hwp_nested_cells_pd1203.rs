//! PD-1203: depth-2 table cell cache, context, selection boxes and cell memos.

use consorsoffice_formats::hwp_engine::model::{
    EquationObject, InlineControl, Paragraph, Run, Table,
};
use consorsoffice_formats::hwp_engine::HwpUnit;
use consorsoffice_formats::hwp_engine::{HwpCellPathStep, HwpEditorSession};
use serde_json::json;

fn nested_fixture() -> HwpEditorSession {
    let mut session = HwpEditorSession::create_blank(Some("nested-cells.hwp".to_string()));
    {
        let doc = session.editor_mut().core_mut().document_mut();
        let mut inner = Table::new_grid(1, 1, 2, HwpUnit::from_mm(40.0));
        if let Some(cell) = inner.cell_mut(0, 1) {
            cell.paragraphs = vec![
                Paragraph::from_text("안쪽 셀 "),
                Paragraph::with_equation(EquationObject::new("m + n")),
            ];
        }
        let mut outer = Table::new_grid(1, 1, 2, HwpUnit::from_mm(80.0));
        if let Some(cell) = outer.cell_mut(0, 1) {
            cell.paragraphs = vec![
                Paragraph::from_text("바깥 셀 "),
                Paragraph {
                    runs: vec![Run::control(0, InlineControl::Table(Box::new(inner)))],
                    ..Paragraph::default()
                },
                Paragraph::with_equation(EquationObject::new("p + q")),
            ];
        }
        let paragraph = &mut doc.sections[0].paragraphs[0];
        paragraph.runs = vec![
            Run::text(0, "본문 "),
            Run::control(0, InlineControl::Table(Box::new(outer))),
        ];
        session.editor_mut().core_mut().invalidate_caches();
    }
    session
}

#[test]
fn nested_cell_cache_context_and_selection_boxes() {
    let mut session = nested_fixture();
    let items = session.get_page_control_layout(0).expect("layout");
    let nested_step = HwpCellPathStep {
        control_index: 0,
        cell_index: 1,
        para_index: 1,
    };
    let nested_path = vec![
        HwpCellPathStep {
            control_index: 0,
            cell_index: 1,
            para_index: 1,
        },
        HwpCellPathStep {
            control_index: 0,
            cell_index: 1,
            para_index: 1,
        },
    ];
    let nested_eq = items
        .iter()
        .find(|item| {
            item.kind == "equation"
                && item.cell_path.as_ref().is_some_and(|path| {
                    path.len() == 2
                        && path[0].control_idx == 0
                        && path[0].cell_idx == 1
                        && path[0].cell_para_idx == 1
                        && path[1].control_idx == 0
                        && path[1].cell_idx == 1
                        && path[1].cell_para_idx == 1
                })
        })
        .expect("depth-2 equation selection box");
    assert_eq!(nested_eq.control_idx, Some(0));
    let nested_path_actual = nested_eq.cell_path.as_ref().expect("nested cell path");
    assert_eq!(nested_path_actual.len(), nested_path.len());
    assert_eq!(nested_path_actual[0].control_idx, 0);
    assert_eq!(nested_path_actual[1].cell_para_idx, 1);
    assert!(
        nested_eq.x.is_finite()
            && nested_eq.y.is_finite()
            && nested_eq.w > 4.0
            && nested_eq.h > 4.0
    );
    // Outer cell direct equation remains addressed at depth 1.
    assert!(items.iter().any(|item| {
        item.kind == "equation"
            && item.cell_path.as_ref().is_some_and(|path| {
                path.len() == 1
                    && path[0].control_idx == 0
                    && path[0].cell_idx == 1
                    && path[0].cell_para_idx == 2
            })
    }));
    let _ = nested_step;

    let cache = serde_json::to_value(session.build_editor_cache()).unwrap();
    let outer_cell = &cache["sections"][0]["paragraphs"][0]["tables"][0]["cells"][1];
    assert!(outer_cell["text"].as_str().unwrap().starts_with("바깥 셀"));
    let nested_tables = outer_cell["paragraphTables"][1]
        .as_array()
        .expect("paragraphTables[1]");
    assert_eq!(nested_tables.len(), 1);
    let nested_table = &nested_tables[0];
    assert_eq!(nested_table["tableIndex"], json!(0));
    assert_eq!(nested_table["dims"]["rows"], json!(1));
    assert_eq!(nested_table["dims"]["cols"], json!(2));
    let nested_cell = &nested_table["cells"][1];
    assert_eq!(nested_cell["paragraphs"][0], json!("안쪽 셀 "));
    let nested_controls = &nested_cell["paragraphControls"][1];
    assert_eq!(nested_controls[0]["kind"], json!("equation"));
    assert_eq!(nested_controls[0]["script"], json!("m + n"));

    // Context: equation properties resolve through the two-step path.
    let props = session
        .get_equation_properties_at(0, 0, 0, &nested_path, None, None)
        .expect("nested equation props");
    assert_eq!(props.script, "m + n");
    session
        .set_equation_properties_at(
            0,
            0,
            0,
            &nested_path,
            None,
            None,
            &json!({ "script": "m - n", "fontSize": 1300 }),
        )
        .expect("set nested equation");
    let cache = serde_json::to_value(session.build_editor_cache()).unwrap();
    let nested_controls = &cache["sections"][0]["paragraphs"][0]["tables"][0]["cells"][1]
        ["paragraphTables"][1][0]["cells"][1]["paragraphControls"][1];
    assert_eq!(nested_controls[0]["script"], json!("m - n"));
    assert_eq!(nested_controls[0]["fontSize"], json!(1300));
}

#[test]
fn memo_inserts_into_table_cells_and_roundtrips() {
    let mut session = nested_fixture();
    let outer_path = [HwpCellPathStep {
        control_index: 0,
        cell_index: 1,
        para_index: 0,
    }];
    let outer_id = session
        .insert_memo_at_path(0, 0, &outer_path, 0, 2, "검토자", "바깥 메모", None)
        .expect("outer cell memo");
    let nested_path = [
        HwpCellPathStep {
            control_index: 0,
            cell_index: 1,
            para_index: 1,
        },
        HwpCellPathStep {
            control_index: 0,
            cell_index: 1,
            para_index: 0,
        },
    ];
    let nested_id = session
        .insert_memo_at_path(0, 0, &nested_path, 0, 2, "검토자", "안쪽 메모", None)
        .expect("nested cell memo");
    let memos = session.memos_with_pages();
    let outer_memo = memos.iter().find(|m| m.id == outer_id).expect("outer memo");
    assert_eq!(outer_memo.para_index, Some(0));
    assert_eq!(
        outer_memo.path,
        Some(vec![
            consorsoffice_formats::hwp_engine::HwpMemoPathEntry::Cell {
                control_index: 0,
                cell_index: 1,
                para_index: 0,
            }
        ])
    );
    let nested_memo = memos
        .iter()
        .find(|m| m.id == nested_id)
        .expect("nested memo");
    assert_eq!(nested_memo.path.as_ref().map(Vec::len), Some(2));

    let serialized = serde_json::to_value(&memos).unwrap();
    let entry = &serialized.as_array().unwrap()[0]["path"][0];
    assert_eq!(entry["type"], json!("cell"));
    assert_eq!(entry["controlIndex"], json!(0));
    assert_eq!(entry["cellIndex"], json!(1));
    assert_eq!(entry["paraIndex"], json!(0));

    for (label, bytes) in [
        ("hwp", session.export_hwp().expect("export hwp")),
        ("hwpx", session.export_hwpx().expect("export hwpx")),
    ] {
        let reopened = HwpEditorSession::open_bytes(&bytes, None, Some(format!("memo.{label}")))
            .expect("reopen");
        let memos = reopened.memos_with_pages();
        let outer_memo = memos
            .iter()
            .find(|m| m.id == outer_id)
            .unwrap_or_else(|| panic!("{label}: outer cell memo lost"));
        assert_eq!(outer_memo.text, "바깥 메모", "{label}");
        let nested_memo = memos
            .iter()
            .find(|m| m.id == nested_id)
            .unwrap_or_else(|| panic!("{label}: nested cell memo lost"));
        assert_eq!(nested_memo.text, "안쪽 메모", "{label}");
        assert_eq!(nested_memo.path.as_ref().map(Vec::len), Some(2), "{label}");
        let cache = serde_json::to_value(reopened.build_editor_cache()).unwrap();
        let nested_controls = &cache["sections"][0]["paragraphs"][0]["tables"][0]["cells"][1]
            ["paragraphTables"][1][0]["cells"][1]["paragraphControls"][0];
        assert!(
            nested_controls
                .as_array()
                .unwrap()
                .iter()
                .any(|c| c["kind"] == "field" && c["name"] == format!("memo:{nested_id}")),
            "{label}: nested memo field restored in cache: {nested_controls:?}"
        );
    }
}
