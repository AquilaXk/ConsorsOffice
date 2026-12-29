import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadUiModule } from "./test-support/load-ui-module.mjs";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { switchModule } from "./test-support/modules.mjs";

const UI = (name) => path.join(path.dirname(fileURLToPath(import.meta.url)), "../crates/consorsoffice-app/ui", name);

// ---- 1. Incremental dirty-row rowFit + bounded LRU cache --------------------------------------

function loadRowFit(extraEnv = {}) {
  const L = loadUiModule(UI("sheet-look.js"), {}).__CONSORSOFFICE_SHEET_LOOK__;
  const refs = loadUiModule(UI("sheet-refs.js"), {}).__CONSORSOFFICE_SHEET_REFS__;
  const RF = loadUiModule(UI("sheet-row-fit.js"), { __CONSORSOFFICE_SHEET_LOOK__: L, ...extraEnv });
  return { createRowFit: RF.__CONSORSOFFICE_CREATE_ROW_FIT__, refs };
}

test("sheet-row-fit: incremental dirty-row sync scans only dirty rows and matches full sync", () => {
  const { createRowFit, refs } = loadRowFit();
  const map = {};
  for (let r = 1; r <= 2000; r += 1) {
    map["A" + r] = { value: r % 10 === 0 ? "x".repeat(35) : "ok", style: r % 10 === 0 ? { wrap: true } : undefined };
  }
  let colW = 100;
  const makeFit = () =>
    createRowFit({
      rowH: () => 22,
      maxRows: 1048576,
      getSheetName: () => "Sheet1",
      getMap: () => map,
      columnWidth: () => colW,
      isRowHidden: () => false,
      isMerged: () => false,
      measure: (text, width) => Math.max(1, Math.ceil((text.length * 10) / width)),
      packRef: refs.packRef,
    });

  const inc = makeFit();
  assert.equal(inc.sync(), true);
  assert.equal(inc.lastScannedCount(), 2000, "initial sync performs a full scan");

  // Single-cell edit on row 1500: mark only that ref dirty.
  map.A1500 = { value: "x".repeat(80), style: { wrap: true } };
  inc.markRowsDirty(["A1500"]);
  assert.equal(inc.sync(), true);
  assert.ok(inc.lastScannedCount() <= 2, `incremental sync should scan only dirty row cells, scanned ${inc.lastScannedCount()}`);

  const fullRef = makeFit();
  fullRef.sync();
  assert.equal(inc.heightOf(1500), fullRef.heightOf(1500), "dirty row height matches full sync");
  assert.equal(inc.extraBefore(1501), fullRef.extraBefore(1501), "prefix extra height matches full sync");
  assert.equal(inc.extraTotal(), fullRef.extraTotal(), "total extra height matches full sync");

  // Deleting a wrapped cell on row 1500 resets it back to default height cleanly.
  delete map.A1500;
  inc.markRowsDirty(["A1500"]);
  assert.equal(inc.sync(), true);
  assert.ok(inc.lastScannedCount() <= 2, `delete incremental sync scanned ${inc.lastScannedCount()}`);
  const fullAfterDelete = makeFit();
  fullAfterDelete.sync();
  assert.equal(inc.heightOf(1500), 22);
  assert.equal(inc.extraTotal(), fullAfterDelete.extraTotal());

  // No-op incremental sync with no dirty rows scans 0 cells.
  assert.equal(inc.sync(), false);
  assert.equal(inc.lastScannedCount(), 0);

  // Column width change triggers markAllDirty() and rescans cleanly.
  colW = 50;
  inc.markAllDirty();
  assert.equal(inc.sync(), true);
  assert.equal(inc.lastScannedCount(), 1999);
  const fullNarrow = makeFit();
  fullNarrow.sync();
  assert.equal(inc.extraTotal(), fullNarrow.extraTotal());
});

test("sheet-row-fit: bounded LRU cache evicts oldest entries without cliff-clearing", () => {
  const { createRowFit, refs } = loadRowFit();
  const map = {};
  for (let r = 1; r <= 40; r += 1) {
    map["A" + r] = { value: "item-" + r + "-" + "z".repeat(20), style: { wrap: true } };
  }
  let measureCalls = 0;
  const f = createRowFit({
    rowH: () => 22,
    maxRows: 1048576,
    getSheetName: () => "Sheet1",
    getMap: () => map,
    columnWidth: () => 90,
    isRowHidden: () => false,
    isMerged: () => false,
    cacheLimit: 25,
    measure: (text, width) => {
      measureCalls += 1;
      return Math.max(1, Math.ceil((text.length * 8) / width));
    },
    packRef: refs.packRef,
  });

  f.sync();
  assert.equal(f.cacheSize(), 25, "cache stays capped at limit instead of cliff-clearing to 0");
  const callsAfterFirst = measureCalls;

  // Touching the most recent 25 entries should be 100% cache hits (0 new measure calls).
  for (let r = 16; r <= 40; r += 1) f.markRowDirty(r);
  f.sync();
  assert.equal(measureCalls, callsAfterFirst, "most recent 25 entries remain hot in LRU cache");
  assert.equal(f.cacheSize(), 25);

  // Touching an evicted oldest entry (row 1) triggers only 1 measure call and keeps cache size at 25.
  f.markRowDirty(1);
  f.sync();
  assert.equal(measureCalls, callsAfterFirst + 1);
  assert.equal(f.cacheSize(), 25);
});

