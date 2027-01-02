//! PD-1193: native HWP page control layout matches the v1 page renderer and fail-closed
//! boundaries for controls the public `hwp2x` surface cannot address.

use consorsoffice_formats::hwp_engine::model::{
    ChartObject, EquationObject, FootnoteObject, InlineControl, Paragraph, PictureObject, Run,
    ShapeKind, ShapeObject, Table, TextBoxObject, TextWrapMode,
};
use consorsoffice_formats::hwp_engine::HwpUnit;
use consorsoffice_formats::hwp_engine::{HwpControlLayoutItem, HwpEditorSession};
use serde_json::{json, Value};

fn layout_items(session: &HwpEditorSession) -> Vec<HwpControlLayoutItem> {
    session
        .get_page_control_layout(0)
        .expect("page 0 control layout")
}

fn item_of<'a>(
    items: &'a [HwpControlLayoutItem],
    kind: &str,
    control_idx: usize,
) -> &'a HwpControlLayoutItem {
    items
        .iter()
        .find(|item| item.kind == kind && item.control_idx == Some(control_idx))
        .unwrap_or_else(|| panic!("missing {kind} item ci={control_idx}: {items:?}"))
}

fn v1_tree(session: &HwpEditorSession) -> Value {
    serde_json::from_str(&session.editor().get_page_layer_tree_json(0).unwrap()).unwrap()
}

fn layer_ops<'a>(tree: &'a Value, plane: &str) -> &'a [Value] {
    tree["layers"]
        .as_array()
        .unwrap()
        .iter()
        .find(|layer| layer["plane"] == plane)
        .and_then(|layer| layer["ops"].as_array())
        .map(Vec::as_slice)
        .unwrap_or(&[])
}

fn path_bounds(op: &Value) -> Option<(f64, f64, f64, f64)> {
    let cmds = op["cmds"].as_array()?;
    let mut min_x = f64::INFINITY;
    let mut min_y = f64::INFINITY;
    let mut max_x = f64::NEG_INFINITY;
    let mut max_y = f64::NEG_INFINITY;
    for point in cmds {
        let (Some(x), Some(y)) = (point["x"].as_f64(), point["y"].as_f64()) else {
            continue;
        };
        min_x = min_x.min(x);
        min_y = min_y.min(y);
        max_x = max_x.max(x);
        max_y = max_y.max(y);
    }
    min_x
        .is_finite()
        .then_some((min_x, min_y, max_x - min_x, max_y - min_y))
}

fn assert_close(actual: f64, expected: f64, tolerance: f64, label: &str) {
    assert!(
        (actual - expected).abs() <= tolerance,
        "{label}: actual {actual:.3} expected {expected:.3} (tolerance {tolerance})"
    );
}

fn equation_ops(tree: &Value) -> Vec<(f64, f64, f64, f64)> {
    let mut out = Vec::new();
    for plane in ["behindText", "body", "inFrontOfText"] {
        for op in layer_ops(tree, plane) {
            if op["op"].as_str() != Some("textRun") {
                continue;
            }
            let family = op["font_family"].as_str().unwrap_or("");
            if !family.contains("Latin Modern Math") {
                continue;
            }
            let (Some(x), Some(y), Some(fs), Some(w)) = (
                op["x"].as_f64(),
                op["y"].as_f64(),
                op["font_size_px"].as_f64(),
                op["width_px"].as_f64(),
            ) else {
                continue;
            };
            out.push((x, y, fs, w));
        }
    }
    out
}

