//! Engine-layer document structural invariant checker (PD-541).
//!
//! Enforces structural, referential, security, and resource invariants on [`RichDocument`] and
//! [`DecodedDocument`] right after decoding and right before encoding so corrupted, hostile, or
//! inconsistent models fail closed at the engine boundary.

use std::collections::HashSet;

use crate::docx_lossless::{
    is_valid_preserved_docx_paragraph, is_valid_preserved_docx_paragraph_with_context,
    DocxPreservationContext, MAX_PRESERVED_DOC_XML_BYTES,
};
use crate::docx_patcher::{is_valid_preserved_docx_table, MAX_PRESERVED_TABLE_XML_BYTES};
use crate::rich_document::{
    normalize_hex_color, safe_link_target, RichBlock, RichDocument, RichParagraph,
    MAX_PARA_SPACING_TWIPS,
};
use crate::rich_external_image::check_document_external_images;
use crate::rich_image::check_document_images;
use crate::rich_readers::{DecodedContent, DecodedDocument};
use crate::xml_stream::xml_part_guard::has_forbidden_char;
use crate::ConsorsOfficeError;

/// Maximum top-level blocks permitted in one rich document.
pub const MAX_DOCUMENT_BLOCKS: usize = 200_000;
/// Maximum runs permitted across one rich document.
pub const MAX_DOCUMENT_RUNS: usize = 500_000;
/// Maximum spreadsheet row index (ECMA-376 worksheet grid 1,048,576 rows, 0-based).
pub const MAX_SHEET_ROW_INDEX: u32 = 1_048_576;
/// Maximum spreadsheet column index (ECMA-376 worksheet grid 16,384 columns, 0-based).
pub const MAX_SHEET_COL_INDEX: u32 = 16_384;
/// Maximum cells permitted across a decoded workbook.
pub const MAX_WORKBOOK_CELLS: usize = 2_000_000;
/// Maximum slides permitted in a decoded presentation.
pub const MAX_SLIDES_COUNT: usize = 4_096;

/// Non-fatal structural advisories collected alongside fatal invariant enforcement.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct DocumentInvariantReport {
    pub blocks_checked: usize,
    pub runs_checked: usize,
    pub tables_checked: usize,
    pub images_checked: usize,
    pub external_images_checked: usize,
    pub advisories: Vec<String>,
}

fn invariant_err(msg: impl Into<String>) -> ConsorsOfficeError {
    ConsorsOfficeError::CorruptedContainer(format!("문서 불변식 검사 실패: {}", msg.into()))
}

fn check_runs_invariants(
    runs: &[crate::RichRun],
    strict_text_and_extras: bool,
    run_total: &mut usize,
    note_ids: &HashSet<(crate::rich_notes::RichNoteKind, u32)>,
    advisories: &mut Vec<String>,
) -> Result<(), ConsorsOfficeError> {
    for run in runs {
        *run_total = run_total.saturating_add(1);
        if *run_total > MAX_DOCUMENT_RUNS {
            return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                "문서 런 개수가 허용 상한({MAX_DOCUMENT_RUNS})을 초과했습니다."
            )));
        }
        if strict_text_and_extras && has_forbidden_char(&run.text) {
            return Err(invariant_err(
                "문단 텍스트에 허용되지 않는 XML 1.0 제어 문자가 포함되어 있습니다.",
            ));
        }
        if let Some(sz) = run.size_half_pt {
            if !(1..=3276).contains(&sz) {
                return Err(invariant_err(format!(
                    "글꼴 크기({sz} half-pt)가 허용 범위를 벗어났습니다."
                )));
            }
        }
        if let Some(ref c) = run.color {
            if normalize_hex_color(c).is_none() {
                return Err(invariant_err(format!("잘못된 글자 색 값입니다: '{c}'")));
            }
        }
        if let Some(ref hl) = run.highlight {
            if normalize_hex_color(hl).is_none() {
                return Err(invariant_err(format!("잘못된 강조 색 값입니다: '{hl}'")));
            }
        }
        if strict_text_and_extras {
            if let Some(ref link) = run.link {
                if safe_link_target(link).is_none() {
                    return Err(ConsorsOfficeError::SecurityViolation(format!(
                        "허용되지 않는 하이퍼링크 대상이 문서 모델에 포함되어 있습니다: '{link}'"
                    )));
                }
            }
        }
        if let Some(note_ref) = run.note_ref {
            if !note_ids.is_empty() && !note_ids.contains(&note_ref) && advisories.len() < 16 {
                advisories.push(format!(
                    "각주·미주 참조({:?} #{})에 대응하는 본문이 없습니다.",
                    note_ref.0, note_ref.1
                ));
            }
        }
    }
    Ok(())
}

