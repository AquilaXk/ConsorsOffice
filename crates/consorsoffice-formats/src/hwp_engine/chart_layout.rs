//! PD-1197: exact chart frame mapping and empty-chart frame synthesis for the native HWP page
//! layer tree.
//!
//! The v1 page renderer (`hwp2x` 0.5.8 `renderer/layout.rs`) lays out inline charts at a
//! deterministic block position (`render_chart_ops(chart, origin_x + left_margin, 2.0, w, h)`)
//! but emits no ops at all for a chart whose series and title are both empty
//! (`ooxml_chart/render.rs`: `plots.iter().all(|p| p.series.is_empty()) && effective_title().is_none()`).
//! Matching rendered frames back to model charts by title/category text then fails closed for
//! identical, overlapping, split-paragraph and repeated furniture charts.
//!
//! This module runs a private marker layout of the same document where every chart title is
//! replaced by a unique token. Chart geometry depends only on `width`/`height` (the block keeps
//! `height_px = h + 8`, the frame keeps `w × h`), so the marker layout keeps pagination and every
//! frame rectangle identical to the real page tree while exposing, for each page, which chart
//! renders where in document order. Empty charts are given an empty outer frame (white fill +
//! `#868686` 1px border) at the mapped rectangle so they stay visible and selectable.

use crate::hwp_engine::rhwp_compat::model::{ChartObject, DocInfo, Document};
use crate::hwp_engine::rhwp_compat::EditorSession;
use serde_json::{json, Value};

use super::chart::{chart_by_ref_mut, collect_chart_refs};
use super::control_layout::{parse_rendered_page, Anchor};
use super::render::host_hwp_font_env;

/// Prefix of the temporary chart titles used only inside the private marker layout.
pub(crate) const CHART_MARKER_PREFIX: &str = "EO_CHART_MARKER_";
/// Outer chart frame stroke color emitted by the v1 chart renderer.
const CHART_FRAME_STROKE: (u8, u8, u8) = (134, 134, 134);

/// One rendered chart frame on a page in page CSS pixels.
#[derive(Debug, Clone)]
pub(crate) struct ChartFrame {
    pub(crate) chart_index: usize,
    pub(crate) rect: Anchor,
    pub(crate) plane: i32,
}

/// Rendered chart frame map for every page of one document revision.
#[derive(Debug, Clone, Default)]
pub(crate) struct ChartLayoutMap {
    /// True when the marker layout produced the same page count as the real session and every
    /// page tree parsed; false makes chart control layout fall back to its legacy matcher.
    pub(crate) valid: bool,
    /// Per page, frames in paint order.
    pub(crate) pages: Vec<Vec<ChartFrame>>,
}

impl ChartLayoutMap {
    pub(crate) fn frames_for(&self, page_index: usize, chart_index: usize) -> Vec<&ChartFrame> {
        self.pages
            .get(page_index)
            .map(|frames| {
                frames
                    .iter()
                    .filter(|frame| frame.chart_index == chart_index)
                    .collect()
            })
            .unwrap_or_default()
    }
}

/// True when the v1 chart renderer emits no ops for the chart (no series and no title).
pub(crate) fn is_empty_chart(chart: &ChartObject) -> bool {
    chart.series.is_empty() && chart.title.trim().is_empty()
}

/// Shallow document copy for chart layout: keeps every style/paragraph table but drops binary
/// asset payloads that charts never read.
fn layout_copy(
    doc: &Document,
    sections: Vec<crate::hwp_engine::rhwp_compat::model::Section>,
) -> Document {
    let info = DocInfo {
        fonts: doc.doc_info.fonts.clone(),
        char_shapes: doc.doc_info.char_shapes.clone(),
        para_shapes: doc.doc_info.para_shapes.clone(),
        tab_defs: doc.doc_info.tab_defs.clone(),
        border_fills: doc.doc_info.border_fills.clone(),
        styles: doc.doc_info.styles.clone(),
        numberings: doc.doc_info.numberings.clone(),
        bullets: doc.doc_info.bullets.clone(),
        bin_data: Vec::new(),
    };
    Document {
        format: doc.format,
        version: doc.version,
        summary: doc.summary.clone(),
        doc_info: info,
        sections,
        is_distribution: false,
        unsupported_elements: Vec::new(),
    }
}

