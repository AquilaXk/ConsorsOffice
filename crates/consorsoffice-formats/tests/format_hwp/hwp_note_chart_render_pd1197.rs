//! PD-1197: footnote/endnote paragraph typesetting, nested object rendering and deterministic
//! chart frame pairing for identical/empty charts.

use consorsoffice_formats::hwp_engine::model::{
    ApplyPageTarget, ChartKind, ChartObject, ChartSeries, FootnoteObject, HeaderFooter,
    InlineControl, Paragraph, Run, Table, TextBoxObject, TextWrapMode,
};
use consorsoffice_formats::hwp_engine::HwpUnit;
use consorsoffice_formats::hwp_engine::{HwpControlLayoutItem, HwpEditorSession};
use serde_json::{json, Value};

fn chart(title: &str, series: &[(&str, &[f64])], w_mm: f64, h_mm: f64) -> ChartObject {
    ChartObject {
        title: title.to_string(),
        kind: ChartKind::Column,
        categories: vec!["C1".to_string(), "C2".to_string()],
        series: series
            .iter()
            .map(|(name, values)| ChartSeries {
                name: (*name).to_string(),
                values: values.to_vec(),
                color: None,
            })
            .collect(),
        width: HwpUnit::from_mm(w_mm),
        height: HwpUnit::from_mm(h_mm),
    }
}

fn empty_chart(w_mm: f64, h_mm: f64) -> ChartObject {
    ChartObject {
        title: String::new(),
        kind: ChartKind::Column,
        categories: Vec::new(),
        series: Vec::new(),
        width: HwpUnit::from_mm(w_mm),
        height: HwpUnit::from_mm(h_mm),
    }
}

fn chart_paragraph(chart: ChartObject) -> Paragraph {
    let mut paragraph = Paragraph::default();
    paragraph
        .runs
        .push(Run::control(0, InlineControl::Chart(Box::new(chart))));
    paragraph
}

fn raw_tree(session: &HwpEditorSession, page: usize) -> Value {
    serde_json::from_str(&session.editor().get_page_layer_tree_json(page).unwrap()).unwrap()
}

fn aug_tree(session: &HwpEditorSession, page: usize) -> Value {
    session.get_page_layer_tree_augmented(page).unwrap()
}

