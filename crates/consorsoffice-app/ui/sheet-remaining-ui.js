(function (host) {
  "use strict";

  // Thin facade bundling the remaining sheet feature UIs (PD-470, PD-479) so `sheet-structure.js` stays well
  // below the 1,000-line ceiling: page background, equation, workbook theme, pivot chart, forecast sheet,
  // data analysis, workbook statistics (통합 문서 통계), plus `#sheet-page-layout-bar` quick buttons.
  const MAX_STATS_SHEETS = 256;
  const MAX_STATS_CELLS_PER_SHEET = 200000;

  function computeSheetCounts(map, layoutApi, sheetName, refsApi) {
    let dataCells = 0;
    let formulas = 0;
    let maxRow = 0;
    let maxCol = -1;
    let scanned = 0;
    for (const ref of Object.keys(map || {})) {
      if ((scanned += 1) > MAX_STATS_CELLS_PER_SHEET) break;
      const entry = map[ref];
      if (!entry) continue;
      const hasFormula = typeof entry.formula === "string" && entry.formula.trim().startsWith("=");
      const hasValue = entry.value !== undefined && entry.value !== null && String(entry.value) !== "";
      if (!hasFormula && !hasValue) continue;
      dataCells += 1;
      if (hasFormula) formulas += 1;
      const parsed = refsApi?.parseRef?.(ref) || host.__CONSORSOFFICE_SHEET_GRID_UTILS__?.parseRef?.(ref);
      if (parsed) {
        const row = Array.isArray(parsed) ? parsed[0] : parsed.row;
        const col = Array.isArray(parsed) ? parsed[1] : parsed.col;
        if (row > maxRow) maxRow = row;
        if (col > maxCol) maxCol = col;
      }
    }
    const refOf = refsApi?.refOf || host.__CONSORSOFFICE_SHEET_GRID_UTILS__?.refOf;
    const endCell = maxRow > 0 && maxCol >= 0 ? (refOf?.(maxRow, maxCol) || "-") : "-";
    const tables = layoutApi?.tablesOf?.(sheetName)?.length || 0;
    const pivots = layoutApi?.pivotsOf?.(sheetName)?.length || 0;
    const charts = layoutApi?.chartsOf?.(sheetName)?.length || 0;
    const notesObj = layoutApi?.notesOf?.(sheetName);
    const notes = notesObj && typeof notesObj === "object" ? Object.keys(notesObj).length : 0;
    return { endCell, dataCells, tables, formulas, pivots, charts, notes };
  }

  function computeWorkbookStats(sheetDataStore, layoutApi, activeSheet, refsApi) {
    const names = Object.keys(sheetDataStore || {}).slice(0, MAX_STATS_SHEETS);
    const cur = computeSheetCounts(sheetDataStore?.[activeSheet], layoutApi, activeSheet, refsApi);
    const wb = { sheets: Math.max(1, names.length), dataCells: 0, tables: 0, formulas: 0, pivots: 0, charts: 0, notes: 0 };
    for (const name of names) {
      const c = name === activeSheet ? cur : computeSheetCounts(sheetDataStore[name], layoutApi, name, refsApi);
      wb.dataCells += c.dataCells;
      wb.tables += c.tables;
      wb.formulas += c.formulas;
      wb.pivots += c.pivots;
      wb.charts += c.charts;
      wb.notes += c.notes;
    }
    return { current: cur, workbook: wb };
  }

  function createSheetRemainingUi(deps) {
    const { document, kit, sheetDataStore, getActiveSheetName, snapshotDomSheetCells, commitIfEditing, runAction } = deps;
    const bgUi = host.__CONSORSOFFICE_CREATE_SHEET_BG_UI__?.(deps) ?? null;
    const eqUi = host.__CONSORSOFFICE_CREATE_SHEET_EQUATION_UI__?.(deps) ?? null;
    const themeUi = host.__CONSORSOFFICE_CREATE_SHEET_THEME_UI__?.(deps) ?? null;
    const pivotChartUi = host.__CONSORSOFFICE_CREATE_SHEET_PIVOT_CHART_UI__?.(deps) ?? null;
    const forecastUi = host.__CONSORSOFFICE_CREATE_SHEET_FORECAST_UI__?.(deps) ?? null;
    const analysisUi = host.__CONSORSOFFICE_CREATE_SHEET_ANALYSIS_UI__?.(deps) ?? null;

    let bound = false;

    function openWorkbookStats() {
      commitIfEditing?.();
      const active = getActiveSheetName?.() || "Sheet1";
      const snap = { ...(sheetDataStore || {}), [active]: snapshotDomSheetCells?.() || sheetDataStore?.[active] || {} };
      const stats = computeWorkbookStats(snap, host.__CONSORSOFFICE_SHEET_LAYOUT__, active, host.__CONSORSOFFICE_SHEET_GRID_UTILS__);
      const grid = document.getElementById("doc-stats-grid");
      if (!grid) return false;
      const notesRow = document.getElementById("doc-stats-notes-row");
      if (notesRow) notesRow.hidden = true;
      const title = document.getElementById("doc-stats-title");
      if (title) title.textContent = "통합 문서 통계";
      const statusEl = document.getElementById("doc-stats-status");
      if (statusEl) statusEl.textContent = "";
      const rows = [
        ["현재 시트 — 시트 끝", stats.current.endCell],
        ["현재 시트 — 데이터가 있는 셀", String(stats.current.dataCells)],
        ["현재 시트 — 표", String(stats.current.tables)],
        ["현재 시트 — 수식", String(stats.current.formulas)],
        ["현재 시트 — 피벗 테이블", String(stats.current.pivots)],
        ["현재 시트 — 차트", String(stats.current.charts)],
        ["현재 시트 — 메모", String(stats.current.notes)],
        ["통합 문서 — 시트", String(stats.workbook.sheets)],
        ["통합 문서 — 데이터가 있는 셀", String(stats.workbook.dataCells)],
        ["통합 문서 — 표", String(stats.workbook.tables)],
        ["통합 문서 — 수식", String(stats.workbook.formulas)],
        ["통합 문서 — 피벗 테이블", String(stats.workbook.pivots)],
        ["통합 문서 — 차트", String(stats.workbook.charts)],
        ["통합 문서 — 메모", String(stats.workbook.notes)],
      ];
      const nodes = [];
      for (const [k, v] of rows) {
        const dt = document.createElement("dt");
        dt.textContent = k;
        const dd = document.createElement("dd");
        dd.textContent = v;
        nodes.push(dt, dd);
      }
      grid.replaceChildren(...nodes);
      kit?.openDialog("doc-stats-dialog");
      document.getElementById("btn-doc-stats-close")?.focus?.();
      return true;
    }

    function bind() {
      if (bound) return;
      bound = true;
      bgUi?.bind();
      themeUi?.bind();
      pivotChartUi?.bind();
      forecastUi?.bind();
      analysisUi?.bind();
      document.getElementById("btn-sheet-pl-setup")?.addEventListener("click", () => void runAction?.("page-setup"));
      document.getElementById("btn-sheet-pl-normal")?.addEventListener("click", () => void runAction?.("view-normal"));
    }

    function syncLayers() {
      bgUi?.syncLayer();
    }

    const actions = {
      ...(bgUi?.actions || {}),
      ...(eqUi?.actions || {}),
      ...(themeUi?.actions || {}),
      ...(pivotChartUi?.actions || {}),
      ...(forecastUi?.actions || {}),
      ...(analysisUi?.actions || {}),
      "workbook-stats": () => Promise.resolve(openWorkbookStats()),
      "toggle-cell-lock": () => {
        const ops = host.__CONSORSOFFICE_SHEET_LOOK_OPS__;
        return Promise.resolve(ops?.run("toggle-cell-lock")).then((res) => {
          ops?.sync?.();
          return res;
        });
      },
    };

    return { bind, syncLayers, actions };
  }

  host.__CONSORSOFFICE_SHEET_WORKBOOK_STATS__ = { computeSheetCounts, computeWorkbookStats };
  host.__CONSORSOFFICE_CREATE_SHEET_REMAINING_UI__ = createSheetRemainingUi;
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