#[test]
fn inline_equation_layout_tracks_v1_rendered_glyphs_after_a_table() {
    let mut session = HwpEditorSession::create_blank(Some("layout-equation.hwp".to_string()));
    session
        .execute_batch(
            "pd1193-equation",
            &[
                json!({ "InsertEquation": { "section": 0, "paragraph_index": 1, "script": "x^2 + y^2" } }),
                json!({
                    "UpdateEquation": {
                        "section": 0,
                        "paragraph": 1,
                        "control_index": 0,
                        "script": "x^2 + y^2",
                        "base_size_pt": 12.0,
                        "color": { "r": 0, "g": 0, "b": 0 }
                    }
                }),
                json!({ "InsertTable": { "section": 0, "paragraph_index": 1, "rows": 2, "cols": 2 } }),
            ],
        )
        .expect("insert equation and table");

    let tree = v1_tree(&session);
    let items = layout_items(&session);

    let table = item_of(&items, "table", 0);
    let table_debug = tree["debugOps"]
        .as_array()
        .unwrap()
        .iter()
        .find(|op| op["is_table"] == true)
        .expect("table debug box");
    assert_close(table.x, table_debug["x"].as_f64().unwrap(), 0.01, "table x");
    assert_close(table.y, table_debug["y"].as_f64().unwrap(), 0.01, "table y");
    assert_close(
        table.w,
        table_debug["width"].as_f64().unwrap(),
        0.01,
        "table w",
    );
    assert_close(
        table.h,
        table_debug["height"].as_f64().unwrap(),
        0.01,
        "table h",
    );

    let equation = item_of(&items, "equation", 0);
    assert_eq!(equation.sec_idx, Some(0));
    assert_eq!(equation.para_idx, Some(2));
    let ops = equation_ops(&tree);
    assert!(!ops.is_empty(), "v1 renderer emitted equation glyph runs");
    let min_x = ops
        .iter()
        .map(|(x, _, _, _)| *x)
        .fold(f64::INFINITY, f64::min);
    let max_x = ops
        .iter()
        .map(|(x, _, _, w)| x + w)
        .fold(f64::NEG_INFINITY, f64::max);
    assert_close(equation.x, min_x, 0.5, "equation x matches rendered start");
    assert_close(
        equation.x + equation.w,
        max_x,
        1.0,
        "equation right edge matches rendered glyphs",
    );
    let max_baseline = ops
        .iter()
        .map(|(_, y, _, _)| *y)
        .fold(f64::NEG_INFINITY, f64::max);
    assert!(
        equation.y <= max_baseline && max_baseline <= equation.y + equation.h,
        "equation box {}..{} covers rendered baseline {max_baseline}",
        equation.y,
        equation.y + equation.h
    );
    assert_close(equation.h, 23.36 - 4.0, 0.5, "equation layout height");
}

