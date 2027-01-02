//! PD-1202: extended picture/shape properties and HWP 5 memo metadata round-trip.

use consorsoffice_formats::hwp_engine::model::{
    InlineControl, PictureObject, Run, ShapeKind, ShapeObject, TextWrapMode,
};
use consorsoffice_formats::hwp_engine::{EditCommand, HwpUnit};
use consorsoffice_formats::hwp_engine::{HwpEditorSession, HwpMemoShape};
use serde_json::{json, Value};

fn merged(parts: &[Value]) -> Value {
    let mut map = serde_json::Map::new();
    for part in parts {
        if let Some(entries) = part.as_object() {
            for (key, value) in entries {
                map.insert(key.clone(), value.clone());
            }
        }
    }
    Value::Object(map)
}

fn add_picture_and_shape(session: &mut HwpEditorSession) {
    let doc = session.editor_mut().core_mut().document_mut();
    let para = &mut doc.sections[0].paragraphs[0];
    para.runs.push(Run::control(
        0,
        InlineControl::Picture(PictureObject {
            bin_item_id: 1,
            width: HwpUnit::from_mm(40.0),
            height: HwpUnit::from_mm(30.0),
            treat_as_char: true,
            wrap_mode: TextWrapMode::Square,
            alt_text: "설명".to_string(),
        }),
    ));
    para.runs.push(Run::control(
        0,
        InlineControl::Shape(Box::new(ShapeObject {
            kind: ShapeKind::Rectangle,
            width: HwpUnit::from_mm(50.0),
            height: HwpUnit::from_mm(20.0),
            stroke_color: consorsoffice_formats::hwp_engine::ColorRef::BLACK,
            stroke_width: HwpUnit::from_mm(0.25),
            fill_color: Some(consorsoffice_formats::hwp_engine::ColorRef::WHITE),
            ..ShapeObject::default()
        })),
    ));
    let _ = session
        .editor_mut()
        .core_mut()
        .execute(EditCommand::RecalculateTables);
}

fn picture_ext_patch() -> Value {
    merged(&[
        json!({
            "sizeProtect": true,
            "vertRelTo": "Page",
            "vertAlign": "Center",
            "horzRelTo": "Para",
            "horzAlign": "Right",
            "vertOffset": 1200,
            "horzOffset": -300,
            "restrictInPage": false,
            "allowOverlap": true,
            "rotationAngle": 45,
            "horzFlip": true,
            "vertFlip": true,
            "cropLeft": 100,
            "cropTop": 200,
            "cropRight": 300,
            "cropBottom": 400,
        }),
        json!({
            "paddingLeft": 50,
            "paddingTop": 60,
            "paddingRight": 70,
            "paddingBottom": 80,
            "outerMarginLeft": 10,
            "outerMarginTop": 20,
            "outerMarginRight": 30,
            "outerMarginBottom": 40,
            "borderColor": 1122867,
            "borderWidth": 500,
            "hasCaption": true,
            "captionDirection": "Right",
            "captionVertAlign": "Center",
            "captionWidth": 7200,
            "captionSpacing": 360,
            "captionIncludeMargin": true,
        }),
        json!({
            "brightness": 20,
            "contrast": -10,
            "effect": "GrayScale",
            "transparency": 35,
            "shadowType": 4,
            "shadowColor": 8421504,
            "shadowOffsetX": 900,
            "shadowOffsetY": -600,
            "shadowTransparency": 25,
            "reflectionEnabled": true,
            "reflectionSize": 40,
            "reflectionDistance": 12,
            "glowEnabled": true,
            "glowColor": 16776960,
            "glowTransparency": 30,
            "glowSize": 8,
            "softEdgeEnabled": true,
            "softEdgeSize": 5,
        }),
    ])
}

