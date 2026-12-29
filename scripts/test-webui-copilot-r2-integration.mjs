import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { loadUiModule } from "./test-support/load-ui-module.mjs";
import { createFakeClock } from "./test-support/fake-clock.mjs";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { UI_CHUNKS } from "./build-ui-chunks.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const UI = (name) => path.join(REPO, "crates/consorsoffice-app/ui", name);
const COPILOT_FILES = UI_CHUNKS.find((c) => c.id === "copilot").files;

function loadCopilotSourceStack(env) {
  loadUiModule(UI("icons.js"), env);
  loadUiModule(UI("zoom-range.js"), env);
  loadUiModule(UI("sheet-utils.js"), env);
  loadUiModule(UI("sheet-refs.js"), env);
  loadUiModule(UI("sheet-names.js"), env);
  loadUiModule(UI("sheet-look.js"), env);
  loadUiModule(UI("sheet-layout.js"), env);
  loadUiModule(UI("sheet-delta.js"), env);
  loadUiModule(UI("sheet-history.js"), env);
  loadUiModule(UI("sheet-store.js"), env);
  for (const file of COPILOT_FILES) {
    loadUiModule(UI(file), env);
  }
}

function makeBaseEnv(document, clock, { reducedMotion = false } = {}) {
  if (document.defaultView) {
    document.defaultView.performance = { now: () => clock.now() };
    document.defaultView.setTimeout = clock.setTimeout;
    document.defaultView.clearTimeout = clock.clearTimeout;
    document.defaultView.requestAnimationFrame = clock.requestAnimationFrame;
    document.defaultView.cancelAnimationFrame = clock.cancelAnimationFrame;
    document.defaultView.matchMedia = (q) => ({ matches: Boolean(reducedMotion && String(q).includes("prefers-reduced-motion")) });
  }
  const storageMap = new Map();
  return {
    document,
    innerWidth: 1280,
    innerHeight: 800,
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout,
    requestAnimationFrame: clock.requestAnimationFrame,
    cancelAnimationFrame: clock.cancelAnimationFrame,
    performance: { now: () => clock.now() },
    matchMedia: (q) => ({ matches: Boolean(reducedMotion && String(q).includes("prefers-reduced-motion")) }),
    addEventListener() {},
    removeEventListener() {},
    getComputedStyle: () => ({ getPropertyValue: () => "" }),
    getSelection: () => ({ rangeCount: 0, isCollapsed: true }),
    btoa: (s) => Buffer.from(s, "binary").toString("base64"),
    atob: (s) => Buffer.from(s, "base64").toString("binary"),
    CustomEvent: class CustomEvent {
      constructor(type, init = {}) {
        this.type = type;
        this.bubbles = Boolean(init.bubbles);
        this.cancelable = Boolean(init.cancelable);
        this.detail = init.detail;
        this.defaultPrevented = false;
      }
      preventDefault() {
        if (this.cancelable) this.defaultPrevented = true;
      }
    },
    Event: class Event {
      constructor(type, init = {}) {
        this.type = type;
        this.bubbles = Boolean(init.bubbles);
      }
    },
    localStorage: {
      getItem: (k) => (storageMap.has(k) ? storageMap.get(k) : null),
      setItem: (k, v) => storageMap.set(k, String(v)),
      removeItem: (k) => storageMap.delete(k),
    },
  };
}

// ---------------------------------------------------------------------------
// 1. P0-1 Telemetry Contract Parsing, Korean Labels, Graceful 1.5s Fadeout,
//    SHEET 150% Zoom Cursor & HWP autoScroll
// ---------------------------------------------------------------------------

test("P0-1: telemetry parses paragraph:N/slide:N/Sheet!A1:B2/page:N/tool:<name>, translates labels to Korean, scales SHEET 150% zoom, forwards HWP autoScroll, and fades out gracefully in 1500ms", async () => {
  const { document } = await createWorkspaceHarness();
  const clock = createFakeClock();
  const env = makeBaseEnv(document, clock);
  loadCopilotSourceStack(env);

  const editor = document.getElementById("doc-editor");
  editor.replaceChildren();
  for (let i = 0; i < 6; i += 1) {
    const p = document.createElement("p");
    p.textContent = `본문 문단 ${i}`;
    p.getBoundingClientRect = () => ({ left: 100, top: 80 + i * 40, width: 420, height: 24, right: 520, bottom: 104 + i * 40 });
    editor.appendChild(p);
  }

  const sheetVp = document.getElementById("sheet-viewport");
  sheetVp.getBoundingClientRect = () => ({ left: 50, top: 100, width: 800, height: 500, right: 850, bottom: 600 });
  const stage = document.createElement("div");
  stage.className = "canvas-stage";
  stage.style.zoom = "150%";
  const origClosest = sheetVp.closest?.bind(sheetVp);
  sheetVp.closest = (sel) => (sel === ".canvas-stage" ? stage : origClosest?.(sel) ?? null);
  env.__CONSORSOFFICE_ZOOM__.visualScale = () => 1.5;
  env.__CONSORSOFFICE_ZOOM__.screenRect = (el) => el.getBoundingClientRect();

  let activeMod = "DOC";
  let streamPieceHandler = null;
  let activeReqId = "";
  let resolveTurn = null;
  const hwpCalls = [];
  const hwpHost = {
    getStatus: () => "ready",
    usesLegacy: () => false,
    onChange() {},
    onStatus() {},
    onChromeInsets() {},
    onCopilotAction() {},
    setShellContext: async () => true,
    call: async (method, params) => {
      hwpCalls.push({ method, params });
      if (method === "readParagraphRange") {
        return { documentGeneration: 1, totalParagraphs: 10, paragraphs: [{ index: 0, text: "가" }] };
      }
      return { ok: true };
    },
  };

  const sheetDataStore = { Sheet1: { B2: { value: "100", formula: "" } } };
  const sheetRowCounts = { Sheet1: 20 };
  const slideDeckState = [{ title: "1", lower: "" }, { title: "2", lower: "" }, { title: "3", lower: "" }];
  const mockSheetCtrl = {
    getSelectionRange: () => ({ r1: 1, c1: 1, r2: 1, c2: 1 }),
    getCanvasOverlay: () => ({
      getVisibleRowRange: () => ({ r0: 1, r1: 20, c0: 1, c1: 8 }),
      getCellRect: () => ({ x: 160, y: 48, width: 80, height: 24, visible: true }),
    }),
    snapshotDomSheetCells: () => sheetDataStore.Sheet1,
    restoreDomSheetCells() {},
    recalculateActiveSheetFormulas: async () => {},
  };

  env.localStorage.setItem(
    "consorsoffice.copilot.prefs.v1",
    JSON.stringify({ activeProvider: "ollama", activeModel: "qwen2.5", instantApply: true }),
  );

  const ui = env.__CONSORSOFFICE_CREATE_COPILOT_UI__({
    document,
    invokeIpc: async (cmd, payloadStr, opts) => {
      const p = typeof payloadStr === "string" ? JSON.parse(payloadStr) : payloadStr;
      if (p.action === "copilot_run") {
        activeReqId = p.requestId;
        streamPieceHandler = opts?.stream?.onPiece || null;
        return new Promise((res) => { resolveTurn = res; });
      }
      return { status: "ok" };
    },
    canStreamIpc: () => true,
    docTabStore: { DOC: null, HWP: null },
    sheetDataStore,
    sheetRowCounts,
    slideDeckState,
    getActiveModule: () => activeMod,
    getActiveSheetName: () => "Sheet1",
    getActiveSlideIndex: () => 0,
    getSheetController: () => mockSheetCtrl,
    getWorkspacePanels: () => ({}),
    getHwpHost: () => hwpHost,
    captureWorkspaceSnapshot: () => ({}),
    restoreWorkspaceSnapshot: async () => {},
    commitDeferredUndoSnapshot: () => {},
    getHistoryMutationEpoch: () => 1,
    setStatusFeedback: () => {},
  });
  ui.bind();
  await flushAsyncTurns(4);
  ui.setOpen(true);

  const input = document.getElementById("copilot-input");
  input.value = "문서를 확인해 줘";
  document.getElementById("btn-copilot-send").click();
  await flushAsyncTurns(4);
  assert.ok(streamPieceHandler, "stream piece handler active");

  // 1a. DOC paragraph:4 MUST target index 4 (NOT paragraph 0) and translate phaseLabel="thinking" to Korean!
  streamPieceHandler({
    requestId: activeReqId,
    seq: 0,
    text: "",
    kind: "telemetry",
    phaseLabel: "thinking",
    cursorTarget: "paragraph:4",
  });
  const camState = ui.getCameraFsm().getState();
  assert.equal(camState.targetAnchor?.paragraphIndex, 4, "paragraph:4 must resolve to index 4, never fall back to 0");
  assert.equal(camState.targetLabel, "문단 5", "paragraph:4 must localize to Korean '문단 5'");
  const ticker = document.getElementById("eo-copilot-presence-ticker");
  assert.ok(ticker, "presence ticker exists");
  assert.equal(ticker.textContent, "생각하는 중", "raw English 'thinking' must translate to '생각하는 중'");

  // 1b. tool:<name> and verifying/tool_planning/drafting labels must be pure Korean!
  clock.advance(300);
  streamPieceHandler({
    requestId: activeReqId,
    seq: 1,
    text: "",
    kind: "telemetry",
    phaseLabel: "tool_planning",
    cursorTarget: "tool:verify_doc_numbers",
  });
  assert.equal(ticker.textContent, "문서 확인 중", "tool_planning translates to '문서 확인 중'");
  assert.ok(!/tool:|verify_doc_numbers|tool_planning/i.test(ui.getCameraFsm().getState().targetLabel), "no raw English tool token in camera badge");

  clock.advance(300);
  streamPieceHandler({
    requestId: activeReqId,
    seq: 2,
    text: "",
    kind: "telemetry",
    phaseLabel: "verifying",
    cursorTarget: "paragraph:2",
  });
  assert.equal(ticker.textContent, "검증하는 중", "verifying translates to '검증하는 중'");

  // 1c. Graceful 1,500ms fadeout on turn end (NOT abrupt immediate removal!)
  resolveTurn({ reply: "확인했습니다.", operations: [] });
  await flushAsyncTurns(6);
  const cursorAfterTurn = document.getElementById("eo-copilot-cursor-layer");
  assert.ok(cursorAfterTurn, "telemetry cursor must remain during graceful 1,500ms fadeout instead of abrupt immediate removal");
  clock.advance(1400);
  assert.ok(document.getElementById("eo-copilot-cursor-layer"), "cursor still fading before 1,500ms elapses");
  clock.advance(400);
  assert.equal(document.getElementById("eo-copilot-cursor-layer"), null, "cursor exits and destroys after 1,500ms fadeout");

  // 1d. SHEET zoom cursor scaling at 150% on virtualized off-DOM cell B200: layout x=160, y=48 => screen x=50 + 160*1.5 = 290, y=100 + 48*1.5 = 172
  activeMod = "SHEET";
  ui.onModuleChanged("user");
  input.value = "시트 확인";
  document.getElementById("btn-copilot-send").click();
  await flushAsyncTurns(4);
  streamPieceHandler({
    requestId: activeReqId,
    seq: 0,
    text: "",
    kind: "telemetry",
    phaseLabel: "drafting",
    cursorTarget: "Sheet1!B200:C204",
  });
  clock.advance(200);
  const sheetCam = ui.getCameraFsm().getState();
  assert.equal(sheetCam.targetAnchor?.sheet, "Sheet1");
  assert.equal(sheetCam.targetAnchor?.range, "B200:C204");
  const pointerEl = document.querySelector("#eo-copilot-cursor-layer .eo-copilot-pointer");
  const tf = pointerEl?.style?.getPropertyValue?.("transform") || "";
  const m = /translate\(([-\d.]+)px,\s*([-\d.]+)px\)/.exec(tf);
  assert.ok(m, `pointer transform expected, got: ${tf}`);
  const px = Number(m[1]);
  const py = Number(m[2]);
  // At 150% zoom: rect.left = 50 + 160*1.5 = 290, rect.width = 80*1.5 = 120 -> tx = 290 + min(24, 30) = 314
  // rect.top = 100 + 48*1.5 = 172, rect.height = 24*1.5 = 36 -> ty = 172 + min(16, 18) = 188
  assert.ok(px >= 300 && px <= 330, `expected 150%-zoomed SHEET cursor x near 314, got ${px}`);
  assert.ok(py >= 180 && py <= 200, `expected 150%-zoomed SHEET cursor y near 188, got ${py}`);
  resolveTurn({ reply: "시트 완료", operations: [] });
  await flushAsyncTurns(6);

  // 1e. SLIDE slide:2 & PDF page:4 parsing
  activeMod = "SLIDE";
  ui.onModuleChanged("user");
  input.value = "슬라이드 확인";
  document.getElementById("btn-copilot-send").click();
  await flushAsyncTurns(4);
  streamPieceHandler({
    requestId: activeReqId,
    seq: 0,
    text: "",
    kind: "telemetry",
    phaseLabel: "thinking",
    cursorTarget: "slide:2",
  });
  assert.equal(ui.getCameraFsm().getState().targetAnchor?.slideIndex, 2);
  assert.equal(ui.getCameraFsm().getState().targetLabel, "슬라이드 3");
  resolveTurn({ reply: "슬라이드 완료", operations: [] });
  await flushAsyncTurns(6);

  activeMod = "PDF";
  ui.onModuleChanged("user");
  input.value = "PDF 확인";
  document.getElementById("btn-copilot-send").click();
  await flushAsyncTurns(4);
  streamPieceHandler({
    requestId: activeReqId,
    seq: 0,
    text: "",
    kind: "telemetry",
    phaseLabel: "thinking",
    cursorTarget: "page:4",
  });
  assert.equal(ui.getCameraFsm().getState().targetAnchor?.page, 4);
  assert.equal(ui.getCameraFsm().getState().targetLabel, "4쪽");
  resolveTurn({ reply: "PDF 완료", operations: [] });
  await flushAsyncTurns(6);

  // 1f. HWP telemetry forwards autoScroll based on cameraFsm.canAutoScroll()
  activeMod = "HWP";
  ui.onModuleChanged("user");
  hwpCalls.length = 0;
  input.value = "한글 확인";
  document.getElementById("btn-copilot-send").click();
  await flushAsyncTurns(4);
  ui.getCameraFsm().setUserFocused(false);
  ui.getCameraFsm().clickFollow();
  streamPieceHandler({
    requestId: activeReqId,
    seq: 0,
    text: "",
    kind: "telemetry",
    phaseLabel: "thinking",
    cursorTarget: "paragraph:3",
  });
  await flushAsyncTurns(2);
  const hlFollow = hwpCalls.findLast((c) => c.method === "highlightTarget");
  assert.ok(hlFollow, "highlightTarget called for HWP telemetry");
  assert.equal(hlFollow.params.paragraphIndex, 3);
  assert.equal(hlFollow.params.autoScroll, true, "autoScroll=true when camera is following");

  ui.getCameraFsm().setUserFocused(true);
  streamPieceHandler({
    requestId: activeReqId,
    seq: 1,
    text: "",
    kind: "telemetry",
    phaseLabel: "drafting",
    cursorTarget: "paragraph:5",
  });
  await flushAsyncTurns(2);
  const hlFree = hwpCalls.findLast((c) => c.method === "highlightTarget");
  assert.equal(hlFree.params.paragraphIndex, 5);
  assert.equal(hlFree.params.autoScroll, false, "autoScroll=false when user owns camera");

  // Starting next run / Esc cancel removes fading cursor immediately
  document.dispatchEvent({ type: "keydown", key: "Escape", preventDefault() {}, stopPropagation() {} });
  await flushAsyncTurns(4);
  assert.equal(document.getElementById("eo-copilot-cursor-layer"), null, "Esc cancel cleans up immediately");
  resolveTurn({ reply: "done", operations: [] });
});

