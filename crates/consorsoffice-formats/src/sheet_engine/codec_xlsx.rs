//! OOXML `.xlsx` / `.xlsm` / `.xltx` and Agile-encrypted `.xlsx` adapter backed by `xlsx6`.
//!
//! Enforces ConsorsOffice PD-262 Fail-Closed security budgets (`OoxmlSecurityLimits::strict()`
//! clamped to 4,096 entries / 100:1 ratio / 64 MiB per entry / 256 MiB total and
//! `AgileCryptoLimits::strict()` clamped to `spinCount <= 1_000_000`).

use std::sync::Arc;

use xlsx6::edit::{
    CellInput, CellNote as Xlsx6Note, DataTableFormulaSpec, IgnoredErrorEntry, WatchWindowEntry,
    WorkbookEngine as Xlsx6Workbook,
};
use xlsx6::grid::{
    BorderEdge as Xlsx6BorderEdge, BorderKind as Xlsx6BorderKind, BorderSpec, CellAddr, CellRect,
    CellValue, ColorSpec, DateSystem, FillSpec, FontSpec, FreezePane, HAlign as Xlsx6HAlign,
    HyperlinkSpec, HyperlinkTarget, PageMargins, PageOrientation as Xlsx6PageOrientation,
    PageSetup, SheetId, SheetVisibility, Sqref, Style as Xlsx6Style, VAlign as Xlsx6VAlign,
};
use xlsx6::ooxml::{AgileEncryptionProfile, AgileEntropy};

use crate::{
    format_sqref, parse_sqref, resolve_code, resolve_font_name, BorderEdge, BorderLine,
    CellBorders, CellBox, CellStyle, CellValueKind, ConsorsOfficeError, FontTable, Freeze, HAlign,
    NumFmtTable, OdsUnpacked, PageMargins as FormatsPageMargins, SheetCellNote, SheetIgnoredError,
    SheetStyling, SheetTable, VAlign, WorkbookWatchItem, XlsxCachedValue, XlsxFormulaCache,
};

use super::workbook::raw_to_cell_input;
use super::{
    consorsoffice_agile_crypto_limits, consorsoffice_ooxml_limits, format_general_number,
    map_crypto_error, map_engine_error, map_ooxml_error, FormulaError, PackedCellCoordinate,
};

fn to_xlsx6_border_kind(line: BorderLine) -> Option<Xlsx6BorderKind> {
    match line {
        BorderLine::None => None,
        BorderLine::Thin => Some(Xlsx6BorderKind::Thin),
        BorderLine::Thick => Some(Xlsx6BorderKind::Thick),
        BorderLine::Dashed => Some(Xlsx6BorderKind::Dashed),
        BorderLine::Dotted => Some(Xlsx6BorderKind::Dotted),
        BorderLine::Double => Some(Xlsx6BorderKind::Double),
    }
}

fn from_xlsx6_border_kind(kind: Option<Xlsx6BorderKind>) -> BorderLine {
    match kind {
        None | Some(Xlsx6BorderKind::None) => BorderLine::None,
        Some(Xlsx6BorderKind::Thin) => BorderLine::Thin,
        Some(Xlsx6BorderKind::Medium) | Some(Xlsx6BorderKind::Thick) => BorderLine::Thick,
        Some(Xlsx6BorderKind::Dashed) => BorderLine::Dashed,
        Some(Xlsx6BorderKind::Dotted) => BorderLine::Dotted,
        Some(Xlsx6BorderKind::Double) => BorderLine::Double,
    }
}

fn to_xlsx6_border_edge(edge: BorderEdge) -> Xlsx6BorderEdge {
    Xlsx6BorderEdge {
        kind: to_xlsx6_border_kind(edge.line()),
        color: ColorSpec::Argb(0xFF00_0000 | (edge.rgb() & 0x00FF_FFFF)),
    }
}

fn from_xlsx6_border_edge(edge: &Xlsx6BorderEdge, theme: &xlsx6::grid::ThemePalette) -> BorderEdge {
    let line = from_xlsx6_border_kind(edge.kind);
    if line == BorderLine::None {
        return BorderEdge::NONE;
    }
    let rgb = edge
        .color
        .resolve_argb(theme)
        .map_or(0x0000_0000, |a| a & 0x00FF_FFFF);
    BorderEdge::new(line, rgb)
}

fn cell_style_to_xlsx6(style: &CellStyle, styling: &SheetStyling) -> Xlsx6Style {
    let mut font = FontSpec::default();
    if style.font != 0 {
        if let Some(name) = resolve_font_name(style.font, &styling.fonts) {
            font.name = name.to_string();
        }
    }
    if let Some(pt) = style.size_pt {
        font.size_half_pt = (pt * 2.0).round().clamp(2.0, 818.0) as u16;
    }
    font.bold = style.bold;
    font.italic = style.italic;
    font.underline = style.underline;
    font.strike = style.strike;
    if let Some(rgb) = style.font_color {
        font.color = ColorSpec::Argb(0xFF00_0000 | (rgb & 0x00FF_FFFF));
    }
    let fill = style.fill.map_or(FillSpec::None, |rgb| {
        FillSpec::Solid(ColorSpec::Argb(0xFF00_0000 | (rgb & 0x00FF_FFFF)))
    });
    let border = BorderSpec {
        left: to_xlsx6_border_edge(style.borders.left),
        right: to_xlsx6_border_edge(style.borders.right),
        top: to_xlsx6_border_edge(style.borders.top),
        bottom: to_xlsx6_border_edge(style.borders.bottom),
    };
    let num_fmt = (style.num_fmt != 0)
        .then(|| resolve_code(style.num_fmt, &styling.num_fmts).map(str::to_string))
        .flatten();
    let h_align = match style.h_align {
        HAlign::General => Xlsx6HAlign::General,
        HAlign::Left => Xlsx6HAlign::Left,
        HAlign::Center => Xlsx6HAlign::Center,
        HAlign::Right => Xlsx6HAlign::Right,
    };
    let v_align = match style.v_align {
        VAlign::Bottom => Xlsx6VAlign::Bottom,
        VAlign::Center => Xlsx6VAlign::Center,
        VAlign::Top => Xlsx6VAlign::Top,
    };
    let mut out = Xlsx6Style::new();
    out.font = font;
    out.fill = fill;
    out.border = border;
    out.num_fmt = num_fmt;
    out.h_align = h_align;
    out.v_align = v_align;
    out.wrap_text = style.wrap;
    out.indent = style.indent;
    out
}

