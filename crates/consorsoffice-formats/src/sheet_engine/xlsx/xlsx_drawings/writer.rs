//! Unified OOXML SpreadsheetDrawing (`xl/drawings/drawing*.xml`) writer supporting charts,
//! floating pictures, floating shapes, z-order, visibility, transforms, and `<xdr:grpSp>` groups.

use std::collections::HashMap;
use std::fmt::Write;

use super::group::{emit_group_anchor, plan_emit_units, DrawingIndexes, EmitUnit};
use super::{DRAWING_CONTENT_TYPE, DRAWING_REL_TYPE, IMAGE_REL_TYPE, REL_NS};
use crate::rich_image_writers::{docx_content_type_defaults, MediaParts};
use crate::sheet_styling::sheet_anchor_edit::AnchorEdit;
use crate::sheet_styling::sheet_chart::{validate_workbook_charts, SheetCellIndex, SheetChart};
use crate::sheet_styling::sheet_media_notes::{validate_workbook_sheet_images, SheetFloatingImage};
use crate::sheet_styling::sheet_object_arrange::{
    validate_workbook_object_arrange, SheetObjectArrange, SheetObjectTransform,
};
use crate::sheet_styling::sheet_row_offsets::SheetGrid;
use crate::sheet_styling::sheet_shapes::{
    emit_shape_anchor, shape_emu_box, validate_workbook_sheet_shapes,
};
use crate::sheet_styling::xlsx_charts::{build_chart_xml, CHART_CONTENT_TYPE, CHART_REL_TYPE};
use crate::sheet_styling::SheetStyling;
use crate::{ConsorsOfficeError, OdsUnpacked, XlsxFormulaCache, XmlSanitizer};

const VML_DRAWING_REL_TYPE: &str =
    "http://schemas.openxmlformats.org/officeDocument/2006/relationships/vmlDrawing";
const VML_NS: &str = concat!("urn:schemas-micro", "soft-com:vml");
const OFFICE_NS: &str = concat!("urn:schemas-micro", "soft-com:office:office");
const SHEET_VML_NS: &str = concat!("urn:schemas-micro", "soft-com:office:ex", "cel");

pub(super) type CellPoint = (u32, u32, u32, u32);

#[derive(Default)]
pub(crate) struct SheetDrawingPart {
    pub(crate) drawing_xml: String,
    pub(crate) picture_xml: String,
    pub(crate) legacy_hf_xml: String,
    pub(crate) rels: String,
}

/// Generates unified `xl/drawings/drawing*.xml`, `xl/charts/chart*.xml`, `xl/media/*`,
/// relationships, and content types for worksheet charts, pictures, and shapes.
pub(crate) struct DrawingWriter<'a> {
    sheets: &'a [OdsUnpacked],
    caches: &'a [XlsxFormulaCache],
    cell_index: SheetCellIndex<'a>,
    media: MediaParts,
    next_drawing_id: usize,
    next_chart_id: usize,
    next_vml_id: usize,
    has_hf_vml: bool,
    parts: Vec<(String, Vec<u8>)>,
    pub(crate) content_types: String,
}

impl<'a> DrawingWriter<'a> {
    pub(crate) fn new(
        sheets: &'a [OdsUnpacked],
        caches: &'a [XlsxFormulaCache],
        stylings: &[SheetStyling],
    ) -> Result<Self, ConsorsOfficeError> {
        validate_workbook_charts(stylings)?;
        validate_workbook_sheet_images(stylings)?;
        validate_workbook_sheet_shapes(stylings)?;
        validate_workbook_object_arrange(stylings)?;
        Ok(Self {
            sheets,
            caches,
            cell_index: SheetCellIndex::build(sheets),
            media: MediaParts::new(),
            next_drawing_id: 1,
            next_chart_id: 1,
            next_vml_id: 1,
            has_hf_vml: false,
            parts: Vec::new(),
            content_types: String::new(),
        })
    }

    pub(crate) fn default_content_types(&self) -> String {
        docx_content_type_defaults(&self.media)
    }

    pub(crate) fn has_header_footer_picture(&self) -> bool {
        self.has_hf_vml
    }

    pub(crate) fn into_parts(mut self) -> Vec<(String, Vec<u8>)> {
        self.parts.extend(self.media.into_entries());
        self.parts
    }

