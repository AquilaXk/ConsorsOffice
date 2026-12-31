import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { loadPerformParts, loadUiModule } from "./test-support/load-ui-module.mjs";
import { createFakeClock, settle } from "./test-support/fake-clock.mjs";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { REDUCED_MOTION } from "./test-support/copilot-accept.mjs";
import { withoutAtRuleBlocks } from "./test-support/css-rules.mjs";

// PD-534: 3-stage edit playback, AI agent Presence (non-human identity, states, exit animation),
// action-unit MCP-compatible tool registry + pre-apply self-review, and SLIDE/BOARD spatial cursor & camera panning.

const UI = (name) => fileURLToPath(new URL("../crates/consorsoffice-app/ui/" + name, import.meta.url));

function instantTiming() {
  let t = 0;
  return {
    now: () => (t += 1000),
    requestAnimationFrame: (fn) => setImmediate(() => fn(t)),
    cancelAnimationFrame: (id) => clearImmediate(id),
  };
}

function makeTextEl(initialText, tagName = "P") {
  let text = String(initialText ?? "");
  const classes = new Set();
  const textNode = {
    nodeType: 3,
    get data() { return text; },
    set data(v) { text = String(v); },
    cloneNode() { return { nodeType: 3, data: text }; },
  };
  const el = {
    tagName,
    dataset: {},
    classList: {
      contains: (c) => classes.has(c),
      toggle: (c, on) => {
        if (on === undefined ? !classes.has(c) : Boolean(on)) classes.add(c);
        else classes.delete(c);
      },
    },
    get textContent() { return text; },
    set textContent(v) { text = String(v ?? ""); },
    get childNodes() { return text ? [textNode] : []; },
    replaceChildren(...nodes) {
      text = nodes.map((n) => (n && typeof n.data === "string" ? n.data : String(n?.textContent ?? ""))).join("");
    },
    cloneNode() { return { nodeType: 3, data: text }; },
    getBoundingClientRect: () => ({ left: 40, top: 80, width: 240, height: 22, right: 280, bottom: 102 }),
    scrollIntoView() {},
    querySelector: () => null,
    remove() {},
  };
  return el;
}

// ── 1. 3단계 편집 연출 ───────────────────────────────────────────────────────────────

test("splitFirstCodePoint and planThreeStageEdit handle surrogate pairs, empty text, and structural skips", () => {
  const env = {};
  loadUiModule(UI("copilot-typing.js"), env);
  const { splitFirstCodePoint, planThreeStageEdit } = env.__CONSORSOFFICE_COPILOT_TYPING__;

  assert.deepEqual(splitFirstCodePoint("😀안녕"), { first: "😀", firstLen: 2, rest: "안녕" });
  assert.deepEqual(splitFirstCodePoint("가"), { first: "가", firstLen: 1, rest: "" });
  assert.deepEqual(splitFirstCodePoint(""), { first: "", firstLen: 0, rest: "" });

  const normal = planThreeStageEdit("새 문장", { hasExisting: true, structural: false });
  assert.deepEqual(normal, { skipSelection: false, firstChar: "새", firstLength: 1, restText: " 문장" });

  const structural = planThreeStageEdit("제목", { hasExisting: true, structural: true });
  assert.equal(structural.skipSelection, true, "structural edits omit selection highlight");

  const fresh = planThreeStageEdit("새 문단", { hasExisting: false, structural: false });
  assert.equal(fresh.skipSelection, true, "empty/new block omits selection highlight");
});

test("3-stage DOC replacement highlights target, replaces with first code point (no empty flash), then streams remainder", async () => {
  const env = {};
  loadUiModule(UI("copilot-timeline.js"), env);
  loadUiModule(UI("copilot-tool-registry.js"), env);
  loadUiModule(UI("copilot-typing.js"), env);
  loadPerformParts(env);
  loadUiModule(UI("copilot-perform.js"), env);

  const p0 = makeTextEl("기존 문장입니다", "P");
  const events = [];
  const originalDescriptor = Object.getOwnPropertyDescriptor(p0, "textContent");
  Object.defineProperty(p0, "textContent", {
    get: () => originalDescriptor.get.call(p0),
    set: (v) => {
      events.push(["text", String(v)]);
      originalDescriptor.set.call(p0, v);
    },
  });

  const cursor = {
    timing: instantTiming(),
    show() { events.push(["show"]); },
    setStatus(s) { events.push(["status", s]); },
    hide() { events.push(["hide"]); },
    destroy() { events.push(["destroy"]); },
    async exit() { events.push(["exit"]); },
    place(x, y) { events.push(["place", Math.round(x), Math.round(y)]); },
    async moveTo(x, y) { events.push(["move", Math.round(x), Math.round(y)]); return true; },
    async animate(_ms, step) { step(1); return true; },
    press(down) { events.push(["press", down]); },
    setSelection(rects) { events.push(["select", rects.length]); },
    setCaret(rect) { events.push(["caret", rect ? 1 : 0]); },
    setIdle() {},
    interrupt() {},
  };

  const doc = {
    addEventListener() {},
    removeEventListener() {},
    getElementById: (id) => (id === "doc-editor" ? { insertBefore() {} } : null),
    querySelector: () => null,
    querySelectorAll: () => [],
    createElement: (tag) => makeTextEl("", tag.toUpperCase()),
  };

  const performer = env.__CONSORSOFFICE_CREATE_COPILOT_PERFORMER__({
    document: doc,
    docBlocksOf: () => [p0],
    getWorkspacePanels: () => null,
    slideDeckState: [],
    getActiveSlideIndex: () => 0,
    getActiveSheetName: () => "Sheet1",
    getSheetController: () => null,
    blockText: (x) => String(x?.text ?? x),
    isReducedMotion: () => false,
    createCursor: () => cursor,
    createTypist: (opts) => env.__CONSORSOFFICE_COPILOT_TYPING__.createTypist({
      setTimeout: (fn) => { setImmediate(fn); return 1; },
      clearTimeout() {},
      random: () => 0,
      typeSpeed: 1,
      sentencePauseMs: 0,
      ...opts,
    }),
  });

  const ops = [{ op: "doc.replace_paragraphs", replacements: [{ index: 0, text: "😀가나다" }] }];
  const run = performer.perform("DOC", ops);
  const res = await run.done;
  assert.equal(res.completed, true);

  const textWrites = events.filter((e) => e[0] === "text").map((e) => e[1]);
  assert.deepEqual(textWrites, ["😀", "😀가", "😀가나", "😀가나다"], "first code point replaces directly without empty flash, then rest streams char by char");

  const firstSelectIdx = events.findIndex((e) => e[0] === "select" && e[1] > 0);
  const firstTextIdx = events.findIndex((e) => e[0] === "text");
  const clearSelectIdx = events.findIndex((e, idx) => idx > firstSelectIdx && e[0] === "select" && e[1] === 0);
  assert.ok(firstSelectIdx >= 0 && firstSelectIdx < firstTextIdx, "Stage 1 selection highlight occurs before Stage 2 replacement");
  assert.ok(clearSelectIdx > firstSelectIdx && clearSelectIdx < firstTextIdx, "selection clears as Stage 2 replaces with first code point");
  assert.ok(events.some((e) => e[0] === "status" && e[1] === "editing"), "editing presence state is set");
  assert.ok(events.some((e) => e[0] === "exit"), "exit animation runs on normal completion");
});

test("structural DOC change (heading/list/table) skips Stage 1 selection highlight", async () => {
  const env = {};
  loadUiModule(UI("copilot-timeline.js"), env);
  loadUiModule(UI("copilot-tool-registry.js"), env);
  loadUiModule(UI("copilot-typing.js"), env);
  loadPerformParts(env);
  loadUiModule(UI("copilot-perform.js"), env);

  const p0 = makeTextEl("본문 문단", "P");
  const events = [];
  const cursor = {
    timing: instantTiming(),
    show() {},
    setStatus() {},
    hide() {},
    destroy() {},
    async exit() {},
    place() {},
    async moveTo() { return true; },
    async animate(_ms, step) { step(1); return true; },
    press(down) { events.push(["press", down]); },
    setSelection(rects) { events.push(["select", rects.length]); },
    setCaret() {},
    setIdle() {},
    interrupt() {},
  };

  const doc = {
    addEventListener() {},
    removeEventListener() {},
    getElementById: (id) => (id === "doc-editor" ? { insertBefore() {} } : null),
    querySelector: () => null,
    querySelectorAll: () => [],
    createElement: (tag) => makeTextEl("", tag.toUpperCase()),
  };

  const performer = env.__CONSORSOFFICE_CREATE_COPILOT_PERFORMER__({
    document: doc,
    docBlocksOf: () => [p0],
    getWorkspacePanels: () => null,
    slideDeckState: [],
    getActiveSlideIndex: () => 0,
    getActiveSheetName: () => "Sheet1",
    getSheetController: () => null,
    blockText: (x) => String(x?.text ?? x),
    isReducedMotion: () => false,
    createCursor: () => cursor,
    createTypist: (opts) => env.__CONSORSOFFICE_COPILOT_TYPING__.createTypist({
      setTimeout: (fn) => { setImmediate(fn); return 1; },
      clearTimeout() {},
      random: () => 0,
      typeSpeed: 1,
      sentencePauseMs: 0,
      ...opts,
    }),
  });

  const ops = [{ op: "doc.replace_paragraphs", replacements: [{ index: 0, text: "<h2>새 제목</h2>" }] }];
  const targets = performer.collectTargets("DOC", ops);
  assert.equal(targets[0].structural, true, "tag change P -> H2 is classified as structural");

  const res = await performer.perform("DOC", ops).done;
  assert.equal(res.completed, true);
  assert.equal(events.some((e) => e[0] === "select" && e[1] > 0), false, "selection highlight is skipped for structural edits");
  assert.equal(events.some((e) => e[0] === "press" && e[1] === true), false, "drag gesture is skipped for structural edits");
});

