//! PD-1203: extended object properties render through the page tree, SVG, PNG, PDF and export.

use consorsoffice_formats::hwp_engine::model::{
    InlineControl, PictureObject, Run, ShapeKind, ShapeObject, Table, TextBoxObject, TextWrapMode,
};
use consorsoffice_formats::hwp_engine::{
    layout_hwp_bytes, render_hwp_page_svg, render_hwp_to_pdf_default, render_hwp_to_pngs,
    HwpEditorSession,
};
use consorsoffice_formats::hwp_engine::{ColorRef, HwpUnit, RenderProfile};
use serde_json::{json, Value};

fn tiny_png() -> Vec<u8> {
    use base64::Engine as _;
    base64::engine::general_purpose::STANDARD
        .decode("iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFElEQVR42mP8z8BQz0AEYBxVSF+FABJADveWkH6oAAAAAElFTkSuQmCC")
        .expect("png fixture")
}

fn object_fixture() -> HwpEditorSession {
    let mut session = HwpEditorSession::create_blank(Some("render.hwp".to_string()));
    {
        let doc = session.editor_mut().core_mut().document_mut();
        doc.doc_info
            .bin_data
            .push(consorsoffice_formats::hwp_engine::model::BinDataItem {
                id: 1,
                name: "img".to_string(),
                ext: "png".to_string(),
                data: tiny_png(),
            });
        let mut table = Table::new_grid(1, 1, 1, HwpUnit::from_mm(60.0));
        if let Some(cell) = table.cell_mut(0, 0) {
            cell.paragraphs =
                vec![consorsoffice_formats::hwp_engine::model::Paragraph::from_text("셀")];
        }
        let paragraph = &mut doc.sections[0].paragraphs[0];
        paragraph.runs = vec![
            Run::text(0, "본문 "),
            Run::control(
                0,
                InlineControl::Picture(PictureObject {
                    bin_item_id: 1,
                    width: HwpUnit::from_mm(40.0),
                    height: HwpUnit::from_mm(30.0),
                    treat_as_char: true,
                    wrap_mode: TextWrapMode::Square,
                    alt_text: "그림".to_string(),
                }),
            ),
            Run::control(
                0,
                InlineControl::Shape(Box::new(ShapeObject {
                    kind: ShapeKind::Rectangle,
                    width: HwpUnit::from_mm(50.0),
                    height: HwpUnit::from_mm(20.0),
                    stroke_color: ColorRef::BLACK,
                    stroke_width: HwpUnit::from_mm(0.25),
                    fill_color: Some(ColorRef::WHITE),
                    ..ShapeObject::default()
                })),
            ),
            Run::control(
                0,
                InlineControl::TextBox(Box::new(TextBoxObject {
                    width: HwpUnit::from_mm(50.0),
                    height: HwpUnit::from_mm(20.0),
                    border_fill_id: 0,
                    treat_as_char: true,
                    wrap_mode: TextWrapMode::TopAndBottom,
                    paragraphs: vec![
                        consorsoffice_formats::hwp_engine::model::Paragraph::from_text("글상자"),
                    ],
                })),
            ),
            Run::control(0, InlineControl::Table(Box::new(table))),
        ];
        session.editor_mut().core_mut().invalidate_caches();
    }
    session
}