#[expect(
    clippy::too_many_arguments,
    reason = "paragraph invariant check shares run/xml budgets and preservation context"
)]
fn check_paragraph_invariants(
    p: &RichParagraph,
    strict_text_and_extras: bool,
    run_total: &mut usize,
    preserved_xml_bytes: &mut usize,
    preservation_ctx: Option<&DocxPreservationContext<'_>>,
    note_ids: &HashSet<(crate::rich_notes::RichNoteKind, u32)>,
    style_names: &HashSet<String>,
    advisories: &mut Vec<String>,
) -> Result<(), ConsorsOfficeError> {
    if let Some(name) = p.word.style_name.as_deref() {
        if name.is_empty()
            || name.chars().count() > crate::rich_word_blocks::MAX_STYLE_NAME_CHARS
            || name.chars().any(char::is_control)
        {
            return Err(invariant_err(
                "문단 스타일 이름이 비어 있거나 허용 범위를 벗어났습니다.",
            ));
        }
        if !style_names.contains(name) {
            return Err(invariant_err(format!(
                "문단이 정의되지 않은 스타일 '{name}'을 참조합니다."
            )));
        }
    }
    if p.heading_level > 6 {
        return Err(invariant_err(format!(
            "제목 수준({})이 0..=6 범위를 벗어났습니다.",
            p.heading_level
        )));
    }
    if p.word.outline_level > 9 {
        return Err(invariant_err(format!(
            "개요 수준({})이 0..=9 범위를 벗어났습니다.",
            p.word.outline_level
        )));
    }
    if p.list_level > 8 {
        return Err(invariant_err(format!(
            "목록 중첩 수준({})이 0..=8 범위를 벗어났습니다.",
            p.list_level
        )));
    }
    if p.space_before_twips
        .is_some_and(|v| v > MAX_PARA_SPACING_TWIPS)
        || p.space_after_twips
            .is_some_and(|v| v > MAX_PARA_SPACING_TWIPS)
    {
        return Err(invariant_err(
            "문단 앞·뒤 간격이 허용 상한(8,000 twips)을 초과했습니다.",
        ));
    }
    if let Some(cols) = p.columns {
        if !(2..=16).contains(&cols.count) {
            return Err(invariant_err(format!(
                "다단 개수({})가 2..=16 범위를 벗어났습니다.",
                cols.count
            )));
        }
    }
    if let Some(specs) = p.word.column_specs.as_deref() {
        let count = p.columns.map_or(0, |c| usize::from(c.count));
        if !(2..=16).contains(&count) || specs.len() != count {
            return Err(invariant_err(
                "다단 열 너비·간격 목록이 단 개수와 맞지 않습니다.".to_string(),
            ));
        }
        if specs.iter().any(|s| {
            s.width_twips == 0 || s.width_twips > crate::rich_word_blocks::MAX_COLUMN_TWIPS
        }) {
            return Err(invariant_err(
                "다단 열 너비가 허용 범위(1..=31,680 twips)를 벗어났습니다.".to_string(),
            ));
        }
    }
    if let Some(preserved) = p.word.source_xml.as_ref() {
        let valid = match preservation_ctx {
            Some(ctx) => is_valid_preserved_docx_paragraph_with_context(&preserved.raw_xml, ctx),
            None => is_valid_preserved_docx_paragraph(&preserved.raw_xml),
        };
        if !valid {
            return Err(invariant_err(
                "보존된 원본 문단 XML이 안전성·정형성 검사를 통과하지 못했습니다.",
            ));
        }
        *preserved_xml_bytes = preserved_xml_bytes.saturating_add(preserved.raw_xml.len());
        if *preserved_xml_bytes > MAX_PRESERVED_DOC_XML_BYTES {
            return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                "보존된 원본 문단 XML 합계 크기가 허용 상한(8 MiB)을 초과했습니다.".to_string(),
            ));
        }
    }

    check_runs_invariants(
        &p.runs,
        strict_text_and_extras,
        run_total,
        note_ids,
        advisories,
    )?;
    for tb in &p.word.text_boxes {
        for nested in &tb.paragraphs {
            check_paragraph_invariants(
                nested,
                strict_text_and_extras,
                run_total,
                preserved_xml_bytes,
                preservation_ctx,
                note_ids,
                style_names,
                advisories,
            )?;
        }
    }
    Ok(())
}

