//! ECMA-376 Part 1 `§21.2` DrawingML chart part codec (`xl/charts/chart*.xml`)
//! with modular XML builders, streaming parser, fail-closed limits, and XML validation (`PD-254`).

use std::fmt::Write;

use crate::chart_kinds::{
    axes_xml_with_format, combo_plot_groups, data_labels_xml, plot_groups, secondary_axes_xml,
    AX_ID_CAT2, AX_ID_VAL2, STOCK_SERIES_LOOK,
};
use crate::sheet_styling::sheet_chart::{
    ChartKind, ChartSeriesRef, SheetCellIndex, SheetChart, MAX_CHART_TEXT_BYTES,
    MAX_SERIES_PER_CHART,
};
use crate::{OdsUnpacked, XlsxFormulaCache, XmlSanitizer};

#[path = "xlsx_charts/parser.rs"]
mod parser;
pub(crate) use parser::parse_chart_xml;

pub(crate) const CHART_REL_TYPE: &str =
    "http://schemas.openxmlformats.org/officeDocument/2006/relationships/chart";
pub(crate) const CHART_CONTENT_TYPE: &str =
    "application/vnd.openxmlformats-officedocument.drawingml.chart+xml";

const AX_ID_CAT: &str = "64052224";
const AX_ID_VAL: &str = "64055552";

#[inline]
pub(crate) fn local_name(name: &str) -> &str {
    name.rsplit(':').next().unwrap_or(name)
}

/// Serializes an ECMA-376 `§21.2.2.29 c:chartSpace` part with cached values resolved via `cell_index`.
pub(crate) fn build_chart_xml(
    chart: &SheetChart,
    sheet_name: &str,
    sheets: &[OdsUnpacked],
    caches: &[XlsxFormulaCache],
    cell_index: &SheetCellIndex<'_>,
) -> String {
    let mut xml = String::with_capacity(2_048);
    xml.push_str(
        "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\
         <c:chartSpace xmlns:c=\"http://schemas.openxmlformats.org/drawingml/2006/chart\" \
         xmlns:a=\"http://schemas.openxmlformats.org/drawingml/2006/main\" \
         xmlns:r=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships\">\
         <c:lang val=\"ko-KR\"/>",
    );
    if let Some(pivot_name) = chart
        .pivot_source
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty() && s.len() <= MAX_CHART_TEXT_BYTES)
    {
        let _ = write!(
            xml,
            "<c:pivotSource><c:name>{}</c:name><c:fmtId val=\"0\"/></c:pivotSource>",
            XmlSanitizer::escape(pivot_name)
        );
    }
    xml.push_str("<c:chart>");
    write_chart_title(&mut xml, &chart.title);

    xml.push_str("<c:plotArea><c:layout/>");
    let series_list = chart.resolved_series(sheet_name, sheets);
    let series_list = &series_list[..series_list.len().min(MAX_SERIES_PER_CHART)];
    let dlbls = data_labels_xml(&chart.format);
    let mut has_secondary = false;
    if chart.kind == ChartKind::Combo {
        for group in combo_plot_groups(&chart.format.combo_series, series_list.len()) {
            let _ = write!(xml, "<{}>{}", group.tag, group.header);
            write_plot_series(
                &mut xml,
                series_list,
                sheet_name,
                caches,
                cell_index,
                chart.kind,
                &group.indices,
            );
            xml.push_str(&dlbls);
            xml.push_str(group.tail);
            if group.secondary_axis {
                has_secondary = true;
                let _ = write!(
                    xml,
                    "<c:axId val=\"{AX_ID_CAT2}\"/><c:axId val=\"{AX_ID_VAL2}\"/>"
                );
            } else {
                let _ = write!(
                    xml,
                    "<c:axId val=\"{AX_ID_CAT}\"/><c:axId val=\"{AX_ID_VAL}\"/>"
                );
            }
            let _ = write!(xml, "</{}>", group.tag);
        }
    } else {
        for group in plot_groups(chart.kind, series_list.len()) {
            let _ = write!(xml, "<{}>{}", group.tag, group.header);
            let indices: Vec<usize> = group.series.clone().collect();
            write_plot_series(
                &mut xml,
                series_list,
                sheet_name,
                caches,
                cell_index,
                chart.kind,
                &indices,
            );
            xml.push_str(&dlbls);
            xml.push_str(group.tail);
            if group.has_axes {
                let _ = write!(
                    xml,
                    "<c:axId val=\"{AX_ID_CAT}\"/><c:axId val=\"{AX_ID_VAL}\"/>"
                );
            }
            let _ = write!(xml, "</{}>", group.tag);
        }
    }
    xml.push_str(&axes_xml_with_format(chart.kind, &chart.format));
    if has_secondary {
        xml.push_str(&secondary_axes_xml(true));
    }
    xml.push_str("</c:plotArea>");
    if let Some(pos) = chart.legend.ooxml_val() {
        let _ = write!(
            xml,
            "<c:legend><c:legendPos val=\"{pos}\"/><c:overlay val=\"0\"/></c:legend>"
        );
    }
    xml.push_str("<c:plotVisOnly val=\"1\"/></c:chart></c:chartSpace>");
    xml
}

fn write_chart_title(xml: &mut String, title: &str) {
    if title.is_empty() {
        xml.push_str("<c:autoTitleDeleted val=\"1\"/>");
    } else {
        let _ = write!(
            xml,
            "<c:title><c:tx><c:rich><a:bodyPr/><a:lstStyle/><a:p><a:pPr><a:defRPr/></a:pPr>\
             <a:r><a:t>{}</a:t></a:r></a:p></c:rich></c:tx><c:overlay val=\"0\"/></c:title>\
             <c:autoTitleDeleted val=\"0\"/>",
            XmlSanitizer::escape(title)
        );
    }
}

