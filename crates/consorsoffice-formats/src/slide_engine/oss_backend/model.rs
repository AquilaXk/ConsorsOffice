//! Domain model for the open-source PPTX engine backend (`slide_engine::oss_backend`).
//!
//! Represents parsed PresentationML slides, DrawingML geometry, styles, recursive groups, tables,
//! pictures, media assets, and explicit [`SlideFeatureLossReport`] diagnostics independently of
//! any legacy engine crate.

use std::collections::HashMap;

use serde::{Deserialize, Serialize};

use crate::paint_ir::{ColorRgba, RectPt};

/// English Metric Units per PDF point (`1 pt = 12,700 EMU`).
pub const EMU_PER_PT: f64 = 12_700.0;

/// Default OOXML presentation slide width when `<p:sldSz>` is omitted (10 in = 720 pt).
pub const DEFAULT_SLIDE_WIDTH_EMU: i64 = 9_144_000;

/// Default OOXML presentation slide height when `<p:sldSz>` is omitted (7.5 in = 540 pt).
pub const DEFAULT_SLIDE_HEIGHT_EMU: i64 = 6_858_000;

/// Maximum recursive `<p:grpSp>` nesting depth permitted before failing closed.
pub const MAX_GROUP_NESTING_DEPTH: usize = 32;

/// Maximum rows permitted in a single DrawingML `<a:tbl>` before failing closed.
pub const MAX_TABLE_ROWS: usize = 2_000;

/// Maximum columns permitted in a single DrawingML `<a:tbl>` before failing closed.
pub const MAX_TABLE_COLS: usize = 256;

/// Maximum logical grid cells (`rows * cols` and merge-span expansions) permitted in a single
/// DrawingML `<a:tbl>` before failing closed.
pub const MAX_TABLE_CELLS: usize = 50_000;

/// Converts OOXML EMUs to points (`emu / 12700.0`).
#[inline]
#[must_use]
pub fn emu_to_pt(emu: i64) -> f64 {
    emu as f64 / EMU_PER_PT
}

/// DrawingML `<a:xfrm>` 2D transform in EMU.
#[derive(Debug, Clone, Copy, PartialEq, Default, Serialize, Deserialize)]
pub struct XfrmEmu {
    pub x: i64,
    pub y: i64,
    pub cx: i64,
    pub cy: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ch_x: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ch_y: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ch_cx: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ch_cy: Option<i64>,
    #[serde(default)]
    pub rot_deg: f64,
}

impl XfrmEmu {
    /// Converts `(x, y, cx, cy)` into a non-negative [`RectPt`].
    #[must_use]
    pub fn to_rect_pt(self) -> RectPt {
        RectPt::new(
            emu_to_pt(self.x),
            emu_to_pt(self.y),
            emu_to_pt(self.cx.max(0)),
            emu_to_pt(self.cy.max(0)),
        )
    }

    /// Returns `true` when width or height is positive.
    #[inline]
    #[must_use]
    pub fn has_extent(self) -> bool {
        self.cx > 0 || self.cy > 0
    }
}

/// Placeholder identifier (`<p:ph type="..." idx="..."/>`) used for master/layout inheritance.
#[derive(Debug, Clone, PartialEq, Eq, Hash, Default, Serialize, Deserialize)]
pub struct PlaceholderKey {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ph_type: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub idx: Option<u32>,
}

impl PlaceholderKey {
    /// Returns `true` if this placeholder represents a header/footer/date/slide-number slot.
    #[must_use]
    pub fn is_header_footer(&self) -> bool {
        matches!(
            self.ph_type.as_deref(),
            Some("ftr" | "dt" | "sldNum" | "hdr")
        )
    }

    /// Returns `true` if this placeholder represents a title slot.
    #[must_use]
    pub fn is_title(&self) -> bool {
        matches!(self.ph_type.as_deref(), Some("title" | "ctrTitle"))
    }

    /// Returns `true` if this placeholder represents a body/subtitle/content slot.
    #[must_use]
    pub fn is_body(&self) -> bool {
        matches!(
            self.ph_type.as_deref(),
            Some("body" | "subTitle" | "obj" | "tbl" | "chart" | "dgm" | "media" | "clipArt")
        ) || (self.ph_type.is_none() && self.idx.is_some())
    }
}

/// Fill style for a shape, cell, or slide background.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum FillSpec {
    None,
    Solid {
        color: ColorRgba,
    },
    LinearGradient {
        angle_deg: f64,
        stops: Vec<(f32, ColorRgba)>,
    },
    PictureRef {
        resource_id: String,
    },
}

/// Stroke style for shape outlines or table borders.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct StrokeSpec {
    pub color: ColorRgba,
    pub width_pt: f64,
}

