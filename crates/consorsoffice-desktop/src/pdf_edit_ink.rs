//! ISO 32000-1 §12.5.6.13 freehand `/Subtype /Ink` PDF annotation writer (PD-262).
//!
//! Three-step reuse check: (1) `pdf-writer` 0.12 (MIT OR Apache-2.0, already in the workspace)
//! writes annotation dictionaries, Form XObjects, and content streams; (2) `pdf_edit_overlay`
//! supplies [`upright_matrix`] and fail-closed stroke validation (`parse_ink_strokes`); (3) this
//! module maps top-left UI viewport points to bottom-left PDF page coordinates and emits both
//! `/Subtype /Ink` + `/InkList` + `/C` + `/BS << /W ... >>` + `/F 4` and a self-contained
//! `/AP << /N ... >>` Form XObject so `hayro` and every PDF viewer render ink strokes cleanly.

use crate::pdf_edit_budget::MAX_TOTAL_ANNOTS;
use crate::pdf_edit_overlay::upright_matrix;
use crate::pdf_edit_preserve::too_many_annots;
use crate::pdf_edit_wire::WireInkStroke;
use pdf_writer::types::{AnnotationFlags, LineCapStyle, LineJoinStyle};
use pdf_writer::{Chunk, Content, Finish, Name as WName, Rect, Ref};

const MIN_EFFECTIVE_LINE_WIDTH_PT: f32 = 0.5;
const MAX_EFFECTIVE_LINE_WIDTH_PT: f32 = 72.0;

#[derive(Debug, PartialEq)]
pub(crate) struct MappedInkStroke {
    pub rect: [f32; 4],
    pub points: Vec<[f32; 2]>,
    pub color: [f32; 3],
    pub line_width: f32,
}

/// Maps a validated [`WireInkStroke`] from top-left UI viewport coordinates into PDF page space
/// (bottom-left origin, respecting page `/Rotate` and optional crop-box `origin_offset`).
pub(crate) fn map_stroke_to_page(
    stroke: &WireInkStroke,
    page_width: f32,
    page_height: f32,
    rotate: u16,
    origin_offset: (f32, f32),
) -> Result<MappedInkStroke, String> {
    if !page_width.is_finite()
        || page_width <= 0.0
        || !page_height.is_finite()
        || page_height <= 0.0
        || !origin_offset.0.is_finite()
        || !origin_offset.1.is_finite()
        || stroke.points.is_empty()
    {
        return Err("잉크 주석의 쪽 좌표를 계산할 수 없습니다.".to_string());
    }
    let (shown_w, shown_h) = if rotate % 180 == 90 {
        (page_height, page_width)
    } else {
        (page_width, page_height)
    };
    let scale_x = stroke.view_width.map_or(1.0, |vw| shown_w / vw);
    let scale_y = stroke.view_height.map_or(1.0, |vh| shown_h / vh);
    if !scale_x.is_finite() || scale_x <= 0.0 || !scale_y.is_finite() || scale_y <= 0.0 {
        return Err("잉크 주석의 화면 비율이 올바르지 않습니다.".to_string());
    }
    let width_scale = match (stroke.view_width, stroke.view_height) {
        (Some(_), Some(_)) => (scale_x + scale_y) * 0.5,
        (Some(_), None) => scale_x,
        (None, Some(_)) => scale_y,
        (None, None) => 1.0,
    };
    let line_width = (stroke.width * width_scale)
        .clamp(MIN_EFFECTIVE_LINE_WIDTH_PT, MAX_EFFECTIVE_LINE_WIDTH_PT);
    if !line_width.is_finite() || line_width <= 0.0 {
        return Err("잉크 주석의 선 굵기가 올바르지 않습니다.".to_string());
    }

    let m = upright_matrix(rotate, page_width, page_height);
    let mut points = Vec::with_capacity(stroke.points.len());
    let (mut min_x, mut min_y) = (f32::INFINITY, f32::INFINITY);
    let (mut max_x, mut max_y) = (f32::NEG_INFINITY, f32::NEG_INFINITY);
    for &[sx, sy] in &stroke.points {
        let ux = sx * scale_x;
        let uy = shown_h - sy * scale_y;
        let px = m[0] * ux + m[2] * uy + m[4] + origin_offset.0;
        let py = m[1] * ux + m[3] * uy + m[5] + origin_offset.1;
        if !px.is_finite() || !py.is_finite() {
            return Err("잉크 주석 좌표가 PDF 범위를 벗어났습니다.".to_string());
        }
        min_x = min_x.min(px);
        min_y = min_y.min(py);
        max_x = max_x.max(px);
        max_y = max_y.max(py);
        points.push([px, py]);
    }

    let pad = (line_width * 0.5 + 1.0).max(1.0);
    let rect = [min_x - pad, min_y - pad, max_x + pad, max_y + pad];
    if !rect.iter().all(|v| v.is_finite()) {
        return Err("잉크 주석 영역이 PDF 범위를 벗어났습니다.".to_string());
    }
    let color = [
        f32::from(stroke.color_rgb[0]) / 255.0,
        f32::from(stroke.color_rgb[1]) / 255.0,
        f32::from(stroke.color_rgb[2]) / 255.0,
    ];
    Ok(MappedInkStroke {
        rect,
        points,
        color,
        line_width,
    })
}

