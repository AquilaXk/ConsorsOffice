import assert from "node:assert/strict";
import test from "node:test";
import { createWebUiDom, createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { createMemoryStorage, switchModule } from "./test-support/modules.mjs";
import { demoHtml, openDemoWorkbook } from "./test-support/demo-fixtures.mjs";

// PD-1181: workbook-level custom sort lists (open·dialog·save·restore, precedence over global and
// built-in lists), partial custom-list sorting, and the Korean blank item display label separated
// from the internal `(Blank)` key.

const byId = (h, id) => h.document.getElementById(id);
const cell = (d, ref) => d.querySelector(`#pane-sheet td[data-cell="${ref}"]`);

const GRADE_SOURCE = {
  sheets: [
    {
      name: "Sheet1",
      cells: [
        { ref: "A1", raw: "등급" }, { ref: "B1", raw: "수량" },
        { ref: "A2", raw: "높음" }, { ref: "B2", raw: "10" },
        { ref: "A3", raw: "특별" }, { ref: "B3", raw: "20" },
        { ref: "A4", raw: "낮음" }, { ref: "B4", raw: "30" },
        { ref: "A5", raw: "보통" }, { ref: "B5", raw: "40" },
        { ref: "A6", raw: "기타" }, { ref: "B6", raw: "50" },
        { ref: "D1", raw: "요일" }, { ref: "E1", raw: "수량" },
        { ref: "D2", raw: "수" }, { ref: "E2", raw: "1" },
        { ref: "D3", raw: "화요일" }, { ref: "E3", raw: "2" },
        { ref: "D4", raw: "월요일" }, { ref: "E4", raw: "3" },
      ],
    },
  ],
};

const pivotRecord = (extra = {}) => ({
  name: "피벗 테이블1",
  cacheId: 1,
  sourceSheet: "Sheet1",
  sourceRange: "A1:B6",
  hasHeader: true,
  location: "G1:H20",
  fieldNames: ["등급", "수량"],
  rowFields: [0],
  colFields: [],
  filterFields: [],
  valueFields: [{ col: 1, agg: "sum", name: "합계: 수량" }],
  filters: [],
  slicers: [],
  ...extra,
});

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
  const capturedConverts = [];
  const testIpc = async (command, payload) => {
    const body = typeof payload === "string" && payload.trimStart().startsWith("{") ? JSON.parse(payload) : null;
    if (command === "convert_document_format" && body && !body.action) capturedConverts.push(body);
    return offline[command](payload);
  };
  const localStorage = extra.localStorage || createMemoryStorage();
  const h = await createWorkspaceHarness({ transformHtml: demoHtml, testIpc, localStorage });
  h.localStorage = localStorage;
  h.capturedConverts = capturedConverts;
  await openDemoWorkbook(h.document);
  switchModule(h.document, "SHEET");
  await flushAsyncTurns(6);
  return h;
}

async function loadFixture(h, model, fileName = "사용자지정목록.xlsx") {
  const bytes = new TextEncoder().encode("EOFIXTURE:" + JSON.stringify(model));
  const res = await h.host.__CONSORSOFFICE_WORKSPACE_API__.openDocumentFromBytes(fileName, bytes);
  await flushAsyncTurns(12);
  assert.equal(res.ok, true);
}

