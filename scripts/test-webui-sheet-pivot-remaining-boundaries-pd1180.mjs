import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createWebUiDom, createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { commandItem, createMemoryStorage, switchModule } from "./test-support/modules.mjs";
import { demoHtml, openDemoWorkbook } from "./test-support/demo-fixtures.mjs";

// PD-1180: 피벗 옵션 잔여 경계 — 사용자 지정 목록 편집·저장·정렬 반영, 새 피벗 필드 목록 정렬,
// 하위 수준 표시 수식 계산값, 데이터 없는 행/열 빈 항목, 기본 레이아웃의 다른 시트·일괄 적용.

const byId = (h, id) => h.document.getElementById(id);
const cell = (d, ref) => d.querySelector(`#pane-sheet td[data-cell="${ref}"]`);
const collator = new Intl.Collator("ko");

const SOURCE = {
  sheets: [
    {
      name: "Sheet1",
      cells: [
        { ref: "A1", raw: "지역" }, { ref: "B1", raw: "품목" }, { ref: "C1", raw: "월" }, { ref: "D1", raw: "수량" }, { ref: "E1", raw: "구분" },
        { ref: "A2", raw: "서울" }, { ref: "B2", raw: "사과" }, { ref: "C2", raw: "8월" }, { ref: "D2", raw: "10" }, { ref: "E2", raw: "온라인" },
        { ref: "A3", raw: "서울" }, { ref: "B3", raw: "배" }, { ref: "C3", raw: "8월" }, { ref: "D3", raw: "20" }, { ref: "E3", raw: "오프라인" },
        { ref: "A4", raw: "부산" }, { ref: "B4", raw: "사과" }, { ref: "C4", raw: "7월" }, { ref: "D4", raw: "30" }, { ref: "E4", raw: "온라인" },
        { ref: "A5", raw: "대전" }, { ref: "B5", raw: "포도" }, { ref: "C5", raw: "7월" }, { ref: "D5", raw: "40" }, { ref: "E5", raw: "오프라인" },
      ],
    },
  ],
};

const FORMULA_SOURCE = {
  sheets: [
    {
      name: "Sheet1",
      cells: [
        { ref: "A1", raw: "지역" }, { ref: "B1", raw: "수량" },
        { ref: "A2", raw: "서울" }, { ref: "B2", raw: "10" },
        { ref: "A3", raw: "부산" }, { ref: "B3", raw: "20" },
        { ref: "D1", raw: "지역" }, { ref: "E1", raw: "합계" },
        { ref: "D2", raw: "서울" }, { ref: "E2", raw: "=B2*2" },
        { ref: "D3", raw: "부산" }, { ref: "E3", raw: "=B3*2" },
      ],
    },
  ],
};

const BLANK_SOURCE = {
  sheets: [
    {
      name: "Sheet1",
      cells: [
        { ref: "A1", raw: "지역" }, { ref: "B1", raw: "월" }, { ref: "C1", raw: "수량" },
        { ref: "A2", raw: "서울" }, { ref: "B2", raw: "7월" }, { ref: "C2", raw: "10" },
        { ref: "A3", raw: "부산" }, { ref: "B3", raw: "7월" }, { ref: "C3", raw: "20" },
        { ref: "A4", raw: "대전" }, { ref: "B4", raw: "8월" }, { ref: "C4", raw: "30" },
        { ref: "A5", raw: "광주" }, { ref: "C5", raw: "40" },
        { ref: "B6", raw: "7월" }, { ref: "C6", raw: "50" },
      ],
    },
  ],
};

const CUSTOM_SOURCE = {
  sheets: [
    {
      name: "Sheet1",
      cells: [
        { ref: "A1", raw: "지역" }, { ref: "B1", raw: "등급" }, { ref: "C1", raw: "수량" },
        { ref: "A2", raw: "서울" }, { ref: "B2", raw: "높음" }, { ref: "C2", raw: "10" },
        { ref: "A3", raw: "부산" }, { ref: "B3", raw: "낮음" }, { ref: "C3", raw: "20" },
        { ref: "A4", raw: "대전" }, { ref: "B4", raw: "보통" }, { ref: "C4", raw: "30" },
        { ref: "A5", raw: "광주" }, { ref: "B5", raw: "높음" }, { ref: "C5", raw: "40" },
        { ref: "A6", raw: "울산" }, { ref: "B6", raw: "낮음" }, { ref: "C6", raw: "50" },
      ],
    },
  ],
};

