//! Full-parity OASIS ODF 1.3 spreadsheet (`.ods`) codec module inside `sheet_engine`,
//! backed by `xlsx6::ooxml::read_opc_zip_with_limits` + `decode_preflight::preflight_ods_budget`
//! + `ZipArchiveCodec::pack_compressed` (`mimetype` first & STORED + 90:1 self-save ratio guard).

pub(crate) mod bounds;
pub(crate) mod cell_styles;
pub(crate) mod date_system;
pub(crate) mod default_style;
pub(crate) mod filter;
pub(crate) mod grid;
pub(crate) mod links;
pub(crate) mod meta;
pub(crate) mod names;
pub(crate) mod numfmt;
pub(crate) mod open_formula_syntax;
pub(crate) mod page;
pub(crate) mod protect;
pub(crate) mod rules;
pub(crate) mod rules_read;
pub(crate) mod shapes;
pub(crate) mod sparklines;
pub(crate) mod structured_cells;
pub(crate) mod styles;
pub(crate) mod tables;
pub(crate) mod view;
pub(crate) mod whatif;

use std::fmt::Write;

use cell_styles::parse_named_cell_styles;
use default_style::{
    read_default_styles, table_col_width_attrs, table_columns_xml, table_row_height_attr,
    workbook_default_row_height,
};
use grid::{read_ods_sheets, read_ods_sheets_with_named};
use names::LOEXT_NS;
use numfmt::{EO_NS, NUMBER_NS};
use page::title_end;
use rules::{OdsRuleTable, CALCEXT_NS};
use shapes::{OdsShapeStyles, DRAW_NS, SVG_NS};
use styles::OdsStyleTable;
use view::{read_views, settings_xml, GroupWriter, TabStyles, TABLEOOO_NS};
use whatif::OdsDataTableSweep;

use crate::cell_type::CellValueKind;
use crate::sheet_styling::sheet_layout_runs::run_contains;
use crate::sheet_styling::sheet_spill::SpillCover;
use crate::sheet_styling::{hides_every_sheet, IdMemo, SheetStyling};
use crate::{
    ConsorsOfficeError, OdfCodec, OdsUnpacked, XlsxFormulaCache, XmlSanitizer, ZipArchiveCodec,
    ZipSecurityPolicy,
};

struct RuleContext<'a> {
    table: &'a OdsRuleTable,
    sheet: usize,
    stylings: &'a [SheetStyling],
    sheet_names: &'a [&'a str],
}

fn push_empty_rows(content: &mut String, gap: u32, style_attr: &str) {
    if gap == 1 {
        content.push_str(&format!(
            "<table:table-row{style_attr}><table:table-cell/></table:table-row>"
        ));
    } else {
        content.push_str(&format!(
            "<table:table-row{style_attr} table:number-rows-repeated=\"{gap}\"><table:table-cell/></table:table-row>"
        ));
    }
}

fn push_empty_cells(content: &mut String, gap: u32) {
    if gap == 1 {
        content.push_str("<table:table-cell/>");
    } else {
        content.push_str(&format!(
            "<table:table-cell table:number-columns-repeated=\"{gap}\"/>"
        ));
    }
}

fn build_ods_grid<'a>(
    cells: &'a [(u32, u32, String)],
    styling: Option<&SheetStyling>,
    rules: &RuleContext<'_>,
    blank: &'a String,
) -> std::collections::BTreeMap<u32, std::collections::BTreeMap<u32, &'a String>> {
    let mut grid: std::collections::BTreeMap<u32, std::collections::BTreeMap<u32, &String>> =
        std::collections::BTreeMap::new();
    for (row, col, raw) in cells {
        grid.entry(*row).or_default().insert(*col, raw);
    }
    if let Some(st) = styling {
        for (&(row, col), style) in &st.cells {
            if !style.is_plain() {
                grid.entry(row).or_default().entry(col).or_insert(blank);
            }
        }
        for (row, col) in rules.table.blank_cells(&st.rules) {
            grid.entry(row).or_default().entry(col).or_insert(blank);
        }
        for &(row, col) in st.links.keys() {
            grid.entry(row).or_default().entry(col).or_insert(blank);
        }
        for row in 0..title_end(st.page.title_rows).unwrap_or(0) {
            grid.entry(row).or_default();
        }
        for &(first, last, _) in &st.outline.rows {
            for row in first..=last {
                grid.entry(row).or_default();
            }
        }
        for &row in st.row_heights.keys() {
            grid.entry(row).or_default();
        }
        for row in st.filter_hidden_runs().flat_map(|&(a, b)| a..=b) {
            grid.entry(row).or_default();
        }
        for &row in &st.page.row_breaks {
            if (1..=OdfCodec::MAX_ROWS).contains(&row) {
                grid.entry(row).or_default();
            }
        }
        let mut dt_budget = 0u64;
        for t in &st.what_if.data_tables {
            let n = t.cells();
            if dt_budget + n > crate::sheet_styling::sheet_whatif::MAX_SHEET_DATA_TABLE_CELLS {
                break;
            }
            dt_budget += n;
            for r in t.first_row..=t.last_row {
                let row_map = grid.entry(r).or_default();
                for c in t.first_col..=t.last_col {
                    row_map.entry(c).or_insert(blank);
                }
            }
        }
    }
    grid
}