#[test]
fn deferred_and_floating_shapes_lines_and_picture_placeholders_match_v1_ops() {
    let mut session = HwpEditorSession::create_blank(Some("layout-objects.hwp".to_string()));
    {
        let doc = session.editor_mut().core_mut().document_mut();
        let top = ShapeObject {
            kind: ShapeKind::Rectangle,
            width: HwpUnit::from_mm(30.0),
            height: HwpUnit::from_mm(20.0),
            wrap_mode: TextWrapMode::TopAndBottom,
            ..ShapeObject::default()
        };

        let behind = ShapeObject {
            kind: ShapeKind::Rectangle,
            width: HwpUnit::from_mm(20.0),
            height: HwpUnit::from_mm(10.0),
            wrap_mode: TextWrapMode::BehindText,
            x_offset: HwpUnit::from_mm(10.0),
            y_offset: HwpUnit::from_mm(5.0),
            ..ShapeObject::default()
        };

        let line = ShapeObject {
            kind: ShapeKind::Line,
            width: HwpUnit::from_mm(40.0),
            height: HwpUnit::from_mm(12.0),
            wrap_mode: TextWrapMode::InFrontOfText,
            points: vec![
                (HwpUnit::ZERO, HwpUnit::ZERO),
                (HwpUnit::from_mm(40.0), HwpUnit::from_mm(12.0)),
            ],
            ..ShapeObject::default()
        };

        let textbox = TextBoxObject {
            width: HwpUnit::from_mm(35.0),
            height: HwpUnit::from_mm(18.0),
            border_fill_id: 1,
            treat_as_char: false,
            wrap_mode: TextWrapMode::TopAndBottom,
            paragraphs: vec![Paragraph::from_text("상자")],
        };

        let picture = PictureObject {
            bin_item_id: 900,
            width: HwpUnit::from_mm(24.0),
            height: HwpUnit::from_mm(16.0),
            treat_as_char: false,
            wrap_mode: TextWrapMode::TopAndBottom,
            alt_text: String::new(),
        };

        let paragraph = &mut doc.sections[0].paragraphs[0];
        paragraph.runs = vec![
            Run::text(0, "abc "),
            Run::control(0, InlineControl::Shape(Box::new(top))),
            Run::control(0, InlineControl::Shape(Box::new(behind))),
            Run::control(0, InlineControl::Shape(Box::new(line))),
            Run::control(0, InlineControl::TextBox(Box::new(textbox))),
            Run::control(0, InlineControl::Picture(picture)),
        ];
        session.editor_mut().core_mut().invalidate_caches();
    }

    let tree = v1_tree(&session);
    let items = layout_items(&session);

    let top = item_of(&items, "shape", 0);
    let top_path = layer_ops(&tree, "body")
        .iter()
        .find_map(path_bounds)
        .expect("deferred rectangle path");
    assert_close(top.x, top_path.0, 0.05, "top shape x");
    assert_close(top.y, top_path.1, 0.05, "top shape y");
    assert_close(top.w, top_path.2, 0.05, "top shape w");
    assert_close(top.h, top_path.3, 0.05, "top shape h");

    let behind = item_of(&items, "shape", 1);
    assert_close(behind.x, 10.0 * 96.0 / 25.4, 0.05, "paper float x");
    assert_close(behind.y, 5.0 * 96.0 / 25.4, 0.05, "paper float y");
    assert_eq!(behind.plane, 1);
    assert_eq!(behind.wrap, Some("behindText"));
    assert_close(behind.w, 20.0 * 96.0 / 25.4, 0.05, "paper float w");
    assert_close(behind.h, 10.0 * 96.0 / 25.4, 0.05, "paper float h");

    let line = item_of(&items, "line", 2);
    assert_eq!(line.plane, 3);
    let (Some(x1), Some(y1), Some(x2), Some(y2)) = (line.x1, line.y1, line.x2, line.y2) else {
        panic!("line endpoints missing: {line:?}");
    };
    let rendered_line = layer_ops(&tree, "inFrontOfText")
        .iter()
        .find(|op| op["op"] == "strokeLine")
        .expect("line stroke");
    assert_close(x1, rendered_line["x1"].as_f64().unwrap(), 0.05, "line x1");
    assert_close(y1, rendered_line["y1"].as_f64().unwrap(), 0.05, "line y1");
    assert_close(x2, rendered_line["x2"].as_f64().unwrap(), 0.05, "line x2");
    assert_close(y2, rendered_line["y2"].as_f64().unwrap(), 0.05, "line y2");

    // Text boxes share the `shape` kind and use their own control ordinal, so they are the
    // second `shape` entry with control index 0 in this paragraph.
    let textbox = items
        .iter()
        .filter(|item| item.kind == "shape" && item.control_idx == Some(0))
        .nth(1)
        .expect("text box layout item");
    let textbox_rect = layer_ops(&tree, "body")
        .iter()
        .filter_map(path_bounds)
        .find(|(_, _, w, _)| (*w - textbox.w).abs() < 0.05)
        .unwrap_or_else(|| panic!("rendered text box path for {textbox:?}"));
    assert_close(textbox.x, textbox_rect.0, 0.05, "text box x");
    assert_close(textbox.y, textbox_rect.1, 0.05, "text box y");
    assert_close(textbox.w, textbox_rect.2, 0.05, "text box w");
    assert_close(textbox.h, textbox_rect.3, 0.05, "text box h");

    let image = item_of(&items, "image", 0);
    assert_eq!(image.missing, Some(true));
    let placeholder = layer_ops(&tree, "body")
        .iter()
        .find(|op| op["op"] == "fillRect" && op["color"]["r"] == 241)
        .expect("missing picture placeholder");
    assert_close(
        image.x,
        placeholder["x"].as_f64().unwrap(),
        0.05,
        "picture x",
    );
    assert_close(
        image.y,
        placeholder["y"].as_f64().unwrap(),
        0.05,
        "picture y",
    );
    assert_close(
        image.w,
        placeholder["width"].as_f64().unwrap(),
        0.05,
        "picture w",
    );
    assert_close(
        image.h,
        placeholder["height"].as_f64().unwrap(),
        0.05,
        "picture h",
    );
}

