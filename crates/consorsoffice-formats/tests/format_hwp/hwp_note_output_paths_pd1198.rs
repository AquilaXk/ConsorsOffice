//! PD-1198: note paragraph typesetting for every v2 output path, overflow pagination, header and
//! footer notes, and page-count exposure for appended overflow pages.

use std::collections::HashSet;

use consorsoffice_formats::hwp_engine::model::{
    ApplyPageTarget, BinDataItem, ChartKind, ChartObject, ChartSeries, EquationObject,
    FootnoteObject, HeaderFooter, InlineControl, Paragraph, PictureObject, Run, ShapeKind,
    ShapeObject, Table, TextBoxObject, TextWrapMode,
};
use consorsoffice_formats::hwp_engine::{
    layout_hwp_bytes, render_hwp_first_page_png, render_hwp_to_pdf_default, render_hwp_to_pngs,
    render_hwp_to_svgs, HwpEditorSession,
};
use consorsoffice_formats::hwp_engine::{HwpUnit, RenderProfile};
use serde_json::Value;

fn chart(title: &str, w_mm: f64, h_mm: f64) -> ChartObject {
    ChartObject {
        title: title.to_string(),
        kind: ChartKind::Column,
        categories: vec!["C1".to_string(), "C2".to_string()],
        series: vec![ChartSeries {
            name: "매출".to_string(),
            values: vec![3.0, 5.0],
            color: None,
        }],
        width: HwpUnit::from_mm(w_mm),
        height: HwpUnit::from_mm(h_mm),
    }
}

fn chart_paragraph(title: &str, w_mm: f64, h_mm: f64) -> Paragraph {
    let mut paragraph = Paragraph::default();
    paragraph.runs.push(Run::control(
        0,
        InlineControl::Chart(Box::new(chart(title, w_mm, h_mm))),
    ));
    paragraph
}

fn bin_png() -> BinDataItem {
    BinDataItem {
        id: 1,
        name: "pic.png".to_string(),
        ext: "png".to_string(),
        data: crate::image_fixture::make_png(4, 4, 2, 3),
    }
}

fn rich_note_paragraphs() -> Vec<Paragraph> {
    let mut table = Table::new_grid(1, 2, 1, HwpUnit::from_mm(50.0));
    if let Some(cell) = table.cell_mut(0, 0) {
        cell.paragraphs = vec![Paragraph::from_text("각주 표 셀")];
    }
    let shape = ShapeObject {
        kind: ShapeKind::Rectangle,
        width: HwpUnit::from_mm(30.0),
        height: HwpUnit::from_mm(12.0),
        stroke_color: consorsoffice_formats::hwp_engine::ColorRef::BLACK,
        stroke_width: HwpUnit::from_mm(0.25),
        fill_color: Some(consorsoffice_formats::hwp_engine::ColorRef::WHITE),
        ..ShapeObject::default()
    };
    let text_box = TextBoxObject {
        width: HwpUnit::from_mm(45.0),
        height: HwpUnit::from_mm(16.0),
        border_fill_id: 1,
        treat_as_char: false,
        wrap_mode: TextWrapMode::TopAndBottom,
        paragraphs: vec![Paragraph::from_text("각주 글상자")],
    };
    vec![
        Paragraph::from_text("각주 본문 문단"),
        chart_paragraph("각주 차트", 80.0, 45.0),
        {
            let mut p = Paragraph::default();
            p.runs
                .push(Run::control(0, InlineControl::Table(Box::new(table))));
            p
        },
        Paragraph::with_equation(EquationObject::new("a over b")),
        {
            let mut p = Paragraph::default();
            p.runs.push(Run::control(
                0,
                InlineControl::Picture(PictureObject {
                    bin_item_id: 1,
                    width: HwpUnit::from_mm(30.0),
                    height: HwpUnit::from_mm(20.0),
                    treat_as_char: true,
                    wrap_mode: TextWrapMode::TopAndBottom,
                    alt_text: "각주 그림".to_string(),
                }),
            ));
            p
        },
        {
            let mut p = Paragraph::default();
            p.runs
                .push(Run::control(0, InlineControl::Shape(Box::new(shape))));
            p.runs
                .push(Run::control(0, InlineControl::TextBox(Box::new(text_box))));
            p
        },
    ]
}