fn check_table_invariants(
    table: &crate::RichTable,
    strict_table_extras: bool,
    run_total: &mut usize,
    preserved_xml_bytes: &mut usize,
    preservation_ctx: Option<&DocxPreservationContext<'_>>,
    note_ids: &HashSet<(crate::rich_notes::RichNoteKind, u32)>,
    advisories: &mut Vec<String>,
) -> Result<(), ConsorsOfficeError> {
    if let Some(preserved) = table.source_xml.as_ref() {
        if preserved.raw_xml.len() > MAX_PRESERVED_TABLE_XML_BYTES {
            return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                "보존된 원본 표 XML 크기({})가 허용 상한({MAX_PRESERVED_TABLE_XML_BYTES} bytes, 512 KiB)을 초과했습니다.",
                preserved.raw_xml.len()
            )));
        }
        if !is_valid_preserved_docx_table(&preserved.raw_xml, preservation_ctx) {
            return Err(invariant_err(
                "보존된 원본 표 XML이 안전성·정형성 검사를 통과하지 못했습니다.",
            ));
        }
        *preserved_xml_bytes = preserved_xml_bytes.saturating_add(preserved.raw_xml.len());
        if *preserved_xml_bytes > MAX_PRESERVED_DOC_XML_BYTES {
            return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                "보존된 원본 본문·표 XML 합계 크기가 허용 상한(8 MiB)을 초과했습니다.".to_string(),
            ));
        }
    }
    let row_count = table.rows.len();
    if table.header_rows as usize > row_count && row_count > 0 {
        return Err(invariant_err(format!(
            "표 머리글 행 수({})가 전체 행 수({row_count})를 초과합니다.",
            table.header_rows
        )));
    }
    if strict_table_extras {
        for row in &table.rows {
            for cell in row {
                if has_forbidden_char(cell) {
                    return Err(invariant_err(
                        "표 셀에 허용되지 않는 XML 1.0 제어 문자가 포함되어 있습니다.",
                    ));
                }
            }
        }
    }
    if strict_table_extras {
        let mut occupied: HashSet<(usize, usize)> = HashSet::new();
        for m in &table.merges {
            if m.row_span == 0 || m.col_span == 0 {
                return Err(invariant_err("표 병합 영역의 행·열 범위가 0입니다."));
            }
            let start_r = m.row as usize;
            let start_c = m.col as usize;
            let end_r = start_r
                .checked_add(m.row_span as usize)
                .ok_or_else(|| invariant_err("표 병합 행 범위가 오버플로되었습니다."))?;
            if end_r > row_count {
                return Err(invariant_err("표 병합 영역이 표 행 경계를 벗어났습니다."));
            }
            for (r, row) in table.rows.iter().enumerate().take(end_r).skip(start_r) {
                let cols = row.len();
                let end_c = start_c
                    .checked_add(m.col_span as usize)
                    .ok_or_else(|| invariant_err("표 병합 열 범위가 오버플로되었습니다."))?;
                if end_c > cols {
                    return Err(invariant_err("표 병합 영역이 표 열 경계를 벗어났습니다."));
                }
                for c in start_c..end_c {
                    if !occupied.insert((r, c)) {
                        return Err(invariant_err("표 병합 영역이 서로 겹칩니다."));
                    }
                }
            }
        }
        for link in &table.links {
            if safe_link_target(&link.url).is_none() {
                return Err(ConsorsOfficeError::SecurityViolation(
                    "표 셀에 허용되지 않는 하이퍼링크 대상이 포함되어 있습니다.".to_string(),
                ));
            }
        }
    }
    for ci in &table.cell_images {
        let r = ci.row as usize;
        let c = ci.col as usize;
        if r >= row_count || c >= table.rows[r].len() {
            return Err(invariant_err("표 셀 그림 좌표가 표 경계를 벗어났습니다."));
        }
    }
    for cp in &table.cell_paragraphs {
        let r = cp.row as usize;
        let c = cp.col as usize;
        if r >= row_count || c >= table.rows[r].len() {
            if strict_table_extras {
                return Err(invariant_err("표 셀 문단 좌표가 표 경계를 벗어났습니다."));
            }
            continue;
        }
        for para in &cp.paragraphs {
            check_runs_invariants(
                &para.runs,
                strict_table_extras,
                run_total,
                note_ids,
                advisories,
            )?;
        }
    }
    Ok(())
}

