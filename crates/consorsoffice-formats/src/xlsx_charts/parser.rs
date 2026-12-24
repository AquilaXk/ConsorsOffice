//! Streaming ECMA-376 DrawingML chart XML parser.

use super::local_name;
use crate::chart_kinds::{ChartAxisBound, ChartFormatOptions, ComboSeriesKind, ComboSeriesSpec};
use crate::sheet_styling::sheet_chart::{
    parse_sheet_and_box, ChartAnchor, ChartKind, ChartLegendPos, ChartSeriesRef, SheetChart,
    MAX_CHART_TEXT_BYTES, MAX_POINTS_PER_SERIES, MAX_SERIES_PER_CHART,
};
use crate::xml_stream::{Attrs, XmlEvent, XmlReader};
use crate::{CellBox, ConsorsOfficeError};

const MAX_CHART_XML_EVENTS: usize = 65_536;

#[derive(Clone, Copy, PartialEq, Eq)]
enum SeriesSlot {
    Tx,
    Cat,
    Val,
    Size,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum ChartTextTarget {
    None,
    Title,
    AxisTitle,
    Formula,
    Value,
    PivotSource,
}

#[derive(Default)]
struct AxisParseState {
    depth: usize,
    is_val: bool,
    id: String,
    pos: Option<char>,
    title_depth: usize,
    scaling_depth: usize,
    title: String,
    min: Option<ChartAxisBound>,
    max: Option<ChartAxisBound>,
    invalid_bound: bool,
    has_gridlines: bool,
}

struct ParsedPlotGroup {
    kind: ComboSeriesKind,
    ax_ids: Vec<String>,
    series_indices: Vec<usize>,
}

fn finalize_combo_groups(
    parsed_groups: &[ParsedPlotGroup],
    val_axes: &[(String, Option<char>)],
    ser_orders: &[Option<usize>],
    series: &mut Vec<ChartSeriesRef>,
    format: &mut ChartFormatOptions,
) {
    let primary_val_id = val_axes
        .iter()
        .find(|(_, pos)| *pos != Some('r'))
        .or_else(|| val_axes.first())
        .map(|(id, _)| id.as_str());
    let mut secondary_ids: Vec<&str> = Vec::new();
    for (id, pos) in val_axes {
        if *pos == Some('r') || (val_axes.len() >= 2 && Some(id.as_str()) != primary_val_id) {
            secondary_ids.push(id.as_str());
        }
    }
    let mut specs = vec![ComboSeriesSpec::default(); series.len()];
    for grp in parsed_groups {
        let secondary_axis = grp
            .ax_ids
            .iter()
            .any(|id| secondary_ids.iter().any(|sec| *sec == id));
        for &idx in &grp.series_indices {
            if let Some(slot) = specs.get_mut(idx) {
                *slot = ComboSeriesSpec {
                    kind: grp.kind,
                    secondary_axis,
                };
            }
        }
    }
    let mut items: Vec<(usize, usize, ChartSeriesRef, ComboSeriesSpec)> = series
        .drain(..)
        .enumerate()
        .map(|(i, s)| {
            let ord = ser_orders.get(i).copied().flatten().unwrap_or(i);
            (ord, i, s, specs[i])
        })
        .collect();
    items.sort_by_key(|(ord, i, _, _)| (*ord, *i));
    format.combo_series = items.iter().map(|(_, _, _, sp)| *sp).collect();
    *series = items.into_iter().map(|(_, _, s, _)| s).collect();
}

fn ooxml_bool_val(raw: Option<&str>) -> bool {
    !matches!(raw.map(str::trim), Some("0" | "false" | "FALSE"))
}

/// Parses an ECMA-376 `xl/charts/chart*.xml` stream into [`SheetChart`], returning `Ok(None)` on
/// unsupported or over-budget elements.
pub(crate) fn parse_chart_xml(
    xml: &str,
    default_sheet: &str,
    chart_id: String,
    anchor: ChartAnchor,
) -> Result<Option<SheetChart>, ConsorsOfficeError> {
    let mut reader = XmlReader::with_budget(xml, MAX_CHART_XML_EVENTS);
    let mut state = ChartXmlState::new();
    while let Some(event) = reader.next_event()? {
        match event {
            XmlEvent::Start { name, attrs } => {
                if state.on_start(name, &attrs).is_err() {
                    return Ok(None);
                }
            }
            XmlEvent::Text(t) => {
                if state.on_text(&t).is_err() {
                    return Ok(None);
                }
            }
            XmlEvent::End(name) => {
                if state.on_end(name).is_err() {
                    return Ok(None);
                }
            }
        }
    }
    Ok(state.finish(default_sheet, chart_id, anchor))
}

struct ChartXmlState {
    chart_d: usize,
    plot_d: usize,
    title_d: usize,
    leg_d: usize,
    bar_d: usize,
    ser_d: usize,
    slot_d: usize,
    dlbls_d: usize,
    pivot_d: usize,
    pivot_source: Option<String>,
    ax: AxisParseState,
    saw_val_axis: bool,
    val_axis_gridlines: bool,
    format: ChartFormatOptions,
    slot: Option<SeriesSlot>,
    txt_target: ChartTextTarget,
    kind: Option<ChartKind>,
    title: String,
    legend: ChartLegendPos,
    series: Vec<ChartSeriesRef>,
    ser_orders: Vec<Option<usize>>,
    cur_ser: ChartSeriesRef,
    cur_ser_order: Option<usize>,
    size_ref: Option<String>,
    parsed_groups: Vec<ParsedPlotGroup>,
    cur_group: Option<(usize, ParsedPlotGroup)>,
    val_axes: Vec<(String, Option<char>)>,
    text_buf: String,
    depth: usize,
    pt_count: usize,
}

impl ChartXmlState {
    fn new() -> Self {
        Self {
            chart_d: 0,
            plot_d: 0,
            title_d: 0,
            leg_d: 0,
            bar_d: 0,
            ser_d: 0,
            slot_d: 0,
            dlbls_d: 0,
            pivot_d: 0,
            pivot_source: None,
            ax: AxisParseState::default(),
            saw_val_axis: false,
            val_axis_gridlines: false,
            format: ChartFormatOptions::default(),
            slot: None,
            txt_target: ChartTextTarget::None,
            kind: None,
            title: String::new(),
            legend: ChartLegendPos::None,
            series: Vec::new(),
            ser_orders: Vec::new(),
            cur_ser: ChartSeriesRef::default(),
            cur_ser_order: None,
            size_ref: None,
            parsed_groups: Vec::new(),
            cur_group: None,
            val_axes: Vec::new(),
            text_buf: String::new(),
            depth: 0,
            pt_count: 0,
        }
    }