/// DrawingML preset geometry classification.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum ShapeGeometry {
    Rect,
    RoundRect { corner_ratio: f64 },
    Ellipse,
    Line,
    Other { preset: String },
}

/// Slide background specification.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum SlideBackground {
    Solid {
        color: ColorRgba,
    },
    LinearGradient {
        angle_deg: f64,
        stops: Vec<(f32, ColorRgba)>,
    },
}

/// Paragraph horizontal alignment.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TextAlign {
    #[default]
    Left,
    Center,
    Right,
    Justify,
}

/// Paragraph bullet specification resolved from `a:buNone` / `a:buChar` / `a:buAutoNum`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum BulletSpec {
    None,
    Char { ch: String },
    AutoNum { scheme: String },
}

/// Single styled text run (`<a:r>` or `<a:fld>`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct TextRunModel {
    pub source_node_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub byte_range: Option<(usize, usize)>,
    pub text: String,
    pub requested_font: String,
    pub font_size_pt: f64,
    pub weight: u16,
    pub italic: bool,
    pub color: ColorRgba,
}

/// Paragraph inside a shape or table cell.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ParagraphModel {
    pub level: u8,
    pub align: TextAlign,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub bullet: Option<BulletSpec>,
    pub runs: Vec<TextRunModel>,
}

/// DrawingML shape (`<p:sp>` or `<p:cxnSp>`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ShapeModel {
    pub source_node_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub byte_range: Option<(usize, usize)>,
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub placeholder: Option<PlaceholderKey>,
    pub bbox_pt: RectPt,
    pub geometry: ShapeGeometry,
    pub fill: FillSpec,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub stroke: Option<StrokeSpec>,
    pub paragraphs: Vec<ParagraphModel>,
    pub is_header_footer: bool,
}

/// Recursive DrawingML group shape (`<p:grpSp>`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct GroupModel {
    pub source_node_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub byte_range: Option<(usize, usize)>,
    pub name: String,
    pub bbox_pt: RectPt,
    pub child_off_pt: (f64, f64),
    pub child_ext_pt: (f64, f64),
    pub depth: usize,
    pub children: Vec<SlideElement>,
}

/// Cell borders for a DrawingML table cell.
#[derive(Debug, Clone, Copy, PartialEq, Default, Serialize, Deserialize)]
pub struct TableCellBorders {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub left: Option<StrokeSpec>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub right: Option<StrokeSpec>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub top: Option<StrokeSpec>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub bottom: Option<StrokeSpec>,
}

/// Single cell inside `<a:tr>`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct TableCellModel {
    pub source_node_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub byte_range: Option<(usize, usize)>,
    pub grid_span: usize,
    pub row_span: usize,
    pub h_merge: bool,
    pub v_merge: bool,
    pub fill: FillSpec,
    pub borders: TableCellBorders,
    pub paragraphs: Vec<ParagraphModel>,
}

/// Single row inside `<a:tbl>`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct TableRowModel {
    pub height_emu: i64,
    pub cells: Vec<TableCellModel>,
}

/// DrawingML table (`<p:graphicFrame>` -> `<a:tbl>`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct TableModel {
    pub source_node_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub byte_range: Option<(usize, usize)>,
    pub name: String,
    pub bbox_pt: RectPt,
    pub col_widths_emu: Vec<i64>,
    pub rows: Vec<TableRowModel>,
}

/// Picture element (`<p:pic>`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PictureModel {
    pub source_node_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub byte_range: Option<(usize, usize)>,
    pub name: String,
    pub bbox_pt: RectPt,
    pub resource_id: String,
    pub natural_width_px: u32,
    pub natural_height_px: u32,
    pub opacity: f32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub src_rect: Option<[i32; 4]>,
}

/// Any renderable element on a slide.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "element", rename_all = "snake_case")]
pub enum SlideElement {
    Shape(ShapeModel),
    Group(GroupModel),
    Table(TableModel),
    Picture(PictureModel),
}

/// One parsed slide with resolved style inheritance and inherited master/layout elements.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SlideModel {
    pub slide_id: u32,
    pub part_path: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub background: Option<SlideBackground>,
    pub elements: Vec<SlideElement>,
    pub inherited_elements: Vec<SlideElement>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub notes_text: Vec<String>,
}

/// Metadata for an embedded media asset inside `ppt/media/*`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct MediaAsset {
    pub part_path: String,
    pub byte_len: usize,
    pub width_px: u32,
    pub height_px: u32,
}

/// Category of PresentationML / DrawingML feature that cannot be rendered with full fidelity and
/// must be surfaced via [`SlideFeatureLossReport`].
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SlideUnsupportedFeatureKind {
    Chart,
    SmartArt,
    Effect3D,
    Animation,
    AudioVideo,
    EmbeddedOle,
}

