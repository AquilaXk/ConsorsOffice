//! Extended worksheet/workbook metadata bridge and Fail-Closed writer validation for `xlsx6`.
//!
//! Validates all `SheetStyling` fields against ConsorsOffice PD-262 bounds before serialization and
//! maps native `xlsx6` metadata (`default_col_width`, `default_row_height`, `hidden_cols`,
//! `sheet_view`, `calc_pr`, `theme`, `protect`, `outline`, `print_layout`, `auto_filter`,
//! `sparklines`, `phonetics`, `defined_names`) cleanly to and from `WorkbookEngine`.

use xlsx6::edit::{
    ProtectedEditRange, SheetProtectionSpec, SparklineAxisMode, SparklineEmptyMode,
    SparklineGroupSpec, SparklineItemSpec, SparklineKind as Xlsx6SparkKind, SparklinePalette,
    WorkbookEngine as Xlsx6Workbook,
};
use xlsx6::grid::{
    AutoFilterSpec, CalcMode as Xlsx6CalcMode, CellAddr, CellRect, ColSpanWidth,
    CustomFilterClause, CustomFilterOp, DateGroupItem, DateGroupingLevel, DefinedNameRecord,
    DiscreteFilters, DynamicFilterSpec, DynamicFilterType, FilterColumnPredicate, FilterColumnSpec,
    PaneSelectionSpec, SheetId, SparseSheet, Sqref, Top10FilterSpec, DEFAULT_OFFICE_THEME_ARGB,
};

use crate::{
    merges_clear_of_tables, merges_overlap, merges_valid, normalize_runs,
    row_heights_within_bounds, run_total, spills_within_bounds, tables_within_bounds,
    validate_custom_lists, workbook_tables_within_bounds, AxisBound, CalcMode, CalcOptions,
    CellBox, CellPhonetic, ConsorsOfficeError, Credential, CustomCondition, CustomOp, DateGroup,
    DateUnit, DefaultColWidth, DefaultFont, DynamicDate, EmptyCells, FilterColumn, FilterCriteria,
    OdsUnpacked, PhoneticAlign, PhoneticKind, PhoneticRun, ProtectedRange, RowHeight, SheetChart,
    SheetFilter, SheetFloatingImage, SheetFloatingShape, SheetPivotTable, SheetProtection,
    SheetStyling, Sparkline, SparklineColors, SparklineGroup, SparklineKind, AUTO_FILTER,
    DELETE_COLUMNS, DELETE_ROWS, FORMAT_CELLS, FORMAT_COLUMNS, FORMAT_ROWS, INSERT_COLUMNS,
    INSERT_HYPERLINKS, INSERT_ROWS, MAX_CHARTS_PER_SHEET, MAX_COLUMN_PX, MAX_HIDDEN_ROWS,
    MAX_IGNORED_ERRORS_PER_SHEET, MAX_IGNORED_ERRORS_WORKBOOK, MAX_LINKS_PER_SHEET, MAX_NAMES,
    MAX_NOTES_PER_SHEET, MAX_PIVOTS_PER_SHEET, MAX_RULES_PER_SHEET, MAX_SHEET_IMAGES_PER_SHEET,
    MAX_SHEET_SHAPES_PER_SHEET, MAX_STYLED_CELLS, MAX_WATCH_ITEMS, MIN_COLUMN_PX, OBJECTS,
    PIVOT_TABLES, SCENARIOS, SELECT_LOCKED_CELLS, SELECT_UNLOCKED_CELLS, SORT,
};

use super::codec_xlsx::is_safe_link_on_open;

const XLSX_MAX_ROWS: u32 = 1_048_576;
const XLSX_MAX_COLS: u32 = 16_384;