fn apply_extended(session: &mut HwpEditorSession) {
    session
        .set_picture_properties(
            0,
            0,
            0,
            &json!({
                "rotationAngle": 30,
                "horzFlip": true,
                "cropLeft": 10,
                "cropTop": 10,
                "brightness": 20,
                "contrast": -10,
                "effect": "GrayScale",
                "transparency": 20,
                "borderColor": 255,
                "borderWidth": 150,
                "paddingLeft": 10,
                "shadowType": 4,
                "shadowColor": 8421504,
                "shadowOffsetX": 150,
                "shadowOffsetY": 150,
                "shadowTransparency": 40,
                "glowEnabled": true,
                "glowColor": 65535,
                "glowSize": 8,
                "softEdgeEnabled": true,
                "softEdgeSize": 6,
                "reflectionEnabled": true,
                "reflectionSize": 30,
                "reflectionDistance": 10,
            }),
        )
        .expect("set picture props");
    session
        .set_shape_properties(
            0,
            0,
            0,
            &json!({
                "rotationAngle": 15,
                "horzFlip": true,
                "roundRate": 30,
                "lineType": 3,
                "borderColor": 255,
                "borderWidth": 150,
                "fillType": "gradient",
                "fillBgColor": 255,
                "fillPatColor": 65280,
                "fillPatType": -1,
                "fillAlpha": 200,
                "gradientType": 4,
                "gradientAngle": 90,
                "gradientStartColor": 16711680,
                "gradientEndColor": 255,
                "shadowType": 6,
                "shadowColor": 123456,
                "shadowOffsetX": 200,
                "shadowOffsetY": 200,
                "glowEnabled": true,
                "glowColor": 65535,
                "glowSize": 5,
                "reflectionEnabled": true,
                "reflectionSize": 20,
            }),
        )
        .expect("set shape props");
    session
        .set_shape_properties(
            0,
            0,
            1,
            &json!({
                "rotationAngle": -10,
                "fillType": "solid",
                "fillBgColor": 16711680,
                "fillAlpha": 180,
                "borderColor": 65280,
                "borderWidth": 225,
                "lineType": 1,
                "roundRate": 20,
            }),
        )
        .expect("set textbox props");
}

#[test]
fn extended_props_flow_into_tree_svg_png_pdf_and_export() {
    let mut session = object_fixture();
    apply_extended(&mut session);

    let tree_json = session
        .get_page_layer_tree_augmented_json(0)
        .expect("augmented tree");
    let tree: Value = serde_json::from_str(&tree_json).expect("tree json");
    let ops = tree["layers"].as_array().unwrap();
    let flat: Vec<&Value> = ops
        .iter()
        .flat_map(|layer| layer["ops"].as_array().unwrap().iter())
        .collect();
    assert!(
        flat.iter().any(|op| op["op"] == "fillGradient"),
        "shape gradient emitted"
    );
    assert!(
        flat.iter().any(|op| op["op"] == "transformPush"),
        "rotation transform emitted"
    );
    assert!(
        flat.iter()
            .any(|op| op["op"] == "strokeLine" && op["style"] == "Dot"),
        "dashed border emitted"
    );

    let svg = session.render_page_svg(0, false).expect("screen svg");
    assert!(svg.contains("<svg "), "svg root");
    assert!(
        svg.contains("linearGradient"),
        "gradient definition in svg: {svg}"
    );
    assert!(svg.contains("matrix("), "transform matrix in svg");
    assert!(svg.contains("<image"), "picture in svg");

    session
        .set_shape_properties(
            0,
            0,
            0,
            &json!({ "fillType": "solid", "fillPatType": 3, "fillPatColor": 65280, "fillBgColor": 16777215 }),
        )
        .expect("set pattern fill");
    let pattern_tree = session
        .get_page_layer_tree_augmented_json(0)
        .expect("pattern tree");
    assert!(pattern_tree.contains("fillHatch"), "pattern fill emitted");
    let pattern_svg = session.render_page_svg(0, false).expect("pattern svg");
    assert!(
        pattern_svg.contains("<pattern"),
        "pattern svg definition: {pattern_svg}"
    );
    // Restore gradient for export assertions.
    session
        .set_shape_properties(
            0,
            0,
            0,
            &json!({ "fillType": "gradient", "fillPatType": -1, "gradientAngle": 90 }),
        )
        .expect("restore gradient fill");

    let print_json = session.get_print_pages_json().expect("print pages");
    let print: Value = serde_json::from_str(&print_json).expect("print json");
    assert_eq!(print.as_array().unwrap().len(), 1);
    assert!(print[0]["svg"].as_str().unwrap().contains("<svg "));

    // HWP export round-trip keeps the extended metadata and the same render output.
    let bytes = session.export_hwp().expect("export hwp");
    let reopened = HwpEditorSession::open_bytes(&bytes, None, Some("render.hwp".into()))
        .expect("reopen exported hwp");
    let reopened_pic = reopened.get_picture_properties(0, 0, 0).expect("pic props");
    assert_eq!(reopened_pic["rotationAngle"], json!(30));
    assert_eq!(reopened_pic["cropLeft"], json!(10));
    let reopened_shape = reopened.get_shape_properties(0, 0, 0).expect("shape props");
    assert_eq!(reopened_shape["fillType"], json!("gradient"));
    assert_eq!(reopened_shape["roundRate"], json!(30));
    let reopened_tree = reopened
        .get_page_layer_tree_augmented_json(0)
        .expect("reopened augmented tree");
    assert!(
        reopened_tree.contains("fillGradient"),
        "reopened tree has gradient"
    );
    assert!(
        reopened_tree.contains("transformPush"),
        "reopened tree has transform"
    );

    // Export rendering paths read the metadata from the exported bytes.
    let paint = layout_hwp_bytes(&bytes, RenderProfile::Print).expect("layout exported hwp");
    let export_svg = render_hwp_page_svg(&paint, 0).expect("export svg");
    assert!(export_svg.contains("linearGradient"), "export svg gradient");
    assert!(export_svg.contains("matrix("), "export svg transform");
    let pngs = render_hwp_to_pngs(&bytes, 72.0).expect("pngs");
    assert_eq!(pngs.len(), 1);
    assert!(pngs[0].starts_with(b"\x89PNG"), "png signature");
    let pdf = render_hwp_to_pdf_default(&bytes).expect("pdf");
    assert!(pdf.starts_with(b"%PDF"), "pdf signature");

    // HWPX exports the same extended metadata and renders through the export paths.
    let hwpx = session.export_hwpx().expect("export hwpx");
    let reopened_hwpx = HwpEditorSession::open_bytes(&hwpx, None, Some("render.hwpx".into()))
        .expect("reopen exported hwpx");
    assert_eq!(
        reopened_hwpx.get_picture_properties(0, 0, 0).unwrap()["rotationAngle"],
        json!(30)
    );
    assert_eq!(
        reopened_hwpx.get_shape_properties(0, 0, 0).unwrap()["fillType"],
        json!("gradient")
    );
    let hwpx_paint = layout_hwp_bytes(&hwpx, RenderProfile::Print).expect("layout hwpx");
    let hwpx_svg = render_hwp_page_svg(&hwpx_paint, 0).expect("hwpx svg");
    assert!(
        hwpx_svg.contains("linearGradient"),
        "hwpx export svg gradient"
    );
    assert!(hwpx_svg.contains("matrix("), "hwpx export svg transform");
    let hwpx_pngs = render_hwp_to_pngs(&hwpx, 72.0).expect("hwpx pngs");
    assert!(hwpx_pngs[0].starts_with(b"\x89PNG"));
}