test("3-stage doc.replace_span replaces only the matched span without flashing blank and cuts cleanly on mid-edit stop", async () => {
  const env = {};
  loadUiModule(UI("copilot-timeline.js"), env);
  loadUiModule(UI("copilot-tool-registry.js"), env);
  loadUiModule(UI("copilot-typing.js"), env);
  loadPerformParts(env);
  loadUiModule(UI("copilot-perform.js"), env);

  const p0 = makeTextEl("앞부분 옛단어 뒷부분", "P");
  const writes = [];
  const origDesc = Object.getOwnPropertyDescriptor(p0, "textContent");
  Object.defineProperty(p0, "textContent", {
    get: () => origDesc.get.call(p0),
    set: (v) => {
      writes.push(String(v));
      origDesc.set.call(p0, v);
    },
  });

  const cursor = {
    timing: instantTiming(),
    show() {},
    setStatus() {},
    hide() {},
    destroy() {},
    async exit() {},
    place() {},
    async moveTo() { return true; },
    async animate(_ms, step) { step(1); return true; },
    press() {},
    setSelection() {},
    setCaret() {},
    setIdle() {},
    interrupt() {},
  };
  const doc = {
    addEventListener() {},
    removeEventListener() {},
    getElementById: (id) => (id === "doc-editor" ? { insertBefore() {} } : null),
    querySelector: () => null,
    querySelectorAll: () => [],
    createElement: (tag) => makeTextEl("", tag.toUpperCase()),
  };
  let activeRun = null;
  let stepCount = 0;
  const performer = env.__CONSORSOFFICE_CREATE_COPILOT_PERFORMER__({
    document: doc,
    docBlocksOf: () => [p0],
    getWorkspacePanels: () => null,
    slideDeckState: [],
    getActiveSlideIndex: () => 0,
    getActiveSheetName: () => "Sheet1",
    getSheetController: () => null,
    blockText: (x) => String(x?.text ?? x),
    isReducedMotion: () => false,
    createCursor: () => cursor,
    createTypist: (opts) => env.__CONSORSOFFICE_COPILOT_TYPING__.createTypist({
      setTimeout: (fn) => {
        stepCount += 1;
        if (stepCount === 2) activeRun?.stop();
        setImmediate(fn);
        return stepCount;
      },
      clearTimeout() {},
      random: () => 0,
      typeSpeed: 1,
      sentencePauseMs: 0,
      ...opts,
    }),
  });

  const ops = [{ op: "doc.replace_span", index: 0, search: "옛단어", replace: "새문구입니다" }];
  activeRun = performer.perform("DOC", ops);
  const res = await activeRun.done;
  assert.equal(res.interrupted, true);
  assert.equal(writes[0], "앞부분 새 뒷부분", "Stage 2 replaces matched span directly with first char");
  assert.equal(res.operations[0].replace, "새문", "mid-typing stop cuts cleanly after typed prefix");
  assert.equal(p0.textContent, "앞부분 옛단어 뒷부분", "cosmetic edit reverted before final commit");
});

// ── 2. 에이전트 Presence ─────────────────────────────────────────────────────────────

test("agent presence displays 코파일럿 identity, 3 states (읽는 중/고치는 중/검토 중), and animated exit on cursor & pill", async () => {
  const { document } = await createWorkspaceHarness();
  const env = {};
  loadUiModule(UI("copilot-cursor.js"), env);
  loadUiModule(UI("copilot-presence.js"), env);
  const clock = createFakeClock();
  const win = { innerWidth: 1000, innerHeight: 700, setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout };

  const cursor = env.__CONSORSOFFICE_COPILOT_CURSOR__.createCopilotCursor({ document, win, now: clock.now, scheduler: clock });
  const presence = env.__CONSORSOFFICE_COPILOT_PRESENCE__.createCopilotPresence({
    document,
    win,
    isReducedMotion: () => false,
    setTimeoutFn: clock.setTimeout,
    clearTimeoutFn: clock.clearTimeout,
    exitDurationMs: 200,
  });

  const pill = document.getElementById("eo-copilot-presence-pill");
  assert.ok(pill, "presence pill exists in copilot header");
  assert.equal(pill.hidden, true, "hidden when idle");
  assert.equal(pill.dataset.presenceActor, "copilot");

  cursor.show();
  presence.attachCursor(cursor);

  const expectedStates = [
    ["reading", "읽는 중"],
    ["editing", "고치는 중"],
    ["reviewing", "검토 중"],
  ];
  for (const [state, label] of expectedStates) {
    presence.setState(state);
    assert.equal(presence.getState(), state);
    assert.equal(pill.hidden, false);
    assert.equal(pill.dataset.presenceState, state);
    assert.equal(pill.querySelector(".eo-copilot-presence-name").textContent, "코파일럿");
    assert.equal(pill.querySelector(".eo-copilot-presence-state").textContent, label);
    assert.equal(cursor.element.dataset.presenceActor, "copilot");
    assert.equal(cursor.element.dataset.presenceState, state);
    assert.equal(cursor.element.querySelector(".eo-copilot-label").textContent, "코파일럿");
    assert.equal(cursor.element.querySelector(".eo-copilot-status").textContent, label);
    assert.equal(cursor.element.querySelector(".eo-copilot-status").hidden, false);
  }

  // Exit animation on pill and cursor
  const pillExit = presence.exit();
  assert.equal(presence.getState(), "exiting");
  assert.ok(pill.classList.contains("is-exiting"));
  const cursorExit = cursor.exit({ duration: 200, reducedMotion: false });
  assert.ok(cursor.element.classList.contains("is-exiting"));

  clock.drain();
  assert.equal(await pillExit, true);
  assert.equal(await cursorExit, true);
  assert.equal(presence.getState(), "idle");
  assert.equal(pill.hidden, true);
  assert.equal(document.getElementById("eo-copilot-cursor-layer"), null, "cursor layer removed after exit");
  await settle();
});

test("agent presence and cursor exit respect prefers-reduced-motion immediately and cancel cleanly on re-entry", async () => {
  const { document } = await createWorkspaceHarness();
  const env = {};
  loadUiModule(UI("copilot-cursor.js"), env);
  loadUiModule(UI("copilot-presence.js"), env);
  const clock = createFakeClock();
  const win = { innerWidth: 1000, innerHeight: 700, setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout };

  // Reduced motion exits synchronously without scheduling exit frames/timers
  const reducedPresence = env.__CONSORSOFFICE_COPILOT_PRESENCE__.createCopilotPresence({
    document,
    win,
    isReducedMotion: () => true,
    setTimeoutFn: clock.setTimeout,
    clearTimeoutFn: clock.clearTimeout,
    exitDurationMs: 200,
  });
  reducedPresence.setState("editing");
  await reducedPresence.exit();
  assert.equal(reducedPresence.getState(), "idle");
  assert.equal(clock.pending, 0, "no exit timer scheduled under reduced motion");

  const cursor = env.__CONSORSOFFICE_COPILOT_CURSOR__.createCopilotCursor({ document, win, now: clock.now, scheduler: clock });
  cursor.show();
  await cursor.exit({ duration: 200, reducedMotion: true });
  assert.equal(document.getElementById("eo-copilot-cursor-layer"), null);
  assert.equal(clock.pending, 0, "no cursor animation frames under reduced motion");

  // Re-entering an active state during exit cancels the pending exit
  const activePresence = env.__CONSORSOFFICE_COPILOT_PRESENCE__.createCopilotPresence({
    document,
    win,
    isReducedMotion: () => false,
    setTimeoutFn: clock.setTimeout,
    clearTimeoutFn: clock.clearTimeout,
    exitDurationMs: 200,
  });
  activePresence.setState("reading");
  const exiting = activePresence.exit();
  assert.equal(activePresence.getState(), "exiting");
  activePresence.setState("editing");
  assert.equal(await exiting, false, "interrupted exit resolves false");
  clock.drain();
  assert.equal(activePresence.getState(), "editing", "stays in new active state after old exit timer cleared");
});

// ── 3. 액션 단위 도구 레지스트리 + Review + MCP 공유 형식 ───────────────────────────

