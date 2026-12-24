import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { loadUiModule } from "./test-support/load-ui-module.mjs";
import { makeFixtureFile, pickFile } from "./test-support/fixture-files.mjs";
import { switchModule, studioItem } from "./test-support/modules.mjs";
import { fakeFilterEngine } from "./test-support/fake-filter-engine.mjs";

// SHEET filter/sort contract (PD-899): condition boundaries, damaged input, hidden rows, header state,
// save/restore, sheet and module switch isolation, and documentation/notice cross references.

const UI = (name) => fileURLToPath(new URL("../crates/consorsoffice-app/ui/" + name, import.meta.url));
const ROOT = (rel) => fileURLToPath(new URL("../" + rel, import.meta.url));
const filterCore = loadUiModule(UI("sheet-filter.js"), {}).__CONSORSOFFICE_SHEET_FILTER_CORE__;
const adv = loadUiModule(UI("sheet-adv-filter.js"), {}).__CONSORSOFFICE_SHEET_ADV_FILTER__;
const sortCore = loadUiModule(UI("sheet-sort.js"), {
  __CONSORSOFFICE_SHEET_UTILS__: { normalizeFormattedNumericCell: (v) => String(v ?? "").trim().replaceAll(",", "") },
}).__CONSORSOFFICE_SHEET_SORT_CORE__;

test("filter conditions reject empty values, out-of-range counts and damaged stored forms without throwing", () => {
  assert.deepEqual(filterCore.toForm({ op: "notEqual", text: "" }), { op: "notEmpty", text: "" });
  assert.deepEqual(filterCore.toForm({ op: "notEqual", text: " " }), { op: "notEmpty", text: "" });
  assert.deepEqual(filterCore.toForm(null), { op: "none", text: "" });
  assert.deepEqual(filterCore.toForm({ op: "greaterThan", text: 5 }), { op: "greaterThan", text: "5" });
  // Every one-parameter operator refuses an empty text; a 255-character pattern is allowed and 256 is not.
  for (const op of ["equals", "notEquals", "greaterThan", "greaterThanOrEqual", "lessThan", "lessThanOrEqual", "contains", "notContains", "startsWith", "endsWith"]) {
    assert.equal(filterCore.criteriaFromForms(true, [{ op, text: "" }, { op: "none", text: "" }]).error, "값 필요", op);
  }
  assert.deepEqual(filterCore.criteriaFromForms(true, [{ op: "equals", text: "a".repeat(255) }, { op: "none", text: "" }]).criteria, { conditions: [{ text: "a".repeat(255) }] });
  assert.equal(filterCore.criteriaFromForms(true, [{ op: "equals", text: "a".repeat(256) }, { op: "none", text: "" }]).error, "255자까지");
  assert.deepEqual(filterCore.criteriaFromForms(true, [{ op: "contains", text: "a".repeat(253) }, { op: "none", text: "" }]).criteria, { conditions: [{ text: "*" + "a".repeat(253) + "*" }] });
  assert.equal(filterCore.criteriaFromForms(true, [{ op: "contains", text: "a".repeat(254) }, { op: "none", text: "" }]).error, "255자까지");
  // Top/bottom counts accept exactly 1..1,000,000 and percents 1..100; whitespace and decimals are refused.
  assert.deepEqual(filterCore.criteriaFromForms(true, [{ op: "top", text: " 1 " }, { op: "none", text: "" }]).criteria, { top: { count: 1 } });
  assert.deepEqual(filterCore.criteriaFromForms(true, [{ op: "bottom", text: "1000000" }, { op: "none", text: "" }]).criteria, { top: { bottom: true, count: 1000000 } });
  assert.deepEqual(filterCore.criteriaFromForms(true, [{ op: "topPercent", text: "1" }, { op: "none", text: "" }]).criteria, { top: { percent: true, count: 1 } });
  for (const text of ["", " ", "0", "-1", "1.0", "1,000", "1000001", "1e3"]) {
    assert.equal(filterCore.criteriaFromForms(true, [{ op: "top", text }, { op: "none", text: "" }]).error, "1~1000000", text);
  }
  assert.equal(filterCore.criteriaFromForms(true, [{ op: "topPercent", text: "0" }, { op: "none", text: "" }]).error, "1~100");
  assert.equal(filterCore.criteriaFromForms(true, [{ op: "topPercent", text: "101" }, { op: "none", text: "" }]).error, "1~100");
  // A statistic/dynamic operator is the whole column criterion and a damaged stored column reads safely.
  for (const op of filterCore.DYNAMIC_DATE_OPS) {
    assert.deepEqual(filterCore.formsFromCriteria({ dynamic: op }).rows, [{ op, text: "" }, { op: "none", text: "" }]);
  }
  for (const bad of [null, {}, { conditions: "oops" }, { conditions: [null, 5] }, { conditions: new Array(5).fill(null) }]) {
    assert.deepEqual(filterCore.formsFromCriteria(bad).rows, [{ op: "none", text: "" }, { op: "none", text: "" }]);
  }
  const damaged = filterCore.formsFromCriteria({ conditions: [null, { op: "greaterThan", text: "10" }, { op: "lessThan", text: "99" }, { op: "equals", text: "7" }] });
  assert.deepEqual(damaged.rows, [{ op: "greaterThan", text: "10" }, { op: "lessThan", text: "99" }], "non-object rows are dropped and only two rows remain");
  assert.equal(filterCore.criteriaFromForms(true, [{ op: "bogus", text: "x" }, { op: "none", text: "" }]).error, "조건 필요");
});