/// Validates structural, security, and resource invariants of a [`RichDocument`] strictly.
pub fn check_rich_document_invariants(
    doc: &RichDocument,
) -> Result<DocumentInvariantReport, ConsorsOfficeError> {
    check_rich_document_invariants_inner(doc, true)
}

/// Validates structural, security, and resource invariants prior to encoding while allowing
/// [`crate::RichTable`]'s writer-side defensive filtering for post-construction `merges`/`links`.
pub fn check_rich_document_encode_invariants(
    doc: &RichDocument,
) -> Result<DocumentInvariantReport, ConsorsOfficeError> {
    check_rich_document_invariants_inner(doc, false)
}

fn check_rich_document_invariants_inner(
    doc: &RichDocument,
    strict_table_extras: bool,
) -> Result<DocumentInvariantReport, ConsorsOfficeError> {
    if doc.blocks.len() > MAX_DOCUMENT_BLOCKS {
        return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
            "문서 블록 수({})가 허용 상한({MAX_DOCUMENT_BLOCKS})을 초과했습니다.",
            doc.blocks.len()
        )));
    }
    if strict_table_extras && has_forbidden_char(&doc.title) {
        return Err(invariant_err(
            "문서 제목에 허용되지 않는 XML 1.0 제어 문자가 포함되어 있습니다.",
        ));
    }
    check_document_images(doc)?;
    check_document_external_images(doc)?;
    crate::rich_form_controls::check_document_form_controls(doc)?;
    if doc.styles.len() > crate::rich_word_blocks::MAX_CUSTOM_STYLES {
        return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
            "사용자 스타일 수({})가 허용 상한({})을 초과했습니다.",
            doc.styles.len(),
            crate::rich_word_blocks::MAX_CUSTOM_STYLES
        )));
    }
    let mut style_names: HashSet<String> = HashSet::with_capacity(doc.styles.len());
    let mut style_keys: HashSet<String> = HashSet::with_capacity(doc.styles.len());
    for style in &doc.styles {
        let Some(checked) = style.clone().checked() else {
            return Err(invariant_err(
                "사용자 스타일 값이 허용 범위를 벗어났습니다.",
            ));
        };
        if crate::rich_word_blocks::is_reserved_style_name(&checked.name) {
            return Err(invariant_err(
                "사용자 스타일이 기본 스타일 이름을 사용합니다.",
            ));
        }
        if !style_keys.insert(checked.name.to_ascii_lowercase()) {
            return Err(invariant_err("사용자 스타일 이름이 겹칩니다."));
        }
        style_names.insert(checked.name);
    }

    if let Some(pkg) = doc.source_docx_package.as_deref() {
        pkg.validate()?;
    }
    let preservation_ctx = doc
        .source_docx_package
        .as_deref()
        .map(crate::docx_patcher::DocxPreservedPackage::preservation_context);
    let note_ids: HashSet<(crate::rich_notes::RichNoteKind, u32)> =
        doc.notes.iter().map(|n| (n.kind, n.id)).collect();
    let mut report = DocumentInvariantReport {
        blocks_checked: doc.blocks.len(),
        ..DocumentInvariantReport::default()
    };
    let mut preserved_xml_bytes = 0usize;

    for block in &doc.blocks {
        match block {
            RichBlock::Paragraph(p) => {
                check_paragraph_invariants(
                    p,
                    strict_table_extras,
                    &mut report.runs_checked,
                    &mut preserved_xml_bytes,
                    preservation_ctx.as_ref(),
                    &note_ids,
                    &style_names,
                    &mut report.advisories,
                )?;
            }
            RichBlock::Table(table) => {
                report.tables_checked += 1;
                check_table_invariants(
                    table,
                    strict_table_extras,
                    &mut report.runs_checked,
                    &mut preserved_xml_bytes,
                    preservation_ctx.as_ref(),
                    &note_ids,
                    &mut report.advisories,
                )?;
            }
            RichBlock::Image(_) => {
                report.images_checked += 1;
            }
            RichBlock::ExternalImage(_) => {
                report.external_images_checked += 1;
            }
            RichBlock::Chart(_) => {}
        }
    }
    for frame_paras in [
        &doc.page_frame.header,
        &doc.page_frame.footer,
        &doc.page_frame.first_header,
        &doc.page_frame.first_footer,
        &doc.page_frame.even_header,
        &doc.page_frame.even_footer,
    ] {
        for p in frame_paras {
            check_paragraph_invariants(
                p,
                strict_table_extras,
                &mut report.runs_checked,
                &mut preserved_xml_bytes,
                preservation_ctx.as_ref(),
                &note_ids,
                &style_names,
                &mut report.advisories,
            )?;
        }
    }
    if strict_table_extras {
        for note in &doc.notes {
            if has_forbidden_char(&note.text) {
                return Err(invariant_err(
                    "각주·미주 텍스트에 허용되지 않는 XML 1.0 제어 문자가 포함되어 있습니다.",
                ));
            }
        }
    }
    Ok(report)
}

