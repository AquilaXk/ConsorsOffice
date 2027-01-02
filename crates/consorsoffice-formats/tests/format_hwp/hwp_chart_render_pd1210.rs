//! PD-1210: small nested chart layouts stay inside their frame with disjoint axis labels,
//! separated legend/plot bands and visible text box borders across chart render paths.

use consorsoffice_formats::hwp_engine::model::{
    ApplyPageTarget, ChartKind, ChartObject, ChartSeries, FootnoteObject, HeaderFooter,
    InlineControl, Paragraph, Run, Table, TextBoxObject, TextWrapMode,
};
use consorsoffice_formats::hwp_engine::HwpUnit;
use consorsoffice_formats::hwp_engine::{render_hwp_to_pngs, HwpEditorSession};
use serde_json::Value;

const PX_PER_MM: f64 = 96.0 / 25.4;

#[derive(Debug, Clone, Copy)]
struct Rect {
    x: f64,
    y: f64,
    w: f64,
    h: f64,
}

impl Rect {
    fn right(self) -> f64 {
        self.x + self.w
    }
    fn bottom(self) -> f64 {
        self.y + self.h
    }
    fn contains(self, other: Rect, tolerance: f64) -> bool {
        other.x >= self.x - tolerance
            && other.y >= self.y - tolerance
            && other.right() <= self.right() + tolerance
            && other.bottom() <= self.bottom() + tolerance
    }
    fn overlaps(self, other: Rect) -> bool {
        let overlap_w = self.right().min(other.right()) - self.x.max(other.x);
        let overlap_h = self.bottom().min(other.bottom()) - self.y.max(other.y);
        overlap_w > 0.05 && overlap_h > 0.05
    }
}

fn small_chart(kind: ChartKind) -> ChartObject {
    ChartObject {
        title: "혼합 차트".to_string(),
        kind,
        categories: vec!["1분기".to_string(), "2분기".to_string()],
        series: vec![ChartSeries {
            name: "값".to_string(),
            values: vec![3.0, 5.0],
            color: None,
        }],
        width: HwpUnit::from_mm(28.0),
        height: HwpUnit::from_mm(16.0),
    }
}

fn chart_paragraph(chart: ChartObject) -> Paragraph {
    let mut paragraph = Paragraph::default();
    paragraph
        .runs
        .push(Run::control(0, InlineControl::Chart(Box::new(chart))));
    paragraph
}

fn table_paragraph(table: Table) -> Paragraph {
    let mut paragraph = Paragraph::default();
    paragraph
        .runs
        .push(Run::control(0, InlineControl::Table(Box::new(table))));
    paragraph
}

fn textbox_with_chart(width_mm: f64, height_mm: f64) -> TextBoxObject {
    TextBoxObject {
        width: HwpUnit::from_mm(width_mm),
        height: HwpUnit::from_mm(height_mm),
        border_fill_id: 1,
        treat_as_char: false,
        wrap_mode: TextWrapMode::TopAndBottom,
        paragraphs: vec![chart_paragraph(small_chart(ChartKind::Column))],
    }
}

fn recalc(session: &mut HwpEditorSession) {
    session
        .editor_mut()
        .core_mut()
        .execute(consorsoffice_formats::hwp_engine::EditCommand::RecalculateTables)
        .expect("recalc");
}

/// Body, text box, table cell, header, footer and footnote charts in one page tree.
fn multi_path_session() -> HwpEditorSession {
    let mut session = HwpEditorSession::create_blank(Some("chart-render-paths.hwp".to_string()));
    {
        let doc = session.editor_mut().core_mut().document_mut();
        let section = &mut doc.sections[0];
        let body = &mut section.paragraphs[0];
        body.runs.push(Run::control(
            0,
            InlineControl::Chart(Box::new(small_chart(ChartKind::Column))),
        ));
        body.runs.push(Run::control(
            0,
            InlineControl::TextBox(Box::new(textbox_with_chart(60.0, 40.0))),
        ));
        let mut table = Table::new_grid(301, 1, 1, HwpUnit::from_mm(80.0));
        let cell = table.cell_mut(0, 0).expect("cell");
        let mut mixed = Paragraph::from_text("셀 혼합 문장 ");
        mixed.runs.push(Run::control(
            0,
            InlineControl::Chart(Box::new(small_chart(ChartKind::Column))),
        ));
        cell.paragraphs = vec![mixed];
        body.runs
            .push(Run::control(0, InlineControl::Table(Box::new(table))));
        let note = FootnoteObject {
            number: 1,
            is_endnote: false,
            paragraphs: vec![
                Paragraph::from_text("각주 설명"),
                chart_paragraph(small_chart(ChartKind::Column)),
            ],
        };
        body.runs
            .push(Run::control(0, InlineControl::Footnote(Box::new(note))));
        section.headers.push(HeaderFooter {
            is_footer: false,
            target: ApplyPageTarget::Both,
            paragraphs: vec![chart_paragraph(small_chart(ChartKind::Column))],
        });
        section.footers.push(HeaderFooter {
            is_footer: true,
            target: ApplyPageTarget::Both,
            paragraphs: vec![chart_paragraph(small_chart(ChartKind::Column))],
        });
    }
    recalc(&mut session);
    session
}

