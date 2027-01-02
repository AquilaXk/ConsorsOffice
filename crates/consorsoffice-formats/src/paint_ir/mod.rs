//! Format-neutral Common Paint IR (`PageLayerTree`), deterministic [`LayoutLedger`] extraction,
//! and Fail-Closed structural bounds validation.
//!
//! All format renderers (PDF, XLSX, PPTX, DOCX, HWP/HWPX) target [`PageLayerTree`] so visual
//! rendering, fidelity regression comparison, and debug overlays share one schema-versioned IR.
//! Every drawing and text operation carries a mandatory [`SourceAnchor`] (`source_node_id` +
//! optional `byte_range`) and bounding box in PDF points ([`RectPt`]).

mod engine_bridge;
mod ledger;
pub mod raster;
mod validate;

use serde::{Deserialize, Serialize};

use crate::font_layer::{FontResolutionTier, FontSubstitutionBadge};
use crate::ConsorsOfficeError;

pub use engine_bridge::document_bytes_to_page_layer_tree;
pub use ledger::{extract_layout_ledger, LayoutLedger, LayoutLedgerRow};
pub use raster::{
    render_page_layer_tree_png, render_page_layer_tree_svg,
    render_page_layer_tree_svg_with_options, render_single_page_png, render_single_page_svg,
    validate_page_layer_tree, DeterministicRenderOptions, RenderedPagePng, RenderedPageSvg,
    RenderedTreePng, RenderedTreeSvg, DEFAULT_RENDER_DPI, MAX_RASTER_PIXEL_OPS_PER_PAGE,
    MAX_RASTER_SEGMENTS_PER_PAGE, MAX_RASTER_SEGMENTS_PER_PATH, MAX_RENDER_DIM_PX, MAX_RENDER_DPI,
    MAX_RENDER_PIXELS, MAX_SVG_PAGE_BYTES, MAX_SVG_TOTAL_BYTES, MIN_RENDER_DPI,
};
pub use validate::{validate_bounds, PaintIrLimits};

/// Current [`PageLayerTree`] schema version.
pub const PAINT_IR_SCHEMA_VERSION: u32 = 1;

/// Axis-aligned rectangle in points (`1 pt = 1/72 in`), top-left origin.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct RectPt {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

impl RectPt {
    /// Constructs a rectangle from origin `(x, y)` and `(width, height)` in points.
    #[must_use]
    pub const fn new(x: f64, y: f64, width: f64, height: f64) -> Self {
        Self {
            x,
            y,
            width,
            height,
        }
    }

    /// Right edge `x + width`.
    #[inline]
    #[must_use]
    pub fn right(self) -> f64 {
        self.x + self.width
    }

    /// Bottom edge `y + height`.
    #[inline]
    #[must_use]
    pub fn bottom(self) -> f64 {
        self.y + self.height
    }

    /// Returns `true` when all four fields are finite and dimensions are non-negative.
    #[inline]
    #[must_use]
    pub fn is_valid(self) -> bool {
        self.x.is_finite()
            && self.y.is_finite()
            && self.width.is_finite()
            && self.height.is_finite()
            && self.width >= 0.0
            && self.height >= 0.0
    }

    /// Maximum edge coordinate delta between `self` and `other` in points.
    #[must_use]
    pub fn max_edge_delta(self, other: Self) -> f64 {
        let dx = (self.x - other.x).abs();
        let dy = (self.y - other.y).abs();
        let dr = (self.right() - other.right()).abs();
        let db = (self.bottom() - other.bottom()).abs();
        dx.max(dy).max(dr).max(db)
    }
}

/// 2D point in points (`1 pt = 1/72 in`).
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct PointPt {
    pub x: f64,
    pub y: f64,
}

impl PointPt {
    #[must_use]
    pub const fn new(x: f64, y: f64) -> Self {
        Self { x, y }
    }

    #[inline]
    #[must_use]
    pub fn is_finite(self) -> bool {
        self.x.is_finite() && self.y.is_finite()
    }
}

/// Straight-alpha sRGBA color (`0..=255` per channel).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub struct ColorRgba {
    pub r: u8,
    pub g: u8,
    pub b: u8,
    pub a: u8,
}

impl ColorRgba {
    pub const BLACK: Self = Self::rgb(0, 0, 0);
    pub const WHITE: Self = Self::rgb(255, 255, 255);
    pub const TRANSPARENT: Self = Self::rgba(0, 0, 0, 0);