test("filter layout JSON round-trips every condition kind and sanitizes damaged ranges, columns, runs and buttons", async () => {
  const layout = (await createWorkspaceHarness()).host.__CONSORSOFFICE_SHEET_LAYOUT__;
  const valid = {
    range: "A1:E9",
    columns: [
      { col: 1, blank: true, values: ["x"], dates: [{ unit: "month", year: 2024, month: 3 }] },
      { col: 2, and: true, conditions: [{ op: "greaterThan", text: "5" }, { text: "*a*" }] },
      { col: 3, top: { bottom: true, percent: true, count: 10 } },
      { col: 4, average: { above: false } },
      { col: 5, color: { font: true, rgb: "ff0000" } },
    ],
    hidden: [[3, 4], [7, 8]],
    hiddenButtons: [1, 5],
  };
  layout.replaceAll({ S: { filter: valid } });
  assert.deepEqual(layout.filterToJson(layout.filterOf("S")), valid);
  assert.deepEqual(layout.getAll(), { S: { filter: valid } });

  const damaged = {
    range: "C9:A1",
    columns: [
      null, "x", { col: 0 }, { col: 9 },
      { col: 1, values: ["ok"] },
      { col: 2, values: "not-an-array", dates: "bad", blank: true },
      { col: 2, values: ["duplicate"] },
    ],
    hidden: [["x"], [5, 3], [3, 4], [3, 4], [7, 8], [999999, 999999], null],
    hiddenButtons: ["2", 2, 9, 2, 1.5],
  };
  layout.replaceAll({ S: { filter: damaged } });
  const filter = layout.filterOf("S");
  assert.deepEqual(filter.range, { r1: 1, c1: 1, r2: 9, c2: 3 }, "corners are normalized like the engine cell box");
  assert.deepEqual(filter.columns.map((c) => c.col), [1, 2], "invalid columns and later duplicates are dropped");
  assert.deepEqual(filter.hidden, [[3, 4], [7, 8]], "only valid runs inside the body rows remain, sorted and merged");
  assert.deepEqual(filter.hiddenButtons, [2], "only integer hidden buttons inside the range remain");
  assert.equal(layout.rowHidden("S", 3), true);
  assert.equal(layout.rowHidden("S", 9), false);
  layout.replaceAll({ S: { filter: { range: "A1:XFE9", columns: [] } } });
  assert.equal(layout.filterOf("S"), null, "a range outside the grid is refused");
  layout.replaceAll({ S: { filter: { range: "A1:B9", hidden: "nope", columns: null } } });
  assert.deepEqual(layout.filterOf("S"), { range: { r1: 1, c1: 1, r2: 9, c2: 2 }, columns: [], hidden: [] });
});

