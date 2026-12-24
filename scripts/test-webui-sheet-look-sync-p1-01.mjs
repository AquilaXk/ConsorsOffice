import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { loadUiModule } from "./test-support/load-ui-module.mjs";

// R2-P1-01: the sheet look toolbar sync is coalesced into an animation frame and scans the
// selection once with an early exit, and opening the cell format dialog runs the font sample fit
// check once after the dialog becomes visible.

const UI = (name) => path.join(path.dirname(fileURLToPath(import.meta.url)), "../crates/consorsoffice-app/ui", name);

function lookOpsEnv() {
  const env = { requestAnimationFrame: (fn) => { env.raf.push(fn); return env.raf.length; } };
  env.raf = [];
  env.document = { getElementById: () => null, querySelectorAll: () => [] };
  loadUiModule(UI("sheet-look.js"), env);
  loadUiModule(UI("sheet-look-ops.js"), env);
  return env;
}

function makeOps() {
  const env = lookOpsEnv();
  const calls = { refOf: 0, locked: 0 };
  const sheetData = {};
  const gridUtils = {
    refOf: (r, c) => {
      calls.refOf += 1;
      return String.fromCharCode(64 + c) + r;
    },
    packCoord: (r, c) => r * 1000000 + c,
    parseRef: () => null,
    MAX_ROWS: 1048576,
    MAX_COLS: 16384,
  };
  env.__CONSORSOFFICE_SHEET_PROTECT__ = {
    cellUnlocked: () => {
      calls.locked += 1;
      return true;
    },
  };
  const range = { r1: 1, c1: 1, r2: 200, c2: 100 };
  const ops = env.__CONSORSOFFICE_CREATE_SHEET_LOOK_OPS__({
    document: env.document,
    format: { effectiveRanges: () => [range], editStyles: async () => ({}) },
    gridUtils,
    grid: {},
    sheetDataStore: sheetData,
    getActiveSheetName: () => "Sheet1",
    getActiveModule: () => "SHEET",
    getRange: () => range,
    getRanges: () => [range],
    getSelection: () => ({}),
    openDialog: () => {},
    onStructureChange: () => {},
  });
  return { env, ops, calls, sheetData };
}

test("R2-P1-01: selection look sync is coalesced into one frame and scans each cell once", () => {
  const { env, ops, calls } = makeOps();
  for (let i = 0; i < 5; i += 1) ops.scheduleSync();
  assert.equal(env.raf.length, 1, "five selection events schedule one animation frame");
  assert.equal(calls.refOf, 0, "nothing scans before the frame runs");
  env.raf.splice(0).forEach((fn) => fn());
  assert.equal(calls.refOf, 20000, "sync scans the 20,000 cell selection once including the lock key");
  assert.equal(calls.locked, 20000);
  ops.sync();
  assert.equal(calls.refOf, 40000, "an explicit sync still scans immediately");
});

test("R2-P1-01: states stops scanning as soon as every key is mixed", () => {
  const { ops, calls, sheetData } = makeOps();
  const style = (v) => ({
    textAlign: v, verticalAlign: v, wrap: v === "a", textRotation: v, fontFamily: v, fontSize: v,
    fill: v, fontColor: v, indent: v, shrinkToFit: v === "a",
  });
  sheetData.Sheet1 = { A1: { style: style("a") }, B1: { style: style("b") } };
  const state = ops.states({ r1: 1, c1: 1, r2: 1, c2: 100 });
  assert.equal(calls.refOf, 2, "the third cell is never read after all keys are mixed");
  for (const key of ["textAlign", "verticalAlign", "wrap", "textRotation", "fontFamily", "fontSize", "fill", "fontColor", "indent", "shrinkToFit"]) {
    assert.equal(state[key], "mixed", key);
  }
});

test("R2-P1-01: dialog open loads pane states once and updates the font sample once after opening", async () => {
  const h = await createWorkspaceHarness({ search: "?module=SHEET&win=w-look-sync" });
  await flushAsyncTurns(8);
  const sample = h.document.getElementById("sheet-font-sample");
  let reads = 0;
  Object.defineProperties(sample, {
    clientWidth: { configurable: true, get: () => { reads += 1; return 0; } },
    clientHeight: { configurable: true, get: () => 0 },
  });
  const dialog = h.host.__CONSORSOFFICE_SHEET_NUMFMT_DIALOG__;
  assert.equal(typeof dialog?.openNumfmtDialog, "function");
  for (const pane of ["font", "numfmt"]) {
    reads = 0;
    dialog.openNumfmtDialog(pane);
    await flushAsyncTurns(2);
    assert.equal(reads, 1, `openNumfmtDialog(${pane}) measures the font sample once`);
  }
  for (const pane of ["font", "numfmt"]) {
    reads = 0;
    assert.equal(dialog.openForStyle({ fontSize: "18.67px" }, () => {}, pane), true);
    await flushAsyncTurns(2);
    assert.equal(reads, 1, `openForStyle(${pane}) measures the font sample once`);
    assert.equal(sample.style.getPropertyValue("--sample-size"), "14pt");
  }
});