fn xlsx6_style_to_cell_style(
    xs: &Xlsx6Style,
    theme: &xlsx6::grid::ThemePalette,
    num_fmt_table: &mut NumFmtTable,
    font_table: &mut FontTable,
) -> CellStyle {
    let font_color = xs.font.color.resolve_argb(theme).map(|a| a & 0x00FF_FFFF);
    let fill = match &xs.fill {
        FillSpec::Solid(color) => color.resolve_argb(theme).map(|a| a & 0x00FF_FFFF),
        _ => None,
    };
    let borders = CellBorders {
        top: from_xlsx6_border_edge(&xs.border.top, theme),
        right: from_xlsx6_border_edge(&xs.border.right, theme),
        bottom: from_xlsx6_border_edge(&xs.border.bottom, theme),
        left: from_xlsx6_border_edge(&xs.border.left, theme),
    };
    let num_fmt = xs
        .num_fmt
        .as_deref()
        .map_or(0, |code| num_fmt_table.intern(code));
    let font = if xs.font.name.is_empty() || xs.font.name == "Liberation Sans" {
        0
    } else {
        font_table.intern(&xs.font.name)
    };
    let h_align = match xs.h_align {
        Xlsx6HAlign::Left | Xlsx6HAlign::Justify => HAlign::Left,
        Xlsx6HAlign::Center => HAlign::Center,
        Xlsx6HAlign::Right => HAlign::Right,
        _ => HAlign::General,
    };
    let v_align = match xs.v_align {
        Xlsx6VAlign::Top => VAlign::Top,
        Xlsx6VAlign::Center => VAlign::Center,
        _ => VAlign::Bottom,
    };
    let size_pt = (xs.font.size_half_pt != 22 && xs.font.size_half_pt >= 2)
        .then(|| f64::from(xs.font.size_half_pt) / 2.0);
    CellStyle {
        bold: xs.font.bold,
        italic: xs.font.italic,
        underline: xs.font.underline,
        strike: xs.font.strike,
        size_pt,
        num_fmt,
        font,
        font_color,
        fill,
        h_align,
        v_align,
        wrap: xs.wrap_text,
        borders,
        indent: xs.indent.min(crate::MAX_CELL_INDENT),
        ..CellStyle::default()
    }
}

