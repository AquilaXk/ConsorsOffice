import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createWebUiDom, createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { createMemoryStorage, switchModule } from "./test-support/modules.mjs";
import { demoHtml, openDemoWorkbook } from "./test-support/demo-fixtures.mjs";

// PD-1182: the pivot options dialog saves custom lists only to the current workbook, the SHEET
// options screen is the only entry that updates the global settings list, and built-in lists only
// partially sort when at least two distinct items match while user lists still sort from one.

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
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
      ],
    },
  ],
};

const WEEKDAY_SINGLE_SOURCE = {
  sheets: [
    {
      name: "Sheet1",
      cells: [
        { ref: "D1", raw: "요일" }, { ref: "E1", raw: "수량" },
        { ref: "D2", raw: "기타" }, { ref: "E2", raw: "1" },
        { ref: "D3", raw: "월요일" }, { ref: "E3", raw: "2" },
      ],
    },
  ],
};

const WEEKDAY_PAIR_SOURCE = {
  sheets: [
    {
      name: "Sheet1",
      cells: [
        { ref: "D1", raw: "요일" }, { ref: "E1", raw: "수량" },
        { ref: "D2", raw: "기타" }, { ref: "E2", raw: "1" },
        { ref: "D3", raw: "화요일" }, { ref: "E3", raw: "2" },
        { ref: "D4", raw: "월요일" }, { ref: "E4", raw: "3" },
      ],
    },
  ],
};

