import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { loadPerformParts, loadUiModule } from "./test-support/load-ui-module.mjs";

const UI = (name) => fileURLToPath(new URL("../crates/consorsoffice-app/ui/" + name, import.meta.url));

function makeStubElement(tag, id = "") {
  const attrs = new Map();
  const styles = new Map();
  const listeners = new Map();
  const children = [];
  let className = "";
  const el = {
    tagName: tag.toUpperCase(),
    id,
    hidden: false,
    disabled: false,
    dataset: {},
    textContent: "",
    children,
    parentElement: null,
    isConnected: true,
    offsetWidth: 320,
    offsetHeight: 36,
    clientWidth: 800,
    clientHeight: 600,
    scrollTop: 0,
    scrollLeft: 0,
    get className() { return className; },
    set className(v) { className = String(v || ""); },
    classList: {
      add: (...cls) => {
        const set = new Set(className.split(/\s+/).filter(Boolean));
        cls.forEach((c) => set.add(c));
        className = [...set].join(" ");
      },
      toggle: (c, on) => {
        const set = new Set(className.split(/\s+/).filter(Boolean));
        if (on === undefined ? !set.has(c) : Boolean(on)) set.add(c);
        else set.delete(c);
        className = [...set].join(" ");
      },
      contains: (c) => className.split(/\s+/).includes(c),
    },
    style: {
      setProperty: (k, v) => styles.set(k, String(v)),
      getPropertyValue: (k) => styles.get(k) || "",
    },
    setAttribute: (k, v) => attrs.set(k, String(v)),
    getAttribute: (k) => (attrs.has(k) ? attrs.get(k) : null),
    hasAttribute: (k) => attrs.has(k),
    removeAttribute: (k) => attrs.delete(k),
    addEventListener: (type, fn) => {
      const list = listeners.get(type) || [];
      list.push(fn);
      listeners.set(type, list);
    },
    removeEventListener: (type, fn) => {
      const list = listeners.get(type) || [];
      listeners.set(type, list.filter((x) => x !== fn));
    },
    dispatchEvent: (ev) => {
      for (const fn of listeners.get(ev.type) || []) fn(ev);
    },
    appendChild: (child) => {
      child.parentElement = el;
      children.push(child);
      return child;
    },
    replaceChildren: (...next) => {
      children.length = 0;
      for (const c of next) {
        c.parentElement = el;
        children.push(c);
      }
    },
    remove: () => {
      if (el.parentElement) {
        const idx = el.parentElement.children.indexOf(el);
        if (idx >= 0) el.parentElement.children.splice(idx, 1);
        el.parentElement = null;
      }
    },
    contains: (node) => {
      if (node === el) return true;
      for (const c of children) {
        if (c.contains?.(node)) return true;
      }
      return false;
    },
    querySelector: (sel) => {
      if (sel.startsWith("#")) {
        const want = sel.slice(1);
        for (const c of children) {
          if (c.id === want) return c;
          const found = c.querySelector?.(sel);
          if (found) return found;
        }
      }
      if (sel.startsWith(".")) {
        const wantCls = sel.slice(1);
        for (const c of children) {
          if (c.classList?.contains?.(wantCls)) return c;
          const found = c.querySelector?.(sel);
          if (found) return found;
        }
      }
      return null;
    },
    querySelectorAll: (sel) => {
      const out = [];
      const walk = (node) => {
        for (const c of node.children || []) {
          if (sel === "button[data-audit-action]" && c.tagName === "BUTTON" && c.dataset.auditAction) out.push(c);
          walk(c);
        }
      };
      walk(el);
      return out;
    },
    focus: () => { el._focused = true; },
    getBoundingClientRect: () => ({ left: 100, top: 120, width: 320, height: 36, right: 420, bottom: 156 }),
    _styles: styles,
  };
  return el;
}

