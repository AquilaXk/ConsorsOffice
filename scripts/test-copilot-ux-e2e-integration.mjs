import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { UI_CHUNKS } from "./build-ui-chunks.mjs";
import { loadUiModule } from "./test-support/load-ui-module.mjs";
import { createFakeClock } from "./test-support/fake-clock.mjs";
import { createWorkspaceHarness } from "./webui-dom-harness.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const UI = (name) => path.join(REPO, "crates/consorsoffice-app/ui", name);

test("copilot chunk manifest registers Wave 2 modules in dependency order and executes cleanly", () => {
  const copilotChunk = UI_CHUNKS.find((c) => c.id === "copilot");
  assert.ok(copilotChunk, "copilot chunk exists in UI_CHUNKS");
  const files = copilotChunk.files;

  const idxFsm = files.indexOf("copilot-camera-fsm.js");
  const idxSweep = files.indexOf("copilot-sweep.js");
  const idxAudit = files.indexOf("copilot-audit-bar.js");
  const idxPresence = files.indexOf("copilot-presence.js");
  const idxPreview = files.indexOf("copilot-preview.js");
  const idxPerform = files.indexOf("copilot-perform.js");
  const idxUi = files.indexOf("copilot-ui.js");

  assert.ok(idxFsm >= 0, "copilot-camera-fsm.js registered");
  assert.ok(idxSweep >= 0, "copilot-sweep.js registered");
  assert.ok(idxAudit >= 0, "copilot-audit-bar.js registered");

  for (const depIdx of [idxFsm, idxSweep, idxAudit]) {
    assert.ok(depIdx < idxPresence, "Wave 2 primitives load before copilot-presence.js");
    assert.ok(depIdx < idxPreview, "Wave 2 primitives load before copilot-preview.js");
    assert.ok(depIdx < idxPerform, "Wave 2 primitives load before copilot-perform.js");
    assert.ok(depIdx < idxUi, "Wave 2 primitives load before copilot-ui.js");
  }

  const indexHtml = fs.readFileSync(UI("index.html"), "utf8");
  assert.match(indexHtml, /<script src="\.\/chunks\/copilot\.bundle\.js"><\/script>/);
  assert.doesNotMatch(indexHtml, /<script src="\.\/copilot-(?:camera-fsm|sweep|audit-bar)\.js"><\/script>/);

  const env = {};
  loadUiModule(UI("chunks/copilot.bundle.js"), env);
  assert.equal(typeof env.__CONSORSOFFICE_COPILOT_CAMERA_FSM__?.createCameraFsm, "function");
  assert.equal(typeof env.__CONSORSOFFICE_COPILOT_SWEEP__?.createViewportSweep, "function");
  assert.equal(typeof env.__CONSORSOFFICE_COPILOT_AUDIT_BAR__?.createFormulaAuditBar, "function");
  assert.equal(typeof env.__CONSORSOFFICE_COPILOT_PRESENCE__?.createCopilotPresence, "function");
  assert.equal(typeof env.__CONSORSOFFICE_CREATE_COPILOT_PREVIEW__, "function");
  assert.equal(typeof env.__CONSORSOFFICE_CREATE_COPILOT_PERFORMER__, "function");
  assert.equal(typeof env.__CONSORSOFFICE_CREATE_COPILOT_ACTIONS__, "function");
  assert.equal(typeof env.__CONSORSOFFICE_CREATE_COPILOT_UI__, "function");
  assert.equal(typeof env.__CONSORSOFFICE_COPILOT_VERIFY_OPS__, "function");
});

test("app.js and sheet-controller.js live wiring contracts expose sheetHistory and sheetStoreHelpers", () => {
  const appSrc = fs.readFileSync(UI("app.js"), "utf8");
  const copilotCallMatch = appSrc.match(/__CONSORSOFFICE_CREATE_COPILOT_UI__\(\{([\s\S]*?)\}\);/);
  assert.ok(copilotCallMatch, "app.js calls __CONSORSOFFICE_CREATE_COPILOT_UI__");
  const copilotArgs = copilotCallMatch[1];
  assert.match(copilotArgs, /\bsheetHistory\s*:\s*ribbonHistory\.sheetHistory\b/);
  assert.match(copilotArgs, /\bsheetStoreHelpers\b/);

  const scSrc = fs.readFileSync(UI("sheet-controller.js"), "utf8");
  const tail = scSrc.slice(scSrc.lastIndexOf("getCanvasOverlay:"));
  assert.match(tail, /\bgetCanvasOverlay\s*:\s*\(\)\s*=>\s*grid\.getCanvasOverlay\(\)/);
  assert.match(tail, /\bstore\s*:\s*sheetStoreHelpers\b/);
  assert.match(tail, /\bsheetHistory\b/);
  assert.match(tail, /\bmarkCellsDirty\b/);
});

