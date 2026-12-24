import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { loadUiModule } from "./test-support/load-ui-module.mjs";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { switchModule } from "./test-support/modules.mjs";
import { demoHtml } from "./test-support/demo-fixtures.mjs";

// 이동·이동 옵션 contract: reference input, special searches, rules/notes restore and save payloads,
// damaged input fail-closed, and no dialog or selection state leaks across sheet or module switches.

const UI = (name) => fileURLToPath(new URL("../crates/consorsoffice-app/ui/" + name, import.meta.url));
const ROOT = (rel) => fileURLToPath(new URL("../" + rel, import.meta.url));
const MAX_ROWS = 1048576;
const MAX_COLS = 16384;
const inferTag = (raw) => (raw === "TRUE" || raw === "FALSE" ? "b" : raw.startsWith("#") ? "e" : raw !== "" && !Number.isNaN(Number(raw)) ? "n" : "s");

const { __CONSORSOFFICE_SHEET_SPECIAL_CELLS__: special } = loadUiModule(UI("sheet-special-cells.js"), {});

function viewOf(cells, { hiddenRows = [], hiddenCols = [], notes = [], arrays = [], sheetName = "Sheet1", allLevels = false } = {}) {
  const at = (row, col) => cells[row + "," + col];
  const used = Object.keys(cells).map((key) => key.split(",").map(Number));
  return {
    sheetName,
    allLevels,
    maxRows: MAX_ROWS,
    maxCols: MAX_COLS,
    usedRows: Math.max(0, ...used.map(([row]) => row)),
    usedCols: Math.max(0, ...used.map(([, col]) => col)),
    forEachEntry: (visit) => used.forEach(([row, col]) => visit(row, col, at(row, col))),
    forEachNote: (visit) => notes.forEach(([row, col]) => visit(row, col)),
    entryAt: at,
    isFilled: (row, col) => Boolean(at(row, col)?.formula) || (at(row, col)?.value ?? "") !== "",
    hasNote: (row, col) => notes.some(([r, c]) => r === row && c === col),
    rowHidden: (row) => hiddenRows.includes(row),
    colHidden: (col) => hiddenCols.includes(col),
    arrayAt: (row, col) => arrays.find((a) => row >= a.r0 && row <= a.r1 && col >= a.c0 && col <= a.c1) ?? null,
    inferTag,
  };
}

const SHEET = {
  "1,1": { value: "이름" },
  "1,2": { value: "수량" },
  "2,1": { value: "사과" },
  "2,2": { value: "3" },
  "3,1": { value: "배" },
  "3,2": { value: "5" },
  "4,2": { value: "8", formula: "=B2+B3" },
  "5,1": { value: "TRUE" },
  "5,2": { value: "#DIV/0!", formula: "=1/0" },
};

