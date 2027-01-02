//! Cell by-path, header/footer and EMF picture/shape property RPC storage and round-trip.

use base64::Engine as _;
use consorsoffice_formats::hwp_engine::model::{
    ApplyPageTarget, BinDataItem, EmfObject, HeaderFooter, InlineControl, Paragraph, PictureObject,
    Run, ShapeKind, ShapeObject, Table, TextWrapMode,
};
use consorsoffice_formats::hwp_engine::{ColorRef, EditCommand, HwpUnit};
use consorsoffice_formats::hwp_engine::{HeaderFooterKind, HwpCellPathStep, HwpEditorSession};
use serde_json::{json, Value};

fn tiny_png() -> Vec<u8> {
    base64::engine::general_purpose::STANDARD
        .decode("iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFElEQVR42mP8z8BQz0AEYBxVSF+FABJADveWkH6oAAAAAElFTkSuQmCC")
        .expect("png fixture")
}

fn sample_emf() -> Vec<u8> {
    const EMR_HEADER: u32 = 1;
    const EMR_CREATEBRUSHINDIRECT: u32 = 39;
    const EMR_SELECTOBJECT: u32 = 37;
    const EMR_RECTANGLE: u32 = 43;
    const EMR_EOF: u32 = 14;
    let mut out = Vec::new();
    let mut hdr = vec![0u8; 88];
    hdr[0..4].copy_from_slice(&EMR_HEADER.to_le_bytes());
    hdr[4..8].copy_from_slice(&88u32.to_le_bytes());
    hdr[16..20].copy_from_slice(&200i32.to_le_bytes());
    hdr[20..24].copy_from_slice(&100i32.to_le_bytes());
    hdr[40..44].copy_from_slice(b" EMF");
    out.extend_from_slice(&hdr);
    let mut br = vec![0u8; 24];
    br[0..4].copy_from_slice(&EMR_CREATEBRUSHINDIRECT.to_le_bytes());
    br[4..8].copy_from_slice(&24u32.to_le_bytes());
    br[8..12].copy_from_slice(&1u32.to_le_bytes());
    br[16..20].copy_from_slice(&ColorRef::rgb(219, 234, 254).to_hwp_bgr().to_le_bytes());
    out.extend_from_slice(&br);
    let mut sel = vec![0u8; 12];
    sel[0..4].copy_from_slice(&EMR_SELECTOBJECT.to_le_bytes());
    sel[4..8].copy_from_slice(&12u32.to_le_bytes());
    sel[8..12].copy_from_slice(&1u32.to_le_bytes());
    out.extend_from_slice(&sel);
    let mut rect = vec![0u8; 24];
    rect[0..4].copy_from_slice(&EMR_RECTANGLE.to_le_bytes());
    rect[4..8].copy_from_slice(&24u32.to_le_bytes());
    rect[8..12].copy_from_slice(&10i32.to_le_bytes());
    rect[12..16].copy_from_slice(&10i32.to_le_bytes());
    rect[16..20].copy_from_slice(&190i32.to_le_bytes());
    rect[20..24].copy_from_slice(&90i32.to_le_bytes());
    out.extend_from_slice(&rect);
    let mut eof = vec![0u8; 20];
    eof[0..4].copy_from_slice(&EMR_EOF.to_le_bytes());
    eof[4..8].copy_from_slice(&20u32.to_le_bytes());
    out.extend_from_slice(&eof);
    out
}

fn picture_paragraph() -> Paragraph {
    let mut p = Paragraph::default();
    p.runs.push(Run::control(
        0,
        InlineControl::Picture(PictureObject {
            bin_item_id: 1,
            width: HwpUnit::from_mm(30.0),
            height: HwpUnit::from_mm(20.0),
            treat_as_char: false,
            wrap_mode: TextWrapMode::Square,
            alt_text: "그림".to_string(),
        }),
    ));
    p
}