fn automatic_styles_with_rules(
    styles: &OdsStyleTable,
    rules: &OdsRuleTable,
    tabs: &TabStyles,
    shape_styles_xml: &str,
) -> String {
    let base = styles.automatic_styles_xml();
    let extra = rules.styles_xml() + &tabs.xml() + shape_styles_xml;
    if extra.is_empty() {
        base
    } else if base.is_empty() {
        format!("<office:automatic-styles>{extra}</office:automatic-styles>")
    } else {
        base.replace(
            "</office:automatic-styles>",
            &format!("{extra}</office:automatic-styles>"),
        )
    }
}

fn push_ods_cell(
    content: &mut String,
    (row, col): (u32, u32),
    raw: &str,
    kind: CellValueKind,
    cached: Option<&crate::XlsxCachedValue>,
    style_attr: &str,
) {
    if raw.is_empty() {
        content.push_str(&format!("<table:table-cell{style_attr}/>"));
        return;
    }
    match kind {
        CellValueKind::Formula => {
            if let Some(formula) = raw.strip_prefix('=') {
                let of_expr = OdfCodec::to_open_formula_syntax(formula);
                let escaped_formula = XmlSanitizer::escape(&of_expr);
                match cached {
                    Some(crate::XlsxCachedValue::Number(n)) if n.is_finite() => {
                        let disp = crate::sheet_engine::format_general_number(*n);
                        content.push_str(&format!(
                            "<table:table-cell row=\"{row}\" col=\"{col}\"{style_attr} table:formula=\"of:={escaped_formula}\" office:value-type=\"float\" office:value=\"{n}\"><text:p>{disp}</text:p></table:table-cell>"
                        ));
                    }
                    Some(crate::XlsxCachedValue::Boolean(b)) => {
                        let disp = if *b { "TRUE" } else { "FALSE" };
                        let val = if *b { "true" } else { "false" };
                        content.push_str(&format!(
                            "<table:table-cell row=\"{row}\" col=\"{col}\"{style_attr} table:formula=\"of:={escaped_formula}\" office:value-type=\"boolean\" office:boolean-value=\"{val}\"><text:p>{disp}</text:p></table:table-cell>"
                        ));
                    }
                    Some(crate::XlsxCachedValue::Text(text)) => {
                        content.push_str(&format!(
                            "<table:table-cell row=\"{row}\" col=\"{col}\"{style_attr} table:formula=\"of:={escaped_formula}\" office:value-type=\"string\"><text:p>{}</text:p></table:table-cell>",
                            XmlSanitizer::escape(text)
                        ));
                    }
                    _ => {
                        content.push_str(&format!(
                            "<table:table-cell row=\"{row}\" col=\"{col}\"{style_attr} table:formula=\"of:={escaped_formula}\"/>"
                        ));
                    }
                }
            } else {
                content.push_str(&format!(
                    "<table:table-cell row=\"{row}\" col=\"{col}\"{style_attr} office:value-type=\"string\"><text:p>{}</text:p></table:table-cell>",
                    XmlSanitizer::escape(raw)
                ));
            }
        }
        CellValueKind::Number
            if crate::cell_numbers::numeric_cell_value(raw).is_some()
                || raw.trim().parse::<f64>().is_ok_and(f64::is_finite) =>
        {
            let escaped_val = XmlSanitizer::escape(raw);
            content.push_str(&format!(
                "<table:table-cell row=\"{row}\" col=\"{col}\"{style_attr} office:value-type=\"float\" office:value=\"{escaped_val}\"><text:p>{escaped_val}</text:p></table:table-cell>"
            ));
        }
        CellValueKind::Boolean => {
            let truthy = !raw.trim().eq_ignore_ascii_case("FALSE") && raw.trim() != "0";
            let (val, disp) = if truthy {
                ("true", "TRUE")
            } else {
                ("false", "FALSE")
            };
            content.push_str(&format!(
                "<table:table-cell row=\"{row}\" col=\"{col}\"{style_attr} office:value-type=\"boolean\" office:boolean-value=\"{val}\"><text:p>{disp}</text:p></table:table-cell>"
            ));
        }
        CellValueKind::Error => {
            content.push_str(&format!(
                "<table:table-cell row=\"{row}\" col=\"{col}\"{style_attr} calcext:value-type=\"error\"><text:p>{}</text:p></table:table-cell>",
                XmlSanitizer::escape(raw)
            ));
        }
        CellValueKind::Text | CellValueKind::Number => {
            content.push_str(&format!(
                "<table:table-cell row=\"{row}\" col=\"{col}\"{style_attr} office:value-type=\"string\"><text:p>{}</text:p></table:table-cell>",
                XmlSanitizer::escape(raw)
            ));
        }
    }
}

