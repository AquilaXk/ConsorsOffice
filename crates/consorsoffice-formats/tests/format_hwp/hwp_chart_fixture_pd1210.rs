//! Temporary fixture writer for PD-1210 WebKit captures.
use base64::Engine as _;
use consorsoffice_formats::hwp_engine::model::{
    BinDataItem, ChartKind, ChartObject, ChartSeries, InlineControl, Paragraph, PictureObject, Run,
    ShapeKind, ShapeObject, Table, TextBoxObject, TextWrapMode,
};
use consorsoffice_formats::hwp_engine::HwpEditorSession;
use consorsoffice_formats::hwp_engine::{ColorRef, HwpUnit};

fn chart() -> ChartObject {
    ChartObject {
        title: "혼합 차트".to_string(),
        kind: ChartKind::Column,
        categories: vec!["1분기".to_string(), "2분기".to_string()],
        series: vec![ChartSeries {
            name: "값".to_string(),
            values: vec![3.0, 5.0],
            color: None,
        }],
        width: HwpUnit::from_mm(28.0),
        height: HwpUnit::from_mm(16.0),
    }
}

fn chart_paragraph() -> Paragraph {
    let mut p = Paragraph::default();
    p.runs
        .push(Run::control(0, InlineControl::Chart(Box::new(chart()))));
    p
}

#[test]
fn write_capture_fixture() {
    let mut session = HwpEditorSession::create_blank(Some("chart-render-pd1210.hwp".to_string()));
    {
        let doc = session.editor_mut().core_mut().document_mut();
        let png = base64::engine::general_purpose::STANDARD
            .decode("iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFElEQVR42mP8z8BQz0AEYBxVSF+FABJADveWkH6oAAAAAElFTkSuQmCC")
            .expect("png");
        doc.doc_info.bin_data.push(BinDataItem {
            id: 1,
            name: "BIN0001.png".to_string(),
            ext: "png".to_string(),
            data: png,
        });
        let body = &mut doc.sections[0].paragraphs[0];
        body.runs.push(Run::text(0, "캡처용 본문 "));
        body.runs.push(Run::control(
            0,
            InlineControl::Picture(PictureObject {
                bin_item_id: 1,
                width: HwpUnit::from_mm(28.0),
                height: HwpUnit::from_mm(20.0),
                treat_as_char: false,
                wrap_mode: TextWrapMode::TopAndBottom,
                alt_text: "캡처 그림".to_string(),
            }),
        ));
        body.runs.push(Run::control(
            0,
            InlineControl::Shape(Box::new(ShapeObject {
                kind: ShapeKind::Rectangle,
                width: HwpUnit::from_mm(24.0),
                height: HwpUnit::from_mm(14.0),
                x_offset: HwpUnit::ZERO,
                y_offset: HwpUnit::ZERO,
                stroke_color: ColorRef::BLACK,
                stroke_width: HwpUnit::from_mm(0.4),
                fill_color: Some(ColorRef::rgb(230, 180, 120)),
                treat_as_char: false,
                wrap_mode: TextWrapMode::Square,
                ..ShapeObject::default()
            })),
        ));
        body.runs.push(Run::control(
            0,
            InlineControl::TextBox(Box::new(TextBoxObject {
                width: HwpUnit::from_mm(60.0),
                height: HwpUnit::from_mm(40.0),
                border_fill_id: 1,
                treat_as_char: false,
                wrap_mode: TextWrapMode::TopAndBottom,
                paragraphs: vec![Paragraph::from_text("혼합 글상자"), chart_paragraph()],
            })),
        ));
        body.runs
            .push(Run::control(0, InlineControl::Chart(Box::new(chart()))));
        let mut table = Table::new_grid(301, 1, 1, HwpUnit::from_mm(80.0));
        table.cell_mut(0, 0).expect("cell").paragraphs = vec![{
            let mut p = Paragraph::from_text("셀 혼합 문장 ");
            p.runs
                .push(Run::control(0, InlineControl::Chart(Box::new(chart()))));
            p
        }];
        body.runs
            .push(Run::control(0, InlineControl::Table(Box::new(table))));
    }
    session.editor_mut().core_mut().invalidate_caches();
    session
        .editor_mut()
        .core_mut()
        .execute(consorsoffice_formats::hwp_engine::EditCommand::RecalculateTables)
        .expect("recalc");
    let bytes = session.export_hwp().expect("export");
    let path = std::env::temp_dir().join(format!("eo-pd1210-fixture-{}.hwp", std::process::id()));
    std::fs::write(&path, &bytes).expect("write fixture");
    assert!(bytes.len() > 512, "exported fixture is a full HWP document");
    let reopened = HwpEditorSession::open_bytes(&bytes, None, Some("fixture.hwp".into()))
        .expect("reopen fixture");
    assert_eq!(reopened.display_page_count(), 1);
    let _ = std::fs::remove_file(&path);
}