fn shape_paragraph() -> Paragraph {
    let mut p = Paragraph::default();
    p.runs.push(Run::control(
        0,
        InlineControl::Shape(Box::new(ShapeObject {
            kind: ShapeKind::Rectangle,
            width: HwpUnit::from_mm(40.0),
            height: HwpUnit::from_mm(12.0),
            stroke_color: ColorRef::BLACK,
            stroke_width: HwpUnit::from_mm(0.25),
            fill_color: Some(ColorRef::WHITE),
            ..ShapeObject::default()
        })),
    ));
    p
}

fn emf_paragraph() -> Paragraph {
    let mut p = Paragraph::default();
    p.runs.push(Run::control(
        0,
        InlineControl::Emf(EmfObject {
            bin_item_id: 2,
            width: HwpUnit::from_mm(40.0),
            height: HwpUnit::from_mm(20.0),
        }),
    ));
    p
}

fn fixture_session() -> HwpEditorSession {
    let mut session = HwpEditorSession::create_blank(Some("cell-header-props.hwp".to_string()));
    {
        let doc = session.editor_mut().core_mut().document_mut();
        doc.doc_info.bin_data.push(BinDataItem {
            id: 1,
            name: "BIN0001.png".to_string(),
            ext: "png".to_string(),
            data: tiny_png(),
        });
        doc.doc_info.bin_data.push(BinDataItem {
            id: 2,
            name: "BIN0002.emf".to_string(),
            ext: "emf".to_string(),
            data: sample_emf(),
        });
        let mut table = Table::new_grid(1, 1, 2, HwpUnit::from_mm(120.0));
        table.cell_mut(0, 0).expect("cell0").paragraphs = vec![picture_paragraph()];
        table.cell_mut(0, 1).expect("cell1").paragraphs = vec![shape_paragraph()];
        let section = &mut doc.sections[0];
        section.headers.push(HeaderFooter {
            is_footer: false,
            target: ApplyPageTarget::Both,
            paragraphs: vec![picture_paragraph(), shape_paragraph()],
        });
        section.footers.push(HeaderFooter {
            is_footer: true,
            target: ApplyPageTarget::Both,
            paragraphs: vec![picxture_body_emf()],
        });
        let body = &mut section.paragraphs[0];
        body.runs
            .push(Run::control(0, InlineControl::Table(Box::new(table))));
        body.runs.push(Run::control(
            0,
            InlineControl::Emf(EmfObject {
                bin_item_id: 2,
                width: HwpUnit::from_mm(25.0),
                height: HwpUnit::from_mm(15.0),
            }),
        ));
    }
    let _ = session
        .editor_mut()
        .core_mut()
        .execute(EditCommand::RecalculateTables);
    session
}

fn picxture_body_emf() -> Paragraph {
    emf_paragraph()
}

fn cell0_path() -> Vec<HwpCellPathStep> {
    vec![HwpCellPathStep {
        control_index: 0,
        cell_index: 0,
        para_index: 0,
    }]
}

fn cell1_path() -> Vec<HwpCellPathStep> {
    vec![HwpCellPathStep {
        control_index: 0,
        cell_index: 1,
        para_index: 0,
    }]
}

fn cached_controls<'a>(value: &'a Value, pointer: &str) -> &'a Vec<Value> {
    value
        .pointer(pointer)
        .and_then(Value::as_array)
        .unwrap_or_else(|| panic!("missing cache pointer {pointer}: {value}"))
}

