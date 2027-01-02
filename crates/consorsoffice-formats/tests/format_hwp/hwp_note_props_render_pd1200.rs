//! PD-1200: stored-only note object fields render across trees/output paths, textbox-aware
//! addressing survives round-trips, and protected/distribution exports carry encrypted note
//! metadata with fail-closed tamper handling.

use consorsoffice_formats::hwp_engine::model::{
    BinDataItem, FootnoteObject, InlineControl, Paragraph, PictureObject, Run, ShapeKind,
    ShapeObject, TextBoxObject, TextWrapMode,
};
use consorsoffice_formats::hwp_engine::{ColorRef, HwpUnit};
use serde_json::{json, Value};

use consorsoffice_formats::hwp_engine::{
    HwpDistributionOptions, HwpEditorSession, HwpNoteRef, HwpSecurityLevel,
};

fn bin_png() -> BinDataItem {
    BinDataItem {
        id: 1,
        name: "BIN0001.png".to_string(),
        ext: "png".to_string(),
        data: crate::image_fixture::make_png(16, 16, 2, 3),
    }
}

fn bgr(r: u8, g: u8, b: u8) -> u32 {
    (u32::from(b) << 16) | (u32::from(g) << 8) | u32::from(r)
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

fn all_ops(tree: &Value) -> Vec<Value> {
    tree["layers"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|layer| layer["plane"] != "background")
        .flat_map(|layer| layer["ops"].as_array().cloned().unwrap_or_default())
        .collect()
}

fn path_bbox(op: &Value) -> (f64, f64, f64, f64) {
    let mut min_x = f64::INFINITY;
    let mut min_y = f64::INFINITY;
    let mut max_x = f64::NEG_INFINITY;
    let mut max_y = f64::NEG_INFINITY;
    let mut visit = |x: Option<f64>, y: Option<f64>| {
        if let (Some(x), Some(y)) = (x, y) {
            min_x = min_x.min(x);
            max_x = max_x.max(x);
            min_y = min_y.min(y);
            max_y = max_y.max(y);
        }
    };
    if let Some(cmds) = op["cmds"].as_array() {
        for cmd in cmds {
            visit(cmd["x"].as_f64(), cmd["y"].as_f64());
            visit(cmd["x1"].as_f64(), cmd["y1"].as_f64());
            visit(cmd["x2"].as_f64(), cmd["y2"].as_f64());
            visit(cmd["cx"].as_f64(), cmd["cy"].as_f64());
        }
    } else {
        visit(
            Some(op["x"].as_f64().unwrap_or(0.0)),
            Some(op["y"].as_f64().unwrap_or(0.0)),
        );
        visit(
            Some(op["x"].as_f64().unwrap_or(0.0) + op["width"].as_f64().unwrap_or(0.0)),
            Some(op["y"].as_f64().unwrap_or(0.0) + op["height"].as_f64().unwrap_or(0.0)),
        );
    }
    (min_x, min_y, max_x, max_y)
}

fn styled_session() -> HwpEditorSession {
    let mut session = HwpEditorSession::create_blank(None);
    {
        let doc = session.editor_mut().core_mut().document_mut();
        doc.doc_info.bin_data.push(bin_png());
        let picture = PictureObject {
            bin_item_id: 1,
            width: HwpUnit::from_mm(30.0),
            height: HwpUnit::from_mm(20.0),
            treat_as_char: false,
            wrap_mode: TextWrapMode::TopAndBottom,
            alt_text: "각주 그림".to_string(),
        };
        let shape = ShapeObject {
            kind: ShapeKind::Rectangle,
            width: HwpUnit::from_mm(36.0),
            height: HwpUnit::from_mm(18.0),
            stroke_color: ColorRef::BLACK,
            stroke_width: HwpUnit::from_mm(0.25),
            fill_color: Some(ColorRef::WHITE),
            ..ShapeObject::default()
        };
        let textbox = TextBoxObject {
            width: HwpUnit::from_mm(42.0),
            height: HwpUnit::from_mm(16.0),
            border_fill_id: 1,
            treat_as_char: false,
            wrap_mode: TextWrapMode::TopAndBottom,
            paragraphs: vec![Paragraph::from_text("각주 글상자")],
        };
        let line = ShapeObject {
            kind: ShapeKind::Line,
            width: HwpUnit::from_mm(45.0),
            height: HwpUnit::from_mm(8.0),
            stroke_color: ColorRef::rgb(220, 38, 38),
            stroke_width: HwpUnit::from_mm(0.3),
            fill_color: None,
            points: Vec::new(),
            ..ShapeObject::default()
        };
        let shape_with_text = ShapeObject {
            kind: ShapeKind::Rectangle,
            width: HwpUnit::from_mm(34.0),
            height: HwpUnit::from_mm(14.0),
            stroke_color: ColorRef::BLACK,
            stroke_width: HwpUnit::from_mm(0.25),
            fill_color: Some(ColorRef::rgb(220, 252, 231)),
            paragraphs: vec![Paragraph::from_text("도형 글자 반전")],
            ..ShapeObject::default()
        };
        let textbox_mixed = TextBoxObject {
            width: HwpUnit::from_mm(36.0),
            height: HwpUnit::from_mm(14.0),
            border_fill_id: 1,
            treat_as_char: false,
            wrap_mode: TextWrapMode::TopAndBottom,
            paragraphs: vec![Paragraph::from_text("글상자 구분")],
        };
        let note_paragraphs = vec![
            {
                let mut p = Paragraph::from_text("각주 스타일 문단 ");
                p.runs
                    .push(Run::control(0, InlineControl::Picture(picture)));
                p.runs
                    .push(Run::control(0, InlineControl::Shape(Box::new(shape))));
                p.runs
                    .push(Run::control(0, InlineControl::TextBox(Box::new(textbox))));
                p
            },
            {
                let mut p = Paragraph::default();
                p.runs
                    .push(Run::control(0, InlineControl::Shape(Box::new(line))));
                p
            },
            {
                let mut p = Paragraph::from_text("혼합 문단 ");
                p.runs.push(Run::control(
                    0,
                    InlineControl::Shape(Box::new(shape_with_text)),
                ));
                p.runs.push(Run::control(
                    0,
                    InlineControl::TextBox(Box::new(textbox_mixed)),
                ));
                p
            },
        ];
        let root = &mut doc.sections[0].paragraphs[0];
        root.runs.push(Run::text(0, "본문 "));
        root.runs.push(Run::control(
            0,
            InlineControl::Footnote(Box::new(FootnoteObject {
                number: 1,
                is_endnote: false,
                paragraphs: note_paragraphs,
            })),
        ));
    }
    session.editor_mut().core_mut().invalidate_caches();
    session
}

fn apply_styles(session: &mut HwpEditorSession) {
    let picture = note_ref("footnote", 0, 0, 0);
    let shape = note_ref("footnote", 0, 0, 0);
    let textbox = note_ref("footnote", 0, 0, 0);
    let line = note_ref("footnote", 0, 1, 0);
    let mixed_shape = note_ref("footnote", 0, 2, 0);
    let mixed_textbox = note_ref("footnote", 0, 2, 0);

    session
        .set_note_object_properties(
            &picture,
            "picture",
            &json!({
                "paddingLeft": 150,
                "paddingRight": 150,
                "softEdgeEnabled": true,
                "softEdgeSize": 30,
                "shadowType": 1,
                "shadowColor": bgr(30, 41, 59),
                "shadowOffsetX": 150,
                "shadowOffsetY": 150,
                "shadowTransparency": 40,
                "reflectionEnabled": true,
                "reflectionSize": 30,
                "reflectionDistance": 10,
                "borderColor": bgr(100, 116, 139),
                "borderWidth": 150
            }),
        )
        .expect("picture props");

    session
        .set_note_object_properties(
            &shape,
            "shape",
            &json!({
                "fillType": "gradient",
                "gradientType": 2,
                "gradientStartColor": bgr(219, 234, 254),
                "gradientEndColor": bgr(37, 99, 235),
                "fillAlpha": 220,
                "borderColor": bgr(29, 78, 216),
                "borderWidth": 225,
                "lineType": 2,
                "roundRate": 20,
                "shadowType": 1,
                "shadowColor": bgr(15, 23, 42),
                "shadowOffsetX": 300,
                "shadowOffsetY": 300,
                "shadowTransparency": 35,
                "hasCaption": true,
                "captionText": "그러데이션 도형 캡션",
                "captionDirection": "Bottom",
                "captionVertAlign": "Center",
                "captionWidth": 4800,
                "captionSpacing": 300
            }),
        )
        .expect("shape props");

    session
        .set_note_object_properties(
            &textbox,
            "textbox",
            &json!({
                "fillType": "solid",
                "fillBgColor": bgr(254, 249, 195),
                "fillPatColor": bgr(245, 158, 11),
                "fillPatType": 0,
                "fillAlpha": 255,
                "borderColor": bgr(180, 83, 9),
                "borderWidth": 150,
                "lineType": 1,
                "roundRate": 15,
                "tbMarginLeft": 300,
                "tbMarginTop": 225,
                "tbMarginBottom": 150,
                "tbVerticalAlign": "Top",
                "shadowType": 1,
                "shadowColor": bgr(120, 53, 15),
                "shadowOffsetX": 150,
                "shadowOffsetY": 150,
                "shadowTransparency": 50
            }),
        )
        .expect("textbox props");

    session
        .set_note_object_properties(
            &line,
            "line",
            &json!({
                "borderColor": bgr(220, 38, 38),
                "borderWidth": 225,
                "lineType": 2,
                "lineEndShape": 1,
                "arrowEnd": 1,
                "arrowEndSize": 4,
                "arrowStart": 0,
                "shadowType": 1,
                "shadowColor": bgr(100, 116, 139),
                "shadowOffsetX": 150,
                "shadowOffsetY": 150,
                "shadowTransparency": 50
            }),
        )
        .expect("line props");

    session
        .set_note_object_properties(
            &mixed_shape,
            "shape",
            &json!({
                "fillType": "solid",
                "fillBgColor": bgr(220, 252, 231),
                "borderColor": bgr(22, 163, 74),
                "borderWidth": 150,
                "roundRate": 10,
                "rotationAngle": 8,
                "horzFlip": true,
                "shadowType": 1,
                "shadowColor": bgr(20, 83, 45),
                "shadowOffsetX": 150,
                "shadowOffsetY": 150,
                "shadowTransparency": 45
            }),
        )
        .expect("mixed shape props");

    session
        .set_note_object_properties(
            &mixed_textbox,
            "textbox",
            &json!({
                "fillType": "solid",
                "fillBgColor": bgr(224, 231, 255),
                "borderColor": bgr(67, 56, 202),
                "borderWidth": 150,
                "roundRate": 10,
                "tbMarginLeft": 225,
                "tbMarginTop": 150,
                "tbVerticalAlign": "Center"
            }),
        )
        .expect("mixed textbox props");
}

fn note_item(
    session: &HwpEditorSession,
    note_para: usize,
    object_kind: &str,
    inner: usize,
) -> consorsoffice_formats::hwp_engine::HwpControlLayoutItem {
    let display = session.display_page_count();
    for page in 0..display {
        for item in session.get_page_control_layout(page).unwrap() {
            let Some(nr) = item.note_ref.as_ref() else {
                continue;
            };
            if nr.note_para_idx == note_para
                && nr.inner_control_idx == inner
                && item.object_kind == Some(object_kind)
            {
                return item;
            }
        }
    }
    panic!("note item not found: para={note_para} kind={object_kind} inner={inner}");
}

#[test]
fn note_style_fields_render_across_tree_svg_png_pdf_and_roundtrip() {
    let mut session = styled_session();
    let _baseline_tree = session.get_page_layer_tree_augmented(0).unwrap();
    let baseline_svg = session
        .render_page_svg_output(0, false, Some("print"))
        .unwrap();
    let baseline_pdf = session.export_pdf_output(false);
    let baseline_hwp = session.export_hwp().unwrap();
    let baseline_png = consorsoffice_formats::hwp_engine::render_hwp_to_pngs(&baseline_hwp, 72.0)
        .unwrap()
        .remove(0);

    apply_styles(&mut session);
    let tree = session.get_page_layer_tree_augmented(0).unwrap();
    let ops = all_ops(&tree);
    let page_w = tree["widthPx"].as_f64().unwrap();
    let page_h = tree["heightPx"].as_f64().unwrap();
    for op in &ops {
        if op["cmds"].is_array() {
            let (min_x, min_y, max_x, max_y) = path_bbox(op);
            assert!(
                min_x >= -30.0
                    && min_y >= -30.0
                    && max_x <= page_w + 30.0
                    && max_y <= page_h + 30.0,
                "path coordinates stay inside the page: {min_x},{min_y}..{max_x},{max_y} op={op}"
            );
        }
    }
    let shape_item = note_item(&session, 0, "shape", 0);

    // Gradient fill clipped to the rounded rectangle path.
    let gradient = ops
        .iter()
        .find(|op| op["op"] == "fillGradient")
        .expect("gradient op");
    let stops = gradient["stops"].as_array().expect("stops");
    assert_eq!(stops[0][1]["r"], 219);
    assert_eq!(stops[1][1]["b"], 235);
    assert_eq!(stops[0][1]["a"], 220);
    assert!(gradient["width"].as_f64().unwrap() > 100.0);
    assert!(
        ops.iter()
            .filter(|op| op["op"] == "clipPathPush")
            .any(|op| op["cmds"]
                .as_array()
                .is_some_and(|cmds| cmds.iter().any(|cmd| cmd["c"] == "cubicTo"))),
        "rounded gradient path"
    );

    // Shadow under the gradient shape.
    let shadow = ops
        .iter()
        .find(|op| {
            op["op"] == "fillPath"
                && op["color"]["r"] == 15
                && op["color"]["g"] == 23
                && op["color"]["b"] == 42
        })
        .expect("shape shadow op");
    assert!(shadow["color"]["a"].as_u64().unwrap() < 255);
    let (sx0, sy0, sx1, sy1) = path_bbox(shadow);
    assert!(
        (sx1 - sx0) <= shape_item.w + 24.0 && (sy1 - sy0) <= shape_item.h + 24.0,
        "shadow path keeps the shape bounds: {sx0},{sy0}..{sx1},{sy1}"
    );

    // Hatch fill on the textbox.
    let hatch = ops
        .iter()
        .find(|op| op["op"] == "fillHatch")
        .expect("hatch op");
    assert_eq!(hatch["style"], "Horizontal");
    assert_eq!(hatch["fg"]["r"], 245);
    assert_eq!(hatch["bg"]["r"], 254);

    // Caption renders below the gradient shape with wrapped words.
    let caption_runs: Vec<&Value> = ops
        .iter()
        .filter(|op| {
            matches!(op["op"].as_str(), Some("textRun" | "rotatedTextRun"))
                && op["text"]
                    .as_str()
                    .is_some_and(|text| text == "그러데이션" || text == "도형 캡션")
        })
        .collect();
    assert_eq!(caption_runs.len(), 2, "wrapped caption lines");
    for run in caption_runs {
        assert!(
            run["y"].as_f64().unwrap() > shape_item.y + shape_item.h + 2.0,
            "caption below shape: {run}"
        );
    }

    // Textbox margins shift the laid-out text to the stored left/top margins.
    let textbox_item = note_item(&session, 0, "textbox", 0);
    let textbox_text = ops
        .iter()
        .find(|op| op["text"] == "각주 글상자")
        .expect("textbox text");
    let dx = textbox_text["x"].as_f64().unwrap() - textbox_item.x;
    assert!((3.0..5.5).contains(&dx), "textbox left margin dx={dx}");
    assert!(
        ops.iter()
            .filter(|op| op["op"] == "strokePath" && op["style"] == "Dash")
            .count()
            >= 1,
        "dashed shape border"
    );

    // Line dash, flat end cap and arrow head.
    let dashed_line = ops
        .iter()
        .find(|op| {
            op["op"] == "strokeLine"
                && op["style"] == "Dash"
                && op["cap"] == "butt"
                && (op["width"].as_f64().unwrap() - 3.0).abs() < 1e-6
        })
        .expect("styled line");
    assert!(dashed_line["x1"].as_f64().is_some());
    assert!(
        ops.iter().any(|op| {
            op["op"] == "fillPath"
                && op["color"]["r"] == 220
                && op["color"]["g"] == 38
                && op["color"]["b"] == 38
        }),
        "red arrow head"
    );

    // Picture padding shrinks the drawImage rect, with shadow/reflection/border around it.
    let picture_item = note_item(&session, 0, "picture", 0);
    let images: Vec<&Value> = ops.iter().filter(|op| op["op"] == "drawImage").collect();
    assert_eq!(images.len(), 2, "picture plus reflection bitmap");
    let image_w = images[0]["width"].as_f64().unwrap();
    assert!(
        (image_w - (picture_item.w - 4.0)).abs() < 0.75,
        "padded image width {image_w} vs item {}",
        picture_item.w
    );
    assert!(
        images[1]["y"].as_f64().unwrap()
            > images[0]["y"].as_f64().unwrap() + images[0]["height"].as_f64().unwrap(),
        "reflection below picture"
    );
    assert!(ops.iter().any(|op| {
        op["op"] == "strokePath"
            && op["color"]["r"] == 100
            && op["color"]["g"] == 116
            && op["color"]["b"] == 139
    }));

    // Mirrored text carries explicit flip flags instead of only a rotation.
    let flipped_text = ops
        .iter()
        .find(|op| op["op"] == "rotatedTextRun" && op["text"] == "도형 글자 반전")
        .expect("flipped shape text");
    assert_eq!(flipped_text["flip_h"], true);
    assert!(!flipped_text["flip_v"].as_bool().unwrap_or(false));
    assert!((flipped_text["angle_deg"].as_f64().unwrap() - 8.0).abs() < 1e-6);

    // Screen/print/export output paths.
    let styled_svg = session
        .render_page_svg_output(0, false, Some("print"))
        .unwrap();
    assert_ne!(styled_svg, baseline_svg);
    assert!(styled_svg.contains("linearGradient"), "SVG gradient");
    assert!(styled_svg.contains("pattern"), "SVG hatch pattern");
    assert!(styled_svg.contains("matrix("), "SVG flipped text transform");
    let print_pages: Value =
        serde_json::from_str(&session.get_print_pages_json_output().unwrap()).unwrap();
    assert!(
        print_pages
            .as_array()
            .is_some_and(|pages| pages.iter().any(|page| page["svg"]
                .as_str()
                .is_some_and(|svg| svg.contains("linearGradient")))),
        "print pages carry gradient"
    );
    let print_range: Value =
        serde_json::from_str(&session.get_print_pages_range_json_output(0, 1).unwrap()).unwrap();
    assert_eq!(print_range["pages"].as_array().unwrap().len(), 1);
    let styled_pdf = session.export_pdf_output(false);
    assert!(styled_pdf.starts_with(b"%PDF"));
    assert_ne!(styled_pdf, baseline_pdf);

    let hwp_bytes = session.export_hwp().unwrap();
    consorsoffice_formats::hwp_engine::parse_bytes(&hwp_bytes).expect("styled hwp parses");
    let paint_json = serde_json::to_string(
        &consorsoffice_formats::hwp_engine::layout_hwp_bytes(
            &hwp_bytes,
            consorsoffice_formats::hwp_engine::RenderProfile::Print,
        )
        .unwrap(),
    )
    .unwrap();
    assert!(paint_json.contains("linearGradient"), "paint gradient");
    assert!(paint_json.contains("hatchPattern"), "paint hatch");
    assert!(paint_json.contains("vectorPath"), "paint clip path");
    assert!(
        paint_json.contains("concatTransform"),
        "paint flip transform"
    );
    assert!(paint_json.contains("그러데이션"), "paint caption text");
    let svgs = consorsoffice_formats::hwp_engine::render_hwp_to_svgs(
        &hwp_bytes,
        consorsoffice_formats::hwp_engine::RenderProfile::Print,
    )
    .unwrap();
    assert!(svgs[0].contains("linearGradient"));
    assert!(svgs[0].contains("pattern"));
    let pngs = consorsoffice_formats::hwp_engine::render_hwp_to_pngs(&hwp_bytes, 72.0).unwrap();
    assert_ne!(pngs[0], baseline_png, "PNG render differs");
    let pdf = consorsoffice_formats::hwp_engine::render_hwp_to_pdf_default(&hwp_bytes).unwrap();
    assert!(pdf.starts_with(b"%PDF"));
    let first_png =
        consorsoffice_formats::hwp_engine::render_hwp_first_page_png(&hwp_bytes, 72.0, 16_777_216)
            .unwrap();
    assert!(first_png.starts_with(b"\x89PNG"));

    // HWP 5.0 and HWPX round-trip keep the stored fields and rendering.
    for (label, bytes) in [
        ("hwp", hwp_bytes.clone()),
        ("hwpx", session.export_hwpx().unwrap()),
    ] {
        consorsoffice_formats::hwp_engine::parse_bytes(&bytes)
            .unwrap_or_else(|err| panic!("{label} parses: {err}"));
        let reopened = HwpEditorSession::open_bytes(&bytes, None, None)
            .unwrap_or_else(|err| panic!("{label} reopen: {err}"));
        let reopened_shape = props(
            reopened
                .get_note_object_properties(&note_ref("footnote", 0, 0, 0), "shape")
                .unwrap(),
        );
        assert_eq!(reopened_shape["gradientType"], 2, "{label} gradientType");
        assert_eq!(reopened_shape["captionText"], "그러데이션 도형 캡션");
        assert_eq!(reopened_shape["shadowType"], 1);
        let reopened_textbox = props(
            reopened
                .get_note_object_properties(&note_ref("footnote", 0, 0, 0), "textbox")
                .unwrap(),
        );
        assert_eq!(reopened_textbox["fillPatType"], 0, "{label} pattern");
        assert_eq!(reopened_textbox["tbMarginLeft"], 300);
        let reopened_line = props(
            reopened
                .get_note_object_properties(&note_ref("footnote", 0, 1, 0), "line")
                .unwrap(),
        );
        assert_eq!(reopened_line["arrowEnd"], 1, "{label} arrow");
        let reopened_tree = reopened.get_page_layer_tree_augmented(0).unwrap();
        let reopened_ops = all_ops(&reopened_tree);
        assert!(
            reopened_ops.iter().any(|op| op["op"] == "fillGradient"),
            "{label} tree gradient"
        );
        assert!(
            reopened_ops.iter().any(|op| op["op"] == "fillHatch"),
            "{label} tree hatch"
        );
        assert!(
            reopened_ops.iter().any(|op| op["text"] == "그러데이션"),
            "{label} tree caption"
        );
        assert!(
            reopened_ops
                .iter()
                .any(|op| op["op"] == "rotatedTextRun" && op["flip_h"] == true),
            "{label} tree flipped text"
        );
        let reopened_png =
            consorsoffice_formats::hwp_engine::render_hwp_to_pngs(&bytes, 72.0).unwrap();
        assert!(
            reopened_png[0].starts_with(b"\x89PNG"),
            "{label} reopened png"
        );
        assert_ne!(
            reopened_png[0], baseline_png,
            "{label} reopened png differs"
        );
    }
}

#[test]
fn layout_exposes_textbox_separately_and_roundtrip_keeps_meta_addresses() {
    let mut session = styled_session();
    apply_styles(&mut session);
    // Mixed paragraph: a paragraph-bearing rectangle and a text box share ordinal 0 per type.
    let shape_item = note_item(&session, 2, "shape", 0);
    let textbox_item = note_item(&session, 2, "textbox", 0);
    assert_eq!(shape_item.control_idx, Some(0));
    assert_eq!(textbox_item.control_idx, Some(0));
    assert_eq!(
        shape_item.note_ref.as_ref().unwrap().object_type,
        Some("shape")
    );
    assert_eq!(
        textbox_item.note_ref.as_ref().unwrap().object_type,
        Some("textbox")
    );
    assert_ne!(shape_item.y, textbox_item.y);
    let shape_props = props(
        session
            .get_note_object_properties(&note_ref("footnote", 0, 2, 0), "shape")
            .unwrap(),
    );
    let textbox_props = props(
        session
            .get_note_object_properties(&note_ref("footnote", 0, 2, 0), "textbox")
            .unwrap(),
    );
    assert_eq!(shape_props["fillBgColor"], bgr(220, 252, 231));
    assert_eq!(shape_props["shadowType"], 1);
    assert_eq!(textbox_props["fillBgColor"], bgr(224, 231, 255));
    assert_eq!(textbox_props["tbMarginLeft"], 225);
    assert!(textbox_props.get("shadowType").is_none());

    // Setting fields on only one of two same-ordinal objects never leaks onto its neighbour.
    let mut isolated = styled_session();
    isolated
        .set_note_object_properties(
            &note_ref("footnote", 0, 2, 0),
            "shape",
            &json!({ "shadowType": 1, "shadowColor": bgr(20, 83, 45) }),
        )
        .unwrap();
    let isolated_textbox = props(
        isolated
            .get_note_object_properties(&note_ref("footnote", 0, 2, 0), "textbox")
            .unwrap(),
    );
    assert!(
        isolated_textbox.get("shadowType").is_none(),
        "shape fields must not leak onto textbox: {isolated_textbox}"
    );
    let isolated_tree = isolated.get_page_layer_tree_augmented(0).unwrap();
    let isolated_ops = all_ops(&isolated_tree);
    assert_eq!(
        isolated_ops
            .iter()
            .filter(|op| op["op"] == "fillPath"
                && op["color"]["r"] == 20
                && op["color"]["g"] == 83
                && op["color"]["b"] == 45)
            .count(),
        1,
        "only the shape receives the shadow"
    );

    // Export predicts that the paragraph-bearing rectangle reopens as a text box and shifts the
    // text-box ordinal, keeping both metadata entries attached to the right objects.
    let bytes = session.export_hwp().unwrap();
    let reopened = HwpEditorSession::open_bytes(&bytes, None, None).unwrap();
    let items: Vec<_> = reopened
        .get_page_control_layout(0)
        .unwrap()
        .into_iter()
        .filter(|item| {
            item.note_ref
                .as_ref()
                .is_some_and(|nr| nr.note_para_idx == 2)
        })
        .collect();
    assert_eq!(items.len(), 2, "both controls survive: {items:?}");
    assert!(items.iter().all(|item| item.object_kind == Some("textbox")));
    assert!(items
        .iter()
        .all(|item| item.note_ref.as_ref().unwrap().object_type == Some("textbox")));
    let mut inner_indices: Vec<usize> = items
        .iter()
        .map(|item| item.note_ref.as_ref().unwrap().inner_control_idx)
        .collect();
    inner_indices.sort_unstable();
    assert_eq!(inner_indices, vec![0, 1]);
    let first = props(
        reopened
            .get_note_object_properties(&note_ref("footnote", 0, 2, 0), "textbox")
            .unwrap(),
    );
    let second = props(
        reopened
            .get_note_object_properties(&note_ref("footnote", 0, 2, 1), "textbox")
            .unwrap(),
    );
    assert_eq!(
        first["fillBgColor"],
        bgr(220, 252, 231),
        "converted shape props"
    );
    assert_eq!(first["shadowType"], 1);
    assert_eq!(
        second["fillBgColor"],
        bgr(224, 231, 255),
        "original textbox props"
    );
    assert_eq!(second["tbMarginLeft"], 225);
    assert!(second.get("shadowType").is_none());
    // The non-paragraph shape and text box in paragraph 0 keep their exact addresses.
    let reopened_shape = props(
        reopened
            .get_note_object_properties(&note_ref("footnote", 0, 0, 0), "shape")
            .unwrap(),
    );
    assert_eq!(reopened_shape["gradientType"], 2);
    let reopened_textbox = props(
        reopened
            .get_note_object_properties(&note_ref("footnote", 0, 0, 0), "textbox")
            .unwrap(),
    );
    assert_eq!(reopened_textbox["fillPatType"], 0);

    // HWPX has the same predicted address stability.
    let hwpx = session.export_hwpx().unwrap();
    let reopened_hwpx = HwpEditorSession::open_bytes(&hwpx, None, None).unwrap();
    let hwpx_first = props(
        reopened_hwpx
            .get_note_object_properties(&note_ref("footnote", 0, 2, 0), "textbox")
            .unwrap(),
    );
    let hwpx_second = props(
        reopened_hwpx
            .get_note_object_properties(&note_ref("footnote", 0, 2, 1), "textbox")
            .unwrap(),
    );
    assert_eq!(hwpx_first["fillBgColor"], bgr(220, 252, 231));
    assert_eq!(hwpx_second["fillBgColor"], bgr(224, 231, 255));
}

fn zip_policy() -> consorsoffice_formats::ZipSecurityPolicy {
    consorsoffice_formats::ZipSecurityPolicy {
        max_compression_ratio: f64::INFINITY,
        ..consorsoffice_formats::ZipSecurityPolicy::default()
    }
}

#[test]
fn protected_and_distribution_exports_encrypt_and_restore_note_meta_fail_closed() {
    let password = "note-meta-pw-1173";
    let mut session = styled_session();
    apply_styles(&mut session);
    session
        .set_save_password(password, None, Some(HwpSecurityLevel::High))
        .expect("set save password");
    let caption_marker = "그러데이션 도형 캡션".as_bytes();

    // Protected HWP 5.0.
    let hwp_protected = session.export_hwp_protected(None).unwrap();
    assert!(
        !hwp_protected
            .windows(caption_marker.len())
            .any(|window| window == caption_marker),
        "protected HWP5 must not expose the caption metadata in plaintext"
    );
    let streams = consorsoffice_formats::Ole2ContainerCodec::unpack(&hwp_protected).unwrap();
    let meta_stream = streams
        .iter()
        .find(|stream| stream.name.trim_start_matches('/') == "EoNoteMeta")
        .expect("EoNoteMeta stream");
    assert!(
        !meta_stream.data.starts_with(b"{"),
        "EoNoteMeta stream is encrypted"
    );
    assert!(HwpEditorSession::open_bytes(&hwp_protected, None, None).is_err());
    assert!(HwpEditorSession::open_bytes(&hwp_protected, Some("wrong-pw"), None).is_err());
    let reopened = HwpEditorSession::open_bytes(&hwp_protected, Some(password), None)
        .expect("protected HWP5 opens");
    let shape_props = props(
        reopened
            .get_note_object_properties(&note_ref("footnote", 0, 0, 0), "shape")
            .unwrap(),
    );
    assert_eq!(shape_props["gradientType"], 2);
    assert_eq!(shape_props["captionText"], "그러데이션 도형 캡션");
    let tree = reopened.get_page_layer_tree_augmented(0).unwrap();
    let ops = all_ops(&tree);
    assert!(ops.iter().any(|op| op["op"] == "fillGradient"));
    assert!(ops.iter().any(|op| op["text"] == "그러데이션"));

    // Tampering with the encrypted stream fails closed.
    let mut tampered_streams = streams.clone();
    let stream = tampered_streams
        .iter_mut()
        .find(|stream| stream.name.trim_start_matches('/') == "EoNoteMeta")
        .unwrap();
    let mid = stream.data.len() / 2;
    stream.data[mid] ^= 0x5A;
    let tampered_hwp = consorsoffice_formats::Ole2ContainerCodec::pack(
        &tampered_streams
            .into_iter()
            .map(|s| (s.name, s.data))
            .collect::<Vec<_>>(),
    )
    .unwrap();
    assert!(
        HwpEditorSession::open_bytes(&tampered_hwp, Some(password), None).is_err(),
        "tampered protected note metadata fails closed"
    );

    // Protected HWPX.
    let hwpx_protected = session.export_hwpx_protected(None).unwrap();
    assert!(
        !hwpx_protected
            .windows(caption_marker.len())
            .any(|window| window == caption_marker),
        "protected HWPX must not expose the caption metadata in plaintext"
    );
    let entries =
        consorsoffice_formats::ZipArchiveCodec::unpack(&hwpx_protected, &zip_policy()).unwrap();
    let meta_entry = entries
        .iter()
        .find(|entry| entry.path == "Contents/eo-note-meta.json")
        .expect("encrypted HWPX note meta part");
    assert!(!meta_entry.data.starts_with(b"{"));
    assert!(HwpEditorSession::open_bytes(&hwpx_protected, None, None).is_err());
    assert!(HwpEditorSession::open_bytes(&hwpx_protected, Some("wrong-pw"), None).is_err());
    let reopened_hwpx = HwpEditorSession::open_bytes(&hwpx_protected, Some(password), None)
        .expect("protected HWPX opens");
    let hwpx_textbox = props(
        reopened_hwpx
            .get_note_object_properties(&note_ref("footnote", 0, 0, 0), "textbox")
            .unwrap(),
    );
    assert_eq!(hwpx_textbox["fillPatType"], 0);
    assert_eq!(hwpx_textbox["tbMarginLeft"], 300);
    let mut tampered_entries = entries.clone();
    let entry = tampered_entries
        .iter_mut()
        .find(|entry| entry.path == "Contents/eo-note-meta.json")
        .unwrap();
    let mid = entry.data.len() / 2;
    entry.data[mid] ^= 0x5A;
    let tampered_hwpx =
        consorsoffice_formats::ZipArchiveCodec::pack_compressed(&tampered_entries).unwrap();
    assert!(
        HwpEditorSession::open_bytes(&tampered_hwpx, Some(password), None).is_err(),
        "tampered protected HWPX note metadata fails closed"
    );

    // Distribution export encrypts metadata with the distribution envelope and restores it.
    let distribution = session
        .export_hwp_distribution_with_options(HwpDistributionOptions {
            print_protect: true,
            copy_protect: false,
        })
        .unwrap();
    assert!(
        !distribution
            .windows(caption_marker.len())
            .any(|window| window == caption_marker),
        "distribution export must not expose the caption metadata in plaintext"
    );
    let dist_streams = consorsoffice_formats::Ole2ContainerCodec::unpack(&distribution).unwrap();
    let dist_meta = dist_streams
        .iter()
        .find(|stream| stream.name.trim_start_matches('/') == "EoNoteMeta")
        .expect("distribution EoNoteMeta stream");
    assert!(!dist_meta.data.starts_with(b"{"));
    let reopened_dist = HwpEditorSession::open_bytes(&distribution, None, None)
        .expect("distribution reopens without a password");
    assert!(reopened_dist.editor().is_distribution());
    let dist_shape = props(
        reopened_dist
            .get_note_object_properties(&note_ref("footnote", 0, 0, 0), "shape")
            .unwrap(),
    );
    assert_eq!(dist_shape["gradientType"], 2);
    assert_eq!(dist_shape["captionText"], "그러데이션 도형 캡션");
    let dist_tree = reopened_dist.get_page_layer_tree_augmented(0).unwrap();
    let dist_ops = all_ops(&dist_tree);
    assert!(dist_ops.iter().any(|op| op["op"] == "fillGradient"));
    assert!(dist_ops.iter().any(|op| op["text"] == "그러데이션"));
    let mut tampered_dist_streams = dist_streams;
    let stream = tampered_dist_streams
        .iter_mut()
        .find(|stream| stream.name.trim_start_matches('/') == "EoNoteMeta")
        .unwrap();
    let mid = stream.data.len() / 2;
    stream.data[mid] ^= 0x5A;
    let tampered_dist = consorsoffice_formats::Ole2ContainerCodec::pack(
        &tampered_dist_streams
            .into_iter()
            .map(|s| (s.name, s.data))
            .collect::<Vec<_>>(),
    )
    .unwrap();
    assert!(
        HwpEditorSession::open_bytes(&tampered_dist, None, None).is_err(),
        "tampered distribution note metadata fails closed"
    );
}

#[test]
fn legacy_shape_meta_key_migrates_on_open_after_roundtrip_textbox_projection() {
    let mut session = HwpEditorSession::create_blank(None);
    {
        let doc = session.editor_mut().core_mut().document_mut();
        let shape = ShapeObject {
            kind: ShapeKind::Rectangle,
            width: HwpUnit::from_mm(30.0),
            height: HwpUnit::from_mm(12.0),
            stroke_color: ColorRef::BLACK,
            stroke_width: HwpUnit::from_mm(0.25),
            fill_color: Some(ColorRef::WHITE),
            paragraphs: vec![Paragraph::from_text("왕복 도형")],
            ..ShapeObject::default()
        };
        let mut note = Paragraph::default();
        note.runs
            .push(Run::control(0, InlineControl::Shape(Box::new(shape))));
        let root = &mut doc.sections[0].paragraphs[0];
        root.runs.push(Run::control(
            0,
            InlineControl::Footnote(Box::new(FootnoteObject {
                number: 1,
                is_endnote: false,
                paragraphs: vec![note],
            })),
        ));
    }
    session.editor_mut().core_mut().invalidate_caches();
    session
        .set_note_object_properties(
            &note_ref("footnote", 0, 0, 0),
            "shape",
            &json!({
                "fillType": "solid",
                "fillBgColor": bgr(220, 252, 231),
                "shadowType": 1,
                "shadowColor": bgr(20, 83, 45),
                "shadowOffsetX": 150,
                "shadowOffsetY": 150
            }),
        )
        .unwrap();
    let bytes = session.export_hwp().unwrap();
    // Simulate a legacy PD-1199 export that keyed the paragraph rectangle under `shape:0`.
    let streams = consorsoffice_formats::Ole2ContainerCodec::unpack(&bytes).unwrap();
    let mut updated = Vec::new();
    let mut found = false;
    for stream in streams {
        if stream.name.trim_start_matches('/') == "EoNoteMeta" {
            let text = String::from_utf8(stream.data.clone()).unwrap();
            assert!(
                text.contains("footnote:0:0:0:0:textbox:0"),
                "predicted export key: {text}"
            );
            let legacy = text.replace("footnote:0:0:0:0:textbox:0", "footnote:0:0:0:0:shape:0");
            updated.push((stream.name, legacy.into_bytes()));
            found = true;
        } else {
            updated.push((stream.name, stream.data));
        }
    }
    assert!(found, "EoNoteMeta stream present");
    let legacy_bytes = consorsoffice_formats::Ole2ContainerCodec::pack(&updated).unwrap();
    let reopened = HwpEditorSession::open_bytes(&legacy_bytes, None, None).unwrap();
    let props = props(
        reopened
            .get_note_object_properties(&note_ref("footnote", 0, 0, 0), "textbox")
            .unwrap(),
    );
    assert_eq!(props["shadowType"], 1);
    assert_eq!(props["fillBgColor"], bgr(220, 252, 231));
    let tree = reopened.get_page_layer_tree_augmented(0).unwrap();
    let ops = all_ops(&tree);
    assert!(ops.iter().any(|op| op["op"] == "fillPath"
        && op["color"]["r"] == 20
        && op["color"]["g"] == 83
        && op["color"]["b"] == 45));
}
