import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { loadUiModule } from "./test-support/load-ui-module.mjs";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { switchModule } from "./test-support/modules.mjs";
import { demoHtml } from "./test-support/demo-fixtures.mjs";

// Row and column outline contract (PD-208, PD-229, PD-901): malformed targets and stored outlines fail
// closed, folds stay apart from hidden rows, structure answers move the groups, and a sheet or module
// switch closes the group dialog without applying it to the new sheet.

const UI = (name) => fileURLToPath(new URL("../crates/consorsoffice-app/ui/" + name, import.meta.url));
const parseRef = (text) => {
  const m = /^([A-Z]+)(\d+)$/.exec(String(text));
  return m ? { col: [...m[1]].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0), row: Number(m[2]) } : null;
};
const refOf = (r, c) => String.fromCharCode(64 + c) + r;
const env = { __CONSORSOFFICE_SHEET_GRID_UTILS__: { refOf, parseRef } };
loadUiModule(UI("sheet-row-height.js"), env);
loadUiModule(UI("sheet-layout.js"), env);
loadUiModule(UI("sheet-outline.js"), env);
const O = env.__CONSORSOFFICE_SHEET_OUTLINE__;
const L = env.__CONSORSOFFICE_SHEET_LAYOUT__;

const STRUCTURE = { session: "s1", formulas: [], changed: [], circular: false, merges: [], hiddenRows: [], hiddenCols: [], widths: [], rules: {} };

test("group, ungroup and fold refuse malformed targets, axes and flags without corrupting an outline", () => {
  for (const call of [
    () => O.group({}, "row", 5, 3),
    () => O.group({}, "row", 0, 3),
    () => O.group({}, "row", 1.5, 3),
    () => O.group({}, "row", "1", 3),
    () => O.group({}, "row", 1, null),
    () => O.group({}, "row", 1, O.MAX_ROWS + 1),
    () => O.group({}, "col", 1, O.MAX_COLS + 1),
    () => O.group({}, "bad", 1, 3),
    () => O.group(null, "row", 1, 3),
    () => O.group({ rows: "oops" }, "row", 1, 3),
    () => O.ungroup({ rows: [[1, 5, 2]] }, "row", 5, 3),
    () => O.ungroup({ rows: [[1, 5, 2]] }, "row", 1.5, 3),
    () => O.ungroup({ rows: [[1, 5, 2]] }, "bad", 1, 3),
    () => O.fold({ rows: [[1, 5, 1]] }, "row", 5, 3, true),
    () => O.fold({ rows: [[1, 5, 1]] }, "row", 1.5, 3, true),
    () => O.fold({ rows: [[1, 5, 1]] }, "row", 1, 3, "yes"),
    () => O.fold({ rows: [[1, 5, 1]] }, "bad", 1, 3, true),
  ]) {
    assert.equal(call().error, "invalid");
  }
  assert.equal(O.group({}, "row", 1, 100001).error, "limit");
  assert.equal(O.group({}, "row", 1, O.MAX_ROWS).error, "limit");
  assert.deepEqual(O.group({}, "col", 1, O.MAX_COLS).outline.cols, [[1, O.MAX_COLS, 1]]);
  const base = O.group(O.group({}, "row", 3, 9).outline, "row", 5, 6).outline;
  const folded = O.setFolded(base, "row", O.groups(base, "row").find((g) => g.level === 2), true);
  assert.deepEqual(folded.foldedRows, [[5, 6]]);
  // A bad group, flag or level leaves the folded state alone instead of folding everything or nothing.
  assert.deepEqual(O.setFolded(folded, "row", { level: 2, first: 5, last: 99 }, false).foldedRows, [[5, 6]]);
  assert.deepEqual(O.setFolded(folded, "row", { level: 2, first: 5, last: 6 }, "no").foldedRows, [[5, 6]]);
  assert.deepEqual(O.setFolded(folded, "bad", { level: 2, first: 5, last: 6 }, false).foldedRows, [[5, 6]]);
  assert.deepEqual(O.showLevel(folded, "row", 0).foldedRows, [[5, 6]]);
  assert.deepEqual(O.showLevel(folded, "row", 9).foldedRows, [[5, 6]]);
  assert.deepEqual(O.showLevel(folded, "row", "2").foldedRows, [[5, 6]]);
  assert.deepEqual(O.showLevel(folded, "bad", 2).foldedRows, [[5, 6]]);
  // The summary side still picks the summary row when it is above or to the left.
  const above = O.group({ summaryAbove: true }, "row", 3, 5).outline;
  assert.deepEqual(O.fold(above, "row", 2, 2, true).outline.foldedRows, [[3, 5]]);
  const left = O.group({ summaryLeft: true }, "col", 2, 4).outline;
  assert.deepEqual(O.fold(left, "col", 1, 1, true).outline.foldedCols, [[2, 4]]);
  // Reading a damaged outline is safe and non-hiding.
  assert.equal(O.maxLevel({ rows: "bad" }, "row"), 0);
  assert.deepEqual(O.groups({ rows: [[5, 3, 1]] }, "row"), []);
  assert.equal(O.isFolded({ rows: [], foldedRows: [[1, 2]] }, "row", { level: 1, first: 1, last: 2 }), false);
  assert.equal(O.hasGroups({ rows: "bad" }), false);
  assert.deepEqual(O.clear({ summaryAbove: "yes", summaryLeft: 1 }), {});
});