fn shape_ext_patch() -> Value {
    merged(&[
        json!({
            "sizeProtect": true,
            "vertRelTo": "Page",
            "vertAlign": "Bottom",
            "horzRelTo": "Paper",
            "horzAlign": "Center",
            "rotationAngle": -30,
            "horzFlip": true,
            "vertFlip": false,
            "outerMarginLeft": 11,
            "outerMarginTop": 22,
            "outerMarginRight": 33,
            "outerMarginBottom": 44,
            "hasCaption": true,
            "captionDirection": "Top",
            "captionVertAlign": "Bottom",
            "captionWidth": 9000,
            "captionSpacing": 180,
            "captionIncludeMargin": true,
        }),
        json!({
            "lineType": 3,
            "lineEndShape": 1,
            "arrowStart": 2,
            "arrowEnd": 5,
            "arrowStartSize": 7,
            "arrowEndSize": 8,
            "tbMarginLeft": 700,
            "tbMarginRight": 800,
            "tbMarginTop": 250,
            "tbMarginBottom": 350,
            "tbVerticalAlign": "Center",
            "roundRate": 35,
            "fillType": "gradient",
            "fillBgColor": 255,
            "fillPatColor": 65280,
            "fillPatType": 3,
            "fillAlpha": 180,
        }),
        json!({
            "gradientType": 4,
            "gradientAngle": 90,
            "gradientCenterX": 40,
            "gradientCenterY": 60,
            "gradientBlur": 15,
            "gradientStartColor": 16711680,
            "gradientEndColor": 255,
            "shadowType": 6,
            "shadowColor": 123456,
            "shadowOffsetX": 700,
            "shadowOffsetY": 500,
            "shadowTransparency": 45,
            "reflectionEnabled": true,
            "reflectionSize": 20,
            "reflectionDistance": 9,
            "glowEnabled": true,
            "glowColor": 65535,
            "glowTransparency": 10,
            "glowSize": 6,
            "softEdgeEnabled": true,
            "softEdgeSize": 4,
            "description": "도형 설명",
        }),
    ])
}

#[test]
fn extended_picture_and_shape_properties_roundtrip_through_hwp_and_hwpx() {
    let mut session = HwpEditorSession::create_blank(Some("extended.hwp".to_string()));
    add_picture_and_shape(&mut session);

    let picture = session
        .set_picture_properties(0, 0, 0, &picture_ext_patch())
        .expect("set picture extended");
    assert_eq!(picture["rotationAngle"], 45);
    assert_eq!(picture["cropBottom"], 400);
    assert_eq!(picture["fillPatType"], Value::Null);
    assert_eq!(picture["effect"], "GrayScale");
    assert_eq!(picture["shadowType"], 4);
    assert_eq!(picture["reflectionEnabled"], true);
    assert_eq!(picture["softEdgeSize"], 5);

    let shape = session
        .set_shape_properties(0, 0, 0, &shape_ext_patch())
        .expect("set shape extended");
    assert_eq!(shape["rotationAngle"], -30);
    assert_eq!(shape["fillType"], "gradient");
    assert_eq!(shape["fillPatType"], 3);
    assert_eq!(shape["gradientType"], 4);
    assert_eq!(shape["gradientEndColor"], 255);
    assert_eq!(shape["arrowEnd"], 5);
    assert_eq!(shape["roundRate"], 35);
    assert_eq!(shape["description"], "도형 설명");

    let cache = serde_json::to_value(session.build_editor_cache()).unwrap();
    let controls = cache["sections"][0]["paragraphs"][0]["controls"]
        .as_array()
        .expect("controls");
    let cached_pic = controls
        .iter()
        .find(|c| c["kind"] == "picture")
        .expect("picture control");
    assert_eq!(cached_pic["pictureProps"]["rotationAngle"], 45);
    let cached_shape = controls
        .iter()
        .find(|c| c["kind"] == "shape")
        .expect("shape control");
    assert_eq!(cached_shape["shapeProps"]["gradientType"], 4);
    assert_eq!(cached_shape["shapeProps"]["shadowColor"], 123456);

    assert!(
        session
            .set_picture_properties(0, 0, 0, &json!({ "rotationAngle": 9999 }))
            .is_err(),
        "out-of-range rotation fails closed"
    );
    assert_eq!(
        session.get_picture_properties(0, 0, 0).unwrap()["rotationAngle"],
        45
    );

    for (label, bytes) in [
        ("hwp", session.export_hwp().expect("export hwp")),
        ("hwpx", session.export_hwpx().expect("export hwpx")),
    ] {
        let reopened =
            HwpEditorSession::open_bytes(&bytes, None, Some(format!("extended.{label}")))
                .expect("reopen");
        let p = reopened
            .get_picture_properties(0, 0, 0)
            .expect("picture props");
        assert_eq!(p["rotationAngle"], 45, "{label}");
        assert_eq!(p["cropLeft"], 100, "{label}");
        assert_eq!(p["paddingBottom"], 80, "{label}");
        assert_eq!(p["effect"], "GrayScale", "{label}");
        assert_eq!(p["captionDirection"], "Right", "{label}");
        assert_eq!(p["glowColor"], 16776960, "{label}");
        assert_eq!(p["softEdgeEnabled"], true, "{label}");
        let s = reopened.get_shape_properties(0, 0, 0).expect("shape props");
        assert_eq!(s["rotationAngle"], -30, "{label}");
        assert_eq!(s["fillType"], "gradient", "{label}");
        assert_eq!(s["fillPatType"], 3, "{label}");
        assert_eq!(s["gradientStartColor"], 16711680, "{label}");
        assert_eq!(s["tbVerticalAlign"], "Center", "{label}");
        assert_eq!(s["arrowStartSize"], 7, "{label}");
        assert_eq!(s["description"], "도형 설명", "{label}");
        let cache = serde_json::to_value(reopened.build_editor_cache()).unwrap();
        let controls = cache["sections"][0]["paragraphs"][0]["controls"]
            .as_array()
            .expect("controls");
        let cached_pic = controls
            .iter()
            .find(|c| c["kind"] == "picture")
            .expect("picture control");
        assert_eq!(cached_pic["pictureProps"]["shadowType"], 4, "{label}");
        let cached_shape = controls
            .iter()
            .find(|c| c["kind"] == "shape")
            .expect("shape control");
        assert_eq!(cached_shape["shapeProps"]["roundRate"], 35, "{label}");
    }
}

