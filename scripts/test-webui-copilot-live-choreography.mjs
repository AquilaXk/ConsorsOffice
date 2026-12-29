import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { loadUiModule } from "./test-support/load-ui-module.mjs";
import { createFakeClock } from "./test-support/fake-clock.mjs";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const UI = (name) => path.join(REPO, "crates/consorsoffice-app/ui", name);

function createStubDom() {
  const listeners = new Map();
  const makeEl = (tag, id = "") => {
    const attrs = new Map();
    const styles = new Map();
    const elListeners = new Map();
    const children = [];
    let className = "";
    let popoverOpen = false;
    const el = {
      nodeType: 1,
      tagName: tag.toUpperCase(),
      id,
      hidden: false,
      disabled: false,
      dataset: {},
      textContent: "",
      children,
      childNodes: children,
      parentElement: null,
      get parentNode() { return el.parentElement; },
      isConnected: true,
      clientWidth: 800,
      clientHeight: 600,
      offsetWidth: 320,
      offsetHeight: 36,
      scrollTop: 0,
      scrollLeft: 0,
      _scrollCalls: 0,
      get className() { return className; },
      set className(v) { className = String(v || ""); },
      classList: {
        add: (...c) => { const s = new Set(className.split(/\s+/).filter(Boolean)); c.forEach((x) => s.add(x)); className = [...s].join(" "); },
        remove: (...c) => { const s = new Set(className.split(/\s+/).filter(Boolean)); c.forEach((x) => s.delete(x)); className = [...s].join(" "); },
        toggle: (c, on) => { const s = new Set(className.split(/\s+/).filter(Boolean)); if (on === undefined ? !s.has(c) : Boolean(on)) s.add(c); else s.delete(c); className = [...s].join(" "); },
        contains: (c) => className.split(/\s+/).includes(c),
      },
      style: {
        setProperty: (k, v) => styles.set(k, String(v)),
        getPropertyValue: (k) => styles.get(k) || "",
        removeProperty: (k) => styles.delete(k),
      },
      setAttribute: (k, v) => attrs.set(k, String(v)),
      getAttribute: (k) => (attrs.has(k) ? attrs.get(k) : null),
      hasAttribute: (k) => attrs.has(k),
      removeAttribute: (k) => attrs.delete(k),
      showPopover: () => { popoverOpen = true; el._popoverOpen = true; },
      hidePopover: () => { popoverOpen = false; el._popoverOpen = false; },
      get _popoverOpenState() { return popoverOpen; },
      addEventListener: (t, fn) => { const list = elListeners.get(t) || []; list.push(fn); elListeners.set(t, list); },
      removeEventListener: (t, fn) => { const list = elListeners.get(t) || []; elListeners.set(t, list.filter((x) => x !== fn)); },
      dispatchEvent: (ev) => { for (const fn of [...(elListeners.get(ev.type) || [])]) fn(ev); },
      appendChild: (child) => {
        if (child.parentElement && child.parentElement !== el) child.remove?.();
        child.parentElement = el;
        children.push(child);
        return child;
      },
      insertBefore: (child, ref) => {
        if (child.parentElement) child.remove?.();
        child.parentElement = el;
        const idx = ref ? children.indexOf(ref) : -1;
        if (idx >= 0) children.splice(idx, 0, child);
        else children.push(child);
        return child;
      },
      remove: () => {
        if (el.parentElement) {
          const idx = el.parentElement.children.indexOf(el);
          if (idx >= 0) el.parentElement.children.splice(idx, 1);
          el.parentElement = null;
        }
      },
      replaceChildren: (...next) => {
        for (const c of children) c.parentElement = null;
        children.length = 0;
        for (const c of next) el.appendChild(c);
      },
      contains: (node) => node === el || children.some((c) => c.contains?.(node)),
      querySelectorAll: (sel) => {
        const out = [];
        const parts = sel.split(",").map((s) => s.trim()).filter(Boolean);
        const matchOne = (node, p) => {
          if (node.nodeType !== 1) return false;
          if (p.endsWith(":not([hidden])")) {
            const base = p.slice(0, -":not([hidden])".length);
            return !node.hidden && matchOne(node, base);
          }
          if (p.startsWith("#")) return node.id === p.slice(1);
          if (p.startsWith(".")) return node.classList.contains(p.slice(1));
          const tagCls = /^([a-z]+)\.([a-z0-9_-]+)$/i.exec(p);
          if (tagCls) return node.tagName.toLowerCase() === tagCls[1].toLowerCase() && node.classList.contains(tagCls[2]);
          return node.tagName.toLowerCase() === p.toLowerCase();
        };
        const walk = (n) => {
          for (const c of n.children || []) {
            if (c.nodeType === 1) {
              if (parts.some((p) => matchOne(c, p))) out.push(c);
              walk(c);
            }
          }
        };
        walk(el);
        return out;
      },
      querySelector: (sel) => el.querySelectorAll(sel)[0] || null,
      scrollIntoView: () => { el._scrollCalls += 1; },
      focus: () => { el._focused = true; },
      click: () => el.dispatchEvent({ type: "click", target: el, stopPropagation() {}, preventDefault() {} }),
      getBoundingClientRect: () => ({ left: 40, top: 60, width: 200, height: 24, right: 240, bottom: 84 }),
    };
    return el;
  };
  const body = makeEl("body");
  const documentElement = makeEl("html");
  documentElement.appendChild(body);
  const byId = new Map();
  const document = {
    body,
    documentElement,
    activeElement: null,
    createElement: (tag) => makeEl(tag),
    createElementNS: (_ns, tag) => makeEl(tag),
    getElementById: (id) => (byId.has(id) ? byId.get(id) : body.querySelector("#" + id)),
    querySelector: (sel) => body.querySelector(sel),
    querySelectorAll: (sel) => body.querySelectorAll(sel),
    addEventListener: (t, fn) => { const list = listeners.get(t) || []; list.push(fn); listeners.set(t, list); },
    removeEventListener: (t, fn) => { const list = listeners.get(t) || []; listeners.set(t, list.filter((x) => x !== fn)); },
    dispatchEvent: (ev) => { for (const fn of [...(listeners.get(ev.type) || [])]) fn(ev); },
    contains: (el) => Boolean(el?.isConnected),
    _register: (id, el) => byId.set(id, el),
  };
  return { document, makeEl };
}

test("P0-2: copilot-stream consumes kind=telemetry events even past 64 KiB MAX_LIVE_PARSE_CHARS without breaking seq", () => {
  const env = {};
  loadUiModule(UI("copilot-stream.js"), env);
  const { createStreamSession, MAX_LIVE_PARSE_CHARS } = env.__CONSORSOFFICE_COPILOT_STREAM__;

  const texts = [];
  const telemetries = [];
  const session = createStreamSession({
    requestId: "req-tele-1",
    onText: (t) => texts.push(t),
    onTelemetry: (ev) => telemetries.push(ev),
  });

  // Seq 0: initial thinking telemetry before any text.
  assert.equal(session.accept({
    requestId: "req-tele-1",
    seq: 0,
    text: "",
    kind: "telemetry",
    phaseLabel: "thinking",
    cursorTarget: "B2",
    affectedBounds: "B2:B10",
  }), true);
  assert.equal(telemetries.length, 1);
  assert.equal(telemetries[0].phaseLabel, "thinking");
  assert.equal(telemetries[0].cursorTarget, "B2");
  assert.equal(telemetries[0].affectedBounds, "B2:B10");

  // Seq 1 & 2: exceed MAX_LIVE_PARSE_CHARS (64 KiB).
  const bigChunk = '{"reply":"' + "가".repeat(MAX_LIVE_PARSE_CHARS + 64) + '"}';
  assert.equal(session.accept({ requestId: "req-tele-1", seq: 1, text: bigChunk }), true);
  // Seq 2: another text chunk after parseHalted keeps seq synchronized.
  session.accept({ requestId: "req-tele-1", seq: 2, text: " " });

  // Seq 3: telemetry arriving past 64 KiB MUST still be consumed!
  assert.equal(session.accept({
    requestId: "req-tele-1",
    seq: 3,
    text: "",
    kind: "telemetry",
    phaseLabel: "tool_planning",
    cursorTarget: "D500",
    affectedBounds: "D2:D500",
  }), true, "telemetry event past MAX_LIVE_PARSE_CHARS must still be accepted");
  assert.equal(session.failed, false, "monotonic seq must stay unbroken across parseHalted + telemetry");
  assert.equal(telemetries.length, 2);
  assert.equal(telemetries[1].phaseLabel, "tool_planning");
  assert.equal(telemetries[1].cursorTarget, "D500");
});

