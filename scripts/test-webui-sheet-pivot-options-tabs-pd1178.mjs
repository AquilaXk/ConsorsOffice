import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createWebUiDom, createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { commandItem, createMemoryStorage, switchModule } from "./test-support/modules.mjs";
import { demoHtml, openDemoWorkbook } from "./test-support/demo-fixtures.mjs";

// PD-1178: 피벗 테이블 옵션 나머지 5탭(레이아웃 및 서식·요약 및 필터·표시·인쇄·데이터)과
// SHEET 옵션 ▸ 데이터 ▸ 기본 레이아웃 편집 대화상자 — 입력·정규화·저장·재열기·실행 취소.

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const byId = (h, id) => h.document.getElementById(id);
const cell = (d, ref) => d.querySelector(`#pane-sheet td[data-cell="${ref}"]`);

const SOURCE = {
  sheets: [
    {
      name: "Sheet1",
      cells: [
        { ref: "A1", raw: "지역" }, { ref: "B1", raw: "품목" }, { ref: "C1", raw: "수량" },
        { ref: "A2", raw: "서울" }, { ref: "B2", raw: "사과" }, { ref: "C2", raw: "10" },
        { ref: "A3", raw: "서울" }, { ref: "B3", raw: "배" }, { ref: "C3", raw: "20" },
        { ref: "A4", raw: "부산" }, { ref: "B4", raw: "사과" }, { ref: "C4", raw: "5" },
        { ref: "A5", raw: "부산" }, { ref: "B5", raw: "배" }, { ref: "C5", raw: "15" },
      ],
    },
  ],
};