// ---- 2. Sheet Grid Canvas 2D Hybrid Overlay & DOM Pooling ------------------------------------

test("sheet-grid: Canvas 2D hybrid overlay syncs DPR/scroll/geometry and coalesces draws with zero td mutations", async () => {
  const h = await createWorkspaceHarness({ search: "?module=SHEET&win=w-grid-canvas" });
  const d = h.document;
  switchModule(d, "SHEET");
  await flushAsyncTurns(10);

  const vp = d.getElementById("sheet-viewport");
  vp.clientWidth = 800;
  vp.clientHeight = 400;
  vp.scrollLeft = 0;
  vp.scrollTop = 0;
  h.host.devicePixelRatio = 2;

  const drawOps = [];
  const fakeCtx = {
    setTransform: (...args) => drawOps.push(["setTransform", ...args]),
    clearRect: (...args) => drawOps.push(["clearRect", ...args]),
    fillRect: (...args) => drawOps.push(["fillRect", ...args]),
  };
  const origCreate = d.createElement.bind(d);
  d.createElement = (tag) => {
    const el = origCreate(tag);
    if (String(tag).toLowerCase() === "canvas") {
      el.getContext = (kind) => (kind === "2d" ? fakeCtx : null);
    }
    return el;
  };

  const ctrl = h.host.__CONSORSOFFICE_SHEET_CONTROLLER__;
  assert.equal(typeof ctrl?.getCanvasOverlay, "function", "controller exposes getCanvasOverlay()");
  const overlay = ctrl.getCanvasOverlay();
  assert.ok(overlay, "overlay API returned");
  assert.ok(overlay.canvas, "overlay mounts <canvas>");
  assert.equal(overlay.canvas.className, "eo-sheet-canvas-overlay");
  assert.equal(overlay.canvas.getAttribute("aria-hidden"), "true");
  assert.equal(overlay.canvas.getAttribute("tabindex"), null, "canvas is non-interactive and must not have tabindex");
  assert.equal(overlay.canvas.parentElement, vp, "canvas is mounted inside #sheet-viewport");
  assert.equal(overlay.canvas.width, 1600, "DPR 2x backing store width");
  assert.equal(overlay.canvas.height, 800, "DPR 2x backing store height");
  assert.equal(overlay.ctx, fakeCtx);

  const metrics = overlay.getViewportMetrics();
  assert.equal(metrics.width, 800);
  assert.equal(metrics.height, 400);
  assert.equal(metrics.dpr, 2);

  const range = overlay.getVisibleRowRange();
  assert.equal(range.r0, 1);
  assert.ok(range.r1 >= 15 && range.r1 <= 25, `visible row end reasonable: ${range.r1}`);

  const a1 = overlay.getCellRect(1, 1);
  assert.ok(a1 && a1.width > 0 && a1.height > 0 && a1.visible === true);
  assert.equal(a1.x, metrics.rowHeadW);
  assert.equal(a1.y, metrics.headH);

  // Scroll viewport and confirm cell rect shifts & canvas left/top follow viewport scroll.
  vp.scrollTop = 220;
  vp.scrollLeft = 72;
  vp.dispatchEvent({ type: "scroll", target: vp });
  const a1Scrolled = overlay.getCellRect(1, 1);
  assert.equal(a1Scrolled.y, metrics.headH - 220);
  assert.equal(a1Scrolled.x, metrics.rowHeadW - 72);
  assert.equal(overlay.canvas.style.top, "220px");
  assert.equal(overlay.canvas.style.left, "72px");

  const rafCallbacks = new Map();
  let nextRafId = 1;
  h.host.requestAnimationFrame = (fn) => {
    const id = nextRafId++;
    rafCallbacks.set(id, fn);
    return id;
  };
  h.host.cancelAnimationFrame = (id) => {
    rafCallbacks.delete(id);
  };
  const flushRaf = () => {
    const entries = [...rafCallbacks.entries()];
    rafCallbacks.clear();
    for (const [, fn] of entries) fn();
  };

  // Two requestDraw calls in the same frame coalesce to 1 draw with zero td mutations.
  const tdBefore = [...d.querySelectorAll("#pane-sheet td[data-cell]")].map((td) => [td.dataset.cell, td.className]);
  let invokes = 0;
  overlay.requestDraw(() => { invokes += 100; });
  overlay.requestDraw((ctx, m) => {
    invokes += 1;
    ctx.fillRect(0, 0, m.width, 4);
  });
  assert.equal(rafCallbacks.size, 1, "two requestDraw calls schedule exactly 1 rAF");
  flushRaf();
  assert.equal(invokes, 1, "multiple requestDraw calls in one frame coalesce to latest drawFn");
  assert.ok(drawOps.some((op) => op[0] === "setTransform" && op[1] === 2 && op[4] === 2));
  assert.ok(drawOps.some((op) => op[0] === "clearRect"));
  assert.ok(drawOps.some((op) => op[0] === "fillRect"));
  const tdAfter = [...d.querySelectorAll("#pane-sheet td[data-cell]")].map((td) => [td.dataset.cell, td.className]);
  assert.deepEqual(tdAfter, tdBefore, "canvas overlay draw mutates zero <td> DOM nodes");

  // clear() resets canvas and cancels pending draws.
  drawOps.length = 0;
  let cancelledRan = false;
  overlay.requestDraw(() => { cancelledRan = true; });
  assert.equal(rafCallbacks.size, 1);
  overlay.clear();
  assert.equal(rafCallbacks.size, 0, "clear() cancels pending animation frame");
  flushRaf();
  assert.equal(cancelledRan, false, "clear() cancels queued frame draw");
  assert.ok(drawOps.some((op) => op[0] === "clearRect"));
});

