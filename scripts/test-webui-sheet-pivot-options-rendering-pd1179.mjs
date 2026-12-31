import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createWebUiDom, createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { commandItem, switchModule } from "./test-support/modules.mjs";
import { demoHtml, openDemoWorkbook } from "./test-support/demo-fixtures.mjs";

// PD-1179: 피벗 테이블 옵션 저장 전용 12종의 렌더링·상호작용 배선, 기본 레이아웃의 기존 피벗 적용과
// 실행 취소 한 단계, XLSX 네이티브 옵션 상호 운용의 UI 경로.

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const byId = (h, id) => h.document.getElementById(id);
const cell = (d, ref) => d.querySelector(`#pane-sheet td[data-cell="${ref}"]`);
const pivotBox = (h, name = "피벗 테이블1") => {
  const p = h.host.__CONSORSOFFICE_SHEET_LAYOUT__.pivotsOf("Sheet1").find((x) => x.name === name);
  return p ? h.host.__CONSORSOFFICE_SHEET_LAYOUT__.pivotBox(p) : null;
};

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
  const h = await createWorkspaceHarness({
    transformHtml: demoHtml,
    testIpc: async (command, payload) => offline[command](payload),
  });
  await openDemoWorkbook(h.document);
  switchModule(h.document, "SHEET");
  await flushAsyncTurns(6);
  return h;
}

async function loadFixture(h, model, fileName = "피벗옵션렌더링.xlsx") {
  const bytes = new TextEncoder().encode("EOFIXTURE:" + JSON.stringify(model));
  const res = await h.host.__CONSORSOFFICE_WORKSPACE_API__.openDocumentFromBytes(fileName, bytes);
  await flushAsyncTurns(12);
  assert.equal(res.ok, true);
}

function seedPivot(h, extra = {}, list = null) {
  h.host.__CONSORSOFFICE_SHEET_LAYOUT__.setPivots("Sheet1", list || [pivotRecord(extra)]);
}