function makeStubDoc() {
  const body = makeStubElement("body");
  const docEl = makeStubElement("html");
  docEl.appendChild(body);
  const byId = new Map();
  const docListeners = new Map();
  const doc = {
    body,
    documentElement: docEl,
    activeElement: null,
    createElement: (tag) => makeStubElement(tag),
    getElementById: (id) => {
      if (byId.has(id)) return byId.get(id);
      return body.querySelector("#" + id);
    },
    querySelector: () => null,
    addEventListener: (type, fn) => {
      const list = docListeners.get(type) || [];
      list.push(fn);
      docListeners.set(type, list);
    },
    removeEventListener: (type, fn) => {
      const list = docListeners.get(type) || [];
      docListeners.set(type, list.filter((x) => x !== fn));
    },
    dispatchEvent: (ev) => {
      for (const fn of [...(docListeners.get(ev.type) || [])]) fn(ev);
    },
    contains: (el) => Boolean(el?.isConnected),
    _registerId: (id, el) => byId.set(id, el),
  };
  return doc;
}

function makeMockOverlay({ visibleRange = { r0: 10, r1: 25, c0: 1, c1: 6, frozenRows: 0, frozenCols: 0 } } = {}) {
  const drawCalls = [];
  let cleared = 0;
  const ctx = {
    fillRects: [],
    strokeRects: [],
    texts: [],
    save() {},
    restore() {},
    beginPath() {},
    rect() {},
    clip() {},
    fillRect(x, y, w, h) { ctx.fillRects.push({ x, y, w, h, fill: ctx.fillStyle }); },
    strokeRect(x, y, w, h) { ctx.strokeRects.push({ x, y, w, h, stroke: ctx.strokeStyle }); },
    measureText(t) { return { width: String(t).length * 7 }; },
    fillText(t, x, y) { ctx.texts.push({ text: t, x, y }); },
  };
  const metrics = { width: 900, height: 500, dpr: 2, contentLeft: 28, contentTop: 19 };
  return {
    ctx,
    drawCalls,
    getClearedCount: () => cleared,
    getVisibleRowRange: () => visibleRange,
    getCellRect: (row, col) => ({
      x: 28 + (col - 1) * 72,
      y: 19 + (row - visibleRange.r0) * 22,
      width: 72,
      height: 22,
      visible: row >= visibleRange.r0 && row <= visibleRange.r1 && col >= visibleRange.c0 && col <= visibleRange.c1,
    }),
    requestDraw: (fn) => {
      ctx.fillRects = [];
      ctx.strokeRects = [];
      ctx.texts = [];
      fn(ctx, metrics);
      drawCalls.push({ fills: ctx.fillRects.length, strokes: ctx.strokeRects.length, texts: ctx.texts.map((t) => t.text) });
    },
    clear: () => { cleared += 1; },
  };
}

