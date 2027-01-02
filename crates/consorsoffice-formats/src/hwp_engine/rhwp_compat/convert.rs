//! Bidirectional lossless conversion between `rhwp 0.9.3` IR (`rhwp::model::Document`) and
//! ConsorsOffice's `hwp_engine` document model.
#![expect(
    clippy::field_reassign_with_default,
    reason = "rhwp IR structs have 20-40 fields and are built incrementally from Default::default()"
)]

use rhwp::model as rm;

use super::error::{HwpEngineError, Result};
use super::model::{
    Alignment, ApplyPageTarget, BinDataItem, BorderEdge, BorderFill, BorderLineStyle,
    BreakLatinWord, BreakNonLatinWord, BulletDef, CharShape, ChartKind, ChartObject, ChartSeries,
    ColumnDef, DocInfo, Document, DocumentFormat, DocumentSummary, DocumentVersion, EquationObject,
    FieldControl, FieldKind, FontFace, FootnoteObject, HeaderFooter, HeadingKind, InlineControl,
    LineSpacingKind, NumberingDef, OutlineType, PageDef, PageNumberConfig, ParaShape,
    ParaVerticalAlign, Paragraph, PictureObject, Run, Section, ShadowType, ShapeKind, ShapeObject,
    StyleDef, SymMark, TabAlign, TabDef, TabStop, Table, TableCell, TablePageBreak, TableRow,
    TextBoxObject, TextWrapMode, UnderlineKind, VerticalAlign, VerticalTextMode,
};
use super::units::{ColorRef, HwpUnit, Margins};

fn border_line_from_rhwp(lt: rm::style::BorderLineType) -> BorderLineStyle {
    use rm::style::BorderLineType as R;
    match lt {
        R::None => BorderLineStyle::None,
        R::Solid => BorderLineStyle::Solid,
        R::Dash => BorderLineStyle::Dash,
        R::Dot => BorderLineStyle::Dot,
        R::DashDot => BorderLineStyle::DashDot,
        R::DashDotDot => BorderLineStyle::DashDotDot,
        R::LongDash => BorderLineStyle::LongDash,
        R::Circle => BorderLineStyle::CircleDot,
        R::Double => BorderLineStyle::DoubleSlim,
        R::ThinThickDouble => BorderLineStyle::SlimThick,
        R::ThickThinDouble => BorderLineStyle::ThickSlim,
        R::ThinThickThinTriple => BorderLineStyle::SlimThickSlim,
        R::Wave => BorderLineStyle::Wave,
        R::DoubleWave => BorderLineStyle::DoubleWave,
        R::Thick3D => BorderLineStyle::Thick3D,
        R::Thick3DReverse => BorderLineStyle::Thick3DReverse,
        R::Thin3D => BorderLineStyle::Slim3D,
        R::Thin3DReverse => BorderLineStyle::Slim3DReverse,
    }
}

fn border_line_to_rhwp(lt: BorderLineStyle) -> rm::style::BorderLineType {
    use rm::style::BorderLineType as R;
    match lt {
        BorderLineStyle::None => R::None,
        BorderLineStyle::Solid => R::Solid,
        BorderLineStyle::Dash => R::Dash,
        BorderLineStyle::Dot => R::Dot,
        BorderLineStyle::DashDot => R::DashDot,
        BorderLineStyle::DashDotDot => R::DashDotDot,
        BorderLineStyle::LongDash => R::LongDash,
        BorderLineStyle::CircleDot => R::Circle,
        BorderLineStyle::DoubleSlim => R::Double,
        BorderLineStyle::SlimThick => R::ThinThickDouble,
        BorderLineStyle::ThickSlim => R::ThickThinDouble,
        BorderLineStyle::SlimThickSlim => R::ThinThickThinTriple,
        BorderLineStyle::Wave => R::Wave,
        BorderLineStyle::DoubleWave => R::DoubleWave,
        BorderLineStyle::Thick3D => R::Thick3D,
        BorderLineStyle::Thick3DReverse => R::Thick3DReverse,
        BorderLineStyle::Slim3D => R::Thin3D,
        BorderLineStyle::Slim3DReverse => R::Thin3DReverse,
    }
}

/// Standard HWP 5.0 border width lookup table (mm) indexed by the 0..=15 width code.
const BORDER_WIDTH_MM: [f64; 16] = [
    0.1, 0.12, 0.15, 0.2, 0.25, 0.3, 0.4, 0.5, 0.6, 0.7, 1.0, 1.5, 2.0, 3.0, 4.0, 5.0,
];

fn border_width_from_code(code: u8) -> HwpUnit {
    let mm = BORDER_WIDTH_MM
        .get(usize::from(code))
        .copied()
        .unwrap_or(0.12);
    HwpUnit::from_mm(mm)
}

fn border_width_to_code(width: HwpUnit) -> u8 {
    let mm = width.to_mm().max(0.0);
    let mut best = 1u8;
    let mut best_diff = f64::INFINITY;
    for (idx, &cand) in BORDER_WIDTH_MM.iter().enumerate() {
        let diff = (cand - mm).abs();
        if diff < best_diff {
            best_diff = diff;
            best = idx as u8;
        }
    }
    best
}

fn wrap_from_rhwp(w: rm::shape::TextWrap) -> TextWrapMode {
    match w {
        rm::shape::TextWrap::Square => TextWrapMode::Square,
        rm::shape::TextWrap::Tight => TextWrapMode::Tight,
        rm::shape::TextWrap::Through => TextWrapMode::Through,
        rm::shape::TextWrap::TopAndBottom => TextWrapMode::TopAndBottom,
        rm::shape::TextWrap::BehindText => TextWrapMode::BehindText,
        rm::shape::TextWrap::InFrontOfText => TextWrapMode::InFrontOfText,
    }
}

fn wrap_to_rhwp(w: TextWrapMode) -> rm::shape::TextWrap {
    match w {
        TextWrapMode::Square => rm::shape::TextWrap::Square,
        TextWrapMode::Tight => rm::shape::TextWrap::Tight,
        TextWrapMode::Through => rm::shape::TextWrap::Through,
        TextWrapMode::TopAndBottom => rm::shape::TextWrap::TopAndBottom,
        TextWrapMode::BehindText => rm::shape::TextWrap::BehindText,
        TextWrapMode::InFrontOfText => rm::shape::TextWrap::InFrontOfText,
    }
}

fn apply_from_rhwp(a: rm::header_footer::HeaderFooterApply) -> ApplyPageTarget {
    match a {
        rm::header_footer::HeaderFooterApply::Both => ApplyPageTarget::Both,
        rm::header_footer::HeaderFooterApply::Even => ApplyPageTarget::Even,
        rm::header_footer::HeaderFooterApply::Odd => ApplyPageTarget::Odd,
    }
}

fn apply_to_rhwp(a: ApplyPageTarget) -> rm::header_footer::HeaderFooterApply {
    match a {
        ApplyPageTarget::Both => rm::header_footer::HeaderFooterApply::Both,
        ApplyPageTarget::Even => rm::header_footer::HeaderFooterApply::Even,
        ApplyPageTarget::Odd => rm::header_footer::HeaderFooterApply::Odd,
    }
}

fn outline_from_u8(v: u8) -> OutlineType {
    match v {
        1 => OutlineType::Solid,
        2 => OutlineType::Dot,
        3 => OutlineType::Thick,
        4 => OutlineType::Dash,
        5 => OutlineType::DashDot,
        6 => OutlineType::DashDotDot,
        _ => OutlineType::None,
    }
}

fn shadow_from_u8(v: u8) -> ShadowType {
    match v {
        1 => ShadowType::Discontinuous,
        2 => ShadowType::Continuous,
        _ => ShadowType::None,
    }
}

fn sym_mark_from_u8(v: u8) -> SymMark {
    match v {
        1 => SymMark::DotAbove,
        2 => SymMark::RingAbove,
        3 => SymMark::Caron,
        4 => SymMark::Tilde,
        5 => SymMark::DotAbove2,
        6 => SymMark::Colon,
        7 => SymMark::DotMiddle,
        8 => SymMark::Comma,
        9 => SymMark::SesameFilled,
        10 => SymMark::SesameOpen,
        _ => SymMark::None,
    }
}

fn border_style_from_u8(v: u8) -> BorderLineStyle {
    match v {
        1 => BorderLineStyle::Solid,
        2 => BorderLineStyle::Dash,
        3 => BorderLineStyle::Dot,
        4 => BorderLineStyle::DashDot,
        5 => BorderLineStyle::DashDotDot,
        6 => BorderLineStyle::LongDash,
        7 => BorderLineStyle::CircleDot,
        8 => BorderLineStyle::DoubleSlim,
        9 => BorderLineStyle::SlimThick,
        10 => BorderLineStyle::ThickSlim,
        11 => BorderLineStyle::SlimThickSlim,
        12 => BorderLineStyle::Wave,
        13 => BorderLineStyle::DoubleWave,
        14 => BorderLineStyle::Thick3D,
        15 => BorderLineStyle::Thick3DReverse,
        16 => BorderLineStyle::Slim3D,
        17 => BorderLineStyle::Slim3DReverse,
        _ => BorderLineStyle::None,
    }
}

const fn field_fourcc(s: &[u8; 4]) -> u32 {
    ((s[0] as u32) << 24) | ((s[1] as u32) << 16) | ((s[2] as u32) << 8) | (s[3] as u32)
}

fn field_ctrl_id_for(ft: rm::control::FieldType) -> u32 {
    match ft {
        rm::control::FieldType::ClickHere => field_fourcc(b"%clk"),
        rm::control::FieldType::Hyperlink => field_fourcc(b"%hlk"),
        rm::control::FieldType::Bookmark => field_fourcc(b"%bmk"),
        rm::control::FieldType::Date => field_fourcc(b"%dte"),
        rm::control::FieldType::DocDate => field_fourcc(b"%ddt"),
        rm::control::FieldType::Path => field_fourcc(b"%pat"),
        rm::control::FieldType::Formula => field_fourcc(b"%fmu"),
        rm::control::FieldType::Memo => field_fourcc(b"%%me"),
        _ => field_fourcc(b"%unk"),
    }
}

fn collect_referenced_bin_ids_in_para(
    para: &Paragraph,
    out: &mut std::collections::BTreeSet<u16>,
    depth: usize,
) {
    if depth > 16 {
        return;
    }
    for run in &para.runs {
        if let Some(ctrl) = &run.control {
            match ctrl {
                InlineControl::Picture(pic) if pic.bin_item_id > 0 => {
                    out.insert(pic.bin_item_id);
                }
                InlineControl::Emf(emf) if emf.bin_item_id > 0 => {
                    out.insert(emf.bin_item_id);
                }
                InlineControl::Table(tbl) => {
                    for row in &tbl.rows {
                        for cell in &row.cells {
                            for p in &cell.paragraphs {
                                collect_referenced_bin_ids_in_para(p, out, depth + 1);
                            }
                        }
                    }
                }
                InlineControl::TextBox(tb) => {
                    for p in &tb.paragraphs {
                        collect_referenced_bin_ids_in_para(p, out, depth + 1);
                    }
                }
                InlineControl::Shape(sh) => {
                    for p in &sh.paragraphs {
                        collect_referenced_bin_ids_in_para(p, out, depth + 1);
                    }
                }
                InlineControl::Footnote(fn_obj) => {
                    for p in &fn_obj.paragraphs {
                        collect_referenced_bin_ids_in_para(p, out, depth + 1);
                    }
                }
                _ => {}
            }
        }
    }
}

