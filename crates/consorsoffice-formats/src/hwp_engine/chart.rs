//! Chart data enumeration, editing address and export for the native HWP session.
//!
//! `hwp2x` 0.5.8 stores a legacy chart as `InlineControl::Chart(ChartObject)` and writes it
//! back as:
//! - HWPX: `Chart/chartN.xml` synthesized from the `ChartObject` without categories and always
//!   as a column bar chart (`serializer/hwpx/shapes.rs::synthesize_ooxml_chart`), and
//! - HWP 5.0: a `CHART_DATA` (0x5F) record holding `serde_json` bytes of the `ChartObject`
//!   (`serializer/hwp5/shapes.rs::encode_legacy_chart`), while the parser only interprets that
//!   record as OOXML `<c:chartSpace>` XML (`parser/hwp5/shapes.rs`).
//!
//! To make a chart edit survive an export/reopen round-trip this module rewrites the exported
//! bytes with an OOXML chart built from the current `ChartObject` (categories, series names,
//! values, title and kind). The engine's public editing command (`EditCommand::UpdateChart`)
//! has no chart-kind field and only resolves top-level body paragraphs, so nested charts and
//! kind changes are applied to the live document through a document address and this module's
//! export replacement path carries the edited model across export.

use crate::hwp_engine::rhwp_compat::model::{
    ChartKind, ChartObject, Document, FootnoteObject, InlineControl, Paragraph, ShapeObject, Table,
    TextBoxObject,
};
use crate::hwp_engine::rhwp_compat::ColorRef;
use aes::cipher::{BlockCipherDecrypt, BlockCipherEncrypt, KeyInit};
use aes::Aes128;
use serde::Serialize;

use crate::hwp_engine::hwp5::Hwp5Codec;
use crate::hwp_engine::MAX_HWP_ENTRY_BYTES;
use crate::{ConsorsOfficeError, ZipArchiveCodec, ZipSecurityPolicy};

/// HWP 5.0 `BodyText` record tag for a legacy chart payload (`tags::CHART_DATA`).
const HWP5_TAG_CHART_DATA: u16 = 0x5F;
/// HWP 5.0 `ViewText` header record tag (`tags::DISTRIBUTE_DOC_DATA`).
const HWP5_TAG_DISTRIBUTE_DOC_DATA: u16 = 0x1C;
/// Header/footer charts have no body paragraph anchor in the current document model.
const HEADER_FOOTER_ROOT_PARAGRAPH: usize = u32::MAX as usize;

/// One descent step from the body paragraph into a nested paragraph that holds a chart.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HwpChartContainerRef {
    /// `tableCell` | `textbox` | `header` | `footer` | `footnote` | `endnote`.
    pub kind: &'static str,
    /// Ordinal of the enclosing control inside its paragraph.
    pub control: usize,
    /// Paragraph index inside the enclosing container.
    pub paragraph: usize,
    /// Linear `row * col_count + col` cell index for `tableCell` steps.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cell: Option<usize>,
}

/// Document-order chart address shared with the studio selection cache.
///
/// `paragraph` is the root body paragraph that owns the container (or the header/footer
/// sentinel) and `control` is the chart ordinal inside the chart's own paragraph. `container`
/// is empty for a chart in a top-level body paragraph.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HwpChartRef {
    pub index: usize,
    pub section: usize,
    pub paragraph: usize,
    pub control: usize,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub container: Vec<HwpChartContainerRef>,
}

/// Formats a chart value without trailing zeros so an untouched number keeps a stable spelling.
pub(crate) fn format_chart_number(value: f64) -> String {
    if !value.is_finite() {
        return "0".to_string();
    }
    if value.fract() == 0.0 && value.abs() < 1e15 {
        format!("{}", value as i64)
    } else {
        let mut text = format!("{value}");
        if text.contains('.') {
            while text.ends_with('0') {
                text.pop();
            }
            if text.ends_with('.') {
                text.pop();
            }
        }
        text
    }
}

