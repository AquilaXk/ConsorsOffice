import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { loadUiModule } from "./test-support/load-ui-module.mjs";
import { makeFixtureFile, pickFile } from "./test-support/fixture-files.mjs";
import { switchModule, studioItem } from "./test-support/modules.mjs";

// SHEET autofill and series contract (PD-907): damaged input, sheet bounds, built-in fill lists,
// hidden rows, dialog and drag state isolation, and save/restore of filled cells.

const UI = (name) => fileURLToPath(new URL("../crates/consorsoffice-app/ui/" + name, import.meta.url));
const ROOT = (rel) => fileURLToPath(new URL("../" + rel, import.meta.url));
const env = {};
for (const name of ["sheet-numfmt.js", "sheet-paste-core.js", "sheet-fill-core.js", "sheet-fill-series.js"]) loadUiModule(UI(name), env);
const core = env.__CONSORSOFFICE_SHEET_FILL_CORE__;
const series = env.__CONSORSOFFICE_SHEET_FILL_SERIES__;

const refOf = (r, c) => String.fromCodePoint(64 + c) + r;
const cellOf = (value, extra = {}) => ({ value: String(value), formula: "", ...extra });
const values = (result) => result.edits.map((edit) => edit.value);

test("fill planning refuses damaged options, non-integer counts and out-of-sheet bounds without throwing", () => {
  const base = {
    source: { r1: 1, c1: 1, r2: 1, c2: 1 },
    direction: "down",
    count: 2,
    cellAt: () => cellOf("1"),
    shiftFormula: (f) => f,
    refOf,
  };
  assert.deepEqual(core.planFill(null), { refused: "option" });
  const damaged = [
    { direction: "diagonal" },
    { mode: "series" },
    { count: NaN },
    { count: Infinity },
    { count: 1.5 },
    { count: "2" },
    { count: -1 },
    { count: 2 ** 53 },
    { source: null },
    { source: { r1: 1, c1: 1, r2: 1.5, c2: 1 } },
    { source: { r1: 2, c1: 1, r2: 1, c2: 1 } },
    { source: { r1: 1, c1: 1, r2: 1, c2: 1, r1: 0 } },
    { source: { r1: 1, c1: 1, r2: core.MAX_SHEET_ROWS + 1, c2: 1 } },
    { cellAt: null },
    { shiftFormula: null },
    { refOf: null },
    { tableFor: "Sales" },
  ];
  for (const bad of damaged) assert.deepEqual(core.planFill({ ...base, ...bad }), { refused: "option" }, JSON.stringify(bad));
  assert.deepEqual(core.planFill({ ...base, source: { r1: 1, c1: 1, r2: core.MAX_SHEET_ROWS, c2: 1 }, count: 1 }), { refused: "limit" }, "a huge source is refused before reading");
  assert.deepEqual(core.planFill({ ...base, source: { r1: core.MAX_SHEET_ROWS, c1: 1, r2: core.MAX_SHEET_ROWS, c2: 1 }, count: 1 }), { refused: "limit" }, "below the last row");
  assert.deepEqual(core.planFill({ ...base, source: { r1: 1, c1: 1, r2: 1, c2: 1 }, direction: "up", count: 1 }), { refused: "limit" }, "above row 1");
  assert.deepEqual(core.planFill({ ...base, source: { r1: 1, c1: core.MAX_SHEET_COLS, r2: 1, c2: core.MAX_SHEET_COLS }, direction: "right", count: 1 }), { refused: "limit" }, "right of the last column");
  assert.deepEqual(core.planFill({ ...base, source: { r1: 1, c1: 1, r2: 1, c2: 1 }, direction: "left", count: 1 }), { refused: "limit" }, "left of column 1");
  assert.deepEqual(core.planFill({ ...base, count: 0 }).edits, []);
  assert.deepEqual(values(core.planFill({ ...base, cellAt: () => cellOf("2"), count: 2 })), ["2", "2"]);
});