#[expect(
    clippy::too_many_arguments,
    reason = "ODS table writer threads sheet index, cells, cache, styling, and precomputed style tables"
)]
fn push_ods_table(
    content: &mut String,
    sheet_idx: usize,
    sheet_name: &str,
    cells: &[(u32, u32, String)],
    cache: Option<&XlsxFormulaCache>,
    styling: Option<&SheetStyling>,
    wb_default_row_height: Option<crate::RowHeight>,
    (style_table, rules, tab_styles, shape_styles): (
        &OdsStyleTable,
        &RuleContext<'_>,
        &TabStyles,
        &OdsShapeStyles,
    ),
) {
    let blank = String::new();
    let grid = build_ods_grid(cells, styling, rules, &blank);
    let tab_style = styling
        .and_then(|st| tab_styles.name(st))
        .map_or(String::new(), |name| {
            format!(" table:style-name=\"{name}\"")
        });
    let print_ranges = styling.map_or(String::new(), |st| {
        page::print_ranges_attr(sheet_name, &st.page)
    });
    let protect_attrs = styling
        .and_then(|st| st.protect.as_ref())
        .map_or(String::new(), protect::table_attrs);
    let col_width_attrs = styling
        .map(|st| table_col_width_attrs(st.default_col_width))
        .unwrap_or_default();
    let row_height_attr = table_row_height_attr(
        styling.and_then(|st| st.default_row_height),
        wb_default_row_height,
    );
    content.push_str(&format!(
        "<table:table table:name=\"{}\"{tab_style}{print_ranges}{protect_attrs}{col_width_attrs}{row_height_attr}>",
        XmlSanitizer::escape(sheet_name)
    ));
    if let Some(protect) = styling.and_then(|st| st.protect.as_ref()) {
        content.push_str(&protect::table_protection_xml(protect));
    }
    if let Some(st) = styling {
        content.push_str(&shape_styles.table_shapes_xml(sheet_idx, st));
        content.push_str(&table_columns_xml(st, style_table));
        content.push_str(&rules.table.conditional_xml(sheet_name, &st.rules));
    }
    let mut expected_row: u32 = 0;
    let default_style = styling
        .and_then(SheetStyling::user_default_row_height)
        .and_then(|height| style_table.row_style_name(height))
        .map_or(String::new(), |name| {
            format!(" table:style-name=\"{name}\"")
        });
    let mut ids = IdMemo::new();
    let mut validations = rules.table.validation_sweep(rules.sheet);
    let no_levels = crate::Outline::default();
    let outline = styling.map_or(&no_levels, |st| &st.outline);
    let mut groups = GroupWriter::new(
        "table:table-row-group",
        &outline.rows,
        &outline.collapsed_rows,
        &outline.open_rows,
    );
    let header_end = styling.and_then(|st| title_end(st.page.title_rows));
    let matrices: std::collections::HashMap<(u32, u32), crate::SpillRef> = styling
        .map(|st| st.spills.iter().map(|r| ((r.row, r.col), *r)).collect())
        .unwrap_or_default();
    let mut spill_cover = styling
        .map(|st| &st.spills)
        .filter(|spills| !spills.is_empty())
        .map(|spills| SpillCover::new(spills));
    let mut data_tables = styling.and_then(|st| {
        (!st.what_if.data_tables.is_empty())
            .then(|| OdsDataTableSweep::new(&st.what_if.data_tables))
    });
    for (row, row_cells) in grid {
        validations.enter_row(row);
        if let Some(cover) = spill_cover.as_mut() {
            cover.enter_row(row);
        }
        if let Some(sweep) = data_tables.as_mut() {
            sweep.enter_row(row);
        }
        if row > expected_row {
            groups.close_all(content);
            push_empty_rows(content, row - expected_row, &default_style);
        }
        if row == 0 && header_end.is_some() {
            content.push_str("<table:table-header-rows>");
        }
        groups.move_to(content, row);
        let filtered = styling.is_some_and(|st| st.filter_hides(row));
        let folded = styling.is_some_and(|st| run_contains(&st.outline.collapsed_rows, row));
        let visibility = if filtered {
            " table:visibility=\"filter\""
        } else if folded {
            " table:visibility=\"collapse\""
        } else {
            ""
        };
        let row_break = styling.is_some_and(|st| st.page.row_breaks.binary_search(&row).is_ok());
        let row_height = styling
            .and_then(|st| st.row_heights.get(&row).copied())
            .or_else(|| styling.and_then(SheetStyling::user_default_row_height));
        let height_style = style_table
            .row_style_name_with_break(row_height, row_break)
            .map_or(String::new(), |name| {
                format!(" table:style-name=\"{name}\"")
            });
        let _ = write!(content, "<table:table-row{visibility}{height_style}>");
        let mut expected_col: u32 = 0;
        for (col, raw) in row_cells {
            if col > expected_col {
                push_empty_cells(content, col - expected_col);
            }
            let style_attr = styling
                .and_then(|st| match st.cells.get(&(row, col)) {
                    Some(style) => style_table.cell_style_name(style, st, &mut ids),
                    None if st.cell_unlocked(row, col) => style_table.unlocked_name(),
                    None => None,
                })
                .map_or(String::new(), |name| {
                    format!(" table:style-name=\"{name}\"")
                })
                + validations.attr_at(col);
            let cached = cache.and_then(|c| c.get(&(row, col)));
            let raw_kind = styling.map_or_else(
                || CellValueKind::infer(raw),
                |st| st.cell_kind(row, col, raw),
            );
            let style_attr = match matrices.get(&(row, col)) {
                Some(area) if raw_kind == CellValueKind::Formula => format!(
                    "{style_attr} table:number-matrix-columns-spanned=\"{}\" table:number-matrix-rows-spanned=\"{}\"",
                    area.cols, area.rows
                ),
                _ => style_attr,
            };
            let filled = raw_kind == CellValueKind::Formula
                && spill_cover
                    .as_ref()
                    .is_some_and(|cover| cover.covered_after_anchor(row, col));
            let kind = if filled {
                CellValueKind::Text
            } else {
                raw_kind
            };
            let dt_formula = if raw_kind == CellValueKind::Formula {
                None
            } else {
                data_tables
                    .as_ref()
                    .and_then(|sweep| sweep.formula_at(row, col))
            };
            let style_attr = if let Some(of_expr) = dt_formula {
                format!(
                    "{style_attr} table:formula=\"of:={}\"",
                    XmlSanitizer::escape(&of_expr)
                )
            } else {
                style_attr
            };
            let at = content.len();
            push_ods_cell(content, (row, col), raw, kind, cached, &style_attr);
            if !filled {
                if let Some(link) = styling.and_then(|st| st.links.get(&(row, col))) {
                    links::wrap_first_paragraph(content, at, link);
                }
            }
            expected_col = col.saturating_add(1);
        }
        content.push_str("</table:table-row>");
        expected_row = row.saturating_add(1);
        if header_end == Some(row + 1) {
            groups.close_all(content);
            content.push_str("</table:table-header-rows>");
        }
    }
    groups.close_all(content);
    if !default_style.is_empty() && expected_row <= OdfCodec::MAX_ROWS {
        push_empty_rows(
            content,
            OdfCodec::MAX_ROWS + 1 - expected_row,
            &default_style,
        );
    }
    content.push_str(&structured_cells::names_xml(
        rules.stylings,
        rules.sheet_names,
        Some(sheet_name),
    ));
    if let Some(st) = styling {
        content.push_str(&sparklines::sparklines_xml(sheet_name, &st.sparklines));
    }
    content.push_str("</table:table>");
}