fn convert_field_from_rhwp(fld: &rm::control::Field, span_text: Option<&str>) -> FieldControl {
    if let Some(rest) = fld.command.strip_prefix("__CO_PAGENUMJ__|") {
        if let Ok((enc_name, instr, txt)) = serde_json::from_str::<(String, String, String)>(rest) {
            let name = if !enc_name.is_empty() {
                enc_name
            } else {
                fld.ctrl_data_name.clone().unwrap_or_default()
            };
            let text = if !txt.is_empty() {
                txt
            } else {
                span_text.unwrap_or("").to_string()
            };
            return FieldControl {
                kind: FieldKind::PageNum,
                name,
                command: String::new(),
                instruction: if instr.is_empty() {
                    "PAGE".to_string()
                } else {
                    instr
                },
                text,
            };
        }
    }
    if let Some(rest) = fld.command.strip_prefix("__CO_PAGENUM__|") {
        let (instr, txt) = rest.split_once('|').unwrap_or((rest, ""));
        return FieldControl {
            kind: FieldKind::PageNum,
            name: fld.ctrl_data_name.clone().unwrap_or_default(),
            command: String::new(),
            instruction: instr.to_string(),
            text: if !txt.is_empty() {
                txt.to_string()
            } else {
                span_text.unwrap_or("").to_string()
            },
        };
    }
    if fld
        .raw_type
        .as_deref()
        .is_some_and(|r| r.eq_ignore_ascii_case("PAGE_NUM"))
    {
        let (instr, txt) = fld
            .command
            .split_once('|')
            .unwrap_or((fld.command.as_str(), ""));
        return FieldControl {
            kind: FieldKind::PageNum,
            name: fld.ctrl_data_name.clone().unwrap_or_default(),
            command: String::new(),
            instruction: if instr.is_empty() {
                "PAGE".to_string()
            } else {
                instr.to_string()
            },
            text: if !txt.is_empty() {
                txt.to_string()
            } else {
                span_text.unwrap_or("").to_string()
            },
        };
    }
    let mut kind = match fld.field_type {
        rm::control::FieldType::ClickHere => FieldKind::ClickHere,
        rm::control::FieldType::Hyperlink => FieldKind::Hyperlink,
        rm::control::FieldType::Bookmark => FieldKind::Bookmark,
        rm::control::FieldType::Formula => FieldKind::Formula,
        rm::control::FieldType::Date | rm::control::FieldType::DocDate => FieldKind::Date,
        rm::control::FieldType::Memo => FieldKind::Unknown("MEMO".to_string()),
        rm::control::FieldType::Path => FieldKind::Unknown("FILENAME".to_string()),
        _ => FieldKind::Unknown(fld.raw_type.clone().unwrap_or_default()),
    };
    if let Some(rest) = fld.command.strip_prefix("__CO_FLDJ__|") {
        if let Ok((enc_name, command, instruction, enc_text, enc_raw)) =
            serde_json::from_str::<(String, String, String, String, String)>(rest)
        {
            if !enc_raw.is_empty() && matches!(kind, FieldKind::Unknown(ref s) if s.is_empty()) {
                kind = FieldKind::Unknown(enc_raw);
            }
            let name = if !enc_name.is_empty() {
                enc_name
            } else {
                fld.ctrl_data_name.clone().unwrap_or_default()
            };
            let text = if !enc_text.is_empty() {
                enc_text
            } else {
                span_text.unwrap_or("").to_string()
            };
            return FieldControl {
                kind,
                name,
                command,
                instruction,
                text,
            };
        }
        if let Ok((enc_name, command, instruction, enc_text)) =
            serde_json::from_str::<(String, String, String, String)>(rest)
        {
            let name = if !enc_name.is_empty() {
                enc_name
            } else {
                fld.ctrl_data_name.clone().unwrap_or_default()
            };
            let text = if !enc_text.is_empty() {
                enc_text
            } else {
                span_text.unwrap_or("").to_string()
            };
            return FieldControl {
                kind,
                name,
                command,
                instruction,
                text,
            };
        }
    }
    if let Some(rest) = fld.command.strip_prefix("__CO_FLD2__|") {
        let mut parts = rest.splitn(4, '\u{001F}');
        let enc_name = parts.next().unwrap_or("");
        let command = parts.next().unwrap_or("").to_string();
        let instruction = parts.next().unwrap_or("").to_string();
        let enc_text = parts.next().unwrap_or("");
        let name = if !enc_name.is_empty() {
            enc_name.to_string()
        } else {
            fld.ctrl_data_name.clone().unwrap_or_default()
        };
        let text = if !enc_text.is_empty() {
            enc_text.to_string()
        } else {
            span_text.unwrap_or("").to_string()
        };
        return FieldControl {
            kind,
            name,
            command,
            instruction,
            text,
        };
    }
    let (command, instruction, text) = if let Some(rest) = fld.command.strip_prefix("__CO_FLD__|") {
        let mut parts = rest.splitn(3, '\u{001F}');
        let cmd = parts.next().unwrap_or("").to_string();
        let instr = parts.next().unwrap_or("").to_string();
        let txt = parts.next().unwrap_or("");
        (
            cmd,
            instr,
            if !txt.is_empty() {
                txt.to_string()
            } else {
                span_text.unwrap_or("").to_string()
            },
        )
    } else {
        (
            fld.command.clone(),
            String::new(),
            span_text.unwrap_or("").to_string(),
        )
    };
    FieldControl {
        kind,
        name: fld.ctrl_data_name.clone().unwrap_or_default(),
        command,
        instruction,
        text,
    }
}

const MAX_CONVERT_DEPTH: usize = 32;
const SUMMARY_STREAM_PATH: &str = "/ConsorsOfficeSummary";
const MAX_SUMMARY_STREAM_BYTES: usize = 64 * 1024;

#[derive(serde::Serialize, serde::Deserialize)]
struct SummaryStreamPayload {
    title: String,
    subject: String,
    author: String,
    keywords: String,
    created: String,
    modified: String,
}

struct RhwpExportCtx {
    is_hwpx: bool,
    next_chart_id: u16,
    chart_bins: Vec<rm::bin_data::BinDataContent>,
}

fn convert_table_from_rhwp(
    tbl: &rm::table::Table,
    next_id: &mut u32,
    bin_map: &std::collections::HashMap<u16, &[u8]>,
    depth: usize,
) -> Table {
    let id = *next_id;
    *next_id = next_id.saturating_add(1);
    if depth >= MAX_CONVERT_DEPTH {
        return Table {
            id,
            ..Table::default()
        };
    }
    let row_count = tbl.row_count.max(1);
    let col_count = tbl.col_count.max(1);
    let mut rows: Vec<TableRow> = (0..usize::from(row_count))
        .map(|_| TableRow { cells: Vec::new() })
        .collect();
    for cell in &tbl.cells {
        let r_idx = usize::from(cell.row);
        if r_idx >= rows.len() {
            rows.resize_with(r_idx + 1, || TableRow { cells: Vec::new() });
        }
        let paras = if cell.paragraphs.is_empty() {
            vec![Paragraph::default()]
        } else {
            cell.paragraphs
                .iter()
                .map(|p| convert_paragraph_from_rhwp(p, next_id, None, None, bin_map, depth + 1))
                .collect()
        };
        let v_align = match cell.vertical_align {
            rm::table::VerticalAlign::Top => VerticalAlign::Top,
            rm::table::VerticalAlign::Center => VerticalAlign::Center,
            rm::table::VerticalAlign::Bottom => VerticalAlign::Bottom,
        };
        rows[r_idx].cells.push(TableCell {
            col: cell.col,
            row: cell.row,
            col_span: cell.col_span.max(1),
            row_span: cell.row_span.max(1),
            width: HwpUnit(cell.width as i32),
            height: HwpUnit(cell.height as i32),
            border_fill_id: cell.border_fill_id,
            margin: Margins {
                left: HwpUnit(i32::from(cell.padding.left)),
                right: HwpUnit(i32::from(cell.padding.right)),
                top: HwpUnit(i32::from(cell.padding.top)),
                bottom: HwpUnit(i32::from(cell.padding.bottom)),
            },
            vertical_align: v_align,
            is_header: cell.is_header,
            formula: None,
            paragraphs: paras,
        });
    }
    for row in &mut rows {
        row.cells.sort_by_key(|c| c.col);
    }
    let page_break = match tbl.page_break {
        rm::table::TablePageBreak::None => TablePageBreak::None,
        rm::table::TablePageBreak::CellBreak => TablePageBreak::Cell,
        rm::table::TablePageBreak::RowBreak => TablePageBreak::Table,
    };
    let width = if tbl.common.width > 0 {
        HwpUnit(tbl.common.width as i32)
    } else {
        let row_w = rows
            .first()
            .map(|r| r.cells.iter().map(|c| c.width.0).sum::<i32>())
            .unwrap_or(0);
        if row_w > 0 {
            HwpUnit(row_w)
        } else {
            HwpUnit::from_mm(150.0)
        }
    };
    let height = if tbl.common.height > 0 {
        HwpUnit(tbl.common.height as i32)
    } else {
        let total_h = rows
            .iter()
            .map(|r| r.cells.iter().map(|c| c.height.0).max().unwrap_or(0))
            .sum::<i32>();
        if total_h > 0 {
            HwpUnit(total_h)
        } else {
            HwpUnit::from_mm(8.0 * f64::from(row_count))
        }
    };
    Table {
        id,
        row_count: rows.len() as u16,
        col_count,
        width,
        height,
        cell_spacing: HwpUnit(i32::from(tbl.cell_spacing)),
        page_break,
        repeat_header: tbl.repeat_header,
        treat_as_char: tbl.common.treat_as_char,
        wrap_mode: wrap_from_rhwp(tbl.common.text_wrap),
        outer_margin: Margins {
            left: HwpUnit(i32::from(tbl.outer_margin_left)),
            right: HwpUnit(i32::from(tbl.outer_margin_right)),
            top: HwpUnit(i32::from(tbl.outer_margin_top)),
            bottom: HwpUnit(i32::from(tbl.outer_margin_bottom)),
        },
        border_fill_id: tbl.border_fill_id,
        rows,
    }
}

fn chart_from_ooxml_bytes(bytes: &[u8], width: HwpUnit, height: HwpUnit) -> Option<ChartObject> {
    if let Some(oc) = rhwp::ooxml_chart::OoxmlChart::parse(bytes) {
        let kind = match oc.chart_type {
            rhwp::ooxml_chart::OoxmlChartType::Bar => ChartKind::Bar,
            rhwp::ooxml_chart::OoxmlChartType::Line => ChartKind::Line,
            rhwp::ooxml_chart::OoxmlChartType::Pie => ChartKind::Pie,
            _ => ChartKind::Column,
        };
        let series = oc
            .series
            .iter()
            .map(|s| ChartSeries {
                name: s.name.clone(),
                values: s.values.clone(),
                color: s.color.map(|rgb| {
                    ColorRef::rgb(
                        ((rgb >> 16) & 0xFF) as u8,
                        ((rgb >> 8) & 0xFF) as u8,
                        (rgb & 0xFF) as u8,
                    )
                }),
            })
            .collect();
        return Some(ChartObject {
            title: oc.title.unwrap_or_default(),
            kind,
            categories: oc.categories,
            series,
            width,
            height,
        });
    }
    if let Ok(mut ch) = serde_json::from_slice::<ChartObject>(bytes) {
        if ch.width.0 <= 0 {
            ch.width = width;
        }
        if ch.height.0 <= 0 {
            ch.height = height;
        }
        return Some(ch);
    }
    None
}