fn write_plot_series(
    xml: &mut String,
    series_list: &[ChartSeriesRef],
    sheet_name: &str,
    caches: &[XlsxFormulaCache],
    cell_index: &SheetCellIndex<'_>,
    kind: ChartKind,
    emitted: &[usize],
) {
    let (cat_tag, val_tag) = if kind.has_numeric_x() {
        ("c:xVal", "c:yVal")
    } else {
        ("c:cat", "c:val")
    };
    let step = if kind == ChartKind::Bubble { 2 } else { 1 };
    for &idx in emitted {
        let ser = &series_list[idx * step];
        let resolved = cell_index.resolve_series(sheet_name, caches, ser);
        let _ = write!(xml, "<c:ser><c:idx val=\"{idx}\"/><c:order val=\"{idx}\"/>");
        let tx_name = if ser.name.is_empty() {
            resolved.name.as_str()
        } else {
            ser.name.as_str()
        };
        if let Some(nref) = ser.name_ref.as_deref() {
            let _ = write!(
                xml,
                "<c:tx><c:strRef><c:f>{}</c:f>",
                XmlSanitizer::escape(nref)
            );
            if !tx_name.is_empty() {
                write_text_cache(xml, &[tx_name], false);
            }
            xml.push_str("</c:strRef></c:tx>");
        } else {
            let _ = write!(
                xml,
                "<c:tx><c:v>{}</c:v></c:tx>",
                XmlSanitizer::escape(tx_name)
            );
        }
        if kind == ChartKind::Stock {
            xml.push_str(STOCK_SERIES_LOOK);
        }

        if let Some(cref) = ser.categories_ref.as_deref() {
            let ref_tag = if resolved.categories_numeric {
                "c:numRef"
            } else {
                "c:strRef"
            };
            let _ = write!(
                xml,
                "<{cat_tag}><{ref_tag}><c:f>{}</c:f>",
                XmlSanitizer::escape(cref)
            );
            write_text_cache(xml, &resolved.categories, resolved.categories_numeric);
            let _ = write!(xml, "</{ref_tag}></{cat_tag}>");
        }

        let _ = write!(xml, "<{val_tag}>");
        if !ser.values_ref.is_empty() {
            let _ = write!(
                xml,
                "<c:numRef><c:f>{}</c:f>",
                XmlSanitizer::escape(&ser.values_ref)
            );
            write_num_cache(xml, &resolved.values);
            xml.push_str("</c:numRef>");
        } else {
            xml.push_str(
                "<c:numLit><c:formatCode>General</c:formatCode><c:ptCount val=\"0\"/></c:numLit>",
            );
        }
        let _ = write!(xml, "</{val_tag}>");
        if let Some(size_ser) = series_list
            .get(idx * step + 1)
            .filter(|s| step == 2 && !s.values_ref.is_empty())
        {
            let sizes = cell_index.resolve_series(sheet_name, caches, size_ser);
            let _ = write!(
                xml,
                "<c:bubbleSize><c:numRef><c:f>{}</c:f>",
                XmlSanitizer::escape(&size_ser.values_ref)
            );
            write_num_cache(xml, &sizes.values);
            xml.push_str("</c:numRef></c:bubbleSize>");
        }
        xml.push_str("</c:ser>");
    }
}

fn write_text_cache<S: AsRef<str>>(xml: &mut String, items: &[S], numeric: bool) {
    let (tag, hdr) = if numeric {
        ("c:numCache", "<c:formatCode>General</c:formatCode>")
    } else {
        ("c:strCache", "")
    };
    let _ = write!(xml, "<{tag}>{hdr}<c:ptCount val=\"{}\"/>", items.len());
    for (i, item) in items.iter().enumerate() {
        let s = item.as_ref();
        let val = if numeric { s.trim() } else { s };
        if !val.is_empty() {
            let _ = write!(
                xml,
                "<c:pt idx=\"{i}\"><c:v>{}</c:v></c:pt>",
                XmlSanitizer::escape(val)
            );
        }
    }
    let _ = write!(xml, "</{tag}>");
}

fn write_num_cache(xml: &mut String, values: &[Option<f64>]) {
    let _ = write!(
        xml,
        "<c:numCache><c:formatCode>General</c:formatCode><c:ptCount val=\"{}\"/>",
        values.len()
    );
    for (i, v) in values.iter().enumerate() {
        if let Some(n) = v.filter(|x| x.is_finite()) {
            let _ = write!(xml, "<c:pt idx=\"{i}\"><c:v>{n}</c:v></c:pt>");
        }
    }
    xml.push_str("</c:numCache>");
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::sheet_styling::sheet_chart::{ChartAnchor, MAX_POINTS_PER_SERIES};

    #[test]
    fn oversize_point_count_fails_closed_as_none() {
        let hostile = format!(
            "<c:chartSpace><c:chart><c:plotArea><c:lineChart><c:ser><c:val><c:numRef><c:f>Sheet1!$A$1:$A$2</c:f><c:numCache><c:ptCount val=\"{}\"/></c:numCache></c:numRef></c:val></c:ser></c:lineChart></c:plotArea></c:chart></c:chartSpace>",
            MAX_POINTS_PER_SERIES + 1
        );
        assert!(
            parse_chart_xml(&hostile, "Sheet1", "c1".into(), ChartAnchor::default())
                .unwrap()
                .is_none()
        );
    }
}