    #[must_use]
    pub const fn rgb(r: u8, g: u8, b: u8) -> Self {
        Self { r, g, b, a: 255 }
    }

    #[must_use]
    pub const fn rgba(r: u8, g: u8, b: u8, a: u8) -> Self {
        Self { r, g, b, a }
    }
}

/// Mandatory provenance anchor tying a [`PaintOp`] back to its source document node and byte range.
#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub struct SourceAnchor {
    pub source_node_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub byte_range: Option<(usize, usize)>,
}

impl SourceAnchor {
    /// Creates an anchor with `source_node_id` and optional source `byte_range`.
    #[must_use]
    pub fn new(source_node_id: impl Into<String>, byte_range: Option<(usize, usize)>) -> Self {
        Self {
            source_node_id: source_node_id.into(),
            byte_range,
        }
    }
}

/// Recorded font substitution event attached to a [`PageNode`].
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct FontSubstitution {
    pub requested: String,
    pub resolved: String,
    pub tier: FontResolutionTier,
    pub width_scale: f32,
    pub warn_user: bool,
}

impl From<FontSubstitutionBadge> for FontSubstitution {
    fn from(badge: FontSubstitutionBadge) -> Self {
        Self {
            requested: badge.requested,
            resolved: badge.resolved,
            tier: badge.tier,
            width_scale: badge.width_scale,
            warn_user: badge.warn_user,
        }
    }
}

impl From<&FontSubstitutionBadge> for FontSubstitution {
    fn from(badge: &FontSubstitutionBadge) -> Self {
        Self {
            requested: badge.requested.clone(),
            resolved: badge.resolved.clone(),
            tier: badge.tier,
            width_scale: badge.width_scale,
            warn_user: badge.warn_user,
        }
    }
}

/// Root schema-versioned Paint IR for a paginated document or slide deck.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PageLayerTree {
    pub schema_version: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub document_id: Option<String>,
    pub pages: Vec<PageNode>,
}

impl PageLayerTree {
    /// Creates an empty [`PageLayerTree`] pinned to [`PAINT_IR_SCHEMA_VERSION`].
    #[must_use]
    pub fn new(document_id: Option<String>, pages: Vec<PageNode>) -> Self {
        Self {
            schema_version: PAINT_IR_SCHEMA_VERSION,
            document_id,
            pages,
        }
    }

    /// Validates all structural bounds using [`PaintIrLimits::default`].
    pub fn validate(&self) -> Result<(), ConsorsOfficeError> {
        validate_bounds(self, &PaintIrLimits::default())
    }

    /// Validates all structural bounds using caller-supplied `limits`.
    pub fn validate_with_limits(&self, limits: &PaintIrLimits) -> Result<(), ConsorsOfficeError> {
        validate_bounds(self, limits)
    }

    /// Extracts a deterministic [`LayoutLedger`] for 4-tier fidelity comparison.
    #[must_use]
    pub fn extract_layout_ledger(&self) -> LayoutLedger {
        extract_layout_ledger(self)
    }
}

/// One rendered page or slide in a [`PageLayerTree`].
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PageNode {
    pub page_index: u32,
    pub width_pt: f64,
    pub height_pt: f64,
    pub layers: Vec<PaintLayer>,
    #[serde(default)]
    pub font_substitutions: Vec<FontSubstitution>,
}

/// Semantic z-order bucket for operations on a [`PageNode`].
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PaintLayerKind {
    Background,
    Body,
    Table,
    Float,
    HeaderFooter,
    Overlay,
}

/// Ordered list of [`PaintOp`] items belonging to one semantic layer.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PaintLayer {
    pub kind: PaintLayerKind,
    pub ops: Vec<PaintOp>,
}

/// Positioned text run operation.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct TextRunOp {
    pub anchor: SourceAnchor,
    pub bbox_pt: RectPt,
    pub text: String,
    pub font_family: String,
    pub font_size_pt: f64,
    pub weight: u16,
    pub italic: bool,
    pub color: ColorRgba,
    pub baseline_y_pt: f64,
    #[serde(default = "default_width_scale")]
    pub width_scale: f32,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub glyph_advances_pt: Vec<f64>,
}

const fn default_width_scale() -> f32 {
    1.0
}

/// Filled axis-aligned rectangle operation.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct FillRectOp {
    pub anchor: SourceAnchor,
    pub bbox_pt: RectPt,
    pub color: ColorRgba,
    #[serde(default)]
    pub corner_radius_pt: f64,
}