/// Stable kind token shared with `getChartData` (`column`, `bar`, `line`, `pie`).
pub(crate) fn chart_kind_name(kind: ChartKind) -> &'static str {
    match kind {
        ChartKind::Column => "column",
        ChartKind::Bar => "bar",
        ChartKind::Line => "line",
        ChartKind::Pie => "pie",
    }
}

/// Parses the studio kind token; unknown spellings stay `None` so callers fail closed.
pub(crate) fn parse_chart_kind(raw: &str) -> Option<ChartKind> {
    match raw.to_ascii_lowercase().as_str() {
        "column" | "col" => Some(ChartKind::Column),
        "bar" => Some(ChartKind::Bar),
        "line" => Some(ChartKind::Line),
        "pie" => Some(ChartKind::Pie),
        _ => None,
    }
}

fn xml_escape(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for ch in text.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&apos;"),
            _ => out.push(ch),
        }
    }
    out
}

fn plot_tag(kind: ChartKind) -> (&'static str, &'static str, &'static str) {
    match kind {
        ChartKind::Column => ("barChart", "<c:barDir val=\"col\"/>", ""),
        ChartKind::Bar => ("barChart", "<c:barDir val=\"bar\"/>", ""),
        ChartKind::Line => ("lineChart", "<c:grouping val=\"standard\"/>", ""),
        ChartKind::Pie => ("pieChart", "", "<c:varyColors val=\"1\"/>"),
    }
}

fn series_color_xml(color: Option<ColorRef>) -> String {
    let Some(color) = color else {
        return String::new();
    };
    format!(
        "<c:spPr><a:solidFill><a:srgbClr val=\"{:02X}{:02X}{:02X}\"/></a:solidFill></c:spPr>",
        color.r, color.g, color.b
    )
}

/// Builds a minimal OOXML `<c:chartSpace>` that `hwp2x`'s chart parser reads back into the same
/// categories, series names, values, title and plot family.
pub(crate) fn chart_ooxml(chart: &ChartObject) -> Vec<u8> {
    let mut xml = String::from(
        "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\n\
         <c:chartSpace xmlns:c=\"http://schemas.openxmlformats.org/drawingml/2006/chart\" \
         xmlns:a=\"http://schemas.openxmlformats.org/drawingml/2006/main\">\n  <c:chart>\n",
    );
    if !chart.title.is_empty() {
        xml.push_str(&format!(
            "    <c:title><c:tx><c:rich><a:bodyPr/><a:lstStyle/><a:p><a:r><a:t>{}</a:t></a:r></a:p></c:rich></c:tx></c:title>\n",
            xml_escape(&chart.title)
        ));
    }
    let (tag, prefix, slice) = plot_tag(chart.kind);
    xml.push_str(&format!("    <c:plotArea><c:{tag}>{prefix}{slice}\n"));
    for (index, series) in chart.series.iter().enumerate() {
        xml.push_str(&format!(
            "      <c:ser><c:idx val=\"{index}\"/><c:order val=\"{index}\"/>\
             <c:tx><c:v>{}</c:v></c:tx>{}\
             <c:cat><c:strLit><c:ptCount val=\"{}\"/>",
            xml_escape(&series.name),
            series_color_xml(series.color),
            chart.categories.len()
        ));
        for (point, label) in chart.categories.iter().enumerate() {
            xml.push_str(&format!(
                "<c:pt idx=\"{point}\"><c:v>{}</c:v></c:pt>",
                xml_escape(label)
            ));
        }
        xml.push_str(&format!(
            "</c:strLit></c:cat><c:val><c:numLit><c:formatCode>General</c:formatCode>\
             <c:ptCount val=\"{}\"/>",
            series.values.len()
        ));
        for (point, value) in series.values.iter().enumerate() {
            xml.push_str(&format!(
                "<c:pt idx=\"{point}\"><c:v>{}</c:v></c:pt>",
                format_chart_number(*value)
            ));
        }
        xml.push_str("</c:numLit></c:val></c:ser>\n");
    }
    xml.push_str(&format!("    </c:{tag}></c:plotArea>\n"));
    if !chart.series.is_empty() {
        xml.push_str("    <c:legend><c:legendPos val=\"r\"/><c:overlay val=\"0\"/></c:legend>\n");
    }
    xml.push_str("  </c:chart>\n</c:chartSpace>\n");
    xml.into_bytes()
}

