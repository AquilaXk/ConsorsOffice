import assert from "node:assert/strict";
import test from "node:test";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { makeFixtureFile, pickFile } from "./test-support/fixture-files.mjs";
import { switchModule } from "./test-support/modules.mjs";

// Sheet array formula and dynamic array contract: spill placement refuses damaged sizes and lists, the formula
// evaluation steps refuse hostile array constants and array answers, and the workbook model refuses partial writes
// to an array area (clear, copy-in, edit, fill), including across sheet and module switches.

test("damaged spill sizes, entries and lists are refused without touching the model", async () => {
  const { host } = await createWorkspaceHarness();
  const spill = host.__CONSORSOFFICE_SHEET_SPILL__;
  const map = {
    A1: { value: "1", formula: "=SEQUENCE(3)", spillRows: 3, spillCols: 1 },
    A2: { value: "2", formula: "", spillOf: "A1" },
  };
  assert.deepEqual(spill.areaOf(map, "A2"), { anchor: "A1", r0: 1, c0: 1, r1: 3, c1: 1 });
  for (const dims of [
    { spillRows: Infinity, spillCols: 1 },
    { spillRows: 3 },
    { spillRows: -1, spillCols: 1 },
    { spillRows: 1_048_577, spillCols: 1 },
    { spillRows: 2, spillCols: 16_385 },
  ]) {
    const damaged = { A1: { value: "1", formula: "=SEQUENCE(3)", ...dims }, A2: { value: "2", formula: "", spillOf: "A1" } };
    assert.equal(spill.areaOf(damaged, "A1"), null, JSON.stringify(dims));
    assert.equal(spill.areaOf(damaged, "A2"), null, JSON.stringify(dims));
    assert.deepEqual(spill.areasOf(damaged), [], JSON.stringify(dims));
  }
  const before = JSON.stringify(map);
  for (const bad of [
    null,
    { cell: "??", rows: 1, cols: 1 },
    { cell: "A1", rows: Infinity, cols: 1 },
    { cell: "A1", rows: -1, cols: 1 },
    { cell: "A1", rows: 3, cols: 0 },
    { cell: "A1", rows: 0, cols: 1 },
    { cell: "A1", rows: 1_048_577, cols: 1 },
    { cell: "A1", rows: 3, cols: 1, blocked: "false" },
  ]) {
    assert.equal(spill.applyInfo(map, bad, () => "x"), false, JSON.stringify(bad));
  }
  assert.equal(JSON.stringify(map), before, "a refused entry leaves the model as it was");
  const sheets = {
    S: {
      A1: { value: "1", formula: "=SEQUENCE(3)", spillRows: 3, spillCols: 1 },
      A2: { value: "2", formula: "", spillOf: "A1" },
    },
  };
  spill.replaceAll(sheets, [
    { sheet: "S", cell: "A1", rows: 1_000_000_000, cols: 1, blocked: false, values: ["1"] },
    { sheet: "S", cell: "A1", rows: 2, cols: 1, blocked: false, values: ["1"] },
    { sheet: "S", cell: "A1", rows: 2, cols: 1, blocked: false, values: ["1", "2"], links: [false] },
    { sheet: "S", cell: "A1", rows: 2, cols: 1, blocked: false, values: ["1", "2"] },
  ]);
  assert.equal(sheets.S.A2.value, "2", "only the well-formed answer fills the area");
  assert.equal(sheets.S.A2.spillOf, "A1");
  assert.equal(sheets.S.A1.spillRows, 2);
  assert.deepEqual(spill.areasOf(sheets.S), ["A1:A2"]);
});

test("lock payload treats only exact flags as unlocked and keeps damaged cells locked", async () => {
  const { host } = await createWorkspaceHarness();
  const spill = host.__CONSORSOFFICE_SHEET_SPILL__;
  const layout = { protectOf: () => ({ on: true, ranges: [] }), unlockedOf: () => [] };
  const map = {
    A1: { value: "1", formula: "", style: { unlocked: "false", locked: true } },
    A2: { value: "2", formula: "", style: { unlocked: "false" } },
    A3: { value: "3", formula: "", style: { unlocked: true } },
  };
  assert.deepEqual(spill.lockPayload("S", map, layout), {
    unlocked: [[3, 1, 1]],
    locked: [[1, 1, 1]],
    rows: [],
    cols: [],
  });
});

test("formula step array summaries and array answers validate shape", async () => {
  const { host } = await createWorkspaceHarness();
  const steps = host.__CONSORSOFFICE_SHEET_FORMULA_STEPS__;
  assert.equal(steps.formatArraySummary(2, 2, ["1", "2", "3", "4"]), "{1,2;3,4}");
  for (const [rows, cols, values] of [
    [Infinity, 1, ["1"]],
    [NaN, 1, ["1"]],
    [-1, 1, ["1"]],
    [0, 1, []],
    [1, 16385, Array(16385).fill("1")],
    [2, 2, ["1"]],
    [2, 2, ["1", "2", "3", "4", "5"]],
    [1, 1, "not-an-array"],
    [1_048_576, 16_384, []],
  ]) {
    assert.equal(steps.formatArraySummary(rows, cols, values), null, `${rows}x${cols}`);
  }
  assert.equal(steps.formatArraySummary(1, 2, ["가", "나"], true), '{"가","나"}');
  const escaped = '{"a""}b",2}';
  const parsed = steps.parse(escaped);
  assert.ok(parsed.root, "an escaped quote before a brace stays inside the array constant");
  assert.equal(steps.show(parsed.root, null), escaped);
  assert.equal(steps.parse("1+\u000b2").error, "unsupported");
  const broken = steps.createEvaluation({
    formula: "A1",
    sheet: "Sheet1",
    ref: "Z1",
    evaluate: async () => ({ kind: "array", rows: Infinity, cols: 1, values: ["1"] }),
    cellFormula: () => "",
  });
  broken.start();
  assert.deepEqual(await broken.evaluateNext(), { error: "unsupported" });
});