/// Validates all `SheetStyling` bounds Fail-Closed before encoding to XLSX/ODS/XLS.
pub(crate) fn validate_stylings_before_write(
    sheets: &[OdsUnpacked],
    stylings: &[SheetStyling],
) -> Result<(), ConsorsOfficeError> {
    if sheets.len() > super::MAX_WORKBOOK_SHEETS || stylings.len() > super::MAX_WORKBOOK_SHEETS {
        return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
            "워크시트 개수({})가 허용 상한({})을 초과했습니다.",
            sheets.len().max(stylings.len()),
            super::MAX_WORKBOOK_SHEETS
        )));
    }
    for (_, cells) in sheets {
        for &(r, c, _) in cells {
            if r >= XLSX_MAX_ROWS || c >= XLSX_MAX_COLS {
                return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                    "셀 좌표(row={r}, col={c})가 스프레드시트 허용 경계({XLSX_MAX_ROWS}x{XLSX_MAX_COLS})를 초과했습니다."
                )));
            }
        }
    }
    if !workbook_tables_within_bounds(stylings) {
        return Err(ConsorsOfficeError::ResourceBudgetExceeded(
            "워크북 표 정의가 허용 상한을 초과했거나 유효하지 않습니다.".to_string(),
        ));
    }
    let mut total_ignored_errors = 0usize;
    for st in stylings {
        if st.cells.len() > MAX_STYLED_CELLS
            || st.cells.iter().any(|(&(r, c), cs)| {
                r >= XLSX_MAX_ROWS
                    || c >= XLSX_MAX_COLS
                    || cs.size_pt.is_some_and(|p| {
                        !p.is_finite() || !(crate::MIN_SIZE_PT..=crate::MAX_SIZE_PT).contains(&p)
                    })
                    || cs.fill.is_some_and(|rgb| rgb > 0xFF_FFFF)
                    || cs.font_color.is_some_and(|rgb| rgb > 0xFF_FFFF)
            })
        {
            return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                "서식 셀 좌표·크기 또는 개수({})가 허용 범위를 벗어났습니다.",
                st.cells.len()
            )));
        }
        if st.cells.len() > 65_535 {
            let mut distinct = std::collections::HashSet::new();
            for cs in st.cells.values() {
                let flags = u8::from(cs.bold)
                    | (u8::from(cs.italic) << 1)
                    | (u8::from(cs.underline) << 2)
                    | (u8::from(cs.strike) << 3)
                    | (u8::from(cs.wrap) << 4);
                distinct.insert((
                    flags,
                    cs.size_pt.map(f64::to_bits),
                    cs.num_fmt,
                    cs.font,
                    cs.font_color,
                    cs.fill,
                    (cs.h_align as u8, cs.v_align as u8, cs.indent),
                    cs.borders,
                ));
                if distinct.len() > 65_535 {
                    return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                        "고유 셀 서식 개수가 OOXML 허용 상한(65,535)을 초과했습니다.".to_string(),
                    ));
                }
            }
        }
        if st.columns.len() > MAX_STYLED_CELLS
            || st.columns.iter().any(|(&col, &px)| {
                col >= XLSX_MAX_COLS || !(MIN_COLUMN_PX..=MAX_COLUMN_PX).contains(&px)
            })
        {
            return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                "열 너비 설정이 허용 범위를 벗어났습니다.".to_string(),
            ));
        }
        if !row_heights_within_bounds(&st.row_heights, st.default_row_height, XLSX_MAX_ROWS) {
            return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                "행 높이 설정이 허용 범위를 벗어났습니다.".to_string(),
            ));
        }
        if !st
            .default_col_width
            .as_ref()
            .is_none_or(DefaultColWidth::within_bounds)
        {
            return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                "기본 열 너비 설정이 허용 범위를 벗어났습니다.".to_string(),
            ));
        }
        if !st.view_within_bounds(XLSX_MAX_ROWS, XLSX_MAX_COLS) {
            return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                "시트 보기·인쇄·보호·윤곽선 설정이 허용 범위를 벗어났습니다.".to_string(),
            ));
        }
        if !merges_valid(&st.merges, XLSX_MAX_ROWS, XLSX_MAX_COLS)
            || merges_overlap(&st.merges)
            || merges_clear_of_tables(&st.merges, &st.tables).len() != st.merges.len()
        {
            return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                "셀 병합 범위가 중복되었거나 허용 범위를 벗어났습니다.".to_string(),
            ));
        }
        if run_total(&st.hidden_rows) > MAX_HIDDEN_ROWS
            || run_total(&st.hidden_cols) > MAX_HIDDEN_ROWS
        {
            return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                "숨김 행 또는 열 개수가 허용 상한을 초과했습니다.".to_string(),
            ));
        }
        if !st.filter.as_ref().is_none_or(SheetFilter::within_bounds) {
            return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                "자동 필터 설정이 허용 범위를 벗어났습니다.".to_string(),
            ));
        }
        if !st.calc_options.within_bounds() {
            return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                "계산 옵션이 허용 범위를 벗어났습니다.".to_string(),
            ));
        }
        if !tables_within_bounds(&st.tables) {
            return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                "시트 표 정의가 허용 범위를 벗어났습니다.".to_string(),
            ));
        }
        if !spills_within_bounds(&st.spills, XLSX_MAX_ROWS, XLSX_MAX_COLS) {
            return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                "동적 배열 범위가 허용 범위를 벗어났습니다.".to_string(),
            ));
        }
        if !st.sparklines.within_bounds(XLSX_MAX_ROWS, XLSX_MAX_COLS) {
            return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                "스파크라인 설정이 허용 범위를 벗어났습니다.".to_string(),
            ));
        }
        if !st.what_if.within_bounds() {
            return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                "가상 분석 시나리오 또는 데이터 표가 허용 범위를 벗어났습니다.".to_string(),
            ));
        }
        st.object_arrange.validate()?;
        if st.charts.len() > MAX_CHARTS_PER_SHEET
            || st.pivots.len() > MAX_PIVOTS_PER_SHEET
            || st.shapes.len() > MAX_SHEET_SHAPES_PER_SHEET
            || st.images.len() > MAX_SHEET_IMAGES_PER_SHEET
            || st.notes.len() > MAX_NOTES_PER_SHEET
            || st.rules.cf.len() > MAX_RULES_PER_SHEET
            || st.rules.dv.len() > MAX_RULES_PER_SHEET
            || !st.charts.iter().all(SheetChart::within_bounds)
            || !st.pivots.iter().all(SheetPivotTable::within_bounds)
            || !st.shapes.iter().all(SheetFloatingShape::within_bounds)
            || !st.images.iter().all(SheetFloatingImage::within_bounds)
            || !st.notes.values().all(crate::SheetCellNote::within_bounds)
        {
            return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                "시트 개체(차트·피벗·도형·그림·메모·규칙)가 허용 범위를 벗어났습니다.".to_string(),
            ));
        }
        if st.defined_names.len() > MAX_NAMES
            || st.links.len() > MAX_LINKS_PER_SHEET
            || st
                .links
                .keys()
                .any(|&(r, c)| r >= XLSX_MAX_ROWS || c >= XLSX_MAX_COLS)
            || st.ignored_errors.len() > MAX_IGNORED_ERRORS_PER_SHEET
            || st.watch_list.len() > MAX_WATCH_ITEMS
        {
            return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                "시트 메타데이터 항목 수가 허용 상한을 초과했습니다.".to_string(),
            ));
        }
        total_ignored_errors = total_ignored_errors.saturating_add(st.ignored_errors.len());
        if total_ignored_errors > MAX_IGNORED_ERRORS_WORKBOOK {
            return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                "워크북 오류 무시 항목 수가 허용 상한을 초과했습니다.".to_string(),
            ));
        }
        for ie in &st.ignored_errors {
            let tokens: Vec<&str> = ie.sqref.split_ascii_whitespace().collect();
            if tokens.is_empty() {
                return Err(ConsorsOfficeError::InvalidArgument(
                    "오류 무시 범위(sqref)가 비어 있습니다.".to_string(),
                ));
            }
            for tok in tokens {
                let Some(b) = CellBox::parse(tok) else {
                    return Err(ConsorsOfficeError::InvalidArgument(format!(
                        "유효하지 않은 오류 무시 범위입니다: {tok}"
                    )));
                };
                if b.row1 >= XLSX_MAX_ROWS || b.col1 >= XLSX_MAX_COLS {
                    return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                        "오류 무시 범위가 시트 경계를 벗어났습니다.".to_string(),
                    ));
                }
            }
        }
        validate_custom_lists(&st.custom_lists)?;
        for w in &st.watch_list {
            if w.sheet.trim().is_empty() {
                return Err(ConsorsOfficeError::InvalidArgument(
                    "조사식 시트 이름이 비어 있습니다.".to_string(),
                ));
            }
            let coord = super::PackedCellCoordinate::parse_a1(&w.cell_ref)?;
            if coord.row() >= XLSX_MAX_ROWS || coord.col() >= XLSX_MAX_COLS {
                return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                    "조사식 셀 주소가 시트 경계를 벗어났습니다.".to_string(),
                ));
            }
        }
        for link in st.links.values() {
            if !is_safe_link_on_open(&link.target) {
                return Err(ConsorsOfficeError::SecurityViolation(
                    "허용되지 않는 하이퍼링크 대상입니다.".to_string(),
                ));
            }
        }
    }
    Ok(())
}