/// Enumerates every chart in the exact order the HWPX serializer emits `Chart/chartN.xml`:
/// per section the headers, then the footers, then the body paragraphs; inside a paragraph
/// the runs in order with tables, text boxes, shape text and notes descended in place.
pub(crate) fn collect_chart_refs(doc: &Document) -> Vec<HwpChartRef> {
    let mut refs = Vec::new();
    walk_document_charts(doc, &mut |chart_ref, _| refs.push(chart_ref));
    refs
}

/// Collects charts in the order the HWPX serializer emits `Chart/chartN.xml` parts.
pub(crate) fn collect_charts_in_render_order(doc: &Document) -> Vec<ChartObject> {
    let mut charts = Vec::new();
    walk_document_charts(doc, &mut |_, chart: &ChartObject| {
        charts.push(chart.clone())
    });
    charts
}

fn walk_document_charts(doc: &Document, visit: &mut impl FnMut(HwpChartRef, &ChartObject)) {
    let mut next_index = 0usize;
    for (section_idx, section) in doc.sections.iter().enumerate() {
        for (hf_idx, header) in section.headers.iter().enumerate() {
            for (para_idx, para) in header.paragraphs.iter().enumerate() {
                let path = [HwpChartContainerRef {
                    kind: "header",
                    control: hf_idx,
                    paragraph: para_idx,
                    cell: None,
                }];
                walk_paragraph_charts(
                    para,
                    section_idx,
                    HEADER_FOOTER_ROOT_PARAGRAPH,
                    &path,
                    &mut next_index,
                    visit,
                );
            }
        }
        for (hf_idx, footer) in section.footers.iter().enumerate() {
            for (para_idx, para) in footer.paragraphs.iter().enumerate() {
                let path = [HwpChartContainerRef {
                    kind: "footer",
                    control: hf_idx,
                    paragraph: para_idx,
                    cell: None,
                }];
                walk_paragraph_charts(
                    para,
                    section_idx,
                    HEADER_FOOTER_ROOT_PARAGRAPH,
                    &path,
                    &mut next_index,
                    visit,
                );
            }
        }
        for (para_idx, para) in section.paragraphs.iter().enumerate() {
            walk_paragraph_charts(para, section_idx, para_idx, &[], &mut next_index, visit);
        }
    }
}