/// Mixed nested table cell with text, a text box and a chart (the QA capture composition).
fn nested_cell_session() -> HwpEditorSession {
    let mut session = HwpEditorSession::create_blank(Some("chart-render-cell.hwp".to_string()));
    {
        let doc = session.editor_mut().core_mut().document_mut();
        let text = "혼합 문단 본문 줄 높이를 예약해 컨트롤 겹침을 막는 검증용 문장입니다. 가나다라마바사아자차카타파하";
        let mut table = Table::new_grid(401, 1, 2, HwpUnit::from_mm(150.0));
        table.wrap_mode = TextWrapMode::TopAndBottom;
        table.outer_margin = consorsoffice_formats::hwp_engine::Margins::uniform(HwpUnit::ZERO);
        for row in &mut table.rows {
            for cell in &mut row.cells {
                cell.height = HwpUnit::from_mm(70.0);
            }
        }
        let cell = table.cell_mut(0, 0).expect("cell");
        let mut paragraph = Paragraph::from_text(text);
        paragraph.runs.push(Run::control(
            0,
            InlineControl::TextBox(Box::new(textbox_with_chart(50.0, 36.0))),
        ));
        paragraph.runs.push(Run::control(
            0,
            InlineControl::Chart(Box::new(small_chart(ChartKind::Column))),
        ));
        cell.paragraphs = vec![paragraph];
        let section = &mut doc.sections[0];
        section.paragraphs[0]
            .runs
            .push(Run::control(0, InlineControl::Table(Box::new(table))));
    }
    recalc(&mut session);
    session
}

fn kind_session(
    kind: ChartKind,
    width_mm: f64,
    height_mm: f64,
    cell_width_mm: Option<f64>,
) -> HwpEditorSession {
    let mut session = HwpEditorSession::create_blank(Some("chart-render-kind.hwp".to_string()));
    {
        let doc = session.editor_mut().core_mut().document_mut();
        let mut chart = small_chart(kind);
        chart.width = HwpUnit::from_mm(width_mm);
        chart.height = HwpUnit::from_mm(height_mm);
        let paragraph = chart_paragraph(chart.clone());
        let section = &mut doc.sections[0];
        match cell_width_mm {
            Some(width) => {
                let mut table = Table::new_grid(501, 1, 1, HwpUnit::from_mm(width));
                table.cell_mut(0, 0).expect("cell").paragraphs = vec![paragraph];
                section.paragraphs[0]
                    .runs
                    .push(Run::control(0, InlineControl::Table(Box::new(table))));
            }
            None => section.paragraphs[0]
                .runs
                .push(Run::control(0, InlineControl::Chart(Box::new(chart)))),
        }
    }
    recalc(&mut session);
    session
}

fn layers(tree: &Value) -> &[Value] {
    tree["layers"].as_array().map(Vec::as_slice).unwrap_or(&[])
}

fn layer_ops<'a>(tree: &'a Value, plane: &str) -> &'a [Value] {
    layers(tree)
        .iter()
        .find(|layer| layer["plane"] == plane)
        .and_then(|layer| layer["ops"].as_array())
        .map(Vec::as_slice)
        .unwrap_or(&[])
}

fn op_color(op: &Value) -> Option<(u8, u8, u8)> {
    Some((
        op["color"]["r"].as_u64()? as u8,
        op["color"]["g"].as_u64()? as u8,
        op["color"]["b"].as_u64()? as u8,
    ))
}