test("a damaged stored outline is sanitized and an invalid fold never hides rows or columns", () => {
  L.replaceAll({
    S: {
      outline: {
        rows: [[1, 4, 1], [3, 5, 2], [5, 3, 1], [0, 2, 1], [1.5, 2, 1], [1, 1048577, 1], [1, 2, 8], "x"],
        foldedRows: [[2, 3], [4, 2], [0, 1], [1, 2], ["x", 2], [5, 9]],
        foldedCols: "bad",
        openRows: [[1, 4, 1], [2, 3, 2], [5, 6, 2], [1.5, 2, 1]],
        summaryAbove: "yes",
        summaryLeft: true,
      },
    },
  });
  assert.deepEqual(L.outlineOf("S"), { rows: [[1, 4, 1]], foldedRows: [[1, 3]], summaryLeft: true });
  assert.deepEqual([1, 2, 3, 4, 5].map((r) => L.rowHidden("S", r)), [true, true, true, false, false]);
  assert.equal(L.colHidden("S", 1), false);
  assert.deepEqual(L.get("S").hiddenRows, [], "the user's hidden rows stay empty");
  for (const bad of ["bad", { rows: "bad" }, { rows: [[5, 3, 1]] }]) {
    L.replaceAll({ S: { outline: bad } });
    assert.equal(L.outlineOf("S"), null, JSON.stringify(bad));
    assert.equal(L.rowHidden("S", 1), false);
  }
  // Repeated folded runs are merged, not applied twice.
  L.replaceAll({ S: { outline: { rows: [[1, 2, 1]], foldedRows: [[1, 2], [1, 2]] } } });
  assert.deepEqual(L.outlineOf("S"), { rows: [[1, 2, 1]], foldedRows: [[1, 2]] });
  // An open group cannot be the folded group itself, and a valid nested open group survives the round trip.
  L.replaceAll({ S: { outline: { rows: [[1, 4, 1]], foldedRows: [[1, 4]], openRows: [[1, 4, 1]] } } });
  assert.deepEqual(L.outlineOf("S"), { rows: [[1, 4, 1]], foldedRows: [[1, 4]] });
  const nested = {
    rows: [[3, 4, 1], [5, 6, 2], [7, 9, 1]],
    cols: [[2, 2, 1], [3, 3, 2], [4, 5, 1]],
    foldedRows: [[3, 9]],
    foldedCols: [[2, 5]],
    openRows: [[5, 6, 2]],
    openCols: [[3, 3, 2]],
    summaryAbove: true,
  };
  L.replaceAll({ S: { outline: nested } });
  assert.deepEqual(L.getAll(), { S: { outline: nested } });
  L.replaceAll(L.getAll());
  assert.deepEqual(L.outlineOf("S"), nested);
  L.setOutline("T", { rows: [[5, 3, 1]] });
  assert.equal(L.outlineOf("T"), null);
  L.setOutline("T", nested);
  assert.deepEqual(L.outlineOf("T"), nested);
});