#[test]
fn memo_metadata_roundtrips_through_hwp5_export() {
    let mut session = HwpEditorSession::create_blank(Some("memo.hwp".to_string()));
    session
        .execute_batch(
            "insert-text",
            &[json!({ "InsertText": { "section": 0, "paragraph": 0, "char_offset": 0, "text": "첫째 문단 검토 대상" } })],
        )
        .expect("insert text");
    let id = session
        .insert_memo(
            0,
            0,
            8,
            10,
            "김검토",
            "첫째 줄 메모\n둘째 줄 메모",
            Some("2026-12-29T01:02:00Z"),
        )
        .expect("insert memo");
    assert_eq!(id, 1);
    session
        .update_memo_shape(&HwpMemoShape {
            id: 1,
            width: 11_906,
            line_type: "DASH".to_string(),
            line_width_mm: 0.25,
            line_color: "#112233".to_string(),
            fill_color: "#ffffee".to_string(),
            active_color: "#FFEEAA".to_string(),
            memo_type: "NORMAL".to_string(),
        })
        .expect("memo shape");

    let bytes = session.export_hwp().expect("export hwp");
    let mut reopened = HwpEditorSession::open_bytes(&bytes, None, Some("memo.hwp".to_string()))
        .expect("reopen hwp");
    let memos = reopened.memos_with_pages();
    assert_eq!(memos.len(), 1, "HWP5 memo metadata survives export");
    assert_eq!(memos[0].id, 1);
    assert_eq!(memos[0].author, "김검토");
    assert_eq!(memos[0].text, "첫째 줄 메모\n둘째 줄 메모");
    assert_eq!(memos[0].date.as_deref(), Some("2026-12-29T01:02:00Z"));
    assert_eq!(
        (memos[0].start_char_idx, memos[0].end_char_idx),
        (Some(8), Some(10))
    );
    assert_eq!(reopened.memo_shapes()[0].line_type, "DASH");
    let len = reopened.editor().paragraph_length(0, 0).unwrap();
    assert_eq!(
        reopened.editor().get_text_range(0, 0, 0, len).unwrap(),
        "첫째 문단 검토 대상"
    );
    reopened.update_memo(1, "고친 메모").expect("update memo");
    let bytes2 = reopened.export_hwp().expect("export updated hwp");
    let reopened2 = HwpEditorSession::open_bytes(&bytes2, None, None).expect("reopen updated");
    assert_eq!(reopened2.memos_with_pages()[0].text, "고친 메모");
}