#[test]
fn cell_note_and_unindexed_controls_stay_fail_closed() {
    let mut session = HwpEditorSession::create_blank(Some("layout-boundary.hwp".to_string()));
    {
        let doc = session.editor_mut().core_mut().document_mut();
        // Table cell equation: the v1 layer tree only exposes the outer table box.
        let mut table = Table::new_grid(7, 1, 1, HwpUnit::from_mm(60.0));
        if let Some(cell) = table.cell_mut(0, 0) {
            cell.paragraphs = vec![Paragraph::with_equation(EquationObject::new("x^2"))];
        }
        // Footnote equation: rendered by the v1 note run as plain text, no object box.
        let note = FootnoteObject {
            number: 1,
            is_endnote: false,
            paragraphs: vec![Paragraph::with_equation(EquationObject::new("a over b"))],
        };
        let chart = ChartObject {
            title: "차트".to_string(),
            kind: Default::default(),
            categories: vec!["A".to_string()],
            series: Vec::new(),
            width: HwpUnit::from_mm(40.0),
            height: HwpUnit::from_mm(25.0),
        };
        let paragraph = &mut doc.sections[0].paragraphs[0];
        paragraph.runs = vec![
            Run::control(0, InlineControl::Table(Box::new(table))),
            Run::control(0, InlineControl::Footnote(Box::new(note))),
            Run::control(0, InlineControl::Chart(Box::new(chart))),
        ];
        session.editor_mut().core_mut().invalidate_caches();
    }
    let items = layout_items(&session);
    assert_eq!(items.iter().filter(|item| item.kind == "table").count(), 1);
    // The cell equation carries an internal cellPath address, and the note typesetting pass
    // lays out the note equation with its noteRef selection box.
    let cell_equations: Vec<_> = items
        .iter()
        .filter(|item| item.kind == "equation" && item.cell_path.is_some())
        .collect();
    assert_eq!(
        cell_equations.len(),
        1,
        "cell equation has an internal cellPath address"
    );
    assert_eq!(cell_equations[0].cell_idx, Some(0));
    assert_eq!(cell_equations[0].cell_para_idx, Some(0));
    assert_eq!(cell_equations[0].outer_table_control_idx, Some(0));
    let note_equations: Vec<_> = items
        .iter()
        .filter(|item| {
            item.kind == "equation"
                && item.note_ref.is_some()
                && item.cell_path.is_none()
                && item.header_footer.is_none()
        })
        .collect();
    assert_eq!(
        note_equations.len(),
        1,
        "typeset note equations expose a selection box with a noteRef address"
    );
    let note = note_equations[0]
        .note_ref
        .as_ref()
        .expect("note equation carries its note address");
    assert_eq!(note.kind, "footnote");
    assert_eq!(note.section_idx, 0);
    assert_eq!(note.para_idx, 0);
    assert_eq!(note.control_idx, 0);
    assert_eq!(note.note_para_idx, 0);
    assert_eq!(note.inner_control_idx, 0);
    assert!(
        note_equations[0].x.is_finite()
            && note_equations[0].y.is_finite()
            && note_equations[0].w > 4.0
            && note_equations[0].h > 4.0
    );
    // Native chart controls surface as `ole` refs; legacy OLE promotion remains fail-closed in
    // the studio bridge contract test.
    assert_eq!(items.iter().filter(|item| item.kind == "ole").count(), 1);
    assert!(
        session.get_page_control_layout(99).is_err(),
        "out-of-range page fails closed"
    );
}