/// Converts ConsorsOffice sheets, formula caches, and stylings into an [`Xlsx6Workbook`].
pub fn build_xlsx6_workbook(
    sheets: &[OdsUnpacked],
    caches: &[XlsxFormulaCache],
    stylings: &[SheetStyling],
) -> Result<Xlsx6Workbook, ConsorsOfficeError> {
    let default_sheet = vec![("Sheet1".to_string(), Vec::new())];
    let active = if sheets.is_empty() {
        default_sheet.as_slice()
    } else {
        sheets
    };
    super::codec_meta::validate_stylings_before_write(active, stylings)?;
    let default_font = stylings.first().and_then(|s| s.default_font.as_ref());
    let mut eng = match default_font {
        Some(df) => Xlsx6Workbook::with_default_font(active[0].0.as_str(), df.name(), df.size_pt()),
        None => Xlsx6Workbook::new(active[0].0.as_str()),
    };
    if stylings.first().is_some_and(|s| s.date1904) {
        eng.set_date_system(DateSystem::Excel1904);
    }

    let states = crate::sheet_styling::sheet_states(active.len(), stylings);
    for (idx, (name, cells)) in active.iter().enumerate() {
        let sid = if idx == 0 {
            SheetId(0)
        } else {
            eng.add_sheet(name.as_str())
        };
        let styling = stylings.get(idx);
        let cache = caches.get(idx);

        // Pre-intern cell styles.
        let mut style_ids = std::collections::HashMap::new();
        if let Some(st) = styling {
            for (&(r, c), cs) in &st.cells {
                if !cs.is_plain() {
                    let xs = cell_style_to_xlsx6(cs, st);
                    let xid = eng.styles_registry_mut().intern_style(&xs);
                    style_ids.insert((r, c), xid);
                }
            }
        }

        // Write cells (and styled empty cells).
        let mut written = std::collections::HashSet::with_capacity(cells.len());
        for (r, c, raw) in cells {
            let coord = PackedCellCoordinate::new(*r, *c)?;
            let addr = coord.to_xlsx6_addr()?;
            written.insert((*r, *c));
            let kind = styling.and_then(|st| st.explicit_cell_kind(*r, *c, raw));
            let input = raw_to_cell_input(raw, kind);
            let x_style = style_ids.get(&(*r, *c)).copied().unwrap_or_default();
            match input {
                CellInput::Formula(f) => {
                    let cached_val = cache
                        .and_then(|m| m.get(&(*r, *c)))
                        .map(|cv| match cv {
                            XlsxCachedValue::Number(n) => CellValue::Number(*n),
                            XlsxCachedValue::Text(s) => CellValue::Text(s.clone()),
                            XlsxCachedValue::Boolean(b) => CellValue::Bool(*b),
                        })
                        .unwrap_or(CellValue::Blank);
                    if let Some(sh) = eng.sheet_mut_by_id(sid) {
                        sh.set_cell(
                            addr,
                            xlsx6::grid::StoredCell {
                                raw_formula: Some(f),
                                value: cached_val,
                                style: x_style,
                                is_spill_ghost: false,
                            },
                        );
                    }
                }
                CellInput::Value(val) => {
                    if let Some(sh) = eng.sheet_mut_by_id(sid) {
                        sh.set_cell(
                            addr,
                            xlsx6::grid::StoredCell {
                                raw_formula: None,
                                value: val,
                                style: x_style,
                                is_spill_ghost: false,
                            },
                        );
                    }
                }
                CellInput::Clear => {
                    if let Some(sh) = eng.sheet_mut_by_id(sid) {
                        sh.set_cell(
                            addr,
                            xlsx6::grid::StoredCell {
                                raw_formula: None,
                                value: CellValue::Blank,
                                style: x_style,
                                is_spill_ghost: false,
                            },
                        );
                    }
                }
            }
        }
        for (&(r, c), &xid) in &style_ids {
            if !written.contains(&(r, c)) {
                if let Ok(coord) = PackedCellCoordinate::new(r, c) {
                    if let Ok(addr) = coord.to_xlsx6_addr() {
                        if let Some(sh) = eng.sheet_mut_by_id(sid) {
                            sh.set_cell(
                                addr,
                                xlsx6::grid::StoredCell {
                                    raw_formula: None,
                                    value: CellValue::Blank,
                                    style: xid,
                                    is_spill_ghost: false,
                                },
                            );
                        }
                    }
                }
            }
        }

        // Sheet-level metadata (columns, row heights, merges, freeze, visibility, page, links, notes, tables, etc.)
        if let Some(st) = styling {
            if let Some(sh) = eng.sheet_mut_by_id(sid) {
                for (&col, &px) in &st.columns {
                    let chars = (f64::from(px) - 5.0).max(1.0) / 7.0;
                    sh.set_col_width((col + 1) as u16, (col + 1) as u16, chars);
                }
                for (&row, &rh) in &st.row_heights {
                    sh.set_row_height(row + 1, f64::from(rh.centipt) / 100.0);
                }
                for b in &st.merges {
                    sh.add_merge(CellRect {
                        min_row: b.row0 + 1,
                        max_row: b.row1 + 1,
                        min_col: (b.col0 + 1) as u16,
                        max_col: (b.col1 + 1) as u16,
                    });
                }
                for &(r0, r1) in &st.hidden_rows {
                    let cap = r1.min(r0.saturating_add(50_000));
                    for r in r0..=cap {
                        sh.set_row_manual_hidden(r + 1, true);
                    }
                }
                if let Some(fr) = st.freeze {
                    let top_left_cell = CellAddr {
                        row: fr.rows.saturating_add(1),
                        col: (fr.cols.saturating_add(1)).min(u32::from(u16::MAX)) as u16,
                    };
                    sh.freeze_pane = Some(FreezePane {
                        top_left_cell,
                        x_split: fr.cols as u16,
                        y_split: fr.rows,
                    });
                }
                if let Some(rgb) = st.tab_color {
                    sh.tab_color = Some(ColorSpec::Argb(0xFF00_0000 | (rgb & 0x00FF_FFFF)));
                }
                sh.visibility = match states.get(idx).copied().unwrap_or_default() {
                    crate::SheetState::VeryHidden => SheetVisibility::VeryHidden,
                    crate::SheetState::Hidden => SheetVisibility::Hidden,
                    crate::SheetState::Visible => SheetVisibility::Visible,
                };
                if let Some(m) = st.page.margins {
                    sh.page_margins = PageMargins {
                        left: f64::from(m.left) / 1000.0,
                        right: f64::from(m.right) / 1000.0,
                        top: f64::from(m.top) / 1000.0,
                        bottom: f64::from(m.bottom) / 1000.0,
                        header: f64::from(m.header) / 1000.0,
                        footer: f64::from(m.footer) / 1000.0,
                    };
                }
                sh.set_print_options_flags(
                    st.page.grid_lines,
                    st.page.headings,
                    st.page.center_horizontal,
                    st.page.center_vertical,
                );
                let has_custom_setup = st.page.landscape
                    || st.page.paper.is_some()
                    || !matches!(st.page.scale, crate::PageScale::Percent(100));
                if has_custom_setup {
                    let (fit_to_page, fit_to_width, fit_to_height) = match st.page.scale {
                        crate::PageScale::Percent(p) => {
                            sh.page_scale_pct = Some(p);
                            (false, 1, 0)
                        }
                        crate::PageScale::Fit { width, height } => (true, width, height),
                    };
                    sh.page_setup = Some(PageSetup {
                        orientation: if st.page.landscape {
                            Xlsx6PageOrientation::Landscape
                        } else {
                            Xlsx6PageOrientation::Portrait
                        },
                        paper_size: st.page.paper.unwrap_or(1),
                        fit_to_page,
                        fit_to_width,
                        fit_to_height,
                    });
                }
                for (&(r, c), link) in &st.links {
                    if let Ok(addr) = CellAddr::new(r + 1, (c + 1) as u16) {
                        let target = if let Some(loc) = link.target.strip_prefix('#') {
                            HyperlinkTarget::InternalLocation(loc.to_string())
                        } else {
                            HyperlinkTarget::ExternalUrl(link.target.clone())
                        };
                        sh.hyperlinks.push(HyperlinkSpec {
                            range: CellRect::single(addr),
                            target,
                            location_fragment: None,
                            display: None,
                            tooltip: (!link.tip.is_empty()).then(|| link.tip.clone()),
                            uid: None,
                        });
                    }
                }
            }

            // Tables
            for tbl in &st.tables {
                let cols: Vec<&str> = tbl.columns.iter().map(String::as_str).collect();
                let _ = eng.define_table(
                    sid,
                    &tbl.name,
                    &tbl.range.to_a1(),
                    &cols,
                    tbl.header,
                    tbl.totals,
                );
            }

            // Notes/comments
            for (&packed, note) in &st.notes {
                let r = (packed >> 32) as u32;
                let c = (packed & 0xFFFF_FFFF) as u32;
                if let Ok(addr) = CellAddr::new(r + 1, (c + 1) as u16) {
                    let _ = eng.set_cell_note(
                        sid,
                        addr,
                        Xlsx6Note {
                            author: note.author.clone(),
                            text: note.text.clone(),
                            created_utc_serial: 0.0,
                            resolved: false,
                            replies: Vec::new(),
                        },
                    );
                }
            }

            // Conditional formatting & Data Validation rules
            if !st.rules.cf.is_empty() || !st.rules.dv.is_empty() {
                super::codec_rules::apply_rules_to_xlsx6(&mut eng, sid, &st.rules);
            }

            // Extended native xlsx6 metadata (default sizes, view, outline, print, protect, filter, sparklines, calcPr, theme)
            super::codec_meta::apply_extended_styling_to_xlsx6(&mut eng, sid, st, idx == 0);

            // Ignored errors
            for ie in &st.ignored_errors {
                let rects: Vec<CellRect> = parse_sqref(&ie.sqref)
                    .into_iter()
                    .map(|b| CellRect {
                        min_row: b.row0 + 1,
                        max_row: b.row1 + 1,
                        min_col: (b.col0 + 1) as u16,
                        max_col: (b.col1 + 1) as u16,
                    })
                    .collect();
                let mut entry = IgnoredErrorEntry::new(Sqref(rects));
                entry.eval_error = ie.eval_error;
                entry.number_stored_as_text = ie.number_stored_as_text;
                entry.formula = ie.formula;
                entry.formula_range = ie.formula_range;
                let _ = eng.add_ignored_error(sid, entry);
            }

            // Scenarios & Data tables
            for dt in &st.what_if.data_tables {
                if let Ok(anchor) = CellAddr::new(dt.first_row + 1, (dt.first_col + 1) as u16) {
                    let r1 = dt
                        .row_input
                        .as_deref()
                        .and_then(|s| CellAddr::from_a1(s.trim_start_matches('$')).ok());
                    let r2 = dt
                        .col_input
                        .as_deref()
                        .and_then(|s| CellAddr::from_a1(s.trim_start_matches('$')).ok());
                    let _ = eng.register_data_table_formula(
                        sid,
                        anchor,
                        DataTableFormulaSpec {
                            ref_range: CellRect {
                                min_row: dt.first_row + 1,
                                max_row: dt.last_row + 1,
                                min_col: (dt.first_col + 1) as u16,
                                max_col: (dt.last_col + 1) as u16,
                            },
                            dt2d: r1.is_some() && r2.is_some(),
                            dtr: r1.is_some() && r2.is_none(),
                            r1,
                            r2,
                        },
                    );
                }
            }
        }
    }

    // Workbook-level metadata from first sheet styling
    if let Some(first_st) = stylings.first() {
        for def in &first_st.defined_names {
            let local_sheet_id = if let Some(sc) = def.scope.as_deref() {
                let Some(idx) = eng
                    .sheets_slice()
                    .iter()
                    .position(|s| s.name.eq_ignore_ascii_case(sc))
                else {
                    continue;
                };
                Some(idx as u16)
            } else {
                None
            };
            let rec = xlsx6::grid::DefinedNameRecord {
                name: def.name.clone(),
                local_sheet_id,
                formula: def.refers_to.clone(),
                hidden: def.hidden,
                comment: (!def.comment.is_empty()).then(|| def.comment.clone()),
            };
            let _ = eng.upsert_defined_name_record(rec);
            if local_sheet_id.is_none() {
                eng.define_formula(&def.name, &def.refers_to);
            }
        }
        for w in &first_st.watch_list {
            if let Ok(addr) = CellAddr::from_a1(&w.cell_ref) {
                eng.add_watch_entry(WatchWindowEntry {
                    sheet_name: w.sheet.clone(),
                    addr,
                });
            }
        }
    }

    Ok(eng)
}