fn convert_shape_from_rhwp(
    shape: &rm::shape::ShapeObject,
    next_id: &mut u32,
    bin_map: &std::collections::HashMap<u16, &[u8]>,
    depth: usize,
) -> Option<InlineControl> {
    if depth >= MAX_CONVERT_DEPTH {
        return None;
    }
    match shape {
        rm::shape::ShapeObject::Picture(pic) => Some(InlineControl::Picture(PictureObject {
            bin_item_id: pic.image_attr.bin_data_id,
            width: HwpUnit(pic.common.width as i32),
            height: HwpUnit(pic.common.height as i32),
            treat_as_char: pic.common.treat_as_char,
            wrap_mode: wrap_from_rhwp(pic.common.text_wrap),
            alt_text: pic.common.description.clone(),
        })),
        rm::shape::ShapeObject::Chart(ch) => {
            // In HWP5, a TextBox containing a nested Chart causes rhwp's parser to classify the
            // outer GSO as ShapeObject::Chart while keeping its inner `drawing.text_box`. Restore
            // the TextBox wrapper so the nested chart stays inside its textbox container.
            if let Some(tb) = &ch.drawing.text_box {
                let paras = tb
                    .paragraphs
                    .iter()
                    .map(|p| {
                        convert_paragraph_from_rhwp(p, next_id, None, None, bin_map, depth + 1)
                    })
                    .collect();
                let bf_id = if tb.raw_list_header_extra.len() >= 6
                    && &tb.raw_list_header_extra[0..4] == b"COBF"
                {
                    u16::from_le_bytes([tb.raw_list_header_extra[4], tb.raw_list_header_extra[5]])
                } else {
                    1
                };
                return Some(InlineControl::TextBox(Box::new(TextBoxObject {
                    width: HwpUnit(ch.common.width as i32),
                    height: HwpUnit(ch.common.height as i32),
                    border_fill_id: bf_id,
                    treat_as_char: ch.common.treat_as_char,
                    wrap_mode: wrap_from_rhwp(ch.common.text_wrap),
                    paragraphs: paras,
                })));
            }
            let w = HwpUnit((ch.common.width as i32).max(HwpUnit::from_mm(30.0).0));
            let h = HwpUnit((ch.common.height as i32).max(HwpUnit::from_mm(20.0).0));
            if !ch.raw_chart_data.is_empty() {
                if let Some(parsed) = chart_from_ooxml_bytes(&ch.raw_chart_data, w, h) {
                    return Some(InlineControl::Chart(Box::new(parsed)));
                }
            }
            let kind = match ch.chart_type {
                rm::shape::ChartType::Bar => ChartKind::Bar,
                rm::shape::ChartType::Line => ChartKind::Line,
                rm::shape::ChartType::Pie => ChartKind::Pie,
                _ => ChartKind::Column,
            };
            let categories = ch
                .x_axis
                .as_ref()
                .map(|a| a.labels.clone())
                .filter(|v| !v.is_empty())
                .or_else(|| ch.series.first().map(|s| s.categories.clone()))
                .unwrap_or_default();
            let series = ch
                .series
                .iter()
                .map(|s| ChartSeries {
                    name: s.name.clone(),
                    values: s.values.clone(),
                    color: s.color.map(|rgb| {
                        ColorRef::rgb(
                            ((rgb >> 16) & 0xFF) as u8,
                            ((rgb >> 8) & 0xFF) as u8,
                            (rgb & 0xFF) as u8,
                        )
                    }),
                })
                .collect();
            Some(InlineControl::Chart(Box::new(ChartObject {
                title: ch.title.clone().unwrap_or_default(),
                kind,
                categories,
                series,
                width: w,
                height: h,
            })))
        }
        rm::shape::ShapeObject::Rectangle(rect) => {
            if let Some(tb) = &rect.drawing.text_box {
                let paras = tb
                    .paragraphs
                    .iter()
                    .map(|p| {
                        convert_paragraph_from_rhwp(p, next_id, None, None, bin_map, depth + 1)
                    })
                    .collect();
                let bf_id = if tb.raw_list_header_extra.len() >= 6
                    && &tb.raw_list_header_extra[0..4] == b"COBF"
                {
                    u16::from_le_bytes([tb.raw_list_header_extra[4], tb.raw_list_header_extra[5]])
                } else {
                    1
                };
                Some(InlineControl::TextBox(Box::new(TextBoxObject {
                    width: HwpUnit(rect.common.width as i32),
                    height: HwpUnit(rect.common.height as i32),
                    border_fill_id: bf_id,
                    treat_as_char: rect.common.treat_as_char,
                    wrap_mode: wrap_from_rhwp(rect.common.text_wrap),
                    paragraphs: paras,
                })))
            } else {
                let fill_color = rect
                    .drawing
                    .fill
                    .solid
                    .as_ref()
                    .map(|sf| ColorRef::from_hwp_bgr(sf.background_color));
                Some(InlineControl::Shape(Box::new(ShapeObject {
                    kind: ShapeKind::Rectangle,
                    width: HwpUnit(rect.common.width as i32),
                    height: HwpUnit(rect.common.height as i32),
                    x_offset: HwpUnit(rect.common.horizontal_offset as i32),
                    y_offset: HwpUnit(rect.common.vertical_offset as i32),
                    stroke_color: ColorRef::from_hwp_bgr(rect.drawing.border_line.color),
                    stroke_width: HwpUnit(rect.drawing.border_line.width),
                    fill_color,
                    points: Vec::new(),
                    treat_as_char: rect.common.treat_as_char,
                    wrap_mode: wrap_from_rhwp(rect.common.text_wrap),
                    paragraphs: Vec::new(),
                })))
            }
        }
        rm::shape::ShapeObject::Ellipse(el) => {
            let fill_color = el
                .drawing
                .fill
                .solid
                .as_ref()
                .map(|sf| ColorRef::from_hwp_bgr(sf.background_color));
            let paragraphs = el
                .drawing
                .text_box
                .as_ref()
                .map(|tb| {
                    tb.paragraphs
                        .iter()
                        .map(|p| {
                            convert_paragraph_from_rhwp(p, next_id, None, None, bin_map, depth + 1)
                        })
                        .collect()
                })
                .unwrap_or_default();
            Some(InlineControl::Shape(Box::new(ShapeObject {
                kind: ShapeKind::Ellipse,
                width: HwpUnit(el.common.width as i32),
                height: HwpUnit(el.common.height as i32),
                x_offset: HwpUnit(el.common.horizontal_offset as i32),
                y_offset: HwpUnit(el.common.vertical_offset as i32),
                stroke_color: ColorRef::from_hwp_bgr(el.drawing.border_line.color),
                stroke_width: HwpUnit(el.drawing.border_line.width),
                fill_color,
                points: Vec::new(),
                treat_as_char: el.common.treat_as_char,
                wrap_mode: wrap_from_rhwp(el.common.text_wrap),
                paragraphs,
            })))
        }
        rm::shape::ShapeObject::Line(line) => Some(InlineControl::Shape(Box::new(ShapeObject {
            kind: ShapeKind::Line,
            width: HwpUnit(line.common.width as i32),
            height: HwpUnit(line.common.height as i32),
            x_offset: HwpUnit(line.common.horizontal_offset as i32),
            y_offset: HwpUnit(line.common.vertical_offset as i32),
            stroke_color: ColorRef::from_hwp_bgr(line.drawing.border_line.color),
            stroke_width: HwpUnit(line.drawing.border_line.width),
            fill_color: None,
            points: vec![
                (HwpUnit(line.start.x), HwpUnit(line.start.y)),
                (HwpUnit(line.end.x), HwpUnit(line.end.y)),
            ],
            treat_as_char: line.common.treat_as_char,
            wrap_mode: wrap_from_rhwp(line.common.text_wrap),
            paragraphs: Vec::new(),
        }))),
        rm::shape::ShapeObject::Polygon(poly) => {
            let fill_color = poly
                .drawing
                .fill
                .solid
                .as_ref()
                .map(|sf| ColorRef::from_hwp_bgr(sf.background_color));
            let paragraphs = poly
                .drawing
                .text_box
                .as_ref()
                .map(|tb| {
                    tb.paragraphs
                        .iter()
                        .map(|p| {
                            convert_paragraph_from_rhwp(p, next_id, None, None, bin_map, depth + 1)
                        })
                        .collect()
                })
                .unwrap_or_default();
            Some(InlineControl::Shape(Box::new(ShapeObject {
                kind: ShapeKind::Polygon,
                width: HwpUnit(poly.common.width as i32),
                height: HwpUnit(poly.common.height as i32),
                x_offset: HwpUnit(poly.common.horizontal_offset as i32),
                y_offset: HwpUnit(poly.common.vertical_offset as i32),
                stroke_color: ColorRef::from_hwp_bgr(poly.drawing.border_line.color),
                stroke_width: HwpUnit(poly.drawing.border_line.width),
                fill_color,
                points: poly
                    .points
                    .iter()
                    .map(|pt| (HwpUnit(pt.x), HwpUnit(pt.y)))
                    .collect(),
                treat_as_char: poly.common.treat_as_char,
                wrap_mode: wrap_from_rhwp(poly.common.text_wrap),
                paragraphs,
            })))
        }
        rm::shape::ShapeObject::Arc(arc) => Some(InlineControl::Shape(Box::new(ShapeObject {
            kind: ShapeKind::Arc,
            width: HwpUnit(arc.common.width as i32),
            height: HwpUnit(arc.common.height as i32),
            x_offset: HwpUnit(arc.common.horizontal_offset as i32),
            y_offset: HwpUnit(arc.common.vertical_offset as i32),
            stroke_color: ColorRef::from_hwp_bgr(arc.drawing.border_line.color),
            stroke_width: HwpUnit(arc.drawing.border_line.width),
            fill_color: arc
                .drawing
                .fill
                .solid
                .as_ref()
                .map(|sf| ColorRef::from_hwp_bgr(sf.background_color)),
            points: Vec::new(),
            treat_as_char: arc.common.treat_as_char,
            wrap_mode: wrap_from_rhwp(arc.common.text_wrap),
            paragraphs: Vec::new(),
        }))),
        rm::shape::ShapeObject::Curve(curve) => Some(InlineControl::Shape(Box::new(ShapeObject {
            kind: ShapeKind::Curve,
            width: HwpUnit(curve.common.width as i32),
            height: HwpUnit(curve.common.height as i32),
            x_offset: HwpUnit(curve.common.horizontal_offset as i32),
            y_offset: HwpUnit(curve.common.vertical_offset as i32),
            stroke_color: ColorRef::from_hwp_bgr(curve.drawing.border_line.color),
            stroke_width: HwpUnit(curve.drawing.border_line.width),
            fill_color: curve
                .drawing
                .fill
                .solid
                .as_ref()
                .map(|sf| ColorRef::from_hwp_bgr(sf.background_color)),
            points: curve
                .points
                .iter()
                .map(|pt| (HwpUnit(pt.x), HwpUnit(pt.y)))
                .collect(),
            treat_as_char: curve.common.treat_as_char,
            wrap_mode: wrap_from_rhwp(curve.common.text_wrap),
            paragraphs: Vec::new(),
        }))),
        rm::shape::ShapeObject::Group(grp) => Some(InlineControl::Shape(Box::new(ShapeObject {
            kind: ShapeKind::Rectangle,
            width: HwpUnit(grp.common.width as i32),
            height: HwpUnit(grp.common.height as i32),
            x_offset: HwpUnit(grp.common.horizontal_offset as i32),
            y_offset: HwpUnit(grp.common.vertical_offset as i32),
            stroke_color: ColorRef::BLACK,
            stroke_width: HwpUnit::from_pt(0.75),
            fill_color: None,
            points: Vec::new(),
            treat_as_char: grp.common.treat_as_char,
            wrap_mode: wrap_from_rhwp(grp.common.text_wrap),
            paragraphs: Vec::new(),
        }))),
        rm::shape::ShapeObject::Ole(ole) => {
            if ole.chart_id_ref.is_some() {
                let w = HwpUnit((ole.common.width as i32).max(HwpUnit::from_mm(30.0).0));
                let h = HwpUnit((ole.common.height as i32).max(HwpUnit::from_mm(20.0).0));
                if let Some(bytes) = u16::try_from(ole.bin_data_id)
                    .ok()
                    .and_then(|id| bin_map.get(&id))
                {
                    if let Some(parsed) = chart_from_ooxml_bytes(bytes, w, h) {
                        return Some(InlineControl::Chart(Box::new(parsed)));
                    }
                }
                return Some(InlineControl::Chart(Box::new(ChartObject {
                    width: w,
                    height: h,
                    ..ChartObject::default()
                })));
            }
            Some(InlineControl::Shape(Box::new(ShapeObject {
                kind: ShapeKind::Rectangle,
                width: HwpUnit(ole.common.width as i32),
                height: HwpUnit(ole.common.height as i32),
                x_offset: HwpUnit(ole.common.horizontal_offset as i32),
                y_offset: HwpUnit(ole.common.vertical_offset as i32),
                stroke_color: ColorRef::BLACK,
                stroke_width: HwpUnit::from_pt(0.75),
                fill_color: None,
                points: Vec::new(),
                treat_as_char: ole.common.treat_as_char,
                wrap_mode: wrap_from_rhwp(ole.common.text_wrap),
                paragraphs: Vec::new(),
            })))
        }
    }
}