#[test]
fn cell_and_header_footer_properties_roundtrip_through_hwp_and_hwpx() {
    let mut session = fixture_session();

    let cache = serde_json::to_value(session.build_editor_cache()).unwrap();
    let cell0 = cached_controls(
        &cache,
        "/sections/0/paragraphs/0/tables/0/cells/0/paragraphControls/0",
    );
    assert_eq!(cell0[0]["kind"], "picture");
    assert_eq!(
        cell0[0]["pictureProps"]["width"],
        HwpUnit::from_mm(30.0).raw()
    );
    let cell1 = cached_controls(
        &cache,
        "/sections/0/paragraphs/0/tables/0/cells/1/paragraphControls/0",
    );
    assert_eq!(cell1[0]["kind"], "shape");
    assert_eq!(
        cell1[0]["shapeProps"]["width"],
        HwpUnit::from_mm(40.0).raw()
    );
    let header_controls = cached_controls(
        &cache,
        "/headerFooters/0/headers/0/paragraphControls/0/controls",
    );
    assert_eq!(header_controls[0]["kind"], "picture");
    let header_shape = cached_controls(
        &cache,
        "/headerFooters/0/headers/0/paragraphControls/1/controls",
    );
    assert_eq!(header_shape[0]["kind"], "shape");
    let footer_controls = cached_controls(
        &cache,
        "/headerFooters/0/footers/0/paragraphControls/0/controls",
    );
    assert_eq!(footer_controls[0]["kind"], "emf");

    let picture = session
        .set_cell_picture_properties(
            0,
            0,
            &cell0_path(),
            0,
            &json!({
                "width": 9000,
                "rotationAngle": 30,
                "cropLeft": 120,
                "captionText": "셀 그림 캡션",
                "glowColor": 16776960,
            }),
        )
        .expect("set cell picture");
    assert_eq!(picture["width"], 9000);
    assert_eq!(picture["rotationAngle"], 30);
    assert_eq!(picture["captionText"], "셀 그림 캡션");

    let shape = session
        .set_cell_shape_properties(
            0,
            0,
            &cell1_path(),
            0,
            &json!({
                "width": 8000,
                "rotationAngle": 15,
                "fillType": "gradient",
                "gradientType": 3,
                "shadowColor": 1122867,
            }),
        )
        .expect("set cell shape");
    assert_eq!(shape["width"], 8000);
    assert_eq!(shape["gradientType"], 3);
    assert_eq!(shape["shadowColor"], 1122867);

    let hf_picture = session
        .set_header_footer_picture_properties(
            0,
            HeaderFooterKind::Header,
            0,
            0,
            0,
            &json!({
                "width": 7000,
                "rotationAngle": -25,
                "softEdgeEnabled": true,
                "softEdgeSize": 12,
            }),
        )
        .expect("set header picture");
    assert_eq!(hf_picture["width"], 7000);
    assert_eq!(hf_picture["rotationAngle"], -25);
    assert_eq!(hf_picture["softEdgeSize"], 12);

    let hf_shape = session
        .set_header_footer_shape_properties(
            0,
            HeaderFooterKind::Header,
            0,
            1,
            0,
            &json!({
                "height": 1500,
                "captionText": "머리말 도형 캡션",
                "lineEndShape": 1,
            }),
        )
        .expect("set header shape");
    assert_eq!(hf_shape["height"], 1500);
    assert_eq!(hf_shape["captionText"], "머리말 도형 캡션");
    assert_eq!(hf_shape["lineEndShape"], 1);

    let footer_emf = session
        .set_header_footer_picture_properties(
            0,
            HeaderFooterKind::Footer,
            0,
            0,
            0,
            &json!({
                "width": 6500,
                "rotationAngle": 12,
                "textWrap": "BehindText",
                "description": "꼬리말 EMF",
            }),
        )
        .expect("set footer emf");
    assert_eq!(footer_emf["width"], 6500);
    assert_eq!(footer_emf["rotationAngle"], 12);
    assert_eq!(footer_emf["textWrap"], "BehindText");
    assert_eq!(footer_emf["description"], "꼬리말 EMF");

    // Invalid values fail closed and leave the stored value unchanged.
    assert!(session
        .set_cell_picture_properties(0, 0, &cell0_path(), 0, &json!({ "rotationAngle": 9999 }),)
        .is_err());
    assert_eq!(
        session
            .get_cell_picture_properties(0, 0, &cell0_path(), 0)
            .unwrap()["rotationAngle"],
        30
    );
    let bad_path = vec![HwpCellPathStep {
        control_index: 0,
        cell_index: 9,
        para_index: 0,
    }];
    assert!(session
        .get_cell_picture_properties(0, 0, &bad_path, 0)
        .is_err());
    assert!(session
        .get_header_footer_picture_properties(0, HeaderFooterKind::Header, 1, 0, 0)
        .is_err());

    for (label, bytes) in [
        ("hwp", session.export_hwp().expect("export hwp")),
        ("hwpx", session.export_hwpx().expect("export hwpx")),
    ] {
        let reopened =
            HwpEditorSession::open_bytes(&bytes, None, Some(format!("cell-header.{label}")))
                .expect("reopen");
        let cache = serde_json::to_value(reopened.build_editor_cache()).unwrap();
        assert_eq!(
            cached_controls(
                &cache,
                "/sections/0/paragraphs/0/tables/0/cells/0/paragraphControls/0"
            )[0]["pictureProps"]["rotationAngle"],
            30,
            "{label}"
        );
        assert_eq!(
            cached_controls(
                &cache,
                "/sections/0/paragraphs/0/tables/0/cells/1/paragraphControls/0"
            )[0]["shapeProps"]["gradientType"],
            3,
            "{label}"
        );
        assert_eq!(
            cached_controls(
                &cache,
                "/headerFooters/0/headers/0/paragraphControls/0/controls"
            )[0]["pictureProps"]["rotationAngle"],
            -25,
            "{label}"
        );
        let p = reopened
            .get_cell_picture_properties(0, 0, &cell0_path(), 0)
            .expect("nested picture");
        assert_eq!(p["width"], 9000, "{label}");
        assert_eq!(p["captionText"], "셀 그림 캡션", "{label}");
        let s = reopened
            .get_cell_shape_properties(0, 0, &cell1_path(), 0)
            .expect("nested shape");
        assert_eq!(s["width"], 8000, "{label}");
        assert_eq!(s["shadowColor"], 1122867, "{label}");
        let hp = reopened
            .get_header_footer_picture_properties(0, HeaderFooterKind::Header, 0, 0, 0)
            .expect("header picture");
        assert_eq!(hp["width"], 7000, "{label}");
        assert_eq!(hp["softEdgeSize"], 12, "{label}");
        let hs = reopened
            .get_header_footer_shape_properties(0, HeaderFooterKind::Header, 0, 1, 0)
            .expect("header shape");
        assert_eq!(hs["height"], 1500, "{label}");
        assert_eq!(hs["captionText"], "머리말 도형 캡션", "{label}");
        let fe = reopened
            .get_header_footer_picture_properties(0, HeaderFooterKind::Footer, 0, 0, 0)
            .expect("footer emf");
        assert_eq!(fe["width"], 6500, "{label}");
        assert_eq!(fe["rotationAngle"], 12, "{label}");
        assert_eq!(fe["textWrap"], "BehindText", "{label}");
        assert_eq!(fe["description"], "꼬리말 EMF", "{label}");
    }
}

