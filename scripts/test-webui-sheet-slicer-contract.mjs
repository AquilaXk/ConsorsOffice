import assert from "node:assert/strict";
import test from "node:test";
import { createWebUiDom, createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { switchModule, commandItem } from "./test-support/modules.mjs";
import { demoHtml, openDemoWorkbook } from "./test-support/demo-fixtures.mjs";

// SHEET slicer/timeline contract (PD-917): Fail-Closed validation of pivot slicer/filter JSON,
// table slicer state isolation across sheet/module switches, and forecast timeline input bounds.

const cell = (d, ref) => d.querySelector(`#pane-sheet td[data-cell="${ref}"]`);
const $ = (h, id) => h.document.getElementById(id);

function filterEngine(body) {
  const { op, filter, data, col } = body;
  const [, b] = filter.range.split(":");
  const rows = Number(/\d+$/.exec(b)[0]) - Number(/\d+$/.exec(filter.range.split(":")[0])[0]);
  const cols = new Map((data || []).map((d) => [d.col, d.values]));
  const matches = (cond, val) => {
    if (cond.values || cond.blank) {
      if (val === "") return Boolean(cond.blank);
      return (cond.values || []).includes(val);
    }
    return true;
  };
  const hidden = [];
  for (let i = 0; i < rows; i += 1) {
    const r = Number(/\d+$/.exec(filter.range.split(":")[0])[0]) + 1 + i;
    const hide = (filter.columns || []).some((cond) => !matches(cond, (cols.get(cond.col) || [])[i] ?? ""));
    if (hide) {
      const last = hidden[hidden.length - 1];
      if (last && last[1] === r - 1) last[1] = r;
      else hidden.push([r, r]);
    }
  }
  if (op === "apply") {
    const count = hidden.reduce((n, [s, e]) => n + (e - s + 1), 0);
    return { hidden, count };
  }
  const vals = cols.get(col) || [];
  const counts = new Map();
  let blank = 0;
  for (const v of vals) {
    if (v === "") blank += 1;
    else counts.set(v, (counts.get(v) || 0) + 1);
  }
  return { items: [...counts.entries()], blank, more: false };
}

async function openSheet() {
  const { sandbox } = await createWebUiDom();
  const cat = sandbox.__CONSORSOFFICE_RIBBON_CATALOG__;
  const offline = sandbox.__CONSORSOFFICE_CREATE_OFFLINE_RPC__({
    getActiveModule: () => "SHEET",
    ribbonCategoryTools: cat.RIBBON_CATEGORY_TOOLS,
    ribbonStyleLabels: cat.RIBBON_STYLE_LABELS,
    contextualToolBadges: cat.CONTEXTUAL_TOOL_BADGES,
    moduleSpecs: cat.MODULE_SPECS,
    localRibbonState: cat.createDefaultRibbonState(),
  });
  const testIpc = async (command, payload) => {
    const body = typeof payload === "string" && payload.trimStart().startsWith("{") ? JSON.parse(payload) : null;
    if (command === "evaluate_sheet" && body?.sessionAction === "filter") return filterEngine(body);
    return offline[command](payload);
  };
  const h = await createWorkspaceHarness({ transformHtml: demoHtml, testIpc });
  await openDemoWorkbook(h.document);
  switchModule(h.document, "SHEET");
  await flushAsyncTurns(6);
  return h;
}

async function loadFixture(h, model, fileName = "슬라이서계약.xlsx") {
  const bytes = new TextEncoder().encode("EOFIXTURE:" + JSON.stringify(model));
  const res = await h.host.__CONSORSOFFICE_WORKSPACE_API__.openDocumentFromBytes(fileName, bytes);
  await flushAsyncTurns(12);
  assert.equal(res.ok, true);
}

const basePivot = (over = {}) => ({
  name: "피벗 테이블1",
  cacheId: 1,
  sourceSheet: "Sheet1",
  sourceRange: "A1:C5",
  sourceTable: null,
  hasHeader: true,
  location: "E1:G4",
  fieldNames: ["지역", "품목", "매출"],
  rowFields: [0],
  colFields: [],
  filterFields: [],
  valueFields: [{ col: 2, agg: "sum", name: "합계: 매출" }],
  filters: [],
  slicers: [],
  ...over,
});

const baseSlicer = (over = {}) => ({
  col: 0,
  caption: "지역",
  left: 24,
  top: 24,
  width: 184,
  height: 210,
  multiSelect: false,
  ...over,
});

test("pivot JSON validation fails closed on bad types, non-finite values, range, control chars and duplicates", async () => {
  const h = await openSheet();
  const model = h.host.__CONSORSOFFICE_SHEET_PIVOT_MODEL__;

  const ok = model.pivotsFromJson([basePivot({ slicers: [baseSlicer({ width: 80, height: 2000, multiSelect: true })] })]);
  assert.equal(ok.length, 1);
  assert.deepEqual(ok[0].slicers[0], baseSlicer({ width: 80, height: 2000, multiSelect: true }));

  const rejects = (pivot, pattern) => {
    assert.throws(() => model.pivotsFromJson([pivot]), pattern, JSON.stringify(pivot));
  };
  rejects(basePivot({ sourceSheet: 7 }), /원본 시트/);
  assert.throws(
    () => model.pivotsFromJson([basePivot(), basePivot({ name: "피벗 테이블1", location: "E8:G9" })]),
    /이름이 중복/,
  );
  rejects(basePivot({ sourceRange: 7 }), /원본 범위/);
  rejects(basePivot({ location: "E1:\u0001" }), /배치 범위/);
  rejects(basePivot({ sourceTable: 3 }), /원본 표/);
  rejects(basePivot({ sourceTable: "" }), /원본 표/);
  rejects(basePivot({ hasHeader: "yes" }), /hasHeader|참\/거짓/);
  rejects(basePivot({ cacheId: Infinity }), /cacheId/);
  rejects(basePivot({ cacheId: "1" }), /cacheId/);
  rejects(basePivot({ name: 3 }), /이름/);
  rejects(basePivot({ name: "\u0001bad" }), /제어 문자/);
  rejects(basePivot({ fieldNames: [1] }), /필드 이름/);
  rejects(basePivot({ fieldNames: ["a\u0001b"] }), /제어 문자/);
  rejects(basePivot({ rowFields: ["0"] }), /열 번호/);
  rejects(basePivot({ rowFields: [3] }), /원본 범위를 벗어/);
  rejects(basePivot({ valueFields: [{ col: 9, agg: "sum" }] }), /원본 범위를 벗어/);
  rejects(basePivot({ filters: [{ col: 0, values: [1], blank: false }] }), /문자열/);
  rejects(basePivot({ filters: [{ col: 0, values: ["\u0001"], blank: false }] }), /제어 문자/);
  rejects(basePivot({ filters: [{ col: 0, values: ["서울"], blank: "yes" }] }), /참\/거짓/);
  rejects(basePivot({ filters: "bad" }), /배열/);

  rejects(basePivot({ slicers: [baseSlicer({ col: 3 })] }), /원본 범위를 벗어/);
  rejects(basePivot({ slicers: [baseSlicer({ col: 0 }), baseSlicer({ col: 0 })] }), /중복/);
  rejects(basePivot({ slicers: [baseSlicer({ left: NaN })] }), /left/);
  rejects(basePivot({ slicers: [baseSlicer({ top: Infinity })] }), /top/);
  rejects(basePivot({ slicers: [baseSlicer({ left: "10" })] }), /left/);
  rejects(basePivot({ slicers: [baseSlicer({ left: -1 })] }), /left/);
  rejects(basePivot({ slicers: [baseSlicer({ width: 79 })] }), /width/);
  rejects(basePivot({ slicers: [baseSlicer({ width: 2001 })] }), /width/);
  rejects(basePivot({ slicers: [baseSlicer({ height: 10 })] }), /height/);
  rejects(basePivot({ slicers: [baseSlicer({ multiSelect: "yes" })] }), /참\/거짓/);
  rejects(basePivot({ slicers: [baseSlicer({ caption: "" })] }), /캡션/);
  rejects(basePivot({ slicers: [baseSlicer({ caption: 3 })] }), /문자열/);
  rejects(basePivot({ slicers: [baseSlicer({ caption: "지역\u0001" })] }), /제어 문자/);
  rejects(basePivot({ slicers: [baseSlicer({ left: undefined })] }), /left/);
});

test("slicer cards drop corrupt table specs and clear state on sheet and module switches", async () => {
  const h = await openSheet();
  await loadFixture(h, {
    sheets: [
      {
        name: "Sheet1",
        cells: [
          { ref: "A1", raw: "지역" }, { ref: "B1", raw: "매출" },
          { ref: "A2", raw: "서울" }, { ref: "B2", raw: "100" },
          { ref: "A3", raw: "부산" }, { ref: "B3", raw: "200" },
        ],
        tables: [
          {
            name: "표1",
            range: "A1:B3",
            header: true,
            totals: false,
            columns: ["지역", "매출"],
            firstColumn: false,
            lastColumn: false,
            rowStripes: true,
            columnStripes: false,
            filter: [],
            slicers: [
              baseSlicer({ col: 0, caption: "지역" }),
              baseSlicer({ col: 0, caption: "중복" }),
              baseSlicer({ col: 1, caption: "제어\u0001문자" }),
              baseSlicer({ col: 1, caption: "좁음", width: 10 }),
              baseSlicer({ col: 1, caption: "매출", multiSelect: true }),
            ],
          },
        ],
      },
      {
        name: "Sheet2",
        cells: [
          { ref: "A1", raw: "지역" }, { ref: "B1", raw: "매출" },
          { ref: "A2", raw: "대전" }, { ref: "B2", raw: "300" },
        ],
        tables: [
          {
            name: "표1",
            range: "A1:B2",
            header: true,
            totals: false,
            columns: ["지역", "매출"],
            firstColumn: false,
            lastColumn: false,
            rowStripes: true,
            columnStripes: false,
            filter: [],
          },
        ],
      },
    ],
  });

  const layer = $(h, "sheet-slicer-layer");
  assert.equal(layer.hidden, false);
  assert.equal(layer.querySelectorAll(".sheet-slicer-card").length, 2, "duplicate and corrupt table slicers are not rendered");
  assert.deepEqual(
    [...layer.querySelectorAll(".sheet-slicer-card")].map((card) => card.dataset.slicerCol),
    ["0", "1"],
  );

  // Open the dialog on Sheet1, then switch to another module: the layer and dialog state are cleared.
  cell(h.document, "A2").focus();
  await flushAsyncTurns(2);
  h.userClick(h.document.querySelector('#sheet-table-bar [data-table-act="slicer"]'));
  await flushAsyncTurns(4);
  assert.equal($(h, "sheet-slicer-dialog").open, true);
  const firstBox = h.document.querySelector('#sheet-slicer-columns input[data-slicer-col="0"]');
  firstBox.checked = true;

  switchModule(h.document, "DOC");
  await flushAsyncTurns(8);
  assert.equal(layer.hidden, true);
  assert.equal(layer.children.length, 0, "slicer cards do not remain in a hidden layer after module switch");
  assert.equal($(h, "sheet-slicer-dialog").open, false);
  assert.equal(h.document.querySelectorAll("#sheet-slicer-columns input").length, 0);

  switchModule(h.document, "SHEET");
  await flushAsyncTurns(8);
  assert.equal(layer.hidden, false);
  assert.equal(layer.querySelectorAll(".sheet-slicer-card").length, 2);

  // Open the dialog on Sheet1, select a column, then switch sheets before confirming.
  cell(h.document, "A2").focus();
  await flushAsyncTurns(2);
  h.userClick(h.document.querySelector('#sheet-table-bar [data-table-act="slicer"]'));
  await flushAsyncTurns(4);
  assert.equal($(h, "sheet-slicer-dialog").open, true);
  h.document.querySelector('#sheet-slicer-columns input[data-slicer-col="0"]').checked = true;
  const tab2 = h.document.querySelector('#sheet-tab-bar .sheet-tab-btn[data-sheet-tab="Sheet2"]');
  assert.ok(tab2);
  h.userClick(tab2);
  await flushAsyncTurns(12);
  assert.equal($(h, "sheet-slicer-dialog").open, false);
  assert.equal($(h, "sheet-slicer-layer").hidden, true, "Sheet2 has no slicers");
  h.userClick($(h, "btn-sheet-slicer-ok"));
  await flushAsyncTurns(6);
  assert.equal(h.host.__CONSORSOFFICE_SHEET_LAYOUT__.tablesOf("Sheet1")[0].slicers.length, 2);
  assert.equal(h.host.__CONSORSOFFICE_SHEET_LAYOUT__.tablesOf("Sheet2")[0].slicers, undefined);
});

test("forecast timeline creation rejects wrong types, non-finite values, out-of-range options and control chars", async () => {
  const h = await openSheet();
  const forecast = h.host.__CONSORSOFFICE_SHEET_FORECAST__;
  const setCell = (ref, value) => {
    cell(h.document, ref).textContent = value;
  };
  setCell("A1", "월");
  setCell("B1", "매출");
  for (let i = 1; i <= 5; i += 1) {
    setCell("A" + (i + 1), String(i));
    setCell("B" + (i + 1), String(i * 100));
  }
  await flushAsyncTurns(8);

  const good = {
    chartType: "line",
    timelineRange: "A1:A6",
    valuesRange: "B1:B6",
    steps: 2,
    confidenceEnabled: false,
    seasonMode: "auto",
    missingMode: "1",
    aggregation: "1",
    includeStats: false,
  };
  const rejects = async (over, pattern) => {
    const res = await forecast.createForecastSheet({ ...good, ...over });
    assert.equal(res.ok, false, JSON.stringify(over));
    if (pattern) assert.match(res.error || "", pattern, JSON.stringify(over));
  };

  assert.equal((await forecast.createForecastSheet(null)).ok, false);
  assert.equal((await forecast.createForecastSheet([])).ok, false);
  await rejects({ timelineRange: 7 }, /범위/);
  await rejects({ valuesRange: null }, /범위/);
  await rejects({ timelineRange: "A1:A6\u0001" }, /범위/);
  await rejects({ steps: true }, /예측 기간/);
  await rejects({ steps: "2.5" }, /예측 기간/);
  await rejects({ steps: "2e0" }, /예측 기간/);
  await rejects({ steps: NaN }, /예측 기간/);
  await rejects({ steps: Infinity }, /예측 기간/);
  await rejects({ steps: 0 }, /예측 기간/);
  await rejects({ steps: 513 }, /예측 기간/);
  await rejects({ confidenceEnabled: "yes" }, /신뢰 구간/);
  await rejects({ confidenceEnabled: true, confidencePct: true }, /신뢰 수준/);
  await rejects({ confidenceEnabled: true, confidencePct: "NaN" }, /신뢰 수준/);
  await rejects({ confidenceEnabled: true, confidencePct: Infinity }, /신뢰 수준/);
  await rejects({ confidenceEnabled: true, confidencePct: 100 }, /신뢰 수준/);
  await rejects({ seasonMode: "weird" }, /계절성/);
  await rejects({ seasonMode: "manual", seasonLength: true }, /계절성 주기/);
  await rejects({ seasonMode: "manual", seasonLength: "1.5" }, /계절성 주기/);
  await rejects({ seasonMode: "manual", seasonLength: -1 }, /계절성 주기/);
  await rejects({ seasonMode: "manual", seasonLength: 65 }, /계절성 주기/);
  await rejects({ missingMode: 0 }, /누락된 점/);
  await rejects({ missingMode: "2" }, /누락된 점/);
  await rejects({ aggregation: true }, /중복 집계/);
  await rejects({ aggregation: 0 }, /중복 집계/);
  await rejects({ aggregation: 8 }, /중복 집계/);
  await rejects({ aggregation: 1.5 }, /중복 집계/);
  await rejects({ aggregation: "Infinity" }, /중복 집계/);
  await rejects({ chartType: "pie" }, /차트 종류/);
  await rejects({ chartType: 3 }, /차트 종류/);
  await rejects({ includeStats: "yes" }, /예측 통계/);

  const tabsBefore = [...h.document.querySelectorAll("#sheet-tab-bar .sheet-tab-btn[data-sheet-tab]")].map((b) => b.dataset.sheetTab);
  assert.equal(tabsBefore.includes("예측 시트"), false, "rejected inputs create no forecast sheet");

  const created = await forecast.createForecastSheet({
    ...good,
    chartType: "column",
    steps: "2",
    confidenceEnabled: true,
    confidencePct: "90",
    seasonMode: "manual",
    seasonLength: "0",
    missingMode: "0",
    aggregation: "3",
    includeStats: true,
  });
  await flushAsyncTurns(24);
  assert.equal(created.ok, true);
  assert.equal(created.sheetName, "예측 시트");
  assert.match(cell(h.document, "C7").dataset.formula || "", /^=FORECAST\.ETS\(/);
});