test("action-unit tool registry exports MCP tools/list, supports alias/canonical callTool, and fails closed on invalid input", async () => {
  const env = {};
  loadUiModule(UI("copilot-tool-registry.js"), env);
  const api = env.__CONSORSOFFICE_COPILOT_TOOL_REGISTRY__;

  const seen = [];
  const registry = api.createDefaultToolRegistry({
    "doc.read_blocks": async (args) => {
      seen.push(args);
      return { totalParagraphs: 2, lines: ["[0] 가", "[1] 나"] };
    },
  });

  // MCP tools/list shape & deterministic ordering
  const mcpAll = registry.toMcpToolList();
  assert.ok(Array.isArray(mcpAll.tools) && mcpAll.tools.length >= 20);
  const names = mcpAll.tools.map((t) => t.name);
  const sorted = [...names].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  assert.deepEqual(names, sorted, "MCP tools/list is deterministically sorted");
  for (const tool of mcpAll.tools) {
    assert.equal(typeof tool.name, "string");
    assert.equal(typeof tool.description, "string");
    assert.equal(tool.inputSchema.type, "object");
    assert.equal(typeof tool.annotations.readOnlyHint, "boolean");
  }

  // Category & module filters
  const reviewTools = registry.toMcpToolList({ category: "review" }).tools;
  assert.deepEqual(reviewTools.map((t) => t.name), ["copilot.review_edits"]);
  const boardEditTools = registry.toMcpToolList({ module: "BOARD", category: "edit" }).tools;
  assert.deepEqual(boardEditTools.map((t) => t.name), ["board.add_graph", "board.delete_node", "board.update_node"]);

  // Canonical & legacy alias dispatch
  const r1 = await registry.callTool("doc.read_blocks", { startIndex: 0, endIndex: 1 });
  assert.equal(r1.isError, false);
  assert.equal(r1.structuredContent.totalParagraphs, 2);
  const r2 = await registry.callTool("read_doc_blocks", { startIndex: 1, endIndex: 1 });
  assert.equal(r2.isError, false);
  assert.equal(seen.length, 2);

  // Fail-closed schema validation
  const badType = await registry.callTool("doc.read_blocks", { startIndex: -1 });
  assert.equal(badType.isError, true);
  const badMissing = registry.validateArgs("doc.replace_span", { index: 0 });
  assert.equal(badMissing.ok, false);
  assert.ok(badMissing.errors.length >= 2);
  const unknown = await registry.callTool("nonexistent.tool", {});
  assert.equal(unknown.isError, true);

  // Structural classification
  assert.equal(registry.isStructuralOperation({ op: "doc.replace_span", index: 0, search: "a", replace: "b" }), false);
  assert.equal(registry.isStructuralOperation({ op: "doc.replace_paragraphs", replacements: [{ index: 0, text: "<h1>제목</h1>" }] }), true);
  assert.equal(registry.isStructuralOperation({ op: "sheet.format", range: "A1:B1", bold: true }), true);
  assert.equal(registry.isStructuralOperation({ op: "slide.update", index: 0, layout: "blank" }), true);
});

test("pre-apply Review stage runs inside agent loop, triggers self-correction on invalid action, and emits reviewing presence", async () => {
  const env = {};
  loadUiModule(UI("copilot-text.js"), env);
  loadUiModule(UI("copilot-step-labels.js"), env);
  loadUiModule(UI("copilot-context-compact.js"), env);
  loadUiModule(UI("copilot-tool-registry.js"), env);
  loadUiModule(UI("copilot-agent-loop.js"), env);

  const registry = env.__CONSORSOFFICE_COPILOT_TOOL_REGISTRY__.createDefaultToolRegistry();
  const presenceLog = [];
  const toolSteps = [];
  let attempt = 0;

  const loop = env.__CONSORSOFFICE_CREATE_COPILOT_AGENT_LOOP__({
    invokeIpc: async (_cmd, payload) => {
      attempt += 1;
      const req = JSON.parse(payload);
      if (attempt === 1) {
        // First turn returns an invalid BOARD node with out-of-range coordinate
        return {
          status: "ok",
          reply: "노드를 배치합니다.",
          operations: [{ op: "board.add_graph", nodes: [{ id: "a", text: "오류", x: 9999999, y: 10 }] }],
        };
      }
      assert.ok(Array.isArray(req.loopSteps) && req.loopSteps.length >= 2, "review feedback fed back to model");
      return {
        status: "ok",
        reply: "좌표를 수정해 배치합니다.",
        operations: [{ op: "board.add_graph", nodes: [{ id: "a", text: "정상", x: 120, y: 120 }] }],
      };
    },
    canStreamIpc: () => false,
    streamApi: null,
    copilotActions: {
      getToolRegistry: () => registry,
      normalizeOperations: (_m, ops) => ops,
      dryRunVerifyOperations: async () => ({ ok: true, issues: [] }),
      executeReadTool: async () => ({}),
    },
  });

  const res = await loop.runAgentTurn({
    baseReq: { action: "copilot_run", requestId: "r1", mode: "edit", module: "BOARD", prompt: "배치", history: [] },
    newSubRequestId: (i) => `r1-s${i}`,
    isCancelled: () => false,
    onToolStep: (label) => toolSteps.push(label),
    onPresenceState: (s) => presenceLog.push(s),
  });

  assert.equal(attempt, 2, "self-review caught invalid coordinate and retried");
  assert.equal(res.review.ok, true);
  assert.equal(res.review.stage, "review");
  assert.equal(res.review.checkedCount, 1);
  assert.ok(presenceLog.includes("reading") && presenceLog.includes("reviewing"));
  assert.ok(toolSteps.includes("변경 사항 자체 검토"));
});

// ── 4. SLIDE / BOARD 공간 커서 및 화면 이동 ───────────────────────────────────────────

test("BOARD spatial viewport helper skips pan when visible and centers off-screen elements smoothly", async () => {
  const env = {};
  loadUiModule(UI("copilot-spatial.js"), env);
  const spatial = env.__CONSORSOFFICE_COPILOT_SPATIAL__;

  // Already comfortably inside viewport -> no pan needed
  const inside = spatial.computeBoardFocusViewport(
    { panX: 0, panY: 0, zoom: 100 },
    { x: 120, y: 120, w: 160, h: 80 },
    { width: 800, height: 600 },
  );
  assert.equal(inside.needed, false);

  // Far off-screen element -> pans camera to center it
  const off = spatial.computeBoardFocusViewport(
    { panX: 0, panY: 0, zoom: 100 },
    { x: 1600, y: 1200, w: 200, h: 100 },
    { width: 800, height: 600 },
  );
  assert.equal(off.needed, true);
  const screenAfter = spatial.worldRectToScreen({ x: 1600, y: 1200, w: 200, h: 100 }, off.viewport, { left: 0, top: 0, width: 800, height: 600 });
  assert.ok(Math.abs((screenAfter.left + screenAfter.width / 2) - 400) < 2, "centered horizontally");
  assert.ok(Math.abs((screenAfter.top + screenAfter.height / 2) - 300) < 2, "centered vertically");

  // Animated panBoardToBounds updates studio viewport and calls applyViewportTransform
  const state = { viewport: { panX: 0, panY: 0, zoom: 100 } };
  let transformCalls = 0;
  const studio = {
    _styleHooks: {
      getMutableState: () => state,
      applyViewportTransform: () => { transformCalls += 1; },
    },
  };
  const animatedSteps = [];
  const fakeCursor = {
    animate: async (_ms, step) => {
      for (const k of [0.25, 0.5, 1]) {
        step(k);
        animatedSteps.push({ ...state.viewport });
      }
      return true;
    },
  };
  const panned = await spatial.panBoardToBounds(studio, { x: 1600, y: 1200, w: 200, h: 100 }, {
    canvasRect: { left: 0, top: 0, width: 800, height: 600 },
    cursor: fakeCursor,
    reducedMotion: false,
  });
  assert.equal(panned, true);
  assert.equal(transformCalls, 3);
  assert.equal(animatedSteps.length, 3);
  assert.equal(state.viewport.panX, off.viewport.panX);
  assert.equal(state.viewport.panY, off.viewport.panY);

  // Reduced motion snaps in a single step without cursor.animate
  state.viewport = { panX: 0, panY: 0, zoom: 100 };
  let animateCalled = false;
  await spatial.panBoardToBounds(studio, { x: 1600, y: 1200, w: 200, h: 100 }, {
    canvasRect: { left: 0, top: 0, width: 800, height: 600 },
    cursor: { animate: async () => { animateCalled = true; } },
    reducedMotion: true,
  });
  assert.equal(animateCalled, false, "reduced motion snaps without animating");
  assert.equal(state.viewport.panX, off.viewport.panX);
});

test("SLIDE focusSlideArea scrolls scrollable stage container toward off-screen element bounds", async () => {
  const env = {};
  loadUiModule(UI("copilot-spatial.js"), env);
  const spatial = env.__CONSORSOFFICE_COPILOT_SPATIAL__;

  const scrollContainer = {
    id: "pane-slide",
    scrollWidth: 1600,
    clientWidth: 800,
    scrollHeight: 1200,
    clientHeight: 600,
    scrollLeft: 0,
    scrollTop: 0,
    getBoundingClientRect: () => ({ left: 100, top: 50, width: 800, height: 600 }),
    parentElement: null,
  };
  const stageEl = { parentElement: scrollContainer };

  const moved = await spatial.focusSlideArea(stageEl, { left: 1100, top: 750, width: 200, height: 100 }, {
    cursor: { animate: async (_ms, step) => { step(1); return true; } },
    reducedMotion: false,
  });
  assert.equal(moved, true);
  assert.ok(scrollContainer.scrollLeft > 0, "scrolled horizontally toward element");
  assert.ok(scrollContainer.scrollTop > 0, "scrolled vertically toward element");
});

