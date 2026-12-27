//! Sheet floating shapes, text boxes, PDF 1.7 rendering, and Fail-Closed budgets via `xlsx6` (PD-425, PD-957).

use consorsoffice_formats::{
    encode_sheet_pdf, ChartAnchor, ConsorsOfficeError, OoxmlCodec, SheetFloatingShape,
    SheetShapeKind, SheetStyling, MAX_SHAPE_TEXT_BYTES, MAX_SHEET_SHAPES_PER_SHEET,
};

fn sample_shape(id: &str, kind: SheetShapeKind, text: &str) -> SheetFloatingShape {
    SheetFloatingShape {
        id: id.into(),
        name: id.into(),
        kind,
        text: text.into(),
        anchor: ChartAnchor {
            left_px: 20,
            top_px: 20,
            width_px: 180,
            height_px: 96,
            ..ChartAnchor::default()
        },
        ..SheetFloatingShape::default()
    }
}

#[test]
fn sheet_shapes_and_text_boxes_roundtrip_through_xlsx_and_render_pdf() {
    let shapes = vec![
        sample_shape("s1", SheetShapeKind::Rect, "직사각형"),
        sample_shape("s2", SheetShapeKind::TextBox, "텍스트 상자 본문"),
        sample_shape("s3", SheetShapeKind::RightArrow, "진행"),
    ];
    for s in &shapes {
        assert!(s.within_bounds());
    }
    let sheets = vec![("Sheet1".to_string(), vec![(0, 0, "데이터".to_string())])];
    let st = SheetStyling {
        shapes,
        ..SheetStyling::default()
    };
    let bytes = OoxmlCodec::pack_xlsx_multi_styled(&sheets, &[], std::slice::from_ref(&st))
        .expect("pack xlsx");
    let (back, _) = OoxmlCodec::unpack_xlsx_with_styling(&bytes).expect("unpack");
    assert_eq!(back[0].1.len(), 1);

    let pdf = encode_sheet_pdf("shapes", &sheets, &[st], &[]).expect("pdf");
    assert!(pdf.starts_with(b"%PDF-1.7"));
    assert!(String::from_utf8_lossy(&pdf).contains("/Type /Page"));
}

#[test]
fn hostile_sheet_shape_count_and_text_overflow_fail_closed() {
    let sheets = vec![("S".to_string(), vec![(0, 0, "A".to_string())])];

    let over_count: Vec<SheetFloatingShape> = (0..=MAX_SHEET_SHAPES_PER_SHEET)
        .map(|i| sample_shape(&format!("s{i}"), SheetShapeKind::Rect, "x"))
        .collect();
    assert!(matches!(
        OoxmlCodec::pack_xlsx_multi_styled(
            &sheets,
            &[],
            &[SheetStyling {
                shapes: over_count,
                ..SheetStyling::default()
            }]
        ),
        Err(ConsorsOfficeError::ResourceBudgetExceeded(_))
    ));

    let over_text = sample_shape(
        "s-big",
        SheetShapeKind::TextBox,
        &"가".repeat(MAX_SHAPE_TEXT_BYTES),
    );
    assert!(!over_text.within_bounds());
    assert!(matches!(
        OoxmlCodec::pack_xlsx_multi_styled(
            &sheets,
            &[],
            &[SheetStyling {
                shapes: vec![over_text],
                ..SheetStyling::default()
            }]
        ),
        Err(ConsorsOfficeError::ResourceBudgetExceeded(_))
    ));
}