fn rich_note_session() -> HwpEditorSession {
    let mut session = HwpEditorSession::create_blank(None);
    {
        let doc = session.editor_mut().core_mut().document_mut();
        doc.doc_info.bin_data.push(bin_png());
        let body = &mut doc.sections[0].paragraphs[0];
        body.runs.push(Run::text(0, "본문 문단 "));
        body.runs.push(Run::control(
            0,
            InlineControl::Footnote(Box::new(FootnoteObject {
                number: 1,
                is_endnote: false,
                paragraphs: rich_note_paragraphs(),
            })),
        ));
    }
    session.editor_mut().core_mut().invalidate_caches();
    session
}

fn plain_note_session() -> HwpEditorSession {
    let mut session = HwpEditorSession::create_blank(None);
    {
        let doc = session.editor_mut().core_mut().document_mut();
        let body = &mut doc.sections[0].paragraphs[0];
        body.runs.push(Run::text(0, "본문 "));
        for number in 1..=2u16 {
            body.runs.push(Run::control(
                0,
                InlineControl::Footnote(Box::new(FootnoteObject {
                    number,
                    is_endnote: false,
                    paragraphs: vec![Paragraph::from_text(format!("평문 각주 {number}"))],
                })),
            ));
        }
    }
    session.editor_mut().core_mut().invalidate_caches();
    session
}

fn body_texts(tree: &Value) -> Vec<String> {
    tree["layers"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|layer| layer["plane"] == "body")
        .flat_map(|layer| layer["ops"].as_array().cloned().unwrap_or_default())
        .filter(|op| op["op"] == "textRun")
        .filter_map(|op| op["text"].as_str().map(str::to_string))
        .collect()
}