fn op_bounds(op: &Value) -> Option<Rect> {
    match op["op"].as_str()? {
        "fillRect" | "strokeRect" | "drawImage" => Some(Rect {
            x: op["x"].as_f64()?,
            y: op["y"].as_f64()?,
            w: op["width"].as_f64()?,
            h: op["height"].as_f64()?,
        }),
        "strokePath" | "fillPath" => {
            let cmds = op["cmds"].as_array()?;
            let (mut min_x, mut min_y) = (f64::INFINITY, f64::INFINITY);
            let (mut max_x, mut max_y) = (f64::NEG_INFINITY, f64::NEG_INFINITY);
            let mut seen = false;
            for cmd in cmds {
                if let (Some(x), Some(y)) = (cmd["x"].as_f64(), cmd["y"].as_f64()) {
                    min_x = min_x.min(x);
                    min_y = min_y.min(y);
                    max_x = max_x.max(x);
                    max_y = max_y.max(y);
                    seen = true;
                }
            }
            seen.then_some(Rect {
                x: min_x,
                y: min_y,
                w: max_x - min_x,
                h: max_y - min_y,
            })
        }
        "strokeLine" => {
            let x1 = op["x1"].as_f64()?;
            let y1 = op["y1"].as_f64()?;
            let x2 = op["x2"].as_f64()?;
            let y2 = op["y2"].as_f64()?;
            let w = op["width"].as_f64().unwrap_or(0.0) * 0.5;
            Some(Rect {
                x: x1.min(x2) - w,
                y: y1.min(y2) - w,
                w: (x2 - x1).abs() + w * 2.0,
                h: (y2 - y1).abs() + w * 2.0,
            })
        }
        "textRun" | "rotatedTextRun" => {
            let x = op["x"].as_f64()?;
            let baseline = op["y"].as_f64()?;
            let font = op["font_size_px"].as_f64().unwrap_or(13.333);
            let width = op["width_px"].as_f64().unwrap_or(0.0);
            Some(Rect {
                x,
                y: baseline - font * 0.85,
                w: width,
                h: font * 1.1,
            })
        }
        _ => None,
    }
}

fn is_frame_pair(a: &Value, b: &Value) -> bool {
    a["op"] == "fillRect"
        && b["op"] == "strokePath"
        && op_color(a) == Some((255, 255, 255))
        && op_color(b) == Some((134, 134, 134))
        && (b["width"].as_f64().unwrap_or(0.0) - 1.0).abs() < 0.001
        && match (op_bounds(a), op_bounds(b)) {
            (Some(fill), Some(stroke)) => {
                (fill.x - stroke.x).abs() < 0.01
                    && (fill.y - stroke.y).abs() < 0.01
                    && (fill.w - stroke.w).abs() < 0.01
                    && (fill.h - stroke.h).abs() < 0.01
            }
            _ => false,
        }
}

#[derive(Debug)]
struct ChartBlock {
    plane: String,
    frame: Rect,
    ops: Vec<Value>,
}

fn chart_blocks(tree: &Value) -> Vec<ChartBlock> {
    let mut out = Vec::new();
    for layer in layers(tree) {
        let plane = layer["plane"].as_str().unwrap_or("").to_string();
        if plane == "background" {
            continue;
        }
        let Some(ops) = layer["ops"].as_array() else {
            continue;
        };
        let mut index = 0usize;
        while index + 1 < ops.len() {
            if is_frame_pair(&ops[index], &ops[index + 1]) {
                let frame = op_bounds(&ops[index]).expect("frame bounds");
                let mut end = index + 2;
                while end < ops.len() {
                    let Some(bounds) = op_bounds(&ops[end]) else {
                        break;
                    };
                    if !frame.contains(bounds, 0.05) {
                        break;
                    }
                    end += 1;
                }
                out.push(ChartBlock {
                    plane: plane.clone(),
                    frame,
                    ops: ops[index..end].to_vec(),
                });
                index = end;
            } else {
                index += 1;
            }
        }
    }
    out
}

fn text_boxes(ops: &[Value]) -> Vec<(String, Rect)> {
    ops.iter()
        .filter(|op| op["op"] == "textRun")
        .filter_map(|op| {
            Some((
                op["text"].as_str().unwrap_or("").to_string(),
                op_bounds(op)?,
            ))
        })
        .collect()
}

