import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { loadUiModule } from "./test-support/load-ui-module.mjs";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { makeFixtureFile, pickFile } from "./test-support/fixture-files.mjs";
import { switchModule, studioItem } from "./test-support/modules.mjs";

// Sheet merged-cell contract (PD-194, PD-454, PD-904): merge/unmerge, selection and editing inside a
// merged range, delete, copy/cut, save/restore and damaged JSON or file input all fail closed, and a
// sheet or module switch never applies a merge to another sheet.

const UI = (name) => fileURLToPath(new URL("../crates/consorsoffice-app/ui/" + name, import.meta.url));
const parseRef = (text) => {
  const m = /^([A-Z]+)(\d+)$/.exec(String(text));
  if (!m) return null;
  const col = [...m[1]].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0);
  const row = Number(m[2]);
  return col >= 1 && col <= 16384 && row >= 1 && row <= 1048576 ? { row, col } : null;
};
const refOf = (r, c) => String.fromCharCode(64 + c) + r;
const env = { __CONSORSOFFICE_SHEET_GRID_UTILS__: { refOf, parseRef } };
loadUiModule(UI("sheet-row-height.js"), env);
loadUiModule(UI("sheet-layout.js"), env);
const L = env.__CONSORSOFFICE_SHEET_LAYOUT__;

test("damaged merge lists are sanitized fail-closed and never overlap in a sheet", () => {
  L.replaceAll({
    S: {
      merges: [
        "A1:B2", "B2:A1", "A1:A1", "A1", "A1:B2:C3", "A0:B1", "A1:XFE2", "A1:B2",
        "B2:C3", "C3:D3", "E5:F6", 5, null, true, { r1: 1 },
      ],
    },
  });
  assert.deepEqual(L.toJson(L.get("S")).merges, ["A1:B2", "C3:D3", "E5:F6"]);
  assert.equal(L.mergeAt("S", 1, 1)?.r2, 2);
  assert.equal(L.mergeAt("S", 3, 2), null, "the overlapping merge was dropped");
  assert.deepEqual(L.mergesIn("S", 2, 2, 3, 3), [{ r1: 1, c1: 1, r2: 2, c2: 2 }, { r1: 3, c1: 3, r2: 3, c2: 4 }]);
  for (const bad of [{ merges: "A1:B2" }, { merges: {} }, { merges: [1, "x"] }]) {
    L.replaceAll({ S: bad });
    assert.deepEqual(L.getAll().S?.merges ?? [], []);
  }
  L.replaceAll({});
});

test("adding and removing merges refuses damaged rectangles and keeps overlapping valid ones replaced", () => {
  L.replaceAll({ S: { merges: ["B2:C3"] } });
  const version = L.version();
  for (const args of [
    [2, 2, 2, 2], [3, 2, 2, 3], [0, 1, 2, 2], [1, 1, 1048577, 2], [1, 1, 2, 16385],
    [1.5, 1, 2, 2], ["1", 1, 2, 2], [NaN, 1, 2, 2], [null, 1, 2, 2],
  ]) {
    assert.equal(L.addMerge("S", ...args), false, JSON.stringify(args));
  }
  assert.equal(L.version(), version, "a refused add leaves the layout and its version alone");
  assert.deepEqual(L.toJson(L.get("S")).merges, ["B2:C3"], "a single-cell add inside a merge does not remove it");
  assert.equal(L.addMerge("S", 3, 3, 4, 4), true);
  assert.deepEqual(L.toJson(L.get("S")).merges, ["C3:D4"], "a valid overlapping add replaces the old merge");
  for (const args of [["1", 1, 2, 2], [2, 2, 1, 1], [1, 1, 1048577, 2], [1, 1, 0, 2], [1.5, 1, 2, 2]]) {
    assert.equal(L.removeMerges("S", ...args), 0);
  }
  assert.deepEqual(L.toJson(L.get("S")).merges, ["C3:D4"]);
  assert.equal(L.removeMerges("S", 3, 3, 3, 3), 1, "removing a merge by its anchor cell works");
  assert.deepEqual(L.toJson(L.get("S")).merges ?? [], []);
  assert.equal(L.removeMerges("Missing", 1, 1, 2, 2), 0);
  assert.equal(L.mergeAt("S", 1.5, 1), null);
  assert.equal(L.mergeAt("S", "1", 1), null);
  assert.deepEqual(L.mergesIn("S", 2, 2, 1, 1), []);
  assert.deepEqual(L.mergesIn("S", 0, 1, 2, 2), []);
});