test("advanced filter criteria handle every operator, calculated conditions, corrupt blocks and row uniqueness", () => {
  assert.equal(adv.criterionOf(""), null);
  assert.equal(adv.criterionOf(null), null);
  assert.deepEqual(adv.criterionOf(">5"), { op: "greaterThan", text: "5" });
  assert.deepEqual(adv.criterionOf(">=5"), { op: "greaterThanOrEqual", text: "5" });
  assert.deepEqual(adv.criterionOf("<=5"), { op: "lessThanOrEqual", text: "5" });
  assert.deepEqual(adv.criterionOf("<5"), { op: "lessThan", text: "5" });
  assert.deepEqual(adv.criterionOf("<>"), { op: "notEqual", text: " " });
  assert.deepEqual(adv.criterionOf("<>가"), { op: "notEqual", text: "가" });
  assert.deepEqual(adv.criterionOf("=가나"), { text: "가나" });
  assert.deepEqual(adv.criterionOf("가"), { text: "가*" });
  assert.deepEqual(adv.criterionOf("12.5"), { text: "12.5" });
  assert.deepEqual(adv.criterionOf(">"), { text: ">" });
  for (const [raw, wanted] of [[true, true], [false, false], [0, false], [2, true], [NaN, false], [Infinity, false], ["TRUE", true], [" false ", false], ["1", true], ["0", false], ["-2.5", true], ["#DIV/0!", false], ["", false], [null, false]]) {
    assert.equal(adv.isCalcTruthy(raw), wanted, String(raw));
  }
  const heads = ["이름", "점수"];
  const block = adv.plan(heads, [["점수", "점수"], [">10", "<50"]], 1);
  assert.deepEqual(block.groups[0], [{ col: 2, conditions: [{ op: "greaterThan", text: "10" }, { op: "lessThan", text: "50" }], and: true }]);
  assert.deepEqual(adv.plan(heads, [["점수"]], 1).groups, [[]], "a heading-only criteria range keeps every row");
  assert.equal(adv.plan(heads, [["없는열"], ["평문"]], 1).error, "heading");
  assert.equal(adv.plan(heads, [], 1).error, "criteria");
  assert.equal(adv.plan(heads, [["점수", "점수"], [">1"]], 1).error, "criteria", "ragged criteria rows fail closed");
  assert.equal(adv.plan(heads, [["점수"], "not-an-array"], 1).error, "criteria");
  assert.equal(adv.plan(null, [["점수"], [">1"]], 1).error, "criteria");
  assert.equal(adv.plan(heads, [ ["점수"], [">1"] ], 0).error, "criteria", "a bad first column fails closed");
  assert.equal(adv.plan(heads, [Array.from({ length: 65 }, () => "점수"), Array.from({ length: 65 }, () => ">0")], 1).error, "conditions");
  assert.equal(adv.plan(heads, [["점수"], ...Array.from({ length: 65 }, () => [">0"])], 1).error, "many");
  const calc = adv.plan(heads, [[{ value: "" }], [{ value: "TRUE", formula: "=B2>20" }]], 1);
  assert.equal(calc.error, undefined);
  assert.deepEqual(calc.calcByGroup, [["=B2>20"]]);
  assert.equal(adv.plan(heads, [[{ value: "" }], [{ value: "TRUE" }]], 1).error, "heading");
  assert.equal(adv.plan(heads, [["이름", "점수"], ["가", ""], ["나", ">1"]], 1).groups.length, 2, "criteria rows are OR alternatives");
  assert.deepEqual(adv.visibleRows(5, 2, []), [], "an inverted row span keeps no rows");
  assert.deepEqual(adv.unionHiddenRuns(5, 2, [[[2, 3]]]), []);
  assert.deepEqual(adv.uniqueRows([2, 3, 4], (row) => ({ 2: ["a\u0001b", "c"], 3: ["a", "b\u0001c"], 4: ["A\u0001B", "C"] })[row]), [2, 3], "a separator inside a cell cannot merge different records");
});

