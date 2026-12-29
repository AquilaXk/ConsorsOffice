//! HWP memo metadata, HWPX rich memo fields, shapes, anchors, and snapshot round-trip (PD-1113).

use consorsoffice_formats::hwp_engine::{
    HwpEditorSession, HwpMemoShape, DEFAULT_MEMO_LINE_WIDTH_MM,
};
use consorsoffice_formats::{ConsorsOfficeError, ZipArchiveCodec, ZipSecurityPolicy};
use serde_json::json;

fn insert_text(session: &mut HwpEditorSession, text: &str) {
    session
        .execute_batch(
            "insert-text",
            &[json!({
                "InsertText": {
                    "section": 0,
                    "paragraph": 0,
                    "char_offset": 0,
                    "text": text,
                }
            })],
        )
        .expect("insert text");
}

fn part_text(bytes: &[u8], path: &str) -> String {
    let entries =
        ZipArchiveCodec::unpack(bytes, &ZipSecurityPolicy::default()).expect("unpack hwpx");
    let entry = entries
        .into_iter()
        .find(|entry| entry.path == path)
        .unwrap_or_else(|| panic!("missing part {path}"));
    String::from_utf8(entry.data).expect("utf8 part")
}

fn text_of(session: &HwpEditorSession, section: usize, para: usize) -> String {
    let len = session
        .editor()
        .paragraph_length(section, para)
        .expect("paragraph length");
    session
        .editor()
        .get_text_range(section, para, 0, len)
        .expect("paragraph text")
}