    pub(crate) fn add_sheet(
        &mut self,
        sheet_name: &str,
        styling: Option<&SheetStyling>,
    ) -> Result<SheetDrawingPart, ConsorsOfficeError> {
        let charts = styling.map_or(&[][..], |st| &st.charts[..]);
        let images = styling.map_or(&[][..], |st| &st.images[..]);
        let shapes = styling.map_or(&[][..], |st| &st.shapes[..]);
        let background = styling.and_then(|st| st.background.as_ref());
        let (picture_xml, bg_rel) = if let Some(bg) = background {
            let media_ref = self.media.add("xl/media", bg);
            let rel_target = media_ref
                .path
                .strip_prefix("xl/")
                .unwrap_or(&media_ref.path);
            (
                format!("<picture xmlns:r=\"{REL_NS}\" r:id=\"rIdBg1\"/>"),
                format!(
                    "<Relationship Id=\"rIdBg1\" Type=\"{IMAGE_REL_TYPE}\" Target=\"../{rel_target}\"/>"
                ),
            )
        } else {
            (String::new(), String::new())
        };
        let hf = styling.and_then(|st| st.page.header_footer.as_ref());
        let hf_pictures = hf.map(|h| &h.pictures).filter(|p| !p.is_empty());
        let mut legacy_hf_xml = String::new();
        let mut hf_rel = String::new();
        if let Some(pictures) = hf_pictures {
            let v = self.next_vml_id;
            self.next_vml_id += 1;
            self.has_hf_vml = true;
            let shape_map_id = self.sheets.len().saturating_add(v);
            let shape_id_base = shape_map_id.saturating_mul(1024);
            let mut shapes = Vec::with_capacity(pictures.len());
            let mut vml_rels = String::from(
                "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>                 <Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\">",
            );
            for (i, (slot, picture)) in pictures.iter().enumerate() {
                let media_ref = self.media.add("xl/media", &picture.image);
                let media_target = media_ref
                    .path
                    .strip_prefix("xl/")
                    .unwrap_or(&media_ref.path);
                let rel_id = format!("rId{}", i + 1);
                let _ = write!(
                    vml_rels,
                    "<Relationship Id=\"{rel_id}\" Type=\"{IMAGE_REL_TYPE}\" Target=\"../{media_target}\"/>"
                );
                shapes.push(HeaderFooterVmlShape {
                    image: &picture.image,
                    brightness: picture.brightness,
                    shape_id: slot.shape_id(),
                    rel_id,
                    spid: shape_id_base.saturating_add(i + 1),
                    z_index: i + 1,
                });
            }
            vml_rels.push_str("</Relationships>");
            let vml = build_header_footer_vml(shape_map_id, &shapes);
            XmlSanitizer::validate_safe_xml(&vml)?;
            let vml_path = format!("xl/drawings/vmlDrawingHF{v}.vml");
            XmlSanitizer::validate_safe_xml(&vml_rels)?;
            self.parts.push((vml_path.clone(), vml.into_bytes()));
            self.parts.push((
                format!("xl/drawings/_rels/vmlDrawingHF{v}.vml.rels"),
                vml_rels.into_bytes(),
            ));
            legacy_hf_xml = format!("<legacyDrawingHF xmlns:r=\"{REL_NS}\" r:id=\"rIdHF1\"/>");
            hf_rel = format!(
                "<Relationship Id=\"rIdHF1\" Type=\"{VML_DRAWING_REL_TYPE}\" Target=\"../drawings/vmlDrawingHF{v}.vml\"/>"
            );
        }
        if charts.is_empty() && images.is_empty() && shapes.is_empty() {
            return Ok(SheetDrawingPart {
                drawing_xml: String::new(),
                picture_xml,
                legacy_hf_xml,
                rels: format!("{bg_rel}{hf_rel}"),
            });
        }
        let grid = styling.map_or_else(SheetGrid::plain, SheetGrid::of);
        let d = self.next_drawing_id;
        self.next_drawing_id += 1;

        let mut drawing_xml = String::with_capacity(
            512 + (charts.len() + images.len() + shapes.len()).saturating_mul(512),
        );
        drawing_xml.push_str(
            "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\
             <xdr:wsDr xmlns:xdr=\"http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing\" \
             xmlns:a=\"http://schemas.openxmlformats.org/drawingml/2006/main\">",
        );
        let mut drawing_rels =
            String::with_capacity(256 + (charts.len() + images.len()).saturating_mul(160));
        drawing_rels.push_str(
            "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\
             <Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\">",
        );

        let mut r_num = 0usize;
        let mut shape_id = 0usize;
        let default_arrange = SheetObjectArrange::default();
        let arrange = styling.map_or(&default_arrange, |st| &st.object_arrange);

        let mut media_rids: HashMap<usize, usize> = HashMap::new();
        let mut image_rids: Vec<usize> = Vec::with_capacity(images.len());
        for img in images {
            let media_ref = self.media.add("xl/media", &img.image);
            let img_rid = if let Some(&existing) = media_rids.get(&media_ref.part) {
                existing
            } else {
                r_num += 1;
                media_rids.insert(media_ref.part, r_num);
                let rel_target = media_ref
                    .path
                    .strip_prefix("xl/")
                    .unwrap_or(&media_ref.path);
                let _ = write!(
                    drawing_rels,
                    "<Relationship Id=\"rId{r_num}\" Type=\"{IMAGE_REL_TYPE}\" Target=\"../{rel_target}\"/>"
                );
                r_num
            };
            image_rids.push(img_rid);
        }

        let indexes = DrawingIndexes::new(charts, images, shapes, arrange);
        for unit in plan_emit_units(charts, images, shapes, arrange, &indexes) {
            match unit {
                EmitUnit::Chart(ci) => {
                    let chart = &charts[ci];
                    let c = self.next_chart_id;
                    self.next_chart_id += 1;
                    r_num += 1;
                    shape_id += 1;
                    emit_chart_anchor(
                        &mut drawing_xml,
                        chart,
                        shape_id,
                        r_num,
                        &grid,
                        arrange.is_hidden(&chart.id),
                    );
                    let _ = write!(
                        drawing_rels,
                        "<Relationship Id=\"rId{r_num}\" Type=\"{CHART_REL_TYPE}\" Target=\"../charts/chart{c}.xml\"/>"
                    );
                    let _ = write!(
                        self.content_types,
                        "<Override PartName=\"/xl/charts/chart{c}.xml\" ContentType=\"{CHART_CONTENT_TYPE}\"/>"
                    );
                    let chart_xml = build_chart_xml(
                        chart,
                        sheet_name,
                        self.sheets,
                        self.caches,
                        &self.cell_index,
                    );
                    XmlSanitizer::validate_safe_xml(&chart_xml)?;
                    self.parts
                        .push((format!("xl/charts/chart{c}.xml"), chart_xml.into_bytes()));
                }
                EmitUnit::Image(ii) => {
                    let img = &images[ii];
                    shape_id += 1;
                    emit_picture_anchor(
                        &mut drawing_xml,
                        img,
                        shape_id,
                        image_rids[ii],
                        &grid,
                        arrange.is_hidden(&img.id),
                        arrange.transform_of(&img.id),
                    );
                }
                EmitUnit::Shape(si) => {
                    let shape = &shapes[si];
                    shape_id += 1;
                    emit_shape_anchor(
                        &mut drawing_xml,
                        shape,
                        shape_id,
                        &grid,
                        arrange.is_hidden(&shape.id),
                        arrange.transforms.get(&shape.id).copied(),
                    );
                }
                EmitUnit::Group(gid) => {
                    emit_group_anchor(
                        &mut drawing_xml,
                        gid,
                        images,
                        &image_rids,
                        shapes,
                        arrange,
                        &grid,
                        &mut shape_id,
                        &indexes,
                    );
                }
            }
        }

        drawing_xml.push_str("</xdr:wsDr>");
        drawing_rels.push_str("</Relationships>");
        XmlSanitizer::validate_safe_xml(&drawing_xml)?;
        XmlSanitizer::validate_safe_xml(&drawing_rels)?;
        self.parts.push((
            format!("xl/drawings/drawing{d}.xml"),
            drawing_xml.into_bytes(),
        ));
        self.parts.push((
            format!("xl/drawings/_rels/drawing{d}.xml.rels"),
            drawing_rels.into_bytes(),
        ));
        let _ = write!(
            self.content_types,
            "<Override PartName=\"/xl/drawings/drawing{d}.xml\" ContentType=\"{DRAWING_CONTENT_TYPE}\"/>"
        );
        Ok(SheetDrawingPart {
            drawing_xml: format!("<drawing xmlns:r=\"{REL_NS}\" r:id=\"rIdD1\"/>"),
            picture_xml,
            legacy_hf_xml,
            rels: format!(
                "<Relationship Id=\"rIdD1\" Type=\"{DRAWING_REL_TYPE}\" Target=\"../drawings/drawing{d}.xml\"/>{bg_rel}{hf_rel}"
            ),
        })
    }
}