fn show_one_sheet(stylings: &mut [(String, SheetStyling)]) {
    if !stylings.is_empty() && stylings.iter().all(|(_, s)| s.hidden) {
        crate::SheetState::Visible.apply(&mut stylings[0].1);
    }
}

fn apply_views(
    stylings: &mut [(String, SheetStyling)],
    settings: Option<&str>,
) -> Result<(), ConsorsOfficeError> {
    let Some(settings) = settings else {
        return Ok(());
    };
    if let Some((_, first)) = stylings.first_mut() {
        crate::sheet_styling::sheet_calc_options::read_ods_config_settings(
            settings,
            &mut first.calc_options,
        );
    }
    crate::sheet_engine::xlsx::xlsx_sheet_meta::read_ods_meta_config(
        settings,
        stylings,
        OdfCodec::MAX_ROWS,
        OdfCodec::MAX_COLS,
    )?;
    let mut views = read_views(settings);
    for (name, styling) in stylings {
        if let Some(table) = views.remove(name.as_str()) {
            (styling.freeze, styling.view) = (table.freeze, table.view);
        }
    }
    Ok(())
}

fn finish_ods_stylings(
    content_xml: &str,
    meta_xml: Option<&str>,
    settings: Option<&str>,
    styles: Option<&str>,
    pictures: &std::collections::HashMap<String, Vec<u8>>,
    named_styles: Vec<crate::sheet_styling::sheet_cell_styles::NamedCellStyle>,
    stylings: &mut [(String, SheetStyling)],
) -> Result<(), ConsorsOfficeError> {
    apply_views(stylings, settings)?;
    page::read_pages(content_xml, styles, pictures, stylings);
    names::read_names(content_xml, stylings);
    sparklines::read_sparklines(content_xml, stylings);
    shapes::read_shapes(content_xml, styles, stylings)?;
    tables::read_tables(content_xml, stylings)?;
    protect::read_protection(content_xml, stylings)?;
    date_system::read_date_system(content_xml, stylings);
    if let Some((_, first)) = stylings.first_mut() {
        if !named_styles.is_empty() {
            first.cell_styles = std::sync::Arc::new(named_styles);
        }
        first.properties = crate::ooxml_shared_parts::read_odf_meta_properties(meta_xml, true);
    }
    show_one_sheet(stylings);
    Ok(())
}

