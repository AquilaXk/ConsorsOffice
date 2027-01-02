//! Internal test-fixture builders for `consorsoffice-app`'s `hwp_session` integration tests.
//!
//! Kept inside `hwp_engine` so downstream crates (`consorsoffice-app`) never import `hwp2x` types
//! directly and stay strictly behind the `hwp_engine` boundary.

use crate::hwp_engine::rhwp_compat::model::{
    ApplyPageTarget, EquationObject, FootnoteObject, HeaderFooter, InlineControl, Paragraph,
    PictureObject, Run, ShapeKind, ShapeObject, Table, TextWrapMode,
};
use crate::hwp_engine::rhwp_compat::{ColorRef, EditCommand, HwpUnit};

use super::session::HwpEditorSession;
use crate::ConsorsOfficeError;

/// Builds an HWP 5.0 fixture with a note-scoped equation + 1x2 table and a second 120-paragraph
/// overflow footnote.
#[doc(hidden)]
pub fn build_note_overflow_fixture_hwp() -> Result<Vec<u8>, ConsorsOfficeError> {
    let mut fixture = HwpEditorSession::create_blank(None);
    {
        let doc = fixture.editor_mut().core_mut().document_mut();
        let mut table = Table::new_grid(1, 2, 1, HwpUnit::from_mm(50.0));
        if let Some(cell) = table.cell_mut(0, 0) {
            cell.paragraphs = vec![Paragraph::from_text("각주 표 셀")];
        }
        let mut table_para = Paragraph::default();
        table_para
            .runs
            .push(Run::control(0, InlineControl::Table(Box::new(table))));
        let body = &mut doc.sections[0].paragraphs[0];
        body.runs.push(Run::text(0, "본문 "));
        body.runs.push(Run::control(
            0,
            InlineControl::Footnote(Box::new(FootnoteObject {
                number: 1,
                is_endnote: false,
                paragraphs: vec![
                    Paragraph::with_equation(EquationObject::new("a over b")),
                    table_para,
                ],
            })),
        ));
        let long_note = (0..120)
            .map(|i| Paragraph::from_text(format!("긴 각주 문장 번호 {i} 입니다.")))
            .collect();
        body.runs.push(Run::control(
            0,
            InlineControl::Footnote(Box::new(FootnoteObject {
                number: 2,
                is_endnote: false,
                paragraphs: long_note,
            })),
        ));
    }
    fixture.editor_mut().core_mut().invalidate_caches();
    fixture.export_hwp()
}

/// Builds an HWP 5.0 fixture containing equations inside a table cell, a footnote, and a header,
/// plus text inside the table cell for hyperlink testing.
#[doc(hidden)]
pub fn build_nested_cell_note_header_equation_fixture_hwp() -> Result<Vec<u8>, ConsorsOfficeError> {
    let mut fixture = HwpEditorSession::create_blank(Some("nested.hwp".to_string()));
    {
        let doc = fixture.editor_mut().core_mut().document_mut();
        let mut table = Table::new_grid(1, 1, 1, HwpUnit::from_mm(80.0));
        if let Some(cell) = table.cell_mut(0, 0) {
            cell.paragraphs = vec![
                Paragraph::from_text("셀 링크글자 뒤"),
                Paragraph::with_equation(EquationObject::new("x^2 + y^2")),
            ];
        }
        let note = FootnoteObject {
            number: 1,
            is_endnote: false,
            paragraphs: vec![Paragraph::with_equation(EquationObject::new("a over b"))],
        };
        let paragraph = &mut doc.sections[0].paragraphs[0];
        paragraph.runs = vec![
            Run::control(0, InlineControl::Table(Box::new(table))),
            Run::text(0, " 본문 "),
            Run::control(0, InlineControl::Footnote(Box::new(note))),
        ];
        doc.sections[0].headers.push(HeaderFooter {
            is_footer: false,
            target: ApplyPageTarget::Both,
            paragraphs: vec![Paragraph::with_equation(EquationObject::new(
                "alpha + beta",
            ))],
        });
        fixture.editor_mut().core_mut().invalidate_caches();
    }
    fixture.export_hwp()
}

