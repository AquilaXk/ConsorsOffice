//! PD-1204: caption body rendering, radial gradients, textbox margins/vertical alignment,
//! GIF/WebP bitmap effects and content-stable textbox property addressing.

use base64::Engine as _;
use consorsoffice_formats::hwp_engine::model::{
    BinDataItem, InlineControl, Paragraph, PictureObject, Run, ShapeKind, ShapeObject, Table,
    TextBoxObject, TextWrapMode,
};
use consorsoffice_formats::hwp_engine::{
    layout_hwp_bytes, render_hwp_page_svg, render_hwp_to_pdf_default, render_hwp_to_pngs,
    HwpEditorSession,
};
use consorsoffice_formats::hwp_engine::{ColorRef, HwpUnit, RenderProfile};
use serde_json::{json, Value};

const GIF_B64: &str = "R0lGODdhAgACAIEAAP///wD/AP8AAAAA/ywAAAAAAgACAAAIBwAFBBgAICAAOw==";
const WEBP_B64: &str =
    "UklGRjoAAABXRUJQVlA4IC4AAACQAQCdASoCAAIAAUAmJaQAAudZtgAA/vZ//5wOIS38q//7Rj88te91eiYeAAAA";

fn tiny_png() -> Vec<u8> {
    base64::engine::general_purpose::STANDARD
        .decode("iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFElEQVR42mP8z8BQz0AEYBxVSF+FABJADveWkH6oAAAAAElFTkSuQmCC")
        .expect("png fixture")
}

fn fixture(ext: &str, bytes: Vec<u8>) -> HwpEditorSession {
    let mut session = HwpEditorSession::create_blank(Some("remaining.hwp".to_string()));
    {
        let doc = session.editor_mut().core_mut().document_mut();
        doc.doc_info.bin_data.push(BinDataItem {
            id: 1,
            name: "img".to_string(),
            ext: ext.to_string(),
            data: bytes,
        });
        let mut table = Table::new_grid(1, 1, 1, HwpUnit::from_mm(60.0));
        if let Some(cell) = table.cell_mut(0, 0) {
            cell.paragraphs = vec![Paragraph::from_text("셀")];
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
                    paragraphs: vec![Paragraph::from_text("글상자")],
                })),
            ),
            Run::control(0, InlineControl::Table(Box::new(table))),
        ];
        session.editor_mut().core_mut().invalidate_caches();
    }
    session
}

fn flat_ops(tree: &Value) -> Vec<Value> {
    tree["layers"]
        .as_array()
        .map(|layers| {
            layers
                .iter()
                .flat_map(|layer| layer["ops"].as_array().cloned().unwrap_or_default())
                .collect()
        })
        .unwrap_or_default()
}

fn text_runs(tree: &Value, text: &str) -> Vec<Value> {
    flat_ops(tree)
        .into_iter()
        .filter(|op| op["op"] == "textRun" && op["text"] == text)
        .collect()
}

fn picture_box(tree: &Value) -> (f64, f64, f64, f64) {
    flat_ops(tree)
        .into_iter()
        .find(|op| op["op"] == "drawImage")
        .map(|op| {
            (
                op["x"].as_f64().unwrap(),
                op["y"].as_f64().unwrap(),
                op["width"].as_f64().unwrap(),
                op["height"].as_f64().unwrap(),
            )
        })
        .expect("picture box")
}

