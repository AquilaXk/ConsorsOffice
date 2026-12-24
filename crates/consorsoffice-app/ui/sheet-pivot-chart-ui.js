(function (host) {
  "use strict";

  // 삽입 ▸ 차트 ▸ 피벗 차트 & 피벗 테이블 분석 ▸ 도구 ▸ 피벗 차트 (PD-470).
  // Creates a `SheetChart` linked via `pivotSource` to an existing PivotTable (or creates a PivotTable
  // from the active data region first) and keeps linked charts synchronized whenever the pivot table's
  // output location/size changes on refresh, edit, or slicer filter.
  const DIALOG = "sheet-pivot-chart-dialog";
  const PIVOT_CHART_TYPES = Object.freeze([
    ["column", "묶은 세로 막대형"],
    ["bar", "묶은 가로 막대형"],
    ["line", "꺾은선형"],
    ["pie", "원형"],
    ["doughnut", "도넛형"],
    ["radar", "방사형"],
    ["combo", "콤보"],
  ]);
  const LEGENDS = Object.freeze([
    ["right", "오른쪽"],
    ["bottom", "아래쪽"],
    ["top", "위쪽"],
    ["none", "없음"],
  ]);
  const KO_COLLATOR = new Intl.Collator("ko");

  function createSheetPivotChartUi(deps) {
    const {
      document,
      grid,
      sheetDataStore,
      getActiveSheetName,
      commitIfEditing,
      focusAnchor,
      snapshotDomSheetCells,
      enqueueWorkspaceHistoryOp,
      drainInFlightSheetWork,
      sheetHistory,
      kit,
      say,
    } = deps;

    const layoutApi = host.__CONSORSOFFICE_SHEET_LAYOUT__;
    const svgApi = () => host.__CONSORSOFFICE_SHEET_CHART_SVG__;
    const refs = host.__CONSORSOFFICE_SHEET_REFS__;
    const utils = host.__CONSORSOFFICE_SHEET_UTILS__;
    const $ = (id) => document.getElementById(id);

    let bound = false;
    let syncing = false;
    let running = false;

    function isProtected(sheet, notify, message = "보호된 시트에서는 피벗 차트를 삽입할 수 없습니다.") {
      const guard = host.__CONSORSOFFICE_SHEET_PROTECT__;
      if (!guard?.isOn(sheet)) return false;
      if (notify) {
        guard.alertBlocked?.();
        say(message);
      }
      return true;
    }

    function allPivots() {
      const out = [];
      const all = layoutApi.getAll();
      for (const sheet of Object.keys(all)) {
        for (const pivot of all[sheet]?.pivots || []) {
          out.push({ sheet, pivot });
        }
      }
      return out;
    }

    function pivotChartDataRange(pivotSheet, pivot) {
      const box = layoutApi.pivotBox(pivot);
      if (box.r2 < box.r1 || box.c2 < box.c1) return "";
      const q = utils.quoteFormulaSheetName(pivotSheet);
      // Exclude the grand-total bottom row when the pivot has at least 3 rows so category bars stay legible.
      const lastRow = box.r2 - box.r1 >= 2 ? box.r2 - 1 : box.r2;
      const a = "$" + refs.colName(box.c1) + "$" + box.r1;
      const b = "$" + refs.colName(box.c2) + "$" + lastRow;
      return `${q}!${a}:${b}`;
    }

    function syncLinkedCharts() {
      if (syncing) return;
      syncing = true;
      try {
        const pivotsByName = new Map();
        for (const item of allPivots()) {
          pivotsByName.set(item.pivot.name, item);
        }
        const all = layoutApi.getAll();
        for (const chartSheet of Object.keys(all)) {
          const charts = layoutApi.chartsOf(chartSheet);
          if (!charts.length) continue;
          let changed = false;
          const next = charts.map((chart) => {
            if (!chart.pivotSource) return chart;
            const found = pivotsByName.get(chart.pivotSource);
            if (!found) return chart;
            const targetRange = pivotChartDataRange(found.sheet, found.pivot);
            if (!targetRange || targetRange === chart.dataRange) return chart;
            changed = true;
            const updated = { ...chart, dataRange: targetRange };
            const series = svgApi()?.deriveChartSeries?.(updated, chartSheet, sheetDataStore) || [];
            if (series.length > 0) updated.series = series;
            else delete updated.series;
            return updated;
          });
          if (changed) layoutApi.setCharts(chartSheet, next);
        }
      } finally {
        syncing = false;
      }
    }

    function onPivotRenamed(oldName, newName) {
      if (!oldName || !newName || oldName === newName) return;
      const all = layoutApi.getAll();
      for (const chartSheet of Object.keys(all)) {
        const charts = layoutApi.chartsOf(chartSheet);
        if (!charts.some((c) => c.pivotSource === oldName)) continue;
        layoutApi.setCharts(
          chartSheet,
          charts.map((c) => (c.pivotSource === oldName ? { ...c, pivotSource: newName } : c))
        );
      }
    }

    function onPivotDeleted(pivotName) {
      if (!pivotName) return;
      const all = layoutApi.getAll();
      for (const chartSheet of Object.keys(all)) {
        const charts = layoutApi.chartsOf(chartSheet);
        if (!charts.some((c) => c.pivotSource === pivotName)) continue;
        layoutApi.setCharts(
          chartSheet,
          charts.map((c) => {
            if (c.pivotSource !== pivotName) return c;
            const copy = { ...c };
            delete copy.pivotSource;
            return copy;
          })
        );
      }
    }

    async function insertPivotChart({ pivotName, chartType, title, legend, switchRowCol }) {
      const sheet = getActiveSheetName();
      if (isProtected(sheet, true)) return { ok: false, error: "보호된 시트에서는 피벗 차트를 삽입할 수 없습니다." };
      const found = allPivots().find((p) => p.pivot.name === pivotName);
      if (!found) {
        return { ok: false, error: "연결할 피벗 테이블을 찾지 못했습니다." };
      }
      if (layoutApi.chartsOf(sheet).length >= layoutApi.MAX_CHARTS_PER_SHEET) {
        return { ok: false, error: "시트당 차트 수 한도(" + layoutApi.MAX_CHARTS_PER_SHEET + "개)를 초과했습니다." };
      }
      snapshotDomSheetCells?.();
      const dataRange = pivotChartDataRange(found.sheet, found.pivot);
      if (!dataRange) return { ok: false, error: "피벗 테이블 범위가 올바르지 않습니다." };
      let created = null;
      let limitError = "";
      await enqueueWorkspaceHistoryOp(async () => {
        await drainInFlightSheetWork();
        commitIfEditing?.();
        if (isProtected(sheet, true)) {
          limitError = "보호된 시트에서는 피벗 차트를 삽입할 수 없습니다.";
          return;
        }
        const current = layoutApi.chartsOf(sheet);
        if (current.length >= layoutApi.MAX_CHARTS_PER_SHEET) {
          limitError = "시트당 차트 수 한도(" + layoutApi.MAX_CHARTS_PER_SHEET + "개)를 초과했습니다.";
          return;
        }
        const liveFound = allPivots().find((p) => p.pivot.name === pivotName);
        if (!liveFound) {
          limitError = "연결할 피벗 테이블을 찾지 못했습니다.";
          return;
        }
        const liveRange = pivotChartDataRange(liveFound.sheet, liveFound.pivot) || dataRange;
        const box = layoutApi.pivotBox(liveFound.pivot);
        const baseLeft = (liveFound.sheet === sheet ? grid.colLeft(Math.min(grid.MAX_COLS, box.c2 + 1)) : grid.colLeft(2)) + 16 + (current.length % 4) * 24;
        const baseTop = (liveFound.sheet === sheet ? grid.rowTop(box.r1) : grid.rowTop(2)) + 4 + (current.length % 4) * 20;
        const anchor = {
          ...grid.anchorAt(baseLeft, baseTop, 420, 260),
          left: baseLeft,
          top: baseTop,
          width: 420,
          height: 260,
          editAs: "twoCell",
        };
        try {
          created = svgApi().createChartModel({
            sheetName: sheet,
            sheetDataStore,
            existingCharts: current,
            spec: {
              chartType: chartType || "column",
              dataRange: liveRange,
              title: String(title || liveFound.pivot.name).trim().slice(0, 160),
              legend: legend || "right",
              switchRowCol: Boolean(switchRowCol),
            },
            anchorFromRect: () => anchor,
          });
        } catch (err) {
          limitError = err?.message || "피벗 차트를 삽입하지 못했습니다.";
          return;
        }
        created.pivotSource = liveFound.pivot.name;
        const step = sheetHistory.begin({ parts: ["sheetLayout"] });
        layoutApi.setCharts(sheet, [...current, created]);
        sheetHistory.commit(step);
      });
      if (limitError || !created) return { ok: false, error: limitError || "피벗 차트를 삽입하지 못했습니다." };
      say("피벗 차트 삽입");
      return { ok: true, chart: created };
    }

    function openDialogForPivot(preferredPivot = null) {
      ensureBound();
      const sheet = getActiveSheetName();
      if (isProtected(sheet, true)) return false;
      const list = allPivots();
      if (list.length === 0) {
        say("피벗 테이블이 없습니다.");
        host.__CONSORSOFFICE_SHEET_PIVOT__?.openPivotDialog?.();
        return false;
      }
      kit.fillOptions(
        "sheet-pchart-source",
        list.map(({ sheet: sh, pivot }) => [pivot.name, `${pivot.name} (${sh}!${pivot.location})`])
      );
      kit.fillOptions("sheet-pchart-type", PIVOT_CHART_TYPES);
      kit.fillOptions("sheet-pchart-legend", LEGENDS);
      const active = preferredPivot || host.__CONSORSOFFICE_SHEET_PIVOT__?.pivotAtActive?.() || list[0].pivot;
      kit.setSelect("sheet-pchart-source", active.name);
      kit.setSelect("sheet-pchart-type", "column");
      kit.setSelect("sheet-pchart-legend", "right");
      kit.setVal("sheet-pchart-title", active.name);
      kit.setChecked("sheet-pchart-switch", false);
      kit.note("sheet-pchart-status", "");
      if (!kit.openDialog(DIALOG)) return false;
      $("btn-sheet-pchart-ok")?.focus?.();
      return true;
    }

    async function handleOk() {
      if (running) return;
      running = true;
      const okBtn = $("btn-sheet-pchart-ok");
      if (okBtn) okBtn.disabled = true;
      kit.note("sheet-pchart-status", "");
      try {
        const res = await insertPivotChart({
          pivotName: kit.val("sheet-pchart-source"),
          chartType: kit.val("sheet-pchart-type"),
          title: kit.val("sheet-pchart-title"),
          legend: kit.val("sheet-pchart-legend"),
          switchRowCol: kit.checked("sheet-pchart-switch"),
        });
        if (!res.ok) {
          kit.note("sheet-pchart-status", res.error || "피벗 차트를 삽입하지 못했습니다.");
          return;
        }
        kit.closeDialog(DIALOG);
        focusAnchor?.();
      } catch (err) {
        kit.note("sheet-pchart-status", err?.message || "피벗 차트를 삽입하지 못했습니다.");
      } finally {
        running = false;
        if (okBtn) okBtn.disabled = false;
      }
    }

    const FILTER_DIALOG = "sheet-pchart-filter-dialog";
    const MAX_FILTER_FIELD_BUTTONS = 8;
    const MAX_UNIQUE_FILTER_VALUES = 1000;
    const MAX_SCAN_CELLS = 200000;
    let activeFilterCtx = null;

    function collectUniqueFieldValues(pivot, fieldCol) {
      const srcSheet = pivot.sourceSheet || getActiveSheetName();
      if (srcSheet === getActiveSheetName()) snapshotDomSheetCells?.(srcSheet);
      const map = sheetDataStore[srcSheet] || {};
      const m = /^([A-Za-z]+)(\d+):([A-Za-z]+)(\d+)$/.exec(String(pivot.sourceRange || "").replace(/\$/g, "").trim());
      if (!m) return { values: [], hasBlank: false, truncated: false };
      const c1 = refs.colIndex(m[1].toUpperCase());
      const r1 = Number(m[2]);
      const c2 = refs.colIndex(m[3].toUpperCase());
      const r2 = Number(m[4]);
      const loCol = Math.min(c1, c2);
      const hiCol = Math.max(c1, c2);
      const loRow = Math.min(r1, r2);
      const hiRow = Math.max(r1, r2);
      const startRow = pivot.hasHeader !== false ? loRow + 1 : loRow;
      const targetCol = loCol + fieldCol;
      if (startRow > hiRow || targetCol < loCol || targetCol > hiCol) {
        return { values: [], hasBlank: false, truncated: false };
      }
      const seen = new Set();
      const usedDataRows = new Set();
      const nonEmptyTargetRows = new Set();
      let truncated = false;
      let scanned = 0;
      for (const ref of Object.keys(map)) {
        if ((scanned += 1) > MAX_SCAN_CELLS) {
          truncated = true;
          break;
        }
        const pos = refs.parseRef(ref);
        if (!pos || pos.row < startRow || pos.row > hiRow || pos.col < loCol || pos.col > hiCol) continue;
        const entry = map[ref];
        const txt = String(typeof entry === "string" ? entry : (entry?.value ?? entry?.raw ?? "")).trim();
        if (!txt) continue;
        usedDataRows.add(pos.row);
        if (pos.col !== targetCol) continue;
        nonEmptyTargetRows.add(pos.row);
        if (!seen.has(txt)) {
          if (seen.size >= MAX_UNIQUE_FILTER_VALUES) {
            truncated = true;
          } else {
            seen.add(txt);
          }
        }
      }
      const hasBlank = nonEmptyTargetRows.size < usedDataRows.size;
      const values = Array.from(seen).sort((a, b) => KO_COLLATOR.compare(a, b));
      return { values, hasBlank, truncated };
    }

    function openFieldFilterDialog(pivotSheet, pivotName, fieldCol) {
      ensureBound();
      const found = allPivots().find((p) => p.sheet === pivotSheet && p.pivot.name === pivotName)
        || allPivots().find((p) => p.pivot.name === pivotName);
      if (!found) return false;
      const { sheet, pivot } = found;
      if (isProtected(sheet, true, "보호된 시트에서는 피벗 차트 필터를 변경할 수 없습니다.")) return false;
      const fieldName = pivot.fieldNames?.[fieldCol] || `필드 ${fieldCol + 1}`;
      const { values, hasBlank, truncated } = collectUniqueFieldValues(pivot, fieldCol);
      const existing = (pivot.filters || []).find((f) => f.col === fieldCol) || null;
      const chosenSet = existing ? new Set(existing.values || []) : null;
      const allowBlank = existing ? Boolean(existing.blank) : true;

      activeFilterCtx = { sheet, pivotName: pivot.name, fieldCol, allValues: values, hasBlank, truncated };
      const titleEl = $("sheet-pchart-filter-title");
      if (titleEl) titleEl.textContent = `피벗 차트 필드 필터: ${fieldName}`;
      const listEl = $("sheet-pchart-filter-list");
      if (listEl) {
        listEl.replaceChildren();
        const addItem = (val, label, checked, isBlank = false) => {
          const li = document.createElement("li");
          li.className = "dialog-row";
          const lbl = document.createElement("label");
          lbl.className = "dialog-checkbox";
          const cb = document.createElement("input");
          cb.type = "checkbox";
          cb.setAttribute("type", "checkbox");
          cb.checked = checked;
          if (isBlank) cb.dataset.pchartBlank = "1";
          else cb.dataset.pchartFilterVal = val;
          lbl.appendChild(cb);
          lbl.appendChild(document.createTextNode(label));
          li.appendChild(lbl);
          listEl.appendChild(li);
        };
        for (const v of values) {
          addItem(v, v, chosenSet ? chosenSet.has(v) : true, false);
        }
        if (hasBlank) {
          addItem("", "(비어 있음)", allowBlank, true);
        }
      }
      const allBox = $("sheet-pchart-filter-all");
      if (allBox) allBox.checked = !existing;
      kit.note("sheet-pchart-filter-status", truncated ? `고유 항목 ${MAX_UNIQUE_FILTER_VALUES}개까지만 표시합니다.` : "");
      return Boolean(kit.openDialog(FILTER_DIALOG));
    }

    async function applyFieldFilterFromDialog(clear = false) {
      if (!activeFilterCtx) return false;
      const { sheet, pivotName, fieldCol, allValues, hasBlank, truncated } = activeFilterCtx;
      let criteria = null;
      if (!clear) {
        const listEl = $("sheet-pchart-filter-list");
        const checkedVals = [];
        let blank = false;
        for (const cb of listEl?.querySelectorAll?.("input[data-pchart-filter-val], input[data-pchart-blank]") || []) {
          if (!cb.checked) continue;
          if (cb.dataset.pchartBlank === "1") blank = true;
          else checkedVals.push(cb.dataset.pchartFilterVal);
        }
        if (checkedVals.length === 0 && !blank) {
          kit.note("sheet-pchart-filter-status", "최소 하나의 항목을 선택해야 합니다.");
          return false;
        }
        const allSelected = !truncated && checkedVals.length === allValues.length && (!hasBlank || blank);
        criteria = allSelected ? null : { values: checkedVals, blank };
      }
      kit.closeDialog(FILTER_DIALOG);
      activeFilterCtx = null;
      const pivotApi = host.__CONSORSOFFICE_SHEET_PIVOT__;
      if (!pivotApi?.applySlicerFilter) return false;
      await pivotApi.applySlicerFilter(sheet, pivotName, fieldCol, criteria);
      syncLinkedCharts();
      say(criteria ? "피벗 차트 필드 필터 적용" : "피벗 차트 필드 필터 해제");
      return true;
    }

    function renderFieldButtons(card, chart) {
      if (!card || !chart?.pivotSource) return;
      const found = allPivots().find((p) => p.pivot.name === chart.pivotSource);
      if (!found) return;
      const { sheet, pivot } = found;
      const cols = [];
      for (const c of [...(pivot.filterFields || []), ...(pivot.rowFields || []), ...(pivot.colFields || [])]) {
        if (Number.isInteger(c) && !cols.includes(c)) cols.push(c);
        if (cols.length >= MAX_FILTER_FIELD_BUTTONS) break;
      }
      if (cols.length === 0) return;
      const bar = document.createElement("div");
      bar.className = "sheet-pchart-field-bar";
      bar.setAttribute("role", "toolbar");
      bar.setAttribute("aria-label", "피벗 차트 필드 필터");
      const activeCols = new Set((pivot.filters || []).map((f) => f.col));
      for (const col of cols) {
        const name = pivot.fieldNames?.[col] || `필드 ${col + 1}`;
        const filtered = activeCols.has(col);
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "sheet-chart-btn";
        btn.dataset.pchartField = String(col);
        btn.dataset.pchartPivot = pivot.name;
        btn.setAttribute("aria-pressed", filtered ? "true" : "false");
        btn.textContent = filtered ? `${name} (필터)` : name;
        btn.addEventListener("click", (ev) => {
          ev.stopPropagation?.();
          openFieldFilterDialog(sheet, pivot.name, col);
        });
        bar.appendChild(btn);
      }
      card.appendChild(bar);
    }

    function ensureBound() {
      if (bound) return;
      bound = true;
      const lazy = host.__CONSORSOFFICE_DIALOG_LAZY__;
      const whenHydrated = (id, fn) => {
        if (lazy?.onHydrate) lazy.onHydrate(id, fn, document);
        else fn();
      };
      whenHydrated("sheet-pivot-chart-dialog", () => {
        $("btn-sheet-pchart-ok")?.addEventListener("click", () => void handleOk());
      });
      whenHydrated("sheet-pchart-filter-dialog", () => {
        $("btn-sheet-pchart-filter-ok")?.addEventListener("click", () => void applyFieldFilterFromDialog(false));
        $("btn-sheet-pchart-filter-clear")?.addEventListener("click", () => void applyFieldFilterFromDialog(true));
        $("sheet-pchart-filter-all")?.addEventListener("change", (ev) => {
          const on = Boolean(ev.target?.checked);
          for (const cb of $("sheet-pchart-filter-list")?.querySelectorAll?.("input[data-pchart-filter-val], input[data-pchart-blank]") || []) {
            cb.checked = on;
          }
        });
      });
      layoutApi.onChange(["charts", "pivots"], syncLinkedCharts);
    }

    const actions = {
      "insert-pivot-chart": () => Promise.resolve(openDialogForPivot(null)),
    };

    const api = {
      bind: ensureBound,
      actions,
      openDialogForPivot,
      insertPivotChart,
      syncLinkedCharts,
      onPivotRenamed,
      onPivotDeleted,
      renderFieldButtons,
      openFieldFilterDialog,
      applyFieldFilterFromDialog,
    };
    host.__CONSORSOFFICE_SHEET_PIVOT_CHART__ = api;
    return api;
  }

  host.__CONSORSOFFICE_CREATE_SHEET_PIVOT_CHART_UI__ = createSheetPivotChartUi;
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
