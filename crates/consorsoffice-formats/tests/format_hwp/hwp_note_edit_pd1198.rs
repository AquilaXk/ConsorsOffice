//! PD-1198: note-scoped object editing addressed by `noteRef` (properties, delete, copy/cut,
//! move, resize and equation editing) without touching root-paragraph controls.

use consorsoffice_formats::hwp_engine::model::{
    BinDataItem, EquationObject, FootnoteObject, InlineControl, Paragraph, PictureObject, Run,
    ShapeKind, ShapeObject, Table, TextWrapMode,
};
use consorsoffice_formats::hwp_engine::{ColorRef, EditCommand, HwpUnit};
use consorsoffice_formats::hwp_engine::{
    HwpEditorSession, HwpNoteRef, HwpSetTablePropertiesRequest, HwpTablePageBreak,
};
use serde_json::{json, Value};

fn bin_item_png() -> BinDataItem {
    BinDataItem {
        id: 1,
        name: "pic.png".to_string(),
        ext: "png".to_string(),
        data: crate::image_fixture::make_png(4, 4, 2, 3),
    }
}

fn table_2x2() -> Table {
    let mut table = Table::new_grid(1, 2, 2, HwpUnit::from_mm(60.0));
    if let Some(cell) = table.cell_mut(0, 0) {
        cell.paragraphs = vec![Paragraph::from_text("각주 표 셀")];
    }
    table
}

fn note_fixture() -> HwpEditorSession {
    let mut session = HwpEditorSession::create_blank(None);
    {
        let doc = session.editor_mut().core_mut().document_mut();
        doc.doc_info.bin_data.push(bin_item_png());
        let endnote_shape = ShapeObject {
            kind: ShapeKind::Ellipse,
            width: HwpUnit::from_mm(25.0),
            height: HwpUnit::from_mm(15.0),
            stroke_color: ColorRef::BLACK,
            stroke_width: HwpUnit::from_mm(0.25),
            fill_color: Some(ColorRef::WHITE),
            ..ShapeObject::default()
        };
        let footnote_paragraphs = vec![
            {
                let mut para = Paragraph::from_text("각주 첫 문단 ");
                para.runs.push(Run::control(
                    0,
                    InlineControl::Equation(EquationObject::new("a over b")),
                ));
                para.runs.push(Run::control(
                    0,
                    InlineControl::Picture(PictureObject {
                        bin_item_id: 1,
                        width: HwpUnit::from_mm(40.0),
                        height: HwpUnit::from_mm(30.0),
                        treat_as_char: true,
                        wrap_mode: TextWrapMode::TopAndBottom,
                        alt_text: "각주 그림".to_string(),
                    }),
                ));
                para.runs.push(Run::control(
                    0,
                    InlineControl::Shape(Box::new(ShapeObject {
                        kind: ShapeKind::Rectangle,
                        width: HwpUnit::from_mm(50.0),
                        height: HwpUnit::from_mm(20.0),
                        x_offset: HwpUnit::from_mm(2.0),
                        y_offset: HwpUnit::from_mm(1.0),
                        stroke_color: ColorRef::BLACK,
                        stroke_width: HwpUnit::from_mm(0.25),
                        fill_color: Some(ColorRef::WHITE),
                        ..ShapeObject::default()
                    })),
                ));
                para.runs
                    .push(Run::control(0, InlineControl::Table(Box::new(table_2x2()))));
                para
            },
            Paragraph::from_text("각주 둘째 문단"),
        ];
        let endnote_paragraphs = vec![{
            let mut para = Paragraph::from_text("미주 첫 문단 ");
            para.runs.push(Run::control(
                0,
                InlineControl::Shape(Box::new(endnote_shape)),
            ));
            para.runs.push(Run::control(
                0,
                InlineControl::Equation(EquationObject::new("c over d")),
            ));
            para
        }];
        let root = &mut doc.sections[0].paragraphs[0];
        root.runs = vec![
            Run::control(0, InlineControl::Equation(EquationObject::new("root eq"))),
            Run::control(
                0,
                InlineControl::Picture(PictureObject {
                    bin_item_id: 1,
                    width: HwpUnit::from_mm(30.0),
                    height: HwpUnit::from_mm(20.0),
                    treat_as_char: true,
                    wrap_mode: TextWrapMode::TopAndBottom,
                    alt_text: "본문 그림".to_string(),
                }),
            ),
            Run::control(0, InlineControl::Table(Box::new(table_2x2()))),
            Run::text(0, "본문 "),
            Run::control(
                0,
                InlineControl::Footnote(Box::new(FootnoteObject {
                    number: 1,
                    is_endnote: false,
                    paragraphs: footnote_paragraphs,
                })),
            ),
            Run::control(
                0,
                InlineControl::Footnote(Box::new(FootnoteObject {
                    number: 2,
                    is_endnote: true,
                    paragraphs: endnote_paragraphs,
                })),
            ),
        ];
    }
    session.editor_mut().core_mut().invalidate_caches();
    session
}