// ---------------------------------------------------------------------------
// 2. P0-3 applyDocBlockDelta Ordered Safety & scanDraftPii Fail-Closed block_egress
// ---------------------------------------------------------------------------

test("P0-3: applyDocBlockDelta applies in-place replacements before descending removals with sparse appends, and scanDraftPii fails closed under block_egress", async () => {
  const { document } = await createWorkspaceHarness();
  const clock = createFakeClock();
  const env = makeBaseEnv(document, clock);
  loadCopilotSourceStack(env);

  const editor = document.getElementById("doc-editor");
  editor.replaceChildren();
  for (const txt of ["B0", "B1", "B2", "B3"]) {
    const p = document.createElement("p");
    p.textContent = txt;
    editor.appendChild(p);
  }

  let piiMode = "block_egress";
  let piiScanBehavior = "throw";
  let copilotRunCalls = 0;
  const feedbacks = [];

  env.__CONSORSOFFICE_DESKTOP_BRIDGE__ = {
    isAvailable: () => true,
    copilotShared: {
      get: async () => ({
        activeProvider: "openai",
        activeModel: "gpt-4o",
        reasoningEffort: "medium",
        urlsByProvider: { openai: "https://api.openai.com/v1" },
        modelsByProvider: { openai: "gpt-4o" },
        keysByProvider: { openai: "sk-test-1234" },
        keyUrlsByProvider: { openai: "https://api.openai.com/v1" },
        discoveredByProvider: {},
        enterprise: { managed: true, piiMode },
        version: 1,
      }),
      set: async (p) => ({ ...p, version: 2 }),
    },
  };

  const ui = env.__CONSORSOFFICE_CREATE_COPILOT_UI__({
    document,
    invokeIpc: async (_cmd, payloadStr) => {
      const p = typeof payloadStr === "string" ? JSON.parse(payloadStr) : payloadStr;
      if (p.action === "copilot_scan_pii") {
        if (piiScanBehavior === "throw") throw new Error("IPC timeout");
        if (piiScanBehavior === "invalid") return { status: "error" };
        return { status: "ok", summary: { total: 0 } };
      }
      if (p.action === "copilot_run") {
        copilotRunCalls += 1;
        return { reply: "ok", operations: [] };
      }
      return { status: "ok" };
    },
    canStreamIpc: () => false,
    docTabStore: { DOC: null, HWP: null },
    sheetDataStore: { Sheet1: {} },
    sheetRowCounts: { Sheet1: 12 },
    slideDeckState: [{ title: "1", lower: "" }],
    getActiveModule: () => "DOC",
    getActiveSheetName: () => "Sheet1",
    getActiveSlideIndex: () => 0,
    getSheetController: () => null,
    getWorkspacePanels: () => ({}),
    captureWorkspaceSnapshot: () => ({ activeModule: "DOC" }),
    restoreWorkspaceSnapshot: async () => {},
    commitDeferredUndoSnapshot: () => {},
    getHistoryMutationEpoch: () => 1,
    setStatusFeedback: (msg) => feedbacks.push(msg),
  });
  ui.bind();
  await flushAsyncTurns(4);
  ui.setOpen(true);

  // 2a. applyDocBlockDelta mixed removal (index 0) + in-place replacement (index 2) + sparse append (index 5)
  const deltaRes = await ui.applyDocBlockDelta({
    module: "DOC",
    afterBlocks: [
      { index: 0, node: null },
      { index: 2, node: { t: "el", tag: "p", children: [{ t: "text", v: "New2" }] } },
      { index: 5, node: { t: "el", tag: "p", children: [{ t: "text", v: "New5" }] } },
    ],
  });
  assert.equal(deltaRes.ok, true, "mixed delta applyDocBlockDelta succeeds");
  const textsAfter = Array.from(editor.children).map((el) => el.textContent);
  assert.deepEqual(
    textsAfter,
    ["B1", "New2", "B3", "New5"],
    `expected [B1, New2, B3, New5] without index shifting, got ${JSON.stringify(textsAfter)}`,
  );

  // 2b. scanDraftPii Fail-Closed when IPC throws under block_egress
  const input = document.getElementById("copilot-input");
  const sendBtn = document.getElementById("btn-copilot-send");
  input.value = "외부로 보낼 일반 문장";
  await ui.scanDraftPii();
  assert.equal(sendBtn.disabled, true, "send button MUST be disabled when PII scan throws under block_egress");
  // Even Enter key submission must Fail-Closed block!
  input.dispatchEvent({ type: "keydown", key: "Enter", shiftKey: false, preventDefault() {} });
  await flushAsyncTurns(6);
  assert.equal(copilotRunCalls, 0, "copilot_run MUST NOT fire when PII scan fails under block_egress");
  assert.ok(feedbacks.some((m) => /차단|실패/.test(m)), `expected Korean block feedback, got: ${JSON.stringify(feedbacks)}`);

  // 2c. scanDraftPii Fail-Closed when IPC returns invalid payload under block_egress
  piiScanBehavior = "invalid";
  await ui.scanDraftPii("다른 문장");
  assert.equal(sendBtn.disabled, true, "send button MUST stay disabled on invalid PII scan payload");
  input.value = "다른 문장";
  input.dispatchEvent({ type: "keydown", key: "Enter", shiftKey: false, preventDefault() {} });
  await flushAsyncTurns(6);
  assert.equal(copilotRunCalls, 0, "copilot_run MUST NOT fire on invalid PII scan response");

  // 2d. Once PII scan succeeds with total: 0, submission proceeds cleanly
  piiScanBehavior = "clean";
  await ui.scanDraftPii("정상 문장");
  assert.equal(sendBtn.disabled, false, "send button re-enables after clean PII scan");
  input.value = "정상 문장";
  sendBtn.click();
  await flushAsyncTurns(6);
  assert.equal(copilotRunCalls, 1, "clean scan allows remote submission");
});