fn convert_paragraph_from_rhwp(
    para: &rm::paragraph::Paragraph,
    next_id: &mut u32,
    mut section_headers: Option<&mut Vec<HeaderFooter>>,
    mut section_footers: Option<&mut Vec<HeaderFooter>>,
    bin_map: &std::collections::HashMap<u16, &[u8]>,
    depth: usize,
) -> Paragraph {
    if depth >= MAX_CONVERT_DEPTH {
        return Paragraph::default();
    }
    let mut runs: Vec<Run> = Vec::new();
    let chars: Vec<char> = para.text.chars().collect();
    let default_cs = para
        .char_shapes
        .first()
        .map(|cs| cs.char_shape_id as u16)
        .unwrap_or(0);

    // Resolve character-shape ID at each character index in `chars`.
    let char_shape_at = |char_idx: usize| -> u16 {
        if para.char_shapes.len() <= 1 {
            return default_cs;
        }
        let mut chosen = default_cs;
        for r in &para.char_shapes {
            let idx = if !para.char_offsets.is_empty() {
                para.char_offsets
                    .partition_point(|&off| off < r.start_pos)
                    .min(chars.len())
            } else {
                (r.start_pos as usize).min(chars.len())
            };
            if idx <= char_idx {
                chosen = r.char_shape_id as u16;
            } else {
                break;
            }
        }
        chosen
    };

    let push_text_slice = |runs: &mut Vec<Run>, start: usize, end: usize| {
        if start >= end || start >= chars.len() {
            return;
        }
        let end = end.min(chars.len());
        if para.char_shapes.len() <= 1 {
            let chunk: String = chars[start..end].iter().collect();
            runs.push(Run::text(default_cs, chunk));
            return;
        }
        let mut cur_start = start;
        let mut cur_cs = char_shape_at(start);
        for i in (start + 1)..end {
            let cs = char_shape_at(i);
            if cs != cur_cs {
                let chunk: String = chars[cur_start..i].iter().collect();
                runs.push(Run::text(cur_cs, chunk));
                cur_start = i;
                cur_cs = cs;
            }
        }
        if cur_start < end {
            let chunk: String = chars[cur_start..end].iter().collect();
            runs.push(Run::text(cur_cs, chunk));
        }
    };

    // Collect valid field ranges pointing to Control::Field so fields are interleaved at their
    // exact character positions without duplicating their display text in plain runs.
    let mut anchored_fields: Vec<(usize, usize, usize)> = para
        .field_ranges
        .iter()
        .filter_map(|fr| {
            if matches!(
                para.controls.get(fr.control_idx),
                Some(rm::control::Control::Field(_))
            ) {
                let s = fr.start_char_idx.min(chars.len());
                let e = fr.end_char_idx.min(chars.len()).max(s);
                Some((s, e, fr.control_idx))
            } else {
                None
            }
        })
        .collect();
    anchored_fields.sort_by_key(|&(s, e, ci)| (s, e, ci));

    let mut is_anchored_field = vec![false; para.controls.len()];
    for &(_, _, ci) in &anchored_fields {
        if ci < is_anchored_field.len() {
            is_anchored_field[ci] = true;
        }
    }

    enum ParaEvent {
        Field {
            start: usize,
            end: usize,
            ctrl_idx: usize,
        },
        Control {
            pos: usize,
            ctrl_idx: usize,
        },
    }

    let ctrl_positions = para.control_text_positions();
    let mut events: Vec<ParaEvent> =
        Vec::with_capacity(anchored_fields.len() + para.controls.len());
    for (start, end, ctrl_idx) in anchored_fields {
        events.push(ParaEvent::Field {
            start,
            end,
            ctrl_idx,
        });
    }
    for (ctrl_idx, &anchored) in is_anchored_field.iter().enumerate() {
        if anchored {
            continue;
        }
        let pos = ctrl_positions
            .get(ctrl_idx)
            .copied()
            .unwrap_or(chars.len())
            .min(chars.len());
        events.push(ParaEvent::Control { pos, ctrl_idx });
    }
    events.sort_by_key(|ev| match *ev {
        ParaEvent::Field {
            start, ctrl_idx, ..
        } => (start, ctrl_idx),
        ParaEvent::Control { pos, ctrl_idx } => (pos, ctrl_idx),
    });

    let mut emitted_controls = vec![false; para.controls.len()];
    let mut cursor = 0usize;
    for ev in events {
        match ev {
            ParaEvent::Field {
                start,
                end,
                ctrl_idx,
            } => {
                if emitted_controls[ctrl_idx] || start < cursor {
                    continue;
                }
                if start > cursor {
                    push_text_slice(&mut runs, cursor, start);
                }
                if let Some(rm::control::Control::Field(fld)) = para.controls.get(ctrl_idx) {
                    let span: String = chars[start..end].iter().collect();
                    let cs = char_shape_at(start);
                    runs.push(Run::control(
                        cs,
                        InlineControl::Field(convert_field_from_rhwp(fld, Some(&span))),
                    ));
                    emitted_controls[ctrl_idx] = true;
                    cursor = end;
                }
            }
            ParaEvent::Control { pos, ctrl_idx } => {
                if emitted_controls[ctrl_idx] {
                    continue;
                }
                emitted_controls[ctrl_idx] = true;
                let ctrl = &para.controls[ctrl_idx];
                match ctrl {
                    rm::control::Control::Header(h) => {
                        if let Some(headers) = section_headers.as_deref_mut() {
                            let paras = h
                                .paragraphs
                                .iter()
                                .map(|p| {
                                    convert_paragraph_from_rhwp(
                                        p,
                                        next_id,
                                        None,
                                        None,
                                        bin_map,
                                        depth + 1,
                                    )
                                })
                                .collect();
                            headers.push(HeaderFooter {
                                is_footer: false,
                                target: apply_from_rhwp(h.apply_to),
                                paragraphs: paras,
                            });
                        }
                        continue;
                    }
                    rm::control::Control::Footer(f) => {
                        if let Some(footers) = section_footers.as_deref_mut() {
                            let paras = f
                                .paragraphs
                                .iter()
                                .map(|p| {
                                    convert_paragraph_from_rhwp(
                                        p,
                                        next_id,
                                        None,
                                        None,
                                        bin_map,
                                        depth + 1,
                                    )
                                })
                                .collect();
                            footers.push(HeaderFooter {
                                is_footer: true,
                                target: apply_from_rhwp(f.apply_to),
                                paragraphs: paras,
                            });
                        }
                        continue;
                    }
                    _ => {}
                }

                let inline_ctrl = match ctrl {
                    rm::control::Control::Table(tbl) => Some(InlineControl::Table(Box::new(
                        convert_table_from_rhwp(tbl, next_id, bin_map, depth + 1),
                    ))),
                    rm::control::Control::Picture(pic) => {
                        Some(InlineControl::Picture(PictureObject {
                            bin_item_id: pic.image_attr.bin_data_id,
                            width: HwpUnit(pic.common.width as i32),
                            height: HwpUnit(pic.common.height as i32),
                            treat_as_char: pic.common.treat_as_char,
                            wrap_mode: wrap_from_rhwp(pic.common.text_wrap),
                            alt_text: pic.common.description.clone(),
                        }))
                    }
                    rm::control::Control::Shape(shape) => {
                        convert_shape_from_rhwp(shape, next_id, bin_map, depth + 1)
                    }
                    rm::control::Control::Equation(eq) => {
                        Some(InlineControl::Equation(EquationObject {
                            script: eq.script.clone(),
                            base_size: HwpUnit(eq.font_size as i32),
                            color: ColorRef::from_hwp_bgr(eq.color),
                            width: HwpUnit(eq.common.width as i32),
                            height: HwpUnit(eq.common.height as i32),
                            treat_as_char: eq.common.treat_as_char,
                        }))
                    }
                    rm::control::Control::Footnote(fn_obj) => {
                        let paras = fn_obj
                            .paragraphs
                            .iter()
                            .map(|p| {
                                convert_paragraph_from_rhwp(
                                    p,
                                    next_id,
                                    None,
                                    None,
                                    bin_map,
                                    depth + 1,
                                )
                            })
                            .collect();
                        Some(InlineControl::Footnote(Box::new(FootnoteObject {
                            number: fn_obj.number,
                            is_endnote: false,
                            paragraphs: paras,
                        })))
                    }
                    rm::control::Control::Endnote(en_obj) => {
                        let paras = en_obj
                            .paragraphs
                            .iter()
                            .map(|p| {
                                convert_paragraph_from_rhwp(
                                    p,
                                    next_id,
                                    None,
                                    None,
                                    bin_map,
                                    depth + 1,
                                )
                            })
                            .collect();
                        Some(InlineControl::Footnote(Box::new(FootnoteObject {
                            number: en_obj.number,
                            is_endnote: true,
                            paragraphs: paras,
                        })))
                    }
                    rm::control::Control::Field(fld) => {
                        Some(InlineControl::Field(convert_field_from_rhwp(fld, None)))
                    }
                    rm::control::Control::Hyperlink(hlk) => {
                        Some(InlineControl::Field(FieldControl {
                            kind: FieldKind::Hyperlink,
                            name: hlk.url.clone(),
                            command: hlk.url.clone(),
                            instruction: String::new(),
                            text: hlk.text.clone(),
                        }))
                    }
                    rm::control::Control::Bookmark(bm) => {
                        Some(InlineControl::Field(FieldControl {
                            kind: FieldKind::Bookmark,
                            name: bm.name.clone(),
                            command: bm.name.clone(),
                            instruction: String::new(),
                            text: String::new(),
                        }))
                    }
                    rm::control::Control::AutoNumber(an) => {
                        let label = match an.number_type {
                            rm::control::AutoNumberType::Page => "{PAGE}",
                            rm::control::AutoNumberType::TotalPage => "{NUMPAGES}",
                            _ => "",
                        };
                        if !label.is_empty() {
                            Some(InlineControl::Field(FieldControl {
                                kind: FieldKind::PageNum,
                                name: label.to_string(),
                                command: label.to_string(),
                                instruction: String::new(),
                                text: label.to_string(),
                            }))
                        } else {
                            None
                        }
                    }
                    _ => None,
                };
                if let Some(ic) = inline_ctrl {
                    if pos > cursor {
                        push_text_slice(&mut runs, cursor, pos);
                        cursor = pos;
                    }
                    let cs = if chars.is_empty() {
                        default_cs
                    } else {
                        char_shape_at(pos.min(chars.len() - 1))
                    };
                    runs.push(Run::control(cs, ic));
                }
            }
        }
    }
    if cursor < chars.len() {
        push_text_slice(&mut runs, cursor, chars.len());
    }

    let page_break = matches!(para.column_type, rm::paragraph::ColumnBreakType::Page);
    let column_break = matches!(
        para.column_type,
        rm::paragraph::ColumnBreakType::Column | rm::paragraph::ColumnBreakType::MultiColumn
    );
    Paragraph {
        id: 0,
        para_shape_id: para.para_shape_id,
        style_id: u16::from(para.style_id),
        page_break,
        column_break,
        runs,
        line_segs: Vec::new(),
    }
}

