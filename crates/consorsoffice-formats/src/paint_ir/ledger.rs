//! Deterministic [`LayoutLedger`] and Text Multiset extractor from [`PageLayerTree`].

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

use super::{PageLayerTree, PaintLayerKind, PaintOp, RectPt};

/// One deterministic text placement row used for 4-tier fidelity comparison.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct LayoutLedgerRow {
    pub page_index: u32,
    pub layer_kind: PaintLayerKind,
    pub source_node_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub byte_range: Option<(usize, usize)>,
    pub text: String,
    pub bbox_pt: RectPt,
}

/// Deterministic ledger of placed text boxes and token frequency multiset extracted from a
/// [`PageLayerTree`].
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct LayoutLedger {
    pub schema_version: u32,
    pub page_count: usize,
    pub rows: Vec<LayoutLedgerRow>,
    pub text_multiset: BTreeMap<String, usize>,
    pub total_tokens: usize,
}

/// Extracts deterministic `(page_index, source_node_id, text, bbox_pt)` rows and a sorted
/// whitespace-tokenized Text Multiset from `tree`.
#[must_use]
pub fn extract_layout_ledger(tree: &PageLayerTree) -> LayoutLedger {
    let mut page_order: Vec<usize> = (0..tree.pages.len()).collect();
    page_order.sort_by_key(|&idx| (tree.pages[idx].page_index, idx));

    let mut rows = Vec::new();
    let mut text_multiset: BTreeMap<String, usize> = BTreeMap::new();
    let mut total_tokens: usize = 0;

    for page_pos in page_order {
        let page = &tree.pages[page_pos];
        for layer in &page.layers {
            for op in &layer.ops {
                let PaintOp::TextRun(run) = op else {
                    continue;
                };
                for token in run.text.split_whitespace() {
                    if let Some(count) = text_multiset.get_mut(token) {
                        *count += 1;
                    } else {
                        text_multiset.insert(token.to_string(), 1);
                    }
                    total_tokens += 1;
                }
                rows.push(LayoutLedgerRow {
                    page_index: page.page_index,
                    layer_kind: layer.kind,
                    source_node_id: run.anchor.source_node_id.clone(),
                    byte_range: run.anchor.byte_range,
                    text: run.text.clone(),
                    bbox_pt: run.bbox_pt,
                });
            }
        }
    }

    LayoutLedger {
        schema_version: tree.schema_version,
        page_count: tree.pages.len(),
        rows,
        text_multiset,
        total_tokens,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::paint_ir::{
        ColorRgba, PageNode, PaintLayer, SourceAnchor, TextRunOp, PAINT_IR_SCHEMA_VERSION,
    };

    fn text_op(id: &str, text: &str, y: f64) -> PaintOp {
        PaintOp::TextRun(TextRunOp {
            anchor: SourceAnchor::new(id, Some((0, text.len()))),
            bbox_pt: RectPt::new(72.0, y, 120.0, 14.0),
            text: text.to_string(),
            font_family: "Noto Sans KR".to_string(),
            font_size_pt: 11.0,
            weight: 400,
            italic: false,
            color: ColorRgba::BLACK,
            baseline_y_pt: y + 11.0,
            width_scale: 1.0,
            glyph_advances_pt: Vec::new(),
        })
    }

    #[test]
    fn ledger_extracts_rows_in_deterministic_page_order_and_builds_multiset() {
        let p1 = PageNode {
            page_index: 1,
            width_pt: 595.0,
            height_pt: 842.0,
            font_substitutions: vec![],
            layers: vec![PaintLayer {
                kind: PaintLayerKind::Body,
                ops: vec![text_op("p2-n1", "한글 보고서 합계", 72.0)],
            }],
        };
        let p0 = PageNode {
            page_index: 0,
            width_pt: 595.0,
            height_pt: 842.0,
            font_substitutions: vec![],
            layers: vec![
                PaintLayer {
                    kind: PaintLayerKind::HeaderFooter,
                    ops: vec![text_op("p1-hdr", "보고서 머리글", 24.0)],
                },
                PaintLayer {
                    kind: PaintLayerKind::Body,
                    ops: vec![text_op("p1-n1", "한글 문서 테스트", 72.0)],
                },
            ],
        };

        // Pass pages out of order (page 1 before page 0) and confirm deterministic output.
        let tree_a = PageLayerTree::new(None, vec![p1.clone(), p0.clone()]);
        let tree_b = PageLayerTree::new(None, vec![p0, p1]);

        let ledger_a = tree_a.extract_layout_ledger();
        let ledger_b = tree_b.extract_layout_ledger();
        assert_eq!(ledger_a, ledger_b);
        assert_eq!(ledger_a.schema_version, PAINT_IR_SCHEMA_VERSION);
        assert_eq!(ledger_a.page_count, 2);
        assert_eq!(ledger_a.rows.len(), 3);
        assert_eq!(ledger_a.rows[0].page_index, 0);
        assert_eq!(ledger_a.rows[0].source_node_id, "p1-hdr");
        assert_eq!(ledger_a.rows[1].source_node_id, "p1-n1");
        assert_eq!(ledger_a.rows[2].page_index, 1);
        assert_eq!(ledger_a.rows[2].source_node_id, "p2-n1");

        assert_eq!(ledger_a.total_tokens, 8);
        assert_eq!(ledger_a.text_multiset.get("한글"), Some(&2));
        assert_eq!(ledger_a.text_multiset.get("보고서"), Some(&2));
        assert_eq!(ledger_a.text_multiset.get("합계"), Some(&1));

        let json = serde_json::to_string(&ledger_a).expect("serialize ledger");
        let parsed: LayoutLedger = serde_json::from_str(&json).expect("deserialize ledger");
        assert_eq!(parsed, ledger_a);
    }
}