#[test]
fn caption_text_renders_above_and_below_objects_and_roundtrips() {
    let mut session = fixture("png", tiny_png());
    session
        .set_picture_properties(
            0,
            0,
            0,
            &json!({
                "hasCaption": true,
                "captionDirection": "Bottom",
                "captionText": "그림 캡션",
                "captionSpacing": 300,
            }),
        )
        .expect("picture caption");
    assert_eq!(
        session.get_picture_properties(0, 0, 0).unwrap()["captionText"],
        json!("그림 캡션")
    );
    let tree: Value =
        serde_json::from_str(&session.get_page_layer_tree_augmented_json(0).unwrap()).unwrap();
    let (_, box_y, _, box_h) = picture_box(&tree);
    let bottom_runs = text_runs(&tree, "그림 캡션");
    assert_eq!(bottom_runs.len(), 1, "bottom caption rendered once");
    let bottom_y = bottom_runs[0]["y"].as_f64().unwrap();
    assert!(
        bottom_y > box_y + box_h + 3.5,
        "bottom caption baseline {bottom_y} below picture ({} + {box_h})",
        box_y
    );
    let svg = session.render_page_svg(0, false).expect("caption svg");
    assert!(svg.contains("그림 캡션"), "caption in screen svg");

    session
        .set_picture_properties(
            0,
            0,
            0,
            &json!({ "captionDirection": "Top", "captionText": "위쪽 캡션" }),
        )
        .expect("top caption");
    let tree: Value =
        serde_json::from_str(&session.get_page_layer_tree_augmented_json(0).unwrap()).unwrap();
    let (_, box_y, _, _) = picture_box(&tree);
    let top_runs = text_runs(&tree, "위쪽 캡션");
    assert_eq!(top_runs.len(), 1, "top caption rendered");
    assert!(
        top_runs[0]["y"].as_f64().unwrap() < box_y,
        "top caption baseline {} above picture {box_y}",
        top_runs[0]["y"]
    );

    // Shape and textbox captions use the same emission path.
    session
        .set_shape_properties(
            0,
            0,
            0,
            &json!({
                "hasCaption": true,
                "captionDirection": "Bottom",
                "captionText": "도형 캡션",
                "captionSpacing": 150,
            }),
        )
        .expect("shape caption");
    session
        .set_shape_properties(
            0,
            0,
            1,
            &json!({
                "hasCaption": true,
                "captionDirection": "Top",
                "captionText": "글상자 캡션",
                "captionSpacing": 150,
            }),
        )
        .expect("textbox caption");
    let tree: Value =
        serde_json::from_str(&session.get_page_layer_tree_augmented_json(0).unwrap()).unwrap();
    assert_eq!(text_runs(&tree, "도형 캡션").len(), 1);
    assert_eq!(text_runs(&tree, "글상자 캡션").len(), 1);

    // Print pages, PNG and PDF share the converted tree.
    let print: Value = serde_json::from_str(&session.get_print_pages_json().unwrap()).unwrap();
    assert!(print[0]["svg"].as_str().unwrap().contains("도형 캡션"));
    let pngs = render_hwp_to_pngs(&session.export_hwp().unwrap(), 72.0).expect("pngs");
    assert!(pngs[0].starts_with(b"\x89PNG"));
    assert!(render_hwp_to_pdf_default(&session.export_hwp().unwrap())
        .unwrap()
        .starts_with(b"%PDF"));

    for (label, bytes) in [
        ("hwp", session.export_hwp().expect("export hwp")),
        ("hwpx", session.export_hwpx().expect("export hwpx")),
    ] {
        let reopened = HwpEditorSession::open_bytes(&bytes, None, Some(format!("cap.{label}")))
            .expect("reopen");
        assert_eq!(
            reopened.get_picture_properties(0, 0, 0).unwrap()["captionText"],
            json!("위쪽 캡션"),
            "{label}"
        );
        assert_eq!(
            reopened.get_shape_properties(0, 0, 0).unwrap()["captionText"],
            json!("도형 캡션"),
            "{label}"
        );
        assert_eq!(
            reopened.get_shape_properties(0, 0, 1).unwrap()["captionText"],
            json!("글상자 캡션"),
            "{label}"
        );
        let svg = reopened.render_page_svg(0, false).expect("reopened svg");
        assert!(svg.contains("위쪽 캡션"), "{label} reopened caption svg");
        let paint = layout_hwp_bytes(&bytes, RenderProfile::Print).expect("layout");
        let export_svg = render_hwp_page_svg(&paint, 0).expect("export svg");
        assert!(
            export_svg.contains("도형 캡션"),
            "{label} export caption svg"
        );
    }
}