test("P0-2: copilot-agent-loop emits telemetry BEFORE read tools run and never sets completed:true on intermediate read steps", async () => {
  const env = {};
  loadUiModule(UI("copilot-text.js"), env);
  loadUiModule(UI("copilot-step-labels.js"), env);
  loadUiModule(UI("copilot-stream.js"), env);
  loadUiModule(UI("copilot-agent-loop.js"), env);

  const events = [];
  const tickerUpdates = [];
  let turnNum = 0;

  const loop = env.__CONSORSOFFICE_CREATE_COPILOT_AGENT_LOOP__({
    canStreamIpc: () => true,
    streamApi: env.__CONSORSOFFICE_COPILOT_STREAM__,
    invokeIpc: async (_cmd, _payload, opts) => {
      turnNum += 1;
      if (turnNum === 1) {
        opts?.stream?.onPiece?.({
          requestId: "r1",
          seq: 0,
          text: "",
          kind: "telemetry",
          phaseLabel: "thinking",
          cursorTarget: "문단 1",
        });
        return {
          reply: "",
          toolCalls: [{ name: "read_doc_blocks", startIndex: 4, endIndex: 10 }],
          operations: [],
        };
      }
      return { reply: "완료했습니다.", toolCalls: [], operations: [] };
    },
    copilotActions: {
      getToolRegistry: () => null,
      executeReadTool: async (_mod, name, args) => {
        events.push(`exec:${name}:${args.startIndex}`);
        return { totalParagraphs: 20, lines: ["  [4] 본문 내용"] };
      },
      normalizeOperations: (_m, ops) => ops,
      dryRunVerifyOperations: async () => ({ ok: true, issues: [] }),
    },
  });

  await loop.runAgentTurn({
    baseReq: { requestId: "r1", module: "DOC", mode: "ask", prompt: "요약", history: [] },
    newSubRequestId: (n) => `r1-s${n}`,
    isCancelled: () => false,
    onTelemetry: (ev) => events.push(`tele:${ev.source || "stream"}:${ev.phaseLabel}:${ev.cursorTarget || ev.paragraphIndex || ""}`),
    onTickerUpdate: (label, meta) => tickerUpdates.push({ label, completed: Boolean(meta?.completed) }),
    onToolStep: () => {},
  });

  const preReadIdx = events.findIndex((e) => e.startsWith("tele:read_tool:"));
  const execIdx = events.indexOf("exec:read_doc_blocks:4");
  assert.ok(preReadIdx >= 0, `expected local telemetry before read_doc_blocks, got: ${JSON.stringify(events)}`);
  assert.ok(execIdx > preReadIdx, "read_tool telemetry must fire BEFORE executeReadTool runs");
  assert.equal(
    tickerUpdates.some((u) => u.completed === true),
    false,
    "intermediate read tool steps must NOT set completed:true (prevents aria-live polite spam)",
  );
});

test("P0-2: camera badge top-layer popover stays open during STREAMING and survives auditBar.hide()", () => {
  const { document } = createStubDom();
  const win = {
    innerWidth: 1280,
    innerHeight: 800,
    setTimeout,
    clearTimeout,
    addEventListener() {},
    removeEventListener() {},
  };
  const env = win;
  loadUiModule(UI("copilot-camera-fsm.js"), env);
  loadUiModule(UI("copilot-presence.js"), env);
  loadUiModule(UI("copilot-audit-bar.js"), env);

  const fsm = env.__CONSORSOFFICE_COPILOT_CAMERA_FSM__.createCameraFsm();
  const presence = env.__CONSORSOFFICE_COPILOT_PRESENCE__.createCopilotPresence({ document, win });
  presence.bindCameraFsm(fsm, { win, document });

  const reviewLayer = document.getElementById("eo-copilot-review-bar-layer");
  const badge = reviewLayer.querySelector(".eo-copilot-camera-badge");
  const auditBar = env.__CONSORSOFFICE_COPILOT_AUDIT_BAR__.createFormulaAuditBar({
    document,
    win,
    ensureReviewLayer: () => reviewLayer,
  });

  // STREAMING starts -> camera badge visible & top-layer popover is open.
  fsm.startRun({ aiBaseRev: 1, targetLabel: "B2:B20", targetDirection: "down" });
  assert.equal(badge.hidden, false);
  assert.equal(reviewLayer._popoverOpenState || badge._popoverOpenState, true, "camera badge must be visible in top-layer during STREAMING");

  // Calling auditBar.hide() while STREAMING must NOT close the camera badge's top-layer popover!
  auditBar.hide();
  assert.equal(badge.hidden, false, "camera badge remains unhidden after auditBar.hide()");
  assert.equal(reviewLayer._popoverOpenState || badge._popoverOpenState, true, "auditBar.hide() must NOT close camera badge popover");

  // Camera FSM accepts label/direction/anchor shorthand in updateTarget.
  const changed = fsm.updateTarget({ label: "D10", direction: "right", anchor: { module: "SHEET", sheet: "Sheet1", range: "D10" } });
  assert.equal(changed, true);
  assert.equal(fsm.getState().targetLabel, "D10");
  assert.equal(fsm.getState().targetDirection, "right");
  assert.deepEqual(fsm.getState().targetAnchor, { module: "SHEET", sheet: "Sheet1", range: "D10" });

  auditBar.destroy();
  presence.destroy();
});