test("sort keys, merges, header detection and color sort keep hidden rows in place", () => {
  assert.equal(sortCore.numberOf(undefined), null);
  assert.equal(sortCore.numberOf({ value: "  " }), null);
  assert.equal(sortCore.numberOf({ value: "1,250" }), 1250);
  assert.equal(sortCore.numberOf({ value: "NaN" }), null);
  assert.equal(sortCore.numberOf({ value: "Infinity" }), null);
  assert.equal(sortCore.keyValue({ value: "  " }, sortCore.numberOf), null);
  assert.equal(sortCore.keyValue({ value: "1,250" }, sortCore.numberOf), 1250);
  assert.equal(sortCore.keyValue({ value: " 가나 " }, sortCore.numberOf), "가나");
  assert.equal(sortCore.keyValue({ value: "NaN" }, sortCore.numberOf), "NaN", "non-finite numbers compare as text");
  const range = { r1: 2, c1: 1, r2: 7, c2: 2 };
  const cell = (r1, c1, r2, c2) => ({ r1, c1, r2, c2 });
  assert.deepEqual(sortCore.unitOf([], range), { h: 1, w: 1 });
  assert.deepEqual(sortCore.unitOf([cell(2, 1, 3, 2), cell(4, 1, 5, 2), cell(6, 1, 7, 2)], range), { h: 2, w: 2 });
  assert.deepEqual(sortCore.unitOf([cell(2, 1, 3, 2), cell(4, 1, 5, 2)], range), { error: "mergeSize" });
  assert.deepEqual(sortCore.unitOf([cell(1, 1, 3, 2)], range), { error: "merge" });
  const hidden = new Set([3, 4, 8]);
  assert.deepEqual(sortCore.unitRows({ r1: 2, c1: 1, r2: 9, c2: 1 }, 1, (r) => hidden.has(r)), [2, 5, 6, 7, 9]);
  assert.deepEqual(sortCore.unitRows({ r1: 2, c1: 1, r2: 7, c2: 1 }, 2, (r) => r === 4), [2, 6]);
  const refOf = (r, c) => String.fromCharCode(64 + c) + r;
  const sheet = (rows) => Object.fromEntries(rows.flatMap((row, r) => row.map((v, c) => [refOf(r + 1, c + 1), typeof v === "object" ? v : { value: v }])));
  const box = (rows, cols) => ({ r1: 1, c1: 1, r2: rows, c2: cols });
  assert.equal(sortCore.detectHeader(sheet([["부서", "매출"], ["영업", "10"]]), box(2, 2), refOf, sortCore.numberOf), true);
  assert.equal(sortCore.detectHeader(sheet([["부서", "2024"], ["영업", "10"]]), box(2, 2), refOf, sortCore.numberOf), false, "a number in the header row turns it off");
  assert.equal(sortCore.detectHeader(sheet([["가", "나"], ["다", "라"]]), box(2, 2), refOf, sortCore.numberOf), false, "text over text has no header");
  assert.equal(sortCore.detectHeader(sheet([[{ value: "가", style: { fontWeight: "bold" } }, "나"], ["다", "라"]]), box(2, 2), refOf, sortCore.numberOf), true, "a bold header over plain text is a header");
  assert.equal(sortCore.detectHeader(sheet([[{ value: "가", style: { fontWeight: "bold" } }]]), box(1, 1), refOf, sortCore.numberOf), false, "a one-row range has no header");
  const colorMap = {
    A2: { value: "a", style: { fill: "0000ff" } },
    A3: { value: "hidden-red", style: { fill: "ff0000" } },
    A4: { value: "b", style: { fill: "0000ff" } },
    A5: { value: "c", style: { fill: "ff0000" } },
  };
  const colored = sortCore.sortByColor(colorMap, { r1: 2, r2: 5, c1: 1, c2: 1 }, 1, "fill", "FF0000", refOf, 1, (r) => r === 3);
  assert.deepEqual(colored.rows, [2, 4, 5], "the hidden row is not an edit target");
  assert.deepEqual(colored.order, [2, 0, 1], "matching visible rows move first in their original order");
  assert.equal(colored.moved, 3);
});

