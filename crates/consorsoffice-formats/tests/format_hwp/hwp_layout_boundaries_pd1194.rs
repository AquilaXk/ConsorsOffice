//! PD-1194: equation boxes above 36pt, auto-height text boxes, and page-split paragraph
//! equations on the page-control-layout path.

use consorsoffice_formats::hwp_engine::model::{
    EquationObject, InlineControl, Paragraph, Run, TextBoxObject, TextWrapMode,
};
use consorsoffice_formats::hwp_engine::HwpUnit;
use consorsoffice_formats::hwp_engine::{HwpControlLayoutItem, HwpEditorSession};
use serde_json::Value;

fn layout_items(session: &HwpEditorSession, page: usize) -> Vec<HwpControlLayoutItem> {
    session
        .get_page_control_layout(page)
        .expect("page control layout")
}

fn math_glyphs(session: &HwpEditorSession, page: usize) -> Vec<(f64, f64, f64)> {
    let tree: Value =
        serde_json::from_str(&session.editor().get_page_layer_tree_json(page).unwrap()).unwrap();
    let mut out = Vec::new();
    for layer in tree["layers"].as_array().unwrap() {
        for op in layer["ops"].as_array().unwrap() {
            if op["op"] == "textRun"
                && op["font_family"]
                    .as_str()
                    .unwrap_or("")
                    .contains("Latin Modern Math")
            {
                out.push((
                    op["x"].as_f64().unwrap(),
                    op["y"].as_f64().unwrap(),
                    op["width_px"].as_f64().unwrap(),
                ));
            }
        }
    }
    out
}

fn stroke_rects(session: &HwpEditorSession, page: usize) -> Vec<(f64, f64, f64, f64)> {
    let tree: Value =
        serde_json::from_str(&session.editor().get_page_layer_tree_json(page).unwrap()).unwrap();
    let mut out = Vec::new();
    for layer in tree["layers"].as_array().unwrap() {
        for op in layer["ops"].as_array().unwrap() {
            if op["op"] != "strokePath" {
                continue;
            }
            let (mut min_x, mut min_y) = (f64::INFINITY, f64::INFINITY);
            let (mut max_x, mut max_y) = (f64::NEG_INFINITY, f64::NEG_INFINITY);
            for cmd in op["cmds"].as_array().unwrap() {
                if let (Some(x), Some(y)) = (cmd["x"].as_f64(), cmd["y"].as_f64()) {
                    min_x = min_x.min(x);
                    min_y = min_y.min(y);
                    max_x = max_x.max(x);
                    max_y = max_y.max(y);
                }
            }
            if min_x.is_finite() && max_x > min_x && max_y > min_y {
                out.push((min_x, min_y, max_x - min_x, max_y - min_y));
            }
        }
    }
    out
}

#[test]
fn equations_above_36pt_match_v1_glyph_width_instead_of_clamping_at_48px() {
    for pt in [36.0f64, 48.0, 72.0, 96.0] {
        let mut session = HwpEditorSession::create_blank(None);
        {
            let doc = session.editor_mut().core_mut().document_mut();
            let mut equation = EquationObject::new("x^2 + y^2");
            equation.base_size = HwpUnit::from_pt(pt);
            equation.treat_as_char = true;
            doc.sections[0].paragraphs[0].runs =
                vec![Run::control(0, InlineControl::Equation(equation))];
        }
        session.editor_mut().core_mut().invalidate_caches();
        let items = layout_items(&session, 0);
        let equation = items
            .iter()
            .find(|item| item.kind == "equation")
            .expect("equation item");
        let glyphs = math_glyphs(&session, 0);
        assert!(!glyphs.is_empty(), "pt={pt}: rendered math glyphs");
        let min_x = glyphs.iter().map(|g| g.0).fold(f64::INFINITY, f64::min);
        let max_x = glyphs
            .iter()
            .map(|g| g.0 + g.2)
            .fold(f64::NEG_INFINITY, f64::max);
        assert!(
            (equation.x - min_x).abs() < 0.5,
            "pt={pt}: equation x {} vs glyph start {min_x}",
            equation.x
        );
        assert!(
            ((equation.x + equation.w) - max_x).abs() < 0.6,
            "pt={pt}: equation width {} ends {} vs glyph end {max_x}",
            equation.w,
            equation.x + equation.w
        );
        if pt > 36.0 {
            let clamped_preview_w = 49.54 - 4.0;
            assert!(
                equation.w > clamped_preview_w * 1.2,
                "pt={pt}: box width {} must exceed the 48px-clamped preview width",
                equation.w
            );
        }
        let max_baseline = glyphs.iter().map(|g| g.1).fold(f64::NEG_INFINITY, f64::max);
        let min_baseline = glyphs.iter().map(|g| g.1).fold(f64::INFINITY, f64::min);
        assert!(
            equation.y <= min_baseline && max_baseline <= equation.y + equation.h + 0.5,
            "pt={pt}: box y={} h={} covers baselines {min_baseline}..{max_baseline}",
            equation.y,
            equation.h
        );
    }
}

fn textbox_session(border_fill_id: u16, repeats: usize) -> HwpEditorSession {
    let mut session = HwpEditorSession::create_blank(None);
    {
        let doc = session.editor_mut().core_mut().document_mut();
        let text = "가나다라마바사아자차카타파하 ".repeat(repeats);
        let text_box = TextBoxObject {
            width: HwpUnit::from_mm(50.0),
            height: HwpUnit::ZERO,
            border_fill_id,
            treat_as_char: false,
            wrap_mode: TextWrapMode::TopAndBottom,
            paragraphs: vec![Paragraph::from_text(&text)],
        };
        doc.sections[0].paragraphs[0].runs = vec![
            Run::text(0, "before "),
            Run::control(0, InlineControl::TextBox(Box::new(text_box))),
        ];
    }
    session.editor_mut().core_mut().invalidate_caches();
    session
}