test("sheet-grid: DOM tr/td pooling recycles rows and cells on scroll with zero stale cell state", async () => {
  const h = await createWorkspaceHarness({ search: "?module=SHEET&win=w-grid-pool" });
  const d = h.document;
  switchModule(d, "SHEET");
  await flushAsyncTurns(10);
  const vp = d.getElementById("sheet-viewport");
  vp.clientWidth = 700;
  vp.clientHeight = 300;
  vp.scrollLeft = 0;
  vp.scrollTop = 0;
  vp.dispatchEvent({ type: "scroll", target: vp });

  const grid = h.host.__CONSORSOFFICE_SHEET_CONTROLLER__?.getGrid?.();
  assert.ok(grid && typeof grid.getPoolStats === "function", "grid exposes getPoolStats()");

  // Pollute A1 td with CF vars, classes, dataset, styles to test clean recycle.
  const tdA1 = d.querySelector('#pane-sheet td[data-cell="A1"]');
  assert.ok(tdA1);
  tdA1.dataset.cf = "1";
  tdA1.dataset.cfIcon = "arrow-up";
  tdA1.dataset.note = "true";
  tdA1.dataset.formula = "=1+1";
  tdA1.style.setProperty("--cf-bg", "#ff0000");
  tdA1.style.setProperty("--cf-bar", "linear-gradient(red, red)");
  tdA1.classList.add("cf-hide-value", "in-range", "merge-anchor");
  tdA1.textContent = "DIRTY";

  // Scroll far down so A1's row detaches into the pool and new rows reuse pooled tr/td nodes.
  vp.scrollTop = 2200;
  vp.dispatchEvent({ type: "scroll", target: vp });
  const stats1 = grid.getPoolStats();
  assert.ok(stats1.trReused > 0, `expected tr reuse on scroll, got ${JSON.stringify(stats1)}`);
  assert.ok(stats1.tdReused > 0, `expected td reuse on scroll, got ${JSON.stringify(stats1)}`);

  // Check every newly materialized td has ZERO leaked CF/note/formula/class state.
  const liveTds = [...d.querySelectorAll("#pane-sheet td[data-cell]")];
  assert.ok(liveTds.length > 0);
  for (const td of liveTds) {
    assert.equal(td.dataset.cf, undefined, `leaked data-cf on ${td.dataset.cell}`);
    assert.equal(td.dataset.cfIcon, undefined, `leaked data-cf-icon on ${td.dataset.cell}`);
    assert.equal(td.dataset.note, undefined, `leaked data-note on ${td.dataset.cell}`);
    assert.equal(td.dataset.formula, undefined, `leaked data-formula on ${td.dataset.cell}`);
    assert.equal(td.style.getPropertyValue("--cf-bg"), "", `leaked --cf-bg on ${td.dataset.cell}`);
    assert.equal(td.classList.contains("cf-hide-value"), false, `leaked cf-hide-value on ${td.dataset.cell}`);
    assert.equal(td.classList.contains("merge-anchor"), false, `leaked merge-anchor on ${td.dataset.cell}`);
    assert.notEqual(td.textContent, "DIRTY", `leaked textContent on ${td.dataset.cell}`);
  }

  // Multiple subsequent scrolls should keep total created tr/td bounded.
  const createdAfterFirstJump = stats1.tdCreated;
  for (let step = 2; step <= 6; step += 1) {
    vp.scrollTop = step * 2200;
    vp.dispatchEvent({ type: "scroll", target: vp });
  }
  const statsFinal = grid.getPoolStats();
  assert.equal(statsFinal.tdCreated, createdAfterFirstJump, "subsequent same-size vertical scrolls allocate zero new <td> nodes");
});

