import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { loadUiModule } from "./test-support/load-ui-module.mjs";
import { createWorkspaceHarness } from "./webui-dom-harness.mjs";

// SHEET external workbook references stay unsupported and never become this workbook's references
// (PD-271, PD-338, PD-925): point mode, trace, clipboard/fill shifts and structural remaps skip them,
// while save/open round-trips keep their text exact.

const ui = (name) => fileURLToPath(new URL("../crates/consorsoffice-app/ui/" + name, import.meta.url));
const env = {};
for (const name of ["sheet-numfmt.js", "sheet-paste-core.js", "sheet-fill-core.js", "sheet-ref-tokens.js", "sheet-table-totals.js", "sheet-formula-point.js"]) {
  loadUiModule(ui(name), env);
}
const T = env.__CONSORSOFFICE_SHEET_REF_TOKENS__;
const P = env.__CONSORSOFFICE_SHEET_FORMULA_POINT__;
const FILL = env.__CONSORSOFFICE_SHEET_FILL_CORE__;

const EXTERNAL = [
  "=[Book]Sheet1!A1",
  "=[Book2.xlsx]Sheet2!A1",
  "='[Book2.xlsx]My Sheet'!A1",
  "=SUM([Book2.xlsx]Sheet2:Sheet6!A1)",
  "=SUM([1]Sheet2!A1)",
  "=SUM([Book2.xlsx]Sheet2!A1#)",
  "=[Book2.xlsx]!MyName",
];

test("external workbook prefixes are one sheet prefix, not local references", () => {
  assert.equal(T.isExternalSheetPrefix("[Book]Sheet1!"), true);
  assert.equal(T.isExternalSheetPrefix("'[Book]Sheet1'!"), true);
  assert.equal(T.isExternalSheetPrefix("Sheet1!"), false);
  assert.equal(T.isExternalSheetPrefix(""), false);
  for (const formula of EXTERNAL) {
    assert.deepEqual(P.refSpans(formula), [], formula);
    assert.deepEqual(P.colorSpans(formula), [], formula);
    assert.deepEqual(P.nameSpans(formula, [{ name: "Total", refersTo: "Sheet1!$A$1" }], "Sheet1"), [], formula);
    assert.equal(P.cycleRef(formula, formula.length), null, formula);
    assert.notEqual(P.pointContext(formula, formula.length).mode, "replace", formula);
  }
  assert.deepEqual(P.refSpans("=SUM([Book]Sheet1!A1)+Sheet1!B2").map((s) => s.token), ["Sheet1!B2"]);
  assert.equal(P.resolveNameTarget("'[Book]Sheet1'!$A$1"), null);
  assert.equal(P.resolveNameTarget("[Book]Sheet1!$A$1"), null);
  assert.deepEqual(P.resolveNameTarget("Sheet1!$A$1"), {
    endpoints: { start: "Sheet1", end: "Sheet1", whole: "Sheet1" },
    range: { r1: 1, c1: 1, r2: 1, c2: 1, axis: null },
  });
});

test("a fill's structured column shift leaves external workbook groups alone", () => {
  const table = { columns: ["고정", "외부"] };
  for (const formula of ["[@Book]Sheet2!A1", "[#Book]Sheet2!A1", "[Book]Sheet2!A1"]) {
    assert.equal(FILL.shiftStructured(formula, 1, () => table), formula, formula);
  }
  assert.equal(FILL.shiftStructured("Sales[Q1]", 1, () => ({ columns: ["Q1", "Q2"] })), "Sales[Q2]");
});

test("clipboard shifts keep the external workbook prefix and move only the relative cell", async () => {
  const { document } = await createWorkspaceHarness();
  const win = document.defaultView;
  const grid = win.__CONSORSOFFICE_SHEET_GRID_UTILS__;
  const clip = win.__CONSORSOFFICE_CREATE_SHEET_CLIPBOARD__({
    grid,
    isFormulaStr: (s) => String(s).startsWith("="),
    getEntry: () => undefined,
    applyCellEdits: async () => {},
    clearExisting: async () => {},
  });
  const shift = clip.shiftFormula;
  assert.equal(
    shift("=SUM([Book.xlsx]Sheet2!A1:B2)+'[Book.xlsx]My Sheet'!C3+[1]D4", 1, 1),
    "=SUM([Book.xlsx]Sheet2!B2:C3)+'[Book.xlsx]My Sheet'!D4+[1]E5"
  );
  assert.equal(shift("=[Book]Sheet1!$A$1", 1, 1), "=[Book]Sheet1!$A$1");
  assert.equal(shift("=[Book]Sheet1!A1", -1, 0), "=[Book]Sheet1!#REF!");
});

test("trace, copilot structure remap and step parse ignore external workbook references", async () => {
  const h = await createWorkspaceHarness();
  const host = h.host;
  const grid = host.__CONSORSOFFICE_SHEET_GRID_UTILS__;
  const trace = host.__CONSORSOFFICE_SHEET_TRACE__;
  const externalOnly = { A1: { value: "", formula: "=[Book]Sheet1!A1" }, B1: { value: "", formula: "='[Book]Sheet1'!A1" } };
  assert.deepEqual(trace.boxesOf(externalOnly.A1.formula, "Sheet1", { rows: 10, cols: 5 }), []);
  assert.deepEqual(trace.boxesOf(externalOnly.B1.formula, "Sheet1", { rows: 10, cols: 5 }), []);
  assert.deepEqual(trace.externalRefsOf(externalOnly.A1.formula, "Sheet1"), []);
  assert.deepEqual(trace.externalRefsOf(externalOnly.B1.formula, "Sheet1"), []);
  const mixed = { A1: { value: "", formula: "=Sheet1!A2" }, A2: { value: "7", formula: "" } };
  const run = (map, at, direction) => trace.trace({
    map,
    sheets: { Sheet1: map, BookSheet1: { A2: { value: "99" } } },
    sheetName: "Sheet1",
    at,
    direction,
    levels: 1,
    extent: { rows: 10, cols: 5 },
    parseRef: grid.parseRef,
    refOf: grid.refOf,
  }).arrows;
  assert.equal(run(externalOnly, { row: 1, col: 1 }, "precedents").length, 0);
  assert.equal(run(externalOnly, { row: 1, col: 1 }, "dependents").length, 0);
  assert.equal(run(mixed, { row: 1, col: 1 }, "precedents").length, 1);
  const ops = host.__CONSORSOFFICE_COPILOT_SHEET_OPS__;
  const edit = { axis: "row", op: "insert", at: 2, count: 1 };
  assert.equal(
    ops.remapFormulaForStructureEdit("=[Book]Sheet2!A5+'[Book]Sheet2'!A5+Sheet2!A5", edit, "Sheet2", "Sheet1"),
    "=[Book]Sheet2!A5+'[Book]Sheet2'!A5+Sheet2!A6"
  );
  const steps = host.__CONSORSOFFICE_SHEET_FORMULA_STEPS__;
  const parsed = steps.parse("[Book]Sheet1!A1+1");
  assert.equal(parsed.error, undefined);
  assert.match(steps.show(parsed.root), /\[Book\]Sheet1!A1/);
});