test("workspace integration: copilot presence transitions cleanly through draft keep/discard without colliding with undo", async () => {
  const harness = await createWorkspaceHarness({
    search: "?module=DOC&win=w-pd528-int",
    matchMedia: REDUCED_MOTION,
    testIpc: async (command, payload) => {
      if (command === "run_smart_assistant") {
        const parsed = JSON.parse(payload);
        if (parsed.action === "copilot_run") {
          return {
            status: "ok",
            mode: "edit",
            reply: "새 문단을 추가했습니다.",
            operations: [{ op: "doc.append", blocks: [{ text: "PD-528 초안 문단" }] }],
            locations: [],
          };
        }
      }
      const cat = harness.sandbox.__CONSORSOFFICE_RIBBON_CATALOG__;
      const offline = harness.sandbox.__CONSORSOFFICE_CREATE_OFFLINE_RPC__({
        getActiveModule: () => "DOC",
        ribbonCategoryTools: cat.RIBBON_CATEGORY_TOOLS,
        ribbonStyleLabels: cat.RIBBON_STYLE_LABELS,
        contextualToolBadges: cat.CONTEXTUAL_TOOL_BADGES,
        moduleSpecs: cat.MODULE_SPECS,
        localRibbonState: cat.createDefaultRibbonState(),
      });
      return offline[command](payload);
    },
  });
  const { document, userClick } = harness;
  await flushAsyncTurns(10);
  userClick(document.getElementById("btn-copilot-toggle"));
  userClick(document.getElementById("btn-copilot-model"));
  const ollama = Array.from(document.getElementById("copilot-model-menu").querySelectorAll('button[role="menuitemradio"]')).find((b) => b.dataset.quickKind === "ollama");
  userClick(ollama);
  await flushAsyncTurns(6);

  const input = document.getElementById("copilot-input");
  input.value = "문단 추가해 주세요";
  input.dispatchEvent({ type: "input", target: input });
  userClick(document.getElementById("btn-copilot-send"));
  await flushAsyncTurns(20);

  assert.match(document.getElementById("doc-editor").textContent, /PD-528 초안 문단/);
  const pill = document.getElementById("eo-copilot-presence-pill");
  assert.equal(pill.hidden, true, "presence returned to idle after draft settled under reduced motion");

  // Discard (되돌리기) cleanly reverts the draft
  const discardBtn = Array.from(document.querySelectorAll('#copilot-thread [data-copilot-action="discard"]'))[0];
  assert.ok(discardBtn, "discard button available for draft");
  userClick(discardBtn);
  await flushAsyncTurns(12);
  assert.doesNotMatch(document.getElementById("doc-editor").textContent, /PD-528 초안 문단/);
  assert.equal(pill.hidden, true, "presence stays idle after discard");

  // Bound edit tools execute end-to-end via MCP tools/call on the shared workspace tool registry
  const registry = harness.host.__CONSORSOFFICE_COPILOT_TOOL_REGISTRY__?.getActiveRegistry?.();
  assert.ok(registry, "workspace exposes shared MCP tool registry");
  const mcpEditRes = await registry.callTool("doc.append", { blocks: [{ text: "MCP 도구 직접 삽입" }] }, { mod: "DOC" });
  assert.equal(mcpEditRes.isError, false, "bound edit tool executes through callTool");
  assert.match(document.getElementById("doc-editor").textContent, /MCP 도구 직접 삽입/);
});

// ── 5. 엣지 케이스·회귀 방지 (Presence 고착, 커서 재진입, 악의적 중첩, HWP/SLIDE/BOARD) ──

test("presence exits cleanly on stale, empty, and error review paths without getting stuck", async () => {
  const env = {};
  loadUiModule(UI("copilot-edit-mode.js"), env);
  const editMode = env.__CONSORSOFFICE_COPILOT_EDIT_MODE__;

  const exitCalls = [];
  let running = false;
  let fresh = false;
  let shouldThrow = false;

  const ctrl = editMode.createChangeReviewController({
    copilotActions: {
      clearPreview() {},
      fingerprint: () => "fp-1",
      verifyFingerprintAsync: async () => fresh,
      applyOperationsAnimated: async () => {
        if (shouldThrow) throw new Error("적용 오류");
        return { applied: true, locations: [], interrupted: false };
      },
      insertBelowOperations: (_m, ops) => ops,
    },
    isBusy: () => running,
    setRunning: (next) => { running = Boolean(next); },
    getActiveRunToken: () => 1,
    scrollControl: { isAtBottom: () => true },
    renderThread() {},
    syncComposerControls() {},
    setStatusFeedback() {},
    panelExtras: { clearQueue() {}, drainQueued() {} },
    runTurn() {},
    onPresenceState() {},
    onPresenceExit: (opts) => exitCalls.push(opts || {}),
  });

  // Case 1: Stale document (!freshOk) must exit presence immediately
  const staleMsg = {
    id: "m1",
    change: {
      state: "pending",
      mod: "DOC",
      operations: [{ op: "doc.replace_span", index: 0, search: "a", replace: "b" }],
      changes: { entries: [{ status: "pending", op: { op: "doc.replace_span", index: 0, search: "a", replace: "b" } }] },
      fingerprint: "fp-1",
    },
  };
  await ctrl.reviewHandlers.accept(staleMsg);
  assert.equal(staleMsg.change.state, "stale");
  assert.equal(exitCalls.length, 1);
  assert.equal(exitCalls[0].immediate, true);

  // Case 2: Empty pending ops must exit presence
  const emptyMsg = {
    id: "m2",
    change: { state: "pending", mod: "DOC", operations: [], changes: { entries: [] }, fingerprint: "fp-1" },
  };
  await ctrl.reviewHandlers.accept(emptyMsg);
  assert.equal(exitCalls.length, 2);

  // Case 3: Error during apply must exit presence immediately
  fresh = true;
  shouldThrow = true;
  const errMsg = {
    id: "m3",
    change: {
      state: "pending",
      mod: "DOC",
      operations: [{ op: "doc.replace_span", index: 0, search: "a", replace: "b" }],
      changes: { entries: [{ status: "pending", op: { op: "doc.replace_span", index: 0, search: "a", replace: "b" } }] },
      fingerprint: "fp-1",
    },
  };
  await ctrl.reviewHandlers.accept(errMsg);
  assert.equal(errMsg.error, true);
  assert.equal(exitCalls.length, 3);
  assert.equal(exitCalls[2].immediate, true);
});

test("cursor hide resets status in sync and cancelling exit mid-tween via moveTo keeps cursor mounted", async () => {
  const { document } = await createWorkspaceHarness();
  const env = {};
  loadUiModule(UI("copilot-cursor.js"), env);
  const clock = createFakeClock();
  const win = { innerWidth: 1000, innerHeight: 700, setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout };

  const cursor = env.__CONSORSOFFICE_COPILOT_CURSOR__.createCopilotCursor({ document, win, now: clock.now, scheduler: clock });
  cursor.show();
  cursor.setStatus("editing");
  assert.equal(cursor.status, "editing");

  // Hide resets status and badge consistently
  cursor.hide();
  assert.equal(cursor.status, null);
  assert.equal(cursor.element.dataset.presenceState, "idle");
  assert.equal(cursor.element.querySelector(".eo-copilot-status").textContent, "");
  assert.equal(cursor.element.querySelector(".eo-copilot-status").hidden, true);

  // Mid-tween exit interrupted by moveTo must NOT remove/destroy the cursor layer
  cursor.show();
  cursor.setStatus("reading");
  const exitPromise = cursor.exit({ duration: 200, reducedMotion: false });
  assert.ok(cursor.element.classList.contains("is-exiting"));
  const movePromise = cursor.moveTo(220, 180, { duration: 100 });
  assert.equal(await exitPromise, false, "interrupted exit resolves false");
  clock.drain();
  assert.equal(await movePromise, true, "new move finishes cleanly");
  assert.equal(document.getElementById("eo-copilot-cursor-layer"), cursor.element, "cursor layer stays mounted");
  assert.equal(cursor.element.hidden, false);
  assert.equal(cursor.element.classList.contains("is-exiting"), false);
  cursor.destroy();
});

test("tool registry fails closed on excessive nesting depth, circular objects, and accepts sheet.note cell alias", async () => {
  const env = {};
  loadUiModule(UI("copilot-tool-registry.js"), env);
  const registry = env.__CONSORSOFFICE_COPILOT_TOOL_REGISTRY__.createDefaultToolRegistry();

  // Deeply nested object exceeding MAX_SCHEMA_DEPTH (6) must fail closed
  let deep = { leaf: "x" };
  for (let i = 0; i < 10; i += 1) deep = { child: deep };
  const deepRes = await registry.callTool("doc.append", { blocks: [deep] });
  assert.equal(deepRes.isError, true, "deeply nested payload rejected fail-closed");
  assert.match(deepRes.content[0].text, /중첩 깊이/);

  // Circular reference must fail closed without throwing
  const cyclic = { name: "cycle" };
  cyclic.self = cyclic;
  const cyclicRes = await registry.callTool("doc.append", { blocks: [cyclic] });
  assert.equal(cyclicRes.isError, true, "circular input rejected fail-closed");
  assert.match(cyclicRes.content[0].text, /순환 참조/);

  // sheet.note accepts cell alias (matching copilot-sheet-ops.js) and rejects missing coord/cell
  const noteWithCell = await registry.reviewOperations("SHEET", [{ op: "sheet.note", cell: "B2", text: "메모" }]);
  assert.equal(noteWithCell.ok, true, "sheet.note accepts cell alias");
  const noteMissing = await registry.reviewOperations("SHEET", [{ op: "sheet.note", text: "메모" }]);
  assert.equal(noteMissing.ok, false, "sheet.note without coord or cell fails review");

  // sheet.write with empty cells fails review
  const emptyWrite = await registry.reviewOperations("SHEET", [{ op: "sheet.write", cells: [] }]);
  assert.equal(emptyWrite.ok, false, "empty sheet.write cells fails review");
});