/// Applies extended `SheetStyling` metadata onto `eng` for worksheet `sid`.
pub(crate) fn apply_extended_styling_to_xlsx6(
    eng: &mut Xlsx6Workbook,
    sid: SheetId,
    st: &SheetStyling,
    is_first: bool,
) {
    if let Some(sh) = eng.sheet_mut_by_id(sid) {
        if let Some(dcw) = st.default_col_width {
            sh.default_col_width = dcw.width;
            if let Some(base) = dcw.base {
                sh.base_col_width = base.min(255) as u8;
            }
        }
        if let Some(rh) = st.default_row_height {
            sh.default_row_height = f64::from(rh.centipt) / 100.0;
        }
        for &(c0, c1) in &st.hidden_cols {
            let min_col = (c0.saturating_add(1)).min(u32::from(u16::MAX)) as u16;
            let max_col = (c1.saturating_add(1)).min(u32::from(u16::MAX)) as u16;
            let mut run_start: Option<u16> = None;
            for col in min_col..=max_col {
                let mut found = false;
                for span in &mut sh.col_widths {
                    if span.min_col == col && span.max_col == col {
                        span.hidden = true;
                        found = true;
                        break;
                    }
                }
                if found {
                    if let Some(rs) = run_start.take() {
                        sh.col_widths.push(ColSpanWidth {
                            min_col: rs,
                            max_col: col - 1,
                            width: 8.43,
                            hidden: true,
                        });
                    }
                } else if run_start.is_none() {
                    run_start = Some(col);
                }
            }
            if let Some(rs) = run_start {
                sh.col_widths.push(ColSpanWidth {
                    min_col: rs,
                    max_col,
                    width: 8.43,
                    hidden: true,
                });
            }
        }
        sh.show_grid_lines = !st.view.grid_hidden;
        sh.sheet_view.show_grid_lines = !st.view.grid_hidden;
        sh.sheet_view.zoom_scale = st.view.zoom;
        if st.view.top_left != (0, 0) {
            if let Ok(tl) = CellAddr::new(
                st.view.top_left.0 + 1,
                (st.view.top_left.1 + 1).min(u32::from(u16::MAX)) as u16,
            ) {
                sh.sheet_view.top_left_cell = Some(tl);
            }
        }
        if st.view.active != (0, 0) || st.view.range != (0, 0, 0, 0) {
            let active = CellAddr::new(
                st.view.active.0 + 1,
                (st.view.active.1 + 1).min(u32::from(u16::MAX)) as u16,
            )
            .ok();
            let rect = CellRect {
                min_row: st.view.range.0 + 1,
                max_row: st.view.range.2 + 1,
                min_col: (st.view.range.1 + 1).min(u32::from(u16::MAX)) as u16,
                max_col: (st.view.range.3 + 1).min(u32::from(u16::MAX)) as u16,
            };
            sh.sheet_view.selections.push(PaneSelectionSpec {
                pane: None,
                active_cell: active,
                sqref: Some(Sqref(vec![rect])),
            });
        }
        for (&packed, ph) in &st.phonetics {
            let r1 = (packed >> 32) as u32 + 1;
            let c1 = ((packed & 0xFFFF_FFFF) as u32 + 1).min(u32::from(u16::MAX)) as u16;
            let combined: String = ph.runs.iter().map(|r| r.text.as_str()).collect();
            if !combined.is_empty() {
                sh.phonetic_cells.insert((r1, c1), combined);
            }
        }
        if let Some(ref f) = st.filter {
            sh.auto_filter = Some(to_xlsx6_auto_filter(f));
        }
    }

    // Print area, titles, and manual page breaks
    if let Some(first_area) = st.page.print_area.first() {
        let _ = eng.set_print_area(
            sid,
            Some(CellRect {
                min_row: first_area.row0 + 1,
                max_row: first_area.row1 + 1,
                min_col: (first_area.col0 + 1) as u16,
                max_col: (first_area.col1 + 1) as u16,
            }),
        );
    }
    if st.page.title_rows.is_some() || st.page.title_cols.is_some() {
        let sh_name = eng
            .sheets_slice()
            .get(sid.0 as usize)
            .map(|s| s.name.clone())
            .unwrap_or_else(|| "Sheet1".to_string());
        let quoted = quote_sheet_for_defined_name(&sh_name);
        let mut parts = Vec::new();
        if let Some((c0, c1)) = st.page.title_cols {
            parts.push(format!(
                "{quoted}!${}:${}",
                xlsx6::grid::col_to_letters((c0 + 1) as u16),
                xlsx6::grid::col_to_letters((c1 + 1) as u16)
            ));
        }
        if let Some((r0, r1)) = st.page.title_rows {
            parts.push(format!("{quoted}!${}:${}", r0 + 1, r1 + 1));
        }
        let _ = eng.upsert_defined_name_record(DefinedNameRecord {
            name: "_xlnm.Print_Titles".to_string(),
            local_sheet_id: Some(sid.0),
            formula: parts.join(","),
            hidden: false,
            comment: None,
        });
    }
    for &r in &st.page.row_breaks {
        let _ = eng.insert_manual_page_break(sid, Some(r), None);
    }
    for &c in &st.page.col_breaks {
        let _ = eng.insert_manual_page_break(sid, None, Some(c as u16));
    }

    // Outline row & column groups
    for &(r0, r1, lvl) in &st.outline.rows {
        for _ in 0..lvl.min(7) {
            let _ = eng.group_rows(sid, r0 + 1, r1 + 1);
        }
    }
    for &(r0, r1) in &st.outline.collapsed_rows {
        let _ = eng.set_row_group_collapsed(sid, r0 + 1, r1 + 1, true);
    }
    for &(c0, c1, lvl) in &st.outline.cols {
        for _ in 0..lvl.min(7) {
            let _ = eng.group_cols(sid, (c0 + 1) as u16, (c1 + 1) as u16);
        }
    }

    // Sheet protection
    if let Some(ref prot) = st.protect {
        if prot.on {
            let mut spec = SheetProtectionSpec {
                enabled: true,
                select_locked_cells: (prot.deny & SELECT_LOCKED_CELLS) == 0,
                select_unlocked_cells: (prot.deny & SELECT_UNLOCKED_CELLS) == 0,
                format_cells: (prot.deny & FORMAT_CELLS) == 0,
                format_columns: (prot.deny & FORMAT_COLUMNS) == 0,
                format_rows: (prot.deny & FORMAT_ROWS) == 0,
                insert_columns: (prot.deny & INSERT_COLUMNS) == 0,
                insert_rows: (prot.deny & INSERT_ROWS) == 0,
                insert_hyperlinks: (prot.deny & INSERT_HYPERLINKS) == 0,
                delete_columns: (prot.deny & DELETE_COLUMNS) == 0,
                delete_rows: (prot.deny & DELETE_ROWS) == 0,
                sort: (prot.deny & SORT) == 0,
                auto_filter: (prot.deny & AUTO_FILTER) == 0,
                pivot_tables: (prot.deny & PIVOT_TABLES) == 0,
                objects: (prot.deny & OBJECTS) != 0,
                scenarios: (prot.deny & SCENARIOS) != 0,
                ..SheetProtectionSpec::default()
            };
            if let Credential::Legacy(h) = prot.credential {
                spec.legacy_password_hash = Some(h);
            }
            for rng in &prot.ranges {
                if let Some(first_box) = rng.areas.first() {
                    spec.allow_edit_ranges.push(ProtectedEditRange {
                        title: rng.name.clone(),
                        rect: CellRect {
                            min_row: first_box.row0 + 1,
                            max_row: first_box.row1 + 1,
                            min_col: (first_box.col0 + 1) as u16,
                            max_col: (first_box.col1 + 1) as u16,
                        },
                        password_hash_xor16: match rng.credential {
                            Credential::Legacy(h) => Some(h),
                            _ => None,
                        },
                    });
                }
            }
            let _ = eng.protect_sheet(sid, spec, None);
        }
    }

    // Sparklines
    for (g_idx, grp) in st.sparklines.groups.iter().enumerate() {
        let mut items = Vec::with_capacity(grp.sparklines.len());
        for sp in &grp.sparklines {
            if let Ok(loc) = CellAddr::new(sp.row + 1, (sp.col + 1) as u16) {
                let (data_sheet, range_part) = match sp.data.split_once('!') {
                    Some((sh, rg)) => (
                        Some(sh.trim().trim_matches('\'').replace("''", "'")),
                        rg.trim(),
                    ),
                    None => (None, sp.data.trim()),
                };
                if let Ok(rect) = CellRect::from_a1_range(range_part) {
                    items.push(SparklineItemSpec {
                        data_sheet,
                        data_rect: rect,
                        location: loc,
                    });
                }
            }
        }
        if !items.is_empty() {
            let mut spec = SparklineGroupSpec::new_line(format!("sg-{}", g_idx + 1), items);
            spec.kind = match grp.kind {
                SparklineKind::Line => Xlsx6SparkKind::Line,
                SparklineKind::Column => Xlsx6SparkKind::Column,
                SparklineKind::WinLoss => Xlsx6SparkKind::WinLoss,
            };
            spec.empty_mode = match grp.empty_cells {
                EmptyCells::Gap => SparklineEmptyMode::Gaps,
                EmptyCells::Span => SparklineEmptyMode::Span,
                EmptyCells::Zero => SparklineEmptyMode::Zero,
            };
            spec.min_axis_mode = match grp.min {
                AxisBound::Individual => SparklineAxisMode::Individual,
                AxisBound::Group => SparklineAxisMode::Group,
                AxisBound::Custom(v) => SparklineAxisMode::Custom(v),
            };
            spec.max_axis_mode = match grp.max {
                AxisBound::Individual => SparklineAxisMode::Individual,
                AxisBound::Group => SparklineAxisMode::Group,
                AxisBound::Custom(v) => SparklineAxisMode::Custom(v),
            };
            spec.line_weight_pt = grp.line_weight;
            spec.show_markers = grp.markers;
            spec.show_high = grp.high;
            spec.show_low = grp.low;
            spec.show_first = grp.first;
            spec.show_last = grp.last;
            spec.show_negative = grp.negative;
            spec.display_x_axis = grp.display_x_axis;
            spec.display_hidden = grp.display_hidden;
            spec.right_to_left = grp.right_to_left;
            spec.palette = SparklinePalette {
                series_argb: 0xFF00_0000 | (grp.colors.series & 0x00FF_FFFF),
                negative_argb: 0xFF00_0000 | (grp.colors.negative & 0x00FF_FFFF),
                axis_argb: 0xFF00_0000 | (grp.colors.axis & 0x00FF_FFFF),
                markers_argb: 0xFF00_0000 | (grp.colors.markers & 0x00FF_FFFF),
                first_argb: 0xFF00_0000 | (grp.colors.first & 0x00FF_FFFF),
                last_argb: 0xFF00_0000 | (grp.colors.last & 0x00FF_FFFF),
                high_argb: 0xFF00_0000 | (grp.colors.high & 0x00FF_FFFF),
                low_argb: 0xFF00_0000 | (grp.colors.low & 0x00FF_FFFF),
            };
            let _ = eng.add_sparkline_group(sid, spec);
        }
    }

    if is_first {
        // CalcOptions
        if !st.calc_options.is_default() {
            let mut pr = *eng.calc_pr();
            pr.calc_mode = match st.calc_options.mode {
                CalcMode::Auto => Xlsx6CalcMode::Auto,
                CalcMode::AutoNoTable => Xlsx6CalcMode::AutoNoTable,
                CalcMode::Manual => Xlsx6CalcMode::Manual,
            };
            pr.full_calc_on_load = st.calc_options.full_calc_on_load;
            pr.iterate = st.calc_options.iterate;
            pr.iterate_count = u32::from(st.calc_options.iterate_count);
            pr.iterate_delta = st.calc_options.iterate_delta;
            eng.set_calc_pr(pr);
        }
        // Theme palette
        if let Some(palette) = st.workbook_theme {
            for (dst, src) in eng
                .styles_registry_mut()
                .theme
                .colors_argb
                .iter_mut()
                .zip(palette.iter())
            {
                *dst = 0xFF00_0000 | (*src & 0x00FF_FFFF);
            }
        }
        // Workbook protection
        if let Some(ref wp) = st.workbook_protect {
            if !wp.is_default() {
                let _ = eng.protect_workbook_structure(wp.lock_structure, wp.lock_windows, None);
            }
        }
    }
}