/// Builds an HWP 5.0 fixture with a nested 1x2 table inside a 1x2 outer table, a footnote, and an
/// equation for nested cell-path and note-ref memo RPC tests.
#[doc(hidden)]
pub fn build_nested_cell_rpc_fixture_hwp() -> Result<Vec<u8>, ConsorsOfficeError> {
    let mut fixture = HwpEditorSession::create_blank(Some("rpc-nested.hwp".to_string()));
    {
        let doc = fixture.editor_mut().core_mut().document_mut();
        let mut inner = Table::new_grid(1, 1, 2, HwpUnit::from_mm(40.0));
        if let Some(cell) = inner.cell_mut(0, 1) {
            cell.paragraphs = vec![Paragraph::from_text("안쪽 셀 ")];
        }
        let mut outer = Table::new_grid(1, 1, 2, HwpUnit::from_mm(80.0));
        if let Some(cell) = outer.cell_mut(0, 1) {
            cell.paragraphs = vec![
                Paragraph::from_text("바깥 셀 "),
                Paragraph {
                    runs: vec![Run::control(0, InlineControl::Table(Box::new(inner)))],
                    ..Paragraph::default()
                },
            ];
        }
        let footnote = FootnoteObject {
            number: 1,
            is_endnote: false,
            paragraphs: vec![Paragraph::from_text("각주 본문 ")],
        };
        let paragraph = &mut doc.sections[0].paragraphs[0];
        paragraph.runs = vec![
            Run::text(0, "본문 "),
            Run::control(0, InlineControl::Table(Box::new(outer))),
            Run::control(0, InlineControl::Footnote(Box::new(footnote))),
            Run::control(0, InlineControl::Equation(EquationObject::new("a+b"))),
        ];
        fixture.editor_mut().core_mut().invalidate_caches();
    }
    fixture.export_hwp()
}

/// Builds an in-memory [`HwpEditorSession`] with a 1x2 table containing a picture in cell 0 and a
/// shape in cell 1, plus a header containing a shape.
#[doc(hidden)]
pub fn build_cell_and_header_footer_props_session() -> HwpEditorSession {
    let mut session = HwpEditorSession::create_blank(Some("cell-header-props.hwp".to_string()));
    {
        let doc = session.editor_mut().core_mut().document_mut();
        let mut table = Table::new_grid(1, 1, 2, HwpUnit::from_mm(100.0));
        let mut picture_para = Paragraph::default();
        picture_para.runs.push(Run::control(
            0,
            InlineControl::Picture(PictureObject {
                bin_item_id: 1,
                width: HwpUnit::from_mm(30.0),
                height: HwpUnit::from_mm(20.0),
                treat_as_char: false,
                wrap_mode: TextWrapMode::Square,
                alt_text: String::new(),
            }),
        ));
        let mut shape_para = Paragraph::default();
        shape_para.runs.push(Run::control(
            0,
            InlineControl::Shape(Box::new(ShapeObject {
                kind: ShapeKind::Rectangle,
                width: HwpUnit::from_mm(35.0),
                height: HwpUnit::from_mm(12.0),
                stroke_color: ColorRef::BLACK,
                stroke_width: HwpUnit::from_mm(0.25),
                fill_color: Some(ColorRef::WHITE),
                ..ShapeObject::default()
            })),
        ));
        if let Some(cell0) = table.cell_mut(0, 0) {
            cell0.paragraphs = vec![picture_para];
        }
        if let Some(cell1) = table.cell_mut(0, 1) {
            cell1.paragraphs = vec![shape_para.clone()];
        }
        let section = &mut doc.sections[0];
        section.headers.push(HeaderFooter {
            is_footer: false,
            target: ApplyPageTarget::Both,
            paragraphs: vec![Paragraph::from_text("머리말"), shape_para],
        });
        section.paragraphs[0]
            .runs
            .push(Run::control(0, InlineControl::Table(Box::new(table))));
    }
    let _ = session
        .editor_mut()
        .core_mut()
        .execute(EditCommand::RecalculateTables);
    session
}
