//! Open-source PresentationML (`.pptx`) engine backend (Step 6).
//!
//! Zero `pptx5` usage and zero new crate dependencies; built purely on workspace `quick-xml 0.42`
//! (via `crate::xml_stream`), `zip 9` (via `crate::ZipArchiveCodec`), `crate::font_layer`, and
//! `crate::paint_ir`:
//! - [`package`]: Fail-Closed PD-262 ZIP/XML/OPC preflight and relationship resolver
//! - [`style`]: Theme (`a:clrScheme`, `a:fontScheme`), `slideMaster`, `slideLayout`, and `slide`
//!   cascading style/placeholder inheritance resolver with [`crate::font_layer::FontResolver`]
//! - [`parser`]: PresentationML + DrawingML parser (shapes, recursive groups, tables, pictures,
//!   master/layout inherited shapes, and explicit [`SlideFeatureLossReport`] auditing)
//! - [`render`]: Validated [`PageLayerTree`] Common Paint IR emitter
//! - [`edit`]: In-memory structural editing (text run update, bbox move/resize, slide reorder)

pub mod edit;
pub mod model;
pub mod package;
pub mod parser;
pub mod render;
pub mod style;

use crate::paint_ir::PageLayerTree;
use crate::ConsorsOfficeError;

pub use model::{
    emu_to_pt, BulletSpec, FillSpec, GroupModel, MediaAsset, OssPresentation, ParagraphModel,
    PictureModel, PlaceholderKey, ShapeGeometry, ShapeModel, SlideBackground, SlideElement,
    SlideFeatureLossReport, SlideModel, SlideUnsupportedFeatureKind, StrokeSpec, TableCellBorders,
    TableCellModel, TableModel, TableRowModel, TextAlign, TextRunModel, UnsupportedSlideFeature,
    XfrmEmu, DEFAULT_SLIDE_HEIGHT_EMU, DEFAULT_SLIDE_WIDTH_EMU, EMU_PER_PT,
    MAX_GROUP_NESTING_DEPTH, MAX_TABLE_CELLS, MAX_TABLE_COLS, MAX_TABLE_ROWS,
};
pub use package::{
    rels_path_for, resolve_opc_target, OoxmlRelationship, OoxmlSlidePackage, OssSlideLimits,
    PresentationSlideRef,
};
pub use parser::parse_presentation;
pub use render::{render_presentation_to_page_layer_tree, SlideRenderOptions};
pub use style::{
    resolve_run_font, ColorMap, FontGroup, ListStyleLevels, PlaceholderTemplate, ResolvedRunVisual,
    SlideLayoutStyle, SlideMasterStyle, SlideStyleContext, TextResolveQuery, TextStyleProps,
    ThemeColorScheme, ThemeFontScheme, ThemeStyle,
};

/// Opens a `.pptx` byte payload through Fail-Closed PD-262 preflight and parses it into an
/// editable [`OssPresentation`].
pub fn open_pptx_oss(bytes: &[u8]) -> Result<OssPresentation, ConsorsOfficeError> {
    open_pptx_oss_with_limits(bytes, &OssSlideLimits::default(), None)
}

/// Opens a `.pptx` byte payload using explicit Fail-Closed [`OssSlideLimits`].
pub fn open_pptx_oss_with_limits(
    bytes: &[u8],
    limits: &OssSlideLimits,
    document_id: Option<String>,
) -> Result<OssPresentation, ConsorsOfficeError> {
    let pkg = OoxmlSlidePackage::open_with_limits(bytes, limits)?;
    parse_presentation(&pkg, limits, document_id)
}