fn note_ref(
    kind: &str,
    control_idx: usize,
    note_para_idx: usize,
    inner_control_idx: usize,
) -> HwpNoteRef {
    HwpNoteRef {
        kind: kind.to_string(),
        section_idx: 0,
        para_idx: 0,
        control_idx,
        note_para_idx,
        inner_control_idx,
    }
}

fn props(result: Value) -> Value {
    result.get("properties").cloned().unwrap_or(Value::Null)
}

fn root_runs(session: &HwpEditorSession) -> Value {
    // Only the root paragraph's non-note controls and note addresses; note paragraph content is
    // addressed separately through noteRef.
    let mut out = Vec::new();
    for run in &session.editor().document().sections[0].paragraphs[0].runs {
        match &run.control {
            Some(InlineControl::Footnote(note)) => out.push(json!({
                "kind": if note.is_endnote { "endnote" } else { "footnote" },
                "number": note.number,
                "paragraphs": note.paragraphs.len(),
            })),
            Some(InlineControl::Table(_)) => out.push(json!({ "control": "Table" })),
            Some(InlineControl::Equation(eq)) => out.push(json!({ "script": eq.script })),
            Some(InlineControl::Picture(pic)) => out.push(json!({
                "alt": pic.alt_text,
                "width": pic.width.raw(),
                "height": pic.height.raw(),
            })),
            Some(other) => out.push(json!({ "other": format!("{other:?}") })),
            None => out.push(json!({ "text": run.text })),
        }
    }
    Value::Array(out)
}

