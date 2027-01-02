//! PD-1196: nested chart selection frames in the native page control layout.

use consorsoffice_formats::hwp_engine::model::{
    ApplyPageTarget, ChartKind, ChartObject, ChartSeries, FootnoteObject, HeaderFooter,
    InlineControl, Paragraph, Run, Table, TextBoxObject, TextWrapMode,
};
use consorsoffice_formats::hwp_engine::HwpUnit;
use consorsoffice_formats::hwp_engine::{HwpControlLayoutItem, HwpEditorSession};
use serde_json::{json, Value};

fn chart(
    title: &str,
    kind: ChartKind,
    categories: &[&str],
    series: &[(&str, &[f64])],
) -> ChartObject {
    ChartObject {
        title: title.to_string(),
        kind,
        categories: categories.iter().map(|c| (*c).to_string()).collect(),
        series: series
            .iter()
            .map(|(name, values)| ChartSeries {
                name: (*name).to_string(),
                values: values.to_vec(),
                color: None,
            })
            .collect(),
        width: HwpUnit::from_mm(90.0),
        height: HwpUnit::from_mm(55.0),
    }
}

fn chart_paragraph(chart: ChartObject) -> Paragraph {
    let mut paragraph = Paragraph::default();
    paragraph
        .runs
        .push(Run::control(0, InlineControl::Chart(Box::new(chart))));
    paragraph
}

fn table_with_chart(chart: ChartObject) -> Table {
    let mut table = Table::new_grid(7, 1, 1, HwpUnit::from_mm(80.0));
    table.cell_mut(0, 0).expect("cell").paragraphs = vec![chart_paragraph(chart)];
    table
}

fn textbox_with_chart(chart: ChartObject) -> TextBoxObject {
    TextBoxObject {
        width: HwpUnit::from_mm(70.0),
        height: HwpUnit::from_mm(45.0),
        border_fill_id: 1,
        treat_as_char: false,
        wrap_mode: TextWrapMode::Square,
        paragraphs: vec![chart_paragraph(chart)],
    }
}

fn footnote_with_chart(chart: ChartObject) -> FootnoteObject {
    FootnoteObject {
        number: 1,
        is_endnote: false,
        paragraphs: vec![chart_paragraph(chart)],
    }
}

