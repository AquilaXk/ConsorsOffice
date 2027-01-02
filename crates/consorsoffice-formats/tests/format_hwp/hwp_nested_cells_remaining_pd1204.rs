//! PD-1204: nested table cell bboxes from the rendered layout, nested cell/table edits by
//! cellPath, and footnote/endnote paragraph memos addressed by noteRef.

use consorsoffice_formats::hwp_engine::model::{
    EquationObject, FootnoteObject, InlineControl, Paragraph, Run, Table,
};
use consorsoffice_formats::hwp_engine::HwpUnit;
use consorsoffice_formats::hwp_engine::{
    HwpCellPathStep, HwpEditorSession, HwpMemoPathEntry, HwpNoteRef, HwpTablePageBreak,
};
use serde_json::Value;

fn nested_fixture() -> HwpEditorSession {
    let mut session = HwpEditorSession::create_blank(Some("nested-remaining.hwp".to_string()));
    {
        let doc = session.editor_mut().core_mut().document_mut();
        let mut inner = Table::new_grid(1, 1, 2, HwpUnit::from_mm(40.0));
        if let Some(cell) = inner.cell_mut(0, 0) {
            cell.paragraphs = vec![Paragraph::from_text("왼쪽")];
        }
        if let Some(cell) = inner.cell_mut(0, 1) {
            cell.paragraphs = vec![
                Paragraph::from_text("안쪽 셀 "),
                Paragraph::with_equation(EquationObject::new("m + n")),
            ];
        }
        let mut outer = Table::new_grid(1, 1, 2, HwpUnit::from_mm(80.0));
        if let Some(cell) = outer.cell_mut(0, 0) {
            cell.paragraphs = vec![Paragraph::from_text("왼쪽 바깥")];
        }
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

fn outer_step(para_index: usize) -> HwpCellPathStep {
    HwpCellPathStep {
        control_index: 0,
        cell_index: 1,
        para_index,
    }
}

fn inner_step(cell_index: usize, para_index: usize) -> HwpCellPathStep {
    HwpCellPathStep {
        control_index: 0,
        cell_index,
        para_index,
    }
}

fn bbox_map(bboxes: &[Value]) -> Vec<(u64, u64, f64, f64, f64, f64)> {
    bboxes
        .iter()
        .map(|b| {
            (
                b["row"].as_u64().unwrap(),
                b["col"].as_u64().unwrap(),
                b["x_mm"].as_f64().unwrap(),
                b["y_mm"].as_f64().unwrap(),
                b["width_mm"].as_f64().unwrap(),
                b["height_mm"].as_f64().unwrap(),
            )
        })
        .collect()
}

#[test]
fn nested_cell_bboxes_use_real_inner_table_layout_and_feed_cache() {
    let session = nested_fixture();
    let outer_bboxes: Vec<Value> = session
        .get_table_cell_bboxes_at_path(
            0,
            0,
            &[HwpCellPathStep {
                control_index: 0,
                cell_index: 1,
                para_index: 0,
            }],
        )
        .expect("outer table bbox through path");
    let outer = bbox_map(&outer_bboxes);
    let outer_cell = outer
        .iter()
        .find(|(row, col, ..)| *row == 0 && *col == 1)
        .copied()
        .expect("outer cell (0,1)");
    let nested_path = [outer_step(1), inner_step(1, 0)];
    let nested_bboxes = session
        .get_table_cell_bboxes_at_path(0, 0, &nested_path)
        .expect("nested cell bboxes");
    let nested = bbox_map(&nested_bboxes);
    assert_eq!(nested.len(), 2, "inner table has two cells");
    let left = nested
        .iter()
        .find(|(row, col, ..)| *row == 0 && *col == 0)
        .copied()
        .expect("inner (0,0)");
    let right = nested
        .iter()
        .find(|(row, col, ..)| *row == 0 && *col == 1)
        .copied()
        .expect("inner (0,1)");
    assert!(
        left.2 > outer_cell.2 + 0.5,
        "inner table starts inside outer cell padding: {} <= {}",
        left.2,
        outer_cell.2
    );
    assert!(
        left.2 + left.4 <= outer_cell.2 + outer_cell.4 + 0.1,
        "inner table stays inside outer cell"
    );
    assert!(
        left.3 > outer_cell.3,
        "inner table sits below outer cell top: {} <= {}",
        left.3,
        outer_cell.3
    );
    assert!(
        (left.4 - 20.0).abs() < 3.0 && (right.4 - 20.0).abs() < 3.0,
        "inner column widths follow 40mm / 2: left={} right={}",
        left.4,
        right.4
    );
    assert!(
        (right.2 - (left.2 + left.4)).abs() < 0.05,
        "inner columns are adjacent"
    );
    assert!(
        left.5 > 1.0 && right.5 > 1.0,
        "inner row height from layout"
    );
    assert!(
        nested_bboxes
            .iter()
            .all(|b| b["page_index"].as_u64() == Some(0)),
        "nested bboxes inherit parent page"
    );

    let cache = serde_json::to_value(session.build_editor_cache()).unwrap();
    let cached_inner =
        &cache["sections"][0]["paragraphs"][0]["tables"][0]["cells"][1]["paragraphTables"][1][0];
    let cached_bboxes = cached_inner["bboxes"]
        .as_array()
        .expect("cached nested bboxes");
    assert_eq!(cached_bboxes.len(), 2, "cache nested bboxes populated");
    assert_eq!(cached_bboxes[0]["row"], 0);
    assert!(
        cached_bboxes[0]["width_mm"].as_f64().unwrap() > 5.0,
        "cached nested bbox has real width"
    );
}

#[test]
fn nested_cell_text_and_paragraph_edits_by_path_roundtrip() {
    let mut session = nested_fixture();
    let target = [outer_step(1), inner_step(1, 0)];
    let raw = session
        .insert_text_in_cell_at_path(0, 0, &target, 0, "추가 ")
        .expect("insert nested cell text");
    let parsed: Value = serde_json::from_str(&raw).unwrap();
    assert_eq!(parsed["ok"], true);
    let cache = serde_json::to_value(session.build_editor_cache()).unwrap();
    let nested_para = &cache["sections"][0]["paragraphs"][0]["tables"][0]["cells"][1]
        ["paragraphTables"][1][0]["cells"][1]["paragraphs"][0];
    assert_eq!(nested_para, "추가 안쪽 셀 ");

    session
        .delete_text_in_cell_at_path(0, 0, &target, 0, 3)
        .expect("delete nested cell text");
    let raw = session
        .split_paragraph_in_cell_at_path(0, 0, &target, 2)
        .expect("split nested cell paragraph");
    let parsed: Value = serde_json::from_str(&raw).unwrap();
    assert_eq!(parsed["cellPara"], 1);
    assert_eq!(parsed["paragraphCount"], 3);
    let raw = session
        .merge_paragraph_in_cell_at_path(0, 0, &target)
        .expect("merge nested cell paragraph");
    let parsed: Value = serde_json::from_str(&raw).unwrap();
    assert_eq!(parsed["paragraphCount"], 2);

    for (label, bytes) in [
        ("hwp", session.export_hwp().expect("export hwp")),
        ("hwpx", session.export_hwpx().expect("export hwpx")),
    ] {
        let reopened =
            HwpEditorSession::open_bytes(&bytes, None, Some(format!("n.{label}"))).expect("reopen");
        let cache = serde_json::to_value(reopened.build_editor_cache()).unwrap();
        let paragraph = &cache["sections"][0]["paragraphs"][0]["tables"][0]["cells"][1]
            ["paragraphTables"][1][0]["cells"][1]["paragraphs"][0];
        assert_eq!(paragraph, "안쪽 셀 ", "{label}");
    }
}

#[test]
fn nested_table_row_column_and_property_edits_by_path() {
    let mut session = nested_fixture();
    let table_cell_path = [outer_step(1), inner_step(0, 0)];
    session
        .insert_table_row_at_path(0, 0, &table_cell_path, 1)
        .expect("insert nested row");
    session
        .insert_table_column_at_path(0, 0, &table_cell_path, 2)
        .expect("insert nested column");
    let cache = serde_json::to_value(session.build_editor_cache()).unwrap();
    let nested =
        &cache["sections"][0]["paragraphs"][0]["tables"][0]["cells"][1]["paragraphTables"][1][0];
    assert_eq!(nested["dims"]["rows"], 2);
    assert_eq!(nested["dims"]["cols"], 3);

    session
        .delete_table_row_at_path(0, 0, &table_cell_path, 1)
        .expect("delete nested row");
    session
        .delete_table_column_at_path(0, 0, &table_cell_path, 2)
        .expect("delete nested column");
    let report = session
        .set_table_properties_at_path(
            0,
            0,
            &table_cell_path,
            Some(false),
            Some(false),
            Some(HwpTablePageBreak::None),
            Some(300),
        )
        .expect("set nested table props");
    assert!(!report.treat_as_char);
    assert!(!report.repeat_header);
    assert_eq!(report.page_break, "None");
    assert_eq!(report.cell_spacing, 300);
    assert_eq!(report.row_count, 1);
    assert_eq!(report.col_count, 2);

    let cache = serde_json::to_value(session.build_editor_cache()).unwrap();
    let nested =
        &cache["sections"][0]["paragraphs"][0]["tables"][0]["cells"][1]["paragraphTables"][1][0];
    assert_eq!(nested["dims"]["rows"], 1);
    assert_eq!(nested["dims"]["cols"], 2);
    assert_eq!(nested["treatAsChar"], false);
    assert_eq!(nested["repeatHeader"], false);
    assert_eq!(nested["pageBreakCode"], 0);
    assert_eq!(nested["cellSpacing"], 300);

    for (label, bytes) in [
        ("hwp", session.export_hwp().expect("export hwp")),
        ("hwpx", session.export_hwpx().expect("export hwpx")),
    ] {
        let reopened =
            HwpEditorSession::open_bytes(&bytes, None, Some(format!("t.{label}"))).expect("reopen");
        let cache = serde_json::to_value(reopened.build_editor_cache()).unwrap();
        let nested = &cache["sections"][0]["paragraphs"][0]["tables"][0]["cells"][1]
            ["paragraphTables"][1][0];
        assert_eq!(nested["treatAsChar"], false, "{label}");
        assert_eq!(nested["repeatHeader"], false, "{label}");
        assert_eq!(nested["pageBreakCode"], 0, "{label}");
        assert_eq!(nested["cellSpacing"], 300, "{label}");
    }
}

fn notes_fixture() -> HwpEditorSession {
    let mut session = HwpEditorSession::create_blank(Some("notes-remaining.hwp".to_string()));
    {
        let doc = session.editor_mut().core_mut().document_mut();
        let footnote = FootnoteObject {
            number: 1,
            is_endnote: false,
            paragraphs: vec![Paragraph::from_text("각주 본문 ")],
        };
        let endnote = FootnoteObject {
            number: 1,
            is_endnote: true,
            paragraphs: vec![Paragraph::from_text("미주 본문 ")],
        };
        let paragraph = &mut doc.sections[0].paragraphs[0];
        paragraph.runs = vec![
            Run::text(0, "본문 "),
            Run::control(0, InlineControl::Footnote(Box::new(footnote))),
            Run::control(0, InlineControl::Footnote(Box::new(endnote))),
        ];
        session.editor_mut().core_mut().invalidate_caches();
    }
    session
}

#[test]
fn note_and_endnote_paragraph_memos_use_note_refs_and_roundtrip() {
    let mut session = notes_fixture();
    let footnote_ref = HwpNoteRef {
        kind: "footnote".to_string(),
        section_idx: 0,
        para_idx: 0,
        control_idx: 0,
        note_para_idx: 0,
        inner_control_idx: 0,
    };
    let endnote_ref = HwpNoteRef {
        kind: "endnote".to_string(),
        section_idx: 0,
        para_idx: 0,
        control_idx: 1,
        note_para_idx: 0,
        inner_control_idx: 0,
    };
    let foot_id = session
        .insert_memo_at_note_ref(&footnote_ref, 0, 2, "검토자", "각주 메모", None)
        .expect("footnote memo");
    let end_id = session
        .insert_memo_at_note_ref(&endnote_ref, 0, 2, "검토자", "미주 메모", None)
        .expect("endnote memo");
    // Overlapping range fails closed.
    assert!(session
        .insert_memo_at_note_ref(&footnote_ref, 0, 1, "검토자", "겹침", None)
        .is_err());

    let memos = session.memos_with_pages();
    let foot = memos
        .iter()
        .find(|m| m.id == foot_id)
        .expect("footnote memo");
    assert_eq!(
        foot.path,
        Some(vec![HwpMemoPathEntry::Note {
            kind: "footnote".to_string(),
            control_index: 0,
            note_para_index: 0,
        }])
    );
    let end = memos.iter().find(|m| m.id == end_id).expect("endnote memo");
    assert_eq!(
        end.path,
        Some(vec![HwpMemoPathEntry::Note {
            kind: "endnote".to_string(),
            control_index: 1,
            note_para_index: 0,
        }])
    );
    let serialized = serde_json::to_value(&memos).unwrap();
    let entry = &serialized.as_array().unwrap()[0]["path"][0];
    assert_eq!(entry["type"], "note");
    assert_eq!(entry["kind"], "footnote");
    assert_eq!(entry["controlIndex"], 0);
    assert_eq!(entry["noteParaIndex"], 0);

    let has_memo_field = |session: &HwpEditorSession, note_control: usize, memo_id: u32| -> bool {
        let doc = session.editor().document();
        let mut notes =
            doc.sections[0].paragraphs[0]
                .runs
                .iter()
                .filter_map(|run| match &run.control {
                    Some(InlineControl::Footnote(note)) => Some(note),
                    _ => None,
                });
        let Some(note) = notes.nth(note_control) else {
            return false;
        };
        note.paragraphs.iter().any(|p| {
            p.runs.iter().any(|run| {
                matches!(
                    &run.control,
                    Some(InlineControl::Field(field))
                        if field.name == format!("memo:{memo_id}")
                )
            })
        })
    };
    assert!(has_memo_field(&session, 0, foot_id));
    assert!(has_memo_field(&session, 1, end_id));

    for (label, bytes) in [
        ("hwp", session.export_hwp().expect("export hwp")),
        ("hwpx", session.export_hwpx().expect("export hwpx")),
    ] {
        let reopened = HwpEditorSession::open_bytes(&bytes, None, Some(format!("note.{label}")))
            .expect("reopen");
        let memos = reopened.memos_with_pages();
        let foot = memos
            .iter()
            .find(|m| m.id == foot_id)
            .unwrap_or_else(|| panic!("{label}: footnote memo lost"));
        assert_eq!(foot.text, "각주 메모", "{label}");
        assert_eq!(foot.path.as_ref().map(Vec::len), Some(1), "{label}");
        assert!(matches!(
            foot.path.as_ref().and_then(|p| p.first()),
            Some(HwpMemoPathEntry::Note { kind, control_index: 0, .. }) if kind == "footnote"
        ));
        let end = memos
            .iter()
            .find(|m| m.id == end_id)
            .unwrap_or_else(|| panic!("{label}: endnote memo lost"));
        assert_eq!(end.text, "미주 메모", "{label}");
        assert!(matches!(
            end.path.as_ref().and_then(|p| p.first()),
            Some(HwpMemoPathEntry::Note { kind, control_index: 1, .. }) if kind == "endnote"
        ));
        assert!(
            has_memo_field(&reopened, 0, foot_id),
            "{label}: footnote field"
        );
        assert!(
            has_memo_field(&reopened, 1, end_id),
            "{label}: endnote field"
        );
    }
}