fn walk_paragraph_charts(
    paragraph: &Paragraph,
    section: usize,
    root_paragraph: usize,
    containers: &[HwpChartContainerRef],
    next_index: &mut usize,
    visit: &mut impl FnMut(HwpChartRef, &ChartObject),
) {
    let mut table_ord = 0usize;
    let mut textbox_ord = 0usize;
    let mut note_ord = 0usize;
    let mut chart_ord = 0usize;
    for run in &paragraph.runs {
        let Some(control) = &run.control else {
            continue;
        };
        match control {
            InlineControl::Chart(chart) => {
                visit(
                    HwpChartRef {
                        index: *next_index,
                        section,
                        paragraph: root_paragraph,
                        control: chart_ord,
                        container: containers.to_vec(),
                    },
                    chart,
                );
                *next_index += 1;
                chart_ord += 1;
            }
            InlineControl::Table(table) => {
                let ord = table_ord;
                table_ord += 1;
                let cols = usize::from(table.col_count.max(1));
                for row in &table.rows {
                    for cell in &row.cells {
                        let cell_index = usize::from(cell.row) * cols + usize::from(cell.col);
                        for (cell_para, para) in cell.paragraphs.iter().enumerate() {
                            let mut path = containers.to_vec();
                            path.push(HwpChartContainerRef {
                                kind: "tableCell",
                                control: ord,
                                paragraph: cell_para,
                                cell: Some(cell_index),
                            });
                            walk_paragraph_charts(
                                para,
                                section,
                                root_paragraph,
                                &path,
                                next_index,
                                visit,
                            );
                        }
                    }
                }
            }
            InlineControl::TextBox(text_box) => {
                let ord = textbox_ord;
                textbox_ord += 1;
                for (sub_para, para) in text_box.paragraphs.iter().enumerate() {
                    let mut path = containers.to_vec();
                    path.push(HwpChartContainerRef {
                        kind: "textbox",
                        control: ord,
                        paragraph: sub_para,
                        cell: None,
                    });
                    walk_paragraph_charts(para, section, root_paragraph, &path, next_index, visit);
                }
            }
            InlineControl::Shape(shape) => {
                let ord = textbox_ord;
                textbox_ord += 1;
                for (sub_para, para) in shape.paragraphs.iter().enumerate() {
                    let mut path = containers.to_vec();
                    path.push(HwpChartContainerRef {
                        kind: "textbox",
                        control: ord,
                        paragraph: sub_para,
                        cell: None,
                    });
                    walk_paragraph_charts(para, section, root_paragraph, &path, next_index, visit);
                }
            }
            InlineControl::Footnote(note) => {
                let ord = note_ord;
                note_ord += 1;
                let kind = if note.is_endnote {
                    "endnote"
                } else {
                    "footnote"
                };
                for (sub_para, para) in note.paragraphs.iter().enumerate() {
                    let mut path = containers.to_vec();
                    path.push(HwpChartContainerRef {
                        kind,
                        control: ord,
                        paragraph: sub_para,
                        cell: None,
                    });
                    walk_paragraph_charts(para, section, root_paragraph, &path, next_index, visit);
                }
            }
            _ => {}
        }
    }
}

enum TextBoxLikeMut<'a> {
    TextBox(&'a mut TextBoxObject),
    Shape(&'a mut ShapeObject),
}

fn nth_table_mut(paragraph: &mut Paragraph, target: usize) -> Option<&mut Table> {
    paragraph
        .runs
        .iter_mut()
        .filter_map(|run| match run.control.as_mut() {
            Some(InlineControl::Table(table)) => Some(table.as_mut()),
            _ => None,
        })
        .nth(target)
}

fn nth_textbox_like_mut(paragraph: &mut Paragraph, target: usize) -> Option<TextBoxLikeMut<'_>> {
    let mut ordinal = 0usize;
    for run in &mut paragraph.runs {
        let Some(control) = run.control.as_mut() else {
            continue;
        };
        match control {
            InlineControl::TextBox(text_box) => {
                if ordinal == target {
                    return Some(TextBoxLikeMut::TextBox(text_box));
                }
                ordinal += 1;
            }
            InlineControl::Shape(shape) => {
                if ordinal == target {
                    return Some(TextBoxLikeMut::Shape(shape));
                }
                ordinal += 1;
            }
            _ => {}
        }
    }
    None
}

fn nth_note_mut(
    paragraph: &mut Paragraph,
    target: usize,
    is_endnote: bool,
) -> Option<&mut FootnoteObject> {
    let mut ordinal = 0usize;
    for run in &mut paragraph.runs {
        let Some(InlineControl::Footnote(note)) = run.control.as_mut() else {
            continue;
        };
        if ordinal == target {
            return (note.is_endnote == is_endnote).then_some(note.as_mut());
        }
        ordinal += 1;
    }
    None
}