// ---------------------------------------------------------------------------
// 3. P0-4 Sheet Viewport Scroll Debounce + viewportSyncSeq + Lazy Guard + Tab Hydration
// ---------------------------------------------------------------------------

test("P0-4: ordinary sheet scroll never touches getCanvasOverlay, session-backed scroll debounces 80ms with stale-response guard, and tab switch hydrates immediately", async () => {
  const { document } = await createWorkspaceHarness();
  const clock = createFakeClock();
  const env = makeBaseEnv(document, clock);
  loadCopilotSourceStack(env);

  let activeSheet = "Sheet1";
  let overlayCalls = 0;
  let visibleRange = { r0: 1, r1: 30, c0: 1, c1: 6 };
  const readResolvers = [];
  const readRequests = [];
  const refreshedBatches = [];

  const sheetDataStore = {
    Sheet1: { A1: { value: "ordinary", formula: "" } },
    Sheet2: { A1: { value: "backed", formula: "" } },
  };
  const sheetRowCounts = { Sheet1: 20, Sheet2: 200000 };

  const mockSheetCtrl = {
    store: {
      readViewport: (req) => {
        readRequests.push(req);
        return new Promise((resolve) => readResolvers.push({ req, resolve }));
      },
      runVectorOp: async () => ({
        ok: true,
        answer: {
          changedCount: 200000,
          deltaTruncated: true,
          mirrorInvalidated: true,
          affectedBounds: { sheet: "Sheet2", range: "B1:B200000", row0: 0, col0: 1, row1: 199999, col1: 1 },
        },
      }),
    },
    getSelectionRange: () => ({ r1: 1, c1: 1, r2: 1, c2: 1 }),
    getCanvasOverlay: () => {
      overlayCalls += 1;
      return { getVisibleRowRange: () => ({ ...visibleRange }) };
    },
    refreshCells: (refs) => refreshedBatches.push([...refs]),
    snapshotDomSheetCells: () => sheetDataStore[activeSheet] || {},
    restoreDomSheetCells() {},
    recalculateActiveSheetFormulas: async () => {},
  };

  const ui = env.__CONSORSOFFICE_CREATE_COPILOT_UI__({
    document,
    invokeIpc: async () => ({ status: "ok" }),
    canStreamIpc: () => false,
    docTabStore: { DOC: null, HWP: null },
    sheetDataStore,
    sheetRowCounts,
    slideDeckState: [{ title: "1", lower: "" }],
    getActiveModule: () => "SHEET",
    getActiveSheetName: () => activeSheet,
    getActiveSlideIndex: () => 0,
    getSheetController: () => mockSheetCtrl,
    getWorkspacePanels: () => ({}),
    captureWorkspaceSnapshot: () => ({}),
    restoreWorkspaceSnapshot: async () => {},
    commitDeferredUndoSnapshot: () => {},
    getHistoryMutationEpoch: () => 1,
    setStatusFeedback: () => {},
  });
  ui.bind();
  await flushAsyncTurns(2);

  // 3a. Lazy guard: scrolling ordinary Sheet1 MUST NOT call getCanvasOverlay()!
  const vp = document.getElementById("sheet-viewport");
  vp.scrollTop = 400;
  vp.dispatchEvent({ type: "scroll", target: vp });
  clock.advance(200);
  assert.equal(overlayCalls, 0, "ordinary sheet scroll MUST NEVER eagerly invoke getCanvasOverlay()");
  assert.equal(readRequests.length, 0);

  // Mark Sheet2 as session-backed via executeVectorSheetOp
  const vecPromise = env.__CONSORSOFFICE_COPILOT_SHEET_OPS__.executeVectorSheetOp(
    "sheet.apply_range_formula",
    { kind: "sheet.apply_range_formula", sheet: "Sheet2", range: "B1:B200000", formula: "=A1*2" },
    { sheetName: "Sheet2", sheetDataStore, sheetRowCounts, locations: [], getSheetController: () => mockSheetCtrl },
  );
  await flushAsyncTurns(2);
  // Resolve initial hydration triggered by executeVectorSheetOp
  readResolvers.shift()?.resolve({ ok: true, cells: [{ sheet: "Sheet2", cell: "B1", raw: "=A1*2", value: "2" }] });
  await vecPromise;
  readRequests.length = 0;
  refreshedBatches.length = 0;

  // 3b. Switching to Sheet2 triggers IMMEDIATE visible-viewport hydration (no 80ms wait!)
  activeSheet = "Sheet2";
  visibleRange = { r0: 10, r1: 40, c0: 1, c1: 6 };
  assert.equal(typeof ui.onSheetSwitched, "function", "copilotUi exposes onSheetSwitched");
  ui.onSheetSwitched("Sheet2");
  assert.equal(readRequests.length, 1, "switching to session-backed tab triggers immediate readViewport hydration");

  // 3c. Rapid scroll coalesces via 80ms debounce + stale-response guard drops out-of-order response #1!
  visibleRange = { r0: 100, r1: 130, c0: 1, c1: 6 };
  vp.dispatchEvent({ type: "scroll", target: vp });
  clock.advance(40);
  visibleRange = { r0: 200, r1: 230, c0: 1, c1: 6 };
  vp.dispatchEvent({ type: "scroll", target: vp });
  assert.equal(readRequests.length, 1, "scroll events within 80ms window must NOT fire immediately");
  clock.advance(80);
  assert.equal(readRequests.length, 2, "debounced scroll coalesces into 1 readViewport request at 80ms");

  // Resolve newer request #2 FIRST, then older stale request #1 SECOND
  const req1 = readResolvers.shift();
  const req2 = readResolvers.shift();
  req2.resolve({ ok: true, cells: [{ sheet: "Sheet2", cell: "B205", raw: "=A205*2", value: "410" }] });
  await flushAsyncTurns(4);
  assert.equal(sheetDataStore.Sheet2.B205?.value, "410", "newest response applies cleanly");
  const refreshCountAfterNewest = refreshedBatches.length;

  req1.resolve({ ok: true, cells: [{ sheet: "Sheet2", cell: "B15", raw: "STALE", value: "STALE" }] });
  await flushAsyncTurns(4);
  assert.equal(sheetDataStore.Sheet2.B15, undefined, "stale response MUST NOT mutate sheetDataStore");
  assert.equal(refreshedBatches.length, refreshCountAfterNewest, "stale response MUST NOT call refreshCells");
});

// ---------------------------------------------------------------------------
// 4. P1-6 Context Menu & HWP shell_copilot_action Relay
// ---------------------------------------------------------------------------

test("P1-6: handles consorsoffice:copilot-context-action and HWP shell_copilot_action relay for inline_edit and quick recipes", async () => {
  const { document } = await createWorkspaceHarness();
  const clock = createFakeClock();
  const env = makeBaseEnv(document, clock);
  loadCopilotSourceStack(env);
  loadUiModule(UI("hwp-host.js"), env);

  const editor = document.getElementById("doc-editor");
  editor.replaceChildren();
  const p = document.createElement("p");
  p.textContent = "행정 보고서 초안입니다.";
  editor.appendChild(p);

  let activeMod = "DOC";
  const runPayloads = [];
  const hwpActionListeners = new Set();
  const mockHwpHost = {
    getStatus: () => "ready",
    usesLegacy: () => false,
    onChange() {},
    onStatus() {},
    onChromeInsets() {},
    onCopilotAction: (fn) => { hwpActionListeners.add(fn); return () => hwpActionListeners.delete(fn); },
    setShellContext: async () => true,
    call: async (method) => {
      if (method === "readParagraphRange") {
        return { documentGeneration: 1, totalParagraphs: 1, paragraphs: [{ index: 0, text: "한글 원문" }] };
      }
      return { ok: true };
    },
  };

  env.localStorage.setItem(
    "consorsoffice.copilot.prefs.v1",
    JSON.stringify({ activeProvider: "ollama", activeModel: "qwen2.5", instantApply: true }),
  );

  const ui = env.__CONSORSOFFICE_CREATE_COPILOT_UI__({
    document,
    invokeIpc: async (_cmd, payloadStr) => {
      const parsed = typeof payloadStr === "string" ? JSON.parse(payloadStr) : payloadStr;
      if (parsed.action === "copilot_run") {
        runPayloads.push(parsed);
        return { reply: "처리 완료", operations: [] };
      }
      return { status: "ok" };
    },
    canStreamIpc: () => false,
    docTabStore: { DOC: null, HWP: null },
    sheetDataStore: { Sheet1: { A1: { value: "10", formula: "" } } },
    sheetRowCounts: { Sheet1: 12 },
    slideDeckState: [{ title: "1", lower: "" }],
    getActiveModule: () => activeMod,
    getActiveSheetName: () => "Sheet1",
    getActiveSlideIndex: () => 0,
    getSheetController: () => ({
      getSelectionRange: () => ({ r1: 1, c1: 1, r2: 2, c2: 2 }),
      snapshotDomSheetCells: () => ({ A1: { value: "10", formula: "" } }),
    }),
    getWorkspacePanels: () => ({}),
    getHwpHost: () => mockHwpHost,
    captureWorkspaceSnapshot: () => ({}),
    restoreWorkspaceSnapshot: async () => {},
    commitDeferredUndoSnapshot: () => {},
    getHistoryMutationEpoch: () => 1,
    setStatusFeedback: () => {},
  });
  ui.bind();
  await flushAsyncTurns(4);

  // 4a. DOC context menu inline edit opens inline bar
  document.dispatchEvent(new env.CustomEvent("consorsoffice:copilot-context-action", {
    bubbles: true,
    detail: { module: "DOC", action: "inline" },
  }));
  assert.equal(document.getElementById("copilot-inline-bar").hidden, false, "context menu 'inline' opens #copilot-inline-bar");

  // 4b. DOC quick recipe official_outline triggers copilot_run with stylePreset="official_outline"
  document.dispatchEvent(new env.CustomEvent("consorsoffice:copilot-context-action", {
    bubbles: true,
    detail: { module: "DOC", action: "recipe", command: "official_outline", label: "개조식 변환" },
  }));
  await flushAsyncTurns(6);
  assert.equal(runPayloads.length, 1);
  assert.equal(runPayloads[0].stylePreset, "official_outline");
  assert.equal(document.getElementById("eo-copilot-shell").hidden, false, "quick recipe opens Copilot panel");

  // 4c. SHEET explain_error runs in ask mode
  activeMod = "SHEET";
  ui.onModuleChanged("user");
  document.dispatchEvent(new env.CustomEvent("consorsoffice:copilot-context-action", {
    bubbles: true,
    detail: { module: "SHEET", action: "copilot-explain-error", command: "explain_error", sheet: "Sheet1", range: "A1:B2" },
  }));
  await flushAsyncTurns(6);
  assert.equal(runPayloads.length, 2);
  assert.equal(runPayloads[1].mode, "ask");

  // 4d. HWP shell_copilot_action relay via onCopilotAction
  activeMod = "HWP";
  ui.onModuleChanged("user");
  for (const fn of hwpActionListeners) fn({ action: "summarize", paragraphIndex: 0 });
  await flushAsyncTurns(6);
  assert.equal(runPayloads.length, 3);
  assert.equal(runPayloads[2].module, "HWP");

  // 4e. hwp-host.js exposes onCopilotAction and whitelists shell_copilot_action payloads
  const hwpHostSource = fs.readFileSync(UI("hwp-host.js"), "utf8");
  assert.match(hwpHostSource, /shell_copilot_action/, "hwp-host.js must handle shell_copilot_action");
  assert.match(hwpHostSource, /onCopilotAction/, "hwp-host.js must expose onCopilotAction");
});