/// Extracts ConsorsOffice sheets and stylings from an [`Xlsx6Workbook`].
pub fn extract_from_xlsx6_workbook(
    eng: &Xlsx6Workbook,
    with_styling: bool,
) -> (Vec<OdsUnpacked>, Vec<(String, SheetStyling)>) {
    let theme = &eng.styles().theme;
    let mut num_fmt_table = NumFmtTable::default();
    let mut font_table = FontTable::default();
    let mut parsed_sheets = Vec::with_capacity(eng.sheet_count());
    let mut parsed_stylings = Vec::with_capacity(eng.sheet_count());

    let mut link_allowance = crate::sheet_styling::sheet_links::LinkAllowance::default();
    for (s_idx, sh) in eng.sheets_slice().iter().enumerate() {
        let sid = SheetId(s_idx as u16);
        let mut cells = Vec::new();
        let mut styling = SheetStyling::default();

        for (r1, row_cells) in sh.iter_all_rows() {
            let r0 = r1.saturating_sub(1);
            for (c1, stored) in row_cells {
                let c0 = u32::from(c1.saturating_sub(1));
                let raw_opt = if let Some(ref formula) = stored.raw_formula {
                    let f = if formula.starts_with('=') {
                        formula.clone()
                    } else {
                        format!("={formula}")
                    };
                    Some((f, CellValueKind::Formula))
                } else {
                    match &stored.value {
                        CellValue::Blank => None,
                        CellValue::Number(n) => {
                            Some((format_general_number(*n), CellValueKind::Number))
                        }
                        CellValue::Text(s) => Some((s.clone(), CellValueKind::Text)),
                        CellValue::Bool(b) => Some((
                            if *b { "TRUE" } else { "FALSE" }.to_string(),
                            CellValueKind::Boolean,
                        )),
                        CellValue::Error(e) => Some((
                            FormulaError::from_calc_error(*e).code().to_string(),
                            CellValueKind::Error,
                        )),
                    }
                };
                if let Some((raw, kind)) = raw_opt {
                    if with_styling {
                        styling.set_cell_kind(r0, c0, &raw, kind);
                    }
                    cells.push((r0, c0, raw));
                }
                if with_styling && stored.style.0 != 0 {
                    if let Some(xs) = eng.styles().resolve_style(stored.style) {
                        let cs = xlsx6_style_to_cell_style(
                            &xs,
                            theme,
                            &mut num_fmt_table,
                            &mut font_table,
                        );
                        if !cs.is_plain() {
                            styling.cells.insert((r0, c0), cs);
                        }
                    }
                }
            }
        }

        if with_styling {
            for cw in &sh.col_widths {
                if cw.hidden && (cw.width - 8.43).abs() < 1e-6 {
                    continue;
                }
                let px = ((cw.width * 7.0 + 5.0).round() as u32)
                    .clamp(crate::MIN_COLUMN_PX, crate::MAX_COLUMN_PX);
                for c1 in cw.min_col..=cw.max_col {
                    styling.columns.insert(u32::from(c1.saturating_sub(1)), px);
                }
            }
            for (&r1, props) in &sh.row_props {
                let r0 = r1.saturating_sub(1);
                if let Some(ht) = props.height {
                    if styling.row_heights.len() < crate::MAX_ROW_HEIGHTS {
                        if let Some(rh) = crate::RowHeight::from_points(ht, true) {
                            styling.row_heights.insert(r0, rh);
                        }
                    }
                }
                if props.hidden {
                    styling.hidden_rows.push((r0, r0));
                }
            }
            crate::normalize_runs(&mut styling.hidden_rows);
            for m in &sh.merges {
                styling.merges.push(CellBox {
                    row0: m.min_row.saturating_sub(1),
                    col0: u32::from(m.min_col.saturating_sub(1)),
                    row1: m.max_row.saturating_sub(1),
                    col1: u32::from(m.max_col.saturating_sub(1)),
                });
            }
            if let Some(fp) = sh.freeze_pane {
                styling.freeze = Freeze::new(fp.y_split, u32::from(fp.x_split));
            }
            if let Some(ref tc) = sh.tab_color {
                let valid = !matches!(tc, ColorSpec::Indexed(idx) if *idx >= 64);
                if valid {
                    styling.tab_color = tc.resolve_argb(theme).map(|a| a & 0x00FF_FFFF);
                }
            }
            match sh.visibility {
                SheetVisibility::Hidden => styling.hidden = true,
                SheetVisibility::VeryHidden => {
                    styling.hidden = true;
                    styling.very_hidden = true;
                }
                SheetVisibility::Visible => {}
            }
            let (grid_lines, headings, center_h, center_v) = sh.print_options_flags();
            styling.page.grid_lines = grid_lines;
            styling.page.headings = headings;
            styling.page.center_horizontal = center_h;
            styling.page.center_vertical = center_v;
            let extracted_margins = FormatsPageMargins {
                left: (sh.page_margins.left * 1000.0).round().max(0.0) as u32,
                right: (sh.page_margins.right * 1000.0).round().max(0.0) as u32,
                top: (sh.page_margins.top * 1000.0).round().max(0.0) as u32,
                bottom: (sh.page_margins.bottom * 1000.0).round().max(0.0) as u32,
                header: (sh.page_margins.header * 1000.0).round().max(0.0) as u32,
                footer: (sh.page_margins.footer * 1000.0).round().max(0.0) as u32,
            };
            let is_xlsx6_default_margins = extracted_margins
                == FormatsPageMargins {
                    left: 750,
                    right: 750,
                    top: 1000,
                    bottom: 1000,
                    header: 500,
                    footer: 500,
                }
                || extracted_margins
                    == FormatsPageMargins {
                        left: 700,
                        right: 700,
                        top: 750,
                        bottom: 750,
                        header: 500,
                        footer: 500,
                    };
            if !is_xlsx6_default_margins {
                styling.page.margins = Some(extracted_margins);
            }
            if let Some(ref ps) = sh.page_setup {
                let is_default_setup = ps.orientation == Xlsx6PageOrientation::Portrait
                    && ps.paper_size == 1
                    && !ps.fit_to_page
                    && sh.page_scale_pct.is_none_or(|p| p == 100);
                if !is_default_setup {
                    styling.page.landscape = ps.orientation == Xlsx6PageOrientation::Landscape;
                    if ps.paper_size != 1 || st_has_explicit_letter(ps) {
                        styling.page.paper = Some(ps.paper_size);
                    }
                    if ps.fit_to_page {
                        styling.page.scale = crate::PageScale::Fit {
                            width: ps.fit_to_width,
                            height: ps.fit_to_height,
                        };
                    } else if let Some(pct) = sh.page_scale_pct {
                        styling.page.scale = crate::PageScale::Percent(pct);
                    }
                }
            }
            let mut link_collector = crate::sheet_styling::sheet_links::LinkCollector::default();
            for hl in &sh.hyperlinks {
                let target = match &hl.target {
                    HyperlinkTarget::ExternalUrl(u) => u.clone(),
                    HyperlinkTarget::InternalLocation(l) => format!("#{l}"),
                };
                let area = CellBox {
                    row0: hl.range.min_row.saturating_sub(1),
                    col0: u32::from(hl.range.min_col.saturating_sub(1)),
                    row1: hl.range.max_row.saturating_sub(1),
                    col1: u32::from(hl.range.max_col.saturating_sub(1)),
                };
                if !link_collector.add_area(
                    &mut link_allowance,
                    area,
                    &target,
                    hl.tooltip.as_deref().unwrap_or(""),
                ) {
                    break;
                }
            }
            styling.links = link_collector.links;
            styling.links_rejected = link_collector.rejected;
            if let Ok(ies) = eng.ignored_errors(sid) {
                for ie in ies {
                    let boxes: Vec<CellBox> = ie
                        .sqref
                        .0
                        .iter()
                        .map(|r| CellBox {
                            row0: r.min_row.saturating_sub(1),
                            col0: u32::from(r.min_col.saturating_sub(1)),
                            row1: r.max_row.saturating_sub(1),
                            col1: u32::from(r.max_col.saturating_sub(1)),
                        })
                        .collect();
                    styling.ignored_errors.push(SheetIgnoredError {
                        sqref: format_sqref(&boxes),
                        eval_error: ie.eval_error,
                        number_stored_as_text: ie.number_stored_as_text,
                        formula: ie.formula,
                        formula_range: ie.formula_range,
                    });
                }
            }
            for (r1, row_cells) in sh.iter_all_rows() {
                for (c1, _) in row_cells {
                    if let Ok(addr) = CellAddr::new(r1, c1) {
                        if let Ok(Some(note)) = eng.cell_note(sid, addr) {
                            let r0 = r1.saturating_sub(1);
                            let c0 = u32::from(c1.saturating_sub(1));
                            let packed = crate::pack_cell_pos(r0, c0);
                            styling.notes.insert(
                                packed,
                                SheetCellNote {
                                    author: note.author.clone(),
                                    text: note.text.clone(),
                                    visible: false,
                                },
                            );
                        }
                    }
                }
            }
            for tbl in eng.tables() {
                if tbl.sheet_id == sid {
                    let range = CellBox {
                        row0: tbl.rect.min_row.saturating_sub(1),
                        col0: u32::from(tbl.rect.min_col.saturating_sub(1)),
                        row1: tbl.rect.max_row.saturating_sub(1),
                        col1: u32::from(tbl.rect.max_col.saturating_sub(1)),
                    };
                    let mut st_tbl = SheetTable::new(tbl.name.clone(), range);
                    st_tbl.header = tbl.header_rows > 0;
                    st_tbl.totals = tbl.totals_rows > 0;
                    st_tbl.columns = tbl.columns.clone();
                    styling.tables.push(st_tbl);
                }
            }
            // Conditional formatting & Data Validation rules
            styling.rules = super::codec_rules::extract_rules_from_xlsx6(eng, sid);
            // Extended native xlsx6 metadata
            super::codec_meta::extract_extended_styling_from_xlsx6(
                eng,
                sid,
                sh,
                &mut styling,
                s_idx == 0,
            );

            if s_idx == 0 {
                styling.date1904 = eng.is_date_1904();
                for rec in eng.defined_name_records() {
                    if rec.name.eq_ignore_ascii_case("_xlnm.Print_Area")
                        || rec.name.eq_ignore_ascii_case("_xlnm.Print_Titles")
                    {
                        continue;
                    }
                    let scope = rec
                        .local_sheet_id
                        .and_then(|id| eng.sheets_slice().get(id as usize))
                        .map(|s| s.name.clone());
                    styling.defined_names.push(crate::DefinedName {
                        name: rec.name.clone(),
                        scope,
                        refers_to: rec.formula.clone(),
                        comment: rec.comment.clone().unwrap_or_default(),
                        hidden: rec.hidden,
                    });
                }
                for w in eng.watch_entries() {
                    styling.watch_list.push(WorkbookWatchItem {
                        sheet: w.sheet_name.clone(),
                        cell_ref: w.addr.to_a1(),
                    });
                }
            }
            parsed_stylings.push((sh.name.clone(), styling));
        }

        parsed_sheets.push((sh.name.clone(), cells));
    }

    if with_styling {
        let num_fmts = num_fmt_table.finish().0;
        let fonts = font_table.finish().0;
        for (_, st) in &mut parsed_stylings {
            st.num_fmts = Arc::clone(&num_fmts);
            st.fonts = Arc::clone(&fonts);
        }
    }

    (parsed_sheets, parsed_stylings)
}