const MODEL_TWO = {
  sheets: [
    {
      name: "표",
      cells: [
        { ref: "A1", raw: "부서" }, { ref: "B1", raw: "매출" },
        ...[["영업", "10"], ["개발", "20"], ["영업", "30"], ["기획", "40"]].flatMap(([dept, sales], i) => [
          { ref: "A" + (i + 2), raw: dept }, { ref: "B" + (i + 2), raw: sales },
        ]),
      ],
    },
    {
      name: "표2",
      cells: [
        { ref: "A1", raw: "코드" }, { ref: "B1", raw: "값" },
        { ref: "A2", raw: "가" }, { ref: "B2", raw: "100" },
        { ref: "A3", raw: "나" }, { ref: "B3", raw: "200" },
      ],
    },
  ],
};

const cell = (d, ref) => d.querySelector(`#pane-sheet td[data-cell="${ref}"]`);
const act = (d, name) => d.querySelector(`.md-item[data-sheet-act="${name}"]`);
const tab = (d, name) => d.querySelector(`#sheet-tab-bar .sheet-tab-btn[data-sheet-tab="${name}"]`);

async function click(h, el) {
  h.userClick(el);
  await flushAsyncTurns(14);
}

async function openFilterPanel(h, col) {
  const td = cell(h.document, col + "1");
  td.focus();
  td.dispatchEvent({ type: "keydown", key: "ArrowDown", altKey: true, target: td, bubbles: true });
  await flushAsyncTurns(10);
}

async function createFilterHarness() {
  const requests = [];
  const fake = fakeFilterEngine();
  const harness = await createWorkspaceHarness();
  const cat = harness.sandbox.__CONSORSOFFICE_RIBBON_CATALOG__;
  const offline = harness.sandbox.__CONSORSOFFICE_CREATE_OFFLINE_RPC__({
    getActiveModule: () => "DOC",
    ribbonCategoryTools: cat.RIBBON_CATEGORY_TOOLS,
    ribbonStyleLabels: cat.RIBBON_STYLE_LABELS,
    contextualToolBadges: cat.CONTEXTUAL_TOOL_BADGES,
    moduleSpecs: cat.MODULE_SPECS,
    localRibbonState: cat.createDefaultRibbonState(),
  });
  harness.host.__CONSORSOFFICE_TEST_IPC__ = async (command, payload) => {
    const body = typeof payload === "string" && payload.startsWith("{") ? JSON.parse(payload) : null;
    if (body?.sessionAction === "filter") {
      requests.push(body);
      return fake(body);
    }
    return offline[command](payload);
  };
  switchModule(harness.document, "SHEET");
  await flushAsyncTurns();
  await pickFile(harness.document, makeFixtureFile("계약.xlsx", MODEL_TWO));
  await flushAsyncTurns(8);
  return { ...harness, requests };
}

test("the filter panel and its custom dialog close on sheet and module switches", async () => {
  const h = await createFilterHarness();
  const d = h.document;
  const panel = d.getElementById("sheet-filter-panel");
  cell(d, "A2").focus();
  await click(h, act(d, "filter-toggle"));
  await openFilterPanel(h, "A");
  assert.equal(panel.hidden, false);
  await h.host.__CONSORSOFFICE_SHEET_CONTROLLER__.switchSheetTab("표2");
  await flushAsyncTurns(8);
  assert.equal(tab(d, "표2").classList.contains("active"), true);
  assert.equal(panel.hidden, true, "a panel opened on one sheet does not stay over the next");
  // Open the custom condition dialog on the second sheet, then leave the module.
  cell(d, "A2").focus();
  await click(h, act(d, "filter-toggle"));
  await openFilterPanel(h, "A");
  const custom = panel.querySelector('[data-filter-act="custom"]');
  await click(h, custom);
  assert.equal(d.getElementById("sheet-filter-dialog").open, true);
  await switchModule(d, "DOC");
  await flushAsyncTurns(8);
  assert.equal(d.getElementById("sheet-filter-dialog").open, false, "a sheet dialog closes when its module is left");
});