#[test]
fn body_emf_picture_properties_include_width_height_and_extended_patch() {
    let mut session = fixture_session();
    let cache = serde_json::to_value(session.build_editor_cache()).unwrap();
    let controls = cached_controls(&cache, "/sections/0/paragraphs/0/controls");
    let emf = controls
        .iter()
        .find(|control| control["kind"] == "emf")
        .expect("emf cache entry");
    assert_eq!(emf["pictureProps"]["width"], HwpUnit::from_mm(25.0).raw());
    assert_eq!(emf["pictureProps"]["textWrap"], "TopAndBottom");

    // Ordinal counts picture-like controls (picture first, EMF second).
    let body_emf = session
        .set_picture_properties(
            0,
            0,
            0,
            &json!({
                "width": 6100,
                "height": 3100,
                "rotationAngle": 45,
                "captionText": "EMF 캡션",
                "description": "본문 EMF",
                "transparency": 20,
            }),
        )
        .expect("set body emf");
    assert_eq!(body_emf["width"], 6100);
    assert_eq!(body_emf["height"], 3100);
    assert_eq!(body_emf["rotationAngle"], 45);
    assert_eq!(body_emf["captionText"], "EMF 캡션");
    assert_eq!(body_emf["description"], "본문 EMF");
    assert_eq!(body_emf["transparency"], 20);

    for (label, bytes) in [
        ("hwp", session.export_hwp().expect("export hwp")),
        ("hwpx", session.export_hwpx().expect("export hwpx")),
    ] {
        let reopened = HwpEditorSession::open_bytes(&bytes, None, Some(format!("emf.{label}")))
            .expect("reopen");
        let props = reopened.get_picture_properties(0, 0, 0).expect("emf props");
        assert_eq!(props["width"], 6100, "{label}");
        assert_eq!(props["height"], 3100, "{label}");
        assert_eq!(props["rotationAngle"], 45, "{label}");
        assert_eq!(props["captionText"], "EMF 캡션", "{label}");
        assert_eq!(props["description"], "본문 EMF", "{label}");
    }
}

