//! The view of a sheet in an ODS file (PD-208): tab colour, row/column groups, and frozen panes.

use std::collections::HashMap;
use std::fmt::Write;

use crate::rtf_xml_helpers::extract_attr_from_fragment;
use crate::sheet_styling::sheet_layout_runs::intersect_runs;
use crate::sheet_styling::sheet_view::{
    level_at, segments, Freeze, LevelRun, SheetViewMode, ViewState, MAX_OUTLINE_LEVEL,
};
use crate::sheet_styling::SheetStyling;
use crate::xml_stream::{XmlEvent, XmlReader};
use crate::XmlSanitizer;

pub(crate) const TABLEOOO_NS: &str = concat!("http://open", "office.org/2009/table");
pub(crate) const CONFIG_NS: &str = "urn:oasis:names:tc:opendocument:xmlns:config:1.0";
const FIXED_SPLIT: i64 = 2;
const ROWS: u32 = 1_048_576;
const COLS: u32 = 16_384;

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub(crate) struct TableProps {
    pub(crate) color: Option<u32>,
    pub(crate) hidden: bool,
    pub(crate) master: u16,
}

impl TableProps {
    fn of(styling: &SheetStyling, layouts: &[crate::SheetPage]) -> Self {
        Self {
            color: styling.tab_color,
            hidden: styling.hidden,
            master: super::page::master_of(layouts, styling),
        }
    }
}

pub(crate) struct TabStyles {
    props: Vec<TableProps>,
    layouts: Vec<crate::SheetPage>,
}

impl TabStyles {
    pub(crate) fn build(stylings: &[SheetStyling]) -> Self {
        let layouts = super::page::layouts(stylings);
        let mut props: Vec<TableProps> = Vec::new();
        for p in stylings.iter().map(|st| TableProps::of(st, &layouts)) {
            if p != TableProps::default() && !props.contains(&p) {
                props.push(p);
            }
        }
        Self { props, layouts }
    }

    pub(crate) fn layouts(&self) -> &[crate::SheetPage] {
        &self.layouts
    }

    pub(crate) fn name(&self, styling: &SheetStyling) -> Option<String> {
        let at = self
            .props
            .iter()
            .position(|&p| p == TableProps::of(styling, &self.layouts))?;
        Some(format!("ta{}", at + 1))
    }

    pub(crate) fn xml(&self) -> String {
        let mut xml = String::new();
        for (i, p) in self.props.iter().enumerate() {
            let display = if p.hidden {
                " table:display=\"false\""
            } else {
                ""
            };
            let color = p.color.map_or(String::new(), |c| {
                format!(" tableooo:tab-color=\"#{c:06x}\"")
            });
            let master = if p.master > 0 {
                format!(" style:master-page-name=\"Mp{}\"", p.master)
            } else {
                String::new()
            };
            let _ = write!(
                xml,
                "<style:style style:name=\"ta{}\" style:family=\"table\"{master}><style:table-properties{display}{color}/></style:style>",
                i + 1
            );
        }
        xml
    }
}

pub(crate) fn table_props(automatic_styles: &str) -> HashMap<String, TableProps> {
    let mut out = HashMap::new();
    for (attrs, body) in
        crate::rtf_xml_helpers::extract_tags_with_attrs(automatic_styles, "style:style")
    {
        if extract_attr_from_fragment(attrs, "style:family") != Some("table") {
            continue;
        }
        let color = extract_attr_from_fragment(body, "tableooo:tab-color")
            .and_then(|c| c.strip_prefix('#'))
            .and_then(crate::parse_hex_rgb);
        let hidden = extract_attr_from_fragment(body, "table:display") == Some("false");
        let props = TableProps {
            color,
            hidden,
            master: 0,
        };
        if let (Some(name), true) = (
            extract_attr_from_fragment(attrs, "style:name"),
            props != TableProps::default(),
        ) {
            out.insert(XmlSanitizer::unescape(name), props);
        }
    }
    out
}

pub(crate) struct GroupWriter<'a> {
    tag: &'static str,
    levels: &'a [LevelRun],
    folded: Vec<Vec<(u32, u32)>>,
    depth: u8,
}

impl<'a> GroupWriter<'a> {
    pub(crate) fn new(
        tag: &'static str,
        levels: &'a [LevelRun],
        collapsed: &[(u32, u32)],
        open: &[LevelRun],
    ) -> Self {
        let mut folded = vec![Vec::new(); usize::from(MAX_OUTLINE_LEVEL) + 1];
        for k in 1..=MAX_OUTLINE_LEVEL {
            folded[usize::from(k)] = segments(levels, k)
                .into_iter()
                .filter(|&stretch| {
                    intersect_runs(collapsed, &[stretch]) == [stretch]
                        && open
                            .binary_search_by_key(&(k, stretch.0), |r| (r.2, r.0))
                            .is_err()
                })
                .collect();
        }
        Self {
            tag,
            levels,
            folded,
            depth: 0,
        }
    }