const MULTI_SHEET_SOURCE = {
  sheets: [
    SOURCE.sheets[0],
    { name: "Sheet2", cells: [{ ref: "A1", raw: "둘째 시트" }] },
    { name: "Sheet3", cells: [{ ref: "A1", raw: "셋째 시트" }] },
  ],
};

function pivotRecord(extra = {}) {
  return {
    name: "피벗 테이블1",
    cacheId: 1,
    sourceSheet: "Sheet1",
    sourceRange: "A1:E5",
    hasHeader: true,
    location: "G1:N20",
    fieldNames: ["지역", "품목", "월", "수량", "구분"],
    rowFields: [0],
    colFields: [],
    filterFields: [],
    valueFields: [{ col: 3, agg: "sum", name: "합계: 수량" }],
    filters: [],
    slicers: [],
    ...extra,
  };
}

async function openSheet(extra = {}) {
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
  const localStorage = extra.localStorage || createMemoryStorage();
  const h = await createWorkspaceHarness({
    transformHtml: demoHtml,
    testIpc: async (command, payload) => offline[command](payload),
    localStorage,
  });
  h.localStorage = localStorage;
  await openDemoWorkbook(h.document);
  switchModule(h.document, "SHEET");
  await flushAsyncTurns(6);
  return h;
}

async function loadFixture(h, model, fileName = "피벗잔여경계.xlsx") {
  const bytes = new TextEncoder().encode("EOFIXTURE:" + JSON.stringify(model));
  const res = await h.host.__CONSORSOFFICE_WORKSPACE_API__.openDocumentFromBytes(fileName, bytes);
  await flushAsyncTurns(12);
  assert.equal(res.ok, true);
}

function seedPivot(h, extra = {}, list = null, sheet = "Sheet1") {
  h.host.__CONSORSOFFICE_SHEET_LAYOUT__.setPivots(sheet, list || [pivotRecord(extra)]);
}

async function renderPivot(h, patch = {}, name = "피벗 테이블1", sheet = "Sheet1") {
  const ok = await h.host.__CONSORSOFFICE_SHEET_PIVOT__.updatePivotOptions(sheet, name, patch, "");
  await flushAsyncTurns(14);
  assert.equal(ok, true, "pivot refresh applied");
}

async function openOptions(h, ref = "G1") {
  const td = cell(h.document, ref);
  assert.ok(td, `missing cell ${ref}`);
  td.focus();
  await flushAsyncTurns(2);
  assert.equal(byId(h, "sheet-pivot-bar").hidden, false);
  h.userClick(h.document.querySelector('#sheet-pivot-bar [data-pivot-act="options"]'));
  await flushAsyncTurns(6);
  const dlg = byId(h, "sheet-pivot-options-dialog");
  assert.equal(dlg.open, true);
  return dlg;
}

function setField(h, id, value) {
  const el = byId(h, id);
  assert.ok(el, `missing #${id}`);
  el.value = value;
  el.dispatchEvent({ type: "input", bubbles: true });
  el.dispatchEvent({ type: "change", bubbles: true });
}

function setChecked(h, id, value) {
  const el = byId(h, id);
  assert.ok(el, `missing #${id}`);
  el.checked = value;
  el.dispatchEvent({ type: "change", bubbles: true });
}

async function okOptions(h) {
  h.userClick(byId(h, "btn-sheet-pivot-options-ok"));
  await flushAsyncTurns(14);
}

async function showTab(h, dlg, tab) {
  h.userClick(dlg.querySelector(`[data-pivot-opt-tab="${tab}"]`));
  await flushAsyncTurns(2);
}

async function switchTab(h, name) {
  const tab = h.document.querySelector(`#sheet-tab-bar .sheet-tab-btn[data-sheet-tab="${name}"]`);
  assert.ok(tab, `missing sheet tab ${name}`);
  h.userClick(tab);
  await flushAsyncTurns(10);
}