#[test]
fn nested_cell_path_beyond_table_cell_fails_closed_on_missing_container() {
    let session = fixture_session();
    let nested_missing = vec![
        HwpCellPathStep {
            control_index: 0,
            cell_index: 1,
            para_index: 0,
        },
        HwpCellPathStep {
            control_index: 0,
            cell_index: 0,
            para_index: 0,
        },
    ];
    // The second step addresses a table/text box inside a cell whose paragraph only holds a shape.
    let probe = session.get_cell_picture_properties(0, 0, &nested_missing, 0);
    assert!(probe.is_err());
    let getter_after_failure = session
        .get_cell_shape_properties(0, 0, &cell1_path(), 0)
        .expect("cell shape still reachable");
    assert_eq!(getter_after_failure["width"], HwpUnit::from_mm(40.0).raw());
}

#[test]
fn nested_cell_and_header_picture_layout_items_expose_rpc_addresses() {
    let session = fixture_session();
    let items = session.get_page_control_layout(0).expect("layout");
    let cell_picture = items
        .iter()
        .find(|item| {
            item.kind == "image"
                && item
                    .cell_path
                    .as_ref()
                    .is_some_and(|path| path.len() == 1 && path[0].cell_idx == 0)
        })
        .expect("cell picture layout item");
    assert_eq!(cell_picture.sec_idx, Some(0));
    assert_eq!(cell_picture.para_idx, Some(0));
    assert_eq!(cell_picture.control_idx, Some(0));
    assert_eq!(cell_picture.cell_idx, Some(0));
    assert_eq!(cell_picture.cell_para_idx, Some(0));
    assert_eq!(cell_picture.outer_table_control_idx, Some(0));
    assert_eq!(cell_picture.object_kind, Some("picture"));
    assert!((cell_picture.w - HwpUnit::from_mm(30.0).to_px()).abs() <= 1.0);
    assert!((cell_picture.h - HwpUnit::from_mm(20.0).to_px()).abs() <= 1.0);

    let cell_shape = items
        .iter()
        .find(|item| {
            item.kind == "shape"
                && item
                    .cell_path
                    .as_ref()
                    .is_some_and(|path| path.len() == 1 && path[0].cell_idx == 1)
        })
        .expect("cell shape layout item");
    assert_eq!(cell_shape.control_idx, Some(0));
    assert_eq!(cell_shape.object_kind, Some("shape"));
    assert!((cell_shape.w - HwpUnit::from_mm(40.0).to_px()).abs() <= 1.0);
    assert!((cell_shape.h - HwpUnit::from_mm(12.0).to_px()).abs() <= 1.0);

    let header_picture = items
        .iter()
        .find(|item| {
            item.kind == "image"
                && item
                    .header_footer
                    .as_ref()
                    .is_some_and(|hf| hf.kind == "header")
        })
        .expect("header picture layout item");
    assert_eq!(header_picture.sec_idx, Some(0));
    assert_eq!(header_picture.para_idx, Some(0));
    assert_eq!(header_picture.control_idx, Some(0));
    let header_ref = header_picture.header_footer.as_ref().unwrap();
    assert_eq!(header_ref.outer_para_idx, u32::MAX as usize);
    assert_eq!(header_ref.outer_control_idx, 0);
    assert!((header_picture.w - HwpUnit::from_mm(30.0).to_px()).abs() <= 1.0);
    assert!((header_picture.h - HwpUnit::from_mm(20.0).to_px()).abs() <= 1.0);
}