fn all_layer_ops(tree: &Value) -> Vec<Value> {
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

fn separator_y(tree: &Value) -> Option<f64> {
    all_layer_ops(tree).into_iter().find_map(|op| {
        if op["op"] == "strokeLine" && (op["width"].as_f64().unwrap_or(0.0) - 0.75).abs() < 0.01 {
            op["y1"].as_f64()
        } else {
            None
        }
    })
}

fn chart_frame_pair(tree: &Value) -> Vec<(f64, f64, f64, f64)> {
    let mut out = Vec::new();
    for layer in tree["layers"].as_array().unwrap() {
        if layer["plane"] == "background" {
            continue;
        }
        let Some(ops) = layer["ops"].as_array() else {
            continue;
        };
        for pair in ops.windows(2) {
            let fill = &pair[0];
            let stroke = &pair[1];
            if fill["op"] == "fillRect"
                && fill["color"]["r"] == 255
                && fill["color"]["g"] == 255
                && fill["color"]["b"] == 255
                && stroke["op"] == "strokePath"
                && stroke["color"]["r"] == 134
                && (stroke["width"].as_f64().unwrap_or(0.0) - 1.0).abs() < 0.01
            {
                if let (Some(x), Some(y), Some(w), Some(h)) = (
                    fill["x"].as_f64(),
                    fill["y"].as_f64(),
                    fill["width"].as_f64(),
                    fill["height"].as_f64(),
                ) {
                    out.push((x, y, w, h));
                }
            }
        }
    }
    out
}

#[test]
fn footnote_objects_render_through_every_output_path() {
    let session = rich_note_session();

    // Screen layer tree carries the typeset note objects.
    let tree = session.get_page_layer_tree_augmented(0).unwrap();
    let screen_texts = body_texts(&tree);
    for expected in ["각주 본문 문단", "각주 차트", "각주 표 셀", "각주 글상자"]
    {
        assert!(
            screen_texts.iter().any(|text| text == expected),
            "screen tree missing {expected:?}: {screen_texts:?}"
        );
    }
    let raw_svg = session.editor().render_page_svg(0, false).unwrap();
    assert!(
        !raw_svg.contains("각주 차트"),
        "raw v1 output only draws plain note labels"
    );

    // renderPageSvg (screen + print profile).
    for profile in [None, Some("print")] {
        let svg = session.render_page_svg_output(0, false, profile).unwrap();
        for expected in [
            "각주 본문 문단",
            "각주 차트",
            "C1",
            "각주 표 셀",
            "각주 글상자",
        ] {
            assert!(
                svg.contains(expected),
                "renderPageSvg({profile:?}) missing {expected:?}"
            );
        }
        assert!(
            svg.contains("inl-img-") && svg.contains("<use"),
            "renderPageSvg({profile:?}) draws the note picture"
        );
        assert!(
            svg.contains("<path"),
            "renderPageSvg({profile:?}) draws note shape/equation paths"
        );
    }

    // getPrintPages / getPrintPagesRange.
    let pages: Value =
        serde_json::from_str(&session.get_print_pages_json_output().unwrap()).unwrap();
    let pages = pages.as_array().unwrap();
    assert_eq!(pages.len(), 1);
    assert!(pages[0]["svg"].as_str().unwrap().contains("각주 차트"));
    let range: Value =
        serde_json::from_str(&session.get_print_pages_range_json_output(0, 1).unwrap()).unwrap();
    assert_eq!(range["pageCount"], 1);
    assert_eq!(range["pages"][0]["widthMm"], 210.0);
    assert!(range["pages"][0]["svg"]
        .as_str()
        .unwrap()
        .contains("각주 차트"));

    // exportPdf: verify valid PDF 1.7 output carrying the embedded note picture and extra
    // footnote object streams beyond the raw v1 export without assuming host CJK fonts exist.
    let raw_pdf = session.editor().export_pdf(false);
    let pdf = session.export_pdf_output(false);
    assert!(pdf.starts_with(b"%PDF"), "exportPdf output is a PDF");
    assert!(
        pdf.windows(5).any(|w| w == b"%%EOF"),
        "exportPdf output has EOF trailer"
    );
    assert!(
        pdf.windows(b"/Subtype /Image".len())
            .any(|w| w == b"/Subtype /Image"),
        "exportPdf embeds the footnote picture XObject"
    );
    assert_ne!(
        pdf, raw_pdf,
        "augmented note export differs from raw v1 PDF"
    );
    assert!(
        pdf.len() > raw_pdf.len(),
        "augmented note export ({}) must carry more content than raw v1 PDF ({})",
        pdf.len(),
        raw_pdf.len()
    );

    // Paint IR v2 helpers (PNG / PDF / SVG used by previews and conversions).
    let hwp_bytes = session.export_hwp().unwrap();
    let svgs = render_hwp_to_svgs(&hwp_bytes, RenderProfile::Print).unwrap();
    assert_eq!(svgs.len(), session.editor().page_count());
    for expected in ["각주 본문 문단", "각주 차트", "각주 표 셀", "각주 글상자"]
    {
        assert!(svgs[0].contains(expected), "v2 SVG missing {expected:?}");
    }
    assert!(svgs[0].contains("inl-img-"));
    let pngs = render_hwp_to_pngs(&hwp_bytes, 72.0).unwrap();
    assert_eq!(pngs.len(), svgs.len());
    for png in &pngs {
        assert_eq!(&png[..8], b"\x89PNG\r\n\x1a\n");
    }
    let first_png = render_hwp_first_page_png(&hwp_bytes, 72.0, 16_777_216).unwrap();
    assert_eq!(&first_png[..8], b"\x89PNG\r\n\x1a\n");
    let v2_pdf = render_hwp_to_pdf_default(&hwp_bytes).unwrap();
    assert!(v2_pdf.starts_with(b"%PDF"));
    assert!(
        v2_pdf.windows(5).any(|w| w == b"%%EOF"),
        "v2 PDF output has EOF trailer"
    );
    assert!(
        v2_pdf
            .windows(b"/Type /Page".len())
            .any(|w| w == b"/Type /Page"),
        "v2 PDF contains a rendered page object"
    );
    assert_ne!(v2_pdf, raw_pdf, "v2 PDF differs from raw v1 PDF");
    assert!(
        v2_pdf.len() > raw_pdf.len(),
        "v2 PDF ({}) must carry more content than raw v1 PDF ({})",
        v2_pdf.len(),
        raw_pdf.len()
    );
    let paint = layout_hwp_bytes(&hwp_bytes, RenderProfile::Print).unwrap();
    assert_eq!(paint.pages.len(), 1);
}

#[test]
fn plain_text_notes_keep_existing_output_identical() {
    let session = plain_note_session();

    assert_eq!(
        session.render_page_svg_output(0, false, None).unwrap(),
        session.editor().render_page_svg(0, false).unwrap()
    );
    assert_eq!(
        session
            .render_page_svg_output(0, false, Some("print"))
            .unwrap(),
        session
            .editor()
            .render_page_svg_with_profile(0, "print")
            .unwrap()
    );
    assert_eq!(
        session.get_print_pages_json_output().unwrap(),
        session.editor().get_print_pages_json().unwrap()
    );
    assert_eq!(
        session.get_print_pages_range_json_output(0, 1).unwrap(),
        session.editor().get_print_pages_range_json(0, 1).unwrap()
    );
    assert_eq!(
        session.export_pdf_output(false),
        session.editor().export_pdf(false)
    );

    // The v2 Paint IR path also stays on the original layout when notes are plain text.
    let bytes = session.export_hwp().unwrap();
    let paint = layout_hwp_bytes(&bytes, RenderProfile::Print).unwrap();
    let doc = consorsoffice_formats::hwp_engine::parse_bytes(&bytes).unwrap();
    let expected = consorsoffice_formats::hwp_engine::layout_document_to_paint_document(
        &doc,
        RenderProfile::Print,
    );
    assert_eq!(
        serde_json::to_value(&paint).unwrap(),
        serde_json::to_value(&expected).unwrap()
    );
}

#[test]
fn tall_footnote_block_splits_across_pages_without_overlap_or_loss() {
    let mut session = HwpEditorSession::create_blank(None);
    {
        let doc = session.editor_mut().core_mut().document_mut();
        doc.doc_info.bin_data.push(bin_png());
        let section = &mut doc.sections[0];
        let mut paragraphs: Vec<Paragraph> = (0..70)
            .map(|i| Paragraph::from_text(format!("본문 문단 {i} 내용을 채우는 줄입니다.")))
            .collect();
        let mut note_paragraphs: Vec<Paragraph> = (0..120)
            .map(|i| Paragraph::from_text(format!("긴 각주 문장 번호 {i} 입니다.")))
            .collect();
        note_paragraphs.push(chart_paragraph("각주 끝 차트", 70.0, 40.0));
        let mut anchor = Paragraph::from_text(
            (0..40)
                .map(|_| "각주가 달린 문단입니다. ")
                .collect::<String>(),
        );
        anchor.runs.push(Run::control(
            0,
            InlineControl::Footnote(Box::new(FootnoteObject {
                number: 1,
                is_endnote: false,
                paragraphs: note_paragraphs,
            })),
        ));
        paragraphs.push(anchor);
        section.paragraphs = paragraphs;
    }
    session.editor_mut().core_mut().invalidate_caches();
    let inner_pages = session.editor().page_count();
    let display_pages = session.display_page_count();
    assert!(
        display_pages > inner_pages,
        "overflow block appends continuation pages: inner {inner_pages}, display {display_pages}"
    );

    let pd = &session.editor().document().sections[0].page_def;
    let content_y0 = pd.content_top().to_px();
    let content_y1 = pd.content_bottom().to_px();
    // The raw v1 page tree reproduces the legacy overlap the planner must remove.
    let mut legacy_overlap_pages = 0usize;
    for page in 0..inner_pages {
        let raw_raw = session.editor().get_page_layer_tree_json(page).unwrap();
        let raw_tree: Value = serde_json::from_str(&raw_raw).unwrap();
        if let Some(legacy_sep) = separator_y(&raw_tree) {
            if debug_bottom(&raw_tree) > legacy_sep {
                legacy_overlap_pages += 1;
            }
        }
    }
    assert!(
        legacy_overlap_pages >= 1,
        "fixture must reproduce the legacy body overlap"
    );
    let mut seen_numbers = HashSet::new();
    let mut chart_pages = Vec::new();
    for page in 0..display_pages {
        let tree = session.get_page_layer_tree_augmented(page).unwrap();
        let texts = body_texts(&tree);
        for text in &texts {
            if let Some(rest) = text.strip_prefix("긴 각주 문장 번호 ") {
                if let Some(number) = rest.split_whitespace().next() {
                    assert!(
                        seen_numbers.insert(number.to_string()),
                        "note paragraph {number} rendered twice"
                    );
                }
            }
        }
        // Note content never overlaps the body flow that shares the page.
        if page < inner_pages {
            let body_bottom = debug_bottom(&tree);
            if let Some(sep) = separator_y(&tree) {
                assert!(
                    sep + 0.01 >= body_bottom,
                    "page {page}: note area top {sep} overlaps body bottom {body_bottom}"
                );
            } else {
                // A page whose whole note area had to move away keeps no note text.
                assert!(
                    !texts
                        .iter()
                        .any(|text| text.starts_with("긴 각주 문장 번호 ")),
                    "page {page}: note content kept without a note area"
                );
            }
        }
        // Every op emitted on an appended page stays inside the content band.
        if page >= inner_pages {
            let sep = separator_y(&tree).expect("continuation separator");
            assert!(sep >= content_y0 - 0.01 && sep <= content_y1 + 0.01);
            for op in all_layer_ops(&tree) {
                if op["op"] == "textRun" {
                    let y = op["y"].as_f64().unwrap();
                    assert!(
                        y >= content_y0 - 0.01 && y <= content_y1 + 0.01,
                        "continuation text at {y} leaves content band [{content_y0}, {content_y1}]"
                    );
                }
            }
        }
        if texts.iter().any(|text| text == "각주 끝 차트") {
            let frames = chart_frame_pair(&tree);
            let items = session.get_page_control_layout(page).unwrap();
            let chart_items: Vec<_> = items.iter().filter(|item| item.kind == "ole").collect();
            assert_eq!(chart_items.len(), 1, "chart control on page {page}");
            let item = chart_items[0];
            let frame = frames[0];
            assert!((item.w - frame.2).abs() < 0.05 && (item.h - frame.3).abs() < 0.05);
            let note_ref = item
                .note_ref
                .as_ref()
                .expect("note ref on continuation page");
            assert_eq!(note_ref.kind, "footnote");
            assert_eq!(note_ref.note_para_idx, 120);
            chart_pages.push(page);
        }
    }
    assert_eq!(
        seen_numbers.len(),
        120,
        "every note paragraph renders exactly once across pages"
    );
    assert_eq!(chart_pages.len(), 1);
}

#[test]
fn overflow_pages_are_exposed_through_snapshot_tree_and_control_layout() {
    let mut session = HwpEditorSession::create_blank(None);
    {
        let doc = session.editor_mut().core_mut().document_mut();
        let body = &mut doc.sections[0].paragraphs[0];
        body.runs.push(Run::text(0, "본문 "));
        let mut note_paragraphs: Vec<Paragraph> = (0..120)
            .map(|i| Paragraph::from_text(format!("긴 각주 문장 번호 {i} 입니다.")))
            .collect();
        note_paragraphs.push(chart_paragraph("각주 끝 차트", 70.0, 40.0));
        body.runs.push(Run::control(
            0,
            InlineControl::Footnote(Box::new(FootnoteObject {
                number: 1,
                is_endnote: false,
                paragraphs: note_paragraphs,
            })),
        ));
    }
    session.editor_mut().core_mut().invalidate_caches();
    let inner = session.editor().page_count();
    let display = session.display_page_count();
    assert!(display > inner);

    let snapshot = session.build_snapshot(16).unwrap();
    assert_eq!(snapshot.page_count, display);
    assert_eq!(snapshot.page_infos.len(), display);
    for page in inner..display {
        assert!(snapshot.initial_layer_trees.contains_key(&page));
        let tree = &snapshot.initial_layer_trees[&page];
        assert_eq!(tree["pageIndex"], page);
        assert!((tree["widthPx"].as_f64().unwrap() - 793.71).abs() < 0.5);
        assert!(snapshot.initial_control_layouts.contains_key(&page));
    }
    let last = session.get_page_layer_tree_augmented(display - 1).unwrap();
    assert!(body_texts(&last).iter().any(|text| text == "각주 끝 차트"));
    let controls = session.get_page_control_layout(display - 1).unwrap();
    assert!(controls
        .iter()
        .any(|item| item.kind == "ole" && item.note_ref.is_some()));
    assert!(session.get_page_layer_tree_augmented(display).is_err());

    // Delta responses report the display page count and include appended pages.
    let delta = session.build_edit_turn_delta(None, 4, None, true);
    assert_eq!(delta.page_count, display);
    assert!(delta.dirty_pages.contains(&(display - 1)));
    assert!(delta
        .dirty_layer_trees
        .as_ref()
        .is_some_and(|trees| !trees.is_empty()));
    // The rendered SVG path also serves appended pages.
    let svg = session
        .render_page_svg_output(display - 1, false, Some("print"))
        .unwrap();
    assert!(svg.contains("각주 끝 차트"));
    let pages: Value =
        serde_json::from_str(&session.get_print_pages_json_output().unwrap()).unwrap();
    assert_eq!(pages.as_array().unwrap().len(), display);
}

#[test]
fn endnote_overflow_beyond_reserved_pages_keeps_all_content() {
    let mut session = HwpEditorSession::create_blank(None);
    {
        let doc = session.editor_mut().core_mut().document_mut();
        let body = &mut doc.sections[0].paragraphs[0];
        body.runs.push(Run::text(0, "본문입니다. "));
        for number in 1..=90u16 {
            let paragraphs = if number == 2 {
                let mut list: Vec<Paragraph> = (0..80)
                    .map(|i| Paragraph::from_text(format!("미주 {number} 긴 줄 {i}")))
                    .collect();
                list.push(chart_paragraph("미주 긴 차트", 70.0, 40.0));
                list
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
    let inner = session.editor().page_count();
    let display = session.display_page_count();
    assert!(
        display > inner,
        "endnote overflow appends pages: inner {inner}, display {display}"
    );

    let mut seen_labels = HashSet::new();
    let mut seen_long = HashSet::new();
    let mut chart_pages = 0usize;
    for page in 0..display {
        let tree = session.get_page_layer_tree_augmented(page).unwrap();
        let texts = body_texts(&tree);
        for text in &texts {
            if let Some(rest) = text.split("미주 ").nth(1) {
                if let Some((number, _)) = rest.split_once(" 내용") {
                    assert!(
                        seen_labels.insert(number.to_string()),
                        "duplicate endnote label {text}"
                    );
                }
            }
            if let Some(rest) = text.strip_prefix("미주 2 긴 줄 ") {
                if let Some(number) = rest.split_whitespace().next() {
                    assert!(
                        seen_long.insert(number.to_string()),
                        "duplicate long line {number}"
                    );
                }
            }
        }
        if texts.iter().any(|text| text == "미주 긴 차트") {
            chart_pages += 1;
            let items = session.get_page_control_layout(page).unwrap();
            assert!(items.iter().any(|item| item.kind == "ole"
                && item
                    .note_ref
                    .as_ref()
                    .is_some_and(|nr| nr.kind == "endnote")));
        }
    }
    assert_eq!(seen_labels.len(), 89, "every endnote label renders once");
    assert_eq!(seen_long.len(), 80, "every continuation line renders once");
    assert_eq!(chart_pages, 1, "the endnote chart renders on one page");
}

#[test]
fn header_and_footer_footnotes_typeset_on_first_matching_page() {
    let mut session = HwpEditorSession::create_blank(None);
    {
        let doc = session.editor_mut().core_mut().document_mut();
        let section = &mut doc.sections[0];
        section.headers.push(HeaderFooter {
            is_footer: false,
            target: ApplyPageTarget::Both,
            paragraphs: vec![{
                let mut p = Paragraph::from_text("머리말 ");
                p.runs.push(Run::control(
                    0,
                    InlineControl::Footnote(Box::new(FootnoteObject {
                        number: 7,
                        is_endnote: false,
                        paragraphs: vec![
                            Paragraph::from_text("머리말 각주 본문"),
                            chart_paragraph("머리말 각주 차트", 55.0, 30.0),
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
                let mut p = Paragraph::from_text("꼬리말 ");
                p.runs.push(Run::control(
                    0,
                    InlineControl::Footnote(Box::new(FootnoteObject {
                        number: 8,
                        is_endnote: false,
                        paragraphs: vec![Paragraph::from_text("꼬리말 각주 본문")],
                    })),
                ));
                p
            }],
        });
        section.paragraphs[0].runs.push(Run::text(0, "본문"));
        for i in 0..5 {
            section
                .paragraphs
                .push(Paragraph::from_text(format!("채우는 문단 {i}")));
        }
    }
    session.editor_mut().core_mut().invalidate_caches();
    let display = session.display_page_count();
    assert!(display >= 1);
    let mut header_pages = Vec::new();
    let mut footer_pages = Vec::new();
    for page in 0..display {
        let tree = session.get_page_layer_tree_augmented(page).unwrap();
        let texts = body_texts(&tree);
        if texts.iter().any(|text| text == "머리말 각주 본문") {
            header_pages.push(page);
            assert!(texts.iter().any(|text| text == "머리말 각주 차트"));
            let items = session.get_page_control_layout(page).unwrap();
            let chart_item = items
                .iter()
                .find(|item| {
                    item.kind == "ole"
                        && item
                            .note_ref
                            .as_ref()
                            .is_some_and(|nr| nr.kind == "footnote" && nr.control_idx == 0)
                })
                .expect("header note chart control");
            let note_ref = chart_item.note_ref.as_ref().unwrap();
            assert_eq!(note_ref.note_para_idx, 1);
            assert_eq!(note_ref.para_idx, u32::MAX as usize);
        }
        if texts.iter().any(|text| text == "꼬리말 각주 본문") {
            footer_pages.push(page);
        }
    }
    assert_eq!(
        header_pages.len(),
        1,
        "header footnote typeset once on its first matching page: {header_pages:?}"
    );
    assert_eq!(
        footer_pages.len(),
        1,
        "footer footnote typeset once on its first matching page: {footer_pages:?}"
    );
    assert_eq!(header_pages[0], 0);
    assert_eq!(footer_pages[0], 0);
}