/// Extracts extended native `xlsx6` metadata back into `SheetStyling`.
pub(crate) fn extract_extended_styling_from_xlsx6(
    eng: &Xlsx6Workbook,
    sid: SheetId,
    sh: &SparseSheet,
    st: &mut SheetStyling,
    is_first: bool,
) {
    // Default column width & base column width
    let has_custom_base = sh.base_col_width != 8;
    if sh.default_col_width.is_some() || has_custom_base {
        let dcw = DefaultColWidth {
            width: sh.default_col_width,
            base: has_custom_base.then_some(u32::from(sh.base_col_width)),
        };
        if dcw.within_bounds() {
            st.default_col_width = Some(dcw);
        }
    }
    // Default row height
    if (sh.default_row_height - 15.0).abs() > 1e-6 {
        if let Some(rh) = RowHeight::from_points(sh.default_row_height, true) {
            st.default_row_height = Some(rh);
        }
    }
    // Hidden columns
    for cw in &sh.col_widths {
        if cw.hidden {
            st.hidden_cols.push((
                u32::from(cw.min_col.saturating_sub(1)),
                u32::from(cw.max_col.saturating_sub(1)),
            ));
        }
    }
    normalize_runs(&mut st.hidden_cols);

    // View state
    st.view.grid_hidden = !sh.show_grid_lines || !sh.sheet_view.show_grid_lines;
    st.view.zoom = sh
        .sheet_view
        .zoom_scale
        .and_then(|z| crate::ViewState::zoom_of(u32::from(z)));
    if let Some(tl) = sh.sheet_view.top_left_cell {
        st.view.top_left = (
            tl.row.saturating_sub(1),
            u32::from(tl.col.saturating_sub(1)),
        );
    }
    if let Some(sel) = sh.sheet_view.selections.first() {
        if let Some(ac) = sel.active_cell {
            st.view.active = (
                ac.row.saturating_sub(1),
                u32::from(ac.col.saturating_sub(1)),
            );
            st.view.range = (
                st.view.active.0,
                st.view.active.1,
                st.view.active.0,
                st.view.active.1,
            );
        }
        if let Some(ref sq) = sel.sqref {
            if let Some(first) = sq.0.first() {
                st.view.range = (
                    first.min_row.saturating_sub(1),
                    u32::from(first.min_col.saturating_sub(1)),
                    first.max_row.saturating_sub(1),
                    u32::from(first.max_col.saturating_sub(1)),
                );
            }
        }
    }

    // Phonetics
    for (&(r1, c1), text) in &sh.phonetic_cells {
        if !text.is_empty() {
            let r0 = r1.saturating_sub(1);
            let c0 = u32::from(c1.saturating_sub(1));
            let base = match sh.get_value(CellAddr { row: r1, col: c1 }) {
                xlsx6::grid::CellValue::Text(ref s) => s.clone(),
                _ => text.clone(),
            };
            let eb = base.encode_utf16().count() as u32;
            if let Some(ph) = CellPhonetic::new(
                base,
                vec![PhoneticRun {
                    sb: 0,
                    eb: eb.max(1),
                    text: text.clone(),
                }],
                PhoneticKind::NoConversion,
                PhoneticAlign::NoControl,
            ) {
                st.phonetics.insert(crate::pack_cell_pos(r0, c0), ph);
            }
        }
    }

    // AutoFilter
    if let Some(ref af) = sh.auto_filter {
        st.filter = Some(from_xlsx6_auto_filter(af));
    }

    // Sheet protection
    if let Ok(Some(sp)) = eng.sheet_protection(sid) {
        if sp.enabled {
            let mut deny = 0u16;
            if !sp.select_locked_cells {
                deny |= SELECT_LOCKED_CELLS;
            }
            if !sp.select_unlocked_cells {
                deny |= SELECT_UNLOCKED_CELLS;
            }
            if !sp.format_cells {
                deny |= FORMAT_CELLS;
            }
            if !sp.format_columns {
                deny |= FORMAT_COLUMNS;
            }
            if !sp.format_rows {
                deny |= FORMAT_ROWS;
            }
            if !sp.insert_columns {
                deny |= INSERT_COLUMNS;
            }
            if !sp.insert_rows {
                deny |= INSERT_ROWS;
            }
            if !sp.insert_hyperlinks {
                deny |= INSERT_HYPERLINKS;
            }
            if !sp.delete_columns {
                deny |= DELETE_COLUMNS;
            }
            if !sp.delete_rows {
                deny |= DELETE_ROWS;
            }
            if !sp.sort {
                deny |= SORT;
            }
            if !sp.auto_filter {
                deny |= AUTO_FILTER;
            }
            if !sp.pivot_tables {
                deny |= PIVOT_TABLES;
            }
            if sp.objects {
                deny |= OBJECTS;
            }
            if sp.scenarios {
                deny |= SCENARIOS;
            }
            let credential = match sp.legacy_password_hash {
                Some(h) => Credential::Legacy(h),
                None => Credential::None,
            };
            let ranges = sp
                .allow_edit_ranges
                .iter()
                .map(|ar| ProtectedRange {
                    name: ar.title.clone(),
                    areas: vec![CellBox {
                        row0: ar.rect.min_row.saturating_sub(1),
                        col0: u32::from(ar.rect.min_col.saturating_sub(1)),
                        row1: ar.rect.max_row.saturating_sub(1),
                        col1: u32::from(ar.rect.max_col.saturating_sub(1)),
                    }],
                    credential: match ar.password_hash_xor16 {
                        Some(h) => Credential::Legacy(h),
                        None => Credential::None,
                    },
                    descriptor: None,
                })
                .collect();
            st.protect = Some(SheetProtection {
                on: true,
                deny,
                credential,
                ranges,
            });
        }
    }

    // Sparklines
    if let Ok(groups) = eng.sparkline_groups(sid) {
        for g in groups {
            let sparklines: Vec<Sparkline> = g
                .items
                .iter()
                .map(|it| {
                    let range = it.data_rect.to_a1_range();
                    let data = match &it.data_sheet {
                        Some(sn) => format!("{}!{range}", quote_sheet_for_defined_name(sn)),
                        None => range,
                    };
                    Sparkline {
                        data,
                        row: it.location.row.saturating_sub(1),
                        col: u32::from(it.location.col.saturating_sub(1)),
                    }
                })
                .collect();
            st.sparklines.groups.push(SparklineGroup {
                kind: match g.kind {
                    Xlsx6SparkKind::Line => SparklineKind::Line,
                    Xlsx6SparkKind::Column => SparklineKind::Column,
                    Xlsx6SparkKind::WinLoss => SparklineKind::WinLoss,
                },
                line_weight: g.line_weight_pt,
                empty_cells: match g.empty_mode {
                    SparklineEmptyMode::Gaps => EmptyCells::Gap,
                    SparklineEmptyMode::Span => EmptyCells::Span,
                    SparklineEmptyMode::Zero => EmptyCells::Zero,
                },
                display_hidden: g.display_hidden,
                markers: g.show_markers,
                high: g.show_high,
                low: g.show_low,
                first: g.show_first,
                last: g.show_last,
                negative: g.show_negative,
                display_x_axis: g.display_x_axis,
                right_to_left: g.right_to_left,
                min: match g.min_axis_mode {
                    SparklineAxisMode::Individual => AxisBound::Individual,
                    SparklineAxisMode::Group => AxisBound::Group,
                    SparklineAxisMode::Custom(v) => AxisBound::Custom(v),
                },
                max: match g.max_axis_mode {
                    SparklineAxisMode::Individual => AxisBound::Individual,
                    SparklineAxisMode::Group => AxisBound::Group,
                    SparklineAxisMode::Custom(v) => AxisBound::Custom(v),
                },
                date_axis: None,
                colors: SparklineColors {
                    series: g.palette.series_argb & 0x00FF_FFFF,
                    negative: g.palette.negative_argb & 0x00FF_FFFF,
                    axis: g.palette.axis_argb & 0x00FF_FFFF,
                    markers: g.palette.markers_argb & 0x00FF_FFFF,
                    first: g.palette.first_argb & 0x00FF_FFFF,
                    last: g.palette.last_argb & 0x00FF_FFFF,
                    high: g.palette.high_argb & 0x00FF_FFFF,
                    low: g.palette.low_argb & 0x00FF_FFFF,
                },
                sparklines,
            });
        }
    }

    // Print area & titles from defined_name_records
    for rec in eng.defined_name_records() {
        if rec.local_sheet_id == Some(sid.0) {
            if rec.name.eq_ignore_ascii_case("_xlnm.Print_Area") {
                for part in rec.formula.split(',') {
                    let body = part.split('!').next_back().unwrap_or(part).trim();
                    if let Some(b) = CellBox::parse(body) {
                        st.page.print_area.push(b);
                    }
                }
            } else if rec.name.eq_ignore_ascii_case("_xlnm.Print_Titles") {
                for part in rec.formula.split(',') {
                    let body = part.split('!').next_back().unwrap_or(part).trim();
                    if let Some(b) = CellBox::parse(body) {
                        if b.col0 == 0 && b.col1 == 16_383 {
                            st.page.title_rows = Some((b.row0, b.row1));
                        } else if b.row0 == 0 && b.row1 == 1_048_575 {
                            st.page.title_cols = Some((b.col0, b.col1));
                        }
                    }
                }
            }
        }
    }

    if is_first {
        let pr = eng.calc_pr();
        st.calc_options = CalcOptions {
            mode: match pr.calc_mode {
                Xlsx6CalcMode::Auto => CalcMode::Auto,
                Xlsx6CalcMode::AutoNoTable => CalcMode::AutoNoTable,
                Xlsx6CalcMode::Manual => CalcMode::Manual,
            },
            calc_on_save: true,
            full_calc_on_load: pr.full_calc_on_load,
            iterate: pr.iterate,
            iterate_count: (pr.iterate_count as u16).clamp(1, crate::MAX_ITERATE_COUNT),
            iterate_delta: if CalcOptions::valid_iterate_delta(pr.iterate_delta) {
                pr.iterate_delta
            } else {
                crate::DEFAULT_ITERATE_DELTA
            },
        };
        if eng.styles().theme.colors_argb != DEFAULT_OFFICE_THEME_ARGB {
            let mut rgb = [0u32; 12];
            for (dst, src) in rgb.iter_mut().zip(eng.styles().theme.colors_argb.iter()) {
                *dst = *src & 0x00FF_FFFF;
            }
            st.workbook_theme = Some(rgb);
        }
        if let Some(default_xs) = eng.styles().resolve_style(xlsx6::grid::StyleId(0)) {
            let name = default_xs.font.name.trim();
            let size_pt = f64::from(default_xs.font.size_half_pt) / 2.0;
            if !name.is_empty() && name != "Liberation Sans" {
                st.default_font = DefaultFont::new(name, size_pt);
            }
        }
    }
}