/// One audited unsupported feature discovered on a slide or package part.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct UnsupportedSlideFeature {
    pub kind: SlideUnsupportedFeatureKind,
    pub slide_index: u32,
    pub part_path: String,
    pub count: usize,
    pub detail: String,
}

/// Explicit feature-loss report emitted alongside every parsed presentation so charts, SmartArt,
/// 3D effects, animations (`p:timing`), and embedded audio/video are never dropped silently.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct SlideFeatureLossReport {
    pub charts_count: usize,
    pub smartart_count: usize,
    pub effects_3d_count: usize,
    pub animations_count: usize,
    pub audio_video_count: usize,
    pub embedded_ole_count: usize,
    pub unsupported_features: Vec<UnsupportedSlideFeature>,
    pub warnings: Vec<String>,
}

impl SlideFeatureLossReport {
    /// Records one unsupported feature occurrence and appends a concise Korean warning.
    pub fn record(
        &mut self,
        kind: SlideUnsupportedFeatureKind,
        slide_index: u32,
        part_path: impl Into<String>,
        count: usize,
        detail: impl Into<String>,
    ) {
        if count == 0 {
            return;
        }
        match kind {
            SlideUnsupportedFeatureKind::Chart => {
                self.charts_count = self.charts_count.saturating_add(count);
            }
            SlideUnsupportedFeatureKind::SmartArt => {
                self.smartart_count = self.smartart_count.saturating_add(count);
            }
            SlideUnsupportedFeatureKind::Effect3D => {
                self.effects_3d_count = self.effects_3d_count.saturating_add(count);
            }
            SlideUnsupportedFeatureKind::Animation => {
                self.animations_count = self.animations_count.saturating_add(count);
            }
            SlideUnsupportedFeatureKind::AudioVideo => {
                self.audio_video_count = self.audio_video_count.saturating_add(count);
            }
            SlideUnsupportedFeatureKind::EmbeddedOle => {
                self.embedded_ole_count = self.embedded_ole_count.saturating_add(count);
            }
        }
        let part_path = part_path.into();
        let detail = detail.into();
        let label = match kind {
            SlideUnsupportedFeatureKind::Chart => "차트",
            SlideUnsupportedFeatureKind::SmartArt => "SmartArt 다이어그램",
            SlideUnsupportedFeatureKind::Effect3D => "3D 효과",
            SlideUnsupportedFeatureKind::Animation => "애니메이션(p:timing)",
            SlideUnsupportedFeatureKind::AudioVideo => "오디오/비디오 미디어",
            SlideUnsupportedFeatureKind::EmbeddedOle => "포함된 OLE 개체",
        };
        self.warnings.push(format!(
            "슬라이드 {} ({part_path}): {label} {count}건은 정적 대체 표시됩니다 ({detail}).",
            slide_index + 1
        ));
        self.unsupported_features.push(UnsupportedSlideFeature {
            kind,
            slide_index,
            part_path,
            count,
            detail,
        });
    }

    /// Returns `true` when any unsupported or degraded feature was detected.
    #[must_use]
    pub fn has_loss(&self) -> bool {
        self.charts_count > 0
            || self.smartart_count > 0
            || self.effects_3d_count > 0
            || self.animations_count > 0
            || self.audio_video_count > 0
            || self.embedded_ole_count > 0
            || !self.unsupported_features.is_empty()
    }

    /// Total count of audited unsupported feature items.
    #[must_use]
    pub fn total_unsupported_items(&self) -> usize {
        self.unsupported_features.iter().map(|f| f.count).sum()
    }
}

/// Complete in-memory parsed presentation owned by `slide_engine::oss_backend`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct OssPresentation {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub document_id: Option<String>,
    pub slide_width_emu: i64,
    pub slide_height_emu: i64,
    pub slides: Vec<SlideModel>,
    pub media: HashMap<String, MediaAsset>,
    pub loss_report: SlideFeatureLossReport,
}

impl OssPresentation {
    /// Slide width in points (`slide_width_emu / 12700.0`).
    #[inline]
    #[must_use]
    pub fn slide_width_pt(&self) -> f64 {
        emu_to_pt(self.slide_width_emu)
    }

    /// Slide height in points (`slide_height_emu / 12700.0`).
    #[inline]
    #[must_use]
    pub fn slide_height_pt(&self) -> f64 {
        emu_to_pt(self.slide_height_emu)
    }

    /// Number of slides in the deck.
    #[inline]
    #[must_use]
    pub fn slide_count(&self) -> usize {
        self.slides.len()
    }
}