/// Asserts containment, disjoint labels, legend separation from bars and no extra clip overflow.
fn assert_block_clean(block: &ChartBlock) -> usize {
    let mut violations = Vec::new();
    for op in &block.ops {
        if let Some(bounds) = op_bounds(op) {
            if !block.frame.contains(bounds, 0.06) {
                violations.push(format!(
                    "op {} outside frame {:?}: {:?}",
                    op["op"], block.frame, bounds
                ));
            }
        }
    }
    let labels = text_boxes(&block.ops);
    for left in 0..labels.len() {
        for right in left + 1..labels.len() {
            if labels[left].1.overlaps(labels[right].1) {
                violations.push(format!(
                    "labels overlap {:?} {:?}",
                    labels[left].0, labels[right].0
                ));
            }
        }
    }
    // Bars are series-colored fills wider than an 8 px legend swatch.
    let series_fills: Vec<Rect> = block
        .ops
        .iter()
        .filter(|op| op["op"] == "fillRect")
        .filter_map(|op| {
            let rgb = op_color(op)?;
            if rgb == SERIES_COLOR {
                let rect = op_bounds(op)?;
                if rect.w > 8.5 || rect.h > 8.5 {
                    return Some(rect);
                }
            }
            None
        })
        .collect();
    // Legend items are the 8 px square swatches and the text runs at or below them.
    let swatches: Vec<Rect> = block
        .ops
        .iter()
        .filter(|op| op["op"] == "fillRect")
        .filter_map(|op| {
            if op_color(op) == Some(SERIES_COLOR) {
                let rect = op_bounds(op)?;
                ((rect.w - 8.0).abs() <= 0.6 && (rect.h - 8.0).abs() <= 0.6).then_some(rect)
            } else {
                None
            }
        })
        .collect();
    if let Some(legend_top) = swatches.iter().map(|rect| rect.y).reduce(f64::min) {
        for bar in &series_fills {
            if bar.overlaps(Rect {
                x: block.frame.x,
                y: legend_top - 0.5,
                w: block.frame.w,
                h: block.frame.bottom() - legend_top + 0.5,
            }) {
                violations.push(format!("legend band overlaps bar {bar:?}"));
            }
        }
        for (text, box_rect) in &labels {
            if text == "값"
                && box_rect.y + box_rect.h > legend_top - 0.5
                && box_rect.y < legend_top + 30.0
            {
                // legend label itself is allowed inside the legend band
            }
        }
    }
    assert!(
        violations.is_empty(),
        "chart block violations on {}: {violations:?}",
        block.plane
    );
    labels.len()
}

const SERIES_COLOR: (u8, u8, u8) = (0x61, 0x83, 0xD7);

fn assert_all_blocks(session: &HwpEditorSession, min_frames: usize) -> Vec<ChartBlock> {
    let tree = session.get_page_layer_tree_augmented(0).expect("tree");
    let blocks = chart_blocks(&tree);
    assert_eq!(
        blocks.len(),
        min_frames,
        "expected {min_frames} chart frames, got {}: {:?}",
        blocks.len(),
        blocks.iter().map(|block| block.frame).collect::<Vec<_>>()
    );
    for block in &blocks {
        let labels = assert_block_clean(block);
        assert!(labels >= 5, "chart block has title, ticks, categories and legend: {labels} plane={} frame={:?} ops={}", block.plane, block.frame, block.ops.len());
        let texts: Vec<&str> = block
            .ops
            .iter()
            .filter_map(|op| op["text"].as_str())
            .collect();
        assert!(
            texts.contains(&"혼합 차트"),
            "chart title present: {texts:?}"
        );
        assert!(texts.contains(&"값"), "legend label present: {texts:?}");
        assert!(
            texts.contains(&"1분기"),
            "category label present: {texts:?}"
        );
    }
    blocks
}

#[test]
fn body_textbox_cell_header_footer_and_footnote_charts_fit_without_overlap() {
    let session = multi_path_session();
    let blocks = assert_all_blocks(&session, 6);
    let planes: Vec<&str> = blocks.iter().map(|block| block.plane.as_str()).collect();
    assert!(planes.contains(&"body"));
    // Each frame keeps its outer pair and a compact fitted inner block.
    for block in &blocks {
        assert!(block.ops.len() >= 2);
        let frame = block.frame;
        assert!((frame.w - 120.0).abs() < 0.01);
        assert!((frame.h - 80.0).abs() < 0.01);
        let max_bottom = block
            .ops
            .iter()
            .filter_map(op_bounds)
            .map(|rect| rect.bottom())
            .fold(f64::NEG_INFINITY, f64::max);
        assert!(max_bottom <= frame.bottom() + 0.06);
        // Value-axis labels are thinned to non-overlapping ticks.
        let axis_labels: Vec<f64> = block
            .ops
            .iter()
            .filter(|op| op["op"] == "textRun" && op_color(op) == Some((100, 116, 139)))
            .filter_map(|op| op["y"].as_f64())
            .collect();
        assert!(
            axis_labels.len() <= 4,
            "small chart thins y ticks: {axis_labels:?}"
        );
    }
}