/// Validates structural invariants across any [`DecodedDocument`] (document, workbook, or slides).
pub fn check_decoded_document_invariants(
    decoded: &DecodedDocument,
) -> Result<DocumentInvariantReport, ConsorsOfficeError> {
    match &decoded.content {
        DecodedContent::Document(doc) => check_rich_document_invariants(doc),
        DecodedContent::Workbook(sheets) => {
            let mut total_cells = 0usize;
            for (name, cells) in sheets {
                if name.trim().is_empty() {
                    return Err(invariant_err("시트 이름이 비어 있습니다."));
                }
                total_cells = total_cells.saturating_add(cells.len());
                if total_cells > MAX_WORKBOOK_CELLS {
                    return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                        "워크북 셀 수가 허용 상한({MAX_WORKBOOK_CELLS})을 초과했습니다."
                    )));
                }
                for &(row, col, _) in cells {
                    if row >= MAX_SHEET_ROW_INDEX || col >= MAX_SHEET_COL_INDEX {
                        return Err(invariant_err(format!(
                            "시트 셀 좌표({row}, {col})가 그리드 범위를 벗어났습니다."
                        )));
                    }
                }
            }
            Ok(DocumentInvariantReport {
                blocks_checked: sheets.len(),
                runs_checked: total_cells,
                ..DocumentInvariantReport::default()
            })
        }
        DecodedContent::Slides(slides) => {
            if slides.len() > MAX_SLIDES_COUNT {
                return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                    "슬라이드 수({})가 허용 상한({MAX_SLIDES_COUNT})을 초과했습니다.",
                    slides.len()
                )));
            }
            Ok(DocumentInvariantReport {
                blocks_checked: slides.len(),
                ..DocumentInvariantReport::default()
            })
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{CellMerge, RichRun, RichTable};

    #[test]
    fn rejects_invalid_heading_and_unsafe_link() {
        let bad_heading = RichDocument {
            blocks: vec![RichBlock::Paragraph(Box::new(RichParagraph {
                runs: vec![RichRun::plain("제목")],
                heading_level: 9,
                ..RichParagraph::default()
            }))],
            ..RichDocument::default()
        };
        assert!(check_rich_document_invariants(&bad_heading).is_err());

        let bad_link = RichDocument {
            blocks: vec![RichBlock::Paragraph(Box::new(RichParagraph {
                runs: vec![RichRun {
                    text: "click".to_string(),
                    link: Some("javascript:alert(1)".to_string()),
                    ..RichRun::default()
                }],
                ..RichParagraph::default()
            }))],
            ..RichDocument::default()
        };
        assert!(matches!(
            check_rich_document_invariants(&bad_link),
            Err(ConsorsOfficeError::SecurityViolation(_))
        ));
    }

    #[test]
    fn rejects_overlapping_and_out_of_bounds_table_merges() {
        let mut table = RichTable::from(vec![
            vec!["a".to_string(), "b".to_string()],
            vec!["c".to_string(), "d".to_string()],
        ]);
        table.merges = vec![
            CellMerge {
                row: 0,
                col: 0,
                row_span: 2,
                col_span: 2,
            },
            CellMerge {
                row: 1,
                col: 1,
                row_span: 1,
                col_span: 1,
            },
        ];
        let doc = RichDocument {
            blocks: vec![RichBlock::Table(table)],
            ..RichDocument::default()
        };
        assert!(check_rich_document_invariants(&doc).is_err());
    }

    #[test]
    fn rejects_control_chars_and_accepts_clean_document() {
        let bad_ctrl = RichDocument {
            blocks: vec![RichBlock::Paragraph(Box::new(RichParagraph {
                runs: vec![RichRun::plain("bad\u{0000}text")],
                ..RichParagraph::default()
            }))],
            ..RichDocument::default()
        };
        assert!(check_rich_document_invariants(&bad_ctrl).is_err());

        let ok = RichDocument {
            title: "정상 문서".to_string(),
            blocks: vec![RichBlock::Paragraph(Box::new(RichParagraph {
                runs: vec![RichRun::plain("정상 문단")],
                heading_level: 1,
                ..RichParagraph::default()
            }))],
            ..RichDocument::default()
        };
        let report = check_rich_document_invariants(&ok).unwrap();
        assert_eq!(report.blocks_checked, 1);
        assert_eq!(report.runs_checked, 1);
    }

    #[test]
    fn rejects_invalid_styles_and_dead_style_references() {
        use crate::rich_word_blocks::RichStyleDef;
        let with_style = |name: &str| RichDocument {
            styles: vec![RichStyleDef {
                name: name.to_string(),
                ..RichStyleDef::default()
            }],
            ..RichDocument::default()
        };
        assert!(check_rich_document_invariants(&with_style("강조")).is_ok());
        assert!(check_rich_document_invariants(&with_style("Title")).is_err());
        assert!(check_rich_document_invariants(&with_style("강조\u{0001}")).is_err());
        let mut wide = with_style("강조");
        wide.styles[0].left_indent_twips = Some(288_001);
        assert!(check_rich_document_invariants(&wide).is_err());

        let mut duplicate = with_style("Alpha");
        duplicate.styles.push(RichStyleDef {
            name: "alpha".to_string(),
            ..RichStyleDef::default()
        });
        assert!(check_rich_document_invariants(&duplicate).is_err());

        let dead = RichDocument {
            blocks: vec![RichBlock::Paragraph(Box::new(RichParagraph {
                runs: vec![RichRun::plain("본문")],
                ..RichParagraph::default()
            }))],
            ..RichDocument::default()
        };
        let mut p = dead.clone();
        if let RichBlock::Paragraph(paragraph) = &mut p.blocks[0] {
            paragraph.word.style_name = Some("없는스타일".to_string());
        }
        assert!(check_rich_document_invariants(&p).is_err());
        let mut linked = with_style("강조");
        if let Some(RichBlock::Paragraph(paragraph)) = dead.blocks.first() {
            let mut paragraph = (**paragraph).clone();
            paragraph.word.style_name = Some("강조".to_string());
            linked
                .blocks
                .push(RichBlock::Paragraph(Box::new(paragraph)));
        }
        assert!(check_rich_document_invariants(&linked).is_ok());
    }

    #[test]
    fn rejects_invalid_nested_text_box_and_page_frame_paragraphs() {
        let bad_tb = crate::rich_word_blocks::RichTextBox {
            paragraphs: vec![RichParagraph {
                runs: vec![RichRun {
                    text: "evil".to_string(),
                    link: Some("javascript:alert(1)".to_string()),
                    ..RichRun::default()
                }],
                ..RichParagraph::default()
            }],
            width_emu: 914_400,
            height_emu: 914_400,
            wrap: crate::RichImageWrap::Square,
            fill: None,
            border: false,
            format: crate::rich_word_blocks::RichBoxFormat::default(),
        };
        let mut p = RichParagraph {
            runs: vec![RichRun::plain("body")],
            ..RichParagraph::default()
        };
        p.word.text_boxes.push(bad_tb);
        let doc_tb = RichDocument {
            blocks: vec![RichBlock::Paragraph(Box::new(p))],
            ..RichDocument::default()
        };
        assert!(matches!(
            check_rich_document_invariants(&doc_tb),
            Err(ConsorsOfficeError::SecurityViolation(_))
        ));

        let mut doc_hdr = RichDocument::default();
        doc_hdr.page_frame.header.push(RichParagraph {
            runs: vec![RichRun::plain("hdr")],
            heading_level: 9,
            ..RichParagraph::default()
        });
        assert!(check_rich_document_invariants(&doc_hdr).is_err());
    }
}