test("embedded HWP real-mode typing replaces existing span directly with first code point (no blank flash)", async () => {
  const env = {};
  loadUiModule(UI("copilot-timeline.js"), env);
  loadUiModule(UI("copilot-typing.js"), env);
  loadUiModule(UI("copilot-actuator.js"), env);
  loadUiModule(UI("copilot-real.js"), env);

  const previewCalls = [];
  const fakeWin = {
    matchMedia: () => ({ matches: false }),
    setTimeout: (fn) => { setImmediate(fn); return 1; },
    clearTimeout() {},
  };
  const fakeDoc = {
    addEventListener() {},
    removeEventListener() {},
    getElementById: () => null,
    activeElement: null,
  };
  const cursor = {
    timing: instantTiming(),
    show() {},
    setStatus() {},
    hide() {},
    destroy() {},
    async exit() {},
    place() {},
    async moveTo() { return true; },
    async animate(_ms, step) { step(1); return true; },
    press() {},
    setSelection() {},
    setCaret() {},
    setIdle() {},
    interrupt() {},
  };

  const runner = env.__CONSORSOFFICE_COPILOT_REAL__.createRealRunner({
    document: fakeDoc,
    win: fakeWin,
    createCursor: () => cursor,
    createTypist: env.__CONSORSOFFICE_COPILOT_TYPING__.createTypist,
    captureSnapshot: () => ({}),
    restoreSnapshot: async () => {},
    planners: {
      HWP: {
        supports: () => 1,
        plan: () => ({
          steps: [{
            act: "hwp",
            label: "문단 1",
            index: 0,
            typingQueue: [{
              index: 0,
              charOffset: 0,
              deleteCount: 3,
              originalSlice: "옛문구",
              text: "😀가나",
              expectedDocumentGeneration: 1,
            }],
            getFrame: () => ({ getBoundingClientRect: () => ({ left: 0, top: 0, width: 600, height: 400, right: 600, bottom: 400 }) }),
            getRect: async () => ({ left: 20, top: 20, width: 120, height: 20 }),
            previewText: async (params) => {
              previewCalls.push(params);
              return { appliedLength: Array.from(params.text).length, caret: { left: 40, top: 20, height: 20 } };
            },
            run: async () => ({ applied: true }),
          }],
          locations: [{ module: "HWP", label: "문단 1", paragraphIndex: 0 }],
        }),
      },
    },
  });

  const res = await runner.run("HWP", [{ op: "doc.replace_span", index: 0, search: "옛문구", replace: "😀가나" }]).done;
  assert.equal(res.completed, 1);
  // First previewText replaces deleted span directly with first code point "😀" — never ""!
  assert.equal(previewCalls[0].deleteCount, 3);
  assert.equal(previewCalls[0].text, "😀", "Stage 2 replaces directly with first code point, no blank flash");
  assert.equal(previewCalls[1].deleteCount, 0);
  assert.equal(previewCalls[1].text, "가");
  assert.equal(previewCalls[2].text, "나");
});

test("doc-range skips selection when any block in the range is structural, and BOARD real planner pans before dragging", () => {
  const env = {};
  loadUiModule(UI("copilot-timeline.js"), env);
  loadUiModule(UI("copilot-tool-registry.js"), env);
  loadUiModule(UI("copilot-typing.js"), env);
  loadUiModule(UI("copilot-spatial.js"), env);
  loadPerformParts(env);
  loadUiModule(UI("copilot-perform.js"), env);
  loadUiModule(UI("copilot-real-ext.js"), env);

  const p0 = makeTextEl("첫 문단", "P");
  const p1 = makeTextEl("둘째 문단", "P");
  const performer = env.__CONSORSOFFICE_CREATE_COPILOT_PERFORMER__({
    document: { getElementById: () => null },
    docBlocksOf: () => [p0, p1],
    getWorkspacePanels: () => null,
    slideDeckState: [],
    getActiveSlideIndex: () => 0,
    getActiveSheetName: () => "Sheet1",
    getSheetController: () => null,
    blockText: (x) => String(x?.text ?? x),
    isReducedMotion: () => false,
    createCursor: () => null,
    createTypist: () => null,
  });

  const rangeTargets = performer.collectTargets("DOC", [{
    op: "doc.replace_paragraphs",
    startIndex: 0,
    endIndex: 1,
    blocks: [{ text: "본문" }, { heading: 2, text: "새 소제목" }],
  }]);
  assert.equal(rangeTargets[0].structural, true, "entry 0 inherits range structural flag when a later block is a heading");

  // BOARD real-UI planner pans BEFORE move drag using unionBounds
  const boardPlanner = env.__CONSORSOFFICE_COPILOT_REAL_EXT__.createBoardPlanner({
    document: { querySelector: () => null, querySelectorAll: () => [] },
    boardApi: {
      existing: () => [],
      frames: () => [{ x: 1800, y: 1200, w: 164, h: 84 }],
    },
  });
  const plan = boardPlanner.plan({ op: "board.add_graph", nodes: [{ id: "n1", text: "목표" }] });
  const firstPanIdx = plan.steps.findIndex((s) => s.act === "pan");
  const firstDragIdx = plan.steps.findIndex((s) => s.act === "drag");
  assert.ok(firstPanIdx >= 0 && firstDragIdx > firstPanIdx, "BOARD real-UI plan pans into view before move drag");

  // Spatial helper edge cases: non-finite bounds rejected safely, scroll focus clamps to maxScroll
  const spatial = env.__CONSORSOFFICE_COPILOT_SPATIAL__;
  assert.equal(spatial.computeBoardFocusViewport({ panX: 0, panY: 0, zoom: 100 }, { x: Number.NaN, y: 0, w: 100, h: 50 }, { width: 800, height: 600 }).needed, false);
  const clamped = spatial.computeScrollFocus(
    { left: 0, top: 0, width: 800, height: 600 },
    { left: 200, top: 200 },
    { left: 900, top: 700, width: 100, height: 100 },
    { maxLeft: 200, maxTop: 200 },
  );
  assert.equal(clamped.needed, false, "already at max scroll edge -> no redundant pan animation");
});

test("SLIDE writeNotes and text-only object update perform 3-stage edit without blank flash or redundant move drag", async () => {
  const env = {};
  loadUiModule(UI("copilot-timeline.js"), env);
  loadUiModule(UI("copilot-tool-registry.js"), env);
  loadUiModule(UI("copilot-typing.js"), env);
  loadUiModule(UI("copilot-spatial.js"), env);
  loadPerformParts(env);
  loadUiModule(UI("copilot-perform.js"), env);

  const noteWrites = [];
  let noteVal = "기존 노트";
  const notesInput = {
    get value() { return noteVal; },
    set value(v) { noteWrites.push(String(v)); noteVal = String(v); },
    getBoundingClientRect: () => ({ left: 20, top: 500, width: 300, height: 40, right: 320, bottom: 540 }),
  };

  const textWrites = [];
  const shapeTextNode = makeTextEl("옛 글", "DIV");
  const origDesc = Object.getOwnPropertyDescriptor(shapeTextNode, "textContent");
  Object.defineProperty(shapeTextNode, "textContent", {
    get: () => origDesc.get.call(shapeTextNode),
    set: (v) => { textWrites.push(String(v)); origDesc.set.call(shapeTextNode, v); },
  });

  const existingCard = {
    dataset: { elementId: "el-1" },
    classList: { contains: () => false, toggle() {} },
    querySelector: (sel) => (sel === ".slide-el-textbox" ? shapeTextNode : null),
    remove() {},
  };
  const canvasLayer = {
    children: [existingCard],
    appendChild(c) { this.children.push(c); },
  };
  const stageBox = {
    dataset: {},
    parentElement: null,
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 960, height: 540, right: 960, bottom: 540 }),
  };
  const byIdMap = {
    "slide-presenter-notes": notesInput,
    "slide-canvas-layer": canvasLayer,
    "slide-stage-box": stageBox,
  };
  env.__CONSORSOFFICE_SLIDE_CANVAS_CODEC__ = {
    stageSizeOf: () => ({ w: 960, h: 540 }),
    normalizeLayout: (x) => String(x || "blank"),
    normalizeTransition: (x) => String(x || "none"),
    normalizeSlideElement: (raw, _aspect, id) => ({ id: raw.id || id, kind: raw.kind || "textbox", x: raw.x ?? 40, y: raw.y ?? 40, w: raw.w ?? 200, h: raw.h ?? 80, text: String(raw.text ?? "") }),
    buildElementDom: (_doc, el) => {
      shapeTextNode.textContent = el.text || "";
      textWrites.length = 0;
      return {
        dataset: { elementId: el.id },
        classList: { contains: () => false, toggle() {} },
        querySelector: (sel) => (sel === ".slide-el-textbox" ? shapeTextNode : null),
        remove() {},
      };
    },
    positionElementDom() {},
  };

  let gestureCount = 0;
  const cursor = {
    timing: instantTiming(),
    show() {},
    setStatus() {},
    hide() {},
    destroy() {},
    async exit() {},
    place() {},
    async moveTo() { return true; },
    async animate(_ms, step) { gestureCount += 1; step(1); return true; },
    press() {},
    setSelection() {},
    setCaret() {},
    setIdle() {},
    interrupt() {},
  };

  const deck = [{
    aspect: "16:9",
    title: "제목",
    lower: "",
    notes: "기존 노트",
    elements: [{ id: "el-1", kind: "textbox", x: 40, y: 40, w: 200, h: 80, text: "옛 글" }],
  }];

  const performer = env.__CONSORSOFFICE_CREATE_COPILOT_PERFORMER__({
    document: {
      addEventListener() {},
      removeEventListener() {},
      getElementById: (id) => byIdMap[id] || null,
      querySelector: () => null,
      querySelectorAll: () => [],
      createElement: (tag) => makeTextEl("", tag.toUpperCase()),
    },
    docBlocksOf: () => [],
    getWorkspacePanels: () => null,
    slideDeckState: deck,
    getActiveSlideIndex: () => 0,
    getActiveSheetName: () => "Sheet1",
    getSheetController: () => null,
    blockText: (x) => String(x?.text ?? x),
    isReducedMotion: () => false,
    createCursor: () => cursor,
    createTypist: (opts) => env.__CONSORSOFFICE_COPILOT_TYPING__.createTypist({
      setTimeout: (fn) => { setImmediate(fn); return 1; },
      clearTimeout() {},
      random: () => 0,
      typeSpeed: 1,
      sentencePauseMs: 0,
      ...opts,
    }),
  });

  const ops = [{
    op: "slide.update",
    index: 0,
    notes: "새노트",
    elements: [{ id: "el-1", kind: "textbox", x: 40, y: 40, w: 200, h: 80, text: "새글자" }],
  }];
  const res = await performer.perform("SLIDE", ops).done;
  assert.equal(res.completed, true);
  // Notes replaced directly with first char "새" (never flashed "")
  assert.deepEqual(noteWrites.slice(0, 3), ["새", "새노", "새노트"], "writeNotes uses 3-stage without blank flash");
  // Text-only textbox update replaced directly with first char "새" (never flashed "") and ran only 1 drag gesture (Stage 1 selection, no redundant move drag!)
  assert.deepEqual(textWrites, ["새", "새글", "새글자"], "slide object text update uses 3-stage without blank flash");
  assert.equal(gestureCount, 1, "text-only slide object update skips redundant 480ms move drag");
});

