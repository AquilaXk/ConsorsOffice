//! HWPX equation geometry/treat-as-char and HWP5 PageNum field kind round-trip boundaries.

use consorsoffice_formats::hwp_engine::model::{
    ApplyPageTarget, BorderEdge, BorderFill, EquationObject, FieldControl, FieldKind, HeaderFooter,
    InlineControl, Paragraph, Run, Table, TextBoxObject, TextWrapMode, VerticalAlign,
};
use consorsoffice_formats::hwp_engine::HwpEditorSession;
use consorsoffice_formats::hwp_engine::{ColorRef, EditCommand, HwpUnit};

fn table_para(table: Table) -> Paragraph {
    let mut paragraph = Paragraph::default();
    paragraph
        .runs
        .push(Run::control(0, InlineControl::Table(Box::new(table))));
    paragraph
}

fn recalc(session: &mut HwpEditorSession) {
    session
        .editor_mut()
        .core_mut()
        .execute(EditCommand::RecalculateTables)
        .expect("recalc");
}

fn collect_equations(
    paragraph: &Paragraph,
    out: &mut Vec<consorsoffice_formats::hwp_engine::model::EquationObject>,
) {
    for run in &paragraph.runs {
        let Some(control) = run.control.as_ref() else {
            continue;
        };
        match control {
            InlineControl::Equation(equation) => out.push(equation.clone()),
            InlineControl::Table(table) => {
                for row in &table.rows {
                    for cell in &row.cells {
                        for child in &cell.paragraphs {
                            collect_equations(child, out);
                        }
                    }
                }
            }
            InlineControl::TextBox(text_box) => {
                for child in &text_box.paragraphs {
                    collect_equations(child, out);
                }
            }
            InlineControl::Footnote(note) => {
                for child in &note.paragraphs {
                    collect_equations(child, out);
                }
            }
            _ => {}
        }
    }
}

fn document_equations(
    session: &HwpEditorSession,
) -> Vec<consorsoffice_formats::hwp_engine::model::EquationObject> {
    let doc = session.editor().document();
    let mut out = Vec::new();
    for section in &doc.sections {
        for item in section.headers.iter().chain(section.footers.iter()) {
            for paragraph in &item.paragraphs {
                collect_equations(paragraph, &mut out);
            }
        }
        for paragraph in &section.paragraphs {
            collect_equations(paragraph, &mut out);
        }
    }
    out
}

fn collect_fields(paragraph: &Paragraph, out: &mut Vec<FieldControl>) {
    for run in &paragraph.runs {
        let Some(control) = run.control.as_ref() else {
            continue;
        };
        match control {
            InlineControl::Field(field) => out.push(field.clone()),
            InlineControl::Table(table) => {
                for row in &table.rows {
                    for cell in &row.cells {
                        for child in &cell.paragraphs {
                            collect_fields(child, out);
                        }
                    }
                }
            }
            InlineControl::TextBox(text_box) => {
                for child in &text_box.paragraphs {
                    collect_fields(child, out);
                }
            }
            InlineControl::Footnote(note) => {
                for child in &note.paragraphs {
                    collect_fields(child, out);
                }
            }
            _ => {}
        }
    }
}

fn document_fields(session: &HwpEditorSession) -> Vec<FieldControl> {
    let doc = session.editor().document();
    let mut out = Vec::new();
    for section in &doc.sections {
        for item in section.headers.iter().chain(section.footers.iter()) {
            for paragraph in &item.paragraphs {
                collect_fields(paragraph, &mut out);
            }
        }
        for paragraph in &section.paragraphs {
            collect_fields(paragraph, &mut out);
        }
    }
    out
}