fn nested_chart_session() -> HwpEditorSession {
    let mut session = HwpEditorSession::create_blank(None);
    {
        let doc = session.editor_mut().core_mut().document_mut();
        let section = &mut doc.sections[0];
        section.headers.push(HeaderFooter {
            is_footer: false,
            target: ApplyPageTarget::Both,
            paragraphs: vec![chart_paragraph(chart(
                "머리말 차트",
                ChartKind::Bar,
                &["H1", "H2"],
                &[("머리말 계열", &[11.0, 12.0])],
            ))],
        });
        section.footers.push(HeaderFooter {
            is_footer: true,
            target: ApplyPageTarget::Both,
            paragraphs: vec![chart_paragraph(chart(
                "꼬리말 차트",
                ChartKind::Column,
                &["F1", "F2"],
                &[("꼬리말 계열", &[21.0, 22.0])],
            ))],
        });
        let body = &mut section.paragraphs[0];
        body.runs.push(Run::control(
            0,
            InlineControl::Chart(Box::new(chart(
                "본문 차트",
                ChartKind::Line,
                &["B1", "B2"],
                &[("본문 계열", &[31.0, 32.0])],
            ))),
        ));
        body.runs.push(Run::control(
            0,
            InlineControl::Table(Box::new(table_with_chart(chart(
                "셀 차트",
                ChartKind::Pie,
                &["C1", "C2"],
                &[("셀 계열", &[41.0, 42.0])],
            )))),
        ));
        body.runs.push(Run::control(
            0,
            InlineControl::TextBox(Box::new(textbox_with_chart(chart(
                "글상자 차트",
                ChartKind::Column,
                &["T1", "T2"],
                &[("글상자 계열", &[51.0, 52.0])],
            )))),
        ));
        body.runs.push(Run::control(
            0,
            InlineControl::Footnote(Box::new(footnote_with_chart(chart(
                "각주 차트",
                ChartKind::Bar,
                &["N1", "N2"],
                &[("각주 계열", &[61.0, 62.0])],
            )))),
        ));
    }
    session.editor_mut().core_mut().invalidate_caches();
    session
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

fn stroke_rect_bounds(op: &Value) -> Option<(f64, f64, f64, f64)> {
    if op["op"] != "strokePath" {
        return None;
    }
    let (mut min_x, mut min_y) = (f64::INFINITY, f64::INFINITY);
    let (mut max_x, mut max_y) = (f64::NEG_INFINITY, f64::NEG_INFINITY);
    for cmd in op["cmds"].as_array()? {
        if let (Some(x), Some(y)) = (cmd["x"].as_f64(), cmd["y"].as_f64()) {
            min_x = min_x.min(x);
            min_y = min_y.min(y);
            max_x = max_x.max(x);
            max_y = max_y.max(y);
        }
    }
    (min_x.is_finite() && max_x > min_x && max_y > min_y).then_some((
        min_x,
        min_y,
        max_x - min_x,
        max_y - min_y,
    ))
}

fn chart_frames_from_tree(tree: &Value) -> Vec<(f64, f64, f64, f64)> {
    let mut out = Vec::new();
    for plane in ["behindText", "body", "inFrontOfText"] {
        let ops = layer_ops(tree, plane);
        for pair in ops.windows(2) {
            let (fill, stroke) = (&pair[0], &pair[1]);
            let white = fill["op"] == "fillRect"
                && fill["color"]["r"] == 255
                && fill["color"]["g"] == 255
                && fill["color"]["b"] == 255;
            let gray = stroke["op"] == "strokePath"
                && stroke["color"]["r"] == 134
                && stroke["color"]["g"] == 134
                && stroke["color"]["b"] == 134
                && (stroke["width"].as_f64().unwrap_or(0.0) - 1.0).abs() < 0.001;
            if !white || !gray {
                continue;
            }
            let (Some(x), Some(y), Some(w), Some(h)) = (
                fill["x"].as_f64(),
                fill["y"].as_f64(),
                fill["width"].as_f64(),
                fill["height"].as_f64(),
            ) else {
                continue;
            };
            let Some(bounds) = stroke_rect_bounds(stroke) else {
                continue;
            };
            if (bounds.0 - x).abs() < 0.01
                && (bounds.1 - y).abs() < 0.01
                && (bounds.2 - w).abs() < 0.01
                && (bounds.3 - h).abs() < 0.01
            {
                out.push((x, y, w, h));
            }
        }
    }
    out
}

fn chart_frames(session: &HwpEditorSession, page: usize) -> Vec<(f64, f64, f64, f64)> {
    let tree: Value =
        serde_json::from_str(&session.editor().get_page_layer_tree_json(page).unwrap()).unwrap();
    chart_frames_from_tree(&tree)
}

fn augmented_chart_frames(session: &HwpEditorSession, page: usize) -> Vec<(f64, f64, f64, f64)> {
    chart_frames_from_tree(&session.get_page_layer_tree_augmented(page).unwrap())
}

fn ole_items(items: &[HwpControlLayoutItem]) -> Vec<&HwpControlLayoutItem> {
    items.iter().filter(|item| item.kind == "ole").collect()
}

#[test]
fn nested_chart_frames_match_v1_rendered_rects_and_addresses() {
    let session = nested_chart_session();
    let refs: Value = serde_json::from_str(&session.list_charts_json()).unwrap();
    let refs = refs["charts"].as_array().unwrap();
    assert_eq!(refs.len(), 6, "six charts are enumerated");

    let items = session.get_page_control_layout(0).unwrap();
    let oles = ole_items(&items);
    assert_eq!(
        oles.len(),
        6,
        "six rendered charts (including the footnote chart) have click frames: {oles:?}"
    );
    let frames = augmented_chart_frames(&session, 0);
    assert_eq!(frames.len(), oles.len());
    let raw_frames = chart_frames(&session, 0);
    assert_eq!(
        raw_frames.len(),
        5,
        "the raw v1 tree still renders only the five body/table/textbox/furniture charts"
    );

    for item in &oles {
        assert!(
            frames.iter().any(|&(x, y, w, h)| {
                (item.x - x).abs() <= 0.01
                    && (item.y - y).abs() <= 0.01
                    && (item.w - w).abs() <= 0.01
                    && (item.h - h).abs() <= 0.01
            }),
            "layout frame {:?} must equal a rendered chart rect {frames:?}",
            (item.x, item.y, item.w, item.h)
        );
        assert!(item.chart_container.is_some());
    }

    let header = oles
        .iter()
        .find(|item| {
            item.header_footer
                .as_ref()
                .is_some_and(|hf| hf.kind == "header")
        })
        .expect("header chart");
    let hf = header.header_footer.as_ref().unwrap();
    assert_eq!(hf.outer_para_idx, u32::MAX as usize);
    assert_eq!(hf.outer_control_idx, 0);
    assert_eq!(header.para_idx, Some(0));
    assert_eq!(header.control_idx, Some(0));
    assert_eq!(
        serde_json::to_value(header.chart_container.as_ref().unwrap()).unwrap(),
        json!([{ "kind": "header", "control": 0, "paragraph": 0 }])
    );

    let footer = oles
        .iter()
        .find(|item| {
            item.header_footer
                .as_ref()
                .is_some_and(|hf| hf.kind == "footer")
        })
        .expect("footer chart");
    assert_eq!(
        serde_json::to_value(footer.chart_container.as_ref().unwrap()).unwrap(),
        json!([{ "kind": "footer", "control": 0, "paragraph": 0 }])
    );

    let body = oles
        .iter()
        .find(|item| item.chart_container.as_ref().is_some_and(Vec::is_empty))
        .expect("body chart");
    assert_eq!(body.sec_idx, Some(0));
    assert_eq!(body.para_idx, Some(0));
    assert_eq!(body.control_idx, Some(0));

    let cell = oles
        .iter()
        .find(|item| {
            item.chart_container
                .as_ref()
                .is_some_and(|c| c.first().is_some_and(|s| s.kind == "tableCell"))
        })
        .expect("cell chart");
    assert_eq!(
        serde_json::to_value(cell.chart_container.as_ref().unwrap()).unwrap(),
        json!([{ "kind": "tableCell", "control": 0, "paragraph": 0, "cell": 0 }])
    );
    assert_eq!(
        serde_json::to_value(cell.cell_path.as_ref().unwrap()).unwrap(),
        json!([{ "controlIdx": 0, "cellIdx": 0, "cellParaIdx": 0 }])
    );

    let textbox = oles
        .iter()
        .find(|item| {
            item.chart_container
                .as_ref()
                .is_some_and(|c| c.first().is_some_and(|s| s.kind == "textbox"))
        })
        .expect("textbox chart");
    assert_eq!(
        serde_json::to_value(textbox.chart_container.as_ref().unwrap()).unwrap(),
        json!([{ "kind": "textbox", "control": 0, "paragraph": 0 }])
    );
    assert_eq!(
        serde_json::to_value(textbox.cell_path.as_ref().unwrap()).unwrap(),
        json!([{ "controlIdx": 0, "cellIdx": 0, "cellParaIdx": 0 }])
    );

    // The note typesetting pass now lays out the footnote paragraph, translates its chart
    // frame into the footnote area and exposes the note address for selection/editing.
    assert_eq!(
        refs[5]["container"],
        json!([{ "kind": "footnote", "control": 0, "paragraph": 0 }])
    );
    let footnote = oles
        .iter()
        .find(|item| {
            item.chart_container
                .as_ref()
                .is_some_and(|c| c.first().is_some_and(|s| s.kind == "footnote"))
        })
        .expect("footnote chart click frame");
    assert_eq!(
        serde_json::to_value(footnote.chart_container.as_ref().unwrap()).unwrap(),
        json!([{ "kind": "footnote", "control": 0, "paragraph": 0 }])
    );
    let note = footnote.note_ref.as_ref().expect("note ref");
    assert_eq!(note.kind, "footnote");
    assert_eq!(note.section_idx, 0);
    assert_eq!(note.para_idx, 0);
    assert_eq!(note.control_idx, 0);
    assert_eq!(note.note_para_idx, 0);
    assert_eq!(note.inner_control_idx, 0);
    assert!(
        footnote.y < 1010.0,
        "footnote chart sits in the page footnote area"
    );
}

#[test]
fn doubly_nested_table_cell_chart_frame_matches_v1_rect() {
    let mut session = HwpEditorSession::create_blank(None);
    {
        let doc = session.editor_mut().core_mut().document_mut();
        let mut inner = Table::new_grid(8, 1, 1, HwpUnit::from_mm(50.0));
        inner.cell_mut(0, 0).expect("inner cell").paragraphs = vec![chart_paragraph(chart(
            "중첩 표 차트",
            ChartKind::Line,
            &["N1", "N2"],
            &[("중첩 계열", &[71.0, 72.0])],
        ))];
        let mut outer = Table::new_grid(9, 1, 1, HwpUnit::from_mm(90.0));
        outer.cell_mut(0, 0).expect("outer cell").paragraphs = vec![Paragraph::with_table(inner)];
        doc.sections[0].paragraphs[0]
            .runs
            .push(Run::control(0, InlineControl::Table(Box::new(outer))));
    }
    session.editor_mut().core_mut().invalidate_caches();
    let items = session.get_page_control_layout(0).unwrap();
    let oles = ole_items(&items);
    assert_eq!(oles.len(), 1, "{oles:?}");
    let item = oles[0];
    let frames = chart_frames(&session, 0);
    assert_eq!(frames.len(), 1, "{frames:?}");
    assert!((item.x - frames[0].0).abs() <= 0.01);
    assert!((item.y - frames[0].1).abs() <= 0.01);
    assert!((item.w - frames[0].2).abs() <= 0.01);
    assert!((item.h - frames[0].3).abs() <= 0.01);
    assert_eq!(
        serde_json::to_value(item.chart_container.as_ref().unwrap()).unwrap(),
        json!([
            { "kind": "tableCell", "control": 0, "paragraph": 0, "cell": 0 },
            { "kind": "tableCell", "control": 0, "paragraph": 0, "cell": 0 }
        ])
    );
    assert_eq!(item.cell_path.as_ref().map(Vec::len), Some(2));
}

#[test]
fn repeated_header_footer_chart_frames_follow_each_page() {
    let mut session = HwpEditorSession::create_blank(None);
    {
        let doc = session.editor_mut().core_mut().document_mut();
        let section = &mut doc.sections[0];
        section.headers.push(HeaderFooter {
            is_footer: false,
            target: ApplyPageTarget::Both,
            paragraphs: vec![chart_paragraph(chart(
                "반복 머리말 차트",
                ChartKind::Column,
                &["A", "B"],
                &[("반복", &[1.0, 2.0])],
            ))],
        });
        let mut body = vec![Paragraph::from_text("첫 문단")];
        for i in 0..80 {
            body.push(Paragraph::from_text(format!(
                "둘째 쪽까지 흐르는 문단 {i} 내용입니다."
            )));
        }
        section.paragraphs = body;
    }
    session.editor_mut().core_mut().invalidate_caches();
    let pages = session.editor().page_count();
    assert!(pages >= 2, "fixture must span multiple pages: {pages}");
    for page in 0..pages {
        let items = session.get_page_control_layout(page).unwrap();
        let oles = ole_items(&items);
        let frames = chart_frames(&session, page);
        assert_eq!(oles.len(), frames.len(), "page {page}");
        if let Some(item) = oles.iter().find(|item| {
            item.header_footer
                .as_ref()
                .is_some_and(|hf| hf.kind == "header")
        }) {
            assert!(
                frames.iter().any(|&(x, y, w, h)| {
                    (item.x - x).abs() <= 0.01
                        && (item.y - y).abs() <= 0.01
                        && (item.w - w).abs() <= 0.01
                        && (item.h - h).abs() <= 0.01
                }),
                "page {page} header frame must match rendered rect"
            );
        }
    }
}

fn unlabeled_chart(width_mm: f64, height_mm: f64) -> ChartObject {
    ChartObject {
        title: String::new(),
        kind: ChartKind::Column,
        categories: Vec::new(),
        series: vec![ChartSeries {
            name: String::new(),
            values: vec![1.0, 2.0],
            color: None,
        }],
        width: HwpUnit::from_mm(width_mm),
        height: HwpUnit::from_mm(height_mm),
    }
}

#[test]
fn unlabeled_nested_charts_still_match_their_rendered_frames() {
    let mut session = HwpEditorSession::create_blank(None);
    {
        let doc = session.editor_mut().core_mut().document_mut();
        let section = &mut doc.sections[0];
        section.headers.push(HeaderFooter {
            is_footer: false,
            target: ApplyPageTarget::Both,
            paragraphs: vec![chart_paragraph(unlabeled_chart(70.0, 40.0))],
        });
        section.footers.push(HeaderFooter {
            is_footer: true,
            target: ApplyPageTarget::Both,
            paragraphs: vec![chart_paragraph(unlabeled_chart(72.0, 42.0))],
        });
        let body = &mut section.paragraphs[0];
        body.runs.push(Run::control(
            0,
            InlineControl::Chart(Box::new(unlabeled_chart(80.0, 50.0))),
        ));
        let mut table = Table::new_grid(10, 1, 1, HwpUnit::from_mm(80.0));
        table.cell_mut(0, 0).expect("cell").paragraphs =
            vec![chart_paragraph(unlabeled_chart(60.0, 45.0))];
        body.runs
            .push(Run::control(0, InlineControl::Table(Box::new(table))));
        let mut textbox = textbox_with_chart(unlabeled_chart(66.0, 52.0));
        textbox.paragraphs = vec![chart_paragraph(unlabeled_chart(66.0, 52.0))];
        body.runs
            .push(Run::control(0, InlineControl::TextBox(Box::new(textbox))));
    }
    session.editor_mut().core_mut().invalidate_caches();
    let items = session.get_page_control_layout(0).unwrap();
    let oles = ole_items(&items);
    let frames = chart_frames(&session, 0);
    assert_eq!(oles.len(), 5);
    assert_eq!(frames.len(), 5);
    for item in &oles {
        assert!(
            frames.iter().any(|&(x, y, w, h)| {
                (item.x - x).abs() <= 0.01
                    && (item.y - y).abs() <= 0.01
                    && (item.w - w).abs() <= 0.01
                    && (item.h - h).abs() <= 0.01
            }),
            "frame mismatch {item:?} frames={frames:?}"
        );
    }
}