test("in-place heading text replacement preserves 3-stage selection, while doc-range replacement avoids blank glide gap", async () => {
  const env = {};
  loadUiModule(UI("copilot-timeline.js"), env);
  loadUiModule(UI("copilot-tool-registry.js"), env);
  loadUiModule(UI("copilot-typing.js"), env);
  loadPerformParts(env);
  loadUiModule(UI("copilot-perform.js"), env);

  const h2 = makeTextEl("옛 제목", "H2");
  const p0 = makeTextEl("옛 첫 문단", "P");
  const events = [];
  const created = [];
  const cursor = {
    timing: instantTiming(),
    show() {},
    setStatus() {},
    hide() {},
    destroy() {},
    async exit() {},
    place() {},
    async moveTo(x, y) { events.push(["move", Math.round(x), Math.round(y)]); return true; },
    async animate(_ms, step) { step(1); return true; },
    press() {},
    setSelection(rects) { events.push(["select", rects.length]); },
    setCaret() {},
    setIdle() {},
    interrupt() {},
  };
  const editor = {
    insertBefore(el) { created.push(el); },
  };
  let blocks = [h2];
  const performer = env.__CONSORSOFFICE_CREATE_COPILOT_PERFORMER__({
    document: {
      addEventListener() {},
      removeEventListener() {},
      getElementById: (id) => (id === "doc-editor" ? editor : null),
      querySelector: () => null,
      querySelectorAll: () => [],
      createElement: (tag) => {
        const el = makeTextEl("", tag.toUpperCase());
        const orig = Object.getOwnPropertyDescriptor(el, "textContent");
        Object.defineProperty(el, "textContent", {
          get: () => orig.get.call(el),
          set: (v) => { events.push(["new-text", String(v)]); orig.set.call(el, v); },
        });
        return el;
      },
    },
    docBlocksOf: () => blocks,
    getWorkspacePanels: () => null,
    slideDeckState: [],
    getActiveSlideIndex: () => 0,
    getActiveSheetName: () => "Sheet1",
    getSheetController: () => null,
    blockText: (x) => String(x?.text ?? x),
    isReducedMotion: () => false,
    createCursor: () => cursor,
    createTypist: (opts) => env.__CONSORSOFFICE_COPILOT_TYPING__.createTypist({
      setTimeout: (fn) => { setImmediate(fn); return 1; },
      clearTimeout() {},
      random: () => 0,
      typeSpeed: 1,
      sentencePauseMs: 0,
      ...opts,
    }),
  });

  // In-place replacements[] on existing H2 keeps H2 tag -> NOT structural, runs Stage 1 selection
  const inPlaceTargets = performer.collectTargets("DOC", [{ op: "doc.replace_paragraphs", replacements: [{ index: 0, text: "새 제목" }] }]);
  assert.equal(inPlaceTargets[0].structural, false, "plain-text replacement inside existing H2 is a text edit, not a tag change");
  // Range replacement of H2 with plain text destroys H2 -> P -> IS structural
  const rangeOnH2 = performer.collectTargets("DOC", [{ op: "doc.replace_paragraphs", startIndex: 0, endIndex: 0, blocks: ["평문"] }]);
  assert.equal(rangeOnH2[0].structural, true, "range replacement changing H2 -> P is structural");

  // Range replacement on P -> P: no extra moveTo glide between clearing selection/hiding old and writing first char
  blocks = [p0];
  events.length = 0;
  const res = await performer.perform("DOC", [{ op: "doc.replace_paragraphs", startIndex: 0, endIndex: 0, blocks: ["새문단"] }]).done;
  assert.equal(res.completed, true);
  const firstNewTextIdx = events.findIndex((e) => e[0] === "new-text");
  const clearSelectIdx = events.findIndex((e) => e[0] === "select" && e[1] === 0);
  const movesBetween = events.slice(clearSelectIdx + 1, firstNewTextIdx).filter((e) => e[0] === "move");
  assert.equal(movesBetween.length, 0, "no blank-gap glideTo between hiding old range and writing first char");
  assert.equal(events[firstNewTextIdx][1], "새", "Stage 2 writes first char immediately");
});

test("embedded HWP real-mode skips Stage 1 selection highlight for structural edits and appends", async () => {
  const env = {};
  loadUiModule(UI("copilot-timeline.js"), env);
  loadUiModule(UI("copilot-tool-registry.js"), env);
  loadUiModule(UI("copilot-typing.js"), env);
  loadUiModule(UI("copilot-actuator.js"), env);
  loadUiModule(UI("copilot-real.js"), env);
  loadUiModule(UI("copilot-real-turn.js"), env);

  const selectionCounts = [];
  const fakeWin = {
    matchMedia: () => ({ matches: false }),
    setTimeout: (fn) => { setImmediate(fn); return 1; },
    clearTimeout() {},
  };
  const fakeDoc = { addEventListener() {}, removeEventListener() {}, getElementById: () => null, activeElement: null };
  const cursor = {
    timing: instantTiming(),
    show() {},
    setStatus() {},
    hide() {},
    destroy() {},
    async exit() {},
    place() {},
    async moveTo() { return true; },
    async animate(_ms, step) { step(1); return true; },
    press() {},
    setSelection(rects) { selectionCounts.push(rects.length); },
    setCaret() {},
    setIdle() {},
    interrupt() {},
  };

  const planner = env.__CONSORSOFFICE_COPILOT_REAL_TURN__.createEmbedHwpPlanner({
    hwpApi: {
      frame: () => ({ getBoundingClientRect: () => ({ left: 0, top: 0, width: 600, height: 400, right: 600, bottom: 400 }) }),
      paragraphRect: async () => ({ left: 20, top: 20, width: 120, height: 20 }),
      paragraphInfo: () => ({ index: 0, text: "기존 본문", generation: 1 }),
      previewText: async (params) => ({ appliedLength: Array.from(params.text).length, caret: { left: 40, top: 20, height: 20 } }),
    },
    applyHwpOperations: async () => ({ applied: true }),
  });

  const runner = env.__CONSORSOFFICE_COPILOT_REAL__.createRealRunner({
    document: fakeDoc,
    win: fakeWin,
    createCursor: () => cursor,
    createTypist: env.__CONSORSOFFICE_COPILOT_TYPING__.createTypist,
    captureSnapshot: () => ({}),
    restoreSnapshot: async () => {},
    planners: { HWP: planner },
  });

  // Structural heading replacement skips Stage 1 selection highlight
  selectionCounts.length = 0;
  const structRes = await runner.run("HWP", [{ op: "doc.replace_paragraphs", replacements: [{ index: 0, text: "<h2>새 제목</h2>" }] }]).done;
  assert.equal(structRes.completed, 1);
  assert.equal(selectionCounts.some((n) => n > 0), false, "structural HWP edit skips Stage 1 selection highlight");

  // Append (deleteCount === 0) skips Stage 1 selection highlight
  selectionCounts.length = 0;
  const appendRes = await runner.run("HWP", [{ op: "doc.append", blocks: ["끝에 추가"] }]).done;
  assert.equal(appendRes.completed, 1);
  assert.equal(selectionCounts.some((n) => n > 0), false, "HWP append skips Stage 1 selection highlight");
});