fn quote_sheet_for_defined_name(name: &str) -> String {
    if name.contains([' ', '\'', '!', ',', ':']) {
        format!("'{}'", name.replace('\'', "''"))
    } else {
        name.to_string()
    }
}

fn to_xlsx6_auto_filter(f: &SheetFilter) -> AutoFilterSpec {
    let range = CellRect {
        min_row: f.range.row0 + 1,
        max_row: f.range.row1 + 1,
        min_col: (f.range.col0 + 1) as u16,
        max_col: (f.range.col1 + 1) as u16,
    };
    let mut columns = Vec::new();
    for fc in &f.columns {
        let col_id = fc.col.saturating_sub(f.range.col0).min(u32::from(u16::MAX)) as u16;
        let predicate = match &fc.criteria {
            FilterCriteria::Values {
                values,
                blank,
                dates,
            } => FilterColumnPredicate::Values(DiscreteFilters {
                values: values.clone(),
                blank: *blank,
                date_groups: dates
                    .iter()
                    .map(|d| DateGroupItem {
                        year: i32::from(d.year),
                        month: (d.month > 0).then_some(u32::from(d.month)),
                        day: (d.day > 0).then_some(u32::from(d.day)),
                        hour: (d.hour > 0).then_some(u32::from(d.hour)),
                        minute: (d.minute > 0).then_some(u32::from(d.minute)),
                        second: (d.second > 0).then_some(u32::from(d.second)),
                        grouping: match d.unit {
                            DateUnit::Year => DateGroupingLevel::Year,
                            DateUnit::Month => DateGroupingLevel::Month,
                            DateUnit::Day => DateGroupingLevel::Day,
                            DateUnit::Hour => DateGroupingLevel::Hour,
                            DateUnit::Minute => DateGroupingLevel::Minute,
                            DateUnit::Second => DateGroupingLevel::Second,
                        },
                    })
                    .collect(),
            }),
            FilterCriteria::Custom { and, first, second } => {
                let to_clause = |c: &CustomCondition| CustomFilterClause {
                    operator: match c.op {
                        None | Some(CustomOp::Equal) => CustomFilterOp::Equal,
                        Some(CustomOp::NotEqual) => CustomFilterOp::NotEqual,
                        Some(CustomOp::GreaterThan) => CustomFilterOp::GreaterThan,
                        Some(CustomOp::GreaterThanOrEqual) => CustomFilterOp::GreaterThanOrEqual,
                        Some(CustomOp::LessThan) => CustomFilterOp::LessThan,
                        Some(CustomOp::LessThanOrEqual) => CustomFilterOp::LessThanOrEqual,
                    },
                    val: c.text.clone(),
                };
                let mut clauses = vec![to_clause(first)];
                if let Some(sec) = second {
                    clauses.push(to_clause(sec));
                }
                FilterColumnPredicate::Custom(xlsx6::grid::CustomFiltersSpec {
                    and_join: *and,
                    clauses,
                })
            }
            FilterCriteria::Top {
                bottom,
                percent,
                count,
            } => FilterColumnPredicate::Top10(Top10FilterSpec {
                top: !*bottom,
                percent: *percent,
                val: f64::from(*count),
                filter_val: None,
            }),
            FilterCriteria::Average { above } => {
                FilterColumnPredicate::Dynamic(DynamicFilterSpec {
                    kind: if *above {
                        DynamicFilterType::AboveAverage
                    } else {
                        DynamicFilterType::BelowAverage
                    },
                    val: None,
                    max_val: None,
                })
            }
            FilterCriteria::DynamicDate(dyn_f) => {
                FilterColumnPredicate::Dynamic(DynamicFilterSpec {
                    kind: to_xlsx6_dynamic(*dyn_f),
                    val: None,
                    max_val: None,
                })
            }
            FilterCriteria::Color { font, .. } => {
                FilterColumnPredicate::Color(xlsx6::grid::ColorFilterSpec {
                    dxf_id: None,
                    cell_color: !*font,
                })
            }
        };
        columns.push(FilterColumnSpec {
            col_id,
            hidden_button: f.hidden_buttons.contains(&fc.col),
            show_button: !f.hidden_buttons.contains(&fc.col),
            predicate: Some(predicate),
        });
    }
    AutoFilterSpec {
        range,
        columns,
        sort_state: None,
        filter_mode: !f.columns.is_empty(),
        uid: None,
    }
}