test("folded columns stay apart from hidden columns and a structure answer moves the outline", () => {
  const nested = {
    rows: [[3, 4, 1], [5, 6, 2], [7, 9, 1]],
    cols: [[3, 5, 1]],
    foldedRows: [[3, 9]],
    foldedCols: [[3, 5]],
    openRows: [[5, 6, 2]],
    summaryAbove: true,
  };
  L.replaceAll({ S: { hiddenRows: [[2, 2]], hiddenCols: [[2, 2]], outline: nested } });
  assert.deepEqual(L.hiddenRunsOf("S"), { hidden: [[2, 9]], filtered: [] }, "the engine sees the union of user and folded rows");
  assert.deepEqual(L.hiddenColRuns("S"), [[2, 5]]);
  assert.deepEqual([2, 3, 4, 5, 6, 10].map((r) => L.rowHidden("S", r)), [true, true, true, true, true, false]);
  assert.deepEqual([2, 3, 4, 5, 6].map((c) => L.colHidden("S", c)), [true, true, true, true, false]);
  // Unfolding rows gives back only the group's rows; the user's hidden row and the folded columns stay.
  const shown = O.fold(nested, "row", 2, 2, false).outline;
  L.setSheet("S", { outline: shown, hiddenRows: [[2, 2]], hiddenCols: [[2, 2]], filter: null });
  assert.deepEqual([2, 3, 4, 5, 6, 7, 8, 9].map((r) => L.rowHidden("S", r)), [true, false, false, false, false, false, false, false]);
  assert.equal(L.colHidden("S", 4), true);
  // The structure answer of an insert carries the moved open group and keeps the hidden columns separate.
  const moved = {
    rows: [[4, 5, 1], [6, 7, 2], [8, 10, 1]],
    cols: [[3, 5, 1]],
    foldedRows: [[4, 10]],
    foldedCols: [[3, 5]],
    openRows: [[6, 7, 2]],
    summaryAbove: true,
  };
  L.setSheet("S", { ...STRUCTURE, outline: moved, hiddenRows: [[2, 2]], hiddenCols: [[2, 2]], filter: null });
  assert.deepEqual(L.outlineOf("S"), moved);
  assert.equal(L.rowHidden("S", 4) && L.rowHidden("S", 10) && !L.rowHidden("S", 11), true);
  assert.equal(L.colHidden("S", 3) && !L.colHidden("S", 6), true);
});

async function open() {
  const requests = [];
  const harness = await createWorkspaceHarness({
    transformHtml: demoHtml,
    tauriInvoke: async (command, args) => {
      if (command === "get_workspace_bootstrap") return JSON.stringify({ platform: "macOS", shortcutModifier: "⌘", sheetSessions: true, openTabs: [] });
      if (command === "evaluate_sheet") {
        const body = JSON.parse(args.payload);
        requests.push(body);
        if (body.sessionAction === "structure") return { ...STRUCTURE, ...(body.outline ? { outline: body.outline } : {}) };
        return { open: { session: "s1" }, apply: { session: "s1", changed: [], circular: false }, close: { closed: true } }[body.sessionAction] ?? {};
      }
      return { status: "ok" };
    },
  });
  switchModule(harness.document, "SHEET");
  await flushAsyncTurns();
  const { document, userClick } = harness;
  const viewport = document.getElementById("sheet-viewport");
  viewport.clientHeight = 520;
  viewport.clientWidth = 960;
  viewport.scrollTop = 0;
  viewport.scrollLeft = 0;
  const act = async (name) => {
    userClick(document.querySelector(`.md-item[data-sheet-act="${name}"]`));
    await flushAsyncTurns(20);
  };
  const selectRows = (first, last) => {
    for (const [row, shiftKey] of [[first, false], [last, true]]) {
      const th = document.querySelector(`#pane-sheet th[data-row="${row}"]`);
      th.dispatchEvent({ type: "mousedown", target: th, shiftKey, button: 0 });
    }
  };
  const selectCells = (first, last) => {
    for (const [ref, shiftKey] of [[first, false], [last, true]]) {
      const td = document.querySelector(`#pane-sheet td[data-cell="${ref}"]`);
      td.dispatchEvent({ type: "mousedown", target: td, shiftKey, button: 0 });
    }
  };
  const layout = () => harness.host.__CONSORSOFFICE_SHEET_LAYOUT__;
  return { ...harness, act, selectRows, selectCells, layout, requests };
}