async function renderPivot(h, patch = {}, name = "피벗 테이블1") {
  const ok = await h.host.__CONSORSOFFICE_SHEET_PIVOT__.updatePivotOptions("Sheet1", name, patch, "");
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

const storedPivot = (h, name = "피벗 테이블1") =>
  h.host.__CONSORSOFFICE_SHEET_LAYOUT__.pivotsOf("Sheet1").find((p) => p.name === name);

test("PD-1179 report filter area display and fields-per-column move the filter block and pivot box", async () => {
  const h = await openSheet();
  await loadFixture(h, SOURCE);
  seedPivot(h, { filterFields: [4, 2], rowFields: [0], colFields: [] });
  await renderPivot(h, {});

  // rowFirst with default 0 stacks the two filter fields down one column pair.
  assert.equal(cell(h.document, "G1").textContent, "구분");
  assert.equal(cell(h.document, "H1").textContent, "(모두)");
  assert.equal(cell(h.document, "G2").textContent, "월");
  assert.equal(cell(h.document, "H2").textContent, "(모두)");
  assert.equal(cell(h.document, "G3").textContent, "");
  assert.equal(cell(h.document, "G4").textContent, "지역");
  assert.equal(cell(h.document, "G5").textContent, "서울");
  assert.equal(cell(h.document, "H5").textContent, "30");

  // columnFirst with default 0 lays the filters side by side on one row.
  let dlg = await openOptions(h);
  setField(h, "sheet-pivot-opt-filter-area-display", "columnFirst");
  await okOptions(h);
  assert.equal(cell(h.document, "G1").textContent, "구분");
  assert.equal(cell(h.document, "H1").textContent, "(모두)");
  assert.equal(cell(h.document, "I1").textContent, "월");
  assert.equal(cell(h.document, "J1").textContent, "(모두)");
  assert.equal(cell(h.document, "G2").textContent, "");
  assert.equal(cell(h.document, "G3").textContent, "지역");
  assert.equal(cell(h.document, "G4").textContent, "서울");
  assert.equal(cell(h.document, "H4").textContent, "30");
  assert.equal(pivotBox(h).c2, 10, "box width covers the side-by-side filter area through column J");

  // rowFirst with one filter per column wraps the second filter into the next column pair.
  dlg = await openOptions(h);
  setField(h, "sheet-pivot-opt-filter-area-display", "rowFirst");
  setField(h, "sheet-pivot-opt-filter-fields-per-column", "1");
  await okOptions(h);
  assert.equal(cell(h.document, "G1").textContent, "구분");
  assert.equal(cell(h.document, "I1").textContent, "월");
  assert.equal(cell(h.document, "G2").textContent, "");
  assert.equal(cell(h.document, "G3").textContent, "지역");
  assert.equal(cell(h.document, "H3").textContent, "합계: 수량");
  assert.equal(storedPivot(h).options.filterFieldsPerColumn, 1);
});

test("PD-1179 compact row label indent renders the stored indent width and marks the cell", async () => {
  const h = await openSheet();
  await loadFixture(h, SOURCE);
  seedPivot(h, { rowFields: [0, 1] });
  await renderPivot(h, {});

  const labelCell = () => cell(h.document, "G3");
  assert.equal(labelCell().textContent, "서울   사과");
  assert.equal(labelCell().classList.contains("pivot-indent"), true);

  let dlg = await openOptions(h);
  setField(h, "sheet-pivot-opt-indent", "3");
  await okOptions(h);
  assert.equal(labelCell().textContent, "서울       사과");

  dlg = await openOptions(h);
  setField(h, "sheet-pivot-opt-indent", "0");
  await okOptions(h);
  assert.equal(labelCell().textContent, "서울 사과");
  assert.equal(labelCell().classList.contains("pivot-indent"), false);
});

test("PD-1179 allowMultipleFilters keeps and AND-combines duplicate field filters only when on", async () => {
  const duplicate = [
    { col: 1, values: ["사과"], blank: false },
    { col: 1, values: ["사과", "배"], blank: false },
  ];
  {
    const h = await openSheet();
    await loadFixture(h, SOURCE);
    seedPivot(h, { rowFields: [0], filters: duplicate, options: { allowMultipleFilters: true } });
    await renderPivot(h, {});
    // AND of {사과} and {사과,배} leaves only 사과: 서울 10, 부산 30.
    assert.equal(cell(h.document, "G2").textContent, "서울");
    assert.equal(cell(h.document, "H2").textContent, "10");
    assert.equal(cell(h.document, "G3").textContent, "부산");
    assert.equal(cell(h.document, "H3").textContent, "30");
  }
  {
    const h = await openSheet();
    await loadFixture(h, SOURCE);
    seedPivot(h, { rowFields: [0], filters: duplicate, options: { allowMultipleFilters: true } });
    await renderPivot(h, {});
    // Turning the option off collapses the two conditions to the last one: 사과 + 배 = 30 for 서울.
    const dlg = await openOptions(h);
    await showTab(h, dlg, "totals");
    setChecked(h, "sheet-pivot-opt-allow-multiple-filters", false);
    await okOptions(h);
    assert.equal(storedPivot(h).filters.length, 1);
    assert.deepEqual(storedPivot(h).filters[0].values, ["사과", "배"]);
    assert.equal(cell(h.document, "G2").textContent, "서울");
    assert.equal(cell(h.document, "H2").textContent, "30");
    assert.equal(cell(h.document, "G3").textContent, "부산");
    assert.equal(cell(h.document, "H3").textContent, "30");
  }
});

test("PD-1179 useCustomLists orders month items by the custom list and encounter order when off", async () => {
  const h = await openSheet();
  await loadFixture(h, SOURCE);
  seedPivot(h, { rowFields: [2] });
  await renderPivot(h, {});
  // Source encounter order is 8월 then 7월; the built-in month list orders 7월 first.
  assert.equal(cell(h.document, "G2").textContent, "7월");
  assert.equal(cell(h.document, "H2").textContent, "70");
  assert.equal(cell(h.document, "G3").textContent, "8월");
  assert.equal(cell(h.document, "H3").textContent, "30");

  let dlg = await openOptions(h);
  await showTab(h, dlg, "totals");
  setChecked(h, "sheet-pivot-opt-use-custom-lists", false);
  await okOptions(h);
  assert.equal(cell(h.document, "G2").textContent, "8월");
  assert.equal(cell(h.document, "H2").textContent, "30");
  assert.equal(cell(h.document, "G3").textContent, "7월");
  assert.equal(cell(h.document, "H3").textContent, "70");

  dlg = await openOptions(h);
  await showTab(h, dlg, "totals");
  setChecked(h, "sheet-pivot-opt-use-custom-lists", true);
  await okOptions(h);
  assert.equal(cell(h.document, "G2").textContent, "7월");
  assert.equal(cell(h.document, "H2").textContent, "70");
});

test("PD-1179 contextual tooltips and property tooltips decorate pivot value cells and switch off", async () => {
  const h = await openSheet();
  await loadFixture(h, SOURCE);
  seedPivot(h, { rowFields: [0], colFields: [2] });
  await renderPivot(h, {});
  assert.equal(cell(h.document, "H1").textContent, "7월");
  assert.equal(cell(h.document, "I1").textContent, "8월");
  assert.equal(cell(h.document, "I2").textContent, "30");
  assert.equal(cell(h.document, "I2").getAttribute("title"), "지역: 서울, 월: 8월 · 합계: 수량 = 30");
  assert.equal(cell(h.document, "G2").hasAttribute("title"), false, "row label has no context tooltip");

  let dlg = await openOptions(h);
  await showTab(h, dlg, "display");
  setChecked(h, "sheet-pivot-opt-show-properties-in-tooltips", false);
  await okOptions(h);
  assert.equal(cell(h.document, "I2").getAttribute("title"), "합계: 수량 = 30");

  dlg = await openOptions(h);
  await showTab(h, dlg, "display");
  setChecked(h, "sheet-pivot-opt-show-contextual-tooltips", false);
  await okOptions(h);
  assert.equal(cell(h.document, "I2").hasAttribute("title"), false);
});

test("PD-1179 showFieldCaptions hides field captions and keeps item labels and values", async () => {
  const h = await openSheet();
  await loadFixture(h, SOURCE);
  seedPivot(h, { rowFields: [0], filterFields: [4] });
  await renderPivot(h, {});
  assert.equal(cell(h.document, "G1").textContent, "구분");
  assert.equal(cell(h.document, "G3").textContent, "지역");
  assert.equal(cell(h.document, "H3").textContent, "합계: 수량");
  assert.equal(cell(h.document, "G4").textContent, "서울");
  assert.equal(cell(h.document, "H4").textContent, "30");

  let dlg = await openOptions(h);
  await showTab(h, dlg, "display");
  setChecked(h, "sheet-pivot-opt-show-field-captions", false);
  await okOptions(h);
  assert.equal(cell(h.document, "G1").textContent, "");
  assert.equal(cell(h.document, "H1").textContent, "(모두)");
  assert.equal(cell(h.document, "G3").textContent, "");
  assert.equal(cell(h.document, "H3").textContent, "");
  assert.equal(cell(h.document, "G4").textContent, "서울");
  assert.equal(cell(h.document, "H4").textContent, "30");

  dlg = await openOptions(h);
  await showTab(h, dlg, "display");
  setChecked(h, "sheet-pivot-opt-show-field-captions", true);
  await okOptions(h);
  assert.equal(cell(h.document, "G3").textContent, "지역");
  assert.equal(cell(h.document, "H3").textContent, "합계: 수량");
});

test("PD-1179 showItemsNoDataRows adds filtered-out row items with zero values and removes them when off", async () => {
  const h = await openSheet();
  await loadFixture(h, SOURCE);
  seedPivot(h, { rowFields: [0, 1], filters: [{ col: 1, values: ["사과"], blank: false }] });
  await renderPivot(h, {});
  const labels = () => [...h.document.querySelectorAll("#pane-sheet td[data-cell]")].filter((td) => /^G\d+$/.test(td.dataset.cell));
  assert.deepEqual(labels().map((td) => td.textContent).filter(Boolean), ["행 레이블", "서울 합계", "서울   사과", "부산 합계", "부산", "합계"]);

  let dlg = await openOptions(h);
  await showTab(h, dlg, "display");
  setChecked(h, "sheet-pivot-opt-show-items-no-data-rows", true);
  await okOptions(h);
  const withNoData = labels().map((td) => td.textContent).filter(Boolean);
  assert.ok(withNoData.includes("서울   배"), withNoData.join(" | "));
  assert.ok(withNoData.includes("서울   포도"));
  assert.ok(withNoData.includes("부산   배"));
  const seoulPearRow = labels().find((td) => td.textContent === "서울   배");
  assert.equal(cell(h.document, "H" + seoulPearRow.dataset.cell.slice(1)).textContent, "0");
  assert.equal(storedPivot(h).options.showItemsNoDataRows, true);

  dlg = await openOptions(h);
  await showTab(h, dlg, "display");
  setChecked(h, "sheet-pivot-opt-show-items-no-data-rows", false);
  await okOptions(h);
  assert.deepEqual(labels().map((td) => td.textContent).filter(Boolean), ["행 레이블", "서울 합계", "서울   사과", "부산 합계", "부산", "합계"]);
});

test("PD-1179 showItemsNoDataColumns adds filtered-out column items and removes them when off", async () => {
  const h = await openSheet();
  await loadFixture(h, SOURCE);
  seedPivot(h, { rowFields: [0], colFields: [2], filters: [{ col: 2, values: ["7월"], blank: false }] });
  await renderPivot(h, {});
  assert.equal(cell(h.document, "H1").textContent, "7월");
  assert.equal(cell(h.document, "I1").textContent, "합계");
  assert.equal(cell(h.document, "G2").textContent, "부산");
  assert.equal(cell(h.document, "H2").textContent, "30");

  let dlg = await openOptions(h);
  await showTab(h, dlg, "display");
  setChecked(h, "sheet-pivot-opt-show-items-no-data-columns", true);
  await okOptions(h);
  // Custom lists sort 7월 before 8월 even though 8월 is appended as a no-data item.
  assert.equal(cell(h.document, "H1").textContent, "7월");
  assert.equal(cell(h.document, "I1").textContent, "8월");
  assert.equal(cell(h.document, "J1").textContent, "합계");
  assert.equal(cell(h.document, "G2").textContent, "부산");
  assert.equal(cell(h.document, "H2").textContent, "30");
  assert.equal(cell(h.document, "I2").textContent, "0");
  assert.equal(cell(h.document, "J2").textContent, "30");
  assert.equal(storedPivot(h).options.showItemsNoDataColumns, true);

  dlg = await openOptions(h);
  await showTab(h, dlg, "display");
  setChecked(h, "sheet-pivot-opt-show-items-no-data-columns", false);
  await okOptions(h);
  assert.equal(cell(h.document, "I1").textContent, "합계");
  assert.equal(cell(h.document, "J1").textContent, "");
  assert.equal(cell(h.document, "H1").textContent, "7월");
});

test("PD-1179 fieldListSort orders the edit-dialog field lists while keeping source column values", async () => {
  const h = await openSheet();
  await loadFixture(h, SOURCE);
  seedPivot(h, { options: { fieldListSort: "dataSource" } });
  await renderPivot(h, {});

  const openSource = async () => {
    cell(h.document, "G1").focus();
    await flushAsyncTurns(2);
    h.userClick(h.document.querySelector('#sheet-pivot-bar [data-pivot-act="source"]'));
    await flushAsyncTurns(6);
    assert.equal(byId(h, "sheet-pivot-dialog").open, true);
    const sel = byId(h, "sheet-pivot-row-select");
    return [...sel.querySelectorAll("option")].map((o) => [o.textContent, o.value]);
  };
  const sourceOrder = await openSource();
  assert.deepEqual(sourceOrder, [["지역", "0"], ["품목", "1"], ["월", "2"], ["수량", "3"], ["구분", "4"]]);
  assert.equal(byId(h, "sheet-pivot-row-select").value, "0");
  h.userClick(h.document.querySelector("#sheet-pivot-dialog .dialog-footer [data-dialog-close]"));
  await flushAsyncTurns(4);

  const dlg = await openOptions(h);
  await showTab(h, dlg, "display");
  byId(h, "sheet-pivot-opt-field-list-sort-ascending").checked = true;
  byId(h, "sheet-pivot-opt-field-list-sort-datasource").checked = false;
  byId(h, "sheet-pivot-opt-field-list-sort-ascending").dispatchEvent({ type: "change", bubbles: true });
  await flushAsyncTurns(2);
  await okOptions(h);
  assert.equal(storedPivot(h).options.fieldListSort ?? "ascending", "ascending");

  const collator = new Intl.Collator("ko");
  const sorted = await openSource();
  assert.deepEqual(sorted, [["지역", "0"], ["구분", "4"], ["수량", "3"], ["월", "2"], ["품목", "1"]].sort((a, b) => collator.compare(a[0], b[0])));
  assert.equal(byId(h, "sheet-pivot-row-select").value, "0");
});

test("PD-1179 enableShowDetails drills down on double click and refuses when switched off", async () => {
  const h = await openSheet();
  await loadFixture(h, SOURCE);
  seedPivot(h, { rowFields: [0] });
  await renderPivot(h, {});
  assert.equal(cell(h.document, "G2").textContent, "서울");
  assert.equal(cell(h.document, "H2").textContent, "30");

  const valueTd = cell(h.document, "H2");
  valueTd.dispatchEvent({ type: "dblclick", bubbles: true, target: valueTd });
  await flushAsyncTurns(14);
  assert.ok(h.document.querySelector('#sheet-tab-bar .sheet-tab-btn[data-sheet-tab="상세1"]'), "detail sheet added");
  assert.equal(cell(h.document, "A1").textContent, "지역");
  assert.equal(cell(h.document, "B1").textContent, "품목");
  assert.equal(cell(h.document, "A2").textContent, "서울");
  assert.equal(cell(h.document, "B2").textContent, "사과");
  assert.equal(cell(h.document, "A3").textContent, "서울");
  assert.equal(cell(h.document, "B3").textContent, "배");
  assert.equal(cell(h.document, "A4").textContent, "");

  await switchTab(h, "Sheet1");
  cell(h.document, "G1").focus();
  await flushAsyncTurns(2);
  const dlg = await openOptions(h);
  await showTab(h, dlg, "data");
  setChecked(h, "sheet-pivot-opt-enable-show-details", false);
  await okOptions(h);
  const busanTd = cell(h.document, "H3");
  assert.equal(busanTd.textContent, "30");
  busanTd.dispatchEvent({ type: "dblclick", bubbles: true, target: busanTd });
  await flushAsyncTurns(14);
  assert.equal(h.document.querySelector('#sheet-tab-bar .sheet-tab-btn[data-sheet-tab="상세2"]'), null);
});

test("PD-1179 default layout dialog applies to a selected existing pivot in one undo step", async () => {
  const h = await openSheet();
  await loadFixture(h, SOURCE);
  seedPivot(h, {}, [
    pivotRecord({ location: "G1:M20" }),
    pivotRecord({ name: "피벗 테이블2", location: "N1:T20" }),
  ]);
  await renderPivot(h, {}, "피벗 테이블1");
  await renderPivot(h, {}, "피벗 테이블2");
  assert.equal(cell(h.document, "G5").textContent, "합계");
  assert.equal(cell(h.document, "N5").textContent, "합계");
  assert.equal(cell(h.document, "O2").textContent, "30");

  const optionsDlg = await openSheetOptionsData(h);
  const dlg = await openLayoutDialog(h);
  assert.deepEqual(
    [...byId(h, "sheet-opt-layout-apply-target").querySelectorAll("option")].map((o) => o.textContent),
    ["피벗 테이블1 (Sheet1)", "피벗 테이블2 (Sheet1)", "모든 피벗 테이블"]
  );
  setField(h, "sheet-opt-layout-apply-target", JSON.stringify(["Sheet1", "피벗 테이블2"]));
  setField(h, "sheet-opt-layout-grand-totals", "off");
  setField(h, "sheet-opt-layout-report-layout", "tabular");
  setChecked(h, "sheet-opt-layout-blank-rows", true);
  h.userClick(byId(h, "btn-sheet-opt-layout-apply"));
  await flushAsyncTurns(16);
  assert.equal(byId(h, "sheet-opt-layout-status").textContent, "피벗 테이블 '피벗 테이블2'에 레이아웃을 적용했습니다.");
  assert.equal(dlg.open, true, "layout dialog stays open after applying");
  assert.deepEqual(storedPivot(h, "피벗 테이블2").layout, {
    subtotals: "top",
    includeFiltered: false,
    grandTotals: "off",
    reportLayout: "tabular",
    repeatLabels: false,
    blankRows: true,
  });
  assert.equal(storedPivot(h, "피벗 테이블1").layout, undefined, "unselected pivot keeps its layout");
  assert.equal(cell(h.document, "N5").textContent, "", "grand total row removed on the applied pivot");
  assert.equal(cell(h.document, "N3").textContent, "", "blank row inserted after 서울");
  assert.equal(cell(h.document, "N4").textContent, "부산");
  assert.equal(cell(h.document, "G5").textContent, "합계", "other pivot is untouched");

  h.userClick(dlg.querySelector(".dialog-footer [data-dialog-close]"));
  await flushAsyncTurns(3);
  h.userClick(optionsDlg.querySelector(".dialog-footer [data-dialog-close]"));
  await flushAsyncTurns(4);

  h.sandbox.dispatchWindowKeydown({ key: "z", ctrlKey: true });
  await flushAsyncTurns(18);
  assert.equal(storedPivot(h, "피벗 테이블2").layout, undefined, "one undo step restores the pivot layout");
  assert.equal(cell(h.document, "N5").textContent, "합계");
  assert.equal(cell(h.document, "O2").textContent, "30");
});