const USER_SINGLE_SOURCE = {
  sheets: [
    {
      name: "Sheet1",
      cells: [
        { ref: "A1", raw: "등급" }, { ref: "B1", raw: "수량" },
        { ref: "A2", raw: "기타" }, { ref: "B2", raw: "10" },
        { ref: "A3", raw: "특별" }, { ref: "B3", raw: "20" },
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

async function openSheetOptionsTab(h, tab) {
  const item = h.document.querySelector('#menu-bar .md-item[data-kinds~="SHEET"][data-studio-menu-cmd="doc-options"]');
  assert.ok(item);
  h.userClick(item);
  await flushAsyncTurns(6);
  h.userClick(h.document.querySelector(`#sheet-options-dialog [data-sheet-opt-tab="${tab}"]`));
  await flushAsyncTurns(4);
  return byId(h, "sheet-options-dialog");
}

const rowLabels = (h, col = "G") =>
  [...h.document.querySelectorAll("#pane-sheet td[data-cell]")]
    .filter((td) => td.dataset.cell.startsWith(col) && /^\d+$/.test(td.dataset.cell.slice(col.length)))
    .map((td) => [td.dataset.cell, td.textContent])
    .filter(([, text]) => text);

const customRows = (h) => [...h.document.querySelectorAll("#sheet-custom-lists-list .sheet-custom-row")];

const globalOptions = (lists) =>
  createMemoryStorage({ "consorsoffice.sheet-options": JSON.stringify({ customLists: lists }) });

test("PD-1182 pivot options entry updates only the workbook list while the options screen entry updates only the global list", async () => {
  const storage = globalOptions([["가", "나"]]);
  const h = await openSheet({ localStorage: storage });
  await loadFixture(h, GRADE_SOURCE);
  assert.deepEqual(h.host.__CONSORSOFFICE_OFFICE_OPTIONS__.sheetWorkbookCustomLists(), []);
  seedPivot(h);
  await renderPivot(h, {});

  const pivotDlg = await openOptions(h);
  await showTab(h, pivotDlg, "totals");
  h.userClick(byId(h, "btn-sheet-pivot-opt-custom-lists"));
  await flushAsyncTurns(6);
  const customDlg = byId(h, "sheet-custom-lists-dialog");
  assert.equal(customDlg.open, true);
  assert.equal(customRows(h).length, 7, "no workbook list yet: the dialog starts from the global list");
  assert.equal(customRows(h)[6].textContent, "가, 나");
  h.userClick(customRows(h)[6]);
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

  assert.deepEqual(
    h.host.__CONSORSOFFICE_OFFICE_OPTIONS__.sheetWorkbookCustomLists(),
    [["낮음", "보통", "높음"]],
    "pivot path confirm saves the current workbook list"
  );
  assert.deepEqual(h.host.__CONSORSOFFICE_OFFICE_OPTIONS__.sheetCustomLists(), [["가", "나"]], "global list unchanged");
  assert.deepEqual(JSON.parse(storage.getItem("consorsoffice.sheet-options")).customLists, [["가", "나"]]);
  await okOptions(h);
  assert.deepEqual(
    rowLabels(h).map(([, text]) => text),
    ["등급", "낮음", "보통", "높음", "특별", "기타", "합계"]
  );

  // The SHEET options screen entry shows and edits only the global list.
  const optionsDlg = await openSheetOptionsTab(h, "advanced");
  const editBtn = byId(h, "btn-sheet-opt-edit-custom-lists");
  assert.ok(editBtn, "options screen exposes the global custom list editor");
  assert.equal(editBtn.textContent.trim(), "사용자 지정 목록 편집…");
  assert.equal(editBtn.dataset.buttonWidth, "xl");
  assert.equal(editBtn.closest("fieldset")?.querySelector("legend")?.textContent.trim(), "일반");
  h.userClick(editBtn);
  await flushAsyncTurns(6);
  assert.equal(customDlg.open, true);
  assert.equal(customRows(h).length, 7, "the options path starts from the global list only");
  assert.equal(customRows(h)[6].textContent, "가, 나", "workbook lists are not shown in the global editor");
  h.userClick(customRows(h)[6]);
  await flushAsyncTurns(2);
  editor.value = "가\n나\n다";
  editor.dispatchEvent({ type: "input", bubbles: true });
  await flushAsyncTurns(2);
  h.userClick(byId(h, "btn-sheet-custom-lists-add"));
  await flushAsyncTurns(2);
  editor.value = "라\n마";
  editor.dispatchEvent({ type: "input", bubbles: true });
  await flushAsyncTurns(2);
  h.userClick(byId(h, "btn-sheet-custom-lists-ok"));
  await flushAsyncTurns(6);
  assert.equal(customDlg.open, false);
  assert.equal(optionsDlg.open, true, "the options dialog stays open under the list editor");
  assert.deepEqual(
    h.host.__CONSORSOFFICE_OFFICE_OPTIONS__.sheetCustomLists(),
    [["가", "나"]],
    "the nested list dialog stages the global draft until the options dialog is confirmed"
  );
  assert.deepEqual(JSON.parse(storage.getItem("consorsoffice.sheet-options")).customLists, [
    ["가", "나"],
  ]);
  assert.deepEqual(
    h.host.__CONSORSOFFICE_OFFICE_OPTIONS__.sheetWorkbookCustomLists(),
    [["낮음", "보통", "높음"]],
    "options path confirm leaves the workbook list unchanged"
  );
  h.userClick(editBtn);
  await flushAsyncTurns(6);
  assert.equal(customDlg.open, true);
  assert.equal(customRows(h).length, 8, "reopening shows the staged global draft");
  assert.equal(customRows(h)[6].textContent, "가, 나, 다");
  assert.equal(customRows(h)[7].textContent, "라, 마");
  h.userClick(customDlg.querySelector(".dialog-footer [data-dialog-close]"));
  await flushAsyncTurns(4);
  assert.equal(customDlg.open, false);
  h.userClick(byId(h, "btn-sheet-opt-ok"));
  await flushAsyncTurns(10);
  assert.equal(optionsDlg.open, false);
  assert.deepEqual(h.host.__CONSORSOFFICE_OFFICE_OPTIONS__.sheetCustomLists(), [
    ["가", "나", "다"],
    ["라", "마"],
  ]);
  assert.deepEqual(JSON.parse(storage.getItem("consorsoffice.sheet-options")).customLists, [
    ["가", "나", "다"],
    ["라", "마"],
  ]);
  assert.deepEqual(
    rowLabels(h).map(([, text]) => text),
    ["등급", "낮음", "보통", "높음", "특별", "기타", "합계"],
    "the workbook list still outranks the updated global list"
  );

  // A workbook without its own lists falls back to the updated global list.
  const h2 = await openSheet({ localStorage: storage });
  await loadFixture(h2, GRADE_SOURCE);
  seedPivot(h2);
  await renderPivot(h2, {});
  assert.deepEqual(
    rowLabels(h2).map(([, text]) => text),
    ["등급", "높음", "특별", "낮음", "보통", "기타", "합계"],
    "a global list whose items do not appear in the data does not reorder rows"
  );

  // Source-level entry distinction: the pivot UI calls the workbook entry and the options screen
  // calls the global entry.
  const pivotUi = fs.readFileSync(path.join(REPO, "crates/consorsoffice-app/ui/sheet-pivot-ui.js"), "utf8");
  assert.match(pivotUi, /openPivotCustomListsDialog/);
  assert.doesNotMatch(pivotUi, /openSheetOptionsCustomListsDialog/);
  const optionsUi = fs.readFileSync(path.join(REPO, "crates/consorsoffice-app/ui/office-options.js"), "utf8");
  assert.match(optionsUi, /openSheetOptionsCustomListsDialog\(\{ document: doc \}\)/);
  assert.match(optionsUi, /pendingGlobalLists = lists\.map/);
  assert.doesNotMatch(optionsUi, /scope === "global" \? saveGlobalCustomLists/);
  const dialogsUi = fs.readFileSync(path.join(REPO, "scripts/webkit-dom/dialogs.mjs"), "utf8");
  assert.match(dialogsUi, /#btn-sheet-opt-edit-custom-lists/);
  assert.match(dialogsUi, /"사용자 지정 목록\(옵션\)"/);
});

test("PD-1182 built-in lists partially sort only with two matching items while user lists sort from one", async () => {
  // One built-in weekday match beside an unmatched item must not move ahead.
  const single = await openSheet();
  await loadFixture(single, WEEKDAY_SINGLE_SOURCE, "요일하나.xlsx");
  seedPivot(single, {
    sourceRange: "D1:E3",
    fieldNames: ["요일", "수량"],
    rowFields: [0],
    valueFields: [{ col: 1, agg: "sum", name: "합계: 수량" }],
    location: "J1:K20",
  });
  await renderPivot(single, {});
  assert.deepEqual(
    rowLabels(single, "J").map(([, text]) => text),
    ["요일", "기타", "월요일", "합계"],
    "a single built-in weekday match leaves source order untouched"
  );

  // Two built-in weekday matches qualify for the built-in list partial sort.
  const pair = await openSheet();
  await loadFixture(pair, WEEKDAY_PAIR_SOURCE, "요일둘.xlsx");
  seedPivot(pair, {
    sourceRange: "D1:E4",
    fieldNames: ["요일", "수량"],
    rowFields: [0],
    valueFields: [{ col: 1, agg: "sum", name: "합계: 수량" }],
    location: "J1:K20",
  });
  await renderPivot(pair, {});
  assert.deepEqual(
    rowLabels(pair, "J").map(([, text]) => text),
    ["요일", "월요일", "화요일", "기타", "합계"],
    "two built-in weekday matches order matched items ahead of unmatched ones"
  );

  // A workbook user list with one matching item still partially sorts from that match.
  const workbookUser = await openSheet();
  await loadFixture(workbookUser, { ...USER_SINGLE_SOURCE, customLists: [["특별", "없는값"]] }, "사용자하나.xlsx");
  seedPivot(workbookUser, {
    sourceRange: "A1:B3",
    fieldNames: ["등급", "수량"],
    rowFields: [0],
    valueFields: [{ col: 1, agg: "sum", name: "합계: 수량" }],
    location: "G1:H20",
  });
  await renderPivot(workbookUser, {});
  assert.deepEqual(
    rowLabels(workbookUser).map(([, text]) => text),
    ["등급", "특별", "기타", "합계"],
    "workbook list partial sort applies from a single matched item"
  );

  // A global user list also applies from a single matched item when the workbook has no lists.
  const globalUser = await openSheet({ localStorage: globalOptions([["특별", "없는값"]]) });
  await loadFixture(globalUser, USER_SINGLE_SOURCE, "전역하나.xlsx");
  seedPivot(globalUser, {
    sourceRange: "A1:B3",
    fieldNames: ["등급", "수량"],
    rowFields: [0],
    valueFields: [{ col: 1, agg: "sum", name: "합계: 수량" }],
    location: "G1:H20",
  });
  await renderPivot(globalUser, {});
  assert.deepEqual(
    rowLabels(globalUser).map(([, text]) => text),
    ["등급", "특별", "기타", "합계"],
    "global list partial sort applies from a single matched item"
  );
});