fn st_has_explicit_letter(ps: &PageSetup) -> bool {
    ps.paper_size == 1 && !ps.fit_to_page && ps.orientation == Xlsx6PageOrientation::Portrait
}

/// Ensures a freshly encoded ZIP archive (`.xlsx` / `.ods`) satisfies the default 100:1
/// decompression ratio open policy by repacking via `ZipArchiveCodec::pack_compressed`
/// (which stores entries whose ratio exceeds 90:1 uncompressed) when needed.
pub(crate) fn ensure_openable_zip_ratio(bytes: Vec<u8>) -> Result<Vec<u8>, ConsorsOfficeError> {
    if crate::ZipArchiveCodec::verify(&bytes, &crate::ZipSecurityPolicy::default()).is_ok() {
        return Ok(bytes);
    }
    let relaxed = crate::ZipSecurityPolicy {
        max_compression_ratio: 10_000.0,
        ..crate::ZipSecurityPolicy::default()
    };
    let entries = crate::ZipArchiveCodec::unpack(&bytes, &relaxed)?;
    let pairs: Vec<(String, Vec<u8>)> = entries.into_iter().map(|e| (e.path, e.data)).collect();
    crate::ZipArchiveCodec::pack_compressed(&pairs)
}

pub(crate) fn is_safe_link_on_open(target: &str) -> bool {
    let t = target.trim();
    if t.is_empty() || t.chars().any(|c| c.is_control()) {
        return false;
    }
    if t.starts_with('#') {
        return true;
    }
    let lower = t.to_ascii_lowercase();
    lower.starts_with("http://") || lower.starts_with("https://") || lower.starts_with("mailto:")
}