fn descend_container<'a>(
    paragraph: &'a mut Paragraph,
    step: &HwpChartContainerRef,
) -> Option<&'a mut Paragraph> {
    match step.kind {
        "tableCell" => {
            let table = nth_table_mut(paragraph, step.control)?;
            let cols = usize::from(table.col_count.max(1));
            let target_cell = step.cell?;
            let cell = table
                .rows
                .iter_mut()
                .flat_map(|row| row.cells.iter_mut())
                .find(|cell| usize::from(cell.row) * cols + usize::from(cell.col) == target_cell)?;
            cell.paragraphs.get_mut(step.paragraph)
        }
        "textbox" => match nth_textbox_like_mut(paragraph, step.control)? {
            TextBoxLikeMut::TextBox(text_box) => text_box.paragraphs.get_mut(step.paragraph),
            TextBoxLikeMut::Shape(shape) => shape.paragraphs.get_mut(step.paragraph),
        },
        "footnote" => nth_note_mut(paragraph, step.control, false)?
            .paragraphs
            .get_mut(step.paragraph),
        "endnote" => nth_note_mut(paragraph, step.control, true)?
            .paragraphs
            .get_mut(step.paragraph),
        _ => None,
    }
}

fn nth_table(paragraph: &Paragraph, target: usize) -> Option<&Table> {
    paragraph
        .runs
        .iter()
        .filter_map(|run| match run.control.as_ref() {
            Some(InlineControl::Table(table)) => Some(table.as_ref()),
            _ => None,
        })
        .nth(target)
}

fn nth_textbox_like(paragraph: &Paragraph, target: usize) -> Option<TextBoxLikeRef<'_>> {
    let mut ordinal = 0usize;
    for run in &paragraph.runs {
        let Some(control) = run.control.as_ref() else {
            continue;
        };
        match control {
            InlineControl::TextBox(text_box) => {
                if ordinal == target {
                    return Some(TextBoxLikeRef::TextBox(text_box));
                }
                ordinal += 1;
            }
            InlineControl::Shape(shape) => {
                if ordinal == target {
                    return Some(TextBoxLikeRef::Shape(shape));
                }
                ordinal += 1;
            }
            _ => {}
        }
    }
    None
}

enum TextBoxLikeRef<'a> {
    TextBox(&'a TextBoxObject),
    Shape(&'a ShapeObject),
}

fn nth_note(paragraph: &Paragraph, target: usize, is_endnote: bool) -> Option<&FootnoteObject> {
    let mut ordinal = 0usize;
    for run in &paragraph.runs {
        let Some(InlineControl::Footnote(note)) = run.control.as_ref() else {
            continue;
        };
        if ordinal == target {
            return (note.is_endnote == is_endnote).then_some(note.as_ref());
        }
        ordinal += 1;
    }
    None
}

fn descend_container_ref<'a>(
    paragraph: &'a Paragraph,
    step: &HwpChartContainerRef,
) -> Option<&'a Paragraph> {
    match step.kind {
        "tableCell" => {
            let table = nth_table(paragraph, step.control)?;
            let cols = usize::from(table.col_count.max(1));
            let target_cell = step.cell?;
            let cell = table
                .rows
                .iter()
                .flat_map(|row| row.cells.iter())
                .find(|cell| usize::from(cell.row) * cols + usize::from(cell.col) == target_cell)?;
            cell.paragraphs.get(step.paragraph)
        }
        "textbox" => match nth_textbox_like(paragraph, step.control)? {
            TextBoxLikeRef::TextBox(text_box) => text_box.paragraphs.get(step.paragraph),
            TextBoxLikeRef::Shape(shape) => shape.paragraphs.get(step.paragraph),
        },
        "footnote" => nth_note(paragraph, step.control, false)?
            .paragraphs
            .get(step.paragraph),
        "endnote" => nth_note(paragraph, step.control, true)?
            .paragraphs
            .get(step.paragraph),
        _ => None,
    }
}