function seedPivot(h, extra = {}, sheet = "Sheet1") {
  h.host.__CONSORSOFFICE_SHEET_LAYOUT__.setPivots(sheet, [pivotRecord(extra)]);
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

async function showTab(h, dlg, tab) {
  h.userClick(dlg.querySelector(`[data-pivot-opt-tab="${tab}"]`));
  await flushAsyncTurns(2);
}

async function okOptions(h) {
  h.userClick(byId(h, "btn-sheet-pivot-options-ok"));
  await flushAsyncTurns(14);
}

const rowLabels = (h, col = "G") =>
  [...h.document.querySelectorAll("#pane-sheet td[data-cell]")]
    .filter((td) => td.dataset.cell.startsWith(col) && /^\d+$/.test(td.dataset.cell.slice(col.length)))
    .map((td) => [td.dataset.cell, td.textContent])
    .filter(([, text]) => text);

const storedPivot = (h, name = "피벗 테이블1", sheet = "Sheet1") =>
  h.host.__CONSORSOFFICE_SHEET_LAYOUT__.pivotsOf(sheet).find((p) => p.name === name);

const globalOptions = (lists) =>
  createMemoryStorage({ "consorsoffice.sheet-options": JSON.stringify({ customLists: lists }) });

test("PD-1181 workbook custom lists hydrate from the file, sort partially, and outrank global lists", async () => {
  const h = await openSheet({ localStorage: globalOptions([["기타", "특별"]]) });
  await loadFixture(h, { ...GRADE_SOURCE, customLists: [["낮음", "보통", "높음"]] });
  assert.deepEqual(h.host.__CONSORSOFFICE_OFFICE_OPTIONS__.sheetWorkbookCustomLists(), [["낮음", "보통", "높음"]]);
  seedPivot(h);
  await renderPivot(h, {});
  assert.deepEqual(
    rowLabels(h).map(([, text]) => text),
    ["등급", "낮음", "보통", "높음", "특별", "기타", "합계"],
    "matched items follow the workbook list, unmatched items keep source order behind them"
  );
  assert.equal(cell(h.document, "H2").textContent, "30");
  assert.equal(cell(h.document, "H3").textContent, "40");
  assert.equal(cell(h.document, "H4").textContent, "10");
  assert.equal(cell(h.document, "H5").textContent, "20");
  assert.equal(cell(h.document, "H6").textContent, "50");

  // The workbook list has no match for weekdays, so the built-in weekday list partially sorts them.
  seedPivot(h, {
    sourceRange: "D1:E4",
    fieldNames: ["요일", "수량"],
    rowFields: [0],
    valueFields: [{ col: 1, agg: "sum", name: "합계: 수량" }],
    location: "J1:K20",
  });
  await renderPivot(h, {});
  assert.deepEqual(
    rowLabels(h, "J").map(([, text]) => text),
    ["요일", "월요일", "화요일", "수", "합계"],
    "built-in lists also sort partial matches"
  );
});

test("PD-1181 global lists apply when the workbook has none or no matching workbook list", async () => {
  // Opening a workbook without custom lists clears the previous workbook's lists and uses global ones.
  const h = await openSheet({ localStorage: globalOptions([["기타", "특별"]]) });
  await loadFixture(h, { ...GRADE_SOURCE, customLists: [["낮음", "보통", "높음"]] });
  assert.deepEqual(h.host.__CONSORSOFFICE_OFFICE_OPTIONS__.sheetWorkbookCustomLists(), [["낮음", "보통", "높음"]]);
  await loadFixture(h, GRADE_SOURCE, "목록없음.xlsx");
  assert.deepEqual(h.host.__CONSORSOFFICE_OFFICE_OPTIONS__.sheetWorkbookCustomLists(), []);
  seedPivot(h);
  await renderPivot(h, {});
  assert.deepEqual(
    rowLabels(h).map(([, text]) => text),
    ["등급", "기타", "특별", "높음", "낮음", "보통", "합계"]
  );

  // A workbook whose list matches no item falls through to the global list.
  const h2 = await openSheet({ localStorage: globalOptions([["기타", "특별"]]) });
  await loadFixture(h2, { ...GRADE_SOURCE, customLists: [["없음", "무관"]] });
  seedPivot(h2);
  await renderPivot(h2, {});
  assert.deepEqual(
    rowLabels(h2).map(([, text]) => text),
    ["등급", "기타", "특별", "높음", "낮음", "보통", "합계"]
  );
});

test("PD-1181 custom lists dialog edits workbook lists, saves them in the workbook payload, and restores", async () => {
  const storage = globalOptions([["가", "나"]]);
  const h = await openSheet({ localStorage: storage });
  await loadFixture(h, GRADE_SOURCE);
  seedPivot(h);
  await renderPivot(h, {});
  assert.deepEqual(
    rowLabels(h).map(([, text]) => text),
    ["등급", "높음", "특별", "낮음", "보통", "기타", "합계"],
    "source encounter order before a workbook list exists"
  );

  const dlg = await openOptions(h);
  await showTab(h, dlg, "totals");
  h.userClick(byId(h, "btn-sheet-pivot-opt-custom-lists"));
  await flushAsyncTurns(6);
  const customDlg = byId(h, "sheet-custom-lists-dialog");
  const rows = () => [...h.document.querySelectorAll("#sheet-custom-lists-list .sheet-custom-row")];
  assert.equal(rows().length, 7, "a workbook without lists starts from the global settings list");
  assert.equal(rows()[6].textContent, "가, 나");
  h.userClick(rows()[6]);
  await flushAsyncTurns(2);
  h.userClick(byId(h, "btn-sheet-custom-lists-delete"));
  await flushAsyncTurns(2);
  h.userClick(byId(h, "btn-sheet-custom-lists-add"));
  await flushAsyncTurns(2);
  const editor = byId(h, "sheet-custom-lists-items");
  editor.value = "낮음\n보통\n높음";
  editor.dispatchEvent({ type: "input", bubbles: true });
  await flushAsyncTurns(2);
  h.userClick(byId(h, "btn-sheet-custom-lists-ok"));
  await flushAsyncTurns(6);
  assert.equal(customDlg.open, false);
  assert.deepEqual(h.host.__CONSORSOFFICE_OFFICE_OPTIONS__.sheetWorkbookCustomLists(), [["낮음", "보통", "높음"]]);
  assert.deepEqual(
    h.host.__CONSORSOFFICE_OFFICE_OPTIONS__.sheetCustomLists(),
    [["가", "나"]],
    "PD-1182: the pivot dialog updates only the current workbook list"
  );
  assert.deepEqual(JSON.parse(h.localStorage.getItem("consorsoffice.sheet-options")).customLists, [["가", "나"]]);
  await okOptions(h);
  assert.deepEqual(
    rowLabels(h).map(([, text]) => text),
    ["등급", "낮음", "보통", "높음", "특별", "기타", "합계"]
  );

  // Save through the workbook payload and check the root customLists field.
  switchModule(h.document, "CONV");
  await flushAsyncTurns(4);
  byId(h, "conv-src-fmt").value = "xlsx";
  byId(h, "conv-dst-fmt").value = "xlsx";
  h.userClick(byId(h, "btn-run-convert"));
  await flushAsyncTurns(12);
  const saved = h.capturedConverts.at(-1);
  assert.ok(saved && Array.isArray(saved.sheets));
  assert.deepEqual(saved.customLists, [["낮음", "보통", "높음"]]);

  // Reopen the saved workbook model: the lists and dialog rows come back.
  const h2 = await openSheet();
  await loadFixture(h2, { sheets: saved.sheets, customLists: saved.customLists }, "사용자지정목록저장.xlsx");
  assert.deepEqual(h2.host.__CONSORSOFFICE_OFFICE_OPTIONS__.sheetWorkbookCustomLists(), [["낮음", "보통", "높음"]]);
  await renderPivot(h2, {});
  assert.deepEqual(
    rowLabels(h2).map(([, text]) => text),
    ["등급", "낮음", "보통", "높음", "특별", "기타", "합계"]
  );

  // A workbook list is shown over the global list; cancel keeps both unchanged.
  const h3 = await openSheet({ localStorage: globalOptions([["다", "라"]]) });
  await loadFixture(h3, { ...GRADE_SOURCE, customLists: [["낮음", "보통", "높음"]] });
  seedPivot(h3);
  await renderPivot(h3, {});
  const dlg3 = await openOptions(h3);
  await showTab(h3, dlg3, "totals");
  h3.userClick(byId(h3, "btn-sheet-pivot-opt-custom-lists"));
  await flushAsyncTurns(6);
  const customRows3 = [...h3.document.querySelectorAll("#sheet-custom-lists-list .sheet-custom-row")];
  assert.equal(customRows3.length, 7);
  assert.equal(customRows3[6].textContent, "낮음, 보통, 높음", "the workbook list is shown over the global list");
  const closeBtn = byId(h3, "sheet-custom-lists-dialog").querySelector(".dialog-footer [data-dialog-close]");
  h3.userClick(closeBtn);
  await flushAsyncTurns(4);
  assert.deepEqual(h3.host.__CONSORSOFFICE_OFFICE_OPTIONS__.sheetWorkbookCustomLists(), [["낮음", "보통", "높음"]]);
  assert.deepEqual(h3.host.__CONSORSOFFICE_OFFICE_OPTIONS__.sheetCustomLists(), [["다", "라"]]);
});

test("PD-1181 blank item display label is Korean while the internal key stays (Blank)", async () => {
  const h = await openSheet();
  const model = h.host.__CONSORSOFFICE_SHEET_PIVOT_MODEL__;
  assert.equal(model.PIVOT_BLANK_KEY, "(Blank)");
  assert.equal(model.PIVOT_BLANK_DISPLAY, "(비어 있음)");
  assert.equal(model.pivotItemDisplay("(Blank)"), "(비어 있음)");
  assert.equal(model.pivotItemDisplay("(빈 셀)"), "(비어 있음)");
  assert.equal(model.pivotItemDisplay("서울"), "서울");
  assert.equal(model.isPivotBlankText("(비어 있음)"), true);

  const normalized = model.normalizePivotResult(
    {
      rowKeys: ["서울 / (빈 셀)"],
      rowTuples: [["서울", "(빈 셀)"]],
      columnKeys: ["(Blank)"],
      columnTuples: [["(Blank)"]],
      values: [{ matrix: [[10]], rowTotals: [10], columnTotals: [10], grandTotal: 10 }],
    },
    { rowFields: [0, 1], colFields: [0], valueFields: [{ col: 1, agg: "sum", name: "합계: 수량" }] }
  );
  assert.deepEqual(normalized.rowTuples, [["서울", "(Blank)"]]);
  assert.deepEqual(normalized.columnTuples, [["(Blank)"]]);

  const built = model.buildPivotSheetCells(
    {
      rowKeys: ["서울", "(Blank)"],
      rowTuples: [["서울"], ["(Blank)"]],
      columnKeys: ["7월", "(Blank)"],
      columnTuples: [["7월"], ["(Blank)"]],
      values: [{
        matrix: [[10, 0], [20, 0]],
        rowTotals: [10, 20],
        columnTotals: [30, 0],
        grandTotal: 30,
        present: [[true, false], [true, false]],
      }],
      rowSubtotals: [],
    },
    {
      fieldNames: ["지역", "월", "수량"],
      rowFields: [0],
      colFields: [1],
      filterFields: [0],
      filters: [{ col: 0, values: [], blank: true }],
      valueFields: [{ col: 2, agg: "sum", name: "합계: 수량" }],
      options: { showContextualTooltips: true, showPropertiesInTooltips: true },
    }
  );
  const texts = Object.values(built.cells).map((entry) => entry.value);
  assert.ok(texts.includes("(비어 있음)"), texts.join(" | "));
  assert.ok(texts.some((text) => text.includes("(비어 있음)")));
  assert.equal(texts.some((text) => text.includes("(Blank)") || text.includes("(빈 셀)")), false, texts.join(" | "));
  assert.ok(built.tooltips.some((tip) => tip.text.includes("월: (비어 있음)")), JSON.stringify(built.tooltips));
  assert.deepEqual(built.rowTuples[1], ["(Blank)"], "the runtime row tuple keeps the internal key");

  // Persisted pivot item cache keeps the internal key through pivotsFromJson.
  const loaded = model.pivotsFromJson([
    pivotRecord({
      location: "G1:H20",
      itemCache: [["(Blank)"], ["서울"]],
      options: { retainDeletedItems: true, itemsToRetain: "max" },
    }),
  ]);
  assert.deepEqual(loaded[0].itemCache, [["(Blank)"], ["서울"]]);
});

test("PD-1181 blank no-data row and column items render as (비어 있음) in the sheet", async () => {
  const h = await openSheet();
  await loadFixture(h, {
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
  });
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
  assert.deepEqual(rowLabels(h).map(([, text]) => text), ["지역", "서울", "합계"]);
  const dlg = await openOptions(h);
  await showTab(h, dlg, "display");
  const noDataRows = byId(h, "sheet-pivot-opt-show-items-no-data-rows");
  noDataRows.checked = true;
  noDataRows.dispatchEvent({ type: "change", bubbles: true });
  await okOptions(h);
  const labels = rowLabels(h).map(([, text]) => text);
  assert.ok(labels.includes("(비어 있음)"), labels.join(" | "));
  assert.equal(labels.includes("(Blank)"), false, labels.join(" | "));
  const blankRow = rowLabels(h).find(([, text]) => text === "(비어 있음)");
  assert.equal(cell(h.document, "H" + blankRow[0].slice(1)).textContent, "0");
});