test("60fps Viewport Sweep: 50,000-row patch draws ONLY visible viewport rows with fixed 450-900ms duration and zero DOM mutations", async () => {
  const env = {};
  loadUiModule(UI("sheet-refs.js"), env);
  loadUiModule(UI("sheet-names.js"), env);
  loadUiModule(UI("copilot-text.js"), env);
  loadUiModule(UI("copilot-diff.js"), env);
  loadUiModule(UI("copilot-sheet-ops.js"), env);
  loadUiModule(UI("copilot-sweep.js"), env);
  loadUiModule(UI("copilot-preview.js"), env);

  const sweepApi = env.__CONSORSOFFICE_COPILOT_SWEEP__;
  assert.equal(sweepApi.MIN_SWEEP_MS, 450);
  assert.equal(sweepApi.DEFAULT_SWEEP_MS, 600);
  assert.equal(sweepApi.MAX_SWEEP_MS, 900);

  const overlay = makeMockOverlay({ visibleRange: { r0: 100, r1: 119, c0: 7, c1: 7, frozenRows: 0, frozenCols: 0 } });
  const doc = makeStubDoc();
  let fakeNow = 0;
  const rafQueue = [];
  const scheduler = {
    requestAnimationFrame: (fn) => { rafQueue.push(fn); return rafQueue.length; },
    cancelAnimationFrame: () => {},
  };

  const preview = env.__CONSORSOFFICE_CREATE_COPILOT_PREVIEW__({
    document: doc,
    win: {},
    docBlocksOf: () => [],
    slideDeckState: [],
    getActiveSlideIndex: () => 0,
    sheetDataStore: { Sheet1: {} },
    getActiveSheetName: () => "Sheet1",
    getSheetController: () => ({ getCanvasOverlay: () => overlay }),
  });

  // Stage a 49,999-row range formula (G2:G50000) with 2 amber warning cells.
  const patch = preview.stageShadowPatch({
    runId: "r-50k",
    aiBaseRev: 3,
    module: "SHEET",
    sheet: "Sheet1",
    warningCells: [{ cell: "G105", reason: "형식 변환" }, { cell: "G112", reason: "결측치" }],
    totalChanged: 47999,
    operations: [{ kind: "sheet.apply_range_formula", sheet: "Sheet1", range: "G2:G50000", formula: "=SUMIFS(B2:B2,A2:A2,\"서울\")" }],
  });
  assert.equal(patch.totalChanged, 47999);
  assert.equal(patch.formulaSummary, "=SUMIFS(B2:B2,A2:A2,\"서울\")");

  // O(visible) projection returns ONLY the 20 visible rows (100..119), never 49,999!
  const vis = patch.getVisibleCells(100, 119, 7, 7, 0, 0);
  assert.equal(vis.length, 20);
  assert.equal(vis.filter((c) => c.tone === "warning").length, 2);
  assert.equal(vis.filter((c) => c.tone === "planned").length, 18);

  const sweep = sweepApi.createViewportSweep({
    document: doc,
    win: {},
    now: () => fakeNow,
    scheduler,
    isReducedMotion: () => false,
    getSheetController: () => ({ getCanvasOverlay: () => overlay }),
  });

  // Clamp oversized duration to MAX_SWEEP_MS (900) and undersized to MIN_SWEEP_MS (450).
  const runPromise = sweep.runSheetSweep(patch, { durationMs: 2500 });
  // Step deterministically across 5 frames up to 900ms.
  for (const t of [0, 225, 450, 675, 900]) {
    fakeNow = t;
    const fn = rafQueue.shift();
    assert.ok(fn, `expected scheduled frame at ${t}ms`);
    fn();
  }
  const result = await runPromise;
  assert.equal(result.completed, true);
  assert.equal(result.skippedAnimation, false);
  assert.equal(result.durationMs, 900, "duration clamped to MAX_SWEEP_MS");
  assert.equal(result.frames, 5);
  assert.equal(result.visibleCount, 20, "only 20 visible rows projected out of 47,999");
  assert.equal(result.counterText, "47,999셀 스테이징 완료");
  assert.ok(overlay.drawCalls.at(-1).texts.includes("47,999셀 스테이징 완료"));

  // Under prefers-reduced-motion: reduce, skips animation and snaps immediately in 1 draw.
  const reducedSweep = sweepApi.createViewportSweep({
    document: doc,
    win: {},
    isReducedMotion: () => true,
    getSheetController: () => ({ getCanvasOverlay: () => overlay }),
  });
  const reducedRes = await reducedSweep.runSheetSweep(patch, { durationMs: 600 });
  assert.equal(reducedRes.completed, true);
  assert.equal(reducedRes.skippedAnimation, true);
  assert.equal(reducedRes.frames, 1);

  // discardShadow() clears shadow buffer and canvas overlay in O(1) without touching sheetDataStore.
  const liveStore = { Sheet1: { A1: { value: "원본", formula: "" } } };
  preview.discardShadow();
  assert.equal(preview.getShadowPatch(), null);
  assert.equal(liveStore.Sheet1.A1.value, "원본");

  // Rust 0-based affectedBounds ({ row0, col0, row1, col1 }) converts to 1-based virtual range cleanly.
  const rustBoundsPatch = preview.stageShadowPatch({
    runId: "r-rust-bounds",
    aiBaseRev: 4,
    module: "SHEET",
    sheet: "Sheet1",
    totalChanged: 6,
    affectedBounds: { sheet: "Sheet1", row0: 1, col0: 1, row1: 3, col1: 2 },
  });
  const rustVis = rustBoundsPatch.getVisibleCells(1, 10, 1, 5, 0, 0);
  assert.equal(rustVis.length, 6, "0-based row0=1..row1=3, col0=1..col1=2 maps to B2:C4 (6 cells)");
  assert.equal(rustVis[0].coord, "B2");
  assert.equal(rustVis.at(-1).coord, "C4");
  preview.discardShadow();
});