test("pasted merge lists drop damaged, out-of-sheet and overlapping entries and keep the sheet bound", () => {
  L.replaceAll({ S: { merges: ["A1:B2"] } });
  const added = L.addMerges("S", [
    { r1: 4, c1: 3, r2: 5, c2: 4 }, // valid
    { r1: 4, c1: 4, r2: 6, c2: 5 }, // overlaps the one before
    { r1: 1, c1: 2, r2: 2, c2: 2 }, // overlaps the existing one
    { r1: 5, c1: 5, r2: 5, c2: 5 }, // single cell
    { r1: 8, c1: 6, r2: 7, c2: 6 }, // upside down
    { r1: 1.5, c1: 1, r2: 2, c2: 2 }, // not integer
    { r1: "1", c1: 1, r2: 2, c2: 2 }, // string coordinate
    { r1: 1, c1: 1, r2: 1048577, c2: 2 }, // out of sheet
    null,
  ]);
  assert.equal(added, 1);
  assert.deepEqual(L.toJson(L.get("S")).merges, ["A1:B2", "C4:D5"]);
  assert.equal(L.addMerges("S", null), 0);
  L.replaceAll({});
  assert.equal(L.addMerges("S", [{ r1: 1, c1: 1, r2: 2, c2: 2 }, { r1: 2, c1: 2, r2: 3, c2: 3 }, { r1: 3, c1: 3, r2: 4, c2: 4 }]), 2);
});

test("merges stay per sheet through replace, setSheet and the shared layout snapshot", () => {
  L.replaceAll({ Sheet1: { merges: ["A1:B2"] }, Sheet2: {} });
  assert.ok(L.mergeAt("Sheet1", 2, 2));
  assert.equal(L.mergeAt("Sheet2", 2, 2), null);
  L.setSheet("Sheet2", { merges: ["C3:D4"] });
  assert.deepEqual(L.toJson(L.get("Sheet1")).merges, ["A1:B2"]);
  assert.deepEqual(L.toJson(L.get("Sheet2")).merges, ["C3:D4"]);
  L.setSheet("Sheet1", { merges: "damaged" });
  assert.deepEqual(L.getAll().Sheet1?.merges ?? [], []);
  assert.deepEqual(L.toJson(L.get("Sheet2")).merges, ["C3:D4"]);
  L.replaceAll({});
});

const MODEL = {
  sheets: [
    {
      name: "Sheet1",
      cells: [
        { ref: "A1", raw: "병합" },
        { ref: "E5", raw: "남김" },
      ],
      merges: ["A1:B2"],
    },
    { name: "Sheet2", cells: [{ ref: "A1", raw: "둘째" }], merges: ["C1:D2"] },
  ],
};

const cellOf = (document, ref) => document.querySelector(`#pane-sheet td[data-cell="${ref}"]`);
const keyOf = (target, key, extra = {}) => target.dispatchEvent({ type: "keydown", key, target, bubbles: true, ...extra });
const feedback = (document) => document.getElementById("status-command-feedback").textContent;
const activeRef = (document) => document.getElementById("active-cell-ref").textContent;
const activeSheet = (document) => document.querySelector("#sheet-tab-bar .sheet-tab-btn.active")?.dataset.sheetTab;

async function open() {
  const h = await createWorkspaceHarness();
  switchModule(h.document, "SHEET");
  await flushAsyncTurns();
  await pickFile(h.document, makeFixtureFile("병합.xlsx", MODEL));
  await flushAsyncTurns(20);
  return h;
}

function pickCell(document, ref) {
  const td = cellOf(document, ref);
  td.dispatchEvent({ type: "mousedown", target: td, button: 0, bubbles: true });
  td.dispatchEvent({ type: "mouseup", target: td, button: 0, bubbles: true });
}

function selectRange(document, first, last) {
  const a = cellOf(document, first);
  a.dispatchEvent({ type: "mousedown", target: a, button: 0, bubbles: true });
  const b = cellOf(document, last);
  b.dispatchEvent({ type: "mousedown", target: b, button: 0, shiftKey: true, bubbles: true });
  b.dispatchEvent({ type: "mouseup", target: b, button: 0, bubbles: true });
}

function typeInto(document, ref, text) {
  pickCell(document, ref);
  const target = document.activeElement;
  for (const ch of text) {
    keyOf(target, ch);
    target.dispatchEvent({ type: "beforeinput", inputType: "insertText", data: ch, target });
    target.textContent += ch;
    target.dispatchEvent({ type: "input", inputType: "insertText", data: ch, target });
  }
  keyOf(target, "Enter");
}