/// Parses a `.pptx` byte payload and emits a validated [`PageLayerTree`] alongside its explicit
/// [`SlideFeatureLossReport`].
pub fn render_pptx_to_page_layer_tree(
    bytes: &[u8],
    options: &SlideRenderOptions,
) -> Result<(PageLayerTree, SlideFeatureLossReport), ConsorsOfficeError> {
    let pres = open_pptx_oss_with_limits(
        bytes,
        &OssSlideLimits {
            max_group_depth: options.max_group_depth,
            max_table_rows: options.max_table_rows,
            max_table_cols: options.max_table_cols,
            max_table_cells: options.max_table_cells,
            ..OssSlideLimits::default()
        },
        options.document_id.clone(),
    )?;
    let tree = render_presentation_to_page_layer_tree(&pres, options)?;
    Ok((tree, pres.loss_report))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::font_layer::{FontResolutionTier, FontResolver, InstalledFontSet};
    use crate::paint_ir::{ColorRgba, PaintOp, RectPt};
    use crate::ZipArchiveCodec;

    #[test]
    fn emu_to_pt_converts_standard_slide_dimensions_exactly() {
        assert!((emu_to_pt(9_144_000) - 720.0).abs() < 1e-9);
        assert!((emu_to_pt(6_858_000) - 540.0).abs() < 1e-9);
        assert!((emu_to_pt(12_192_000) - 960.0).abs() < 1e-9);
    }

    #[test]
    fn opc_target_resolution_normalizes_relative_and_rejects_traversal() {
        assert_eq!(
            resolve_opc_target("ppt/slides/slide1.xml", "../slideLayouts/slideLayout1.xml")
                .expect("valid relative"),
            "ppt/slideLayouts/slideLayout1.xml"
        );
        assert_eq!(
            resolve_opc_target("ppt/presentation.xml", "/ppt/slides/slide2.xml")
                .expect("valid rooted"),
            "ppt/slides/slide2.xml"
        );
        assert!(matches!(
            resolve_opc_target("ppt/slides/slide1.xml", "../../../etc/passwd"),
            Err(ConsorsOfficeError::SecurityViolation(_))
        ));
        assert!(matches!(
            resolve_opc_target("ppt/slides/slide1.xml", "file:///etc/passwd"),
            Err(ConsorsOfficeError::SecurityViolation(_))
        ));
        assert!(matches!(
            resolve_opc_target("ppt/slides/slide1.xml", "..\\secret.xml"),
            Err(ConsorsOfficeError::SecurityViolation(_))
        ));
    }

    #[test]
    fn theme_parsing_resolves_colors_and_hangul_ea_fonts_through_font_resolver() {
        let theme_xml = r#"<?xml version="1.0" encoding="UTF-8"?>
<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="KoreanTheme">
  <a:themeElements>
    <a:clrScheme name="Custom">
      <a:dk1><a:srgbClr val="112233"/></a:dk1>
      <a:lt1><a:srgbClr val="FAFAFA"/></a:lt1>
      <a:accent1><a:srgbClr val="1D4ED8"/></a:accent1>
    </a:clrScheme>
    <a:fontScheme name="Custom">
      <a:majorFont>
        <a:latin typeface="Calibri"/>
        <a:ea typeface="맑은 고딕"/>
        <a:font script="Hang" typeface="맑은 고딕"/>
      </a:majorFont>
      <a:minorFont>
        <a:latin typeface="Calibri"/>
        <a:ea typeface="맑은 고딕"/>
      </a:minorFont>
    </a:fontScheme>
  </a:themeElements>
</a:theme>"#;

        let theme =
            style::parse_theme_xml(theme_xml, &OssSlideLimits::default()).expect("parse theme xml");
        assert_eq!(theme.colors.dk1, ColorRgba::rgb(0x11, 0x22, 0x33));
        assert_eq!(theme.colors.accent1, ColorRgba::rgb(0x1D, 0x4E, 0xD8));
        assert_eq!(
            theme.fonts.expand_typeface("+mj-ea", "한글 제목"),
            "맑은 고딕"
        );
        assert_eq!(theme.fonts.expand_typeface("+mj-lt", "Title"), "Calibri");

        let resolver = FontResolver::new(InstalledFontSet::new());
        let mut badges = Vec::new();
        let ko = resolve_run_font(
            &resolver,
            "맑은 고딕",
            24.0,
            700,
            false,
            theme.colors.dk1,
            &mut badges,
        );
        assert_eq!(ko.resolved_font, "Noto Sans KR");
        assert_eq!(badges.len(), 1);
        assert_eq!(badges[0].tier, FontResolutionTier::MetricCompatible);
    }

    #[test]
    fn group_affine_mapping_scales_and_translates_nested_shapes_accurately() {
        let pres = OssPresentation {
            document_id: Some("group-test".to_string()),
            slide_width_emu: DEFAULT_SLIDE_WIDTH_EMU,
            slide_height_emu: DEFAULT_SLIDE_HEIGHT_EMU,
            slides: vec![SlideModel {
                slide_id: 256,
                part_path: "ppt/slides/slide1.xml".to_string(),
                background: None,
                elements: vec![SlideElement::Group(GroupModel {
                    source_node_id: "slide:0:grp:2_0".to_string(),
                    byte_range: Some((0, 10)),
                    name: "OuterGroup".to_string(),
                    bbox_pt: RectPt::new(100.0, 50.0, 200.0, 100.0),
                    child_off_pt: (10.0, 20.0),
                    child_ext_pt: (100.0, 50.0), // 2x scale in both axes
                    depth: 1,
                    children: vec![SlideElement::Shape(ShapeModel {
                        source_node_id: "slide:0:grp:2_0:sp:3_0".to_string(),
                        byte_range: Some((10, 20)),
                        name: "ChildBox".to_string(),
                        placeholder: None,
                        bbox_pt: RectPt::new(20.0, 30.0, 40.0, 20.0),
                        geometry: ShapeGeometry::Rect,
                        fill: FillSpec::Solid {
                            color: ColorRgba::rgb(0x25, 0x63, 0xEB),
                        },
                        stroke: None,
                        paragraphs: vec![ParagraphModel {
                            level: 0,
                            align: TextAlign::Left,
                            bullet: None,
                            runs: vec![TextRunModel {
                                source_node_id: "slide:0:grp:2_0:sp:3_0:p0:r0".to_string(),
                                byte_range: Some((12, 18)),
                                text: "AffineChild".to_string(),
                                requested_font: "Calibri".to_string(),
                                font_size_pt: 14.0,
                                weight: 400,
                                italic: false,
                                color: ColorRgba::BLACK,
                            }],
                        }],
                        is_header_footer: false,
                    })],
                })],
                inherited_elements: Vec::new(),
                notes_text: Vec::new(),
            }],
            media: std::collections::HashMap::new(),
            loss_report: SlideFeatureLossReport::default(),
        };

        let tree = render_presentation_to_page_layer_tree(&pres, &SlideRenderOptions::default())
            .expect("render valid tree");
        let body = tree.pages[0]
            .layers
            .iter()
            .find(|l| l.kind == crate::paint_ir::PaintLayerKind::Body)
            .expect("body layer");
        let fill = body
            .ops
            .iter()
            .find_map(|op| match op {
                PaintOp::FillRect(f) => Some(f),
                _ => None,
            })
            .expect("child fill rect");
        // x = 100 + (20 - 10) * 2 = 120; y = 50 + (30 - 20) * 2 = 70; w = 80; h = 40
        assert!((fill.bbox_pt.x - 120.0).abs() < 1e-6);
        assert!((fill.bbox_pt.y - 70.0).abs() < 1e-6);
        assert!((fill.bbox_pt.width - 80.0).abs() < 1e-6);
        assert!((fill.bbox_pt.height - 40.0).abs() < 1e-6);
    }

    #[test]
    fn rejects_xxe_missing_rels_and_excessive_group_depth_fail_closed() {
        // 1. XXE DOCTYPE inside presentation.xml.
        let xxe_zip = ZipArchiveCodec::pack(&[(
            "ppt/presentation.xml".to_string(),
            br#"<?xml version="1.0"?><!DOCTYPE foo [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><p:presentation/>"#.to_vec(),
        )])
        .expect("pack xxe zip");
        assert!(matches!(
            open_pptx_oss(&xxe_zip),
            Err(ConsorsOfficeError::XxeOrExternalEntityDetected)
        ));

        // 2. Missing ppt/_rels/presentation.xml.rels when slide is referenced.
        let missing_rels_zip = ZipArchiveCodec::pack(&[(
            "ppt/presentation.xml".to_string(),
            br#"<?xml version="1.0"?><p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><p:sldIdLst><p:sldId id="256" r:id="rId1"/></p:sldIdLst></p:presentation>"#.to_vec(),
        )])
        .expect("pack missing rels");
        assert!(matches!(
            open_pptx_oss(&missing_rels_zip),
            Err(ConsorsOfficeError::CorruptedContainer(_))
        ));

        // 3. Excessive p:grpSp nesting depth fails closed.
        let mut nested = String::from(
            r#"<?xml version="1.0"?><p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:cSld><p:spTree>"#,
        );
        for _ in 0..40 {
            nested.push_str("<p:grpSp><p:grpSpPr/>");
        }
        for _ in 0..40 {
            nested.push_str("</p:grpSp>");
        }
        nested.push_str("</p:spTree></p:cSld></p:sld>");
        let deep_zip = ZipArchiveCodec::pack(&[
            (
                "ppt/presentation.xml".to_string(),
                br#"<?xml version="1.0"?><p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><p:sldIdLst><p:sldId id="256" r:id="rId1"/></p:sldIdLst></p:presentation>"#.to_vec(),
            ),
            (
                "ppt/_rels/presentation.xml.rels".to_string(),
                br#"<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/></Relationships>"#.to_vec(),
            ),
            ("ppt/slides/slide1.xml".to_string(), nested.into_bytes()),
        ])
        .expect("pack deep group zip");
        assert!(matches!(
            open_pptx_oss(&deep_zip),
            Err(ConsorsOfficeError::ResourceBudgetExceeded(_))
        ));
    }
}