async function openSheetOptionsData(h) {
  const item = h.document.querySelector('#menu-bar .md-item[data-kinds~="SHEET"][data-studio-menu-cmd="doc-options"]');
  assert.ok(item);
  h.userClick(item);
  await flushAsyncTurns(6);
  h.userClick(h.document.querySelector('#sheet-options-dialog [data-sheet-opt-tab="data"]'));
  await flushAsyncTurns(4);
  return byId(h, "sheet-options-dialog");
}

async function openLayoutDialog(h) {
  h.userClick(byId(h, "btn-sheet-opt-data-edit-layout"));
  await flushAsyncTurns(4);
  const dlg = byId(h, "sheet-opt-default-layout-dialog");
  assert.equal(dlg.open, true, "default layout dialog opens");
  return dlg;
}

const storedPivot = (h, name = "피벗 테이블1", sheet = "Sheet1") =>
  h.host.__CONSORSOFFICE_SHEET_LAYOUT__.pivotsOf(sheet).find((p) => p.name === name);

const rowLabels = (h, col = "G") =>
  [...h.document.querySelectorAll(`#pane-sheet td[data-cell]`)]
    .filter((td) => td.dataset.cell.startsWith(col) && /^\d+$/.test(td.dataset.cell.slice(col.length)))
    .map((td) => [td.dataset.cell, td.textContent])
    .filter(([, text]) => text);

test("PD-1180 new pivot dialog sorts field lists with fieldListSort and keeps source offsets", async () => {
  const h = await openSheet();
  await loadFixture(h, SOURCE);
  h.userClick(commandItem(h.document, "sheet-mod-pivot"));
  await flushAsyncTurns(6);
  assert.equal(byId(h, "sheet-pivot-dialog").open, true);
  const names = ["지역", "품목", "월", "수량", "구분"];
  const sorted = names
    .map((name, i) => ({ name, i }))
    .sort((a, b) => collator.compare(a.name, b.name) || a.i - b.i);
  const expected = sorted.map(({ name, i }) => [name, String(i)]);
  const optionPairs = (id) => [...byId(h, id).querySelectorAll("option")].map((o) => [o.textContent, o.value]);
  assert.deepEqual(optionPairs("sheet-pivot-row-select"), expected);
  assert.deepEqual(optionPairs("sheet-pivot-col-select"), [["(없음)", ""], ...expected]);
  assert.equal(byId(h, "sheet-pivot-row-select").value, "0", "row select defaults to the first source column while the list is sorted");
  h.userClick(h.document.querySelector("#sheet-pivot-dialog .dialog-footer [data-dialog-close]"));
  await flushAsyncTurns(4);

  seedPivot(h, { options: { fieldListSort: "dataSource" } });
  await renderPivot(h, {});
  cell(h.document, "G1").focus();
  await flushAsyncTurns(2);
  h.userClick(h.document.querySelector('#sheet-pivot-bar [data-pivot-act="source"]'));
  await flushAsyncTurns(6);
  assert.deepEqual(
    optionPairs("sheet-pivot-row-select"),
    names.map((name, i) => [name, String(i)]),
    "edit dialog keeps the stored dataSource field order"
  );
  h.userClick(h.document.querySelector("#sheet-pivot-dialog .dialog-footer [data-dialog-close]"));
  await flushAsyncTurns(4);

  const rangeStart = cell(h.document, "A1");
  rangeStart.dispatchEvent({ type: "mousedown", target: rangeStart, button: 0, bubbles: true });
  rangeStart.dispatchEvent({ type: "mouseup", target: rangeStart, button: 0, bubbles: true });
  const rangeEnd = cell(h.document, "E5");
  rangeEnd.dispatchEvent({ type: "mousedown", target: rangeEnd, button: 0, shiftKey: true, bubbles: true });
  rangeEnd.dispatchEvent({ type: "mouseup", target: rangeEnd, button: 0, shiftKey: true, bubbles: true });
  await flushAsyncTurns(2);
  h.userClick(commandItem(h.document, "sheet-mod-pivot"));
  await flushAsyncTurns(6);
  assert.equal(byId(h, "sheet-pivot-range").value, "A1:E5");
  assert.deepEqual(optionPairs("sheet-pivot-row-select"), expected, "create dialog returns to the sorted default");
});