fn body_ops(tree: &Value) -> &[Value] {
    tree["layers"]
        .as_array()
        .unwrap()
        .iter()
        .find(|layer| layer["plane"] == "body")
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

fn chart_frames(tree: &Value) -> Vec<(f64, f64, f64, f64)> {
    let mut out = Vec::new();
    for layer in tree["layers"].as_array().unwrap() {
        if layer["plane"] == "background" {
            continue;
        }
        let Some(ops) = layer["ops"].as_array() else {
            continue;
        };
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

fn footnote_separator_y(tree: &Value) -> Option<f64> {
    body_ops(tree)
        .iter()
        .find(|op| {
            op["op"] == "strokeLine"
                && (op["width"].as_f64().unwrap_or(0.0) - 0.75).abs() < 0.01
                && (op["y1"].as_f64().unwrap_or(0.0) - op["y2"].as_f64().unwrap_or(1.0)).abs()
                    < 0.01
        })
        .and_then(|op| op["y1"].as_f64())
}

fn content_y1(session: &HwpEditorSession) -> f64 {
    session.editor().document().sections[0]
        .page_def
        .content_bottom()
        .to_px()
}

fn same_frame(item: &HwpControlLayoutItem, frame: &(f64, f64, f64, f64)) -> bool {
    (item.x - frame.0).abs() <= 0.01
        && (item.y - frame.1).abs() <= 0.01
        && (item.w - frame.2).abs() <= 0.01
        && (item.h - frame.3).abs() <= 0.01
}

fn ole_items(items: &[HwpControlLayoutItem]) -> Vec<&HwpControlLayoutItem> {
    items.iter().filter(|item| item.kind == "ole").collect()
}

fn text_runs(tree: &Value) -> Vec<(String, f64, f64)> {
    body_ops(tree)
        .iter()
        .filter(|op| op["op"] == "textRun")
        .filter_map(|op| {
            Some((
                op["text"].as_str()?.to_string(),
                op["x"].as_f64()?,
                op["y"].as_f64()?,
            ))
        })
        .collect()
}

#[test]
fn footnote_chart_and_table_typeset_into_note_area_with_note_refs() {
    let mut session = HwpEditorSession::create_blank(None);
    {
        let doc = session.editor_mut().core_mut().document_mut();
        let body = &mut doc.sections[0].paragraphs[0];
        let mut note = FootnoteObject {
            number: 1,
            is_endnote: false,
            paragraphs: vec![
                Paragraph::from_text("각주 설명 문단입니다."),
                chart_paragraph(chart("각주 차트", &[("계열", &[1.0, 2.0])], 90.0, 55.0)),
            ],
        };
        let mut table = Table::new_grid(2, 1, 1, HwpUnit::from_mm(60.0));
        table.cell_mut(0, 0).unwrap().paragraphs = vec![Paragraph::from_text("각주 표 셀")];
        note.paragraphs.push(Paragraph::with_table(table));
        body.runs
            .push(Run::control(0, InlineControl::Footnote(Box::new(note))));
        body.runs.push(Run::text(0, "본문 끝."));
    }
    session.editor_mut().core_mut().invalidate_caches();

    let raw = raw_tree(&session, 0);
    let raw_frames = chart_frames(&raw);
    assert!(raw_frames.is_empty(), "raw v1 footnote draws label only");
    let raw_texts: Vec<String> = text_runs(&raw).into_iter().map(|t| t.0).collect();
    assert!(
        raw_texts
            .iter()
            .any(|text| text.starts_with("1) 각주 설명")),
        "raw v1 label is a single joined plain-text run: {raw_texts:?}"
    );
    let legacy_separator = footnote_separator_y(&raw).expect("legacy footnote separator");

    let tree = aug_tree(&session, 0);
    let frames = chart_frames(&tree);
    assert_eq!(frames.len(), 1, "footnote chart frame is drawn: {frames:?}");
    let texts = text_runs(&tree);
    assert!(
        texts
            .iter()
            .any(|(text, _, _)| text == "각주 설명 문단입니다."),
        "note paragraph text is typeset: {texts:?}"
    );
    assert!(
        texts.iter().any(|(text, _, _)| text == "각주 차트"),
        "footnote chart title is drawn: {texts:?}"
    );
    assert!(
        texts.iter().any(|(text, _, _)| text == "각주 표 셀"),
        "footnote table cell text is drawn: {texts:?}"
    );
    let separator = footnote_separator_y(&tree).expect("moved separator");
    assert!(
        separator < legacy_separator - 50.0,
        "note area grows upward for the typeset block: {separator} vs {legacy_separator}"
    );
    let page_bottom = content_y1(&session);
    for (text, _, y) in &texts {
        assert!(
            *y <= page_bottom + 0.01,
            "note text {text:?} stays inside the content bottom: {y} > {page_bottom}"
        );
    }

    let items = session.get_page_control_layout(0).unwrap();
    let oles = ole_items(&items);
    assert_eq!(oles.len(), 1);
    let chart_item = oles[0];
    assert!(
        same_frame(chart_item, &frames[0]),
        "chart click frame matches the drawn note chart frame: {chart_item:?} vs {frames:?}"
    );
    let note_ref = chart_item.note_ref.as_ref().expect("note ref");
    assert_eq!(note_ref.kind, "footnote");
    assert_eq!(note_ref.section_idx, 0);
    assert_eq!(note_ref.para_idx, 0);
    assert_eq!(note_ref.control_idx, 0);
    assert_eq!(note_ref.note_para_idx, 1);
    assert_eq!(note_ref.inner_control_idx, 0);
    assert_eq!(
        serde_json::to_value(chart_item.chart_container.as_ref().unwrap()).unwrap(),
        json!([{ "kind": "footnote", "control": 0, "paragraph": 1 }])
    );
    // The enumerated chart address matches the layout container path for editing.
    let refs: Value = serde_json::from_str(&session.list_charts_json()).unwrap();
    assert_eq!(
        refs["charts"][0]["container"],
        json!([{ "kind": "footnote", "control": 0, "paragraph": 1 }])
    );

    let table_item = items
        .iter()
        .find(|item| item.kind == "table")
        .expect("footnote table item");
    let table_note = table_item.note_ref.as_ref().expect("table note ref");
    assert_eq!(table_note.kind, "footnote");
    assert_eq!(table_note.note_para_idx, 2);
    assert!(table_item.y > separator && table_item.y + table_item.h <= page_bottom + 0.01);
}

#[test]
fn plain_text_footnotes_keep_the_raw_v1_layer_tree() {
    let mut session = HwpEditorSession::create_blank(None);
    {
        let doc = session.editor_mut().core_mut().document_mut();
        let body = &mut doc.sections[0].paragraphs[0];
        for (number, text) in [(1u16, "첫 각주"), (2, "둘째 각주")] {
            body.runs.push(Run::control(
                0,
                InlineControl::Footnote(Box::new(FootnoteObject {
                    number,
                    is_endnote: false,
                    paragraphs: vec![Paragraph::from_text(text)],
                })),
            ));
        }
    }
    session.editor_mut().core_mut().invalidate_caches();
    let raw = raw_tree(&session, 0);
    let aug = aug_tree(&session, 0);
    assert_eq!(raw, aug, "plain single-paragraph notes stay byte-identical");
    let items = session.get_page_control_layout(0).unwrap();
    assert!(items.iter().all(|item| item.note_ref.is_none()));
    // v1 formula for two legacy labels: separator at content_y1 - (2 * 18 + 10).
    let sep = footnote_separator_y(&raw).unwrap();
    assert!((sep - (content_y1(&session) - 46.0)).abs() <= 0.01);
    let labels: Vec<(String, f64)> = text_runs(&raw)
        .into_iter()
        .filter(|(text, _, _)| text == "1) 첫 각주" || text == "2) 둘째 각주")
        .map(|(text, _, y)| (text, y))
        .collect();
    assert_eq!(labels.len(), 2);
    assert!((labels[0].1 - (sep + 15.0)).abs() <= 0.01);
    assert!((labels[1].1 - (sep + 31.0)).abs() <= 0.01);
}

#[test]
fn mixed_plain_and_typeset_footnotes_share_the_reserved_area_formula() {
    let mut session = HwpEditorSession::create_blank(None);
    {
        let doc = session.editor_mut().core_mut().document_mut();
        let body = &mut doc.sections[0].paragraphs[0];
        body.runs.push(Run::control(
            0,
            InlineControl::Footnote(Box::new(FootnoteObject {
                number: 1,
                is_endnote: false,
                paragraphs: vec![Paragraph::from_text("평문 각주")],
            })),
        ));
        body.runs.push(Run::control(
            0,
            InlineControl::Footnote(Box::new(FootnoteObject {
                number: 2,
                is_endnote: false,
                paragraphs: vec![chart_paragraph(chart(
                    "둘째 각주 차트",
                    &[("계열", &[1.0, 2.0])],
                    60.0,
                    40.0,
                ))],
            })),
        ));
    }
    session.editor_mut().core_mut().invalidate_caches();
    let raw = raw_tree(&session, 0);
    let legacy_sep = footnote_separator_y(&raw).unwrap();
    assert!((legacy_sep - (content_y1(&session) - 46.0)).abs() <= 0.01);

    let tree = aug_tree(&session, 0);
    let sep = footnote_separator_y(&tree).unwrap();
    assert!(sep < legacy_sep - 100.0);
    let texts = text_runs(&tree);
    let plain = texts
        .iter()
        .find(|(text, _, _)| text == "1) 평문 각주")
        .expect("legacy label kept for the plain note");
    assert!(
        (plain.2 - (sep + 15.0)).abs() <= 0.01,
        "first legacy slot keeps v1 baseline offset: {} vs {}",
        plain.2,
        sep + 15.0
    );
    let marker = texts
        .iter()
        .find(|(text, _, _)| text == "2) ")
        .expect("typeset note marker");
    assert!(
        marker.2 > sep + 5.0 + 16.0,
        "typeset note starts after the 16px legacy slot: {} vs {}",
        marker.2,
        sep + 21.0
    );
    let frames = chart_frames(&tree);
    assert_eq!(frames.len(), 1);
    let items = session.get_page_control_layout(0).unwrap();
    let oles = ole_items(&items);
    assert_eq!(oles.len(), 1);
    assert!(same_frame(oles[0], &frames[0]));
    assert_eq!(oles[0].note_ref.as_ref().unwrap().note_para_idx, 0);
    assert_eq!(oles[0].note_ref.as_ref().unwrap().control_idx, 1);
}

#[test]
fn endnote_chart_renders_on_the_endnote_page_and_selection_uses_endnote_ref() {
    let mut session = HwpEditorSession::create_blank(None);
    {
        let doc = session.editor_mut().core_mut().document_mut();
        let body = &mut doc.sections[0].paragraphs[0];
        body.runs.push(Run::text(0, "본문입니다. "));
        body.runs.push(Run::control(
            0,
            InlineControl::Footnote(Box::new(FootnoteObject {
                number: 1,
                is_endnote: true,
                paragraphs: vec![
                    Paragraph::from_text("미주 설명입니다."),
                    chart_paragraph(chart("미주 차트", &[("계열", &[1.0, 2.0])], 90.0, 55.0)),
                ],
            })),
        ));
    }
    session.editor_mut().core_mut().invalidate_caches();
    assert_eq!(session.editor().page_count(), 2);
    let body_page = session.get_page_control_layout(0).unwrap();
    assert!(ole_items(&body_page).is_empty());
    assert!(chart_frames(&aug_tree(&session, 0)).is_empty());

    let tree = aug_tree(&session, 1);
    let frames = chart_frames(&tree);
    assert_eq!(frames.len(), 1);
    assert!(
        text_runs(&tree)
            .iter()
            .any(|(text, _, _)| text == "미주 설명입니다."),
        "endnote paragraph text is typeset"
    );
    let items = session.get_page_control_layout(1).unwrap();
    let oles = ole_items(&items);
    assert_eq!(oles.len(), 1);
    assert!(same_frame(oles[0], &frames[0]));
    let note_ref = oles[0].note_ref.as_ref().expect("endnote ref");
    assert_eq!(note_ref.kind, "endnote");
    assert_eq!(note_ref.note_para_idx, 1);
    assert_eq!(
        serde_json::to_value(oles[0].chart_container.as_ref().unwrap()).unwrap(),
        json!([{ "kind": "endnote", "control": 0, "paragraph": 1 }])
    );
}

#[test]
fn footnote_pagination_assigns_the_typeset_note_to_its_anchor_page() {
    let mut session = HwpEditorSession::create_blank(None);
    {
        let doc = session.editor_mut().core_mut().document_mut();
        let section = &mut doc.sections[0];
        let mut paragraphs: Vec<Paragraph> = (0..70)
            .map(|i| Paragraph::from_text(format!("본문 문단 {i} 내용을 채우는 줄입니다.")))
            .collect();
        let mut anchor = Paragraph::from_text("각주가 달린 문단입니다.");
        anchor.runs.push(Run::control(
            0,
            InlineControl::Footnote(Box::new(FootnoteObject {
                number: 1,
                is_endnote: false,
                paragraphs: vec![
                    Paragraph::from_text("둘째 쪽 각주"),
                    chart_paragraph(chart("둘째 쪽 차트", &[("계열", &[1.0, 2.0])], 80.0, 45.0)),
                ],
            })),
        ));
        paragraphs.push(anchor);
        section.paragraphs = paragraphs;
    }
    session.editor_mut().core_mut().invalidate_caches();
    let pages = session.editor().page_count();
    assert!(pages >= 2, "fixture must span pages: {pages}");
    let mut anchor_page = None;
    for page in 0..pages {
        let raw = raw_tree(&session, page);
        let has_label = text_runs(&raw)
            .iter()
            .any(|(text, _, _)| text.starts_with("1) 둘째 쪽 각주"));
        let aug = aug_tree(&session, page);
        let items = session.get_page_control_layout(page).unwrap();
        let oles = ole_items(&items);
        if has_label {
            anchor_page = Some(page);
            assert_eq!(oles.len(), 1, "typeset note chart on page {page}");
            let frames = chart_frames(&aug);
            assert_eq!(frames.len(), 1);
            assert!(same_frame(oles[0], &frames[0]));
            assert!(footnote_separator_y(&aug).unwrap() < footnote_separator_y(&raw).unwrap());
        } else {
            assert_eq!(raw, aug, "pages without the typeset note stay raw");
            assert!(oles.is_empty(), "no note chart on page {page}");
        }
    }
    assert!(anchor_page.is_some_and(|page| page >= 1));
}

#[test]
fn identical_header_charts_pair_deterministically_by_document_order() {
    let mut session = HwpEditorSession::create_blank(None);
    {
        let doc = session.editor_mut().core_mut().document_mut();
        let section = &mut doc.sections[0];
        section.headers.push(HeaderFooter {
            is_footer: false,
            target: ApplyPageTarget::Both,
            paragraphs: vec![
                chart_paragraph(chart("동일", &[("계열", &[1.0, 2.0])], 60.0, 40.0)),
                chart_paragraph(chart("동일", &[("계열", &[1.0, 2.0])], 60.0, 40.0)),
            ],
        });
        let mut body = vec![Paragraph::from_text("첫 문단")];
        for i in 0..80 {
            body.push(Paragraph::from_text(format!(
                "둘째 쪽 {i} 문단 내용입니다."
            )));
        }
        section.paragraphs = body;
    }
    session.editor_mut().core_mut().invalidate_caches();
    let pages = session.editor().page_count();
    assert!(pages >= 2);
    for page in 0..pages {
        let tree = aug_tree(&session, page);
        let frames = chart_frames(&tree);
        assert_eq!(frames.len(), 2, "page {page} header charts");
        let items = session.get_page_control_layout(page).unwrap();
        let oles = ole_items(&items);
        assert_eq!(
            oles.len(),
            2,
            "both identical header charts get boxes on page {page}"
        );
        let mut ordered = oles.clone();
        ordered.sort_by(|a, b| {
            a.para_idx
                .unwrap_or(usize::MAX)
                .cmp(&b.para_idx.unwrap_or(usize::MAX))
        });
        assert_eq!(ordered[0].para_idx, Some(0));
        assert_eq!(ordered[1].para_idx, Some(1));
        assert!(same_frame(ordered[0], &frames[0]));
        assert!(same_frame(ordered[1], &frames[1]));
        assert!(ordered[0].y < ordered[1].y);
    }
}

#[test]
fn identical_charts_in_same_container_pair_by_render_order() {
    // Body paragraph
    let mut session = HwpEditorSession::create_blank(None);
    {
        let doc = session.editor_mut().core_mut().document_mut();
        let body = &mut doc.sections[0].paragraphs[0];
        for _ in 0..2 {
            body.runs.push(Run::control(
                0,
                InlineControl::Chart(Box::new(chart(
                    "동일",
                    &[("계열", &[1.0, 2.0])],
                    80.0,
                    50.0,
                ))),
            ));
        }
    }
    session.editor_mut().core_mut().invalidate_caches();
    let frames = chart_frames(&aug_tree(&session, 0));
    let items = session.get_page_control_layout(0).unwrap();
    let oles = ole_items(&items);
    assert_eq!(oles.len(), 2);
    assert_eq!(frames.len(), 2);
    assert!(same_frame(oles[0], &frames[0]));
    assert!(same_frame(oles[1], &frames[1]));
    assert!(oles[0].y < oles[1].y);

    // Same table cell
    let mut session = HwpEditorSession::create_blank(None);
    {
        let doc = session.editor_mut().core_mut().document_mut();
        let body = &mut doc.sections[0].paragraphs[0];
        let mut table = Table::new_grid(2, 1, 1, HwpUnit::from_mm(90.0));
        table.cell_mut(0, 0).unwrap().paragraphs = vec![
            chart_paragraph(chart("동일", &[("계열", &[1.0, 2.0])], 60.0, 40.0)),
            chart_paragraph(chart("동일", &[("계열", &[1.0, 2.0])], 60.0, 40.0)),
        ];
        body.runs
            .push(Run::control(0, InlineControl::Table(Box::new(table))));
    }
    session.editor_mut().core_mut().invalidate_caches();
    let frames = chart_frames(&aug_tree(&session, 0));
    let items = session.get_page_control_layout(0).unwrap();
    let oles = ole_items(&items);
    assert_eq!(oles.len(), 2);
    assert_eq!(frames.len(), 2);
    for item in &oles {
        assert!(frames.iter().any(|frame| same_frame(item, frame)));
        assert_eq!(item.chart_container.as_ref().unwrap()[0].kind, "tableCell");
    }
    assert!(oles[0].y < oles[1].y);

    // Same text box
    let mut session = HwpEditorSession::create_blank(None);
    {
        let doc = session.editor_mut().core_mut().document_mut();
        let body = &mut doc.sections[0].paragraphs[0];
        let textbox = TextBoxObject {
            width: HwpUnit::from_mm(120.0),
            height: HwpUnit::from_mm(120.0),
            border_fill_id: 1,
            treat_as_char: false,
            wrap_mode: TextWrapMode::Square,
            paragraphs: vec![
                chart_paragraph(chart("동일", &[("계열", &[1.0, 2.0])], 60.0, 40.0)),
                chart_paragraph(chart("동일", &[("계열", &[1.0, 2.0])], 60.0, 40.0)),
            ],
        };
        body.runs
            .push(Run::control(0, InlineControl::TextBox(Box::new(textbox))));
    }
    session.editor_mut().core_mut().invalidate_caches();
    let frames = chart_frames(&aug_tree(&session, 0));
    let items = session.get_page_control_layout(0).unwrap();
    let oles = ole_items(&items);
    assert_eq!(oles.len(), 2);
    assert_eq!(frames.len(), 2);
    for item in &oles {
        assert!(frames.iter().any(|frame| same_frame(item, frame)));
        assert_eq!(item.chart_container.as_ref().unwrap()[0].kind, "textbox");
    }
    assert!(oles[0].y < oles[1].y);
}

#[test]
fn identical_charts_split_across_pages_keep_their_frames() {
    let mut session = HwpEditorSession::create_blank(None);
    {
        let doc = session.editor_mut().core_mut().document_mut();
        let body = &mut doc.sections[0].paragraphs[0];
        *body = Paragraph::default();
        for i in 0..200 {
            body.runs
                .push(Run::text(0, format!("줄 {i} 채우는 문장입니다. ")));
        }
        for _ in 0..2 {
            body.runs.push(Run::control(
                0,
                InlineControl::Chart(Box::new(chart(
                    "동일",
                    &[("계열", &[1.0, 2.0])],
                    80.0,
                    50.0,
                ))),
            ));
        }
    }
    session.editor_mut().core_mut().invalidate_caches();
    let pages = session.editor().page_count();
    assert!(pages >= 2);
    let mut total = 0usize;
    for page in 0..pages {
        let frames = chart_frames(&aug_tree(&session, page));
        let items = session.get_page_control_layout(page).unwrap();
        let oles = ole_items(&items);
        assert_eq!(oles.len(), frames.len(), "page {page}");
        for item in &oles {
            assert!(frames.iter().any(|frame| same_frame(item, frame)));
        }
        total += oles.len();
    }
    assert_eq!(
        total, 2,
        "both identical split-paragraph charts stay selectable"
    );
}

#[test]
fn empty_charts_render_selectable_empty_frames_in_every_container() {
    let mut session = HwpEditorSession::create_blank(None);
    {
        let doc = session.editor_mut().core_mut().document_mut();
        let section = &mut doc.sections[0];
        section.headers.push(HeaderFooter {
            is_footer: false,
            target: ApplyPageTarget::Both,
            paragraphs: vec![chart_paragraph(empty_chart(55.0, 30.0))],
        });
        let body = &mut section.paragraphs[0];
        body.runs.push(Run::control(
            0,
            InlineControl::Chart(Box::new(empty_chart(60.0, 40.0))),
        ));
        let mut table = Table::new_grid(2, 1, 1, HwpUnit::from_mm(80.0));
        table.cell_mut(0, 0).unwrap().paragraphs = vec![chart_paragraph(empty_chart(50.0, 32.0))];
        body.runs
            .push(Run::control(0, InlineControl::Table(Box::new(table))));
        let textbox = TextBoxObject {
            width: HwpUnit::from_mm(70.0),
            height: HwpUnit::from_mm(50.0),
            border_fill_id: 1,
            treat_as_char: false,
            wrap_mode: TextWrapMode::Square,
            paragraphs: vec![chart_paragraph(empty_chart(45.0, 28.0))],
        };
        body.runs
            .push(Run::control(0, InlineControl::TextBox(Box::new(textbox))));
        body.runs.push(Run::control(
            0,
            InlineControl::Footnote(Box::new(FootnoteObject {
                number: 1,
                is_endnote: false,
                paragraphs: vec![chart_paragraph(empty_chart(50.0, 35.0))],
            })),
        ));
    }
    session.editor_mut().core_mut().invalidate_caches();
    // Raw v1 tree has no frame for any empty chart.
    assert!(chart_frames(&raw_tree(&session, 0)).is_empty());
    let tree = aug_tree(&session, 0);
    let frames = chart_frames(&tree);
    assert_eq!(
        frames.len(),
        5,
        "all empty charts draw outer frames: {frames:?}"
    );
    let items = session.get_page_control_layout(0).unwrap();
    let oles = ole_items(&items);
    assert_eq!(oles.len(), 5, "all empty charts are selectable: {oles:?}");
    for item in &oles {
        assert!(
            frames.iter().any(|frame| same_frame(item, frame)),
            "empty chart item {item:?} matches a drawn frame {frames:?}"
        );
    }
    let kinds: Vec<&str> = oles
        .iter()
        .map(|item| match &item.chart_container {
            Some(c) if c.is_empty() => "body",
            Some(c) => c[0].kind,
            None => "none",
        })
        .collect();
    for expected in ["header", "body", "tableCell", "textbox", "footnote"] {
        assert!(
            kinds.contains(&expected),
            "missing {expected} empty chart: {kinds:?}"
        );
    }
    let note_ole = oles
        .iter()
        .find(|item| item.note_ref.is_some())
        .expect("footnote empty chart");
    assert_eq!(note_ole.note_ref.as_ref().unwrap().kind, "footnote");
}

#[test]
fn endnote_typeset_block_paginates_across_reserved_endnote_pages() {
    let mut session = HwpEditorSession::create_blank(None);
    {
        let doc = session.editor_mut().core_mut().document_mut();
        let body = &mut doc.sections[0].paragraphs[0];
        body.runs.push(Run::text(0, "본문입니다. "));
        for number in 1..=55u16 {
            let paragraphs = if number == 3 {
                vec![
                    Paragraph::from_text(format!("미주 {number} 내용")),
                    chart_paragraph(chart(
                        format!("미주 {number} 차트").as_str(),
                        &[("계열", &[1.0, 2.0])],
                        70.0,
                        40.0,
                    )),
                ]
            } else {
                vec![Paragraph::from_text(format!("미주 {number} 내용"))]
            };
            body.runs.push(Run::control(
                0,
                InlineControl::Footnote(Box::new(FootnoteObject {
                    number,
                    is_endnote: true,
                    paragraphs,
                })),
            ));
        }
    }
    session.editor_mut().core_mut().invalidate_caches();
    let pages = session.editor().page_count();
    assert!(
        pages >= 3,
        "body page plus at least two endnote pages: {pages}"
    );
    let mut seen_labels = std::collections::HashSet::new();
    let mut chart_pages = Vec::new();
    for page in 0..pages {
        let tree = aug_tree(&session, page);
        let bottom = content_y1(&session);
        let top = session.editor().document().sections[0]
            .page_def
            .content_top()
            .to_px();
        for (text, _, y) in text_runs(&tree) {
            if !text.contains("내용") {
                continue;
            }
            if let Some(rest) = text.split("미주 ").nth(1) {
                if let Some((number, _)) = rest.split_once(" 내용") {
                    assert!(
                        seen_labels.insert(number.to_string()),
                        "label {number} rendered twice: {text:?}"
                    );
                    assert!(
                        y >= top - 0.01 && y <= bottom + 0.01,
                        "endnote label {text:?} stays inside its page content: {y} not in [{top}, {bottom}]"
                    );
                }
            }
        }
        let items = session.get_page_control_layout(page).unwrap();
        let oles = ole_items(&items);
        if !oles.is_empty() {
            let frames = chart_frames(&tree);
            assert_eq!(oles.len(), frames.len(), "page {page}");
            assert!(same_frame(oles[0], &frames[0]));
            assert_eq!(oles[0].note_ref.as_ref().unwrap().kind, "endnote");
            chart_pages.push(page);
        }
    }
    assert_eq!(
        seen_labels.len(),
        55,
        "every endnote label renders exactly once"
    );
    assert_eq!(
        chart_pages.len(),
        1,
        "the typeset endnote chart appears on one page"
    );
}

#[test]
fn footnote_chart_edit_refreshes_note_typesetting_cache() {
    let mut session = HwpEditorSession::create_blank(None);
    {
        let doc = session.editor_mut().core_mut().document_mut();
        let body = &mut doc.sections[0].paragraphs[0];
        body.runs.push(Run::control(
            0,
            InlineControl::Footnote(Box::new(FootnoteObject {
                number: 1,
                is_endnote: false,
                paragraphs: vec![
                    Paragraph::from_text("각주 편집 검증"),
                    chart_paragraph(chart("각주 차트", &[("계열", &[1.0, 2.0])], 80.0, 45.0)),
                ],
            })),
        ));
    }
    session.editor_mut().core_mut().invalidate_caches();
    let before = aug_tree(&session, 0);
    let before_texts: Vec<String> = text_runs(&before).into_iter().map(|t| t.0).collect();
    assert!(
        before_texts.iter().any(|text| text == "C1"),
        "{before_texts:?}"
    );
    let before_frame = chart_frames(&before)[0];

    let edited = session
        .set_chart_data_json(
            0,
            &json!({
                "labels": ["신규가", "신규나"],
                "series": [{ "values": ["7", "9"] }],
                "kind": "pie"
            })
            .to_string(),
        )
        .unwrap();
    let edited: Value = serde_json::from_str(&edited).unwrap();
    assert_eq!(edited["ok"], true, "{edited}");
    assert_eq!(edited["kind"], "pie");

    let after = aug_tree(&session, 0);
    let after_texts: Vec<String> = text_runs(&after).into_iter().map(|t| t.0).collect();
    assert!(
        after_texts.iter().any(|text| text == "신규가"),
        "note paragraph typesetting refreshes after a note chart edit: {after_texts:?}"
    );
    assert!(
        !after_texts.iter().any(|text| text == "C1"),
        "{after_texts:?}"
    );
    let after_frames = chart_frames(&after);
    assert_eq!(after_frames.len(), 1);
    assert!(same_frame_frames(&before_frame, &after_frames[0]));
    let items = session.get_page_control_layout(0).unwrap();
    let oles = ole_items(&items);
    assert_eq!(oles.len(), 1);
    assert!(same_frame(oles[0], &after_frames[0]));
    assert_eq!(oles[0].note_ref.as_ref().unwrap().kind, "footnote");
}

fn same_frame_frames(a: &(f64, f64, f64, f64), b: &(f64, f64, f64, f64)) -> bool {
    (a.0 - b.0).abs() <= 0.01
        && (a.1 - b.1).abs() <= 0.01
        && (a.2 - b.2).abs() <= 0.01
        && (a.3 - b.3).abs() <= 0.01
}