test("the sort and advanced filter dialogs close on a sheet switch and never sort the new sheet", async () => {
  const h = await createWorkspaceHarness();
  const d = h.document;
  switchModule(d, "SHEET");
  await flushAsyncTurns();
  await pickFile(d, makeFixtureFile("계약.xlsx", MODEL_TWO));
  await flushAsyncTurns(8);
  cell(d, "A2").focus();
  await click(h, act(d, "sort-dialog"));
  assert.equal(d.getElementById("sheet-sort-dialog").open, true);
  await h.host.__CONSORSOFFICE_SHEET_CONTROLLER__.switchSheetTab("표2");
  await flushAsyncTurns(8);
  assert.equal(d.getElementById("sheet-sort-dialog").open, false);
  assert.deepEqual([2, 3].map((r) => cell(d, "A" + r).textContent), ["가", "나"], "the newly active sheet kept its order");
  cell(d, "A2").focus();
  await click(h, act(d, "adv-filter"));
  assert.equal(d.getElementById("sheet-advfilter-dialog").open, true);
  await switchModule(d, "DOC");
  await flushAsyncTurns(8);
  assert.equal(d.getElementById("sheet-advfilter-dialog").open, false);
});

test("a color sort from the context menu uses the region around the cell and leaves hidden rows in place", async () => {
  const h = await createWorkspaceHarness();
  const d = h.document;
  switchModule(d, "SHEET");
  await flushAsyncTurns();
  const model = {
    sheets: [{
      name: "표",
      cells: [
        { ref: "A1", raw: "색", style: { bold: true } },
        { ref: "A2", raw: "가", style: { fill: "ff0000" } },
        { ref: "A3", raw: "나", style: { fill: "00ff00" } },
        { ref: "A4", raw: "다", style: { fill: "0000ff" } },
        { ref: "A5", raw: "라", style: { fill: "ff0000" } },
      ],
    }],
  };
  await pickFile(d, makeFixtureFile("색정렬.xlsx", model));
  await flushAsyncTurns(8);
  const layout = h.host.__CONSORSOFFICE_SHEET_LAYOUT__;
  layout.setHidden("표", "row", 3, 3, true);
  await flushAsyncTurns(2);
  const td = cell(d, "A2");
  td.dispatchEvent({ type: "contextmenu", target: td, button: 2, clientX: 50, clientY: 50, bubbles: true });
  const menu = d.getElementById("sheet-cell-menu");
  assert.equal(menu.hidden, false);
  const item = menu.querySelector('.md-item[data-sheet-ctx="sort-fill-top"]');
  await click(h, item);
  assert.equal(layout.rowHidden("표", 3), true);
  layout.setHidden("표", "row", 3, 3, false);
  await flushAsyncTurns(4);
  assert.deepEqual([1, 2, 3, 4, 5].map((r) => cell(d, "A" + r).textContent), ["색", "가", "나", "라", "다"], "red rows move first among visible rows; row 3 stays");
});

const ROUNDTRIP_MODEL = {
  sheets: [{
    name: "표",
    cells: [
      { ref: "A1", raw: "부서" }, { ref: "B1", raw: "매출" },
      { ref: "A2", raw: "영업" }, { ref: "B2", raw: "5" },
      { ref: "A3", raw: "개발" }, { ref: "B3", raw: "20" },
      { ref: "A4", raw: "영업" }, { ref: "B4", raw: "30" },
      { ref: "A5", raw: "영업" }, { ref: "B5", raw: "40" },
      { ref: "A6", raw: "기획" }, { ref: "B6", raw: "50" },
    ],
    hiddenRows: [[5, 5]],
    filter: {
      range: "A1:B6",
      columns: [
        { col: 1, values: ["영업"], blank: false },
        { col: 2, and: true, conditions: [{ op: "greaterThan", text: "10" }, { op: "lessThan", text: "45" }] },
      ],
      hidden: [[2, 3], [6, 6]],
      hiddenButtons: [1],
    },
  }],
};

