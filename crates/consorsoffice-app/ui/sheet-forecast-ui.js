(function (host) {
  "use strict";

  // 데이터 ▸ 예측 ▸ 예측 시트 (PD-470).
  // Builds a new forecast worksheet populated with historical observations, `FORECAST.ETS` /
  // `FORECAST.ETS.CONFINT` / `FORECAST.ETS.STAT` formulas, and a forecast chart, committed in one
  // undoable step and immediately recalculated by the sheet formula engine.
  const DIALOG = "sheet-forecast-dialog";
  const MAX_HISTORY_POINTS = 4096;
  const MAX_FORECAST_STEPS = 512;
  const STRICT_INT_RE = /^[+-]?\d+$/;
  const STRICT_NUM_RE = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;
  const FORBIDDEN_CONTROL_RE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/;

  function strictIntInput(raw, min, max) {
    let n = null;
    if (typeof raw === "number") n = raw;
    else if (typeof raw === "string" && STRICT_INT_RE.test(raw.trim())) n = Number(raw.trim());
    return Number.isSafeInteger(n) && n >= min && n <= max ? n : null;
  }

  function strictNumberInput(raw, min, max) {
    let n = null;
    if (typeof raw === "number") n = raw;
    else if (typeof raw === "string" && STRICT_NUM_RE.test(raw.trim())) n = Number(raw.trim());
    return typeof n === "number" && Number.isFinite(n) && n >= min && n <= max ? n : null;
  }
  const CHART_TYPES = Object.freeze([
    ["line", "꺾은선형"],
    ["column", "세로 막대형"],
  ]);
  const SEASON_MODES = Object.freeze([
    ["auto", "자동 검색"],
    ["manual", "수동 설정"],
  ]);
  const MISSING_MODES = Object.freeze([
    ["1", "보간"],
    ["0", "0"],
  ]);
  const AGG_MODES = Object.freeze([
    ["1", "AVERAGE"],
    ["2", "COUNT"],
    ["3", "COUNTA"],
    ["4", "MAX"],
    ["5", "MEDIAN"],
    ["6", "MIN"],
    ["7", "SUM"],
  ]);
  const STAT_LABELS = Object.freeze([
    "Alpha",
    "Beta",
    "Gamma",
    "MASE",
    "SMAPE",
    "MAE",
    "RMSE",
    "단계 크기",
  ]);

  function createSheetForecastUi(deps) {
    const {
      document,
      grid,
      sheetDataStore,
      sheetRowCounts,
      getActiveSheetName,
      getRange,
      getExtent,
      commitIfEditing,
      focusAnchor,
      snapshotDomSheetCells,
      switchSheet,
      recalculateActiveSheetFormulas,
      enqueueWorkspaceHistoryOp,
      drainInFlightSheetWork,
      sheetHistory,
      kit,
      say,
    } = deps;

    const layoutApi = host.__CONSORSOFFICE_SHEET_LAYOUT__;
    const refs = host.__CONSORSOFFICE_SHEET_REFS__;
    const tabNames = () => host.__CONSORSOFFICE_SHEET_TAB_NAMES__;
    const chartData = () => host.__CONSORSOFFICE_SHEET_CHART_DATA__;
    const chartSvg = () => host.__CONSORSOFFICE_SHEET_CHART_SVG__;
    const $ = (id) => document.getElementById(id);

    let bound = false;
    let running = false;

    function nextSheetName(base) {
      const names = Object.keys(sheetDataStore);
      const api = tabNames();
      if (api?.uniqueName) return api.uniqueName(base, names);
      return base;
    }

    function detectRanges(sheet) {
      snapshotDomSheetCells?.();
      const rawSel = getRange?.() || { r1: 1, c1: 1, r2: 1, c2: 1 };
      let box = {
        r1: Math.min(rawSel.r1, rawSel.r2),
        c1: Math.min(rawSel.c1, rawSel.c2),
        r2: Math.max(rawSel.r1, rawSel.r2),
        c2: Math.max(rawSel.c1, rawSel.c2),
      };
      if (box.r1 === box.r2 && box.c1 === box.c2) {
        const map = sheetDataStore[sheet] || {};
        const has = (r, c) => {
          const e = map[refs.refOf(r, c)];
          return Boolean(e && String(e.value ?? e.formula ?? "").trim() !== "");
        };
        const ext = getExtent?.() || { rows: 60, cols: 26 };
        const expanded = host.__CONSORSOFFICE_SHEET_FILTER_CORE__?.regionFrom?.(box, has, ext);
        if (expanded && (expanded.r2 > expanded.r1 || expanded.c2 > expanded.c1)) box = expanded;
      }
      if (box.c2 - box.c1 >= 1) {
        return {
          timeline: `${refs.refOf(box.r1, box.c1)}:${refs.refOf(box.r2, box.c1)}`,
          values: `${refs.refOf(box.r1, box.c1 + 1)}:${refs.refOf(box.r2, box.c1 + 1)}`,
        };
      }
      return {
        timeline: `${refs.refOf(box.r1, box.c1)}:${refs.refOf(box.r2, box.c1)}`,
        values: `${refs.refOf(box.r1, Math.min(grid.MAX_COLS, box.c1 + 1))}:${refs.refOf(box.r2, Math.min(grid.MAX_COLS, box.c1 + 1))}`,
      };
    }

    function extractVector(box) {
      const map = chartData().resolveSheetMap(sheetDataStore, box.sheet);
      const out = [];
      const horizontal = box.r1 === box.r2 && box.c2 > box.c1;
      if (horizontal) {
        for (let c = box.c1; c <= box.c2 && out.length <= MAX_HISTORY_POINTS + 1; c += 1) {
          out.push(map[refs.refOf(box.r1, c)] || null);
        }
      } else {
        for (let r = box.r1; r <= box.r2 && out.length <= MAX_HISTORY_POINTS + 1; r += 1) {
          out.push(map[refs.refOf(r, box.c1)] || null);
        }
      }
      return out;
    }

    function inferStep(times) {
      const diffs = [];
      for (let i = 1; i < times.length; i += 1) {
        const d = times[i] - times[i - 1];
        if (Number.isFinite(d) && d > 0) diffs.push(d);
      }
      if (diffs.length === 0) return 1;
      diffs.sort((a, b) => a - b);
      return diffs[Math.floor(diffs.length / 2)];
    }

    function cloneStyle(style) {
      return style ? structuredClone(style) : undefined;
    }

    async function createForecastSheet(spec) {
      if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
        return { ok: false, error: "예측 설정이 올바르지 않습니다." };
      }
      const sourceSheet = getActiveSheetName();
      snapshotDomSheetCells?.();
      const cd = chartData();
      if (
        typeof spec.timelineRange !== "string" ||
        typeof spec.valuesRange !== "string" ||
        FORBIDDEN_CONTROL_RE.test(spec.timelineRange) ||
        FORBIDDEN_CONTROL_RE.test(spec.valuesRange)
      ) {
        return { ok: false, error: "타임라인과 값 범위가 올바르지 않습니다." };
      }
      const tBox = cd.parseSheetRangeRef(spec.timelineRange, sourceSheet);
      const vBox = cd.parseSheetRangeRef(spec.valuesRange, sourceSheet);
      if (!tBox || !vBox) return { ok: false, error: "타임라인과 값 범위가 올바르지 않습니다." };
      if ((tBox.r2 > tBox.r1 && tBox.c2 > tBox.c1) || (vBox.r2 > vBox.r1 && vBox.c2 > vBox.c1)) {
        return { ok: false, error: "타임라인과 값 범위는 각각 단일 행 또는 단일 열이어야 합니다." };
      }
      const tCells = extractVector(tBox);
      const vCells = extractVector(vBox);
      if (tCells.length !== vCells.length) {
        return { ok: false, error: "타임라인과 값 범위의 길이가 일치해야 합니다." };
      }
      if (tCells.length > MAX_HISTORY_POINTS + 1) {
        return { ok: false, error: `데이터 수가 허용 상한(${MAX_HISTORY_POINTS}개)을 초과했습니다.` };
      }
      const steps = strictIntInput(spec.steps, 1, MAX_FORECAST_STEPS);
      if (steps === null) {
        return { ok: false, error: `예측 기간은 1~${MAX_FORECAST_STEPS} 사이 정수여야 합니다.` };
      }
      if (
        spec.confidenceEnabled !== undefined &&
        spec.confidenceEnabled !== null &&
        typeof spec.confidenceEnabled !== "boolean"
      ) {
        return { ok: false, error: "신뢰 구간 설정이 올바르지 않습니다." };
      }
      if (spec.includeStats !== undefined && spec.includeStats !== null && typeof spec.includeStats !== "boolean") {
        return { ok: false, error: "예측 통계 설정이 올바르지 않습니다." };
      }
      const confOn = spec.confidenceEnabled === true;
      let confPct = 95;
      if (confOn) {
        const parsedPct = strictNumberInput(spec.confidencePct, 1, 99);
        if (parsedPct === null) {
          return { ok: false, error: "신뢰 수준은 1~99 사이 값이어야 합니다." };
        }
        confPct = parsedPct;
      }
      if (
        spec.seasonMode !== undefined &&
        spec.seasonMode !== null &&
        spec.seasonMode !== "auto" &&
        spec.seasonMode !== "manual"
      ) {
        return { ok: false, error: "계절성 설정이 올바르지 않습니다." };
      }
      let seasonArg = 1;
      if (spec.seasonMode === "manual") {
        const rawSeason = strictIntInput(spec.seasonLength, 0, 64);
        if (rawSeason === null) {
          return { ok: false, error: "수동 계절성 주기는 0~64 사이 정수여야 합니다." };
        }
        seasonArg = rawSeason;
      }
      let completionArg = 1;
      if (spec.missingMode !== undefined && spec.missingMode !== null) {
        if (spec.missingMode === "0") completionArg = 0;
        else if (spec.missingMode === "1") completionArg = 1;
        else return { ok: false, error: "누락된 점 채우기 설정이 올바르지 않습니다." };
      }
      let aggArg = 1;
      if (spec.aggregation !== undefined && spec.aggregation !== null) {
        const parsedAgg = strictIntInput(spec.aggregation, 1, 7);
        if (parsedAgg === null) {
          return { ok: false, error: "중복 집계 설정은 1~7 사이 정수여야 합니다." };
        }
        aggArg = parsedAgg;
      }
      if (!["line", "column"].includes(spec.chartType ?? "line")) {
        return { ok: false, error: "차트 종류가 올바르지 않습니다." };
      }

      const firstT = cd.parseCellNumber(tCells[0]);
      const firstV = cd.parseCellNumber(vCells[0]);
      const hasHeader = tCells.length >= 2 && (firstT === null || firstV === null);
      const startIdx = hasHeader ? 1 : 0;
      const tHeader = (hasHeader ? cd.formatCellLabel(tCells[0]) : "") || "타임라인";
      const vHeader = (hasHeader ? cd.formatCellLabel(vCells[0]) : "") || "값";

      const pairs = [];
      let timelineStyle = null;
      let valueStyle = null;
      for (let i = startIdx; i < tCells.length; i += 1) {
        const tn = cd.parseCellNumber(tCells[i]);
        const vn = cd.parseCellNumber(vCells[i]);
        if (tn === null) continue;
        if (!timelineStyle && tCells[i]?.style?.numFmt) timelineStyle = { numFmt: tCells[i].style.numFmt };
        if (!valueStyle && vCells[i]?.style?.numFmt) valueStyle = { numFmt: vCells[i].style.numFmt };
        pairs.push({ t: tn.value, v: vn ? vn.value : null });
      }
      if (pairs.length < 3) {
        return { ok: false, error: "예측을 만들려면 숫자 데이터 쌍이 3개 이상 필요합니다." };
      }
      const validValCount = pairs.filter((p) => p.v !== null).length;
      if (validValCount < 2) {
        return { ok: false, error: "유효한 숫자 값이 2개 이상 필요합니다." };
      }
      pairs.sort((a, b) => a.t - b.t);
      const stepDelta = inferStep(pairs.map((p) => p.t));
      const guard = host.__CONSORSOFFICE_SHEET_PROTECT__;
      if (guard && !guard.guardStructure()) {
        return { ok: false, error: "통합 문서 구조가 보호되어 새 시트를 추가할 수 없습니다." };
      }
      const maxSheets = tabNames()?.MAX_SHEETS || 256;
      if (Object.keys(sheetDataStore).length >= maxSheets) {
        return { ok: false, error: `시트는 ${maxSheets}개까지 만들 수 있습니다.` };
      }

      const cells = {};
      const headerStyle = { bold: true };
      cells.A1 = { value: tHeader, style: { ...headerStyle } };
      cells.B1 = { value: vHeader, style: { ...headerStyle } };
      cells.C1 = { value: `예측(${vHeader})`, style: { ...headerStyle } };
      if (confOn) {
        cells.D1 = { value: `하한 신뢰 경계(${vHeader})`, style: { ...headerStyle } };
        cells.E1 = { value: `상한 신뢰 경계(${vHeader})`, style: { ...headerStyle } };
      }

      const histEndRow = pairs.length + 1;
      for (let i = 0; i < pairs.length; i += 1) {
        const row = i + 2;
        const tEntry = { value: String(pairs[i].t) };
        if (timelineStyle) tEntry.style = cloneStyle(timelineStyle);
        cells["A" + row] = tEntry;
        if (pairs[i].v !== null) {
          const vEntry = { value: String(pairs[i].v) };
          if (valueStyle) vEntry.style = cloneStyle(valueStyle);
          cells["B" + row] = vEntry;
        }
      }
      const linkVal = pairs[pairs.length - 1].v !== null ? String(pairs[pairs.length - 1].v) : "";
      cells["C" + histEndRow] = { value: linkVal, formula: `=B${histEndRow}` };
      if (confOn) {
        cells["D" + histEndRow] = { value: linkVal, formula: `=B${histEndRow}` };
        cells["E" + histEndRow] = { value: linkVal, formula: `=B${histEndRow}` };
      }

      const lastT = pairs[pairs.length - 1].t;
      const valRange = `$B$2:$B$${histEndRow}`;
      const timeRange = `$A$2:$A$${histEndRow}`;
      const confFrac = Math.round(confPct * 100) / 10000;
      const tailArgs = `${seasonArg},${completionArg},${aggArg}`;

      for (let k = 1; k <= steps; k += 1) {
        const row = histEndRow + k;
        const nextT = Math.round((lastT + stepDelta * k) * 1e9) / 1e9;
        const tEntry = { value: String(nextT) };
        if (timelineStyle) tEntry.style = cloneStyle(timelineStyle);
        cells["A" + row] = tEntry;
        const fEntry = { value: "", formula: `=FORECAST.ETS(A${row},${valRange},${timeRange},${tailArgs})` };
        if (valueStyle) fEntry.style = cloneStyle(valueStyle);
        cells["C" + row] = fEntry;
        if (confOn) {
          const loEntry = {
            value: "",
            formula: `=C${row}-FORECAST.ETS.CONFINT(A${row},${valRange},${timeRange},${confFrac},${tailArgs})`,
          };
          const hiEntry = {
            value: "",
            formula: `=C${row}+FORECAST.ETS.CONFINT(A${row},${valRange},${timeRange},${confFrac},${tailArgs})`,
          };
          if (valueStyle) {
            loEntry.style = cloneStyle(valueStyle);
            hiEntry.style = cloneStyle(valueStyle);
          }
          cells["D" + row] = loEntry;
          cells["E" + row] = hiEntry;
        }
      }

      const includeStats = spec.includeStats === true;
      if (includeStats) {
        cells.G1 = { value: "통계", style: { ...headerStyle } };
        cells.H1 = { value: "값", style: { ...headerStyle } };
        for (let s = 1; s <= STAT_LABELS.length; s += 1) {
          const row = s + 1;
          cells["G" + row] = { value: STAT_LABELS[s - 1] };
          cells["H" + row] = { value: "", formula: `=FORECAST.ETS.STAT(${valRange},${timeRange},${s},${tailArgs})` };
        }
      }

      const totalRows = histEndRow + steps;
      const lastColLetter = confOn ? "E" : "C";
      const chartType = spec.chartType === "column" ? "column" : "line";
      let newSheet = "";

      await enqueueWorkspaceHistoryOp(async () => {
        await drainInFlightSheetWork();
        commitIfEditing?.();
        if (Object.keys(sheetDataStore).length >= maxSheets) return;
        const candidateSheet = nextSheetName("예측 시트");
        const chartLeft = grid.colLeft(includeStats ? 10 : 7);
        const chartTop = grid.rowTop(2);
        const chart = chartSvg().createChartModel({
          sheetName: candidateSheet,
          sheetDataStore: { [candidateSheet]: cells },
          existingCharts: [],
          spec: {
            chartType,
            dataRange: `A1:${lastColLetter}${totalRows}`,
            title: `${vHeader} 예측`,
            legend: "bottom",
            switchRowCol: false,
          },
          anchorFromRect: () => ({
            ...grid.anchorAt(chartLeft, chartTop, 480, 280),
            left: chartLeft,
            top: chartTop,
            width: 480,
            height: 280,
            editAs: "twoCell",
          }),
        });
        newSheet = candidateSheet;
        const change = sheetHistory.begin({ addsSheets: true, parts: ["sheetRowCounts", "sheetOrder", "sheetLayout"] });
        sheetDataStore[newSheet] = cells;
        sheetRowCounts[newSheet] = Math.max(24, totalRows + 4);
        layoutApi.setCharts(newSheet, [chart]);
        host.__CONSORSOFFICE_SHEET_TAB_STRIP__?.render({
          document,
          keys: Object.keys(sheetDataStore),
          active: getActiveSheetName(),
        });
        sheetHistory.commit(change);
      });
      if (!newSheet) return { ok: false, error: `시트는 ${maxSheets}개까지 만들 수 있습니다.` };

      await switchSheet?.(newSheet);
      await recalculateActiveSheetFormulas?.({ force: "sheet", updateFocusedDisplay: true });
      host.__CONSORSOFFICE_SHEET_CHART_UI__?.syncLayer?.();
      say(`예측 시트 생성: ${newSheet}`);
      return { ok: true, sheetName: newSheet, rows: totalRows };
    }

    function syncOptionControls() {
      const confEl = $("sheet-forecast-conf-pct");
      if (confEl) confEl.disabled = !kit.checked("sheet-forecast-conf-on");
      const seasonEl = $("sheet-forecast-season-len");
      if (seasonEl) seasonEl.disabled = kit.val("sheet-forecast-season-mode") !== "manual";
    }

    function open() {
      ensureBound();
      const sheet = getActiveSheetName();
      const detected = detectRanges(sheet);
      kit.fillOptions("sheet-forecast-chart-type", CHART_TYPES);
      kit.fillOptions("sheet-forecast-season-mode", SEASON_MODES);
      kit.fillOptions("sheet-forecast-missing", MISSING_MODES);
      kit.fillOptions("sheet-forecast-agg", AGG_MODES);
      kit.setSelect("sheet-forecast-chart-type", "line");
      kit.setVal("sheet-forecast-timeline", detected.timeline);
      kit.setVal("sheet-forecast-values", detected.values);
      kit.setVal("sheet-forecast-steps", "4");
      kit.setChecked("sheet-forecast-conf-on", true);
      kit.setVal("sheet-forecast-conf-pct", "95");
      kit.setSelect("sheet-forecast-season-mode", "auto");
      kit.setVal("sheet-forecast-season-len", "0");
      kit.setSelect("sheet-forecast-missing", "1");
      kit.setSelect("sheet-forecast-agg", "1");
      kit.setChecked("sheet-forecast-stats", false);
      kit.note("sheet-forecast-status", "");
      syncOptionControls();
      if (!kit.openDialog(DIALOG)) return false;
      $("btn-sheet-forecast-ok")?.focus?.();
      return true;
    }

    async function handleOk() {
      if (running) return;
      running = true;
      const okBtn = $("btn-sheet-forecast-ok");
      if (okBtn) okBtn.disabled = true;
      kit.note("sheet-forecast-status", "");
      try {
        const res = await createForecastSheet({
          chartType: kit.val("sheet-forecast-chart-type"),
          timelineRange: kit.val("sheet-forecast-timeline"),
          valuesRange: kit.val("sheet-forecast-values"),
          steps: kit.val("sheet-forecast-steps"),
          confidenceEnabled: kit.checked("sheet-forecast-conf-on"),
          confidencePct: kit.val("sheet-forecast-conf-pct"),
          seasonMode: kit.val("sheet-forecast-season-mode"),
          seasonLength: kit.val("sheet-forecast-season-len"),
          missingMode: kit.val("sheet-forecast-missing"),
          aggregation: kit.val("sheet-forecast-agg"),
          includeStats: kit.checked("sheet-forecast-stats"),
        });
        if (!res.ok) {
          kit.note("sheet-forecast-status", res.error || "예측 시트를 만들지 못했습니다.");
          return;
        }
        kit.closeDialog(DIALOG);
        focusAnchor?.();
      } catch (err) {
        kit.note("sheet-forecast-status", err?.message || "예측 시트를 만들지 못했습니다.");
      } finally {
        running = false;
        if (okBtn) okBtn.disabled = false;
      }
    }

    function ensureBound() {
      if (bound) return;
      bound = true;
      const bindDialog = () => {
        $("sheet-forecast-conf-on")?.addEventListener("change", syncOptionControls);
        $("sheet-forecast-season-mode")?.addEventListener("change", syncOptionControls);
        $("btn-sheet-forecast-ok")?.addEventListener("click", () => void handleOk());
      };
      const lazy = host.__CONSORSOFFICE_DIALOG_LAZY__;
      if (lazy?.onHydrate) lazy.onHydrate(DIALOG, bindDialog, document);
      else bindDialog();
    }

    const actions = {
      "forecast-sheet": () => Promise.resolve(open()),
    };

    const api = { bind: ensureBound, actions, open, createForecastSheet };
    host.__CONSORSOFFICE_SHEET_FORECAST__ = api;
    return api;
  }

  host.__CONSORSOFFICE_CREATE_SHEET_FORECAST_UI__ = createSheetForecastUi;
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