test("double-click fill end refuses damaged arguments and keeps its row boundaries", () => {
  assert.deepEqual(core.detectFillEnd(null, () => true, 10, 10), { refused: "option" });
  assert.deepEqual(core.detectFillEnd({ r1: 1, c1: 2, r2: 1, c2: 2 }, null, 10, 10), { refused: "option" });
  assert.deepEqual(core.detectFillEnd({ r1: 1, c1: 2, r2: 1, c2: 2 }, () => true, 10.5, 10), { refused: "option" });
  assert.deepEqual(core.detectFillEnd({ r1: 1, c1: 2, r2: 1, c2: 2 }, () => true, 10, core.MAX_SHEET_COLS + 1), { refused: "option" });
  assert.deepEqual(core.detectFillEnd({ r1: 2, c1: 2, r2: 1, c2: 2 }, () => true, 10, 10), { refused: "option" });
  assert.deepEqual(core.detectFillEnd({ r1: 1, c1: 2, r2: 1, c2: 2 }, () => true, 10, 1), { refused: "option" }, "source outside the max column");
  assert.equal(core.detectFillEnd({ r1: 10, c1: 2, r2: 10, c2: 2 }, () => true, 10, 10), null, "the last row has nowhere to fill");
  assert.deepEqual(core.detectFillEnd({ r1: 1, c1: 2, r2: 1, c2: 2 }, (r, c) => c === 1 && r <= 4, 10, 10), { end: 4 });
});

test("series planning refuses damaged ranges, options and callbacks; built-in lists are immutable", () => {
  const base = {
    range: { r1: 1, c1: 1, r2: 3, c2: 1 },
    axis: "cols",
    type: "linear",
    cellAt: (r) => cellOf(r),
    refOf,
    shiftFormula: (f) => f,
    maxRow: core.MAX_SHEET_ROWS,
    maxCol: core.MAX_SHEET_COLS,
  };
  assert.deepEqual(series.planSeries(null), { refused: "option" });
  const damaged = [
    [{ range: null }, "option"],
    [{ range: { r1: 1, c1: 1, r2: 3.5, c2: 1 } }, "option"],
    [{ range: { r1: 3, c1: 1, r2: 1, c2: 1 } }, "option"],
    [{ range: { r1: 0, c1: 1, r2: 3, c2: 1 } }, "option"],
    [{ range: { r1: 1, c1: 1, r2: core.MAX_SHEET_ROWS + 1, c2: 1 } }, "option"],
    [{ maxRow: NaN }, "option"],
    [{ maxRow: undefined }, "option"],
    [{ maxCol: 0 }, "option"],
    [{ maxRow: core.MAX_SHEET_ROWS + 1 }, "option"],
    [{ type: "linear", trend: "false" }, "option"],
    [{ type: "date", unit: "day", date1904: "false" }, "option"],
    [{ rowHidden: "yes" }, "option"],
    [{ cellAt: null }, "option"],
    [{ refOf: null }, "option"],
    [{ type: "auto", shiftFormula: null }, "option"],
    [{ type: "date", unit: "day", step: 1.5 }, "step"],
    [{ type: "date", unit: "day", step: 1e20 }, "step"],
    [{ step: "1" }, "option"],
    [{ step: null }, "option"],
    [{ stop: "5" }, "option"],
    [{ stop: undefined }, "option"],
    [{ stop: NaN }, "option"],
    [{ type: "bogus" }, "option"],
    [{ axis: "diagonal" }, "option"],
    [{ type: "date", unit: "century" }, "option"],
  ];
  for (const [bad, reason] of damaged) {
    const result = series.planSeries({ ...base, ...bad });
    assert.equal(result.refused, reason, JSON.stringify(bad));
    assert.equal(result.edits, undefined, "a refused plan writes nothing");
  }
  assert.deepEqual(values(series.planSeries({ ...base, step: 2 })), ["3", "5"]);
  assert.deepEqual(series.planSeries({ ...base, range: { r1: 1, c1: 1, r2: 5, c2: 1 }, type: "auto", maxRow: 3 }).refused, "option");

  const calendar = series.calendarOf(false);
  assert.equal(series.parseStopDate("45296", calendar), 45296);
  assert.equal(series.parseStopDate("45296.5", calendar), 45296.5);
  assert.equal(series.parseStopDate("-1", calendar), null);
  assert.equal(series.parseStopDate("0", calendar), null, "serial 0 is no 1900 date");
  assert.equal(series.parseStopDate("0", series.calendarOf(true)), 0, "serial 0 is the 1904 epoch");
  assert.equal(series.parseStopDate("2958466", calendar), null);
  assert.equal(series.calendarOf("true").max, 2958465, "only a real boolean true selects the 1904 system");

  assert.equal(Object.isFrozen(core.LOOP_SERIES), true);
  for (const list of Object.values(core.LOOP_SERIES)) assert.equal(Object.isFrozen(list), true);
  assert.equal(Object.isFrozen(series.TYPES), true);
  assert.equal(Object.isFrozen(series.UNITS), true);
  assert.throws(() => {
    "use strict";
    core.LOOP_SERIES.koWeek1.push("X");
  }, TypeError);
});