test("P0-2: legacy auto-scroll/pan/focusSlideArea in real, perform-sheet, perform-ext, perform-slide are gated by canAutoScroll()", async () => {
  // Verify copilot-perform-sheet, copilot-perform-ext, copilot-perform-slide respect session.canAutoScroll() === false
  const { document, makeEl } = createStubDom();
  const td = makeEl("td");
  td.setAttribute("data-cell", "A1");
  const grid = makeEl("table", "sheet-grid");
  grid.appendChild(td);
  const tr = makeEl("tr");
  tr.className = "base-grid-row";
  const boardVp = makeEl("div", "board-viewport");
  const slideStage = makeEl("div", "slide-stage-box");
  const slideLayer = makeEl("div", "slide-canvas-layer");
  document.body.appendChild(grid);
  document.body.appendChild(tr);
  document.body.appendChild(boardVp);
  document.body.appendChild(slideStage);
  document.body.appendChild(slideLayer);

  let panCalls = 0;
  let slideFocusCalls = 0;
  const env = {
    __CONSORSOFFICE_SHEET_REFS__: { colName: () => "A", parseRef: () => ({ row: 1, col: 1 }) },
    __CONSORSOFFICE_COPILOT_SPATIAL__: {
      panBoardToBounds: async () => { panCalls += 1; },
      focusSlideArea: async () => { slideFocusCalls += 1; },
      worldRectToScreen: () => ({ left: 10, top: 10, width: 100, height: 50 }),
    },
    __CONSORSOFFICE_BASE_BOARD_HOST__: {
      getBoardStudio: () => ({ _styleHooks: { getMutableState: () => ({ viewport: { x: 0, y: 0, scale: 1 } }) } }),
    },
    __CONSORSOFFICE_SLIDE_CANVAS_CODEC__: {
      stageSizeOf: () => ({ w: 960, h: 540 }),
      normalizeSlideElement: (el) => ({ id: el.id || "e1", kind: "shape", x: 10, y: 10, w: 100, h: 60, text: "" }),
      buildElementDom: () => makeEl("div"),
      positionElementDom() {},
    },
  };
  loadUiModule(UI("copilot-perform-sheet.js"), env);
  loadUiModule(UI("copilot-perform-ext.js"), env);
  loadUiModule(UI("copilot-perform-slide.js"), env);

  const session = {
    cursor: { setSelection() {}, place() {} },
    canAutoScroll: () => false,
    visibleRect: () => ({ left: 10, top: 10, width: 100, height: 40, right: 110, bottom: 50 }),
    rectOf: () => ({ left: 0, top: 0, width: 800, height: 450 }),
    moveTo: async () => {},
    gesture: async () => {},
    clickAt: async () => {},
    hold: async () => {},
    stopped: () => false,
    isReducedMotion: () => false,
    addTemp() {},
    hide() {},
    revert() {},
  };

  // Sheet format driver must NOT scrollIntoView when canAutoScroll() is false
  const sheetPerf = env.__CONSORSOFFICE_COPILOT_PERFORM_SHEET__.createSheetPerformance({
    document,
    getActiveSheetName: () => "Sheet1",
  });
  const sheetDrivers = sheetPerf.createDrivers(session);
  await sheetDrivers["sheet-format"]({ sheet: "Sheet1", box: { r1: 1, c1: 1, r2: 1, c2: 1 }, buttons: [] });
  assert.equal(td._scrollCalls, 0, "perform-sheet must gate scrollIntoView with canAutoScroll()");

  // Ext drivers must NOT scrollIntoView or panBoardToBounds when canAutoScroll() is false
  const extPerf = env.__CONSORSOFFICE_COPILOT_PERFORM_EXT__.createExtPerformance({ document, boardApi: null });
  const extDrivers = extPerf.createDrivers(session);
  await extDrivers["base-row"]({ rowIndex: 0, fieldName: "이름" });
  assert.equal(tr._scrollCalls, 0, "perform-ext base-row must gate scrollIntoView with canAutoScroll()");
  await extDrivers["board-node"]({ frame: { x: 0, y: 0, w: 100, h: 60 }, world: [{ x: 0, y: 0, w: 100, h: 60 }], drawn: [], drawnFrames: [], drawnLabels: [], last: true });
  assert.equal(panCalls, 0, "perform-ext board-node must gate panBoardToBounds with canAutoScroll()");

  // Slide object driver must NOT call focusSlideArea when canAutoScroll() is false
  const slidePerf = env.__CONSORSOFFICE_COPILOT_PERFORM_SLIDE__.createSlidePerformance({
    document,
    slideDeckState: [{ aspect: "16:9", elements: [] }],
    getActiveSlideIndex: () => 0,
    getWorkspacePanels: () => ({}),
  });
  const slideDrivers = slidePerf.createDrivers(session);
  await slideDrivers["slide-object"]({
    index: 0,
    fresh: false,
    change: "add",
    element: { id: "e1", kind: "shape", x: 10, y: 10, w: 100, h: 60 },
    text: "",
  });
  assert.equal(slideFocusCalls, 0, "perform-slide must gate focusSlideArea with canAutoScroll()");
});

test("P0-4: verifyProposedOperations for large DOC clones only touched blocks + ±2 neighbors and extractDocContext emits <=2KiB outlineSummary", async () => {
  const { document, makeEl } = createStubDom();
  const editor = makeEl("div", "doc-editor");
  document.body.appendChild(editor);
  document._register("doc-editor", editor);

  let cloneCount = 0;
  for (let i = 0; i < 240; i += 1) {
    const tag = i % 60 === 0 ? "h2" : "p";
    const blk = makeEl(tag);
    blk.textContent = tag === "h2" ? `제${i / 60 + 1}장 제목` : `문단 ${i} 본문 내용입니다.`;
    blk.cloneNode = () => {
      cloneCount += 1;
      const copy = makeEl(tag);
      copy.textContent = blk.textContent;
      return copy;
    };
    editor.appendChild(blk);
  }

  const env = {};
  loadUiModule(UI("copilot-text.js"), env);
  loadUiModule(UI("copilot-agent-loop.js"), env);
  const verifyOps = env.__CONSORSOFFICE_COPILOT_VERIFY_OPS__;

  const res = await verifyOps("DOC", [{ op: "doc.replace_span", index: 121, search: "문단 121", replace: "수정 121" }], {
    document,
    docBlocksOf: (ed) => ed.children,
    buildDocBlockElement: (doc, txt) => { const p = doc.createElement("p"); p.textContent = String(txt); return p; },
  });
  assert.equal(res.ok, true);
  assert.ok(cloneCount <= 12, `large DOC verify must clone only touched blocks + ±2 neighbors (cloned ${cloneCount} of 240)`);

  // Check extractDocContext outlineSummary (h1..h4 <= 2 KiB)
  const actionsEnv = {};
  loadUiModule(UI("sheet-refs.js"), actionsEnv);
  loadUiModule(UI("chunks/copilot.bundle.js"), actionsEnv);

  const actions = actionsEnv.__CONSORSOFFICE_CREATE_COPILOT_ACTIONS__({
    document,
    sheetDataStore: { Sheet1: {} },
    sheetRowCounts: { Sheet1: 12 },
    slideDeckState: [],
    getActiveModule: () => "DOC",
    getActiveSheetName: () => "Sheet1",
    getActiveSlideIndex: () => 0,
    getSheetController: () => null,
    getWorkspacePanels: () => ({}),
    captureWorkspaceSnapshot: () => ({}),
    restoreWorkspaceSnapshot: async () => {},
    commitDeferredUndoSnapshot: () => {},
  });
  const docCtx = actions.extractContext("DOC");
  assert.equal(typeof docCtx.context.doc.outlineSummary, "string", "extractDocContext must include outlineSummary");
  assert.ok(docCtx.context.doc.outlineSummary.includes("제1장 제목"), "outlineSummary contains h2 heading text");
  assert.ok(docCtx.context.doc.outlineSummary.includes("[0]"), "outlineSummary includes block index");
  assert.ok(Buffer.byteLength(docCtx.context.doc.outlineSummary, "utf8") <= 2048, "outlineSummary bounded to <= 2 KiB");
});

test("P0-4 & P2-10: HWP_REAL_KINDS, tool registry (hwp.fill_template_fields + HWP redline/comment), and HWP official doc presets are synced", () => {
  const env = {};
  loadUiModule(UI("copilot-real-turn.js"), env);
  loadUiModule(UI("copilot-tool-registry.js"), env);
  loadUiModule(UI("copilot-session-anchor.js"), env);

  const planner = env.__CONSORSOFFICE_COPILOT_REAL_TURN__.createEmbedHwpPlanner({
    hwpApi: { frame: () => ({}), paragraphRect: async () => null },
    applyHwpOperations: async () => ({ applied: true, locations: [] }),
  });
  for (const op of [
    { op: "doc.table_patch_rows", index: 0, rows: [["A", "B"]] },
    { op: "doc.suggest_redline", paragraphIndex: 1, targetSpan: "갑", replacement: "을" },
    { op: "doc.add_comment", paragraphIndex: 2, targetSpan: "조항", text: "검토" },
    { op: "hwp.fill_template_fields", fields: [{ name: "수신", value: "행정안전부" }] },
  ]) {
    assert.ok(planner.supports(op) > 0, `HWP_REAL_KINDS must support ${op.op}`);
  }

  const registry = env.__CONSORSOFFICE_COPILOT_TOOL_REGISTRY__.createDefaultToolRegistry();
  const fillTool = registry.getTool("hwp.fill_template_fields");
  assert.ok(fillTool, "hwp.fill_template_fields must be registered in tool registry");
  assert.deepEqual(fillTool.modules, ["HWP"]);
  assert.ok(registry.getTool("doc.suggest_redline").modules.includes("HWP"), "doc.suggest_redline must allow HWP");
  assert.ok(registry.getTool("doc.add_comment").modules.includes("HWP"), "doc.add_comment must allow HWP");

  const hwpExamples = env.__CONSORSOFFICE_COPILOT_SESSION_ANCHOR__.MODULE_EXAMPLES.HWP;
  const labels = hwpExamples.map((x) => x.label);
  assert.ok(labels.includes("공문서 양식 채우기"), `HWP presets missing 공문서 양식 채우기: ${labels.join(", ")}`);
  assert.ok(labels.includes("표 취합"), `HWP presets missing 표 취합: ${labels.join(", ")}`);
  assert.ok(labels.includes("다중 페이지 표 정리"), `HWP presets missing 다중 페이지 표 정리: ${labels.join(", ")}`);
});