test("PD-1180 show details copies computed formula values instead of formula strings", async () => {
  const h = await openSheet();
  await loadFixture(h, FORMULA_SOURCE);
  seedPivot(h, {
    sourceRange: "D1:E3",
    fieldNames: ["지역", "합계"],
    rowFields: [0],
    colFields: [],
    valueFields: [{ col: 1, agg: "sum", name: "합계: 합계" }],
    location: "G1:H10",
  });
  await renderPivot(h, {});
  assert.equal(cell(h.document, "G2").textContent, "서울");
  assert.equal(cell(h.document, "H2").textContent, "20");

  const valueTd = cell(h.document, "H2");
  valueTd.dispatchEvent({ type: "dblclick", bubbles: true, target: valueTd });
  await flushAsyncTurns(16);
  const detailTab = h.document.querySelector('#sheet-tab-bar .sheet-tab-btn[data-sheet-tab="상세1"]');
  assert.ok(detailTab, "detail sheet added");
  assert.equal(cell(h.document, "A1").textContent, "지역");
  assert.equal(cell(h.document, "B1").textContent, "합계");
  assert.equal(cell(h.document, "A2").textContent, "서울");
  assert.equal(cell(h.document, "B2").textContent, "20", "formula cell copies its computed value");
  assert.notEqual(cell(h.document, "B2").textContent, "=B2*2");
  assert.equal(cell(h.document, "A3").textContent, "");
});

test("PD-1180 showItemsNoDataRows adds an available blank row item with zero values", async () => {
  const h = await openSheet();
  await loadFixture(h, BLANK_SOURCE);
  seedPivot(h, {
    sourceRange: "A1:C6",
    fieldNames: ["지역", "월", "수량"],
    rowFields: [0],
    colFields: [],
    valueFields: [{ col: 2, agg: "sum", name: "합계: 수량" }],
    filters: [{ col: 0, values: ["서울"], blank: false }],
    location: "G1:H20",
  });
  await renderPivot(h, {});
  assert.deepEqual(
    rowLabels(h).map(([, text]) => text),
    ["지역", "서울", "합계"]
  );

  let dlg = await openOptions(h);
  await showTab(h, dlg, "display");
  setChecked(h, "sheet-pivot-opt-show-items-no-data-rows", true);
  await okOptions(h);
  const labels = rowLabels(h);
  const texts = labels.map(([, text]) => text);
  assert.deepEqual(texts, ["지역", "서울", "부산", "대전", "광주", "(비어 있음)", "합계"]);
  const blankRow = labels.find(([, text]) => text === "(비어 있음)");
  assert.ok(blankRow, "blank item row is rendered");
  const blankValueRef = "H" + blankRow[0].slice(1);
  assert.equal(cell(h.document, blankValueRef).textContent, "0");

  dlg = await openOptions(h);
  await showTab(h, dlg, "display");
  setChecked(h, "sheet-pivot-opt-show-items-no-data-rows", false);
  await okOptions(h);
  assert.deepEqual(
    rowLabels(h).map(([, text]) => text),
    ["지역", "서울", "합계"]
  );
});

test("PD-1180 showItemsNoDataColumns adds an available blank column item with zero values", async () => {
  const h = await openSheet();
  await loadFixture(h, BLANK_SOURCE);
  seedPivot(h, {
    sourceRange: "A1:C6",
    fieldNames: ["지역", "월", "수량"],
    rowFields: [0],
    colFields: [1],
    valueFields: [{ col: 2, agg: "sum", name: "합계: 수량" }],
    filters: [{ col: 1, values: ["7월"], blank: false }],
    location: "G1:N20",
  });
  await renderPivot(h, {});
  assert.equal(cell(h.document, "H1").textContent, "7월");
  assert.equal(cell(h.document, "I1").textContent, "합계");

  let dlg = await openOptions(h);
  await showTab(h, dlg, "display");
  setChecked(h, "sheet-pivot-opt-show-items-no-data-columns", true);
  await okOptions(h);
  assert.equal(cell(h.document, "H1").textContent, "7월");
  assert.equal(cell(h.document, "I1").textContent, "8월");
  assert.equal(cell(h.document, "J1").textContent, "(비어 있음)");
  assert.equal(cell(h.document, "K1").textContent, "합계");
  assert.equal(cell(h.document, "I2").textContent, "0");
  assert.equal(cell(h.document, "J2").textContent, "0");

  dlg = await openOptions(h);
  await showTab(h, dlg, "display");
  setChecked(h, "sheet-pivot-opt-show-items-no-data-columns", false);
  await okOptions(h);
  assert.equal(cell(h.document, "H1").textContent, "7월");
  assert.equal(cell(h.document, "I1").textContent, "합계");
  assert.equal(cell(h.document, "J1").textContent, "");
});