test("rebuilt copilot bundle integrates Camera FSM, Presence, Audit Bar, and Canvas Sweep over sibling review layer", async () => {
  const { document } = await createWorkspaceHarness();
  const clock = createFakeClock();
  const win = {
    innerWidth: 1280,
    innerHeight: 800,
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout,
    requestAnimationFrame: clock.requestAnimationFrame,
    cancelAnimationFrame: clock.cancelAnimationFrame,
    performance: { now: () => clock.now() },
    matchMedia: () => ({ matches: false }),
    addEventListener() {},
    removeEventListener() {},
    getComputedStyle: () => ({ getPropertyValue: () => "" }),
  };

  const env = win;
  loadUiModule(UI("icons.js"), env);
  loadUiModule(UI("chunks/copilot.bundle.js"), env);

  const fsm = env.__CONSORSOFFICE_COPILOT_CAMERA_FSM__.createCameraFsm();
  const presence = env.__CONSORSOFFICE_COPILOT_PRESENCE__.createCopilotPresence({
    document,
    win,
    now: clock.now,
    isReducedMotion: () => false,
  });
  const cursor = env.__CONSORSOFFICE_COPILOT_CURSOR__.createCopilotCursor({ document, win, now: clock.now, scheduler: clock });
  presence.attachCursor(cursor);
  presence.bindCameraFsm(fsm, {
    onFollowClick: () => fsm.clickFollow(),
    onDetach: () => fsm.userInputDetach(),
  });

  let resolvedChoice = null;
  const auditBar = env.__CONSORSOFFICE_COPILOT_AUDIT_BAR__.createFormulaAuditBar({
    document,
    win,
    ensureReviewLayer: () => cursor.ensureReviewLayer(),
    onAccept: () => fsm.accept(),
    onReject: () => fsm.cancel(),
    onResolveConflict: (choice) => {
      resolvedChoice = choice;
      fsm.resolveConflict(choice);
    },
  });

  // Start run -> DETACHED_BADGE -> Follow -> wheel detach -> STAGED_REVIEW -> CONFLICT_REVIEW -> resolve.
  fsm.startRun({ aiBaseRev: 10, targetLabel: "G2:G100", targetDirection: "down" });
  assert.equal(fsm.getState().phase, "STREAMING");
  assert.equal(fsm.getState().camera, "DETACHED_BADGE");
  assert.equal(fsm.canAutoScroll(), false);

  fsm.clickFollow();
  assert.equal(fsm.getState().camera, "FOLLOWING");
  assert.equal(fsm.canAutoScroll(), true);

  fsm.userInputDetach();
  assert.equal(fsm.getState().camera, "DETACHED_BADGE");
  assert.equal(fsm.canAutoScroll(), false);

  // Ticker rate-limited at 4Hz and writes aria-live only on completion.
  const pillEl = document.getElementById("eo-copilot-presence-pill");
  assert.equal(pillEl.getAttribute("aria-live"), null, "presence pill itself must not be aria-live");
  assert.equal(pillEl.getAttribute("role"), null, "presence pill itself must not carry role=status");
  presence.pushTicker("수식 검증 중", { completed: false });
  const tickerEl = document.getElementById("eo-copilot-presence-ticker");
  const liveEl = document.getElementById("eo-copilot-presence-live");
  assert.ok(tickerEl, "ticker element mounted");
  assert.equal(tickerEl.getAttribute("aria-live"), null);
  assert.equal(liveEl?.getAttribute("aria-live"), "polite");
  assert.equal(liveEl?.textContent, "", "mid-stream ticker must stay silent in aria-live");
  presence.pushTicker("100셀 스테이징 완료", { completed: true });
  assert.equal(liveEl?.textContent, "100셀 스테이징 완료", "completion announces once via aria-live");

  // Viewport sweep draws only onto canvas overlay without mutating sheet <td> DOM.
  let drawCallbacks = 0;
  let drawExecuted = 0;
  const fakeCtx = {
    save() {},
    restore() {},
    rect() {},
    clip() {},
    fillRect() {},
    strokeRect() {},
    fillText() {},
    measureText(text) { return { width: String(text || "").length * 7 }; },
    beginPath() {},
    roundRect() {},
    fill() {},
    stroke() {},
  };
  const fakeOverlay = {
    getVisibleRowRange: () => ({ startRow: 1, endRow: 20, startCol: 1, endCol: 10, frozenRows: 0, frozenCols: 0 }),
    getViewportRect: () => ({ left: 0, top: 0, width: 800, height: 480 }),
    getCellRect: (row, col) => ({ x: col * 80, y: row * 22, width: 80, height: 22, visible: true }),
    requestDraw(fn) {
      drawCallbacks += 1;
      if (typeof fn === "function") {
        fn(fakeCtx, { contentLeft: 0, contentTop: 0, width: 800, height: 480 });
        drawExecuted += 1;
      }
    },
    clear() {},
  };
  const sweep = env.__CONSORSOFFICE_COPILOT_SWEEP__.createViewportSweep({
    document,
    win,
    now: () => clock.now(),
    scheduler: {
      requestAnimationFrame: (fn) => clock.requestAnimationFrame(fn),
      cancelAnimationFrame: (id) => clock.cancelAnimationFrame(id),
    },
    isReducedMotion: () => false,
  });
  const sweepPromise = sweep.runSheetSweep(
    {
      totalChanged: 48000,
      cells: [{ row: 2, col: 7, ref: "G2", tone: "planned" }],
    },
    { overlay: fakeOverlay, durationMs: 600 },
  );
  clock.advance(700);
  await sweepPromise;
  assert.ok(drawCallbacks >= 1, "canvas overlay painter invoked");
  assert.ok(drawExecuted >= 1, "canvas draw executed");

  // Stage review + Audit Bar mounted in sibling non-aria-hidden top-layer container.
  fsm.completeStaging({ hasConflict: false });
  assert.equal(fsm.getState().phase, "STAGED_REVIEW");
  auditBar.show({
    phase: "STAGED_REVIEW",
    formula: "=SUM(B2:F2)",
    changedCount: 48000,
    unit: "cell",
    warningCount: 1,
    canCompare: true,
  });
  const reviewLayer = document.getElementById("eo-copilot-review-bar-layer");
  const cursorLayer = document.getElementById("eo-copilot-cursor-layer");
  const auditBarEl = document.getElementById("eo-copilot-audit-bar");
  assert.ok(reviewLayer, "sibling review layer exists");
  assert.ok(auditBarEl, "audit bar element exists");
  assert.equal(reviewLayer.getAttribute("aria-hidden"), null);
  if (cursorLayer) {
    assert.equal(cursorLayer.getAttribute("aria-hidden"), "true");
    assert.equal(cursorLayer.contains(auditBarEl), false, "audit bar must NEVER live inside aria-hidden cursor layer");
  }
  assert.equal(reviewLayer.contains(auditBarEl), true, "audit bar lives inside sibling review layer");

  // Collision moves to CONFLICT_REVIEW and refuses silent accept.
  fsm.detectCollision({ liveRev: 11 });
  assert.equal(fsm.getState().phase, "CONFLICT_REVIEW");
  fsm.accept();
  assert.equal(fsm.getState().phase, "CONFLICT_REVIEW", "NoSilentConflictAccept holds");

  auditBar.show({
    phase: "CONFLICT_REVIEW",
    formula: "=SUM(B2:F2)",
    changedCount: 48000,
    conflictCells: ["G2"],
    conflictCount: 1,
    unit: "cell",
  });
  const mergeBtn = Array.from(auditBarEl.querySelectorAll("button")).find((b) => b.textContent.includes("AI 병합 커밋"));
  assert.ok(mergeBtn, "CONFLICT_REVIEW shows AI 병합 커밋 action");
  mergeBtn.click();
  assert.equal(resolvedChoice, "merge_ai");
  assert.equal(fsm.getState().phase, "IDLE");
  assert.equal(fsm.getState().camera, "FREE");

  auditBar.destroy();
  sweep.clear();
  cursor.destroy();
});