test("BOARD multi-node drawNode reprojects prior node labels when camera pans to a distant node", async () => {
  const env = {};
  loadUiModule(UI("copilot-timeline.js"), env);
  loadUiModule(UI("copilot-typing.js"), env);
  loadUiModule(UI("copilot-spatial.js"), env);
  loadPerformParts(env);
  loadUiModule(UI("copilot-perform.js"), env);

  const vp = { panX: 0, panY: 0, zoom: 100 };
  env.__CONSORSOFFICE_BASE_BOARD_HOST__ = {
    getBoardStudio: () => ({
      _styleHooks: {
        getMutableState: () => ({ viewport: vp }),
        applyViewportTransform() {},
      },
    }),
  };

  const labels = [];
  const cursorLayer = { appendChild(el) { labels.push(el); } };
  const boardViewport = { getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 600, right: 800, bottom: 600 }) };
  const cursor = {
    timing: instantTiming(),
    show() {},
    setStatus() {},
    hide() {},
    destroy() {},
    async exit() {},
    place() {},
    async moveTo() { return true; },
    async animate(_ms, step) { step(1); return true; },
    press() {},
    setSelection() {},
    setCaret() {},
    setIdle() {},
    interrupt() {},
  };

  const performer = env.__CONSORSOFFICE_CREATE_COPILOT_PERFORMER__({
    document: {
      addEventListener() {},
      removeEventListener() {},
      getElementById: (id) => (id === "eo-copilot-cursor-layer" ? cursorLayer : null),
      querySelector: (sel) => (sel === "#board-viewport" ? boardViewport : null),
      querySelectorAll: () => [],
      createElement: () => ({ className: "", style: {}, hidden: false, textContent: "", remove() {}, getBoundingClientRect: () => ({ left: 0, top: 0, width: 100, height: 20, right: 100, bottom: 20 }) }),
    },
    docBlocksOf: () => [],
    getWorkspacePanels: () => null,
    slideDeckState: [],
    getActiveSlideIndex: () => 0,
    getActiveSheetName: () => "Sheet1",
    getSheetController: () => null,
    blockText: (x) => String(x?.text ?? x),
    isReducedMotion: () => false,
    createCursor: () => cursor,
    createTypist: (opts) => env.__CONSORSOFFICE_COPILOT_TYPING__.createTypist({
      setTimeout: (fn) => { setImmediate(fn); return 1; },
      clearTimeout() {},
      random: () => 0,
      typeSpeed: 1,
      sentencePauseMs: 0,
      ...opts,
    }),
    boardApi: {
      existing: () => [],
      frames: () => [
        { x: 100, y: 100, w: 140, h: 60 },
        { x: 2400, y: 1800, w: 140, h: 60 },
      ],
    },
  });

  const res = await performer.perform("BOARD", [{
    op: "board.add_graph",
    nodes: [{ id: "n1", text: "시작" }, { id: "n2", text: "원거리" }],
  }]).done;
  assert.equal(res.completed, true);
  assert.equal(labels.length, 2, "both nodes created temporary label overlays");
  assert.equal(labels[0].hidden, true, "node 1 label hidden when camera panned far away to node 2");
  assert.equal(labels[1].hidden, false, "node 2 label remains visible inside viewport");
});

test("tool registry validates whitespace search, reversed range, empty slide.add_element, module mismatch, and review retry presence", async () => {
  const env = {};
  loadUiModule(UI("copilot-text.js"), env);
  loadUiModule(UI("copilot-step-labels.js"), env);
  loadUiModule(UI("copilot-context-compact.js"), env);
  loadUiModule(UI("copilot-tool-registry.js"), env);
  loadUiModule(UI("copilot-agent-loop.js"), env);

  let domainCalled = 0;
  const registry = env.__CONSORSOFFICE_COPILOT_TOOL_REGISTRY__.createDefaultToolRegistry(
    {},
    {
      verifyDomain: async () => {
        domainCalled += 1;
        return { ok: true, issues: [] };
      },
    },
  );
  registry.bindEditExecutor(async () => ({ applied: true }));

  // Whitespace-only search rejected fail-closed
  const wsSearch = await registry.reviewOperations("DOC", [{ op: "doc.replace_span", index: 0, search: "   ", replace: "새" }]);
  assert.equal(wsSearch.ok, false);

  // Reversed startIndex > endIndex rejected fail-closed
  const revRange = await registry.reviewOperations("DOC", [{ op: "doc.replace_paragraphs", startIndex: 3, endIndex: 1, blocks: ["a"] }]);
  assert.equal(revRange.ok, false);

  // Empty slide.add_element using kind discriminator rejected fail-closed
  const emptySlideEl = await registry.reviewOperations("SLIDE", [{ kind: "slide.add_element", index: 0 }]);
  assert.equal(emptySlideEl.ok, false);

  // Module mismatch in callTool rejected fail-closed
  const wrongMod = await registry.callTool("sheet.write", { cells: [{ coord: "A1", raw: "1" }] }, { mod: "DOC" });
  assert.equal(wrongMod.isError, true);

  // Default verifyDomain wired into copilot.review_edits when invoked via callTool
  const reviewCall = await registry.callTool("copilot.review_edits", { module: "DOC", operations: [{ op: "doc.append", text: "안녕" }] });
  assert.equal(reviewCall.isError, false);
  assert.equal(reviewCall.structuredContent.ok, true);
  assert.equal(domainCalled, 1, "default verifyDomain executed through MCP copilot.review_edits call");

  // Agent loop emits reading -> reviewing -> reading -> reviewing on self-review retry
  const presenceLog = [];
  let attempt = 0;
  const loop = env.__CONSORSOFFICE_CREATE_COPILOT_AGENT_LOOP__({
    invokeIpc: async () => {
      attempt += 1;
      if (attempt === 1) return { status: "ok", reply: "1차", operations: [{ op: "doc.replace_span", index: 0, search: "   ", replace: "x" }] };
      return { status: "ok", reply: "2차", operations: [{ op: "doc.replace_span", index: 0, search: "옛", replace: "새" }] };
    },
    canStreamIpc: () => false,
    streamApi: null,
    copilotActions: {
      getToolRegistry: () => registry,
      normalizeOperations: (_m, ops) => ops,
      dryRunVerifyOperations: async () => ({ ok: true, issues: [] }),
      executeReadTool: async () => ({}),
    },
  });
  await loop.runAgentTurn({
    baseReq: { action: "copilot_run", requestId: "r2", mode: "edit", module: "DOC", prompt: "고쳐줘", history: [] },
    newSubRequestId: (i) => `r2-s${i}`,
    isCancelled: () => false,
    onPresenceState: (s) => presenceLog.push(s),
  });
  assert.deepEqual(presenceLog, ["reading", "reviewing", "reading", "reviewing"], "presence resets to reading during self-review retry turn");
});