// ---- 3. Sheet Session Client (dryRun, summarize, vectorOp, dirtyRefs O(changed)) -------------

test("sheet-store: exposes runDryRun, summarizeSheet, runVectorOp and keeps diffAgainstMirror O(changed)", async () => {
  const calls = [];
  const invokeIpc = async (_cmd, raw) => {
    const body = JSON.parse(raw);
    calls.push(body);
    if (body.sessionAction === "open") return { session: "sess-1" };
    if (body.sessionAction === "apply") return { session: body.session, changed: [], circular: false };
    if (body.sessionAction === "dryRun") {
      return { changedCount: 3, formulaErrors: 0, errorSamples: [], coercionWarnings: [], timedOut: false, sampleDiff: [] };
    }
    if (body.sessionAction === "summarize") {
      return { sheet: body.sheet, rows: 1000, cols: 5, columns: [] };
    }
    if (body.sessionAction === "vectorOp") {
      return { ok: true, dryRun: body.dryRun === true, changedCount: 10, changed: [] };
    }
    return {};
  };

  const { sandbox } = await createWorkspaceHarness();
  const store = sandbox.__CONSORSOFFICE_CREATE_SHEET_STORE__({
    invokeIpc,
    normalizeFormattedNumericCell: (v) => v,
    tokenizeFormulaStringLiterals: () => [],
  });
  store.enableSheetSessions(true);

  const sheets = { Sheet1: { A1: { value: "10", formula: "" }, B1: { value: "", formula: "=A1*2" } } };
  for (let r = 2; r <= 1500; r += 1) {
    sheets.Sheet1["A" + r] = { value: String(r), formula: "" };
  }

  // Initial sync populates mirror with full scan.
  await store.evaluateLiveFormulaTargets(sheets, "Sheet1");
  assert.equal(store.getMirrorStats().lastDiffMode, "full");
  assert.equal(store.getMirrorStats().lastDiffScanned, 1501);

  // Batch edit with explicit Set of dirtyRefs stays O(changed)!
  sheets.Sheet1.A2 = { value: "999", formula: "" };
  sheets.Sheet1.A3 = { value: "888", formula: "" };
  store.markCellsDirty("Sheet1", new Set(["A2", "A3"]));
  await store.evaluateLiveFormulaTargets(sheets, "Sheet1", { trackedDirty: true });
  assert.equal(store.getMirrorStats().lastDiffMode, "dirty");
  assert.equal(store.getMirrorStats().lastDiffScanned, 2, "only 2 dirty cells scanned instead of 1501");

  // Passing dirtyRefs directly in options also stays O(changed)!
  sheets.Sheet1.A4 = { value: "777", formula: "" };
  await store.evaluateLiveFormulaTargets(sheets, "Sheet1", { dirtyRefs: ["A4"] });
  assert.equal(store.getMirrorStats().lastDiffMode, "dirty");
  assert.equal(store.getMirrorStats().lastDiffScanned, 1);

  // runDryRun sends sessionAction: "dryRun" without mutating mirror tracking.
  const dryRes = await store.runDryRun(sheets, { changes: [{ sheet: "Sheet1", cell: "A1", value: "99" }] });
  assert.equal(dryRes.ok, true);
  assert.equal(dryRes.answer.changedCount, 3);
  assert.equal(calls.at(-1).sessionAction, "dryRun");

  // summarizeSheet sends sessionAction: "summarize".
  const sumRes = await store.summarizeSheet("Sheet1");
  assert.equal(sumRes.ok, true);
  assert.equal(sumRes.answer.sheet, "Sheet1");
  assert.equal(calls.at(-1).sessionAction, "summarize");

  // runVectorOp sends sessionAction: "vectorOp".
  const vecDry = await store.runVectorOp({ op: "apply_range_formula", dryRun: true, range: "C1:C10" });
  assert.equal(vecDry.ok, true);
  assert.equal(vecDry.answer.dryRun, true);
  assert.equal(calls.at(-1).sessionAction, "vectorOp");
  assert.equal(store.getMirrorStats().tracked, true, "dryRun vectorOp preserves mirror tracking");

  const vecCommit = await store.runVectorOp({ op: "apply_range_formula", dryRun: false, range: "C1:C10" });
  assert.equal(vecCommit.ok, true);
  assert.equal(vecCommit.answer.dryRun, false);
  assert.equal(store.getMirrorStats().tracked, false, "mutating vectorOp resets tracking so next sync reconciles");
});