test("auto series skips hidden rows per column without leaking hidden state into the next plan", () => {
  const cells = { A1: "1", A2: "2", B1: "10", B2: "20" };
  const opts = {
    range: { r1: 1, c1: 1, r2: 5, c2: 2 },
    axis: "cols",
    type: "auto",
    cellAt: (r, c) => cellOf(cells[refOf(r, c)] ?? ""),
    refOf,
    shiftFormula: (f) => f,
    maxRow: 1048576,
    maxCol: 16384,
    rowHidden: (r) => r === 3,
  };
  const hidden = series.planSeries(opts);
  assert.deepEqual(hidden.edits.map((edit) => [edit.ref, edit.value]), [["A4", "4"], ["A5", "5"], ["B4", "40"], ["B5", "50"]]);
  const plain = series.planSeries({ ...opts, rowHidden: undefined });
  assert.deepEqual(plain.edits.map((edit) => edit.ref), ["A3", "A4", "A5", "B3", "B4", "B5"]);
  assert.deepEqual(plain.edits.map((edit) => edit.value), ["3", "4", "5", "30", "40", "50"]);
  assert.deepEqual(opts.rowHidden(3), true, "the options object is not mutated");
});

const MODEL = {
  sheets: [
    {
      name: "표",
      cells: [
        { ref: "A1", raw: "1" },
        { ref: "A2", raw: "2" },
        { ref: "B1", raw: "10", style: { bold: true } },
        { ref: "D1", raw: "x" },
      ],
    },
    {
      name: "표2",
      cells: [
        { ref: "A1", raw: "100" },
        { ref: "A2", raw: "200" },
      ],
    },
  ],
};

const cell = (d, ref) => d.querySelector(`#pane-sheet td[data-cell="${ref}"]`);
const text = (d, refs) => refs.map((ref) => cell(d, ref)?.textContent);
const key = (el, k, extra = {}) => el.dispatchEvent({ type: "keydown", key: k, target: el, ...extra });
const handleOf = (d) => d.querySelector("#sheet-viewport .sheet-fill-handle");
const previewOf = (d) => d.querySelector("#sheet-viewport .sheet-fill-preview");
const item = (d, act) => d.querySelector(`.md-item[data-sheet-act="${act}"]`);
const field = (d, id) => d.getElementById(id);

async function open(model = MODEL) {
  const h = await createWorkspaceHarness();
  switchModule(h.document, "SHEET");
  await flushAsyncTurns();
  await pickFile(h.document, makeFixtureFile("자동채우기.xlsx", model));
  await flushAsyncTurns(12);
  return h;
}