    pub(crate) fn level(&self, index: u32) -> u8 {
        level_at(self.levels, index)
    }

    pub(crate) fn move_to(&mut self, out: &mut String, index: u32) {
        let want = level_at(self.levels, index);
        self.close_to(out, want);
        while self.depth < want {
            self.depth += 1;
            let stretches = &self.folded[usize::from(self.depth)];
            let at = stretches.partition_point(|&(s, _)| s <= index);
            let folded = at > 0 && stretches[at - 1].1 >= index;
            let _ = write!(
                out,
                "<{} table:display=\"{}\">",
                self.tag,
                if folded { "false" } else { "true" }
            );
        }
    }

    pub(crate) fn close_to(&mut self, out: &mut String, depth: u8) {
        while self.depth > depth {
            let _ = write!(out, "</{}>", self.tag);
            self.depth -= 1;
        }
    }

    pub(crate) fn close_all(&mut self, out: &mut String) {
        self.close_to(out, 0);
    }
}

fn pane_positions(freeze: Option<Freeze>, view: &ViewState) -> [(&'static str, u32); 4] {
    let cols = freeze.map_or(0, |f| f.cols);
    let (row, col) = (view.top_left.0, view.top_left.1.max(cols));
    let (left, right) = if cols > 0 { (0, col) } else { (col, 0) };
    [
        ("PositionLeft", left),
        ("PositionRight", right),
        ("PositionTop", 0),
        ("PositionBottom", row.max(freeze.map_or(0, |f| f.rows))),
    ]
}

pub(crate) fn settings_xml(sheets: &[&str], stylings: &[SheetStyling]) -> Option<String> {
    let viewed: Vec<(&str, &SheetStyling)> = sheets
        .iter()
        .zip(stylings)
        .filter(|(_, st)| st.freeze.is_some() || !st.view.is_default())
        .map(|(&name, st)| (name, st))
        .collect();
    let config_xml = stylings
        .first()
        .map(|st| {
            crate::sheet_styling::sheet_calc_options::ods_configuration_settings_xml(
                &st.calc_options,
            )
        })
        .unwrap_or_default();
    let meta_xml =
        crate::sheet_engine::xlsx::xlsx_sheet_meta::ods_meta_config_xml(sheets, stylings);
    if viewed.is_empty() && config_xml.is_empty() && meta_xml.is_empty() {
        return None;
    }
    let mut xml = format!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\"?><office:document-settings xmlns:office=\"urn:oasis:names:tc:opendocument:xmlns:office:1.0\" xmlns:config=\"{CONFIG_NS}\" office:version=\"1.2\"><office:settings>"
    );
    if !viewed.is_empty() {
        xml.push_str("<config:config-item-set config:name=\"ooo:view-settings\"><config:config-item-map-indexed config:name=\"Views\"><config:config-item-map-entry><config:config-item config:name=\"ViewId\" config:type=\"string\">view1</config:config-item><config:config-item-map-named config:name=\"Tables\">");
        for (name, styling) in viewed {
            let Freeze { rows, cols } = styling.freeze.unwrap_or(Freeze { rows: 0, cols: 0 });
            let view = &styling.view;
            let item = |key: &str, kind: &str, value: u32| {
                format!("<config:config-item config:name=\"{key}\" config:type=\"{kind}\">{value}</config:config-item>")
            };
            let positions: String = pane_positions(styling.freeze, view)
                .iter()
                .map(|&(key, value)| item(key, "int", value))
                .collect();
            let grid = if view.grid_hidden {
                "<config:config-item config:name=\"ShowGrid\" config:type=\"boolean\">false</config:config-item>"
            } else {
                ""
            };
            let headings = if view.headings_hidden {
                "<config:config-item config:name=\"ShowHeadings\" config:type=\"boolean\">false</config:config-item>"
            } else {
                ""
            };
            let formulas = if view.formulas_shown {
                "<config:config-item config:name=\"ShowFormulas\" config:type=\"boolean\">true</config:config-item>"
            } else {
                ""
            };
            let view_mode = match view.view_mode {
                SheetViewMode::Normal => "",
                SheetViewMode::PageBreakPreview => {
                    "<config:config-item config:name=\"ShowPageBreakPreview\" config:type=\"boolean\">true</config:config-item>"
                }
                SheetViewMode::PageLayout => {
                    "<config:config-item config:name=\"ShowPageLayout\" config:type=\"boolean\">true</config:config-item>"
                }
            };
            let _ = write!(
                xml,
                "<config:config-item-map-entry config:name=\"{name}\">{cx}{cy}{hmode}{vmode}{hpos}{vpos}{positions}{zoom_type}{zoom_value}{grid}{headings}{formulas}{view_mode}</config:config-item-map-entry>",
                name = XmlSanitizer::escape(name),
                cx = item("CursorPositionX", "int", view.active.1),
                cy = item("CursorPositionY", "int", view.active.0),
                hmode = item("HorizontalSplitMode", "short", if cols > 0 { 2 } else { 0 }),
                vmode = item("VerticalSplitMode", "short", if rows > 0 { 2 } else { 0 }),
                hpos = item("HorizontalSplitPosition", "int", cols),
                vpos = item("VerticalSplitPosition", "int", rows),
                positions = positions,
                zoom_type = item("ZoomType", "short", 0),
                zoom_value = item("ZoomValue", "int", u32::from(view.zoom.unwrap_or(100))),
            );
        }
        xml.push_str("</config:config-item-map-named></config:config-item-map-entry></config:config-item-map-indexed></config:config-item-set>");
    }
    xml.push_str(&config_xml);
    xml.push_str(&meta_xml);
    xml.push_str("</office:settings></office:document-settings>");
    Some(xml)
}