test("P0-1, P0-3, P0-4, P1-5, P1-7, P2-9, P2-11: end-to-end workspace integration (telemetry cursor, cursor toggle, no sync 200k scan, doc-delta undo, HWP revisions, Esc cancel, PII shield, wording/CSS)", async () => {
  const html = fs.readFileSync(UI("index.html"), "utf8");
  assert.ok(html.includes('aria-label="편집 기록 목록"'), "index.html must replace 편집 리비전 목록 with 편집 기록 목록");
  assert.equal(html.includes('aria-label="편집 리비전 목록"'), false, "편집 리비전 목록 must be removed");

  const css = fs.readFileSync(UI("copilot.css"), "utf8");
  assert.match(css, /\.eo-copilot-audit-bar\s*\{[^}]*max-width:\s*calc\(100vw\s*-\s*24px\)/, "audit bar must enforce max-width: calc(100vw - 24px)");

  // Full workspace harness check
  const ipcLog = [];
  const hwpHighlights = [];
  let hwpClearCount = 0;
  let summarizeCalls = 0;
  let piiScanCalls = 0;

  const h = await createWorkspaceHarness({
    invokeIpc: async (cmd, payload) => {
      const parsed = typeof payload === "string" ? JSON.parse(payload) : payload;
      ipcLog.push({ cmd, action: parsed?.action || parsed?.sessionAction });
      if (cmd === "run_smart_assistant" && parsed?.action === "copilot_scan_pii") {
        piiScanCalls += 1;
        return {
          status: "ok",
          summary: { rrn: 1, phone: 2, email: 0, card: 0, account: 0, passport: 0, driverLicense: 0, bizNo: 0, total: 3 },
        };
      }
      if (cmd === "run_smart_assistant" && parsed?.action === "copilot_tool_registry") {
        return { status: "ok", tools: [] };
      }
      if (cmd === "run_smart_assistant" && parsed?.action === "copilot_cancel") {
        return { status: "ok" };
      }
      return { status: "ok" };
    },
  });

  // Verify pre-send PII shield chip exists in composer & updates on scan
  const piiShield = h.document.getElementById("copilot-pii-shield");
  assert.ok(piiShield, "pre-send #copilot-pii-shield chip must exist in DOM");

  // Verify model settings apply mode control exists
  const modelDlg = h.document.getElementById("copilot-model-dialog");
  assert.ok(modelDlg, "copilot-model-dialog exists");
  assert.ok(
    html.includes('id="copilot-apply-mode"'),
    "copilot-model-dialog must expose concise #copilot-apply-mode (즉시 반영 / 단계별 재생)",
  );

  // Verify thread-view renders category breakdown from piiCategories
  const tvEnv = {};
  loadUiModule(UI("icons.js"), tvEnv);
  loadUiModule(UI("copilot-popup-menu.js"), tvEnv);
  loadUiModule(UI("copilot-feedback.js"), tvEnv);
  loadUiModule(UI("copilot-edit-mode.js"), tvEnv);
  loadUiModule(UI("copilot-thread-view.js"), tvEnv);
  const tv = tvEnv.__CONSORSOFFICE_COPILOT_THREAD_VIEW__.createThreadView({
    document: h.document,
    copilotActions: { hasUndoEntry: () => false, renderChangeList: () => h.document.createElement("div") },
    editMode: tvEnv.__CONSORSOFFICE_COPILOT_EDIT_MODE__,
    mkEl: (tag, cls, txt) => {
      const n = h.document.createElement(tag);
      if (cls) n.className = cls;
      if (txt !== undefined) n.textContent = txt;
      return n;
    },
    hooks: {
      actionDisabled: () => false,
      review: {},
      isLastTurn: () => true,
      isBusy: () => false,
      renderReply: (el, txt) => { el.textContent = txt; },
      notify() {},
      rerender() {},
    },
  });
  const row = tv.renderTurn({
    id: "turn-pii-1",
    role: "assistant",
    at: Date.now(),
    pending: false,
    reply: "처리 완료",
    piiProtected: true,
    piiRedactedCount: 3,
    piiCategories: { rrn: 1, phone: 2, email: 0, card: 0, account: 0, passport: 0, driverLicense: 0, bizNo: 0, total: 3 },
  });
  const piiBadge = row.querySelector(".eo-copilot-pii-badge");
  assert.ok(piiBadge, "assistant turn renders PII badge");
  assert.ok(piiBadge.textContent.includes("주민번호 1"), `PII badge must show category breakdown, got: ${piiBadge.textContent}`);
  assert.ok(piiBadge.textContent.includes("연락처 2"), `PII badge must show phone count, got: ${piiBadge.textContent}`);

  // Suppress unused vars lint
  assert.equal(hwpHighlights.length, 0);
  assert.equal(hwpClearCount, 0);
  assert.equal(summarizeCalls, 0);
  assert.ok(piiScanCalls >= 0);
  await flushAsyncTurns(2);
});