    fn on_start(&mut self, name: &str, attrs: &Attrs<'_>) -> Result<(), ()> {
        self.depth += 1;
        let depth = self.depth;
        match local_name(name) {
            "pivotSource" if self.chart_d == 0 && self.pivot_d == 0 => self.pivot_d = depth,
            "name" if self.pivot_d > 0 => {
                self.txt_target = ChartTextTarget::PivotSource;
                self.text_buf.clear();
            }
            "chart" if self.chart_d == 0 => self.chart_d = depth,
            "plotArea" if self.chart_d > 0 && self.plot_d == 0 => self.plot_d = depth,
            "title" if self.chart_d > 0 && self.plot_d == 0 && self.title_d == 0 => {
                self.title_d = depth
            }
            "legend" if self.chart_d > 0 && self.plot_d == 0 && self.leg_d == 0 => {
                self.leg_d = depth;
                self.legend = ChartLegendPos::Right;
            }
            "legendPos" if self.leg_d > 0 => {
                if let Some(val) = attrs.get("val") {
                    self.legend = ChartLegendPos::from_ooxml(&val);
                }
            }
            "t" | "v" if self.title_d > 0 => {
                self.txt_target = ChartTextTarget::Title;
                self.text_buf.clear();
            }
            "dLbls" if self.plot_d > 0 && self.ax.depth == 0 && self.dlbls_d == 0 => {
                self.dlbls_d = depth
            }
            "showVal" if self.dlbls_d > 0 => {
                self.format.show_data_labels |= ooxml_bool_val(attrs.get("val").as_deref());
            }
            "showCatName" if self.dlbls_d > 0 => {
                self.format.show_data_label_cat |= ooxml_bool_val(attrs.get("val").as_deref());
            }
            "showPercent" if self.dlbls_d > 0 => {
                self.format.show_data_label_pct |= ooxml_bool_val(attrs.get("val").as_deref());
            }
            tag @ ("catAx" | "valAx" | "dateAx") if self.plot_d > 0 && self.ax.depth == 0 => {
                self.ax = AxisParseState {
                    depth,
                    is_val: tag == "valAx",
                    ..AxisParseState::default()
                };
            }
            "axId" if self.ax.depth > 0 && self.ax.id.is_empty() => {
                if let Some(val) = attrs.get("val") {
                    let trimmed = val.trim();
                    if trimmed.len() <= 64 {
                        self.ax.id = trimmed.to_string();
                    }
                }
            }
            "axId" if self.cur_group.is_some() && self.ser_d == 0 => {
                if let Some((_, ref mut grp)) = self.cur_group {
                    if grp.ax_ids.len() < 4 {
                        if let Some(val) = attrs.get("val") {
                            let trimmed = val.trim();
                            if !trimmed.is_empty() && trimmed.len() <= 64 {
                                grp.ax_ids.push(trimmed.to_string());
                            }
                        }
                    }
                }
            }
            "axPos" if self.ax.depth > 0 => {
                self.ax.pos = attrs.get("val").and_then(|v| v.trim().chars().next());
            }
            "scaling" if self.ax.depth > 0 && self.ax.scaling_depth == 0 => {
                self.ax.scaling_depth = depth
            }
            "min" if self.ax.scaling_depth > 0 => {
                if let Some(raw) = attrs.get("val").filter(|v| !v.trim().is_empty()) {
                    match raw.trim().parse::<f64>().ok().and_then(ChartAxisBound::new) {
                        Some(b) => self.ax.min = Some(b),
                        None => self.ax.invalid_bound = true,
                    }
                }
            }
            "max" if self.ax.scaling_depth > 0 => {
                if let Some(raw) = attrs.get("val").filter(|v| !v.trim().is_empty()) {
                    match raw.trim().parse::<f64>().ok().and_then(ChartAxisBound::new) {
                        Some(b) => self.ax.max = Some(b),
                        None => self.ax.invalid_bound = true,
                    }
                }
            }
            "majorGridlines" if self.ax.depth > 0 => self.ax.has_gridlines = true,
            "title" if self.ax.depth > 0 && self.ax.title_depth == 0 => self.ax.title_depth = depth,
            "t" | "v" if self.ax.title_depth > 0 => {
                self.txt_target = ChartTextTarget::AxisTitle;
                self.text_buf.clear();
            }
            "barChart" | "bar3DChart" if self.plot_d > 0 && self.cur_group.is_none() => {
                if self.kind.is_none() {
                    self.kind = Some(ChartKind::Column);
                }
                self.bar_d = depth;
                self.cur_group = Some((
                    depth,
                    ParsedPlotGroup {
                        kind: ComboSeriesKind::Column,
                        ax_ids: Vec::new(),
                        series_indices: Vec::new(),
                    },
                ));
            }
            "barDir" if self.bar_d > 0 && attrs.get("val").as_deref() == Some("bar") => {
                if self.parsed_groups.is_empty() {
                    self.kind = Some(ChartKind::Bar);
                    self.cur_group = None;
                }
            }
            "lineChart" | "line3DChart" if self.plot_d > 0 && self.cur_group.is_none() => {
                if self.kind.is_none() {
                    self.kind = Some(ChartKind::Line);
                }
                self.cur_group = Some((
                    depth,
                    ParsedPlotGroup {
                        kind: ComboSeriesKind::Line,
                        ax_ids: Vec::new(),
                        series_indices: Vec::new(),
                    },
                ));
            }
            "areaChart" | "area3DChart" if self.plot_d > 0 && self.cur_group.is_none() => {
                if self.kind.is_none() {
                    self.kind = Some(ChartKind::Combo);
                }
                self.cur_group = Some((
                    depth,
                    ParsedPlotGroup {
                        kind: ComboSeriesKind::Area,
                        ax_ids: Vec::new(),
                        series_indices: Vec::new(),
                    },
                ));
            }
            "pieChart" | "pie3DChart" if self.plot_d > 0 && self.kind.is_none() => {
                self.kind = Some(ChartKind::Pie);
            }
            "doughnutChart" if self.plot_d > 0 && self.kind.is_none() => {
                self.kind = Some(ChartKind::Doughnut);
            }
            "radarChart" if self.plot_d > 0 && self.kind.is_none() => {
                self.kind = Some(ChartKind::Radar);
            }
            "bubbleChart" if self.plot_d > 0 && self.kind.is_none() => {
                self.kind = Some(ChartKind::Bubble);
            }
            "stockChart" if self.plot_d > 0 && self.kind.is_none() => {
                self.kind = Some(ChartKind::Stock);
            }
            "scatterChart" if self.plot_d > 0 && self.kind.is_none() => {
                self.kind = Some(ChartKind::Scatter);
            }
            "ser" if self.plot_d > 0 && self.ser_d == 0 => {
                if self.series.len() >= MAX_SERIES_PER_CHART {
                    return Err(());
                }
                self.ser_d = depth;
                self.cur_ser = ChartSeriesRef::default();
                self.cur_ser_order = None;
                self.slot = None;
                self.slot_d = 0;
            }
            "order" if self.ser_d > 0 && depth == self.ser_d + 1 => {
                if let Some(ord) = attrs.get("val").and_then(|v| v.trim().parse().ok()) {
                    self.cur_ser_order = Some(ord);
                }
            }
            "idx" if self.ser_d > 0 && depth == self.ser_d + 1 && self.cur_ser_order.is_none() => {
                self.cur_ser_order = attrs.get("val").and_then(|v| v.trim().parse().ok());
            }
            tag @ ("tx" | "cat" | "xVal" | "val" | "yVal" | "bubbleSize")
                if self.ser_d > 0 && depth == self.ser_d + 1 && self.slot.is_none() =>
            {
                self.slot = Some(match tag {
                    "tx" => SeriesSlot::Tx,
                    "cat" | "xVal" => SeriesSlot::Cat,
                    "bubbleSize" => SeriesSlot::Size,
                    _ => SeriesSlot::Val,
                });
                self.slot_d = depth;
                self.pt_count = 0;
            }
            "ptCount" if self.slot.is_some() => {
                let count = attrs
                    .get("val")
                    .and_then(|s| s.trim().parse().ok())
                    .unwrap_or(0);
                if count > MAX_POINTS_PER_SERIES {
                    return Err(());
                }
            }
            "pt" if self.slot.is_some() => {
                self.pt_count += 1;
                if self.pt_count > MAX_POINTS_PER_SERIES {
                    return Err(());
                }
            }
            "f" if self.slot.is_some() => {
                self.txt_target = ChartTextTarget::Formula;
                self.text_buf.clear();
            }
            "v" if self.slot.is_some() => {
                self.txt_target = ChartTextTarget::Value;
                self.text_buf.clear();
            }
            _ => {}
        }
        Ok(())
    }