test("special options and views with damaged types, bounds or counts fail closed", () => {
  const view = viewOf(SHEET);
  const badOptions = [
    [null, "options"],
    [[], "options"],
    [{ kind: "nope" }, "kind"],
    [{ kind: "constants", types: "number" }, "types"],
    [{ kind: "constants", types: ["nope"] }, "types"],
    [{ kind: "constants", types: ["number", "number", "number", "number", "number"] }, "types"],
    [{ kind: "constants", scope: "A1" }, "scope"],
    [{ kind: "constants", scope: [{ r1: 1, c1: 1, r2: 0, c2: 1 }] }, "scope"],
    [{ kind: "constants", scope: [{ r1: 1, c1: 1, r2: 1.5, c2: 1 }] }, "scope"],
    [{ kind: "constants", scope: [{ r1: 1, c1: 1, r2: 1, c2: MAX_COLS + 1 }] }, "scope"],
    [{ kind: "constants", scope: [{ r1: 2, c1: 2, r2: 1, c2: 1 }] }, "scope"],
    [{ kind: "constants", scope: Array.from({ length: special.MAX_RANGES + 1 }, () => ({ r1: 1, c1: 1, r2: 1, c2: 1 })) }, "scope"],
    [{ kind: "constants", active: null }, "active"],
    [{ kind: "constants", active: { row: 0, col: 1 } }, "active"],
    [{ kind: "constants", active: { row: 1, col: 1.5 } }, "active"],
    [{ kind: "constants", active: { row: 1, col: MAX_COLS + 1 } }, "active"],
  ];
  for (const [options, code] of badOptions) {
    assert.equal(special.findSpecial(view, options).error, code, JSON.stringify(options));
  }
  for (const bad of [
    null,
    "view",
    [],
    { ...view, maxRows: 0 },
    { ...view, maxRows: 1.5 },
    { ...view, maxRows: MAX_ROWS + 1 },
    { ...view, maxCols: MAX_COLS + 1 },
    { ...view, usedRows: -1 },
    { ...view, usedRows: 1.5 },
    { ...view, usedRows: MAX_ROWS + 1 },
    { ...view, usedCols: MAX_COLS + 1 },
    { ...view, sheetName: 7 },
  ]) {
    assert.equal(special.findSpecial(bad, { kind: "constants" }).error, "view", JSON.stringify(bad));
  }
  assert.equal(special.findSpecial({ ...view, objectCount: () => -1 }, { kind: "objects" }).error, "view");
  assert.equal(special.findSpecial({ ...view, objectCount: () => "2" }, { kind: "objects" }).error, "view");
  assert.equal(special.findSpecial({ ...view, arrayAt: () => ({ r0: 2, c0: 2, r1: 1, c1: 1 }) }, { kind: "array" }).error, "view");
  assert.equal(special.findSpecial({ ...view, forEachEntry: () => { throw new Error("boom"); } }, { kind: "constants" }).error, "view");
  assert.deepEqual(special.rectsOf("x"), []);
  assert.deepEqual(special.rectsOf(["A1", null, undefined, NaN, -1, 1.5]), []);
  assert.equal(special.regionAround(null, 1, 1), null);
  assert.equal(special.regionAround({ maxRows: 4, maxCols: 4, isFilled: () => true }, 5, 1), null);
  assert.equal(special.regionAround({ maxRows: 4, maxCols: 4, isFilled: () => true }, 1.5, 1), null);
});

test("visible searches stop at the used range and a huge growing region refuses instead of running on", () => {
  const view = viewOf(SHEET);
  assert.deepEqual(special.findSpecial(view, { kind: "visible", scope: [{ r1: 10, c1: 5, r2: 20, c2: 6 }] }).ranges, []);
  assert.deepEqual(special.findSpecial(view, { kind: "visible", scope: [{ r1: 1, c1: 3, r2: 5, c2: 4 }] }).ranges, []);
  const bounded = { maxRows: 2000, maxCols: 2000, isFilled: (row, col) => col === 1000 || row === 2000 };
  assert.equal(special.regionAround(bounded, 1000, 1000), null);
  const result = special.findSpecial({ ...bounded, usedRows: 2000, usedCols: 2000 }, { kind: "region", active: { row: 1000, col: 1000 } });
  assert.equal(result.error, "scope");
});