#[test]
fn memo_roundtrip_preserves_text_metadata_shapes_and_anchors() {
    let mut session = HwpEditorSession::create_blank(Some("memo.hwpx".to_string()));
    insert_text(&mut session, "첫째 문단 검토 대상");

    let first = session
        .insert_memo(
            0,
            0,
            8,
            10,
            "김검토",
            "첫째 줄 메모\n둘째 줄 메모",
            Some("2026-12-29T01:02:00Z"),
        )
        .expect("insert first memo");
    assert_eq!(first, 1);
    let second = session
        .insert_memo(
            0,
            0,
            0,
            2,
            "이작성",
            "둘째 메모",
            Some("2026-12-29T01:03:00Z"),
        )
        .expect("insert second memo");
    assert_eq!(second, 2);
    assert_eq!(text_of(&session, 0, 0), "첫째 문단 검토 대상");

    assert!(matches!(
        session.insert_memo(0, 0, 0, 2, "중복", "겹침", None),
        Err(ConsorsOfficeError::InvalidArgument(_))
    ));
    assert!(matches!(
        session.insert_memo(0, 0, 9, 99, "범위", "초과", None),
        Err(ConsorsOfficeError::InvalidArgument(_))
    ));
    assert!(matches!(
        session.insert_memo(0, 0, 0, 1, "빈", "  ", None),
        Err(ConsorsOfficeError::InvalidArgument(_))
    ));
    assert!(matches!(
        session.insert_memo(9, 0, 0, 1, "없음", "본문", None),
        Err(ConsorsOfficeError::InvalidArgument(_))
    ));

    session
        .update_memo(1, "고친 메모\n둘째 줄")
        .expect("update memo");
    assert!(matches!(
        session.update_memo(1, " "),
        Err(ConsorsOfficeError::InvalidArgument(_))
    ));
    assert!(matches!(
        session.update_memo(99, "없음"),
        Err(ConsorsOfficeError::InvalidArgument(_))
    ));

    let shape = session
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
        .expect("update memo shape");
    assert_eq!(shape.line_type, "DASH");
    assert_eq!(shape.fill_color, "#FFFFEE");
    assert!(matches!(
        session.update_memo_shape(&HwpMemoShape {
            line_color: "red".to_string(),
            ..shape.clone()
        }),
        Err(ConsorsOfficeError::InvalidArgument(_))
    ));
    assert!(matches!(
        session.update_memo_shape(&HwpMemoShape {
            line_width_mm: 9.0,
            ..shape.clone()
        }),
        Err(ConsorsOfficeError::InvalidArgument(_))
    ));

    let hwpx = session.export_hwpx().expect("export hwpx");
    let section = part_text(&hwpx, "Contents/section0.xml");
    assert!(section.contains("type=\"MEMO\""), "{section}");
    assert!(
        section.contains("<hp:stringParam name=\"Author\">김검토</hp:stringParam>"),
        "{section}"
    );
    assert!(
        section.contains(
            "<hp:stringParam name=\"CreateDateTime\">2026-12-29T01:02:00Z</hp:stringParam>"
        ),
        "{section}"
    );
    assert!(section.contains("고친 메모"), "{section}");
    assert!(section.contains("둘째 줄"), "{section}");
    assert!(section.contains("둘째 메모"), "{section}");
    let header = part_text(&hwpx, "Contents/header.xml");
    assert!(header.contains("memoPr id=\"1\""), "{header}");
    assert!(header.contains("lineType=\"DASH\""), "{header}");
    assert!(header.contains("lineWidth=\"0.25 mm\""), "{header}");
    assert!(header.contains("fillColor=\"#FFFFEE\""), "{header}");

    let mut reopened = HwpEditorSession::open_bytes(&hwpx, None, Some("memo.hwpx".to_string()))
        .expect("reopen hwpx");
    let memos = reopened.memos_with_pages();
    assert_eq!(memos.len(), 2);
    let first_memo = memos.iter().find(|memo| memo.id == 1).expect("memo 1");
    assert_eq!(first_memo.author, "김검토");
    assert_eq!(first_memo.date.as_deref(), Some("2026-12-29T01:02:00Z"));
    assert_eq!(first_memo.text, "고친 메모\n둘째 줄");
    assert_eq!(first_memo.para_index, Some(0));
    assert_eq!(
        (first_memo.start_char_idx, first_memo.end_char_idx),
        (Some(8), Some(10))
    );
    let second_memo = memos.iter().find(|memo| memo.id == 2).expect("memo 2");
    assert_eq!(second_memo.text, "둘째 메모");
    assert_eq!(
        (second_memo.start_char_idx, second_memo.end_char_idx),
        (Some(0), Some(2))
    );
    assert_eq!(text_of(&reopened, 0, 0), "첫째 문단 검토 대상");
    let shapes = reopened.memo_shapes();
    assert_eq!(shapes[0].line_type, "DASH");
    assert_eq!(shapes[0].width, 11_906);
    assert_eq!(shapes[0].line_width_mm, 0.25);
    assert_eq!(shapes[0].fill_color, "#FFFFEE");

    // Split paragraph: anchors follow their text into the new paragraph and survive export.
    reopened
        .execute_batch(
            "split",
            &[json!({
                "SplitParagraph": {
                    "section": 0,
                    "paragraph": 0,
                    "char_offset": 6,
                }
            })],
        )
        .expect("split paragraph");
    let after_split = reopened.memos_with_pages();
    let moved = after_split
        .iter()
        .find(|memo| memo.id == 1)
        .expect("moved memo");
    assert_eq!(moved.para_index, Some(1));
    assert_eq!(
        (moved.start_char_idx, moved.end_char_idx),
        (Some(0), Some(2))
    );
    let kept = after_split
        .iter()
        .find(|memo| memo.id == 2)
        .expect("kept memo");
    assert_eq!(kept.para_index, Some(0));
    assert_eq!((kept.start_char_idx, kept.end_char_idx), (Some(0), Some(2)));

    let split_bytes = reopened.export_hwpx().expect("export split");
    let mut split_reopened =
        HwpEditorSession::open_bytes(&split_bytes, None, Some("memo.hwpx".to_string()))
            .expect("reopen split");
    assert_eq!(text_of(&split_reopened, 0, 0), "첫째 문단 검토");
    assert_eq!(text_of(&split_reopened, 0, 1), " 대상");
    let memos_after_split = split_reopened.memos_with_pages();
    assert_eq!(memos_after_split.len(), 2);
    assert_eq!(
        memos_after_split
            .iter()
            .find(|memo| memo.id == 1)
            .and_then(|memo| memo.para_index),
        Some(1)
    );

    // Snapshot captures memo state and restore brings a deleted memo back.
    split_reopened
        .insert_memo(
            0,
            0,
            2,
            4,
            "스냅",
            "스냅샷 메모",
            Some("2026-12-29T02:00:00Z"),
        )
        .expect("insert snapshot memo");
    let snap = split_reopened.save_snapshot(None).expect("save snapshot");
    split_reopened.delete_memo(3).expect("delete snapshot memo");
    assert!(!split_reopened
        .memos_with_pages()
        .iter()
        .any(|memo| memo.id == 3));
    assert!(split_reopened.restore_snapshot(snap));
    assert_eq!(split_reopened.memos_with_pages().len(), 3);

    // Delete removes the canonical field but keeps the anchored body text.
    split_reopened.delete_memo(1).expect("delete memo 1");
    let after_delete = split_reopened.memos_with_pages();
    assert_eq!(after_delete.len(), 2);
    assert!(!after_delete.iter().any(|memo| memo.id == 1));
    assert_eq!(text_of(&split_reopened, 0, 1), " 대상");
    let delete_bytes = split_reopened.export_hwpx().expect("export delete");
    let delete_reopened =
        HwpEditorSession::open_bytes(&delete_bytes, None, Some("memo.hwpx".to_string()))
            .expect("reopen delete");
    let final_memos = delete_reopened.memos_with_pages();
    assert_eq!(final_memos.len(), 2);
    assert!(!final_memos.iter().any(|memo| memo.id == 1));
    assert_eq!(text_of(&delete_reopened, 0, 0), "첫째 문단 검토");
    assert_eq!(text_of(&delete_reopened, 0, 1), " 대상");

    // Default shape values remain serializable for a fresh document.
    let default_shape = HwpMemoShape::default();
    assert_eq!(default_shape.line_width_mm, DEFAULT_MEMO_LINE_WIDTH_MM);
    assert_eq!(default_shape.fill_color, "#FFFF99");
}