fn nested_fixture() -> HwpEditorSession {
    use consorsoffice_formats::hwp_engine::model::{
        ApplyPageTarget, EquationObject, FootnoteObject, HeaderFooter, Paragraph, Table,
    };
    let mut session = HwpEditorSession::create_blank(Some("nested.hwp".to_string()));
    {
        let doc = session.editor_mut().core_mut().document_mut();
        let mut table = Table::new_grid(1, 1, 2, HwpUnit::from_mm(80.0));
        if let Some(cell) = table.cell_mut(0, 1) {
            cell.paragraphs = vec![
                Paragraph::from_text("앞 "),
                Paragraph::with_equation(EquationObject::new("x^2 + y^2")),
            ];
        }
        let note = FootnoteObject {
            number: 1,
            is_endnote: false,
            paragraphs: vec![Paragraph::with_equation(EquationObject::new("a over b"))],
        };
        let header_eq = Paragraph::with_equation(EquationObject::new("alpha + beta"));
        let paragraph = &mut doc.sections[0].paragraphs[0];
        paragraph.runs = vec![
            Run::control(0, InlineControl::Table(Box::new(table))),
            Run::text(0, " 본문 "),
            Run::control(0, InlineControl::Footnote(Box::new(note))),
        ];
        doc.sections[0].headers.push(HeaderFooter {
            is_footer: false,
            target: ApplyPageTarget::Both,
            paragraphs: vec![header_eq],
        });
        session.editor_mut().core_mut().invalidate_caches();
    }
    session
}