async function select(d, from, moves) {
  const start = cell(d, from);
  start.dispatchEvent({ type: "mousedown", target: start, button: 0, bubbles: true });
  start.dispatchEvent({ type: "mouseup", target: start, bubbles: true });
  for (const [k, n] of moves) for (let i = 0; i < n; i += 1) key(d.activeElement, k, { shiftKey: true });
  await flushAsyncTurns(2);
}

async function drag(d, target, release = {}) {
  const handle = handleOf(d);
  handle.dispatchEvent({ type: "mousedown", target: handle, button: 0, bubbles: true });
  const td = cell(d, target);
  td.dispatchEvent({ type: "mouseover", target: td, bubbles: true });
  td.dispatchEvent({ type: "mouseup", target: td, bubbles: true, ...release });
  await flushAsyncTurns(15);
}

async function act(h, name) {
  h.userClick(item(h.document, name));
  await flushAsyncTurns(25);
}

function choose(d, group, id, ids) {
  for (const other of ids) field(d, `sheet-series-${group}-${other}`).checked = other === id;
  const radio = field(d, `sheet-series-${group}-${id}`);
  radio.dispatchEvent({ type: "change", target: radio, bubbles: true });
}

test("the fill handle skips hidden rows and cancels its drag when the sheet changes", async () => {
  const h = await open();
  const { document, host } = h;
  host.__CONSORSOFFICE_SHEET_LAYOUT__.setHidden("표", "row", 3, 4, true);
  await select(document, "A1", [["ArrowDown", 1]]);
  await drag(document, "A6");
  assert.deepEqual(text(document, ["A1", "A2", "A3", "A4", "A5", "A6"]), ["1", "2", "", "", "5", "6"], "hidden rows keep their place and stay empty");
  await select(document, "A1", [["ArrowDown", 1]]);
  const handle = handleOf(document);
  handle.dispatchEvent({ type: "mousedown", target: handle, button: 0, bubbles: true });
  const td = cell(document, "A6");
  td.dispatchEvent({ type: "mouseover", target: td, bubbles: true });
  assert.equal(previewOf(document).hidden, false);
  await host.__CONSORSOFFICE_SHEET_CONTROLLER__.switchSheetTab("표2");
  await flushAsyncTurns(8);
  assert.equal(previewOf(document).hidden, true, "a drag does not stay over the newly active sheet");
  td.dispatchEvent({ type: "mouseup", target: td, bubbles: true });
  await flushAsyncTurns(8);
  assert.deepEqual(text(document, ["A1", "A2", "A3"]), ["100", "200", ""], "the old drag writes nothing on the new sheet");
});

test("the series dialog closes on sheet and module switches and a stale confirm writes nothing", async () => {
  const h = await open();
  const { document, host } = h;
  const tabs = () => host.__CONSORSOFFICE_SHEET_CONTROLLER__;
  await tabs().switchSheetTab("표2");
  await flushAsyncTurns(8);
  await select(document, "A1", [["ArrowDown", 1]]);
  await tabs().switchSheetTab("표");
  await flushAsyncTurns(8);
  await select(document, "A1", [["ArrowDown", 1]]);
  await act(h, "fill-series");
  assert.equal(field(document, "sheet-series-dialog").open, true);
  choose(document, "type", "linear", series.TYPES);
  field(document, "sheet-series-step").value = "1";
  await tabs().switchSheetTab("표2");
  await flushAsyncTurns(8);
  assert.equal(field(document, "sheet-series-dialog").open, false, "the dialog closes on a sheet switch");
  h.userClick(field(document, "btn-sheet-series-ok"));
  await flushAsyncTurns(15);
  assert.deepEqual(text(document, ["A1", "A2", "A3"]), ["100", "200", ""], "a stale confirm does not overwrite the new sheet");
  await select(document, "A1", [["ArrowDown", 1]]);
  await act(h, "fill-series");
  assert.equal(field(document, "sheet-series-dialog").open, true);
  await switchModule(document, "DOC");
  await flushAsyncTurns(8);
  assert.equal(field(document, "sheet-series-dialog").open, false, "the dialog closes when the module is left");
});