test("PD-1180 normalizePivotResult keeps availableFieldBlanks for engine-shaped results", async () => {
  const h = await openSheet();
  const model = h.host.__CONSORSOFFICE_SHEET_PIVOT_MODEL__;
  assert.equal(typeof model.normalizePivotResult, "function");
  const result = {
    rowKeys: ["서울"],
    rowTuples: [["서울"]],
    columnKeys: ["Total"],
    columnTuples: [[]],
    values: [{ matrix: [[10]], rowTotals: [10], columnTotals: [10], grandTotal: 10 }],
    availableFieldItems: { 0: ["서울", "부산"], 1: ["7월"] },
    availableFieldBlanks: { 0: true, 1: false },
    fieldBlanks: { 0: true },
  };
  const norm = model.normalizePivotResult(result, {
    rowFields: [0],
    colFields: [],
    valueFields: [{ col: 1, agg: "sum", name: "합계: 수량" }],
  });
  assert.deepEqual(norm.availableFieldBlanks, { 0: true });
  const built = model.buildPivotSheetCells(result, {
    rowFields: [0],
    colFields: [],
    fieldNames: ["지역", "수량"],
    valueFields: [{ col: 1, agg: "sum", name: "합계: 수량" }],
    options: { showItemsNoDataRows: true },
  });
  const texts = Object.values(built.cells).map((c) => c.value);
  assert.ok(texts.includes("(비어 있음)"), texts.join(" | "));
  assert.ok(texts.includes("부산"), texts.join(" | "));
  assert.ok(built.rowTuples.some((tuple) => tuple[0] === "(Blank)"), "the blank item key stays (Blank) in the model");
});