test("the two sheets open with their own merged ranges and the snapshot restores them apart", async () => {
  const h = await open();
  const { document, host } = h;
  const layout = host.__CONSORSOFFICE_SHEET_LAYOUT__;
  assert.deepEqual(layout.mergesIn("Sheet1", 1, 1, 3, 3), [{ r1: 1, c1: 1, r2: 2, c2: 2 }]);
  assert.deepEqual(layout.mergesIn("Sheet2", 1, 1, 2, 2), []);
  assert.deepEqual(layout.mergesIn("Sheet2", 1, 3, 3, 4), [{ r1: 1, c1: 3, r2: 2, c2: 4 }]);
  const snap = host.__CONSORSOFFICE_CAPTURE_SNAPSHOT__(false);
  layout.replaceAll({ Sheet1: { merges: ["H8:I9"] } });
  await host.__CONSORSOFFICE_RESTORE_SNAPSHOT__(structuredClone(snap), null);
  await flushAsyncTurns(10);
  assert.deepEqual(layout.toJson(layout.get("Sheet1")).merges, ["A1:B2"]);
  assert.deepEqual(layout.toJson(layout.get("Sheet2")).merges, ["C1:D2"]);
  assert.equal(activeSheet(document), "Sheet1");
});

test("a covered cell selects and edits its anchor, Delete clears content without unmerging, copy/cut carry the merge", async () => {
  const h = await open();
  const { document, host } = h;
  const layout = host.__CONSORSOFFICE_SHEET_LAYOUT__;
  pickCell(document, "B2");
  await flushAsyncTurns(2);
  assert.equal(activeRef(document), "A1", "clicking a covered cell selects the merge anchor");
  assert.equal(cellOf(document, "A1").textContent, "병합");

  cellOf(document, "B2").focus();
  await flushAsyncTurns(2);
  assert.equal(activeRef(document), "A1", "focusing a covered cell lands on the anchor");

  cellOf(document, "B2").dispatchEvent({ type: "dblclick", target: cellOf(document, "B2"), bubbles: true });
  await flushAsyncTurns(2);
  assert.equal(cellOf(document, "A1").classList.contains("editing"), true, "the anchor is edited, not the covered cell");
  assert.equal(cellOf(document, "B2").classList.contains("editing"), false);
  keyOf(document.activeElement, "Escape");
  await flushAsyncTurns(2);

  await (async () => {
    pickCell(document, "B2");
    const target = document.activeElement;
    keyOf(target, "x");
    target.dispatchEvent({ type: "beforeinput", inputType: "insertText", data: "x", target });
    target.textContent = "x";
    target.dispatchEvent({ type: "input", inputType: "insertText", data: "x", target });
    keyOf(target, "Enter");
  })();
  await flushAsyncTurns(10);
  assert.equal(cellOf(document, "A1").textContent, "x", "typing into a merged cell writes its anchor");
  assert.equal(layout.mergeAt("Sheet1", 1, 1)?.r2, 2);

  pickCell(document, "A1");
  keyOf(document.activeElement, "Delete");
  await flushAsyncTurns(8);
  assert.equal(cellOf(document, "A1").textContent, "");
  assert.deepEqual(layout.mergesIn("Sheet1", 1, 1, 2, 2), [{ r1: 1, c1: 1, r2: 2, c2: 2 }], "Delete keeps the merge");

  // Type a value and copy the merged cell by selecting only its anchor: the paste carries the merge.
  pickCell(document, "A1");
  const anchor = document.activeElement;
  keyOf(anchor, "가");
  anchor.dispatchEvent({ type: "beforeinput", inputType: "insertText", data: "가", target: anchor });
  anchor.textContent = "가";
  anchor.dispatchEvent({ type: "input", inputType: "insertText", data: "가", target: anchor });
  keyOf(anchor, "Enter");
  await flushAsyncTurns(10);
  pickCell(document, "A1");
  const store = {};
  const copyTarget = document.activeElement;
  copyTarget.dispatchEvent({ type: "copy", target: copyTarget, clipboardData: { setData: (t, v) => (store[t] = v), getData: (t) => store[t] || "" } });
  pickCell(document, "D5");
  document.activeElement.dispatchEvent({ type: "paste", target: document.activeElement, clipboardData: { getData: (t) => (t === "text/plain" ? store["text/plain"] : ""), setData() {} } });
  await flushAsyncTurns(15);
  assert.deepEqual(layout.mergesIn("Sheet1", 5, 4, 6, 5), [{ r1: 5, c1: 4, r2: 6, c2: 5 }]);
  assert.equal(cellOf(document, "D5").textContent, "가");
  h.userClick(studioItem(document, "studio-undo"));
  await flushAsyncTurns(10);
  assert.deepEqual(layout.mergesIn("Sheet1", 5, 4, 6, 5), []);
  assert.deepEqual(layout.mergesIn("Sheet1", 1, 1, 2, 2), [{ r1: 1, c1: 1, r2: 2, c2: 2 }]);

  // Cut removes the source merge and paste puts it at the target.
  pickCell(document, "A1");
  const cutStore = {};
  const cutTarget = document.activeElement;
  cutTarget.dispatchEvent({ type: "cut", target: cutTarget, clipboardData: { setData: (t, v) => (cutStore[t] = v), getData: (t) => cutStore[t] || "" } });
  await flushAsyncTurns(10);
  assert.deepEqual(layout.mergesIn("Sheet1", 1, 1, 2, 2), [], "cut takes the merge off the source");
  pickCell(document, "G8");
  document.activeElement.dispatchEvent({ type: "paste", target: document.activeElement, clipboardData: { getData: (t) => (t === "text/plain" ? cutStore["text/plain"] : ""), setData() {} } });
  await flushAsyncTurns(15);
  assert.deepEqual(layout.mergesIn("Sheet1", 8, 7, 9, 8), [{ r1: 8, c1: 7, r2: 9, c2: 8 }]);
});

