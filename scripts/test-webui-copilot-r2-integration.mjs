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
        this.detail = init.detail;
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
