//! PD-1201: native ClickHere field, hyperlink and object property round-trip through HWP 5 / HWPX.

use consorsoffice_formats::hwp_engine::model::{
    InlineControl, PictureObject, Run, ShapeKind, ShapeObject, TextWrapMode,
};
use consorsoffice_formats::hwp_engine::HwpEditorSession;
use consorsoffice_formats::hwp_engine::{EditCommand, HwpUnit};
use serde_json::json;

fn insert_text(
    session: &mut HwpEditorSession,
    section: usize,
    para: usize,
    offset: usize,
    text: &str,
) {
    session
        .editor_mut()
        .execute_command_json(
            &json!({ "InsertText": { "section": section, "paragraph": para, "char_offset": offset, "text": text } })
                .to_string(),
        )
        .expect("insert text");
}

fn controls(session: &HwpEditorSession, section: usize, para: usize) -> Vec<serde_json::Value> {
    session
        .editor()
        .get_paragraph_controls_json(section, para)
        .map(|raw| serde_json::from_str::<serde_json::Value>(&raw).unwrap())
        .map(|value| value.as_array().cloned().unwrap_or_default())
        .unwrap_or_default()
}

fn cache_controls(
    session: &HwpEditorSession,
    section: usize,
    para: usize,
) -> Vec<serde_json::Value> {
    let cache = session.build_editor_cache();
    let value = serde_json::to_value(cache).unwrap();
    value["sections"][section]["paragraphs"][para]["controls"]
        .as_array()
        .cloned()
        .unwrap_or_default()
}

#[test]
fn click_here_field_roundtrips_through_hwp_and_hwpx() {
    let mut session = HwpEditorSession::create_blank(Some("field.hwp".to_string()));
    insert_text(&mut session, 0, 0, 0, "본문");
    let inserted = session
        .insert_click_here_field(0, 0, 2, "이름", "메모 내용", "field1", false)
        .expect("insert click here");
    assert!(inserted.ok);
    assert_eq!(inserted.field_id, 1);
    assert_eq!(inserted.char_offset, 4);

    let cached = cache_controls(&session, 0, 0);
    let field = cached
        .iter()
        .find(|entry| entry["kind"] == "field")
        .expect("cached field");
    assert_eq!(field["field_kind"], "click_here");
    assert_eq!(field["name"], "field1");
    assert_eq!(field["guide"], "이름");
    assert_eq!(field["memo"], "메모 내용");
    assert_eq!(field["editable"], false);
    assert_eq!(field["charStart"], 2);
    assert_eq!(field["charEnd"], 4);

    let updated = session
        .update_click_here_field(1, "새 이름", "새 메모", "renamed", true)
        .expect("update click here");
    assert_eq!(updated.guide, "새 이름");
    assert_eq!(updated.memo, "새 메모");
    assert_eq!(updated.name, "renamed");
    assert!(updated.editable);
    assert_eq!(
        session.editor().get_text_range(0, 0, 0, 20).unwrap(),
        "본문새 이름"
    );

    for (label, bytes) in [
        ("hwp", session.export_hwp().expect("export hwp")),
        ("hwpx", session.export_hwpx().expect("export hwpx")),
    ] {
        let mut reopened =
            HwpEditorSession::open_bytes(&bytes, None, Some(format!("field.{label}")))
                .expect("reopen");
        let cached = cache_controls(&reopened, 0, 0);
        let field = cached
            .iter()
            .find(|entry| entry["kind"] == "field")
            .unwrap_or_else(|| panic!("{label}: field missing after reopen: {cached:?}"));
        assert_eq!(field["field_kind"], "click_here", "{label}");
        assert_eq!(field["name"], "renamed", "{label}");
        assert_eq!(field["guide"], "새 이름", "{label}");
        assert_eq!(field["memo"], "새 메모", "{label}");
        assert_eq!(field["editable"], true, "{label}");
        let reopened_text = reopened.editor().get_text_range(0, 0, 0, 20).unwrap();
        assert!(
            reopened_text.contains("새 이름"),
            "{label}: guide text missing after reopen: {reopened_text:?}"
        );
        assert!(
            reopened.remove_field_at_offset(0, 0, 3).is_ok(),
            "{label}: field removal must succeed"
        );
        assert_eq!(
            reopened.editor().get_text_range(0, 0, 0, 20).unwrap(),
            "본문",
            "{label}"
        );
    }
}