    fn on_text(&mut self, t: &str) -> Result<(), ()> {
        if self.txt_target != ChartTextTarget::None {
            if self.text_buf.len() + t.len() > MAX_CHART_TEXT_BYTES * 2 {
                return Err(());
            }
            self.text_buf.push_str(t);
        }
        Ok(())
    }

    fn on_end(&mut self, name: &str) -> Result<(), ()> {
        let loc = local_name(name);
        let depth = self.depth;
        match (self.txt_target, loc) {
            (ChartTextTarget::Title, "t" | "v") => {
                self.txt_target = ChartTextTarget::None;
                if self.title.len() + self.text_buf.len() > MAX_CHART_TEXT_BYTES {
                    return Err(());
                }
                self.title.push_str(&self.text_buf);
                self.text_buf.clear();
            }
            (ChartTextTarget::AxisTitle, "t" | "v") => {
                self.txt_target = ChartTextTarget::None;
                if self.ax.title.len() + self.text_buf.len() > MAX_CHART_TEXT_BYTES {
                    return Err(());
                }
                self.ax.title.push_str(&self.text_buf);
                self.text_buf.clear();
            }
            (ChartTextTarget::Formula, "f") => {
                self.txt_target = ChartTextTarget::None;
                let f = self.text_buf.trim().to_string();
                self.text_buf.clear();
                if f.len() > MAX_CHART_TEXT_BYTES {
                    return Err(());
                }
                match self.slot {
                    Some(SeriesSlot::Tx) => self.cur_ser.name_ref = (!f.is_empty()).then_some(f),
                    Some(SeriesSlot::Cat) => {
                        self.cur_ser.categories_ref = (!f.is_empty()).then_some(f);
                    }
                    Some(SeriesSlot::Val) => self.cur_ser.values_ref = f,
                    Some(SeriesSlot::Size) => self.size_ref = (!f.is_empty()).then_some(f),
                    None => {}
                }
            }
            (ChartTextTarget::Value, "v") => {
                self.txt_target = ChartTextTarget::None;
                if self.slot == Some(SeriesSlot::Tx) && self.cur_ser.name.is_empty() {
                    let val_text = self.text_buf.trim().to_string();
                    if val_text.len() > MAX_CHART_TEXT_BYTES {
                        return Err(());
                    }
                    self.cur_ser.name = val_text;
                }
                self.text_buf.clear();
            }
            (ChartTextTarget::PivotSource, "name") => {
                self.txt_target = ChartTextTarget::None;
                let p = self.text_buf.trim();
                if p.len() > MAX_CHART_TEXT_BYTES {
                    return Err(());
                }
                if !p.is_empty() && self.pivot_source.is_none() {
                    self.pivot_source = Some(p.to_string());
                }
                self.text_buf.clear();
            }
            _ => {}
        }

        if depth == self.pivot_d {
            self.pivot_d = 0;
        }

        if depth == self.slot_d {
            self.slot = None;
            self.slot_d = 0;
        }
        if depth == self.ser_d {
            if !self.cur_ser.within_bounds() {
                return Err(());
            }
            let size_ref = self.size_ref.take();
            let sizes = (size_ref.is_some() || self.kind == Some(ChartKind::Bubble)).then(|| {
                ChartSeriesRef {
                    name: format!("{} (크기)", self.cur_ser.name),
                    categories_ref: self.cur_ser.categories_ref.clone(),
                    values_ref: size_ref.unwrap_or_default(),
                    ..ChartSeriesRef::default()
                }
            });
            let ser_idx = self.series.len();
            self.series.push(std::mem::take(&mut self.cur_ser));
            self.ser_orders.push(self.cur_ser_order.take());
            if let Some((_, ref mut grp)) = self.cur_group {
                grp.series_indices.push(ser_idx);
            }
            if let Some(sizes) = sizes {
                if self.series.len() >= MAX_SERIES_PER_CHART || !sizes.within_bounds() {
                    return Err(());
                }
                self.series.push(sizes);
                self.ser_orders.push(None);
            }
            self.ser_d = 0;
        }
        if self.cur_group.as_ref().is_some_and(|(d, _)| *d == depth) {
            if let Some((_, grp)) = self.cur_group.take() {
                if self.parsed_groups.len() < MAX_SERIES_PER_CHART {
                    self.parsed_groups.push(grp);
                }
            }
        }
        if depth == self.dlbls_d {
            self.dlbls_d = 0;
        }
        if depth == self.ax.title_depth {
            self.ax.title_depth = 0;
        }
        if depth == self.ax.scaling_depth {
            self.ax.scaling_depth = 0;
        }
        if depth == self.ax.depth {
            let trimmed = self.ax.title.trim();
            if !trimmed.is_empty() && self.ax.pos != Some('r') {
                match self.ax.pos {
                    Some('b' | 't') => self.format.x_axis_title = trimmed.to_string(),
                    Some('l') => self.format.y_axis_title = trimmed.to_string(),
                    _ if !self.ax.is_val => self.format.x_axis_title = trimmed.to_string(),
                    _ => self.format.y_axis_title = trimmed.to_string(),
                }
            }
            if self.ax.is_val {
                if !self.ax.id.is_empty() && self.val_axes.len() < 8 {
                    self.val_axes.push((self.ax.id.clone(), self.ax.pos));
                }
                let is_primary_val = self.ax.pos != Some('r')
                    && (!self.kind.is_some_and(ChartKind::has_numeric_x)
                        || self.ax.pos != Some('b'));
                if is_primary_val {
                    self.saw_val_axis = true;
                    self.val_axis_gridlines |= self.ax.has_gridlines;
                    if self.ax.invalid_bound {
                        return Err(());
                    }
                    if self.ax.min.is_some() {
                        self.format.y_min = self.ax.min;
                    }
                    if self.ax.max.is_some() {
                        self.format.y_max = self.ax.max;
                    }
                }
            }
            self.ax = AxisParseState::default();
        }
        if depth == self.bar_d {
            self.bar_d = 0;
        }
        if depth == self.title_d {
            self.title_d = 0;
        }
        if depth == self.leg_d {
            self.leg_d = 0;
        }
        if depth == self.plot_d {
            self.plot_d = 0;
        }
        if depth == self.chart_d {
            self.chart_d = 0;
        }
        self.depth = depth.saturating_sub(1);

        Ok(())
    }