test("formula references skip text literals, structured names and other sheets, and only true allLevels walks a chain", () => {
  const grid = {
    "1,1": { value: "1" },
    "1,2": { formula: "=A1", value: "1" },
    "2,1": { formula: '="A1"', value: "text" },
    "3,1": { formula: "=Table1[A1]", value: "0" },
    "4,1": { formula: "=Other!A1", value: "0" },
    "5,1": { formula: "=로컬!A1", value: "1" },
    "6,1": { formula: "=SUM(A1:A1)", value: "1" },
    "7,1": { formula: '=IF(A1="B2",1,0)', value: "1" },
  };
  const view = viewOf(grid, { sheetName: "로컬" });
  assert.deepEqual(special.findSpecial(view, { kind: "precedents", active: { row: 1, col: 2 } }).ranges, [{ r1: 1, c1: 1, r2: 1, c2: 1 }]);
  for (const row of [2, 3, 4]) {
    assert.deepEqual(special.findSpecial(view, { kind: "precedents", active: { row, col: 1 } }).ranges, [], `row ${row}`);
  }
  assert.deepEqual(special.findSpecial(view, { kind: "precedents", active: { row: 5, col: 1 } }).ranges, [{ r1: 1, c1: 1, r2: 1, c2: 1 }]);
  assert.deepEqual(special.findSpecial(view, { kind: "precedents", active: { row: 6, col: 1 } }).ranges, [{ r1: 1, c1: 1, r2: 1, c2: 1 }]);
  assert.deepEqual(special.findSpecial(view, { kind: "precedents", active: { row: 7, col: 1 } }).ranges, [{ r1: 1, c1: 1, r2: 1, c2: 1 }]);
  assert.deepEqual(special.findSpecial(view, { kind: "dependents", active: { row: 1, col: 1 } }).ranges, [
    { r1: 1, c1: 2, r2: 1, c2: 2 },
    { r1: 5, c1: 1, r2: 7, c2: 1 },
  ]);

  const chain = viewOf({
    "1,1": { value: "1" },
    "1,2": { formula: "=A1", value: "1" },
    "1,3": { formula: "=B1", value: "1" },
  });
  const direct = special.findSpecial(chain, { kind: "dependents", active: { row: 1, col: 1 } });
  const loose = special.findSpecial({ ...chain, allLevels: "yes" }, { kind: "dependents", active: { row: 1, col: 1 } });
  const all = special.findSpecial({ ...chain, allLevels: true }, { kind: "dependents", active: { row: 1, col: 1 } });
  assert.deepEqual(direct.ranges, [{ r1: 1, c1: 2, r2: 1, c2: 2 }]);
  assert.deepEqual(loose.ranges, direct.ranges, "a non-boolean allLevels value is not all levels");
  assert.deepEqual(all.ranges, [{ r1: 1, c1: 2, r2: 1, c2: 3 }]);
});

test("rule lists normalise corrupt entries and ranges reject malformed chains and overlong lists", () => {
  const env = { atob: globalThis.atob };
  for (const name of ["sheet-utils.js", "sheet-look.js", "sheet-cf-presets.js", "sheet-cf-preview.js", "sheet-rules.js"]) {
    loadUiModule(UI(name), env);
  }
  const R = env.__CONSORSOFFICE_SHEET_RULES__;
  R.replaceAll({
    Sheet1: { cf: "bad", dv: null },
    Sheet2: { cf: [null, 7, "x", { r: "A1", t: "dup" }], dv: [undefined, { r: "B2", t: "whole" }] },
  });
  assert.deepEqual(R.getAll(), { Sheet2: { cf: [{ r: "A1", t: "dup" }], dv: [{ r: "B2", t: "whole" }] } });
  assert.deepEqual(R.get("Sheet1"), { cf: [], dv: [] });
  assert.doesNotThrow(() => R.payloadFor("Sheet2"));
  R.set("Sheet1", { cf: null, dv: "bad" });
  assert.deepEqual(R.get("Sheet1"), { cf: [], dv: [] });
  assert.equal(R.parseRanges("A1:B2:C3"), null);
  assert.equal(R.parseRanges(Array.from({ length: 33 }, () => "A1").join(" ")), null);
  assert.deepEqual(R.parseRanges("A1:B2 C3").map((b) => [b.row0, b.col0, b.row1, b.col1]), [[0, 0, 1, 1], [2, 2, 2, 2]]);
  R.replaceAll({});
});