#[test]
fn nested_equation_addressing_layout_and_roundtrip() {
    use consorsoffice_formats::hwp_engine::{HwpCellPathStep, HwpHeaderFooterRef, HwpNoteRef};
    let mut session = nested_fixture();
    let items = session.get_page_control_layout(0).expect("layout");
    let cell_eq = items
        .iter()
        .find(|item| item.kind == "equation" && item.cell_path.is_some())
        .expect("cell equation layout item");
    assert_eq!(cell_eq.sec_idx, Some(0));
    assert_eq!(cell_eq.para_idx, Some(0));
    assert_eq!(cell_eq.control_idx, Some(0));
    assert_eq!(cell_eq.cell_idx, Some(1));
    assert_eq!(cell_eq.cell_para_idx, Some(1));
    assert_eq!(cell_eq.outer_table_control_idx, Some(0));
    let cell_path = cell_eq
        .cell_path
        .as_ref()
        .expect("cell equation hides a cellPath");
    assert_eq!(cell_path.len(), 1);
    assert_eq!(cell_path[0].control_idx, 0);
    assert_eq!(cell_path[0].cell_idx, 1);
    assert_eq!(cell_path[0].cell_para_idx, 1);
    assert!(cell_eq.x.is_finite() && cell_eq.y.is_finite() && cell_eq.w > 4.0 && cell_eq.h > 4.0);
    let header_eq = items
        .iter()
        .find(|item| item.kind == "equation" && item.header_footer.is_some())
        .expect("header equation layout item");
    assert_eq!(header_eq.sec_idx, Some(0));
    assert_eq!(header_eq.para_idx, Some(0));
    let header_ref = header_eq.header_footer.as_ref().expect("header ref");
    assert_eq!(header_ref.kind, "header");
    assert_eq!(header_ref.outer_para_idx, 0);
    assert_eq!(header_ref.outer_control_idx, 0);
    assert!(
        header_eq.y < 140.0,
        "header box is in the top band: {header_eq:?}"
    );
    let note_items: Vec<_> = items
        .iter()
        .filter(|item| item.kind == "equation" && item.note_ref.is_some())
        .collect();
    assert_eq!(
        note_items.len(),
        1,
        "typeset note equations emit equation selection boxes"
    );
    let note_ref = note_items[0].note_ref.as_ref().expect("note ref");
    assert_eq!(note_ref.kind, "footnote");
    assert_eq!(note_ref.section_idx, 0);
    assert_eq!(note_ref.para_idx, 0);
    assert_eq!(note_ref.control_idx, 0);
    assert_eq!(note_ref.note_para_idx, 0);
    assert_eq!(note_ref.inner_control_idx, 0);
    assert!(note_items[0].x.is_finite() && note_items[0].y.is_finite() && note_items[0].w > 4.0);

    let cell_path = [HwpCellPathStep {
        control_index: 0,
        cell_index: 1,
        para_index: 1,
    }];
    let cell_props = session
        .get_equation_properties_at(0, 0, 0, &cell_path, None, None)
        .expect("cell equation props");
    assert_eq!(cell_props.script, "x^2 + y^2");
    let updated = session
        .set_equation_properties_at(
            0,
            0,
            0,
            &cell_path,
            None,
            None,
            &json!({ "script": "a^2 + b^2", "fontSize": 1400, "color": 255 }),
        )
        .expect("set cell equation");
    assert_eq!(updated.script, "a^2 + b^2");
    assert_eq!(updated.font_size, 1400);
    assert_eq!(updated.color, 255);

    let note_ref = HwpNoteRef {
        kind: "footnote".to_string(),
        section_idx: 0,
        para_idx: 0,
        control_idx: 0,
        note_para_idx: 0,
        inner_control_idx: 0,
    };
    let note_props = session
        .get_equation_properties_at(0, 0, 0, &[], Some(&note_ref), None)
        .expect("note equation props");
    assert_eq!(note_props.script, "a over b");
    let note_updated = session
        .set_equation_properties_at(
            0,
            0,
            0,
            &[],
            Some(&note_ref),
            None,
            &json!({ "script": "c over d", "fontSize": 1200 }),
        )
        .expect("set note equation");
    assert_eq!(note_updated.script, "c over d");
    assert_eq!(note_updated.font_size, 1200);

    let header_ref = HwpHeaderFooterRef {
        kind: "header".to_string(),
        outer_para_idx: 0,
        outer_control_idx: 0,
    };
    let header_props = session
        .get_equation_properties_at(0, 0, 0, &[], None, Some(&header_ref))
        .expect("header equation props");
    assert_eq!(header_props.script, "alpha + beta");
    let header_updated = session
        .set_equation_properties_at(
            0,
            0,
            0,
            &[],
            None,
            Some(&header_ref),
            &json!({ "script": "gamma + delta", "color": 65280 }),
        )
        .expect("set header equation");
    assert_eq!(header_updated.script, "gamma + delta");
    assert_eq!(header_updated.color, 65280);

    let cache = serde_json::to_value(session.build_editor_cache()).unwrap();
    let cell = &cache["sections"][0]["paragraphs"][0]["tables"][0]["cells"][1];
    assert_eq!(cell["paragraphControls"][1][0]["kind"], "equation");
    assert_eq!(cell["paragraphControls"][1][0]["script"], "a^2 + b^2");
    let note_entry = cache["sections"][0]["paragraphs"][0]["controls"]
        .as_array()
        .unwrap()
        .iter()
        .find(|c| c["kind"] == "footnote")
        .expect("footnote control");
    assert_eq!(
        note_entry["paragraphs"][0]["controls"][0]["script"],
        "c over d"
    );
    let header_controls =
        &cache["headerFooters"]["0"]["headers"][0]["paragraphControls"][0]["controls"];
    assert_eq!(header_controls[0]["script"], "gamma + delta");
    assert_eq!(header_controls[0]["color"], 65280);

    for (label, bytes) in [
        ("hwp", session.export_hwp().expect("export hwp")),
        ("hwpx", session.export_hwpx().expect("export hwpx")),
    ] {
        let reopened = HwpEditorSession::open_bytes(&bytes, None, Some(format!("nested.{label}")))
            .expect("reopen");
        let cell_props = reopened
            .get_equation_properties_at(0, 0, 0, &cell_path, None, None)
            .unwrap_or_else(|err| panic!("{label}: cell equation lost: {err}"));
        assert_eq!(cell_props.script, "a^2 + b^2", "{label}");
        assert_eq!(cell_props.font_size, 1400, "{label}");
        assert_eq!(cell_props.color, 255, "{label}");
        let note_props = reopened
            .get_equation_properties_at(0, 0, 0, &[], Some(&note_ref), None)
            .unwrap_or_else(|err| panic!("{label}: note equation lost: {err}"));
        assert_eq!(note_props.script, "c over d", "{label}");
        let header_props = reopened
            .get_equation_properties_at(0, 0, 0, &[], None, Some(&header_ref))
            .unwrap_or_else(|err| panic!("{label}: header equation lost: {err}"));
        assert_eq!(header_props.script, "gamma + delta", "{label}");
        assert_eq!(header_props.color, 65280, "{label}");
    }

    session
        .delete_equation_control_at(0, 0, 0, &cell_path, None, None)
        .expect("delete cell equation");
    assert!(session
        .get_equation_properties_at(0, 0, 0, &cell_path, None, None)
        .is_err());
    session
        .delete_equation_control_at(0, 0, 0, &[], Some(&note_ref), None)
        .expect("delete note equation");
    session
        .delete_equation_control_at(0, 0, 0, &[], None, Some(&header_ref))
        .expect("delete header equation");
}