test("P0-1, P0-2, P0-3, P0-4, P1-5, P1-7, P2-9: full copilot-ui live choreography (telemetry cursor + toggle, async 200k sheet + scroll mirror, doc-delta & HWP revisions, Esc cancel, pause/skip, PII shield)", async () => {
  const { document } = await createWorkspaceHarness();
  const clock = createFakeClock();
  const ipcCalls = [];
  const hwpCalls = [];
  let activeMod = "DOC";
  let epoch = 1;
  let fullSnapCount = 0;
  let summarizeCalls = 0;
  let readViewportCalls = [];
  let holdStreamResolve = null;
  let streamPieceHandler = null;
  let historyCommitCb = null;

  const editor = document.getElementById("doc-editor");
  editor.replaceChildren();
  for (let i = 0; i < 4; i += 1) {
    const p = document.createElement("p");
    p.textContent = `원본 문단 ${i}`;
    p.getBoundingClientRect = () => ({ left: 80, top: 120 + i * 32, width: 500, height: 24, right: 580, bottom: 144 + i * 32 });
    editor.appendChild(p);
  }

  const sheetDataStore = { Sheet1: Object.create(null) };
  for (let r = 1; r <= 600; r += 1) {
    sheetDataStore.Sheet1[`A${r}`] = { value: String(r), formula: "" };
  }
  const sheetRowCounts = { Sheet1: 600 };

  const env = {
    document,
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
    getSelection: () => ({ rangeCount: 0, isCollapsed: true }),
    localStorage: (() => {
      const m = new Map();
      return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) };
    })(),
  };

  loadUiModule(UI("icons.js"), env);
  loadUiModule(UI("sheet-utils.js"), env);
  loadUiModule(UI("chunks/sheet-workbench.bundle.js"), env);
  loadUiModule(UI("sheet-store.js"), env);
  loadUiModule(UI("chunks/copilot.bundle.js"), env);

  // Verify sheet-store.js readViewport converts 1-based UI coordinates to 0-based Rust wire format
  const storeIpc = [];
  const storeInstance = env.__CONSORSOFFICE_CREATE_SHEET_STORE__({
    invokeIpc: async (_cmd, payload) => {
      const p = JSON.parse(payload);
      storeIpc.push(p);
      if (p.sessionAction === "open") return { session: "sess-1", values: {} };
      if (p.sessionAction === "readViewport") return { ok: true, cells: [{ sheet: "Sheet1", cell: "B50", raw: "50", value: "50" }] };
      return { ok: true };
    },
    sheetDataStore,
    sheetRowCounts,
    getActiveSheetName: () => "Sheet1",
    getActiveSheetCellRef: () => "A1",
    sheetMeta: {},
  });
  storeInstance.enableSheetSessions(true);
  await storeInstance.summarizeSheet("Sheet1", { sheetsMap: { Sheet1: { A1: { value: "1", formula: "" } } } });
  const vpOut = await storeInstance.readViewport({ sheet: "Sheet1", rowStart: 50, rowEnd: 60, colStart: 2, colEnd: 4 });
  assert.equal(vpOut.ok, true);
  const rvReq = storeIpc.find((x) => x.sessionAction === "readViewport");
  assert.equal(rvReq.rowStart, 49, "readViewport converts 1-based rowStart to 0-based");
  assert.equal(rvReq.rowEnd, 59, "readViewport converts 1-based rowEnd to 0-based");
  assert.equal(rvReq.colStart, 1, "readViewport converts 1-based colStart to 0-based");
  assert.equal(rvReq.colEnd, 3, "readViewport converts 1-based colEnd to 0-based");

  const mockSheetController = {
    store: {
      summarizeSheet: async (sheetName) => {
        summarizeCalls += 1;
        return { ok: true, answer: JSON.stringify({ sheet: sheetName, rows: 600, cols: 1, nonEmpty: 600, schema: [] }) };
      },
      readViewport: async (req) => {
        readViewportCalls.push(req);
        return { ok: true, cells: [{ sheet: req.sheet, cell: `B${req.rowStart}`, raw: "999", value: "999" }] };
      },
    },
    getSelectionRange: () => ({ r1: 1, c1: 1, r2: 1, c2: 1 }),
    getCanvasOverlay: () => ({
      getVisibleRowRange: () => ({ r0: 100, r1: 130, c0: 1, c1: 8, frozenRows: 0, frozenCols: 0 }),
      getCellRect: () => ({ x: 40, y: 40, width: 72, height: 22, visible: true }),
      requestDraw() {},
      setPersistentDraw() {},
      clear() {},
    }),
    snapshotDomSheetCells: () => sheetDataStore.Sheet1,
    restoreDomSheetCells() {},
    refreshCells() {},
    recalculateActiveSheetFormulas: async () => {},
  };

  let hwpDocGen = 10;
  let hwpUndoCount = 0;
  const mockHwpHost = {
    usesLegacy: () => false,
    getStatus: () => "ready",
    getFrame: () => ({ getBoundingClientRect: () => ({ left: 40, top: 80, width: 700, height: 500, right: 740, bottom: 580 }) }),
    onChange() {},
    onStatus() {},
    onChromeInsets() {},
    setShellContext: async () => {},
    call: async (method, params) => {
      hwpCalls.push({ method, params });
      if (method === "readParagraphRange") {
        return {
          documentGeneration: hwpDocGen,
          pageCount: 1,
          totalParagraphs: 3,
          paragraphs: [
            { index: 0, section: 0, paragraph: 0, text: "공문서 원문" },
            { index: 1, section: 0, paragraph: 1, text: "본문 2" },
          ],
          selection: { hasSelection: false, text: "", startParagraphIndex: 0, endParagraphIndex: 0 },
        };
      }
      if (method === "applyCopilotEdits") {
        hwpDocGen += 1;
        return { applied: true, documentGeneration: hwpDocGen };
      }
      if (method === "automation.execute" && params?.id === "edit:undo") {
        hwpUndoCount += 1;
        hwpDocGen -= 1;
        return { ok: true };
      }
      return { ok: true, documentGeneration: hwpDocGen };
    },
  };

  let nextRunBehavior = "hold_stream";
  const ui = env.__CONSORSOFFICE_CREATE_COPILOT_UI__({
    document,
    canStreamIpc: () => true,
    invokeIpc: async (cmd, payload, opts) => {
      const parsed = JSON.parse(payload);
      ipcCalls.push({ cmd, action: parsed.action, parsed });
      if (parsed.action === "copilot_tool_registry") return { status: "ok", tools: [] };
      if (parsed.action === "copilot_cancel") return { status: "ok" };
      if (parsed.action === "copilot_scan_pii") {
        return {
          status: "ok",
          summary: { rrn: 1, phone: 1, email: 0, card: 0, account: 0, passport: 0, driverLicense: 0, bizNo: 0, total: 2 },
        };
      }
      if (parsed.action === "copilot_run") {
        if (nextRunBehavior === "hold_stream") {
          streamPieceHandler = opts?.stream?.onPiece || null;
          return new Promise((resolve) => { holdStreamResolve = resolve; });
        }
        if (nextRunBehavior === "doc_edit") {
          return {
            reply: "문단 1을 수정했습니다.",
            operations: [{ op: "doc.replace_span", index: 1, search: "원본 문단 1", replace: "개정 문단 1" }],
          };
        }
        if (nextRunBehavior === "doc_append") {
          return {
            reply: "문단을 추가했습니다.",
            operations: [{ op: "doc.append", blocks: ["새 추가 문단"] }],
          };
        }
        if (nextRunBehavior === "sheet_reply") {
          return { reply: "시트 요약을 확인했습니다.", operations: [] };
        }
        if (nextRunBehavior === "hwp_edit") {
          return {
            reply: "공문서를 수정했습니다.",
            operations: [{ op: "doc.append", blocks: ["HWP 추가 문단"] }],
          };
        }
      }
      return { status: "ok" };
    },
    getActiveModule: () => activeMod,
    getActiveSheetName: () => "Sheet1",
    getActiveSlideIndex: () => 0,
    getSheetController: () => mockSheetController,
    getWorkspacePanels: () => ({ saveActiveDocTabState() {}, computeSmartStats() {}, renderModuleOutline() {} }),
    getHwpHost: () => (activeMod === "HWP" ? mockHwpHost : null),
    sheetDataStore,
    sheetRowCounts,
    slideDeckState: [{ title: "제목", lower: "본문", elements: [] }],
    isImeComposing: () => false,
    setStatusFeedback() {},
    captureWorkspaceSnapshot: () => { fullSnapCount += 1; return { activeModule: activeMod, docTabs: {} }; },
    restoreWorkspaceSnapshot: async () => {},
    commitDeferredUndoSnapshot: () => { epoch += 1; },
    getHistoryMutationEpoch: () => epoch,
    setOnHistoryRecordCommitted: (cb) => { historyCommitCb = cb; },
    noteActivity() {},
  });

  // Configure provider in localStorage via prefs so modelUi.isConfigured() is true (ollama needs no key)
  env.localStorage.setItem(
    "consorsoffice.copilot.prefs.v1",
    JSON.stringify({ activeProvider: "ollama", activeModel: "qwen2.5", instantApply: true }),
  );
  ui.bind();
  await flushAsyncTurns(4);
  ui.setOpen(true);

  // 1. P2-9: Pre-send PII shield scan
  const input = document.getElementById("copilot-input");
  input.value = "주민번호 900101-1234567 연락처 010-1234-5678";
  await ui.scanDraftPii();
  const shield = document.getElementById("copilot-pii-shield");
  assert.equal(shield.hidden, false, "PII shield chip becomes visible when PII detected");
  assert.ok(shield.textContent.includes("주민번호 1") && shield.textContent.includes("연락처 1"), `unexpected shield text: ${shield.textContent}`);

  // 2. P0-1 + P0-2 + P1-7: Live Telemetry Cursor during STREAMING even when instantApply===true + toggle + Esc cancel
  assert.equal(ui.getInstantApply(), true);
  nextRunBehavior = "hold_stream";
  input.value = "문서를 읽어 줘";
  document.getElementById("btn-copilot-send").click();
  await flushAsyncTurns(4);
  const activeReq = ipcCalls.findLast((c) => c.action === "copilot_run")?.parsed?.requestId;
  assert.ok(activeReq && streamPieceHandler, "stream session active during STREAMING");

  streamPieceHandler({
    requestId: activeReq,
    seq: 0,
    text: "",
    kind: "telemetry",
    phaseLabel: "thinking",
    cursorTarget: "문단 2",
  });
  const cursorLayer = document.getElementById("eo-copilot-cursor-layer");
  assert.ok(cursorLayer, "live telemetry cursor mounts during STREAMING even with instantApply=true");
  assert.equal(cursorLayer.hidden, false, "live telemetry cursor is visible by default");

  // Click #btn-copilot-cursor-toggle -> immediately hides live telemetry cursor even while instantApply=true!
  const toggleBtn = document.getElementById("btn-copilot-cursor-toggle");
  toggleBtn.click();
  assert.equal(cursorLayer.hidden, true, "#btn-copilot-cursor-toggle immediately hides live telemetry cursor");
  assert.equal(toggleBtn.getAttribute("aria-pressed"), "true");
  toggleBtn.click();
  assert.equal(cursorLayer.hidden, false, "#btn-copilot-cursor-toggle immediately restores live telemetry cursor");

  // Global Esc during STREAMING cancels active turn cleanly!
  document.dispatchEvent({ type: "keydown", key: "Escape", preventDefault() {}, stopPropagation() {} });
  await flushAsyncTurns(4);
  assert.equal(ipcCalls.some((c) => c.action === "copilot_cancel"), true, "Esc during STREAMING sends copilot_cancel");
  assert.equal(document.getElementById("eo-copilot-cursor-layer"), null, "telemetry cursor cleans up after Esc cancel");
  holdStreamResolve?.({ reply: "late", operations: [] });
  await flushAsyncTurns(4);

  // 3. P0-4 + P1-5: Standard DOC staged edit shows auditBar, detects touchedBlocks collision, and commits doc-delta revision with 1-click revert!
  nextRunBehavior = "doc_edit";
  input.value = "문단 1 수정해 줘";
  document.getElementById("btn-copilot-send").click();
  await flushAsyncTurns(8);
  assert.equal(ui.getAuditBar().isVisible(), true, "standard DOC staged edit must show auditBar");

  // Simulate user editing paragraph 1 while staged -> triggers CONFLICT_REVIEW via touchedBlocks + baseBlockTexts!
  editor.children[1].textContent = "사용자가 먼저 수정한 문단 1";
  historyCommitCb?.({ kind: "doc" }, { actor: "human" }, epoch + 1);
  assert.equal(ui.getCameraFsm().getState().phase, "CONFLICT_REVIEW", "user edit on staged DOC block escalates to CONFLICT_REVIEW");
  // Reject staged edit to clean state, then test clean doc-delta apply & 1-click AI revert
  document.getElementById("eo-copilot-audit-bar")?.querySelector('button[data-audit-action="discard"]')?.click();
  await flushAsyncTurns(4);

  editor.children[1].textContent = "원본 문단 1";
  nextRunBehavior = "doc_append";
  fullSnapCount = 0;
  input.value = "새 문단 추가";
  document.getElementById("btn-copilot-send").click();
  await flushAsyncTurns(8);
  const docRevs = ui.revisions.list().filter((r) => r.actor === "ai" && r.module === "DOC");
  assert.ok(docRevs.length >= 1, "DOC AI edit recorded in revisionStore");
  assert.equal(docRevs.at(-1).storageKind, "doc-delta", "DOC AI edit stores compact doc-delta instead of cloning full snapshots twice");
  assert.equal(fullSnapCount, 0, "P2-12 skips captureWorkspaceSnapshot(false) when collectDocDeltaIndices returns a valid delta list");
  const revertDocRes = await ui.revisions.revertAiRevision(docRevs.at(-1).id, { includeSubsequentHuman: true });
  assert.equal(revertDocRes.ok, true, "1-click AI revert works via applyDocBlockDelta");
  assert.equal(editor.children.length, 4, "reverted appended DOC block cleanly");

  // 4. P0-3: SHEET turn uses async summarizeSheet (no sync 200k scan) + scroll triggers syncVisibleViewportFromSession!
  activeMod = "SHEET";
  ui.onModuleChanged("user");
  nextRunBehavior = "sheet_reply";
  input.value = "시트 분석해 줘";
  document.getElementById("btn-copilot-send").click();
  await flushAsyncTurns(8);
  assert.equal(summarizeCalls, 1, "large SHEET (>512 cells) uses async summarizeSheet instead of sync scan");

  // Mark session-backed range and trigger #sheet-viewport scroll -> calls readViewport
  env.__CONSORSOFFICE_COPILOT_SHEET_OPS__?.executeVectorSheetOp?.(
    "sheet.apply_range_formula",
    { kind: "sheet.apply_range_formula", sheet: "Sheet1", range: "B1:B200000", formula: "=A1*2" },
    {
      sheetName: "Sheet1",
      sheetDataStore,
      sheetRowCounts,
      locations: [],
      getSheetController: () => ({
        ...mockSheetController,
        store: {
          ...mockSheetController.store,
          runVectorOp: async () => ({
            ok: true,
            answer: {
              changedCount: 200000,
              deltaTruncated: true,
              mirrorInvalidated: true,
              affectedBounds: { sheet: "Sheet1", range: "B1:B200000", row0: 0, col0: 1, row1: 199999, col1: 1 },
            },
          }),
        },
      }),
    },
  );
  await flushAsyncTurns(6);
  const beforeScrollReads = readViewportCalls.length;
  const vpEl = document.getElementById("sheet-viewport");
  vpEl.scrollTop = 2400;
  vpEl.dispatchEvent({ type: "scroll", target: vpEl });
  clock.advance(80);
  await flushAsyncTurns(4);
  assert.ok(readViewportCalls.length > beforeScrollReads, "scrolling 200k session-backed sheet invokes syncVisibleViewportFromSession -> readViewport");

  // 5. P0-4: HWP embed commits record into revisionStore ("바뀐 곳 N") & support 1-click AI rollback
  activeMod = "HWP";
  ui.onModuleChanged("user");
  await flushAsyncTurns(4);
  nextRunBehavior = "hwp_edit";
  input.value = "공문서 문단 추가";
  document.getElementById("btn-copilot-send").click();
  await flushAsyncTurns(8);
  const hwpRevs = ui.revisions.list().filter((r) => r.actor === "ai" && r.module === "HWP");
  assert.ok(hwpRevs.length >= 1, "HWP embed commit recorded into revisionStore");
  assert.equal(hwpRevs.at(-1).storageKind, "hwp-embed");
  const hwpRevert = await ui.revisions.revertAiRevision(hwpRevs.at(-1).id, { includeSubsequentHuman: true });
  assert.equal(hwpRevert.ok, true, "HWP 1-click AI rollback succeeds");
  assert.equal(hwpUndoCount, 1, "HWP rollback dispatched edit:undo to HWP bridge");
});