test("a sheet filter saves with hidden rows apart from the user's and reopens with the same state", async () => {
  const first = await createWorkspaceHarness();
  const d = first.document;
  const converts = [];
  const original = first.host.__CONSORSOFFICE_TEST_IPC__;
  first.host.__CONSORSOFFICE_TEST_IPC__ = async (command, payload) => {
    if (command === "convert_document_format") converts.push(JSON.parse(String(payload)));
    return original(command, payload);
  };
  switchModule(d, "SHEET");
  await flushAsyncTurns();
  await pickFile(d, makeFixtureFile("왕복.xlsx", ROUNDTRIP_MODEL));
  await flushAsyncTurns(8);
  await click(first, studioItem(d, "studio-save"));
  await flushAsyncTurns(10);
  const saved = converts.at(-1)?.sheets?.find((s) => s.name === "표");
  assert.ok(saved, "the save payload carries the sheet");
  assert.deepEqual(saved.filter, ROUNDTRIP_MODEL.sheets[0].filter);
  assert.deepEqual(saved.hiddenRows, [[5, 5]], "the user's hidden row stays the user's");

  const second = await createWorkspaceHarness();
  switchModule(second.document, "SHEET");
  await flushAsyncTurns();
  await pickFile(second.document, makeFixtureFile("왕복.xlsx", { sheets: [saved] }));
  await flushAsyncTurns(8);
  const layout = second.host.__CONSORSOFFICE_SHEET_LAYOUT__;
  assert.deepEqual(layout.filterOf("표"), {
    range: { r1: 1, c1: 1, r2: 6, c2: 2 },
    columns: ROUNDTRIP_MODEL.sheets[0].filter.columns,
    hidden: [[2, 3], [6, 6]],
    hiddenButtons: [1],
  });
  assert.deepEqual(layout.get("표").hiddenRows, [[5, 5]]);
});

test("parity rows, policy decisions and third-party notices cross-reference existing filter/sort files and entries", () => {
  const parity = fs.readFileSync(ROOT("docs/parity/sheet.md"), "utf8");
  const policy = fs.readFileSync(ROOT("docs/policy-decisions.md"), "utf8");
  const notices = fs.readFileSync(ROOT("THIRD_PARTY_NOTICES.md"), "utf8");
  const rows = parity.split("\n").filter((line) => /^\|.*\|.*ui\/sheet-(?:filter|sort|adv-filter)/.test(line));
  assert.ok(rows.length >= 3, "the sheet parity rows name the filter/sort modules");
  for (const row of rows) {
    for (const [, rel] of row.matchAll(/`?(ui\/sheet-[a-z0-9-]+\.js)`?/g)) {
      assert.equal(fs.existsSync(ROOT("crates/consorsoffice-app/" + rel)), true, rel);
    }
    for (const [id] of row.matchAll(/PD-\d+/g)) {
      assert.match(policy, new RegExp("^## " + id + "[ :\\u2014]", "m"), id + " in " + row.slice(0, 80));
    }
  }
  const row = rows.find((line) => line.includes("ui/sheet-adv-filter.js"));
  assert.ok(row && row.includes("ui/sheet-store.js") && row.includes("PD-400"), "advanced filter row cites its modules and decision");
  assert.match(notices, /`crates\/consorsoffice-app\/ui\/sheet-adv-filter\.js` is cleanroom code/);
  assert.match(notices, /`crates\/consorsoffice-sheet\/src\/filter`/);
  assert.equal(fs.existsSync(ROOT("crates/consorsoffice-app/ui/sheet-adv-filter.js")), true);
  assert.equal(fs.existsSync(ROOT("crates/consorsoffice-sheet/src/filter")), true);
  assert.match(policy, /^## PD-400[ :]/m);
  assert.match(policy, /^## PD-899[ :]/m);
});