fn equation_roundtrip_session() -> HwpEditorSession {
    let mut session = HwpEditorSession::create_blank(Some("equation-rt.hwp".to_string()));
    {
        let doc = session.editor_mut().core_mut().document_mut();
        let mut default_eq = EquationObject::new("x^2");
        default_eq.color = ColorRef::rgb(20, 40, 60);
        let mut non_char = EquationObject::new("a over b");
        non_char.treat_as_char = false;
        non_char.width = HwpUnit::from_mm(20.0);
        non_char.height = HwpUnit::from_mm(8.0);
        non_char.base_size = HwpUnit::from_pt(14.0);
        non_char.color = ColorRef::rgb(200, 10, 20);
        let mut para = Paragraph::default();
        para.runs
            .push(Run::control(0, InlineControl::Equation(default_eq)));
        para.runs
            .push(Run::control(0, InlineControl::Equation(non_char)));
        doc.sections[0].paragraphs[0] = para;

        // Footer table cell equation (deeper traversal in the HWPX section prefix).
        let mut table = Table::new_grid(62, 1, 1, HwpUnit::from_mm(120.0));
        table.wrap_mode = TextWrapMode::TopAndBottom;
        let cell = table.cell_mut(0, 0).expect("cell");
        cell.vertical_align = VerticalAlign::Top;
        let mut footer_eq = EquationObject::new("sum from i=1 to n i^2");
        footer_eq.treat_as_char = false;
        footer_eq.width = HwpUnit::from_mm(24.0);
        footer_eq.height = HwpUnit::from_mm(9.0);
        let mut footer_para = Paragraph::from_text("수식 셀".to_string());
        footer_para
            .runs
            .push(Run::control(0, InlineControl::Equation(footer_eq)));
        cell.paragraphs = vec![footer_para];
        doc.sections[0].page_def.footer_margin = HwpUnit::from_mm(25.0);
        doc.sections[0].footers.push(HeaderFooter {
            is_footer: true,
            target: ApplyPageTarget::Both,
            paragraphs: vec![table_para(table)],
        });

        // TextBox paragraph equation (nested traversal).
        let mut text_box = TextBoxObject {
            width: HwpUnit::from_mm(50.0),
            height: HwpUnit::from_mm(20.0),
            border_fill_id: 1,
            treat_as_char: false,
            wrap_mode: TextWrapMode::TopAndBottom,
            paragraphs: vec![Paragraph::default()],
        };
        let mut tb_eq = EquationObject::new("sqrt{x}");
        tb_eq.treat_as_char = false;
        text_box.paragraphs[0]
            .runs
            .push(Run::control(0, InlineControl::Equation(tb_eq)));
        let mut body_para = Paragraph::from_text("본문".to_string());
        body_para
            .runs
            .push(Run::control(0, InlineControl::TextBox(Box::new(text_box))));
        doc.sections[0].paragraphs.push(body_para);
    }
    recalc(&mut session);
    session
}

#[test]
fn hwpx_equation_treat_as_char_and_size_roundtrip() {
    let session = equation_roundtrip_session();
    let expected = document_equations(&session);
    assert_eq!(expected.len(), 4);
    let bytes = session.export_hwpx().expect("export hwpx");
    let reopened = HwpEditorSession::open_bytes(&bytes, None, None).expect("reopen");
    let got = document_equations(&reopened);
    assert_eq!(got.len(), expected.len(), "equation count after reopen");
    for (index, (want, actual)) in expected.iter().zip(got.iter()).enumerate() {
        assert_eq!(actual.script, want.script, "equation {index} script");
        assert_eq!(
            actual.treat_as_char, want.treat_as_char,
            "equation {index} treat_as_char"
        );
        assert_eq!(
            actual.width.raw(),
            want.width.raw(),
            "equation {index} width"
        );
        assert_eq!(
            actual.height.raw(),
            want.height.raw(),
            "equation {index} height"
        );
        assert_eq!(
            actual.base_size.raw(),
            want.base_size.raw(),
            "equation {index} base size"
        );
        assert_eq!(
            actual.color.to_hwp_bgr(),
            want.color.to_hwp_bgr(),
            "equation {index} color"
        );
    }
}

fn page_num_field(name: &str, text: &str) -> InlineControl {
    InlineControl::Field(FieldControl {
        kind: FieldKind::PageNum,
        name: name.to_string(),
        command: String::new(),
        instruction: "PAGE".to_string(),
        text: text.to_string(),
    })
}

fn click_here_field(name: &str, instruction: &str, text: &str) -> InlineControl {
    InlineControl::Field(FieldControl {
        kind: FieldKind::ClickHere,
        name: name.to_string(),
        command: "clickhere".to_string(),
        instruction: instruction.to_string(),
        text: text.to_string(),
    })
}

fn field_roundtrip_session() -> HwpEditorSession {
    let mut session = HwpEditorSession::create_blank(Some("field-rt.hwp".to_string()));
    {
        let doc = session.editor_mut().core_mut().document_mut();
        doc.sections[0].paragraphs[0].runs = vec![
            Run::control(0, page_num_field("쪽번호", "7")),
            Run::control(0, click_here_field("누름틀", "안내문", "값")),
        ];
        let mut table = Table::new_grid(62, 1, 1, HwpUnit::from_mm(120.0));
        let cell = table.cell_mut(0, 0).expect("cell");
        let mut footer_para = Paragraph::from_text("머리말 쪽번호 ".to_string());
        footer_para
            .runs
            .push(Run::control(0, page_num_field("쪽번호2", "12")));
        cell.paragraphs = vec![footer_para];
        doc.sections[0].page_def.footer_margin = HwpUnit::from_mm(25.0);
        doc.sections[0].footers.push(HeaderFooter {
            is_footer: true,
            target: ApplyPageTarget::Both,
            paragraphs: vec![table_para(table)],
        });
    }
    recalc(&mut session);
    session
}

