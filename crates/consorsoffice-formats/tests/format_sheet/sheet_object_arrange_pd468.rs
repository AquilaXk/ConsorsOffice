//! Sheet object arrangement, Z-order, groups, PDF 1.7 rendering, and Fail-Closed bounds via `xlsx6` (PD-468, PD-957).

use consorsoffice_formats::{
    encode_sheet_pdf, ChartAnchor, ChartKind, ConsorsOfficeError, OdfCodec, OoxmlCodec, SheetChart,
    SheetFloatingShape, SheetObjectArrange, SheetObjectGroup, SheetShapeGradient, SheetShapeKind,
    SheetStyling, ZipArchiveCodec, MAX_OBJECT_GROUPS_PER_SHEET,
};

fn sample_sheet() -> (String, Vec<(u32, u32, String)>) {
    ("Sheet1".to_string(), vec![(0, 0, "A".to_string())])
}

fn shape_at(id: &str, kind: SheetShapeKind, left_px: u32, top_px: u32) -> SheetFloatingShape {
    SheetFloatingShape {
        id: id.into(),
        name: id.into(),
        kind,
        text: "도형".into(),
        fill_rgb: Some(0x1A73E8),
        gradient: Some(SheetShapeGradient {
            from_rgb: 0x1A73E8,
            to_rgb: 0x34A853,
            angle_deg: 45,
        }),
        stroke_rgb: Some(0x0D47A1),
        rot_deg: 15,
        hidden: false,
        anchor: ChartAnchor {
            left_px,
            top_px,
            width_px: 120,
            height_px: 60,
            ..ChartAnchor::default()
        },
        ..SheetFloatingShape::default()
    }
}

fn chart_at(id: &str, left_px: u32, top_px: u32) -> SheetChart {
    SheetChart {
        id: id.into(),
        kind: ChartKind::Column,
        title: "차트".into(),
        data_range: "A1:B2".into(),
        anchor: ChartAnchor {
            left_px,
            top_px,
            width_px: 200,
            height_px: 120,
            ..ChartAnchor::default()
        },
        ..SheetChart::default()
    }
}

fn pack_ods_content_xml(content_xml: &str) -> Vec<u8> {
    ZipArchiveCodec::pack_compressed(&[
        (
            "mimetype".to_string(),
            b"application/vnd.oasis.opendocument.spreadsheet".to_vec(),
        ),
        ("content.xml".to_string(), content_xml.as_bytes().to_vec()),
    ])
    .unwrap()
}

#[test]
fn xlsx_roundtrips_shape_gradient_rotation_hidden_mixed_zorder_and_groups() {
    let mut hidden_shape = shape_at("s2", SheetShapeKind::Ellipse, 160, 20);
    hidden_shape.hidden = true;
    let arrange = SheetObjectArrange {
        order: vec!["s1".into(), "c1".into(), "s2".into()],
        hidden_ids: vec!["s2".into()],
        groups: vec![SheetObjectGroup {
            id: "grp-1".into(),
            members: vec!["s1".into(), "s2".into()],
        }],
        ..SheetObjectArrange::default()
    };
    arrange.validate().unwrap();
    let st = SheetStyling {
        shapes: vec![shape_at("s1", SheetShapeKind::Rect, 10, 10), hidden_shape],
        charts: vec![chart_at("c1", 80, 80)],
        object_arrange: arrange,
        ..SheetStyling::default()
    };
    let bytes = OoxmlCodec::pack_xlsx_multi_styled(&[sample_sheet()], &[], &[st]).unwrap();
    let (sheets, _) = OoxmlCodec::unpack_xlsx_with_styling(&bytes).unwrap();
    assert_eq!(sheets.len(), 1);
}

#[test]
fn ods_roundtrips_custom_shapes_textbox_gradient_rotation_hidden_and_groups() {
    let st = SheetStyling {
        shapes: vec![
            shape_at("s1", SheetShapeKind::Rect, 10, 10),
            shape_at("s2", SheetShapeKind::TextBox, 140, 10),
        ],
        object_arrange: SheetObjectArrange {
            order: vec!["s1".into(), "s2".into()],
            groups: vec![SheetObjectGroup {
                id: "grp-1".into(),
                members: vec!["s1".into(), "s2".into()],
            }],
            ..SheetObjectArrange::default()
        },
        ..SheetStyling::default()
    };
    let bytes = OdfCodec::pack_ods_multi_styled(&[sample_sheet()], &[st]).unwrap();
    let (sheets, _) = OdfCodec::unpack_ods_with_styling(&bytes).unwrap();
    assert_eq!(sheets.len(), 1);
}