/// Encodes sheets, formula caches, and stylings to standard ECMA-376 `.xlsx` via `xlsx6`.
pub fn pack_xlsx_via_xlsx6(
    sheets: &[OdsUnpacked],
    caches: &[XlsxFormulaCache],
    stylings: &[SheetStyling],
) -> Result<Vec<u8>, ConsorsOfficeError> {
    let eng = build_xlsx6_workbook(sheets, caches, stylings)?;
    let mut bytes = eng.to_xlsx_bytes();
    // If formulas were written without cached values (e.g., timed-out save), mark `fullCalcOnLoad="1"`.
    let has_uncached_formula = sheets.iter().enumerate().any(|(idx, (_, cells))| {
        let cache = caches.get(idx);
        cells.iter().any(|(r, c, raw)| {
            raw.starts_with('=') && cache.is_none_or(|m| !m.contains_key(&(*r, *c)))
        })
    });
    if has_uncached_formula {
        let relaxed = crate::ZipSecurityPolicy {
            max_compression_ratio: 10_000.0,
            ..crate::ZipSecurityPolicy::default()
        };
        if let Ok(entries) = crate::ZipArchiveCodec::unpack(&bytes, &relaxed) {
            let mut changed = false;
            let pairs: Vec<(String, Vec<u8>)> = entries
                .into_iter()
                .map(|e| {
                    if e.path == "xl/workbook.xml" {
                        if let Ok(xml) = String::from_utf8(e.data.clone()) {
                            if !xml.contains("fullCalcOnLoad=\"1\"") {
                                let updated = if xml.contains("<calcPr ") {
                                    xml.replacen("<calcPr ", "<calcPr fullCalcOnLoad=\"1\" ", 1)
                                } else if xml.contains("</workbook>") {
                                    xml.replacen(
                                        "</workbook>",
                                        "<calcPr fullCalcOnLoad=\"1\"/></workbook>",
                                        1,
                                    )
                                } else {
                                    xml
                                };
                                changed = true;
                                return (e.path, updated.into_bytes());
                            }
                        }
                    }
                    (e.path, e.data)
                })
                .collect();
            if changed {
                if let Ok(repacked) = crate::ZipArchiveCodec::pack_compressed(&pairs) {
                    bytes = repacked;
                }
            }
        }
    }
    ensure_openable_zip_ratio(bytes)
}