test("merge commands merge and unmerge the selected range and refuse a single cell", async () => {
  const h = await open();
  const { document, host } = h;
  const layout = host.__CONSORSOFFICE_SHEET_LAYOUT__;
  const act = async (name) => {
    h.userClick(document.querySelector(`.md-item[data-sheet-act="${name}"]`));
    await flushAsyncTurns(20);
  };
  selectRange(document, "D4", "E5");
  await act("merge");
  assert.deepEqual(layout.toJson(layout.get("Sheet1")).merges, ["A1:B2", "D4:E5"]);
  assert.equal(feedback(document), "병합");
  await act("unmerge");
  assert.deepEqual(layout.toJson(layout.get("Sheet1")).merges, ["A1:B2"]);
  assert.equal(feedback(document), "병합 해제");
  selectRange(document, "D4", "E5");
  await act("merge");
  await act("clear-formats");
  assert.deepEqual(layout.toJson(layout.get("Sheet1")).merges, ["A1:B2"], "서식 지우기 takes an empty merge off in one step");
  pickCell(document, "G7");
  await act("merge");
  assert.equal(feedback(document), "병합할 범위를 선택");
  assert.deepEqual(layout.toJson(layout.get("Sheet1")).merges, ["A1:B2"]);
});

test("a sheet or module switch closes the format dialog so its merge checkbox never lands on another sheet", async () => {
  const h = await open();
  const { document, host } = h;
  const layout = host.__CONSORSOFFICE_SHEET_LAYOUT__;
  const dialog = document.getElementById("sheet-numfmt-dialog");
  selectRange(document, "D5", "E6");
  keyOf(document.activeElement, "1", { code: "Digit1", ctrlKey: true });
  await flushAsyncTurns(4);
  assert.equal(dialog.open, true);
  const mergeBox = document.getElementById("sheet-align-merge");
  assert.equal(mergeBox.disabled, false);
  mergeBox.checked = true;
  h.userClick(document.querySelector('.sheet-tab-btn[data-sheet-tab="Sheet2"]'));
  await flushAsyncTurns(20);
  assert.equal(activeSheet(document), "Sheet2");
  assert.equal(dialog.open, false, "a sheet switch closes the format dialog");
  assert.equal(layout.mergesIn("Sheet1", 5, 4, 6, 5).length, 0);
  assert.equal(layout.mergesIn("Sheet2", 5, 4, 6, 5).length, 0);
  assert.deepEqual(layout.toJson(layout.get("Sheet2")).merges, ["C1:D2"]);

  h.userClick(document.querySelector('.sheet-tab-btn[data-sheet-tab="Sheet1"]'));
  await flushAsyncTurns(20);
  selectRange(document, "D5", "E6");
  keyOf(document.activeElement, "1", { code: "Digit1", ctrlKey: true });
  await flushAsyncTurns(4);
  assert.equal(dialog.open, true);
  document.getElementById("sheet-align-merge").checked = true;
  switchModule(document, "DOC");
  await flushAsyncTurns(10);
  assert.equal(dialog.open, false, "a module switch closes the format dialog");
  switchModule(document, "SHEET");
  await flushAsyncTurns(10);
  assert.equal(layout.mergesIn("Sheet1", 5, 4, 6, 5).length, 0);
  assert.equal(layout.mergesIn("Sheet2", 5, 4, 6, 5).length, 0);
});