/// Resolves a previously enumerated chart address to the live model for read-only layout.
pub(crate) fn chart_by_ref<'a>(
    doc: &'a Document,
    chart_ref: &HwpChartRef,
) -> Option<&'a ChartObject> {
    let section = doc.sections.get(chart_ref.section)?;
    let mut steps = chart_ref.container.iter().peekable();
    let mut paragraph = match steps.peek().map(|step| step.kind) {
        Some("header") => {
            let step = steps.next()?;
            section
                .headers
                .get(step.control)?
                .paragraphs
                .get(step.paragraph)?
        }
        Some("footer") => {
            let step = steps.next()?;
            section
                .footers
                .get(step.control)?
                .paragraphs
                .get(step.paragraph)?
        }
        _ => section.paragraphs.get(chart_ref.paragraph)?,
    };
    for step in steps {
        paragraph = descend_container_ref(paragraph, step)?;
    }
    paragraph
        .runs
        .iter()
        .filter_map(|run| match run.control.as_ref() {
            Some(InlineControl::Chart(chart)) => Some(chart.as_ref()),
            _ => None,
        })
        .nth(chart_ref.control)
}

/// Resolves a previously enumerated chart address to its live model for in-place editing.
pub(crate) fn chart_by_ref_mut<'a>(
    doc: &'a mut Document,
    chart_ref: &HwpChartRef,
) -> Option<&'a mut ChartObject> {
    let section = doc.sections.get_mut(chart_ref.section)?;
    let mut steps = chart_ref.container.iter().peekable();
    let mut paragraph = match steps.peek().map(|step| step.kind) {
        Some("header") => {
            let step = steps.next()?;
            section
                .headers
                .get_mut(step.control)?
                .paragraphs
                .get_mut(step.paragraph)?
        }
        Some("footer") => {
            let step = steps.next()?;
            section
                .footers
                .get_mut(step.control)?
                .paragraphs
                .get_mut(step.paragraph)?
        }
        _ => section.paragraphs.get_mut(chart_ref.paragraph)?,
    };
    for step in steps {
        paragraph = descend_container(paragraph, step)?;
    }
    paragraph
        .runs
        .iter_mut()
        .filter_map(|run| match run.control.as_mut() {
            Some(InlineControl::Chart(chart)) => Some(chart.as_mut()),
            _ => None,
        })
        .nth(chart_ref.control)
}

/// Replaces the synthesized `Chart/chartN.xml` parts with OOXML built from the live charts.
pub(crate) fn patch_hwpx_chart_parts(
    bytes: &[u8],
    charts: &[ChartObject],
) -> Result<Vec<u8>, ConsorsOfficeError> {
    if charts.is_empty() {
        return Ok(bytes.to_vec());
    }
    let policy = ZipSecurityPolicy {
        max_compression_ratio: f64::INFINITY,
        ..ZipSecurityPolicy::default()
    };
    let mut entries = ZipArchiveCodec::unpack(bytes, &policy)?;
    let mut patched = 0usize;
    for (index, chart) in charts.iter().enumerate() {
        let path = format!("Chart/chart{}.xml", index + 1);
        if let Some(entry) = entries.iter_mut().find(|entry| entry.path == path) {
            let data = chart_ooxml(chart);
            entry.crc32 = ZipArchiveCodec::crc32(&data);
            entry.data = data;
            patched += 1;
        }
    }
    if patched == 0 {
        return Ok(bytes.to_vec());
    }
    // `unpack` preserves archive order (with `mimetype` first); `pack_compressed` keeps the
    // order it is given and stores `mimetype` uncompressed, so manifest references stay valid.
    let ordered: Vec<(String, Vec<u8>)> = entries
        .into_iter()
        .map(|entry| (entry.path, entry.data))
        .collect();
    ZipArchiveCodec::pack_compressed(&ordered)
}