/// Stroked axis-aligned rectangle operation.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct StrokeRectOp {
    pub anchor: SourceAnchor,
    pub bbox_pt: RectPt,
    pub color: ColorRgba,
    pub stroke_width_pt: f64,
}

/// Stroke style for vector [`PathOp`] primitives.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct StrokeStyle {
    pub color: ColorRgba,
    pub width_pt: f64,
}

/// Vector path segment command in page point coordinates.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(tag = "cmd", rename_all = "snake_case")]
pub enum PathCommand {
    MoveTo {
        to: PointPt,
    },
    LineTo {
        to: PointPt,
    },
    QuadTo {
        ctrl: PointPt,
        to: PointPt,
    },
    CubicTo {
        ctrl1: PointPt,
        ctrl2: PointPt,
        to: PointPt,
    },
    Close,
}

/// Vector path operation (fill and/or stroke).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PathOp {
    pub anchor: SourceAnchor,
    pub bbox_pt: RectPt,
    pub commands: Vec<PathCommand>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fill: Option<ColorRgba>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub stroke: Option<StrokeStyle>,
}

/// Raster or vector image placement referencing an external resource key.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ImageRefOp {
    pub anchor: SourceAnchor,
    pub bbox_pt: RectPt,
    pub resource_id: String,
    pub natural_width_px: u32,
    pub natural_height_px: u32,
    #[serde(default = "default_opacity")]
    pub opacity: f32,
}

/// Pushes a rectangular clip onto the layer stack.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ClipPushOp {
    pub anchor: SourceAnchor,
    pub bbox_pt: RectPt,
}

/// Pushes a compositing/logical group onto the layer stack.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct GroupPushOp {
    pub anchor: SourceAnchor,
    pub bbox_pt: RectPt,
    #[serde(default = "default_opacity")]
    pub opacity: f32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
}

const fn default_opacity() -> f32 {
    1.0
}

/// Tagged paint operation inside a [`PaintLayer`].
///
/// Every draw/text/push variant carries a mandatory [`SourceAnchor`] and [`RectPt`].
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum PaintOp {
    TextRun(TextRunOp),
    FillRect(FillRectOp),
    StrokeRect(StrokeRectOp),
    Path(PathOp),
    ImageRef(ImageRefOp),
    ClipPush(ClipPushOp),
    ClipPop,
    GroupPush(GroupPushOp),
    GroupPop,
}

impl PaintOp {
    /// Returns the mandatory [`SourceAnchor`] for draw/text/push ops, or `None` for stack pops.
    #[must_use]
    pub fn anchor(&self) -> Option<&SourceAnchor> {
        match self {
            Self::TextRun(op) => Some(&op.anchor),
            Self::FillRect(op) => Some(&op.anchor),
            Self::StrokeRect(op) => Some(&op.anchor),
            Self::Path(op) => Some(&op.anchor),
            Self::ImageRef(op) => Some(&op.anchor),
            Self::ClipPush(op) => Some(&op.anchor),
            Self::GroupPush(op) => Some(&op.anchor),
            Self::ClipPop | Self::GroupPop => None,
        }
    }