const pivotRecord = (extra = {}) => ({
  name: "피벗 테이블1",
  cacheId: 1,
  sourceSheet: "Sheet1",
  sourceRange: "A1:C5",
  hasHeader: true,
  location: "E1:G6",
  fieldNames: ["지역", "품목", "수량"],
  rowFields: [0, 1],
  colFields: [],
  filterFields: [],
  valueFields: [{ col: 2, agg: "sum", name: "합계: 수량" }],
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
  const h = await createWorkspaceHarness({ transformHtml: demoHtml, testIpc, ...extra });
  await openDemoWorkbook(h.document);
  switchModule(h.document, "SHEET");
  await flushAsyncTurns(6);
  h.capturedConverts = capturedConverts;
  return h;
}

async function loadFixture(h, model, fileName = "피벗옵션원본.xlsx") {
  const bytes = new TextEncoder().encode("EOFIXTURE:" + JSON.stringify(model));
  const res = await h.host.__CONSORSOFFICE_WORKSPACE_API__.openDocumentFromBytes(fileName, bytes);
  await flushAsyncTurns(12);
  assert.equal(res.ok, true);
}

function seedPivots(h, list = [pivotRecord()]) {
  h.host.__CONSORSOFFICE_SHEET_LAYOUT__.setPivots("Sheet1", list);
}

async function openOptions(h, ref = "E1") {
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

async function confirm(h) {
  h.userClick(byId(h, "btn-sheet-pivot-options-ok"));
  await flushAsyncTurns(10);
}

async function cancel(h) {
  h.userClick(h.document.querySelector("#sheet-pivot-options-dialog .dialog-footer [data-dialog-close]"));
  await flushAsyncTurns(4);
}

const storedPivot = (h, name = "Sheet1") => h.host.__CONSORSOFFICE_SHEET_LAYOUT__.pivotsOf(name)[0];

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

test("PD-1178 pivot options dialog lists all six tabs with captured layout labels, defaults and cancel-first footer", async () => {
  const h = await openSheet();
  await loadFixture(h, SOURCE);
  seedPivots(h);
  const dlg = await openOptions(h);

  assert.equal(byId(h, "sheet-pivot-options-title").textContent.trim(), "피벗 테이블 옵션");
  const tabs = [...dlg.querySelectorAll("[data-pivot-opt-tab]")];
  assert.deepEqual(
    tabs.map((t) => t.textContent.trim()),
    ["레이아웃 및 서식", "요약 및 필터", "표시", "인쇄", "데이터", "대체 텍스트"],
  );
  assert.equal(tabs[0].getAttribute("aria-selected"), "true");
  assert.equal(tabs[0].tabIndex, 0);
  assert.equal(tabs[1].tabIndex, -1);
  assert.equal(dlg.querySelector('[data-pivot-opt-panel="layout"]').hidden, false);
  assert.equal(dlg.querySelector('[data-pivot-opt-panel="totals"]').hidden, true);

  const layout = dlg.querySelector('[data-pivot-opt-panel="layout"]');
  assert.deepEqual(
    [...layout.querySelectorAll(".sheet-pivot-opt-section")].map((el) => el.textContent.trim()),
    ["레이아웃", "서식"],
  );
  assert.deepEqual(
    [...layout.querySelectorAll(".dialog-label")].map((el) => el.textContent.trim()),
    ["압축 형식의 행 레이블 들여쓰기:", "보고서 필터 영역에 필드 표시:", "각 열의 보고서 필터 필드 수:"],
  );
  assert.equal(byId(h, "sheet-pivot-opt-merge-labels").checked, false);
  assert.equal(byId(h, "sheet-pivot-opt-indent").value, "1");
  assert.equal(byId(h, "sheet-pivot-opt-indent").closest(".eo-stepper").querySelector(".dialog-unit").textContent.trim(), "자");
  assert.deepEqual(
    [...byId(h, "sheet-pivot-opt-filter-area-display").querySelectorAll("option")].map((o) => o.textContent),
    ["행 우선", "열 우선"],
  );
  assert.equal(byId(h, "sheet-pivot-opt-filter-area-display").value, "rowFirst");
  assert.equal(byId(h, "sheet-pivot-opt-filter-fields-per-column").value, "0");
  assert.equal(byId(h, "sheet-pivot-opt-show-error-value").checked, false);
  assert.equal(byId(h, "sheet-pivot-opt-error-value").disabled, true);
  assert.equal(byId(h, "sheet-pivot-opt-show-blank-cells").checked, true);
  assert.equal(byId(h, "sheet-pivot-opt-blank-cell-value").disabled, false);
  assert.equal(byId(h, "sheet-pivot-opt-auto-fit-columns").checked, false);
  assert.equal(byId(h, "sheet-pivot-opt-preserve-formatting").checked, true);

  h.userClick(tabs[1]);
  await flushAsyncTurns(2);
  assert.equal(tabs[1].getAttribute("aria-selected"), "true");
  assert.equal(layout.hidden, true);
  const totals = dlg.querySelector('[data-pivot-opt-panel="totals"]');
  assert.equal(totals.hidden, false);
  assert.deepEqual(
    [...totals.querySelectorAll(".sheet-pivot-opt-section")].map((el) => el.textContent.trim()),
    ["총합계", "필터", "정렬"],
  );
  assert.equal(byId(h, "sheet-pivot-opt-show-row-grand-totals").checked, true);
  assert.equal(byId(h, "sheet-pivot-opt-show-column-grand-totals").checked, true);
  assert.equal(byId(h, "sheet-pivot-opt-filter-page-items-subtotals").disabled, true);
  assert.equal(byId(h, "sheet-pivot-opt-allow-multiple-filters").checked, false);
  assert.equal(byId(h, "sheet-pivot-opt-use-custom-lists").checked, true);

  h.userClick(tabs[2]);
  await flushAsyncTurns(2);
  const display = dlg.querySelector('[data-pivot-opt-panel="display"]');
  assert.equal(display.hidden, false);
  assert.deepEqual(
    [...display.querySelectorAll(".dialog-checkbox > span")].map((el) => el.textContent.trim()),
    [
      "확장/축소 단추 표시",
      "상황별 도구 설명 표시",
      "도구 설명에 속성 표시",
      "필드 캡션 및 필터 드롭다운 표시",
      "클래식 피벗 테이블 레이아웃 표시(눈금에서 필드 끌기 사용)",
      "행에 데이터가 없는 항목 표시",
      "열에 데이터가 없는 항목 표시",
      "값 영역에 필드가 없을 경우 항목 레이블 표시",
      "오름차순 정렬",
      "데이터 원본 순서로 정렬",
    ],
  );
  assert.equal(byId(h, "sheet-pivot-opt-show-expand-collapse").checked, true);
  assert.equal(byId(h, "sheet-pivot-opt-classic-layout").checked, false);
  assert.equal(byId(h, "sheet-pivot-opt-show-labels-no-field").checked, true);
  assert.equal(byId(h, "sheet-pivot-opt-field-list-sort-ascending").checked, true);

  h.userClick(tabs[3]);
  await flushAsyncTurns(2);
  const print = dlg.querySelector('[data-pivot-opt-panel="print"]');
  assert.equal(print.hidden, false);
  assert.deepEqual(
    [...print.querySelectorAll(".dialog-checkbox > span")].map((el) => el.textContent.trim()),
    ["피벗 테이블에 표시될 때 확장/축소 단추 인쇄", "인쇄된 각 페이지에 행 레이블 반복", "인쇄 제목 설정"],
  );
  assert.equal(byId(h, "sheet-pivot-opt-print-expand-collapse").checked, false);

  h.userClick(tabs[4]);
  await flushAsyncTurns(2);
  const data = dlg.querySelector('[data-pivot-opt-panel="data"]');
  assert.equal(data.hidden, false);
  assert.deepEqual(
    [...data.querySelectorAll(".sheet-pivot-opt-section")].map((el) => el.textContent.trim()),
    ["피벗 테이블 데이터", "가상 분석"],
  );
  assert.equal(byId(h, "sheet-pivot-opt-save-source-data").checked, true);
  assert.equal(byId(h, "sheet-pivot-opt-enable-show-details").checked, true);
  assert.equal(byId(h, "sheet-pivot-opt-refresh-on-open").checked, true);
  assert.equal(byId(h, "sheet-pivot-opt-retain-deleted-items").checked, false);
  assert.deepEqual(
    [...byId(h, "sheet-pivot-opt-items-to-retain").querySelectorAll("option")].map((o) => o.textContent),
    ["없음", "자동", "최대"],
  );
  assert.equal(byId(h, "sheet-pivot-opt-items-to-retain").value, "none");
  assert.equal(byId(h, "sheet-pivot-opt-enable-edit-in-value-area").checked, false);

  h.userClick(tabs[5]);
  await flushAsyncTurns(2);
  assert.equal(dlg.querySelector('[data-pivot-opt-panel="alt"]').hidden, false);
  assert.equal(dlg.querySelector('[data-pivot-opt-panel="data"]').hidden, true);

  const footer = [...dlg.querySelectorAll(".dialog-footer .dialog-btn")];
  assert.deepEqual(
    footer.map((b) => [b.textContent.trim(), b.dataset.buttonWidth]),
    [["취소", "sm"], ["확인", "sm"]],
  );

  // Toggling the error/blank placeholders enables their value inputs.
  h.userClick(tabs[0]);
  await flushAsyncTurns(2);
  setChecked(h, "sheet-pivot-opt-show-error-value", true);
  assert.equal(byId(h, "sheet-pivot-opt-error-value").disabled, false);
  setChecked(h, "sheet-pivot-opt-show-blank-cells", false);
  assert.equal(byId(h, "sheet-pivot-opt-blank-cell-value").disabled, true);
});

test("PD-1178 all option tabs save compact options, restore on reopen, preserve empty values and survive undo/cancel", async () => {
  const h = await openSheet();
  await loadFixture(h, SOURCE);
  seedPivots(h);
  let dlg = await openOptions(h);

  setChecked(h, "sheet-pivot-opt-merge-labels", true);
  setField(h, "sheet-pivot-opt-indent", "3");
  setField(h, "sheet-pivot-opt-filter-area-display", "columnFirst");
  setField(h, "sheet-pivot-opt-filter-fields-per-column", "2");
  setChecked(h, "sheet-pivot-opt-show-error-value", true);
  setField(h, "sheet-pivot-opt-error-value", "  ER&R  ");
  setChecked(h, "sheet-pivot-opt-show-blank-cells", false);
  setField(h, "sheet-pivot-opt-blank-cell-value", "-");
  setChecked(h, "sheet-pivot-opt-auto-fit-columns", true);
  setChecked(h, "sheet-pivot-opt-preserve-formatting", false);

  h.userClick(dlg.querySelector('[data-pivot-opt-tab="totals"]'));
  await flushAsyncTurns(2);
  setChecked(h, "sheet-pivot-opt-show-row-grand-totals", false);
  setChecked(h, "sheet-pivot-opt-show-column-grand-totals", false);
  setChecked(h, "sheet-pivot-opt-allow-multiple-filters", true);
  setChecked(h, "sheet-pivot-opt-use-custom-lists", false);

  h.userClick(dlg.querySelector('[data-pivot-opt-tab="display"]'));
  await flushAsyncTurns(2);
  setChecked(h, "sheet-pivot-opt-show-expand-collapse", false);
  setChecked(h, "sheet-pivot-opt-classic-layout", true);
  setChecked(h, "sheet-pivot-opt-show-items-no-data-rows", true);
  setChecked(h, "sheet-pivot-opt-show-labels-no-field", false);
  byId(h, "sheet-pivot-opt-field-list-sort-ascending").checked = false;
  byId(h, "sheet-pivot-opt-field-list-sort-datasource").checked = true;
  byId(h, "sheet-pivot-opt-field-list-sort-datasource").dispatchEvent({ type: "change", bubbles: true });
  await flushAsyncTurns(2);

  h.userClick(dlg.querySelector('[data-pivot-opt-tab="print"]'));
  await flushAsyncTurns(2);
  setChecked(h, "sheet-pivot-opt-print-expand-collapse", true);
  setChecked(h, "sheet-pivot-opt-print-titles", true);

  h.userClick(dlg.querySelector('[data-pivot-opt-tab="data"]'));
  await flushAsyncTurns(2);
  setChecked(h, "sheet-pivot-opt-save-source-data", false);
  setChecked(h, "sheet-pivot-opt-refresh-on-open", false);
  setChecked(h, "sheet-pivot-opt-retain-deleted-items", true);
  setField(h, "sheet-pivot-opt-items-to-retain", "automatic");
  setChecked(h, "sheet-pivot-opt-enable-edit-in-value-area", true);

  h.userClick(dlg.querySelector('[data-pivot-opt-tab="alt"]'));
  await flushAsyncTurns(2);
  setField(h, "sheet-pivot-opt-alt-title", "지역 품목 요약");
  setField(h, "sheet-pivot-opt-alt-desc", "지역과 품목별 수량 합계입니다.");

  await confirm(h);
  assert.equal(dlg.open, false);
  const saved = storedPivot(h).options;
  assert.equal(saved.mergeLabels, true);
  assert.equal(saved.indent, 3);
  assert.equal(saved.filterAreaDisplay, "columnFirst");
  assert.equal(saved.filterFieldsPerColumn, 2);
  assert.equal(saved.showErrorValue, true);
  assert.equal(saved.errorValue, "ER&R");
  assert.equal(saved.showBlankCells, false);
  assert.equal(saved.blankCellValue, "-");
  assert.equal(saved.autoFitColumns, true);
  assert.equal(saved.preserveFormatting, false);
  assert.equal(saved.showRowGrandTotals, false);
  assert.equal(saved.showColumnGrandTotals, false);
  assert.equal(saved.allowMultipleFilters, true);
  assert.equal(saved.useCustomLists, false);
  assert.equal(saved.showExpandCollapse, false);
  assert.equal(saved.classicLayout, true);
  assert.equal(saved.showItemsNoDataRows, true);
  assert.equal(saved.showLabelsNoField, false);
  assert.equal(saved.fieldListSort, "dataSource");
  assert.equal(saved.printExpandCollapse, true);
  assert.equal(saved.printTitles, true);
  assert.equal(saved.saveSourceData, false);
  assert.equal(saved.refreshOnOpen, false);
  assert.equal(saved.retainDeletedItems, true);
  assert.equal(saved.itemsToRetain, "automatic");
  assert.equal(saved.enableEditInValueArea, true);
  assert.equal(saved.altTitle, "지역 품목 요약");
  assert.equal(saved.altDescription, "지역과 품목별 수량 합계입니다.");
  assert.equal("printRepeatRowLabels" in saved, false, "untouched defaults stay out of the compact object");

  // Reopen restores every tab from the stored options.
  dlg = await openOptions(h);
  assert.equal(byId(h, "sheet-pivot-opt-merge-labels").checked, true);
  assert.equal(byId(h, "sheet-pivot-opt-indent").value, "3");
  assert.equal(byId(h, "sheet-pivot-opt-filter-area-display").value, "columnFirst");
  assert.equal(byId(h, "sheet-pivot-opt-filter-fields-per-column").value, "2");
  assert.equal(byId(h, "sheet-pivot-opt-show-error-value").checked, true);
  assert.equal(byId(h, "sheet-pivot-opt-error-value").value, "ER&R");
  assert.equal(byId(h, "sheet-pivot-opt-show-blank-cells").checked, false);
  assert.equal(byId(h, "sheet-pivot-opt-blank-cell-value").disabled, true);
  assert.equal(byId(h, "sheet-pivot-opt-show-row-grand-totals").checked, false);
  assert.equal(byId(h, "sheet-pivot-opt-show-expand-collapse").checked, false);
  assert.equal(byId(h, "sheet-pivot-opt-field-list-sort-datasource").checked, true);
  assert.equal(byId(h, "sheet-pivot-opt-print-expand-collapse").checked, true);
  assert.equal(byId(h, "sheet-pivot-opt-save-source-data").checked, false);
  assert.equal(byId(h, "sheet-pivot-opt-items-to-retain").value, "automatic");
  assert.equal(byId(h, "sheet-pivot-opt-alt-title").value, "지역 품목 요약");

  // Cancel discards changed controls.
  setChecked(h, "sheet-pivot-opt-merge-labels", false);
  setField(h, "sheet-pivot-opt-alt-title", "버리기");
  await cancel(h);
  assert.deepEqual(storedPivot(h).options, saved);

  // A second save records one undo step; undo restores the previous option set.
  dlg = await openOptions(h);
  setChecked(h, "sheet-pivot-opt-print-repeat-row-labels", true);
  setField(h, "sheet-pivot-opt-indent", "4");
  await confirm(h);
  assert.equal(storedPivot(h).options.indent, 4);
  assert.equal(storedPivot(h).options.printRepeatRowLabels, true);
  h.sandbox.dispatchWindowKeydown({ key: "z", ctrlKey: true });
  await flushAsyncTurns(16);
  assert.equal(storedPivot(h).options.indent, 3);
  assert.equal("printRepeatRowLabels" in storedPivot(h).options, false);

  // Programmatic out-of-range numbers fall back to defaults; control characters reset text fields.
  dlg = await openOptions(h);
  setField(h, "sheet-pivot-opt-indent", "999");
  setField(h, "sheet-pivot-opt-filter-fields-per-column", "5000");
  setField(h, "sheet-pivot-opt-error-value", "a\u0001b");
  setField(h, "sheet-pivot-opt-alt-title", "제\u0001목");
  setField(h, "sheet-pivot-opt-alt-desc", "   ");
  await confirm(h);
  assert.equal(storedPivot(h).options.indent ?? 1, 1);
  assert.equal("indent" in storedPivot(h).options, false);
  assert.equal(storedPivot(h).options.filterFieldsPerColumn ?? 0, 0);
  assert.equal("filterFieldsPerColumn" in storedPivot(h).options, false);
  assert.equal(storedPivot(h).options.errorValue ?? "", "");
  assert.equal(storedPivot(h).options.altTitle, "");
  assert.equal(storedPivot(h).options.altDescription, "");
});

test("PD-1178 option tabs travel in the save payload and restore after file-open with layout metadata", async () => {
  const h = await openSheet();
  await loadFixture(h, SOURCE);
  seedPivots(h);
  let dlg = await openOptions(h);
  setChecked(h, "sheet-pivot-opt-merge-labels", true);
  setField(h, "sheet-pivot-opt-indent", "2");
  setField(h, "sheet-pivot-opt-filter-area-display", "columnFirst");
  h.userClick(dlg.querySelector('[data-pivot-opt-tab="totals"]'));
  await flushAsyncTurns(2);
  setChecked(h, "sheet-pivot-opt-show-row-grand-totals", false);
  h.userClick(dlg.querySelector('[data-pivot-opt-tab="data"]'));
  await flushAsyncTurns(2);
  setChecked(h, "sheet-pivot-opt-refresh-on-open", false);
  setChecked(h, "sheet-pivot-opt-retain-deleted-items", true);
  setField(h, "sheet-pivot-opt-items-to-retain", "max");
  await confirm(h);

  switchModule(h.document, "CONV");
  await flushAsyncTurns(4);
  byId(h, "conv-src-fmt").value = "xlsx";
  byId(h, "conv-dst-fmt").value = "xlsx";
  h.userClick(byId(h, "btn-run-convert"));
  await flushAsyncTurns(12);
  const saved = h.capturedConverts.at(-1);
  assert.ok(saved && Array.isArray(saved.sheets));
  const savedSheet = saved.sheets.find((s) => s.name === "Sheet1");
  assert.ok(savedSheet && Array.isArray(savedSheet.pivots));
  const payloadOptions = savedSheet.pivots[0].options;
  assert.equal(payloadOptions.mergeLabels, true);
  assert.equal(payloadOptions.indent, 2);
  assert.equal(payloadOptions.filterAreaDisplay, "columnFirst");
  assert.equal(payloadOptions.showRowGrandTotals, false);
  assert.equal(payloadOptions.refreshOnOpen, false);
  assert.equal(payloadOptions.retainDeletedItems, true);
  assert.equal(payloadOptions.itemsToRetain, "max");
  assert.equal("altTitle" in payloadOptions, true, "options payload keeps the two alt text keys");

  const h2 = await openSheet();
  await loadFixture(h2, { sheets: saved.sheets }, "피벗옵션왕복.xlsx");
  const restored = await openOptions(h2);
  assert.equal(byId(h2, "sheet-pivot-opt-merge-labels").checked, true);
  assert.equal(byId(h2, "sheet-pivot-opt-indent").value, "2");
  assert.equal(byId(h2, "sheet-pivot-opt-filter-area-display").value, "columnFirst");
  assert.equal(byId(h2, "sheet-pivot-opt-show-row-grand-totals").checked, false);
  assert.equal(byId(h2, "sheet-pivot-opt-refresh-on-open").checked, false);
  assert.equal(byId(h2, "sheet-pivot-opt-retain-deleted-items").checked, true);
  assert.equal(byId(h2, "sheet-pivot-opt-items-to-retain").value, "max");
  await cancel(h2);
  assert.equal(restored.open, false);
});

test("PD-1178 default layout dialog matches captured labels, persists fail-closed and resets", async () => {
  const storage = createMemoryStorage();
  const h = await openSheet({ localStorage: storage });
  const optionsDlg = await openSheetOptionsData(h);
  let dlg = await openLayoutDialog(h);

  assert.equal(byId(h, "sheet-opt-layout-title").textContent.trim(), "기본 레이아웃 편집");
  assert.deepEqual(
    [...dlg.querySelectorAll(".dialog-label")].map((el) => el.textContent.trim()),
    ["레이아웃 가져오기", "부분합", "총합계", "보고서 레이아웃", "빈 행", "피벗 테이블에 적용"],
  );
  assert.deepEqual(
    [...dlg.querySelectorAll(".dialog-checkbox > span")].map((el) => el.textContent.trim()),
    ["요약에 필터링된 항목 포함", "모든 항목 레이블 반복", "각 항목 다음에 빈 줄 삽입"],
  );
  const subtotalSel = byId(h, "sheet-opt-layout-subtotals");
  const grandSel = byId(h, "sheet-opt-layout-grand-totals");
  const reportSel = byId(h, "sheet-opt-layout-report-layout");
  assert.equal(subtotalSel.value, "top");
  assert.equal(grandSel.value, "rowsAndColumns");
  assert.equal(reportSel.value, "compact");
  assert.deepEqual([...subtotalSel.querySelectorAll("option")].map((o) => o.textContent), [
    "그룹 상단에 모든 부분합 표시",
    "그룹 하단에 모든 부분합 표시",
    "부분합 표시 안 함",
  ]);
  assert.deepEqual([...grandSel.querySelectorAll("option")].map((o) => o.textContent), [
    "행 및 열에 대해 켜기",
    "행에 대해서만 켜기",
    "열에 대해서만 켜기",
    "행 및 열에 대해 끄기",
  ]);
  assert.deepEqual([...reportSel.querySelectorAll("option")].map((o) => o.textContent), [
    "압축 형식으로 표시",
    "개요 형식으로 표시",
    "테이블 형식으로 표시",
  ]);
  assert.equal(byId(h, "sheet-opt-layout-import-range").value, "A1");
  assert.ok(dlg.querySelector('[data-icon="sheet-refedit"], .dialog-refedit-btn .eo-icon'));
  assert.equal(byId(h, "btn-sheet-opt-layout-import").textContent.trim(), "가져오기");
  assert.equal(byId(h, "btn-sheet-opt-layout-pivot-options").textContent.trim(), "피벗 테이블 옵션…");
  assert.equal(byId(h, "btn-sheet-opt-layout-reset").textContent.trim(), "기본값으로 다시 설정");
  const footer = [...dlg.querySelectorAll(".dialog-footer .dialog-btn")].map((b) => b.textContent.trim());
  assert.deepEqual(footer, ["기본값으로 다시 설정", "취소", "확인"]);

  setField(h, "sheet-opt-layout-subtotals", "bottom");
  setChecked(h, "sheet-opt-layout-include-filtered", true);
  setField(h, "sheet-opt-layout-grand-totals", "columns");
  setField(h, "sheet-opt-layout-report-layout", "outline");
  setChecked(h, "sheet-opt-layout-repeat-labels", true);
  setChecked(h, "sheet-opt-layout-blank-rows", true);
  h.userClick(byId(h, "btn-sheet-opt-layout-ok"));
  await flushAsyncTurns(4);
  assert.equal(dlg.open, false);
  assert.equal(optionsDlg.open, true, "options dialog stays open under the subdialog");
  h.userClick(byId(h, "btn-sheet-opt-ok"));
  await flushAsyncTurns(8);
  assert.equal(optionsDlg.open, false);

  const stored = JSON.parse(storage.getItem("consorsoffice.sheet-options"));
  assert.equal(stored.pivotDefaultSubtotals, "bottom");
  assert.equal(stored.pivotDefaultIncludeFiltered, true);
  assert.equal(stored.pivotDefaultGrandTotals, "columns");
  assert.equal(stored.pivotDefaultReportLayout, "outline");
  assert.equal(stored.pivotDefaultRepeatLabels, true);
  assert.equal(stored.pivotDefaultBlankRows, true);
  const root = h.document.documentElement;
  assert.equal(root.dataset.eoDataPivotLayoutSubtotals, "bottom");
  assert.equal(root.dataset.eoDataPivotLayoutIncludeFiltered, "true");
  assert.equal(root.dataset.eoDataPivotLayoutGrandTotals, "columns");
  assert.equal(root.dataset.eoDataPivotLayoutReportLayout, "outline");
  const api = h.host.__CONSORSOFFICE_OFFICE_OPTIONS__;
  assert.deepEqual(api.sheetDataPivotLayout(), {
    subtotals: "bottom",
    includeFiltered: true,
    grandTotals: "columns",
    reportLayout: "outline",
    repeatLabels: true,
    blankRows: true,
  });

  // Reopen restores the saved layout; cancel keeps the stored draft.
  await openSheetOptionsData(h);
  dlg = await openLayoutDialog(h);
  assert.equal(byId(h, "sheet-opt-layout-subtotals").value, "bottom");
  assert.equal(byId(h, "sheet-opt-layout-include-filtered").checked, true);
  setField(h, "sheet-opt-layout-subtotals", "none");
  h.userClick(dlg.querySelector(".dialog-footer [data-dialog-close]"));
  await flushAsyncTurns(3);
  assert.equal(dlg.open, false);
  dlg = await openLayoutDialog(h);
  assert.equal(byId(h, "sheet-opt-layout-subtotals").value, "bottom");

  // Reset inside the dialog then cancel discards the reset preview.
  h.userClick(byId(h, "btn-sheet-opt-layout-reset"));
  await flushAsyncTurns(2);
  assert.equal(byId(h, "sheet-opt-layout-subtotals").value, "top");
  assert.match(byId(h, "sheet-opt-layout-status").textContent, /기본값/);
  h.userClick(dlg.querySelector(".dialog-footer [data-dialog-close]"));
  await flushAsyncTurns(3);
  dlg = await openLayoutDialog(h);
  assert.equal(byId(h, "sheet-opt-layout-subtotals").value, "bottom");

  // Reset + OK then cancel the main dialog keeps the earlier confirmed selection.
  h.userClick(byId(h, "btn-sheet-opt-layout-reset"));
  await flushAsyncTurns(2);
  h.userClick(byId(h, "btn-sheet-opt-layout-ok"));
  await flushAsyncTurns(4);
  h.userClick(optionsDlg.querySelector(".dialog-footer [data-dialog-close]"));
  await flushAsyncTurns(4);
  assert.equal(JSON.parse(storage.getItem("consorsoffice.sheet-options")).pivotDefaultSubtotals, "bottom");
});

test("PD-1178 default layout import reads a pivot, new pivots use saved layout, and malformed storage falls back", async () => {
  const h = await openSheet();
  await loadFixture(h, SOURCE);
  await openSheetOptionsData(h);
  let dlg = await openLayoutDialog(h);

  setField(h, "sheet-opt-layout-import-range", "not-a-cell");
  h.userClick(byId(h, "btn-sheet-opt-layout-import"));
  await flushAsyncTurns(2);
  assert.match(byId(h, "sheet-opt-layout-status").textContent, /올바르지 않습니다/);

  setField(h, "sheet-opt-layout-import-range", "A1");
  h.userClick(byId(h, "btn-sheet-opt-layout-import"));
  await flushAsyncTurns(2);
  assert.equal(byId(h, "sheet-opt-layout-status").textContent, "선택한 셀에 피벗 테이블이 없습니다.");

  seedPivots(h, [
    pivotRecord({
      location: "E1:G6",
      layout: {
        subtotals: "none",
        includeFiltered: true,
        grandTotals: "rows",
        reportLayout: "tabular",
        repeatLabels: true,
        blankRows: true,
      },
    }),
  ]);
  setField(h, "sheet-opt-layout-import-range", "E1");
  h.userClick(byId(h, "btn-sheet-opt-layout-import"));
  await flushAsyncTurns(2);
  assert.match(byId(h, "sheet-opt-layout-status").textContent, /피벗 테이블 '피벗 테이블1'의 레이아웃을 가져왔습니다/);
  assert.equal(byId(h, "sheet-opt-layout-subtotals").value, "none");
  assert.equal(byId(h, "sheet-opt-layout-grand-totals").value, "rows");
  assert.equal(byId(h, "sheet-opt-layout-report-layout").value, "tabular");
  assert.equal(byId(h, "sheet-opt-layout-blank-rows").checked, true);

  // The refedit button fills the current selection.
  cell(h.document, "E1").focus();
  await flushAsyncTurns(2);
  h.userClick(byId(h, "btn-sheet-opt-layout-import-ref"));
  await flushAsyncTurns(2);
  assert.equal(byId(h, "sheet-opt-layout-import-range").value, "E1");

  // The pivot options button opens the pivot table options dialog for the selected pivot.
  h.userClick(byId(h, "btn-sheet-opt-layout-pivot-options"));
  await flushAsyncTurns(6);
  assert.equal(byId(h, "sheet-pivot-options-dialog").open, true);
  h.userClick(h.document.querySelector("#sheet-pivot-options-dialog .dialog-footer [data-dialog-close]"));
  await flushAsyncTurns(4);

  h.userClick(byId(h, "btn-sheet-opt-layout-reset"));
  await flushAsyncTurns(2);
  setField(h, "sheet-opt-layout-subtotals", "none");
  setField(h, "sheet-opt-layout-grand-totals", "off");
  setField(h, "sheet-opt-layout-report-layout", "tabular");
  setChecked(h, "sheet-opt-layout-blank-rows", true);
  h.userClick(byId(h, "btn-sheet-opt-layout-ok"));
  await flushAsyncTurns(4);
  h.userClick(byId(h, "btn-sheet-opt-ok"));
  await flushAsyncTurns(8);

  // New pivots use the saved default layout and record it on the pivot entry.
  await openDemoWorkbook(h.document);
  switchModule(h.document, "SHEET");
  await flushAsyncTurns(6);
  for (const [ref, raw] of [
    ["A1", "지역"], ["B1", "월"], ["C1", "수량"],
    ["A2", "서울"], ["B2", "7월"], ["C2", "10"],
    ["A3", "서울"], ["B3", "8월"], ["C3", "20"],
    ["A4", "부산"], ["B4", "7월"], ["C4", "5"],
    ["A5", "부산"], ["B5", "8월"], ["C5", "15"],
  ]) {
    const td = cell(h.document, ref);
    td.textContent = raw;
    td.dispatchEvent({ type: "input", target: td });
  }
  cell(h.document, "A1").focus();
  await flushAsyncTurns(2);
  h.userClick(commandItem(h.document, "sheet-mod-pivot"));
  await flushAsyncTurns(4);
  assert.equal(byId(h, "sheet-pivot-dialog").open, true);
  setField(h, "sheet-pivot-range", "A1:C5");
  await flushAsyncTurns(4);
  setField(h, "sheet-pivot-row-select", "0");
  setField(h, "sheet-pivot-col-select", "1");
  setField(h, "sheet-pivot-value-select", "2");
  h.userClick(byId(h, "btn-sheet-pivot-apply"));
  await flushAsyncTurns(16);
  const created = h.host.__CONSORSOFFICE_SHEET_LAYOUT__.pivotsOf("피벗1");
  assert.equal(created.length, 1, byId(h, "sheet-pivot-status")?.textContent?.trim() || "pivot not created");
  assert.deepEqual(created[0].layout, {
    subtotals: "none",
    includeFiltered: false,
    grandTotals: "off",
    reportLayout: "tabular",
    repeatLabels: false,
    blankRows: true,
  });
  assert.equal(created[0].location, "A1:C4");
  assert.equal(cell(h.document, "A1").textContent, "지역");
  assert.equal(cell(h.document, "B1").textContent, "7월");
  assert.equal(cell(h.document, "A2").textContent, "서울");
  assert.equal(cell(h.document, "A3").textContent, "");
  assert.equal(cell(h.document, "A4").textContent, "부산");
  assert.equal([...h.document.querySelectorAll("#pane-sheet td[data-cell]")].some((td) => td.textContent === "합계"), false);

  // Malformed stored layout values fall back to defaults.
  const bad = await openSheet({
    localStorage: createMemoryStorage({
      "consorsoffice.sheet-options": JSON.stringify({
        pivotDefaultSubtotals: "bogus",
        pivotDefaultGrandTotals: 7,
        pivotDefaultReportLayout: "nope",
        pivotDefaultIncludeFiltered: "yes",
        pivotDefaultRepeatLabels: 1,
        pivotDefaultBlankRows: "true",
      }),
    }),
  });
  await openSheetOptionsData(bad);
  const badDlg = await openLayoutDialog(bad);
  assert.equal(byId(bad, "sheet-opt-layout-subtotals").value, "top");
  assert.equal(byId(bad, "sheet-opt-layout-grand-totals").value, "rowsAndColumns");
  assert.equal(byId(bad, "sheet-opt-layout-report-layout").value, "compact");
  assert.equal(byId(bad, "sheet-opt-layout-include-filtered").checked, false);
  assert.equal(byId(bad, "sheet-opt-layout-repeat-labels").checked, false);
  assert.equal(byId(bad, "sheet-opt-layout-blank-rows").checked, false);
  h.userClick(badDlg.querySelector(".dialog-footer [data-dialog-close]"));
  await flushAsyncTurns(2);
});

test("PD-1178 layout audits register every pivot options tab and the default layout dialog", () => {
  const dialogs = fs.readFileSync(path.join(REPO, "scripts/webkit-dom/dialogs.mjs"), "utf8");
  for (const tab of ["layout", "totals", "display", "print", "data", "alt"]) {
    assert.match(dialogs, new RegExp(`data-pivot-opt-tab="${tab}"`), tab);
  }
  assert.match(dialogs, /피벗 테이블 옵션 레이아웃 및 서식/);
  assert.match(dialogs, /피벗 테이블 옵션 요약 및 필터/);
  assert.match(dialogs, /피벗 테이블 옵션 표시/);
  assert.match(dialogs, /피벗 테이블 옵션 인쇄/);
  assert.match(dialogs, /피벗 테이블 옵션 데이터/);
  assert.match(dialogs, /피벗 테이블 옵션 대체 텍스트/);
  assert.match(dialogs, /기본 레이아웃 편집/);
  assert.match(dialogs, /"sheet-opt-default-layout-dialog"/);
  const weights = JSON.parse(fs.readFileSync(path.join(REPO, "scripts/node-test-weights.json"), "utf8"));
  assert.ok(Number.isFinite(weights["test-webui-sheet-pivot-options-tabs-pd1178.mjs"]));
});