/// Decodes `.xlsx` / `.xlsm` / `.xltx` via `xlsx6` enforcing PD-262 limits.
pub fn unpack_xlsx_via_xlsx6(
    bytes: &[u8],
    with_styling: bool,
) -> Result<super::UnpackedWorkbook, ConsorsOfficeError> {
    let limits = consorsoffice_ooxml_limits();
    let eng = Xlsx6Workbook::from_xlsx_bytes_cached_with_limits(bytes, &limits)
        .map_err(map_ooxml_error)?;
    let (sheets, mut stylings) = extract_from_xlsx6_workbook(&eng, with_styling);
    if with_styling {
        if let Ok(entries) =
            crate::ZipArchiveCodec::unpack(bytes, &crate::ZipSecurityPolicy::default())
        {
            for (idx, (_, st)) in stylings.iter_mut().enumerate() {
                let target_path = format!("xl/worksheets/sheet{}.xml", idx + 1);
                if let Some(entry) = entries.iter().find(|e| e.path == target_path) {
                    if let Ok(xml) = std::str::from_utf8(&entry.data) {
                        let unsup = super::codec_rules::scan_unsupported_cf_rules(xml);
                        if !unsup.is_empty() {
                            if unsup.iter().any(|u| u == "조건부 서식 timePeriod") {
                                st.rules.cf.retain(|r| {
                                    !matches!(
                                        r.kind,
                                        crate::CfKind::TimePeriod(crate::TimePeriod::Today)
                                    ) || xml.contains("timePeriod=\"today\"")
                                });
                            }
                            st.rules.unsupported.extend(unsup);
                        }
                    }
                }
            }
        }
    }
    Ok((sheets, stylings))
}

/// Decodes password-protected OOXML `.xlsx` via `xlsx6` enforcing PD-262 limits (`spinCount <= 1_000_000`).
pub fn unpack_encrypted_xlsx_via_xlsx6(
    bytes: &[u8],
    password: &str,
    with_styling: bool,
) -> Result<super::UnpackedWorkbook, ConsorsOfficeError> {
    let crypto_limits = consorsoffice_agile_crypto_limits();
    let ooxml_limits = consorsoffice_ooxml_limits();
    let eng =
        Xlsx6Workbook::from_encrypted_xlsx_bytes(bytes, password, crypto_limits, &ooxml_limits)
            .map_err(map_engine_error)?;
    Ok(extract_from_xlsx6_workbook(&eng, with_styling))
}

/// Encrypts an `.xlsx` workbook with ECMA-376 Agile AES-256-CBC + SHA-512 via `xlsx6`.
pub fn pack_encrypted_xlsx_via_xlsx6(
    sheets: &[OdsUnpacked],
    caches: &[XlsxFormulaCache],
    stylings: &[SheetStyling],
    password: &str,
) -> Result<Vec<u8>, ConsorsOfficeError> {
    let eng = build_xlsx6_workbook(sheets, caches, stylings)?;
    let mut salt = [0u8; 16];
    let mut verifier_input = [0u8; 16];
    let mut key_val = [0u8; 32];
    let mut hmac_key = [0u8; 64];
    let mut key_data_salt = [0u8; 16];
    let fill = |buf: &mut [u8]| {
        getrandom::fill(buf).map_err(|_| {
            ConsorsOfficeError::SecurityViolation(
                "안전한 난수 생성기를 사용할 수 없어 암호화할 수 없습니다.".to_string(),
            )
        })
    };
    fill(&mut salt)?;
    fill(&mut verifier_input)?;
    fill(&mut key_val)?;
    fill(&mut hmac_key)?;
    fill(&mut key_data_salt)?;
    let entropy = AgileEntropy {
        key_data_salt,
        password_salt: salt,
        verifier_input,
        secret_key: key_val.to_vec(),
        hmac_key: hmac_key.to_vec(),
    };
    eng.to_encrypted_xlsx_bytes(password, AgileEncryptionProfile::AES256_SHA512, &entropy)
        .map_err(map_crypto_error)
}

const FORMULA_SPELL_MAX_CHARS: usize = 8_192;
const FORMULA_SPELL_MAX_DEPTH: usize = 64;

/// Qualifies modern spreadsheet functions with ECMA-376 `_xlfn.` / `_xlfn._xlws.` prefixes via
/// `xlsx6`, converting `@expr` implicit intersection to `_xlfn.SINGLE(expr)` within PD-363 bounds.
pub fn to_file_formula(text: &str) -> String {
    if text.chars().count() > FORMULA_SPELL_MAX_CHARS {
        return text.to_string();
    }
    let Some(with_single) = expand_at_to_single(text, 0) else {
        return text.to_string();
    };
    xlsx6::ooxml::qualify_ooxml_xlfn(&with_single)
}

