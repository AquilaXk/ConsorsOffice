//! One-pass `XmlReader` section collection for `xlsx_styles::parse_cell_xf_styles`.

use crate::xml_stream::{XmlEvent, XmlReader};

#[derive(Default)]
pub(super) struct StyleSections<'a> {
    pub(super) num_fmts: Option<&'a str>,
    pub(super) fonts: Option<&'a str>,
    pub(super) fills: Option<&'a str>,
    pub(super) borders: Option<&'a str>,
    pub(super) cell_style_xfs: Option<&'a str>,
    pub(super) cell_xfs: Option<&'a str>,
    pub(super) cell_styles: Option<&'a str>,
}

/// Reads the `styleSheet` children the reader uses in one `XmlReader` pass, keeping only the
/// first body of each as the tagged-string extractors did.
pub(super) fn collect_style_sections(styles_xml: &str) -> StyleSections<'_> {
    let mut reader = XmlReader::new(styles_xml);
    let mut sections = StyleSections::default();
    let mut depth = 0usize;
    let mut open: Option<(&str, usize)> = None;
    while let Ok(Some(ev)) = reader.next_event() {
        match ev {
            XmlEvent::Start { name, .. } => {
                if depth == 1
                    && !reader.last_start_was_empty()
                    && matches!(
                        name,
                        "numFmts"
                            | "fonts"
                            | "fills"
                            | "borders"
                            | "cellStyleXfs"
                            | "cellXfs"
                            | "cellStyles"
                    )
                {
                    open = Some((name, reader.last_event_span().end));
                }
                depth += 1;
            }
            XmlEvent::End(name) => {
                if depth == 2 {
                    if let Some((tag, start)) = open.take() {
                        if tag == name {
                            let body = &styles_xml[start..reader.last_event_span().start];
                            match tag {
                                "numFmts" if sections.num_fmts.is_none() => {
                                    sections.num_fmts = Some(body)
                                }
                                "fonts" if sections.fonts.is_none() => sections.fonts = Some(body),
                                "fills" if sections.fills.is_none() => sections.fills = Some(body),
                                "borders" if sections.borders.is_none() => {
                                    sections.borders = Some(body)
                                }
                                "cellStyleXfs" if sections.cell_style_xfs.is_none() => {
                                    sections.cell_style_xfs = Some(body)
                                }
                                "cellXfs" if sections.cell_xfs.is_none() => {
                                    sections.cell_xfs = Some(body)
                                }
                                "cellStyles" if sections.cell_styles.is_none() => {
                                    sections.cell_styles = Some(body)
                                }
                                _ => {}
                            }
                        }
                    }
                }
                depth = depth.saturating_sub(1);
            }
            XmlEvent::Text(_) => {}
        }
    }
    sections
}