test("PD-1180 default layout dialog applies to pivots on other sheets and to all pivots", async () => {
  const h = await openSheet();
  await loadFixture(h, MULTI_SHEET_SOURCE);
  seedPivot(h, {}, [pivotRecord({ location: "G1:N20" })], "Sheet1");
  seedPivot(h, {}, [pivotRecord({ name: "피벗 테이블2", location: "G1:N20" })], "Sheet2");
  await renderPivot(h, {}, "피벗 테이블1", "Sheet1");
  await renderPivot(h, {}, "피벗 테이블2", "Sheet2");
  assert.equal(cell(h.document, "G5").textContent, "합계");

  const optionsDlg = await openSheetOptionsData(h);
  const dlg = await openLayoutDialog(h);
  const target = byId(h, "sheet-opt-layout-apply-target");
  assert.deepEqual(
    [...target.querySelectorAll("option")].map((o) => o.textContent),
    ["피벗 테이블1 (Sheet1)", "피벗 테이블2 (Sheet2)", "모든 피벗 테이블"]
  );
  assert.equal(target.value, JSON.stringify(["Sheet1", "피벗 테이블1"]), "default target is the first pivot");

  setField(h, "sheet-opt-layout-apply-target", JSON.stringify(["Sheet2", "피벗 테이블2"]));
  setField(h, "sheet-opt-layout-grand-totals", "off");
  setField(h, "sheet-opt-layout-report-layout", "tabular");
  h.userClick(byId(h, "btn-sheet-opt-layout-apply"));
  await flushAsyncTurns(16);
  assert.equal(byId(h, "sheet-opt-layout-status").textContent, "피벗 테이블 '피벗 테이블2'에 레이아웃을 적용했습니다.");
  assert.deepEqual(storedPivot(h, "피벗 테이블2", "Sheet2").layout, {
    subtotals: "top",
    includeFiltered: false,
    grandTotals: "off",
    reportLayout: "tabular",
    repeatLabels: false,
    blankRows: false,
  });
  assert.equal(storedPivot(h, "피벗 테이블1", "Sheet1").layout, undefined, "other sheet pivot stays untouched");
  assert.equal(cell(h.document, "G5").textContent, "합계");

  setField(h, "sheet-opt-layout-apply-target", "*");
  setField(h, "sheet-opt-layout-grand-totals", "rowsAndColumns");
  setField(h, "sheet-opt-layout-report-layout", "outline");
  setChecked(h, "sheet-opt-layout-blank-rows", true);
  h.userClick(byId(h, "btn-sheet-opt-layout-apply"));
  await flushAsyncTurns(16);
  assert.equal(byId(h, "sheet-opt-layout-status").textContent, "모든 피벗 테이블에 레이아웃을 적용했습니다.");
  const allLayout = {
    subtotals: "top",
    includeFiltered: false,
    grandTotals: "rowsAndColumns",
    reportLayout: "outline",
    repeatLabels: false,
    blankRows: true,
  };
  assert.deepEqual(storedPivot(h, "피벗 테이블1", "Sheet1").layout, allLayout);
  assert.deepEqual(storedPivot(h, "피벗 테이블2", "Sheet2").layout, allLayout);

  h.userClick(dlg.querySelector(".dialog-footer [data-dialog-close]"));
  await flushAsyncTurns(3);
  h.userClick(optionsDlg.querySelector(".dialog-footer [data-dialog-close]"));
  await flushAsyncTurns(4);
  h.sandbox.dispatchWindowKeydown({ key: "z", ctrlKey: true });
  await flushAsyncTurns(18);
  assert.equal(storedPivot(h, "피벗 테이블1", "Sheet1").layout, undefined, "one undo restores the first pivot");
  assert.deepEqual(storedPivot(h, "피벗 테이블2", "Sheet2").layout, {
    subtotals: "top",
    includeFiltered: false,
    grandTotals: "off",
    reportLayout: "tabular",
    repeatLabels: false,
    blankRows: false,
  });
});

test("PD-1180 default layout dialog lists other-sheet pivots when the active sheet has none", async () => {
  const h = await openSheet();
  await loadFixture(h, MULTI_SHEET_SOURCE);
  seedPivot(h, {}, [pivotRecord({ name: "피벗 테이블2", location: "G1:N20" })], "Sheet2");
  await renderPivot(h, {}, "피벗 테이블2", "Sheet2");
  await switchTab(h, "Sheet3");
  const optionsDlg = await openSheetOptionsData(h);
  const dlg = await openLayoutDialog(h);
  const target = byId(h, "sheet-opt-layout-apply-target");
  assert.deepEqual(
    [...target.querySelectorAll("option")].map((o) => o.textContent),
    ["피벗 테이블2 (Sheet2)", "모든 피벗 테이블"]
  );
  assert.equal(target.value, JSON.stringify(["Sheet2", "피벗 테이블2"]));
  setField(h, "sheet-opt-layout-report-layout", "tabular");
  h.userClick(byId(h, "btn-sheet-opt-layout-apply"));
  await flushAsyncTurns(16);
  assert.equal(storedPivot(h, "피벗 테이블2", "Sheet2").layout.reportLayout, "tabular");
  h.userClick(dlg.querySelector(".dialog-footer [data-dialog-close]"));
  await flushAsyncTurns(3);
  h.userClick(optionsDlg.querySelector(".dialog-footer [data-dialog-close]"));
});