fn from_xlsx6_auto_filter(af: &AutoFilterSpec) -> SheetFilter {
    let range = CellBox {
        row0: af.range.min_row.saturating_sub(1),
        col0: u32::from(af.range.min_col.saturating_sub(1)),
        row1: af.range.max_row.saturating_sub(1),
        col1: u32::from(af.range.max_col.saturating_sub(1)),
    };
    let mut columns = Vec::new();
    let mut hidden_buttons = Vec::new();
    for fc in &af.columns {
        let col = range.col0.saturating_add(u32::from(fc.col_id));
        if fc.hidden_button {
            hidden_buttons.push(col);
        }
        let Some(ref pred) = fc.predicate else {
            continue;
        };
        let criteria = match pred {
            FilterColumnPredicate::Values(d) => FilterCriteria::Values {
                values: d.values.clone(),
                blank: d.blank,
                dates: d
                    .date_groups
                    .iter()
                    .map(|g| DateGroup {
                        unit: match g.grouping {
                            DateGroupingLevel::Year => DateUnit::Year,
                            DateGroupingLevel::Month => DateUnit::Month,
                            DateGroupingLevel::Day => DateUnit::Day,
                            DateGroupingLevel::Hour => DateUnit::Hour,
                            DateGroupingLevel::Minute => DateUnit::Minute,
                            DateGroupingLevel::Second => DateUnit::Second,
                        },
                        year: g.year.clamp(0, i32::from(u16::MAX)) as u16,
                        month: g.month.unwrap_or(0).min(255) as u8,
                        day: g.day.unwrap_or(0).min(255) as u8,
                        hour: g.hour.unwrap_or(0).min(255) as u8,
                        minute: g.minute.unwrap_or(0).min(255) as u8,
                        second: g.second.unwrap_or(0).min(255) as u8,
                    })
                    .collect(),
            },
            FilterColumnPredicate::Custom(cf) => {
                let from_clause = |c: &CustomFilterClause| CustomCondition {
                    op: Some(match c.operator {
                        CustomFilterOp::Equal => CustomOp::Equal,
                        CustomFilterOp::NotEqual => CustomOp::NotEqual,
                        CustomFilterOp::GreaterThan => CustomOp::GreaterThan,
                        CustomFilterOp::GreaterThanOrEqual => CustomOp::GreaterThanOrEqual,
                        CustomFilterOp::LessThan => CustomOp::LessThan,
                        CustomFilterOp::LessThanOrEqual => CustomOp::LessThanOrEqual,
                    }),
                    text: c.val.clone(),
                };
                let Some(first) = cf.clauses.first() else {
                    continue;
                };
                FilterCriteria::Custom {
                    and: cf.and_join,
                    first: from_clause(first),
                    second: cf.clauses.get(1).map(from_clause),
                }
            }
            FilterColumnPredicate::Top10(t) => FilterCriteria::Top {
                bottom: !t.top,
                percent: t.percent,
                count: t.val.round().max(1.0) as u32,
            },
            FilterColumnPredicate::Dynamic(d) => match d.kind {
                DynamicFilterType::AboveAverage => FilterCriteria::Average { above: true },
                DynamicFilterType::BelowAverage => FilterCriteria::Average { above: false },
                other => match from_xlsx6_dynamic(other) {
                    Some(dd) => FilterCriteria::DynamicDate(dd),
                    None => continue,
                },
            },
            FilterColumnPredicate::Color(c) => FilterCriteria::Color {
                font: !c.cell_color,
                color: None,
            },
            FilterColumnPredicate::Icon { .. } => continue,
        };
        columns.push(FilterColumn { col, criteria });
    }
    SheetFilter {
        range,
        columns,
        hidden_buttons,
        hidden: Vec::new(),
    }
}

