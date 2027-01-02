//! CQRS edit commands and deterministic mutation execution over the `rhwp`-backed HWP model.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

use super::error::{HwpEngineError, Result};
use super::model::{
    Alignment, ApplyPageTarget, BinDataItem, BorderEdge, BorderFill, BorderLineStyle, CharShape,
    ChartKind, ChartObject, ChartSeries, Document, EquationObject, FieldControl, FieldKind,
    FontFace, FootnoteObject, HeaderFooter, HeadingKind, InlineControl, ParaShape, Paragraph,
    PictureObject, Run, Section, ShapeKind, ShapeObject, StyleDef, Table, TableCell,
    TablePageBreak, TableRow, TextBoxObject, TextWrapMode, UnderlineKind, VerticalAlign,
};
use super::units::{ColorRef, HwpUnit, Margins};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum ControlCodeKind {
    Tab,
    LineBreak,
    PageBreak,
    ColumnBreak,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct CharFormatMods {
    pub bold: Option<bool>,
    pub italic: Option<bool>,
    pub underline: Option<UnderlineKind>,
    pub strikeout: Option<bool>,
    pub superscript: Option<bool>,
    pub subscript: Option<bool>,
    pub font_name: Option<String>,
    pub font_size_pt: Option<f64>,
    pub text_color: Option<ColorRef>,
    pub shade_color: Option<Option<ColorRef>>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct ParaFormatMods {
    pub alignment: Option<Alignment>,
    pub margin_left_hu: Option<i32>,
    pub margin_right_hu: Option<i32>,
    pub indent_hu: Option<i32>,
    pub space_before_hu: Option<i32>,
    pub space_after_hu: Option<i32>,
    pub line_spacing_value: Option<i32>,
    pub heading_kind: Option<HeadingKind>,
    pub heading_id: Option<u16>,
    pub heading_level: Option<u8>,
    pub keep_with_next: Option<bool>,
    pub page_break_before: Option<bool>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum TrackChangeOp {
    Insert,
    Delete,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub enum EditCommand {
    InsertText {
        section: usize,
        paragraph: usize,
        char_offset: usize,
        text: String,
    },
    DeleteText {
        section: usize,
        paragraph: usize,
        char_offset: usize,
        char_len: usize,
    },
    InsertParagraph {
        section: usize,
        index: usize,
        text: String,
    },
    DeleteParagraph {
        section: usize,
        index: usize,
    },
    SetCharShape {
        section: usize,
        paragraph: usize,
        char_shape_id: u16,
    },
    SetParaShape {
        section: usize,
        paragraph: usize,
        para_shape_id: u16,
    },
    InsertTable {
        section: usize,
        paragraph_index: usize,
        rows: u16,
        cols: u16,
    },
    InsertTableRow {
        section: usize,
        paragraph: usize,
        table_index: usize,
        at_row: usize,
    },
    DeleteTableRow {
        section: usize,
        paragraph: usize,
        table_index: usize,
        row: usize,
    },
    SetTableCellText {
        section: usize,
        paragraph: usize,
        table_index: usize,
        row: usize,
        col: usize,
        text: String,
    },
    PutFieldText {
        name: String,
        text: String,
    },
    InsertEquation {
        section: usize,
        paragraph_index: usize,
        script: String,
    },
    RecalculateTables,
    ReplaceText {
        section: usize,
        paragraph: usize,
        char_offset: usize,
        char_len: usize,
        replacement: String,
    },
    ReplaceAll {
        pattern: String,
        replacement: String,
        #[serde(default)]
        case_sensitive: bool,
    },
    SplitParagraph {
        section: usize,
        paragraph: usize,
        char_offset: usize,
    },
    MergeParagraph {
        section: usize,
        paragraph: usize,
    },
    MoveParagraph {
        section: usize,
        from: usize,
        to: usize,
    },
    IndentParagraph {
        section: usize,
        paragraph: usize,
        delta_hu: i32,
    },
    OutdentParagraph {
        section: usize,
        paragraph: usize,
        delta_hu: i32,
    },
    SetParagraphAlignment {
        section: usize,
        paragraph: usize,
        alignment: Alignment,
    },
    ToggleList {
        section: usize,
        paragraph: usize,
        kind: HeadingKind,
        #[serde(default)]
        heading_id: u16,
        #[serde(default)]
        level: u8,
    },
    InsertControlCode {
        section: usize,
        paragraph: usize,
        char_offset: usize,
        kind: ControlCodeKind,
    },
    SplitSection {
        section: usize,
        paragraph: usize,
    },
    MergeSection {
        section: usize,
    },
    ApplyCharFormat {
        section: usize,
        paragraph: usize,
        start_char: usize,
        end_char: usize,
        mods: CharFormatMods,
    },
    ApplyParaFormat {
        section: usize,
        paragraph: usize,
        mods: ParaFormatMods,
    },
    ApplyStyle {
        section: usize,
        paragraph: usize,
        style_id: u16,
    },
    CreateStyle {
        name: String,
        english_name: String,
        para_shape_id: u16,
        char_shape_id: u16,
    },
    InsertTableColumn {
        section: usize,
        paragraph: usize,
        table_index: usize,
        at_col: usize,
    },
    DeleteTableColumn {
        section: usize,
        paragraph: usize,
        table_index: usize,
        col: usize,
    },
    MergeTableCells {
        section: usize,
        paragraph: usize,
        table_index: usize,
        r1: usize,
        c1: usize,
        r2: usize,
        c2: usize,
    },
    SplitTableCell {
        section: usize,
        paragraph: usize,
        table_index: usize,
        row: usize,
        col: usize,
        split_rows: u16,
        split_cols: u16,
    },
    SetTableColumnWidths {
        section: usize,
        paragraph: usize,
        table_index: usize,
        widths_hu: Vec<i32>,
    },
    SetTableCellStyle {
        section: usize,
        paragraph: usize,
        table_index: usize,
        row: usize,
        col: usize,
        vertical_align: Option<VerticalAlign>,
        is_header: Option<bool>,
        margin_mm: Option<f64>,
    },
    SetTableCellBorder {
        section: usize,
        paragraph: usize,
        table_index: usize,
        row: usize,
        col: usize,
        border_kind: BorderLineStyle,
        width_mm: f64,
        color: ColorRef,
    },
    SetTableCellShading {
        section: usize,
        paragraph: usize,
        table_index: usize,
        row: usize,
        col: usize,
        background_color: Option<ColorRef>,
    },
    SetTableCellFormula {
        section: usize,
        paragraph: usize,
        table_index: usize,
        row: usize,
        col: usize,
        formula: Option<String>,
    },
    SetTableProperties {
        section: usize,
        paragraph: usize,
        table_index: usize,
        repeat_header: Option<bool>,
        page_break: Option<TablePageBreak>,
        cell_spacing_hu: Option<i32>,
        treat_as_char: Option<bool>,
    },
    SplitTable {
        section: usize,
        paragraph: usize,
        table_index: usize,
        at_row: usize,
    },
    MergeTableWithNext {
        section: usize,
        paragraph: usize,
        table_index: usize,
    },
    ImportCsvToTable {
        section: usize,
        paragraph_index: usize,
        csv: String,
        has_header: bool,
    },
    InsertPicture {
        section: usize,
        paragraph: usize,
        bytes: Vec<u8>,
        ext: String,
        width_mm: f64,
        height_mm: f64,
        #[serde(default)]
        wrap_mode: TextWrapMode,
        #[serde(default)]
        alt_text: String,
    },
    UpdatePicture {
        section: usize,
        paragraph: usize,
        control_index: usize,
        width_mm: Option<f64>,
        height_mm: Option<f64>,
        wrap_mode: Option<TextWrapMode>,
        alt_text: Option<String>,
    },
    DeletePicture {
        section: usize,
        paragraph: usize,
        control_index: usize,
    },
    InsertShape {
        section: usize,
        paragraph: usize,
        kind: ShapeKind,
        width_mm: f64,
        height_mm: f64,
        stroke_color: ColorRef,
        fill_color: Option<ColorRef>,
        text: Option<String>,
    },
    UpdateShape {
        section: usize,
        paragraph: usize,
        control_index: usize,
        width_mm: Option<f64>,
        height_mm: Option<f64>,
        stroke_color: Option<ColorRef>,
        fill_color: Option<Option<ColorRef>>,
    },
    DeleteShape {
        section: usize,
        paragraph: usize,
        control_index: usize,
    },
    InsertTextBox {
        section: usize,
        paragraph: usize,
        width_mm: f64,
        height_mm: f64,
        border_fill_id: u16,
        text: String,
    },
    UpdateTextBox {
        section: usize,
        paragraph: usize,
        control_index: usize,
        width_mm: Option<f64>,
        height_mm: Option<f64>,
        text: Option<String>,
    },
    DeleteTextBox {
        section: usize,
        paragraph: usize,
        control_index: usize,
    },
    UpdateEquation {
        section: usize,
        paragraph: usize,
        control_index: usize,
        script: String,
        base_size_pt: Option<f64>,
        color: Option<ColorRef>,
    },
    DeleteEquation {
        section: usize,
        paragraph: usize,
        control_index: usize,
    },
    InsertChart {
        section: usize,
        paragraph: usize,
        title: String,
        kind: ChartKind,
        categories: Vec<String>,
        series: Vec<ChartSeries>,
        width_mm: f64,
        height_mm: f64,
    },
    UpdateChart {
        section: usize,
        paragraph: usize,
        control_index: usize,
        title: Option<String>,
        categories: Option<Vec<String>>,
        series: Option<Vec<ChartSeries>>,
    },
    DeleteChart {
        section: usize,
        paragraph: usize,
        control_index: usize,
    },
    InsertFootnote {
        section: usize,
        paragraph: usize,
        #[serde(default)]
        char_offset: Option<usize>,
        text: String,
    },
    InsertEndnote {
        section: usize,
        paragraph: usize,
        #[serde(default)]
        char_offset: Option<usize>,
        text: String,
    },
    UpdateNote {
        section: usize,
        paragraph: usize,
        control_index: usize,
        text: String,
    },
    DeleteNote {
        section: usize,
        paragraph: usize,
        control_index: usize,
    },
    SetHeader {
        section: usize,
        target: ApplyPageTarget,
        text: String,
    },
    DeleteHeader {
        section: usize,
        index: usize,
    },
    SetFooter {
        section: usize,
        target: ApplyPageTarget,
        text: String,
    },
    DeleteFooter {
        section: usize,
        index: usize,
    },
    SetPageSetup {
        section: usize,
        width_mm: Option<f64>,
        height_mm: Option<f64>,
        landscape: Option<bool>,
        margin_left_mm: Option<f64>,
        margin_right_mm: Option<f64>,
        margin_top_mm: Option<f64>,
        margin_bottom_mm: Option<f64>,
        columns: Option<u16>,
    },
    InsertField {
        section: usize,
        paragraph: usize,
        kind: FieldKind,
        name: String,
        command: String,
        instruction: String,
        text: String,
    },
    DeleteField {
        name: String,
    },
    FillFields {
        values: BTreeMap<String, String>,
    },
    InsertHyperlink {
        section: usize,
        paragraph: usize,
        url: String,
        display_text: String,
    },
    UpdateHyperlink {
        section: usize,
        paragraph: usize,
        control_index: usize,
        url: String,
        display_text: Option<String>,
    },
    DeleteHyperlink {
        section: usize,
        paragraph: usize,
        control_index: usize,
    },
    InsertBookmark {
        section: usize,
        paragraph: usize,
        name: String,
    },
    DeleteBookmark {
        name: String,
    },
    InsertMemo {
        section: usize,
        paragraph: usize,
        author: String,
        text: String,
    },
    UpdateMemo {
        section: usize,
        paragraph: usize,
        control_index: usize,
        text: String,
    },
    DeleteMemo {
        section: usize,
        paragraph: usize,
        control_index: usize,
    },
    InsertTrackChange {
        section: usize,
        paragraph: usize,
        id: u32,
        op: TrackChangeOp,
        author: String,
        text: String,
    },
    AcceptTrackChange {
        id: Option<u32>,
    },
    RejectTrackChange {
        id: Option<u32>,
    },
}

pub fn intern_char_shape(doc_info: &mut super::model::DocInfo, mut cs: CharShape) -> u16 {
    for existing in &doc_info.char_shapes {
        let mut cmp = cs.clone();
        cmp.id = existing.id;
        if existing == &cmp {
            return existing.id;
        }
    }
    let next_id = doc_info.char_shapes.len() as u16;
    cs.id = next_id;
    doc_info.char_shapes.push(cs);
    next_id
}

pub fn intern_para_shape(doc_info: &mut super::model::DocInfo, mut ps: ParaShape) -> u16 {
    for existing in &doc_info.para_shapes {
        let mut cmp = ps.clone();
        cmp.id = existing.id;
        if existing == &cmp {
            return existing.id;
        }
    }
    let next_id = doc_info.para_shapes.len() as u16;
    ps.id = next_id;
    doc_info.para_shapes.push(ps);
    next_id
}

fn para_mut(doc: &mut Document, sec: usize, para: usize) -> Result<&mut Paragraph> {
    doc.sections
        .get_mut(sec)
        .and_then(|s| s.paragraphs.get_mut(para))
        .ok_or_else(|| HwpEngineError::EditError(format!("paragraph out of range: s{sec} p{para}")))
}

fn table_mut(
    doc: &mut Document,
    sec: usize,
    para: usize,
    table_index: usize,
) -> Result<&mut Table> {
    let p = para_mut(doc, sec, para)?;
    let mut seen = 0usize;
    for run in &mut p.runs {
        if let Some(InlineControl::Table(tbl)) = &mut run.control {
            if seen == table_index {
                return Ok(tbl);
            }
            seen += 1;
        }
    }
    Err(HwpEngineError::EditError(format!(
        "table {table_index} not found in s{sec} p{para}"
    )))
}

pub fn insert_text_into_para(para: &mut Paragraph, char_offset: usize, text: &str) {
    if text.is_empty() {
        return;
    }
    if para.runs.is_empty() {
        para.runs.push(Run::text(0, text));
        return;
    }
    let mut remaining = char_offset;
    for run in &mut para.runs {
        if run.control.is_some() {
            continue;
        }
        let len = run.text.chars().count();
        if remaining <= len {
            let byte_idx = run
                .text
                .char_indices()
                .nth(remaining)
                .map(|(i, _)| i)
                .unwrap_or(run.text.len());
            run.text.insert_str(byte_idx, text);
            return;
        }
        remaining -= len;
    }
    let cs = para.runs.last().map(|r| r.char_shape_id).unwrap_or(0);
    para.runs.push(Run::text(cs, text));
}

pub fn delete_text_from_para(para: &mut Paragraph, char_offset: usize, mut char_len: usize) {
    if char_len == 0 {
        return;
    }
    let mut remaining = char_offset;
    for run in &mut para.runs {
        if run.control.is_some() || char_len == 0 {
            continue;
        }
        let len = run.text.chars().count();
        if remaining >= len {
            remaining -= len;
            continue;
        }
        let take = char_len.min(len - remaining);
        let start_b = run
            .text
            .char_indices()
            .nth(remaining)
            .map(|(i, _)| i)
            .unwrap_or(run.text.len());
        let end_b = run
            .text
            .char_indices()
            .nth(remaining + take)
            .map(|(i, _)| i)
            .unwrap_or(run.text.len());
        run.text.replace_range(start_b..end_b, "");
        char_len -= take;
        remaining = 0;
    }
}

fn nth_control_run_idx(para: &Paragraph, control_index: usize) -> Option<usize> {
    let mut seen = 0usize;
    for (idx, run) in para.runs.iter().enumerate() {
        if run.control.is_some() {
            if seen == control_index {
                return Some(idx);
            }
            seen += 1;
        }
    }
    None
}

fn evaluate_simple_formula(table: &Table, formula: &str) -> Option<String> {
    let trimmed = formula.trim().trim_start_matches('=').trim();
    let upper = trimmed.to_ascii_uppercase();
    let parse_cell_num = |r: usize, c: usize| -> Option<f64> {
        let txt = table
            .cell(r, c)?
            .paragraphs
            .iter()
            .map(Paragraph::plain_text)
            .collect::<Vec<_>>()
            .join("")
            .replace(',', "");
        txt.trim().parse::<f64>().ok()
    };
    let parse_ref = |tok: &str| -> Option<(usize, usize)> {
        let t = tok.trim();
        let split = t.find(|c: char| c.is_ascii_digit())?;
        let col_str = &t[..split];
        let row_str = &t[split..];
        let mut col = 0usize;
        for b in col_str.bytes() {
            if !b.is_ascii_uppercase() {
                return None;
            }
            col = col * 26 + usize::from(b - b'A' + 1);
        }
        let row = row_str.parse::<usize>().ok()?;
        if col == 0 || row == 0 {
            return None;
        }
        Some((row - 1, col - 1))
    };
    for (fn_name, mode) in [("SUM(", 0), ("AVG(", 1), ("AVERAGE(", 1), ("COUNT(", 2)] {
        if let Some(rest) = upper
            .strip_prefix(fn_name)
            .and_then(|s| s.strip_suffix(')'))
        {
            let mut vals = Vec::new();
            for part in rest.split(',') {
                if let Some((a, b)) = part.split_once(':') {
                    if let (Some((r1, c1)), Some((r2, c2))) = (parse_ref(a), parse_ref(b)) {
                        for r in r1.min(r2)..=r1.max(r2) {
                            for c in c1.min(c2)..=c1.max(c2) {
                                if let Some(v) = parse_cell_num(r, c) {
                                    vals.push(v);
                                }
                            }
                        }
                    }
                } else if let Some((r, c)) = parse_ref(part) {
                    if let Some(v) = parse_cell_num(r, c) {
                        vals.push(v);
                    }
                } else if let Ok(v) = part.trim().parse::<f64>() {
                    vals.push(v);
                }
            }
            let val = match mode {
                0 => vals.iter().sum::<f64>(),
                1 => {
                    if vals.is_empty() {
                        0.0
                    } else {
                        vals.iter().sum::<f64>() / vals.len() as f64
                    }
                }
                _ => vals.len() as f64,
            };
            return if (val - val.round()).abs() < 1e-9 {
                Some(format!("{}", val.round() as i64))
            } else {
                Some(format!("{val:.2}"))
            };
        }
    }
    None
}

fn recalculate_tables_in_paras(paras: &mut [Paragraph]) {
    for p in paras {
        for run in &mut p.runs {
            if let Some(InlineControl::Table(tbl)) = &mut run.control {
                let mut updates: Vec<(usize, usize, String)> = Vec::new();
                for (r_idx, row) in tbl.rows.iter().enumerate() {
                    for cell in &row.cells {
                        if let Some(formula) = &cell.formula {
                            if let Some(val) = evaluate_simple_formula(tbl, formula) {
                                updates.push((r_idx, usize::from(cell.col), val));
                            }
                        }
                    }
                }
                for (r, c, val) in updates {
                    if let Some(cell) = tbl.cell_mut(r, c) {
                        cell.paragraphs = vec![Paragraph::from_text(val)];
                    }
                }
                for row in &mut tbl.rows {
                    for cell in &mut row.cells {
                        recalculate_tables_in_paras(&mut cell.paragraphs);
                    }
                }
            }
        }
    }
}

fn replace_fields_in_paras(paras: &mut [Paragraph], name: &str, text: &str) {
    for p in paras {
        for run in &mut p.runs {
            match &mut run.control {
                Some(InlineControl::Field(fld)) if fld.name == name => {
                    fld.text = text.to_string();
                }
                Some(InlineControl::Table(tbl)) => {
                    for row in &mut tbl.rows {
                        for cell in &mut row.cells {
                            replace_fields_in_paras(&mut cell.paragraphs, name, text);
                        }
                    }
                }
                Some(InlineControl::TextBox(tb)) => {
                    replace_fields_in_paras(&mut tb.paragraphs, name, text);
                }
                Some(InlineControl::Footnote(fn_obj)) => {
                    replace_fields_in_paras(&mut fn_obj.paragraphs, name, text);
                }
                _ => {}
            }
        }
    }
}

fn insert_control_at_char_offset(
    p: &mut Paragraph,
    char_offset: Option<usize>,
    ctrl: InlineControl,
) {
    let default_cs = p.runs.first().map(|r| r.char_shape_id).unwrap_or(0);
    let Some(target) = char_offset else {
        p.runs.push(Run::control(default_cs, ctrl));
        return;
    };
    let mut cursor = 0usize;
    for idx in 0..p.runs.len() {
        if target <= cursor {
            let cs = p.runs[idx].char_shape_id;
            p.runs.insert(idx, Run::control(cs, ctrl));
            return;
        }
        let run_chars = if !p.runs[idx].text.is_empty() {
            p.runs[idx].text.chars().count()
        } else if let Some(InlineControl::Field(fld)) = &p.runs[idx].control {
            fld.text.chars().count()
        } else if matches!(
            p.runs[idx].control,
            Some(InlineControl::Tab | InlineControl::LineBreak)
        ) {
            1
        } else {
            0
        };
        if run_chars > 0 && target < cursor + run_chars && !p.runs[idx].text.is_empty() {
            let split_at = target - cursor;
            let cs = p.runs[idx].char_shape_id;
            let text = &p.runs[idx].text;
            let byte_idx = text
                .char_indices()
                .nth(split_at)
                .map(|(b, _)| b)
                .unwrap_or(text.len());
            let right = text[byte_idx..].to_string();
            let left = text[..byte_idx].to_string();
            p.runs[idx].text = left;
            p.runs.insert(idx + 1, Run::control(cs, ctrl));
            if !right.is_empty() {
                p.runs.insert(idx + 2, Run::text(cs, right));
            }
            return;
        }
        cursor = cursor.saturating_add(run_chars);
    }
    p.runs.push(Run::control(default_cs, ctrl));
}

/// Applies a single [`EditCommand`] directly to `doc`.
pub fn execute_edit_command(doc: &mut Document, cmd: EditCommand) -> Result<()> {
    match cmd {
        EditCommand::InsertText {
            section,
            paragraph,
            char_offset,
            text,
        } => {
            let p = para_mut(doc, section, paragraph)?;
            insert_text_into_para(p, char_offset, &text);
        }
        EditCommand::DeleteText {
            section,
            paragraph,
            char_offset,
            char_len,
        } => {
            let p = para_mut(doc, section, paragraph)?;
            delete_text_from_para(p, char_offset, char_len);
        }
        EditCommand::InsertParagraph {
            section,
            index,
            text,
        } => {
            let sec = doc.sections.get_mut(section).ok_or_else(|| {
                HwpEngineError::EditError(format!("section {section} out of range"))
            })?;
            let at = index.min(sec.paragraphs.len());
            sec.paragraphs.insert(at, Paragraph::from_text(text));
        }
        EditCommand::DeleteParagraph { section, index } => {
            let sec = doc.sections.get_mut(section).ok_or_else(|| {
                HwpEngineError::EditError(format!("section {section} out of range"))
            })?;
            if index >= sec.paragraphs.len() {
                return Err(HwpEngineError::EditError(format!(
                    "paragraph {index} out of range"
                )));
            }
            if sec.paragraphs.len() == 1 {
                sec.paragraphs[0] = Paragraph::default();
            } else {
                sec.paragraphs.remove(index);
            }
        }
        EditCommand::SetCharShape {
            section,
            paragraph,
            char_shape_id,
        } => {
            let p = para_mut(doc, section, paragraph)?;
            for run in &mut p.runs {
                run.char_shape_id = char_shape_id;
            }
        }
        EditCommand::SetParaShape {
            section,
            paragraph,
            para_shape_id,
        } => {
            let p = para_mut(doc, section, paragraph)?;
            p.para_shape_id = para_shape_id;
        }
        EditCommand::InsertTable {
            section,
            paragraph_index,
            rows,
            cols,
        } => {
            let sec = doc.sections.get_mut(section).ok_or_else(|| {
                HwpEngineError::EditError(format!("section {section} out of range"))
            })?;
            let cw = sec.page_def.content_width();
            let id = (sec.paragraphs.len() as u32).saturating_add(1);
            let tbl = Table::new_grid(id, rows.max(1), cols.max(1), cw);
            let at = paragraph_index.min(sec.paragraphs.len());
            sec.paragraphs.insert(at, Paragraph::with_table(tbl));
        }
        EditCommand::InsertTableRow {
            section,
            paragraph,
            table_index,
            at_row,
        } => {
            let tbl = table_mut(doc, section, paragraph, table_index)?;
            let pos = at_row.min(tbl.rows.len());
            let col_widths: Vec<HwpUnit> = tbl
                .rows
                .first()
                .map(|r| r.cells.iter().map(|c| c.width).collect())
                .unwrap_or_else(|| {
                    vec![
                        HwpUnit(tbl.width.0 / i32::from(tbl.col_count.max(1)));
                        usize::from(tbl.col_count.max(1))
                    ]
                });
            let cells: Vec<TableCell> = col_widths
                .iter()
                .enumerate()
                .map(|(c, &w)| TableCell::simple(c as u16, pos as u16, w, ""))
                .collect();
            tbl.rows.insert(pos, TableRow { cells });
            for (r_idx, row) in tbl.rows.iter_mut().enumerate() {
                for cell in &mut row.cells {
                    cell.row = r_idx as u16;
                }
            }
            tbl.row_count = tbl.rows.len() as u16;
        }
        EditCommand::DeleteTableRow {
            section,
            paragraph,
            table_index,
            row,
        } => {
            let tbl = table_mut(doc, section, paragraph, table_index)?;
            if tbl.rows.len() <= 1 || row >= tbl.rows.len() {
                return Err(HwpEngineError::EditError(
                    "cannot delete table row".to_string(),
                ));
            }
            tbl.rows.remove(row);
            for (r_idx, r) in tbl.rows.iter_mut().enumerate() {
                for cell in &mut r.cells {
                    cell.row = r_idx as u16;
                }
            }
            tbl.row_count = tbl.rows.len() as u16;
        }
        EditCommand::SetTableCellText {
            section,
            paragraph,
            table_index,
            row,
            col,
            text,
        } => {
            let tbl = table_mut(doc, section, paragraph, table_index)?;
            let cell = tbl.cell_mut(row, col).ok_or_else(|| {
                HwpEngineError::EditError(format!("cell ({row},{col}) not found"))
            })?;
            cell.paragraphs = vec![Paragraph::from_text(text)];
        }
        EditCommand::PutFieldText { name, text } => {
            for sec in &mut doc.sections {
                replace_fields_in_paras(&mut sec.paragraphs, &name, &text);
            }
        }
        EditCommand::InsertEquation {
            section,
            paragraph_index,
            script,
        } => {
            let sec = doc.sections.get_mut(section).ok_or_else(|| {
                HwpEngineError::InvalidIndex(format!("section {section} out of range"))
            })?;
            let at = paragraph_index.min(sec.paragraphs.len());
            sec.paragraphs
                .insert(at, Paragraph::with_equation(EquationObject::new(script)));
        }
        EditCommand::RecalculateTables => {
            for sec in &mut doc.sections {
                recalculate_tables_in_paras(&mut sec.paragraphs);
            }
        }
        EditCommand::ReplaceText {
            section,
            paragraph,
            char_offset,
            char_len,
            replacement,
        } => {
            let p = para_mut(doc, section, paragraph)?;
            delete_text_from_para(p, char_offset, char_len);
            insert_text_into_para(p, char_offset, &replacement);
        }
        EditCommand::ReplaceAll {
            pattern,
            replacement,
            case_sensitive,
        } => {
            if !pattern.is_empty() {
                for sec in &mut doc.sections {
                    for p in &mut sec.paragraphs {
                        for run in &mut p.runs {
                            if run.control.is_some() || run.text.is_empty() {
                                continue;
                            }
                            if case_sensitive {
                                run.text = run.text.replace(&pattern, &replacement);
                            } else {
                                let lower_pat = pattern.to_ascii_lowercase();
                                let lower_src = run.text.to_ascii_lowercase();
                                if lower_src.contains(&lower_pat) {
                                    let mut out = String::new();
                                    let mut cursor = 0usize;
                                    while let Some(pos) = lower_src[cursor..].find(&lower_pat) {
                                        let abs = cursor + pos;
                                        out.push_str(&run.text[cursor..abs]);
                                        out.push_str(&replacement);
                                        cursor = abs + pattern.len();
                                    }
                                    out.push_str(&run.text[cursor..]);
                                    run.text = out;
                                }
                            }
                        }
                    }
                }
            }
        }
        EditCommand::SplitParagraph {
            section,
            paragraph,
            char_offset,
        } => {
            let sec = doc.sections.get_mut(section).ok_or_else(|| {
                HwpEngineError::EditError(format!("section {section} out of range"))
            })?;
            let orig = sec.paragraphs.get_mut(paragraph).ok_or_else(|| {
                HwpEngineError::EditError(format!("paragraph {paragraph} out of range"))
            })?;
            let ps = orig.para_shape_id;
            let style = orig.style_id;
            let mut left_runs: Vec<Run> = Vec::new();
            let mut right_runs: Vec<Run> = Vec::new();
            let mut pos = 0usize;
            for run in orig.runs.drain(..) {
                if !run.text.is_empty() && run.control.is_none() {
                    let chars: Vec<char> = run.text.chars().collect();
                    let len = chars.len();
                    if pos + len <= char_offset {
                        left_runs.push(run);
                    } else if pos >= char_offset {
                        right_runs.push(run);
                    } else {
                        let cut = char_offset - pos;
                        let left_s: String = chars[..cut].iter().collect();
                        let right_s: String = chars[cut..].iter().collect();
                        if !left_s.is_empty() {
                            left_runs.push(Run::text(run.char_shape_id, left_s));
                        }
                        if !right_s.is_empty() {
                            right_runs.push(Run::text(run.char_shape_id, right_s));
                        }
                    }
                    pos = pos.saturating_add(len);
                } else if pos < char_offset {
                    left_runs.push(run);
                } else {
                    right_runs.push(run);
                }
            }
            orig.runs = left_runs;
            let next_p = Paragraph {
                para_shape_id: ps,
                style_id: style,
                runs: right_runs,
                ..Paragraph::default()
            };
            sec.paragraphs.insert(paragraph + 1, next_p);
        }
        EditCommand::MergeParagraph { section, paragraph } => {
            let sec = doc.sections.get_mut(section).ok_or_else(|| {
                HwpEngineError::EditError(format!("section {section} out of range"))
            })?;
            if paragraph + 1 >= sec.paragraphs.len() {
                return Err(HwpEngineError::EditError(
                    "no next paragraph to merge".to_string(),
                ));
            }
            let next_p = sec.paragraphs.remove(paragraph + 1);
            sec.paragraphs[paragraph].runs.extend(next_p.runs);
        }
        EditCommand::MoveParagraph { section, from, to } => {
            let sec = doc.sections.get_mut(section).ok_or_else(|| {
                HwpEngineError::EditError(format!("section {section} out of range"))
            })?;
            if from >= sec.paragraphs.len() {
                return Err(HwpEngineError::EditError("from out of range".to_string()));
            }
            let item = sec.paragraphs.remove(from);
            let dest = to.min(sec.paragraphs.len());
            sec.paragraphs.insert(dest, item);
        }
        EditCommand::IndentParagraph {
            section,
            paragraph,
            delta_hu,
        } => {
            let ps_id = para_mut(doc, section, paragraph)?.para_shape_id;
            let mut ps = doc
                .doc_info
                .para_shapes
                .get(usize::from(ps_id))
                .cloned()
                .unwrap_or_default();
            ps.margin_left = HwpUnit(ps.margin_left.0.saturating_add(delta_hu).max(0));
            let new_id = intern_para_shape(&mut doc.doc_info, ps);
            para_mut(doc, section, paragraph)?.para_shape_id = new_id;
        }
        EditCommand::OutdentParagraph {
            section,
            paragraph,
            delta_hu,
        } => {
            let ps_id = para_mut(doc, section, paragraph)?.para_shape_id;
            let mut ps = doc
                .doc_info
                .para_shapes
                .get(usize::from(ps_id))
                .cloned()
                .unwrap_or_default();
            ps.margin_left = HwpUnit(ps.margin_left.0.saturating_sub(delta_hu).max(0));
            let new_id = intern_para_shape(&mut doc.doc_info, ps);
            para_mut(doc, section, paragraph)?.para_shape_id = new_id;
        }
        EditCommand::SetParagraphAlignment {
            section,
            paragraph,
            alignment,
        } => {
            let ps_id = para_mut(doc, section, paragraph)?.para_shape_id;
            let mut ps = doc
                .doc_info
                .para_shapes
                .get(usize::from(ps_id))
                .cloned()
                .unwrap_or_default();
            ps.alignment = alignment;
            let new_id = intern_para_shape(&mut doc.doc_info, ps);
            para_mut(doc, section, paragraph)?.para_shape_id = new_id;
        }
        EditCommand::ToggleList {
            section,
            paragraph,
            kind,
            heading_id,
            level,
        } => {
            let ps_id = para_mut(doc, section, paragraph)?.para_shape_id;
            let mut ps = doc
                .doc_info
                .para_shapes
                .get(usize::from(ps_id))
                .cloned()
                .unwrap_or_default();
            if ps.heading_kind == kind && kind != HeadingKind::None {
                ps.heading_kind = HeadingKind::None;
                ps.heading_id = 0;
                ps.heading_level = 0;
            } else {
                ps.heading_kind = kind;
                ps.heading_id = if kind == HeadingKind::None {
                    0
                } else {
                    heading_id.max(1)
                };
                ps.heading_level = level;
            }
            let new_id = intern_para_shape(&mut doc.doc_info, ps);
            para_mut(doc, section, paragraph)?.para_shape_id = new_id;
        }
        EditCommand::InsertControlCode {
            section,
            paragraph,
            char_offset: _,
            kind,
        } => {
            let p = para_mut(doc, section, paragraph)?;
            let cs = p.runs.first().map(|r| r.char_shape_id).unwrap_or(0);
            let ctrl = match kind {
                ControlCodeKind::Tab => InlineControl::Tab,
                ControlCodeKind::LineBreak => InlineControl::LineBreak,
                ControlCodeKind::PageBreak => {
                    p.page_break = true;
                    InlineControl::PageBreak
                }
                ControlCodeKind::ColumnBreak => {
                    p.column_break = true;
                    InlineControl::ColumnBreak
                }
            };
            p.runs.push(Run::control(cs, ctrl));
        }
        EditCommand::SplitSection { section, paragraph } => {
            if section >= doc.sections.len() {
                return Err(HwpEngineError::EditError(
                    "section out of range".to_string(),
                ));
            }
            if paragraph >= doc.sections[section].paragraphs.len() {
                return Err(HwpEngineError::EditError(
                    "paragraph out of range".to_string(),
                ));
            }
            let tail = doc.sections[section].paragraphs.split_off(paragraph);
            if doc.sections[section].paragraphs.is_empty() {
                doc.sections[section].paragraphs.push(Paragraph::default());
            }
            let mut new_sec = Section {
                index: section + 1,
                page_def: doc.sections[section].page_def.clone(),
                column_def: doc.sections[section].column_def.clone(),
                column_def_breaks: std::collections::BTreeMap::new(),
                vertical_mode: doc.sections[section].vertical_mode,
                headers: doc.sections[section].headers.clone(),
                footers: doc.sections[section].footers.clone(),
                master_pages: Vec::new(),
                paragraphs: if tail.is_empty() {
                    vec![Paragraph::default()]
                } else {
                    tail
                },
                page_number: doc.sections[section].page_number.clone(),
                page_start_number: doc.sections[section].page_start_number,
                outline_numbering_id: doc.sections[section].outline_numbering_id,
            };
            new_sec.index = section + 1;
            doc.sections.insert(section + 1, new_sec);
            for (idx, s) in doc.sections.iter_mut().enumerate() {
                s.index = idx;
            }
        }
        EditCommand::MergeSection { section } => {
            if section + 1 >= doc.sections.len() {
                return Err(HwpEngineError::EditError(
                    "no next section to merge".to_string(),
                ));
            }
            let next_sec = doc.sections.remove(section + 1);
            doc.sections[section].paragraphs.extend(next_sec.paragraphs);
            for (idx, s) in doc.sections.iter_mut().enumerate() {
                s.index = idx;
            }
        }
        EditCommand::ApplyCharFormat {
            section,
            paragraph,
            start_char: _,
            end_char: _,
            mods,
        } => {
            let cs_id = para_mut(doc, section, paragraph)?
                .runs
                .first()
                .map(|r| r.char_shape_id)
                .unwrap_or(0);
            let mut cs = doc
                .doc_info
                .char_shapes
                .get(usize::from(cs_id))
                .cloned()
                .unwrap_or_default();
            if let Some(b) = mods.bold {
                cs.bold = b;
            }
            if let Some(i) = mods.italic {
                cs.italic = i;
            }
            if let Some(u) = mods.underline {
                cs.underline = u;
            }
            if let Some(s) = mods.strikeout {
                cs.strikeout = s;
            }
            if let Some(s) = mods.superscript {
                cs.superscript = s;
            }
            if let Some(s) = mods.subscript {
                cs.subscript = s;
            }
            if let Some(pt) = mods.font_size_pt {
                cs.base_size = HwpUnit::from_pt(pt);
            }
            if let Some(c) = mods.text_color {
                cs.text_color = c;
            }
            if let Some(sc) = mods.shade_color {
                cs.shade_color = sc;
            }
            if let Some(ref fname) = mods.font_name {
                let fid = doc
                    .doc_info
                    .fonts
                    .iter()
                    .find(|f| f.name == *fname)
                    .map(|f| f.id)
                    .unwrap_or_else(|| {
                        let id = doc.doc_info.fonts.len() as u16;
                        doc.doc_info.fonts.push(FontFace::new(id, fname.clone()));
                        id
                    });
                cs.font_ids = [fid; 7];
            }
            let new_id = intern_char_shape(&mut doc.doc_info, cs);
            let p = para_mut(doc, section, paragraph)?;
            for run in &mut p.runs {
                run.char_shape_id = new_id;
            }
        }
        EditCommand::ApplyParaFormat {
            section,
            paragraph,
            mods,
        } => {
            let ps_id = para_mut(doc, section, paragraph)?.para_shape_id;
            let mut ps = doc
                .doc_info
                .para_shapes
                .get(usize::from(ps_id))
                .cloned()
                .unwrap_or_default();
            if let Some(a) = mods.alignment {
                ps.alignment = a;
            }
            if let Some(v) = mods.margin_left_hu {
                ps.margin_left = HwpUnit(v);
            }
            if let Some(v) = mods.margin_right_hu {
                ps.margin_right = HwpUnit(v);
            }
            if let Some(v) = mods.indent_hu {
                ps.indent = HwpUnit(v);
            }
            if let Some(v) = mods.space_before_hu {
                ps.space_before = HwpUnit(v);
            }
            if let Some(v) = mods.space_after_hu {
                ps.space_after = HwpUnit(v);
            }
            if let Some(v) = mods.line_spacing_value {
                ps.line_spacing_value = v;
            }
            if let Some(k) = mods.heading_kind {
                ps.heading_kind = k;
            }
            if let Some(id) = mods.heading_id {
                ps.heading_id = id;
            }
            if let Some(lvl) = mods.heading_level {
                ps.heading_level = lvl;
            }
            if let Some(v) = mods.keep_with_next {
                ps.keep_with_next = v;
            }
            if let Some(v) = mods.page_break_before {
                ps.page_break_before = v;
            }
            let new_id = intern_para_shape(&mut doc.doc_info, ps);
            para_mut(doc, section, paragraph)?.para_shape_id = new_id;
        }
        EditCommand::ApplyStyle {
            section,
            paragraph,
            style_id,
        } => {
            let st = doc
                .doc_info
                .styles
                .iter()
                .find(|s| s.id == style_id)
                .or_else(|| doc.doc_info.styles.get(usize::from(style_id)))
                .cloned();
            let p = para_mut(doc, section, paragraph)?;
            p.style_id = style_id;
            if let Some(s) = st {
                p.para_shape_id = s.para_shape_id;
                for run in &mut p.runs {
                    run.char_shape_id = s.char_shape_id;
                }
            }
        }
        EditCommand::CreateStyle {
            name,
            english_name,
            para_shape_id,
            char_shape_id,
        } => {
            let id = doc.doc_info.styles.len() as u16;
            doc.doc_info.styles.push(StyleDef {
                id,
                name,
                english_name,
                para_shape_id,
                char_shape_id,
            });
        }
        EditCommand::InsertTableColumn {
            section,
            paragraph,
            table_index,
            at_col,
        } => {
            let tbl = table_mut(doc, section, paragraph, table_index)?;
            let col_w = HwpUnit(tbl.width.0 / (i32::from(tbl.col_count) + 1).max(1));
            for (r_idx, row) in tbl.rows.iter_mut().enumerate() {
                let pos = at_col.min(row.cells.len());
                row.cells
                    .insert(pos, TableCell::simple(pos as u16, r_idx as u16, col_w, ""));
                for (c_idx, cell) in row.cells.iter_mut().enumerate() {
                    cell.col = c_idx as u16;
                }
            }
            tbl.col_count = tbl.col_count.saturating_add(1);
        }
        EditCommand::DeleteTableColumn {
            section,
            paragraph,
            table_index,
            col,
        } => {
            let tbl = table_mut(doc, section, paragraph, table_index)?;
            if tbl.col_count <= 1 {
                return Err(HwpEngineError::EditError(
                    "cannot delete last column".to_string(),
                ));
            }
            for row in &mut tbl.rows {
                if col < row.cells.len() {
                    row.cells.remove(col);
                }
                for (c_idx, cell) in row.cells.iter_mut().enumerate() {
                    cell.col = c_idx as u16;
                }
            }
            tbl.col_count = tbl.col_count.saturating_sub(1);
        }
        EditCommand::MergeTableCells {
            section,
            paragraph,
            table_index,
            r1,
            c1,
            r2,
            c2,
        } => {
            let tbl = table_mut(doc, section, paragraph, table_index)?;
            let (r_min, r_max) = (r1.min(r2), r1.max(r2));
            let (c_min, c_max) = (c1.min(c2), c1.max(c2));
            if let Some(anchor) = tbl.cell_mut(r_min, c_min) {
                anchor.row_span = (r_max - r_min + 1) as u16;
                anchor.col_span = (c_max - c_min + 1) as u16;
            }
            for r in r_min..=r_max {
                if let Some(row) = tbl.rows.get_mut(r) {
                    row.cells.retain(|cell| {
                        let cr = usize::from(cell.row);
                        let cc = usize::from(cell.col);
                        !(cr >= r_min
                            && cr <= r_max
                            && cc >= c_min
                            && cc <= c_max
                            && !(cr == r_min && cc == c_min))
                    });
                }
            }
        }
        EditCommand::SplitTableCell {
            section,
            paragraph,
            table_index,
            row,
            col,
            split_rows,
            split_cols,
        } => {
            let tbl = table_mut(doc, section, paragraph, table_index)?;
            if let Some(cell) = tbl.cell_mut(row, col) {
                cell.row_span = 1;
                cell.col_span = 1;
                if split_cols > 1 {
                    let each_w = HwpUnit((cell.width.0 / i32::from(split_cols)).max(500));
                    cell.width = each_w;
                }
                let _ = split_rows;
            }
        }
        EditCommand::SetTableColumnWidths {
            section,
            paragraph,
            table_index,
            widths_hu,
        } => {
            let tbl = table_mut(doc, section, paragraph, table_index)?;
            for row in &mut tbl.rows {
                for cell in &mut row.cells {
                    if let Some(&w) = widths_hu.get(usize::from(cell.col)) {
                        cell.width = HwpUnit(w.max(200));
                    }
                }
            }
            let sum: i32 = widths_hu.iter().copied().sum();
            if sum > 0 {
                tbl.width = HwpUnit(sum);
            }
        }
        EditCommand::SetTableCellStyle {
            section,
            paragraph,
            table_index,
            row,
            col,
            vertical_align,
            is_header,
            margin_mm,
        } => {
            let tbl = table_mut(doc, section, paragraph, table_index)?;
            if let Some(cell) = tbl.cell_mut(row, col) {
                if let Some(va) = vertical_align {
                    cell.vertical_align = va;
                }
                if let Some(ih) = is_header {
                    cell.is_header = ih;
                }
                if let Some(mm) = margin_mm {
                    cell.margin = Margins::uniform(HwpUnit::from_mm(mm));
                }
            }
        }
        EditCommand::SetTableCellBorder {
            section,
            paragraph,
            table_index,
            row,
            col,
            border_kind,
            width_mm,
            color,
        } => {
            let edge = BorderEdge {
                kind: border_kind,
                width: HwpUnit::from_mm(width_mm),
                color,
            };
            let new_bf_id = (doc.doc_info.border_fills.len() + 1) as u16;
            doc.doc_info.border_fills.push(BorderFill {
                id: new_bf_id,
                left: edge,
                right: edge,
                top: edge,
                bottom: edge,
                background_color: None,
            });
            let tbl = table_mut(doc, section, paragraph, table_index)?;
            if let Some(cell) = tbl.cell_mut(row, col) {
                cell.border_fill_id = new_bf_id;
            }
        }
        EditCommand::SetTableCellShading {
            section,
            paragraph,
            table_index,
            row,
            col,
            background_color,
        } => {
            let new_bf_id = (doc.doc_info.border_fills.len() + 1) as u16;
            let mut bf = BorderFill::default_table(new_bf_id);
            bf.background_color = background_color;
            doc.doc_info.border_fills.push(bf);
            let tbl = table_mut(doc, section, paragraph, table_index)?;
            if let Some(cell) = tbl.cell_mut(row, col) {
                cell.border_fill_id = new_bf_id;
            }
        }
        EditCommand::SetTableCellFormula {
            section,
            paragraph,
            table_index,
            row,
            col,
            formula,
        } => {
            let tbl = table_mut(doc, section, paragraph, table_index)?;
            if let Some(cell) = tbl.cell_mut(row, col) {
                cell.formula = formula;
            }
        }
        EditCommand::SetTableProperties {
            section,
            paragraph,
            table_index,
            repeat_header,
            page_break,
            cell_spacing_hu,
            treat_as_char,
        } => {
            let tbl = table_mut(doc, section, paragraph, table_index)?;
            if let Some(rh) = repeat_header {
                tbl.repeat_header = rh;
            }
            if let Some(pb) = page_break {
                tbl.page_break = pb;
            }
            if let Some(cs) = cell_spacing_hu {
                tbl.cell_spacing = HwpUnit(cs.max(0));
            }
            if let Some(tac) = treat_as_char {
                tbl.treat_as_char = tac;
            }
        }
        EditCommand::SplitTable {
            section,
            paragraph,
            table_index,
            at_row,
        } => {
            let tbl = table_mut(doc, section, paragraph, table_index)?;
            if at_row == 0 || at_row >= tbl.rows.len() {
                return Err(HwpEngineError::EditError("invalid split row".to_string()));
            }
            let tail_rows = tbl.rows.split_off(at_row);
            tbl.row_count = tbl.rows.len() as u16;
            let mut second = tbl.clone();
            second.id = tbl.id.saturating_add(1);
            second.rows = tail_rows;
            for (r_idx, r) in second.rows.iter_mut().enumerate() {
                for cell in &mut r.cells {
                    cell.row = r_idx as u16;
                }
            }
            second.row_count = second.rows.len() as u16;
            let sec = &mut doc.sections[section];
            sec.paragraphs
                .insert(paragraph + 1, Paragraph::with_table(second));
        }
        EditCommand::MergeTableWithNext {
            section,
            paragraph,
            table_index,
        } => {
            let next_rows = doc
                .sections
                .get(section)
                .and_then(|s| s.paragraphs.get(paragraph + 1))
                .and_then(|p| {
                    p.runs.iter().find_map(|r| match &r.control {
                        Some(InlineControl::Table(t)) => Some(t.rows.clone()),
                        _ => None,
                    })
                })
                .ok_or_else(|| HwpEngineError::EditError("next table not found".to_string()))?;
            let tbl = table_mut(doc, section, paragraph, table_index)?;
            tbl.rows.extend(next_rows);
            for (r_idx, r) in tbl.rows.iter_mut().enumerate() {
                for cell in &mut r.cells {
                    cell.row = r_idx as u16;
                }
            }
            tbl.row_count = tbl.rows.len() as u16;
            doc.sections[section].paragraphs.remove(paragraph + 1);
        }
        EditCommand::ImportCsvToTable {
            section,
            paragraph_index,
            csv,
            has_header,
        } => {
            let rows_data: Vec<Vec<String>> = csv
                .lines()
                .filter(|l| !l.trim().is_empty())
                .map(|l| l.split(',').map(|s| s.trim().to_string()).collect())
                .collect();
            let row_count = rows_data.len().max(1) as u16;
            let col_count = rows_data.iter().map(Vec::len).max().unwrap_or(1).max(1) as u16;
            let sec = doc
                .sections
                .get_mut(section)
                .ok_or_else(|| HwpEngineError::EditError("section out of range".to_string()))?;
            let mut tbl = Table::new_grid(1, row_count, col_count, sec.page_def.content_width());
            for (r_idx, vals) in rows_data.iter().enumerate() {
                for (c_idx, val) in vals.iter().enumerate() {
                    if let Some(cell) = tbl.cell_mut(r_idx, c_idx) {
                        cell.is_header = has_header && r_idx == 0;
                        cell.paragraphs = vec![Paragraph::from_text(val.clone())];
                    }
                }
            }
            let at = paragraph_index.min(sec.paragraphs.len());
            sec.paragraphs.insert(at, Paragraph::with_table(tbl));
        }
        EditCommand::InsertPicture {
            section,
            paragraph,
            bytes,
            ext,
            width_mm,
            height_mm,
            wrap_mode,
            alt_text,
        } => {
            let next_id = doc
                .doc_info
                .bin_data
                .iter()
                .map(|b| b.id)
                .max()
                .unwrap_or(0)
                .saturating_add(1);
            doc.doc_info.bin_data.push(BinDataItem {
                id: next_id,
                name: format!("BIN{next_id:04X}.{ext}"),
                ext,
                data: bytes,
            });
            let p = para_mut(doc, section, paragraph)?;
            p.runs.push(Run::control(
                0,
                InlineControl::Picture(PictureObject {
                    bin_item_id: next_id,
                    width: HwpUnit::from_mm(width_mm),
                    height: HwpUnit::from_mm(height_mm),
                    treat_as_char: false,
                    wrap_mode,
                    alt_text,
                }),
            ));
        }
        EditCommand::UpdatePicture {
            section,
            paragraph,
            control_index,
            width_mm,
            height_mm,
            wrap_mode,
            alt_text,
        } => {
            let p = para_mut(doc, section, paragraph)?;
            if let Some(idx) = nth_control_run_idx(p, control_index) {
                if let Some(InlineControl::Picture(pic)) = &mut p.runs[idx].control {
                    if let Some(w) = width_mm {
                        pic.width = HwpUnit::from_mm(w);
                    }
                    if let Some(h) = height_mm {
                        pic.height = HwpUnit::from_mm(h);
                    }
                    if let Some(wm) = wrap_mode {
                        pic.wrap_mode = wm;
                    }
                    if let Some(a) = alt_text {
                        pic.alt_text = a;
                    }
                }
            }
        }
        EditCommand::DeletePicture {
            section,
            paragraph,
            control_index,
        }
        | EditCommand::DeleteShape {
            section,
            paragraph,
            control_index,
        }
        | EditCommand::DeleteTextBox {
            section,
            paragraph,
            control_index,
        }
        | EditCommand::DeleteEquation {
            section,
            paragraph,
            control_index,
        }
        | EditCommand::DeleteChart {
            section,
            paragraph,
            control_index,
        }
        | EditCommand::DeleteNote {
            section,
            paragraph,
            control_index,
        }
        | EditCommand::DeleteHyperlink {
            section,
            paragraph,
            control_index,
        }
        | EditCommand::DeleteMemo {
            section,
            paragraph,
            control_index,
        } => {
            let p = para_mut(doc, section, paragraph)?;
            if let Some(idx) = nth_control_run_idx(p, control_index) {
                p.runs.remove(idx);
            }
        }
        EditCommand::InsertShape {
            section,
            paragraph,
            kind,
            width_mm,
            height_mm,
            stroke_color,
            fill_color,
            text,
        } => {
            let p = para_mut(doc, section, paragraph)?;
            p.runs.push(Run::control(
                0,
                InlineControl::Shape(Box::new(ShapeObject {
                    kind,
                    width: HwpUnit::from_mm(width_mm),
                    height: HwpUnit::from_mm(height_mm),
                    stroke_color,
                    fill_color,
                    paragraphs: text
                        .map(|t| vec![Paragraph::from_text(t)])
                        .unwrap_or_default(),
                    ..ShapeObject::default()
                })),
            ));
        }
        EditCommand::UpdateShape {
            section,
            paragraph,
            control_index,
            width_mm,
            height_mm,
            stroke_color,
            fill_color,
        } => {
            let p = para_mut(doc, section, paragraph)?;
            if let Some(idx) = nth_control_run_idx(p, control_index) {
                if let Some(InlineControl::Shape(sh)) = &mut p.runs[idx].control {
                    if let Some(w) = width_mm {
                        sh.width = HwpUnit::from_mm(w);
                    }
                    if let Some(h) = height_mm {
                        sh.height = HwpUnit::from_mm(h);
                    }
                    if let Some(sc) = stroke_color {
                        sh.stroke_color = sc;
                    }
                    if let Some(fc) = fill_color {
                        sh.fill_color = fc;
                    }
                }
            }
        }
        EditCommand::InsertTextBox {
            section,
            paragraph,
            width_mm,
            height_mm,
            border_fill_id,
            text,
        } => {
            let p = para_mut(doc, section, paragraph)?;
            p.runs.push(Run::control(
                0,
                InlineControl::TextBox(Box::new(TextBoxObject {
                    width: HwpUnit::from_mm(width_mm),
                    height: HwpUnit::from_mm(height_mm),
                    border_fill_id,
                    paragraphs: vec![Paragraph::from_text(text)],
                    ..TextBoxObject::default()
                })),
            ));
        }
        EditCommand::UpdateTextBox {
            section,
            paragraph,
            control_index,
            width_mm,
            height_mm,
            text,
        } => {
            let p = para_mut(doc, section, paragraph)?;
            if let Some(idx) = nth_control_run_idx(p, control_index) {
                if let Some(InlineControl::TextBox(tb)) = &mut p.runs[idx].control {
                    if let Some(w) = width_mm {
                        tb.width = HwpUnit::from_mm(w);
                    }
                    if let Some(h) = height_mm {
                        tb.height = HwpUnit::from_mm(h);
                    }
                    if let Some(t) = text {
                        tb.paragraphs = vec![Paragraph::from_text(t)];
                    }
                }
            }
        }
        EditCommand::UpdateEquation {
            section,
            paragraph,
            control_index,
            script,
            base_size_pt,
            color,
        } => {
            let p = para_mut(doc, section, paragraph)?;
            let idx = nth_control_run_idx(p, control_index).ok_or_else(|| {
                HwpEngineError::InvalidIndex(format!(
                    "equation control {control_index} out of range"
                ))
            })?;
            let Some(InlineControl::Equation(eq)) = &mut p.runs[idx].control else {
                return Err(HwpEngineError::InvalidIndex(format!(
                    "control {control_index} is not an equation"
                )));
            };
            eq.script = script;
            if let Some(pt) = base_size_pt {
                eq.base_size = HwpUnit::from_pt(pt);
            }
            if let Some(c) = color {
                eq.color = c;
            }
        }
        EditCommand::InsertChart {
            section,
            paragraph,
            title,
            kind,
            categories,
            series,
            width_mm,
            height_mm,
        } => {
            let p = para_mut(doc, section, paragraph)?;
            p.runs.push(Run::control(
                0,
                InlineControl::Chart(Box::new(ChartObject {
                    title,
                    kind,
                    categories,
                    series,
                    width: HwpUnit::from_mm(width_mm),
                    height: HwpUnit::from_mm(height_mm),
                })),
            ));
        }
        EditCommand::UpdateChart {
            section,
            paragraph,
            control_index,
            title,
            categories,
            series,
        } => {
            let p = para_mut(doc, section, paragraph)?;
            if let Some(idx) = nth_control_run_idx(p, control_index) {
                if let Some(InlineControl::Chart(ch)) = &mut p.runs[idx].control {
                    if let Some(t) = title {
                        ch.title = t;
                    }
                    if let Some(c) = categories {
                        ch.categories = c;
                    }
                    if let Some(s) = series {
                        ch.series = s;
                    }
                }
            }
        }
        EditCommand::InsertFootnote {
            section,
            paragraph,
            char_offset,
            text,
        } => {
            let p = para_mut(doc, section, paragraph)?;
            insert_control_at_char_offset(
                p,
                char_offset,
                InlineControl::Footnote(Box::new(FootnoteObject {
                    number: 1,
                    is_endnote: false,
                    paragraphs: vec![Paragraph::from_text(text)],
                })),
            );
        }
        EditCommand::InsertEndnote {
            section,
            paragraph,
            char_offset,
            text,
        } => {
            let p = para_mut(doc, section, paragraph)?;
            insert_control_at_char_offset(
                p,
                char_offset,
                InlineControl::Footnote(Box::new(FootnoteObject {
                    number: 1,
                    is_endnote: true,
                    paragraphs: vec![Paragraph::from_text(text)],
                })),
            );
        }
        EditCommand::UpdateNote {
            section,
            paragraph,
            control_index,
            text,
        } => {
            let p = para_mut(doc, section, paragraph)?;
            if let Some(idx) = nth_control_run_idx(p, control_index) {
                if let Some(InlineControl::Footnote(fn_obj)) = &mut p.runs[idx].control {
                    fn_obj.paragraphs = vec![Paragraph::from_text(text)];
                }
            }
        }
        EditCommand::SetHeader {
            section,
            target,
            text,
        } => {
            let sec = doc
                .sections
                .get_mut(section)
                .ok_or_else(|| HwpEngineError::EditError("section out of range".to_string()))?;
            if let Some(h) = sec.headers.iter_mut().find(|h| h.target == target) {
                h.paragraphs = vec![Paragraph::from_text(text)];
            } else {
                sec.headers.push(HeaderFooter {
                    is_footer: false,
                    target,
                    paragraphs: vec![Paragraph::from_text(text)],
                });
            }
        }
        EditCommand::DeleteHeader { section, index } => {
            if let Some(sec) = doc.sections.get_mut(section) {
                if index < sec.headers.len() {
                    sec.headers.remove(index);
                }
            }
        }
        EditCommand::SetFooter {
            section,
            target,
            text,
        } => {
            let sec = doc
                .sections
                .get_mut(section)
                .ok_or_else(|| HwpEngineError::EditError("section out of range".to_string()))?;
            if let Some(f) = sec.footers.iter_mut().find(|f| f.target == target) {
                f.paragraphs = vec![Paragraph::from_text(text)];
            } else {
                sec.footers.push(HeaderFooter {
                    is_footer: true,
                    target,
                    paragraphs: vec![Paragraph::from_text(text)],
                });
            }
        }
        EditCommand::DeleteFooter { section, index } => {
            if let Some(sec) = doc.sections.get_mut(section) {
                if index < sec.footers.len() {
                    sec.footers.remove(index);
                }
            }
        }
        EditCommand::SetPageSetup {
            section,
            width_mm,
            height_mm,
            landscape,
            margin_left_mm,
            margin_right_mm,
            margin_top_mm,
            margin_bottom_mm,
            columns,
        } => {
            let sec = doc
                .sections
                .get_mut(section)
                .ok_or_else(|| HwpEngineError::EditError("section out of range".to_string()))?;
            if let Some(w) = width_mm {
                sec.page_def.width = HwpUnit::from_mm(w);
            }
            if let Some(h) = height_mm {
                sec.page_def.height = HwpUnit::from_mm(h);
            }
            if let Some(l) = landscape {
                sec.page_def.landscape = l;
            }
            if let Some(v) = margin_left_mm {
                sec.page_def.margins.left = HwpUnit::from_mm(v);
            }
            if let Some(v) = margin_right_mm {
                sec.page_def.margins.right = HwpUnit::from_mm(v);
            }
            if let Some(v) = margin_top_mm {
                sec.page_def.margins.top = HwpUnit::from_mm(v);
            }
            if let Some(v) = margin_bottom_mm {
                sec.page_def.margins.bottom = HwpUnit::from_mm(v);
            }
            if let Some(c) = columns {
                sec.column_def.count = c.max(1);
            }
        }
        EditCommand::InsertField {
            section,
            paragraph,
            kind,
            name,
            command,
            instruction,
            text,
        } => {
            let p = para_mut(doc, section, paragraph)?;
            p.runs.push(Run::control(
                0,
                InlineControl::Field(FieldControl {
                    kind,
                    name,
                    command,
                    instruction,
                    text,
                }),
            ));
        }
        EditCommand::DeleteField { name } => {
            for sec in &mut doc.sections {
                for p in &mut sec.paragraphs {
                    p.runs.retain(
                        |r| !matches!(&r.control, Some(InlineControl::Field(f)) if f.name == name),
                    );
                }
            }
        }
        EditCommand::FillFields { values } => {
            for (name, val) in values {
                for sec in &mut doc.sections {
                    replace_fields_in_paras(&mut sec.paragraphs, &name, &val);
                }
            }
        }
        EditCommand::InsertHyperlink {
            section,
            paragraph,
            url,
            display_text,
        } => {
            let p = para_mut(doc, section, paragraph)?;
            p.runs.push(Run::control(
                0,
                InlineControl::Field(FieldControl {
                    kind: FieldKind::Hyperlink,
                    name: url.clone(),
                    command: url,
                    instruction: String::new(),
                    text: display_text,
                }),
            ));
        }
        EditCommand::UpdateHyperlink {
            section,
            paragraph,
            control_index,
            url,
            display_text,
        } => {
            let p = para_mut(doc, section, paragraph)?;
            if let Some(idx) = nth_control_run_idx(p, control_index) {
                if let Some(InlineControl::Field(f)) = &mut p.runs[idx].control {
                    f.name = url.clone();
                    f.command = url;
                    if let Some(dt) = display_text {
                        f.text = dt;
                    }
                }
            }
        }
        EditCommand::InsertBookmark {
            section,
            paragraph,
            name,
        } => {
            let p = para_mut(doc, section, paragraph)?;
            p.runs.push(Run::control(
                0,
                InlineControl::Field(FieldControl {
                    kind: FieldKind::Bookmark,
                    name: name.clone(),
                    command: name,
                    instruction: String::new(),
                    text: String::new(),
                }),
            ));
        }
        EditCommand::DeleteBookmark { name } => {
            for sec in &mut doc.sections {
                for p in &mut sec.paragraphs {
                    p.runs.retain(|r| {
                        !matches!(
                            &r.control,
                            Some(InlineControl::Field(f))
                                if f.kind == FieldKind::Bookmark && f.name == name
                        )
                    });
                }
            }
        }
        EditCommand::InsertMemo {
            section,
            paragraph,
            author,
            text,
        } => {
            let p = para_mut(doc, section, paragraph)?;
            p.runs.push(Run::control(
                0,
                InlineControl::Field(FieldControl {
                    kind: FieldKind::Unknown("MEMO".to_string()),
                    name: author,
                    command: String::new(),
                    instruction: String::new(),
                    text,
                }),
            ));
        }
        EditCommand::UpdateMemo {
            section,
            paragraph,
            control_index,
            text,
        } => {
            let p = para_mut(doc, section, paragraph)?;
            if let Some(idx) = nth_control_run_idx(p, control_index) {
                if let Some(InlineControl::Field(f)) = &mut p.runs[idx].control {
                    f.text = text;
                }
            }
        }
        EditCommand::InsertTrackChange {
            section,
            paragraph,
            id,
            op,
            author,
            text,
        } => {
            let p = para_mut(doc, section, paragraph)?;
            let kind_str = match op {
                TrackChangeOp::Insert => "TRACK_INSERT",
                TrackChangeOp::Delete => "TRACK_DELETE",
            };
            p.runs.push(Run::control(
                0,
                InlineControl::Field(FieldControl {
                    kind: FieldKind::Unknown(kind_str.to_string()),
                    name: format!("tc:{id}"),
                    command: author,
                    instruction: String::new(),
                    text,
                }),
            ));
        }
        EditCommand::AcceptTrackChange { id } | EditCommand::RejectTrackChange { id } => {
            for sec in &mut doc.sections {
                for p in &mut sec.paragraphs {
                    p.runs.retain(|r| match &r.control {
                        Some(InlineControl::Field(f))
                            if matches!(&f.kind, FieldKind::Unknown(k) if k.starts_with("TRACK_")) =>
                        {
                            if let Some(want) = id {
                                f.name != format!("tc:{want}")
                            } else {
                                false
                            }
                        }
                        _ => true,
                    });
                }
            }
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn text_paragraph_table_and_track_change_commands_mutate_deterministically() {
        let mut doc = Document::new_blank();

        execute_edit_command(
            &mut doc,
            EditCommand::InsertText {
                section: 0,
                paragraph: 0,
                char_offset: 0,
                text: "안녕 세상".to_string(),
            },
        )
        .expect("insert text");
        assert_eq!(doc.sections[0].paragraphs[0].plain_text(), "안녕 세상");

        execute_edit_command(
            &mut doc,
            EditCommand::DeleteText {
                section: 0,
                paragraph: 0,
                char_offset: 2,
                char_len: 3,
            },
        )
        .expect("delete text");
        assert_eq!(doc.sections[0].paragraphs[0].plain_text(), "안녕");

        execute_edit_command(
            &mut doc,
            EditCommand::InsertParagraph {
                section: 0,
                index: 1,
                text: "둘째 문단".to_string(),
            },
        )
        .expect("insert paragraph");
        assert_eq!(doc.sections[0].paragraphs.len(), 2);
        assert_eq!(doc.sections[0].paragraphs[1].plain_text(), "둘째 문단");

        execute_edit_command(
            &mut doc,
            EditCommand::InsertTable {
                section: 0,
                paragraph_index: 1,
                rows: 2,
                cols: 2,
            },
        )
        .expect("insert 2x2 table");
        assert_eq!(doc.sections[0].paragraphs.len(), 3);
        execute_edit_command(
            &mut doc,
            EditCommand::SetTableCellText {
                section: 0,
                paragraph: 1,
                table_index: 0,
                row: 0,
                col: 1,
                text: "셀B1".to_string(),
            },
        )
        .expect("set table cell text");
        execute_edit_command(
            &mut doc,
            EditCommand::InsertTableRow {
                section: 0,
                paragraph: 1,
                table_index: 0,
                at_row: 2,
            },
        )
        .expect("insert table row");
        execute_edit_command(
            &mut doc,
            EditCommand::DeleteTableRow {
                section: 0,
                paragraph: 1,
                table_index: 0,
                row: 2,
            },
        )
        .expect("delete table row");

        execute_edit_command(
            &mut doc,
            EditCommand::InsertTrackChange {
                section: 0,
                paragraph: 0,
                id: 7,
                op: TrackChangeOp::Insert,
                author: "QA".to_string(),
                text: "제안".to_string(),
            },
        )
        .expect("insert track change");
        execute_edit_command(&mut doc, EditCommand::AcceptTrackChange { id: Some(7) })
            .expect("accept track change");

        execute_edit_command(
            &mut doc,
            EditCommand::DeleteParagraph {
                section: 0,
                index: 1,
            },
        )
        .expect("delete table paragraph");
        assert_eq!(doc.sections[0].paragraphs.len(), 2);
    }

    #[test]
    fn commands_fail_closed_on_out_of_range_indices_and_intern_shapes_dedup() {
        let mut doc = Document::new_blank();
        let err = execute_edit_command(
            &mut doc,
            EditCommand::InsertText {
                section: 99,
                paragraph: 0,
                char_offset: 0,
                text: "x".to_string(),
            },
        )
        .expect_err("out-of-range section must fail");
        assert!(matches!(err, HwpEngineError::EditError(_)));

        let err = execute_edit_command(
            &mut doc,
            EditCommand::SetTableCellText {
                section: 0,
                paragraph: 0,
                table_index: 0,
                row: 0,
                col: 0,
                text: "x".to_string(),
            },
        )
        .expect_err("missing table must fail");
        assert!(matches!(err, HwpEngineError::EditError(_)));

        let cs = doc.doc_info.char_shapes[0].clone();
        let id1 = intern_char_shape(&mut doc.doc_info, cs.clone());
        let id2 = intern_char_shape(&mut doc.doc_info, cs);
        assert_eq!(id1, id2);

        let ps = doc.doc_info.para_shapes[0].clone();
        let pid1 = intern_para_shape(&mut doc.doc_info, ps.clone());
        let pid2 = intern_para_shape(&mut doc.doc_info, ps);
        assert_eq!(pid1, pid2);
    }
}