struct HeaderFooterVmlShape<'a> {
    image: &'a crate::rich_image::RichImage,
    brightness: i16,
    shape_id: &'static str,
    rel_id: String,
    spid: usize,
    z_index: usize,
}

fn build_header_footer_vml(shape_map_id: usize, shapes: &[HeaderFooterVmlShape<'_>]) -> String {
    let mut out = format!(
        "<xml xmlns:v=\"{VML_NS}\" xmlns:o=\"{OFFICE_NS}\" xmlns:x=\"{SHEET_VML_NS}\">\
         <o:shapelayout v:ext=\"edit\"><o:idmap v:ext=\"edit\" data=\"{shape_map_id}\"/></o:shapelayout>\
         <v:shapetype id=\"_x0000_t75\" coordsize=\"21600,21600\" o:spt=\"75\" o:preferrelative=\"t\" \
         path=\"m@4@5l@4@11@9@11@9@5xe\" filled=\"f\" stroked=\"f\">\
         <v:stroke joinstyle=\"miter\"/><v:formulas>\
         <v:f eqn=\"if lineDrawn pixelLineWidth 0\"/><v:f eqn=\"sum @0 1 0\"/>\
         <v:f eqn=\"sum 0 0 @1\"/><v:f eqn=\"prod @2 1 2\"/>\
         <v:f eqn=\"prod @3 21600 pixelWidth\"/><v:f eqn=\"prod @3 21600 pixelHeight\"/>\
         <v:f eqn=\"sum @0 0 1\"/><v:f eqn=\"prod @6 1 2\"/>\
         <v:f eqn=\"prod @7 21600 pixelWidth\"/><v:f eqn=\"sum @8 21600 0\"/>\
         <v:f eqn=\"prod @7 21600 pixelHeight\"/><v:f eqn=\"sum @10 21600 0\"/></v:formulas>\
         <v:path o:extrusionok=\"f\" gradientshapeok=\"t\" o:connecttype=\"rect\"/>\
         <o:lock v:ext=\"edit\" aspectratio=\"t\"/></v:shapetype>"
    );
    for shape in shapes {
        let (w_emu, h_emu) = shape.image.display_emu();
        let w_pt = w_emu as f64 / 12_700.0;
        let h_pt = h_emu as f64 / 12_700.0;
        let blacklevel = if shape.brightness == 0 {
            String::new()
        } else {
            let value = (f64::from(shape.brightness) * 65_536.0 / 200.0).round() as i32;
            format!(" o:blacklevel=\"{value}f\"")
        };
        let _ = write!(
            out,
            "<v:shape id=\"{id}\" o:spid=\"_x0000_s{spid}\" type=\"#_x0000_t75\" \
             style=\"position:absolute;margin-left:0;margin-top:0;width:{w_pt:.2}pt;height:{h_pt:.2}pt;z-index:{z}\">\
             <v:imagedata o:relid=\"{rel}\" o:title=\"\"{blacklevel}/><o:lock v:ext=\"edit\" rotation=\"t\"/></v:shape>",
            id = shape.shape_id,
            spid = shape.spid,
            z = shape.z_index,
            rel = shape.rel_id,
        );
    }
    out.push_str("</xml>");
    out
}

fn emit_chart_anchor(
    drawing_xml: &mut String,
    chart: &SheetChart,
    shape_id: usize,
    r_num: usize,
    grid: &SheetGrid<'_>,
    hidden: bool,
) {
    let (fc, fr, fce, fre, tc, tr, tce, tre) = chart.anchor.effective_two_cell(grid);
    write_two_cell_bounds(
        drawing_xml,
        chart.anchor.edit_as,
        (fc, fr, fce, fre),
        (tc, tr, tce, tre),
    );
    let hidden_attr = if hidden { " hidden=\"1\"" } else { "" };
    let descr_attr = if chart.alt.is_empty() {
        String::new()
    } else {
        format!(" descr=\"{}\"", XmlSanitizer::escape(&chart.alt))
    };
    let _ = write!(
        drawing_xml,
        "<xdr:graphicFrame macro=\"\">\
         <xdr:nvGraphicFramePr><xdr:cNvPr id=\"{shape_id}\" name=\"{}\"{descr_attr}{hidden_attr}/><xdr:cNvGraphicFramePr/></xdr:nvGraphicFramePr>\
         <xdr:xfrm><a:off x=\"0\" y=\"0\"/><a:ext cx=\"0\" cy=\"0\"/></xdr:xfrm>\
         <xdr:graphic><a:graphicData uri=\"http://schemas.openxmlformats.org/drawingml/2006/chart\">\
         <c:chart xmlns:c=\"http://schemas.openxmlformats.org/drawingml/2006/chart\" xmlns:r=\"{REL_NS}\" r:id=\"rId{r_num}\"/>\
         </a:graphicData></xdr:graphic></xdr:graphicFrame><xdr:clientData/></xdr:twoCellAnchor>",
        XmlSanitizer::escape(&chart.id),
    );
}

pub(super) fn emit_picture_el(
    drawing_xml: &mut String,
    img: &SheetFloatingImage,
    shape_id: usize,
    img_rid: usize,
    (x_emu, y_emu, w_emu, h_emu): (u64, u64, u64, u64),
    hidden: bool,
    tf: SheetObjectTransform,
) {
    let pic_name = if img.name.trim().is_empty() {
        img.id.as_str()
    } else {
        img.name.as_str()
    };
    let descr_attr = if img.alt.is_empty() {
        String::new()
    } else {
        format!(" descr=\"{}\"", XmlSanitizer::escape(&img.alt))
    };
    let hidden_attr = if hidden { " hidden=\"1\"" } else { "" };
    let mut xfrm_attrs = String::new();
    if !tf.rot_deg.is_multiple_of(360) {
        let _ = write!(
            xfrm_attrs,
            " rot=\"{}\"",
            u64::from(tf.rot_deg % 360) * 60_000
        );
    }
    if tf.flip_h {
        xfrm_attrs.push_str(" flipH=\"1\"");
    }
    if tf.flip_v {
        xfrm_attrs.push_str(" flipV=\"1\"");
    }
    let _ = write!(
        drawing_xml,
        "<xdr:pic><xdr:nvPicPr>\
         <xdr:cNvPr id=\"{shape_id}\" name=\"{}\"{descr_attr}{hidden_attr}/>\
         <xdr:cNvPicPr><a:picLocks noChangeAspect=\"1\"/></xdr:cNvPicPr></xdr:nvPicPr>\
         <xdr:blipFill><a:blip xmlns:r=\"{REL_NS}\" r:embed=\"rId{img_rid}\"/>\
         <a:stretch><a:fillRect/></a:stretch></xdr:blipFill>\
         <xdr:spPr><a:xfrm{xfrm_attrs}><a:off x=\"{x_emu}\" y=\"{y_emu}\"/><a:ext cx=\"{w_emu}\" cy=\"{h_emu}\"/></a:xfrm>\
         <a:prstGeom prst=\"rect\"><a:avLst/></a:prstGeom></xdr:spPr></xdr:pic>",
        XmlSanitizer::escape(pic_name),
    );
}

fn emit_picture_anchor(
    drawing_xml: &mut String,
    img: &SheetFloatingImage,
    shape_id: usize,
    img_rid: usize,
    grid: &SheetGrid<'_>,
    hidden: bool,
    tf: SheetObjectTransform,
) {
    let ((fc, fr, fce, fre, tc, tr, tce, tre), emu_box) = shape_emu_box(&img.anchor, grid);
    write_two_cell_bounds(
        drawing_xml,
        img.anchor.edit_as,
        (fc, fr, fce, fre),
        (tc, tr, tce, tre),
    );
    emit_picture_el(drawing_xml, img, shape_id, img_rid, emu_box, hidden, tf);
    drawing_xml.push_str("<xdr:clientData/></xdr:twoCellAnchor>");
}

pub(super) fn write_two_cell_bounds(
    out: &mut String,
    edit_as: AnchorEdit,
    (fc, fr, fce, fre): CellPoint,
    (tc, tr, tce, tre): CellPoint,
) {
    let edit_attr = match edit_as {
        AnchorEdit::TwoCell => String::new(),
        other => format!(" editAs=\"{}\"", other.as_str()),
    };
    let _ = write!(
        out,
        "<xdr:twoCellAnchor{edit_attr}>\
         <xdr:from><xdr:col>{fc}</xdr:col><xdr:colOff>{fce}</xdr:colOff>\
         <xdr:row>{fr}</xdr:row><xdr:rowOff>{fre}</xdr:rowOff></xdr:from>\
         <xdr:to><xdr:col>{tc}</xdr:col><xdr:colOff>{tce}</xdr:colOff>\
         <xdr:row>{tr}</xdr:row><xdr:rowOff>{tre}</xdr:rowOff></xdr:to>"
    );
}