/// Converts a parsed `rhwp::model::Document` into ConsorsOffice's `Document` IR.
pub fn from_rhwp_document(src: &rm::document::Document) -> Result<Document> {
    let format = if src.is_hwpx_variant {
        DocumentFormat::Hwpx
    } else if src.is_hwp3_variant {
        DocumentFormat::Hwp3
    } else {
        DocumentFormat::Hwp5
    };
    let version = DocumentVersion {
        major: src.header.version.major,
        minor: src.header.version.minor,
        build: src.header.version.build,
        revision: src.header.version.revision,
    };

    // Fonts (primary Hangul bucket 0, falling back to first non-empty bucket).
    let mut fonts = Vec::new();
    let primary_bucket = src
        .doc_info
        .font_faces
        .first()
        .filter(|b| !b.is_empty())
        .or_else(|| src.doc_info.font_faces.iter().find(|b| !b.is_empty()));
    if let Some(bucket) = primary_bucket {
        for (idx, f) in bucket.iter().enumerate() {
            let mut face = FontFace::new(idx as u16, f.name.clone());
            face.alternate = f.alt_name.clone();
            fonts.push(face);
        }
    }
    if fonts.is_empty() {
        fonts.push(FontFace::new(0, "함초롬바탕"));
    }

    let mut char_shapes = Vec::with_capacity(src.doc_info.char_shapes.len());
    for (idx, cs) in src.doc_info.char_shapes.iter().enumerate() {
        let underline = match cs.underline_type {
            rm::style::UnderlineType::None => UnderlineKind::None,
            rm::style::UnderlineType::Bottom => UnderlineKind::Bottom,
            rm::style::UnderlineType::Top => UnderlineKind::Top,
            rm::style::UnderlineType::Center => UnderlineKind::Center,
        };
        let shade_color = if cs.shade_color == 0xFFFF_FFFF {
            None
        } else {
            Some(ColorRef::from_hwp_bgr(cs.shade_color))
        };
        char_shapes.push(CharShape {
            id: idx as u16,
            font_ids: cs.font_ids,
            base_size: HwpUnit(cs.base_size),
            bold: cs.bold,
            italic: cs.italic,
            underline,
            strikeout: cs.strikethrough,
            outline: cs.outline_type != 0,
            shadow: cs.shadow_type != 0,
            emboss: cs.emboss,
            engrave: cs.engrave,
            superscript: cs.superscript,
            subscript: cs.subscript,
            text_color: ColorRef::from_hwp_bgr(cs.text_color),
            shade_color,
            ratio_percent: u16::from(cs.ratios[0]),
            spacing_percent: i16::from(cs.spacings[0]),
            ratios: cs.ratios,
            spacings: cs.spacings,
            rel_sizes: cs.relative_sizes,
            char_offsets: cs.char_offsets,
            underline_shape: border_style_from_u8(cs.underline_shape),
            underline_color: ColorRef::from_hwp_bgr(cs.underline_color),
            outline_type: outline_from_u8(cs.outline_type),
            shadow_type: shadow_from_u8(cs.shadow_type),
            shadow_offset_x: cs.shadow_offset_x,
            shadow_offset_y: cs.shadow_offset_y,
            shadow_color: ColorRef::from_hwp_bgr(cs.shadow_color),
            strikeout_shape: border_style_from_u8(cs.strike_shape),
            strikeout_color: ColorRef::from_hwp_bgr(cs.strike_color),
            overline_shape: BorderLineStyle::None,
            overline_color: ColorRef::BLACK,
            sym_mark: sym_mark_from_u8(cs.emphasis_dot),
            use_font_space: cs.use_font_space,
            use_kerning: cs.kerning,
            border_fill_id: if cs.border_fill_id == 0 {
                None
            } else {
                Some(cs.border_fill_id)
            },
            raw_attr: cs.attr,
            raw_data: None,
        });
    }
    if char_shapes.is_empty() {
        char_shapes.push(CharShape::default());
    }

    let mut para_shapes = Vec::with_capacity(src.doc_info.para_shapes.len());
    for (idx, ps) in src.doc_info.para_shapes.iter().enumerate() {
        let alignment = match ps.alignment {
            rm::style::Alignment::Justify => Alignment::Justify,
            rm::style::Alignment::Left => Alignment::Left,
            rm::style::Alignment::Right => Alignment::Right,
            rm::style::Alignment::Center => Alignment::Center,
            rm::style::Alignment::Distribute => Alignment::Distribute,
            rm::style::Alignment::Split => Alignment::DistributeSpace,
        };
        let line_spacing_kind = match ps.line_spacing_type {
            rm::style::LineSpacingType::Percent => LineSpacingKind::Percent,
            rm::style::LineSpacingType::Fixed => LineSpacingKind::Fixed,
            rm::style::LineSpacingType::SpaceOnly => LineSpacingKind::BetweenLines,
            rm::style::LineSpacingType::Minimum => LineSpacingKind::AtLeast,
        };
        let heading_kind = match ps.head_type {
            rm::style::HeadType::None => HeadingKind::None,
            rm::style::HeadType::Outline => HeadingKind::Outline,
            rm::style::HeadType::Number => HeadingKind::Number,
            rm::style::HeadType::Bullet => HeadingKind::Bullet,
        };
        let ls_val = if ps.line_spacing_v2 > 0 {
            ps.line_spacing_v2 as i32
        } else {
            ps.line_spacing
        };
        para_shapes.push(ParaShape {
            id: idx as u16,
            alignment,
            margin_left: HwpUnit(ps.margin_left),
            margin_right: HwpUnit(ps.margin_right),
            indent: HwpUnit(ps.indent),
            space_before: HwpUnit(ps.spacing_before),
            space_after: HwpUnit(ps.spacing_after),
            line_spacing_kind,
            line_spacing_value: ls_val,
            tab_def_id: ps.tab_def_id,
            border_fill_id: ps.border_fill_id,
            heading_kind,
            heading_id: ps.numbering_id,
            heading_level: ps.para_level,
            widow_orphan: (ps.attr1 & (1 << 16)) != 0,
            keep_with_next: (ps.attr1 & (1 << 17)) != 0,
            keep_lines_together: (ps.attr1 & (1 << 18)) != 0,
            page_break_before: (ps.attr1 & (1 << 19)) != 0,
            break_latin_word: match (ps.attr1 >> 5) & 0x03 {
                1 => BreakLatinWord::Hyphenation,
                2 => BreakLatinWord::BreakWord,
                _ => BreakLatinWord::KeepWord,
            },
            break_non_latin_word: if ((ps.attr1 >> 8) & 0x01) != 0 {
                BreakNonLatinWord::KeepWord
            } else {
                BreakNonLatinWord::BreakChar
            },
            auto_space_ea_en: (ps.attr2 & (1 << 4)) != 0,
            auto_space_ea_num: (ps.attr2 & (1 << 5)) != 0,
            condense: ((ps.attr1 >> 9) & 0x7F) as u8,
            snap_to_grid: (ps.attr1 & (1 << 7)) != 0,
            font_line_height: false,
            single_line: (ps.attr2 & 0x03) == 2,
            suppress_line_numbers: false,
            vertical_align: match (ps.attr1 >> 20) & 0x03 {
                1 => ParaVerticalAlign::Top,
                2 => ParaVerticalAlign::Center,
                3 => ParaVerticalAlign::Bottom,
                _ => ParaVerticalAlign::Baseline,
            },
            border_spacing: Margins {
                left: HwpUnit(i32::from(ps.border_spacing[0])),
                right: HwpUnit(i32::from(ps.border_spacing[1])),
                top: HwpUnit(i32::from(ps.border_spacing[2])),
                bottom: HwpUnit(i32::from(ps.border_spacing[3])),
            },
            border_connect: (ps.attr1 & (1 << 28)) != 0,
            border_ignore_margin: (ps.attr1 & (1 << 29)) != 0,
            unit_provenance: None,
            raw_attrs: (ps.attr1, ps.attr2, ps.attr3),
            raw_data: None,
        });
    }
    if para_shapes.is_empty() {
        para_shapes.push(ParaShape::default());
    }

    let mut border_fills = Vec::with_capacity(src.doc_info.border_fills.len());
    for (idx, bf) in src.doc_info.border_fills.iter().enumerate() {
        let mk_edge = |b: &rm::style::BorderLine| BorderEdge {
            kind: border_line_from_rhwp(b.line_type),
            width: border_width_from_code(b.width),
            color: ColorRef::from_hwp_bgr(b.color),
        };
        let bg = bf
            .fill
            .solid
            .as_ref()
            .filter(|sf| sf.background_color != 0xFFFF_FFFF)
            .map(|sf| ColorRef::from_hwp_bgr(sf.background_color));
        border_fills.push(BorderFill {
            id: (idx + 1) as u16,
            left: mk_edge(&bf.borders[0]),
            right: mk_edge(&bf.borders[1]),
            top: mk_edge(&bf.borders[2]),
            bottom: mk_edge(&bf.borders[3]),
            background_color: bg,
        });
    }
    if border_fills.is_empty() {
        border_fills.push(BorderFill::default());
    }

    let mut styles = Vec::with_capacity(src.doc_info.styles.len());
    for (idx, st) in src.doc_info.styles.iter().enumerate() {
        styles.push(StyleDef {
            id: idx as u16,
            name: st.local_name.clone(),
            english_name: st.english_name.clone(),
            para_shape_id: st.para_shape_id,
            char_shape_id: st.char_shape_id,
        });
    }

    let mut numberings = Vec::with_capacity(src.doc_info.numberings.len());
    for (idx, num) in src.doc_info.numberings.iter().enumerate() {
        numberings.push(NumberingDef {
            id: (idx + 1) as u16,
            start: num.start_number,
            formats: num.level_formats.to_vec(),
            number_formats: num.heads.iter().map(|h| h.number_format).collect(),
        });
    }

    let mut bullets = Vec::with_capacity(src.doc_info.bullets.len());
    for (idx, bul) in src.doc_info.bullets.iter().enumerate() {
        bullets.push(BulletDef {
            id: (idx + 1) as u16,
            glyph: bul.bullet_char,
        });
    }

    let mut tab_defs = Vec::with_capacity(src.doc_info.tab_defs.len());
    for (idx, td) in src.doc_info.tab_defs.iter().enumerate() {
        let stops = td
            .tabs
            .iter()
            .map(|t| TabStop {
                position: HwpUnit(t.position as i32),
                align: match t.tab_type {
                    1 => TabAlign::Right,
                    2 => TabAlign::Center,
                    3 => TabAlign::Decimal,
                    _ => TabAlign::Left,
                },
                leader: BorderLineStyle::from_hwp5(t.fill_type),
            })
            .collect();
        tab_defs.push(TabDef {
            id: idx as u16,
            auto_tab_left: td.auto_tab_left,
            auto_tab_right: td.auto_tab_right,
            stops,
        });
    }

    let mut bin_data = Vec::with_capacity(src.bin_data_content.len());
    for item in &src.bin_data_content {
        let data = item
            .data
            .load_limited(crate::hwp_engine::MAX_HWP_ENTRY_BYTES)
            .ok_or_else(|| {
                HwpEngineError::LimitExceeded(format!(
                    "BinData BIN{:04X}.{} exceeded entry budget ({} bytes)",
                    item.id,
                    item.extension,
                    crate::hwp_engine::MAX_HWP_ENTRY_BYTES
                ))
            })?;
        if data.is_empty() {
            continue;
        }
        bin_data.push(BinDataItem {
            id: item.id,
            name: format!("BIN{:04X}.{}", item.id, item.extension),
            ext: item.extension.clone(),
            data,
        });
    }

    let bin_map: std::collections::HashMap<u16, &[u8]> =
        bin_data.iter().map(|b| (b.id, b.data.as_slice())).collect();
    let mut next_id = 1u32;
    let mut sections = Vec::with_capacity(src.sections.len().max(1));
    for (sec_idx, sec) in src.sections.iter().enumerate() {
        let pd = &sec.section_def.page_def;
        let page_def = PageDef {
            width: HwpUnit(if pd.width > 0 {
                pd.width as i32
            } else {
                HwpUnit::from_mm(210.0).0
            }),
            height: HwpUnit(if pd.height > 0 {
                pd.height as i32
            } else {
                HwpUnit::from_mm(297.0).0
            }),
            landscape: pd.landscape,
            margins: Margins {
                left: HwpUnit(pd.margin_left as i32),
                right: HwpUnit(pd.margin_right as i32),
                top: HwpUnit(pd.margin_top as i32),
                bottom: HwpUnit(pd.margin_bottom as i32),
            },
            header_margin: HwpUnit(pd.margin_header as i32),
            footer_margin: HwpUnit(pd.margin_footer as i32),
            gutter: HwpUnit(pd.margin_gutter as i32),
        };
        let mut column_def = ColumnDef::default();
        let mut column_def_breaks: std::collections::BTreeMap<usize, (ColumnDef, u8)> =
            std::collections::BTreeMap::new();
        let page_start_number = u32::from(sec.section_def.page_num).max(1);
        let outline_numbering_id = sec.section_def.outline_numbering_id.max(1);
        let mut page_number: Option<PageNumberConfig> = None;
        for (p_idx, p) in sec.paragraphs.iter().enumerate() {
            for ctrl in &p.controls {
                match ctrl {
                    rm::control::Control::ColumnDef(cd) => {
                        let parsed_cd = ColumnDef {
                            count: cd.column_count.max(1),
                            gap: HwpUnit(i32::from(cd.spacing)),
                            same_width: cd.same_width,
                            separator_line: cd.separator_type != 0,
                        };
                        let col_type = match cd.column_type {
                            rm::page::ColumnType::Normal => 0,
                            rm::page::ColumnType::Distribute => 1,
                            rm::page::ColumnType::Parallel => 2,
                        };
                        if p_idx == 0 {
                            column_def = parsed_cd.clone();
                        }
                        column_def_breaks
                            .entry(p_idx)
                            .or_insert((parsed_cd, col_type));
                    }
                    rm::control::Control::PageNumberPos(pnp) => {
                        let has_dash = pnp.dash_char == '-'
                            || pnp.prefix_char == '-'
                            || pnp.suffix_char == '-';
                        let side_char = if pnp.prefix_char != '\0' && pnp.prefix_char != '-' {
                            Some(pnp.prefix_char.to_string())
                        } else {
                            None
                        };
                        page_number = Some(PageNumberConfig {
                            position: pnp.position.min(10),
                            format: pnp.format.min(16),
                            start_number: page_start_number,
                            dash: has_dash || side_char.is_some(),
                            side_char,
                        });
                    }
                    _ => {}
                }
            }
        }
        let vertical_mode = match sec.section_def.text_direction {
            1 => VerticalTextMode::VerticalRotateLatin,
            2 => VerticalTextMode::VerticalUprightLatin,
            _ => VerticalTextMode::Horizontal,
        };
        let mut headers = Vec::new();
        let mut footers = Vec::new();
        let paragraphs: Vec<Paragraph> = sec
            .paragraphs
            .iter()
            .map(|p| {
                convert_paragraph_from_rhwp(
                    p,
                    &mut next_id,
                    Some(&mut headers),
                    Some(&mut footers),
                    &bin_map,
                    0,
                )
            })
            .collect();
        sections.push(Section {
            index: sec_idx,
            page_def,
            column_def,
            column_def_breaks,
            vertical_mode,
            headers,
            footers,
            master_pages: Vec::new(),
            paragraphs: if paragraphs.is_empty() {
                vec![Paragraph::default()]
            } else {
                paragraphs
            },
            page_number,
            page_start_number,
            outline_numbering_id,
        });
    }
    if sections.is_empty() {
        sections.push(Section::new(0));
    }

    let summary = src
        .extra_streams
        .iter()
        .find(|(path, _)| path == SUMMARY_STREAM_PATH)
        .and_then(|(_, bytes)| {
            if bytes.len() > MAX_SUMMARY_STREAM_BYTES {
                return None;
            }
            serde_json::from_slice::<SummaryStreamPayload>(bytes).ok()
        })
        .map(|s| DocumentSummary {
            title: s.title,
            subject: s.subject,
            author: s.author,
            keywords: s.keywords,
            created: s.created,
            modified: s.modified,
        })
        .unwrap_or_default();

    Ok(Document {
        format,
        version,
        summary,
        doc_info: DocInfo {
            fonts,
            char_shapes,
            para_shapes,
            tab_defs,
            border_fills,
            styles,
            numberings,
            bullets,
            bin_data,
        },
        sections,
        is_distribution: src.header.distribution,
        unsupported_elements: Vec::new(),
    })
}