#[test]
fn hyperlink_field_inserts_updates_and_removes_with_text_roundtrip() {
    let mut session = HwpEditorSession::create_blank(Some("link.hwp".to_string()));
    insert_text(&mut session, 0, 0, 0, "앞 링크글자 뒤");
    let inserted = session
        .insert_hyperlink_field(0, 0, 2, 6, "https://example.com")
        .expect("insert hyperlink");
    assert!(inserted.ok);
    assert_eq!(inserted.field_id, 1);
    assert_eq!(
        session.editor().get_text_range(0, 0, 0, 40).unwrap(),
        "앞 링크글자 뒤"
    );
    let cached = cache_controls(&session, 0, 0);
    let field = cached
        .iter()
        .find(|entry| entry["kind"] == "field")
        .expect("cached hyperlink");
    assert_eq!(field["field_kind"], "hyperlink");
    assert_eq!(field["uri"], "https://example.com");
    assert_eq!(field["charStart"], 2);
    assert_eq!(field["charEnd"], 6);
    assert_eq!(field["text"], "링크글자");

    for (label, bytes) in [
        ("hwp", session.export_hwp().expect("export hwp")),
        ("hwpx", session.export_hwpx().expect("export hwpx")),
    ] {
        let mut reopened =
            HwpEditorSession::open_bytes(&bytes, None, Some(format!("link.{label}")))
                .expect("reopen");
        let cached = cache_controls(&reopened, 0, 0);
        let field = cached
            .iter()
            .find(|entry| entry["kind"] == "field")
            .unwrap_or_else(|| panic!("{label}: hyperlink missing: {cached:?}"));
        assert_eq!(field["field_kind"], "hyperlink", "{label}");
        assert_eq!(field["uri"], "https://example.com", "{label}");
        assert_eq!(field["text"], "링크글자", "{label}");
        assert_eq!(
            reopened.editor().get_text_range(0, 0, 0, 40).unwrap(),
            "앞 링크글자 뒤",
            "{label}"
        );
        reopened
            .update_hyperlink_field(1, Some("https://example.org"), Some("새링크"))
            .expect("update hyperlink");
        assert_eq!(
            reopened.editor().get_text_range(0, 0, 0, 40).unwrap(),
            "앞 새링크 뒤",
            "{label}"
        );
        reopened
            .remove_hyperlink_field(1, true)
            .expect("remove hyperlink");
        assert_eq!(
            reopened.editor().get_text_range(0, 0, 0, 40).unwrap(),
            "앞 새링크 뒤",
            "{label}"
        );
        assert!(
            !cache_controls(&reopened, 0, 0)
                .iter()
                .any(|entry| entry["kind"] == "field"),
            "{label}: hyperlink field must be gone"
        );
        let bytes_after = if label == "hwp" {
            reopened.export_hwp().unwrap()
        } else {
            reopened.export_hwpx().unwrap()
        };
        let again =
            HwpEditorSession::open_bytes(&bytes_after, None, None).expect("reopen after remove");
        assert_eq!(
            again.editor().get_text_range(0, 0, 0, 40).unwrap(),
            "앞 새링크 뒤",
            "{label}"
        );
    }
}

#[test]
fn picture_and_shape_properties_update_and_roundtrip() {
    let mut session = HwpEditorSession::create_blank(Some("object.hwp".to_string()));
    {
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
                ..ShapeObject::default()
            })),
        ));
        let _ = session
            .editor_mut()
            .core_mut()
            .execute(EditCommand::RecalculateTables);
    }
    let props = session
        .get_picture_properties(0, 0, 0)
        .expect("picture props");
    assert_eq!(props["description"], "설명");
    let updated = session
        .set_picture_properties(
            0,
            0,
            0,
            &json!({ "width": 1133860, "height": 850394, "treatAsChar": false, "textWrap": "BehindText", "description": "새 설명" }),
        )
        .expect("set picture");
    assert_eq!(updated["width"], 1133860);
    assert_eq!(updated["height"], 850394);
    assert_eq!(updated["treatAsChar"], false);
    assert_eq!(updated["textWrap"], "BehindText");
    assert_eq!(updated["description"], "새 설명");

    let shape = session.get_shape_properties(0, 0, 0).expect("shape props");
    assert_eq!(shape["width"], HwpUnit::from_mm(50.0).raw());
    let shape_updated = session
        .set_shape_properties(
            0,
            0,
            0,
            &json!({ "width": 1417300, "textWrap": "TopAndBottom" }),
        )
        .expect("set shape");
    assert_eq!(shape_updated["width"], 1417300);
    assert_eq!(shape_updated["textWrap"], "TopAndBottom");
    assert!(
        session.get_picture_properties(0, 0, 1).is_err(),
        "missing picture fails closed"
    );
}