fn patch_section_chart_records(raw: &[u8]) -> Result<(Vec<u8>, usize), ConsorsOfficeError> {
    let mut out = Vec::with_capacity(raw.len());
    let mut offset = 0usize;
    let mut patched = 0usize;
    while offset < raw.len() {
        let (tag, level, size, header_len) = Hwp5Codec::decode_record_header(raw, offset)?;
        let payload_start = offset.checked_add(header_len).ok_or_else(|| {
            ConsorsOfficeError::CorruptedContainer(
                "HWP 5.0 레코드 오프셋이 넘쳤습니다.".to_string(),
            )
        })?;
        let end = payload_start.checked_add(size).ok_or_else(|| {
            ConsorsOfficeError::CorruptedContainer("HWP 5.0 레코드 크기가 넘쳤습니다.".to_string())
        })?;
        if end > raw.len() {
            return Err(ConsorsOfficeError::CorruptedContainer(
                "HWP 5.0 레코드 크기가 스트림 범위를 넘습니다.".to_string(),
            ));
        }
        if tag == HWP5_TAG_CHART_DATA {
            if let Ok(chart) = serde_json::from_slice::<ChartObject>(&raw[payload_start..end]) {
                let xml = chart_ooxml(&chart);
                out.extend_from_slice(&Hwp5Codec::encode_record_header(tag, level, xml.len()));
                out.extend_from_slice(&xml);
                patched += 1;
                offset = end;
                continue;
            }
        }
        out.extend_from_slice(&raw[offset..end]);
        offset = end;
    }
    Ok((out, patched))
}

fn distribution_key(record_payload: &[u8]) -> Option<[u8; 16]> {
    if record_payload.len() < 256 {
        return None;
    }
    let seed = u32::from_le_bytes([
        record_payload[0],
        record_payload[1],
        record_payload[2],
        record_payload[3],
    ]);
    let mut state = seed;
    let mut next_rand = || {
        state = state.wrapping_mul(214_013).wrapping_add(2_531_011);
        (state >> 16) & 0x7FFF
    };
    let mut unmasked = [0u8; 256];
    unmasked[..4].copy_from_slice(&record_payload[..4]);
    let mut mask_val = 0u8;
    let mut repeat = 0usize;
    for (pos, slot) in unmasked.iter_mut().enumerate() {
        if repeat == 0 {
            mask_val = (next_rand() & 0xFF) as u8;
            repeat = ((next_rand() & 0x0F) as usize) + 1;
        }
        if pos >= 4 {
            *slot = record_payload[pos] ^ mask_val;
        }
        repeat -= 1;
    }
    let key_offset = 4 + ((seed & 0x0F) as usize);
    let mut key = [0u8; 16];
    key.copy_from_slice(&unmasked[key_offset..key_offset + 16]);
    Some(key)
}

fn aes_ecb_transform(data: &[u8], key: &[u8; 16], encrypt: bool) -> Option<Vec<u8>> {
    if !data.len().is_multiple_of(16) {
        return None;
    }
    let cipher = Aes128::new_from_slice(key).ok()?;
    let mut out = Vec::with_capacity(data.len());
    for chunk in data.as_chunks::<16>().0 {
        let mut block = aes::Block::from(*chunk);
        if encrypt {
            cipher.encrypt_block(&mut block);
        } else {
            cipher.decrypt_block(&mut block);
        }
        out.extend_from_slice(&block);
    }
    Some(out)
}