#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub(crate) struct TableView {
    pub(crate) freeze: Option<Freeze>,
    pub(crate) view: ViewState,
}

fn table_view(values: &HashMap<String, i64>) -> TableView {
    let get = |key: &str, limit: u32| {
        values
            .get(key)
            .and_then(|&n| u32::try_from(n).ok())
            .filter(|&n| n < limit)
    };
    let count = |mode: &str, position: &str| {
        (values.get(mode) == Some(&FIXED_SPLIT))
            .then(|| values.get(position).copied())
            .flatten()
            .and_then(|n| u32::try_from(n).ok())
            .unwrap_or(0)
    };
    let rows = count("VerticalSplitMode", "VerticalSplitPosition");
    let cols = count("HorizontalSplitMode", "HorizontalSplitPosition");
    let freeze = Freeze::new(rows, cols);
    let cursor = (
        get("CursorPositionY", ROWS).unwrap_or(0),
        get("CursorPositionX", COLS).unwrap_or(0),
    );
    let left = get("PositionLeft", COLS).unwrap_or(0);
    let right = get("PositionRight", COLS).unwrap_or(0);
    let scroll_col = if cols > 0 {
        right
    } else if left > 0 {
        left
    } else {
        right
    };
    let view_mode = if values.get("ShowPageLayout") == Some(&1) {
        SheetViewMode::PageLayout
    } else if values.get("ShowPageBreakPreview") == Some(&1) {
        SheetViewMode::PageBreakPreview
    } else {
        SheetViewMode::Normal
    };
    TableView {
        freeze,
        view: ViewState {
            zoom: values
                .get("ZoomValue")
                .and_then(|&n| u32::try_from(n).ok())
                .and_then(ViewState::zoom_of),
            grid_hidden: values.get("ShowGrid") == Some(&0),
            headings_hidden: values.get("ShowHeadings") == Some(&0),
            formulas_shown: values.get("ShowFormulas") == Some(&1),
            view_mode,
            top_left: (get("PositionBottom", ROWS).unwrap_or(0), scroll_col),
            ..ViewState::selecting(cursor, cursor, cursor)
        },
    }
}

pub(crate) fn read_views(settings: &str) -> HashMap<String, TableView> {
    let mut out = HashMap::new();
    let mut reader = XmlReader::unbounded(settings);
    let mut in_tables = false;
    let mut sheet: Option<String> = None;
    let mut item: Option<String> = None;
    let mut values: HashMap<String, i64> = HashMap::new();
    while let Ok(Some(event)) = reader.next_event() {
        match event {
            XmlEvent::Start { name, attrs } => match name {
                "config:config-item-map-named" => {
                    in_tables = attrs.get("config:name").as_deref() == Some("Tables");
                }
                "config:config-item-map-entry" if in_tables => {
                    sheet = attrs.get("config:name").map(|n| n.into_owned());
                    values.clear();
                }
                "config:config-item" if sheet.is_some() => {
                    item = attrs.get("config:name").map(|n| n.into_owned());
                }
                _ => {}
            },
            XmlEvent::Text(text) => {
                if let (Some(key), Some(_)) = (item.as_ref(), sheet.as_ref()) {
                    let value = match text.trim() {
                        "true" => Some(1),
                        "false" => Some(0),
                        other => other.parse::<i64>().ok(),
                    };
                    if let Some(value) = value {
                        values.insert(key.clone(), value);
                    }
                }
            }
            XmlEvent::End("config:config-item") => item = None,
            XmlEvent::End("config:config-item-map-entry") if in_tables => {
                if let Some(name) = sheet.take() {
                    let table = table_view(&values);
                    if table != TableView::default() {
                        out.insert(name, table);
                    }
                }
            }
            XmlEvent::End("config:config-item-map-named") => in_tables = false,
            _ => {}
        }
    }
    out
}