#[test]
fn table_cell_hyperlink_address_cache_and_roundtrip() {
    use consorsoffice_formats::hwp_engine::model::{Paragraph, Table};
    use consorsoffice_formats::hwp_engine::HwpCellPathStep;
    let mut session = HwpEditorSession::create_blank(Some("cell-link.hwp".to_string()));
    {
        let doc = session.editor_mut().core_mut().document_mut();
        let mut table = Table::new_grid(1, 1, 1, HwpUnit::from_mm(80.0));
        if let Some(cell) = table.cell_mut(0, 0) {
            cell.paragraphs = vec![Paragraph::from_text("셀 링크글자 뒤")];
        }
        let paragraph = &mut doc.sections[0].paragraphs[0];
        paragraph.runs = vec![Run::control(0, InlineControl::Table(Box::new(table)))];
        session.editor_mut().core_mut().invalidate_caches();
    }
    let cell_path = [HwpCellPathStep {
        control_index: 0,
        cell_index: 0,
        para_index: 0,
    }];
    let inserted = session
        .insert_hyperlink_field_at(0, 0, 2, 6, "https://example.com/cell", &cell_path)
        .expect("insert cell hyperlink");
    assert_eq!(inserted.field_id, 1);

    let cache = serde_json::to_value(session.build_editor_cache()).unwrap();
    let cell = &cache["sections"][0]["paragraphs"][0]["tables"][0]["cells"][0];
    assert_eq!(cell["text"], "셀 링크글자 뒤");
    let controls = cell["paragraphControls"][0]
        .as_array()
        .expect("cell controls");
    let field = controls
        .iter()
        .find(|c| c["kind"] == "field")
        .expect("cell field control");
    assert_eq!(field["field_kind"], "hyperlink");
    assert_eq!(field["fieldId"], 1);
    assert_eq!(field["uri"], "https://example.com/cell");
    assert_eq!(field["charStart"], 2);
    assert_eq!(field["charEnd"], 6);

    for (label, bytes) in [
        ("hwp", session.export_hwp().expect("export hwp")),
        ("hwpx", session.export_hwpx().expect("export hwpx")),
    ] {
        let mut reopened =
            HwpEditorSession::open_bytes(&bytes, None, Some(format!("cell-link.{label}")))
                .expect("reopen");
        let cache = serde_json::to_value(reopened.build_editor_cache()).unwrap();
        let cell = &cache["sections"][0]["paragraphs"][0]["tables"][0]["cells"][0];
        assert_eq!(cell["text"], "셀 링크글자 뒤", "{label}");
        let controls = cell["paragraphControls"][0]
            .as_array()
            .expect("cell controls");
        let field = controls
            .iter()
            .find(|c| c["kind"] == "field")
            .unwrap_or_else(|| panic!("{label}: cell hyperlink missing in cache: {controls:?}"));
        assert_eq!(field["field_kind"], "hyperlink", "{label}");
        assert_eq!(field["uri"], "https://example.com/cell", "{label}");
        assert_eq!(field["fieldId"], 1, "{label}");
        reopened
            .update_hyperlink_field(1, Some("https://example.org/cell"), Some("새링크"))
            .expect("update cell hyperlink");
        let bytes_after = if label == "hwp" {
            reopened.export_hwp().unwrap()
        } else {
            reopened.export_hwpx().unwrap()
        };
        let mut again = HwpEditorSession::open_bytes(&bytes_after, None, None).expect("reopen");
        let cache = serde_json::to_value(again.build_editor_cache()).unwrap();
        let cell = &cache["sections"][0]["paragraphs"][0]["tables"][0]["cells"][0];
        assert_eq!(cell["text"], "셀 새링크 뒤", "{label}");
        let field = cell["paragraphControls"][0]
            .as_array()
            .unwrap()
            .iter()
            .find(|c| c["kind"] == "field")
            .expect("updated cell link");
        assert_eq!(field["uri"], "https://example.org/cell", "{label}");
        again
            .remove_hyperlink_field(1, true)
            .expect("remove cell hyperlink");
        let cache = serde_json::to_value(again.build_editor_cache()).unwrap();
        assert_eq!(
            cache["sections"][0]["paragraphs"][0]["tables"][0]["cells"][0]["text"], "셀 새링크 뒤",
            "{label}"
        );
        assert!(
            !cache["sections"][0]["paragraphs"][0]["tables"][0]["cells"][0]["paragraphControls"][0]
                .as_array()
                .unwrap()
                .iter()
                .any(|c| c["kind"] == "field"),
            "{label}: cell link removed"
        );
    }
}