/// Packs multi-sheet workbook + full `SheetStyling` into an ODF 1.3 `.ods` archive with
/// `mimetype` first & STORED and a 90:1 self-save ratio guard.
pub(crate) fn pack_ods(
    sheets: &[OdsUnpacked],
    caches: &[XlsxFormulaCache],
    stylings: &[SheetStyling],
) -> Result<Vec<u8>, ConsorsOfficeError> {
    bounds::validate_ods_bounds(sheets, stylings)?;
    let shown;
    let stylings = if hides_every_sheet(stylings, sheets.len()) {
        shown = SheetStyling::with_first_shown(stylings);
        &shown[..]
    } else {
        stylings
    };
    let style_table = OdsStyleTable::build(stylings);
    let rule_table = OdsRuleTable::build(stylings);
    let tab_styles = TabStyles::build(stylings);
    let shape_styles = OdsShapeStyles::build(stylings)?;

    let mut content = String::from(
        "<?xml version=\"1.0\" encoding=\"UTF-8\"?><office:document-content xmlns:office=\"urn:oasis:names:tc:opendocument:xmlns:office:1.0\" xmlns:text=\"urn:oasis:names:tc:opendocument:xmlns:text:1.0\" xmlns:table=\"urn:oasis:names:tc:opendocument:xmlns:table:1.0\" xmlns:style=\"urn:oasis:names:tc:opendocument:xmlns:style:1.0\" xmlns:fo=\"urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0\" xmlns:xlink=\"http://www.w3.org/1999/xlink\" office:version=\"1.2\"",
    );
    content.push_str(&format!(
        " xmlns:number=\"{NUMBER_NS}\" xmlns:eo=\"{EO_NS}\" xmlns:loext=\"{LOEXT_NS}\" xmlns:calcext=\"{CALCEXT_NS}\" xmlns:tableooo=\"{TABLEOOO_NS}\" xmlns:draw=\"{DRAW_NS}\" xmlns:svg=\"{SVG_NS}\">"
    ));
    content.push_str(&automatic_styles_with_rules(
        &style_table,
        &rule_table,
        &tab_styles,
        shape_styles.automatic_styles_xml(),
    ));
    content.push_str("<office:body><office:spreadsheet");
    if let Some(protect) = stylings.first().and_then(|st| st.workbook_protect.as_ref()) {
        content.push_str(&protect::body_attrs(protect));
    }
    content.push('>');
    content.push_str(&date_system::calculation_settings_xml(stylings));

    let default_sheet = vec![("Sheet1".to_string(), Vec::new())];
    let active_sheets = if sheets.is_empty() {
        default_sheet.as_slice()
    } else {
        sheets
    };
    let names: Vec<&str> = active_sheets.iter().map(|(n, _)| n.as_str()).collect();
    let mut used_table_names: std::collections::HashSet<String> =
        names.iter().map(|n| n.to_lowercase()).collect();
    let default_font = stylings.first().and_then(|st| st.default_font.as_ref());
    let wb_default_row_height = workbook_default_row_height(stylings, active_sheets.len());
    content.push_str(&rule_table.validations_xml(stylings, &names));
    for (sheet_idx, (sheet_name, cells)) in active_sheets.iter().enumerate() {
        let rules = RuleContext {
            table: &rule_table,
            sheet: sheet_idx,
            stylings,
            sheet_names: &names,
        };
        let cells = structured_cells::range_formulas(cells, sheet_idx, &names, stylings);
        push_ods_table(
            &mut content,
            sheet_idx,
            sheet_name,
            &cells,
            caches.get(sheet_idx),
            stylings.get(sheet_idx),
            wb_default_row_height,
            (&style_table, &rules, &tab_styles, &shape_styles),
        );
        if let Some(st) = stylings.get(sheet_idx) {
            whatif::push_ods_scenario_tables(
                &mut content,
                sheet_name,
                &st.what_if,
                &mut used_table_names,
            );
        }
    }

    content.push_str(&structured_cells::names_xml(stylings, &names, None));
    content.push_str(&tables::database_ranges_xml(stylings, &names));
    content.push_str("</office:spreadsheet></office:body></office:document-content>");
    XmlSanitizer::validate_safe_xml(&content)?;

    let settings = settings_xml(&names, stylings);
    let named_styles = stylings
        .first()
        .map_or(&[][..], |st| st.cell_styles.as_slice());
    let mut hf_media = crate::rich_image_writers::MediaParts::new();
    let mut page_styles = page::styles_xml(
        tab_styles.layouts(),
        stylings.iter().any(|st| !st.links.is_empty()),
        default_font,
        wb_default_row_height,
        named_styles,
        &mut hf_media,
    );
    if !shape_styles.gradients_xml().is_empty() {
        if !page_styles.contains("xmlns:draw=") {
            page_styles = page_styles.replacen(
                "<office:document-styles ",
                &format!("<office:document-styles xmlns:draw=\"{DRAW_NS}\" "),
                1,
            );
        }
        page_styles = page_styles.replacen(
            "</office:styles>",
            &format!("{}</office:styles>", shape_styles.gradients_xml()),
            1,
        );
    }
    let wb_props = stylings
        .first()
        .map(|s| &s.properties)
        .filter(|p| !p.is_empty());
    let meta = wb_props.map(|p| crate::ooxml_shared_parts::odf_meta_xml(p, ""));
    if let Some(m) = meta.as_deref() {
        XmlSanitizer::validate_safe_xml(m)?;
    }
    let mut media = vec![("styles.xml".to_string(), "text/xml")];
    if settings.is_some() {
        media.push(("settings.xml".to_string(), "text/xml"));
    }
    if meta.is_some() {
        media.push(("meta.xml".to_string(), "text/xml"));
    }
    media.extend(hf_media.listing());
    let manifest = OdfCodec::build_manifest_with_media(OdfCodec::MIMETYPE_ODS, &media);
    XmlSanitizer::validate_safe_xml(&page_styles)?;
    let mut parts = vec![
        (
            "mimetype".to_string(),
            OdfCodec::MIMETYPE_ODS.as_bytes().to_vec(),
        ),
        ("META-INF/manifest.xml".to_string(), manifest.into_bytes()),
        ("content.xml".to_string(), content.into_bytes()),
        ("styles.xml".to_string(), page_styles.into_bytes()),
    ];
    if let Some(settings) = settings {
        parts.push(("settings.xml".to_string(), settings.into_bytes()));
    }
    if let Some(meta) = meta {
        parts.push(("meta.xml".to_string(), meta.into_bytes()));
    }
    parts.extend(hf_media.into_entries());
    let final_bytes = ZipArchiveCodec::pack_compressed(&parts)?;
    super::codec_xlsx::ensure_openable_zip_ratio(final_bytes)
}