test("sheet-store: live vectorOp syncs deltaCells + downstream changed and invalidates mirror on truncation or addedSheet", async () => {
  let openCount = 0;
  let vectorAnswer = null;
  const applyBatches = [];
  const invokeIpc = async (_cmd, raw) => {
    const body = JSON.parse(raw);
    if (body.sessionAction === "open") {
      openCount += 1;
      return { session: `sess-${openCount}` };
    }
    if (body.sessionAction === "apply") {
      applyBatches.push(body.changes || []);
      return { session: body.session, changed: [], circular: false };
    }
    if (body.sessionAction === "vectorOp") {
      return vectorAnswer;
    }
    return {};
  };

  const { sandbox } = await createWorkspaceHarness();
  const store = sandbox.__CONSORSOFFICE_CREATE_SHEET_STORE__({
    invokeIpc,
    normalizeFormattedNumericCell: (v) => v,
    tokenizeFormulaStringLiterals: () => [],
  });
  store.enableSheetSessions(true);

  const sheets = {
    Sheet1: {
      A1: { value: "10", formula: "" },
      B1: { value: "", formula: "=A1*2" },
      C1: { value: "old", formula: "" },
    },
  };
  await store.evaluateLiveFormulaTargets(sheets, "Sheet1");
  assert.equal(openCount, 1);
  applyBatches.length = 0;

  // 1. Non-truncated live vectorOp updates session.raw (including cleared C1) and session.values (deltaCells + downstream B1).
  vectorAnswer = {
    ok: true,
    dryRun: false,
    changedCount: 3,
    deltaCells: [
      { sheet: "Sheet1", cell: "A1", raw: "50", value: "50" },
      { sheet: "Sheet1", cell: "C1", raw: "", value: "" },
    ],
    deltaTotal: 2,
    deltaOffset: 0,
    deltaTruncated: false,
    changed: [{ sheet: "Sheet1", cell: "B1", value: "100" }],
    changedTruncated: false,
    addedSheets: [],
    mirrorInvalidated: false,
  };
  const live1 = await store.runVectorOp({ op: "normalize_column", dryRun: false });
  assert.equal(live1.ok, true);
  assert.equal(store.sessionValue("Sheet1!A1"), "50");
  assert.equal(store.sessionValue("Sheet1!B1"), "100", "downstream recalculated formula value synced");
  assert.equal(store.sessionValue("Sheet1!C1"), undefined, "cleared cell removed from session.values");

  // Syncing with matching updated UI state sends zero redundant cell changes and does not reopen session.
  sheets.Sheet1.A1 = { value: "50", formula: "" };
  delete sheets.Sheet1.C1;
  await store.evaluateLiveFormulaTargets(sheets, "Sheet1");
  assert.equal(openCount, 1, "non-truncated live vectorOp preserves session without reopen");
  assert.equal(applyBatches.flat().length, 0, "updated mirror produces zero redundant diffs");

  // 2. Truncated or addedSheets live vectorOp invalidates mirror & sheetKey, forcing clean reopen on next sync.
  vectorAnswer = {
    ok: true,
    dryRun: false,
    changedCount: 5000,
    deltaCells: [{ sheet: "Sheet1", cell: "A1", raw: "99", value: "99" }],
    deltaTotal: 5000,
    deltaOffset: 0,
    deltaTruncated: true,
    changed: [],
    changedTruncated: false,
    addedSheets: ["Merged"],
    mirrorInvalidated: true,
  };
  const live2 = await store.runVectorOp({ op: "merge_by_schema", dryRun: false });
  assert.equal(live2.ok, true);
  assert.equal(store.sessionValue("Sheet1!B1"), undefined, "invalidated mirror clears stale values");
  await store.evaluateLiveFormulaTargets(sheets, "Sheet1");
  assert.equal(openCount, 2, "invalidated sheetKey forces clean reopen + full resync on next call");
});