#[test]
fn note_object_properties_edit_only_the_note_object() {
    let mut session = note_fixture();
    let root_before = root_runs(&session);
    let footnote0 = note_ref("footnote", 0, 0, 0);

    let picture = props(
        session
            .get_note_object_properties(&footnote0, "picture")
            .unwrap(),
    );
    assert_eq!(picture["width"], HwpUnit::from_mm(40.0).raw());
    assert_eq!(picture["description"], "각주 그림");
    assert_eq!(picture["textWrap"], "TopAndBottom");

    let shape = props(
        session
            .get_note_object_properties(&footnote0, "shape")
            .unwrap(),
    );
    assert_eq!(shape["horzOffset"], HwpUnit::from_mm(2.0).raw());
    assert_eq!(shape["vertOffset"], HwpUnit::from_mm(1.0).raw());
    assert_eq!(shape["fillColor"], ColorRef::WHITE.to_hwp_bgr());

    let table = props(
        session
            .get_note_object_properties(&footnote0, "table")
            .unwrap(),
    );
    assert_eq!(table["rowCount"], 2);
    assert_eq!(table["colCount"], 2);
    assert_eq!(table["repeatHeader"], true);
    assert_eq!(table["objectType"], "table");

    let equation = props(
        session
            .get_note_object_properties(&footnote0, "equation")
            .unwrap(),
    );
    assert_eq!(equation["script"], "a over b");

    // Patch each note object; the body controls at the same indices stay untouched.
    let next_picture = props(
        session
            .set_note_object_properties(
                &footnote0,
                "picture",
                &json!({
                    "width": HwpUnit::from_mm(32.0).raw(),
                    "height": HwpUnit::from_mm(22.0).raw(),
                    "description": "수정 각주 그림",
                    "textWrap": "behindText",
                    "treatAsChar": false,
                }),
            )
            .unwrap(),
    );
    assert_eq!(next_picture["width"], HwpUnit::from_mm(32.0).raw());
    assert_eq!(next_picture["description"], "수정 각주 그림");
    assert_eq!(next_picture["textWrap"], "BehindText");
    assert_eq!(next_picture["treatAsChar"], false);

    let next_shape = props(
        session
            .set_note_object_properties(
                &footnote0,
                "shape",
                &json!({
                    "width": HwpUnit::from_mm(55.0).raw(),
                    "height": HwpUnit::from_mm(24.0).raw(),
                    "horzOffset": HwpUnit::from_mm(3.0).raw(),
                    "vertOffset": -400,
                    "strokeColor": 0x0000FFu32,
                    "strokeWidth": 300,
                    "fillColor": Value::Null,
                }),
            )
            .unwrap(),
    );
    assert_eq!(next_shape["width"], HwpUnit::from_mm(55.0).raw());
    assert_eq!(next_shape["horzOffset"], HwpUnit::from_mm(3.0).raw());
    assert_eq!(next_shape["vertOffset"], -400);
    assert_eq!(next_shape["strokeColor"], 0x0000FFu32);
    assert_eq!(next_shape["fillColor"], Value::Null);

    let next_table = props(
        session
            .set_note_object_properties(
                &footnote0,
                "table",
                &json!({
                    "repeatHeader": false,
                    "pageBreak": "Table",
                    "cellSpacing": 120,
                    "outerMarginLeft": 150,
                    "width": HwpUnit::from_mm(70.0).raw(),
                }),
            )
            .unwrap(),
    );
    assert_eq!(next_table["repeatHeader"], false);
    assert_eq!(next_table["pageBreak"], "Table");
    assert_eq!(next_table["pageBreakCode"], 2);
    assert_eq!(next_table["cellSpacing"], 120);
    assert_eq!(next_table["outerLeft"], 150);
    assert_eq!(next_table["tableWidth"], HwpUnit::from_mm(70.0).raw());

    let next_equation = session
        .set_note_equation_properties(
            &footnote0,
            &json!({
                "script": "x + y",
                "fontSize": 1200,
                "color": 0x0000FFu32,
                "width": 900,
                "height": 450,
                "treatAsChar": false,
            }),
        )
        .unwrap();
    assert_eq!(next_equation.script, "x + y");
    assert_eq!(next_equation.font_size, 1200);
    assert_eq!(next_equation.color, 0x0000FFu32);
    assert_eq!(next_equation.width, 900);
    assert!(!next_equation.treat_as_char);

    // Body controls at the root paragraph are untouched.
    let root_equation = session.get_equation_properties(0, 0, 0).unwrap();
    assert_eq!(root_equation.script, "root eq");
    let root_table = session.get_table_properties(0, 0, 0).unwrap();
    assert!(root_table.repeat_header);
    let root_body_picture = session.editor().document().sections[0].paragraphs[0].runs[1]
        .control
        .as_ref()
        .unwrap();
    match root_body_picture {
        InlineControl::Picture(pic) => {
            assert_eq!(pic.width, HwpUnit::from_mm(30.0));
            assert_eq!(pic.alt_text, "본문 그림");
        }
        other => panic!("unexpected root control: {other:?}"),
    }
    assert_eq!(root_runs(&session), root_before);

    // Unknown or invalid patches are rejected atomically without partial changes.
    let before = props(
        session
            .get_note_object_properties(&footnote0, "picture")
            .unwrap(),
    );
    assert!(session
        .set_note_object_properties(
            &footnote0,
            "picture",
            &json!({ "width": 1234, "rotationAngle": 400 }),
        )
        .is_err());
    assert_eq!(
        props(
            session
                .get_note_object_properties(&footnote0, "picture")
                .unwrap()
        ),
        before
    );
    assert!(session
        .set_note_object_properties(
            &footnote0,
            "table",
            &json!({ "repeatHeader": false, "pageBreak": "diagonal" }),
        )
        .is_err());
    assert_eq!(
        props(
            session
                .get_note_object_properties(&footnote0, "table")
                .unwrap()
        )["repeatHeader"],
        false
    );

    // Mismatched addresses fail closed and never fall back to root addresses.
    assert!(session
        .get_note_object_properties(&note_ref("endnote", 0, 0, 0), "shape")
        .is_err());
    assert!(session
        .get_note_object_properties(&note_ref("footnote", 0, 9, 0), "picture")
        .is_err());
    assert!(session
        .get_note_object_properties(&note_ref("footnote", 0, 0, 9), "picture")
        .is_err());
    assert!(session
        .get_note_object_properties(&note_ref("footnote", 0, 0, 1), "table")
        .is_err());
    assert_eq!(root_runs(&session), root_before);
}