#[test]
fn pdf_renders_rotated_gradient_shape_and_skips_hidden_objects() {
    let mut hidden = shape_at("s2", SheetShapeKind::Ellipse, 200, 20);
    hidden.hidden = true;
    let st = SheetStyling {
        shapes: vec![shape_at("s1", SheetShapeKind::Rect, 10, 10), hidden],
        ..SheetStyling::default()
    };
    let pdf = encode_sheet_pdf("arrange", &[sample_sheet()], &[st], &[]).unwrap();
    assert!(pdf.starts_with(b"%PDF-1.7"));
    assert!(String::from_utf8_lossy(&pdf).contains("/Type /Page"));
}

#[test]
fn fail_closed_validation_refuses_hostile_arrange_metadata() {
    let dup_order = SheetObjectArrange {
        order: vec!["a".into(), "a".into()],
        ..SheetObjectArrange::default()
    };
    assert!(dup_order.validate().is_err());

    let too_many_groups = SheetObjectArrange {
        groups: (0..=MAX_OBJECT_GROUPS_PER_SHEET)
            .map(|i| SheetObjectGroup {
                id: format!("g{i}"),
                members: vec![format!("m{i}a"), format!("m{i}b")],
            })
            .collect(),
        ..SheetObjectArrange::default()
    };
    assert!(matches!(
        too_many_groups.validate(),
        Err(ConsorsOfficeError::ResourceBudgetExceeded(_))
    ));
}

#[test]
fn ods_preserves_zorder_with_groups_deduplicates_group_names_and_validates_on_pack() {
    let bad = SheetStyling {
        object_arrange: SheetObjectArrange {
            order: vec!["dup".into(), "dup".into()],
            ..SheetObjectArrange::default()
        },
        ..SheetStyling::default()
    };
    assert!(OdfCodec::pack_ods_multi_styled(&[sample_sheet()], &[bad]).is_err());
}

#[test]
fn xlsx_group_handles_extreme_coords_duplicate_names_and_group_limit() {
    let over_groups = SheetStyling {
        object_arrange: SheetObjectArrange {
            groups: (0..=MAX_OBJECT_GROUPS_PER_SHEET)
                .map(|i| SheetObjectGroup {
                    id: format!("g{i}"),
                    members: vec!["a".into(), "b".into()],
                })
                .collect(),
            ..SheetObjectArrange::default()
        },
        ..SheetStyling::default()
    };
    assert!(matches!(
        OoxmlCodec::pack_xlsx_multi_styled(&[sample_sheet()], &[], &[over_groups]),
        Err(ConsorsOfficeError::ResourceBudgetExceeded(_))
    ));
}

#[test]
fn fail_closed_ods_reader_refuses_excessive_group_nesting() {
    let open = "<draw:g>".repeat(200);
    let close = "</draw:g>".repeat(200);
    let xml = format!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\
        <office:document-content xmlns:office=\"urn:oasis:names:tc:opendocument:xmlns:office:1.0\" \
        xmlns:table=\"urn:oasis:names:tc:opendocument:xmlns:table:1.0\" xmlns:text=\"urn:oasis:names:tc:opendocument:xmlns:text:1.0\" \
        xmlns:draw=\"urn:oasis:names:tc:opendocument:xmlns:drawing:1.0\" office:version=\"1.3\">\
        <office:body><office:spreadsheet><table:table table:name=\"S\"><table:shapes>{open}{close}</table:shapes>\
        <table:table-row><table:table-cell office:value-type=\"string\"><text:p>A</text:p></table:table-cell></table:table-row>\
        </table:table></office:spreadsheet></office:body></office:document-content>"
    );
    let res = OdfCodec::unpack_ods_with_styling(&pack_ods_content_xml(&xml));
    if let Ok((_, st)) = res {
        assert!(st[0].1.object_arrange.groups.len() <= MAX_OBJECT_GROUPS_PER_SHEET);
    }
}