function clipboard(host, entries, said) {
  const grid = host.__CONSORSOFFICE_SHEET_GRID_UTILS__;
  const edits = [];
  const clip = host.__CONSORSOFFICE_CREATE_SHEET_CLIPBOARD__({
    grid: { ...grid, colWidth: () => 80 },
    isFormulaStr: (s) => String(s).startsWith("="),
    getEntry: (ref) => entries[ref],
    getSheetName: () => "S",
    feedback: (text) => said.push(text),
    applyCellEdits: async (list) => {
      edits.push(...list);
      return true;
    },
    clearExisting: () => [],
  });
  return { clip, edits };
}

test("clearing, cutting or pasting a block into part of an array is refused, but the whole area is allowed", async () => {
  const { host } = await createWorkspaceHarness();
  const said = [];
  const entries = {
    A1: { value: "1", formula: "=SEQUENCE(3)", spillRows: 3, spillCols: 1 },
    A2: { value: "2", formula: "", spillOf: "A1" },
    A3: { value: "3", formula: "", spillOf: "A1" },
    C1: { value: "x", formula: "" },
  };
  const { clip, edits } = clipboard(host, entries, said);
  assert.equal(await clip.clearRanges([{ r1: 2, c1: 1, r2: 2, c2: 1 }]), false);
  assert.deepEqual(edits, []);
  assert.deepEqual(said, ["배열의 일부분을 변경할 수 없음"]);
  said.length = 0;
  assert.equal(
    await clip.clearRanges([
      { r1: 2, c1: 1, r2: 2, c2: 1 },
      { r1: 1, c1: 3, r2: 1, c2: 3 },
    ]),
    false,
    "one range cutting the array refuses the whole clear"
  );
  assert.deepEqual(edits, []);
  assert.deepEqual(said, ["배열의 일부분을 변경할 수 없음"]);
  // In-app copy of a normal cell pasted on a result cell is refused too.
  const store = {};
  const copied = clip.onCopy({ preventDefault() {}, clipboardData: { setData: (type, value) => { store[type] = value; } } }, { r1: 1, c1: 3, r2: 1, c2: 3 });
  assert.equal(copied, true);
  said.length = 0;
  assert.equal(await clip.pasteText(store["text/plain"], { r1: 2, c1: 1, r2: 2, c2: 1 }), null);
  assert.deepEqual(edits, []);
  assert.deepEqual(said, ["배열의 일부분을 변경할 수 없음"]);
  // Clearing the whole array (its anchor included) is allowed.
  said.length = 0;
  assert.notEqual(await clip.clearRanges([{ r1: 1, c1: 1, r2: 3, c2: 1 }]), false);
  assert.equal(edits.length, 3);
  assert.deepEqual(edits.map((e) => e.ref), ["A1", "A2", "A3"]);
});

test("structured reference parsing refuses empty and control-character column names", async () => {
  const { host } = await createWorkspaceHarness();
  const point = host.__CONSORSOFFICE_SHEET_FORMULA_POINT__;
  const table = { name: "T", columns: ["", "a\u0001b", "c"], header: true, totals: false };
  const box = (t) => ({ r1: 1, c1: 1, r2: 2, c2: 3 });
  assert.equal(point.resolveStructured("T[[]]", [table], box, { r: 2, c: 1 }), null);
  assert.equal(point.resolveStructured("T[[a\u0001b]]", [table], box, { r: 2, c: 1 }), null);
  assert.deepEqual(point.resolveStructured("T[[c]]", [table], box, { r: 2, c: 4 }), { r1: 2, c1: 3, r2: 2, c2: 3, axis: null });
});

test("a sheet or module switch closes the formula evaluation dialog and drops its evaluation", async () => {
  const h = await createWorkspaceHarness();
  switchModule(h.document, "SHEET");
  await flushAsyncTurns(6);
  await pickFile(h.document, makeFixtureFile("eval.xlsx", {
    sheets: [
      { name: "Sheet1", cells: [{ ref: "A1", raw: "2" }, { ref: "C1", raw: "=A1+1" }] },
      { name: "Sheet2", cells: [{ ref: "A1", raw: "7" }] },
    ],
  }));
  await flushAsyncTurns(10);
  const d = h.document;
  const cell = (ref) => d.querySelector(`#pane-sheet td[data-cell="${ref}"]`);
  const act = (name) => d.querySelector(`.md-item[data-sheet-act="${name}"]`);
  const dialog = () => d.getElementById("sheet-evalformula-dialog");
  const tab = (name) => [...d.querySelectorAll("#sheet-tab-bar .sheet-tab-btn[data-sheet-tab]")].find((t) => t.dataset.sheetTab === name);
  cell("C1").focus();
  await flushAsyncTurns(2);
  h.userClick(act("formula-eval"));
  await flushAsyncTurns(4);
  assert.equal(dialog().open, true);
  switchModule(d, "DOC");
  await flushAsyncTurns(4);
  assert.equal(dialog().open, false, "leaving the sheet module closes the dialog");
  switchModule(d, "SHEET");
  await flushAsyncTurns(8);
  cell("C1").focus();
  await flushAsyncTurns(2);
  h.userClick(act("formula-eval"));
  await flushAsyncTurns(4);
  assert.equal(dialog().open, true);
  h.userClick(tab("Sheet2"));
  await flushAsyncTurns(20);
  assert.equal(dialog().open, false, "switching sheets closes the dialog");
});