#[test]
fn note_object_delete_copy_cut_stay_in_note_scope() {
    let mut session = note_fixture();
    let root_before = root_runs(&session);
    let footnote0 = note_ref("footnote", 0, 0, 0);

    let copied = session.copy_note_object(&footnote0, "picture").unwrap();
    assert_eq!(copied["ok"], true);
    assert_eq!(copied["objectType"], "picture");
    assert_eq!(copied["text"], "[그림]");
    assert!(copied["object"].get("Picture").is_some(), "{copied}");
    // Copy does not delete.
    assert!(session
        .get_note_object_properties(&footnote0, "picture")
        .is_ok());

    let cut = session.cut_note_object(&footnote0, "picture").unwrap();
    assert_eq!(cut["cut"], true);
    assert_eq!(cut["deleted"], true);
    assert!(session
        .get_note_object_properties(&footnote0, "picture")
        .is_err());
    assert_eq!(root_runs(&session), root_before);

    let equation_copy = session.copy_note_object(&footnote0, "equation").unwrap();
    assert_eq!(equation_copy["text"], "a over b");
    assert!(equation_copy["object"].get("Equation").is_some());

    let deleted_table = session.delete_note_object(&footnote0, "table").unwrap();
    assert_eq!(deleted_table["deleted"], true);
    assert!(session
        .get_note_object_properties(&footnote0, "table")
        .is_err());
    assert!(session.delete_note_object(&footnote0, "table").is_err());

    let deleted_shape = session.delete_note_object(&footnote0, "shape").unwrap();
    assert_eq!(deleted_shape["deleted"], true);
    assert!(session
        .get_note_object_properties(&footnote0, "shape")
        .is_err());

    let deleted_equation = session.delete_note_object(&footnote0, "equation").unwrap();
    assert_eq!(deleted_equation["deleted"], true);
    assert!(session
        .get_note_object_properties(&footnote0, "equation")
        .is_err());
    assert_eq!(root_runs(&session), root_before);

    // The endnote's own objects remain addressable through the endnote address.
    let endnote = note_ref("endnote", 1, 0, 0);
    let end_props = props(
        session
            .get_note_object_properties(&endnote, "shape")
            .unwrap(),
    );
    assert_eq!(end_props["kind"], "ellipse");
    let end_equation = props(
        session
            .get_note_object_properties(&note_ref("endnote", 1, 0, 0), "equation")
            .unwrap(),
    );
    assert_eq!(end_equation["script"], "c over d");
}

