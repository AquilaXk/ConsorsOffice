//! PD-1199: note body-area boundary (reference behavior + paragraph-boundary split), header/footer
//! footnote repetition semantics, extended note-object properties with HWP5/HWPX persistence and
//! rendering, and offset-based spatial movement of note pictures, text boxes and tables.

use std::collections::HashSet;

use consorsoffice_formats::hwp_engine::model::{
    ApplyPageTarget, BinDataItem, FootnoteObject, HeaderFooter, InlineControl, Paragraph,
    PictureObject, Run, ShapeKind, ShapeObject, Table, TextBoxObject, TextWrapMode,
};
use consorsoffice_formats::hwp_engine::{ColorRef, HwpUnit};
use consorsoffice_formats::hwp_engine::{HwpEditorSession, HwpNoteRef};
use serde_json::{json, Value};

fn bin_png() -> BinDataItem {
    BinDataItem {
        id: 1,
        name: "BIN0001.png".to_string(),
        ext: "png".to_string(),
        data: crate::image_fixture::make_png(8, 8, 2, 3),
    }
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

fn body_texts(tree: &Value) -> Vec<String> {
    tree["layers"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|layer| layer["plane"] == "body")
        .flat_map(|layer| layer["ops"].as_array().cloned().unwrap_or_default())
        .filter(|op| op["op"] == "textRun" || op["op"] == "rotatedTextRun")
        .filter_map(|op| op["text"].as_str().map(str::to_string))
        .collect()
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

fn debug_bottom(tree: &Value) -> f64 {
    tree["debugOps"]
        .as_array()
        .map(|ops| {
            ops.iter()
                .filter_map(|op| {
                    op["y"]
                        .as_f64()
                        .zip(op["height"].as_f64())
                        .map(|(y, h)| y + h)
                })
                .fold(f64::NEG_INFINITY, f64::max)
        })
        .unwrap_or(f64::NEG_INFINITY)
}

fn content_band(session: &HwpEditorSession) -> (f64, f64) {
    let pd = &session.editor().document().sections[0].page_def;
    (pd.content_top().to_px(), pd.content_bottom().to_px())
}

fn raw_page_budget(session: &HwpEditorSession, page: usize) -> f64 {
    let raw = session.editor().get_page_layer_tree_json(page).unwrap();
    let tree: Value = serde_json::from_str(&raw).unwrap();
    let (_, content_y1) = content_band(session);
    (content_y1 - debug_bottom(&tree)).max(0.0)
}

fn simple_body(paragraphs: usize, anchor_note: Option<Vec<Paragraph>>) -> HwpEditorSession {
    let mut session = HwpEditorSession::create_blank(None);
    {
        let doc = session.editor_mut().core_mut().document_mut();
        doc.doc_info.bin_data.push(bin_png());
        let section = &mut doc.sections[0];
        let mut paras: Vec<Paragraph> = (0..paragraphs)
            .map(|i| Paragraph::from_text(format!("본문 문단 {i} 내용을 채워 쪽을 가득 채웁니다.")))
            .collect();
        if let Some(note_paragraphs) = anchor_note {
            if paras.is_empty() {
                paras.push(Paragraph::from_text("본문 "));
            }
            paras[0].runs.push(Run::control(
                0,
                InlineControl::Footnote(Box::new(FootnoteObject {
                    number: 1,
                    is_endnote: false,
                    paragraphs: note_paragraphs,
                })),
            ));
        }
        section.paragraphs = paras;
    }
    session.editor_mut().core_mut().invalidate_caches();
    session
}

fn find_fixture(
    note_paragraphs: &[&str],
    budget_min: f64,
    budget_max: f64,
    max_paragraphs: usize,
) -> (HwpEditorSession, f64) {
    let note: Vec<Paragraph> = note_paragraphs
        .iter()
        .map(|text| Paragraph::from_text(*text))
        .collect();
    let mut last_budget = 0.0;
    for n in 1..=max_paragraphs {
        let session = simple_body(n, Some(note.clone()));
        if session.editor().page_count() == 0 {
            continue;
        }
        let budget = raw_page_budget(&session, 0);
        last_budget = budget;
        if budget >= budget_min && budget <= budget_max {
            return (session, budget);
        }
    }
    panic!("no fixture budget in [{budget_min}, {budget_max}], last={last_budget}");
}

#[test]
fn body_full_page_moves_note_to_next_or_appended_page_without_touching_body() {
    // Reference HWP help ("각주가 다음 쪽으로 넘어가는 현상") states the note content moves to the
    // next page when the last line's note does not fit; body text is not re-flowed. hwp2x 0.5.8
    // v1 pagination reserves only 18px per footnote and exposes no public re-pagination API.
    let (session, budget) =
        find_fixture(&["작은 각주 첫 문단", "작은 각주 둘째 문단"], 0.0, 27.5, 80);
    assert!(
        budget < 28.0,
        "fixture leaves too little note area: {budget}"
    );
    let raw: Value =
        serde_json::from_str(&session.editor().get_page_layer_tree_json(0).unwrap()).unwrap();
    let raw_body: Vec<String> = body_texts(&raw)
        .into_iter()
        .filter(|t| t.starts_with("본문 문단"))
        .collect();
    let raw_bottom = debug_bottom(&raw);
    let display = session.display_page_count();
    let mut note_pages = Vec::new();
    for page in 0..display {
        let tree = session.get_page_layer_tree_augmented(page).unwrap();
        let texts = body_texts(&tree);
        if texts.iter().any(|t| t == "작은 각주 첫 문단") {
            note_pages.push(page);
            assert!(texts.iter().any(|t| t == "작은 각주 둘째 문단"));
        }
        if page == 0 {
            let augmented_body: Vec<String> = texts
                .into_iter()
                .filter(|t| t.starts_with("본문 문단"))
                .collect();
            assert_eq!(augmented_body, raw_body, "body flow stays untouched");
            assert!((debug_bottom(&tree) - raw_bottom).abs() < 0.01);
            assert!(!augmented_body.iter().any(|t| t.contains("작은 각주")));
        }
    }
    assert_eq!(
        note_pages.len(),
        1,
        "note typeset exactly once: {note_pages:?}"
    );
    assert!(note_pages[0] >= 1, "note cannot stay on a body-full page");
}

#[test]
fn small_remaining_area_keeps_leading_note_paragraphs_on_anchor_page() {
    let note_paragraphs = [
        "분할 각주 문단 하나",
        "분할 각주 문단 둘",
        "분할 각주 문단 셋",
        "분할 각주 문단 넷",
    ];
    // Remaining note budget < 20mm private minimum (75.6px) but >= one 16px slot plus pads.
    let (session, budget) = find_fixture(&note_paragraphs, 38.0, 56.0, 80);
    assert!((28.0..75.6).contains(&budget), "unexpected budget {budget}");
    let display = session.display_page_count();
    let mut anchor_paras = Vec::new();
    let mut other_paras = Vec::new();
    for page in 0..display {
        let tree = session.get_page_layer_tree_augmented(page).unwrap();
        for text in body_texts(&tree) {
            if note_paragraphs.contains(&text.as_str()) {
                if page == 0 {
                    anchor_paras.push(text);
                } else {
                    other_paras.push(text);
                }
            }
        }
    }
    assert!(
        !anchor_paras.is_empty(),
        "leading paragraph should stay on the anchor page (budget {budget})"
    );
    assert!(
        !other_paras.is_empty(),
        "remaining paragraphs continue on the following/appended page"
    );
    let mut all: HashSet<String> = anchor_paras.iter().cloned().collect();
    all.extend(other_paras);
    assert_eq!(all.len(), 4, "every paragraph renders once");
}

#[test]
fn header_and_footer_footnotes_stay_on_first_matching_page_across_pages() {
    // Official reference help ("각주" 제한): a footnote cannot be inserted in a header/footer, so the
    // reference app defines no per-page repetition. We typeset the single stored definition once
    // on its first matching page; repeated header/footer text does not duplicate the note.
    let mut session = HwpEditorSession::create_blank(None);
    {
        let doc = session.editor_mut().core_mut().document_mut();
        let section = &mut doc.sections[0];
        section.headers.push(HeaderFooter {
            is_footer: false,
            target: ApplyPageTarget::Both,
            paragraphs: vec![{
                let mut p = Paragraph::from_text("머리말 반복 ");
                p.runs.push(Run::control(
                    0,
                    InlineControl::Footnote(Box::new(FootnoteObject {
                        number: 7,
                        is_endnote: false,
                        paragraphs: vec![
                            Paragraph::from_text("머리말 각주 첫 문단"),
                            Paragraph::from_text("머리말 각주 둘째 문단"),
                        ],
                    })),
                ));
                p
            }],
        });
        section.footers.push(HeaderFooter {
            is_footer: true,
            target: ApplyPageTarget::Both,
            paragraphs: vec![{
                let mut p = Paragraph::from_text("꼬리말 반복 ");
                p.runs.push(Run::control(
                    0,
                    InlineControl::Footnote(Box::new(FootnoteObject {
                        number: 8,
                        is_endnote: false,
                        paragraphs: vec![
                            Paragraph::from_text("꼬리말 각주 첫 문단"),
                            Paragraph::from_text("꼬리말 각주 둘째 문단"),
                        ],
                    })),
                ));
                p
            }],
        });
        let mut paragraphs: Vec<Paragraph> = (0..6)
            .map(|i| Paragraph::from_text(format!("여러 쪽 본문 문단 {i} 입니다.")))
            .collect();
        paragraphs[3].page_break = true;
        section.paragraphs = paragraphs;
    }
    session.editor_mut().core_mut().invalidate_caches();
    let inner = session.editor().page_count();
    assert!(inner >= 2, "fixture must span multiple pages: {inner}");
    let display = session.display_page_count();
    let mut header_text_pages = 0usize;
    let mut header_note_pages: Vec<(String, usize)> = Vec::new();
    let mut footer_note_pages: Vec<(String, usize)> = Vec::new();
    for page in 0..display {
        let tree = session.get_page_layer_tree_augmented(page).unwrap();
        let texts = body_texts(&tree);
        if texts.iter().any(|t| t.trim() == "머리말 반복") {
            header_text_pages += 1;
        }
        for label in ["머리말 각주 첫 문단", "머리말 각주 둘째 문단"] {
            if texts.iter().any(|t| t == label) {
                header_note_pages.push((label.to_string(), page));
            }
        }
        for label in ["꼬리말 각주 첫 문단", "꼬리말 각주 둘째 문단"] {
            if texts.iter().any(|t| t == label) {
                footer_note_pages.push((label.to_string(), page));
            }
        }
    }
    assert_eq!(
        header_text_pages, inner,
        "header repeats on every inner page: inner={inner} display={display}"
    );
    for label in ["머리말 각주 첫 문단", "머리말 각주 둘째 문단"] {
        let pages: Vec<usize> = header_note_pages
            .iter()
            .filter(|(text, _)| text == label)
            .map(|(_, page)| *page)
            .collect();
        assert_eq!(
            pages.len(),
            1,
            "header note {label} typeset once: {header_note_pages:?}"
        );
        if label == "머리말 각주 첫 문단" {
            assert_eq!(pages[0], 0);
        }
    }
    for label in ["꼬리말 각주 첫 문단", "꼬리말 각주 둘째 문단"] {
        let pages: Vec<usize> = footer_note_pages
            .iter()
            .filter(|(text, _)| text == label)
            .map(|(_, page)| *page)
            .collect();
        assert_eq!(
            pages.len(),
            1,
            "footer note {label} typeset once: {footer_note_pages:?}"
        );
        if label == "꼬리말 각주 첫 문단" {
            assert_eq!(pages[0], 0);
        }
    }
}

fn note_object_fixture() -> HwpEditorSession {
    let mut session = HwpEditorSession::create_blank(None);
    {
        let doc = session.editor_mut().core_mut().document_mut();
        doc.doc_info.bin_data.push(bin_png());
        let mut table = Table::new_grid(1, 2, 1, HwpUnit::from_mm(45.0));
        if let Some(cell) = table.cell_mut(0, 0) {
            cell.paragraphs = vec![Paragraph::from_text("각주 표")];
        }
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
        let note_paragraphs = vec![
            {
                let mut p = Paragraph::from_text("각주 개체 문단 ");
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
                    .push(Run::control(0, InlineControl::Table(Box::new(table))));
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

fn find_note_items(
    session: &HwpEditorSession,
    kind: &str,
    note_para: usize,
    inner: Option<usize>,
) -> Vec<consorsoffice_formats::hwp_engine::HwpControlLayoutItem> {
    let display = session.display_page_count();
    let mut out = Vec::new();
    for page in 0..display {
        for item in session.get_page_control_layout(page).unwrap() {
            let Some(nr) = item.note_ref.as_ref() else {
                continue;
            };
            if item.kind == kind
                && nr.note_para_idx == note_para
                && inner.is_none_or(|expected| nr.inner_control_idx == expected)
            {
                out.push(item);
            }
        }
    }
    out
}

fn find_note_item(
    session: &HwpEditorSession,
    kind: &str,
    note_para: usize,
    inner: usize,
) -> Option<consorsoffice_formats::hwp_engine::HwpControlLayoutItem> {
    find_note_items(session, kind, note_para, Some(inner))
        .into_iter()
        .next()
}

#[test]
fn note_extended_props_store_render_and_roundtrip_hwp5_and_hwpx() {
    let mut session = note_object_fixture();
    let picture_ref = note_ref("footnote", 0, 0, 0);
    let shape_ref = note_ref("footnote", 0, 0, 0);
    let textbox_ref = note_ref("footnote", 0, 0, 0);
    let table_ref = note_ref("footnote", 0, 1, 0);

    let baseline_layout = session
        .render_page_svg_output(0, false, Some("print"))
        .unwrap();
    let baseline_bytes = session.export_hwp().unwrap();
    let baseline_paint = serde_json::to_string(
        &consorsoffice_formats::hwp_engine::layout_hwp_bytes(
            &baseline_bytes,
            consorsoffice_formats::hwp_engine::RenderProfile::Print,
        )
        .unwrap(),
    )
    .unwrap();

    let picture_before = find_note_item(&session, "image", 0, 0).expect("picture item");
    let shape_before = find_note_item(&session, "shape", 0, 0).expect("shape item");
    let original_image = session
        .get_page_layer_tree_augmented(0)
        .unwrap()
        .pointer("/layers")
        .and_then(Value::as_array)
        .and_then(|layers| {
            layers.iter().find_map(|layer| {
                layer["ops"].as_array()?.iter().find_map(|op| {
                    (op["op"] == "drawImage")
                        .then(|| op["data_base64"].as_str().unwrap_or("").to_string())
                })
            })
        })
        .unwrap_or_default();
    assert!(!original_image.is_empty());

    let picture = props(
        session
            .set_note_object_properties(
                &picture_ref,
                "picture",
                &json!({
                    "rotationAngle": 30,
                    "horzFlip": true,
                    "cropLeft": 600,
                    "cropTop": 300,
                    "brightness": 25,
                    "contrast": 10,
                    "effect": "GrayScale",
                    "horzOffset": 1500,
                    "vertOffset": 750,
                    "horzRelTo": "Para",
                    "vertRelTo": "Para"
                }),
            )
            .unwrap(),
    );
    assert_eq!(picture["rotationAngle"], 30);
    assert_eq!(picture["horzFlip"], true);
    assert_eq!(picture["cropLeft"], 600);
    assert_eq!(picture["brightness"], 25);
    assert_eq!(picture["effect"], "GrayScale");
    assert_eq!(picture["horzOffset"], 1500);

    let shape = props(
        session
            .set_note_object_properties(
                &shape_ref,
                "shape",
                &json!({
                    "rotationAngle": 45,
                    "horzFlip": true,
                    "horzRelTo": "Para"
                }),
            )
            .unwrap(),
    );
    assert_eq!(shape["rotationAngle"], 45);
    assert_eq!(shape["horzFlip"], true);

    let textbox = props(
        session
            .set_note_object_properties(
                &textbox_ref,
                "textbox",
                &json!({ "horzOffset": 750, "vertOffset": 750, "rotationAngle": 15 }),
            )
            .unwrap(),
    );
    assert_eq!(textbox["horzOffset"], 750);
    assert_eq!(textbox["vertOffset"], 750);
    assert_eq!(textbox["rotationAngle"], 15);

    let tree = session.get_page_layer_tree_augmented(0).unwrap();
    let picture_after = find_note_item(&session, "image", 0, 0).expect("picture item");
    let shape_after = find_note_item(&session, "shape", 0, 0).expect("shape item");
    assert!(
        (picture_after.x - (picture_before.x + 20.0)).abs() < 0.75,
        "picture horz offset: {} -> {}",
        picture_before.x,
        picture_after.x
    );
    assert!(
        (picture_after.y - (picture_before.y + 10.0)).abs() < 0.75,
        "picture vert offset: {} -> {}",
        picture_before.y,
        picture_after.y
    );
    assert!((shape_after.x - shape_before.x).abs() < 0.75);
    let shape_items_after: Vec<f64> = find_note_items(&session, "shape", 0, None)
        .into_iter()
        .map(|item| item.x)
        .collect();
    assert_eq!(shape_items_after.len(), 2, "shape and text box items");
    assert!(
        shape_items_after
            .iter()
            .any(|x| (x - (shape_before.x + 10.0)).abs() < 0.75),
        "text box offset shifts one shape-like item: {shape_items_after:?}"
    );

    let image_after = all_ops(&tree)
        .into_iter()
        .find_map(|op| {
            (op["op"] == "drawImage").then(|| op["data_base64"].as_str().unwrap_or("").to_string())
        })
        .unwrap_or_default();
    assert_ne!(
        image_after, original_image,
        "picture pixels transformed and re-encoded"
    );
    assert!(
        tree.to_string().contains("rotatedTextRun"),
        "rotated shape text uses rotated text runs"
    );
    let shape_center = (
        shape_after.x + shape_after.w * 0.5,
        shape_after.y + shape_after.h * 0.5,
    );
    let rotated_shape_path = all_ops(&tree).into_iter().any(|op| {
        if !matches!(op["op"].as_str(), Some("fillPath" | "strokePath")) {
            return false;
        }
        let Some(cmds) = op["cmds"].as_array() else {
            return false;
        };
        if cmds.len() != 5 {
            return false;
        }
        let (mut min_x, mut min_y, mut max_x, mut max_y) = (
            f64::INFINITY,
            f64::INFINITY,
            f64::NEG_INFINITY,
            f64::NEG_INFINITY,
        );
        for cmd in cmds {
            if let (Some(x), Some(y)) = (cmd["x"].as_f64(), cmd["y"].as_f64()) {
                min_x = min_x.min(x);
                max_x = max_x.max(x);
                min_y = min_y.min(y);
                max_y = max_y.max(y);
            }
        }
        min_x.is_finite()
            && ((min_x + max_x) * 0.5 - shape_center.0).abs() < 2.0
            && ((min_y + max_y) * 0.5 - shape_center.1).abs() < 2.0
    });
    assert!(
        rotated_shape_path,
        "rotated shape border/fill becomes a transformed path"
    );
    let after_layout = session
        .render_page_svg_output(0, false, Some("print"))
        .unwrap();
    assert_ne!(after_layout, baseline_layout);
    assert!(
        after_layout.contains("rotate("),
        "rotated text is rendered with an SVG rotation"
    );

    // HWP 5.0 round-trip through the EoNoteMeta stream.
    let hwp_bytes = session.export_hwp().unwrap();
    consorsoffice_formats::hwp_engine::parse_bytes(&hwp_bytes).expect("hwp5 with note meta parses");
    let reopened = HwpEditorSession::open_bytes(&hwp_bytes, None, None).unwrap();
    let reopened_picture = props(
        reopened
            .get_note_object_properties(&picture_ref, "picture")
            .unwrap(),
    );
    assert_eq!(reopened_picture["rotationAngle"], 30);
    assert_eq!(reopened_picture["effect"], "GrayScale");
    assert_eq!(reopened_picture["horzOffset"], 1500);
    let reopened_tree = reopened.get_page_layer_tree_augmented(0).unwrap();
    let reopened_image = all_ops(&reopened_tree)
        .into_iter()
        .find_map(|op| {
            (op["op"] == "drawImage").then(|| op["data_base64"].as_str().unwrap_or("").to_string())
        })
        .unwrap_or_default();
    assert_ne!(
        reopened_image, original_image,
        "reopened render applies stored props"
    );
    let reopened_item = find_note_item(&reopened, "image", 0, 0).unwrap();
    assert!((reopened_item.x - picture_after.x).abs() < 0.75);
    let reopened_paint = serde_json::to_string(
        &consorsoffice_formats::hwp_engine::layout_hwp_bytes(
            &hwp_bytes,
            consorsoffice_formats::hwp_engine::RenderProfile::Print,
        )
        .unwrap(),
    )
    .unwrap();
    assert_ne!(
        reopened_paint, baseline_paint,
        "output pipeline applies note props"
    );

    // HWPX round-trip through Contents/eo-note-meta.json.
    let hwpx_bytes = session.export_hwpx().unwrap();
    consorsoffice_formats::hwp_engine::parse_bytes(&hwpx_bytes)
        .expect("hwpx with note meta parses");
    let reopened_hwpx = HwpEditorSession::open_bytes(&hwpx_bytes, None, None).unwrap();
    let hwpx_shape = props(
        reopened_hwpx
            .get_note_object_properties(&shape_ref, "shape")
            .unwrap(),
    );
    assert_eq!(hwpx_shape["rotationAngle"], 45);
    let hwpx_textbox = props(
        reopened_hwpx
            .get_note_object_properties(&textbox_ref, "textbox")
            .unwrap(),
    );
    assert_eq!(hwpx_textbox["horzOffset"], 750);

    // Invalid extended values are rejected atomically without partial changes.
    let before = props(
        session
            .get_note_object_properties(&picture_ref, "picture")
            .unwrap(),
    );
    for bad in [
        json!({ "rotationAngle": 361 }),
        json!({ "effect": "Sepia" }),
        json!({ "cropLeft": -1 }),
        json!({ "horzRelTo": "Diagonal" }),
        json!({ "bogusKey": 1 }),
    ] {
        assert!(
            session
                .set_note_object_properties(&picture_ref, "picture", &bad)
                .is_err(),
            "bad patch must be rejected: {bad}"
        );
        assert_eq!(
            props(
                session
                    .get_note_object_properties(&picture_ref, "picture")
                    .unwrap()
            ),
            before
        );
    }
    let _ = (shape_ref, table_ref);
}

#[test]
fn note_offsets_move_picture_textbox_and_table_and_follow_move_delete() {
    let mut session = note_object_fixture();
    let picture_ref = note_ref("footnote", 0, 0, 0);
    let textbox_ref = note_ref("footnote", 0, 0, 0);
    let table_ref = note_ref("footnote", 0, 1, 0);

    // Relative offsets: picture and text box shift their selectable box and ops by HWPUNIT / 75.
    let picture_before = find_note_item(&session, "image", 0, 0).unwrap();
    session
        .set_note_object_properties(
            &picture_ref,
            "picture",
            &json!({ "horzOffset": 750, "vertOffset": 0 }),
        )
        .unwrap();
    let picture_moved = find_note_item(&session, "image", 0, 0).unwrap();
    assert!((picture_moved.x - (picture_before.x + 10.0)).abs() < 0.75);

    let mut textbox_seq_before: Vec<f64> = find_note_items(&session, "shape", 0, None)
        .into_iter()
        .map(|item| item.x)
        .collect();
    session
        .set_note_object_properties(
            &textbox_ref,
            "textbox",
            &json!({ "horzOffset": 1500, "vertOffset": 0 }),
        )
        .unwrap();
    let mut textbox_seq_after: Vec<f64> = find_note_items(&session, "shape", 0, None)
        .into_iter()
        .map(|item| item.x)
        .collect();
    textbox_seq_before.sort_by(f64::total_cmp);
    textbox_seq_after.sort_by(f64::total_cmp);
    assert_eq!(textbox_seq_before.len(), 2);
    assert_eq!(textbox_seq_after.len(), 2);
    assert!(
        (textbox_seq_after[1] - (textbox_seq_before[1] + 20.0)).abs() < 0.75,
        "textbox offset: {:?} -> {:?}",
        textbox_seq_before,
        textbox_seq_after
    );

    // Table offset moves the table box without changing paragraph count or note paragraph index.
    let table_before = find_note_item(&session, "table", 1, 0).unwrap();
    let para_counts_before = session.editor().document().sections[0].paragraphs[0]
        .runs
        .iter()
        .filter(|run| run.control.is_some())
        .count();
    session
        .set_note_object_properties(
            &table_ref,
            "table",
            &json!({ "horzOffset": 750, "vertOffset": 0 }),
        )
        .unwrap();
    let table_after = find_note_item(&session, "table", 1, 0).unwrap();
    assert!((table_after.x - (table_before.x + 10.0)).abs() < 0.75);
    assert_eq!(table_after.para_idx, table_before.para_idx);
    assert_eq!(
        session.editor().document().sections[0].paragraphs[0]
            .runs
            .iter()
            .filter(|run| run.control.is_some())
            .count(),
        para_counts_before
    );

    // Paper-relative absolute placement: paper (10px, 20px) with top/left alignment.
    session
        .set_note_object_properties(
            &picture_ref,
            "picture",
            &json!({
                "horzRelTo": "Paper",
                "vertRelTo": "Paper",
                "horzAlign": "Left",
                "vertAlign": "Top",
                "horzOffset": 750,
                "vertOffset": 1500
            }),
        )
        .unwrap();
    let picture_paper = find_note_item(&session, "image", 0, 0).unwrap();
    assert!(
        (picture_paper.x - 10.0).abs() < 0.75,
        "paper x {}",
        picture_paper.x
    );
    assert!(
        (picture_paper.y - 20.0).abs() < 0.75,
        "paper y {}",
        picture_paper.y
    );

    // Move keeps the stored extended props and migrates them to the new address.
    session
        .set_note_object_properties(&picture_ref, "picture", &json!({ "rotationAngle": 15 }))
        .unwrap();
    let moved = session
        .move_note_object(&picture_ref, "picture", 1, None)
        .unwrap();
    let moved_ref: HwpNoteRef =
        serde_json::from_value(moved.get("noteRef").cloned().unwrap()).unwrap();
    let moved_props = props(
        session
            .get_note_object_properties(&moved_ref, "picture")
            .unwrap(),
    );
    assert_eq!(moved_props["rotationAngle"], 15);
    assert_eq!(moved_props["horzRelTo"], "Paper");
    assert!(session
        .get_note_object_properties(&picture_ref, "picture")
        .is_err());

    // Delete removes the metadata so a new control at the same address starts clean.
    session.delete_note_object(&moved_ref, "picture").unwrap();
    {
        let doc = session.editor_mut().core_mut().document_mut();
        let section = &mut doc.sections[0];
        let mut ordinal = 0usize;
        for run in &mut section.paragraphs[0].runs {
            let Some(InlineControl::Footnote(note)) = &mut run.control else {
                continue;
            };
            if ordinal == 0 {
                let para = &mut note.paragraphs[moved_ref.note_para_idx];
                para.runs.push(Run::control(
                    0,
                    InlineControl::Picture(PictureObject {
                        bin_item_id: 1,
                        width: HwpUnit::from_mm(20.0),
                        height: HwpUnit::from_mm(12.0),
                        treat_as_char: true,
                        wrap_mode: TextWrapMode::TopAndBottom,
                        alt_text: "새 그림".to_string(),
                    }),
                ));
                break;
            }
            ordinal += 1;
        }
    }
    session.editor_mut().core_mut().invalidate_caches();
    let fresh_ref = note_ref("footnote", 0, moved_ref.note_para_idx, 0);
    let fresh = props(
        session
            .get_note_object_properties(&fresh_ref, "picture")
            .unwrap(),
    );
    assert!(
        fresh.get("rotationAngle").is_none(),
        "stale meta removed: {fresh}"
    );
    assert!(fresh.get("horzRelTo").is_none());
}

#[test]
fn shape_request_resolves_note_textbox_fallback_for_offsets() {
    let mut session = HwpEditorSession::create_blank(None);
    {
        let doc = session.editor_mut().core_mut().document_mut();
        let textbox = TextBoxObject {
            width: HwpUnit::from_mm(40.0),
            height: HwpUnit::from_mm(14.0),
            border_fill_id: 1,
            treat_as_char: false,
            wrap_mode: TextWrapMode::TopAndBottom,
            paragraphs: vec![Paragraph::from_text("글상자만")],
        };
        let mut p = Paragraph::default();
        p.runs
            .push(Run::control(0, InlineControl::TextBox(Box::new(textbox))));
        let root = &mut doc.sections[0].paragraphs[0];
        root.runs.push(Run::text(0, "본문 "));
        root.runs.push(Run::control(
            0,
            InlineControl::Footnote(Box::new(FootnoteObject {
                number: 1,
                is_endnote: false,
                paragraphs: vec![p],
            })),
        ));
    }
    session.editor_mut().core_mut().invalidate_caches();
    let ref_shape = note_ref("footnote", 0, 0, 0);
    // object_type "shape" as produced from a shape-like layout item for the note text box.
    let result = session
        .set_note_object_properties(
            &ref_shape,
            "shape",
            &json!({ "horzOffset": 750, "vertOffset": 0 }),
        )
        .unwrap();
    let value = props(result);
    assert_eq!(value["horzOffset"], 750);
    let item = find_note_items(&session, "shape", 0, Some(0))
        .into_iter()
        .next()
        .expect("textbox item");
    assert!(item.note_ref.is_some());
}