test("a fill handle and a series fill save to the workbook payload and reopen with the same cells and format", async () => {
  const first = await open();
  const d = first.document;
  const converts = [];
  const original = first.host.__CONSORSOFFICE_TEST_IPC__;
  first.host.__CONSORSOFFICE_TEST_IPC__ = async (command, payload) => {
    if (command === "convert_document_format") converts.push(JSON.parse(String(payload)));
    return original(command, payload);
  };
  await select(d, "A1", [["ArrowDown", 1]]);
  await drag(d, "A5");
  assert.deepEqual(text(d, ["A1", "A2", "A3", "A4", "A5"]), ["1", "2", "3", "4", "5"]);
  await select(d, "B1", [["ArrowDown", 2]]);
  await act(first, "fill-series");
  choose(d, "type", "linear", series.TYPES);
  field(d, "sheet-series-step").value = "5";
  first.userClick(field(d, "btn-sheet-series-ok"));
  await flushAsyncTurns(25);
  assert.deepEqual(text(d, ["B1", "B2", "B3"]), ["10", "15", "20"]);
  assert.equal(cell(d, "B3").style.fontWeight, "600", "the series carries the start cell's format");
  first.userClick(studioItem(d, "studio-save"));
  await flushAsyncTurns(12);
  const payload = converts.find((body) => body.targetFormat === "xlsx" && Array.isArray(body.sheets));
  assert.ok(payload, "save sends the xlsx workbook payload");
  const saved = payload.sheets.find((sheet) => sheet.name === "표");
  assert.ok(saved, "the active sheet is saved");
  const byRef = Object.fromEntries(saved.cells.map((c) => [c.ref, c]));
  assert.equal(byRef.A5?.raw, "5");
  assert.equal(byRef.B3?.raw, "20");
  assert.ok(byRef.B3?.style, "the copied format is saved");

  const second = await open({ sheets: [saved] });
  await flushAsyncTurns(8);
  const d2 = second.document;
  assert.deepEqual(text(d2, ["A1", "A2", "A3", "A4", "A5", "B1", "B2", "B3"]), ["1", "2", "3", "4", "5", "10", "15", "20"]);
  assert.equal(cell(d2, "B3").style.fontWeight, "600");
});

test("parity rows, policy decisions and third-party notices cross-reference the autofill modules", () => {
  const parity = fs.readFileSync(ROOT("docs/parity/sheet.md"), "utf8");
  const policy = fs.readFileSync(ROOT("docs/policy-decisions.md"), "utf8");
  const notices = fs.readFileSync(ROOT("THIRD_PARTY_NOTICES.md"), "utf8");
  const rows = parity.split("\n").filter((line) => /^\|.*\|.*ui\/sheet-fill-(?:menu|series|ui)\.js/.test(line));
  assert.ok(rows.length >= 1, "the sheet parity row names the fill modules");
  for (const row of rows) {
    for (const [, rel] of row.matchAll(/`?(ui\/sheet-[a-z0-9-]+\.js)`?/g)) {
      assert.equal(fs.existsSync(ROOT("crates/consorsoffice-app/" + rel)), true, rel);
    }
    for (const [id] of row.matchAll(/PD-\d+/g)) {
      assert.match(policy, new RegExp("^## " + id + "[ :\\u2014]", "m"), id + " in " + row.slice(0, 80));
    }
  }
  assert.match(notices, /`crates\/consorsoffice-app\/ui\/sheet-fill-series\.js`/);
  assert.match(notices, /`sheet-fill-menu\.js`/);
  assert.match(policy, /^## PD-444[ :]/m);
  assert.match(policy, /^## PD-608[ :]/m);
  assert.match(policy, /^## PD-907[ :]/m);
});