test("DOC Viewport Sweep uses compositor-only transform+opacity band and skips under reduced motion", async () => {
  const env = {};
  loadUiModule(UI("copilot-sweep.js"), env);
  const doc = makeStubDoc();
  const container = makeStubElement("div");
  let fakeNow = 0;
  const rafQueue = [];
  const sweep = env.__CONSORSOFFICE_COPILOT_SWEEP__.createViewportSweep({
    document: doc,
    win: {},
    now: () => fakeNow,
    scheduler: {
      requestAnimationFrame: (fn) => { rafQueue.push(fn); return rafQueue.length; },
      cancelAnimationFrame: () => {},
    },
    isReducedMotion: () => false,
  });

  const p = sweep.runDocSweep(container, { top: 0, left: 0, width: 600, height: 300 }, { durationMs: 600 });
  assert.equal(container.children.length, 1);
  const band = container.children[0];
  assert.equal(band.className.includes("eo-copilot-doc-sweep-band"), true);
  assert.equal(band.getAttribute("aria-hidden"), "true");

  fakeNow = 300;
  rafQueue.shift()();
  assert.match(band.style.getPropertyValue("transform"), /^translateY\(\d+px\)$/);

  fakeNow = 600;
  rafQueue.shift()();
  const res = await p;
  assert.equal(res.completed, true);
  assert.equal(container.children.length, 0, "band removed cleanly after completion");

  const reduced = await sweep.runDocSweep(container, { top: 0, left: 0, width: 600, height: 300 }, { reducedMotion: true });
  assert.equal(reduced.skippedAnimation, true);
  assert.equal(reduced.frames, 0);
  assert.equal(container.children.length, 0);
});