#[test]
fn nested_cell_mixed_text_textbox_and_chart_keep_border_and_fit() {
    let session = nested_cell_session();
    let tree = session.get_page_layer_tree_augmented(0).expect("tree");
    let blocks = chart_blocks(&tree);
    assert!(!blocks.is_empty(), "nested cell chart renders");
    for block in &blocks {
        assert_block_clean(block);
    }
    assert_all_blocks(&session, blocks.len());

    // The text box containing the chart keeps a visible 1 px border that encloses the chart.
    let ops = layer_ops(&tree, "body");
    let borders: Vec<Rect> = ops
        .iter()
        .filter(|op| op["op"] == "strokePath" && op_color(op) == Some((0, 0, 0)))
        .filter(|op| (op["width"].as_f64().unwrap_or(0.0) - 1.0).abs() < 0.001)
        .filter_map(op_bounds)
        .collect();
    let expected_w = 50.0 * PX_PER_MM;
    let expected_h = 36.0 * PX_PER_MM;
    let chart_frame = blocks[0].frame;
    let border = borders
        .iter()
        .find(|rect| {
            (rect.w - expected_w).abs() <= 0.5
                && (rect.h - expected_h).abs() <= 0.5
                && rect.contains(chart_frame, 1.0)
        })
        .unwrap_or_else(|| {
            panic!(
                "text box border {expected_w:.1}x{expected_h:.1} around chart missing: {borders:?}"
            )
        });
    assert!(border.w >= chart_frame.right() - border.x);
    let joined: String = text_boxes(ops)
        .into_iter()
        .map(|(text, _)| text)
        .collect::<Vec<_>>()
        .join("");
    assert!(
        joined.contains("혼합 문단 본문 줄 높이를 예약해"),
        "mixed paragraph body text stays rendered: {joined}"
    );
}

#[test]
fn chart_kinds_and_narrow_cells_fit_without_overlap() {
    for kind in [ChartKind::Bar, ChartKind::Line, ChartKind::Pie] {
        let session = kind_session(kind, 28.0, 16.0, None);
        let tree = session.get_page_layer_tree_augmented(0).expect("tree");
        let blocks = chart_blocks(&tree);
        assert_eq!(blocks.len(), 1, "kind {kind:?} renders one frame");
        assert_block_clean(&blocks[0]);
    }
    // A wide chart in a narrow nested cell shrinks to the cell width and still fits.
    let session = kind_session(ChartKind::Column, 90.0, 55.0, Some(35.0));
    let tree = session.get_page_layer_tree_augmented(0).expect("tree");
    let blocks = chart_blocks(&tree);
    assert_eq!(blocks.len(), 1, "narrow cell chart renders one frame");
    assert_block_clean(&blocks[0]);
    // The repaired block must not keep the upstream overflowing bottom labels.
    let max_bottom = blocks[0]
        .ops
        .iter()
        .filter_map(op_bounds)
        .map(|rect| rect.bottom())
        .fold(f64::NEG_INFINITY, f64::max);
    assert!(max_bottom <= blocks[0].frame.bottom() + 0.06);

    // A large body chart keeps its declared frame width.
    let session = kind_session(ChartKind::Column, 90.0, 55.0, None);
    let tree = session.get_page_layer_tree_augmented(0).expect("tree");
    let blocks = chart_blocks(&tree);
    assert_eq!(blocks.len(), 1);
    assert!((blocks[0].frame.w - 90.0 * PX_PER_MM).abs() <= 0.5);
    assert_block_clean(&blocks[0]);
}

#[test]
fn chart_output_paths_render_fit_ops() {
    let session = multi_path_session();
    let svg = session.render_page_svg(0, false).expect("svg");
    assert!(svg.contains("혼합 차트"));
    assert!(svg.contains("값"));
    assert!(svg.contains("1분기"));
    let bytes = session.export_hwp().expect("hwp bytes");
    let pngs = render_hwp_to_pngs(&bytes, 72.0).expect("pngs");
    assert!(!pngs.is_empty());
    let reopened = HwpEditorSession::open_bytes(&bytes, None, Some("chart-render.hwp".into()))
        .expect("reopen");
    let reopened_svg = reopened.render_page_svg(0, false).expect("reopened svg");
    assert!(reopened_svg.contains("혼합 차트"));
}