#[test]
fn note_object_resize_move_and_export_roundtrip() {
    let mut session = note_fixture();
    let root_before = root_runs(&session);
    let footnote0 = note_ref("footnote", 0, 0, 0);

    let resized = props(
        session
            .resize_note_object(&footnote0, "picture", Some(3600), Some(2400))
            .unwrap(),
    );
    assert_eq!(resized["width"], 3600);
    assert_eq!(resized["height"], 2400);
    let resized_shape = props(
        session
            .resize_note_object(&footnote0, "shape", Some(4200), None)
            .unwrap(),
    );
    assert_eq!(resized_shape["width"], 4200);
    let resized_table = props(
        session
            .resize_note_object(&footnote0, "table", None, Some(1800))
            .unwrap(),
    );
    assert_eq!(resized_table["tableHeight"], 1800);
    let resized_equation = props(
        session
            .resize_note_object(&footnote0, "equation", Some(1000), Some(500))
            .unwrap(),
    );
    assert_eq!(resized_equation["width"], 1000);
    assert_eq!(resized_equation["height"], 500);
    assert!(session
        .resize_note_object(&footnote0, "picture", None, None)
        .is_err());

    // Move the equation and shape into the note's second paragraph.
    let moved_eq = session
        .move_note_object(&footnote0, "equation", 1, None)
        .unwrap();
    assert_eq!(moved_eq["noteRef"]["noteParaIdx"], 1);
    assert_eq!(moved_eq["noteRef"]["innerControlIdx"], 0);
    assert_eq!(moved_eq["properties"]["script"], "a over b");
    assert!(session
        .get_note_object_properties(&footnote0, "equation")
        .is_err());
    let moved_shape = session
        .move_note_object(&footnote0, "shape", 1, Some(0))
        .unwrap();
    assert_eq!(moved_shape["noteRef"]["noteParaIdx"], 1);
    assert!(session
        .get_note_object_properties(&footnote0, "shape")
        .is_err());
    let moved_table = session
        .move_note_object(&footnote0, "table", 1, None)
        .unwrap();
    let moved_table_ref: HwpNoteRef =
        serde_json::from_value(moved_table["noteRef"].clone()).unwrap();
    assert_eq!(moved_table_ref.note_para_idx, 1);
    assert!(session
        .get_note_object_properties(&footnote0, "table")
        .is_err());
    assert_eq!(root_runs(&session), root_before);

    // The edited values survive an HWP 5.0 export and reopen.
    let picture_width = props(
        session
            .get_note_object_properties(&footnote0, "picture")
            .unwrap(),
    )["width"]
        .clone();
    let table_width = props(
        session
            .get_note_object_properties(&moved_table_ref, "table")
            .unwrap(),
    )["tableWidth"]
        .clone();
    let bytes = session.export_hwp().unwrap();
    let reopened = HwpEditorSession::open_bytes(&bytes, None, None).unwrap();
    let reopened_picture = props(
        reopened
            .get_note_object_properties(&footnote0, "picture")
            .unwrap(),
    );
    assert_eq!(reopened_picture["width"], picture_width);
    let reopened_table = props(
        reopened
            .get_note_object_properties(&moved_table_ref, "table")
            .unwrap(),
    );
    assert_eq!(reopened_table["tableWidth"], table_width);
    let reopened_moved_equation = props(
        reopened
            .get_note_object_properties(&note_ref("footnote", 0, 1, 0), "equation")
            .unwrap(),
    );
    assert_eq!(reopened_moved_equation["script"], "a over b");
}

#[test]
fn root_address_commands_do_not_touch_note_objects() {
    let mut session = note_fixture();
    let footnote0 = note_ref("footnote", 0, 0, 0);
    let note_roots_before = {
        let note = note_fixture();
        serde_json::to_value(
            note.editor().document().sections[0].paragraphs[0]
                .runs
                .iter()
                .filter_map(|run| match &run.control {
                    Some(InlineControl::Footnote(f)) => Some((**f).clone()),
                    _ => None,
                })
                .collect::<Vec<_>>(),
        )
        .unwrap()
    };

    // Root-addressed table properties only reach the root table.
    let root_table = session.get_table_properties(0, 0, 0).unwrap();
    assert!(root_table.repeat_header);
    let updated = session
        .set_table_properties(&HwpSetTablePropertiesRequest {
            section: 0,
            para: 0,
            table_index: 0,
            treat_as_char: None,
            repeat_header: Some(false),
            page_break: Some(HwpTablePageBreak::None),
            cell_spacing_hu: Some(50),
            expected_document_generation: None,
        })
        .unwrap();
    assert!(!updated.repeat_header);
    let note_table_before = props(
        session
            .get_note_object_properties(&footnote0, "table")
            .unwrap(),
    );
    assert_eq!(note_table_before["repeatHeader"], Value::Bool(true));

    // Root-addressed equation deletion removes the body equation only.
    assert_eq!(
        session.get_equation_properties(0, 0, 0).unwrap().script,
        "root eq"
    );
    session
        .editor_mut()
        .core_mut()
        .execute(EditCommand::DeleteEquation {
            section: 0,
            paragraph: 0,
            control_index: 0,
        })
        .unwrap();
    assert!(session.get_equation_properties(0, 0, 0).is_err());
    let note_equation = props(
        session
            .get_note_object_properties(&footnote0, "equation")
            .unwrap(),
    );
    assert_eq!(note_equation["script"], "a over b");

    // The note objects themselves were never touched by root commands.
    let note_roots_after = serde_json::to_value(
        session.editor().document().sections[0].paragraphs[0]
            .runs
            .iter()
            .filter_map(|run| match &run.control {
                Some(InlineControl::Footnote(f)) => Some((**f).clone()),
                _ => None,
            })
            .collect::<Vec<_>>(),
    )
    .unwrap();
    assert_eq!(note_roots_before, note_roots_after);
}