fn convert_table_to_rhwp(tbl: &Table, ctx: &mut RhwpExportCtx, depth: usize) -> rm::table::Table {
    let mut rtbl = rm::table::Table::default();
    if depth >= MAX_CONVERT_DEPTH {
        return rtbl;
    }
    rtbl.row_count = tbl.row_count.max(tbl.rows.len() as u16).max(1);
    rtbl.col_count = tbl.col_count.max(1);
    rtbl.cell_spacing = tbl.cell_spacing.0.clamp(i16::MIN as i32, i16::MAX as i32) as i16;
    rtbl.border_fill_id = tbl.border_fill_id.max(1);
    rtbl.repeat_header = tbl.repeat_header;
    rtbl.page_break = match tbl.page_break {
        TablePageBreak::None => rm::table::TablePageBreak::None,
        TablePageBreak::Cell => rm::table::TablePageBreak::CellBreak,
        TablePageBreak::Table => rm::table::TablePageBreak::RowBreak,
    };
    rtbl.common.width = tbl.width.0.max(0) as u32;
    rtbl.common.height = tbl.height.0.max(0) as u32;
    rtbl.common.treat_as_char = tbl.treat_as_char;
    rtbl.common.text_wrap = wrap_to_rhwp(tbl.wrap_mode);
    rtbl.outer_margin_left = tbl
        .outer_margin
        .left
        .0
        .clamp(i16::MIN as i32, i16::MAX as i32) as i16;
    rtbl.outer_margin_right = tbl
        .outer_margin
        .right
        .0
        .clamp(i16::MIN as i32, i16::MAX as i32) as i16;
    rtbl.outer_margin_top = tbl
        .outer_margin
        .top
        .0
        .clamp(i16::MIN as i32, i16::MAX as i32) as i16;
    rtbl.outer_margin_bottom = tbl
        .outer_margin
        .bottom
        .0
        .clamp(i16::MIN as i32, i16::MAX as i32) as i16;

    let mut row_sizes = Vec::with_capacity(tbl.rows.len());
    for (r_idx, row) in tbl.rows.iter().enumerate() {
        let mut max_h = 0i32;
        for cell in &row.cells {
            max_h = max_h.max(cell.height.0);
            let mut rcell = rm::table::Cell::default();
            rcell.col = cell.col;
            rcell.row = cell.row.max(r_idx as u16);
            rcell.col_span = cell.col_span.max(1);
            rcell.row_span = cell.row_span.max(1);
            rcell.width = cell.width.0.max(0) as u32;
            rcell.height = cell.height.0.max(0) as u32;
            rcell.border_fill_id = cell.border_fill_id.max(1);
            rcell.is_header = cell.is_header;
            rcell.vertical_align = match cell.vertical_align {
                VerticalAlign::Top => rm::table::VerticalAlign::Top,
                VerticalAlign::Center => rm::table::VerticalAlign::Center,
                VerticalAlign::Bottom => rm::table::VerticalAlign::Bottom,
            };
            rcell.padding = rm::Padding {
                left: cell.margin.left.0.clamp(i16::MIN as i32, i16::MAX as i32) as i16,
                right: cell.margin.right.0.clamp(i16::MIN as i32, i16::MAX as i32) as i16,
                top: cell.margin.top.0.clamp(i16::MIN as i32, i16::MAX as i32) as i16,
                bottom: cell.margin.bottom.0.clamp(i16::MIN as i32, i16::MAX as i32) as i16,
            };
            rcell.paragraphs = if cell.paragraphs.is_empty() {
                vec![rm::paragraph::Paragraph::default()]
            } else {
                cell.paragraphs
                    .iter()
                    .map(|p| convert_paragraph_to_rhwp(p, None, None, ctx, depth + 1))
                    .collect()
            };
            rtbl.cells.push(rcell);
        }
        row_sizes.push(max_h.clamp(0, i16::MAX as i32) as i16);
    }
    rtbl.row_sizes = row_sizes;
    rtbl
}

fn convert_paragraph_to_rhwp(
    para: &Paragraph,
    extra_headers: Option<&[HeaderFooter]>,
    extra_footers: Option<&[HeaderFooter]>,
    ctx: &mut RhwpExportCtx,
    depth: usize,
) -> rm::paragraph::Paragraph {
    let mut rpara = rm::paragraph::Paragraph::default();
    if depth >= MAX_CONVERT_DEPTH {
        return rpara;
    }
    rpara.para_shape_id = para.para_shape_id;
    rpara.style_id = para.style_id.min(u16::from(u8::MAX)) as u8;
    if para.page_break {
        rpara.column_type = rm::paragraph::ColumnBreakType::Page;
    } else if para.column_break {
        rpara.column_type = rm::paragraph::ColumnBreakType::Column;
    }

    let mut text = String::new();
    let mut char_offsets: Vec<u32> = Vec::new();
    let mut char_shapes: Vec<rm::paragraph::CharShapeRef> = Vec::new();
    let mut utf16_pos: u32 = 0;
    let mut char_count: usize = 0;

    let push_cs = |cs_list: &mut Vec<rm::paragraph::CharShapeRef>, pos: u32, cs_id: u16| {
        if cs_list
            .last()
            .is_none_or(|last| last.char_shape_id != u32::from(cs_id))
        {
            cs_list.push(rm::paragraph::CharShapeRef {
                start_pos: pos,
                char_shape_id: u32::from(cs_id),
            });
        }
    };

    if let Some(headers) = extra_headers {
        for h in headers {
            let mut rh = rm::header_footer::Header::default();
            rh.apply_to = apply_to_rhwp(h.target);
            rh.paragraphs = h
                .paragraphs
                .iter()
                .map(|p| convert_paragraph_to_rhwp(p, None, None, ctx, depth + 1))
                .collect();
            rpara
                .controls
                .push(rm::control::Control::Header(Box::new(rh)));
            utf16_pos = utf16_pos.saturating_add(8);
        }
    }
    if let Some(footers) = extra_footers {
        for f in footers {
            let mut rf = rm::header_footer::Footer::default();
            rf.apply_to = apply_to_rhwp(f.target);
            rf.paragraphs = f
                .paragraphs
                .iter()
                .map(|p| convert_paragraph_to_rhwp(p, None, None, ctx, depth + 1))
                .collect();
            rpara
                .controls
                .push(rm::control::Control::Footer(Box::new(rf)));
            utf16_pos = utf16_pos.saturating_add(8);
        }
    }

    for run in &para.runs {
        if !run.text.is_empty() {
            push_cs(&mut char_shapes, utf16_pos, run.char_shape_id);
            for ch in run.text.chars() {
                char_offsets.push(utf16_pos);
                text.push(ch);
                let step = if ch == '\t' { 8 } else { ch.len_utf16() as u32 };
                utf16_pos = utf16_pos.saturating_add(step);
                char_count = char_count.saturating_add(1);
            }
        }
        if let Some(ctrl) = &run.control {
            push_cs(&mut char_shapes, utf16_pos, run.char_shape_id);
            match ctrl {
                InlineControl::Table(tbl) => {
                    rpara.controls.push(rm::control::Control::Table(Box::new(
                        convert_table_to_rhwp(tbl, ctx, depth + 1),
                    )));
                    utf16_pos = utf16_pos.saturating_add(8);
                }
                InlineControl::Picture(pic) => {
                    let mut rpic = rm::image::Picture::default();
                    rpic.image_attr.bin_data_id = pic.bin_item_id;
                    rpic.common.width = pic.width.0.max(0) as u32;
                    rpic.common.height = pic.height.0.max(0) as u32;
                    rpic.common.treat_as_char = pic.treat_as_char;
                    rpic.common.text_wrap = wrap_to_rhwp(pic.wrap_mode);
                    rpic.common.description = pic.alt_text.clone();
                    rpara
                        .controls
                        .push(rm::control::Control::Picture(Box::new(rpic)));
                    utf16_pos = utf16_pos.saturating_add(8);
                }
                InlineControl::Equation(eq) => {
                    let mut req = rm::control::Equation::default();
                    req.script = eq.script.clone();
                    req.font_size = eq.base_size.0.max(100) as u32;
                    req.color = eq.color.to_hwp_bgr();
                    req.common.width = eq.width.0.max(0) as u32;
                    req.common.height = eq.height.0.max(0) as u32;
                    req.common.treat_as_char = eq.treat_as_char;
                    rpara
                        .controls
                        .push(rm::control::Control::Equation(Box::new(req)));
                    utf16_pos = utf16_pos.saturating_add(8);
                }
                InlineControl::Footnote(fn_obj) => {
                    let paras: Vec<rm::paragraph::Paragraph> = fn_obj
                        .paragraphs
                        .iter()
                        .map(|p| convert_paragraph_to_rhwp(p, None, None, ctx, depth + 1))
                        .collect();
                    if fn_obj.is_endnote {
                        let mut en = rm::footnote::Endnote::default();
                        en.number = fn_obj.number;
                        en.paragraphs = paras;
                        rpara
                            .controls
                            .push(rm::control::Control::Endnote(Box::new(en)));
                    } else {
                        let mut f = rm::footnote::Footnote::default();
                        f.number = fn_obj.number;
                        f.paragraphs = paras;
                        rpara
                            .controls
                            .push(rm::control::Control::Footnote(Box::new(f)));
                    }
                    utf16_pos = utf16_pos.saturating_add(8);
                }
                InlineControl::TextBox(tb) => {
                    let mut rect = rm::shape::RectangleShape::default();
                    rect.common.width = tb.width.0.max(0) as u32;
                    rect.common.height = tb.height.0.max(0) as u32;
                    rect.common.treat_as_char = tb.treat_as_char;
                    rect.common.text_wrap = wrap_to_rhwp(tb.wrap_mode);
                    let mut rtb = rm::shape::TextBox::default();
                    if tb.border_fill_id != 1 {
                        let [lo, hi] = tb.border_fill_id.to_le_bytes();
                        rtb.raw_list_header_extra =
                            vec![b'C', b'O', b'B', b'F', lo, hi, 0, 0, 0, 0, 0, 0, 0];
                    }
                    rtb.paragraphs = tb
                        .paragraphs
                        .iter()
                        .map(|p| convert_paragraph_to_rhwp(p, None, None, ctx, depth + 1))
                        .collect();
                    rect.drawing.text_box = Some(rtb);
                    rpara.controls.push(rm::control::Control::Shape(Box::new(
                        rm::shape::ShapeObject::Rectangle(rect),
                    )));
                    utf16_pos = utf16_pos.saturating_add(8);
                }
                InlineControl::Shape(sh) => {
                    let mut drawing = rm::shape::DrawingObjAttr::default();
                    drawing.border_line.color = sh.stroke_color.to_hwp_bgr();
                    drawing.border_line.width = sh.stroke_width.0;
                    if let Some(fc) = sh.fill_color {
                        drawing.fill.fill_type = rm::style::FillType::Solid;
                        drawing.fill.solid = Some(rm::style::SolidFill {
                            background_color: fc.to_hwp_bgr(),
                            pattern_color: 0,
                            pattern_type: -1,
                        });
                    }
                    if !sh.paragraphs.is_empty() {
                        let mut rtb = rm::shape::TextBox::default();
                        rtb.paragraphs = sh
                            .paragraphs
                            .iter()
                            .map(|p| convert_paragraph_to_rhwp(p, None, None, ctx, depth + 1))
                            .collect();
                        drawing.text_box = Some(rtb);
                    }
                    let mut common = rm::shape::CommonObjAttr::default();
                    common.width = sh.width.0.max(0) as u32;
                    common.height = sh.height.0.max(0) as u32;
                    common.horizontal_offset = sh.x_offset.0.max(0) as u32;
                    common.vertical_offset = sh.y_offset.0.max(0) as u32;
                    common.treat_as_char = sh.treat_as_char;
                    common.text_wrap = wrap_to_rhwp(sh.wrap_mode);
                    let rshape = match sh.kind {
                        ShapeKind::Line => {
                            let mut l = rm::shape::LineShape::default();
                            l.common = common;
                            l.drawing = drawing;
                            if let Some((x, y)) = sh.points.first() {
                                l.start = rm::Point { x: x.0, y: y.0 };
                            }
                            if let Some((x, y)) = sh.points.get(1) {
                                l.end = rm::Point { x: x.0, y: y.0 };
                            }
                            rm::shape::ShapeObject::Line(l)
                        }
                        ShapeKind::Ellipse => {
                            let mut e = rm::shape::EllipseShape::default();
                            e.common = common;
                            e.drawing = drawing;
                            rm::shape::ShapeObject::Ellipse(e)
                        }
                        ShapeKind::Polygon => {
                            let mut p = rm::shape::PolygonShape::default();
                            p.common = common;
                            p.drawing = drawing;
                            p.points = sh
                                .points
                                .iter()
                                .map(|(x, y)| rm::Point { x: x.0, y: y.0 })
                                .collect();
                            rm::shape::ShapeObject::Polygon(p)
                        }
                        ShapeKind::Arc => {
                            let mut a = rm::shape::ArcShape::default();
                            a.common = common;
                            a.drawing = drawing;
                            rm::shape::ShapeObject::Arc(a)
                        }
                        ShapeKind::Curve => {
                            let mut c = rm::shape::CurveShape::default();
                            c.common = common;
                            c.drawing = drawing;
                            c.points = sh
                                .points
                                .iter()
                                .map(|(x, y)| rm::Point { x: x.0, y: y.0 })
                                .collect();
                            rm::shape::ShapeObject::Curve(c)
                        }
                        ShapeKind::Rectangle => {
                            let mut r = rm::shape::RectangleShape::default();
                            r.common = common;
                            r.drawing = drawing;
                            rm::shape::ShapeObject::Rectangle(r)
                        }
                    };
                    rpara
                        .controls
                        .push(rm::control::Control::Shape(Box::new(rshape)));
                    utf16_pos = utf16_pos.saturating_add(8);
                }
                InlineControl::Chart(ch) => {
                    let ooxml = crate::hwp_engine::chart::chart_ooxml(ch);
                    if ctx.is_hwpx {
                        ctx.next_chart_id = ctx.next_chart_id.saturating_add(1);
                        let n = ctx.next_chart_id;
                        let bin_id = 60_000u16.saturating_add(n);
                        let mut ole = rm::shape::OleShape::default();
                        ole.common.width = ch.width.0.max(0) as u32;
                        ole.common.height = ch.height.0.max(0) as u32;
                        ole.extent_x = ch.width.0.max(0);
                        ole.extent_y = ch.height.0.max(0);
                        ole.bin_data_id = u32::from(bin_id);
                        ole.chart_id_ref = Some(format!("Chart/chart{n}.xml"));
                        ctx.chart_bins.push(rm::bin_data::BinDataContent {
                            id: bin_id,
                            data: rm::bin_data::BinDataBytes::Loaded(ooxml),
                            extension: "ooxml_chart".to_string(),
                        });
                        rpara.controls.push(rm::control::Control::Shape(Box::new(
                            rm::shape::ShapeObject::Ole(Box::new(ole)),
                        )));
                    } else {
                        let mut rch = rm::shape::ChartShape::default();
                        rch.common.width = ch.width.0.max(0) as u32;
                        rch.common.height = ch.height.0.max(0) as u32;
                        rch.chart_type = match ch.kind {
                            ChartKind::Bar => rm::shape::ChartType::Bar,
                            ChartKind::Line => rm::shape::ChartType::Line,
                            ChartKind::Pie => rm::shape::ChartType::Pie,
                            ChartKind::Column => rm::shape::ChartType::Column,
                        };
                        if !ch.title.is_empty() {
                            rch.title = Some(ch.title.clone());
                        }
                        if !ch.categories.is_empty() {
                            rch.x_axis = Some(rm::shape::Axis {
                                labels: ch.categories.clone(),
                                ..rm::shape::Axis::default()
                            });
                        }
                        rch.series = ch
                            .series
                            .iter()
                            .map(|s| rm::shape::DataSeries {
                                name: s.name.clone(),
                                values: s.values.clone(),
                                categories: ch.categories.clone(),
                                color: s.color.map(|c| {
                                    ((c.r as u32) << 16) | ((c.g as u32) << 8) | (c.b as u32)
                                }),
                            })
                            .collect();
                        rch.raw_chart_data = ooxml;
                        rpara.controls.push(rm::control::Control::Shape(Box::new(
                            rm::shape::ShapeObject::Chart(Box::new(rch)),
                        )));
                    }
                    utf16_pos = utf16_pos.saturating_add(8);
                }
                InlineControl::Field(fld) => {
                    let mut rfld = rm::control::Field::default();
                    if !fld.name.is_empty() {
                        rfld.ctrl_data_name = Some(fld.name.clone());
                    }
                    match &fld.kind {
                        FieldKind::PageNum => {
                            let encoded =
                                serde_json::to_string(&(&fld.name, &fld.instruction, &fld.text))
                                    .unwrap_or_else(|_| "[\"\",\"PAGE\",\"\"]".to_string());
                            if ctx.is_hwpx {
                                rfld.field_type = rm::control::FieldType::Unknown;
                                rfld.raw_type = Some("PAGE_NUM".to_string());
                            } else {
                                rfld.field_type = rm::control::FieldType::ClickHere;
                            }
                            rfld.command = format!("__CO_PAGENUMJ__|{encoded}");
                        }
                        other => {
                            rfld.field_type = match other {
                                FieldKind::ClickHere => rm::control::FieldType::ClickHere,
                                FieldKind::Hyperlink => rm::control::FieldType::Hyperlink,
                                FieldKind::Bookmark => rm::control::FieldType::Bookmark,
                                FieldKind::Formula => rm::control::FieldType::Formula,
                                FieldKind::Date => rm::control::FieldType::Date,
                                FieldKind::Unknown(s) if s.eq_ignore_ascii_case("FILENAME") => {
                                    rm::control::FieldType::Path
                                }
                                _ => rm::control::FieldType::Unknown,
                            };
                            let raw_tag = match other {
                                FieldKind::Unknown(raw) => raw.as_str(),
                                _ => "",
                            };
                            if !raw_tag.is_empty() {
                                rfld.raw_type = Some(raw_tag.to_string());
                            }
                            if fld.name.is_empty()
                                && fld.instruction.is_empty()
                                && fld.text.is_empty()
                                && raw_tag.is_empty()
                            {
                                rfld.command = fld.command.clone();
                            } else {
                                let encoded = serde_json::to_string(&(
                                    &fld.name,
                                    &fld.command,
                                    &fld.instruction,
                                    &fld.text,
                                    raw_tag,
                                ))
                                .unwrap_or_else(|_| "[\"\",\"\",\"\",\"\",\"\"]".to_string());
                                rfld.command = format!("__CO_FLDJ__|{encoded}");
                            }
                        }
                    }
                    rfld.ctrl_id = field_ctrl_id_for(rfld.field_type);
                    rfld.field_id = (rpara.controls.len() as u32).saturating_add(1);
                    let control_idx = rpara.controls.len();
                    let start_char_idx = char_count;
                    utf16_pos = utf16_pos.saturating_add(8); // FIELD_BEGIN
                    if !fld.text.is_empty() {
                        push_cs(&mut char_shapes, utf16_pos, run.char_shape_id);
                        for ch in fld.text.chars() {
                            char_offsets.push(utf16_pos);
                            text.push(ch);
                            let step = if ch == '\t' { 8 } else { ch.len_utf16() as u32 };
                            utf16_pos = utf16_pos.saturating_add(step);
                            char_count = char_count.saturating_add(1);
                        }
                    }
                    let end_char_idx = char_count;
                    utf16_pos = utf16_pos.saturating_add(8); // FIELD_END
                    rpara.controls.push(rm::control::Control::Field(rfld));
                    rpara.field_ranges.push(rm::paragraph::FieldRange {
                        start_char_idx,
                        end_char_idx,
                        control_idx,
                        end_field_id: 0,
                        inner_slot_count: 0,
                    });
                }
                InlineControl::Emf(emf) => {
                    let mut rpic = rm::image::Picture::default();
                    rpic.image_attr.bin_data_id = emf.bin_item_id;
                    rpic.common.width = emf.width.0.max(0) as u32;
                    rpic.common.height = emf.height.0.max(0) as u32;
                    rpara
                        .controls
                        .push(rm::control::Control::Picture(Box::new(rpic)));
                    utf16_pos = utf16_pos.saturating_add(8);
                }
                InlineControl::Tab => {
                    char_offsets.push(utf16_pos);
                    text.push('\t');
                    utf16_pos = utf16_pos.saturating_add(8);
                    char_count = char_count.saturating_add(1);
                }
                InlineControl::LineBreak => {
                    char_offsets.push(utf16_pos);
                    text.push('\n');
                    utf16_pos = utf16_pos.saturating_add(1);
                    char_count = char_count.saturating_add(1);
                }
                InlineControl::PageBreak => {
                    rpara.column_type = rm::paragraph::ColumnBreakType::Page;
                }
                InlineControl::ColumnBreak => {
                    rpara.column_type = rm::paragraph::ColumnBreakType::Column;
                }
            }
        }
    }

    if char_shapes.is_empty() {
        char_shapes.push(rm::paragraph::CharShapeRef {
            start_pos: 0,
            char_shape_id: 0,
        });
    }
    rpara.text = text;
    rpara.char_offsets = char_offsets;
    rpara.char_count = utf16_pos.saturating_add(1);
    rpara.char_shapes = char_shapes;
    rpara
}