#[test]
fn radial_gradient_emits_radial_brush_across_renderers_and_roundtrips() {
    let mut session = fixture("png", tiny_png());
    session
        .set_shape_properties(
            0,
            0,
            0,
            &json!({
                "fillType": "gradient",
                "gradientType": 5,
                "gradientCenterX": 40,
                "gradientCenterY": 60,
                "gradientStartColor": 16_711_680,
                "gradientEndColor": 255,
                "fillAlpha": 220,
            }),
        )
        .expect("radial gradient");
    let tree: Value =
        serde_json::from_str(&session.get_page_layer_tree_augmented_json(0).unwrap()).unwrap();
    let radial = flat_ops(&tree)
        .into_iter()
        .find(|op| op["op"] == "fillRadialGradient")
        .expect("fillRadialGradient op");
    let (x, y, w, h) = (
        radial["x"].as_f64().unwrap(),
        radial["y"].as_f64().unwrap(),
        radial["width"].as_f64().unwrap(),
        radial["height"].as_f64().unwrap(),
    );
    let cx = radial["cx"].as_f64().unwrap();
    let cy = radial["cy"].as_f64().unwrap();
    assert!((cx - (x + w * 0.4)).abs() < 0.01, "center x {cx}");
    assert!((cy - (y + h * 0.6)).abs() < 0.01, "center y {cy}");
    assert!(radial["r"].as_f64().unwrap() > 0.0);

    let svg = session.render_page_svg(0, false).expect("radial svg");
    assert!(svg.contains("<radialGradient"), "radial svg definition");
    assert!(!svg.contains("<linearGradient"), "no linear approximation");
    let bytes = session.export_hwp().expect("export");
    let pngs = render_hwp_to_pngs(&bytes, 72.0).expect("radial pngs");
    assert!(pngs[0].starts_with(b"\x89PNG"));
    assert!(render_hwp_to_pdf_default(&bytes)
        .unwrap()
        .starts_with(b"%PDF"));
    let print: Value = serde_json::from_str(&session.get_print_pages_json().unwrap()).unwrap();
    assert!(print[0]["svg"]
        .as_str()
        .unwrap()
        .contains("<radialGradient"));

    for (label, exported) in [
        ("hwp", bytes),
        ("hwpx", session.export_hwpx().expect("export hwpx")),
    ] {
        let reopened = HwpEditorSession::open_bytes(&exported, None, Some(format!("rad.{label}")))
            .expect("reopen");
        let props = reopened.get_shape_properties(0, 0, 0).unwrap();
        assert_eq!(props["gradientType"], json!(5), "{label}");
        assert_eq!(props["gradientCenterX"], json!(40), "{label}");
        let paint = layout_hwp_bytes(&exported, RenderProfile::Print).expect("layout");
        let svg = render_hwp_page_svg(&paint, 0).expect("svg");
        assert!(svg.contains("<radialGradient"), "{label} export radial svg");
    }
}

#[test]
fn textbox_margins_and_vertical_alignment_reposition_text_and_roundtrip() {
    let mut session = fixture("png", tiny_png());
    let tree: Value =
        serde_json::from_str(&session.get_page_layer_tree_augmented_json(0).unwrap()).unwrap();
    let before = text_runs(&tree, "글상자")
        .into_iter()
        .next()
        .expect("initial textbox text");
    let base_x = before["x"].as_f64().unwrap();
    let base_y = before["y"].as_f64().unwrap();

    session
        .set_shape_properties(
            0,
            0,
            1,
            &json!({
                "tbMarginLeft": 2250,
                "tbMarginRight": 750,
                "tbMarginTop": 750,
                "tbMarginBottom": 750,
                "tbVerticalAlign": "Center",
            }),
        )
        .expect("textbox margins");
    let tree: Value =
        serde_json::from_str(&session.get_page_layer_tree_augmented_json(0).unwrap()).unwrap();
    let center = text_runs(&tree, "글상자")
        .into_iter()
        .next()
        .expect("shifted textbox text");
    let center_x = center["x"].as_f64().unwrap();
    let center_y = center["y"].as_f64().unwrap();
    assert!(
        (center_x - (base_x + 22.0)).abs() < 0.5,
        "30px left margin replaces v1 8px pad: {base_x} -> {center_x}"
    );
    assert!(center_y > base_y + 10.0, "center alignment moves down");
    let clip = flat_ops(&tree)
        .into_iter()
        .find(|op| op["op"] == "clipRectPush")
        .expect("textbox clip");
    assert!((clip["x"].as_f64().unwrap() - (base_x - 8.0 + 30.0)).abs() < 0.6);
    assert!(
        (clip["width"].as_f64().unwrap() - (HwpUnit::from_mm(50.0).to_px() - 40.0)).abs() < 0.6
    );

    session
        .set_shape_properties(0, 0, 1, &json!({ "tbVerticalAlign": "Bottom" }))
        .expect("textbox bottom align");
    let tree: Value =
        serde_json::from_str(&session.get_page_layer_tree_augmented_json(0).unwrap()).unwrap();
    let bottom = text_runs(&tree, "글상자").into_iter().next().unwrap();
    assert!(
        bottom["y"].as_f64().unwrap() > center_y + 5.0,
        "bottom alignment lower than center"
    );
    let svg = session.render_page_svg(0, false).expect("textbox svg");
    assert!(svg.contains("글상자"));
    for (label, bytes) in [
        ("hwp", session.export_hwp().expect("export hwp")),
        ("hwpx", session.export_hwpx().expect("export hwpx")),
    ] {
        let reopened = HwpEditorSession::open_bytes(&bytes, None, Some(format!("tb.{label}")))
            .expect("reopen");
        let props = reopened.get_shape_properties(0, 0, 1).unwrap();
        assert_eq!(props["tbMarginLeft"], json!(2250), "{label}");
        assert_eq!(props["tbVerticalAlign"], json!("Bottom"), "{label}");
        let tree: Value =
            serde_json::from_str(&reopened.get_page_layer_tree_augmented_json(0).unwrap()).unwrap();
        let reopened_run = text_runs(&tree, "글상자").into_iter().next().unwrap();
        assert!(
            reopened_run["y"].as_f64().unwrap() > base_y + 10.0,
            "{label} alignment survives reopen"
        );
    }
}