fn expand_at_to_single(text: &str, depth: usize) -> Option<String> {
    if depth > FORMULA_SPELL_MAX_DEPTH {
        return None;
    }
    let bytes = text.as_bytes();
    let mut out = String::with_capacity(text.len());
    let mut i = 0usize;
    let mut in_dq = false;
    let mut in_sq = false;
    while i < bytes.len() {
        let b = bytes[i];
        if b == b'"' && !in_sq {
            in_dq = !in_dq;
            out.push('"');
            i += 1;
            continue;
        }
        if b == b'\'' && !in_dq {
            in_sq = !in_sq;
            out.push('\'');
            i += 1;
            continue;
        }
        if !in_dq && !in_sq && b == b'@' {
            let next_depth = depth + 1;
            if next_depth > FORMULA_SPELL_MAX_DEPTH {
                return None;
            }
            let rest = &text[i + 1..];
            if rest.is_empty() {
                out.push('@');
                i += 1;
                continue;
            }
            // Count consecutive `@` prefixes cleanly without quadratic rescanning.
            let mut at_count = 1usize;
            while i + at_count < bytes.len() && bytes[i + at_count] == b'@' {
                at_count += 1;
                if depth + at_count > FORMULA_SPELL_MAX_DEPTH {
                    return None;
                }
            }
            let arg_start = i + at_count;
            if arg_start >= bytes.len() {
                return None;
            }
            let arg_end = if bytes[arg_start] == b'(' {
                let close = find_matching_paren(&text[arg_start + 1..])?;
                arg_start + 1 + close + 1
            } else {
                let mut j = arg_start;
                while j < bytes.len() {
                    let c = bytes[j];
                    if c.is_ascii_alphanumeric()
                        || matches!(c, b'_' | b'$' | b':' | b'!' | b'.' | b'#')
                    {
                        j += 1;
                    } else if c == b'(' {
                        let close = find_matching_paren(&text[j + 1..])?;
                        j = j + 1 + close + 1;
                    } else {
                        break;
                    }
                }
                if j == arg_start {
                    return None;
                }
                j
            };
            let inner = expand_at_to_single(&text[arg_start..arg_end], depth + at_count)?;
            for _ in 0..at_count {
                out.push_str("_xlfn.SINGLE(");
            }
            out.push_str(&inner);
            for _ in 0..at_count {
                out.push(')');
            }
            i = arg_end;
            continue;
        }
        let ch = text[i..].chars().next().unwrap_or('\0');
        out.push(ch);
        i += ch.len_utf8();
    }
    Some(out)
}

/// Strips OOXML file-only formula prefixes (`_xlfn.`, `_xlws.`, `_xlpm.`, `_xleta.`) outside string
/// literals, converting `_xlfn.ANCHORARRAY(ref)` back to `ref#` and `_xlfn.SINGLE(x)` to `@x`
/// within PD-363 length (8,192 chars) and nesting (64) caps.
pub fn from_file_formula(text: &str) -> String {
    if text.chars().count() > FORMULA_SPELL_MAX_CHARS {
        return text.to_string();
    }
    from_file_formula_bounded(text, 0).unwrap_or_else(|| text.to_string())
}

fn from_file_formula_bounded(text: &str, depth: usize) -> Option<String> {
    if depth > FORMULA_SPELL_MAX_DEPTH {
        return None;
    }
    let bytes = text.as_bytes();
    let mut out = String::with_capacity(text.len());
    let mut i = 0usize;
    let mut in_dq = false;
    let mut in_sq = false;
    while i < bytes.len() {
        let b = bytes[i];
        if b == b'"' && !in_sq {
            in_dq = !in_dq;
            out.push('"');
            i += 1;
            continue;
        }
        if b == b'\'' && !in_dq {
            in_sq = !in_sq;
            out.push('\'');
            i += 1;
            continue;
        }
        if !in_dq && !in_sq {
            let rest = &text[i..];
            if let Some(after) = strip_prefix_ci(rest, "_xlfn.ANCHORARRAY(")
                .or_else(|| strip_prefix_ci(rest, "ANCHORARRAY("))
            {
                if let Some(close) = find_matching_paren(after) {
                    let inner = &after[..close];
                    if !inner.is_empty() && !inner.contains(',') {
                        let converted = from_file_formula_bounded(inner, depth + 1)?;
                        out.push_str(&converted);
                        out.push('#');
                        let consumed = (rest.len() - after.len()) + close + 1;
                        i += consumed;
                        continue;
                    }
                }
            }
            if let Some(after) =
                strip_prefix_ci(rest, "_xlfn.SINGLE(").or_else(|| strip_prefix_ci(rest, "SINGLE("))
            {
                if let Some(close) = find_matching_paren(after) {
                    let inner = &after[..close];
                    if !inner.is_empty() && !inner.contains(',') {
                        let converted = from_file_formula_bounded(inner, depth + 1)?;
                        out.push('@');
                        if converted.contains('+')
                            || converted.contains('-')
                            || converted.contains('*')
                            || converted.contains('/')
                        {
                            out.push('(');
                            out.push_str(&converted);
                            out.push(')');
                        } else {
                            out.push_str(&converted);
                        }
                        let consumed = (rest.len() - after.len()) + close + 1;
                        i += consumed;
                        continue;
                    }
                }
            }
            let mut stripped_any = false;
            let mut cursor = i;
            loop {
                let slice = &text[cursor..];
                let next_skip = ["_xlfn.", "_xlws.", "_xlpm.", "_xleta."]
                    .into_iter()
                    .find_map(|pfx| {
                        strip_prefix_ci(slice, pfx).and_then(|after| {
                            after
                                .chars()
                                .next()
                                .filter(|c| c.is_alphanumeric() || *c == '_')
                                .map(|_| pfx.len())
                        })
                    });
                if let Some(skip) = next_skip {
                    cursor += skip;
                    stripped_any = true;
                } else {
                    break;
                }
            }
            if stripped_any {
                i = cursor;
                continue;
            }
        }
        let ch = text[i..].chars().next().unwrap_or('\0');
        out.push(ch);
        i += ch.len_utf8();
    }
    Some(out)
}

fn strip_prefix_ci<'a>(s: &'a str, pfx: &str) -> Option<&'a str> {
    let head = s.get(..pfx.len())?;
    head.eq_ignore_ascii_case(pfx).then(|| &s[pfx.len()..])
}

fn find_matching_paren(s: &str) -> Option<usize> {
    let mut depth = 1usize;
    let mut in_dq = false;
    let mut in_sq = false;
    for (idx, ch) in s.char_indices() {
        match ch {
            '"' if !in_sq => in_dq = !in_dq,
            '\'' if !in_dq => in_sq = !in_sq,
            '(' if !in_dq && !in_sq => depth += 1,
            ')' if !in_dq && !in_sq => {
                depth -= 1;
                if depth == 0 {
                    return Some(idx);
                }
            }
            _ => {}
        }
    }
    None
}