/// Converts ConsorsOffice's `Document` IR into an `rhwp::model::Document` ready for serialization
/// or `rhwp` rendering.
pub fn to_rhwp_document(src: &Document) -> rm::document::Document {
    to_rhwp_document_for_format(src, matches!(src.format, DocumentFormat::Hwpx))
}

/// Converts ConsorsOffice's `Document` IR into an `rhwp::model::Document` tailored for HWPX or HWP5.
pub fn to_rhwp_document_for_format(src: &Document, is_hwpx: bool) -> rm::document::Document {
    let mut ctx = RhwpExportCtx {
        is_hwpx,
        next_chart_id: 0,
        chart_bins: Vec::new(),
    };
    let mut rdoc = rm::document::Document::default();
    rdoc.header.version = rm::document::HwpVersion {
        major: src.version.major.max(5),
        minor: src.version.minor,
        build: src.version.build,
        revision: src.version.revision,
    };
    rdoc.header.compressed = true;
    rdoc.is_hwpx_variant = src.format == DocumentFormat::Hwpx;
    rdoc.doc_properties.section_count = src.sections.len().max(1) as u16;
    rdoc.doc_properties.page_start_num = 1;
    rdoc.doc_properties.footnote_start_num = 1;
    rdoc.doc_properties.endnote_start_num = 1;
    rdoc.doc_properties.picture_start_num = 1;
    rdoc.doc_properties.table_start_num = 1;
    rdoc.doc_properties.equation_start_num = 1;

    // 7 script buckets populated identically so all font_ids resolve cleanly.
    let font_list: Vec<rm::style::Font> = if src.doc_info.fonts.is_empty() {
        vec![rm::style::Font {
            name: "함초롬바탕".to_string(),
            ..rm::style::Font::default()
        }]
    } else {
        src.doc_info
            .fonts
            .iter()
            .map(|f| rm::style::Font {
                name: f.name.clone(),
                alt_name: f.alternate.clone(),
                ..rm::style::Font::default()
            })
            .collect()
    };
    rdoc.doc_info.font_faces = vec![font_list; 7];

    rdoc.doc_info.char_shapes = if src.doc_info.char_shapes.is_empty() {
        vec![rm::style::CharShape::default()]
    } else {
        src.doc_info
            .char_shapes
            .iter()
            .map(|cs| {
                let mut rcs = rm::style::CharShape::default();
                rcs.font_ids = cs.font_ids;
                rcs.base_size = cs.base_size.0;
                rcs.bold = cs.bold;
                rcs.italic = cs.italic;
                rcs.underline_type = match cs.underline {
                    UnderlineKind::None => rm::style::UnderlineType::None,
                    UnderlineKind::Bottom => rm::style::UnderlineType::Bottom,
                    UnderlineKind::Top => rm::style::UnderlineType::Top,
                    UnderlineKind::Center => rm::style::UnderlineType::Center,
                };
                rcs.strikethrough = cs.strikeout;
                rcs.outline_type = cs.outline_type as u8;
                rcs.shadow_type = cs.shadow_type as u8;
                rcs.shadow_offset_x = cs.shadow_offset_x;
                rcs.shadow_offset_y = cs.shadow_offset_y;
                rcs.shadow_color = cs.shadow_color.to_hwp_bgr();
                rcs.emboss = cs.emboss;
                rcs.engrave = cs.engrave;
                rcs.superscript = cs.superscript;
                rcs.subscript = cs.subscript;
                rcs.text_color = cs.text_color.to_hwp_bgr();
                rcs.shade_color = cs
                    .shade_color
                    .map(ColorRef::to_hwp_bgr)
                    .unwrap_or(0xFFFF_FFFF);
                rcs.underline_color = cs.underline_color.to_hwp_bgr();
                rcs.strike_color = cs.strikeout_color.to_hwp_bgr();
                rcs.underline_shape = cs.underline_shape as u8;
                rcs.strike_shape = cs.strikeout_shape as u8;
                rcs.emphasis_dot = cs.sym_mark as u8;
                rcs.ratios = cs.ratios;
                rcs.spacings = cs.spacings;
                rcs.relative_sizes = cs.rel_sizes;
                rcs.char_offsets = cs.char_offsets;
                rcs.use_font_space = cs.use_font_space;
                rcs.kerning = cs.use_kerning;
                rcs.border_fill_id = cs.border_fill_id.unwrap_or(0);
                rcs
            })
            .collect()
    };

    rdoc.doc_info.para_shapes = if src.doc_info.para_shapes.is_empty() {
        vec![rm::style::ParaShape::default()]
    } else {
        src.doc_info
            .para_shapes
            .iter()
            .map(|ps| {
                let mut rps = rm::style::ParaShape::default();
                rps.alignment = match ps.alignment {
                    Alignment::Justify => rm::style::Alignment::Justify,
                    Alignment::Left => rm::style::Alignment::Left,
                    Alignment::Right => rm::style::Alignment::Right,
                    Alignment::Center => rm::style::Alignment::Center,
                    Alignment::Distribute => rm::style::Alignment::Distribute,
                    Alignment::DistributeSpace => rm::style::Alignment::Split,
                };
                rps.margin_left = ps.margin_left.0;
                rps.margin_right = ps.margin_right.0;
                rps.indent = ps.indent.0;
                rps.spacing_before = ps.space_before.0;
                rps.spacing_after = ps.space_after.0;
                rps.line_spacing_type = match ps.line_spacing_kind {
                    LineSpacingKind::Percent => rm::style::LineSpacingType::Percent,
                    LineSpacingKind::Fixed => rm::style::LineSpacingType::Fixed,
                    LineSpacingKind::BetweenLines => rm::style::LineSpacingType::SpaceOnly,
                    LineSpacingKind::AtLeast => rm::style::LineSpacingType::Minimum,
                };
                rps.line_spacing = ps.line_spacing_value;
                rps.line_spacing_v2 = ps.line_spacing_value.max(0) as u32;
                rps.tab_def_id = ps.tab_def_id;
                rps.border_fill_id = ps.border_fill_id;
                rps.numbering_id = ps.heading_id;
                rps.para_level = ps.heading_level;
                rps.head_type = match ps.heading_kind {
                    HeadingKind::None => rm::style::HeadType::None,
                    HeadingKind::Outline => rm::style::HeadType::Outline,
                    HeadingKind::Number => rm::style::HeadType::Number,
                    HeadingKind::Bullet => rm::style::HeadType::Bullet,
                };
                let mut attr1: u32 = 0;
                attr1 |= (rps.alignment as u32 & 0x07) << 2;
                let latin_unit: u32 = match ps.break_latin_word {
                    BreakLatinWord::KeepWord => 0,
                    BreakLatinWord::Hyphenation => 1,
                    BreakLatinWord::BreakWord => 2,
                };
                attr1 |= (latin_unit & 0x03) << 5;
                if matches!(ps.break_non_latin_word, BreakNonLatinWord::KeepWord) {
                    attr1 |= 1 << 8;
                }
                if ps.snap_to_grid {
                    attr1 |= 1 << 7;
                }
                attr1 |= (u32::from(ps.condense) & 0x7F) << 9;
                if ps.widow_orphan {
                    attr1 |= 1 << 16;
                }
                if ps.keep_with_next {
                    attr1 |= 1 << 17;
                }
                if ps.keep_lines_together {
                    attr1 |= 1 << 18;
                }
                if ps.page_break_before {
                    attr1 |= 1 << 19;
                }
                attr1 |= (u32::from(ps.vertical_align.to_hwp5()) & 0x03) << 20;
                if ps.font_line_height {
                    attr1 |= 1 << 22;
                }
                attr1 |= (rps.head_type as u32 & 0x03) << 23;
                attr1 |= (u32::from(ps.heading_level) & 0x07) << 25;
                if ps.border_connect {
                    attr1 |= 1 << 28;
                }
                if ps.border_ignore_margin {
                    attr1 |= 1 << 29;
                }
                rps.attr1 = attr1;
                let mut attr2: u32 = 0;
                if ps.single_line {
                    attr2 |= 2;
                }
                if ps.auto_space_ea_en {
                    attr2 |= 1 << 4;
                }
                if ps.auto_space_ea_num {
                    attr2 |= 1 << 5;
                }
                rps.attr2 = attr2;
                rps.border_spacing = [
                    ps.border_spacing
                        .left
                        .0
                        .clamp(i16::MIN as i32, i16::MAX as i32) as i16,
                    ps.border_spacing
                        .right
                        .0
                        .clamp(i16::MIN as i32, i16::MAX as i32) as i16,
                    ps.border_spacing
                        .top
                        .0
                        .clamp(i16::MIN as i32, i16::MAX as i32) as i16,
                    ps.border_spacing
                        .bottom
                        .0
                        .clamp(i16::MIN as i32, i16::MAX as i32) as i16,
                ];
                rps
            })
            .collect()
    };

    rdoc.doc_info.border_fills = if src.doc_info.border_fills.is_empty() {
        vec![rm::style::BorderFill::default()]
    } else {
        src.doc_info
            .border_fills
            .iter()
            .map(|bf| {
                let mk = |e: &BorderEdge| rm::style::BorderLine {
                    line_type: border_line_to_rhwp(e.kind),
                    width: border_width_to_code(e.width),
                    color: e.color.to_hwp_bgr(),
                };
                let mut rbf = rm::style::BorderFill::default();
                rbf.borders = [mk(&bf.left), mk(&bf.right), mk(&bf.top), mk(&bf.bottom)];
                if let Some(bg) = bf.background_color {
                    rbf.fill.fill_type = rm::style::FillType::Solid;
                    rbf.fill.solid = Some(rm::style::SolidFill {
                        background_color: bg.to_hwp_bgr(),
                        pattern_color: 0,
                        pattern_type: -1,
                    });
                }
                rbf
            })
            .collect()
    };

    rdoc.doc_info.tab_defs = if src.doc_info.tab_defs.is_empty() {
        vec![rm::style::TabDef::default()]
    } else {
        src.doc_info
            .tab_defs
            .iter()
            .map(|td| {
                let mut rtd = rm::style::TabDef::default();
                rtd.auto_tab_left = td.auto_tab_left;
                rtd.auto_tab_right = td.auto_tab_right;
                rtd.tabs = td
                    .stops
                    .iter()
                    .map(|s| rm::style::TabItem {
                        position: s.position.0.max(0) as u32,
                        tab_type: match s.align {
                            TabAlign::Left => 0,
                            TabAlign::Right => 1,
                            TabAlign::Center => 2,
                            TabAlign::Decimal => 3,
                        },
                        fill_type: s.leader.to_hwp5(),
                    })
                    .collect();
                rtd
            })
            .collect()
    };

    rdoc.doc_info.styles = if src.doc_info.styles.is_empty() {
        vec![rm::style::Style {
            local_name: "바탕글".to_string(),
            english_name: "Normal".to_string(),
            ..rm::style::Style::default()
        }]
    } else {
        src.doc_info
            .styles
            .iter()
            .map(|st| rm::style::Style {
                local_name: st.name.clone(),
                english_name: st.english_name.clone(),
                para_shape_id: st.para_shape_id,
                char_shape_id: st.char_shape_id,
                ..rm::style::Style::default()
            })
            .collect()
    };

    rdoc.doc_info.numberings = src
        .doc_info
        .numberings
        .iter()
        .map(|n| {
            let mut rn = rm::style::Numbering::default();
            rn.start_number = n.start;
            for (idx, fmt) in n.formats.iter().take(rn.level_formats.len()).enumerate() {
                rn.level_formats[idx] = fmt.clone();
            }
            for (idx, &nf) in n.number_formats.iter().take(rn.heads.len()).enumerate() {
                rn.heads[idx].number_format = nf;
                rn.heads[idx].attr =
                    (rn.heads[idx].attr & !(0x0F << 5)) | ((u32::from(nf) & 0x0F) << 5);
            }
            rn
        })
        .collect();

    rdoc.doc_info.bullets = src
        .doc_info
        .bullets
        .iter()
        .map(|b| {
            let mut rb = rm::style::Bullet::default();
            rb.bullet_char = b.glyph;
            rb
        })
        .collect();

    let mut existing_bin_ids: std::collections::BTreeSet<u16> = std::collections::BTreeSet::new();
    for item in &src.doc_info.bin_data {
        existing_bin_ids.insert(item.id);
        let ext = if item.ext.is_empty() {
            "png".to_string()
        } else {
            item.ext.clone()
        };
        rdoc.doc_info.bin_data_list.push(rm::bin_data::BinData {
            attr: 0x0001, // BinDataType::Embedding
            storage_id: item.id,
            extension: Some(ext.clone()),
            data_type: rm::bin_data::BinDataType::Embedding,
            ..rm::bin_data::BinData::default()
        });
        rdoc.bin_data_content.push(rm::bin_data::BinDataContent {
            id: item.id,
            data: rm::bin_data::BinDataBytes::Loaded(item.data.clone()),
            extension: ext,
        });
    }
    let mut referenced_bin_ids: std::collections::BTreeSet<u16> = std::collections::BTreeSet::new();
    for sec in &src.sections {
        for p in &sec.paragraphs {
            collect_referenced_bin_ids_in_para(p, &mut referenced_bin_ids, 0);
        }
        for hf in sec.headers.iter().chain(sec.footers.iter()) {
            for p in &hf.paragraphs {
                collect_referenced_bin_ids_in_para(p, &mut referenced_bin_ids, 0);
            }
        }
    }
    for id in referenced_bin_ids {
        if existing_bin_ids.contains(&id) {
            continue;
        }
        rdoc.doc_info.bin_data_list.push(rm::bin_data::BinData {
            attr: 0x0001, // BinDataType::Embedding
            storage_id: id,
            extension: Some("png".to_string()),
            data_type: rm::bin_data::BinDataType::Embedding,
            ..rm::bin_data::BinData::default()
        });
        rdoc.bin_data_content.push(rm::bin_data::BinDataContent {
            id,
            data: rm::bin_data::BinDataBytes::Loaded(Vec::new()),
            extension: "png".to_string(),
        });
    }

    for sec in &src.sections {
        let mut rsec = rm::document::Section::default();
        rsec.section_def.page_def = rm::page::PageDef {
            width: sec.page_def.width.0.max(0) as u32,
            height: sec.page_def.height.0.max(0) as u32,
            margin_left: sec.page_def.margins.left.0.max(0) as u32,
            margin_right: sec.page_def.margins.right.0.max(0) as u32,
            margin_top: sec.page_def.margins.top.0.max(0) as u32,
            margin_bottom: sec.page_def.margins.bottom.0.max(0) as u32,
            margin_header: sec.page_def.header_margin.0.max(0) as u32,
            margin_footer: sec.page_def.footer_margin.0.max(0) as u32,
            margin_gutter: sec.page_def.gutter.0.max(0) as u32,
            landscape: sec.page_def.landscape,
            ..rm::page::PageDef::default()
        };
        rsec.section_def.text_direction = match sec.vertical_mode {
            VerticalTextMode::Horizontal => 0,
            VerticalTextMode::VerticalRotateLatin => 1,
            VerticalTextMode::VerticalUprightLatin => 2,
        };
        rsec.section_def.page_num = sec.page_start_number.min(u32::from(u16::MAX)) as u16;
        rsec.section_def.outline_numbering_id = sec.outline_numbering_id;
        let paras = if sec.paragraphs.is_empty() {
            vec![Paragraph::default()]
        } else {
            sec.paragraphs.clone()
        };
        for (p_idx, p) in paras.iter().enumerate() {
            let mut rp = if p_idx == 0 {
                convert_paragraph_to_rhwp(p, Some(&sec.headers), Some(&sec.footers), &mut ctx, 0)
            } else {
                convert_paragraph_to_rhwp(p, None, None, &mut ctx, 0)
            };
            if p_idx == 0 {
                if let Some(pn) = &sec.page_number {
                    if pn.position != 0 {
                        let side_ch = pn
                            .side_char
                            .as_deref()
                            .and_then(|s| s.chars().next())
                            .unwrap_or(if pn.dash { '-' } else { '\0' });
                        let pnp = rm::control::PageNumberPos {
                            format: pn.format,
                            position: pn.position,
                            user_symbol: '\0',
                            prefix_char: side_ch,
                            suffix_char: side_ch,
                            dash_char: if pn.dash { '-' } else { '\0' },
                        };
                        rp.controls
                            .insert(0, rm::control::Control::PageNumberPos(pnp));
                        for off in &mut rp.char_offsets {
                            *off = off.saturating_add(8);
                        }
                        for fr in &mut rp.field_ranges {
                            fr.control_idx = fr.control_idx.saturating_add(1);
                        }
                        rp.char_count = rp.char_count.saturating_add(8);
                    }
                }
            }
            if let Some((col_def, col_type)) = sec.column_def_breaks.get(&p_idx) {
                let mut cd = rm::page::ColumnDef::default();
                cd.column_count = col_def.count.max(1);
                cd.column_type = match col_type {
                    1 => rm::page::ColumnType::Distribute,
                    2 => rm::page::ColumnType::Parallel,
                    _ => rm::page::ColumnType::Normal,
                };
                cd.spacing = col_def.gap.0.clamp(i16::MIN as i32, i16::MAX as i32) as i16;
                cd.same_width = col_def.same_width;
                cd.separator_type = u8::from(col_def.separator_line);
                rp.controls.insert(0, rm::control::Control::ColumnDef(cd));
                for off in &mut rp.char_offsets {
                    *off = off.saturating_add(8);
                }
                for fr in &mut rp.field_ranges {
                    fr.control_idx = fr.control_idx.saturating_add(1);
                }
                rp.char_count = rp.char_count.saturating_add(8);
            } else if p_idx == 0 && sec.column_def.count > 1 {
                let mut cd = rm::page::ColumnDef::default();
                cd.column_count = sec.column_def.count;
                cd.spacing = sec.column_def.gap.0.clamp(i16::MIN as i32, i16::MAX as i32) as i16;
                cd.same_width = sec.column_def.same_width;
                cd.separator_type = u8::from(sec.column_def.separator_line);
                rp.controls.insert(0, rm::control::Control::ColumnDef(cd));
                for off in &mut rp.char_offsets {
                    *off = off.saturating_add(8);
                }
                for fr in &mut rp.field_ranges {
                    fr.control_idx = fr.control_idx.saturating_add(1);
                }
                rp.char_count = rp.char_count.saturating_add(8);
            }
            rsec.paragraphs.push(rp);
        }
        rdoc.sections.push(rsec);
    }
    if rdoc.sections.is_empty() {
        rdoc.sections.push(rm::document::Section::default());
    }
    rdoc.bin_data_content.extend(ctx.chart_bins);

    if !src.summary.title.is_empty()
        || !src.summary.subject.is_empty()
        || !src.summary.author.is_empty()
        || !src.summary.keywords.is_empty()
        || !src.summary.created.is_empty()
        || !src.summary.modified.is_empty()
    {
        let payload = SummaryStreamPayload {
            title: src.summary.title.clone(),
            subject: src.summary.subject.clone(),
            author: src.summary.author.clone(),
            keywords: src.summary.keywords.clone(),
            created: src.summary.created.clone(),
            modified: src.summary.modified.clone(),
        };
        if let Ok(bytes) = serde_json::to_vec(&payload) {
            if bytes.len() <= MAX_SUMMARY_STREAM_BYTES {
                rdoc.extra_streams
                    .push((SUMMARY_STREAM_PATH.to_string(), bytes));
            }
        }
    }

    rdoc
}