#[test]
fn auto_height_textbox_uses_rendered_border_and_source_estimate() {
    let bordered = textbox_session(1, 12);
    let items = layout_items(&bordered, 0);
    let textbox = items
        .iter()
        .find(|item| item.kind == "shape")
        .expect("text box item");
    let rect = stroke_rects(&bordered, 0)
        .into_iter()
        .find(|(x, _, w, _)| (*x - textbox.x).abs() < 0.6 && (*w - textbox.w).abs() < 0.6)
        .expect("rendered text box border");
    assert!(
        textbox.h > 200.0,
        "12-line text box is taller than the old heuristic: {}",
        textbox.h
    );
    assert!(
        (textbox.h - rect.3).abs() <= 0.05,
        "bordered auto height {} matches rendered border {}",
        textbox.h,
        rect.3
    );
    assert!(
        (textbox.y - rect.1).abs() <= 0.05,
        "bordered auto y {} matches rendered border y {}",
        textbox.y,
        rect.1
    );

    // Borderless boxes have no stroke path to read back; the source-based layout estimate
    // mirrors v1's pad/line-height formula and stays close to the bordered ground truth.
    let borderless = textbox_session(0, 12);
    let borderless_item = layout_items(&borderless, 0)
        .into_iter()
        .find(|item| item.kind == "shape")
        .expect("borderless text box item");
    assert!(
        (borderless_item.h - textbox.h).abs() <= 26.0,
        "borderless estimate {} within one line of bordered {}",
        borderless_item.h,
        textbox.h
    );
    assert!(borderless_item.h >= 28.0);

    let single = textbox_session(0, 1);
    let single_item = layout_items(&single, 0)
        .into_iter()
        .find(|item| item.kind == "shape")
        .expect("single-line text box item");
    assert!(
        single_item.h < borderless_item.h,
        "more text grows the auto height ({} < {})",
        single_item.h,
        borderless_item.h
    );
    assert!(single_item.h >= 28.0);
}

fn split_paragraph(eq_at_end: bool, treat_as_char: bool, script: &str) -> HwpEditorSession {
    let mut session = HwpEditorSession::create_blank(None);
    {
        let doc = session.editor_mut().core_mut().document_mut();
        let mut equation = EquationObject::new(script);
        equation.base_size = HwpUnit::from_pt(12.0);
        equation.treat_as_char = treat_as_char;
        let mut runs = Vec::new();
        if !eq_at_end {
            runs.push(Run::control(0, InlineControl::Equation(equation.clone())));
        }
        for i in 0..220 {
            runs.push(Run::text(0, format!("문단 분할 시험 문장 {i} 입니다. ")));
        }
        if eq_at_end {
            runs.push(Run::control(0, InlineControl::Equation(equation)));
        }
        doc.sections[0].paragraphs[0].runs = runs;
    }
    session.editor_mut().core_mut().invalidate_caches();
    session
}

#[test]
fn split_paragraph_equations_emit_once_on_the_fragment_that_rendered_them() {
    // Inline equation at the end of a paragraph that splits onto a second page.
    let inline = split_paragraph(true, true, "x^2 + y^2");
    let pages = inline.editor().page_count();
    assert!(pages >= 2, "fixture paragraph must split across pages");
    let mut inline_items = Vec::new();
    let mut inline_glyph_pages = Vec::new();
    for page in 0..pages {
        for item in layout_items(&inline, page) {
            if item.kind == "equation" {
                inline_items.push((page, item));
            }
        }
        if !math_glyphs(&inline, page).is_empty() {
            inline_glyph_pages.push(page);
        }
    }
    assert_eq!(inline_items.len(), 1, "inline equation is not duplicated");
    assert_eq!(inline_glyph_pages, vec![inline_items[0].0]);

    // Block equation at the end: before PD-1194 this emitted a duplicate box on every page
    // fragment at the fragment bottom. It now follows the page that drew its glyphs.
    let block = split_paragraph(true, false, "x^2 + y^2");
    let block_pages = block.editor().page_count();
    let mut block_items = Vec::new();
    let mut block_glyph_pages = Vec::new();
    for page in 0..block_pages {
        for item in layout_items(&block, page) {
            if item.kind == "equation" {
                block_items.push((page, item));
            }
        }
        if !math_glyphs(&block, page).is_empty() {
            block_glyph_pages.push(page);
        }
    }
    assert_eq!(
        block_items.len(),
        1,
        "block equation emits on one page only"
    );
    assert_eq!(block_glyph_pages, vec![block_items[0].0]);
    let (_, item) = &block_items[0];
    let glyphs = math_glyphs(&block, block_items[0].0);
    let min_baseline = glyphs.iter().map(|g| g.1).fold(f64::INFINITY, f64::min);
    let max_baseline = glyphs.iter().map(|g| g.1).fold(f64::NEG_INFINITY, f64::max);
    assert!(
        item.y <= min_baseline && max_baseline <= item.y + item.h + 0.5,
        "block equation box y={} h={} covers rendered baselines {min_baseline}..{max_baseline}",
        item.y,
        item.h
    );

    // Empty inline equation has no glyphs; its caret page decides the single fragment.
    let empty = split_paragraph(true, true, "");
    let empty_pages = empty.editor().page_count();
    let mut empty_items = Vec::new();
    for page in 0..empty_pages {
        for item in layout_items(&empty, page) {
            if item.kind == "equation" {
                empty_items.push((page, item));
            }
        }
    }
    assert_eq!(
        empty_items.len(),
        1,
        "empty inline equation is not duplicated"
    );
}