    /// Returns the bounding box in points for draw/text/push ops, or `None` for stack pops.
    #[must_use]
    pub fn bbox_pt(&self) -> Option<RectPt> {
        match self {
            Self::TextRun(op) => Some(op.bbox_pt),
            Self::FillRect(op) => Some(op.bbox_pt),
            Self::StrokeRect(op) => Some(op.bbox_pt),
            Self::Path(op) => Some(op.bbox_pt),
            Self::ImageRef(op) => Some(op.bbox_pt),
            Self::ClipPush(op) => Some(op.bbox_pt),
            Self::GroupPush(op) => Some(op.bbox_pt),
            Self::ClipPop | Self::GroupPop => None,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::font_layer::{FontResolver, InstalledFontSet};

    pub(crate) fn sample_valid_tree() -> PageLayerTree {
        let resolver = FontResolver::new(InstalledFontSet::new());
        let resolved = resolver.resolve("Malgun Gothic");
        let sub = FontSubstitution::from(resolved.badge.expect("substitution badge"));

        PageLayerTree::new(
            Some("doc-sample-01".to_string()),
            vec![PageNode {
                page_index: 0,
                width_pt: 595.28,
                height_pt: 841.89,
                font_substitutions: vec![sub],
                layers: vec![
                    PaintLayer {
                        kind: PaintLayerKind::Background,
                        ops: vec![PaintOp::FillRect(FillRectOp {
                            anchor: SourceAnchor::new("page-bg-0", None),
                            bbox_pt: RectPt::new(0.0, 0.0, 595.28, 841.89),
                            color: ColorRgba::WHITE,
                            corner_radius_pt: 0.0,
                        })],
                    },
                    PaintLayer {
                        kind: PaintLayerKind::Body,
                        ops: vec![
                            PaintOp::GroupPush(GroupPushOp {
                                anchor: SourceAnchor::new("section-1", Some((0, 128))),
                                bbox_pt: RectPt::new(72.0, 72.0, 451.28, 200.0),
                                opacity: 1.0,
                                label: Some("body".to_string()),
                            }),
                            PaintOp::ClipPush(ClipPushOp {
                                anchor: SourceAnchor::new("clip-1", Some((0, 128))),
                                bbox_pt: RectPt::new(72.0, 72.0, 451.28, 200.0),
                            }),
                            PaintOp::TextRun(TextRunOp {
                                anchor: SourceAnchor::new("p-1-r-1", Some((12, 42))),
                                bbox_pt: RectPt::new(72.0, 72.0, 180.0, 14.0),
                                text: "한글 문서 테스트".to_string(),
                                font_family: "Noto Sans KR".to_string(),
                                font_size_pt: 11.0,
                                weight: 400,
                                italic: false,
                                color: ColorRgba::BLACK,
                                baseline_y_pt: 83.0,
                                width_scale: 0.985,
                                glyph_advances_pt: vec![10.8, 10.8, 5.4],
                            }),
                            PaintOp::StrokeRect(StrokeRectOp {
                                anchor: SourceAnchor::new("box-1", Some((43, 60))),
                                bbox_pt: RectPt::new(72.0, 96.0, 100.0, 40.0),
                                color: ColorRgba::rgb(32, 64, 128),
                                stroke_width_pt: 1.0,
                            }),
                            PaintOp::Path(PathOp {
                                anchor: SourceAnchor::new("path-1", Some((61, 80))),
                                bbox_pt: RectPt::new(72.0, 140.0, 50.0, 20.0),
                                commands: vec![
                                    PathCommand::MoveTo {
                                        to: PointPt::new(72.0, 140.0),
                                    },
                                    PathCommand::LineTo {
                                        to: PointPt::new(122.0, 160.0),
                                    },
                                    PathCommand::Close,
                                ],
                                fill: None,
                                stroke: Some(StrokeStyle {
                                    color: ColorRgba::BLACK,
                                    width_pt: 0.75,
                                }),
                            }),
                            PaintOp::ImageRef(ImageRefOp {
                                anchor: SourceAnchor::new("img-1", Some((81, 120))),
                                bbox_pt: RectPt::new(200.0, 96.0, 80.0, 60.0),
                                resource_id: "media/image1.png".to_string(),
                                natural_width_px: 320,
                                natural_height_px: 240,
                                opacity: 1.0,
                            }),
                            PaintOp::ClipPop,
                            PaintOp::GroupPop,
                        ],
                    },
                ],
            }],
        )
    }

    #[test]
    fn page_layer_tree_serde_roundtrip_and_anchor_accessors() {
        let tree = sample_valid_tree();
        tree.validate().expect("sample tree must validate");

        let json = serde_json::to_string_pretty(&tree).expect("serialize tree");
        let parsed: PageLayerTree = serde_json::from_str(&json).expect("deserialize tree");
        assert_eq!(parsed, tree);

        let body_ops = &parsed.pages[0].layers[1].ops;
        assert_eq!(
            body_ops[2].anchor().map(|a| a.source_node_id.as_str()),
            Some("p-1-r-1")
        );
        assert_eq!(
            body_ops[2].bbox_pt(),
            Some(RectPt::new(72.0, 72.0, 180.0, 14.0))
        );
        assert!(body_ops[6].anchor().is_none());
        assert!(body_ops[7].bbox_pt().is_none());
    }

    #[test]
    fn rect_max_edge_delta_measures_all_four_edges() {
        let a = RectPt::new(10.0, 20.0, 100.0, 40.0);
        let b = RectPt::new(10.5, 20.0, 101.2, 40.0);
        // right edge delta = |(10.0 + 100.0) - (10.5 + 101.2)| = 1.7
        assert!((a.max_edge_delta(b) - 1.7).abs() < 1e-9);
    }
}