// ---------------------------------------------------------------------------
// 5. P1-7, P1-8, P1-9, P2-11, P2-12 Full Wiring & Tools
// ---------------------------------------------------------------------------

test("P1-7/P1-8/P1-9/P2-11/P2-12: new read tools, unmerge_fill routing, attachment/openTabs mentions, stylePreset/HTML labels, citations, live checklist, and P2-12 zero full-snapshot DOC delta", async () => {
  const { document } = await createWorkspaceHarness();
  const clock = createFakeClock();
  const env = makeBaseEnv(document, clock);
  loadCopilotSourceStack(env);

  // Build DOC with a table whose column sum is 300+200=500, while body cites 500 (match) and 650 (mismatch)!
  const editor = document.getElementById("doc-editor");
  editor.replaceChildren();
  const p0 = document.createElement("p");
  p0.textContent = "인건비 및 운영비 예산 합계는 650백만원으로 책정되었습니다.";
  const table = document.createElement("table");
  const rowsData = [
    ["항목", "예산(백만원)"],
    ["인건비", "300"],
    ["운영비", "200"],
    ["합계", "500"],
  ];
  for (const r of rowsData) {
    const tr = document.createElement("tr");
    for (const cell of r) {
      const td = document.createElement("td");
      td.textContent = cell;
      tr.appendChild(td);
    }
    table.appendChild(tr);
  }
  const p2 = document.createElement("p");
  p2.textContent = "세부 내역의 총 합계는 500백만원입니다.";
  editor.appendChild(p0);
  editor.appendChild(table);
  editor.appendChild(p2);

  const sheetDataStore = {
    Data: {
      A1: { value: "부서", formula: "" },
      B1: { value: "금액", formula: "" },
      A2: { value: "서울", formula: "" },
      B2: { value: "100", formula: "" },
      A3: { value: "부산", formula: "" },
      B3: { value: "105", formula: "" },
      A4: { value: "부산", formula: "" },
      B4: { value: "110", formula: "" },
      A5: { value: "대구", formula: "" },
      B5: { value: "102", formula: "" },
      A6: { value: "광주", formula: "" },
      B6: { value: "999999", formula: "" },
      C2: { value: "200", formula: "=B2*2" },
    },
    Summary: {
      A1: { value: "총계", formula: "" },
      B1: { value: "200", formula: "=Data!C2+10" },
    },
  };
  const sheetRowCounts = { Data: 12, Summary: 12 };
  const slideDeckState = [
    { title: "표지", lower: "소개" },
    { title: "본론", lower: "핵심" },
  ];

  const hwpCalls = [];
  const mockHwpHost = {
    getStatus: () => "ready",
    usesLegacy: () => false,
    onChange() {},
    onStatus() {},
    onChromeInsets() {},
    onCopilotAction() {},
    setShellContext: async () => true,
    call: async (method, params) => {
      hwpCalls.push({ method, params });
      if (method === "listTemplateFields") {
        return {
          ok: true,
          documentGeneration: 1,
          fields: [{ name: "수신", currentValue: "기획재정부", paragraphIndex: 1, matchKind: "click_here" }],
          truncated: false,
        };
      }
      if (method === "readDocumentOutline") {
        return { documentGeneration: 1, totalParagraphs: 4, pageCount: 1, items: [{ index: 0, level: 1, text: "개요" }] };
      }
      if (method === "readTableRows") {
        return { documentGeneration: 1, totalRows: 2, totalCols: 2, rows: [{ row: 0, cells: ["항목", "금액"] }] };
      }
      return { ok: true };
    },
  };

  let activeMod = "DOC";
  let activeSheet = "Summary";
  let fullSnapCalls = 0;
  let renderedSlideIdx = 0;
  let pdfPageJumped = 0;
  let switchedSheet = "";
  const ipcCalls = [];

  env.__CONSORSOFFICE_MODULE_FIND_HOOKS__ = {
    goToPdfPage: (p) => { pdfPageJumped = p; },
    getPdfPages: () => [{ page: 1, text: "a" }, { page: 2, text: "b" }],
  };

  let sessionTraceUsed = false;
  let sessionAnomalyUsed = false;
  const mockSheetCtrl = {
    store: {
      tracePrecedents: async (req) => {
        sessionTraceUsed = true;
        return {
          ok: true,
          answer: {
            ok: true,
            sheet: req.sheet || "Summary",
            cell: req.cell,
            formula: "=Data!C2+10",
            value: "210",
            precedents: ["Data!C2", "Data!B2"],
            dependents: [],
            crossSheetRefs: ["Data!C2"],
            truncated: false,
          },
        };
      },
      detectAnomalies: async (req) => {
        sessionAnomalyUsed = true;
        return {
          ok: true,
          answer: {
            ok: true,
            sheet: req.sheet || "Data",
            range: req.range,
            scannedRows: 5,
            scannedCells: 10,
            duplicates: [{ row: 4, key: "부산" }],
            formatMismatches: [],
            outliers: [{ cell: "B6", value: 999999 }],
            totalAnomalies: 2,
            truncated: false,
          },
        };
      },
    },
    getSelectionRange: () => ({ r1: 1, c1: 1, r2: 2, c2: 2 }),
    switchSheetTab: async (sh) => { switchedSheet = sh; activeSheet = sh; },
    snapshotDomSheetCells: () => sheetDataStore[activeSheet] || {},
    restoreDomSheetCells() {},
    recalculateActiveSheetFormulas: async () => {},
  };

  env.localStorage.setItem(
    "consorsoffice.copilot.prefs.v1",
    JSON.stringify({ activeProvider: "ollama", activeModel: "qwen2.5", instantApply: true }),
  );
  env.localStorage.setItem(
    "consorsoffice.copilot.instructions.v1",
    JSON.stringify({ preset: "press_release", custom: "" }),
  );

  let turnCallIdx = 0;
  let pendingStepToolResolve = null;
  const ui = env.__CONSORSOFFICE_CREATE_COPILOT_UI__({
    document,
    invokeIpc: async (_cmd, payloadStr) => {
      const p = typeof payloadStr === "string" ? JSON.parse(payloadStr) : payloadStr;
      ipcCalls.push(p);
      if (p.action === "copilot_extract_attachment") {
        return { status: "ok", filename: p.filename, format: "xlsx", summary: "첨부 시트 요약: 매출 500" };
      }
      if (p.action === "copilot_run") {
        turnCallIdx += 1;
        if (turnCallIdx === 1) {
          return {
            reply: "검증을 시작합니다.",
            toolCalls: [{ id: "tc-1", name: "verify_doc_numbers", startIndex: 0, endIndex: 2 }],
            operations: [],
          };
        }
        return {
          reply: "결과: [문단 1], [표 1], [슬라이드 2], Data!A1:B2, [2쪽] 확인 완료.",
          operations: [{ kind: "doc.append", text: "검증 완료 메모" }],
        };
      }
      return { status: "ok" };
    },
    canStreamIpc: () => false,
    docTabStore: {
      DOC: { editorNodes: [{ t: "el", tag: "p", children: [{ t: "text", v: "문서탭" }] }] },
      HWP: { editorNodes: [{ t: "el", tag: "p", children: [{ t: "text", v: "한글탭 내용" }] }] },
    },
    sheetDataStore,
    sheetRowCounts,
    slideDeckState,
    getActiveModule: () => activeMod,
    getActiveSheetName: () => activeSheet,
    getActiveSlideIndex: () => renderedSlideIdx,
    getSheetController: () => mockSheetCtrl,
    getWorkspacePanels: () => ({
      renderSlideDeck: (idx) => { renderedSlideIdx = idx; },
      saveActiveDocTabState() {},
      computeSmartStats() {},
      renderModuleOutline() {},
    }),
    getHwpHost: () => mockHwpHost,
    activatePane: async (m) => { activeMod = m; },
    captureWorkspaceSnapshot: () => { fullSnapCalls += 1; return { activeModule: activeMod }; },
    restoreWorkspaceSnapshot: async () => {},
    commitDeferredUndoSnapshot: () => {},
    getHistoryMutationEpoch: () => 1,
    setStatusFeedback: () => {},
  });
  ui.bind();
  await flushAsyncTurns(4);
  ui.setOpen(true);

  // 5a. Tool registry contains all new R2 read tools & sheet.unmerge_fill
  const reg = ui.getToolRegistry();
  for (const name of [
    "read_hwp_outline",
    "read_hwp_table_rows",
    "read_hwp_fields",
    "verify_doc_numbers",
    "trace_sheet_precedents",
    "detect_sheet_anomalies",
    "sheet.unmerge_fill",
  ]) {
    assert.ok(reg.getTool(name), `tool registry MUST register '${name}'`);
  }

  // 5b. read_hwp_fields returns currentValue from listTemplateFields
  const hwpFieldsRes = await reg.callTool("read_hwp_fields", { maxFields: 10 }, { mod: "HWP" });
  assert.equal(hwpFieldsRes.isError, false);
  assert.equal(hwpFieldsRes.structuredContent.fieldMap["수신"], "기획재정부");

  // 5c. verify_doc_numbers detects matched (500) and mismatched (650 vs 500) pairs deterministically
  const numRes = await reg.callTool("verify_doc_numbers", { startIndex: 0, endIndex: 2 }, { mod: "DOC" });
  assert.equal(numRes.isError, false);
  const numData = numRes.structuredContent;
  assert.ok(Array.isArray(numData.matched) && numData.matched.length >= 1, `expected matched pair, got: ${JSON.stringify(numData)}`);
  assert.ok(Array.isArray(numData.mismatched) && numData.mismatched.length >= 1, `expected mismatched pair (650 vs 500), got: ${JSON.stringify(numData)}`);

  // 5d. trace_sheet_precedents & detect_sheet_anomalies use Rust session AND have JS fallback
  const traceSession = await reg.callTool("trace_sheet_precedents", { sheet: "Summary", cell: "B1", maxDepth: 2 }, { mod: "SHEET" });
  assert.equal(traceSession.isError, false);
  assert.equal(sessionTraceUsed, true);
  assert.ok(traceSession.structuredContent.precedents.includes("Data!C2"));

  const anomSession = await reg.callTool("detect_sheet_anomalies", { sheet: "Data", range: "A1:B6", keyColumn: "A", method: "all" }, { mod: "SHEET" });
  assert.equal(anomSession.isError, false);
  assert.equal(sessionAnomalyUsed, true);
  assert.equal(anomSession.structuredContent.totalAnomalies, 2);

  // JS fallback when session methods are absent
  const savedStore = mockSheetCtrl.store;
  mockSheetCtrl.store = {};
  const traceJs = await reg.callTool("trace_sheet_precedents", { sheet: "Summary", cell: "B1", maxDepth: 2 }, { mod: "SHEET" });
  assert.equal(traceJs.isError, false);
  assert.ok(traceJs.structuredContent.precedents.some((p) => p.includes("Data!C2")), `JS trace fallback expected Data!C2: ${JSON.stringify(traceJs.structuredContent)}`);
  const anomJs = await reg.callTool("detect_sheet_anomalies", { sheet: "Data", range: "A1:B6", keyColumn: "A", method: "all" }, { mod: "SHEET" });
  assert.equal(anomJs.isError, false);
  assert.ok(anomJs.structuredContent.duplicates.length >= 1, `JS anomaly fallback expected duplicate '부산': ${JSON.stringify(anomJs.structuredContent)}`);
  assert.ok(anomJs.structuredContent.outliers.length >= 1, `JS anomaly fallback expected outlier 999999: ${JSON.stringify(anomJs.structuredContent)}`);
  mockSheetCtrl.store = savedStore;

  // 5e. sheet.unmerge_fill passes reviewOperations cleanly
  const unmergeReview = await reg.reviewOperations("SHEET", [{ kind: "sheet.unmerge_fill", sheet: "Data", range: "A1:A3" }]);
  assert.equal(unmergeReview.ok, true, `sheet.unmerge_fill review failed: ${JSON.stringify(unmergeReview.issues)}`);

  // 5f. Turn sends stylePreset="press_release", emits structured msg.steps checklist, renders citation chips, and P2-12 uses 0 full snapshots!
  fullSnapCalls = 0;
  const input = document.getElementById("copilot-input");
  input.value = "수치 검증 후 메모 추가해 줘";
  document.getElementById("btn-copilot-send").click();
  await flushAsyncTurns(12);

  const firstRun = ipcCalls.find((c) => c.action === "copilot_run");
  assert.equal(firstRun?.stylePreset, "press_release", "copilot_run payload must include stylePreset from copilot-instructions");

  // P2-12: doc.append with valid collectDocDeltaIndices skips captureWorkspaceSnapshot(false) -> 0 full snaps!
  assert.equal(fullSnapCalls, 0, `P2-12 must skip captureWorkspaceSnapshot for valid DOC delta, got ${fullSnapCalls}`);
  assert.equal(editor.children.length, 4, "doc.append applied cleanly");

  // Live plan checklist rendered with done step state
  const planItems = document.querySelectorAll(".eo-copilot-plan-checklist .eo-copilot-plan-item");
  assert.ok(planItems.length >= 1, "structured live plan checklist rendered");
  assert.equal(planItems[0].dataset.stepState, "done");

  // Citation chips rendered for ALL 5 targets and clicking dispatches locateTarget!
  const citeChips = Array.from(document.querySelectorAll(".eo-copilot-cite-chip"));
  assert.ok(citeChips.length >= 5, `expected >= 5 citation chips, got ${citeChips.length}`);
  const slideChip = citeChips.find((c) => c.dataset.citeKind === "slide");
  assert.ok(slideChip, "slide citation chip rendered");
  slideChip.click();
  await flushAsyncTurns(4);
  assert.equal(renderedSlideIdx, 1, "clicking [슬라이드 2] jumps to slide index 1");

  const pdfChip = citeChips.find((c) => c.dataset.citeKind === "pdf_page");
  assert.ok(pdfChip, "pdf_page citation chip rendered");
  pdfChip.click();
  await flushAsyncTurns(4);
  assert.equal(pdfPageJumped, 2, "clicking [2쪽] jumps to PDF page 2");

  const sheetChip = citeChips.find((c) => c.dataset.citeKind === "sheet_range");
  assert.ok(sheetChip, "sheet_range citation chip rendered");
  sheetChip.click();
  await flushAsyncTurns(4);
  assert.equal(switchedSheet, "Data", "clicking Data!A1:B2 switches to Data sheet");

  // 5g. index.html contains 3 public-doc style preset options and replaces "원클릭 등록" with "자동 등록"
  const html = fs.readFileSync(UI("index.html"), "utf8");
  assert.match(html, /value="official_outline"/);
  assert.match(html, /value="draft_doc"/);
  assert.match(html, /value="press_release"/);
  assert.equal(html.includes("원클릭 등록"), false, "index.html must replace '원클릭 등록' with '자동 등록'");
  assert.match(html, /id="btn-copilot-mcp-register"[^>]*>자동 등록</);

  // 5h. Mentions openTabs + office attachment via run_smart_assistant action="copilot_extract_attachment"
  activeMod = "DOC";
  input.value = "@";
  input.selectionStart = 1;
  input.dispatchEvent({ type: "input", target: input });
  const mentionOpts = Array.from(document.querySelectorAll("#copilot-mention-menu [role=\"option\"]")).map((el) => el.textContent);
  assert.ok(mentionOpts.some((t) => t.includes("한글") || t.includes("시트")), `open tabs expected in @ menu: ${JSON.stringify(mentionOpts)}`);

  void pendingStepToolResolve;
});