fn ink_appearance_stream(mapped: &MappedInkStroke) -> Vec<u8> {
    let mut content = Content::new();
    content
        .set_stroke_rgb(mapped.color[0], mapped.color[1], mapped.color[2])
        .set_line_width(mapped.line_width)
        .set_line_cap(LineCapStyle::RoundCap)
        .set_line_join(LineJoinStyle::RoundJoin);
    let [x0, y0] = mapped.points[0];
    content.move_to(x0, y0);
    if mapped.points.len() == 1 {
        content.line_to(x0, y0);
    } else {
        for &[x, y] in &mapped.points[1..] {
            content.line_to(x, y);
        }
    }
    content.stroke();
    content.finish().to_vec()
}

/// Writes ISO 32000-1 `/Subtype /Ink` annotations and `/AP << /N ... >>` Form XObjects for one
/// page into `out`, returning the indirect annotation references in order.
#[expect(
    clippy::too_many_arguments,
    reason = "PDF ink writer takes target chunk, geometry, and annotation budget explicitly"
)]
pub(crate) fn write_page_ink_annotations(
    out: &mut Chunk,
    next: &mut Ref,
    strokes: &[&WireInkStroke],
    page_width: f32,
    page_height: f32,
    rotate: u16,
    origin_offset: (f32, f32),
    page_ref: Ref,
    total_annots: &mut usize,
) -> Result<Vec<Ref>, String> {
    let mut refs = Vec::with_capacity(strokes.len());
    for stroke in strokes {
        *total_annots += 1;
        if *total_annots > MAX_TOTAL_ANNOTS {
            return Err(too_many_annots());
        }
        let mapped = map_stroke_to_page(stroke, page_width, page_height, rotate, origin_offset)?;
        let (annot_ref, ap_ref) = (next.bump(), next.bump());
        let stream_bytes = ink_appearance_stream(&mapped);
        {
            let mut form = out.form_xobject(ap_ref, &stream_bytes);
            form.bbox(Rect::new(
                mapped.rect[0],
                mapped.rect[1],
                mapped.rect[2],
                mapped.rect[3],
            ));
            form.finish();
        }
        let mut annot = out.annotation(annot_ref);
        annot.pair(WName(b"Subtype"), WName(b"Ink"));
        annot
            .rect(Rect::new(
                mapped.rect[0],
                mapped.rect[1],
                mapped.rect[2],
                mapped.rect[3],
            ))
            .color_rgb(mapped.color[0], mapped.color[1], mapped.color[2])
            .flags(AnnotationFlags::PRINT)
            .page(page_ref);
        annot.border_style().width(mapped.line_width);
        {
            let mut ink_list = annot.insert(WName(b"InkList")).array();
            let mut path_arr = ink_list.push().array();
            for &[x, y] in &mapped.points {
                path_arr.item(x);
                path_arr.item(y);
            }
            path_arr.finish();
            ink_list.finish();
        }
        annot.appearance().normal().stream(ap_ref);
        annot.finish();
        refs.push(annot_ref);
    }
    Ok(refs)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::pdf_edit_budget::{
        MAX_INK_COORD, MAX_INK_POINTS_PER_STROKE, MAX_INK_STROKES, MAX_INK_TOTAL_POINTS,
    };
    use crate::pdf_edit_build::build;
    use crate::pdf_edit_fixtures::{deadline, hand_written_with_xref};
    use crate::pdf_edit_inspect::open_pdf;
    use crate::pdf_edit_overlay::{parse_ink_color, parse_ink_strokes, Overlay};
    use crate::pdf_edit_wire::{OverlayKind, PagePlan};
    use crate::pdf_first_page::render_page_png_at_dpi;
    use hayro_syntax::object::{Array, Dict, Name, Number, Stream};
    use pdf_writer::Pdf;
    use std::sync::Arc;

    fn blank_pdf(width: f32, height: f32) -> Vec<u8> {
        let mut pdf = Pdf::new();
        let mut next = Ref::new(1);
        let (catalog, tree, page_ref, content_ref) =
            (next.bump(), next.bump(), next.bump(), next.bump());
        pdf.catalog(catalog).pages(tree);
        pdf.pages(tree).count(1).kids([page_ref]);
        pdf.stream(content_ref, b"");
        pdf.page(page_ref)
            .media_box(Rect::new(0.0, 0.0, width, height))
            .parent(tree)
            .contents(content_ref);
        pdf.finish()
    }

    fn tagged_signed_blank_pdf() -> Vec<u8> {
        let objs = vec![
            (
                1,
                "<< /Type /Catalog /Pages 2 0 R /StructTreeRoot 5 0 R \
                 /MarkInfo << /Marked true >> /AcroForm << /Fields [6 0 R] /SigFlags 3 >> >>"
                    .to_string(),
            ),
            (2, "<< /Type /Pages /Kids [3 0 R] /Count 1 >>".to_string()),
            (
                3,
                "<< /Type /Page /Parent 2 0 R /MediaBox [50 100 350 500] \
                 /CropBox [50 100 350 500] /StructParents 0 /Contents 4 0 R /Annots [6 0 R] >>"
                    .to_string(),
            ),
            (4, "<< /Length 0 >>\nstream\n\nendstream".to_string()),
            (
                5,
                "<< /Type /StructTreeRoot /ParentTree << /Nums [0 [7 0 R]] >> /K 7 0 R >>"
                    .to_string(),
            ),
            (
                6,
                "<< /Type /Annot /Subtype /Widget /FT /Sig /T (Sign1) \
                 /Rect [60 110 140 140] /V << /Type /Sig /ByteRange [0 10 20 30] /Contents <0011> >> >>"
                    .to_string(),
            ),
            (
                7,
                "<< /Type /StructElem /S /P /P 5 0 R /Pg 3 0 R >>".to_string(),
            ),
        ];
        hand_written_with_xref(&objs, "")
    }

    fn no_overlay(_: f32, _: f32, _: OverlayKind) -> Result<Vec<u8>, String> {
        Err("no overlay expected".to_string())
    }

    fn count_red_pixels(png: &[u8]) -> usize {
        let img = image::load_from_memory_with_format(png, image::ImageFormat::Png)
            .expect("valid PNG")
            .to_rgba8();
        img.pixels()
            .filter(|p| p.0[0] > 180 && p.0[1] < 100 && p.0[2] < 100)
            .count()
    }

    fn count_non_white_pixels(png: &[u8]) -> usize {
        let img = image::load_from_memory_with_format(png, image::ImageFormat::Png)
            .expect("valid PNG")
            .to_rgba8();
        img.pixels()
            .filter(|p| p.0[0] < 245 || p.0[1] < 245 || p.0[2] < 245)
            .count()
    }

    fn assert_has_ink_annot_and_ap(pdf_bytes: &[u8], expected_ink_count: usize) {
        let pdf = open_pdf(&Arc::new(pdf_bytes.to_vec())).expect("reopen output PDF");
        let page = pdf.pages().first().expect("page 1");
        let annots = page
            .raw()
            .get::<Array<'_>>(b"Annots")
            .expect("Annots array");
        let mut ink_count = 0usize;
        for annot in annots.iter::<Dict<'_>>() {
            if annot.get::<Name<'_>>(b"Subtype").as_ref().map(Name::as_str) != Some("Ink") {
                continue;
            }
            ink_count += 1;
            let rect = annot.get::<Array<'_>>(b"Rect").expect("Rect");
            assert_eq!(rect.iter::<Number>().count(), 4);
            let ink_list = annot.get::<Array<'_>>(b"InkList").expect("InkList");
            let first_path = ink_list
                .iter::<Array<'_>>()
                .next()
                .expect("InkList inner path");
            let coords: Vec<f32> = first_path.iter::<Number>().map(|n| n.as_f32()).collect();
            assert!(!coords.is_empty() && coords.len().is_multiple_of(2));
            let color = annot.get::<Array<'_>>(b"C").expect("Color /C");
            assert_eq!(color.iter::<Number>().count(), 3);
            let bs = annot.get::<Dict<'_>>(b"BS").expect("BorderStyle /BS");
            assert!(bs.get::<Number>(b"W").expect("/BS /W").as_f32() > 0.0);
            assert_eq!(annot.get::<u32>(b"F"), Some(4));
            let ap = annot.get::<Dict<'_>>(b"AP").expect("/AP dict");
            let ap_stream = ap.get::<Stream<'_>>(b"N").expect("/AP /N stream");
            let decoded = ap_stream.decoded().expect("decode /AP /N");
            let op_text = String::from_utf8_lossy(&decoded);
            assert!(op_text.contains("RG"), "stroke color op: {op_text}");
            assert!(op_text.contains("1 J"), "round cap op: {op_text}");
            assert!(op_text.contains("1 j"), "round join op: {op_text}");
            assert!(
                op_text.lines().any(|line| line.trim() == "S"),
                "stroke op: {op_text}"
            );
        }
        assert_eq!(ink_count, expected_ink_count);
    }

    #[test]
    fn rewrite_save_writes_ink_annotation_ap_and_hayro_renders_ink_pixels() {
        let orig = blank_pdf(595.0, 842.0);
        let (orig_png, _, _) =
            render_page_png_at_dpi(&Arc::new(orig.clone()), None, 0, 72, 1024, &deadline())
                .expect("render blank source");
        assert_eq!(count_non_white_pixels(&orig_png), 0, "source must be blank");

        let stroke = WireInkStroke {
            page: 1,
            color_rgb: [220, 38, 38],
            width: 8.0,
            points: vec![[80.0, 120.0], [260.0, 220.0], [420.0, 140.0]],
            view_width: Some(595.0),
            view_height: Some(842.0),
        };
        let overlay = Overlay {
            ink_strokes: vec![stroke],
            ..Default::default()
        };
        let built = build(
            &[Arc::new(orig)],
            &[PagePlan {
                source: 0,
                index: 0,
                turn: 0,
            }],
            &overlay,
            &mut no_overlay,
            &deadline(),
        )
        .expect("rewrite build with ink");

        let raw_text = String::from_utf8_lossy(&built.bytes);
        assert!(raw_text.contains("/Subtype /Ink"));
        assert!(raw_text.contains("/InkList"));
        assert!(raw_text.contains("/AP"));
        assert_has_ink_annot_and_ap(&built.bytes, 1);

        let (saved_png, _, _) = render_page_png_at_dpi(
            &Arc::new(built.bytes.clone()),
            None,
            0,
            72,
            1024,
            &deadline(),
        )
        .expect("render saved PDF");
        let red_px = count_red_pixels(&saved_png);
        assert!(
            red_px > 50,
            "expected visible red ink pixels in hayro rasterization, got {red_px}"
        );

        // Round-trip re-save through full rewrite preserves the /Subtype /Ink via pdf_edit_annots.
        let resaved = build(
            &[Arc::new(built.bytes)],
            &[PagePlan {
                source: 0,
                index: 0,
                turn: 0,
            }],
            &Overlay::default(),
            &mut no_overlay,
            &deadline(),
        )
        .expect("round-trip rewrite preserves ink");
        assert!(resaved.warnings.is_empty(), "{:?}", resaved.warnings);
        assert_has_ink_annot_and_ap(&resaved.bytes, 1);
    }

    #[test]
    fn incremental_save_writes_ink_annotation_ap_and_hayro_renders_ink_pixels() {
        let orig = tagged_signed_blank_pdf();
        let (orig_png, _, _) =
            render_page_png_at_dpi(&Arc::new(orig.clone()), None, 0, 72, 1024, &deadline())
                .expect("render tagged signed source");
        assert_eq!(count_red_pixels(&orig_png), 0, "source has no red ink");

        let stroke = WireInkStroke {
            page: 1,
            color_rgb: [220, 38, 38],
            width: 8.0,
            points: vec![[40.0, 60.0], [180.0, 200.0], [260.0, 120.0]],
            view_width: Some(300.0),
            view_height: Some(400.0),
        };
        let overlay = Overlay {
            ink_strokes: vec![stroke],
            ..Default::default()
        };
        let built = build(
            &[Arc::new(orig.clone())],
            &[PagePlan {
                source: 0,
                index: 0,
                turn: 0,
            }],
            &overlay,
            &mut no_overlay,
            &deadline(),
        )
        .expect("incremental build with ink");

        // Original byte prefix preserved verbatim (true ISO 32000-1 incremental update).
        assert_eq!(&built.bytes[..orig.len()], orig.as_slice());
        assert!(
            built.warnings.iter().any(|w| w.contains("전자서명")),
            "signed incremental visual edit warns: {:?}",
            built.warnings
        );
        let suffix = String::from_utf8_lossy(&built.bytes[orig.len()..]);
        assert!(suffix.contains("/Subtype /Ink"));
        assert!(suffix.contains("/InkList"));
        assert!(suffix.contains("/AP"));
        assert_has_ink_annot_and_ap(&built.bytes, 1);

        let (saved_png, _, _) =
            render_page_png_at_dpi(&Arc::new(built.bytes), None, 0, 72, 1024, &deadline())
                .expect("render incremental saved PDF");
        let red_px = count_red_pixels(&saved_png);
        assert!(
            red_px > 50,
            "expected visible red ink pixels in incremental hayro render, got {red_px}"
        );
    }

    #[test]
    fn single_point_and_rotated_viewport_mapping_produce_valid_coordinates() {
        let stroke = WireInkStroke {
            page: 1,
            color_rgb: [37, 99, 235],
            width: 4.0,
            points: vec![[100.0, 50.0]],
            view_width: Some(400.0),
            view_height: Some(200.0),
        };
        // Unrotated 200x100 page: scale_x = 0.5, scale_y = 0.5 -> ux=50, uy=100 - 25 = 75
        let mapped = map_stroke_to_page(&stroke, 200.0, 100.0, 0, (10.0, 20.0)).unwrap();
        assert!((mapped.points[0][0] - 60.0).abs() < 1e-3);
        assert!((mapped.points[0][1] - 95.0).abs() < 1e-3);
        assert!((mapped.line_width - 2.0).abs() < 1e-3);
        assert!(mapped.rect[2] > mapped.rect[0] && mapped.rect[3] > mapped.rect[1]);

        // Rotated 90 deg page (width=100, height=200 => shown 200x100)
        let mapped_rot = map_stroke_to_page(&stroke, 100.0, 200.0, 90, (0.0, 0.0)).unwrap();
        assert!(mapped_rot.points[0][0].is_finite() && mapped_rot.points[0][1].is_finite());
        let ap = ink_appearance_stream(&mapped_rot);
        let text = String::from_utf8_lossy(&ap);
        assert!(
            text.contains(" m\n")
                && text.contains(" l\n")
                && text.lines().any(|line| line.trim() == "S"),
            "unexpected appearance stream: {text}"
        );
    }

    #[test]
    fn adversarial_ink_inputs_are_rejected_fail_closed() {
        let valid_stroke = || WireInkStroke {
            page: 1,
            color_rgb: [17, 24, 39],
            width: 2.0,
            points: vec![[10.0, 20.0], [30.0, 40.0]],
            view_width: None,
            view_height: None,
        };

        // 512 strokes ok, 513 rejected
        assert!(parse_ink_strokes(&vec![valid_stroke(); MAX_INK_STROKES]).is_ok());
        assert!(parse_ink_strokes(&vec![valid_stroke(); MAX_INK_STROKES + 1]).is_err());

        // 2,048 points ok, 2,049 rejected
        let mut max_pts = valid_stroke();
        max_pts.points = vec![[1.0, 2.0]; MAX_INK_POINTS_PER_STROKE];
        assert!(parse_ink_strokes(std::slice::from_ref(&max_pts)).is_ok());
        max_pts.points.push([3.0, 4.0]);
        assert!(parse_ink_strokes(&[max_pts]).is_err());

        // 65,536 total points ok (32 * 2,048), 65,537 rejected
        let full_stroke = WireInkStroke {
            points: vec![[1.0, 2.0]; MAX_INK_POINTS_PER_STROKE],
            ..valid_stroke()
        };
        assert_eq!(32 * MAX_INK_POINTS_PER_STROKE, MAX_INK_TOTAL_POINTS);
        let mut at_limit = vec![full_stroke; 32];
        assert!(parse_ink_strokes(&at_limit).is_ok());
        at_limit.push(WireInkStroke {
            points: vec![[5.0, 6.0]],
            ..valid_stroke()
        });
        assert!(parse_ink_strokes(&at_limit).is_err());

        // Empty points rejected
        let mut empty = valid_stroke();
        empty.points.clear();
        assert!(parse_ink_strokes(&[empty]).is_err());

        // Page 0 rejected
        let mut p0 = valid_stroke();
        p0.page = 0;
        assert!(parse_ink_strokes(&[p0]).is_err());

        // Bad widths rejected
        for bad_w in [0.0, 0.99, -2.0, 24.01, 100.0, f32::NAN, f32::INFINITY] {
            let mut s = valid_stroke();
            s.width = bad_w;
            assert!(parse_ink_strokes(&[s]).is_err(), "width={bad_w}");
        }

        // Bad coordinates rejected
        for bad_pt in [
            [f32::NAN, 10.0],
            [10.0, f32::INFINITY],
            [f32::NEG_INFINITY, 10.0],
            [-0.1, 10.0],
            [10.0, -5.0],
            [MAX_INK_COORD + 1.0, 10.0],
            [10.0, MAX_INK_COORD + 100.0],
        ] {
            let mut s = valid_stroke();
            s.points = vec![bad_pt];
            assert!(parse_ink_strokes(&[s]).is_err(), "pt={bad_pt:?}");
        }

        // Bad viewport dims rejected
        for bad_dim in [0.0, -10.0, f32::NAN, f32::INFINITY, MAX_INK_COORD + 1.0] {
            let mut s = valid_stroke();
            s.view_width = Some(bad_dim);
            assert!(parse_ink_strokes(&[s]).is_err(), "view_width={bad_dim}");
            let mut s2 = valid_stroke();
            s2.view_height = Some(bad_dim);
            assert!(parse_ink_strokes(&[s2]).is_err(), "view_height={bad_dim}");
        }

        // Bad colors rejected
        for bad_color in [
            "", "red", "dc2626", "#12345", "#1234567", "#GGGGGG", "#12345Z",
        ] {
            assert!(parse_ink_color(bad_color).is_err(), "color={bad_color}");
        }
        assert_eq!(parse_ink_color("#dc2626"), Ok([0xdc, 0x26, 0x26]));
        assert_eq!(parse_ink_color(" #2563EB "), Ok([0x25, 0x63, 0xeb]));

        // Out-of-range page rejected during build
        let orig = blank_pdf(595.0, 842.0);
        let mut p2 = valid_stroke();
        p2.page = 2;
        let err = build(
            &[Arc::new(orig)],
            &[PagePlan {
                source: 0,
                index: 0,
                turn: 0,
            }],
            &Overlay {
                ink_strokes: vec![p2],
                ..Default::default()
            },
            &mut no_overlay,
            &deadline(),
        )
        .unwrap_err();
        assert!(err.contains("쪽"), "{err}");
    }
}