test("PD-1180 custom lists dialog adds, edits, deletes and persists lists used by useCustomLists sorting", async () => {
  const h = await openSheet();
  await loadFixture(h, CUSTOM_SOURCE);
  seedPivot(h, {
    sourceRange: "A1:C6",
    fieldNames: ["지역", "등급", "수량"],
    rowFields: [1],
    colFields: [],
    valueFields: [{ col: 2, agg: "sum", name: "합계: 수량" }],
    location: "G1:H20",
  });
  await renderPivot(h, {});
  assert.deepEqual(
    rowLabels(h).map(([, text]) => text),
    ["등급", "높음", "낮음", "보통", "합계"],
    "source encounter order before a matching custom list exists"
  );

  const pivotOptionsDlg = await openOptions(h);
  await showTab(h, pivotOptionsDlg, "totals");
  const openBtn = byId(h, "btn-sheet-pivot-opt-custom-lists");
  assert.equal(openBtn.textContent, "목록 편집…");
  h.userClick(openBtn);
  await flushAsyncTurns(6);
  const customDlg = byId(h, "sheet-custom-lists-dialog");
  assert.equal(customDlg.open, true, "custom lists dialog opens above pivot options");
  const rows = () => [...h.document.querySelectorAll("#sheet-custom-lists-list .sheet-custom-row")];
  assert.equal(rows().length, 6, "six built-in lists are shown first");
  assert.match(rows()[0].textContent, /일요일, 월요일/);
  const editor = () => byId(h, "sheet-custom-lists-items");
  assert.equal(editor().readOnly, true, "built-in list items are read-only");
  assert.equal(byId(h, "btn-sheet-custom-lists-delete").disabled, true, "built-in lists cannot be deleted");
  assert.equal(editor().value.split("\n").length, 7);

  // 추가 → type items → 편집 → 추가/삭제
  h.userClick(byId(h, "btn-sheet-custom-lists-add"));
  await flushAsyncTurns(2);
  assert.equal(rows().length, 7);
  assert.equal(rows()[6].textContent, "새 목록");
  assert.equal(editor().readOnly, false);
  assert.equal(byId(h, "btn-sheet-custom-lists-delete").disabled, false);
  editor().value = "높음\n낮음\n보통";
  editor().dispatchEvent({ type: "input", bubbles: true });
  await flushAsyncTurns(2);
  assert.equal(rows()[6].textContent, "높음, 낮음, 보통");

  h.userClick(byId(h, "btn-sheet-custom-lists-add"));
  await flushAsyncTurns(2);
  assert.equal(rows().length, 8);
  editor().value = "작음\n큼";
  editor().dispatchEvent({ type: "input", bubbles: true });
  await flushAsyncTurns(2);
  assert.equal(rows()[7].textContent, "작음, 큼");
  h.userClick(byId(h, "btn-sheet-custom-lists-delete"));
  await flushAsyncTurns(2);
  assert.equal(rows().length, 7, "the second custom list is deleted");
  assert.equal(editor().value, "높음\n낮음\n보통", "delete selects the previous custom list");

  editor().value = "낮음\n보통\n높음";
  editor().dispatchEvent({ type: "input", bubbles: true });
  await flushAsyncTurns(2);
  assert.equal(rows()[6].textContent, "낮음, 보통, 높음", "editing updates the list label");
  assert.deepEqual(h.host.__CONSORSOFFICE_OFFICE_OPTIONS__.sheetCustomLists(), [], "nothing is saved before 확인");
  assert.deepEqual(h.host.__CONSORSOFFICE_OFFICE_OPTIONS__.sheetWorkbookCustomLists(), [], "nothing is saved before 확인");

  h.userClick(byId(h, "btn-sheet-custom-lists-ok"));
  await flushAsyncTurns(6);
  assert.equal(customDlg.open, false);
  assert.equal(pivotOptionsDlg.open, true, "pivot options dialog stays open");
  assert.deepEqual(
    h.host.__CONSORSOFFICE_OFFICE_OPTIONS__.sheetCustomLists(),
    [],
    "PD-1182: the pivot path updates only the current workbook list"
  );
  assert.deepEqual(h.host.__CONSORSOFFICE_OFFICE_OPTIONS__.sheetWorkbookCustomLists(), [["낮음", "보통", "높음"]]);
  const stored = JSON.parse(h.localStorage.getItem("consorsoffice.sheet-options") || "{}");
  assert.deepEqual(stored.customLists || [], [], "global settings storage is not written from the pivot path");

  await okOptions(h);
  assert.deepEqual(
    rowLabels(h).map(([, text]) => text),
    ["등급", "낮음", "보통", "높음", "합계"]
  );
  assert.equal(cell(h.document, "H2").textContent, "70");
  assert.equal(cell(h.document, "H3").textContent, "30");
  assert.equal(cell(h.document, "H4").textContent, "50");

  // 다시 열어 저장된 목록 복원, 삭제 후 정렬 해제
  const dlg2 = await openOptions(h);
  await showTab(h, dlg2, "totals");
  h.userClick(byId(h, "btn-sheet-pivot-opt-custom-lists"));
  await flushAsyncTurns(6);
  assert.equal(rows().length, 7, "saved custom list is restored on reopen");
  assert.equal(rows()[6].textContent, "낮음, 보통, 높음");
  h.userClick(rows()[6]);
  await flushAsyncTurns(2);
  assert.equal(editor().readOnly, false);
  assert.equal(editor().value, "낮음\n보통\n높음");
  h.userClick(byId(h, "btn-sheet-custom-lists-delete"));
  await flushAsyncTurns(2);
  assert.equal(rows().length, 6);
  h.userClick(byId(h, "btn-sheet-custom-lists-ok"));
  await flushAsyncTurns(6);
  assert.deepEqual(h.host.__CONSORSOFFICE_OFFICE_OPTIONS__.sheetCustomLists(), []);
  assert.deepEqual(h.host.__CONSORSOFFICE_OFFICE_OPTIONS__.sheetWorkbookCustomLists(), []);
  await okOptions(h);
  assert.deepEqual(
    rowLabels(h).map(([, text]) => text),
    ["등급", "높음", "낮음", "보통", "합계"],
    "deleting the list returns to data source order"
  );
});

