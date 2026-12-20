import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { loadPerformParts, loadUiModule } from "./test-support/load-ui-module.mjs";
import { createFakeClock, settle } from "./test-support/fake-clock.mjs";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { REDUCED_MOTION } from "./test-support/copilot-accept.mjs";

// PD-528: 3-stage edit playback, AI agent Presence (non-human identity, states, exit animation),
// action-unit MCP-compatible tool registry + pre-apply self-review, and SLIDE/BOARD spatial cursor & camera panning.

const UI = (name) => fileURLToPath(new URL("../crates/easyoffice-app/ui/" + name, import.meta.url));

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
  const { splitFirstCodePoint, planThreeStageEdit } = env.__EASYOFFICE_COPILOT_TYPING__;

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

  const performer = env.__EASYOFFICE_CREATE_COPILOT_PERFORMER__({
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
    createTypist: (opts) => env.__EASYOFFICE_COPILOT_TYPING__.createTypist({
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

  const performer = env.__EASYOFFICE_CREATE_COPILOT_PERFORMER__({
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
    createTypist: (opts) => env.__EASYOFFICE_COPILOT_TYPING__.createTypist({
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
  const performer = env.__EASYOFFICE_CREATE_COPILOT_PERFORMER__({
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
    createTypist: (opts) => env.__EASYOFFICE_COPILOT_TYPING__.createTypist({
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

  const cursor = env.__EASYOFFICE_COPILOT_CURSOR__.createCopilotCursor({ document, win, now: clock.now, scheduler: clock });
  const presence = env.__EASYOFFICE_COPILOT_PRESENCE__.createCopilotPresence({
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
  const reducedPresence = env.__EASYOFFICE_COPILOT_PRESENCE__.createCopilotPresence({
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

  const cursor = env.__EASYOFFICE_COPILOT_CURSOR__.createCopilotCursor({ document, win, now: clock.now, scheduler: clock });
  cursor.show();
  await cursor.exit({ duration: 200, reducedMotion: true });
  assert.equal(document.getElementById("eo-copilot-cursor-layer"), null);
  assert.equal(clock.pending, 0, "no cursor animation frames under reduced motion");

  // Re-entering an active state during exit cancels the pending exit
  const activePresence = env.__EASYOFFICE_COPILOT_PRESENCE__.createCopilotPresence({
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
  const api = env.__EASYOFFICE_COPILOT_TOOL_REGISTRY__;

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
  assert.deepEqual(boardEditTools.map((t) => t.name), ["board.add_graph"]);

  // Canonical & legacy alias dispatch
  const r1 = await registry.callTool("doc.read_blocks", { startIndex: 0, count: 2 });
  assert.equal(r1.isError, false);
  assert.equal(r1.structuredContent.totalParagraphs, 2);
  const r2 = await registry.callTool("read_doc_blocks", { startIndex: 1, count: 1 });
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

  const registry = env.__EASYOFFICE_COPILOT_TOOL_REGISTRY__.createDefaultToolRegistry();
  const presenceLog = [];
  const toolSteps = [];
  let attempt = 0;

  const loop = env.__EASYOFFICE_CREATE_COPILOT_AGENT_LOOP__({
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
  const spatial = env.__EASYOFFICE_COPILOT_SPATIAL__;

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
  const spatial = env.__EASYOFFICE_COPILOT_SPATIAL__;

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
      const cat = harness.sandbox.__EASYOFFICE_RIBBON_CATALOG__;
      const offline = harness.sandbox.__EASYOFFICE_CREATE_OFFLINE_RPC__({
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
});