#[test]
fn hwp5_page_num_field_kind_roundtrip() {
    let session = field_roundtrip_session();
    let hwpx = session.export_hwpx().expect("export hwpx");
    let hwpx_fields =
        document_fields(&HwpEditorSession::open_bytes(&hwpx, None, None).expect("hwpx reopen"));
    assert_eq!(hwpx_fields.len(), 3);
    let hwpx_by_name = |name: &str| hwpx_fields.iter().find(|f| f.name == name).expect("field");
    assert_eq!(hwpx_by_name("쪽번호").kind, FieldKind::PageNum);
    assert_eq!(hwpx_by_name("쪽번호2").kind, FieldKind::PageNum);
    assert_eq!(hwpx_by_name("누름틀").kind, FieldKind::ClickHere);

    let hwp = session.export_hwp().expect("export hwp");
    let reopened = HwpEditorSession::open_bytes(&hwp, None, None).expect("hwp reopen");
    let fields = document_fields(&reopened);
    assert_eq!(fields.len(), 3, "field count");
    let by_name = |fields: &[FieldControl], name: &str| {
        fields
            .iter()
            .find(|f| f.name == name)
            .expect("field")
            .clone()
    };
    let body_pn = by_name(&fields, "쪽번호");
    assert_eq!(body_pn.kind, FieldKind::PageNum, "body page number kind");
    assert_eq!(body_pn.instruction, "PAGE");
    assert_eq!(body_pn.text, "7");
    let click = by_name(&fields, "누름틀");
    assert_eq!(
        click.kind,
        FieldKind::ClickHere,
        "regular ClickHere stays ClickHere"
    );
    let footer_pn = by_name(&fields, "쪽번호2");
    assert_eq!(
        footer_pn.kind,
        FieldKind::PageNum,
        "footer table cell page number kind"
    );
    assert_eq!(footer_pn.text, "12");
    assert_eq!(footer_pn.instruction, "PAGE");

    // HWPX originated PAGE_NUM field exported to HWP5 also restores PageNum on reopen.
    let from_hwpx = HwpEditorSession::open_bytes(&hwpx, None, None).expect("hwpx reopen");
    let hwp_from_hwpx = from_hwpx.export_hwp().expect("hwp export from hwpx");
    let reopened_from_hwpx =
        HwpEditorSession::open_bytes(&hwp_from_hwpx, None, None).expect("reopen hwp from hwpx");
    let fields = document_fields(&reopened_from_hwpx);
    assert_eq!(by_name(&fields, "쪽번호").kind, FieldKind::PageNum);
    assert_eq!(by_name(&fields, "쪽번호2").kind, FieldKind::PageNum);
    assert_eq!(by_name(&fields, "누름틀").kind, FieldKind::ClickHere);

    // HWPX re-export after the HWP5 roundtrip keeps PAGE_NUM.
    let hwpx_again = reopened.export_hwpx().expect("hwpx again");
    let fields = document_fields(
        &HwpEditorSession::open_bytes(&hwpx_again, None, None).expect("hwpx again reopen"),
    );
    assert_eq!(by_name(&fields, "쪽번호").kind, FieldKind::PageNum);
    assert_eq!(by_name(&fields, "쪽번호2").kind, FieldKind::PageNum);
}

fn textbox_border_fill_session() -> HwpEditorSession {
    let mut session = HwpEditorSession::create_blank(Some("textbox-border-rt.hwp".to_string()));
    {
        let doc = session.editor_mut().core_mut().document_mut();
        doc.doc_info.border_fills.push(BorderFill {
            id: 78,
            left: BorderEdge::default(),
            right: BorderEdge::default(),
            top: BorderEdge::default(),
            bottom: BorderEdge::default(),
            background_color: Some(ColorRef::rgb(77, 88, 99)),
        });
        let mut paragraph = Paragraph::from_text("본문".to_string());
        paragraph.runs.push(Run::control(
            0,
            InlineControl::TextBox(Box::new(TextBoxObject {
                width: HwpUnit::from_mm(50.0),
                height: HwpUnit::from_mm(20.0),
                border_fill_id: 78,
                treat_as_char: false,
                wrap_mode: TextWrapMode::TopAndBottom,
                paragraphs: vec![Paragraph::from_text("테두리 글상자".to_string())],
            })),
        ));
        doc.sections[0].paragraphs.push(paragraph);
    }
    recalc(&mut session);
    session
}

#[test]
fn hwp5_textbox_border_fill_roundtrip() {
    let session = textbox_border_fill_session();
    let hwp = session.export_hwp().expect("export hwp");
    let reopened = HwpEditorSession::open_bytes(&hwp, None, None).expect("hwp reopen");
    let doc = reopened.editor().document();
    let ids: Vec<u16> = doc.sections[0]
        .paragraphs
        .iter()
        .flat_map(|paragraph| paragraph.runs.iter())
        .filter_map(|run| match run.control.as_ref() {
            Some(InlineControl::TextBox(text_box)) => Some(text_box.border_fill_id),
            _ => None,
        })
        .collect();
    assert_eq!(ids, vec![78]);
}