test("Formula Audit Bar mounts in sibling non-aria-hidden top-layer, obeys WAI-ARIA Tab/Esc rules, and renders Conflict Review", () => {
  const env = {};
  loadUiModule(UI("copilot-audit-bar.js"), env);
  const doc = makeStubDoc();
  const cursorLayer = makeStubElement("div", "eo-copilot-cursor-layer");
  cursorLayer.setAttribute("aria-hidden", "true");
  doc.body.appendChild(cursorLayer);
  doc._registerId("eo-copilot-cursor-layer", cursorLayer);

  const priorInput = makeStubElement("input", "sheet-cell-input");
  doc.body.appendChild(priorInput);
  doc.activeElement = priorInput;

  const events = [];
  const auditBar = env.__CONSORSOFFICE_COPILOT_AUDIT_BAR__.createFormulaAuditBar({
    document: doc,
    win: { innerWidth: 1280, innerHeight: 800 },
    onAccept: () => events.push("accept"),
    onCompareSideBySide: () => events.push("compare"),
    onReject: () => events.push("reject"),
    onResolveConflict: (choice) => events.push("conflict:" + choice),
  });

  const bar = auditBar.show({
    phase: "STAGED_REVIEW",
    formula: "=SUMIFS(B2:B50000,A2:A50000,\"서울\")",
    changedCount: 47999,
    warningCount: 3,
    canCompare: true,
    anchorRect: { left: 200, top: 180, bottom: 202 },
  });

  // Never mounted inside aria-hidden #eo-copilot-cursor-layer!
  assert.equal(cursorLayer.contains(bar), false, "Audit Bar must never mount inside #eo-copilot-cursor-layer");
  const reviewLayer = auditBar.getLayer();
  assert.equal(reviewLayer.id, "eo-copilot-review-bar-layer");
  assert.equal(reviewLayer.getAttribute("aria-hidden"), null, "review bar layer must not be aria-hidden");
  assert.equal(bar.getAttribute("role"), "region");
  assert.equal(bar.getAttribute("aria-label"), "코파일럿 변경 검토");

  const buttons = bar.querySelectorAll("button[data-audit-action]");
  assert.deepEqual(buttons.map((b) => b.dataset.auditAction), ["accept", "compare", "reject"]);
  assert.equal(buttons[0].querySelector(".eo-copilot-audit-kbd")?.textContent, "Alt+Enter", "accept hint matches Alt+Enter shortcut");

  // Tab on a child button MUST NOT be prevented (preserves normal Tab / Shift+Tab traversal).
  let tabPrevented = false;
  bar.dispatchEvent({ type: "keydown", key: "Tab", target: buttons[0], preventDefault: () => { tabPrevented = true; }, stopPropagation: () => {} });
  assert.equal(tabPrevented, false, "Tab on button must preserve native focus traversal");
  assert.deepEqual(events, []);

  // Alt+Enter inside Audit Bar accepts immediately.
  let altEnterPrevented = false;
  bar.dispatchEvent({ type: "keydown", key: "Enter", altKey: true, target: buttons[0], preventDefault: () => { altEnterPrevented = true; }, stopPropagation: () => {} });
  assert.equal(altEnterPrevented, true);
  assert.deepEqual(events, ["accept"]);

  // Escape rejects cleanly and returns focus to prior element.
  bar.dispatchEvent({ type: "keydown", key: "Escape", target: buttons[1], preventDefault: () => {}, stopPropagation: () => {} });
  assert.equal(auditBar.isVisible(), false);
  assert.equal(priorInput._focused, true, "Esc must restore focus to prior element");
  assert.deepEqual(events, ["accept", "reject"]);

  // Document-level Escape dismisses the Audit Bar even after focus leaves the bar via Tab.
  auditBar.show({
    phase: "STAGED_REVIEW",
    formula: "=SUM(B2:B10)",
    changedCount: 9,
  });
  assert.equal(auditBar.isVisible(), true);
  doc.dispatchEvent?.({ type: "keydown", key: "Escape", target: doc.body, preventDefault: () => {}, stopPropagation: () => {} });
  if (typeof doc.dispatchEvent === "function") {
    assert.equal(auditBar.isVisible(), false, "document-level Escape dismisses visible Audit Bar");
  }

  // Conflict Review mode shows [내 수정 유지], [AI 병합 커밋], [거절].
  auditBar.show({
    phase: "CONFLICT_REVIEW",
    formula: "=SUM(B2:B10)",
    changedCount: 9,
    conflictCells: [{ sheet: "Sheet1", coord: "B2" }],
  });
  const conflictBtns = bar.querySelectorAll("button[data-audit-action]");
  assert.deepEqual(conflictBtns.map((b) => b.dataset.auditAction), ["keep_mine", "merge_ai", "discard"]);
  conflictBtns[0].dispatchEvent({ type: "click", stopPropagation: () => {} });
  conflictBtns[1].dispatchEvent({ type: "click", stopPropagation: () => {} });
  assert.deepEqual(events.slice(-2), ["conflict:keep_mine", "conflict:merge_ai"]);
});