test("PD-531 + PD-534: dark/light Presence header badge meets WCAG AA contrast and shrinks safely in dense dock", () => {
  const tokensCss = withoutAtRuleBlocks(fs.readFileSync(UI("tokens.css"), "utf8"));
  const copilotCss = fs.readFileSync(UI("copilot.css"), "utf8");
  const darkIdx = tokensCss.lastIndexOf(':root[data-theme-effective="dark"]');
  const lightBlock = tokensCss.slice(0, darkIdx);
  const darkBlock = tokensCss.slice(darkIdx);

  const readToken = (css, name) => {
    let last = null;
    for (const m of css.matchAll(/(?<=^|[\s;{])(--[a-zA-Z0-9_-]+):\s*([^;]+);/g)) {
      if (m[1] === name) last = m[2].trim();
    }
    return last;
  };
  const parseHex = (hex) => {
    const m = /^#([0-9a-f]{6})$/i.exec(hex || "");
    assert.ok(m, `expected 6-digit hex, got ${hex}`);
    return [parseInt(m[1].slice(0, 2), 16), parseInt(m[1].slice(2, 4), 16), parseInt(m[1].slice(4, 6), 16)];
  };
  const parseRgba = (str) => {
    const m = /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*(?:,\s*([\d.]+)\s*)?\)$/i.exec(str || "");
    assert.ok(m, `expected rgb/rgba, got ${str}`);
    return [Number(m[1]), Number(m[2]), Number(m[3]), m[4] === undefined ? 1 : Number(m[4])];
  };
  const composite = (fgRgba, bgRgb) => {
    const a = fgRgba[3];
    return [0, 1, 2].map((i) => fgRgba[i] * a + bgRgb[i] * (1 - a));
  };
  const mixRgb = (a, b, pctA) => {
    const w = pctA / 100;
    return [0, 1, 2].map((i) => a[i] * w + b[i] * (1 - w));
  };
  const relLum = (rgb) => {
    const lin = rgb.map((c) => {
      const s = c / 255;
      return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
    });
    return 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2];
  };
  const contrast = (c1, c2) => {
    const l1 = relLum(c1);
    const l2 = relLum(c2);
    return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
  };

  // Light theme: .eo-copilot-presence-name & .eo-copilot-label over PD-531 header (--ui-bg-light)
  const lightHead = parseHex(readToken(lightBlock, "--ui-bg-light"));
  const lightPillBg = composite(parseRgba(readToken(lightBlock, "--copilot-presence-soft")), lightHead);
  const lightColor = parseHex(readToken(lightBlock, "--copilot-presence-color"));
  const lightFg = parseHex(readToken(lightBlock, "--copilot-presence-fg"));
  const lightStateText = parseHex(readToken(lightBlock, "--ui-text-secondary"));
  assert.ok(contrast(lightColor, lightPillBg) >= 4.5, `light presence-name contrast must be >= 4.5:1 (got ${contrast(lightColor, lightPillBg).toFixed(2)})`);
  assert.ok(contrast(lightStateText, lightPillBg) >= 4.5, `light presence-state contrast must be >= 4.5:1 (got ${contrast(lightStateText, lightPillBg).toFixed(2)})`);
  assert.ok(contrast(lightFg, lightColor) >= 4.5, `light cursor label contrast must be >= 4.5:1 (got ${contrast(lightFg, lightColor).toFixed(2)})`);

  // Dark theme: .eo-copilot-head uses PD-531 --ui-bg-light; .eo-copilot-presence-name uses color-mix with --copilot-foreground
  const darkHead = parseHex(readToken(darkBlock, "--ui-bg-light"));
  const darkPillBg = composite(parseRgba(readToken(darkBlock, "--copilot-presence-soft")), darkHead);
  const darkColor = parseHex(readToken(darkBlock, "--copilot-presence-color"));
  const darkFg = parseHex(readToken(darkBlock, "--copilot-presence-fg"));
  const darkText = parseHex(readToken(darkBlock, "--ui-text"));
  const darkStateText = parseHex(readToken(darkBlock, "--ui-text-secondary"));
  const darkMixMatch = /:root\[data-theme-effective="dark"\]\s+\.eo-copilot-presence-name\s*\{[^}]*color:\s*color-mix\(in srgb,\s*var\(--copilot-presence-color\)\s*(\d+)%,\s*var\(--copilot-foreground\)\)/s.exec(copilotCss);
  assert.ok(darkMixMatch, "dark .eo-copilot-presence-name must lighten via color-mix over PD-531 dark header");
  const darkNameRgb = mixRgb(darkColor, darkText, Number(darkMixMatch[1]));
  assert.ok(contrast(darkNameRgb, darkPillBg) >= 4.5, `dark presence-name contrast must be >= 4.5:1 over PD-531 header (got ${contrast(darkNameRgb, darkPillBg).toFixed(2)})`);
  assert.ok(contrast(darkStateText, darkPillBg) >= 4.5, `dark presence-state contrast must be >= 4.5:1 over PD-531 header (got ${contrast(darkStateText, darkPillBg).toFixed(2)})`);
  assert.ok(contrast(darkFg, darkColor) >= 4.5, `dark cursor label contrast must be >= 4.5:1 (got ${contrast(darkFg, darkColor).toFixed(2)})`);
  assert.match(copilotCss, /\.eo-copilot-presence-state\s*\{[^}]*color:\s*var\(--ui-text-secondary\);/s);

  // Dense-mode header safety: pill shrinks before clipping #btn-copilot-close, while '코파일럿' identity never truncates
  assert.match(copilotCss, /\.eo-copilot-presence-pill\s*\{[^}]*flex:\s*0\s+1\s+auto;[^}]*min-width:\s*0;[^}]*overflow:\s*hidden;/s);
  assert.match(copilotCss, /\.eo-copilot-presence-name\s*\{[^}]*flex-shrink:\s*0;/s);
  assert.match(copilotCss, /\.eo-copilot-presence-state\s*\{[^}]*text-overflow:\s*ellipsis;/s);
});

test("PD-532 + PD-534: inline quick edit in Pages mode drives Presence lifecycle and dismissTransientUi resets on module switch", async () => {
  const seenPayloads = [];
  let replyCount = 0;
  const harness = await createWorkspaceHarness({
    search: "?module=DOC&win=w-pd534-inline-pages",
    matchMedia: REDUCED_MOTION,
    testIpc: async (command, payload) => {
      if (command === "run_smart_assistant") {
        const parsed = JSON.parse(payload);
        if (parsed.action === "copilot_run") {
          seenPayloads.push(parsed);
          replyCount += 1;
          return {
            status: "ok",
            mode: "edit",
            reply: replyCount === 1 ? "Pages 문단을 다듬었습니다." : "두 번째 검토안입니다.",
            operations: [{ op: "doc.replace_span", index: 0, search: replyCount === 1 ? "초안 문장" : "다듬은 문장", replace: replyCount === 1 ? "다듬은 문장" : "최종 문장" }],
            locations: [],
          };
        }
      }
      const cat = harness.sandbox.__CONSORSOFFICE_RIBBON_CATALOG__;
      const offline = harness.sandbox.__CONSORSOFFICE_CREATE_OFFLINE_RPC__({
        getActiveModule: () => "DOC",
        ribbonCategoryTools: cat.RIBBON_CATEGORY_TOOLS,
        ribbonStyleLabels: cat.RIBBON_STYLE_LABELS,
        contextualToolBadges: cat.CONTEXTUAL_TOOL_BADGES,
        moduleSpecs: cat.MODULE_SPECS,
        localRibbonState: cat.createDefaultRibbonState(),
      });
      return offline[command](payload);
    },
  });
  const { document, host, userClick } = harness;
  await flushAsyncTurns(10);

  // Switch DOC into Pages flavor with a loss-tracked border attribute
  const editor = document.getElementById("doc-editor");
  editor.dataset.eoDocFlavor = "pages";
  const p = document.createElement("p");
  p.dataset.eoBorder = JSON.stringify({ box: true });
  p.textContent = "Pages 초안 문장입니다.";
  editor.replaceChildren(p);

  // Configure local model via panel, then close panel so inline quick edit opens it
  userClick(document.getElementById("btn-copilot-toggle"));
  userClick(document.getElementById("btn-copilot-model"));
  const ollama = Array.from(document.getElementById("copilot-model-menu").querySelectorAll('button[role="menuitemradio"]')).find((b) => b.dataset.quickKind === "ollama");
  userClick(ollama);
  await flushAsyncTurns(6);
  userClick(document.getElementById("btn-copilot-close"));
  await flushAsyncTurns(4);

  // Trigger PD-532 inline quick edit bar and submit a prompt
  const opened = host.__CONSORSOFFICE_COPILOT_INLINE_TRIGGER__?.({
    target: { selection: { range: "문단 1", paragraphIndex: 0, paragraphEnd: 0 } },
  });
  assert.equal(opened, true, "inline quick edit bar opens in Pages mode");
  const inlineInput = document.getElementById("copilot-inline-input");
  inlineInput.value = "문장을 다듬어 주세요";
  inlineInput.dispatchEvent({ type: "input", target: inlineInput });
  userClick(document.getElementById("btn-copilot-inline-send"));
  await flushAsyncTurns(20);

  assert.equal(seenPayloads.length, 1, "inline submit invoked copilot_run");
  assert.equal(seenPayloads[0].context?.doc?.flavor, "pages", "Pages flavor preserved across rebase");
  assert.ok(Array.isArray(seenPayloads[0].context?.doc?.pagesLossItems) && seenPayloads[0].context.doc.pagesLossItems.length >= 1, "Pages save-loss items preserved");
  assert.equal(document.getElementById("copilot-pages-row").hidden, false, "Pages badge stays visible in Copilot panel");

  const pill = document.getElementById("eo-copilot-presence-pill");
  assert.equal(pill.hidden, false, "Presence pill is active while inline edit proposal awaits review");
  assert.equal(pill.dataset.presenceActor, "copilot", "Presence actor remains copilot");
  assert.equal(pill.dataset.presenceState, "reviewing", "Presence enters reviewing state for inline replacement proposal");

  // Accept proposed edit -> Presence exits cleanly back to idle
  const acceptBtn = Array.from(document.querySelectorAll('#copilot-thread [data-copilot-action="accept"]'))[0];
  assert.ok(acceptBtn, "accept button available for inline edit proposal");
  userClick(acceptBtn);
  await flushAsyncTurns(20);
  assert.match(editor.textContent, /다듬은 문장/);
  assert.equal(pill.hidden, true, "Presence exits to idle after accepting inline edit");

  // Trigger a second pending proposal + open inline bar, then switch module -> dismissTransientUi clears both
  host.__CONSORSOFFICE_COPILOT_INLINE_TRIGGER__?.({
    target: { selection: { range: "문단 1", paragraphIndex: 0, paragraphEnd: 0 } },
  });
  inlineInput.value = "한 번 더 다듬어 주세요";
  inlineInput.dispatchEvent({ type: "input", target: inlineInput });
  userClick(document.getElementById("btn-copilot-inline-send"));
  await flushAsyncTurns(20);
  assert.equal(pill.dataset.presenceState, "reviewing");

  host.__CONSORSOFFICE_COPILOT_INLINE_TRIGGER__?.({
    target: { selection: { range: "문단 1", paragraphIndex: 0, paragraphEnd: 0 } },
  });
  assert.equal(document.getElementById("copilot-inline-bar").hidden, false);

  host.__CONSORSOFFICE_ACTIVATE_MODULE__?.("SHEET");
  await flushAsyncTurns(8);
  assert.equal(document.getElementById("copilot-inline-bar").hidden, true, "dismissTransientUi closes inline bar on module switch");
  assert.equal(pill.hidden, true, "dismissTransientUi exits Presence immediately on module switch");
});