async function openSheet(initialModel = { sheets: [{ name: "Sheet1", cells: [{ ref: "A1", raw: "1" }] }] }) {
  let model = initialModel;
  const saves = [];
  const harness = await createWorkspaceHarness({
    transformHtml: demoHtml,
    tauriInvoke: async (command, args) => {
      if (command === "get_workspace_bootstrap") return JSON.stringify({ platform: "macOS", shortcutModifier: "⌘", sheetSessions: true, openTabs: [] });
      if (command === "evaluate_sheet") {
        const body = JSON.parse(args.payload);
        return { open: { session: "s1" }, apply: { session: "s1", changed: [], circular: false }, close: { closed: true } }[body.sessionAction]
          ?? { session: "s1", formulas: [], rules: {}, changed: [], circular: false };
      }
      if (command === "convert_document_format") {
        const body = JSON.parse(args.payload);
        if (body.action === "decode") {
          return JSON.stringify({ status: "OK", module: "SHEET", format: "xlsx", kind: "workbook", itemCount: model.sheets.length, warnings: [], ...model });
        }
        saves.push(body);
        return JSON.stringify({ status: "OK", convertedBase64: "", fileName: "book.xlsx" });
      }
      return { status: "ok" };
    },
  });
  switchModule(harness.document, "SHEET");
  await flushAsyncTurns(15);
  const viewport = harness.document.getElementById("sheet-viewport");
  const resize = () => {
    viewport.clientHeight = 520;
    viewport.clientWidth = 960;
  };
  const openBook = async (sheets) => {
    model = {
      sheets: sheets.map(({ name, cells = {}, ...rest }) => ({
        name,
        cells: Object.entries(cells).map(([ref, raw]) => ({ ref, raw })),
        ...rest,
      })),
    };
    const result = await harness.sandbox.__CONSORSOFFICE_WORKSPACE_API__.openDocumentFromBytes("book.xlsx", new TextEncoder().encode("book"));
    await flushAsyncTurns(40);
    assert.equal(result.ok, true, result.error);
    resize();
    return result;
  };
  const byId = (id) => harness.document.getElementById(id);
  const openGoto = async () => {
    harness.userClick(harness.document.querySelector('.md-item[data-sheet-act="goto"]'));
    await flushAsyncTurns(6);
    return byId("sheet-goto-dialog");
  };
  const openSpecial = async () => {
    await openGoto();
    harness.userClick(byId("btn-sheet-goto-special"));
    await flushAsyncTurns(6);
    return byId("sheet-special-dialog");
  };
  const goTo = async (text) => {
    const dialog = await openGoto();
    byId("sheet-goto-ref").value = text;
    harness.userClick(byId("btn-sheet-goto-ok"));
    await flushAsyncTurns(12);
    return dialog;
  };
  const setKind = (dialog, value) => {
    for (const radio of dialog.querySelectorAll('input[name="sheet-special-kind"]')) radio.checked = radio.value === value;
  };
  return { ...harness, byId, openBook, openGoto, openSpecial, goTo, setKind, saves };
}

test("condFmt and validation through 이동 옵션 read the rule ranges and damaged rules cannot break the dialog", async () => {
  const h = await openSheet();
  const rules = h.host.__CONSORSOFFICE_SHEET_RULES__;
  const active = h.document.querySelector("#sheet-tab-bar .sheet-tab-btn.active")?.dataset.sheetTab || "Sheet1";
  rules.set(active, {
    cf: [{ r: "B2:C3", t: "dup" }],
    dv: [{ r: "D4:D5", t: "whole" }],
  });
  let dialog = await h.openSpecial();
  h.setKind(dialog, "condFmt");
  h.userClick(h.byId("btn-sheet-special-ok"));
  await flushAsyncTurns(12);
  assert.equal(dialog.open, false, h.byId("sheet-special-status").textContent);
  assert.equal(h.byId("active-cell-ref").textContent, "B2");

  await h.goTo("A1");
  h.setKind(dialog, "validation");
  h.userClick(h.document.querySelector('.md-item[data-sheet-act="goto-special"]'));
  await flushAsyncTurns(6);
  assert.equal(dialog.open, true);
  h.userClick(h.byId("btn-sheet-special-ok"));
  await flushAsyncTurns(12);
  assert.equal(dialog.open, false, h.byId("sheet-special-status").textContent);
  assert.equal(h.byId("active-cell-ref").textContent, "D4");

  rules.replaceAll({
    [active]: {
      cf: "bad",
      dv: [null, 7, { r: "A1:B2:C3", t: "whole" }, { r: "E5", t: "whole" }],
    },
  });
  assert.equal(h.host.__CONSORSOFFICE_SHEET_SPECIAL_CELLS__.findSpecial({
    maxRows: MAX_ROWS, maxCols: MAX_COLS, usedRows: 5, usedCols: 5,
    forEachEntry: () => {}, objectCount: () => 0, ruleBoxes: () => [{ r1: 1, c1: 1, r2: 1, c2: 1 }],
  }, { kind: "validation" }).ranges.length, 1);
  h.setKind(dialog, "condFmt");
  h.userClick(h.document.querySelector('.md-item[data-sheet-act="goto-special"]'));
  await flushAsyncTurns(6);
  h.userClick(h.byId("btn-sheet-special-ok"));
  await flushAsyncTurns(8);
  assert.equal(dialog.open, true);
  assert.equal(h.byId("sheet-special-status").textContent, "해당 셀을 찾을 수 없습니다");
  h.userClick(h.byId("btn-sheet-special-cancel"));
  await flushAsyncTurns(4);
  await h.goTo("A1");
  h.userClick(h.document.querySelector('.md-item[data-sheet-act="special-validation"]'));
  await flushAsyncTurns(10);
  assert.equal(h.byId("active-cell-ref").textContent, "E5");
  rules.replaceAll({});
});