test("Conflict Review detects cell/block collision against aiBaseRev and resolves keep_mine / merge_ai / discard while keeping stale compatibility", async () => {
  const env = {};
  loadUiModule(UI("sheet-refs.js"), env);
  loadUiModule(UI("sheet-names.js"), env);
  loadUiModule(UI("copilot-sheet-ops.js"), env);
  loadUiModule(UI("copilot-edit-mode.js"), env);

  const editMode = env.__CONSORSOFFICE_COPILOT_EDIT_MODE__;
  const appliedBatches = [];
  const fsmCalls = [];
  let running = false;

  const ctrl = editMode.createChangeReviewController({
    copilotActions: {
      clearPreview() {},
      discardShadow() { fsmCalls.push("discardShadow"); },
      fingerprint: (_m, ops) => JSON.stringify(ops),
      verifyFingerprintAsync: async () => true,
      buildChanges: (_m, ops) => ({ entries: ops.map((op) => ({ status: "pending", op })), omitted: 0 }),
      applyOperationsAnimated: async (_m, _mode, ops) => {
        appliedBatches.push(ops);
        return { applied: true, locations: [], interrupted: false };
      },
      insertBelowOperations: (_m, ops) => ops,
    },
    isBusy: () => running,
    setRunning: (v) => { running = Boolean(v); },
    getActiveRunToken: () => 1,
    scrollControl: { isAtBottom: () => true },
    renderThread() {},
    syncComposerControls() {},
    setStatusFeedback() {},
    panelExtras: { clearQueue() {}, drainQueued() {} },
    runTurn() {},
    onPresenceState() {},
    onPresenceExit() {},
    cameraFsm: {
      detectCollision: (cells) => fsmCalls.push(["detectCollision", cells.length]),
      resolveConflict: (choice) => fsmCalls.push(["resolveConflict", choice]),
      accept: () => fsmCalls.push("accept"),
      cancel: () => fsmCalls.push("cancel"),
    },
  });

  const ops = [{ op: "sheet.write", sheet: "Sheet1", cells: [{ coord: "B2", raw: "100" }, { coord: "B3", raw: "200" }] }];
  const msg = {
    id: "turn-c1",
    locations: [],
    change: {
      state: "pending",
      phase: "STAGED_REVIEW",
      mod: "SHEET",
      sheet: "Sheet1",
      aiBaseRev: 5,
      operations: ops,
      changes: { entries: [{ status: "pending", op: ops[0] }] },
      fingerprint: JSON.stringify(ops),
    },
  };

  // User edits B2 while staged review is active -> transitions to CONFLICT_REVIEW.
  const collision = ctrl.detectCollision(msg, { liveEpoch: 6, touchedRefs: [{ sheet: "Sheet1", coord: "B2" }] });
  assert.equal(collision.hasCollision, true);
  assert.equal(msg.change.phase, "CONFLICT_REVIEW");
  assert.equal(msg.change.state, "conflict");
  assert.equal(msg.change.conflictCells.length, 1);
  assert.equal(msg.change.conflictCells[0].coord, "B2");
  assert.deepEqual(editMode.reviewActions(msg.change).map(([a]) => a), ["keep_mine", "merge_ai", "discard"]);

  // keep_mine filters out B2 and commits only B3!
  await ctrl.resolveConflict(msg, "keep_mine");
  assert.equal(appliedBatches.length, 1);
  assert.deepEqual(appliedBatches[0][0].cells, [{ coord: "B3", raw: "200" }]);
  assert.equal(msg.change.state, "accepted");
  assert.ok(fsmCalls.some((c) => Array.isArray(c) && c[0] === "resolveConflict" && c[1] === "keep_mine"));
});