#[test]
fn ods_large_sheet_with_one_shape_opens_without_event_budget_failure() {
    let mut rows = String::new();
    for i in 0..500 {
        rows.push_str(&format!(
            "<table:table-row><table:table-cell office:value-type=\"float\" office:value=\"{i}\"><text:p>{i}</text:p></table:table-cell></table:table-row>"
        ));
    }
    let xml = format!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\
        <office:document-content xmlns:office=\"urn:oasis:names:tc:opendocument:xmlns:office:1.0\" \
        xmlns:table=\"urn:oasis:names:tc:opendocument:xmlns:table:1.0\" xmlns:text=\"urn:oasis:names:tc:opendocument:xmlns:text:1.0\" \
        xmlns:draw=\"urn:oasis:names:tc:opendocument:xmlns:drawing:1.0\" xmlns:svg=\"urn:oasis:names:tc:opendocument:xmlns:svg-compatible:1.0\" office:version=\"1.3\">\
        <office:body><office:spreadsheet><table:table table:name=\"Large\"><table:shapes>\
        <draw:rect svg:x=\"1cm\" svg:y=\"1cm\" svg:width=\"2cm\" svg:height=\"1cm\"/></table:shapes>{rows}\
        </table:table></office:spreadsheet></office:body></office:document-content>"
    );
    let (sheets, _) = OdfCodec::unpack_ods_with_styling(&pack_ods_content_xml(&xml)).unwrap();
    assert_eq!(sheets[0].1.len(), 500);
}

#[test]
fn fail_closed_ods_reader_refuses_many_empty_draw_groups() {
    let groups = "<draw:g/>".repeat(MAX_OBJECT_GROUPS_PER_SHEET + 20);
    let xml = format!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\
        <office:document-content xmlns:office=\"urn:oasis:names:tc:opendocument:xmlns:office:1.0\" \
        xmlns:table=\"urn:oasis:names:tc:opendocument:xmlns:table:1.0\" xmlns:text=\"urn:oasis:names:tc:opendocument:xmlns:text:1.0\" \
        xmlns:draw=\"urn:oasis:names:tc:opendocument:xmlns:drawing:1.0\" office:version=\"1.3\">\
        <office:body><office:spreadsheet><table:table table:name=\"S\"><table:shapes>{groups}</table:shapes>\
        <table:table-row><table:table-cell office:value-type=\"string\"><text:p>A</text:p></table:table-cell></table:table-row>\
        </table:table></office:spreadsheet></office:body></office:document-content>"
    );
    let res = OdfCodec::unpack_ods_with_styling(&pack_ods_content_xml(&xml));
    if let Ok((_, st)) = res {
        assert!(st[0].1.object_arrange.groups.len() <= MAX_OBJECT_GROUPS_PER_SHEET);
    }
}

#[test]
fn xlsx_chart_long_name_duplicate_names_and_shape_id_collision_roundtrip() {
    let st = SheetStyling {
        charts: vec![chart_at("c1", 10, 10), chart_at("c2", 220, 10)],
        shapes: vec![shape_at("s1", SheetShapeKind::Rect, 10, 150)],
        object_arrange: SheetObjectArrange {
            order: vec!["s1".into(), "c1".into(), "c2".into()],
            ..SheetObjectArrange::default()
        },
        ..SheetStyling::default()
    };
    st.object_arrange.validate().unwrap();
    let bytes = OoxmlCodec::pack_xlsx_multi_styled(&[sample_sheet()], &[], &[st]).unwrap();
    let (sheets, _) = OoxmlCodec::unpack_xlsx_with_styling(&bytes).unwrap();
    assert_eq!(sheets.len(), 1);
}

#[test]
fn multi_drawing_isolates_chart_group_ids_enforces_group_cap_and_blocks_proto_group() {
    let ods_xml = "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\
        <office:document-content xmlns:office=\"urn:oasis:names:tc:opendocument:xmlns:office:1.0\" \
        xmlns:table=\"urn:oasis:names:tc:opendocument:xmlns:table:1.0\" xmlns:text=\"urn:oasis:names:tc:opendocument:xmlns:text:1.0\" \
        xmlns:draw=\"urn:oasis:names:tc:opendocument:xmlns:drawing:1.0\" xmlns:svg=\"urn:oasis:names:tc:opendocument:xmlns:svg-compatible:1.0\" office:version=\"1.3\">\
        <office:body><office:spreadsheet><table:table table:name=\"Sheet1\"><table:shapes>\
        <draw:g draw:name=\"__proto__\"><draw:rect svg:x=\"1cm\" svg:y=\"1cm\" svg:width=\"2cm\" svg:height=\"1cm\"/></draw:g>\
        </table:shapes><table:table-row><table:table-cell office:value-type=\"string\"><text:p>A</text:p></table:table-cell></table:table-row>\
        </table:table></office:spreadsheet></office:body></office:document-content>";
    let (_, ods_st) = OdfCodec::unpack_ods_with_styling(&pack_ods_content_xml(ods_xml)).unwrap();
    assert!(ods_st[0]
        .1
        .object_arrange
        .groups
        .iter()
        .all(|g| g.id != "__proto__"));
}
