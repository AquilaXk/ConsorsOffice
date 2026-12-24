//! Shared ECMA-376 `§21.2` DrawingML chart XML parsing helpers used by the spreadsheet (`xlsx_charts`)
//! and WordprocessingML (`rich_doc_chart`) chart readers.

pub(crate) use crate::xml_stream::local_name;
use crate::xml_stream::{XmlEvent, XmlReader};
use crate::ConsorsOfficeError;

/// Upper bound on XML events read from one chart part before the parser fails closed.
pub(crate) const MAX_CHART_XML_EVENTS: usize = 65_536;

/// DrawingML boolean attribute value (`0`/`false`/`FALSE` are false, missing and the rest are true).
#[inline]
pub(crate) fn ooxml_bool_val(raw: Option<&str>) -> bool {
    !matches!(raw.map(str::trim), Some("0" | "false" | "FALSE"))
}

/// Plot-area chart element families shared by the XLSX and DOCX chart readers.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub(crate) enum ChartPlotFamily {
    Bar,
    Line,
    Area,
    Pie,
    Doughnut,
    Scatter,
    Radar,
    Bubble,
    Stock,
}

/// Classifies a local plot-area element name into its DrawingML chart family.
#[inline]
pub(crate) fn plot_family(local: &str) -> Option<ChartPlotFamily> {
    Some(match local {
        "barChart" | "bar3DChart" => ChartPlotFamily::Bar,
        "lineChart" | "line3DChart" => ChartPlotFamily::Line,
        "areaChart" | "area3DChart" => ChartPlotFamily::Area,
        "pieChart" | "pie3DChart" => ChartPlotFamily::Pie,
        "doughnutChart" => ChartPlotFamily::Doughnut,
        "scatterChart" => ChartPlotFamily::Scatter,
        "radarChart" => ChartPlotFamily::Radar,
        "bubbleChart" => ChartPlotFamily::Bubble,
        "stockChart" => ChartPlotFamily::Stock,
        _ => return None,
    })
}

/// Drives a bounded chart XML event loop. Returns `Ok(true)` when the stream was read to the end,
/// `Ok(false)` when the visitor aborted (`Err(())`), and `Err` on malformed XML or budget overflow.
pub(crate) fn drive_chart_xml_events<F>(
    xml: &str,
    mut visitor: F,
) -> Result<bool, ConsorsOfficeError>
where
    F: FnMut(XmlEvent<'_>) -> Result<(), ()>,
{
    let mut reader = XmlReader::with_budget(xml, MAX_CHART_XML_EVENTS);
    while let Some(event) = reader.next_event()? {
        if visitor(event).is_err() {
            return Ok(false);
        }
    }
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn plot_family_maps_2d_and_3d_chart_tags() {
        assert_eq!(plot_family("barChart"), Some(ChartPlotFamily::Bar));
        assert_eq!(plot_family("bar3DChart"), Some(ChartPlotFamily::Bar));
        assert_eq!(plot_family("line3DChart"), Some(ChartPlotFamily::Line));
        assert_eq!(plot_family("area3DChart"), Some(ChartPlotFamily::Area));
        assert_eq!(plot_family("pie3DChart"), Some(ChartPlotFamily::Pie));
        assert_eq!(
            plot_family("doughnutChart"),
            Some(ChartPlotFamily::Doughnut)
        );
        assert_eq!(plot_family("scatterChart"), Some(ChartPlotFamily::Scatter));
        assert_eq!(plot_family("radarChart"), Some(ChartPlotFamily::Radar));
        assert_eq!(plot_family("bubbleChart"), Some(ChartPlotFamily::Bubble));
        assert_eq!(plot_family("stockChart"), Some(ChartPlotFamily::Stock));
        assert_eq!(plot_family("ser"), None);
    }

    #[test]
    fn ooxml_boolean_values_match_drawingml_rules() {
        assert!(!ooxml_bool_val(Some("0")));
        assert!(!ooxml_bool_val(Some(" 0 ")));
        assert!(!ooxml_bool_val(Some("false")));
        assert!(!ooxml_bool_val(Some("FALSE")));
        assert!(ooxml_bool_val(Some("1")));
        assert!(ooxml_bool_val(Some("true")));
        assert!(ooxml_bool_val(Some("False")));
        assert!(ooxml_bool_val(None));
    }

    #[test]
    fn drive_chart_xml_events_reports_completion_and_abort() {
        let xml = "<c:chartSpace><c:chart/></c:chartSpace>";
        let mut starts = 0usize;
        let completed = drive_chart_xml_events(xml, |event| {
            if let XmlEvent::Start { name, .. } = event {
                starts += 1;
                assert!(name.ends_with("chartSpace") || name.ends_with("chart"));
            }
            Ok(())
        })
        .unwrap();
        assert!(completed);
        assert_eq!(starts, 2);

        let aborted = drive_chart_xml_events(xml, |event| {
            if let XmlEvent::Start { .. } = event {
                Err(())
            } else {
                Ok(())
            }
        })
        .unwrap();
        assert!(!aborted);
    }
}