fn to_xlsx6_dynamic(d: DynamicDate) -> DynamicFilterType {
    match d {
        DynamicDate::Today => DynamicFilterType::Today,
        DynamicDate::Yesterday => DynamicFilterType::Yesterday,
        DynamicDate::Tomorrow => DynamicFilterType::Tomorrow,
        DynamicDate::ThisWeek => DynamicFilterType::ThisWeek,
        DynamicDate::LastWeek => DynamicFilterType::LastWeek,
        DynamicDate::NextWeek => DynamicFilterType::NextWeek,
        DynamicDate::ThisMonth => DynamicFilterType::ThisMonth,
        DynamicDate::LastMonth => DynamicFilterType::LastMonth,
        DynamicDate::NextMonth => DynamicFilterType::NextMonth,
        DynamicDate::ThisQuarter => DynamicFilterType::ThisQuarter,
        DynamicDate::LastQuarter => DynamicFilterType::LastQuarter,
        DynamicDate::NextQuarter => DynamicFilterType::NextQuarter,
        DynamicDate::ThisYear => DynamicFilterType::ThisYear,
        DynamicDate::LastYear => DynamicFilterType::LastYear,
        DynamicDate::NextYear => DynamicFilterType::NextYear,
        DynamicDate::YearToDate => DynamicFilterType::YearToDate,
        DynamicDate::Q1 => DynamicFilterType::Q1,
        DynamicDate::Q2 => DynamicFilterType::Q2,
        DynamicDate::Q3 => DynamicFilterType::Q3,
        DynamicDate::Q4 => DynamicFilterType::Q4,
        DynamicDate::M1 => DynamicFilterType::M1,
        DynamicDate::M2 => DynamicFilterType::M2,
        DynamicDate::M3 => DynamicFilterType::M3,
        DynamicDate::M4 => DynamicFilterType::M4,
        DynamicDate::M5 => DynamicFilterType::M5,
        DynamicDate::M6 => DynamicFilterType::M6,
        DynamicDate::M7 => DynamicFilterType::M7,
        DynamicDate::M8 => DynamicFilterType::M8,
        DynamicDate::M9 => DynamicFilterType::M9,
        DynamicDate::M10 => DynamicFilterType::M10,
        DynamicDate::M11 => DynamicFilterType::M11,
        DynamicDate::M12 => DynamicFilterType::M12,
    }
}