/// Patches chart records inside a distribution `/ViewText/Section*` stream: decrypts the
/// AES-128-ECB payload, inflates it, rewrites the records, compresses, pads to 16 bytes and
/// re-encrypts with the same key, keeping the original header record bytes unchanged.
fn patch_distribution_section(
    stream: &[u8],
    compressed: bool,
) -> Result<(Vec<u8>, usize), ConsorsOfficeError> {
    if stream.len() < 4 {
        return Ok((stream.to_vec(), 0));
    }
    let (tag, _level, size, header_len) = Hwp5Codec::decode_record_header(stream, 0)?;
    let header_end = header_len.checked_add(size).ok_or_else(|| {
        ConsorsOfficeError::CorruptedContainer("HWP 5.0 배포용 헤더 크기가 넘쳤습니다.".to_string())
    })?;
    if tag != HWP5_TAG_DISTRIBUTE_DOC_DATA || size != 256 || header_end >= stream.len() {
        return Ok((stream.to_vec(), 0));
    }
    let Some(key) = distribution_key(&stream[header_len..header_end]) else {
        return Ok((stream.to_vec(), 0));
    };
    let Some(plain_padded) = aes_ecb_transform(&stream[header_end..], &key, false) else {
        return Ok((stream.to_vec(), 0));
    };
    let raw = if compressed {
        crate::deflate::inflate_raw(&plain_padded, MAX_HWP_ENTRY_BYTES)?
    } else {
        plain_padded
    };
    let (patched, count) = patch_section_chart_records(&raw)?;
    if count == 0 {
        return Ok((stream.to_vec(), 0));
    }
    let compressed_payload = if compressed {
        crate::deflate::deflate_raw(&patched)
    } else {
        patched
    };
    let pad_len = (16 - (compressed_payload.len() % 16)) % 16;
    let mut padded = compressed_payload;
    padded.resize(padded.len() + pad_len, 0u8);
    let Some(encrypted) = aes_ecb_transform(&padded, &key, true) else {
        return Err(ConsorsOfficeError::CorruptedContainer(
            "배포용 차트 스트림을 다시 암호화하지 못했습니다.".to_string(),
        ));
    };
    let mut out = Vec::with_capacity(header_end + encrypted.len());
    out.extend_from_slice(&stream[..header_end]);
    out.extend_from_slice(&encrypted);
    Ok((out, count))
}

/// Rewrites `CHART_DATA` records inside exported HWP 5.0 body (`BodyText/Section*`) and
/// distribution (`ViewText/Section*`) streams from the serializer's JSON placeholder to OOXML
/// the parser can read back.
pub(crate) fn patch_hwp5_chart_records(bytes: &[u8]) -> Result<Vec<u8>, ConsorsOfficeError> {
    let streams = crate::ole2_codec::Ole2ContainerCodec::unpack(bytes)?;
    let header = streams
        .iter()
        .find(|stream| stream.name.eq_ignore_ascii_case("FileHeader"))
        .ok_or_else(|| {
            ConsorsOfficeError::CorruptedContainer(
                "HWP 5.0 FileHeader 스트림이 없습니다.".to_string(),
            )
        })?;
    let flags = header.data.get(36..40).map_or(0u32, |flags| {
        u32::from_le_bytes([flags[0], flags[1], flags[2], flags[3]])
    });
    let compressed = flags & crate::Ole2SecurityGuard::HWP5_FLAG_COMPRESSED != 0;
    let distribution = flags & crate::Ole2SecurityGuard::HWP5_FLAG_DISTRIBUTION != 0;
    let mut patched_total = 0usize;
    let mut updated: Vec<(String, Vec<u8>)> = Vec::with_capacity(streams.len());
    for mut stream in streams {
        let normalized = stream.name.trim_start_matches('/');
        if normalized.starts_with("ViewText/Section") {
            if distribution {
                let (patched, count) = patch_distribution_section(&stream.data, compressed)?;
                if count > 0 {
                    patched_total += count;
                    stream.data = patched;
                }
            }
        } else if normalized.starts_with("BodyText/Section") || normalized.starts_with("Section") {
            let (raw, was_compressed) = if compressed {
                (
                    crate::deflate::inflate_auto(&stream.data, MAX_HWP_ENTRY_BYTES)?,
                    true,
                )
            } else {
                (stream.data.clone(), false)
            };
            let (patched, count) = patch_section_chart_records(&raw)?;
            if count > 0 {
                patched_total += count;
                stream.data = if was_compressed {
                    crate::deflate::deflate_raw(&patched)
                } else {
                    patched
                };
            }
        }
        updated.push((stream.name, stream.data));
    }
    if patched_total == 0 {
        return Ok(bytes.to_vec());
    }
    crate::ole2_codec::Ole2ContainerCodec::pack(&updated)
}