#[test]
fn note_equation_typesets_and_selects_inside_footnote_and_endnote() {
    use consorsoffice_formats::hwp_engine::model::{EquationObject, FootnoteObject, Paragraph};
    let mut session = HwpEditorSession::create_blank(Some("note.hwp".to_string()));
    {
        let doc = session.editor_mut().core_mut().document_mut();
        let footnote = FootnoteObject {
            number: 1,
            is_endnote: false,
            paragraphs: vec![
                Paragraph::from_text("각주 "),
                Paragraph::with_equation(EquationObject::new("a over b")),
            ],
        };
        let endnote = FootnoteObject {
            number: 1,
            is_endnote: true,
            paragraphs: vec![Paragraph::with_equation(EquationObject::new("c + d"))],
        };
        let paragraph = &mut doc.sections[0].paragraphs[0];
        paragraph.runs = vec![
            Run::text(0, "본문 "),
            Run::control(0, InlineControl::Footnote(Box::new(footnote))),
            Run::control(0, InlineControl::Footnote(Box::new(endnote))),
        ];
        session.editor_mut().core_mut().invalidate_caches();
    }
    let page_count = session.editor().page_count();
    assert!(
        page_count >= 2,
        "endnote uses a dedicated page: {page_count}"
    );
    let mut math_runs_total = 0usize;
    let mut note_items = Vec::new();
    let mut saw_note_boxes = false;
    for page in 0..page_count {
        let tree_json = session
            .get_page_layer_tree_augmented_json(page)
            .expect("augmented note tree");
        saw_note_boxes |= tree_json.contains("noteEquationBoxes");
        let tree: Value = serde_json::from_str(&tree_json).expect("tree json");
        let body_ops: Vec<&Value> = tree["layers"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|layer| layer["plane"] == "body")
            .flat_map(|layer| layer["ops"].as_array().unwrap().iter())
            .collect();
        math_runs_total += body_ops
            .iter()
            .filter(|op| {
                op["op"] == "textRun"
                    && op["font_family"]
                        .as_str()
                        .is_some_and(|family| family.contains("Latin Modern Math"))
            })
            .count();
        let items = session.get_page_control_layout(page).expect("layout");
        note_items.extend(
            items
                .into_iter()
                .filter(|item| item.kind == "equation" && item.note_ref.is_some()),
        );
    }
    assert!(saw_note_boxes, "note equation boxes attached");
    assert!(
        math_runs_total >= 3,
        "footnote/endnote equations render as math glyph runs: {math_runs_total}"
    );
    assert_eq!(note_items.len(), 2, "footnote and endnote equation boxes");
    let footnote_item = note_items
        .iter()
        .find(|item| item.note_ref.as_ref().is_some_and(|n| n.kind == "footnote"))
        .expect("footnote selection box");
    let nr = footnote_item.note_ref.as_ref().unwrap();
    assert_eq!(nr.control_idx, 0);
    assert_eq!(nr.note_para_idx, 1);
    assert_eq!(nr.inner_control_idx, 0);
    let endnote_item = note_items
        .iter()
        .find(|item| item.note_ref.as_ref().is_some_and(|n| n.kind == "endnote"))
        .expect("endnote selection box");
    assert_eq!(endnote_item.note_ref.as_ref().unwrap().inner_control_idx, 0);
    let svg = session.render_page_svg(0, false).expect("note svg");
    assert!(svg.contains("<svg "), "note page svg");
}