fn from_xlsx6_dynamic(d: DynamicFilterType) -> Option<DynamicDate> {
    Some(match d {
        DynamicFilterType::Today => DynamicDate::Today,
        DynamicFilterType::Yesterday => DynamicDate::Yesterday,
        DynamicFilterType::Tomorrow => DynamicDate::Tomorrow,
        DynamicFilterType::ThisWeek => DynamicDate::ThisWeek,
        DynamicFilterType::LastWeek => DynamicDate::LastWeek,
        DynamicFilterType::NextWeek => DynamicDate::NextWeek,
        DynamicFilterType::ThisMonth => DynamicDate::ThisMonth,
        DynamicFilterType::LastMonth => DynamicDate::LastMonth,
        DynamicFilterType::NextMonth => DynamicDate::NextMonth,
        DynamicFilterType::ThisQuarter => DynamicDate::ThisQuarter,
        DynamicFilterType::LastQuarter => DynamicDate::LastQuarter,
        DynamicFilterType::NextQuarter => DynamicDate::NextQuarter,
        DynamicFilterType::ThisYear => DynamicDate::ThisYear,
        DynamicFilterType::LastYear => DynamicDate::LastYear,
        DynamicFilterType::NextYear => DynamicDate::NextYear,
        DynamicFilterType::YearToDate => DynamicDate::YearToDate,
        DynamicFilterType::Q1 => DynamicDate::Q1,
        DynamicFilterType::Q2 => DynamicDate::Q2,
        DynamicFilterType::Q3 => DynamicDate::Q3,
        DynamicFilterType::Q4 => DynamicDate::Q4,
        DynamicFilterType::M1 => DynamicDate::M1,
        DynamicFilterType::M2 => DynamicDate::M2,
        DynamicFilterType::M3 => DynamicDate::M3,
        DynamicFilterType::M4 => DynamicDate::M4,
        DynamicFilterType::M5 => DynamicDate::M5,
        DynamicFilterType::M6 => DynamicDate::M6,
        DynamicFilterType::M7 => DynamicDate::M7,
        DynamicFilterType::M8 => DynamicDate::M8,
        DynamicFilterType::M9 => DynamicDate::M9,
        DynamicFilterType::M10 => DynamicDate::M10,
        DynamicFilterType::M11 => DynamicDate::M11,
        DynamicFilterType::M12 => DynamicDate::M12,
        _ => return None,
    })
}