test("reference input rejects damaged lists and quoted sheet names with commas split outside the quotes", async () => {
  const h = await openSheet();
  const goto = h.host.__CONSORSOFFICE_CREATE_SHEET_GOTO__({
    document: h.document,
    grid: { MAX_ROWS, MAX_COLS },
    getActiveSheetName: () => "Sheet1",
    getRanges: () => [{ r1: 1, c1: 1, r2: 1, c2: 1 }],
    getSelection: () => ({ ar: 1, ac: 1, cr: 1, cc: 1 }),
    getExtent: () => ({ dataRows: 1, dataCols: 1 }),
    sheetDataStore: { Sheet1: { A1: { value: "1" } } },
    switchSheet: async () => {},
    selectRange: () => {},
    selectRanges: () => {},
    commitIfEditing: () => {},
  });
  for (const bad of [null, 7, {}, "", " ", "A1,,B2", ",A1", "A1,", "'Broken!A1", "A1:"] ) {
    assert.equal(goto.resolve(bad).error, "badRef", String(bad));
  }
  assert.equal(goto.resolve(Array.from({ length: 65 }, () => "A1").join(",")).error, "ranges");
  assert.deepEqual(goto.resolve("'Sales, 2024'!B2:C3"), { sheet: "Sales, 2024", ranges: [{ r1: 2, c1: 2, r2: 3, c2: 3 }] });
  assert.deepEqual(goto.resolve("A1, B2:C3"), { sheet: "Sheet1", ranges: [{ r1: 1, c1: 1, r2: 1, c2: 1 }, { r1: 2, c1: 2, r2: 3, c2: 3 }] });
  assert.equal(goto.resolve("Sheet1!A1,Sheet2!B2").error, "sheets");
});

test("sheet and module switches close the goto dialogs, while cross-sheet goto still selects its target", async () => {
  const h = await openSheet();
  await h.openBook([
    { name: "Sheet1", cells: { A1: "1", B2: "2" } },
    { name: "Sheet2", cells: { A1: "10", B2: "20" } },
  ]);
  const activeTab = () => h.document.querySelector("#sheet-tab-bar .sheet-tab-btn.active")?.dataset.sheetTab;
  const goTab = async (name) => {
    h.userClick(h.document.querySelector(`#sheet-tab-bar .sheet-tab-btn[data-sheet-tab="${name}"]`));
    await flushAsyncTurns(25);
  };
  let dialog = await h.openGoto();
  assert.equal(dialog.open, true);
  await goTab("Sheet2");
  assert.equal(dialog.open, false, "a sheet switch closes 이동");
  await goTab("Sheet1");

  dialog = await h.openGoto();
  assert.equal(dialog.open, true);
  switchModule(h.document, "DOC");
  await flushAsyncTurns(6);
  assert.equal(dialog.open, false, "leaving SHEET closes 이동");
  switchModule(h.document, "SHEET");
  await flushAsyncTurns(6);
  assert.equal(dialog.open, false, "the dialog does not come back on return");
  assert.equal(activeTab(), "Sheet1");

  const specialDialog = await h.openSpecial();
  assert.equal(specialDialog.open, true);
  switchModule(h.document, "DOC");
  await flushAsyncTurns(6);
  assert.equal(specialDialog.open, false, "leaving SHEET closes 이동 옵션");
  assert.equal(h.byId("sheet-goto-dialog").open, false);
  switchModule(h.document, "SHEET");
  await flushAsyncTurns(6);

  dialog = await h.goTo("Sheet2!B2");
  assert.equal(activeTab(), "Sheet2");
  assert.equal(h.byId("active-cell-ref").textContent, "B2");
  assert.equal(dialog.open, false);
  await h.openGoto();
  assert.equal(h.byId("sheet-goto-ref").value, "Sheet2!B2", "a successful cross-sheet move is remembered");
  h.userClick(h.byId("btn-sheet-goto-cancel"));
  await flushAsyncTurns(4);
});