/// Builds the per-page chart frame map by laying out a marker copy of the document.
pub(crate) fn build_chart_layout_map(doc: &Document, real_page_count: usize) -> ChartLayoutMap {
    let refs = collect_chart_refs(doc);
    if refs.is_empty() {
        return ChartLayoutMap {
            valid: true,
            pages: vec![Vec::new(); real_page_count],
        };
    }
    let mut temp = layout_copy(doc, doc.sections.clone());
    for reference in &refs {
        let Some(chart) = chart_by_ref_mut(&mut temp, reference) else {
            return ChartLayoutMap::default();
        };
        chart.title = format!("{CHART_MARKER_PREFIX}{}", reference.index);
    }
    let session = EditorSession::from_document(temp, "", false, host_hwp_font_env());
    let page_count = session.page_count();
    if page_count != real_page_count {
        return ChartLayoutMap::default();
    }
    let mut pages = Vec::with_capacity(page_count);
    for page in 0..page_count {
        let Ok(raw) = session.get_page_layer_tree_json(page) else {
            return ChartLayoutMap::default();
        };
        let Ok(tree) = serde_json::from_str::<Value>(&raw) else {
            return ChartLayoutMap::default();
        };
        let rendered = parse_rendered_page(&tree);
        let mut frames = Vec::new();
        for rect in &rendered.charts {
            // Scope the marker title to this chart's own op block (the block starts at the
            // outer frame pair); overlapping frames from text boxes or stacked charts make
            // geometric containment ambiguous.
            let marker = rendered.texts.iter().find(|text| {
                text.order >= rect.order
                    && text.order < rect.end_order
                    && text.text.starts_with(CHART_MARKER_PREFIX)
            });
            let Some(text) = marker else {
                continue;
            };
            let Some(index) = text
                .text
                .strip_prefix(CHART_MARKER_PREFIX)
                .and_then(|rest| rest.parse::<usize>().ok())
            else {
                continue;
            };
            frames.push(ChartFrame {
                chart_index: index,
                rect: Anchor {
                    x: rect.x,
                    y: rect.y,
                    w: rect.w,
                    h: rect.h,
                },
                plane: rect.plane,
            });
        }
        pages.push(frames);
    }
    ChartLayoutMap { valid: true, pages }
}

fn plane_layer(plane: i32) -> Option<&'static str> {
    match plane {
        1 => Some("behindText"),
        2 => Some("body"),
        3 => Some("inFrontOfText"),
        _ => None,
    }
}

/// Appends an empty chart outer frame (white fill + `#868686` 1px stroke) to the page layer
/// matching `plane`, mirroring the first two ops `render_chart_model` emits.
pub(crate) fn push_empty_chart_frame(tree: &mut Value, rect: Anchor, plane: i32) {
    let Some(layer_name) = plane_layer(plane) else {
        return;
    };
    let Some(ops) = tree
        .get_mut("layers")
        .and_then(Value::as_array_mut)
        .and_then(|layers| layers.iter_mut().find(|layer| layer["plane"] == layer_name))
        .and_then(|layer| layer.get_mut("ops"))
        .and_then(Value::as_array_mut)
    else {
        return;
    };
    let (x, y, w, h) = (rect.x, rect.y, rect.w, rect.h);
    ops.push(json!({
        "op": "fillRect",
        "x": x,
        "y": y,
        "width": w,
        "height": h,
        "color": { "r": 255, "g": 255, "b": 255 },
    }));
    ops.push(json!({
        "op": "strokePath",
        "cmds": [
            { "c": "moveTo", "x": x, "y": y },
            { "c": "lineTo", "x": x + w, "y": y },
            { "c": "lineTo", "x": x + w, "y": y + h },
            { "c": "lineTo", "x": x, "y": y + h },
            { "c": "close" },
        ],
        "width": 1.0,
        "color": { "r": CHART_FRAME_STROKE.0, "g": CHART_FRAME_STROKE.1, "b": CHART_FRAME_STROKE.2 },
    }));
}

/// Inserts empty outer frames for charts that render no ops at all on this page.
pub(crate) fn inject_empty_chart_frames(
    page_index: usize,
    tree: &mut Value,
    map: &ChartLayoutMap,
    empty_charts: &[bool],
) {
    if !map.valid {
        return;
    }
    let Some(frames) = map.pages.get(page_index) else {
        return;
    };
    let mut ordered: Vec<&ChartFrame> = frames
        .iter()
        .filter(|frame| {
            empty_charts
                .get(frame.chart_index)
                .copied()
                .unwrap_or(false)
        })
        .collect();
    ordered.sort_by_key(|frame| frame.chart_index);
    for frame in ordered {
        push_empty_chart_frame(tree, frame.rect, frame.plane);
    }
}