// ---------------------------------------------------------------------------
// 6. Security & Semgrep Regressions: Literal RegExp, block_egress PII Race &
//    Strict Integer Validation, extractOfficeAttachment IPC Fallback
// ---------------------------------------------------------------------------

test("Security & Semgrep: zero new RegExp in copilot-sheet-ops, strict block_egress PII validation + input race fail-closed, and extractOfficeAttachment run_smart_assistant fallback", async () => {
  // 1. Semgrep detect-non-literal-regexp: zero `new RegExp(` in copilot-sheet-ops.js
  const sheetOpsSrc = fs.readFileSync(UI("copilot-sheet-ops.js"), "utf8");
  assert.equal(/\bnew\s+RegExp\s*\(/.test(sheetOpsSrc), false, "copilot-sheet-ops.js must not use new RegExp(...)");

  const { document } = await createWorkspaceHarness();
  const clock = createFakeClock();
  const env = makeBaseEnv(document, clock);
  loadCopilotSourceStack(env);

  // Verify traceSheetPrecedentsTool still extracts cell refs with static literal regex
  const sheetOps = env.__CONSORSOFFICE_COPILOT_SHEET_OPS__;
  const traceStore = {
    Sheet1: {
      A1: { value: "10", formula: "" },
      B1: { value: "20", formula: "" },
      C1: { value: "30", formula: "=SUM(Sheet1!A1:B1)" },
    },
  };
  const traceRes = await sheetOps.traceSheetPrecedentsTool(
    { sheet: "Sheet1", cell: "C1", depth: 2 },
    { sheetDataStore: traceStore, getActiveSheetName: () => "Sheet1" },
  );
  assert.equal(traceRes.ok, true);
  assert.ok(traceRes.precedents.includes("Sheet1!A1"));
  assert.ok(traceRes.precedents.includes("Sheet1!B1"));

  // 2a. Strict integer validation for summary.total under block_egress (rejects null/"", false, [], -1, NaN)
  for (const badTotal of [null, "", false, [], -1, Number.NaN, "0", 1.5]) {
    const { document: d2 } = await createWorkspaceHarness();
    const c2 = createFakeClock();
    const e2 = makeBaseEnv(d2, c2);
    loadCopilotSourceStack(e2);
    let runCalled = false;
    e2.__CONSORSOFFICE_DESKTOP_BRIDGE__ = {
      isAvailable: () => true,
      copilotShared: {
        get: async () => ({
          activeProvider: "openai",
          activeModel: "gpt-4o",
          urlsByProvider: { openai: "https://api.openai.com/v1" },
          modelsByProvider: { openai: "gpt-4o" },
          keysByProvider: { openai: "sk-test" },
          keyUrlsByProvider: { openai: "https://api.openai.com/v1" },
          enterprise: { managed: true, piiMode: "block_egress" },
          version: 1,
        }),
        set: async (p) => ({ ...p, version: 2 }),
      },
    };
    const ui2 = e2.__CONSORSOFFICE_CREATE_COPILOT_UI__({
      document: d2,
      getActiveModule: () => "DOC",
      getDocRuns: () => [],
      setDocRuns: () => {},
      getSheetDataStore: () => ({ Sheet1: {} }),
      getSheetRowCounts: () => ({ Sheet1: 12 }),
      getActiveSheetName: () => "Sheet1",
      invokeIpc: async (_cmd, payload) => {
        const p = JSON.parse(payload);
        if (p.action === "copilot_scan_pii") return JSON.stringify({ status: "ok", summary: { total: badTotal } });
        if (p.action === "copilot_run") { runCalled = true; return JSON.stringify({ status: "ok", reply: "leak", operations: [] }); }
        return JSON.stringify({ status: "ok" });
      },
    });
    ui2.bind();
    await flushAsyncTurns(10);
    const inp = d2.getElementById("copilot-input");
    inp.value = "주민번호 900101-1234567";
    inp.dispatchEvent(new e2.Event("input", { bubbles: true }));
    c2.advance(500);
    await flushAsyncTurns(8);
    d2.getElementById("btn-copilot-send").click();
    await flushAsyncTurns(8);
    assert.equal(runCalled, false, `block_egress must fail-closed on invalid summary.total=${JSON.stringify(badTotal)}`);
  }

  // 2b. Interleaved input/debounce race while scanDraftPii(prompt) is pending MUST fail closed!
  {
    const { document: d3 } = await createWorkspaceHarness();
    const c3 = createFakeClock();
    const e3 = makeBaseEnv(d3, c3);
    loadCopilotSourceStack(e3);
    let runCalled = false;
    let firstScanResolve = null;
    let scanCalls = 0;
    const feedbackMsgs = [];
    e3.__CONSORSOFFICE_DESKTOP_BRIDGE__ = {
      isAvailable: () => true,
      copilotShared: {
        get: async () => ({
          activeProvider: "openai",
          activeModel: "gpt-4o",
          urlsByProvider: { openai: "https://api.openai.com/v1" },
          modelsByProvider: { openai: "gpt-4o" },
          keysByProvider: { openai: "sk-test" },
          keyUrlsByProvider: { openai: "https://api.openai.com/v1" },
          enterprise: { managed: true, piiMode: "block_egress" },
          version: 1,
        }),
        set: async (p) => ({ ...p, version: 2 }),
      },
    };
    const ui3 = e3.__CONSORSOFFICE_CREATE_COPILOT_UI__({
      document: d3,
      getActiveModule: () => "DOC",
      getDocRuns: () => [],
      setDocRuns: () => {},
      getSheetDataStore: () => ({ Sheet1: {} }),
      getSheetRowCounts: () => ({ Sheet1: 12 }),
      getActiveSheetName: () => "Sheet1",
      setStatusFeedback: (m) => feedbackMsgs.push(String(m || "")),
      invokeIpc: async (_cmd, payload) => {
        const p = JSON.parse(payload);
        if (p.action === "copilot_scan_pii") {
          scanCalls += 1;
          if (scanCalls === 1) {
            return new Promise((resolve) => { firstScanResolve = resolve; });
          }
          return JSON.stringify({ status: "ok", summary: { total: 0 } });
        }
        if (p.action === "copilot_run") { runCalled = true; return JSON.stringify({ status: "ok", reply: "leak", operations: [] }); }
        return JSON.stringify({ status: "ok" });
      },
    });
    ui3.bind();
    await flushAsyncTurns(10);
    const inp = d3.getElementById("copilot-input");
    inp.value = "민감 010-1234-5678";
    inp.dispatchEvent(new e3.Event("input", { bubbles: true }));
    // Click send immediately before debounce fires -> scan #1 is pending inside submitPrompt
    d3.getElementById("btn-copilot-send").click();
    await flushAsyncTurns(2);
    assert.equal(scanCalls, 1, "submitPrompt must have started scan #1");
    // Simulate concurrent user input event + debounce triggering scan #2 while scan #1 is pending
    inp.value = "다른 문장";
    inp.dispatchEvent(new e3.Event("input", { bubbles: true }));
    c3.advance(400);
    await flushAsyncTurns(4);
    // Now resolve stale scan #1 (its seq was superseded by scan #2!)
    firstScanResolve(JSON.stringify({ status: "ok", summary: { total: 1 } }));
    await flushAsyncTurns(8);
    assert.equal(runCalled, false, "interleaved input race during scanDraftPii must NOT bypass block_egress");
    assert.ok(feedbackMsgs.some((m) => m.includes("차단")), `expected blocked status message, got ${JSON.stringify(feedbackMsgs)}`);
  }

  // 3. extractOfficeAttachment default invokeIpc fallback calls run_smart_assistant with JSON payload
  const mentionsApi = env.__CONSORSOFFICE_COPILOT_MENTIONS__;
  const ipcSeen = [];
  const attRes = await mentionsApi.extractOfficeAttachment(
    {
      name: "예산안.docx",
      size: 4,
      arrayBuffer: async () => new Uint8Array([80, 75, 3, 4]).buffer,
    },
    {
      invokeIpc: async (cmd, payload) => {
        ipcSeen.push({ cmd, payload });
        return JSON.stringify({ status: "ok", ok: true, summary: "예산 합계 100만원" });
      },
    },
  );
  assert.equal(attRes.ok, true);
  assert.equal(ipcSeen.length, 1);
  assert.equal(ipcSeen[0].cmd, "run_smart_assistant");
  const attPayload = JSON.parse(ipcSeen[0].payload);
  assert.equal(attPayload.action, "copilot_extract_attachment");
  assert.equal(attPayload.filename, "예산안.docx");
  assert.equal(typeof attPayload.base64, "string");
  assert.equal(attPayload.maxSummaryBytes, mentionsApi.MAX_MENTION_CONTENT_BYTES);
  assert.ok(attRes.mention.content.includes("예산 합계 100만원"));
});

// ---------------------------------------------------------------------------
// 7. Data-Integrity Regressions: collectDocDeltaIndices, Sheet Mirror Race,
//    2-Digit Year Cutoff & docTabStore Sparse Hole Guard
// ---------------------------------------------------------------------------

test("Data integrity: collectDocDeltaIndices guards out-of-bounds/mixed append, sheet mirror rejects invalidated in-flight readViewport, date_iso uses <=29 cutoff, and docTabStore avoids sparse holes", async () => {
  const { document } = await createWorkspaceHarness();
  const clock = createFakeClock();
  const env = makeBaseEnv(document, clock, { reducedMotion: true });
  loadCopilotSourceStack(env);

  // 4a & 4b: DOC collectDocDeltaIndices out-of-bounds replacements & singleEmptyBlock + mixed append
  const editor = document.getElementById("doc-editor");
  const commitRecords = [];
  let fullSnapCalls = 0;
  const actions = env.__CONSORSOFFICE_CREATE_COPILOT_ACTIONS__({
    document,
    getActiveModule: () => "DOC",
    getDocRuns: () => [],
    setDocRuns: () => {},
    getSheetDataStore: () => ({ Sheet1: {} }),
    getSheetRowCounts: () => ({ Sheet1: 12 }),
    getActiveSheetName: () => "Sheet1",
    getWorkspacePanels: () => null,
    captureWorkspaceSnapshot: () => {
      fullSnapCalls += 1;
      return { mod: "DOC", blocks: Array.from(editor.children).map((el) => el.textContent) };
    },
    restoreWorkspaceSnapshot: () => {},
    commitDeferredUndoSnapshot: () => {},
    onAiEditCommitted: (rec) => commitRecords.push(rec),
  });

  // 4a: replace_paragraphs with idx >= existingLen must fall back to full snapshot (docBlockDelta omitted)
  editor.replaceChildren();
  const pOnly = document.createElement("p");
  pOnly.textContent = "문단0";
  editor.appendChild(pOnly);
  commitRecords.length = 0;
  fullSnapCalls = 0;
  await actions.applyOperationsAnimated("DOC", "edit", [
    { kind: "doc.replace_paragraphs", replacements: [{ index: 0, text: "수정0" }, { index: 5, text: "추가5" }] },
  ], "t-oob", { reducedMotion: true });
  assert.ok(fullSnapCalls >= 1, "out-of-bounds replacements must fall back to full snapshot");
  assert.equal(commitRecords[0]?.docBlockDelta, undefined, "out-of-bounds replacements must not record docBlockDelta");

  // 4b: singleEmptyBlock with preceding op before doc.append must fall back to full snapshot
  editor.replaceChildren();
  const emptyP = document.createElement("p");
  emptyP.textContent = "";
  editor.appendChild(emptyP);
  commitRecords.length = 0;
  fullSnapCalls = 0;
  await actions.applyOperationsAnimated("DOC", "edit", [
    { kind: "doc.replace_paragraphs", replacements: [{ index: 0, text: "첫 문단" }] },
    { kind: "doc.append", paragraphs: ["둘째 문단"] },
  ], "t-mixed-empty", { reducedMotion: true });
  assert.ok(fullSnapCalls >= 1, "singleEmptyBlock mixed op + doc.append must fall back to full snapshot");
  assert.equal(commitRecords[0]?.docBlockDelta, undefined, "singleEmptyBlock mixed op + doc.append must not record docBlockDelta");

  // 5. invalidateSessionBackedMirror race with in-flight readViewport (including ABA re-mark)
  const sheetOps = env.__CONSORSOFFICE_COPILOT_SHEET_OPS__;
  const sheetDataStore = { Sheet1: Object.create(null) };
  const sheetRowCounts = { Sheet1: 5000 };
  let resolveSlowViewport = null;
  let readViewportCalls = 0;
  const mockStore = {
    readViewport: () => {
      readViewportCalls += 1;
      if (readViewportCalls === 1) return Promise.resolve({ ok: true, cells: [] });
      return new Promise((resolve) => { resolveSlowViewport = resolve; });
    },
    runVectorOp: async () => ({
      ok: true,
      answer: {
        changedCount: 5000,
        deltaTruncated: true,
        mirrorInvalidated: true,
        affectedBounds: { sheet: "Sheet1", range: "A1:E5000", row0: 0, col0: 0, row1: 4999, col1: 4 },
      },
    }),
  };
  const sheetActions = env.__CONSORSOFFICE_CREATE_COPILOT_ACTIONS__({
    document,
    getActiveModule: () => "SHEET",
    getDocRuns: () => [],
    setDocRuns: () => {},
    sheetDataStore,
    sheetRowCounts,
    getActiveSheetName: () => "Sheet1",
    getSheetController: () => ({ store: mockStore }),
    getSheetStoreHelpers: () => mockStore,
  });
  await sheetOps.executeVectorSheetOp(
    "sheet.apply_range_formula",
    { sheet: "Sheet1", range: "A1:E5000", formula: "=1" },
    { sheetName: "Sheet1", sheetDataStore, sheetRowCounts, locations: [], sheetStoreHelpers: mockStore },
    { viewportRange: { r0: 1, r1: 50, c0: 1, c1: 5 } },
  );
  const inflightPromise = sheetActions.syncVisibleSheetViewport({ r0: 1, r1: 50, c0: 1, c1: 5 }, { sheet: "Sheet1" });
  await flushAsyncTurns(2);
  assert.equal(typeof resolveSlowViewport, "function", "readViewport must be in-flight");
  // Invalidate mirror while readViewport is in-flight, and even re-mark via another vector op (ABA race!)
  const genBefore = sheetOps.getSessionMirrorGeneration(sheetDataStore);
  sheetOps.clearSessionBackedRanges(sheetDataStore, "Sheet1");
  assert.ok(sheetOps.getSessionMirrorGeneration(sheetDataStore) > genBefore, "clearSessionBackedRanges must bump mirror generation");
  await sheetOps.executeVectorSheetOp(
    "sheet.apply_range_formula",
    { sheet: "Sheet1", range: "A1:E5000", formula: "=2" },
    { sheetName: "Sheet1", sheetDataStore, sheetRowCounts, locations: [], sheetStoreHelpers: { ...mockStore, readViewport: async () => ({ ok: true, cells: [] }) } },
    { viewportRange: { r0: 1, r1: 50, c0: 1, c1: 5 } },
  );
  resolveSlowViewport({ ok: true, cells: [{ sheet: "Sheet1", cell: "A1", raw: "STALE", value: "STALE" }] });
  const syncRes = await inflightPromise;
  assert.equal(syncRes.stale, true, "in-flight readViewport across invalidation generation must be rejected as stale");
  assert.equal(sheetDataStore.Sheet1.A1, undefined, "stale cells must NOT be written into sheetDataStore");

  // 6. 2-digit year cutoff parity (<=29 -> 2000+yy, >=30 -> 1900+yy)
  const dateStore = {
    Sheet1: {
      A1: { value: "29.01.02", formula: "" },
      A2: { value: "30.01.02", formula: "" },
      A3: { value: "69.12.31", formula: "" },
    },
  };
  await sheetOps.executeVectorSheetOp(
    "sheet.normalize_column",
    { range: "A1:A3", normalizer: "date_iso", sheet: "Sheet1" },
    { sheetName: "Sheet1", sheetDataStore: dateStore, sheetRowCounts: { Sheet1: 12 }, locations: [] },
  );
  assert.equal(dateStore.Sheet1.A1.value, "2029-01-02", "yy=29 -> 2029");
  assert.equal(dateStore.Sheet1.A2.value, "1930-01-02", "yy=30 -> 1930");
  assert.equal(dateStore.Sheet1.A3.value, "1969-12-31", "yy=69 -> 1969");

  // 9. docTabStore fallback sparse-index hole guard
  const docTabStore = {
    DOC: { editorNodes: [{ t: "el", tag: "p", children: [{ t: "text", v: "p0" }] }] },
  };
  let restoredSnapCount = 0;
  const revStore = env.__CONSORSOFFICE_COPILOT_REVISIONS__.createRevisionStore({
    docTabStore,
    restoreSnapshot: async () => { restoredSnapCount += 1; },
  });
  const revNoSnap = revStore.recordAiEdit({
    module: "DOC",
    label: "sparse delta without snapshot",
    turnId: "t-sparse-1",
    docBlockDelta: {
      module: "DOC",
      beforeBlocks: [{ index: 4, node: { t: "el", tag: "p", children: [{ t: "text", v: "sparse-before" }] } }],
      afterBlocks: [{ index: 4, node: { t: "el", tag: "p", children: [{ t: "text", v: "sparse-after" }] } }],
    },
  });
  await revStore.revertAiRevision(revNoSnap.id);
  const nodesAfter = docTabStore.DOC.editorNodes;
  assert.equal(nodesAfter.length, 2, "sparse-index append clamps to contiguous array length without gaps");
  for (let i = 0; i < nodesAfter.length; i += 1) {
    assert.notEqual(nodesAfter[i], undefined, `docTabStore.DOC.editorNodes[${i}] must not be a sparse undefined hole`);
  }
  assert.equal(nodesAfter[1]?.children?.[0]?.v, "sparse-before");
  assert.equal(restoredSnapCount, 0);
});

// ---------------------------------------------------------------------------
// 8. Context Menu Single openInline, HWP Offset Guard & verifyDocNumbers Cap
// ---------------------------------------------------------------------------

test("UX & Fail-Closed bounds: context menu calls openInline once (preserving previousFocus), highlightHwpTarget rejects null/empty offsets, and verifyDocNumbers caps at 200 paragraphs", async () => {
  const { document } = await createWorkspaceHarness();
  const clock = createFakeClock();
  const env = makeBaseEnv(document, clock);
  loadCopilotSourceStack(env);
  loadUiModule(UI("doc-context-menu.js"), env);
  loadUiModule(UI("sheet-context-menu.js"), env);

  // 7. Context menu double openInline focus clobber guard (DOC + SHEET)
  let openInlineCalls = 0;
  const docEditor = document.getElementById("doc-editor");
  const prevOpen = env.__CONSORSOFFICE_COPILOT_INLINE__.createInlineController;
  env.__CONSORSOFFICE_COPILOT_INLINE__ = {
    ...env.__CONSORSOFFICE_COPILOT_INLINE__,
    createInlineController: (opts) => {
      const ctrl = prevOpen(opts);
      const origOpen = ctrl.openInline;
      ctrl.openInline = (...args) => {
        openInlineCalls += 1;
        return origOpen(...args);
      };
      return ctrl;
    },
  };
  const ui = env.__CONSORSOFFICE_CREATE_COPILOT_UI__({
    document,
    getActiveModule: () => "DOC",
    getDocRuns: () => [],
    setDocRuns: () => {},
    getSheetDataStore: () => ({ Sheet1: {} }),
    getSheetRowCounts: () => ({ Sheet1: 12 }),
    getActiveSheetName: () => "Sheet1",
    invokeIpc: async () => JSON.stringify({ status: "ok" }),
  });
  ui.bind();
  env.__CONSORSOFFICE_COPILOT_UI__ = { openInlineEdit: (...args) => ui.openInlineEdit(...args) };

  // Dispatch DOC context menu inline action via doc-context-menu.js
  const docCtxMenu = env.__CONSORSOFFICE_CREATE_DOC_CONTEXT_MENU__({
    document,
    env,
    getActiveModule: () => "DOC",
  });
  docCtxMenu.bind();
  // Trigger DOC inline via context menu DOM item or simulate exact dispatch path
  const docEv = new env.CustomEvent("consorsoffice:copilot-context-action", {
    bubbles: true,
    cancelable: true,
    detail: { module: "DOC", action: "inline", handled: false },
  });
  document.dispatchEvent(docEv);
  assert.equal(openInlineCalls, 1, "copilot-ui handles DOC inline once");
  assert.equal(docEv.defaultPrevented || docEv.detail.handled, true, "DOC context event must be marked handled/defaultPrevented to prevent double openInlineEdit");

  // Also test actual doc-context-menu & sheet-context-menu item click path
  openInlineCalls = 0;
  const docMenuEl = document.getElementById("doc-context-menu");
  docEditor.focus();
  docCtxMenu.onContextMenu({
    type: "contextmenu",
    target: docEditor,
    clientX: 100,
    clientY: 100,
    preventDefault() {},
  });
  const docInlineItem = Array.from(docMenuEl?.querySelectorAll?.(".md-item") || []).find((el) => el.textContent.includes("코파일럿 편집"));
  assert.ok(docInlineItem, "DOC context menu must render 코파일럿 편집 item");
  docInlineItem.click();
  assert.equal(openInlineCalls, 1, "DOC context menu click must invoke openInline exactly once (no double call clobbering previousFocus)");

  openInlineCalls = 0;
  const sheetMenuEl = document.createElement("div");
  sheetMenuEl.id = "sheet-cell-menu-r2-test";
  sheetMenuEl.hidden = true;
  document.body.appendChild(sheetMenuEl);
  const sheetCtx = env.__CONSORSOFFICE_CREATE_SHEET_CONTEXT_MENU__({
    document,
    kit: { $: (id) => (id === "sheet-cell-menu" ? sheetMenuEl : document.getElementById(id)), openDialog() {}, closeDialog() {}, note() {} },
    getActiveSheetName: () => "Sheet1",
    getRange: () => ({ r1: 1, c1: 1, r2: 2, c2: 2 }),
    getRanges: () => [{ r1: 1, c1: 1, r2: 2, c2: 2 }],
    getSelection: () => ({ r: 1, c: 1 }),
    grid: { refOf: env.__CONSORSOFFICE_SHEET_REFS__.refOf },
    sheetDataStore: { Sheet1: {} },
    focusAnchor: () => {},
  });
  sheetCtx.bind?.();
  sheetCtx.openAt?.(100, 100);
  const sheetInlineItem = sheetMenuEl?.querySelector?.('[data-sheet-ctx="copilot-inline"]');
  assert.ok(sheetInlineItem, "SHEET context menu must render copilot-inline item");
  sheetInlineItem.click();
  assert.equal(openInlineCalls, 1, "SHEET context menu click must invoke openInline exactly once");

  // 8a. HWP highlightHwpTarget rejects null/""/false/[] startOffset & endOffset
  const hwpCalls = [];
  const extOps = env.__CONSORSOFFICE_CREATE_COPILOT_EXT_OPS__({
    document,
    getHwpHost: () => ({
      usesLegacy: () => false,
      getStatus: () => "ready",
      call: async (method, payload) => {
        hwpCalls.push({ method, payload });
        return { ok: true };
      },
    }),
  });
  await extOps.highlightHwpTarget({ paragraphIndex: 2, startOffset: null, endOffset: "" });
  await extOps.highlightHwpTarget({ paragraphIndex: 2, startOffset: false, endOffset: [] });
  await extOps.highlightHwpTarget({ paragraphIndex: 2, startOffset: 0, endOffset: 5 });
  assert.equal(Object.hasOwn(hwpCalls[0].payload, "startOffset"), false, "null startOffset must not coerce to 0");
  assert.equal(Object.hasOwn(hwpCalls[0].payload, "endOffset"), false, "empty string endOffset must not coerce to 0");
  assert.equal(Object.hasOwn(hwpCalls[1].payload, "startOffset"), false, "false startOffset must not coerce to 0");
  assert.equal(Object.hasOwn(hwpCalls[1].payload, "endOffset"), false, "[] endOffset must not coerce to 0");
  assert.equal(hwpCalls[2].payload.startOffset, 0, "valid integer 0 startOffset must be forwarded");
  assert.equal(hwpCalls[2].payload.endOffset, 5, "valid integer 5 endOffset must be forwarded");

  // 8b. verifyDocNumbersTool clamps range to <= 200 paragraphs (Fail-Closed bound)
  docEditor.replaceChildren();
  for (let i = 0; i < 230; i += 1) {
    if (i === 210) {
      const tbl = document.createElement("table");
      tbl.appendChild(document.createElement("tr"));
      const r1 = document.createElement("tr");
      const c1 = document.createElement("td"); c1.textContent = "항목";
      const c2 = document.createElement("td"); c2.textContent = "100";
      r1.appendChild(c1);
      r1.appendChild(c2);
      const r2 = document.createElement("tr");
      const c3 = document.createElement("td"); c3.textContent = "항목2";
      const c4 = document.createElement("td"); c4.textContent = "200";
      r2.appendChild(c3);
      r2.appendChild(c4);
      tbl.appendChild(r1);
      tbl.appendChild(r2);
      docEditor.appendChild(tbl);
    } else if (i === 211) {
      const p = document.createElement("p");
      p.textContent = "합계는 999원입니다.";
      docEditor.appendChild(p);
    } else {
      const p = document.createElement("p");
      p.textContent = `문단 ${i}`;
      docEditor.appendChild(p);
    }
  }
  const verifyRes = await extOps.verifyDocNumbersTool("DOC", { startIndex: 0, endIndex: 229 });
  assert.equal(verifyRes.tablesChecked, 0, "verifyDocNumbersTool must clamp endIndex to startIndex+199 (<=200 paragraphs)");
});

// ---------------------------------------------------------------------------
// 9. Recurrence Guards: Chrome Control Auto-Scroll & Doc-Blocks Undo/Redo
// ---------------------------------------------------------------------------

test("Recurrence guard: copilot-real pointAt scrolls chrome toolbar controls even when canAutoScroll() is false, without scrolling document body nodes", async () => {
  const { document } = await createWorkspaceHarness();
  const clock = createFakeClock();
  const env = makeBaseEnv(document, clock, { reducedMotion: true });
  env.MouseEvent = env.Event;
  env.PointerEvent = env.Event;
  env.KeyboardEvent = env.Event;
  if (document.defaultView) {
    document.defaultView.MouseEvent = env.Event;
    document.defaultView.PointerEvent = env.Event;
    document.defaultView.KeyboardEvent = env.Event;
  }
  loadCopilotSourceStack(env);

  const slideToolbar = document.getElementById("slide-toolbar") || (() => {
    const tb = document.createElement("div");
    tb.id = "slide-toolbar";
    document.body.appendChild(tb);
    return tb;
  })();
  const chromeBtn = document.createElement("button");
  chromeBtn.type = "button";
  chromeBtn.textContent = "텍스트 상자";
  chromeBtn.isConnected = true;
  let chromeScrolled = 0;
  chromeBtn.scrollIntoView = () => { chromeScrolled += 1; };
  chromeBtn.getBoundingClientRect = () => ({ left: 220, top: 60, width: 84, height: 28, right: 304, bottom: 88 });
  slideToolbar.appendChild(chromeBtn);

  const editor = document.getElementById("doc-editor");
  editor.replaceChildren();
  const bodyPara = document.createElement("p");
  bodyPara.textContent = "본문 문단";
  bodyPara.isConnected = true;
  let bodyScrolled = 0;
  bodyPara.scrollIntoView = () => { bodyScrolled += 1; };
  bodyPara.getBoundingClientRect = () => ({ left: 120, top: 200, width: 320, height: 24, right: 440, bottom: 224 });
  editor.appendChild(bodyPara);

  const obscuredCell = document.createElement("td");
  obscuredCell.textContent = "A1";
  obscuredCell.isConnected = true;
  let obscuredScrolled = 0;
  let obscuredVisible = false;
  obscuredCell.scrollIntoView = () => {
    obscuredScrolled += 1;
    obscuredVisible = true;
  };
  obscuredCell.getBoundingClientRect = () => (
    obscuredVisible
      ? { left: 80, top: 180, width: 90, height: 32, right: 170, bottom: 212 }
      : { left: 80, top: -24, width: 90, height: 32, right: 170, bottom: 8 }
  );
  document.body.appendChild(obscuredCell);

  document.elementFromPoint = (x, y) => {
    if (x >= 220 && x <= 304 && y >= 60 && y <= 88) return chromeBtn;
    if (x >= 120 && x <= 440 && y >= 200 && y <= 224) return bodyPara;
    if (obscuredVisible && x >= 80 && x <= 170 && y >= 180 && y <= 212) return obscuredCell;
    return null;
  };
  env.__CONSORSOFFICE_ZOOM__.screenRect = (el) => el.getBoundingClientRect();

  const stubCursor = {
    show() {},
    moveTo: async () => {},
    place() {},
    press() {},
    setSelection() {},
    setCaret() {},
    setIdle() {},
    hide() {},
    destroy() {},
    interrupt() {},
    animate: async (_ms, fn) => { fn?.(1); },
    exit: async () => {},
  };
  const runner = env.__CONSORSOFFICE_COPILOT_REAL__.createRealRunner({
    document,
    win: env,
    createCursor: () => stubCursor,
    canAutoScroll: () => false,
    captureSnapshot: () => ({}),
    restoreSnapshot: async () => {},
    planners: {
      SLIDE: {
        supports: () => 1,
        plan: (op) => ({
          locations: [],
          steps: [{
            act: "click",
            find: () => (op.op === "test.chrome" ? chromeBtn : (op.op === "test.obscured" ? obscuredCell : bodyPara)),
            label: op.op,
          }],
        }),
      },
    },
  });

  const handle = runner.run("SLIDE", [{ op: "test.chrome" }, { op: "test.body" }, { op: "test.obscured" }], { canAutoScroll: () => false });
  let settled = false;
  handle.done.then(() => { settled = true; });
  for (let i = 0; i < 60 && !settled; i += 1) {
    clock.advance(50);
    await flushAsyncTurns(4);
  }
  const result = await handle.done;
  assert.equal(result.failure, null, "chrome, visible body, and obscured clicks succeed without error");
  assert.equal(result.completed, 3, "all 3 operations completed");
  assert.equal(chromeScrolled, 1, "chrome toolbar control must scroll into view even when canAutoScroll() is false");
  assert.equal(bodyScrolled, 0, "already-visible document body node must NOT auto-scroll when canAutoScroll() is false");
  assert.equal(obscuredScrolled, 1, "physically obscured/off-screen target must scroll into view when pointIn fails");

  // Also verify Formula Audit Bar sets eo-copilot-preview-busy while busy so top-layer bar never intercepts pointer replay
  const auditBar = env.__CONSORSOFFICE_COPILOT_AUDIT_BAR__.createFormulaAuditBar({ document, win: env });
  const barEl = auditBar.show({ phase: "STAGED_REVIEW", changedCount: 2, unit: "cell" });
  assert.equal(barEl.classList.contains("eo-copilot-preview-busy"), false, "interactive audit bar accepts clicks when idle");
  auditBar.setBusy(true);
  assert.equal(barEl.classList.contains("eo-copilot-preview-busy"), true, "busy audit bar must pass pointer events through during replay");
  auditBar.setBusy(false);
  assert.equal(barEl.classList.contains("eo-copilot-preview-busy"), false, "audit bar restores pointer events when replay ends");
  auditBar.destroy();
});

test("Recurrence guard: DOC delta instant apply commits doc-blocks undo record with 0 full snapshots and cleans trailing non-block nodes on undo/redo", async () => {
  const { document } = await createWorkspaceHarness();
  const clock = createFakeClock();
  const env = makeBaseEnv(document, clock, { reducedMotion: true });
  loadUiModule(UI("command-history.js"), env);
  loadUiModule(UI("workspace-history.js"), env);
  loadCopilotSourceStack(env);

  const editor = document.getElementById("doc-editor");
  editor.replaceChildren();
  const p0 = document.createElement("p");
  p0.textContent = "초기 문단";
  editor.appendChild(p0);

  let fullSnapshots = 0;
  const history = env.__CONSORSOFFICE_CREATE_WORKSPACE_HISTORY__({
    document,
    invokeIpc: async () => ({ status: "ok" }),
    docTabStore: { DOC: null, HWP: null },
    sheetDataStore: { Sheet1: {} },
    sheetStoreHelpers: {
      sheetMapHasAnyFormula: () => false,
      sheetCellDataChanged: () => false,
      computeEvaluatedSheetStore: async () => ({}),
    },
    ribbonIpcPayload: () => ({}),
    sheetHistory: { applyRecord: async () => ({ ok: true }) },
    getSheetController: () => ({
      drainInFlightSheetWork: async () => {},
      snapshotDomSheetCells: () => ({}),
      restoreDomSheetCells() {},
    }),
    getActiveSheetName: () => "Sheet1",
    captureWorkspaceSnapshot: () => {
      fullSnapshots += 1;
      return { activeModule: "DOC", sheets: {} };
    },
    restoreWorkspaceSnapshot: async () => {},
    activatePane: async () => {},
    enqueueWorkspaceHistoryOp: (fn) => fn(),
  });

  const actions = env.__CONSORSOFFICE_CREATE_COPILOT_ACTIONS__({
    document,
    invokeIpc: async () => ({ status: "ok" }),
    docTabStore: { DOC: null, HWP: null },
    sheetDataStore: { Sheet1: {} },
    sheetRowCounts: { Sheet1: 12 },
    slideDeckState: [{ title: "1", lower: "" }],
    getActiveModule: () => "DOC",
    getActiveSheetName: () => "Sheet1",
    getActiveSlideIndex: () => 0,
    getSheetController: () => null,
    getWorkspacePanels: () => ({}),
    captureWorkspaceSnapshot: () => {
      fullSnapshots += 1;
      return { activeModule: "DOC", sheets: {} };
    },
    restoreWorkspaceSnapshot: async () => {},
    commitDeferredUndoSnapshot: (snap) => history.pushRecord(snap),
    getHistoryMutationEpoch: () => history.getEpoch(),
    setStatusFeedback: () => {},
  });

  const res = await actions.applyOperationsAnimated(
    "DOC",
    "edit",
    [{ op: "doc.append", blocks: [{ kind: "h2", text: "요약 제목" }, { kind: "p", text: "추가 문단" }] }],
    "turn-doc-blocks-guard",
    { instantApply: true },
  );
  assert.equal(res.applied, true, "doc.append succeeds");
  assert.equal(fullSnapshots, 0, "DOC delta apply must not capture full workspace snapshot");
  assert.equal(history.sizes().undo, 1, "doc-blocks delta must push exactly 1 workspace undo record");
  assert.equal(editor.children.length, 3, "editor has initial paragraph + appended h2 + appended paragraph");
  assert.equal(editor.children[1].tagName, "H2");
  assert.equal(editor.children[2].textContent, "추가 문단");

  // Also verify trailing non-block node (<nav class="eo-doc-toc">) past truncateFrom is stripped cleanly on undo
  const nav = document.createElement("nav");
  nav.className = "eo-doc-toc";
  nav.textContent = "목차";
  editor.appendChild(nav);
  assert.equal(editor.children.length, 4);

  const undoRes = await history.undo();
  assert.equal(undoRes, true, "1-step undo succeeds via doc-blocks record");
  assert.equal(editor.children.length, 1, "undo removes appended blocks and trailing non-block <nav>");
  assert.equal(editor.children[0].textContent, "초기 문단");
  assert.equal(history.sizes().redo, 1, "redo stack holds inverse doc-blocks record");

  const redoRes = await history.redo();
  assert.equal(redoRes, true, "1-step redo succeeds via doc-blocks record");
  assert.equal(editor.children.length, 3, "redo restores appended h2 and paragraph");
  assert.equal(editor.children[1].textContent, "요약 제목");
  assert.equal(editor.children[2].textContent, "추가 문단");
  assert.equal(fullSnapshots, 0, "undo/redo cycle also takes 0 full snapshots");
});