test("rules, notes and the view survive a workbook open/save round trip and special searches find them after restore", async () => {
  const h = await openSheet();
  const rules = {
    cf: [{ r: "B2:C3", p: 1, stop: false, t: "dup" }],
    dv: [{ r: "D4:D5", t: "whole" }],
  };
  await h.openBook([
    {
      name: "Sheet1",
      cells: { A1: "1", B2: "2", C3: "3", D4: "4", D5: "5" },
      rules,
      notes: [{ ref: "F6", author: "", text: "메모", visible: false }],
      view: { active: [2, 2], range: [2, 2, 3, 3] },
    },
    { name: "Sheet2", cells: { A1: "9" } },
  ]);
  assert.equal(h.byId("active-cell-ref").textContent, "B2", "the view selection comes back");
  assert.deepEqual(h.host.__CONSORSOFFICE_SHEET_RULES__.getAll(), { Sheet1: rules });
  assert.deepEqual(h.host.__CONSORSOFFICE_SHEET_LAYOUT__.notesOf("Sheet1").map((n) => n.ref), ["F6"]);

  let dialog = await h.openSpecial();
  h.setKind(dialog, "condFmt");
  h.userClick(h.byId("btn-sheet-special-ok"));
  await flushAsyncTurns(12);
  assert.equal(dialog.open, false, h.byId("sheet-special-status").textContent);
  assert.equal(h.byId("active-cell-ref").textContent, "B2");

  await h.goTo("A1");
  h.setKind(dialog, "validation");
  h.userClick(h.document.querySelector('.md-item[data-sheet-act="goto-special"]'));
  await flushAsyncTurns(6);
  h.userClick(h.byId("btn-sheet-special-ok"));
  await flushAsyncTurns(12);
  assert.equal(dialog.open, false, h.byId("sheet-special-status").textContent);
  assert.equal(h.byId("active-cell-ref").textContent, "D4");

  await h.goTo("A1");
  h.setKind(dialog, "notes");
  h.userClick(h.document.querySelector('.md-item[data-sheet-act="goto-special"]'));
  await flushAsyncTurns(6);
  h.userClick(h.byId("btn-sheet-special-ok"));
  await flushAsyncTurns(12);
  assert.equal(dialog.open, false, h.byId("sheet-special-status").textContent);
  assert.equal(h.byId("active-cell-ref").textContent, "F6");

  h.userClick([...h.document.querySelectorAll(".md-item[data-studio-menu-cmd]")].find((el) => el.dataset.studioMenuCmd === "studio-save"));
  await flushAsyncTurns(30);
  const saved = h.saves.at(-1);
  assert.ok(saved, "the save request was made");
  const sheet = saved.sheets.find((s) => s.name === "Sheet1");
  assert.deepEqual(sheet.rules, rules);
  assert.deepEqual(sheet.notes.map((n) => [n.ref, n.text]), [["F6", "메모"]]);
  assert.deepEqual(sheet.view, { active: [6, 6] });
  assert.deepEqual(sheet.view, h.host.__CONSORSOFFICE_SHEET_VIEW_STATE__.get("Sheet1"));
});

test("docs point at the live goto and special files and record the contract decision", () => {
  const policy = fs.readFileSync(ROOT("docs/policy-decisions.md"), "utf8");
  const parity = fs.readFileSync(ROOT("docs/parity/sheet.md"), "utf8");
  const rows = parity.split("\n").filter((line) => line.includes("이동 옵션") || line.includes("찾기 및 선택"));
  assert.ok(rows.length >= 2);
  for (const row of rows) {
    for (const [, file] of row.matchAll(/ui\/([\w.-]+\.js)/g)) assert.ok(fs.existsSync(UI(file)), file);
    for (const [, pd] of row.matchAll(/PD-(\d+)/g)) assert.match(policy, new RegExp(`^## PD-${pd}`, "m"), `PD-${pd}`);
  }
  assert.match(policy, /^## PD-914:/m);
});