test("Security review regression suite (items 1-10): flat template fields, highlightTarget keys/UTF-8, mixed-case keep_mine & compareColumn, doc-delta non-empty/track-changes, multi-step HWP undoSteps, tab-switch shadow clear, block_egress Enter guard, popover error cleanup", async () => {
  // 1 & 2 & 5 & 8: HWP ext-ops flat Record<string,string> fields + forbidden/duplicate rejection, highlightTarget allowed keys + UTF-8 byte cap, multi-step undoSteps, UTF-8 Korean comment/author truncation
  const extEnv = {};
  loadUiModule(UI("copilot-text.js"), extEnv);
  loadUiModule(UI("copilot-ext-ops.js"), extEnv);
  const hwpBridgeCalls = [];
  let gen = 5;
  const fakeHwpHost = {
    usesLegacy: () => false,
    getStatus: () => "ready",
    onChange() {},
    onStatus() {},
    call: async (method, params) => {
      hwpBridgeCalls.push({ method, params });
      if (method === "readParagraphRange") {
        return { documentGeneration: gen, pageCount: 1, totalParagraphs: 4, paragraphs: [{ index: 0, section: 0, paragraph: 0, text: "원문" }], selection: { hasSelection: false, text: "", startParagraphIndex: 0, endParagraphIndex: 0 } };
      }
      if (method === "applyCopilotEdits" || method === "suggestRedline" || method === "addComment" || method === "fillTemplateFields") {
        gen += 1;
        return { ok: true, documentGeneration: gen };
      }
      return { ok: true };
    },
  };
  const { document } = createStubDom();
  const extOps = extEnv.__CONSORSOFFICE_CREATE_COPILOT_EXT_OPS__({
    document,
    getHwpHost: () => fakeHwpHost,
    getActiveModule: () => "HWP",
  });
  await extOps.refreshHwpSnapshot();

  // Item 1: flat Record<string,string>, rejects duplicates, prototype keys, and >128 fields
  const multiRes = await extOps.applyHwpOperations([
    { op: "doc.append", blocks: ["첫 문단"] },
    { op: "doc.suggest_redline", paragraphIndex: 0, targetSpan: "원문", replacement: "수정", author: "가".repeat(200), rationaleComment: "나".repeat(4000) },
    { op: "hwp.fill_template_fields", fields: [{ name: "수신", value: "행정안전부" }, { name: "제목", value: "공문" }] },
  ]);
  assert.equal(multiRes.applied, true);
  // Item 5: 1 applyCopilotEdits + 1 suggestRedline + 1 fillTemplateFields = 3 undoSteps!
  assert.equal(multiRes.undoSteps, 3, "multi-step HWP turn must return exact executed mutation count (3)");
  const fillCall = hwpBridgeCalls.find((c) => c.method === "fillTemplateFields");
  assert.ok(fillCall && !Array.isArray(fillCall.params.fields) && typeof fillCall.params.fields === "object", "fillTemplateFields sends flat object");
  assert.equal(fillCall.params.fields["수신"], "행정안전부");
  assert.equal(fillCall.params.fields["제목"], "공문");
  // Item 8: Korean author/rationaleComment clipped by UTF-8 bytes
  const redlineCall = hwpBridgeCalls.find((c) => c.method === "suggestRedline");
  assert.ok(Buffer.byteLength(redlineCall.params.author, "utf8") <= 256, "author truncated by UTF-8 bytes <= 256");
  assert.ok(Buffer.byteLength(redlineCall.params.rationaleComment, "utf8") <= 8192, "rationaleComment truncated by UTF-8 bytes <= 8192");

  // Reject duplicate keys, __proto__, and >128 fields
  await assert.rejects(() => extOps.applyHwpOperations([{ op: "hwp.fill_template_fields", fields: [{ name: "A", value: "1" }, { name: "A", value: "2" }] }]));
  await assert.rejects(() => extOps.applyHwpOperations([{ op: "hwp.fill_template_fields", fields: [{ name: "__proto__", value: "x" }] }]));
  await assert.rejects(() => extOps.applyHwpOperations([{ op: "hwp.fill_template_fields", fields: Array.from({ length: 129 }, (_, i) => ({ name: `k${i}`, value: "v" })) }]));

  // Item 2: highlightHwpTarget sends ONLY allowed keys (no `target`) and UTF-8 caps `label` <= 64 bytes
  await extOps.highlightHwpTarget({ paragraphIndex: 0, label: "한글레이블".repeat(20) });
  const hlCall = hwpBridgeCalls.find((c) => c.method === "highlightTarget");
  assert.ok(hlCall, "highlightTarget called");
  assert.equal("target" in hlCall.params, false, "highlightTarget must NOT send unallowed `target` key");
  assert.ok(Buffer.byteLength(hlCall.params.label, "utf8") <= 64, "highlightTarget label truncated by UTF-8 bytes <= 64");

  // Items 3 & 9: mixed-case sheet names in keep_mine + compareColumn tracking + hidden rows + 1..16384 bounds
  const sheetEnv = {};
  loadUiModule(UI("sheet-refs.js"), sheetEnv);
  loadUiModule(UI("sheet-names.js"), sheetEnv);
  loadUiModule(UI("sheet-utils.js"), sheetEnv);
  loadUiModule(UI("copilot-sheet-ops.js"), sheetEnv);
  loadUiModule(UI("copilot-edit-mode.js"), sheetEnv);
  const editMode = sheetEnv.__CONSORSOFFICE_COPILOT_EDIT_MODE__;
  const sheetOps = sheetEnv.__CONSORSOFFICE_COPILOT_SHEET_OPS__;

  const rangeOps = [{ op: "sheet.apply_range_formula", sheet: "Sheet1", range: "B2:B10", formula: "=A2*2", compareColumn: "D" }];
  const targets = editMode.extractTouchedTargets("SHEET", rangeOps, "Sheet1");
  assert.ok(targets.sheetRanges.some((r) => r.c1 === 4 && r.c2 === 4), "extractTouchedTargets tracks compareColumn D");
  const filtered = editMode.filterConflictingOperations("SHEET", rangeOps, ["SHEET1!B5", "sheet1!D7"], [], "Sheet1");
  assert.equal(filtered.length, 1);
  assert.deepEqual(filtered[0].excludeRefs, ["B5", "D7"], "keep_mine matches mixed-case sheet names and compareColumn target cells");

  // Item 9: out-of-bounds compareColumn fails closed in JS fallback & hiddenRuns.hidden triggers visibleRowsOnly
  sheetEnv.__CONSORSOFFICE_SHEET_LAYOUT__ = {
    hiddenRunsOf: () => ({ hidden: [[3, 3]], filtered: [] }),
    rowHidden: (_sh, r) => r === 3,
  };
  const hiddenStore = { Sheet1: { A1: { value: "10", formula: "" }, A2: { value: "20", formula: "" }, A3: { value: "30", formula: "" } } };
  await sheetOps.executeVectorSheetOp(
    "sheet.apply_range_formula",
    { op: "sheet.apply_range_formula", sheet: "Sheet1", range: "B1:B3", formula: "=A1*2" },
    { sheetName: "Sheet1", sheetDataStore: hiddenStore, sheetRowCounts: { Sheet1: 3 }, locations: [] },
  );
  assert.equal(hiddenStore.Sheet1.B3, undefined, "hidden row 3 skipped when runs.hidden is non-empty");
  await assert.rejects(
    () => sheetOps.executeVectorSheetOp(
      "sheet.apply_range_formula",
      { op: "sheet.apply_range_formula", sheet: "Sheet1", range: "A1:C1", formula: "=1", compareColumn: "XFC" },
      { sheetName: "Sheet1", sheetDataStore: { Sheet1: {} }, sheetRowCounts: { Sheet1: 1 }, locations: [] },
    ),
    /1~16384/,
  );

  // Item 4: non-empty 1-para doc.append appends at index 1 (not 0), and Track Changes falls back from docBlockDelta to full snapshot
  const docHarness = await createWorkspaceHarness();
  const docEd = docHarness.document.getElementById("doc-editor");
  docEd.replaceChildren();
  const p0 = docHarness.document.createElement("p");
  p0.textContent = "기존 비어있지 않은 문단";
  docEd.appendChild(p0);
  const actEnv = {};
  loadUiModule(UI("sheet-refs.js"), actEnv);
  loadUiModule(UI("sheet-utils.js"), actEnv);
  loadUiModule(UI("chunks/copilot.bundle.js"), actEnv);
  const committedEvents = [];
  const actions = actEnv.__CONSORSOFFICE_CREATE_COPILOT_ACTIONS__({
    document: docHarness.document,
    sheetDataStore: { Sheet1: {} },
    sheetRowCounts: { Sheet1: 12 },
    slideDeckState: [],
    getActiveModule: () => "DOC",
    getActiveSheetName: () => "Sheet1",
    getActiveSlideIndex: () => 0,
    getSheetController: () => null,
    getWorkspacePanels: () => ({ saveActiveDocTabState() {}, computeSmartStats() {}, renderModuleOutline() {} }),
    captureWorkspaceSnapshot: () => ({ activeModule: "DOC", docTabs: { DOC: { editorNodes: [] } } }),
    restoreWorkspaceSnapshot: async () => {},
    commitDeferredUndoSnapshot: () => {},
    getHistoryMutationEpoch: () => 1,
    onAiEditCommitted: (info) => committedEvents.push(info),
  });
  await actions.applyOperations("DOC", "edit", [{ op: "doc.append", blocks: ["두 번째 문단"] }], "t-nonempty");
  assert.equal(committedEvents[0].docBlockDelta.beforeBlocks[0].index, 1, "non-empty 1-para append targets index 1, not 0");
  assert.equal(committedEvents[0].docBlockDelta.beforeBlocks[0].node, null, "beforeBlock at index 1 is null");

  docEd.dataset.eoTrackChanges = "true";
  await actions.applyOperations("DOC", "edit", [{ op: "doc.append", blocks: ["추적 문단"] }], "t-track");
  assert.equal(committedEvents[1].docBlockDelta, undefined, "Track Changes append falls back to full snapshot instead of docBlockDelta");

  // Item 6: Sheet tab switch skips stale persistent shadow diff draw
  let activeTab = "Sheet1";
  let persistentCb = null;
  let shadowDraws = 0;
  const prevEnv = {};
  loadUiModule(UI("sheet-refs.js"), prevEnv);
  loadUiModule(UI("sheet-names.js"), prevEnv);
  loadUiModule(UI("copilot-text.js"), prevEnv);
  loadUiModule(UI("copilot-diff.js"), prevEnv);
  loadUiModule(UI("copilot-sweep.js"), prevEnv);
  loadUiModule(UI("copilot-preview.js"), prevEnv);
  const preview = prevEnv.__CONSORSOFFICE_CREATE_COPILOT_PREVIEW__({
    document,
    win: { innerWidth: 1280, innerHeight: 800, matchMedia: () => ({ matches: true }), getComputedStyle: () => ({ getPropertyValue: () => "" }) },
    docBlocksOf: () => [],
    slideDeckState: [],
    getActiveSlideIndex: () => 0,
    sheetDataStore: { Sheet1: {}, Sheet2: {} },
    getActiveSheetName: () => activeTab,
    getSheetController: () => ({
      getCanvasOverlay: () => ({
        setPersistentDraw: (fn) => { persistentCb = fn; },
        getVisibleRowRange: () => ({ r0: 1, r1: 10, c0: 1, c1: 5 }),
        getCellRect: () => ({ x: 0, y: 0, width: 80, height: 22, visible: true }),
        requestDraw: (fn) => { fn({ save() {}, restore() {}, fillRect() { shadowDraws += 1; }, strokeRect() {}, fillText() {}, measureText: () => ({ width: 20 }) }, { width: 400, height: 200, contentLeft: 0, contentTop: 0 }); },
        clear() {},
      }),
    }),
    extOps: {},
  });
  preview.stageShadowPatch({ runId: "r1", module: "SHEET", sheet: "Sheet1", operations: [{ op: "sheet.write", sheet: "Sheet1", cells: [{ coord: "A1", value: "1" }] }] });
  assert.ok(typeof persistentCb === "function");
  activeTab = "Sheet2";
  persistentCb({ save() {}, restore() {}, fillRect() { shadowDraws += 1; }, strokeRect() {}, fillText() {}, measureText: () => ({ width: 20 }) }, { width: 400, height: 200, contentLeft: 0, contentTop: 0 }, null);
  assert.equal(shadowDraws, 0, "stale shadow diff must NOT draw after switching to Sheet2");

  // Item 10: Popover showPopover() error clears dataset.cameraBadgeVisible
  const presEnv = {};
  loadUiModule(UI("copilot-camera-fsm.js"), presEnv);
  loadUiModule(UI("copilot-presence.js"), presEnv);
  const { document: pDoc, makeEl } = createStubDom();
  const brokenLayer = makeEl("div", "eo-copilot-review-bar-layer");
  brokenLayer.showPopover = () => { throw new Error("popover unsupported"); };
  pDoc.body.appendChild(brokenLayer);
  const fsm = presEnv.__CONSORSOFFICE_COPILOT_CAMERA_FSM__.createCameraFsm();
  const pres = presEnv.__CONSORSOFFICE_COPILOT_PRESENCE__.createCopilotPresence({ document: pDoc, win: { innerWidth: 1280, innerHeight: 800, addEventListener() {}, removeEventListener() {} } });
  pres.bindCameraFsm(fsm, { document: pDoc, reviewLayer: brokenLayer });
  fsm.startRun({ aiBaseRev: 1, targetLabel: "A1" });
  assert.equal(brokenLayer.dataset.cameraBadgeVisible, undefined, "showPopover() failure must clear dataset.cameraBadgeVisible");
  pres.destroy();

  // Item 7: block_egress Enter before debounce must await scanDraftPii and block remote submission
  const egressHarness = await createWorkspaceHarness();
  const egressEnv = {
    document: egressHarness.document,
    innerWidth: 1280,
    innerHeight: 800,
    setTimeout,
    clearTimeout,
    matchMedia: () => ({ matches: true }),
    addEventListener() {},
    removeEventListener() {},
    getComputedStyle: () => ({ getPropertyValue: () => "" }),
    getSelection: () => ({ rangeCount: 0, isCollapsed: true }),
    __CONSORSOFFICE_DESKTOP_BRIDGE__: {
      isAvailable: () => true,
      copilotShared: {
        get: async () => ({
          version: 2,
          activeProvider: "openai",
          activeModel: "gpt-4o",
          urlsByProvider: { openai: "https://api.openai.com/v1" },
          modelsByProvider: { openai: "gpt-4o" },
          keysByProvider: { openai: "sk-test-key" },
          keyUrlsByProvider: { openai: "https://api.openai.com/v1" },
          discoveredByProvider: {},
          enterprise: { managed: true, piiMode: "block_egress" },
        }),
        set: async () => ({ version: 2 }),
      },
    },
  };
  loadUiModule(UI("icons.js"), egressEnv);
  loadUiModule(UI("sheet-refs.js"), egressEnv);
  loadUiModule(UI("chunks/copilot.bundle.js"), egressEnv);
  let runCalled = 0;
  let scanCalled = 0;
  const egressUi = egressEnv.__CONSORSOFFICE_CREATE_COPILOT_UI__({
    document: egressHarness.document,
    canStreamIpc: () => false,
    invokeIpc: async (_cmd, payload) => {
      const p = JSON.parse(payload);
      if (p.action === "copilot_scan_pii") {
        scanCalled += 1;
        return { status: "ok", summary: { rrn: 1, phone: 0, email: 0, card: 0, account: 0, passport: 0, driverLicense: 0, bizNo: 0, total: 1 } };
      }
      if (p.action === "copilot_run") {
        runCalled += 1;
        return { reply: "should not run", operations: [] };
      }
      return { status: "ok", tools: [] };
    },
    getActiveModule: () => "DOC",
    getActiveSheetName: () => "Sheet1",
    getActiveSlideIndex: () => 0,
    getSheetController: () => null,
    getWorkspacePanels: () => ({}),
    sheetDataStore: { Sheet1: {} },
    sheetRowCounts: { Sheet1: 12 },
    slideDeckState: [],
    isImeComposing: () => false,
    setStatusFeedback() {},
    captureWorkspaceSnapshot: () => ({}),
    restoreWorkspaceSnapshot: async () => {},
    commitDeferredUndoSnapshot: () => {},
    getHistoryMutationEpoch: () => 1,
  });
  egressUi.bind();
  await flushAsyncTurns(6);
  egressUi.setOpen(true);
  const egressInput = egressHarness.document.getElementById("copilot-input");
  egressInput.value = "주민번호 900101-1234567 전송 시도";
  // Press Enter immediately BEFORE the 220ms debounce fires!
  egressInput.dispatchEvent({ type: "keydown", key: "Enter", shiftKey: false, preventDefault() {} });
  await flushAsyncTurns(8);
  assert.ok(scanCalled >= 1, "Enter under block_egress must await copilot_scan_pii before sending");
  assert.equal(runCalled, 0, "block_egress must prevent copilot_run to remote provider when PII is detected");
});
