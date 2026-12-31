//! Chart data export for the native HWP session.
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
//! values, title and kind). The engine's public editing surface (`EditCommand::UpdateChart`)
//! has no chart-kind field, so the kind carried in the model is preserved instead of changed.

use hwp2x::model::{ChartKind, ChartObject, Document, InlineControl, Paragraph};
use hwp2x::ColorRef;

use crate::hwp_engine::hwp5::Hwp5Codec;
use crate::hwp_engine::MAX_HWP_ENTRY_BYTES;
use crate::{ConsorsOfficeError, ZipArchiveCodec, ZipSecurityPolicy};

/// HWP 5.0 `BodyText` record tag for a legacy chart payload (`tags::CHART_DATA`).
const HWP5_TAG_CHART_DATA: u16 = 0x5F;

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

fn walk_paragraph(paragraph: &Paragraph, out: &mut Vec<ChartObject>) {
    for run in &paragraph.runs {
        let Some(control) = &run.control else {
            continue;
        };
        match control {
            InlineControl::Chart(chart) => out.push((**chart).clone()),
            InlineControl::Table(table) => {
                for row in &table.rows {
                    for cell in &row.cells {
                        for paragraph in &cell.paragraphs {
                            walk_paragraph(paragraph, out);
                        }
                    }
                }
            }
            InlineControl::TextBox(text_box) => {
                for paragraph in &text_box.paragraphs {
                    walk_paragraph(paragraph, out);
                }
            }
            InlineControl::Shape(shape) => {
                for paragraph in &shape.paragraphs {
                    walk_paragraph(paragraph, out);
                }
            }
            InlineControl::Footnote(note) => {
                for paragraph in &note.paragraphs {
                    walk_paragraph(paragraph, out);
                }
            }
            _ => {}
        }
    }
}

/// Collects charts in the order the HWPX serializer emits `Chart/chartN.xml` parts.
pub(crate) fn collect_charts_in_render_order(doc: &Document) -> Vec<ChartObject> {
    let mut charts = Vec::new();
    for section in &doc.sections {
        for paragraph in &section.paragraphs {
            walk_paragraph(paragraph, &mut charts);
        }
    }
    charts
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

/// Rewrites `CHART_DATA` records inside exported HWP 5.0 `BodyText` streams from the
/// serializer's JSON placeholder to OOXML the parser can read back.
pub(crate) fn patch_hwp5_chart_records(bytes: &[u8]) -> Result<Vec<u8>, ConsorsOfficeError> {
    let streams = crate::ole2_codec::Ole2ContainerCodec::unpack(bytes)?;
    let compressed = streams
        .iter()
        .find(|stream| stream.name == "FileHeader")
        .and_then(|stream| stream.data.get(36..40))
        .is_some_and(|flags| {
            let raw = u32::from_le_bytes([flags[0], flags[1], flags[2], flags[3]]);
            raw & crate::Ole2SecurityGuard::HWP5_FLAG_COMPRESSED != 0
        });
    let mut patched_total = 0usize;
    let mut updated: Vec<(String, Vec<u8>)> = Vec::with_capacity(streams.len());
    for mut stream in streams {
        if stream.name.starts_with("BodyText/Section") || stream.name.starts_with("Section") {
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