#[test]
fn textbox_properties_survive_content_edits_and_resizing() {
    let mut session = fixture("png", tiny_png());
    session
        .set_shape_properties(
            0,
            0,
            1,
            &json!({
                "tbMarginLeft": 900,
                "tbMarginTop": 300,
                "fillType": "solid",
                "fillBgColor": 16_711_680,
                "fillAlpha": 180,
            }),
        )
        .expect("textbox props");
    {
        let doc = session.editor_mut().core_mut().document_mut();
        for run in &mut doc.sections[0].paragraphs[0].runs {
            if let Some(InlineControl::TextBox(tb)) = &mut run.control {
                tb.paragraphs = vec![Paragraph::from_text("내용을 크게 바꾼 글상자")];
            }
        }
        session.editor_mut().core_mut().invalidate_caches();
    }
    let after_edit = session
        .get_shape_properties(0, 0, 1)
        .expect("props after content edit");
    assert_eq!(after_edit["tbMarginLeft"], json!(900));
    assert_eq!(after_edit["fillType"], json!("solid"));
    assert_eq!(after_edit["fillBgColor"], json!(16_711_680));
    let cache = serde_json::to_value(session.build_editor_cache()).unwrap();
    let textbox_ctrl = cache["sections"][0]["paragraphs"][0]["controls"]
        .as_array()
        .unwrap()
        .iter()
        .find(|ctrl| ctrl["kind"] == "textbox")
        .expect("textbox control");
    assert_eq!(textbox_ctrl["shapeProps"]["tbMarginLeft"], json!(900));

    session
        .set_shape_properties(0, 0, 1, &json!({ "width": 6000, "tbMarginRight": 600 }))
        .expect("resize textbox");
    let resized = session.get_shape_properties(0, 0, 1).unwrap();
    assert_eq!(resized["width"], json!(6000));
    assert_eq!(resized["tbMarginLeft"], json!(900));
    assert_eq!(resized["tbMarginRight"], json!(600));

    for (label, bytes) in [
        ("hwp", session.export_hwp().expect("export hwp")),
        ("hwpx", session.export_hwpx().expect("export hwpx")),
    ] {
        let reopened = HwpEditorSession::open_bytes(&bytes, None, Some(format!("edit.{label}")))
            .expect("reopen");
        let props = reopened.get_shape_properties(0, 0, 1).unwrap();
        assert_eq!(props["tbMarginLeft"], json!(900), "{label}");
        assert_eq!(props["fillBgColor"], json!(16_711_680), "{label}");
    }
}

#[test]
fn gif_and_webp_pictures_get_pixel_effects_baked_to_png() {
    for (ext, b64, label) in [("gif", GIF_B64, "gif"), ("webp", WEBP_B64, "webp")] {
        let bytes = base64::engine::general_purpose::STANDARD
            .decode(b64)
            .expect("fixture decode");
        let mut session = fixture(ext, bytes);
        session
            .set_picture_properties(
                0,
                0,
                0,
                &json!({
                    "effect": "GrayScale",
                    "brightness": 15,
                    "cropLeft": 0,
                    "cropTop": 0,
                }),
            )
            .expect("picture effect");
        let tree: Value =
            serde_json::from_str(&session.get_page_layer_tree_augmented_json(0).unwrap()).unwrap();
        let image_op = flat_ops(&tree)
            .into_iter()
            .find(|op| op["op"] == "drawImage")
            .expect("baked drawImage");
        assert_eq!(
            image_op["mime"],
            json!("image/png"),
            "{label} re-encoded as png"
        );
        let baked = base64::engine::general_purpose::STANDARD
            .decode(image_op["data_base64"].as_str().unwrap())
            .expect("baked base64");
        let decoded = image::load_from_memory(&baked)
            .expect("baked png decodes")
            .to_rgba8();
        assert!(decoded.width() > 0 && decoded.height() > 0);
        assert!(
            decoded
                .pixels()
                .all(|pixel| pixel[0] == pixel[1] && pixel[1] == pixel[2]),
            "{label} grayscale effect applied to pixels"
        );
        let svg = session.render_page_svg(0, false).expect("svg");
        assert!(
            svg.contains("data:image/png;base64,"),
            "{label} svg png image"
        );
        let exported = session.export_hwp().expect("export");
        assert!(render_hwp_to_pngs(&exported, 72.0).expect("pngs")[0].starts_with(b"\x89PNG"));
    }
}