#[test]
fn extended_props_follow_object_across_paragraph_insert_delete_and_reopen() {
    use consorsoffice_formats::hwp_engine::model::Paragraph;
    let mut session = object_fixture();
    apply_extended(&mut session);
    {
        let doc = session.editor_mut().core_mut().document_mut();
        doc.sections[0]
            .paragraphs
            .insert(0, Paragraph::from_text("맨 앞에 삽입한 문단"));
        session.editor_mut().core_mut().invalidate_caches();
    }
    let picture = session
        .get_picture_properties(0, 1, 0)
        .expect("picture after insert");
    assert_eq!(picture["rotationAngle"], json!(30));
    assert_eq!(picture["cropLeft"], json!(10));
    let shape = session
        .get_shape_properties(0, 1, 0)
        .expect("shape after insert");
    assert_eq!(shape["fillType"], json!("gradient"));
    assert_eq!(shape["roundRate"], json!(30));
    let cache = serde_json::to_value(session.build_editor_cache()).unwrap();
    let controls = cache["sections"][0]["paragraphs"][1]["controls"]
        .as_array()
        .unwrap();
    let pic_ctrl = controls
        .iter()
        .find(|c| c["kind"] == "picture")
        .expect("picture control");
    assert_eq!(pic_ctrl["pictureProps"]["rotationAngle"], json!(30));
    let shape_ctrl = controls
        .iter()
        .find(|c| c["kind"] == "shape")
        .expect("shape control");
    assert_eq!(shape_ctrl["shapeProps"]["fillType"], json!("gradient"));
    let tree = session
        .get_page_layer_tree_augmented_json(0)
        .expect("tree after insert");
    assert!(tree.contains("fillGradient"));
    assert!(tree.contains("transformPush"));

    let bytes = session.export_hwp().expect("export");
    let mut reopened = HwpEditorSession::open_bytes(&bytes, None, None).expect("reopen");
    assert_eq!(
        reopened.get_picture_properties(0, 1, 0).unwrap()["rotationAngle"],
        json!(30)
    );
    {
        let doc = reopened.editor_mut().core_mut().document_mut();
        doc.sections[0].paragraphs.remove(0);
        reopened.editor_mut().core_mut().invalidate_caches();
    }
    assert_eq!(
        reopened.get_picture_properties(0, 0, 0).unwrap()["rotationAngle"],
        json!(30)
    );
    assert_eq!(
        reopened.get_shape_properties(0, 0, 0).unwrap()["roundRate"],
        json!(30)
    );
}