test("PD-1180 custom lists dialog validates item length and cancels without saving", async () => {
  const h = await openSheet();
  await loadFixture(h, SOURCE);
  seedPivot(h, {});
  await renderPivot(h, {});
  const dlg = await openOptions(h);
  await showTab(h, dlg, "totals");
  h.userClick(byId(h, "btn-sheet-pivot-opt-custom-lists"));
  await flushAsyncTurns(6);
  const customDlg = byId(h, "sheet-custom-lists-dialog");
  h.userClick(byId(h, "btn-sheet-custom-lists-add"));
  await flushAsyncTurns(2);
  const editor = byId(h, "sheet-custom-lists-items");
  editor.value = "가".repeat(256);
  editor.dispatchEvent({ type: "input", bubbles: true });
  await flushAsyncTurns(2);
  h.userClick(byId(h, "btn-sheet-custom-lists-ok"));
  await flushAsyncTurns(4);
  assert.equal(customDlg.open, true, "over-long item keeps the dialog open");
  assert.equal(byId(h, "sheet-custom-lists-status").textContent, "목록 항목은 255자까지 입력할 수 있습니다.");
  assert.deepEqual(h.host.__CONSORSOFFICE_OFFICE_OPTIONS__.sheetCustomLists(), []);
  h.userClick(customDlg.querySelector(".dialog-footer [data-dialog-close]"));
  await flushAsyncTurns(4);
  assert.equal(customDlg.open, false);
  h.userClick(dlg.querySelector(".dialog-footer [data-dialog-close]"));
});

test("PD-1180 custom lists restore from storage, filter invalid stored entries, and drive pivot sorting", async () => {
  const storage = createMemoryStorage({
    "consorsoffice.sheet-options": JSON.stringify({
      customLists: [["낮음", "보통", "높음"], ["낮음", "보통", "높음"], ["가", "가", "나"], [], "bad", ["가".repeat(256)], ["다"]],
    }),
  });
  const h = await openSheet({ localStorage: storage });
  assert.deepEqual(h.host.__CONSORSOFFICE_OFFICE_OPTIONS__.sheetCustomLists(), [
    ["낮음", "보통", "높음"],
    ["가", "나"],
    ["다"],
  ]);
  await loadFixture(h, CUSTOM_SOURCE);
  seedPivot(h, {
    sourceRange: "A1:C6",
    fieldNames: ["지역", "등급", "수량"],
    rowFields: [1],
    colFields: [],
    valueFields: [{ col: 2, agg: "sum", name: "합계: 수량" }],
    location: "G1:H20",
  });
  await renderPivot(h, {});
  assert.deepEqual(
    rowLabels(h).map(([, text]) => text),
    ["등급", "낮음", "보통", "높음", "합계"],
    "restored custom list orders the pivot rows"
  );
});