test("a sheet or module switch closes the group dialog and does not apply it to the new sheet", async () => {
  const { document, act, selectCells, layout, userClick } = await open();
  const dialog = () => document.getElementById("sheet-group-dialog");
  selectCells("B2", "C4");
  await act("group");
  assert.equal(dialog().open, true);
  userClick(document.querySelector('.sheet-tab-btn[data-sheet-tab="Sheet2"]'));
  await flushAsyncTurns(20);
  assert.equal(dialog().open, false, "a sheet switch closes the group dialog");
  assert.equal(layout().outlineOf("Sheet1"), null);
  assert.equal(layout().outlineOf("Sheet2"), null);

  userClick(document.querySelector('.sheet-tab-btn[data-sheet-tab="Sheet1"]'));
  await flushAsyncTurns(20);
  selectCells("B2", "C4");
  await act("group");
  assert.equal(dialog().open, true);
  switchModule(document, "DOC");
  await flushAsyncTurns();
  assert.equal(dialog().open, false, "a module switch closes the group dialog");
  switchModule(document, "SHEET");
  await flushAsyncTurns();
  assert.equal(layout().outlineOf("Sheet1"), null);
});

test("a row edit sends the outline and applies the engine answer while keeping the frozen pane and tab colour", async () => {
  const { document, act, selectCells, layout, requests } = await open();
  const nested = {
    rows: [[3, 4, 1], [5, 6, 2], [7, 9, 1]],
    foldedRows: [[3, 9]],
    openRows: [[5, 6, 2]],
    summaryAbove: true,
  };
  layout().replaceAll({ Sheet1: { outline: nested, freeze: { rows: 1, cols: 0 }, tabColor: "3366cc" } });
  const td = document.querySelector('#pane-sheet td[data-cell="A2"]');
  td.dispatchEvent({ type: "mousedown", target: td, button: 0, bubbles: true });
  td.dispatchEvent({ type: "mouseup", target: td, button: 0, bubbles: true });
  await act("row-insert-above");
  const sent = requests.filter((r) => r.sessionAction === "structure").at(-1);
  assert.deepEqual(sent.outline, nested);
  assert.deepEqual(layout().outlineOf("Sheet1"), nested, "the engine's answer replaces the outline");
  assert.deepEqual(layout().freezeOf("Sheet1"), { rows: 1, cols: 0 });
  assert.equal(layout().tabColorOf("Sheet1"), "3366cc");
  assert.equal(layout().rowHidden("Sheet1", 5), true);
  assert.equal(layout().rowHidden("Sheet1", 10), false);
  assert.ok(document);
  assert.ok(selectCells);
});

test("outline bars follow the active sheet and each sheet keeps its own groups", async () => {
  const { document, act, selectRows, layout, userClick } = await open();
  selectRows(3, 5);
  await act("group");
  layout().setOutline("Sheet2", { cols: [[2, 3, 1]], foldedCols: [[2, 3]] });
  const rowsSide = document.getElementById("sheet-outline-rows");
  const colsSide = document.getElementById("sheet-outline-cols");
  assert.equal(rowsSide.hidden, false);
  assert.equal(colsSide.hidden, true);
  userClick(document.querySelector('.sheet-tab-btn[data-sheet-tab="Sheet2"]'));
  await flushAsyncTurns(20);
  assert.equal(rowsSide.hidden, true, "the row groups of Sheet1 are not drawn on Sheet2");
  assert.equal(colsSide.hidden, false, "Sheet2 shows its own column group");
  assert.equal(colsSide.querySelectorAll(".outline-toggle").length, 1);
  assert.equal(colsSide.querySelector(".outline-toggle").dataset.folded, "true");
  userClick(document.querySelector('.sheet-tab-btn[data-sheet-tab="Sheet1"]'));
  await flushAsyncTurns(20);
  assert.equal(rowsSide.hidden, false);
  assert.equal(colsSide.hidden, true);
  assert.deepEqual(layout().outlineOf("Sheet1").rows, [[3, 5, 1]]);
  assert.deepEqual(layout().outlineOf("Sheet2").cols, [[2, 3, 1]]);
});