test("rebuilt copilot bundle runs end-to-end SHEET summarizeSheet, Rust dryRun, runVectorOp, and O(changed) delta revisions", async () => {
  const { document } = await createWorkspaceHarness();
  const env = {
    matchMedia: () => ({ matches: false }),
    setTimeout,
    clearTimeout,
  };
  loadUiModule(UI("sheet-refs.js"), env);
  loadUiModule(UI("sheet-names.js"), env);
  loadUiModule(UI("sheet-look.js"), env);
  loadUiModule(UI("sheet-delta.js"), env);
  loadUiModule(UI("sheet-history.js"), env);
  loadUiModule(UI("chunks/copilot.bundle.js"), env);

  // Build a 1,200-cell sheet (> MAX_CONTEXT_CELLS = 600) to trigger <1.5KB summarizeSheet.
  const sheetDataStore = { Sales: Object.create(null) };
  sheetDataStore.Sales.A1 = { value: "항목", formula: "", t: "s" };
  sheetDataStore.Sales.B1 = { value: "수량", formula: "", t: "s" };
  sheetDataStore.Sales.C1 = { value: "단가", formula: "", t: "s" };
  sheetDataStore.Sales.D1 = { value: "합계", formula: "", t: "s" };
  for (let r = 2; r <= 301; r += 1) {
    sheetDataStore.Sales[`A${r}`] = { value: `P${r}`, formula: "", t: "s" };
    sheetDataStore.Sales[`B${r}`] = { value: String(r), formula: "" };
    sheetDataStore.Sales[`C${r}`] = { value: "100", formula: "" };
    sheetDataStore.Sales[`D${r}`] = { value: "", formula: "" };
  }
  const sheetRowCounts = { Sales: 301 };

  const pushedHistory = [];
  let mutationEpoch = 1;
  const sheetHistory = env.__CONSORSOFFICE_CREATE_SHEET_HISTORY__({
    sheetDataStore,
    sheetRowCounts,
    getActiveModule: () => "SHEET",
    getActiveSheetName: () => "Sales",
    getActiveSheetCellRef: () => "D2",
    getController: () => sheetController,
    push: (rec) => {
      mutationEpoch += 1;
      pushedHistory.push(rec);
    },
    retract: () => {},
  });

  const calls = { summarize: 0, dryRun: 0, vectorOp: 0, fullSnap: 0, fullRestore: 0, dirtyRefs: [] };
  const sheetStoreHelpers = {
    summarizeSheet: async (sheetName, { maxBytes }) => {
      calls.summarize += 1;
      const summary = JSON.stringify({ sheet: sheetName, rows: 301, cols: 4, nonEmpty: 904, schema: ["항목", "수량", "단가", "합계"] });
      assert.ok(Buffer.byteLength(summary, "utf8") <= maxBytes);
      return { ok: true, answer: summary };
    },
    runDryRun: async (_map, payload) => {
      calls.dryRun += 1;
      return {
        ok: true,
        answer: {
          changedCount: payload.vectorOps?.length ? 5 : 0,
          formulaErrors: 0,
          errorSamples: [],
          coercionWarnings: [],
          timedOut: false,
          pending: 0,
        },
      };
    },
    runVectorOp: async (payload, _sheetsMap) => {
      calls.vectorOp += 1;
      assert.equal(payload.operation.kind, "sheet.apply_range_formula");
      return {
        ok: true,
        answer: {
          changedCount: 5,
          deltaCells: [
            { sheet: "Sales", cell: "D2", raw: "=B2*C2", value: "200" },
            { sheet: "Sales", cell: "D3", raw: "=B3*C3", value: "300" },
            { sheet: "Sales", cell: "D4", raw: "=B4*C4", value: "400" },
            { sheet: "Sales", cell: "D5", raw: "=B5*C5", value: "500" },
            { sheet: "Sales", cell: "D6", raw: "=B6*C6", value: "600" },
          ],
          coercionWarnings: [],
          sampleDiff: [],
        },
      };
    },
  };

  const sheetController = {
    store: sheetStoreHelpers,
    sheetHistory,
    getColumnWidths: () => ({}),
    getSheetRules: () => ({}),
    snapshotDomSheetCells: () => sheetDataStore.Sales,
    restoreDomSheetCells: () => {},
    renderActiveSheet: () => {},
    recalculateActiveSheetFormulas: async () => {},
    markCellsDirty: (_sh, refs) => { calls.dirtyRefs.push(...refs); },
    getCanvasOverlay: () => null,
  };

  const revisionStore = env.__CONSORSOFFICE_COPILOT_REVISIONS__.createRevisionStore({
    document,
    sheetDataStore,
    captureSnapshot: () => { calls.fullSnap += 1; return null; },
    restoreSnapshot: async () => { calls.fullRestore += 1; },
    getHistoryMutationEpoch: () => mutationEpoch,
    getActiveModule: () => "SHEET",
  });

  const actions = env.__CONSORSOFFICE_CREATE_COPILOT_ACTIONS__({
    document,
    invokeIpc: async () => { throw new Error("unexpected stateless invokeIpc"); },
    sheetDataStore,
    sheetRowCounts,
    sheetHistory,
    sheetStoreHelpers,
    slideDeckState: { slides: [] },
    getActiveModule: () => "SHEET",
    getActiveSheetName: () => "Sales",
    getActiveSlideIndex: () => 0,
    getSheetController: () => sheetController,
    getWorkspacePanels: () => ({}),
    getPdfEdit: () => null,
    activatePane: () => {},
    captureWorkspaceSnapshot: () => { calls.fullSnap += 1; return { activeModule: "SHEET", sheets: {} }; },
    restoreWorkspaceSnapshot: async () => { calls.fullRestore += 1; },
    commitDeferredUndoSnapshot: () => {},
    performWorkspaceUndo: async () => {},
    getHistoryMutationEpoch: () => mutationEpoch,
    noteActivity: () => {},
    extractEditableDocumentText: () => "",
    localScrubPii: (t) => ({ scrubbed: t, count: 0 }),
    onAiEditCommitted: (info) => revisionStore.recordAiEdit(info),
    onAiTurnUndone: (info) => revisionStore.recordExternalAiRevert(info),
    canAutoScroll: () => false,
  });

  // 1) extractContextAsync uses <1.5KB summarizeSheet for large sheets.
  const ctx = await actions.extractContextAsync("SHEET");
  assert.equal(calls.summarize, 1);
  assert.ok(ctx.context.sheet.schemaSummary, "schemaSummary populated");
  assert.ok(Buffer.byteLength(ctx.context.sheet.schemaSummary, "utf8") <= 1536);
  assert.deepEqual(ctx.context.sheet.cells, [], "large sheet drops verbose cell dump");

  // 2) dryRunVerifyOperations uses Rust dryRun session without cloning.
  const ops = [{ kind: "sheet.apply_range_formula", sheet: "Sales", range: "D2:D6", formula: "=B2*C2" }];
  const dryVerdict = await actions.dryRunVerifyOperations("SHEET", ops);
  assert.equal(calls.dryRun, 1);
  assert.equal(dryVerdict.ok, true);
  assert.equal(dryVerdict.dryRunReport.changedCount, 5);

  // 3) applyOperations uses runVectorOp + O(changed) sheetHistory delta + O(changed) revisionStore (0 full snapshots).
  const applied = await actions.applyOperations("SHEET", "edit", ops, "turn-e2e-1");
  assert.equal(applied.applied, true);
  assert.equal(calls.vectorOp, 1);
  assert.equal(calls.fullSnap, 0, "O(changed) sheet delta avoids captureWorkspaceSnapshot");
  assert.equal(pushedHistory.length, 1);
  assert.equal(pushedHistory[0].kind, "delta");
  assert.equal(sheetDataStore.Sales.D2.formula, "=B2*C2");
  assert.equal(sheetDataStore.Sales.D6.value, "600");
  assert.deepEqual([...new Set(calls.dirtyRefs)], ["D2", "D3", "D4", "D5", "D6"]);

  const revs = revisionStore.list();
  assert.equal(revs.length, 1);
  assert.equal(revs[0].storageKind, "sheet-delta");

  // 4) Revert AI revision restores only changed cells via O(changed) delta (0 full restores).
  const reverted = await revisionStore.revertAiRevision(revs[0].id);
  assert.equal(reverted.ok, true, `revertAiRevision failed: ${JSON.stringify(reverted)}`);
  assert.equal(calls.fullRestore, 0, "delta revert avoids restoreWorkspaceSnapshot");
  assert.equal(sheetDataStore.Sales.D2.formula || "", "");
  assert.equal(sheetDataStore.Sales.D2.value || "", "");
  assert.equal(sheetDataStore.Sales.A301.value, "P301", "untouched rows remain intact");
});