    fn finish(
        mut self,
        default_sheet: &str,
        chart_id: String,
        anchor: ChartAnchor,
    ) -> Option<SheetChart> {
        let mut kind = self.kind?;
        let has_secondary_axis = self.parsed_groups.iter().any(|grp| {
            grp.ax_ids.iter().any(|id| {
                self.val_axes
                    .iter()
                    .any(|(vid, pos)| vid == id && *pos == Some('r'))
            })
        });
        if self.parsed_groups.len() >= 2
            || (self.parsed_groups.len() == 1
                && (kind == ChartKind::Combo || has_secondary_axis)
                && !self.series.is_empty())
        {
            kind = ChartKind::Combo;
            finalize_combo_groups(
                &self.parsed_groups,
                &self.val_axes,
                &self.ser_orders,
                &mut self.series,
                &mut self.format,
            );
        }
        if self.saw_val_axis {
            self.format.show_gridlines = self.val_axis_gridlines;
        }
        let (data_range, switch_row_col) =
            infer_data_range_and_orientation(default_sheet, &self.series);
        let chart = SheetChart {
            id: chart_id,
            kind,
            title: self.title,
            alt: String::new(),
            data_range,
            switch_row_col,
            legend: self.legend,
            anchor,
            series: self.series,
            format: self.format,
            pivot_source: self.pivot_source,
        };
        chart.within_bounds().then_some(chart)
    }
}
fn infer_data_range_and_orientation(
    default_sheet: &str,
    series: &[ChartSeriesRef],
) -> (String, bool) {
    let mut union: Option<CellBox> = None;
    let mut ref_sheet: Option<String> = None;
    let mut switch_row_col = false;

    for (idx, ser) in series.iter().enumerate() {
        for r in [
            ser.name_ref.as_deref(),
            ser.categories_ref.as_deref(),
            Some(ser.values_ref.as_str()),
        ]
        .into_iter()
        .flatten()
        {
            let Some((sh, b)) = parse_sheet_and_box(default_sheet, r) else {
                continue;
            };
            if ref_sheet
                .as_ref()
                .is_some_and(|first| !first.eq_ignore_ascii_case(&sh))
            {
                continue;
            }
            if ref_sheet.is_none() {
                ref_sheet = Some(sh.into_owned());
            }
            if idx == 0 && r == ser.values_ref && b.row0 == b.row1 && b.col1 > b.col0 {
                switch_row_col = true;
            }
            union = Some(match union {
                None => b,
                Some(p) => CellBox {
                    row0: p.row0.min(b.row0),
                    col0: p.col0.min(b.col0),
                    row1: p.row1.max(b.row1),
                    col1: p.col1.max(b.col1),
                },
            });
        }
    }
    (
        union.map_or_else(String::new, |b| b.to_a1()),
        switch_row_col,
    )
}