/// Unpacks an `.ods` archive with `xlsx6` OPC ZIP limits + PD-262 preflight + Fail-Closed sidecar
/// check + full ODF 1.3 `SheetStyling` fidelity.
pub(crate) fn unpack_ods(
    bytes: &[u8],
    with_styling: bool,
) -> Result<super::UnpackedWorkbook, ConsorsOfficeError> {
    let limits = super::consorsoffice_ooxml_limits();
    let _ = xlsx6::ooxml::read_opc_zip_with_limits(bytes, &limits.zip)
        .map_err(super::map_ooxml_error)?;
    let entries = ZipArchiveCodec::unpack(bytes, &ZipSecurityPolicy::default())?;
    super::decode_preflight::preflight_ods_budget(&entries)?;

    // Reject corrupt/bomb/XXE optional sidecars Fail-Closed (never swallow errors).
    if let Some(sidecar) = entries.iter().find(|e| e.path == "META-INF/co-rules.xlsx") {
        let _ = super::codec_xlsx::unpack_xlsx_via_xlsx6(&sidecar.data, true)?;
    }

    let get_utf8 = |path: &str| -> Result<Option<String>, ConsorsOfficeError> {
        let Some(entry) = entries.iter().find(|e| e.path == path) else {
            return Ok(None);
        };
        let text = std::str::from_utf8(&entry.data)
            .map_err(|_| ConsorsOfficeError::InvalidUtf8(format!("ODS {path} UTF-8 오류")))?;
        Ok(Some(text.to_string()))
    };

    let content_xml = get_utf8("content.xml")?.ok_or_else(|| {
        ConsorsOfficeError::CorruptedContainer(
            "ODF 필수 엔트리 'content.xml'이 누락되었습니다.".to_string(),
        )
    })?;
    if !with_styling {
        let sheets = read_ods_sheets(&content_xml)?;
        return Ok((sheets, Vec::new()));
    }
    let meta_xml = get_utf8("meta.xml")?;
    let settings_xml = get_utf8("settings.xml")?;
    let styles_xml = get_utf8("styles.xml")?;

    const MAX_PICTURE_PARTS: usize = 256;
    const MAX_TOTAL_PICTURE_BYTES: usize = 64 * 1024 * 1024;
    let mut pictures = std::collections::HashMap::new();
    let mut total_picture_bytes = 0usize;
    for entry in &entries {
        if pictures.len() >= MAX_PICTURE_PARTS {
            break;
        }
        if !entry.path.starts_with("Pictures/") || entry.path.ends_with('/') {
            continue;
        }
        if entry.data.is_empty()
            || entry.data.len() > crate::rich_image::MAX_IMAGE_BYTES
            || total_picture_bytes.saturating_add(entry.data.len()) > MAX_TOTAL_PICTURE_BYTES
        {
            continue;
        }
        total_picture_bytes += entry.data.len();
        pictures.insert(entry.path.clone(), entry.data.clone());
    }

    let defaults = read_default_styles(styles_xml.as_deref(), &content_xml)?;
    let named_styles = parse_named_cell_styles(styles_xml.as_deref());
    let (sheets, mut stylings) =
        read_ods_sheets_with_named(&content_xml, &defaults, Some(&named_styles))?;
    finish_ods_stylings(
        &content_xml,
        meta_xml.as_deref(),
        settings_xml.as_deref(),
        styles_xml.as_deref(),
        &pictures,
        named_styles.styles,
        &mut stylings,
    )?;
    Ok((sheets, stylings))
}