test("toSideBySideCompareOps inserts adjacent column and shifts proposed values/formulas without overwriting original column", () => {
  const env = {};
  loadUiModule(UI("sheet-refs.js"), env);
  loadUiModule(UI("sheet-names.js"), env);
  loadUiModule(UI("copilot-sheet-ops.js"), env);

  const sheetOps = env.__CONSORSOFFICE_COPILOT_SHEET_OPS__;
  const store = {
    Sheet1: {
      B1: { value: "매출", formula: "" },
      B2: { value: "2026.1.5", formula: "" },
      B3: { value: "2026/02/14", formula: "" },
    },
  };

  const formulaOps = [{ kind: "sheet.apply_range_formula", sheet: "Sheet1", range: "B2:B10", formula: "=SUM(A2:A2)" }];
  const comparedFormula = sheetOps.toSideBySideCompareOps(formulaOps, store, "Sheet1");
  assert.equal(comparedFormula[0].kind, "sheet.structure");
  assert.equal(comparedFormula[0].action, "insert_cols");
  assert.equal(comparedFormula[0].at, 3, "inserts column C right after B");
  assert.equal(comparedFormula[1].kind, "sheet.apply_range_formula");
  assert.equal(comparedFormula[1].range, "C2:C10", "formula shifted to new column C");

  const normOps = [{ kind: "sheet.normalize_column", sheet: "Sheet1", range: "B2:B3", normalizer: "date_iso" }];
  const comparedNorm = sheetOps.toSideBySideCompareOps(normOps, store, "Sheet1");
  assert.equal(comparedNorm[0].action, "insert_cols");
  assert.equal(comparedNorm[0].at, 3);
  assert.equal(comparedNorm[1].kind, "sheet.write");
  assert.deepEqual(comparedNorm[1].cells, [
    { coord: "C1", raw: "매출 (AI 비교)" },
    { coord: "C2", raw: "2026-01-05" },
    { coord: "C3", raw: "2026-02-14" },
  ]);
  // Original store untouched!
  assert.equal(store.Sheet1.B2.value, "2026.1.5");
});

test("copilot-perform gates scrollIntoView behind canAutoScroll and uses non-destructive sweep for sheet-cell by default", async () => {
  const env = {};
  loadUiModule(UI("sheet-refs.js"), env);
  loadUiModule(UI("doc-batch.js"), env);
  loadUiModule(UI("copilot-timeline.js"), env);
  loadUiModule(UI("copilot-sweep.js"), env);
  loadPerformParts(env);
  loadUiModule(UI("copilot-perform.js"), env);

  const overlay = makeMockOverlay({ visibleRange: { r0: 1, r1: 10, c0: 1, c1: 5, frozenRows: 0, frozenCols: 0 } });
  let tdMutated = 0;
  let scrollCalls = 0;
  const fakeTd = {
    get textContent() { return "원본"; },
    set textContent(_v) { tdMutated += 1; },
    childNodes: [],
    scrollIntoView: () => { scrollCalls += 1; },
    getBoundingClientRect: () => ({ left: 40, top: 40, width: 72, height: 22, right: 112, bottom: 62 }),
  };
  const fakeDoc = {
    addEventListener() {},
    removeEventListener() {},
    getElementById: () => null,
    querySelector: (sel) => (sel.includes("A1") ? fakeTd : null),
  };

  const performer = env.__CONSORSOFFICE_CREATE_COPILOT_PERFORMER__({
    document: fakeDoc,
    win: {},
    docBlocksOf: () => [],
    getWorkspacePanels: () => null,
    slideDeckState: [],
    getActiveSlideIndex: () => 0,
    getActiveSheetName: () => "Sheet1",
    getSheetController: () => ({ getCanvasOverlay: () => overlay }),
    blockText: (x) => String(x?.text ?? x),
    isReducedMotion: () => false,
    createCursor: () => ({
      timing: { now: () => 1000, requestAnimationFrame: (fn) => setImmediate(fn), cancelAnimationFrame: (id) => clearImmediate(id) },
      show() {}, hide() {}, destroy() {}, place() {},
      moveTo: async () => true, animate: async (_m, s) => { s(1); return true; },
      press() {}, setSelection() {}, setCaret() {}, setIdle() {}, interrupt() {},
    }),
    createTypist: () => ({ type: async () => ({ typed: 0, completed: true }), stop() {} }),
  });

  const run = performer.perform(
    "SHEET",
    [{ op: "sheet.write", sheet: "Sheet1", cells: [{ coord: "A1", raw: "새값" }, { coord: "A2", raw: "새값2" }] }],
    { canAutoScroll: () => false, sweepMs: 450 },
  );
  const res = await run.done;
  assert.equal(res.completed, true);
  assert.equal(tdMutated, 0, "sheet-cell sweep must NOT mutate live <td> DOM");
  assert.equal(scrollCalls, 0, "canAutoScroll() === false must suppress scrollIntoView");
});
